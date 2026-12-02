// Apertura y cierre de los programas elegidos durante una grabación. Puro: recibe el listado de programas con ventana.
// Solo se anotan los programas de la lista permitida; los demás nunca salen de esta función.
import type { EvidenceEvent, GapEvent, ProgramAction } from '@shared/evidence'

export interface ProgramTrackerDeps {
  now(): Date
  newId(): string
  step(): string | null
  /** ¿El programa está en la lista que eligió el colaborador? */
  allow(app: string): boolean
  onEvent(e: EvidenceEvent): void
  /** La grabación ya anotó los programas abiertos al empezar (grabación recuperada): no se repiten. */
  baselined?: boolean
}

export interface ProgramTracker {
  /**
   * Listado actual (null si no se pudo saber). La primera lectura de la grabación anota los presentes como «ya
   * estaba abierto»; las siguientes, aperturas y cierres. Después de una pausa o un hueco se toma una referencia nueva sin eventos.
   */
  update(running: string[] | null): void
  /** Pausa o fin: descarta la referencia y cierra el hueco abierto. */
  stop(): void
  /** Programas elegidos abiertos ahora (para la interfaz). */
  open(): string[]
}

/** Lecturas seguidas sin listado antes de declarar un hueco (el listado llega cada ~5 s). */
export const PROGRAM_FAIL_LIMIT = 6

export function createProgramTracker(deps: ProgramTrackerDeps): ProgramTracker {
  let ref: Set<string> | null = null
  let baselined = deps.baselined === true
  let fails = 0
  let gap: GapEvent | null = null
  const iso = (): string => deps.now().toISOString()

  const emit = (e: EvidenceEvent): void => {
    try {
      deps.onEvent(e)
    } catch {
      /* nunca rompe la grabación */
    }
  }
  const ev = (action: ProgramAction, app: string): void =>
    emit({ id: deps.newId(), origin: 'programa', kind: 'programa', action, app, observedAt: iso(), step: deps.step() })

  function closeGap(): void {
    if (!gap) return
    emit({ ...gap, endedAt: iso() })
    gap = null
  }

  return {
    update(running) {
      if (running === null) {
        fails++
        if (fails >= PROGRAM_FAIL_LIMIT && !gap) {
          ref = null
          gap = { id: deps.newId(), origin: 'programa', kind: 'hueco', reason: 'desconectado', observedAt: iso(), step: deps.step(), endedAt: null }
          emit(gap)
        }
        return
      }
      fails = 0
      const now = new Set(running.filter((a) => deps.allow(a)))
      if (!ref) {
        if (!baselined) for (const a of [...now].sort()) ev('ya_abierto', a)
        baselined = true
        ref = now
        closeGap()
        return
      }
      for (const a of [...now].sort()) if (!ref.has(a)) ev('abierto', a)
      for (const a of [...ref].sort()) if (!now.has(a)) ev('cerrado', a)
      ref = now
    },

    stop() {
      ref = null
      fails = 0
      closeGap()
    },

    open: () => (ref ? [...ref].sort() : [])
  }
}
