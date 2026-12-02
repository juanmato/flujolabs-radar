// Tipos compartidos entre el proceso principal, el preload y la interfaz.
// No importar nada de Electron ni de Node acá.
import type { CaptureImage, EvidenceEvent, EvidenceOrigin, EvidenceSource, RecordingEvidence } from './evidence'

export type Mode = 'analyst' | 'collaborator'

export interface AppSettings {
  mode: Mode | null
  /** true solo si hay una clave guardada que se puede leer. */
  apiKeySet: boolean
  /** Cómo quedó guardada la clave: cifrada con el llavero del sistema, sin cifrar (Linux sin llavero), ilegible en este equipo, o ninguna. */
  apiKeyStorage: 'none' | 'encrypted' | 'plain' | 'unreadable'
  model: string
}

export interface AppInfo {
  version: string
  platform: 'darwin' | 'win32' | 'linux'
  dataDir: string
}

// ---------- Proyectos ----------

export interface ScoreWeights {
  /** Descuentos máximos del potencial (0..1 cada uno). */
  unstructuredInput: number // 0.30
  nonDigitalInput: number // 0.20
  variability: number // 0.20
  judgment: number // 0.20
  /** Facilidad (puntos sobre 100). */
  perExtraApplication: number // 8
  perInstabilityPoint: number // 10
  perMissingDocPoint: number // 5
  apiBonus: number // 10
  /** Umbrales de recomendación. */
  potentialThreshold: number // 0.60
  easeThreshold: number // 65
}

export const DEFAULT_WEIGHTS: ScoreWeights = {
  unstructuredInput: 0.3,
  nonDigitalInput: 0.2,
  variability: 0.2,
  judgment: 0.2,
  perExtraApplication: 8,
  perInstabilityPoint: 10,
  perMissingDocPoint: 5,
  apiBonus: 10,
  potentialThreshold: 0.6,
  easeThreshold: 65
}

export interface ProjectMeta {
  id: string
  name: string
  client: string
  createdAt: string
  updatedAt: string
  currency: string // 'ARS', 'USD', ...
  hourlyCostDefault: number
  workdaysPerYear: number // 220
  hoursPerDay: number // 8
  /** El analista autorizó enviar textos de este proyecto a la API de IA. */
  aiOptIn: boolean
  weights: ScoreWeights
}

export type ProjectPatch = Partial<Omit<ProjectMeta, 'id' | 'createdAt' | 'updatedAt'>>

export interface NewProject {
  name: string
  client: string
  currency: string
  hourlyCostDefault: number
}

// ---------- Procesos ----------

export interface Process {
  id: string
  name: string
  description: string
  owner: string
  createdAt: string
}

export interface DeclaredStep {
  id: string
  processId: string
  order: number
  activity: string
  role: string
  application: string
  declaredMinutes: number | null
  rule: string
  evidenceId: string | null
}

/** Paso tal como lo edita la interfaz (sin id = nuevo). */
export type StepInput = Omit<DeclaredStep, 'id' | 'processId' | 'order'> & { id?: string }

export interface Assessment {
  processId: string
  ruleBased: number // 1..5 (5 = totalmente basado en reglas)
  stability: number // 1..5 (5 = muy estable)
  majorChangePlanned: boolean
  documentation: number // 1..5
  structuredInputShare: number // 0..1
  digitalInputShare: number // 0..1
  judgmentRequired: number // 1..5 (5 = mucho criterio humano)
  apiAccess: boolean
  reworkRate: number // 0..1
  reviewMinutesPerCase: number
  hourlyCost: number | null // null = usa el del proyecto
  declaredCasesPerMonth: number | null
  declaredMinutesPerCase: number | null
  peopleCount: number | null
  notes: string
}

export type SourceKind = 'interview' | 'document' | 'system_log' | 'screen_capture' | 'activitywatch'

export interface Source {
  id: string
  kind: SourceKind
  name: string
  addedAt: string
  summary: string
  hasText: boolean
}

export interface Evidence {
  id: string
  sourceId: string
  sourceName: string
  sourceType: 'screen' | 'system_log' | 'interview' | 'document'
  ref: string
  quote: string
  confidence: number
}

export interface VariantCount {
  variant: string
  count: number
  origin: 'system_log' | 'screen'
}

export interface DeclaredVsObserved {
  activity: string
  declaredMinutes: number | null
  observedMinutes: number | null // tiempo activo promedio en pantalla
  observedCount: number // veces que se observó la actividad
}

export interface ProcessMetrics {
  processId: string
  sources: { declared: boolean; log: boolean; screen: boolean }
  nCasesLog: number
  nCasesScreen: number
  spanDaysLog: number | null
  casesPerMonthLog: number | null
  minutesPerCaseScreen: number | null // tiempo activo promedio por caso grabado
  minutesPerCaseLog: number | null // solo si el log trae duración
  minutesPerCaseDeclared: number | null // evaluación o suma de pasos
  nPerformers: number
  applications: string[]
  nVariants: number
  topVariantShare: number | null
  variants: VariantCount[]
  clipboardPerCase: number | null
  appSwitchesPerCase: number | null
  declaredVsObserved: DeclaredVsObserved[]
  undeclared: { activity: string; nCases: number }[]
}

export type EaseBand = 'facil' | 'media' | 'dificil'
export type Recommendation = 'priorizar' | 'revisar' | 'diferir' | 'en_espera' | 'sin_datos'
export type ValueSource = 'screen' | 'log' | 'declared' | 'none'

export interface ScoreLine {
  label: string
  /** Puntos que resta (negativo) o suma (positivo). */
  delta: number
  detail: string
}

export interface ProcessScore {
  processId: string
  /** false si nadie guardó la evaluación: los factores de potencial y facilidad son valores supuestos y la recomendación no puede ser 'priorizar'. */
  assessed: boolean
  /** confirmed: una persona guardó la evaluación; extracted: la completó una extracción de IA sin confirmar; none: no hay evaluación (valores por defecto). */
  assessmentState?: 'confirmed' | 'extracted' | 'none'
  casesPerMonth: number | null
  casesSource: ValueSource
  minutesPerCase: number | null
  minutesSource: ValueSource
  hoursYearAsIs: number | null
  potential: number // 0..1
  potentialBreakdown: ScoreLine[] // en puntos porcentuales
  ease: number // 0..100
  easeBreakdown: ScoreLine[]
  easeBand: EaseBand
  benefitHoursYear: number | null
  benefitMoneyYear: number | null
  fteEquivalent: number | null
  hourlyCost: number
  recommendation: Recommendation
  /** Cuántas fuentes respaldan los números. */
  confidence: 'alta' | 'media' | 'baja'
  missing: string[] // datos que faltan, en lenguaje llano
}

export type Treatment =
  | 'eliminate_simplify'
  | 'standardize'
  | 'rule_workflow'
  | 'agent_with_human'
  | 'agent_full'
  | 'assist_human'
  | 'keep_human'
  | 'need_more_info'

export const TREATMENT_LABELS: Record<Treatment, string> = {
  eliminate_simplify: 'Eliminar o simplificar',
  standardize: 'Estandarizar primero',
  rule_workflow: 'Automatizar con reglas',
  agent_with_human: 'Agente de IA con revisión humana',
  agent_full: 'Agente de IA autónomo',
  assist_human: 'Asistir a la persona con IA',
  keep_human: 'Mantener manual',
  need_more_info: 'Falta información'
}

export type ReviewState = 'pending' | 'validated' | 'ready' | 'rejected'

export const REVIEW_LABELS: Record<ReviewState, string> = {
  pending: 'Pendiente de revisión',
  validated: 'Validado',
  ready: 'Listo para automatizar',
  rejected: 'Descartado'
}

export interface Candidate {
  processId: string
  treatment: Treatment
  automatableShare: number | null // 0..1
  rationale: string
  assumptions: string
  evidenceIds: string[]
  reviewState: ReviewState
  origin: 'ai' | 'rules' | 'manual'
  updatedAt: string
}

export type CandidateInput = Omit<Candidate, 'updatedAt'>

export interface ProcessSummary {
  process: Process
  nSteps: number
  metrics: ProcessMetrics
  score: ProcessScore
  candidate: Candidate | null
}

export interface ProcessDetail extends ProcessSummary {
  steps: DeclaredStep[]
  assessment: Assessment
  evidence: Evidence[]
  /** Lotes de cambios en planillas de las grabaciones del proceso, por hora. */
  cellBatches?: ProcessCellBatch[]
  /** Evidencia de las grabaciones del proceso (archivos, programas, imágenes, navegador), por hora. */
  captureEvents?: ProcessCaptureEvent[]
}

/** Evento de evidencia importado, con el caso y el paso de la grabación en que se observó. */
export interface ProcessCaptureEvent {
  recordingId: string
  caseLabel: string | null
  stepName: string | null
  /** Aplicación en primer plano en ese momento, si la grabación la tiene. */
  app: string | null
  event: EvidenceEvent
  /** true si la imagen del evento está guardada en el diagnóstico. */
  hasImage: boolean
}

/** Lote importado, con el caso y el paso de la grabación en que se observó. */
export interface ProcessCellBatch extends Omit<CellBatch, 'excluded'> {
  recordingId: string
  caseLabel: string | null
  /** Paso de la grabación que contiene la hora del lote (o el más cercano). */
  stepName: string | null
}

export interface Overview {
  project: ProjectMeta
  nProcesses: number
  nSources: Record<SourceKind, number>
  totalHoursYearAsIs: number
  totalBenefitHoursYear: number
  totalBenefitMoneyYear: number
  byRecommendation: Record<Recommendation, number>
  top: ProcessSummary[] // ordenados por beneficio
  appUsage: { application: string; activeHours: number; segments: number }[]
}

// ---------- Importación de tablas (registros de sistemas) ----------

export interface LogMapping {
  caseId: string // nombre de columna
  activity: string
  timestamp: string
  performer?: string
  application?: string
  durationMinutes?: string
}

export interface TablePreview {
  token: string // identifica el archivo ya leído en el proceso principal
  fileName: string
  headers: string[]
  rows: string[][] // primeras 20 filas
  rowCount: number
  guess: Partial<LogMapping>
}

export interface LogImportRequest {
  token: string
  mapping: LogMapping
  /** Proceso existente, o nombre para crear uno nuevo. */
  processId?: string
  newProcessName?: string
  /** Si las fechas son ambiguas (03/04/2026): 'dmy' por defecto. */
  dateOrder?: 'dmy' | 'mdy'
}

export interface ImportResult {
  sourceId: string
  events: number
  cases: number
  skippedRows: number
  processIds: string[]
  warnings: string[]
}

// ---------- IA ----------

export interface ExtractedStep {
  activity: string
  role: string
  application: string
  declaredMinutes: number | null
  rule: string
  quote: string
}

export interface ExtractedProcess {
  name: string
  description: string
  owner: string
  /** Proceso existente al que corresponde, si lo hay. */
  matchProcessId: string | null
  steps: ExtractedStep[]
  casesPerMonth: number | null
  minutesPerCase: number | null
  peopleCount: number | null
  ruleBased: number | null // 1..5
  judgmentRequired: number | null // 1..5
  stability: number | null // 1..5
  painPoints: string
  quotes: string[]
}

export interface ExtractionProposal {
  sourceId: string
  processes: ExtractedProcess[]
}

export interface AiStatus {
  configured: boolean
  model: string
}

// ---------- Modo colaborador (captura) ----------

export interface KitProcess {
  id: string
  name: string
  steps: string[]
}

/** Archivo .radarkit que la agencia le manda al colaborador. */
export interface Kit {
  format: 'radarkit'
  version: 1
  projectId: string
  projectName: string
  client: string
  processes: KitProcess[]
  suggestedApps: string[]
}

export interface CaptureSegment {
  app: string // nombre de la aplicación, u 'Otra aplicación' si no está permitida
  startedAt: string
  endedAt: string
  activeSeconds: number
  clipboardChanges: number
}

export interface CaptureStep {
  name: string
  startedAt: string
  endedAt: string
}

export interface CaptureNote {
  at: string
  text: string
}

// ---------- Cambios en planillas ----------
// Un lote describe la diferencia neta entre dos versiones de un libro: hoja, dirección y clase de cambio.
// Nunca lleva valores, fórmulas ni rutas de archivo.

/** alta: celda vacía que pasa a tener contenido; modificacion: cambia el valor; borrado: queda vacía; formula: cambia una fórmula. */
export type CellChangeClass = 'alta' | 'modificacion' | 'borrado' | 'formula'

export interface CellChange {
  /** Dirección en notación A1 (B7). */
  address: string
  change: CellChangeClass
}

export interface SheetCellChanges {
  sheet: string
  /** Identificador de la hoja dentro del libro (sheetId de Excel o gid de Google), si se conoce. */
  sheetId?: string
  changes: CellChange[]
}

export type SheetOperation =
  | { kind: 'hoja_renombrada'; from: string; to: string }
  | { kind: 'hoja_agregada'; sheet: string }
  | { kind: 'hoja_eliminada'; sheet: string }
  | { kind: 'filas_insertadas' | 'filas_eliminadas'; sheet: string; at: number; count: number }
  | { kind: 'columnas_insertadas' | 'columnas_eliminadas'; sheet: string; at: string; count: number }

/** excel_local: libro .xlsx del equipo, comparado entre guardados. google_sheets: contrato preparado, origen todavía no habilitado. */
export type CellOrigin = 'excel_local' | 'google_sheets'

export interface CellBatch {
  /** Identificador estable del lote (se usa para no duplicarlo al reimportar). */
  id: string
  /** version: una versión observada del libro; hueco: un tramo en que no se pudo observar el libro. */
  kind: 'version' | 'hueco'
  origin: CellOrigin
  /** version: hora en que se observó la versión; hueco: desde cuándo no se pudo observar. */
  observedAt: string
  /** Solo huecos: hasta cuándo (null si seguía abierto al terminar). */
  endedAt?: string | null
  /** Solo huecos. */
  reason?: 'ilegible' | 'no_encontrado' | 'demasiado_grande'
  /** Identificador del libro dentro de la grabación. */
  workbookId: string
  /** Nombre del archivo sin carpeta (Excel) o título del documento (Google). */
  workbook: string
  /** Solo Google: identificador del documento. */
  documentId?: string
  /** diferencia_neta: comparación entre dos lecturas (puede reunir ediciones de varias personas); edicion_observada: una edición individual informada por el origen. */
  attribution: 'diferencia_neta' | 'edicion_observada'
  operations: SheetOperation[]
  sheets: SheetCellChanges[]
  /** Total de celdas cambiadas, aunque la lista se haya recortado. */
  total: number
  truncated: boolean
  /** true si no se pudo distinguir una operación estructural de ediciones sueltas. */
  ambiguous: boolean
  /** Solo local: el colaborador lo excluyó y no se exporta. */
  excluded?: boolean
}

export interface CellWorkbookRef {
  id: string
  /** Nombre del archivo sin carpeta. */
  name: string
}

export interface Recording {
  id: string
  kind: 'guided' | 'passive'
  /** Diagnóstico del kit con el que se grabó (null si se grabó sin kit). Sirve para no mezclar capturas de clientes distintos. */
  projectId?: string | null
  processId: string | null
  processName: string | null
  caseId: string | null
  startedAt: string
  endedAt: string
  steps: CaptureStep[]
  segments: CaptureSegment[]
  notes: CaptureNote[]
  /** Libros observados durante la grabación (ausente en capturas anteriores a esta función). */
  cellWorkbooks?: CellWorkbookRef[]
  /** Lotes de cambios en planillas (ausente en capturas anteriores a esta función). */
  cellBatches?: CellBatch[]
  /** Evidencia opcional versionada (carpetas, programas, imágenes, navegador). Ausente en capturas anteriores. */
  evidence?: RecordingEvidence
}

export interface RecordingSummary {
  id: string
  kind: 'guided' | 'passive'
  processName: string | null
  caseId: string | null
  startedAt: string
  endedAt: string
  activeSeconds: number
  nSteps: number
  apps: string[]
}

/** Archivo .radarcap que el colaborador le manda a la agencia. */
export interface CaptureFile {
  format: 'radarcap'
  version: 1
  collaborator: string // alias
  os: string
  exportedAt: string
  recordings: Recording[]
  /** Imágenes revisadas por el colaborador, separadas de los metadatos y unidas por id (ausente si no hay). */
  images?: CaptureImage[]
}

export interface ActiveRecording {
  id: string
  kind: 'guided' | 'passive'
  processName: string | null
  caseId: string | null
  startedAt: string
  paused: boolean
  elapsedSeconds: number
  activeSeconds: number
  currentApp: string | null
  currentStep: string | null
  steps: CaptureStep[]
  notes: CaptureNote[]
  /** Segundos activos por aplicación hasta ahora. */
  appTotals: { app: string; seconds: number }[]
  /** Libros que se observan en esta grabación (vacío si no se activó la medición de planillas). */
  cellWatch?: CellWatchStatus[]
  /** Orígenes de evidencia elegidos para esta grabación y lo observado hasta ahora. */
  evidence?: ActiveEvidence
}

export interface ActiveEvidence {
  sources: EvidenceSource[]
  /** Eventos por origen hasta ahora. */
  counts: Partial<Record<EvidenceOrigin, number>>
  /** Nombre que el colaborador le dio a la ventana elegida para imágenes (null si no eligió). */
  imageWindow: string | null
  /** Imagen programada: segundos que faltan (null si no hay ninguna en espera). */
  imageCountdown: number | null
  /** Últimos eventos (para que el colaborador vea qué se está anotando). */
  recent: EvidenceEvent[]
}

/** Orígenes de evidencia que el colaborador activa al empezar una grabación de tarea. */
export interface EvidenceChoice {
  folders?: boolean
  programs?: boolean
  browser?: boolean
  images?: boolean
}

/** Carpeta elegida por el colaborador (solo local: la ruta nunca se exporta, viaja el alias). */
export interface CollabFolder {
  path: string
  alias: string
}

/** Ventana que se puede elegir para imágenes. El título se muestra solo para elegir y nunca se guarda. */
export interface WindowChoice {
  id: string
  title: string
  thumbnail: string
}

/** Puente local con la extensión del navegador. */
export interface BridgeInfo {
  /** Puerto en 127.0.0.1 (null si no se pudo abrir). */
  port: number | null
  /** Código de vinculación que se pega en la extensión. Solo local. */
  token: string
  /** Última vez que la extensión se comunicó. */
  lastSeenAt: string | null
}

export interface CellWatchStatus {
  id: string
  name: string
  /** leyendo: tomando la referencia; observando: listo; ilegible / no_encontrado / demasiado_grande: hueco abierto; en_pausa: sin referencia. */
  status: 'leyendo' | 'observando' | 'ilegible' | 'no_encontrado' | 'demasiado_grande' | 'en_pausa'
  /** Versiones guardadas observadas en esta grabación. */
  versions: number
  /** Celdas cambiadas en total. */
  cells: number
  /** Huecos de observación en esta grabación. */
  gaps: number
}

/** Libro elegido por el colaborador (solo local: la ruta nunca se exporta). */
export interface CollabWorkbook {
  path: string
  name: string
}

export interface CaptureSupport {
  foregroundApp: boolean
  reason: string // vacío si funciona; explicación en lenguaje llano si no
  /** Se puede saber qué programas elegidos están abiertos (Windows y macOS). */
  programs?: boolean
}

export interface CollabState {
  consentAccepted: boolean
  alias: string
  /** Aplicaciones cuyo nombre se registra; el resto figura como "Otra aplicación". */
  allowlist: string[]
  allowAll: boolean
  kit: Kit | null
  recording: ActiveRecording | null
  /** Aplicaciones vistas alguna vez (para armar la lista permitida). */
  knownApps: string[]
  support: CaptureSupport
  compact: boolean
  /** Libros .xlsx elegidos para medir cambios de celdas. */
  workbooks: CollabWorkbook[]
  /** Carpetas elegidas para observar altas, cambios, renombres y bajas de archivos. */
  folders: CollabFolder[]
  /** Sitios (dominios) donde la extensión del navegador puede informar acciones y solicitudes. */
  sites: string[]
  bridge: BridgeInfo
}

export interface StartGuided {
  processId: string | null
  processName: string
  caseId: string
  /** Medir cambios de celdas en los libros elegidos durante esta grabación. */
  measureCells?: boolean
  /** Orígenes de evidencia adicionales para esta grabación. */
  evidence?: EvidenceChoice
}

export interface CaptureImportResult extends ImportResult {
  recordings: number
  createdProcesses: string[] // nombres de procesos creados automáticamente
}

/** Resultado de un diálogo de guardado/exportación. */
export interface SaveResult {
  saved: boolean
  path: string | null
}

/** Texto legible de la referencia de una evidencia (oculta los identificadores internos). */
export function evidenceRefLabel(ref: string): string {
  const m = /^process:[^#]*(?:#(.*))?$/.exec(ref)
  return m ? (m[1] ?? '').trim() : ref
}
