import { useState } from 'react'
import type { CollabState, EvidenceChoice } from '@shared/types'
import { Button, Callout, Card, Field, useUi } from '../ui'
import type { Act } from './CollabApp'
import { FOREGROUND_UNSUPPORTED_NOTE } from './logic'

const OTHER = '__other__'

export function StartPanel({ state, act, goSettings }: { state: CollabState; act: Act; goSettings: () => void }) {
  const { kit, support } = state
  const [sel, setSel] = useState<string>(kit?.processes[0]?.id ?? OTHER)
  const [other, setOther] = useState('')
  const [caseId, setCaseId] = useState('')
  const [busy, setBusy] = useState(false)
  const [measureCells, setMeasureCells] = useState(false)
  const canMeasure = state.workbooks.length > 0
  const ui = useUi()
  const [ev, setEv] = useState<EvidenceChoice>({})
  const [folderAlias, setFolderAlias] = useState('')
  const toggleEv = async (k: keyof EvidenceChoice, on: boolean): Promise<void> => {
    // Las imágenes piden una segunda confirmación: son lo más sensible que se puede activar.
    if (k === 'images' && on) {
      const ok = await ui.confirm({
        title: 'Activar imágenes en esta grabación',
        message: 'Vas a elegir UNA ventana y solo se toma una imagen cuando vos lo pidas (o al marcar un paso, si lo activás). Antes de exportar podés ver cada imagen, excluirla o borrarla. Evitá que se vean datos personales o de clientes reales.',
        confirmLabel: 'Activar imágenes'
      })
      if (!ok) return
    }
    setEv((x) => ({ ...x, [k]: on }))
  }

  const proc = kit?.processes.find((p) => p.id === sel) ?? null
  const useKit = !!kit && kit.processes.length > 0
  const name = useKit && proc ? proc.name : other.trim()

  const start = async (): Promise<void> => {
    if (!name) return
    setBusy(true)
    await act(() => window.radar.collab.startGuided({ processId: proc ? proc.id : null, processName: name, caseId: caseId.trim(), measureCells: measureCells && canMeasure, evidence: { folders: !!ev.folders && state.folders.length > 0, programs: !!ev.programs, browser: !!ev.browser && state.sites.length > 0, images: !!ev.images } }))
    setBusy(false)
  }
  const needsApps = !state.allowAll && state.allowlist.length === 0

  return (
    <div className="col">
      <div className="page-header"><div className="titles"><h1>Grabar</h1><p className="muted">Elegí qué vas a hacer y apretá el botón. Solo se graba mientras la grabación esté en marcha.</p></div></div>
      {!support.foregroundApp && (
        <div data-testid="collab-no-foreground">
          <Callout tone="warn">
            <b>No podemos ver qué aplicación usás.</b>{support.reason ? <> {support.reason}</> : null}
            {FOREGROUND_UNSUPPORTED_NOTE.map((line) => <div key={line} style={{ marginTop: 6 }}>{line}</div>)}
          </Callout>
        </div>
      )}
      {needsApps && <Callout tone="info">Antes de grabar, elegí las aplicaciones de trabajo que querés que figuren por nombre. El resto va a aparecer como “Otra aplicación”. <Button size="sm" variant="ghost" onClick={goSettings}>Elegir aplicaciones</Button></Callout>}
      {!kit && (
        <Card title="¿Te mandaron un archivo de la agencia (.radarkit)?">
          <p className="muted">Es opcional. Si lo cargás, vas a poder elegir tu tarea de una lista y marcar los pasos más rápido.</p>
          <Button data-testid="collab-import-kit" onClick={() => void act(() => window.radar.collab.importKit())}>Cargar archivo</Button>
        </Card>
      )}
      <Card title="Grabar una tarea">
        <div className="col" style={{ maxWidth: 560 }}>
          {useKit ? (
            <Field label="¿Qué tarea vas a hacer?">
              <select className="select" data-testid="collab-process-select" value={sel} onChange={(e) => setSel(e.target.value)}>
                {kit!.processes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value={OTHER}>Otro…</option>
              </select>
            </Field>
          ) : null}
          {(!useKit || sel === OTHER) && (
            <Field label={useKit ? 'Nombre de la tarea' : '¿Qué tarea vas a hacer?'}>
              <input className="input" data-testid="collab-process-input" value={other} onChange={(e) => setOther(e.target.value)} placeholder="Por ejemplo: Cargar un pedido" maxLength={120} />
            </Field>
          )}
          <Field label="Número o nombre del caso (opcional)" hint="Por ejemplo el número de pedido, factura o cliente. Ayuda a unir tu grabación con el registro del sistema.">
            <input className="input" data-testid="collab-case-input" value={caseId} onChange={(e) => setCaseId(e.target.value)} maxLength={80} />
          </Field>
          <Field label="Planillas de Excel (opcional)" hint="Si en esta tarea trabajás con libros .xlsx, se compara cada versión que guardes con la anterior. Se anota la hoja, la celda (por ejemplo B7) y el tipo de cambio. Nunca los valores, las fórmulas ni la carpeta del archivo.">
            <div className="col" style={{ gap: 6 }}>
              {state.workbooks.map((w) => (
                <div className="row" key={w.path}>
                  <span className="grow" title={w.name} data-testid="collab-workbook">{w.name}</span>
                  <Button size="sm" variant="ghost" onClick={() => void act(() => window.radar.collab.removeWorkbook(w.path))}>Quitar</Button>
                </div>
              ))}
              <div><Button size="sm" data-testid="collab-pick-workbooks" onClick={() => void act(() => window.radar.collab.pickWorkbooks())}>{canMeasure ? 'Agregar otro libro' : 'Elegir libros .xlsx'}</Button></div>
              {canMeasure && (
                <label className="check">
                  <input type="checkbox" data-testid="collab-measure-cells" checked={measureCells} onChange={(e) => setMeasureCells(e.target.checked)} />
                  <span>Medir los cambios de celdas en esta grabación</span>
                </label>
              )}
            </div>
          </Field>
          <Field label="Más evidencia (opcional)" hint="Elegí antes de empezar qué se observa en esta grabación. Mientras grabás vas a ver cuáles están activos. Nada sale de tu computadora hasta que exportes.">
            <div className="col" style={{ gap: 8 }} data-testid="collab-evidence-choice">
              <div>
                <label className="check">
                  <input type="checkbox" data-testid="collab-ev-folders" disabled={!state.folders.length} checked={!!ev.folders && state.folders.length > 0} onChange={(e) => void toggleEv('folders', e.target.checked)} />
                  <span>Archivos de carpetas elegidas: altas, cambios, guardados, renombres y bajas (nombre del archivo y carpeta por su alias; nunca el contenido ni la ruta completa)</span>
                </label>
                <div className="col" style={{ gap: 4, marginLeft: 26, marginTop: 4 }}>
                  {state.folders.map((f) => (
                    <div className="row" key={f.path}>
                      <span className="grow small" data-testid="collab-folder">{f.alias}</span>
                      <Button size="sm" variant="ghost" onClick={() => void act(() => window.radar.collab.removeFolder(f.path))}>Quitar</Button>
                    </div>
                  ))}
                  <div className="row">
                    <input className="input" style={{ maxWidth: 220 }} aria-label="Alias de la carpeta" placeholder="Alias (por ejemplo: Pedidos)" value={folderAlias} onChange={(e) => setFolderAlias(e.target.value)} maxLength={40} />
                    <Button size="sm" data-testid="collab-pick-folder" onClick={() => void act(() => window.radar.collab.pickFolder(folderAlias)).then((s) => { if (s) setFolderAlias('') })}>Elegir carpeta</Button>
                  </div>
                </div>
              </div>
              <label className="check">
                <input type="checkbox" data-testid="collab-ev-programs" checked={!!ev.programs} onChange={(e) => void toggleEv('programs', e.target.checked)} />
                <span>Programas que se abren y cierran (solo los de tu lista de aplicaciones permitidas){state.support.programs ? '' : ' — en este sistema todavía no está disponible'}</span>
              </label>
              <label className="check">
                <input type="checkbox" data-testid="collab-ev-browser" disabled={!state.sites.length} checked={!!ev.browser && state.sites.length > 0} onChange={(e) => void toggleEv('browser', e.target.checked)} />
                <span>Navegador en sitios elegidos, con la extensión de Radar: acciones (pegar, guardar, deshacer…) y solicitudes (dominio, método, estado y duración){state.sites.length ? ` — ${state.sites.join(', ')}` : ' — primero elegí los sitios en Privacidad y ajustes'}</span>
              </label>
              <label className="check">
                <input type="checkbox" data-testid="collab-ev-images" checked={!!ev.images} onChange={(e) => void toggleEv('images', e.target.checked)} />
                <span>Imágenes de una ventana que elijas, solo cuando las pidas</span>
              </label>
            </div>
          </Field>
          <div><Button variant="primary" size="lg" data-testid="collab-start" disabled={!name} busy={busy} onClick={() => void start()}>Empezar a grabar</Button></div>
        </div>
      </Card>
      <Card title="Registrar mi jornada">
        <p className="muted">Registra solo qué aplicaciones usás y por cuánto tiempo durante el día, sin asociarlo a una tarea.</p>
        <Button data-testid="collab-start-passive" onClick={() => void act(() => window.radar.collab.startPassive())}>Registrar mi jornada</Button>
      </Card>
    </div>
  )
}
