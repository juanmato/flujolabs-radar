import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { createCore, type Core } from '../../src/core'
import type { CaptureFile, Recording } from '../../src/shared/types'
import {
  MAX_IMAGE_BASE64, cleanDomain, cleanRelativePath, decodeImageData, exportableImageIds, sanitizeEvidence, sanitizeEvidenceEvent
} from '../../src/shared/evidence'

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString('base64')
const PNG_B64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64')

/** La evidencia de las pruebas llega como en un archivo: sin tipar (también con datos inválidos a propósito). */
function recording(over: Omit<Partial<Recording>, 'evidence'> & { evidence?: unknown } = {}): Recording {
  return ({
    id: 'rec-1',
    kind: 'guided',
    processId: null,
    processName: 'Alta de pedido',
    caseId: 'PED-1',
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: '2026-12-01T10:10:00.000Z',
    steps: [
      { name: 'Descargar', startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:04:00.000Z' },
      { name: 'Pegar en Excel', startedAt: '2026-12-01T10:04:00.000Z', endedAt: '2026-12-01T10:10:00.000Z' }
    ],
    segments: [
      { app: 'Microsoft Edge', startedAt: '2026-12-01T10:00:00.000Z', endedAt: '2026-12-01T10:04:00.000Z', activeSeconds: 240, clipboardChanges: 0 },
      { app: 'Excel', startedAt: '2026-12-01T10:04:00.000Z', endedAt: '2026-12-01T10:10:00.000Z', activeSeconds: 360, clipboardChanges: 1 }
    ],
    notes: [],
    ...over
  }) as Recording
}

const evidence = {
  version: 1 as const,
  sources: [{ origin: 'carpeta' as const, state: 'activo' as const }, { origin: 'imagen' as const, state: 'activo' as const }, { origin: 'navegador' as const, state: 'activo' as const }],
  events: [
    { id: 'fe_1', origin: 'carpeta', kind: 'archivo', action: 'alta', folder: 'Descargas', path: 'pedido.xlsx', observedAt: '2026-12-01T10:02:00.000Z', step: 'Descargar' },
    { id: 'fe_2', origin: 'carpeta', kind: 'archivo', action: 'guardado', folder: 'Descargas', path: 'pedido.xlsx', observedAt: '2026-12-01T10:08:00.000Z', step: 'Pegar en Excel' },
    { id: 'im_1', origin: 'imagen', kind: 'imagen', imageId: 'img_a', window: 'Sistema', trigger: 'boton', mime: 'image/jpeg', width: 10, height: 10, bytes: 9, observedAt: '2026-12-01T10:06:00.000Z', step: 'Pegar en Excel' },
    { id: 'im_2', origin: 'imagen', kind: 'imagen', imageId: 'img_b', window: 'Sistema', trigger: 'boton', mime: 'image/jpeg', width: 10, height: 10, bytes: 9, observedAt: '2026-12-01T10:07:00.000Z', step: 'Pegar en Excel' },
    { id: 'nv_1', origin: 'navegador', kind: 'solicitud', domain: 'api.ejemplo.com', method: 'GET', status: 200, error: null, durationMs: 80, count: 12, lastAt: '2026-12-01T10:03:00.000Z', background: true, observedAt: '2026-12-01T10:01:00.000Z', step: 'Descargar' }
  ]
}

let dir: string
let core: Core
let pid: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'radarevimp-'))
  core = createCore(join(dir, 'datos'))
  pid = core.projects.create({ name: 'Diag', client: 'Ficticio', currency: 'ARS', hourlyCostDefault: 100 }).id
})
afterEach(() => {
  core.close()
  rmSync(dir, { recursive: true, force: true })
})

function importFile(file: CaptureFile, name = 'cap.radarcap') {
  const p = join(dir, name)
  writeFileSync(p, JSON.stringify(file))
  return core.sources.importCaptures(pid, [p])
}
const capture = (recs: Recording[], images?: CaptureFile['images']): CaptureFile => ({ format: 'radarcap', version: 1, collaborator: 'C', os: 'Windows', exportedAt: '2026-12-01T11:00:00.000Z', recordings: recs, ...(images ? { images } : {}) })
const events = () => {
  const proc = core.processes.list(pid).find((p) => p.process.name === 'Alta de pedido')!
  return core.processes.get(pid, proc.process.id).captureEvents!
}

describe('importación de evidencia', () => {
  it('une cada evento al paso y la aplicación de su hora; las imágenes válidas se guardan, las demás se omiten con aviso', () => {
    const r = importFile(capture([recording({ evidence })], [
      { id: 'img_a', recordingId: 'rec-1', mime: 'image/jpeg', data: JPEG_B64 },
      { id: 'img_b', recordingId: 'rec-1', mime: 'image/jpeg', data: PNG_B64 }
    ]))
    expect(r.warnings.join(' ')).toMatch(/1 imagen\(es\) demasiado grandes o con un formato no admitido/)
    const ev = events()
    expect(ev.map((e) => `${e.event.id}:${e.stepName}:${e.app}`)).toEqual([
      'nv_1:Descargar:Microsoft Edge',
      'fe_1:Descargar:Microsoft Edge',
      'im_1:Pegar en Excel:Excel',
      'im_2:Pegar en Excel:Excel',
      'fe_2:Pegar en Excel:Excel'
    ])
    expect(ev.find((e) => e.event.id === 'im_1')!.hasImage).toBe(true)
    expect(ev.find((e) => e.event.id === 'im_2')!.hasImage).toBe(false)
    // La evidencia no suma minutos: la medición de tiempo es la misma que sin ella.
    const proc = core.processes.list(pid).find((p) => p.process.name === 'Alta de pedido')!
    expect(proc.metrics.minutesPerCaseScreen).toBe(10)
  })

  it('una grabación anterior (sin evidencia) se importa igual que antes', () => {
    const r = importFile(capture([recording()]))
    expect(r.recordings).toBe(1)
    expect(events()).toEqual([])
  })

  it('reimportar no duplica; un evento que antes estaba excluido se suma a la grabación ya importada', () => {
    const partial = { ...evidence, events: evidence.events.filter((e) => e.id !== 'fe_2') }
    importFile(capture([recording({ evidence: partial })]))
    expect(events()).toHaveLength(4)
    const again = importFile(capture([recording({ evidence })]), 'cap2.radarcap')
    expect(again.warnings.join(' ')).toMatch(/salvo 1 evento\(s\) de evidencia/)
    expect(events()).toHaveLength(5)
    importFile(capture([recording({ evidence })]), 'cap3.radarcap')
    expect(events()).toHaveLength(5)
  })

  it('la imagen excluida o borrada por el colaborador no llega aunque venga en el archivo sin su evento', () => {
    const noImg = { ...evidence, events: evidence.events.filter((e) => e.id !== 'im_1') }
    importFile(capture([recording({ evidence: noImg })], [{ id: 'img_a', recordingId: 'rec-1', mime: 'image/jpeg', data: JPEG_B64 }]))
    expect(core.processes.getCaptureImage(pid, 'rec-1', 'img_a')).toBe('')
  })

  it('eventos inválidos o con contenido de más se omiten o se recortan al contrato', () => {
    const bad = {
      ...evidence,
      events: [
        ...evidence.events,
        { id: 'x1', origin: 'carpeta', kind: 'archivo', action: 'alta', folder: 'D', path: 'C:\\Users\\ana\\secreto.xlsx', observedAt: '2026-12-01T10:02:00.000Z', step: null },
        { id: 'x2', origin: 'carpeta', kind: 'archivo', action: 'alta', folder: 'D', path: '../fuera.txt', observedAt: '2026-12-01T10:02:00.000Z', step: null },
        { id: 'x3', origin: 'navegador', kind: 'solicitud', domain: 'https://a.com/ruta?q=1', method: 'GET', status: 200, error: null, durationMs: 1, count: 1, lastAt: '2026-12-01T10:02:00.000Z', observedAt: '2026-12-01T10:02:00.000Z', step: null },
        { id: 'x4', origin: 'teclado', kind: 'accion', action: 'pegar', surface: 'a.com', count: 1, lastAt: '2026-12-01T10:02:00.000Z', observedAt: '2026-12-01T10:02:00.000Z', step: null, texto: 'TEXTO-PRUEBA-123' }
      ]
    }
    const r = importFile(capture([recording({ evidence: bad })]))
    expect(r.warnings.join(' ')).toMatch(/Se omitieron 3 evento\(s\) de evidencia con datos inválidos/)
    expect(JSON.stringify(events())).not.toMatch(/TEXTO-PRUEBA-123|secreto|fuera/)
  })
})

describe('contrato de evidencia', () => {
  it('rutas relativas seguras y dominios sin ruta ni puerto', () => {
    expect(cleanRelativePath('enero/pedido.xlsx')).toBe('enero/pedido.xlsx')
    expect(cleanRelativePath('enero\\pedido.xlsx')).toBe('enero/pedido.xlsx')
    for (const p of ['/etc/passwd', 'C:/x', '../x', 'a//b', 'a/./b', '']) expect(cleanRelativePath(p)).toBeNull()
    expect(cleanDomain('API.Ejemplo.com.')).toBe('api.ejemplo.com')
    for (const d of ['a.com/ruta', 'a.com:8080', 'user@a.com', '..a.com', '']) expect(cleanDomain(d)).toBeNull()
  })

  it('el tamaño de la imagen se controla antes de decodificar y solo se aceptan JPEG', () => {
    expect(decodeImageData('A'.repeat(MAX_IMAGE_BASE64 + 4))).toBe('imagen demasiado grande')
    expect(decodeImageData(PNG_B64)).toBe('no es una imagen JPEG')
    expect(decodeImageData('no es base64!')).toBe('datos de imagen inválidos')
    expect(decodeImageData(JPEG_B64)).toBeInstanceOf(Uint8Array)
  })

  it('versión desconocida se ignora; excluidos fuera de la exportación; ids de imagen exportables', () => {
    expect(sanitizeEvidence({ version: 2, sources: [], events: [] })).toBeNull()
    const withExcluded = { ...evidence, events: evidence.events.map((e) => (e.id === 'im_2' ? { ...e, excluded: true } : e)) }
    const out = sanitizeEvidence(withExcluded)!
    expect(out.evidence.events.map((e) => e.id)).not.toContain('im_2')
    expect(exportableImageIds(out.evidence)).toEqual(['img_a'])
    expect(sanitizeEvidence(withExcluded, { keepExcluded: true })!.evidence.events.find((e) => e.id === 'im_2')!.excluded).toBe(true)
    expect(typeof sanitizeEvidenceEvent({ ...evidence.events[0], origin: 'programa' })).toBe('string')
  })
})
