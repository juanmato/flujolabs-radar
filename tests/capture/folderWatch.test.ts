import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createFolderWatcher, isTransient, nodeFolderFs, MISSING_TICKS, type FolderEntry, type FolderFs } from '../../src/main/capture/folderWatch'
import type { EvidenceEvent, FileEvent } from '../../src/shared/evidence'
import { sanitizeEvidenceEvent } from '../../src/shared/evidence'

/** Disco en memoria: carpeta -> ruta relativa -> entrada. */
function memFs() {
  const dirs = new Map<string, Map<string, FolderEntry>>()
  let ino = 100
  let clock = 1000
  const fs: FolderFs = {
    async list(root) {
      const d = dirs.get(root)
      return d ? [...d.values()].map((e) => ({ ...e })) : null
    }
  }
  return {
    fs,
    mkdir: (root: string) => dirs.set(root, new Map()),
    rmdir: (root: string) => dirs.delete(root),
    write(root: string, rel: string, size = 10) {
      const d = dirs.get(root)!
      const prev = d.get(rel)
      d.set(rel, { rel, ino: prev?.ino ?? String(ino++), size, mtimeMs: clock++ })
    },
    /** Archivo nuevo con nodo nuevo (como el temporal de Excel). */
    create(root: string, rel: string, size = 10) {
      dirs.get(root)!.set(rel, { rel, ino: String(ino++), size, mtimeMs: clock++ })
    },
    mv(fromRoot: string, from: string, toRoot: string, to: string) {
      const e = dirs.get(fromRoot)!.get(from)!
      dirs.get(fromRoot)!.delete(from)
      dirs.get(toRoot)!.set(to, { ...e, rel: to })
    },
    rm: (root: string, rel: string) => dirs.get(root)!.delete(rel)
  }
}

function setup() {
  const disk = memFs()
  const events: EvidenceEvent[] = []
  let n = 0
  let step: string | null = 'Bajar pedido'
  const w = createFolderWatcher({
    fs: disk.fs,
    now: () => new Date('2026-12-01T10:00:00.000Z'),
    newId: () => `fe_${++n}`,
    step: () => step,
    onEvent: (e) => {
      const i = events.findIndex((x) => x.id === e.id)
      if (i >= 0) events[i] = e
      else events.push(e)
    }
  })
  return { disk, events, w, setStep: (s: string | null) => (step = s) }
}

const files = (evs: EvidenceEvent[]) => evs.filter((e): e is FileEvent => e.kind === 'archivo').map((e) => `${e.action}:${e.fromFolder ? `${e.fromFolder}/${e.fromPath}>` : ''}${e.folder}/${e.path}`)

describe('observación de carpetas', () => {
  it('no anota lo que ya estaba; anota alta, modificación, renombre, movimiento y baja con alias y ruta relativa', async () => {
    const { disk, events, w } = setup()
    disk.mkdir('/u/Descargas')
    disk.mkdir('/u/Pedidos')
    disk.write('/u/Descargas', 'viejo.txt')
    await w.start([{ id: 'a', alias: 'Descargas', path: '/u/Descargas' }, { id: 'b', alias: 'Pedidos', path: '/u/Pedidos' }])
    expect(events).toEqual([])
    disk.write('/u/Descargas', 'pedido-123.xlsx')
    await w.poll()
    disk.write('/u/Descargas', 'pedido-123.xlsx', 99)
    await w.poll()
    disk.mv('/u/Descargas', 'pedido-123.xlsx', '/u/Descargas', 'pedido-123 v2.xlsx')
    await w.poll()
    disk.mv('/u/Descargas', 'pedido-123 v2.xlsx', '/u/Pedidos', 'enero/pedido.xlsx')
    await w.poll()
    disk.rm('/u/Pedidos', 'enero/pedido.xlsx')
    for (let i = 0; i <= MISSING_TICKS; i++) await w.poll()
    expect(files(events)).toEqual([
      'alta:Descargas/pedido-123.xlsx',
      'modificacion:Descargas/pedido-123.xlsx',
      'renombre:Descargas/pedido-123.xlsx>Descargas/pedido-123 v2.xlsx',
      'movido:Descargas/pedido-123 v2.xlsx>Pedidos/enero/pedido.xlsx',
      'baja:Pedidos/enero/pedido.xlsx'
    ])
    // Nunca la ruta completa; todos válidos para el contrato y con el paso de ese momento.
    expect(JSON.stringify(events)).not.toContain('/u/')
    for (const e of events) expect(typeof sanitizeEvidenceEvent(e)).toBe('object')
    expect(events.every((e) => e.step === 'Bajar pedido')).toBe(true)
  })

  it('consolida el guardado de Excel (temporal + reemplazo) en un solo guardado, aunque el sondeo caiga en el medio', async () => {
    const { disk, events, w } = setup()
    disk.mkdir('/u/P')
    disk.write('/u/P', 'Libro.xlsx')
    await w.start([{ id: 'a', alias: 'P', path: '/u/P' }])
    // Excel: bloqueo ~$, temporal de 8 caracteres, el original pasa a .tmp y el temporal toma su nombre.
    disk.create('/u/P', '~$Libro.xlsx')
    disk.create('/u/P', 'A1B2C3D4')
    disk.mv('/u/P', 'Libro.xlsx', '/u/P', 'E5F60718.tmp')
    await w.poll() // sondeo justo en el medio: falta el original
    disk.mv('/u/P', 'A1B2C3D4', '/u/P', 'Libro.xlsx')
    disk.rm('/u/P', 'E5F60718.tmp')
    await w.poll()
    disk.rm('/u/P', '~$Libro.xlsx')
    for (let i = 0; i < 4; i++) await w.poll()
    expect(files(events)).toEqual(['guardado:P/Libro.xlsx'])
  })

  it('guardado con reemplazo visto de una sola vez y restauración que vuelve como alta', async () => {
    const { disk, events, w } = setup()
    disk.mkdir('/u/P')
    disk.write('/u/P', 'Libro.xlsx')
    await w.start([{ id: 'a', alias: 'P', path: '/u/P' }])
    disk.rm('/u/P', 'Libro.xlsx')
    disk.create('/u/P', 'Libro.xlsx')
    await w.poll()
    disk.rm('/u/P', 'Libro.xlsx')
    for (let i = 0; i <= MISSING_TICKS; i++) await w.poll()
    disk.create('/u/P', 'Libro.xlsx')
    await w.poll()
    expect(files(events)).toEqual(['guardado:P/Libro.xlsx', 'baja:P/Libro.xlsx', 'alta:P/Libro.xlsx'])
  })

  it('carpeta inaccesible: hueco visible que se cierra al volver, sin inventar altas ni bajas', async () => {
    const { disk, events, w } = setup()
    disk.mkdir('/u/P')
    disk.write('/u/P', 'a.txt')
    await w.start([{ id: 'a', alias: 'P', path: '/u/P' }])
    disk.rmdir('/u/P')
    await w.poll()
    await w.poll()
    expect(events.filter((e) => e.kind === 'hueco')).toHaveLength(1)
    disk.mkdir('/u/P')
    disk.write('/u/P', 'b.txt')
    await w.poll()
    const gap = events.find((e) => e.kind === 'hueco')!
    expect(gap.kind === 'hueco' && gap.endedAt).toBeTruthy()
    expect(files(events)).toEqual([])
  })

  it('pausa: descarta la referencia y lo que cambió en pausa no se anota', async () => {
    const { disk, events, w } = setup()
    disk.mkdir('/u/P')
    await w.start([{ id: 'a', alias: 'P', path: '/u/P' }])
    w.stop()
    disk.write('/u/P', 'en-pausa.txt')
    await w.start([{ id: 'a', alias: 'P', path: '/u/P' }])
    await w.poll()
    expect(files(events)).toEqual([])
  })

  it('ignora temporales de Office, LibreOffice, descargas a medio bajar y archivos de sistema', () => {
    for (const n of ['~$Libro.xlsx', 'A1B2C3D4', '~WRL0001.tmp', 'x.tmp', '.~lock.Libro.ods#', 'Thumbs.db', 'desktop.ini', '.DS_Store', 'a.crdownload', 'sub/~$b.docx']) expect(isTransient(n)).toBe(true)
    for (const n of ['Libro.xlsx', 'pedido-123.pdf', 'ABCDEFGH', 'a1b2c3d4.csv']) expect(isTransient(n)).toBe(false)
  })

  it('disco real: renombre y guardado por reemplazo reconocidos por el nodo del archivo', async () => {
    const root = mkdtempSync(join(tmpdir(), 'radarfolder-'))
    try {
      mkdirSync(join(root, 'sub'))
      writeFileSync(join(root, 'Libro.xlsx'), 'v1')
      const events: EvidenceEvent[] = []
      let n = 0
      const w = createFolderWatcher({ fs: nodeFolderFs(), now: () => new Date(), newId: () => `fe_${++n}`, step: () => null, onEvent: (e) => events.push(e) })
      await w.start([{ id: 'a', alias: 'Trabajo', path: root }])
      renameSync(join(root, 'Libro.xlsx'), join(root, 'sub', 'Libro.xlsx'))
      await w.poll()
      writeFileSync(join(root, 'sub', 'tmp123'), 'v2')
      renameSync(join(root, 'sub', 'tmp123'), join(root, 'sub', 'Libro.xlsx'))
      await w.poll()
      expect(files(events)).toEqual(['movido:Trabajo/Libro.xlsx>Trabajo/sub/Libro.xlsx', 'guardado:Trabajo/sub/Libro.xlsx'])
      expect(JSON.stringify(events)).not.toContain(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
