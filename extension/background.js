// Service worker de la extensión de Radar.
// Pregunta al puente local si se graba y qué sitios eligió la persona. Solo entonces, y solo en esos sitios con
// permiso concedido, anota de cada solicitud el dominio, el método, el estado, el error y la duración.
// Los listeners de webRequest son de solo observación: sin bloqueo, sin cabeceras, sin cuerpos.
import { MAX_PER_POST, WINDOW_MS, aggregate, classifyError, cleanActionItems, hostOf, parsePairing, patternHost, siteAllowed } from './lib.js'

const STATE_EVERY_MS = 5000
const SCRIPT_ID = 'radar-acciones'
const MAX_PENDING = 5000
const MAX_STARTS = 2000

/** Estado visible: vinculada (código válido), grabando y sitios informados por Radar. */
let state = { vinculada: false, grabando: false, sitios: [], error: null }
let pairing = null
const starts = new Map()
let requests = []
let actions = []
let scriptsKey = ''

// ---------- Solicitudes (registradas al nivel superior para que despierten al service worker) ----------

const FILTER = { urls: ['http://*/*', 'https://*/*'] }

/** Dominio de la solicitud si corresponde observarla; null si no. */
function observed(d) {
  if (!state.grabando) return null
  if (typeof d.initiator === 'string' && d.initiator.startsWith('chrome-extension://')) return null
  const host = hostOf(d.url)
  if (!host || host === '127.0.0.1' || host === 'localhost') return null
  return siteAllowed(host, state.sitios) ? host : null
}

chrome.webRequest.onBeforeRequest.addListener((d) => {
  if (!observed(d)) return
  if (starts.size >= MAX_STARTS) starts.clear()
  starts.set(d.requestId, d.timeStamp)
}, FILTER)

chrome.webRequest.onCompleted.addListener((d) => finish(d, null), FILTER)
chrome.webRequest.onErrorOccurred.addListener((d) => finish(d, classifyError(d.error)), FILTER)

async function isBackground(tabId) {
  if (typeof tabId !== 'number' || tabId < 0) return true
  try {
    // tabs.get y windows.get devuelven `active` y `focused` sin el permiso "tabs" (no traen URL ni título).
    const tab = await chrome.tabs.get(tabId)
    if (!tab.active) return true
    const win = await chrome.windows.get(tab.windowId)
    return !win.focused
  } catch {
    return true
  }
}

async function finish(d, error) {
  const start = starts.get(d.requestId)
  starts.delete(d.requestId)
  const dominio = observed(d)
  if (!dominio) return
  const fondo = await isBackground(d.tabId)
  if (!state.grabando || requests.length >= MAX_PENDING) return
  requests.push({
    dominio,
    metodo: d.method,
    estado: error ? null : Number.isInteger(d.statusCode) && d.statusCode > 0 ? d.statusCode : null,
    error,
    inicio: Number.isFinite(start) ? start : d.timeStamp,
    fin: d.timeStamp,
    fondo
  })
}

// ---------- Acciones informadas por el script de página ----------

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (sender.id !== chrome.runtime.id || !msg || msg.tipo !== 'acciones') return
  if (!state.grabando) return
  // El dominio sale de lo que informa el navegador sobre el remitente, nunca del mensaje.
  const dominio = hostOf(sender.origin || sender.url)
  if (!dominio || !siteAllowed(dominio, state.sitios)) return
  const items = cleanActionItems(msg.items, dominio)
  if (actions.length + items.length <= MAX_PENDING) actions.push(...items)
})

// ---------- Puente ----------

async function call(path, init = {}) {
  if (!pairing) return null
  try {
    const r = await fetch(`http://127.0.0.1:${pairing.port}${path}`, {
      ...init,
      headers: { 'X-Radar-Token': pairing.token, ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      cache: 'no-store',
      credentials: 'omit'
    })
    return r
  } catch {
    return null
  }
}

function discard() {
  requests = []
  actions = []
  starts.clear()
}

async function setState(next) {
  const was = state.grabando
  state = next
  if (was && !state.grabando) discard()
  await chrome.storage.session.set({ estado: state }).catch(() => {})
  await paint()
  await syncContentScripts()
}

async function refresh() {
  if (!pairing) return setState({ vinculada: false, grabando: false, sitios: [], error: 'sin código' })
  const r = await call('/v1/estado')
  if (!r) return setState({ vinculada: false, grabando: false, sitios: [], error: 'Radar no responde' })
  if (r.status === 401) return setState({ vinculada: false, grabando: false, sitios: [], error: 'código inválido' })
  if (!r.ok) return setState({ vinculada: false, grabando: false, sitios: [], error: `error ${r.status}` })
  let body = null
  try {
    body = await r.json()
  } catch {
    /* respuesta inválida */
  }
  const sitios = Array.isArray(body?.sitios) ? body.sitios.filter((s) => typeof s === 'string' && /^[a-z0-9.-]{1,253}$/.test(s)).slice(0, 20) : []
  const grabando = body?.grabando === true
  await setState({ vinculada: true, grabando, sitios: grabando ? sitios : [], error: null })
}

async function flush() {
  if (!state.grabando) return discard()
  const now = Date.now()
  // Las solicitudes se mandan cuando su ventana de agrupación ya cerró.
  const ready = requests.filter((r) => now - r.inicio >= WINDOW_MS)
  requests = requests.filter((r) => now - r.inicio < WINDOW_MS)
  const eventos = [...aggregate(ready), ...actions]
  actions = []
  for (let i = 0; i < eventos.length; i += MAX_PER_POST) {
    const r = await call('/v1/eventos', { method: 'POST', body: JSON.stringify({ eventos: eventos.slice(i, i + MAX_PER_POST) }) })
    // Radar cerrado, en pausa o sin grabar: lo acumulado se descarta.
    if (!r || r.status === 409 || !r.ok) {
      discard()
      await refresh()
      return
    }
  }
}

// ---------- Insignia y script de página ----------

async function grantedSites() {
  const all = await chrome.permissions.getAll().catch(() => ({ origins: [] }))
  return (all.origins || []).map(patternHost).filter((h) => h && h !== '127.0.0.1')
}

async function paint() {
  const granted = await grantedSites()
  const active = state.grabando && state.sitios.some((s) => granted.includes(s))
  await chrome.action.setBadgeText({ text: active ? 'REC' : '' }).catch(() => {})
  await chrome.action.setBadgeBackgroundColor({ color: active ? '#1E9E4A' : '#888888' }).catch(() => {})
  const title = !state.vinculada
    ? `Radar: sin vincular${state.error ? ` (${state.error})` : ''}`
    : active
      ? `Radar: informando en ${state.sitios.filter((s) => granted.includes(s)).join(', ')}`
      : state.grabando
        ? 'Radar: grabando, sin permiso en los sitios elegidos'
        : 'Radar: vinculada, sin grabar'
  await chrome.action.setTitle({ title }).catch(() => {})
}

/** El script de página se registra solo en los sitios elegidos con permiso concedido, y solo mientras se graba. */
async function syncContentScripts() {
  try {
    const all = await chrome.permissions.getAll()
    const matches = state.grabando
      ? (all.origins || []).filter((p) => {
          const h = patternHost(p)
          return h && h !== '127.0.0.1' && siteAllowed(h, state.sitios)
        })
      : []
    const key = matches.slice().sort().join(' ')
    if (key === scriptsKey) return
    const regs = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] })
    if (!matches.length) {
      if (regs.length) await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] })
    } else {
      const def = { id: SCRIPT_ID, js: ['content.js'], matches, runAt: 'document_start', allFrames: true, persistAcrossSessions: false }
      if (regs.length) await chrome.scripting.updateContentScripts([def])
      else await chrome.scripting.registerContentScripts([def])
    }
    scriptsKey = key
  } catch {
    scriptsKey = ''
  }
}

// ---------- Ciclo de vida ----------

async function loadPairing() {
  const { codigo } = await chrome.storage.local.get('codigo').catch(() => ({}))
  pairing = parsePairing(codigo)
}

let timer = null
async function boot() {
  // Un worker recién despertado arranca con el último estado conocido mientras confirma con Radar.
  const { estado } = await chrome.storage.session.get('estado').catch(() => ({}))
  if (estado && typeof estado === 'object') state = { ...state, ...estado, sitios: Array.isArray(estado.sitios) ? estado.sitios : [] }
  await loadPairing()
  await refresh()
  if (!timer) {
    timer = setInterval(async () => {
      await refresh()
      await flush()
    }, STATE_EVERY_MS)
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.codigo) loadPairing().then(refresh)
})
chrome.permissions.onAdded.addListener(() => paint().then(syncContentScripts))
chrome.permissions.onRemoved.addListener(() => paint().then(syncContentScripts))
// Las alarmas tienen un piso de 30 s: sirven para despertar al worker; mientras vive, el intervalo consulta cada 5 s.
chrome.alarms.create('radar-estado', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'radar-estado') boot()
})
// El ícono abre las opciones en una pestaña (un popup se cierra al aparecer el pedido de permiso).
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage())
chrome.runtime.onStartup.addListener(boot)
chrome.runtime.onInstalled.addListener(boot)
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.id !== chrome.runtime.id || msg?.tipo !== 'actualizar') return
  refresh().then(() => reply(state))
  return true
})
boot()
