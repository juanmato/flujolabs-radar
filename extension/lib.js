// Funciones puras de la extensión de Radar: sin APIs del navegador, se prueban desde vitest.
// Ninguna recibe ni devuelve texto escrito, valores, cuerpos, cabeceras, rutas, consultas ni fragmentos.

/** Ventana de agrupación de solicitudes iguales (ms). */
export const WINDOW_MS = 10_000
/** Máximo de eventos por envío al puente. */
export const MAX_PER_POST = 200

export const KEY_ACTIONS = ['pegar', 'copiar', 'cortar', 'deshacer', 'rehacer', 'guardar', 'escritura']

/** Solo el nombre de host (sin esquema, puerto, usuario, ruta, consulta ni fragmento). null si no es http(s). */
export function hostOf(url) {
  if (typeof url !== 'string' || url.length > 8192) return null
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const h = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!h || !/^[a-z0-9.-]+$/.test(h) || h.startsWith('.') || h.includes('..')) return null
  return h
}

/** Igual o subdominio de un sitio elegido (misma regla que el puente). */
export function siteAllowed(host, sites) {
  if (typeof host !== 'string' || !host || !Array.isArray(sites)) return false
  return sites.some((s) => typeof s === 'string' && s && (host === s || host.endsWith('.' + s)))
}

/** Host de un patrón de permiso (`https://*.ejemplo.com/*` → `ejemplo.com`). null si no es de un sitio concreto. */
export function patternHost(pattern) {
  const m = /^(?:https?|\*):\/\/(\*\.)?([^/*]+)\/\*$/.exec(typeof pattern === 'string' ? pattern : '')
  return m ? m[2].toLowerCase() : null
}

/** Patrones que se piden para un sitio: el dominio y sus subdominios, por http y https. */
export function originsFor(site) {
  return [`https://${site}/*`, `https://*.${site}/*`, `http://${site}/*`, `http://*.${site}/*`]
}

/** Código de vinculación `puerto-código`. null si no es válido. */
export function parsePairing(code) {
  if (typeof code !== 'string') return null
  const s = code.trim()
  const i = s.indexOf('-')
  if (i <= 0) return null
  const portText = s.slice(0, i)
  const token = s.slice(i + 1)
  if (!/^\d{1,5}$/.test(portText)) return null
  const port = Number(portText)
  if (port < 1 || port > 65535) return null
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(token)) return null
  return { port, token }
}

/** Traduce el error de webRequest (`net::ERR_...`) a la lista cerrada del contrato. */
export function classifyError(error) {
  const e = typeof error === 'string' ? error.toUpperCase() : ''
  if (!e) return 'otro'
  if (e.includes('ERR_ABORTED')) return 'cancelada'
  if (e.includes('TIMED_OUT') || e.includes('TIMEOUT')) return 'tiempo'
  if (e.includes('ERR_BLOCKED')) return 'bloqueada'
  if (
    /ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_ACCESS_DENIED|ADDRESS_UNREACHABLE|CONNECTION_[A-Z_]+|EMPTY_RESPONSE|PROXY_[A-Z_]+|CERT_[A-Z_]+|SSL_[A-Z_]+|NAME_RESOLUTION_FAILED|TUNNEL_CONNECTION_FAILED|HTTP2_[A-Z_]+|QUIC_[A-Z_]+)/.test(e)
  )
    return 'red'
  return 'otro'
}

/**
 * Agrupa solicitudes iguales (dominio, método, estado, error y si fueron de fondo) en ventanas de `windowMs`
 * contadas desde la primera del grupo. Entrada: `{ dominio, metodo, estado, error, inicio, fin, fondo }` con horas en ms.
 * Salida: eventos listos para el puente, con duración promedio y cantidad.
 */
export function aggregate(requests, windowMs = WINDOW_MS) {
  const list = (Array.isArray(requests) ? requests : [])
    .filter((r) => r && typeof r.dominio === 'string' && Number.isFinite(r.inicio) && Number.isFinite(r.fin))
    .slice()
    .sort((a, b) => a.inicio - b.inicio)
  const open = new Map()
  const out = []
  for (const r of list) {
    const estado = Number.isInteger(r.estado) ? r.estado : null
    const error = r.error ?? null
    const metodo = typeof r.metodo === 'string' ? r.metodo.toUpperCase() : 'OTRO'
    const fondo = r.fondo === true
    const key = `${r.dominio}|${metodo}|${estado}|${error}|${fondo}`
    let g = open.get(key)
    if (!g || r.inicio - g.desde >= windowMs) {
      g = { dominio: r.dominio, metodo, estado, error, fondo, desde: r.inicio, hasta: r.fin, total: 0, cantidad: 0 }
      open.set(key, g)
      out.push(g)
    }
    g.cantidad++
    g.total += Math.max(0, r.fin - r.inicio)
    if (r.fin > g.hasta) g.hasta = r.fin
  }
  return out.map((g) => ({
    tipo: 'solicitud',
    dominio: g.dominio,
    metodo: g.metodo,
    estado: g.estado,
    error: g.error,
    duracionMs: Math.round(g.total / g.cantidad),
    cantidad: g.cantidad,
    desde: new Date(g.desde).toISOString(),
    hasta: new Date(Math.max(g.desde, g.hasta)).toISOString(),
    fondo: g.fondo
  }))
}

/**
 * Valida los conteos que manda el script de la página y les pone el dominio que informa el navegador
 * (nunca el que diga la página). Descarta todo lo que no sea acción, cantidad y horas.
 */
export function cleanActionItems(items, dominio) {
  if (!Array.isArray(items) || typeof dominio !== 'string' || !dominio) return []
  const out = []
  for (const it of items.slice(0, KEY_ACTIONS.length * 4)) {
    if (!it || !KEY_ACTIONS.includes(it.accion)) continue
    const cantidad = Number.isInteger(it.cantidad) && it.cantidad > 0 ? Math.min(it.cantidad, 100_000) : null
    const desde = Number.isFinite(it.desde) ? it.desde : null
    const hasta = Number.isFinite(it.hasta) ? it.hasta : desde
    if (!cantidad || desde == null) continue
    out.push({ tipo: 'accion', accion: it.accion, dominio, cantidad, desde: new Date(desde).toISOString(), hasta: new Date(Math.max(desde, hasta)).toISOString() })
  }
  return out
}

// El cuerpo de isProtectedField está copiado tal cual en content.js (los scripts de página no pueden importar
// módulos); una prueba verifica que ambas copias sean idénticas.
// <campo-protegido>
/**
 * true si el campo no se debe observar: contraseñas, tarjetas, códigos de un solo uso, campos ocultos o de archivo,
 * y cualquier contexto que no sea un input de texto, un textarea o un contenido editable identificable.
 * `d`: { tag, type, autocomplete, hidden, editable, hint } (hint: name e id en minúsculas; nunca el valor).
 */
function isProtectedField(d) {
  if (!d || typeof d !== 'object') return true
  const tag = String(d.tag || '').toLowerCase()
  const type = String(d.type || '').toLowerCase()
  const ac = String(d.autocomplete || '').toLowerCase()
  const hint = String(d.hint || '').toLowerCase()
  if (d.hidden === true) return true
  const textTypes = ['', 'text', 'search', 'email', 'tel', 'url', 'number', 'date', 'datetime-local', 'month', 'week', 'time']
  const known = (tag === 'input' && textTypes.includes(type)) || tag === 'textarea' || d.editable === true
  if (!known) return true
  if (/(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/.test(ac)) return true
  if (/pass|contrase|clave|\bpin\b|cvv|cvc|\botp\b|token|secret|tarjeta|card/.test(hint)) return true
  return false
}
// </campo-protegido>
export { isProtectedField }
