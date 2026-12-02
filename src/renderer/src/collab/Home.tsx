import { useState } from 'react'
import type { CollabState } from '@shared/types'
import { Button } from '../ui'
import type { Act } from './CollabApp'
import { StartPanel } from './StartPanel'
import { Recordings } from './Recordings'
import { Settings } from './Settings'

type Section = 'record' | 'recordings' | 'settings'
const NAV: { id: Section; label: string }[] = [
  { id: 'record', label: 'Grabar' },
  { id: 'recordings', label: 'Mis grabaciones' },
  { id: 'settings', label: 'Privacidad y ajustes' }
]

export function Home({ state, act, onSwitchMode }: { state: CollabState; act: Act; onSwitchMode: () => void }) {
  const [section, setSection] = useState<Section>('record')
  return (
    <div className="app" style={{ width: '100%' }}>
      <nav className="sidebar" aria-label="Secciones">
        <div className="brand">Registro de tareas</div>
        {NAV.map((n) => (
          <Button key={n.id} variant="ghost" className={`nav-item ${section === n.id ? 'active' : ''}`} style={{ justifyContent: 'flex-start' }} aria-current={section === n.id ? 'page' : undefined} data-testid={`collab-nav-${n.id}`} onClick={() => setSection(n.id)}>{n.label}</Button>
        ))}
      </nav>
      <div className="main">
        <div className="page">
          {section === 'record' && <StartPanel state={state} act={act} goSettings={() => setSection('settings')} />}
          {section === 'recordings' && <Recordings alias={state.alias} />}
          {section === 'settings' && <Settings state={state} act={act} onSwitchMode={onSwitchMode} />}
        </div>
      </div>
    </div>
  )
}
