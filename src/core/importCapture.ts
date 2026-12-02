// Capturas de pantalla (.radarcap) y exportaciones de ActivityWatch → eventos.
import type { CaptureFile, CaptureImportResult, CellBatch, ImportResult, Recording } from '@shared/types'
import { GOOGLE_SHEETS_ENABLED, MAX_BATCHES_PER_RECORDING, describeSheetChanges, sanitizeCellBatch } from '@shared/cells'
import { type Db, newId, nextCaptureSourceName } from './db'
import { emptyEvidenceCounts, evidenceWarnings, imageIndex, importEvidence } from './captureEvidence'
import { createProcess, findProcessByName, processExists } from './processes'
import { FULL_RUN_ACTIVITY } from './metrics'
import { aliasKey, all, createEvidence, createSource, insertEvent, one, resolveObject, setSourceSummary } from './store'
import { fmt, idSequence, isNum, mergeIntervals, ms, toIso } from './util'

/** Valida (lo justo) que un objeto sea un CaptureFile. */
export function parseCaptureFile(raw: unknown, fileName: string): CaptureFile {
  const c = raw as Partial<CaptureFile>
  if (!c || typeof c !== 'object' || c.format !== 'radarcap' || !Array.isArray(c.recordings)) {
    throw new Error(`El archivo ${fileName} no es una captura de Radar de Procesos (.radarcap).`)
  }
  return c as CaptureFile
}

function recordingImported(db: Db, recId: string): boolean {
  return !!one(db, "SELECT 1 AS x FROM event_attribute WHERE name = 'recording_id' AND value = ? LIMIT 1", recId)
}

const dayLabel = (iso: string): string => {
  const d = new Date(iso)
  return Number.isFinite(d.getTime()) ? `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}` : iso
}

interface Interval {
  id: string
  start: number
  end: number
}

/** Evento de negocio que contiene el instante t; si cae fuera de todos, el más cercano. */
export function pickParent(intervals: Interval[], t: number): string | null {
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

interface CellImportCounts {
  inserted: number
  duplicates: number
  invalid: number
  google: number
  overLimit: number
}

/**
 * Guarda los lotes de cambios en planillas de una grabación. Son evidencia del paso que contiene su hora: no crean
 * eventos ni suman minutos. Lotes inválidos se omiten (con aviso); un lote ya importado (misma grabación y lote) no se repite.
 */
function importCellBatches(
  db: Db,
  rec: Recording,
  ctx: { sourceId: string; processId: string | null; caseObj: string | null; intervals: Interval[]; label: string },
  counts: CellImportCounts
): void {
  const raw = Array.isArray(rec.cellBatches) ? rec.cellBatches : []
  if (!raw.length) return
  if (raw.length > MAX_BATCHES_PER_RECORDING) counts.overLimit += raw.length - MAX_BATCHES_PER_RECORDING
  const valid: CellBatch[] = []
  for (const r of raw.slice(0, MAX_BATCHES_PER_RECORDING)) {
    const b = sanitizeCellBatch(r)
    if (typeof b === 'string') {
      counts.invalid++
      continue
    }
    if (b.origin === 'google_sheets' && !GOOGLE_SHEETS_ENABLED) {
      counts.google++
      continue
    }
    valid.push(b)
  }
  // Deduplicación por grabación y lote (también dentro del mismo archivo).
  const known = new Set(all<{ b: string }>(db, 'SELECT batch_id AS b FROM cell_change_batch WHERE recording_id = ?', rec.id).map((r) => r.b))
  const fresh: CellBatch[] = []
  for (const b of valid) {
    if (known.has(b.id)) counts.duplicates++
    else {
      known.add(b.id)
      fresh.push(b)
    }
  }
  valid.length = 0
  valid.push(...fresh)
  if (!valid.length) return
  valid.sort((a, b) => a.observedAt.localeCompare(b.observedAt))

  const versions = valid.filter((b) => b.kind === 'version')
  const cells = versions.reduce((a, b) => a + b.total, 0)
  const books = [...new Set(valid.map((b) => b.workbook))]
  const detail = versions
    .flatMap((b) => b.sheets.filter((s) => s.changes.length).map((s) => `${b.workbook} — ${describeSheetChanges(s, 4)}`))
    .slice(0, 4)
  const gaps = valid.length - versions.length
  const quote =
    `Cambios en planillas ${ctx.label}: ${versions.length} versión(es) guardada(s) de ${books.join(', ')} con ${fmt(cells, 0)} celda(s) cambiada(s)` +
    `${gaps ? `, ${gaps} hueco(s) de observación` : ''}. Diferencia entre versiones guardadas, no ediciones individuales.` +
    (detail.length ? ` ${detail.join(' / ')}.` : '')
  const evidenceId = createEvidence(db, ctx.sourceId, 'screen', `planillas grabación ${rec.id}`, quote.slice(0, 600), 0.8)

  const ins = db.prepare(
    `INSERT INTO cell_change_batch(id, recording_id, batch_id, source_id, process_id, case_id, step_event_id, evidence_id, kind, origin, observed_at, workbook, n_changes, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  for (const b of valid) {
    const parent = ctx.intervals.length ? pickParent(ctx.intervals, ms(b.observedAt)) : null
    ins.run(
      newId('ccb'),
      rec.id,
      b.id,
      ctx.sourceId,
      ctx.processId,
      ctx.caseObj,
      parent,
      evidenceId,
      b.kind,
      b.origin,
      b.observedAt,
      b.workbook,
      b.total,
      JSON.stringify(b)
    )
    counts.inserted++
  }
}

/** Fuente, proceso, caso y pasos de una grabación ya importada (para sumarle lotes nuevos). */
function importedRecordingContext(db: Db, recId: string): { sourceId: string; processId: string | null; caseObj: string | null; intervals: Interval[] } | null {
  const rows = all<{ id: string; t: string; d: number | null; process_id: string | null; source_id: string; level: string; case_id: string | null }>(
    db,
    `SELECT e.ocel_id AS id, e.ocel_time AS t, e.duration_s AS d, e.process_id, e.source_id, e.level,
            (SELECT eo.object_id FROM event_object eo WHERE eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'case' LIMIT 1) AS case_id
     FROM event e JOIN event_attribute a ON a.event_id = e.ocel_id AND a.name = 'recording_id' AND a.value = ?
     ORDER BY e.ocel_time, e.ocel_id`,
    recId
  )
  if (!rows.length) return null
  const business = rows.filter((r) => r.level === 'business')
  const intervals: Interval[] = business.map((r) => ({ id: r.id, start: ms(r.t), end: ms(r.t) + Math.max(0, Number(r.d) || 0) * 1000 }))
  if (intervals.length) intervals[intervals.length - 1].end += 1
  return { sourceId: rows[0].source_id, processId: business[0]?.process_id ?? null, caseObj: business[0]?.case_id ?? null, intervals }
}

export interface CaptureImportOptions {
  /** Proyecto abierto. Si viene, se omiten las grabaciones hechas con el kit de otro diagnóstico. */
  projectId?: string
  /** Nombre de otro diagnóstico de esta instalación, si se conoce (para el aviso). */
  projectNameOf?: (projectId: string) => string | null
}

/**
 * Importa un CaptureFile ya leído. No abre transacción (la abre el llamador).
 * Es la misma función que usa el importador de archivos y la demo.
 * La fuente se llama "Capturas de pantalla N": el nombre del archivo suele llevar el alias del colaborador y
 * queda solo al comienzo del resumen.
 */
export function importCaptureData(db: Db, capture: CaptureFile, fileName: string, opts: CaptureImportOptions = {}): CaptureImportResult {
  const warnings: string[] = []
  const createdProcesses: string[] = []
  const processIds = new Set<string>()
  const cases = new Set<string>()
  let events = 0
  let recordings = 0
  let sourceId = ''
  const cache = new Map<string, string>()
  const nextId = idSequence('ev')
  const alias = (capture.collaborator ?? '').trim() || 'Colaborador sin nombre'
  /** Procesos a los que se unieron grabaciones sin kit (por nombre), para un solo aviso por proceso. */
  const joinedByName = new Map<string, string>()
  const cellCounts: CellImportCounts = { inserted: 0, duplicates: 0, invalid: 0, google: 0, overLimit: 0 }
  const evCounts = emptyEvidenceCounts()
  const images = imageIndex(capture)

  const ensureSource = (): string => {
    if (!sourceId) sourceId = createSource(db, 'screen_capture', nextCaptureSourceName(db))
    return sourceId
  }

  for (const rec of capture.recordings as Recording[]) {
    if (!rec || !rec.id) {
      warnings.push('Se omitió una grabación sin identificador.')
      continue
    }
    const recStart = toIso(rec.startedAt)
    const recEnd = toIso(rec.endedAt) ?? recStart
    if (!recStart || !recEnd) {
      warnings.push(`Se omitió una grabación con fechas inválidas (${rec.id}).`)
      continue
    }
    if (recordingImported(db, rec.id)) {
      // Puede volver con lotes que antes estaban excluidos: esos se suman a la grabación ya importada, sin repetir los demás.
      const before = cellCounts.inserted
      const hasMore = (Array.isArray(rec.cellBatches) && rec.cellBatches.length) || (rec.evidence && Array.isArray(rec.evidence.events) && rec.evidence.events.length)
      const ctx = hasMore ? importedRecordingContext(db, rec.id) : null
      if (ctx) importCellBatches(db, rec, { ...ctx, label: `del ${dayLabel(recStart)}` }, cellCounts)
      const added = cellCounts.inserted - before
      // También puede volver con eventos de evidencia que antes estaban excluidos.
      const addedEv = ctx ? importEvidence(db, rec, images, ctx, evCounts) : 0
      const extras = [added ? `${added} grupo(s) de cambios en planillas` : '', addedEv ? `${addedEv} evento(s) de evidencia` : ''].filter(Boolean)
      warnings.push(
        `La grabación del ${dayLabel(recStart)}${rec.processName ? ` («${rec.processName}»)` : ''} ya estaba importada; se omitió` +
          (extras.length ? `, salvo ${extras.join(' y ')} que no estaban.` : '.')
      )
      if ((added || addedEv) && ctx?.processId) processIds.add(ctx.processId)
      continue
    }
    const recLabel = `del ${dayLabel(recStart)}${rec.processName ? ` («${rec.processName}»)` : ''}`
    const kitProject = typeof rec.projectId === 'string' && rec.projectId.trim() ? rec.projectId.trim() : null
    if (opts.projectId && kitProject && kitProject !== opts.projectId) {
      const other = opts.projectNameOf?.(kitProject) ?? null
      warnings.push(`La grabación ${recLabel} se hizo con el kit de otro diagnóstico${other ? ` («${other}»)` : ''} y no se importó.`)
      continue
    }
    const src = ensureSource()
    recordings++
    const person = resolveObject(db, 'person', alias, null, cache)
    const segments = (rec.segments ?? []).filter((s) => toIso(s.startedAt))
    const activeTotal = segments.reduce((a, s) => a + (isNum(s.activeSeconds) ? s.activeSeconds : 0), 0)

    if (rec.kind === 'guided') {
      let processId: string
      if (rec.processId && processExists(db, rec.processId)) processId = rec.processId
      else {
        const name = (rec.processName ?? '').trim() || 'Proceso grabado sin nombre'
        const found = findProcessByName(db, name)
        if (found) processId = found.id
        else {
          processId = createProcess(db, { name, description: 'Creado al importar grabaciones de pantalla' }).id
          createdProcesses.push(name)
        }
        // Sin kit no hay forma de saber de qué diagnóstico es: se avisa que se unió por nombre (los procesos nuevos ya se listan aparte).
        if (!kitProject && found) joinedByName.set(processId, found.name)
      }
      processIds.add(processId)
      const caseLabel = (rec.caseId ?? '').trim() || `grabación ${rec.id}`
      const caseObj = resolveObject(db, 'case', caseLabel, processId, cache)
      cases.add(caseObj)

      const notes = (rec.notes ?? []).map((n) => n.text).filter(Boolean)
      // Sin el alias de la persona: la cita puede salir del equipo (informe); quién grabó queda como objeto 'performer'.
      const quote = `Grabación de «${rec.processName ?? 'proceso'}», caso ${caseLabel}: ${(rec.steps ?? []).length} pasos, ${fmt(activeTotal / 60)} min activos.${notes.length ? ' Notas: ' + notes.join(' / ') : ''}`
      const evidenceId = createEvidence(db, src, 'screen', `grabación ${rec.id}`, quote.slice(0, 600), 0.9)

      const intervals: Interval[] = []
      const steps = (rec.steps ?? []).filter((s) => s && s.name && toIso(s.startedAt))
      if (steps.length) {
        for (const st of steps) {
          const start = toIso(st.startedAt)!
          const end = toIso(st.endedAt) ?? start
          const id = nextId()
          insertEvent(db, {
            id,
            type: st.name.trim(),
            time: start,
            durationS: Math.max(0, (ms(end) - ms(start)) / 1000),
            level: 'business',
            processId,
            sourceId: src,
            origin: 'screen',
            evidenceId,
            objects: [
              { id: caseObj, qualifier: 'case' },
              { id: person, qualifier: 'performer' }
            ],
            attrs: { recording_id: rec.id }
          })
          intervals.push({ id, start: ms(start), end: Math.max(ms(end), ms(start)) })
          events++
        }
      } else {
        const id = nextId()
        insertEvent(db, {
          id,
          type: FULL_RUN_ACTIVITY,
          time: recStart,
          durationS: Math.max(0, (ms(recEnd) - ms(recStart)) / 1000),
          level: 'business',
          processId,
          sourceId: src,
          origin: 'screen',
          evidenceId,
          objects: [
            { id: caseObj, qualifier: 'case' },
            { id: person, qualifier: 'performer' }
          ],
          attrs: { recording_id: rec.id }
        })
        intervals.push({ id, start: ms(recStart), end: Math.max(ms(recEnd), ms(recStart) + 1) })
        events++
      }
      // el último paso incluye su instante final
      const last = intervals[intervals.length - 1]
      last.end += 1

      importCellBatches(db, rec, { sourceId: src, processId, caseObj, intervals, label: recLabel }, cellCounts)
      importEvidence(db, rec, images, { sourceId: src, processId, caseObj, intervals }, evCounts)

      for (const seg of segments) {
        const start = toIso(seg.startedAt)!
        const id = nextId()
        const app = (seg.app ?? '').trim() || 'Otra aplicación'
        insertEvent(db, {
          id,
          type: 'uso_aplicacion',
          time: start,
          durationS: isNum(seg.activeSeconds) ? Math.max(0, seg.activeSeconds) : 0,
          level: 'ui',
          processId,
          sourceId: src,
          origin: 'screen',
          evidenceId,
          objects: [
            { id: resolveObject(db, 'application', app, null, cache), qualifier: 'in_application' },
            { id: person, qualifier: 'performer' }
          ],
          attrs: { clipboard_changes: isNum(seg.clipboardChanges) ? seg.clipboardChanges : 0, recording_id: rec.id }
        })
        events++
        const parent = pickParent(intervals, ms(start))
        if (parent) db.prepare('INSERT INTO event_derivation(parent_event_id, child_event_id) VALUES (?, ?)').run(parent, id)
      }
    } else {
      const evidenceId = createEvidence(
        db,
        src,
        'screen',
        `grabación ${rec.id}`,
        `Registro de uso de aplicaciones del ${dayLabel(recStart)}, ${fmt(activeTotal / 60)} min activos en ${new Set(segments.map((s) => s.app)).size} aplicaciones.`,
        0.9
      )
      for (const seg of segments) {
        const app = (seg.app ?? '').trim() || 'Otra aplicación'
        insertEvent(db, {
          id: nextId(),
          type: 'uso_aplicacion',
          time: toIso(seg.startedAt)!,
          durationS: isNum(seg.activeSeconds) ? Math.max(0, seg.activeSeconds) : 0,
          level: 'ui',
          processId: null,
          sourceId: src,
          origin: 'screen',
          evidenceId,
          objects: [
            { id: resolveObject(db, 'application', app, null, cache), qualifier: 'in_application' },
            { id: person, qualifier: 'performer' }
          ],
          attrs: { clipboard_changes: isNum(seg.clipboardChanges) ? seg.clipboardChanges : 0, recording_id: rec.id }
        })
        events++
      }
      importCellBatches(db, rec, { sourceId: src, processId: null, caseObj: null, intervals: [], label: recLabel }, cellCounts)
      importEvidence(db, rec, images, { sourceId: src, processId: null, caseObj: null, intervals: [] }, evCounts)
    }
  }
  warnings.push(...evidenceWarnings(evCounts))

  if (cellCounts.invalid) warnings.push(`Se omitieron ${cellCounts.invalid} grupo(s) de cambios en planillas con datos inválidos.`)
  if (cellCounts.overLimit) warnings.push(`Se omitieron ${cellCounts.overLimit} grupo(s) de cambios en planillas por superar el máximo por grabación.`)
  if (cellCounts.google) warnings.push(`Se omitieron ${cellCounts.google} grupo(s) de cambios de Google Sheets: ese origen todavía no está habilitado.`)
  if (cellCounts.duplicates) warnings.push(`${cellCounts.duplicates} grupo(s) de cambios en planillas ya estaban importados y se omitieron.`)

  for (const name of joinedByName.values()) {
    warnings.push(`Hay grabaciones hechas sin kit: se unieron al proceso «${name}» por el nombre del proceso. Revisá que sea el correcto.`)
  }
  // El nombre del archivo va primero: la ficha para la IA se queda solo con lo que sigue al último " · ".
  if (sourceId) setSourceSummary(db, sourceId, `${fileName} · ${alias} · ${recordings} grabación(es), ${fmt(events, 0)} eventos`)
  else if (!warnings.length) warnings.push(`El archivo ${fileName} no tiene grabaciones.`)
  return { sourceId, events, cases: cases.size, skippedRows: 0, processIds: [...processIds], warnings, recordings, createdProcesses }
}

// ---------- ActivityWatch ----------

interface AwEvent {
  timestamp: string
  duration: number
  data: Record<string, unknown>
}
interface AwBucket {
  id?: string
  type?: string
  hostname?: string
  events?: AwEvent[]
}

export { mergeIntervals }

/** Resta de un intervalo [s, e) los tramos ausentes (ordenados). Devuelve segundos activos. */
export function activeSeconds(s: number, e: number, afk: [number, number][]): number {
  let total = e - s
  for (const [a, b] of afk) {
    if (b <= s) continue
    if (a >= e) break
    total -= Math.min(b, e) - Math.max(a, s)
  }
  return Math.max(0, total / 1000)
}

export function importActivityWatchData(db: Db, raw: unknown, fileName: string): ImportResult {
  const obj = raw as { buckets?: Record<string, AwBucket> } & AwBucket
  let buckets: AwBucket[] = []
  if (obj && typeof obj === 'object' && obj.buckets && typeof obj.buckets === 'object') {
    buckets = Object.entries(obj.buckets).map(([id, b]) => ({ id, ...b }))
  } else if (obj && typeof obj === 'object' && Array.isArray(obj.events)) {
    buckets = [obj]
  } else throw new Error(`El archivo ${fileName} no parece una exportación de ActivityWatch.`)

  const isWindow = (b: AwBucket): boolean => b.type === 'currentwindow' || (!!b.id && b.id.startsWith('aw-watcher-window'))
  const isAfk = (b: AwBucket): boolean => b.type === 'afkstatus' || (!!b.id && b.id.startsWith('aw-watcher-afk'))
  const windows = buckets.filter(isWindow)
  if (!windows.length) throw new Error('La exportación de ActivityWatch no tiene datos de ventanas activas (bucket "currentwindow").')

  const afkByHost = new Map<string, [number, number][]>()
  for (const b of buckets.filter(isAfk)) {
    const list = afkByHost.get(b.hostname ?? '') ?? []
    for (const ev of b.events ?? []) {
      if (ev?.data?.status !== 'afk') continue
      const s = ms(ev.timestamp)
      if (!Number.isFinite(s)) continue
      list.push([s, s + (Number(ev.duration) || 0) * 1000])
    }
    afkByHost.set(b.hostname ?? '', list)
  }
  for (const [k, l] of afkByHost) afkByHost.set(k, mergeIntervals(l))
  const allAfk = mergeIntervals([...afkByHost.values()].flat())

  // Usos ya cargados por una importación ANTERIOR de ActivityWatch (equipo + aplicación + hora de inicio).
  // Los eventos no guardan el bucket; no se comparan contra las capturas .radarcap ni contra este mismo archivo.
  const already = new Set<string>()
  for (const r of all<{ t: string; host: string | null; app: string | null }>(
    db,
    `SELECT e.ocel_time AS t,
            (SELECT o.label FROM event_object p JOIN object o ON o.ocel_id = p.object_id WHERE p.event_id = e.ocel_id AND p.ocel_qualifier = 'performer' LIMIT 1) AS host,
            (SELECT o.label FROM event_object a JOIN object o ON o.ocel_id = a.object_id WHERE a.event_id = e.ocel_id AND a.ocel_qualifier = 'in_application' LIMIT 1) AS app
     FROM event e JOIN source s ON s.id = e.source_id
     WHERE s.kind = 'activitywatch' AND e.origin = 'screen' AND e.ocel_type = 'uso_aplicacion'`
  )) {
    already.add(`${aliasKey('person', String(r.host ?? ''))}|${aliasKey('application', String(r.app ?? ''))}|${r.t}`)
  }

  let sourceId = ''
  const cache = new Map<string, string>()
  const nextId = idSequence('ev')
  let events = 0
  let skipped = 0
  let duplicates = 0
  let totalActive = 0
  for (const b of windows) {
    const host = (b.hostname ?? '').trim() || 'equipo sin nombre'
    const hostKey = aliasKey('person', host)
    const afk = afkByHost.get(b.hostname ?? '') ?? allAfk
    let person = ''
    let evidenceId = ''
    const sorted = [...(b.events ?? [])].sort((x, y) => ms(x.timestamp) - ms(y.timestamp))
    for (const ev of sorted) {
      const start = toIso(ev?.timestamp)
      const dur = Number(ev?.duration)
      const app = typeof ev?.data?.app === 'string' ? (ev.data.app as string).trim() : ''
      if (!start || !Number.isFinite(dur) || dur <= 0 || !app) {
        skipped++
        continue
      }
      const s = ms(start)
      const act = activeSeconds(s, s + dur * 1000, afk)
      if (act <= 0) continue
      if (already.has(`${hostKey}|${aliasKey('application', app)}|${start}`)) {
        duplicates++
        continue
      }
      // La fuente, la persona y la evidencia se crean recién con el primer uso nuevo (no quedan fuentes vacías).
      if (!sourceId) sourceId = createSource(db, 'activitywatch', fileName)
      if (!person) person = resolveObject(db, 'person', host, null, cache)
      if (!evidenceId) {
        evidenceId = createEvidence(db, sourceId, 'screen', 'ActivityWatch', 'ActivityWatch: uso de aplicaciones (sin títulos de ventana).', 0.7)
      }
      // data.title se descarta a propósito (privacidad).
      insertEvent(db, {
        id: nextId(),
        type: 'uso_aplicacion',
        time: start,
        durationS: act,
        level: 'ui',
        processId: null,
        sourceId,
        origin: 'screen',
        evidenceId,
        objects: [
          { id: resolveObject(db, 'application', app, null, cache), qualifier: 'in_application' },
          { id: person, qualifier: 'performer' }
        ],
        attrs: { clipboard_changes: 0 }
      })
      events++
      totalActive += act
    }
  }
  if (!events) {
    throw new Error(
      duplicates
        ? `Los ${fmt(duplicates, 0)} uso(s) de aplicaciones de ${fileName} ya estaban importados. No se agregó nada.`
        : `El archivo ${fileName} no tiene usos de aplicaciones para importar.`
    )
  }
  const warnings: string[] = []
  if (skipped) warnings.push(`Se omitieron ${skipped} registro(s) sin aplicación o sin duración.`)
  if (duplicates) warnings.push(`${fmt(duplicates, 0)} uso(s) de aplicaciones ya estaban importados y se omitieron.`)
  if (!afkByHost.size) warnings.push('La exportación no trae el estado de ausencia (afk): el tiempo activo puede estar sobreestimado.')
  setSourceSummary(db, sourceId, `${fmt(events, 0)} usos de aplicaciones, ${fmt(totalActive / 3600)} h activas`)
  return { sourceId, events, cases: 0, skippedRows: skipped, processIds: [], warnings }
}
