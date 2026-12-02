// Arma libros .xlsx mínimos (como los escribe Excel) para probar la comparación de celdas sin Excel.
import { strToU8, zipSync } from 'fflate'

/** Valor literal (texto, número, booleano) o fórmula con su resultado calculado. */
export type CellSpec =
  | string
  | number
  | boolean
  | { f: string; v?: string | number; shared?: { si: number; ref?: string }; array?: string }
  | { sharedChild: number; v?: string | number }
  | { inline: string }

export interface SheetSpec {
  name: string
  sheetId?: number
  cells: Record<string, CellSpec>
  /** Estilo por dirección (simula cambios de formato). */
  styles?: Record<string, number>
  /** Celdas sin contenido, solo con formato. */
  styleOnly?: string[]
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function colNum(a: string): number {
  let n = 0
  for (const ch of a) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

function split(addr: string): { col: number; row: number } {
  const m = /^([A-Z]+)(\d+)$/.exec(addr)!
  return { col: colNum(m[1]), row: Number(m[2]) }
}

export function buildXlsx(sheets: SheetSpec[], opts: { stamp?: string } = {}): Uint8Array {
  const sst: string[] = []
  const sstIdx = (s: string): number => {
    let i = sst.indexOf(s)
    if (i < 0) i = sst.push(s) - 1
    return i
  }
  const files: Record<string, Uint8Array> = {}
  const sheetEntries: string[] = []
  const rels: string[] = []
  sheets.forEach((sh, i) => {
    const n = i + 1
    const addrs = new Set([...Object.keys(sh.cells), ...(sh.styleOnly ?? [])])
    const byRow = new Map<number, string[]>()
    for (const a of addrs) {
      const { row } = split(a)
      byRow.set(row, [...(byRow.get(row) ?? []), a])
    }
    const rows = [...byRow.keys()].sort((a, b) => a - b).map((r) => {
      const cells = byRow
        .get(r)!
        .sort((a, b) => split(a).col - split(b).col)
        .map((a) => {
          const s = sh.styles?.[a] != null ? ` s="${sh.styles[a]}"` : ''
          const spec = sh.cells[a]
          if (spec === undefined) return `<c r="${a}"${s}/>`
          if (typeof spec === 'string') return `<c r="${a}"${s} t="s"><v>${sstIdx(spec)}</v></c>`
          if (typeof spec === 'number') return `<c r="${a}"${s}><v>${spec}</v></c>`
          if (typeof spec === 'boolean') return `<c r="${a}"${s} t="b"><v>${spec ? 1 : 0}</v></c>`
          if ('inline' in spec) return `<c r="${a}"${s} t="inlineStr"><is><t>${esc(spec.inline)}</t></is></c>`
          if ('sharedChild' in spec) return `<c r="${a}"${s}><f t="shared" si="${spec.sharedChild}"/>${spec.v != null ? `<v>${spec.v}</v>` : ''}</c>`
          const fa = spec.shared ? ` t="shared" si="${spec.shared.si}"${spec.shared.ref ? ` ref="${spec.shared.ref}"` : ''}` : spec.array ? ` t="array" ref="${spec.array}"` : ''
          return `<c r="${a}"${s}><f${fa}>${esc(spec.f)}</f>${spec.v != null ? `<v>${spec.v}</v>` : ''}</c>`
        })
        .join('')
      return `<row r="${r}">${cells}</row>`
    })
    files[`xl/worksheets/sheet${n}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.join('')}</sheetData></worksheet>`
    )
    sheetEntries.push(`<sheet name="${esc(sh.name)}" sheetId="${sh.sheetId ?? n}" r:id="rId${n}"/>`)
    rels.push(`<Relationship Id="rId${n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${n}.xml"/>`)
  })
  files['xl/workbook.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries.join('')}</sheets></workbook>`
  )
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
  )
  files['xl/sharedStrings.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${sst.length}" uniqueCount="${sst.length}">${sst.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`
  )
  // Como Excel: cada guardado cambia la fecha de modificación del documento.
  files['docProps/core.xml'] = strToU8(`<cp:coreProperties><dcterms:modified>${opts.stamp ?? new Date().toISOString()}</dcterms:modified></cp:coreProperties>`)
  files['[Content_Types].xml'] = strToU8('<Types/>')
  return zipSync(files)
}

/** Hoja "Pedidos" base del caso de aceptación. */
export function pedidosBase(): SheetSpec {
  return {
    name: 'Pedidos',
    cells: {
      A1: 'Cliente',
      B1: 'Producto',
      C1: 'Cantidad',
      D1: 'Precio',
      E1: 'Total',
      A2: 'Ana',
      C2: 3,
      E2: { f: 'C2*D2', v: 0 },
      B7: 'Tornillos',
      C9: 12
    }
  }
}

/** La misma hoja después de: editar B7, borrar C9, pegar D2:D4 y modificar la fórmula de E2. */
export function pedidosEditado(): SheetSpec {
  const base = pedidosBase()
  const cells = { ...base.cells }
  cells.B7 = 'Tuercas'
  delete cells.C9
  cells.D2 = 100
  cells.D3 = 200
  cells.D4 = 300
  cells.E2 = { f: 'C2*D2*1.22', v: 366 }
  return { ...base, cells }
}
