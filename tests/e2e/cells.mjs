// Cambios en planillas de punta a punta: el colaborador mide un libro .xlsx real (guardado por reemplazo),
// revisa y exporta; el analista importa y ve hoja, rangos y clases en la pestaña Medición. Uso: node tests/e2e/cells.mjs
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { launch, check } from './lib.mjs'

/** Libro mínimo como lo escribe Excel: textos en sharedStrings, fórmulas con resultado. */
function xlsx(cells) {
  const sst = []
  const idx = (s) => (sst.includes(s) ? sst.indexOf(s) : sst.push(s) - 1)
  const rows = new Map()
  for (const [a, v] of Object.entries(cells)) {
    const r = Number(/\d+/.exec(a)[0])
    rows.set(r, [...(rows.get(r) ?? []), [a, v]])
  }
  const xmlRows = [...rows.keys()].sort((a, b) => a - b).map((r) => `<row r="${r}">${rows.get(r).sort().map(([a, v]) =>
    typeof v === 'string' ? `<c r="${a}" t="s"><v>${idx(v)}</v></c>` : typeof v === 'number' ? `<c r="${a}"><v>${v}</v></c>` : `<c r="${a}"><f>${v.f}</f><v>${v.v ?? 0}</v></c>`).join('')}</row>`).join('')
  return zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="r"><sheets><sheet name="Pedidos" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${xmlRows}</sheetData></worksheet>`),
    'xl/sharedStrings.xml': strToU8(`<sst>${sst.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`)
  })
}

const base = { A1: 'Cliente', B1: 'Producto', C1: 'Cantidad', D1: 'Precio', E1: 'Total', A2: 'Ana', C2: 3, E2: { f: 'C2*D2' }, B7: 'Tornillos', C9: 12 }
const edited = { ...base, B7: 'Tuercas', D2: 100, D3: 200, D4: 300, E2: { f: 'C2*D2*1.22', v: 366 } }
delete edited.C9

const work = mkdtempSync(join(tmpdir(), 'radar-e2e-cells-'))
const book = join(work, 'Pedidos.xlsx')
writeFileSync(book, xlsx(base))
const { app, page, t, shot, dialogs } = await launch({ env: { RADAR_E2E_IDLE: '0', RADAR_E2E_NO_KEYCHAIN: '1' } })
const wait = (ms) => page.waitForTimeout(ms)

try {
  console.log('Planillas: colaborador')
  await t('mode-collaborator').click()
  await t('collab-alias-input').fill('Ana')
  await t('collab-consent-check').check()
  await t('collab-consent-accept').click()
  await t('collab-process-input').fill('Cargar pedidos')
  await t('collab-case-input').fill('PED-7')
  await dialogs([book])
  await t('collab-pick-workbooks').click(); await wait(400)
  check((await t('collab-workbook').first().textContent()) === 'Pedidos.xlsx', 'el libro elegido se muestra por su nombre')
  await t('collab-measure-cells').check()
  await t('collab-start').click()
  await t('collab-clock').waitFor()
  await wait(2500)
  // Guardado por reemplazo, como Excel: temporal + renombrar.
  const tmp = join(work, '~$guardando.tmp')
  writeFileSync(tmp, xlsx(edited))
  renameSync(tmp, book)
  await wait(7000)
  const watch = await t('collab-cell-watch').first().textContent()
  check(/1 guardado/.test(watch) && /6 celda/.test(watch), `la grabación muestra el guardado observado (${watch.replace(/\s+/g, ' ').trim()})`)
  await shot('16-colab-planillas')
  await t('collab-finish').click(); await wait(1200)
  await t('collab-nav-recordings').click()
  await page.locator('[data-testid^="collab-rec-view-"]').first().click()
  await page.locator('.cell-batch > summary').first().click()
  await wait(300)
  await shot('17-colab-detalle-planillas')
  const include = page.locator('[data-testid^="collab-batch-include-"]').first()
  check(await include.isChecked(), 'por defecto el lote se incluye al exportar')
  await include.click(); await wait(400)
  const opened = await page.locator('.cell-batch').first().evaluate((el) => el.open)
  check(!(await include.isChecked()) && (await page.locator('.cell-batch').first().textContent()).includes('No se exporta') && opened, 'tocar «Incluir al exportar» excluye el lote sin cerrar su detalle')
  await include.click(); await wait(400)
  check(await include.isChecked(), 'y se puede volver a incluir')
  await page.keyboard.press('Escape')
  await t('collab-rec-check-all').check()
  const capPath = join(work, 'ana.radarcap')
  await dialogs([], capPath)
  await t('collab-export').click(); await wait(800)
  const raw = readFileSync(capPath, 'utf8')
  const rec = JSON.parse(raw).recordings[0]
  check(rec.cellBatches.length === 1 && rec.cellBatches[0].total === 6, 'el archivo exportado lleva el lote con seis celdas')
  check(!raw.includes(work) && !/Tuercas|Tornillos|C2\*D2/.test(raw), 'el archivo no lleva la carpeta, los valores ni las fórmulas')
  await t('collab-nav-settings').click()
  await t('collab-switch-mode').click()

  console.log('Planillas: analista')
  await t('mode-analyst').click()
  await t('project-new-empty').or(t('project-new')).first().click()
  await t('new-project-name').fill('Planillas E2E')
  await t('new-project-client').fill('Cliente de prueba')
  await t('new-project-cost').fill('1000')
  await t('new-project-submit').click()
  await t('nav-resumen').waitFor()
  await t('nav-fuentes').click()
  await dialogs([capPath])
  await t('source-import-capture').click(); await wait(1200)
  if (await t('import-result-close').count()) await t('import-result-close').click()
  await dialogs([capPath])
  await t('source-import-capture').click(); await wait(1200)
  if (await t('import-result-close').count()) await t('import-result-close').click()
  await t('nav-procesos').click()
  await t('process-row').filter({ hasText: 'Cargar pedidos' }).click()
  await t('tab-medicion').click(); await wait(400)
  const batches = page.locator('.cell-batch')
  check((await batches.count()) === 1, 'reimportar no duplica el lote')
  await page.locator('.cell-batch > summary').first().click()
  await page.locator('.cell-batch details > summary').first().click()
  await wait(300)
  const text = (await batches.first().textContent()).replace(/\s+/g, ' ')
  check(/Hoja «Pedidos»/.test(text) && /D2:D4/.test(text) && /B7/.test(text) && /C9/.test(text) && /E2/.test(text), 'la vista de tarea muestra hoja y rangos en notación A1')
  check(/Fórmula modificada/.test(text) && /Borrado/.test(text) && /Modificación/.test(text) && /Alta/.test(text), 'y la clase de cada cambio')
  await batches.first().scrollIntoViewIfNeeded()
  await shot('35-medicion-planillas')
  console.log('\nTODO OK — cambios en planillas')
} catch (e) {
  console.error(e)
  await shot('99-error-planillas').catch(() => {})
  process.exitCode = 1
} finally {
  await app.close()
}
