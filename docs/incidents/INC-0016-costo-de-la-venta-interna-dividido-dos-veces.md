# INC-0016 — El costo de la venta interna quedó dividido dos veces por el pack al recibir con diferencias

**Estado:** arreglado en la rama `claude/eager-johnson-o0wxut`, **sin desplegar**.
La reparación de lo ya grabado está armada (autorizada por Emanuel el
2026-12-17) y probada contra Postgres en una base de prueba; **la migración con
los renglones reales todavía no existe**: se genera contra la base de pruebas
del VPS (ver "La reparación", abajo).
**Auditoría en pruebas** (copia de producción al 2026-12-17 00:21): 39 renglones
en 24 ventas internas del depósito —Mini unidas 17 / 11 / $ 383.286,05, Casiano
casas 22 / 13 / $ 286.030,63—, $ 669.316,68 de ganancia que no existe; ninguna
venta comercial.
**Cuándo:** se ve en la venta 102166 (2026-12-11) y en la 105262 (2026-12-14).
Desde cuándo pasa: **sin verificar** — el código que divide es de la corrección
económica de la recepción (2026-09-11); cuántos renglones hay lo dice la
auditoría, que todavía no se corrió contra una base con datos reales.
**Alcance:** ventas internas del depósito a un local vinculado, recibidas por el
local con alguna diferencia, con renglones vendidos en "Unidad suelta".

## Lo que pasó

**Verificado en la base de producción**, por las herramientas de lectura del
ERP (`ver_producto` 133 y 38, `consultar_ventas` 102166 y 105262):

- COCA COLA 1,5 L (ficha 133, pack de 6 a $ 22.500): venta interna 102166 a
  Casiano casas, transferencia #810. 16 unidades a $ 3.750. Quedó con costo
  $ 625 en las sueltas y $ 50.000 de ganancia que no existe.
- ACEITE COCINERO 900 ML X15 (ficha 38, pack de 15 a $ 56.500): venta interna
  105262 a Mini unidas, transferencia #835, renglón 267073. 9 unidades a
  $ 3.766,67, subtotal $ 33.900,03, COSTO_PURO. Quedó con `precioCosto`
  $ 251,11 y ganancia $ 31.640,03. El renglón 267072 del mismo producto tiene
  cantidad 0 con precio y costo de la unidad.

Las dos ventas figuran como corregidas (`correccion.corregida`).

## La causa

**Verificado en código** y reproducido contra Postgres:
`lib/transferencias/correccionEconomica.js`, función
`lineasCorregidasDeProducto`, el renglón

    costoUnitarioFisico = (Number(vd.precioCosto) || 0) / f;

La venta se grababa bien: `pos-ventas/crear` congela el costo en la escala de
cada renglón (por pack en NORMAL, por unidad en UNIDAD_REMANENTE). Cuando el
local confirma la recepción con **cualquier** diferencia, `confirmar-recepcion`
llama a `aplicarCorreccionEconomica`, que **reescribe todos los renglones de los
productos del remito** —también los que llegaron justos— repartiendo lo recibido
en bultos y sueltas. Para el costo de la unidad dividía el `precioCosto` del
renglón original por el factor del pack, dando por hecho que el renglón era de
packs. Uno vendido en unidades ya traía el costo de la unidad, y quedaba
dividido otra vez: 3.750 ÷ 6 = 625; 3.766,67 ÷ 15 = 251,11. El precio no tuvo el
problema porque ya salía de `subtotal ÷ cantidadStock`.

Además, el renglón de bultos llevaba el precio y el costo del renglón original
con la cantidad en bultos: "2 packs a $ 3.750" de costo.

## Qué afecta y qué no

- **Afecta:** renglones vendidos en una escala menor que la presentación —modo
  Unidad suelta con factor mayor que 1, y por la misma cuenta los sueltos de
  tercer nivel— de ventas internas cuya recepción tuvo alguna diferencia. En un
  renglón mixto (el mismo producto en bultos y en unidades) se rompe el de
  unidades.
- **No afecta:** renglones vendidos por pack (el factor es el correcto), por
  kilo o por pieza (factor 1), ventas internas recibidas sin diferencias (la
  corrección no corre), y ventas comerciales: no pasan por la recepción y la
  corrección de una venta desde Reportes usa la escala de cada renglón
  (`escalasDeLineaExistente`). El detector `costo_multiplicado_por_pack` puede
  marcar comerciales por otras causas; la auditoría las informa aparte.
- **Stock, cantidades, deuda, caja, transferencias e importes cobrados:** no
  cambian. Lo único mal es el costo congelado y la ganancia que se deriva.

## El arreglo

El costo de la unidad sale ahora de la escala del propio renglón
(`cantidadStock ÷ cantidad`) con `unidadDelBulto`, la conversión que ya existía:
se sacó la segunda división, no se agregó una tercera. El renglón de bultos lleva
precio y costo del bulto.

**Probado contra Postgres** con `scripts/pruebas-db/costoCorreccionRecepcion.mjs`:
vende por `pos-ventas/crear` a un cliente vinculado con lista a costo (bulto,
unidades, mixto, kilo, pieza), el local recibe con un faltante por las rutas, y
se miran las filas de `VentaDetalle`. Después: Coca a $ 3.750 y Aceite a
$ 3.766,67 por unidad, ganancia cero; la venta comercial con margen, igual que
antes. **Con la división vieja reproduce producción al centavo** (625 y
$ 50.000; 251,11 y $ 31.640,03).

## La auditoría (solo lectura)

`scripts/auditoria/costo-doble-conversion.mjs`. Reusa `ventasContraElLibro`, el
mismo cálculo del chequeo `costo_multiplicado_por_pack`, sobre todo el historial
valorizado (no los 7 días del chequeo), y baja cada grupo a sus renglones. Por
renglón: interna o comercial, si la venta pasó por la corrección de la
recepción, el costo congelado y el del libro de ese día, el costo correcto del
renglón y la ganancia inflada. Totales por fecha, producto, local y venta,
separados interno y comercial, y el grupo con la firma exacta de esta causa
(interna, corregida por recepción, congelado = libro ÷ factor).

Contra Postgres, en la misma prueba de base: con el defecto encuentra 4
renglones de 1 venta y $ 84.140 de impacto; con el arreglo, ninguno.

Por qué el conteo puede diferir del chequeo de salud: el chequeo mira los
últimos 7 días y cuenta anomalías **pendientes** por producto; la auditoría mira
todo y cuenta renglones. Y una venta que entre mientras corre puede hacer que un
grupo no cuadre: el informe lo dice por ubicación (`coincide`).

Se corre así, contra la base que se quiera auditar (nivel LECTURA, no escribe):

    DATABASE_URL=<la base> node --import ./scripts/alias-loader.mjs scripts/auditoria/costo-doble-conversion.mjs [--desde AAAA-MM-DD] [--hasta AAAA-MM-DD] [--local N] [--json]

## Qué pantallas y reportes leen ese costo

Enumerado con `git grep --untracked` sobre `app/`, `lib/` y `components/` de
`precioCosto`, `ganancia`, `costoTotal`, `gananciaBruta` y `gananciaNeta` (y sus
nombres entre comillas en SQL), quedándose con lo que lee ventas, y siguiendo a
quién llama cada ruta. **Verificado en código** el filtro de la primera lista.

**No lo muestran** porque dejan afuera las ventas internas con
`whereVentaComercial` (`lib/ventas/filtroVentaComercial.js`: venta sin
transferencia y sin anular):

- Finanzas: el tablero y el Resumen financiero (`api/finanzas/tablero`,
  `lib/finanzas/resumenFinanciero.js`), incluido el costo de lo vendido (CMV) y
  el desglose de ventas sin costo; en el chat, `consultar_resumen_financiero`.
- Reportes → Ventas: totales, por operario, por medio de pago y rentabilidad por
  producto (`api/reportes-ventas/general`, `resumenVentas.js`,
  `rentabilidadProductos.js`, `porQuePerdio.js`); en el chat, `consultar_ventas`
  sin ventaId y `analizar_ventas_por_medio_pago`.
- Turnos y cierres ("Costo de la mercadería", "Ganancia de las ventas"); en el
  chat, `consultar_caja`.
- Dashboard (`gananciaNetaHoy`, que además ninguna pantalla dibuja hoy).

**Sí lo muestran**, porque no excluyen las internas:

- Auditoría POS → Balances y → Productos (`api/auditoria-pos-ventas/resumen`,
  `medios`, `balances`, `productos`, `tickets`): costo, ganancia y margen por
  período, por medio, por producto, y los "tickets conflictivos". Es la vista
  técnica y a propósito no filtra. `operadores` también lee la cabecera, pero
  ninguna pantalla la usa hoy.
- El detalle de una venta (`reportes-ventas/[ventaId]`, escritorio y celular, y
  el editor de corrección), con costo y ganancia por renglón; en el chat,
  `consultar_ventas` con ventaId.
- Los detectores de costo (`costo_multiplicado_por_pack` y los demás de
  `detectoresCostos.js`): en el chat, `consultar_anomalias_operativas` y
  `ejecutar_chequeos_salud`.

No leen el costo de la venta: Tesorería, Pago a depósito y el resto de
transferencias (usan `TransferenciaDetalle.precioCosto`, que está bien), el
historial del producto, clientes.

**Sin verificar:** una venta interna que no tenga fila de transferencia (solo el
cliente vinculado) contaría como comercial en todas las de la primera lista. No
se relevó si existe alguna.

## La reparación

Autorizada por Emanuel el 2026-12-17. Las piezas:

- **La selección**, una sola: `renglonesDelCostoDividido` y
  `seleccionDeLaReparacion` en `lib/anomalias/costoDivididoPorElPack.js`. Corre
  `ventasContraElLibro`, la del chequeo `costo_multiplicado_por_pack`, y la usan
  la auditoría, el generador y los candados. Reparable = venta interna,
  corregida por la recepción, y costo congelado por unidad = costo del libro
  del día ÷ factor, al centavo de la escala guardada (251,11 × 15 da 3.766,65 y
  no 3.766,67: el centavo del redondeo se multiplica con él).
- **La tabla**, `ReparacionCostoVenta` (migración
  `20261217120000_reparacion_costo_venta`): una fila por renglón reparado con el
  costo y la ganancia de antes y de después, la cabecera de la venta antes y
  después, el costo del libro usado, el día del libro, `reparadaEn` y
  `revertidaEn`.
- **La migración que repara** la escribe
  `scripts/correcciones/generarReparacionCostoDividido.mjs`, en LECTURA, contra
  la base a reparar. Lleva cada renglón con su antes y su después **escritos
  por la función**: el costo del libro de un día solo existe en JavaScript
  (`costoCongeladoPorDia`), y calcularlo en SQL sería un segundo motor. El
  generador no escribe nada y sale con 1 si encuentra un renglón comercial con
  la firma, uno con la firma que el detector no marcó, o una ubicación donde
  detector y renglones no cuadran (los días sin libro: ver abajo). La
  migración, al aplicarse, vuelve a abortar entera si un renglón es de una
  venta sin transferencia o no trae su fuente de costo; toca un
  renglón solo si sigue con el costo y la ganancia de antes y no tiene fila en
  la tabla (idempotente); mueve `costoTotal`, `gananciaBruta` y `gananciaNeta`
  de la venta por la diferencia exacta; y deja una entrada
  `venta.reparar_costo` en la bitácora por venta, con origen MIGRACION. No toca
  stock, cantidades, importes, pagos, transferencias, deudas, caja, fichas, ni
  `Venta.version`; no usa `VentaCorreccion`.
- **La reversión**: `node scripts/correcciones/reversionReparacionCostoDividido.mjs`
  escribe una migración (siempre la misma, sin datos) que lee la tabla y
  devuelve cada renglón y cada venta a su valor de antes, solo donde siguen en
  el "después", marca `revertidaEn` y deja `venta.revertir_reparacion_costo` en
  la bitácora. Se commitea y se despliega como cualquier migración.
- **Los candados**: `scripts/pruebas-db/reparacionCostoDividido.mjs`, contra
  Postgres, con la venta y la recepción hechas por las rutas y el defecto
  reproducido con la cuenta de la división vieja (afirmando antes que da los
  números de producción).

**Lo que falta, y es del servidor:** generar la migración contra la base de
pruebas, revisarla, commitearla en esta rama y desplegar la imagen en pruebas.
Los renglones que se rompan en producción entre la copia de pruebas y el
despliegue del arreglo no van a estar en esa lista: la auditoría después del
despliegue los muestra, y se genera otra con el mismo comando.

**El renglón de bultos vacío** que la corrección deja cuando todo fue suelto
(como el 267072 de la venta 105262) no se repara: tiene cantidad 0, no suma
costo ni ganancia, y el detector no lo mira. Queda con el costo de la unidad
que le puso la división vieja.

**Qué reportes cambian.** Solo los de la segunda lista de la sección anterior:
Auditoría POS (Balances y Productos) del depósito en los días de esas ventas
—baja la ganancia, sube el costo, y pueden salir de "tickets conflictivos"—, el
detalle de cada venta reparada, y los detectores de costo, que dejan de
marcarlas. Finanzas, Reportes → Ventas, Turnos y cierres y el Resumen
financiero **no cambian**: nunca contaron esas ventas. Los totales cobrados no
cambian en ninguna.

### Los días sin Libro de Costos (decisión de Emanuel, 2026-12-17)

El generador, corrido en el VPS contra la base de pruebas, abortó como estaba
escrito: 187 renglones de 15 ventas internas del 02/09 al 25/09/2026 (13317,
14029, 15234, 15973, 15976, 16784, 17211, 17637, 20681, 22968, 22970, 22988,
23005, 24393 y 25996) con la forma del caso, de días sin libro (empieza el
30/09). Decisión: cubrirlos con una segunda fuente, sin tocar la regla de los
días con libro.

- **Fuente "precio de la venta al costo"**: solo renglones `COSTO_PURO`. Es el
  error si el costo congelado por unidad de stock × el factor es el precio
  cobrado por unidad de stock (`subtotal ÷ cantidadStock`), con un centavo de
  tolerancia; el costo correcto es ese precio en la escala del renglón y la
  ganancia, cero. **Se mide por unidad de stock y no campo contra campo** —
  `precioCosto × factor` contra `precio`— porque el renglón de bultos que
  dejaba la división vieja llevaba el precio y el costo de la UNIDAD con la
  cantidad en bultos ("2 packs a $ 3.750", subtotal $ 45.000): campo contra
  campo no coincidía nunca ahí, estando roto.
- **"Sin fuente de costo, no reparado"**: los expuestos de esos días que no son
  `COSTO_PURO` o cuyo costo no es ni el precio ni el precio ÷ factor. No frenan
  la reparación: el generador los imprime con venta, renglón, producto y fecha,
  y la migración los lista en su encabezado. Uno `COSTO_PURO` cuyo costo ya es
  el precio está bien y no se lista.
- **Cada fila** de `ReparacionCostoVenta` dice su fuente (`fuenteDelCosto`, y
  `costoPorUnidadDeLaVenta` o el costo y el día del libro; migración
  `20261217190000_reparacion_costo_venta_fuente`), y la bitácora lo repite en
  cada renglón. La migración que repara exige al aplicarse que un renglón de
  esa fuente sea `COSTO_PURO` en la base y quede con ganancia cero.
- **La auditoría** cuenta los dos tipos de día con la misma selección, separa
  las dos fuentes (`porFuente`) y lista `sinFuente`; el candado comprueba que
  da los números del generador.
- Sigue abortando ante cualquier renglón de venta comercial con la firma.

**Lo que no se arregla:** el PRECIO del renglón de bultos queda con el de la
unidad ("2 × $ 3.750" con subtotal $ 45.000). Es un dato de presentación que la
reparación no toca —corrige costo y ganancia, nada más—; los importes están
bien.

**Sin verificar:** si hay renglones de sueltos de tercer nivel afectados; y
cuántos de los 187 renglones de septiembre son `COSTO_PURO` con la firma: eso
lo dice el generador corrido de nuevo en el VPS.
