// Ayudantes de bajo nivel sobre la base de un proyecto. Ninguno abre transacciones:
// las transacciones se abren solo en los puntos de entrada públicos.
import type { Evidence, Source, SourceKind } from '@shared/types'
import { type Db, caseAliasKey, newId, normAlias, nowIso } from './db'

type Row = Record<string, unknown>

export function all<T = Row>(db: Db, sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as T[]
}
export function one<T = Row>(db: Db, sql: string, ...params: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...params) as T | undefined
}
export function run(db: Db, sql: string, ...params: (string | number | null)[]): void {
  db.prepare(sql).run(...params)
}

// ---------- Objetos OCEL ----------

export type ObjectType = 'case' | 'person' | 'application'

const PREFIX: Record<ObjectType, string> = { case: 'case', person: 'per', application: 'app' }

/** Clave con la que se busca un objeto: los casos conservan el separador entre dígitos (ver caseAliasKey). */
export function aliasKey(type: ObjectType, label: string): string {
  const n = type === 'case' ? caseAliasKey(label) : normAlias(label)
  return n || label.trim().toLowerCase()
}

/**
 * Devuelve el objeto que corresponde a `label` (resolviendo por alias normalizado) o lo crea.
 * scope = process_id para casos, '' para personas y aplicaciones.
 */
export function resolveObject(db: Db, type: ObjectType, label: string, processId: string | null = null, cache?: Map<string, string>): string {
  const scope = type === 'case' ? processId ?? '' : ''
  const key = aliasKey(type, label)
  const ck = `${type}|${scope}|${key}`
  const hit = cache?.get(ck)
  if (hit) return hit
  const row = one<{ ocel_id: string }>(db, 'SELECT ocel_id FROM object_alias WHERE alias_norm = ? AND ocel_type = ? AND scope = ?', key, type, scope)
  let id: string
  if (row) id = row.ocel_id
  else {
    id = newId(PREFIX[type])
    run(
      db,
      'INSERT INTO object(ocel_id, ocel_type, label, rea_role, process_id) VALUES (?, ?, ?, ?, ?)',
      id,
      type,
      label.trim(),
      type === 'person' ? 'agent' : type === 'application' ? 'resource' : 'other',
      type === 'case' ? processId : null
    )
    run(db, 'INSERT INTO object_alias(alias_norm, ocel_type, scope, ocel_id) VALUES (?, ?, ?, ?)', key, type, scope, id)
  }
  cache?.set(ck, id)
  return id
}

/** Borra objetos que ya no participan de ningún evento. */
export function cleanOrphanObjects(db: Db): void {
  run(db, 'DELETE FROM object WHERE ocel_id NOT IN (SELECT DISTINCT object_id FROM event_object)')
}

// ---------- Eventos ----------

export interface NewEvent {
  id: string
  type: string
  time: string
  durationS: number | null
  level: 'ui' | 'business'
  processId: string | null
  sourceId: string
  origin: 'system_log' | 'screen'
  evidenceId: string | null
  objects: { id: string; qualifier: 'case' | 'performer' | 'in_application' }[]
  attrs?: Record<string, string | number | null>
}

export function insertEvent(db: Db, e: NewEvent): void {
  run(
    db,
    'INSERT INTO event(ocel_id, ocel_type, ocel_time, duration_s, level, process_id, source_id, origin, evidence_id) VALUES (?,?,?,?,?,?,?,?,?)',
    e.id,
    e.type,
    e.time,
    e.durationS,
    e.level,
    e.processId,
    e.sourceId,
    e.origin,
    e.evidenceId
  )
  const seen = new Set<string>()
  for (const o of e.objects) {
    const k = o.id + o.qualifier
    if (seen.has(k)) continue
    seen.add(k)
    run(db, 'INSERT INTO event_object(event_id, object_id, ocel_qualifier) VALUES (?,?,?)', e.id, o.id, o.qualifier)
  }
  for (const [name, value] of Object.entries(e.attrs ?? {})) {
    run(db, 'INSERT INTO event_attribute(event_id, name, value) VALUES (?,?,?)', e.id, name, value === null ? null : String(value))
  }
}

// ---------- Fuentes y evidencia ----------

export function createSource(db: Db, kind: SourceKind, name: string, summary = '', text: string | null = null): string {
  const id = newId('src')
  run(db, 'INSERT INTO source(id, kind, name, added_at, summary, text) VALUES (?,?,?,?,?,?)', id, kind, name, nowIso(), summary, text)
  return id
}

export function setSourceSummary(db: Db, id: string, summary: string): void {
  run(db, 'UPDATE source SET summary = ? WHERE id = ?', summary, id)
}

export function createEvidence(
  db: Db,
  sourceId: string,
  sourceType: Evidence['sourceType'],
  ref: string,
  quote: string,
  confidence: number,
  id: string = newId('evd')
): string {
  run(
    db,
    'INSERT INTO evidence(id, source_id, source_type, ref, quote, confidence) VALUES (?,?,?,?,?,?)',
    id,
    sourceId,
    sourceType,
    ref,
    quote,
    Math.min(1, Math.max(0, confidence))
  )
  return id
}

export function mapSource(r: Row): Source {
  return {
    id: String(r.id),
    kind: r.kind as SourceKind,
    name: String(r.name),
    addedAt: String(r.added_at),
    summary: String(r.summary ?? ''),
    hasText: r.has_text === 1 || r.has_text === 1n
  }
}

export const EVIDENCE_SELECT =
  'SELECT ev.id, ev.source_id, s.name AS source_name, ev.source_type, ev.ref, ev.quote, ev.confidence FROM evidence ev JOIN source s ON s.id = ev.source_id'

export function mapEvidence(r: Row): Evidence {
  return {
    id: String(r.id),
    sourceId: String(r.source_id),
    sourceName: String(r.source_name ?? ''),
    sourceType: r.source_type as Evidence['sourceType'],
    ref: String(r.ref ?? ''),
    quote: String(r.quote ?? ''),
    confidence: Number(r.confidence)
  }
}

export function sourceTypeForKind(kind: SourceKind): Evidence['sourceType'] {
  if (kind === 'interview') return 'interview'
  if (kind === 'system_log') return 'system_log'
  if (kind === 'screen_capture' || kind === 'activitywatch') return 'screen'
  return 'document'
}

/** ref de evidencia ligada a un proceso (citas generales y de pasos de una extracción). */
export const processRef = (processId: string, suffix = ''): string => `process:${processId}${suffix ? '#' + suffix : ''}`
