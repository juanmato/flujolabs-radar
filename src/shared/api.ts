// Contrato entre la interfaz (renderer) y el proceso principal.
// La interfaz usa `window.radar`. Cada método es un canal IPC "grupo:metodo".
// Todos devuelven Promise; los errores llegan como Error con mensaje en español apto para mostrar.

import type {
  AiStatus, AppInfo, AppSettings, Assessment, Candidate, CandidateInput, CaptureImportResult,
  CollabState, DeclaredStep, ExtractionProposal, ImportResult, LogImportRequest, Mode, NewProject,
  Overview, Process, ProcessDetail, ProcessSummary, ProjectMeta, ProjectPatch, Recording,
  RecordingSummary, SaveResult, Source, StartGuided, StepInput, TablePreview, WindowChoice
} from './types'

export interface RadarApi {
  app: {
    getSettings(): Promise<AppSettings>
    setMode(mode: Mode | null): Promise<AppSettings>
    /** null borra la clave. Se guarda cifrada con el llavero del sistema cuando existe; si no (Linux sin llavero), sin cifrar en un archivo solo legible por el usuario. Ver AppSettings.apiKeyStorage. */
    setApiKey(key: string | null): Promise<AppSettings>
    setModel(model: string): Promise<AppSettings>
    getInfo(): Promise<AppInfo>
    openDataDir(): Promise<void>
  }

  projects: {
    list(): Promise<ProjectMeta[]>
    create(input: NewProject): Promise<ProjectMeta>
    update(projectId: string, patch: ProjectPatch): Promise<ProjectMeta>
    remove(projectId: string): Promise<void>
    /** Crea un proyecto de ejemplo con datos ficticios de las tres fuentes. */
    createDemo(): Promise<ProjectMeta>
    /** Guarda una copia del archivo .sqlite del proyecto (diálogo). */
    exportFile(projectId: string): Promise<SaveResult>
    /** Importa un .sqlite exportado (diálogo). null si se canceló. */
    importFile(): Promise<ProjectMeta | null>
  }

  processes: {
    list(projectId: string): Promise<ProcessSummary[]>
    get(projectId: string, processId: string): Promise<ProcessDetail>
    create(projectId: string, input: { name: string; description?: string; owner?: string }): Promise<Process>
    update(projectId: string, processId: string, patch: { name?: string; description?: string; owner?: string }): Promise<Process>
    remove(projectId: string, processId: string): Promise<void>
    /** Reemplaza la lista completa de pasos declarados, en el orden dado. */
    saveSteps(projectId: string, processId: string, steps: StepInput[]): Promise<DeclaredStep[]>
    saveAssessment(projectId: string, assessment: Assessment): Promise<Assessment>
    saveCandidate(projectId: string, candidate: CandidateInput): Promise<Candidate>
    removeCandidate(projectId: string, processId: string): Promise<void>
    /** Imagen importada de una grabación como data URL ('' si no está). */
    getCaptureImage(projectId: string, recordingId: string, imageId: string): Promise<string>
  }

  sources: {
    list(projectId: string): Promise<Source[]>
    remove(projectId: string, sourceId: string): Promise<void>
    getText(projectId: string, sourceId: string): Promise<string>
    addText(projectId: string, input: { kind: 'interview' | 'document'; name: string; text: string }): Promise<Source>
    /** Diálogo para elegir .txt .md .docx .pdf; devuelve el texto extraído. null si se canceló. */
    pickDocument(): Promise<{ name: string; text: string } | null>
    /** Diálogo para elegir .csv .xlsx; devuelve vista previa y mapeo sugerido. null si se canceló. */
    pickTable(): Promise<TablePreview | null>
    importLog(projectId: string, request: LogImportRequest): Promise<ImportResult>
    /** Diálogo para elegir uno o más .radarcap. null si se canceló. */
    importCapture(projectId: string): Promise<CaptureImportResult | null>
    /** Diálogo para elegir un export JSON de ActivityWatch. null si se canceló. */
    importActivityWatch(projectId: string): Promise<ImportResult | null>
    /** Guarda el archivo .radarkit para los colaboradores (diálogo). */
    exportKit(projectId: string): Promise<SaveResult>
  }

  analysis: {
    overview(projectId: string): Promise<Overview>
    /**
     * Genera recomendaciones por reglas. Sin `processIds`: para los procesos sin recomendación
     * (con `force`, también reemplaza las pendientes o descartadas). Con `processIds`: solo esos procesos.
     * Nunca pisa una recomendación validada o lista.
     */
    suggestByRules(projectId: string, force?: boolean, processIds?: string[]): Promise<Candidate[]>
  }

  ai: {
    status(): Promise<AiStatus>
    /** Prueba la clave con una llamada mínima. Devuelve '' si anda, o el error en lenguaje llano. */
    test(): Promise<string>
    /** Lee una entrevista o documento y propone procesos y pasos. No guarda nada. */
    extract(projectId: string, sourceId: string): Promise<ExtractionProposal>
    /** Guarda una propuesta (editada o no) como procesos, pasos y evidencia. No usa IA. */
    applyExtraction(projectId: string, proposal: ExtractionProposal): Promise<{ created: number; updated: number }>
    /**
     * Pide a la IA una recomendación por proceso leyendo el registro. Las guarda como 'pending'.
     * Sin `processIds` no toca las validadas ni las listas; con `processIds` reemplaza la de esos procesos
     * (la interfaz pide confirmación antes). Si algún proceso falla, guarda los demás y lanza un error que dice cuántos fallaron.
     */
    proposeCandidates(projectId: string, processIds?: string[]): Promise<Candidate[]>
  }

  report: {
    /** HTML completo y autocontenido del informe (para vista previa en un iframe). */
    html(projectId: string): Promise<string>
    exportPdf(projectId: string): Promise<SaveResult>
    exportHtml(projectId: string): Promise<SaveResult>
    /** Una especificación Markdown por proceso, en la carpeta elegida. */
    exportSpecs(projectId: string): Promise<SaveResult>
    exportOcel(projectId: string): Promise<SaveResult>
    exportCsv(projectId: string): Promise<SaveResult>
  }

  collab: {
    getState(): Promise<CollabState>
    acceptConsent(alias: string): Promise<CollabState>
    /** Retira el consentimiento y borra todas las grabaciones locales. */
    revokeConsent(): Promise<CollabState>
    updateConfig(patch: { alias?: string; allowlist?: string[]; allowAll?: boolean }): Promise<CollabState>
    /** Diálogo para elegir el .radarkit de la agencia. */
    importKit(): Promise<CollabState>
    startGuided(input: StartGuided): Promise<CollabState>
    startPassive(): Promise<CollabState>
    markStep(name: string): Promise<CollabState>
    addNote(text: string): Promise<CollabState>
    pause(): Promise<CollabState>
    resume(): Promise<CollabState>
    /** Termina y guarda la grabación. */
    finish(): Promise<CollabState>
    /** Termina sin guardar. */
    discard(): Promise<CollabState>
    /** Ventana chica siempre visible mientras se graba. */
    setCompact(compact: boolean): Promise<CollabState>
    listRecordings(): Promise<RecordingSummary[]>
    getRecording(id: string): Promise<Recording>
    deleteRecording(id: string): Promise<void>
    /** Guarda un .radarcap con las grabaciones elegidas (diálogo). */
    exportCapture(ids: string[]): Promise<SaveResult>
    /** Diálogo para elegir libros .xlsx cuyos guardados se comparan durante una grabación de tarea. */
    pickWorkbooks(): Promise<CollabState>
    removeWorkbook(path: string): Promise<CollabState>
    /** Excluye (o vuelve a incluir) un grupo de cambios en planillas antes de exportar. */
    setBatchExcluded(recordingId: string, batchId: string, excluded: boolean): Promise<Recording>
    /** Diálogo para elegir una carpeta cuyos archivos se observan; `alias` es el nombre con el que figura. */
    pickFolder(alias: string): Promise<CollabState>
    removeFolder(path: string): Promise<CollabState>
    /** Sitios (dominios) donde la extensión del navegador puede informar. */
    setSites(sites: string[]): Promise<CollabState>
    /** Genera un código de vinculación nuevo (la extensión vinculada deja de poder informar). */
    resetBridgeToken(): Promise<CollabState>
    /** Ventanas abiertas para elegir de cuál se toman imágenes. El título solo se muestra para elegir. */
    listWindows(): Promise<WindowChoice[]>
    /** Elige la ventana de imágenes de la grabación en curso, con el nombre con que figura (null la suelta). `onStep`: tomar una imagen al marcar cada paso. */
    chooseWindow(id: string | null, label: string, onStep?: boolean): Promise<CollabState>
    /** Toma una imagen de la ventana elegida dentro de `delaySeconds` (0 = ya). */
    captureImage(delaySeconds: number): Promise<CollabState>
    /** Imagen guardada de una grabación como data URL (para la vista previa local). */
    getImage(recordingId: string, imageId: string): Promise<string>
    /** Borra una imagen del equipo; el evento queda excluido y no se exporta. */
    deleteImage(recordingId: string, imageId: string): Promise<Recording>
    /** Excluye (o vuelve a incluir) un evento de evidencia antes de exportar. */
    setEvidenceExcluded(recordingId: string, eventId: string, excluded: boolean): Promise<Recording>
    /** Se llama cada ~1 s mientras hay una grabación activa, y ante cualquier cambio. Devuelve la función para desuscribirse. */
    onState(callback: (state: CollabState) => void): () => void
  }
}

/** Lista de canales invoke, derivada del contrato. Mantener sincronizada con RadarApi. */
export const CHANNELS = {
  app: ['getSettings', 'setMode', 'setApiKey', 'setModel', 'getInfo', 'openDataDir'],
  projects: ['list', 'create', 'update', 'remove', 'createDemo', 'exportFile', 'importFile'],
  processes: ['list', 'get', 'create', 'update', 'remove', 'saveSteps', 'saveAssessment', 'saveCandidate', 'removeCandidate', 'getCaptureImage'],
  sources: ['list', 'remove', 'getText', 'addText', 'pickDocument', 'pickTable', 'importLog', 'importCapture', 'importActivityWatch', 'exportKit'],
  analysis: ['overview', 'suggestByRules'],
  ai: ['status', 'test', 'extract', 'applyExtraction', 'proposeCandidates'],
  report: ['html', 'exportPdf', 'exportHtml', 'exportSpecs', 'exportOcel', 'exportCsv'],
  collab: ['getState', 'acceptConsent', 'revokeConsent', 'updateConfig', 'importKit', 'startGuided', 'startPassive', 'markStep', 'addNote', 'pause', 'resume', 'finish', 'discard', 'setCompact', 'listRecordings', 'getRecording', 'deleteRecording', 'exportCapture', 'pickWorkbooks', 'removeWorkbook', 'setBatchExcluded', 'pickFolder', 'removeFolder', 'setSites', 'resetBridgeToken', 'listWindows', 'chooseWindow', 'captureImage', 'getImage', 'deleteImage', 'setEvidenceExcluded']
} as const

export const COLLAB_STATE_EVENT = 'collab:state'
