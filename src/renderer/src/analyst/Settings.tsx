import { useState } from 'react'
import type { AppSettings } from '@shared/types'
import { Badge, Button, Callout, Card, Field, useAsync, useUi } from '../ui'

type KeyStorage = AppSettings['apiKeyStorage']
const KEY_BADGE: Record<KeyStorage, { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string }> = {
  encrypted: { tone: 'ok', label: 'Clave cargada' },
  plain: { tone: 'warn', label: 'Clave cargada, sin cifrar' },
  unreadable: { tone: 'bad', label: 'Clave ilegible' },
  none: { tone: 'neutral', label: 'Sin clave' }
}
const SAVED_TOAST: Record<KeyStorage, string> = {
  encrypted: 'Clave guardada cifrada con el llavero del sistema.',
  plain: 'Clave guardada sin cifrar: este sistema no tiene llavero.',
  unreadable: 'La clave se guardó, pero no se puede leer en este equipo. Volvé a cargarla.',
  none: 'No se pudo guardar la clave.'
}

const MODELS: { id: string; label: string }[] = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 — el más capaz (por defecto)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 — más barato' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 — el más barato' }
]

export function SettingsPage({ settings, onSettings, onSwitchMode, onBack }: {
  settings: AppSettings
  onSettings: (s: AppSettings) => void
  onSwitchMode: () => void
  onBack?: () => void
}) {
  const ui = useUi()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState<'' | 'save' | 'test' | 'clear' | 'model'>('')
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null)
  const info = useAsync(() => window.radar.app.getInfo(), [])

  const saveKey = async (): Promise<void> => {
    if (!key.trim()) { ui.toast('Pegá la clave antes de guardar.', 'error'); return }
    setBusy('save'); setTest(null)
    try {
      const s = await window.radar.app.setApiKey(key.trim())
      onSettings(s); setKey('')
      const st = s.apiKeyStorage ?? (s.apiKeySet ? 'encrypted' : 'none')
      ui.toast(SAVED_TOAST[st], st === 'encrypted' || st === 'plain' ? 'info' : 'error')
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const testKey = async (): Promise<void> => {
    setBusy('test'); setTest(null)
    try {
      const err = await window.radar.ai.test()
      setTest(err ? { ok: false, message: err } : { ok: true, message: 'La conexión funciona. Ya podés usar las funciones de IA.' })
    } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const clearKey = async (): Promise<void> => {
    const ok = await ui.confirm({ title: 'Borrar la clave', message: 'Se borra la clave de esta computadora. Las funciones de IA dejan de estar disponibles hasta que cargues otra.', confirmLabel: 'Borrar clave', danger: true })
    if (!ok) return
    setBusy('clear'); setTest(null)
    try { onSettings(await window.radar.app.setApiKey(null)); ui.toast('Clave borrada.') } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  const setModel = async (model: string): Promise<void> => {
    setBusy('model')
    try { onSettings(await window.radar.app.setModel(model)); ui.toast('Modelo actualizado.') } catch (e) { ui.fail(e) } finally { setBusy('') }
  }

  // Compatibilidad: si el proceso principal todavía no informa cómo quedó guardada, se deduce de apiKeySet.
  const storage: KeyStorage = settings.apiKeyStorage ?? (settings.apiKeySet ? 'encrypted' : 'none')
  const hasStored = storage !== 'none'
  const badge = KEY_BADGE[storage]
  const known = MODELS.some((m) => m.id === settings.model)

  return (
    <div className="page a-settings">
      <div className="page-header">
        <div className="titles">
          <h1>Ajustes</h1>
          <p className="muted">Configuración de esta computadora. Vale para todos los diagnósticos.</p>
        </div>
        {onBack && <div className="actions"><Button onClick={onBack} data-testid="settings-back">Volver</Button></div>}
      </div>

      <div className="a-stack">
        <Card title="Inteligencia artificial (opcional)" actions={<span data-testid="settings-key-state"><Badge tone={badge.tone}>{badge.label}</Badge></span>}>
          <p className="muted small">
            Con una clave de Anthropic, la app puede leer entrevistas y proponer procesos y pasos, y sugerir recomendaciones.
            Todo lo demás funciona sin IA. La clave queda solo en esta computadora y se usa únicamente para hablar con Anthropic.
          </p>
          {storage === 'encrypted' && <p className="small" style={{ marginTop: 0 }} data-testid="settings-key-storage">La clave está guardada cifrada con el llavero del sistema.</p>}
          {storage === 'plain' && (
            <div style={{ marginBottom: 12 }} data-testid="settings-key-storage">
              <Callout tone="warn">Este sistema no tiene llavero, así que la clave queda sin cifrar en un archivo de la carpeta de datos, legible solo por tu usuario. Si otras personas usan tu usuario en esta computadora, pueden leerla.</Callout>
            </div>
          )}
          {storage === 'unreadable' && (
            <div style={{ marginBottom: 12 }} data-testid="settings-key-storage">
              <Callout tone="bad">La clave guardada no se puede leer en este equipo: volvé a cargarla.</Callout>
            </div>
          )}
          <div className="col">
            <Field label={storage === 'unreadable' ? 'Volver a cargar la clave de API de Anthropic' : hasStored ? 'Reemplazar clave de API de Anthropic' : 'Clave de API de Anthropic'} hint="Empieza con sk-ant-. La conseguís en console.anthropic.com.">
              <div className="a-key-row">
                <input className="input" type="password" autoComplete="off" spellCheck={false} placeholder={settings.apiKeySet ? '•••••••• (ya hay una guardada)' : 'sk-ant-…'}
                  value={key} onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void saveKey() }} data-testid="settings-api-key" />
              </div>
            </Field>
            <div className="row wrap">
              <Button variant="primary" onClick={saveKey} busy={busy === 'save'} disabled={!key.trim()} data-testid="settings-save-key">Guardar</Button>
              <Button onClick={testKey} busy={busy === 'test'} disabled={!settings.apiKeySet} data-testid="settings-test-key">Probar conexión</Button>
              <Button variant="danger" onClick={clearKey} busy={busy === 'clear'} disabled={!hasStored} data-testid="settings-clear-key">Borrar clave</Button>
            </div>
            {test && <Callout tone={test.ok ? 'ok' : 'bad'}>{test.message}</Callout>}
            <Field label="Modelo" hint="Los más capaces leen mejor entrevistas largas; los más baratos alcanzan para pruebas.">
              <select className="select" value={settings.model} onChange={(e) => void setModel(e.target.value)} disabled={busy === 'model'} data-testid="settings-model">
                {!known && <option value={settings.model}>{settings.model}</option>}
                {MODELS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
              </select>
            </Field>
          </div>
        </Card>

        <Card title="Información">
          {info.data ? (
            <div className="col">
              <div className="row"><span className="muted" style={{ width: 140 }}>Versión</span><span>{info.data.version}</span></div>
              <div className="row top">
                <span className="muted" style={{ width: 140, flex: 'none' }}>Carpeta de datos</span>
                <span className="mono grow" style={{ overflowWrap: 'anywhere' }}>{info.data.dataDir}</span>
                <Button size="sm" onClick={() => window.radar.app.openDataDir().catch(ui.fail)} data-testid="settings-open-data">Abrir carpeta</Button>
              </div>
              <p className="small muted" style={{ margin: 0 }}>Todos los diagnósticos se guardan en esa carpeta, en esta computadora.</p>
            </div>
          ) : info.error ? <Callout tone="bad">{info.error}</Callout> : <span className="muted">Cargando…</span>}
        </Card>

        <Card title="Modo de uso">
          <p className="muted small">Si esta computadora la va a usar un colaborador para registrar su trabajo, cambiá de modo. Tus diagnósticos no se borran.</p>
          <Button onClick={onSwitchMode} data-testid="settings-switch-mode">Cambiar de modo</Button>
        </Card>
      </div>
    </div>
  )
}
