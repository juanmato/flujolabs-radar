// Procesos, pasos declarados, evaluación y recomendación (sin transacciones propias).
import type { Assessment, Candidate, CandidateInput, DeclaredStep, Evidence, Process, StepInput, Treatment } from '@shared/types'
import { type Db, newId, normAlias, nowIso } from './db'
import { DEFAULT_ASSESSMENT } from './score'
import { EVIDENCE_SELECT, all, cleanOrphanObjects, mapEvidence, one, processRef, run } from './store'
import { unverifiedRef } from './quote'
import { clamp, clamp01, isNum, to15 } from './util'

/** true si la evidencia es una cita que no se encontró en el texto de su fuente: nunca cuenta como respaldo. */
export { isUnverifiedEvidence } from './quote'

type Row = Record<string, unknown>

const mapProcess = (r: Row): Process => ({
  id: String(r.id),
  name: String(r.name),
  description: String(r.description ?? ''),
  owner: String(r.owner ?? ''),
  createdAt: String(r.created_at)
})

export function listProcesses(db: Db): Process[] {
  return all(db, 'SELECT * FROM process ORDER BY created_at, rowid').map(mapProcess)
}

export function getProcess(db: Db, id: string): Process {
  const r = one(db, 'SELECT * FROM process WHERE id = ?', id)
  if (!r) throw new Error('No se encontró el proceso. Puede que se haya borrado.')
  return mapProcess(r)
}

export function processExists(db: Db, id: string | null | undefined): boolean {
  return !!id && !!one(db, 'SELECT 1 AS x FROM process WHERE id = ?', id)
}

export function findProcessByName(db: Db, name: string): Process | null {
  const key = normAlias(name)
  if (!key) return null
  return listProcesses(db).find((p) => normAlias(p.name) === key) ?? null
}

export function createProcess(db: Db, input: { name: string; description?: string; owner?: string }): Process {
  const name = (input.name ?? '').trim()
  if (!name) throw new Error('El proceso necesita un nombre.')
  const id = newId('proc')
  run(db, 'INSERT INTO process(id, name, description, owner, created_at) VALUES (?,?,?,?,?)', id, name, input.description?.trim() ?? '', input.owner?.trim() ?? '', nowIso())
  return getProcess(db, id)
}

export function updateProcess(db: Db, id: string, patch: { name?: string; description?: string; owner?: string }): Process {
  const p = getProcess(db, id)
  const name = patch.name !== undefined ? patch.name.trim() : p.name
  if (!name) throw new Error('El proceso necesita un nombre.')
  run(db, 'UPDATE process SET name = ?, description = ?, owner = ? WHERE id = ?', name, patch.description ?? p.description, patch.owner ?? p.owner, id)
  return getProcess(db, id)
}

export function removeProcess(db: Db, id: string): void {
  getProcess(db, id)
  // La evidencia de la extracción ligada a este proceso no tiene clave foránea: se borra a mano.
  run(db, "DELETE FROM evidence WHERE ref = ? OR ref LIKE ? || '#%'", processRef(id), processRef(id))
  run(db, 'DELETE FROM process WHERE id = ?', id)
  cleanOrphanObjects(db)
}

// ---------- Pasos ----------

const mapStep = (r: Row): DeclaredStep => ({
  id: String(r.id),
  processId: String(r.process_id),
  order: Number(r.step_order),
  activity: String(r.activity),
  role: String(r.role ?? ''),
  application: String(r.application ?? ''),
  declaredMinutes: r.declared_minutes === null || r.declared_minutes === undefined ? null : Number(r.declared_minutes),
  rule: String(r.rule ?? ''),
  evidenceId: r.evidence_id ? String(r.evidence_id) : null
})

export function listSteps(db: Db, processId: string): DeclaredStep[] {
  return all(db, 'SELECT * FROM process_step_declared WHERE process_id = ? ORDER BY step_order', processId).map(mapStep)
}

export function saveSteps(db: Db, processId: string, steps: StepInput[]): DeclaredStep[] {
  getProcess(db, processId)
  run(db, 'DELETE FROM process_step_declared WHERE process_id = ?', processId)
  let order = 1
  const used = new Set<string>()
  for (const s of steps) {
    const activity = (s.activity ?? '').trim()
    if (!activity) continue
    let id = s.id && !used.has(s.id) ? s.id : newId('step')
    if (one(db, 'SELECT 1 AS x FROM process_step_declared WHERE id = ?', id)) id = newId('step')
    used.add(id)
    const evId = s.evidenceId && one(db, 'SELECT 1 AS x FROM evidence WHERE id = ?', s.evidenceId) ? s.evidenceId : null
    run(
      db,
      'INSERT INTO process_step_declared(id, process_id, step_order, activity, role, application, declared_minutes, rule, evidence_id) VALUES (?,?,?,?,?,?,?,?,?)',
      id,
      processId,
      order++,
      activity,
      (s.role ?? '').trim(),
      (s.application ?? '').trim(),
      isNum(s.declaredMinutes) && s.declaredMinutes >= 0 ? s.declaredMinutes : null,
      (s.rule ?? '').trim(),
      evId
    )
  }
  // evidencia de pasos de una extracción que ya no corresponde a ningún paso
  run(
    db,
    "DELETE FROM evidence WHERE ref LIKE ? || '#%' AND ref <> ? AND id NOT IN (SELECT evidence_id FROM process_step_declared WHERE evidence_id IS NOT NULL)",
    processRef(processId),
    unverifiedRef(processRef(processId))
  )
  return listSteps(db, processId)
}

// ---------- Evaluación ----------

/** true si una persona guardó (confirmó) la evaluación. Lo completado por una extracción de IA no cuenta. */
export function hasSavedAssessment(db: Db, processId: string): boolean {
  return !!one(db, 'SELECT 1 AS x FROM process_assessment WHERE process_id = ? AND confirmed = 1', processId)
}

/** true si existe alguna fila de evaluación (confirmada o completada por una extracción). */
export function hasAssessmentRow(db: Db, processId: string): boolean {
  return !!one(db, 'SELECT 1 AS x FROM process_assessment WHERE process_id = ?', processId)
}

export function getAssessment(db: Db, processId: string): Assessment {
  const r = one(db, 'SELECT * FROM process_assessment WHERE process_id = ?', processId)
  if (!r) return { processId, ...DEFAULT_ASSESSMENT }
  const nn = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v))
  return {
    processId,
    ruleBased: Number(r.rule_based),
    stability: Number(r.stability),
    majorChangePlanned: Number(r.major_change_planned) === 1,
    documentation: Number(r.documentation),
    structuredInputShare: Number(r.structured_input_share),
    digitalInputShare: Number(r.digital_input_share),
    judgmentRequired: Number(r.judgment_required),
    apiAccess: Number(r.api_access) === 1,
    reworkRate: Number(r.rework_rate),
    reviewMinutesPerCase: Number(r.review_minutes_per_case),
    hourlyCost: nn(r.hourly_cost),
    declaredCasesPerMonth: nn(r.declared_cases_per_month),
    declaredMinutesPerCase: nn(r.declared_minutes_per_case),
    peopleCount: nn(r.people_count),
    notes: String(r.notes ?? '')
  }
}

const nonNeg = (v: unknown): number | null => (isNum(v) && v >= 0 ? v : null)

/** Guarda la evaluación. `confirmed: false` (extracciones) no confirma; tampoco quita la confirmación de una fila ya confirmada. */
export function saveAssessment(db: Db, input: Assessment, opts: { confirmed?: boolean } = {}): Assessment {
  getProcess(db, input.processId)
  const d = { ...DEFAULT_ASSESSMENT, ...input }
  const share = (v: unknown, def: number): number => (isNum(v) ? clamp01(v) : def)
  const people = nonNeg(d.peopleCount)
  run(
    db,
    `INSERT INTO process_assessment(process_id, rule_based, stability, major_change_planned, documentation, structured_input_share,
       digital_input_share, judgment_required, api_access, rework_rate, review_minutes_per_case, hourly_cost,
       declared_cases_per_month, declared_minutes_per_case, people_count, notes, confirmed)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(process_id) DO UPDATE SET rule_based=excluded.rule_based, stability=excluded.stability,
       major_change_planned=excluded.major_change_planned, documentation=excluded.documentation,
       structured_input_share=excluded.structured_input_share, digital_input_share=excluded.digital_input_share,
       judgment_required=excluded.judgment_required, api_access=excluded.api_access, rework_rate=excluded.rework_rate,
       review_minutes_per_case=excluded.review_minutes_per_case, hourly_cost=excluded.hourly_cost,
       declared_cases_per_month=excluded.declared_cases_per_month, declared_minutes_per_case=excluded.declared_minutes_per_case,
       people_count=excluded.people_count, notes=excluded.notes,
       confirmed=MAX(process_assessment.confirmed, excluded.confirmed)`,
    input.processId,
    to15(d.ruleBased),
    to15(d.stability),
    d.majorChangePlanned ? 1 : 0,
    to15(d.documentation),
    share(d.structuredInputShare, DEFAULT_ASSESSMENT.structuredInputShare),
    share(d.digitalInputShare, DEFAULT_ASSESSMENT.digitalInputShare),
    to15(d.judgmentRequired),
    d.apiAccess ? 1 : 0,
    isNum(d.reworkRate) ? clamp(d.reworkRate, 0, 5) : 0,
    nonNeg(d.reviewMinutesPerCase) ?? 0,
    nonNeg(d.hourlyCost),
    nonNeg(d.declaredCasesPerMonth),
    nonNeg(d.declaredMinutesPerCase),
    people === null ? null : Math.round(people),
    String(d.notes ?? ''),
    opts.confirmed === false ? 0 : 1
  )
  return getAssessment(db, input.processId)
}

// ---------- Recomendación ----------

const TREATMENTS: Treatment[] = ['eliminate_simplify', 'standardize', 'rule_workflow', 'agent_with_human', 'agent_full', 'assist_human', 'keep_human', 'need_more_info']

const mapCandidate = (r: Row): Candidate => {
  let ids: string[] = []
  try {
    const parsed = JSON.parse(String(r.evidence_ids ?? '[]'))
    if (Array.isArray(parsed)) ids = parsed.map(String)
  } catch {
    ids = []
  }
  return {
    processId: String(r.process_id),
    treatment: r.treatment as Treatment,
    automatableShare: r.automatable_share === null || r.automatable_share === undefined ? null : Number(r.automatable_share),
    rationale: String(r.rationale ?? ''),
    assumptions: String(r.assumptions ?? ''),
    evidenceIds: ids,
    reviewState: r.review_state as Candidate['reviewState'],
    origin: r.origin as Candidate['origin'],
    updatedAt: String(r.updated_at)
  }
}

export function getCandidate(db: Db, processId: string): Candidate | null {
  const r = one(db, 'SELECT * FROM automation_candidate WHERE process_id = ?', processId)
  return r ? mapCandidate(r) : null
}

export function saveCandidate(db: Db, c: CandidateInput): Candidate {
  getProcess(db, c.processId)
  if (!TREATMENTS.includes(c.treatment)) throw new Error('El tratamiento elegido no es válido.')
  const state = ['pending', 'validated', 'ready', 'rejected'].includes(c.reviewState) ? c.reviewState : 'pending'
  // Al volver a validar, el aviso de revisión anulada ya no corresponde.
  const assumptions = state === 'validated' || state === 'ready' ? (c.assumptions ?? '').replace(ANNULLED_LINE, '') : c.assumptions ?? ''
  const origin = ['ai', 'rules', 'manual'].includes(c.origin) ? c.origin : 'manual'
  run(
    db,
    `INSERT INTO automation_candidate(process_id, treatment, automatable_share, rationale, assumptions, evidence_ids, review_state, origin, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(process_id) DO UPDATE SET treatment=excluded.treatment, automatable_share=excluded.automatable_share,
       rationale=excluded.rationale, assumptions=excluded.assumptions, evidence_ids=excluded.evidence_ids,
       review_state=excluded.review_state, origin=excluded.origin, updated_at=excluded.updated_at`,
    c.processId,
    c.treatment,
    isNum(c.automatableShare) ? clamp01(c.automatableShare) : null,
    c.rationale ?? '',
    assumptions,
    JSON.stringify((c.evidenceIds ?? []).map(String)),
    state,
    origin,
    nowIso()
  )
  return getCandidate(db, c.processId)!
}

export function removeCandidate(db: Db, processId: string): void {
  run(db, 'DELETE FROM automation_candidate WHERE process_id = ?', processId)
}

// ---------- Revisión vencida ----------

/** Comienzo de la línea que se antepone a los supuestos cuando se anula una revisión. */
export const REVIEW_ANNULLED_PREFIX = 'Revisión anulada'
const ANNULLED_LINE = /^Revisión anulada el [^\n]*?: cambiaron los datos del proceso \([^\n]*?\)\.\s*/

const dmy = (d: Date): string => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`

/**
 * Único lugar donde se anula una revisión: si cambiaron los datos de un proceso y su recomendación estaba
 * validada o lista, vuelve a pendiente y se antepone a los supuestos
 * "Revisión anulada el <fecha>: cambiaron los datos del proceso (<motivo>)." (reemplaza una línea anterior igual).
 * Devuelve true si anuló algo.
 */
export function invalidateReview(db: Db, processId: string, reason: string, now: Date = new Date()): boolean {
  const c = getCandidate(db, processId)
  if (!c || (c.reviewState !== 'validated' && c.reviewState !== 'ready')) return false
  const rest = c.assumptions.replace(ANNULLED_LINE, '').trim()
  const line = `${REVIEW_ANNULLED_PREFIX} el ${dmy(now)}: cambiaron los datos del proceso (${reason}).`
  run(
    db,
    "UPDATE automation_candidate SET review_state = 'pending', assumptions = ?, updated_at = ? WHERE process_id = ?",
    rest ? `${line}\n${rest}` : line,
    nowIso(),
    processId
  )
  return true
}

/** Firma de los pasos para saber si un guardado cambió algo (sin los ids, que pueden regenerarse). */
export function stepsSignature(steps: DeclaredStep[]): string {
  return JSON.stringify(steps.map((s) => [s.activity, s.role, s.application, s.declaredMinutes, s.rule, s.evidenceId]))
}

/**
 * Firma de los datos de la evaluación ('' si no hay fila). Compara solo los datos, no si está confirmada:
 * confirmar sin cambios lo que trajo una extracción no anula una revisión validada.
 */
export function assessmentSignature(db: Db, processId: string): string {
  return hasAssessmentRow(db, processId) ? JSON.stringify(getAssessment(db, processId)) : ''
}

/** Procesos con eventos o evidencia de una fuente (para anular su revisión antes de borrarla). */
export function processesTouchedBySource(db: Db, sourceId: string): string[] {
  const ids = new Set<string>()
  for (const r of all<{ p: string }>(db, 'SELECT DISTINCT process_id AS p FROM event WHERE source_id = ? AND process_id IS NOT NULL', sourceId)) ids.add(String(r.p))
  for (const r of all<{ p: string }>(
    db,
    'SELECT DISTINCT st.process_id AS p FROM process_step_declared st JOIN evidence ev ON ev.id = st.evidence_id WHERE ev.source_id = ?',
    sourceId
  ))
    ids.add(String(r.p))
  for (const r of all<{ ref: string }>(db, "SELECT DISTINCT ref FROM evidence WHERE source_id = ? AND ref LIKE 'process:%'", sourceId)) {
    const id = String(r.ref).slice('process:'.length).split('#')[0]
    if (id && processExists(db, id)) ids.add(id)
  }
  return [...ids]
}

// ---------- Evidencia de un proceso ----------

/** Evidencia de los pasos, citas generales de la extracción y una de muestra por cada fuente de eventos. */
export function processEvidence(db: Db, processId: string): Evidence[] {
  const out = new Map<string, Evidence>()
  const add = (rows: Row[]): void => {
    for (const r of rows) {
      const e = mapEvidence(r)
      if (!out.has(e.id)) out.set(e.id, e)
    }
  }
  add(all(db, `${EVIDENCE_SELECT} JOIN process_step_declared st ON st.evidence_id = ev.id WHERE st.process_id = ? ORDER BY st.step_order`, processId))
  // citas generales (las de pasos se listan solo a través de sus pasos vigentes)
  add(all(db, `${EVIDENCE_SELECT} WHERE ev.ref = ? OR ev.ref = ? ORDER BY ev.rowid`, processRef(processId), unverifiedRef(processRef(processId))))
  const perSource = all<{ eid: string }>(
    db,
    'SELECT MIN(evidence_id) AS eid FROM event WHERE process_id = ? AND evidence_id IS NOT NULL GROUP BY source_id ORDER BY MIN(ocel_time)',
    processId
  )
  for (const { eid } of perSource) add(all(db, `${EVIDENCE_SELECT} WHERE ev.id = ?`, eid))
  // cambios en planillas: una evidencia por grabación (no son eventos)
  const cells = all<{ eid: string }>(
    db,
    'SELECT evidence_id AS eid FROM cell_change_batch WHERE process_id = ? AND evidence_id IS NOT NULL GROUP BY evidence_id ORDER BY MIN(observed_at)',
    processId
  )
  for (const { eid } of cells) add(all(db, `${EVIDENCE_SELECT} WHERE ev.id = ?`, eid))
  return [...out.values()]
}
