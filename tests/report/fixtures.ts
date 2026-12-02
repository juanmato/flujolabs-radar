import {
  DEFAULT_WEIGHTS,
  type Assessment,
  type Candidate,
  type Overview,
  type ProcessDetail,
  type ProcessMetrics,
  type ProcessScore,
  type ProjectMeta,
  type Recommendation
} from '../../src/shared/types'
import { countsTowardSavings } from '../../src/core/analysis'

export const project: ProjectMeta = {
  id: 'p1',
  name: 'Diagnóstico 2026',
  client: 'Ferretería Los Andes S.R.L.',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-02-01T00:00:00Z',
  currency: 'ARS',
  hourlyCostDefault: 6500,
  workdaysPerYear: 220,
  hoursPerDay: 8,
  aiOptIn: false,
  weights: { ...DEFAULT_WEIGHTS }
}

export function metrics(id: string, o: Partial<ProcessMetrics> = {}): ProcessMetrics {
  return {
    processId: id,
    sources: { declared: true, log: false, screen: false },
    nCasesLog: 0,
    nCasesScreen: 0,
    spanDaysLog: null,
    casesPerMonthLog: null,
    minutesPerCaseScreen: null,
    minutesPerCaseLog: null,
    minutesPerCaseDeclared: null,
    nPerformers: 0,
    applications: [],
    nVariants: 0,
    topVariantShare: null,
    variants: [],
    clipboardPerCase: null,
    appSwitchesPerCase: null,
    declaredVsObserved: [],
    undeclared: [],
    ...o
  }
}

export function assessment(id: string, o: Partial<Assessment> = {}): Assessment {
  return {
    processId: id,
    ruleBased: 4,
    stability: 4,
    majorChangePlanned: false,
    documentation: 3,
    structuredInputShare: 0.7,
    digitalInputShare: 0.9,
    judgmentRequired: 2,
    apiAccess: true,
    reworkRate: 0.1,
    reviewMinutesPerCase: 2,
    hourlyCost: null,
    declaredCasesPerMonth: null,
    declaredMinutesPerCase: null,
    peopleCount: 2,
    notes: '',
    ...o
  }
}

export function score(id: string, rec: Recommendation, o: Partial<ProcessScore> = {}): ProcessScore {
  return {
    processId: id,
    assessed: true,
    casesPerMonth: 120,
    casesSource: 'log',
    minutesPerCase: 12,
    minutesSource: 'screen',
    hoursYearAsIs: 288,
    potential: 0.8,
    potentialBreakdown: [
      { label: 'Información no estructurada', delta: -6, detail: '70% estructurada' },
      { label: 'Necesita criterio', delta: -14, detail: 'nivel 2 de 5' }
    ],
    ease: 72,
    easeBreakdown: [
      { label: 'Aplicaciones extra', delta: -16, detail: '2 aplicaciones además de la principal' },
      { label: 'Acceso por API', delta: 10, detail: 'hay API' }
    ],
    easeBand: 'facil',
    benefitHoursYear: 230.4,
    benefitMoneyYear: 1497600,
    fteEquivalent: 0.13,
    hourlyCost: 6500,
    recommendation: rec,
    confidence: 'alta',
    missing: ['Confirmar cuántos casos hay en temporada alta'],
    ...o
  }
}

export function candidate(id: string, o: Partial<Candidate> = {}): Candidate {
  return {
    processId: id,
    treatment: 'rule_workflow',
    automatableShare: 0.85,
    rationale: 'Reglas claras y datos digitales.',
    assumptions: 'El ERP mantiene su API actual.',
    evidenceIds: ['e1'],
    reviewState: 'pending',
    origin: 'ai',
    updatedAt: '2026-02-01T00:00:00Z',
    ...o
  }
}

export function detail(
  id: string,
  name: string,
  parts: {
    score?: ProcessScore
    metrics?: ProcessMetrics
    candidate?: Candidate | null
    assessment?: Partial<Assessment>
    evidence?: ProcessDetail['evidence']
    steps?: ProcessDetail['steps']
    description?: string
  } = {}
): ProcessDetail {
  const m = parts.metrics ?? metrics(id)
  return {
    process: { id, name, description: parts.description ?? `Descripción de ${name}`, owner: 'Marta Gómez', createdAt: '2026-01-02' },
    nSteps: (parts.steps ?? []).length,
    metrics: m,
    score: parts.score ?? score(id, 'priorizar'),
    candidate: parts.candidate === undefined ? candidate(id) : parts.candidate,
    steps: parts.steps ?? [
      { id: id + 's1', processId: id, order: 1, activity: 'Recibir el pedido', role: 'Administración', application: 'Correo', declaredMinutes: 3, rule: 'Si falta el CUIT, se pide al cliente', evidenceId: 'e1' },
      { id: id + 's2', processId: id, order: 2, activity: 'Cargar en el ERP', role: 'Administración', application: 'ERP', declaredMinutes: 6, rule: '', evidenceId: null }
    ],
    assessment: assessment(id, parts.assessment),
    evidence: parts.evidence ?? [
      { id: 'e1', sourceId: 's1', sourceName: 'Entrevista con Marta', sourceType: 'interview', ref: 'min 12:30', quote: 'Cada pedido lo cargo a mano, son unos "10 minutos"', confidence: 0.8 }
    ]
  }
}

export const NASTY = '<script>alert(1)</script>'

export function makeDetails(): ProcessDetail[] {
  const d1 = detail('a', 'Alta de cliente', {
    metrics: metrics('a', {
      sources: { declared: true, log: true, screen: true },
      nCasesLog: 300,
      nCasesScreen: 12,
      applications: ['Correo', 'ERP', 'Excel'],
      nVariants: 5,
      topVariantShare: 0.45,
      variants: [
        { variant: 'Recibir → Cargar → Avisar', count: 135, origin: 'system_log' },
        { variant: 'Recibir → Corregir → Cargar', count: 90, origin: 'system_log' },
        { variant: 'Cargar', count: 40, origin: 'screen' },
        { variant: 'Otra', count: 5, origin: 'screen' }
      ],
      clipboardPerCase: 5.2,
      appSwitchesPerCase: 14,
      declaredVsObserved: [
        { activity: 'Cargar en el ERP', declaredMinutes: 6, observedMinutes: 11, observedCount: 12 },
        { activity: 'Recibir el pedido', declaredMinutes: 3, observedMinutes: 3.2, observedCount: 12 },
        { activity: 'Sin dato', declaredMinutes: null, observedMinutes: null, observedCount: 0 }
      ],
      undeclared: [{ activity: 'Verificar CUIT en la web de AFIP', nCases: 9 }]
    })
  })
  const d2 = detail('b', 'Conciliación bancaria', {
    score: score('b', 'revisar', { ease: 50, easeBand: 'media', potential: 0.7, benefitHoursYear: 100, benefitMoneyYear: 650000, confidence: 'media', casesSource: 'declared', minutesSource: 'declared' })
  })
  const d3 = detail('c', NASTY, {
    score: score('c', 'diferir', { ease: 20, easeBand: 'dificil', potential: 0.3, benefitHoursYear: 20, benefitMoneyYear: 130000, confidence: 'baja' }),
    candidate: candidate('c', { treatment: 'keep_human', origin: 'manual', reviewState: 'validated', rationale: 'Dice <b>"mucho"</b> & más', evidenceIds: ['e9'] }),
    evidence: [{ id: 'e9', sourceId: 's9', sourceName: '<img src=x onerror=1>', sourceType: 'document', ref: '', quote: '<b>hola</b> & "chau"', confidence: 0.5 }]
  })
  const d4 = detail('d', 'Facturación', {
    score: score('d', 'sin_datos', {
      casesPerMonth: null, casesSource: 'none', minutesPerCase: null, minutesSource: 'none',
      hoursYearAsIs: null, potential: 0, potentialBreakdown: [], ease: 0, easeBreakdown: [], easeBand: 'dificil',
      benefitHoursYear: null, benefitMoneyYear: null, fteEquivalent: null, confidence: 'baja', missing: []
    }),
    candidate: null,
    steps: [],
    evidence: []
  })
  const d5 = detail('e', 'Pedidos a proveedores; "urgentes"\ny otros', {
    score: score('e', 'en_espera', { ease: 80, potential: 0.9, benefitHoursYear: 60, benefitMoneyYear: 390000 })
  })
  return [d1, d2, d3, d4, d5]
}

export function makeOverview(details: ProcessDetail[]): Overview {
  const sorted = [...details].sort((a, b) => (b.score.benefitMoneyYear ?? -1) - (a.score.benefitMoneyYear ?? -1))
  const byRec: Overview['byRecommendation'] = { priorizar: 0, revisar: 0, diferir: 0, en_espera: 0, sin_datos: 0 }
  details.forEach((d) => byRec[d.score.recommendation]++)
  return {
    project,
    nProcesses: details.length,
    nSources: { interview: 1, document: 0, system_log: 1, screen_capture: 1, activitywatch: 0 },
    totalHoursYearAsIs: details.reduce((a, d) => a + (d.score.hoursYearAsIs ?? 0), 0),
    // Como el motor: lo recuperable solo suma los procesos que cuentan para el ahorro.
    totalBenefitHoursYear: details.filter(countsTowardSavings).reduce((a, d) => a + (d.score.benefitHoursYear ?? 0), 0),
    totalBenefitMoneyYear: details.filter(countsTowardSavings).reduce((a, d) => a + (d.score.benefitMoneyYear ?? 0), 0),
    byRecommendation: byRec,
    top: sorted,
    appUsage: []
  }
}
