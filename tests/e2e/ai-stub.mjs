// Servidor local que imita la API de Anthropic para las pruebas automáticas (no se usa ninguna clave real).
import { createServer } from 'node:http'

const EXTRACTION = {
  processes: [{
    name: 'Devolución de mercadería', description: 'Gestión de devoluciones de clientes', owner: 'Depósito', matchProcessId: null,
    steps: [
      { activity: 'Recibir pedido de devolución', role: 'Atención al cliente', application: 'Correo', declaredMinutes: 5, rule: '', quote: 'El cliente nos escribe por mail pidiendo la devolución.' },
      { activity: 'Emitir nota de crédito', role: 'Administración', application: 'Sistema de gestión', declaredMinutes: 12, rule: 'Solo si la mercadería llegó en buen estado', quote: 'Después hay que hacer la nota de crédito en el sistema, eso lleva unos 12 minutos.' }
    ],
    casesPerMonth: 30, minutesPerCase: 17, peopleCount: 2, ruleBased: 4, judgmentRequired: 2, stability: 4,
    painPoints: 'Se cargan los mismos datos dos veces.', quotes: ['Hacemos unas 30 devoluciones por mes.']
  }]
}

function candidate(body) {
  const ids = [...body.matchAll(/\[(ev_[a-z0-9]+)\]/g)].map((m) => m[1])
  return { treatment: 'agent_with_human', automatableShare: 0.7, rationale: 'Recomendación de prueba generada por el servidor local.', assumptions: 'Supuesto de prueba.', evidenceIds: [...new Set(ids)].slice(0, 2).concat('ev_inexistente') }
}

export function startStub() {
  const calls = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, key: req.headers['x-api-key'], auth: req.headers['x-api-key'] ?? String(req.headers.authorization ?? '').replace(/^Bearer /, '') })
      if (req.method === 'GET' && req.url.startsWith('/v1/models/')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ type: 'model', id: req.url.split('/').pop().split('?')[0], display_name: 'stub', created_at: '2026-01-01T00:00:00Z' }))
      }
      if (req.method === 'POST' && req.url.startsWith('/v1/messages')) {
        const body = JSON.parse(raw)
        const user = JSON.stringify(body.messages)
        const out = user.includes('<ficha>') ? candidate(user) : EXTRACTION
        const text = JSON.stringify(out)
        const msg = { id: 'msg_stub', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } }
        if (!body.stream) {
          res.writeHead(200, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ ...msg, content: [{ type: 'text', text }], stop_reason: 'end_turn' }))
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`)
        send('message_start', { message: msg })
        send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
        send('content_block_delta', { index: 0, delta: { type: 'text_delta', text } })
        send('content_block_stop', { index: 0 })
        send('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 50 } })
        send('message_stop', {})
        return res.end()
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'no existe' } }))
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${server.address().port}`, calls, close: () => server.close() })))
}
