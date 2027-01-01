# Módulo: POS Ventas

**Última actualización:** 2027-01-01 03:28
**Archivos principales:** `app/modulos/pos-ventas/page.jsx`, `components/pos-ventas/*`, `app/api/pos-ventas/*`

## Descripción
Punto de venta para ventas al mostrador. Permite buscar productos, armar un carrito de venta, seleccionar forma de pago con cálculo automático de comisiones, y registrar la venta descontando stock en tiempo real.

## Ubicación
- UI: `app/modulos/pos-ventas/page.jsx`
- APIs: `app/api/pos-ventas/crear/route.js`, `app/api/pos-ventas/buscar-producto/route.js`
- Componentes: `components/pos-ventas/BuscadorProductos.jsx`, `components/pos-ventas/CarritoVenta.jsx`, `components/pos-ventas/FormaPago.jsx`


## Caja: apertura, retiro y cierre con relevo

El circuito del dinero físico está documentado aparte, en
[docs/modulos/caja-relevo.md](./caja-relevo.md). Lo esencial para quien toque el
POS:

- El POS **no abre modales** de apertura ni de cierre. "Cerrar Turno" lleva a
  /modulos/pos-ventas/cierres/iniciar y, sin turno, el POS redirige a
  /modulos/pos-ventas/aperturas.
- Un turno tiene **tres** estados operativos. `cierre === null` YA NO significa
  "abierto": un turno que tomó su corte de cierre también lo tiene en null y no
  vende. Usar siempre `estadoDelTurno()` de lib/caja/cierreRelevo.js, o
  `WHERE_TURNO_OPERATIVO` en las consultas.
- Al confirmarse un corte, el POS **suelta el turno y cierra la sesión de
  operario** para que el relevo entre con su PIN. Ver `soltarTurnoCortado` y
  lib/caja/senalCierre.js.
- En el celular los botones de arriba van en su propio renglón y bajan a otro si no
  entran: en uno solo corrían la página de costado y "Cerrar Turno" y "Salir" quedaban
  afuera (2026-12-31). Desde 1024 px, en un renglón como siempre.
- La cookie de operario es del **navegador**, no de la pestaña. Ninguna pantalla
  del cierre puede depender de ella.
- Todo conteo de efectivo va **por denominaciones** y el total lo calcula el
  servidor.

## Funcionalidad principal
- Búsqueda de productos por código de barras o nombre
- Detección inteligente de escáner (velocidad de tipeo < 200ms + Enter)
- El Enter del teclado agrega el primero de la lista solo si esa lista es de lo que dice el campo en ese momento y la búsqueda terminó bien. Si lo escrito cambió, el Enter lo busca en el acto: un código exacto se agrega, y un nombre muestra la lista para que el próximo Enter agregue el primero. Vale también para ofertas y combos (`enterDeLoEscrito.test.mjs`)
- Carrito de venta con edición de cantidades y eliminación de items
- Formas de pago: Efectivo, MercadoPago, Débito, Crédito
- Cálculo automático de comisiones (7% para pagos con tarjeta/MP)
- Descuento de stock en tiempo real al confirmar venta
- Selector de local para admin padre (multi-local)
- Numeración automática de ventas por local

## Dependencias

### Usa
- Locales (localId del usuario o seleccionado)
- Productos (ProductoLocal para búsqueda y precios)
- Stock (StockLocal para validar disponibilidad y descontar)
- Usuarios (autenticación vía /api/me)

### Genera
- Ventas (registro de venta con items, forma de pago, comisiones)

## Cambios recientes
- 2026-12-31: test: el chequeo de kilos sin papel no lista lo que la recepción ya toma en kilos
- 2026-12-31: fix: la lista desplegable pegada al campo, los botones del POS en el celular y «Mercado Pago»
- 2026-12-31: fix(pos): el Enter agrega solo de lo que está escrito
- 2026-12-31: fix: el POS no dice "No se encontraron productos" al repetir la misma búsqueda
- 2026-12-31: fix: «No se encontraron productos» solo cuando la búsqueda terminó
- 2026-12-31: fix: las líneas de separación no salen como cajas
- 2026-12-31: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- 2026-12-31: fix(panel): los accesos no pisan su título, 5,5 con coma, y sin enlaces que no se abren
- 2026-12-31: fix(pos-ventas): «Sin turno asignado» se lee en la barra, y no más «0 ventas $0» al entrar
- 2026-12-31: fix: el fiado cobrado en efectivo se ve con su nombre en el retiro, el cierre y el detalle de la caja
- 2026-12-30: fix: el POS muestra el total del día con la misma regla que el Panel
- 2026-12-30: feat: cobrar un fiado pide con qué pagó, y el efectivo entra a la caja
- 2026-12-28: fix(pos): la ✕ del carrito saca un solo producto y avisa cuál
- 2026-12-28: fix: la caja se abre y se cierra en $0 sin escribir ningún número
- 2026-12-27: fix(pos): el historial del día se filtra por el cajero que vendió, no por la cuenta
- 2026-12-27: fix: el historial del día filtrado por un medio suma solo lo pagado con ese medio
- 2026-12-27: fix(pos): el historial dice lo que se cobró y corregir no acepta un cliente de otro local
- 2026-12-26: fix: una venta anulada no se puede corregir
- 2026-12-25: fix: reintentar "Al depósito" o "Retiro del dueño" no saca la plata dos veces
- 2026-12-21: fix: cada tipo de bloqueo consultivo tiene su espacio de claves (AUD-59)
- 2026-12-21: fix: AUD-60/61/25 — el saldo de puntos no queda negativo y la anulación no se rechaza por los puntos
- 2026-12-21: fix: el costo del renglón de venta lo pone el servidor, desde la ficha (AUD-56)
- 2026-12-20: fix: los puntos de una venta no se pierden si falla su escritura (AUD-42)
- 2026-12-19: fix: el cierre directo no cierra con un retiro en preparación (AUD-55) y la prueba de retiro contra corte acepta los dos órdenes
- 2026-12-19: fix: la anulación toma el stock después de marcar la venta (AUD-22b)
- 2026-12-19: fix: la anulación relee la escala con el stock tomado (AUD-22b)
- 2026-12-19: fix: los puntos de la venta vuelven a ver las categorías (AUD-22)
- 2026-12-19: fix: la venta lee la escala después de tomar el stock (AUD-22)
- 2026-12-18: fix(caja): un Caja +/− reintentado con la misma clave es un solo movimiento (AUD-24)
- 2026-12-18: fix: la recepción con faltante de una venta interna fiada ajusta la cuenta corriente (AUD-41)
- 2026-12-18: test: las huellas de la tanda 14 se toman sin los campos del predicado (AUD-31)
- 2026-12-18: fix: la venta del depósito cuenta piezas con el predicado único (AUD-31)
- 2026-12-18: test: las pruebas de la auditoría 2026-12-18, los defectos sin arreglar marcados todo
- 2026-12-14: fix: la pestaña vieja de una caja no vuelve a cobrar el carrito ya cobrado
- 2026-12-14: fix: el id del cobro sobrevive a una recarga y a otra pestaña de la caja
- 2026-12-14: fix: el servidor no escribe dos veces la misma venta (tickets #1880/#1881)
- 2026-12-10: refactor: borrar el probador viejo del MCP contra la base
- 2026-12-10: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- 2026-12-08: feat: el POS no vende productos inactivos
- 2026-12-07: feat: MCP con previsualizar_* de solo lectura, enlaces con la raíz pública y origen guardado en la caja
- 2026-12-06: feat: anular un pago a proveedor, un gasto o un pago de gasto
- 2026-12-06: fix: anular no se frena por puntos ya gastados, y la corrección ajusta contra lo vigente
- 2026-12-05: fix: anular una venta revierte los puntos y avisa si Tesorería ya verificó la caja
- 2026-12-05: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- 2026-12-05: fix: descartar una venta en espera pregunta y no borra si el chat la cambió
- 2026-12-05: feat: listar, consultar y editar ventas en espera desde el chat
- 2026-12-04: fix: el chip "En espera · N" se ve en el celular y se refresca solo
- 2026-12-04: feat: venta en espera en el POS Ventas y herramienta MCP armar_carrito_pos
- 2026-12-03: fix: corregir venta deja elegir la modalidad como la caja
- 2026-12-03: fix: corregir venta guarda la venta con la misma cuenta que la caja
- 2026-12-02: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- 2026-11-30: feat: Balances usa el selector de fechas de Tesorería, también para el período a comparar — SIN VERIFICAR EN PANTALLA
- 2026-11-30: feat: Auditoría de productos usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- 2026-11-17: fix: el Enter del lector ya no abre el cobro en el POS — SIN VERIFICAR en pantalla
- 2026-11-14: fix: el lector escribiendo en la cantidad del carrito no cambia la línea
- 2026-11-10: refactor: tanda 17 de la regla de unidades — bultos y sueltas, la pieza de fiambre y el menor % salen de la pieza única — SIN VERIFICAR en pantalla
- 2026-11-05: refactor: el buscador y la corrección del POS cuentan con la pieza única (regla de unidades, tanda 14)
- 2026-11-05: refactor: pedidos y pos-transferencias cuentan con la pieza única (regla de unidades, tanda 9)
- 2026-11-05: refactor: el POS de venta divide con la pieza única (regla de unidades, tanda 8)
- 2026-11-04: feat: los componentes de combo congelan su N (migración aditiva)
- 2026-11-04: feat: tercer nivel de empaque, tanda 8 — el suelto como un resultado más del POS
- 2026-11-04: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- 2026-11-04: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- 2026-11-03: feat: la venta descuenta en tres escalas y cobra el suelto en el servidor (camino del suelto por la ruta SIN VERIFICAR)
- 2026-11-03: refactor: embudo de la escala para el tercer nivel de empaque
- 2026-11-01: refactor: borrar los turnos y cierres viejos; /modulos/turnos-y-cierres queda como el único lugar
- 2026-10-29: fix(productos): el buscador del catálogo busca como la caja
- 2026-10-28: fix(pos-ventas): consumo del personal en dos renglones y con kilo decimal (descuento SIN VERIFICAR en Postgres)
- 2026-10-26: fix(transferencias): cada línea del ticket sale como Posventa imprime esa venta —bultos en bultos, sueltas aparte, sin prefijo—
- 2026-10-26: fix(transferencias): el ticket POS imprime cada línea como una venta —presentación, cantidad, costo y subtotal— con el total valorizado
- 2026-10-24: feat(turnos): Turnos y cierres, nueva y anterior, solo para dueño y admin — SIN VERIFICAR en pantalla
- 2026-10-20: feat: control de stock — lo contado sale del chip, un código muestra solo ese producto y el texto se busca como en la caja (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: Control de stock es la pantalla de Stock con un campo "Contado" por tarjeta (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: Stock encuentra por el código propio del local con el buscador de la caja
- 2026-10-19: feat: Finanzas → Sueldos, sección propia con pagos atados a empleados del local (pantalla SIN VERIFICAR en navegador)
- 2026-10-19: fix: el horario del turno operativo no corta la venta; se saca el bloqueo por fin de turno
- 2026-10-19: feat: sesión de PIN sin vencimiento por reloj y cierre de caja al terminar el turno
- 2026-10-19: fix: cerrar la caja cierra la sesión de PIN del operador en todos los dispositivos
- 2026-10-17: fix: el ticket de una transferencia nacida de una venta imprime las líneas de la venta
- 2026-10-16: fix: el ticket de transferencia ya no desborda el papel y usa solo lo de Posventa
- 2026-10-16: fix: el ticket POS de Transferencias sale con la pieza de Posventa
- 2026-10-16: feat: rediseño de Pagar en el POS (SIN VERIFICAR en pantalla)
- 2026-10-16: feat: Pagar no saca más efectivo del que hay en la caja
- 2026-10-15: feat: operadores y empleados son de un local (SIN VERIFICAR en pantalla)
- 2026-10-15: feat(empleados): empleados del local, y el consumo del personal pasa a Pagar — SIN VERIFICAR en pantalla
- 2026-10-15: feat(pos): consumo del personal en el cobro, Pagar en escritorio y foto del gasto — SIN VERIFICAR en pantalla
- 2026-10-15: feat(pos): consumo del personal y foto del ticket de un gasto — servidor
- 2026-10-15: feat(caja): Pagar desde el POS con pagos clasificados y compras por cargar — SIN VERIFICAR en pantalla
- 2026-10-14: fix(caja): ninguna caja sin operador ni compartida; cierre forzado — SIN VERIFICAR en pantalla
- 2026-10-13: fix: POS — el escáner agrega solo por código exacto
- 2026-10-13: fix: POS — aviso bloqueante al escanear un código sin producto
- 2026-10-13: fix: "Retirar" aparece siempre que haya caja abierta
- 2026-10-13: fix: el cierre se confirma con retiro $0 declarado ("No queda nada para retirar")
- 2026-10-10: fix(ventas): anular una venta con su turno cerrado, con el ajuste en ese turno
- 2026-10-10: fix(ventas): volver a poder anular una venta común del mostrador
- 2026-10-05: feat: corregir el turno operativo de la caja abierta desde el POS
- 2026-10-05: feat: transición por local al turno operativo y turnos sin ventana válidos
- 2026-10-05: feat: el turno operativo se reconoce por la ventana del local y la fecha es la de su jornada
- 2026-10-04: fix: Auditoría POS muestra el turno operativo guardado, no una franja por hora
- 2026-10-04: feat: turno operativo elegido al abrir caja y Tesorería verificada por turno
- 2026-10-04: feat: la lectura canónica de Tesorería
- 2026-10-04: fix: Caja +/− valida y escribe con el turno tomado
- 2026-10-03: fix: el cierre directo congela lo que de verdad quedó en el turno
- 2026-10-03: refactor: el comentario del cobro descartado vuelve sobre su rama
- 2026-10-03: fix: una venta no entra en una caja que ya tomó el corte (R2c)
- 2026-10-03: fix: sin PIN el POS espera el PIN en vez de mandar a abrir caja
- 2026-10-03: fix: un fallo inesperado de la sincronización offline se informa como error
- 2026-10-03: fix: el rechazo de una venta offline no revela stock que el local oculta
- 2026-10-03: feat: POS sin conexión real, con sincronización automática y cierre protegido
- 2026-10-03: feat: revisión y descarte de cobros offline que no pudieron ser venta
- 2026-10-03: fix: el cobro offline rechaza textos que la base no guarda y ids con coerción
- 2026-10-03: fix: el registro offline espera a crear y rechaza lo que la columna no guarda
- 2026-10-03: feat: registrar cobros offline y atarlos a su venta en crear
- 2026-10-03: fix(pos): un mismo cobro conserva su clientTxnId, y la venta offline solo se da por guardada si quedó en la cola
- 2026-10-03: fix(pos-ventas): dos reintentos simultáneos de la misma venta no devuelven "concurrencia"
- 2026-10-03: fix(caja): una venta offline se escribe sola solo en su turno original, vigente y con el PIN de su dueño
- 2026-10-02: fix(caja): el resumen de un turno es de su caja, como sus ventas y movimientos
- 2026-10-02: fix(caja): la bandeja de cierres pendientes no reparte el token de otra caja
- 2026-10-02: fix(auditoria-pos): la pantalla de Cajas no netea las diferencias
- 2026-10-02: feat(pos): el POS sigue la caja del operador y el carrito no cruza de caja
- 2026-10-02: feat(caja): cada operador opera solo su caja, aunque compartan la cuenta
- 2026-10-02: feat(caja): la caja abierta se identifica por operador — migración con guardia
- 2026-09-30: feat(stock): cada movimiento del Libro de Stock nombra su documento
- 2026-09-29: feat(finanzas): núcleo de Gastos — el gasto de una ubicación y sus pagos
- 2026-09-26: feat(caja): motor auditado de corrección histórica, con ensayo en seco
- 2026-09-26: feat(caja): la apertura sin sobre también frena el error ×1000
- 2026-09-26: feat(caja): frenar el error ×1000 del desglose de billetes
- 2026-09-26: feat(caja): cerrar sin conteo un corte vencido, y las pantallas que lo leen
- 2026-09-26: fix(ventas): la corrección completa exige el turno ABIERTO, no solo sin cierre
- 2026-09-26: fix(caja): el cierre clásico ya no cierra un turno con el corte tomado en el medio
- 2026-09-26: fix(caja): un corte vencido no se cancela aunque nadie lo haya marcado
- 2026-09-16: fix(pos): el cobro en efectivo vuelve a abrir el modal de vuelto
- 2026-09-16: fix(pos): la grilla de botones de medio queda pareja y alineada
- 2026-09-14: test: las enumeraciones de los candados ven lo que todavía no se commiteó
- 2026-09-06: test: los fixtures traen comisionPendiente, que es lo que trae una venta real
- 2026-09-06: fix(pos): comisionEsExacta falla cerrado y todos los consumidores quedan cubiertos
- 2026-09-06: fix(auditoria): un backtick adentro de la plantilla SQL la cerraba
- 2026-09-06: feat(pos): la comision sin configurar deja de ser un 7 inventado
- 2026-09-05: fix(configuracion-pos): distinguir "sin procesador" de "todavia no elegi"
- 2026-09-05: fix(candados): repuntar el de reglas del POS y corregir uno mio que afirmaba mal
- 2026-09-05: feat(configuracion-pos): las cuatro pantallas del diseno aprobado
- 2026-09-05: fix(medios): una sola regla para no quedarse sin medios, y contrato explicito para editar un default
- 2026-09-05: feat(pos): los botones de cobro salen de la configuracion del local
- 2026-09-05: feat(pos): API de medios de cobro y permiso config_local.medios_cobro
- 2026-09-05: feat(pos): medios de cobro configurables por local — schema y dominio
- 2026-09-04: fix(pos): el ticket imprime lo que se cobro, y una venta desfasada se rechaza SIN VERIFICAR
- 2026-09-04: feat(pos): el cajero ve el total de cada medio antes de elegir SIN VERIFICAR
- 2026-09-04: feat(pos): la venta resuelve la oferta y el recargo en el servidor SIN VERIFICAR
- 2026-08-31: feat(pos): el stock vuelve a verse si el local lo pidió, y solo entonces
- 2026-08-31: fix(pos): ocultar stock de la venta
- 2026-09-01: fix(pos): ocultar stock de la venta
- 2026-08-31: fix(pos): ampliar el tiempo de la venta interna medida
- 2026-08-05: fix(caja): ningún proceso de caja pendiente queda oculto
- 2026-08-05: fix(caja): ningún proceso de caja pendiente queda oculto
- 2026-08-05: fix(caja): ningún proceso de caja pendiente queda oculto
- 2026-08-04: refactor(caja): la grilla del cambio vuelve a un modal
- 2026-08-04: fix(caja): textos que la validación por navegador destapó
- 2026-08-04: feat(caja): el retiro de recaudación toma un corte congelado
- 2026-08-04: feat(caja): el cierre separa el cambio antes del corte
- 2026-08-04: fix(caja): el tercer estado del turno llega a listados, detalle y auditoría
- 2026-08-04: fix(caja): la reserva de un cambio pertenece a la PERSONA, no al dispositivo
- 2026-08-04: feat(caja): la apertura de caja pasa a ser física, por denominaciones y con relevo
- 2026-08-04: feat(caja): comparar el cambio recibido por denominación, no solo por total
- 2026-08-04: feat(caja): el cierre pasa a ser una pantalla propia y libera el POS al cortar
- 2026-08-04: feat(caja): piezas compartidas del cierre — paneles, borrador por token y aviso entre pestañas
- 2026-08-04: fix(caja): un turno cortado deja de ser "abierto" para todos los consumidores
- 2026-08-04: feat(caja): motor del cierre con relevo — corte, confirmación y cambio pendiente
- 2026-08-04: feat(caja): el efectivo contado sale solo del conteo por denominación
- 2026-08-04: fix(caja): alinear las grillas del retiro y mostrar los movimientos de caja
- 2026-08-04: fix(caja): serializar los retiros de una misma caja con lock de fila
- 2026-08-04: fix(caja): unificar la terminología del cambio y separar cerrar de guardar
- 2026-08-04: feat(pos-ventas): el retiro pasa a ser una sola pantalla, sin pasos
- 2026-07-30: fix(reportes): mejorar resumen y unidades del comprobante
- 2026-07-29: fix(reportes): paginar comprobantes y ampliar corrección de ventas
- 2026-07-28: feat(productos): codigo de barras propio por ubicacion
- 2026-07-28: fix(pos): enviar importe de servicios variables al cobrar
- 2026-07-27: fix(pos): reconstruir consumo legacy y mejorar editor de corrección
- 2026-07-27: feat(pos): corrección de ventas completa con beta controlada
- 2026-07-27: fix(pos): usar día de Argentina en historial y estadísticas
- 2026-07-27: style(pos): mejorar iconos de medios de pago
- 2026-07-27: style(pos): agregar iconos a medios de pago
- 2026-07-27: fix(pos): robustecer division de pagos en dispositivos moviles
- 2026-07-27: fix(pos): simplificar division de pagos
- 2026-07-27: feat(pos): simplificar flujo de cobro
- 2026-07-27: feat(pos): agregar servicios de importe variable
- 2026-07-26: feat(pos): agregar pagos múltiples por venta
- 2026-07-26: fix(pos): aislar "vender sin stock" por local en el buscador
- 2026-07-26: feat(operario): operario obligatorio configurable por local
- 2026-07-26: fix(security): cerrar fugas operativas entre ubicaciones
- 2026-07-26: fix(operadores): eximir dueño local con alcance seguro
- 2026-07-26: feat(config): agregar configuracion persistente por local
- 2026-07-26: fix(security): endurecer permisos y aislamiento entre grupos y locales
- 2026-07-26: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-23: feat(pos): revalidar operario y pedir PIN en modal sin perder la pantalla
- 2026-07-23: feat(pos): exigir operario activo para operar el POS
- 2026-07-23: feat(pos): exigir operario activo para operar el POS
- 2026-06-10: fix(fiambre): stock operativo del deposito en PIEZAS para fiambre fijo por pieza
- 2026-06-10: fix(fiambre): mostrar piezas reales en depósito y topar carrito por piezas
- 2026-06-10: fix: derive unit price by unidad_medida, not modo_envio, in depot POS
- 2026-06-10: feat: compact mobile cart with scrollable chips row in depot POS
- 2026-06-09: feat: show depot stock breakdown (packs + units) in POS search and cart
- 2026-06-09: feat: allow unit remnant sales in depot POS
- 2026-05-29: fix: decrement stock by factor_pack when selling pack from warehouse
- 2026-05-27: feat(ui): aplicar patrón de buscador con lupa, --pos-link y pulse-neon en POS-ventas
- 2026-05-27: style(ui): aplicar color --pos-link a date inputs, selects y botones de filtro en auditoria, compras, reportes, transferencias y turnos
- 2026-05-26: feat: require customer in POS by context
- 2026-05-26: feat: add secondary barcode support for products
- 2026-05-13: feat: improve voice product search matching
- 2026-05-13: fix: show customer name on POS ticket
- 2026-05-13: fix: show newest POS cart items first
- 2026-05-13: fix: preserve POS product unit when applying price lists
- 2026-05-12: feat: apply customer price lists in POS
- 2026-05-06: fix: mostrar productos sin stock en POS
- 2026-04-27: feat(pos-ventas): mejoras en venta, apertura/cierre de turno y modales
- 2026-04-27: feat(auditoria-pos-ventas): nuevos módulos cajas, balances, productos, turnos y operadores
- 2026-03-11: docker
- 2026-03-11: pos3
- 2026-03-11: pos2
- 2026-03-11: docker
- 2026-03-11: pos3
- 2026-03-11: pos2
- 2026-03-07: print1
- 2026-03-07: imp1
- 2026-03-07: impresorafin1
- 2026-03-06: impresionfin
- 2026-03-06: print ok
- 2026-03-06: agrega impresion termica nativa con print-server y configuracion en ERP
- 2026-03-05: fix: sincronizar ProductoLocal del deposito al editar base
- 2026-03-05: Fix turnos resumen: separar FIADO de efectivo/digital/comisiones
- 2026-03-05: P1 Turnos: X/Z report + imprimir Z + resumen incluye fiado
- 2026-03-05: P0 Turnos: ventas requieren turno + módulo Turnos + permisos
- 2026-03-05: fix: sincronizar ProductoLocal del deposito al editar base
- 2026-03-05: fix: sincronizar ProductoLocal del deposito al editar base
- 2026-03-03: Stock negativo configurable + motivos obligatorios + auditoria + pedidos deposito + configuracion UI
- 2026-03-02: security(scope): validar ownership turnoId en resumen
- 2026-03-02: security(rbac): cerrar endpoints sin auth + admin guards + permiso pos.usar
- 2026-03-02: feat: mejoras POS + sidebar overflow fix + redondeo precios
- 2026-03-01: Refactor UI Sunmi + fixes stock/productos + mejoras UX
- 2026-03-01: refactor: normalización theme-safe completa — eliminar tokens Tailwind hardcoded
- 2026-02-17: feat(permisos): sidebar y paginas 100% por permisos
- 2026-02-17: fix(migrations): corregir migracion userId MovimientoCuenta
- 2026-02-17: feat(clientes): import PRO, export PDF, merge duplicados
- 2026-02-16: feat: sistema de puntos de fidelidad nivel 1
- 2026-02-16: feat: descuentoPorcentaje en clientes/tags + descuento automatico en POS
- 2026-02-16: feat: sistema de puntos de fidelidad nivel 1
- 2026-02-16: feat: descuentoPorcentaje en clientes/tags + descuento automatico en POS
- 2026-02-15: feat(pos): fullscreen cliente picker + allow selecting anytime
- 2026-02-15: feat(pos): add cliente selector dropdown in ModalCliente
- 2026-02-15: feat(pos): fullscreen cliente picker + allow selecting anytime
- 2026-02-15: feat(pos): add cliente selector dropdown in ModalCliente
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: refactor: limpiar layout POS - historial a modal, stats en header
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-13: fix: corregir sistema de comisiones - comision bancaria como costo interno
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: refactor: eliminar ProductosFavoritos y corregir keys en CarritoVenta
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: fix: corregir key y campo precio en ProductosFavoritos
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: fix: convertir BigInt a Number en API favoritos para evitar error de serialización
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: feat: POS Ventas Fase 4 - Sistema de turnos de caja con apertura, cierre y arqueo
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: feat: agregar modelo Cliente y selector en POS Ventas
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: feat: POS Ventas Fase 3 - descuentos, stats del dia, historial
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: fix: usar $queryRaw en API favoritos POS Ventas
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: feat: POS Ventas Fase 2 - voz, vuelto, impresion, favoritos, shortcuts
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: optimizar UI POS Ventas, eliminar duplicaciones
- 2026-02-13: responsive mobile POS Ventas
- 2026-02-12: Agregar selector de local para admin padre en POS Ventas
- 2026-02-12: Crear modulo POS Ventas (MVP Fase 1)
- 2026-02-13: Agregado selector de local para admin padre en POS Ventas
- 2026-02-13: Creación inicial del módulo POS Ventas (MVP Fase 1)

## Comprobante de venta — implementación compartida (`lib/pos-ventas/`)

La generación del comprobante vive acá porque la comparten el ticket en vivo del POS y el detalle de ventas de Reportes. **Es una sola implementación, no dos.**

- `lib/pos-ventas/generarTicketPDF.js` — comprobante A4 paginado. Lo usan por igual la acción "PDF" (descarga) y "Compartir" (`output: "blob"`, con fallback a descarga si el dispositivo no soporta la Web Share API): el archivo descargado y el compartido son el mismo documento. Nombre: `venta-{numero}[-copia].pdf`.
- `lib/pos-ventas/presentacionLinea.js` — helper único de etiqueta de presentación y formato de cantidad.
- `lib/pos-ventas/imprimirTicketTermico.js` — impresión térmica, camino aparte, con su propia marca de copia.

### Flujo: medir → planificar → dibujar
No se dibuja al vuelo. Primero se **mide** cada fila (líneas del nombre según el wrap, alto de la presentación, desglose del servicio) y el bloque de resumen; después se **planifica** el reparto en páginas (`planificarPaginas`, exportada y testeada aparte); recién entonces se **dibuja**. Es lo que permite garantizar que ninguna fila se corte entre páginas y decidir dónde va el resumen antes de pintar nada.

### Paginación
- Tantas páginas A4 como hagan falta; ninguna fila se parte entre páginas.
- El encabezado de columnas se repite completo en cada página con productos, sobre un divisor de fondo suave.
- Pie por página: `Ticket #N · Página X de Y`, escrito en una segunda pasada cuando ya se conoce el total.
- Totales y "Gracias por su compra" aparecen **una sola vez**, al final.
- **Regla contra la página huérfana de totales:** la hoja que lleva el resumen exige al menos 40 mm de productos; si no llega, se bajan filas del final de la página anterior hasta alcanzarlo, siempre que las filas movidas más el resumen entren y que la página anterior conserve al menos una fila. Solo mueve índices: no corta, no duplica, no reordena y no toca importes. Ejemplo: 30 ítems pasó de `29 productos | 1 producto + total` a `24 productos | 6 productos + resumen`. Un "Resumen de la venta" en página propia queda como *fallback excepcional*, para cuando el bloque no admita ni una fila.

### Columnas
```
Producto | Presentación | Cantidad | Precio | Subtotal
```
El nombre admite hasta dos líneas con wrap y se corta con puntos suspensivos. La presentación tiene columna propia de ancho fijo (no va debajo del nombre). Cantidad, precio y subtotal a la derecha.

### Presentaciones y cantidades
`presentacionLinea.js` resuelve etiqueta y unidad desde el descriptor `deposito` que ya devuelve el detalle (`modo`, `factorPack`, `unidadMedida`) más el flag `esServicio`. No infiere nada del nombre del producto.

| Condición | Presentación | Cantidad |
|---|---|---|
| `modo === PIEZA` (gana sobre kg) | `Pieza` | `1 pz`, `4 pz` |
| `unidadMedida === "kg"` | `Kg` | `1 kg`, `1,920 kg`, `3,285 kg` |
| `modo === PACK` + `factorPack > 1` | `Pack xN` | `1 pack`, `3 packs` |
| `modo === PACK` + `unidadMedida === "cajon"` | `Caja xN` | `2 cajas` |
| `modo === UNIDAD` / `modo_envio SOLO_UNIDAD` | `Unidad` | `3 u`, `20 u` |
| `esServicio` | `Servicio` | según el contrato del servicio |
| sin datos suficientes | `—` (neutro) | solo el número |

- Los productos por peso **nunca** se muestran como unidades: la fuente es `unidad_medida` del producto.
- En el carrito, una coma no puede convertir 3,5 en 35: por unidad, las cifras después de la coma no cuentan (queda 3); por kilo, son los decimales (`components/sunmi/campoCantidadConComa.test.mjs`).
- Formato es-AR: coma decimal, punto solo para miles. Enteros sin decimales (nunca `3,000`); en kg, con parte fraccionaria se muestran los tres decimales (`1,920`).
- El factor no se inventa: si `factor_pack` falta o no es mayor a 1, la etiqueta queda en `Pack` sin `xN`.
- No hay campo que distinga **Bulto** de Pack (el enum `UnidadMedida` es `unidad | pack | cajon | kg`), así que `Pack xN` es el fallback neutral y `Caja xN` solo aplica a cajones.

### Encabezado y resumen
Título `COMPROBANTE DE VENTA`; en reimpresiones se aclara `Copia del comprobante` de forma secundaria (ya no se usa "REIMPRESIÓN — COPIA" como título principal). Debajo: origen (`Origen (Depósito)` / `Origen (Local)` solo si la venta lo informa, `Origen:` neutro si no), destino (cliente o `Consumidor final`), documento, ticket, fecha, vendedor, forma de pago, estado y `Venta corregida · versión N`.

El resumen lleva separador, etiquetas a la izquierda e importes a la derecha con el TOTAL destacado: subtotal, descuento si existe, desglose de pagos con nombres legibles (Efectivo, Débito, Crédito, Mercado Pago, Transferencia, Cuenta corriente), TOTAL, comisión bancaria y neto recibido. Un único pago en efectivo por el total no genera desglose redundante.

El ticket en vivo del POS no envía los campos nuevos (`origenEsDeposito`, `estado`, `correccion`, `deposito` por línea): en ese caso el comprobante degrada a presentación neutra en vez de inventar datos.

### Tests
`lib/pos-ventas/generarTicketPDF.test.mjs` (28) parsea el PDF real y verifica paginación, encabezado repetido, columnas, unidades, colisiones entre columnas medidas con el ancho real del texto, totales una sola vez y equivalencia entre descargado y compartido. `lib/pos-ventas/presentacionLinea.test.mjs` (17) cubre etiquetas y formato de cantidades.

## APIs
### Endpoints
- **POST** `/api/pos-ventas/crear` - Registra una venta nueva. Recibe: localId, formaPago, items[], descuento?, comision?. Crea registro de Venta y descuenta StockLocal en una transacción.
- **GET** `/api/pos-ventas/buscar-producto?q=&localId=` - Busca productos por código de barras (exacto) o nombre (parcial). Retorna hasta 10 resultados con stock > 0.

### Consume
- `GET /api/me` - Obtener usuario autenticado
- `GET /api/locales/listar` - Listar locales disponibles

## Componentes
- **BuscadorProductos**: Búsqueda con soporte de escáner de código de barras, debounce 300ms, muestra nombre/código/precio/stock
- **CarritoVenta**: Tabla de productos agregados con edición de cantidad (respeta stock máximo), subtotales, eliminación individual y limpieza total
- **FormaPago**: Selector de 4 métodos de pago, cálculo dinámico de comisión (7%), botón COBRAR Y FINALIZAR

## Permisos requeridos
- Acceso al módulo POS Ventas
- Usuario autenticado con localId asignado (o admin padre para multi-local)

## Estado actual
- ✅ Implementado: Búsqueda de productos, carrito de venta, formas de pago, comisiones, descuento de stock, selector de local admin, API crear venta, API buscar producto
- ⏳ Pendiente: Búsqueda por voz, impresión de tickets (térmico + PDF), turnos y arqueo de caja, historial de ventas
- 🐛 Bugs conocidos: Ninguno reportado

## Próximos pasos
- [ ] Búsqueda por voz
- [ ] Impresión de tickets (térmico + PDF)
- [ ] Turnos y arqueo de caja
- [ ] Historial de ventas
- [ ] Devoluciones
- [ ] Descuentos por porcentaje o monto fijo

## Flujo

```
1. Usuario accede a POS Ventas
2. Si es admin padre → selecciona local
3. Busca producto por escáner o nombre
4. Selecciona producto → se agrega al carrito
5. Ajusta cantidades si es necesario
6. Selecciona forma de pago
7. Sistema calcula comisión automáticamente
8. Click en "COBRAR Y FINALIZAR"
9. API crea Venta + descuenta StockLocal (transaccional)
10. Carrito se limpia, muestra mensaje de éxito
```

## Auditoría POS Ventas (V1, solo lectura)

- **Ruta UI:** `app/modulos/auditoria-pos-ventas/page.jsx` → `/modulos/auditoria-pos-ventas`
- **APIs:** `app/api/auditoria-pos-ventas/*` (resumen, turnos, medios, productos, tickets)
- **Permiso:** `reportes.ver` · Local solo desde contexto activo (`resolveLocalAndGrupo`)
- **Datos:** agregados desde `Venta` / `VentaDetalle` / `Turno`; comisión por producto prorrateada (derivada, no persistida)

---
*Documento generado automáticamente. No editar manualmente.*
