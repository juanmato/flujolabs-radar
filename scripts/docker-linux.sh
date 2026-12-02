#!/bin/sh
# Prueba la app en Linux real (contenedor) y, si existe dist/win-unpacked, arma el instalador de Windows con NSIS.
# Uso: sh scripts/docker-linux.sh [test|nsis|all]
set -e
MODE="${1:-all}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/package.json').version")"
docker run --rm -e MODE="$MODE" -e VERSION="$VERSION" -v "$ROOT":/src node:24-bookworm sh -ec '
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq >/dev/null
  if [ "$MODE" != nsis ]; then
    apt-get install -y -qq --no-install-recommends xvfb xauth openbox xdotool x11-utils libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2 libxkbcommon0 libcups2 >/dev/null
    mkdir /work && cd /src && tar cf - --exclude=node_modules --exclude=dist --exclude=out --exclude=.git . | tar xf - -C /work
    cd /work && npm ci --no-audit --no-fund >/dev/null 2>&1 && node node_modules/electron/install.js
    npx electron-vite build >/dev/null
    echo "== Pruebas unitarias en Linux"; npx vitest run 2>&1 | grep -E "Tests|FAIL" || true
    echo "== Prueba de punta a punta en Linux ($(uname -m), X11 con xdotool)"
    ELECTRON_DISABLE_SANDBOX=1 XDG_SESSION_TYPE=x11 xvfb-run -a -s "-screen 0 1440x900x24" sh -c "openbox >/dev/null 2>&1 & sleep 1; node tests/e2e/run.mjs" 2>&1 | grep -v "^  \[console\]" | tail -45
  fi
  if [ "$MODE" != test ] && [ -d /src/dist/win-unpacked ]; then
    apt-get install -y -qq --no-install-recommends nsis squashfs-tools file >/dev/null
    echo "== Instalador de Windows (NSIS)"
    makensis -V2 -DVERSION="$VERSION" -DOUTFILE="/src/dist/RadarDeProcesos-$VERSION-windows-x64-setup.exe" -DSRCDIR=/src/dist/win-unpacked -DICON=/src/build/icon.ico /src/scripts/installer.nsi | tail -4
    file "/src/dist/RadarDeProcesos-$VERSION-windows-x64-setup.exe" | cut -d: -f2
    A="/src/dist/RadarDeProcesos-$VERSION-linux-x86_64.AppImage"
    if [ -f "$A" ]; then
      echo "== Estructura del AppImage"
      OFF=$(node -e "const b=require(\"fs\").readFileSync(process.argv[1]);console.log(b.indexOf(Buffer.from(\"hsqs\"),100000))" "$A")
      unsquashfs -o "$OFF" -l "$A" | grep -cE "AppRun$|radar-de-procesos$|\.desktop$|resources/app.asar$" | sed "s/^/  archivos clave encontrados (esperado 4): /"
    fi
  fi
'
