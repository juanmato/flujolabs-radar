import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { CellBatch, Recording } from '@shared/types'
import type { Core } from '../../src/core'
import { capture, guided, tempCore, writeFile } from './helpers'

let core: Core
let dir: string
let cleanup: () => void
let pid: string

beforeEach(() => {
  ;({ core, dir, cleanup } = tempCore())
  pid = core.projects.create({ name: 'Cliente X', client: 'X S.A.', currency: 'ARS', hourlyCostDefault: 5000 }).id
})
afterEach(() => cleanup())

const START = '2026-04-21T13:00:00.000Z'
const at = (min: number): string => new Date(new Date(START).getTime() + min * 60000).toISOString()

function batch(id: string, min: number, extra: Partial<CellBatch> = {}): CellBatch {
  return {
    id,
    kind: 'version',
    origin: 'excel_local',
    observedAt: at(min),
    workbookId: 'wb_1',
    workbook: 'Pedidos.xlsx',
    attribution: 'diferencia_neta',
    operations: [],
    sheets: [
      {
        sheet: 'Pedidos',
        sheetId: '1',
        changes: [
          { address: 'B7', change: 'modificacion' },
          { address: 'C9', change: 'borrado' },
          { address: 'D2', change: 'alta' },
          { address: 'D3', change: 'alta' },
          { address: 'D4', change: 'alta' },
          { address: 'E2', change: 'formula' }
        ]
      }
    ],
    total: 6,
    truncated: false,
    ambiguous: false,
    ...extra
  }
}

function rec(batches?: unknown[]): Recording {
  const r = guided('rec-1', START, {
    processName: 'Cargar pedidos',
    caseId: 'PED-7',
    steps: [
      { name: 'Abrir planilla', min: 2, app: 'Excel' },
      { name: 'Cargar renglones', min: 6, app: 'Excel' }
    ]
  })
  if (batches) {
    r.cellWorkbooks = [{ id: 'wb_1', name: 'Pedidos.xlsx' }]
    r.cellBatches = batches as CellBatch[]
  }
  return r
}

const processId = (): string => core.processes.list(pid).find((p) => p.process.name === 'Cargar pedidos')!.process.id

describe('importar cambios en planillas', () => {
  it('guarda el lote como evidencia del paso, con hoja, direcciones y clases, sin sumar minutos', () => {
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec([batch('b1', 4)])]))])
    expect(r.recordings).toBe(1)
    const d = core.processes.get(pid, processId())
    expect(d.cellBatches).toHaveLength(1)
    const b = d.cellBatches![0]
    expect(b.stepName).toBe('Cargar renglones') // minuto 4 cae dentro del segundo paso
    expect(b.caseLabel).toBe('PED-7')
    expect(b.workbook).toBe('Pedidos.xlsx')
    expect(b.sheets[0].changes.map((c) => `${c.address}:${c.change}`)).toEqual(['B7:modificacion', 'C9:borrado', 'D2:alta', 'D3:alta', 'D4:alta', 'E2:formula'])
    expect(d.evidence.some((e) => /Cambios en planillas/.test(e.quote) && /D2:D4/.test(e.quote))).toBe(true)

    // Mismos números que la misma grabación sin lotes.
    const other = tempCore()
    try {
      const pid2 = other.core.projects.create({ name: 'Y', client: 'Y', currency: 'ARS', hourlyCostDefault: 5000 }).id
      other.core.sources.importCaptures(pid2, [writeFile(other.dir, 'c.radarcap', capture('Ana', [rec()]))])
      const d2 = other.core.processes.list(pid2)[0]
      expect({ ...d.metrics, processId: '' }).toEqual({ ...d2.metrics, processId: '' })
      expect(d.score.minutesPerCase).toEqual(d2.score.minutesPerCase)
    } finally {
      other.cleanup()
    }
  })

  it('reimportar no duplica lotes; un lote antes excluido que vuelve se suma sin repetir los demás', () => {
    const f = writeFile(dir, 'c.radarcap', capture('Ana', [rec([batch('b1', 1)])]))
    core.sources.importCaptures(pid, [f])
    const again = core.sources.importCaptures(pid, [f])
    expect(again.warnings.join(' ')).toMatch(/ya estaba importada; se omitió\./)
    expect(core.processes.get(pid, processId()).cellBatches).toHaveLength(1)

    const withMore = writeFile(dir, 'd.radarcap', capture('Ana', [rec([batch('b1', 1), batch('b2', 5)])]))
    const r = core.sources.importCaptures(pid, [withMore])
    expect(r.warnings.join(' ')).toMatch(/salvo 1 grupo/)
    const list = core.processes.get(pid, processId()).cellBatches!
    expect(list.map((b) => b.id)).toEqual(['b1', 'b2'])
    expect(list[1].stepName).toBe('Cargar renglones')
  })

  it('omite lotes inválidos y de Google (origen no habilitado) con aviso, y conserva los válidos', () => {
    const bad = batch('b2', 3, { sheets: [{ sheet: 'Pedidos', changes: [{ address: 'XFE1', change: 'alta' }] }] })
    const google = batch('b3', 3, { origin: 'google_sheets', attribution: 'edicion_observada', documentId: '1AbCdEfGhIjKlMnOp' })
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec([batch('b1', 1), bad, google])]))])
    expect(r.warnings.join(' ')).toMatch(/1 grupo\(s\) de cambios en planillas con datos inválidos/)
    expect(r.warnings.join(' ')).toMatch(/Google Sheets: ese origen todavía no está habilitado/)
    expect(core.processes.get(pid, processId()).cellBatches!.map((b) => b.id)).toEqual(['b1'])
  })

  it('una captura antigua sin lotes se importa igual que antes', () => {
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec()]))])
    expect(r.warnings).toEqual([])
    expect(r.events).toBe(4) // dos pasos + dos usos de aplicación
    expect(core.processes.get(pid, processId()).cellBatches).toEqual([])
  })

  it('huecos de observación se importan y se ven en el detalle', () => {
    const gap: CellBatch = { ...batch('g1', 2), kind: 'hueco', reason: 'ilegible', endedAt: at(3), sheets: [], total: 0 }
    core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec([gap, batch('b1', 4)])]))])
    const list = core.processes.get(pid, processId()).cellBatches!
    expect(list.map((b) => b.kind)).toEqual(['hueco', 'version'])
    expect(list[0].reason).toBe('ilegible')
  })

  it('borrar la fuente borra sus lotes', () => {
    const r = core.sources.importCaptures(pid, [writeFile(dir, 'c.radarcap', capture('Ana', [rec([batch('b1', 1)])]))])
    core.sources.remove(pid, r.sourceId)
    const p = core.processes.list(pid).find((x) => x.process.name === 'Cargar pedidos')
    if (p) expect(core.processes.get(pid, p.process.id).cellBatches).toEqual([])
  })
})
