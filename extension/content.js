// Script de página de Radar. Solo corre en los sitios que la persona habilitó y mientras Radar graba.
// Cuenta acciones (pegar, copiar, cortar, deshacer, rehacer, guardar y escritura agregada). Nunca lee el texto:
// ni value, ni textContent, ni el portapapeles, ni los datos del evento, ni qué teclas se tocan (solo Ctrl/Cmd+S).
;(() => {
  if (window.__radarAcciones) return
  window.__radarAcciones = true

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

  /** Descriptor del elemento sin leer su contenido. */
  function describe(el) {
    if (!el || el.nodeType !== 1) return null
    const tag = el.tagName.toLowerCase()
    const attr = (n) => (el.getAttribute(n) || '').toLowerCase()
    return {
      tag,
      type: tag === 'input' ? attr('type') : '',
      autocomplete: attr('autocomplete'),
      hidden: el.hidden === true || attr('aria-hidden') === 'true' || (tag === 'input' && attr('type') === 'hidden'),
      editable: el.isContentEditable === true,
      hint: `${attr('name')} ${attr('id')}`
    }
  }

  function targetOf(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : []
    return path[0] || e.target
  }

  /** El objetivo es un campo identificable y no protegido. */
  function observable(e) {
    return !isProtectedField(describe(targetOf(e)))
  }

  // Conteos locales por acción; se envían cada pocos segundos.
  let tally = new Map()
  function count(accion) {
    const t = Date.now()
    const c = tally.get(accion)
    if (c) {
      c.cantidad++
      c.hasta = t
    } else tally.set(accion, { accion, cantidad: 1, desde: t, hasta: t })
  }

  function flush() {
    if (!tally.size) return
    const items = Array.from(tally, ([, c]) => c)
    tally = new Map()
    try {
      chrome.runtime.sendMessage({ tipo: 'acciones', items }).catch(() => {})
    } catch {
      // La extensión se recargó o se quitó: este script deja de informar.
      stop()
    }
  }

  const opts = { capture: true, passive: true }
  const onClipboard = (e) => {
    if (observable(e)) count(e.type === 'paste' ? 'pegar' : e.type === 'copy' ? 'copiar' : 'cortar')
  }
  const onBeforeInput = (e) => {
    if (e.inputType === 'historyUndo' && observable(e)) count('deshacer')
    else if (e.inputType === 'historyRedo' && observable(e)) count('rehacer')
  }
  const onInput = (e) => {
    const t = e.inputType || ''
    // Pegar, soltar y deshacer/rehacer ya se cuentan aparte.
    if (t === 'insertFromPaste' || t === 'insertFromDrop' || t.startsWith('history')) return
    if (observable(e)) count('escritura')
  }
  const onKeyDown = (e) => {
    // Solo se mira si es Ctrl/Cmd+S; ninguna otra tecla se evalúa ni se guarda.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      const d = describe(targetOf(e))
      // Guardar es una acción de la página: cuenta salvo que el foco esté en un campo protegido.
      const inField = d && (d.tag === 'input' || d.tag === 'textarea' || d.editable)
      if (!inField || !isProtectedField(d)) count('guardar')
    }
  }
  const onHide = () => {
    if (document.visibilityState === 'hidden') flush()
  }

  document.addEventListener('paste', onClipboard, opts)
  document.addEventListener('copy', onClipboard, opts)
  document.addEventListener('cut', onClipboard, opts)
  document.addEventListener('beforeinput', onBeforeInput, opts)
  document.addEventListener('input', onInput, opts)
  document.addEventListener('keydown', onKeyDown, opts)
  document.addEventListener('visibilitychange', onHide, opts)
  window.addEventListener('pagehide', flush, opts)
  const timer = setInterval(flush, 4000)

  function stop() {
    clearInterval(timer)
    document.removeEventListener('paste', onClipboard, opts)
    document.removeEventListener('copy', onClipboard, opts)
    document.removeEventListener('cut', onClipboard, opts)
    document.removeEventListener('beforeinput', onBeforeInput, opts)
    document.removeEventListener('input', onInput, opts)
    document.removeEventListener('keydown', onKeyDown, opts)
    document.removeEventListener('visibilitychange', onHide, opts)
    window.removeEventListener('pagehide', flush, opts)
    tally = new Map()
  }
})()
