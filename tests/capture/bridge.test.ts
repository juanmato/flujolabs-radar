import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { request } from 'http'
import { createBridge, pairingCode, siteAllowed, MAX_BODY_BYTES, type BridgeSession } from '../../src/main/capture/bridge'
import type { EvidenceEvent } from '../../src/shared/evidence'

const TOKEN = 'secreto-de-prueba-1234'
const NOW = new Date('2026-12-01T12:00:00.000Z')
const EXT = 'chrome-extension://abcdefghijklmnop'

let session: BridgeSession | null
let received: EvidenceEvent[][]
let seen: number
let port: number
let n: number
const bridge = createBridge({
  token: () => TOKEN,
  session: () => session,
  onEvents: (e) => received.push(e),
  onSeen: () => seen++,
  now: () => NOW,
  newId: () => `ev-${++n}`
})

const url = (p: string): string => `http://127.0.0.1:${port}${p}`
const headers = (extra: Record<string, string> = {}): Record<string, string> => ({ 'X-Radar-Token': TOKEN, 'Content-Type': 'application/json', Origin: EXT, ...extra })
const post = (eventos: unknown[], h: Record<string, string> = {}): Promise<Response> =>
  fetch(url('/v1/eventos'), { method: 'POST', headers: headers(h), body: JSON.stringify({ eventos }) })

const solicitud = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  tipo: 'solicitud',
  dominio: 'pedidos.ejemplo.com',
  metodo: 'GET',
  estado: 200,
  error: null,
  duracionMs: 120,
  cantidad: 3,
  desde: '2026-12-01T11:59:00.000Z',
  hasta: '2026-12-01T11:59:08.000Z',
  fondo: false,
  ...over
})
const accion = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  tipo: 'accion',
  accion: 'pegar',
  dominio: 'ejemplo.com',
  cantidad: 2,
  desde: '2026-12-01T11:59:30.000Z',
  hasta: '2026-12-01T11:59:31.000Z',
  ...over
})

beforeEach(async () => {
  session = { sites: ['ejemplo.com'], step: 'Cargar pedido' }
  received = []
  seen = 0
  n = 0
  port = (await bridge.start(0)) as number
  expect(port).toBeGreaterThan(0)
})
afterEach(async () => {
  await bridge.stop()
  expect(bridge.port()).toBeNull()
})

describe('utilidades', () => {
  it('pairingCode y siteAllowed', () => {
    expect(pairingCode(47615, 'abc')).toBe('47615-abc')
    expect(siteAllowed('ejemplo.com', ['ejemplo.com'])).toBe(true)
    expect(siteAllowed('a.b.ejemplo.com', ['ejemplo.com'])).toBe(true)
    expect(siteAllowed('EJEMPLO.com.', ['ejemplo.com'])).toBe(true)
    expect(siteAllowed('evil-ejemplo.com', ['ejemplo.com'])).toBe(false)
    expect(siteAllowed('ejemplo.com.evil.net', ['ejemplo.com'])).toBe(false)
    expect(siteAllowed('ejemplo.com', [])).toBe(false)
  })
})

describe('autenticación y origen', () => {
  it('rechaza código incorrecto o ausente con 401', async () => {
    expect((await fetch(url('/v1/estado'), { headers: headers({ 'X-Radar-Token': 'otro' }) })).status).toBe(401)
    expect((await fetch(url('/v1/estado'), { headers: { Origin: EXT } })).status).toBe(401)
    expect((await post([solicitud()], { 'X-Radar-Token': 'x' })).status).toBe(401)
    expect(received).toEqual([])
    expect(seen).toBe(0)
  })

  it('rechaza pedidos de una página web aunque traigan el código', async () => {
    const r = await post([solicitud()], { Origin: 'https://ejemplo.com' })
    expect(r.status).toBe(403)
    expect(r.headers.get('access-control-allow-origin')).toBeNull()
    expect((await fetch(url('/v1/estado'), { headers: headers({ Origin: 'null' }) })).status).toBe(403)
    expect(received).toEqual([])
  })

  it('responde CORS solo a la extensión', async () => {
    const pre = await fetch(url('/v1/eventos'), { method: 'OPTIONS', headers: { Origin: EXT } })
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe(EXT)
    expect(pre.headers.get('access-control-allow-headers')).toContain('X-Radar-Token')
    const r = await fetch(url('/v1/estado'), { headers: headers() })
    expect(r.headers.get('access-control-allow-origin')).toBe(EXT)
    expect(seen).toBe(1)
  })

  it('solo acepta JSON', async () => {
    const r = await fetch(url('/v1/eventos'), { method: 'POST', headers: headers({ 'Content-Type': 'text/plain' }), body: '{}' })
    expect(r.status).toBe(415)
  })
})

describe('estado', () => {
  it('informa si se graba y los sitios', async () => {
    expect(await (await fetch(url('/v1/estado'), { headers: headers() })).json()).toEqual({ grabando: true, sitios: ['ejemplo.com'] })
    session = null
    expect(await (await fetch(url('/v1/estado'), { headers: headers() })).json()).toEqual({ grabando: false, sitios: [] })
  })
})

describe('eventos', () => {
  it('corta un cuerpo demasiado grande sin procesarlo', async () => {
    const big = JSON.stringify({ eventos: [solicitud({ relleno: 'x'.repeat(MAX_BODY_BYTES + 10) })] })
    const status = await fetch(url('/v1/eventos'), { method: 'POST', headers: headers(), body: big }).then(
      (r) => r.status,
      () => 'cortada'
    )
    expect([413, 'cortada']).toContain(status)
    expect(received).toEqual([])
  })

  it('corta un cuerpo grande enviado por partes sin Content-Length', async () => {
    const status = await new Promise<number | string>((resolve) => {
      const req = request({ host: '127.0.0.1', port, path: '/v1/eventos', method: 'POST', headers: { ...headers(), 'Transfer-Encoding': 'chunked' } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', () => resolve('cortada'))
      const chunk = 'x'.repeat(16 * 1024)
      for (let i = 0; i < 6; i++) req.write(chunk)
      req.end()
    })
    expect([413, 'cortada']).toContain(status)
    expect(received).toEqual([])
  })

  it('sin grabación responde 409 y no guarda nada', async () => {
    session = null
    const r = await post([solicitud(), accion()])
    expect(r.status).toBe(409)
    expect(received).toEqual([])
  })

  it('descarta dominios fuera de los sitios y acepta subdominios', async () => {
    const r = await post([solicitud(), solicitud({ dominio: 'otro.com' }), accion({ dominio: 'evil-ejemplo.com' }), accion()])
    expect(await r.json()).toEqual({ aceptados: 2, descartados: 2 })
    expect(received).toHaveLength(1)
    const [req, key] = received[0]
    expect(req).toEqual({
      id: 'ev-1',
      observedAt: '2026-12-01T11:59:00.000Z',
      step: 'Cargar pedido',
      origin: 'navegador',
      kind: 'solicitud',
      domain: 'pedidos.ejemplo.com',
      method: 'GET',
      status: 200,
      error: null,
      durationMs: 120,
      count: 3,
      lastAt: '2026-12-01T11:59:08.000Z',
      background: false
    })
    expect(key).toMatchObject({ origin: 'teclado', kind: 'accion', action: 'pegar', surface: 'ejemplo.com', count: 2, step: 'Cargar pedido' })
  })

  it('normaliza método, error y fondo', async () => {
    await post([solicitud({ metodo: 'propfind', estado: null, error: 'inventado', fondo: 'si' }), solicitud({ metodo: 'post', estado: 999 })])
    const [a, b] = received[0] as Extract<EvidenceEvent, { kind: 'solicitud' }>[]
    expect(a).toMatchObject({ method: 'OTRO', status: null, error: 'otro', background: false })
    expect(b).toMatchObject({ method: 'POST', status: null })
  })

  it('reemplaza horas fuera de ±10 min por la hora de Radar', async () => {
    await post([solicitud({ desde: '2020-01-01T00:00:00.000Z', hasta: '2099-01-01T00:00:00.000Z' }), accion({ desde: 'mañana', hasta: 42 })])
    const [a, b] = received[0]
    expect(a.observedAt).toBe(NOW.toISOString())
    expect((a as { lastAt: string }).lastAt).toBe(NOW.toISOString())
    expect(b.observedAt).toBe(NOW.toISOString())
    // hasta nunca queda antes que desde
    await post([accion({ desde: '2026-12-01T11:59:30.000Z', hasta: '2026-12-01T11:55:00.000Z' })])
    expect((received[1][0] as { lastAt: string }).lastAt).toBe('2026-12-01T11:59:30.000Z')
  })

  it('limita la cantidad de eventos por pedido', async () => {
    const r = await post(Array.from({ length: 250 }, () => accion()))
    expect(await r.json()).toEqual({ aceptados: 200, descartados: 50 })
  })

  it('nunca deja pasar campos extra ni texto', async () => {
    const SECRETO = 'TEXTO-PRUEBA-123'
    const extras = {
      url: `https://ejemplo.com/pedidos/7?q=${SECRETO}#${SECRETO}`,
      path: `/pedidos/${SECRETO}`,
      query: SECRETO,
      fragment: SECRETO,
      headers: { Authorization: SECRETO },
      body: SECRETO,
      texto: SECRETO,
      value: SECRETO,
      clipboard: SECRETO,
      id: SECRETO,
      step: SECRETO,
      observedAt: SECRETO
    }
    const r = await post([
      solicitud(extras),
      accion(extras),
      solicitud({ ...extras, metodo: SECRETO }),
      solicitud({ ...extras, dominio: SECRETO }),
      accion({ ...extras, accion: SECRETO }),
      accion({ ...extras, dominio: `${SECRETO}.ejemplo.com/x` })
    ])
    expect(await r.json()).toEqual({ aceptados: 3, descartados: 3 })
    const all = received.flat()
    expect(all).toHaveLength(3)
    expect(JSON.stringify(all)).not.toContain(SECRETO)
    expect(JSON.stringify(all).toLowerCase()).not.toContain(SECRETO.toLowerCase())
    for (const e of all) {
      for (const k of ['url', 'path', 'query', 'fragment', 'headers', 'body', 'texto', 'value', 'clipboard']) expect(e).not.toHaveProperty(k)
    }
    expect(all.map((e) => e.id)).toEqual(['ev-1', 'ev-2', 'ev-3'])
  })

  it('JSON inválido y rutas desconocidas', async () => {
    expect((await fetch(url('/v1/eventos'), { method: 'POST', headers: headers(), body: '{nope' })).status).toBe(400)
    expect((await fetch(url('/v1/eventos'), { method: 'POST', headers: headers(), body: '{"otra":1}' })).status).toBe(400)
    expect((await fetch(url('/v1/otra'), { headers: headers() })).status).toBe(404)
  })
})

describe('arranque', () => {
  it('si el puerto está ocupado usa otro y lo devuelve', async () => {
    const other = createBridge({ token: () => TOKEN, session: () => null, onEvents: () => {}, now: () => NOW, newId: () => 'x' })
    const p = await other.start(port)
    expect(p).not.toBeNull()
    expect(p).not.toBe(port)
    expect(other.port()).toBe(p)
    await other.stop()
  })
})
