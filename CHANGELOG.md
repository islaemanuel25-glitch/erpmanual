# Changelog

## [2027-01-01] - Actualización: pos-ventas, pos-transferencias, productos, auditoria, dashboard, proveedores, transferencias, stock

### Modificado
- **pos-ventas**: test: el chequeo de kilos sin papel no lista lo que la recepción ya toma en kilos
- **pos-ventas**: fix: la lista desplegable pegada al campo, los botones del POS en el celular y «Mercado Pago»
- **pos-ventas**: fix(pos): el Enter agrega solo de lo que está escrito
- **pos-ventas**: fix: el POS no dice "No se encontraron productos" al repetir la misma búsqueda
- **pos-ventas**: fix: «No se encontraron productos» solo cuando la búsqueda terminó
- **pos-ventas**: fix: las líneas de separación no salen como cajas
- **pos-ventas**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **pos-ventas**: fix(panel): los accesos no pisan su título, 5,5 con coma, y sin enlaces que no se abren
- **pos-ventas**: fix(pos-ventas): «Sin turno asignado» se lee en la barra, y no más «0 ventas $0» al entrar
- **pos-ventas**: fix: el fiado cobrado en efectivo se ve con su nombre en el retiro, el cierre y el detalle de la caja
- **pos-transferencias**: fix(pos): el Enter agrega solo de lo que está escrito
- **pos-transferencias**: fix: la transferencia sin pedido viene con el depósito donde estás
- **pos-transferencias**: fix(pos-transferencias): Usuario y Modo se leen, y la flecha dice a qué depósito
- **productos**: fix: editar la ficha no borra lo que el formulario no manda
- **productos**: fix: las líneas de separación no salen como cajas
- **productos**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **auditoria**: fix: textos y colores (la caja de otro día, la barra de arriba, los productos del papel y la hora de la bitácora)
- **dashboard**: fix: el Panel, con los bordes del tema, los movimientos en palabras y el día de cada venta
- **proveedores**: fix: las líneas de separación no salen como cajas
- **transferencias**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **transferencias**: fix(transferencias): Enviada, Recibida y Diferencia en la misma escala, y dicha
- **transferencias**: fix(kit): el número del filtro elegido usa el color de su texto
- **stock**: fix(kit): el número del filtro elegido usa el color de su texto


## [2026-12-31] - Actualización: productos, transferencias, pos-ventas, pos-transferencias, stock

### Modificado
- **productos**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **transferencias**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **transferencias**: fix(transferencias): Enviada, Recibida y Diferencia en la misma escala, y dicha
- **transferencias**: fix(kit): el número del filtro elegido usa el color de su texto
- **pos-ventas**: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- **pos-ventas**: fix(panel): los accesos no pisan su título, 5,5 con coma, y sin enlaces que no se abren
- **pos-ventas**: fix(pos-ventas): «Sin turno asignado» se lee en la barra, y no más «0 ventas $0» al entrar
- **pos-ventas**: fix: el fiado cobrado en efectivo se ve con su nombre en el retiro, el cierre y el detalle de la caja
- **pos-transferencias**: fix(pos-transferencias): Usuario y Modo se leen, y la flecha dice a qué depósito
- **stock**: fix(kit): el número del filtro elegido usa el color de su texto


## [2026-12-30] - Actualización: transferencias, grupos, productos, proveedores, stock

### Modificado
- **transferencias**: test: la migración de la regla del depósito queda declarada en los dos conteos
- **transferencias**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **grupos**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **productos**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **proveedores**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **stock**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito


## [2026-12-29] - Actualización: grupos, productos, proveedores, stock, transferencias

### Modificado
- **grupos**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **productos**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **proveedores**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **stock**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- **transferencias**: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito


## [2026-12-28] - Actualización: pos-ventas, categorias, productos, proveedores, reportes-ventas, auditoria, stock

### Modificado
- **pos-ventas**: fix: la caja se abre y se cierra en $0 sin escribir ningún número
- **pos-ventas**: fix(pos): el historial del día se filtra por el cajero que vendió, no por la cuenta
- **pos-ventas**: fix: el historial del día filtrado por un medio suma solo lo pagado con ese medio
- **pos-ventas**: fix(pos): el historial dice lo que se cobró y corregir no acepta un cliente de otro local
- **categorias**: fix(categorias): el filtro de estado se abre con sus tres opciones
- **productos**: fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir
- **productos**: fix(productos): eliminar un producto ya vendido dice por qué no se puede
- **productos**: fix(productos): importar y eliminar solo tocan lo de la ubicación del usuario
- **productos**: fix(productos): el Excel, su vuelta y subir al depósito respetan de quién es el producto
- **proveedores**: fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir
- **reportes-ventas**: refactor(reportes): el orden de los renglones va después del select
- **reportes-ventas**: fix(pos): el historial dice lo que se cobró y corregir no acepta un cliente de otro local
- **auditoria**: fix(compras): confirmar o marcar enviado no revive un pedido anulado
- **stock**: refactor(stock): se borran las dos altas de producto desde stock, sin uso


## [2026-12-27] - Actualización: stock, productos

### Modificado
- **stock**: refactor(stock): se borran las dos altas de producto desde stock, sin uso
- **productos**: fix(productos): el Excel, su vuelta y subir al depósito respetan de quién es el producto


## [2026-12-26] - Actualización: pos-ventas, proveedores

### Modificado
- **pos-ventas**: fix: reintentar "Al depósito" o "Retiro del dueño" no saca la plata dos veces
- **proveedores**: fix: aplicar una lista le pone a cada local el precio de su margen o su recargo


## [2026-12-25] - Actualización: proveedores

### Modificado
- **proveedores**: fix: aplicar una lista le pone a cada local el precio de su margen o su recargo


## [2026-12-24] - Actualización: transferencias

### Modificado
- **transferencias**: fix: confirmar una transferencia grande ya no vence el tope de 5 segundos


## [2026-12-23] - Actualización: proveedores

### Modificado
- **proveedores**: feat: un vínculo activo alcanza para reconocer el producto, esté o no el proveedor en la ficha


## [2026-12-22] - Actualización: 

### Modificado


## [2026-12-21] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix: el costo del renglón de venta lo pone el servidor, desde la ficha (AUD-56)


## [2026-12-20] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix: los puntos de una venta no se pierden si falla su escritura (AUD-42)


## [2026-12-19] - Actualización: stock, transferencias

### Modificado
- **stock**: fix(stock): un ajuste manual reintentado con la misma clave se aplica una sola vez (AUD-26)
- **transferencias**: fix(stock): un ajuste manual reintentado con la misma clave se aplica una sola vez (AUD-26)


## [2026-12-18] - Actualización: transferencias

### Modificado
- **transferencias**: feat: "no confirma la recepción" pasa a ser una opción del local, no su nombre


## [2026-12-17] - Actualización: transferencias

### Modificado
- **transferencias**: feat: editar y deshacer en qué factura el proveedor los renglones de una recepción preparada (MCP)


## [2026-12-16] - Actualización: proveedores

### Modificado
- **proveedores**: feat: editar y deshacer en qué factura el proveedor los renglones de una recepción preparada (MCP `editar_renglon_recepcion` y `deshacer_edicion_renglon_recepcion`, en dos pasos)
- **proveedores**: fix: el motor prueba la caja de varios bultos al leer en qué factura el proveedor (DAB #1104, café en cajas madre de 10 cajitas)


## [2026-12-15] - Actualización: productos, transferencias

### Modificado
- **productos**: feat: configuración operativa — una sola regla, la herramienta para cambiarla y el chequeo de los por kilo
- **productos**: fix: la configuración operativa la decide quien crea el producto — las reglas son las del formulario y nada más; crear_producto arma la ficha como el formulario; el chequeo pasa a renglones_con_kilos_sin_papel
- **transferencias**: fix: kilos de la recepción — la estimación por pieza no pisa a los kilos del papel (#1079), y la mozzarella 3749 por peso


## [2026-12-14] - Actualización: pos-transferencias, pos-ventas

### Modificado
- **pos-transferencias**: fix: el botón de enviar transferencia no sale dos veces ni queda trabado
- **pos-ventas**: fix: el id del cobro sobrevive a una recarga y a otra pestaña de la caja
- **pos-ventas**: fix: el servidor no escribe dos veces la misma venta (tickets #1880/#1881)


## [2026-12-13] - Actualización: transferencias, reportes-ventas

### Modificado
- **transferencias**: fix: el chat no puede dejar al POS sin conexiones a la base
- **reportes-ventas**: fix: medio de pago con su modalidad, períodos cortados al rango y "todos" como en Reportes
- **reportes-ventas**: feat: herramienta MCP analizar_ventas_por_medio_pago, de solo lectura
- **reportes-ventas**: refactor: sacar el alcance de local del reporte general a una pieza


## [2026-12-12] - Actualización: reportes-ventas

### Modificado
- **reportes-ventas**: feat: herramienta MCP analizar_ventas_por_medio_pago, de solo lectura
- **reportes-ventas**: refactor: sacar el alcance de local del reporte general a una pieza


## [2026-12-10] - Actualización: pos-transferencias, pos-ventas, proveedores, reportes-ventas, transferencias

### Modificado
- **pos-transferencias**: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- **pos-ventas**: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- **proveedores**: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- **reportes-ventas**: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- **transferencias**: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad


## [2026-12-09] - Actualización: transferencias, auditoria, pos-ventas, productos

### Modificado
- **transferencias**: fix: los candados de migraciones cuentan las dos del diagnóstico
- **auditoria**: feat: diagnóstico del sistema por MCP (errores, llamadas y chequeos de salud)
- **pos-ventas**: feat: el POS no vende productos inactivos
- **productos**: feat: unificar productos duplicados desde el MCP, y deshacerlo
- **productos**: feat: consultar_historial_producto, el historial completo de un producto por el MCP (solo lectura)
- **productos**: fix: deshacer_cambio_precio no acepta la operación de un cambio de presentación
- **productos**: feat: cambiar la presentación (factor del pack y unidad) de productos existentes


## [2026-12-08] - Actualización: proveedores, productos, pos-ventas, transferencias, auditoria

### Modificado
- **proveedores**: feat: herramientas MCP para consultar, corregir y deshacer códigos del proveedor
- **productos**: feat: herramienta MCP de solo lectura listar_productos_proveedor
- **productos**: fix: deshacer un cambio de precio no pisa los precios propios de los locales
- **pos-ventas**: feat: MCP con previsualizar_* de solo lectura, enlaces con la raíz pública y origen guardado en la caja
- **transferencias**: feat: MCP con previsualizar_* de solo lectura, enlaces con la raíz pública y origen guardado en la caja
- **transferencias**: fix: el local de un no administrador sale de la sesión, nunca de la cookie
- **transferencias**: feat: anular una recepción de mercadería ya confirmada (servidor y MCP)
- **transferencias**: feat: un solo final para el remito que no llegó (cancelar y recibir todo en 0)
- **auditoria**: fix(auditoria): la Bitácora anota lo que quedó en la base, con su comprobante y sin vacíos falsos
- **auditoria**: feat: anular una recepción de mercadería ya confirmada (servidor y MCP)


## [2026-12-07] - Actualización: transferencias, auditoria, productos, proveedores, pos-ventas

### Modificado
- **transferencias**: feat: un solo final para el remito que no llegó (cancelar y recibir todo en 0)
- **transferencias**: feat: revertir_prueba_erp, revertir una sesión de prueba del MCP con las anulaciones de cada módulo
- **transferencias**: feat: sesión de prueba en el MCP (iniciar, consultar y cerrar_prueba_erp)
- **transferencias**: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- **transferencias**: test: declarar la migración 124 y la anulación de pagos en los censos
- **auditoria**: feat: sesión de prueba en el MCP (iniciar, consultar y cerrar_prueba_erp)
- **auditoria**: test: dos candados reescritos por la historia del precio de venta
- **auditoria**: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- **auditoria**: test: declarar la migración 124 y la anulación de pagos en los censos
- **productos**: fix: deshacer un cambio de precio vuelve a heredar de la ficha donde heredaba
- **productos**: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- **proveedores**: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- **pos-ventas**: feat: anular un pago a proveedor, un gasto o un pago de gasto
- **pos-ventas**: fix: anular no se frena por puntos ya gastados, y la corrección ajusta contra lo vigente


## [2026-12-06] - Actualización: pos-ventas, reportes-ventas, transferencias, auditoria, pos-transferencias, productos, proveedores

### Modificado
- **pos-ventas**: fix: anular una venta revierte los puntos y avisa si Tesorería ya verificó la caja
- **pos-ventas**: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- **pos-ventas**: fix: descartar una venta en espera pregunta y no borra si el chat la cambió
- **pos-ventas**: feat: listar, consultar y editar ventas en espera desde el chat
- **reportes-ventas**: fix: anular una venta revierte los puntos y avisa si Tesorería ya verificó la caja
- **transferencias**: feat: herramientas MCP para anular con compensación (tanda 7)
- **transferencias**: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- **transferencias**: feat: la Bitácora puede escribir una fila por operación dentro de su transacción
- **transferencias**: fix: confirmar lee la venta del remito por la transferencia, no con tx.venta
- **transferencias**: fix: confirmar el remito de una venta anulada frena como cancelar
- **transferencias**: fix: los censos de migraciones declaran la versión de la venta en espera
- **auditoria**: feat: el motivo que da el chat queda en la fila de la Bitácora de la ruta
- **auditoria**: fix: la Bitácora ya no repite una escritura que falló: el choque de clave llega a la ruta
- **auditoria**: test: candado de que cada operación registrada escribe en su transacción
- **auditoria**: feat: la Bitácora puede escribir una fila por operación dentro de su transacción
- **auditoria**: fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite
- **auditoria**: feat: herramienta MCP registrar_pago_proveedor (Pagos a proveedores desde el chat)
- **auditoria**: feat: herramienta MCP registrar_gasto (Finanzas → Gastos desde el chat)
- **auditoria**: feat: herramienta MCP contar_stock — contar por dictado dentro del Control de stock
- **auditoria**: feat: listar, consultar y editar ventas en espera desde el chat
- **pos-transferencias**: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- **pos-transferencias**: fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite
- **pos-transferencias**: fix: Quitar preparado frena Enviando y deja la línea como Volver a pendiente
- **pos-transferencias**: refactor: borrar la ruta huérfana eliminarItem de pedidos al depósito
- **productos**: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- **proveedores**: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- **proveedores**: fix: ningún camino que vuelve a conciliar una lista ata un surtido a una variedad
- **proveedores**: fix: la carga de listas por archivo respeta los surtidos del proveedor
- **proveedores**: feat: herramienta MCP procesar_lista_precios sobre el módulo de listas de proveedor


## [2026-12-05] - Actualización: pos-ventas, transferencias, auditoria, productos, reportes-ventas

### Modificado
- **pos-ventas**: fix: el chip "En espera · N" se ve en el celular y se refresca solo
- **pos-ventas**: feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos
- **transferencias**: fix: candados al día con la venta en espera
- **transferencias**: fix: los candados que cuentan migraciones y el del carrito, al día con el pedido desde el chat
- **transferencias**: feat(compras): dividir un renglón de la recepción en variedades, con surtido en el macheo y herramienta MCP
- **transferencias**: feat: preparar_recepcion_factura acepta papeles sin número, sin inventarles uno
- **transferencias**: feat: la Bitácora dice cuándo una acción entró por el MCP
- **transferencias**: feat: el MCP escribe, por las mismas rutas que la pantalla
- **auditoria**: feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos
- **auditoria**: feat: cargar una lista en el pedido del local al depósito, con lo sumado a un enviado por aceptar
- **auditoria**: fix(auditoria): una línea de comprobante se anota bajo su comprobante, no "Comprobante #NaN"
- **auditoria**: feat: la Bitácora dice cuándo una acción entró por el MCP
- **auditoria**: feat: el MCP escribe, por las mismas rutas que la pantalla
- **productos**: refactor: se borran el hook y la tabla de previsualización de precios que nadie usaba
- **productos**: fix: en un local, la actualización masiva parte del precio de ese local (SIN VERIFICAR contra Postgres)
- **productos**: fix: en un local el MCP toma precio y costo por unidad (SIN VERIFICAR contra Postgres ni de punta a punta)
- **productos**: refactor: el armado del formulario de producto pasa a una función compartida
- **reportes-ventas**: feat: reportes de ventas filtran por franja horaria y operario


## [2026-12-04] - Actualización: transferencias, auditoria, reportes-ventas, productos

### Modificado
- **transferencias**: feat: el MCP escribe, por las mismas rutas que la pantalla
- **auditoria**: feat: el MCP escribe, por las mismas rutas que la pantalla
- **reportes-ventas**: feat: reportes de ventas filtran por franja horaria y operario
- **productos**: refactor: el armado del formulario de producto pasa a una función compartida


## [2026-12-03] - Actualización: reportes-ventas, stock, transferencias, proveedores, locales, pos-transferencias, pos-ventas, usuarios, productos

### Modificado
- **reportes-ventas**: feat: margen real por producto y selector de productos en el celular de Reportes
- **reportes-ventas**: fix: el título de sección mide 15 px en el celular
- **reportes-ventas**: fix: el resumen y el desglose del celular de Reportes, más chicos y con el signo pegado al rótulo
- **reportes-ventas**: feat: el celular de Reportes de ventas con el rediseño aprobado en Figma
- **reportes-ventas**: fix: el listado de Reportes de ventas filtra por forma de pago como el resumen
- **reportes-ventas**: feat: Reportes de ventas carga solo y al volver de una venta queda donde estaba
- **reportes-ventas**: feat: el retorno de Reportes de ventas lleva el chip del período
- **reportes-ventas**: fix: Reportes de ventas no repite el título "Ventas" en la tarjeta de filtros
- **reportes-ventas**: feat: Reportes de ventas en el celular usa las piezas del kit
- **reportes-ventas**: feat: título de sección y tarjeta de números pasan al kit
- **stock**: feat: campo de fecha suelto y navegador de período pasan al kit
- **stock**: feat: el kit suma insignia, botón ancho, cifra grande y encabezado de detalle
- **transferencias**: feat: campo de fecha suelto y navegador de período pasan al kit
- **transferencias**: feat: título de sección y tarjeta de números pasan al kit
- **transferencias**: feat: Recibir transferencia en tablet usa el filtro de estado estándar, con su número — SIN VERIFICAR EN PANTALLA
- **proveedores**: feat: el kit suma el estado vacío para listas (SunmiVacio)
- **proveedores**: feat: el historial de Listas de proveedor usa el filtro de estado estándar, con el número de cada estado — SIN VERIFICAR EN PANTALLA
- **locales**: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- **pos-transferencias**: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- **pos-ventas**: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- **usuarios**: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- **productos**: Revert "feat(kit): SunmiSection plegable y la forma "bloque" de la foto del producto"
- **productos**: Revert "feat: la ficha de producto (alta y edición) tiene su forma celular — SIN VERIFICAR EN PANTALLA"
- **productos**: feat: la ficha de producto (alta y edición) tiene su forma celular — SIN VERIFICAR EN PANTALLA
- **productos**: feat(kit): SunmiSection plegable y la forma "bloque" de la foto del producto


## [2026-12-02] - Actualización: proveedores, transferencias, reportes-ventas, pos-ventas, auditoria

### Modificado
- **finanzas**: feat: Gastos y Pagos a proveedores usan el filtro de estado estándar, con el número de cada estado — SIN VERIFICAR EN PANTALLA
- **proveedores**: feat: el historial de Listas de proveedor usa el filtro de estado estándar, con el número de cada estado — SIN VERIFICAR EN PANTALLA
- **transferencias**: feat: Recibir transferencia en tablet usa el filtro de estado estándar, con su número — SIN VERIFICAR EN PANTALLA
- **transferencias**: fix: «Otro» en la Cuenta de transferencias rechaza con 400 un día que no existe
- **transferencias**: feat: «Otro» funciona en la Cuenta de transferencias, y Finanzas vuelve a ofrecer «Ver transferencias» con un rango elegido — SIN VERIFICAR EN PANTALLA NI CONTRA LA BASE
- **transferencias**: feat: la lista de Transferencias en la compu usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **reportes-ventas**: feat: Reportes de ventas usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Balances usa el selector de fechas de Tesorería, también para el período a comparar — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Auditoría de productos usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **auditoria**: feat: la Bitácora usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA


## [2026-12-01] - Actualización: transferencias, reportes-ventas, pos-ventas, auditoria

### Modificado
- **transferencias**: feat: «Otro» funciona en la Cuenta de transferencias, y Finanzas vuelve a ofrecer «Ver transferencias» con un rango elegido — SIN VERIFICAR EN PANTALLA NI CONTRA LA BASE
- **transferencias**: feat: la lista de Transferencias en la compu usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **reportes-ventas**: feat: Reportes de ventas usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Balances usa el selector de fechas de Tesorería, también para el período a comparar — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Auditoría de productos usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **auditoria**: feat: la Bitácora usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA


## [2026-11-30] - Actualización: transferencias, reportes-ventas, pos-ventas, auditoria

### Modificado
- **transferencias**: feat: la lista de Transferencias en la compu usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **reportes-ventas**: feat: Reportes de ventas usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Balances usa el selector de fechas de Tesorería, también para el período a comparar — SIN VERIFICAR EN PANTALLA
- **pos-ventas**: feat: Auditoría de productos usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- **auditoria**: feat: la Bitácora usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA


## [2026-11-27] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: fix: una factura de hojas sin total ya no «no cierra» contra el subtotal de una hoja (Mauro #759)
- **compras-proveedor**: fix: al recibir se puede subir y bajar el costo, y viene marcado el más alto (Hellmanns 250G) — SIN VERIFICAR con los datos del caso

## [2026-11-26] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: feat: Pedidos pendientes en el celular, copia de Recibir mercadería — SIN VERIFICAR EN PANTALLA


## [2026-11-25] - Actualización: compras-proveedor, proveedores

### Modificado
- **proveedores**: fix: «Dejar como está» elegido ya no se sale de la tarjeta
- **proveedores**: perf: abrir una lista ya no pasa por el motor los renglones que no puede atar por nombre (2,3 s -> 0,4 s)
- **proveedores**: perf: aplicar una lista escribe en lote, con la misma auditoría y el mismo Libro de Costos (5,8 s -> 0,6 s)
- **proveedores**: perf: tocar una tarjeta trae esa tarjeta y no la lista entera (2,2 s -> 0,3 s) — SIN VERIFICAR en pantalla
- **proveedores**: feat: una tarjeta fuera de rango ofrece «Usar precio nuevo» y «Dejar como está» — SIN VERIFICAR en pantalla
- **proveedores**: fix: una lista leída con el lector propio del proveedor, sin decisión de columna, ya no tira la pantalla de la lista — SIN VERIFICAR en pantalla
- **proveedores**: fix: Listas nunca queda en pantalla negra: límite de error por tarjeta y del segmento, que ofrece recargar si el sistema se actualizó — SIN VERIFICAR la causa
- **compras-proveedor**: fix: si el papel cierra lo decide hoy la puerta sobre lo guardado, no el estado que quedó de la lectura vieja — SIN VERIFICAR en pantalla
- **compras-proveedor**: fix: una cantidad menor a 0,01 sin importe es un cambio, también en lo guardado y al recibir — SIN VERIFICAR en pantalla


## [2026-11-24] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: fix: los cambios de mercadería no suman ni bloquean el cierre, y un solo veredicto en pantalla — SIN VERIFICAR en pantalla


## [2026-11-19] - Actualización: productos, proveedores

### Modificado
- **productos**: feat: ningún alta se guarda sin ganancia, y si no se elige se propone la de la categoría — SIN VERIFICAR en pantalla
- **productos**: fix: el texto de un vínculo por texto ya no se muestra como código, y la corrección de la recepción respeta el código compartido — SIN VERIFICAR en pantalla
- **productos**: feat: las latas van por plancha entera y la pregunta del precio sigue al Factor pack en vivo — SIN VERIFICAR en pantalla
- **proveedores**: fix: el texto de un vínculo por texto ya no se muestra como código, y la corrección de la recepción respeta el código compartido — SIN VERIFICAR en pantalla
- **proveedores**: feat: las latas van por plancha entera y la pregunta del precio sigue al Factor pack en vivo — SIN VERIFICAR en pantalla


## [2026-11-18] - Actualización: productos, pos-ventas

### Modificado
- **productos**: feat: «Nuevo producto» desde el comprobante crea por kilo la bolsa de peso fijo — SIN VERIFICAR en pantalla
- **pos-ventas**: fix: el Enter del lector ya no abre el cobro en el POS — SIN VERIFICAR en pantalla


## [2026-11-17] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix: el Enter del lector ya no abre el cobro en el POS — SIN VERIFICAR en pantalla


## [2026-11-16] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix: el lector escribiendo en la cantidad del carrito no cambia la línea


## [2026-11-15] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: fix: agregar al pedido lo que vino en el papel ya no recarga Recibir pedido entera
- **compras-proveedor**: feat: lo que vino en el papel sin estar en el pedido entra desde Corregir
- **compras-proveedor**: fix: «Revisado y seguir» en un renglón fuera del pedido dice qué falta en vez de no hacer nada
- **compras-proveedor**: fix: Corregir abre con la única cantidad que cierra con el importe del papel

## [2026-11-14] - Actualización: pos-ventas, transferencias, stock

### Modificado
- **pos-ventas**: fix: el lector escribiendo en la cantidad del carrito no cambia la línea
- **transferencias**: refactor: las 8 cuentas de unidades que quedaban a mano piden a la pieza única — SIN VERIFICAR en pantalla
- **transferencias**: fix: un papel sin total no se da por verificado, lo lee el lector grande y se dice cuántos productos se leyeron — SIN VERIFICAR en pantalla
- **stock**: refactor: las 8 cuentas de unidades que quedaban a mano piden a la pieza única — SIN VERIFICAR en pantalla


## [2026-11-11] - Actualización: transferencias

### Modificado
- **transferencias**: fix: un papel sin total no se da por verificado, lo lee el lector grande y se dice cuántos productos se leyeron — SIN VERIFICAR en pantalla


## [2026-11-10] - Actualización: 

### Modificado


## [2026-11-09] - Actualización: productos, transferencias

### Modificado
- **productos**: fix: la recepción lee el fiambre por pieza en piezas y escribe el kilo; se va el freno de los 64 productos — SIN VERIFICAR en pantalla
- **transferencias**: feat: la IA propone producto y pack en los renglones dudosos de la recepción, y los números la verifican — SIN VERIFICAR en pantalla ni con la IA real


## [2026-11-07] - Actualización: productos, proveedores

### Modificado
- **productos**: feat: la pregunta "caja o unidad" del alta con el diseño de Emanuel, y SunmiOpcionElegible en el kit — SIN VERIFICAR en pantalla
- **productos**: feat: el alta desde la lista trae el costo y pregunta si el precio es por la caja o por unidad — SIN VERIFICAR en pantalla
- **proveedores**: feat: el alta desde la lista trae el costo y pregunta si el precio es por la caja o por unidad — SIN VERIFICAR en pantalla
- **proveedores**: fix: una lista sin columna de código se lee con producto, cantidad y precio separados, y nunca toma el precio como código — SIN VERIFICAR en pantalla


## [2026-11-06] - Actualización: proveedores, transferencias, productos, pos-ventas, pos-transferencias, stock

### Modificado
- **proveedores**: fix: una lista sin columna de código se lee con producto, cantidad y precio separados, y nunca toma el precio como código — SIN VERIFICAR en pantalla
- **proveedores**: fix: la lista de precios ve lo que la recepción ya vinculó por nombre, y «Tus productos» muestra solo lo que la lista trae — SIN VERIFICAR en pantalla
- **proveedores**: feat: regla única de unidades, tanda 5 — aplicar, confirmar la presentación y Arcor usan la pieza
- **transferencias**: fix: la lista de precios ve lo que la recepción ya vinculó por nombre, y «Tus productos» muestra solo lo que la lista trae — SIN VERIFICAR en pantalla
- **productos**: refactor: combos, stock valorizado y cantidad en pedido cuentan con la pieza única (regla de unidades, tanda 15)
- **pos-ventas**: refactor: el buscador y la corrección del POS cuentan con la pieza única (regla de unidades, tanda 14)
- **pos-ventas**: refactor: pedidos y pos-transferencias cuentan con la pieza única (regla de unidades, tanda 9)
- **pos-ventas**: refactor: el POS de venta divide con la pieza única (regla de unidades, tanda 8)
- **pos-transferencias**: fix: preparados lee el bulto con la pieza única; el maní 1881 deja de partirse (regla de unidades, tanda 10)
- **pos-transferencias**: refactor: pedidos y pos-transferencias cuentan con la pieza única (regla de unidades, tanda 9)
- **pos-transferencias**: fix: stock lee el peso fijo con la pieza única (regla de unidades, tanda 7)
- **stock**: feat: regla única de unidades, tanda 6 — stock divide con la pieza y el conversor de cantidades entra a ella


## [2026-11-05] - Actualización: proveedores, productos, pos-ventas, transferencias, stock, pos-transferencias

### Modificado
- **proveedores**: feat: listas — paquete «Sin producto en tu catálogo»: vincular o crear desde la lista
- **proveedores**: feat: listas — con la caja cargada, el pack de la lista se pregunta también cuando nada cae en el rango
- **proveedores**: fix: listas — el precio de un pack de la lista contra la caja del catálogo (SIN VERIFICAR en pantalla)
- **productos**: feat: la ficha activa el tercer nivel de empaque ("+ Se vende más chico")
- **productos**: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- **productos**: feat: el ajuste, los límites y el conteo aceptan unidades + sueltos y el control valoriza al costo del suelto
- **productos**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **pos-ventas**: feat: los componentes de combo congelan su N (migración aditiva)
- **pos-ventas**: feat: tercer nivel de empaque, tanda 8 — el suelto como un resultado más del POS
- **pos-ventas**: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- **pos-ventas**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **transferencias**: feat: los componentes de combo congelan su N (migración aditiva)
- **transferencias**: feat: el producto puede nombrar su bulto (columna nula, aditiva)
- **transferencias**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **stock**: feat: tercer nivel de empaque, tanda 8 — el suelto como un resultado más del POS
- **stock**: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- **stock**: feat: el ajuste, los límites y el conteo aceptan unidades + sueltos y el control valoriza al costo del suelto
- **pos-transferencias**: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- **pos-transferencias**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)


## [2026-11-04] - Actualización: pos-transferencias, transferencias, productos, pos-ventas

### Modificado
- **pos-transferencias**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **transferencias**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **productos**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- **pos-ventas**: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)


## [2026-11-03] - Actualización: transferencias

### Modificado
- **transferencias**: fix: las correcciones de precios del 30/10 vuelven a su regla


## [2026-11-02] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: fix: la percepción del pie que el lector copió y no repartió va al costo (remito de OLIMAR que no cerraba por $34.839,56); lo ya subido se reprocesa al abrir el pedido y la receta sin percepción queda propuesta


## [2026-11-01] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: refactor: borrar los turnos y cierres viejos; /modulos/turnos-y-cierres queda como el único lugar


## [2026-10-31] - Actualización: transferencias

### Modificado
- **transferencias**: fix(transferencias): el valor de una línea ya no cambia al editar la presentación del producto — SIN VERIFICAR contra Postgres


## [2026-10-30] - Actualización: productos, pos-ventas, stock, transferencias

### Modificado
- **productos**: fix(recepcion): el alta desde el papel viene en Pack con el costo del bulto, y muestra el código del proveedor
- **productos**: feat(recepcion): «Crear producto» desde la hoja cuando el renglón no existe en el catálogo
- **productos**: fix(productos): con Inactivos o Todos, el buscador encuentra también los inactivos y los sin alta
- **productos**: fix(productos): el buscador del catálogo busca como la caja
- **productos**: feat(stock-locales): filtros con la pieza del Control de stock, más En negativo y Stock alto (vista SIN VERIFICAR en pantalla)
- **pos-ventas**: fix(productos): el buscador del catálogo busca como la caja
- **stock**: feat(stock-locales): filtros con la pieza del Control de stock, más En negativo y Stock alto (vista SIN VERIFICAR en pantalla)
- **stock**: feat(control-stock): filtro "Stock alto" con máximos por categoría y ubicación (vista SIN VERIFICAR en pantalla)
- **stock**: feat(control-stock): filtro "En negativo" en un carrusel de a cuatro (alto de la página 2 SIN VERIFICAR)
- **transferencias**: feat(control-stock): filtro "Stock alto" con máximos por categoría y ubicación (vista SIN VERIFICAR en pantalla)


## [2026-10-29] - Actualización: stock, pos-ventas, pos-transferencias, transferencias

### Modificado
- **stock**: feat(control-stock): filtro "En negativo" en un carrusel de a cuatro (alto de la página 2 SIN VERIFICAR)
- **pos-ventas**: fix(pos-ventas): consumo del personal en dos renglones y con kilo decimal (descuento SIN VERIFICAR en Postgres)
- **pos-transferencias**: feat(pedidos): preparar un pedido del depósito en la computadora, desde 768 px
- **pos-transferencias**: feat(pedidos): un «solo por bulto» de bulto 1 sale aunque se haya preparado por unidad
- **pos-transferencias**: fix(pedidos): enviar nombra el producto que no se puede enviar, en vez de «Error interno al enviar POS» — pedido #19
- **pos-transferencias**: fix(pedidos): «No hay» baja a la fila de Corregir, a la derecha, y el nombre recupera su ancho
- **pos-transferencias**: feat(pedidos): los dos depósitos de la empresa arman el mismo pedido, y cada renglón sale del stock del que lo resolvió
- **pos-transferencias**: feat(pedidos): «No hay» en la preparación del celular, para lo pedido que no está
- **pos-transferencias**: feat(pedidos): el depósito carga en kilos los productos por peso al preparar en el celular
- **pos-transferencias**: feat(pedidos): volver a pendiente un renglón ya preparado en el celular
- **transferencias**: feat(pedidos): los dos depósitos de la empresa arman el mismo pedido, y cada renglón sale del stock del que lo resolvió
- **transferencias**: feat(pedidos): el depósito carga en kilos los productos por peso al preparar en el celular
- **transferencias**: fix(comprobantes): el lector interpretado pide los importes del pie, y un costo repartido por encima del importe prueba que el papel trae impuestos — Arcor #362


## [2026-10-28] - Actualización: stock

### Modificado
- **stock**: revert: se saca la lectura con cámara del Control de stock — vuelve a 78c98a2
- **stock**: fix(escaner): la cámara lee — zxing en todos los equipos, con el .wasm servido desde el sitio
- **stock**: feat(stock): leer el código de barras con la cámara en Control de stock


## [2026-10-27] - Actualización: stock

### Modificado
- **stock**: revert: se saca la lectura con cámara del Control de stock — vuelve a 78c98a2
- **stock**: fix(escaner): la cámara lee — zxing en todos los equipos, con el .wasm servido desde el sitio
- **stock**: feat(stock): leer el código de barras con la cámara en Control de stock


## [2026-10-26] - Actualización: transferencias

### Modificado
- **transferencias**: feat: salida a mano en Corregir — cantidad, importe y «No vino» (SIN VERIFICAR en pantalla)
- **transferencias**: fix(compras): un papel leído corrido una fila se detecta con el pedido y se acomoda solo; el % del papel baja en rojo
- **transferencias**: feat(compras): recibir lo que llega sin ningún papel — SIN VERIFICAR en pantalla


## [2026-10-25] - Actualización: transferencias

### Modificado
- **transferencias**: feat(transferencias): detalle recibido en el teléfono con filtros y tarjeta de alto fijo — SIN VERIFICAR en pantalla


## [2026-10-24] - Actualización: proveedores, transferencias, turnos-y-cierres

### Modificado
- **turnos-y-cierres**: feat(turnos): "Turnos y cierres" y "(anterior)" solo
  para dueño y admin, con el permiso nuevo `posventas.turnos.ver` (menú,
  pantallas y rutas; migración `20261024120000`). La anterior no se borra.
- **proveedores**: refactor(listas): borrar las tres rutas que quedaron sin pantalla
- **proveedores**: feat(listas): la revisión de una lista es una sola pantalla que arranca de tus productos (pantalla SIN VERIFICAR en navegador)
- **transferencias**: feat(listas): la revisión de una lista es una sola pantalla que arranca de tus productos (pantalla SIN VERIFICAR en navegador)


## [2026-10-23] - Actualización: pos-transferencias, transferencias, stock, auditoria, productos

### Modificado
- **pos-transferencias**: fix(deposito): lo que pidió el local se resalta igual que lo enviado en la recepción
- **pos-transferencias**: feat(deposito): preparar un pedido de local en el celular, como se recibe
- **pos-transferencias**: feat(deposito): Pedidos de locales, la entrada del depósito en el celular
- **pos-transferencias**: feat(deposito): cada línea de un pedido guarda cuándo la decidió el depósito
- **pos-transferencias**: feat(pedidos): el local no cancela un pedido que el depósito ya empezó (pantalla SIN VERIFICAR en el celular)
- **pos-transferencias**: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- **transferencias**: fix(deposito): lo que pidió el local se resalta igual que lo enviado en la recepción
- **transferencias**: feat(deposito): preparar un pedido de local en el celular, como se recibe
- **transferencias**: feat(deposito): cada línea de un pedido guarda cuándo la decidió el depósito
- **transferencias**: fix: control de stock — cada conteo corrige el stock al aceptarlo, contra el stock vivo, y la reconstrucción de los conteos ya hechos (pantalla SIN VERIFICAR en navegador)
- **transferencias**: fix(kit): el pie de SunmiPantallaDeTrabajo queda clavado abajo de la pantalla, con su lugar reservado medido (SIN VERIFICAR en navegador)
- **transferencias**: fix(comprobantes): una factura cuya letra no se leyó no se propone como receta "sin factura" (SIN VERIFICAR contra el modelo real)
- **stock**: fix: tarjeta de stock — "Sin mín/máx", o solo el límite que existe, en vez de "mín Sin ajustar · máx Sin ajustar" (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: control de stock — el recuadro de la revisión carga siempre y los errores del listado dicen su motivo (causa en producción SIN CONFIRMAR; pantalla SIN VERIFICAR en navegador)
- **stock**: fix: control de stock — cada conteo corrige el stock al aceptarlo, contra el stock vivo, y la reconstrucción de los conteos ya hechos (pantalla SIN VERIFICAR en navegador)
- **auditoria**: feat(pedidos): sumar al pedido enviado con confirmación, todos los cambios juntos (pantalla SIN VERIFICAR en el celular)
- **auditoria**: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- **productos**: feat(pedidos): la foto del producto a la izquierda de cada tarjeta, con la inicial si no hay (pantalla SIN VERIFICAR en navegador)


## [2026-10-22] - Actualización: auditoria, pos-transferencias, productos, transferencias

### Modificado
- **auditoria**: feat(pedidos): sumar al pedido enviado con confirmación, todos los cambios juntos (pantalla SIN VERIFICAR en el celular)
- **auditoria**: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- **pos-transferencias**: feat(pedidos): el local no cancela un pedido que el depósito ya empezó (pantalla SIN VERIFICAR en el celular)
- **pos-transferencias**: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- **productos**: feat(pedidos): la foto del producto a la izquierda de cada tarjeta, con la inicial si no hay (pantalla SIN VERIFICAR en navegador)
- **transferencias**: fix(kit): el pie de SunmiPantallaDeTrabajo queda clavado abajo de la pantalla, con su lugar reservado medido (SIN VERIFICAR en navegador)
- **transferencias**: fix(comprobantes): una factura cuya letra no se leyó no se propone como receta "sin factura" (SIN VERIFICAR contra el modelo real)


## [2026-10-21] - Actualización: stock, transferencias, reportes-ventas, pos-ventas

### Modificado
- **stock**: fix: diferencias del control — Faltante y Sobrante en su renglón, y la cabecera del control en vez del segundo título (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: control de stock — terminar pregunta qué hacer con lo no contado, y "Terminar control" va en la cabecera (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: tarjeta de stock — el desglose en dos renglones y el recuadro que no desborda (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: control de stock — lo contado sale del chip, un código muestra solo ese producto y el texto se busca como en la caja (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: control de stock — "Está bien" queda guardado, botón Aceptar y el rótulo de sin contar (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: control de stock — la tarjeta lee la fila del local, revisión que corrige el stock y campos grandes (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: control de stock con el listado de Stock y el informe de diferencias (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: Control de stock es la pantalla de Stock con un campo "Contado" por tarjeta (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: Control de stock — con PIN se cuenta pero no se empieza ni termina, el encargado gestiona, y terminar pide confirmación (pantalla SIN VERIFICAR en navegador)
- **stock**: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- **stock**: fix: Stock encuentra por el código propio del local con el buscador de la caja
- **transferencias**: fix: diferencias del control — Faltante y Sobrante en su renglón, y la cabecera del control en vez del segundo título (pantalla SIN VERIFICAR en navegador)
- **transferencias**: feat: control de stock — terminar pregunta qué hacer con lo no contado, y "Terminar control" va en la cabecera (pantalla SIN VERIFICAR en navegador)
- **transferencias**: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- **transferencias**: feat: control de stock con el listado de Stock y el informe de diferencias (pantalla SIN VERIFICAR en navegador)
- **transferencias**: fix: Control de stock — con PIN se cuenta pero no se empieza ni termina, el encargado gestiona, y terminar pide confirmación (pantalla SIN VERIFICAR en navegador)
- **transferencias**: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- **reportes-ventas**: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- **pos-ventas**: feat: control de stock — lo contado sale del chip, un código muestra solo ese producto y el texto se busca como en la caja (pantalla SIN VERIFICAR en navegador)
- **pos-ventas**: feat: Control de stock es la pantalla de Stock con un campo "Contado" por tarjeta (pantalla SIN VERIFICAR en navegador)
- **pos-ventas**: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- **pos-ventas**: fix: Stock encuentra por el código propio del local con el buscador de la caja


## [2026-10-20] - Actualización: pos-ventas, stock, transferencias, usuarios

### Modificado
- **pos-ventas**: fix: Stock encuentra por el código propio del local con el buscador de la caja
- **pos-ventas**: feat: Finanzas → Sueldos, sección propia con pagos atados a empleados del local (pantalla SIN VERIFICAR en navegador)
- **pos-ventas**: fix: el horario del turno operativo no corta la venta; se saca el bloqueo por fin de turno
- **pos-ventas**: feat: sesión de PIN sin vencimiento por reloj y cierre de caja al terminar el turno
- **pos-ventas**: fix: cerrar la caja cierra la sesión de PIN del operador en todos los dispositivos
- **stock**: fix: Stock encuentra por el código propio del local con el buscador de la caja
- **transferencias**: feat: Finanzas → Sueldos, sección propia con pagos atados a empleados del local (pantalla SIN VERIFICAR en navegador)
- **transferencias**: fix: el horario del turno operativo no corta la venta; se saca el bloqueo por fin de turno
- **transferencias**: feat: la sesión de la cuenta no vence por reloj; la valida el servidor en cada pedido
- **transferencias**: fix: cerrar la caja cierra la sesión de PIN del operador en todos los dispositivos
- **usuarios**: feat: la sesión de la cuenta no vence por reloj; la valida el servidor en cada pedido


## [2026-10-19] - Actualización: proveedores, transferencias, productos

### Modificado
- **proveedores**: fix: el dueño de un local elimina sus proveedores y lleva sus listas de precios
- **proveedores**: fix: el dueño de un local crea y edita sus propios proveedores
- **transferencias**: fix: el dueño de un local elimina sus proveedores y lleva sus listas de precios
- **transferencias**: test: declarar la migración 69 (permisos de proveedores del dueño) en los contadores y en las pendientes de deploy
- **productos**: fix: el dueño de un local crea y edita sus propios proveedores


## [2026-10-18] - Actualización: proveedores, productos, transferencias, pos-ventas, dashboard, stock

### Modificado
- **proveedores**: fix: el dueño de un local crea y edita sus propios proveedores
- **productos**: fix: el dueño de un local crea y edita sus propios proveedores
- **transferencias**: fix: el ticket de una transferencia nacida de una venta imprime las líneas de la venta
- **transferencias**: test: declarar la migración 68 (permiso ventas.ver_dia) en los contadores y en las pendientes de deploy
- **pos-ventas**: fix: el ticket de una transferencia nacida de una venta imprime las líneas de la venta
- **dashboard**: fix: con un operador activo por PIN, el Panel deja de mostrar el total del día y Finanzas
- **stock**: fix: con un operador activo por PIN, el Panel deja de mostrar el total del día y Finanzas


## [2026-10-17] - Actualización: transferencias, dashboard, stock

### Modificado
- **transferencias**: test: declarar la migración 68 (permiso ventas.ver_dia) en los contadores y en las pendientes de deploy
- **dashboard**: fix: con un operador activo por PIN, el Panel deja de mostrar el total del día y Finanzas
- **stock**: fix: con un operador activo por PIN, el Panel deja de mostrar el total del día y Finanzas


## [2026-10-16] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: feat: rediseño de Pagar en el POS (SIN VERIFICAR en pantalla)
- **pos-ventas**: feat: Pagar no saca más efectivo del que hay en la caja


## [2026-10-15] - Actualización: pos-ventas, transferencias

### Modificado
- **pos-ventas**: feat(caja): Pagar desde el POS con pagos clasificados y compras por cargar — SIN VERIFICAR en pantalla
- **transferencias**: feat(caja): Pagar desde el POS con pagos clasificados y compras por cargar — SIN VERIFICAR en pantalla


## [2026-10-14] - Actualización: pos-ventas, transferencias

### Modificado
- **pos-ventas**: fix(caja): ninguna caja sin operador ni compartida; cierre forzado — SIN VERIFICAR en pantalla
- **transferencias**: fix(transferencias): el celular vuelve a e60edeb; la computadora con copias propias — SIN VERIFICAR en pantalla


## [2026-10-13] - Actualización: pos-ventas, turnos-y-cierres

### Modificado
- **pos-ventas**: fix: "Retirar" aparece siempre que haya caja abierta
- **pos-ventas**: fix: el cierre se confirma con retiro $0 declarado ("No queda nada para retirar")
- **turnos-y-cierres**: feat: V2 — resultado del turno, cómo se cobró, detalle de
  caja con comisiones por medio y pantalla "Arqueos, pagos y Z"; "Cambio
  inicial"; turnos.ver_todos ve el local; la entrada vieja del menú pasa a
  "Turnos y cierres (anterior)".


## [2026-10-12] - Módulo nuevo: turnos-y-cierres

### Agregado
- **turnos-y-cierres**: feat: módulo nuevo en `/modulos/turnos-y-cierres`, con
  entrada propia en el menú al lado del POS. Turnos del período agrupados como
  en Tesorería, cada caja con sus cifras, lo cobrado y lo que salió del cajón;
  detalle de caja y Z en pantalla. El cajero ve solo sus cajas. Convive con las
  pantallas viejas, que no cambian.

### Modificado
- refactor: el comprobante Z sale de `components/turnos/imprimirZReport.js`,
  compartido por la ficha del turno y el módulo nuevo.
- refactor: el selector de período de Tesorería es la pieza compartida
  `components/periodo/SelectorDePeriodo.jsx`; Tesorería renderiza idéntico.

## [2026-10-12] - Actualización: categorias, pos-transferencias

### Modificado
- **categorias**: feat: cancelar un pedido lo marca en vez de borrarlo
- **pos-transferencias**: feat: cancelar un pedido lo marca en vez de borrarlo


## [2026-10-10] - Actualización: compras-proveedor (lectura interpretada, segunda parte)

### Modificado
- feat: una explicación confirmada por tipo de comprobante (`ExplicacionPorTipo`:
  A, B, C, M, E o sin factura). Flash lee con todas, rotuladas, y vale la del
  tipo que trae el papel; si ese tipo no tiene confirmada, el grande deja
  pendiente la de ESE tipo sin tocar las otras. La pantalla de la explicación
  tiene una solapa por tipo.
- feat: la identidad sale solo del número de comprobante rotulado; un número
  que no tiene esa forma o que está dentro del CUIT o del CAE queda vacío (CCU
  #257 mostraba el Nro IIBB). El CAE se guarda —también si el papel no
  cierra— y es la primera defensa contra el duplicado, con índice único.
- feat: un renglón CARGO no pide producto ni entra al stock; su costo se
  reparte entre la mercadería en proporción a su costo final (`cargos.js`).
- fix: un renglón sin importe impreso dividía su costo final por uno; "así lo
  entendió" redondeaba el costo unitario distinto que el costo; un total en
  cero vuelve a contar como ausente.

### Borrado
- El código de formato: `recetaEnCriollo`, `promptDesdeReceta`,
  `repartoDelPie`, `correccionAutomatica`, `conceptosDelPie`,
  `internoDelRenglon`, `verificarComprobante` y la coherencia por renglón, con
  sus candados. Una lectura de antes de la interpretada no se costea: pide
  volver a leerse. Un papel SIN_TOTAL no se acepta a mano. De la receta
  quedan la variación normal y "cómo cobra la cantidad".
- Migración `20261010180000_explicacion_por_tipo` (pendiente de deploy): mueve
  la explicación de cada proveedor a su tipo más frecuente, agrega el CAE y
  borra las columnas de formato de `RecetaProveedor`.

## [2026-10-10] - Actualización: compras-proveedor (lectura interpretada)

### Modificado
- feat: el lector devuelve el papel ya interpretado: por renglón el costo
  final con todo adentro según ese papel, en qué viene y si es mercadería o
  envase, más una explicación en criollo (`lecturaInterpretada.js`). El código
  controla la suma de los costos finales contra el total impreso (un centavo
  de tolerancia por renglón, nunca menos de $1), la cantidad y el costo de la
  mercadería y el conteo de renglones. Las reglas de negocio no cambian.
- feat: con explicación confirmada lee Flash guiado por ella; sin explicación
  lee el modelo grande; si Flash no cierra, trae de menos o no contesta, el
  grande una vez. Lo que explicó el grande en una lectura que cierra queda
  pendiente en Recetas de facturas y confirmarlo guarda la explicación.
- feat: la corrección a mano de un papel interpretado corrige el costo final
  del renglón (`costoFinalRenglon`).
- Migración `20261010130441_lectura_interpretada` (pendiente de deploy): tres
  columnas en `ComprobanteLinea`, una en `ComprobanteProveedor`, y la
  traducción de las recetas estructuradas a explicación. Las lecturas
  guardadas antes se siguen costeando como antes hasta la segunda tanda.

## [2026-10-10] - Actualización: compras-proveedor (recibir con un papel que no cierra)

### Modificado
- feat: con un comprobante MAL_LEIDO el cierre recibe igual: entra el stock de
  lo vinculado y ningún costo se escribe; el pedido queda
  `recibidoSinCerrar` con `motivoSinCerrar`. Aceptar un precio de ese papel se
  rechaza (`papelQueNoCierra`).
- feat: la hoja de Corregir deja poner a mano cantidad, precio y total del
  renglón del papel; la cuenta se rehace y, si cierra, el papel vuelve a
  proponer costos. Cada corrección queda en `CorreccionManualRenglon` (quién,
  cuándo, lo leído y lo puesto) y se ve en el pedido recibido.
- feat: `LlamadaLector.respuestaCruda`: lo que contestó el modelo, tal cual.
- Migración `20261010123108_recibir_sin_cerrar` (pendiente de deploy).
  SIN_TOTAL y los papeles que cierran, sin cambios.

## [2026-10-10] - Actualización: compras-proveedor (boleta de Secco)

### Modificado
- fix: con la propuesta "IVA ya incluido", un renglón que el lector grande trae
  con el importe en `totalImpreso` y sin precio ni subtotal usa ese Total como
  su importe (`elTotalEsElImporteConIvaIncluido`). Secco #256 cierra a
  922.533,84 y su receta queda para confirmar.
- fix: renglones de envase (precio unitario menor a $1, `envase.js`): cuentan
  para el total, no piden producto, no se siembran, no entran al stock ni
  tocan costo; la lista los muestra aparte.
- fix: el descuento global del pie se reparte por importe en el costo de cada
  renglón; en cero no cambia nada.
- fix: el control por renglón multiplica el precio impreso entero, sin
  redondearlo antes a centavos.
- El prompt del lector grande dice dónde va cada columna en un papel sin IVA
  (**SIN VERIFICAR** con Gemini real). Sin migración.

## [2026-10-10] - Actualización: compras-proveedor (fiambre de peso variable en kilos)

### Modificado
- fix: en un fiambre de peso variable (`esProductoFiambre` y
  `elDepositoCuentaPorKilo`) cuyo papel no imprime kilos aparte, la cantidad
  SON los kilos: `kilosQueFacturaElRenglon`. Das #255: Salame Milan Fela
  10,94 kg × 9.375,87 → 11.626,08 el kilo con IVA 21 % y percepción 3 %,
  comparado con el costo del ERP.
- La tarjeta y la hoja dicen "10,94 kg"; contra lo pedido se comparan piezas
  estimadas (kilos ÷ peso por pieza) con la variación normal del proveedor
  como tolerancia, o piezas contadas si las hay.
- Al cerrar entra lo que pesó; el peso promedio se recalcula solo con piezas
  contadas (`fiambreAlCerrar`). Los kilos del papel viajan en su propio mapa
  (`kilosDelCierre`): antes iban como piezas y el cierre los rechazaba.
- Sin migración. Mortadela de peso fijo y productos por unidad, sin cambios.

## [2026-10-10] - Actualización: compras-proveedor (Flash con techo de razonamiento)

### Modificado
- fix: Flash (`gemini-3.6-flash`) razona con techo:
  `generationConfig.thinkingConfig.thinkingLevel: "low"`, verificado en la
  documentación de Google. El modelo grande no lo lleva.
- fix: Flash que vence su espera escala al modelo grande con el caso
  `FLASH_SIN_RESPUESTA`; si cierra, la lectura se guarda.
- `LlamadaLector.tokensSalida`, `tokensRazonamiento`, `tokensTotal`.
- El mensaje de espera vencida dice la espera real (90 segundos).
- Migración `20261010025546_tokens_de_cada_llamada` (pendiente de deploy).
- **SIN VERIFICAR** con Gemini real.

## [2026-10-10] - Actualización: compras-proveedor (lectura de comprobantes)

### Modificado
- fix: la lectura en curso vive en la base (`lecturaEnCursoDesde`,
  `ultimaLectura`). Dos «Leer» seguidos lanzan una sola lectura; cerrar la
  pantalla no la corta y al volver se engancha; un reinicio la deja cortada y
  lo dice. «Probar» en Recetas: una prueba por papel a la vez.
- fix: Flash espera 90 s (eran 45, por un techo de nginx que ya no aplica) y el
  modelo grande 180 s. Si el grande no termina, queda la lectura de Flash.
- fix: la pantalla muestra el motivo que manda el servidor y no el texto por
  estado HTTP.
- `LlamadaLector.duracionMs`: cuánto tarda cada llamada al lector.
- Migración `20261010004408_lectura_en_segundo_plano` (pendiente de deploy).
- **SIN VERIFICAR** con Gemini real: las esperas.

## [2026-10-10] - Actualización: compras-proveedor, transferencias

### Modificado
- **compras-proveedor**: fix: recibir un pedido ya no saltea el renglón con 0 bultos + sueltas; el stock, `totalFactura` y `cuantoSeValoriza` suman las sueltas
- **transferencias**: fix: la lista y el reporte por destino suman las sueltas recibidas, sin faltantes falsos
- **transferencias**: fix: una línea no declarada con solo sueltas no traba Confirmar y cuenta como diferencia (#373)


## [2026-10-09] - Actualización: compras-proveedor (lector)

### Modificado
- feat: el modelo grande de la escalada queda fijo: titular
  `gemini-3.1-pro-preview`, respaldo `gemini-2.5-pro`, medidos contra la API.
  Pasa al respaldo por cuota agotada, servicio caído, espera vencida, 404 o
  pedido rechazado; nunca por respuesta ilegible o cortada. La bitácora anota
  cuál de los dos respondió. El arranque verifica los dos.
- **SIN VERIFICAR**: que acepten una foto de entrada. Lo confirma la primera
  lectura real.

## [2026-10-09] - Actualización: compras-proveedor (lector y recetas)

### Agregado
- feat: cuando Flash no alcanza —transcribió de menos, no cierra con la receta,
  o el proveedor no tiene receta confirmada—, el modelo grande interpreta la
  boleta y propone la receta. Una llamada por lectura, nunca con un papel sin
  total. La cuenta la hace el código: la misma puerta y, además, los costos de
  los renglones tienen que armar el total del papel. La receta que cerró queda
  para confirmar en Recetas de facturas («Está bien, guardar»), con versión.
- La explicación del proveedor pasa a ser opcional cuando el modelo grande está
  disponible.
- **SIN VERIFICAR contra el modelo real**: el nombre del modelo grande no se
  pudo medir desde la nube (no hay clave). Sin nombre, no escala y todo sigue
  como antes.
- Migración `20261009222956_escalada_a_pro` (pendiente de deploy): columna
  `LlamadaLector.escalada` y tabla `RecetaPropuestaProveedor`.

## [2026-10-09] - Actualización: compras-proveedor (recepción)

### Modificado
- fix: la recepción entiende cuando el proveedor factura un pack del bulto
  (Gancia de DYSSA: 8 packs de 6 = 2 planchas de 24). La conversión confirmada
  queda en el vínculo del proveedor y la próxima boleta no pregunta. Sin
  migración.
- fix: la recepción no pide motivo cuando el pack convertido es lo que llegó.
  Lo esperado pasa por la misma conversión que lo que entra; en un pedido que
  nació de la factura es el papel convertido (la #253 se ve bien sin rehacerla).
- fix: una respuesta cortada del lector (finishReason distinto de STOP, JSON
  que no cierra o sin los campos obligatorios) no se guarda como lectura. "No
  cierra" y "no trae total impreso" ya no salen juntos.

## [2026-10-08] - Actualización: compras-proveedor (comprobantes y recetas)

### Modificado
- fix: la boleta de DYSSA cierra y el costo lleva todo lo que cobra. Los
  renglones "Neto" del pie son bases y no se suman; cada IVA se nombra con su
  alícuota; el costo es neto con descuento + IVA del renglón + percepciones +
  interno por unidad; el renglón bonificado no escribe costo.
- Migración `20261008120000_receta_dyssa_iva_por_renglon` (pendiente de deploy).

## [2026-10-07] - Actualización: transferencias, integraciones/azul-chat

### Modificado
- **transferencias**: refactor(transferencias): el conteo de líneas con diferencia sale del tablero a lib
- **integraciones/azul-chat**: feat(azul-chat): capacidad transferencias_eventos (TRANSFERENCIA_RECIBIDA)


## [2026-10-06] - Actualización: reportes-ventas

### Modificado
- **reportes-ventas**: refactor: el resumen de ventas del reporte general pasa a una pieza compartida
- **integraciones/azul-chat**: feat: frontera de integración de Azul Chat con la capacidad ventas_resumen, sin ruta HTTP (DEC-0013)
- **integraciones/azul-chat**: feat: vínculo persona ↔ Azul Chat (migración `20261006120000_vinculo_integracion`, sin aplicar en producción) y la puerta lo exige
- **integraciones/azul-chat**: feat: ruta HTTP de servidor a servidor `POST /api/integraciones/azul-chat/consultar` (sin migración nueva)


## [2026-10-05] - Actualización: configuracion, pos-ventas

### Modificado
- **configuracion**: feat: el turno operativo se reconoce por la ventana del local y la fecha es la de su jornada
- **pos-ventas**: feat: el turno operativo se reconoce por la ventana del local y la fecha es la de su jornada


## [2026-10-04] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix: Caja +/− valida y escribe con el turno tomado


## [2026-10-03] - Actualización: pos-ventas, transferencias

### Modificado
- **pos-ventas**: feat: registrar cobros offline y atarlos a su venta en crear
- **pos-ventas**: fix(pos): un mismo cobro conserva su clientTxnId, y la venta offline solo se da por guardada si quedó en la cola
- **pos-ventas**: fix(pos-ventas): dos reintentos simultáneos de la misma venta no devuelven "concurrencia"
- **pos-ventas**: fix(caja): una venta offline se escribe sola solo en su turno original, vigente y con el PIN de su dueño
- **transferencias**: feat: modelo CobroOffline y su migración aditiva


## [2026-10-02] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix(caja): el resumen de un turno es de su caja, como sus ventas y movimientos
- **pos-ventas**: fix(caja): la bandeja de cierres pendientes no reparte el token de otra caja
- **pos-ventas**: fix(auditoria-pos): la pantalla de Cajas no netea las diferencias
- **pos-ventas**: feat(pos): el POS sigue la caja del operador y el carrito no cruza de caja
- **pos-ventas**: feat(caja): cada operador opera solo su caja, aunque compartan la cuenta
- **pos-ventas**: feat(caja): la caja abierta se identifica por operador — migración con guardia


## [2026-10-01] - Actualización: stock

### Modificado
- **stock**: feat(finanzas): "¿Por qué cambió?" explica el capital y deriva a cada módulo
- **stock**: feat(finanzas): Valor del Stock como tablero móvil, sin lista de productos


## [2026-09-30] - Actualización: pos-ventas, productos, stock, transferencias

### Modificado
- **pos-ventas**: feat(stock): cada movimiento del Libro de Stock nombra su documento
- **productos**: feat(stock): cada movimiento del Libro de Stock nombra su documento
- **stock**: feat(stock): cada movimiento del Libro de Stock nombra su documento
- **transferencias**: feat(stock): cada movimiento del Libro de Stock nombra su documento
- **transferencias**: refactor(stock): un solo vocabulario para las causas de una diferencia
- **stock**: fix(stock): el Stock Diario lee la cantidad del libro con la presentación de Stock Locales
- **stock**: feat(finanzas): el Valor del Stock — capital en mercadería al abrir y al cerrar un período
- **stock**: feat(finanzas): Stock Diario pasa a llamarse Valor del Stock y muestra la plata primero
- **stock**: fix(stock): "1 bulto" y no "1 bultos", con una sola regla para Stock Locales y el Valor del Stock
- **stock**: feat(finanzas): Valor del Stock — nacidos en el día, reexpresión por escala y ubicación del admin
- **stock**: feat(finanzas): Valor del Stock — "¿Por qué cambió?", el movimiento físico por origen real
- **stock**: fix(stock): el detalle de "¿Por qué cambió?" cuadra al centavo y lee cada movimiento con la escala de su momento


## [2026-09-29] - Actualización: 

### Modificado


## [2026-09-28] - Actualización: transferencias

### Modificado
- **transferencias**: fix(transferencias): un destino en la URL no amplía el alcance de un local en el tablero
- **transferencias**: fix(libro): la BAJA no depende del orden de las sentencias
- **transferencias**: feat(stock): Stock Diario derivado del libro, con el índice que lo hace posible


## [2026-09-28] - Actualización: stock, transferencias

### Modificado
- **stock**: feat(stock): API de solo lectura del Stock Diario
- **transferencias**: fix(libro): la BAJA no depende del orden de las sentencias
- **transferencias**: feat(stock): Stock Diario derivado del libro, con el índice que lo hace posible


## [2026-09-27] - Actualización: transferencias

### Modificado
- **transferencias**: docs(deploy): libro_stock pendiente, y los candados que cuentan migraciones la declaran


## [2026-09-26] - Actualización: pos-ventas, reportes-ventas, transferencias

### Modificado
- **pos-ventas**: fix(ventas): la corrección completa exige el turno ABIERTO, no solo sin cierre
- **pos-ventas**: fix(caja): el cierre clásico ya no cierra un turno con el corte tomado en el medio
- **pos-ventas**: fix(caja): un corte vencido no se cancela aunque nadie lo haya marcado
- **reportes-ventas**: fix(ventas): la corrección completa exige el turno ABIERTO, no solo sin cierre
- **transferencias**: feat(compras): columna para el catálogo que se miró al decidir un precio


## [2026-09-25] - Actualización: transferencias, configuracion

### Modificado
- **transferencias**: feat(semana): pantalla de Semana operativa en Configuración, con cancelar el cambio programado
- **configuracion**: feat(semana): pantalla de Semana operativa en Configuración, con cancelar el cambio programado


## [2026-09-24] - Actualización: compras-proveedor

### Modificado
- **compras-proveedor**: fix: un pedido que llega sin factura se recibe en la misma recepción (antes no se podía recibir)
- **compras-proveedor**: se borra la pantalla vieja de "Llegó sin factura" (ListaConciliacion y sus piezas)

## [2026-09-19] - Actualización: proveedores, productos

### Modificado
- **proveedores**: fix: aplicar cero no es un cartel verde que diga "Listo"
- **proveedores**: fix: deshacer devuelve la fila TILDADA, no solo sin aplicar
- **proveedores**: fix: lo que el resultado cuenta es lo que aplicar escribe
- **proveedores**: fix(listas): un producto dado de baja no participa de una lista de proveedor
- **proveedores**: fix: el rechazo del servidor se ve donde está el pulgar
- **proveedores**: fix: la hoja de un producto que no vino deja de ser un callejón sin salida
- **proveedores**: feat: elegir el renglón de la lista se entra por dos puertas
- **proveedores**: feat: un producto que "no vino" se puede buscar en la lista
- **proveedores**: fix(listas): una lista abierta se puede cancelar, y desde los dos lados
- **proveedores**: fix(listas): un título de rubro no es un producto
- **proveedores**: feat(listas): la evidencia de cada columna a la vista, y cómo salir si se leyó mal
- **productos**: fix: el carrusel pagina por grupo, así ninguna página mezcla temas
- **productos**: feat: el aviso del código de caja, con su confirmación y su botón


## [2026-09-18] - Actualización: proveedores

### Modificado
- **proveedores**: fix: la hoja de un producto que no vino deja de ser un callejón sin salida
- **proveedores**: feat: elegir el renglón de la lista se entra por dos puertas
- **proveedores**: feat: un producto que "no vino" se puede buscar en la lista
- **proveedores**: fix(listas): una lista abierta se puede cancelar, y desde los dos lados
- **proveedores**: fix(listas): un título de rubro no es un producto
- **proveedores**: feat(listas): la evidencia de cada columna a la vista, y cómo salir si se leyó mal


## [2026-09-17] - Actualización: proveedores, transferencias

### Modificado
- **proveedores**: fix: dos textos que no entraban a 360, vistos en la captura
- **proveedores**: fix: "Se actualizan" dice cuántos son y cuánto aumentan de verdad
- **proveedores**: fix: deshacer ya no se cae con 500 cuando la lista se subió dos veces
- **proveedores**: fix: el rango que anuncia el resumen nunca se sale del configurado
- **proveedores**: fix: el botón principal de revisar ya no ofrece un costo fuera de rango
- **proveedores**: refactor: sacar el orden de la cola de revisión a una función pura
- **proveedores**: fix: sacar "Arcor" escrito fijo de todo el módulo de listas
- **proveedores**: fix: un solo título en el historial de listas
- **proveedores**: fix: el selector de proveedor dice por qué está vacío
- **proveedores**: feat: revisar de a uno también sirve para vincular los que no tenés
- **proveedores**: feat: el resultado separa lo que no es trabajo y nombra el motivo real
- **proveedores**: feat: pantalla "Los que se actualizan" (4b) en vez de la tabla vieja
- **proveedores**: refactor: borrar la pantalla vieja del detalle de listas
- **proveedores**: feat(listas): el sistema se acuerda de cómo se lee cada producto
- **proveedores**: fix(listas): ningún costo fuera del rango queda listo ni se escribe solo
- **transferencias**: fix(listas): ningún costo fuera del rango queda listo ni se escribe solo


## [2026-09-16] - Actualización: proveedores, transferencias, pos-ventas

### Modificado
- **proveedores**: feat(listas): una puerta de entrada para cualquier formato, y la API que confirma las columnas
- **proveedores**: fix(listas): la fila que queda para revisar muestra su costo y su porcentaje
- **proveedores**: feat(listas): la pantalla de subir pide y edita la configuración del proveedor
- **proveedores**: feat(listas): el rango del proveedor elige la lectura, y el display deja de bloquear
- **transferencias**: feat(listas): lector genérico de PDF con texto, para la lista de cualquier proveedor
- **transferencias**: feat(listas): receta de lectura por proveedor — migración
- **transferencias**: feat(listas): el rango del proveedor elige la lectura, y el display deja de bloquear
- **pos-ventas**: fix(pos): el cobro en efectivo vuelve a abrir el modal de vuelto
- **pos-ventas**: fix(pos): la grilla de botones de medio queda pareja y alineada


## [2026-09-14] - Actualización: transferencias

### Modificado
- **transferencias**: feat(transferencias): la entrada es la lista de locales y el período vive adentro


## [2026-09-13] - Actualización: transferencias

### Modificado
- **transferencias**: feat(transferencias): la pantalla móvil pasa a ser la lista de trabajo
- **transferencias**: feat(transferencias): el corte de período sale del código y pasa a ser un acuerdo
- **transferencias**: fix(transferencias): "Enviada" y "Recibida" en la misma escala, y el desglose se va de lectura
- **transferencias**: fix(transferencias): "cuánto se envió y cuánto llegó" se pregunta en un solo lugar
- **transferencias**: fix(transferencias): la recepción de escritorio lee la escala del remito, en el documento y en el editor
- **transferencias**: feat(recepcion): si no salió ningún bulto entero, la línea se cuenta por unidad


## [2026-09-09] - Actualización: transferencias

<!-- ESTA ENTRADA SE EDITÓ A MANO Y NO SE VUELVE A GENERAR.

     `scripts/update-docs.js` arma la lista leyendo el log de git, así que
     arrastró siete líneas de pos-ventas, una de pos-transferencias y una de
     configuracion: commits que ya estaban en `main` de otras tandas y que
     todavía no se habían documentado. No son de esta rama, que es la recepción
     física de transferencias, y mezclarlos hace que el diff de la PR toque
     módulos que no se abrieron.

     Se sacaron esas nueve líneas y el encabezado quedó solo con transferencias.
     `docs/modulos/pos-ventas.md` y `docs/modulos/pos-transferencias.md`
     volvieron a estar idénticos a `origin/main` por el mismo motivo.

     NO volver a correr `update-docs.js` sobre esta rama: los reintroduce, porque
     esos commits siguen sin documentar en `main` y el generador los sigue viendo.
     Se documentan solos la próxima vez que alguien lo corra en `main`, que es
     donde corresponde. -->

### Modificado
- **transferencias**: fix(transferencias): la limpieza de hardcodeo visual del control físico
- **transferencias**: fix(transferencias): tres defectos de integración del control físico
- **transferencias**: fix(transferencias): los siete defectos de la revisión arquitectónica
- **transferencias**: fix(transferencias): recibiendo no hay guardado por lotes, y es por seguridad
- **transferencias**: feat(transferencias): el puesto de trabajo del control fisico
- **transferencias**: feat(transferencias): el modelo del control fisico y la aritmetica del pack incompleto
- **transferencias**: fix(transferencias): una linea agregada no explica dos veces de donde salio
- **transferencias**: fix(transferencias): agregar o quitar una linea ya no pisa lo que no se guardo
- **transferencias**: feat(transferencias): la recepcion representa el excedente y el producto extra
- **transferencias**: feat(transferencias): las decisiones de la recepcion, fuera de la pantalla
- **transferencias**: feat(transferencias): el detalle expone el factor de pack de cada linea
- **transferencias**: fix(transferencias): los tres defectos de la revisión de recepción
- **transferencias**: feat(transferencias): la recepcion representa lo que llego


## [2026-09-06] - Actualización: pos-ventas, dashboard, reportes-ventas, configuracion, productos

### Modificado
- **pos-ventas**: test: los fixtures traen comisionPendiente, que es lo que trae una venta real
- **pos-ventas**: fix(pos): comisionEsExacta falla cerrado y todos los consumidores quedan cubiertos
- **pos-ventas**: fix(auditoria): un backtick adentro de la plantilla SQL la cerraba
- **pos-ventas**: feat(pos): la comision sin configurar deja de ser un 7 inventado
- **pos-ventas**: fix(configuracion-pos): distinguir "sin procesador" de "todavia no elegi"
- **pos-ventas**: fix(candados): repuntar el de reglas del POS y corregir uno mio que afirmaba mal
- **pos-ventas**: feat(configuracion-pos): las cuatro pantallas del diseno aprobado
- **pos-ventas**: fix(medios): una sola regla para no quedarse sin medios, y contrato explicito para editar un default
- **pos-ventas**: feat(pos): los botones de cobro salen de la configuracion del local
- **pos-ventas**: feat(pos): API de medios de cobro y permiso config_local.medios_cobro
- **pos-ventas**: feat(pos): medios de cobro configurables por local — schema y dominio
- **dashboard**: fix(pos): comisionEsExacta falla cerrado y todos los consumidores quedan cubiertos
- **reportes-ventas**: fix(pos): comisionEsExacta falla cerrado y todos los consumidores quedan cubiertos
- **reportes-ventas**: feat(pos): la comision sin configurar deja de ser un 7 inventado
- **configuracion**: feat(cobros): editar y agregar medio siguen el diseño aprobado
- **configuracion**: feat(shell): la pantalla activa puede poner su propio título
- **configuracion**: fix(cobros): los cuatro medios por defecto vuelven a abrirse desde la lista
- **configuracion**: feat(shell): la pantalla activa puede registrar una accion al lado del titulo
- **configuracion**: fix(cobros): el boton de volver va arriba a la derecha, como en el resto del ERP
- **configuracion**: fix(cobros): Volver va a la izquierda
- **configuracion**: fix(cobros): el titulo dice Cobros, y aparece el boton de volver
- **configuracion**: feat(cobros): la lista usa el mismo patron que Configuracion POS
- **configuracion**: fix(sunmi): dos rojos que encontraron los candados, y los dos tenian razon
- **configuracion**: feat(sunmi): SunmiNavCard, y sacar de la portada lo que el Header ya muestra
- **configuracion**: test(config-pos): exigir shell mobile global
- **configuracion**: fix(config-pos): integrar diseño dentro del shell del ERP
- **configuracion**: fix(config-pos): restaurar header global en mobile
- **configuracion**: test(config-pos): blindar portada mobile y tokens de theme
- **configuracion**: feat(layout): dar chrome mobile propio a configuración POS
- **configuracion**: feat(config-pos): aplicar portada mobile aprobada en Figma
- **configuracion**: fix(configuracion-pos): Apariencia se muestra apagada y no lleva a ningun lado
- **configuracion**: test(configuracion-pos): candar quien ve que adentro de Configuracion POS
- **configuracion**: fix(configuracion-pos): distinguir "sin procesador" de "todavia no elegi"
- **configuracion**: feat(configuracion-pos): las cuatro pantallas del diseno aprobado
- **configuracion**: fix(menu): un permiso sin camino es un permiso que no existe
- **productos**: test(alertas): mandar la ficha entera, y que la ruta diga que salio mal

### Detalle — formularios de cobros (rama feat/cobros-formulario-figma)
- Editar y agregar medio siguen los frames aprobados versionados en `docs/diseno/configuracion-pos/`.
- El título del shell pasa a decir el nombre del medio —"Efectivo", "Mercado Pago", "Crédito"— y "Agregar medio" al crear.
- La acción "← Volver" queda en la misma fila que el título.
- Se sacan la cinta ámbar con el nombre del medio y el subtítulo "Cobros · Local: …".
- Cada pantalla trae su bajada: "Configurá cómo se muestra y se cobra con este medio." al editar y "Creá un nuevo medio de cobro para este local." al crear.
- Sin cambios de comportamiento: recargo, comisión, herencia por campo vacío y override con 0 quedan como estaban.
- Numérico ya validado en navegador real: escribir "1" sobre "0" da "1", pegar "10" da "10" y el "0" inicial queda seleccionado al enfocar.
- El título se registra y se limpia por identidad, así dos medios con el mismo nombre no se pisan la fila del shell.
- Verificado a 360, 390, 412 y 1280 px. Suite final: 5014 candados, 0 rojos.
- No se modificaron APIs, Prisma, migraciones, POS, `LayoutBase.jsx` ni `Header.jsx`.


## [2026-09-04] - Actualización: pos-ventas, productos, configuracion

### Modificado
- **pos-ventas**: fix(pos): el ticket imprime lo que se cobro, y una venta desfasada se rechaza SIN VERIFICAR
- **pos-ventas**: feat(pos): el cajero ve el total de cada medio antes de elegir SIN VERIFICAR
- **pos-ventas**: feat(pos): la venta resuelve la oferta y el recargo en el servidor SIN VERIFICAR
- **productos**: feat(productos): el listado informa si un producto está en una oferta vigente SIN VERIFICAR
- **configuracion**: feat(ofertas): módulo de Ofertas y pantalla de recargos por medio de pago SIN VERIFICAR


## [2026-09-02] - Actualización: productos

### Modificado
- **productos**: feat(productos): en qué presentación se vende y en cuál se compra cada producto


## [2026-09-01] - Actualización: pos-ventas

### Modificado
- **pos-ventas**: fix(pos): ocultar stock de la venta
- **pos-ventas**: fix(pos): ampliar el tiempo de la venta interna medida


## [2026-08-31] - Actualización: pos-ventas, proveedores

### Modificado
- **pos-ventas**: fix(pos): ampliar el tiempo de la venta interna medida
- **proveedores**: feat(compras): Facturas y Listas escriben y leen la misma memoria del proveedor


## [2026-08-27] - Actualización: proveedores

### Modificado
- **proveedores**: feat(compras): Facturas y Listas escriben y leen la misma memoria del proveedor


## [2026-08-25] - Actualización: stock

### Modificado
- **stock**: fix(stock): mostrar packs y unidades en movil (#12)


## [2026-08-22] - Actualización: productos

### Modificado
- **productos**: feat(productos): "Para revisar" pasa de grilla 2x2 a riel, y la card activa se enciende
- **productos**: fix(productos): la pantalla deja de esperar al contexto, y se retira el chip
- **productos**: perf(productos): el conteo de "Para revisar" pasa de 504 a 289 ms
- **productos**: fix(productos): la equivalencia sale del mismo precio que el número grande, y Import / Export deja de estar duplicado
- **productos**: fix(productos): el corte de 5.000 usa el mismo orden en las dos consultas, y se saca un comentario que ya era falso
- **productos**: fix(productos): `precios/apply` decide la revisión con el precio de la base, no con el del navegador
- **productos**: fix(productos): el contraste se mide con el umbral que corresponde, y se resuelve sin tocar ningún theme
- **productos**: fix(productos): con un control activo, la lista ES la población de esa card — siempre
- **productos**: fix(productos): la card y el listado dan el mismo número, y un conteo parcial deja de verse sano
- **productos**: fix(productos): la revisión de precio se marca donde el precio cambia, y solo ahí
- **productos**: fix(productos): el contador de "Para revisar" miraba un universo distinto que el listado
- **productos**: feat(productos): la pantalla del celular sale de la tarjeta gigante y estrena "Para revisar"


## [2026-08-21] - Actualización: productos

### Modificado
- **productos**: fix(productos): el contador de "Para revisar" miraba un universo distinto que el listado
- **productos**: feat(productos): la pantalla del celular sale de la tarjeta gigante y estrena "Para revisar"


## [2026-08-18] - Actualización: productos

### Modificado
- **productos**: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- **productos**: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- **productos**: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio


## [2026-08-13] - Actualización: configuracion, usuarios, locales

### Modificado
- **configuracion**: fix(configuracion): sacar los dos props muertos de arqueo-caja
- **usuarios**: refactor(kit): ModalOperador y ModalUsuario usan SunmiModalLayout
- **locales**: refactor(kit): ModalRol y ModalLocal usan SunmiModalLayout


## [2026-08-09] - Actualización: proveedores

### Modificado
- **proveedores**: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- **proveedores**: feat(listas): las cards son el filtro y el panel no repite el producto
- **proveedores**: feat(listas): la pantalla dada vuelta — el producto como unidad
- **proveedores**: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- **proveedores**: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- **proveedores**: feat(listas): el macheo se guarda cuando la fila se aplica
- **proveedores**: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- **proveedores**: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- **proveedores**: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- **proveedores**: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- **proveedores**: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- **proveedores**: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- **proveedores**: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR


## [2026-08-08] - Actualización: proveedores, productos

### Modificado
- **proveedores**: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- **proveedores**: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- **proveedores**: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- **productos**: refactor(sunmi): separar el tono de la fila de su intensidad
- **productos**: SunmiTable: densidad, align, render, ordenable, filaExpandible y tono de fila
- **productos**: feat(precios): regla de recargo fijo por unidad, por ubicación
- **productos**: fix(productos): mostrar el costo unitario también en los locales
- **productos**: fix(precios): que una suba de costo arrastre el precio de venta de cada local


## [2026-08-07] - Actualización: productos, proveedores

### Modificado
- **productos**: SunmiTable: densidad, align, render, ordenable, filaExpandible y tono de fila
- **productos**: feat(listas): vistas por producto en el área principal y reportes PDF
- **proveedores**: feat(listas): vistas por producto en el área principal y reportes PDF
- **proveedores**: feat(listas): resumen orientado al ERP, con detalle por producto
- **proveedores**: feat(listas): grilla operativa para conciliar 190 productos
- **proveedores**: feat(listas): conciliar presentación y precio por separado, con rango esperado


## [2026-08-06] - Actualización: proveedores, pos-ventas

### Modificado
- **proveedores**: feat(listas): conciliar presentación y precio por separado, con rango esperado
- **proveedores**: fix(listas): separar la cantidad contenida de la base del precio
- **proveedores**: fix(listas): dar salida operativa a las filas por revisar
- **proveedores**: fix(precios): la vista "Listas" mostraba solo las filas ya aplicadas
- **proveedores**: fix(precios): aplicar listas por tandas sin cerrar la importación
- **proveedores**: fix(precios): permitir cancelar una importación y liberar su archivo
- **proveedores**: feat(precios): pantalla de revisión producto por producto antes de aplicar
- **proveedores**: feat(precios): aplicar los costos de una lista de proveedor
- **proveedores**: feat(precios): vincular a mano las filas no macheadas de una lista
- **proveedores**: feat(precios): agregar interfaz de listas de proveedores
- **proveedores**: feat(precios): persistir conciliaciones de proveedores
- **pos-ventas**: fix(caja): ningún proceso de caja pendiente queda oculto


## [2026-08-05] - Actualización: proveedores, pos-ventas

### Modificado
- **proveedores**: fix(listas): dar salida operativa a las filas por revisar
- **proveedores**: fix(precios): la vista "Listas" mostraba solo las filas ya aplicadas
- **proveedores**: fix(precios): aplicar listas por tandas sin cerrar la importación
- **proveedores**: fix(precios): permitir cancelar una importación y liberar su archivo
- **proveedores**: feat(precios): pantalla de revisión producto por producto antes de aplicar
- **proveedores**: feat(precios): aplicar los costos de una lista de proveedor
- **proveedores**: feat(precios): vincular a mano las filas no macheadas de una lista
- **proveedores**: feat(precios): agregar interfaz de listas de proveedores
- **proveedores**: feat(precios): persistir conciliaciones de proveedores
- **pos-ventas**: fix(caja): ningún proceso de caja pendiente queda oculto
- **pos-ventas**: refactor(caja): la grilla del cambio vuelve a un modal
- **pos-ventas**: fix(caja): textos que la validación por navegador destapó
- **pos-ventas**: feat(caja): el retiro de recaudación toma un corte congelado
- **pos-ventas**: feat(caja): el cierre separa el cambio antes del corte
- **pos-ventas**: fix(caja): el tercer estado del turno llega a listados, detalle y auditoría
- **pos-ventas**: fix(caja): la reserva de un cambio pertenece a la PERSONA, no al dispositivo
- **pos-ventas**: feat(caja): la apertura de caja pasa a ser física, por denominaciones y con relevo
- **pos-ventas**: feat(caja): comparar el cambio recibido por denominación, no solo por total
- **pos-ventas**: feat(caja): el cierre pasa a ser una pantalla propia y libera el POS al cortar
- **pos-ventas**: feat(caja): piezas compartidas del cierre — paneles, borrador por token y aviso entre pestañas
- **pos-ventas**: fix(caja): un turno cortado deja de ser "abierto" para todos los consumidores
- **pos-ventas**: feat(caja): motor del cierre con relevo — corte, confirmación y cambio pendiente
- **pos-ventas**: feat(caja): el efectivo contado sale solo del conteo por denominación
- **pos-ventas**: fix(caja): alinear las grillas del retiro y mostrar los movimientos de caja
- **pos-ventas**: fix(caja): serializar los retiros de una misma caja con lock de fila
- **pos-ventas**: fix(caja): unificar la terminología del cambio y separar cerrar de guardar
- **pos-ventas**: feat(pos-ventas): el retiro pasa a ser una sola pantalla, sin pasos


## [2026-07-30] - Actualización: reportes-ventas

### Modificado
- **reportes-ventas**: fix(reportes): mejorar resumen y unidades del comprobante
- **reportes-ventas**: fix(reportes): paginar comprobantes y ampliar corrección de ventas


## [2026-07-29] - Actualización: reportes-ventas

### Modificado
- **reportes-ventas**: feat(reportes): mostrar modo y consumo físico de venta
- **reportes-ventas**: fix(reportes): ampliar y reorganizar detalle de venta
- **reportes-ventas**: fix(reportes): usar el mismo ancho útil que POS Ventas
- **reportes-ventas**: feat(reportes): rediseñar visualmente el listado de ventas
- **reportes-ventas**: feat(reportes): advertir cambios sin guardar en la corrección
- **reportes-ventas**: refactor(reportes): eliminar flujo modal de ventas

## [2026-07-29] - Actualización: pos-transferencias, pos-ventas, productos, stock, configuracion, transferencias, usuarios, categorias, proveedores, roles, grupos, locales

### Modificado
- **pos-transferencias**: feat(productos): codigo de barras propio por ubicacion
- **pos-transferencias**: feat(pos): agregar servicios de importe variable
- **pos-transferencias**: feat(operario): operario obligatorio configurable por local
- **pos-transferencias**: fix(security): cerrar fugas operativas entre ubicaciones
- **pos-transferencias**: fix(operadores): eximir dueño local con alcance seguro
- **pos-transferencias**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **pos-ventas**: feat(productos): codigo de barras propio por ubicacion
- **pos-ventas**: fix(pos): enviar importe de servicios variables al cobrar
- **pos-ventas**: fix(pos): reconstruir consumo legacy y mejorar editor de corrección
- **pos-ventas**: feat(pos): corrección de ventas completa con beta controlada
- **pos-ventas**: fix(pos): usar día de Argentina en historial y estadísticas
- **pos-ventas**: style(pos): mejorar iconos de medios de pago
- **pos-ventas**: style(pos): agregar iconos a medios de pago
- **pos-ventas**: fix(pos): robustecer division de pagos en dispositivos moviles
- **pos-ventas**: fix(pos): simplificar division de pagos
- **pos-ventas**: feat(pos): simplificar flujo de cobro
- **pos-ventas**: feat(pos): agregar servicios de importe variable
- **pos-ventas**: feat(pos): agregar pagos múltiples por venta
- **pos-ventas**: fix(pos): aislar "vender sin stock" por local en el buscador
- **pos-ventas**: feat(operario): operario obligatorio configurable por local
- **pos-ventas**: fix(security): cerrar fugas operativas entre ubicaciones
- **pos-ventas**: fix(operadores): eximir dueño local con alcance seguro
- **pos-ventas**: feat(config): agregar configuracion persistente por local
- **pos-ventas**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **productos**: feat(productos): codigo de barras propio por ubicacion
- **productos**: fix(productos): permitir editar la ficha al local propietario
- **productos**: feat(pos): agregar servicios de importe variable
- **productos**: fix(productos): aislar el precio de costo según origen y propietario
- **productos**: fix(security): cerrar fugas operativas entre ubicaciones
- **productos**: fix(security): completar aislamiento y permisos por local
- **productos**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **stock**: feat(productos): codigo de barras propio por ubicacion
- **stock**: fix(security): cerrar fugas operativas entre ubicaciones
- **configuracion**: feat(operario): operario obligatorio configurable por local
- **configuracion**: fix(configuracion): habilitar acceso a config del local por permiso, no por esAdmin
- **configuracion**: feat(ui): adaptar menu y pantallas a roles locales
- **transferencias**: fix(security): cerrar fugas operativas entre ubicaciones
- **transferencias**: fix(scope): exigir contexto operativo y vista global explícita
- **usuarios**: feat(ui): adaptar menu y pantallas a roles locales
- **usuarios**: feat(users): permitir gestion y costos por local
- **usuarios**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **categorias**: fix(security): completar aislamiento y permisos por local
- **categorias**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **proveedores**: fix(security): completar aislamiento y permisos por local
- **proveedores**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **roles**: feat(rbac): registrar roles y permisos de sistema
- **roles**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **grupos**: fix(security): endurecer permisos y aislamiento entre grupos y locales
- **locales**: fix(security): endurecer permisos y aislamiento entre grupos y locales


## [2026-07-26] - Actualización: categorias, grupos, locales, pos-ventas, proveedores, roles, usuarios, pos-transferencias, productos, stock, transferencias

### Modificado
- **categorias**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **grupos**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **locales**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **pos-ventas**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **pos-ventas**: feat(combos): módulo de combos exclusivos por local
- **proveedores**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **roles**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **usuarios**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **pos-transferencias**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **pos-transferencias**: feat(combos): módulo de combos exclusivos por local
- **productos**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **productos**: feat(combos): permitir activar y desactivar combos por local
- **productos**: feat(combos): módulo de combos exclusivos por local
- **stock**: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- **stock**: feat(combos): módulo de combos exclusivos por local
- **transferencias**: feat(combos): módulo de combos exclusivos por local


## [2026-07-25] - Actualización: pos-transferencias, pos-ventas, productos, stock, transferencias

### Modificado
- **pos-transferencias**: feat(combos): módulo de combos exclusivos por local
- **pos-ventas**: feat(combos): módulo de combos exclusivos por local
- **productos**: feat(combos): módulo de combos exclusivos por local
- **stock**: feat(combos): módulo de combos exclusivos por local
- **transferencias**: feat(combos): módulo de combos exclusivos por local


## [2026-07-24] - Actualización: auditoria, pos-transferencias, productos, proveedores, stock, pos-ventas

### Modificado
- **auditoria**: feat(auditoria): bitácora de auditoría central por interceptor de Prisma
- **pos-transferencias**: feat(productos,proveedores): visibilidad depósito ↔ locales
- **pos-transferencias**: feat(pos): exigir operario activo para operar el POS
- **productos**: feat(productos,proveedores): visibilidad depósito ↔ locales
- **proveedores**: feat(productos,proveedores): visibilidad depósito ↔ locales
- **stock**: feat(productos,proveedores): visibilidad depósito ↔ locales
- **pos-ventas**: feat(pos): revalidar operario y pedir PIN en modal sin perder la pantalla
- **pos-ventas**: feat(pos): exigir operario activo para operar el POS


## [2026-07-23] - Actualización: pos-transferencias, pos-ventas

### Modificado
- **pos-transferencias**: feat(pos): exigir operario activo para operar el POS
- **pos-ventas**: feat(pos): exigir operario activo para operar el POS


## [2026-06-16] - Actualización: stock, productos

### Modificado
- **stock**: perf: paginar stock deposito en base de datos
- **stock**: perf: paginar stock locales en base de datos
- **stock**: perf: filtrar estados de stock locales en base de datos
- **stock**: refactor: ordenar stock locales sin cambiar comportamiento
- **productos**: fix: asegurar productos del deposito al crear producto


## [2026-06-15] - Actualización: stock

### Modificado
- **stock**: perf: paginar stock locales en base de datos
- **stock**: perf: filtrar estados de stock locales en base de datos
- **stock**: refactor: ordenar stock locales sin cambiar comportamiento


## [2026-06-11] - Actualización: 

### Modificado


## [2026-06-10] - Actualización: productos, pos-ventas

### Modificado
- **productos**: feat: productos — go-to-page, sticky header and optional internal code column
- **pos-ventas**: fix: derive unit price by unidad_medida, not modo_envio, in depot POS
- **pos-ventas**: feat: compact mobile cart with scrollable chips row in depot POS
- **pos-ventas**: feat: show depot stock breakdown (packs + units) in POS search and cart

## [2026-02-13] - Sistema de Auto-documentación

### Agregado
- scripts/update-docs.js — Script de auto-documentación que analiza git log y actualiza docs
- docs/modulos/pos-ventas.md — Documentación del módulo POS Ventas
- docs/ULTIMA-ACTUALIZACION.md — Registro de última actualización del proyecto

## [2026-02-13] - Módulo POS Ventas

### Agregado
- Módulo POS Ventas completo (MVP)
- Búsqueda de productos por código/nombre
- Carrito de venta con edición de cantidades
- Formas de pago: Efectivo, MercadoPago, Débito, Crédito
- Cálculo automático de comisiones (7%)
- Descuento de stock en tiempo real
- Selector de local para admin padre
- API /api/pos-ventas/crear
- API /api/pos-ventas/buscar-producto
- Componentes: BuscadorProductos, CarritoVenta, FormaPago

### Pendiente (Fase 2)
- Búsqueda por voz
- Impresión de tickets (térmico + PDF)
- Turnos y arqueo de caja
- Historial de ventas

## [2025-02-13] - Estandarizacion UI Sunmi

### Agregado
- docs/INCONSISTENCIAS-SUNMI.md - Auditoria completa de 71 problemas
- docs/05-GUIA-ESTILOS-UI.md - Guia oficial de estilos
- SunmiToast para feedback (reemplaza alert)
- color='slate' en SunmiButton

### Modificado
- 13 `<select>` nativos reemplazados por SunmiSelect
- 19 `<input>` nativos reemplazados por SunmiInput
- 40+ archivos: colores hardcodeados migrados al sistema de themes
- Props invalidos eliminados (variant, size, color en separator)
- Labels estandarizados: `text-[11px] text-slate-400 mb-1 block`
- Responsive mejorado en stock y POS transferencias

### Corregido
- `titulo` por `title` en SunmiCardHeader
- `mensaje` por `message` en SunmiTableEmpty
- `border-slate-700` por `border-slate-800` en todo el proyecto
- `text-slate-100` hardcodeado eliminado (heredado del theme)
- `overflow-auto` por `overflow-x-auto` en wrappers de tablas
