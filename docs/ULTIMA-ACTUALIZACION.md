## Última actualización del Proyecto Claude

**Fecha:** 2026-12-28 12:19

## Módulos modificados recientemente

### pos-ventas
- fix: la caja se abre y se cierra en $0 sin escribir ningún número, fix(pos): el historial del día se filtra por el cajero que vendió, no por la cuenta, fix: el historial del día filtrado por un medio suma solo lo pagado con ese medio
- Archivos: 5 nuevos, 15 modificados (20 total)

### categorias
- fix(categorias): el filtro de estado se abre con sus tres opciones
- Archivos: 1 nuevos, 1 modificados (2 total)

### productos
- fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir, fix(productos): eliminar un producto ya vendido dice por qué no se puede, fix(productos): importar y eliminar solo tocan lo de la ubicación del usuario
- Archivos: 7 modificados (7 total)

### proveedores
- fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir
- Archivos: 10 modificados (10 total)

### reportes-ventas
- refactor(reportes): el orden de los renglones va después del select, fix(pos): el historial dice lo que se cobró y corregir no acepta un cliente de otro local
- Archivos: 4 modificados (4 total)

### auditoria
- fix(compras): confirmar o marcar enviado no revive un pedido anulado
- Archivos: 1 modificados (1 total)

### stock
- refactor(stock): se borran las dos altas de producto desde stock, sin uso
- Archivos: 2 modificados (2 total)


## Archivos nuevos desde última sincronización
- app/modulos/pos-ventas/cajaEnCero.test.mjs
- components/pos-ventas/historialPorMedio.test.mjs
- lib/pos-ventas/cajeroDeVenta.js
- lib/pos-ventas/clienteDeLaCorreccion.js
- lib/pos-ventas/ventaParaTicket.js
- app/modulos/categorias/filtroEstado.test.mjs

## Acción recomendada
✅ Subir archivos nuevos al Proyecto Claude en claude.ai
✅ Ejecutar: git push

---
*Generado automáticamente por scripts/update-docs.js*
