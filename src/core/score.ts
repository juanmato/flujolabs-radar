// Puntaje de automatizabilidad: función pura sobre métricas + evaluación + proyecto.
import type { Assessment, EaseBand, ProcessMetrics, ProcessScore, ProjectMeta, Recommendation, ScoreLine, ValueSource } from '@shared/types'
import { DEFAULT_WEIGHTS } from '@shared/types'
import { clamp, clamp01, fmt, isNum, pct, round } from './util'

export const DEFAULT_ASSESSMENT: Omit<Assessment, 'processId'> = {
  ruleBased: 3,
  stability: 3,
  majorChangePlanned: false,
  documentation: 3,
  structuredInputShare: 0.5,
  digitalInputShare: 0.8,
  judgmentRequired: 3,
  apiAccess: false,
  reworkRate: 0,
  reviewMinutesPerCase: 0,
  hourlyCost: null,
  declaredCasesPerMonth: null,
  declaredMinutesPerCase: null,
  peopleCount: null,
  notes: ''
}

export function easeBand(ease: number): EaseBand {
  return ease >= 65 ? 'facil' : ease >= 35 ? 'media' : 'dificil'
}

/** Variabilidad 0..1 usada por el potencial. */
export function variability(metrics: Pick<ProcessMetrics, 'topVariantShare'>, a: Pick<Assessment, 'ruleBased'>): number {
  const declared = (5 - a.ruleBased) / 4
  if (isNum(metrics.topVariantShare)) return ((1 - metrics.topVariantShare) + declared) / 2
  return declared
}

/** Aplicaciones que cuentan para la facilidad (no cuenta el comodín "Otra aplicación"). */
export function countApps(applications: string[]): number {
  return applications.filter((a) => a.trim() && a.trim().toLowerCase() !== 'otra aplicación').length
}

/** Primera línea de `missing` cuando el proceso no tiene ninguna evaluación (ni confirmada ni extraída). */
export const NOT_ASSESSED_MISSING = 'Falta la evaluación del proceso: los factores de potencial y facilidad son supuestos'
/**
 * Primera línea de `missing` cuando hay datos de evaluación que vinieron de una extracción (entrevista o documento)
 * pero ninguna persona los confirmó todavía.
 */
export const NOT_CONFIRMED_MISSING =
  'Falta confirmar la evaluación del proceso: algunos datos salen de una entrevista o documento y otros son supuestos; revisalos y guardá la evaluación'
/** Se agrega al detalle de cada línea del desglose que usa un valor supuesto (valor por defecto, nadie lo cargó). */
export const ASSUMED_TAG = '(supuesto, sin evaluar)'
/** Se agrega al detalle de las escalas que una extracción pudo haber completado, mientras nadie confirme la evaluación. */
export const UNCONFIRMED_TAG = '(sin confirmar)'

/** true si la línea es la primera de `missing` que avisa que falta (confirmar) la evaluación. */
export const isAssessmentMissingLine = (line: string): boolean => line === NOT_ASSESSED_MISSING || line === NOT_CONFIRMED_MISSING

/**
 * Estado de la evaluación de un puntaje: 'confirmed' (una persona la guardó, o un puntaje viejo sin el campo),
 * 'unconfirmed' (hay datos de una extracción sin confirmar) o 'missing' (no hay ninguna evaluación).
 */
export function assessmentStatus(s: Pick<ProcessScore, 'assessed' | 'missing'>): 'confirmed' | 'unconfirmed' | 'missing' {
  if (s.assessed !== false) return 'confirmed'
  return (s.missing ?? [])[0] === NOT_CONFIRMED_MISSING ? 'unconfirmed' : 'missing'
}

/** Escalas de la evaluación que una extracción puede completar (el resto de los factores nunca sale de una entrevista). */
const EXTRACTABLE_LINES = new Set(['Variabilidad', 'Criterio humano', 'Estabilidad del proceso y los sistemas'])

/** ¿El tiempo por caso es medido (pantalla o registro)? Lo medido ya incluye las repeticiones: no se suma retrabajo. */
export const isMeasuredMinutes = (src: ValueSource): boolean => src === 'screen' || src === 'log'

/**
 * Explicación de cómo entró el retrabajo en las horas al año (null si no hay retrabajo declarado o no hay tiempo por caso).
 * No va en `missing` (no es un dato faltante): la usan los supuestos de la recomendación por reglas, el informe y la interfaz.
 */
export function reworkNote(s: Pick<ProcessScore, 'minutesSource'>, a: Pick<Assessment, 'reworkRate'>): string | null {
  if (!isNum(a.reworkRate) || !(a.reworkRate > 0) || s.minutesSource === 'none') return null
  return isMeasuredMinutes(s.minutesSource)
    ? `El retrabajo declarado (${pct(a.reworkRate)}) no se suma a las horas: el tiempo por caso es medido y ya incluye las repeticiones`
    : `El retrabajo declarado (${pct(a.reworkRate)}) se suma a las horas porque el tiempo por caso es declarado`
}

/**
 * @param assessed false si ninguna persona confirmó la evaluación: no se puede priorizar y el desglose lo aclara.
 * @param hasAssessmentData solo cuenta con `assessed` false: true si hay una fila de evaluación que completó una
 *   extracción (datos de una entrevista sin confirmar); false si no hay ninguna (todo es supuesto).
 */
export function computeScore(
  metrics: ProcessMetrics,
  assessment: Assessment,
  project: Pick<ProjectMeta, 'weights' | 'hourlyCostDefault' | 'workdaysPerYear' | 'hoursPerDay'>,
  assessed = true,
  hasAssessmentData = false
): ProcessScore {
  const w = { ...DEFAULT_WEIGHTS, ...(project.weights ?? {}) }
  const a = assessment

  // Frecuencia: log → declarado. La pantalla nunca da frecuencia.
  let casesPerMonth: number | null = null
  let casesSource: ValueSource = 'none'
  if (isNum(metrics.casesPerMonthLog)) {
    casesPerMonth = metrics.casesPerMonthLog
    casesSource = 'log'
  } else if (isNum(a.declaredCasesPerMonth)) {
    casesPerMonth = a.declaredCasesPerMonth
    casesSource = 'declared'
  }

  // Minutos por caso: pantalla → log → declarado.
  let minutesPerCase: number | null = null
  let minutesSource: ValueSource = 'none'
  if (isNum(metrics.minutesPerCaseScreen)) {
    minutesPerCase = metrics.minutesPerCaseScreen
    minutesSource = 'screen'
  } else if (isNum(metrics.minutesPerCaseLog)) {
    minutesPerCase = metrics.minutesPerCaseLog
    minutesSource = 'log'
  } else if (isNum(metrics.minutesPerCaseDeclared)) {
    minutesPerCase = metrics.minutesPerCaseDeclared
    minutesSource = 'declared'
  }

  const rework = isNum(a.reworkRate) ? a.reworkRate : 0
  const review = isNum(a.reviewMinutesPerCase) ? a.reviewMinutesPerCase : 0
  // Lo medido (pantalla o registro) ya incluye las repeticiones: el retrabajo solo multiplica lo declarado.
  // La revisión se suma siempre (es otra persona u otro momento, no queda en la medición).
  const reworkFactor = isMeasuredMinutes(minutesSource) ? 1 : 1 + rework
  const hoursYearAsIs =
    casesPerMonth !== null && minutesPerCase !== null ? (casesPerMonth * 12 * (minutesPerCase * reworkFactor + review)) / 60 : null

  // Potencial
  const V = variability(metrics, a)
  const dUnstructured = w.unstructuredInput * (1 - a.structuredInputShare)
  const dNonDigital = w.nonDigitalInput * (1 - a.digitalInputShare)
  const dVariability = w.variability * V
  const dJudgment = (w.judgment * (a.judgmentRequired - 1)) / 4
  const potential = clamp01(1 - dUnstructured - dNonDigital - dVariability - dJudgment)
  const observedTop = isNum(metrics.topVariantShare)
  const potentialBreakdown: ScoreLine[] = [
    {
      label: 'Entrada no estructurada',
      delta: -round(dUnstructured * 100),
      detail: `El ${pct(a.structuredInputShare)} de la información de entrada llega con formato fijo (formularios, planillas); el resto hay que interpretarlo.`
    },
    {
      label: 'Entrada no digital',
      delta: -round(dNonDigital * 100),
      detail: `El ${pct(a.digitalInputShare)} de la entrada ya es digital; lo que llega en papel o por teléfono hay que transcribirlo.`
    },
    {
      label: 'Variabilidad',
      delta: -round(dVariability * 100),
      detail: observedTop
        ? `El camino más común cubre el ${pct(metrics.topVariantShare)} de los casos observados y el proceso se declaró ${a.ruleBased} de 5 en apego a reglas.`
        : `Se declaró ${a.ruleBased} de 5 en apego a reglas (todavía no hay casos observados para medir los caminos).`
    },
    {
      label: 'Criterio humano',
      delta: -round(dJudgment * 100),
      detail: `Se declaró que requiere ${a.judgmentRequired} de 5 en criterio o decisiones de una persona.`
    }
  ]

  // Facilidad
  const nApps = countApps(metrics.applications)
  const eApps = w.perExtraApplication * Math.max(0, nApps - 1)
  const eStab = w.perInstabilityPoint * (5 - a.stability)
  const eDoc = w.perMissingDocPoint * (5 - a.documentation)
  const eApi = a.apiAccess ? w.apiBonus : 0
  const ease = clamp(100 - eApps - eStab - eDoc + eApi, 0, 100)
  const easeBreakdown: ScoreLine[] = [
    {
      label: 'Aplicaciones involucradas',
      delta: -round(eApps),
      detail: nApps <= 1 ? `Se usa ${nApps === 0 ? 'ninguna aplicación identificada' : 'una sola aplicación'}.` : `Se usan ${nApps} aplicaciones; cada una extra suma integraciones.`
    },
    {
      label: 'Estabilidad del proceso y los sistemas',
      delta: -round(eStab),
      detail: `Estabilidad declarada ${a.stability} de 5.`
    },
    {
      label: 'Documentación',
      delta: -round(eDoc),
      detail: `Documentación declarada ${a.documentation} de 5.`
    },
    {
      label: 'Acceso por API',
      delta: round(eApi),
      detail: a.apiAccess ? 'Los sistemas tienen API o integración disponible.' : 'No se indicó acceso por API: habría que operar la pantalla.'
    }
  ]
  const band = easeBand(ease)
  if (!assessed) {
    // Sin fila, todo lo que sale de la evaluación es un valor por defecto. Con una fila de una extracción, las
    // escalas pudieron salir de la entrevista (sin confirmar) y el resto sigue siendo supuesto.
    // La cantidad de aplicaciones sale de los datos.
    for (const l of [...potentialBreakdown, ...easeBreakdown]) {
      if (l.label === 'Aplicaciones involucradas') continue
      l.detail = `${l.detail} ${hasAssessmentData && EXTRACTABLE_LINES.has(l.label) ? UNCONFIRMED_TAG : ASSUMED_TAG}`
    }
  }

  const hourlyCost = isNum(a.hourlyCost) ? a.hourlyCost : isNum(project.hourlyCostDefault) ? project.hourlyCostDefault : 0
  const benefitHoursYear = hoursYearAsIs !== null ? potential * hoursYearAsIs : null
  const benefitMoneyYear = benefitHoursYear !== null ? benefitHoursYear * hourlyCost : null
  const yearHours = (project.workdaysPerYear || 220) * (project.hoursPerDay || 8)
  const fteEquivalent = benefitHoursYear !== null && yearHours > 0 ? benefitHoursYear / yearHours : null

  let recommendation: Recommendation
  if (hoursYearAsIs === null) recommendation = 'sin_datos'
  else if (a.majorChangePlanned) recommendation = 'en_espera'
  else {
    const okP = potential >= w.potentialThreshold
    const okE = ease >= w.easeThreshold
    recommendation = okP && okE ? 'priorizar' : okP || okE ? 'revisar' : 'diferir'
    // Sin evaluación confirmada los factores son supuestos o no revisados: no alcanza para priorizar.
    if (!assessed && recommendation === 'priorizar') recommendation = 'revisar'
  }

  const nSources = [metrics.sources.declared, metrics.sources.log, metrics.sources.screen].filter(Boolean).length
  const confidence = nSources >= 3 ? 'alta' : nSources === 2 ? 'media' : 'baja'

  const missing: string[] = []
  if (!assessed) missing.push(hasAssessmentData ? NOT_CONFIRMED_MISSING : NOT_ASSESSED_MISSING)
  if (casesPerMonth === null) {
    missing.push(
      metrics.nCasesLog > 0
        ? `No hay frecuencia: el registro del sistema tiene solo ${metrics.nCasesLog} caso(s); cargá uno más largo o indicá los casos por mes`
        : 'No hay frecuencia: cargá un registro del sistema o indicá los casos por mes'
    )
  }
  if (minutesPerCase === null) missing.push('No hay tiempo por caso: grabá algunos casos en pantalla, cargá un registro con duraciones o indicá los minutos por caso')
  if (!metrics.sources.declared) missing.push('No hay información declarada: cargá una entrevista o completá los pasos y la evaluación')
  if (!metrics.sources.log) missing.push('No hay registro del sistema: con uno se miden la frecuencia real y los caminos del proceso')
  if (!metrics.sources.screen) missing.push('No hay grabaciones de pantalla: con ellas se mide el tiempo activo real de cada caso')
  if (!(hourlyCost > 0)) missing.push('No hay costo por hora: indicalo en el proyecto o en la evaluación para estimar el ahorro en dinero')

  return {
    processId: metrics.processId,
    assessed,
    assessmentState: assessed ? 'confirmed' : hasAssessmentData ? 'extracted' : 'none',
    casesPerMonth,
    casesSource,
    minutesPerCase,
    minutesSource,
    hoursYearAsIs,
    potential,
    potentialBreakdown,
    ease,
    easeBreakdown,
    easeBand: band,
    benefitHoursYear,
    benefitMoneyYear,
    fteEquivalent,
    hourlyCost,
    recommendation,
    confidence,
    missing
  }
}

/** Texto corto del puntaje (para justificaciones). */
export function scoreSummary(s: ProcessScore): string {
  return `${fmt(s.casesPerMonth)} casos/mes × ${fmt(s.minutesPerCase)} min = ${fmt(s.hoursYearAsIs, 0)} h/año; potencial ${pct(s.potential)}, facilidad ${Math.round(s.ease)}`
}
