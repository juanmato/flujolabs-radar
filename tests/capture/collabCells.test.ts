import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const picked: { paths: string[] } = { paths: [] }
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  clipboard: { readText: () => '' },
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: picked.paths }) },
  powerMonitor: { getSystemIdleTime: () => 0 }
}))
vi.mock('../../src/main/capture/providers', () => ({
  createProvider: () => ({ support: () => ({ foregroundApp: true, note: null }), current: async () => 'Excel', dispose: () => {} })
}))

import { createCollabService, type CollabService } from '../../src/main/capture/collab'
import { createStore } from '../../src/main/capture/store'
import { createCore } from '../../src/core'
import type { WatchFs } from '../../src/main/capture/cellWatch'
import { buildXlsx, pedidosBase, pedidosEditado } from './xlsxBuilder'

const BOOK = '/Users/ana/Documentos/Clientes/Pedidos.xlsx'

/** Disco en memoria (las lecturas reales no avanzan con relojes falsos). */
function memFs() {
  const files = new Map<string, { bytes: Uint8Array; mtimeMs: number; ino: number }>()
  let t = 1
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
  return { fs, save: (p: string, b: Uint8Array) => files.set(p, { bytes: b, mtimeMs: ++t, ino: t }) }
}

let dir: string
let svc: CollabService
let disk: ReturnType<typeof memFs>

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00.000Z') })
  dir = mkdtempSync(join(tmpdir(), 'radarcollabcells-'))
  disk = memFs()
  svc = createCollabService({ dataDir: dir, getWindow: () => null, emit: () => {}, watchFs: disk.fs })
  await svc.acceptConsent('Persona 3')
  picked.paths = [BOOK]
  await svc.pickWorkbooks()
})
afterEach(() => {
  svc.dispose()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const start = (measureCells = true) => svc.startGuided({ processId: 'p1', processName: 'Pedidos', caseId: 'PED-7', measureCells })

describe('medición de planillas en el modo colaborador', () => {
  it('elegir libros guarda la ruta solo localmente y muestra el nombre', async () => {
    const s = await svc.getState()
    expect(s.workbooks).toEqual([{ path: BOOK, name: 'Pedidos.xlsx' }])
    picked.paths = ['/tmp/no-es-excel.csv', BOOK]
    expect((await svc.pickWorkbooks()).workbooks).toHaveLength(1)
    expect((await svc.removeWorkbook(BOOK)).workbooks).toEqual([])
  })

  it('sin activar la medición para la sesión no se observa nada', async () => {
    disk.save(BOOK, buildXlsx([pedidosBase()]))
    const s = await start(false)
    expect(s.recording?.cellWatch).toEqual([])
    disk.save(BOOK, buildXlsx([pedidosEditado()]))
    await vi.advanceTimersByTimeAsync(6000)
    await svc.finish()
    const [rec] = await svc.listRecordings()
    expect((await svc.getRecording(rec.id)).cellBatches).toBeUndefined()
  })

  it('graba el lote del guardado, sobrevive a pausa y reanudación y exporta sin valores, fórmulas ni rutas', async () => {
    disk.save(BOOK, buildXlsx([pedidosBase()]))
    const s = await start()
    expect(s.recording?.cellWatch?.[0]).toMatchObject({ name: 'Pedidos.xlsx', status: 'observando' })

    disk.save(BOOK, buildXlsx([pedidosEditado()]))
    await vi.advanceTimersByTimeAsync(6000) // dos muestreos con la misma firma
    expect((await svc.getState()).recording?.cellWatch?.[0]).toMatchObject({ versions: 1, cells: 6 })

    // En pausa no se mide; al reanudar hay referencia nueva.
    await svc.pause()
    expect((await svc.getState()).recording?.cellWatch?.[0].status).toBe('en_pausa')
    disk.save(BOOK, buildXlsx([{ ...pedidosEditado(), cells: { ...pedidosEditado().cells, Z99: 'en pausa' } }]))
    await vi.advanceTimersByTimeAsync(6000)
    await svc.resume()
    await vi.advanceTimersByTimeAsync(6000)
    expect((await svc.getState()).recording?.cellWatch?.[0]).toMatchObject({ versions: 1, status: 'observando' })

    await svc.finish()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    expect(rec.cellWorkbooks).toEqual([{ id: expect.stringMatching(/^wb_/), name: 'Pedidos.xlsx' }])
    expect(rec.cellBatches).toHaveLength(1)
    expect(rec.cellBatches![0].total).toBe(6)

    const file = createStore(dir).buildCaptureFile([rec.id], 'Persona 3', 'macOS')
    const text = JSON.stringify(file)
    expect(text).not.toMatch(/Users|Documentos|Clientes/) // sin rutas
    expect(text).not.toMatch(/Tuercas|Tornillos|366|C2\*D2/) // sin valores ni fórmulas
    expect(text).toMatch(/"workbook":"Pedidos.xlsx"/)
    expect(file.recordings[0].cellBatches![0].sheets[0].changes).toHaveLength(6)
  })

  it('cadena completa: guardar, exportar e importar en el analista da las seis direcciones; reimportar no duplica', async () => {
    disk.save(BOOK, buildXlsx([pedidosBase()]))
    await start()
    await svc.markStep('Cargar renglones')
    disk.save(BOOK, buildXlsx([pedidosEditado()]))
    await vi.advanceTimersByTimeAsync(6000)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const file = createStore(dir).buildCaptureFile([sum.id], 'Persona 3', 'macOS')
    const path = join(dir, 'captura.radarcap')
    writeFileSync(path, JSON.stringify(file))

    vi.useRealTimers()
    const core = createCore(join(dir, 'analista'))
    try {
      const pid = core.projects.create({ name: 'Diag', client: 'X', currency: 'ARS', hourlyCostDefault: 100 }).id
      core.sources.importCaptures(pid, [path])
      const again = core.sources.importCaptures(pid, [path])
      expect(again.warnings.join(' ')).toMatch(/ya estaba importada/)
      const proc = core.processes.list(pid).find((p) => p.process.name === 'Pedidos')!
      const batches = core.processes.get(pid, proc.process.id).cellBatches!
      expect(batches).toHaveLength(1)
      expect(batches[0].stepName).toBe('Cargar renglones')
      expect(batches[0].sheets[0].changes.map((c) => `${c.address}:${c.change}`).sort()).toEqual(
        ['B7:modificacion', 'C9:borrado', 'D2:alta', 'D3:alta', 'D4:alta', 'E2:formula'].sort()
      )
    } finally {
      core.close()
    }
  })

  it('el colaborador puede excluir un lote antes de exportar', async () => {
    disk.save(BOOK, buildXlsx([pedidosBase()]))
    await start()
    disk.save(BOOK, buildXlsx([pedidosEditado()]))
    await vi.advanceTimersByTimeAsync(6000)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    const after = await svc.setBatchExcluded(rec.id, rec.cellBatches![0].id, true)
    expect(after.cellBatches![0].excluded).toBe(true)
    const file = createStore(dir).buildCaptureFile([rec.id], 'Persona 3', 'macOS')
    expect(file.recordings[0].cellBatches).toEqual([])
    expect(JSON.stringify(file)).not.toMatch(/excluded/)
    await svc.setBatchExcluded(rec.id, rec.cellBatches![0].id, false)
    expect(createStore(dir).buildCaptureFile([rec.id], 'P', 'macOS').recordings[0].cellBatches).toHaveLength(1)
  })

  it('la grabación de jornada no mide planillas', async () => {
    disk.save(BOOK, buildXlsx([pedidosBase()]))
    const s = await svc.startPassive()
    expect(s.recording?.cellWatch).toEqual([])
  })
})
