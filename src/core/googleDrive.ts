// Google Drive y Google Sheets: mapeadores puros de respuestas de las APIs públicas al contrato de evidencia.
// Sin red ni cuentas: recibe respuestas ya obtenidas (hoy solo fixtures ficticias) y devuelve eventos y lotes
// válidos para `sanitizeEvidenceEvent` y `sanitizeCellBatch`. Los orígenes siguen deshabilitados
// (`GOOGLE_DRIVE_ENABLED` y `GOOGLE_SHEETS_ENABLED` en false) hasta probarlos con un documento autorizado.
//
// Qué nunca sale de acá: actores (personas, correos, apps), contenido o destinatarios de comentarios, títulos
// anteriores o nuevos de un renombre, carpetas de un movimiento, permisos, valores ni fórmulas de celdas.
import type { CellBatch, CellChange, CellChangeClass, SheetCellChanges, SheetOperation } from '@shared/types'
import { MAX_EVENTS_PER_RECORDING, sanitizeEvidenceEvent, type DriveAction, type DriveEvent } from '@shared/evidence'
import {
  MAX_CHANGES_PER_BATCH,
  MAX_COL,
  MAX_OPERATIONS_PER_BATCH,
  MAX_ROW,
  MAX_SHEETS_PER_BATCH,
  MAX_SHEET_NAME,
  MAX_WORKBOOK_CELLS,
  MAX_WORKBOOK_NAME,
  compareA1,
  nameToCol,
  parseA1,
  sanitizeCellBatch,
  toA1
} from '@shared/cells'

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const DOC_ID_RE = /^[A-Za-z0-9_-]{10,100}$/
const isIso = (x: unknown): x is string => typeof x === 'string' && x.length <= 40 && Number.isFinite(Date.parse(x))

// ---------- Drive Activity API v2 (activity:query) ----------

export interface DriveActivityOptions {
  /** Documentos que el colaborador eligió observar; las actividades de otros se ignoran. */
  documentIds: string[]
  /** Título elegido de cada documento (el único nombre que se guarda, aunque la API informe otro). */
  titles: Record<string, string>
  /** Identificador nuevo para cada evento (caracteres A-Z, a-z, 0-9, _ y -). */
  newId(): string
  /** Paso de la tarea marcado a esa hora (null si no había). */
  step?: (iso: string) => string | null
}

/**
 * Detalles de `primaryActionDetail` que se traducen a una acción. Los demás (permissionChange, dlpChange, reference,
 * settingsChange, appliedLabelChange) no se emiten: o tocan permisos y personas, o no describen trabajo sobre el documento.
 */
const ACTION_MAP: [key: string, action: DriveAction][] = [
  ['create', 'crear'],
  ['edit', 'editar'],
  ['rename', 'renombrar'],
  ['move', 'mover'],
  ['delete', 'borrar'],
  ['restore', 'restaurar'],
  ['comment', 'comentar']
]

function actionOf(detail: unknown): DriveAction | null {
  if (!isObj(detail)) return null
  for (const [key, action] of ACTION_MAP) if (key in detail) return action
  return null
}

/** Hora de la actividad: `timestamp` o, si es un tramo consolidado, el final de `timeRange`. */
function timeOf(activity: Record<string, unknown>): string | null {
  if (isIso(activity.timestamp)) return new Date(activity.timestamp).toISOString()
  const range = activity.timeRange
  if (isObj(range)) {
    if (isIso(range.endTime)) return new Date(range.endTime).toISOString()
    if (isIso(range.startTime)) return new Date(range.startTime).toISOString()
  }
  return null
}

/** "items/<id>" → id. */
function itemId(name: unknown): string | null {
  if (typeof name !== 'string' || !name.startsWith('items/')) return null
  const id = name.slice('items/'.length)
  return DOC_ID_RE.test(id) ? id : null
}

/**
 * Documentos a los que apunta una actividad. Un archivo llega en `targets[].driveItem.name`; un comentario en
 * `targets[].fileComment.parent.name` (supuesto a confirmar con una respuesta real). Las unidades compartidas
 * (`drive`, `teamDrive`) no son documentos y se ignoran.
 */
function targetIds(activity: Record<string, unknown>): string[] {
  const out: string[] = []
  const targets = Array.isArray(activity.targets) ? activity.targets : []
  for (const t of targets) {
    if (!isObj(t)) continue
    const fromItem = isObj(t.driveItem) ? itemId(t.driveItem.name) : null
    const fromComment = isObj(t.fileComment) && isObj(t.fileComment.parent) ? itemId(t.fileComment.parent.name) : null
    const id = fromItem ?? fromComment
    if (id && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * Convierte una respuesta de `activity:query` (Drive Activity API v2) en eventos de Drive. Solo los documentos
 * elegidos, una vez por actividad y documento, en orden de hora. Cada evento pasa por `sanitizeEvidenceEvent`
 * antes de devolverse: lo que no lo supere no sale.
 *
 * Límite conocido: una actividad puede reunir varias ediciones en un `timeRange`; acá cuenta como un solo «editar».
 */
export function mapDriveActivity(response: unknown, opts: DriveActivityOptions): DriveEvent[] {
  if (!isObj(response) || !Array.isArray(response.activities)) return []
  const chosen = new Set(opts.documentIds.filter((id) => DOC_ID_RE.test(id)))
  const draft: { at: string; action: DriveAction; documentId: string }[] = []
  for (const a of response.activities) {
    if (!isObj(a)) continue
    const action = actionOf(a.primaryActionDetail)
    const at = timeOf(a)
    if (!action || !at) continue
    for (const documentId of targetIds(a)) if (chosen.has(documentId)) draft.push({ at, action, documentId })
  }
  draft.sort((x, y) => x.at.localeCompare(y.at))
  const out: DriveEvent[] = []
  for (const d of draft) {
    if (out.length >= MAX_EVENTS_PER_RECORDING) break
    const raw = {
      id: opts.newId(),
      observedAt: d.at,
      step: opts.step?.(d.at) ?? null,
      origin: 'google_drive',
      kind: 'drive',
      action: d.action,
      documentId: d.documentId,
      document: opts.titles[d.documentId] ?? 'Documento sin título',
      attribution: 'accion_observada'
    }
    const clean = sanitizeEvidenceEvent(raw)
    if (typeof clean !== 'string' && clean.kind === 'drive') out.push(clean)
  }
  return out
}

// ---------- Google Sheets: diferencia neta entre dos lecturas ----------

/**
 * Contenido de una celda reducido a una huella: la lectura anterior se puede conservar entre consultas sin guardar
 * valores ni fórmulas. `f` indica si la celda tiene fórmula (para la clase `formula`).
 */
interface CellPrint {
  f: boolean
  h: string
}

export interface SheetsSnapshot {
  sheets: { sheetId: string; title: string; cells: Map<string, CellPrint> }[]
  /** Más celdas que `MAX_WORKBOOK_CELLS`: no se compara. */
  tooLarge: boolean
}

/** Huella no reversible de un texto (cyrb53). Basta para saber si una celda cambió; no permite recuperar el valor. */
function print(s: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** `userEnteredValue` (ExtendedValue) → huella; null si la celda está vacía. */
function printExtended(v: unknown): CellPrint | null {
  if (!isObj(v)) return null
  if (typeof v.formulaValue === 'string' && v.formulaValue) return { f: true, h: print(`f:${v.formulaValue}`) }
  if (typeof v.stringValue === 'string') return v.stringValue === '' ? null : { f: false, h: print(`s:${v.stringValue}`) }
  if (typeof v.numberValue === 'number') return { f: false, h: print(`n:${v.numberValue}`) }
  if (typeof v.boolValue === 'boolean') return { f: false, h: print(`b:${v.boolValue}`) }
  if (isObj(v.errorValue)) return { f: false, h: print(`e:${String(v.errorValue.type)}`) }
  return null
}

/** Valor de `values.batchGet` con `valueRenderOption=FORMULA` → huella; null si está vacía. */
function printRendered(v: unknown): CellPrint | null {
  if (v == null || v === '') return null
  if (typeof v === 'string') return v.startsWith('=') && v.length > 1 ? { f: true, h: print(`f:${v}`) } : { f: false, h: print(`s:${v}`) }
  if (typeof v === 'number') return { f: false, h: print(`n:${v}`) }
  if (typeof v === 'boolean') return { f: false, h: print(`b:${v}`) }
  return null
}

const cleanTitle = (x: unknown): string | null => {
  if (typeof x !== 'string') return null
  // eslint-disable-next-line no-control-regex
  const t = x.replace(/[\u0000-\u001f]/g, ' ').trim()
  return t && t.length <= MAX_SHEET_NAME ? t : null
}

function emptySnapshot(): SheetsSnapshot {
  return { sheets: [], tooLarge: false }
}

/** Agrega una celda (fila y columna desde 1) respetando límites; devuelve false si se pasó del máximo del libro. */
function put(snap: SheetsSnapshot, sheet: SheetsSnapshot['sheets'][number], row: number, col: number, p: CellPrint | null, budget: { cells: number }): boolean {
  if (!p) return true
  if (--budget.cells < 0) {
    snap.tooLarge = true
    return false
  }
  if (col > MAX_COL || row > MAX_ROW) {
    // Se conserva la huella con una clave interna para contar el cambio, sin dirección A1 informable.
    sheet.cells.set(`#${row}:${col}`, p)
    return true
  }
  sheet.cells.set(toA1(col, row), p)
  return true
}

/**
 * Lectura de `spreadsheets.get` con `includeGridData=true` y, idealmente,
 * `fields=sheets(properties(sheetId,title),data(startRow,startColumn,rowData.values.userEnteredValue))`.
 * Solo se mira `userEnteredValue`: es lo que trae la fórmula (`formulaValue`) y permite la clase `formula`.
 * `startRow`/`startColumn` vienen desde 0.
 */
export function readSpreadsheetGet(response: unknown): SheetsSnapshot {
  const snap = emptySnapshot()
  if (!isObj(response) || !Array.isArray(response.sheets)) return snap
  const budget = { cells: MAX_WORKBOOK_CELLS }
  for (const s of response.sheets) {
    if (!isObj(s) || !isObj(s.properties)) continue
    const gid = s.properties.sheetId
    const title = cleanTitle(s.properties.title)
    if (typeof gid !== 'number' || !Number.isInteger(gid) || gid < 0 || !title) continue
    const sheet = { sheetId: String(gid), title, cells: new Map<string, CellPrint>() }
    snap.sheets.push(sheet)
    const data = Array.isArray(s.data) ? s.data : []
    for (const grid of data) {
      if (!isObj(grid) || !Array.isArray(grid.rowData)) continue
      const r0 = typeof grid.startRow === 'number' ? grid.startRow : 0
      const c0 = typeof grid.startColumn === 'number' ? grid.startColumn : 0
      for (let r = 0; r < grid.rowData.length; r++) {
        const rd = grid.rowData[r]
        const values = isObj(rd) && Array.isArray(rd.values) ? rd.values : []
        for (let c = 0; c < values.length; c++) {
          const cell = values[c]
          if (!put(snap, sheet, r0 + r + 1, c0 + c + 1, isObj(cell) ? printExtended(cell.userEnteredValue) : null, budget)) return snap
        }
      }
    }
  }
  return snap
}

/** "'Pedidos de prueba'!B2:F40" → hoja y celda de inicio (fila y columna desde 1). */
function parseRangeStart(range: string): { title: string; row: number; col: number } | null {
  const bang = range.lastIndexOf('!')
  if (bang < 0) return null
  let title = range.slice(0, bang)
  if (title.startsWith("'") && title.endsWith("'")) title = title.slice(1, -1).replace(/''/g, "'")
  const start = range.slice(bang + 1).split(':')[0]
  const m = /^([A-Z]{1,3})(\d+)$/.exec(start)
  if (!m) return null
  return { title, row: Number(m[2]), col: nameToCol(m[1]) }
}

/**
 * Lectura de `spreadsheets.values.batchGet` con `valueRenderOption=FORMULA` y `majorDimension=ROWS`, más la lista de
 * hojas (gid y título) de `spreadsheets.get?fields=sheets.properties(sheetId,title)`: batchGet nombra la hoja por
 * título, no por gid. Con `FORMATTED_VALUE` la clase `formula` no se puede observar.
 */
export function readValuesBatchGet(response: unknown, sheetsMeta: unknown): SheetsSnapshot {
  const snap = emptySnapshot()
  const meta = isObj(sheetsMeta) && Array.isArray(sheetsMeta.sheets) ? sheetsMeta.sheets : []
  const byTitle = new Map<string, SheetsSnapshot['sheets'][number]>()
  for (const s of meta) {
    if (!isObj(s) || !isObj(s.properties)) continue
    const gid = s.properties.sheetId
    const title = cleanTitle(s.properties.title)
    if (typeof gid !== 'number' || !Number.isInteger(gid) || gid < 0 || !title) continue
    const sheet = { sheetId: String(gid), title, cells: new Map<string, CellPrint>() }
    snap.sheets.push(sheet)
    byTitle.set(title, sheet)
  }
  if (!isObj(response) || !Array.isArray(response.valueRanges)) return snap
  const budget = { cells: MAX_WORKBOOK_CELLS }
  for (const vr of response.valueRanges) {
    if (!isObj(vr) || typeof vr.range !== 'string' || !Array.isArray(vr.values)) continue
    const start = parseRangeStart(vr.range)
    const sheet = start ? byTitle.get(start.title) : undefined
    if (!start || !sheet) continue
    for (let r = 0; r < vr.values.length; r++) {
      const row = vr.values[r]
      if (!Array.isArray(row)) continue
      for (let c = 0; c < row.length; c++) {
        if (!put(snap, sheet, start.row + r, start.col + c, printRendered(row[c]), budget)) return snap
      }
    }
  }
  return snap
}

function classify(a: CellPrint | undefined, b: CellPrint | undefined): CellChangeClass | null {
  if (!a && !b) return null
  if (!a) return 'alta'
  if (!b) return 'borrado'
  if (a.f === b.f && a.h === b.h) return null
  return a.f || b.f ? 'formula' : 'modificacion'
}

export interface SheetDiffMeta {
  /** Identificador del lote. */
  id: string
  /** Identificador del documento de Google. */
  documentId: string
  /** Identificador del libro dentro de la grabación. */
  workbookId: string
  /** Título elegido del documento (nunca una URL). */
  workbook: string
  /** Hora de la segunda lectura. */
  observedAt: string
}

const isSnapshot = (x: unknown): x is SheetsSnapshot =>
  isObj(x) && typeof x.tooLarge === 'boolean' && Array.isArray(x.sheets) && x.sheets.every((s) => isObj(s) && s.cells instanceof Map)

/** Acepta una lectura ya reducida o una respuesta cruda de `spreadsheets.get` con grilla. */
const asSnapshot = (x: unknown): SheetsSnapshot => (isSnapshot(x) ? x : readSpreadsheetGet(x))

/**
 * Diferencia neta entre dos lecturas de un documento de Google Sheets, como un lote `google_sheets` /
 * `diferencia_neta`: hojas por gid (un renombre no pierde las celdas), direcciones A1 y clase de cambio, sin valores.
 * Lo que pasó entre las dos lecturas y se deshizo no aparece; las ediciones de varias personas se mezclan.
 * Sin detección de filas o columnas insertadas: un corrimiento aparece como muchas modificaciones.
 * Devuelve el lote validado por `sanitizeCellBatch`, o el motivo si no lo supera.
 */
export function diffSheetValues(prev: unknown, next: unknown, meta: SheetDiffMeta): CellBatch | string {
  const a = asSnapshot(prev)
  const b = asSnapshot(next)
  const workbook = (meta.workbook.replace(/[\\/]/g, '-').trim() || 'Documento sin título').slice(0, MAX_WORKBOOK_NAME)
  const base = {
    id: meta.id,
    origin: 'google_sheets' as const,
    observedAt: meta.observedAt,
    workbookId: meta.workbookId,
    workbook,
    documentId: meta.documentId,
    attribution: 'diferencia_neta' as const
  }
  if (a.tooLarge || b.tooLarge) {
    return sanitizeCellBatch({ ...base, kind: 'hueco', endedAt: meta.observedAt, reason: 'demasiado_grande', operations: [], sheets: [], total: 0, truncated: false, ambiguous: false })
  }

  const operations: SheetOperation[] = []
  const sheets: SheetCellChanges[] = []
  let total = 0
  const oldById = new Map(a.sheets.map((s) => [s.sheetId, s]))
  const newIds = new Set(b.sheets.map((s) => s.sheetId))
  for (const ns of b.sheets) {
    const os = oldById.get(ns.sheetId)
    if (!os) operations.push({ kind: 'hoja_agregada', sheet: ns.title })
    else if (os.title !== ns.title) operations.push({ kind: 'hoja_renombrada', from: os.title, to: ns.title })
    const oldCells = os?.cells ?? new Map<string, CellPrint>()
    const keys = new Set([...oldCells.keys(), ...ns.cells.keys()])
    const changes: CellChange[] = []
    for (const k of keys) {
      const change = classify(oldCells.get(k), ns.cells.get(k))
      if (!change) continue
      total++
      // Las celdas más allá de XFD se cuentan pero no se listan: una dirección fuera de rango invalidaría el lote.
      if (!k.startsWith('#') && parseA1(k)) changes.push({ address: k, change })
    }
    if (!changes.length) continue
    changes.sort((x, y) => compareA1(x.address, y.address))
    sheets.push({ sheet: ns.title, sheetId: ns.sheetId, changes })
  }
  for (const os of a.sheets) if (!newIds.has(os.sheetId)) operations.push({ kind: 'hoja_eliminada', sheet: os.title })

  // Recorte por hojas y por direcciones, como en Excel local.
  let budget = MAX_CHANGES_PER_BATCH
  let truncated = sheets.length > MAX_SHEETS_PER_BATCH || operations.length > MAX_OPERATIONS_PER_BATCH
  const kept: SheetCellChanges[] = []
  for (const s of sheets.slice(0, MAX_SHEETS_PER_BATCH)) {
    if (budget <= 0) {
      truncated = true
      break
    }
    if (s.changes.length > budget) {
      kept.push({ ...s, changes: s.changes.slice(0, budget) })
      truncated = true
      budget = 0
    } else {
      kept.push(s)
      budget -= s.changes.length
    }
  }
  const listed = kept.reduce((n, s) => n + s.changes.length, 0)
  if (total > listed) truncated = true
  return sanitizeCellBatch({
    ...base,
    kind: 'version',
    operations: operations.slice(0, MAX_OPERATIONS_PER_BATCH),
    sheets: kept,
    total,
    truncated,
    ambiguous: false
  })
}

// ---------- Cobertura por caso ----------

export type GoogleCase =
  | 'editar_celda'
  | 'pegar_rango'
  | 'borrar_celda'
  | 'modificar_formula'
  | 'insertar_filas'
  | 'renombrar_hoja'
  | 'renombrar_archivo'
  | 'mover_archivo'
  | 'borrar_archivo'
  | 'restaurar_archivo'
  | 'crear_archivo'
  | 'comentar'
  | 'cambiar_permisos'
  | 'dos_sesiones'
  | 'cambio_deshecho_entre_lecturas'
  | 'integracion'

export type CoverageLevel = 'accion_observada' | 'diferencia_neta' | 'hueco' | 'no_aplica'

/**
 * documentado: lo dice la referencia pública de la API, pero no se probó con un documento real.
 * supuesto: inferido del funcionamiento de las APIs; hay que confirmarlo.
 * Nada está comprobado todavía.
 */
export type CoverageConfidence = 'documentado' | 'supuesto'

export interface CoverageRow {
  case: GoogleCase
  label: string
  /** Qué informa Drive Activity sobre el archivo. */
  archivo: CoverageLevel
  /** Qué se ve de las celdas comparando lecturas de Sheets. */
  celdas: CoverageLevel
  /** Lo mejor que llega a ver Radar en ese caso. */
  resultado: 'accion_observada' | 'diferencia_neta' | 'hueco'
  confianza: CoverageConfidence
  nota: string
}

export const GOOGLE_COVERAGE: readonly CoverageRow[] = [
  { case: 'editar_celda', label: 'Editar una celda (B7)', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'documentado', nota: 'Drive Activity informa «edit» sin celdas; la dirección sale de comparar lecturas.' },
  { case: 'pegar_rango', label: 'Pegar un rango (D2:D4)', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'Un «edit»; las celdas quedan como un rango en la diferencia. No se distingue pegar de escribir.' },
  { case: 'borrar_celda', label: 'Borrar una celda (C9)', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'Celda presente en la lectura anterior y ausente en la nueva: «borrado».' },
  { case: 'modificar_formula', label: 'Modificar una fórmula (E2)', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'documentado', nota: 'Requiere leer userEnteredValue.formulaValue (o valueRenderOption=FORMULA); con valores formateados no se ve.' },
  { case: 'insertar_filas', label: 'Insertar filas', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'Sin detección de corrimiento: aparece como muchas modificaciones debajo de la fila insertada.' },
  { case: 'renombrar_hoja', label: 'Renombrar una hoja', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'El gid se mantiene, así que la diferencia lo informa como «hoja renombrada»; Drive Activity, a lo sumo, como «edit».' },
  { case: 'renombrar_archivo', label: 'Renombrar el documento', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'documentado', nota: 'rename trae oldTitle/newTitle; se descartan y se guarda solo el título elegido.' },
  { case: 'mover_archivo', label: 'Mover el documento de carpeta', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'documentado', nota: 'move trae carpetas de origen y destino; se descartan.' },
  { case: 'borrar_archivo', label: 'Mandar el documento a la papelera', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'documentado', nota: 'delete (TRASH o PERMANENT_DELETE): un solo «borrar».' },
  { case: 'restaurar_archivo', label: 'Restaurar el documento', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'documentado', nota: 'restore.' },
  { case: 'crear_archivo', label: 'Crear o copiar el documento', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'documentado', nota: 'create (new, upload o copy). Solo si el documento ya estaba elegido por id.' },
  { case: 'comentar', label: 'Comentar', archivo: 'accion_observada', celdas: 'no_aplica', resultado: 'accion_observada', confianza: 'supuesto', nota: 'comment llega con el documento en fileComment.parent; nunca se guarda el texto ni las menciones.' },
  { case: 'cambiar_permisos', label: 'Cambiar permisos o compartir', archivo: 'hueco', celdas: 'no_aplica', resultado: 'hueco', confianza: 'documentado', nota: 'permissionChange existe en la API pero no se emite por diseño: involucra personas.' },
  { case: 'dos_sesiones', label: 'Editar desde dos sesiones entre dos lecturas', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'Las celdas de ambas quedan mezcladas en una sola diferencia; no se puede saber quién cambió qué (y los actores no se guardan).' },
  { case: 'cambio_deshecho_entre_lecturas', label: 'Cambio deshecho antes de la lectura siguiente', archivo: 'accion_observada', celdas: 'hueco', resultado: 'hueco', confianza: 'supuesto', nota: 'La diferencia neta no lo ve; Drive Activity probablemente igual informe un «edit».' },
  { case: 'integracion', label: 'Cambio de una integración (Apps Script, API, formulario)', archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta', confianza: 'supuesto', nota: 'Las celdas se ven igual; si Drive Activity informa el «edit» de una app, y cómo, está sin confirmar.' }
]

/** Cobertura esperada de un caso de prueba. */
export function classifyCoverage(c: GoogleCase): CoverageRow {
  const row = GOOGLE_COVERAGE.find((r) => r.case === c)
  if (!row) throw new Error(`caso desconocido: ${c}`)
  return row
}
