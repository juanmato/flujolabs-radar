// Avisos al cerrar la ventana: grabación en curso y cambios sin guardar. El diálogo del sistema se simula.
import { launch, check } from './lib.mjs'

const { app, page, t, shot } = await launch({ env: { RADAR_E2E_IDLE: '0', RADAR_E2E_NO_KEYCHAIN: '1' } })
const wait = (ms) => page.waitForTimeout(ms)
const answer = (idx) => app.evaluate(({ dialog }, i) => {
  globalThis.__asked = []
  dialog.showMessageBoxSync = (_w, o) => { globalThis.__asked.push((o ?? _w).message); return i }
}, idx)
const asked = () => app.evaluate(() => globalThis.__asked ?? [])
const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length)
const closeWin = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())

try {
  // 1) Grabación en curso
  await t('mode-collaborator').click()
  await t('collab-alias-input').fill('Prueba'); await t('collab-consent-check').check(); await t('collab-consent-accept').click()
  await t('collab-process-input').fill('Tarea'); await t('collab-start').click(); await t('collab-clock').waitFor(); await wait(2500)
  await answer(0) // "Seguir grabando"
  await closeWin(); await wait(800)
  check((await asked()).some((m) => /grabación en curso/i.test(m)), 'al cerrar con una grabación en curso, pregunta')
  check(await windows() === 1, '"Seguir grabando" deja la ventana abierta')
  const st = await page.evaluate(() => window.radar.collab.getState())
  check(st.recording && !st.recording.paused, 'y la grabación sigue corriendo')
  await answer(1) // "Pasar a ventana chica"
  await closeWin(); await wait(1000)
  const b = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds())
  check(b.width <= 400, '"Pasar a ventana chica" achica la ventana en vez de cerrarla')
  await t('collab-compact-off').click(); await wait(600)
  // Salir de la aplicación (Cmd+Q) con una grabación en curso: pregunta, y "Seguir grabando" cancela la salida
  await answer(0)
  await app.evaluate(({ app: a }) => a.quit()); await wait(1200)
  check((await asked()).some((m) => /grabación en curso/i.test(m)), 'al salir de la aplicación con una grabación en curso, pregunta')
  const t0 = (await page.evaluate(() => window.radar.collab.getState())).recording.elapsedSeconds
  await wait(4500)
  const st2 = await page.evaluate(() => window.radar.collab.getState())
  check(await windows() === 1 && st2.recording && !st2.recording.paused && st2.recording.elapsedSeconds > t0, 'cancelar la salida deja la grabación funcionando (el reloj sigue avanzando)')
  await t('collab-pause').click(); await wait(500)
  await answer(0)
  await t('collab-finish').click(); await wait(800)
  await t('collab-nav-settings').click(); await t('collab-switch-mode').click()

  // 2) Cambios sin guardar en el analista
  await t('mode-analyst').click()
  await t('project-demo').click(); await t('nav-procesos').click(); await t('process-row').first().click()
  await t('tab-evaluacion').click(); await t('assess-notes').fill('nota sin guardar')
  await answer(1) // "Seguir editando"
  await closeWin(); await wait(800)
  check((await asked()).some((m) => /cambios sin guardar/i.test(m)), 'al cerrar con cambios sin guardar, pregunta')
  check(await windows() === 1 && (await t('assess-notes').inputValue()) === 'nota sin guardar', '"Seguir editando" conserva la ventana y lo escrito')
  await shot('40-cierre-sin-guardar')

  // 3) Salir de la aplicación (Cmd+Q) con cambios sin guardar y cancelar: la app tiene que seguir funcionando
  await answer(1)
  await app.evaluate(({ app: a }) => a.quit()); await wait(1200)
  check(await windows() === 1, 'cancelar la salida deja la ventana abierta')
  const still = await page.evaluate(async () => (await window.radar.projects.list()).length)
  check(still >= 1, 'después de cancelar la salida, la base de datos sigue disponible')
  await t('assessment-save').click(); await wait(600)
  const saved = await page.evaluate(async () => { const out = []; for (const p of await window.radar.projects.list()) for (const s of await window.radar.processes.list(p.id)) out.push((await window.radar.processes.get(p.id, s.process.id)).assessment.notes); return out.join('|') })
  check(/nota sin guardar/.test(saved), 'y se puede guardar lo que se estaba editando')
  console.log('\nTODO OK — avisos de cierre')
} catch (e) {
  console.error('\n' + (e.stack || e)); process.exitCode = 1
} finally {
  await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {})
}
