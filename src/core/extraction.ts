// Aplica una propuesta de extracción (de IA o armada a mano) como procesos, pasos y evidencia.
import type { ExtractionProposal, SourceKind, StepInput } from '@shared/types'
import { type Db, normAlias } from './db'
import { createProcess, getAssessment, getProcess, hasSavedAssessment, invalidateReview, listSteps, processExists, saveAssessment, saveSteps, updateProcess } from './processes'
import { createEvidence, one, processRef, sourceTypeForKind } from './store'
import { findQuote, unverifiedRef } from './quote'
import { isNum, to15 } from './util'

const stepKey = (activity: string): string => normAlias(activity) || activity.trim().toLowerCase()

/**
 * Proceso nuevo: se crea con los pasos y la evaluación de la propuesta.
 * Proceso existente (matchProcessId): se AGREGA, nunca se reemplaza. Entran al final solo los pasos cuyo nombre
 * no existe todavía; de la evaluación se completan solo los datos de volumen que estén vacíos; las escalas 1–5 que
 * traiga la propuesta se escriben mientras nadie haya confirmado la evaluación (lo que vino de otra extracción se
 * puede actualizar; lo que guardó una persona, no); los problemas se suman a las notas.
 */
export function applyExtraction(db: Db, proposal: ExtractionProposal): { created: number; updated: number } {
  const src = one<{ id: string; kind: SourceKind }>(db, 'SELECT id, kind FROM source WHERE id = ?', proposal.sourceId)
  if (!src) throw new Error('La fuente de la propuesta ya no existe. Volvé a cargar la entrevista o el documento.')
  const sourceType = sourceTypeForKind(src.kind)
  let created = 0
  let updated = 0
  const sourceText = String(one(db, 'SELECT text FROM source WHERE id = ?', src.id)?.text ?? '')
  /** Evidencia de una cita: si aparece en el texto fuente se guarda el fragmento exacto; si no, queda marcada y con confianza baja. */
  const quoteEvidence = (ref: string, raw: string): string => {
    const found = findQuote(sourceText, raw)
    return found !== null
      ? createEvidence(db, src.id, sourceType, ref, found, 0.5)
      : createEvidence(db, src.id, sourceType, unverifiedRef(ref), raw, 0.2)
  }
  for (const ep of proposal.processes ?? []) {
    let processId: string
    /** ¿Se escribió algo en un proceso existente? (para anular su revisión si estaba validada) */
    let touched = false
    const existed = !!ep.matchProcessId && processExists(db, ep.matchProcessId)
    if (existed) {
      processId = ep.matchProcessId as string
      const cur = getProcess(db, processId)
      if ((!cur.description && (ep.description ?? '').trim()) || (!cur.owner && (ep.owner ?? '').trim())) touched = true
      updateProcess(db, processId, {
        description: cur.description || ep.description || '',
        owner: cur.owner || ep.owner || ''
      })
      updated++
    } else {
      if (!(ep.name ?? '').trim()) continue
      processId = createProcess(db, { name: ep.name, description: ep.description, owner: ep.owner }).id
      created++
    }

    if (ep.steps?.length) {
      // Los pasos que ya estaban se conservan tal cual (con su id y su evidencia); los nuevos van al final.
      const current = existed ? listSteps(db, processId) : []
      const merged: StepInput[] = current.map((s) => ({
        id: s.id,
        activity: s.activity,
        role: s.role,
        application: s.application,
        declaredMinutes: s.declaredMinutes,
        rule: s.rule,
        evidenceId: s.evidenceId
      }))
      const known = new Set(current.map((s) => stepKey(s.activity)))
      for (const s of ep.steps) {
        const activity = (s.activity ?? '').trim()
        if (!activity) continue
        if (existed) {
          const key = stepKey(activity)
          if (known.has(key)) continue
          known.add(key)
        }
        // La ref usa la posición final del paso, para no chocar con la de un paso existente.
        const ref = processRef(processId, `paso ${merged.length + 1}`)
        merged.push({
          activity,
          role: s.role ?? '',
          application: s.application ?? '',
          declaredMinutes: isNum(s.declaredMinutes) ? s.declaredMinutes : null,
          rule: s.rule ?? '',
          evidenceId: s.quote?.trim() ? quoteEvidence(ref, s.quote.trim()) : null
        })
      }
      if (!existed || merged.length > current.length) {
        saveSteps(db, processId, merged)
        if (merged.length > current.length) touched = true
      }
    }
    for (const q of ep.quotes ?? []) {
      const quote = q?.trim()
      if (!quote) continue
      const exact = findQuote(sourceText, quote) ?? quote
      const dup = one(db, "SELECT 1 AS x FROM evidence WHERE source_id = ? AND (ref = ? OR ref = ?) AND quote = ?", src.id, processRef(processId), unverifiedRef(processRef(processId)), exact)
      if (!dup) {
        quoteEvidence(processRef(processId), quote)
        touched = true
      }
    }

    const confirmed = hasSavedAssessment(db, processId)
    const a = getAssessment(db, processId)
    const next = { ...a }
    let changed = false
    // Volumen: solo se completa lo que está vacío.
    if (isNum(ep.casesPerMonth) && a.declaredCasesPerMonth === null) {
      next.declaredCasesPerMonth = ep.casesPerMonth
      changed = true
    }
    if (isNum(ep.minutesPerCase) && a.declaredMinutesPerCase === null) {
      next.declaredMinutesPerCase = ep.minutesPerCase
      changed = true
    }
    if (isNum(ep.peopleCount) && a.peopleCount === null) {
      next.peopleCount = ep.peopleCount
      changed = true
    }
    // Escalas 1–5: mientras nadie confirmó la evaluación, cada extracción actualiza las que trae (las nulas no
    // tocan nada). Una vez confirmada por una persona, no se pisa. Solo cuenta como cambio si el valor es distinto.
    if (!confirmed) {
      const scale = (v: unknown, cur: number): number => (isNum(v) ? to15(v) : cur)
      next.ruleBased = scale(ep.ruleBased, a.ruleBased)
      next.judgmentRequired = scale(ep.judgmentRequired, a.judgmentRequired)
      next.stability = scale(ep.stability, a.stability)
      if (next.ruleBased !== a.ruleBased || next.judgmentRequired !== a.judgmentRequired || next.stability !== a.stability) changed = true
    }
    const pain = (ep.painPoints ?? '').trim()
    if (pain && !a.notes.includes(pain)) {
      next.notes = a.notes ? `${a.notes}\n${pain}` : pain
      changed = true
    }
    // Un proceso existente sin nada nuevo no se guarda (no hay nada que escribir ni revisión que anular).
    // Lo que trae una entrevista son datos, no una evaluación revisada: el proceso sigue "sin evaluar" hasta que una persona la guarde.
    if (changed || !existed) saveAssessment(db, next, { confirmed: false })
    if (existed && (touched || changed)) invalidateReview(db, processId, 'se aplicó una extracción de una entrevista o documento')
  }
  return { created, updated }
}

// La búsqueda de citas vive en quote.ts (la usa también la migración de db); se reexporta por compatibilidad.
export { findQuote } from './quote'
