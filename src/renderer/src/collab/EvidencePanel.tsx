// Orígenes de evidencia de la grabación en curso: estado visible, últimos eventos e imágenes de la ventana elegida.
import { useEffect, useState } from 'react'
import type { ActiveRecording, CollabState, WindowChoice } from '@shared/types'
import { describeEvidence } from '@shared/evidence'
import { Button, Callout, Card, Field, Modal, useUi } from '../ui'
import { EvidenceSources } from '../ui/EvidenceList'
import type { Act } from './CollabApp'

function WindowPicker({ act, onClose }: { act: Act; onClose: () => void }) {
  const ui = useUi()
  const [list, setList] = useState<WindowChoice[] | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [label, setLabel] = useState('Ventana de trabajo')
  const [onStep, setOnStep] = useState(false)
  useEffect(() => {
    window.radar.collab.listWindows().then(setList, (e) => { ui.fail(e); onClose() })
  }, [])  // eslint-disable-line
  const choose = async (): Promise<void> => {
    if (!sel) return
    if (await act(() => window.radar.collab.chooseWindow(sel, label, onStep))) onClose()
  }
  return (
    <Modal title="Elegí la ventana de la que se toman imágenes" wide onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" data-testid="collab-window-choose" disabled={!sel || !label.trim()} onClick={() => void choose()}>Usar esta ventana</Button></>}>
      <p className="muted" style={{ marginTop: 0 }}>Solo se toma una imagen de esta ventana cuando vos lo pedís. El título de la ventana se ve acá para que la reconozcas, pero no se guarda: en la grabación figura el nombre que escribas abajo.</p>
      {list === null ? <p className="muted">Buscando ventanas…</p> : list.length === 0 ? <p className="muted">No hay ventanas para elegir.</p> : (
        <div className="grid c2" style={{ gap: 10, maxHeight: 360, overflow: 'auto' }}>
          {list.map((w) => (
            <button type="button" key={w.id} className={`window-choice ${sel === w.id ? 'selected' : ''}`} data-testid="collab-window-option" onClick={() => setSel(w.id)}>
              <img src={w.thumbnail} alt="" />
              <span className="small">{w.title || 'Ventana sin título'}</span>
            </button>
          ))}
        </div>
      )}
      <Field label="¿Cómo querés que figure?" hint="Por ejemplo: Sistema de pedidos. No uses datos personales.">
        <input className="input" data-testid="collab-window-label" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} />
      </Field>
      <label className="check"><input type="checkbox" data-testid="collab-window-onstep" checked={onStep} onChange={(e) => setOnStep(e.target.checked)} /><span>Tomar también una imagen cada vez que marco un paso</span></label>
    </Modal>
  )
}

export function EvidencePanel({ rec, act, compact = false }: { state: CollabState; rec: ActiveRecording; act: Act; compact?: boolean }) {
  const ev = rec.evidence
  const [picking, setPicking] = useState(false)
  if (!ev) return null
  const hasImages = ev.sources.some((s) => s.origin === 'imagen')
  const c = window.radar.collab
  const shoot = (delay: number): void => { void act(() => c.captureImage(delay)) }

  const imageControls = hasImages && (
    <div className="row wrap" style={{ gap: 6 }}>
      {ev.imageWindow ? (
        <>
          <span className="small grow">Ventana: <b>{ev.imageWindow}</b></span>
          <Button size="sm" data-testid="collab-image-now" disabled={rec.paused} onClick={() => shoot(0)}>Tomar imagen</Button>
          {!compact && <Button size="sm" data-testid="collab-image-delay" disabled={rec.paused} onClick={() => shoot(3)}>En 3 s</Button>}
          {ev.imageCountdown != null && <span className="small" role="status">Imagen en {ev.imageCountdown} s…</span>}
        </>
      ) : (
        !compact && <Button size="sm" data-testid="collab-window-pick" disabled={rec.paused} onClick={() => setPicking(true)}>Elegir ventana para imágenes</Button>
      )}
      {!compact && ev.imageWindow && <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>Cambiar ventana</Button>}
      {picking && <WindowPicker act={act} onClose={() => setPicking(false)} />}
    </div>
  )

  if (compact) return hasImages && ev.imageWindow ? <div>{imageControls}</div> : null

  return (
    <Card title="Evidencia de esta grabación">
      <p className="small muted" style={{ marginTop: 0 }}>Solo los orígenes que elegiste al empezar. Al pausar, bloquear la computadora o cerrar Radar se detienen todos.</p>
      <EvidenceSources sources={ev.sources} counts={ev.counts} />
      {ev.sources.some((s) => s.state === 'desconectado' && s.origin === 'navegador') && (
        <div style={{ marginTop: 8 }}><Callout tone="warn">La extensión del navegador todavía no se conectó. Revisá que esté instalada y vinculada (Privacidad y ajustes). La grabación sigue con los demás orígenes.</Callout></div>
      )}
      {hasImages && <><hr />{imageControls}</>}
      {ev.recent.length > 0 && (
        <>
          <hr />
          <div className="small muted">Último anotado</div>
          <ul className="plain small" data-testid="collab-evidence-recent">{ev.recent.slice(0, 5).map((e) => <li key={e.id}>{describeEvidence(e)}</li>)}</ul>
        </>
      )}
    </Card>
  )
}
