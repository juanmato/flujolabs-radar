// Detección de la aplicación en primer plano, SIN módulos nativos.
// Solo se obtiene el NOMBRE de la aplicación: nunca el título de la ventana.
import { execFile, spawn, spawnSync, type ChildProcess } from 'child_process'
import type { CaptureSupport } from '@shared/types'

export interface ForegroundProvider {
  support(): CaptureSupport
  /** Nombre de la aplicación en primer plano, o null ante cualquier error. Nunca lanza. */
  current(): Promise<string | null>
  /** Libera recursos (mata procesos auxiliares). Una llamada posterior a current() los vuelve a crear. */
  dispose(): void
  /**
   * Nombres de los programas con ventana abiertos (sin títulos), o null si no se sabe. Solo Windows por ahora.
   * Quien llama se queda únicamente con los de la lista permitida.
   */
  running?(): Promise<string[] | null>
}

// ---------- Normalización ----------

const KNOWN: Record<string, string> = {
  chrome: 'Google Chrome',
  'google chrome': 'Google Chrome',
  'google-chrome': 'Google Chrome',
  'google-chrome-stable': 'Google Chrome',
  chromium: 'Chromium',
  'chromium-browser': 'Chromium',
  msedge: 'Microsoft Edge',
  firefox: 'Firefox',
  'firefox-esr': 'Firefox',
  winword: 'Word',
  excel: 'Excel',
  powerpnt: 'PowerPoint',
  outlook: 'Outlook',
  onenote: 'OneNote',
  code: 'Visual Studio Code',
  soffice: 'LibreOffice',
  'soffice.bin': 'LibreOffice',
  explorer: 'Explorador de archivos',
  'gnome-terminal-': 'Terminal',
  'gnome-terminal-server': 'Terminal',
  nautilus: 'Archivos',
  thunderbird: 'Thunderbird'
}

/** Normaliza un nombre de aplicación: determinista, sin `.exe`, con capitalización razonable. */
export function normalizeAppName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null
  // eslint-disable-next-line no-control-regex
  let s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  s = s.replace(/\.exe$/i, '').trim()
  if (!s) return null
  const known = KNOWN[s.toLowerCase()]
  if (known) return known
  // Todo en minúsculas y sin espacios: "slack", "my_app" -> "Slack", "My App"
  if (/^[a-z0-9._-]+$/.test(s)) {
    s = s
      .split(/[-_]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ')
  }
  if (s.length > 80) s = s.slice(0, 80).trim()
  return s || null
}

// ---------- Parsers puros: macOS ----------

/**
 * Salida de `lsappinfo front`: "ASN:0x0-0xf00f:" (o vacío / "[ NULL ]" si no hay).
 */
export function parseLsappinfoFront(out: string): string | null {
  const m = /ASN:0x[0-9a-fA-F]+-0x[0-9a-fA-F]+:?/.exec(out || '')
  if (!m) return null
  return m[0].endsWith(':') ? m[0] : m[0] + ':'
}

/**
 * Salida de `lsappinfo info -only name <ASN>`. Formatos vistos:
 *   "Google Chrome" ASN:0x0-0xf00f: (in front)         <- macOS reciente (visto en esta Mac)
 *   "LSDisplayName"="Google Chrome"                    <- otras versiones
 *   name="Google Chrome"
 * Solo se mira la primera línea con contenido.
 */
export function parseLsappinfoName(out: string): string | null {
  const line = (out || '').split(/\r?\n/).find((l) => l.trim() !== '')
  if (!line) return null
  const t = line.trim()
  let name: string | null = null
  let m = /^"(?:LSDisplayName|CFBundleName|name)"\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(t)
  if (m) name = m[1]
  if (name === null) {
    m = /^(?:LSDisplayName|CFBundleName|name)\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(t)
    if (m) name = m[1]
  }
  if (name === null) {
    m = /^"((?:[^"\\]|\\.)*)"\s+ASN:/.exec(t)
    if (m) name = m[1]
  }
  if (name === null) return null
  name = name.replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  if (/^\[?\s*NULL\s*\]?$/i.test(name)) return null
  return normalizeAppName(name)
}

// ---------- Parsers puros: Windows ----------

/** Línea JSON del script de PowerShell: {"name":"Google Chrome"}. Línea rota o sin nombre -> null. */
export function parseWindowsLine(line: string): string | null {
  const t = (line || '').replace(/^﻿/, '').trim()
  if (!t.startsWith('{')) return null
  try {
    const o = JSON.parse(t) as { name?: unknown }
    return typeof o.name === 'string' ? normalizeAppName(o.name) : null
  } catch {
    return null
  }
}

/** Programas con ventana de la línea JSON ({"name":…,"procs":["Excel",…]}); null si la línea no los trae. */
export function parseWindowsProcs(line: string): string[] | null {
  const t = (line || '').replace(/^﻿/, '').trim()
  if (!t.startsWith('{')) return null
  try {
    const o = JSON.parse(t) as { procs?: unknown }
    // ConvertTo-Json convierte una lista de un solo elemento en un texto suelto.
    const list = typeof o.procs === 'string' ? [o.procs] : Array.isArray(o.procs) ? o.procs : null
    if (!list) return null
    const names = new Set<string>()
    for (const x of list) {
      const n = typeof x === 'string' ? normalizeAppName(x) : null
      if (n) names.add(n)
      if (names.size >= 200) break
    }
    return [...names].sort((a, b) => a.localeCompare(b))
  } catch {
    return null
  }
}

// ---------- Parsers puros: Linux ----------

/** Salida de `xdotool getactivewindow getwindowpid`: un número. */
export function parseXdotoolPid(out: string): number | null {
  const m = /^\s*(\d+)\s*$/.exec(out || '')
  if (!m) return null
  const n = Number(m[1])
  return n > 0 ? n : null
}

/** Contenido de /proc/<pid>/comm: el nombre del ejecutable (máx. 15 caracteres). */
export function parseProcComm(out: string): string | null {
  const s = (out || '').split(/\r?\n/)[0]?.trim()
  return s ? normalizeAppName(s) : null
}

/** `xprop -root _NET_ACTIVE_WINDOW` -> "_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007". */
export function parseXpropActiveWindow(out: string): string | null {
  const m = /window id # (0x[0-9a-fA-F]+)/.exec(out || '')
  if (!m) return null
  return /^0x0+$/.test(m[1]) ? null : m[1]
}

/** `xprop -id <id> WM_CLASS` -> `WM_CLASS(STRING) = "navigator", "Firefox"`. Se usa la clase (segundo valor). */
export function parseXpropWmClass(out: string): string | null {
  const m = /WM_CLASS\(\w+\)\s*=\s*(.*)$/m.exec(out || '')
  if (!m) return null
  const parts = [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1])
  const pick = parts[1] || parts[0]
  return pick ? normalizeAppName(pick) : null
}

// ---------- Utilidades ----------

type Run = (cmd: string, args: string[], timeoutMs?: number) => Promise<string>

const defaultRun: Run = (cmd, args, timeoutMs = 2000) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(String(stdout))
    })
  })

function defaultHasCommand(name: string): boolean {
  try {
    const r = spawnSync('sh', ['-c', `command -v ${name}`], { timeout: 2000 })
    return r.status === 0
  } catch {
    return false
  }
}

const OK: CaptureSupport = { foregroundApp: true, reason: '' }

// ---------- macOS ----------

function macProvider(run: Run): ForegroundProvider {
  return {
    support: () => OK,
    async current() {
      try {
        const asn = parseLsappinfoFront(await run('lsappinfo', ['front']))
        if (!asn) return null
        return parseLsappinfoName(await run('lsappinfo', ['info', '-only', 'name', asn]))
      } catch {
        return null
      }
    },
    dispose() {}
  }
}

// ---------- Windows ----------

/** Ciclos entre dos listados de programas con ventana (≈ 5 s con el intervalo de 1 s). */
export const WINDOWS_PROCS_EVERY = 5

/**
 * Script de PowerShell: una línea JSON por ciclo con el nombre de la app en primer plano y, cada pocos ciclos, los
 * nombres de los programas que tienen una ventana principal. Nunca lee títulos de ventanas.
 */
export function buildWindowsScript(intervalMs: number): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class RadarFg {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
"@
$cycle = 0
while ($true) {
  $name = $null
  $procs = $null
  if (($cycle % ${WINDOWS_PROCS_EVERY}) -eq 0) {
    try {
      $procs = @(Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | ForEach-Object {
        $d = $null
        try { $d = $_.MainModule.FileVersionInfo.FileDescription } catch {}
        if ([string]::IsNullOrWhiteSpace($d)) { $_.ProcessName } else { $d.Trim() }
      } | Sort-Object -Unique)
    } catch { $procs = $null }
  }
  $cycle++
  try {
    $h = [RadarFg]::GetForegroundWindow()
    if ($h -ne [IntPtr]::Zero) {
      [uint32]$procId = 0
      [void][RadarFg]::GetWindowThreadProcessId($h, [ref]$procId)
      $p = Get-Process -Id $procId
      if ($p) {
        $d = $null
        try { $d = $p.MainModule.FileVersionInfo.FileDescription } catch {}
        if ([string]::IsNullOrWhiteSpace($d)) { $name = $p.ProcessName } else { $name = $d.Trim() }
      }
    }
  } catch {}
  $h2 = @{ name = $name }
  if ($procs -ne $null) { $h2.procs = $procs }
  $o = $h2 | ConvertTo-Json -Compress
  [Console]::Out.WriteLine($o)
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds ${Math.max(100, Math.floor(intervalMs))}
}
`
}

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64')
}

const WIN_STALE_MS = 6000

function windowsProvider(opts: { intervalMs?: number } = {}): ForegroundProvider {
  const intervalMs = opts.intervalMs ?? 1000
  let child: ChildProcess | null = null
  let last: { name: string | null; at: number } | null = null
  let lastProcs: { list: string[]; at: number } | null = null
  let buf = ''
  let retryDelay = 1000
  let retryTimer: NodeJS.Timeout | null = null
  let stopped = true // true hasta el primer current() y tras dispose()
  let waiters: Array<() => void> = []

  const wake = () => {
    const w = waiters
    waiters = []
    w.forEach((f) => f())
  }

  const launch = () => {
    if (stopped || child) return
    try {
      const c = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(buildWindowsScript(intervalMs))],
        { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
      )
      child = c
      buf = ''
      c.stdout!.setEncoding('utf8')
      c.stdout!.on('data', (chunk: string) => {
        buf += chunk
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          if (!line.trim()) continue
          // Una línea rota se ignora y se conserva la última buena.
          if (!line.trim().startsWith('{')) continue
          try {
            JSON.parse(line.trim())
          } catch {
            continue
          }
          last = { name: parseWindowsLine(line), at: Date.now() }
          const procs = parseWindowsProcs(line)
          if (procs) lastProcs = { list: procs, at: Date.now() }
          retryDelay = 1000
          wake()
        }
        if (buf.length > 8192) buf = ''
      })
      const onGone = () => {
        if (child !== c) return
        child = null
        last = null
        lastProcs = null
        wake()
        if (!stopped) {
          retryTimer = setTimeout(() => {
            retryTimer = null
            launch()
          }, retryDelay)
          retryDelay = Math.min(retryDelay * 2, 30000)
        }
      }
      c.on('error', onGone)
      c.on('exit', onGone)
    } catch {
      child = null
    }
  }

  return {
    support: () => ({ ...OK, programs: true }),
    async running() {
      // El listado llega cada pocos ciclos: se acepta mientras no tenga más que el doble de ese tiempo.
      if (stopped || !lastProcs || Date.now() - lastProcs.at > Math.max(WIN_STALE_MS, intervalMs * WINDOWS_PROCS_EVERY * 2)) return null
      return [...lastProcs.list]
    },
    async current() {
      try {
        if (stopped) {
          stopped = false
          launch()
        }
        if (!last && child) {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 1500)
            waiters.push(() => {
              clearTimeout(t)
              resolve()
            })
          })
        }
        if (!last || Date.now() - last.at > WIN_STALE_MS) return null
        return last.name
      } catch {
        return null
      }
    },
    dispose() {
      stopped = true
      if (retryTimer) clearTimeout(retryTimer)
      retryTimer = null
      const c = child
      child = null
      last = null
      lastProcs = null
      wake()
      if (c) {
        try {
          c.kill()
        } catch {
          /* nada */
        }
      }
    }
  }
}

// ---------- Linux ----------

export interface LinuxDeps {
  run?: Run
  hasCommand?: (name: string) => boolean
  env?: Record<string, string | undefined>
  readComm?: (pid: number) => Promise<string>
}

function linuxProvider(deps: LinuxDeps = {}): ForegroundProvider {
  const run = deps.run ?? defaultRun
  const has = deps.hasCommand ?? defaultHasCommand
  const env = deps.env ?? process.env
  const readComm =
    deps.readComm ??
    (async (pid: number) => (await import('fs')).promises.readFile(`/proc/${pid}/comm`, 'utf8'))

  const wayland = (env.XDG_SESSION_TYPE || '').toLowerCase() === 'wayland'
  const hasXdotool = !wayland && has('xdotool')
  const hasXprop = !wayland && has('xprop')

  let sup: CaptureSupport
  if (wayland) {
    sup = {
      foregroundApp: false,
      reason:
        'Tu sistema usa Wayland, que no deja ver qué aplicación está en primer plano. Podés iniciar sesión con "Xorg" en la pantalla de acceso.'
    }
  } else if (!hasXdotool && !hasXprop) {
    sup = {
      foregroundApp: false,
      reason:
        'Para registrar qué aplicación usás, instalá la herramienta "xdotool" (en Ubuntu o Debian: sudo apt install xdotool) o "x11-utils".'
    }
  } else {
    sup = OK
  }

  return {
    support: () => sup,
    async current() {
      if (!sup.foregroundApp) return null
      try {
        if (hasXdotool) {
          try {
            const pid = parseXdotoolPid(await run('xdotool', ['getactivewindow', 'getwindowpid']))
            if (pid) {
              const name = parseProcComm(await readComm(pid))
              if (name) return name
            }
          } catch {
            /* se prueba con xprop */
          }
        }
        if (hasXprop) {
          const id = parseXpropActiveWindow(await run('xprop', ['-root', '_NET_ACTIVE_WINDOW']))
          if (!id) return null
          return parseXpropWmClass(await run('xprop', ['-id', id, 'WM_CLASS']))
        }
        return null
      } catch {
        return null
      }
    },
    dispose() {}
  }
}

// ---------- Fábrica ----------

export function createProvider(
  platform: NodeJS.Platform | string,
  deps: { run?: Run; linux?: LinuxDeps; windowsIntervalMs?: number } = {}
): ForegroundProvider {
  if (platform === 'darwin') return macProvider(deps.run ?? defaultRun)
  if (platform === 'win32') return windowsProvider({ intervalMs: deps.windowsIntervalMs })
  if (platform === 'linux') return linuxProvider({ run: deps.run, ...deps.linux })
  return {
    support: () => ({
      foregroundApp: false,
      reason: 'Este sistema operativo no permite registrar la aplicación en primer plano.'
    }),
    current: async () => null,
    dispose() {}
  }
}
