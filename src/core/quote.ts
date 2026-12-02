// Verificación de citas contra el texto de una fuente. Sin dependencias (la usan la extracción y la migración de db).

/** Mínimo de caracteres normalizados para considerar que una cita se puede buscar en el texto. */
export const MIN_QUOTE_CHARS = 5

/** Marcas combinantes (acentos de un texto en Unicode descompuesto, NFD). */
const COMBINING = /[̀-ͯ]/

/** Normaliza para comparar: sin acentos, minúsculas, espacios y comillas unificados. Devuelve también el mapa a posiciones originales. */
function foldWithMap(text: string): { folded: string; map: number[] } {
  let folded = ''
  const map: number[] = []
  let prevSpace = true
  for (let i = 0; i < text.length; i++) {
    let ch = text[i].normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    if (/[\s ]/.test(ch)) ch = ' '
    if (/[«»“”"]/.test(ch)) ch = '"'
    if (/[‘’´`]/.test(ch)) ch = "'"
    for (const c of ch) {
      if (c === ' ' && prevSpace) continue
      folded += c
      map.push(i)
      prevSpace = c === ' '
    }
  }
  return { folded, map }
}

/**
 * Busca una cita en el texto fuente tolerando mayúsculas, acentos (también en Unicode descompuesto), espacios,
 * comillas y puntuación final. Devuelve el fragmento tal como está en el texto, o null si no aparece o si la cita
 * tiene menos de MIN_QUOTE_CHARS caracteres normalizados.
 */
export function findQuote(text: string, quote: string): string | null {
  const q = foldWithMap(String(quote ?? '').trim()).folded.replace(/^["'\s]+|["'.,;:!?…\s]+$/g, '')
  if (q.length < MIN_QUOTE_CHARS || !text) return null
  const { folded, map } = foldWithMap(text)
  const at = folded.indexOf(q)
  if (at < 0) return null
  const start = map[at]
  let end = map[at + q.length - 1] + 1
  // En un texto descompuesto (NFD) el acento de la última letra es otro carácter: se incluye.
  while (end < text.length && COMBINING.test(text[end])) end++
  // Si la cita terminaba con puntuación y el texto también la tiene ahí, se conserva.
  if (/[.,;:!?…]["'»”]?\s*$/.test(quote)) while (end < text.length && /[.,;:!?…]/.test(text[end])) end++
  return text.slice(start, end).trim()
}

/** Marca que lleva en la ref una cita que no se encontró en el texto de su fuente. */
export const UNVERIFIED_MARK = 'cita no verificada'

/** Ref de una cita no verificada a partir de la ref original: "process:X#cita no verificada" o "process:X#paso N · cita no verificada". */
export function unverifiedRef(ref: string): string {
  return `${ref}${ref.includes('#') ? ' · ' : '#'}${UNVERIFIED_MARK}`
}

/** true si la evidencia es una cita que no se encontró en el texto de la fuente: nunca cuenta como respaldo. */
export function isUnverifiedEvidence(e: { ref?: string | null } | null | undefined): boolean {
  return !!e && String(e.ref ?? '').includes(UNVERIFIED_MARK)
}
