// Métricas por proceso, calculadas con las vistas de schema.sql.
import type { Assessment, DeclaredStep, ProcessMetrics, VariantCount } from '@shared/types'
import { type Db, normAlias } from './db'
import { getAssessment, hasAssessmentRow, listSteps } from './processes'
import { all, one } from './store'
import { avg, isNum, mergeIntervals, ms } from './util'

/** Actividad sintética que se crea cuando una grabación no marcó pasos. */
export const FULL_RUN_ACTIVITY = 'Ejecución completa'

const DAY_MS = 86400000

/** Días mínimos que cubre cada archivo de registro al calcular la frecuencia. */
export const MIN_LOG_SPAN_DAYS = 30

/** Casos con duración completa mínimos para medir el tiempo por caso con el registro. */
export const MIN_COMPLETE_LOG_CASES = 3

/** Días cubiertos por varias fuentes de registro: unión de [primero, máx(último, primero + 30 días)]. */
export function logCoveredDays(perSource: { first: string | null; last: string | null }[]): number | null {
  const ivs: [number, number][] = []
  for (const r of perSource) {
    if (!r.first || !r.last) continue
    const a = ms(r.first)
    const b = ms(r.last)
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    ivs.push([a, Math.max(b, a + MIN_LOG_SPAN_DAYS * DAY_MS)])
  }
  if (!ivs.length) return null
  return mergeIntervals(ivs).reduce((t, [a, b]) => t + (b - a), 0) / DAY_MS
}

/** Casos observados mínimos para medir caminos (variantes). */
export const MIN_CASES_FOR_VARIANTS = 3

export function computeMetrics(db: Db, processId: string, pre?: { steps?: DeclaredStep[]; assessment?: Assessment }): ProcessMetrics {
  const steps = pre?.steps ?? listSteps(db, processId)
  const assessment = pre?.assessment ?? getAssessment(db, processId)

  // ---- registro del sistema ----
  // Período cubierto: unión de los intervalos [primer evento, último evento] de CADA archivo de registro, cada uno
  // estirado hacia adelante a un mínimo de 30 días (una exportación mensual con 3 casos el mismo día = 3/mes).
  // El hueco entre dos exportaciones separadas no cuenta como período cubierto.
  const nCasesLog = Number(
    one<{ n: number }>(db, "SELECT COUNT(DISTINCT case_id) AS n FROM v_case_activity WHERE process_id = ? AND origin = 'system_log'", processId)!.n
  )
  const perSource = all<{ first: string | null; last: string | null }>(
    db,
    "SELECT MIN(ts) AS first, MAX(ts) AS last FROM v_case_activity WHERE process_id = ? AND origin = 'system_log' GROUP BY source_id",
    processId
  )
  const spanDaysLog = nCasesLog > 0 ? logCoveredDays(perSource) : null
  const casesPerMonthLog = nCasesLog >= 3 && spanDaysLog !== null && spanDaysLog > 0 ? (nCasesLog / spanDaysLog) * 30.44 : null
  // Tiempo por caso según el registro: solo casos con duración en TODOS sus eventos (un caso a medias subestima).
  const logDur = all<{ s: number | null; nd: number; n: number }>(
    db,
    "SELECT SUM(duration_s) AS s, COUNT(duration_s) AS nd, COUNT(*) AS n FROM v_case_activity WHERE process_id = ? AND origin = 'system_log' GROUP BY case_id",
    processId
  )
  const completeCases = logDur.filter((r) => Number(r.n) > 0 && Number(r.nd) === Number(r.n))
  const minutesPerCaseLog = completeCases.length >= MIN_COMPLETE_LOG_CASES ? avg(completeCases.map((r) => Number(r.s) / 60)) : null

  // ---- pantalla ----
  const screenCases = all<{ case_id: string; act: number; clip: number; nui: number }>(
    db,
    `SELECT ca.case_id, SUM(IFNULL(ef.active_s, 0)) AS act, SUM(IFNULL(ef.clipboard_changes, 0)) AS clip, SUM(IFNULL(ef.n_ui_events, 0)) AS nui
     FROM v_case_activity ca LEFT JOIN v_activity_effort ef ON ef.event_id = ca.event_id
     WHERE ca.process_id = ? AND ca.origin = 'screen' GROUP BY ca.case_id`,
    processId
  )
  const nCasesScreen = screenCases.length
  const withUi = screenCases.filter((r) => Number(r.nui) > 0)
  const minutesPerCaseScreen = avg(withUi.map((r) => Number(r.act) / 60))
  const clipboardPerCase = avg(withUi.map((r) => Number(r.clip)))

  // Cambios de aplicación entre segmentos consecutivos de cada grabación, sumados por caso.
  const uiRows = all<{ rec: string | null; app: string | null }>(
    db,
    `SELECT (SELECT value FROM event_attribute a WHERE a.event_id = e.ocel_id AND a.name = 'recording_id') AS rec,
            (SELECT object_id FROM event_object o WHERE o.event_id = e.ocel_id AND o.ocel_qualifier = 'in_application') AS app
     FROM event e WHERE e.process_id = ? AND e.level = 'ui' ORDER BY rec, e.ocel_time, e.ocel_id`,
    processId
  )
  const switchesByRec = new Map<string, number>()
  let prevRec: string | null = null
  let prevApp: string | null = null
  for (const r of uiRows) {
    if (!r.rec) continue
    if (r.rec !== prevRec) {
      prevRec = r.rec
      prevApp = r.app
      switchesByRec.set(r.rec, 0)
      continue
    }
    if (r.app !== prevApp) switchesByRec.set(r.rec, (switchesByRec.get(r.rec) ?? 0) + 1)
    prevApp = r.app
  }
  const recCase = all<{ rec: string; case_id: string }>(
    db,
    `SELECT DISTINCT a.value AS rec, ca.case_id FROM v_case_activity ca
     JOIN event_attribute a ON a.event_id = ca.event_id AND a.name = 'recording_id'
     WHERE ca.process_id = ? AND ca.origin = 'screen'`,
    processId
  )
  const switchesByCase = new Map<string, number>()
  for (const { rec, case_id } of recCase) {
    if (!switchesByRec.has(rec)) continue
    switchesByCase.set(case_id, (switchesByCase.get(case_id) ?? 0) + (switchesByRec.get(rec) ?? 0))
  }
  const appSwitchesPerCase = avg([...switchesByCase.values()])

  // ---- declarado ----
  const stepMinutes = steps.map((s) => s.declaredMinutes).filter(isNum)
  const minutesPerCaseDeclared = isNum(assessment.declaredMinutesPerCase)
    ? assessment.declaredMinutesPerCase
    : stepMinutes.length
      ? stepMinutes.reduce((a, b) => a + b, 0)
      : null

  // ---- variantes ----
  const variantRows = all<{ origin: 'system_log' | 'screen'; variant: string; c: number }>(
    db,
    'SELECT origin, variant, COUNT(*) AS c FROM v_case_variant WHERE process_id = ? GROUP BY origin, variant ORDER BY c DESC, variant',
    processId
  )
  // Una grabación sin pasos marcados no dice nada del camino: su actividad sintética no cuenta como variante.
  const isFullRun = (variant: string): boolean => variant.split(' → ').every((seg) => seg === FULL_RUN_ACTIVITY)
  const byOrigin = (o: 'system_log' | 'screen'): VariantCount[] =>
    variantRows
      .filter((r) => r.origin === o && !isFullRun(String(r.variant)))
      .map((r) => ({ variant: String(r.variant), count: Number(r.c), origin: o }))
  const logVariants = byOrigin('system_log')
  const screenVariants = byOrigin('screen')
  // Registro si tiene al menos 3 casos; si no, pantalla. Con menos de 3 casos (de cualquier origen) no se mide:
  // con 1 o 2 casos "el camino más común" siempre daría 50% o 100%.
  const pref: VariantCount[] = nCasesLog >= MIN_CASES_FOR_VARIANTS ? logVariants : screenVariants
  const prefTotal = pref.reduce((a, v) => a + v.count, 0)
  const measured = prefTotal >= MIN_CASES_FOR_VARIANTS
  const nVariants = measured ? pref.length : 0
  const topVariantShare = measured ? pref[0].count / prefTotal : null
  const variants = [...logVariants.slice(0, 8), ...screenVariants.slice(0, 8)]

  // ---- declarado vs observado ----
  const obs = all<{ activity: string; origin: string; case_id: string; active_s: number | null }>(
    db,
    `SELECT ca.activity, ca.origin, ca.case_id, ef.active_s FROM v_case_activity ca
     LEFT JOIN v_activity_effort ef ON ef.event_id = ca.event_id WHERE ca.process_id = ?`,
    processId
  )
  const declaredKeys = new Set(steps.map((s) => normAlias(s.activity)))
  const declaredVsObserved = steps.map((s) => {
    const key = normAlias(s.activity)
    const matches = obs.filter((o) => normAlias(o.activity) === key)
    const screenMin = matches.filter((o) => o.origin === 'screen' && o.active_s !== null).map((o) => Number(o.active_s) / 60)
    return { activity: s.activity, declaredMinutes: s.declaredMinutes, observedMinutes: avg(screenMin), observedCount: matches.length }
  })
  const undeclared: { activity: string; nCases: number }[] = []
  if (steps.length) {
    const groups = new Map<string, { activity: string; cases: Set<string> }>()
    for (const o of obs) {
      const key = normAlias(o.activity)
      if (declaredKeys.has(key) || o.activity === FULL_RUN_ACTIVITY) continue
      const g = groups.get(key) ?? { activity: o.activity, cases: new Set<string>() }
      g.cases.add(o.case_id)
      groups.set(key, g)
    }
    for (const g of groups.values()) undeclared.push({ activity: g.activity, nCases: g.cases.size })
    undeclared.sort((a, b) => b.nCases - a.nCases || a.activity.localeCompare(b.activity))
  }

  // ---- aplicaciones y personas ----
  const observedApps = all<{ label: string }>(
    db,
    `SELECT DISTINCT o.label FROM event e JOIN event_object eo ON eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'in_application'
     JOIN object o ON o.ocel_id = eo.object_id WHERE e.process_id = ? ORDER BY o.label`,
    processId
  ).map((r) => String(r.label))
  const apps = new Map<string, string>()
  for (const a of [...observedApps, ...steps.map((s) => s.application)]) {
    const t = a.trim()
    const k = normAlias(t)
    if (t && k && !apps.has(k)) apps.set(k, t)
  }
  const perf = one<{ n: number }>(
    db,
    `SELECT COUNT(DISTINCT eo.object_id) AS n FROM event e JOIN event_object eo ON eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'performer'
     WHERE e.process_id = ?`,
    processId
  )!
  const observedPerformers = Number(perf.n)
  const nPerformers = observedPerformers > 0 ? observedPerformers : assessment.peopleCount ?? 0

  const declared =
    steps.length > 0 ||
    (hasAssessmentRow(db, processId) &&
      (isNum(assessment.declaredCasesPerMonth) || isNum(assessment.declaredMinutesPerCase) || isNum(assessment.peopleCount)))

  return {
    processId,
    sources: { declared, log: nCasesLog > 0, screen: nCasesScreen > 0 },
    nCasesLog,
    nCasesScreen,
    spanDaysLog,
    casesPerMonthLog,
    minutesPerCaseScreen,
    minutesPerCaseLog,
    minutesPerCaseDeclared,
    nPerformers,
    applications: [...apps.values()],
    nVariants,
    topVariantShare,
    variants,
    clipboardPerCase,
    appSwitchesPerCase,
    declaredVsObserved,
    undeclared
  }
}
