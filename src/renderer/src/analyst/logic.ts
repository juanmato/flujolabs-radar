// Lógica pura del modo analista (sin React ni DOM), para poder probarla con vitest.
import type { ExtractedProcess, ExtractedStep, ReviewState, ValueSource } from '@shared/types'

// ---------- Números ----------
/**
 * Interpreta texto numérico escrito al estilo es-AR. '' → null. Texto inválido → NaN.
 * - El punto es separador de miles: "8.500" → 8500, "1.200.000" → 1200000.
 * - La coma es decimal: "8,5" → 8.5, "1.234,56" → 1234.56.
 * - Un solo punto que no puede ser de miles se toma como decimal: "8.5" → 8.5, "12.50" → 12.5, "0.125" → 0.125.
 */
export function parseNum(raw: string): number | null {
  let t = raw.trim().replace(/\s|\$|%/g, '')
  if (!t) return null
  const neg = t.startsWith('-')
  if (neg || t.startsWith('+')) t = t.slice(1)
  if (!/^[\d.,]+$/.test(t) || !/\d/.test(t)) return NaN
  const dots = t.split('.').length - 1
  const commas = t.split(',').length - 1
  const groups = (sep: string): RegExp => new RegExp(`^[1-9]\\d{0,2}(\\${sep}\\d{3})+$`)
  let norm: string
  if (dots && commas) {
    // El último separador es el decimal; el otro es de miles y tiene que agrupar de a tres.
    const dec = t.lastIndexOf(',') > t.lastIndexOf('.') ? ',' : '.'
    const tho = dec === ',' ? '.' : ','
    const cut = t.lastIndexOf(dec)
    const int = t.slice(0, cut); const frac = t.slice(cut + 1)
    if (frac.includes(tho) || int.includes(dec) || !groups(tho).test(int)) return NaN
    norm = `${int.split(tho).join('')}.${frac}`
  } else if (dots) {
    if (groups('.').test(t)) norm = t.split('.').join('') // 8.500 → 8500
    else if (dots === 1) norm = t // 8.5, 12.50, 0.125
    else return NaN
  } else if (commas) {
    if (commas === 1) norm = t.replace(',', '.') // 8,5
    else if (groups(',').test(t)) norm = t.split(',').join('') // 1,234,567 (estilo inglés, sin otra lectura posible)
    else return NaN
  } else {
    norm = t
  }
  const n = Number(norm)
  if (!Number.isFinite(n)) return NaN
  return neg ? -n : n
}

/** Lee un número de un campo de texto o lanza un error legible. */
export function readNum(raw: string, label: string, opts: { required?: boolean; min?: number; max?: number } = {}): number | null {
  const n = parseNum(raw)
  if (n == null) {
    if (opts.required) throw new Error(`Completá "${label}".`)
    return null
  }
  if (Number.isNaN(n)) throw new Error(`"${label}" tiene que ser un número. Usá coma para los decimales (por ejemplo 8,5); el punto se toma como separador de miles (8.500 es ocho mil quinientos).`)
  if (opts.min != null && n < opts.min) throw new Error(`"${label}" no puede ser menor que ${opts.min}.`)
  if (opts.max != null && n > opts.max) throw new Error(`"${label}" no puede ser mayor que ${opts.max}.`)
  return n
}

/** Número a texto editable (coma decimal, sin separador de miles). */
export function numStr(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return ''
  return String(Math.round(n * 10000) / 10000).replace('.', ',')
}
/** Proporción 0..1 a texto de porcentaje 0..100. */
export function pctStr(share: number | null | undefined): string {
  return share == null ? '' : numStr(Math.round(share * 10000) / 100)
}

const nfRead = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 4 })
/**
 * Cómo se va a leer lo que se escribió, en formato es-AR ("8.500", "8,5"), para mostrarlo junto al campo.
 * null si el campo está vacío o si no hay nada que aclarar (un entero corto sin separadores).
 * Texto inválido → aviso.
 */
export function interpretedText(raw: string): string | null {
  const n = parseNum(raw)
  if (n == null) return null
  if (Number.isNaN(n)) return 'No se entiende como número'
  if (!/[.,]/.test(raw) && Math.abs(n) < 1000) return null
  return nfRead.format(n)
}

// ---------- Evaluación: de dónde sale cada dato de volumen ----------
const MEASURED_FROM: Record<'log' | 'screen', string> = {
  log: 'sale del registro del sistema',
  screen: 'sale de lo medido en pantalla'
}
/**
 * Aviso de la tarjeta Volumen, campo por campo, según lo que el puntaje usa de verdad.
 * null cuando ninguno de los dos datos sale de una medición.
 */
export function volumeNotice(casesSource: ValueSource, minutesSource: ValueSource): { heading: string; cases: string; minutes: string } | null {
  const measured = (s: ValueSource): s is 'log' | 'screen' => s === 'log' || s === 'screen'
  if (!measured(casesSource) && !measured(minutesSource)) return null
  const heading = measured(casesSource) && measured(minutesSource)
    ? 'Este proceso tiene mediciones. Para el puntaje:'
    : 'Este proceso tiene mediciones, pero no cubren todo. Para el puntaje:'
  const line = (s: ValueSource): string => measured(s)
    ? `${MEASURED_FROM[s]}; lo que cargues acá queda solo como referencia.`
    : s === 'declared'
      ? 'se sigue tomando de este campo: mantenelo cargado.'
      : 'no hay medición que lo cubra y el campo está vacío: completalo, porque el puntaje lo necesita.'
  return { heading, cases: `Casos por mes: ${line(casesSource)}`, minutes: `Minutos por caso: ${line(minutesSource)}` }
}

// ---------- Recomendación ----------
/** Una recomendación validada o lista no se reemplaza con sugerencias por reglas. */
export function isProtectedReview(state: ReviewState): boolean {
  return state === 'validated' || state === 'ready'
}
/**
 * ¿Hay que avisar antes de que "Sugerir por reglas" pise la recomendación guardada?
 * Sí cuando la escribió una persona, la propuso la IA o está descartada (una pendiente de reglas se regenera sin perder nada).
 */
export function rulesOverwriteNeedsConfirm(saved: { exists: boolean; origin: 'ai' | 'rules' | 'manual'; reviewState: ReviewState }): boolean {
  if (!saved.exists || isProtectedReview(saved.reviewState)) return false
  return saved.origin !== 'rules' || saved.reviewState === 'rejected'
}

// ---------- Revisión de una extracción con IA ----------
export interface StepDraft extends Omit<ExtractedStep, 'declaredMinutes'> { key: string; minutes: string }
export interface ProcDraft { key: string; include: boolean; name: string; match: string; steps: StepDraft[]; base: ExtractedProcess }

/** Valor del selector cuando la propuesta crea un proceso nuevo. */
export const NEW_PROCESS = '__new__'

let draftSeq = 0
const draftKey = (): string => `x${++draftSeq}`

export function draftsFromProposal(processes: ExtractedProcess[]): ProcDraft[] {
  return processes.map((p) => ({
    key: draftKey(), include: true, name: p.name, match: p.matchProcessId ?? NEW_PROCESS, base: p,
    steps: p.steps.map((s) => ({ ...s, key: draftKey(), minutes: numStr(s.declaredMinutes) }))
  }))
}

/**
 * Arma lo que se guarda a partir del borrador revisado (solo los procesos tildados).
 * Si el proceso se suma a uno existente no hace falta nombre: vale el del proceso elegido.
 */
export function draftsToProcesses(drafts: ProcDraft[], existingNames: Record<string, string> = {}): ExtractedProcess[] {
  return drafts.filter((d) => d.include).map((d) => {
    const isNew = d.match === NEW_PROCESS
    if (isNew && !d.name.trim()) throw new Error('Hay un proceso nuevo seleccionado sin nombre.')
    return {
      ...d.base,
      name: isNew ? d.name.trim() : (existingNames[d.match] ?? d.base.name),
      matchProcessId: isNew ? null : d.match,
      steps: d.steps.filter((s) => s.activity.trim()).map(({ key: _k, minutes, ...s }) => ({
        ...s, activity: s.activity.trim(), declaredMinutes: readNum(minutes, `Minutos de "${s.activity.trim()}"`, { min: 0 })
      }))
    }
  })
}

/** Pasos por proceso (id → cantidad), por ejemplo a partir de `processes.list`. */
export type StepCounts = Record<string, number>
export function stepCounts(list: { process: { id: string }; nSteps: number }[]): StepCounts {
  return Object.fromEntries(list.map((p) => [p.process.id, p.nSteps]))
}

/**
 * Cuántos pasos se agregaron de verdad al guardar una extracción, comparando los pasos de cada proceso antes y después.
 * `inExisting`: pasos nuevos en procesos que ya existían (los que tenían un nombre repetido no se suman).
 * `inNew`: pasos de los procesos que no existían antes.
 */
export function stepsAdded(before: StepCounts, after: StepCounts): { inExisting: number; inNew: number } {
  let inExisting = 0
  let inNew = 0
  for (const [id, n] of Object.entries(after)) {
    if (id in before) inExisting += Math.max(0, n - before[id])
    else inNew += n
  }
  return { inExisting, inNew }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * Texto del aviso después de guardar una extracción.
 * Sin el conteo real de pasos (`added` null) no se dan cifras de pasos: solo "Propuesta guardada".
 */
export function extractionSavedMessage(r: { created: number; updated: number }, added: { inExisting: number; inNew: number } | null = null): string {
  if (!r.created && !r.updated) return 'No se guardaron cambios.'
  if (!added) return 'Propuesta guardada.'
  const parts: string[] = []
  if (r.created) {
    parts.push(`${plural(r.created, 'proceso nuevo', 'procesos nuevos')}${added.inNew ? ` con ${plural(added.inNew, 'paso', 'pasos')}` : ''}`)
  }
  if (r.updated) {
    const where = r.updated === 1 ? 'el proceso que ya tenías' : 'los procesos que ya tenías'
    parts.push(added.inExisting
      ? `${plural(added.inExisting, 'paso nuevo', 'pasos nuevos')} en ${where}`
      : `ningún paso nuevo en ${where} (los propuestos ya estaban)`)
  }
  return `Listo: ${parts.join(' y ')}.`
}

// ---------- Procesos sin evaluar (C7) ----------
/** true si nadie guardó la evaluación del proceso: potencial y facilidad salen de valores supuestos. */
export function isUnassessed(score: { assessed?: boolean }): boolean {
  return score.assessed === false
}
export const UNASSESSED_LABEL = 'Sin evaluar'
export const UNCONFIRMED_LABEL = 'Sin confirmar'
/** Etiqueta igual a la del informe: "Sin confirmar" si los datos vienen de una entrevista, "Sin evaluar" si no hay evaluación. */
export function assessmentLabel(s: { assessed?: boolean; missing?: string[]; assessmentState?: 'confirmed' | 'extracted' | 'none' }): string {
  return assessmentStatus(s) === 'unconfirmed' ? UNCONFIRMED_LABEL : UNASSESSED_LABEL
}

// Copias de las constantes de src/core/score.ts (el renderer no importa del motor). Mantener sincronizadas.
export const NOT_ASSESSED_MISSING = 'Falta la evaluación del proceso: los factores de potencial y facilidad son supuestos'
export const NOT_CONFIRMED_MISSING =
  'Falta confirmar la evaluación del proceso: algunos datos salen de una entrevista o documento y otros son supuestos; revisalos y guardá la evaluación'

/** Igual que assessmentStatus del motor: 'confirmed', 'unconfirmed' (datos de una extracción sin confirmar) o 'missing' (sin evaluación). */
export function assessmentStatus(s: { assessed?: boolean; missing?: string[]; assessmentState?: 'confirmed' | 'extracted' | 'none' }): 'confirmed' | 'unconfirmed' | 'missing' {
  // El motor informa el estado directamente; lo de abajo queda solo para puntajes viejos sin ese campo.
  if (s.assessmentState) return s.assessmentState === 'confirmed' ? 'confirmed' : s.assessmentState === 'extracted' ? 'unconfirmed' : 'missing'
  if (s.assessed !== false) return 'confirmed'
  const first = (s.missing ?? [])[0] ?? ''
  if (first === NOT_CONFIRMED_MISSING || /^falta confirmar la evaluación/i.test(first)) return 'unconfirmed'
  return 'missing'
}
/** Aviso general: sirve tanto si los valores vinieron de una entrevista como si son los supuestos por defecto. */
export const UNASSESSED_NOTE = 'Evaluación sin confirmar: nadie revisó ni guardó todavía la evaluación de este proceso. Los valores pueden venir de una entrevista o ser supuestos, y hasta que la confirmes no se puede priorizar. Revisá la pestaña Evaluación y guardala.'
/** Aviso cuando los valores salieron de una extracción (entrevista o documento) y falta que alguien los confirme. */
export const UNASSESSED_NOTE_EXTRACTED = 'Evaluación sin confirmar: los valores de este proceso salen de una entrevista y nadie los revisó todavía, así que no se puede priorizar. Revisalos en la pestaña Evaluación y guardala: si están bien, alcanza con guardar sin cambiar nada.'
/** Aviso cuando no hay ninguna evaluación cargada: el puntaje usa valores supuestos. */
export const UNASSESSED_NOTE_DEFAULTS = 'Sin evaluar: todavía no se cargó la evaluación de este proceso, así que el potencial y la facilidad salen de valores supuestos y no se puede priorizar. Completá la pestaña Evaluación y guardala.'
/**
 * Elige el aviso según lo que dice el motor: si marca los valores como "sin confirmar" (vinieron de una extracción)
 * o como "supuesto" (no hay evaluación). Si no se puede saber, devuelve el aviso general.
 */
export function unassessedNote(score: { assessed?: boolean; missing?: string[]; assessmentState?: 'confirmed' | 'extracted' | 'none'; potentialBreakdown?: { detail: string }[]; easeBreakdown?: { detail: string }[] }): string | null {
  if (!isUnassessed(score)) return null
  const status = assessmentStatus(score)
  if (status === 'unconfirmed') return UNASSESSED_NOTE_EXTRACTED
  if (score.assessmentState === 'none') return UNASSESSED_NOTE_DEFAULTS
  if ((score.missing ?? [])[0]?.startsWith('Falta la evaluación del proceso')) return UNASSESSED_NOTE_DEFAULTS
  // Puntajes sin la primera línea esperada: se deduce por las etiquetas del desglose.
  const texts = [...(score.missing ?? []), ...(score.potentialBreakdown ?? []).map((l) => l.detail), ...(score.easeBreakdown ?? []).map((l) => l.detail)]
  if (texts.some((t) => /sin confirmar|falta confirmar/i.test(t))) return UNASSESSED_NOTE_EXTRACTED
  if (texts.some((t) => /supuesto/i.test(t))) return UNASSESSED_NOTE_DEFAULTS
  return UNASSESSED_NOTE
}

// ---------- Porcentaje de casos de la propuesta (cobertura, no autonomía) ----------
export const SHARE_FIELD_LABEL = '% de casos que entran en la propuesta'
/** Ayuda del campo de porcentaje según el tratamiento: qué les pasa a los casos que entran en la propuesta. */
export function shareFieldHint(treatment: string): string {
  switch (treatment) {
    case 'rule_workflow': return 'Qué parte de los casos entra en la propuesta: esos casos se procesan solos con reglas.'
    case 'agent_full': return 'Qué parte de los casos entra en la propuesta: esos casos los resuelve el agente sin aprobar uno por uno.'
    case 'agent_with_human': return 'Qué parte de los casos entra en la propuesta: esos casos llegan preparados y una persona los aprueba.'
    case 'assist_human': return 'Qué parte de los casos entra en la propuesta: en esos casos la persona recibe ayuda de la IA y sigue decidiendo.'
    default: return 'Qué parte de los casos entra en la propuesta. Con este tratamiento no se propone automatizar, así que el número no se usa en la especificación.'
  }
}

// ---------- Citas no verificadas ----------
/** true si la evidencia es una cita que no apareció en el texto de su fuente: no cuenta como respaldo. */
export function isUnverifiedQuoteRef(ref: string): boolean {
  return /cita no verificada/.test(ref)
}
/** Etiqueta de la referencia sin la marca de cita no verificada (por ejemplo "paso 2"); '' si no queda nada. */
export function evidenceRefText(label: string): string {
  return label.replace(/\s*·?\s*cita no verificada\s*/g, ' ').replace(/\s*·\s*$/, '').trim()
}
export const UNVERIFIED_QUOTE_WARNING = 'Cita no encontrada en el texto: confirmala antes de usarla'

// ---------- Revisión anulada por cambios en los datos (C9) ----------
const ANNULLED_PREFIX = 'Revisión anulada'
/**
 * Si la recomendación guardada volvió a pendiente porque cambiaron los datos del proceso, devuelve la línea
 * "Revisión anulada el …" que dejó el motor al principio de los supuestos. Si no, null.
 */
export function annulledReviewNotice(c: { reviewState: ReviewState; assumptions: string } | null | undefined): string | null {
  if (!c || c.reviewState !== 'pending') return null
  const text = (c.assumptions ?? '').trimStart()
  if (!text.startsWith(ANNULLED_PREFIX)) return null
  return text.split(/\r?\n/)[0].trim()
}

// ---------- Cerrar la ventana con cambios sin guardar (C11) ----------
/** Hay que frenar el cierre si alguna parte tiene cambios sin guardar o hay lecturas con IA en curso o sin revisar. */
export function shouldBlockUnload(state: { unsaved: Iterable<string>; extractionJobs: number }): boolean {
  if (!state.unsaved[Symbol.iterator]().next().done) return true
  return state.extractionJobs > 0
}

type UnloadTarget = { onbeforeunload: ((e: BeforeUnloadEvent) => unknown) | null }
/** Pide confirmación al cerrar: el proceso principal muestra su diálogo cuando la página cancela la descarga. */
export const unloadHandler = (e: BeforeUnloadEvent): string => {
  e.preventDefault()
  // Algunos motores piden returnValue con texto para cancelar.
  try { (e as { returnValue: unknown }).returnValue = 'Hay cambios sin guardar' } catch { /* solo lectura en algunos entornos */ }
  return 'Hay cambios sin guardar'
}
/** Registra el aviso de cierre mientras `block` sea true y lo quita cuando no. */
export function applyUnloadGuard(target: UnloadTarget, block: boolean): void {
  if (block) { if (target.onbeforeunload !== unloadHandler) target.onbeforeunload = unloadHandler }
  else if (target.onbeforeunload === unloadHandler) target.onbeforeunload = null
}

// ---------- Consentimiento de IA (C12) ----------
export const AI_CONSENT_EXTRACT = 'se envía el texto completo de esa entrevista o documento, tal como lo cargaste.'
export const AI_CONSENT_PROPOSE = 'se envía una ficha resumida de cada proceso: sus pasos, tiempos, cantidades y citas de las entrevistas y documentos. No incluye nombres de personas, ni grabaciones de pantalla, ni filas de los registros de sistemas.'

// ---------- Medición: variantes (C13) ----------
/** Título de "Formas de hacerlo": con pocos casos el motor no mide variantes (nVariants = 0) y no hay que mostrar 0. */
export function variantsTitle(nVariants: number, listed: number): string {
  return nVariants > 0 ? `Formas de hacerlo (${nVariants})` : `Formas de hacerlo (${listed}) (pocos casos para comparar)`
}

// ---------- Importación de registros: orden de las fechas (C16) ----------
const DATE_ORDER_RE = /d[ií]a\/mes\/a[ñn]o|mes\/d[ií]a\/a[ñn]o/i
/** Separa los avisos sobre el orden de las fechas (día/mes o mes/día) del resto, para mostrarlos destacados. */
export function splitDateOrderWarnings(warnings: string[]): { dateOrder: string[]; other: string[] } {
  const dateOrder: string[] = []
  const other: string[] = []
  for (const w of warnings) (DATE_ORDER_RE.test(w) ? dateOrder : other).push(w)
  return { dateOrder, other }
}

// ---------- Navegar con cambios sin guardar ----------
/** Clave con la que el modal de entrevista o documento registra el texto que todavía no se guardó. */
export const UNSAVED_TEXT_SOURCE = 'text-source'
const UNSAVED_PLACES: Record<string, string> = {
  process: 'el proceso que estabas editando',
  assumptions: 'Supuestos y pesos',
  [UNSAVED_TEXT_SOURCE]: 'la entrevista o documento que estabas cargando'
}
/** Lista en castellano: "a", "a y b", "a, b y c". */
function joinEs(items: string[]): string {
  if (items.length <= 1) return items[0] ?? ''
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`
}
/**
 * Texto del aviso al salir de una vista con cambios sin guardar, según qué partes los tienen.
 * Devuelve null si no hay nada sin guardar (no hace falta preguntar).
 */
export function unsavedLeaveMessage(keys: Iterable<string>): string | null {
  const places: string[] = []
  let other = false
  for (const k of keys) {
    const p = UNSAVED_PLACES[k]
    if (p) { if (!places.includes(p)) places.push(p) } else other = true
  }
  if (places.length === 0 && !other) return null
  if (places.length === 0) return 'Si seguís, se pierden los cambios que no guardaste.'
  return `Si seguís, se pierden los cambios que no guardaste en ${joinEs(places)}.`
}
/** Ir a la misma pantalla donde ya estás no desarma nada: no hace falta preguntar. */
export function isSameNav(a: { section: string; processId?: string }, b: { section: string; processId?: string }): boolean {
  return a.section === b.section && (a.processId ?? null) === (b.processId ?? null)
}

// ---------- Cargar un archivo sobre texto ya escrito ----------
/** Une el texto de un archivo con lo que ya estaba escrito: lo reemplaza o lo agrega al final (con una línea en blanco). */
export function mergeLoadedText(current: string, loaded: string, mode: 'replace' | 'append'): string {
  if (mode === 'replace' || !current.trim()) return loaded
  if (!loaded.trim()) return current
  return `${current.replace(/\s+$/, '')}\n\n${loaded.replace(/^\s+/, '')}`
}
