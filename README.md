# Radar de Procesos

Aplicación de escritorio para Windows, macOS y Linux que ayuda a una agencia a decidir **qué procesos de un cliente conviene automatizar**, uniendo entrevistas, registros de sistemas y mediciones en pantalla en un registro único con evidencia.

- **Manual de instalación y uso:** [docs/MANUAL.md](docs/MANUAL.md)
- **Instaladores:** carpeta `dist/` (se generan con `npm run package`)

## Desarrollo

```bash
npm install
```

```bash
npm run dev
```

| Comando | Qué hace |
|---|---|
| `npm test` | Pruebas unitarias (motor, captura, informes) |
| `npm run build && npm run e2e` | Prueba de punta a punta sobre la interfaz real, con un servidor local que imita la API de IA |
| `npm run package` | Instaladores para los tres sistemas, desde macOS |
| `sh scripts/docker-linux.sh` | Corre las pruebas en un Linux real (Docker) y arma el instalador `.exe` de Windows con NSIS |

## Estructura

| Carpeta | Contenido |
|---|---|
| `src/shared` | Tipos y contrato entre la interfaz y el motor |
| `src/core` | Registro por proyecto (SQLite, compatible con OCEL 2.0), importadores, métricas, puntaje, informes. Sin Electron |
| `src/main` | Ventana, ajustes, IA y captura de actividad |
| `src/renderer` | Interfaz (React): modo analista y modo colaborador |
| `tests` | Unitarias (`core`, `capture`, `report`) y de punta a punta (`e2e`) |
| `scripts` | Empaquetado e instaladores |
