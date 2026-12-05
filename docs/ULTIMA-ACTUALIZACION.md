## Última actualización del Proyecto Claude

**Fecha:** 2026-12-05 16:07

## Módulos modificados recientemente

### pos-ventas
- fix: descartar una venta en espera pregunta y no borra si el chat la cambió, feat: listar, consultar y editar ventas en espera desde el chat
- Archivos: 7 modificados (7 total)

### pos-transferencias
- fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite, fix: Quitar preparado frena Enviando y deja la línea como Volver a pendiente, refactor: borrar la ruta huérfana eliminarItem de pedidos al depósito
- Archivos: 7 modificados (7 total)

### auditoria
- fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite, feat: herramienta MCP registrar_pago_proveedor (Pagos a proveedores desde el chat), feat: herramienta MCP registrar_gasto (Finanzas → Gastos desde el chat)
- Archivos: 1 modificados (1 total)

### transferencias
- fix: confirmar lee la venta del remito por la transferencia, no con tx.venta, fix: confirmar el remito de una venta anulada frena como cancelar, fix: los censos de migraciones declaran la versión de la venta en espera
- Archivos: 2 modificados (2 total)

### proveedores
- fix: ningún camino que vuelve a conciliar una lista ata un surtido a una variedad, fix: la carga de listas por archivo respeta los surtidos del proveedor, feat: herramienta MCP procesar_lista_precios sobre el módulo de listas de proveedor
- Archivos: 1 nuevos, 5 modificados (6 total)


## Archivos nuevos desde última sincronización
- app/api/proveedores/listas/desde-datos/route.js

## Acción recomendada
✅ Subir archivos nuevos al Proyecto Claude en claude.ai
✅ Ejecutar: git push

---
*Generado automáticamente por scripts/update-docs.js*
