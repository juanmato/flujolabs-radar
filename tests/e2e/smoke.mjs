import { launch, check } from './lib.mjs'
const { app, page, t, shot } = await launch()
await t('mode-analyst').click()
await shot('01-diagnosticos-vacio')
await t('project-demo').click()
await t('nav-resumen').waitFor()
await page.waitForTimeout(600)
await shot('02-resumen')
for (const s of ['fuentes', 'procesos', 'prioridades', 'informe']) { await t(`nav-${s}`).click(); await page.waitForTimeout(900); await shot(`03-${s}`) }
await t('nav-procesos').click()
await t('process-row').first().click()
for (const tab of ['pasos', 'evaluacion', 'medicion', 'puntaje', 'recomendacion']) { await t(`tab-${tab}`).click(); await page.waitForTimeout(400); await shot(`04-proceso-${tab}`) }
check(true, 'recorrido del demo sin errores')
await app.close()
