## Última actualización del Proyecto Claude

**Fecha:** 2026-12-05 20:16

## Módulos modificados recientemente

### auditoria
- feat: el motivo que da el chat queda en la fila de la Bitácora de la ruta, fix: la Bitácora ya no repite una escritura que falló: el choque de clave llega a la ruta, test: candado de que cada operación registrada escribe en su transacción
- Archivos: 4 nuevos, 3 modificados (7 total)

### pos-transferencias
- feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora, fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite, fix: Quitar preparado frena Enviando y deja la línea como Volver a pendiente
- Archivos: 7 modificados (7 total)

### pos-ventas
- feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora, fix: descartar una venta en espera pregunta y no borra si el chat la cambió, feat: listar, consultar y editar ventas en espera desde el chat
- Archivos: 12 modificados (12 total)

### productos
- feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- Archivos: 1 modificados (1 total)

### proveedores
- feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora, fix: ningún camino que vuelve a conciliar una lista ata un surtido a una variedad, fix: la carga de listas por archivo respeta los surtidos del proveedor
- Archivos: 1 nuevos, 6 modificados (7 total)

### transferencias
- feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora, feat: la Bitácora puede escribir una fila por operación dentro de su transacción, fix: confirmar lee la venta del remito por la transferencia, no con tx.venta
- Archivos: 5 modificados (5 total)


## Archivos nuevos desde última sincronización
- lib/auditoria/motivoEnLaFila.test.mjs
- lib/auditoria/escrituraUnaSolaVez.test.mjs
- lib/auditoria/bitacoraCompleta.test.mjs
- lib/auditoria/camposDeBitacora.js
- app/api/proveedores/listas/desde-datos/route.js

## Acción recomendada
✅ Subir archivos nuevos al Proyecto Claude en claude.ai
✅ Ejecutar: git push

---
*Generado automáticamente por scripts/update-docs.js*
