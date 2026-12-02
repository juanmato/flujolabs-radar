// Resúmenes, panorama del proyecto y recomendaciones por reglas.
import type { Assessment, Candidate, Overview, ProcessDetail, ProcessMetrics, ProcessScore, ProcessSummary, ProjectMeta, Recommendation, SourceKind, Treatment } from '@shared/types'
import type { Db } from './db'
import { processCellBatches } from './cellChanges'
import { processCaptureEvents } from './captureEvidence'
import { computeMetrics } from './metrics'
import { getAssessment, getCandidate, getProcess, hasAssessmentRow, hasSavedAssessment, isUnverifiedEvidence, listProcesses, listSteps, processEvidence, saveCandidate } from './processes'
import { computeScore, isAssessmentMissingLine, reworkNote, scoreSummary } from './score'

export { isUnverifiedEvidence }

/** Puntaje de un proceso con su estado de evaluación (confirmada, extraída sin confirmar o ausente). */
const scoreOf = (db: Db, project: ProjectMeta, processId: string, metrics: ProcessMetrics, assessment: Assessment): ProcessScore =>
  computeScore(metrics, assessment, project, hasSavedAssessment(db, processId), hasAssessmentRow(db, processId))
import { all } from './store'
import { fmt, isNum, pct } from './util'

export function processDetail(db: Db, project: ProjectMeta, processId: string): ProcessDetail {
  const process = getProcess(db, processId)
  const steps = listSteps(db, processId)
  const assessment = getAssessment(db, processId)
  const metrics = computeMetrics(db, processId, { steps, assessment })
  const score = scoreOf(db, project, processId, metrics, assessment)
  return {
    process,
    nSteps: steps.length,
    metrics,
    score,
    candidate: getCandidate(db, processId),
    steps,
    assessment,
    evidence: processEvidence(db, processId),
    cellBatches: processCellBatches(db, processId),
    captureEvents: processCaptureEvents(db, processId)
  }
}

export function processSummary(db: Db, project: ProjectMeta, processId: string): ProcessSummary {
  const process = getProcess(db, processId)
  const steps = listSteps(db, processId)
  const assessment = getAssessment(db, processId)
  const metrics = computeMetrics(db, processId, { steps, assessment })
  return { process, nSteps: steps.length, metrics, score: scoreOf(db, project, processId, metrics, assessment), candidate: getCandidate(db, processId) }
}

export function listSummaries(db: Db, project: ProjectMeta): ProcessSummary[] {
  return listProcesses(db).map((p) => processSummary(db, project, p.id))
}

/**
 * ¿El ahorro de este proceso entra en los totales de "horas recuperables" y "ahorro anual"?
 * Solo los procesos que se proponen automatizar o revisar (recomendación 'priorizar' o 'revisar'), y no si la
 * recomendación guardada es mantener manual o juntar más información, ni si el analista la rechazó.
 * Lo que no se propone automatizar no promete ahorro.
 */
export function countsTowardSavings(s: Pick<ProcessSummary, 'score' | 'candidate'>): boolean {
  const rec = s.score.recommendation
  if (rec !== 'priorizar' && rec !== 'revisar') return false
  const c = s.candidate
  if (!c) return true
  if (c.reviewState === 'rejected') return false
  return c.treatment !== 'keep_human' && c.treatment !== 'need_more_info'
}

export function overview(db: Db, project: ProjectMeta): Overview {
  const summaries = listSummaries(db, project)
  const nSources: Record<SourceKind, number> = { interview: 0, document: 0, system_log: 0, screen_capture: 0, activitywatch: 0 }
  for (const r of all<{ kind: SourceKind; n: number }>(db, 'SELECT kind, COUNT(*) AS n FROM source GROUP BY kind')) nSources[r.kind] = Number(r.n)
  const byRecommendation: Record<Recommendation, number> = { priorizar: 0, revisar: 0, diferir: 0, en_espera: 0, sin_datos: 0 }
  let totalHoursYearAsIs = 0
  let totalBenefitHoursYear = 0
  let totalBenefitMoneyYear = 0
  for (const s of summaries) {
    byRecommendation[s.score.recommendation]++
    // Lo que se consume hoy: todos los procesos con dato. Lo recuperable: solo lo que se propone automatizar.
    totalHoursYearAsIs += s.score.hoursYearAsIs ?? 0
    if (!countsTowardSavings(s)) continue
    totalBenefitHoursYear += s.score.benefitHoursYear ?? 0
    totalBenefitMoneyYear += s.score.benefitMoneyYear ?? 0
  }
  const top = [...summaries].sort((a, b) => (b.score.benefitHoursYear ?? -1) - (a.score.benefitHoursYear ?? -1))
  const appUsage = all<{ application: string; active_s: number; n_segments: number }>(db, 'SELECT * FROM v_app_usage ORDER BY active_s DESC').map((r) => ({
    application: String(r.application),
    activeHours: Number(r.active_s) / 3600,
    segments: Number(r.n_segments)
  }))
  return {
    project,
    nProcesses: summaries.length,
    nSources,
    totalHoursYearAsIs,
    totalBenefitHoursYear,
    totalBenefitMoneyYear,
    byRecommendation,
    top,
    appUsage
  }
}

/** Clasificación por reglas (sin IA) de un proceso a partir de su detalle. */
export function ruleCandidate(d: ProcessDetail): Omit<Candidate, 'updatedAt'> {
  const { metrics: m, score: s, assessment: a } = d
  const observedTop = isNum(m.topVariantShare) ? m.topVariantShare : null
  let treatment: Treatment
  let why: string
  if (s.recommendation === 'sin_datos') {
    treatment = 'need_more_info'
    // La falta de evaluación no explica por qué no hay volumen: se nombran los datos de volumen que faltan.
    why = `No se puede estimar el volumen de trabajo. ${s.missing.filter((x) => !isAssessmentMissingLine(x)).slice(0, 2).join('. ')}.`
  } else if (a.majorChangePlanned) {
    treatment = 'keep_human'
    why = 'Hay un cambio grande previsto en el proceso o en los sistemas: conviene esperar a que se implemente antes de automatizar.'
  } else if (s.recommendation === 'diferir') {
    treatment = 'keep_human'
    why = `El potencial (${pct(s.potential)}) y la facilidad (${Math.round(s.ease)} de 100) quedan por debajo de los umbrales: no conviene automatizarlo por ahora.`
  } else if ((s.benefitHoursYear ?? 0) < 20) {
    treatment = 'keep_human'
    why = `El ahorro estimado es de ${fmt(s.benefitHoursYear)} horas al año (menos de 20): no justifica el esfuerzo de automatizarlo.`
  } else if ((observedTop !== null && observedTop < 0.5) || a.ruleBased <= 2) {
    treatment = 'standardize'
    why =
      observedTop !== null && observedTop < 0.5
        ? `El camino más común cubre solo el ${pct(observedTop)} de los casos (${m.nVariants} caminos distintos): primero hay que ordenar y unificar el proceso.`
        : `Se declaró poco apego a reglas (${a.ruleBased} de 5): primero hay que acordar y escribir las reglas.`
  } else if (a.judgmentRequired >= 4) {
    treatment = 'assist_human'
    why = `Requiere mucho criterio humano (${a.judgmentRequired} de 5): conviene que la IA prepare y sugiera, y que la persona decida.`
  } else if (a.structuredInputShare >= 0.7 && a.judgmentRequired <= 2 && a.ruleBased >= 4) {
    treatment = 'rule_workflow'
    why = `La entrada es mayormente estructurada (${pct(a.structuredInputShare)}), sigue reglas claras (${a.ruleBased} de 5) y requiere poco criterio (${a.judgmentRequired} de 5): se puede automatizar con un flujo de reglas.`
  } else {
    treatment = 'agent_with_human'
    why = `Tiene volumen (${fmt(s.benefitHoursYear, 0)} h/año de ahorro posible) pero la entrada es en parte no estructurada (${pct(a.structuredInputShare)} estructurada) o requiere algo de criterio (${a.judgmentRequired} de 5): un agente de IA con revisión humana es la opción razonable.`
  }
  // Porción automatizable: no aplica si no se propone automatizar; si se midieron los caminos (3 casos o más),
  // la variante principal acotada por el potencial con el que se calcula el ahorro; si no, el potencial.
  const automatableShare =
    treatment === 'need_more_info' || treatment === 'keep_human' || treatment === 'standardize'
      ? null
      : observedTop !== null
        ? Math.min(observedTop, s.potential)
        : s.potential
  const rationale = s.recommendation === 'sin_datos' ? why : `${why} Números: ${scoreSummary(s)}.`
  const rework = reworkNote(s, a)
  const assumptions = [
    `Frecuencia tomada de: ${srcLabel(s.casesSource)}; tiempo por caso tomado de: ${srcLabel(s.minutesSource)}.`,
    `Retrabajo ${pct(a.reworkRate)} y ${fmt(a.reviewMinutesPerCase)} min de revisión por caso.${rework ? ` ${rework}.` : ''}`,
    `Costo por hora: ${fmt(s.hourlyCost, 0)}.`,
    `Confianza ${s.confidence} (${[m.sources.declared && 'declarado', m.sources.log && 'registro', m.sources.screen && 'pantalla'].filter(Boolean).join(', ') || 'sin fuentes'}).`
  ].join(' ')
  return {
    processId: d.process.id,
    treatment,
    automatableShare,
    rationale,
    assumptions,
    // Una cita que no se encontró en el texto de su fuente nunca se vincula como respaldo.
    evidenceIds: d.evidence.filter((e) => !isUnverifiedEvidence(e)).slice(0, 5).map((e) => e.id),
    reviewState: 'pending',
    origin: 'rules'
  }
}

const srcLabel = (v: string): string =>
  ({ screen: 'grabaciones de pantalla', log: 'registro del sistema', declared: 'lo declarado', none: 'sin dato' })[v] ?? v

/**
 * Guarda la clasificación por reglas.
 * - Sin `processIds`: recorre todos los procesos; completa los que no tienen recomendación y, con `force`, reemplaza las demás.
 * - Con `processIds`: solo esos procesos, reemplazando su recomendación (una lista vacía no toca nada).
 * Nunca pisa una recomendación validada o lista.
 */
export function suggestByRules(db: Db, project: ProjectMeta, force = false, processIds?: string[]): Candidate[] {
  const only = Array.isArray(processIds) ? new Set(processIds) : null
  const out: Candidate[] = []
  for (const p of listProcesses(db)) {
    if (only && !only.has(p.id)) continue
    const existing = getCandidate(db, p.id)
    if (existing && !force && !only) continue
    if (existing && (existing.reviewState === 'validated' || existing.reviewState === 'ready')) continue
    const d = processDetail(db, project, p.id)
    out.push(saveCandidate(db, ruleCandidate(d)))
  }
  return out
}
