// Robustez del motor: índices de claves foráneas, archivos dañados y archivos de versiones más nuevas.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Core } from '../../src/core'
import { DAMAGED_MESSAGE, NEWER_VERSION_MESSAGE, friendlyDbError, openDb } from '../../src/core/db'
import { tempCore, writeFile } from './helpers'

let core: Core
let dir: string
let cleanup: () => void
let pid: string

beforeEach(() => {
  ;({ core, dir, cleanup } = tempCore())
  pid = core.projects.create({ name: 'Cliente X', client: 'X S.A.', currency: 'ARS', hourlyCostDefault: 5000 }).id
})
afterEach(() => cleanup())

const projectFile = (id: string): string => join(dir, 'projects', `${id}.sqlite`)
const sha = (f: string): string => createHash('sha256').update(readFileSync(f)).digest('hex')

function bigCsv(prefix: string, rows: number): string {
  const lines = ['Caso,Actividad,Fecha,Minutos']
  const acts = ['Recibir pedido', 'Validar', 'Facturar', 'Despachar']
  for (let i = 0; i < rows; i++) {
    const c = Math.floor(i / acts.length)
    const d = new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()
    lines.push(`${prefix}-${c},${acts[i % acts.length]},${d},5`)
  }
  return lines.join('\n')
}

async function importCsv(name: string, text: string, target: { processId?: string; newProcessName?: string }) {
  const prev = await core.sources.previewTable(writeFile(dir, name, text))
  return core.sources.importLog(pid, {
    token: prev.token,
    mapping: { caseId: 'Caso', activity: 'Actividad', timestamp: 'Fecha', durationMinutes: 'Minutos' } as never,
    ...target
  })
}

describe('índices de claves foráneas', () => {
  it('openDb crea los índices de las claves hijas', () => {
    const names = new Set(
      (core.db(pid).prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as { name: string }[]).map((r) => r.name)
    )
    for (const n of ['ix_alias_object', 'ix_event_evidence', 'ix_derivation_child', 'ix_step_evidence', 'ix_object_process', 'ix_oo_target'])
      expect(names.has(n), n).toBe(true)
  })

  it('cada clave foránea tiene un índice que empieza por esa columna', () => {
    const db = core.db(pid)
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
    const missing: string[] = []
    for (const t of tables) {
      const fks = db.prepare(`PRAGMA foreign_key_list("${t}")`).all() as { from: string }[]
      if (!fks.length) continue
      const firstCols = new Set<string>()
      for (const ix of db.prepare(`PRAGMA index_list("${t}")`).all() as { name: string }[]) {
        const cols = db.prepare(`PRAGMA index_info("${ix.name}")`).all() as { seqno: number; name: string }[]
        const first = cols.find((c) => c.seqno === 0)
        if (first) firstCols.add(first.name)
      }
      for (const fk of fks) if (!firstCols.has(fk.from)) missing.push(`${t}.${fk.from}`)
    }
    expect(missing).toEqual([])
  })

  it('con dos importaciones de 20.000 filas, borrar una fuente y un proceso tarda pocos segundos', async () => {
    const a = await importCsv('a.csv', bigCsv('A', 20000), { newProcessName: 'Ventas' })
    const b = await importCsv('b.csv', bigCsv('B', 20000), { newProcessName: 'Compras' })
    expect(a.events).toBe(20000)
    expect(b.events).toBe(20000)
    let t = performance.now()
    core.sources.remove(pid, a.sourceId)
    expect(performance.now() - t).toBeLessThan(10000)
    const n = (core.db(pid).prepare('SELECT COUNT(*) AS n FROM event').get() as { n: number }).n
    expect(Number(n)).toBe(20000)
    t = performance.now()
    core.processes.remove(pid, b.processIds[0])
    expect(performance.now() - t).toBeLessThan(10000)
  }, 180000)
})

describe('archivos dañados', () => {
  it('importFrom rechaza un .sqlite dañado con un mensaje claro', async () => {
    await importCsv('a.csv', bigCsv('A', 2000), { newProcessName: 'Ventas' })
    const dest = join(dir, 'copia.sqlite')
    core.projects.exportTo(pid, dest)
    // Se pisa el contenido de varias páginas internas, dejando intacta la cabecera.
    const fd = openSync(dest, 'r+')
    const junk = Buffer.alloc(4096 * 6, 0xab)
    writeSync(fd, junk, 0, junk.length, 4096 * 3)
    closeSync(fd)
    const before = core.projects.list().length
    expect(() => core.projects.importFrom(dest)).toThrow(DAMAGED_MESSAGE)
    expect(core.projects.list()).toHaveLength(before)
  })

  it('un archivo que no es base de datos sigue diciendo que no es un proyecto', () => {
    const bad = writeFile(dir, 'otro.sqlite', 'esto no es una base')
    expect(() => core.projects.importFrom(bad)).toThrow(/no es un proyecto de Radar/)
  })

  it('projects.list no se cae con un proyecto ilegible y lo deja en listDamaged', () => {
    const header = Buffer.from('SQLite format 3\0', 'latin1')
    const f = join(dir, 'projects', 'prj_roto.sqlite')
    const fd = openSync(f, 'w')
    writeSync(fd, Buffer.concat([header, Buffer.alloc(8192, 0x5a)]))
    closeSync(fd)
    const list = core.projects.list()
    expect(list.map((p) => p.id)).toEqual([pid])
    expect(core.projects.listDamaged()).toEqual(['prj_roto.sqlite'])
    expect(core.projects.listUnreadable()[0]).toMatchObject({ file: 'prj_roto.sqlite', damaged: true, message: DAMAGED_MESSAGE })
    expect(() => core.projects.get('prj_roto')).toThrow(DAMAGED_MESSAGE)
  })

  it('friendlyDbError traduce los errores de SQLite de archivo dañado', () => {
    expect((friendlyDbError(new Error('database disk image is malformed')) as Error).message).toBe(DAMAGED_MESSAGE)
    expect((friendlyDbError(new Error('file is not a database')) as Error).message).toBe(DAMAGED_MESSAGE)
    const other = new Error('otra cosa')
    expect(friendlyDbError(other)).toBe(other)
  })
})

describe('archivos de una versión más nueva', () => {
  function bumpVersion(f: string): void {
    const raw = new DatabaseSync(f)
    raw.exec("UPDATE meta SET value = '99' WHERE key = 'schema_version'")
    raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    raw.close()
  }

  it('openDb se niega a abrirlo y no modifica el archivo', () => {
    const f = projectFile(pid)
    core.close()
    bumpVersion(f)
    const hash = sha(f)
    expect(() => openDb(f)).toThrow(NEWER_VERSION_MESSAGE)
    expect(sha(f)).toBe(hash)
    const raw = new DatabaseSync(f)
    expect((raw.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value).toBe('99')
    raw.close()
  })

  it('importFrom lo rechaza con el mismo mensaje', () => {
    const dest = join(dir, 'nueva.sqlite')
    core.projects.exportTo(pid, dest)
    bumpVersion(dest)
    const before = core.projects.list().length
    expect(() => core.projects.importFrom(dest)).toThrow(NEWER_VERSION_MESSAGE)
    expect(core.projects.list()).toHaveLength(before)
  })

  it('projects.list lo informa en listUnreadable pero no como dañado', () => {
    const f = projectFile(pid)
    core.close()
    bumpVersion(f)
    expect(core.projects.list()).toEqual([])
    expect(core.projects.listDamaged()).toEqual([])
    expect(core.projects.listUnreadable()).toEqual([{ file: `${pid}.sqlite`, damaged: false, message: NEWER_VERSION_MESSAGE }])
  })
})
