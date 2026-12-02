// Lógica pura y textos del modo colaborador (sin React), para poder probarlos.
import type { CollabState } from '@shared/types'

/**
 * Explicación que acompaña al motivo (support.reason) cuando la app no puede ver qué aplicación está en primer
 * plano. El colaborador no carga nada en Radar: si usa ActivityWatch, la exportación va directo a la agencia.
 */
export const FOREGROUND_UNSUPPORTED_NOTE: readonly string[] = [
  'Igual podés grabar tus pasos y tiempos; lo único que no va a quedar es en qué aplicación estabas.',
  'Si la agencia te pide usar ActivityWatch (un programa gratuito que registra el uso de aplicaciones), su exportación se la mandás directamente a la agencia.',
  'A diferencia de Radar, esa exportación incluye los títulos de las ventanas; la agencia los descarta al importarla.'
]

/** Aviso que se muestra cuando se recupera una grabación en pausa después de que la aplicación se cerró. */
export const RECOVERED_PAUSE_NOTICE = 'Se recuperó tu grabación en pausa porque la aplicación se cerró. Revisá si querés seguir o terminarla.'
/** Versión corta para la ventana chica (el texto completo queda como ayuda al pasar el mouse). */
export const RECOVERED_PAUSE_SHORT = 'Grabación recuperada en pausa: ¿seguís o la terminás?'

/**
 * ¿La grabación del primer estado que se cargó viene recuperada? No hay forma directa de saberlo: si la primera vez
 * que se carga el estado ya hay una grabación en pausa, no se pausó en esta sesión. Devuelve el id de esa grabación
 * (para dejar de avisar cuando cambie) o null.
 */
export function recoveredPausedId(firstState: Pick<CollabState, 'recording'> | null | undefined): string | null {
  const rec = firstState?.recording
  return rec && rec.paused ? rec.id : null
}

/** El aviso sigue mientras sea la misma grabación y siga en pausa; al reanudarla o terminarla se va para siempre. */
export function keepRecoveredNotice(recoveredId: string | null, state: Pick<CollabState, 'recording'> | null | undefined): boolean {
  const rec = state?.recording
  return !!recoveredId && !!rec && rec.id === recoveredId && rec.paused
}
