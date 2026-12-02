// Pruebas de los defectos corregidos en el motor (cada bloque nombra el número de la revisión).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import type { Core } from '../../src/core'
import { caseAliasKey, parseCsvText, parseDate, ruleCandidate } from '../../src/core'
import { openDb } from '../../src/core/db'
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

const count = (sql: string, ...p: string[]): number => Number((core.db(pid).prepare(sql).get(...p) as { n: number }).n)

async function importText(name: string, text: string, target: { processId?: string; newProcessName?: string }, dateOrder?: 'dmy' | 'mdy') {
  const prev = await core.sources.previewTable(writeFile(dir, name, text))
  return core.sources.importLog(pid, {
    token: prev.token,
    mapping: { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha', durationMinutes: 'Minutos' } as never,
    ...(dateOrder ? { dateOrder } : {}),
    ...target
  })
}

describe('#0 identificadores de caso', () => {
  it('conserva el separador entre dígitos y sigue uniendo variantes de escritura', () => {
    expect(caseAliasKey('10-1')).toBe('10-1')
    expect(caseAliasKey('101')).toBe('101')
    expect(caseAliasKey('1-01')).toBe('1-01')
    expect(caseAliasKey('10.1')).toBe(caseAliasKey('10/1'))
    expect(caseAliasKey('CLI-1001')).toBe('cli1001')
    expect(caseAliasKey('cli 1001')).toBe('cli1001')
    expect(caseAliasKey('Clí1001')).toBe('cli1001')
  })

  it('casos "10-1", "101" y "1-01" se importan como casos distintos', async () => {
    const csv =
      'Caso,Actividad,Fecha,Minutos\n' +
      ['10-1', '101', '1-01', '20-2'].flatMap((c, i) => [`${c},Alta,0${i + 1}/04/2026 09:00,5`, `${c},Cierre,0${i + 1}/04/2026 10:00,5`]).join('\n')
    const r = await importText('ids.csv', csv, { newProcessName: 'Pedidos' })
    expect(r.events).toBe(8)
    expect(r.cases).toBe(4)
    const d = core.processes.get(pid, r.processIds[0])
    expect(d.metrics.minutesPerCaseLog).toBeCloseTo(10, 6)
    expect(d.metrics.variants.map((v) => v.variant)).toEqual(['Alta → Cierre'])
  })

  it('al abrir una base vieja recalcula la clave de alias de los casos (idempotente)', () => {
    const file = join(dir, 'vieja.sqlite')
    let db = openDb(file)
    db.prepare("INSERT INTO object(ocel_id, ocel_type, label, rea_role, process_id) VALUES ('case_a', 'case', '10-1', 'other', NULL)").run()
    db.prepare("INSERT INTO object(ocel_id, ocel_type, label, rea_role, process_id) VALUES ('case_b', 'case', 'CLI-1001', 'other', NULL)").run()
    db.prepare("INSERT INTO object(ocel_id, ocel_type, label, rea_role, process_id) VALUES ('per_a', 'person', 'Ana 1-2', 'agent', NULL)").run()
    db.prepare("INSERT INTO object_alias(alias_norm, ocel_type, scope, ocel_id) VALUES ('101', 'case', 'p1', 'case_a')").run()
    db.prepare("INSERT INTO object_alias(alias_norm, ocel_type, scope, ocel_id) VALUES ('cli1001', 'case', 'p1', 'case_b')").run()
    db.prepare("INSERT INTO object_alias(alias_norm, ocel_type, scope, ocel_id) VALUES ('ana12', 'person', '', 'per_a')").run()
    // base marcada como v2 por una versión anterior que no recalculaba
    db.prepare("UPDATE meta SET value = '2' WHERE key = 'schema_version'").run()
    db.close()

    for (let i = 0; i < 2; i++) {
      db = openDb(file)
      const rows = db.prepare('SELECT alias_norm AS k, ocel_id AS id FROM object_alias ORDER BY ocel_id').all() as { k: string; id: string }[]
      expect(rows).toEqual([
        { k: '10-1', id: 'case_a' },
        { k: 'cli1001', id: 'case_b' },
        { k: 'ana12', id: 'per_a' }
      ])
      expect((db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('4')
      db.close()
    }
  })
})

describe('#1 reimportar', () => {
  const CSV = 'Caso,Actividad,Fecha,Minutos\nA1,Alta,01/04/2026 09:00,10\nA1,Cierre,01/04/2026 10:00,10\nA2,Alta,02/04/2026 09:00,10\n'

  it('el mismo registro dos veces no duplica eventos ni deja una fuente vacía', async () => {
    const r1 = await importText('log.csv', CSV, { newProcessName: 'Alta' })
    const processId = r1.processIds[0]
    expect(r1.events).toBe(3)
    await expect(importText('log.csv', CSV, { processId })).rejects.toThrow(/ya estaban importadas/)
    expect(core.sources.list(pid)).toHaveLength(1)
    expect(count('SELECT COUNT(*) AS n FROM event')).toBe(3)
    const m = core.processes.get(pid, processId).metrics
    expect(m.nCasesLog).toBe(2)
    // C5: con menos de 3 casos completos no se mide el tiempo por caso con el registro
    expect(m.minutesPerCaseLog).toBeNull()
  })

  it('un registro que se solapa importa solo lo nuevo y avisa cuántas filas omitió', async () => {
    const r1 = await importText('marzo.csv', CSV, { newProcessName: 'Alta' })
    const overlap = 'Caso,Actividad,Fecha,Minutos\nA2,Alta,02/04/2026 09:00,10\nA2,Cierre,02/04/2026 11:00,10\nA3,Alta,03/04/2026 09:00,10\n'
    const r2 = await importText('abril.csv', overlap, { processId: r1.processIds[0] })
    expect(r2.events).toBe(2)
    expect(r2.warnings.some((w) => /1 fila\(s\) ya estaban importadas/.test(w))).toBe(true)
    expect(count('SELECT COUNT(*) AS n FROM event')).toBe(5)
  })

  it('una actividad repetida dentro del mismo archivo se conserva', async () => {
    const rep = 'Caso,Actividad,Fecha,Minutos\nB1,Revisar,01/04/2026,5\nB1,Revisar,01/04/2026,5\nB2,Revisar,01/04/2026,5\n'
    const r = await importText('rep.csv', rep, { newProcessName: 'Revisión' })
    expect(r.events).toBe(3)
    expect(r.warnings.some((w) => /ya estaban importadas/.test(w))).toBe(false)
  })

  it('la vista previa se gasta después de importar bien, pero no si la importación falló', async () => {
    const prev = await core.sources.previewTable(writeFile(dir, 'x.csv', CSV))
    const mapping = { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha' } as never
    expect(() => core.sources.importLog(pid, { token: prev.token, mapping: { caseId: 'Caso', activity: 'Nada', timestamp: 'Fecha' } as never, newProcessName: 'P' })).toThrow(/no está en el archivo/)
    expect(core.sources.importLog(pid, { token: prev.token, mapping, newProcessName: 'P' }).events).toBe(3)
    expect(() => core.sources.importLog(pid, { token: prev.token, mapping, newProcessName: 'P' })).toThrow(/vista previa/)
  })

  it('ActivityWatch: reimportar la misma exportación no duplica las horas por aplicación', () => {
    const aw = {
      buckets: {
        'aw-watcher-window_pc': {
          type: 'currentwindow',
          hostname: 'pc-ana',
          events: [
            { timestamp: '2026-05-01T12:00:00Z', duration: 600, data: { app: 'Excel' } },
            { timestamp: '2026-05-01T12:10:00Z', duration: 300, data: { app: 'Chrome' } }
          ]
        }
      }
    }
    expect(core.sources.importActivityWatch(pid, writeFile(dir, 'aw.json', aw)).events).toBe(2)
    expect(() => core.sources.importActivityWatch(pid, writeFile(dir, 'aw.json', aw))).toThrow(/ya estaban importados/)
    expect(core.sources.list(pid)).toHaveLength(1)
    const more = structuredClone(aw)
    more.buckets['aw-watcher-window_pc'].events.push({ timestamp: '2026-05-01T12:20:00Z', duration: 60, data: { app: 'Word' } })
    const r = core.sources.importActivityWatch(pid, writeFile(dir, 'aw2.json', more))
    expect(r.events).toBe(1)
    expect(r.warnings.some((w) => /2 uso\(s\) de aplicaciones ya estaban importados/.test(w))).toBe(true)
    const usage = Object.fromEntries(core.analysis.overview(pid).appUsage.map((a) => [a.application, a.activeHours * 3600]))
    expect(usage).toEqual({ Excel: 600, Chrome: 300, Word: 60 })
  })
})

describe('#2 extracción sobre un proceso existente', () => {
  it('agrega solo los pasos nuevos, completa volumen vacío y no pisa la evaluación', () => {
    const src = core.sources.addText(pid, { kind: 'interview', name: 'Segunda', text: 'texto' })
    const p = core.processes.create(pid, { name: 'Facturación' })
    core.processes.saveSteps(pid, p.id, [
      { activity: 'Recibir pedido', role: 'ventas', application: 'Mail', declaredMinutes: 5, rule: 'si falta CUIT, pedirlo', evidenceId: null },
      { activity: 'Emitir factura', role: '', application: 'Tango', declaredMinutes: 8, rule: '', evidenceId: null }
    ])
    const a = core.processes.get(pid, p.id).assessment
    core.processes.saveAssessment(pid, { ...a, ruleBased: 2, declaredCasesPerMonth: 100, notes: 'Notas del analista' })

    const r = core.extraction.apply(pid, {
      sourceId: src.id,
      processes: [
        {
          name: 'Facturación',
          description: 'otra',
          owner: '',
          matchProcessId: p.id,
          steps: [
            { activity: 'emitir  factura', role: 'x', application: 'Otra', declaredMinutes: 99, rule: '', quote: '' },
            { activity: 'Enviar al cliente', role: '', application: 'Mail', declaredMinutes: 2, rule: '', quote: 'Lo mando por mail.' }
          ],
          casesPerMonth: 300,
          minutesPerCase: 15,
          peopleCount: 2,
          ruleBased: 5,
          judgmentRequired: 1,
          stability: 5,
          painPoints: 'Se traba con los CUIT',
          quotes: []
        }
      ]
    })
    expect(r).toEqual({ created: 0, updated: 1 })
    const d = core.processes.get(pid, p.id)
    expect(d.steps.map((s) => [s.activity, s.declaredMinutes])).toEqual([
      ['Recibir pedido', 5],
      ['Emitir factura', 8],
      ['Enviar al cliente', 2]
    ])
    expect(d.steps[0].rule).toBe('si falta CUIT, pedirlo')
    expect(d.assessment.declaredCasesPerMonth).toBe(100) // tenía dato: no se pisa
    expect(d.assessment.declaredMinutesPerCase).toBe(15) // estaba vacío: se completa
    expect(d.assessment.peopleCount).toBe(2)
    expect(d.assessment.ruleBased).toBe(2) // ya había evaluación guardada
    expect(d.assessment.notes).toBe('Notas del analista\nSe traba con los CUIT')
    // La cita no está en el texto de la fuente de este test: se guarda marcada como no verificada (ver codex2.test.ts).
    expect(d.evidence.find((e) => e.quote === 'Lo mando por mail.')?.ref).toBe(`process:${p.id}#paso 3 · cita no verificada`)
  })

  it('en un proceso sin evaluación guardada sí escribe las escalas', () => {
    const src = core.sources.addText(pid, { kind: 'interview', name: 'E', text: 'texto' })
    const p = core.processes.create(pid, { name: 'Cobranzas' })
    core.extraction.apply(pid, {
      sourceId: src.id,
      processes: [{ name: '', description: '', owner: '', matchProcessId: p.id, steps: [], casesPerMonth: null, minutesPerCase: null, peopleCount: null, ruleBased: 5, judgmentRequired: 1, stability: 4, painPoints: '', quotes: [] }]
    })
    const a = core.processes.get(pid, p.id).assessment
    expect([a.ruleBased, a.judgmentRequired, a.stability]).toEqual([5, 1, 4])
  })
})

describe('#3 y #30 variantes con pocos casos', () => {
  it('grabaciones sin pasos no cuentan como "camino más común"', () => {
    const recs = [1, 2, 3, 4].map((i) => guided(`r${i}`, `2026-04-2${i}T13:00:00.000Z`, { processName: 'Cobranzas', caseId: `C${i}`, segmentsOnly: [{ app: 'Excel', min: 5 }] }))
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', recs))])
    const d = core.processes.get(pid, r.processIds[0])
    expect(d.metrics.nCasesScreen).toBe(4)
    expect(d.metrics.topVariantShare).toBeNull()
    expect(d.metrics.nVariants).toBe(0)
    expect(d.metrics.variants).toEqual([])
  })

  it('con menos de 3 casos observados no se mide el camino más común', () => {
    const recs = [1, 2].map((i) => guided(`r${i}`, `2026-04-2${i}T13:00:00.000Z`, { processName: 'Cobranzas', caseId: `C${i}`, steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] }))
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', recs))])
    const d = core.processes.get(pid, r.processIds[0])
    expect(d.metrics.topVariantShare).toBeNull()
    expect(d.metrics.variants).toHaveLength(1) // se sigue mostrando lo observado
    expect(core.brief.process(pid, d.process.id)).toMatch(/menos de 3 casos/)
  })

  it('automatableShare: potencial si no se midieron caminos, tope en el potencial y null si no se automatiza', () => {
    const p = core.processes.create(pid, { name: 'Grande' })
    const a = core.processes.get(pid, p.id).assessment
    core.processes.saveAssessment(pid, { ...a, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, structuredInputShare: 0.9, judgmentRequired: 1, ruleBased: 5 })
    const d = core.processes.get(pid, p.id)
    const c = ruleCandidate(d)
    expect(c.treatment).toBe('rule_workflow')
    expect(c.automatableShare).toBeCloseTo(d.score.potential, 9)
    const measured = ruleCandidate({ ...d, metrics: { ...d.metrics, topVariantShare: 1, nVariants: 1 } })
    expect(measured.automatableShare).toBeCloseTo(Math.min(1, d.score.potential), 9)
    const lower = ruleCandidate({ ...d, metrics: { ...d.metrics, topVariantShare: 0.55, nVariants: 3 } })
    expect(lower.automatableShare).toBeCloseTo(Math.min(0.55, d.score.potential), 9)
    const waiting = ruleCandidate({ ...d, assessment: { ...d.assessment, majorChangePlanned: true } })
    expect(waiting.treatment).toBe('keep_human')
    expect(waiting.automatableShare).toBeNull()
    const noData = ruleCandidate({ ...d, score: { ...d.score, recommendation: 'sin_datos' } })
    expect(noData.treatment).toBe('need_more_info')
    expect(noData.automatableShare).toBeNull()
  })
})

describe('#29 reglas coherentes con el puntaje', () => {
  it('un proceso "diferir" no recibe una propuesta de automatización', () => {
    const p = core.processes.create(pid, { name: 'Grande' })
    const a = core.processes.get(pid, p.id).assessment
    core.processes.saveAssessment(pid, { ...a, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, structuredInputShare: 0.9, judgmentRequired: 1, ruleBased: 5 })
    const d = core.processes.get(pid, p.id)
    expect((d.score.benefitHoursYear ?? 0) >= 20).toBe(true)
    const c = ruleCandidate({ ...d, score: { ...d.score, recommendation: 'diferir' } })
    expect(c.treatment).toBe('keep_human')
    expect(c.rationale).toMatch(/umbrales/)
    expect(c.automatableShare).toBeNull()
  })
})

describe('#4 orden día/mes', () => {
  it('un archivo mm/dd con día/mes elegido se importa entero como mm/dd y avisa', async () => {
    const csv = 'Caso,Actividad,Fecha,Minutos\nA,Alta,01/05/2024 09:00,1\nA,Cierre,01/13/2024 09:00,1\nB,Alta,02/20/2024 09:00,1\n'
    const r = await importText('us.csv', csv, { newProcessName: 'P' }, 'dmy')
    expect(r.events).toBe(3)
    expect(r.warnings.some((w) => /mes\/día\/año/.test(w))).toBe(true)
    const times = (core.db(pid).prepare('SELECT ocel_time AS t FROM event ORDER BY ocel_time').all() as { t: string }[]).map((x) => x.t.slice(0, 10))
    expect(times).toEqual(['2024-01-05', '2024-01-13', '2024-02-20'])
  })

  it('un archivo que mezcla los dos órdenes usa el elegido y omite las filas que lo contradicen', async () => {
    const csv = 'Caso,Actividad,Fecha,Minutos\nA,Alta,13/01/2024,1\nA,Cierre,01/13/2024,1\nB,Alta,05/01/2024,1\n'
    const r = await importText('mix.csv', csv, { newProcessName: 'P' }, 'dmy')
    expect(r.events).toBe(2)
    expect(r.skippedRows).toBe(1)
    expect(r.warnings.some((w) => /no coincide con el orden día\/mes\/año/.test(w))).toBe(true)
  })

  it('parseDate en modo estricto no invierte el orden', () => {
    expect(parseDate('01/13/2024', 'dmy', true)).toBeNull()
    expect(parseDate('13/01/2024', 'mdy', true)).toBeNull()
    expect(parseDate('13/01/2024', 'dmy', true)?.slice(0, 10)).toBe('2024-01-13')
    expect(parseDate('01/13/2024', 'dmy')?.slice(0, 10)).toBe('2024-01-13')
  })
})

describe('#5 y #6 registros grandes', () => {
  it('un CSV de 150.000 filas se lee sin desbordar la pila', () => {
    const lines = ['Caso,Actividad,Fecha']
    for (let i = 0; i < 150000; i++) lines.push(`C${i},Alta,01/04/2026`)
    const t = parseCsvText('grande.csv', lines.join('\n'))
    expect(t.rows).toHaveLength(150000)
    expect(t.headers).toEqual(['Caso', 'Actividad', 'Fecha'])
  })

  it('la base tiene índice por objeto en object_alias', () => {
    expect(count("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'index' AND name = 'ix_alias_object'")).toBe(1)
  })
})

describe('#8 permiso de IA al importar un proyecto', () => {
  it('importFrom deja aiOptIn en false', () => {
    core.projects.update(pid, { aiOptIn: true })
    const dest = join(dir, 'copia.radar.sqlite')
    core.projects.exportTo(pid, dest)
    const imported = core.projects.importFrom(dest)
    expect(imported.aiOptIn).toBe(false)
    expect(core.projects.get(imported.id).aiOptIn).toBe(false)
  })
})

describe('#10 ficha para la IA', () => {
  it('no lleva el alias del colaborador ni sus notas; sí cantidades', () => {
    const rec = guided('r1', '2026-04-21T13:00:00.000Z', { processName: 'Cobranzas', caseId: 'X1', steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] })
    rec.notes = [{ at: '2026-04-21T13:01:00.000Z', text: 'el cliente Gómez siempre paga tarde' }] as never
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'Ana Pérez.radarcap', capture('Ana Pérez', [rec]))])
    const processId = r.processIds[0]
    // evidencia y descripción guardadas con el formato viejo (proyectos anteriores)
    core.db(pid).prepare("UPDATE evidence SET quote = 'Ana Pérez grabó «Cobranzas», caso X1: 1 pasos, 4 min activos. Notas: el cliente Gómez siempre paga tarde'").run()
    core.processes.update(pid, processId, { description: 'Creado al importar grabaciones de Ana Pérez' })
    const md = core.brief.process(pid, processId)
    expect(md).not.toMatch(/Ana|Pérez|Gómez|paga tarde/)
    expect(md).toMatch(/Personas: 1/)
    expect(md).toMatch(/1 pasos marcados/)
    const pj = core.brief.project(pid)
    expect(pj).not.toMatch(/Ana|Pérez/)
  })

  it('la cita de una fila de registro no lleva el usuario', async () => {
    // la persona ya existe con otra grafía (de otra fuente): igual se reconoce
    const csv0 = 'Caso,Actividad,Fecha,Minutos,Usuario\nZ9,Alta,01/03/2026 09:00,10,beto ruiz\n'
    const prev0 = await core.sources.previewTable(writeFile(dir, 'u0.csv', csv0))
    core.sources.importLog(pid, {
      token: prev0.token,
      mapping: { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha', durationMinutes: 'Minutos', performer: 'Usuario' } as never,
      newProcessName: 'Otro'
    })
    const csv = 'Caso,Actividad,Fecha,Minutos,Usuario\nA1,Alta,01/04/2026 09:00,10,Beto Ruíz\n'
    const prev = await core.sources.previewTable(writeFile(dir, 'u.csv', csv))
    const r = core.sources.importLog(pid, {
      token: prev.token,
      mapping: { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha', durationMinutes: 'Minutos', performer: 'Usuario' } as never,
      newProcessName: 'Alta'
    })
    const md = core.brief.process(pid, r.processIds[0])
    // C2: la ficha ya no cita filas de registro (los números van en las métricas) y la cita guardada no lleva la persona
    expect(md).not.toMatch(/A1 · Alta/)
    expect(md).not.toMatch(/Beto/)
    const q = (core.db(pid).prepare("SELECT quote FROM evidence WHERE source_id = ? AND ref = 'fila 2'").get(r.sourceId) as { quote: string }).quote
    expect(q).toBe('A1 · Alta · 01/04/2026 09:00 · 10')
  })

  it('la cita nueva de una grabación no incluye el alias', () => {
    const rec = guided('r1', '2026-04-21T13:00:00.000Z', { processName: 'Cobranzas', caseId: 'X1', steps: [{ name: 'Llamar', min: 4, app: 'Teléfono' }] })
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana Pérez', [rec]))])
    const quotes = (core.db(pid).prepare('SELECT quote FROM evidence').all() as { quote: string }[]).map((x) => x.quote).join(' ')
    expect(quotes).not.toMatch(/Ana/)
    expect(core.processes.get(pid, r.processIds[0]).process.description).not.toMatch(/Ana/)
  })
})

describe('#26 sugerir por reglas un solo proceso', () => {
  it('con processIds solo toca esos procesos y respeta los validados', () => {
    const mk = (name: string): string => {
      const p = core.processes.create(pid, { name })
      const a = core.processes.get(pid, p.id).assessment
      core.processes.saveAssessment(pid, { ...a, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, structuredInputShare: 0.9, judgmentRequired: 1, ruleBased: 5 })
      return p.id
    }
    const A = mk('A')
    const B = mk('B')
    const C = mk('C')
    core.processes.saveCandidate(pid, { processId: A, treatment: 'agent_with_human', automatableShare: 0.4, rationale: 'de la IA', assumptions: '', evidenceIds: [], reviewState: 'pending', origin: 'ai' })
    core.processes.saveCandidate(pid, { processId: B, treatment: 'assist_human', automatableShare: 0.3, rationale: 'a mano', assumptions: '', evidenceIds: [], reviewState: 'rejected', origin: 'manual' })
    core.processes.saveCandidate(pid, { processId: C, treatment: 'agent_with_human', automatableShare: 0.2, rationale: 'viejo', assumptions: '', evidenceIds: [], reviewState: 'pending', origin: 'manual' })

    const out = core.analysis.suggestByRules(pid, true, [C])
    expect(out.map((c) => c.processId)).toEqual([C])
    expect(core.processes.get(pid, C).candidate).toMatchObject({ origin: 'rules', treatment: 'rule_workflow' })
    expect(core.processes.get(pid, A).candidate).toMatchObject({ origin: 'ai', rationale: 'de la IA' })
    expect(core.processes.get(pid, B).candidate).toMatchObject({ origin: 'manual', reviewState: 'rejected' })

    core.processes.saveCandidate(pid, { ...core.processes.get(pid, C).candidate!, reviewState: 'validated', treatment: 'agent_full' })
    expect(core.analysis.suggestByRules(pid, true, [C])).toEqual([])
    expect(core.processes.get(pid, C).candidate?.treatment).toBe('agent_full')
    expect(core.analysis.suggestByRules(pid, true, [])).toEqual([])
  })
})

describe('#28 totales del panorama', () => {
  it('lo recuperable excluye en espera, sin datos, mantener manual y juntar información', () => {
    const mk = (name: string, extra: Record<string, unknown> = {}): string => {
      const p = core.processes.create(pid, { name })
      const a = core.processes.get(pid, p.id).assessment
      core.processes.saveAssessment(pid, { ...a, declaredCasesPerMonth: 500, declaredMinutesPerCase: 10, structuredInputShare: 0.9, judgmentRequired: 1, ruleBased: 5, ...extra })
      return p.id
    }
    const A = mk('A')
    const W = mk('En espera', { majorChangePlanned: true })
    const K = mk('Manual')
    core.processes.create(pid, { name: 'Sin datos' })
    core.processes.saveCandidate(pid, { processId: K, treatment: 'keep_human', automatableShare: null, rationale: '', assumptions: '', evidenceIds: [], reviewState: 'pending', origin: 'manual' })

    const ov = core.analysis.overview(pid)
    const s = Object.fromEntries(ov.top.map((x) => [x.process.id, x.score]))
    expect(s[W].recommendation).toBe('en_espera')
    expect(ov.totalHoursYearAsIs).toBeCloseTo((s[A].hoursYearAsIs ?? 0) + (s[W].hoursYearAsIs ?? 0) + (s[K].hoursYearAsIs ?? 0), 6)
    expect(ov.totalBenefitHoursYear).toBeCloseTo(s[A].benefitHoursYear ?? 0, 6)
    expect(ov.totalBenefitMoneyYear).toBeCloseTo(s[A].benefitMoneyYear ?? 0, 6)

    core.processes.saveCandidate(pid, { processId: A, treatment: 'need_more_info', automatableShare: null, rationale: '', assumptions: '', evidenceIds: [], reviewState: 'pending', origin: 'manual' })
    expect(core.analysis.overview(pid).totalBenefitHoursYear).toBe(0)
  })
})
