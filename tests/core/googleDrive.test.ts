import { describe, it, expect } from 'vitest'
import { GOOGLE_DRIVE_ENABLED, sanitizeEvidenceEvent } from '@shared/evidence'
import { GOOGLE_SHEETS_ENABLED, MAX_CHANGES_PER_BATCH, sanitizeCellBatch } from '@shared/cells'
import {
  GOOGLE_COVERAGE,
  classifyCoverage,
  diffSheetValues,
  mapDriveActivity,
  readSpreadsheetGet,
  readValuesBatchGet,
  type GoogleCase
} from '../../src/core/googleDrive'
import activity from '../fixtures/google/drive-activity.json'
import lectura1 from '../fixtures/google/sheets-lectura-1.json'
import lectura2 from '../fixtures/google/sheets-lectura-2.json'
import lectura1Batch from '../fixtures/google/sheets-lectura-1-batchget.json'

const PEDIDOS = '1FicticioPedidosPrueba0000aaaa'
const STOCK = '1FicticioStockPrueba00000bbbb'
const AJENO = '1FicticioOtroDocumentoNoElegido99'

function ids(): () => string {
  let n = 0
  return () => `drv_${++n}`
}

const opts = () => ({
  documentIds: [PEDIDOS, STOCK],
  titles: { [PEDIDOS]: 'Pedidos de prueba', [STOCK]: 'Stock de prueba' },
  newId: ids()
})

const meta = { id: 'gs_1', documentId: PEDIDOS, workbookId: 'wb_g1', workbook: 'Pedidos de prueba', observedAt: '2026-11-20T14:00:00.000Z' }

describe('banderas', () => {
  it('Drive y Sheets siguen deshabilitados', () => {
    expect(GOOGLE_DRIVE_ENABLED).toBe(false)
    expect(GOOGLE_SHEETS_ENABLED).toBe(false)
  })
})

describe('mapDriveActivity', () => {
  it('traduce las acciones de los documentos elegidos, en orden de hora', () => {
    const ev = mapDriveActivity(activity, opts())
    expect(ev.map((e) => [e.action, e.documentId])).toEqual([
      ['crear', PEDIDOS],
      ['editar', PEDIDOS],
      ['renombrar', PEDIDOS],
      ['mover', PEDIDOS],
      ['comentar', PEDIDOS],
      ['borrar', PEDIDOS],
      ['restaurar', PEDIDOS],
      ['editar', STOCK]
    ])
    expect(ev.every((e) => e.attribution === 'accion_observada' && e.origin === 'google_drive' && e.kind === 'drive')).toBe(true)
    // un tramo consolidado toma la hora final
    expect(ev[1].observedAt).toBe('2026-11-20T13:12:00.000Z')
    // un objetivo repetido en la misma actividad no duplica el evento
    expect(ev.filter((e) => e.action === 'editar' && e.documentId === PEDIDOS)).toHaveLength(1)
  })

  it('ignora el documento no elegido, los permisos, la configuración y las actividades sin hora', () => {
    const ev = mapDriveActivity(activity, opts())
    expect(ev.some((e) => e.documentId === AJENO)).toBe(false)
    expect(ev).toHaveLength(8)
    expect(mapDriveActivity(activity, { ...opts(), documentIds: [AJENO] }).map((e) => e.action)).toEqual(['editar'])
    expect(mapDriveActivity(activity, { ...opts(), documentIds: [] })).toEqual([])
  })

  it('guarda solo el título elegido, nunca actores, correos, comentarios, carpetas ni nombres de la API', () => {
    const ev = mapDriveActivity(activity, opts())
    expect(ev.find((e) => e.action === 'renombrar')?.document).toBe('Pedidos de prueba')
    const out = JSON.stringify(ev)
    for (const forbidden of [
      'people/',
      '@',
      'ejemplo-ficticio',
      'Pedidos diciembre',
      'Pedidos enero borrador',
      'Carpeta Secreta Destino',
      'Carpeta Origen Ficticia',
      'Documento Ajeno Ficticio',
      'AAAAFicticioComentario01',
      'docs.google.com',
      'WRITER',
      'actors',
      'mentionedUsers',
      'oldTitle',
      'newTitle'
    ]) {
      expect(out).not.toContain(forbidden)
    }
    for (const e of ev) expect(Object.keys(e).sort()).toEqual(['action', 'attribution', 'document', 'documentId', 'id', 'kind', 'observedAt', 'origin', 'step'])
  })

  it('cada evento es válido para sanitizeEvidenceEvent y no cambia al validarlo', () => {
    const ev = mapDriveActivity(activity, { ...opts(), step: (iso) => (iso < '2026-11-20T13:20:00.000Z' ? 'Cargar pedido' : null) })
    for (const e of ev) expect(sanitizeEvidenceEvent(e)).toEqual(e)
    expect(ev[0].step).toBe('Cargar pedido')
    expect(ev[ev.length - 1].step).toBeNull()
  })

  it('tolera respuestas vacías o mal formadas', () => {
    expect(mapDriveActivity(null, opts())).toEqual([])
    expect(mapDriveActivity({}, opts())).toEqual([])
    expect(mapDriveActivity({ activities: [null, 3, { primaryActionDetail: { edit: {} }, targets: 'x', timestamp: 'no' }] }, opts())).toEqual([])
  })
})

describe('diffSheetValues', () => {
  it('produce la diferencia neta por gid, con direcciones y clases', () => {
    const b = diffSheetValues(lectura1, lectura2, meta)
    if (typeof b === 'string') throw new Error(b)
    expect(b).toMatchObject({ kind: 'version', origin: 'google_sheets', attribution: 'diferencia_neta', documentId: PEDIDOS, workbook: 'Pedidos de prueba', total: 7, truncated: false })
    expect(b.operations).toEqual([
      { kind: 'hoja_renombrada', from: 'Pedidos', to: 'Pedidos noviembre' },
      { kind: 'hoja_agregada', sheet: 'Notas' }
    ])
    expect(b.sheets).toEqual([
      {
        sheet: 'Pedidos noviembre',
        sheetId: '0',
        changes: [
          { address: 'D2', change: 'modificacion' },
          { address: 'E2', change: 'formula' },
          { address: 'D3', change: 'modificacion' },
          { address: 'D4', change: 'alta' },
          { address: 'B7', change: 'modificacion' },
          { address: 'C9', change: 'borrado' }
        ]
      },
      { sheet: 'Notas', sheetId: '55', changes: [{ address: 'A1', change: 'alta' }] }
    ])
  })

  it('el lote es válido para sanitizeCellBatch y no lleva valores ni fórmulas', () => {
    const b = diffSheetValues(lectura1, lectura2, meta)
    if (typeof b === 'string') throw new Error(b)
    expect(sanitizeCellBatch(b)).toEqual(b)
    const out = JSON.stringify(b)
    for (const forbidden of [
      'Cliente Ficticio SA',
      'Distribuidora Inventada',
      'Tornillo inventado',
      'Valor viejo ficticio',
      'Valor nuevo ficticio',
      'Texto para borrar ficticio',
      'Nota reservada ficticia',
      'Contacto Inventado',
      '1234.5',
      '777.75',
      '888.5',
      '999.125',
      '=C2*D2',
      '1.22',
      'userEnteredValue',
      'formulaValue',
      'stringValue'
    ]) {
      expect(out).not.toContain(forbidden)
    }
  })

  it('la lectura reducida no conserva valores, solo huellas', () => {
    const snap = readSpreadsheetGet(lectura1)
    const flat = JSON.stringify(snap.sheets.map((s) => ({ ...s, cells: [...s.cells.entries()] })))
    expect(flat).not.toContain('Cliente Ficticio SA')
    expect(flat).not.toContain('=C2*D2')
    expect(flat).not.toContain('1234.5')
  })

  it('batchGet con FORMULA y spreadsheets.get dan la misma diferencia', () => {
    const viaBatch = readValuesBatchGet(lectura1Batch.batchGet, lectura1Batch.sheetsMeta)
    expect(diffSheetValues(viaBatch, lectura2, meta)).toEqual(diffSheetValues(lectura1, lectura2, meta))
    expect(diffSheetValues(viaBatch, readSpreadsheetGet(lectura1), meta)).toMatchObject({ total: 0, operations: [], sheets: [] })
  })

  it('dos lecturas iguales no producen celdas', () => {
    const b = diffSheetValues(lectura1, lectura1, meta)
    if (typeof b === 'string') throw new Error(b)
    expect(b).toMatchObject({ total: 0, sheets: [], operations: [] })
  })

  it('una hoja eliminada y un renombre inverso se informan como operaciones', () => {
    const b = diffSheetValues(lectura2, lectura1, meta)
    if (typeof b === 'string') throw new Error(b)
    expect(b.operations).toContainEqual({ kind: 'hoja_eliminada', sheet: 'Notas' })
    expect(b.operations).toContainEqual({ kind: 'hoja_renombrada', from: 'Pedidos noviembre', to: 'Pedidos' })
  })

  it('celdas más allá de XFD se cuentan sin listarse y el lote sigue siendo válido', () => {
    const wide = (v: string) => ({ sheets: [{ properties: { sheetId: 0, title: 'Pedidos' }, data: [{ startRow: 0, startColumn: 16384, rowData: [{ values: [{ userEnteredValue: { stringValue: v } }] }] }] }] })
    const b = diffSheetValues(wide('uno ficticio'), wide('dos ficticio'), meta)
    if (typeof b === 'string') throw new Error(b)
    expect(b).toMatchObject({ total: 1, truncated: true, sheets: [] })
  })

  it('recorta al máximo de direcciones por lote', () => {
    const rows = Array.from({ length: MAX_CHANGES_PER_BATCH + 10 }, (_, i) => ({ values: [{ userEnteredValue: { numberValue: i } }] }))
    const next = { sheets: [{ properties: { sheetId: 0, title: 'Pedidos' }, data: [{ rowData: rows }] }] }
    const prev = { sheets: [{ properties: { sheetId: 0, title: 'Pedidos' } }] }
    const b = diffSheetValues(prev, next, meta)
    if (typeof b === 'string') throw new Error(b)
    expect(b.total).toBe(MAX_CHANGES_PER_BATCH + 10)
    expect(b.truncated).toBe(true)
    expect(b.sheets[0].changes).toHaveLength(MAX_CHANGES_PER_BATCH)
  })

  it('un título con barras se limpia para que el lote sea válido', () => {
    const b = diffSheetValues(lectura1, lectura2, { ...meta, workbook: 'Pedidos 2026/11' })
    if (typeof b === 'string') throw new Error(b)
    expect(b.workbook).toBe('Pedidos 2026-11')
  })
})

describe('cobertura por caso', () => {
  it('cubre los casos pedidos con lo que entregan las APIs', () => {
    expect(classifyCoverage('editar_celda')).toMatchObject({ archivo: 'accion_observada', celdas: 'diferencia_neta', resultado: 'diferencia_neta' })
    expect(classifyCoverage('pegar_rango').resultado).toBe('diferencia_neta')
    expect(classifyCoverage('borrar_celda').resultado).toBe('diferencia_neta')
    expect(classifyCoverage('renombrar_archivo')).toMatchObject({ resultado: 'accion_observada', celdas: 'no_aplica' })
    expect(classifyCoverage('renombrar_hoja').resultado).toBe('diferencia_neta')
    expect(classifyCoverage('dos_sesiones').resultado).toBe('diferencia_neta')
    expect(classifyCoverage('cambio_deshecho_entre_lecturas')).toMatchObject({ celdas: 'hueco', resultado: 'hueco' })
    expect(classifyCoverage('cambiar_permisos').resultado).toBe('hueco')
  })

  it('ninguna celda se informa como acción observada: Drive Activity no da celdas', () => {
    expect(GOOGLE_COVERAGE.every((r) => r.celdas !== 'accion_observada')).toBe(true)
    expect(new Set(GOOGLE_COVERAGE.map((r) => r.case)).size).toBe(GOOGLE_COVERAGE.length)
    expect(() => classifyCoverage('inventado' as GoogleCase)).toThrow()
  })
})
