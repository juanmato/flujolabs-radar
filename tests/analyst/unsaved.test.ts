import { describe, expect, it } from 'vitest'
import { UNSAVED_TEXT_SOURCE, isSameNav, mergeLoadedText, shouldBlockUnload, unsavedLeaveMessage } from '../../src/renderer/src/analyst/logic'

describe('unsavedLeaveMessage: aviso al navegar con cambios sin guardar', () => {
  it('sin cambios no pregunta', () => {
    expect(unsavedLeaveMessage([])).toBeNull()
    expect(unsavedLeaveMessage(new Set())).toBeNull()
  })
  it('cubre cualquier clave registrada, no solo el detalle de proceso', () => {
    expect(unsavedLeaveMessage(['assumptions'])).toBe('Si seguís, se pierden los cambios que no guardaste en Supuestos y pesos.')
    expect(unsavedLeaveMessage([UNSAVED_TEXT_SOURCE])).toContain('la entrevista o documento que estabas cargando')
    expect(unsavedLeaveMessage(['process'])).toContain('el proceso que estabas editando')
  })
  it('nombra varias partes juntas', () => {
    expect(unsavedLeaveMessage(new Set(['process', 'assumptions', UNSAVED_TEXT_SOURCE])))
      .toBe('Si seguís, se pierden los cambios que no guardaste en el proceso que estabas editando, Supuestos y pesos y la entrevista o documento que estabas cargando.')
  })
  it('una clave desconocida igual pide confirmación', () => {
    expect(unsavedLeaveMessage(['otra-cosa'])).toBe('Si seguís, se pierden los cambios que no guardaste.')
  })
  it('el texto de la entrevista también frena el cierre de la ventana', () => {
    expect(shouldBlockUnload({ unsaved: [UNSAVED_TEXT_SOURCE], extractionJobs: 0 })).toBe(true)
  })
})

describe('isSameNav', () => {
  it('misma sección y mismo proceso', () => {
    expect(isSameNav({ section: 'prioridades' }, { section: 'prioridades' })).toBe(true)
    expect(isSameNav({ section: 'procesos', processId: 'a' }, { section: 'procesos', processId: 'a' })).toBe(true)
  })
  it('del detalle a la lista, o a otra sección, es distinto', () => {
    expect(isSameNav({ section: 'procesos', processId: 'a' }, { section: 'procesos' })).toBe(false)
    expect(isSameNav({ section: 'prioridades' }, { section: 'ajustes' })).toBe(false)
  })
})

describe('mergeLoadedText: cargar un archivo sobre texto ya escrito', () => {
  it('reemplaza', () => {
    expect(mergeLoadedText('notas viejas', 'archivo', 'replace')).toBe('archivo')
  })
  it('agrega al final con una línea en blanco', () => {
    expect(mergeLoadedText('notas viejas\n\n', '\narchivo', 'append')).toBe('notas viejas\n\narchivo')
  })
  it('si no había texto, agregar es lo mismo que reemplazar', () => {
    expect(mergeLoadedText('   ', 'archivo', 'append')).toBe('archivo')
  })
  it('un archivo vacío no borra lo escrito al agregar', () => {
    expect(mergeLoadedText('notas', '  ', 'append')).toBe('notas')
  })
})
