## Última actualización del Proyecto Claude

**Fecha:** 2026-12-04 23:31

## Módulos modificados recientemente

### pos-ventas
- fix: el chip "En espera · N" se ve en el celular y se refresca solo, feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos
- Archivos: 9 nuevos, 2 modificados (11 total)

### transferencias
- fix: candados al día con la venta en espera, fix: los candados que cuentan migraciones y el del carrito, al día con el pedido desde el chat, feat(compras): dividir un renglón de la recepción en variedades, con surtido en el macheo y herramienta MCP
- Archivos: 1 modificados (1 total)

### auditoria
- feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos, feat: cargar una lista en el pedido del local al depósito, con lo sumado a un enviado por aceptar, fix(auditoria): una línea de comprobante se anota bajo su comprobante, no "Comprobante #NaN"
- Archivos: 1 nuevos, 2 modificados (3 total)

### productos
- refactor: se borran el hook y la tabla de previsualización de precios que nadie usaba, fix: en un local, la actualización masiva parte del precio de ese local (SIN VERIFICAR contra Postgres), fix: en un local el MCP toma precio y costo por unidad (SIN VERIFICAR contra Postgres ni de punta a punta)
- Archivos: 4 modificados (4 total)

### reportes-ventas
- feat: reportes de ventas filtran por franja horaria y operario
- Archivos: 3 nuevos, 2 modificados (5 total)


## Archivos nuevos desde última sincronización
- components/pos-ventas/HojaVentasEnEspera.jsx
- components/pos-ventas/chipVentasEnEspera.test.mjs
- components/pos-ventas/useVentasEnEspera.js
- lib/pos-ventas/ventaEnEspera.test.mjs
- app/api/pos-ventas/en-espera/[id]/retomar/route.js
- app/api/pos-ventas/en-espera/[id]/route.js
- app/api/pos-ventas/en-espera/route.js
- lib/pos-ventas/ventaEnEspera.js
- lib/pos-ventas/ventaEnEsperaServidor.js
- lib/auditoria/origenEnLaBitacora.test.mjs
- lib/reportes-ventas/franjaHoraria.js
- lib/reportes-ventas/franjaHoraria.test.mjs
- lib/reportes-ventas/porOperario.js

## Acción recomendada
✅ Subir archivos nuevos al Proyecto Claude en claude.ai
✅ Ejecutar: git push

---
*Generado automáticamente por scripts/update-docs.js*
