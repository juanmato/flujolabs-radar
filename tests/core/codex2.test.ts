import { describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCore } from '../../src/core'

function setup() {
  const core = createCore(mkdtempSync(join(tmpdir(), 'radar-codex2-')))
  const p = core.projects.create({ name: 'P', client: 'C', currency: 'ARS', hourlyCostDefault: 1000 })
  const src = core.sources.addText(p.id, { kind: 'interview', name: 'Entrevista', text: 'Cargamos los pedidos en el sistema. Lleva unos diez minutos cada uno. Hacemos unos 200 por mes.' })
  return { core, p, src }
}

describe('extracción: datos extraídos no son una evaluación confirmada', () => {
  it('un proceso creado por extracción queda "sin evaluar" aunque traiga volumen', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [{ name: 'Carga de pedidos', description: '', owner: '', matchProcessId: null, steps: [{ activity: 'Cargar pedido', role: '', application: 'Sistema', declaredMinutes: 10, rule: '', quote: 'Lleva unos diez minutos cada uno.' }], casesPerMonth: 200, minutesPerCase: 10, peopleCount: null, ruleBased: null, judgmentRequired: null, stability: null, painPoints: '', quotes: [] }] })
    const [s] = core.processes.list(p.id)
    expect(s.score.assessed).toBe(false)
    expect(s.score.assessmentState).toBe('extracted')
    expect(s.score.recommendation).not.toBe('priorizar')
    expect(s.metrics.sources.declared).toBe(true)
    expect(s.score.casesPerMonth).toBe(200)
    // Cuando una persona guarda la evaluación, pasa a evaluada.
    core.processes.saveAssessment(p.id, core.processes.get(p.id, s.process.id).assessment)
    expect(core.processes.list(p.id)[0].score.assessed).toBe(true)
    expect(core.processes.list(p.id)[0].score.assessmentState).toBe('confirmed')
    // Una extracción posterior no le quita la confirmación.
    core.extraction.apply(p.id, { sourceId: src.id, processes: [{ name: 'Carga de pedidos', description: '', owner: '', matchProcessId: s.process.id, steps: [], casesPerMonth: null, minutesPerCase: null, peopleCount: 3, ruleBased: null, judgmentRequired: null, stability: null, painPoints: 'Se repite la carga.', quotes: [] }] })
    expect(core.processes.list(p.id)[0].score.assessed).toBe(true)
  })
})

describe('extracción: citas verificadas contra el texto', () => {
  it('una cita que está en el texto se guarda como verificada; una inventada se marca y no respalda', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [{ name: 'Carga', description: '', owner: '', matchProcessId: null, casesPerMonth: null, minutesPerCase: null, peopleCount: null, ruleBased: null, judgmentRequired: null, stability: null, painPoints: '', quotes: ['Hacemos  unos 200 por mes', 'Nunca hubo un error en diez años.'], steps: [{ activity: 'Cargar', role: '', application: '', declaredMinutes: null, rule: '', quote: 'cargamos los pedidos en el sistema.' }] }] })
    const d = core.processes.get(p.id, core.processes.list(p.id)[0].process.id)
    const real = d.evidence.filter((e) => e.confidence >= 0.5)
    const fake = d.evidence.find((e) => /Nunca hubo/.test(e.quote))
    expect(real.some((e) => /200 por mes/.test(e.quote))).toBe(true)
    expect(real.some((e) => /Cargamos los pedidos/i.test(e.quote))).toBe(true)
    expect(fake).toBeTruthy()
    expect(fake!.confidence).toBeLessThan(0.5)
    expect(fake!.ref).toMatch(/no verificada/)
  })
})

describe('estado de evaluación sin fila', () => {
  it('un proceso creado a mano sin evaluación queda en estado none y el informe dice Sin evaluar', async () => {
    const { core, p } = setup()
    const pr = core.processes.create(p.id, { name: 'Manual' })
    const d = core.processes.get(p.id, pr.id)
    expect(d.score.assessmentState).toBe('none')
    const { renderSpecMarkdown } = await import('../../src/core/report')
    expect(renderSpecMarkdown(core.projects.list()[0], d)).toMatch(/sin evaluar/i)
  })
  it('un proceso extraído sin confirmar dice "sin confirmar" en la especificación', async () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [{ name: 'Carga', description: '', owner: '', matchProcessId: null, steps: [], casesPerMonth: 200, minutesPerCase: 10, peopleCount: null, ruleBased: 5, judgmentRequired: 1, stability: 5, painPoints: '', quotes: [] }] })
    const d = core.processes.get(p.id, core.processes.list(p.id)[0].process.id)
    const { renderSpecMarkdown } = await import('../../src/core/report')
    const md = renderSpecMarkdown(core.projects.list()[0], d)
    expect(md).toMatch(/sin confirmar/i)
    expect(md).not.toMatch(/potencial y facilidad supuestos/)
  })
})
