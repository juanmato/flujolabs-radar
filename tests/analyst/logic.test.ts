import { describe, expect, it } from 'vitest'
import type { ExtractedProcess } from '@shared/types'
import {
  AI_CONSENT_EXTRACT, AI_CONSENT_PROPOSE, NEW_PROCESS, annulledReviewNotice, applyUnloadGuard, draftsFromProposal, draftsToProcesses,
  SHARE_FIELD_LABEL, UNASSESSED_NOTE, UNASSESSED_NOTE_DEFAULTS, UNASSESSED_NOTE_EXTRACTED, evidenceRefText, isUnverifiedQuoteRef,
  shareFieldHint, unassessedNote, extractionSavedMessage, interpretedText, isUnassessed, numStr, parseNum, readNum, rulesOverwriteNeedsConfirm, shouldBlockUnload,
  splitDateOrderWarnings, stepCounts, stepsAdded, unloadHandler, variantsTitle, volumeNotice
} from '../../src/renderer/src/analyst/logic'

describe('parseNum: números escritos al estilo es-AR', () => {
  it.each([
    ['8.500', 8500],
    ['1.200', 1200],
    ['1.200.000', 1200000],
    ['8,5', 8.5],
    ['8.5', 8.5],
    ['12.50', 12.5],
    ['0.125', 0.125],
    ['0,125', 0.125],
    ['1.234,56', 1234.56],
    ['8.500,50', 8500.5],
    ['1,234.56', 1234.56],
    ['1,234,567', 1234567],
    ['8500', 8500],
    ['$ 9.500', 9500],
    ['35 %', 35],
    ['-3,5', -3.5],
    [' 42 ', 42]
  ])('%s → %s', (raw, expected) => {
    expect(parseNum(raw)).toBe(expected)
  })

  it('la coma sola siempre es decimal, también con tres dígitos', () => {
    expect(parseNum('1,500')).toBe(1.5)
  })

  it('vacío → null', () => {
    expect(parseNum('')).toBeNull()
    expect(parseNum('   ')).toBeNull()
  })

  it.each(['abc', '1.2.3', '8.50.000', '1,2,3', '12.3456,7.8', '1.23,45', '.', ',', '1e3', '8..5'])('texto inválido %s → NaN', (raw) => {
    expect(parseNum(raw)).toBeNaN()
  })
})

describe('readNum', () => {
  it('devuelve null si está vacío y no es obligatorio', () => {
    expect(readNum('', 'Costo')).toBeNull()
  })
  it('exige el dato obligatorio', () => {
    expect(() => readNum('', 'Costo', { required: true })).toThrow('Completá "Costo".')
  })
  it('explica el formato cuando no se entiende', () => {
    expect(() => readNum('1.2.3', 'Costo')).toThrow(/coma para los decimales/)
  })
  it('valida mínimo y máximo sobre el valor interpretado', () => {
    expect(readNum('8.500', 'Costo', { min: 0 })).toBe(8500)
    expect(() => readNum('1.500', '% de retrabajo', { max: 100 })).toThrow(/no puede ser mayor que 100/)
    expect(() => readNum('-1', 'Casos', { min: 0 })).toThrow(/no puede ser menor que 0/)
  })
})

describe('numStr e interpretedText', () => {
  it('lo que muestra numStr se vuelve a leer igual', () => {
    for (const n of [8500, 8.5, 1234.56, 0.125, 1200000, 12.5]) expect(parseNum(numStr(n))).toBe(n)
  })
  it('muestra cómo se interpreta lo escrito', () => {
    expect(interpretedText('8.500')).toBe('8.500')
    expect(interpretedText('8.5')).toBe('8,5')
    expect(interpretedText('8,5')).toBe('8,5')
    expect(interpretedText('1.234,56')).toBe('1.234,56')
    expect(interpretedText('8500')).toBe('8.500')
    expect(interpretedText('1,500')).toBe('1,5')
  })
  it('no molesta con enteros cortos ni con el campo vacío', () => {
    expect(interpretedText('')).toBeNull()
    expect(interpretedText('120')).toBeNull()
  })
  it('avisa cuando no se entiende', () => {
    expect(interpretedText('1.2.3')).toBe('No se entiende como número')
  })
})

describe('volumeNotice: de dónde saca el puntaje cada dato', () => {
  it('sin mediciones no hay aviso', () => {
    expect(volumeNotice('declared', 'declared')).toBeNull()
    expect(volumeNotice('none', 'none')).toBeNull()
    expect(volumeNotice('declared', 'none')).toBeNull()
  })
  it('solo capturas de pantalla: los minutos salen de la pantalla y los casos siguen saliendo del campo', () => {
    const n = volumeNotice('declared', 'screen')!
    expect(n.cases).toContain('se sigue tomando de este campo')
    expect(n.cases).not.toContain('referencia')
    expect(n.minutes).toContain('medido en pantalla')
    expect(n.minutes).toContain('referencia')
  })
  it('pantalla sin casos declarados: pide completar el campo', () => {
    const n = volumeNotice('none', 'screen')!
    expect(n.cases).toContain('completalo')
  })
  it('registro sin duraciones: los casos salen del registro y los minutos del campo', () => {
    const n = volumeNotice('log', 'declared')!
    expect(n.cases).toContain('registro del sistema')
    expect(n.cases).toContain('referencia')
    expect(n.minutes).toContain('se sigue tomando de este campo')
  })
  it('todo medido: los dos quedan como referencia', () => {
    const n = volumeNotice('log', 'screen')!
    expect(n.cases).toContain('referencia')
    expect(n.minutes).toContain('referencia')
  })
})

describe('rulesOverwriteNeedsConfirm', () => {
  it('no hay nada que pisar si no existe', () => {
    expect(rulesOverwriteNeedsConfirm({ exists: false, origin: 'manual', reviewState: 'pending' })).toBe(false)
  })
  it('avisa si es manual, de IA o está descartada', () => {
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'manual', reviewState: 'pending' })).toBe(true)
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'ai', reviewState: 'pending' })).toBe(true)
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'rules', reviewState: 'rejected' })).toBe(true)
  })
  it('una pendiente de reglas se regenera sin preguntar; una validada no se toca', () => {
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'rules', reviewState: 'pending' })).toBe(false)
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'ai', reviewState: 'validated' })).toBe(false)
    expect(rulesOverwriteNeedsConfirm({ exists: true, origin: 'manual', reviewState: 'ready' })).toBe(false)
  })
})

describe('borrador de la revisión de una extracción', () => {
  const proc = (over: Partial<ExtractedProcess> = {}): ExtractedProcess => ({
    name: 'Facturación', description: '', owner: '', matchProcessId: null, painPoints: '',
    casesPerMonth: null, minutesPerCase: null, peopleCount: null, ruleBased: null, judgmentRequired: null, stability: null,
    steps: [
      { activity: 'Cargar pedido', role: 'Ventas', application: 'ERP', declaredMinutes: 2.5, rule: '', quote: '' },
      { activity: 'Emitir factura', role: 'Admin', application: 'ERP', declaredMinutes: null, rule: '', quote: '' }
    ],
    ...over
  } as ExtractedProcess)

  it('arma el borrador con la coincidencia que propuso la IA', () => {
    const d = draftsFromProposal([proc(), proc({ matchProcessId: 'p1' })])
    expect(d[0].match).toBe(NEW_PROCESS)
    expect(d[1].match).toBe('p1')
    expect(d[0].steps[0].minutes).toBe('2,5')
    expect(d.every((x) => x.include)).toBe(true)
  })

  it('guarda solo los tildados, con las correcciones del borrador', () => {
    const d = draftsFromProposal([proc(), proc({ name: 'Cobranzas' })])
    d[1].include = false
    d[0].name = '  Facturación mensual '
    d[0].steps[0].minutes = '1.500'
    d[0].steps[1].activity = '   '
    const out = draftsToProcesses(d)
    expect(out).toHaveLength(1)
    expect(out[0].name).toBe('Facturación mensual')
    expect(out[0].matchProcessId).toBeNull()
    expect(out[0].steps).toHaveLength(1)
    expect(out[0].steps[0].declaredMinutes).toBe(1500)
    expect(out[0].steps[0]).not.toHaveProperty('key')
    expect(out[0].steps[0]).not.toHaveProperty('minutes')
  })

  it('un proceso nuevo necesita nombre', () => {
    const d = draftsFromProposal([proc()])
    d[0].name = ' '
    expect(() => draftsToProcesses(d)).toThrow(/sin nombre/)
  })

  it('al sumar pasos a un proceso existente no exige nombre y usa el del proceso elegido', () => {
    const d = draftsFromProposal([proc()])
    d[0].name = ''
    d[0].match = 'p9'
    const out = draftsToProcesses(d, { p9: 'Facturación a clientes' })
    expect(out[0].matchProcessId).toBe('p9')
    expect(out[0].name).toBe('Facturación a clientes')
  })

  it('rechaza minutos que no son un número', () => {
    const d = draftsFromProposal([proc()])
    d[0].steps[0].minutes = 'dos'
    expect(() => draftsToProcesses(d)).toThrow(/Minutos de "Cargar pedido"/)
  })

  it('sin el conteo real de pasos no da cifras: "Propuesta guardada"', () => {
    expect(extractionSavedMessage({ created: 2, updated: 1 })).toBe('Propuesta guardada.')
    expect(extractionSavedMessage({ created: 0, updated: 0 })).toBe('No se guardaron cambios.')
  })
  it('con el conteo real dice cuántos pasos se agregaron de verdad', () => {
    expect(extractionSavedMessage({ created: 2, updated: 1 }, { inExisting: 3, inNew: 7 }))
      .toBe('Listo: 2 procesos nuevos con 7 pasos y 3 pasos nuevos en el proceso que ya tenías.')
    expect(extractionSavedMessage({ created: 0, updated: 1 }, { inExisting: 1, inNew: 0 }))
      .toBe('Listo: 1 paso nuevo en el proceso que ya tenías.')
  })
  it('si todos los pasos ya estaban, no dice que se agregaron', () => {
    const msg = extractionSavedMessage({ created: 0, updated: 2 }, { inExisting: 0, inNew: 0 })
    expect(msg).toBe('Listo: ningún paso nuevo en los procesos que ya tenías (los propuestos ya estaban).')
    expect(msg).not.toMatch(/pasos agregados/)
  })
})

describe('stepsAdded: pasos agregados de verdad al guardar una extracción', () => {
  const list = (pairs: [string, number][]) => pairs.map(([id, nSteps]) => ({ process: { id }, nSteps }))
  it('cuenta solo los pasos nuevos en procesos existentes y todos los de procesos nuevos', () => {
    const before = stepCounts(list([['a', 4], ['b', 2]]))
    const after = stepCounts(list([['a', 6], ['b', 2], ['c', 5]]))
    expect(stepsAdded(before, after)).toEqual({ inExisting: 2, inNew: 5 })
  })
  it('un paso con nombre repetido no se suma (el proceso queda igual)', () => {
    expect(stepsAdded({ a: 3 }, { a: 3 })).toEqual({ inExisting: 0, inNew: 0 })
  })
  it('no cuenta negativos si otro proceso perdió pasos mientras tanto', () => {
    expect(stepsAdded({ a: 3, b: 5 }, { a: 4, b: 1 })).toEqual({ inExisting: 1, inNew: 0 })
  })
})

describe('volumeNotice: encabezado del aviso (C14)', () => {
  it('casos y minutos medidos: no dice que no cubren todo', () => {
    expect(volumeNotice('log', 'screen')!.heading).toBe('Este proceso tiene mediciones. Para el puntaje:')
    expect(volumeNotice('log', 'log')!.heading).toBe('Este proceso tiene mediciones. Para el puntaje:')
  })
  it('si alguno sale de lo declarado o falta, avisa que no cubren todo', () => {
    expect(volumeNotice('declared', 'screen')!.heading).toContain('pero no cubren todo')
    expect(volumeNotice('log', 'declared')!.heading).toContain('pero no cubren todo')
    expect(volumeNotice('none', 'screen')!.heading).toContain('pero no cubren todo')
  })
})

describe('procesos sin evaluar (C7)', () => {
  it('solo cuando el motor dice assessed: false', () => {
    expect(isUnassessed({ assessed: false })).toBe(true)
    expect(isUnassessed({ assessed: true })).toBe(false)
    expect(isUnassessed({})).toBe(false)
  })
  it('el aviso distingue datos de una entrevista sin confirmar de valores supuestos', () => {
    expect(unassessedNote({ assessed: true })).toBeNull()
    const ext = unassessedNote({ assessed: false, missing: ['Falta confirmar la evaluación del proceso: …'], potentialBreakdown: [{ detail: 'Reglas declaradas 5 de 5 (sin confirmar)' }] })
    expect(ext).toBe(UNASSESSED_NOTE_EXTRACTED)
    expect(ext).not.toMatch(/supuest|no se cargó/)
    expect(unassessedNote({ assessed: false, potentialBreakdown: [{ detail: 'Reglas 3 de 5 (supuesto, sin evaluar)' }] })).toBe(UNASSESSED_NOTE_DEFAULTS)
    expect(unassessedNote({ assessed: false })).toBe(UNASSESSED_NOTE)
    expect(UNASSESSED_NOTE).toContain('entrevista')
  })
})

describe('porcentaje de casos de la propuesta (cobertura)', () => {
  it('el nombre habla de cobertura, no de casos automatizables', () => {
    expect(SHARE_FIELD_LABEL).toBe('% de casos que entran en la propuesta')
  })
  it('la ayuda depende del tratamiento y nunca dice "sin intervención"', () => {
    expect(shareFieldHint('rule_workflow')).toContain('se procesan solos')
    expect(shareFieldHint('agent_with_human')).toContain('una persona los aprueba')
    expect(shareFieldHint('assist_human')).toContain('ayuda de la IA')
    expect(shareFieldHint('agent_full')).toContain('sin aprobar uno por uno')
    for (const t of ['rule_workflow', 'agent_full', 'agent_with_human', 'assist_human', 'keep_human', 'standardize', 'eliminate_simplify', 'need_more_info']) {
      expect(shareFieldHint(t)).not.toMatch(/sin intervención/)
    }
    for (const t of ['agent_with_human', 'assist_human']) expect(shareFieldHint(t)).not.toMatch(/automatiz|solos/)
  })
})

describe('citas no verificadas', () => {
  it('reconoce las dos formas de la marca', () => {
    expect(isUnverifiedQuoteRef('process:p1#cita no verificada')).toBe(true)
    expect(isUnverifiedQuoteRef('process:p1#paso 2 · cita no verificada')).toBe(true)
    expect(isUnverifiedQuoteRef('process:p1#paso 2')).toBe(false)
  })
  it('la etiqueta sin la marca no deja separadores colgando', () => {
    expect(evidenceRefText('cita no verificada')).toBe('')
    expect(evidenceRefText('paso 2 · cita no verificada')).toBe('paso 2')
    expect(evidenceRefText('paso 2')).toBe('paso 2')
    expect(evidenceRefText('')).toBe('')
  })
})

describe('revisión anulada (C9)', () => {
  const line = 'Revisión anulada el 25/11/2026: cambiaron los datos del proceso (se guardó la evaluación).'
  it('pendiente con la línea del motor al principio: devuelve esa línea', () => {
    expect(annulledReviewNotice({ reviewState: 'pending', assumptions: `${line}\nEl ERP sigue igual.` })).toBe(line)
    expect(annulledReviewNotice({ reviewState: 'pending', assumptions: `  ${line}` })).toBe(line)
  })
  it('no avisa si no está pendiente, si no empieza así o si no hay recomendación', () => {
    expect(annulledReviewNotice({ reviewState: 'validated', assumptions: line })).toBeNull()
    expect(annulledReviewNotice({ reviewState: 'pending', assumptions: `Supuesto. ${line}` })).toBeNull()
    expect(annulledReviewNotice({ reviewState: 'pending', assumptions: '' })).toBeNull()
    expect(annulledReviewNotice(null)).toBeNull()
  })
})

describe('aviso al cerrar la ventana (C11)', () => {
  it('frena con cambios sin guardar o con lecturas de IA en curso o sin revisar', () => {
    expect(shouldBlockUnload({ unsaved: [], extractionJobs: 0 })).toBe(false)
    expect(shouldBlockUnload({ unsaved: new Set(['process']), extractionJobs: 0 })).toBe(true)
    expect(shouldBlockUnload({ unsaved: ['assumptions'], extractionJobs: 0 })).toBe(true)
    expect(shouldBlockUnload({ unsaved: new Set<string>(), extractionJobs: 1 })).toBe(true)
  })
  it('registra el aviso mientras haga falta y lo quita después', () => {
    const win: { onbeforeunload: ((e: BeforeUnloadEvent) => unknown) | null } = { onbeforeunload: null }
    applyUnloadGuard(win, true)
    expect(win.onbeforeunload).toBe(unloadHandler)
    applyUnloadGuard(win, true)
    expect(win.onbeforeunload).toBe(unloadHandler)
    applyUnloadGuard(win, false)
    expect(win.onbeforeunload).toBeNull()
  })
  it('no pisa un manejador ajeno al quitar el suyo', () => {
    const other = (): void => undefined
    const win: { onbeforeunload: ((e: BeforeUnloadEvent) => unknown) | null } = { onbeforeunload: other }
    applyUnloadGuard(win, false)
    expect(win.onbeforeunload).toBe(other)
  })
  it('el manejador cancela la descarga', () => {
    let prevented = false
    const e = { preventDefault: () => { prevented = true }, returnValue: undefined as unknown } as unknown as BeforeUnloadEvent
    const ret = unloadHandler(e)
    expect(prevented).toBe(true)
    expect(ret).toBeTruthy()
  })
})

describe('consentimiento de IA (C12)', () => {
  it('cubre el texto completo al extraer', () => {
    expect(AI_CONSENT_EXTRACT).toMatch(/texto completo/)
    expect(AI_CONSENT_EXTRACT).toMatch(/entrevista o documento/)
  })
  it('cubre la ficha resumida al pedir recomendaciones, con lo que incluye y lo que no', () => {
    for (const w of ['ficha resumida', 'pasos', 'tiempos', 'cantidades', 'entrevistas y documentos', 'nombres de personas', 'grabaciones', 'filas de los registros']) {
      expect(AI_CONSENT_PROPOSE).toContain(w)
    }
  })
})

describe('título de variantes (C13)', () => {
  it('con variantes medidas usa la cantidad del motor', () => {
    expect(variantsTitle(4, 6)).toBe('Formas de hacerlo (4)')
  })
  it('con pocos casos no dice 0: usa las listadas y lo aclara', () => {
    expect(variantsTitle(0, 2)).toBe('Formas de hacerlo (2) (pocos casos para comparar)')
  })
})

describe('avisos de orden de fechas al importar un registro (C16)', () => {
  it('separa los avisos de orden de fecha del motor del resto', () => {
    const detected = 'Las fechas del archivo están en mes/día/año; se importaron así aunque estaba elegido día/mes/año.'
    const mixed = 'Se omitieron 2 fila(s) cuya fecha no coincide con el orden día/mes/año elegido (por ejemplo: fila 3). El archivo mezcla los dos órdenes.'
    const skipped = 'Se omitieron 1 fila(s) sin caso, actividad o fecha válida (por ejemplo: fila 9).'
    expect(splitDateOrderWarnings([skipped, detected, mixed])).toEqual({ dateOrder: [detected, mixed], other: [skipped] })
    expect(splitDateOrderWarnings([])).toEqual({ dateOrder: [], other: [] })
  })
})
