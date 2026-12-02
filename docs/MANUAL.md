# Radar de Procesos — Manual

Radar de Procesos ayuda a una agencia a decidir **qué procesos de un cliente conviene automatizar**, con evidencia.
Une tres fuentes en un solo registro por cliente:

1. **Lo que cuenta la gente**: entrevistas, manuales y procedimientos.
2. **Lo que registran los sistemas**: exportaciones CSV o Excel del sistema de gestión, CRM, tickets o planillas.
3. **Lo que pasa en pantalla**: qué aplicaciones usa cada persona y cuánto tiempo activo le lleva cada tarea.

Con eso calcula un puntaje transparente por proceso (potencial, facilidad y ahorro anual), propone qué hacer con cada uno y genera el informe para el cliente.

La misma aplicación tiene dos modos:

| Modo | Quién lo usa | Para qué |
|---|---|---|
| **Analista** | La agencia | Armar el diagnóstico, puntuar y generar el informe |
| **Colaborador** | Empleados del cliente | Registrar, con su consentimiento, cómo hacen una tarea |

Todos los datos quedan en la computadora donde se usa. Nada se sube a ningún servidor, salvo que el analista active la IA (ver [Inteligencia artificial](#inteligencia-artificial-opcional)).

---

## 1. Instalación

Los instaladores están en la carpeta `dist/`. La aplicación no tiene firma digital paga, así que cada sistema muestra un aviso la primera vez. Es esperable.

### Windows 10 y 11

Hay dos formas; recomendamos la primera.

**Instalador (`RadarDeProcesos-1.0.0-windows-x64-setup.exe`)**
1. Doble clic en el archivo.
2. Si aparece *"Windows protegió su PC"*: **Más información → Ejecutar de todas formas** (la aplicación no tiene firma digital paga).
3. Seguí el asistente. Se instala solo para tu usuario, sin permisos de administrador, con accesos directos en el Escritorio y el menú Inicio.

**Zip (`RadarDeProcesos-1.0.0-windows-x64.zip`)**, para equipos donde no se pueden ejecutar instaladores:
1. Descomprimilo completo (clic derecho → *Extraer todo*).
2. Doble clic en **Instalar.cmd**, o ejecutá directamente `app\Radar de Procesos.exe` sin instalar.

Para desinstalar: *Configuración → Aplicaciones → Radar de Procesos*.

### macOS 13 (Ventura) o posterior

1. Abrí el `.dmg` que corresponda: `arm64` para Mac con chip Apple (M1 en adelante), `x64` para Mac con Intel.
2. Arrastrá *Radar de Procesos* a *Aplicaciones*.
3. La primera vez macOS la bloquea porque no tiene firma paga. Abrí *Ajustes del Sistema → Privacidad y seguridad*, bajá hasta el aviso sobre Radar de Procesos y elegí **Abrir igualmente**.
4. Si no aparece esa opción, abrí la app Terminal y ejecutá (te pide tu contraseña de la Mac solo si la app está en una carpeta protegida):

```bash
xattr -dr com.apple.quarantine "/Applications/Radar de Procesos.app"
```

### Linux (64 bits)

```bash
chmod +x RadarDeProcesos-1.0.0-linux-x86_64.AppImage
```

```bash
./RadarDeProcesos-1.0.0-linux-x86_64.AppImage
```

Si tu distribución no trae FUSE, usá el `.tar.gz`: descomprimilo y ejecutá `radar-de-procesos --no-sandbox`.
Para registrar la aplicación en primer plano hace falta una sesión X11 con `xdotool` instalado (`sudo apt install xdotool`). En Wayland no se puede detectar qué aplicación está en primer plano: la persona igual puede grabar pasos y tiempos. Si necesitás el uso de aplicaciones, pedile que instale ActivityWatch y que te mande su exportación; tené en cuenta que ese archivo, a diferencia de Radar, incluye los títulos de las ventanas (Radar los descarta al importarlo).

---

## 2. Recorrido rápido (10 minutos)

1. Abrí la aplicación y elegí **Soy analista**.
2. Tocá **Ver un ejemplo**. Se crea un diagnóstico ficticio de una distribuidora con las tres fuentes cargadas.
3. Recorré **Resumen**, **Procesos**, **Prioridades** e **Informe** para ver el resultado final.

---

## 3. Flujo de trabajo del analista

### Paso 1 — Crear el diagnóstico

**Nuevo diagnóstico**: nombre, cliente, moneda y costo por hora por defecto. Cada diagnóstico es un archivo independiente.

### Paso 2 — Cargar lo que cuenta la gente

En **Fuentes → Agregar entrevista o documento**, pegá el texto o cargá un archivo `.txt`, `.md`, `.docx` o `.pdf`.
La aplicación no transcribe audio: si grabaste la entrevista, transcribila antes con la herramienta que uses.

Después convertí ese texto en procesos, de una de dos maneras:

- **Con IA**: *Extraer procesos con IA* propone procesos, pasos, tiempos y citas textuales. Vos revisás, corregís y elegís qué guardar.
- **A mano**: creá el proceso en **Procesos** y cargá los pasos.

### Paso 3 — Cargar lo que registran los sistemas

Pedile al cliente una exportación donde **cada fila sea algo que pasó**. Columnas mínimas:

| Columna | Ejemplo |
|---|---|
| Número de caso | Nº de pedido, factura, ticket o cliente |
| Actividad | "Pedido cargado", "Factura emitida" |
| Fecha y hora | 03/11/2026 14:20 |
| Persona (opcional) | Usuario del sistema |
| Sistema (opcional) | Nombre de la aplicación |
| Duración en minutos (opcional) | 12 |

En **Fuentes → Importar registro de un sistema**, elegí el archivo, confirmá qué columna es cuál y a qué proceso corresponde.
De acá salen la **frecuencia real** (casos por mes) y las **formas distintas de hacer el proceso**.

### Paso 4 — Medir en pantalla con colaboradores

1. En **Fuentes → Kit para colaboradores**, guardá el archivo `.radarkit`.
2. Mandale a cada persona el instalador y ese archivo.
3. La persona graba sus tareas en modo Colaborador (ver [sección 4](#4-guía-para-colaboradores)) y te devuelve un archivo `.radarcap`.
4. En **Fuentes → Importar capturas de colaboradores**, elegí los archivos recibidos.

De acá sale el **tiempo activo real** por caso y por paso.
Si la persona escribe el mismo número de caso que figura en el registro del sistema, la aplicación une las dos fuentes sobre ese caso.

También podés importar una exportación de **ActivityWatch** (uso de aplicaciones a lo largo del día, sin asociar a procesos).

**Cambios en planillas de Excel.** Si el colaborador activó la medición de libros `.xlsx` en una grabación de tarea, la pestaña **Medición** del proceso muestra cada versión guardada: libro, hoja y celdas en notación A1 (por ejemplo `D2:D4`), con la clase de cambio (alta, modificación, borrado o fórmula modificada). Un pegado de muchas celdas aparece como un rango desplegable. También se reconocen hojas renombradas, agregadas o eliminadas y filas o columnas insertadas o eliminadas cuando la diferencia lo permite.

- Cada grupo es la **diferencia neta entre dos guardados**, no una edición individual: si varias personas tocaron el libro entre dos guardados, sus cambios aparecen juntos, y algo editado y deshecho antes de guardar no aparece.
- Se ignoran el formato y los resultados recalculados de fórmulas que no cambiaron.
- Un **hueco de observación** indica un rato en que el libro no se pudo leer (estaba guardándose, tenía contraseña, se movió); lo que cambió en ese rato se suma al grupo siguiente.
- Los cambios son evidencia del paso en que se guardaron: **no suman minutos** al proceso.
- El archivo nunca trae valores, fórmulas ni la carpeta del libro. Reimportar un archivo no duplica grupos.

**Recorrido observado (evidencia opcional).** Si el colaborador activó orígenes adicionales al empezar una grabación de tarea, la pestaña **Medición** muestra en orden lo que se anotó, con el paso, el caso y la aplicación en primer plano de ese momento:

- **Archivos de carpetas elegidas**: alta, modificación, guardado (el reemplazo por temporal que hace Excel se consolida en un solo guardado), renombre, movimiento entre carpetas y baja. Se ve el alias de la carpeta y la ruta dentro de ella, nunca la ruta completa ni el contenido. Restaurar un archivo de la papelera aparece como alta.
- **Programas**: los de la lista permitida que ya estaban abiertos al empezar, y los que se abren o cierran. Por ahora solo en Windows.
- **Imágenes** de una ventana que el colaborador eligió, tomadas solo cuando él las pidió (botón, o al marcar un paso si lo activó). Se despliegan desde la lista. No hay imágenes disparadas por clics: detectar clics en otras aplicaciones exige un gancho global del mouse, que Radar no usa.
- **Navegador** (con la extensión de Radar, en los sitios elegidos): acciones como pegar, copiar, deshacer, guardar y la cantidad de ediciones (sin texto), y solicitudes con dominio, método, estado, duración y error. Las solicitudes de fondo se agrupan. Que una solicitud aparezca cerca de un paso no prueba que ese paso la causó.
- Un **hueco** indica un rato en que un origen no estuvo disponible (carpeta inaccesible, extensión desconectada, ventana cerrada).
- La evidencia **no suma minutos**. Reimportar no la duplica; si el colaborador vuelve a mandar una grabación con eventos que antes había excluido, se suman.
- Google Drive tiene el contrato y pruebas con datos ficticios, pero está deshabilitado hasta probarlo con un documento autorizado (ver `docs/CAMBIOS-CELDAS-GOOGLE.md`).

### Paso 5 — Evaluar cada proceso

En cada proceso, pestaña **Evaluación**, respondé lo que las mediciones no ven: si sigue reglas claras, cuánto criterio humano requiere, qué parte de la información llega digital y estructurada, retrabajo, estabilidad, documentación y si los sistemas tienen integración.

La pestaña **Medición** muestra los dos hallazgos que más valor tienen para el cliente:

- **Contado vs. medido**: pasos donde el tiempo que dijeron difiere del observado.
- **Trabajo que nadie mencionó**: pasos que aparecen en los datos y no en la entrevista.

### Paso 6 — Priorizar

**Prioridades** ubica cada proceso según dos ejes y calcula el ahorro:

- **Potencial**: qué parte del trabajo se puede automatizar. Arranca en 100% y baja por información no estructurada, información no digital, variabilidad y criterio humano requerido.
- **Facilidad**: qué tan simple es construirlo. Baja por cantidad de sistemas, inestabilidad y falta de documentación; sube si hay integración disponible.
- **Horas por año hoy** = casos por mes × 12 × (minutos por caso × (1 + retrabajo) + minutos de revisión) ÷ 60. El retrabajo se suma solo cuando el tiempo por caso es **declarado**: si el tiempo está medido (pantalla o registro), ya incluye las repeticiones y no se vuelve a sumar. La revisión se suma siempre.
- **Frecuencia del registro**: casos ÷ días cubiertos × 30,4. Los días cubiertos son la unión de los períodos de cada archivo importado, cada uno de al menos 30 días, así que una exportación mensual con pocos casos no se infla y el hueco entre dos exportaciones no cuenta.
- Un proceso **sin evaluar** usa valores supuestos para potencial y facilidad, se marca *Sin evaluar* y no se recomienda *priorizar* hasta que alguien guarde la evaluación.
- **Horas recuperables** = potencial × horas por año. **Ahorro** = horas recuperables × costo por hora.

Cada número indica de dónde sale. Para la frecuencia se usa el registro del sistema y, si no hay, lo declarado. Para el tiempo se usa lo medido en pantalla, después el registro y por último lo declarado.

Los pesos y supuestos se editan en *Supuestos y pesos*. **Son un punto de partida: ajustalos con tus primeros diagnósticos.**

Recomendaciones posibles: *priorizar*, *revisar*, *diferir*, *en espera* (hay un cambio grande previsto) y *sin datos*.

### Paso 7 — Decidir qué hacer con cada proceso

En la pestaña **Recomendación** de cada proceso elegís el tratamiento:

| Tratamiento | Cuándo |
|---|---|
| Eliminar o simplificar | El paso no debería existir como está |
| Estandarizar primero | Cada persona lo hace distinto |
| Automatizar con reglas | Reglas claras y datos estructurados |
| Agente de IA con revisión humana | Hay que leer texto libre o decidir entre casos parecidos |
| Agente de IA autónomo | Igual, pero el error es barato y reversible |
| Asistir a la persona con IA | Requiere criterio o responsabilidad humana |
| Mantener manual | No conviene tocarlo por ahora |
| Falta información | Los datos no alcanzan |

Podés pedir una sugerencia **por reglas** (sin IA, instantánea) o **con IA**. Toda sugerencia queda *Pendiente de revisión* hasta que una persona la valide. El circuito es: Pendiente → Validado → Listo para automatizar.

### Paso 8 — Entregar

En **Informe**:

| Exportación | Para quién |
|---|---|
| Informe PDF o HTML | El dueño o gerente del cliente |
| Especificaciones Markdown (una por proceso) | Quien va a construir la automatización, sea una persona o un agente de IA |
| Ranking CSV | Para abrir en Excel |
| Registro completo OCEL 2.0 | Para analizar con herramientas de process mining |

Además, **Exportar copia** en la lista de diagnósticos guarda el archivo `.sqlite` completo, que podés abrir en otra computadora con **Importar diagnóstico**.

---

## 4. Guía para colaboradores

*Esta sección se le puede mandar tal cual a la persona que va a grabar.*

1. Instalá Radar de Procesos y elegí **Registrar mi trabajo**.
2. Leé qué se registra y qué no, y aceptá si estás de acuerdo.
3. Si te mandaron un archivo `.radarkit`, cargalo: trae la lista de procesos y pasos.
4. En **Privacidad y ajustes**, marcá las aplicaciones de trabajo. Las demás figuran como "Otra aplicación".
5. Cuando vayas a hacer la tarea: elegí el proceso, escribí el número de caso si lo tenés (pedido, factura, cliente) y tocá **Empezar a grabar**. Si trabajás con planillas de Excel, podés elegir los libros `.xlsx` y tildar **Medir los cambios de celdas en esta grabación** (es opcional y vale solo para esa grabación). Mientras esté en pausa no se mide.
   En **Más evidencia (opcional)** podés activar, solo para esa grabación: archivos de carpetas que elijas (con un alias), programas de tu lista que se abren o cierran (Windows), el navegador en los sitios que hayas elegido en **Privacidad y ajustes** (con la extensión instalada y vinculada) e imágenes de una ventana. Las imágenes piden una confirmación aparte.
6. Hacé la tarea como siempre. Podés marcar cada paso y anotar comentarios. La **ventana chica** queda a la vista sin molestar. Si activaste imágenes, tocá **Elegir ventana para imágenes**, elegí la ventana y escribí cómo querés que figure (su título real no se guarda); después usá **Tomar imagen** o **En 3 s**. Pausar, bloquear la computadora o cerrar Radar detiene todos los orígenes.
7. Tocá **Terminar y guardar**.
8. En **Mis grabaciones**, revisá lo grabado, borrá lo que no quieras enviar, elegí las grabaciones y tocá **Exportar**. En el detalle de una grabación podés destildar un grupo de cambios en planillas o cualquier evento de evidencia para que no viaje, ver cada imagen y borrarla de tu computadora. Mandá ese archivo `.radarcap` a quien te lo pidió.

**Extensión del navegador (opcional).** Está en la carpeta `extension/` del proyecto (ver su `LEEME.md`): en Edge o Chrome, activá el modo de desarrollador en la página de extensiones y cargala como extensión desempaquetada. En sus opciones pegá el código de vinculación que muestra Radar en **Privacidad y ajustes** y tocá **Permitir en este sitio** para cada sitio de la lista. Solo informa mientras grabás con el navegador activado; nunca lee lo que escribís, contraseñas, direcciones completas, cabeceras ni contenido.

**Qué se registra:** el nombre de la aplicación que tenés adelante, la hora de inicio y fin de cada tramo de uso y cuánto tiempo estás activo en él, cuántas veces cambia el portapapeles en cada tramo (solo la cantidad), el proceso y el caso que elegiste, y los pasos y notas que vos marques. Si medís planillas: el nombre del libro, el de cada hoja y qué celdas cambiaron entre dos guardados, con el tipo de cambio y la hora (nunca los valores, las fórmulas ni la carpeta). Si activás más evidencia: el alias de cada carpeta elegida y la ruta dentro de ella de los archivos que cambian; los programas de tu lista que se abren o cierran; las imágenes que pediste de la ventana elegida (viajan aparte de los datos y podés excluirlas); y en los sitios elegidos, acciones y solicitudes sin contenido. El archivo que mandás también lleva tu alias y el nombre del sistema operativo (Windows, macOS o Linux).

**Quién ve qué:** la agencia ve tus grabaciones con tu alias. El informe que recibe la empresa es por proceso y no identifica personas, aunque puede citar tus notas: no pongas nombres ni datos personales en ellas.

**Qué no se registra:** lo que escribís, el contenido o el título de las ventanas, imágenes que no pediste o de otras ventanas, lo que copiás, contraseñas, ni nada de carpetas, programas o sitios que no elegiste. Radar no usa ganchos globales de teclado o mouse ni intercepta el tráfico de red.

Solo se graba cuando vos lo iniciás. Podés pausar, ver todo, borrar todo y retirar tu consentimiento cuando quieras.

---

## Inteligencia artificial (opcional)

Todo funciona sin IA. Si querés usarla:

1. Conseguí una clave de API de Anthropic en `console.anthropic.com`.
2. En **Ajustes**, pegala y tocá **Probar conexión**. En macOS, si el sistema pregunta si Radar de Procesos puede usar el llavero (pasa sobre todo después de actualizar la aplicación), elegí **Permitir siempre**. Se guarda cifrada con el llavero del sistema. En Linux sin llavero queda sin cifrar en `settings.json`, legible solo por tu usuario; la pantalla de Ajustes te avisa cuál es el caso.
3. Elegí el modelo. El predeterminado es `claude-opus-5-5`; `claude-sonnet-5-5` y `claude-haiku-5-5` cuestan menos.
4. La primera vez que la uses en un diagnóstico, la aplicación te pide habilitar el envío de datos para ese diagnóstico.

**Qué se envía:** el texto de la entrevista o documento (al extraer procesos) o la ficha resumida de un proceso (al pedir una recomendación). Nunca se envían grabaciones crudas ni el registro completo.
El costo de las llamadas se factura en tu cuenta de Anthropic.

---

## Privacidad y aspectos legales

- Grabar la actividad de empleados requiere su **consentimiento informado**. La aplicación lo pide, pero el cliente debe además cumplir con su normativa laboral y de protección de datos (en Argentina, la Ley 25.326). Consultalo con un abogado antes del primer diagnóstico.
- La agencia ve las grabaciones con el alias de cada colaborador; el informe para la empresa es **por proceso y no identifica personas**. No uses las grabaciones para evaluar a nadie: se pierde la confianza y los datos dejan de servir.
- Las entrevistas y los registros de sistemas pueden contener datos personales de clientes del cliente. Pedí exportaciones sin datos sensibles cuando se pueda.

---

## Dónde están los datos

| Sistema | Carpeta |
|---|---|
| Windows | `%APPDATA%\Radar de Procesos` |
| macOS | `~/Library/Application Support/Radar de Procesos` |
| Linux | `~/.config/Radar de Procesos` |

Adentro: `projects/` (un archivo `.sqlite` por diagnóstico), `colaborador/` (grabaciones del modo colaborador) y `settings.json`.
Desde **Ajustes → Abrir carpeta** llegás directo. Para hacer una copia de seguridad, copiá la carpeta `projects`.

Cada diagnóstico es una base SQLite estándar con un esquema compatible con OCEL 2.0, más tablas de evidencia y pasos declarados. Se puede abrir con cualquier visor de SQLite o dárselo a un agente de IA para que lo consulte.

---

## Problemas frecuentes

| Problema | Qué hacer |
|---|---|
| El modo colaborador no detecta la aplicación en uso (Linux) | Instalá `xdotool` y usá una sesión X11. En Wayland se graban igual pasos y tiempos; para el uso de aplicaciones, ActivityWatch (su exportación incluye títulos de ventana) |
| Todo figura como "Otra aplicación" | Marcá las aplicaciones de trabajo en *Privacidad y ajustes* |
| Un proceso dice "sin datos" | Falta la frecuencia o el tiempo. La pestaña *Puntaje* indica qué cargar |
| Las fechas del registro quedan mal | En el asistente de importación, cambiá el orden día/mes |
| El PDF escaneado no trae texto | La aplicación no hace OCR. Convertilo a texto antes |
| La IA devuelve error de clave | Revisá la clave y el modelo en *Ajustes → Probar conexión* |
| La IA dice que la cuenta no tiene saldo | Cargá crédito en console.anthropic.com → Billing |
| "Diagnóstico de una versión más nueva" | Actualizá Radar de Procesos a la última versión |
| "El archivo del diagnóstico está dañado" | Importá una copia exportada con *Exportar copia* |
| Al cerrar la ventana pregunta por una grabación | Hay una grabación en curso: elegí seguir, pasar a ventana chica o pausar y cerrar |

---

## Para desarrolladores

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

```bash
npm run package
```

`npm run package` genera los instaladores en `dist/` desde macOS. En Windows o Linux, `npm run dist:win` y `npm run dist:linux` generan el instalador NSIS y el AppImage estándar con electron-builder. El flujo `.github/workflows/build.yml` compila los tres en GitHub Actions.

Estructura: `src/core` (registro, importadores, métricas, puntaje, informes; sin Electron), `src/main` (ventana, IA, captura), `src/renderer` (interfaz React), `src/shared` (tipos y contrato entre interfaz y motor).
