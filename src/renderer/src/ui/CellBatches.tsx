// Lista de lotes de cambios en planillas (modo colaborador y modo analista).
import type { ReactNode } from 'react'
import type { CellBatch } from '@shared/types'
import { CHANGE_LABELS, groupRanges, operationLabel } from '@shared/cells'
import { Badge, fmt } from '.'

const hhmmss = (iso: string): string => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

const GAP_REASON: Record<NonNullable<CellBatch['reason']>, string> = {
  ilegible: 'el libro no se pudo leer (por ejemplo, mientras se guardaba o si tiene contraseña)',
  no_encontrado: 'el libro no estaba en su carpeta (movido, renombrado o borrado)',
  demasiado_grande: 'el libro es demasiado grande para compararlo'
}

export const CELL_BATCH_NOTE =
  'Cada grupo compara dos versiones guardadas del libro: muestra la diferencia neta, no cada edición. Si varias personas editaron entre dos guardados, sus cambios aparecen juntos.'

function BatchBody({ b }: { b: CellBatch }) {
  if (b.kind === 'hueco') {
    return <p className="small muted" style={{ margin: '6px 0 0' }}>No se observó el libro {b.endedAt ? `hasta las ${hhmmss(b.endedAt)}` : 'hasta el final de la grabación'}: {GAP_REASON[b.reason ?? 'ilegible']}. Lo que cambió en ese tramo aparece sumado en el grupo siguiente.</p>
  }
  if (!b.total && !b.operations.length) return <p className="small muted" style={{ margin: '6px 0 0' }}>Se guardó sin cambios netos en el contenido (puede haber cambios de formato, o ediciones que se deshicieron antes de guardar).</p>
  return (
    <>
      {b.operations.length > 0 && <ul className="ranges">{b.operations.map((op, i) => <li key={i} className="small">{operationLabel(op)}</li>)}</ul>}
      {b.ambiguous && <p className="small muted" style={{ margin: '6px 0 0' }}>No se pudo distinguir si hubo filas o columnas movidas: se muestra la diferencia entre versiones.</p>}
      {b.sheets.map((s) => (
        <div key={`${s.sheetId ?? ''}|${s.sheet}`} style={{ marginTop: 8 }}>
          <div className="small"><b>Hoja «{s.sheet}»</b> · {fmt.int(s.changes.length)} celda(s)</div>
          <ul className="ranges">
            {groupRanges(s.changes).map((g) => (
              <li key={`${g.change}|${g.range}`}>
                {g.addresses.length === 1 ? (
                  <span className="small"><span className="addr">{g.range}</span> · {CHANGE_LABELS[g.change]}</span>
                ) : (
                  <details>
                    <summary className="small"><span className="addr">{g.range}</span> · {CHANGE_LABELS[g.change]} · {fmt.int(g.addresses.length)} celdas</summary>
                    <div className="addr-list">{g.addresses.map((a) => <span key={a} className="addr">{a}</span>)}</div>
                  </details>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {b.truncated && <p className="small muted" style={{ margin: '6px 0 0' }}>Se muestran {fmt.int(b.sheets.reduce((a, s) => a + s.changes.length, 0))} de {fmt.int(b.total)} celdas cambiadas.</p>}
    </>
  )
}

export function CellBatchList({ batches, extra, actions }: {
  batches: CellBatch[]
  /** Texto adicional en el encabezado de cada lote (paso, caso). */
  extra?: (b: CellBatch) => ReactNode
  /** Controles por lote (por ejemplo, excluir antes de exportar). */
  actions?: (b: CellBatch) => ReactNode
}) {
  return (
    <div className="cell-batches" data-testid="cell-batches">
      {batches.map((b) => (
        <details key={b.id} className={`cell-batch ${b.excluded ? 'excluded' : ''}`} data-testid={`cell-batch-${b.id}`}>
          <summary>
            <span className="tnum small">{hhmmss(b.observedAt)}</span>
            <b>{b.workbook}</b>
            {b.kind === 'hueco' ? <Badge tone="warn">Hueco de observación</Badge> : <Badge tone={b.total ? 'accent' : 'neutral'}>{b.total ? `${fmt.int(b.total)} celda(s)` : 'Sin cambios netos'}</Badge>}
            {b.operations.length > 0 && <Badge tone="info">{b.operations.length === 1 ? '1 operación' : `${b.operations.length} operaciones`}</Badge>}
            {b.origin === 'google_sheets' && <Badge>{b.attribution === 'edicion_observada' ? 'Google · edición observada' : 'Google · diferencia entre lecturas'}</Badge>}
            {extra?.(b)}
            {b.excluded && <Badge tone="bad">No se exporta</Badge>}
            <span className="grow" />
            {actions?.(b)}
          </summary>
          <BatchBody b={b} />
        </details>
      ))}
    </div>
  )
}
