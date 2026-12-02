// Observación de guardados de libros .xlsx durante una grabación.
// Se consulta en cada tick (sondeo): Excel guarda escribiendo un temporal y reemplazando el archivo, y una
// vigilancia del archivo pierde el rastro con ese reemplazo. La firma (fecha, tamaño, nodo) detecta cualquier versión nueva.
import type { CellBatch, CellWatchStatus, CellWorkbookRef } from '@shared/types'
import { MAX_BATCHES_PER_RECORDING, MAX_WORKBOOK_BYTES } from '@shared/cells'
import { WorkbookTooLargeError, diffWorkbooks, readWorkbook, type WorkbookSnapshot } from './xlsx'

export interface WatchFs {
  /** null si el archivo no existe o no se puede consultar. */
  stat(path: string): Promise<{ mtimeMs: number; size: number; ino: number } | null>
  read(path: string): Promise<Uint8Array>
}

export interface WatchedWorkbook extends CellWorkbookRef {
  /** Ruta completa: solo en memoria y en el autoguardado local; nunca en la grabación exportada. */
  path: string
}

export interface CellWatcherDeps {
  fs: WatchFs
  now(): Date
  newId(): string
  /** Lote nuevo o actualizado (un hueco se emite al abrirse y otra vez, con el mismo id, al cerrarse). */
  onBatch(batch: CellBatch): void
}

/** Lecturas fallidas seguidas antes de declarar un hueco de observación (≈ 6 s con el tick de 2 s). */
export const FAIL_LIMIT = 3

type Failure = 'ilegible' | 'no_encontrado' | 'demasiado_grande'

interface Tracked {
  wb: WatchedWorkbook
  ref: WorkbookSnapshot | null
  refSig: string | null
  /** Firma vista en el tick anterior: una versión se lee recién cuando la firma se repite (archivo estable). */
  seenSig: string | null
  failures: number
  lastFailure: Failure | null
  gap: CellBatch | null
  status: CellWatchStatus['status']
}

export interface CellWatcher {
  /** Toma una referencia nueva de cada libro. Reemplaza cualquier observación anterior. */
  start(workbooks: WatchedWorkbook[], prior?: CellBatch[]): Promise<void>
  /** Descarta las referencias (pausa o fin). Cierra los huecos abiertos. */
  stop(): void
  /** Revisa si hay versiones nuevas. Procesa los libros en orden; nunca lanza. */
  poll(): Promise<void>
  /** Fin de la grabación: descarta libros, referencias y contadores. */
  reset(): void
  status(): CellWatchStatus[]
  active(): boolean
}

const sigOf = (s: { mtimeMs: number; size: number; ino: number }): string => `${s.mtimeMs}:${s.size}:${s.ino}`

export function createCellWatcher(deps: CellWatcherDeps): CellWatcher {
  let tracked: Tracked[] = []
  /** Cambia en cada start/stop: una lectura que termina después de una pausa se descarta. */
  let generation = 0
  /** Las revisiones van en fila: cada versión se procesa en orden y nunca dos a la vez. */
  let chain: Promise<void> = Promise.resolve()
  let pending = 0
  const enqueue = (fn: () => Promise<void>): Promise<void> => {
    pending++
    chain = chain
      .then(fn)
      .catch(() => {})
      .finally(() => {
        pending--
      })
    return chain
  }
  /** Contadores por libro para la grabación entera (sobreviven a pausas). */
  const counts = new Map<string, { versions: number; cells: number; gaps: number }>()
  let emitted = 0

  const iso = (): string => deps.now().toISOString()
  const countOf = (id: string): { versions: number; cells: number; gaps: number } => {
    let c = counts.get(id)
    if (!c) counts.set(id, (c = { versions: 0, cells: 0, gaps: 0 }))
    return c
  }

  function emit(b: CellBatch, isNew: boolean): void {
    if (isNew) {
      if (emitted >= MAX_BATCHES_PER_RECORDING) return
      emitted++
    }
    try {
      deps.onBatch(b)
    } catch {
      /* la observación nunca debe romper la grabación */
    }
  }

  function openGap(t: Tracked, reason: Failure): void {
    t.status = reason
    if (t.gap) return
    t.gap = {
      id: deps.newId(),
      kind: 'hueco',
      origin: 'excel_local',
      observedAt: iso(),
      endedAt: null,
      reason,
      workbookId: t.wb.id,
      workbook: t.wb.name,
      attribution: 'diferencia_neta',
      operations: [],
      sheets: [],
      total: 0,
      truncated: false,
      ambiguous: false
    }
    countOf(t.wb.id).gaps++
    emit(t.gap, true)
  }

  function closeGap(t: Tracked): void {
    if (!t.gap) return
    const g = { ...t.gap, endedAt: iso() }
    t.gap = null
    emit(g, false)
  }

  /** `sig`: firma del archivo que no se pudo leer; si no cambia, el próximo tick reintenta la lectura enseguida. */
  function fail(t: Tracked, reason: Failure, sig: string | null = null): void {
    t.failures++
    t.lastFailure = reason
    t.seenSig = sig
    if (reason === 'demasiado_grande' || t.failures >= FAIL_LIMIT) openGap(t, reason)
  }

  async function readSnapshot(t: Tracked, size: number): Promise<WorkbookSnapshot | Failure> {
    if (size > MAX_WORKBOOK_BYTES) return 'demasiado_grande'
    try {
      const bytes = await deps.fs.read(t.wb.path)
      if (bytes.byteLength > MAX_WORKBOOK_BYTES) return 'demasiado_grande'
      return readWorkbook(bytes)
    } catch (e) {
      return e instanceof WorkbookTooLargeError ? 'demasiado_grande' : 'ilegible'
    }
  }

  async function check(t: Tracked, gen: number): Promise<void> {
    const st = await deps.fs.stat(t.wb.path)
    if (gen !== generation) return
    if (!st) {
      fail(t, 'no_encontrado')
      return
    }
    const sig = sigOf(st)
    if (t.ref && sig === t.refSig) {
      // Misma versión que la referencia: si había un hueco (archivo movido y devuelto), se cierra sin lote.
      t.failures = 0
      t.seenSig = sig
      if (t.gap) closeGap(t)
      t.status = 'observando'
      return
    }
    // Versión nueva: se espera a que la firma se repita en dos consultas seguidas (guardado terminado).
    // La primera referencia se toma enseguida.
    if (t.ref && sig !== t.seenSig) {
      t.seenSig = sig
      return
    }
    const snap = await readSnapshot(t, st.size)
    if (gen !== generation) return
    if (typeof snap === 'string') {
      fail(t, snap, sig)
      return
    }
    // Si cambió mientras se leía, se descarta y se espera a que se estabilice.
    const after = await deps.fs.stat(t.wb.path)
    if (gen !== generation) return
    if (!after || sigOf(after) !== sig) {
      t.seenSig = after ? sigOf(after) : null
      return
    }
    const prev = t.ref
    // La diferencia se calcula antes de mover la referencia: si falla, la versión no se pierde en silencio
    // (se reintenta y, si persiste, queda un hueco visible).
    let d: ReturnType<typeof diffWorkbooks> | null = null
    if (prev) {
      try {
        d = diffWorkbooks(prev, snap)
      } catch {
        fail(t, 'ilegible', sig)
        return
      }
    }
    t.failures = 0
    t.lastFailure = null
    t.seenSig = sig
    t.ref = snap
    t.refSig = sig
    t.status = 'observando'
    if (t.gap) closeGap(t)
    if (!prev || !d) return // primera referencia: nada que comparar
    const c = countOf(t.wb.id)
    c.versions++
    c.cells += d.total
    emit(
      {
        id: deps.newId(),
        kind: 'version',
        origin: 'excel_local',
        observedAt: iso(),
        workbookId: t.wb.id,
        workbook: t.wb.name,
        attribution: 'diferencia_neta',
        operations: d.operations,
        sheets: d.sheets,
        total: d.total,
        truncated: d.truncated,
        ambiguous: d.ambiguous
      },
      true
    )
  }

  function stop(): void {
    generation++
    for (const t of tracked) {
      closeGap(t)
      t.ref = null
      t.refSig = null
      t.seenSig = null
      t.failures = 0
      t.status = 'en_pausa'
    }
  }

  async function pollAll(): Promise<void> {
    const gen = generation
    for (const t of tracked) {
      if (gen !== generation) return
      try {
        await check(t, gen)
      } catch {
        /* un libro con problemas no frena a los demás */
      }
    }
  }

  return {
    async start(workbooks, prior = []) {
      generation++
      for (const t of tracked) closeGap(t)
      // Contadores de una grabación recuperada: siguen desde lo que ya estaba guardado.
      if (!counts.size) {
        for (const b of prior) {
          const c = countOf(b.workbookId)
          if (b.kind === 'hueco') c.gaps++
          else {
            c.versions++
            c.cells += b.total
          }
        }
        emitted = Math.min(prior.length, MAX_BATCHES_PER_RECORDING)
      }
      tracked = workbooks.map((wb) => ({ wb, ref: null, refSig: null, seenSig: null, failures: 0, lastFailure: null, gap: null, status: 'leyendo' as const }))
      await enqueue(pollAll)
    },

    stop,

    async poll() {
      if (pending > 0 || !tracked.length) return
      await enqueue(pollAll)
    },

    reset() {
      stop()
      tracked = []
      counts.clear()
      emitted = 0
    },

    status() {
      return tracked.map((t) => ({ id: t.wb.id, name: t.wb.name, status: t.status, ...countOf(t.wb.id) }))
    },

    active() {
      return tracked.length > 0
    }
  }
}
