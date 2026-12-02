import { useCallback, useEffect, useRef, useState } from 'react'
import type { CollabState } from '@shared/types'
import { Spinner, useUi } from '../ui'
import './collab.css'
import { Consent } from './Consent'
import { Home } from './Home'
import { RecordingView } from './RecordingView'
import { keepRecoveredNotice, recoveredPausedId } from './logic'

export type Act = (fn: () => Promise<CollabState>) => Promise<CollabState | null>

export function CollabApp({ onSwitchMode }: { onSwitchMode: () => void }) {
  const ui = useUi()
  const [state, setState] = useState<CollabState | null>(null)
  // Grabación que ya estaba en pausa la primera vez que se cargó el estado: quedó de una sesión anterior
  // (la aplicación se cerró) y se avisa hasta que se reanude o se termine.
  const [recoveredId, setRecoveredId] = useState<string | null>(null)
  const firstLoaded = useRef(false)

  useEffect(() => {
    let alive = true
    const receive = (s: CollabState): void => {
      if (!alive) return
      if (!firstLoaded.current) { firstLoaded.current = true; setRecoveredId(recoveredPausedId(s)) }
      setState(s)
    }
    window.radar.collab.getState().then(receive, ui.fail)
    const off = window.radar.collab.onState(receive)
    return () => { alive = false; off() }
  }, [])  // eslint-disable-line

  const showRecovered = keepRecoveredNotice(recoveredId, state)
  useEffect(() => { if (recoveredId && state && !showRecovered) setRecoveredId(null) }, [recoveredId, state, showRecovered])

  const act: Act = useCallback(async (fn) => {
    try { const s = await fn(); setState(s); return s } catch (e) { ui.fail(e); return null }
  }, [ui])

  // Sin grabación no tiene sentido la ventana chica.
  const stuckCompact = !!state && state.compact && !state.recording
  useEffect(() => { if (stuckCompact) void act(() => window.radar.collab.setCompact(false)) }, [stuckCompact, act])

  if (!state) return <div className="collab"><Spinner /></div>
  if (!state.consentAccepted) return <div className="collab"><Consent state={state} act={act} onSwitchMode={onSwitchMode} /></div>
  if (state.recording) return <div className="collab"><RecordingView state={state} rec={state.recording} act={act} recovered={showRecovered} /></div>
  return <div className="collab"><Home state={state} act={act} onSwitchMode={onSwitchMode} /></div>
}
