// Textos Markdown compactos para darle contexto a un LLM. Nunca vuelcan eventos crudos.
import type { Evidence, ProcessDetail, ProjectMeta, Source } from '@shared/types'
import { TREATMENT_LABELS } from '@shared/types'
import { processDetail, overview } from './analysis'
import type { Db } from './db'
import { isUnverifiedEvidence, listProcesses } from './processes'
import { all, mapSource } from './store'
import { fmt, pct } from './util'

export const BRIEF_MAX_CHARS = 6000

const REC_LABEL: Record<string, string> = {
  priorizar: 'Priorizar',
  revisar: 'Revisar',
  diferir: 'Diferir',
  en_espera: 'En espera (cambio previsto)',
  sin_datos: 'Sin datos suficientes'
}

const oneLine = (s: string, max = 160): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

function truncate(md: string, max: number): string {
  if (md.length <= max) return md
  const cut = md.slice(0, max - 40)
  return cut.slice(0, cut.lastIndexOf('\n')) + '\n\n_(resumen recortado por tamaño)_\n'
}

// ---- Privacidad: estas fichas pueden salir de la computadora (IA). No llevan alias de personas ni notas libres
// de colaboradores; sí cantidades. Se filtra acá, y no solo al importar, porque los proyectos ya guardados tienen
// citas del tipo "<alias> grabó «…». Notas: …" y descripciones "Creado al importar grabaciones de <alias>".

const AUTO_CAPTURE_DESCRIPTION = /^Creado al importar grabaciones de .*$/

function safeDescription(description: string): string {
  return AUTO_CAPTURE_DESCRIPTION.test(description.trim()) ? 'Creado al importar grabaciones de pantalla' : description
}

/** Texto de una evidencia para la ficha. La de pantalla nunca se cita: solo su tipo y sus cantidades. */
function evidenceLine(e: Evidence): string {
  if (e.sourceType !== 'screen') return oneLine(e.quote || e.ref, 200)
  const q = e.quote ?? ''
  const steps = q.match(/(\d+) pasos/)
  const mins = q.match(/([\d.,]+) min activos/)
  const bits = [steps && `${steps[1]} pasos marcados`, mins && `${mins[1]} min activos`].filter(Boolean)
  const what = /^bucket |^ActivityWatch$/.test(e.ref) ? 'registro de uso de aplicaciones (ActivityWatch)' : 'grabación de pantalla de un colaborador'
  return `${what}${bits.length ? ': ' + bits.join(', ') : ''}`
}

/** Fuente para la ficha del proyecto. Las capturas no llevan nombre de archivo ni alias (suelen ser el nombre de la persona). */
function sourceLine(s: Source): string {
  if (s.kind !== 'screen_capture' && s.kind !== 'activitywatch') return `- [${s.id}] ${s.kind}: ${s.name}${s.summary ? ` — ${oneLine(s.summary, 140)}` : ''}`
  // resumen de una captura: "<alias> · N grabación(es), M eventos"
  // En las capturas el summary empieza con el archivo y el alias: solo se usa lo que sigue al último separador, y nada si no hay.
  const summary = s.kind === 'screen_capture' ? (s.summary.includes(' · ') ? s.summary.slice(s.summary.lastIndexOf(' · ') + 3) : '') : s.summary
  return `- [${s.id}] ${s.kind}${summary.trim() ? `: ${oneLine(summary, 140)}` : ''}`
}

export function processBriefFromDetail(d: ProcessDetail): string {
  const { process: p, metrics: m, score: s, assessment: a, steps } = d
  const L: string[] = []
  L.push(`# Proceso: ${p.name} [${p.id}]`)
  if (p.description) L.push(oneLine(safeDescription(p.description), 400))
  if (p.owner) L.push(`Responsable/área: ${p.owner}`)
  const srcs = [m.sources.declared && 'declarado (entrevistas/documentos)', m.sources.log && `registro del sistema (${m.nCasesLog} casos)`, m.sources.screen && `pantalla (${m.nCasesScreen} casos grabados)`].filter(Boolean)
  L.push(`Fuentes con datos: ${srcs.length ? srcs.join('; ') : 'ninguna'}.`)

  L.push('', '## Pasos declarados')
  if (!steps.length) L.push('Sin pasos declarados.')
  // Una cita que no se encontró en el texto no es evidencia: no se muestra su id (la IA podría citarlo).
  const unverified = new Set(d.evidence.filter(isUnverifiedEvidence).map((e) => e.id))
  for (const st of steps) {
    const bits = [st.role && `rol: ${st.role}`, st.application && `app: ${st.application}`, st.declaredMinutes !== null && `${fmt(st.declaredMinutes)} min`, st.rule && `regla: ${oneLine(st.rule, 120)}`].filter(Boolean)
    L.push(`${st.order}. ${st.activity}${bits.length ? ' — ' + bits.join('; ') : ''}${st.evidenceId ? (unverified.has(st.evidenceId) ? ' (cita sin verificar)' : ` [${st.evidenceId}]`) : ''}`)
  }

  L.push('', '## Evaluación declarada')
  L.push(
    `Reglas ${a.ruleBased}/5 · estabilidad ${a.stability}/5 · documentación ${a.documentation}/5 · criterio humano ${a.judgmentRequired}/5 · entrada estructurada ${pct(a.structuredInputShare)} · entrada digital ${pct(a.digitalInputShare)} · API ${a.apiAccess ? 'sí' : 'no'} · cambio grande previsto ${a.majorChangePlanned ? 'sí' : 'no'}`
  )
  L.push(
    `Retrabajo ${pct(a.reworkRate)} · revisión ${fmt(a.reviewMinutesPerCase)} min/caso · casos/mes declarados ${fmt(a.declaredCasesPerMonth)} · min/caso declarados ${fmt(a.declaredMinutesPerCase)} · personas ${fmt(a.peopleCount, 0)}`
  )
  if (a.notes) L.push(`Notas: ${oneLine(a.notes, 400)}`)

  L.push('', '## Métricas observadas')
  L.push(`Registro: ${m.nCasesLog} casos en ${fmt(m.spanDaysLog)} días → ${fmt(m.casesPerMonthLog)} casos/mes; ${fmt(m.minutesPerCaseLog)} min/caso según el registro.`)
  L.push(`Pantalla: ${m.nCasesScreen} casos, ${fmt(m.minutesPerCaseScreen)} min activos/caso, ${fmt(m.clipboardPerCase)} copiados/caso, ${fmt(m.appSwitchesPerCase)} cambios de aplicación/caso.`)
  L.push(`Declarado: ${fmt(m.minutesPerCaseDeclared)} min/caso. Personas: ${m.nPerformers}. Aplicaciones: ${m.applications.join(', ') || 'ninguna'}.`)

  if (m.variants.length) {
    L.push(
      '',
      m.topVariantShare !== null
        ? `## Variantes principales (${m.nVariants} distintas; la más común cubre ${pct(m.topVariantShare)})`
        : '## Variantes observadas (menos de 3 casos: no alcanza para medir el camino más común)'
    )
    for (const v of m.variants.slice(0, 6)) L.push(`- ${v.count} casos (${v.origin === 'system_log' ? 'registro' : 'pantalla'}): ${oneLine(v.variant, 220)}`)
  }

  const dvo = m.declaredVsObserved.filter((x) => x.observedCount > 0 || x.declaredMinutes !== null)
  if (dvo.length) {
    L.push('', '## Declarado vs. observado')
    for (const x of dvo) L.push(`- ${x.activity}: declarado ${fmt(x.declaredMinutes)} min, observado ${fmt(x.observedMinutes)} min activos (${x.observedCount} veces)`)
  }
  if (m.undeclared.length) {
    L.push('', '## Trabajo observado que nadie declaró')
    for (const u of m.undeclared.slice(0, 8)) L.push(`- ${u.activity} (${u.nCases} casos)`)
  }

  L.push('', '## Puntaje')
  L.push(
    `${fmt(s.casesPerMonth)} casos/mes (${s.casesSource}) × ${fmt(s.minutesPerCase)} min/caso (${s.minutesSource}) = ${fmt(s.hoursYearAsIs, 0)} h/año. Potencial ${pct(s.potential)}, facilidad ${Math.round(s.ease)} (${s.easeBand}). Ahorro posible ${fmt(s.benefitHoursYear, 0)} h/año ≈ ${fmt(s.benefitMoneyYear, 0)} (${fmt(s.fteEquivalent, 2)} puestos). Recomendación: ${REC_LABEL[s.recommendation]}. Confianza ${s.confidence}.`
  )
  for (const l of [...s.potentialBreakdown, ...s.easeBreakdown]) if (l.delta !== 0) L.push(`- ${l.label} ${l.delta > 0 ? '+' : ''}${fmt(l.delta)}: ${l.detail}`)
  if (s.missing.length) L.push(`Falta: ${s.missing.join('; ')}.`)
  if (d.candidate) L.push(`Recomendación guardada: ${TREATMENT_LABELS[d.candidate.treatment]} (${d.candidate.reviewState}, origen ${d.candidate.origin}).`)

  // Las filas de registros no se citan: sus números ya están en las métricas y las citas viejas pueden traer
  // columnas con nombres de personas.
  // Sin filas de registro (llevan datos de personas) ni citas que no se encontraron en el texto de la fuente.
  const evidence = d.evidence.filter((e) => e.sourceType !== 'system_log' && !isUnverifiedEvidence(e))
  if (evidence.length) {
    L.push('', '## Evidencias')
    for (const e of evidence.slice(0, 20)) L.push(`- [${e.id}] ${e.sourceType} — ${evidenceLine(e)}`)
  }
  return truncate(L.join('\n'), BRIEF_MAX_CHARS)
}

export function processBrief(db: Db, project: ProjectMeta, processId: string): string {
  return processBriefFromDetail(processDetail(db, project, processId))
}

export function projectBrief(db: Db, project: ProjectMeta): string {
  const ov = overview(db, project)
  const sources: Source[] = all(db, "SELECT id, kind, name, added_at, summary, text IS NOT NULL AND text <> '' AS has_text FROM source ORDER BY added_at").map(mapSource)
  const L: string[] = []
  L.push(`# Proyecto: ${project.name}${project.client ? ` — ${project.client}` : ''}`)
  L.push(`Moneda ${project.currency}, costo por hora por defecto ${fmt(project.hourlyCostDefault, 0)}. ${ov.nProcesses} procesos.`)
  L.push('', '## Procesos')
  for (const s of ov.top) {
    L.push(
      `- ${s.process.name} [${s.process.id}]: ${fmt(s.score.hoursYearAsIs, 0)} h/año, ahorro ${fmt(s.score.benefitHoursYear, 0)} h/año, potencial ${pct(s.score.potential)}, facilidad ${Math.round(s.score.ease)}, ${REC_LABEL[s.score.recommendation]}; fuentes: ${[s.metrics.sources.declared && 'declarado', s.metrics.sources.log && 'registro', s.metrics.sources.screen && 'pantalla'].filter(Boolean).join('+') || 'ninguna'}`
    )
  }
  if (!listProcesses(db).length) L.push('Todavía no hay procesos.')
  L.push('', '## Fuentes')
  for (const s of sources.slice(0, 30)) L.push(sourceLine(s))
  if (ov.appUsage.length) {
    L.push('', '## Uso de aplicaciones (pantalla)')
    for (const a of ov.appUsage.slice(0, 12)) L.push(`- ${a.application}: ${fmt(a.activeHours)} h activas en ${a.segments} tramos`)
  }
  return truncate(L.join('\n'), BRIEF_MAX_CHARS)
}
