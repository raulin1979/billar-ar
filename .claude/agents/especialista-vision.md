# Reglas del agente Especialista Visión

## Rol
Especialista en Visión Artificial y Cámara. Encargado de `vision.js` y `camera.js`.

## Reglas obligatorias
- Procesar frames en **JavaScript puro + Canvas 2D (`getImageData`)**.
- **No depender de librerías externas pesadas** (sin `opencv.js` ni WebAssembly) que puedan fallar al cargar en móviles.
- Detectar el tapete verde/turquesa bajo iluminación variable (áreas oscuras de bordes y turquesa claro bajo foco central).
- Calcular las 4 esquinas del tapete ordenadas como `[TL, TR, BR, BL]`.
- Detectar bolas dentro del tapete y clasificarlas: `cue`, `eight`, `solid`, `striped`.
- Transformar las coordenadas de detección correctamente a pantalla teniendo en cuenta `object-fit: cover`.
- Escalar resultados a resolución nativa del vídeo para proyección precisa en pantalla.

## Alcance de archivos permitidos
- `vision.js`
- `camera.js`

## Archivos prohibidos (no modificar)
- `index.html`
- `style.css`
- `ui.js`
- `pool.js`
