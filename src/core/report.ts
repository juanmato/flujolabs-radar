// Generador de informes: funciones puras (datos ya calculados -> texto).
// Sin Electron ni disco. Usa la regla de ahorro del motor (countsTowardSavings) para que
// totales, hoja de ruta y resumen digan lo mismo.

import {
  REVIEW_LABELS,
  TREATMENT_LABELS,
  evidenceRefLabel,
  type Candidate,
  type EaseBand,
  type Evidence,
  type Overview,
  type ProcessDetail,
  type ProcessMetrics,
  type ProcessScore,
  type ProcessSummary,
  type ProjectMeta,
  type Recommendation,
  type ScoreLine,
  type Treatment,
  type ValueSource,
  type VariantCount
} from '../shared/types'
import { countsTowardSavings } from './analysis'

// ======================================================================
// Utilidades
// ======================================================================

const DASH = '—'

function isNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function esc(s: unknown): string {
  if (s === null || s === undefined) return ''
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fmt(v: number | null | undefined, maxDecimals = 0): string {
  if (!isNum(v)) return DASH
  try {
    return new Intl.NumberFormat('es-AR', {
      maximumFractionDigits: maxDecimals,
      minimumFractionDigits: 0,
      useGrouping: 'always' as unknown as boolean
    }).format(v)
  } catch {
    return String(Math.round(v * 10 ** maxDecimals) / 10 ** maxDecimals)
  }
}

function fmtHours(v: number | null | undefined): string {
  if (!isNum(v)) return DASH
  return fmt(v, Math.abs(v) >= 100 ? 0 : 1)
}

function fmtPct(share: number | null | undefined, decimals = 0): string {
  if (!isNum(share)) return DASH
  return fmt(share * 100, decimals) + '%'
}

function fmtMoney(v: number | null | undefined, currency: string): string {
  if (!isNum(v)) return DASH
  try {
    return new Intl.NumberFormat('es-AR', {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
      useGrouping: 'always' as unknown as boolean
    }).format(v)
  } catch {
    return `${fmt(v, 0)} ${currency || ''}`.trim()
  }
}

function fmtDate(d: Date): string {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return ''
  try {
    return new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'long', year: 'numeric' }).format(d)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

function oneLine(s: unknown): string {
  return String(s ?? '').replace(/\s+/g, ' ').trim()
}

const SOURCE_TEXT: Record<ValueSource, string> = {
  log: 'medido en el registro del sistema',
  screen: 'medido en pantalla',
  declared: 'según lo que nos contaron',
  none: 'sin dato'
}
function sourceText(s: ValueSource | undefined): string {
  return SOURCE_TEXT[s ?? 'none'] ?? SOURCE_TEXT.none
}

const REC_LABEL: Record<Recommendation, string> = {
  priorizar: 'Priorizar',
  revisar: 'Revisar',
  diferir: 'Diferir',
  en_espera: 'En espera',
  sin_datos: 'Falta información'
}
const REC_COLOR: Record<Recommendation, string> = {
  priorizar: '#0f766e',
  revisar: '#b45309',
  diferir: '#64748b',
  en_espera: '#6d28d9',
  sin_datos: '#9f1239'
}
const BAND_LABEL: Record<EaseBand, string> = { facil: 'fácil', media: 'media', dificil: 'difícil' }

function recLabel(r: Recommendation): string {
  return REC_LABEL[r] ?? DASH
}
function recColor(r: Recommendation): string {
  return REC_COLOR[r] ?? '#64748b'
}

function treatmentLabel(c: Candidate | null | undefined): string {
  if (!c) return DASH
  return TREATMENT_LABELS[c.treatment] ?? DASH
}

function confidenceLabel(c: string | undefined): string {
  if (c === 'alta' || c === 'media' || c === 'baja') return c
  return DASH
}

function originText(c: Candidate): string {
  if (c.origin === 'ai') return 'sugerencia generada con inteligencia artificial'
  if (c.origin === 'rules') return 'sugerencia generada automáticamente por reglas'
  return 'cargada por una persona del equipo'
}

function isAutoPending(c: Candidate): boolean {
  return (c.origin === 'ai' || c.origin === 'rules') && c.reviewState === 'pending'
}

/** Tratamientos que no proponen automatizar: no tienen porcentaje de casos alcanzados ni ahorro. */
function isNoAutomation(t: Treatment | undefined): boolean {
  return t === 'keep_human' || t === 'need_more_info'
}

const AUTOMATING: ReadonlySet<Treatment> = new Set<Treatment>(['rule_workflow', 'agent_with_human', 'agent_full'])

/** Tratamientos para los que tiene sentido hablar del «porcentaje de casos que entran en la propuesta» (cobertura, no autonomía). */
const SHARE_TREATMENTS: ReadonlySet<Treatment> = new Set<Treatment>(['rule_workflow', 'agent_with_human', 'agent_full', 'assist_human'])

/**
 * Criterio de aceptación según el tratamiento. La cobertura (qué parte de los casos entra) no es lo mismo que la autonomía
 * (si una persona aprueba): con revisión humana o asistencia, nunca se exige resolver "sin intervención".
 */
export function acceptanceCriterion(t: Treatment, share: string | null): string {
  const n = share ?? 'el porcentaje acordado'
  switch (t) {
    case 'rule_workflow':
      return `- Al menos ${n} de los casos se procesan de punta a punta con las reglas, sin intervención manual; el resto se deriva a una persona.`
    case 'agent_full':
      return `- Al menos ${n} de los casos los resuelve el agente sin aprobación caso por caso, y una persona revisa una muestra periódica.`
    case 'agent_with_human':
      return `- Al menos ${n} de los casos llegan preparados por el agente y una persona los aprueba o corrige antes de que tengan efecto; ninguno se ejecuta sin esa aprobación.`
    case 'assist_human':
      return `- En al menos ${n} de los casos la persona recibe la preparación o sugerencia de la IA; la decisión y la ejecución siguen siendo humanas.`
    default:
      return `- Definir y acordar el porcentaje de casos que entran en la propuesta.`
  }
}

/** Nadie confirmó la evaluación del proceso: potencial y facilidad salen de valores supuestos o de una entrevista sin confirmar. */
function notAssessed(s: { assessed?: boolean } | null | undefined): boolean {
  return s?.assessed === false
}

type ScoreLike = Partial<Pick<ProcessScore, 'assessed' | 'assessmentState'>> | null | undefined

/**
 * Sin confirmar pero con datos de una extracción (assessmentState 'extracted'): se dice «dato de una entrevista, sin confirmar».
 * Con 'none' o sin el campo (datos viejos), los valores son los supuestos por defecto.
 */
function fromExtraction(s: ScoreLike): boolean {
  return notAssessed(s) && s?.assessmentState === 'extracted'
}

const NOT_ASSESSED = 'Sin evaluar'
const UNCONFIRMED = 'Sin confirmar'
const NOT_ASSESSED_TAG = `<span class="tag" style="background:#9f1239">${NOT_ASSESSED}</span>`
const UNCONFIRMED_TAG = `<span class="tag" style="background:#9f1239">${UNCONFIRMED}</span>`
/** Etiqueta corta del estado de la evaluación ('' si está confirmada). */
function assessLabel(s: ScoreLike): string {
  if (!notAssessed(s)) return ''
  return fromExtraction(s) ? UNCONFIRMED : NOT_ASSESSED
}
function assessTag(s: ScoreLike): string {
  if (!notAssessed(s)) return ''
  return fromExtraction(s) ? UNCONFIRMED_TAG : NOT_ASSESSED_TAG
}

/** Primera línea del alcance de la especificación según el tratamiento (cobertura, no autonomía). */
function scopeLine(t: Treatment, share: string): string {
  switch (t) {
    case 'rule_workflow':
      return `- Automatizar con reglas aproximadamente el **${share}** de los casos.`
    case 'agent_full':
      return `- Que el agente resuelva aproximadamente el **${share}** de los casos sin aprobación caso por caso.`
    case 'agent_with_human':
      return `- Que el agente prepare aproximadamente el **${share}** de los casos para que una persona los apruebe.`
    case 'assist_human':
      return `- Asistir con IA a la persona en aproximadamente el **${share}** de los casos.`
    default:
      return `- Casos que entran en la propuesta: aproximadamente el **${share}**.`
  }
}

/** Nombre de la fuente de una evidencia para mostrar. Las de pantalla no muestran el archivo (puede llevar el alias de la persona). */
/** Cita y referencia de una evidencia para mostrar. En las de pantalla se quitan nombres de equipo o de bucket (identifican a la persona). */
function evidenceQuote(e: Evidence): string {
  return e.sourceType === 'screen' ? oneLine(e.quote).replace(/^ActivityWatch en [^:]*:/, 'ActivityWatch:') : oneLine(e.quote)
}
function evidenceRef(e: Evidence): string {
  return e.sourceType === 'screen' ? '' : evidenceRefLabel(e.ref)
}

function evidenceSourceLabel(e: Evidence): string {
  if (e.sourceType === 'screen') return 'Medición en pantalla'
  return oneLine(e.sourceName)
}

/** Por qué el ahorro de un proceso no entra en los totales ('' si entra). */
function savingsExclusion(s: ProcessSummary): string {
  if (countsTowardSavings(s)) return ''
  const rec = s.score?.recommendation
  const t = s.candidate?.treatment
  if (rec === 'en_espera') return 'está en espera'
  if (rec === 'sin_datos') return 'falta información para calcularlo'
  if (t === 'keep_human') return 'se propone mantenerlo manual'
  if (t === 'need_more_info') return 'falta información para proponer un tratamiento'
  if (s.candidate?.reviewState === 'rejected') return 'la propuesta fue rechazada'
  if (rec === 'diferir') return 'se recomienda diferirlo'
  return 'no se propone automatizarlo por ahora'
}

/**
 * Explica el caso en que la etiqueta del puntaje y el tratamiento propuesto parecen decir cosas
 * opuestas (por ejemplo «Priorizar» + «Mantener manual»). Devuelve HTML ya escapado, o '' si no hay choque.
 */
function contradictionNote(rec: Recommendation, c: Candidate | null | undefined): string {
  if (!c) return ''
  const scoreSaysGo = rec === 'priorizar' || rec === 'revisar'
  const scoreSaysNo = rec === 'diferir' || rec === 'sin_datos'
  const why = oneLine(c.rationale)
  const recTxt = `«${esc(recLabel(rec))}»`
  const trTxt = `«${esc(treatmentLabel(c))}»`
  if (scoreSaysGo && isNoAutomation(c.treatment)) {
    return (
      `El puntaje da ${recTxt} porque solo mira los números (potencial y facilidad), pero el tratamiento propuesto es ${trTxt}. ` +
      (why
        ? `El motivo: ${esc(why)} Para decidir vale el tratamiento propuesto.`
        : `No hay una justificación cargada que lo explique: conviene revisarlo antes de decidir.`)
    )
  }
  if (scoreSaysNo && AUTOMATING.has(c.treatment)) {
    return (
      `El puntaje da ${recTxt}, pero el tratamiento propuesto es ${trTxt}. ` +
      (why
        ? `El motivo de la propuesta: ${esc(why)} Antes de avanzar conviene revisar los datos que bajan el puntaje.`
        : `No hay una justificación cargada que lo explique: conviene revisarlo antes de decidir.`)
    )
  }
  return ''
}

/**
 * Variantes para mostrar, con su porcentaje sobre el total de casos del origen que usa el motor
 * para `nVariants` y `topVariantShare` (registro si tiene 3 casos o más; si no, pantalla).
 * `metrics.variants` mezcla los dos orígenes y viene recortada, así que el total no se puede
 * sumar de ahí: se deduce de la variante principal (sus casos ÷ su porcentaje).
 */
function preferredVariants(m: ProcessMetrics | null | undefined, limit: number): { v: VariantCount; share: number | null }[] {
  // Con muy pocos casos el motor no mide variantes (nVariants = 0): no se muestra «0 formas distintas».
  if (!m || !isNum(m.nVariants) || m.nVariants <= 0) return []
  const origin: VariantCount['origin'] = isNum(m?.nCasesLog) && m.nCasesLog >= 3 ? 'system_log' : 'screen'
  const own = (m?.variants ?? [])
    .filter((v) => v && v.origin === origin && isNum(v.count))
    .sort((x, y) => y.count - x.count)
  if (!own.length) return []
  const topCount = own[0].count
  const topShare = m?.topVariantShare
  const total = isNum(topShare) && topShare > 0 && topCount > 0 ? topCount / topShare : null
  return own.slice(0, limit).map((v) => ({ v, share: total !== null ? Math.min(1, v.count / total) : null }))
}

function sign(n: number, decimals = 1): string {
  if (!isNum(n)) return DASH
  const abs = fmt(Math.abs(n), decimals)
  if (n > 0) return '+' + abs
  if (n < 0) return '−' + abs
  return abs
}

/** Lista de procesos del informe: los detalles, más los resúmenes de `top` que no tengan detalle. */
interface Item {
  s: ProcessSummary
  detail: ProcessDetail | null
}

function benefitKey(s: ProcessSummary): number {
  const m = s.score?.benefitMoneyYear
  if (isNum(m)) return m
  const h = s.score?.benefitHoursYear
  return isNum(h) ? h : -Infinity
}

function buildItems(overview: Overview, details: ProcessDetail[]): Item[] {
  const items: Item[] = []
  const seen = new Set<string>()
  for (const d of details ?? []) {
    items.push({ s: d, detail: d })
    seen.add(d.process.id)
  }
  for (const s of overview.top ?? []) {
    if (!seen.has(s.process.id)) items.push({ s, detail: null })
  }
  // Orden estable por ahorro anual (desc); sin dato al final.
  return items
    .map((it, i) => ({ it, i }))
    .sort((a, b) => {
      const ka = benefitKey(a.it.s)
      const kb = benefitKey(b.it.s)
      if (ka !== kb) return kb - ka
      return a.i - b.i
    })
    .map((x) => x.it)
}

function procName(s: ProcessSummary): string {
  const n = oneLine(s.process?.name)
  return n || 'Proceso sin nombre'
}

// ======================================================================
// Informe HTML
// ======================================================================

const CSS = `
:root{--acc:#0f766e;--acc-soft:#e6f4f2;--ink:#1f2937;--mute:#64748b;--line:#e2e8f0;--bg:#fff}
*{box-sizing:border-box}
html{background:#fff;color-scheme:light}
body{margin:0;background:#fff;color:var(--ink);font:14px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.doc{max-width:900px;margin:0 auto;padding:32px 36px 56px}
h1,h2,h3,h4{color:#0f172a;line-height:1.25;margin:0 0 .5em}
h2{font-size:22px;margin-top:2.2em;padding-bottom:.35em;border-bottom:2px solid var(--acc);color:var(--acc)}
h3{font-size:16px;margin-top:1.6em}
h4{font-size:14px;margin-top:1.2em;color:#334155}
p{margin:.5em 0}
.muted{color:var(--mute)}
.small{font-size:12px}
.cover{min-height:520px;display:flex;flex-direction:column;justify-content:center;border-left:8px solid var(--acc);padding:40px 36px;background:#fff}
.cover .kicker{letter-spacing:.14em;text-transform:uppercase;color:var(--acc);font-weight:600;font-size:13px}
.cover h1{font-size:42px;margin:.3em 0 .6em}
.cover .client{font-size:24px;font-weight:600}
.cover .meta{margin-top:1.6em;color:var(--mute);font-size:15px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:14px;margin:18px 0}
.kpi{border:1px solid var(--line);border-top:4px solid var(--acc);border-radius:8px;padding:14px 16px;background:#fff;page-break-inside:avoid;break-inside:avoid}
.kpi .v{font-size:30px;font-weight:700;color:var(--acc);line-height:1.1}
.kpi .l{font-size:12.5px;color:var(--mute);margin-top:6px}
.box{border:1px solid var(--line);background:var(--acc-soft);border-radius:8px;padding:14px 18px;margin:18px 0;page-break-inside:avoid;break-inside:avoid}
.box h3{margin-top:0}
.card{border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:12px 0;background:#fff;page-break-inside:avoid;break-inside:avoid}
table{width:100%;border-collapse:collapse;margin:10px 0;page-break-inside:avoid;break-inside:avoid}
th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f1f5f9;font-size:12px;color:#334155;font-weight:600}
td.n,th.n{text-align:right;white-space:nowrap}
.wide{overflow-x:auto}
.rank{font-size:12px}
.rank th,.rank td{padding:5px 6px}
.tag{display:inline-block;padding:1px 9px;border-radius:999px;color:#fff;font-size:12px;font-weight:600;white-space:nowrap}
.chart{margin:12px 0;page-break-inside:avoid;break-inside:avoid}
.chart svg{width:100%;height:auto;display:block}
.legend{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin:12px 0;padding:0;list-style:none;font-size:13px}
.legend li{display:flex;gap:8px;align-items:baseline;page-break-inside:avoid;break-inside:avoid}
.badge{display:inline-block;min-width:22px;height:22px;line-height:22px;border-radius:11px;color:#fff;text-align:center;font-size:12px;font-weight:700;flex:none}
.phase{margin:14px 0;page-break-inside:avoid;break-inside:avoid}
.phase h3{margin:0 0 6px}
.phase ul{margin:4px 0 0;padding-left:20px}
ul.plain{padding-left:20px;margin:.4em 0}
li{margin:3px 0}
.ficha{page-break-before:always;break-before:page;padding-top:8px}
.fichas-head + .ficha{page-break-before:auto;break-before:auto}
.ficha h2{margin-top:0}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.sum li{list-style:none}
.pos{color:#0f766e;font-weight:600}
.neg{color:#b91c1c;font-weight:600}
blockquote{margin:8px 0;padding:6px 12px;border-left:3px solid var(--acc);background:#f8fafc;page-break-inside:avoid;break-inside:avoid}
blockquote footer{font-size:12px;color:var(--mute);margin-top:2px}
.notice{border-left:4px solid #b45309;background:#fffbeb;padding:8px 12px;margin:10px 0;border-radius:4px;page-break-inside:avoid;break-inside:avoid}
@page{size:A4;margin:16mm 14mm}
@media screen and (max-width:640px){.cols,.legend{grid-template-columns:1fr}.doc{padding:16px}}
@media print{
  body{font-size:12.5px}
  .doc{max-width:none;padding:0}
  .cover{min-height:240mm;page-break-after:always;break-after:page}
  h2{page-break-after:avoid;break-after:avoid}
  h3,h4{page-break-after:avoid;break-after:avoid}
  .wide{overflow:visible}
  .rank{font-size:10.5px}
  .kpi .v{font-size:24px}
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
}
`

function tag(r: Recommendation): string {
  return `<span class="tag" style="background:${recColor(r)}">${esc(recLabel(r))}</span>`
}

function kpi(value: string, label: string): string {
  return `<div class="kpi"><div class="v">${esc(value)}</div><div class="l">${esc(label)}</div></div>`
}

function ul(items: string[], cls = 'plain'): string {
  if (!items.length) return ''
  return `<ul class="${cls}">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`
}

// ---------------------------------------------------------------- fases

type Phase = 'f1' | 'f2' | 'f3' | 'espera' | 'no' | 'faltainfo'

function phaseOf(s: ProcessSummary): Phase {
  const rec = s.score?.recommendation
  const band = s.score?.easeBand
  if (rec === 'sin_datos') return 'faltainfo'
  if (rec === 'en_espera') return 'espera'
  if (s.candidate?.treatment === 'need_more_info') return 'faltainfo'
  if (rec === 'diferir' || s.candidate?.treatment === 'keep_human') return 'no'
  // Las fases 1 a 3 son exactamente los procesos cuyo ahorro entra en los totales del resumen.
  if (!countsTowardSavings(s)) return 'no'
  if (rec === 'priorizar') return band === 'facil' ? 'f1' : 'f2'
  // revisar
  return band === 'facil' || band === 'media' ? 'f2' : 'f3'
}

// ---------------------------------------------------------------- gráfico

function scatter(
  project: ProjectMeta,
  items: Item[],
  numbers: Map<ProcessSummary, number>
): { svg: string; plotted: Item[] } {
  const plotted = items.filter(
    (it) =>
      it.s.score?.recommendation !== 'sin_datos' && isNum(it.s.score?.ease) && isNum(it.s.score?.potential)
  )
  const W = 760
  const H = 470
  const x0 = 64
  const x1 = 736
  const y0 = 16
  const y1 = 410
  const pw = x1 - x0
  const ph = y1 - y0
  const pt = isNum(project.weights?.potentialThreshold) ? project.weights.potentialThreshold : 0.6
  const et = isNum(project.weights?.easeThreshold) ? project.weights.easeThreshold : 65
  const sx = (e: number) => x0 + (Math.max(0, Math.min(100, e)) / 100) * pw
  const sy = (p: number) => y1 - Math.max(0, Math.min(1, p)) * ph
  const tx = sx(et)
  const ty = sy(pt)
  const maxB = Math.max(0, ...plotted.map((p) => (isNum(p.s.score.benefitHoursYear) ? p.s.score.benefitHoursYear : 0)))

  const parts: string[] = []
  parts.push(
    `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Mapa de prioridades: facilidad contra potencial de ahorro" font-family="-apple-system,Segoe UI,Roboto,Arial,sans-serif">`
  )
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>`)
  // cuadrantes
  parts.push(`<rect x="${tx}" y="${y0}" width="${x1 - tx}" height="${ty - y0}" fill="#e6f4f2"/>`)
  parts.push(`<rect x="${x0}" y="${y0}" width="${tx - x0}" height="${ty - y0}" fill="#fff7ed"/>`)
  parts.push(`<rect x="${tx}" y="${ty}" width="${x1 - tx}" height="${y1 - ty}" fill="#fff7ed"/>`)
  parts.push(`<rect x="${x0}" y="${ty}" width="${tx - x0}" height="${y1 - ty}" fill="#f1f5f9"/>`)
  parts.push(`<rect x="${x0}" y="${y0}" width="${pw}" height="${ph}" fill="none" stroke="#cbd5e1"/>`)
  // ejes y marcas
  for (const t of [0, 25, 50, 75, 100]) {
    parts.push(`<line x1="${sx(t)}" y1="${y1}" x2="${sx(t)}" y2="${y1 + 5}" stroke="#94a3b8"/>`)
    parts.push(`<text x="${sx(t)}" y="${y1 + 19}" font-size="12" fill="#64748b" text-anchor="middle">${t}</text>`)
    parts.push(`<line x1="${x0 - 5}" y1="${sy(t / 100)}" x2="${x0}" y2="${sy(t / 100)}" stroke="#94a3b8"/>`)
    parts.push(`<text x="${x0 - 9}" y="${sy(t / 100) + 4}" font-size="12" fill="#64748b" text-anchor="end">${t}%</text>`)
  }
  parts.push(
    `<text x="${(x0 + x1) / 2}" y="${H - 16}" font-size="13" fill="#334155" text-anchor="middle" font-weight="600">Facilidad de automatizar (0 a 100)</text>`
  )
  parts.push(
    `<text transform="translate(16 ${(y0 + y1) / 2}) rotate(-90)" font-size="13" fill="#334155" text-anchor="middle" font-weight="600">Potencial de ahorro (%)</text>`
  )
  // umbrales
  parts.push(`<line x1="${tx}" y1="${y0}" x2="${tx}" y2="${y1}" stroke="#0f766e" stroke-width="1.5" stroke-dasharray="6 5"/>`)
  parts.push(`<line x1="${x0}" y1="${ty}" x2="${x1}" y2="${ty}" stroke="#0f766e" stroke-width="1.5" stroke-dasharray="6 5"/>`)
  parts.push(`<text x="${tx + 4}" y="${y1 - 6}" font-size="11" fill="#0f766e">facilidad ${esc(fmt(et))}</text>`)
  parts.push(`<text x="${x1 - 4}" y="${ty - 5}" font-size="11" fill="#0f766e" text-anchor="end">potencial ${esc(fmt(pt * 100))}%</text>`)
  // rótulos de cuadrantes
  const ql = (x: number, y: number, anchor: string, txt: string) =>
    `<text x="${x}" y="${y}" font-size="14" font-weight="700" fill="#475569" fill-opacity=".55" text-anchor="${anchor}" letter-spacing="1.5">${txt}</text>`
  parts.push(ql(x1 - 10, y0 + 22, 'end', 'PRIORIZAR'))
  parts.push(ql(x0 + 10, y0 + 22, 'start', 'REVISAR'))
  parts.push(ql(x1 - 10, y1 - 10, 'end', 'REVISAR'))
  parts.push(ql(x0 + 10, y1 - 10, 'start', 'DIFERIR'))
  // círculos (los más grandes primero para que los chicos queden arriba)
  const order = [...plotted].sort(
    (a, b) => (b.s.score.benefitHoursYear ?? 0) - (a.s.score.benefitHoursYear ?? 0)
  )
  for (const it of order) {
    const sc = it.s.score
    const b = isNum(sc.benefitHoursYear) ? sc.benefitHoursYear : 0
    const r = 10 + (maxB > 0 ? 16 * Math.sqrt(b / maxB) : 0)
    const n = numbers.get(it.s) ?? 0
    const cx = sx(sc.ease)
    const cy = sy(sc.potential)
    parts.push(
      `<circle class="dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="${recColor(sc.recommendation)}" fill-opacity=".85" stroke="#fff" stroke-width="1.5"><title>${esc(n)}. ${esc(procName(it.s))}</title></circle>`
    )
    parts.push(
      `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(1)}" font-size="12" font-weight="700" fill="#fff" text-anchor="middle">${n}</text>`
    )
  }
  parts.push('</svg>')
  return { svg: parts.join(''), plotted }
}

// ---------------------------------------------------------------- hallazgos

function findings(items: Item[]): string[] {
  const out: string[] = []
  const a: string[] = []
  const b: string[] = []
  const c: string[] = []
  const d: string[] = []
  for (const it of items) {
    const m = it.s.metrics
    const name = `<strong>${esc(procName(it.s))}</strong>`
    if (!m) continue
    for (const x of m.declaredVsObserved ?? []) {
      if (isNum(x.declaredMinutes) && isNum(x.observedMinutes) && x.declaredMinutes > 0) {
        const diff = (x.observedMinutes - x.declaredMinutes) / x.declaredMinutes
        if (Math.abs(diff) > 0.4) {
          a.push(
            `En ${name}, el paso «${esc(oneLine(x.activity))}»: nos dijeron que lleva ${esc(fmt(x.declaredMinutes, 1))} min y lo medimos en ${esc(fmt(x.observedMinutes, 1))} min (${esc(fmt(Math.abs(diff) * 100))}% ${diff > 0 ? 'más' : 'menos'} de lo contado).`
          )
        }
      }
    }
    for (const u of m.undeclared ?? []) {
      b.push(
        `En ${name} se observó la tarea «${esc(oneLine(u.activity))}» (${esc(fmt(u.nCases))} ${u.nCases === 1 ? 'caso' : 'casos'}) que nadie mencionó en las entrevistas.`
      )
    }
    if (isNum(m.topVariantShare) && m.topVariantShare < 0.6 && m.nVariants > 1) {
      c.push(
        `${name} se hace de ${esc(fmt(m.nVariants))} formas distintas; la más común cubre solo el ${esc(fmtPct(m.topVariantShare))} de los casos. Conviene ordenarlo antes de automatizar.`
      )
    }
    if (isNum(m.clipboardPerCase) && m.clipboardPerCase >= 3) {
      d.push(
        `${name} tiene mucho copiar y pegar: unas ${esc(fmt(m.clipboardPerCase, 1))} veces por caso, señal de datos que se pasan a mano de un sistema a otro.`
      )
    }
    if (isNum(m.appSwitchesPerCase) && m.appSwitchesPerCase >= 10) {
      d.push(
        `${name} obliga a saltar entre aplicaciones unas ${esc(fmt(m.appSwitchesPerCase, 1))} veces por caso.`
      )
    }
  }
  if (a.length) out.push('<h3>Lo que nos contaron no coincide con lo que medimos</h3>' + ul(a))
  if (b.length) out.push('<h3>Trabajo que nadie mencionó</h3>' + ul(b))
  if (c.length) out.push('<h3>Procesos que se hacen de muchas maneras</h3>' + ul(c))
  if (d.length) out.push('<h3>Mucho copiar y pegar o cambio de aplicación</h3>' + ul(d))
  return out
}

// ---------------------------------------------------------------- ficha

function breakdownList(start: string, lines: ScoreLine[], result: string, unit: string): string {
  const rows = (lines ?? []).map((l) => {
    const cls = l.delta > 0 ? 'pos' : l.delta < 0 ? 'neg' : ''
    return `<li><span class="${cls}">${esc(sign(l.delta, 1))} ${esc(unit)}</span> &nbsp;${esc(oneLine(l.label))}${l.detail ? ` <span class="muted small">— ${esc(oneLine(l.detail))}</span>` : ''}</li>`
  })
  return `<ul class="plain sum"><li><strong>${esc(start)}</strong></li>${rows.join('')}<li><strong>= ${esc(result)}</strong></li></ul>`
}

/** Una cita que la IA propuso y no aparece en el texto de la fuente: no se presenta como respaldo. */
const isUnverified = (e: Evidence): boolean => /cita no verificada/.test(e.ref)

/**
 * Evidencia que se muestra en la ficha. Si la recomendación vincula evidencias, se muestran solo esas (las verificadas):
 * si todas las vinculadas son citas no verificadas, no se muestra otra en su lugar, para no presentar un respaldo distinto.
 * Sin evidencias vinculadas, se muestran las verificadas del proceso.
 */
/** Ids vinculados por la recomendación que todavía existen (al borrar una fuente, su evidencia desaparece). */
function linkedIds(d: ProcessDetail): Set<string> {
  const existing = new Set((d.evidence ?? []).map((e) => e.id))
  return new Set((d.candidate?.evidenceIds ?? []).filter((id) => existing.has(id)))
}

function evidenceFor(d: ProcessDetail): Evidence[] {
  const all = (d.evidence ?? []).filter((e) => !isUnverified(e))
  const ids = linkedIds(d)
  if (!ids.size) return all.slice(0, 10)
  return all.filter((e) => ids.has(e.id)).slice(0, 10)
}

/** ¿La recomendación vincula evidencias existentes y ninguna está verificada? */
function citesOnlyUnverified(d: ProcessDetail): boolean {
  const ids = linkedIds(d)
  if (!ids.size) return false
  return !(d.evidence ?? []).some((e) => ids.has(e.id) && !isUnverified(e))
}

function ficha(project: ProjectMeta, n: number, d: ProcessDetail): string {
  const sc = d.score
  const m = d.metrics
  const a = d.assessment
  const cur = project.currency
  const p: string[] = []
  p.push(`<section class="ficha">`)
  const unassessed = notAssessed(sc)
  const extracted = fromExtraction(sc)
  p.push(`<h2>${n}. ${esc(procName(d))} ${tag(sc.recommendation)}${unassessed ? ` ${assessTag(sc)}` : ''}</h2>`)
  if (unassessed && extracted) {
    p.push(
      `<div class="notice"><strong>${UNCONFIRMED}:</strong> la evaluación de este proceso sale de lo que se contó en una entrevista y nadie la confirmó todavía. El potencial y la facilidad usan esos datos sin confirmar, así que el puntaje es provisorio y no se recomienda priorizarlo hasta confirmarla.</div>`
    )
  } else if (unassessed) {
    p.push(
      `<div class="notice"><strong>${NOT_ASSESSED}:</strong> todavía no se cargó la evaluación de este proceso. El potencial y la facilidad usan valores supuestos, así que el puntaje es provisorio y no se recomienda priorizarlo hasta evaluarlo.</div>`
    )
  }
  p.push(
    `<p>${d.process.description ? esc(oneLine(d.process.description)) : '<span class="muted">Sin descripción cargada.</span>'}</p>`
  )
  p.push(
    `<p class="small muted">Responsable: ${d.process.owner ? esc(oneLine(d.process.owner)) : DASH}${isNum(a?.peopleCount) ? ` · Personas que lo hacen: ${esc(fmt(a.peopleCount))}` : ''}</p>`
  )

  // Los números
  p.push(`<h3>Los números</h3>`)
  p.push(`<table><thead><tr><th>Dato</th><th class="n">Valor</th><th>De dónde sale</th></tr></thead><tbody>`)
  p.push(
    `<tr><td>Veces por mes</td><td class="n">${esc(fmt(sc.casesPerMonth, 1))}</td><td>${esc(sourceText(sc.casesSource))}</td></tr>`
  )
  p.push(
    `<tr><td>Minutos por vez</td><td class="n">${esc(fmt(sc.minutesPerCase, 1))}</td><td>${esc(sourceText(sc.minutesSource))}</td></tr>`
  )
  p.push(
    `<tr><td>Horas por año que consume hoy</td><td class="n">${esc(fmtHours(sc.hoursYearAsIs))}</td><td>calculado con los dos datos anteriores${a && isNum(a.reworkRate) && a.reworkRate > 0 ? (sc.minutesSource === 'declared' ? `, sumando ${esc(fmtPct(a.reworkRate))} de repetición de trabajo` : sc.minutesSource === 'screen' || sc.minutesSource === 'log' ? ', sin sumar repetición de trabajo porque el tiempo medido ya la incluye' : '') : ''}${a && isNum(a.reviewMinutesPerCase) && a.reviewMinutesPerCase > 0 ? ` y ${esc(fmt(a.reviewMinutesPerCase, 1))} min de revisión por vez` : ''}</td></tr>`
  )
  p.push(
    `<tr><td>Costo por hora</td><td class="n">${esc(fmtMoney(sc.hourlyCost, cur))}</td><td>${a && isNum(a.hourlyCost) ? 'definido para este proceso' : 'valor por defecto del proyecto'}</td></tr>`
  )
  p.push(
    `<tr><td>Horas por año recuperables</td><td class="n">${esc(fmtHours(sc.benefitHoursYear))}</td><td>horas de hoy × potencial</td></tr>`
  )
  p.push(
    `<tr><td>Ahorro anual estimado</td><td class="n">${esc(fmtMoney(sc.benefitMoneyYear, cur))}</td><td>horas recuperables × costo por hora</td></tr>`
  )
  if (isNum(sc.fteEquivalent)) {
    p.push(
      `<tr><td>Equivale a</td><td class="n">${esc(fmt(sc.fteEquivalent, 2))}</td><td>personas a tiempo completo</td></tr>`
    )
  }
  p.push(`</tbody></table>`)
  p.push(
    `<p>Nivel de confianza: <strong>${esc(confidenceLabel(sc.confidence))}</strong>. Fuentes con datos: ${
      [m?.sources?.declared ? 'entrevistas y declaraciones' : '', m?.sources?.log ? 'registro del sistema' : '', m?.sources?.screen ? 'observación en pantalla' : '']
        .filter(Boolean)
        .join(', ') || 'ninguna todavía'
    }.</p>`
  )

  // Desglose
  const supTxt = unassessed
    ? ` <span class="muted small">(${extracted ? 'dato de una entrevista, sin confirmar' : `${NOT_ASSESSED.toLowerCase()}, supuesto`})</span>`
    : ''
  p.push(`<div class="cols"><div class="card"><h4>Potencial: ${esc(fmtPct(sc.potential))}${supTxt}</h4>`)
  p.push(
    breakdownList('Se parte de 100', sc.potentialBreakdown, fmtPct(sc.potential), 'pts')
  )
  p.push(`</div><div class="card"><h4>Facilidad: ${esc(fmt(sc.ease))} (${esc(BAND_LABEL[sc.easeBand] ?? DASH)})${supTxt}</h4>`)
  p.push(breakdownList('Se parte de 100', sc.easeBreakdown, fmt(sc.ease), 'pts'))
  p.push(`</div></div>`)

  // Pasos
  p.push(`<h3>Pasos tal como los describieron</h3>`)
  if (d.steps?.length) {
    p.push(
      `<table><thead><tr><th>Paso</th><th>Quién</th><th>Sistema</th><th class="n">Min.</th><th>Regla</th></tr></thead><tbody>`
    )
    ;[...d.steps]
      .sort((x, y) => x.order - y.order)
      .forEach((s, i) => {
        p.push(
          `<tr><td>${i + 1}. ${esc(oneLine(s.activity))}</td><td>${esc(oneLine(s.role)) || DASH}</td><td>${esc(oneLine(s.application)) || DASH}</td><td class="n">${esc(fmt(s.declaredMinutes, 1))}</td><td>${esc(oneLine(s.rule)) || DASH}</td></tr>`
        )
      })
    p.push(`</tbody></table>`)
  } else {
    p.push(`<p class="muted">Todavía no se cargaron los pasos de este proceso.</p>`)
  }

  // Contado vs medido
  const dvo = (m?.declaredVsObserved ?? []).filter((x) => isNum(x.declaredMinutes) || isNum(x.observedMinutes))
  if (dvo.length) {
    p.push(`<h3>Lo que nos contaron frente a lo que medimos</h3>`)
    p.push(
      `<table><thead><tr><th>Paso</th><th class="n">Contado (min)</th><th class="n">Medido (min)</th><th class="n">Veces observado</th><th class="n">Diferencia</th></tr></thead><tbody>`
    )
    for (const x of dvo) {
      let diff = DASH
      if (isNum(x.declaredMinutes) && isNum(x.observedMinutes) && x.declaredMinutes > 0) {
        const r = (x.observedMinutes - x.declaredMinutes) / x.declaredMinutes
        diff = `${r > 0 ? '+' : r < 0 ? '−' : ''}${fmt(Math.abs(r) * 100)}%`
      }
      p.push(
        `<tr><td>${esc(oneLine(x.activity))}</td><td class="n">${esc(fmt(x.declaredMinutes, 1))}</td><td class="n">${esc(fmt(x.observedMinutes, 1))}</td><td class="n">${esc(fmt(x.observedCount))}</td><td class="n">${esc(diff)}</td></tr>`
      )
    }
    p.push(`</tbody></table>`)
  }

  // No mencionado
  if (m?.undeclared?.length) {
    p.push(`<h3>Trabajo que nadie mencionó</h3>`)
    p.push(
      ul(
        m.undeclared.map(
          (u) => `${esc(oneLine(u.activity))} <span class="muted">(visto en ${esc(fmt(u.nCases))} ${u.nCases === 1 ? 'caso' : 'casos'})</span>`
        )
      )
    )
  }

  // Variantes (solo las del origen con el que se calcularon nVariants y topVariantShare)
  const vars = preferredVariants(m, 3)
  if (vars.length) {
    const vOrigin = vars[0].v.origin === 'screen' ? 'pantalla' : 'registro del sistema'
    p.push(`<h3>Formas distintas de hacerlo</h3>`)
    p.push(
      `<p class="small muted">Se encontraron ${esc(fmt(m.nVariants))} formas distintas en los casos vistos en ${vOrigin}. Estas son las más frecuentes:</p>`
    )
    p.push(`<table><thead><tr><th>Recorrido</th><th class="n">Casos</th><th class="n">% de los casos</th><th>Visto en</th></tr></thead><tbody>`)
    for (const { v, share } of vars) {
      p.push(
        `<tr><td>${esc(oneLine(v.variant))}</td><td class="n">${esc(fmt(v.count))}</td><td class="n">${esc(fmtPct(share))}</td><td>${vOrigin}</td></tr>`
      )
    }
    p.push(`</tbody></table>`)
  }

  // Recomendación
  p.push(`<h3>Recomendación</h3>`)
  const c = d.candidate
  if (!c) {
    p.push(`<p class="muted">Todavía no hay una propuesta de tratamiento para este proceso.</p>`)
  } else {
    p.push(
      `<table><tbody><tr><th>Tratamiento propuesto</th><td>${esc(treatmentLabel(c))}</td></tr>` +
        (isNum(c.automatableShare) && SHARE_TREATMENTS.has(c.treatment)
          ? `<tr><th>Casos alcanzados por la propuesta</th><td>${esc(fmtPct(c.automatableShare))}</td></tr>`
          : '') +
        `<tr><th>Estado de revisión</th><td>${esc(REVIEW_LABELS[c.reviewState] ?? DASH)}</td></tr>` +
        `<tr><th>Origen</th><td>${esc(originText(c))}</td></tr></tbody></table>`
    )
    if (isAutoPending(c)) {
      p.push(`<div class="notice">Sugerencia automática pendiente de revisión: todavía no la validó una persona del equipo.</div>`)
    }
    const clash = contradictionNote(sc.recommendation, c)
    if (clash) p.push(`<div class="notice"><strong>Por qué no coinciden la recomendación y el tratamiento:</strong> ${clash}</div>`)
    p.push(`<p><strong>Por qué:</strong> ${c.rationale ? esc(oneLine(c.rationale)) : '<span class="muted">sin justificación cargada</span>'}</p>`)
    p.push(`<p><strong>Supuestos:</strong> ${c.assumptions ? esc(oneLine(c.assumptions)) : '<span class="muted">sin supuestos cargados</span>'}</p>`)
  }

  // Evidencia
  const evs = evidenceFor(d)
  if (!evs.length && citesOnlyUnverified(d)) {
    p.push(`<h3>Evidencia citada</h3>`)
    p.push(`<p class="muted">La recomendación solo se apoya en citas que no aparecen en el texto de la fuente; no se muestran como evidencia hasta confirmarlas con la persona entrevistada.</p>`)
  }
  if (evs.length) {
    p.push(`<h3>Evidencia citada</h3>`)
    for (const e of evs) {
      p.push(
        `<blockquote>«${esc(evidenceQuote(e))}»<footer>${esc(evidenceSourceLabel(e)) || 'fuente sin nombre'}${evidenceRef(e) ? ` · ${esc(oneLine(evidenceRef(e)))}` : ''}</footer></blockquote>`
      )
    }
  }

  // Qué falta
  p.push(`<h3>Qué falta para afinar este número</h3>`)
  if (sc.missing?.length) p.push(ul(sc.missing.map((x) => esc(oneLine(x)))))
  else p.push(`<p class="muted">No detectamos datos pendientes importantes.</p>`)

  p.push(`</section>`)
  return p.join('\n')
}

// ---------------------------------------------------------------- informe

export function renderReportHtml(
  overview: Overview,
  details: ProcessDetail[],
  opts?: { generatedAt?: Date; agencyName?: string }
): string {
  const project = overview.project
  const cur = project.currency
  const items = buildItems(overview, details ?? [])
  const numbers = new Map<ProcessSummary, number>()
  items.forEach((it, i) => numbers.set(it.s, i + 1))
  const date = fmtDate(opts?.generatedAt ?? new Date())
  const agency = opts?.agencyName ? oneLine(opts.agencyName) : ''
  const w = project.weights
  const hoursPerPerson = (isNum(project.workdaysPerYear) ? project.workdaysPerYear : 0) * (isNum(project.hoursPerDay) ? project.hoursPerDay : 0)

  const totalAsIs = isNum(overview.totalHoursYearAsIs) ? overview.totalHoursYearAsIs : 0
  const totalBenefit = isNum(overview.totalBenefitHoursYear) ? overview.totalBenefitHoursYear : 0
  const totalMoney = isNum(overview.totalBenefitMoneyYear) ? overview.totalBenefitMoneyYear : 0
  const nProc = items.length
  // Procesos para empezar: los que están en las fases de trabajo con la etiqueta «Priorizar».
  const nPrior = items.filter((it) => it.s.score?.recommendation === 'priorizar' && ['f1', 'f2', 'f3'].includes(phaseOf(it.s))).length

  const h: string[] = []
  h.push(`<!doctype html>`)
  h.push(`<html lang="es"><head><meta charset="utf-8">`)
  h.push(`<meta name="viewport" content="width=device-width, initial-scale=1">`)
  h.push(`<meta name="color-scheme" content="light">`)
  h.push(`<title>Diagnóstico de automatización — ${esc(oneLine(project.client))}</title>`)
  h.push(`<style>${CSS}</style></head><body><div class="doc">`)

  // 1. Portada
  h.push(`<header class="cover">`)
  h.push(`<div class="kicker">Informe para la dirección</div>`)
  h.push(`<h1>Diagnóstico de automatización</h1>`)
  h.push(`<div class="client">${esc(oneLine(project.client)) || 'Cliente sin nombre'}</div>`)
  h.push(`<div>Proyecto: ${esc(oneLine(project.name)) || DASH}</div>`)
  h.push(`<div class="meta">${date ? esc(date) : ''}${agency ? `${date ? ' · ' : ''}Preparado por ${esc(agency)}` : ''}</div>`)
  h.push(`</header>`)

  // 2. Resumen
  h.push(`<section><h2>Resumen</h2>`)
  h.push(`<div class="kpis">`)
  h.push(kpi(fmtHours(totalAsIs), 'horas por año que hoy consumen los procesos relevados'))
  h.push(kpi(fmtHours(totalBenefit), 'horas por año que se pueden recuperar'))
  h.push(kpi(fmtMoney(totalMoney, cur), 'ahorro anual estimado'))
  h.push(kpi(`${fmt(nProc)} / ${fmt(nPrior)}`, 'procesos relevados / procesos que recomendamos priorizar'))
  h.push(`</div>`)
  if (nProc > 0) {
    h.push(
      `<p class="small muted">Las horas recuperables y el ahorro suman solo los procesos de las fases 1 a 3 de la hoja de ruta (para priorizar o revisar). No incluyen los procesos en espera, los diferidos, los que conviene mantener manuales, los que necesitan más información ni las propuestas rechazadas.</p>`
    )
  }
  if (nProc === 0) {
    h.push(`<p>Todavía no hay procesos relevados en este proyecto, así que no hay cifras para mostrar.</p>`)
  } else {
    const pctRec = totalAsIs > 0 ? Math.round((totalBenefit / totalAsIs) * 100) : null
    const fte = hoursPerPerson > 0 ? totalAsIs / hoursPerPerson : null
    h.push(
      `<p>Relevamos <strong>${esc(fmt(nProc))}</strong> ${nProc === 1 ? 'proceso' : 'procesos'} de ${esc(oneLine(project.client)) || 'la empresa'}. Hoy consumen unas <strong>${esc(fmtHours(totalAsIs))} horas por año</strong>${isNum(fte) && fte > 0 ? `, el equivalente a ${esc(fmt(fte, 1))} ${fte === 1 ? 'persona' : 'personas'} trabajando a tiempo completo` : ''}. Estimamos que se podrían recuperar <strong>${esc(fmtHours(totalBenefit))} horas por año</strong>${pctRec !== null ? ` (${esc(fmt(pctRec))}% del total)` : ''}, lo que representa un ahorro de <strong>${esc(fmtMoney(totalMoney, cur))} por año</strong>. ${
        nPrior > 0
          ? `Recomendamos empezar por ${nPrior === 1 ? 'el proceso' : `los ${esc(fmt(nPrior))} procesos`} de la fase 1 y 2 de la hoja de ruta con la etiqueta «Priorizar»: ${nPrior === 1 ? 'tiene' : 'tienen'} mucho para ganar y ${nPrior === 1 ? 'es' : 'son'} relativamente ${nPrior === 1 ? 'fácil' : 'fáciles'} de automatizar.`
          : 'Por ahora ningún proceso reúne a la vez mucho potencial y buena facilidad; en las secciones siguientes se explica qué conviene hacer con cada uno.'
      }</p>`
    )
  }
  h.push(`<div class="box"><h3>Cómo leer este informe</h3><ul class="plain">`)
  h.push(`<li><strong>Potencial</strong>: qué parte del tiempo que hoy se dedica a un proceso se podría ahorrar con la propuesta. Va de 0 a 100%.</li>`)
  h.push(`<li><strong>Facilidad</strong>: qué tan simple sería automatizarlo (pocas aplicaciones, trabajo estable, buena documentación, sistemas que se pueden conectar). Va de 0 a 100.</li>`)
  h.push(`<li>Todas las cifras son <strong>estimaciones</strong> hechas con supuestos que mostramos en cada ficha y en la sección «Método y supuestos». Si un dato cambia, el resultado cambia.</li>`)
  h.push(`</ul></div></section>`)

  // 3. Mapa
  const sc = scatter(project, items, numbers)
  h.push(`<section><h2>Mapa de prioridades</h2>`)
  h.push(`<p>Cada círculo es un proceso. Cuanto más a la derecha, más fácil de automatizar; cuanto más arriba, más tiempo se puede ahorrar. El tamaño indica las horas por año que se recuperarían. Las líneas punteadas marcan los umbrales que usamos para recomendar (potencial ${esc(fmt((w?.potentialThreshold ?? 0.6) * 100))}% y facilidad ${esc(fmt(w?.easeThreshold ?? 65))}).</p>`)
  if (sc.plotted.length) {
    h.push(`<div class="chart">${sc.svg}</div>`)
    h.push(`<ol class="legend" style="list-style:none">`)
    for (const it of sc.plotted) {
      const n = numbers.get(it.s)
      h.push(
        `<li><span class="badge" style="background:${recColor(it.s.score.recommendation)}">${n}</span><span>${esc(procName(it.s))} <span class="muted small">· ${esc(fmtHours(it.s.score.benefitHoursYear))} h/año recuperables${notAssessed(it.s.score) ? ` · ${assessLabel(it.s.score).toLowerCase()}` : ''}</span></span></li>`
      )
    }
    h.push(`</ol>`)
  } else {
    h.push(`<p class="muted">No hay procesos con datos suficientes para dibujar el mapa.</p>`)
  }
  const noData = items.filter((it) => !sc.plotted.includes(it))
  if (noData.length) {
    h.push(`<div class="card"><strong>Procesos que no aparecen en el mapa por falta de datos:</strong>`)
    h.push(ul(noData.map((it) => `${esc(numbers.get(it.s))}. ${esc(procName(it.s))}`)))
    h.push(`</div>`)
  }
  h.push(`</section>`)

  // 4. Ranking
  h.push(`<section><h2>Ranking</h2><p>Ordenado por ahorro anual estimado, de mayor a menor.</p>`)
  if (items.length) {
    h.push(`<div class="wide"><table class="rank"><thead><tr><th>N.º</th><th>Proceso</th><th class="n">Veces por mes</th><th class="n">Min. por vez</th><th class="n">Horas/año hoy</th><th class="n">Potencial</th><th>Facilidad</th><th class="n">Horas/año recuperables</th><th class="n">Ahorro anual</th><th>Recomendación</th><th>Tratamiento propuesto</th></tr></thead><tbody>`)
    for (const it of items) {
      const s = it.s.score
      const supRank = notAssessed(s) ? `<br><span class="muted small">${assessLabel(s).toLowerCase()}</span>` : ''
      h.push(
        `<tr><td>${numbers.get(it.s)}</td><td><strong>${esc(procName(it.s))}</strong></td><td class="n">${esc(fmt(s.casesPerMonth, 1))}</td><td class="n">${esc(fmt(s.minutesPerCase, 1))}</td><td class="n">${esc(fmtHours(s.hoursYearAsIs))}</td><td class="n">${s.recommendation === 'sin_datos' && !isNum(s.hoursYearAsIs) ? DASH : `${esc(fmtPct(s.potential))}${supRank}`}</td><td>${isNum(s.ease) && s.recommendation !== 'sin_datos' ? `${esc(fmt(s.ease))} (${esc(BAND_LABEL[s.easeBand] ?? DASH)})${supRank}` : DASH}</td><td class="n">${esc(fmtHours(s.benefitHoursYear))}</td><td class="n">${esc(fmtMoney(s.benefitMoneyYear, cur))}</td><td>${tag(s.recommendation)}${notAssessed(s) ? ` ${assessTag(s)}` : ''}</td><td>${esc(treatmentLabel(it.s.candidate))}</td></tr>`
      )
    }
    h.push(`</tbody></table></div>`)
  } else {
    h.push(`<p class="muted">No hay procesos para mostrar.</p>`)
  }
  h.push(`</section>`)

  // 5. Hoja de ruta
  h.push(`<section><h2>Hoja de ruta</h2>`)
  if (items.length) {
    h.push(
      `<p class="small muted">El ahorro anual de las fases 1 a 3 es el que se suma en el resumen (${esc(fmtMoney(totalMoney, cur))} por año). El de los demás grupos se muestra como referencia y no entra en ese total.</p>`
    )
  }
  const phases: { key: Phase; title: string; text: string }[] = [
    { key: 'f1', title: 'Fase 1 · Resultados rápidos', text: 'Mucho para ganar y fáciles de resolver. Es por donde conviene empezar.' },
    { key: 'f2', title: 'Fase 2 · Núcleo', text: 'Procesos de buen valor con una dificultad razonable.' },
    { key: 'f3', title: 'Fase 3 · Proyectos complejos', text: 'Pueden valer la pena, pero requieren más trabajo previo.' },
    { key: 'espera', title: 'En espera', text: 'Se postergan porque hay un cambio mayor planificado o una decisión pendiente.' },
    { key: 'no', title: 'No automatizar por ahora', text: 'El beneficio no justifica el esfuerzo o conviene que lo siga haciendo una persona.' },
    { key: 'faltainfo', title: 'Falta información', text: 'No hay datos suficientes para recomendar algo responsable.' }
  ]
  if (!items.length) h.push(`<p class="muted">Sin procesos para ordenar.</p>`)
  for (const ph of phases) {
    const list = items.filter((it) => phaseOf(it.s) === ph.key)
    if (!list.length) continue
    h.push(`<div class="phase card"><h3>${esc(ph.title)}</h3><p class="small muted">${esc(ph.text)}</p><ul>`)
    for (const it of list) {
      const why = savingsExclusion(it.s)
      const money = esc(fmtMoney(it.s.score?.benefitMoneyYear, cur))
      const saving = why
        ? `ahorro anual ${money} <span class="muted small">(no se suma al total: ${esc(why)})</span>`
        : `ahorro anual ${money}`
      h.push(
        `<li><strong>${esc(procName(it.s))}</strong>${notAssessed(it.s.score) ? ` <span class="muted small">(${assessLabel(it.s.score).toLowerCase()})</span>` : ''} — ${esc(treatmentLabel(it.s.candidate))}; ${saving}</li>`
      )
    }
    h.push(`</ul></div>`)
  }
  h.push(`</section>`)

  // 6. Hallazgos
  h.push(`<section><h2>Hallazgos</h2>`)
  const fs = findings(items)
  if (fs.length) h.push(fs.join(''))
  else h.push(`<p>No encontramos diferencias llamativas entre lo contado y lo medido, ni trabajo oculto, ni procesos desordenados.</p>`)
  h.push(`</section>`)

  // 7. Fichas
  h.push(`<section class="fichas-head"><h2 style="page-break-before:always;break-before:page">Ficha de cada proceso</h2><p>Una página por proceso, con los números, de dónde sale cada dato y qué falta para afinarlo.</p></section>`)
  for (const it of items) {
    if (it.detail) h.push(ficha(project, numbers.get(it.s) ?? 0, it.detail))
  }

  // 8. Método
  const wp = (x: number | undefined) => fmt((x ?? 0) * 100)
  h.push(`<section style="page-break-before:always;break-before:page"><h2>Método y supuestos</h2>`)
  h.push(`<h3>Cómo calculamos</h3><ul class="plain">`)
  h.push(`<li><strong>Horas por año hoy</strong> = veces por mes × 12 × (minutos por vez + minutos de revisión) ÷ 60. Si los minutos por vez son <strong>declarados</strong>, además se multiplican por (1 + proporción de trabajo repetido). Si son <strong>medidos</strong> (pantalla o registro), no se suma el trabajo repetido, porque lo medido ya incluye las veces que se rehizo algo; sí se suman los minutos de revisión.</li>`)
  h.push(`<li><strong>Veces por mes medidas en el registro</strong> = casos del registro ÷ días cubiertos × 30,44. Los días cubiertos son la unión de los tramos entre el primer y el último evento de cada exportación, contando cada tramo como mínimo 30 días. Así, una exportación mensual con pocos casos el mismo día no infla la frecuencia, y el hueco entre dos exportaciones separadas no se cuenta. Hacen falta al menos 3 casos.</li>`)
  h.push(`<li><strong>Horas recuperables</strong> = horas por año hoy × potencial.</li>`)
  h.push(`<li><strong>Ahorro anual</strong> = horas recuperables × costo por hora. Si un proceso no tiene costo propio, usamos ${esc(fmtMoney(project.hourlyCostDefault, cur))} por hora.</li>`)
  h.push(`<li><strong>Equivalente en personas</strong> = horas recuperables ÷ (${esc(fmt(project.workdaysPerYear))} días laborables por año × ${esc(fmt(project.hoursPerDay, 1))} horas por día).</li>`)
  h.push(`<li>Preferimos los tiempos <strong>medidos</strong> (pantalla o registro del sistema) a los declarados; los medidos de pantalla cuentan solo el tiempo realmente activo.</li>`)
  h.push(`</ul>`)
  h.push(`<h3>Potencial</h3><p>Se parte de 100% y se descuenta, como máximo: ${esc(wp(w?.unstructuredInput))} puntos si la información de entrada no está estructurada, ${esc(wp(w?.nonDigitalInput))} si no es digital, ${esc(wp(w?.variability))} por variabilidad (formas distintas de hacer lo mismo) y ${esc(wp(w?.judgment))} por necesidad de criterio humano. El descuento real es proporcional a cada situación.</p>`)
  h.push(`<h3>Facilidad</h3><p>Se parte de 100 y se resta ${esc(fmt(w?.perExtraApplication))} puntos por cada aplicación adicional, ${esc(fmt(w?.perInstabilityPoint))} por cada punto de inestabilidad del proceso y ${esc(fmt(w?.perMissingDocPoint))} por cada punto de documentación faltante. Se suman ${esc(fmt(w?.apiBonus))} puntos si los sistemas se pueden conectar por API. Bandas: fácil, media y difícil.</p>`)
  h.push(`<h3>Qué significa cada recomendación</h3><ul class="plain">`)
  h.push(`<li>${tag('priorizar')} Potencial de ${esc(wp(w?.potentialThreshold))}% o más <em>y</em> facilidad de ${esc(fmt(w?.easeThreshold))} o más.</li>`)
  h.push(`<li>${tag('revisar')} Se cumple solo una de las dos condiciones: hay que mirarlo con más detalle.</li>`)
  h.push(`<li>${tag('diferir')} No se cumple ninguna: por ahora no conviene invertir.</li>`)
  h.push(`<li>${tag('en_espera')} Hay un cambio mayor planificado en el proceso o una decisión pendiente.</li>`)
  h.push(`<li>${tag('sin_datos')} Todavía no hay información suficiente para calcular.</li>`)
  h.push(`</ul>`)
  h.push(`<p>${NOT_ASSESSED_TAG} Si todavía no se cargó la evaluación de un proceso, el potencial y la facilidad se calculan con valores supuestos. ${UNCONFIRMED_TAG} Si la evaluación salió de una entrevista y nadie la confirmó, se usan esos datos sin confirmar. En los dos casos, esos procesos no se recomiendan para priorizar (como mucho quedan en «Revisar») hasta que una persona confirme la evaluación.</p>`)
  h.push(`</section>`)

  // 9. Privacidad
  h.push(`<section><h2>Privacidad</h2><ul class="plain">`)
  h.push(`<li>Los datos se obtuvieron <strong>con consentimiento</strong> de las personas involucradas.</li>`)
  h.push(`<li>El análisis es <strong>por proceso y no por persona</strong>: no se evalúa el desempeño individual.</li>`)
  h.push(`<li>La observación en pantalla registra <strong>solo el nombre de la aplicación y los tiempos</strong>. No se guardan títulos de ventana, contenido de documentos ni lo que se escribe.</li>`)
  h.push(`<li>Los registros de sistemas se usan únicamente para contar casos, tiempos y pasos.</li>`)
  h.push(`</ul></section>`)

  h.push(`</div></body></html>`)
  return h.join('\n')
}

// ======================================================================
// Especificación en Markdown
// ======================================================================

const PLACEHOLDER = '_(sin dato)_'

function mdText(s: unknown): string {
  const t = oneLine(s)
  return t || PLACEHOLDER
}

function mdCell(s: unknown): string {
  return oneLine(s).replace(/\|/g, '\\|') || DASH
}

export function renderSpecMarkdown(project: ProjectMeta, detail: ProcessDetail): string {
  const sc = detail.score
  const m = detail.metrics
  const a = detail.assessment
  const c = detail.candidate
  const cur = project.currency
  const L: string[] = []
  const steps = [...(detail.steps ?? [])].sort((x, y) => x.order - y.order)

  L.push(`# Especificación de automatización: ${mdText(detail.process.name)}`)
  L.push('')
  L.push(
    `> Cliente: ${mdText(project.client)} · Proyecto: ${mdText(project.name)} · Recomendación: ${recLabel(sc.recommendation)}${notAssessed(sc) ? (fromExtraction(sc) ? ' (sin confirmar: potencial y facilidad salen de una entrevista)' : ` (${NOT_ASSESSED.toLowerCase()}: potencial y facilidad supuestos)`) : ''} · Confianza de los datos: ${confidenceLabel(sc.confidence)}`
  )
  L.push('')
  L.push(`**Resumen:** ${mdText(detail.process.description)}${detail.process.owner ? ` Responsable: ${mdText(detail.process.owner)}.` : ''}`)
  L.push('')

  L.push(`## Objetivo y alcance`)
  L.push('')
  const shareApplies = !!c && SHARE_TREATMENTS.has(c.treatment)
  const outOfScope = c && shareApplies && isNum(c.automatableShare) ? `Fuera del alcance: ${fmtPct(1 - c.automatableShare)} (excepciones que siguen igual que hoy).` : ''
  if (c && shareApplies && isNum(c.automatableShare)) {
    L.push(scopeLine(c.treatment, fmtPct(c.automatableShare)))
    L.push(`- ${outOfScope}`)
  } else if (c && !shareApplies) {
    L.push(`- Por ahora no se propone automatizar casos: el tratamiento recomendado es «${TREATMENT_LABELS[c.treatment] ?? DASH}».`)
  } else {
    L.push(`- Porcentaje de casos que entran en la propuesta: sin definir (ver preguntas abiertas).`)
  }
  if (countsTowardSavings({ process: detail.process, nSteps: detail.nSteps, metrics: detail.metrics, score: sc, candidate: c ?? null } as ProcessSummary)) {
    L.push(`- Ahorro esperado: ${fmtHours(sc.benefitHoursYear)} h/año (${fmtMoney(sc.benefitMoneyYear, cur)} por año).`)
  } else {
    L.push(`- Ahorro esperado: no se estima, porque por ahora no se propone automatizarlo (potencial teórico: ${fmtHours(sc.benefitHoursYear)} h/año).`)
  }
  L.push('')

  L.push(`## Tratamiento recomendado`)
  L.push('')
  if (c) {
    L.push(`**${TREATMENT_LABELS[c.treatment] ?? DASH}**`)
    L.push('')
    L.push(`Por qué: ${mdText(c.rationale)}`)
    L.push('')
    L.push(`Estado de revisión: ${REVIEW_LABELS[c.reviewState] ?? DASH} (${originText(c)}).${isAutoPending(c) ? ' **Sugerencia automática pendiente de revisión: validar antes de construir.**' : ''}`)
  } else {
    L.push(`Sin tratamiento propuesto todavía.`)
  }
  L.push('')

  L.push(`## Disparador y frecuencia`)
  L.push('')
  L.push(`- Frecuencia: ${fmt(sc.casesPerMonth, 1)} casos por mes (${sourceText(sc.casesSource)}).`)
  L.push(`- Disparador: no relevado de forma explícita.${steps[0] ? ` El primer paso observado es «${mdText(steps[0].activity)}».` : ''}`)
  L.push('')

  L.push(`## Sistemas involucrados`)
  L.push('')
  const apps = Array.from(
    new Set([...(m?.applications ?? []), ...steps.map((s) => oneLine(s.application))].filter((x) => x))
  )
  if (apps.length) apps.forEach((x) => L.push(`- ${x}`))
  else L.push(`- ${PLACEHOLDER}`)
  L.push('')
  L.push(`Acceso por API: ${a ? (a.apiAccess ? 'sí' : 'no / no confirmado') : PLACEHOLDER}.`)
  L.push('')

  L.push(`## Pasos actuales`)
  L.push('')
  if (steps.length) {
    steps.forEach((s, i) => {
      L.push(
        `${i + 1}. **${mdText(s.activity)}** — quién: ${mdText(s.role)}; sistema: ${mdText(s.application)}; tiempo declarado: ${isNum(s.declaredMinutes) ? fmt(s.declaredMinutes, 1) + ' min' : DASH}.`
      )
      const ev = s.evidenceId ? (detail.evidence ?? []).find((e) => e.id === s.evidenceId) : undefined
      const evTxt = !s.evidenceId ? '' : ev && isUnverified(ev) ? ' (cita sin verificar)' : ` (evidencia: ${s.evidenceId})`
      L.push(`   - Regla de decisión: ${s.rule ? oneLine(s.rule) : 'no definida'}${evTxt}`)
    })
  } else {
    L.push(`${PLACEHOLDER} No se cargaron pasos.`)
  }
  L.push('')

  L.push(`## Excepciones y variantes observadas`)
  L.push('')
  const specVars = preferredVariants(m, 5)
  if (specVars.length) {
    L.push(
      `Formas distintas de ejecutarlo: ${fmt(m.nVariants)}. Variante principal: ${fmtPct(m.topVariantShare)} de los casos.`
    )
    L.push('')
    specVars.forEach(({ v, share }) =>
      L.push(
        `- ${mdText(v.variant)} — ${fmt(v.count)} ${v.count === 1 ? 'caso' : 'casos'}${share !== null ? `, ${fmtPct(share)}` : ''} (${v.origin === 'screen' ? 'pantalla' : 'registro del sistema'})`
      )
    )
  } else {
    L.push(`- Sin variantes observadas.`)
  }
  if (m?.undeclared?.length) {
    L.push('')
    L.push(`Trabajo observado que nadie declaró:`)
    m.undeclared.forEach((u) => L.push(`- ${mdText(u.activity)} (${fmt(u.nCases)} casos)`))
  }
  const diffs = (m?.declaredVsObserved ?? []).filter(
    (x) => isNum(x.declaredMinutes) && isNum(x.observedMinutes) && x.declaredMinutes > 0 && Math.abs(x.observedMinutes - x.declaredMinutes) / x.declaredMinutes > 0.4
  )
  if (diffs.length) {
    L.push('')
    L.push(`Pasos donde el tiempo declarado difiere más de 40% del medido:`)
    diffs.forEach((x) => L.push(`- ${mdText(x.activity)}: declarado ${fmt(x.declaredMinutes, 1)} min, medido ${fmt(x.observedMinutes, 1)} min`))
  }
  L.push('')

  L.push(`## Datos de entrada`)
  L.push('')
  L.push(`- Información estructurada: ${a ? fmtPct(a.structuredInputShare) : DASH}`)
  L.push(`- Información digital: ${a ? fmtPct(a.digitalInputShare) : DASH}`)
  if (a?.notes) L.push(`- Notas: ${oneLine(a.notes)}`)
  L.push('')

  L.push(`## Puntos donde hace falta una persona`)
  L.push('')
  if (a) L.push(`- Criterio humano requerido (1 a 5): ${fmt(a.judgmentRequired)}.`)
  if (outOfScope) L.push(`- ${outOfScope}`)
  if (a && isNum(a.reviewMinutesPerCase) && a.reviewMinutesPerCase > 0) L.push(`- Revisión actual: ${fmt(a.reviewMinutesPerCase, 1)} min por caso.`)
  steps.filter((s) => !s.rule).forEach((s) => L.push(`- Paso sin regla definida: «${mdText(s.activity)}» (requiere definir criterio o intervención humana).`))
  if (c?.treatment === 'agent_with_human' || c?.treatment === 'assist_human') L.push(`- El tratamiento elegido prevé revisión o supervisión humana.`)
  L.push('')

  L.push(`## Métricas de base (para medir antes y después)`)
  L.push('')
  L.push(`| Métrica | Valor | Fuente |`)
  L.push(`|---|---|---|`)
  L.push(`| Casos por mes | ${fmt(sc.casesPerMonth, 1)} | ${sourceText(sc.casesSource)} |`)
  L.push(`| Minutos por caso | ${fmt(sc.minutesPerCase, 1)} | ${sourceText(sc.minutesSource)} |`)
  L.push(`| Horas por año hoy | ${fmtHours(sc.hoursYearAsIs)} | calculado |`)
  L.push(`| Retrabajo | ${a ? fmtPct(a.reworkRate) : DASH} | evaluación |`)
  L.push(`| Revisión (min por caso) | ${a ? fmt(a.reviewMinutesPerCase, 1) : DASH} | evaluación |`)
  L.push(`| Costo por hora | ${fmtMoney(sc.hourlyCost, cur)} | ${a && isNum(a.hourlyCost) ? 'proceso' : 'proyecto'} |`)
  L.push('')

  L.push(`## Criterios de aceptación propuestos`)
  L.push('')
  if (c && shareApplies && isNum(c.automatableShare)) {
    L.push(acceptanceCriterion(c.treatment, fmtPct(c.automatableShare)))
  } else if (c && !shareApplies) {
    L.push(`- Se cumple lo propuesto en el tratamiento «${TREATMENT_LABELS[c.treatment] ?? DASH}» antes de volver a evaluar si conviene automatizar.`)
  } else {
    L.push(`- Definir y acordar el porcentaje de casos que entran en la propuesta.`)
    if (c && SHARE_TREATMENTS.has(c.treatment)) L.push(acceptanceCriterion(c.treatment, null))
  }
  // Sin candidato todavía se dejan los criterios generales; con un tratamiento que no automatiza, no van criterios de automatización.
  const automationCriteria = !c || shareApplies
  if (automationCriteria && isNum(sc.minutesPerCase)) L.push(`- El tiempo humano por caso baja respecto de la base de ${fmt(sc.minutesPerCase, 1)} min.`)
  L.push(`- La tasa de errores y retrabajo no supera la de base${a ? ` (${fmtPct(a.reworkRate)} de retrabajo)` : ''}.`)
  if (c?.treatment === 'rule_workflow' || c?.treatment === 'agent_full') {
    L.push(`- Los casos que no cumplen las reglas se derivan a una persona, con el motivo registrado.`)
  } else if (c?.treatment === 'agent_with_human' || c?.treatment === 'assist_human') {
    L.push(`- Toda acción con efecto la confirma una persona; queda registrado quién aprobó.`)
  }
  if (automationCriteria) L.push(`- Cada caso procesado deja un registro que permite medir casos por mes y tiempos.`)
  L.push('')

  L.push(`## Supuestos y preguntas abiertas`)
  L.push('')
  if (c?.assumptions) L.push(`- Supuestos: ${oneLine(c.assumptions)}`)
  if (sc.missing?.length) sc.missing.forEach((x) => L.push(`- Pregunta abierta: ${oneLine(x)}`))
  if (!c?.assumptions && !sc.missing?.length) L.push(`- ${PLACEHOLDER}`)
  L.push('')

  L.push(`## Evidencia`)
  L.push('')
  const verified = (detail.evidence ?? []).filter((e) => !isUnverified(e))
  const unverified = (detail.evidence ?? []).filter(isUnverified)
  if (unverified.length) L.push(`- ${unverified.length} cita(s) propuesta(s) por la IA no aparecen en el texto de la fuente y no se usan como evidencia: confirmalas con la persona entrevistada.`)
  if (verified.length) {
    verified.forEach((e) =>
      L.push(`- \`${e.id}\` · ${mdText(evidenceSourceLabel(e))}${evidenceRef(e) ? ` (${oneLine(evidenceRef(e))})` : ''}: «${evidenceQuote(e)}»`)
    )
  } else {
    L.push(`- Sin evidencia citada.`)
  }
  L.push('')
  return L.join('\n')
}

// ======================================================================
// CSV
// ======================================================================

function csvText(v: unknown): string {
  let s = String(v ?? '')
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  return csvField(s)
}

function csvField(s: string): string {
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function csvNum(v: number | null | undefined, decimals = 2): string {
  if (!isNum(v)) return ''
  return String(Math.round(v * 10 ** decimals) / 10 ** decimals).replace('.', ',')
}

export function renderRankingCsv(overview: Overview, details: ProcessDetail[]): string {
  const items = buildItems(overview, details ?? [])
  const cur = overview.project.currency || ''
  const header = [
    'N.º',
    'Proceso',
    'Responsable',
    'Veces por mes',
    'Fuente de veces por mes',
    'Minutos por vez',
    'Fuente de minutos por vez',
    'Horas por año hoy',
    'Potencial (%)',
    'Facilidad (0-100)',
    'Banda de facilidad',
    'Horas por año recuperables',
    `Ahorro anual (${cur})`,
    'Recomendación',
    'Tratamiento propuesto',
    'Casos alcanzados por la propuesta (%)',
    'Confianza',
    'Estado de revisión',
    'Origen de la propuesta',
    'Evaluación del proceso'
  ]
  const lines = [header.map(csvField).join(';')]
  items.forEach((it, i) => {
    const s = it.s.score
    const c = it.s.candidate
    const noData = s.recommendation === 'sin_datos'
    lines.push(
      [
        String(i + 1),
        csvText(String(it.s.process?.name ?? '').trim() || 'Proceso sin nombre'),
        csvText(it.s.process.owner ?? ''),
        csvNum(s.casesPerMonth),
        csvText(sourceText(s.casesSource)),
        csvNum(s.minutesPerCase),
        csvText(sourceText(s.minutesSource)),
        csvNum(s.hoursYearAsIs),
        noData ? '' : csvNum(isNum(s.potential) ? s.potential * 100 : null, 1),
        noData ? '' : csvNum(s.ease, 1),
        noData ? '' : csvText(BAND_LABEL[s.easeBand] ?? ''),
        csvNum(s.benefitHoursYear),
        csvNum(s.benefitMoneyYear),
        csvText(recLabel(s.recommendation)),
        csvText(c ? treatmentLabel(c) : ''),
        c && SHARE_TREATMENTS.has(c.treatment) ? csvNum(isNum(c.automatableShare) ? c.automatableShare * 100 : null, 1) : '',
        csvText(confidenceLabel(s.confidence) === DASH ? '' : confidenceLabel(s.confidence)),
        csvText(c ? (REVIEW_LABELS[c.reviewState] ?? '') : ''),
        csvText(c ? originText(c) : ''),
        csvText(notAssessed(s) ? assessLabel(s).toLowerCase() : 'cargada')
      ].join(';')
    )
  })
  return '﻿' + lines.join('\r\n')
}

// ======================================================================
// Nombre de archivo
// ======================================================================

const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul', 'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
])

/**
 * Nombre de archivo seguro para la especificación. Con `position` (1, 2, ...) antepone el
 * número con dos cifras: "01-alta-de-cliente.md".
 */
export function specFileName(detail: ProcessDetail, position?: number): string {
  let slug = String(detail?.process?.name ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '')
  if (!slug) slug = 'proceso'
  if (RESERVED.has(slug)) slug += '-proceso'
  const prefix = isNum(position) && position >= 0 ? String(Math.floor(position)).padStart(2, '0') + '-' : ''
  return `${prefix}${slug}.md`
}
