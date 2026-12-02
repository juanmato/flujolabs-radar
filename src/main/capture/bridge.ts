// Puente local entre Radar y la extensión del navegador (entregas 4 y 5).
// Escucha solo en 127.0.0.1. La extensión informa solicitudes (dominio, método, estado, duración) y acciones
// (pegar, guardar, escritura agregada) de los sitios que la persona eligió. Nada de cuerpos, cabeceras, consultas,
// rutas ni texto: cada evento se reconstruye campo por campo y pasa por sanitizeEvidenceEvent.
// Nunca lanza; nunca registra el código ni el cuerpo de los pedidos.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import { createHash, timingSafeEqual } from 'crypto'
import type { AddressInfo } from 'net'
import { cleanDomain, sanitizeEvidenceEvent, type EvidenceEvent, type KeyAction, type RequestError } from '@shared/evidence'

export interface BridgeSession {
  /** Dominios elegidos para esta grabación. */
  sites: string[]
  /** Paso de la tarea marcado ahora (null si no hay). */
  step: string | null
}

export interface BridgeDeps {
  /** Código secreto local que la persona pega en la extensión. */
  token(): string
  /** null = no se graba, en pausa u origen apagado: los eventos se descartan. */
  session(): BridgeSession | null
  /** Eventos ya validados, con id y observedAt asignados por Radar. Una llamada por pedido. */
  onEvents(events: EvidenceEvent[]): void
  /** La extensión se comunicó con un código válido (para mostrar «conectada»). */
  onSeen?(): void
  now(): Date
  newId(): string
}

export interface Bridge {
  /** Devuelve el puerto real, o null si no se pudo escuchar. */
  start(port?: number): Promise<number | null>
  stop(): Promise<void>
  port(): number | null
}

export const DEFAULT_BRIDGE_PORT = 47615
export const MAX_BODY_BYTES = 64 * 1024
export const MAX_EVENTS_PER_REQUEST = 200
/** Margen admitido para las horas del navegador; fuera de eso se usa la hora de Radar. */
export const CLOCK_TOLERANCE_MS = 10 * 60 * 1000

const KEY_ACTIONS: readonly KeyAction[] = ['pegar', 'copiar', 'cortar', 'deshacer', 'rehacer', 'guardar', 'escritura']
const REQUEST_ERRORS: readonly RequestError[] = ['red', 'cancelada', 'tiempo', 'bloqueada', 'otro']
const LOCAL_ADDRESSES = new Set(['127.0.0.1', '::ffff:127.0.0.1', '::1'])

/** Código que la persona pega en la extensión. */
export function pairingCode(port: number, token: string): string {
  return `${port}-${token}`
}

/** El dominio es uno de los sitios elegidos o un subdominio suyo. */
export function siteAllowed(domain: string, sites: string[]): boolean {
  const d = cleanDomain(domain)
  if (!d) return false
  for (const s of sites) {
    const site = cleanDomain(s)
    if (site && (d === site || d.endsWith('.' + site))) return true
  }
  return false
}

/** Comparación en tiempo constante aunque los largos difieran. */
function sameToken(given: unknown, expected: string): boolean {
  if (typeof given !== 'string' || !given || !expected) return false
  const a = createHash('sha256').update(given).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const int = (x: unknown, min: number, max: number): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : null

/**
 * Convierte un elemento recibido en un evento del contrato, o null si no corresponde.
 * Solo se leen las claves admitidas; cualquier otra (url, ruta, cabeceras, texto...) se ignora.
 */
export function toEvidence(raw: unknown, session: BridgeSession, now: Date, id: string): EvidenceEvent | null {
  if (!isObj(raw)) return null
  const domain = cleanDomain(raw.dominio)
  if (!domain || !siteAllowed(domain, session.sites)) return null
  const nowMs = now.getTime()
  const clock = (x: unknown): number => {
    const t = typeof x === 'string' && x.length <= 40 ? Date.parse(x) : NaN
    return Number.isFinite(t) && Math.abs(t - nowMs) <= CLOCK_TOLERANCE_MS ? t : nowMs
  }
  const from = clock(raw.desde)
  const to = Math.max(from, clock(raw.hasta))
  const count = int(raw.cantidad, 1, 1_000_000) ?? 1
  const base = { id, observedAt: new Date(from).toISOString(), step: session.step, lastAt: new Date(to).toISOString(), count }
  let candidate: Record<string, unknown>
  if (raw.tipo === 'solicitud') {
    const status = typeof raw.estado === 'number' && Number.isInteger(raw.estado) && raw.estado >= 100 && raw.estado <= 599 ? raw.estado : null
    const error = raw.error == null ? null : (REQUEST_ERRORS as readonly unknown[]).includes(raw.error) ? (raw.error as RequestError) : 'otro'
    const durationMs = int(raw.duracionMs, 0, 3_600_000)
    if (durationMs == null) return null
    candidate = {
      ...base,
      origin: 'navegador',
      kind: 'solicitud',
      domain,
      method: typeof raw.metodo === 'string' ? raw.metodo : '',
      status,
      error,
      durationMs,
      background: raw.fondo === true
    }
  } else if (raw.tipo === 'accion') {
    if (!(KEY_ACTIONS as readonly unknown[]).includes(raw.accion)) return null
    candidate = { ...base, origin: 'teclado', kind: 'accion', action: raw.accion, surface: domain }
  } else return null
  const ev = sanitizeEvidenceEvent(candidate)
  return typeof ev === 'string' ? null : ev
}

export function createBridge(deps: BridgeDeps): Bridge {
  let server: Server | null = null
  let current: number | null = null

  const extensionOrigin = (req: IncomingMessage): string | null | false => {
    const o = req.headers.origin
    if (o === undefined) return null // pedidos sin Origin (no vienen de una página web)
    return typeof o === 'string' && o.startsWith('chrome-extension://') ? o : false
  }

  function send(res: ServerResponse, status: number, body: unknown, origin: string | null): void {
    const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
    if (origin) {
      headers['Access-Control-Allow-Origin'] = origin
      headers['Vary'] = 'Origin'
    }
    res.writeHead(status, headers)
    res.end(body === undefined ? undefined : JSON.stringify(body))
  }

  /** Lee el cuerpo con tope: al pasarse, corta la conexión sin parsear nada. */
  function readBody(req: IncomingMessage, res: ServerResponse, origin: string | null): Promise<string | null> {
    return new Promise((resolve) => {
      const declared = Number(req.headers['content-length'])
      const tooBig = (): void => {
        if (!res.headersSent) send(res, 413, { error: 'cuerpo demasiado grande' }, origin)
        req.destroy()
        resolve(null)
      }
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return tooBig()
      const chunks: Buffer[] = []
      let size = 0
      let done = false
      req.on('data', (c: Buffer) => {
        if (done) return
        size += c.length
        if (size > MAX_BODY_BYTES) {
          done = true
          chunks.length = 0
          tooBig()
          return
        }
        chunks.push(c)
      })
      req.on('end', () => {
        if (done) return
        done = true
        resolve(Buffer.concat(chunks).toString('utf8'))
      })
      req.on('error', () => {
        if (done) return
        done = true
        resolve(null)
      })
    })
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!LOCAL_ADDRESSES.has(req.socket.remoteAddress ?? '')) return send(res, 403, { error: 'solo local' }, null)
    const origin = extensionOrigin(req)
    if (origin === false) {
      // Una página web no puede hablar con el puente.
      res.writeHead(403)
      res.end()
      req.resume()
      return
    }
    const path = (req.url ?? '').split('?')[0]
    if (req.method === 'OPTIONS') {
      if (!origin) return send(res, 403, undefined, null)
      res.writeHead(204, {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': 'X-Radar-Token, Content-Type',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin'
      })
      res.end()
      return
    }
    if (!sameToken(req.headers['x-radar-token'], deps.token())) {
      req.resume()
      return send(res, 401, { error: 'código inválido' }, origin)
    }
    try {
      deps.onSeen?.()
    } catch {
      /* el aviso de conexión no debe frenar el pedido */
    }

    if (req.method === 'GET' && path === '/v1/estado') {
      const s = deps.session()
      return send(res, 200, { grabando: !!s, sitios: s ? s.sites.map((x) => cleanDomain(x)).filter((x): x is string => !!x) : [] }, origin)
    }

    if (req.method === 'POST' && path === '/v1/eventos') {
      if (!String(req.headers['content-type'] ?? '').toLowerCase().includes('application/json')) {
        req.resume()
        return send(res, 415, { error: 'solo JSON' }, origin)
      }
      // Sin grabación activa no se lee nada: los eventos en tránsito se descartan.
      if (!deps.session()) {
        req.resume()
        return send(res, 409, { error: 'no se está grabando' }, origin)
      }
      const text = await readBody(req, res, origin)
      if (text === null) return
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        return send(res, 400, { error: 'JSON inválido' }, origin)
      }
      const list = isObj(parsed) && Array.isArray(parsed.eventos) ? parsed.eventos : null
      if (!list) return send(res, 400, { error: 'falta la lista de eventos' }, origin)
      // La sesión se vuelve a consultar: pudo pausarse mientras llegaba el cuerpo.
      const session = deps.session()
      if (!session) return send(res, 409, { error: 'no se está grabando' }, origin)
      const now = deps.now()
      const accepted: EvidenceEvent[] = []
      for (const item of list.slice(0, MAX_EVENTS_PER_REQUEST)) {
        const ev = toEvidence(item, session, now, deps.newId())
        if (ev) accepted.push(ev)
      }
      if (accepted.length) {
        try {
          deps.onEvents(accepted)
        } catch {
          /* la evidencia nunca debe romper la grabación */
        }
      }
      return send(res, 200, { aceptados: accepted.length, descartados: list.length - accepted.length }, origin)
    }

    req.resume()
    send(res, 404, { error: 'no encontrado' }, origin)
  }

  function makeServer(): Server {
    const s = createServer((req, res) => {
      handle(req, res).catch(() => {
        try {
          if (!res.headersSent) send(res, 500, { error: 'error interno' }, null)
          else res.end()
        } catch {
          /* conexión ya cerrada */
        }
      })
    })
    s.on('clientError', (_e, socket) => socket.destroy())
    s.headersTimeout = 10_000
    s.requestTimeout = 15_000
    return s
  }

  /** Puerto real, -1 si está ocupado, null ante cualquier otro error. */
  function listen(s: Server, port: number): Promise<number | null> {
    return new Promise((resolve) => {
      const onError = (e: NodeJS.ErrnoException): void => resolve(e.code === 'EADDRINUSE' ? -1 : null)
      s.once('error', onError)
      s.listen(port, '127.0.0.1', () => {
        s.off('error', onError)
        resolve((s.address() as AddressInfo).port)
      })
    })
  }

  return {
    async start(port = DEFAULT_BRIDGE_PORT) {
      if (server && current != null) return current
      try {
        let s = makeServer()
        let got = await listen(s, port)
        // Puerto fijo ocupado: se prueba uno libre con un servidor nuevo.
        if (got === -1 && port !== 0) {
          s.close()
          s = makeServer()
          got = await listen(s, 0)
        }
        if (got == null || got < 0) {
          s.close()
          return null
        }
        s.on('error', () => {})
        server = s
        current = got
        return got
      } catch {
        return null
      }
    },

    stop() {
      const s = server
      server = null
      current = null
      if (!s) return Promise.resolve()
      return new Promise<void>((resolve) => {
        try {
          s.closeAllConnections?.()
          s.close(() => resolve())
        } catch {
          resolve()
        }
      })
    },

    port() {
      return current
    }
  }
}
