// Lotes de cambios en planillas importados, para la vista de un proceso.
import type { ProcessCellBatch } from '@shared/types'
import { sanitizeCellBatch } from '@shared/cells'
import type { Db } from './db'
import { all } from './store'

/** Lotes de las grabaciones de un proceso, por hora, con el caso y el paso en que se observaron. */
export function processCellBatches(db: Db, processId: string): ProcessCellBatch[] {
  const rows = all<{ recording_id: string; data_json: string; step: string | null; case_label: string | null }>(
    db,
    `SELECT b.recording_id, b.data_json,
            (SELECT e.ocel_type FROM event e WHERE e.ocel_id = b.step_event_id) AS step,
            (SELECT o.label FROM object o WHERE o.ocel_id = b.case_id) AS case_label
     FROM cell_change_batch b WHERE b.process_id = ? ORDER BY b.observed_at, b.rowid`,
    processId
  )
  const out: ProcessCellBatch[] = []
  for (const r of rows) {
    let parsed: unknown
    try {
      parsed = JSON.parse(String(r.data_json))
    } catch {
      continue
    }
    const b = sanitizeCellBatch(parsed)
    if (typeof b === 'string') continue
    const { excluded: _x, ...rest } = b
    out.push({ ...rest, recordingId: String(r.recording_id), caseLabel: r.case_label ?? null, stepName: r.step ?? null })
  }
  return out
}
