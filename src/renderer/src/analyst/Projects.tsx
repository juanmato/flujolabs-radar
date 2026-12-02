import { useState } from 'react'
import type { ProjectMeta } from '@shared/types'
import { Button, Callout, Empty, Field, Modal, Spinner, fmt, useAsync, useUi } from '../ui'
import { CURRENCIES, NumHint, readNum } from './common'

export function ProjectsScreen({ onOpen, onSettings, onSwitchMode }: {
  onOpen: (p: ProjectMeta) => void
  onSettings: () => void
  onSwitchMode: () => void
}) {
  const ui = useUi()
  const list = useAsync(() => window.radar.projects.list(), [])
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState<string>('')

  const demo = async (): Promise<void> => {
    setBusy('demo')
    try { onOpen(await window.radar.projects.createDemo()) } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const importFile = async (): Promise<void> => {
    setBusy('import')
    try {
      const p = await window.radar.projects.importFile()
      if (p) { ui.toast(`Se importó "${p.name}".`); onOpen(p) }
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const exportFile = async (p: ProjectMeta): Promise<void> => {
    setBusy(`export-${p.id}`)
    try {
      const r = await window.radar.projects.exportFile(p.id)
      if (r.saved) ui.toast(`Copia guardada en ${r.path ?? 'la carpeta elegida'}`)
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const remove = async (p: ProjectMeta): Promise<void> => {
    const ok = await ui.confirm({
      title: 'Eliminar diagnóstico',
      message: <>Se va a eliminar <b>{p.name}</b> ({p.client}) con todas sus fuentes, procesos y evaluaciones. No se puede deshacer. Si querés conservarlo, exportá una copia antes.</>,
      confirmLabel: 'Eliminar diagnóstico', danger: true
    })
    if (!ok) return
    setBusy(`remove-${p.id}`)
    try { await window.radar.projects.remove(p.id); ui.toast('Diagnóstico eliminado.'); list.reload() } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const projects = [...(list.data ?? [])].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))

  return (
    <div className="main" style={{ height: "100%" }}>
      <div className="a-projects">
        <div className="page-header">
          <div className="titles">
            <h1>Diagnósticos</h1>
            <p className="muted">Cada diagnóstico reúne las entrevistas, registros y capturas de un cliente, y termina en un informe para el dueño.</p>
          </div>
          <div className="actions">
            <Button onClick={importFile} busy={busy === 'import'} data-testid="project-import">Importar diagnóstico</Button>
            <Button onClick={demo} busy={busy === 'demo'} data-testid="project-demo">Ver un ejemplo</Button>
            <Button variant="primary" onClick={() => setCreating(true)} data-testid="project-new">Nuevo diagnóstico</Button>
          </div>
        </div>

        {list.error && <Callout tone="bad">{list.error}</Callout>}
        {!list.data && list.loading && <Spinner />}
        {list.data && projects.length === 0 && (
          <div className="card">
            <Empty title="Todavía no hay diagnósticos"
              actions={<>
                <Button variant="primary" onClick={() => setCreating(true)} data-testid="project-new-empty">Nuevo diagnóstico</Button>
                <Button onClick={demo} busy={busy === 'demo'}>Ver un ejemplo</Button>
              </>}>
              Creá uno para tu primer cliente, o abrí el ejemplo para ver cómo queda un diagnóstico completo con datos ficticios.
            </Empty>
          </div>
        )}
        {projects.length > 0 && (
          <div className="a-auto">
            {projects.map((p) => (
              <div key={p.id} className="card a-project-card" data-testid="project-card">
                <button type="button" className="a-pc-name" onClick={() => onOpen(p)}>{p.name}</button>
                <div className="muted">{p.client || 'Sin cliente'}</div>
                <div className="small muted">Actualizado el {fmt.date(p.updatedAt)} · {p.currency}</div>
                <div className="a-pc-actions">
                  <Button size="sm" variant="primary" onClick={() => onOpen(p)} data-testid="project-open">Abrir</Button>
                  <Button size="sm" onClick={() => exportFile(p)} busy={busy === `export-${p.id}`} data-testid="project-export">Exportar copia</Button>
                  <Button size="sm" variant="ghost" onClick={() => remove(p)} busy={busy === `remove-${p.id}`} data-testid="project-delete">Eliminar</Button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="a-footer">
          <Button variant="ghost" onClick={onSettings} data-testid="open-settings">Ajustes</Button>
          <Button variant="ghost" onClick={onSwitchMode} data-testid="switch-mode">Cambiar de modo</Button>
        </div>
      </div>
      {creating && <NewProjectModal onClose={() => setCreating(false)} onCreated={(p) => { setCreating(false); onOpen(p) }} />}
    </div>
  )
}

function NewProjectModal({ onClose, onCreated }: { onClose: () => void; onCreated: (p: ProjectMeta) => void }) {
  const ui = useUi()
  const [name, setName] = useState('')
  const [client, setClient] = useState('')
  const [currency, setCurrency] = useState('ARS')
  const [cost, setCost] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (): Promise<void> => {
    try {
      if (!name.trim()) throw new Error('Poné un nombre al diagnóstico.')
      const hourly = readNum(cost, 'Costo por hora', { required: true, min: 0 }) ?? 0
      setBusy(true)
      const p = await window.radar.projects.create({ name: name.trim(), client: client.trim(), currency, hourlyCostDefault: hourly })
      onCreated(p)
    } catch (e) { ui.fail(e) } finally { setBusy(false) }
  }

  return (
    <Modal title="Nuevo diagnóstico" onClose={onClose}
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={submit} busy={busy} data-testid="new-project-submit">Crear diagnóstico</Button></>}>
      <form className="col" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <Field label="Nombre del diagnóstico" hint="Por ejemplo: Diagnóstico administración 2026">
          <input className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} data-testid="new-project-name" />
        </Field>
        <Field label="Cliente">
          <input className="input" value={client} onChange={(e) => setClient(e.target.value)} data-testid="new-project-client" />
        </Field>
        <div className="grid c2">
          <Field label="Moneda">
            <select className="select" value={currency} onChange={(e) => setCurrency(e.target.value)} data-testid="new-project-currency">
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label="Costo por hora por defecto" hint={<NumHint raw={cost} unit={currency}>Costo laboral total de una hora de trabajo. Se puede ajustar por proceso.</NumHint>}>
            <input className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="Ej.: 8500" data-testid="new-project-cost" />
          </Field>
        </div>
        <button type="submit" hidden />
      </form>
    </Modal>
  )
}
