// Lectura de libros .xlsx y comparación entre dos versiones. PURO: sin Electron ni disco.
// La referencia vive solo en memoria: valores y fórmulas se usan para comparar y nunca salen de acá.
// Se lee el XML del paquete directamente porque los lectores de planillas devuelven valores calculados, no fórmulas.
import { unzipSync, strFromU8 } from 'fflate'
import type { CellChange, CellChangeClass, SheetCellChanges, SheetOperation } from '@shared/types'
import { MAX_CHANGES_PER_BATCH, MAX_COL, MAX_ROW, MAX_SHEETS_PER_BATCH, MAX_WORKBOOK_CELLS, colToName, nameToCol, toA1 } from '@shared/cells'

/** Contenido de una celda. f: fórmula (se compara el texto de la fórmula, no su resultado); v: valor literal con su tipo. */
export type CellContent = { k: 'f'; f: string } | { k: 'v'; t: string; v: string }

export interface SheetSnapshot {
  /** sheetId de Excel (estable al renombrar), o el nombre si el libro no lo trae. */
  key: string
  sheetId?: string
  name: string
  /** Clave numérica (fila * 2^15 + columna) → contenido. */
  cells: Map<number, CellContent>
}

export interface WorkbookSnapshot {
  sheets: SheetSnapshot[]
  cellCount: number
}

export class WorkbookTooLargeError extends Error {
  constructor() {
    super('El libro tiene demasiadas celdas para compararlo.')
  }
}

/** Tope del XML descomprimido que se lee (evita archivos comprimidos maliciosos). */
const MAX_EXPANDED_BYTES = 400 * 1024 * 1024
const COL_BITS = 32768 // > MAX_COL (16384), así la columna XFD no se confunde con la fila siguiente
const key = (col: number, row: number): number => row * COL_BITS + col
const colOf = (k: number): number => k % COL_BITS
const rowOf = (k: number): number => Math.floor(k / COL_BITS)

// ---------- XML ----------

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_m, e: string) => {
    if (e === 'lt') return '<'
    if (e === 'gt') return '>'
    if (e === 'amp') return '&'
    if (e === 'quot') return '"'
    if (e === 'apos') return "'"
    const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
    return Number.isFinite(n) ? String.fromCodePoint(n) : ''
  })
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const name = m[1].includes(':') && !m[1].startsWith('r:') ? m[1].split(':').pop()! : m[1]
    out[name] = decodeXml(m[3] ?? m[4] ?? '')
  }
  return out
}

/** Texto de todos los <t> de un fragmento (texto enriquecido incluido), sin la guía fonética (<rPh>). */
function textOf(fragment: string): string {
  const clean = fragment.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')
  let out = ''
  const re = /<(?:\w+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) out += decodeXml(m[1] ?? '')
  return out
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1)
  const parts = base.split('/').slice(0, -1)
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

// ---------- Fórmulas ----------

/**
 * Recorre las referencias A1 de una fórmula y las reemplaza con `fn`. Respeta textos entre comillas, nombres de hoja
 * entre apóstrofos y referencias estructuradas entre corchetes. `qualified` indica si la referencia lleva hoja (Hoja!A1).
 * No toca referencias a columnas o filas enteras (A:A, 1:1).
 */
export function mapRefs(
  formula: string,
  fn: (r: { col: number; row: number; absCol: boolean; absRow: boolean; qualified: boolean }) => { col: number; row: number } | null
): string {
  let out = ''
  let i = 0
  const n = formula.length
  while (i < n) {
    const ch = formula[i]
    if (ch === '"') {
      let j = i + 1
      while (j < n) {
        if (formula[j] === '"') {
          if (formula[j + 1] === '"') j += 2
          else break
        } else j++
      }
      out += formula.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (ch === "'") {
      let j = i + 1
      while (j < n) {
        if (formula[j] === "'") {
          if (formula[j + 1] === "'") j += 2
          else break
        } else j++
      }
      out += formula.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (ch === '[') {
      let depth = 0
      let j = i
      for (; j < n; j++) {
        if (formula[j] === '[') depth++
        else if (formula[j] === ']' && --depth === 0) break
      }
      out += formula.slice(i, j + 1)
      i = j + 1
      continue
    }
    const prev = i > 0 ? formula[i - 1] : ''
    if (!/[A-Za-z0-9_.]/.test(prev)) {
      const m = /^(\$?)([A-Z]{1,3})(\$?)(\d{1,7})/.exec(formula.slice(i, i + 13))
      if (m) {
        const next = formula[i + m[0].length] ?? ''
        const col = nameToCol(m[2])
        const row = Number(m[4])
        if (!/[A-Za-z0-9_(!]/.test(next) && col <= MAX_COL && row >= 1 && row <= MAX_ROW) {
          const r = fn({ col, row, absCol: m[1] === '$', absRow: m[3] === '$', qualified: prev === '!' })
          if (r && r.col >= 1 && r.col <= MAX_COL && r.row >= 1 && r.row <= MAX_ROW) out += `${m[1]}${colToName(r.col)}${m[3]}${r.row}`
          else out += r ? '#REF!' : m[0]
          i += m[0].length
          continue
        }
      }
    }
    out += ch
    i++
  }
  return out
}

/** Fórmula compartida trasladada desde la celda maestra a otra celda (como lo hace Excel al rellenar). */
function translateShared(formula: string, dCol: number, dRow: number): string {
  if (!dCol && !dRow) return formula
  return mapRefs(formula, (r) => ({ col: r.absCol ? r.col : r.col + dCol, row: r.absRow ? r.row : r.row + dRow }))
}

// ---------- Lectura ----------

const A1_CELL = /^([A-Z]{1,3})(\d{1,7})$/

function parseRef(r: string | undefined): { col: number; row: number } | null {
  const m = r ? A1_CELL.exec(r) : null
  if (!m) return null
  const col = nameToCol(m[1])
  const row = Number(m[2])
  return col >= 1 && col <= MAX_COL && row >= 1 && row <= MAX_ROW ? { col, row } : null
}

function parseRange(r: string | undefined): { c1: number; r1: number; c2: number; r2: number } | null {
  if (!r) return null
  const [a, b] = r.split(':')
  const pa = parseRef(a)
  const pb = b ? parseRef(b) : pa
  if (!pa || !pb) return null
  return { c1: Math.min(pa.col, pb.col), r1: Math.min(pa.row, pb.row), c2: Math.max(pa.col, pb.col), r2: Math.max(pa.row, pb.row) }
}

function normalizeNumber(v: string): string {
  const n = Number(v)
  return Number.isFinite(n) ? String(n) : v
}

function parseSheet(xml: string, sst: string[], budget: { cells: number }): Map<number, CellContent> {
  const cells = new Map<number, CellContent>()
  const shared = new Map<string, { f: string; col: number; row: number }>()
  const sharedChildren: { k: number; si: string; col: number; row: number }[] = []
  /** Rangos de resultados de fórmulas matriciales o desbordadas: sus celdas (salvo la maestra) son resultado, no contenido. */
  const arrays: { c1: number; r1: number; c2: number; r2: number; master: number }[] = []

  const rowRe = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g
  const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g
  let rowM: RegExpExecArray | null
  let nextRow = 1
  while ((rowM = rowRe.exec(xml))) {
    const ra = attrs(rowM[1])
    const rowNum = ra.r && /^\d+$/.test(ra.r) ? Number(ra.r) : nextRow
    nextRow = rowNum + 1
    const body = rowM[2]
    if (!body) continue
    let nextCol = 1
    let cm: RegExpExecArray | null
    cellRe.lastIndex = 0
    while ((cm = cellRe.exec(body))) {
      const a = attrs(cm[1])
      const pos = parseRef(a.r) ?? (nextCol <= MAX_COL && rowNum <= MAX_ROW ? { col: nextCol, row: rowNum } : null)
      if (!pos) continue
      nextCol = pos.col + 1
      const inner = cm[2]
      if (!inner) continue // sin contenido: solo formato
      const k = key(pos.col, pos.row)
      const fm = /<(?:\w+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?f>)/.exec(inner)
      if (fm) {
        const fa = attrs(fm[1])
        const text = fm[2] != null ? decodeXml(fm[2]) : ''
        if (fa.t === 'shared' && fa.si != null) {
          if (text) shared.set(fa.si, { f: text, col: pos.col, row: pos.row })
          else {
            sharedChildren.push({ k, si: fa.si, col: pos.col, row: pos.row })
            if (++budget.cells > MAX_WORKBOOK_CELLS) throw new WorkbookTooLargeError()
            continue
          }
        }
        if ((fa.t === 'array' || fa.t === 'dataTable') && fa.ref) {
          const rg = parseRange(fa.ref)
          if (rg) arrays.push({ ...rg, master: k })
        }
        if (text || fa.t !== 'shared') {
          cells.set(k, { k: 'f', f: text })
          if (++budget.cells > MAX_WORKBOOK_CELLS) throw new WorkbookTooLargeError()
          continue
        }
      }
      const t = a.t ?? 'n'
      let value: string | null = null
      let type = t
      if (t === 'inlineStr') {
        const is = /<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/.exec(inner)
        value = is ? textOf(is[1]) : null
        type = 's'
      } else {
        const vm = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner)
        if (vm) {
          const raw = decodeXml(vm[1])
          if (t === 's') {
            const idx = Number(raw)
            value = Number.isInteger(idx) && idx >= 0 && idx < sst.length ? sst[idx] : raw
          } else if (t === 'str') {
            value = raw
            type = 's'
          } else if (t === 'n') value = normalizeNumber(raw)
          else value = raw
        }
      }
      if (value === null) continue
      cells.set(k, { k: 'v', t: type, v: value })
      if (++budget.cells > MAX_WORKBOOK_CELLS) throw new WorkbookTooLargeError()
    }
  }
  for (const c of sharedChildren) {
    const m = shared.get(c.si)
    // Sin maestra legible queda marcada por su grupo: un cambio de grupo se ve como cambio de fórmula.
    cells.set(c.k, { k: 'f', f: m ? translateShared(m.f, c.col - m.col, c.row - m.row) : `#compartida:${c.si}` })
  }
  for (const ar of arrays) {
    const area = (ar.c2 - ar.c1 + 1) * (ar.r2 - ar.r1 + 1)
    const drop = (k: number): void => {
      if (k !== ar.master && cells.get(k)?.k === 'v') cells.delete(k)
    }
    if (area <= cells.size) {
      for (let row = ar.r1; row <= ar.r2; row++) for (let col = ar.c1; col <= ar.c2; col++) drop(key(col, row))
    } else {
      for (const k of [...cells.keys()]) {
        const col = colOf(k)
        const row = rowOf(k)
        if (col >= ar.c1 && col <= ar.c2 && row >= ar.r1 && row <= ar.r2) drop(k)
      }
    }
  }
  return cells
}

/** Lee un .xlsx. Lanza si no es un libro legible (archivo a medio guardar, protegido con contraseña, otro formato). */
export function readWorkbook(bytes: Uint8Array): WorkbookSnapshot {
  let files: Record<string, Uint8Array>
  let expanded = 0
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        const want = f.name === 'xl/workbook.xml' || f.name === 'xl/_rels/workbook.xml.rels' || f.name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/[^/]+\.xml$/.test(f.name)
        if (want) expanded += f.originalSize
        if (expanded > MAX_EXPANDED_BYTES) throw new WorkbookTooLargeError()
        return want
      }
    })
  } catch (e) {
    if (e instanceof WorkbookTooLargeError) throw e
    throw new Error('El archivo no es un libro .xlsx legible.')
  }
  const wb = files['xl/workbook.xml']
  if (!wb) throw new Error('El archivo no es un libro .xlsx legible.')
  const wbXml = strFromU8(wb)
  const relsXml = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : ''
  const rels = new Map<string, string>()
  for (const m of relsXml.matchAll(/<(?:\w+:)?Relationship\b([^>]*?)\/?>/g)) {
    const a = attrs(m[1])
    if (a.Id && a.Target && /\/worksheet$/.test(a.Type ?? '')) rels.set(a.Id, resolvePath('xl/workbook.xml', a.Target))
  }
  const sst: string[] = []
  if (files['xl/sharedStrings.xml']) {
    const x = strFromU8(files['xl/sharedStrings.xml'])
    for (const m of x.matchAll(/<(?:\w+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?si>)/g)) sst.push(textOf(m[1] ?? ''))
  }
  const sheets: SheetSnapshot[] = []
  const budget = { cells: 0 }
  for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b([^>]*?)\/?>/g)) {
    const a = attrs(m[1])
    const rid = a['r:id'] ?? a.id
    const path = rid ? rels.get(rid) : undefined
    if (!a.name || !path) continue // hojas de gráfico u otras que no son de celdas
    const data = files[path]
    if (!data) continue
    const cells = parseSheet(strFromU8(data), sst, budget)
    const sheetId = a.sheetId && /^\d+$/.test(a.sheetId) ? a.sheetId : undefined
    sheets.push({ key: sheetId ? `id:${sheetId}` : `name:${a.name}`, sheetId, name: a.name, cells })
  }
  if (!sheets.length) throw new Error('El libro no tiene hojas de cálculo legibles.')
  return { sheets, cellCount: budget.cells }
}

// ---------- Comparación ----------

function sameContent(a: CellContent, b: CellContent): boolean {
  if (a.k !== b.k) return false
  if (a.k === 'f') return a.f === (b as { f: string }).f
  const bv = b as { t: string; v: string }
  return a.t === bv.t && a.v === bv.v
}

function classify(a: CellContent | undefined, b: CellContent | undefined): CellChangeClass | null {
  if (!a && !b) return null
  if (!a) return 'alta'
  if (!b) return 'borrado'
  if (sameContent(a, b)) return null
  return a.k === 'f' || b.k === 'f' ? 'formula' : 'modificacion'
}

/** Transformación de coordenadas por inserción o eliminación de filas o columnas. null = la celda desaparece. */
type Shift = { axis: 'row' | 'col'; at: number; count: number; insert: boolean }

function shiftPos(s: Shift, col: number, row: number): { col: number; row: number } | null {
  const v = s.axis === 'row' ? row : col
  let nv = v
  if (s.insert) {
    if (v >= s.at) nv = v + s.count
  } else if (v >= s.at && v < s.at + s.count) return null
  else if (v >= s.at + s.count) nv = v - s.count
  return s.axis === 'row' ? { col, row: nv } : { col: nv, row }
}

function shiftFormula(f: string, s: Shift): string {
  // Solo las referencias a la misma hoja (sin "Hoja!"): las de otras hojas no se mueven con esta operación.
  return mapRefs(f, (r) => (r.qualified ? { col: r.col, row: r.row } : shiftPos(s, r.col, r.row)))
}

interface RawChange {
  k: number
  change: CellChangeClass
}

function diffCells(oldCells: Map<number, CellContent>, newCells: Map<number, CellContent>, shift: Shift | null, limit = Infinity): RawChange[] {
  const out: RawChange[] = []
  const hit = new Set<number>()
  for (const [k, oc] of oldCells) {
    let nk = k
    let content = oc
    if (shift) {
      const p = shiftPos(shift, colOf(k), rowOf(k))
      if (!p) {
        continue // la celda se fue con la fila o columna eliminada: es parte de la operación
      }
      nk = key(p.col, p.row)
      if (oc.k === 'f') {
        const nc = newCells.get(nk)
        // Solo vale la pena trasladar la fórmula si la nueva también es fórmula y difiere.
        if (nc && nc.k === 'f' && nc.f !== oc.f) content = { k: 'f', f: shiftFormula(oc.f, shift) }
      }
    }
    hit.add(nk)
    const c = classify(content, newCells.get(nk))
    if (c) {
      out.push({ k: nk, change: c })
      if (out.length > limit) return out
    }
  }
  for (const k of newCells.keys()) {
    if (hit.has(k)) continue
    out.push({ k, change: 'alta' })
    if (out.length > limit) return out
  }
  return out
}

const MIN_STRUCTURAL = 3
const MAX_SHIFT = 20
const MAX_STRUCTURAL_CELLS = 50_000

/**
 * Busca una inserción o eliminación de filas o columnas que explique la mayor parte de las diferencias de una hoja.
 * Solo se acepta si reduce las diferencias a una cuarta parte o menos. Si dos operaciones la explican igual de bien,
 * es ambiguo: no se atribuye ninguna y queda la diferencia entre versiones.
 */
function detectShift(oldCells: Map<number, CellContent>, newCells: Map<number, CellContent>, plain: RawChange[]): { shift: Shift | null; changes: RawChange[]; ambiguous: boolean } {
  if (plain.length < MIN_STRUCTURAL || oldCells.size > MAX_STRUCTURAL_CELLS || newCells.size > MAX_STRUCTURAL_CELLS) return { shift: null, changes: plain, ambiguous: false }
  let minRow = Infinity
  let minCol = Infinity
  for (const c of plain) {
    minRow = Math.min(minRow, rowOf(c.k))
    minCol = Math.min(minCol, colOf(c.k))
  }
  let best: { shift: Shift; changes: RawChange[] } | null = null
  let tie = false
  const limitFor = (): number => (best ? best.changes.length : Math.floor(plain.length / 4))
  for (const axis of ['row', 'col'] as const) {
    const at = axis === 'row' ? minRow : minCol
    for (const insert of [true, false]) {
      for (let count = 1; count <= MAX_SHIFT; count++) {
        const shift: Shift = { axis, at, count, insert }
        const ch = diffCells(oldCells, newCells, shift, limitFor())
        if (ch.length > limitFor()) continue
        if (best && ch.length === best.changes.length) {
          tie = true
          continue
        }
        best = { shift, changes: ch }
        tie = false
      }
    }
  }
  if (!best || plain.length - best.changes.length < MIN_STRUCTURAL) return { shift: null, changes: plain, ambiguous: false }
  if (tie) return { shift: null, changes: plain, ambiguous: true }
  return { shift: best.shift, changes: best.changes, ambiguous: false }
}

export interface WorkbookDiff {
  operations: SheetOperation[]
  sheets: SheetCellChanges[]
  total: number
  truncated: boolean
  ambiguous: boolean
}

function toChanges(raw: RawChange[]): CellChange[] {
  return raw
    .sort((a, b) => rowOf(a.k) - rowOf(b.k) || colOf(a.k) - colOf(b.k))
    .map((c) => ({ address: toA1(colOf(c.k), rowOf(c.k)), change: c.change }))
}

/** Diferencia neta entre dos versiones de un libro: operaciones estructurales identificables y celdas cambiadas. */
export function diffWorkbooks(before: WorkbookSnapshot, after: WorkbookSnapshot): WorkbookDiff {
  const operations: SheetOperation[] = []
  const sheets: SheetCellChanges[] = []
  let total = 0
  let ambiguous = false
  const oldByKey = new Map(before.sheets.map((s) => [s.key, s]))
  const newKeys = new Set(after.sheets.map((s) => s.key))

  for (const ns of after.sheets) {
    const os = oldByKey.get(ns.key)
    let raw: RawChange[]
    if (!os) {
      operations.push({ kind: 'hoja_agregada', sheet: ns.name })
      raw = [...ns.cells.keys()].map((k) => ({ k, change: 'alta' as const }))
    } else {
      if (os.name !== ns.name) operations.push({ kind: 'hoja_renombrada', from: os.name, to: ns.name })
      const plain = diffCells(os.cells, ns.cells, null)
      const det = detectShift(os.cells, ns.cells, plain)
      raw = det.changes
      if (det.ambiguous) ambiguous = true
      if (det.shift) {
        const s = det.shift
        const kind = s.axis === 'row' ? (s.insert ? 'filas_insertadas' : 'filas_eliminadas') : s.insert ? 'columnas_insertadas' : 'columnas_eliminadas'
        if (s.axis === 'row') operations.push({ kind: kind as 'filas_insertadas' | 'filas_eliminadas', sheet: ns.name, at: s.at, count: s.count })
        else operations.push({ kind: kind as 'columnas_insertadas' | 'columnas_eliminadas', sheet: ns.name, at: colToName(s.at), count: s.count })
      }
    }
    if (!raw.length) continue
    total += raw.length
    const entry: SheetCellChanges = { sheet: ns.name, changes: toChanges(raw) }
    if (ns.sheetId) entry.sheetId = ns.sheetId
    sheets.push(entry)
  }
  for (const os of before.sheets) {
    if (!newKeys.has(os.key)) operations.push({ kind: 'hoja_eliminada', sheet: os.name })
  }

  // Recorte: primero las hojas en orden, hasta el máximo de direcciones por lote.
  let budget = MAX_CHANGES_PER_BATCH
  let truncated = false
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
  if (sheets.length > MAX_SHEETS_PER_BATCH) truncated = true
  return { operations: operations.slice(0, 50), sheets: kept, total, truncated, ambiguous }
}
