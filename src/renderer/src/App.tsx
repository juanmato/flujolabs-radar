import { useEffect, useState } from 'react'
import type { AppSettings, Mode } from '@shared/types'
import { Button, Spinner, useUi } from './ui'
import { AnalystApp } from './analyst/AnalystApp'
import { CollabApp } from './collab/CollabApp'

export function App() {
  const ui = useUi()
  const [settings, setSettings] = useState<AppSettings | null>(null)
  useEffect(() => { window.radar.app.getSettings().then(setSettings, ui.fail) }, [])  // eslint-disable-line
  const setMode = (mode: Mode | null): void => { window.radar.app.setMode(mode).then(setSettings, ui.fail) }
  if (!settings) return <Spinner />
  if (settings.mode === 'analyst') return <AnalystApp settings={settings} onSettings={setSettings} onSwitchMode={() => setMode(null)} />
  if (settings.mode === 'collaborator') return <CollabApp onSwitchMode={() => setMode(null)} />
  return (
    <div className="main" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
      <div style={{ maxWidth: 760, padding: 32 }}>
        <h1 style={{ fontSize: 28 }}>Radar de Procesos</h1>
        <p className="muted" style={{ fontSize: 16, marginBottom: 24 }}>Encontrá qué procesos conviene automatizar, con evidencia. ¿Cómo vas a usar esta computadora?</p>
        <div className="grid c2">
          <div className="card col">
            <h2>Soy analista</h2>
            <p className="muted grow">Armo diagnósticos para clientes: cargo entrevistas, registros de sistemas y capturas, y obtengo un ranking de procesos con su informe.</p>
            <Button variant="primary" size="lg" data-testid="mode-analyst" onClick={() => setMode('analyst')}>Entrar como analista</Button>
          </div>
          <div className="card col">
            <h2>Soy colaborador</h2>
            <p className="muted grow">Me pidieron registrar cómo hago una tarea. Yo decido qué se graba, puedo pausar, ver todo y borrarlo antes de enviarlo.</p>
            <Button size="lg" data-testid="mode-collaborator" onClick={() => setMode('collaborator')}>Registrar mi trabajo</Button>
          </div>
        </div>
        <p className="small muted" style={{ marginTop: 16 }}>Podés cambiar de modo más adelante. Todos los datos quedan en esta computadora.</p>
      </div>
    </div>
  )
}
