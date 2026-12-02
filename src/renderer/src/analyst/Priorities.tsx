import { useEffect, useState, type ReactElement } from 'react'
import type { ProcessSummary, ProjectMeta, ScoreWeights } from '@shared/types'
import { DEFAULT_WEIGHTS } from '@shared/types'
import { Button, Callout, Card, Empty, Field, Spinner, fmt, useAsync, useUi } from '../ui'
import { CURRENCIES, NumHint, REC_LABELS, ReviewBadge, ScoreRecBadge, numStr, pctStr, readNum, useProject } from './common'
import { assessmentLabel, isUnassessed } from './logic'

export function PrioritiesView() {
  const ui = useUi()
  // guardedGo: si quedaron supuestos sin guardar, se pregunta antes de abrir un proceso o irse.
  const { project, version, refresh, guardedGo: go, withAi } = useProject()
  const list = useAsync(() => window.radar.processes.list(project.id), [project.id, version])
  const [busy, setBusy] = useState('')

  const rules = async (): Promise<void> => {
    setBusy('rules')
    try {
      const r = await window.radar.analysis.suggestByRules(project.id, false)
      ui.toast(r.length ? `Se sugirieron ${r.length === 1 ? 'una recomendación' : `${r.length} recomendaciones`} por reglas. Revisalas en cada proceso.` : 'Todos los procesos ya tenían recomendación.')
      refresh()
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const ai = (): void => {
    withAi('propose', () => {
      setBusy('ai')
      window.radar.ai.proposeCandidates(project.id)
        .then(
          (r) => { ui.toast(`La IA dejó ${r.length === 1 ? 'una recomendación' : `${r.length} recomendaciones`} pendientes de revisión.`); refresh() },
          // Aunque falle un proceso, los demás pueden haber quedado guardados: se recarga igual para no mostrar un estado viejo.
          (e) => { ui.fail(e); ui.toast('Algunas recomendaciones pueden haberse guardado antes del error. Revisá la columna Revisión antes de volver a pedirlas.'); refresh() }
        )
        .finally(() => setBusy(''))
    })
  }

  const rows = list.data ?? []
  const open = (id: string): void => go({ section: 'procesos', processId: id })

  return (
    <div className="page">
      <div className="page-header">
        <div className="titles">
          <h1>Prioridades</h1>
          <p className="muted">Arriba a la derecha están los procesos con más potencial y más fáciles de automatizar. El tamaño indica las horas que se recuperan.</p>
        </div>
        <div className="actions">
          <Button onClick={rules} busy={busy === 'rules'} disabled={rows.length === 0} data-testid="priorities-rules">Sugerir recomendaciones por reglas</Button>
          <Button onClick={ai} busy={busy === 'ai'} disabled={rows.length === 0} data-testid="priorities-ai">Sugerir con IA para todos</Button>
        </div>
      </div>

      <div className="a-stack">
        {list.error && <Callout tone="bad">{list.error}</Callout>}
        {!list.data && !list.error && <Spinner />}
        {list.data && rows.length === 0 && (
          <Card><Empty title="Todavía no hay procesos para comparar" actions={<Button variant="primary" onClick={() => go({ section: 'procesos' })}>Ir a procesos</Button>}>Cuando cargues procesos y los evalúes, acá vas a ver cuáles conviene encarar primero.</Empty></Card>
        )}
        {rows.length > 0 && (
          <>
            <Card title="Mapa de oportunidades"><Scatter rows={rows} weights={project.weights} onOpen={open} /></Card>
            <Ranking rows={rows} currency={project.currency} onOpen={open} />
          </>
        )}
        <Assumptions />
      </div>
    </div>
  )
}

// ---------- Dispersión ----------
const W = 640; const H = 380; const M = { l: 48, r: 16, t: 16, b: 40 }
const PW = W - M.l - M.r; const PH = H - M.t - M.b
const sx = (ease: number): number => M.l + (Math.max(0, Math.min(100, ease)) / 100) * PW
const sy = (pot: number): number => M.t + (1 - Math.max(0, Math.min(1, pot))) * PH

function Scatter({ rows, weights, onOpen }: { rows: ProcessSummary[]; weights: ScoreWeights; onOpen: (id: string) => void }) {
  const [hot, setHot] = useState<string | null>(null)
  const maxB = Math.max(...rows.map((r) => r.score.benefitHoursYear ?? 0), 1)
  const rad = (b: number | null): number => 6 + Math.sqrt(Math.max(0, b ?? 0) / maxB) * 20
  const tx = sx(weights.easeThreshold); const ty = sy(weights.potentialThreshold)
  // Los más chicos arriba para que se puedan tocar.
  const pts = [...rows].sort((a, b) => (b.score.benefitHoursYear ?? 0) - (a.score.benefitHoursYear ?? 0))
  const hotRow = rows.find((r) => r.process.id === hot)

  return (
    <div>
      <svg className="a-scatter" viewBox={`0 0 ${W} ${H}`} role="group" aria-label="Gráfico de potencial contra facilidad">
        <rect className="quad-bg best" x={tx} y={M.t} width={M.l + PW - tx} height={ty - M.t} />
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={`x${v}`}>
            <line className="gridline" x1={sx(v)} x2={sx(v)} y1={M.t} y2={M.t + PH} />
            <text x={sx(v)} y={M.t + PH + 16} textAnchor="middle">{v}</text>
          </g>
        ))}
        {[0, 0.25, 0.5, 0.75, 1].map((v) => (
          <g key={`y${v}`}>
            <line className="gridline" x1={M.l} x2={M.l + PW} y1={sy(v)} y2={sy(v)} />
            <text x={M.l - 8} y={sy(v) + 4} textAnchor="end">{Math.round(v * 100)}%</text>
          </g>
        ))}
        <line className="axis" x1={M.l} x2={M.l + PW} y1={M.t + PH} y2={M.t + PH} />
        <line className="axis" x1={M.l} x2={M.l} y1={M.t} y2={M.t + PH} />
        <line className="threshold" x1={tx} x2={tx} y1={M.t} y2={M.t + PH} />
        <line className="threshold" x1={M.l} x2={M.l + PW} y1={ty} y2={ty} />
        <text className="quad" x={M.l + PW - 6} y={M.t + 14} textAnchor="end">Priorizar</text>
        <text className="quad" x={M.l + 6} y={M.t + 14}>Mucho potencial, difícil: revisar</text>
        <text className="quad" x={M.l + PW - 6} y={M.t + PH - 8} textAnchor="end">Fácil, poco potencial</text>
        <text className="quad" x={M.l + 6} y={M.t + PH - 8}>Diferir</text>
        <text x={M.l + PW / 2} y={H - 4} textAnchor="middle">Facilidad (0 a 100) →</text>
        <text transform={`translate(12 ${M.t + PH / 2}) rotate(-90)`} textAnchor="middle">Potencial →</text>

        {pts.map((r) => (
          <g key={r.process.id} className={`pt ${r.score.recommendation} ${hot === r.process.id ? 'hot' : ''}`}
            tabIndex={0} role="button" data-testid="scatter-point"
            aria-label={`${r.process.name}: potencial ${fmt.pct(r.score.potential)}, facilidad ${fmt.int(r.score.ease)}, ${fmt.hours(r.score.benefitHoursYear)} recuperables. ${REC_LABELS[r.score.recommendation]}.${isUnassessed(r.score) ? ` ${assessmentLabel(r.score)}.` : ''}`}
            onMouseEnter={() => setHot(r.process.id)} onMouseLeave={() => setHot(null)}
            onFocus={() => setHot(r.process.id)} onBlur={() => setHot(null)}
            onClick={() => onOpen(r.process.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(r.process.id) } }}>
            <circle cx={sx(r.score.ease)} cy={sy(r.score.potential)} r={rad(r.score.benefitHoursYear)} />
          </g>
        ))}
        {hotRow && <Tip row={hotRow} r={rad(hotRow.score.benefitHoursYear)} />}
      </svg>
      <div className="a-legend">
        <span><i style={{ background: 'var(--ok)' }} />Priorizar</span>
        <span><i style={{ background: 'var(--info)' }} />Revisar</span>
        <span><i style={{ background: 'var(--text-3)' }} />Diferir</span>
        <span><i style={{ background: 'var(--warn)' }} />En espera</span>
        <span><i style={{ background: 'var(--border-strong)' }} />Faltan datos</span>
        <span className="grow" style={{ textAlign: 'right' }}>Líneas punteadas: umbrales ({fmt.pct(weights.potentialThreshold)} de potencial, {weights.easeThreshold} de facilidad)</span>
      </div>
    </div>
  )
}

function Tip({ row, r }: { row: ProcessSummary; r: number }) {
  const x = sx(row.score.ease); const y = sy(row.score.potential)
  const name = row.process.name.length > 34 ? `${row.process.name.slice(0, 33)}…` : row.process.name
  const l2 = `Potencial ${fmt.pct(row.score.potential)} · Facilidad ${fmt.int(row.score.ease)}${isUnassessed(row.score) ? ` · ${assessmentLabel(row.score)}` : ''}`
  const l3 = `${fmt.hours(row.score.benefitHoursYear)} recuperables por año`
  const w = Math.max(name.length * 6.8, l2.length * 6, l3.length * 6) + 20; const h = 56
  let bx = x + r + 8; if (bx + w > W - 4) bx = x - r - 8 - w
  let by = y - h / 2; by = Math.max(4, Math.min(H - h - 4, by))
  return (
    <g className="tip" pointerEvents="none">
      <rect x={bx} y={by} width={w} height={h} rx={6} />
      <text className="t1" x={bx + 10} y={by + 18}>{name}</text>
      <text x={bx + 10} y={by + 34}>{l2}</text>
      <text x={bx + 10} y={by + 48}>{l3}</text>
    </g>
  )
}

// ---------- Ranking ----------
type SortKey = 'name' | 'potential' | 'ease' | 'hours' | 'benefit' | 'money' | 'rec'
const REC_RANK = { priorizar: 0, revisar: 1, en_espera: 2, diferir: 3, sin_datos: 4 }

function Ranking({ rows, currency, onOpen }: { rows: ProcessSummary[]; currency: string; onOpen: (id: string) => void }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'benefit', dir: -1 })
  const val = (r: ProcessSummary, k: SortKey): number | string => {
    switch (k) {
      case 'name': return r.process.name.toLowerCase()
      case 'potential': return r.score.potential
      case 'ease': return r.score.ease
      case 'hours': return r.score.hoursYearAsIs ?? -1
      case 'benefit': return r.score.benefitHoursYear ?? -1
      case 'money': return r.score.benefitMoneyYear ?? -1
      case 'rec': return REC_RANK[r.score.recommendation]
    }
  }
  const sorted = [...rows].sort((a, b) => {
    const x = val(a, sort.key); const y = val(b, sort.key)
    return (x < y ? -1 : x > y ? 1 : 0) * sort.dir
  })
  const head = (k: SortKey, label: string, num = false): ReactElement => {
    const active = sort.key === k
    return (
      <th className={`a-sortable ${num ? 'num' : ''}`} aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
        <button type="button" onClick={() => setSort(active ? { key: k, dir: sort.dir === 1 ? -1 : 1 } : { key: k, dir: k === 'name' || k === 'rec' ? 1 : -1 })}>
          {label}{active ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
        </button>
      </th>
    )
  }
  return (
    <Card title="Ranking" flush>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>#</th>{head('name', 'Proceso')}{head('potential', 'Potencial', true)}{head('ease', 'Facilidad', true)}
              {head('hours', 'Horas/año hoy', true)}{head('benefit', 'Recuperables', true)}{head('money', 'Ahorro anual', true)}
              {head('rec', 'Recomendación')}<th>Revisión</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => (
              <tr key={r.process.id} className="click" tabIndex={0} data-testid="ranking-row" onClick={() => onOpen(r.process.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(r.process.id) } }}>
                <td className="muted">{i + 1}</td>
                <td style={{ fontWeight: 600 }}>{r.process.name}</td>
                <td className="num">{fmt.pct(r.score.potential)}</td>
                <td className="num">{fmt.int(r.score.ease)}</td>
                <td className="num">{fmt.hours(r.score.hoursYearAsIs)}</td>
                <td className="num">{fmt.hours(r.score.benefitHoursYear)}</td>
                <td className="num">{fmt.money(r.score.benefitMoneyYear, currency)}</td>
                <td><ScoreRecBadge score={r.score} /></td>
                <td><ReviewBadge state={r.candidate?.reviewState} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}

// ---------- Supuestos y pesos ----------
type WeightKey = keyof ScoreWeights
const WEIGHT_FIELDS: { key: WeightKey; label: string; pct: boolean; hint: string }[] = [
  { key: 'unstructuredInput', label: 'Descuento si la información llega como texto libre o fotos', pct: true, hint: 'Máximo que se resta al potencial.' },
  { key: 'nonDigitalInput', label: 'Descuento si la información llega en papel o de palabra', pct: true, hint: 'Máximo que se resta al potencial.' },
  { key: 'variability', label: 'Descuento si cada caso se resuelve distinto', pct: true, hint: 'Máximo que se resta al potencial.' },
  { key: 'judgment', label: 'Descuento si requiere mucho criterio humano', pct: true, hint: 'Máximo que se resta al potencial.' },
  { key: 'perExtraApplication', label: 'Puntos de facilidad que resta cada aplicación extra', pct: false, hint: 'Sobre 100.' },
  { key: 'perInstabilityPoint', label: 'Puntos que resta cada nivel de inestabilidad', pct: false, hint: 'Sobre 100.' },
  { key: 'perMissingDocPoint', label: 'Puntos que resta cada nivel de falta de documentación', pct: false, hint: 'Sobre 100.' },
  { key: 'apiBonus', label: 'Puntos que suma si los sistemas tienen API', pct: false, hint: 'Sobre 100.' },
  { key: 'potentialThreshold', label: 'Potencial mínimo para priorizar', pct: true, hint: 'Línea horizontal del gráfico.' },
  { key: 'easeThreshold', label: 'Facilidad mínima para priorizar', pct: false, hint: 'Línea vertical del gráfico (0 a 100).' }
]

type MetaForm = { name: string; client: string; currency: string; hourlyCostDefault: string; workdaysPerYear: string; hoursPerDay: string; weights: Record<WeightKey, string> }
const weightsForm = (w: ScoreWeights): Record<WeightKey, string> =>
  Object.fromEntries(WEIGHT_FIELDS.map((f) => [f.key, f.pct ? pctStr(w[f.key]) : numStr(w[f.key])])) as Record<WeightKey, string>
const metaForm = (p: ProjectMeta): MetaForm => ({
  name: p.name, client: p.client, currency: p.currency, hourlyCostDefault: numStr(p.hourlyCostDefault),
  workdaysPerYear: numStr(p.workdaysPerYear), hoursPerDay: numStr(p.hoursPerDay), weights: weightsForm(p.weights)
})

function Assumptions() {
  const ui = useUi()
  const { project, setProject, refresh, markUnsaved } = useProject()
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState<MetaForm>(() => metaForm(project))
  const [base, setBase] = useState(() => JSON.stringify(metaForm(project)))
  const [busy, setBusy] = useState(false)
  const dirty = JSON.stringify(form) !== base
  // Avisa antes de cerrar la ventana si quedan supuestos sin guardar.
  useEffect(() => { markUnsaved('assumptions', dirty) }, [dirty, markUnsaved])
  useEffect(() => () => markUnsaved('assumptions', false), [markUnsaved])

  const save = async (): Promise<void> => {
    try {
      if (!form.name.trim()) throw new Error('El diagnóstico necesita un nombre.')
      const weights = {} as ScoreWeights
      for (const f of WEIGHT_FIELDS) {
        const n = readNum(form.weights[f.key], f.label, { required: true, min: 0, max: f.pct || f.key === 'easeThreshold' ? 100 : undefined }) as number
        weights[f.key] = f.pct ? n / 100 : n
      }
      const patch = {
        name: form.name.trim(), client: form.client.trim(), currency: form.currency,
        hourlyCostDefault: readNum(form.hourlyCostDefault, 'Costo por hora por defecto', { required: true, min: 0 }) as number,
        workdaysPerYear: readNum(form.workdaysPerYear, 'Días laborables por año', { required: true, min: 1, max: 366 }) as number,
        hoursPerDay: readNum(form.hoursPerDay, 'Horas por día', { required: true, min: 1, max: 24 }) as number,
        weights
      }
      setBusy(true)
      const p = await window.radar.projects.update(project.id, patch)
      setProject(p)
      const f = metaForm(p); setForm(f); setBase(JSON.stringify(f))
      ui.toast('Supuestos guardados. Se recalcularon todos los puntajes.')
      refresh()
    } catch (e) { ui.fail(e) } finally { setBusy(false) }
  }

  const setW = (k: WeightKey, v: string): void => setForm({ ...form, weights: { ...form.weights, [k]: v } })

  return (
    <div className="card">
      <button type="button" className="a-collapse-head" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="assumptions-toggle">
        <span className={`a-chev ${open ? 'open' : ''}`} aria-hidden="true">▶</span>
        <h2>Supuestos y pesos</h2>
        {dirty && <span className="a-unsaved">Cambios sin guardar</span>}
      </button>
      {open && (
        <div className="col" style={{ marginTop: 14 }}>
          <p className="small muted" style={{ margin: 0 }}>Con estos valores se calculan las horas, el ahorro y los puntajes de todos los procesos. Si los cambiás, se recalcula todo.</p>
          <h3 style={{ marginTop: 6 }}>Diagnóstico</h3>
          <div className="a-form2">
            <Field label="Nombre del diagnóstico"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Cliente"><input className="input" value={form.client} onChange={(e) => setForm({ ...form, client: e.target.value })} /></Field>
          </div>
          <h3 style={{ marginTop: 6 }}>Supuestos de cálculo</h3>
          <div className="a-form2">
            <Field label="Días laborables por año"><input className="input" inputMode="decimal" value={form.workdaysPerYear} onChange={(e) => setForm({ ...form, workdaysPerYear: e.target.value })} data-testid="assumptions-workdays" /></Field>
            <Field label="Horas por día"><input className="input" inputMode="decimal" value={form.hoursPerDay} onChange={(e) => setForm({ ...form, hoursPerDay: e.target.value })} data-testid="assumptions-hours" /></Field>
            <Field label={`Costo por hora por defecto (${form.currency})`} hint={<NumHint raw={form.hourlyCostDefault} unit={form.currency} />}><input className="input" inputMode="decimal" value={form.hourlyCostDefault} onChange={(e) => setForm({ ...form, hourlyCostDefault: e.target.value })} data-testid="assumptions-cost" /></Field>
            <Field label="Moneda">
              <select className="select" value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} data-testid="assumptions-currency">
                {(CURRENCIES.includes(form.currency) ? CURRENCIES : [form.currency, ...CURRENCIES]).map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
          </div>
          <h3 style={{ marginTop: 6 }}>Pesos del puntaje</h3>
          <div className="a-form2">
            {WEIGHT_FIELDS.map((f) => (
              <Field key={f.key} label={`${f.label}${f.pct ? ' (%)' : ''}`} hint={f.hint}>
                <input className="input" inputMode="decimal" value={form.weights[f.key]} onChange={(e) => setW(f.key, e.target.value)} data-testid={`weight-${f.key}`} />
              </Field>
            ))}
          </div>
          <div className="row wrap">
            <Button variant="ghost" onClick={() => setForm({ ...form, weights: weightsForm(DEFAULT_WEIGHTS) })} data-testid="assumptions-reset">Restaurar valores por defecto</Button>
            <span className="grow" />
            {dirty && <Button variant="ghost" onClick={() => setForm(JSON.parse(base) as MetaForm)}>Descartar cambios</Button>}
            <Button variant="primary" onClick={save} busy={busy} disabled={!dirty} data-testid="assumptions-save">Guardar supuestos</Button>
          </div>
        </div>
      )}
    </div>
  )
}
