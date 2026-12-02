// Exportación de especificaciones: función pura que arma la carpeta (nombre y archivos). El proceso principal
// la escribe en disco.
import type { ProcessDetail, ProjectMeta, ReviewState, Treatment } from '@shared/types'
import { REVIEW_LABELS, TREATMENT_LABELS } from '@shared/types'
import { renderSpecMarkdown, specFileName } from './report'

export const SPECS_FORMAT = 'radar-specs'
export const SPECS_FORMAT_VERSION = 1
export const SPECS_MANIFEST = 'manifiesto.json'
export const SPECS_README = 'LEEME.md'
const APP_NAME = 'Radar de Procesos'
const PREFIX = 'especificaciones'
const MAX_FOLDER = 120
/** Estado cuando el proceso todavía no tiene recomendación. */
export const NO_RECOMMENDATION = 'Sin recomendación todavía'

export interface SpecsManifestFile {
  file: string
  processId: string
  process: string
  treatment: Treatment | null
  reviewState: ReviewState | null
}

export interface SpecsManifest {
  format: typeof SPECS_FORMAT
  version: number
  app: { name: string; version: string }
  project: { id: string; name: string; client: string }
  exportedAt: string
  files: SpecsManifestFile[]
}

/** Parte de nombre de carpeta segura en Windows, macOS y Linux: minúsculas ASCII, números y guiones. */
function slug(s: unknown, max: number): string {
  return String(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '')
}

const two = (n: number): string => String(n).padStart(2, '0')
/** Fecha y hora local "YYYY-MM-DD-HHmm". */
const stamp = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`
/** Fecha y hora legible "DD/MM/YYYY HH:mm". */
const human = (d: Date): string => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`

/** Nombre de la carpeta: especificaciones-<cliente>-<diagnóstico>-<YYYY-MM-DD-HHmm>, como mucho 120 caracteres. */
export function specsFolderName(project: Pick<ProjectMeta, 'name' | 'client'>, now: Date): string {
  const date = stamp(now)
  const room = MAX_FOLDER - PREFIX.length - date.length - 3 // tres guiones
  const client = slug(project?.client, 40)
  const name = slug(project?.name, Math.max(10, room - (client ? client.length + 1 : 0)))
  const parts = [client, name && name !== client ? name : ''].filter(Boolean)
  const middle = parts.length ? parts.join('-') : 'diagnostico'
  return `${PREFIX}-${middle}-${date}`.slice(0, MAX_FOLDER)
}

/** Estado real de una especificación para el índice. */
export function specStateLabel(d: ProcessDetail): string {
  const c = d.candidate
  return c ? (REVIEW_LABELS[c.reviewState] ?? REVIEW_LABELS.pending) : NO_RECOMMENDATION
}

/** Qué hacer con cada estado, para quien construye a partir del índice. */
function stateAdvice(d: ProcessDetail): string {
  const c = d.candidate
  if (!c) return 'todavía no hay tratamiento propuesto: no construir'
  switch (c.reviewState) {
    case 'ready':
      return 'se puede construir'
    case 'validated':
      return 'validada por el equipo'
    case 'rejected':
      return 'la recomendación se descartó: no construir'
    default:
      return 'validar antes de construir'
  }
}

/** Una línea de texto del índice, sin saltos ni caracteres que rompan el Markdown de la lista. */
const inline = (s: unknown): string => String(s ?? '').replace(/\s+/g, ' ').replace(/([\\`*_[\]<>|])/g, '\\$1').trim()

/** Ordena por ahorro (horas recuperables por año) de mayor a menor; los empates conservan el orden recibido. */
function byBenefit(details: ProcessDetail[]): ProcessDetail[] {
  return details
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (b.d.score?.benefitHoursYear ?? -1) - (a.d.score?.benefitHoursYear ?? -1) || a.i - b.i)
    .map((x) => x.d)
}

export function buildSpecsExport(
  project: ProjectMeta,
  details: ProcessDetail[],
  opts: { now: Date; appVersion: string }
): { folderName: string; files: { name: string; content: string }[] } {
  const sorted = byBenefit(details ?? [])
  const specs = sorted.map((d, i) => ({ d, name: specFileName(d, i + 1), content: renderSpecMarkdown(project, d) }))
  const title = [project.client, project.name].map((s) => String(s ?? '').trim()).filter(Boolean)

  const manifest: SpecsManifest = {
    format: SPECS_FORMAT,
    version: SPECS_FORMAT_VERSION,
    app: { name: APP_NAME, version: String(opts.appVersion ?? '') },
    project: { id: project.id, name: project.name, client: project.client },
    exportedAt: opts.now.toISOString(),
    files: specs.map(({ d, name }) => ({
      file: name,
      processId: d.process.id,
      process: d.process.name,
      treatment: d.candidate?.treatment ?? null,
      reviewState: d.candidate?.reviewState ?? null
    }))
  }

  const L: string[] = []
  L.push(`# Especificaciones — ${inline(title.join(' · ') || 'Diagnóstico')}`, '')
  if (project.client) L.push(`- Cliente: ${inline(project.client)}`)
  L.push(`- Diagnóstico: ${inline(project.name || 'sin nombre')}`)
  L.push(`- Exportado el ${human(opts.now)} con ${APP_NAME}${opts.appVersion ? ` ${inline(opts.appVersion)}` : ''}.`, '')
  L.push(
    'Esta carpeta es una foto completa de las especificaciones en el momento de exportarlas: no se actualiza sola. ' +
      'Si hay otra carpeta de especificaciones más nueva de este mismo diagnóstico (mismo cliente y mismo nombre), usá esa.',
    ''
  )
  L.push('## Archivos', '')
  if (!specs.length) L.push('Este diagnóstico todavía no tiene procesos.')
  else L.push('Ordenados por ahorro estimado, de mayor a menor. Construí solo lo que esté «Listo para automatizar» o «Validado».', '')
  for (const { d, name } of specs) {
    const treatment = d.candidate ? TREATMENT_LABELS[d.candidate.treatment] ?? d.candidate.treatment : null
    L.push(`- \`${name}\` — ${inline(d.process.name)}${treatment ? ` — ${inline(treatment)}` : ''} — Estado: ${specStateLabel(d)} (${stateAdvice(d)}).`)
  }
  L.push('', `\`${SPECS_MANIFEST}\` tiene la misma lista en formato de datos (para herramientas).`, '')

  return {
    folderName: specsFolderName(project, opts.now),
    files: [
      ...specs.map(({ name, content }) => ({ name, content })),
      { name: SPECS_MANIFEST, content: JSON.stringify(manifest, null, 2) + '\n' },
      { name: SPECS_README, content: L.join('\n') }
    ]
  }
}

/** true si el texto es el manifiesto de una exportación de especificaciones. Nunca lanza. */
export function isSpecsExportFolder(manifestJsonText: string): boolean {
  try {
    const m: unknown = JSON.parse(String(manifestJsonText ?? ''))
    return !!m && typeof m === 'object' && !Array.isArray(m) && (m as { format?: unknown }).format === SPECS_FORMAT
  } catch {
    return false
  }
}
