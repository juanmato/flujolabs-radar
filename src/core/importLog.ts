// Registros de sistemas (CSV / Excel) → eventos de negocio.
import { readFileSync } from 'node:fs'
import { basename, extname } from 'node:path'
import Papa from 'papaparse'
import type { ImportResult, LogImportRequest, LogMapping } from '@shared/types'
import type { Db } from './db'
import { normAlias } from './db'
import { createProcess, getProcess, processExists } from './processes'
import { all, createEvidence, createSource, insertEvent, resolveObject, setSourceSummary } from './store'
import { cellText, dayMonthHint, fmt, idSequence, parseDate, parseMinutes } from './util'

export type Cell = string | number | boolean | Date | null

/** Tabla leída en memoria (lo que guarda previewTable bajo un token). */
export interface TableData {
  fileName: string
  headers: string[]
  rows: Cell[][]
}

// ---------- Lectura de archivos ----------

/** Decodifica texto UTF-8 (con o sin BOM); si no es UTF-8 válido, cae a Windows-1252 (Excel en español). */
export function decodeText(buf: Uint8Array): string {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    text = new TextDecoder('windows-1252').decode(buf)
  }
  return text.replace(/^﻿/, '')
}

/** Detecta el separador mirando las primeras líneas (fuera de comillas). */
export function detectDelimiter(text: string): ',' | ';' | '\t' {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10)
  const cands = [',', ';', '\t'] as const
  let best: ',' | ';' | '\t' = ','
  let bestScore = -1
  for (const d of cands) {
    const counts = lines.map((l) => {
      let n = 0
      let q = false
      for (const ch of l) {
        if (ch === '"') q = !q
        else if (ch === d && !q) n++
      }
      return n
    })
    if (!counts.length || counts[0] === 0) continue
    const consistent = counts.filter((c) => c === counts[0]).length / counts.length
    const score = counts[0] * consistent
    if (score > bestScore) {
      bestScore = score
      best = d
    }
  }
  return best
}

function finishTable(fileName: string, matrix: Cell[][]): TableData {
  const nonEmpty = matrix.filter((r) => r.some((c) => cellText(c) !== ''))
  if (!nonEmpty.length) throw new Error('El archivo está vacío o no tiene filas legibles.')
  const rawHeaders = nonEmpty[0].map((c) => cellText(c))
  // Con un bucle: Math.max(...filas) desborda la pila con registros de más de ~125.000 filas.
  let width = 0
  for (const r of nonEmpty) if (r.length > width) width = r.length
  const headers: string[] = []
  const seen = new Map<string, number>()
  for (let i = 0; i < width; i++) {
    let h = rawHeaders[i] || `Columna ${i + 1}`
    const n = seen.get(h) ?? 0
    seen.set(h, n + 1)
    if (n > 0) h = `${h} (${n + 1})`
    headers.push(h)
  }
  const rows = nonEmpty.slice(1).map((r) => {
    const out: Cell[] = []
    for (let i = 0; i < width; i++) out.push(r[i] === undefined ? null : r[i])
    return out
  })
  return { fileName, headers, rows }
}

export function parseCsvText(fileName: string, text: string): TableData {
  const delimiter = detectDelimiter(text)
  const res = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: 'greedy' })
  return finishTable(fileName, res.data as Cell[][])
}

export async function readTableFile(filePath: string): Promise<TableData> {
  const ext = extname(filePath).toLowerCase()
  const fileName = basename(filePath)
  let buf: Buffer
  try {
    buf = readFileSync(filePath)
  } catch {
    throw new Error(`No se pudo leer el archivo ${fileName}.`)
  }
  if (ext === '.csv' || ext === '.txt' || ext === '.tsv') return parseCsvText(fileName, decodeText(buf))
  if (ext === '.xlsx') {
    try {
      const { readSheet } = await import('read-excel-file/node')
      const data = (await readSheet(buf)) as unknown as Cell[][]
      return finishTable(fileName, data)
    } catch (e) {
      if (e instanceof Error && /vacío/.test(e.message)) throw e
      throw new Error(`No se pudo leer la planilla ${fileName}. Revisá que sea un archivo de Excel (.xlsx) válido.`)
    }
  }
  if (ext === '.xls') throw new Error('Los archivos .xls (Excel viejo) no se pueden leer. Abrilo en Excel y guardalo como .xlsx o .csv.')
  throw new Error('Formato no soportado. Elegí un archivo .csv o .xlsx.')
}

// ---------- Mapeo sugerido ----------

const GUESS: Record<keyof LogMapping, string[]> = {
  caseId: ['caso', 'case', 'caseid', 'id', 'nro', 'numero', 'pedido', 'order', 'ticket', 'factura', 'invoice', 'cliente', 'expediente', 'reclamo', 'orden', 'comprobante'],
  activity: ['actividad', 'activity', 'estado', 'status', 'state', 'evento', 'event', 'accion', 'action', 'tarea', 'task', 'paso', 'etapa'],
  timestamp: ['fecha', 'date', 'timestamp', 'hora', 'time', 'datetime', 'momento', 'fechahora', 'createdat'],
  performer: ['usuario', 'user', 'responsable', 'operador', 'operator', 'resource', 'recurso', 'empleado', 'agente', 'persona', 'asignado'],
  application: ['sistema', 'system', 'aplicacion', 'application', 'app', 'modulo', 'herramienta', 'origen'],
  durationMinutes: ['duracion', 'duration', 'minutos', 'minutes', 'min', 'tiempo', 'demora']
}

export function guessMapping(headers: string[]): Partial<LogMapping> {
  const norm = headers.map((h) => normAlias(h))
  const used = new Set<number>()
  const out: Partial<LogMapping> = {}
  const order: (keyof LogMapping)[] = ['timestamp', 'durationMinutes', 'activity', 'performer', 'application', 'caseId']
  for (const field of order) {
    const keys = GUESS[field]
    let found = -1
    // 1) coincidencia exacta, 2) empieza con, 3) contiene
    for (const test of [(h: string, k: string) => h === k, (h: string, k: string) => h.startsWith(k), (h: string, k: string) => k.length >= 4 && h.includes(k)]) {
      for (const k of keys) {
        found = norm.findIndex((h, i) => !used.has(i) && h && test(h, k))
        if (found >= 0) break
      }
      if (found >= 0) break
    }
    if (found >= 0) {
      used.add(found)
      out[field] = headers[found]
    }
  }
  // Si ningún nombre sugiere el caso, lo más común es que el identificador sea la primera columna libre.
  if (!out.caseId) {
    const first = headers.findIndex((h, i) => !used.has(i) && h.trim())
    if (first >= 0) out.caseId = headers[first]
  }
  return out
}

// ---------- Importación ----------

function colIndex(headers: string[], name: string | undefined, label: string, required: boolean): number {
  if (!name) {
    if (required) throw new Error(`Falta indicar la columna de ${label}.`)
    return -1
  }
  const i = headers.indexOf(name)
  if (i < 0) throw new Error(`La columna "${name}" no está en el archivo.`)
  return i
}

/**
 * Importa filas en memoria como eventos de negocio. No abre transacción (la abre el llamador).
 * Es la misma función que usa el importador de archivos y la demo.
 */
export function importLogRows(db: Db, table: TableData, req: Omit<LogImportRequest, 'token'>): ImportResult {
  const { headers, rows } = table
  const m = req.mapping
  const iCase = colIndex(headers, m.caseId, 'caso', true)
  const iAct = colIndex(headers, m.activity, 'actividad', true)
  const iTs = colIndex(headers, m.timestamp, 'fecha', true)
  const iPerf = colIndex(headers, m.performer, 'usuario', false)
  const iApp = colIndex(headers, m.application, 'sistema', false)
  const iDur = colIndex(headers, m.durationMinutes, 'duración', false)
  const chosen = req.dateOrder ?? 'dmy'
  const ORDER_LABEL = { dmy: 'día/mes/año', mdy: 'mes/día/año' } as const

  // El orden día/mes se resuelve una sola vez para todo el archivo, no fila por fila.
  let hintDmy = 0
  let hintMdy = 0
  for (const row of rows) {
    const h = dayMonthHint(row[iTs])
    if (h === 'dmy') hintDmy++
    else if (h === 'mdy') hintMdy++
  }
  const detected = hintDmy && !hintMdy ? 'dmy' : hintMdy && !hintDmy ? 'mdy' : null
  const order = detected ?? chosen
  const mixed = hintDmy > 0 && hintMdy > 0

  let processId: string
  const warnings: string[] = []
  const isNewProcess = !req.processId
  if (req.processId) {
    if (!processExists(db, req.processId)) throw new Error('El proceso elegido ya no existe. Elegí otro o creá uno nuevo.')
    processId = req.processId
  } else if (req.newProcessName && req.newProcessName.trim()) {
    processId = createProcess(db, { name: req.newProcessName.trim(), description: `Creado al importar ${table.fileName}` }).id
  } else throw new Error('Elegí un proceso o escribí el nombre de uno nuevo.')
  const processName = getProcess(db, processId).name

  // Filas que ya están en el proceso por una importación ANTERIOR (otra fuente). No se le agregan las de este
  // archivo: una actividad repetida dentro del mismo archivo es legítima.
  const already = new Set<string>()
  if (!isNewProcess) {
    const prev = all<{ c: string; a: string; t: string }>(
      db,
      `SELECT eo.object_id AS c, e.ocel_type AS a, e.ocel_time AS t FROM event e
       JOIN event_object eo ON eo.event_id = e.ocel_id AND eo.ocel_qualifier = 'case'
       WHERE e.process_id = ? AND e.origin = 'system_log' AND e.level = 'business'`,
      processId
    )
    for (const r of prev) already.add(`${r.c}|${r.t}|${r.a}`)
  }

  let sourceId = ''
  const cache = new Map<string, string>()
  const nextId = idSequence('ev')
  const cases = new Set<string>()
  let events = 0
  const skipped: number[] = []
  const wrongOrder: number[] = []
  let duplicates = 0
  let badDuration = 0
  let minTs: string | null = null
  let maxTs: string | null = null

  rows.forEach((row, idx) => {
    const fileRow = idx + 2 // fila 1 = encabezados
    const caseLabel = cellText(row[iCase])
    const activity = cellText(row[iAct]).replace(/\s+/g, ' ')
    const ts = parseDate(row[iTs], order, mixed)
    if (!caseLabel || !activity || !ts) {
      const h = mixed ? dayMonthHint(row[iTs]) : null
      if (caseLabel && activity && h && h !== order) wrongOrder.push(fileRow)
      else skipped.push(fileRow)
      return
    }
    const caseId = resolveObject(db, 'case', caseLabel, processId, cache)
    if (already.has(`${caseId}|${ts}|${activity}`)) {
      duplicates++
      return
    }
    if (!sourceId) sourceId = createSource(db, 'system_log', table.fileName)
    cases.add(caseId)
    const objects: { id: string; qualifier: 'case' | 'performer' | 'in_application' }[] = [{ id: caseId, qualifier: 'case' }]
    if (iPerf >= 0) {
      const p = cellText(row[iPerf])
      if (p) objects.push({ id: resolveObject(db, 'person', p, null, cache), qualifier: 'performer' })
    }
    if (iApp >= 0) {
      const a = cellText(row[iApp])
      if (a) objects.push({ id: resolveObject(db, 'application', a, null, cache), qualifier: 'in_application' })
    }
    let durationS: number | null = null
    if (iDur >= 0) {
      const raw = row[iDur]
      const min = parseMinutes(raw)
      if (min !== null) durationS = min * 60
      else if (cellText(raw) !== '') badDuration++
    }
    // Solo las columnas mapeadas (caso, actividad, fecha, sistema, duración). Nunca la persona ni columnas sin
    // mapear: la cita puede salir en el informe y esas celdas suelen traer nombres o datos personales.
    const quote = [iCase, iAct, iTs, iApp, iDur]
      .filter((i) => i >= 0)
      .map((i) => cellText(row[i]))
      .filter(Boolean)
      .join(' · ')
      .slice(0, 240)
    const evidenceId = createEvidence(db, sourceId, 'system_log', `fila ${fileRow}`, quote, 1)
    insertEvent(db, {
      id: nextId(),
      type: activity,
      time: ts,
      durationS,
      level: 'business',
      processId,
      sourceId,
      origin: 'system_log',
      evidenceId,
      objects
    })
    events++
    if (!minTs || ts < minTs) minTs = ts
    if (!maxTs || ts > maxTs) maxTs = ts
  })

  // Sin eventos nuevos no se deja una fuente vacía (ni un proceso recién creado sin datos): el error revierte todo.
  if (!events) {
    if (duplicates) {
      throw new Error(`Las ${fmt(duplicates, 0)} fila(s) de ${table.fileName} ya estaban importadas en «${processName}». No se agregó nada.`)
    }
    throw new Error(
      wrongOrder.length
        ? `No se importó ningún evento: las fechas no coinciden con el orden ${ORDER_LABEL[order]} elegido. Probá con el otro orden.`
        : 'No se importó ningún evento. Revisá que las columnas elegidas sean las correctas y el formato de las fechas.'
    )
  }

  if (skipped.length) {
    const ex = skipped.slice(0, 3).join(', ')
    warnings.push(`Se omitieron ${skipped.length} fila(s) sin caso, actividad o fecha válida (por ejemplo: fila ${ex}).`)
  }
  if (detected && detected !== chosen) {
    warnings.push(`Las fechas del archivo están en ${ORDER_LABEL[detected]}; se importaron así aunque estaba elegido ${ORDER_LABEL[chosen]}.`)
  }
  if (wrongOrder.length) {
    const ex = wrongOrder.slice(0, 3).join(', ')
    warnings.push(`Se omitieron ${wrongOrder.length} fila(s) cuya fecha no coincide con el orden ${ORDER_LABEL[order]} elegido (por ejemplo: fila ${ex}). El archivo mezcla los dos órdenes.`)
  }
  if (duplicates) warnings.push(`${fmt(duplicates, 0)} fila(s) ya estaban importadas y se omitieron.`)
  if (badDuration) warnings.push(`${badDuration} fila(s) tienen una duración que no se pudo leer; se importaron sin duración.`)

  const span = minTs && maxTs ? `${String(minTs).slice(0, 10)} a ${String(maxTs).slice(0, 10)}` : 'sin fechas'
  setSourceSummary(db, sourceId, `${fmt(events, 0)} eventos de ${fmt(cases.size, 0)} casos (${span}) · proceso «${processName}»`)
  return { sourceId, events, cases: cases.size, skippedRows: skipped.length + wrongOrder.length, processIds: [processId], warnings }
}
