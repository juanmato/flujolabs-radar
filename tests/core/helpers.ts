import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import type { CaptureFile, Recording } from '@shared/types'
import { createCore, type Core } from '../../src/core'

export function tempCore(): { core: Core; dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'radar-core-'))
  const core = createCore(dir)
  return {
    core,
    dir,
    cleanup: () => {
      core.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export function writeFile(dir: string, name: string, content: string | object): string {
  const p = join(dir, name)
  writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content))
  return p
}

/** Recorre un objeto y falla si encuentra NaN o Infinity. */
export function expectFinite(value: unknown, path = 'raíz'): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${path} = ${value}`).toBe(true)
  } else if (Array.isArray(value)) value.forEach((v, i) => expectFinite(v, `${path}[${i}]`))
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) expectFinite(v, `${path}.${k}`)
}

const iso = (base: string, addMin: number): string => new Date(new Date(base).getTime() + addMin * 60000).toISOString()

/** Grabación guiada simple: cada paso dura `min` minutos y tiene un segmento por aplicación. */
export function guided(
  id: string,
  start: string,
  opts: { processId?: string | null; processName?: string | null; caseId?: string | null; steps?: { name: string; min: number; app: string }[]; segmentsOnly?: { app: string; min: number }[] }
): Recording {
  const steps: Recording['steps'] = []
  const segments: Recording['segments'] = []
  let t = 0
  for (const s of opts.steps ?? []) {
    steps.push({ name: s.name, startedAt: iso(start, t), endedAt: iso(start, t + s.min) })
    segments.push({ app: s.app, startedAt: iso(start, t), endedAt: iso(start, t + s.min), activeSeconds: s.min * 60, clipboardChanges: 1 })
    t += s.min
  }
  for (const s of opts.segmentsOnly ?? []) {
    segments.push({ app: s.app, startedAt: iso(start, t), endedAt: iso(start, t + s.min), activeSeconds: s.min * 60, clipboardChanges: 0 })
    t += s.min
  }
  return {
    id,
    kind: 'guided',
    processId: opts.processId ?? null,
    processName: opts.processName ?? null,
    caseId: opts.caseId ?? null,
    startedAt: start,
    endedAt: iso(start, t),
    steps,
    segments,
    notes: []
  }
}

export function capture(collaborator: string, recordings: Recording[]): CaptureFile {
  return { format: 'radarcap', version: 1, collaborator, os: 'darwin', exportedAt: '2026-10-30T00:00:00.000Z', recordings }
}

// ---------- XLSX mínimo (zip sin compresión) para probar la lectura de Excel ----------
import { crc32 } from 'node:zlib'

function zipStore(files: { name: string; data: string }[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(f.name)
    const data = Buffer.from(f.data)
    const crc = crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(0, 8)
    lh.writeUInt32LE(0, 10); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28)
    locals.push(lh, name, data)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10)
    ch.writeUInt32LE(0, 12); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(name.length, 28); ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36)
    ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42)
    centrals.push(ch, name)
    offset += 30 + name.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

/** Planilla con una hoja. Celdas: string → texto; number → número; {date: serial} → fecha con formato. */
export function makeXlsx(rows: (string | number | { date: number })[][]): Buffer {
  const col = (i: number): string => String.fromCharCode(65 + i)
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const sheetRows = rows
    .map((r, ri) => `<row r="${ri + 1}">${r
      .map((c, ci) => {
        const ref = `${col(ci)}${ri + 1}`
        if (typeof c === 'string') return `<c r="${ref}" t="inlineStr"><is><t>${esc(c)}</t></is></c>`
        if (typeof c === 'number') return `<c r="${ref}"><v>${c}</v></c>`
        return `<c r="${ref}" s="1"><v>${c.date}</v></c>`
      })
      .join('')}</row>`)
    .join('')
  return zipStore([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Hoja1" sheetId="1" r:id="rId1"/></sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/styles.xml', data: '<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="22" applyNumberFormat="1"/></cellXfs></styleSheet>' },
    { name: 'xl/worksheets/sheet1.xml', data: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>` }
  ])
}

/** PDF mínimo de una página; sin texto si `text` es null (como un escaneo). */
export function makePdf(text: string | null): Buffer {
  const content = text ? `BT /F1 18 Tf 72 720 Td (${text}) Tj ET` : '0 0 1 rg 72 72 100 100 re f'
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let out = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
