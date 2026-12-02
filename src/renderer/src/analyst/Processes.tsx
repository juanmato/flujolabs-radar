import { useState } from 'react'
import type { Process } from '@shared/types'
import { Button, Callout, Card, Empty, Field, Modal, Spinner, fmt, useAsync, useUi } from '../ui'
import { ReviewBadge, ScoreRecBadge, SourceDots, useProject } from './common'

export function ProcessesView() {
  const { project, version, refresh, go } = useProject()
  const list = useAsync(() => window.radar.processes.list(project.id), [project.id, version])
  const [creating, setCreating] = useState(false)

  const rows = [...(list.data ?? [])].sort((a, b) => (b.score.hoursYearAsIs ?? -1) - (a.score.hoursYearAsIs ?? -1))
  const open = (id: string): void => go({ section: 'procesos', processId: id })

  return (
    <div className="page">
      <div className="page-header">
        <div className="titles">
          <h1>Procesos</h1>
          <p className="muted">Cada proceso junta lo contado, lo registrado y lo medido. Hacé clic en uno para ver sus pasos, evaluarlo y recomendar qué hacer.</p>
        </div>
        <div className="actions">
          <Button variant="primary" onClick={() => setCreating(true)} data-testid="process-new">Nuevo proceso</Button>
        </div>
      </div>

      <Card flush>
        {list.error && <div style={{ padding: 16 }}><Callout tone="bad">{list.error}</Callout></div>}
        {!list.data && !list.error && <Spinner />}
        {list.data && rows.length === 0 && (
          <Empty title="Todavía no hay procesos"
            actions={<>
              <Button variant="primary" onClick={() => setCreating(true)}>Nuevo proceso</Button>
              <Button onClick={() => go({ section: 'fuentes' })}>Extraer de una entrevista</Button>
            </>}>
            Creá un proceso a mano, pedile a la IA que los saque de una entrevista, o importá un registro del sistema: cada uno crea su proceso.
          </Empty>
        )}
        {rows.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Proceso</th><th>Responsable</th><th>Fuentes</th>
                  <th className="num">Casos/mes</th><th className="num">Min/caso</th><th className="num">Horas/año</th>
                  <th>Recomendación</th><th>Revisión</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.process.id} className="click" tabIndex={0} data-testid="process-row"
                    onClick={() => open(s.process.id)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(s.process.id) } }}>
                    <td style={{ fontWeight: 600 }}>{s.process.name}<div className="small muted">{s.nSteps} {s.nSteps === 1 ? 'paso' : 'pasos'}</div></td>
                    <td className="small">{s.process.owner || <span className="muted">—</span>}</td>
                    <td><SourceDots sources={s.metrics.sources} /></td>
                    <td className="num">{fmt.dec(s.score.casesPerMonth)}</td>
                    <td className="num">{fmt.dec(s.score.minutesPerCase)}</td>
                    <td className="num">{fmt.hours(s.score.hoursYearAsIs)}</td>
                    <td><ScoreRecBadge score={s.score} /></td>
                    <td><ReviewBadge state={s.candidate?.reviewState} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {creating && <NewProcessModal onClose={() => setCreating(false)} onCreated={(p) => { setCreating(false); refresh(); open(p.id) }} />}
    </div>
  )
}

export function NewProcessModal({ onClose, onCreated }: { onClose: () => void; onCreated: (p: Process) => void }) {
  const ui = useUi()
  const { project } = useProject()
  const [name, setName] = useState('')
  const [owner, setOwner] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (): Promise<void> => {
    if (!name.trim()) { ui.toast('Poné un nombre al proceso.', 'error'); return }
    setBusy(true)
    try {
      onCreated(await window.radar.processes.create(project.id, { name: name.trim(), owner: owner.trim(), description: description.trim() }))
    } catch (e) { ui.fail(e) } finally { setBusy(false) }
  }

  return (
    <Modal title="Nuevo proceso" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={submit} busy={busy} data-testid="new-process-submit">Crear proceso</Button></>}>
      <form className="col" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label="Nombre" hint="Un verbo y un objeto: «Cargar facturas de proveedores», «Responder consultas de stock».">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="new-process-name" />
        </Field>
        <Field label="Responsable">
          <input className="input" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Área o persona" data-testid="new-process-owner" />
        </Field>
        <Field label="Descripción (opcional)">
          <textarea className="textarea" value={description} onChange={(e) => setDescription(e.target.value)} style={{ minHeight: 70 }} data-testid="new-process-description" />
        </Field>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}
