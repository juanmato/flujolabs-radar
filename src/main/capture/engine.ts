// Lógica PURA de grabación (sin Electron, sin disco). Reloj e ids inyectados.
import type { ActiveRecording, CaptureNote, CaptureSegment, CaptureStep, CellBatch, Recording } from '@shared/types'
import type { EvidenceEvent, EvidenceSource } from '@shared/evidence'
import { MAX_BATCHES_PER_RECORDING } from '@shared/cells'
import { MAX_EVENTS_PER_RECORDING } from '@shared/evidence'

/** Libro observado: la ruta solo vive en el estado local (autoguardado); la grabación lleva el nombre. */
export interface EngineWorkbook {
  id: string
  name: string
  path: string
}

export const OTHER_APP = 'Otra aplicación'
export const UNKNOWN_APP = 'Desconocida'
export const IDLE_LIMIT_SECONDS = 60
/** Tope de segundos que un solo tick puede sumar (evita contar el tiempo de una suspensión del equipo). */
const MAX_TICK_SECONDS = 10
const MAX_NOTE_LENGTH = 500
const MAX_STEP_NAME_LENGTH = 120

/** Compara nombres sin mayúsculas ni acentos. */
export function foldName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** Palabras de un nombre ya plegado (sin mayúsculas ni acentos). */
function words(s: string): string[] {
  return foldName(s)
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/** `needle` aparece en `hay` como secuencia de palabras completas. */
function containsWords(hay: string[], needle: string[]): boolean {
  if (!needle.length || needle.length > hay.length) return false
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (needle.every((w, j) => hay[i + j] === w)) return true
  }
  return false
}

/** Largo mínimo (en letras/números) del nombre más corto para aceptar una coincidencia parcial. */
const MIN_PARTIAL_LENGTH = 3

/**
 * ¿La aplicación detectada coincide con un nombre de la lista permitida?
 * Acepta igualdad exacta (sin mayúsculas ni acentos) o que uno contenga al otro como palabras completas
 * ("Word" ⊂ "Microsoft Word"). Para la coincidencia parcial, el nombre corto tiene que tener al menos 3 letras.
 */
export function appMatches(detected: string, allowed: string): boolean {
  const a = foldName(detected)
  const b = foldName(allowed)
  if (!a || !b) return false
  if (a === b) return true
  const wa = words(detected)
  const wb = words(allowed)
  if (!wa.length || !wb.length) return false
  if (wa.join(' ') === wb.join(' ')) return true
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa]
  if (short.join('').length < MIN_PARTIAL_LENGTH) return false
  return containsWords(long, short)
}

export interface EngineDeps {
  now(): Date
  newId(): string
}

export interface TickInput {
  app: string | null
  idleSeconds: number
  clipboardChanged: boolean
  allow: (app: string) => boolean
}

interface OpenSegment {
  app: string
  startedAt: string
  endedAt: string
  activeMs: number
  clipboardChanges: number
}

interface OpenStep {
  name: string
  startedAt: string
}

/** Estado serializable para el autoguardado. */
export interface EngineState {
  id: string
  kind: 'guided' | 'passive'
  /** Diagnóstico del kit cargado al empezar (null si no había kit). */
  projectId?: string | null
  processId: string | null
  processName: string | null
  caseId: string | null
  startedAt: string
  paused: boolean
  elapsedMs: number
  lastTickAt: string
  segments: CaptureSegment[]
  open: OpenSegment | null
  steps: CaptureStep[]
  openStep: OpenStep | null
  notes: CaptureNote[]
  /** Libros observados en esta grabación (vacío si no se mide). */
  cellWorkbooks?: EngineWorkbook[]
  cellBatches?: CellBatch[]
  /** Orígenes de evidencia elegidos (vacío si no se eligió ninguno) y eventos observados. */
  evidenceSources?: EvidenceSource[]
  evidenceEvents?: EvidenceEvent[]
}

export interface StartInfo {
  /** Diagnóstico del kit cargado (null o ausente si se graba sin kit). */
  projectId?: string | null
  processId: string | null
  processName: string | null
  caseId: string | null
  cellWorkbooks?: EngineWorkbook[]
  evidenceSources?: EvidenceSource[]
}

export interface Engine {
  start(kind: 'guided' | 'passive', info: StartInfo): void
  tick(input: TickInput): void
  markStep(name: string): void
  addNote(text: string): void
  pause(): void
  resume(): void
  finish(): Recording
  discard(): void
  snapshot(): ActiveRecording | null
  isActive(): boolean
  isPaused(): boolean
  serialize(): EngineState | null
  restore(state: EngineState | null): void
  /** Agrega un lote de cambios en planillas, o reemplaza el que tenga el mismo id (huecos que se cierran). */
  upsertCellBatch(batch: CellBatch): void
  cellWorkbooks(): EngineWorkbook[]
  cellBatches(): CellBatch[]
  /** Agrega un evento de evidencia o reemplaza el del mismo id (huecos que se cierran). Devuelve false si se alcanzó el máximo. */
  upsertEvidence(e: EvidenceEvent): boolean
  /** Actualiza el estado de un origen elegido (por ejemplo, desconectado). */
  setEvidenceSource(s: EvidenceSource): void
  evidenceSources(): EvidenceSource[]
  evidenceEvents(): EvidenceEvent[]
  /** Paso abierto en este momento (null si no hay). */
  currentStep(): string | null
}

const NO_RECORDING = 'No hay ninguna grabación en curso.'

export function createEngine(deps: EngineDeps): Engine {
  let s: EngineState | null = null

  const iso = () => deps.now().toISOString()
  const secs = (ms: number) => Math.round(ms / 1000)
  const need = (): EngineState => {
    if (!s) throw new Error(NO_RECORDING)
    return s
  }

  function closeSegment(st: EngineState) {
    const o = st.open
    st.open = null
    if (!o) return
    const activeSeconds = secs(o.activeMs)
    if (activeSeconds <= 0) return // los segmentos sin tiempo activo se descartan
    st.segments.push({
      app: o.app,
      startedAt: o.startedAt,
      endedAt: o.endedAt,
      activeSeconds,
      clipboardChanges: o.clipboardChanges
    })
  }

  function closeStep(st: EngineState, at: string) {
    if (!st.openStep) return
    st.steps.push({ name: st.openStep.name, startedAt: st.openStep.startedAt, endedAt: at })
    st.openStep = null
  }

  /** Suma al tiempo transcurrido lo que pasó desde el último tick (con tope). Devuelve los ms acreditados. */
  function accrue(st: EngineState, nowIso: string): number {
    const dt = Math.min(Math.max(Date.parse(nowIso) - Date.parse(st.lastTickAt), 0), MAX_TICK_SECONDS * 1000)
    st.lastTickAt = nowIso
    st.elapsedMs += dt
    return dt
  }

  return {
    start(kind, info) {
      if (s) throw new Error('Ya hay una grabación en curso.')
      const t = iso()
      s = {
        id: deps.newId(),
        kind,
        projectId: info.projectId ?? null,
        processId: info.processId,
        processName: info.processName,
        caseId: info.caseId,
        startedAt: t,
        paused: false,
        elapsedMs: 0,
        lastTickAt: t,
        segments: [],
        open: null,
        steps: [],
        openStep: null,
        notes: [],
        cellWorkbooks: (info.cellWorkbooks ?? []).map((w) => ({ ...w })),
        cellBatches: [],
        evidenceSources: (info.evidenceSources ?? []).map((x) => ({ ...x })),
        evidenceEvents: []
      }
    },

    tick(input) {
      if (!s || s.paused) return
      const t = iso()
      const prev = s.lastTickAt
      const dt = accrue(s, t)

      if (!(input.idleSeconds < IDLE_LIMIT_SECONDS)) {
        closeSegment(s)
        return
      }
      const name =
        input.app == null || input.app.trim() === ''
          ? UNKNOWN_APP
          : input.allow(input.app)
            ? input.app
            : OTHER_APP

      if (s.open && s.open.app !== name) closeSegment(s)
      if (!s.open) {
        s.open = { app: name, startedAt: prev, endedAt: prev, activeMs: 0, clipboardChanges: 0 }
      }
      s.open.activeMs += dt
      s.open.endedAt = t
      if (input.clipboardChanged) s.open.clipboardChanges += 1
    },

    markStep(name) {
      const st = need()
      const n = name.replace(/\s+/g, ' ').trim().slice(0, MAX_STEP_NAME_LENGTH)
      if (!n) throw new Error('Escribí un nombre para el paso.')
      const t = iso()
      // Ningún tramo de aplicación cruza el límite de un paso: se corta acá, para que el tiempo
      // activo de cada paso sea el de sus propios tramos. En pausa no hay tramo abierto ni tiempo que contar.
      if (!st.paused) {
        const dt = accrue(st, t) // mueve lastTickAt: el próximo tramo arranca en t y no se cuenta dos veces
        if (st.open) {
          const app = st.open.app
          st.open.activeMs += dt
          st.open.endedAt = t
          closeSegment(st)
          st.open = { app, startedAt: t, endedAt: t, activeMs: 0, clipboardChanges: 0 }
        }
      }
      closeStep(st, t)
      st.openStep = { name: n, startedAt: t }
    },

    addNote(text) {
      const st = need()
      const n = text.trim().slice(0, MAX_NOTE_LENGTH)
      if (!n) throw new Error('La nota está vacía.')
      st.notes.push({ at: iso(), text: n })
    },

    pause() {
      const st = need()
      if (st.paused) return
      accrue(st, iso())
      closeSegment(st)
      st.paused = true
    },

    resume() {
      const st = need()
      if (!st.paused) return
      st.paused = false
      st.lastTickAt = iso() // el tiempo en pausa no cuenta
    },

    finish() {
      const st = need()
      const t = iso()
      closeSegment(st)
      closeStep(st, t)
      const rec: Recording = {
        id: st.id,
        kind: st.kind,
        projectId: st.projectId ?? null,
        processId: st.processId,
        processName: st.processName,
        caseId: st.caseId,
        startedAt: st.startedAt,
        endedAt: t,
        steps: st.steps,
        segments: st.segments,
        notes: st.notes
      }
      const wbs = st.cellWorkbooks ?? []
      if (wbs.length) {
        // Solo el nombre del archivo: la ruta no sale del estado local.
        rec.cellWorkbooks = wbs.map((w) => ({ id: w.id, name: w.name }))
        rec.cellBatches = (st.cellBatches ?? []).map((b) => (b.kind === 'hueco' && b.endedAt == null ? { ...b, endedAt: t } : b))
      }
      const sources = st.evidenceSources ?? []
      if (sources.length) {
        rec.evidence = {
          version: 1,
          sources: sources.map((x) => ({ ...x })),
          events: (st.evidenceEvents ?? []).map((e) => (e.kind === 'hueco' && e.endedAt == null ? { ...e, endedAt: t } : e))
        }
      }
      s = null
      return rec
    },

    discard() {
      s = null
    },

    isActive: () => s !== null,
    isPaused: () => s?.paused === true,

    snapshot() {
      if (!s) return null
      const t = iso()
      const totals = new Map<string, number>()
      let activeSeconds = 0
      for (const g of s.segments) {
        totals.set(g.app, (totals.get(g.app) ?? 0) + g.activeSeconds)
        activeSeconds += g.activeSeconds
      }
      if (s.open) {
        const o = secs(s.open.activeMs)
        if (o > 0) {
          totals.set(s.open.app, (totals.get(s.open.app) ?? 0) + o)
          activeSeconds += o
        }
      }
      const appTotals = [...totals.entries()]
        .map(([app, seconds]) => ({ app, seconds }))
        .sort((a, b) => b.seconds - a.seconds || a.app.localeCompare(b.app))
      const steps = s.openStep ? [...s.steps, { name: s.openStep.name, startedAt: s.openStep.startedAt, endedAt: t }] : [...s.steps]
      return {
        id: s.id,
        kind: s.kind,
        processName: s.processName,
        caseId: s.caseId,
        startedAt: s.startedAt,
        paused: s.paused,
        elapsedSeconds: secs(s.elapsedMs),
        activeSeconds,
        currentApp: s.open ? s.open.app : null,
        currentStep: s.openStep ? s.openStep.name : null,
        steps,
        notes: [...s.notes],
        appTotals,
        cellWatch: []
      }
    },

    serialize() {
      return s ? (JSON.parse(JSON.stringify(s)) as EngineState) : null
    },

    restore(state) {
      if (!state) {
        s = null
        return
      }
      const st = JSON.parse(JSON.stringify(state)) as EngineState
      st.segments ??= []
      st.steps ??= []
      st.notes ??= []
      st.cellWorkbooks ??= []
      st.cellBatches ??= []
      st.evidenceSources ??= []
      st.evidenceEvents ??= []
      s = st
      closeSegment(s)
      s.paused = true // siempre se recupera en pausa
      s.lastTickAt = iso()
    },

    upsertCellBatch(batch) {
      const st = need()
      const list = (st.cellBatches ??= [])
      const i = list.findIndex((b) => b.id === batch.id)
      if (i >= 0) list[i] = { ...batch }
      else if (list.length < MAX_BATCHES_PER_RECORDING) list.push({ ...batch })
    },

    cellWorkbooks: () => (s?.cellWorkbooks ?? []).map((w) => ({ ...w })),
    cellBatches: () => [...(s?.cellBatches ?? [])],

    upsertEvidence(e) {
      const st = need()
      const list = (st.evidenceEvents ??= [])
      const i = list.findIndex((x) => x.id === e.id)
      if (i >= 0) {
        list[i] = { ...e }
        return true
      }
      if (list.length >= MAX_EVENTS_PER_RECORDING) return false
      list.push({ ...e })
      return true
    },

    setEvidenceSource(src) {
      const st = need()
      const list = (st.evidenceSources ??= [])
      const i = list.findIndex((x) => x.origin === src.origin)
      if (i >= 0) list[i] = { ...src }
    },

    evidenceSources: () => (s?.evidenceSources ?? []).map((x) => ({ ...x })),
    evidenceEvents: () => [...(s?.evidenceEvents ?? [])],
    currentStep: () => s?.openStep?.name ?? null
  }
}
