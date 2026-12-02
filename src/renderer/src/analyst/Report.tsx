import { useState } from 'react'
import type { SaveResult } from '@shared/types'
import { Button, Callout, Spinner, useAsync, useUi } from '../ui'
import { useProject } from './common'

type Exp = 'pdf' | 'html' | 'specs' | 'csv' | 'ocel'

export function ReportView() {
  const ui = useUi()
  const { project, version, saved, go } = useProject()
  const data = useAsync(async () => {
    const [html, processes] = await Promise.all([
      window.radar.report.html(project.id),
      window.radar.processes.list(project.id)
    ])
    return { html, processes }
  }, [project.id, version])
  const [busy, setBusy] = useState<Exp | ''>('')

  const run = async (kind: Exp, label: string, fn: (id: string) => Promise<SaveResult>): Promise<void> => {
    setBusy(kind)
    try { saved(await fn(project.id), label) } catch (e) { ui.fail(e) } finally { setBusy('') }
  }
  const r = window.radar.report
  const pending = data.data?.processes.filter((p) => p.candidate?.reviewState === 'pending') ?? []
  const without = data.data?.processes.filter((p) => !p.candidate) ?? []

  return (
    <div className="page">
      <div className="page-header">
        <div className="titles">
          <h1>Informe</h1>
          <p className="muted">El informe para el dueño, con el ranking, los números y la evidencia. Revisalo acá antes de exportarlo.</p>
        </div>
        <div className="actions">
          <Button variant="primary" onClick={() => run('pdf', 'Informe PDF', r.exportPdf)} busy={busy === 'pdf'} data-testid="report-pdf">Exportar PDF</Button>
          <Button onClick={() => run('html', 'Informe HTML', r.exportHtml)} busy={busy === 'html'} data-testid="report-html">Exportar HTML</Button>
        </div>
      </div>

      <div className="a-stack">
        {pending.length > 0 && (
          <Callout tone="warn">
            {pending.length === 1 ? 'Hay una recomendación pendiente de revisión' : `Hay ${pending.length} recomendaciones pendientes de revisión`}
            {' '}({pending.slice(0, 3).map((p) => p.process.name).join(', ')}{pending.length > 3 ? '…' : ''}). Conviene validarlas antes de presentar el informe.
            {' '}<Button size="sm" variant="ghost" onClick={() => go({ section: 'procesos', processId: pending[0].process.id })}>Revisar</Button>
          </Callout>
        )}
        {pending.length === 0 && without.length > 0 && (
          <Callout>{without.length === 1 ? 'Un proceso no tiene recomendación.' : `${without.length} procesos no tienen recomendación.`} Podés sugerirlas desde Prioridades.</Callout>
        )}

        <div className="row wrap">
          <span className="small muted">Para el equipo técnico y otras herramientas:</span>
          <Button size="sm" onClick={() => run('specs', 'Especificaciones', r.exportSpecs)} busy={busy === 'specs'} data-testid="report-specs">Especificaciones para construir (Markdown)</Button>
          <Button size="sm" onClick={() => run('csv', 'Ranking', r.exportCsv)} busy={busy === 'csv'} data-testid="report-csv">Ranking en CSV</Button>
          <Button size="sm" onClick={() => run('ocel', 'Registro completo', r.exportOcel)} busy={busy === 'ocel'} data-testid="report-ocel" title="Formato estándar para herramientas de minería de procesos">Registro completo (OCEL 2.0)</Button>
        </div>

        {data.error && <Callout tone="bad">{data.error}</Callout>}
        {!data.data && !data.error && <Spinner label="Armando el informe…" />}
        {data.data && <iframe className="a-report-frame" title="Vista previa del informe" sandbox="" srcDoc={data.data.html} data-testid="report-frame" />}
      </div>
    </div>
  )
}
