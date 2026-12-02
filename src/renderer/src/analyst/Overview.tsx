import type { Overview, ProcessSummary, Recommendation } from '@shared/types'
import { Button, Callout, Card, Spinner, Stat, fmt, useAsync } from '../ui'
import { MiniBar, REC_LABELS, ScoreRecBadge, type Nav, useProject } from './common'
import { isUnassessed, assessmentStatus } from './logic'

export function OverviewView() {
  const { project, version, go } = useProject()
  const data = useAsync(async () => {
    const [overview, processes] = await Promise.all([
      window.radar.analysis.overview(project.id),
      window.radar.processes.list(project.id)
    ])
    return { overview, processes }
  }, [project.id, version])

  if (!data.data) return <div className="page">{data.error ? <Callout tone="bad">{data.error}</Callout> : <Spinner />}</div>
  const { overview: o, processes } = data.data
  const cur = project.currency

  const recOrder: Recommendation[] = ['priorizar', 'revisar', 'diferir', 'en_espera', 'sin_datos']
  const recLine = recOrder.filter((r) => r !== 'priorizar' && (o.byRecommendation[r] ?? 0) > 0).map((r) => `${o.byRecommendation[r]} ${REC_LABELS[r].toLowerCase()}`).join(' · ')

  return (
    <div className="page">
      <div className="page-header">
        <div className="titles">
          <h1>Resumen</h1>
          <p className="muted">{project.client ? `${project.client} · ` : ''}{project.name}</p>
        </div>
      </div>

      <div className="a-stack">
        <NextStep overview={o} processes={processes} go={go} />

        <div className="a-stats">
          <Stat label="Horas por año que lleva hoy" value={fmt.hours(o.totalHoursYearAsIs)} hint={`${o.nProcesses} ${o.nProcesses === 1 ? 'proceso' : 'procesos'}`} />
          <Stat label="Horas por año recuperables" value={fmt.hours(o.totalBenefitHoursYear)} hint="Si se automatiza lo recomendado" />
          <Stat label="Ahorro anual estimado" value={fmt.money(o.totalBenefitMoneyYear, cur)} hint="Según el costo por hora de cada proceso" />
          <Stat label="Procesos por recomendación" value={o.byRecommendation.priorizar ?? 0} hint={o.nProcesses === 0 ? 'Todavía sin procesos' : recLine ? `para priorizar · ${recLine}` : 'para priorizar'} />
        </div>

        <Coverage overview={o} go={go} />

        <div className="a-auto">
          <Card title="Mejores oportunidades" actions={processes.length > 0 ? <Button size="sm" variant="ghost" onClick={() => go({ section: 'prioridades' })}>Ver prioridades</Button> : undefined}>
            {o.top.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>Cuando haya procesos con volumen y tiempos, acá vas a ver los cinco que más horas pueden liberar.</p>
            ) : (
              <div className="a-list">
                {o.top.slice(0, 5).map((s) => (
                  <button key={s.process.id} type="button" className="a-list-item" onClick={() => go({ section: 'procesos', processId: s.process.id })} data-testid="top-row">
                    <span className="grow">
                      <div style={{ fontWeight: 600 }}>{s.process.name}</div>
                      <div className="small muted">{fmt.hours(s.score.benefitHoursYear)} recuperables · {fmt.money(s.score.benefitMoneyYear, cur)} por año</div>
                    </span>
                    <ScoreRecBadge score={s.score} />
                  </button>
                ))}
              </div>
            )}
          </Card>

          {o.appUsage.length > 0 && (
            <Card title="Uso de aplicaciones" actions={<span className="small muted">tiempo activo en pantalla</span>}>
              <AppUsage usage={o.appUsage} />
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

function AppUsage({ usage }: { usage: Overview['appUsage'] }) {
  const sorted = [...usage].sort((a, b) => b.activeHours - a.activeHours).slice(0, 10)
  const max = Math.max(...sorted.map((u) => u.activeHours), 0.0001)
  return (
    <div className="a-hbars">
      {sorted.map((u) => (
        <div key={u.application} className="a-hbar">
          <span className="a-hbar-label" title={u.application}>{u.application}</span>
          <MiniBar value={u.activeHours / max} tone="ok" />
          <span className="num small">{fmt.dec(u.activeHours)} h</span>
        </div>
      ))}
    </div>
  )
}

function Coverage({ overview: o, go }: { overview: Overview; go: (n: Nav) => void }) {
  const told = (o.nSources.interview ?? 0) + (o.nSources.document ?? 0)
  const logs = o.nSources.system_log ?? 0
  const screen = (o.nSources.screen_capture ?? 0) + (o.nSources.activitywatch ?? 0)
  const items = [
    { n: told, title: 'Entrevistas y documentos', what: 'Cómo dicen que se hace: pasos, reglas y volumen estimado.' },
    { n: logs, title: 'Registros de sistemas', what: 'Cuántos casos hay de verdad y de cuántas formas se resuelven.' },
    { n: screen, title: 'Capturas de pantalla', what: 'Cuánto tiempo activo lleva cada caso y en qué aplicaciones.' }
  ]
  const missing = items.filter((i) => i.n === 0).map((i) => i.title.toLowerCase())
  return (
    <Card title="Cobertura de fuentes" actions={<Button size="sm" variant="ghost" onClick={() => go({ section: 'fuentes' })}>Ir a fuentes</Button>}>
      <div className="a-coverage">
        {items.map((i) => (
          <div key={i.title} className={`a-cov ${i.n === 0 ? 'missing' : ''}`}>
            <div className="a-cov-n">{i.n}</div>
            <div style={{ fontWeight: 600 }}>{i.title}</div>
            <div className="small muted">{i.what}</div>
          </div>
        ))}
      </div>
      <p className="small muted" style={{ margin: '10px 0 0' }}>
        {missing.length === 0
          ? 'Tenés las tres fuentes: los números se cruzan entre lo contado, el registro y lo medido en pantalla.'
          : missing.length === 3
            ? 'Todavía no cargaste ninguna fuente. Empezá por una entrevista: es lo más rápido.'
            : `Falta: ${missing.join(' y ')}. Con más fuentes, los números son más confiables.`}
      </p>
    </Card>
  )
}

function NextStep({ overview: o, processes, go }: { overview: Overview; processes: ProcessSummary[]; go: (n: Nav) => void }) {
  const nSources = Object.values(o.nSources).reduce((a, b) => a + b, 0)
  // Sin confirmar: nadie guardó su evaluación (valores de una entrevista o supuestos) o el puntaje dice que faltan datos.
  const unassessed = processes.filter((p) => isUnassessed(p.score))
  // Procesos ya evaluados a los que les falta volumen o tiempo (no es un problema de confirmación).
  const noData = processes.filter((p) => !isUnassessed(p.score) && p.score.recommendation === 'sin_datos')
  const noCandidate = processes.filter((p) => !p.candidate)
  const pending = processes.filter((p) => p.candidate?.reviewState === 'pending')

  let title: string; let text: string; let action: string; let target: Nav
  if (nSources === 0) {
    title = 'Cargá la primera entrevista'
    text = 'Pegá las notas de una entrevista con quien hace el trabajo, o importá un registro del sistema si ya lo tenés.'
    action = 'Ir a fuentes'; target = { section: 'fuentes' }
  } else if (processes.length === 0) {
    title = 'Armá la lista de procesos'
    text = 'Creá los procesos a mano o pedile a la IA que los extraiga de una entrevista cargada.'
    action = 'Ir a procesos'; target = { section: 'procesos' }
  } else if (unassessed.length > 0) {
    const n = unassessed.length === 1 ? 'un proceso' : `${unassessed.length} procesos`
    title = unassessed.every((p) => assessmentStatus(p.score) === 'unconfirmed') ? `Falta confirmar la evaluación de ${n}` : `Falta evaluar ${n}`
    const first = unassessed[0]
    const st = assessmentStatus(first.score)
    const others = unassessed.length > 1 ? ' Después seguí con los demás.' : ''
    text = st === 'unconfirmed'
      ? `Los datos de "${first.process.name}" salen de una entrevista y nadie los revisó. Revisalos en la pestaña Evaluación y guardá: si están bien, alcanza con guardar.${others}`
      : `"${first.process.name}" todavía no tiene evaluación: completá volumen, tiempos y cómo es el trabajo, y guardala.${others}`
    action = 'Evaluar'; target = { section: 'procesos', processId: unassessed[0].process.id }
  } else if (noData.length > 0) {
    const n = noData.length === 1 ? 'un proceso' : `${noData.length} procesos`
    title = `Faltan datos de volumen en ${n}`
    text = `"${noData[0].process.name}" no tiene casos por mes o minutos por caso. Cargá un registro del sistema, capturas de colaboradores o completalos en la pestaña Evaluación.`
    action = 'Completar'; target = { section: 'procesos', processId: noData[0].process.id }
  } else if (noCandidate.length > 0) {
    title = 'Sugerí recomendaciones'
    text = `${noCandidate.length === 1 ? 'Un proceso no tiene' : `${noCandidate.length} procesos no tienen`} recomendación. Generalas por reglas o con IA y después revisalas.`
    action = 'Ir a prioridades'; target = { section: 'prioridades' }
  } else if (pending.length > 0) {
    title = `Revisá ${pending.length === 1 ? 'la recomendación pendiente' : `${pending.length} recomendaciones pendientes`}`
    text = 'Validá cada recomendación antes de presentarla al cliente.'
    action = 'Revisar'; target = { section: 'procesos', processId: pending[0].process.id }
  } else {
    title = 'Todo listo para el informe'
    text = 'Todos los procesos tienen recomendación revisada. Generá el informe para el dueño.'
    action = 'Generar informe'; target = { section: 'informe' }
  }
  return (
    <div className="card a-next">
      <div className="grow">
        <h3 style={{ margin: 0 }}>Próximo paso</h3>
        <h2 style={{ margin: '2px 0 0' }}>{title}</h2>
        <p className="muted">{text}</p>
      </div>
      <Button variant="primary" onClick={() => go(target)} data-testid="next-step-action">{action}</Button>
    </div>
  )
}
