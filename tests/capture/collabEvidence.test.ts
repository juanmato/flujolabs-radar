import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const picked: { paths: string[] } = { paths: [] }
const power = new Map<string, () => void>()
const running: { list: string[] | null } = { list: ['Excel', 'Banco Personal'] }
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  clipboard: { readText: () => '' },
  desktopCapturer: {},
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: picked.paths }) },
  powerMonitor: {
    getSystemIdleTime: () => 0,
    on: (ev: string, fn: () => void) => power.set(ev, fn),
    removeListener: (ev: string) => power.delete(ev)
  }
}))
vi.mock('../../src/main/capture/providers', () => ({
  createProvider: () => ({
    support: () => ({ foregroundApp: true, reason: '', programs: true }),
    current: async () => 'Excel',
    running: async () => running.list,
    dispose: () => {}
  })
}))

import { createCollabService, type CollabService } from '../../src/main/capture/collab'
import { createStore } from '../../src/main/capture/store'
import { createCore } from '../../src/core'
import type { FolderEntry, FolderFs } from '../../src/main/capture/folderWatch'
import type { CaptureFile } from '../../src/shared/types'

const FOLDER = '/Users/ana/Documentos/Clientes/Pedidos'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])

function memFolder() {
  const files = new Map<string, FolderEntry>()
  let ino = 1
  const fs: FolderFs = { async list(root) { return root === FOLDER ? [...files.values()].map((e) => ({ ...e })) : null } }
  return { fs, write: (rel: string) => files.set(rel, { rel, ino: String(files.get(rel)?.ino ?? ino++), size: 1, mtimeMs: ino++ }) }
}

let dir: string
let svc: CollabService
let disk: ReturnType<typeof memFolder>

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') })
  dir = mkdtempSync(join(tmpdir(), 'radarcollabev-'))
  disk = memFolder()
  running.list = ['Excel', 'Banco Personal']
  svc = createCollabService({
    dataDir: dir,
    getWindow: () => null,
    emit: () => {},
    folderFs: disk.fs,
    listWindows: async () => [{ id: 'window:7:0', title: 'Pedidos — Cliente Real SA', thumbnail: 'data:image/png;base64,AA==' }],
    grabWindow: async (id) => (id === 'window:7:0' ? { jpeg: JPEG, width: 640, height: 480 } : null),
    bridgePort: 0
  })
  await svc.acceptConsent('Persona 3')
  await svc.updateConfig({ allowlist: ['Excel', 'Microsoft Edge'] })
  picked.paths = [FOLDER]
  await svc.pickFolder('Pedidos')
})
afterEach(() => {
  svc.dispose()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const start = (evidence = { folders: true, programs: true, images: true }) =>
  svc.startGuided({ processId: 'p1', processName: 'Pedidos', caseId: 'PED-7', evidence })

describe('evidencia en el modo colaborador', () => {
  it('sin elegir orígenes no se observa nada y la grabación no lleva bloque de evidencia (como las anteriores)', async () => {
    await svc.startGuided({ processId: 'p1', processName: 'Pedidos', caseId: 'PED-7' })
    disk.write('nuevo.xlsx')
    await vi.advanceTimersByTimeAsync(4000)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    expect(rec.evidence).toBeUndefined()
    expect(createStore(dir).buildCaptureFile([rec.id], 'P', 'Windows').recordings[0]).not.toHaveProperty('evidence')
  })

  it('carpeta, programas e imagen elegidos: orígenes visibles, eventos con el paso, nada de rutas ni títulos', async () => {
    const s = await start()
    expect(s.recording?.evidence?.sources.map((x) => `${x.origin}:${x.state}`)).toEqual(['carpeta:activo', 'programa:activo', 'imagen:activo'])
    await svc.markStep('Bajar pedido')
    await vi.advanceTimersByTimeAsync(2000)
    disk.write('pedido-123.xlsx')
    running.list = ['Excel', 'Microsoft Edge', 'Banco Personal']
    await vi.advanceTimersByTimeAsync(2000)
    await svc.chooseWindow('window:7:0', 'Sistema de pedidos')
    await svc.captureImage(0)
    const live = (await svc.getState()).recording!.evidence!
    expect(live.counts).toMatchObject({ carpeta: 1, imagen: 1 })
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    const kinds = rec.evidence!.events.map((e) => (e.kind === 'archivo' ? `archivo:${e.action}:${e.folder}/${e.path}` : e.kind === 'programa' ? `programa:${e.action}:${e.app}` : e.kind))
    expect(kinds).toEqual(expect.arrayContaining(['programa:ya_abierto:Excel', 'archivo:alta:Pedidos/pedido-123.xlsx', 'programa:abierto:Microsoft Edge', 'imagen']))
    expect(rec.evidence!.events.find((e) => e.kind === 'archivo')!.step).toBe('Bajar pedido')
    const text = JSON.stringify(rec)
    expect(text).not.toMatch(/Users|Documentos|Clientes|Cliente Real|window:7|Banco/)
  })

  it('exporta la imagen aparte y unida por id; excluir el evento o borrar la imagen la saca del paquete', async () => {
    await start()
    await svc.chooseWindow('window:7:0', 'Sistema')
    await svc.captureImage(0)
    await svc.captureImage(0)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    const imgs = rec.evidence!.events.filter((e) => e.kind === 'imagen')
    expect(imgs).toHaveLength(2)
    expect(await svc.getImage(rec.id, (imgs[0] as { imageId: string }).imageId)).toMatch(/^data:image\/jpeg;base64,/)

    let file: CaptureFile = createStore(dir).buildCaptureFile([rec.id], 'P', 'Windows')
    expect(file.images).toHaveLength(2)
    expect(file.images!.map((i) => i.id).sort()).toEqual(imgs.map((e) => (e as { imageId: string }).imageId).sort())
    expect(JSON.stringify(file.recordings)).not.toMatch(/base64|\/9j\//) // los bytes no van con los metadatos

    await svc.setEvidenceExcluded(rec.id, imgs[0].id, true)
    await svc.deleteImage(rec.id, (imgs[1] as { imageId: string }).imageId)
    file = createStore(dir).buildCaptureFile([rec.id], 'P', 'Windows')
    expect(file.images).toBeUndefined()
    expect(file.recordings[0].evidence!.events.filter((e) => e.kind === 'imagen')).toEqual([])
    expect(JSON.stringify(file)).not.toMatch(/excluded/)
    await expect(svc.getImage(rec.id, (imgs[1] as { imageId: string }).imageId)).rejects.toThrow(/ya no está/)
  })

  it('pausar y bloquear el equipo detienen las fuentes: lo que pasa en pausa no se anota', async () => {
    await start({ folders: true, programs: false, images: false })
    await svc.pause()
    disk.write('en-pausa.xlsx')
    await vi.advanceTimersByTimeAsync(4000)
    await svc.resume()
    await vi.advanceTimersByTimeAsync(4000)
    disk.write('despues.xlsx')
    await vi.advanceTimersByTimeAsync(2000)
    power.get('lock-screen')!()
    expect((await svc.getState()).recording?.paused).toBe(true)
    disk.write('bloqueado.xlsx')
    await vi.advanceTimersByTimeAsync(4000)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const paths = (await svc.getRecording(sum.id)).evidence!.events.filter((e) => e.kind === 'archivo').map((e) => (e.kind === 'archivo' ? e.path : ''))
    expect(paths).toEqual(['despues.xlsx'])
  })

  it('descartar la grabación borra sus imágenes; retirar el consentimiento borra todo', async () => {
    const s = await start({ folders: false, programs: false, images: true })
    await svc.chooseWindow('window:7:0', 'V')
    await svc.captureImage(0)
    const imgDir = join(dir, 'images', s.recording!.id)
    expect(existsSync(imgDir)).toBe(true)
    await svc.discard()
    expect(existsSync(imgDir)).toBe(false)
    await start({ folders: false, programs: false, images: true })
    await svc.chooseWindow('window:7:0', 'V')
    await svc.captureImage(0)
    await svc.finish()
    await svc.revokeConsent()
    expect(existsSync(join(dir, 'images'))).toBe(false)
  })

  it('navegador: la extensión solo informa con la grabación en marcha y en los sitios elegidos', async () => {
    vi.useRealTimers()
    await svc.setSites(['https://pedidos.ejemplo.com/ruta?x=1', 'otra.ejemplo.org'])
    const st = await svc.startGuided({ processId: null, processName: 'Pedidos', caseId: '', evidence: { browser: true } })
    expect(st.sites).toEqual(['pedidos.ejemplo.com', 'otra.ejemplo.org'])
    expect(st.recording?.evidence?.sources.map((x) => `${x.origin}:${x.state}`)).toEqual(['navegador:desconectado', 'teclado:desconectado'])
    const [port, token] = st.bridge.token.split('-')
    const send = (eventos: unknown[]) =>
      fetch(`http://127.0.0.1:${port}/v1/eventos`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Radar-Token': token }, body: JSON.stringify({ eventos }) })
    const now = new Date().toISOString()
    const r1 = await send([
      { tipo: 'solicitud', dominio: 'api.pedidos.ejemplo.com', metodo: 'POST', estado: 201, error: null, duracionMs: 120, cantidad: 1, desde: now, hasta: now, fondo: false, url: 'https://api.pedidos.ejemplo.com/clientes?dni=TEXTO-PRUEBA-123' },
      { tipo: 'accion', accion: 'pegar', dominio: 'pedidos.ejemplo.com', cantidad: 2, desde: now, hasta: now, texto: 'TEXTO-PRUEBA-123' },
      { tipo: 'solicitud', dominio: 'banco.com', metodo: 'GET', estado: 200, duracionMs: 5, cantidad: 1, desde: now, hasta: now }
    ])
    expect(r1.status).toBe(200)
    const live = (await svc.getState()).recording!.evidence!
    expect(live.sources.find((x) => x.origin === 'navegador')!.state).toBe('activo')
    expect(live.counts).toMatchObject({ navegador: 1, teclado: 1 })
    await svc.pause()
    const r2 = await send([{ tipo: 'accion', accion: 'guardar', dominio: 'pedidos.ejemplo.com', cantidad: 1, desde: now, hasta: now }])
    expect(r2.status).toBe(409) // en pausa: se descarta
    // Al reanudar, el mismo código de vinculación sigue sirviendo (no cambia de puerto).
    const resumed = await svc.resume()
    expect(resumed.bridge.token).toBe(st.bridge.token)
    const r3 = await send([{ tipo: 'accion', accion: 'deshacer', dominio: 'pedidos.ejemplo.com', cantidad: 1, desde: now, hasta: now }])
    expect(r3.status).toBe(200)
    await svc.finish()
    expect((await svc.getState()).bridge.port).toBeNull()
    const [sum] = await svc.listRecordings()
    const rec = await svc.getRecording(sum.id)
    expect(rec.evidence!.events.map((e) => (e.kind === 'accion' ? e.action : e.kind))).toEqual(['solicitud', 'pegar', 'deshacer'])
    const text = JSON.stringify(createStore(dir).buildCaptureFile([rec.id], 'P', 'Windows'))
    expect(text).not.toMatch(/TEXTO-PRUEBA-123|dni=|banco\.com|clientes/)
  })

  it('cadena completa: exportar e importar en el analista con el paso, la aplicación y la imagen; reimportar no duplica', async () => {
    await start()
    await svc.markStep('Bajar pedido')
    await vi.advanceTimersByTimeAsync(2000)
    disk.write('pedido-123.xlsx')
    await vi.advanceTimersByTimeAsync(2000)
    await svc.chooseWindow('window:7:0', 'Sistema de pedidos')
    await svc.captureImage(0)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    const file = createStore(dir).buildCaptureFile([sum.id], 'Persona 3', 'Windows')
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
      const evs = core.processes.get(pid, proc.process.id).captureEvents!
      const file1 = evs.find((e) => e.event.kind === 'archivo')!
      expect(file1.stepName).toBe('Bajar pedido')
      expect(file1.app).toBe('Excel')
      expect(file1.caseLabel).toBe('PED-7')
      const img = evs.find((e) => e.event.kind === 'imagen')!
      expect(img.hasImage).toBe(true)
      expect(core.processes.getCaptureImage(pid, img.recordingId, (img.event as { imageId: string }).imageId)).toMatch(/^data:image\/jpeg;base64,/)
      expect(evs.filter((e) => e.event.kind === 'imagen')).toHaveLength(1) // sin duplicar
    } finally {
      core.close()
    }
  })
})
