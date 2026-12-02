import { describe, expect, it } from 'vitest'
import type { ActiveRecording } from '@shared/types'
import { FOREGROUND_UNSUPPORTED_NOTE, RECOVERED_PAUSE_NOTICE, keepRecoveredNotice, recoveredPausedId } from '../../src/renderer/src/collab/logic'

const rec = (id: string, paused: boolean): ActiveRecording => ({
  id, kind: 'guided', processName: 'Cargar pedido', caseId: null, startedAt: '2026-11-25T10:00:00.000Z', paused,
  elapsedSeconds: 0, activeSeconds: 0, currentApp: null, currentStep: null, steps: [], notes: [], appTotals: []
})

describe('grabación recuperada en pausa', () => {
  it('avisa si la primera vez que se carga el estado ya hay una grabación en pausa', () => {
    expect(recoveredPausedId({ recording: rec('r1', true) })).toBe('r1')
  })
  it('no avisa si no hay grabación o está en marcha', () => {
    expect(recoveredPausedId({ recording: null })).toBeNull()
    expect(recoveredPausedId({ recording: rec('r1', false) })).toBeNull()
    expect(recoveredPausedId(null)).toBeNull()
  })
  it('el aviso se va al reanudar, terminar o cambiar de grabación', () => {
    expect(keepRecoveredNotice('r1', { recording: rec('r1', true) })).toBe(true)
    expect(keepRecoveredNotice('r1', { recording: rec('r1', false) })).toBe(false)
    expect(keepRecoveredNotice('r1', { recording: null })).toBe(false)
    expect(keepRecoveredNotice('r1', { recording: rec('r2', true) })).toBe(false)
    expect(keepRecoveredNotice(null, { recording: rec('r1', true) })).toBe(false)
  })
  it('texto del aviso', () => {
    expect(RECOVERED_PAUSE_NOTICE).toBe('Se recuperó tu grabación en pausa porque la aplicación se cerró. Revisá si querés seguir o terminarla.')
  })
})

describe('aviso sin detección de la aplicación en primer plano', () => {
  const text = FOREGROUND_UNSUPPORTED_NOTE.join(' ')
  it('dice que igual puede grabar pasos y tiempos', () => {
    expect(text).toMatch(/Igual podés grabar tus pasos y tiempos/)
  })
  it('la exportación de ActivityWatch va directo a la agencia y avisa de los títulos de ventana', () => {
    expect(text).toMatch(/si la agencia te pide usar ActivityWatch/i)
    expect(text).toMatch(/directamente a la agencia/)
    expect(text).toMatch(/títulos de las ventanas/)
    expect(text).toMatch(/la agencia los descarta al importarla/)
  })
  it('no sugiere que el colaborador cargue los datos en Radar', () => {
    expect(text).not.toMatch(/carg\w* .*en Radar/i)
    expect(text).not.toMatch(/importá/i)
  })
})
