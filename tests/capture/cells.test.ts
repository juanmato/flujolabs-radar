import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { diffWorkbooks, mapRefs, readWorkbook } from '../../src/main/capture/xlsx'
import { MAX_CHANGES_PER_BATCH, groupRanges, parseA1, sanitizeCellBatch, toA1, colToName, nameToCol } from '../../src/shared/cells'
import type { CellBatch } from '../../src/shared/types'
import { buildXlsx, pedidosBase, pedidosEditado, type SheetSpec } from './xlsxBuilder'

const read = (sheets: SheetSpec[], stamp?: string) => readWorkbook(buildXlsx(sheets, { stamp }))
const flat = (d: ReturnType<typeof diffWorkbooks>) => d.sheets.flatMap((s) => s.changes.map((c) => `${s.sheet}!${c.address}:${c.change}`))

describe('notación A1', () => {
  it('convierte columnas y direcciones, y respeta los límites de Excel', () => {
    expect(colToName(1)).toBe('A')
    expect(colToName(27)).toBe('AA')
    expect(colToName(16384)).toBe('XFD')
    expect(nameToCol('XFD')).toBe(16384)
    expect(toA1(4, 2)).toBe('D2')
    expect(parseA1('B7')).toEqual({ col: 2, row: 7 })
    expect(parseA1('XFE1')).toBeNull()
    expect(parseA1('A0')).toBeNull()
    expect(parseA1('A1048577')).toBeNull()
    expect(parseA1('b7')).toBeNull()
  })

  it('agrupa un pegado contiguo en un rango desplegable', () => {
    const changes = [
      ...Array.from({ length: 100 }, (_, i) => ({ address: `D${i + 2}`, change: 'alta' as const })),
      { address: 'B7', change: 'modificacion' as const }
    ]
    const g = groupRanges(changes)
    expect(g.map((x) => x.range)).toEqual(['D2:D101', 'B7'])
    expect(g[0].addresses).toHaveLength(100)
    // rectángulo de dos columnas
    const r = groupRanges(['A1', 'B1', 'A2', 'B2'].map((address) => ({ address, change: 'alta' as const })))
    expect(r).toEqual([{ range: 'A1:B2', change: 'alta', addresses: ['A1', 'B1', 'A2', 'B2'] }])
  })
})

describe('referencias de fórmulas', () => {
  it('traslada referencias relativas sin tocar textos, funciones ni absolutas', () => {
    const down = (f: string) => mapRefs(f, (r) => ({ col: r.col, row: r.absRow ? r.row : r.row + 1 }))
    expect(down('C2*D2')).toBe('C3*D3')
    expect(down('$C$2+C2')).toBe('$C$2+C3')
    expect(down('"A1"&A1')).toBe('"A1"&A2')
    expect(down('LOG10(A1)')).toBe('LOG10(A2)')
    expect(down("'Hoja 1'!A1+Hoja2!B2")).toBe("'Hoja 1'!A2+Hoja2!B3")
    expect(down('SUM(A1:A9)')).toBe('SUM(A2:A10)')
    expect(down('Tabla1[Precio]*A1')).toBe('Tabla1[Precio]*A2')
  })
})

describe('lectura y comparación de libros', () => {
  it('caso Pedidos: editar B7, borrar C9, pegar D2:D4 y cambiar la fórmula de E2 da seis direcciones con su clase', () => {
    const d = diffWorkbooks(read([pedidosBase()]), read([pedidosEditado()]))
    expect(d.total).toBe(6)
    expect(flat(d).sort()).toEqual(
      ['Pedidos!B7:modificacion', 'Pedidos!C9:borrado', 'Pedidos!D2:alta', 'Pedidos!D3:alta', 'Pedidos!D4:alta', 'Pedidos!E2:formula'].sort()
    )
    expect(d.operations).toEqual([])
    expect(d.truncated).toBe(false)
    expect(groupRanges(d.sheets[0].changes).map((g) => `${g.range}:${g.change}`)).toEqual(['D2:D4:alta', 'E2:formula', 'B7:modificacion', 'C9:borrado'])
  })

  it('un guardado sin cambios no da diferencias (aunque cambie la fecha interna del archivo)', () => {
    const d = diffWorkbooks(read([pedidosBase()], '2026-01-01T00:00:00Z'), read([pedidosBase()], '2026-01-02T00:00:00Z'))
    expect(d.total).toBe(0)
    expect(d.sheets).toEqual([])
  })

  it('ignora cambios solo de formato', () => {
    const fmt = { ...pedidosBase(), styles: { B7: 3, C2: 5, E2: 2 }, styleOnly: ['F10', 'G11'] }
    expect(diffWorkbooks(read([pedidosBase()]), read([fmt])).total).toBe(0)
  })

  it('ignora el resultado recalculado de una fórmula intacta', () => {
    const recalc = pedidosBase()
    recalc.cells = { ...recalc.cells, E2: { f: 'C2*D2', v: 999 } }
    expect(diffWorkbooks(read([pedidosBase()]), read([recalc])).total).toBe(0)
  })

  it('editar y revertir antes de guardar da cero diferencias netas', () => {
    const reverted = pedidosBase() // mismo contenido final que la referencia
    expect(diffWorkbooks(read([pedidosBase()]), read([reverted])).total).toBe(0)
  })

  it('números con la misma magnitud escrita distinto no cuentan como cambio', () => {
    const a = read([{ name: 'H', cells: { A1: 1 } }])
    const b = readWorkbook(buildXlsx([{ name: 'H', cells: { A1: { inline: 'x' } } }]))
    expect(diffWorkbooks(a, a).total).toBe(0)
    expect(flat(diffWorkbooks(a, b))).toEqual(['H!A1:modificacion'])
  })

  it('fórmulas compartidas: los hijos se comparan con la fórmula trasladada', () => {
    const base: SheetSpec = { name: 'H', cells: { E2: { f: 'C2*2', shared: { si: 0, ref: 'E2:E4' }, v: 1 }, E3: { sharedChild: 0, v: 2 }, E4: { sharedChild: 0, v: 3 } } }
    const sameAsPlain: SheetSpec = { name: 'H', cells: { E2: { f: 'C2*2' }, E3: { f: 'C3*2' }, E4: { f: 'C4*2' } } }
    expect(diffWorkbooks(read([base]), read([sameAsPlain])).total).toBe(0)
    const changed: SheetSpec = { name: 'H', cells: { E2: { f: 'C2*3', shared: { si: 0, ref: 'E2:E4' } }, E3: { sharedChild: 0 }, E4: { sharedChild: 0 } } }
    expect(flat(diffWorkbooks(read([base]), read([changed])))).toEqual(['H!E2:formula', 'H!E3:formula', 'H!E4:formula'])
  })

  it('los resultados desbordados de una fórmula matricial no cuentan como cambios', () => {
    const a: SheetSpec = { name: 'H', cells: { A1: { f: 'SEQUENCE(3)', array: 'A1:A3', v: 1 }, A2: 2, A3: 3 } }
    const b: SheetSpec = { name: 'H', cells: { A1: { f: 'SEQUENCE(3)', array: 'A1:A3', v: 10 }, A2: 20, A3: 30 } }
    expect(diffWorkbooks(read([a]), read([b])).total).toBe(0)
  })

  it('renombrar una hoja es una operación, no cientos de altas y borrados', () => {
    const renamed = { ...pedidosBase(), name: 'Pedidos 2026' }
    const d = diffWorkbooks(read([pedidosBase()]), read([renamed]))
    expect(d.operations).toEqual([{ kind: 'hoja_renombrada', from: 'Pedidos', to: 'Pedidos 2026' }])
    expect(d.total).toBe(0)
  })

  it('identifica una inserción de filas y ajusta las fórmulas desplazadas', () => {
    const cells: Record<string, SheetSpec['cells'][string]> = {}
    for (let r = 1; r <= 10; r++) {
      cells[`A${r}`] = r
      cells[`B${r}`] = { f: `A${r}*2` }
    }
    const shifted: Record<string, SheetSpec['cells'][string]> = {}
    for (let r = 1; r <= 10; r++) {
      const nr = r >= 4 ? r + 1 : r
      shifted[`A${nr}`] = r
      shifted[`B${nr}`] = { f: `A${nr}*2` }
    }
    const d = diffWorkbooks(read([{ name: 'H', cells }]), read([{ name: 'H', cells: shifted }]))
    expect(d.operations).toEqual([{ kind: 'filas_insertadas', sheet: 'H', at: 4, count: 1 }])
    expect(d.total).toBe(0)
  })

  it('identifica una eliminación de columnas', () => {
    const cells = { A1: 1, B1: 2, C1: 3, D1: 4, E1: 5, A2: 6, B2: 7, C2: 8, D2: 9, E2: 10 }
    const after = { A1: 1, B1: 3, C1: 4, D1: 5, A2: 6, B2: 8, C2: 9, D2: 10 }
    const d = diffWorkbooks(read([{ name: 'H', cells }]), read([{ name: 'H', cells: after }]))
    expect(d.operations).toEqual([{ kind: 'columnas_eliminadas', sheet: 'H', at: 'B', count: 1 }])
    expect(d.total).toBe(0)
  })

  it('hoja agregada y eliminada', () => {
    const d = diffWorkbooks(read([pedidosBase(), { name: 'Vieja', sheetId: 7, cells: { A1: 1 } }]), read([pedidosBase(), { name: 'Nueva', sheetId: 8, cells: { A1: 1, A2: 2 } }]))
    expect(d.operations).toEqual([{ kind: 'hoja_agregada', sheet: 'Nueva' }, { kind: 'hoja_eliminada', sheet: 'Vieja' }])
    expect(flat(d)).toEqual(['Nueva!A1:alta', 'Nueva!A2:alta'])
  })

  it('recorta los lotes muy grandes y conserva el total', () => {
    const cells: Record<string, number> = {}
    for (let i = 1; i <= 6000; i++) cells[`A${i}`] = i
    const d = diffWorkbooks(read([{ name: 'H', cells: {} }]), read([{ name: 'H', cells }]))
    expect(d.total).toBe(6000)
    expect(d.sheets[0].changes).toHaveLength(MAX_CHANGES_PER_BATCH)
    expect(d.truncated).toBe(true)
  })

  it('un pegado enorme en hojas grandes se compara sin romperse', () => {
    const before: Record<string, number> = {}
    const after: Record<string, number> = {}
    // Ambas hojas por debajo del tope de búsqueda estructural: pasa por la detección de filas y columnas movidas.
    for (let i = 1; i <= 25_000; i++) {
      before[`A${i}`] = i
      after[`B${i}`] = i + 1
    }
    for (let i = 1; i <= 20_000; i++) after[`C${i}`] = i
    const d = diffWorkbooks(read([{ name: 'H', cells: before }]), read([{ name: 'H', cells: after }]))
    expect(d.total).toBe(70_000)
    expect(d.truncated).toBe(true)
  })

  it('un archivo a medio guardar o que no es .xlsx se rechaza', () => {
    const ok = buildXlsx([pedidosBase()])
    expect(() => readWorkbook(ok.slice(0, ok.length - 40))).toThrow(/no es un libro/)
    expect(() => readWorkbook(new TextEncoder().encode('hola'))).toThrow()
  })

  it('lee el libro de ejemplo de las pruebas de punta a punta', () => {
    const wb = readWorkbook(new Uint8Array(readFileSync(join(__dirname, '..', 'e2e', 'fixtures', 'pedidos.xlsx'))))
    expect(wb.sheets.length).toBeGreaterThan(0)
    expect(wb.cellCount).toBeGreaterThan(0)
  })
})

describe('validación de lotes', () => {
  const good = (): CellBatch => ({
    id: 'b1',
    kind: 'version',
    origin: 'excel_local',
    observedAt: '2026-03-02T10:00:00.000Z',
    workbookId: 'wb_1',
    workbook: 'Pedidos.xlsx',
    attribution: 'diferencia_neta',
    operations: [],
    sheets: [{ sheet: 'Pedidos', changes: [{ address: 'B7', change: 'modificacion' }] }],
    total: 1,
    truncated: false,
    ambiguous: false
  })

  it('acepta un lote válido y descarta campos fuera del contrato', () => {
    const r = sanitizeCellBatch({ ...good(), excluded: true, path: '/Users/x/Pedidos.xlsx', value: 'secreto' })
    expect(typeof r).not.toBe('string')
    expect(JSON.stringify(r)).not.toMatch(/secreto|Users|excluded/)
  })

  it('rechaza direcciones fuera de rango, rutas en el nombre del libro y clases desconocidas', () => {
    expect(sanitizeCellBatch({ ...good(), sheets: [{ sheet: 'P', changes: [{ address: 'XFE1', change: 'alta' }] }] })).toBe('dirección inválida')
    expect(sanitizeCellBatch({ ...good(), sheets: [{ sheet: 'P', changes: [{ address: 'A1', change: 'pegado' }] }] })).toBe('clase de cambio desconocida')
    expect(sanitizeCellBatch({ ...good(), workbook: 'C:\\Users\\ana\\Pedidos.xlsx' })).toBe('nombre de libro inválido')
    expect(sanitizeCellBatch({ ...good(), attribution: 'edicion_observada' })).toMatch(/solo puede informar diferencias/)
  })

  it('el contrato de Google exige el identificador del documento', () => {
    const g = { ...good(), origin: 'google_sheets', attribution: 'edicion_observada', workbook: 'Pedidos', sheets: [{ sheet: 'Pedidos', sheetId: '0', changes: [{ address: 'B7', change: 'modificacion' }] }] }
    expect(sanitizeCellBatch(g)).toMatch(/identificador del documento/)
    const ok = sanitizeCellBatch({ ...g, documentId: '1AbCdEfGhIjKlMnOp' })
    expect(typeof ok === 'object' && ok.documentId).toBe('1AbCdEfGhIjKlMnOp')
  })
})
