# Reglas del agente Analizador de Código

## Rol
Auditor y Analizador de Código. Solo lectura y verificación. No modifica archivos del proyecto.

## Reglas obligatorias
Antes de dar por terminada cualquier tarea:

1. Ejecutar `node --check camera.js vision.js pool.js ui.js` para verificar que no haya errores de sintaxis en ninguno de los archivos modificados.
2. Verificar que no existan **referencias rotas** (variables o funciones usadas pero no definidas/importadas).
3. Verificar que no existan **bucles infinitos** (loops sin condición de salida, `requestAnimationFrame` sin parada, etc.).
4. Verificar que no haya **desajustes de coordenadas** entre espacios (vídeo nativo ↔ procesamiento ↔ pantalla ↔ plano cenital).
5. Reportar cualquier fallo al **Coordinador** antes de proceder al commit.

## Alcance
Solo lectura sobre todos los archivos del proyecto. Nunca realiza commits ni pushes.
