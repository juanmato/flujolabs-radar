// Acceso a la base SQLite de un proyecto. Sin dependencias de Electron (se puede probar con vitest).
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import schema from './schema.sql?raw'
import { findQuote, isUnverifiedEvidence, unverifiedRef } from './quote'

export type Db = DatabaseSync
/**
 * Versión del esquema. 4: process_assessment.confirmed (evaluación confirmada por una persona vs. datos de una
 * extracción). Una versión anterior de la aplicación rechaza el archivo (isNewerSchema) en vez de guardar
 * evaluaciones sin confirmarlas.
 */
export const SCHEMA_VERSION = '4'

export const DAMAGED_MESSAGE = 'El archivo del diagnóstico está dañado y no se puede abrir. Si tenés una copia exportada, importala de nuevo.'
export const NEWER_VERSION_MESSAGE = 'Este diagnóstico se hizo con una versión más nueva de Radar de Procesos. Actualizá la aplicación para abrirlo.'

/** true si el error de SQLite indica un archivo dañado o que no es una base. */
export function isDamagedDbError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e ?? '')
  return /database disk image is malformed|file is not a database|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(msg)
}

/** Traduce errores de archivo dañado al mensaje en español; deja pasar el resto tal cual. */
export function friendlyDbError(e: unknown): unknown {
  return isDamagedDbError(e) ? new Error(DAMAGED_MESSAGE) : e
}

/**
 * Claves foráneas hijas sin índice en schema.sql. Sin ellas, cada fila borrada en la tabla madre (ON DELETE
 * CASCADE / SET NULL) recorre la tabla hija entera: borrar una fuente o un proceso grande tarda minutos.
 */
const FK_INDEXES = [
  'CREATE INDEX IF NOT EXISTS ix_alias_object ON object_alias(ocel_id)',
  'CREATE INDEX IF NOT EXISTS ix_event_evidence ON event(evidence_id)',
  'CREATE INDEX IF NOT EXISTS ix_derivation_child ON event_derivation(child_event_id)',
  'CREATE INDEX IF NOT EXISTS ix_step_evidence ON process_step_declared(evidence_id)',
  'CREATE INDEX IF NOT EXISTS ix_object_process ON object(process_id)',
  'CREATE INDEX IF NOT EXISTS ix_oo_target ON object_object(target_id)'
]

/** Versión de esquema guardada en el archivo, o null si no hay tabla meta o no la tiene. Solo lee. */
export function storedSchemaVersion(db: DatabaseSync): number | null {
  const hasMeta = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()
  if (!hasMeta) return null
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined
  if (!row) return null
  const n = Number(row.value)
  return Number.isFinite(n) ? n : null
}

/** true si el archivo lo creó una versión de la aplicación más nueva que esta. */
export function isNewerSchema(db: DatabaseSync): boolean {
  const v = storedSchemaVersion(db)
  return v !== null && v > Number(SCHEMA_VERSION)
}

/**
 * process_assessment.confirmed: 1 si una persona guardó la evaluación; 0 si la completó una extracción de IA
 * (los datos se usan, pero el proceso sigue "sin confirmar").
 * Las filas anteriores a esta columna quedan confirmadas (DEFAULT 1): todavía no hay proyectos reales con
 * extracciones de versiones anteriores, y no hay forma de distinguir lo que guardó una persona de lo que escribió la IA.
 */
function ensureAssessmentConfirmed(db: Db): void {
  const cols = db.prepare('PRAGMA table_info(process_assessment)').all() as { name: string }[]
  if (!cols.some((c) => c.name === 'confirmed')) db.exec('ALTER TABLE process_assessment ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1')
}

/** Abre (o crea) la base de un proyecto y asegura el esquema. */
export function openDb(filePath: string): Db {
  let db: DatabaseSync
  try {
    db = new DatabaseSync(filePath)
  } catch (e) {
    throw friendlyDbError(e)
  }
  try {
    // Antes de tocar nada (ni el modo de diario): un archivo de una versión más nueva no se modifica.
    if (isNewerSchema(db)) throw new Error(NEWER_VERSION_MESSAGE)
    db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
    db.exec(schema)
    for (const sql of FK_INDEXES) db.exec(sql)
    ensureAssessmentConfirmed(db)
    migrate(db)
    migrateCaptureSourceNames(db)
    migrateUnverifiedQuotes(db)
    return db
  } catch (e) {
    try {
      db.close()
    } catch {
      /* ya cerrada */
    }
    throw friendlyDbError(e)
  }
}

/** Nombre con el que se guarda una fuente de capturas de pantalla (el nombre del archivo suele llevar el alias). */
export const CAPTURE_SOURCE_PREFIX = 'Capturas de pantalla'

/** Próximo "Capturas de pantalla N" del proyecto (N = mayor existente + 1, así borrar una no repite números). */
export function nextCaptureSourceName(db: Db): string {
  const rows = db.prepare("SELECT name FROM source WHERE kind = 'screen_capture'").all() as { name: string }[]
  const re = new RegExp(`^${CAPTURE_SOURCE_PREFIX} (\\d+)$`)
  let max = 0
  for (const r of rows) {
    const m = re.exec(String(r.name))
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `${CAPTURE_SOURCE_PREFIX} ${max + 1}`
}

/**
 * Las fuentes de capturas importadas antes se llamaban como el archivo ("captura-<alias>-<fecha>.radarcap"), que
 * puede llevar el alias del colaborador. Se renombran a "Capturas de pantalla N" y el nombre del archivo pasa al
 * comienzo del resumen. Idempotente y barata: corre en cada apertura. Nunca lanza.
 */
function migrateCaptureSourceNames(db: Db): void {
  try {
    const rows = db
      .prepare("SELECT id, name, summary FROM source WHERE kind = 'screen_capture' AND LOWER(name) LIKE '%.radarcap' ORDER BY added_at, rowid")
      .all() as { id: string; name: string; summary: string | null }[]
    if (!rows.length) return
    db.exec('BEGIN')
    const upd = db.prepare('UPDATE source SET name = ?, summary = ? WHERE id = ?')
    for (const r of rows) {
      const summary = String(r.summary ?? '').trim()
      upd.run(nextCaptureSourceName(db), summary ? `${r.name} · ${summary}` : `${r.name} · sin resumen`, r.id)
    }
    db.exec('COMMIT')
  } catch {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* no había transacción abierta */
    }
  }
}

/** Clave de meta que marca que ya se re-verificaron las citas de extracciones viejas. */
export const QUOTES_VERIFIED_KEY = 'quotes_verified_v1'

/**
 * Las extracciones de versiones anteriores guardaban las citas de la IA sin verificarlas contra el texto de la
 * fuente. Una sola vez por archivo (marca en meta), se re-verifican las citas de entrevistas y documentos ligadas
 * a procesos: las que no aparecen en el texto pasan a "… cita no verificada" con confianza 0,2, igual que en una
 * extracción nueva. Idempotente; nunca lanza (si falla, se reintenta en la próxima apertura).
 */
function migrateUnverifiedQuotes(db: Db): void {
  if (getMeta(db, QUOTES_VERIFIED_KEY) === '1') return
  try {
    db.exec('BEGIN')
    const rows = db
      .prepare(
        `SELECT ev.id AS id, ev.ref AS ref, ev.quote AS quote, s.text AS text FROM evidence ev JOIN source s ON s.id = ev.source_id
         WHERE ev.ref LIKE 'process:%' AND s.kind IN ('interview', 'document') AND s.text IS NOT NULL AND s.text <> ''`
      )
      .all() as { id: string; ref: string; quote: string; text: string }[]
    const upd = db.prepare('UPDATE evidence SET ref = ?, confidence = 0.2 WHERE id = ?')
    for (const r of rows) {
      const ref = String(r.ref ?? '')
      if (isUnverifiedEvidence({ ref }) || !String(r.quote ?? '').trim()) continue
      if (findQuote(String(r.text), String(r.quote ?? '')) === null) upd.run(unverifiedRef(ref), r.id)
    }
    setMeta(db, QUOTES_VERIFIED_KEY, '1')
    db.exec('COMMIT')
  } catch {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* no había transacción abierta */
    }
  }
}

/** Migraciones idempotentes de bases creadas con versiones anteriores. Nunca lanza: una base vieja se sigue pudiendo abrir. */
function migrate(db: Db): void {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined
  // Sin versión guardada puede ser una base nueva (vacía: la migración no hace nada) o una de una versión vieja
  // que nunca la guardó: en los dos casos se migra.
  if (row && Number(row.value) >= Number(SCHEMA_VERSION)) return
  try {
    db.exec('BEGIN')
    // v3 (antes v2, que en bases sin versión se marcaba sin recalcular): la clave de alias de los casos conserva el separador entre dígitos ("10-1" ya no es igual a "101").
    const rows = db
      .prepare("SELECT a.alias_norm AS k, a.scope AS scope, o.label AS label FROM object_alias a JOIN object o ON o.ocel_id = a.ocel_id WHERE a.ocel_type = 'case'")
      .all() as { k: string; scope: string; label: string }[]
    const upd = db.prepare("UPDATE OR IGNORE object_alias SET alias_norm = ? WHERE alias_norm = ? AND ocel_type = 'case' AND scope = ?")
    for (const r of rows) {
      const label = String(r.label ?? '')
      const key = caseAliasKey(label) || label.trim().toLowerCase()
      if (key && key !== r.k) upd.run(key, r.k, r.scope)
    }
    setMeta(db, 'schema_version', SCHEMA_VERSION)
    db.exec('COMMIT')
  } catch {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* no había transacción abierta */
    }
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function getMeta(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined
  return row ? row.value : null
}

export function setMeta(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

/** Ejecuta fn dentro de una transacción; revierte si lanza. */
export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** Normaliza un nombre de persona, aplicación, proceso, actividad o encabezado para unir fuentes distintas. */
export function normAlias(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/**
 * Clave de un identificador de caso. Igual que normAlias, pero conserva un separador entre dos dígitos:
 * "CLI-1001" = "cli 1001" = "cli1001", mientras que "10-1", "101" y "1-01" son casos distintos.
 */
export function caseAliasKey(s: string): string {
  const t = s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  return t.replace(/[^a-z0-9]+/g, (_run: string, at: number) => {
    const before = t[at - 1]
    const after = t[at + _run.length]
    return before !== undefined && after !== undefined && /\d/.test(before) && /\d/.test(after) ? '-' : ''
  })
}
