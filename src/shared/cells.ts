// Cambios en planillas: límites, notación A1, agrupación por rangos y validación de lotes.
// Puro: lo usan la captura (proceso principal), el importador (core) y la interfaz.
import type { CellBatch, CellChange, CellChangeClass, CellOrigin, SheetCellChanges, SheetOperation } from './types'

/** Libros que se pueden observar a la vez. */
export const MAX_WORKBOOKS = 10
/** Tamaño máximo del archivo .xlsx que se lee. */
export const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024
/** Celdas con contenido por libro: más que esto no se compara (queda como hueco "demasiado grande"). */
export const MAX_WORKBOOK_CELLS = 500_000
/** Direcciones que se guardan por lote; el resto se cuenta en `total` y el lote queda `truncated`. */
export const MAX_CHANGES_PER_BATCH = 5000
export const MAX_BATCHES_PER_RECORDING = 2000
export const MAX_SHEETS_PER_BATCH = 300
export const MAX_OPERATIONS_PER_BATCH = 50
export const MAX_SHEET_NAME = 100
export const MAX_WORKBOOK_NAME = 255
const MAX_ID = 100

/** Límites de Excel. */
export const MAX_COL = 16384 // XFD
export const MAX_ROW = 1048576

export const CHANGE_CLASSES: CellChangeClass[] = ['alta', 'modificacion', 'borrado', 'formula']

export const CHANGE_LABELS: Record<CellChangeClass, string> = {
  alta: 'Alta',
  modificacion: 'Modificación',
  borrado: 'Borrado',
  formula: 'Fórmula modificada'
}

/** El origen Google Sheets tiene el contrato listo pero no se habilita hasta comprobar su cobertura con un documento autorizado. */
export const GOOGLE_SHEETS_ENABLED = false

// ---------- Notación A1 ----------

export function colToName(col: number): string {
  let s = ''
  let n = col
  while (n > 0) {
    const r = (n - 1) % 26
    s = String.fromCharCode(65 + r) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}

export function nameToCol(name: string): number {
  let n = 0
  for (const ch of name) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

export const toA1 = (col: number, row: number): string => `${colToName(col)}${row}`

const A1_RE = /^([A-Z]{1,3})([1-9]\d{0,6})$/

/** Columna y fila de una dirección A1 válida dentro de los límites de Excel; null si no lo es. */
export function parseA1(address: string): { col: number; row: number } | null {
  const m = A1_RE.exec(address)
  if (!m) return null
  const col = nameToCol(m[1])
  const row = Number(m[2])
  if (col < 1 || col > MAX_COL || row < 1 || row > MAX_ROW) return null
  return { col, row }
}

/** Orden de lectura: fila, después columna. */
export function compareA1(a: string, b: string): number {
  const pa = parseA1(a)
  const pb = parseA1(b)
  if (!pa || !pb) return a.localeCompare(b)
  return pa.row - pb.row || pa.col - pb.col
}

// ---------- Agrupación ----------

export interface CellRangeGroup {
  /** B7 o D2:D4. */
  range: string
  change: CellChangeClass
  addresses: string[]
}

/**
 * Reúne direcciones contiguas con la misma clase de cambio en rectángulos: un pegado de cien celdas queda en un
 * solo grupo desplegable. Primero tramos verticales por columna; después se unen columnas vecinas con el mismo tramo.
 */
export function groupRanges(changes: CellChange[]): CellRangeGroup[] {
  const out: (CellRangeGroup & { r1: number; c1: number })[] = []
  for (const change of CHANGE_CLASSES) {
    const cells = changes
      .filter((c) => c.change === change)
      .map((c) => ({ address: c.address, p: parseA1(c.address) }))
    const bad = cells.filter((c) => !c.p)
    for (const b of bad) out.push({ range: b.address, change, addresses: [b.address], r1: Number.MAX_SAFE_INTEGER, c1: 0 })
    const ok = cells.filter((c): c is { address: string; p: { col: number; row: number } } => !!c.p)
    ok.sort((a, b) => a.p.col - b.p.col || a.p.row - b.p.row)
    // tramos verticales
    const runs: { c: number; r1: number; r2: number }[] = []
    for (const { p } of ok) {
      const last = runs[runs.length - 1]
      if (last && last.c === p.col && p.row === last.r2 + 1) last.r2 = p.row
      else if (!(last && last.c === p.col && p.row === last.r2)) runs.push({ c: p.col, r1: p.row, r2: p.row })
    }
    // columnas vecinas con el mismo tramo
    const rects: { c1: number; c2: number; r1: number; r2: number }[] = []
    const open = new Map<string, { c1: number; c2: number; r1: number; r2: number }>()
    for (const r of runs) {
      const key = `${r.r1}:${r.r2}`
      const prev = open.get(key)
      if (prev && prev.c2 === r.c - 1) prev.c2 = r.c
      else {
        const rect = { c1: r.c, c2: r.c, r1: r.r1, r2: r.r2 }
        rects.push(rect)
        open.set(key, rect)
      }
    }
    for (const rc of rects) {
      const addresses: string[] = []
      for (let row = rc.r1; row <= rc.r2; row++) for (let col = rc.c1; col <= rc.c2; col++) addresses.push(toA1(col, row))
      const a = toA1(rc.c1, rc.r1)
      const b = toA1(rc.c2, rc.r2)
      out.push({ range: a === b ? a : `${a}:${b}`, change, addresses, r1: rc.r1, c1: rc.c1 })
    }
  }
  out.sort((x, y) => x.r1 - y.r1 || x.c1 - y.c1 || CHANGE_CLASSES.indexOf(x.change) - CHANGE_CLASSES.indexOf(y.change))
  return out.map(({ range, change, addresses }) => ({ range, change, addresses }))
}

/** "Pedidos: B7, C9, D2:D4 y E2" (para citas de evidencia y resúmenes). */
export function describeSheetChanges(s: SheetCellChanges, maxRanges = 8): string {
  const ranges = groupRanges(s.changes).map((g) => g.range)
  if (!ranges.length) return `${s.sheet}: sin celdas`
  const shown = ranges.slice(0, maxRanges)
  const rest = ranges.length - shown.length
  const list = shown.length > 1 && !rest ? `${shown.slice(0, -1).join(', ')} y ${shown[shown.length - 1]}` : shown.join(', ')
  return `${s.sheet}: ${list}${rest ? ` y ${rest} rango(s) más` : ''}`
}

export function operationLabel(op: SheetOperation): string {
  switch (op.kind) {
    case 'hoja_renombrada':
      return `Hoja renombrada: «${op.from}» → «${op.to}»`
    case 'hoja_agregada':
      return `Hoja agregada: «${op.sheet}»`
    case 'hoja_eliminada':
      return `Hoja eliminada: «${op.sheet}»`
    case 'filas_insertadas':
      return `${op.count} fila(s) insertada(s) en «${op.sheet}» desde la fila ${op.at}`
    case 'filas_eliminadas':
      return `${op.count} fila(s) eliminada(s) en «${op.sheet}» desde la fila ${op.at}`
    case 'columnas_insertadas':
      return `${op.count} columna(s) insertada(s) en «${op.sheet}» desde la columna ${op.at}`
    case 'columnas_eliminadas':
      return `${op.count} columna(s) eliminada(s) en «${op.sheet}» desde la columna ${op.at}`
  }
}

// ---------- Validación ----------

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const isIso = (x: unknown): x is string => typeof x === 'string' && x.length <= 40 && Number.isFinite(Date.parse(x))
const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/
const COL_RE = /^[A-Z]{1,3}$/

/** Nombre de hoja o libro aceptable: texto corto, sin caracteres de control. */
function cleanName(x: unknown, max: number): string | null {
  if (typeof x !== 'string') return null
  const t = x.trim()
  if (!t || t.length > max || /[\u0000-\u001f]/.test(t)) return null
  return t
}

/** Nombre de libro: solo el nombre del archivo (si llega una ruta, se rechaza: el archivo no debe llevar rutas). */
function cleanWorkbook(x: unknown): string | null {
  const t = cleanName(x, MAX_WORKBOOK_NAME)
  if (!t || /[\\/]/.test(t)) return null
  return t
}

function cleanOperation(x: unknown): SheetOperation | null {
  if (!isObj(x)) return null
  const count = typeof x.count === 'number' && Number.isInteger(x.count) && x.count > 0 && x.count <= MAX_ROW ? x.count : null
  switch (x.kind) {
    case 'hoja_renombrada': {
      const from = cleanName(x.from, MAX_SHEET_NAME)
      const to = cleanName(x.to, MAX_SHEET_NAME)
      return from && to ? { kind: 'hoja_renombrada', from, to } : null
    }
    case 'hoja_agregada':
    case 'hoja_eliminada': {
      const sheet = cleanName(x.sheet, MAX_SHEET_NAME)
      return sheet ? { kind: x.kind, sheet } : null
    }
    case 'filas_insertadas':
    case 'filas_eliminadas': {
      const sheet = cleanName(x.sheet, MAX_SHEET_NAME)
      const at = typeof x.at === 'number' && Number.isInteger(x.at) && x.at >= 1 && x.at <= MAX_ROW ? x.at : null
      return sheet && at && count ? { kind: x.kind, sheet, at, count } : null
    }
    case 'columnas_insertadas':
    case 'columnas_eliminadas': {
      const sheet = cleanName(x.sheet, MAX_SHEET_NAME)
      const at = typeof x.at === 'string' && COL_RE.test(x.at) && nameToCol(x.at) <= MAX_COL ? x.at : null
      return sheet && at && count && count <= MAX_COL ? { kind: x.kind, sheet, at, count } : null
    }
    default:
      return null
  }
}

/**
 * Valida un lote recibido (de un .radarcap o del almacenamiento local) y devuelve una copia con solo los campos del
 * contrato. Devuelve un texto con el motivo si no es válido. Las direcciones inválidas invalidan el lote entero:
 * un archivo con direcciones fuera de rango no viene de esta aplicación.
 */
export function sanitizeCellBatch(raw: unknown): CellBatch | string {
  if (!isObj(raw)) return 'no es un lote'
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return 'sin identificador válido'
  if (raw.kind !== 'version' && raw.kind !== 'hueco') return 'tipo de lote desconocido'
  const origin = raw.origin as CellOrigin
  if (origin !== 'excel_local' && origin !== 'google_sheets') return 'origen desconocido'
  if (!isIso(raw.observedAt)) return 'sin hora de observación'
  if (typeof raw.workbookId !== 'string' || !ID_RE.test(raw.workbookId)) return 'sin identificador de libro'
  const workbook = cleanWorkbook(raw.workbook)
  if (!workbook) return 'nombre de libro inválido'
  const attribution = raw.attribution === 'edicion_observada' ? 'edicion_observada' : raw.attribution === 'diferencia_neta' ? 'diferencia_neta' : null
  if (!attribution) return 'atribución desconocida'
  if (origin === 'excel_local' && attribution !== 'diferencia_neta') return 'un libro local solo puede informar diferencias entre versiones'
  let documentId: string | undefined
  if (origin === 'google_sheets') {
    if (typeof raw.documentId !== 'string' || !/^[A-Za-z0-9_-]{10,100}$/.test(raw.documentId)) return 'falta el identificador del documento de Google'
    documentId = raw.documentId
  }

  const out: CellBatch = {
    id: raw.id,
    kind: raw.kind,
    origin,
    observedAt: new Date(raw.observedAt).toISOString(),
    workbookId: raw.workbookId,
    workbook,
    attribution,
    operations: [],
    sheets: [],
    total: 0,
    truncated: false,
    ambiguous: raw.ambiguous === true
  }
  if (documentId) out.documentId = documentId

  if (raw.kind === 'hueco') {
    out.endedAt = raw.endedAt == null ? null : isIso(raw.endedAt) ? new Date(raw.endedAt).toISOString() : null
    out.reason = raw.reason === 'no_encontrado' || raw.reason === 'demasiado_grande' ? raw.reason : 'ilegible'
    return out
  }

  const ops = Array.isArray(raw.operations) ? raw.operations : []
  if (ops.length > MAX_OPERATIONS_PER_BATCH) return 'demasiadas operaciones'
  for (const o of ops) {
    const c = cleanOperation(o)
    if (!c) return 'operación inválida'
    out.operations.push(c)
  }
  const sheets = Array.isArray(raw.sheets) ? raw.sheets : []
  if (sheets.length > MAX_SHEETS_PER_BATCH) return 'demasiadas hojas'
  let listed = 0
  for (const s of sheets) {
    if (!isObj(s)) return 'hoja inválida'
    const sheet = cleanName(s.sheet, MAX_SHEET_NAME)
    if (!sheet) return 'nombre de hoja inválido'
    const changes = Array.isArray(s.changes) ? s.changes : []
    const seen = new Set<string>()
    const clean: CellChange[] = []
    for (const c of changes) {
      if (!isObj(c) || typeof c.address !== 'string' || !parseA1(c.address)) return 'dirección inválida'
      if (!CHANGE_CLASSES.includes(c.change as CellChangeClass)) return 'clase de cambio desconocida'
      if (seen.has(c.address)) continue
      seen.add(c.address)
      clean.push({ address: c.address, change: c.change as CellChangeClass })
    }
    listed += clean.length
    if (listed > MAX_CHANGES_PER_BATCH) return 'demasiadas celdas en un lote'
    const entry: SheetCellChanges = { sheet, changes: clean }
    if (typeof s.sheetId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(s.sheetId)) entry.sheetId = s.sheetId
    out.sheets.push(entry)
  }
  const total = typeof raw.total === 'number' && Number.isInteger(raw.total) && raw.total >= listed ? raw.total : listed
  out.total = Math.min(total, MAX_ROW * MAX_COL)
  out.truncated = raw.truncated === true || out.total > listed
  return out
}

/** Prepara los lotes de una grabación para exportar: sin los excluidos y solo con los campos del contrato. */
export function exportableBatches(batches: unknown): CellBatch[] {
  if (!Array.isArray(batches)) return []
  const out: CellBatch[] = []
  for (const b of batches.slice(0, MAX_BATCHES_PER_RECORDING)) {
    if (isObj(b) && b.excluded === true) continue
    const c = sanitizeCellBatch(b)
    if (typeof c !== 'string') out.push(c)
  }
  return out
}

export const isId = (x: unknown): x is string => typeof x === 'string' && x.length <= MAX_ID && ID_RE.test(x)
