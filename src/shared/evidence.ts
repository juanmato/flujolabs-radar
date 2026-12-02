// Evidencia opcional de una grabación: archivos de carpetas elegidas, programas, imágenes de una ventana elegida,
// acciones y solicitudes informadas por la extensión del navegador en sitios elegidos, y Drive.
// Puro: lo usan la captura (proceso principal), el importador (core) y la interfaz.
// Nunca lleva contenido: ni texto escrito, ni valores, ni títulos de ventanas, ni URLs completas, ni rutas absolutas.

/** Versión del bloque `evidence` de una grabación. */
export const EVIDENCE_VERSION = 1

export type EvidenceOrigin = 'carpeta' | 'programa' | 'imagen' | 'navegador' | 'teclado' | 'google_drive'

export const ORIGIN_LABELS: Record<EvidenceOrigin, string> = {
  carpeta: 'Carpetas elegidas',
  programa: 'Programas abiertos',
  imagen: 'Imágenes de una ventana elegida',
  navegador: 'Solicitudes del navegador (sitios elegidos)',
  teclado: 'Acciones en sitios elegidos',
  google_drive: 'Google Drive'
}

/** Drive se habilita cuando haya un documento de prueba autorizado; hasta entonces solo hay contrato y fixtures. */
export const GOOGLE_DRIVE_ENABLED = false

// ---------- Límites ----------

export const MAX_EVENTS_PER_RECORDING = 5000
export const MAX_IMAGES_PER_RECORDING = 60
/** Bytes de una imagen ya comprimida (JPEG). */
export const MAX_IMAGE_BYTES = 600 * 1024
/** Largo máximo del texto base64 de una imagen: se compara ANTES de decodificar. */
export const MAX_IMAGE_BASE64 = Math.ceil(MAX_IMAGE_BYTES / 3) * 4
export const MAX_IMAGE_SIDE = 2400
export const MAX_FOLDERS = 5
export const MAX_FOLDER_ENTRIES = 5000
export const MAX_FOLDER_DEPTH = 3
export const MAX_SITES = 20
export const MAX_PATH = 260
export const MAX_LABEL = 80
const MAX_ID = 100
const ID_RE = /^[A-Za-z0-9_-]{1,100}$/

// ---------- Tipos ----------

/** alta, modificacion, baja: cambio de un archivo; renombre y movido conservan el nombre anterior; guardado: Excel u otro programa reemplazó el archivo por un temporal (un guardado lógico). */
export type FileAction = 'alta' | 'modificacion' | 'guardado' | 'renombre' | 'movido' | 'baja'
export type ProgramAction = 'ya_abierto' | 'abierto' | 'cerrado'
export type KeyAction = 'pegar' | 'copiar' | 'cortar' | 'deshacer' | 'rehacer' | 'guardar' | 'escritura'
export type RequestError = 'red' | 'cancelada' | 'tiempo' | 'bloqueada' | 'otro'
export type DriveAction = 'crear' | 'editar' | 'renombrar' | 'mover' | 'borrar' | 'restaurar' | 'comentar'
export type GapReason = 'sin_permiso' | 'desconectado' | 'no_disponible' | 'fuera_de_alcance' | 'limite'
export type SourceState = 'activo' | 'apagado' | 'no_disponible' | 'sin_permiso' | 'desconectado'

interface Base {
  id: string
  /** Hora en que Radar observó (o recibió) el hecho. */
  observedAt: string
  /** Paso de la tarea marcado en ese momento (null si no había). */
  step: string | null
  /** Solo local: el colaborador lo excluyó y no se exporta. */
  excluded?: boolean
}

export interface FileEvent extends Base {
  origin: 'carpeta'
  kind: 'archivo'
  action: FileAction
  /** Alias de la carpeta elegida (nunca su ruta). */
  folder: string
  /** Ruta relativa a la carpeta, con barras '/'. */
  path: string
  fromFolder?: string
  fromPath?: string
}

export interface ProgramEvent extends Base {
  origin: 'programa'
  kind: 'programa'
  action: ProgramAction
  app: string
}

export interface ImageEvent extends Base {
  origin: 'imagen'
  kind: 'imagen'
  imageId: string
  /** Nombre que el colaborador le dio a la ventana elegida (nunca el título real). */
  window: string
  trigger: 'boton' | 'paso'
  mime: 'image/jpeg'
  width: number
  height: number
  bytes: number
}

export interface RequestEvent extends Base {
  origin: 'navegador'
  kind: 'solicitud'
  domain: string
  method: string
  status: number | null
  error: RequestError | null
  /** Duración promedio en milisegundos de las solicitudes agrupadas. */
  durationMs: number
  /** Solicitudes iguales (dominio, método, estado, error) agrupadas en este evento. */
  count: number
  /** Última solicitud del grupo. */
  lastAt: string
  /** La pestaña no estaba adelante o la pidió la página sin un gesto: solicitud de fondo. */
  background: boolean
}

export interface KeyEvent extends Base {
  origin: 'teclado'
  kind: 'accion'
  action: KeyAction
  /** Superficie integrada donde ocurrió: dominio del sitio elegido. */
  surface: string
  /** Acciones agrupadas (en escritura: cantidad de ediciones, nunca el texto). */
  count: number
  lastAt: string
}

export interface DriveEvent extends Base {
  origin: 'google_drive'
  kind: 'drive'
  action: DriveAction
  documentId: string
  document: string
  /** accion_observada: la informa la API; diferencia_neta: surge de comparar revisiones; hueco: no se puede saber. */
  attribution: 'accion_observada' | 'diferencia_neta' | 'hueco'
}

export interface GapEvent extends Base {
  kind: 'hueco'
  origin: EvidenceOrigin
  reason: GapReason
  endedAt: string | null
}

export type EvidenceEvent = FileEvent | ProgramEvent | ImageEvent | RequestEvent | KeyEvent | DriveEvent | GapEvent

export interface EvidenceSource {
  origin: EvidenceOrigin
  state: SourceState
  /** Detalle legible (cobertura, motivo). */
  detail?: string
}

/** Bloque opcional y versionado de una grabación. */
export interface RecordingEvidence {
  version: 1
  sources: EvidenceSource[]
  events: EvidenceEvent[]
}

/** Imagen exportada: separada de los metadatos y unida por identificador. */
export interface CaptureImage {
  id: string
  recordingId: string
  mime: 'image/jpeg'
  data: string
}

// ---------- Validación ----------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isIso = (x: unknown): x is string => typeof x === 'string' && x.length <= 40 && Number.isFinite(Date.parse(x))
export const isEvidenceId = (x: unknown): x is string => typeof x === 'string' && x.length <= MAX_ID && ID_RE.test(x)
const iso = (x: string): string => new Date(x).toISOString()
const int = (x: unknown, min: number, max: number): number | null => (typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : null)

/** Texto corto sin caracteres de control. */
export function cleanLabel(x: unknown, max = MAX_LABEL): string | null {
  if (typeof x !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const s = x.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  return s && s.length <= max ? s : null
}

/** Ruta relativa segura: sin unidad, sin raíz, sin '..', con '/'. null si no lo es. */
export function cleanRelativePath(x: unknown): string | null {
  if (typeof x !== 'string') return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(x)) return null
  const s = x.replace(/\\/g, '/')
  if (!s || s.length > MAX_PATH || s.startsWith('/') || /^[A-Za-z]:/.test(s) || s.includes('//')) return null
  const parts = s.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  return s
}

/** Nombre de host en minúsculas, sin puerto, usuario ni ruta. null si no es un host. */
export function cleanDomain(x: unknown): string | null {
  if (typeof x !== 'string') return null
  const s = x.trim().toLowerCase().replace(/\.$/, '')
  if (!s || s.length > 253) return null
  if (!/^[a-z0-9.-]+$/.test(s) || s.startsWith('.') || s.startsWith('-') || s.includes('..')) return null
  return s
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
export const cleanMethod = (x: unknown): string => (typeof x === 'string' && METHODS.has(x.toUpperCase()) ? x.toUpperCase() : 'OTRO')

const FILE_ACTIONS: FileAction[] = ['alta', 'modificacion', 'guardado', 'renombre', 'movido', 'baja']
const PROGRAM_ACTIONS: ProgramAction[] = ['ya_abierto', 'abierto', 'cerrado']
const KEY_ACTIONS: KeyAction[] = ['pegar', 'copiar', 'cortar', 'deshacer', 'rehacer', 'guardar', 'escritura']
const REQUEST_ERRORS: RequestError[] = ['red', 'cancelada', 'tiempo', 'bloqueada', 'otro']
const DRIVE_ACTIONS: DriveAction[] = ['crear', 'editar', 'renombrar', 'mover', 'borrar', 'restaurar', 'comentar']
const GAP_REASONS: GapReason[] = ['sin_permiso', 'desconectado', 'no_disponible', 'fuera_de_alcance', 'limite']
const ORIGINS: EvidenceOrigin[] = ['carpeta', 'programa', 'imagen', 'navegador', 'teclado', 'google_drive']
const STATES: SourceState[] = ['activo', 'apagado', 'no_disponible', 'sin_permiso', 'desconectado']
const has = <T extends string>(list: readonly T[], x: unknown): x is T => typeof x === 'string' && (list as readonly string[]).includes(x)

/**
 * Valida un evento recibido (de un .radarcap o del almacenamiento local) y devuelve una copia con solo los campos del
 * contrato. Devuelve el motivo si no es válido.
 */
export function sanitizeEvidenceEvent(raw: unknown): EvidenceEvent | string {
  if (!isObj(raw)) return 'no es un evento'
  if (!isEvidenceId(raw.id)) return 'sin identificador válido'
  if (!isIso(raw.observedAt)) return 'sin hora de observación'
  if (!has(ORIGINS, raw.origin)) return 'origen desconocido'
  const step = raw.step == null ? null : cleanLabel(raw.step, 120)
  const base = { id: raw.id, observedAt: iso(raw.observedAt), step }
  switch (raw.kind) {
    case 'archivo': {
      if (raw.origin !== 'carpeta') return 'origen incoherente'
      if (!has(FILE_ACTIONS, raw.action)) return 'acción de archivo desconocida'
      const folder = cleanLabel(raw.folder)
      const path = cleanRelativePath(raw.path)
      if (!folder || !path) return 'carpeta o ruta inválida'
      const ev: FileEvent = { ...base, origin: 'carpeta', kind: 'archivo', action: raw.action, folder, path }
      if (raw.action === 'renombre' || raw.action === 'movido') {
        const fromFolder = cleanLabel(raw.fromFolder)
        const fromPath = cleanRelativePath(raw.fromPath)
        if (!fromFolder || !fromPath) return 'falta el nombre anterior'
        ev.fromFolder = fromFolder
        ev.fromPath = fromPath
      }
      return ev
    }
    case 'programa': {
      if (raw.origin !== 'programa') return 'origen incoherente'
      if (!has(PROGRAM_ACTIONS, raw.action)) return 'acción de programa desconocida'
      const app = cleanLabel(raw.app)
      if (!app) return 'programa sin nombre'
      return { ...base, origin: 'programa', kind: 'programa', action: raw.action, app }
    }
    case 'imagen': {
      if (raw.origin !== 'imagen') return 'origen incoherente'
      if (!isEvidenceId(raw.imageId)) return 'imagen sin identificador'
      const window = cleanLabel(raw.window)
      const width = int(raw.width, 1, MAX_IMAGE_SIDE)
      const height = int(raw.height, 1, MAX_IMAGE_SIDE)
      const bytes = int(raw.bytes, 1, MAX_IMAGE_BYTES)
      if (!window || !width || !height || !bytes) return 'imagen con datos inválidos'
      if (raw.mime !== 'image/jpeg') return 'formato de imagen no admitido'
      return { ...base, origin: 'imagen', kind: 'imagen', imageId: raw.imageId, window, trigger: raw.trigger === 'paso' ? 'paso' : 'boton', mime: 'image/jpeg', width, height, bytes }
    }
    case 'solicitud': {
      if (raw.origin !== 'navegador') return 'origen incoherente'
      const domain = cleanDomain(raw.domain)
      if (!domain) return 'dominio inválido'
      const status = raw.status == null ? null : int(raw.status, 100, 599)
      if (raw.status != null && status == null) return 'estado inválido'
      const error = raw.error == null ? null : has(REQUEST_ERRORS, raw.error) ? raw.error : 'otro'
      const durationMs = int(raw.durationMs, 0, 3_600_000)
      const count = int(raw.count, 1, 1_000_000)
      if (durationMs == null || !count || !isIso(raw.lastAt)) return 'solicitud con datos inválidos'
      return { ...base, origin: 'navegador', kind: 'solicitud', domain, method: cleanMethod(raw.method), status, error, durationMs, count, lastAt: iso(raw.lastAt), background: raw.background === true }
    }
    case 'accion': {
      if (raw.origin !== 'teclado') return 'origen incoherente'
      if (!has(KEY_ACTIONS, raw.action)) return 'acción desconocida'
      const surface = cleanDomain(raw.surface)
      const count = int(raw.count, 1, 1_000_000)
      if (!surface || !count || !isIso(raw.lastAt)) return 'acción con datos inválidos'
      return { ...base, origin: 'teclado', kind: 'accion', action: raw.action, surface, count, lastAt: iso(raw.lastAt) }
    }
    case 'drive': {
      if (raw.origin !== 'google_drive') return 'origen incoherente'
      if (!has(DRIVE_ACTIONS, raw.action)) return 'acción de Drive desconocida'
      if (typeof raw.documentId !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/.test(raw.documentId)) return 'falta el identificador del documento'
      const document = cleanLabel(raw.document, 200)
      const attribution = raw.attribution === 'diferencia_neta' || raw.attribution === 'hueco' ? raw.attribution : raw.attribution === 'accion_observada' ? 'accion_observada' : null
      if (!document || !attribution) return 'evento de Drive inválido'
      return { ...base, origin: 'google_drive', kind: 'drive', action: raw.action, documentId: raw.documentId, document, attribution }
    }
    case 'hueco': {
      const endedAt = raw.endedAt == null ? null : isIso(raw.endedAt) ? iso(raw.endedAt) : null
      return { ...base, origin: raw.origin, kind: 'hueco', reason: has(GAP_REASONS, raw.reason) ? raw.reason : 'no_disponible', endedAt }
    }
    default:
      return 'tipo de evento desconocido'
  }
}

export function sanitizeSources(raw: unknown): EvidenceSource[] {
  if (!Array.isArray(raw)) return []
  const out: EvidenceSource[] = []
  for (const s of raw.slice(0, ORIGINS.length * 2)) {
    if (!isObj(s) || !has(ORIGINS, s.origin) || !has(STATES, s.state)) continue
    if (out.some((o) => o.origin === s.origin)) continue
    const detail = cleanLabel(s.detail, 300)
    out.push(detail ? { origin: s.origin, state: s.state, detail } : { origin: s.origin, state: s.state })
  }
  return out
}

/**
 * Bloque de evidencia válido o null. Ignora (y cuenta) los eventos inválidos o por encima del máximo.
 * `keepExcluded`: el almacenamiento local conserva la marca; la exportación los quita.
 */
export function sanitizeEvidence(raw: unknown, opts: { keepExcluded?: boolean } = {}): { evidence: RecordingEvidence; invalid: number; overLimit: number } | null {
  if (!isObj(raw) || raw.version !== EVIDENCE_VERSION) return null
  const list = Array.isArray(raw.events) ? raw.events : []
  const events: EvidenceEvent[] = []
  const seen = new Set<string>()
  let invalid = 0
  for (const r of list.slice(0, MAX_EVENTS_PER_RECORDING)) {
    if (isObj(r) && r.excluded === true && !opts.keepExcluded) continue
    const e = sanitizeEvidenceEvent(r)
    if (typeof e === 'string' || seen.has(e.id)) {
      invalid++
      continue
    }
    seen.add(e.id)
    if (opts.keepExcluded && isObj(r) && r.excluded === true) e.excluded = true
    events.push(e)
  }
  return { evidence: { version: 1, sources: sanitizeSources(raw.sources), events }, invalid, overLimit: Math.max(0, list.length - MAX_EVENTS_PER_RECORDING) }
}

/** Ids de las imágenes que viajan con una grabación exportada (sin las excluidas). */
export function exportableImageIds(ev: RecordingEvidence | null | undefined): string[] {
  if (!ev) return []
  return ev.events.filter((e): e is ImageEvent => e.kind === 'imagen' && !e.excluded).slice(0, MAX_IMAGES_PER_RECORDING).map((e) => e.imageId)
}

/** Comprueba que el texto base64 tenga un tamaño admitido ANTES de decodificarlo, y que el resultado sea un JPEG. */
export function decodeImageData(data: unknown): Uint8Array | string {
  if (typeof data !== 'string') return 'sin datos'
  if (data.length > MAX_IMAGE_BASE64) return 'imagen demasiado grande'
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return 'datos de imagen inválidos'
  const bin = atob(data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  if (bytes.byteLength > MAX_IMAGE_BYTES || bytes.byteLength < 4) return 'imagen demasiado grande'
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return 'no es una imagen JPEG'
  return bytes
}

// ---------- Textos ----------

export const FILE_ACTION_LABELS: Record<FileAction, string> = {
  alta: 'Archivo nuevo',
  modificacion: 'Archivo modificado',
  guardado: 'Guardado (reemplazo del archivo)',
  renombre: 'Renombrado',
  movido: 'Movido de carpeta',
  baja: 'Archivo borrado'
}
export const PROGRAM_ACTION_LABELS: Record<ProgramAction, string> = { ya_abierto: 'Ya estaba abierto', abierto: 'Se abrió', cerrado: 'Se cerró' }
export const KEY_ACTION_LABELS: Record<KeyAction, string> = {
  pegar: 'Pegar',
  copiar: 'Copiar',
  cortar: 'Cortar',
  deshacer: 'Deshacer',
  rehacer: 'Rehacer',
  guardar: 'Guardar',
  escritura: 'Escritura (sin texto)'
}
export const DRIVE_ACTION_LABELS: Record<DriveAction, string> = {
  crear: 'Creó',
  editar: 'Editó',
  renombrar: 'Renombró',
  mover: 'Movió',
  borrar: 'Borró',
  restaurar: 'Restauró',
  comentar: 'Comentó'
}
export const GAP_LABELS: Record<GapReason, string> = {
  sin_permiso: 'sin permiso',
  desconectado: 'desconectado',
  no_disponible: 'no disponible en este equipo',
  fuera_de_alcance: 'la ventana o el destino quedó fuera de alcance',
  limite: 'se alcanzó el máximo de la grabación'
}
export const REQUEST_ERROR_LABELS: Record<RequestError, string> = { red: 'error de red', cancelada: 'cancelada', tiempo: 'tiempo agotado', bloqueada: 'bloqueada', otro: 'error' }

/** Una línea legible del evento (para listas del colaborador y del analista). */
export function describeEvidence(e: EvidenceEvent): string {
  switch (e.kind) {
    case 'archivo':
      return e.action === 'renombre' || e.action === 'movido'
        ? `${FILE_ACTION_LABELS[e.action]}: ${e.fromFolder}/${e.fromPath} → ${e.folder}/${e.path}`
        : `${FILE_ACTION_LABELS[e.action]}: ${e.folder}/${e.path}`
    case 'programa':
      return `${e.app}: ${PROGRAM_ACTION_LABELS[e.action].toLowerCase()}`
    case 'imagen':
      return `Imagen de «${e.window}» (${e.width}×${e.height})`
    case 'solicitud':
      return `${e.method} ${e.domain} · ${e.error ? REQUEST_ERROR_LABELS[e.error] : e.status ?? 'sin estado'} · ${e.durationMs} ms${e.count > 1 ? ` · ×${e.count}` : ''}${e.background ? ' · de fondo' : ''}`
    case 'accion':
      return `${KEY_ACTION_LABELS[e.action]} en ${e.surface}${e.count > 1 ? ` · ×${e.count}` : ''}`
    case 'drive':
      return `${DRIVE_ACTION_LABELS[e.action]} «${e.document}»${e.attribution === 'diferencia_neta' ? ' (diferencia entre revisiones)' : e.attribution === 'hueco' ? ' (sin detalle)' : ''}`
    case 'hueco':
      return `Hueco en ${ORIGIN_LABELS[e.origin].toLowerCase()}: ${GAP_LABELS[e.reason]}`
  }
}
