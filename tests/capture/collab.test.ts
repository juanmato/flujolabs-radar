import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  clipboard: { readText: () => '' },
  dialog: {},
  powerMonitor: { getSystemIdleTime: () => 0 }
}))
// Sin procesos auxiliares reales (osascript, PowerShell, xdotool).
vi.mock('../../src/main/capture/providers', () => ({
  createProvider: () => ({
    support: () => ({ foregroundApp: true, note: null }),
    current: async () => 'Excel',
    dispose: () => {}
  })
}))

import { createCollabService, osLabel, type CollabService } from '../../src/main/capture/collab'
import type { CollabState } from '../../src/shared/types'

let dir: string
let svc: CollabService
let emitted: CollabState[]
let win: Record<string, unknown> | null

function fakeWindow() {
  let bounds = { x: 10, y: 10, width: 1280, height: 820 }
  return {
    isDestroyed: () => false,
    getBounds: () => bounds,
    setBounds: (b: typeof bounds) => { bounds = b },
    isAlwaysOnTop: () => false,
    setAlwaysOnTop: () => {},
    getMinimumSize: () => [360, 240],
    setMinimumSize: () => {},
    isMaximized: () => false,
    isFullScreen: () => false
  }
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-03-02T10:00:00.000Z') })
  dir = mkdtempSync(join(tmpdir(), 'radarcollab-'))
  emitted = []
  win = fakeWindow()
  svc = createCollabService({ dataDir: dir, getWindow: () => win as never, emit: (s) => emitted.push(s) })
  await svc.acceptConsent('Persona 3')
})
afterEach(() => {
  svc.dispose()
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

const guided = { processId: 'p1', processName: 'Facturación', caseId: 'c1' }

describe('servicio del colaborador', () => {
  it('si falla la escritura al terminar, la grabación no se pierde: queda en pausa y se puede reintentar', async () => {
    await svc.startGuided(guided)
    await svc.markStep('Abrir')
    await vi.advanceTimersByTimeAsync(6000) // tres muestreos
    expect((await svc.getState()).recording!.activeSeconds).toBe(6)

    // Un archivo donde debería ir la carpeta de grabaciones hace fallar el guardado.
    writeFileSync(join(dir, 'recordings'), 'x')
    await expect(svc.finish()).rejects.toThrow(/No se pudo guardar la grabación/)

    const st = await svc.getState()
    expect(st.recording).not.toBeNull()
    expect(st.recording!.paused).toBe(true)
    expect(st.recording!.activeSeconds).toBe(6)
    expect(st.recording!.currentStep).toBe('Abrir')
    expect(existsSync(join(dir, 'active.json'))).toBe(true)
    // No se puede pisar con otra grabación.
    await expect(svc.startPassive()).rejects.toThrow(/Ya hay una grabación/)

    rmSync(join(dir, 'recordings'))
    const done = await svc.finish()
    expect(done.recording).toBeNull()
    expect(existsSync(join(dir, 'active.json'))).toBe(false)
    const list = await svc.listRecordings()
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ activeSeconds: 6, nSteps: 1, processName: 'Facturación' })
  })

  it('al cerrarse la ventana pausa la grabación en curso, la guarda y avisa', async () => {
    await svc.startGuided(guided)
    await vi.advanceTimersByTimeAsync(4000)
    await svc.setCompact(true)
    expect((await svc.getState()).compact).toBe(true)

    win = null
    emitted.length = 0
    svc.onWindowClosed()

    const st = await svc.getState()
    expect(st.recording!.paused).toBe(true)
    expect(st.compact).toBe(false)
    expect(emitted.at(-1)!.recording!.paused).toBe(true)
    // En pausa no se sigue registrando.
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await svc.getState()).recording!.activeSeconds).toBe(4)
    // El autoguardado quedó en disco.
    expect(existsSync(join(dir, 'active.json'))).toBe(true)

    // Con una ventana nueva la ventana chica arranca de cero (no restaura medidas de la ventana vieja).
    win = fakeWindow()
    expect((await svc.setCompact(false)).compact).toBe(false)
    expect((await svc.setCompact(true)).compact).toBe(true)
  })

  it('onWindowClosed no lanza sin grabación ni con una grabación ya pausada', async () => {
    expect(() => svc.onWindowClosed()).not.toThrow()
    expect((await svc.getState()).recording).toBeNull()
    await svc.startPassive()
    await svc.pause()
    expect(() => svc.onWindowClosed()).not.toThrow()
    expect((await svc.getState()).recording!.paused).toBe(true)
  })

  it('C3: con un kit cargado, la grabación queda marcada con el diagnóstico del kit (y sobrevive al autoguardado)', async () => {
    svc.dispose()
    const kit = { format: 'radarkit', version: 1, projectId: 'proj-A', projectName: 'Diagnóstico A', client: 'Cliente A', processes: [], suggestedApps: [] }
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ consentAccepted: true, alias: 'Persona 3', allowlist: [], allowAll: true, kit, knownApps: [] }))
    svc = createCollabService({ dataDir: dir, getWindow: () => win as never, emit: (s) => emitted.push(s) })
    await svc.startGuided(guided)
    await vi.advanceTimersByTimeAsync(4000)
    // Se cierra la aplicación a mitad de grabación y se recupera del autoguardado.
    svc.dispose()
    svc = createCollabService({ dataDir: dir, getWindow: () => win as never, emit: (s) => emitted.push(s) })
    expect((await svc.getState()).recording).not.toBeNull()
    await svc.finish()
    const [sum] = await svc.listRecordings()
    expect((await svc.getRecording(sum.id)).projectId).toBe('proj-A')
  })

  it('C3: sin kit, la grabación lleva projectId null', async () => {
    await svc.startPassive()
    await vi.advanceTimersByTimeAsync(2000)
    await svc.finish()
    const [sum] = await svc.listRecordings()
    expect((await svc.getRecording(sum.id)).projectId).toBeNull()
  })

  it('C10: "Excel" detectado cuenta como permitido si la lista dice "Microsoft Excel"', async () => {
    await svc.updateConfig({ allowlist: ['Microsoft Excel'], allowAll: false })
    await svc.startPassive()
    await vi.advanceTimersByTimeAsync(4000)
    expect((await svc.getState()).recording!.appTotals).toEqual([{ app: 'Excel', seconds: 4 }])
    await svc.discard()
    await svc.updateConfig({ allowlist: ['Outlook'], allowAll: false })
    await svc.startPassive()
    await vi.advanceTimersByTimeAsync(4000)
    expect((await svc.getState()).recording!.appTotals).toEqual([{ app: 'Otra aplicación', seconds: 4 }])
  })

  it('el sistema operativo que viaja es solo el nombre, sin versión', () => {
    expect(osLabel('win32')).toBe('Windows')
    expect(osLabel('darwin')).toBe('macOS')
    expect(osLabel('linux')).toBe('Linux')
    expect(osLabel()).not.toMatch(/\d/)
  })
})
