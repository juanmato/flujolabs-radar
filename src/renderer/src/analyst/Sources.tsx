import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureImportResult, ImportResult, LogMapping, ProcessSummary, Source, TablePreview } from '@shared/types'
import { Button, Callout, Card, Empty, Field, Modal, Spinner, fmt, useAsync, useUi } from '../ui'
import { Group, SourceKindBadge, useProject } from './common'
import { NewProcessModal } from './Processes'
import { UNSAVED_TEXT_SOURCE, mergeLoadedText, splitDateOrderWarnings } from './logic'

type ResultView = { title: string; result: ImportResult | CaptureImportResult }

export function SourcesView() {
  const ui = useUi()
  const { project, version, refresh, extractions, startExtraction, reviewExtraction, saved, go } = useProject()
  const list = useAsync(() => window.radar.sources.list(project.id), [project.id, version])
  const [adding, setAdding] = useState(false)
  const [table, setTable] = useState<TablePreview | null>(null)
  const [result, setResult] = useState<ResultView | null>(null)
  const [reading, setReading] = useState<Source | null>(null)
  const [manualFor, setManualFor] = useState<Source | null>(null)
  const [busy, setBusy] = useState('')

  const pickTable = async (): Promise<void> => {
    setBusy('table')
    try { const t = await window.radar.sources.pickTable(); if (t) setTable(t) } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const importCapture = async (): Promise<void> => {
    setBusy('capture')
    try {
      const r = await window.radar.sources.importCapture(project.id)
      if (r) { setResult({ title: 'Capturas importadas', result: r }); refresh() }
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const importAw = async (): Promise<void> => {
    setBusy('aw')
    try {
      const r = await window.radar.sources.importActivityWatch(project.id)
      if (r) { setResult({ title: 'Datos de ActivityWatch importados', result: r }); refresh() }
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const exportKit = async (): Promise<void> => {
    setBusy('kit')
    try { saved(await window.radar.sources.exportKit(project.id), 'Kit para colaboradores') } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const remove = async (s: Source): Promise<void> => {
    const ok = await ui.confirm({
      title: 'Eliminar fuente',
      message: <>Se va a eliminar <b>{s.name}</b> y todo lo que se calculó a partir de ella (eventos, tiempos medidos y citas). Los procesos quedan. No se puede deshacer.</>,
      confirmLabel: 'Eliminar fuente', danger: true
    })
    if (!ok) return
    try { await window.radar.sources.remove(project.id, s.id); ui.toast('Fuente eliminada.'); refresh() } catch (e) { ui.fail(e) }
  }

  const sources = [...(list.data ?? [])].sort((a, b) => b.addedAt.localeCompare(a.addedAt))

  return (
    <div className="page">
      <div className="page-header">
        <div className="titles">
          <h1>Fuentes</h1>
          <p className="muted">Todo lo que sabés del trabajo del cliente: lo que cuentan, lo que registran sus sistemas y lo que se mide en pantalla.</p>
        </div>
      </div>

      <div className="a-stack">
        <div className="a-auto">
          <div className="card a-action">
            <h2 style={{ margin: 0 }}>Entrevista o documento</h2>
            <p>Notas de una entrevista, un manual o un instructivo. Es la forma más rápida de empezar.</p>
            <Button variant="primary" onClick={() => setAdding(true)} data-testid="source-add-text">Agregar entrevista o documento</Button>
          </div>
          <div className="card a-action">
            <h2 style={{ margin: 0 }}>Registro de un sistema</h2>
            <p>Una planilla CSV o Excel exportada del sistema del cliente, con un caso por fila y fecha de cada paso.</p>
            <Button onClick={pickTable} busy={busy === 'table'} data-testid="source-import-log">Importar registro de un sistema</Button>
          </div>
          <div className="card a-action">
            <h2 style={{ margin: 0 }}>Capturas de colaboradores</h2>
            <p>Los archivos que mandan los colaboradores después de grabar su trabajo con la app (uno o varios a la vez).</p>
            <p className="small">Si el cliente ya usa ActivityWatch (un registrador de tiempo gratuito), también podés importar su exportación en JSON.</p>
            <div className="row wrap">
              <Button onClick={importCapture} busy={busy === 'capture'} data-testid="source-import-capture">Importar capturas de colaboradores</Button>
              <Button variant="ghost" onClick={importAw} busy={busy === 'aw'} data-testid="source-import-aw">Importar ActivityWatch</Button>
            </div>
          </div>
          <div className="card a-action">
            <h2 style={{ margin: 0 }}>Kit para colaboradores</h2>
            <p>El archivo que le mandás a cada persona junto con el instalador, para que elija el proceso cuando graba.</p>
            <Button onClick={exportKit} busy={busy === 'kit'} data-testid="source-export-kit">Guardar kit para colaboradores</Button>
          </div>
        </div>

        <Card title="Fuentes cargadas" flush>
          {list.error && <div style={{ padding: 16 }}><Callout tone="bad">{list.error}</Callout></div>}
          {!list.data && !list.error && <Spinner />}
          {list.data && sources.length === 0 && (
            <Empty title="Todavía no cargaste fuentes"
              actions={<Button variant="primary" onClick={() => setAdding(true)}>Agregar entrevista o documento</Button>}>
              Empezá pegando las notas de una entrevista con quien hace el trabajo.
            </Empty>
          )}
          {sources.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Tipo</th><th>Nombre</th><th>Fecha</th><th>Resumen</th><th className="num">Acciones</th></tr></thead>
                <tbody>
                  {sources.map((s) => {
                    const job = extractions[s.id]
                    const isText = s.kind === 'interview' || s.kind === 'document'
                    return (
                      <tr key={s.id} data-testid="source-row">
                        <td><SourceKindBadge kind={s.kind} /></td>
                        <td style={{ fontWeight: 600 }}>{s.name}</td>
                        <td className="small muted" style={{ whiteSpace: 'nowrap' }}>{fmt.date(s.addedAt)}</td>
                        <td className="small muted"><div className="a-truncate" title={s.summary}>{s.summary || '—'}</div></td>
                        <td className="a-actions-cell">
                          <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                            {s.hasText && <Button size="sm" variant="ghost" onClick={() => setReading(s)} data-testid="source-view">Ver texto</Button>}
                            {isText && !job && <Button size="sm" onClick={() => startExtraction(s)} data-testid="source-extract">Extraer procesos con IA</Button>}
                            {isText && job?.status === 'running' && <span className="row small muted" style={{ gap: 6 }}><span className="spinner" />Leyendo con IA…</span>}
                            {isText && job?.status === 'done' && <Button size="sm" variant="primary" onClick={() => reviewExtraction(s.id)}>Revisar propuesta</Button>}
                            <Button size="sm" variant="ghost" onClick={() => remove(s)} aria-label={`Eliminar ${s.name}`} data-testid="source-delete">Eliminar</Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {adding && <TextSourceModal onClose={() => setAdding(false)} onAdded={(s) => { setAdding(false); refresh(); setReading(s) }} />}
      {table && <LogImportWizard preview={table} onClose={() => setTable(null)} onImported={(r) => { setTable(null); setResult({ title: 'Registro importado', result: r }); refresh() }} />}
      {result && <ResultModal view={result} onClose={() => setResult(null)} onGoProcesses={() => { setResult(null); go({ section: 'procesos' }) }} />}
      {reading && (
        <ReadModal source={reading} onClose={() => setReading(null)}
          onExtract={() => { const s = reading; setReading(null); startExtraction(s) }}
          onManual={() => { const s = reading; setReading(null); setManualFor(s) }} />
      )}
      {manualFor && <NewProcessModal onClose={() => setManualFor(null)} onCreated={(p) => { setManualFor(null); refresh(); go({ section: 'procesos', processId: p.id }) }} />}
    </div>
  )
}

// ---------- Entrevista o documento ----------
type LoadedDoc = { name: string; text: string }

function TextSourceModal({ onClose, onAdded }: { onClose: () => void; onAdded: (s: Source) => void }) {
  const ui = useUi()
  const { project, markUnsaved } = useProject()
  const [name, setName] = useState('')
  const [kind, setKind] = useState<'interview' | 'document'>('interview')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  // Archivo recién elegido cuando ya había texto escrito: se pregunta si reemplazar o agregar al final.
  const [loaded, setLoaded] = useState<LoadedDoc | null>(null)
  const asking = useRef(false)
  const hasText = text.trim().length > 0

  // Mientras haya texto sin guardar, se avisa antes de cerrar la ventana o de irse a otra sección.
  useEffect(() => { markUnsaved(UNSAVED_TEXT_SOURCE, hasText) }, [hasText, markUnsaved])
  useEffect(() => () => markUnsaved(UNSAVED_TEXT_SOURCE, false), [markUnsaved])

  /** Cancelar, Escape o clic en el fondo: si hay texto, pregunta antes de perderlo. */
  const requestClose = useCallback(async (): Promise<void> => {
    if (asking.current) return
    if (!hasText) { onClose(); return }
    asking.current = true
    try {
      const ok = await ui.confirm({
        title: '¿Descartar el texto?',
        message: 'Todavía no guardaste esta fuente. Si cerrás, se pierde el texto que pegaste o cargaste.',
        confirmLabel: 'Descartar texto', danger: true
      })
      if (ok) onClose()
    } finally { asking.current = false }
  }, [hasText, onClose, ui])

  const applyDoc = (d: LoadedDoc, mode: 'replace' | 'append'): void => {
    setName((n) => n.trim() ? n : d.name)
    setText((t) => mergeLoadedText(t, d.text, mode))
    if (!name.trim() && /\.(pdf|docx)$/i.test(d.name)) setKind('document')
  }
  const pick = async (): Promise<void> => {
    setBusy('pick')
    try {
      const d = await window.radar.sources.pickDocument()
      if (d) {
        if (hasText) setLoaded(d)
        else applyDoc(d, 'replace')
      }
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const submit = async (): Promise<void> => {
    if (!name.trim()) { ui.toast('Poné un nombre (por ejemplo, "Entrevista con Laura, administración").', 'error'); return }
    if (!text.trim()) { ui.toast('Pegá el texto o cargá un archivo.', 'error'); return }
    setBusy('save')
    try { onAdded(await window.radar.sources.addText(project.id, { kind, name: name.trim(), text })) } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const onRequestClose = (): void => { void requestClose() }

  return (
    <>
    <Modal title="Agregar entrevista o documento" wide onClose={onRequestClose}
      footer={<><Button onClick={onRequestClose} data-testid="text-source-cancel">Cancelar</Button><Button variant="primary" onClick={submit} busy={busy === 'save'} data-testid="text-source-submit">Guardar fuente</Button></>}>
      <div className="col">
        <div className="a-form2">
          <Field label="Nombre">
            <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Entrevista con Laura (administración)" data-testid="text-source-name" />
          </Field>
          <Field label="Tipo">
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value as 'interview' | 'document')} data-testid="text-source-kind">
              <option value="interview">Entrevista</option>
              <option value="document">Documento (manual, instructivo, procedimiento)</option>
            </select>
          </Field>
        </div>
        <Group id="text-source-text-label" label="Texto" hint="Podés pegar notas sueltas o una transcripción. Formatos de archivo: .txt, .md, .docx, .pdf.">
          <div className="row" style={{ marginBottom: 6 }}>
            <Button size="sm" onClick={pick} busy={busy === 'pick'} data-testid="text-source-pick">Cargar archivo…</Button>
            {text && <span className="small muted">{fmt.int(text.length)} caracteres</span>}
          </div>
          <textarea className="textarea" aria-labelledby="text-source-text-label" style={{ minHeight: 260 }} value={text} onChange={(e) => setText(e.target.value)}
            placeholder="Pegá acá el texto de la entrevista o del documento…" data-testid="text-source-text" />
        </Group>
      </div>
    </Modal>
      {loaded && (
        <Modal title="Ya hay texto escrito" onClose={() => setLoaded(null)}
          footer={<>
            <Button onClick={() => setLoaded(null)}>Cancelar</Button>
            <Button onClick={() => { applyDoc(loaded, 'replace'); setLoaded(null) }} data-testid="text-source-load-replace">Reemplazar</Button>
            <Button variant="primary" onClick={() => { applyDoc(loaded, 'append'); setLoaded(null) }} data-testid="text-source-load-append">Agregar al final</Button>
          </>}>
          <p style={{ margin: 0 }}>¿Qué hacemos con el texto de <b>{loaded.name}</b>? Podés reemplazar lo que ya escribiste o agregarlo al final.</p>
        </Modal>
      )}
    </>
  )
}

function ReadModal({ source, onClose, onExtract, onManual }: { source: Source; onClose: () => void; onExtract: () => void; onManual: () => void }) {
  const { project } = useProject()
  const text = useAsync(() => window.radar.sources.getText(project.id, source.id), [project.id, source.id])
  const isText = source.kind === 'interview' || source.kind === 'document'
  return (
    <Modal title={source.name} wide onClose={onClose}
      footer={<>
        <Button onClick={onClose}>Cerrar</Button>
        {isText && <Button onClick={onManual} data-testid="source-manual-process">Crear proceso a mano</Button>}
        {isText && <Button variant="primary" onClick={onExtract} data-testid="source-read-extract">Extraer procesos con IA</Button>}
      </>}>
      {isText && <p className="small muted">Para pasar esta fuente a procesos y pasos, pedile a la IA que la lea (vas a revisar todo antes de guardar) o creá el proceso a mano.</p>}
      {text.error ? <Callout tone="bad">{text.error}</Callout> : text.data == null ? <Spinner /> : <div className="a-reading">{text.data || 'Sin texto.'}</div>}
    </Modal>
  )
}

// ---------- Asistente de importación de registro ----------
const MAP_FIELDS: { key: keyof LogMapping; label: string; required: boolean; hint: string }[] = [
  { key: 'caseId', label: 'N° de caso', required: true, hint: 'Identifica cada trámite, pedido o factura.' },
  { key: 'activity', label: 'Actividad', required: true, hint: 'Qué se hizo en esa fila.' },
  { key: 'timestamp', label: 'Fecha y hora', required: true, hint: 'Cuándo pasó.' },
  { key: 'performer', label: 'Persona', required: false, hint: 'Quién lo hizo.' },
  { key: 'application', label: 'Sistema', required: false, hint: 'En qué sistema o aplicación.' },
  { key: 'durationMinutes', label: 'Duración en minutos', required: false, hint: 'Si el sistema registra cuánto llevó.' }
]
const NEW = '__new__'

function LogImportWizard({ preview, onClose, onImported }: { preview: TablePreview; onClose: () => void; onImported: (r: ImportResult) => void }) {
  const ui = useUi()
  const { project } = useProject()
  const processes = useAsync(() => window.radar.processes.list(project.id), [project.id])
  const [mapping, setMapping] = useState<Partial<LogMapping>>(() => {
    const m: Partial<LogMapping> = {}
    for (const f of MAP_FIELDS) { const g = preview.guess[f.key]; if (g && preview.headers.includes(g)) m[f.key] = g }
    return m
  })
  const [dateOrder, setDateOrder] = useState<'dmy' | 'mdy'>('dmy')
  const [target, setTarget] = useState<string>(NEW)
  const [newName, setNewName] = useState(() => preview.fileName.replace(/\.(csv|xlsx?|tsv)$/i, ''))
  const [busy, setBusy] = useState(false)

  const ready = !!(mapping.caseId && mapping.activity && mapping.timestamp) && (target !== NEW || newName.trim().length > 0)
  const mappedCols = new Set(Object.values(mapping).filter(Boolean))
  const tsIdx = mapping.timestamp ? preview.headers.indexOf(mapping.timestamp) : -1
  const sampleDate = tsIdx >= 0 ? preview.rows.find((r) => r[tsIdx])?.[tsIdx] : undefined

  const submit = async (): Promise<void> => {
    if (!mapping.caseId || !mapping.activity || !mapping.timestamp) return
    const m: LogMapping = { caseId: mapping.caseId, activity: mapping.activity, timestamp: mapping.timestamp }
    if (mapping.performer) m.performer = mapping.performer
    if (mapping.application) m.application = mapping.application
    if (mapping.durationMinutes) m.durationMinutes = mapping.durationMinutes
    setBusy(true)
    try {
      const r = await window.radar.sources.importLog(project.id, {
        token: preview.token, mapping: m, dateOrder,
        ...(target === NEW ? { newProcessName: newName.trim() } : { processId: target })
      })
      onImported(r)
    } catch (e) { ui.fail(e) } finally { setBusy(false) }
  }

  const procs: ProcessSummary[] = processes.data ?? []

  return (
    <Modal title="Importar registro de un sistema" wide onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" disabled={!ready} busy={busy} onClick={submit} data-testid="log-import-submit">Importar registro</Button></>}>
      <div className="col">
        <div>
          <h3>1. Revisá el archivo</h3>
          <p className="small muted">{preview.fileName} · {fmt.int(preview.rowCount)} filas. Se muestran las primeras {preview.rows.length}.</p>
          <div className="a-preview">
            <table className="table">
              <thead><tr>{preview.headers.map((h) => <th key={h} className={mappedCols.has(h) ? 'mapped' : ''}>{h}</th>)}</tr></thead>
              <tbody>{preview.rows.map((r, i) => <tr key={i}>{preview.headers.map((_, j) => <td key={j} title={r[j]}>{r[j]}</td>)}</tr>)}</tbody>
            </table>
          </div>
        </div>

        <div>
          <h3>2. Indicá qué columna es cada dato</h3>
          <p className="small muted">Los marcados con * son obligatorios. Ya elegimos los que parecían más probables: revisalos.</p>
          <div className="a-form2">
            {MAP_FIELDS.map((f) => (
              <Field key={f.key} label={`${f.label}${f.required ? ' *' : ''}`} hint={f.hint}>
                <select className="select" value={mapping[f.key] ?? ''} data-testid={`log-map-${f.key}`}
                  onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value || undefined }))}>
                  <option value="">{f.required ? 'Elegí una columna…' : 'No está en el archivo'}</option>
                  {preview.headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
              </Field>
            ))}
          </div>
        </div>

        <div className="a-form2">
          <Field label="Cómo están escritas las fechas" hint={sampleDate ? `Ejemplo del archivo: ${sampleDate}` : 'Importa solo si las fechas son del tipo 03/04/2026.'}>
            <select className="select" value={dateOrder} onChange={(e) => setDateOrder(e.target.value as 'dmy' | 'mdy')} data-testid="log-date-order">
              <option value="dmy">Día/mes/año (03/04 = 3 de abril)</option>
              <option value="mdy">Mes/día/año (03/04 = 4 de marzo)</option>
            </select>
          </Field>
          <Field label="¿A qué proceso corresponde?">
            <select className="select" value={target} onChange={(e) => setTarget(e.target.value)} data-testid="log-target-process">
              <option value={NEW}>Crear proceso nuevo</option>
              {procs.map((p) => <option key={p.process.id} value={p.process.id}>{p.process.name}</option>)}
            </select>
          </Field>
          {target === NEW && (
            <Field label="Nombre del proceso nuevo">
              <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} data-testid="log-new-process-name" />
            </Field>
          )}
        </div>
        {!ready && <p className="small muted" style={{ margin: 0 }}>Para importar, elegí las columnas de N° de caso, Actividad y Fecha y hora{target === NEW ? ', y poné un nombre al proceso' : ''}.</p>}
      </div>
    </Modal>
  )
}

function ResultModal({ view, onClose, onGoProcesses }: { view: ResultView; onClose: () => void; onGoProcesses: () => void }) {
  const r = view.result
  const cap = 'recordings' in r ? r : null
  // Si el motor leyó las fechas con el otro orden (día/mes o mes/día), se avisa arriba y bien visible.
  const { dateOrder, other } = splitDateOrderWarnings(r.warnings)
  return (
    <Modal title={view.title} onClose={onClose}
      footer={<><Button onClick={onClose} data-testid="import-result-close">Listo</Button><Button variant="primary" onClick={onGoProcesses}>Ver procesos</Button></>}>
      <div className="col">
        {dateOrder.length > 0 && (
          <div data-testid="import-date-order-warning">
            <Callout tone="warn">
              <b>Ojo con el orden de las fechas</b>
              <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{dateOrder.map((w, i) => <li key={i}>{w}</li>)}</ul>
              <div style={{ marginTop: 6 }}>Comprobá en la pestaña Medición del proceso que el período cubierto sea el que esperabas. Si el archivo mezcla los dos órdenes, corregilo en la planilla, eliminá esta fuente y volvé a importarlo.</div>
            </Callout>
          </div>
        )}
        <div className="a-stats">
          {cap && <div className="card stat"><div className="label">Grabaciones</div><div className="value">{fmt.int(cap.recordings)}</div></div>}
          <div className="card stat"><div className="label">Eventos</div><div className="value">{fmt.int(r.events)}</div></div>
          <div className="card stat"><div className="label">Casos</div><div className="value">{fmt.int(r.cases)}</div></div>
          {!cap && <div className="card stat"><div className="label">Filas salteadas</div><div className="value">{fmt.int(r.skippedRows)}</div></div>}
        </div>
        {cap && cap.createdProcesses.length > 0 && (
          <Callout>Se crearon {cap.createdProcesses.length === 1 ? 'un proceso nuevo' : `${cap.createdProcesses.length} procesos nuevos`}: {cap.createdProcesses.join(', ')}.</Callout>
        )}
        {!cap && r.skippedRows > 0 && <p className="small muted" style={{ margin: 0 }}>Las filas salteadas no tenían caso, actividad o una fecha válida.</p>}
        {other.length > 0 && (
          <Callout tone="warn">
            <b>Para revisar:</b>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{other.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </Callout>
        )}
      </div>
    </Modal>
  )
}
