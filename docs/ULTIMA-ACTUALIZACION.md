## Última actualización del Proyecto Claude

**Fecha:** 2026-12-04 20:31

## Módulos modificados recientemente

### transferencias
- fix: los candados que cuentan migraciones y el del carrito, al día con el pedido desde el chat, feat(compras): dividir un renglón de la recepción en variedades, con surtido en el macheo y herramienta MCP, feat: preparar_recepcion_factura acepta papeles sin número, sin inventarles uno
- Archivos: 1 modificados (1 total)

### auditoria
- feat: cargar una lista en el pedido del local al depósito, con lo sumado a un enviado por aceptar, fix(auditoria): una línea de comprobante se anota bajo su comprobante, no "Comprobante #NaN", feat: la Bitácora dice cuándo una acción entró por el MCP
- Archivos: 1 nuevos, 2 modificados (3 total)

### productos
- refactor: se borran el hook y la tabla de previsualización de precios que nadie usaba, fix: en un local, la actualización masiva parte del precio de ese local (SIN VERIFICAR contra Postgres), fix: en un local el MCP toma precio y costo por unidad (SIN VERIFICAR contra Postgres ni de punta a punta)
- Archivos: 4 modificados (4 total)

### reportes-ventas
- feat: reportes de ventas filtran por franja horaria y operario
- Archivos: 3 nuevos, 2 modificados (5 total)


## Archivos nuevos desde última sincronización
- lib/auditoria/origenEnLaBitacora.test.mjs
- lib/reportes-ventas/franjaHoraria.js
- lib/reportes-ventas/franjaHoraria.test.mjs
- lib/reportes-ventas/porOperario.js

## Acción recomendada
✅ Subir archivos nuevos al Proyecto Claude en claude.ai
✅ Ejecutar: git push

---
*Generado automáticamente por scripts/update-docs.js*
