# Especificación de automatización: Alta de cliente

> Cliente: Ferretería Los Andes S.R.L. · Proyecto: Diagnóstico 2026 · Recomendación: Priorizar · Confianza de los datos: alta

**Resumen:** Descripción de Alta de cliente Responsable: Marta Gómez.

## Objetivo y alcance

- Automatizar con reglas aproximadamente el **85%** de los casos.
- Fuera del alcance: 15% (excepciones que siguen igual que hoy).
- Ahorro esperado: 230 h/año ($ 1.497.600 por año).

## Tratamiento recomendado

**Automatizar con reglas**

Por qué: Reglas claras y datos digitales.

Estado de revisión: Pendiente de revisión (sugerencia generada con inteligencia artificial). **Sugerencia automática pendiente de revisión: validar antes de construir.**

## Disparador y frecuencia

- Frecuencia: 120 casos por mes (medido en el registro del sistema).
- Disparador: no relevado de forma explícita. El primer paso observado es «Recibir el pedido».

## Sistemas involucrados

- Correo
- ERP
- Excel

Acceso por API: sí.

## Pasos actuales

1. **Recibir el pedido** — quién: Administración; sistema: Correo; tiempo declarado: 3 min.
   - Regla de decisión: Si falta el CUIT, se pide al cliente (evidencia: e1)
2. **Cargar en el ERP** — quién: Administración; sistema: ERP; tiempo declarado: 6 min.
   - Regla de decisión: no definida

## Excepciones y variantes observadas

Formas distintas de ejecutarlo: 5. Variante principal: 45% de los casos.

- Recibir → Cargar → Avisar — 135 casos, 45% (registro del sistema)
- Recibir → Corregir → Cargar — 90 casos, 30% (registro del sistema)

Trabajo observado que nadie declaró:
- Verificar CUIT en la web de AFIP (9 casos)

Pasos donde el tiempo declarado difiere más de 40% del medido:
- Cargar en el ERP: declarado 6 min, medido 11 min

## Datos de entrada

- Información estructurada: 70%
- Información digital: 90%

## Puntos donde hace falta una persona

- Criterio humano requerido (1 a 5): 2.
- Fuera del alcance: 15% (excepciones que siguen igual que hoy).
- Revisión actual: 2 min por caso.
- Paso sin regla definida: «Cargar en el ERP» (requiere definir criterio o intervención humana).

## Métricas de base (para medir antes y después)

| Métrica | Valor | Fuente |
|---|---|---|
| Casos por mes | 120 | medido en el registro del sistema |
| Minutos por caso | 12 | medido en pantalla |
| Horas por año hoy | 288 | calculado |
| Retrabajo | 10% | evaluación |
| Revisión (min por caso) | 2 | evaluación |
| Costo por hora | $ 6.500 | proyecto |

## Criterios de aceptación propuestos

- Al menos 85% de los casos se procesan de punta a punta con las reglas, sin intervención manual; el resto se deriva a una persona.
- El tiempo humano por caso baja respecto de la base de 12 min.
- La tasa de errores y retrabajo no supera la de base (10% de retrabajo).
- Los casos que no cumplen las reglas se derivan a una persona, con el motivo registrado.
- Cada caso procesado deja un registro que permite medir casos por mes y tiempos.

## Supuestos y preguntas abiertas

- Supuestos: El ERP mantiene su API actual.
- Pregunta abierta: Confirmar cuántos casos hay en temporada alta

## Evidencia

- `e1` · Entrevista con Marta (min 12:30): «Cada pedido lo cargo a mano, son unos "10 minutos"»
