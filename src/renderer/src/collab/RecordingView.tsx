import { useState } from 'react'
import type { ActiveRecording, CellWatchStatus, CollabState } from '@shared/types'
import { Badge, Button, Callout, Card, fmt, useUi } from '../ui'
import type { Act } from './CollabApp'
import { nextStep, stepSelection } from './steps'
import { RECOVERED_PAUSE_NOTICE, RECOVERED_PAUSE_SHORT } from './logic'
import { EvidencePanel } from './EvidencePanel'

const WATCH_LABEL: Record<CellWatchStatus['status'], string> = {
  leyendo: 'Leyendo',
  observando: 'Observando',
  ilegible: 'No se puede leer',
  no_encontrado: 'No se encuentra',
  demasiado_grande: 'Demasiado grande',
  en_pausa: 'En pausa'
}
const WATCH_TONE: Record<CellWatchStatus['status'], 'ok' | 'warn' | 'neutral' | 'info'> = {
  leyendo: 'info',
  observando: 'ok',
  ilegible: 'warn',
  no_encontrado: 'warn',
  demasiado_grande: 'warn',
  en_pausa: 'neutral'
}

export const hhmm =(iso: string): string => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
export const hhmmss = (iso: string): string => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

function useRecActions(state: CollabState, act: Act) {
  const ui = useUi()
  const c = window.radar.collab
  const leave = async (fn: () => Promise<CollabState>): Promise<void> => {
    const s = await act(fn)
    if (s?.compact) await act(() => c.setCompact(false))
  }
  return {
    mark: (name: string) => { const n = name.trim(); return n ? act(() => c.markStep(n)) : Promise.resolve(null) },
    togglePause: (rec: ActiveRecording) => act(() => (rec.paused ? c.resume() : c.pause())),
    finish: () => leave(() => c.finish()),
    discard: async () => {
      const ok = await ui.confirm({ title: 'Descartar grabación', message: 'Se borra esta grabación y no se guarda nada. ¿Seguro?', confirmLabel: 'Descartar', danger: true })
      if (ok) await leave(() => c.discard())
    },
    setCompact: (v: boolean) => act(() => c.setCompact(v)),
    compact: state.compact
  }
}

export function RecordingView({ state, rec, act, recovered = false }: { state: CollabState; rec: ActiveRecording; act: Act; recovered?: boolean }) {
  const a = useRecActions(state, act)
  const proc = state.kit?.processes.find((p) => p.name === rec.processName) ?? null
  const steps = proc?.steps ?? []
  const next = nextStep(rec.steps.map((s) => s.name), steps, rec.currentStep)
  const status = rec.paused ? 'En pausa' : 'Grabando'
  const [selStep, setSelStep] = useState('')
  const [otherStep, setOtherStep] = useState('')
  const [note, setNote] = useState('')
  const stepValue = stepSelection(selStep, steps, next)

  // Después de marcar se suelta la elección manual: el selector vuelve a proponer el paso que sigue.
  const markSelected = async (): Promise<void> => { if (await a.mark(stepValue)) setSelStep('') }
  const markOther = async (): Promise<void> => { if (await a.mark(otherStep)) setOtherStep('') }
  const sendNote = async (): Promise<void> => {
    const t = note.trim(); if (!t) return
    if (await act(() => window.radar.collab.addNote(t))) setNote('')
  }

  const pauseBtn = <Button data-testid="collab-pause" onClick={() => void a.togglePause(rec)}>{rec.paused ? 'Reanudar' : 'Pausar'}</Button>

  if (state.compact) {
    return (
      <div className="compact" style={{ width: '100%' }}>
        <div className="strip drag">
          <span className={`rec-dot ${rec.paused ? 'paused' : ''}`} aria-hidden />
          <span className="clock sm" data-testid="collab-clock" aria-label={status}>{fmt.duration(rec.elapsedSeconds)}</span>
          <span className="small muted grow">{status}</span>
          <Button size="sm" variant="ghost" className="no-drag" data-testid="collab-compact-off" title="Volver a la ventana grande" onClick={() => void a.setCompact(false)}>Ampliar</Button>
        </div>
        <div className="body no-drag">
          {recovered && <div className="small" role="status" title={RECOVERED_PAUSE_NOTICE} style={{ color: 'var(--warn)', fontWeight: 600 }} data-testid="collab-recovered">{RECOVERED_PAUSE_SHORT}</div>}
          <div className="cur-app">Aplicación: <b>{rec.currentApp ?? '—'}</b></div>
          {rec.kind === 'guided' && (steps.length > 0 ? (
            <div className="row">
              <select className="select grow" aria-label="Próximo paso" data-testid="collab-step-select" value={stepValue} onChange={(e) => setSelStep(e.target.value)}>
                {steps.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <Button variant="primary" data-testid="collab-step-mark" onClick={() => void markSelected()}>Marcar</Button>
            </div>
          ) : (
            <div className="row">
              <input className="input grow" aria-label="Paso" placeholder="Marcar un paso" data-testid="collab-step-input" value={otherStep} onChange={(e) => setOtherStep(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void markOther() }} />
              <Button variant="primary" data-testid="collab-step-mark" disabled={!otherStep.trim()} onClick={() => void markOther()}>Marcar</Button>
            </div>
          ))}
          {rec.currentStep && <div className="cur-app">Paso actual: <b>{rec.currentStep}</b></div>}
          <EvidencePanel state={state} rec={rec} act={act} compact />
          <div className="row" style={{ marginTop: 'auto' }}>
            {pauseBtn}
            <Button variant="primary" data-testid="collab-finish" onClick={() => void a.finish()}>Terminar</Button>
          </div>
        </div>
      </div>
    )
  }

  const max = Math.max(1, ...rec.appTotals.map((t) => t.seconds))
  return (
    <div className="main" style={{ width: '100%' }}>
      <div className="page" style={{ maxWidth: 900 }}>
        {recovered && <div role="status" style={{ marginBottom: 14 }} data-testid="collab-recovered"><Callout tone="warn">{RECOVERED_PAUSE_NOTICE}</Callout></div>}
        <Card>
          <div className="row wrap">
            <span className={`rec-dot ${rec.paused ? 'paused' : ''}`} aria-hidden />
            <span className={`rec-status ${rec.paused ? 'paused' : ''}`} data-testid="collab-status" role="status">{status}</span>
            <span className="grow" />
            <div style={{ textAlign: 'right' }}>
              <div className="clock" data-testid="collab-clock">{fmt.duration(rec.elapsedSeconds)}</div>
              <div className="small muted tnum">Tiempo activo: {fmt.duration(rec.activeSeconds)}</div>
            </div>
          </div>
          <hr />
          <dl className="kv" style={{ margin: 0 }}>
            <dt>Tarea</dt><dd>{rec.kind === 'passive' ? 'Mi jornada' : rec.processName ?? '—'}</dd>
            {rec.kind === 'guided' && <><dt>Caso</dt><dd>{rec.caseId || '—'}</dd></>}
            <dt>Aplicación</dt><dd>{rec.currentApp ?? '—'}</dd>
            {rec.kind === 'guided' && <><dt>Paso actual</dt><dd>{rec.currentStep ?? '—'}</dd></>}
          </dl>
        </Card>
        <div className="sticky-actions" style={{ margin: '14px 0' }}>
          {pauseBtn}
          <Button variant="primary" data-testid="collab-finish" onClick={() => void a.finish()}>Terminar y guardar</Button>
          <Button variant="danger" data-testid="collab-discard" onClick={() => void a.discard()}>Descartar</Button>
          <span className="grow" />
          <Button data-testid="collab-compact-on" onClick={() => void a.setCompact(true)}>Ventana chica</Button>
        </div>
        <div className="two-col">
          <div className="col">
            {rec.kind === 'guided' && (
              <Card title="Marcar paso">
                {steps.length > 0 && (
                  <div className="row wrap" style={{ marginBottom: 10 }}>
                    {steps.map((s, i) => (
                      <Button key={s} className={`step-btn ${s === next ? 'next' : ''}`} data-testid={`collab-step-${i}`} onClick={() => void a.mark(s)}>{s === next ? `Siguiente: ${s}` : s}</Button>
                    ))}
                  </div>
                )}
                <div className="row">
                  <input className="input grow" aria-label="Otro paso" placeholder={steps.length ? 'Otro paso…' : 'Nombre del paso'} data-testid="collab-step-input" value={otherStep} onChange={(e) => setOtherStep(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void markOther() }} />
                  <Button data-testid="collab-step-add" disabled={!otherStep.trim()} onClick={() => void markOther()}>Marcar</Button>
                </div>
                {rec.steps.length > 0 && (
                  <ol className="step-list" style={{ marginTop: 12 }}>
                    {rec.steps.map((s, i) => <li key={`${s.startedAt}-${i}`}><span className="t">{hhmm(s.startedAt)}</span><span>{s.name}</span></li>)}
                  </ol>
                )}
              </Card>
            )}
            {(rec.cellWatch?.length ?? 0) > 0 && (
              <Card title="Planillas">
                <p className="small muted" style={{ marginTop: 0 }}>Cada vez que guardás, se compara con la versión anterior. Se anotan hoja, celda y tipo de cambio; nunca valores ni fórmulas.</p>
                {rec.cellWatch!.map((w) => (
                  <div className="row" key={w.id} data-testid="collab-cell-watch" style={{ marginBottom: 4 }}>
                    <span className="grow" title={w.name}>{w.name}</span>
                    <span className="small muted tnum">{fmt.int(w.versions)} guardado(s) · {fmt.int(w.cells)} celda(s)</span>
                    <Badge tone={WATCH_TONE[w.status]}>{WATCH_LABEL[w.status]}</Badge>
                  </div>
                ))}
                {rec.cellWatch!.some((w) => w.gaps > 0) && <p className="small" style={{ color: 'var(--warn)', marginBottom: 0 }}>Hubo ratos en que un libro no se pudo leer: quedan marcados como hueco y lo que cambió se suma al guardado siguiente.</p>}
              </Card>
            )}
            <EvidencePanel state={state} rec={rec} act={act} />
            <Card title="Nota rápida">
              <div className="row">
                <input className="input grow" aria-label="Nota" data-testid="collab-note-input" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void sendNote() }} placeholder="Escribí y apretá Enter" />
                <Button data-testid="collab-note-add" disabled={!note.trim()} onClick={() => void sendNote()}>Agregar</Button>
              </div>
              <p className="small muted" style={{ marginTop: 6, marginBottom: 0 }}>Por ejemplo: acá siempre tengo que esperar a que cargue.</p>
              {rec.notes.length > 0 && <p className="small muted" style={{ marginTop: 6, marginBottom: 0 }}>Notas guardadas: {fmt.int(rec.notes.length)}</p>}
            </Card>
          </div>
          <Card title="Tiempo por aplicación">
            {rec.appTotals.length === 0 ? <p className="muted">Todavía no hay datos.</p> : rec.appTotals.map((t) => (
              <div className="app-row" key={t.app}>
                <span className="name" title={t.app}>{t.app}</span>
                <div className="bar"><span style={{ width: `${(t.seconds / max) * 100}%` }} /></div>
                <span className="small tnum num">{fmt.duration(t.seconds)}</span>
              </div>
            ))}
          </Card>
        </div>
      </div>
    </div>
  )
}
