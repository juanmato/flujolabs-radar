// Motor de Radar de Procesos: núcleo de datos, importadores, métricas y puntaje.
// Sin Electron: corre igual en el proceso principal y en vitest.
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type {
  Assessment, Candidate, CandidateInput, CaptureImportResult, DeclaredStep, ExtractionProposal, ImportResult, Kit,
  LogImportRequest, NewProject, Overview, Process, ProcessDetail, ProcessSummary, ProjectMeta, ProjectPatch, Source,
  StepInput, TablePreview
} from '@shared/types'
import { DEFAULT_WEIGHTS } from '@shared/types'
import { DAMAGED_MESSAGE, type Db, NEWER_VERSION_MESSAGE, friendlyDbError, getMeta, isDamagedDbError, isNewerSchema, newId, normAlias, nowIso, openDb, setMeta, tx } from './db'
import { listSummaries, overview, processDetail, suggestByRules } from './analysis'
import { processBrief, projectBrief } from './brief'
import { readDocument } from './documents'
import { applyExtraction } from './extraction'
import { importActivityWatchData, importCaptureData, parseCaptureFile } from './importCapture'
import { captureImageDataUrl } from './captureEvidence'

/** Tamaño máximo de un .radarcap (con imágenes incluidas). */
const MAX_CAPTURE_FILE_BYTES = 200 * 1024 * 1024
import { type TableData, guessMapping, importLogRows, readTableFile } from './importLog'
import { exportOcel } from './ocel'
import * as P from './processes'
import { all, cleanOrphanObjects, createSource, mapSource, one, run } from './store'
import { cellText } from './util'
import { buildDemo } from './demo'

export { computeScore, DEFAULT_ASSESSMENT, easeBand, variability, reworkNote, isMeasuredMinutes, NOT_ASSESSED_MISSING, NOT_CONFIRMED_MISSING, ASSUMED_TAG, UNCONFIRMED_TAG, isAssessmentMissingLine, assessmentStatus } from './score'
export { REVIEW_ANNULLED_PREFIX, invalidateReview, isUnverifiedEvidence } from './processes'
export { findQuote, unverifiedRef, UNVERIFIED_MARK, MIN_QUOTE_CHARS } from './quote'
export { buildSpecsExport, isSpecsExportFolder } from './specsExport'
export { computeMetrics, FULL_RUN_ACTIVITY, MIN_CASES_FOR_VARIANTS } from './metrics'
export { normAlias, caseAliasKey, DAMAGED_MESSAGE, NEWER_VERSION_MESSAGE, friendlyDbError, isDamagedDbError } from './db'
export { parseDate, parseMinutes, seededRandom, dayMonthHint } from './util'
export { importLogRows, guessMapping, parseCsvText, detectDelimiter, decodeText, readTableFile } from './importLog'
export type { TableData, Cell } from './importLog'
export { importCaptureData, importActivityWatchData, parseCaptureFile, pickParent, activeSeconds } from './importCapture'
export { applyExtraction } from './extraction'
export { exportOcel } from './ocel'
export type { Ocel2 } from './ocel'
export { ruleCandidate, countsTowardSavings } from './analysis'
export { processBriefFromDetail, BRIEF_MAX_CHARS } from './brief'
export { readDocument } from './documents'
export { DEMO_INTERVIEW } from './demo'

export interface Core {
  projects: {
    list(): ProjectMeta[]
    /** Archivos de proyecto dañados que list() no pudo mostrar (se actualiza en cada list()). */
    listDamaged(): string[]
    /** Todos los archivos que list() no pudo abrir, con el motivo en español (dañados, de una versión más nueva, etc.). */
    listUnreadable(): UnreadableProject[]
    get(id: string): ProjectMeta
    create(input: NewProject): ProjectMeta
    update(id: string, patch: ProjectPatch): ProjectMeta
    remove(id: string): void
    createDemo(): ProjectMeta
    exportTo(id: string, destPath: string): void
    importFrom(srcPath: string): ProjectMeta
  }
  processes: {
    list(projectId: string): ProcessSummary[]
    get(projectId: string, processId: string): ProcessDetail
    create(projectId: string, input: { name: string; description?: string; owner?: string }): Process
    update(projectId: string, processId: string, patch: { name?: string; description?: string; owner?: string }): Process
    remove(projectId: string, processId: string): void
    saveSteps(projectId: string, processId: string, steps: StepInput[]): DeclaredStep[]
    saveAssessment(projectId: string, assessment: Assessment): Assessment
    saveCandidate(projectId: string, candidate: CandidateInput): Candidate
    removeCandidate(projectId: string, processId: string): void
    getCaptureImage(projectId: string, recordingId: string, imageId: string): string
  }
  sources: {
    list(projectId: string): Source[]
    remove(projectId: string, sourceId: string): void
    getText(projectId: string, sourceId: string): string
    addText(projectId: string, input: { kind: 'interview' | 'document'; name: string; text: string }): Source
    readDocument(filePath: string): Promise<{ name: string; text: string }>
    previewTable(filePath: string): Promise<TablePreview>
    importLog(projectId: string, req: LogImportRequest): ImportResult
    importCaptures(projectId: string, filePaths: string[]): CaptureImportResult
    importActivityWatch(projectId: string, filePath: string): ImportResult
    buildKit(projectId: string): Kit
  }
  analysis: {
    overview(projectId: string): Overview
    details(projectId: string): ProcessDetail[]
    suggestByRules(projectId: string, force?: boolean, processIds?: string[]): Candidate[]
  }
  extraction: { apply(projectId: string, proposal: ExtractionProposal): { created: number; updated: number } }
  ocel: { export(projectId: string): unknown }
  brief: { process(projectId: string, processId: string): string; project(projectId: string): string }
  /** Acceso directo a la base de un proyecto (para informes u otros módulos). */
  db(projectId: string): Db
  close(): void
}

export interface UnreadableProject {
  file: string
  damaged: boolean
  message: string
}

/** true si el archivo empieza con la cabecera de SQLite (si no, directamente no es una base). */
function hasSqliteHeader(filePath: string): boolean {
  const magic = Buffer.from('SQLite format 3\0', 'latin1')
  const buf = Buffer.alloc(magic.length)
  let fd: number | null = null
  try {
    fd = openSync(filePath, 'r')
    return readSync(fd, buf, 0, buf.length, 0) === buf.length && buf.equals(magic)
  } catch {
    return false
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

const PROJECT_KEY = 'project'
const MAX_PREVIEWS = 8

function defaultMeta(input: NewProject, id: string): ProjectMeta {
  const now = nowIso()
  return {
    id,
    name: input.name.trim(),
    client: (input.client ?? '').trim(),
    createdAt: now,
    updatedAt: now,
    currency: (input.currency ?? '').trim() || 'ARS',
    hourlyCostDefault: Number.isFinite(input.hourlyCostDefault) && input.hourlyCostDefault >= 0 ? input.hourlyCostDefault : 0,
    workdaysPerYear: 220,
    hoursPerDay: 8,
    aiOptIn: false,
    weights: { ...DEFAULT_WEIGHTS }
  }
}

function readMeta(db: Db | DatabaseSync): ProjectMeta | null {
  const raw = getMeta(db, PROJECT_KEY)
  if (!raw) return null
  try {
    const m = JSON.parse(raw) as ProjectMeta
    if (!m || typeof m.id !== 'string' || typeof m.name !== 'string') return null
    return { ...m, weights: { ...DEFAULT_WEIGHTS, ...(m.weights ?? {}) } }
  } catch {
    return null
  }
}

export function createCore(dataDir: string): Core {
  const dir = join(dataDir, 'projects')
  mkdirSync(dir, { recursive: true })
  const conns = new Map<string, Db>()
  const previews = new Map<string, TableData>()
  let unreadable: UnreadableProject[] = []

  const fileOf = (id: string): string => {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Identificador de proyecto inválido.')
    return join(dir, `${id}.sqlite`)
  }

  const dbOf = (id: string): Db => {
    const cached = conns.get(id)
    if (cached) return cached
    const f = fileOf(id)
    if (!existsSync(f)) throw new Error('No se encontró el proyecto. Puede que se haya borrado.')
    const db = openDb(f) // openDb ya traduce los errores de archivo dañado
    conns.set(id, db)
    return db
  }

  const metaOf = (id: string): ProjectMeta => {
    const m = readMeta(dbOf(id))
    if (!m) throw new Error('El archivo del proyecto está dañado (no tiene los datos del proyecto).')
    return m
  }

  const touch = (db: Db): void => {
    const m = readMeta(db)
    if (m) setMeta(db, PROJECT_KEY, JSON.stringify({ ...m, updatedAt: nowIso() }))
  }

  /** Ejecuta una mutación dentro de una transacción y actualiza la fecha del proyecto. */
  function mutate<T>(projectId: string, fn: (db: Db, meta: ProjectMeta) => T): T {
    const db = dbOf(projectId)
    const meta = metaOf(projectId)
    try {
      return tx(db, () => {
        const out = fn(db, meta)
        touch(db)
        return out
      })
    } catch (e) {
      throw friendlyDbError(e)
    }
  }

  const closeOne = (id: string): void => {
    const db = conns.get(id)
    if (db) {
      try {
        db.close()
      } catch {
        /* ya cerrada */
      }
      conns.delete(id)
    }
  }

  const removeFiles = (f: string): void => {
    for (const p of [f, `${f}-wal`, `${f}-shm`, `${f}-journal`]) if (existsSync(p)) unlinkSync(p)
  }

  const projects: Core['projects'] = {
    list() {
      const out: ProjectMeta[] = []
      const bad: UnreadableProject[] = []
      for (const f of readdirSync(dir)) {
        if (!/^[A-Za-z0-9_-]+\.sqlite$/.test(f)) continue
        const id = f.slice(0, -'.sqlite'.length)
        try {
          const m = readMeta(dbOf(id))
          if (m) out.push({ ...m, id })
          else bad.push({ file: f, damaged: true, message: 'El archivo del proyecto está dañado (no tiene los datos del proyecto).' })
        } catch (e) {
          closeOne(id)
          // No se oculta en silencio: queda registrado para que la interfaz pueda avisar.
          const damaged = isDamagedDbError(e) || (e instanceof Error && e.message === DAMAGED_MESSAGE)
          bad.push({ file: f, damaged, message: e instanceof Error ? e.message : String(e) })
        }
      }
      unreadable = bad
      return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    },
    listDamaged() {
      return unreadable.filter((u) => u.damaged).map((u) => u.file)
    },
    listUnreadable() {
      return unreadable.map((u) => ({ ...u }))
    },
    get(id) {
      return metaOf(id)
    },
    create(input) {
      if (!input?.name?.trim()) throw new Error('El proyecto necesita un nombre.')
      const id = newId('prj')
      const meta = defaultMeta(input, id)
      const db = openDb(fileOf(id))
      conns.set(id, db)
      setMeta(db, PROJECT_KEY, JSON.stringify(meta))
      return meta
    },
    update(id, patch) {
      const cur = metaOf(id)
      const next: ProjectMeta = {
        ...cur,
        ...patch,
        weights: { ...cur.weights, ...(patch.weights ?? {}) },
        id: cur.id,
        createdAt: cur.createdAt,
        updatedAt: nowIso()
      }
      if (!next.name?.trim()) throw new Error('El proyecto necesita un nombre.')
      if (!(next.hourlyCostDefault >= 0)) throw new Error('El costo por hora tiene que ser un número mayor o igual a cero.')
      if (!(next.workdaysPerYear > 0) || !(next.hoursPerDay > 0)) throw new Error('Los días por año y las horas por día tienen que ser mayores a cero.')
      setMeta(dbOf(id), PROJECT_KEY, JSON.stringify(next))
      return next
    },
    remove(id) {
      const f = fileOf(id)
      closeOne(id)
      if (!existsSync(f)) throw new Error('No se encontró el proyecto. Puede que ya se haya borrado.')
      removeFiles(f)
    },
    createDemo() {
      const meta = projects.create({ name: 'Demo — Distribuidora Litoral', client: 'Distribuidora Litoral S.A.', currency: 'ARS', hourlyCostDefault: 9500 })
      try {
        buildDemo(core, meta.id)
      } catch (e) {
        projects.remove(meta.id)
        throw e
      }
      return metaOf(meta.id)
    },
    exportTo(id, destPath) {
      const db = dbOf(id)
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      try {
        copyFileSync(fileOf(id), destPath)
      } catch {
        throw new Error('No se pudo guardar la copia del proyecto en la carpeta elegida.')
      }
    },
    importFrom(srcPath) {
      if (!existsSync(srcPath)) throw new Error('No se encontró el archivo elegido.')
      const tmp = join(dir, `.import-${randomUUID()}.tmp`)
      const invalid = 'El archivo elegido no es un proyecto de Radar de Procesos.'
      if (!hasSqliteHeader(srcPath)) throw new Error(invalid)
      copyFileSync(srcPath, tmp)
      if (existsSync(`${srcPath}-wal`)) copyFileSync(`${srcPath}-wal`, `${tmp}-wal`)
      let meta: ProjectMeta | null = null
      // Mensaje específico (archivo dañado o de una versión más nueva) que tiene prioridad sobre "no es un proyecto".
      let specific: string | null = null
      try {
        const probe = new DatabaseSync(tmp)
        try {
          const check = probe.prepare('PRAGMA quick_check').all() as Record<string, unknown>[]
          const ok = check.length === 1 && String(Object.values(check[0])[0]) === 'ok'
          if (!ok) specific = DAMAGED_MESSAGE
          else if (isNewerSchema(probe)) specific = NEWER_VERSION_MESSAGE
          else {
            const tables = new Set(
              (probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name)
            )
            if (['meta', 'source', 'process', 'event', 'object'].every((t) => tables.has(t))) meta = readMeta(probe)
            probe.exec('PRAGMA wal_checkpoint(TRUNCATE)')
          }
        } finally {
          probe.close()
        }
      } catch (e) {
        meta = null
        if (isDamagedDbError(e)) specific = DAMAGED_MESSAGE
      }
      if (!meta) {
        removeFiles(tmp)
        throw new Error(specific ?? invalid)
      }
      let id = /^[A-Za-z0-9_-]+$/.test(meta.id) ? meta.id : newId('prj')
      if (existsSync(fileOf(id))) id = newId('prj')
      const dest = fileOf(id)
      renameSync(tmp, dest)
      removeFiles(tmp)
      let db: Db
      try {
        db = openDb(dest)
      } catch (e) {
        // No dejar un archivo a medio importar que después aparezca como ilegible en la lista.
        removeFiles(dest)
        throw e
      }
      conns.set(id, db)
      // El permiso de IA es de quien usa esta instalación, no del archivo: al importar se vuelve a pedir.
      const next = { ...meta, id, aiOptIn: false, updatedAt: nowIso(), weights: { ...DEFAULT_WEIGHTS, ...meta.weights } }
      setMeta(db, PROJECT_KEY, JSON.stringify(next))
      return next
    }
  }

  const processes: Core['processes'] = {
    list: (pid) => listSummaries(dbOf(pid), metaOf(pid)),
    get: (pid, id) => processDetail(dbOf(pid), metaOf(pid), id),
    create: (pid, input) => mutate(pid, (db) => P.createProcess(db, input)),
    update: (pid, id, patch) => mutate(pid, (db) => P.updateProcess(db, id, patch)),
    remove: (pid, id) => mutate(pid, (db) => P.removeProcess(db, id)),
    saveSteps: (pid, id, steps) =>
      mutate(pid, (db) => {
        const before = P.stepsSignature(P.listSteps(db, id))
        const out = P.saveSteps(db, id, steps)
        if (P.stepsSignature(out) !== before) P.invalidateReview(db, id, 'se cambiaron los pasos')
        return out
      }),
    saveAssessment: (pid, a) =>
      mutate(pid, (db) => {
        const before = a?.processId ? P.assessmentSignature(db, a.processId) : ''
        const out = P.saveAssessment(db, a)
        if (P.assessmentSignature(db, out.processId) !== before) P.invalidateReview(db, out.processId, 'se cambió la evaluación')
        return out
      }),
    saveCandidate: (pid, c) => mutate(pid, (db) => P.saveCandidate(db, c)),
    removeCandidate: (pid, id) => mutate(pid, (db) => P.removeCandidate(db, id)),
    getCaptureImage: (pid, recId, imageId) => captureImageDataUrl(dbOf(pid), recId, imageId)
  }

  const SOURCE_SELECT = "SELECT id, kind, name, added_at, summary, (text IS NOT NULL AND text <> '') AS has_text FROM source"

  const sources: Core['sources'] = {
    list: (pid) => all(dbOf(pid), `${SOURCE_SELECT} ORDER BY added_at, rowid`).map(mapSource),
    remove: (pid, sid) =>
      mutate(pid, (db) => {
        if (!one(db, 'SELECT 1 AS x FROM source WHERE id = ?', sid)) throw new Error('No se encontró la fuente. Puede que ya se haya borrado.')
        // Antes del borrado: la cascada se lleva los eventos y la evidencia que dicen a qué procesos tocaba.
        for (const id of P.processesTouchedBySource(db, sid)) P.invalidateReview(db, id, 'se borró una fuente con datos del proceso')
        run(db, 'DELETE FROM source WHERE id = ?', sid)
        cleanOrphanObjects(db)
      }),
    getText: (pid, sid) => {
      const r = one<{ text: string | null }>(dbOf(pid), 'SELECT text FROM source WHERE id = ?', sid)
      if (!r) throw new Error('No se encontró la fuente. Puede que se haya borrado.')
      return r.text ?? ''
    },
    addText: (pid, input) =>
      mutate(pid, (db) => {
        const text = (input.text ?? '').trim()
        if (!text) throw new Error('El texto está vacío.')
        if (input.kind !== 'interview' && input.kind !== 'document') throw new Error('Tipo de fuente inválido.')
        const name = (input.name ?? '').trim() || (input.kind === 'interview' ? 'Entrevista' : 'Documento')
        const words = text.split(/\s+/).length
        const id = createSource(db, input.kind, name, `${words.toLocaleString('es-AR')} palabras`, text)
        return mapSource(one(db, `${SOURCE_SELECT} WHERE id = ?`, id)!)
      }),
    readDocument: (filePath) => readDocument(filePath),
    async previewTable(filePath) {
      const table = await readTableFile(filePath)
      const token = randomUUID()
      previews.set(token, table)
      while (previews.size > MAX_PREVIEWS) previews.delete(previews.keys().next().value as string)
      return {
        token,
        fileName: table.fileName,
        headers: table.headers,
        rows: table.rows.slice(0, 20).map((r) => r.map((c) => cellText(c))),
        rowCount: table.rows.length,
        guess: guessMapping(table.headers)
      }
    },
    importLog(pid, req) {
      const table = previews.get(req.token)
      if (!table) throw new Error('La vista previa del archivo ya no está disponible. Volvé a elegir el archivo.')
      const res = mutate(pid, (db) => {
        const r = importLogRows(db, table, req)
        if (r.events > 0) for (const id of r.processIds) P.invalidateReview(db, id, 'se importaron eventos de un registro del sistema')
        return r
      })
      // Importación hecha: el token se gasta, así un doble clic no la repite. Si falló, se puede corregir y reintentar.
      previews.delete(req.token)
      return res
    },
    importCaptures(pid, filePaths) {
      const parsed = filePaths.map((fp) => {
        const name = basename(fp)
        let raw: unknown
        // Tope antes de leer: una captura con imágenes pesa más, pero no puede ocupar cientos de megas.
        let size = 0
        try {
          size = statSync(fp).size
        } catch {
          /* se informa al leer */
        }
        if (size > MAX_CAPTURE_FILE_BYTES) throw new Error(`El archivo ${name} es demasiado grande para una captura de Radar.`)
        try {
          raw = JSON.parse(readFileSync(fp, 'utf8').replace(/^﻿/, ''))
        } catch {
          throw new Error(`El archivo ${name} no se pudo leer como captura de Radar (.radarcap).`)
        }
        return { name, capture: parseCaptureFile(raw, name) }
      })
      const projectNameOf = (id: string): string | null => {
        try {
          return id !== pid && existsSync(fileOf(id)) ? readMeta(dbOf(id))?.name ?? null : null
        } catch {
          return null
        }
      }
      return mutate(pid, (db, meta) => {
        const agg: CaptureImportResult = { sourceId: '', events: 0, cases: 0, skippedRows: 0, processIds: [], warnings: [], recordings: 0, createdProcesses: [] }
        for (const { name, capture } of parsed) {
          const r = importCaptureData(db, capture, name, { projectId: meta.id, projectNameOf })
          if (!agg.sourceId && r.sourceId) agg.sourceId = r.sourceId
          agg.events += r.events
          agg.cases += r.cases
          agg.recordings += r.recordings
          agg.processIds = [...new Set([...agg.processIds, ...r.processIds])]
          agg.createdProcesses.push(...r.createdProcesses)
          agg.warnings.push(...r.warnings)
        }
        // processIds solo trae procesos a los que se les agregaron grabaciones.
        for (const id of agg.processIds) P.invalidateReview(db, id, 'se importaron grabaciones de pantalla')
        return agg
      })
    },
    importActivityWatch(pid, filePath) {
      const name = basename(filePath)
      let raw: unknown
      try {
        raw = JSON.parse(readFileSync(filePath, 'utf8').replace(/^﻿/, ''))
      } catch {
        throw new Error(`El archivo ${name} no se pudo leer como exportación JSON de ActivityWatch.`)
      }
      return mutate(pid, (db) => importActivityWatchData(db, raw, name))
    },
    buildKit(pid) {
      const db = dbOf(pid)
      const meta = metaOf(pid)
      const procs = P.listProcesses(db).map((p) => ({ id: p.id, name: p.name, steps: P.listSteps(db, p.id).map((s) => s.activity) }))
      const apps = new Map<string, string>()
      // Solo las aplicaciones declaradas en los pasos. Nunca las observadas: el kit se reparte a todo el equipo
      // y las capturas pueden traer aplicaciones personales de un colaborador.
      const candidates = all<{ application: string }>(
        db,
        "SELECT application FROM process_step_declared WHERE TRIM(application) <> '' GROUP BY application ORDER BY MIN(rowid)"
      ).map((r) => r.application)
      for (const a of candidates) {
        const k = normAlias(a)
        if (k && a.trim().toLowerCase() !== 'otra aplicación' && !apps.has(k)) apps.set(k, a.trim())
      }
      return { format: 'radarkit', version: 1, projectId: meta.id, projectName: meta.name, client: meta.client, processes: procs, suggestedApps: [...apps.values()] }
    }
  }

  const core: Core = {
    projects,
    processes,
    sources,
    analysis: {
      overview: (pid) => overview(dbOf(pid), metaOf(pid)),
      details: (pid) => P.listProcesses(dbOf(pid)).map((p) => processDetail(dbOf(pid), metaOf(pid), p.id)),
      suggestByRules: (pid, force, processIds) => mutate(pid, (db, meta) => suggestByRules(db, meta, !!force, Array.isArray(processIds) ? processIds : undefined))
    },
    extraction: { apply: (pid, proposal) => mutate(pid, (db) => applyExtraction(db, proposal)) },
    ocel: { export: (pid) => exportOcel(dbOf(pid)) },
    brief: {
      process: (pid, id) => processBrief(dbOf(pid), metaOf(pid), id),
      project: (pid) => projectBrief(dbOf(pid), metaOf(pid))
    },
    db: dbOf,
    close() {
      for (const id of [...conns.keys()]) closeOne(id)
      previews.clear()
    }
  }
  return core
}
