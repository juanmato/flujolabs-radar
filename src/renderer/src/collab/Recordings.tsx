import { useEffect, useState } from 'react'
import type { Recording, RecordingSummary } from '@shared/types'
import { Badge, Button, Callout, Card, Empty, Modal, Spinner, fmt, useUi } from '../ui'
import { hhmmss } from './RecordingView'
import { CELL_BATCH_NOTE, CellBatchList } from '../ui/CellBatches'
import { EvidenceList, EvidenceSources, PROXIMITY_NOTE } from '../ui/EvidenceList'

function totalsByApp(r: Recording): { app: string; seconds: number }[] {
  const m = new Map<string, number>()
  for (const s of r.segments) m.set(s.app, (m.get(s.app) ?? 0) + s.activeSeconds)
  return [...m.entries()].map(([app, seconds]) => ({ app, seconds })).sort((a, b) => b.seconds - a.seconds)
}

export function Recordings({ alias }: { alias: string }) {
  const ui = useUi()
  const [list, setList] = useState<RecordingSummary[] | null>(null)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [detail, setDetail] = useState<Recording | null>(null)
  const [exporting, setExporting] = useState(false)
  const [lastPath, setLastPath] = useState<string | null>(null)

  const load = (): void => { window.radar.collab.listRecordings().then(setList, ui.fail) }
  useEffect(load, [])  // eslint-disable-line

  if (!list) return <Spinner />
  const all = list.length > 0 && list.every((r) => sel.has(r.id))
  const toggle = (id: string): void => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const open = (id: string): void => { window.radar.collab.getRecording(id).then(setDetail, ui.fail) }
  const del = async (r: RecordingSummary): Promise<void> => {
    const ok = await ui.confirm({ title: 'Borrar grabación', message: 'Se borra esta grabación de tu computadora. No se puede deshacer.', confirmLabel: 'Borrar', danger: true })
    if (!ok) return
    try { await window.radar.collab.deleteRecording(r.id); setSel((s) => { const n = new Set(s); n.delete(r.id); return n }); load() } catch (e) { ui.fail(e) }
  }
  const toggleBatch = async (batchId: string, excluded: boolean): Promise<void> => {
    if (!detail) return
    try { setDetail(await window.radar.collab.setBatchExcluded(detail.id, batchId, excluded)) } catch (e) { ui.fail(e) }
  }
  const toggleEvidence = async (eventId: string, excluded: boolean): Promise<void> => {
    if (!detail) return
    try { setDetail(await window.radar.collab.setEvidenceExcluded(detail.id, eventId, excluded)) } catch (e) { ui.fail(e) }
  }
  const delImage = async (imageId: string): Promise<void> => {
    if (!detail) return
    const ok = await ui.confirm({ title: 'Borrar imagen', message: 'Se borra la imagen de tu computadora y no viaja en el archivo. No se puede deshacer.', confirmLabel: 'Borrar', danger: true })
    if (!ok) return
    try { setDetail(await window.radar.collab.deleteImage(detail.id, imageId)) } catch (e) { ui.fail(e) }
  }
  const exp = async (): Promise<void> => {
    setExporting(true)
    try {
      const res = await window.radar.collab.exportCapture([...sel])
      if (res.saved) { setLastPath(res.path); ui.toast(res.path ? `Archivo guardado en ${res.path}` : 'Archivo guardado') }
    } catch (e) { ui.fail(e) } finally { setExporting(false) }
  }

  return (
    <div className="col">
      <div className="page-header">
        <div className="titles"><h1>Mis grabaciones</h1><p className="muted">Todo lo que se guardó está acá. Podés mirarlo, borrarlo o exportarlo.</p></div>
        <div className="actions"><Button variant="primary" data-testid="collab-export" disabled={sel.size === 0} busy={exporting} onClick={() => void exp()}>Exportar seleccionadas para la agencia</Button></div>
      </div>
      {lastPath && <Callout tone="ok">Se guardó el archivo en <span className="mono">{lastPath}</span>. Ahora mandáselo a la agencia por mail o como te hayan indicado.</Callout>}
      {list.length === 0 ? (
        <Card><Empty title="Todavía no hay grabaciones">Cuando termines una grabación, la vas a ver acá. Nada se envía solo.</Empty></Card>
      ) : (
        <Card flush>
          <div className="table-wrap">
            <table className="table">
              <thead><tr>
                <th><input type="checkbox" aria-label="Seleccionar todas" data-testid="collab-rec-check-all" checked={all} onChange={() => setSel(all ? new Set() : new Set(list.map((r) => r.id)))} /></th>
                <th>Fecha</th><th>Tipo</th><th>Proceso</th><th>Caso</th><th className="num">Tiempo activo</th><th className="num">Pasos</th><th>Aplicaciones</th><th></th>
              </tr></thead>
              <tbody>{list.map((r) => (
                <tr key={r.id}>
                  <td><input type="checkbox" aria-label="Seleccionar" data-testid={`collab-rec-check-${r.id}`} checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>
                  <td>{fmt.dateTime(r.startedAt)}</td>
                  <td><Badge tone={r.kind === 'guided' ? 'accent' : 'neutral'}>{r.kind === 'guided' ? 'Tarea' : 'Jornada'}</Badge></td>
                  <td>{r.processName ?? '—'}</td>
                  <td>{r.caseId || '—'}</td>
                  <td className="num">{fmt.duration(r.activeSeconds)}</td>
                  <td className="num">{fmt.int(r.nSteps)}</td>
                  <td>{r.apps.length ? r.apps.join(', ') : '—'}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>
                    <Button size="sm" data-testid={`collab-rec-view-${r.id}`} onClick={() => open(r.id)}>Ver</Button>{' '}
                    <Button size="sm" variant="danger" data-testid={`collab-rec-delete-${r.id}`} onClick={() => void del(r)}>Borrar</Button>
                  </td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
      )}
      {list.length > 0 && <p className="small muted">Al exportar se crea un archivo en tu computadora. Después tenés que mandarlo por mail o como te hayan indicado: no se envía solo. El archivo lleva las grabaciones que elijas, tal como las ves al tocar “Ver” (sin los grupos de cambios en planillas que destildes), más tu alias ({alias || 'anónimo'}), tu sistema operativo (Windows, macOS o Linux, sin versión) y la fecha en que lo exportás.</p>}
      {detail && (
        <Modal wide title="Detalle de la grabación" onClose={() => setDetail(null)} footer={<Button onClick={() => setDetail(null)}>Cerrar</Button>}>
          <Callout tone="info">Esto es todo lo que el archivo lleva de esta grabación. Además viajan tu alias ({alias || 'anónimo'}), tu sistema operativo (Windows, macOS o Linux, sin versión) y la fecha en que exportás.</Callout>
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Tipo</dt><dd>{detail.kind === 'guided' ? 'Tarea' : 'Jornada'}</dd>
            <dt>Proceso</dt><dd>{detail.processName ?? '—'}</dd>
            <dt>Caso</dt><dd>{detail.caseId || '—'}</dd>
            <dt>Empezó</dt><dd>{fmt.dateTime(detail.startedAt)} ({hhmmss(detail.startedAt)})</dd>
            <dt>Terminó</dt><dd>{fmt.dateTime(detail.endedAt)} ({hhmmss(detail.endedAt)})</dd>
            <dt>Identificadores internos</dt><dd className="mono small">grabación {detail.id}{detail.processId ? ` · proceso ${detail.processId}` : ''}</dd>
          </dl>
          <h3 style={{ marginTop: 14 }}>Pasos</h3>
          {detail.steps.length === 0 ? <p className="muted">Sin pasos marcados.</p> : (
            <div className="table-wrap"><table className="table" data-testid="collab-detail-steps">
              <thead><tr><th>Desde</th><th>Hasta</th><th>Paso</th></tr></thead>
              <tbody>{detail.steps.map((s, i) => <tr key={i}><td className="tnum">{hhmmss(s.startedAt)}</td><td className="tnum">{hhmmss(s.endedAt)}</td><td>{s.name}</td></tr>)}</tbody>
            </table></div>
          )}
          <h3 style={{ marginTop: 14 }}>Línea de tiempo de aplicaciones</h3>
          {detail.segments.length === 0 ? <p className="muted">Sin datos de aplicaciones.</p> : (
            <>
              <p className="small muted">Cada renglón es un tramo seguido en una aplicación. Los huecos entre tramos son pausas o ratos sin actividad.</p>
              <div className="table-wrap"><table className="table" data-testid="collab-detail-segments">
                <thead><tr><th>Desde</th><th>Hasta</th><th>Aplicación</th><th className="num">Tiempo activo</th><th className="num">Cambios del portapapeles</th></tr></thead>
                <tbody>{detail.segments.map((s, i) => (
                  <tr key={i}><td className="tnum">{hhmmss(s.startedAt)}</td><td className="tnum">{hhmmss(s.endedAt)}</td><td>{s.app}</td><td className="num">{fmt.duration(s.activeSeconds)}</td><td className="num">{fmt.int(s.clipboardChanges)}</td></tr>
                ))}</tbody>
              </table></div>
              <h3 style={{ marginTop: 14 }}>Total por aplicación</h3>
              <p className="small muted">Es la suma de los tramos de arriba; no es un dato aparte.</p>
              <table className="table"><tbody>{totalsByApp(detail).map((t) => <tr key={t.app}><td>{t.app}</td><td className="num">{fmt.duration(t.seconds)}</td></tr>)}</tbody></table>
            </>
          )}
          {(detail.cellWorkbooks?.length ?? 0) > 0 && (
            <>
              <h3 style={{ marginTop: 14 }}>Cambios en planillas</h3>
              <p className="small muted">
                Libros observados: {detail.cellWorkbooks!.map((w) => w.name).join(', ')}. Se ve la hoja, la celda y el tipo de cambio; no se guardan valores, fórmulas ni la carpeta del archivo. {CELL_BATCH_NOTE} Destildá un grupo si no querés que viaje en el archivo.
              </p>
              {(detail.cellBatches ?? []).length === 0 ? <p className="muted">No se guardó ninguna versión durante la grabación.</p> : (
                <CellBatchList
                  batches={detail.cellBatches!}
                  actions={(b) => (
                    <label className="check small" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label="Incluir al exportar" data-testid={`collab-batch-include-${b.id}`} checked={!b.excluded} onChange={(e) => void toggleBatch(b.id, !e.target.checked)} />
                      <span>Incluir al exportar</span>
                    </label>
                  )}
                />
              )}
            </>
          )}
          {detail.evidence && (
            <>
              <h3 style={{ marginTop: 14 }}>Evidencia</h3>
              <EvidenceSources sources={detail.evidence.sources} />
              <p className="small muted">Revisá cada evento antes de exportar: destildá lo que no quieras mandar. Las imágenes se pueden ver, excluir o borrar de tu computadora. {PROXIMITY_NOTE}</p>
              {detail.evidence.events.length === 0 ? <p className="muted">No se anotó nada en esta grabación.</p> : (
                <EvidenceList
                  rows={detail.evidence.events.map((event) => ({ event, step: event.step }))}
                  loadImage={(e) => window.radar.collab.getImage(detail.id, e.imageId)}
                  actions={(e) => (
                    <span className="row" style={{ gap: 6 }} onClick={(x) => x.stopPropagation()}>
                      <label className="check small">
                        <input type="checkbox" aria-label="Incluir al exportar" data-testid={`collab-ev-include-${e.id}`} checked={!e.excluded} onChange={(x) => void toggleEvidence(e.id, !x.target.checked)} />
                        <span>Incluir</span>
                      </label>
                      {e.kind === 'imagen' && <Button size="sm" variant="ghost" data-testid={`collab-image-delete-${e.id}`} onClick={() => void delImage(e.imageId)}>Borrar imagen</Button>}
                    </span>
                  )}
                />
              )}
            </>
          )}
          <h3 style={{ marginTop: 14 }}>Notas</h3>
          {detail.notes.length === 0 ? <p className="muted">Sin notas.</p> : <ul className="step-list">{detail.notes.map((n, i) => <li key={i}><span className="t" style={{ width: '8.5ch' }}>{hhmmss(n.at)}</span><span>{n.text}</span></li>)}</ul>}
        </Modal>
      )}
    </div>
  )
}
