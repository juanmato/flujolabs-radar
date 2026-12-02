// Opciones: vincular con Radar y dar o quitar permiso en cada sitio que Radar habilitó.
import { originsFor, parsePairing, patternHost } from './lib.js'

const $ = (id) => document.getElementById(id)

async function grantedSites() {
  const all = await chrome.permissions.getAll()
  return new Set((all.origins || []).map(patternHost).filter(Boolean))
}

async function render(state) {
  const el = $('estado')
  el.className = 'estado'
  if (!state || !state.vinculada) {
    el.textContent = `Sin vincular${state?.error ? ` (${state.error})` : ''}`
    el.classList.add('mal')
  } else if (state.grabando) {
    el.textContent = 'Vinculada · grabando'
    el.classList.add('rec')
  } else {
    el.textContent = 'Vinculada · sin grabar o en pausa'
  }

  const granted = await grantedSites()
  const list = $('sitios')
  list.replaceChildren()
  const sitios = state?.grabando && Array.isArray(state.sitios) ? state.sitios : []
  $('sinSitios').hidden = sitios.length > 0
  for (const site of sitios) {
    const li = document.createElement('li')
    const name = document.createElement('span')
    const ok = granted.has(site)
    name.textContent = `${site} — ${ok ? 'con permiso' : 'sin permiso'}`
    const btn = document.createElement('button')
    btn.textContent = ok ? 'Quitar permiso' : 'Permitir en este sitio'
    btn.addEventListener('click', async () => {
      try {
        if (ok) await chrome.permissions.remove({ origins: originsFor(site) })
        else await chrome.permissions.request({ origins: originsFor(site) })
      } catch {
        /* la persona canceló */
      }
      await update()
    })
    li.append(name, btn)
    list.append(li)
  }
}

async function update() {
  const state = await chrome.runtime.sendMessage({ tipo: 'actualizar' }).catch(() => null)
  await render(state)
}

$('guardar').addEventListener('click', async () => {
  const code = $('codigo').value.trim()
  if (!parsePairing(code)) {
    $('aviso').textContent = 'El código no tiene el formato esperado.'
    return
  }
  await chrome.storage.local.set({ codigo: code })
  $('codigo').value = ''
  $('aviso').textContent = 'Guardado.'
  setTimeout(update, 300)
})

$('olvidar').addEventListener('click', async () => {
  await chrome.storage.local.remove('codigo')
  $('aviso').textContent = 'Desvinculada.'
  setTimeout(update, 300)
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.estado) render(changes.estado.newValue)
})
chrome.permissions.onAdded.addListener(update)
chrome.permissions.onRemoved.addListener(update)
update()
