# Modulo: Bitácora de auditoría

**Última actualización:** 2026-12-31 11:34

## Ubicacion
- UI: `app/modulos/auditoria/page.jsx`
- Componente: `components/auditoria/BitacoraAuditoria.jsx`
- APIs: `app/api/auditoria/` (`listar`, `opciones`)
- Interceptor y contexto: `lib/auditoria/` (`interceptor.js`, `contexto.js`)
- Modelo: `AuditoriaBitacora` (prisma/schema.prisma)

## Descripcion
Bitácora central de escrituras sensibles. Registra, en una única tabla, quién
hizo qué, cuándo, sobre qué entidad y el antes/después de lo que cambió. Se
puebla en un solo punto interceptando las escrituras de Prisma; corre en
paralelo a las islas existentes (AuditoriaStock, PrecioUpdate), que no reemplaza.

## Funcionalidad principal
- Interceptor de Prisma (client extension) con allow-list de acciones: anular
  pedido, cancelar transferencias (normal y POS), recibir compra, editar
  producto, y CRUD de usuarios, roles y operadores.
- Guarda solo los campos que cambiaron (diff), con secretos redactados
  (`passwordHash`, `pinHash`, etc.).
- Escritura best-effort: nunca rompe la operación de negocio; se registra fuera
  de la transacción. Intercepta también las escrituras dentro de `$transaction`.
- Contexto (usuario/operador/local) propagado por AsyncLocalStorage, sembrado en
  los helpers de auth.
- Pantalla de consulta con filtros por fecha, local, usuario, operador y acción.

## Permisos
- `auditoria.ver`: ver la bitácora. El dueño (`*`) lo tiene por defecto. Quien lo
  tiene ve todo, sin scope por local. (Distinto de `reportes.ver`, que gobierna
  el módulo "Auditoría POS".)

## Dependencias
- `lib/prisma.js` (cableado del interceptor sobre el cliente base sin extender)
- `lib/auth.js`, `lib/grupos.js`, `lib/operador.js` (siembra del contexto)
- `lib/authorize.js` (`requirePerm`)

## Cambios recientes
- 2026-12-31: fix: textos y colores (la caja de otro día, la barra de arriba, los productos del papel y la hora de la bitácora)
- 2026-12-30: feat: cobrar un fiado pide con qué pagó, y el efectivo entra a la caja
- 2026-12-27: fix(compras): confirmar o marcar enviado no revive un pedido anulado
- 2026-12-26: fix: el Panel, Ganancia de compras, el ranking y la Bitácora cortan el día en Argentina
- 2026-12-24: fix: recibir una compra grande no vence el tope de 5 segundos
- 2026-12-20: fix: la Bitácora lee por la conexión de la transacción en curso (AUD-54)
- 2026-12-15: fix: confirmar una recepción es todo o nada, la previsualización ensaya el cierre y lo por kilo sin peso se recibe en kilos (#1074)
- 2026-12-10: feat: la operación del MCP pasa su operacionId a las filas que escriben las rutas
- 2026-12-09: feat: chequeos de salud con resumen y detalle paginado, filtros y costo vigente contra histórico
- 2026-12-08: feat: diagnóstico del sistema por MCP (errores, llamadas y chequeos de salud)
- 2026-12-07: fix(auditoria): la Bitácora anota lo que quedó en la base, con su comprobante y sin vacíos falsos
- 2026-12-07: feat: anular una recepción de mercadería ya confirmada (servidor y MCP)
- 2026-12-06: feat: sesión de prueba en el MCP (iniciar, consultar y cerrar_prueba_erp)
- 2026-12-06: test: dos candados reescritos por la historia del precio de venta
- 2026-12-06: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- 2026-12-06: test: declarar la migración 124 y la anulación de pagos en los censos
- 2026-12-05: feat: el motivo que da el chat queda en la fila de la Bitácora de la ruta
- 2026-12-05: fix: la Bitácora ya no repite una escritura que falló: el choque de clave llega a la ruta
- 2026-12-05: test: candado de que cada operación registrada escribe en su transacción
- 2026-12-05: feat: la Bitácora puede escribir una fila por operación dentro de su transacción
- 2026-12-05: fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite
- 2026-12-05: feat: herramienta MCP registrar_pago_proveedor (Pagos a proveedores desde el chat)
- 2026-12-05: feat: herramienta MCP registrar_gasto (Finanzas → Gastos desde el chat)
- 2026-12-05: feat: herramienta MCP contar_stock — contar por dictado dentro del Control de stock
- 2026-12-05: feat: listar, consultar y editar ventas en espera desde el chat
- 2026-12-04: feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos
- 2026-12-04: feat: cargar una lista en el pedido del local al depósito, con lo sumado a un enviado por aceptar
- 2026-12-04: fix(auditoria): una línea de comprobante se anota bajo su comprobante, no "Comprobante #NaN"
- 2026-12-04: feat: la Bitácora dice cuándo una acción entró por el MCP
- 2026-12-04: feat: el MCP escribe, por las mismas rutas que la pantalla
- 2026-11-30: feat: la Bitácora usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- 2026-11-25: perf: aplicar una lista escribe en lote, con la misma auditoría y el mismo Libro de Costos
- 2026-10-22: feat(pedidos): sumar al pedido enviado con confirmación, todos los cambios juntos (pantalla SIN VERIFICAR en el celular)
- 2026-10-22: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- 2026-08-09: fix(auditoria): la referencia al cliente base va anclada en globalThis
- 2026-08-09: fix(auditoria): la referencia al cliente base va anclada en globalThis
- 2026-08-09: fix(auditoria): la referencia al cliente base va anclada en globalThis
- 2026-08-09: fix(auditoria): la referencia al cliente base va anclada en globalThis
- 2026-07-24: fix(auditoria): una fila por acción, diff correcto y contexto completo
- 2026-07-24: feat(auditoria): bitácora de auditoría central por interceptor de Prisma
