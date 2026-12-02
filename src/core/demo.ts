// Proyecto de demostración: "Distribuidora Litoral". Datos ficticios generados con semilla fija
// y cargados PASANDO POR LOS IMPORTADORES REALES (extracción, importLogRows, importCaptureData).
import type { CaptureFile, CaptureSegment, CaptureStep, ExtractionProposal, Recording } from '@shared/types'
import { tx } from './db'
import type { Core } from './index'
import { importCaptureData } from './importCapture'
import { type Cell, type TableData, importLogRows } from './importLog'
import { findProcessByName } from './processes'
import { seededRandom } from './util'

export const DEMO_INTERVIEW = `Entrevista con Laura Giménez (jefa de Administración) y Martín Sosa (administrativo de ventas)
Distribuidora Litoral S.A. — Rosario, 14 de octubre de 2026

Entrevistadora: ¿Qué tareas les ocupan más tiempo en el día a día?
Laura: Lo que más volumen tiene es la carga de pedidos. Entran unos trescientos pedidos por mes, casi todos por WhatsApp.
Martín: Yo recibo el pedido del cliente por WhatsApp y lo cargo en Tango. Cargar un pedido me lleva cuatro minutos, más o menos.
Martín: Después le confirmo al cliente por WhatsApp que el pedido entró, y el depósito emite el remito en Tango.
Laura: El precio sale de la lista de cada cliente; si un artículo no está en la lista, lo tiene que autorizar ventas.
Entrevistadora: ¿Y cómo saben si hay stock?
Martín: Eso lo ve el depósito, nosotros cargamos lo que pide el cliente.
Entrevistadora: Hablemos del alta de clientes nuevos.
Laura: El vendedor nos manda por mail el formulario de alta con la constancia de CUIT.
Laura: Carolina valida el CUIT en la página de AFIP; si no está activo, el alta se rechaza ahí mismo.
Laura: Si está todo bien, Carolina carga el cliente en Tango con los datos fiscales, la lista de precios y la condición de pago. Son unos seis minutos.
Laura: El límite de crédito lo aprueba ella si es menos de dos millones; si es más, lo aprueba el jefe de créditos mirando una planilla de Excel.
Laura: Al final se le avisa al vendedor por mail que el cliente ya puede comprar.
Laura: Altas tenemos unas cuarenta por mes, y muchas vuelven porque el formulario viene incompleto.
Entrevistadora: ¿Cómo es la facturación?
Laura: La facturación es a fin de mes. Por cada cliente revisamos los remitos del mes en Tango y generamos la factura electrónica.
Laura: La factura se manda por mail desde Gmail y, cuando el cliente paga, tesorería registra el cobro en Tango.
Laura: Son unas ciento ochenta facturas por mes y sigue reglas fijas: remitos del mes, precios de lista, condición de IVA del cliente.
Laura: Lo hace una sola persona y en esos días no hace otra cosa.
Entrevistadora: ¿Y la conciliación bancaria?
Laura: La conciliación la hago yo, todas las semanas, para las dos cuentas: Banco Nación y Banco Santa Fe.
Laura: Descargo el extracto del home banking, lo pego en un Excel y cruzo cada movimiento con lo registrado en Tango.
Laura: Cruzar los movimientos me lleva una hora larga por cuenta; las diferencias las registro después en Tango.
Laura: En total son como noventa minutos por conciliación, y hay que mirar con criterio las transferencias que vienen sin referencia.
Laura: Ahí no hay mucho que cambie: el banco y Tango son los mismos desde hace años.
Entrevistadora: ¿Algún cambio de sistema previsto?
Laura: No por ahora. Tango se queda; quizás el año que viene probemos la API de Tango para los pedidos.
Entrevistadora: ¿Qué es lo que más les molesta?
Martín: Que los pedidos llegan desordenados por WhatsApp y hay que pasarlos a mano renglón por renglón.
Laura: Que las altas vuelvan por datos incompletos, y que la conciliación dependa solo de mí.
Entrevistadora: ¿Y los reclamos de clientes?
Laura: De eso se ocupa el área comercial con su propio sistema de tickets; no lo conozco en detalle.
Entrevistadora: Perfecto. ¿Podemos grabar algunos casos de carga de pedidos y de altas para medir los tiempos?
Martín: Sí, sin problema. Carolina también puede grabar las altas.
Laura: Les pasamos además el registro de Tango de los últimos dos meses.
`

export const DEMO_PROCESS_NAMES = {
  alta: 'Alta de cliente',
  pedidos: 'Carga de pedidos',
  facturacion: 'Facturación mensual',
  conciliacion: 'Conciliación bancaria',
  reclamos: 'Gestión de reclamos'
} as const

function demoProposal(sourceId: string): ExtractionProposal {
  const N = DEMO_PROCESS_NAMES
  return {
    sourceId,
    processes: [
      {
        name: N.alta,
        description: 'Alta de clientes nuevos en Tango, desde el formulario del vendedor hasta el aviso de que ya puede comprar.',
        owner: 'Administración',
        matchProcessId: null,
        steps: [
          { activity: 'Recibir solicitud de alta', role: 'Vendedor', application: 'Gmail', declaredMinutes: 3, rule: 'Llega por mail con formulario y constancia de CUIT', quote: 'El vendedor nos manda por mail el formulario de alta con la constancia de CUIT.' },
          { activity: 'Validar CUIT en AFIP', role: 'Administrativa', application: 'AFIP (web)', declaredMinutes: 4, rule: 'Si el CUIT no está activo, se rechaza', quote: 'Carolina valida el CUIT en la página de AFIP; si no está activo, el alta se rechaza ahí mismo.' },
          { activity: 'Cargar cliente en Tango', role: 'Administrativa', application: 'Tango Gestión', declaredMinutes: 6, rule: 'Datos fiscales, lista de precios y condición de pago', quote: 'Carolina carga el cliente en Tango con los datos fiscales, la lista de precios y la condición de pago. Son unos seis minutos.' },
          { activity: 'Aprobar límite de crédito', role: 'Jefe de créditos', application: 'Excel', declaredMinutes: 5, rule: 'Menos de $2M aprueba la administrativa; más, el jefe de créditos', quote: 'El límite de crédito lo aprueba ella si es menos de dos millones; si es más, lo aprueba el jefe de créditos mirando una planilla de Excel.' },
          { activity: 'Avisar al vendedor', role: 'Administrativa', application: 'Gmail', declaredMinutes: 2, rule: '', quote: 'Al final se le avisa al vendedor por mail que el cliente ya puede comprar.' }
        ],
        casesPerMonth: 40,
        minutesPerCase: null,
        peopleCount: 2,
        ruleBased: 4,
        judgmentRequired: 3,
        stability: 4,
        painPoints: 'Las altas vuelven porque el formulario viene incompleto.',
        quotes: ['Altas tenemos unas cuarenta por mes, y muchas vuelven porque el formulario viene incompleto.']
      },
      {
        name: N.pedidos,
        description: 'Carga en Tango de los pedidos que los clientes mandan por WhatsApp, confirmación y remito.',
        owner: 'Ventas',
        matchProcessId: null,
        steps: [
          { activity: 'Recibir pedido', role: 'Administrativo de ventas', application: 'WhatsApp', declaredMinutes: 2, rule: '', quote: 'Yo recibo el pedido del cliente por WhatsApp y lo cargo en Tango.' },
          { activity: 'Cargar pedido en Tango', role: 'Administrativo de ventas', application: 'Tango Gestión', declaredMinutes: 4, rule: 'Precio según la lista del cliente; artículos fuera de lista los autoriza ventas', quote: 'Cargar un pedido me lleva cuatro minutos, más o menos.' },
          { activity: 'Confirmar pedido al cliente', role: 'Administrativo de ventas', application: 'WhatsApp', declaredMinutes: 2, rule: '', quote: 'Después le confirmo al cliente por WhatsApp que el pedido entró, y el depósito emite el remito en Tango.' },
          { activity: 'Emitir remito', role: 'Depósito', application: 'Tango Gestión', declaredMinutes: 3, rule: '', quote: '' }
        ],
        casesPerMonth: 300,
        minutesPerCase: null,
        peopleCount: 3,
        ruleBased: 4,
        judgmentRequired: 2,
        stability: 4,
        painPoints: 'Los pedidos llegan desordenados por WhatsApp y hay que pasarlos a mano renglón por renglón.',
        quotes: ['Lo que más volumen tiene es la carga de pedidos. Entran unos trescientos pedidos por mes, casi todos por WhatsApp.', 'Eso lo ve el depósito, nosotros cargamos lo que pide el cliente.']
      },
      {
        name: N.facturacion,
        description: 'Facturación electrónica de fin de mes por cliente, envío y registro del cobro.',
        owner: 'Administración',
        matchProcessId: null,
        steps: [
          { activity: 'Revisar remitos del cliente', role: 'Administrativa', application: 'Tango Gestión', declaredMinutes: 3, rule: 'Remitos del mes, precios de lista', quote: 'Por cada cliente revisamos los remitos del mes en Tango y generamos la factura electrónica.' },
          { activity: 'Generar factura', role: 'Administrativa', application: 'Tango Gestión', declaredMinutes: 2, rule: 'Condición de IVA del cliente', quote: '' },
          { activity: 'Enviar factura por mail', role: 'Administrativa', application: 'Gmail', declaredMinutes: 2, rule: '', quote: 'La factura se manda por mail desde Gmail y, cuando el cliente paga, tesorería registra el cobro en Tango.' },
          { activity: 'Registrar cobro', role: 'Tesorería', application: 'Tango Gestión', declaredMinutes: 3, rule: '', quote: '' }
        ],
        casesPerMonth: 180,
        minutesPerCase: null,
        peopleCount: 1,
        ruleBased: 5,
        judgmentRequired: 1,
        stability: 4,
        painPoints: 'En los días de facturación una persona no hace otra cosa.',
        quotes: ['Son unas ciento ochenta facturas por mes y sigue reglas fijas: remitos del mes, precios de lista, condición de IVA del cliente.']
      },
      {
        name: N.conciliacion,
        description: 'Conciliación semanal de las cuentas de Banco Nación y Banco Santa Fe contra Tango.',
        owner: 'Tesorería',
        matchProcessId: null,
        steps: [
          { activity: 'Descargar extracto del banco', role: 'Jefa de Administración', application: 'Home banking', declaredMinutes: 5, rule: '', quote: 'Descargo el extracto del home banking, lo pego en un Excel y cruzo cada movimiento con lo registrado en Tango.' },
          { activity: 'Cruzar movimientos con Tango', role: 'Jefa de Administración', application: 'Excel', declaredMinutes: 65, rule: 'Transferencias sin referencia se revisan una por una', quote: 'Cruzar los movimientos me lleva una hora larga por cuenta; las diferencias las registro después en Tango.' },
          { activity: 'Registrar diferencias', role: 'Jefa de Administración', application: 'Tango Gestión', declaredMinutes: 20, rule: '', quote: '' }
        ],
        casesPerMonth: 8.7,
        minutesPerCase: 90,
        peopleCount: 1,
        ruleBased: 4,
        judgmentRequired: 3,
        stability: 5,
        painPoints: 'La conciliación depende de una sola persona.',
        quotes: [
          'En total son como noventa minutos por conciliación, y hay que mirar con criterio las transferencias que vienen sin referencia.',
          'La conciliación la hago yo, todas las semanas, para las dos cuentas: Banco Nación y Banco Santa Fe.'
        ]
      }
    ]
  }
}

// ---------- Generadores ----------

const BASE = Date.UTC(2026, 8, 1) // 1/9/2026
const DAYS = 60
const MIN = 60000

const pad = (n: number): string => String(n).padStart(2, '0')
function dmy(t: number): string {
  const d = new Date(t)
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}
function ymd(t: number): string {
  const d = new Date(t)
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

/** Instante hábil al azar dentro del período (lunes a viernes, 9 a 17 h). */
function workTime(r: () => number, fromDay = 0, toDay = DAYS): number {
  for (;;) {
    const day = fromDay + Math.floor(r() * (toDay - fromDay))
    const t = BASE + day * 86400000
    const wd = new Date(t).getUTCDay()
    if (wd === 0 || wd === 6) continue
    return t + (9 * 60 + Math.floor(r() * 8 * 60)) * MIN
  }
}

const pick = <T>(r: () => number, xs: T[]): T => xs[Math.floor(r() * xs.length)]
const between = (r: () => number, a: number, b: number): number => a + r() * (b - a)

interface LogRowSpec {
  activity: string
  gapMin: [number, number]
  user: string
  system: string
  minutes?: [number, number]
}

function buildLog(
  r: () => number,
  fileName: string,
  withMinutes: boolean,
  cases: { id: string; start: number; seq: LogRowSpec[] }[],
  dateFmt: (t: number) => string
): TableData {
  const headers = withMinutes ? ['Nro', 'Estado', 'Fecha', 'Usuario', 'Sistema', 'Minutos'] : ['Nro', 'Estado', 'Fecha', 'Usuario', 'Sistema']
  const rows: Cell[][] = []
  for (const c of cases) {
    let t = c.start
    for (const s of c.seq) {
      t += Math.round(between(r, s.gapMin[0], s.gapMin[1])) * MIN
      const row: Cell[] = [c.id, s.activity, dateFmt(t), s.user, s.system]
      if (withMinutes) row.push(s.minutes ? between(r, s.minutes[0], s.minutes[1]).toFixed(1).replace('.', ',') : '')
      rows.push(row)
    }
  }
  return { fileName, headers, rows }
}

interface RecStepSpec {
  name: string
  minutes: [number, number]
  apps: { app: string; share: number }[]
}

function buildRecording(r: () => number, id: string, start: number, processId: string | null, processName: string, caseId: string, specs: RecStepSpec[], note?: string): Recording {
  const steps: CaptureStep[] = []
  const segments: CaptureSegment[] = []
  let t = start
  for (const sp of specs) {
    const dur = between(r, sp.minutes[0], sp.minutes[1]) * MIN
    const stepStart = t
    // segmentos alternando aplicaciones según su participación
    let used = 0
    const chunks = sp.apps.length > 1 ? sp.apps.flatMap((a) => [{ ...a, share: a.share / 2 }, { ...a, share: a.share / 2 }]) : sp.apps
    const order = sp.apps.length > 1 ? [...chunks.filter((_, i) => i % 2 === 0), ...chunks.filter((_, i) => i % 2 === 1)] : chunks
    for (const ch of order) {
      const len = dur * ch.share
      const s0 = stepStart + used
      used += len
      segments.push({
        app: ch.app,
        startedAt: new Date(s0).toISOString(),
        endedAt: new Date(s0 + len).toISOString(),
        activeSeconds: Math.round((len / 1000) * between(r, 0.82, 0.95)),
        clipboardChanges: ch.app === 'Tango Gestión' || ch.app === 'Excel' ? Math.floor(between(r, 1, 6)) : Math.floor(between(r, 0, 3))
      })
    }
    t = stepStart + dur
    steps.push({ name: sp.name, startedAt: new Date(stepStart).toISOString(), endedAt: new Date(t).toISOString() })
    t += Math.round(between(r, 0.2, 1.5) * MIN)
  }
  return {
    id,
    kind: 'guided',
    processId,
    processName,
    caseId,
    startedAt: new Date(start).toISOString(),
    endedAt: steps.length ? steps[steps.length - 1].endedAt : new Date(start).toISOString(),
    steps,
    segments,
    notes: note ? [{ at: new Date(start + 5 * MIN).toISOString(), text: note }] : []
  }
}

// ---------- Armado ----------

export function buildDemo(core: Core, projectId: string): void {
  const r = seededRandom(20261125)
  const N = DEMO_PROCESS_NAMES
  const db = core.db(projectId)

  // 1) Entrevista + extracción (propuesta armada a mano, como la que devolvería la IA)
  const interview = core.sources.addText(projectId, { kind: 'interview', name: 'Entrevista Administración y Ventas (14/10)', text: DEMO_INTERVIEW })
  core.extraction.apply(projectId, demoProposal(interview.id))
  const idOf = (name: string): string => {
    const p = findProcessByName(db, name)
    if (!p) throw new Error(`Demo: falta el proceso ${name}`)
    return p.id
  }
  const altaId = idOf(N.alta)
  const pedidosId = idOf(N.pedidos)
  const factId = idOf(N.facturacion)
  const concId = idOf(N.conciliacion)

  // Evaluación complementaria (lo que el analista completa a mano)
  const extra: Record<string, Partial<Parameters<Core['processes']['saveAssessment']>[1]>> = {
    [altaId]: { structuredInputShare: 0.7, digitalInputShare: 0.95, documentation: 3, reworkRate: 0.2, reviewMinutesPerCase: 1 },
    [pedidosId]: { structuredInputShare: 0.35, digitalInputShare: 0.95, documentation: 2, reworkRate: 0.08, apiAccess: false },
    [factId]: { structuredInputShare: 0.95, digitalInputShare: 1, documentation: 4, reworkRate: 0.03, apiAccess: true },
    [concId]: { structuredInputShare: 0.8, digitalInputShare: 1, documentation: 2, reviewMinutesPerCase: 5 }
  }
  for (const [pid, patch] of Object.entries(extra)) {
    const cur = core.processes.get(projectId, pid).assessment
    core.processes.saveAssessment(projectId, { ...cur, ...patch })
  }

  // 2) Registros de sistema (vía importLogRows, la misma función que usa importLog)
  const altaCases: { id: string; start: number; seq: LogRowSpec[] }[] = []
  for (let i = 0; i < 70; i++) {
    const user = pick(r, ['carolina', 'carolina', 'lucia.m'])
    const seq: LogRowSpec[] = [
      { activity: 'Recibir solicitud de alta', gapMin: [0, 0], user: pick(r, ['vendedor.norte', 'vendedor.sur', 'vendedor.centro']), system: 'Gmail' },
      { activity: 'Validar CUIT en AFIP', gapMin: [20, 240], user, system: 'AFIP (web)' },
      { activity: 'Cargar cliente en Tango', gapMin: [5, 60], user, system: 'Tango Gestión' }
    ]
    if (r() < 0.22) seq.push({ activity: 'Cargar cliente en Tango', gapMin: [600, 2880], user, system: 'Tango Gestión' }) // vuelve por datos incompletos
    if (r() < 0.55) seq.push({ activity: 'Aprobar límite de crédito', gapMin: [30, 600], user: r() < 0.4 ? 'jefe.creditos' : user, system: 'Excel' })
    seq.push({ activity: 'Avisar al vendedor', gapMin: [2, 30], user, system: 'Gmail' })
    altaCases.push({ id: `CLI-${1001 + i}`, start: workTime(r), seq })
  }

  const pedCases: { id: string; start: number; seq: LogRowSpec[] }[] = []
  for (let i = 0; i < 260; i++) {
    const user = pick(r, ['martin', 'martin', 'paula.g', 'diego.f'])
    const seq: LogRowSpec[] = [
      { activity: 'Recibir pedido', gapMin: [0, 0], user, system: 'WhatsApp' },
      { activity: 'Cargar pedido en Tango', gapMin: [5, 90], user, system: 'Tango Gestión' }
    ]
    if (r() < 0.12) seq.push({ activity: 'Cargar pedido en Tango', gapMin: [30, 240], user, system: 'Tango Gestión' }) // modificación
    if (r() < 0.9) seq.push({ activity: 'Confirmar pedido al cliente', gapMin: [2, 30], user, system: 'WhatsApp' })
    seq.push({ activity: 'Emitir remito', gapMin: [60, 1440], user: 'deposito', system: 'Tango Gestión' })
    pedCases.push({ id: `PED-${2001 + i}`, start: workTime(r), seq })
  }
  // los casos grabados existen en el registro (se unen por alias)
  const recordedPed = [2041, 2057, 2102, 2133, 2178, 2219]
  const recordedCli = [1012, 1025, 1038, 1051]

  const factCases: { id: string; start: number; seq: LogRowSpec[] }[] = []
  for (let i = 0; i < 150; i++) {
    const month = i < 75 ? 0 : 30
    const seq: LogRowSpec[] = [
      { activity: 'Generar factura', gapMin: [0, 0], user: 'lucia.m', system: 'Tango Gestión', minutes: [3, 7] },
      { activity: 'Enviar factura por mail', gapMin: [5, 120], user: 'lucia.m', system: 'Gmail', minutes: [1.5, 3] }
    ]
    if (r() < 0.85) seq.push({ activity: 'Registrar cobro', gapMin: [1440 * 5, 1440 * 20], user: 'tesoreria', system: 'Tango Gestión', minutes: [2, 4] })
    factCases.push({ id: `FC-A-${String(3001 + i).padStart(8, '0')}`, start: workTime(r, month, month + 4), seq })
  }

  const recCases: { id: string; start: number; seq: LogRowSpec[] }[] = []
  for (let i = 0; i < 90; i++) {
    const seq: LogRowSpec[] = [
      { activity: 'Reclamo registrado', gapMin: [0, 0], user: 'atencion', system: 'Mesa de ayuda', minutes: [3, 8] },
      { activity: 'Asignado a responsable', gapMin: [30, 600], user: 'atencion', system: 'Mesa de ayuda', minutes: [1, 3] }
    ]
    const resp = pick(r, ['comercial.ana', 'comercial.jose', 'logistica'])
    seq.push({ activity: 'Respuesta al cliente', gapMin: [60, 2880], user: resp, system: 'Mesa de ayuda', minutes: [8, 25] })
    if (r() < 0.25) {
      seq.push({ activity: 'Reabierto', gapMin: [600, 4000], user: 'atencion', system: 'Mesa de ayuda', minutes: [1, 3] })
      seq.push({ activity: 'Respuesta al cliente', gapMin: [60, 1440], user: resp, system: 'Mesa de ayuda', minutes: [8, 20] })
    }
    seq.push({ activity: 'Reclamo cerrado', gapMin: [10, 1440], user: 'atencion', system: 'Mesa de ayuda', minutes: [0.5, 2] })
    recCases.push({ id: `REC-${501 + i}`, start: workTime(r), seq })
  }

  const logMapping = { caseId: 'Nro', activity: 'Estado', timestamp: 'Fecha', performer: 'Usuario', application: 'Sistema' }
  tx(db, () => {
    importLogRows(db, buildLog(r, 'tango_altas_sep-oct.csv', false, altaCases, dmy), { mapping: logMapping, processId: altaId, dateOrder: 'dmy' })
    importLogRows(db, buildLog(r, 'tango_pedidos_sep-oct.csv', false, pedCases, dmy), { mapping: logMapping, processId: pedidosId, dateOrder: 'dmy' })
    importLogRows(db, buildLog(r, 'tango_facturas_sep-oct.xlsx', true, factCases, ymd), {
      mapping: { ...logMapping, durationMinutes: 'Minutos' },
      processId: factId
    })
    importLogRows(db, buildLog(r, 'mesa_de_ayuda_reclamos.csv', true, recCases, dmy), {
      mapping: { ...logMapping, durationMinutes: 'Minutos' },
      newProcessName: N.reclamos
    })
  })

  // 3) Capturas de pantalla de dos colaboradores (vía importCaptureData, la misma que usa importCaptures)
  const martinRecs: Recording[] = recordedPed.map((n, i) => {
    const specs: RecStepSpec[] = [{ name: 'Recibir pedido', minutes: [1.5, 2.5], apps: [{ app: 'WhatsApp', share: 1 }] }]
    if (i !== 3) specs.push({ name: 'Consultar stock en planilla', minutes: [3, 5], apps: [{ app: 'Excel', share: 0.75 }, { app: 'WhatsApp', share: 0.25 }] })
    specs.push({
      name: 'Cargar pedido en Tango',
      minutes: [11, 15],
      apps: [
        { app: 'Tango Gestión', share: 0.7 },
        { app: 'WhatsApp', share: 0.2 },
        { app: 'Excel', share: 0.1 }
      ]
    })
    specs.push({ name: 'Confirmar pedido al cliente', minutes: [1.5, 2.5], apps: [{ app: 'WhatsApp', share: 1 }] })
    const start = Date.UTC(2026, 9, 19 + (i % 4), 13 + (i % 3), 10 + i * 3)
    const label = [`ped ${n}`, `PED ${n}`, `Ped-${n}`][i % 3]
    return buildRecording(r, `rec-martin-${i + 1}`, start, pedidosId, N.pedidos, label, specs, i === 1 ? 'El cliente mandó el pedido en tres audios, tuve que escucharlos dos veces.' : undefined)
  })
  martinRecs.push({
    id: 'rec-martin-pasiva-1',
    kind: 'passive',
    processId: null,
    processName: null,
    caseId: null,
    startedAt: '2026-10-23T12:00:00.000Z',
    endedAt: '2026-10-23T14:00:00.000Z',
    steps: [],
    notes: [],
    segments: [
      ['WhatsApp', 0, 25], ['Tango Gestión', 25, 60], ['Excel', 60, 75], ['Gmail', 75, 90], ['Tango Gestión', 90, 110], ['WhatsApp', 110, 120]
    ].map(([app, a, b]) => ({
      app: app as string,
      startedAt: new Date(Date.UTC(2026, 9, 23, 12, a as number)).toISOString(),
      endedAt: new Date(Date.UTC(2026, 9, 23, 12, b as number)).toISOString(),
      activeSeconds: Math.round(((b as number) - (a as number)) * 60 * 0.8),
      clipboardChanges: 2
    }))
  })
  const caroRecs: Recording[] = recordedCli.map((n, i) =>
    buildRecording(r, `rec-caro-${i + 1}`, Date.UTC(2026, 9, 20 + i, 14, 5 + i * 7), null, N.alta, `cli ${n}`, [
      { name: 'Recibir solicitud de alta', minutes: [2, 3], apps: [{ app: 'Gmail', share: 1 }] },
      { name: 'Validar CUIT en AFIP', minutes: [3, 5], apps: [{ app: 'AFIP (web)', share: 0.85 }, { app: 'Gmail', share: 0.15 }] },
      { name: 'Cargar cliente en Tango', minutes: [6, 8.5], apps: [{ app: 'Tango Gestión', share: 0.8 }, { app: 'Gmail', share: 0.2 }] },
      { name: 'Avisar al vendedor', minutes: [1, 2], apps: [{ app: 'Gmail', share: 1 }] }
    ])
  )
  const files: { name: string; data: CaptureFile }[] = [
    { name: 'martin_octubre.radarcap', data: { format: 'radarcap', version: 1, collaborator: 'Martín', os: 'win32', exportedAt: '2026-10-24T18:00:00.000Z', recordings: martinRecs } },
    { name: 'carolina_octubre.radarcap', data: { format: 'radarcap', version: 1, collaborator: 'Carolina', os: 'darwin', exportedAt: '2026-10-24T18:30:00.000Z', recordings: caroRecs } }
  ]
  tx(db, () => {
    for (const f of files) importCaptureData(db, f.data, f.name)
  })

  // 4) Recomendaciones por reglas
  core.analysis.suggestByRules(projectId)
}
