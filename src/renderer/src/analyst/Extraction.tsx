import { useRef, useState } from 'react'
import type { ExtractionProposal } from '@shared/types'
import { Badge, Button, Callout, Field, Modal, fmt, useAsync, useUi } from '../ui'
import { useProject } from './common'
import {
  NEW_PROCESS as NEW, draftsFromProposal, draftsToProcesses, extractionSavedMessage, stepCounts, stepsAdded, type ProcDraft, type StepCounts, type StepDraft
} from './logic'

export function ExtractionReview({ sourceName, proposal, initialDraft, onClose, onSaved, onDiscard }: {
  sourceName: string
  proposal: ExtractionProposal
  /** Borrador de una revisión anterior de esta misma propuesta (si se cerró con "Revisar después"). */
  initialDraft?: ProcDraft[]
  /** Cierra sin guardar; recibe el borrador para poder retomarlo. */
  onClose: (draft: ProcDraft[]) => void
  onSaved: () => void
  onDiscard: () => void
}) {
  const ui = useUi()
  const { project } = useProject()
  const existing = useAsync(() => window.radar.processes.list(project.id), [project.id])
  const [drafts, setDrafts] = useState<ProcDraft[]>(() => initialDraft ?? draftsFromProposal(proposal.processes))
  const [busy, setBusy] = useState(false)
  // Mientras hay una confirmación abierta encima, Escape la cierra a ella y no a esta ventana.
  const confirming = useRef(false)

  const upd = (i: number, patch: Partial<ProcDraft>): void => setDrafts((d) => d.map((x, j) => (j === i ? { ...x, ...patch } : x)))
  const updStep = (i: number, si: number, patch: Partial<StepDraft>): void =>
    setDrafts((d) => d.map((x, j) => (j === i ? { ...x, steps: x.steps.map((s, sj) => (sj === si ? { ...s, ...patch } : s)) } : x)))
  const rmStep = (i: number, si: number): void => setDrafts((d) => d.map((x, j) => (j === i ? { ...x, steps: x.steps.filter((_, sj) => sj !== si) } : x)))

  const chosen = drafts.filter((d) => d.include)

  const procs = existing.data ?? []
  const nameOf = (id: string): string | undefined => procs.find((p) => p.process.id === id)?.process.name

  const close = (): void => { if (!confirming.current && !busy) onClose(drafts) }

  const save = async (): Promise<void> => {
    try {
      const processes = draftsToProcesses(drafts, Object.fromEntries(procs.map((p) => [p.process.id, p.process.name])))
      setBusy(true)
      // El motor solo devuelve cuántos procesos tocó: los pasos agregados de verdad se cuentan comparando antes y después.
      const before: StepCounts | null = await window.radar.processes.list(project.id).then(stepCounts, () => null)
      const r = await window.radar.ai.applyExtraction(project.id, { sourceId: proposal.sourceId, processes })
      const after: StepCounts | null = before ? await window.radar.processes.list(project.id).then(stepCounts, () => null) : null
      ui.toast(extractionSavedMessage(r, before && after ? stepsAdded(before, after) : null))
      onSaved()
    } catch (e) { ui.fail(e) } finally { setBusy(false) }
  }

  const discard = async (): Promise<void> => {
    confirming.current = true
    let ok = false
    try {
      ok = await ui.confirm({ title: 'Descartar propuesta', message: 'Se descarta lo que propuso la IA para esta fuente, con las correcciones que le hayas hecho. Podés volver a pedirlo más adelante.', confirmLabel: 'Descartar', danger: true })
    } finally {
      // Se libera en la próxima vuelta: el mismo Escape que cancela la confirmación no tiene que cerrar la revisión.
      setTimeout(() => { confirming.current = false }, 0)
    }
    if (ok) onDiscard()
  }

  return (
    <Modal title={`Procesos encontrados en «${sourceName}»`} wide onClose={close}
      footer={<>
        <Button variant="ghost" onClick={discard}>Descartar propuesta</Button>
        <span className="grow" />
        <Button onClick={close} disabled={busy} data-testid="extraction-later">Revisar después</Button>
        <Button variant="primary" onClick={save} busy={busy} disabled={chosen.length === 0} data-testid="extraction-save">Guardar selección ({chosen.length})</Button>
      </>}>
      <div className="col">
        <Callout>La IA puede equivocarse. Revisá cada proceso: destildá los que no sirvan, corregí nombres y pasos, y elegí si corresponde a un proceso que ya tenés. Si lo sumás a un proceso que ya tenés, los pasos con un nombre que ese proceso ya tiene no se duplican: se saltean. Nada se guarda hasta que confirmes; si cerrás con «Revisar después», tus correcciones quedan para cuando vuelvas.</Callout>
        {drafts.length === 0 && <p className="muted">La IA no encontró procesos claros en este texto. Podés crear los procesos a mano desde la sección Procesos.</p>}
        {drafts.map((d, i) => (
          <div key={d.key} className={`a-proposal ${d.include ? '' : 'off'}`} data-testid="extraction-process">
            <label className="check">
              <input type="checkbox" checked={d.include} onChange={(e) => upd(i, { include: e.target.checked })} data-testid="extraction-include" />
              <span style={{ fontWeight: 600 }}>Incluir este proceso</span>
            </label>
            <div className="a-form2">
              {d.match === NEW ? (
                <Field label="Nombre">
                  <input className="input" value={d.name} disabled={!d.include} onChange={(e) => upd(i, { name: e.target.value })} data-testid="extraction-name" />
                </Field>
              ) : (
                <Field label="Nombre" hint="Se mantiene el nombre del proceso que ya tenés.">
                  <input className="input" value={nameOf(d.match) ?? d.name} disabled readOnly data-testid="extraction-name" />
                </Field>
              )}
              <Field label="¿Corresponde a un proceso que ya tenés?"
                hint={d.match === NEW ? undefined : `Los pasos de abajo se suman al final de los que ya tiene${nameOf(d.match) ? ` «${nameOf(d.match)}»` : ''}, salvo los que tienen un nombre que el proceso ya tiene: esos no se duplican. No se borra nada de lo cargado y solo se completan los datos de volumen que estén vacíos.`}>
                <select className="select" value={d.match} disabled={!d.include} onChange={(e) => upd(i, { match: e.target.value })} data-testid="extraction-match">
                  <option value={NEW}>Crear proceso nuevo</option>
                  {procs.map((p) => <option key={p.process.id} value={p.process.id}>Agregar pasos nuevos a: {p.process.name}</option>)}
                  {d.match !== NEW && !procs.some((p) => p.process.id === d.match) && <option value={d.match}>Agregar pasos nuevos a un proceso existente</option>}
                </select>
              </Field>
            </div>
            {d.base.description && <p className="small muted" style={{ margin: 0 }}>{d.base.description}</p>}
            <div className="row wrap small" style={{ gap: 6 }}>
              {d.base.owner && <Badge>Responsable: {d.base.owner}</Badge>}
              {d.base.casesPerMonth != null && <Badge tone="info">{fmt.dec(d.base.casesPerMonth)} casos/mes</Badge>}
              {d.base.minutesPerCase != null && <Badge tone="info">{fmt.minutes(d.base.minutesPerCase)} por caso</Badge>}
              {d.base.peopleCount != null && <Badge tone="info">{fmt.int(d.base.peopleCount)} {d.base.peopleCount === 1 ? 'persona' : 'personas'}</Badge>}
              {d.base.ruleBased != null && <Badge>Reglas claras: {d.base.ruleBased}/5</Badge>}
              {d.base.judgmentRequired != null && <Badge>Criterio humano: {d.base.judgmentRequired}/5</Badge>}
              {d.base.stability != null && <Badge>Estabilidad: {d.base.stability}/5</Badge>}
            </div>
            {d.base.painPoints && <p className="small" style={{ margin: 0 }}><b>Problemas mencionados:</b> {d.base.painPoints}</p>}
            {d.include && (
              d.steps.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Sin pasos propuestos.</p> : (
                <div className="table-wrap">
                  <table className="table a-steps">
                    <thead><tr><th>Paso</th><th>Quién</th><th>Sistema</th><th>Min</th><th><span className="a-sr">Quitar</span></th></tr></thead>
                    <tbody>
                      {d.steps.map((s, si) => (
                        <tr key={s.key}>
                          <td>
                            <input className="input" aria-label={`Paso ${si + 1}`} value={s.activity} onChange={(e) => updStep(i, si, { activity: e.target.value })} />
                            {s.quote && <div className="quote small">«{s.quote}»</div>}
                            {s.rule && <div className="small muted">Regla: {s.rule}</div>}
                          </td>
                          <td><input className="input" aria-label={`Quién hace el paso ${si + 1}`} value={s.role} onChange={(e) => updStep(i, si, { role: e.target.value })} /></td>
                          <td><input className="input" aria-label={`Sistema del paso ${si + 1}`} value={s.application} onChange={(e) => updStep(i, si, { application: e.target.value })} /></td>
                          <td><input className="input a-min" inputMode="decimal" aria-label={`Minutos del paso ${si + 1}`} value={s.minutes} onChange={(e) => updStep(i, si, { minutes: e.target.value })} /></td>
                          <td><Button size="sm" variant="ghost" onClick={() => rmStep(i, si)} aria-label={`Quitar paso ${si + 1}`}>✕</Button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>
        ))}
      </div>
    </Modal>
  )
}
