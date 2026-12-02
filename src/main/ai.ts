// Llamadas a la API de Anthropic. Todo lo que la IA devuelve se valida antes de usarse,
// y nada se guarda sin pasar por la revisión del analista (estado 'pending').
import Anthropic from '@anthropic-ai/sdk'
import type { Candidate, CandidateInput, ExtractedProcess, ExtractionProposal, Treatment } from '@shared/types'

export const DEFAULT_MODEL = 'claude-opus-5-5'
export const MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']
const FALLBACK_BETA = 'server-side-fallback-2026-07-01'

export interface AiConfig {
  apiKey: string
  model: string
}

function client(cfg: AiConfig): Anthropic {
  // RADAR_AI_BASE_URL solo se usa en pruebas automáticas contra un servidor local.
  // La dirección y la credencial se fijan acá: no se heredan variables de entorno de la máquina
  // (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN), que podrían desviar la clave del usuario a otro servidor.
  return new Anthropic({ apiKey: cfg.apiKey, authToken: null, baseURL: testBaseUrl() ?? 'https://api.anthropic.com', maxRetries: 2 })
}

/** RADAR_AI_BASE_URL existe solo para pruebas automáticas contra un servidor local: cualquier otra dirección se ignora. */
function testBaseUrl(): string | null {
  const raw = process.env.RADAR_AI_BASE_URL
  if (!raw) return null
  try {
    const u = new URL(raw)
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? raw : null
  } catch {
    return null
  }
}

/** Mensaje de la API sin el JSON envolvente (el SDK lo pone en error.error.message). */
function apiDetail(e: InstanceType<typeof Anthropic.APIError>): string {
  const body = e.error as { error?: { message?: string } } | undefined
  return (body?.error?.message ?? e.message ?? '').trim()
}

/** Traduce errores de la API a mensajes que un analista pueda entender. */
export function explainAiError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'La clave de API no es válida. Revisala en Ajustes.'
  if (e instanceof Anthropic.PermissionDeniedError) return 'La clave de API no tiene permiso para usar este modelo.'
  if (e instanceof Anthropic.NotFoundError) return 'El modelo elegido no está disponible para esta clave. Probá con otro en Ajustes.'
  if (e instanceof Anthropic.RateLimitError) return 'La API está limitando los pedidos de esta clave. Esperá un minuto y volvé a intentar.'
  if (e instanceof Anthropic.APIConnectionError) return 'No se pudo conectar con la API de Anthropic. Revisá la conexión a internet.'
  if (e instanceof Anthropic.APIError) {
    const detail = apiDetail(e)
    if (/credit balance|billing|saldo/i.test(detail)) return 'La cuenta de Anthropic no tiene saldo. Cargá crédito en console.anthropic.com (Billing) y volvé a intentar.'
    if (e.status === 529 || /overloaded/i.test(detail)) return 'Anthropic está saturado en este momento. Probá de nuevo en unos minutos.'
    if (e.status && e.status >= 500) return 'Anthropic tuvo un problema de su lado. Probá de nuevo en unos minutos.'
    if (/too long|too many tokens|prompt is too long/i.test(detail)) return 'El texto es demasiado largo para analizarlo de una vez. Dividilo en partes.'
    return `La API rechazó el pedido (código ${e.status ?? 'desconocido'}). Detalle técnico: ${detail.slice(0, 200)}`
  }
  return e instanceof Error ? e.message : String(e)
}

/** Devuelve '' si la clave, el modelo y el saldo funcionan; si no, el motivo. Hace un pedido mínimo (cuesta una fracción de centavo). */
export async function testConnection(cfg: AiConfig): Promise<string> {
  try {
    await client(cfg).messages.create({ model: cfg.model, max_tokens: 1, messages: [{ role: 'user', content: 'ok' }] })
    return ''
  } catch (e) {
    return explainAiError(e)
  }
}

async function askJson<T>(cfg: AiConfig, system: string, user: string, schema: Record<string, unknown>): Promise<T> {
  // El respaldo ante rechazos del servidor no existe en Haiku.
  const withFallback = cfg.model !== 'claude-haiku-5-5'
  const params = {
    model: cfg.model,
    max_tokens: 32000,
    system,
    messages: [{ role: 'user' as const, content: user }],
    output_config: { format: { type: 'json_schema' as const, schema } },
    ...(withFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' } : {})
  }
  let message
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    message = await client(cfg).beta.messages.stream(params as any).finalMessage()
  } catch (e) {
    throw new Error(explainAiError(e))
  }
  if (message.stop_reason === 'refusal') throw new Error('El modelo no quiso procesar este contenido. Probá con otro texto o cargá los datos a mano.')
  if (message.stop_reason === 'max_tokens') throw new Error('La respuesta quedó cortada porque el texto es muy largo. Dividí el documento en partes y probá de nuevo.')
  const text = message.content.filter((b) => b.type === 'text').map((b) => (b as { text: string }).text).join('')
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('La IA devolvió una respuesta que no se pudo leer. Volvé a intentar.')
  }
}

// ---------- Extracción de procesos desde una entrevista o documento ----------

const nullable = (type: string): Record<string, unknown> => ({ anyOf: [{ type }, { type: 'null' }] })

const EXTRACTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['processes'],
  properties: {
    processes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'description', 'owner', 'matchProcessId', 'steps', 'casesPerMonth', 'minutesPerCase', 'peopleCount', 'ruleBased', 'judgmentRequired', 'stability', 'painPoints', 'quotes'],
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          owner: { type: 'string' },
          matchProcessId: nullable('string'),
          steps: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['activity', 'role', 'application', 'declaredMinutes', 'rule', 'quote'],
              properties: {
                activity: { type: 'string' },
                role: { type: 'string' },
                application: { type: 'string' },
                declaredMinutes: nullable('number'),
                rule: { type: 'string' },
                quote: { type: 'string' }
              }
            }
          },
          casesPerMonth: nullable('number'),
          minutesPerCase: nullable('number'),
          peopleCount: nullable('integer'),
          ruleBased: nullable('integer'),
          judgmentRequired: nullable('integer'),
          stability: nullable('integer'),
          painPoints: { type: 'string' },
          quotes: { type: 'array', items: { type: 'string' } }
        }
      }
    }
  }
}

const EXTRACTION_SYSTEM = `Sos analista de procesos en una agencia de automatización. Leés la transcripción de una entrevista o un documento interno de una empresa y extraés los procesos de trabajo repetitivos que se describen, para evaluar después cuáles conviene automatizar.

Cómo trabajar:
- Un proceso es una tarea que se repite con un disparador y un resultado (por ejemplo "alta de cliente", "conciliación bancaria"). No inventes procesos que el texto no describe; si el texto no describe ninguno, devolvé la lista vacía.
- Para cada proceso, listá los pasos en el orden en que se hacen. En cada paso indicá quién lo hace (rol, no nombre propio), en qué sistema o aplicación, cuántos minutos lleva si el texto lo dice, y la regla de decisión si hay una ("si el CUIT no está activo, se rechaza").
- Cada paso lleva una cita: copiá textual, sin modificar, el fragmento del texto que lo respalda (una o dos oraciones). Si no hay un fragmento que lo respalde, no incluyas el paso. Lo mismo para "quotes": citas textuales que respaldan los datos de volumen o los problemas mencionados.
- Solo poné números que el texto dice o que se calculan directo de lo que dice (por ejemplo "unos 10 por semana" son 43 por mes). Si no lo dice, usá null. No estimes.
- ruleBased (1 a 5): 5 si siempre se hace igual siguiendo reglas claras, 1 si cada caso es distinto. judgmentRequired (1 a 5): 5 si requiere mucho criterio o negociación, 1 si es mecánico. stability (1 a 5): 5 si el proceso y sus sistemas no van a cambiar, 1 si están por cambiar. Usá null si el texto no da señales.
- painPoints: en una o dos oraciones, lo que la gente dice que le molesta o falla de ese proceso. Vacío si no se menciona.
- Si un proceso corresponde a uno de los "procesos ya cargados" que te paso, poné su id en matchProcessId; si es nuevo, null.
- Escribí todo en español, con las palabras que usa la gente de la empresa.`

export async function extractProcesses(
  cfg: AiConfig,
  input: { sourceId: string; sourceName: string; text: string; existing: { id: string; name: string }[] }
): Promise<ExtractionProposal> {
  if (!input.text.trim()) throw new Error('Esta fuente no tiene texto para analizar.')
  if (input.text.length > 400_000) throw new Error('El texto es demasiado largo para analizarlo de una vez (más de 400.000 caracteres). Dividilo en partes.')
  const existing = input.existing.length ? input.existing.map((p) => `- ${p.id}: ${p.name}`).join('\n') : '(ninguno)'
  const user = `Procesos ya cargados en este diagnóstico:\n${existing}\n\nFuente: ${input.sourceName}\n\n<texto>\n${input.text}\n</texto>`
  const out = await askJson<{ processes: ExtractedProcess[] }>(cfg, EXTRACTION_SYSTEM, user, EXTRACTION_SCHEMA)
  const ids = new Set(input.existing.map((p) => p.id))
  const scale = (n: number | null): number | null => (n == null || !Number.isFinite(n) ? null : Math.min(5, Math.max(1, Math.round(n))))
  const pos = (n: number | null): number | null => (n == null || !Number.isFinite(n) || n < 0 ? null : n)
  const processes = (out.processes ?? [])
    .filter((p) => p && typeof p.name === 'string' && p.name.trim())
    .map((p) => ({
      name: p.name.trim(),
      description: p.description ?? '',
      owner: p.owner ?? '',
      matchProcessId: p.matchProcessId && ids.has(p.matchProcessId) ? p.matchProcessId : null,
      steps: (p.steps ?? []).filter((s) => s && s.activity?.trim()).map((s) => ({
        activity: s.activity.trim(), role: s.role ?? '', application: s.application ?? '', declaredMinutes: pos(s.declaredMinutes), rule: s.rule ?? '', quote: s.quote ?? ''
      })),
      casesPerMonth: pos(p.casesPerMonth),
      minutesPerCase: pos(p.minutesPerCase),
      peopleCount: p.peopleCount == null ? null : Math.max(1, Math.round(p.peopleCount)),
      ruleBased: scale(p.ruleBased),
      judgmentRequired: scale(p.judgmentRequired),
      stability: scale(p.stability),
      painPoints: p.painPoints ?? '',
      quotes: (p.quotes ?? []).filter((q) => typeof q === 'string' && q.trim())
    }))
  return { sourceId: input.sourceId, processes }
}

// ---------- Recomendación por proceso ----------

const TREATMENTS: Treatment[] = ['eliminate_simplify', 'standardize', 'rule_workflow', 'agent_with_human', 'agent_full', 'assist_human', 'keep_human', 'need_more_info']

const CANDIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['treatment', 'automatableShare', 'rationale', 'assumptions', 'evidenceIds'],
  properties: {
    treatment: { type: 'string', enum: TREATMENTS },
    automatableShare: nullable('number'),
    rationale: { type: 'string' },
    assumptions: { type: 'string' },
    evidenceIds: { type: 'array', items: { type: 'string' } }
  }
}

const CANDIDATE_SYSTEM = `Sos consultor de automatización en una agencia que trabaja con pymes. Te paso la ficha de un proceso, armada a partir de entrevistas, registros de sistemas y mediciones en pantalla. Los números de la ficha ya están calculados: no los recalcules ni los contradigas. Tu trabajo es decidir qué conviene hacer con el proceso y explicarlo para el dueño de la empresa.

Elegí un tratamiento:
- eliminate_simplify: el paso o el proceso no debería existir tal como está (duplica datos, es un control que nadie usa, se resuelve cambiando una configuración). Preguntate esto primero.
- standardize: hoy cada persona lo hace distinto o no hay reglas claras; automatizarlo así sería automatizar el desorden. Primero hay que acordar una forma.
- rule_workflow: sigue reglas claras, con datos digitales y estructurados; se resuelve con una integración o un flujo sin IA.
- agent_with_human: hay que leer texto libre, documentos o mails, o decidir entre casos parecidos; un agente de IA hace el trabajo y una persona aprueba antes de que tenga efecto.
- agent_full: como el anterior, pero el error es barato y reversible, así que puede correr sin aprobación caso por caso.
- assist_human: requiere criterio, negociación o responsabilidad humana; la IA prepara, resume o sugiere, y la persona decide y ejecuta.
- keep_human: no conviene tocarlo por ahora (poco volumen, cambio grande previsto, riesgo alto).
- need_more_info: los datos no alcanzan para decidir; decí exactamente qué falta.

automatableShare: fracción de los casos (0 a 1) que entra en la propuesta, sea cual sea el tratamiento (cobertura, no autonomía): con agent_with_human son los casos que el agente prepara y una persona aprueba; con assist_human, los casos en que la persona recibe ayuda de la IA. El resto son excepciones que siguen igual que hoy. Apoyate en la proporción de la forma más común de hacerlo si está medida. null si no se puede estimar o si el tratamiento no propone automatizar.

rationale: de 3 a 5 oraciones, en español llano, para alguien que no es técnico. Apoyate en números y hallazgos de la ficha (tiempos, frecuencia, diferencias entre lo que contaron y lo medido, trabajo que nadie mencionó). Sin viñetas.

assumptions: lo que diste por cierto y habría que confirmar antes de construir, y los riesgos principales. De 1 a 3 oraciones.

evidenceIds: los ids de evidencia de la ficha (los que aparecen entre corchetes) que respaldan tu recomendación. Usá solo ids que estén en la ficha.

Sé honesto: recomendar no automatizar, o simplificar, es una respuesta válida y muchas veces la correcta.`

export async function proposeCandidate(cfg: AiConfig, input: { processId: string; brief: string; validEvidenceIds: string[] }): Promise<CandidateInput> {
  const out = await askJson<Pick<Candidate, 'treatment' | 'automatableShare' | 'rationale' | 'assumptions' | 'evidenceIds'>>(
    cfg, CANDIDATE_SYSTEM, `<ficha>\n${input.brief}\n</ficha>`, CANDIDATE_SCHEMA
  )
  const valid = new Set(input.validEvidenceIds)
  const share = out.automatableShare
  return {
    processId: input.processId,
    treatment: TREATMENTS.includes(out.treatment) ? out.treatment : 'need_more_info',
    automatableShare: share == null || !Number.isFinite(share) ? null : Math.min(1, Math.max(0, share > 1 ? share / 100 : share)),
    rationale: out.rationale ?? '',
    assumptions: out.assumptions ?? '',
    evidenceIds: (out.evidenceIds ?? []).filter((id) => valid.has(id)),
    reviewState: 'pending',
    origin: 'ai'
  }
}
