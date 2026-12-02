import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, renameSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() }, clipboard: { readText: () => '' }, dialog: {}, powerMonitor: { getSystemIdleTime: () => 0 } }))

import { FAIL_LIMIT, createCellWatcher, type WatchFs } from '../../src/main/capture/cellWatch'
import { nodeWatchFs } from '../../src/main/capture/collab'
import type { CellBatch } from '../../src/shared/types'
import { buildXlsx, pedidosBase, pedidosEditado } from './xlsxBuilder'

/** Disco en memoria: cada guardado cambia la firma; `replace` simula el reemplazo atómico (nodo nuevo). */
function memFs() {
  const files = new Map<string, { bytes: Uint8Array; mtimeMs: number; ino: number }>()
  let clock = 1000
  let ino = 1
  const fs: WatchFs = {
    async stat(p) {
      const f = files.get(p)
      return f ? { mtimeMs: f.mtimeMs, size: f.bytes.byteLength, ino: f.ino } : null
    },
    async read(p) {
      const f = files.get(p)
      if (!f) throw new Error('ENOENT')
      return f.bytes
    }
  }
  return {
    fs,
    save(p: string, bytes: Uint8Array, replace = false) {
      const prev = files.get(p)
      files.set(p, { bytes, mtimeMs: (clock += 1000), ino: replace || !prev ? ino++ : prev.ino })
    },
    remove(p: string) {
      files.delete(p)
    }
  }
}

function setup() {
  const disk = memFs()
  const batches = new Map<string, CellBatch>()
  const order: string[] = []
  let n = 0
  const w = createCellWatcher({
    fs: disk.fs,
    now: () => new Date('2026-03-02T10:00:00.000Z'),
    newId: () => `b${++n}`,
    onBatch: (b) => {
      if (!batches.has(b.id)) order.push(b.id)
      batches.set(b.id, b)
    }
  })
  const list = () => order.map((id) => batches.get(id)!)
  return { disk, w, list }
}

const WB = { id: 'wb_1', name: 'Pedidos.xlsx', path: '/datos/Pedidos.xlsx' }
const cellsOf = (b: CellBatch) => b.sheets.flatMap((s) => s.changes.map((c) => `${c.address}:${c.change}`)).sort()

describe('observación de guardados', () => {
  it('toma la referencia al empezar y emite un lote cuando el guardado se estabiliza', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.start([WB])
    expect(w.status()[0].status).toBe('observando')
    expect(list()).toEqual([])

    disk.save(WB.path, buildXlsx([pedidosEditado()]), true) // reemplazo atómico, como Excel
    await w.poll() // primera vista de la firma nueva: espera
    expect(list()).toEqual([])
    await w.poll() // firma estable: lee y compara
    const [b] = list()
    expect(b.kind).toBe('version')
    expect(b.workbook).toBe('Pedidos.xlsx')
    expect(b.attribution).toBe('diferencia_neta')
    expect(cellsOf(b)).toEqual(['B7:modificacion', 'C9:borrado', 'D2:alta', 'D3:alta', 'D4:alta', 'E2:formula'])
    expect(JSON.stringify(b)).not.toMatch(/datos|Tuercas|C2\*D2/)
    expect(w.status()[0]).toMatchObject({ versions: 1, cells: 6, gaps: 0 })
  })

  it('un guardado sin cambios deja un lote vacío visible', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([pedidosBase()], { stamp: 'a' }))
    await w.start([WB])
    disk.save(WB.path, buildXlsx([pedidosBase()], { stamp: 'b' }))
    await w.poll()
    await w.poll()
    expect(list()).toHaveLength(1)
    expect(list()[0]).toMatchObject({ kind: 'version', total: 0, sheets: [] })
  })

  it('procesa las versiones en orden, cada una contra la anterior', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A1: 1 } }]))
    await w.start([WB])
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A1: 1, A2: 2 } }]))
    await w.poll()
    await w.poll()
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A2: 2 } }]))
    await w.poll()
    await w.poll()
    expect(list().map(cellsOf)).toEqual([['A2:alta'], ['A1:borrado']])
  })

  it('libro temporalmente ilegible: conserva la referencia, deja un hueco visible y después informa la diferencia neta', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.start([WB])
    disk.save(WB.path, new TextEncoder().encode('guardando...'))
    for (let i = 0; i < FAIL_LIMIT + 1; i++) await w.poll()
    const gap = list()[0]
    expect(gap).toMatchObject({ kind: 'hueco', reason: 'ilegible', endedAt: null })
    expect(w.status()[0].status).toBe('ilegible')

    disk.save(WB.path, buildXlsx([pedidosEditado()]))
    await w.poll()
    await w.poll()
    const [closed, version] = list()
    expect(closed.kind).toBe('hueco')
    expect(closed.endedAt).toBeTruthy()
    expect(version.kind).toBe('version')
    expect(version.total).toBe(6) // contra la referencia anterior al hueco
    expect(w.status()[0]).toMatchObject({ status: 'observando', gaps: 1, versions: 1 })
  })

  it('un error aislado no abre hueco', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.start([WB])
    disk.save(WB.path, new TextEncoder().encode('x'))
    await w.poll()
    await w.poll()
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.poll()
    await w.poll()
    expect(list().filter((b) => b.kind === 'hueco')).toEqual([])
  })

  it('libro que desaparece: hueco "no encontrado"', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.start([WB])
    disk.remove(WB.path)
    for (let i = 0; i < FAIL_LIMIT; i++) await w.poll()
    expect(list()[0]).toMatchObject({ kind: 'hueco', reason: 'no_encontrado' })
  })

  it('libro ilegible desde el comienzo: hueco hasta tomar la primera referencia', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, new TextEncoder().encode('x'))
    await w.start([WB])
    for (let i = 0; i < FAIL_LIMIT; i++) await w.poll()
    expect(list()).toHaveLength(1)
    disk.save(WB.path, buildXlsx([pedidosBase()]))
    await w.poll()
    expect(list()).toHaveLength(1) // referencia tomada: no hay versión que comparar
    expect(list()[0].endedAt).toBeTruthy()
  })

  it('al pausar descarta la referencia; al reanudar toma una nueva y no mide lo cambiado en pausa', async () => {
    const { disk, w, list } = setup()
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A1: 1 } }]))
    await w.start([WB])
    w.stop()
    expect(w.status()[0].status).toBe('en_pausa')
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A1: 1, B1: 2 } }]))
    await w.poll()
    await w.poll()
    expect(list()).toEqual([])
    await w.start([WB]) // reanudar
    disk.save(WB.path, buildXlsx([{ name: 'H', cells: { A1: 1, B1: 2, C1: 3 } }]))
    await w.poll()
    await w.poll()
    expect(list().map(cellsOf)).toEqual([['C1:alta']])
  })

  it('funciona con el disco real y un guardado por reemplazo (temporal + renombrar)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'radarcells-'))
    try {
      const path = join(dir, 'Pedidos.xlsx')
      writeFileSync(path, buildXlsx([pedidosBase()]))
      const got: CellBatch[] = []
      let n = 0
      const w = createCellWatcher({ fs: nodeWatchFs, now: () => new Date(), newId: () => `r${++n}`, onBatch: (b) => got.push(b) })
      await w.start([{ id: 'wb_r', name: 'Pedidos.xlsx', path }])
      const tmp = join(dir, '~$tmp1234')
      writeFileSync(tmp, buildXlsx([pedidosEditado()]))
      renameSync(tmp, path)
      await w.poll()
      await w.poll()
      expect(got).toHaveLength(1)
      expect(got[0].total).toBe(6)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
