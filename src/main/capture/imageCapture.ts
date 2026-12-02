// Imágenes de UNA ventana elegida explícitamente por el colaborador, tomadas solo cuando él lo pide (botón, o al
// marcar un paso si lo activó). No hay disparo por clics: detectar clics en otras aplicaciones exige un gancho global
// del mouse, que esta aplicación no usa. El título de la ventana se muestra solo para elegirla y nunca se guarda.
import type { EvidenceEvent, ImageEvent } from '@shared/evidence'
import { MAX_IMAGES_PER_RECORDING } from '@shared/evidence'

export interface GrabbedImage {
  jpeg: Uint8Array
  width: number
  height: number
}

export interface ImageCaptureDeps {
  /** Imagen actual de la ventana, o null si ya no existe, está minimizada o vacía. */
  grab(windowId: string): Promise<GrabbedImage | null>
  /** Guarda los bytes en el equipo (separados de los metadatos). */
  save(recordingId: string, imageId: string, bytes: Uint8Array): void
  now(): Date
  newId(): string
  step(): string | null
  onEvent(e: EvidenceEvent): void
  setTimer(fn: () => void, ms: number): unknown
  clearTimer(t: unknown): void
}

export interface ImageCapturer {
  choose(windowId: string | null, label: string): void
  chosen(): { id: string; label: string } | null
  /** Programa una imagen dentro de `delaySeconds` (0 = enseguida). Reemplaza la que estuviera en espera. */
  schedule(recordingId: string, delaySeconds: number, trigger: ImageEvent['trigger']): Promise<void>
  /** Segundos que faltan para la imagen en espera, o null. */
  countdown(): number | null
  /** Pausa, bloqueo o fin: cancela la imagen en espera (se descarta). */
  cancel(): void
  /** Fin de la grabación: olvida la ventana y el contador. */
  reset(prior?: number): void
  taken(): number
}

export const MAX_DELAY_SECONDS = 10

export function createImageCapturer(deps: ImageCaptureDeps): ImageCapturer {
  let win: { id: string; label: string } | null = null
  let pending: { timer: unknown; at: number } | null = null
  let count = 0
  let generation = 0
  const iso = (): string => deps.now().toISOString()

  const emit = (e: EvidenceEvent): void => {
    try {
      deps.onEvent(e)
    } catch {
      /* nunca rompe la grabación */
    }
  }
  const gap = (reason: 'fuera_de_alcance' | 'limite'): void => {
    const t = iso()
    emit({ id: deps.newId(), origin: 'imagen', kind: 'hueco', reason, observedAt: t, endedAt: t, step: deps.step() })
  }

  async function take(recordingId: string, trigger: ImageEvent['trigger'], gen: number): Promise<void> {
    const w = win
    if (!w) return
    if (count >= MAX_IMAGES_PER_RECORDING) {
      gap('limite')
      return
    }
    let img: GrabbedImage | null = null
    try {
      img = await deps.grab(w.id)
    } catch {
      img = null
    }
    // Se pausó, se terminó o se cambió de ventana mientras se tomaba: la imagen se descarta.
    if (gen !== generation || !win || win.id !== w.id) return
    if (!img || !img.jpeg.byteLength) {
      gap('fuera_de_alcance')
      return
    }
    const imageId = deps.newId()
    try {
      deps.save(recordingId, imageId, img.jpeg)
    } catch {
      gap('fuera_de_alcance')
      return
    }
    count++
    emit({
      id: deps.newId(),
      origin: 'imagen',
      kind: 'imagen',
      imageId,
      window: w.label,
      trigger,
      mime: 'image/jpeg',
      width: img.width,
      height: img.height,
      bytes: img.jpeg.byteLength,
      observedAt: iso(),
      step: deps.step()
    })
  }

  function cancel(): void {
    generation++
    if (pending) deps.clearTimer(pending.timer)
    pending = null
  }

  return {
    choose(windowId, label) {
      cancel()
      const l = label.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Ventana de trabajo'
      win = windowId ? { id: windowId, label: l } : null
    },
    chosen: () => (win ? { ...win } : null),

    async schedule(recordingId, delaySeconds, trigger) {
      if (!win) throw new Error('Primero elegí la ventana de la que se toman las imágenes.')
      cancel()
      const gen = generation
      const d = Math.max(0, Math.min(MAX_DELAY_SECONDS, Math.round(delaySeconds)))
      if (d === 0) return take(recordingId, trigger, gen)
      // Con espera, vuelve enseguida: la imagen se toma cuando vence el contador (salvo que se cancele antes).
      const timer = deps.setTimer(() => {
        pending = null
        void take(recordingId, trigger, gen)
      }, d * 1000)
      pending = { timer, at: deps.now().getTime() + d * 1000 }
    },

    countdown() {
      if (!pending) return null
      return Math.max(0, Math.ceil((pending.at - deps.now().getTime()) / 1000))
    },

    cancel,

    reset(prior = 0) {
      cancel()
      win = null
      count = prior
    },

    taken: () => count
  }
}
