// Lista de evidencia de una grabación (modo colaborador y modo analista).
import { useEffect, useState, type ReactNode } from 'react'
import type { EvidenceEvent, EvidenceOrigin, EvidenceSource, RequestEvent } from '@shared/evidence'
import { ORIGIN_LABELS, describeEvidence } from '@shared/evidence'
import { Badge, fmt } from '.'

const hhmmss = (iso: string): string => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })

const ORIGIN_SHORT: Record<EvidenceOrigin, string> = {
  carpeta: 'Archivo',
  programa: 'Programa',
  imagen: 'Imagen',
  navegador: 'Solicitud',
  teclado: 'Acción',
  google_drive: 'Drive'
}

const STATE_LABEL: Record<EvidenceSource['state'], string> = {
  activo: 'Activo',
  apagado: 'Apagado',
  no_disponible: 'No disponible',
  sin_permiso: 'Sin permiso',
  desconectado: 'Sin conectar'
}
const STATE_TONE: Record<EvidenceSource['state'], 'ok' | 'warn' | 'neutral'> = {
  activo: 'ok',
  apagado: 'neutral',
  no_disponible: 'warn',
  sin_permiso: 'warn',
  desconectado: 'warn'
}

export const PROXIMITY_NOTE =
  'Las solicitudes de fondo se muestran agrupadas. Que una solicitud o un archivo aparezcan cerca de un paso no prueba que ese paso los causó.'

/** Orígenes elegidos con su estado (un hueco o un origen sin conectar quedan a la vista). */
export function EvidenceSources({ sources, counts }: { sources: EvidenceSource[]; counts?: Partial<Record<EvidenceOrigin, number>> }) {
  return (
    <div className="col" style={{ gap: 4 }}>
      {sources.map((s) => (
        <div className="row" key={s.origin} data-testid={`evidence-source-${s.origin}`}>
          <span className="grow" title={s.detail}>{ORIGIN_LABELS[s.origin]}</span>
          {counts && <span className="small muted tnum">{fmt.int(counts[s.origin] ?? 0)}</span>}
          <Badge tone={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</Badge>
        </div>
      ))}
    </div>
  )
}

/** Imagen que se carga recién al desplegarla. */
function LazyImage({ load }: { load: () => Promise<string> }) {
  const [src, setSrc] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    load().then(
      (s) => alive && (s ? setSrc(s) : setErr('La imagen no está guardada.')),
      () => alive && setErr('La imagen ya no está en este equipo.')
    )
    return () => { alive = false }
  }, [])  // eslint-disable-line
  if (err) return <p className="small muted">{err}</p>
  if (!src) return <p className="small muted">Cargando imagen…</p>
  return <img src={src} alt="Imagen de la ventana elegida" style={{ maxWidth: '100%', border: '1px solid var(--line)', borderRadius: 6, marginTop: 6 }} />
}

export interface EvidenceRow {
  event: EvidenceEvent
  step?: string | null
  app?: string | null
  hasImage?: boolean
  caseLabel?: string | null
}

/**
 * Lista ordenada por hora. Las solicitudes de fondo seguidas se juntan en un solo grupo desplegable.
 * `loadImage` devuelve la imagen como data URL; `actions` agrega controles por evento.
 */
export function EvidenceList({ rows, loadImage, actions, extra }: {
  rows: EvidenceRow[]
  loadImage?: (e: EvidenceEvent & { kind: 'imagen' }) => Promise<string>
  actions?: (e: EvidenceEvent) => ReactNode
  extra?: (r: EvidenceRow) => ReactNode
}) {
  const items: Array<{ kind: 'one'; row: EvidenceRow } | { kind: 'bg'; rows: EvidenceRow[] }> = []
  for (const r of [...rows].sort((a, b) => a.event.observedAt.localeCompare(b.event.observedAt))) {
    const isBg = r.event.kind === 'solicitud' && (r.event as RequestEvent).background
    const last = items[items.length - 1]
    if (isBg && last?.kind === 'bg' && (last.rows[0].step ?? null) === (r.step ?? null)) last.rows.push(r)
    else if (isBg) items.push({ kind: 'bg', rows: [r] })
    else items.push({ kind: 'one', row: r })
  }
  return (
    <div className="cell-batches" data-testid="evidence-list">
      {items.map((it) => {
        if (it.kind === 'bg') {
          const n = it.rows.reduce((a, r) => a + ((r.event as RequestEvent).count ?? 1), 0)
          const first = it.rows[0]
          return (
            <details key={`bg-${first.event.id}`} className="cell-batch">
              <summary>
                <span className="tnum small">{hhmmss(first.event.observedAt)}</span>
                <b>Solicitudes de fondo</b>
                <Badge tone="neutral">{fmt.int(n)} solicitud(es)</Badge>
                {extra?.(first)}
              </summary>
              <ul className="ranges">{it.rows.map((r) => <li key={r.event.id} className="small">{hhmmss(r.event.observedAt)} · {describeEvidence(r.event)}{actions ? <> {actions(r.event)}</> : null}</li>)}</ul>
            </details>
          )
        }
        const { row } = it
        const e = row.event
        const isImg = e.kind === 'imagen'
        return (
          <details key={e.id} className={`cell-batch ${e.excluded ? 'excluded' : ''}`} data-testid={`evidence-${e.id}`}>
            <summary>
              <span className="tnum small">{hhmmss(e.observedAt)}</span>
              <Badge tone={e.kind === 'hueco' ? 'warn' : 'info'}>{e.kind === 'hueco' ? 'Hueco' : ORIGIN_SHORT[e.origin]}</Badge>
              <span>{describeEvidence(e)}</span>
              {row.app && <span className="small muted">· {row.app}</span>}
              {extra?.(row)}
              {e.excluded && <Badge tone="bad">No se exporta</Badge>}
              <span className="grow" />
              {actions?.(e)}
            </summary>
            {isImg && loadImage && (row.hasImage ?? true) ? <LazyImage load={() => loadImage(e as EvidenceEvent & { kind: 'imagen' })} /> : null}
            {isImg && row.hasImage === false && <p className="small muted">La imagen no vino en el archivo (el colaborador la borró o la excluyó).</p>}
            {!isImg && <p className="small muted" style={{ margin: '6px 0 0' }}>{row.step ? `Paso: ${row.step}.` : 'Sin paso marcado.'}{e.kind === 'hueco' && e.endedAt ? ` Hasta las ${hhmmss(e.endedAt)}.` : ''}</p>}
          </details>
        )
      })}
    </div>
  )
}
