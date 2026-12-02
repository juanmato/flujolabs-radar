import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { ProcessDetail, ProjectMeta } from '@shared/types'
import type { Core } from '../../src/core'
import { DEMO_INTERVIEW } from '../../src/core'
import { expectFinite, tempCore } from './helpers'

let core: Core
let cleanup: () => void
let meta: ProjectMeta
let details: ProcessDetail[]
const byName = (n: string): ProcessDetail => details.find((d) => d.process.name === n)!

beforeAll(() => {
  ;({ core, cleanup } = tempCore())
  meta = core.projects.createDemo()
  details = core.analysis.details(meta.id)
})
afterAll(() => cleanup())

describe('proyecto demo', () => {
  it('5 procesos, fuentes de los tres tipos, sin NaN', () => {
    expect(meta.name).toBe('Demo — Distribuidora Litoral')
    expect(details.map((d) => d.process.name).sort()).toEqual(
      ['Alta de cliente', 'Carga de pedidos', 'Conciliación bancaria', 'Facturación mensual', 'Gestión de reclamos'].sort()
    )
    const ov = core.analysis.overview(meta.id)
    expect(ov.nSources).toMatchObject({ interview: 1, system_log: 4, screen_capture: 2 })
    expect(ov.totalBenefitHoursYear).toBeGreaterThan(0)
    expect(ov.appUsage.length).toBeGreaterThan(3)
    expectFinite(ov)
    expectFinite(details)
    expect(DEMO_INTERVIEW.split('\n').length).toBeGreaterThanOrEqual(38)
  })

  it('procesos de fuente única y de tres fuentes', () => {
    expect(byName('Conciliación bancaria').metrics.sources).toEqual({ declared: true, log: false, screen: false })
    expect(byName('Conciliación bancaria').score.recommendation).not.toBe('sin_datos')
    expect(byName('Gestión de reclamos').metrics.sources).toEqual({ declared: false, log: true, screen: false })
    expect(byName('Gestión de reclamos').score.minutesSource).toBe('log')
    expect(byName('Carga de pedidos').metrics.sources).toEqual({ declared: true, log: true, screen: true })
    expect(byName('Carga de pedidos').score.confidence).toBe('alta')
    expect(byName('Alta de cliente').metrics.sources).toEqual({ declared: true, log: true, screen: true })
  })

  it('hallazgo: un paso con tiempo declarado muy distinto al observado', () => {
    const dvo = byName('Carga de pedidos').metrics.declaredVsObserved.find((x) => x.activity === 'Cargar pedido en Tango')!
    expect(dvo.declaredMinutes).toBe(4)
    expect(dvo.observedMinutes!).toBeGreaterThan(2 * dvo.declaredMinutes!)
  })

  it('hallazgo: un paso observado que nadie declaró', () => {
    const und = byName('Carga de pedidos').metrics.undeclared
    expect(und.map((u) => u.activity)).toEqual(['Consultar stock en planilla'])
    expect(und[0].nCases).toBe(5)
  })

  it('los casos grabados se unen con el registro por alias', () => {
    const d = byName('Carga de pedidos')
    expect(d.metrics.nCasesScreen).toBe(6)
    const n = core
      .db(meta.id)
      .prepare("SELECT COUNT(*) AS n FROM (SELECT case_id FROM v_case_activity WHERE process_id = ? GROUP BY case_id HAVING COUNT(DISTINCT origin) = 2)")
      .get(d.process.id) as { n: number }
    expect(Number(n.n)).toBe(6)
    expect(byName('Alta de cliente').metrics.nCasesLog).toBe(70)
  })

  it('recomendaciones por reglas para todos los procesos, con evidencia', () => {
    for (const d of details) {
      expect(d.candidate?.origin).toBe('rules')
      expect(d.candidate?.evidenceIds.length).toBeGreaterThan(0)
      expect(d.candidate?.rationale.length).toBeGreaterThan(20)
    }
    expect(byName('Facturación mensual').candidate?.treatment).toBe('rule_workflow')
  })

  it('brief y OCEL del demo', () => {
    for (const d of details) {
      const md = core.brief.process(meta.id, d.process.id)
      expect(md.length).toBeLessThanOrEqual(6000)
      expect(md).toContain(d.process.name)
    }
    expect(core.brief.process(meta.id, byName('Carga de pedidos').process.id)).toMatch(/Consultar stock en planilla/)
    const ocel = core.ocel.export(meta.id) as { events: unknown[]; objects: unknown[] }
    expect(ocel.events.length).toBeGreaterThan(2000)
  })
})
