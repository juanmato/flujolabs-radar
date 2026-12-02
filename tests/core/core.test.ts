import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Core } from '../../src/core'
import type { LogMapping } from '@shared/types'
import { capture, expectFinite, guided, makePdf, makeXlsx, tempCore, writeFile } from './helpers'

let core: Core
let dir: string
let cleanup: () => void
let pid: string

beforeEach(() => {
  ;({ core, dir, cleanup } = tempCore())
  pid = core.projects.create({ name: 'Cliente X', client: 'X S.A.', currency: 'ARS', hourlyCostDefault: 5000 }).id
})
afterEach(() => cleanup())

const count = (sql: string, ...p: string[]): number => Number((core.db(pid).prepare(sql).get(...p) as { n: number }).n)

const CSV_SEMI =
  '﻿Pedido;Estado;Fecha;Usuario;Sistema;Minutos\n' +
  'CLI-1001;Alta;03/04/2026 09:00;ana;Tango;5\n' +
  'CLI-1001;Validación;03/04/2026 09:30;ana;Tango;3\n' +
  'CLI-1002;Alta;13/04/2026 10:00;beto;Tango;4,5\n' +
  'CLI-1002;Validación;14/04/2026 08:00;beto;Tango;\n' +
  'CLI-1003;Alta;20/04/2026 11:00;ana;Tango;6\n' +
  ';Alta;20/04/2026 11:00;ana;Tango;6\n' +
  'CLI-1004;Alta;fecha mala;ana;Tango;1\n'

/** Igual que CSV_SEMI pero todos los eventos tienen duración (3 casos completos). */
const CSV_FULL =
  'Pedido;Estado;Fecha;Usuario;Sistema;Minutos\n' +
  'CLI-1001;Alta;03/04/2026 09:00;ana;Tango;5\n' +
  'CLI-1001;Validación;03/04/2026 09:30;ana;Tango;3\n' +
  'CLI-1002;Alta;13/04/2026 10:00;beto;Tango;4,5\n' +
  'CLI-1002;Validación;14/04/2026 08:00;beto;Tango;2\n' +
  'CLI-1003;Alta;20/04/2026 11:00;ana;Tango;6\n'

async function importCsv(processName = 'Alta de cliente', processId?: string, csv = CSV_SEMI) {
  const file = writeFile(dir, 'log.csv', csv)
  const prev = await core.sources.previewTable(file)
  return {
    prev,
    res: core.sources.importLog(pid, {
      token: prev.token,
      mapping: prev.guess as never,
      ...(processId ? { processId } : { newProcessName: processName })
    })
  }
}

describe('proyectos', () => {
  it('CRUD con defaults, archivo por proyecto', () => {
    const list = core.projects.list()
    expect(list).toHaveLength(1)
    const p = list[0]
    expect(p).toMatchObject({ name: 'Cliente X', workdaysPerYear: 220, hoursPerDay: 8, aiOptIn: false })
    expect(p.weights.unstructuredInput).toBe(0.3)
    expect(existsSync(join(dir, 'projects', `${pid}.sqlite`))).toBe(true)
    const up = core.projects.update(pid, { name: 'Cliente Y', weights: { ...p.weights, easeThreshold: 50 } })
    expect(up.name).toBe('Cliente Y')
    expect(up.weights.easeThreshold).toBe(50)
    expect(core.projects.list()[0].name).toBe('Cliente Y')
    expect(() => core.projects.update(pid, { name: '  ' })).toThrow(/nombre/)
    core.projects.remove(pid)
    expect(core.projects.list()).toHaveLength(0)
    expect(existsSync(join(dir, 'projects', `${pid}.sqlite`))).toBe(false)
    expect(() => core.processes.list(pid)).toThrow(/No se encontró el proyecto/)
  })

  it('export / import de un proyecto completo', async () => {
    await importCsv()
    const dest = join(dir, 'copia.sqlite')
    core.projects.exportTo(pid, dest)
    const imported = core.projects.importFrom(dest)
    expect(imported.id).not.toBe(pid) // ya existía uno igual → id nuevo
    expect(imported.name).toBe('Cliente X')
    expect(core.projects.list()).toHaveLength(2)
    const a = core.processes.list(pid)
    const b = core.processes.list(imported.id)
    expect(b).toHaveLength(a.length)
    expect(b[0].metrics.nCasesLog).toBe(3)
    const bad = writeFile(dir, 'otro.sqlite', 'esto no es una base')
    expect(() => core.projects.importFrom(bad)).toThrow(/no es un proyecto de Radar/)
    expect(core.projects.list()).toHaveLength(2)
  })
})

describe('procesos', () => {
  it('CRUD, pasos, evaluación por defecto y recomendación manual', () => {
    const p = core.processes.create(pid, { name: 'Facturación', owner: 'Admin' })
    expect(core.processes.list(pid)).toHaveLength(1)
    const d0 = core.processes.get(pid, p.id)
    expect(d0.assessment).toMatchObject({ processId: p.id, ruleBased: 3, digitalInputShare: 0.8, hourlyCost: null })
    expect(d0.metrics.sources).toEqual({ declared: false, log: false, screen: false })
    expect(d0.score.recommendation).toBe('sin_datos')
    expectFinite(d0)

    core.processes.update(pid, p.id, { description: 'Mensual' })
    const steps = core.processes.saveSteps(pid, p.id, [
      { activity: 'Generar', role: 'Adm', application: 'Tango', declaredMinutes: 3, rule: '', evidenceId: null },
      { activity: '  ', role: '', application: '', declaredMinutes: null, rule: '', evidenceId: null },
      { activity: 'Enviar', role: 'Adm', application: 'Gmail', declaredMinutes: 2, rule: '', evidenceId: null }
    ])
    expect(steps.map((s) => [s.order, s.activity])).toEqual([[1, 'Generar'], [2, 'Enviar']])
    const resaved = core.processes.saveSteps(pid, p.id, [steps[1], steps[0]])
    expect(resaved.map((s) => s.id)).toEqual([steps[1].id, steps[0].id])

    const a = core.processes.saveAssessment(pid, { ...d0.assessment, ruleBased: 9, structuredInputShare: 1.7, declaredCasesPerMonth: 100 })
    expect(a.ruleBased).toBe(5) // se acota
    expect(a.structuredInputShare).toBe(1)
    const d1 = core.processes.get(pid, p.id)
    expect(d1.metrics.minutesPerCaseDeclared).toBe(5)
    expect(d1.score.hoursYearAsIs).toBeCloseTo((100 * 12 * 5) / 60, 6)

    const c = core.processes.saveCandidate(pid, { processId: p.id, treatment: 'rule_workflow', automatableShare: 0.8, rationale: 'r', assumptions: 'a', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    expect(c.updatedAt).toBeTruthy()
    expect(core.processes.get(pid, p.id).candidate?.treatment).toBe('rule_workflow')
    core.processes.removeCandidate(pid, p.id)
    expect(core.processes.get(pid, p.id).candidate).toBeNull()

    core.processes.remove(pid, p.id)
    expect(core.processes.list(pid)).toHaveLength(0)
    expect(() => core.processes.get(pid, p.id)).toThrow(/No se encontró el proceso/)
  })
})

describe('importLog', () => {
  it('CSV con ; y fechas dd/mm, BOM, mapeo sugerido', async () => {
    const { prev, res } = await importCsv()
    expect(prev.headers).toEqual(['Pedido', 'Estado', 'Fecha', 'Usuario', 'Sistema', 'Minutos'])
    expect(prev.rowCount).toBe(7)
    expect(prev.guess).toEqual({ caseId: 'Pedido', activity: 'Estado', timestamp: 'Fecha', performer: 'Usuario', application: 'Sistema', durationMinutes: 'Minutos' })
    expect(res.events).toBe(5)
    expect(res.cases).toBe(3)
    expect(res.skippedRows).toBe(2)
    expect(res.warnings[0]).toMatch(/Se omitieron 2 fila/)
    const times = core.db(pid).prepare('SELECT ocel_time AS t FROM event ORDER BY ocel_time').all() as { t: string }[]
    expect(times[0].t).toBe('2026-04-03T09:00:00.000Z')
    expect(count("SELECT COUNT(*) AS n FROM evidence WHERE ref = 'fila 2'")).toBe(1)

    const m = core.processes.get(pid, res.processIds[0]).metrics
    expect(m.nCasesLog).toBe(3)
    // C4: un solo archivo de 17 días se estira a 30
    expect(m.spanDaysLog).toBeCloseTo(30, 6)
    expect(m.casesPerMonthLog).toBeCloseTo((3 / 30) * 30.44, 6)
    // C5: CLI-1002 tiene un evento sin duración; quedan 2 casos completos (< 3) → sin dato
    expect(m.minutesPerCaseLog).toBeNull()
    expect(m.nPerformers).toBe(2)
    expect(m.applications).toEqual(['Tango'])
    expect(m.nVariants).toBe(2)
    expect(m.topVariantShare).toBeCloseTo(2 / 3, 6)
  })

  it('errores en español', async () => {
    const file = writeFile(dir, 'log.csv', CSV_SEMI)
    const prev = await core.sources.previewTable(file)
    expect(() => core.sources.importLog(pid, { token: 'x', mapping: prev.guess as never, newProcessName: 'P' })).toThrow(/vista previa/)
    expect(() => core.sources.importLog(pid, { token: prev.token, mapping: { ...(prev.guess as LogMapping), caseId: 'Nope' }, newProcessName: 'P' })).toThrow(/no está en el archivo/)
    expect(() => core.sources.importLog(pid, { token: prev.token, mapping: prev.guess as never })).toThrow(/Elegí un proceso/)
    await expect(core.sources.previewTable(writeFile(dir, 'a.xls', 'x'))).rejects.toThrow(/xlsx/)
  })

  it('CSV con coma y tabulador, y planilla .xlsx con fechas de Excel', async () => {
    const comma = await core.sources.previewTable(writeFile(dir, 'c.csv', 'case,activity,timestamp\nA1,x,2026-01-01 10:00\nA1,"y, z",2026-01-01 11:00\n'))
    expect(comma.headers).toEqual(['case', 'activity', 'timestamp'])
    expect(comma.rows[1][1]).toBe('y, z')
    const tab = await core.sources.previewTable(writeFile(dir, 't.csv', 'ticket\tacción\thora\nT1\tabrir\t01/02/2026\n'))
    expect(tab.guess).toMatchObject({ caseId: 'ticket', activity: 'acción', timestamp: 'hora' })

    const xlsx = join(dir, 'log.xlsx')
    writeFileSync(
      xlsx,
      makeXlsx([
        ['Nro de pedido', 'Actividad', 'Fecha y hora', 'Responsable'],
        ['PED-1', 'Cargado', { date: 46115.5 }, 'ana'],
        ['PED-1', 'Confirmado', { date: 46115.75 }, 'ana'],
        ['PED-2', 'Cargado', { date: 46116.25 }, 'beto']
      ])
    )
    const prev = await core.sources.previewTable(xlsx)
    expect(prev.rowCount).toBe(3)
    expect(prev.guess).toMatchObject({ caseId: 'Nro de pedido', activity: 'Actividad', timestamp: 'Fecha y hora', performer: 'Responsable' })
    const res = core.sources.importLog(pid, { token: prev.token, mapping: prev.guess as never, newProcessName: 'Pedidos' })
    expect(res.events).toBe(3)
    const t = core.db(pid).prepare('SELECT MIN(ocel_time) AS t FROM event').get() as { t: string }
    expect(t.t).toBe('2026-04-03T12:00:00.000Z')
  })
})

describe('capturas', () => {
  it('con pasos: eventos de negocio + ui + derivación; une el caso con el log por alias', async () => {
    const { res } = await importCsv()
    const procId = res.processIds[0]
    const file = writeFile(
      dir,
      'ana.radarcap',
      capture('Ana', [
        guided('r1', '2026-04-21T13:00:00.000Z', {
          processId: procId,
          processName: 'Alta de cliente',
          caseId: 'cli 1001',
          steps: [
            { name: 'Alta', min: 5, app: 'Tango' },
            { name: 'Consultar planilla', min: 10, app: 'Excel' }
          ]
        })
      ])
    )
    const r = core.sources.importCaptures(pid, [file])
    expect(r.recordings).toBe(1)
    expect(r.events).toBe(4)
    expect(r.createdProcesses).toEqual([])
    expect(count("SELECT COUNT(*) AS n FROM object WHERE ocel_type = 'case' AND process_id = ?", procId)).toBe(3) // no 4
    expect(count('SELECT COUNT(*) AS n FROM event_derivation')).toBe(2)
    expect(count("SELECT COUNT(DISTINCT origin) AS n FROM v_case_activity WHERE case_id = (SELECT ocel_id FROM object_alias WHERE alias_norm = 'cli1001')")).toBe(2)

    const d = core.processes.get(pid, procId)
    expect(d.metrics.sources).toEqual({ declared: false, log: true, screen: true })
    expect(d.metrics.nCasesScreen).toBe(1)
    expect(d.metrics.minutesPerCaseScreen).toBeCloseTo(15, 6)
    expect(d.metrics.appSwitchesPerCase).toBe(1)
    expect(d.metrics.clipboardPerCase).toBe(2)
    expect(d.metrics.applications.sort()).toEqual(['Excel', 'Tango'])
    expect(d.score.minutesSource).toBe('screen')
    expect(d.metrics.variants.some((v) => v.origin === 'screen')).toBe(true)
    expectFinite(d)

    // reimportar no duplica
    const again = core.sources.importCaptures(pid, [file])
    expect(again.recordings).toBe(0)
    expect(again.events).toBe(0)
    expect(again.warnings.join(' ')).toMatch(/ya estaba importada/)
    expect(count("SELECT COUNT(*) AS n FROM event WHERE origin = 'screen'")).toBe(4)
    expect(core.sources.list(pid).filter((s) => s.kind === 'screen_capture')).toHaveLength(1)
  })

  it('sin pasos → "Ejecución completa"; proceso por nombre o creado; pasiva sin proceso', () => {
    const existing = core.processes.create(pid, { name: 'Carga de Pedidos' })
    const file = writeFile(
      dir,
      'b.radarcap',
      capture('Beto', [
        guided('g1', '2026-05-01T12:00:00.000Z', { processName: 'carga de pedidos', caseId: null, segmentsOnly: [{ app: 'Tango', min: 6 }, { app: 'WhatsApp', min: 2 }, { app: 'Tango', min: 4 }] }),
        guided('g2', '2026-05-01T14:00:00.000Z', { processId: 'proc_inexistente', processName: 'Cobranzas', caseId: 'C-9', steps: [{ name: 'Llamar', min: 3, app: 'Teléfono' }] }),
        { ...guided('p1', '2026-05-02T12:00:00.000Z', { segmentsOnly: [{ app: 'Gmail', min: 30 }] }), kind: 'passive' }
      ])
    )
    const r = core.sources.importCaptures(pid, [file])
    expect(r.recordings).toBe(3)
    expect(r.createdProcesses).toEqual(['Cobranzas'])
    expect(r.processIds).toContain(existing.id)
    const ev = core.db(pid).prepare("SELECT ocel_type AS t, duration_s AS d FROM event WHERE process_id = ? AND level = 'business'").all(existing.id) as { t: string; d: number }[]
    expect(ev).toEqual([{ t: 'Ejecución completa', d: 12 * 60 }])
    expect(count("SELECT COUNT(*) AS n FROM event e JOIN event_derivation d ON d.child_event_id = e.ocel_id WHERE e.process_id = ?", existing.id)).toBe(3)
    expect(count("SELECT COUNT(*) AS n FROM event WHERE level = 'ui' AND process_id IS NULL")).toBe(1)
    const m = core.processes.get(pid, existing.id).metrics
    expect(m.minutesPerCaseScreen).toBeCloseTo(12, 6)
    expect(m.appSwitchesPerCase).toBe(2)
    expect(core.analysis.overview(pid).appUsage.find((a) => a.application === 'Gmail')?.activeHours).toBeCloseTo(0.5, 6)
  })

  it('archivo inválido', () => {
    expect(() => core.sources.importCaptures(pid, [writeFile(dir, 'x.radarcap', { format: 'otro' })])).toThrow(/no es una captura/)
  })
})

describe('proyectos de una sola fuente', () => {
  it('SOLO entrevista', () => {
    const src = core.sources.addText(pid, { kind: 'interview', name: 'Entrevista', text: 'Hacemos la conciliación todas las semanas. Tardo una hora.' })
    expect(src.hasText).toBe(true)
    expect(core.sources.getText(pid, src.id)).toMatch(/conciliación/)
    const r = core.extraction.apply(pid, {
      sourceId: src.id,
      processes: [
        {
          name: 'Conciliación',
          description: '',
          owner: 'Tesorería',
          matchProcessId: null,
          steps: [
            { activity: 'Descargar extracto', role: '', application: 'Home banking', declaredMinutes: 10, rule: '', quote: 'Hacemos la conciliación todas las semanas.' },
            { activity: 'Cruzar', role: '', application: 'Excel', declaredMinutes: 50, rule: '', quote: '' }
          ],
          casesPerMonth: 4,
          minutesPerCase: null,
          peopleCount: 1,
          ruleBased: 4,
          judgmentRequired: 3,
          stability: null,
          painPoints: 'Depende de una persona',
          quotes: ['Tardo una hora.']
        }
      ]
    })
    expect(r).toEqual({ created: 1, updated: 0 })
    const d = core.processes.get(pid, core.processes.list(pid)[0].process.id)
    expect(d.metrics.sources).toEqual({ declared: true, log: false, screen: false })
    expect(d.metrics.minutesPerCaseDeclared).toBe(60)
    expect(d.score.casesSource).toBe('declared')
    expect(d.score.minutesSource).toBe('declared')
    expect(d.score.hoursYearAsIs).toBeCloseTo(48, 6)
    expect(d.score.confidence).toBe('baja')
    expect(d.score.missing.some((x) => /registro del sistema/.test(x))).toBe(true)
    expect(d.score.missing.some((x) => /grabaciones/.test(x))).toBe(true)
    expect(d.score.missing.some((x) => /No hay frecuencia/.test(x))).toBe(false)
    expect(d.assessment.notes).toBe('Depende de una persona')
    expect(d.evidence.map((e) => e.quote)).toEqual(['Hacemos la conciliación todas las semanas.', 'Tardo una hora.'])
    expect(d.steps[0].evidenceId).toBe(d.evidence[0].id)
    expect(d.metrics.undeclared).toEqual([])
    expectFinite(d)

    // actualizar por matchProcessId: completa sin pisar pasos si no vienen
    const r2 = core.extraction.apply(pid, {
      sourceId: src.id,
      processes: [{ name: 'x', description: '', owner: '', matchProcessId: d.process.id, steps: [], casesPerMonth: null, minutesPerCase: 70, peopleCount: null, ruleBased: null, judgmentRequired: null, stability: 2, painPoints: '', quotes: [] }]
    })
    expect(r2).toEqual({ created: 0, updated: 1 })
    const d2 = core.processes.get(pid, d.process.id)
    expect(d2.steps).toHaveLength(2)
    expect(d2.assessment.declaredMinutesPerCase).toBe(70)
    expect(d2.assessment.declaredCasesPerMonth).toBe(4)
    // la evaluación vino de una extracción y nadie la confirmó: la escala que trae se actualiza, las nulas no tocan nada
    expect(d2.assessment.stability).toBe(2)
    expect(d2.assessment.ruleBased).toBe(4)
    expect(d2.evidence).toHaveLength(2)

    // reaplicar con un paso nuevo: se agrega al final, sin borrar los que había ni duplicar citas generales
    const again = {
      sourceId: src.id,
      processes: [{ name: 'x', description: '', owner: '', matchProcessId: d.process.id, steps: [{ activity: 'Único', role: '', application: '', declaredMinutes: 5, rule: '', quote: 'Tardo una hora.' }], casesPerMonth: null, minutesPerCase: null, peopleCount: null, ruleBased: null, judgmentRequired: null, stability: null, painPoints: 'Depende de una persona', quotes: ['Tardo una hora.'] }]
    }
    core.extraction.apply(pid, again)
    core.extraction.apply(pid, again)
    const d3 = core.processes.get(pid, d.process.id)
    expect(d3.steps.map((s) => s.activity)).toEqual(['Descargar extracto', 'Cruzar', 'Único'])
    expect(d3.steps[0].declaredMinutes).toBe(10)
    expect(d3.evidence.map((e) => e.ref.replace(d.process.id, 'P'))).toEqual(['process:P#paso 1', 'process:P#paso 3', 'process:P'])
    expect(d3.assessment.notes).toBe('Depende de una persona')
    expect(count("SELECT COUNT(*) AS n FROM evidence WHERE ref LIKE 'process:%'")).toBe(3)
  })

  it('SOLO log', async () => {
    const { res } = await importCsv('Alta de cliente', undefined, CSV_FULL)
    const d = core.processes.get(pid, res.processIds[0])
    expect(d.metrics.sources).toEqual({ declared: false, log: true, screen: false })
    expect(d.score.casesSource).toBe('log')
    expect(d.score.minutesSource).toBe('log')
    expect(d.score.hoursYearAsIs).not.toBeNull()
    expect(d.score.confidence).toBe('baja')
    expect(d.score.missing.some((x) => /información declarada/.test(x))).toBe(true)
    expect(d.metrics.undeclared).toEqual([]) // sin pasos declarados no se calcula
    expect(d.evidence).toHaveLength(1)
    expect(d.evidence[0].sourceType).toBe('system_log')
    expectFinite(d)
  })

  it('SOLO captura', () => {
    const file = writeFile(dir, 'c.radarcap', capture('Ana', [guided('r1', '2026-04-21T13:00:00.000Z', { processName: 'Cobranzas', caseId: 'X1', steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] })]))
    const r = core.sources.importCaptures(pid, [file])
    const d = core.processes.get(pid, r.processIds[0])
    expect(d.metrics.sources).toEqual({ declared: false, log: false, screen: true })
    expect(d.score.casesPerMonth).toBeNull()
    expect(d.score.casesSource).toBe('none')
    expect(d.score.minutesSource).toBe('screen')
    expect(d.score.minutesPerCase).toBeCloseTo(4, 6)
    expect(d.score.recommendation).toBe('sin_datos')
    expect(d.score.assessed).toBe(false)
    expect(d.score.missing[0]).toMatch(/^Falta la evaluación del proceso/)
    expect(d.score.missing[1]).toMatch(/No hay frecuencia/)
    expect(d.score.benefitHoursYear).toBeNull()
    expectFinite(d)
  })
})

describe('reglas, fuentes, OCEL, brief, ActivityWatch, documentos', () => {
  it('suggestByRules respeta validados y aplica el orden de reglas', async () => {
    const { res } = await importCsv('Alta de cliente', undefined, CSV_FULL)
    const logProc = res.processIds[0]
    const capFile = writeFile(dir, 'c.radarcap', capture('Ana', [guided('r1', '2026-04-21T13:00:00.000Z', { processName: 'Cobranzas', caseId: 'X1', steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] })]))
    const capProc = core.sources.importCaptures(pid, [capFile]).processIds[0]
    const big = core.processes.create(pid, { name: 'Grande' })
    const a = core.processes.get(pid, big.id).assessment
    core.processes.saveAssessment(pid, { ...a, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, structuredInputShare: 0.9, judgmentRequired: 1, ruleBased: 5 })
    const waiting = core.processes.create(pid, { name: 'Con cambio' })
    core.processes.saveAssessment(pid, { ...a, processId: waiting.id, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, majorChangePlanned: true })

    const cands = core.analysis.suggestByRules(pid)
    const by = Object.fromEntries(cands.map((c) => [c.processId, c]))
    expect(cands).toHaveLength(4)
    expect(by[capProc].treatment).toBe('need_more_info')
    expect(by[logProc].treatment).toBe('keep_human') // 5 casos/mes → poco ahorro
    expect(by[logProc].rationale).toMatch(/horas al año/)
    expect(by[big.id].treatment).toBe('rule_workflow')
    expect(by[waiting.id].treatment).toBe('keep_human')
    expect(by[waiting.id].rationale).toMatch(/cambio grande/)
    expect(by[logProc].evidenceIds.length).toBeGreaterThan(0)
    expect(cands.every((c) => c.origin === 'rules' && c.reviewState === 'pending')).toBe(true)

    expect(core.analysis.suggestByRules(pid)).toHaveLength(0) // ya tienen
    core.processes.saveCandidate(pid, { ...by[big.id], reviewState: 'validated', treatment: 'agent_full' })
    const forced = core.analysis.suggestByRules(pid, true)
    expect(forced).toHaveLength(3)
    expect(core.processes.get(pid, big.id).candidate?.treatment).toBe('agent_full')
  })

  it('borrar una fuente elimina eventos, evidencia y objetos huérfanos', async () => {
    const { res } = await importCsv()
    expect(count('SELECT COUNT(*) AS n FROM object')).toBeGreaterThan(0)
    core.sources.remove(pid, res.sourceId)
    expect(count('SELECT COUNT(*) AS n FROM event')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM evidence')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM object')).toBe(0)
    expect(count('SELECT COUNT(*) AS n FROM object_alias')).toBe(0)
    expect(core.sources.list(pid)).toHaveLength(0)
    expect(core.processes.list(pid)).toHaveLength(1) // el proceso queda
    expect(() => core.sources.remove(pid, res.sourceId)).toThrow(/No se encontró la fuente/)
  })

  it('OCEL 2.0 y brief', async () => {
    const { res } = await importCsv()
    const ocel = core.ocel.export(pid) as {
      objectTypes: { name: string }[]
      eventTypes: { name: string }[]
      objects: { id: string; type: string }[]
      events: { id: string; type: string; time: string; attributes: { name: string; value: unknown }[]; relationships: { objectId: string; qualifier: string }[] }[]
    }
    expect(ocel.objectTypes.map((t) => t.name).sort()).toEqual(['application', 'case', 'person'])
    expect(ocel.eventTypes.map((t) => t.name).sort()).toEqual(['Alta', 'Validación'])
    expect(ocel.events).toHaveLength(5)
    expect(ocel.objects).toHaveLength(3 + 2 + 1)
    const ids = new Set(ocel.objects.map((o) => o.id))
    for (const e of ocel.events) {
      expect(e.relationships.find((r) => r.qualifier === 'case')).toBeTruthy()
      for (const r of e.relationships) expect(ids.has(r.objectId)).toBe(true)
    }
    expect(JSON.parse(JSON.stringify(ocel))).toEqual(ocel)

    const md = core.brief.process(pid, res.processIds[0])
    expect(md).toMatch(/^# Proceso: Alta de cliente/)
    expect(md).toMatch(/## Puntaje/)
    // C2: las filas de registro no se citan en la ficha (es la única evidencia de este proceso)
    expect(md).not.toMatch(/## Evidencias/)
    expect(md.length).toBeLessThanOrEqual(6000)
    const pj = core.brief.project(pid)
    expect(pj).toMatch(/Alta de cliente/)
    expect(pj).toMatch(/## Fuentes/)
  })

  it('ActivityWatch: descarta títulos y descuenta ausencias', () => {
    const file = writeFile(dir, 'aw.json', {
      buckets: {
        'aw-watcher-window_pc': {
          type: 'currentwindow',
          hostname: 'pc-ana',
          events: [
            { timestamp: '2026-05-01T12:00:00Z', duration: 600, data: { app: 'Excel', title: 'Sueldos confidencial.xlsx' } },
            { timestamp: '2026-05-01T12:10:00Z', duration: 300, data: { app: 'Chrome', title: 'Banco' } }
          ]
        },
        'aw-watcher-afk_pc': {
          type: 'afkstatus',
          hostname: 'pc-ana',
          events: [{ timestamp: '2026-05-01T12:05:00Z', duration: 120, data: { status: 'afk' } }]
        }
      }
    })
    const r = core.sources.importActivityWatch(pid, file)
    expect(r.events).toBe(2)
    const rows = core.db(pid).prepare("SELECT duration_s AS d FROM event ORDER BY ocel_time").all() as { d: number }[]
    expect(rows.map((x) => x.d)).toEqual([480, 300])
    const dump = JSON.stringify(core.ocel.export(pid))
    expect(dump).not.toMatch(/confidencial|Banco/)
    expect(core.analysis.overview(pid).appUsage.map((a) => a.application).sort()).toEqual(['Chrome', 'Excel'])
    // formato de un solo bucket
    const single = writeFile(dir, 'aw1.json', { id: 'aw-watcher-window_x', type: 'currentwindow', hostname: 'x', events: [{ timestamp: '2026-05-02T12:00:00Z', duration: 60, data: { app: 'Word' } }] })
    expect(core.sources.importActivityWatch(pid, single).events).toBe(1)
  })

  it('documentos y kit', async () => {
    const txt = await core.sources.readDocument(writeFile(dir, 'nota.md', '﻿# Hola\n\nTexto'))
    expect(txt).toEqual({ name: 'nota.md', text: '# Hola\n\nTexto' })
    await expect(core.sources.readDocument(writeFile(dir, 'vacio.txt', '   '))).rejects.toThrow(/vacío/)
    const docx = await core.sources.readDocument(join(process.cwd(), 'node_modules/mammoth/test/test-data/tables.docx'))
    expect(docx.text.length).toBeGreaterThan(0)
    await expect(core.sources.readDocument(writeFile(dir, 'roto.pdf', 'no es pdf'))).rejects.toThrow(/PDF/)
    writeFileSync(join(dir, 'ok.pdf'), makePdf('Hola conciliacion bancaria'))
    expect((await core.sources.readDocument(join(dir, 'ok.pdf'))).text).toMatch(/Hola conciliacion bancaria/)
    writeFileSync(join(dir, 'scan.pdf'), makePdf(null))
    await expect(core.sources.readDocument(join(dir, 'scan.pdf'))).rejects.toThrow(/escaneado/)

    await importCsv()
    const kit = core.sources.buildKit(pid)
    expect(kit).toMatchObject({ format: 'radarkit', version: 1, projectId: pid, projectName: 'Cliente X' })
    expect(kit.processes[0].name).toBe('Alta de cliente')
    // Tango solo aparece en el registro: el kit sugiere únicamente las aplicaciones declaradas en los pasos
    expect(kit.suggestedApps).toEqual([])
    const procId = kit.processes[0].id
    core.processes.saveSteps(pid, procId, [{ activity: 'Cargar', role: '', application: 'Tango', declaredMinutes: 3, rule: '', evidenceId: null }])
    expect(core.sources.buildKit(pid).suggestedApps).toEqual(['Tango'])
  })
})
