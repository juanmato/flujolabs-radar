import { describe, it, expect } from 'vitest'
import { createProgramTracker, PROGRAM_FAIL_LIMIT } from '../../src/main/capture/programs'
import { createImageCapturer } from '../../src/main/capture/imageCapture'
import { parseWindowsProcs, buildWindowsScript } from '../../src/main/capture/providers'
import type { EvidenceEvent } from '../../src/shared/evidence'
import { MAX_IMAGES_PER_RECORDING, sanitizeEvidenceEvent } from '../../src/shared/evidence'

const now = () => new Date('2026-12-01T10:00:00.000Z')

describe('programas elegidos', () => {
  function setup(allowed = ['Excel', 'Microsoft Edge']) {
    const events: EvidenceEvent[] = []
    let n = 0
    const t = createProgramTracker({ now, newId: () => `pg_${++n}`, step: () => 'Pegar datos', allow: (a) => allowed.includes(a), onEvent: (e) => events.push(e) })
    const log = () => events.map((e) => (e.kind === 'programa' ? `${e.action}:${e.app}` : `hueco${e.kind === 'hueco' && e.endedAt ? '-cerrado' : ''}`))
    return { t, events, log }
  }

  it('dos libros de Excel, alternar con Edge y cerrar uno: Excel sigue abierto; los no elegidos no aparecen', () => {
    const { t, log, events } = setup()
    t.update(['Excel', 'Banco Personal', 'Explorador de archivos'])
    t.update(['Excel', 'Banco Personal']) // mismo proceso con dos libros
    t.update(['Excel', 'Microsoft Edge'])
    t.update(['Excel', 'Microsoft Edge']) // se cerró un libro: el programa sigue
    t.update(['Microsoft Edge'])
    expect(log()).toEqual(['ya_abierto:Excel', 'abierto:Microsoft Edge', 'cerrado:Excel'])
    expect(JSON.stringify(events)).not.toContain('Banco')
    for (const e of events) expect(typeof sanitizeEvidenceEvent(e)).toBe('object')
  })

  it('sin listado varias veces: hueco visible; al volver, referencia nueva sin repetir «ya abierto»', () => {
    const { t, log } = setup()
    t.update(['Excel'])
    for (let i = 0; i < PROGRAM_FAIL_LIMIT; i++) t.update(null)
    t.update(['Excel', 'Microsoft Edge'])
    t.update(['Excel'])
    expect(log()).toEqual(['ya_abierto:Excel', 'hueco', 'hueco-cerrado', 'cerrado:Microsoft Edge'])
  })

  it('grabación recuperada: no repite los ya abiertos', () => {
    const events: EvidenceEvent[] = []
    const t = createProgramTracker({ now, newId: () => 'x', step: () => null, allow: () => true, onEvent: (e) => events.push(e), baselined: true })
    t.update(['Excel'])
    expect(events).toEqual([])
  })

  it('Windows: lee la lista de programas de la línea de PowerShell y el script nunca pide títulos', () => {
    expect(parseWindowsProcs('{"name":"Excel","procs":["Microsoft Excel","EXCEL.EXE","msedge"]}')).toEqual(['Excel', 'Microsoft Edge', 'Microsoft Excel'])
    expect(parseWindowsProcs('{"name":"Excel","procs":"msedge"}')).toEqual(['Microsoft Edge'])
    expect(parseWindowsProcs('{"name":"Excel"}')).toBeNull()
    expect(parseWindowsProcs('basura')).toBeNull()
    const s = buildWindowsScript(1000)
    expect(s).toContain('MainWindowHandle')
    expect(s).not.toMatch(/MainWindowTitle|GetWindowText/)
  })
})

describe('imágenes de una ventana elegida', () => {
  function setup(grab: (id: string) => Promise<{ jpeg: Uint8Array; width: number; height: number } | null>) {
    const events: EvidenceEvent[] = []
    const saved = new Map<string, Uint8Array>()
    const timers: Array<{ fn: () => void; cancelled: boolean }> = []
    let n = 0
    const c = createImageCapturer({
      grab,
      save: (rec, id, b) => saved.set(`${rec}/${id}`, b),
      now,
      newId: () => `im_${++n}`,
      step: () => 'Revisar',
      onEvent: (e) => events.push(e),
      setTimer: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return t },
      clearTimer: (t) => { (t as { cancelled: boolean }).cancelled = true }
    })
    const fire = async () => { for (const t of timers.splice(0)) if (!t.cancelled) t.fn(); await new Promise((r) => setTimeout(r, 0)) }
    return { c, events, saved, fire }
  }
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])

  it('sin ventana elegida no se toma nada; con ventana guarda la imagen aparte y el evento lleva el nombre elegido, no el título', async () => {
    const { c, events, saved } = setup(async () => ({ jpeg, width: 800, height: 600 }))
    await expect(c.schedule('rec1', 0, 'boton')).rejects.toThrow(/elegí la ventana/)
    c.choose('window:42:0', '  Sistema de pedidos ')
    await c.schedule('rec1', 0, 'boton')
    expect(saved.size).toBe(1)
    const e = events[0]
    expect(e.kind === 'imagen' && e.window).toBe('Sistema de pedidos')
    expect(JSON.stringify(e)).not.toContain('window:42')
    expect(typeof sanitizeEvidenceEvent(e)).toBe('object')
  })

  it('ventana fuera de alcance: la imagen se descarta y queda un hueco', async () => {
    const { c, events, saved } = setup(async () => null)
    c.choose('w', 'Ventana')
    await c.schedule('rec1', 0, 'boton')
    expect(saved.size).toBe(0)
    expect(events.map((e) => e.kind === 'hueco' && e.reason)).toEqual(['fuera_de_alcance'])
  })

  it('con espera: pausar (cancelar) antes de que venza descarta la imagen; cambiar de ventana también', async () => {
    const { c, saved, fire } = setup(async () => ({ jpeg, width: 10, height: 10 }))
    c.choose('w', 'Ventana')
    await c.schedule('rec1', 3, 'boton')
    expect(c.countdown()).toBe(3)
    c.cancel()
    await fire()
    expect(saved.size).toBe(0)
    await c.schedule('rec1', 3, 'boton')
    c.choose('otra', 'Otra')
    await fire()
    expect(saved.size).toBe(0)
    await c.schedule('rec1', 3, 'boton')
    await fire()
    expect(saved.size).toBe(1)
  })

  it('tope de imágenes por grabación', async () => {
    const { c, events } = setup(async () => ({ jpeg, width: 10, height: 10 }))
    c.choose('w', 'V')
    c.reset(MAX_IMAGES_PER_RECORDING)
    c.choose('w', 'V')
    await c.schedule('rec1', 0, 'boton')
    expect(events.map((e) => e.kind === 'hueco' && e.reason)).toEqual(['limite'])
  })
})
