// Segunda tanda de defectos del motor (C1–C9). Cada bloque nombra el ítem.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Assessment, Candidate, ProcessMetrics, ProcessSummary } from '@shared/types'
import { DEFAULT_WEIGHTS } from '@shared/types'
import type { Core } from '../../src/core'
import { computeScore, countsTowardSavings, DEFAULT_ASSESSMENT, reworkNote, ruleCandidate } from '../../src/core'
import { openDb } from '../../src/core/db'
import { logCoveredDays } from '../../src/core/metrics'
import { invalidateReview } from '../../src/core/processes'
import { capture, guided, tempCore, writeFile } from './helpers'

let core: Core
let dir: string
let cleanup: () => void
let pid: string

beforeEach(() => {
  ;({ core, dir, cleanup } = tempCore())
  pid = core.projects.create({ name: 'Cliente X', client: 'X S.A.', currency: 'ARS', hourlyCostDefault: 5000 }).id
})
afterEach(() => cleanup())

async function importText(name: string, text: string, target: { processId?: string; newProcessName?: string }, mapping?: Record<string, string>) {
  const prev = await core.sources.previewTable(writeFile(dir, name, text))
  return core.sources.importLog(pid, {
    token: prev.token,
    mapping: (mapping ?? { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha', durationMinutes: 'Minutos' }) as never,
    ...target
  })
}

const rec1 = (id = 'r1', processName = 'Cobranzas') =>
  guided(id, '2026-04-21T13:00:00.000Z', { processName, caseId: 'X1', steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] })

// ---------- C1 ----------
describe('C1 nombre de las fuentes de capturas', () => {
  it('se llaman "Capturas de pantalla N" y el archivo queda solo en el resumen', () => {
    core.sources.importCaptures(pid, [writeFile(dir, 'captura-ana-2026-04-21.radarcap', capture('Ana', [rec1('r1')]))])
    core.sources.importCaptures(pid, [writeFile(dir, 'captura-beto-2026-04-22.radarcap', capture('Beto', [rec1('r2')]))])
    const src = core.sources.list(pid).filter((s) => s.kind === 'screen_capture')
    expect(src.map((s) => s.name)).toEqual(['Capturas de pantalla 1', 'Capturas de pantalla 2'])
    expect(src[0].summary.startsWith('captura-ana-2026-04-21.radarcap · ')).toBe(true)
    // la evidencia (lo que muestra el informe como fuente) ya no lleva el alias
    const d = core.processes.get(pid, core.processes.list(pid)[0].process.id)
    expect(d.evidence.every((e) => !/ana|beto/i.test(e.sourceName))).toBe(true)
    // la ficha para la IA no lleva el nombre del archivo
    expect(core.brief.project(pid)).not.toMatch(/captura-ana|captura-beto|radarcap/)
  })

  it('el número sigue al mayor existente aunque se borre una fuente', () => {
    core.sources.importCaptures(pid, [writeFile(dir, 'a.radarcap', capture('Ana', [rec1('r1')]))])
    const r2 = core.sources.importCaptures(pid, [writeFile(dir, 'b.radarcap', capture('Ana', [rec1('r2')]))])
    core.sources.remove(pid, core.sources.list(pid)[0].id)
    core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec1('r3')]))])
    expect(r2.sourceId).toBeTruthy()
    expect(core.sources.list(pid).map((s) => s.name)).toEqual(['Capturas de pantalla 2', 'Capturas de pantalla 3'])
  })

  it('al abrir una base vieja renombra las fuentes .radarcap (idempotente)', () => {
    const file = join(dir, 'vieja.sqlite')
    let db = openDb(file)
    const ins = db.prepare("INSERT INTO source(id, kind, name, added_at, summary) VALUES (?, ?, ?, ?, ?)")
    ins.run('s1', 'screen_capture', 'captura-ana-2026-04-21.radarcap', '2026-04-21T00:00:00.000Z', 'Ana · 1 grabación(es), 3 eventos')
    ins.run('s2', 'screen_capture', 'Beto.RADARCAP', '2026-04-22T00:00:00.000Z', '')
    ins.run('s3', 'system_log', 'log.radarcap', '2026-04-23T00:00:00.000Z', 'x')
    db.close()
    for (let i = 0; i < 2; i++) {
      db = openDb(file)
      const rows = db.prepare('SELECT id, name, summary FROM source ORDER BY id').all() as { id: string; name: string; summary: string }[]
      expect(rows).toEqual([
        { id: 's1', name: 'Capturas de pantalla 1', summary: 'captura-ana-2026-04-21.radarcap · Ana · 1 grabación(es), 3 eventos' },
        { id: 's2', name: 'Capturas de pantalla 2', summary: 'Beto.RADARCAP · sin resumen' },
        { id: 's3', name: 'log.radarcap', summary: 'x' }
      ])
      db.close()
    }
  })
})

// ---------- C2 ----------
describe('C2 cita de una fila de registro', () => {
  it('solo lleva las columnas mapeadas, nunca la persona ni columnas sin mapear', async () => {
    const csv = 'Caso,Actividad,Fecha,Usuario,Sistema,Minutos,DNI cliente\nA1,Alta,01/04/2026 09:00,Beto Ruiz,Tango,10,20123456\n'
    const r = await importText('u.csv', csv, { newProcessName: 'Alta' }, {
      caseId: 'Caso',
      activity: 'Actividad',
      timestamp: 'Fecha',
      performer: 'Usuario',
      application: 'Sistema',
      durationMinutes: 'Minutos'
    })
    const q = (core.db(pid).prepare('SELECT quote FROM evidence WHERE source_id = ?').get(r.sourceId) as { quote: string }).quote
    expect(q).toBe('A1 · Alta · 01/04/2026 09:00 · Tango · 10')
  })

  it('la ficha para la IA no incluye citas de registros (ni las viejas con personas)', async () => {
    const r = await importText('u.csv', 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,10\n', { newProcessName: 'Alta' })
    core.db(pid).prepare("UPDATE evidence SET quote = 'A1 · Alta · 01/04/2026 · Beto Ruiz · 20123456'").run()
    const md = core.brief.process(pid, r.processIds[0])
    expect(md).not.toMatch(/Beto|20123456|system_log —/)
  })
})

// ---------- C3 ----------
describe('C3 capturas de otro diagnóstico', () => {
  it('omite la grabación hecha con el kit de otro proyecto, con aviso y sin dejar una fuente vacía', () => {
    const other = core.projects.create({ name: 'Panadería Sur', client: 'Sur', currency: 'ARS', hourlyCostDefault: 1 })
    const r = rec1('r1')
    r.projectId = other.id
    const res = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [r]))])
    expect(res.recordings).toBe(0)
    expect(res.events).toBe(0)
    expect(res.warnings.join(' ')).toMatch(/se hizo con el kit de otro diagnóstico \(«Panadería Sur»\) y no se importó/)
    expect(core.sources.list(pid)).toHaveLength(0)
    expect(core.processes.list(pid)).toHaveLength(0)
  })

  it('si no se conoce el otro proyecto, el aviso no lleva nombre', () => {
    const r = rec1('r1')
    r.projectId = 'prj_desconocido'
    const res = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [r]))])
    expect(res.warnings.join(' ')).toMatch(/kit de otro diagnóstico y no se importó/)
  })

  it('con el kit de este proyecto se importa sin aviso de nombre', () => {
    const p = core.processes.create(pid, { name: 'Cobranzas' })
    const r = rec1('r1')
    r.projectId = pid
    r.processId = p.id
    const res = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [r]))])
    expect(res.recordings).toBe(1)
    expect(res.processIds).toEqual([p.id])
    expect(res.warnings).toEqual([])
  })

  it('sin kit se une por nombre de proceso y lo avisa una vez por proceso', () => {
    const p = core.processes.create(pid, { name: 'Cobranzas' })
    const res = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec1('r1'), rec1('r2')]))])
    expect(res.recordings).toBe(2)
    expect(res.processIds).toEqual([p.id])
    const w = res.warnings.filter((x) => /por el nombre del proceso/.test(x))
    expect(w).toHaveLength(1)
    expect(w[0]).toMatch(/«Cobranzas»/)
  })
})

// ---------- C4 / C5 ----------
describe('C4 frecuencia del registro', () => {
  it('una exportación con 3 casos el mismo día da unos 3 por mes', async () => {
    const csv = 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,5\nA2,Alta,01/04/2026 10:00,5\nA3,Alta,01/04/2026 11:00,5\n'
    const r = await importText('abril.csv', csv, { newProcessName: 'Alta' })
    const m = core.processes.get(pid, r.processIds[0]).metrics
    expect(m.spanDaysLog).toBeCloseTo(30, 6)
    expect(m.casesPerMonthLog).toBeCloseTo((3 / 30) * 30.44, 6)
  })

  it('dos exportaciones separadas no cuentan el hueco entre ellas', async () => {
    const enero = 'Caso,Actividad,Fecha,Minutos\nE1,Alta,05/01/2026 09:00,5\nE2,Alta,06/01/2026 09:00,5\nE3,Alta,07/01/2026 09:00,5\n'
    const junio = 'Caso,Actividad,Fecha,Minutos\nJ1,Alta,01/06/2026 09:00,5\nJ2,Alta,02/06/2026 09:00,5\nJ3,Alta,03/06/2026 09:00,5\n'
    const r = await importText('enero.csv', enero, { newProcessName: 'Alta' })
    await importText('junio.csv', junio, { processId: r.processIds[0] })
    const m = core.processes.get(pid, r.processIds[0]).metrics
    expect(m.nCasesLog).toBe(6)
    expect(m.spanDaysLog).toBeCloseTo(60, 6)
    expect(m.casesPerMonthLog).toBeCloseTo((6 / 60) * 30.44, 6)
  })

  it('logCoveredDays une intervalos que se pisan y estira cada uno a 30 días', () => {
    const d = (s: string) => `${s}T00:00:00.000Z`
    expect(logCoveredDays([])).toBeNull()
    expect(logCoveredDays([{ first: d('2026-01-01'), last: d('2026-03-02') }])).toBeCloseTo(60, 6)
    // [1/1, 31/1] y [15/1, 14/2] se pisan → 1/1 a 14/2 = 44 días
    expect(logCoveredDays([{ first: d('2026-01-01'), last: d('2026-01-01') }, { first: d('2026-01-15'), last: d('2026-01-20') }])).toBeCloseTo(44, 6)
  })
})

describe('C5 minutos por caso del registro', () => {
  it('usa solo casos con duración en todos sus eventos', async () => {
    const csv =
      'Caso,Actividad,Fecha,Minutos\n' +
      'A1,Alta,01/04/2026 09:00,5\nA1,Cierre,01/04/2026 10:00,5\n' +
      'A2,Alta,02/04/2026 09:00,4\nA2,Cierre,02/04/2026 10:00,4\n' +
      'A3,Alta,03/04/2026 09:00,6\nA3,Cierre,03/04/2026 10:00,6\n' +
      'A4,Alta,04/04/2026 09:00,1\nA4,Cierre,04/04/2026 10:00,\n'
    const r = await importText('a.csv', csv, { newProcessName: 'Alta' })
    expect(core.processes.get(pid, r.processIds[0]).metrics.minutesPerCaseLog).toBeCloseTo((10 + 8 + 12) / 3, 6)
  })

  it('con menos de 3 casos completos no hay dato', async () => {
    const csv = 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,5\nA2,Alta,02/04/2026 09:00,5\nA3,Alta,03/04/2026 09:00,\n'
    const r = await importText('a.csv', csv, { newProcessName: 'Alta' })
    expect(core.processes.get(pid, r.processIds[0]).metrics.minutesPerCaseLog).toBeNull()
  })
})

// ---------- C6 / C7 (puras) ----------
const metrics = (over: Partial<ProcessMetrics> = {}): ProcessMetrics => ({
  processId: 'p1',
  sources: { declared: true, log: true, screen: false },
  nCasesLog: 50,
  nCasesScreen: 0,
  spanDaysLog: 30,
  casesPerMonthLog: 100,
  minutesPerCaseScreen: null,
  minutesPerCaseLog: null,
  minutesPerCaseDeclared: 10,
  nPerformers: 2,
  applications: ['Tango'],
  nVariants: 0,
  topVariantShare: null,
  variants: [],
  clipboardPerCase: null,
  appSwitchesPerCase: null,
  declaredVsObserved: [],
  undeclared: [],
  ...over
})
const assessment = (over: Partial<Assessment> = {}): Assessment => ({
  ...DEFAULT_ASSESSMENT,
  processId: 'p1',
  ruleBased: 5,
  stability: 5,
  documentation: 5,
  structuredInputShare: 1,
  digitalInputShare: 1,
  judgmentRequired: 1,
  apiAccess: true,
  reworkRate: 0.5,
  reviewMinutesPerCase: 2,
  ...over
})
const project = { weights: DEFAULT_WEIGHTS, hourlyCostDefault: 1000, workdaysPerYear: 220, hoursPerDay: 8 }

describe('C6 retrabajo', () => {
  it('declarado: aplica retrabajo y revisión', () => {
    const s = computeScore(metrics(), assessment(), project)
    expect(s.minutesSource).toBe('declared')
    expect(s.hoursYearAsIs).toBeCloseTo((100 * 12 * (10 * 1.5 + 2)) / 60, 6)
    expect(reworkNote(s, assessment())).toMatch(/se suma a las horas porque el tiempo por caso es declarado/)
    expect(s.missing.some((m) => /retrabajo/.test(m))).toBe(false)
  })

  it('medido en el registro o en pantalla: solo suma la revisión', () => {
    for (const over of [{ minutesPerCaseLog: 10 }, { minutesPerCaseScreen: 10 }]) {
      const s = computeScore(metrics(over), assessment(), project)
      expect(s.hoursYearAsIs).toBeCloseTo((100 * 12 * (10 + 2)) / 60, 6)
      expect(reworkNote(s, assessment())).toMatch(/no se suma a las horas: el tiempo por caso es medido/)
    }
  })

  it('sin retrabajo declarado no hay explicación; con retrabajo va en los supuestos de la recomendación por reglas', async () => {
    const s0 = computeScore(metrics(), assessment({ reworkRate: 0 }), project)
    expect(reworkNote(s0, assessment({ reworkRate: 0 }))).toBeNull()
    const p = core.processes.create(pid, { name: 'P' })
    core.processes.saveAssessment(pid, { ...assessment({ processId: p.id }), declaredCasesPerMonth: 100, declaredMinutesPerCase: 10 })
    const c = ruleCandidate(core.processes.get(pid, p.id))
    expect(c.assumptions).toMatch(/El retrabajo declarado \(50%\) se suma a las horas/)
  })
})

describe('C7 procesos sin evaluar', () => {
  it('no se priorizan, lo dicen primero en lo que falta y marcan los supuestos', () => {
    const ok = computeScore(metrics(), assessment(), project)
    expect(ok.recommendation).toBe('priorizar')
    expect(ok.assessed).toBe(true)
    const s = computeScore(metrics(), assessment(), project, false)
    expect(s.assessed).toBe(false)
    expect(s.recommendation).toBe('revisar')
    expect(s.missing[0]).toBe('Falta la evaluación del proceso: los factores de potencial y facilidad son supuestos')
    for (const l of [...s.potentialBreakdown, ...s.easeBreakdown]) {
      if (l.label === 'Aplicaciones involucradas') expect(l.detail).not.toMatch(/supuesto/)
      else expect(l.detail).toMatch(/\(supuesto, sin evaluar\)$/)
    }
    // los números no cambian: solo la recomendación
    expect(s.potential).toBe(ok.potential)
    expect(s.ease).toBe(ok.ease)
  })

  it('la recomendación por reglas sin datos nombra los datos de volumen, no la falta de evaluación', () => {
    const p = core.processes.create(pid, { name: 'P' })
    const c = ruleCandidate(core.processes.get(pid, p.id))
    expect(c.treatment).toBe('need_more_info')
    expect(c.rationale).toMatch(/^No se puede estimar el volumen de trabajo\. No hay frecuencia/)
    expect(c.rationale).not.toMatch(/Falta la evaluación/)
  })

  it('assessed sale de si hay una evaluación guardada', () => {
    const p = core.processes.create(pid, { name: 'P' })
    expect(core.processes.get(pid, p.id).score.assessed).toBe(false)
    core.processes.saveAssessment(pid, { ...core.processes.get(pid, p.id).assessment })
    expect(core.processes.get(pid, p.id).score.assessed).toBe(true)
    expect(core.processes.list(pid)[0].score.assessed).toBe(true)
  })
})

// ---------- C8 ----------
describe('C8 qué cuenta para los totales de ahorro', () => {
  const sum = (rec: ProcessSummary['score']['recommendation'], cand: Partial<Candidate> | null = null) =>
    ({ score: { recommendation: rec }, candidate: cand ? ({ treatment: 'rule_workflow', reviewState: 'pending', ...cand } as Candidate) : null }) as Pick<ProcessSummary, 'score' | 'candidate'>
  it('solo priorizar o revisar, sin mantener manual / juntar info / rechazada', () => {
    expect(countsTowardSavings(sum('priorizar'))).toBe(true)
    expect(countsTowardSavings(sum('revisar'))).toBe(true)
    expect(countsTowardSavings(sum('diferir'))).toBe(false)
    expect(countsTowardSavings(sum('en_espera'))).toBe(false)
    expect(countsTowardSavings(sum('sin_datos'))).toBe(false)
    expect(countsTowardSavings(sum('priorizar', { treatment: 'keep_human' }))).toBe(false)
    expect(countsTowardSavings(sum('priorizar', { treatment: 'need_more_info' }))).toBe(false)
    expect(countsTowardSavings(sum('priorizar', { reviewState: 'rejected' }))).toBe(false)
    expect(countsTowardSavings(sum('revisar', { treatment: 'agent_with_human', reviewState: 'validated' }))).toBe(true)
  })

  it('el panorama suma lo consumido de todos y lo recuperable solo de los que cuentan', () => {
    const mk = (name: string, over: Partial<Assessment>) => {
      const p = core.processes.create(pid, { name })
      core.processes.saveAssessment(pid, { ...core.processes.get(pid, p.id).assessment, declaredCasesPerMonth: 100, declaredMinutesPerCase: 10, ...over })
      return p.id
    }
    const good = mk('Bueno', { structuredInputShare: 1, digitalInputShare: 1, judgmentRequired: 1, ruleBased: 5, stability: 5, documentation: 5, apiAccess: true })
    const bad = mk('Malo', { structuredInputShare: 0, digitalInputShare: 0, judgmentRequired: 5, ruleBased: 1, stability: 1, documentation: 1 })
    const rejected = mk('Rechazado', { structuredInputShare: 1, digitalInputShare: 1, judgmentRequired: 1, ruleBased: 5, stability: 5, documentation: 5, apiAccess: true })
    core.processes.saveCandidate(pid, { processId: rejected, treatment: 'rule_workflow', automatableShare: 1, rationale: '', assumptions: '', evidenceIds: [], reviewState: 'rejected', origin: 'manual' })
    const ov = core.analysis.overview(pid)
    const by = Object.fromEntries(ov.top.map((s) => [s.process.id, s]))
    expect(by[bad].score.recommendation).toBe('diferir')
    expect(ov.totalHoursYearAsIs).toBeCloseTo(3 * 200, 6)
    expect(ov.totalBenefitHoursYear).toBeCloseTo(by[good].score.benefitHoursYear!, 6)
  })
})

// ---------- C9 ----------
describe('C9 revisión anulada cuando cambian los datos', () => {
  const validate = (processId: string, reviewState: 'validated' | 'ready' = 'validated') =>
    core.processes.saveCandidate(pid, { processId, treatment: 'rule_workflow', automatableShare: 0.8, rationale: 'r', assumptions: 'Supuestos originales.', evidenceIds: [], reviewState, origin: 'manual' })
  const cand = (processId: string) => core.processes.get(pid, processId).candidate!

  it('helper: pasa a pendiente y antepone una sola línea con fecha y motivo', () => {
    const p = core.processes.create(pid, { name: 'P' })
    validate(p.id)
    const db = core.db(pid)
    expect(invalidateReview(db, p.id, 'motivo uno', new Date(2026, 10, 25))).toBe(true)
    expect(cand(p.id).reviewState).toBe('pending')
    expect(cand(p.id).assumptions).toBe('Revisión anulada el 25/11/2026: cambiaron los datos del proceso (motivo uno).\nSupuestos originales.')
    expect(invalidateReview(db, p.id, 'otro')).toBe(false) // ya está pendiente
    // se vuelve a validar y a anular: no se apilan líneas
    core.processes.saveCandidate(pid, { ...cand(p.id), reviewState: 'ready' })
    invalidateReview(db, p.id, 'motivo dos', new Date(2026, 10, 26))
    expect(cand(p.id).assumptions).toBe('Revisión anulada el 26/11/2026: cambiaron los datos del proceso (motivo dos).\nSupuestos originales.')
    // al volver a validar, el aviso se quita
    core.processes.saveCandidate(pid, { ...cand(p.id), reviewState: 'validated' })
    expect(cand(p.id).assumptions).toBe('Supuestos originales.')
  })

  it('saveAssessment y saveSteps anulan solo si algo cambió', () => {
    const p = core.processes.create(pid, { name: 'P' })
    core.processes.saveAssessment(pid, { ...core.processes.get(pid, p.id).assessment })
    core.processes.saveSteps(pid, p.id, [{ activity: 'Cargar', role: '', application: 'Tango', declaredMinutes: 5, rule: '', evidenceId: null }])
    validate(p.id)
    // guardar lo mismo no anula
    core.processes.saveAssessment(pid, { ...core.processes.get(pid, p.id).assessment })
    core.processes.saveSteps(pid, p.id, core.processes.get(pid, p.id).steps)
    expect(cand(p.id).reviewState).toBe('validated')
    core.processes.saveAssessment(pid, { ...core.processes.get(pid, p.id).assessment, declaredCasesPerMonth: 40 })
    expect(cand(p.id).reviewState).toBe('pending')
    expect(cand(p.id).assumptions).toMatch(/^Revisión anulada el .*\(se cambió la evaluación\)\./)
    validate(p.id, 'ready')
    core.processes.saveSteps(pid, p.id, [{ activity: 'Cargar', role: '', application: 'Tango', declaredMinutes: 7, rule: '', evidenceId: null }])
    expect(cand(p.id).reviewState).toBe('pending')
    expect(cand(p.id).assumptions).toMatch(/\(se cambiaron los pasos\)/)
  })

  it('importar un registro o grabaciones al proceso anula; una grabación omitida no', async () => {
    const r = await importText('a.csv', 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,5\n', { newProcessName: 'Cobranzas' })
    const id = r.processIds[0]
    validate(id)
    await importText('b.csv', 'Caso,Actividad,Fecha,Minutos\nA2,Alta,02/04/2026 09:00,5\n', { processId: id })
    expect(cand(id).assumptions).toMatch(/registro del sistema/)
    validate(id)
    const other = rec1('r9')
    other.projectId = 'prj_otro'
    core.sources.importCaptures(pid, [writeFile(dir, 'o.radarcap', capture('Ana', [other]))])
    expect(cand(id).reviewState).toBe('validated')
    core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec1('r1')]))])
    expect(cand(id).reviewState).toBe('pending')
    expect(cand(id).assumptions).toMatch(/grabaciones de pantalla/)
  })

  it('borrar una fuente con eventos o evidencia del proceso anula; una ajena no', async () => {
    const r = await importText('a.csv', 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,5\n', { newProcessName: 'Alta' })
    const id = r.processIds[0]
    const doc = core.sources.addText(pid, { kind: 'document', name: 'Manual', text: 'Hay que cargar el alta.' })
    const ajena = core.sources.addText(pid, { kind: 'document', name: 'Otro', text: 'Nada.' })
    core.extraction.apply(pid, { sourceId: doc.id, processes: [{ matchProcessId: id, name: 'Alta', steps: [{ activity: 'Cargar alta', quote: 'Hay que cargar el alta.' }] }] } as never)
    validate(id)
    core.sources.remove(pid, ajena.id)
    expect(cand(id).reviewState).toBe('validated')
    core.sources.remove(pid, doc.id)
    expect(cand(id).reviewState).toBe('pending')
    expect(cand(id).assumptions).toMatch(/se borró una fuente con datos del proceso/)
    validate(id)
    core.sources.remove(pid, r.sourceId)
    expect(cand(id).reviewState).toBe('pending')
  })

  it('aplicar una extracción que agrega algo anula; una que no agrega nada no', () => {
    const p = core.processes.create(pid, { name: 'Alta' })
    core.processes.saveSteps(pid, p.id, [{ activity: 'Cargar alta', role: '', application: '', declaredMinutes: null, rule: '', evidenceId: null }])
    const doc = core.sources.addText(pid, { kind: 'document', name: 'Manual', text: 'x' })
    validate(p.id)
    core.extraction.apply(pid, { sourceId: doc.id, processes: [{ matchProcessId: p.id, name: 'Alta', steps: [{ activity: 'cargar alta' }] }] } as never)
    expect(cand(p.id).reviewState).toBe('validated')
    core.extraction.apply(pid, { sourceId: doc.id, processes: [{ matchProcessId: p.id, name: 'Alta', steps: [{ activity: 'Avisar' }] }] } as never)
    expect(cand(p.id).reviewState).toBe('pending')
    expect(cand(p.id).assumptions).toMatch(/extracción/)
  })
})

describe('C1 ficha para la IA con fuentes viejas sin resumen', () => {
  it('no envía el nombre del archivo de captura ni el alias', async () => {
    const { mkdtempSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { createCore } = await import('../../src/core')
    const dir = mkdtempSync(join(tmpdir(), 'radar-c1-'))
    const core = createCore(dir)
    const p = core.projects.create({ name: 'P', client: 'C', currency: 'ARS', hourlyCostDefault: 1000 })
    core.db(p.id).prepare("INSERT INTO source(id, kind, name, added_at, summary) VALUES ('sx','screen_capture','captura-juanperez-2026.radarcap','2026-01-01T00:00:00Z','')").run()
    core.close()
    const again = createCore(dir)
    const brief = again.brief.project(p.id)
    expect(brief).not.toMatch(/juanperez|\.radarcap/i)
    again.close()
  })
})
