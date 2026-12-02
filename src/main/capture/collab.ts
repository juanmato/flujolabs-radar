// Servicio del modo colaborador: une motor, proveedor, almacenamiento y Electron.
import { app, clipboard, desktopCapturer, dialog, powerMonitor, type BrowserWindow, type Rectangle } from 'electron'
import { createHash, randomBytes, randomUUID } from 'crypto'
import { readFileSync, writeFileSync, renameSync, statSync } from 'fs'
import { readFile, stat } from 'fs/promises'
import { basename, join } from 'path'
import type { ActiveEvidence, CollabState, EvidenceChoice, Recording, RecordingSummary, SaveResult, StartGuided, WindowChoice } from '@shared/types'
import type { EvidenceEvent, EvidenceOrigin, EvidenceSource } from '@shared/evidence'
import type { RadarApi } from '@shared/api'
import { MAX_WORKBOOKS } from '@shared/cells'
import { MAX_FOLDERS, MAX_IMAGE_BYTES, MAX_IMAGE_SIDE } from '@shared/evidence'
import { DEFAULT_BRIDGE_PORT, createBridge, pairingCode } from './bridge'
import { createCellWatcher, type WatchFs } from './cellWatch'
import { appMatches, createEngine, foldName, type EngineWorkbook } from './engine'
import { createFolderWatcher, nodeFolderFs, type FolderFs } from './folderWatch'
import { createImageCapturer, type GrabbedImage } from './imageCapture'
import { createProgramTracker, type ProgramTracker } from './programs'
import { createProvider } from './providers'
import { cleanFolders, cleanSites, cleanWorkbooks, createStore, defaultConfig, parseKit, type CollabConfig } from './store'

export const nodeWatchFs: WatchFs = {
  async stat(path) {
    try {
      const s = await stat(path)
      return s.isFile() ? { mtimeMs: s.mtimeMs, size: s.size, ino: s.ino } : null
    } catch {
      return null
    }
  },
  read: (path) => readFile(path)
}

/** Ventanas abiertas, con una miniatura chica para elegir. El título se muestra y nunca se guarda. */
async function electronListWindows(): Promise<WindowChoice[]> {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false })
  return sources
    .filter((s) => !s.thumbnail.isEmpty())
    .slice(0, 40)
    .map((s) => ({ id: s.id, title: s.name.slice(0, 120), thumbnail: s.thumbnail.toDataURL() }))
}

/** Imagen de la ventana elegida, comprimida dentro de los límites. null si la ventana ya no está o sale vacía. */
async function electronGrabWindow(id: string): Promise<GrabbedImage | null> {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: MAX_IMAGE_SIDE, height: MAX_IMAGE_SIDE }, fetchWindowIcons: false })
  const src = sources.find((s) => s.id === id)
  if (!src || src.thumbnail.isEmpty()) return null
  let img = src.thumbnail
  let { width, height } = img.getSize()
  if (width < 16 || height < 16) return null
  for (let quality = 75; ; quality -= 15) {
    const jpeg = img.toJPEG(Math.max(30, quality))
    if (jpeg.byteLength <= MAX_IMAGE_BYTES) return { jpeg: new Uint8Array(jpeg), width, height }
    if (quality <= 30) {
      // Sigue grande: se achica a la mitad y se vuelve a probar.
      if (width < 400) return null
      img = img.resize({ width: Math.round(width / 2) })
      ;({ width, height } = img.getSize())
      quality = 90
    }
  }
}

export type CollabService = Omit<RadarApi['collab'], 'onState'> & {
  /** La ventana se cerró: pausa una grabación en curso y olvida la ventana chica. Nunca lanza. */
  onWindowClosed(): void
  /** Grabación en curso (o null), para que el proceso principal confirme antes de cerrar la ventana. */
  activeRecording(): { paused: boolean } | null
  dispose(): void
}

const TICK_MS = 2000
const AUTOSAVE_MS = 30_000
const COMPACT_SIZE = { width: 380, height: 260 }
const MAX_KNOWN_APPS = 200
const MAX_ALLOWLIST = 200
const MAX_KIT_BYTES = 5 * 1024 * 1024

const ERR_CONSENT = 'Para grabar primero tenés que aceptar el consentimiento.'
const ERR_BUSY = 'Ya hay una grabación en curso. Terminala o descartala antes de empezar otra.'
const ERR_NONE = 'No hay ninguna grabación en curso.'
const ERR_SAVE = 'No se pudo guardar la grabación. No se perdió nada: quedó en pausa. Fijate que haya espacio en el disco y volvé a tocar Terminar.'

function genAlias(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const b = randomBytes(4)
  let s = ''
  for (let i = 0; i < 4; i++) s += chars[b[i] % chars.length]
  return `Colaborador-${s}`
}

/** Solo el nombre del sistema operativo, sin versión: es lo único que hace falta y lo que se le avisa a la persona. */
export function osLabel(platform: string = process.platform): string {
  return platform === 'darwin' ? 'macOS' : platform === 'win32' ? 'Windows' : platform === 'linux' ? 'Linux' : platform
}

function slug(s: string): string {
  const t = s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return t || 'colaborador'
}

export function createCollabService(opts: {
  dataDir: string
  getWindow(): BrowserWindow | null
  emit(state: CollabState): void
  /** Acceso a los libros observados (las pruebas inyectan uno en memoria). */
  watchFs?: WatchFs
  /** Acceso a las carpetas observadas (las pruebas inyectan uno en memoria). */
  folderFs?: FolderFs
  /** Ventanas para imágenes (las pruebas inyectan unas falsas). */
  listWindows?: () => Promise<WindowChoice[]>
  grabWindow?: (id: string) => Promise<GrabbedImage | null>
  /** Puerto del puente con la extensión (las pruebas usan 0). */
  bridgePort?: number
}): CollabService {
  const store = createStore(opts.dataDir)
  const engine = createEngine({ now: () => new Date(), newId: () => randomUUID() })
  const provider = createProvider(process.platform)
  let config: CollabConfig = store.loadConfig()
  const shortId = (p: string): string => `${p}_${randomUUID().replace(/-/g, '').slice(0, 16)}`

  // ---------- Evidencia opcional ----------

  /** Agrega un evento a la grabación en curso. Fuera de una grabación activa (pausa, fin) se descarta. */
  function addEvidence(e: EvidenceEvent): void {
    if (!engine.isActive()) return
    // En pausa solo se aceptan cierres de huecos (los demás eventos en tránsito se descartan).
    if (engine.isPaused() && !(e.kind === 'hueco' && e.endedAt)) return
    if (!engine.upsertEvidence(e)) {
      const src = engine.evidenceSources().find((x) => x.origin === e.origin)
      if (src) engine.setEvidenceSource({ ...src, detail: 'Se alcanzó el máximo de eventos de la grabación.' })
    }
    persistActive()
    emit()
  }
  const step = (): string | null => engine.currentStep()

  const folderWatcher = createFolderWatcher({ fs: opts.folderFs ?? nodeFolderFs(), now: () => new Date(), newId: () => shortId('fe'), step, onEvent: addEvidence })
  let programs: ProgramTracker | null = null
  const images = createImageCapturer({
    grab: (id) => (opts.grabWindow ?? electronGrabWindow)(id),
    save: (recId, imageId, bytes) => store.saveImage(recId, imageId, bytes),
    now: () => new Date(),
    newId: () => shortId('im'),
    step,
    onEvent: addEvidence,
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout)
  })
  /** Tomar una imagen de la ventana elegida al marcar cada paso (lo activa el colaborador al elegirla). */
  let imageOnStep = false
  let bridgeSeenAt: string | null = null
  const bridge = createBridge({
    token: () => config.bridgeToken,
    session: () => {
      if (!engine.isActive() || engine.isPaused() || !config.consentAccepted || !hasSource('navegador')) return null
      return { sites: [...config.sites], step: engine.currentStep() }
    },
    onEvents: (events) => {
      for (const e of events) addEvidence(e)
    },
    onSeen: () => {
      bridgeSeenAt = new Date().toISOString()
      // La extensión respondió: los orígenes del navegador pasan a activos.
      for (const o of ['navegador', 'teclado'] as const) {
        const src = engine.isActive() ? engine.evidenceSources().find((x) => x.origin === o) : undefined
        if (src && src.state === 'desconectado') engine.setEvidenceSource({ ...src, state: 'activo' })
      }
    },
    now: () => new Date(),
    newId: () => shortId('nv')
  })
  let bridgePort: number | null = null

  function hasSource(o: EvidenceOrigin): boolean {
    return engine.isActive() && engine.evidenceSources().some((x) => x.origin === o && x.state !== 'apagado' && x.state !== 'no_disponible')
  }

  /** Arranca los orígenes elegidos de la grabación en curso (al empezar o reanudar). Nunca lanza. */
  async function startEvidence(): Promise<void> {
    try {
      if (hasSource('carpeta')) await folderWatcher.start(config.folders.map((f, i) => ({ id: `f${i}`, alias: f.alias, path: f.path })))
      if (hasSource('programa')) {
        const already = engine.evidenceEvents().some((e) => e.origin === 'programa' && e.kind === 'programa')
        programs = createProgramTracker({ now: () => new Date(), newId: () => shortId('pg'), step, allow, onEvent: addEvidence, baselined: already })
      }
      if (hasSource('navegador') && bridgePort === null) {
        if (!config.bridgeToken) ensureBridgeToken()
        bridgePort = await bridge.start(opts.bridgePort)
        if (bridgePort === null) {
          for (const o of ['navegador', 'teclado'] as const) {
            const src = engine.evidenceSources().find((x) => x.origin === o)
            if (src) engine.setEvidenceSource({ ...src, state: 'desconectado', detail: 'No se pudo abrir el puente local con la extensión.' })
          }
        }
      }
    } catch {
      /* la grabación sigue aunque un origen falle: queda como hueco */
    }
  }

  /**
   * Detiene todos los orígenes y descarta lo que estuviera en tránsito (pausa, bloqueo, fin). El puente con la
   * extensión queda abierto hasta el fin de la grabación: en pausa responde que no se graba y descarta lo que llegue,
   * y así el código de vinculación no cambia de puerto al reanudar.
   */
  function stopEvidence(): void {
    folderWatcher.stop()
    programs?.stop()
    programs = null
    images.cancel()
  }

  function closeBridge(): void {
    if (bridgePort === null) return
    bridgePort = null
    void bridge.stop()
  }

  function ensureBridgeToken(): void {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
    const b = randomBytes(24)
    let t = ''
    for (let i = 0; i < 24; i++) t += chars[b[i] % chars.length]
    config = { ...config, bridgeToken: t }
    try {
      saveConfig()
    } catch {
      /* se reintenta con el próximo cambio */
    }
  }

  function evidenceSources(choice: EvidenceChoice | undefined): EvidenceSource[] {
    const out: EvidenceSource[] = []
    if (!choice) return out
    if (choice.folders && config.folders.length) out.push({ origin: 'carpeta', state: 'activo', detail: `${config.folders.length} carpeta(s): ${config.folders.map((f) => f.alias).join(', ')}` })
    if (choice.programs) {
      out.push(
        provider.support().programs
          ? { origin: 'programa', state: 'activo', detail: 'Solo los programas de la lista de aplicaciones permitidas.' }
          : { origin: 'programa', state: 'no_disponible', detail: 'Por ahora solo se puede en Windows.' }
      )
    }
    if (choice.browser && config.sites.length) {
      out.push({ origin: 'navegador', state: 'desconectado', detail: `Sitios: ${config.sites.join(', ')}. Dominio, método, estado, duración y error; nada de direcciones completas, cabeceras ni contenido.` })
      out.push({
        origin: 'teclado',
        state: 'desconectado',
        detail: 'Cobertura: solo en los sitios elegidos con la extensión (pegar, copiar, cortar, deshacer, rehacer, guardar y cantidad de ediciones, sin texto ni contraseñas). Excel y otros programas: sin acciones de teclado; los guardados se ven por las carpetas y planillas.'
      })
    }
    if (choice.images) out.push({ origin: 'imagen', state: 'activo', detail: 'Solo de la ventana que elijas y cuando lo pidas.' })
    return out
  }

  function activeEvidence(): ActiveEvidence | undefined {
    const sources = engine.evidenceSources()
    if (!sources.length) return undefined
    const events = engine.evidenceEvents()
    const counts: Partial<Record<EvidenceOrigin, number>> = {}
    for (const e of events) if (e.kind !== 'hueco') counts[e.origin] = (counts[e.origin] ?? 0) + 1
    const w = images.chosen()
    return { sources, counts, imageWindow: w?.label ?? null, imageCountdown: images.countdown(), recent: events.slice(-8).reverse() }
  }
  // Lotes de cambios en planillas: van al motor (y al autoguardado) apenas se observan.
  const watcher = createCellWatcher({
    fs: opts.watchFs ?? nodeWatchFs,
    now: () => new Date(),
    newId: () => randomUUID(),
    onBatch: (b) => {
      if (!engine.isActive()) return
      engine.upsertCellBatch(b)
      persistActive()
      emit()
    }
  })

  let compact = false
  let saved: { bounds: Rectangle; onTop: boolean; min: [number, number]; maximized: boolean } | null = null
  let tickTimer: NodeJS.Timeout | null = null
  let saveTimer: NodeJS.Timeout | null = null
  let ticking = false
  let disposed = false
  let lastClipHash: string | null = null

  // Si no hay consentimiento, cualquier resto de autoguardado se borra; si lo hay, se recupera en pausa.
  const leftover = store.loadActive()
  if (leftover) {
    if (config.consentAccepted) {
      engine.restore(leftover)
      // El tope de imágenes sigue contando las que ya tomó la grabación recuperada.
      images.reset(engine.evidenceEvents().filter((e) => e.kind === 'imagen').length)
      startTimers()
    } else store.clearActive()
  }

  // ---------- Estado ----------

  function state(): CollabState {
    const rec = engine.snapshot()
    if (rec) {
      const live = watcher.status()
      // Grabación recuperada en pausa: el observador todavía no arrancó, se muestran los libros en pausa.
      rec.cellWatch = live.length
        ? live
        : engine.cellWorkbooks().map((w) => {
            const mine = engine.cellBatches().filter((b) => b.workbookId === w.id)
            const versions = mine.filter((b) => b.kind === 'version')
            return { id: w.id, name: w.name, status: 'en_pausa' as const, versions: versions.length, cells: versions.reduce((a, b) => a + b.total, 0), gaps: mine.length - versions.length }
          })
      const ev = activeEvidence()
      if (ev) rec.evidence = ev
    }
    return {
      consentAccepted: config.consentAccepted,
      alias: config.alias,
      allowlist: [...config.allowlist],
      allowAll: config.allowAll,
      kit: config.kit,
      recording: rec,
      knownApps: [...config.knownApps],
      support: provider.support(),
      compact,
      workbooks: config.workbooks.map((w) => ({ ...w })),
      folders: config.folders.map((f) => ({ ...f })),
      sites: [...config.sites],
      bridge: {
        port: bridgePort,
        // Mientras no hay puente abierto se muestra el código con el puerto habitual (el que se usa si está libre).
        token: config.bridgeToken ? pairingCode(bridgePort ?? opts.bridgePort ?? DEFAULT_BRIDGE_PORT, config.bridgeToken) : '',
        lastSeenAt: bridgeSeenAt
      }
    }
  }

  /** Arranca la observación de planillas de la grabación en curso (al empezar o reanudar). Nunca lanza. */
  async function startCells(): Promise<void> {
    const wbs = engine.cellWorkbooks()
    if (!wbs.length) return
    try {
      await watcher.start(wbs, engine.cellBatches())
    } catch {
      /* la grabación sigue aunque no se puedan observar los libros */
    }
  }

  function emit() {
    if (disposed) return
    try {
      opts.emit(state())
    } catch {
      /* el canal puede estar cerrado */
    }
  }

  function persistActive() {
    try {
      const s = engine.serialize()
      if (s) store.saveActive(s)
    } catch {
      /* el autoguardado nunca debe romper la grabación */
    }
  }

  function saveConfig() {
    store.saveConfig(config)
  }

  // ---------- Muestreo ----------

  function allow(name: string): boolean {
    if (config.allowAll) return true
    return config.allowlist.some((a) => appMatches(name, a))
  }

  async function readClipboardHash(): Promise<string | null> {
    try {
      // El texto solo se usa para calcular un hash; nunca se guarda. (await: readText es síncrono o async según la versión de Electron.)
      const text = await clipboard.readText()
      return createHash('sha256').update(text).digest('hex')
    } catch {
      return null
    }
  }

  async function sample() {
    if (ticking || disposed || !engine.isActive() || engine.isPaused() || !config.consentAccepted) return
    ticking = true
    try {
      // RADAR_E2E_FOREGROUND: solo para pruebas y capturas automáticas (simula la aplicación en primer plano).
      const appName = process.env.RADAR_E2E_FOREGROUND || (await provider.current())
      // Mientras se esperaba pudo cambiar el estado (pausa, fin, revocación).
      if (disposed || !engine.isActive() || engine.isPaused() || !config.consentAccepted) return
      let idle = 0
      try {
        // RADAR_E2E_IDLE: solo para pruebas automáticas, donde nadie toca el teclado.
        idle = process.env.RADAR_E2E_IDLE != null ? Number(process.env.RADAR_E2E_IDLE) : powerMonitor.getSystemIdleTime()
      } catch {
        idle = 0
      }
      const h = await readClipboardHash()
      // Pudo cambiar el estado durante la lectura.
      if (disposed || !engine.isActive() || engine.isPaused() || !config.consentAccepted) return
      const clipboardChanged = h !== null && lastClipHash !== null && h !== lastClipHash
      if (h !== null) lastClipHash = h
      if (appName && !config.knownApps.includes(appName) && config.knownApps.length < MAX_KNOWN_APPS) {
        config.knownApps = [...config.knownApps, appName].sort((a, b) => a.localeCompare(b))
        try {
          saveConfig()
        } catch {
          /* se reintenta con el próximo cambio */
        }
      }
      engine.tick({ app: appName, idleSeconds: idle, clipboardChanged, allow })
      // Guardados nuevos de los libros elegidos (en orden; los lotes llegan por onBatch).
      if (watcher.active()) await watcher.poll()
      // Carpetas y programas elegidos (los eventos llegan por addEvidence).
      if (folderWatcher.active() && !engine.isPaused()) await folderWatcher.poll()
      if (programs && provider.running && !engine.isPaused()) programs.update(await provider.running())
    } finally {
      ticking = false
    }
    emit()
  }

  function startTimers() {
    stopTimers()
    tickTimer = setInterval(() => void sample(), TICK_MS)
    saveTimer = setInterval(persistActive, AUTOSAVE_MS)
  }

  function stopTimers() {
    if (tickTimer) clearInterval(tickTimer)
    if (saveTimer) clearInterval(saveTimer)
    tickTimer = saveTimer = null
  }

  async function begin(
    kind: 'guided' | 'passive',
    info: { processId: string | null; processName: string | null; caseId: string | null },
    measureCells = false,
    choice?: EvidenceChoice
  ) {
    if (!config.consentAccepted) throw new Error(ERR_CONSENT)
    if (engine.isActive()) throw new Error(ERR_BUSY)
    // Los cambios de celdas son evidencia de un paso: solo en grabaciones de tarea y si se activó para esta sesión.
    const cellWorkbooks: EngineWorkbook[] =
      kind === 'guided' && measureCells ? config.workbooks.map((w) => ({ id: `wb_${randomUUID().replace(/-/g, '').slice(0, 10)}`, name: w.name, path: w.path })) : []
    // Los orígenes de evidencia también son por grabación de tarea y los elige el colaborador antes de empezar.
    const sources = kind === 'guided' ? evidenceSources(choice) : []
    // La grabación queda marcada con el diagnóstico del kit, para no mezclar capturas de clientes distintos.
    engine.start(kind, { ...info, projectId: config.kit?.projectId ?? null, cellWorkbooks, evidenceSources: sources })
    images.reset()
    lastClipHash = await readClipboardHash()
    persistActive()
    await startCells()
    await startEvidence()
    startTimers()
    void provider.current() // calienta el proveedor (en Windows arranca PowerShell)
    emit()
    return state()
  }

  function end() {
    stopTimers()
    watcher.reset()
    stopEvidence()
    closeBridge()
    images.reset()
    store.clearActive()
    provider.dispose()
    lastClipHash = null
  }

  // ---------- Ventana compacta ----------

  function applyCompact(on: boolean) {
    const win = opts.getWindow()
    if (!win || win.isDestroyed()) {
      compact = false
      return
    }
    if (on && !compact) {
      saved = {
        bounds: win.getBounds(),
        onTop: win.isAlwaysOnTop(),
        min: win.getMinimumSize() as [number, number],
        maximized: win.isMaximized()
      }
      if (win.isFullScreen()) win.setFullScreen(false)
      if (saved.maximized) win.unmaximize()
      win.setMinimumSize(COMPACT_SIZE.width, COMPACT_SIZE.height)
      const b = saved.maximized ? win.getBounds() : saved.bounds
      win.setBounds({ x: b.x, y: b.y, ...COMPACT_SIZE })
      win.setAlwaysOnTop(true, 'floating')
      compact = true
    } else if (!on && compact) {
      const sv = saved
      saved = null
      compact = false
      if (sv) {
        win.setAlwaysOnTop(sv.onTop)
        win.setMinimumSize(sv.min[0], sv.min[1])
        win.setBounds(sv.bounds)
        if (sv.maximized) win.maximize()
      } else win.setAlwaysOnTop(false)
    }
  }

  // ---------- API ----------

  const svc: CollabService = {
    async getState() {
      return state()
    },

    async acceptConsent(alias) {
      const a = (alias || '').trim().slice(0, 40)
      config = { ...config, consentAccepted: true, alias: a || config.alias || genAlias() }
      saveConfig()
      emit()
      return state()
    },

    async revokeConsent() {
      watcher.reset()
      engine.discard()
      end()
      applyCompact(false)
      store.clearAll()
      config = defaultConfig()
      emit()
      return state()
    },

    async updateConfig(patch) {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      const next = { ...config }
      if (typeof patch.alias === 'string' && patch.alias.trim()) next.alias = patch.alias.trim().slice(0, 40)
      if (Array.isArray(patch.allowlist)) {
        const seen = new Set<string>()
        next.allowlist = patch.allowlist
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim())
          .filter((x) => {
            const f = foldName(x)
            if (!f || seen.has(f)) return false
            seen.add(f)
            return true
          })
          .slice(0, MAX_ALLOWLIST)
      }
      if (typeof patch.allowAll === 'boolean') next.allowAll = patch.allowAll
      config = next
      saveConfig()
      emit()
      return state()
    },

    async importKit() {
      const win = opts.getWindow()
      const res = await (win
        ? dialog.showOpenDialog(win, { title: 'Elegí el kit de la agencia', properties: ['openFile'], filters: [{ name: 'Kit de Radar de Procesos', extensions: ['radarkit', 'json'] }] })
        : dialog.showOpenDialog({ title: 'Elegí el kit de la agencia', properties: ['openFile'], filters: [{ name: 'Kit de Radar de Procesos', extensions: ['radarkit', 'json'] }] }))
      if (res.canceled || !res.filePaths[0]) return state()
      const path = res.filePaths[0]
      let text: string
      try {
        if (statSync(path).size > MAX_KIT_BYTES) throw new Error('big')
        text = readFileSync(path, 'utf8')
      } catch {
        throw new Error('No se pudo abrir el archivo del kit (o es demasiado grande).')
      }
      config = { ...config, kit: parseKit(text) }
      saveConfig()
      emit()
      return state()
    },

    async startGuided(input: StartGuided) {
      return begin('guided', { processId: input.processId ?? null, processName: input.processName || null, caseId: input.caseId || null }, input.measureCells === true, input.evidence)
    },

    async startPassive() {
      return begin('passive', { processId: null, processName: null, caseId: null })
    },

    async markStep(name) {
      engine.markStep(name)
      persistActive()
      // Si eligió una ventana, cada paso marcado toma una imagen (el colaborador lo activó al elegirla).
      if (!engine.isPaused() && hasSource('imagen') && images.chosen() && imageOnStep) {
        try {
          await images.schedule(engine.snapshot()!.id, 0, 'paso')
        } catch {
          /* sin imagen: queda el paso */
        }
      }
      emit()
      return state()
    },

    async addNote(text) {
      engine.addNote(text)
      persistActive()
      emit()
      return state()
    },

    async pause() {
      pauseNow()
      return state()
    },

    async resume() {
      const wasPaused = engine.isPaused()
      engine.resume()
      lastClipHash = await readClipboardHash()
      if (wasPaused) {
        await startCells()
        await startEvidence()
      }
      persistActive()
      emit()
      return state()
    },

    async finish() {
      if (!engine.isActive()) throw new Error(ERR_NONE)
      watcher.stop() // cierra los huecos abiertos antes de copiar el estado
      stopEvidence()
      // Copia del estado antes de soltar el motor: si el disco falla, la grabación no se pierde.
      const snap = engine.serialize()
      const rec = engine.finish() // una grabación sin segundos activos igual se guarda
      try {
        store.saveRecording(rec)
      } catch {
        engine.restore(snap) // vuelve en pausa, con todo lo registrado
        persistActive()
        emit()
        throw new Error(ERR_SAVE)
      }
      end()
      emit()
      return state()
    },

    async discard() {
      const id = engine.snapshot()?.id
      watcher.reset()
      engine.discard()
      end()
      // Las imágenes de una grabación descartada se borran del equipo.
      if (id) {
        try {
          store.clearImages(id)
        } catch {
          /* nada */
        }
      }
      emit()
      return state()
    },

    async setCompact(on) {
      applyCompact(!!on)
      emit()
      return state()
    },

    async listRecordings(): Promise<RecordingSummary[]> {
      return store.summaries()
    },

    async getRecording(id): Promise<Recording> {
      return store.getRecording(id)
    },

    async deleteRecording(id) {
      store.deleteRecording(id)
      emit()
    },

    async exportCapture(ids): Promise<SaveResult> {
      const file = store.buildCaptureFile(ids, config.alias, osLabel())
      const date = new Date().toISOString().slice(0, 10)
      const defaultPath = join(app.getPath('documents'), `captura-${slug(config.alias)}-${date}.radarcap`)
      const win = opts.getWindow()
      const dlg = { title: 'Guardar captura para la agencia', defaultPath, filters: [{ name: 'Captura de Radar de Procesos', extensions: ['radarcap'] }] }
      const res = await (win ? dialog.showSaveDialog(win, dlg) : dialog.showSaveDialog(dlg))
      if (res.canceled || !res.filePath) return { saved: false, path: null }
      const tmp = `${res.filePath}.tmp`
      try {
        writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf8')
        renameSync(tmp, res.filePath)
      } catch {
        throw new Error('No se pudo guardar el archivo. Probá en otra carpeta.')
      }
      return { saved: true, path: res.filePath }
    },

    async pickWorkbooks() {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      const win = opts.getWindow()
      const dlg = {
        title: 'Elegí los libros de Excel que vas a usar',
        properties: ['openFile', 'multiSelections'] as Array<'openFile' | 'multiSelections'>,
        filters: [{ name: 'Libro de Excel', extensions: ['xlsx'] }]
      }
      const res = await (win ? dialog.showOpenDialog(win, dlg) : dialog.showOpenDialog(dlg))
      if (res.canceled || !res.filePaths.length) return state()
      const next = cleanWorkbooks([...config.workbooks, ...res.filePaths])
      const skipped = config.workbooks.length + res.filePaths.length - next.length
      config = { ...config, workbooks: next }
      saveConfig()
      emit()
      if (skipped > 0 && next.length >= MAX_WORKBOOKS) throw new Error(`Se pueden elegir hasta ${MAX_WORKBOOKS} libros. Quitá alguno para sumar otro.`)
      return state()
    },

    async removeWorkbook(path) {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      config = { ...config, workbooks: config.workbooks.filter((w) => w.path !== path) }
      saveConfig()
      emit()
      return state()
    },

    async setBatchExcluded(recordingId, batchId, excluded) {
      return store.setBatchExcluded(recordingId, batchId, !!excluded)
    },

    async pickFolder(alias) {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      if (engine.isActive()) throw new Error('Elegí las carpetas antes de empezar a grabar.')
      if (config.folders.length >= MAX_FOLDERS) throw new Error(`Se pueden elegir hasta ${MAX_FOLDERS} carpetas. Quitá alguna para sumar otra.`)
      const win = opts.getWindow()
      const dlg = { title: 'Elegí una carpeta de trabajo', properties: ['openDirectory'] as Array<'openDirectory'> }
      const res = await (win ? dialog.showOpenDialog(win, dlg) : dialog.showOpenDialog(dlg))
      if (res.canceled || !res.filePaths[0]) return state()
      const path = res.filePaths[0]
      config = { ...config, folders: cleanFolders([...config.folders, { path, alias: (alias || '').trim() || basename(path) }]) }
      saveConfig()
      emit()
      return state()
    },

    async removeFolder(path) {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      if (engine.isActive()) throw new Error('Terminá la grabación antes de cambiar las carpetas.')
      config = { ...config, folders: config.folders.filter((f) => f.path !== path) }
      saveConfig()
      emit()
      return state()
    },

    async setSites(sites) {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      config = { ...config, sites: cleanSites(sites) }
      if (!config.bridgeToken) ensureBridgeToken()
      saveConfig()
      emit()
      return state()
    },

    async resetBridgeToken() {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      ensureBridgeToken()
      emit()
      return state()
    },

    async listWindows() {
      if (!config.consentAccepted) throw new Error(ERR_CONSENT)
      try {
        return await (opts.listWindows ?? electronListWindows)()
      } catch {
        throw new Error('No se pudieron listar las ventanas. En macOS, habilitá Radar en Privacidad › Grabación de pantalla.')
      }
    },

    async chooseWindow(id, label, onStep) {
      if (!engine.isActive() || !hasSource('imagen')) throw new Error('Activá las imágenes al empezar una grabación de tarea para elegir una ventana.')
      images.choose(id, label)
      imageOnStep = !!id && onStep === true
      emit()
      return state()
    },

    async captureImage(delaySeconds) {
      if (!engine.isActive() || engine.isPaused()) throw new Error('Las imágenes solo se toman con la grabación en marcha.')
      if (!hasSource('imagen')) throw new Error('Esta grabación no tiene activadas las imágenes.')
      await images.schedule(engine.snapshot()!.id, Number(delaySeconds) || 0, 'boton')
      emit()
      return state()
    },

    async getImage(recordingId, imageId) {
      const bytes = store.readImage(recordingId, imageId)
      if (!bytes) throw new Error('La imagen ya no está en este equipo.')
      return `data:image/jpeg;base64,${Buffer.from(bytes).toString('base64')}`
    },

    async deleteImage(recordingId, imageId) {
      return store.deleteImage(recordingId, imageId)
    },

    async setEvidenceExcluded(recordingId, eventId, excluded) {
      return store.setEvidenceExcluded(recordingId, eventId, !!excluded)
    },

    activeRecording() {
      const r = engine.snapshot()
      return r ? { paused: r.paused } : null
    },
    onWindowClosed() {
      try {
        // La ventana ya no existe: no hay nada que restaurar de la ventana chica.
        compact = false
        saved = null
        if (engine.isActive() && !engine.isPaused()) pauseNow()
        else emit()
      } catch {
        /* cerrar la ventana nunca debe romper la aplicación */
      }
    },

    dispose() {
      disposed = true
      stopTimers()
      watcher.stop()
      stopEvidence()
      closeBridge()
      persistActive()
      provider.dispose()
      offPower()
    }
  }

  /** Pausa la grabación y detiene todas las fuentes; lo que estaba en tránsito se descarta. */
  function pauseNow(): void {
    engine.pause()
    // Se descarta la referencia de los libros: al reanudar se toma una nueva (lo que cambie en pausa no se mide).
    watcher.stop()
    stopEvidence()
    persistActive()
    emit()
  }

  // Bloquear el equipo o suspenderlo pausa la grabación (y con ella todas las fuentes).
  const onLock = (): void => {
    try {
      if (engine.isActive() && !engine.isPaused()) pauseNow()
    } catch {
      /* nada */
    }
  }
  const pm = powerMonitor as unknown as { on?: (ev: string, fn: () => void) => void; removeListener?: (ev: string, fn: () => void) => void }
  if (typeof pm?.on === 'function') {
    pm.on('lock-screen', onLock)
    pm.on('suspend', onLock)
  }
  function offPower(): void {
    if (typeof pm?.removeListener === 'function') {
      pm.removeListener('lock-screen', onLock)
      pm.removeListener('suspend', onLock)
    }
  }
  return svc
}
