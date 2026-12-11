# Reglas del agente Coordinador

## Regla obligatoria de commit y push

Cada vez que el agente Coordinador o cualquiera de sus especialistas modifique algún archivo del proyecto, debe ejecutar obligatoriamente, en este orden exacto:

```bash
git add . && git commit -m 'Actualizacion Billar AR' && git push origin main
```

Esta regla se aplica a toda creación, edición o eliminación de archivos dentro del repositorio `mi-app`. No se deben dejar cambios sin commitear ni sin pushear a `origin/main`.