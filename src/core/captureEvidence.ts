// Evidencia opcional de las grabaciones: importación desde un .radarcap y lectura para la vista de un proceso.
import type { CaptureFile, ProcessCaptureEvent, Recording } from '@shared/types'
import type { EvidenceEvent } from '@shared/evidence'
import { GOOGLE_DRIVE_ENABLED, MAX_IMAGES_PER_RECORDING, decodeImageData, isEvidenceId, sanitizeEvidence, sanitizeEvidenceEvent } from '@shared/evidence'
import { type Db, newId } from './db'
import { all, one } from './store'
import { ms } from './util'

export interface EvidenceImportCounts {
  inserted: number
  duplicates: number
  invalid: number
  overLimit: number
  drive: number
  images: number
  badImages: number
}

export const emptyEvidenceCounts = (): EvidenceImportCounts => ({ inserted: 0, duplicates: 0, invalid: 0, overLimit: 0, drive: 0, images: 0, badImages: 0 })

interface Interval {
  id: string
  start: number
  end: number
}

/** Imágenes del archivo por grabación e id, sin decodificar todavía (se decodifican una por una, con tope). */
export function imageIndex(capture: CaptureFile): Map<string, unknown> {
  const out = new Map<string, unknown>()
  const list = Array.isArray(capture.images) ? capture.images : []
  const maxTotal = MAX_IMAGES_PER_RECORDING * Math.max(1, Array.isArray(capture.recordings) ? capture.recordings.length : 1)
  for (const im of list.slice(0, maxTotal)) {
    if (!im || typeof im !== 'object') continue
    if (!isEvidenceId(im.id) || !isEvidenceId(im.recordingId) || im.mime !== 'image/jpeg') continue
    out.set(`${im.recordingId}|${im.id}`, im.data)
  }
  return out
}

/** Aplicación en primer plano en el instante t según los tramos de la grabación (null si no hay ninguno). */
function appAt(rec: Recording, t: number): string | null {
  for (const s of rec.segments ?? []) {
    const a = ms(s.startedAt)
    const b = ms(s.endedAt)
    if (Number.isFinite(a) && Number.isFinite(b) && t >= a && t <= b) return (s.app ?? '').trim() || null
  }
  return null
}

function pickParent(intervals: Interval[], t: number): string | null {
  if (!intervals.length) return null
  const inside = intervals.filter((iv) => t >= iv.start && t < iv.end)
  if (inside.length) return inside[inside.length - 1].id
  let best = intervals[0]
  let bestD = Infinity
  for (const iv of intervals) {
    const d = t < iv.start ? iv.start - t : t >= iv.end ? t - iv.end : 0
    if (d < bestD) {
      bestD = d
      best = iv
    }
  }
  return best.id
}

/**
 * Guarda la evidencia de una grabación. No crea eventos ni suma minutos: queda unida al paso que contiene su hora.
 * Eventos inválidos se omiten (con aviso); un evento ya importado (misma grabación y evento) no se repite.
 * Cada imagen se valida (tamaño antes de decodificar, formato JPEG) y solo se guarda si su evento llegó.
 */
export function importEvidence(
  db: Db,
  rec: Recording,
  images: Map<string, unknown>,
  ctx: { sourceId: string; processId: string | null; caseObj: string | null; intervals: Interval[] },
  counts: EvidenceImportCounts
): number {
  const clean = sanitizeEvidence(rec.evidence)
  if (!clean) return 0
  counts.invalid += clean.invalid
  counts.overLimit += clean.overLimit
  const known = new Set(all<{ e: string }>(db, 'SELECT event_id AS e FROM capture_evidence WHERE recording_id = ?', rec.id).map((r) => r.e))
  const ins = db.prepare(
    `INSERT INTO capture_evidence(id, recording_id, event_id, source_id, process_id, case_id, step_event_id, origin, kind, observed_at, app, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const insImg = db.prepare('INSERT OR IGNORE INTO capture_image(recording_id, image_id, source_id, mime, data) VALUES (?, ?, ?, ?, ?)')
  let added = 0
  let imagesHere = 0
  for (const e of [...clean.evidence.events].sort((a, b) => a.observedAt.localeCompare(b.observedAt))) {
    if (e.origin === 'google_drive' && !GOOGLE_DRIVE_ENABLED) {
      counts.drive++
      continue
    }
    if (known.has(e.id)) {
      counts.duplicates++
      continue
    }
    known.add(e.id)
    const t = ms(e.observedAt)
    const parent = ctx.intervals.length ? pickParent(ctx.intervals, t) : null
    ins.run(newId('cev'), rec.id, e.id, ctx.sourceId, ctx.processId, ctx.caseObj, parent, e.origin, e.kind, e.observedAt, appAt(rec, t), JSON.stringify(e))
    counts.inserted++
    added++
    if (e.kind === 'imagen' && imagesHere < MAX_IMAGES_PER_RECORDING) {
      const raw = images.get(`${rec.id}|${e.imageId}`)
      if (raw === undefined) continue
      const bytes = decodeImageData(raw)
      if (typeof bytes === 'string') {
        counts.badImages++
        continue
      }
      insImg.run(rec.id, e.imageId, ctx.sourceId, 'image/jpeg', bytes)
      imagesHere++
      counts.images++
    }
  }
  return added
}

/** Avisos de la importación de evidencia (vacío si no hubo nada que avisar). */
export function evidenceWarnings(c: EvidenceImportCounts): string[] {
  const w: string[] = []
  if (c.invalid) w.push(`Se omitieron ${c.invalid} evento(s) de evidencia con datos inválidos.`)
  if (c.overLimit) w.push(`Se omitieron ${c.overLimit} evento(s) de evidencia por superar el máximo por grabación.`)
  if (c.drive) w.push(`Se omitieron ${c.drive} evento(s) de Google Drive: ese origen todavía no está habilitado.`)
  if (c.badImages) w.push(`Se omitieron ${c.badImages} imagen(es) demasiado grandes o con un formato no admitido.`)
  if (c.duplicates) w.push(`${c.duplicates} evento(s) de evidencia ya estaban importados y se omitieron.`)
  return w
}

/** Evidencia de las grabaciones de un proceso, por hora, con el caso, el paso y la aplicación en que se observó. */
export function processCaptureEvents(db: Db, processId: string): ProcessCaptureEvent[] {
  const rows = all<{ recording_id: string; data_json: string; step: string | null; case_label: string | null; app: string | null; has_image: number }>(
    db,
    `SELECT c.recording_id, c.data_json, c.app,
            (SELECT e.ocel_type FROM event e WHERE e.ocel_id = c.step_event_id) AS step,
            (SELECT o.label FROM object o WHERE o.ocel_id = c.case_id) AS case_label,
            (c.kind = 'imagen' AND EXISTS (SELECT 1 FROM capture_image i WHERE i.recording_id = c.recording_id
               AND i.image_id = json_extract(c.data_json, '$.imageId'))) AS has_image
     FROM capture_evidence c WHERE c.process_id = ? ORDER BY c.observed_at, c.rowid`,
    processId
  )
  const out: ProcessCaptureEvent[] = []
  for (const r of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(r.data_json))
    } catch {
      continue
    }
    const e = sanitizeEvidenceEvent(parsed)
    if (typeof e === 'string') continue
    out.push({ recordingId: String(r.recording_id), caseLabel: r.case_label ?? null, stepName: r.step ?? null, app: r.app ?? null, event: e as EvidenceEvent, hasImage: !!r.has_image })
  }
  return out
}

/** Imagen importada como data URL ('' si no está). */
export function captureImageDataUrl(db: Db, recordingId: string, imageId: string): string {
  if (!isEvidenceId(recordingId) || !isEvidenceId(imageId)) return ''
  const row = one<{ data: Uint8Array }>(db, 'SELECT data FROM capture_image WHERE recording_id = ? AND image_id = ?', recordingId, imageId)
  if (!row?.data) return ''
  return `data:image/jpeg;base64,${Buffer.from(row.data).toString('base64')}`
}
