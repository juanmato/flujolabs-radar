// Capturas limpias para la presentación: diagnóstico de ejemplo (datos ficticios) y modo colaborador.
import { launch } from './lib.mjs'
import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'

const out = join(import.meta.dirname, '__shots__', 'presentacion')
mkdirSync(out, { recursive: true })
const { app, page, t } = await launch({ env: { RADAR_E2E_IDLE: '0', RADAR_E2E_NO_KEYCHAIN: '1', RADAR_E2E_FOREGROUND: 'Tango Gestión' }, size: { width: 1440, height: 900 } })
const wait = (ms) => page.waitForTimeout(ms)
const shot = async (name) => {
  await wait(700)
  const png = await app.evaluate(async ({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.invalidate(); return (await w.webContents.capturePage()).toPNG().toString('base64') })
  writeFileSync(join(out, `${name}.png`), Buffer.from(png, 'base64'))
}
try {
  await t('mode-analyst').click()
  await t('project-demo').click(); await t('nav-resumen').waitFor()
  await shot('01-resumen')
  await t('nav-fuentes').click(); await shot('02-fuentes')
  await t('nav-procesos').click(); await shot('03-procesos')
  await t('nav-prioridades').click(); await shot('04-prioridades')
  await t('nav-procesos').click()
  await t('process-row').filter({ hasText: 'Carga de pedidos' }).click()
  for (const tab of ['pasos', 'evaluacion', 'medicion', 'puntaje', 'recomendacion']) { await t(`tab-${tab}`).click(); await shot(`05-proceso-${tab}`) }
  await t('nav-informe').click(); await wait(1200); await shot('06-informe')
  await t('nav-switch-mode').click().catch(() => {})
  await wait(500)
  if (await t('mode-collaborator').count() === 0) { await page.evaluate(() => window.radar.app.setMode(null)); await page.reload(); }
  await t('mode-collaborator').click(); await t('collab-consent-accept').waitFor(); await shot('07-consentimiento')
  await t('collab-alias-input').fill('Persona 3'); await t('collab-consent-check').check(); await t('collab-consent-accept').click()
  await t('collab-nav-settings').click(); await t('collab-app-input').fill('Tango Gestión'); await t('collab-app-add').click(); await shot('08-colab-privacidad')
  await t('collab-nav-record').click(); await t('collab-process-input').fill('Carga de pedidos'); await t('collab-case-input').fill('PED-1043'); await shot('09-colab-inicio')
  await t('collab-start').click(); await t('collab-clock').waitFor(); await wait(4500)
  await t('collab-step-input').fill('Recibir pedido'); await t('collab-step-add').click(); await wait(4500)
  await t('collab-step-input').fill('Cargar pedido en Tango'); await t('collab-step-add').click(); await wait(3000)
  await shot('10-colab-grabando')
  await t('collab-compact-on').click(); await wait(1200); await shot('11-colab-ventana-chica')
  await t('collab-compact-off').click(); await wait(800)
  await t('collab-finish').click(); await wait(800)
  await t('collab-nav-recordings').click(); await shot('12-colab-grabaciones')
  console.log('Capturas en', out)
} catch (e) { console.error(e); process.exitCode = 1 } finally { await app.evaluate(({ app: a }) => a.exit(0)).catch(() => {}) }
