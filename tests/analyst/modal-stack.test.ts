import { describe, expect, it } from 'vitest'
import { isTopModal, pushModal, removeModal } from '../../src/renderer/src/ui/index'

describe('pila de modales: Escape cierra solo el de arriba', () => {
  it('una confirmación abierta encima de otro modal es la única que responde', () => {
    const stack: object[] = []
    const form = {}; const confirm = {}
    pushModal(stack, form)
    expect(isTopModal(stack, form)).toBe(true)
    pushModal(stack, confirm)
    expect(isTopModal(stack, confirm)).toBe(true)
    expect(isTopModal(stack, form)).toBe(false)
    removeModal(stack, confirm)
    expect(isTopModal(stack, form)).toBe(true)
  })
  it('sacar uno de abajo deja arriba al que estaba', () => {
    const stack: object[] = []
    const a = {}; const b = {}
    pushModal(stack, a); pushModal(stack, b)
    removeModal(stack, a)
    expect(isTopModal(stack, b)).toBe(true)
    expect(stack).toHaveLength(1)
  })
  it('sin modales ninguno está arriba; sacar uno que no está no rompe nada', () => {
    const stack: object[] = []
    expect(isTopModal(stack, {})).toBe(false)
    removeModal(stack, {})
    expect(stack).toHaveLength(0)
  })
})
