// Observación de carpetas elegidas durante una grabación: altas, modificaciones, guardados, renombres, movimientos y bajas.
// Se consulta en cada tick (sondeo), igual que los libros: Excel y otros programas guardan escribiendo un temporal y
// reemplazando el archivo, y una vigilancia del sistema pierde el rastro. Comparar listados permite consolidar ese
// reemplazo en un solo "guardado". Solo se anotan el alias de la carpeta y la ruta relativa: nunca la ruta completa ni el contenido.
import type { EvidenceEvent, FileAction, FileEvent, GapEvent, GapReason } from '@shared/evidence'
import { MAX_FOLDER_DEPTH, MAX_FOLDER_ENTRIES } from '@shared/evidence'

export interface FolderEntry {
  /** Ruta relativa a la carpeta, con '/'. */
  rel: string
  /** Identificador del archivo en el disco (nodo en macOS/Linux, índice de archivo en NTFS). Sobrevive a renombres. */
  ino: string
  size: number
  mtimeMs: number
}

export interface FolderFs {
  /** Archivos de la carpeta hasta `maxDepth` niveles. null si no se puede leer; 'limite' si tiene más de `maxEntries`. */
  list(root: string, maxDepth: number, maxEntries: number): Promise<FolderEntry[] | null | 'limite'>
}

export interface WatchedFolder {
  id: string
  alias: string
  /** Ruta completa: solo en memoria y en la configuración local; nunca en la grabación. */
  path: string
}

export interface FolderWatcherDeps {
  fs: FolderFs
  now(): Date
  newId(): string
  /** Paso marcado en este momento. */
  step(): string | null
  /** Evento nuevo o actualizado (un hueco se emite al abrirse y otra vez, con el mismo id, al cerrarse). */
  onEvent(e: EvidenceEvent): void
}

/** Consultas seguidas en que un archivo puede faltar antes de darlo por borrado (≈ 4 s con el tick de 2 s). */
export const MISSING_TICKS = 2

/**
 * Archivos temporales y de sistema que nunca se anotan: bloqueo de Office (~$Libro.xlsx), temporales de Excel
 * (8 caracteres hexadecimales sin extensión, ~WRL0001.tmp, *.tmp), bloqueo de LibreOffice, miniaturas e índices.
 */
export function isTransient(rel: string): boolean {
  const name = rel.split('/').pop() ?? rel
  if (/^~\$/.test(name) || /^~.*\.tmp$/i.test(name) || /\.tmp$/i.test(name)) return true
  if (/^[0-9A-F]{8}$/.test(name)) return true
  if (/^\.~lock\..*#$/.test(name)) return true
  if (/^(\.DS_Store|Thumbs\.db|desktop\.ini|\.localized)$/i.test(name)) return true
  if (/\.(crdownload|partial|download)$/i.test(name)) return true
  return false
}

interface Missing {
  folder: string
  entry: FolderEntry
  since: string
  ticks: number
}

interface Tracked {
  f: WatchedFolder
  entries: Map<string, FolderEntry> | null
  gap: GapEvent | null
}

export interface FolderWatcher {
  /** Toma una referencia nueva de cada carpeta (al empezar o reanudar). No anota lo que ya existía. */
  start(folders: WatchedFolder[]): Promise<void>
  /** Descarta las referencias (pausa o fin). Cierra los huecos abiertos. */
  stop(): void
  poll(): Promise<void>
  active(): boolean
}

const sigOf = (e: FolderEntry): string => `${e.mtimeMs}:${e.size}`
const dirOf = (rel: string): string => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '')

export function createFolderWatcher(deps: FolderWatcherDeps): FolderWatcher {
  let tracked: Tracked[] = []
  let missing = new Map<string, Missing>() // clave: id de carpeta + ruta
  let generation = 0
  let busy = false
  const iso = (): string => deps.now().toISOString()

  function emit(e: EvidenceEvent): void {
    try {
      deps.onEvent(e)
    } catch {
      /* la observación nunca debe romper la grabación */
    }
  }

  function fileEvent(action: FileAction, folder: string, rel: string, from?: { folder: string; rel: string }, at = iso()): FileEvent {
    const ev: FileEvent = { id: deps.newId(), origin: 'carpeta', kind: 'archivo', action, observedAt: at, step: deps.step(), folder, path: rel }
    if (from) {
      ev.fromFolder = from.folder
      ev.fromPath = from.rel
    }
    return ev
  }

  function openGap(t: Tracked, reason: GapReason): void {
    if (t.gap) return
    t.gap = { id: deps.newId(), origin: 'carpeta', kind: 'hueco', observedAt: iso(), step: deps.step(), reason, endedAt: null }
    emit(t.gap)
  }

  function closeGap(t: Tracked): void {
    if (!t.gap) return
    emit({ ...t.gap, endedAt: iso() })
    t.gap = null
  }

  async function pollAll(gen: number): Promise<void> {
    // 1) Leer todas las carpetas antes de comparar: un archivo movido entre dos carpetas elegidas se reconoce por su nodo.
    const fresh: Array<Map<string, FolderEntry> | null> = []
    for (const t of tracked) {
      let list: FolderEntry[] | null | 'limite'
      try {
        list = await deps.fs.list(t.f.path, MAX_FOLDER_DEPTH, MAX_FOLDER_ENTRIES)
      } catch {
        list = null
      }
      if (gen !== generation) return
      if (list === null || list === 'limite') {
        // Sin listado no se sabe qué pasó: al volver se toma una referencia nueva (lo de este tramo queda como hueco).
        openGap(t, list === 'limite' ? 'limite' : 'fuera_de_alcance')
        t.entries = null
        for (const k of [...missing.keys()]) if (k.startsWith(`${t.f.id}|`)) missing.delete(k)
        fresh.push(null)
        continue
      }
      fresh.push(new Map(list.filter((e) => !isTransient(e.rel)).map((e) => [e.rel, e])))
    }

    // Nodos presentes ahora, para reconocer renombres y movimientos.
    const nowByIno = new Map<string, { folder: Tracked; rel: string }>()
    tracked.forEach((t, i) => fresh[i]?.forEach((e, rel) => nowByIno.set(e.ino, { folder: t, rel })))
    const appearedClaimed = new Set<string>() // "idCarpeta|rel" ya explicados por un renombre o movimiento

    // 2) Archivos que faltan: si su nodo aparece con otro nombre es un renombre o movimiento; si no, quedan en espera.
    tracked.forEach((t, i) => {
      const next = fresh[i]
      const prev = t.entries
      if (!next || !prev) return
      for (const [rel, e] of prev) {
        if (next.has(rel)) continue
        const key = `${t.f.id}|${rel}`
        const moved = nowByIno.get(e.ino)
        const wasThereBefore = moved ? moved.folder.entries?.has(moved.rel) : true
        if (moved && !wasThereBefore) {
          const sameDir = moved.folder === t && dirOf(moved.rel) === dirOf(rel)
          emit(fileEvent(sameDir ? 'renombre' : 'movido', moved.folder.f.alias, moved.rel, { folder: t.f.alias, rel }))
          appearedClaimed.add(`${moved.folder.f.id}|${moved.rel}`)
          missing.delete(key)
          continue
        }
        if (!missing.has(key)) missing.set(key, { folder: t.f.id, entry: e, since: iso(), ticks: 0 })
      }
    })

    // 3) Archivos nuevos o cambiados.
    tracked.forEach((t, i) => {
      const next = fresh[i]
      const prev = t.entries
      if (!next) return
      if (!prev) {
        // Primera lectura o vuelta de un hueco: referencia nueva, sin eventos por lo que ya estaba.
        t.entries = next
        closeGap(t)
        return
      }
      for (const [rel, e] of next) {
        const key = `${t.f.id}|${rel}`
        if (appearedClaimed.has(key)) continue
        const before = prev.get(rel)
        const pend = missing.get(key)
        if (pend) {
          // Desapareció y volvió: Excel reemplazó el archivo por el temporal. Un solo guardado lógico.
          missing.delete(key)
          if (pend.entry.ino !== e.ino || sigOf(pend.entry) !== sigOf(e)) emit(fileEvent(pend.entry.ino !== e.ino ? 'guardado' : 'modificacion', t.f.alias, rel))
          continue
        }
        if (!before) {
          emit(fileEvent('alta', t.f.alias, rel))
          continue
        }
        if (before.ino !== e.ino) emit(fileEvent('guardado', t.f.alias, rel))
        else if (sigOf(before) !== sigOf(e)) emit(fileEvent('modificacion', t.f.alias, rel))
      }
      t.entries = next
      closeGap(t)
    })

    // 4) Los que siguen faltando después de la espera se dan por borrados (con la hora en que dejaron de verse).
    for (const [key, m] of missing) {
      const t = tracked.find((x) => x.f.id === m.folder)
      if (!t) {
        missing.delete(key)
        continue
      }
      if (t.gap) continue // carpeta inaccesible: no se sabe si se borró
      m.ticks++
      if (m.ticks >= MISSING_TICKS) {
        missing.delete(key)
        emit(fileEvent('baja', t.f.alias, m.entry.rel, undefined, m.since))
      }
    }
  }

  return {
    async start(folders) {
      generation++
      for (const t of tracked) closeGap(t)
      missing = new Map()
      tracked = folders.map((f) => ({ f, entries: null, gap: null }))
      busy = false
      await this.poll()
    },

    stop() {
      generation++
      for (const t of tracked) {
        closeGap(t)
        t.entries = null
      }
      missing = new Map()
    },

    async poll() {
      if (busy || !tracked.length) return
      busy = true
      const gen = generation
      try {
        await pollAll(gen)
      } catch {
        /* una carpeta con problemas no frena la grabación */
      } finally {
        if (gen === generation) busy = false
      }
    },

    active: () => tracked.length > 0
  }
}

// ---------- Acceso real al disco ----------

/** Lista con `fs/promises`, sin seguir enlaces simbólicos, hasta la profundidad y cantidad máximas. */
export function nodeFolderFs(): FolderFs {
  return {
    async list(root, maxDepth, maxEntries) {
      const { readdir, stat } = await import('fs/promises')
      const { join } = await import('path')
      const out: FolderEntry[] = []
      try {
        const st = await stat(root)
        if (!st.isDirectory()) return null
      } catch {
        return null
      }
      const walk = async (dir: string, rel: string, depth: number): Promise<boolean> => {
        let items
        try {
          items = await readdir(dir, { withFileTypes: true })
        } catch {
          return depth > 0 // una subcarpeta ilegible se saltea; la raíz ilegible es un hueco
        }
        for (const it of items) {
          if (it.isSymbolicLink()) continue
          const r = rel ? `${rel}/${it.name}` : it.name
          if (it.isDirectory()) {
            if (depth + 1 < maxDepth && !(await walk(join(dir, it.name), r, depth + 1))) return false
            continue
          }
          if (!it.isFile()) continue
          try {
            const s = await stat(join(dir, it.name), { bigint: true })
            out.push({ rel: r, ino: String(s.ino), size: Number(s.size), mtimeMs: Number(s.mtimeMs) })
          } catch {
            /* el archivo desapareció mientras se listaba */
          }
          if (out.length > maxEntries) return false
        }
        return true
      }
      const ok = await walk(root, '', 0)
      if (out.length > maxEntries) return 'limite'
      return ok ? out : null
    }
  }
}
