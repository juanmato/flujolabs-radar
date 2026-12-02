// Ronda 4 (motor): evaluación confirmada vs. extraída, citas no verificadas y exportación de especificaciones.
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ExtractionProposal, ProcessDetail, ProjectMeta } from '@shared/types'
import {
  assessmentStatus,
  ASSUMED_TAG,
  createCore,
  findQuote,
  isUnverifiedEvidence,
  NOT_ASSESSED_MISSING,
  NOT_CONFIRMED_MISSING,
  processBriefFromDetail,
  ruleCandidate,
  UNCONFIRMED_TAG,
  type Core
} from '../../src/core'
import { QUOTES_VERIFIED_KEY, SCHEMA_VERSION } from '../../src/core/db'
import { buildSpecsExport, isSpecsExportFolder, specsFolderName } from '../../src/core/specsExport'

const TEXT = 'Cargamos los pedidos en el sistema. Lleva unos diez minutos cada uno. Hacemos unos 200 por mes. Uso SAP todo el día.'

let dirs: string[] = []
let cores: Core[] = []
afterEach(() => {
  for (const c of cores) {
    try {
      c.close()
    } catch {
      /* ya cerrado */
    }
  }
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
  cores = []
})

function open(dir?: string) {
  const d = dir ?? mkdtempSync(join(tmpdir(), 'radar-motor-r4-'))
  if (!dir) dirs.push(d)
  const core = createCore(d)
  cores.push(core)
  return { core, dir: d }
}

function closeCore(core: Core): void {
  core.close()
  cores = cores.filter((c) => c !== core)
}

function setup() {
  const { core, dir } = open()
  const p = core.projects.create({ name: 'Ronda', client: 'Cliente', currency: 'ARS', hourlyCostDefault: 1000 })
  const src = core.sources.addText(p.id, { kind: 'interview', name: 'Entrevista', text: TEXT })
  return { core, dir, p, src }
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

/** Cierra el núcleo y devuelve el archivo del proyecto para tocarlo con SQLite directo. */
function rawFile(core: Core, dir: string, projectId: string): string {
  closeCore(core)
  return join(dir, 'projects', `${projectId}.sqlite`)
}

const metaValue = (file: string, key: string): string | undefined => {
  const r = new DatabaseSync(file)
  try {
    return (r.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined)?.value
  } finally {
    r.close()
  }
}

// ---------------------------------------------------------------- B

describe('B (motor): evaluación confirmada vs. datos extraídos', () => {
  it('la versión del esquema es 4 y queda guardada en el archivo', () => {
    expect(SCHEMA_VERSION).toBe('4')
    const { core, dir, p } = setup()
    expect(metaValue(rawFile(core, dir, p.id), 'schema_version')).toBe('4')
  })

  it('un archivo sin la columna confirmed se migra: las filas anteriores quedan confirmadas (idempotente)', () => {
    const { core, dir, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10, ruleBased: 5, judgmentRequired: 1, stability: 5 })] })
    const pid = core.processes.list(p.id)[0].process.id
    expect(core.processes.get(p.id, pid).score.assessed).toBe(false)
    const file = rawFile(core, dir, p.id)
    const raw = new DatabaseSync(file)
    raw.exec('ALTER TABLE process_assessment DROP COLUMN confirmed')
    raw.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    raw.close()
    for (let i = 0; i < 2; i++) {
      const { core: c2 } = open(dir)
      const d = c2.processes.get(p.id, pid)
      expect(d.score.assessed).toBe(true)
      expect(d.assessment.declaredCasesPerMonth).toBe(200)
      closeCore(c2)
      const r = new DatabaseSync(file)
      const cols = (r.prepare('PRAGMA table_info(process_assessment)').all() as { name: string }[]).map((x) => x.name)
      r.close()
      expect(cols.filter((n) => n === 'confirmed')).toHaveLength(1)
      expect(metaValue(file, 'schema_version')).toBe('4')
    }
  })

  it('con fila extraída sin confirmar: "Falta confirmar…" y las escalas dicen "sin confirmar"', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10, ruleBased: 5 })] })
    const s = core.processes.list(p.id)[0].score
    expect(s.assessed).toBe(false)
    expect(s.missing[0]).toBe(NOT_CONFIRMED_MISSING)
    expect(s.missing[0].startsWith('Falta confirmar la evaluación del proceso: ')).toBe(true)
    expect(assessmentStatus(s)).toBe('unconfirmed')
    const line = (label: string) => [...s.potentialBreakdown, ...s.easeBreakdown].find((l) => l.label === label)!.detail
    expect(line('Variabilidad').endsWith(UNCONFIRMED_TAG)).toBe(true)
    expect(line('Criterio humano').endsWith(UNCONFIRMED_TAG)).toBe(true)
    expect(line('Estabilidad del proceso y los sistemas').endsWith(UNCONFIRMED_TAG)).toBe(true)
    // lo que una extracción nunca completa sigue siendo supuesto
    expect(line('Entrada no estructurada').endsWith(ASSUMED_TAG)).toBe(true)
    expect(line('Documentación').endsWith(ASSUMED_TAG)).toBe(true)
    expect(line('Aplicaciones involucradas')).not.toMatch(/supuesto|sin confirmar/)
    // la recomendación por reglas no usa la línea de evaluación como motivo de falta de volumen
    expect(ruleCandidate(core.processes.get(p.id, s.processId)).rationale).not.toContain('Falta confirmar')
  })

  it('sin ninguna fila: falta la evaluación y todo es supuesto; guardada, queda confirmada', () => {
    const { core, p } = setup()
    const proc = core.processes.create(p.id, { name: 'Vacío' })
    const s = core.processes.get(p.id, proc.id).score
    expect(s.missing[0]).toBe(NOT_ASSESSED_MISSING)
    expect(assessmentStatus(s)).toBe('missing')
    for (const l of [...s.potentialBreakdown, ...s.easeBreakdown]) if (l.label !== 'Aplicaciones involucradas') expect(l.detail.endsWith(ASSUMED_TAG)).toBe(true)
    core.processes.saveAssessment(p.id, core.processes.get(p.id, proc.id).assessment)
    expect(assessmentStatus(core.processes.get(p.id, proc.id).score)).toBe('confirmed')
  })

  it('confirmar sin cambios lo extraído no anula una revisión validada; un cambio real sí', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ casesPerMonth: 200, minutesPerCase: 10, ruleBased: 4 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.processes.saveCandidate(p.id, { processId: pid, treatment: 'rule_workflow', automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    core.processes.saveAssessment(p.id, core.processes.get(p.id, pid).assessment)
    const d = core.processes.get(p.id, pid)
    expect(d.score.assessed).toBe(true)
    expect(d.candidate!.reviewState).toBe('validated')
    expect(d.candidate!.assumptions).not.toMatch(/Revisión anulada/)
    core.processes.saveAssessment(p.id, { ...d.assessment, ruleBased: 2 })
    expect(core.processes.get(p.id, pid).candidate!.reviewState).toBe('pending')
  })

  it('sin confirmar, una extracción posterior actualiza las escalas que trae; confirmada, no', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ ruleBased: 5 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 1, judgmentRequired: 5 })] })
    let a = core.processes.get(p.id, pid).assessment
    expect(a.ruleBased).toBe(1)
    expect(a.judgmentRequired).toBe(5)
    expect(a.stability).toBe(3) // nula: no toca nada
    expect(core.processes.get(p.id, pid).score.assessed).toBe(false)
    core.processes.saveAssessment(p.id, a)
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 4, judgmentRequired: 2 })] })
    a = core.processes.get(p.id, pid).assessment
    expect(a.ruleBased).toBe(1)
    expect(a.judgmentRequired).toBe(5)
  })

  it('reaplicar las mismas escalas sobre una fila sin confirmar no anula la revisión', () => {
    const { core, p, src } = setup()
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ ruleBased: 5 })] })
    const pid = core.processes.list(p.id)[0].process.id
    core.processes.saveCandidate(p.id, { processId: pid, treatment: 'rule_workflow', automatableShare: 0.5, rationale: 'r', assumptions: '', evidenceIds: [], reviewState: 'validated', origin: 'manual' })
    core.extraction.apply(p.id, { sourceId: src.id, processes: [ep({ matchProcessId: pid, ruleBased: 5 })] })
    expect(core.processes.get(p.id, pid).candidate!.reviewState).toBe('validated')
  })
})

// ---------------------------------------------------------------- C

describe('C (motor): findQuote', () => {
  it('tolera Unicode descompuesto e incluye el acento de la última letra', () => {
    const nfd = 'Es un café rico'.normalize('NFD')
    expect(findQuote(nfd, 'es un café')).toBe('Es un café'.normalize('NFD'))
    expect(findQuote(nfd, 'es un café')!.normalize('NFC')).toBe('Es un café')
    expect(findQuote('Es un café rico', 'ES UN CAFE'.normalize('NFD'))).toBe('Es un café')
  })
  it('acepta citas cortas desde 5 caracteres normalizados', () => {
    expect(findQuote('Uso SAP todo el dia', 'Uso SAP')).toBe('Uso SAP')
    expect(findQuote('Uso SAP todo el dia', 'SAP')).toBeNull()
  })
  it('conserva la puntuación final si está en el texto y la tolera si no', () => {
    expect(findQuote('Lo hago yo. Siempre.', 'lo hago yo.')).toBe('Lo hago yo.')
    expect(findQuote('Lo hago yo siempre', 'lo hago yo!')).toBe('Lo hago yo')
    expect(findQuote('Lo hago yo', 'no está')).toBeNull()
  })
})

describe('C (motor): citas no verificadas', () => {
  const FAKE_STEP = 'Lo mando todo por mail siempre.'
  const FAKE_GEN = 'Nunca hubo un error en diez años.'
  function withFakes() {
    const ctx = setup()
    ctx.core.extraction.apply(ctx.p.id, {
      sourceId: ctx.src.id,
      processes: [
        ep({
          quotes: ['Hacemos unos 200 por mes', FAKE_GEN],
          steps: [
            { activity: 'Cargar', role: '', application: '', declaredMinutes: null, rule: '', quote: 'Cargamos los pedidos en el sistema.' },
            { activity: 'Avisar', role: '', application: '', declaredMinutes: null, rule: '', quote: FAKE_STEP }
          ]
        })
      ]
    })
    const pid = ctx.core.processes.list(ctx.p.id)[0].process.id
    return { ...ctx, pid }
  }

  it('el helper reconoce las dos formas de ref', () => {
    expect(isUnverifiedEvidence({ ref: 'process:x#cita no verificada' })).toBe(true)
    expect(isUnverifiedEvidence({ ref: 'process:x#paso 2 · cita no verificada' })).toBe(true)
    expect(isUnverifiedEvidence({ ref: 'process:x#paso 2' })).toBe(false)
    expect(isUnverifiedEvidence(null)).toBe(false)
  })

  it('saveSteps conserva las citas generales no verificadas y borra las de pasos quitados', () => {
    const { core, p, pid } = withFakes()
    const d = core.processes.get(p.id, pid)
    expect(d.evidence.filter(isUnverifiedEvidence).map((e) => e.quote).sort()).toEqual([FAKE_STEP, FAKE_GEN].sort())
    const stepFake = d.evidence.find((e) => e.quote === FAKE_STEP)!
    expect(stepFake.ref).toBe(`process:${pid}#paso 2 · cita no verificada`)
    core.processes.saveSteps(p.id, pid, [d.steps[0]])
    const d2 = core.processes.get(p.id, pid)
    expect(d2.evidence.find((e) => e.quote === FAKE_GEN)?.ref).toBe(`process:${pid}#cita no verificada`)
    expect(core.db(p.id).prepare('SELECT 1 AS x FROM evidence WHERE id = ?').get(stepFake.id)).toBeUndefined()
  })

  it('borrar el proceso borra las dos formas de cita no verificada', () => {
    const { core, p, pid } = withFakes()
    core.processes.remove(p.id, pid)
    const n = core.db(p.id).prepare("SELECT COUNT(*) AS n FROM evidence WHERE ref LIKE 'process:%'").get() as { n: number }
    expect(Number(n.n)).toBe(0)
  })

  it('reaplicar la misma propuesta no duplica las citas generales (verificadas o no)', () => {
    const { core, p, src, pid } = withFakes()
    const again = { sourceId: src.id, processes: [ep({ matchProcessId: pid, quotes: ['Hacemos unos 200 por mes', FAKE_GEN] })] }
    core.extraction.apply(p.id, again)
    core.extraction.apply(p.id, again)
    const ev = core.processes.get(p.id, pid).evidence
    expect(ev.filter((e) => e.quote === FAKE_GEN)).toHaveLength(1)
    expect(ev.filter((e) => /200 por mes/.test(e.quote))).toHaveLength(1)
  })

  it('la ficha para la IA no muestra ids de citas no verificadas, ni en pasos ni en evidencias', () => {
    const { core, p, pid } = withFakes()
    const d = core.processes.get(p.id, pid)
    const brief = processBriefFromDetail(d)
    for (const e of d.evidence.filter(isUnverifiedEvidence)) expect(brief).not.toContain(e.id)
    expect(brief).toMatch(/2\. Avisar.*\(cita sin verificar\)/)
    const real = d.evidence.find((e) => /Cargamos/.test(e.quote))!
    expect(brief).toContain(`[${real.id}]`)
    expect(core.brief.process(p.id, pid)).not.toContain(d.evidence.find((e) => e.quote === FAKE_STEP)!.id)
  })

  it('la recomendación por reglas nunca vincula citas no verificadas', () => {
    const { core, p, pid } = withFakes()
    const d = core.processes.get(p.id, pid)
    const c = ruleCandidate(d)
    expect(c.evidenceIds.length).toBeGreaterThan(0)
    const bad = new Set(d.evidence.filter(isUnverifiedEvidence).map((e) => e.id))
    for (const id of c.evidenceIds) expect(bad.has(id)).toBe(false)
    const saved = core.analysis.suggestByRules(p.id, true)[0]
    for (const id of saved.evidenceIds) expect(bad.has(id)).toBe(false)
  })

  it('migración: re-verifica las citas viejas una sola vez, con el formato de ref correcto', () => {
    const { core, dir, p, src } = setup()
    const proc = core.processes.create(p.id, { name: 'Viejo' })
    const file = rawFile(core, dir, p.id)
    const raw = new DatabaseSync(file)
    const ins = raw.prepare('INSERT INTO evidence(id, source_id, source_type, ref, quote, confidence) VALUES (?,?,?,?,?,?)')
    ins.run('ev_ok', src.id, 'interview', `process:${proc.id}`, 'Hacemos unos 200 por mes', 0.5)
    ins.run('ev_gen', src.id, 'interview', `process:${proc.id}`, 'Esto no lo dijo nadie nunca.', 0.5)
    ins.run('ev_step', src.id, 'interview', `process:${proc.id}#paso 1`, 'Tampoco esto se dijo.', 0.5)
    raw
      .prepare("INSERT INTO process_step_declared(id, process_id, step_order, activity, role, application, declared_minutes, rule, evidence_id) VALUES ('st1', ?, 1, 'Paso', '', '', NULL, '', 'ev_step')")
      .run(proc.id)
    raw.prepare('DELETE FROM meta WHERE key = ?').run(QUOTES_VERIFIED_KEY)
    raw.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'")
    raw.close()

    for (let i = 0; i < 2; i++) {
      const { core: c2 } = open(dir)
      const d = c2.processes.get(p.id, proc.id)
      expect(d.evidence.filter(isUnverifiedEvidence).map((e) => e.id).sort()).toEqual(['ev_gen', 'ev_step'])
      closeCore(c2)
      const r = new DatabaseSync(file)
      const rows = Object.fromEntries(
        (r.prepare("SELECT id, ref, confidence FROM evidence WHERE id IN ('ev_ok','ev_gen','ev_step')").all() as { id: string; ref: string; confidence: number }[]).map((x) => [
          x.id,
          { ref: x.ref, confidence: x.confidence }
        ])
      )
      r.close()
      expect(rows.ev_ok).toEqual({ ref: `process:${proc.id}`, confidence: 0.5 })
      expect(rows.ev_gen).toEqual({ ref: `process:${proc.id}#cita no verificada`, confidence: 0.2 })
      expect(rows.ev_step).toEqual({ ref: `process:${proc.id}#paso 1 · cita no verificada`, confidence: 0.2 })
      expect(metaValue(file, QUOTES_VERIFIED_KEY)).toBe('1')
    }
  })

  it('un proyecto nuevo queda marcado como verificado y no toca la evidencia de la demo', () => {
    const { core } = open()
    const demo = core.projects.createDemo()
    const refs = core.analysis.details(demo.id).flatMap((d) => d.evidence.map((e) => e.ref))
    expect(refs.some((r) => /cita no verificada/.test(r))).toBe(false)
    const v = core.db(demo.id).prepare('SELECT value FROM meta WHERE key = ?').get(QUOTES_VERIFIED_KEY) as { value: string } | undefined
    expect(v?.value).toBe('1')
  })
})

// ---------------------------------------------------------------- D

const project = {
  id: 'prj_1',
  name: 'Diagnóstico inicial',
  client: 'Ferretería Los Andes',
  currency: 'ARS',
  hourlyCostDefault: 1000
} as ProjectMeta

function detail(id: string, name: string, benefit: number | null, cand: ProcessDetail['candidate']): ProcessDetail {
  return {
    process: { id, name, description: '', owner: '', createdAt: '2026-01-01T00:00:00Z' },
    nSteps: 0,
    metrics: {} as ProcessDetail['metrics'],
    score: { benefitHoursYear: benefit } as ProcessDetail['score'],
    candidate: cand,
    steps: [],
    assessment: {} as ProcessDetail['assessment'],
    evidence: []
  }
}
const cand = (processId: string, reviewState: 'pending' | 'validated' | 'ready' | 'rejected'): NonNullable<ProcessDetail['candidate']> => ({
  processId,
  treatment: 'rule_workflow',
  automatableShare: 0.5,
  rationale: '',
  assumptions: '',
  evidenceIds: [],
  reviewState,
  origin: 'manual',
  updatedAt: ''
})

describe('D (motor): exportación de especificaciones', () => {
  const now = new Date(2026, 10, 25, 9, 5) // hora local: el nombre no depende de la zona horaria
  const details = [
    detail('p_a', 'Alta de cliente', 10, cand('p_a', 'pending')),
    detail('p_b', 'Facturación', 500, cand('p_b', 'validated')),
    detail('p_c', 'Cobranzas', 200, cand('p_c', 'rejected')),
    detail('p_d', 'Compras', null, null),
    detail('p_e', 'Stock', 300, cand('p_e', 'ready'))
  ]

  it('nombre de carpeta con cliente, diagnóstico y fecha local, seguro y acotado', () => {
    expect(specsFolderName(project, now)).toBe('especificaciones-ferreteria-los-andes-diagnostico-inicial-2026-11-25-0905')
    const long = specsFolderName({ name: 'N'.repeat(300) + ': / \\ * ? " < > |', client: 'Cliente: <raro> / '.repeat(20) }, now)
    expect(long.length).toBeLessThanOrEqual(120)
    expect(long).toMatch(/^[a-z0-9-]+$/)
    expect(long).not.toMatch(/--/)
    expect(long.endsWith('-2026-11-25-0905')).toBe(true)
    expect(specsFolderName({ name: '', client: '' }, now)).toBe('especificaciones-diagnostico-2026-11-25-0905')
    expect(specsFolderName({ name: '¿¿??', client: 'Ñandú' }, now)).toBe('especificaciones-nandu-2026-11-25-0905')
    expect(specsFolderName({ name: 'Acme', client: 'ACME' }, now)).toBe('especificaciones-acme-2026-11-25-0905')
    expect(buildSpecsExport(project, details, { now, appVersion: '1' }).folderName).toBe(specsFolderName(project, now))
  })

  it('un archivo por proceso ordenado por ahorro, más manifiesto y LEEME', () => {
    const out = buildSpecsExport(project, details, { now, appVersion: '1.2.3' })
    const names = out.files.map((f) => f.name)
    expect(names).toEqual(['01-facturacion.md', '02-stock.md', '03-cobranzas.md', '04-alta-de-cliente.md', '05-compras.md', 'manifiesto.json', 'LEEME.md'])
    expect(new Set(names).size).toBe(names.length)
    for (const n of names) expect(n).toMatch(/^[A-Za-z0-9._-]+$/)
    expect(out.files[0].content).toContain('Facturación')
  })

  it('procesos con el mismo nombre no pisan archivos', () => {
    const out = buildSpecsExport(project, [detail('x1', 'Igual', 2, null), detail('x2', 'Igual', 1, null)], { now, appVersion: '' })
    expect(out.files.map((f) => f.name).slice(0, 2)).toEqual(['01-igual.md', '02-igual.md'])
  })

  it('manifiesto con formato, versión, app, proyecto, fecha y estados reales', () => {
    const out = buildSpecsExport(project, details, { now, appVersion: '1.2.3' })
    const text = out.files.find((f) => f.name === 'manifiesto.json')!.content
    const m = JSON.parse(text)
    expect(m.format).toBe('radar-specs')
    expect(m.version).toBe(1)
    expect(m.app).toEqual({ name: 'Radar de Procesos', version: '1.2.3' })
    expect(m.project).toEqual({ id: 'prj_1', name: 'Diagnóstico inicial', client: 'Ferretería Los Andes' })
    expect(m.exportedAt).toBe(now.toISOString())
    expect(m.files.map((f: { processId: string }) => f.processId)).toEqual(['p_b', 'p_e', 'p_c', 'p_a', 'p_d'])
    expect(m.files[0]).toEqual({ file: '01-facturacion.md', processId: 'p_b', process: 'Facturación', treatment: 'rule_workflow', reviewState: 'validated' })
    expect(m.files[4]).toEqual({ file: '05-compras.md', processId: 'p_d', process: 'Compras', treatment: null, reviewState: null })
    expect(isSpecsExportFolder(text)).toBe(true)
  })

  it('LEEME con título de cliente y diagnóstico, y el estado real de cada archivo', () => {
    const out = buildSpecsExport(project, details, { now, appVersion: '1.2.3' })
    const md = out.files.find((f) => f.name === 'LEEME.md')!.content
    const title = md.split('\n')[0]
    expect(title).toContain('Ferretería Los Andes')
    expect(title).toContain('Diagnóstico inicial')
    const line = (file: string) => md.split('\n').find((l) => l.includes(`\`${file}\``))!
    expect(line('01-facturacion.md')).toContain('Estado: Validado')
    expect(line('02-stock.md')).toContain('Estado: Listo para automatizar')
    expect(line('03-cobranzas.md')).toContain('Estado: Descartado')
    expect(line('03-cobranzas.md')).not.toMatch(/pendiente/i)
    expect(line('04-alta-de-cliente.md')).toContain('Estado: Pendiente de revisión')
    expect(line('05-compras.md')).toContain('Estado: Sin recomendación todavía')
  })

  it('sin procesos: solo manifiesto y LEEME', () => {
    const out = buildSpecsExport(project, [], { now, appVersion: '' })
    expect(out.files.map((f) => f.name)).toEqual(['manifiesto.json', 'LEEME.md'])
    expect(JSON.parse(out.files[0].content).files).toEqual([])
  })

  it('isSpecsExportFolder no lanza con basura', () => {
    for (const t of ['', 'no es json', 'null', '[]', '"radar-specs"', '{"format":"otra"}', '{}', '[{"format":"radar-specs"}]']) expect(isSpecsExportFolder(t)).toBe(false)
    expect(isSpecsExportFolder(undefined as unknown as string)).toBe(false)
    expect(isSpecsExportFolder('{"format":"radar-specs","version":1}')).toBe(true)
  })
})
