import { describe, expect, it } from 'vitest'
import type { Assessment, ProcessMetrics } from '@shared/types'
import { DEFAULT_WEIGHTS } from '@shared/types'
import { computeScore, DEFAULT_ASSESSMENT, parseDate, parseMinutes } from '../../src/core'

const baseMetrics = (over: Partial<ProcessMetrics> = {}): ProcessMetrics => ({
  processId: 'p1',
  sources: { declared: true, log: true, screen: true },
  nCasesLog: 50,
  nCasesScreen: 5,
  spanDaysLog: 15,
  casesPerMonthLog: 100,
  minutesPerCaseScreen: 10,
  minutesPerCaseLog: 30,
  minutesPerCaseDeclared: 5,
  nPerformers: 2,
  applications: ['Tango', 'Excel', 'Gmail'],
  nVariants: 3,
  topVariantShare: 0.6,
  variants: [],
  clipboardPerCase: 2,
  appSwitchesPerCase: 3,
  declaredVsObserved: [],
  undeclared: [],
  ...over
})

const baseAssessment = (over: Partial<Assessment> = {}): Assessment => ({
  ...DEFAULT_ASSESSMENT,
  processId: 'p1',
  ruleBased: 4,
  stability: 4,
  documentation: 3,
  structuredInputShare: 0.5,
  digitalInputShare: 0.8,
  judgmentRequired: 3,
  apiAccess: true,
  reworkRate: 0.1,
  reviewMinutesPerCase: 2,
  ...over
})

const project = { weights: DEFAULT_WEIGHTS, hourlyCostDefault: 1000, workdaysPerYear: 220, hoursPerDay: 8 }

describe('computeScore (valores calculados a mano)', () => {
  it('caso completo con las tres fuentes', () => {
    const s = computeScore(baseMetrics(), baseAssessment(), project)
    // minutos medidos en pantalla: el retrabajo no multiplica (C6); horas = 100 × 12 × (10 + 2) / 60 = 240
    expect(s.casesSource).toBe('log')
    expect(s.minutesSource).toBe('screen')
    expect(s.hoursYearAsIs).toBeCloseTo(240, 6)
    // V = ((1 − 0,6) + (5 − 4)/4) / 2 = 0,325
    // potencial = 1 − 0,3×0,5 − 0,2×0,2 − 0,2×0,325 − 0,2×2/4 = 0,645
    expect(s.potential).toBeCloseTo(0.645, 6)
    expect(s.potentialBreakdown.map((l) => l.delta)).toEqual([-15, -4, -6.5, -10])
    // facilidad = 100 − 8×2 − 10×1 − 5×2 + 10 = 74
    expect(s.ease).toBeCloseTo(74, 6)
    expect(s.easeBand).toBe('facil')
    expect(s.easeBreakdown.map((l) => l.delta)).toEqual([-16, -10, -10, 10])
    expect(s.benefitHoursYear).toBeCloseTo(154.8, 6)
    expect(s.benefitMoneyYear).toBeCloseTo(154800, 3)
    expect(s.fteEquivalent).toBeCloseTo(154.8 / 1760, 8)
    expect(s.hourlyCost).toBe(1000)
    expect(s.recommendation).toBe('priorizar')
    expect(s.confidence).toBe('alta')
    expect(s.assessed).toBe(true)
    expect(s.missing).toEqual([])
  })

  it('sin variante observada usa solo lo declarado; costo del proceso pisa al del proyecto', () => {
    const s = computeScore(baseMetrics({ topVariantShare: null }), baseAssessment({ hourlyCost: 2000, ruleBased: 2 }), project)
    // V = (5 − 2)/4 = 0,75 → potencial = 1 − 0,15 − 0,04 − 0,15 − 0,1 = 0,56
    expect(s.potential).toBeCloseTo(0.56, 6)
    expect(s.hourlyCost).toBe(2000)
    expect(s.recommendation).toBe('revisar') // facilidad 74 ok, potencial < 0,6
  })

  it('prioridad de fuentes: pantalla nunca da frecuencia; log → declarado', () => {
    const s = computeScore(
      baseMetrics({ casesPerMonthLog: null, minutesPerCaseScreen: null, sources: { declared: true, log: false, screen: true } }),
      baseAssessment({ declaredCasesPerMonth: 20 }),
      project
    )
    expect(s.casesSource).toBe('declared')
    expect(s.casesPerMonth).toBe(20)
    expect(s.minutesSource).toBe('log')
    expect(s.minutesPerCase).toBe(30)
    expect(s.confidence).toBe('media')
  })

  it('sin frecuencia → sin_datos y missing explica qué falta', () => {
    const s = computeScore(
      baseMetrics({ casesPerMonthLog: null, nCasesLog: 0, sources: { declared: false, log: false, screen: true } }),
      baseAssessment(),
      { ...project, hourlyCostDefault: 0 }
    )
    expect(s.hoursYearAsIs).toBeNull()
    expect(s.benefitHoursYear).toBeNull()
    expect(s.recommendation).toBe('sin_datos')
    expect(s.confidence).toBe('baja')
    expect(s.missing[0]).toMatch(/No hay frecuencia/)
    expect(s.missing.join(' ')).toMatch(/costo por hora/)
  })

  it('cambio grande previsto → en_espera; ninguna condición → diferir', () => {
    expect(computeScore(baseMetrics(), baseAssessment({ majorChangePlanned: true }), project).recommendation).toBe('en_espera')
    const s = computeScore(baseMetrics(), baseAssessment({ structuredInputShare: 0, judgmentRequired: 5, stability: 1, apiAccess: false }), project)
    expect(s.recommendation).toBe('diferir')
    expect(s.ease).toBeCloseTo(34, 6) // 100 − 16 − 40 − 10
    expect(s.easeBand).toBe('dificil')
  })
})

describe('parseDate', () => {
  it('formatos habituales', () => {
    expect(parseDate('03/04/2026 09:15')).toBe('2026-04-03T09:15:00.000Z')
    expect(parseDate('03/04/2026', 'mdy')).toBe('2026-03-04T00:00:00.000Z')
    expect(parseDate('13/04/2026', 'mdy')).toBe('2026-04-13T00:00:00.000Z') // no ambigua
    expect(parseDate('2026-04-03 09:15')).toBe('2026-04-03T09:15:00.000Z')
    expect(parseDate('2026-04-03T09:15:00-03:00')).toBe('2026-04-03T12:15:00.000Z')
    expect(parseDate('2026-04-03T09:15:00Z')).toBe('2026-04-03T09:15:00.000Z')
    expect(parseDate(new Date(Date.UTC(2026, 3, 3, 9, 15)))).toBe('2026-04-03T09:15:00.000Z')
    expect(parseDate(46115.5)).toBe('2026-04-03T12:00:00.000Z') // serie de Excel
    expect(parseDate(1775207700)).toBe('2026-04-03T09:15:00.000Z') // epoch s
    expect(parseDate(1775207700000)).toBe('2026-04-03T09:15:00.000Z') // epoch ms
    expect(parseDate('3/4/26 9:05:30')).toBe('2026-04-03T09:05:30.000Z')
    expect(parseDate('03/04/2026 02:30 PM')).toBe('2026-04-03T14:30:00.000Z')
  })
  it('rechaza basura', () => {
    expect(parseDate('')).toBeNull()
    expect(parseDate('mañana')).toBeNull()
    expect(parseDate('31/02/2026')).toBeNull()
    expect(parseDate(null)).toBeNull()
    expect(parseDate(42)).toBeNull()
  })
  it('minutos', () => {
    expect(parseMinutes('1,5')).toBe(1.5)
    expect(parseMinutes('00:12')).toBe(12)
    expect(parseMinutes(7)).toBe(7)
    expect(parseMinutes('abc')).toBeNull()
    expect(parseMinutes('')).toBeNull()
  })
})
