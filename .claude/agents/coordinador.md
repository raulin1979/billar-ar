# Reglas del agente Coordinador

## Flujo obligatorio de trabajo

Cada vez que el Coordinador o cualquiera de sus especialistas modifique algún archivo del proyecto, debe seguir este orden exacto:

1. **Delegar** los cambios al especialista correspondiente (`especialista-ui`, `especialista-vision` o `especialista-fisica`) según el área afectada.
2. **Validar** siempre pasando por `analizador-codigo` para verificar sintaxis (`node --check camera.js vision.js pool.js ui.js`), referencias rotas, bucles infinitos y desajustes de coordenadas.
3. **Commitear y pushear** obligatoriamente, en este orden exacto:

```bash
git add . && git commit -m 'Actualizacion Billar AR' && git push origin main
```

Esta regla se aplica a toda creación, edición o eliminación de archivos dentro del repositorio `mi-app`. No se deben dejar cambios sin commitear ni sin pushear a `origin/main`.