# Migraciones que están en `main` y NO en producción

**Este archivo se lee en el paso 0 de `/deploy`, antes del backup.** Existe para
que el próximo despliegue sepa que trae migraciones **antes de arrancar**, y no
lo descubra a mitad de camino cuando el clasificador le informe un rango que ya
no es de cero.

Es una lista viva, no un histórico: **cuando una migración se aplica en
producción, se borra de acá** en el mismo commit que confirma el despliegue. Un
archivo que acumula filas viejas deja de decir qué falta y pasa a ser otra cosa
que hay que interpretar.

Si la lista está vacía, el despliegue es solo de código.

---

## Pendientes

Ninguna. Producción está en **151 migraciones**, la última
`20261230220000_medio_del_cobro_de_fiado` (desplegada con `715fe122`,
2026-12-30 20:52), y son las 151 del repo.

---

## Historial reciente

**Todo lo de esta sección YA ESTÁ APLICADO en producción.** No son pendientes:
es el registro de cuándo se aplicó cada una. Lo único que falta aplicar es lo
que figure arriba, en "Pendientes".

La del 2026-12-30 está aplicada: producción está en 151 migraciones.

- `20261230220000_medio_del_cobro_de_fiado` — de ESQUEMA y estrictamente
  aditiva: las columnas `MovimientoCuenta.medio` (`MedioPago`) y
  `MovimientoCuenta.cajaMovimientoId` (`INTEGER`), las dos admiten null y sin
  default, el índice único de la segunda y su clave foránea a `CajaMovimiento`.
  Es con qué se cobró un fiado y a qué ingreso de caja entró. Sin `UPDATE` ni
  llenado: los cobros de antes quedan en null. El clasificador la dio aditiva y
  salió con 0, sin autorización manual. Aplicada con `715fe122`; las dos
  columnas comprobadas en la base después de migrar. Backup previo:
  `pre-715fe122_20261230_235156.sql.gz`.

La del 2026-12-29 está aplicada: producción está en 150 migraciones.

- `20261229150000_regla_del_deposito` — de DATOS, sobre `ProductoLocal`.
  Alcanza solo a productos del depósito y a filas de locales. Pone al día el
  costo que había quedado viejo, deja en blanco el % que el local nunca tocó
  (sigue al depósito) y anota el % de los precios que un local puso a mano. No
  mueve ningún precio: compara todos al terminar y falla si uno cambió. **El
  clasificador la marcó NO ADITIVA y frenó** (el `UPDATE` y el bloque `DO`); se
  aplicó con `DEPLOY_MIGRACION_AUTORIZADA=1` por autorización explícita de
  Emanuel para esta migración y este commit. Resultado leído de la Bitácora
  (`precios.regla_del_deposito`): mini el 7, 34 costos al día, 2290 siguen al
  depósito, 183 con regla propia; Minimarket ayala 0 / 2221 / 252; Casiano casas
  1 / 2021 / 452; Mini unidas 0 / 2037 / 436. Los costos cruzan con el Libro de
  Costos (34 y 1 versiones con origen `REGLA_DEL_DEPOSITO`). La huella de los
  precios de venta de las 13.425 ubicaciones y de las 3.519 fichas dio igual
  antes y después. Backup previo, con el quinto chequeo sobre la fila 2664
  (costo 13.800): `pre-e99671bc_20261229_104702.sql.gz`.

La tercera del 2026-12-21 está aplicada: producción está en 149 migraciones
(dato de Emanuel, 2026-12-21).

- `20261221101758_pedido_proveedor_clave_de_intento` — de ESQUEMA y
  estrictamente aditiva, del arreglo de AUD-57 (rama `arreglo/aud-57`,
  2026-12-21): las columnas `PedidoProveedor.idempotencyKey` y
  `PedidoProveedor.huellaDelPedido` (`TEXT`, admiten null, sin default) y el
  índice único `PedidoProveedor(creadoEnLocalId, idempotencyKey)`. La clave la
  manda cada pantalla y herramienta que crea un pedido a proveedor, y el
  índice es lo que deja entrar a un solo pedido cuando el mismo envío llega
  dos veces. Sin `UPDATE` ni llenado: los pedidos de antes quedan con las dos
  en null, y en PostgreSQL dos null no chocan en un índice único, así que
  ninguna fila existente puede hacerlo fallar. Agregar las columnas es un
  cambio de catálogo con un bloqueo de un instante; el índice se arma con un
  `CREATE UNIQUE INDEX` común, que mientras se arma frena las ESCRITURAS de
  `PedidoProveedor` (no las lecturas): sobre una tabla de pedidos es cuestión
  de un momento. `PedidoProveedor` no tiene triggers. Probada con el runner
  de `test:db`, que arma su plantilla aplicando todas las migraciones del
  repo. Con ella, producción quedó en **149**.

La segunda del 2026-12-21 está aplicada: producción está en 148 migraciones
(dato de Emanuel, 2026-12-21).

- `20261221034002_puntos_no_descontados_en_la_anulacion` — de ESQUEMA y
  estrictamente aditiva: la columna `ClientePuntoMovimiento.puntosNoDescontados`
  (`INTEGER`, admite null, sin default), del arreglo de AUD-60 y AUD-61 (rama
  `arreglo/aud-60-61`, 2026-12-21). La escribe la anulación de una venta en su
  débito de puntos cuando el cliente ya usó parte de los puntos de esa venta:
  el saldo baja hasta 0 y acá queda cuántos faltaron. Sin `UPDATE` ni llenado:
  los movimientos de antes quedan en null ("no faltó nada"). Agregar una
  columna sin default en PostgreSQL 16 es un cambio de catálogo, con un bloqueo
  de un instante. `ClientePuntoMovimiento` no tiene triggers en producción
  (los de las pruebas de `scripts/pruebas-db/aud6Sospechas.mjs` se crean y se
  borran en una base de prueba). Probada con el runner de `test:db`, que arma
  su plantilla aplicando todas las migraciones del repo. Con ella, producción
  quedó en **148**.

La primera del 2026-12-21 está aplicada: producción estaba en 147 migraciones
(dato de Emanuel, 2026-12-21).

- `20261221001952_venta_detalle_sin_costo` — de ESQUEMA y estrictamente
  aditiva: la columna `VentaDetalle.sinCosto` (`BOOLEAN NOT NULL DEFAULT
  false`), del arreglo de AUD-56 (rama `arreglo/aud-56`, 2026-12-21). La
  escribe la venta cuando la ficha no tiene costo, en vez de un 0 que parece
  real; la lee el detector `venta_sin_costo`. Sin `UPDATE` ni llenado: los
  renglones de antes quedan en `false` y el detector los sigue viendo por el
  costo 0. En PostgreSQL 16 agregar una columna con default constante no
  reescribe la tabla: es un cambio de catálogo, con un bloqueo de un instante.
  `VentaDetalle` no tiene triggers. Probada con el runner de `test:db`, que
  arma su plantilla aplicando todas las migraciones del repo. Con ella,
  producción quedó en **147**.

Las tres del 2026-12-20 están aplicadas: producción está en 146 migraciones
(dato de Emanuel, 2026-12-20). Lo que se anotó de cada una antes de aplicarla
queda abajo, porque sirve si alguna vez hay que volver atrás.

- `20261220041946_venta_local_fecha_indice` — de ESQUEMA y estrictamente
  aditiva: el índice `Venta(localId, fecha)`, del arreglo de AUD-52 y AUD-53
  (las ventas de un local en un rango de fechas). Va con `CREATE INDEX
  CONCURRENTLY`, sola en su archivo: el índice se arma sin frenar las ventas
  del POS. Probada con `prisma migrate dev` sobre una base de prueba: aplicó y
  el índice quedó válido. El clasificador no le encuentra nada riesgoso.
  - **Su nombre es ANTERIOR al de la última aplicada** (`…041946` contra
    `…120000`): la de AUD-42 se fechó a las 12:00 de un día que todavía no
    había llegado, y ésta lleva la hora real. `migrate deploy` aplica toda
    migración que falte, sin mirar si su nombre es menor que la última; si el
    despliegue avisara otra cosa, es por esto y no por la migración.
  - Si se corta a la mitad deja un índice INVÁLIDO con ese nombre (CONCURRENTLY
    no se deshace solo): se borra con `DROP INDEX CONCURRENTLY
    "Venta_localId_fecha_idx"` y se vuelve a aplicar. Comprobar al terminar:
    `SELECT indisvalid FROM pg_index WHERE indexrelid =
    '"Venta_localId_fecha_idx"'::regclass;` tiene que dar `t`.
- `20261220152452_origen_anotado_de_stock` — de ESQUEMA y estrictamente
  aditiva: la tabla nueva `OrigenAnotadoDeStock` (movimiento → origen y
  referencia, con la tanda y la fecha que lo anotó) y su índice por tanda. Sin
  clave foránea a `MovimientoStock` a propósito: el libro no recibe ni un
  trigger interno. El clasificador la da aditiva. De SIN-ORIGEN-30-09
  (`docs/incidents/auditoria-2026-12-18.md`).
- `20261220152536_sin_origen_30_09_anotacion` — **MIGRACIÓN DE DATOS.** Llena
  esa tabla con los movimientos SIN_ORIGEN del libro entre el 2026-09-28 00:19
  UTC y el 2026-09-30 13:43 UTC (10:43 hora argentina) que se emparejan UNO A
  UNO con su documento; los ambiguos y los sin pareja no se anotan. **No toca
  `MovimientoStock`**: el libro queda igual byte a byte y su trigger de
  inmutabilidad no se apaga. Idempotente (ON CONFLICT DO NOTHING).
  - **El clasificador la marca NO ADITIVA por el bloque `DO`**: es de datos y
    el clasificador no lee adentro de un `DO`. Lo único que escribe es la tabla
    nueva de la migración anterior; la versión vieja no la lee, así que no le
    rompe nada. Igual va con la confirmación explícita de Emanuel, como toda
    migración de datos.
  - **Quinto chequeo del backup.** La migración no modifica ni borra nada, así
    que lo que el backup tiene que traer es el estado de antes: el movimiento
    **17887** de `MovimientoStock` (ficha 8, −6, en el depósito; dato de
    Emanuel, uno de los SIN_ORIGEN del 30/09) con origen `SIN_ORIGEN`, y que
    el dump NO tenga la tabla `OrigenAnotadoDeStock`.
  - **Lo que imprime.** Los `NOTICE` (por ubicación: anotados, ambiguos y sin
    pareja; y cuántos SIN_ORIGEN del 30/09 quedaron después de la ventana) los
    muestra psql, no Prisma: medido con `prisma migrate dev`, que aplicó sin
    mostrar nada. Por eso el mismo resumen queda como comentario de la tabla y
    se lee después de aplicar con `SELECT obj_description('"OrigenAnotadoDeStock"'::regclass, 'pg_class');`.
    El TOTAL de anotados tiene que dar igual que `SELECT count(*) FROM
    "OrigenAnotadoDeStock" WHERE "tanda" = 'SIN-ORIGEN-30-09';`.
  - **Volver atrás**: `scripts/deploy/sin-origen-30-09/reposicion.sql` borra
    las filas de esa tanda y el comentario. En producción no se corre suelto:
    se copia como una migración nueva con la fecha del día.
  - Probada con `scripts/pruebas-db/sinOrigen3009Anotacion.mjs` (ventas,
    transferencias, compra, ajuste, dos ventas iguales y una escritura sin
    documento): anotó 14, dejó 2 ambiguos y 1 sin pareja; la segunda corrida
    no cambió nada; la reposición dejó la tabla como estaba; el libro, igual
    byte a byte en las tres.

`20261220120000_puntos_acreditables_de_la_venta` —de ESQUEMA y aditiva: la
columna nula `puntosAcreditables` en `Venta`, del arreglo de AUD-42— está
aplicada: producción está en 143 migraciones (dato de Emanuel, 2026-12-20).

`20261219010000_idempotencia_ajuste_stock` —de ESQUEMA y aditiva: la columna
nula `idempotencyKey` en `AuditoriaStock` y el índice único
`(localId, idempotencyKey)`, del arreglo de AUD-26— está aplicada: producción
está en 142 migraciones (dato de Emanuel, 2026-12-19).

`20261218233000_idempotencia_caja_movimiento` —de ESQUEMA y aditiva: la
columna nula `idempotencyKey` en `CajaMovimiento` y el índice único
`(turnoId, idempotencyKey)`, del arreglo de AUD-24— está aplicada: producción
está en 141 migraciones (dato de Emanuel, 2026-12-19).

`20261218150000_idempotencia_pago_cuenta_corriente` —de ESQUEMA y aditiva: la
columna nula `idempotencyKey` en `MovimientoCuenta` y el índice único
`(clienteId, idempotencyKey)`, del arreglo de AUD-23— está aplicada:
producción está en 140 migraciones (dato de Emanuel, 2026-12-18).

`20261218024700_reparacion_costo_cantidad_en_unidades` —de DATOS: la
reparación del INC-0017, 267 renglones de 5 ventas internas del depósito a
Casiano casas— y `20261218120000_local_no_confirma_recepcion` —de ESQUEMA y
DATOS: la columna `noConfirmaRecepcion` en `Local`, verdadera para los locales
2 y 3— están aplicadas: producción está en 139 migraciones (dato de Emanuel,
2026-12-18). Lo que había que correr después de la primera
(`scripts/auditoria/costo-doble-conversion.mjs`, 0 pendientes en las dos
firmas) está en docs/incidents/INC-0017.

`20261215120000_mozzarella_paladini_por_peso`,
`20261216180000_edicion_de_lectura_del_renglon` y las tres del INC-0016
—`20261217120000_reparacion_costo_venta`,
`20261217190000_reparacion_costo_venta_fuente` y
`20261217200000_reparacion_costo_dividido_por_el_pack`, la última generada
contra producción— están aplicadas: producción está en `5df1a77a` con 137
migraciones (dato de Emanuel, 2026-12-18). Lo que había que revisar después de
cada una (la #1079 de la mozzarella, la auditoría del costo después de la
reparación) está en sus commits y en docs/incidents/INC-0016.

`20261208120000_registro_de_errores_y_llamadas` y
`20261208130000_diagnostico_por_empresa` —de esquema y aditivas: la tabla
`ErrorDelSistema` con sus índices, y las columnas nulas `estado` y `grupoId` en
`McpLlamada` (más `grupoId` en `ErrorDelSistema`) con sus índices— se
aplicaron juntas con el despliegue de `657fca92` (2026-12-09), ANTES de
levantar la imagen nueva y sin transacciones largas ni candados sobre
`McpLlamada` (2717 filas) en ese momento. El clasificador las dio aditivas y
salió con 0, sin autorización manual. El contenedor informó las **132** del
árbol y aplicó las dos; la tabla existe vacía, las tres columnas existen y son
nulas, los cinco índices existen, y las dos migraciones figuran terminadas y
sin revertir.

`20261207150000_origen_movimiento_caja` y
`20261207150100_origen_venta_correccion` —de esquema y aditivas: el enum
`OrigenMovimientoCaja` (PANTALLA, POS, MCP) y la columna nula `origen` en
`CajaMovimiento` y en `VentaCorreccion`— se aplicaron juntas con el despliegue
de `c2590ed3` (2026-12-07), ANTES de levantar la imagen nueva y sin
transacciones largas ni candados sobre esas dos tablas en ese momento. El
clasificador las dio aditivas y salió con 0, sin autorización manual. El
contenedor informó las **130** del árbol y aplicó las dos; las dos columnas
existen y son nulas, el enum tiene sus tres valores, ningún movimiento de caja
previo quedó con origen (0 de 4469), y las dos migraciones figuran terminadas
y sin revertir.

`20261207120000_anular_recepcion` —de esquema y aditiva: tres columnas nulas
en `PedidoProveedor` y tres en `CuentaPorPagarProveedor` para anular una
recepción ya confirmada, y los dos CHECK `PedidoProveedor_anulacion_recepcion_completa`
y `CuentaPorPagarProveedor_anulacion_completa` que solo miran las columnas
nuevas— se aplicó con el despliegue de `cc95219a` (2026-12-07), ANTES de
levantar la imagen nueva y sin transacciones largas abiertas en ese momento.
El clasificador la dio aditiva y salió con 0, sin autorización manual. El
contenedor informó las **128** del árbol y la aplicó; las seis columnas y los
dos CHECK existen, y la migración figura terminada y sin revertir.

`20261206230000_prueba_erp` y `20261206233000_reversion_prueba_erp` —de
esquema y aditivas: los enums `EstadoPruebaErp`, `EstadoRegistroPruebaErp` y
`ReversionPruebaErp`, las tablas `PruebaErp` y `PruebaErpRegistro` con su FK,
sus índices y el único parcial `PruebaErp_una_abierta_por_usuario`, y las
cuatro columnas nulas de la reversión— se aplicaron juntas con el despliegue
de `3b9d1595` (2026-12-06 23:36 UTC), ANTES de levantar la imagen nueva. El
primer intento, sobre `6cc22252`, se frenó antes de tocar el servidor porque
Actions no pudo construir la imagen; el arreglo es `c4346dc3`. El clasificador
las dio aditivas y salió con 0, sin autorización manual. El contenedor informó
las **127** del árbol y aplicó las dos; las tablas existen vacías, las cuatro
columnas existen, y las dos migraciones figuran terminadas y sin revertir.

`20261206200000_historia_precio_venta` —de esquema y aditiva: la tabla
`PrecioVentaVersion` con sus funciones y sus cuatro triggers, las columnas
nulas `usuarioId` y `operacion` en `CostoBaseVersion` y
`CostoUbicacionVersion`, y el reemplazo de `libro_costo_base_insertar` y
`libro_costo_ubicacion_insertar` para que las llenen— se aplicó con el
despliegue de `02278e37` (2026-12-06 18:30 UTC), ANTES de levantar la imagen
nueva y sin transacciones largas ni candados sobre `ProductoBase` o
`ProductoLocal` en ese momento. El clasificador la dio aditiva y salió con 0,
sin autorización manual. El contenedor informó las **125** del árbol y la
aplicó; la tabla existe vacía, los cuatro triggers y las cuatro columnas
existen, `libro_costo_estado()` sigue en ACTIVADO, y la migración figura
terminada y sin revertir.

`20261206120000_anular_gastos_y_pagos` —de esquema y aditiva: `anuladoEn`,
`anuladoPorId` y `motivoAnulacion` (nulas) en `Gasto`, `PagoGasto` y
`PagoProveedor`, `movimientoAnulacionId` (nula, única, con clave foránea a
`CajaMovimiento`) en los dos pagos, y los tres CHECK `*_anulacion_completa`
que solo miran las columnas nuevas— se aplicó con el despliegue de `63fa1e26`
(2026-12-06), ANTES de levantar la imagen nueva. El clasificador la dio
aditiva y salió con 0, sin autorización manual. El contenedor informó las
**124** del árbol y la aplicó; las columnas (3 en `Gasto`, 4 en cada pago) y
los tres CHECK existen, ningún gasto quedó anulado, y la migración figura
terminada y sin revertir.

`20261205180000_bitacora_operacion` —de esquema y aditiva: la columna
`operacionId INTEGER` (nula, sin default) en `AuditoriaBitacora` y su índice
`AuditoriaBitacora_operacionId_idx`, para vincular las filas de los productos
de un masivo de precios o de una lista de proveedor con la fila de la
operación— se aplicó con el despliegue de `df235d49` (2026-12-05 17:22 UTC),
ANTES de levantar la imagen nueva. El clasificador la dio aditiva y salió con
0, sin autorización manual. El contenedor informó las **123** del árbol y la
aplicó; la columna existe nula y entera, el índice existe, y la migración
figura terminada y sin revertir.

`20261205004808_venta_en_espera_version` —de esquema y aditiva: la columna
`version INTEGER NOT NULL DEFAULT 1` en `VentaEnEspera`, para editar una venta
en espera desde el chat (`editar_venta_en_espera`) sin pisar lo que cambió
otro— se aplicó con el despliegue de `17d1ad01` (2026-12-05 01:15 UTC), ANTES
de levantar la imagen nueva. El clasificador la dio aditiva y salió con 0, sin
autorización manual. El contenedor informó las **122** del árbol e imprimió
"Applying migration"; la columna existe con su default, las dos ventas en
espera que había (#4 y #5) quedaron en la versión 1, y la migración figura
terminada y sin revertir.

`20261204221630_venta_en_espera` —de esquema y aditiva: las tablas nuevas
`VentaEnEspera` y `VentaEnEsperaRenglon`, con sus índices y la clave foránea
entre ellas, para la venta en espera del POS que arma la herramienta MCP
`armar_carrito_pos`— se aplicó con el despliegue de `a49b154f` (2026-12-04
23:00 UTC), ANTES de levantar la imagen nueva. El clasificador la dio aditiva y
salió con 0, sin autorización manual. El contenedor informó las **121** del
árbol e imprimió "Applying migration"; las dos tablas existen (vacías) y la
migración figura terminada y sin revertir.

`20261204160000_pedido_desde_el_chat` —de esquema y aditiva: las tablas nuevas
`PosTransferenciaPorAceptar` y `PedidoRenglonDelChat`, con sus índices y claves
foráneas, para el pedido al depósito armado desde el chat
(`armar_pedido_deposito`)— se aplicó con el despliegue de `ea1f532f`
(2026-12-04, después de las 17 UTC), ANTES de levantar la imagen nueva. El
clasificador la dio aditiva y salió con 0, sin autorización manual. El
contenedor informó las **120** del árbol e imprimió "Applying migration"; las
dos tablas existen y la migración figura terminada y sin revertir.

`20261204140000_renglon_dividido_y_surtido` —de esquema y aditiva: tres
columnas nulas en `ComprobanteLinea` (`divididoEn`, `divididaDeId` con su
índice, `renglonOriginal`) y la tabla nueva `CodigoProveedorSurtido` con sus
índices, para dividir un renglón de la recepción en variedades— se aplicó con
el despliegue de `6833421d` (2026-12-04 14:06 UTC), ANTES de levantar la imagen
nueva. El clasificador la dio aditiva y salió con 0, sin autorización manual.
El contenedor informó las **119** del árbol e imprimió "Applying migration"; las
columnas y la tabla existen y la migración figura terminada y sin revertir.

`20261204130000_comprobante_huella` —de esquema y aditiva: la columna nula
`ComprobanteProveedor.huella` (TEXT) y su índice `(grupoId, proveedorId,
huella)`, para no preparar dos veces un papel sin número— se aplicó con el
despliegue de `a58d0568` (2026-12-04 12:52 UTC), ANTES de levantar la imagen
nueva. El clasificador la dio aditiva y salió con 0, sin autorización manual.
El contenedor informó las **118** del árbol e imprimió "Applying migration"; la
columna y el índice existen y la migración figura terminada y sin revertir.

`20261204120000_bitacora_origen` —de esquema y aditiva: la columna nula
`AuditoriaBitacora.origen` (TEXT), que dice "MCP" en lo que hizo la IA del
cliente con el MCP— se aplicó con el despliegue de `7094ae53` (2026-12-04 10:27
UTC), ANTES de levantar la imagen nueva, como pedía. El clasificador la dio
aditiva y salió con 0, sin autorización manual. El contenedor informó las
**117** del árbol e imprimió "Applying migration"; la columna existe y figura
terminada y sin revertir.

`20261204010000_mcp_escritura` —de esquema y aditiva: la columna nula
`McpLlamada.resultado` (JSONB) y la tabla nueva `McpConfirmacion`, con su índice
único y su índice por vencimiento— se aplicó con el despliegue de `c72f974f`
(2026-12-04 02:40 UTC), antes de levantar la imagen. El clasificador la dio
aditiva y salió con 0, sin autorización manual. El contenedor informó las
**116** del árbol e imprimió "Applying migration"; la tabla y la columna existen.
El mismo despliegue prendió las herramientas que escriben (`MCP_ESCRITURA: "1"`
en el `environment:` del servicio app del compose).

`20261203230000_mcp_oauth` —de esquema: cuatro tablas nuevas (`McpClienteOauth`,
`McpCodigoOauth`, `McpTokenOauth`, `McpLlamada`) con sus índices y dos claves
foráneas entre ellas, sin tocar ninguna tabla existente— se aplicó con el
despliegue de `66112113` (2026-12-04 00:41 UTC), antes de levantar la imagen. El
clasificador la dio aditiva y salió con 0, sin autorización manual. El
contenedor informó las **115** del árbol e imprimió "Applying migration". En
`_prisma_migrations` figura terminada, sin revertir y con 1 paso, y las cuatro
tablas existen. El mismo despliegue prendió el MCP (`MCP_HABILITADO: "1"` en el
`environment:` del servicio app del compose).

`20261203200000_costo_de_cada_llamada` —de esquema: dos columnas INTEGER nulas
en `LlamadaLector`, `tokensEntrada` y `costoMicroUsd`, para que cada llamada a
Gemini guarde sus tokens de entrada y lo que costó— se aplicó con el despliegue
de `8d6e54c3` (2026-12-03 21:17 UTC), antes de levantar la imagen. El
clasificador la dio aditiva y salió con 0, sin autorización manual. El
contenedor informó las **114** del árbol e imprimió "Applying migration". En
`_prisma_migrations` figura terminada, sin revertir y con 1 paso. Comprobado en
solo lectura que el cliente de Prisma de la imagen nueva lee las dos columnas,
con un campo inexistente como control, que falló.

`20261203120000_importes_venta_corregida` —de datos: un `UPDATE` sobre `Venta`
y un `INSERT` en `AuditoriaBitacora`, que dejan el recargo y la ganancia de las
ventas con corrección completa con la cuenta de la caja— se aplicó con el
despliegue de `b2a564a6` (2026-12-03 13:40 UTC), antes de levantar la imagen. El
clasificador la marcó NO ADITIVA por el `UPDATE` y se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1`, dada por el pedido de Emanuel del mismo día
("es plata mal anotada"); quedó en la bitácora. **En producción no tocó ninguna
venta**: antes de aplicarla, la consulta de conteo dio 0 sobre las 9 ventas con
corrección completa, así que no hubo valor que buscar en el backup
(`pre-b2a564a6_20261203-1339.sql.gz`). El contenedor informó las **113** del
árbol e imprimió "Applying migration". Comprobada contra la base, en solo
lectura: la misma consulta sigue en 0, la bitácora tiene 0 filas con
`accion = 'venta.migracion_importes_correccion'`, y en `_prisma_migrations` la
migración figura terminada, sin revertir y con 1 paso.

`20261111120000_hoja_impresa` —de esquema: una columna TEXT nula `hojaImpresa`
en `ComprobanteProveedor`, en qué hoja dice estar el papel (Mauro #590)— se
aplicó con el despliegue de `cf922c9e` (2026-11-11), antes de levantar la
imagen. El clasificador la dio aditiva y salió con 0, sin autorización manual.
El contenedor informó las **112** del árbol e imprimió "Applying migration".
Comprobada contra la base en solo lectura: la columna existe, text y nula; y la
consulta de Prisma con `hojaImpresa` en el `select` corrió contra Postgres en un
contenedor descartable de la imagen nueva.

`20261110120000_descuento_aplica_a` —de esquema: una columna JSONB nula
`descuentoAplicaA` en `ComprobanteLinea`, a qué productos del papel aplica un
renglón de descuento (SL22-5181)— se aplicó con el despliegue de `6999064b`
(2026-11-10 12:2x UTC), antes de levantar la imagen. El clasificador (`--vps
--hasta`) la dio aditiva y salió con 0, sin autorización manual. El contenedor
informó las **111** del árbol e imprimió "Applying migration". Comprobada
contra la base, en solo lectura: la columna existe, jsonb y nula, con cero
filas escritas; y la consulta de Prisma con `descuentoAplicaA` en el `select`
corrió contra Postgres en un contenedor descartable de la imagen nueva.

`20261107180000_mortadela_paladini_vuelve_a_su_precio` —de datos, incidente del
2026-11-07: el cierre del pedido 530 había guardado el precio de la pieza de la
Mortadela Paladini como precio del kilo— se aplicó con el despliegue de
`f339deaa` (2026-11-07 17:26), antes de levantar la imagen, con
`DEPLOY_MIGRACION_AUTORIZADA=1` dada por el pedido explícito de volver los
precios; quedó en la bitácora. El clasificador la marcó NO ADITIVA por los dos
`UPDATE`. Quinto chequeo del backup: la ficha 2099 estaba en `pre-f339deaa` con
$41.330,09 y $57.900. El contenedor informó las **110** del árbol e imprimió
"Applying migration". Comprobada contra la base: la ficha quedó en $8.888,89 y
$12.500, y las cinco ubicaciones en $8.888,89 con su venta de antes (12.500,
11.600, 12.500, 14.500 y 12.500); el margen, sin tocar.

`20261107025108_propuesta_ia_renglon` se aplicó con el despliegue de `ad2e74f4`
(2026-11-07 03:08), antes de levantar la imagen. El clasificador (`--vps
--hasta`) la dio aditiva y salió con 0, sin autorización manual. El contenedor
informó las **109** del árbol, imprimió "Applying migration" una vez y `migrate
status` cerró con "Database schema is up to date!". Comprobada contra la base, en
solo lectura: la tabla `PropuestaIaRenglon` existe con su clave primaria, el
índice único por `comprobanteLineaId`, el índice por `grupoId` y la clave
foránea a `ComprobanteLinea`, y tiene cero filas.

`20261105220000_lista_machea_por_nombre_vinculado` se aplicó con el despliegue de
`b17ae400` (2026-11-05 23:30), antes de levantar la imagen. El clasificador
(`--vps --hasta`) la dio aditiva y salió con 0, sin autorización manual. El
contenedor informó las **108** del árbol, imprimió "Applying migration" una vez
y `migrate status` cerró con "Database schema is up to date!". Comprobado contra
la base, en solo lectura: `TipoCoincidenciaLista` termina en `ALIAS_CONFIRMADO`.

Las tres del tercer nivel de empaque se aplicaron, en orden, con el despliegue de
`cc828095` (2026-11-04 07:43), antes de levantar la imagen. El clasificador marcó
solo `20261103230000_tercer_nivel_empaque` (por sus bloques `DO`) y se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1` dada por Emanuel ("autorizo la migración del
tercer nivel"); quedó en la bitácora. Antes, Emanuel señaló que los dos caminos
SIN VERIFICAR de la tanda —la venta suelta por las rutas reales y la compra de 1
cartón— están cubiertos por `scripts/pruebas-db/tercerNivelEmpaque.mjs`
(secciones A y C, sobre las rutas `pos-ventas/crear`, `venta/[id]/anular` y
`compras-proveedor/recibir/[id]`); se comprobó leyendo el archivo, sin correrlo
en el servidor. El contenedor informó las **107** del árbol, imprimió "Applying
migration" tres veces y `migrate status` cerró con "Database schema is up to
date!". Comprobadas contra la base, en solo lectura: las ocho columnas existen,
nullable y con cero valores no nulos; los seis CHECK existen; y
`pg_get_triggerdef` de `ProductoBase_libro_reinterpretacion` y
`ProductoBase_costo_version` nombra `sueltos_por_unidad`. Lo que decían al
quedar pendientes:

- `20261103230000_tercer_nivel_empaque` — **NO ADITIVA para el clasificador.**

Tanda 2 del tercer nivel de empaque (`docs/roadmap/tercer-nivel-empaque.md`).
**No cambia ningún comportamiento**: agrega columnas nulas que nadie escribe.

- Columnas: `ProductoBase.sueltos_por_unidad` y `ProductoBase.nombre_unidad`,
  `ProductoLocal.precio_venta_suelto`, `VentaDetalle.sueltosPorUnidadCongelado`,
  `TransferenciaDetalle.sueltosPorUnidadCongelado` y
  `CostoBaseVersion.sueltosPorUnidad`. Todas nacen en NULL, con CHECK que solo
  miran valores no nulos (mayor que 1, texto no vacío, precio mayor que cero):
  no pueden fallar sobre filas existentes.
- Los dos libros: reemplaza `libro_stock_reinterpretacion_producto`,
  `libro_costo_base_insertar` y `libro_costo_base_registrar` (idénticas a las de
  origen más `sueltos_por_unidad`) y recrea `ProductoBase_libro_reinterpretacion`
  y `ProductoBase_costo_version` con la columna agregada, cada uno dentro de un
  `DO` que lo recrea SOLO si ya existe. En producción existen los dos.
- **Qué marca el clasificador** (`--dir`, corrido el 2026-11-03): `bloque DO`.
  Son los dos bloques de arriba; no escriben ni borran filas. Sale con 1, así que
  hace falta `DEPLOY_MIGRACION_AUTORIZADA=1` dada por Emanuel.
- **Compatibilidad con la versión que sigue atendiendo** durante la ventana: el
  código viejo no lee ni escribe ninguna de las columnas nuevas, y los triggers
  recreados solo agregan un campo a lo que ya capturaban.
- **Candados de tiempo:** `SET LOCAL lock_timeout = '3s'` arriba de todo. Toma
  candados de `ProductoBase`, `ProductoLocal`, `VentaDetalle` y
  `TransferenciaDetalle` para los `ALTER TABLE`; si el POS los tiene tomados, la
  migración falla en 3 s en vez de esperar con las ventas detrás, y se reintenta.
- **Verificada en desarrollo** (sesión de nube, `erpazul_al` local con las 105
  aplicadas por `migrate dev`, sin deriva): las seis columnas existen, nulas y
  vacías; los cinco CHECK existen y `sueltos_por_unidad = 1` se rechaza; en una
  transacción revertida, cargar 20 sueltos deja una `ReinterpretacionDeStock` y
  una versión `CAMBIO` con `sueltosPorUnidad = 20`, y `nombre_unidad` no deja
  rastro en ningún libro. `scripts/pruebas-db/libroCostos.mjs` (111) y
  `libroStock.mjs` (101) en verde sobre bases construidas con las 105.
- **Para comprobar después de aplicarla, en solo lectura:** que las seis
  columnas existan y tengan cero valores no nulos, y que `pg_get_triggerdef` de
  los dos triggers nombre `sueltos_por_unidad`.

- `20261104120000_nombre_del_bulto` — **aditiva** (clasificador `--dir`, corrido
  el 2026-11-04: sale con 0).

Tanda 7 del tercer nivel de empaque. Una columna nula, `ProductoBase.nombre_bulto`
(cómo se llama el bulto: "cartón"), que nadie escribe hasta la tanda 9. No
cambia nada de lo que se ve ni de ningún número; ningún libro la mira. La
versión que sigue atendiendo no la lee ni la escribe. Aplicada en desarrollo con
`migrate dev`, sin deriva. **Para comprobar después de aplicarla, en solo
lectura:** que la columna exista y tenga cero valores no nulos.

- `20261104200000_componente_con_sueltos_congelados` — **aditiva** (clasificador
  `--dir`, corrido el 2026-11-04: sale con 0).

Tanda 9 del tercer nivel de empaque. Una columna nula,
`VentaDetalleComponente.sueltosPorUnidadCongelado` (el N con que se descontó cada
componente de combo), con un CHECK que solo mira valores no nulos (mayor que 1):
no puede fallar sobre filas existentes. **Esta tanda es la que activa el dato**:
la ficha ya puede cargar sueltos por unidad y el código nuevo escribe esta
columna al vender un combo, así que **va antes de levantar la imagen**, igual que
las dos de arriba. La versión que sigue atendiendo durante la ventana no la lee
ni la escribe. Aplicada en desarrollo con `migrate dev`, sin deriva. **Para
comprobar después de aplicarla, en solo lectura:** que la columna y el CHECK
existan y que tenga cero valores no nulos.

La `20261103210000_recargo_fijo_en_cada_unidad` —de datos: recalcula las filas
con regla "Recargo fijo por unidad" que quedaron con el recargo sumado una vez al
bulto— se aplicó con el despliegue de `a4a8e10e` (2026-11-03), antes de levantar
la imagen, con `DEPLOY_MIGRACION_AUTORIZADA=1` dada por Emanuel ("autorizo la
migración de recargo fijo"); quedó en la bitácora. El clasificador la marcó NO
ADITIVA por lo previsto: `DROP TABLE`, `DELETE` y `UPDATE` sobre sus temporales
`_rec_*`, bloques `DO` y los `UPDATE` de precios. El contenedor informó las
**104** del árbol, imprimió "Applying migration" y `migrate status` cerró con
"Database schema is up to date!".

No escribió ningún precio, como había anticipado la simulación con ROLLBACK del
mismo día: las 75 filas de la migración de la mañana ya se habían corregido a
mano con respaldo en `respaldo.backup_recargo_fijo_20261103`, y ninguna fila
tenía hoy la cuenta equivocada por el cálculo normal. La huella de precio y
margen de todo `ProductoLocal` dio igual antes y después. Quedaron
`respaldo.backup_recargo_unidad_20261103` (250 filas con recargo fijo) y
`respaldo.recargo_unidad_20261103_resultado` con una sola fila, SALTEADA: Lucky
20 convertible xl de Casiano, en $63.000 contra $66.000 de su regla, editada a
mano el 2026-11-03 18:27 — para revisar desde la app.

La `20261103142413_pedido_cambiar_por_otro` —aditiva: dos columnas nulas con su
FK, `PosTransferenciaDetalle.reemplazoProductoId` (el producto que el depósito
manda en lugar del pedido, "Cambiar" en preparar pedido) y
`TransferenciaDetalle.reemplazaABaseId` (lo que el local pidió, para "Pediste
…, va …" en la recepción), más un índice— se aplicó con el despliegue de
`451cb212` (2026-11-03), antes de levantar la imagen. El clasificador la marcó
aditiva y salió con 0: no hizo falta autorización manual. El contenedor informó
las **103** del árbol, imprimió "Applying migration" y `migrate status` cerró
con "Database schema is up to date!". Comprobada contra la base, en solo
lectura: las dos columnas existen, enteras y nullable, con sus dos FK y el
índice; las 319 filas de `PosTransferenciaDetalle` y las 18.740 de
`TransferenciaDetalle` que ya había quedaron en null, como estaba previsto.

La `20261103120000_precios_del_30_10_vuelven_a_su_regla` se aplicó con el
despliegue de `4f2c09e4` (2026-11-03), antes de levantar la imagen, con
`DEPLOY_MIGRACION_AUTORIZADA=1` dada por Emanuel ("autorizo la migración de
precios del 30/10"); quedó en la bitácora. El clasificador la marcó NO ADITIVA
por lo previsto: los `DROP TABLE` son solo de las cuatro tablas temporales
`_rev_*` que crea ella misma. Quinto chequeo del backup: la fila 12176 (COCA
COLA 2.25L, Mini unidas) estaba en `pre-4f2c09e` a $37.100 con margen 30. El
contenedor informó las **102** del árbol, imprimió "Applying migration" y
`migrate status` cerró con "Database schema is up to date!".

Comprobada contra la base, en solo lectura, con el informe del generador
(corrido con el node de la imagen: el node 18 del servidor no lo carga).
ProductoLocal: 748 revertidas, 1.262 recalculadas con su regla, 10 que no se
bajaron, 51 sin regla devueltas a su valor previo, 164 salteadas por edición a
mano posterior y 12 combos intactos. ProductoBase: 23 revertidas, 355
recalculadas, 3 que no se bajaron, 4 sin regla y 8 salteadas. Las 747 filas y
las 23 fichas revertidas de `precios_bajo_su_regla` quedaron iguales a
`respaldo.backup_precios_ubicacion_20261030`. Coca-Cola: las 6 filas en $27.600
/ −3,16 y $30.400, y ninguna fila del proveedor 19 distinta de antes del 30/10.
Cruzando ids contra `respaldo.backup_precios_ubicacion_20261103` (11.747
filas), ninguna fila cambió fuera de las escritas en
`respaldo.reversion_20261030_resultado`.

La que estaba pendiente decía, al momento de aplicarse: corrige las dos
correcciones de precios del 30/10 con su
regla: solo cambia lo que NO tenía %. Las 768 filas y 23 fichas de
`precios_bajo_su_regla` vuelven a `respaldo.backup_precios_ubicacion_20261030`.
De las 1.479 filas y 370 fichas de `precios_sin_regla`, Coca-Cola (proveedor 19),
combos y promociones vuelven a `..._20261030_b`; el resto se recalcula con la
regla propia del producto (la de la fila, la de la ficha o la que más se repite
en otras ubicaciones) y, sin regla en ningún lado, vuelve a su valor previo. Los
12 combos de `promociones_vuelven` no se tocan. Una fila que ya no tiene lo que
dejó la corrección no se toca. Nunca baja un precio: si la regla propia da menos
que el precio previo, la fila vuelve a su valor previo y se lista como "no se
bajó".

Una fila de `precios_sin_regla` se saltea SOLO si `AuditoriaBitacora` tiene,
después de que esa migración terminó (`_prisma_migrations.finished_at`), una
edición manual de precio, margen o regla de ese producto; se saltea en todas
sus ubicaciones y se lista con la fecha para revisar. Recibir una compra (la
fila de bitácora trae el pedido) y aplicar una lista (se ata a
`ImportacionListaFila.aplicadaEn`, mismo usuario, 10 minutos) son automáticas:
esas filas, incluidas las que se recalcularon solas con el 30 %, se corrigen
sobre el costo de hoy. Sin `_prisma_migrations` y con filas reales, la migración
se frena.

El clasificador la marca **NO ADITIVA** —`UPDATE` de datos, `DROP TABLE` de dos
tablas temporales propias y un bloque `DO` que solo imprime el informe—, así que
sale con `DEPLOY_MIGRACION_AUTORIZADA=1`, dada por el pedido de Emanuel. Prisma
no muestra los NOTICE: el informe se lee después, en solo lectura, con
`node scripts/correcciones/generarReversionPrecios20261030.mjs --informe | psql "<url>" -X`
(el generador solo imprime las consultas; no se conecta a nada). Lo que
se espera ver está en el encabezado de la migración; las 6 filas de Coca-Cola
tienen que quedar en $27.600 / −3,16 (COCA COLA 2.25L, Mini unidas) y $30.400.
Candado contra Postgres: `scripts/correcciones/reversionPrecios20261030.test.mjs`
con `PG_PRUEBA_URL`.

La `20261031180000_fila_lista_contenido_ml` —aditiva: la columna nula
`ImportacionListaFila.contenidoMl`, el tamaño de la presentación del renglón,
solo para comparar nombres en "Pueden ser de…"— se aplicó con el despliegue de
`beab6227` (2026-10-31), antes de levantar la imagen. El clasificador la marcó
aditiva y salió con 0: no hizo falta autorización manual. El contenedor informó
las **101** del árbol y `migrate status` cerró con "Database schema is up to
date!". Comprobada contra la base, en solo lectura: la columna existe, entera y
nullable, y las 17.017 filas que ya había quedaron en null, como estaba
previsto (sin relleno).

La `20261031120000_transferencia_presentacion_valorizada` —seis columnas
nullable `valorizacion*` en `TransferenciaDetalle` con la presentación con la
que se valorizó cada línea, rellenas con la ficha actual salvo las cuatro de la
#1— se aplicó con el despliegue de `1122b505` (2026-10-31), antes de levantar la
imagen. El clasificador la marcó NO ADITIVA por los `UPDATE`; se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1`, dada por el pedido de Emanuel, y quedó en la
bitácora. Era su primera corrida contra Postgres: en el servidor no había base de
desarrollo. El contenedor informó las **100** del árbol y `migrate status` cerró
con "Database schema is up to date!". Comprobada contra la base, en solo
lectura: cero líneas sin las columnas —incluida la ventana entre migrar y
recrear—; las únicas que difieren de su ficha son exactamente las ids 4, 5, 6 y 7
de la #1 (factor 6, 6, 6 y 1); la #1 vale $153.612,50 enviado y $152.112,50
recibido; y el total enviado de las 552 transferencias es el de la simulación
previa sobre 550 más las dos creadas en el medio (#551 $995.610 y #552 $48.783),
al centavo.

La `20261030235000_promociones_vuelven` —de datos: los 12 combos que las dos
correcciones de precios del día habían subido vuelven al precio, margen y regla
de `respaldo.backup_precios_ubicacion_20261030`— se aplicó con el despliegue de
`ac3c1f61` (2026-10-30), con `DEPLOY_MIGRACION_AUTORIZADA=1` dada por Emanuel.
Comprobada contra la base: los 12 quedaron iguales al respaldo y ninguna otra
fila cambió respecto de `respaldo.backup_precios_ubicacion_20261030_e`.

La `20261030230000_precios_sin_regla` —de datos: 1.479 filas de `ProductoLocal`
sin margen o con margen ≤ 0, más las 252 que la medición llamó "de escala";
673 suben a 30, 687 conservan el precio con el margen anclado, 119 de escala
suben con su propia regla, y 370 fichas del depósito se alinean— se aplicó con
el despliegue de `dbd79e23` (2026-10-30), antes de levantar la imagen. El
clasificador la marcó NO ADITIVA por los `UPDATE` y se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1`, dada por el pedido de Emanuel; quedó en la
bitácora. El contenedor informó las **98** del árbol, y `migrate status` cerró
con "Database schema is up to date!". Quinto chequeo del backup: la fila 6086
(Chester 20 del depósito) estaba en `pre-dbd79e23` a $49.000. Comprobada contra
la base, cruzando ids: las 1.479 quedaron con el precio y el margen esperados,
ninguna otra fila cambió, ninguna bajó, y
`respaldo.backup_precios_ubicacion_20261030_b` tiene las 11.698 filas activas.

La `20261030220000_precios_bajo_su_regla` —de datos: sube a lo que da su propia
regla el precio de venta de 768 filas de `ProductoLocal` y la ficha de 23 del
depósito, y guarda margen 30 en 85 filas y 11 fichas sin regla o con margen
≤ 0— se aplicó con el despliegue de `022ba446` (2026-10-30), antes de levantar
la imagen. El clasificador la marcó NO ADITIVA por los `UPDATE` y se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1`, por el pedido explícito de Emanuel de corregir
esos precios en producción; quedó en la bitácora. El contenedor informó las
**97** del árbol e imprimió "Applying migration", y `migrate status` cerró con
"Database schema is up to date!". Quinto chequeo del backup: la fila 13982
(Amstel del depósito) estaba en `pre-022ba446` a $46.100. Comprobada contra la
base, cruzando ids: las 768 quedaron con el precio esperado, ninguna otra fila
cambió de precio, ninguna bajó, y `respaldo.backup_precios_ubicacion_20261030`
tiene las 11.698 filas activas.

La `20261029120000_maximo_stock_por_categoria` —aditiva: la tabla nueva
`MaximoStockCategoria` (ubicación + categoría + máximo, única por las dos) con
sus dos claves foráneas— se aplicó con el despliegue de `a4ec1527` (2026-10-29),
antes de levantar la imagen: el clasificador la dio por aditiva y pasó sin
autorización manual, el contenedor descartable informó las **96** del árbol e
imprimió "Applying migration", y `migrate status` cerró con "Database schema is
up to date!". Comprobada contra la base: la tabla existe con sus seis columnas
(`maximo` en `numeric(12,3)`), la clave primaria, las dos claves foráneas a
`Local` y `Categoria`, el índice único por ubicación y categoría, y cero filas.
Backup PRE: `pre-a4ec1527_20261029_021443.sql.gz`.

La `20261028200000_detalle_resuelto_por_deposito` —aditiva: la columna nula
`PosTransferenciaDetalle.resueltoPorDepositoId` y su clave foránea a `Local`— se
aplicó con el despliegue de `456b3f94` (2026-10-28), antes de levantar la
imagen: el clasificador la dio por aditiva y pasó sin autorización manual, el
contenedor descartable informó las **95** del árbol e imprimió "Applying
migration", y `migrate status` cerró con "Database schema is up to date!".
Comprobada contra la base: la columna existe, entera y nula, con su clave
foránea, y las 188 filas que había quedaron en null.

La `20261028180000_preparado_tres_decimales` —cambio de tipo que ENSANCHA:
`PosTransferenciaDetalle.preparado` de `DECIMAL(12,2)` a `DECIMAL(13,3)`— se
aplicó con el despliegue de `a72ea18a` (2026-10-28), antes de levantar la
imagen: el contenedor descartable informó las **94** del árbol e imprimió
"Applying migration", y `migrate status` cerró con "Database schema is up to
date!". El clasificador la marcó NO ADITIVA por "cambio de tipo de columna" y se
aplicó con `DEPLOY_MIGRACION_AUTORIZADA=1` con la confirmación explícita de
Emanuel; quedó en la bitácora. Antes de aplicarla, de solo lectura: la tabla
tenía 187 filas (136 kB) y ninguna con más de dos decimales. Comprobada contra
la base después: la columna es `numeric(13,3)` y siguen las 187 filas con su
`preparado`. El backup `pre-a72ea18a` la tiene en `numeric(12,2)`.

La `20261028120000_arcor_362_pie_leido` —de datos, un solo comprobante— se
aplicó con el despliegue de `42b300ee` (2026-10-28), antes de levantar la
imagen: el contenedor descartable informó las **93** del árbol e imprimió
"Applying migration", y `migrate status` cerró con "Database schema is up to
date!". El clasificador la marcó NO ADITIVA por el `UPDATE` y se aplicó con
`DEPLOY_MIGRACION_AUTORIZADA=1`, porque la tanda traía el pedido explícito de
Emanuel de corregir la lectura de esa factura. Quinto chequeo del backup: el
comprobante 38 estaba en `pre-42b300ee` con `ivaLeido` vacío. Comprobada contra
la base: el comprobante 38 quedó con neto 546000.38, IVA 114660.08 y la PERC.
IVA 5329 de 16380.02, es la única fila con ese IVA y el 37 no se tocó. La vuelta
atrás está escrita en el propio archivo.

La `20261026032827_renglon_no_vino_y_corregido` se aplicó con el despliegue de
`26b0fb2d` (2026-10-26), antes de levantar la imagen: el contenedor
descartable informó las **92** del árbol e imprimió "Applying migration", y
`migrate status` cerró con "Database schema is up to date!". Comprobada contra
la base: `ComprobanteLinea.noVino` es booleana, no nula y con default false, y
`corregidoAManoEn` es fecha nula; ninguna fila quedó con `noVino` ni con
`corregidoAManoEn`.

La `20261026030000_comprobante_linea_acomodo` se aplicó con el despliegue de
`7a50f0e5` (2026-10-26): el contenedor descartable informó las **91** del
árbol e imprimió "Applying migration", `migrate status` cerró con "Database
schema is up to date!" y la columna `ComprobanteLinea.acomodo` existe, JSONB y
nula.

**Verificado en código contra la base de producción el 2026-10-26**, después
del despliegue de `21fe528e`, de solo lectura: las 90 carpetas de
`prisma/migrations` figuran todas como terminadas y no revertidas en
`_prisma_migrations`, y `migrate status` cerró con "Database schema is up to
date!".

- La `20261024204758_lista_pueden_ser` **ya estaba aplicada** antes de este
  despliegue —figuraba acá como pendiente por error—: el despliegue de
  `bc334204` la encontró aplicada y su `migrate deploy` informó 89 y nada
  pendiente.
- La `20261026005002_detalle_llego_sin_papel` se aplicó con el despliegue de
  `21fe528e`: el contenedor descartable informó las **90** del árbol e imprimió
  "Applying migration". Comprobada contra la base: la columna
  `PedidoProveedorDetalle.llegoSinPapel` existe, booleana y nula, con cero filas
  distintas de null.

**Cómo se comprueba, y por qué NO con `count(*)`.** `_prisma_migrations` tiene
**195** filas terminadas y no revertidas, no 90: guarda migraciones que ya no
están en el árbol. Contar filas de esa tabla no dice nada sobre el árbol. Lo
que vale es comparar NOMBRES: listar `migration_name` de las filas con
`finished_at` no nulo y `rolled_back_at` nulo, y comprobar que cada carpeta de
`prisma/migrations` esté en esa lista. La consulta que este archivo pedía antes
—`count(*)` contra un número esperado— no podía dar nunca el número que
esperaba.

Las que estaban en esta lista antes y ya se aplicaron —hasta
`20261026005002_detalle_llego_sin_papel`— salieron de acá: la historia de cuándo
y cómo se aplicó cada una está en `git log` de este archivo y, para las que la
tienen, en la bitácora de abajo. La bitácora llega hasta `b6052783` y no se
borra: la citan como evidencia `lib/stock/libro/stockDiario.test.mjs` y los
documentos de tesorería y caja. Un commit posterior que solo cambie
documentación **no se despliega por eso**.

---

## `b6052783`: desplegado el 2026-10-05. Turnos operativos, con `20261004200000_turno_operativo`

Merge de la PR #140, `b60527834112c359705b705d12fe0e9149dae341`, desde
`fb864ba5453440a7220c817123ce228cd4254c87`. **Lo que sigue es lo que informó
el despliegue**, corrido desde el acceso al VPS y no desde la sesión que
escribe esta nota.

**Migraciones.** Aplicó `20261004200000_turno_operativo`: `finished_at`
2026-10-05 10:22:52 UTC, 82 ms. Después, **49/49**, ninguna pendiente y
ninguna fallida sin resolver. Antes de migrar no había transacciones abiertas
relevantes ni candados sobre `Turno`.

**Lo que hizo.** Aditiva y sin backfill: creó la tabla `TurnoOperativo` VACÍA
(catálogo por local, con la ventana de reconocimiento y sus CHECK —las dos
horas o ninguna, y las dos en todo turno activo—); agregó a `Turno` y a
`VerificacionEfectivo` dos columnas NULL (`turnoOperativoId`,
`fechaOperativa`) con su CHECK, su FK compuesta con el local e índices; creó
dos triggers (la caja no cambia su turno ni su fecha; una entrega solo entra en
la verificación de su turno y fecha) y reemplazó `verificacion_solo_se_anula`.

**Datos después.** `TurnoOperativo` quedó con 0 filas. Las 735 cajas
existentes conservaron `turnoOperativoId` y `fechaOperativa` en NULL, con la
huella idéntica antes y después: no hubo backfill. Por eso todos los locales
siguen en modo legado —abren cajas sin turno, "Sin turno asignado"— hasta que
cargan su primer turno en Configuración → POS → Turnos operativos; desde ahí
sus cajas nuevas exigen turno y no vuelven al legado.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-b6052783_20261005_102126.sql.gz`,
  SHA-256 `5be830471c8923f39fd8945199724849002f94ca8d4ab144bebd8b1eec99a79b`.
- Sonda POST en verde contra `b60527834112c359705b705d12fe0e9149dae341`
  (corrida 37296259054).
- La app volvió a responder a los 3 segundos. El árbol del VPS quedó limpio.

**SI ESTA MIGRACIÓN FALLA, NO SE REINTENTA.** Su encabezado dice que con una
transacción larga sobre `Turno` "falla rápido y la base queda como estaba", y
eso describe la base, no a Prisma: una corrida fallida de `migrate deploy` puede
quedar registrada como fallida en `_prisma_migrations` y dar P3009, que frena
todo despliegue posterior. Y `lib/deploy/guardiaMigraciones.mjs` rechaza
`migrate resolve` fuera de las recuperaciones tipadas, que hoy son solo las de
`libro_stock` y `libro_costo_activacion`: **no hay una para
`turno_operativo`.** Ante una falla:

- no se vuelve a correr `migrate deploy`;
- no se corre `migrate resolve` a mano;
- no se edita `_prisma_migrations` a mano;
- se preserva la evidencia —la salida del comando y el backup PRE—;
- se inspecciona el estado en solo lectura;
- se frena, y no se sigue hasta tener un procedimiento de recuperación tipado
  y autorizado explícitamente para esta migración.

Se aplicó sin fallar; la regla queda para quien tenga que repetirla en otra
base.

---

## `fb864ba5`: desplegado el 2026-10-04. Verificación de efectivo, con `20261004120000_verificacion_efectivo`

Merge de la PR #139, `fb864ba5453440a7220c817123ce228cd4254c87`, desde
`bd92ca5d057541befa48589cda5a73cfe6de89b3`; trae la migración de la PR #136.
**Lo que sigue es lo que informó el despliegue**, corrido desde el acceso al
VPS y no desde la sesión que escribe esta nota.

**Migraciones.** Aplicó `20261004120000_verificacion_efectivo`: `finished_at`
2026-10-04 22:13:27 UTC. Después, **48/48**.

**Lo que hizo.** Creó las tablas `VerificacionEfectivo` y
`VerificacionEfectivoEntrega`, que quedaron vacías, y sus triggers: los no
internos pasaron de 23 a 30.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-fb864ba5_20261004_221219.sql.gz`,
  SHA-256 `5ae282b5c0f2c4a88c7e49aa6f74cbcf0aa790c1b327b6ff6ada117f462f8ec6`.
- Sonda POST en verde contra `fb864ba5453440a7220c817123ce228cd4254c87`
  (corrida 37239203186).
- La app volvió a responder a los 2 segundos.

---

## `bd92ca5d`: desplegado el 2026-10-04. POS offline real y las fronteras de caja, sin migraciones

Despliegue **solo de código**: el merge de la PR #133, con la cabeza
`21dc67b0af84066dd8d757f2609a2e49daadb04b`, desde
`9b1de42b5513989662ef5caa2e50d21816a97435`, alrededor de las 22:22 hora
argentina (01:22 UTC). **Lo que sigue es lo que informó el despliegue**, corrido
desde el acceso al VPS y no desde la sesión que escribe esta nota.

El rango trae cinco PR, cada una con su merge y nada más sobre `main`:

- #129 `0d041440` (cabeza `ec161c3a`): revisión y descarte en el servidor de los
  cobros offline, con códigos de rechazo estables.
- #130 `9f0d382b` (cabeza `bd8d321b`): el POS sin conexión real — cola durable,
  registro y sincronización automáticos, y el cierre protegido por cobros
  pendientes.
- #131 `6abd8a86` (cabeza `08dcda93`): una venta no entra en una caja que ya
  tomó el corte o se cerró.
- #132 `6a7017cd` (cabeza `252266f8`): `turnos/cerrar` calcula y guarda su
  fotografía con el turno tomado.
- #133 `bd92ca5d` (cabeza `21dc67b0`): Caja +/− valida y escribe con el turno
  tomado.

**Identidad.** `bd92ca5d057541befa48589cda5a73cfe6de89b3` en `origin/main`, el
HEAD del VPS, la imagen
`ghcr.io/islaemanuel25-glitch/erpmanual:bd92ca5d057541befa48589cda5a73cfe6de89b3`
(digest del registro
`sha256:626a7fd33e281c386ec52f5ecbbc4cfb7f8f32622e20bbb35168c9ab119c38fc`),
`APP_BUILD_ID` y `/api/version`: los cinco convergen.

**Migraciones.** 47 en el árbol y 47 aplicadas antes, y 47 en el objetivo: el
rango no toca `prisma/`. Después, **47/47**, ninguna fallida, y "Database
schema is up to date!". **0 aplicadas** por este despliegue.

**La integridad, PRE y POST.** Se conservaron las huellas verificadas del Libro
de Stock, su punto cero, el Libro de Costos, `Venta`, `CajaMovimiento` y
`Turno`. `CobroOffline` tenía **0 filas** antes y **0** después. Durante la POST
entraron 2 ventas reales y 6 movimientos de stock reales: la operación siguió
normalmente. **No se hicieron pruebas manuales ni destructivas** de ventas, cajas
ni cobros offline en producción, así que el modo offline queda verificado por el
CI de las cinco PR y no por un uso en producción.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-bd92ca5d_20261004_012047.sql.gz`,
  8,5 MB, SHA-256
  `adc0c011ea2274f5277fb39c075cb1b9a8bc47e28caabcfefd228f1c8377f90a`.
  `pg_dump` salió 0 con `pipefail`, `gzip -t` en verde, con la marca de dump
  completo, 86 `CREATE TABLE` y la tabla `CobroOffline` adentro.
- Sonda PRE en verde contra `9b1de42b5513989662ef5caa2e50d21816a97435`
  (corrida 37167621885).
- Sonda POST en verde contra `bd92ca5d057541befa48589cda5a73cfe6de89b3`
  (corrida 37167804788).
- Salud después: la app healthy y sin reinicios, PostgreSQL healthy y sin
  reinicios.

---

## `20261003120000_cobro_offline`: aplicada el 2026-10-03. La tabla de cobros offline

Esta lista la siguió mostrando como pendiente, con producción en `ccc106be`,
después de que se aplicó: el despliegue que la llevó no actualizó este archivo.
Se corrige con el cierre de `bd92ca5d`. **Lo confirmado en producción**, leído
de `_prisma_migrations`: `finished_at` 2026-10-03 15:58:41 UTC,
`applied_steps_count` 1, sin fallo. Ese despliegue fue el de
`9b1de42b5513989662ef5caa2e50d21816a97435` (merge de la PR #128), que es lo que
`/api/version` servía antes de `bd92ca5d`. Su backup, sus sondas y el resto de
su informe no llegaron a esta nota, y no se deducen.

**Lo que hizo.** Aditiva, sin datos, sin claves foráneas. Creó el enum
`EstadoCobroOffline` (PENDIENTE, REQUIERE_REVISION, SINCRONIZADA, DESCARTADA),
la tabla `CobroOffline` y cinco índices. No tocó ninguna tabla existente: sin
`ALTER`, sin `DROP`, sin `UPDATE`, sin backfill. Sin FKs a propósito: una FK
hacia `Venta`, `Local`, `Usuario` u `OperadorLocal` tomaría al crearse un
candado sobre esas tablas que choca con las ventas del POS.

Hasta `bd92ca5d` la tabla quedó vacía y solo la consultaba `crear`; desde ahí el
POS registra y sincroniza cobros offline en ella.

---

## `20261002120000_caja_por_operador`: aplicada el 2026-10-03. La caja es del operador

Salió de esta lista con el despliegue de `ccc106bec29cd91b0663754bd9c5052f3cbaa824`
(merge de la PR #126, con la cabeza `7442128e7ea6eea86fa684957ed2ab088eaf424c`,
desde `db225fb78c85781de1a9880043dfb69d58234098`). **Lo que sigue es lo que
informó el despliegue**, corrido desde el acceso al VPS y no desde la sesión que
escribe esta nota. La decisión es
[DEC-0012](../decisions/DEC-0012-caja-por-operador.md).

**Identidad.** `ccc106bec29cd91b0663754bd9c5052f3cbaa824` en producción, la
imagen, `APP_BUILD_ID`, `APP_IMAGE` y `/api/version`: los cinco convergen.

**Migraciones.** 46 en el árbol, **46 aplicadas**, ninguna pendiente ni
fallida, y `migrate status` cerró con "Database schema is up to date!". Esta
migración se aplicó **al primer intento** y duró aproximadamente 36 ms. Sin
`migrate resolve` y sin recuperación manual. La autorización manual del
clasificador fue **solo** para el `DROP INDEX` esperado de esta migración.

`20260930120000_auditoria_stock_motivo_principal`, que esta lista también
tenía como pendiente, figura entre las 46 aplicadas. La evidencia que llegó a
esta nota no dice en qué despliegue se aplicó, y no se deduce.

**Lo que hizo.** Reemplazó el índice único parcial
`Turno_local_vendedor_abierto_key` (una caja operativa por **cuenta** y local)
por dos —`Turno_local_operador_abierto_key` (una por **operador** y local) y
`Turno_local_cuenta_sin_operador_abierto_key` (una por cuenta y local cuando el
turno no tiene operador)—, en un único bloque `DO` con tope de espera de 3 s
sobre `Turno`.

- **Ningún `Turno` modificado**: la migración no escribe datos.
- Quedaron `Turno_local_operador_abierto_key` y
  `Turno_local_cuenta_sin_operador_abierto_key`; `Turno_local_vendedor_abierto_key`
  ya no existe.
- **0 conflictos** por operador (un operador con dos cajas operativas en el
  mismo local) y **0** por cuenta sin operador.

El precheck de solo lectura sigue en `scripts/deploy/precheck-caja-por-operador.sql`
y su prueba en `scripts/pruebas-db/migracionCajaPorOperador.mjs`, para leer si
algún día hubiera que entender cómo se protegió esta migración.

**Lo que llegó con ella no es solo esquema**: desde este despliegue la caja es
del operador. Dos operadores con la misma cuenta del local abren cada uno su
turno; `turnos/actual` devuelve la caja del operador del PIN; un cajero común ya
no puede operar la caja de otro; y una venta offline se escribe sola solo en su
turno original, operativo y del día, con el PIN de su dueño.

**El despliegue.** Deploy final en **VERDE** y sonda POST en **VERDE**.

---

## `9700a595`: desplegado el 2026-09-29. Stock Diario móvil, sin migraciones

Despliegue **solo de código**: el merge de la PR #113, con la cabeza
`30093474120be704f162580a4678eb0edc1b97cd`, desde
`0a8fde8b219402ee060913e1de9035a9ff27a660`, a las 20:37 hora argentina (23:37
UTC). **Lo que sigue es lo que informó el despliegue**, corrido desde el acceso
al VPS y no desde la sesión que escribe esta nota.

**Identidad.** `9700a59530534e920ae3ab59b5c5780bd3b79071` en `origin/main`, el
HEAD del VPS, la imagen `ghcr.io/islaemanuel25-glitch/erpmanual:9700a595…`
(digest del registro
`sha256:e1765020bf9a11f1164c0a25d5d5421f8bad9a352fa598b5bfcc495c0a9e1843`),
`APP_BUILD_ID` y `/api/version`.

**Migraciones.** 44 en el árbol y 44 aplicadas antes, y 44 en el objetivo; el
clasificador no encontró ningún archivo, y `migrate deploy` contestó "No pending
migrations to apply". Después, **44/44**, ninguna fallida, y "Database schema is
up to date!". **0 aplicadas** por este despliegue.

**Lo que llegó.** La pantalla `/modulos/stock_locales/diario`, en el menú
**Stock → Stock Diario**, con `stock.ver`. Las cuatro rutas —
`/api/stock_locales/diario/resumen`, `/productos`, `/producto` y
`/movimientos`— están y sin sesión contestan 401 "Sesión no encontrada o
vencida". **Ese 401 prueba que están protegidas, no que funcionan**: no hubo
prueba funcional autenticada en producción, porque no hay una sonda autenticada
documentada y no se inventó una sesión. La conducta con sesión la cubre el CI
de la PR #113 (`scripts/pruebas-db/stockDiarioApi.mjs`). No se crearon datos de
prueba.

**El Libro de Stock, sin pérdida ni reinicio.**

- Antes: 17.054 movimientos, ids 1 a 17.054, de los cuales 12.278
  ESTADO_INICIAL; el punto cero en 2026-09-28 00:19:13.587 UTC, huella
  `2ebcf8cc4ca5bc27b6b833fea0e24ef6`; el verificador en verde.
- Después: 17.066 movimientos. Los 17.054 ids anteriores siguen; los 12 nuevos
  son actividad real de los locales. El punto cero con la misma huella y el
  verificador en verde.

**El Libro de Costos**, ACTIVADO. Los triggers no internos, 23 antes y 23
después.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-9700a595_20260929_233631.sql.gz`,
  7.539.813 bytes, SHA-256
  `2875859262ee9a826553d5cccbdb7f1e607500a6ac37b02381f7914a971e4327`.
  `pg_dump` salió 0 con `pipefail`, `gzip -t` en verde, con la marca de dump
  completo, 85 tablas y 17.061 movimientos de stock adentro.
- Sonda PRE en verde (corrida 36646050287).
- **Sonda POST: la primera corrida dio ROJO** (36646249759). Falló el Chrome
  del runner de GitHub, en el puerto de depuración 9226, **antes de medir
  nada**. El paso ANTES ya había confirmado que producción servía `9700a595`,
  y no hubo ninguna evidencia de una falla de producción. No hubo rollback ni
  se tocó producción para corregir nada. La segunda corrida, el relanzamiento
  que permite el procedimiento, dio **VERDE** (36646351202) sobre
  `9700a59530534e920ae3ab59b5c5780bd3b79071`.
- Salud después: la app sana y sin reinicios, PostgreSQL healthy y `/login` con
  200. Sin errores, excepciones ni errores de Prisma en los logs desde el
  despliegue; sin transacciones largas, sin `idle in transaction` y sin esperas
  de locks.

---

## `0a8fde8b`: desplegado el 2026-09-29. Gastos móvil, sin migraciones

Despliegue **solo de código**: el merge de la PR #112, con la cabeza
`eecf2ccf464a83cad12d160174a3eac46069a996` validada por el CI (corrida
36627906705, #474, en verde), desde `4b9ac04d4c5a691041749b8281ccacc9254df794`.
La PR no trae ninguna migración, y el despliegue **no aplicó ninguna**. **Lo que
sigue es lo que informó el despliegue**, corrido desde el acceso al VPS y no
desde la sesión que escribe esta nota.

**Identidad.** `0a8fde8b219402ee060913e1de9035a9ff27a660` en `origin/main`, el
HEAD del VPS, la imagen, `APP_BUILD_ID`, `APP_IMAGE` y `/api/version`. La imagen
la construyó la corrida 36629563965 (#559, en verde), con digest
`sha256:ed394b38440beec850a5721628da1ef05f0629e49fa106e60baaa47be1fadff4`.

**Migraciones.** 44 en el árbol y 44 aplicadas antes; **0 aplicadas** por este
despliegue; 44 en el árbol y **44 aplicadas** después, ninguna pendiente, y
`migrate status` cerró con "Database schema is up to date". Ninguna pendiente
atribuible a la PR #112. Sin rollback y sin SQL de escritura a mano.

**Lo que llegó.** La pantalla `/modulos/finanzas/gastos`, incluida en el build,
y el menú de Finanzas con sus tres herramientas: Resumen financiero, Pagos a
proveedores y Gastos. Las rutas de Gastos sin sesión contestan 401. No se hizo
una prueba autenticada en producción porque no hay una sonda autenticada
documentada; la conducta con sesión la cubre el CI de la PR #112 (#474).

**Los datos, sin cambios.** No se crearon datos de prueba. `CategoriaGasto` con
sus **7** categorías; `Gasto` y `PagoGasto` con **0** filas.

**Lo demás, intacto.** Pagos a proveedores intacto, Libro de Costos intacto y
Libro de Stock íntegro.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-0a8fde8b_20260929_205843.sql.gz`,
  7.509.589 bytes, SHA-256
  `1f73f798ca71a3021350706abe3be8fda5b77d1297e78d8bb7b3941f44b95849`.
- Sonda PRE en verde (corrida 36630143861, sobre `4b9ac04d`) y sonda POST en
  verde (corrida 36630444291, sobre `0a8fde8b`).
- Salud después: la app sana, PostgreSQL healthy y `/login` con 200.

---

## `4b9ac04d`: desplegado el 2026-09-29. La API de Gastos, sin migraciones

Despliegue **solo de código**: el merge de la PR #111, desde
`0e50ce5b14f886d4b6624352117cf564d75efd42`. No aplicó ninguna migración:
`20260929230000_gastos` ya estaba aplicada desde el despliegue anterior (nota de
abajo). **Lo que sigue es lo que informó el despliegue**, corrido desde el acceso
al VPS y no desde la sesión que escribe esta nota.

**Identidad.** `4b9ac04d4c5a691041749b8281ccacc9254df794` en `origin/main`, el
HEAD del VPS, la imagen, `APP_BUILD_ID`, `APP_IMAGE` y `/api/version`.

**Migraciones.** 44 en el árbol, **44 aplicadas**, ninguna pendiente ni
fallida, y `migrate status` cerró con "Database schema is up to date!". Sin
`migrate resolve`, sin recuperación, sin rollback y sin SQL de escritura a mano.

**Lo que llegó.** Las rutas `GET` y `POST /api/finanzas/gastos`,
`GET /api/finanzas/gastos/categorias`, `GET /api/finanzas/gastos/[gastoId]` y
`POST /api/finanzas/gastos/[gastoId]/pagos`, y `turnos-operativos` abriendo
también con el permiso de gastos. Sin sesión contestan 401. No se hizo una
sonda autenticada en producción porque no hay una documentada; la conducta con
sesión la cubren las pruebas contra PostgreSQL del CI de la PR #111
(`scripts/pruebas-db/gastosApi.mjs`).

**Los datos, sin cambios.** `CategoriaGasto` con sus **7** categorías; `Gasto` y
`PagoGasto` con **0** filas; `CajaMovimientoDePago` con **2**, las de la copia:
el movimiento 772 del `PagoProveedor` 1 y el 1030 del `PagoProveedor` 2.

**Los libros, intactos.**

- Libro de Costos: **ACTIVADO**, con la activación id 1 y su Punto Cero —3.131
  bases, 12.533 ubicaciones, **15.664** versiones PUNTO_CERO—, las huellas y los
  **6** triggers sin cambios.
- Libro de Stock: integridad física en verde, con el Punto Cero de **12.278**
  filas del 2026-09-28 00:19:13.587 UTC. Al control tenía 16.117 movimientos, de
  los cuales 3.839 SIN_ORIGEN: es el libro registrando la operación normal.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-4b9ac04d_20260929_151334.sql.gz`,
  7.458.559 bytes, SHA-256
  `5a4f47ab157e4ded901007aa5c33e0a35090aa677c42498dcfa087229480955f`.
- Sonda PRE en verde (corrida 36588465366) y sonda POST en verde (corrida
  36588727965).
- Salud después: la app arriba y sin reinicios, PostgreSQL healthy y `/login`
  con 200. Sin errores nuevos, sin esperas de locks y sin transacciones largas.

---

## `20260929230000_gastos`: aplicada el 2026-09-29. El núcleo de Gastos

Salió de esta lista con el despliegue de `0e50ce5b14f886d4b6624352117cf564d75efd42`
(merge de la PR #110), desde `406cfb05ef35fb9496f831d5b10a975e05e90d06`. **Lo
que sigue es lo que informó el despliegue**, corrido desde el acceso al VPS y no
desde la sesión que escribe esta nota.

**Identidad.** El mismo SHA en `origin/main`, el HEAD del VPS, la imagen,
`APP_BUILD_ID`, `APP_IMAGE` y `/api/version`. Image ID final `sha256:4b5c3949…`
y digest del registro `sha256:8a3c0dd3…`: de los dos la evidencia trae solo el
prefijo, y no se completan.

**Migraciones.** 44 en el árbol, **44 aplicadas**, ninguna pendiente ni
fallida, y `migrate status` cerró con "Database schema is up to date!". El
clasificador la marcó **aditiva, "Sin coincidencias"**, y salió con 0: sin
autorización manual. Se aplicó **una sola vez**, con un paso, alrededor del
**2026-09-29 12:03:46 UTC**. La migración duró aproximadamente 347 ms y el
`migrate deploy` completo unos 6 s. En las 8 muestras tomadas mientras corría
no hubo ninguna espera de locks. Sin `migrate resolve`, sin recuperación, sin
rollback y sin SQL de escritura a mano.

**Lo que instaló.**

- Las tablas `CategoriaGasto`, `Gasto`, `PagoGasto` y `CajaMovimientoDePago`, y
  el enum `MedioPagoGasto` —`EFECTIVO`, `TRANSFERENCIA`, `MERCADO_PAGO`, `OTRO`—.
- 15 índices, 20 constraints, 2 funciones y **4 triggers** nuevos, los cuatro
  habilitados. Después del despliegue la base tiene 23 triggers no internos en
  total.
- La exclusividad del movimiento de caja: un `CajaMovimiento` no puede ser a la
  vez de un `PagoProveedor` y de un `PagoGasto`. La regla y su porqué están en
  [`docs/business-rules/gastos.md`](../business-rules/gastos.md).

**La copia de los pagos a proveedores.** Antes de migrar había **2**
`PagoProveedor` con `cajaMovimientoId`. Después, `CajaMovimientoDePago` tiene
exactamente **2** filas: el movimiento 772 del `PagoProveedor` 1 y el 1030 del
`PagoProveedor` 2. Ningún pago con movimiento quedó sin su fila, y no hay filas
huérfanas, ni movimientos inexistentes, ni duplicados.

**Los datos.** `CategoriaGasto` quedó con las **7** categorías iniciales,
activas: Servicios (10), Alquiler (20), Sueldos (30), Mantenimiento (40),
Insumos y limpieza (50), Impuestos (60) y Otros (100). `Gasto` y `PagoGasto`
quedaron con **0** filas: **el despliegue no creó ningún dato de negocio**.

**Los libros, sin cambios.**

- Libro de Costos: **ACTIVADO**, con su Punto Cero intacto —**15.664**
  versiones PUNTO_CERO—, la fila de activación intacta, los **6** triggers de la
  activación y las huellas sin cambios.
- Libro de Stock: integridad física en verde y Punto Cero intacto, con
  **12.278** filas de Punto Cero y **15.386** movimientos al momento de la
  verificación.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-0e50ce5b_20260929_120206.sql.gz`,
  7.418.913 bytes, SHA-256
  `beeacd89ac8a208b5f7230b56572a49e7e17bbdbc909994198ff366944b22211`. `pg_dump`
  salió con 0 bajo `pipefail`, `gzip -t` limpio, la marca de dump completo
  presente y 81 tablas.
- Referencia de rollback: la imagen `sha256:7097efc8…`, de `406cfb05`.
- Sonda PRE en verde (corrida 36565494839) y sonda POST en verde (corrida
  36565746222), que confirmó `0e50ce5b14f886d4b6624352117cf564d75efd42`.
- Salud después: la app arriba y sin reinicios, PostgreSQL healthy y `/login`
  con 200. Sin errores de Prisma ni excepciones, sin transacciones largas, sin
  sesiones `idle in transaction` y sin esperas de locks.

---

## `20260929200000_libro_costo_activacion`: aplicada el 2026-09-29. Punto Cero del Libro de Costos

**Historia de costos confiable desde 2026-09-29 03:17:54.566 UTC
(2026-09-29 00:17:54 Argentina).**

Salió de esta lista con el despliegue de `406cfb05ef35fb9496f831d5b10a975e05e90d06`
(merge de la PR #109, que lleva también la #108), desde `e7161e1b`. **Lo que
sigue es lo que informó el despliegue**, corrido desde el acceso al VPS y no
desde la sesión que escribe esta nota.

**Identidad.** El mismo SHA en el HEAD del VPS, la imagen, `APP_BUILD_ID`,
`APP_IMAGE` y `/api/version`.

**Migraciones.** 43 en el árbol, **43 aplicadas**, ninguna fallida, y `migrate
status` cerró con "Database schema is up to date!". El clasificador marcó la
activación **aditiva** y salió con 0. Se aplicó el **2026-09-29 03:17:55 UTC,
al primer intento**, con un paso: sin recuperación tipada, sin `migrate
resolve` y sin ejecutar `libro_costo_activar()` a mano.

**El Punto Cero.**

- `libro_costo_estado()`: **ACTIVADO**.
- Un único instante, **2026-09-29 03:17:54.566 UTC**, y una única transacción,
  txid **120115**.
- `ProductoBase`: **3.131** filas → `CostoBaseVersion`: **3.131** versiones.
- `ProductoLocal`: **12.533** filas → `CostoUbicacionVersion`: **12.533**
  versiones.
- **15.664** versiones PUNTO_CERO en total, todas con origen
  `ACTIVACION_DEL_LIBRO_DE_COSTOS`, sin duplicados y sin huérfanos, y ninguna
  versión posterior al cutover al terminar la verificación.
- Huella base `1b3f562cf086ee0df5a96f220e8bb861`; huella ubicación
  `857c9bac43138f38364b1f4b3aedafd9`.
- `LibroCostoActivacion`: exactamente **1** fila —id 1, txid 120115,
  `versionDesde` 1, `versionHasta` 15666, 3.131 bases y 12.533 ubicaciones—.
- Los **6** triggers de la activación presentes una vez cada uno y habilitados:
  los de captura `ProductoBase_costo_version`, `ProductoLocal_costo_version` y
  `Local_costo_version`, y los tres `*_sin_truncate` de las tablas del libro.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-406cfb05_20260929_031608.sql.gz`,
  7.218.125 bytes, SHA-256
  `64e8304bd958017ea7af197187f868bbca1c8c22680c0404c7b53a0115f8a646`.
- Sonda PRE en verde (corrida 36516395228) y sonda POST en verde (corrida
  36516568096).

**Lo que queda del procedimiento**, para leer si algún día hubiera que
restaurar un backup anterior a este punto y volver a aplicarla: el runbook —PRE,
diagnóstico, recuperación tipada, máximo dos intentos y POST— sigue en el skill
`/deploy`, "La excepción de la activación del Libro de Costos".

---

## `20260929120000_libro_costos`: aplicada el 2026-09-29. El Libro de Costos, instalado e inerte

Salió de esta lista con el despliegue de `e7161e1b` (merge de la PR #107). Lo
que sigue es lo que informó el despliegue desde el acceso al VPS. **Esta nota
llega tarde**: se escribe junto con la de la activación, porque la de aquel
despliegue no llegó a esta lista.

- Aplicada el **2026-09-29 01:17:04 UTC**.
- **El clasificador la marcó NO ADITIVA** por `BEFORE TRUNCATE ON` en la línea
  456. Era un falso positivo: esa línea está dentro del cuerpo de
  `libro_costo_activar()`, que la instalación define y no ejecuta. Se aplicó con
  `DEPLOY_MIGRACION_AUTORIZADA=1`, y la autorización quedó en la bitácora de la
  guardia alrededor de las 01:16 UTC.
- Después de aplicarla, `libro_costo_estado()` dijo **NO_ACTIVADO** y las tablas
  del libro quedaron vacías.
- Backup PRE: `pre-e7161e1b_20260929_011528.sql.gz`. De su SHA-256 esta nota
  solo tiene el prefijo, `ab9f6325…`: el resto no llegó a la evidencia y no se
  completa.
- Sonda PRE en verde (corrida 36507045916) y sonda POST en verde (corrida
  36507215578).

---

## `20260928150000_stock_diario_indice` y `20260928180000_libro_stock_baja_atomica`: aplicadas el 2026-09-28

Salieron de esta lista con el despliegue de `65162c8e` (merge de la PR #95). Lo
que sigue es lo que informó el despliegue desde el acceso al VPS. **Esta nota
también llega tarde**, por el mismo motivo.

- Las dos aplicadas el **2026-09-28 03:31:47 UTC**, en ese orden. Duraron
  aproximadamente 90 ms y 29 ms, respectivamente.
- El índice `MovimientoStock_localId_productoLocalId_dia_id_idx` quedó válido.
- El libro de stock quedó con **12** funciones `libro_stock_*` y **7**
  triggers —las 9 y los 5 de la instalación, más las 3 y los 2 de la
  corrección—, y su Punto Cero intacto.
- Backup PRE: `pre-65162c8e_20260928_033005.sql.gz`. De su SHA-256 esta nota
  solo tiene el prefijo, `f1ef145d…`: el resto no llegó a la evidencia y no se
  completa.
- Sonda PRE en verde (corrida 36373968696) y sonda POST en verde (corrida
  36374133508).

---

## `20260927120000_libro_stock`: aplicada el 2026-09-28. Punto cero del libro de stock

**Historia física de stock confiable desde 2026-09-28 00:19:13.587 UTC
(2026-09-27 21:19:13.587 Argentina).**

Salió de esta lista con el despliegue de `8d393aa0615a0955ed20d972e16f6acd1f730792`
(merge de la PR #93, que lleva también la #92), desde
`7717064821426cbfb988ae72061c0af955fdddf0`. **Lo que sigue es lo que informó el
despliegue**, corrido desde el acceso al VPS y no desde la sesión que escribe
esta nota: son datos de producción que esta sesión no puede ni debe mirar.

**Una corrección a lo que decía esta lista.** Decía que producción estaba en 37 y
que `20260926195732_correccion_caja` estaba pendiente. Era falso:
`correccion_caja` ya estaba aplicada desde el **2026-09-26 20:53:12 UTC** y NO se
aplicó en esta tanda. La lista quedó desfasada porque la nota de aquel despliegue
no llegó a escribirse. En este despliegue entró UNA sola migración, la del libro.

**Migraciones.** 39 en el árbol, **39/39 aplicadas contadas por nombre**, ninguna
pendiente y ninguna fallida sin resolver. `libro_stock` se aplicó **al primer
intento**: la recuperación tipada de la PR #93 **no hizo falta**.

**El punto cero.**

- `StockLocal` al activar: **12.278** filas.
- `ESTADO_INICIAL`: **12.278** filas, exactamente una por fila de `StockLocal`,
  sin huérfanos y sin duplicados, todas con origen `ACTIVACION_DEL_LIBRO`.
- Un único instante: **2026-09-28 00:19:13.587 UTC** = 2026-09-27 21:19:13.587
  Argentina. Día argentino persistido: **2026-09-27**.
- Los **5 triggers** activos y las **9 funciones** `libro_stock_*` presentes.
- El verificador, inmediatamente después: integridad física **VERDE**.
- Al correr el verificador aparece el aviso de Node `MODULE_TYPELESS_PACKAGE_JSON`.
  Es cosmético —Node reparsea el módulo como ES— y no afectó el resultado. No se
  corrige en esta nota.

**El primer movimiento real**, registrado como evidencia y no como dato de prueba:
una venta que ocurrió naturalmente, no generada para probar el libro.

- Venta **29040**, local **4**, productoLocal **7440**.
- `MovimientoStock` **12279**, tipo `CAMBIO`, cantidad **15 → 14**.
- Instante del movimiento **2026-09-28 00:19:55.571 UTC**; la venta se creó a las
  00:19:55.573 UTC.
- Origen `SIN_ORIGEN`. **No es una falla de integridad**: los escritores
  productivos todavía no declaran origen. La cantidad es verdadera; lo que falta
  clasificar es la causa.
- La procesó **la aplicación anterior**, que seguía atendiendo entre migrar y
  recrear, y la capturó el trigger de PostgreSQL. Queda demostrado en producción
  que la captura física no depende de que la app nueva esté levantada.

**El despliegue.**

- Backup PRE: `/srv/produccion/backups/pre-8d393aa0_20260928_001748.sql.gz`,
  SHA-256 `26b31570805b91883b7375b6adca6f4b94e992ac93cbacdda1b92b14bf5f0cb6`.
- Sonda PRE en verde (corrida 36361707501) y sonda POST en verde (corrida
  36361832011).
- Corte real de la aplicación: **3 segundos**.
- PostgreSQL siguió healthy y no se reinició.

**Lo que queda del procedimiento de esta migración**, para leer si algún día
hubiera que restaurar un backup anterior a este punto y volver a aplicarla: el
runbook completo —precheck, candado de la activación, recuperación tipada, máximo
dos intentos y verificación POST— sigue en el skill `/deploy`, "La excepción de
`libro_stock` por lock timeout".

---

`20260926122404_cierre_sin_conteo` (PR #82) salió de esta lista con el
despliegue de `ad7c8109` del 2026-09-26, que llevó a producción los merges #81
(candados del ciclo de cierre, `c1000c8c`, sin migraciones) y #82 (cerrar sin
conteo un corte vencido, `ad7c8109`). Es aditiva: el valor `CERRADO_SIN_CONTEO`
en el enum `EstadoCierrePreparacion` y tres columnas NULLABLE sin default en
`CierrePreparacion` —`cerradoSinConteoEn`, `cerradoSinConteoPorUsuarioId`,
`motivoCierreSinConteo`—. Sin UPDATE, sin backfill, sin DROP.

**Lo que informó el despliegue**, corrido desde el acceso al VPS y no desde la
sesión que escribe esta nota: producción quedó en `ad7c81097e3f0e12c87d28e3f122466049ae7c89`
con **37** migraciones aplicadas, ninguna pendiente ni fallida, la
`20260926122404_cierre_sin_conteo` aplicada, y `migrate status` cerró con
"Database schema is up to date!". Cortes en `CERRADO_SIN_CONTEO`: **cero**, que
es lo esperado: la migración no escribe filas y la acción todavía no se usó.

---

`20260925195156_stock_ingresado_congelado` (PR #79) y
`20260926020000_decision_precio_costo_observado` (PR #80) salieron de esta lista
con el despliegue de `9f18267d` del 2026-09-26. Las dos son aditivas y el
clasificador las marcó **aditivas**: la primera, el enum `UnidadFisicaStock` y
dos columnas NULLABLE sin default en `PedidoProveedorDetalle`; la segunda, una
columna NULLABLE sin default en `DecisionDePrecioProveedor`. Ninguna trae UPDATE
ni backfill.

**Lo que informó el despliegue**, corrido desde el acceso al VPS y no desde la
sesión que escribe esta nota: el contenedor descartable informó las **36** del
árbol y aplicó las dos, y `migrate status` cerró con "Database schema is up to
date!". Backup previo `pre-9f18267d_20260926_095724.sql.gz`; sonda PRE en verde
(corrida 36234263719) y sonda POST en verde (corrida 36234366185).

---

`20260924230000_semana_operativa_ubicacion` salió de esta lista porque
producción ya la tiene aplicada: lo informó Emanuel el 2026-09-25, al pedir la
tanda de la pantalla de Semana operativa (PR-2). Llegó a `main` con el merge del
PR #75 (`f0394d83`). **Esta nota la escribe una sesión de desarrollo, que no
mira el VPS**: el dato es el que dio Emanuel, no una verificación propia. Es
aditiva en estructura —el enum `OrigenSemanaOperativa`, la tabla
`SemanaOperativaVigencia`, su único por (ubicación, fecha), su clave foránea a
`Local`, un CHECK del día 0..6 y un único parcial de "desde siempre"— y SÍ traía
backfill: insertó una vigencia "desde siempre" por cada local cuyos acuerdos de
`AcuerdoDepositoLocal`, en su grupo actual, decían un solo día, sin modificar ni
borrar ninguna fila existente. Qué ubicaciones quedaron sin configurar lo dice
`scripts/diagnostico-semana-operativa.mjs`, de solo lectura.

---

`20260923205422_pagos_a_proveedores` salió de esta lista con el despliegue de
`0a688b5d`, que llevó a producción los merges #65 (Pagos a proveedores) y #66
(cierre de compras con deuda y pago al proveedor) desde `5f85056c`. Es aditiva:
el enum `MedioPagoProveedor`, las tablas `CuentaPorPagarProveedor` y
`PagoProveedor`, sus índices, claves foráneas y tres CHECK sobre esas mismas
tablas nuevas, sin tocar filas ni columnas existentes y sin backfill. El
clasificador, corrido sobre el rango `5f85056c..0a688b5d`, la marcó **aditiva**
y sin coincidencias, y fue la única migración nueva del rango.

**Lo que se comprobó desde fuera del VPS:** `https://operix.cloud/api/version`
contesta 200 con `buildId` `0a688b5db711a3710ed68dc53b7ada68cf4daa1c`, el mismo
SHA que `origin/main`.

**Lo que informó el despliegue**, corrido desde el acceso al VPS y no desde la
sesión que escribe esta nota: producción quedó con **33** migraciones,
`prisma migrate status` cerró con "Database schema is up to date!", y las dos
tablas nuevas existen y **nacieron vacías**. Esto último es lo que cierra la
pregunta de si había pagos históricos con un origen distinto de la ubicación de
la deuda: antes de este despliegue las tablas no existían en producción, así
que no hay ninguno.

`20260923120000_costo_con_el_pie_del_245` salió de esta lista con el despliegue
de `d75a9a11`. El clasificador la marcó —`UPDATE "ProductoBase"`, línea 47— y
**Emanuel la autorizó expresamente** después de que se le informara qué escribe;
se aplicó con `DEPLOY_MIGRACION_AUTORIZADA=1`. El contenedor descartable informó
las **32** del árbol e imprimió "Applying migration".

Comprobada contra la base después de aplicarla: las cuatro fichas quedaron en
$6.283,85 (bases 1111, 1715, 1716) y $7.141,31 (base 2029), sus **veinte**
ubicaciones con el costo nuevo y el precio de venta recalculado con el margen de
cada una —8.900, 8.800, 8.200 y 10.000—, **cero** ubicaciones con el costo
viejo, y las cuatro líneas del comprobante 17 con su `costoFinalUnitario`
corregido.

`20260922170000_conceptos_del_pie` salió de esta lista con el despliegue de
`8972abae`: el contenedor descartable informó las **31** del árbol, imprimió
"Applying migration" y `migrate status` cerró con "Database schema is up to
date!". Comprobada contra la base releyendo el comprobante 17 del pedido 245: la
columna guardó los tres conceptos que el papel de Arcor imprime, con la
percepción de IVA de **$12.386,34**, y el comprobante pasó a CARGADO.

`20260922150000_variacion_normal_de_precios` salió de esta lista con el
despliegue de `75b41311`: el contenedor descartable informó las **30** del
árbol, imprimió "Applying migration" y `migrate status` cerró con "Database
schema is up to date!". Comprobado contra la base después de aplicarla: las
**cuatro** recetas que existen quedaron con la variación en **10**, que es el
DEFAULT y lo que se quería.

`20260922143000_restaurar_costo_hamburguesa` salió de esta lista con el
despliegue de `b345ba3e`: el contenedor descartable informó las **29** del
árbol, imprimió "Applying migration" y `migrate status` cerró con "Database
schema is up to date!".

**Comprobada contra la base después de aplicarla, que es lo que corresponde a
una migración de DATOS:** la ficha y las cinco ubicaciones quedaron en costo
**61703** y venta **80300**, y las ventas del producto desde el cambio siguen
en **cero**.

**El clasificador la marcó NO ADITIVA y frenó**, que es lo que tiene que hacer
con todo `UPDATE`. Se aplicó con `DEPLOY_MIGRACION_AUTORIZADA=1` porque la tanda
que la pidió trae la autorización explícita de Emanuel con los valores exactos
—"restaurá el costo al que tenía antes del cierre"— y no por criterio de quien
desplegaba.

