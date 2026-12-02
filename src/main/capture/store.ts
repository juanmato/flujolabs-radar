// Persistencia en JSON bajo un directorio dado. Escritura atómica (tmp + rename).
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs'
import { basename, join } from 'path'
import type { CaptureFile, CollabFolder, CollabWorkbook, Kit, KitProcess, Recording, RecordingSummary } from '@shared/types'
import type { CaptureImage } from '@shared/evidence'
import { MAX_WORKBOOKS, exportableBatches, isId } from '@shared/cells'
import { MAX_FOLDERS, MAX_IMAGE_BYTES, MAX_SITES, cleanDomain, cleanLabel, exportableImageIds, isEvidenceId, sanitizeEvidence } from '@shared/evidence'
import type { EngineState } from './engine'

export interface CollabConfig {
  consentAccepted: boolean
  alias: string
  allowlist: string[]
  allowAll: boolean
  kit: Kit | null
  /** Nombres reales de aplicaciones vistas. Solo local: nunca se exporta. */
  knownApps: string[]
  /** Libros .xlsx elegidos para medir cambios de celdas. Solo local: la ruta nunca se exporta. */
  workbooks: CollabWorkbook[]
  /** Carpetas elegidas. Solo local: viaja el alias, nunca la ruta. */
  folders: CollabFolder[]
  /** Dominios donde la extensión del navegador puede informar. */
  sites: string[]
  /** Código secreto del puente con la extensión ('' hasta que se genere). Solo local. */
  bridgeToken: string
}

export function defaultConfig(): CollabConfig {
  return { consentAccepted: false, alias: '', allowlist: [], allowAll: false, kit: null, knownApps: [], workbooks: [], folders: [], sites: [], bridgeToken: '' }
}

/** Carpetas válidas: rutas absolutas sin repetir, con alias corto y único, hasta el máximo. */
export function cleanFolders(x: unknown): CollabFolder[] {
  if (!Array.isArray(x)) return []
  const out: CollabFolder[] = []
  for (const f of x) {
    if (!isObj(f) || typeof f.path !== 'string' || !f.path.trim() || out.some((o) => o.path === f.path)) continue
    let alias = cleanLabel(f.alias, 40) ?? basename(f.path.replace(/\\/g, '/')) ?? 'Carpeta'
    alias = alias.replace(/\//g, '-') || 'Carpeta'
    let n = 2
    const base = alias
    while (out.some((o) => o.alias === alias)) alias = `${base} ${n++}`
    out.push({ path: f.path, alias })
    if (out.length >= MAX_FOLDERS) break
  }
  return out
}

/** Dominios válidos sin repetir, hasta el máximo. Acepta "https://sitio.com/ruta" y se queda con el host. */
export function cleanSites(x: unknown): string[] {
  if (!Array.isArray(x)) return []
  const out: string[] = []
  for (const s of x) {
    if (typeof s !== 'string') continue
    let host = s.trim()
    try {
      if (/^[a-z]+:\/\//i.test(host)) host = new URL(host).hostname
    } catch {
      continue
    }
    const d = cleanDomain(host.split('/')[0].split(':')[0])
    if (d && !out.includes(d)) out.push(d)
    if (out.length >= MAX_SITES) break
  }
  return out
}

/** Lista de libros válida: rutas .xlsx sin repetir, con su nombre de archivo, hasta el máximo. */
export function cleanWorkbooks(x: unknown): CollabWorkbook[] {
  if (!Array.isArray(x)) return []
  const seen = new Set<string>()
  const out: CollabWorkbook[] = []
  for (const w of x) {
    const path = typeof w === 'string' ? w : isObj(w) && typeof w.path === 'string' ? w.path : ''
    if (!path || !/\.xlsx$/i.test(path) || seen.has(path)) continue
    seen.add(path)
    out.push({ path, name: basename(path.replace(/\\/g, '/')) })
    if (out.length >= MAX_WORKBOOKS) break
  }
  return out
}

/** Copia de una grabación con solo los campos del contrato .radarcap (nada local: lotes excluidos, rutas, marcas). */
export function exportableRecording(r: Recording): Recording {
  const out: Recording = {
    id: r.id,
    kind: r.kind,
    ...(r.projectId !== undefined ? { projectId: r.projectId } : {}),
    processId: r.processId,
    processName: r.processName,
    caseId: r.caseId,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    steps: r.steps,
    segments: r.segments,
    notes: r.notes
  }
  if (Array.isArray(r.cellWorkbooks) && r.cellWorkbooks.length) {
    out.cellWorkbooks = r.cellWorkbooks
      .filter((w) => w && isId(w.id) && typeof w.name === 'string')
      .map((w) => ({ id: w.id, name: basename(w.name.replace(/\\/g, '/')) }))
    out.cellBatches = exportableBatches(r.cellBatches)
  }
  // Evidencia: solo los campos del contrato y sin los eventos excluidos.
  const ev = sanitizeEvidence(r.evidence)
  if (ev && ev.evidence.sources.length) out.evidence = ev.evidence
  return out
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

/** Valida el contenido de un .radarkit. Lanza Error con mensaje en español. */
export function parseKit(text: string): Kit {
  let raw: unknown
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new Error('El archivo no es un kit válido: no se pudo leer su contenido.')
  }
  if (!isObj(raw) || raw.format !== 'radarkit') {
    throw new Error('Este archivo no es un kit de Radar de Procesos (.radarkit).')
  }
  if (raw.version !== 1) {
    throw new Error('Este kit es de una versión que esta aplicación no entiende. Pedile a la agencia uno nuevo o actualizá Radar de Procesos.')
  }
  if (typeof raw.projectId !== 'string' || typeof raw.projectName !== 'string') {
    throw new Error('El kit está incompleto: falta el nombre o el identificador del proyecto.')
  }
  if (!Array.isArray(raw.processes)) {
    throw new Error('El kit está incompleto: falta la lista de procesos.')
  }
  const processes: KitProcess[] = raw.processes.map((p, i) => {
    if (!isObj(p) || typeof p.id !== 'string' || typeof p.name !== 'string') {
      throw new Error(`El kit está incompleto: el proceso número ${i + 1} no tiene nombre o identificador.`)
    }
    const steps = Array.isArray(p.steps) ? p.steps.filter((x): x is string => typeof x === 'string') : []
    return { id: p.id, name: p.name, steps }
  })
  const suggestedApps = Array.isArray(raw.suggestedApps) ? raw.suggestedApps.filter((x): x is string => typeof x === 'string') : []
  return {
    format: 'radarkit',
    version: 1,
    projectId: raw.projectId,
    projectName: raw.projectName,
    client: typeof raw.client === 'string' ? raw.client : '',
    processes,
    suggestedApps
  }
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const RENAME_TRIES = 5
const RENAME_WAIT_MS = 40

function sleepSync(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    /* sin espera: se reintenta igual */
  }
}

/**
 * Escribe en un temporal y lo renombra. En Windows un antivirus o el indexador pueden tener tomado el
 * temporal un instante (EPERM/EBUSY/EACCES): se reintenta unas veces. Si falla del todo, borra el temporal y lanza.
 */
export function writeAtomic(path: string, data: unknown, rename: (from: string, to: string) => void = renameSync): void {
  const tmp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
    for (let i = 1; ; i++) {
      try {
        rename(tmp, path)
        return
      } catch (e) {
        const code = (e as NodeJS.ErrnoException | null)?.code
        if (i >= RENAME_TRIES || !code || !RETRY_CODES.has(code)) throw e
        sleepSync(RENAME_WAIT_MS * i)
      }
    }
  } catch (e) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* nada */
    }
    throw e
  }
}

export function summarize(r: Recording): RecordingSummary {
  const totals = new Map<string, number>()
  let active = 0
  for (const g of r.segments) {
    totals.set(g.app, (totals.get(g.app) ?? 0) + g.activeSeconds)
    active += g.activeSeconds
  }
  const apps = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([a]) => a)
  return {
    id: r.id,
    kind: r.kind,
    processName: r.processName,
    caseId: r.caseId,
    startedAt: r.startedAt,
    endedAt: r.endedAt,
    activeSeconds: active,
    nSteps: r.steps.length,
    apps
  }
}

export interface Store {
  loadConfig(): CollabConfig
  saveConfig(c: CollabConfig): void
  saveRecording(r: Recording): void
  listRecordings(): Recording[]
  getRecording(id: string): Recording
  deleteRecording(id: string): void
  summaries(): RecordingSummary[]
  buildCaptureFile(ids: string[], alias: string, os: string): CaptureFile
  /** Marca o desmarca un lote de cambios en planillas para que no se exporte. */
  setBatchExcluded(recordingId: string, batchId: string, excluded: boolean): Recording
  saveActive(state: EngineState): void
  loadActive(): EngineState | null
  clearActive(): void
  /** Borra grabaciones, configuración y autoguardado. */
  clearAll(): void
  /** Excluye (o vuelve a incluir) un evento de evidencia para que no se exporte. */
  setEvidenceExcluded(recordingId: string, eventId: string, excluded: boolean): Recording
  /** Guarda los bytes de una imagen de una grabación (en curso o terminada), separados de los metadatos. */
  saveImage(recordingId: string, imageId: string, bytes: Uint8Array): void
  /** Bytes de una imagen, o null si no está. */
  readImage(recordingId: string, imageId: string): Uint8Array | null
  /** Borra la imagen del equipo y excluye su evento. */
  deleteImage(recordingId: string, imageId: string): Recording
  /** Borra todas las imágenes de una grabación (descartada o eliminada). */
  clearImages(recordingId: string): void
}

export function createStore(dir: string, now: () => Date = () => new Date()): Store {
  const recDir = join(dir, 'recordings')
  const imgDir = join(dir, 'images')
  const configPath = join(dir, 'config.json')
  const activePath = join(dir, 'active.json')
  const imgFolder = (recId: string): string => {
    if (!ID_RE.test(recId)) throw new Error('No se encontró esa grabación.')
    return join(imgDir, recId)
  }
  const imgPath = (recId: string, imageId: string): string => {
    if (!isEvidenceId(imageId)) throw new Error('No se encontró esa imagen.')
    return join(imgFolder(recId), `${imageId}.jpg`)
  }
  const readImage = (recId: string, imageId: string): Uint8Array | null => {
    try {
      const p = imgPath(recId, imageId)
      if (statSync(p).size > MAX_IMAGE_BYTES) return null
      return readFileSync(p)
    } catch {
      return null
    }
  }

  const ensure = () => {
    mkdirSync(recDir, { recursive: true })
  }
  const recPath = (id: string) => {
    if (!ID_RE.test(id)) throw new Error('No se encontró esa grabación.')
    return join(recDir, `${id}.json`)
  }

  function listRecordings(): Recording[] {
    if (!existsSync(recDir)) return []
    const out: Recording[] = []
    for (const f of readdirSync(recDir)) {
      if (!f.endsWith('.json')) continue
      const r = readJson<Recording>(join(recDir, f))
      if (r && typeof r.id === 'string' && Array.isArray(r.segments)) out.push(r)
    }
    return out
  }

  return {
    loadConfig() {
      const c = readJson<Partial<CollabConfig>>(configPath)
      const d = defaultConfig()
      if (!c || !isObj(c)) return d
      const strs = (x: unknown) => (Array.isArray(x) ? x.filter((v): v is string => typeof v === 'string') : [])
      let kit: Kit | null = null
      if (c.kit) {
        try {
          kit = parseKit(JSON.stringify(c.kit))
        } catch {
          kit = null
        }
      }
      return {
        consentAccepted: c.consentAccepted === true,
        alias: typeof c.alias === 'string' ? c.alias : '',
        allowlist: strs(c.allowlist),
        allowAll: c.allowAll === true,
        kit,
        knownApps: strs(c.knownApps),
        workbooks: cleanWorkbooks(c.workbooks),
        folders: cleanFolders(c.folders),
        sites: cleanSites(c.sites),
        bridgeToken: typeof c.bridgeToken === 'string' && /^[A-Za-z0-9]{16,64}$/.test(c.bridgeToken) ? c.bridgeToken : ''
      }
    },

    saveConfig(c) {
      mkdirSync(dir, { recursive: true })
      writeAtomic(configPath, c)
    },

    saveRecording(r) {
      ensure()
      writeAtomic(recPath(r.id), r)
    },

    listRecordings,

    getRecording(id) {
      const p = recPath(id)
      const r = readJson<Recording>(p)
      if (!r) throw new Error('No se encontró esa grabación.')
      return r
    },

    deleteRecording(id) {
      rmSync(recPath(id), { force: true })
      rmSync(imgFolder(id), { recursive: true, force: true })
    },

    summaries() {
      return listRecordings()
        .map(summarize)
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    },

    buildCaptureFile(ids, alias, os) {
      if (!ids.length) throw new Error('Elegí al menos una grabación para exportar.')
      const recordings: Recording[] = []
      for (const id of ids) {
        if (!ID_RE.test(id)) continue
        const r = readJson<Recording>(join(recDir, `${id}.json`))
        if (r) recordings.push(r)
      }
      if (!recordings.length) throw new Error('No se encontraron las grabaciones elegidas.')
      // Solo viajan los campos del contrato: nada de knownApps, rutas de libros, lotes excluidos ni otros datos locales.
      const out = recordings.map(exportableRecording)
      // Imágenes revisadas: separadas de los metadatos, unidas por id. Las excluidas o borradas no viajan.
      const images: CaptureImage[] = []
      for (const r of out) {
        for (const imageId of exportableImageIds(r.evidence)) {
          const bytes = readImage(r.id, imageId)
          if (bytes) images.push({ id: imageId, recordingId: r.id, mime: 'image/jpeg', data: Buffer.from(bytes).toString('base64') })
        }
      }
      const file: CaptureFile = { format: 'radarcap', version: 1, collaborator: alias, os, exportedAt: now().toISOString(), recordings: out }
      if (images.length) file.images = images
      return file
    },

    setEvidenceExcluded(recordingId, eventId, excluded) {
      const p = recPath(recordingId)
      const r = readJson<Recording>(p)
      if (!r) throw new Error('No se encontró esa grabación.')
      const e = (r.evidence?.events ?? []).find((x) => x.id === eventId)
      if (!e) throw new Error('No se encontró ese evento.')
      if (excluded) e.excluded = true
      else delete e.excluded
      writeAtomic(p, r)
      return r
    },

    saveImage(recordingId, imageId, bytes) {
      if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error('La imagen es demasiado grande.')
      const folder = imgFolder(recordingId)
      mkdirSync(folder, { recursive: true })
      const p = imgPath(recordingId, imageId)
      const tmp = `${p}.${process.pid}.tmp`
      writeFileSync(tmp, bytes)
      renameSync(tmp, p)
    },

    readImage,

    deleteImage(recordingId, imageId) {
      const p = recPath(recordingId)
      const r = readJson<Recording>(p)
      if (!r) throw new Error('No se encontró esa grabación.')
      rmSync(imgPath(recordingId, imageId), { force: true })
      for (const e of r.evidence?.events ?? []) if (e.kind === 'imagen' && e.imageId === imageId) e.excluded = true
      writeAtomic(p, r)
      return r
    },

    clearImages(recordingId) {
      rmSync(imgFolder(recordingId), { recursive: true, force: true })
    },

    setBatchExcluded(recordingId, batchId, excluded) {
      const p = recPath(recordingId)
      const r = readJson<Recording>(p)
      if (!r) throw new Error('No se encontró esa grabación.')
      const b = (r.cellBatches ?? []).find((x) => x.id === batchId)
      if (!b) throw new Error('No se encontró ese grupo de cambios.')
      if (excluded) b.excluded = true
      else delete b.excluded
      writeAtomic(p, r)
      return r
    },

    saveActive(state) {
      mkdirSync(dir, { recursive: true })
      writeAtomic(activePath, state)
    },

    loadActive() {
      const a = readJson<EngineState>(activePath)
      return a && typeof a.id === 'string' && typeof a.startedAt === 'string' ? a : null
    },

    clearActive() {
      rmSync(activePath, { force: true })
    },

    clearAll() {
      rmSync(recDir, { recursive: true, force: true })
      rmSync(imgDir, { recursive: true, force: true })
      rmSync(configPath, { force: true })
      rmSync(activePath, { force: true })
      if (existsSync(dir)) {
        for (const f of readdirSync(dir)) if (f.endsWith('.tmp')) rmSync(join(dir, f), { force: true })
      }
    }
  }
}
