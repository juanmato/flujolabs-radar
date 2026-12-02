import { describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { renderReportHtml, renderRankingCsv, renderSpecMarkdown, specFileName } from '../../src/core/report'
import { countsTowardSavings } from '../../src/core/analysis'
import { NASTY, candidate, detail, makeDetails, makeOverview, metrics, project, score } from './fixtures'

const details = makeDetails()
const overview = makeOverview(details)
const html = renderReportHtml(overview, details, { generatedAt: new Date('2026-03-05T12:00:00Z'), agencyName: 'Agencia Norte' })

const stripTags = (s: string) => s.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')
const BAD = /\bNaN\b|undefined|\bnull\b|Infinity/

describe('informe HTML', () => {
  it('no contiene NaN/undefined/null como texto', () => {
    expect(stripTags(html)).not.toMatch(BAD)
  })
  it('es autocontenido y sin scripts', () => {
    expect(html).not.toMatch(/<script/i)
    expect(html.replace(/xmlns="[^"]*"/g, '')).not.toMatch(/https?:\/\//)
    expect(html).toContain('@page')
  })
  it('escapa el HTML de los datos', () => {
    expect(html).not.toContain(NASTY)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<b>hola</b>')
    expect(html).not.toContain('<script')
  })
  it('incluye portada, agencia y secciones', () => {
    for (const t of ['Diagnóstico de automatización', 'Ferretería Los Andes', 'Agencia Norte', 'Cómo leer este informe', 'Mapa de prioridades', 'Hoja de ruta', 'Hallazgos', 'Método y supuestos', 'Privacidad', 'Qué falta para afinar este número']) {
      expect(html).toContain(t)
    }
  })
  it('el SVG tiene un círculo por proceso con datos (sin_datos va aparte)', () => {
    const dots = html.match(/<circle class="dot"/g) ?? []
    expect(dots.length).toBe(4)
    expect(html).toContain('Facturación')
    expect(html).toContain('no aparecen en el mapa')
  })
  it('una ficha por proceso con detalle, cada una en página nueva', () => {
    expect((html.match(/<section class="ficha">/g) ?? []).length).toBe(5)
    expect(html).toContain('page-break-before:always')
  })
  it('aclara sugerencia automática pendiente', () => {
    expect(html).toContain('Sugerencia automática pendiente de revisión')
  })
  it('hallazgos: contado vs medido, no mencionado, variantes, copiar y pegar', () => {
    expect(html).toContain('lo medimos en 11 min')
    expect(html).toContain('Verificar CUIT')
    expect(html).toContain('formas distintas')
    expect(html).toContain('copiar y pegar')
  })
  it('hoja de ruta ubica los procesos', () => {
    expect(html).toContain('Fase 1')
    expect(html).toContain('En espera')
    expect(html).toContain('No automatizar por ahora')
    expect(html).toContain('Falta información')
  })
  it('formato es-AR con miles con punto', () => {
    expect(html).toMatch(/1\.497\.600|1\.497\.600/)
  })
  it('proyecto vacío no rompe', () => {
    const o = makeOverview([])
    const out = renderReportHtml(o, [])
    expect(out).toContain('Todavía no hay procesos')
    expect(stripTags(out)).not.toMatch(BAD)
    expect((out.match(/<circle class="dot"/g) ?? []).length).toBe(0)
    expect(renderRankingCsv(o, [])).toMatch(/^﻿/)
  })
  it('moneda inválida usa fallback', () => {
    const o = makeOverview(details)
    o.project = { ...project, currency: 'XX' }
    const out = renderReportHtml(o, details)
    expect(stripTags(out)).not.toMatch(BAD)
    expect(out).toContain('XX')
  })
  it('todos los nulos/NaN posibles', () => {
    const weird = detail('z', 'Raro', {
      score: score('z', 'revisar', {
        casesPerMonth: NaN, minutesPerCase: null, hoursYearAsIs: Infinity, potential: NaN, ease: NaN,
        benefitHoursYear: NaN, benefitMoneyYear: null, fteEquivalent: NaN, hourlyCost: NaN
      }),
      metrics: metrics('z', { topVariantShare: NaN, clipboardPerCase: NaN, declaredVsObserved: [{ activity: 'x', declaredMinutes: null, observedMinutes: 3, observedCount: NaN }] }),
      candidate: candidate('z', { automatableShare: null })
    })
    const o = makeOverview([weird])
    o.totalHoursYearAsIs = NaN
    const out = renderReportHtml(o, [weird])
    expect(stripTags(out)).not.toMatch(BAD)
    expect(stripTags(renderSpecMarkdown(project, weird))).not.toMatch(BAD)
    expect(renderRankingCsv(o, [weird])).not.toMatch(BAD)
  })
  it('usa top cuando no hay detalles', () => {
    const out = renderReportHtml(overview, [])
    expect((out.match(/<circle class="dot"/g) ?? []).length).toBe(4)
    expect((out.match(/<section class="ficha">/g) ?? []).length).toBe(0)
  })
})

const fichaOf = (out: string, name: string) => {
  const all = out.split('<section class="ficha">').slice(1)
  const f = all.find((x) => x.includes(name))
  if (!f) throw new Error('no hay ficha de ' + name)
  return f.split('</section>')[0]
}
const slice = (f: string, from: string, to: string) => {
  const i = f.indexOf(from)
  if (i < 0) return ''
  const j = f.indexOf(to, i)
  return f.slice(i, j < 0 ? undefined : j)
}
const variantsOf = (f: string) => slice(f, 'Formas distintas de hacerlo', '<h3>Recomendación</h3>')
const recOf = (f: string) => slice(f, '<h3>Recomendación</h3>', '<h3>Qué falta')

describe('ficha: formas distintas de hacerlo', () => {
  it('el porcentaje sale del total del origen usado, no de la mezcla con pantalla', () => {
    const d = detail('v1', 'Con registro y pantalla', {
      metrics: metrics('v1', {
        sources: { declared: true, log: true, screen: true },
        nCasesLog: 100,
        nCasesScreen: 10,
        nVariants: 2,
        topVariantShare: 0.6,
        variants: [
          { variant: 'A → B', count: 60, origin: 'system_log' },
          { variant: 'A → C → B', count: 40, origin: 'system_log' },
          { variant: 'Solo pantalla', count: 10, origin: 'screen' }
        ]
      })
    })
    const sec = variantsOf(fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Con registro y pantalla'))
    expect(sec).toContain('>60%<')
    expect(sec).toContain('>40%<')
    expect(sec).not.toContain('55%')
    expect(sec).not.toContain('Solo pantalla')
    expect(sec).not.toContain('>pantalla<')
    expect(sec).toContain('Se encontraron 2 formas distintas')
    const md = renderSpecMarkdown(project, d)
    expect(md).toContain('A → B — 60 casos, 60%')
    expect(md).not.toContain('Solo pantalla')
  })
  it('con la lista recortada coincide con Hallazgos (20%, no 33%)', () => {
    const counts = [40, 20, 15, 12, 10, 9, 8, 6] // suman 120 de 200 casos
    const d = detail('v2', 'Muchas variantes', {
      metrics: metrics('v2', {
        sources: { declared: true, log: true, screen: false },
        nCasesLog: 200,
        nVariants: 20,
        topVariantShare: 0.2,
        variants: counts.map((c, i) => ({ variant: `Recorrido ${i + 1}`, count: c, origin: 'system_log' as const }))
      })
    })
    const out = renderReportHtml(makeOverview([d]), [d])
    const sec = variantsOf(fichaOf(out, 'Muchas variantes'))
    expect(sec).toContain('>20%<')
    expect(sec).toContain('>10%<')
    expect(sec).not.toContain('33%')
    expect(out).toContain('la más común cubre solo el 20% de los casos')
  })
  it('con menos de 3 casos de registro usa las variantes de pantalla', () => {
    const d = detail('v3', 'Solo grabado', {
      metrics: metrics('v3', {
        sources: { declared: true, log: true, screen: true },
        nCasesLog: 2,
        nCasesScreen: 4,
        nVariants: 2,
        topVariantShare: 0.75,
        variants: [
          { variant: 'Del registro', count: 2, origin: 'system_log' },
          { variant: 'P1', count: 3, origin: 'screen' },
          { variant: 'P2', count: 1, origin: 'screen' }
        ]
      })
    })
    const sec = variantsOf(fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Solo grabado'))
    expect(sec).toContain('>75%<')
    expect(sec).toContain('>25%<')
    expect(sec).not.toContain('Del registro')
  })
  it('sin variantes del origen usado no muestra la tabla; sin porcentaje principal muestra raya', () => {
    const d = detail('v4', 'Pocos casos', {
      metrics: metrics('v4', { nCasesLog: 2, nVariants: 0, topVariantShare: null, variants: [{ variant: 'X', count: 2, origin: 'system_log' }] })
    })
    expect(variantsOf(fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Pocos casos'))).toBe('')
    const d2 = detail('v5', 'Sin share', {
      metrics: metrics('v5', { nCasesLog: 5, nVariants: 1, topVariantShare: NaN, variants: [{ variant: 'X', count: 5, origin: 'system_log' }] })
    })
    const sec = variantsOf(fichaOf(renderReportHtml(makeOverview([d2]), [d2]), 'Sin share'))
    expect(sec).toContain('>—<')
    expect(stripTags(sec)).not.toMatch(BAD)
  })
  it('con pocos casos grabados (sin medir) no dice «0 formas distintas»', () => {
    const d = detail('v6', 'Dos grabaciones', {
      metrics: metrics('v6', {
        nCasesLog: 0,
        nCasesScreen: 2,
        nVariants: 0,
        topVariantShare: null,
        variants: [
          { variant: 'P1', count: 1, origin: 'screen' },
          { variant: 'P2', count: 1, origin: 'screen' }
        ]
      })
    })
    expect(variantsOf(fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Dos grabaciones'))).toBe('')
    const md = renderSpecMarkdown(project, d)
    expect(md).not.toContain('Formas distintas de ejecutarlo: 0')
    expect(md).toContain('Sin variantes observadas')
  })
})

describe('resumen: totales', () => {
  it('salen de overview y no de sumar las filas', () => {
    const o = makeOverview(details)
    o.totalHoursYearAsIs = 4321
    o.totalBenefitHoursYear = 1234
    o.totalBenefitMoneyYear = 7654321
    const out = renderReportHtml(o, details)
    const resumen = slice(out, '<h2>Resumen</h2>', 'Cómo leer este informe')
    expect(resumen).toContain('<div class="v">4.321</div>')
    expect(resumen).toContain('<div class="v">1.234</div>')
    expect(resumen).toContain('7.654.321')
    expect(resumen).toContain('1.234 horas por año')
    // la suma de filas (410,4 h y $ 2.667.600) no aparece
    expect(resumen).not.toContain('410')
    expect(resumen).not.toContain('2.667.600')
    expect(resumen).toContain('suman solo los procesos de las fases 1 a 3')
    expect(resumen).toContain('las propuestas rechazadas')
  })
})

describe('ficha: recomendación', () => {
  const render = (d: ReturnType<typeof detail>) => recOf(fichaOf(renderReportHtml(makeOverview([d]), [d]), d.process.name))
  it('muestra los casos alcanzados solo en los tratamientos con porcentaje (mismo criterio que la especificación)', () => {
    const ROW = 'Casos alcanzados por la propuesta'
    for (const t of ['keep_human', 'need_more_info', 'eliminate_simplify', 'standardize'] as const) {
      expect(render(detail('r1', 'Sin porcentaje', { candidate: candidate('r1', { treatment: t, automatableShare: 0.85 }) })), t).not.toContain(ROW)
    }
    expect(render(detail('r3', 'Nulo', { candidate: candidate('r3', { automatableShare: null }) }))).not.toContain(ROW)
    for (const t of ['rule_workflow', 'agent_full', 'agent_with_human', 'assist_human'] as const) {
      const ok = render(detail('r4', 'Normal', { candidate: candidate('r4', { treatment: t }) }))
      expect(ok, t).toContain(ROW)
      expect(ok, t).toContain('85%')
      expect(ok, t).not.toContain('automatizables')
    }
  })
  it('explica el choque Priorizar + Mantener manual con la justificación', () => {
    const sec = render(
      detail('r5', 'Choque', {
        score: score('r5', 'priorizar'),
        candidate: candidate('r5', { treatment: 'keep_human', rationale: 'Cada caso lo firma <b>el contador</b>.' })
      })
    )
    expect(sec).toContain('Por qué no coinciden la recomendación y el tratamiento')
    expect(sec).toContain('«Priorizar»')
    expect(sec).toContain('«Mantener manual»')
    expect(sec).toContain('El motivo: Cada caso lo firma &lt;b&gt;el contador&lt;/b&gt;.')
    expect(sec).not.toContain('<b>el contador</b>')
  })
  it('también al revés (Diferir + automatizar) y sin justificación', () => {
    const sec = render(
      detail('r6', 'Al revés', { score: score('r6', 'diferir'), candidate: candidate('r6', { treatment: 'agent_full', rationale: '  ' }) })
    )
    expect(sec).toContain('«Diferir»')
    expect(sec).toContain('«Agente de IA autónomo»')
    expect(sec).toContain('No hay una justificación cargada')
  })
  it('no agrega la explicación cuando coinciden o el proceso está en espera', () => {
    const clash = 'Por qué no coinciden'
    expect(render(detail('r7', 'Coincide'))).not.toContain(clash)
    expect(render(detail('r8', 'Manual y diferir', { score: score('r8', 'diferir'), candidate: candidate('r8', { treatment: 'keep_human' }) }))).not.toContain(clash)
    expect(render(detail('r9', 'Espera', { score: score('r9', 'en_espera'), candidate: candidate('r9', { treatment: 'keep_human' }) }))).not.toContain(clash)
    expect(render(detail('r10', 'Sin propuesta', { candidate: null }))).not.toContain(clash)
  })
  it('hoja de ruta: Priorizar + Falta información no va a la fase 1', () => {
    const d = detail('r11', 'Dudoso', { candidate: candidate('r11', { treatment: 'need_more_info' }) })
    const out = renderReportHtml(makeOverview([d]), [d])
    const ruta = slice(out, '<h2>Hoja de ruta</h2>', '<h2>Hallazgos</h2>')
    expect(ruta).not.toContain('Fase 1')
    expect(ruta).toContain('No hay datos suficientes para recomendar algo responsable')
  })
})

describe('CSV', () => {
  const csv = renderRankingCsv(overview, details)
  it('BOM, separador ; y N+1 líneas (los saltos dentro de comillas no cuentan)', () => {
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    // sin contar saltos entre comillas
    let inQ = false
    let lines = 1
    for (const ch of csv) {
      if (ch === '"') inQ = !inQ
      else if (ch === '\n' && !inQ) lines++
    }
    expect(lines).toBe(details.length + 1)
    expect(csv.split('\r\n')[0]).toContain(';')
  })
  it('decimales con coma y escape de comillas/saltos', () => {
    expect(csv).toContain('230,4')
    expect(csv).toContain('"Pedidos a proveedores; ""urgentes""\ny otros"')
  })
  it('fila sin datos tiene celdas vacías', () => {
    const row = csv.split('\r\n').find((l) => l.includes('Facturación'))!
    expect(row).toContain(';;')
  })
  it('evita inyección de fórmulas', () => {
    const d = detail('f', '=HYPERLINK("x")')
    const out = renderRankingCsv(makeOverview([d]), [d])
    expect(out).toContain(`'=HYPERLINK`)
  })
})

describe('Markdown', () => {
  const md = renderSpecMarkdown(project, details[0])
  it('incluye pasos numerados con reglas', () => {
    expect(md).toContain('1. **Recibir el pedido**')
    expect(md).toContain('2. **Cargar en el ERP**')
    expect(md).toContain('Si falta el CUIT')
  })
  it('incluye secciones clave y evidencia con id', () => {
    for (const t of ['## Objetivo y alcance', '## Sistemas involucrados', '## Métricas de base', '## Criterios de aceptación', '## Supuestos y preguntas abiertas', '`e1`']) {
      expect(md).toContain(t)
    }
    expect(md).toContain('Acceso por API: sí')
  })
  it('sin HTML y sin valores feos, también con proceso vacío', () => {
    expect(md).not.toMatch(/<[a-z/][^>]*>/i)
    const empty = renderSpecMarkdown(project, details[3])
    expect(empty).not.toMatch(BAD)
    expect(empty).toContain('Sin tratamiento propuesto')
  })
})

const rutaOf = (out: string) => slice(out, '<h2>Hoja de ruta</h2>', '<h2>Hallazgos</h2>')
const phaseBlocks = (out: string) =>
  rutaOf(out)
    .split('<div class="phase card">')
    .slice(1)
    .map((b) => ({ title: (b.match(/<h3>([^<]*)<\/h3>/) ?? [])[1] ?? '', body: b }))
const phaseOfName = (out: string, name: string) => phaseBlocks(out).find((b) => b.body.includes(name))?.title ?? ''
const ACTIVE = /^Fase [123]/

describe('C1: privacidad de las fuentes de pantalla', () => {
  const ev = [
    { id: 'e1', sourceId: 's1', sourceName: 'captura-juanp-2026-03-01.radarcap', sourceType: 'screen' as const, ref: '', quote: 'Excel 4 min', confidence: 1 },
    { id: 'e2', sourceId: 's2', sourceName: 'Entrevista con Marta', sourceType: 'interview' as const, ref: 'min 3', quote: 'lo hago a mano', confidence: 0.8 }
  ]
  const d = detail('pv', 'Privado', { evidence: ev, candidate: candidate('pv', { evidenceIds: ['e1', 'e2'] }) })
  it('la ficha muestra «Medición en pantalla» y no el nombre del archivo', () => {
    const f = fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Privado')
    expect(f).toContain('Medición en pantalla')
    expect(f).not.toContain('juanp')
    expect(f).not.toContain('.radarcap')
    expect(f).toContain('Entrevista con Marta')
  })
  it('la especificación tampoco muestra el archivo', () => {
    const md = renderSpecMarkdown(project, d)
    expect(md).toContain('`e1` · Medición en pantalla')
    expect(md).not.toContain('juanp')
    expect(md).toContain('`e2` · Entrevista con Marta')
  })
})

describe('C7: procesos sin evaluar', () => {
  const sinEval = detail('se', 'Sin evaluación', {
    score: score('se', 'revisar', {
      assessed: false,
      missing: ['Falta la evaluación del proceso: los factores de potencial y facilidad son supuestos'],
      potentialBreakdown: [{ label: 'Necesita criterio', delta: -15, detail: 'nivel 3 de 5 (supuesto, sin evaluar)' }]
    })
  })
  const evaluado = detail('ev', 'Evaluado')
  const ds = [sinEval, evaluado]
  const out = renderReportHtml(makeOverview(ds), ds)
  it('la ficha lo marca en el título, en el aviso y en los encabezados del puntaje', () => {
    const f = fichaOf(out, 'Sin evaluación')
    expect(f.split('</h2>')[0]).toContain('Sin evaluar')
    expect(f).toContain('todavía no se cargó la evaluación')
    expect(f).toMatch(/Potencial: [^<]*<span[^>]*>\(sin evaluar, supuesto\)/)
    expect(f).toMatch(/Facilidad: [^<]*<span[^>]*>\(sin evaluar, supuesto\)/)
    expect(f).toContain('(supuesto, sin evaluar)')
    expect(f).toContain('Falta la evaluación del proceso')
    expect(fichaOf(out, 'Evaluado')).not.toContain('Sin evaluar')
    expect(fichaOf(out, 'Evaluado')).not.toContain('sin evaluar')
  })
  it('el ranking, el mapa y la hoja de ruta lo marcan', () => {
    const rank = slice(out, '<h2>Ranking</h2>', '<h2>Hoja de ruta</h2>')
    const fila = rank.split('<tr>').find((r) => r.includes('Sin evaluación'))!
    expect(fila).toContain('Sin evaluar')
    expect(rank.split('<tr>').find((r) => r.includes('>Evaluado<'))!).not.toMatch(/sin evaluar/i)
    const legend = slice(out, '<ol class="legend"', '</ol>')
    expect(legend).toMatch(/Sin evaluación <span[^>]*>[^<]*· sin evaluar/)
    expect(rutaOf(out)).toMatch(/Sin evaluación<\/strong> <span[^>]*>\(sin evaluar\)/)
  })
  it('Método explica que no se priorizan', () => {
    const metodo = slice(out, '<h2>Método y supuestos</h2>', '<h2>Privacidad</h2>')
    expect(metodo).toContain('no se recomiendan para priorizar')
  })
  it('el CSV agrega la columna de evaluación al final', () => {
    const lines = renderRankingCsv(makeOverview(ds), ds).replace(/^\uFEFF/, '').split('\r\n')
    expect(lines[0].endsWith(';Evaluación del proceso')).toBe(true)
    expect(lines.find((l) => l.includes('Sin evaluación'))!.endsWith(';sin evaluar')).toBe(true)
    expect(lines.find((l) => l.includes(';Evaluado;') || l.startsWith('1;Evaluado') || l.includes('Evaluado;Marta'))!.endsWith(';cargada')).toBe(true)
  })
  it('la especificación lo dice en el encabezado', () => {
    expect(renderSpecMarkdown(project, sinEval)).toContain('Revisar (sin evaluar: potencial y facilidad supuestos)')
    expect(renderSpecMarkdown(project, evaluado)).not.toContain('sin evaluar')
  })
  it('un score sin el campo (dato viejo) no se marca como sin evaluar', () => {
    const viejo = detail('vj', 'Viejo')
    delete (viejo.score as { assessed?: boolean }).assessed
    expect(fichaOf(renderReportHtml(makeOverview([viejo]), [viejo]), 'Viejo')).not.toContain('Sin evaluar')
  })
})

describe('C17: coherencia del informe', () => {
  it('(a) las fases 1 a 3 son exactamente los procesos que suman al total, y la suma coincide', () => {
    const ds = [
      detail('k1', 'Priorizar normal', { score: score('k1', 'priorizar', { benefitMoneyYear: 1000 }) }),
      detail('k2', 'Revisar normal', { score: score('k2', 'revisar', { easeBand: 'media', benefitMoneyYear: 2000 }) }),
      detail('k3', 'Priorizar rechazado', { score: score('k3', 'priorizar', { benefitMoneyYear: 4000 }), candidate: candidate('k3', { reviewState: 'rejected' }) }),
      detail('k4', 'Diferir automatizable', { score: score('k4', 'diferir', { benefitMoneyYear: 8000 }), candidate: candidate('k4', { treatment: 'agent_full' }) }),
      detail('k5', 'Revisar manual', { score: score('k5', 'revisar', { benefitMoneyYear: 16000 }), candidate: candidate('k5', { treatment: 'keep_human' }) }),
      detail('k6', 'Pausado', { score: score('k6', 'en_espera', { benefitMoneyYear: 32000 }) })
    ]
    const o = makeOverview(ds)
    const out = renderReportHtml(o, ds)
    let activeSum = 0
    for (const d of ds) {
      const ph = phaseOfName(out, d.process.name)
      expect(ph, d.process.name).not.toBe('')
      const active = ACTIVE.test(ph)
      expect(active, d.process.name).toBe(countsTowardSavings(d))
      if (active) activeSum += d.score.benefitMoneyYear ?? 0
      const linea = rutaOf(out).split('<li>').find((l) => l.includes(d.process.name))!
      expect(linea.includes('no se suma al total'), d.process.name).toBe(!countsTowardSavings(d))
    }
    expect(activeSum).toBe(o.totalBenefitMoneyYear)
    expect(rutaOf(out)).toContain('El ahorro anual de las fases 1 a 3 es el que se suma en el resumen')
    expect(rutaOf(out)).toMatch(/Revisar manual<\/strong>[^<]*<span[^>]*>\(no se suma al total: se propone mantenerlo manual\)/)
    expect(rutaOf(out)).toMatch(/Pausado<\/strong>[^<]*<span[^>]*>\(no se suma al total: está en espera\)/)
  })
  it('(b) los procesos para priorizar del resumen no incluyen los que terminan en «No automatizar»', () => {
    const ds = [
      detail('n1', 'Priorizar ok', { score: score('n1', 'priorizar') }),
      detail('n2', 'Priorizar pero manual', { score: score('n2', 'priorizar'), candidate: candidate('n2', { treatment: 'keep_human' }) }),
      detail('n3', 'Priorizar rechazado', { score: score('n3', 'priorizar'), candidate: candidate('n3', { reviewState: 'rejected' }) })
    ]
    const out = renderReportHtml(makeOverview(ds), ds)
    const expected = ds.filter((d) => phaseOfName(out, d.process.name) !== 'No automatizar por ahora').length
    expect(phaseOfName(out, 'Priorizar pero manual')).toBe('No automatizar por ahora')
    expect(out).toContain(`<div class="v">3 / ${expected}</div>`)
    expect(expected).toBeLessThanOrEqual(2)
  })
  it('(c) la especificación habla de porcentaje de casos solo en tratamientos que lo usan', () => {
    for (const t of ['rule_workflow', 'agent_with_human', 'agent_full', 'assist_human'] as const) {
      const md = renderSpecMarkdown(project, detail('t', 'T', { candidate: candidate('t', { treatment: t, automatableShare: 0.37 }) }))
      expect(md, t).toMatch(/aproximadamente el \*\*37%\*\* de los casos/)
      expect(md, t).toMatch(/al menos 37% de los casos/i)
      expect(md, t).toContain('Fuera del alcance: 63%')
    }
    for (const t of ['eliminate_simplify', 'standardize', 'keep_human', 'need_more_info'] as const) {
      const md = renderSpecMarkdown(project, detail('t', 'T', { candidate: candidate('t', { treatment: t, automatableShare: 0.37 }) }))
      expect(md, t).not.toContain('Automatizar aproximadamente')
      expect(md, t).not.toContain('37%')
      expect(md, t).not.toContain('63%')
      expect(md, t).toContain('Por ahora no se propone automatizar casos')
      expect(md, t).not.toContain('Definir y acordar el porcentaje')
    }
    const sinDato = renderSpecMarkdown(project, detail('t', 'T', { candidate: candidate('t', { automatableShare: null }) }))
    expect(sinDato).toContain('Porcentaje de casos que entran en la propuesta: sin definir')
    expect(sinDato).toContain('Definir y acordar el porcentaje')
  })
  it('(d) Método explica retrabajo con tiempos medidos, período cubierto del registro y procesos sin evaluar', () => {
    const out = renderReportHtml(overview, details)
    const metodo = slice(out, '<h2>Método y supuestos</h2>', '<h2>Privacidad</h2>')
    expect(metodo).toContain('no se suma el trabajo repetido, porque lo medido ya incluye')
    expect(metodo).toContain('como mínimo 30 días')
    expect(metodo).toContain('el hueco entre dos exportaciones separadas no se cuenta')
    expect(metodo).toContain('Sin evaluar')
  })
  it('(d) la ficha no suma retrabajo cuando los minutos son medidos', () => {
    const medido = detail('m1', 'Medido', { score: score('m1', 'priorizar', { minutesSource: 'screen' }), assessment: { reworkRate: 0.2 } })
    const declarado = detail('m2', 'Declarado', { score: score('m2', 'priorizar', { minutesSource: 'declared' }), assessment: { reworkRate: 0.2 } })
    const out = renderReportHtml(makeOverview([medido, declarado]), [medido, declarado])
    const fm = fichaOf(out, 'Medido')
    expect(fm).not.toContain('sumando 20% de repetición')
    expect(fm).toContain('sin sumar repetición de trabajo porque el tiempo medido ya la incluye')
    expect(fichaOf(out, 'Declarado')).toContain('sumando 20% de repetición de trabajo')
  })
})

describe('specFileName', () => {
  it('slug con posición', () => {
    expect(specFileName(details[0], 1)).toBe('01-alta-de-cliente.md')
    expect(specFileName(details[0])).toBe('alta-de-cliente.md')
  })
  it('seguro: acentos, barras, largo, reservados, vacío', () => {
    const n = (name: string, pos?: number) => specFileName(detail('q', name), pos)
    expect(n('Conciliación / Año: ¿Ñandú?')).toBe('conciliacion-ano-nandu.md')
    expect(n('../../etc/passwd')).toBe('etc-passwd.md')
    expect(n('a'.repeat(300)).length).toBeLessThanOrEqual(63)
    expect(n('CON')).toBe('con-proceso.md')
    expect(n('***')).toBe('proceso.md')
    expect(n(NASTY)).toMatch(/^[a-z0-9-]+\.md$/)
  })
})

describe('muestra', () => {
  it('vuelca archivos de muestra para inspección', () => {
    const dir = join(__dirname, '__sample__')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'informe.html'), html, 'utf8')
    writeFileSync(join(dir, 'ranking.csv'), renderRankingCsv(overview, details), 'utf8')
    writeFileSync(join(dir, specFileName(details[0], 1)), renderSpecMarkdown(project, details[0]), 'utf8')
    expect(html.length).toBeGreaterThan(1000)
  })
})

describe('criterios de aceptación por tratamiento', async () => {
  const { acceptanceCriterion } = await import('../../src/core/report')
  it('con revisión humana o asistencia nunca exige resolver sin intervención', () => {
    expect(acceptanceCriterion('agent_with_human', '80%')).not.toMatch(/sin intervención/)
    expect(acceptanceCriterion('agent_with_human', '80%')).toMatch(/aprueba/)
    expect(acceptanceCriterion('assist_human', '60%')).not.toMatch(/sin intervención/)
    expect(acceptanceCriterion('assist_human', '60%')).toMatch(/humanas/)
  })
  it('las reglas y el agente autónomo sí miden casos sin intervención caso por caso', () => {
    expect(acceptanceCriterion('rule_workflow', '90%')).toMatch(/sin intervención manual/)
    expect(acceptanceCriterion('agent_full', '70%')).toMatch(/sin aprobación caso por caso/)
  })
})

// ---------------------------------------------------------------------------
// Ronda 4
// ---------------------------------------------------------------------------

const FORBIDDEN = /sin intervención|se automatiza|automatizables/i
const allMdHtml = (d: ReturnType<typeof detail>) => {
  const md = renderSpecMarkdown(project, d)
  const out = renderReportHtml(makeOverview([d]), [d])
  return { md, out, csv: renderRankingCsv(makeOverview([d]), [d]) }
}

describe('A: cobertura no es autonomía', () => {
  for (const t of ['agent_with_human', 'assist_human'] as const) {
    it(`${t}: ninguna parte del Markdown ni del HTML promete resolver solo`, () => {
      for (const share of [0.37, null]) {
        const d = detail('a', 'Asistido', { candidate: candidate('a', { treatment: t, automatableShare: share }) })
        const { md, out, csv } = allMdHtml(d)
        expect(md, `${t} md ${share}`).not.toMatch(FORBIDDEN)
        expect(stripTags(out), `${t} html ${share}`).not.toMatch(FORBIDDEN)
        expect(csv, `${t} csv ${share}`).not.toMatch(FORBIDDEN)
        expect(md).not.toMatch(/se derivan a una persona/)
        expect(md).toContain('Toda acción con efecto la confirma una persona; queda registrado quién aprobó.')
      }
    })
  }
  it('el alcance se redacta según el tratamiento y coincide con el criterio de aceptación', () => {
    const md = (t: 'rule_workflow' | 'agent_full' | 'agent_with_human' | 'assist_human') =>
      renderSpecMarkdown(project, detail('a', 'A', { candidate: candidate('a', { treatment: t, automatableShare: 0.6 }) }))
    expect(md('rule_workflow')).toContain('Automatizar con reglas aproximadamente el **60%** de los casos')
    expect(md('agent_full')).toContain('Que el agente resuelva aproximadamente el **60%** de los casos sin aprobación caso por caso')
    expect(md('agent_with_human')).toContain('Que el agente prepare aproximadamente el **60%** de los casos para que una persona los apruebe')
    expect(md('assist_human')).toContain('Asistir con IA a la persona en aproximadamente el **60%** de los casos')
    for (const t of ['rule_workflow', 'agent_full'] as const) {
      expect(md(t), t).toContain('Los casos que no cumplen las reglas se derivan a una persona')
      expect(md(t), t).not.toContain('Toda acción con efecto la confirma una persona')
    }
    for (const t of ['rule_workflow', 'agent_full', 'agent_with_human', 'assist_human'] as const) {
      expect(md(t), t).toContain('Fuera del alcance: 40% (excepciones que siguen igual que hoy)')
      expect(md(t), t).not.toMatch(/no se automatizan|Queda afuera/)
    }
  })
  it('los tratamientos sin automatización no llevan criterios de automatización', () => {
    for (const t of ['eliminate_simplify', 'standardize', 'keep_human', 'need_more_info'] as const) {
      const md = renderSpecMarkdown(project, detail('n', 'N', { candidate: candidate('n', { treatment: t, automatableShare: 0.6 }) }))
      const crit = md.split('## Criterios de aceptación propuestos')[1].split('## ')[0]
      expect(crit, t).not.toMatch(/reglas|confirma una persona|Cada caso procesado|tiempo humano por caso/)
      expect(crit, t).toContain('La tasa de errores y retrabajo no supera la de base')
    }
  })
  it('el CSV no informa porcentaje en tratamientos sin porcentaje', () => {
    const d = detail('n', 'NoAuto', { candidate: candidate('n', { treatment: 'standardize', automatableShare: 0.6 }) })
    const lines = renderRankingCsv(makeOverview([d]), [d]).replace(/^﻿/, '').split('\r\n')
    const header = lines[0].split(';')
    const col = header.indexOf('Casos alcanzados por la propuesta (%)')
    expect(col).toBeGreaterThan(-1)
    expect(lines[1].split(';')[col]).toBe('')
  })
})

describe('B: evaluación sin confirmar que vino de una entrevista', () => {
  const extraida = detail('xe', 'Extraído', {
    score: score('xe', 'revisar', {
      assessed: false,
      assessmentState: 'extracted',
      missing: ['Falta confirmar la evaluación del proceso: los datos salen de una entrevista'],
      potentialBreakdown: [{ label: 'Necesita criterio', delta: -15, detail: 'nivel 3 de 5 (sin confirmar)' }]
    })
  })
  const supuesta = detail('su', 'Valor por defecto', {
    score: score('su', 'revisar', {
      assessed: false,
      assessmentState: 'none',
      missing: ['Falta la evaluación del proceso: los factores de potencial y facilidad son supuestos'],
      potentialBreakdown: [{ label: 'Necesita criterio', delta: -15, detail: 'nivel 3 de 5 (supuesto, sin evaluar)' }]
    })
  })
  const ds = [extraida, supuesta]
  const out = renderReportHtml(makeOverview(ds), ds)
  it('la ficha no dice «supuesto» ni «no se cargó» y dice que es un dato sin confirmar', () => {
    const f = fichaOf(out, 'Extraído')
    expect(f.split('</h2>')[0]).toContain('Sin confirmar')
    expect(f).not.toMatch(/valores supuestos|, supuesto\)|no se cargó|Sin evaluar/i)
    expect(f).toContain('dato de una entrevista, sin confirmar')
    expect(f).toContain('Falta confirmar la evaluación del proceso')
    const g = fichaOf(out, 'Valor por defecto')
    expect(g).toContain('todavía no se cargó la evaluación')
    expect(g).toContain('Sin evaluar')
  })
  it('ranking, CSV y especificación usan «sin confirmar»', () => {
    const rank = slice(out, '<h2>Ranking</h2>', '<h2>Hoja de ruta</h2>')
    const fila = rank.split('<tr>').find((r) => r.includes('Extraído'))!
    expect(fila).toMatch(/sin confirmar/i)
    expect(fila).not.toMatch(/sin evaluar/i)
    const lines = renderRankingCsv(makeOverview(ds), ds).replace(/^﻿/, '').split('\r\n')
    expect(lines.find((l) => l.includes('Extraído'))!.endsWith(';sin confirmar')).toBe(true)
    const md = renderSpecMarkdown(project, extraida)
    expect(md).toContain('(sin confirmar: potencial y facilidad salen de una entrevista)')
    expect(md).not.toContain('supuestos)')
  })
  it('sin el campo assessmentState y sin evaluar, se trata como valores supuestos', () => {
    const viejo = detail('vj', 'Viejo sin campo', {
      score: score('vj', 'revisar', { assessed: false, potentialBreakdown: [{ label: 'Necesita criterio', delta: -15, detail: 'nivel 3 de 5 (sin confirmar)' }] })
    })
    const f = fichaOf(renderReportHtml(makeOverview([viejo]), [viejo]), 'Viejo sin campo')
    expect(f.split('</h2>')[0]).toContain('Sin evaluar')
    expect(f).toContain('todavía no se cargó la evaluación')
  })
  it('confirmada no muestra ninguna marca', () => {
    const ok = detail('ok', 'Confirmado', { score: score('ok', 'priorizar', { assessed: true, assessmentState: 'confirmed' }) })
    const f = fichaOf(renderReportHtml(makeOverview([ok]), [ok]), 'Confirmado')
    expect(f).not.toMatch(/sin confirmar|sin evaluar/i)
  })
  it('Método explica los dos casos', () => {
    const metodo = slice(out, '<h2>Método y supuestos</h2>', '<h2>Privacidad</h2>')
    expect(metodo).toContain('Sin confirmar')
    expect(metodo).toContain('Sin evaluar')
  })
})

describe('C: citas no verificadas', () => {
  const UNV = 'Lo mando todo por mail siempre.'
  const ev = [
    { id: 'e1', sourceId: 's1', sourceName: 'Entrevista con Marta', sourceType: 'interview' as const, ref: 'process:c1#paso 1 · cita no verificada', quote: UNV, confidence: 0.2 },
    { id: 'e2', sourceId: 's1', sourceName: 'Entrevista con Marta', sourceType: 'interview' as const, ref: 'process:c1#cita no verificada', quote: 'Otra cita inventada', confidence: 0.2 },
    { id: 'e3', sourceId: 's1', sourceName: 'Entrevista con Marta', sourceType: 'interview' as const, ref: 'min 3', quote: 'Cada pedido lo cargo a mano', confidence: 0.8 }
  ]
  it('la especificación no nombra como evidencia de un paso una cita no verificada', () => {
    const d = detail('c1', 'Citas', { evidence: ev, candidate: candidate('c1', { evidenceIds: ['e3'] }) })
    const md = renderSpecMarkdown(project, d)
    expect(md).toContain('(cita sin verificar)')
    expect(md).not.toContain('evidencia: e1')
    expect(md).not.toContain(UNV)
    expect(md).not.toContain('Otra cita inventada')
    expect(md).toContain('`e3`')
  })
  it('el informe HTML no muestra las citas no verificadas', () => {
    const d = detail('c1', 'Citas', { evidence: ev, candidate: candidate('c1', { evidenceIds: ['e3'] }) })
    const out = renderReportHtml(makeOverview([d]), [d])
    expect(out).not.toContain(UNV)
    expect(out).not.toContain('Otra cita inventada')
    expect(out).toContain('Cada pedido lo cargo a mano')
  })
  it('si la recomendación solo vincula citas no verificadas, no muestra otra evidencia en su lugar', () => {
    const d = detail('c1', 'Solo inventadas', { evidence: ev, candidate: candidate('c1', { evidenceIds: ['e1', 'e2'] }) })
    const f = fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Solo inventadas')
    expect(f).not.toContain('Cada pedido lo cargo a mano')
    expect(f).not.toContain(UNV)
    expect(f).toContain('no aparecen en el texto de la fuente')
  })
  it('sin evidencias vinculadas, muestra las verificadas', () => {
    const d = detail('c1', 'Sin vínculo', { evidence: ev, candidate: candidate('c1', { evidenceIds: [] }) })
    const f = fichaOf(renderReportHtml(makeOverview([d]), [d]), 'Sin vínculo')
    expect(f).toContain('Cada pedido lo cargo a mano')
    expect(f).not.toContain(UNV)
  })
})
