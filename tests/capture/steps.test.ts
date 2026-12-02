import { describe, it, expect } from 'vitest'
import { nextStep, stepSelection } from '../../src/renderer/src/collab/steps'

const kit = ['A', 'B', 'C', 'D']

describe('pasos propuestos en la grabación', () => {
  it('sin nada marcado propone el primero y avanza en orden', () => {
    expect(nextStep([], kit, null)).toBe('A')
    expect(nextStep(['A'], kit, 'A')).toBe('B')
    expect(nextStep(['A', 'B', 'C'], kit, 'C')).toBe('D')
  })

  it('si se salteó un paso, sigue hacia adelante desde el paso actual', () => {
    expect(nextStep(['A', 'C'], kit, 'C')).toBe('D')
  })

  it('si no queda nada adelante vuelve al primero pendiente; con todo marcado, null', () => {
    expect(nextStep(['A', 'C', 'D'], kit, 'D')).toBe('B')
    expect(nextStep(kit, kit, 'D')).toBeNull()
  })

  it('un paso actual que no es del kit no rompe la propuesta', () => {
    expect(nextStep(['A', 'Otro'], kit, 'Otro')).toBe('B')
  })

  it('ventana chica: la elección manual vale hasta marcar; al limpiarla el selector avanza y no repite el paso', () => {
    // Elige C a mano (salteando B) con A ya marcado.
    expect(stepSelection('C', kit, nextStep(['A'], kit, 'A'))).toBe('C')
    // Después de marcar C la elección se limpia (''): el selector propone D, no C otra vez.
    expect(stepSelection('', kit, nextStep(['A', 'C'], kit, 'C'))).toBe('D')
    // Una elección que ya no está en el kit se ignora.
    expect(stepSelection('X', kit, 'B')).toBe('B')
    expect(stepSelection('', [], null)).toBe('')
  })
})
