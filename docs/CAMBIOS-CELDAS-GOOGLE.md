# Cambios de celdas en Google Sheets — contrato y cobertura

Estado al 2026-12-01: **contrato preparado, origen deshabilitado, cobertura sin comprobar.**
No hubo un documento de Google autorizado para la prueba, así que no se conectó ninguna cuenta ni se leyó ningún documento.

## Qué ya está hecho

- El lote (`CellBatch` en `src/shared/types.ts`) es el mismo que usa Excel local, con estos campos propios de Google:
  - `origin: 'google_sheets'`
  - `documentId`: identificador del documento (obligatorio para este origen).
  - `sheets[].sheetId`: el `gid` de la hoja (estable al renombrarla).
  - `workbook`: título del documento, nunca una URL.
  - `attribution`: `edicion_observada` cuando el origen informa una edición individual, o `diferencia_neta` cuando se comparan dos lecturas. Excel local solo admite `diferencia_neta`.
- La validación (`sanitizeCellBatch` en `src/shared/cells.ts`) acepta ese contrato y aplica los mismos límites y la misma validación de direcciones A1.
- El importador **omite** los lotes de Google con un aviso mientras `GOOGLE_SHEETS_ENABLED` sea `false` (`src/shared/cells.ts`).
- La interfaz ya distingue el origen en cada grupo: «Google · edición observada» o «Google · diferencia entre lecturas».

## Prueba pendiente (con un documento autorizado)

La cobertura esperada según las APIs, con lo que está documentado y lo que es supuesto, está en «Drive y Sheets con fixtures (2026-12-01)», más abajo. Esta tabla queda para anotar lo que efectivamente se compruebe.

Hace falta un documento de prueba sin datos reales y la autorización de Juan para la cuenta que se use. Comprobar y anotar acá, para cada caso, si se ve como edición individual, solo como diferencia entre lecturas o no se ve:

| Caso | Edición individual | Diferencia entre lecturas | Notas |
|---|---|---|---|
| Editar una celda (B7) | pendiente | pendiente | |
| Pegar un rango (D2:D4) | pendiente | pendiente | |
| Borrar una celda (C9) | pendiente | pendiente | |
| Modificar una fórmula (E2) | pendiente | pendiente | |
| Renombrar hoja / insertar filas | pendiente | pendiente | |
| Cambio hecho por una integración (Apps Script, API, formulario) | pendiente | pendiente | |
| Dos personas editando a la vez | pendiente | pendiente | |

También documentar: qué permisos pide el acceso, con qué demora llega cada cambio, si quedan huecos (sin conexión, cuota de la API) y cómo se marcan.

## Drive y Sheets con fixtures (2026-12-01)

Sin cuenta ni documento autorizado: solo contrato, mapeadores puros y respuestas **ficticias**. No se hizo ningún pedido de red. `GOOGLE_DRIVE_ENABLED` y `GOOGLE_SHEETS_ENABLED` siguen en `false`.

**Código:** `src/core/googleDrive.ts` (puro, sin red).

- `mapDriveActivity(response, { documentIds, titles, newId, step? })`: respuesta de Drive Activity API v2 (`activity:query`) → `DriveEvent[]` con `attribution: 'accion_observada'`. Traduce `create`, `edit`, `rename`, `move`, `delete`, `restore` y `comment`; descarta `permissionChange`, `dlpChange`, `reference`, `settingsChange` y `appliedLabelChange`. Solo los documentos elegidos, una vez por actividad y documento. Hora: `timestamp`, o el final de `timeRange` si la actividad está consolidada. Cada evento pasa por `sanitizeEvidenceEvent` antes de salir. Nunca guarda actores, correos, texto ni menciones de comentarios, `oldTitle`/`newTitle` (queda solo el título elegido), carpetas de origen o destino, ni permisos.
- `readSpreadsheetGet(response)`: reduce un `spreadsheets.get` con `includeGridData=true` (solo `userEnteredValue`) a una lectura por gid con una **huella** de cada celda, sin valores. Así la lectura anterior se puede conservar entre consultas sin guardar contenido.
- `readValuesBatchGet(response, sheetsMeta)`: lo mismo desde `spreadsheets.values.batchGet` con `valueRenderOption=FORMULA`. Como batchGet nombra las hojas por título, necesita la lista de gid de `spreadsheets.get?fields=sheets.properties(sheetId,title)`.
- `diffSheetValues(prev, next, meta)`: compara dos lecturas y devuelve un `CellBatch` `google_sheets` / `diferencia_neta`, ya validado por `sanitizeCellBatch`: hojas por gid (un renombre informa `hoja_renombrada` sin perder las celdas), `hoja_agregada` / `hoja_eliminada`, y direcciones A1 con su clase (alta, modificación, borrado, fórmula). Aplica los mismos límites que Excel local: más de `MAX_WORKBOOK_CELLS` da un lote `hueco` (`demasiado_grande`), y el lote se recorta a `MAX_CHANGES_PER_BATCH` direcciones (`truncated`). Las celdas más allá de XFD se cuentan en `total` pero no se listan.
- `GOOGLE_COVERAGE` y `classifyCoverage(caso)`: la matriz de abajo, para usar en pruebas y en la interfaz.

**Fixtures:** `tests/fixtures/google/` (`drive-activity.json`, `sheets-lectura-1.json`, `sheets-lectura-2.json`, `sheets-lectura-1-batchget.json`). **Pruebas:** `tests/core/googleDrive.test.ts`.

### Matriz por caso

«Archivo» es lo que informa Drive Activity; «Celdas», lo que sale de comparar dos lecturas de Sheets. **Nada está comprobado con un documento real.** *Documentado* quiere decir que lo dice la referencia pública de la API pero no se probó; *supuesto* es una inferencia que hay que confirmar.

| Caso | Archivo (Drive Activity) | Celdas (lecturas de Sheets) | Resultado en Radar | Confianza | Nota |
|---|---|---|---|---|---|
| Editar una celda (B7) | acción observada («editar») | diferencia neta | diferencia neta | documentado | `edit` no trae detalle: ni celdas ni rango. |
| Pegar un rango (D2:D4) | acción observada | diferencia neta | diferencia neta | supuesto | No se distingue pegar de escribir. |
| Borrar una celda (C9) | acción observada | diferencia neta | diferencia neta | supuesto | |
| Modificar una fórmula (E2) | acción observada | diferencia neta | diferencia neta | documentado | Hace falta `userEnteredValue.formulaValue` o `valueRenderOption=FORMULA`. Con valores formateados, la clase «fórmula» no se ve. |
| Insertar filas | acción observada | diferencia neta | diferencia neta | supuesto | No hay detección de corrimiento: aparece como muchas modificaciones. |
| Renombrar una hoja | acción observada (a lo sumo «editar») | diferencia neta (`hoja_renombrada`, mismo gid) | diferencia neta | supuesto | Drive Activity no tiene una acción propia para las hojas. |
| Renombrar el documento | acción observada («renombrar») | no aplica | acción observada | documentado | Se descartan `oldTitle` y `newTitle`. |
| Mover de carpeta | acción observada | no aplica | acción observada | documentado | Se descartan las carpetas. |
| Mandar a la papelera / restaurar | acción observada | no aplica | acción observada | documentado | |
| Crear o copiar | acción observada | no aplica | acción observada | documentado | Solo si el documento ya estaba elegido por id. |
| Comentar | acción observada | no aplica | acción observada | supuesto | Que el documento llegue en `fileComment.parent` está por confirmar. Nunca se guarda el texto. |
| Cambiar permisos o compartir | hueco (por diseño) | no aplica | hueco | documentado | `permissionChange` existe pero no se emite porque involucra personas. |
| Editar desde dos sesiones entre dos lecturas | acción observada (una o más «editar») | diferencia neta | diferencia neta | supuesto | Las celdas de las dos sesiones quedan mezcladas en una sola diferencia, y no se sabe quién cambió qué (los actores no se guardan). |
| Cambio deshecho antes de la lectura siguiente | acción observada (probablemente «editar») | hueco | hueco | supuesto | La diferencia neta no lo ve. |
| Cambio de una integración (Apps Script, API, formulario) | acción observada (supuesto) | diferencia neta | diferencia neta | supuesto | No está confirmado si Drive Activity informa estos cambios ni cómo. |

Ninguna celda puede salir como `edicion_observada` con estas APIs: Drive Activity informa que hubo una edición, pero no cuáles celdas. Las celdas solo se obtienen comparando lecturas.

**Supuestos a confirmar con un documento autorizado:**

- Cada cuánto agrupa Drive Activity las ediciones seguidas en un mismo `timeRange`, y con qué demora aparecen. Hoy un tramo consolidado cuenta como un solo «editar».
- Si renombrar una hoja, insertar filas o un cambio de Apps Script producen un `edit` en Drive Activity.
- La forma exacta del objetivo de un comentario (`fileComment.parent.name`).
- Que el gid se mantenga al renombrar o mover una hoja, y la cuota de lecturas de la Sheets API para elegir cada cuánto leer.
- Cómo marcar como hueco los tramos sin conexión o sin cuota: el contrato ya tiene `GapEvent` (Drive) y `CellBatch` `kind: 'hueco'` (Sheets).

### Permisos mínimos que pediría el conector

Todos de solo lectura:

| Permiso | Para qué | Por qué es el mínimo |
|---|---|---|
| `https://www.googleapis.com/auth/drive.file` | Leer con la Sheets API solo los documentos que el colaborador elige con el selector de Google (Picker). | `spreadsheets.readonly` daría acceso a **todas** las planillas de la cuenta. Con `drive.file` el acceso queda limitado a los documentos elegidos. |
| `https://www.googleapis.com/auth/drive.activity.readonly` | Consultar las acciones (`activity:query`) filtrando por `itemName: "items/<id>"`. | Es el único permiso de solo lectura que acepta Drive Activity (el otro, `drive.activity`, también permite escribir), y no se puede limitar a un archivo: alcanza la actividad de todo el Drive al que la cuenta tiene acceso. Por eso el filtro por documento lo aplica Radar, y conviene pedirlo con un consentimiento separado (se pueden ver las celdas sin las acciones). Hay que confirmar si Google lo clasifica como sensible o restringido, porque eso cambia la verificación que exige. |

`drive.metadata.readonly` no hace falta: el título sale de `spreadsheets.get` (`properties.title`) o del selector, y ese permiso expondría los metadatos de todo el Drive. Tampoco hace falta `spreadsheets.readonly` si `drive.file` alcanza para la Sheets API sobre los documentos elegidos (documentado por Google; hay que confirmarlo en la prueba).

### Qué falta para habilitarlo

1. Un documento de prueba sin datos reales, una cuenta autorizada por Juan y un proyecto de Google Cloud con la pantalla de consentimiento (sin claves en el repositorio).
2. El conector en el proceso principal: el selector para elegir documentos, el token guardado con `safeStorage`, consultas periódicas a `activity:query` y `spreadsheets.get`, y huecos cuando no haya conexión, permiso o cuota. Los mapeadores de este módulo ya resuelven la conversión.
3. Correr los casos de la matriz sobre el documento y cambiar cada fila de *supuesto* o *documentado* a *comprobado*, o corregirla.
4. Recién después: cambiar las banderas, actualizar el consentimiento del colaborador y el manual, y agregar pruebas con respuestas reales anonimizadas.

## Para habilitar el origen

1. Completar la tabla con la prueba real.
2. Implementar el lector que produzca lotes con este contrato.
3. Cambiar `GOOGLE_SHEETS_ENABLED` a `true` y agregar pruebas con lotes reales (sin datos de clientes).
4. Actualizar el consentimiento del colaborador y el manual con lo que efectivamente se registra.
