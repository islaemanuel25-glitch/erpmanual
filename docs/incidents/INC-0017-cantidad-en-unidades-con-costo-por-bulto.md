# INC-0017 — La recepción dejó renglones con la cantidad en unidades y el costo del bulto: pérdida falsa de $ 12,2 millones en la venta interna 15234

**Estado:** la causa ya no ocurre desde `5f37cd8` (2026-12-17, el arreglo del
INC-0016), que está en producción (`5df1a77`). Lo ya grabado **sigue mal**: la
auditoría y la reparación están armadas en la rama
`claude/costo-unidades-por-bulto` y probadas contra Postgres en una base de
prueba. **La migración con los renglones reales es
`20261218024700_reparacion_costo_cantidad_en_unidades`**, generada contra
producción (solo lectura) el 2026-12-18 y probada en la base de pruebas; se
aplica con el próximo despliegue.
**Cuándo:** la venta es del 07/09/2026; la recepción que la reescribió, del
15/09/2026. Cuántas más hay: **sin verificar**, lo dice la auditoría.
**Alcance:** ventas internas del depósito vendidas por bulto, recibidas con
alguna diferencia, cuyo remito salió con el renglón en UNIDAD y sin
presentación congelada (los remitos de antes de que el despacho congelara la
presentación).

## Lo que pasó

**Verificado en producción** con las herramientas de lectura del ERP
(`consultar_ventas` 15234, `consultar_transferencias` 180,
`consultar_historial_producto` de la Super Pancho):

- Venta interna 15234 (#1164), 07/09/2026, `COSTO_PURO`, 27 renglones,
  ganancia −$ 12.228.575,60. Tendría que ser cero.
- Philips 20 común (pack 10): cantidad 20, precio $ 54.594, subtotal
  $ 109.188, costo $ 54.594, ganancia −$ 982.692. Son 2 cartones: el subtotal
  es el de los bultos (20 ÷ 10 × 54.594) y el costo, el del bulto aplicado a
  cada unidad.
- Hamburguesa Casera XL (pack 30): 90 a $ 13.000, subtotal $ 39.000. Salchicha
  Paladini (pack 24): 24 a $ 40.200.
- Super Pancho Paladini: cantidad 24 a $ 8.850 con subtotal $ 8.850. **El pack
  cambió**: la ficha dice 6 hoy, pero el 07/09 era 24 (6 → 24 el 2026-07-29,
  24 → 6 el 2026-09-30, en la bitácora). Con 24 es un bulto, y cierra.

## La causa

**Verificado en código** y reproducido contra Postgres
(`scripts/pruebas-db/costoCantidadEnUnidades.mjs`).

La corrección económica de `confirmar-recepcion` (desde `5049dff`,
2026-09-11) le pasaba a `lineasCorregidasDeProducto` el factor de la ESCALA DEL
REMITO (`escalaDeRecepcion(d).factorPack`). El remito de la transferencia 180
salía en UNIDAD y sin presentación (`presentacionEnvio` nulo): factor 1. Con
factor 1 la corrección no partía en bultos —la cantidad quedaba en unidades—
y sacaba el costo por unidad física como `precioCosto ÷ 1`: el del bulto. La
ganancia quedó subtotal − unidades × costo del bulto.

Es el mismo renglón de código que el INC-0016, del otro lado: allá el factor
llegaba mayor que la escala del renglón y dividía de más; acá llegaba 1 sobre
un renglón de bultos y no dividía.

**Ya no ocurre** desde `5f37cd8` (2026-12-17 17:22 UTC): el costo por unidad
física sale del propio renglón —`cantidadStock ÷ cantidad`—, no del factor que
llega. El candado lo prueba por las rutas con el remito de hoy y con el de la
180 (`b0b7ed2`), y con la cuenta vieja da rojo con la Coca en 12 a $ 22.500 y
−$ 225.000.

## La auditoría (solo lectura)

La misma de INC-0016, `scripts/auditoria/costo-doble-conversion.mjs`, con
la misma selección compartida (`lib/anomalias/costoDivididoPorElPack.js`): esto
se agregó como una **segunda firma**, no como otro buscador. El informe separa
por firma (`porFirma`: "doble división" y "cantidad en unidades con costo por
bulto"), suma la fuente nueva en `porFuente`, y cada renglón sin fuente dice
la suya.

La firma: venta interna corregida por la recepción, cantidad = cantidadStock,
subtotal = cantidad ÷ factor × precio, y costo por unidad de stock ÷ factor =
lo cobrado por unidad de stock, al centavo. **El factor es el de la fecha de la
venta** y lo da la propia venta: el renglón original congelado en
`VentaCorreccion.snapshotAntes` (`cantidadStock ÷ cantidad`). Si el Libro de
Costos tiene ese día, su factor tiene que coincidir. Sin el renglón original,
con dos factores distintos, o con el libro en contra: "sin fuente", no se
repara y no frena. (`CostoBaseVersion` guarda el factor, pero solo desde que
el libro existe, el 30/09: para septiembre la única fuente es la venta.)

## La reparación (plan; generador listo, sin correr)

El mismo esquema que el INC-0016:

- **La tabla** `ReparacionCostoVenta`, sin migración nueva:
  `fuenteDelCosto` es texto y la fuente nueva es "precio del renglón llevado a
  la unidad". `costoPorUnidadDeLaVenta` lleva lo cobrado por unidad de stock;
  el costo y el día del libro van nulos.
- **Costo correcto por unidad de stock** = el precio del renglón al costo
  llevado a la unidad de la cantidad (subtotal ÷ cantidad). Ganancia cero. Solo
  en `COSTO_PURO`: uno con margen y la misma forma queda sin fuente.
- **La migración** la escribe
  `scripts/correcciones/generarReparacionCostoDividido.mjs --firma
  cantidad-en-unidades`, en LECTURA. Lleva cada renglón con su antes y su
  después. Al aplicarse aborta entera si un renglón es de una venta sin
  transferencia o si uno de esta fuente no es `COSTO_PURO`, no queda en
  ganancia cero o no tiene cantidad = cantidadStock; toca un renglón solo si
  sigue con el costo y la ganancia de antes y no está ya en la tabla
  (idempotente); mueve la cabecera por la diferencia exacta; deja
  `venta.reparar_costo` en la bitácora. El generador no escribe nada y sale
  con 1 ante una comercial con cualquiera de las dos firmas.
- **La reversión**: `node scripts/correcciones/reversionReparacionCostoDividido.mjs
  --firma cantidad-en-unidades` deshace solo las tandas de esta fuente y deja la
  del INC-0016 como está.
- **Candado**: `scripts/pruebas-db/reparacionCantidadEnUnidades.mjs`, con
  cuatro contrapruebas en rojo (ver su encabezado).

### Comandos, para la sesión del servidor

Auditoría contra la base de pruebas, con la imagen de pruebas y en su red,
como `restaurar-cliente-oauth.mjs` (docs/deploy/ENTORNO-PRUEBAS.md), sin
imprimir la URL:

    DATABASE_URL=<la de pruebas> node --import ./scripts/alias-loader.mjs scripts/auditoria/costo-doble-conversion.mjs [--json]

Generar la migración, solo cuando Emanuel lo autorice:

    DATABASE_URL=<la base a reparar> node --import ./scripts/alias-loader.mjs scripts/correcciones/generarReparacionCostoDividido.mjs --firma cantidad-en-unidades

Escribe `prisma/migrations/<fecha>_reparacion_costo_cantidad_en_unidades/`.
Como con el INC-0016: generar contra pruebas, aplicarla ahí, y para producción
volver a generarla contra producción. Al agregarla suben los tres censos de
migraciones y entra en `docs/deploy/MIGRACIONES-SIN-APLICAR.md`.

**Qué reportes cambian:** los mismos que en el INC-0016 — Auditoría POS
(Balances y Productos), el detalle de la venta y los detectores de costo.
Finanzas, Reportes → Ventas, Turnos y el Resumen financiero no cuentan las
ventas internas y no cambian.

**Lo que no se arregla:** el PRECIO y la cantidad del renglón quedan como
están (20 a $ 54.594 con subtotal $ 109.188). Corregir la cantidad sería tocar
cantidades, que la reparación no hace; los importes cobrados están bien.

## Lo que dio la auditoría en producción

**Verificado** el 2026-12-18 contra producción (`5df1a77a`, solo lectura):

- "doble división" (INC-0016): 0 pendientes, ya reparada.
- "cantidad en unidades con costo por bulto": 267 renglones en 5 ventas
  internas, todas del depósito a Casiano casas y de septiembre de 2026, por
  −$ 96.254.145,71: 13317 (74 renglones), 14029 (81), 15234 (los 27), 15973
  (28) y 15976 (57). Todos `COSTO_PURO`, con cantidad = cantidadStock y factor
  mayor que 1. **Ninguno sin fuente** y ninguna comercial.
- El renglón 70688 (Super Pancho) sale reparable con factor 24, como se
  esperaba: 8850 → 368,75.
- El generador dio los mismos 267 renglones, uno por uno, con el mismo antes,
  el mismo después y el mismo impacto.
