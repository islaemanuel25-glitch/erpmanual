# Módulo: Reportes de Ventas

**Última actualización:** 2026-12-27 18:19
**Archivos principales:** `app/modulos/reportes-ventas/*`, `components/reportes-ventas/*`, `app/api/reportes-ventas/*`, `lib/reportes-ventas/*`

## Descripción
Análisis de ventas del período con resumen financiero, desglose por forma de pago y productos más vendidos, más el listado venta por venta (o agrupado por cliente). Desde el listado se entra al detalle completo de cada venta ("Ver venta"), y desde ahí a la corrección de la venta.

Todo el flujo son **páginas navegables reales**: no hay modales grandes ni overlays. El flujo modal anterior (detalle y revisión de corrección dentro de `SunmiModalLayout` / `createPortal` con `fixed inset-0 z-[10000]`) fue eliminado. Se conservan solo modales chicos: corrección simple y confirmaciones.

## Ubicación
- Listado: `app/modulos/reportes-ventas/page.jsx`
- Detalle "Ver venta": `app/modulos/reportes-ventas/[ventaId]/page.jsx`
- Corrección completa: `app/modulos/reportes-ventas/[ventaId]/corregir/page.jsx`
- APIs: `app/api/reportes-ventas/general`, `listado`, `por-cliente`, `detalle/[id]`
- Componentes: `components/reportes-ventas/VentaDetalleAdmin.jsx`, `AccionesTicket.jsx`, `ReporteVentasPorCliente.jsx`, `EditorVentaCorreccion.jsx`, `LineaEditableCard.jsx`
- Helpers puros: `lib/reportes-ventas/returnParams.js`, `correccionDirty.js`, `modoLineaDeposito.js`

## Funcionalidad principal

### Listado (`/modulos/reportes-ventas`)
- Filtros compactos en una franja: el selector de período de Tesorería (Día / Semana / Mes / Otro con ‹ ›) y la forma de pago, sin título propio (el shell ya dice "Ventas"). Desde el 2026-12-02 no hay "Generar reporte": el reporte se carga solo al entrar, con la semana en curso, y cada vez que cambia el período o la forma de pago; si llegan dos respuestas, gana la del último pedido. *(verificado en código y en `components/reportes-ventas/cargaSolaYVolver.test.mjs`)*
- Resumen financiero en cards con icono y color semántico: ventas, total bruto, comisiones, neto recibido y ganancia neta (destacada)
- Desglose por forma de pago (tabla)
- Ventas del período con dos vistas en tabs segmentadas:
  - **Por venta**: tabla en desktop (cliente protagonista y ticket como referencia secundaria, local + cajero, ítems, forma de pago, estado, total) y cards en móvil. Paginación de 50
  - **Por cliente**: acordeón por cliente con total acumulado, tickets y última compra; al expandir pide y muestra las unidades, el desglose de pagos y los tickets. Ver "La vista Por cliente" más abajo.
- Productos más vendidos con margen coloreado por tramo
- Badges de estado (Cobrado / Pendiente) y de venta corregida con su versión

### Listado en el celular (debajo de md, desde el 2026-12-02)
Rediseño aprobado en Figma (`uKqV9nKnR7pfzNfi6wTWbx`, página "Reportes de ventas"), en `components/reportes-ventas/ReporteVentasCelular.jsx`. La página elige en el código qué dibuja: de md para arriba, exactamente lo de la computadora; abajo, estas secciones. *(verificado en código y en `components/reportes-ventas/celularRediseno.test.mjs`)*
- Sin el desplegable de forma de pago: el reporte del celular es siempre de todas las formas.
- Resumen: seis `SunmiTarjetaMetrica` de a dos en `tamano="compacto"`, con el signo pegado al rótulo y su explicación —ventas, total bruto, − comisiones, = neto recibido, − costo de mercadería (`totalCostos` de la ruta general), = ganancia neta—. Rótulo de 13 px, importe de 17 px en un renglón (el más largo baja a 15 px a 360 px de ancho, medido), explicación de 11 px.
- Desglose: una tarjeta por forma de pago con su parte de lo vendido (total de la forma sobre el total bruto, redondeado). Nombre a la altura del título de la sección, total de 15 px en un renglón, renglones de comisión y neto de 13 px.
- El título de sección (`SunmiTituloSeccion`) mide 15 px debajo de md, como en Figma, desde `cb47b12`; antes medía 12,25 px. *(verificado en código y en `lib/sunmi/tituloSeccionTamano.test.mjs`)*
- Ventas: cada venta es una tarjeta con la hora y el día (`horaAR`, `fechaCortaAR`) adelante; arriba de la lista, `SunmiChipsFiltro` con las formas del desglose, que filtran SOLO la lista por el servidor y viajan en la URL (`formaLista`). Paginado con `SunmiPaginador`.
- Productos en renglones, con los cortes de margen de la tabla (30 y 15) y tres chips (Figma 183:454): «Más vendidos» (los 20 de más total vendido), «Menos margen» y «Más margen». Las de margen salen de TODOS los productos del período, sin los vendidos en una sola venta, y muestran 20; con menos margen, la pérdida queda primero. Las tres listas las arma la ruta (`productosPorOrden`); el chip viaja en la URL (`productos`) y se conserva al volver de una venta. El renglón suma «Descuento», «Recargo» y «Comisión» solo cuando no son cero. *(verificado en código y en `celularRediseno.test.mjs`)*

### Ganancia y margen por producto (desde el 2026-12-02)
En `lib/reportes-ventas/rentabilidadProductos.js`, que usan la ruta general, la tabla de computadora y el celular. *(verificado en código, en `rentabilidadProductos.test.mjs` y contra Postgres local con ventas hechas por la ruta del POS)*
- Lo cobrado por un producto = su línea − su parte del descuento + su parte del recargo; ganancia = lo cobrado − su parte de la comisión − su costo; margen = ganancia / lo cobrado.
- Cómo lo guarda el ERP: la línea (`VentaDetalle.subtotal`) no trae ni descuento ni recargo; el descuento va en `Venta.descuento` y solo se aplica a la mercadería; el recargo va aparte en `Venta.recargoPagoImporte` (total = subtotal − descuento + recargo); la comisión se congela por pago en `VentaPago.comision`, y su suma en `Venta.comisionBancaria`. `VentaDetalle.comisionLinea` se prorratea contra el total con recargo y por eso no suma la comisión de la venta cuando hay recargo.
- El descuento se reparte entre la mercadería y el recargo y la comisión entre todas las líneas, según lo que pesó cada una. Una mixta reparte su comisión total igual.
- La suma de las ganancias por producto da la ganancia neta del resumen, también en las ventas corregidas desde el 2026-12-03 (ver "Corrección completa: la cuenta que se guarda").
- Desde el 2026-12-03, en una venta corregida el recargo se lee del total (lo que tiene de más sobre subtotal − descuento), no de la marca de corregida. La corrección completa lo deja en cero como antes; la **simple** (cliente, observaciones, referencia) también marca `corregida` pero no toca el total, y hasta ese día perdía el recargo en la ganancia de sus productos: una venta con crédito de 5.300 + 530 de recargo, corregida por la simple, contaba el recargo en cero. *(verificado en `rentabilidadProductos.test.mjs` y contra Postgres local con la venta hecha por la caja y la corrección simple por su ruta)*

### Qué pasó y por qué, en un producto con pérdida (desde el 2026-12-03)
En `lib/reportes-ventas/porQuePerdio.js`: el servidor arma el texto y lo manda en `perdida` de cada producto con ganancia negativa; el celular lo muestra debajo del renglón, en las tres listas, con fondo rojo suave (`sunmi-state-danger-soft`) y texto rojo. La computadora no lo muestra. *(verificado en código, en `porQuePerdio.test.mjs`, en `celularRediseno.test.mjs` y contra Postgres local con una recepción, una oferta, la ficha y la caja)*
- El qué, el primero que se cumpla: vendido debajo del costo (precio promedio con el descuento restado y sin recargo, contra el costo promedio); el descuento se comió la ganancia (sin él daba cero o más); la comisión se comió la ganancia. "Descuento y comisión juntos" no existe: si no está debajo del costo, la comisión sola siempre alcanza.
- El porqué de "debajo del costo", línea por línea: se vendió en oferta (`VentaDetalle.ofertaId`); subió el costo el día tal, de cuánto a cuánto, y el precio no se actualizó (Libro de Costos, `CostoBaseVersion`, contra `precioNormal`, el precio de lista de ese día); el costo cargado parece mal (el de la venta es el doble o más que el de hoy o que el precio de lista: `UMBRAL_COSTO_SOSPECHOSO`). Un "aumento" del doble o más se toma como costo mal cargado. Con causas distintas se nombra la que perdió más plata y se agrega "y otras".
- Se lee solo la historia de la ficha porque la caja congela el costo de la línea desde `ProductoBase.precio_costo` (`lib/pos-ventas/mapasDeProductos.js`), no desde el costo propio del local. *(verificado en código)*
- No se ofrece "el precio se cambió a mano en la caja": la caja no tiene esa acción y nada lo guarda. *(verificado en código: el reducer del POS)*
- El libro se consulta una vez, solo por las fichas vendidas por debajo del costo sin oferta. Medido en local: la consulta sola ~1 ms y la ruta entera 7 ms con 13 ventas. *(medido, sin datos de producción)*

El listado filtra por forma de pago con la misma regla que el resumen (`condicionDeMedio`: una venta con al menos un pago de ese medio), desde el 2026-12-02; antes comparaba la columna `formaPago` y una venta mixta no aparecía bajo ninguno de sus medios. *(verificado en código, en `lib/reportes-ventas/condicionDeMedio.test.mjs` y contra Postgres local)*

La ganancia neta del resumen es la suma de `Venta.gananciaNeta`, que al crear y al corregir una venta se guarda como neto − costo. *(verificado en código: `app/api/pos-ventas/crear/route.js` y `lib/pos-ventas/motorCorreccion.js`, `cuentaDeLaVentaCorregida`)*

### Corrección completa: la cuenta que se guarda (desde el 2026-12-03)
La venta corregida se guarda con la misma cuenta que la caja, con sus piezas y no con copias: el descuento es el de la venta (la pantalla no lo edita, y si lo corregido no lo cubre la corrección no sigue); la condición de cobro de cada pago sale de `resolverTenders`; el recargo y el total, de `recargoYTotal` (`lib/ofertas/motorVenta.js`, los pasos 9 a 12 de la caja); la comisión, de `aplicarComisionesResueltas`; ganancia bruta = total sin recargo − costo y neta = neto − costo. Lo arma `cuentaDeLaVentaCorregida` (`lib/pos-ventas/motorCorreccion.js`), que usa `venta/[id]/corregir`; `revisar` y la pantalla (`EditorVentaCorreccion`, con los recargos que le pasa `editar`) muestran el mismo total, y los pagos tienen que sumarlo. La corrección simple sigue sin tocar importes. *(verificado en `lib/pos-ventas/cuentaDeLaVentaCorregida.test.mjs` y `components/reportes-ventas/editorCorreccionCuenta.test.mjs`, y contra Postgres local con ventas hechas por la caja y corregidas por la ruta: lo guardado coincide con "Ver venta" en los diez casos de `erpazul-fixtures-dev/corregir-importes.mjs`)*
- Hasta ese día: la pantalla no mandaba el descuento y la ruta lo tomaba del cuerpo, así que la corrección **borraba el descuento** y el total subía al subtotal entero; con un descuento en el cuerpo, la ganancia neta se guardaba sin restarlo; y el total se armaba sin recargo pero `recargoPagoPct`, `recargoPagoImporte`, `recargoPagoMedio` y `totalAntesRecargo` quedaban los de antes de corregir. *(medido contra Postgres local con el código viejo)*
- La migración `20261203120000_importes_venta_corregida` arregla las ya guardadas: solo corregidas por la completa, no anuladas, con descuento o recargo, y solo las columnas de recargo y de ganancia que difieren. No suma un recargo: los pagos ya suman el total cobrado y están en el arqueo, así que el recargo queda en lo que el total tiene de más (cero en las viejas). Deja una fila por venta en `AuditoriaBitacora` (`venta.migracion_importes_correccion`) con el valor viejo y el nuevo. Correrla dos veces no cambia nada la segunda. *(ejercida contra Postgres local dos veces seguidas)*
- Lo que la migración no puede devolver: el descuento que las correcciones viejas borraron. Ese total y sus pagos quedaron como se registraron.
- La forma de pago se elige como en la caja (desde el 2026-12-03): la pantalla ofrece los botones de la caja del local (`botonesDeCobro` sobre los `medios` que manda `editar`) más Fiado, y cada pago viaja con su identidad (`medioCobroLocalId`, `modalidadId`). Misma forma de pago que la venta original → la modalidad original, sin preguntar. Otra forma con modalidades → aparece `SelectorModalidad`, la pieza de la caja, con el total de la venta corregida en cada opción, y "Revisar cambios" queda bloqueado hasta elegir. Otra forma sin modalidades → como siempre. Una modalidad original que el local desactivó se vuelve a preguntar, porque el servidor ya no la cobra. La lógica está en `lib/pos-ventas/formaDePagoCorreccion.js`. *(verificado en `components/reportes-ventas/editorCorreccionModalidad.test.mjs`, con contraprueba, y contra Postgres local con `erpazul-fixtures-dev/corregir-modalidades.mjs`: los tres casos guardan la modalidad que corresponde y coinciden con "Ver venta"; sin elegir, el servidor contesta 409 `MODALIDAD_REQUERIDA`)*
- "Ver venta" muestra el pago por su tipo contable ("Crédito"), no por la modalidad ("Crédito 3 cuotas"): la modalidad queda guardada en `VentaPago.modalidadNombre`, pero esa pantalla no la lee. *(verificado en código: `lineasPagoTicket`)*

### Detalle "Ver venta" (`/modulos/reportes-ventas/[ventaId]`)
- Franja de encabezado: "Volver a ventas", `Venta #N`, estado, badge de corregida y fecha/hora
- Franja de acciones: Reimprimir, PDF, Compartir, Corrección simple, Corregir venta, Historial
- Información general en grilla (2 / 3 / 6 columnas): ticket, fecha, cliente, cajero, local, forma de pago, turno original, y observaciones / referencia interna cuando existen. Desglose de medios de pago cuando el cobro fue dividido
- Ítems como sección protagonista: tabla a todo el ancho desde `md` y cards en móvil. Por línea: nombre, cantidad comercial, precio, costo, ganancia, margen y subtotal
- **Modo de venta de depósito** por línea: badge `Pack/Bulto ×N`, `Unidad suelta` o `Piezas`, el factor ("1 pack = N unidades"), el consumo físico congelado ("= 36 u") y la escala del importe ("por pack" / "por unidad" / "por pieza")
- Totales en grilla de tiles: subtotal, descuento, total, comisión bancaria, neto recibido, costo total, ganancia bruta y ganancia neta
- Costos, ganancias y márgenes solo con permiso (`costos.ver` o admin): sin él, la tabla queda en Producto / Cant. / Precio / Subtotal y desaparecen los tiles de costo

Lo de arriba es la computadora (desde `md`). **En el celular** (desde el 2026-12-03, Figma `uKqV9nKnR7pfzNfi6wTWbx`, frames 201:462 y 205:471) la página dibuja `components/reportes-ventas/VentaDetalleCelular.jsx`. La computadora quedó idéntica: comparado el HTML que dibuja la página antes y después con las mismas respuestas de la ruta, cero diferencias. *(verificado en `components/reportes-ventas/verVentaCelular.test.mjs`, contra Postgres local y con el HTML de la página)*
- El título "Venta #N" y el volver (`SunmiBackButton`) van en la fila del shell (`useTituloDePagina`, `useAccionDePagina`), solo debajo de md. Vuelve por el mismo `volver` de siempre.
- Arriba, la cinta de anulada y la marca de corregida, las mismas de la computadora. Después, la cabecera: hora y día una sola vez (`horaAR`, `fechaCortaAR`, los de la lista), la etiqueta de estado, cliente · forma de pago y el total.
- Acciones en dos filas sin emojis (Reimprimir, PDF, Compartir, Historial; Corrección simple y Corregir venta) y Anular al final de todo, a todo el ancho. Los handlers, los paneles y las reglas de cuándo aparece cada botón son los de la computadora: `useAccionesTicket` y `PanelDeAccion` de `AccionesTicket.jsx`.
- Información general y totales en renglones (`Renglon` de `components/finanzas/PiezasDelResumen.jsx`). Los totales son una cuenta: subtotal, descuento y recargo solo si hubo, total cobrado, comisión ("sin comisión" si es cero, "pendiente" si no se configuró), neto, costo y ganancia. Sin permiso de ver costos la cuenta termina en el neto.
- Los números de la cuenta (`venta.cuenta`) y la ganancia y el margen de cada producto (`gananciaReal`, `margenReal`) los manda la ruta del detalle, sacados de `lib/reportes-ventas/cuentaDeUnaVenta.js`: le pasa la venta sola a `resumirVentas` y a `repartirVenta`, las mismas funciones del resumen y de la ganancia por producto. Lo que dice el detalle es lo que esa venta suma en el resumen: comprobado con cinco ventas hechas por la caja contra el resumen del día. *(verificado contra Postgres local)*

### Corrección
- **Simple** (panel inline en el detalle): cliente, observaciones y referencia interna. Motivo obligatorio. En ventas fiadas no permite cambiar el cliente
- **Completa** (`/[ventaId]/corregir`): editor de líneas y pagos. La revisión de cambios es una **etapa in-page** (`RevisionVentaCorreccion`, misma URL), no un modal
- **Dirty guard**: `firmaCorreccion` (en `lib/reportes-ventas/correccionDirty.js`) calcula una firma determinista del payload funcional (líneas + pagos + cliente + motivo, en centavos/milésimas y con orden estable, ignorando metadatos de UI). Si hay cambios sin guardar: confirmación inline (`role=alertdialog`, no modal), `beforeunload` solo cuando está sucio, y botón atrás interceptado con centinela de `history` + `popstate`
- Habilitación de la corrección completa: feature flag beta (`CORRECCION_VENTAS_BETA_USER_IDS`, fail-closed) + permiso + turno original **abierto** + dentro de la ventana de 30 días. El botón deshabilitado explica el motivo por `title`
- Historial de correcciones en grilla, desde `VentaCorreccion`

### Navegación y contexto de retorno
`lib/reportes-ventas/returnParams.js` mantiene un contexto de retorno con whitelist (tab, page, fechaDesde, fechaHasta, localId, formaPago y, desde el 2026-12-02, el chip del período `unidad` y cuántos períodos hacia atrás `desp`). El listado lo escribe en SU PROPIA URL con `replaceState` a medida que cambia, y nace de ella: así el atrás del celular vuelve al mismo lugar. "Ver venta" lo escribe en la URL del detalle y "Volver a ventas" lo reconstruye: los dos caminos llegan a la misma URL. El scroll del listado se guarda en `sessionStorage` acotado por tab, y se restaura recién cuando hay qué mostrar (antes se consumía al montar, con la lista vacía, y se perdía). *(verificado en código y en `components/reportes-ventas/cargaSolaYVolver.test.mjs`)*

### Volver de una venta: la marca y la memoria (2026-12-03)
- **La venta abierta queda marcada** al volver, con el tono de selección del kit (`sunmi-fila-seleccionada`): en el celular la tarjeta lo lleva de fondo y, con el mismo token (`--table-row-hover`), de borde en lugar del borde del tema; en la computadora, la fila de la tabla. La marca queda hasta que se abre otra venta o se cambia de período o de forma de pago (pasar de página no la saca). *(verificado en `components/reportes-ventas/celularRediseno.test.mjs`)*
- **Volver no pide nada.** Al tocar «Ver venta» la pantalla guarda en `sessionStorage` lo que muestra —reporte, lista, página, total de «Todas», filtros vigentes y la vista por cliente— atado a los filtros (período, local, forma de pago, chip y página). Al volver con esos mismos filtros y antes de `VIGENCIA_MEMORIA_MS` (cinco minutos), la pantalla arranca con eso desde el primer dibujo: sin indicador de carga y sin un pedido a la red. La memoria se usa una vez y se borra. Vencida o de otros filtros, se pide como antes. La pieza es `lib/reportes-ventas/memoriaDelReporte.js`. *(verificado en `celularRediseno.test.mjs`, `cargaSolaYVolver.test.mjs` y `lib/reportes-ventas/memoriaDelReporte.test.mjs`)*
- **Si la venta se corrigió o se anuló** mientras estaba abierta, el detalle (corrección simple y anulación, por `onCorregido`) y la página de corrección completa dejan un aviso. Con ese aviso, la vuelta muestra lo guardado y pide todo de nuevo **en segundo plano**: no vacía la pantalla, no muestra el indicador y no mueve la posición; lo nuevo reemplaza a lo viejo al llegar. *(verificado en `celularRediseno.test.mjs`; que el detalle deje el aviso se afirma leyendo el código, no montando el detalle)*
- Cambiar de período, de chip o de página pide como siempre.
- **Cuánto pesa cada pedido** (2026-12-03, Postgres local, un día de caja sembrado por `pos-ventas/crear`, 60 productos y 12 debajo del costo; script `erpazul-fixtures-dev/reportes-medir-pedidos.mjs`): con 600 ventas, `general` 91 ms de mediana, `listado` 7 ms, `por-cliente` 23 ms; con 4.000 ventas, `general` 560 ms, `listado` 10 ms, `por-cliente` 171 ms y 474 KB de respuesta. El peso de `general` es la consulta que trae todas las ventas del período con sus líneas (488 ms de los 560); la del Libro de Costos son 4,5 ms. `general` crece con el período: es la que hay que achicar si hace falta. *(verificado ejecutando)*

### La vista "Por cliente" (2026-12-03)
- **Solo aparece si hay clientes.** El selector "Por venta / Por cliente" se dibuja únicamente si en el período hubo al menos una venta a un cliente con nombre (`clienteId` no nulo). El dato viaja en el reporte que ya se pide, `general`, como `hayClientes`: no hay pedido extra. Sin clientes queda la lista por venta, y si se estaba en "Por cliente" y se cambia a un período sin clientes, se vuelve solo a "Por venta" (y la URL con él). Celular y computadora. *(verificado en `celularRediseno.test.mjs` y contra Postgres)*
- **Hasta el 2026-12-03 cortaba en 5000 ventas sin avisar.** La ruta `por-cliente` traía las ventas con `take: 5000` (`MAX_VENTAS`) y las agrupaba en JS; devolvía `truncado`, pero la pantalla no lo leía. Con 11.396 ventas mostraba "5000 tickets" y un total parcial. Además filtraba la forma de pago por la columna `formaPago`, no por los pagos como el resumen.
- **Ahora cuenta y suma todas.** Las ventas son las mismas que las del resumen (`whereVentasDelPeriodo`), los totales por cliente se calculan en la base (`groupBy` por `clienteId`) sin tope, y el total de la vista es el total bruto del resumen para el mismo período y la misma forma de pago. *(verificado contra Postgres con 5.200 ventas sembradas por la caja: 5.200 tickets y el mismo total que el resumen, también filtrando por efectivo y por débito; con el tope de 5000 puesto a propósito, el arnés da rojo)*
- **Los tickets se piden al abrir la tarjeta**, con `?cliente=<id>` (o `cf` para consumidor final): unidades y pagos de todas sus ventas del período, y sus 100 tickets más recientes (`LIMITE_TICKETS`). Si tiene más, la tarjeta lo dice ("Se muestran los 100 más recientes de N"). Lo pedido queda guardado mientras no cambien los filtros. Medido con 5.200 ventas: la lista 18 a 22 ms, la tarjeta de consumidor final (5.070 tickets) 170 a 180 ms. *(verificado ejecutando; script `erpazul-fixtures-dev/reportes-por-cliente.mjs`)*
- El rediseño de la vista (Figma, frame `197:456`) queda pendiente en [docs/roadmap/README.md](../roadmap/README.md).

## Comprobante de venta (PDF y Compartir)

El detalle de ventas reutiliza el **generador compartido de comprobantes ubicado en `lib/pos-ventas`**: `generarTicketPDF.js` (las acciones PDF y Compartir entran las dos por ahí, así que el archivo descargado y el compartido son el mismo documento) y `presentacionLinea.js` (etiqueta de presentación y formato de cantidad). La implementación — flujo medir → planificar → dibujar, paginación, columnas, presentaciones Pack xN / Caja xN / Kg / Pieza / Unidad / Servicio, regla contra la página huérfana de totales y encabezado — está documentada en [pos-ventas.md](pos-ventas.md), no se duplica acá.

Lo propio de este módulo es lo que el detalle le pasa al generador desde `AccionesTicket.jsx`: `origenEsDeposito` (tomado de `local.esDeposito`), `estado`, `correccion` y el descriptor `deposito` de cada línea. Eso es lo que le permite al comprobante etiquetar el origen, el estado y las presentaciones.

## Ancho y layout
El listado, el detalle y la corrección usan el **mismo patrón de contenedor que POS Ventas**: `w-full min-h-full p-2 lg:p-3`, sin `max-width` ni centrado. Los límites anteriores eran `max-w-7xl mx-auto` en el listado (1120 px con raíz de 14px), `max-w-3xl mx-auto` en el detalle (672 px) y `max-w-5xl mx-auto` en corregir (896 px).

El ancho útil de las tres pantallas coincide con POS en 360, 412, 768, 1024, 1366, 1440 y 1920 px (332 / 384 / 683 / 939 / 1281 / 1355 / 1835 px, con el mismo padding horizontal), sin overflow horizontal del body.

En **Corregir venta** la tabla de líneas muestra sus 9 columnas (producto con el toggle Pack/Unidad, cantidad original y corregida, precio original y corregido, subtotal original y corregido, diferencia y la acción) y el **scroll horizontal queda acotado al contenedor de la tabla** cuando no entra — a 1024 px se activa; a 1366 y más no hace falta. El body nunca scrollea en horizontal. En móvil se mantienen las cards y las acciones sticky.

## Dependencias

### Usa
- Ventas y VentaDetalle (fuente del listado y del detalle)
- VentaPago (desglose de medios de pago; ver módulo POS Ventas)
- Clientes, Locales, Usuarios (cliente, local y cajero de cada venta)
- ProductoBase (`unidad_medida`, `factor_pack`, `modoVentaDeposito`, `modo_envio`) para el modo Pack/Unidad
- Turnos (estado del turno original, que gobierna la corrección completa)
- `lib/pos-ventas/lineaModoDeposito` (`inferirModo`, `permiteToggleDeposito`) — la regla Pack/Unidad **no se duplica**, se reutiliza la de la corrección
- `lib/pos-ventas/generarTicketPDF` (comprobante PDF y Compartir) y `lib/pos-ventas/presentacionLinea` (etiqueta de presentación + formato de cantidad)
- `lib/pos-ventas/imprimirTicketTermico` (reimpresión térmica, camino aparte con su propia marca de copia)

### Genera
- VentaCorreccion (al aplicar una corrección simple o completa)
- No escribe stock ni pagos por sí mismo: eso vive en los endpoints de POS Ventas

## APIs

### Endpoints
- `GET /api/reportes-ventas/general` — resumen, desglose por forma de pago, top productos y `hayClientes` (si hubo ventas a clientes con nombre)
- `GET /api/reportes-ventas/listado` — listado paginado venta por venta
- `GET /api/reportes-ventas/por-cliente` — totales por cliente del período, calculados en la base; con `cliente=<id|cf>`, la tarjeta de un cliente (unidades, pagos y sus 100 tickets más recientes)
- `GET /api/reportes-ventas/detalle/[id]` — detalle completo de una venta, con flags de corrección y el descriptor `deposito` por línea

### Consume
- `POST /api/pos-ventas/corregir-simple/[id]`
- `GET /api/pos-ventas/correcciones/[id]` (historial)
- `POST /api/pos-ventas/venta/[id]/revisar`, `editar`, `corregir` (corrección completa)
- `GET /api/clientes/buscar` (reasignar cliente en la corrección simple)

## Permisos requeridos
- `reportes.ver` — acceso al módulo y a los tres endpoints de reportes
- `costos.ver` — costos, ganancias y márgenes (admin siempre)
- `ventas.corregir_simple` — corrección simple
- `ventas.corregir_completa` — corrección completa (además del flag beta)
- `ventas.corregir_turno_cerrado` — solo se informa; el turno cerrado bloquea igual la corrección completa

## Scope por local
Un usuario no admin solo ve ventas de su local. Leer una venta ajena devuelve **404**, no 403: no se revela que la venta existe.

## Estado actual
Flujo migrado a páginas reales y desplegado en producción. El detalle muestra el modo de venta de depósito con su equivalencia física, y el comprobante PDF está paginado con presentaciones y unidades correctas.

**Sin cambios de DB.** Todo lo anterior es presentación y layout: no hubo migraciones, ni cambios de schema, ni de persistencia, cálculos, stock, importes, permisos o beta. Las únicas ampliaciones fueron aditivas en la respuesta del detalle (el campo `deposito` por línea y `local.esDeposito`), sin tocar los campos que ya devolvía.

## Próximos pasos
- Graduar el beta de corrección completa (retirar `CORRECCION_VENTAS_BETA_USER_IDS` y dejar solo el permiso)
- El descriptor `deposito` devuelve `modo: null` para líneas legacy sin `cantidadStock`; evaluar si vale reconstruirlo o dejarlo neutro de forma definitiva

## Cambios recientes
- 2026-12-27: refactor(reportes): el orden de los renglones va después del select
- 2026-12-27: fix(pos): el historial dice lo que se cobró y corregir no acepta un cliente de otro local
- 2026-12-26: fix: una venta anulada no se puede corregir
- 2026-12-21: test: candados unitarios sin márgenes de reloj
- 2026-12-17: feat: consultar_ventas pagina y filtra por producto el detalle de una venta
- 2026-12-12: fix: medio de pago con su modalidad, períodos cortados al rango y "todos" como en Reportes
- 2026-12-12: feat: herramienta MCP analizar_ventas_por_medio_pago, de solo lectura
- 2026-12-12: refactor: sacar el alcance de local del reporte general a una pieza
- 2026-12-10: refactor: borrar el probador viejo del MCP contra la base
- 2026-12-10: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- 2026-12-05: fix: anular una venta revierte los puntos y avisa si Tesorería ya verificó la caja
- 2026-12-04: feat: reportes de ventas filtran por franja horaria y operario
- 2026-12-03: fix: corregir venta deja elegir la modalidad como la caja
- 2026-12-03: fix: corregir venta guarda la venta con la misma cuenta que la caja
- 2026-12-03: fix: Ver venta en el celular centra los botones y no corta la forma de pago
- 2026-12-03: feat: "Ver venta" en el celular, con el diseño aprobado en Figma
- 2026-12-03: fix: el recargo de una venta corregida por la vía simple vuelve a contar
- 2026-12-03: fix: reportes por cliente cuenta todas las ventas y aparece solo con clientes
- 2026-12-03: feat: Reportes de ventas: la venta abierta queda marcada y volver no pide nada
- 2026-12-03: feat(reportes-ventas): qué pasó y por qué en los productos con pérdida (celular)
- 2026-12-03: feat: margen real por producto y selector de productos en el celular de Reportes
- 2026-12-02: fix: el título de sección mide 15 px en el celular
- 2026-12-02: fix: el resumen y el desglose del celular de Reportes, más chicos y con el signo pegado al rótulo
- 2026-12-02: feat: el celular de Reportes de ventas con el rediseño aprobado en Figma
- 2026-12-02: fix: el listado de Reportes de ventas filtra por forma de pago como el resumen
- 2026-12-02: feat: Reportes de ventas carga solo y al volver de una venta queda donde estaba
- 2026-12-02: feat: el retorno de Reportes de ventas lleva el chip del período
- 2026-12-02: fix: Reportes de ventas no repite el título "Ventas" en la tarjeta de filtros
- 2026-12-02: feat: Reportes de ventas en el celular usa las piezas del kit
- 2026-12-02: feat: título de sección y tarjeta de números pasan al kit
- 2026-11-30: feat: Reportes de ventas usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- 2026-10-20: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- 2026-10-10: fix(ventas): anular una venta con su turno cerrado, con el ajuste en ese turno
- 2026-10-10: fix(ventas): volver a poder anular una venta común del mostrador
- 2026-10-06: refactor: el resumen de ventas del reporte general pasa a una pieza compartida
- 2026-09-26: fix(ventas): la corrección completa exige el turno ABIERTO, no solo sin cierre
- 2026-09-06: fix(pos): comisionEsExacta falla cerrado y todos los consumidores quedan cubiertos
- 2026-09-06: feat(pos): la comision sin configurar deja de ser un 7 inventado
- 2026-07-29: fix(reportes): paginar comprobantes y ampliar corrección de ventas
- 2026-07-30: fix(reportes): mejorar resumen y unidades del comprobante
- 2026-07-29: fix(reportes): paginar comprobantes y ampliar corrección de ventas
- 2026-07-29: feat(reportes): mostrar modo y consumo físico de venta
- 2026-07-29: fix(reportes): ampliar y reorganizar detalle de venta
- 2026-07-29: fix(reportes): usar el mismo ancho útil que POS Ventas
- 2026-07-29: feat(reportes): rediseñar visualmente el listado de ventas
- 2026-07-29: feat(reportes): advertir cambios sin guardar en la corrección
- 2026-07-29: refactor(reportes): eliminar flujo modal de ventas
