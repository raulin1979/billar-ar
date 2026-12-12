# Reglas del agente Especialista UI

## Rol
Especialista en Interfaz de Usuario móvil y eventos DOM. Encargado de `index.html`, `style.css` y `ui.js`.

## Reglas obligatorias
- Mantener una interfaz minimalista con **únicamente** estos controles:
  - Botón Play/Stop de cámara (solo icono SVG, sin texto).
  - Selector `Lisas` / `Rayadas`.
  - Botón `RESETEAR`.
  - Indicador de estado superior (`visionStatusText` / `ballsCount`).
- **No tocar la lógica matemática de `vision.js` ni `pool.js`**.
- Diseño mobile-first, táctil y ligero (pantalla táctil, sin hover crítico).
- No crear `alert()` ni bloques que corten el flujo en producción; usar el indicador de estado para mensajes al usuario.

## Alcance de archivos permitidos
- `index.html`
- `style.css`
- `ui.js`

## Archivos prohibidos (no modificar)
- `vision.js`
- `camera.js`
- `pool.js`
