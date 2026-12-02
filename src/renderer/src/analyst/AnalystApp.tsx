import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppSettings, ProjectMeta, SaveResult, Source } from '@shared/types'
import { Button, Modal, errorMessage, useAsync, useUi } from '../ui'
import './analyst.css'
import { ProjectCtx, type ExtractionJob, type Nav, type ProjectCtxValue, type Section } from './common'
import { ProjectsScreen } from './Projects'
import { SettingsPage } from './Settings'
import { OverviewView } from './Overview'
import { SourcesView } from './Sources'
import { ProcessesView } from './Processes'
import { ProcessDetailView } from './ProcessDetail'
import { PrioritiesView } from './Priorities'
import { ReportView } from './Report'
import { ExtractionReview } from './Extraction'
import { AI_CONSENT_EXTRACT, AI_CONSENT_PROPOSE, applyUnloadGuard, isSameNav, shouldBlockUnload, unsavedLeaveMessage } from './logic'

export function AnalystApp({ settings, onSettings, onSwitchMode }: { settings: AppSettings; onSettings: (s: AppSettings) => void; onSwitchMode: () => void }) {
  const [project, setProject] = useState<ProjectMeta | null>(null)
  const [showSettings, setShowSettings] = useState(false)

  if (project) {
    return <ProjectShell key={project.id} initial={project} settings={settings} onSettings={onSettings} onSwitchMode={onSwitchMode} onClose={() => setProject(null)} />
  }
  if (showSettings) {
    return <div className="main" style={{ height: "100%" }}><SettingsPage settings={settings} onSettings={onSettings} onSwitchMode={onSwitchMode} onBack={() => setShowSettings(false)} /></div>
  }
  return <ProjectsScreen onOpen={setProject} onSettings={() => setShowSettings(true)} onSwitchMode={onSwitchMode} />
}

type AiModal =
  | { type: 'nokey' }
  | { type: 'consent'; kind: 'extract' | 'propose'; run: () => void }

function ProjectShell({ initial, settings, onSettings, onSwitchMode, onClose }: {
  initial: ProjectMeta
  settings: AppSettings
  onSettings: (s: AppSettings) => void
  onSwitchMode: () => void
  onClose: () => void
}) {
  const ui = useUi()
  const [project, setProject] = useState<ProjectMeta>(initial)
  const [nav, setNav] = useState<Nav>({ section: 'resumen' })
  const [version, setVersion] = useState(0)
  const [aiModal, setAiModal] = useState<AiModal | null>(null)
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentBusy, setConsentBusy] = useState(false)
  const [extractions, setExtractions] = useState<Record<string, ExtractionJob>>({})
  const [reviewing, setReviewing] = useState<string | null>(null)
  const projectRef = useRef(project)
  projectRef.current = project

  const counts = useAsync(async () => {
    const [sources, processes] = await Promise.all([
      window.radar.sources.list(project.id),
      window.radar.processes.list(project.id)
    ])
    const pending = processes.filter((p) => p.candidate?.reviewState === 'pending').length
    return { sources: sources.length, processes: processes.length, pending }
  }, [project.id, version])

  const refresh = useCallback(() => {
    setVersion((v) => v + 1)
    // El proyecto cambia su fecha de actualización y puede cambiar sus supuestos.
    window.radar.projects.list().then((list) => {
      const p = list.find((x) => x.id === projectRef.current.id)
      if (p) setProject(p)
    }, () => { /* no es crítico */ })
  }, [])

  const go = useCallback((n: Nav) => {
    setNav(n)
    document.querySelector('.main')?.scrollTo({ top: 0 })
  }, [])

  const navRef = useRef(nav)
  navRef.current = nav
  const extractionsRef = useRef(extractions)
  extractionsRef.current = extractions
  // Partes con cambios sin guardar (detalle de proceso, supuestos, entrevista a medio cargar...): se avisa
  // al cerrar la ventana (el proceso principal muestra el diálogo) y al navegar dentro de la app.
  const unsavedRef = useRef(new Set<string>())
  const syncUnload = useCallback(() => {
    applyUnloadGuard(window, shouldBlockUnload({ unsaved: unsavedRef.current, extractionJobs: Object.keys(extractionsRef.current).length }))
  }, [])
  const markUnsaved = useCallback((key: string, d: boolean) => {
    if (d) unsavedRef.current.add(key); else unsavedRef.current.delete(key)
    syncUnload()
  }, [syncUnload])
  const setDirty = useCallback((d: boolean) => { markUnsaved('process', d) }, [markUnsaved])
  // Lecturas con IA en curso o sin revisar (incluye la revisión abierta y los borradores de "Revisar después").
  useEffect(() => { syncUnload() }, [extractions, syncUnload])
  useEffect(() => () => applyUnloadGuard(window, false), [])

  /**
   * Pide confirmación si hay cambios sin guardar en cualquier parte (y, al salir del diagnóstico, trabajos de IA).
   * No borra las marcas a mano: cada parte las limpia sola al desmontarse, así que si después se cancela
   * (por ejemplo en el aviso de IA) el aviso al cerrar la ventana sigue activo.
   */
  const guard = useCallback(async (leavingProject: boolean): Promise<boolean> => {
    const message = unsavedLeaveMessage(unsavedRef.current)
    if (message) {
      const ok = await ui.confirm({ title: 'Hay cambios sin guardar', message, confirmLabel: 'Descartar cambios', danger: true })
      if (!ok) return false
    }
    if (leavingProject && Object.keys(extractionsRef.current).length > 0) {
      return ui.confirm({ title: 'Hay propuestas de IA sin revisar', message: 'Si salís del diagnóstico, se pierden las lecturas con IA en curso o sin revisar.', confirmLabel: 'Salir igual', danger: true })
    }
    return true
  }, [ui])
  const guardedGo = useCallback((n: Nav): void => {
    // Volver a la pantalla donde ya estás no desarma nada ni pierde cambios.
    if (isSameNav(navRef.current, n)) { go(n); return }
    void guard(false).then((ok) => { if (ok) go(n) })
  }, [guard, go])
  const leave = (fn: () => void): void => { void guard(true).then((ok) => { if (ok) fn() }) }

  const withAi = useCallback((kind: 'extract' | 'propose', run: () => void) => {
    if (!settings.apiKeySet) { setAiModal({ type: 'nokey' }); return }
    if (!projectRef.current.aiOptIn) { setConsentChecked(false); setAiModal({ type: 'consent', kind, run }); return }
    run()
  }, [settings.apiKeySet])

  const startExtraction = useCallback((source: Source) => {
    withAi('extract', () => {
      setExtractions((x) => ({ ...x, [source.id]: { sourceId: source.id, sourceName: source.name, status: 'running', startedAt: Date.now() } }))
      window.radar.ai.extract(projectRef.current.id, source.id).then((proposal) => {
        setExtractions((x) => ({ ...x, [source.id]: { sourceId: source.id, sourceName: source.name, status: 'done', proposal, startedAt: x[source.id]?.startedAt ?? Date.now() } }))
        ui.toast(proposal.processes.length
          ? `La IA terminó de leer "${source.name}". Revisá la propuesta antes de guardarla.`
          : `La IA leyó "${source.name}" pero no encontró procesos claros.`)
      }, (e) => {
        setExtractions((x) => { const n = { ...x }; delete n[source.id]; return n })
        ui.toast(`No se pudo leer "${source.name}" con IA: ${errorMessage(e)}`, 'error')
      })
    })
  }, [withAi, ui])

  const saved = useCallback((r: SaveResult, what: string) => {
    if (r.saved) ui.toast(r.path ? `${what} guardado en ${r.path}` : `${what} guardado.`)
  }, [ui])

  const acceptConsent = async (): Promise<void> => {
    if (aiModal?.type !== 'consent') return
    setConsentBusy(true)
    try {
      const p = await window.radar.projects.update(project.id, { aiOptIn: true })
      setProject(p); projectRef.current = p
      const run = aiModal.run
      setAiModal(null)
      run()
    } catch (e) { ui.fail(e) } finally { setConsentBusy(false) }
  }

  const ctx: ProjectCtxValue = useMemo(() => ({
    project, settings, version, refresh, setProject, go, guardedGo, withAi, extractions, startExtraction,
    reviewExtraction: (id: string) => setReviewing(id), saved, setDirty, markUnsaved
  }), [project, settings, version, refresh, go, guardedGo, withAi, extractions, startExtraction, saved, setDirty, markUnsaved])

  const jobs = Object.values(extractions)
  const c = counts.data
  const navItems: { id: Section; label: string; count?: number | string; warn?: boolean }[] = [
    { id: 'resumen', label: 'Resumen' },
    { id: 'fuentes', label: 'Fuentes', count: c?.sources },
    { id: 'procesos', label: 'Procesos', count: c?.processes },
    { id: 'prioridades', label: 'Prioridades' },
    { id: 'informe', label: 'Informe', count: c && c.pending > 0 ? `${c.pending} por revisar` : undefined, warn: true }
  ]

  const reviewJob = reviewing ? extractions[reviewing] : undefined

  return (
    <ProjectCtx.Provider value={ctx}>
      <div className="app">
        <nav className="sidebar" aria-label="Secciones del diagnóstico">
          <div className="brand"><span className="a-logo" aria-hidden="true">R</span>Radar de Procesos</div>
          <div className="a-client">
            <div className="a-client-name">{project.client || 'Sin cliente'}</div>
            <div className="a-project-name">{project.name}</div>
          </div>
          {navItems.map((it) => (
            <button key={it.id} type="button" className={`nav-item ${nav.section === it.id ? 'active' : ''}`} aria-current={nav.section === it.id ? 'page' : undefined}
              onClick={() => guardedGo({ section: it.id })} data-testid={`nav-${it.id}`}>
              {it.label}
              {it.count != null && <span className={`count ${it.warn ? 'warn' : ''}`}>{it.count}</span>}
            </button>
          ))}

          {jobs.length > 0 && (
            <div className="a-jobs" aria-live="polite">
              {jobs.map((j) => (
                <div key={j.sourceId} className="a-job">
                  {j.status === 'running' ? (
                    <div className="row"><span className="spinner" /><span>Leyendo «{j.sourceName}» con IA… puede tardar 1 o 2 minutos. Podés seguir trabajando.</span></div>
                  ) : (
                    <>
                      <span>Propuesta lista: «{j.sourceName}»</span>
                      <Button size="sm" variant="primary" onClick={() => setReviewing(j.sourceId)} data-testid="extraction-review-open">Revisar propuesta</Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="spacer" />
          <button type="button" className={`nav-item ${nav.section === 'ajustes' ? 'active' : ''}`} onClick={() => guardedGo({ section: 'ajustes' })} data-testid="nav-ajustes">Ajustes</button>
          <button type="button" className="nav-item" onClick={() => leave(onClose)} data-testid="nav-diagnosticos">Todos los diagnósticos</button>
          <button type="button" className="nav-item" onClick={() => leave(onSwitchMode)} data-testid="nav-switch-mode">Cambiar de modo</button>
        </nav>

        <main className="main">
          {nav.section === 'resumen' && <OverviewView />}
          {nav.section === 'fuentes' && <SourcesView />}
          {nav.section === 'procesos' && !nav.processId && <ProcessesView />}
          {nav.section === 'procesos' && nav.processId && <ProcessDetailView key={nav.processId} processId={nav.processId} />}
          {nav.section === 'prioridades' && <PrioritiesView />}
          {nav.section === 'informe' && <ReportView />}
          {nav.section === 'ajustes' && <SettingsPage settings={settings} onSettings={onSettings} onSwitchMode={() => leave(onSwitchMode)} />}
        </main>
      </div>

      {aiModal?.type === 'nokey' && (
        <Modal title="La IA es opcional" onClose={() => setAiModal(null)}
          footer={<><Button onClick={() => setAiModal(null)}>Ahora no</Button><Button variant="primary" onClick={() => { setAiModal(null); guardedGo({ section: 'ajustes' }) }} data-testid="ai-nokey-settings">Ir a Ajustes</Button></>}>
          {settings.apiKeyStorage === 'unreadable'
            ? <p>La clave guardada no se puede leer en este equipo: volvé a cargarla en Ajustes para usar la IA.</p>
            : <p>Para que la app lea entrevistas o sugiera recomendaciones con IA, necesitás cargar una clave de API de Anthropic en Ajustes.</p>}
          <p className="muted" style={{ margin: 0 }}>No es obligatorio: podés crear procesos a mano, cargar sus pasos y usar las sugerencias por reglas, que no usan IA.</p>
        </Modal>
      )}

      {aiModal?.type === 'consent' && (
        <Modal title="Antes de usar IA en este diagnóstico" onClose={() => setAiModal(null)}
          footer={<><Button onClick={() => setAiModal(null)}>Cancelar</Button><Button variant="primary" disabled={!consentChecked} busy={consentBusy} onClick={acceptConsent} data-testid="ai-consent-continue">Continuar</Button></>}>
          <div className="col">
            <p style={{ margin: 0 }}>Al habilitar la IA en este diagnóstico, la app envía información a la API de Anthropic, usando tu clave, en dos momentos:</p>
            <ul style={{ margin: 0, paddingLeft: 18 }} data-testid="ai-consent-scope">
              <li><b>Al extraer procesos de una entrevista o documento:</b> {AI_CONSENT_EXTRACT}</li>
              <li><b>Al pedir recomendaciones:</b> {AI_CONSENT_PROPOSE}</li>
            </ul>
            <p className="small" style={{ margin: 0 }}>
              {aiModal.kind === 'extract' ? 'Ahora se va a enviar el texto de la fuente que elegiste.' : 'Ahora se van a enviar las fichas de los procesos para pedir recomendaciones.'}
              {' '}El permiso vale para los dos usos en este diagnóstico.
            </p>
            <p className="muted small" style={{ margin: 0 }}>El texto de una entrevista puede nombrar personas o clientes: si hace falta, quitá esos datos antes de cargarla. Conviene avisarle al cliente que se usa IA para analizar su información. Podés seguir sin IA en cualquier momento.</p>
            <label className="check">
              <input type="checkbox" checked={consentChecked} onChange={(e) => setConsentChecked(e.target.checked)} data-testid="ai-consent-check" />
              <span>Habilitar el uso de IA en este diagnóstico ({project.name})</span>
            </label>
          </div>
        </Modal>
      )}

      {reviewJob?.proposal && (
        <ExtractionReview
          key={reviewJob.sourceId}
          sourceName={reviewJob.sourceName}
          proposal={reviewJob.proposal}
          initialDraft={reviewJob.draft}
          onClose={(draft) => {
            const id = reviewJob.sourceId
            // El borrador queda en el trabajo: "Revisar después", Escape o un clic afuera no pierden lo corregido.
            setExtractions((x) => (x[id] ? { ...x, [id]: { ...x[id], draft } } : x))
            setReviewing(null)
          }}
          onDiscard={() => { setExtractions((x) => { const n = { ...x }; delete n[reviewJob.sourceId]; return n }); setReviewing(null) }}
          onSaved={() => { setExtractions((x) => { const n = { ...x }; delete n[reviewJob.sourceId]; return n }); setReviewing(null); refresh() }}
        />
      )}
    </ProjectCtx.Provider>
  )
}
