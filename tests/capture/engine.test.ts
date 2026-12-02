import { describe, it, expect } from 'vitest'
import { appMatches, createEngine, foldName, OTHER_APP, UNKNOWN_APP } from '../../src/main/capture/engine'

function setup() {
  let t = Date.parse('2026-03-02T10:00:00.000Z')
  let n = 0
  const eng = createEngine({ now: () => new Date(t), newId: () => `id-${++n}` })
  const adv = (s: number) => {
    t += s * 1000
  }
  const allowAll = () => true
  const tick = (app: string | null, o: { idle?: number; clip?: boolean; allow?: (a: string) => boolean; dt?: number } = {}) => {
    adv(o.dt ?? 2)
    eng.tick({ app, idleSeconds: o.idle ?? 0, clipboardChanged: !!o.clip, allow: o.allow ?? allowAll })
  }
  return { eng, adv, tick }
}
const info = { processId: 'p1', processName: 'Facturación', caseId: 'c1' }

describe('engine', () => {
  it('segmenta por aplicación y suma segundos activos', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    for (let i = 0; i < 5; i++) tick('Excel')
    for (let i = 0; i < 3; i++) tick('Outlook')
    tick('Excel')
    const r = eng.finish()
    expect(r.segments.map((s) => [s.app, s.activeSeconds])).toEqual([['Excel', 10], ['Outlook', 6], ['Excel', 2]])
    expect(r.segments[0].startedAt).toBe('2026-03-02T10:00:00.000Z')
    expect(r.segments[0].endedAt).toBe('2026-03-02T10:00:10.000Z')
    expect(r.processId).toBe('p1')
    expect(r.id).toBe('id-1')
  })

  it('cierra el segmento con inactividad >= 60 s y no suma ese tiempo', () => {
    const { eng, tick } = setup()
    eng.start('passive', { processId: null, processName: null, caseId: null })
    tick('Excel')
    tick('Excel', { idle: 59 })
    tick('Excel', { idle: 60 })
    tick('Excel', { idle: 120 })
    tick('Excel', { idle: 0 })
    const r = eng.finish()
    expect(r.segments.map((s) => s.activeSeconds)).toEqual([4, 2])
    expect(eng.snapshot()).toBeNull()
  })

  it('en pausa no registra nada, cierra el segmento y excluye la pausa del tiempo transcurrido', () => {
    const { eng, tick, adv } = setup()
    eng.start('guided', info)
    tick('Excel')
    tick('Excel')
    eng.pause()
    expect(eng.snapshot()!.paused).toBe(true)
    adv(300)
    tick('Excel')
    tick('Word')
    eng.resume()
    tick('Excel')
    const snap = eng.snapshot()!
    expect(snap.elapsedSeconds).toBe(6)
    expect(snap.activeSeconds).toBe(6)
    const r = eng.finish()
    expect(r.segments.map((s) => [s.app, s.activeSeconds])).toEqual([['Excel', 4], ['Excel', 2]])
  })

  it('pasos: el primero empieza al marcarlo y el último se cierra al terminar', () => {
    const { eng, tick, adv } = setup()
    eng.start('guided', info)
    tick('Excel')
    eng.markStep('Abrir planilla')
    tick('Excel')
    adv(1)
    eng.markStep('Enviar mail')
    expect(eng.snapshot()!.currentStep).toBe('Enviar mail')
    tick('Outlook')
    const r = eng.finish()
    expect(r.steps).toHaveLength(2)
    expect(r.steps[0].name).toBe('Abrir planilla')
    expect(r.steps[0].startedAt).toBe('2026-03-02T10:00:02.000Z')
    expect(r.steps[0].endedAt).toBe(r.steps[1].startedAt)
    expect(r.steps[1].endedAt).toBe(r.endedAt)
  })

  it('marcar un paso corta el tramo abierto: ningún tramo cruza el límite de un paso', () => {
    const { eng, tick, adv } = setup()
    eng.start('guided', info)
    eng.markStep('Paso 1') // 10:00:00
    for (let i = 0; i < 5; i++) tick('Excel') // hasta 10:00:10
    adv(1)
    eng.markStep('Paso 2') // 10:00:11, sin cambiar de aplicación
    for (let i = 0; i < 5; i++) tick('Excel') // el primer tick suma 2 s desde la marca
    const r = eng.finish()
    expect(r.segments.map((s) => [s.app, s.startedAt.slice(11, 19), s.endedAt.slice(11, 19), s.activeSeconds])).toEqual([
      ['Excel', '10:00:00', '10:00:11', 11],
      ['Excel', '10:00:11', '10:00:21', 10]
    ])
    // Cada tramo empieza dentro de su paso (el importador asigna por instante de inicio).
    for (const [i, g] of r.segments.entries()) {
      expect(g.startedAt >= r.steps[i].startedAt && g.startedAt < r.steps[i].endedAt).toBe(true)
    }
    // No se pierde ni se duplica tiempo al cortar.
    expect(r.segments.reduce((a, g) => a + g.activeSeconds, 0)).toBe(21)
  })

  it('marcar un paso sin tramo abierto: el próximo tramo arranca en el paso nuevo', () => {
    const { eng, tick, adv } = setup()
    eng.start('guided', info)
    adv(1)
    eng.markStep('A') // 10:00:01, antes del primer muestreo
    tick('Excel')
    const r = eng.finish()
    expect(r.segments).toHaveLength(1)
    expect(r.segments[0].startedAt).toBe(r.steps[0].startedAt)
    expect(r.segments[0].activeSeconds).toBe(2)
  })

  it('marcar un paso conserva los cambios del portapapeles en el tramo que se cierra', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Excel', { clip: true })
    eng.markStep('A')
    tick('Excel')
    expect(eng.finish().segments.map((s) => s.clipboardChanges)).toEqual([1, 0])
  })

  it('marcar un paso en pausa no abre tramos ni suma tiempo', () => {
    const { eng, tick, adv } = setup()
    eng.start('guided', info)
    tick('Excel')
    eng.pause()
    adv(300)
    eng.markStep('A')
    expect(eng.snapshot()!.elapsedSeconds).toBe(2)
    expect(eng.snapshot()!.currentApp).toBeNull()
    eng.resume()
    tick('Excel')
    const r = eng.finish()
    expect(r.segments.map((s) => s.activeSeconds)).toEqual([2, 2])
  })

  it('lista permitida: lo que no está permitido figura como Otra aplicación; null como Desconocida', () => {
    const { eng, tick } = setup()
    eng.start('passive', { processId: null, processName: null, caseId: null })
    const allow = (a: string) => foldName(a) === foldName('EXCEL')
    tick('Excel', { allow })
    tick('Banco Santander', { allow })
    tick('Facebook', { allow }) // misma etiqueta: continúa el segmento
    tick(null, { allow })
    const r = eng.finish()
    expect(r.segments.map((s) => [s.app, s.activeSeconds])).toEqual([['Excel', 2], [OTHER_APP, 4], [UNKNOWN_APP, 2]])
    expect(JSON.stringify(r)).not.toMatch(/Santander|Facebook/)
  })

  it('foldName ignora mayúsculas y acentos', () => {
    expect(foldName('  Configuración  del Sistema ')).toBe(foldName('configuracion del sistema'))
  })

  it('cuenta cambios del portapapeles por segmento (solo cantidad)', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Excel')
    tick('Excel', { clip: true })
    tick('Excel', { clip: true })
    tick('Word', { clip: true })
    tick('Word')
    const r = eng.finish()
    expect(r.segments.map((s) => s.clipboardChanges)).toEqual([2, 1])
  })

  it('descarta segmentos con 0 segundos activos', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Excel', { dt: 0.3 })
    tick('Word', { dt: 2 })
    const r = eng.finish()
    expect(r.segments.map((s) => s.app)).toEqual(['Word'])
    const e2 = setup()
    e2.eng.start('guided', info)
    expect(e2.eng.finish().segments).toEqual([])
  })

  it('un salto grande de reloj (suspensión) no suma más de 10 s', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Excel', { dt: 3600 })
    expect(eng.snapshot()!.activeSeconds).toBe(10)
  })

  it('appTotals ordenado por segundos desc y snapshot incluye el segmento abierto', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Word')
    for (let i = 0; i < 3; i++) tick('Excel')
    tick('Word')
    const s = eng.snapshot()!
    expect(s.appTotals).toEqual([{ app: 'Word', seconds: 4 }, { app: 'Excel', seconds: 6 }].sort((a, b) => b.seconds - a.seconds))
    expect(s.currentApp).toBe('Word')
  })

  it('errores en español: iniciar dos veces, nota vacía, sin grabación', () => {
    const { eng } = setup()
    expect(() => eng.finish()).toThrow(/No hay ninguna grabación/)
    eng.start('guided', info)
    expect(() => eng.start('guided', info)).toThrow(/Ya hay una grabación/)
    expect(() => eng.addNote('   ')).toThrow(/vacía/)
    expect(() => eng.markStep('')).toThrow(/paso/)
    eng.addNote('  hola  ')
    expect(eng.snapshot()!.notes[0].text).toBe('hola')
  })

  it('discard descarta y serialize/restore recupera en pausa', () => {
    const { eng, tick } = setup()
    eng.start('guided', info)
    tick('Excel')
    eng.markStep('A')
    tick('Excel')
    const saved = JSON.parse(JSON.stringify(eng.serialize()))
    const other = createEngine({ now: () => new Date('2026-03-02T11:00:00.000Z'), newId: () => 'x' })
    other.restore(saved)
    const s = other.snapshot()!
    expect(s.paused).toBe(true)
    expect(s.activeSeconds).toBe(4)
    expect(s.currentStep).toBe('A')
    other.resume()
    other.tick({ app: 'Excel', idleSeconds: 0, clipboardChanged: false, allow: () => true })
    expect(other.snapshot()!.activeSeconds).toBe(4) // 0 s desde el reanudado
    eng.discard()
    expect(eng.snapshot()).toBeNull()
    expect(eng.serialize()).toBeNull()
  })
})

describe('C3: projectId de la grabación', () => {
  it('guarda el projectId recibido al empezar y lo conserva al restaurar', () => {
    const { eng, tick } = setup()
    eng.start('guided', { ...info, projectId: 'proj-1' })
    tick('Excel')
    const saved = eng.serialize()
    eng.discard()
    eng.restore(saved)
    expect(eng.finish().projectId).toBe('proj-1')
  })

  it('sin projectId queda null (también desde un autoguardado viejo sin el campo)', () => {
    const { eng, tick } = setup()
    eng.start('passive', { processId: null, processName: null, caseId: null })
    tick('Excel')
    expect(eng.finish().projectId).toBeNull()
    eng.start('passive', { processId: null, processName: null, caseId: null })
    const old = eng.serialize()!
    delete (old as { projectId?: unknown }).projectId
    eng.discard()
    eng.restore(old)
    expect(eng.finish().projectId).toBeNull()
  })
})

describe('C10: appMatches (lista de aplicaciones permitidas)', () => {
  it('acepta igualdad sin mayúsculas ni acentos', () => {
    expect(appMatches('Word', 'word')).toBe(true)
    expect(appMatches('Facturación', 'FACTURACION')).toBe(true)
    expect(appMatches('  Google   Chrome ', 'google chrome')).toBe(true)
  })

  it('acepta que uno contenga al otro como palabra completa, en cualquier sentido', () => {
    expect(appMatches('Microsoft Word', 'Word')).toBe(true)
    expect(appMatches('Word', 'Microsoft Word')).toBe(true)
    expect(appMatches('Microsoft Excel', 'excel')).toBe(true)
    expect(appMatches('Google Chrome Beta', 'Google Chrome')).toBe(true)
    expect(appMatches('Microsoft Outlook (nuevo)', 'Outlook')).toBe(true)
  })

  it('no acepta partes de palabra ni secuencias desordenadas', () => {
    expect(appMatches('WordPad', 'Word')).toBe(false)
    expect(appMatches('Microsoft Word', 'Words')).toBe(false)
    expect(appMatches('Excelsior', 'Excel')).toBe(false)
    expect(appMatches('Chrome Google', 'Google Chrome')).toBe(false)
    expect(appMatches('Microsoft Word', 'Microsoft Excel')).toBe(false)
  })

  it('no hay coincidencia parcial con nombres de menos de 3 letras', () => {
    expect(appMatches('SAP GUI', 'GU')).toBe(false)
    expect(appMatches('Visual Studio Code', 'VS')).toBe(false)
    expect(appMatches('PC', 'pc')).toBe(true) // exacta sí
    expect(appMatches('SAP GUI', 'SAP')).toBe(true)
  })

  it('nombres vacíos nunca coinciden', () => {
    expect(appMatches('', '')).toBe(false)
    expect(appMatches('Word', '   ')).toBe(false)
  })
})
