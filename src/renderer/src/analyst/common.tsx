// Utilidades compartidas del modo analista: contexto del proyecto, formato, números y piezas chicas.
import { createContext, useContext, type ReactNode } from 'react'
import type {
  AppSettings, EaseBand, ProcessMetrics, ProjectMeta, Recommendation, ReviewState, Source, SourceKind,
  ExtractionProposal, ValueSource, SaveResult
} from '@shared/types'
import { Badge } from '../ui'
import { assessmentLabel, assessmentStatus, interpretedText, isUnassessed, parseNum, type ProcDraft } from './logic'

// ---------- Navegación ----------
export type Section = 'resumen' | 'fuentes' | 'procesos' | 'prioridades' | 'informe' | 'ajustes'
export interface Nav { section: Section; processId?: string }

export interface ExtractionJob {
  sourceId: string
  sourceName: string
  status: 'running' | 'done'
  proposal?: ExtractionProposal
  /** Lo que el analista ya corrigió en la revisión, para retomarlo después de cerrar la ventana. */
  draft?: ProcDraft[]
  startedAt: number
}

export interface ProjectCtxValue {
  project: ProjectMeta
  settings: AppSettings
  /** Cambia cada vez que algo se modifica: las vistas lo usan como dependencia para recargar. */
  version: number
  /** Marca que hubo cambios: recarga contadores, proyecto y vistas. */
  refresh: () => void
  setProject: (p: ProjectMeta) => void
  go: (nav: Nav) => void
  /** Como `go`, pero si hay cambios sin guardar en cualquier parte pregunta antes y ofrece descartarlos. */
  guardedGo: (nav: Nav) => void
  /** Pasa por los avisos de IA (clave y consentimiento) y después ejecuta `run`. */
  withAi: (kind: 'extract' | 'propose', run: () => void) => void
  extractions: Record<string, ExtractionJob>
  startExtraction: (source: Source) => void
  reviewExtraction: (sourceId: string) => void
  /** Muestra un aviso con la ruta guardada (nada si se canceló). */
  saved: (r: SaveResult, what: string) => void
  /** El detalle de proceso avisa si tiene cambios sin guardar (equivale a `markUnsaved('process', dirty)`). */
  setDirty: (dirty: boolean) => void
  /**
   * Partes con cambios sin guardar (por ejemplo "Supuestos y pesos" o la entrevista a medio cargar), identificadas
   * por `key`. Mientras haya alguna, se pide confirmación al cerrar la ventana y al navegar dentro del diagnóstico
   * (barra lateral, Ajustes, Todos los diagnósticos, Cambiar de modo y `guardedGo`). Cada parte limpia su marca
   * al desmontarse.
   */
  markUnsaved: (key: string, dirty: boolean) => void
}

export const ProjectCtx = createContext<ProjectCtxValue | null>(null)
export function useProject(): ProjectCtxValue {
  const v = useContext(ProjectCtx)
  if (!v) throw new Error('ProjectCtx faltante')
  return v
}

// ---------- Números ----------
// La lógica vive en logic.ts (sin React) para poder probarla.
export { parseNum, readNum, numStr, pctStr, interpretedText } from './logic'

/**
 * Pista para un campo numérico: el texto de ayuda de siempre y, al lado, cómo se va a leer lo escrito
 * ("Se toma como 8.500"). Sirve para detectar a tiempo un punto de miles o una coma decimal mal puestos.
 */
export function NumHint({ raw, unit, children }: { raw: string; unit?: string; children?: ReactNode }) {
  const read = interpretedText(raw)
  if (!read) return <>{children}</>
  const bad = Number.isNaN(parseNum(raw))
  return (
    <>
      {children}{children ? ' ' : ''}
      <b className="a-num-read" style={{ color: bad ? 'var(--bad)' : 'var(--text-2)' }} data-testid="num-read">
        {bad ? `${read}. Usá coma para los decimales.` : `Se toma como ${read}${unit ? ` ${unit}` : ''}.`}
      </b>
    </>
  )
}

// ---------- Etiquetas en lenguaje llano ----------
export const REC_LABELS: Record<Recommendation, string> = {
  priorizar: 'Priorizar',
  revisar: 'Revisar',
  diferir: 'Diferir',
  en_espera: 'En espera',
  sin_datos: 'Faltan datos'
}
const REC_TONES: Record<Recommendation, 'ok' | 'info' | 'neutral' | 'warn'> = {
  priorizar: 'ok', revisar: 'info', diferir: 'neutral', en_espera: 'warn', sin_datos: 'neutral'
}
export function RecBadge({ rec }: { rec: Recommendation }) {
  return <Badge tone={REC_TONES[rec]}>{REC_LABELS[rec]}</Badge>
}

/** Marca "Sin evaluar" junto al puntaje cuando nadie guardó la evaluación del proceso (valores de una entrevista sin confirmar o supuestos). */
export function UnassessedBadge({ score }: { score: { assessed?: boolean; missing?: string[]; assessmentState?: 'confirmed' | 'extracted' | 'none' } }) {
  if (!isUnassessed(score)) return null
  const extracted = assessmentStatus(score) === 'unconfirmed'
  return <span title={extracted ? 'Los valores salen de una entrevista y nadie los confirmó todavía.' : 'Todavía no hay evaluación: los valores son supuestos.'} data-testid="unassessed-badge"><Badge tone="warn">{assessmentLabel(score)}</Badge></span>
}
/** Recomendación del puntaje con la marca "Sin evaluar" al lado si corresponde. */
export function ScoreRecBadge({ score }: { score: { recommendation: Recommendation; assessed?: boolean; missing?: string[]; assessmentState?: 'confirmed' | 'extracted' | 'none' } }) {
  return <span className="row" style={{ gap: 4, display: 'inline-flex', flexWrap: 'wrap' }}><RecBadge rec={score.recommendation} /><UnassessedBadge score={score} /></span>
}

export const BAND_LABELS: Record<EaseBand, string> = { facil: 'Fácil', media: 'Media', dificil: 'Difícil' }
export function BandBadge({ band }: { band: EaseBand }) {
  return <Badge tone={band === 'facil' ? 'ok' : band === 'media' ? 'warn' : 'bad'}>{BAND_LABELS[band]}</Badge>
}

const REVIEW_SHORT: Record<ReviewState, string> = { pending: 'Pendiente', validated: 'Validado', ready: 'Listo', rejected: 'Descartado' }
export function ReviewBadge({ state }: { state: ReviewState | null | undefined }) {
  if (!state) return <span className="muted small">Sin recomendación</span>
  const tone = state === 'pending' ? 'warn' : state === 'validated' ? 'info' : state === 'ready' ? 'ok' : 'neutral'
  return <Badge tone={tone}>{REVIEW_SHORT[state]}</Badge>
}

export const VALUE_SOURCE_LABELS: Record<ValueSource, string> = {
  screen: 'medido en pantalla',
  log: 'del registro del sistema',
  declared: 'según lo contado',
  none: 'sin dato'
}

export const SOURCE_KIND_LABELS: Record<SourceKind, string> = {
  interview: 'Entrevista',
  document: 'Documento',
  system_log: 'Registro del sistema',
  screen_capture: 'Captura de pantalla',
  activitywatch: 'ActivityWatch'
}
const SOURCE_KIND_TONES: Record<SourceKind, 'accent' | 'info' | 'warn' | 'ok' | 'neutral'> = {
  interview: 'accent', document: 'accent', system_log: 'info', screen_capture: 'ok', activitywatch: 'ok'
}
export function SourceKindBadge({ kind }: { kind: SourceKind }) {
  return <Badge tone={SOURCE_KIND_TONES[kind]}>{SOURCE_KIND_LABELS[kind]}</Badge>
}

/** Tres etiquetas: Contado / Registro / Pantalla, encendidas si hay datos. */
export function SourceDots({ sources }: { sources: ProcessMetrics['sources'] }) {
  const items: [string, boolean, string][] = [
    ['Contado', sources.declared, 'Hay pasos o datos contados en entrevistas'],
    ['Registro', sources.log, 'Hay un registro del sistema'],
    ['Pantalla', sources.screen, 'Hay tiempo activo medido en pantalla']
  ]
  return (
    <span className="a-dots">
      {items.map(([label, on, title]) => (
        <span key={label} className={`a-dot ${on ? 'on' : ''}`} title={on ? title : `Sin datos: ${label.toLowerCase()}`}>
          <i aria-hidden="true" />{label}
          <span className="a-sr">{on ? ' (con datos)' : ' (sin datos)'}</span>
        </span>
      ))}
    </span>
  )
}

/** Pestañas con data-testid por pestaña (las de ui/ no los permiten). */
export function TestTabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: ReactNode }[]; value: T; onChange: (id: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={t.id === value} data-testid={`tab-${t.id}`}
          className={`tab ${t.id === value ? 'active' : ''}`} onClick={() => onChange(t.id)}>{t.label}</button>
      ))}
    </div>
  )
}

/** Grupo con etiqueta que NO es un <label> (para Scale, checkboxes o input + botón). */
export function Group({ id, label, hint, children }: { id: string; label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="field" role="group" aria-labelledby={id}>
      <span className="label" id={id}>{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </div>
  )
}

/** Barra horizontal simple con valor 0..1. */
export function MiniBar({ value, tone }: { value: number; tone?: 'accent' | 'info' | 'ok' | 'warn' }) {
  const w = Math.max(0, Math.min(1, value)) * 100
  return <div className={`bar a-bar-${tone ?? 'accent'}`}><span style={{ width: `${w}%` }} /></div>
}

export const CURRENCIES = ['ARS', 'USD', 'EUR', 'UYU', 'CLP', 'MXN', 'COP', 'PEN', 'BRL']

export function sumSources(n: Record<SourceKind, number>): number {
  return Object.values(n).reduce((a, b) => a + b, 0)
}
