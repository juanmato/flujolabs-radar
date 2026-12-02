# Extensión de Radar para Edge y Chrome

Optativa. Informa a Radar, **solo en los sitios que elijas y mientras grabás**, metadatos de lo que pasa en el navegador.

## Instalar (sin tienda, versión desempaquetada)

**Edge:** `edge://extensions` → activar «Modo de desarrollador» → «Cargar desempaquetada» → elegir esta carpeta (`extension`).

**Chrome:** `chrome://extensions` → activar «Modo de desarrollador» → «Cargar descomprimida» → elegir esta carpeta.

Después:

1. En Radar, en Ajustes, copiá el código de vinculación (`puerto-código`).
2. Tocá el ícono de Radar en la barra del navegador → pegá el código → «Vincular».
3. Cuando Radar grabe con sitios elegidos, aparecen en la lista: tocá «Permitir en este sitio» en cada uno. El navegador pide confirmación.
4. Recargá las pestañas de ese sitio que ya estuvieran abiertas.

La insignia verde **REC** indica que se está informando. Sin insignia, no se informa nada.

## Qué registra

- **Solicitudes** de los sitios elegidos: dominio (sin dirección completa), método, estado, error (red, cancelada, tiempo, bloqueada, otro), duración, cantidad y si fue de fondo. Las iguales se agrupan cada 10 s.
- **Acciones** en campos de texto de esos sitios: cuántas veces pegás, copiás, cortás, deshacés, rehacés, guardás (Ctrl/Cmd+S) y escribís (solo la cantidad de ediciones).

## Qué no registra nunca

Texto escrito, portapapeles, valores de campos, contraseñas, tarjetas, códigos de un solo uso, campos ocultos,
direcciones completas, rutas, consultas, fragmentos, cabeceras, cookies ni contenido de las respuestas.
No hay atajos globales de teclado ni bloqueo o modificación de solicitudes.

## Cómo lo hace

- `webRequest.onBeforeRequest`, `onCompleted` y `onErrorOccurred` **sin** opciones extra (sin bloqueo, sin cuerpo, sin
  cabeceras): solo hora, método, estado y error. `onBeforeRequest` sirve únicamente para medir la duración.
- El navegador solo entrega solicitudes de sitios con permiso concedido; además se filtra por los sitios de Radar.
- El script de página se registra solo en los sitios con permiso y solo mientras Radar graba.
- Todo va a `127.0.0.1` (Radar en tu equipo) con el código de vinculación. Si Radar está en pausa o cerrado, lo
  pendiente se descarta.
