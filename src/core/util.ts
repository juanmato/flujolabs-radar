// Utilidades puras del motor: fechas, números, ids ordenables.
import { randomUUID } from 'node:crypto'

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
export const clamp01 = (v: number): number => clamp(v, 0, 1)
export const round = (v: number, d = 1): number => {
  const f = 10 ** d
  return Math.round(v * f) / f
}
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** Promedio; null si no hay valores. */
export function avg(values: number[]): number | null {
  const ok = values.filter(isNum)
  if (!ok.length) return null
  return ok.reduce((a, b) => a + b, 0) / ok.length
}

/** Entero 1..5 a partir de cualquier número. */
export function to15(v: number, fallback = 3): number {
  if (!isNum(v)) return fallback
  return clamp(Math.round(v), 1, 5)
}

/**
 * Generador de ids que ordenan según el orden de creación dentro de un lote
 * (las vistas de variantes desempatan por id cuando dos eventos tienen la misma hora).
 */
export function idSequence(prefix: string): () => string {
  const batch = randomUUID().replace(/-/g, '').slice(0, 8)
  let n = 0
  return () => `${prefix}_${batch}_${String(n++).padStart(7, '0')}`
}

/** Normaliza una fecha ISO cualquiera a ISO UTC con milisegundos; null si no es válida. */
export function toIso(v: string | number | Date): string | null {
  const d = v instanceof Date ? v : new Date(v)
  const t = d.getTime()
  return Number.isFinite(t) ? d.toISOString() : null
}

export const ms = (iso: string): number => new Date(iso).getTime()

const EXCEL_EPOCH_MS = Date.UTC(1899, 11, 30)

function fromParts(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, msec = 0): string | null {
  if (y < 100) y += 2000
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null
  const t = Date.UTC(y, mo - 1, d, h, mi, s, msec)
  const dt = new Date(t)
  if (dt.getUTCDate() !== d) return null // 31/02 y similares
  return dt.toISOString()
}

function fromNumber(n: number): string | null {
  if (!Number.isFinite(n)) return null
  if (n > 1e11) return toIso(n) // epoch en milisegundos
  if (n > 1e9) return toIso(n * 1000) // epoch en segundos
  if (n > 20000 && n < 80000) return toIso(EXCEL_EPOCH_MS + Math.round(n * 86400000)) // número serie de Excel
  return null
}

// dd/mm/yyyy, d-m-yy, dd.mm.yyyy con hora opcional y AM/PM opcional
const DMY_RE = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})(?:[ T,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([aApP]\.?\s?[mM]\.?)?)?$/

/**
 * Orden día/mes que una fecha numérica deja en evidencia: 'dmy' si el primer número es mayor que 12,
 * 'mdy' si lo es el segundo; null si es ambigua o no tiene ese formato.
 */
export function dayMonthHint(value: unknown): 'dmy' | 'mdy' | null {
  if (typeof value !== 'string') return null
  const m = value.trim().match(DMY_RE)
  if (!m) return null
  const a = +m[1]
  const b = +m[2]
  if (a > 12 && b <= 12) return 'dmy'
  if (b > 12 && a <= 12) return 'mdy'
  return null
}

/**
 * Interpreta una fecha de un registro de sistema y la devuelve en ISO UTC.
 * Acepta ISO, dd/mm/yyyy[ hh:mm[:ss]], yyyy-mm-dd hh:mm, objetos Date, números serie de Excel y epoch.
 * Las fechas sin zona horaria se toman como hora de reloj en UTC (no se convierten desde la hora local).
 * Si una fecha contradice `order` (13/04 con 'mdy') se lee con el otro orden, salvo con `strict`, que devuelve null.
 */
export function parseDate(value: unknown, order: 'dmy' | 'mdy' = 'dmy', strict = false): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return toIso(value)
  if (typeof value === 'number') return fromNumber(value)
  if (typeof value !== 'string') return null
  const s = value.trim()
  if (!s) return null
  if (/^\d+(\.\d+)?$/.test(s)) return fromNumber(Number(s))

  let m = s.match(DMY_RE)
  if (m) {
    const a = +m[1]
    const b = +m[2]
    let day: number
    let month: number
    if (a > 12 && b <= 12) {
      if (strict && order === 'mdy') return null
      ;[day, month] = [a, b]
    } else if (b > 12 && a <= 12) {
      if (strict && order === 'dmy') return null
      ;[day, month] = [b, a]
    } else if (order === 'mdy') [day, month] = [b, a]
    else [day, month] = [a, b]
    let h = m[4] ? +m[4] : 0
    const ampm = m[7]?.toLowerCase()
    if (ampm) {
      if (ampm.startsWith('p') && h < 12) h += 12
      if (ampm.startsWith('a') && h === 12) h = 0
    }
    return fromParts(+m[3], month, day, h, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0)
  }

  // yyyy-mm-dd / yyyy/mm/dd con hora opcional y zona opcional
  m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i)
  if (m) {
    if (m[8]) {
      const iso = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}T${(m[4] ?? '0').padStart(2, '0')}:${m[5] ?? '00'}:${m[6] ?? '00'}${m[7] ? '.' + m[7].slice(0, 3).padEnd(3, '0') : ''}${m[8].toUpperCase() === 'Z' ? 'Z' : m[8].length === 5 ? m[8].slice(0, 3) + ':' + m[8].slice(3) : m[8]}`
      return toIso(iso)
    }
    const frac = m[7] ? Math.round(Number('0.' + m[7]) * 1000) : 0
    return fromParts(+m[1], +m[2], +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0, m[6] ? +m[6] : 0, frac)
  }
  return null
}

/** Interpreta una duración en minutos: "12", "1,5", "00:12" (hh:mm) o "0:12:30". */
export function parseMinutes(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null
  if (value instanceof Date) return null
  const s = String(value).trim()
  if (!s) return null
  const hm = s.match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/)
  if (hm) return +hm[1] * 60 + +hm[2] + (hm[3] ? +hm[3] / 60 : 0)
  const n = Number(s.replace(/\s/g, '').replace(',', '.'))
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** Convierte cualquier celda en texto para mostrar. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return ''
  if (v instanceof Date) return v.toISOString().replace('T', ' ').replace(/:00\.000Z$|\.000Z$|Z$/, '')
  return String(v).trim()
}

/** Número con formato argentino para textos. */
export function fmt(n: number | null | undefined, d = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return 's/d'
  return n.toLocaleString('es-AR', { maximumFractionDigits: d, minimumFractionDigits: 0 })
}

export const pct = (v: number | null | undefined): string => (v === null || v === undefined ? 's/d' : `${Math.round(v * 100)}%`)

/** PRNG determinístico (mulberry32). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Ordena y une intervalos superpuestos. */
export function mergeIntervals(list: [number, number][]): [number, number][] {
  const sorted = [...list].map((iv) => [iv[0], iv[1]] as [number, number]).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const [a, b] of sorted) {
    const last = out[out.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}
