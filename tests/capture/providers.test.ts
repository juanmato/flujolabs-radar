import { describe, it, expect } from 'vitest'
import {
  createProvider, normalizeAppName, parseLsappinfoFront, parseLsappinfoName, parseProcComm, parseWindowsLine,
  parseXdotoolPid, parseXpropActiveWindow, parseXpropWmClass, buildWindowsScript, encodePowerShell
} from '../../src/main/capture/providers'

describe('normalizeAppName', () => {
  it('quita .exe, capitaliza y mapea nombres conocidos', () => {
    expect(normalizeAppName('EXCEL.EXE')).toBe('Excel')
    expect(normalizeAppName('slack')).toBe('Slack')
    expect(normalizeAppName('my_app-x')).toBe('My App X')
    expect(normalizeAppName('chrome')).toBe('Google Chrome')
    expect(normalizeAppName('  Configuración   del Sistema ')).toBe('Configuración del Sistema')
    expect(normalizeAppName('SAP GUI')).toBe('SAP GUI')
    expect(normalizeAppName('   ')).toBeNull()
    expect(normalizeAppName(null)).toBeNull()
    expect(normalizeAppName('a\u0000b')).toBe('a b')
  })
})

describe('parsers macOS (lsappinfo)', () => {
  it('front', () => {
    expect(parseLsappinfoFront('ASN:0x0-0xf00f:\n')).toBe('ASN:0x0-0xf00f:')
    expect(parseLsappinfoFront('')).toBeNull()
    expect(parseLsappinfoFront('[ NULL ]')).toBeNull()
  })
  it('name: salida real de esta Mac', () => {
    const real = '"Google Chrome" ASN:0x0-0xf00f: (in front) \n    bundleID=[ NULL ] \n    bundle path=[ NULL ] \n'
    expect(parseLsappinfoName(real)).toBe('Google Chrome')
    expect(parseLsappinfoName('"Configuración del Sistema" ASN:0x0-0x14014: \n    bundleID=[ NULL ]')).toBe('Configuración del Sistema')
  })
  it('name: formato "LSDisplayName"="..."', () => {
    expect(parseLsappinfoName('"LSDisplayName"="Google Chrome"\n')).toBe('Google Chrome')
    expect(parseLsappinfoName('"LSDisplayName"="Pages — Documento \\"x\\""')).toBe('Pages — Documento "x"')
    expect(parseLsappinfoName('name="Notas"')).toBe('Notas')
  })
  it('name: vacío, NULL o basura', () => {
    expect(parseLsappinfoName('')).toBeNull()
    expect(parseLsappinfoName('\n\n')).toBeNull()
    expect(parseLsappinfoName('"LSDisplayName"="[ NULL ]"')).toBeNull()
    expect(parseLsappinfoName('algo raro')).toBeNull()
  })
})

describe('parser Windows', () => {
  it('línea JSON válida, con acentos y .exe', () => {
    expect(parseWindowsLine('{"name":"Microsoft Excel"}')).toBe('Microsoft Excel')
    expect(parseWindowsLine('\uFEFF{"name":"Configuración"}\r')).toBe('Configuración')
    expect(parseWindowsLine('{"name":"NOTEPAD.EXE"}')).toBe('NOTEPAD')
  })
  it('vacío, null, rota o ruido', () => {
    expect(parseWindowsLine('')).toBeNull()
    expect(parseWindowsLine('{"name":null}')).toBeNull()
    expect(parseWindowsLine('{"name":"Exc')).toBeNull()
    expect(parseWindowsLine('Add-Type : error')).toBeNull()
    expect(parseWindowsLine('{"name":42}')).toBeNull()
  })
  it('el script es base64 UTF-16LE y no lee títulos de ventana', () => {
    const s = buildWindowsScript(1000)
    expect(s).not.toMatch(/MainWindowTitle|GetWindowText/)
    expect(s).toMatch(/GetForegroundWindow/)
    expect(Buffer.from(encodePowerShell(s), 'base64').toString('utf16le')).toBe(s)
  })
})

describe('parsers Linux', () => {
  it('xdotool pid', () => {
    expect(parseXdotoolPid('4242\n')).toBe(4242)
    expect(parseXdotoolPid('')).toBeNull()
    expect(parseXdotoolPid('XGetWindowProperty[_NET_WM_PID] failed')).toBeNull()
    expect(parseXdotoolPid('0')).toBeNull()
  })
  it('/proc/<pid>/comm', () => {
    expect(parseProcComm('firefox-esr\n')).toBe('Firefox')
    expect(parseProcComm('gnome-terminal-\n')).toBe('Terminal')
    expect(parseProcComm('')).toBeNull()
  })
  it('xprop', () => {
    expect(parseXpropActiveWindow('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007\n')).toBe('0x3a00007')
    expect(parseXpropActiveWindow('_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0\n')).toBeNull()
    expect(parseXpropActiveWindow('')).toBeNull()
    expect(parseXpropWmClass('WM_CLASS(STRING) = "navigator", "Firefox"\n')).toBe('Firefox')
    expect(parseXpropWmClass('WM_CLASS(STRING) = "libreoffice-calc", "libreoffice-calc"')).toBe('Libreoffice Calc')
    expect(parseXpropWmClass('WM_CLASS:  not found.')).toBeNull()
  })
})

describe('createProvider', () => {
  it('Linux Wayland: sin soporte y con motivo en español', () => {
    const p = createProvider('linux', { linux: { env: { XDG_SESSION_TYPE: 'wayland' }, hasCommand: () => true } })
    expect(p.support().foregroundApp).toBe(false)
    expect(p.support().reason).toMatch(/Wayland.*Xorg/)
    expect(p.support().reason).not.toMatch(/ActivityWatch/)
  })
  it('Linux sin herramientas: dice qué instalar', async () => {
    const p = createProvider('linux', { linux: { env: { XDG_SESSION_TYPE: 'x11' }, hasCommand: () => false } })
    expect(p.support().reason).toMatch(/xdotool/)
    expect(await p.current()).toBeNull()
  })
  it('Linux con xdotool: pid -> comm', async () => {
    const p = createProvider('linux', {
      linux: {
        env: { XDG_SESSION_TYPE: 'x11' },
        hasCommand: (n) => n === 'xdotool',
        run: async () => '4242\n',
        readComm: async (pid) => (pid === 4242 ? 'firefox-esr\n' : '')
      }
    })
    expect(p.support()).toEqual({ foregroundApp: true, reason: '' })
    expect(await p.current()).toBe('Firefox')
  })
  it('Linux: si xdotool falla se usa xprop; y si todo falla devuelve null sin lanzar', async () => {
    const run = async (cmd: string, args: string[]) => {
      if (cmd === 'xdotool') throw new Error('x')
      if (args[0] === '-root') return '_NET_ACTIVE_WINDOW(WINDOW): window id # 0x1c00003\n'
      return 'WM_CLASS(STRING) = "code", "Code"\n'
    }
    const p = createProvider('linux', { linux: { env: {}, hasCommand: () => true, run } })
    expect(await p.current()).toBe('Visual Studio Code')
    const bad = createProvider('linux', { linux: { env: {}, hasCommand: () => true, run: async () => { throw new Error('boom') } } })
    expect(await bad.current()).toBeNull()
  })
  it('macOS: encadena front -> info y nunca lanza', async () => {
    const calls: string[][] = []
    const p = createProvider('darwin', {
      run: async (_c, args) => {
        calls.push(args)
        return args[0] === 'front' ? 'ASN:0x0-0xf00f:\n' : '"Google Chrome" ASN:0x0-0xf00f: (in front) \n'
      }
    })
    expect(await p.current()).toBe('Google Chrome')
    expect(calls[1]).toEqual(['info', '-only', 'name', 'ASN:0x0-0xf00f:'])
    const bad = createProvider('darwin', { run: async () => { throw new Error('x') } })
    expect(await bad.current()).toBeNull()
  })
  it('plataforma desconocida: sin soporte', async () => {
    const p = createProvider('freebsd')
    expect(p.support().foregroundApp).toBe(false)
    expect(await p.current()).toBeNull()
  })
})
