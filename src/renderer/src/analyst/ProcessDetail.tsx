import { useEffect, useRef, useState, type ReactNode } from 'react'
import type {
  Assessment, Candidate, CandidateInput, DeclaredStep, Evidence, ProcessCaptureEvent, ProcessCellBatch, ProcessDetail, ProcessMetrics, ProcessScore,
  ReviewState, ScoreLine, StepInput, Treatment
} from '@shared/types'
import { REVIEW_LABELS, TREATMENT_LABELS, evidenceRefLabel } from '@shared/types'
import { Badge, Button, Callout, Card, Empty, Field, Scale, Spinner, fmt, useAsync, useUi } from '../ui'
import { CELL_BATCH_NOTE, CellBatchList } from '../ui/CellBatches'
import { EvidenceList, PROXIMITY_NOTE } from '../ui/EvidenceList'
import {
  BandBadge, Group, MiniBar, NumHint, ScoreRecBadge, SourceDots, TestTabs, VALUE_SOURCE_LABELS, numStr, parseNum, pctStr, readNum, useProject
} from './common'
import {
  SHARE_FIELD_LABEL, UNVERIFIED_QUOTE_WARNING, annulledReviewNotice, evidenceRefText, isProtectedReview, isUnassessed, isUnverifiedQuoteRef,
  rulesOverwriteNeedsConfirm, shareFieldHint, unassessedNote, variantsTitle, volumeNotice
} from './logic'

type TabId = 'pasos' | 'evaluacion' | 'medicion' | 'puntaje' | 'recomendacion'

// ---------- Borradores ----------
interface HeaderForm { name: string; description: string; owner: string }
interface StepRow { key: string; id?: string; activity: string; role: string; application: string; minutes: string; rule: string; evidenceId: string | null }
interface AssessForm {
  ruleBased: number; stability: number; majorChangePlanned: boolean; documentation: number
  structuredPct: number; digitalPct: number; judgmentRequired: number; apiAccess: boolean
  reworkPct: string; reviewMinutes: string; hourlyCost: string; cases: string; minutes: string; people: string; notes: string
}
interface CandForm { exists: boolean; treatment: Treatment; sharePct: string; rationale: string; assumptions: string; evidenceIds: string[]; reviewState: ReviewState; origin: Candidate['origin'] }

let keySeq = 0
const newKey = (): string => `k${++keySeq}`

const headerOf = (d: ProcessDetail): HeaderForm => ({ name: d.process.name, description: d.process.description, owner: d.process.owner })
const stepsOf = (steps: DeclaredStep[]): StepRow[] => [...steps].sort((a, b) => a.order - b.order).map((s) => ({
  key: newKey(), id: s.id, activity: s.activity, role: s.role, application: s.application, minutes: numStr(s.declaredMinutes), rule: s.rule, evidenceId: s.evidenceId
}))
const assessOf = (a: Assessment): AssessForm => ({
  ruleBased: a.ruleBased, stability: a.stability, majorChangePlanned: a.majorChangePlanned, documentation: a.documentation,
  structuredPct: Math.round((a.structuredInputShare ?? 0) * 100), digitalPct: Math.round((a.digitalInputShare ?? 0) * 100),
  judgmentRequired: a.judgmentRequired, apiAccess: a.apiAccess,
  reworkPct: pctStr(a.reworkRate), reviewMinutes: numStr(a.reviewMinutesPerCase), hourlyCost: numStr(a.hourlyCost),
  cases: numStr(a.declaredCasesPerMonth), minutes: numStr(a.declaredMinutesPerCase), people: numStr(a.peopleCount), notes: a.notes ?? ''
})
const candOf = (c: Candidate | null): CandForm => ({
  exists: !!c, treatment: c?.treatment ?? 'need_more_info', sharePct: pctStr(c?.automatableShare ?? null), rationale: c?.rationale ?? '',
  assumptions: c?.assumptions ?? '', evidenceIds: c?.evidenceIds ?? [], reviewState: c?.reviewState ?? 'pending', origin: c?.origin ?? 'manual'
})
const stepsSig = (rows: StepRow[]): string => JSON.stringify(rows.map(({ key: _k, ...r }) => r))
const candContentSig = (c: CandForm): string => JSON.stringify([c.treatment, c.sharePct, c.rationale, c.assumptions, [...c.evidenceIds].sort()])

export function ProcessDetailView({ processId }: { processId: string }) {
  const ui = useUi()
  const { project, version, refresh, go, withAi, setDirty } = useProject()
  const detail = useAsync(() => window.radar.processes.get(project.id, processId), [project.id, processId, version])
  const [tab, setTab] = useState<TabId>('pasos')

  const [header, setHeader] = useState<HeaderForm | null>(null)
  const [headerBase, setHeaderBase] = useState('')
  const [steps, setSteps] = useState<StepRow[]>([])
  const [stepsBase, setStepsBase] = useState('')
  const [assess, setAssess] = useState<AssessForm | null>(null)
  const [assessBase, setAssessBase] = useState('')
  const [cand, setCand] = useState<CandForm | null>(null)
  const [candBase, setCandBase] = useState<CandForm | null>(null)
  const [busy, setBusy] = useState('')
  const seeded = useRef(false)

  const seedHeader = (h: HeaderForm): void => { setHeader(h); setHeaderBase(JSON.stringify(h)) }
  const seedSteps = (rows: StepRow[]): void => { setSteps(rows); setStepsBase(stepsSig(rows)) }
  const seedAssess = (a: AssessForm): void => { setAssess(a); setAssessBase(JSON.stringify(a)) }
  const seedCand = (c: CandForm): void => { setCand(c); setCandBase(c) }

  useEffect(() => {
    const d = detail.data
    if (!d) return
    if (!seeded.current) {
      seeded.current = true
      seedHeader(headerOf(d)); seedSteps(stepsOf(d.steps)); seedAssess(assessOf(d.assessment)); seedCand(candOf(d.candidate))
      return
    }
    // Datos nuevos (por ejemplo, una extracción guardada desde otra pantalla): se actualizan solo los borradores sin cambios.
    if (header && JSON.stringify(header) === headerBase) { const h = headerOf(d); if (JSON.stringify(h) !== headerBase) seedHeader(h) }
    if (stepsSig(steps) === stepsBase) { const r = stepsOf(d.steps); if (stepsSig(r) !== stepsBase) seedSteps(r) }
    if (assess && JSON.stringify(assess) === assessBase) { const a = assessOf(d.assessment); if (JSON.stringify(a) !== assessBase) seedAssess(a) }
    if (cand && candBase && JSON.stringify(cand) === JSON.stringify(candBase)) { const c = candOf(d.candidate); if (JSON.stringify(c) !== JSON.stringify(candBase)) seedCand(c) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data])

  const anyDirtyNow = !!header && !!assess && !!cand && !!candBase && (
    JSON.stringify(header) !== headerBase || stepsSig(steps) !== stepsBase || JSON.stringify(assess) !== assessBase || JSON.stringify(cand) !== JSON.stringify(candBase))
  useEffect(() => { setDirty(anyDirtyNow) }, [anyDirtyNow, setDirty])
  useEffect(() => () => setDirty(false), [setDirty])

  const d = detail.data
  if (!d || !header || !assess || !cand || !candBase) {
    return <div className="page">{detail.error ? <Callout tone="bad">{detail.error}</Callout> : <Spinner />}</div>
  }

  const headerDirty = JSON.stringify(header) !== headerBase
  const stepsDirty = stepsSig(steps) !== stepsBase
  const assessDirty = JSON.stringify(assess) !== assessBase
  const candDirty = JSON.stringify(cand) !== JSON.stringify(candBase)
  const anyDirty = headerDirty || stepsDirty || assessDirty || candDirty
  const s = d.score
  const cur = project.currency
  // Se lee de lo guardado (no del formulario): el motor pudo anular la revisión al cambiar los datos.
  const annulled = annulledReviewNotice(d.candidate)

  const back = async (): Promise<void> => {
    if (anyDirty && !(await ui.confirm({ title: 'Hay cambios sin guardar', message: 'Si volvés a la lista, se pierden los cambios que no guardaste en este proceso.', confirmLabel: 'Descartar cambios', danger: true }))) return
    go({ section: 'procesos' })
  }

  const saveHeader = async (): Promise<void> => {
    if (!header.name.trim()) { ui.toast('El proceso necesita un nombre.', 'error'); return }
    setBusy('header')
    try {
      const p = await window.radar.processes.update(project.id, processId, { name: header.name.trim(), description: header.description, owner: header.owner })
      seedHeader({ name: p.name, description: p.description, owner: p.owner }); ui.toast('Datos del proceso guardados.'); refresh()
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const removeProcess = async (): Promise<void> => {
    const ok = await ui.confirm({
      title: 'Eliminar proceso',
      message: <>Se va a eliminar <b>{d.process.name}</b> con sus pasos, evaluación y recomendación. Las fuentes no se borran. No se puede deshacer.</>,
      confirmLabel: 'Eliminar proceso', danger: true
    })
    if (!ok) return
    try { await window.radar.processes.remove(project.id, processId); ui.toast('Proceso eliminado.'); go({ section: 'procesos' }); refresh() } catch (e) { ui.fail(e) }
  }

  const saveSteps = async (): Promise<void> => {
    try {
      const input: StepInput[] = steps.map((r, i) => {
        if (!r.activity.trim()) throw new Error(`El paso ${i + 1} no tiene actividad. Completala o quitá el paso.`)
        return {
          ...(r.id ? { id: r.id } : {}),
          activity: r.activity.trim(), role: r.role.trim(), application: r.application.trim(),
          declaredMinutes: readNum(r.minutes, `Minutos del paso ${i + 1}`, { min: 0 }), rule: r.rule.trim(), evidenceId: r.evidenceId
        }
      })
      setBusy('steps')
      const saved = await window.radar.processes.saveSteps(project.id, processId, input)
      seedSteps(stepsOf(saved)); ui.toast('Pasos guardados.'); refresh()
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const saveAssessment = async (): Promise<void> => {
    try {
      const a: Assessment = {
        processId,
        ruleBased: assess.ruleBased, stability: assess.stability, majorChangePlanned: assess.majorChangePlanned, documentation: assess.documentation,
        structuredInputShare: assess.structuredPct / 100, digitalInputShare: assess.digitalPct / 100,
        judgmentRequired: assess.judgmentRequired, apiAccess: assess.apiAccess,
        reworkRate: (readNum(assess.reworkPct, '% de retrabajo', { min: 0, max: 100 }) ?? 0) / 100,
        reviewMinutesPerCase: readNum(assess.reviewMinutes, 'Minutos de revisión por caso', { min: 0 }) ?? 0,
        hourlyCost: readNum(assess.hourlyCost, 'Costo por hora', { min: 0 }),
        declaredCasesPerMonth: readNum(assess.cases, 'Casos por mes', { min: 0 }),
        declaredMinutesPerCase: readNum(assess.minutes, 'Minutos por caso', { min: 0 }),
        peopleCount: readNum(assess.people, 'Personas que lo hacen', { min: 0 }),
        notes: assess.notes
      }
      setBusy('assess')
      const saved = await window.radar.processes.saveAssessment(project.id, a)
      seedAssess(assessOf(saved)); ui.toast('Evaluación guardada. El puntaje se actualizó.'); refresh()
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const reloadCandidate = async (): Promise<void> => {
    const fresh = await window.radar.processes.get(project.id, processId)
    seedCand(candOf(fresh.candidate))
    refresh()
  }

  const saveCandidate = async (): Promise<void> => {
    try {
      const share = readNum(cand.sharePct, SHARE_FIELD_LABEL, { min: 0, max: 100 })
      const manualEdit = !cand.exists || candContentSig(cand) !== candContentSig(candBase)
      const input: CandidateInput = {
        processId, treatment: cand.treatment, automatableShare: share == null ? null : share / 100,
        rationale: cand.rationale, assumptions: cand.assumptions, evidenceIds: cand.evidenceIds,
        reviewState: cand.reviewState, origin: manualEdit ? 'manual' : cand.origin
      }
      setBusy('cand')
      const saved = await window.radar.processes.saveCandidate(project.id, input)
      seedCand(candOf(saved)); ui.toast('Recomendación guardada.'); refresh()
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const confirmOverwrite = async (): Promise<boolean> => {
    if (!candDirty) return true
    return ui.confirm({ title: 'Hay cambios sin guardar', message: 'La sugerencia va a reemplazar lo que editaste y no guardaste en la recomendación.', confirmLabel: 'Continuar' })
  }

  const suggestRules = async (): Promise<void> => {
    if (busy) return
    // Una recomendación validada o lista no se pisa con reglas: se avisa sin tocar nada (ni lo guardado ni lo que se está editando).
    if (candBase.exists && isProtectedReview(candBase.reviewState)) {
      ui.toast(`La recomendación guardada está en "${REVIEW_LABELS[candBase.reviewState]}", así que no se reemplaza. Si querés una nueva por reglas, pasala a "${REVIEW_LABELS.pending}", guardá y volvé a pedirla.`)
      return
    }
    const origin = candBase.origin === 'ai' ? 'la propuso la IA' : candBase.origin === 'manual' ? 'está escrita a mano' : 'salió de las reglas'
    if (rulesOverwriteNeedsConfirm(candBase)) {
      const ok = await ui.confirm({
        title: 'Reemplazar la recomendación de este proceso',
        message: <>La recomendación guardada de <b>{d.process.name}</b> {candBase.reviewState === 'rejected' ? `está descartada (${origin})` : origin}. La sugerencia por reglas la reemplaza: se pierden su justificación y sus supuestos{candDirty ? ', y también lo que editaste sin guardar' : ''}, y vuelve a quedar pendiente de revisión. No se puede deshacer. Las recomendaciones de los demás procesos no se tocan.</>,
        confirmLabel: 'Reemplazar', danger: true
      })
      if (!ok) return
    } else if (!(await confirmOverwrite())) return
    setBusy('rules')
    try {
      // Solo este proceso: sin la lista de ids, "force" regeneraría las de todo el diagnóstico.
      const made = await window.radar.analysis.suggestByRules(project.id, true, [processId])
      const fresh = await window.radar.processes.get(project.id, processId)
      seedCand(candOf(fresh.candidate)); refresh()
      if (made.some((c) => c.processId === processId)) {
        ui.toast('Recomendación sugerida por reglas y guardada como pendiente de revisión. Ajustala si hace falta.')
      } else {
        ui.toast('No se generó una recomendación nueva para este proceso.')
      }
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const suggestAi = async (): Promise<void> => {
    if (busy) return
    if (candBase.exists && isProtectedReview(candBase.reviewState)) {
      const ok = await ui.confirm({
        title: 'Esta recomendación ya está validada',
        message: <>La recomendación guardada de <b>{d.process.name}</b> está en «{REVIEW_LABELS[candBase.reviewState]}». Si seguís, la propuesta de la IA la reemplaza: se pierden la justificación y los supuestos actuales{candDirty ? ', junto con lo que editaste sin guardar' : ''}, y vuelve a «{REVIEW_LABELS.pending}». No se puede deshacer.</>,
        confirmLabel: 'Reemplazar con IA', danger: true
      })
      if (!ok) return
    } else if (!(await confirmOverwrite())) return
    withAi('propose', () => {
      // Mientras la IA trabaja, la pestaña Recomendación queda bloqueada: lo que se escribiera se perdería al llegar la propuesta.
      setBusy('ai')
      window.radar.ai.proposeCandidates(project.id, [processId])
        .then(() => reloadCandidate())
        .then(() => ui.toast('La IA dejó una recomendación pendiente de revisión.'), ui.fail)
        .finally(() => setBusy(''))
    })
  }

  const removeCandidate = async (): Promise<void> => {
    const ok = await ui.confirm({ title: 'Quitar recomendación', message: 'Se borra la recomendación de este proceso. El puntaje y la evaluación quedan.', confirmLabel: 'Quitar recomendación', danger: true })
    if (!ok) return
    setBusy('candrm')
    try { await window.radar.processes.removeCandidate(project.id, processId); seedCand(candOf(null)); ui.toast('Recomendación quitada.'); refresh() } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const dot = (dirty: boolean, label: string): ReactNode => <>{label}{dirty && <span className="a-unsaved" title="Cambios sin guardar"> •</span>}</>

  return (
    <div className="page">
      <div className="row" style={{ marginBottom: 10 }}>
        <Button variant="ghost" size="sm" onClick={back} data-testid="process-back">← Procesos</Button>
      </div>

      <div className="a-detail-head">
        <div className="grow col" style={{ gap: 6 }}>
          <input className="a-title-input" aria-label="Nombre del proceso" value={header.name} onChange={(e) => setHeader({ ...header, name: e.target.value })} data-testid="process-name" />
          <div className="a-form2">
            <Field label="Responsable">
              <input className="input" value={header.owner} onChange={(e) => setHeader({ ...header, owner: e.target.value })} data-testid="process-owner" />
            </Field>
            <Field label="Descripción">
              <input className="input" value={header.description} onChange={(e) => setHeader({ ...header, description: e.target.value })} placeholder="Qué es y para qué sirve" data-testid="process-description" />
            </Field>
          </div>
        </div>
        <div className="col" style={{ gap: 6, alignItems: 'flex-end' }}>
          {headerDirty && <Button variant="primary" size="sm" onClick={saveHeader} busy={busy === 'header'} data-testid="process-save-header">Guardar datos</Button>}
          <Button variant="ghost" size="sm" onClick={removeProcess} data-testid="process-delete">Eliminar proceso</Button>
        </div>
      </div>

      <div className="a-summary" aria-label="Resumen del puntaje">
        <div><div className="label">Potencial</div><div className="value">{fmt.pct(s.potential)}</div></div>
        <div><div className="label">Facilidad</div><div className="value">{fmt.int(s.ease)} <BandBadge band={s.easeBand} /></div></div>
        <div><div className="label">Horas/año hoy</div><div className="value">{fmt.hours(s.hoursYearAsIs)}</div></div>
        <div><div className="label">Recuperables</div><div className="value">{fmt.hours(s.benefitHoursYear)}</div></div>
        <div><div className="label">Ahorro anual</div><div className="value">{fmt.money(s.benefitMoneyYear, cur)}</div></div>
        <div><div className="label">Recomendación</div><div className="value"><ScoreRecBadge score={s} /></div></div>
      </div>

      {annulled && (
        <div data-testid="candidate-annulled" style={{ marginBottom: 12 }}>
          <Callout tone="warn">
            <b>La recomendación volvió a pendiente.</b> {annulled} Revisala de nuevo en la pestaña Recomendación antes de presentarla.
            {tab !== 'recomendacion' && <> <Button size="sm" variant="ghost" onClick={() => setTab('recomendacion')}>Ir a Recomendación</Button></>}
          </Callout>
        </div>
      )}

      <TestTabs<TabId> value={tab} onChange={setTab} tabs={[
        { id: 'pasos', label: dot(stepsDirty, `Pasos (${steps.length})`) },
        { id: 'evaluacion', label: dot(assessDirty, 'Evaluación') },
        { id: 'medicion', label: 'Medición' },
        { id: 'puntaje', label: 'Puntaje' },
        { id: 'recomendacion', label: dot(candDirty, 'Recomendación') }
      ]} />

      {tab === 'pasos' && <StepsTab rows={steps} setRows={setSteps} dirty={stepsDirty} busy={busy === 'steps'} onSave={saveSteps} onReset={() => seedSteps(stepsOf(d.steps))} evidence={d.evidence} />}
      {tab === 'evaluacion' && <AssessmentTab form={assess} setForm={setAssess} dirty={assessDirty} busy={busy === 'assess'} onSave={saveAssessment} detail={d} />}
      {tab === 'medicion' && <MetricsTab m={d.metrics} cellBatches={d.cellBatches ?? []} captureEvents={d.captureEvents ?? []} projectId={project.id} />}
      {tab === 'puntaje' && <ScoreTab s={s} />}
      {tab === 'recomendacion' && (
        <CandidateTab form={cand} setForm={setCand} dirty={candDirty} evidence={d.evidence} busy={busy}
          onSave={saveCandidate} onRules={suggestRules} onAi={suggestAi} onRemove={removeCandidate} />
      )}
    </div>
  )
}

// ---------- Pasos ----------
function StepsTab({ rows, setRows, dirty, busy, onSave, onReset, evidence }: {
  rows: StepRow[]; setRows: (r: StepRow[]) => void; dirty: boolean; busy: boolean; onSave: () => void; onReset: () => void; evidence: Evidence[]
}) {
  const upd = (i: number, patch: Partial<StepRow>): void => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  const move = (i: number, dir: -1 | 1): void => {
    const j = i + dir; if (j < 0 || j >= rows.length) return
    const n = [...rows]; [n[i], n[j]] = [n[j], n[i]]; setRows(n)
  }
  const add = (): void => setRows([...rows, { key: newKey(), activity: '', role: '', application: '', minutes: '', rule: '', evidenceId: null }])
  const evById = new Map(evidence.map((e) => [e.id, e]))
  const total = rows.reduce((acc, r) => { const n = parseNum(r.minutes); return n != null && Number.isFinite(n) ? acc + n : acc }, 0)

  return (
    <div className="a-stack">
      <p className="muted small" style={{ margin: 0 }}>Los pasos tal como los cuenta quien hace el trabajo. Se comparan con lo que registran los sistemas y con lo medido en pantalla.</p>
      <Card flush>
        {rows.length === 0 ? (
          <Empty title="Sin pasos cargados" actions={<Button variant="primary" onClick={add}>Agregar paso</Button>}>
            Anotá los pasos uno por uno, o extraelos de una entrevista con IA desde Fuentes.
          </Empty>
        ) : (
          <div className="table-wrap">
            <table className="table a-steps">
              <thead><tr><th>#</th><th>Actividad</th><th>Quién</th><th>Sistema</th><th>Minutos</th><th>Regla de decisión</th><th><span className="a-sr">Acciones</span></th></tr></thead>
              <tbody>
                {rows.map((r, i) => {
                  const ev = r.evidenceId ? evById.get(r.evidenceId) : undefined
                  return (
                    <tr key={r.key} data-testid="step-row">
                      <td className="muted small">{i + 1}</td>
                      <td>
                        <input className="input" aria-label={`Actividad del paso ${i + 1}`} value={r.activity} onChange={(e) => upd(i, { activity: e.target.value })} data-testid="step-activity" />
                        {ev && <div className="small muted a-truncate" title={ev.quote} data-testid="step-quote">«{ev.quote}»</div>}
                        {ev && isUnverifiedQuoteRef(ev.ref) && <div style={{ marginTop: 2 }} data-testid="step-quote-unverified"><Badge tone="warn">{UNVERIFIED_QUOTE_WARNING}</Badge></div>}
                      </td>
                      <td><input className="input" aria-label={`Quién hace el paso ${i + 1}`} value={r.role} onChange={(e) => upd(i, { role: e.target.value })} /></td>
                      <td><input className="input" aria-label={`Sistema del paso ${i + 1}`} value={r.application} onChange={(e) => upd(i, { application: e.target.value })} /></td>
                      <td><input className="input a-min" inputMode="decimal" aria-label={`Minutos del paso ${i + 1}`} value={r.minutes} onChange={(e) => upd(i, { minutes: e.target.value })} data-testid="step-minutes" /></td>
                      <td><input className="input" aria-label={`Regla de decisión del paso ${i + 1}`} value={r.rule} onChange={(e) => upd(i, { rule: e.target.value })} placeholder="Si… entonces…" /></td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <Button size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Subir paso ${i + 1}`} title="Subir">↑</Button>
                        <Button size="sm" variant="ghost" onClick={() => move(i, 1)} disabled={i === rows.length - 1} aria-label={`Bajar paso ${i + 1}`} title="Bajar">↓</Button>
                        <Button size="sm" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`Quitar paso ${i + 1}`} title="Quitar">✕</Button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <div className="row wrap">
        <Button onClick={add} data-testid="step-add">Agregar paso</Button>
        <span className="grow small muted">{rows.length > 0 && total > 0 ? `Suma declarada: ${fmt.minutes(total)} por caso` : ''}</span>
        {dirty && <span className="a-unsaved">Hay cambios sin guardar</span>}
        {dirty && <Button variant="ghost" onClick={onReset}>Descartar cambios</Button>}
        <Button variant="primary" onClick={onSave} busy={busy} disabled={!dirty} data-testid="steps-save">Guardar pasos</Button>
      </div>
    </div>
  )
}

// ---------- Evaluación ----------
function AssessmentTab({ form, setForm, dirty, busy, onSave, detail }: {
  form: AssessForm; setForm: (f: AssessForm) => void; dirty: boolean; busy: boolean; onSave: () => void; detail: ProcessDetail
}) {
  const { project } = useProject()
  const set = <K extends keyof AssessForm>(k: K, v: AssessForm[K]): void => setForm({ ...form, [k]: v })
  const s = detail.score
  // Qué usa de verdad el puntaje para cada dato (la pantalla nunca da frecuencia; un registro puede no dar duración).
  const notice = volumeNotice(s.casesSource, s.minutesSource)

  return (
    <div className="a-with-side">
      <form className="a-stack" onSubmit={(e) => { e.preventDefault(); onSave() }}>
        <Card title="Volumen">
          {notice && (
            <div data-testid="assess-volume-notice">
              <Callout>
                {notice.heading}
                <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}><li>{notice.cases}</li><li>{notice.minutes}</li></ul>
              </Callout>
            </div>
          )}
          <div className="a-form2" style={{ marginTop: notice ? 12 : 0 }}>
            <Field label="Casos por mes" hint={<NumHint raw={form.cases}>Cuántas veces se hace en un mes típico.</NumHint>}>
              <input className="input" inputMode="decimal" value={form.cases} onChange={(e) => set('cases', e.target.value)} data-testid="assess-cases" />
            </Field>
            <Field label="Minutos por caso" hint={<NumHint raw={form.minutes}>Tiempo de trabajo efectivo, sin esperas.</NumHint>}>
              <input className="input" inputMode="decimal" value={form.minutes} onChange={(e) => set('minutes', e.target.value)} data-testid="assess-minutes" />
            </Field>
            <Field label="Personas que lo hacen">
              <input className="input" inputMode="decimal" value={form.people} onChange={(e) => set('people', e.target.value)} data-testid="assess-people" />
            </Field>
            <Field label={`Costo por hora (${project.currency})`} hint={<NumHint raw={form.hourlyCost} unit={project.currency}>{`Vacío = usa el del diagnóstico (${fmt.money(project.hourlyCostDefault, project.currency)}).`}</NumHint>}>
              <input className="input" inputMode="decimal" value={form.hourlyCost} onChange={(e) => set('hourlyCost', e.target.value)} data-testid="assess-cost" />
            </Field>
          </div>
        </Card>

        <Card title="Cómo es el trabajo">
          <div className="a-form2">
            <Group id="as-rules" label="¿Sigue reglas claras?">
              <Scale value={form.ruleBased} onChange={(v) => set('ruleBased', v)} low="Cada caso es distinto" high="Siempre las mismas reglas" />
            </Group>
            <Group id="as-judg" label="¿Cuánto criterio humano requiere?">
              <Scale value={form.judgmentRequired} onChange={(v) => set('judgmentRequired', v)} low="Casi nada" high="Mucho" />
            </Group>
            <Group id="as-digital" label="¿Qué parte de la información llega en formato digital?" hint="El resto llega en papel o de palabra.">
              <div className="a-pct-row">
                <input type="range" min={0} max={100} step={5} aria-labelledby="as-digital" value={form.digitalPct} onChange={(e) => set('digitalPct', Number(e.target.value))} data-testid="assess-digital" />
                <span className="num">{form.digitalPct}%</span>
              </div>
            </Group>
            <Group id="as-struct" label="¿Qué parte llega estructurada?" hint="Campos o planillas, contra texto libre, mails o fotos.">
              <div className="a-pct-row">
                <input type="range" min={0} max={100} step={5} aria-labelledby="as-struct" value={form.structuredPct} onChange={(e) => set('structuredPct', Number(e.target.value))} data-testid="assess-structured" />
                <span className="num">{form.structuredPct}%</span>
              </div>
            </Group>
          </div>
        </Card>

        <Card title="Calidad">
          <div className="a-form2">
            <Field label="% de casos que se rehacen" hint="Por errores o datos faltantes.">
              <input className="input" inputMode="decimal" value={form.reworkPct} onChange={(e) => set('reworkPct', e.target.value)} placeholder="0" data-testid="assess-rework" />
            </Field>
            <Field label="Minutos de revisión por caso" hint="Controles que hace otra persona.">
              <input className="input" inputMode="decimal" value={form.reviewMinutes} onChange={(e) => set('reviewMinutes', e.target.value)} placeholder="0" data-testid="assess-review" />
            </Field>
          </div>
        </Card>

        <Card title="Preparación">
          <div className="a-form2">
            <Group id="as-stab" label="¿Qué tan estable es el proceso y sus sistemas?">
              <Scale value={form.stability} onChange={(v) => set('stability', v)} low="Cambia seguido" high="Muy estable" />
            </Group>
            <Group id="as-doc" label="¿Qué tan documentado está?">
              <Scale value={form.documentation} onChange={(v) => set('documentation', v)} low="Nada escrito" high="Todo escrito" />
            </Group>
          </div>
          <div className="col" style={{ marginTop: 12, gap: 8 }}>
            <label className="check"><input type="checkbox" checked={form.apiAccess} onChange={(e) => set('apiAccess', e.target.checked)} data-testid="assess-api" /><span>Los sistemas que usa tienen API o alguna integración disponible</span></label>
            <label className="check"><input type="checkbox" checked={form.majorChangePlanned} onChange={(e) => set('majorChangePlanned', e.target.checked)} data-testid="assess-change" /><span>Hay un cambio grande previsto (sistema nuevo, reorganización)</span></label>
          </div>
        </Card>

        <Card title="Notas">
          <Field label="Notas de la evaluación">
            <textarea className="textarea" value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Lo que conviene recordar de este proceso" data-testid="assess-notes" />
          </Field>
        </Card>

        <div className="row">
          <span className="grow" />
          {dirty && <span className="a-unsaved">Hay cambios sin guardar</span>}
          <Button type="submit" variant="primary" busy={busy} data-testid="assessment-save">Guardar evaluación</Button>
        </div>
      </form>

      <aside className="a-side">
        <Card title="Puntaje">
          <div className="col" style={{ gap: 10 }}>
            <div><div className="small muted">Potencial de automatización</div><div className="a-big">{fmt.pct(s.potential)}</div><MiniBar value={s.potential} /></div>
            <div><div className="small muted">Facilidad</div><div className="row" style={{ gap: 8 }}><span className="a-big">{fmt.int(s.ease)}</span><BandBadge band={s.easeBand} /></div><MiniBar value={s.ease / 100} tone="info" /></div>
            <div className="small"><span className="muted">Recuperables: </span>{fmt.hours(s.benefitHoursYear)} por año</div>
            <div className="small"><span className="muted">Ahorro: </span>{fmt.money(s.benefitMoneyYear, project.currency)} por año</div>
            <div><ScoreRecBadge score={s} /></div>
            {dirty && <p className="small muted" style={{ margin: 0 }}>Se actualiza al guardar la evaluación.</p>}
          </div>
        </Card>
      </aside>
    </div>
  )
}

// ---------- Medición ----------
function MetricsTab({ m, cellBatches, captureEvents, projectId }: { m: ProcessMetrics; cellBatches: ProcessCellBatch[]; captureEvents: ProcessCaptureEvent[]; projectId: string }) {
  const { guardedGo: go } = useProject()
  const observed = m.sources.log || m.sources.screen
  if (!observed) {
    return (
      <Card>
        <Empty title="Todavía no hay mediciones de este proceso"
          actions={<Button variant="primary" onClick={() => go({ section: 'fuentes' })}>Ir a fuentes</Button>}>
          Importá un registro del sistema para ver cuántos casos hay y de cuántas formas se resuelven,
          o capturas de colaboradores para medir el tiempo activo por caso. {m.sources.declared ? 'Por ahora solo hay datos contados.' : ''}
        </Empty>
      </Card>
    )
  }
  const maxVar = Math.max(...m.variants.map((v) => v.count), 1)
  return (
    <div className="a-stack">
      <Card title="De dónde salen los datos"><SourceDots sources={m.sources} /></Card>

      <div className="a-auto">
        {m.sources.log && (
          <Card title="Registro del sistema">
            <KV k="Casos registrados" v={fmt.int(m.nCasesLog)} />
            <KV k="Período cubierto" v={m.spanDaysLog == null ? '—' : `${fmt.int(m.spanDaysLog)} días`} />
            <KV k="Casos por mes" v={fmt.dec(m.casesPerMonthLog)} />
            <KV k="Minutos por caso (según el sistema)" v={fmt.minutes(m.minutesPerCaseLog)} />
          </Card>
        )}
        {m.sources.screen && (
          <Card title="Medido en pantalla">
            <KV k="Casos grabados" v={fmt.int(m.nCasesScreen)} />
            <KV k="Tiempo activo por caso" v={fmt.minutes(m.minutesPerCaseScreen)} />
            <KV k="Copiar y pegar por caso" v={fmt.dec(m.clipboardPerCase)} />
            <KV k="Cambios de aplicación por caso" v={fmt.dec(m.appSwitchesPerCase)} />
          </Card>
        )}
        <Card title="Personas y aplicaciones">
          <KV k="Personas que lo hacen" v={fmt.int(m.nPerformers)} />
          <div className="small muted" style={{ marginTop: 8 }}>Aplicaciones</div>
          <div className="row wrap" style={{ gap: 4, marginTop: 4 }}>
            {m.applications.length ? m.applications.map((a) => <Badge key={a}>{a}</Badge>) : <span className="muted">—</span>}
          </div>
        </Card>
      </div>

      {m.variants.length > 0 && (
        <Card title={variantsTitle(m.nVariants, m.variants.length)} actions={m.topVariantShare != null ? <span className="small muted">la más común cubre el {fmt.pct(m.topVariantShare)} de los casos</span> : undefined}>
          <div className="a-hbars">
            {m.variants.slice(0, 12).map((v, i) => (
              <div key={i} className="a-hbar" style={{ gridTemplateColumns: 'minmax(0, 1fr) 140px auto' }}>
                <span className="small" style={{ overflowWrap: 'anywhere' }}>
                  <Badge tone={v.origin === 'system_log' ? 'info' : 'ok'}>{v.origin === 'system_log' ? 'Registro' : 'Pantalla'}</Badge> {v.variant}
                </span>
                <MiniBar value={v.count / maxVar} tone={v.origin === 'system_log' ? 'info' : 'ok'} />
                <span className="num small">{fmt.int(v.count)} {v.count === 1 ? 'caso' : 'casos'}</span>
              </div>
            ))}
          </div>
          {m.variants.length > 12 && <p className="small muted" style={{ margin: '8px 0 0' }}>Y {m.variants.length - 12} formas más, poco frecuentes.</p>}
        </Card>
      )}

      {m.declaredVsObserved.length > 0 && (
        <Card title="Contado vs. medido" flush>
          <p className="small muted" style={{ padding: '0 16px' }}>Resaltamos los pasos donde lo medido en pantalla difiere más de 40% de lo contado.</p>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Paso</th><th className="num">Contado</th><th className="num">Medido</th><th className="num">Veces observado</th><th className="num">Diferencia</th></tr></thead>
              <tbody>
                {m.declaredVsObserved.map((r, i) => {
                  const diff = r.declaredMinutes && r.observedMinutes != null ? (r.observedMinutes - r.declaredMinutes) / r.declaredMinutes : null
                  const big = diff != null && Math.abs(diff) > 0.4
                  return (
                    <tr key={i} className={big ? 'a-diff' : ''}>
                      <td>{r.activity}</td>
                      <td className="num">{fmt.minutes(r.declaredMinutes)}</td>
                      <td className="num">{fmt.minutes(r.observedMinutes)}</td>
                      <td className="num">{fmt.int(r.observedCount)}</td>
                      <td className="num">{diff == null ? '—' : <b style={{ color: big ? 'var(--warn)' : undefined }}>{diff > 0 ? '+' : ''}{fmt.pct(diff)}</b>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {cellBatches.length > 0 && (
        <Card title={`Cambios en planillas (${fmt.int(cellBatches.length)})`}>
          <p className="small muted" style={{ marginTop: 0 }}>{CELL_BATCH_NOTE} Son evidencia del paso en que se guardó: no suman minutos.</p>
          <CellBatchList
            batches={cellBatches}
            extra={(b) => {
              const pb = b as ProcessCellBatch
              return <span className="small muted">{pb.stepName ? `paso «${pb.stepName}»` : 'sin paso'}{pb.caseLabel ? ` · caso ${pb.caseLabel}` : ''}</span>
            }}
          />
        </Card>
      )}

      {captureEvents.length > 0 && (
        <Card title={`Recorrido observado (${fmt.int(captureEvents.length)})`}>
          <p className="small muted" style={{ marginTop: 0 }}>Archivos, programas, imágenes y acciones que el colaborador eligió registrar, en orden, con el paso y la aplicación de ese momento. Complementan la medición de tiempo: no suman minutos. {PROXIMITY_NOTE}</p>
          <EvidenceList
            rows={captureEvents.map((c) => ({ event: c.event, step: c.stepName, app: c.app, hasImage: c.hasImage, caseLabel: c.caseLabel }))}
            loadImage={(e) => {
              const c = captureEvents.find((x) => x.event.id === e.id)
              return c ? window.radar.processes.getCaptureImage(projectId, c.recordingId, e.imageId) : Promise.resolve('')
            }}
            extra={(r) => <span className="small muted">{r.step ? `paso «${r.step}»` : 'sin paso'}{r.caseLabel ? ` · caso ${r.caseLabel}` : ''}</span>}
          />
        </Card>
      )}

      {m.undeclared.length > 0 && (
        <Card title="Trabajo que nadie mencionó">
          <p className="small muted">Actividades que aparecen en el registro o en pantalla pero no están en los pasos contados.</p>
          <div className="a-list">
            {m.undeclared.map((u, i) => (
              <div key={i} className="row" style={{ padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                <span className="grow">{u.activity}</span><span className="small muted">{fmt.int(u.nCases)} {u.nCases === 1 ? 'caso' : 'casos'}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}

function KV({ k, v }: { k: string; v: ReactNode }) {
  return <div className="row" style={{ padding: '4px 0', justifyContent: 'space-between' }}><span className="muted small">{k}</span><span className="num">{v}</span></div>
}

// ---------- Puntaje ----------
function Lines({ lines, unit, total }: { lines: ScoreLine[]; unit: string; total: ReactNode }) {
  return (
    <div className="a-lines">
      {lines.map((l, i) => (
        <div key={i} className="a-line">
          <span>{l.label}</span>
          <span className={`num a-delta ${l.delta < 0 ? 'neg' : l.delta > 0 ? 'pos' : ''}`}>{l.delta > 0 ? '+' : l.delta < 0 ? '−' : ''}{fmt.dec(Math.abs(l.delta))} {unit}</span>
          {l.detail && <span className="a-line-detail">{l.detail}</span>}
        </div>
      ))}
      <div className="a-line total"><span>Resultado</span><span className="num">{total}</span></div>
    </div>
  )
}

function ScoreTab({ s }: { s: ProcessScore }) {
  const { project } = useProject()
  const cur = project.currency
  const confText = { alta: 'Los números se cruzan entre varias fuentes.', media: 'Hay respaldo de al menos una fuente medida o varias contadas.', baja: 'Los números salen solo de lo contado o faltan datos.' }[s.confidence]
  return (
    <div className="a-stack">
      {isUnassessed(s) && <div data-testid="score-unassessed"><Callout tone="warn">{unassessedNote(s)}</Callout></div>}
      <div className="a-auto">
        <Card title="Potencial de automatización" actions={<span className="a-big" style={{ fontSize: 22 }}>{fmt.pct(s.potential)}</span>}>
          <p className="small muted">Qué parte del trabajo se podría automatizar. Parte de 100% y se descuenta según cómo es el trabajo.</p>
          <Lines lines={s.potentialBreakdown} unit="pts" total={fmt.pct(s.potential)} />
        </Card>
        <Card title="Facilidad" actions={<span className="row" style={{ gap: 8 }}><span className="a-big" style={{ fontSize: 22 }}>{fmt.int(s.ease)}</span><BandBadge band={s.easeBand} /></span>}>
          <p className="small muted">Qué tan simple sería implementarlo, de 0 a 100.</p>
          <Lines lines={s.easeBreakdown} unit="pts" total={`${fmt.int(s.ease)} de 100`} />
        </Card>
      </div>

      <Card title="Valor y de dónde sale cada dato">
        <div className="a-form2">
          <div>
            <KV k="Casos por mes" v={fmt.dec(s.casesPerMonth)} />
            <div className="small muted" style={{ textAlign: 'right' }}>{VALUE_SOURCE_LABELS[s.casesSource]}</div>
            <KV k="Minutos por caso" v={fmt.minutes(s.minutesPerCase)} />
            <div className="small muted" style={{ textAlign: 'right' }}>{VALUE_SOURCE_LABELS[s.minutesSource]}</div>
            <KV k="Costo por hora usado" v={fmt.money(s.hourlyCost, cur)} />
          </div>
          <div>
            <KV k="Horas por año hoy" v={fmt.hours(s.hoursYearAsIs)} />
            <KV k="Horas por año recuperables" v={fmt.hours(s.benefitHoursYear)} />
            <KV k="Ahorro anual estimado" v={fmt.money(s.benefitMoneyYear, cur)} />
            <KV k="Equivale a personas a tiempo completo" v={fmt.dec(s.fteEquivalent)} />
          </div>
        </div>
      </Card>

      <div className="a-auto">
        <Card title="Confianza" actions={<Badge tone={s.confidence === 'alta' ? 'ok' : s.confidence === 'media' ? 'warn' : 'bad'}>{s.confidence[0].toUpperCase() + s.confidence.slice(1)}</Badge>}>
          <p className="muted" style={{ margin: 0 }}>{confText}</p>
          <div style={{ marginTop: 10 }}><span className="small muted">Recomendación según el puntaje: </span><ScoreRecBadge score={s} /></div>
        </Card>
        <Card title="Qué falta">
          {s.missing.length === 0
            ? <p className="muted" style={{ margin: 0 }}>No falta nada importante.</p>
            : <ul style={{ margin: 0, paddingLeft: 18 }}>{s.missing.map((x, i) => <li key={i}>{x}</li>)}</ul>}
        </Card>
      </div>
    </div>
  )
}

// ---------- Recomendación ----------
const ORIGIN_LABELS: Record<Candidate['origin'], string> = { ai: 'IA', rules: 'Reglas', manual: 'Manual' }

function CandidateTab({ form, setForm, dirty, evidence, busy, onSave, onRules, onAi, onRemove }: {
  form: CandForm; setForm: (f: CandForm) => void; dirty: boolean; evidence: Evidence[]; busy: string
  onSave: () => void; onRules: () => void; onAi: () => void; onRemove: () => void
}) {
  const set = <K extends keyof CandForm>(k: K, v: CandForm[K]): void => setForm({ ...form, [k]: v })
  const toggleEv = (id: string): void => set('evidenceIds', form.evidenceIds.includes(id) ? form.evidenceIds.filter((x) => x !== id) : [...form.evidenceIds, id])
  const flow: ReviewState[] = ['pending', 'validated', 'ready']
  const aiBusy = busy === 'ai'
  const locked = busy === 'ai' || busy === 'rules'

  return (
    <fieldset className="a-stack a-lock" disabled={locked} aria-busy={locked} data-testid="candidate-form">
      {aiBusy && <Callout>La IA está preparando la recomendación; puede tardar 1 o 2 minutos. Mientras tanto esta pestaña queda bloqueada para que no se pierda nada de lo que escribas.</Callout>}
      <div className="row wrap">
        <div className="grow">
          {form.exists
            ? <span className="row" style={{ gap: 8 }}><span className="small muted">Origen:</span><Badge tone={form.origin === 'ai' ? 'accent' : form.origin === 'rules' ? 'info' : 'neutral'}>{ORIGIN_LABELS[form.origin]}</Badge></span>
            : <span className="muted">Este proceso todavía no tiene recomendación. Sugerila o cargala a mano.</span>}
        </div>
        <Button onClick={onRules} busy={busy === 'rules'} data-testid="candidate-rules">Sugerir por reglas</Button>
        <Button onClick={onAi} busy={busy === 'ai'} data-testid="candidate-ai">Sugerir con IA</Button>
      </div>

      <Card title="Qué conviene hacer">
        <div className="col">
          <div className="a-form2">
            <Field label="Tratamiento">
              <select className="select" value={form.treatment} onChange={(e) => set('treatment', e.target.value as Treatment)} data-testid="candidate-treatment">
                {(Object.keys(TREATMENT_LABELS) as Treatment[]).map((t) => <option key={t} value={t}>{TREATMENT_LABELS[t]}</option>)}
              </select>
            </Field>
            <Field label={SHARE_FIELD_LABEL} hint={shareFieldHint(form.treatment)}>
              <input className="input" inputMode="decimal" value={form.sharePct} onChange={(e) => set('sharePct', e.target.value)} data-testid="candidate-share" />
            </Field>
          </div>
          <Field label="Justificación">
            <textarea className="textarea" value={form.rationale} onChange={(e) => set('rationale', e.target.value)} placeholder="Por qué este tratamiento, con la evidencia que lo respalda" data-testid="candidate-rationale" />
          </Field>
          <Field label="Supuestos">
            <textarea className="textarea" style={{ minHeight: 70 }} value={form.assumptions} onChange={(e) => set('assumptions', e.target.value)} placeholder="Qué tiene que ser cierto para que funcione" data-testid="candidate-assumptions" />
          </Field>
          <Group id="cand-review" label="Estado de revisión">
            <div className="a-review" data-testid="candidate-review">
              {flow.map((st, i) => (
                <span key={st} className="row" style={{ gap: 4 }}>
                  {i > 0 && <span className="a-arrow" aria-hidden="true">→</span>}
                  <button type="button" className={form.reviewState === st ? 'on' : ''} aria-pressed={form.reviewState === st} onClick={() => set('reviewState', st)} data-testid={`candidate-review-${st}`}>{REVIEW_LABELS[st]}</button>
                </span>
              ))}
              <span className="a-arrow" aria-hidden="true" style={{ margin: '0 4px' }}>·</span>
              <button type="button" className={form.reviewState === 'rejected' ? 'on rejected' : ''} aria-pressed={form.reviewState === 'rejected'} onClick={() => set('reviewState', 'rejected')} data-testid="candidate-review-rejected">{REVIEW_LABELS.rejected}</button>
            </div>
          </Group>
        </div>
      </Card>

      <Card title={`Evidencia vinculada (${form.evidenceIds.length})`}>
        {evidence.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>Todavía no hay citas ni datos vinculados a este proceso. Aparecen al extraer procesos de entrevistas o al importar registros y capturas.</p>
        ) : (
          <div className="a-evidence">
            {evidence.map((ev) => (
              <label key={ev.id} className="check">
                <input type="checkbox" checked={form.evidenceIds.includes(ev.id)} onChange={() => toggleEv(ev.id)} />
                <span>
                  <span className="quote" style={{ display: 'block', margin: 0 }}>{ev.quote || evidenceRefText(evidenceRefLabel(ev.ref)) || ev.sourceName}</span>
                  <span className="small muted">{ev.sourceName}{ev.quote && evidenceRefText(evidenceRefLabel(ev.ref)) ? ` · ${evidenceRefText(evidenceRefLabel(ev.ref))}` : ''}</span>
                  {isUnverifiedQuoteRef(ev.ref) && <span style={{ display: 'block', marginTop: 2 }}><Badge tone="warn">{UNVERIFIED_QUOTE_WARNING}</Badge></span>}
                </span>
              </label>
            ))}
          </div>
        )}
      </Card>

      <div className="row wrap">
        {form.exists && <Button variant="ghost" onClick={onRemove} busy={busy === 'candrm'} data-testid="candidate-remove">Quitar recomendación</Button>}
        <span className="grow" />
        {dirty && <span className="a-unsaved">Hay cambios sin guardar</span>}
        <Button variant="primary" onClick={onSave} busy={busy === 'cand'} disabled={form.exists && !dirty} data-testid="candidate-save">Guardar recomendación</Button>
      </div>
    </fieldset>
  )
}
