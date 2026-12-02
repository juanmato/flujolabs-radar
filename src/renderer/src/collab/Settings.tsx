import { useEffect, useState } from 'react'
import type { CollabState } from '@shared/types'
import { Button, Callout, Card, useUi } from '../ui'
import type { Act } from './CollabApp'

export function Settings({ state, act, onSwitchMode }: { state: CollabState; act: Act; onSwitchMode: () => void }) {
  const ui = useUi()
  const c = window.radar.collab
  const [alias, setAlias] = useState(state.alias)
  const [extra, setExtra] = useState('')
  const [site, setSite] = useState('')
  const addSite = (): void => { const n = site.trim(); if (!n) return; void act(() => c.setSites([...state.sites, n])).then((s) => { if (s) setSite('') }) }
  useEffect(() => setAlias(state.alias), [state.alias])

  const apps = [...new Set([...(state.kit?.suggestedApps ?? []), ...state.knownApps, ...state.allowlist])].filter(Boolean).sort((a, b) => a.localeCompare(b))
  const setAllow = (list: string[]): void => { void act(() => c.updateConfig({ allowlist: list })) }
  const toggleApp = (app: string): void => setAllow(state.allowlist.includes(app) ? state.allowlist.filter((x) => x !== app) : [...state.allowlist, app])
  const addApp = (): void => { const n = extra.trim(); if (!n) return; if (!state.allowlist.includes(n)) setAllow([...state.allowlist, n]); setExtra('') }
  const revoke = async (): Promise<void> => {
    const ok = await ui.confirm({ title: 'Retirar mi consentimiento', message: 'Se borran TODAS tus grabaciones de esta computadora y se retira tu consentimiento. No se puede deshacer. Si ya mandaste un archivo a la agencia, ese archivo no se toca.', confirmLabel: 'Retirar y borrar todo', danger: true })
    if (ok) await act(() => c.revokeConsent())
  }

  return (
    <div className="col">
      <div className="page-header"><div className="titles"><h1>Privacidad y ajustes</h1></div></div>
      <Card title="Cómo figurás">
        <div className="row" style={{ maxWidth: 520 }}>
          <input className="input grow" aria-label="Alias" data-testid="collab-settings-alias" value={alias} onChange={(e) => setAlias(e.target.value)} maxLength={60} />
          <Button disabled={alias.trim() === state.alias} onClick={() => void act(() => c.updateConfig({ alias: alias.trim() }))}>Guardar</Button>
        </div>
        <p className="small muted" style={{ marginTop: 8, marginBottom: 0 }}>Este nombre viaja en el archivo que exportás y la agencia lo ve junto a tus grabaciones. Si no querés que sepan quién sos, no uses tu nombre real.</p>
      </Card>
      <Card title="Aplicaciones permitidas">
        <p className="muted">Solo el nombre de las aplicaciones tildadas queda en la grabación. Las demás figuran como “Otra aplicación”.</p>
        {apps.length === 0 ? <p className="muted">Todavía no vimos ninguna aplicación. Podés agregar una a mano.</p> : (
          <div className="grid c2" style={{ marginBottom: 12 }}>
            {apps.map((a) => (
              <label className="check" key={a}><input type="checkbox" data-testid={`collab-app-${a}`} checked={state.allowlist.includes(a)} disabled={state.allowAll} onChange={() => toggleApp(a)} /><span>{a}</span></label>
            ))}
          </div>
        )}
        <div className="row" style={{ maxWidth: 520 }}>
          <input className="input grow" aria-label="Agregar aplicación" placeholder="Agregar una aplicación a mano" data-testid="collab-app-input" value={extra} onChange={(e) => setExtra(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addApp() }} />
          <Button data-testid="collab-app-add" disabled={!extra.trim()} onClick={addApp}>Agregar</Button>
        </div>
        <hr />
        <label className="check">
          <input type="checkbox" role="switch" data-testid="collab-allow-all" checked={state.allowAll} onChange={(e) => void act(() => c.updateConfig({ allowAll: e.target.checked }))} />
          <span>Registrar el nombre de todas las aplicaciones</span>
        </label>
        {state.allowAll && <div style={{ marginTop: 8 }}><Callout tone="warn">Con esto activado, queda anotado el nombre de cualquier aplicación que uses, incluso las personales. Si preferís más privacidad, desactivalo y elegí solo las de trabajo.</Callout></div>}
      </Card>
      <Card title="Qué se registra y qué no">
        <div className="two-col">
          <div><h3>Se registra</h3><ul className="plain"><li>Nombre de la aplicación que tenés adelante</li><li>Horario de cada tramo de uso (inicio y fin) y segundos activos</li><li>Cantidad de cambios del portapapeles por tramo</li><li>Proceso, caso, pasos y notas que marcás, con su horario</li><li>Tu alias y tu sistema operativo (Windows, macOS o Linux)</li><li>Si medís planillas en una grabación: nombre del libro, hojas y celdas que cambiaron entre guardados, con el tipo de cambio</li><li>Solo si lo activás al empezar una grabación: archivos que cambian en las carpetas que elegiste (alias y ruta dentro de la carpeta), programas de tu lista que se abren o cierran, imágenes de la ventana que elegiste cuando las pedís, y en los sitios elegidos con la extensión: acciones como pegar o guardar y solicitudes (dominio, método, estado, duración)</li></ul></div>
          <div><h3>No se registra</h3><ul className="plain"><li>Lo que escribís (ni siquiera con la extensión: solo cuántas ediciones hubo)</li><li>Contenido de archivos y títulos de ventanas</li><li>Imágenes que no pediste o de otras ventanas</li><li>Lo que copiás</li><li>Valores, fórmulas y carpeta de tus planillas</li><li>Contraseñas, direcciones completas, cabeceras ni contenido de las solicitudes</li><li>Nada de otros sitios ni de otros programas fuera de lo que elegiste</li></ul></div>
        </div>
        <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}>Nada sale de tu computadora hasta que exportás un archivo y lo mandás vos. La agencia ve esos datos con tu alias; el informe para la empresa es por proceso y no identifica personas.</p>
      </Card>
      <Card title="Extensión del navegador (opcional)">
        <p className="muted">Si tu tarea se hace en un sitio web, la extensión de Radar para Edge o Chrome puede anotar acciones (pegar, copiar, deshacer, guardar y cuántas ediciones hubo, sin el texto) y solicitudes (dominio, método, estado, duración y error) <b>solo en los sitios de esta lista</b> y solo mientras grabás con ese origen activado.</p>
        <div className="col" style={{ gap: 4, maxWidth: 520 }}>
          {state.sites.map((s) => (
            <div className="row" key={s}>
              <span className="grow" data-testid="collab-site">{s}</span>
              <Button size="sm" variant="ghost" onClick={() => void act(() => c.setSites(state.sites.filter((x) => x !== s)))}>Quitar</Button>
            </div>
          ))}
          <div className="row">
            <input className="input grow" aria-label="Agregar sitio" placeholder="Por ejemplo: pedidos.miempresa.com" data-testid="collab-site-input" value={site} onChange={(e) => setSite(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') addSite() }} />
            <Button data-testid="collab-site-add" disabled={!site.trim()} onClick={addSite}>Agregar</Button>
          </div>
        </div>
        {state.bridge.token && (
          <>
            <hr />
            <p className="small" style={{ marginTop: 0 }}>Código para vincular la extensión (pegalo en sus opciones): <code data-testid="collab-bridge-code">{state.bridge.token}</code>. La extensión solo puede informar mientras grabás con el navegador activado; si el código cambia (otro puerto), volvé a pegarlo.</p>
            <div className="row wrap">
              <Button size="sm" onClick={() => void act(() => c.resetBridgeToken())}>Generar otro código</Button>
              <span className="small muted">{state.bridge.lastSeenAt ? `Última conexión: ${new Date(state.bridge.lastSeenAt).toLocaleTimeString('es-AR')}` : 'La extensión todavía no se conectó.'}</span>
            </div>
          </>
        )}
      </Card>
      <Card title="Archivo de la agencia (.radarkit)">
        <p className="muted">{state.kit ? `Cargado: ${state.kit.projectName} (${state.kit.client}).` : 'No cargaste ninguno. Es opcional.'}</p>
        <Button data-testid="collab-import-kit" onClick={() => void act(() => c.importKit())}>{state.kit ? 'Cambiar archivo' : 'Cargar archivo'}</Button>
      </Card>
      <Card title="Cuenta y modo">
        <div className="row wrap">
          <Button variant="danger" data-testid="collab-revoke" onClick={() => void revoke()}>Retirar mi consentimiento y borrar todo</Button>
          <Button data-testid="collab-switch-mode" disabled={!!state.recording} onClick={onSwitchMode}>Cambiar de modo</Button>
        </div>
        {state.recording && <p className="small muted" style={{ marginTop: 8, marginBottom: 0 }}>No podés cambiar de modo mientras grabás.</p>}
      </Card>
    </div>
  )
}
