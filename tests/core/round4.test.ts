import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import type { ExtractionProposal, ProcessDetail, ProjectMeta } from '@shared/types'
import { createCore, findQuote, isUnverifiedEvidence, NOT_ASSESSED_MISSING, NOT_CONFIRMED_MISSING, assessmentStatus, ruleCandidate, processBriefFromDetail } from '../../src/core'
import { SCHEMA_VERSION } from '../../src/core/db'
import { buildSpecsExport, isSpecsExportFolder, specsFolderName } from '../../src/core/specsExport'
import { tempCore } from './helpers'

const TEXT = 'Cargamos los pedidos en el sistema. Lleva unos diez minutos cada uno. Hacemos unos 200 por mes. Uso SAP todo el día.'

let cleanups: (() => void)[] = []
afterEach(() => {
  for (const c of cleanups) c()
  cleanups = []
})

function setup() {
  const t = tempCore()
  cleanups.push(t.cleanup)
  const p = t.core.projects.create({ name: 'Ronda', client: 'Cliente', currency: 'ARS', hourlyCostDefault: 1000 })
  const src = t.core.sources.addText(p.id, { kind: 'interview', name: 'Entrevista', text: TEXT })
  return { ...t, p, src }
}

type EP = ExtractionProposal['processes'][number]
const ep = (over: Partial<EP> = {}): EP => ({
  name: 'Carga de pedidos',
  description: '',
  owner: '',
  matchProcessId: null,
  steps: [],
  casesPerMonth: null,
  minutesPerCase: null,
  peopleCount: null,
  ruleBased: null,
  judgmentRequired: null,
  stability: null,
  painPoints: '',
  quotes: [],
  ...over
})
const step = (activity: string, quote: string) => ({ activity, role: '', application: '', declaredMinutes: null, rule: '', quote })

/** Abre el archivo del proyecto con SQLite directo (el núcleo tiene que estar cerrado). */
function raw(dir: string, projectId: string): DatabaseSync {
  return new DatabaseSync(join(dir, 'projects', `${projectId}.sqlite`))
}

// ---------------------------------------------------------------- B

describe('B: evaluación confirmada vs. datos extraídos', () => {
  it('la versión del esquema es 4 y queda guardada en el archivo', () => {
    const { core, dir, p } = setup()
    expect(SCHEMA_VERSION).toBe('4')
    core.close()
    const db = raw(dir, p.id)
    expect((db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('4')
    db.close()
  })

  it('un archivo sin la columna confirmed se migra al abrir: sus evaluaciones quedan confirmadas', () => {
    const { core, dir, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10, ruleBased: 5, judgmentRequired: 1, stability: 5 })] })
    const pid = core.processes.list(p.id)[0].process.id
    expect(core.processes.list(p.id)[0].score.assessed).toBe(false)
    core.close()

    const db = raw(dir, p.id)
    db.exec('ALTER TABLE process_assessment DROP COLUMN confirmed')
    db.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    db.close()

    for (let i = 0; i < 2; i++) {
      const c = createCore(dir)
      const s = c.processes.list(p.id).find((x) => x.process.id === pid)!
      expect(s.score.assessed).toBe(true)
      expect(assessmentStatus(s.score)).toBe('confirmed')
      c.close()
    }
    const after = raw(dir, p.id)
    const cols = after.prepare('PRAGMA table_info(process_assessment)').all() as { name: string }[]
    expect(cols.some((c) => c.name === 'confirmed')).toBe(true)
    expect((after.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('4')
    after.close()
  })

  it('sin confirmar: los textos dicen que falta confirmar, no que no hay evaluación', () => {
    const { core, p, src } = setup()
    core.processes.create(p.id, { name: 'Sin nada' })
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10, ruleBased: 5 })] })
    const list = core.processes.list(p.id)
    const extracted = list.find((s) => s.process.name === 'Carga de pedidos')!.score
    const empty = list.find((s) => s.process.name === 'Sin nada')!.score
    expect(extracted.missing[0]).toBe(NOT_CONFIRMED_MISSING)
    expect(extracted.missing[0]).toMatch(/^Falta confirmar la evaluación del proceso: /)
    expect(assessmentStatus(extracted)).toBe('unconfirmed')
    const variab = extracted.potentialBreakdown.find((l) => l.label === 'Variabilidad')!
    expect(variab.detail).toMatch(/\(sin confirmar\)$/)
    expect(variab.detail).not.toMatch(/supuesto/)
    expect(empty.missing[0]).toBe(NOT_ASSESSED_MISSING)
    expect(assessmentStatus(empty)).toBe('missing')
    expect(empty.potentialBreakdown.find((l) => l.label === 'Variabilidad')!.detail).toMatch(/\(supuesto, sin evaluar\)$/)
  })

  it('confirmar sin cambios lo extraído no anula una revisión validada', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.processes.saveCandidate(p.id, { processId: pid, treatment: 'rule_workflow', automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    core.processes.saveAssessment(p.id, core.processes.get(p.id, pid).assessment)
    const d = core.processes.get(p.id, pid)
    expect(d.score.assessed).toBe(true)
    expect(d.candidate!.reviewState).toBe('validated')
    expect(d.candidate!.assumptions).not.toMatch(/Revisión anulada/)
    // cambiar un dato sí la anula
    core.processes.saveAssessment(p.id, { ...d.assessment, ruleBased: 1 })
    expect(core.processes.get(p.id, pid).candidate!.reviewState).toBe('pending')
  })

  it('una extracción posterior actualiza las escalas de una fila sin confirmar; confirmada, ya no', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ ruleBased: 5, judgmentRequired: 2, stability: 4 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 1, judgmentRequired: 5, stability: null })] })
    let a = core.processes.get(p.id, pid).assessment
    expect([a.ruleBased, a.judgmentRequired, a.stability]).toEqual([1, 5, 4]) // la escala nula no toca nada
    expect(core.processes.get(p.id, pid).score.assessed).toBe(false)

    core.processes.saveAssessment(p.id, a)
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 3, judgmentRequired: 1, stability: 1 })] })
    a = core.processes.get(p.id, pid).assessment
    expect([a.ruleBased, a.judgmentRequired, a.stability]).toEqual([1, 5, 4])
    expect(core.processes.get(p.id, pid).score.assessed).toBe(true)
  })

  it('reaplicar las mismas escalas sobre una fila sin confirmar no anula una revisión validada', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ ruleBased: 4 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.processes.saveCandidate(p.id, { processId: pid, treatment: 'rule_workflow', automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 4 })] })
    expect(core.processes.get(p.id, pid).candidate!.reviewState).toBe('validated')
  })
})

// ---------------------------------------------------------------- C

describe('C: findQuote', () => {
  it('tolera Unicode descompuesto (NFD) y conserva el acento final', () => {
    const nfd = 'Es un café rico'.normalize('NFD')
    const found = findQuote(nfd, 'es un café')
    expect(found).not.toBeNull()
    expect(found!.normalize('NFC')).toBe('Es un café')
    expect(findQuote('Es un café rico', 'es un cafe'.normalize('NFD'))).toBe('Es un café')
  })
  it('acepta citas cortas desde 5 caracteres normalizados', () => {
    expect(findQuote('Uso SAP todo el dia', 'Uso SAP')).toBe('Uso SAP')
    expect(findQuote('Uso SAP todo el dia', 'SAP')).toBeNull()
  })
  it('puntuación final: se ignora para buscar y se conserva si el texto la tiene', () => {
    expect(findQuote('Lo hago a mano. Siempre.', 'lo hago a mano.')).toBe('Lo hago a mano.')
    expect(findQuote('Lo hago a mano y listo', 'lo hago a mano!')).toBe('Lo hago a mano')
    expect(findQuote('Nada que ver', 'Lo hago a mano')).toBeNull()
  })
})

describe('C: citas no verificadas', () => {
  function extracted() {
    const s = setup()
    s.core.extraction.apply(s.p.id, {
      sourceId: s.src.id,
      processes: [ep({ quotes: ['Hacemos unos 200 por mes', 'Nunca hubo un error en diez años.'], steps: [step('Cargar', 'cargamos los pedidos en el sistema.'), step('Avisar', 'Lo mando todo por mail siempre.')] })]
    })
    const pid = s.core.processes.list(s.p.id)[0].process.id
    return { ...s, pid }
  }

  it('la ref respeta los dos formatos y el helper las reconoce', () => {
    const { core, p, pid } = extracted()
    const d = core.processes.get(p.id, pid)
    const un = d.evidence.filter(isUnverifiedEvidence)
    expect(un.map((e) => e.ref).sort()).toEqual([`process:${pid}#cita no verificada`, `process:${pid}#paso 2 · cita no verificada`])
    expect(un.every((e) => e.confidence === 0.2)).toBe(true)
    expect(isUnverifiedEvidence({ ref: `process:${pid}` })).toBe(false)
    expect(isUnverifiedEvidence(null)).toBe(false)
  })

  it('saveSteps conserva las citas generales no verificadas y borra las de pasos quitados', () => {
    const { core, p, pid } = extracted()
    const d = core.processes.get(p.id, pid)
    core.processes.saveSteps(p.id, pid, [d.steps[0]])
    const all = core.db(p.id).prepare('SELECT ref FROM evidence WHERE ref LIKE ?').all(`process:${pid}%`) as { ref: string }[]
    const refs = all.map((r) => r.ref)
    expect(refs).toContain(`process:${pid}#cita no verificada`)
    expect(refs).not.toContain(`process:${pid}#paso 2 · cita no verificada`)
    expect(core.processes.get(p.id, pid).evidence.some((e) => e.ref === `process:${pid}#cita no verificada`)).toBe(true)
  })

  it('borrar el proceso borra las citas en las dos formas', () => {
    const { core, p, pid } = extracted()
    core.processes.remove(p.id, pid)
    const n = core.db(p.id).prepare('SELECT COUNT(*) AS n FROM evidence WHERE ref LIKE ?').get(`process:${pid}%`) as { n: number }
    expect(Number(n.n)).toBe(0)
  })

  it('reaplicar la misma propuesta no duplica las citas generales (verificadas o no)', () => {
    const { core, p, src, pid } = extracted()
    const count = (): number => Number((core.db(p.id).prepare("SELECT COUNT(*) AS n FROM evidence WHERE ref = ? OR ref = ?").get(`process:${pid}`, `process:${pid}#cita no verificada`) as { n: number }).n)
    const before = count()
    const again = { sourceId: src.id, processes: [ep({ matchProcessId: pid, quotes: ['Hacemos unos 200 por mes', 'Nunca hubo un error en diez años.'] })] }
    core.extraction.apply(p.id, again)
    core.extraction.apply(p.id, again)
    expect(count()).toBe(before)
  })

  it('la ficha para la IA no muestra el id de una cita no verificada en los pasos', () => {
    const { core, p, pid } = extracted()
    const d = core.processes.get(p.id, pid)
    const un = d.evidence.filter(isUnverifiedEvidence)
    const brief = processBriefFromDetail(d)
    for (const e of un) expect(brief).not.toContain(e.id)
    expect(brief).toMatch(/2\. Avisar.*\(cita sin verificar\)/)
    const ok = d.steps[0].evidenceId!
    expect(brief).toContain(`[${ok}]`)
  })

  it('la recomendación por reglas no vincula citas no verificadas', () => {
    const { core, p, pid } = extracted()
    const d = core.processes.get(p.id, pid)
    const c = ruleCandidate(d)
    const un = new Set(d.evidence.filter(isUnverifiedEvidence).map((e) => e.id))
    expect(c.evidenceIds.length).toBeGreaterThan(0)
    expect(c.evidenceIds.some((id) => un.has(id))).toBe(false)
  })

  it('migración: las citas viejas que no están en el texto se marcan una sola vez', () => {
    const { core, dir, p, src } = setup()
    const pid = core.processes.create(p.id, { name: 'Viejo' }).id
    const db = core.db(p.id)
    const ins = db.prepare("INSERT INTO evidence(id, source_id, source_type, ref, quote, confidence) VALUES (?, ?, 'interview', ?, ?, 0.5)")
    ins.run('evd_ok', src.id, `process:${pid}`, 'Hacemos unos 200 por mes.')
    ins.run('evd_gen', src.id, `process:${pid}`, 'Esto nunca lo dijo nadie.')
    ins.run('evd_paso', src.id, `process:${pid}#paso 1`, 'Inventado por la IA.')
    ins.run('evd_ya', src.id, `process:${pid}#cita no verificada`, 'Ya marcada.')
    ins.run('evd_otro', src.id, 'fila 3', 'No es de un proceso.')
    db.prepare("INSERT INTO process_step_declared(id, process_id, step_order, activity, role, application, declared_minutes, rule, evidence_id) VALUES ('st1', ?, 1, 'Paso', '', '', NULL, '', 'evd_paso')").run(pid)
    core.close()
    const r = raw(dir, p.id)
    r.exec("DELETE FROM meta WHERE key = 'quotes_verified_v1'")
    r.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    r.close()

    const read = (): Record<string, { ref: string; confidence: number }> => {
      const c = createCore(dir)
      const rows = c.db(p.id).prepare('SELECT id, ref, confidence FROM evidence').all() as { id: string; ref: string; confidence: number }[]
      c.close()
      return Object.fromEntries(rows.map((x) => [x.id, { ref: x.ref, confidence: Number(x.confidence) }]))
    }
    for (let i = 0; i < 2; i++) {
      const ev = read()
      expect(ev.evd_ok).toEqual({ ref: `process:${pid}`, confidence: 0.5 })
      expect(ev.evd_gen).toEqual({ ref: `process:${pid}#cita no verificada`, confidence: 0.2 })
      expect(ev.evd_paso).toEqual({ ref: `process:${pid}#paso 1 · cita no verificada`, confidence: 0.2 })
      expect(ev.evd_ya.ref).toBe(`process:${pid}#cita no verificada`)
      expect(ev.evd_otro).toEqual({ ref: 'fila 3', confidence: 0.5 })
    }
  })

  it('un proyecto nuevo no re-verifica la evidencia agregada después (la marca se pone al crear)', () => {
    const { core, dir, p, src } = setup()
    const pid = core.processes.create(p.id, { name: 'Nuevo' }).id
    core.db(p.id).prepare("INSERT INTO evidence(id, source_id, source_type, ref, quote, confidence) VALUES ('evd_m', ?, 'interview', ?, 'Cargada a mano por la analista', 0.5)").run(src.id, `process:${pid}`)
    core.close()
    const c = createCore(dir)
    const row = c.db(p.id).prepare("SELECT ref FROM evidence WHERE id = 'evd_m'").get() as { ref: string }
    expect(row.ref).toBe(`process:${pid}`)
    c.close()
  })
})

// ---------------------------------------------------------------- D

const meta = (over: Partial<ProjectMeta> = {}): ProjectMeta =>
  ({ id: 'prj_1', name: 'Primera ronda', client: 'Ferretería Los Andes', currency: 'ARS', hourlyCostDefault: 1000, ...over }) as ProjectMeta

describe('D: exportación de especificaciones', () => {
  function project() {
    const s = setup()
    const { core, p } = s
    const mk = (name: string, cases: number, min: number) => {
      const id = core.processes.create(p.id, { name }).id
      const a = core.processes.get(p.id, id).assessment
      core.processes.saveAssessment(p.id, { ...a, declaredCasesPerMonth: cases, declaredMinutesPerCase: min })
      return id
    }
    const chico = mk('Alta de cliente', 10, 5)
    const grande = mk('Conciliación bancaria', 500, 20)
    const medio = mk('Facturación', 100, 10)
    const sinRec = mk('Sin recomendación', 50, 10)
    const base = { automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], origin: 'manual' as const }
    core.processes.saveCandidate(p.id, { ...base, processId: grande, treatment: 'rule_workflow', reviewState: 'ready' })
    core.processes.saveCandidate(p.id, { ...base, processId: medio, treatment: 'agent_with_human', reviewState: 'rejected' })
    core.processes.saveCandidate(p.id, { ...base, processId: chico, treatment: 'assist_human', reviewState: 'pending' })
    return { ...s, details: core.analysis.details(p.id), meta: core.projects.get(p.id), ids: { chico, grande, medio, sinRec } }
  }
  const now = new Date(2026, 10, 25, 9, 7) // hora local

  it('ordena por ahorro, numera desde 01 y arma manifiesto y LEEME', () => {
    const { details, meta: m, ids } = project()
    const out = buildSpecsExport(m, details, { now, appVersion: '1.2.3' })
    const names = out.files.map((f) => f.name)
    expect(names.slice(0, 4)).toEqual(['01-conciliacion-bancaria.md', '02-facturacion.md', '03-sin-recomendacion.md', '04-alta-de-cliente.md'])
    expect(names.slice(4)).toEqual(['manifiesto.json', 'LEEME.md'])
    expect(out.files[0].content).toContain('Conciliación bancaria')

    const man = JSON.parse(out.files.find((f) => f.name === 'manifiesto.json')!.content)
    expect(man.format).toBe('radar-specs')
    expect(man.version).toBe(1)
    expect(man.app.version).toBe('1.2.3')
    expect(man.project).toEqual({ id: m.id, name: m.name, client: m.client })
    expect(man.exportedAt).toBe(now.toISOString())
    expect(man.files.map((f: { processId: string }) => f.processId)).toEqual([ids.grande, ids.medio, ids.sinRec, ids.chico])
    expect(man.files[0]).toEqual({ file: '01-conciliacion-bancaria.md', processId: ids.grande, process: 'Conciliación bancaria', treatment: 'rule_workflow', reviewState: 'ready' })
    expect(man.files[2].treatment).toBeNull()
    expect(man.files[2].reviewState).toBeNull()
    expect(isSpecsExportFolder(out.files.find((f) => f.name === 'manifiesto.json')!.content)).toBe(true)
  })

  it('el LEEME muestra cliente, diagnóstico y el estado real de cada archivo', () => {
    const { details, meta: m } = project()
    const leeme = buildSpecsExport(m, details, { now, appVersion: '1.2.3' }).files.find((f) => f.name === 'LEEME.md')!.content
    expect(leeme.split('\n')[0]).toContain('Cliente')
    expect(leeme.split('\n')[0]).toContain('Ronda')
    const line = (file: string) => leeme.split('\n').find((l) => l.includes(file))!
    expect(line('01-conciliacion-bancaria.md')).toContain('Estado: Listo para automatizar')
    expect(line('02-facturacion.md')).toContain('Estado: Descartado')
    expect(line('02-facturacion.md')).not.toMatch(/pendiente/i)
    expect(line('03-sin-recomendacion.md')).toContain('Estado: Sin recomendación todavía')
    expect(line('04-alta-de-cliente.md')).toContain('Estado: Pendiente de revisión')
  })

  it('el validado aparece como "Validado"', () => {
    const { core, p, ids } = project()
    core.processes.saveCandidate(p.id, { processId: ids.grande, treatment: 'rule_workflow', automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    const leeme = buildSpecsExport(core.projects.get(p.id), core.analysis.details(p.id), { now, appVersion: '1' }).files.find((f) => f.name === 'LEEME.md')!.content
    expect(leeme.split('\n').find((l) => l.includes('01-conciliacion-bancaria.md'))).toContain('Estado: Validado')
  })

  it('nombre de carpeta: cliente, diagnóstico y fecha local, seguro y acotado', () => {
    expect(specsFolderName(meta(), now)).toBe('especificaciones-ferreteria-los-andes-primera-ronda-2026-11-25-0907')
    const two = specsFolderName(meta({ name: 'Seguimiento' }), now)
    expect(two).not.toBe(specsFolderName(meta(), now))
    const long = specsFolderName(meta({ client: 'Á'.repeat(10) + ' / ' + 'x'.repeat(200), name: 'CON: "pedidos" <*>?| ' + 'y'.repeat(200) }), now)
    expect(long.length).toBeLessThanOrEqual(120)
    expect(long).toMatch(/^[a-z0-9-]+$/)
    expect(long).toMatch(/-2026-11-25-0907$/)
    expect(long).not.toMatch(/--/)
    expect(specsFolderName(meta({ client: '', name: '' }), now)).toBe('especificaciones-diagnostico-2026-11-25-0907')
    expect(specsFolderName(meta({ client: '***', name: 'Ronda 1' }), now)).toBe('especificaciones-ronda-1-2026-11-25-0907')
    expect(specsFolderName(meta({ client: 'Ana', name: 'ana' }), now)).toBe('especificaciones-ana-2026-11-25-0907')
  })

  it('sin procesos: solo manifiesto y LEEME', () => {
    const out = buildSpecsExport(meta(), [] as ProcessDetail[], { now, appVersion: '1' })
    expect(out.files.map((f) => f.name)).toEqual(['manifiesto.json', 'LEEME.md'])
    expect(JSON.parse(out.files[0].content).files).toEqual([])
  })

  it('isSpecsExportFolder nunca lanza y rechaza lo que no es un manifiesto', () => {
    for (const bad of ['', 'nada', 'null', '[]', '{"format":"otro"}', '123', '{"format":["radar-specs"]}']) expect(isSpecsExportFolder(bad)).toBe(false)
    expect(isSpecsExportFolder(undefined as unknown as string)).toBe(false)
    expect(isSpecsExportFolder('{"format":"radar-specs","version":1}')).toBe(true)
  })
})
