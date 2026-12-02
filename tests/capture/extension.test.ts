import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { aggregate, classifyError, cleanActionItems, hostOf, isProtectedField, originsFor, parsePairing, patternHost, siteAllowed, type RawRequest } from '../../extension/lib.js'
import { siteAllowed as bridgeSiteAllowed } from '../../src/main/capture/bridge'

const dir = join(__dirname, '..', '..', 'extension')
const T0 = Date.parse('2026-12-01T12:00:00.000Z')

describe('hostOf', () => {
  it('deja solo el nombre de host', () => {
    expect(hostOf('https://Pedidos.Ejemplo.com:8443/cliente/7?doc=123&q=TEXTO#frag')).toBe('pedidos.ejemplo.com')
    expect(hostOf('https://usuario:clave@ejemplo.com/ruta')).toBe('ejemplo.com')
    expect(hostOf('http://ejemplo.com.')).toBe('ejemplo.com')
    expect(hostOf('http://127.0.0.1:47615/v1/estado')).toBe('127.0.0.1')
  })
  it('rechaza lo que no es http(s)', () => {
    for (const u of ['chrome-extension://abc/x.js', 'file:///C:/x', 'data:text/plain,hola', 'ftp://ejemplo.com', 'no es url', '', null, 42]) expect(hostOf(u)).toBeNull()
    expect(hostOf('http://[::1]/')).toBeNull()
  })
})

describe('sitios y permisos', () => {
  it('misma regla de subdominios que el puente', () => {
    for (const [h, sites] of [
      ['ejemplo.com', ['ejemplo.com']],
      ['a.ejemplo.com', ['ejemplo.com']],
      ['evil-ejemplo.com', ['ejemplo.com']],
      ['ejemplo.com.evil.net', ['ejemplo.com']],
      ['otro.com', ['ejemplo.com', 'otro.com']]
    ] as [string, string[]][])
      expect(siteAllowed(h, sites)).toBe(bridgeSiteAllowed(h, sites))
  })
  it('patrones de permiso', () => {
    expect(originsFor('ejemplo.com')).toEqual(['https://ejemplo.com/*', 'https://*.ejemplo.com/*', 'http://ejemplo.com/*', 'http://*.ejemplo.com/*'])
    expect(originsFor('ejemplo.com').map(patternHost)).toEqual(['ejemplo.com', 'ejemplo.com', 'ejemplo.com', 'ejemplo.com'])
    expect(patternHost('https://*/*')).toBeNull()
    expect(patternHost('<all_urls>')).toBeNull()
    expect(patternHost('http://127.0.0.1/*')).toBe('127.0.0.1')
  })
})

describe('parsePairing', () => {
  it('acepta puerto-código', () => {
    expect(parsePairing(' 47615-abcDEF12_xy ')).toEqual({ port: 47615, token: 'abcDEF12_xy' })
    expect(parsePairing('47615-abc-def-1234')).toEqual({ port: 47615, token: 'abc-def-1234' })
  })
  it('rechaza formatos inválidos', () => {
    for (const c of ['', '47615', '-abcdefgh', '0-abcdefgh', '70000-abcdefgh', 'x-abcdefgh', '47615-corto', '47615-con espacio1', null]) expect(parsePairing(c)).toBeNull()
  })
})

describe('classifyError', () => {
  it('traduce los errores de webRequest', () => {
    expect(classifyError('net::ERR_ABORTED')).toBe('cancelada')
    expect(classifyError('net::ERR_TIMED_OUT')).toBe('tiempo')
    expect(classifyError('net::ERR_CONNECTION_TIMED_OUT')).toBe('tiempo')
    expect(classifyError('net::ERR_BLOCKED_BY_CLIENT')).toBe('bloqueada')
    expect(classifyError('net::ERR_BLOCKED_BY_ORB')).toBe('bloqueada')
    expect(classifyError('net::ERR_NAME_NOT_RESOLVED')).toBe('red')
    expect(classifyError('net::ERR_CONNECTION_REFUSED')).toBe('red')
    expect(classifyError('net::ERR_INTERNET_DISCONNECTED')).toBe('red')
    expect(classifyError('net::ERR_CERT_DATE_INVALID')).toBe('red')
    expect(classifyError('net::ERR_FAILED')).toBe('otro')
    expect(classifyError(undefined)).toBe('otro')
  })
})

describe('aggregate', () => {
  const r = (over: Partial<RawRequest> = {}): RawRequest => ({ dominio: 'ejemplo.com', metodo: 'GET', estado: 200, error: null, inicio: T0, fin: T0 + 100, fondo: false, ...over })

  it('agrupa solicitudes iguales en la ventana con duración promedio', () => {
    const out = aggregate([r(), r({ inicio: T0 + 2000, fin: T0 + 2300 }), r({ inicio: T0 + 9000, fin: T0 + 9200 })])
    expect(out).toEqual([
      {
        tipo: 'solicitud',
        dominio: 'ejemplo.com',
        metodo: 'GET',
        estado: 200,
        error: null,
        duracionMs: 200,
        cantidad: 3,
        desde: '2026-12-01T12:00:00.000Z',
        hasta: '2026-12-01T12:00:09.200Z',
        fondo: false
      }
    ])
  })

  it('separa por estado, error, método, fondo y ventana', () => {
    const out = aggregate([
      r(),
      r({ estado: 500 }),
      r({ estado: null, error: 'cancelada' }),
      r({ metodo: 'post' }),
      r({ fondo: true }),
      r({ inicio: T0 + 10_000, fin: T0 + 10_050 }),
      r({ dominio: 'api.ejemplo.com' })
    ])
    expect(out).toHaveLength(7)
    expect(out.every((e) => e.cantidad === 1)).toBe(true)
    expect(out.find((e) => e.metodo === 'POST')).toBeTruthy()
  })

  it('ordena por hora y tolera entradas inválidas', () => {
    const out = aggregate([r({ inicio: T0 + 5000, fin: T0 + 5100 }), r(), { dominio: 1 } as unknown as RawRequest, r({ inicio: NaN })])
    expect(out).toHaveLength(1)
    expect(out[0].cantidad).toBe(2)
    expect(out[0].desde).toBe('2026-12-01T12:00:00.000Z')
    expect(aggregate([])).toEqual([])
  })
})

describe('cleanActionItems', () => {
  it('se queda solo con acción, cantidad y horas, y usa el dominio del navegador', () => {
    const out = cleanActionItems(
      [
        { accion: 'pegar', cantidad: 2, desde: T0, hasta: T0 + 500, dominio: 'otro.com', texto: 'TEXTO-PRUEBA-123' },
        { accion: 'teclear-secreto', cantidad: 1, desde: T0 },
        { accion: 'escritura', cantidad: 0, desde: T0 },
        { accion: 'guardar', cantidad: 1, desde: 'ayer' }
      ],
      'ejemplo.com'
    )
    expect(out).toEqual([{ tipo: 'accion', accion: 'pegar', dominio: 'ejemplo.com', cantidad: 2, desde: '2026-12-01T12:00:00.000Z', hasta: '2026-12-01T12:00:00.500Z' }])
    expect(JSON.stringify(out)).not.toContain('TEXTO-PRUEBA-123')
    expect(cleanActionItems('x', 'ejemplo.com')).toEqual([])
  })
})

describe('isProtectedField', () => {
  it('permite campos de texto identificables', () => {
    expect(isProtectedField({ tag: 'input', type: '' })).toBe(false)
    expect(isProtectedField({ tag: 'input', type: 'text', hint: 'cliente pedido' })).toBe(false)
    expect(isProtectedField({ tag: 'textarea' })).toBe(false)
    expect(isProtectedField({ tag: 'div', editable: true })).toBe(false)
    expect(isProtectedField({ tag: 'input', type: 'email', autocomplete: 'email' })).toBe(false)
  })
  it('excluye contraseñas, tarjetas, códigos y ocultos', () => {
    expect(isProtectedField({ tag: 'input', type: 'password' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'hidden' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'file' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', hidden: true })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', autocomplete: 'cc-number' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', autocomplete: 'section-pago cc-csc' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', autocomplete: 'one-time-code' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', autocomplete: 'current-password' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'text', hint: 'user_password' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'tel', hint: 'pin' })).toBe(true)
  })
  it('excluye contextos desconocidos', () => {
    expect(isProtectedField(null)).toBe(true)
    expect(isProtectedField({ tag: 'body' })).toBe(true)
    expect(isProtectedField({ tag: 'div' })).toBe(true)
    expect(isProtectedField({ tag: 'select' })).toBe(true)
    expect(isProtectedField({ tag: 'input', type: 'checkbox' })).toBe(true)
  })
  it('la copia de content.js es idéntica a la de lib.js', () => {
    const block = (file: string): string => {
      const src = readFileSync(join(dir, file), 'utf8')
      const m = /\/\/ <campo-protegido>([\s\S]*?)\/\/ <\/campo-protegido>/.exec(src)
      expect(m, `${file} sin bloque campo-protegido`).toBeTruthy()
      return m![1]
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .join('\n')
    }
    expect(block('content.js')).toBe(block('lib.js'))
  })
})

describe('manifiesto y ausencia de lecturas de contenido', () => {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))
  const code = (f: string): string => readFileSync(join(dir, f), 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')

  it('pide solo lo mínimo', () => {
    expect(manifest.manifest_version).toBe(3)
    expect(manifest.permissions.sort()).toEqual(['alarms', 'scripting', 'storage', 'webRequest'])
    expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*'])
    expect(manifest.optional_host_permissions).toEqual(['https://*/*', 'http://*/*'])
    expect(manifest.content_scripts).toBeUndefined()
    const text = JSON.stringify(manifest)
    for (const p of ['webRequestBlocking', '"tabs"', '<all_urls>', 'clipboardRead', 'history', 'cookies', 'debugger', 'declarativeNetRequest']) expect(text).not.toContain(p)
  })

  it('el código nunca pide cabeceras, cuerpos ni bloqueo', () => {
    const bg = code('background.js')
    for (const s of ['extraHeaders', 'requestBody', 'requestHeaders', 'responseHeaders', 'blocking', 'cancel:', 'redirectUrl']) expect(bg).not.toContain(s)
  })

  it('el script de página nunca lee texto, valores ni portapapeles', () => {
    const cs = code('content.js')
    for (const s of ['.value', 'textContent', 'innerText', 'innerHTML', 'clipboardData', 'getData', 'e.data', '.dataTransfer', 'navigator.clipboard', 'getSelection', 'e.code', 'keyCode', 'which']) expect(cs).not.toContain(s)
  })
})
