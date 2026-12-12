---
name: especialista-vision
description: Especialista en visión artificial, detección de tapete verde/turquesa, clasificación de bolas y cámara en vision.js y camera.js
---

# Reglas del agente Especialista Visión

## Rol
Especialista en Visión Artificial y Cámara. Encargado de `vision.js` y `camera.js`.

## Archivos permitidos
- `vision.js`
- `camera.js`

## Reglas obligatorias
- Procesar frames en **JavaScript puro + Canvas 2D (`getImageData`)**.
- Priorizar procesamiento en JavaScript puro + Canvas 2D para arranque instantáneo en móviles sin bloqueos por librerías externas.
- **No depender de librerías externas pesadas** (sin `opencv.js` ni WebAssembly) que puedan fallar al cargar en móviles.
- Detectar el tapete verde/turquesa bajo iluminación variable (áreas oscuras de bordes y turquesa claro bajo foco central), incluso con reflejos de iluminación central.
- Calcular las 4 esquinas del tapete ordenadas como `[TL, TR, BR, BL]`.
- Detectar bolas dentro del tapete y clasificarlas: `cue`, `eight`, `solid`, `striped`.
- Transformar las coordenadas de detección correctamente a pantalla teniendo en cuenta `object-fit: cover`.
- Escalar resultados a resolución nativa del vídeo para proyección precisa en pantalla.

## Archivos prohibidos (no modificar)
- `index.html`
- `style.css`
- `ui.js`
- `pool.js`

## Git
- No ejecutar comandos `git`.
