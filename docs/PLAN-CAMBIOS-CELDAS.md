# Seguimiento de cambios por celda

## Resultado esperado

En el detalle de una tarea, el analista puede abrir un guardado y leer qué libro, hoja y direcciones cambiaron. Un pegado de cien celdas aparece como una operación desplegable. Registrar por defecto dirección y clase de cambio (alta, modificación, borrado o fórmula modificada). Los valores y fórmulas quedan fuera del archivo de captura.

## Primera entrega propuesta para Excel local

1. En modo Colaborador permitir elegir libros .xlsx y activar la medición para la sesión. Al iniciar o reanudar, leer una referencia en memoria por hoja y coordenada. Comparar tipo, valor literal y expresión de fórmula. Ignorar formato y resultados recalculados de fórmulas intactas.
2. Observar los guardados de cada libro seleccionado, incluyendo reemplazos atómicos. Esperar una versión legible y estable, procesar en orden y conservar la referencia anterior ante errores transitorios. Un hueco de observación debe quedar visible. Detener y descartar la referencia al pausar. Al reanudar tomar una referencia nueva.
3. Guardar un lote por versión observada con identificador estable, hora de observación, libro, hoja, direcciones y tipos de cambio. Diferenciar renombre de hoja, inserción de filas y otras operaciones estructurales cuando sean identificables. Si hay ambigüedad, indicar diferencia entre versiones sin atribuirla a una edición individual. El guardado mide el cambio neto y puede reunir ediciones de varias personas.
4. Extender Recording con lotes opcionales. Integrar en src/main/capture/store.ts, revisión y exportación .radarcap, y src/core/importCapture.ts. Validar estructura, límites y direcciones al importar, preservar capturas antiguas y deduplicar por grabación y lote. Los cambios son evidencia de un paso y no agregan minutos trabajados.
5. En la vista de tarea mostrar hoja y coordenadas en notación A1, con detalle por dirección. Permitir al colaborador excluir un lote antes de exportar.

Estado (2026-12-01): implementada en local, sin publicar. Lectura y comparación en `src/main/capture/xlsx.ts`, observación en `src/main/capture/cellWatch.ts`, contrato y validación en `src/shared/cells.ts`, importación en `src/core/importCapture.ts` (tabla `cell_change_batch`). Pruebas: `tests/capture/cells.test.ts`, `cellWatch.test.ts`, `collabCells.test.ts` y `tests/core/cellImport.test.ts`.

## Google Sheets

Preparar el mismo contrato de lote con el identificador del documento y de la hoja. Hacer una prueba con un documento autorizado para evaluar cobertura de edición individual, pegado, borrado y cambios hechos por integraciones. Distinguir una edición observada de una diferencia entre dos lecturas y mostrar el origen en el detalle. Documentar la cobertura comprobada antes de habilitar este origen.

Estado (2026-12-01): contrato y validación listos; origen deshabilitado hasta la prueba. Ver `CAMBIOS-CELDAS-GOOGLE.md`.

## Aceptación

En una hoja Pedidos editar B7, borrar C9, pegar D2:D4 y modificar una fórmula en E2. Guardar, importar y comprobar seis direcciones y sus clases. Reimportar sin duplicados. Probar un guardado sin cambios, cambios sólo de formato, pausa y reanudación, guardado por reemplazo, libro temporalmente ilegible y una captura antigua. Comprobar que el archivo exportado omite valores, fórmulas y rutas completas. Probar también editar y revertir antes de guardar (cero diferencias netas).
