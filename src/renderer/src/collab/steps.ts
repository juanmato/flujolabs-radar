// Lógica pura de la pantalla de grabación (sin React), para poder probarla.

/**
 * Paso que conviene proponer como siguiente: el primer paso del kit todavía sin marcar que viene
 * DESPUÉS del paso actual (así, si la persona salteó uno, se sigue hacia adelante); si no queda
 * ninguno más adelante, el primero sin marcar; si están todos marcados, null.
 */
export function nextStep(done: readonly string[], steps: readonly string[], current: string | null = null): string | null {
  const seen = new Set(done)
  const at = current ? steps.lastIndexOf(current) : -1
  for (let i = at + 1; i < steps.length; i++) if (!seen.has(steps[i])) return steps[i]
  return steps.find((s) => !seen.has(s)) ?? null
}

/** Valor del selector de la ventana chica: lo que eligió la persona (si es válido) o el paso propuesto. */
export function stepSelection(selected: string, steps: readonly string[], next: string | null): string {
  return selected && steps.includes(selected) ? selected : next ?? steps[0] ?? ''
}
