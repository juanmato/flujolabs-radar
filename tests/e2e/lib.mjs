import { _electron as electron } from 'playwright'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '..', '..')
export const shots = join(root, 'tests', 'e2e', '__shots__')
mkdirSync(shots, { recursive: true })

/** Lanza la app (la empaquetada si RADAR_APP apunta al ejecutable; si no, la compilada en out/). */
export async function launch({ dataDir, env = {}, size = { width: 1280, height: 820 } } = {}) {
  const data = dataDir ?? mkdtempSync(join(tmpdir(), 'radar-e2e-'))
  const opts = { env: { ...process.env, RADAR_DATA_DIR: data, ...env } }
  const app = process.env.RADAR_APP
    ? await electron.launch({ ...opts, executablePath: process.env.RADAR_APP })
    : await electron.launch({ ...opts, args: [root, ...(process.env.ELECTRON_DISABLE_SANDBOX ? ['--no-sandbox'] : [])] })
  const page = await app.firstWindow()
  if (process.env.RADAR_E2E_VIEWPORT) await page.setViewportSize(size).catch(() => {})
  else await app.evaluate(({ BrowserWindow }, sz) => BrowserWindow.getAllWindows()[0]?.setSize(sz.width, sz.height), size)
  page.on('pageerror', (e) => console.log('  [pageerror]', e.message))
  page.on('console', (m) => { if (m.type() === 'error') console.log('  [console]', m.text()) })
  const t = (id) => page.getByTestId(id)
  // Captura la ventana real (respeta su tamaño, incluido el modo compacto).
  const shot = async (name) => {
    const file = join(shots, `${name}.png`)
    const { writeFileSync } = await import('node:fs')
    // capturePage respeta el tamaño real de la ventana (modo compacto), pero puede quedarse esperando si la ventana
    // está tapada y no se repinta: se fuerza un repintado y, si tarda, se usa la captura de Playwright.
    const real = app.evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.webContents.invalidate()
      return (await w.webContents.capturePage()).toPNG().toString('base64')
    })
    const png = await Promise.race([real, new Promise((r) => setTimeout(() => r(null), 3000))])
    if (png) writeFileSync(file, Buffer.from(png, 'base64'))
    else await page.screenshot({ path: file })
  }
  /** Los próximos diálogos de abrir/guardar devuelven estas rutas. */
  const dialogs = (open = [], save = null) => app.evaluate(({ dialog }, { open, save }) => {
    dialog.showOpenDialog = async () => ({ canceled: open.length === 0, filePaths: open })
    dialog.showSaveDialog = async () => ({ canceled: !save, filePath: save ?? undefined })
  }, { open, save })
  return { app, page, t, shot, dialogs, dataDir: data }
}

export function check(cond, msg) {
  if (!cond) throw new Error('FALLÓ: ' + msg)
  console.log('  ✓ ' + msg)
}
