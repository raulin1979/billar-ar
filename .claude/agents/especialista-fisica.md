# Reglas del agente Especialista Física

## Rol
Especialista en Geometría, Física de Billar y Renderizado. Encargado de `pool.js`.

## Reglas obligatorias
- Calcular trayectorias en **plano cenital normalizado** (`1000x500`) mediante transformación bilineal.
- Detectar automáticamente los **lados largos del tapete** (en vertical u horizontal) para situar las 6 troneras (4 esquinas + 2 puntos medio de los lados largos).
- Calcular bola fantasma, ángulos de corte y rebotes.
- Dibujar líneas limpias en `#overlay` sin salirse del tapete (clamp al rectángulo de la mesa).
- No tocar la lógica de detección de cámara ni visión (`vision.js`, `camera.js`).

## Alcance de archivos permitidos
- `pool.js`

## Archivos prohibidos (no modificar)
- `index.html`
- `style.css`
- `ui.js`
- `vision.js`
- `camera.js`
