import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'fs'
import { dirname, join } from 'path'
import { tmpdir } from 'os'
import type { RadarApi } from '@shared/api'
import { CHANNELS, COLLAB_STATE_EVENT } from '@shared/api'
import type { AppSettings, Candidate, Mode, SaveResult } from '@shared/types'
import { createCore, type Core } from '../core'
import { renderRankingCsv, renderReportHtml } from '../core/report'
import { buildSpecsExport, isSpecsExportFolder } from '../core/specsExport'
import { createCollabService } from './capture/collab'
import { DEFAULT_MODEL, MODELS, extractProcesses, proposeCandidate, testConnection, type AiConfig } from './ai'

// Carpeta de datos alternativa (pruebas automáticas o instalaciones portables).
if (process.env.RADAR_DATA_DIR) app.setPath('userData', process.env.RADAR_DATA_DIR)

const isMac = process.platform === 'darwin'
let win: BrowserWindow | null = null
let core: Core
let collab: ReturnType<typeof createCollabService>

// ---------- Ajustes de la aplicación ----------
interface StoredSettings { mode: Mode | null; model: string; apiKey: string | null; apiKeyEncrypted: boolean }
const settingsPath = (): string => join(app.getPath('userData'), 'settings.json')

function readSettings(): StoredSettings {
  try {
    const s = JSON.parse(readFileSync(settingsPath(), 'utf8')) as Partial<StoredSettings>
    return { mode: s.mode ?? null, model: s.model && MODELS.includes(s.model) ? s.model : DEFAULT_MODEL, apiKey: s.apiKey ?? null, apiKeyEncrypted: !!s.apiKeyEncrypted }
  } catch {
    return { mode: null, model: DEFAULT_MODEL, apiKey: null, apiKeyEncrypted: false }
  }
}
function writeSettings(s: StoredSettings): void {
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2), { mode: 0o600 })
}
function publicSettings(s = readSettings()): AppSettings {
  const readable = apiKey(s) !== null
  const apiKeyStorage = !s.apiKey ? 'none' : !readable ? 'unreadable' : s.apiKeyEncrypted && keychainAvailable() ? 'encrypted' : 'plain'
  return { mode: s.mode, apiKeySet: readable, apiKeyStorage, model: s.model }
}
/** Hay un llavero real. En Linux sin llavero, Electron "cifra" con una contraseña fija (basic_text): eso no protege nada. */
function keychainAvailable(): boolean {
  // RADAR_E2E_NO_KEYCHAIN: solo pruebas automáticas (el diálogo del llavero de macOS espera a una persona).
  if (process.env.RADAR_E2E_NO_KEYCHAIN) return false
  if (!safeStorage.isEncryptionAvailable()) return false
  if (process.platform !== 'linux') return true
  try { return safeStorage.getSelectedStorageBackend() !== 'basic_text' } catch { return false }
}
function apiKey(s = readSettings()): string | null {
  if (!s.apiKey) return null
  if (!s.apiKeyEncrypted) return s.apiKey
  try { return safeStorage.decryptString(Buffer.from(s.apiKey, 'base64')) } catch { return null }
}
function aiConfig(): AiConfig {
  const key = apiKey()
  if (!key) throw new Error('Para usar la IA primero cargá tu clave de API en Ajustes. Es opcional: podés hacer todo a mano o con las sugerencias por reglas.')
  return { apiKey: key, model: readSettings().model }
}
function requireOptIn(projectId: string): void {
  const p = core.projects.list().find((x) => x.id === projectId)
  if (!p) throw new Error('No se encontró el diagnóstico.')
  if (!p.aiOptIn) throw new Error('Este diagnóstico no tiene habilitado el envío de datos a la IA. Habilitalo antes de usar esta función.')
}

// ---------- Diálogos ----------
async function pickFiles(title: string, filters: Electron.FileFilter[], multi = false): Promise<string[]> {
  const opts: Electron.OpenDialogOptions = { title, filters, properties: multi ? ['openFile', 'multiSelections'] : ['openFile'] }
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return r.canceled ? [] : r.filePaths
}
async function pickSave(title: string, defaultName: string, filters: Electron.FileFilter[]): Promise<string | null> {
  const opts: Electron.SaveDialogOptions = { title, defaultPath: join(app.getPath('documents'), defaultName), filters }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  return r.canceled || !r.filePath ? null : r.filePath
}
const saved = (path: string | null): SaveResult => ({ saved: !!path, path })
const slug = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'diagnostico'
function projectSlug(projectId: string): string {
  const p = core.projects.list().find((x) => x.id === projectId)
  return slug(p ? `${p.client || p.name}` : 'diagnostico')
}

function reportHtml(projectId: string): string {
  return renderReportHtml(core.analysis.overview(projectId), core.analysis.details(projectId), { generatedAt: new Date() })
}

async function htmlToPdf(html: string, dest: string): Promise<void> {
  const tmp = join(tmpdir(), `radar-informe-${Date.now()}.html`)
  writeFileSync(tmp, html, 'utf8')
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } })
  try {
    await w.loadFile(tmp)
    const pdf = await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, preferCSSPageSize: true })
    writeFileSync(dest, pdf)
  } finally {
    w.destroy()
    rmSync(tmp, { force: true })
  }
}

// ---------- Implementación del contrato ----------
type Impl = { [G in keyof RadarApi]: { [M in keyof RadarApi[G]]?: unknown } }

function buildApi(): Impl {
  return {
    app: {
      getSettings: () => publicSettings(),
      setMode: (mode: Mode | null) => { const s = readSettings(); s.mode = mode; writeSettings(s); return publicSettings(s) },
      setApiKey: (key: string | null) => {
        const s = readSettings()
        const k = key?.trim()
        if (!k) { s.apiKey = null; s.apiKeyEncrypted = false }
        else if (keychainAvailable()) { s.apiKey = safeStorage.encryptString(k).toString('base64'); s.apiKeyEncrypted = true }
        else { s.apiKey = k; s.apiKeyEncrypted = false } // sin llavero del sistema: queda en un archivo solo legible por el usuario
        writeSettings(s)
        return publicSettings(s)
      },
      setModel: (model: string) => {
        if (!MODELS.includes(model)) throw new Error('Modelo no reconocido.')
        const s = readSettings(); s.model = model; writeSettings(s); return publicSettings(s)
      },
      getInfo: () => ({ version: app.getVersion(), platform: process.platform as 'darwin' | 'win32' | 'linux', dataDir: app.getPath('userData') }),
      openDataDir: async () => { await shell.openPath(app.getPath('userData')) }
    },

    projects: {
      list: () => core.projects.list(),
      create: core.projects.create,
      update: core.projects.update,
      remove: core.projects.remove,
      createDemo: () => core.projects.createDemo(),
      exportFile: async (projectId: string) => {
        const dest = await pickSave('Guardar copia del diagnóstico', `${projectSlug(projectId)}.radar.sqlite`, [{ name: 'Diagnóstico de Radar', extensions: ['sqlite'] }])
        if (dest) core.projects.exportTo(projectId, dest)
        return saved(dest)
      },
      importFile: async () => {
        const [src] = await pickFiles('Importar diagnóstico', [{ name: 'Diagnóstico de Radar', extensions: ['sqlite'] }])
        return src ? core.projects.importFrom(src) : null
      }
    },

    processes: { ...core.processes },

    sources: {
      list: core.sources.list,
      remove: core.sources.remove,
      getText: core.sources.getText,
      addText: core.sources.addText,
      pickDocument: async () => {
        const [f] = await pickFiles('Elegir entrevista o documento', [{ name: 'Texto, Word o PDF', extensions: ['txt', 'md', 'docx', 'pdf'] }])
        return f ? core.sources.readDocument(f) : null
      },
      pickTable: async () => {
        const [f] = await pickFiles('Elegir registro del sistema', [{ name: 'CSV o Excel', extensions: ['csv', 'tsv', 'txt', 'xlsx'] }])
        return f ? core.sources.previewTable(f) : null
      },
      importLog: core.sources.importLog,
      importCapture: async (projectId: string) => {
        const files = await pickFiles('Importar capturas de colaboradores', [{ name: 'Captura de Radar', extensions: ['radarcap', 'json'] }], true)
        return files.length ? core.sources.importCaptures(projectId, files) : null
      },
      importActivityWatch: async (projectId: string) => {
        const [f] = await pickFiles('Importar export de ActivityWatch', [{ name: 'JSON de ActivityWatch', extensions: ['json'] }])
        return f ? core.sources.importActivityWatch(projectId, f) : null
      },
      exportKit: async (projectId: string) => {
        const dest = await pickSave('Guardar kit para colaboradores', `${projectSlug(projectId)}.radarkit`, [{ name: 'Kit de Radar', extensions: ['radarkit'] }])
        if (dest) writeFileSync(dest, JSON.stringify(core.sources.buildKit(projectId), null, 2), 'utf8')
        return saved(dest)
      }
    },

    analysis: {
      overview: core.analysis.overview,
      suggestByRules: core.analysis.suggestByRules
    },

    ai: {
      status: () => ({ configured: !!apiKey(), model: readSettings().model }),
      test: async () => {
        const key = apiKey()
        if (!key) return 'Todavía no cargaste una clave de API.'
        return testConnection({ apiKey: key, model: readSettings().model })
      },
      extract: async (projectId: string, sourceId: string) => {
        const cfg = aiConfig()
        requireOptIn(projectId)
        const source = core.sources.list(projectId).find((s) => s.id === sourceId)
        if (!source) throw new Error('No se encontró la fuente.')
        return extractProcesses(cfg, {
          sourceId,
          sourceName: source.name,
          text: core.sources.getText(projectId, sourceId),
          existing: core.processes.list(projectId).map((p) => ({ id: p.process.id, name: p.process.name }))
        })
      },
      applyExtraction: core.extraction.apply,
      proposeCandidates: async (projectId: string, processIds?: string[]) => {
        const cfg = aiConfig()
        requireOptIn(projectId)
        const all = core.processes.list(projectId)
        // Pedido general: no pisa lo que una persona ya validó. Pedido por proceso: la interfaz ya pidió confirmación.
        const targets = processIds
          ? all.filter((p) => processIds.includes(p.process.id))
          : all.filter((p) => !p.candidate || p.candidate.reviewState === 'pending' || p.candidate.reviewState === 'rejected')
        const out: Candidate[] = []
        const failed: { name: string; error: string }[] = []
        const queue = [...targets]
        const worker = async (): Promise<void> => {
          for (let p = queue.shift(); p; p = queue.shift()) {
            try {
              const detail = core.processes.get(projectId, p.process.id)
              const input = await proposeCandidate(cfg, {
                processId: p.process.id,
                brief: core.brief.process(projectId, p.process.id),
                // Las citas que la IA propuso y no están en el texto de la fuente no cuentan como evidencia.
                validEvidenceIds: detail.evidence.filter((e) => !/cita no verificada/.test(e.ref)).map((e) => e.id)
              })
              out.push(core.processes.saveCandidate(projectId, input))
            } catch (e) {
              failed.push({ name: p.process.name, error: e instanceof Error ? e.message : String(e) })
              // Un error de clave, permiso o conexión va a repetirse en todos: no tiene sentido seguir.
              if (/clave|permiso|conectar|limitando|saldo|saturad|problema de su lado/i.test(failed[failed.length - 1].error)) queue.length = 0
            }
          }
        }
        await Promise.all([worker(), worker(), worker()])
        if (failed.length) {
          const ok = out.length ? `Se guardaron ${out.length} recomendación(es). ` : ''
          throw new Error(`${ok}No se pudo generar la recomendación de ${failed.length === 1 ? `«${failed[0].name}»` : `${failed.length} procesos`}: ${failed[0].error}`)
        }
        return out
      }
    },

    report: {
      html: (projectId: string) => reportHtml(projectId),
      exportPdf: async (projectId: string) => {
        const dest = await pickSave('Exportar informe en PDF', `informe-${projectSlug(projectId)}.pdf`, [{ name: 'PDF', extensions: ['pdf'] }])
        if (dest) await htmlToPdf(reportHtml(projectId), dest)
        return saved(dest)
      },
      exportHtml: async (projectId: string) => {
        const dest = await pickSave('Exportar informe en HTML', `informe-${projectSlug(projectId)}.html`, [{ name: 'HTML', extensions: ['html'] }])
        if (dest) writeFileSync(dest, reportHtml(projectId), 'utf8')
        return saved(dest)
      },
      exportSpecs: async (projectId: string) => {
        const opts: Electron.OpenDialogOptions = { title: 'Elegir carpeta para las especificaciones', properties: ['openDirectory', 'createDirectory'] }
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        if (r.canceled || !r.filePaths[0]) return saved(null)
        // Si eligieron por error la carpeta de una exportación anterior, la nueva va al lado y no adentro.
        let parent = r.filePaths[0]
        try {
          const m = join(parent, 'manifiesto.json')
          if (existsSync(m) && isSpecsExportFolder(readFileSync(m, 'utf8'))) parent = dirname(parent)
        } catch { /* se usa la carpeta elegida */ }
        const project = core.analysis.overview(projectId).project
        const out = buildSpecsExport(project, core.analysis.details(projectId), { now: new Date(), appVersion: app.getVersion() })
        let dir = join(parent, out.folderName)
        for (let n = 2; existsSync(dir); n++) dir = join(parent, `${out.folderName}-${n}`)
        // Se escribe todo en una carpeta temporal y se renombra al final: una exportación cortada no queda como "la más nueva".
        const tmp = `${dir}.incompleta`
        rmSync(tmp, { recursive: true, force: true })
        mkdirSync(tmp, { recursive: true })
        try {
          for (const f of out.files) writeFileSync(join(tmp, f.name), f.content, 'utf8')
          renameSync(tmp, dir)
        } catch (e) {
          rmSync(tmp, { recursive: true, force: true })
          throw e
        }
        return saved(dir)
      },
      exportOcel: async (projectId: string) => {
        const dest = await pickSave('Exportar registro completo (OCEL 2.0)', `registro-${projectSlug(projectId)}.ocel.json`, [{ name: 'OCEL 2.0 JSON', extensions: ['json'] }])
        if (dest) writeFileSync(dest, JSON.stringify(core.ocel.export(projectId), null, 1), 'utf8')
        return saved(dest)
      },
      exportCsv: async (projectId: string) => {
        const dest = await pickSave('Exportar ranking en CSV', `ranking-${projectSlug(projectId)}.csv`, [{ name: 'CSV', extensions: ['csv'] }])
        if (dest) writeFileSync(dest, renderRankingCsv(core.analysis.overview(projectId), core.analysis.details(projectId)), 'utf8')
        return saved(dest)
      }
    },

    collab: collab as unknown as Impl['collab']
  }
}

/** Traduce errores del sistema de archivos y de SQLite a mensajes que una persona pueda entender. */
function friendlyError(e: unknown): string {
  const err = e as NodeJS.ErrnoException
  const msg = e instanceof Error ? e.message : String(e)
  switch (err?.code) {
    case 'EBUSY': return 'El archivo está abierto en otro programa (por ejemplo Excel o un lector de PDF). Cerralo y volvé a intentar.'
    case 'EPERM':
    case 'EACCES': return 'No hay permiso para guardar en esa carpeta. Elegí otra, por ejemplo Documentos.'
    case 'ENOSPC': return 'No queda espacio en el disco. Liberá espacio y volvé a intentar.'
    case 'EROFS': return 'Esa ubicación es de solo lectura. Elegí otra carpeta.'
    case 'ENOENT': if (/open|scandir|stat/.test(msg)) return 'No se encontró el archivo o la carpeta. Puede que se haya movido o borrado.'
  }
  if (/SQLITE_FULL|database or disk is full/i.test(msg)) return 'No queda espacio en el disco para guardar el diagnóstico. Liberá espacio y volvé a intentar.'
  if (/malformed|not a database/i.test(msg)) return 'El archivo del diagnóstico está dañado y no se puede abrir. Si tenés una copia exportada, importala de nuevo.'
  if (/SQLITE_BUSY|database is locked/i.test(msg)) return 'El diagnóstico está siendo usado por otra ventana o programa. Cerralo y volvé a intentar.'
  return msg
}

function registerIpc(): void {
  const impl = buildApi() as Record<string, Record<string, (...a: unknown[]) => unknown>>
  for (const [group, methods] of Object.entries(CHANNELS)) {
    for (const m of methods) {
      const fn = impl[group]?.[m]
      if (typeof fn !== 'function') throw new Error(`Falta implementar ${group}.${m}`)
      ipcMain.handle(`${group}:${m}`, async (_e, ...args) => {
        try { return await fn.apply(impl[group], args) } catch (e) { throw new Error(friendlyError(e)) }
      })
    }
  }
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 360, minHeight: 240,
    title: 'Radar de Procesos',
    autoHideMenuBar: true,
    backgroundColor: '#f6f7f9',
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  })
  win.once('ready-to-show', () => win?.show())
  // La interfaz cancela el cierre (beforeunload) si hay cambios sin guardar; acá se le pregunta a la persona.
  win.webContents.on('will-prevent-unload', (e) => {
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'warning', buttons: ['Salir sin guardar', 'Seguir editando'], defaultId: 1, cancelId: 1,
      title: 'Cambios sin guardar', message: 'Hay cambios sin guardar.', detail: 'Si salís ahora, se pierden.'
    })
    if (choice === 0) e.preventDefault()
  })
  win.on('close', (e) => {
    let rec: { paused: boolean } | null = null
    try { rec = collab?.activeRecording() ?? null } catch { rec = null }
    if (!rec || rec.paused) return
    const choice = dialog.showMessageBoxSync(win!, {
      type: 'warning', buttons: ['Seguir grabando', 'Pasar a ventana chica', 'Pausar y cerrar'], defaultId: 0, cancelId: 0,
      title: 'Grabación en curso', message: 'Hay una grabación en curso.',
      detail: 'Si cerrás la ventana, la grabación se pausa y deja de registrar hasta que vuelvas a abrir la aplicación.'
    })
    if (choice === 2) return
    e.preventDefault()
    if (choice === 1) void collab.setCompact(true)
  })
  win.on('closed', () => {
    win = null
    // En macOS la app sigue viva sin ventana: una grabación en curso se pausa para que nunca se registre sin un indicador a la vista.
    try { collab?.onWindowClosed() } catch { /* nada */ }
  })
  // La app nunca navega fuera de sí misma; los enlaces externos se abren en el navegador.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' } })
  win.webContents.on('will-navigate', (e, url) => { if (url !== win?.webContents.getURL()) e.preventDefault() })
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
  app.whenReady().then(() => {
    const data = app.getPath('userData')
    if (!existsSync(data)) mkdirSync(data, { recursive: true })
    core = createCore(data)
    collab = createCollabService({
      dataDir: join(data, 'colaborador'),
      getWindow: () => win,
      emit: (state) => { if (win && !win.isDestroyed()) win.webContents.send(COLLAB_STATE_EVENT, state) }
    })
    registerIpc()
    createWindow()
    // Diagnósticos que no se pudieron leer: se avisa una vez, en vez de que desaparezcan de la lista sin explicación.
    try {
      const bad = core.projects.listUnreadable()
      if (bad.length) {
        win?.once('ready-to-show', () => {
          void dialog.showMessageBox(win!, {
            type: 'warning', title: 'Diagnósticos que no se pueden abrir',
            message: bad.length === 1 ? 'Hay un diagnóstico que no se puede abrir.' : `Hay ${bad.length} diagnósticos que no se pueden abrir.`,
            detail: `${bad.map((b) => `• ${b.file}: ${b.message}`).join('\n')}\n\nLos archivos siguen en la carpeta de datos (Ajustes → Abrir carpeta). Si tenés una copia exportada, importala.`
          })
        })
      }
    } catch { /* nada */ }
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
  })
  app.on('window-all-closed', () => { if (!isMac) app.quit() })
  // Los recursos se liberan recién cuando la salida es definitiva: 'before-quit' llega antes de que las ventanas
  // puedan cancelar el cierre (cambios sin guardar, grabación en curso), y si se cancelaba la app quedaba sin base de datos.
  app.on('will-quit', () => {
    try { collab?.dispose() } catch { /* nada */ }
    try { core?.close() } catch { /* nada */ }
  })
}
