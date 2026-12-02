// Genera los instaladores. Uso: node scripts/package.mjs [--mac] [--win] [--linux]  (sin flags = los tres)
//
// En macOS con Apple Silicon y sin Rosetta, electron-builder no puede correr sus herramientas
// x86 para NSIS y AppImage. Por eso, desde Mac:
//   - Windows: carpeta de la app + script de instalación, en un zip.
//   - Linux: AppImage armado a mano (runtime oficial + squashfs) y un tar.gz.
// En Windows o Linux, `npm run dist:win` / `npm run dist:linux` usan electron-builder directo
// y producen el instalador NSIS y el AppImage estándar.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import * as ResEdit from 'resedit'

const root = join(import.meta.dirname, '..')
const dist = join(root, 'dist')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = pkg.version
const args = process.argv.slice(2)
const want = (f) => args.length === 0 || args.includes(`--${f}`)
const run = (cmd, a, opts = {}) => execFileSync(cmd, a, { cwd: root, stdio: 'inherit', ...opts })
const builder = (a) => run('npx', ['electron-builder', ...a, '--publish', 'never'])

console.log('› Compilando la aplicación')
run('npx', ['electron-vite', 'build'])

if (want('mac')) {
  console.log('› macOS (dmg para Apple Silicon e Intel)')
  builder(['--mac', 'dmg', '--arm64', '--x64'])
}

if (want('win')) {
  console.log('› Windows (zip con instalador por script)')
  builder(['--win', 'dir', '--x64'])
  const appDir = join(dist, 'win-unpacked')
  const exePath = join(appDir, 'Radar de Procesos.exe')

  // Ícono y datos de versión del .exe, sin wine.
  const exe = ResEdit.NtExecutable.from(readFileSync(exePath), { ignoreCert: true })
  const res = ResEdit.NtExecutableResource.from(exe)
  const ico = ResEdit.Data.IconFile.from(readFileSync(join(root, 'build', 'icon.ico')))
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries)
  const id = groups.length ? groups[0].id : 1
  const lang = groups.length ? groups[0].lang : 1033
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, id, lang, ico.icons.map((i) => i.data))
  const vi = ResEdit.Resource.VersionInfo.fromEntries(res.entries)[0]
  if (vi) {
    const [maj, min, pat] = version.split('.').map(Number)
    vi.setFileVersion(maj, min, pat, 0, lang)
    vi.setProductVersion(maj, min, pat, 0, lang)
    vi.setStringValues({ lang, codepage: 1200 }, { ProductName: 'Radar de Procesos', FileDescription: 'Radar de Procesos', CompanyName: 'Radar de Procesos', OriginalFilename: 'Radar de Procesos.exe' })
    vi.outputToResourceEntries(res.entries)
  }
  res.outputResource(exe)
  writeFileSync(exePath, Buffer.from(exe.generate()))

  const stage = join(dist, `RadarDeProcesos-${version}-windows-x64`)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })
  cpSync(appDir, join(stage, 'app'), { recursive: true })
  for (const f of ['Instalar.cmd', 'instalar.ps1', 'desinstalar.ps1', 'LEEME.txt']) {
    // Los .cmd y .txt de Windows llevan fin de línea CRLF.
    const text = readFileSync(join(root, 'scripts', 'win', f), 'utf8').replace(/\r?\n/g, '\r\n')
    writeFileSync(join(stage, f), text)
  }
  const zip = `RadarDeProcesos-${version}-windows-x64.zip`
  rmSync(join(dist, zip), { force: true })
  run('zip', ['-rq', zip, `RadarDeProcesos-${version}-windows-x64`], { cwd: dist })
  rmSync(stage, { recursive: true, force: true })
}

if (want('linux')) {
  console.log('› Linux (AppImage y tar.gz)')
  builder(['--linux', 'dir', '--x64'])
  const unpacked = join(dist, 'linux-unpacked')
  const name = `RadarDeProcesos-${version}-linux-x86_64`

  // tar.gz portable
  const tarStage = join(dist, name)
  rmSync(tarStage, { recursive: true, force: true })
  cpSync(unpacked, tarStage, { recursive: true })
  copyFileSync(join(root, 'build', 'icon-512.png'), join(tarStage, 'radar-de-procesos.png'))
  run('tar', ['--no-xattrs', '--no-mac-metadata', '-czf', `${name}.tar.gz`, name], { cwd: dist, env: { ...process.env, COPYFILE_DISABLE: '1' } })
  rmSync(tarStage, { recursive: true, force: true })

  // AppImage: runtime oficial (lo descarga electron-builder a su caché) + imagen squashfs
  const cache = join(homedir(), 'Library', 'Caches', 'electron-builder')
  const altCache = join(homedir(), '.cache', 'electron-builder')
  const findRuntime = (base) => {
    if (!existsSync(base)) return null
    for (const d of readdirSync(base).filter((x) => x.startsWith('appimage-'))) {
      for (const sub of readdirSync(join(base, d))) {
        const p = join(base, d, sub, 'runtime-x64')
        if (existsSync(p)) return p
      }
    }
    return null
  }
  const runtime = findRuntime(cache) ?? findRuntime(altCache)
  let hasMksquashfs = true
  try { execFileSync('mksquashfs', ['-version'], { stdio: 'ignore' }) } catch { hasMksquashfs = false }
  if (!runtime || !hasMksquashfs) {
    console.warn('  (sin AppImage: falta el runtime de AppImage en la caché de electron-builder o el comando mksquashfs; queda el tar.gz)')
  } else {
    const appDir = join(dist, 'AppDir')
    rmSync(appDir, { recursive: true, force: true })
    cpSync(unpacked, appDir, { recursive: true })
    writeFileSync(join(appDir, 'AppRun'), '#!/bin/sh\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/radar-de-procesos" --no-sandbox "$@"\n')
    chmodSync(join(appDir, 'AppRun'), 0o755)
    writeFileSync(join(appDir, 'radar-de-procesos.desktop'), '[Desktop Entry]\nName=Radar de Procesos\nComment=Diagnóstico de procesos automatizables\nExec=AppRun %U\nTerminal=false\nType=Application\nIcon=radar-de-procesos\nCategories=Office;\nStartupWMClass=Radar de Procesos\n')
    copyFileSync(join(root, 'build', 'icon-512.png'), join(appDir, 'radar-de-procesos.png'))
    copyFileSync(join(root, 'build', 'icon-512.png'), join(appDir, '.DirIcon'))
    const sq = join(dist, 'app.squashfs')
    rmSync(sq, { force: true })
    execFileSync('mksquashfs', [appDir, sq, '-root-owned', '-noappend', '-comp', 'xz', '-no-xattrs', '-quiet', '-no-progress'], { stdio: 'inherit' })
    const out = join(dist, `${name}.AppImage`)
    writeFileSync(out, Buffer.concat([readFileSync(runtime), readFileSync(sq)]))
    chmodSync(out, 0o755)
    rmSync(sq, { force: true })
    rmSync(appDir, { recursive: true, force: true })
  }
}

console.log('\nListo. Archivos en dist/:')
for (const f of readdirSync(dist).filter((f) => /\.(dmg|zip|AppImage|tar\.gz|exe)$/.test(f))) console.log('  ' + f)
