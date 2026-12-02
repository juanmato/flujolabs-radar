import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createStore, defaultConfig, parseKit, writeAtomic } from '../../src/main/capture/store'
import { createEngine } from '../../src/main/capture/engine'
import type { Recording } from '../../src/shared/types'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'radarcap-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const rec = (id: string, startedAt: string, segs: [string, number][] = [['Excel', 30]]): Recording => ({
  id, kind: 'guided', processId: 'p', processName: 'Facturación', caseId: 'c', startedAt, endedAt: startedAt,
  steps: [{ name: 'A', startedAt, endedAt: startedAt }], notes: [],
  segments: segs.map(([app, activeSeconds]) => ({ app, startedAt, endedAt: startedAt, activeSeconds, clipboardChanges: 1 }))
})

const kit = {
  format: 'radarkit', version: 1, projectId: 'pr1', projectName: 'Proyecto', client: 'ACME',
  processes: [{ id: 'p1', name: 'Facturación', steps: ['Abrir', 'Enviar'] }], suggestedApps: ['Excel']
}

describe('store', () => {
  it('configuración: ida y vuelta y valores por defecto', () => {
    const s = createStore(join(dir, 'collab'))
    expect(s.loadConfig()).toEqual(defaultConfig())
    const c = { ...defaultConfig(), consentAccepted: true, alias: 'Ana', allowlist: ['Excel'], knownApps: ['Excel', 'Banco'], kit: parseKit(JSON.stringify(kit)) }
    s.saveConfig(c)
    expect(s.loadConfig()).toEqual(c)
  })

  it('config corrupta vuelve a los valores por defecto', () => {
    const s = createStore(dir)
    writeFileSync(join(dir, 'config.json'), '{no es json')
    expect(s.loadConfig()).toEqual(defaultConfig())
  })

  it('grabaciones: guardar, listar, obtener, borrar; resúmenes por fecha desc', () => {
    const s = createStore(dir)
    s.saveRecording(rec('a', '2026-03-01T10:00:00.000Z', [['Excel', 30], ['Word', 50]]))
    s.saveRecording(rec('b', '2026-03-03T10:00:00.000Z'))
    s.saveRecording(rec('c', '2026-03-02T10:00:00.000Z'))
    const sums = s.summaries()
    expect(sums.map((x) => x.id)).toEqual(['b', 'c', 'a'])
    expect(sums[2]).toMatchObject({ activeSeconds: 80, nSteps: 1, apps: ['Word', 'Excel'] })
    expect(s.getRecording('a').id).toBe('a')
    s.deleteRecording('a')
    expect(() => s.getRecording('a')).toThrow(/No se encontró/)
    expect(s.summaries()).toHaveLength(2)
    expect(readdirSync(join(dir, 'recordings')).some((f) => f.endsWith('.tmp'))).toBe(false)
  })

  it('rechaza ids con rutas (path traversal)', () => {
    const s = createStore(dir)
    expect(() => s.getRecording('../config')).toThrow()
    expect(() => s.saveRecording(rec('../x', '2026-03-01T10:00:00.000Z'))).toThrow()
  })

  it('buildCaptureFile solo incluye lo elegido y nunca knownApps', () => {
    const s = createStore(dir)
    s.saveConfig({ ...defaultConfig(), knownApps: ['Banco Secreto'], alias: 'Ana' })
    s.saveRecording(rec('a', '2026-03-01T10:00:00.000Z'))
    s.saveRecording(rec('b', '2026-03-02T10:00:00.000Z'))
    const f = s.buildCaptureFile(['b', 'zzz'], 'Ana', 'macOS 25')
    expect(f).toMatchObject({ format: 'radarcap', version: 1, collaborator: 'Ana', os: 'macOS 25' })
    expect(f.recordings.map((r) => r.id)).toEqual(['b'])
    expect(JSON.stringify(f)).not.toContain('Banco Secreto')
    expect(() => s.buildCaptureFile([], 'Ana', 'x')).toThrow(/al menos una/)
    expect(() => s.buildCaptureFile(['nope'], 'Ana', 'x')).toThrow(/No se encontraron/)
  })

  it('autoguardado: guardar/cargar/limpiar el estado del motor', () => {
    const s = createStore(dir)
    let t = Date.parse('2026-03-02T10:00:00Z')
    const e = createEngine({ now: () => new Date(t), newId: () => 'r1' })
    e.start('passive', { processId: null, processName: null, caseId: null })
    t += 2000
    e.tick({ app: 'Excel', idleSeconds: 0, clipboardChanged: false, allow: () => true })
    s.saveActive(e.serialize()!)
    const back = s.loadActive()!
    expect(back.id).toBe('r1')
    const e2 = createEngine({ now: () => new Date(t), newId: () => 'z' })
    e2.restore(back)
    expect(e2.snapshot()!.activeSeconds).toBe(2)
    s.clearActive()
    expect(s.loadActive()).toBeNull()
  })

  it('clearAll borra grabaciones, configuración y autoguardado', () => {
    const s = createStore(dir)
    s.saveConfig({ ...defaultConfig(), consentAccepted: true })
    s.saveRecording(rec('a', '2026-03-01T10:00:00.000Z'))
    s.saveActive({ id: 'x', startedAt: 'y' } as never)
    s.clearAll()
    expect(existsSync(join(dir, 'config.json'))).toBe(false)
    expect(existsSync(join(dir, 'active.json'))).toBe(false)
    expect(s.summaries()).toEqual([])
    expect(s.loadConfig()).toEqual(defaultConfig())
  })
})

describe('writeAtomic', () => {
  const err = (code: string) => Object.assign(new Error(code), { code })

  it('reintenta el renombrado ante EPERM/EBUSY y termina guardando', () => {
    const target = join(dir, 'x.json')
    let calls = 0
    writeAtomic(target, { a: 1 }, (from, to) => {
      if (++calls < 3) throw err(calls === 1 ? 'EPERM' : 'EBUSY')
      renameSync(from, to)
    })
    expect(calls).toBe(3)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ a: 1 })
    expect(readdirSync(dir).some((f) => f.endsWith('.tmp'))).toBe(false)
  })

  it('si el renombrado falla siempre, lanza y no deja el temporal', () => {
    let calls = 0
    expect(() => writeAtomic(join(dir, 'x.json'), { a: 1 }, () => { calls++; throw err('EBUSY') })).toThrow(/EBUSY/)
    expect(calls).toBe(5)
    expect(readdirSync(dir)).toEqual([])
  })

  it('un error que no es de bloqueo no se reintenta', () => {
    let calls = 0
    expect(() => writeAtomic(join(dir, 'x.json'), { a: 1 }, () => { calls++; throw err('ENOSPC') })).toThrow(/ENOSPC/)
    expect(calls).toBe(1)
    expect(readdirSync(dir)).toEqual([])
  })
})

describe('parseKit', () => {
  it('acepta un kit válido', () => {
    const k = parseKit(JSON.stringify(kit))
    expect(k.processes[0].steps).toEqual(['Abrir', 'Enviar'])
  })
  it('completa campos opcionales', () => {
    const { client: _c, suggestedApps: _s, ...rest } = kit
    const k = parseKit(JSON.stringify(rest))
    expect(k.client).toBe('')
    expect(k.suggestedApps).toEqual([])
  })
  it('errores en español', () => {
    expect(() => parseKit('no json')).toThrow(/no se pudo leer/)
    expect(() => parseKit(JSON.stringify({ ...kit, format: 'otro' }))).toThrow(/no es un kit/)
    expect(() => parseKit(JSON.stringify({ ...kit, version: 2 }))).toThrow(/versión/)
    expect(() => parseKit(JSON.stringify({ ...kit, processes: 'x' }))).toThrow(/lista de procesos/)
    expect(() => parseKit(JSON.stringify({ ...kit, processes: [{ id: 1 }] }))).toThrow(/proceso número 1/)
    expect(() => parseKit(JSON.stringify({ ...kit, projectId: undefined }))).toThrow(/incompleto/)
    expect(() => parseKit('[]')).toThrow(/no es un kit/)
  })
})
