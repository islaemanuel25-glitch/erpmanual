# Auditoría técnica 2026-12-18 — errores de programación

Rama `auditoria/2026-12-18`, sin juntar con `main` y sin desplegar. Todo se
ejecutó en el PostgreSQL local de la sesión, sobre las bases de la lista blanca
(`erpazul_term_test`, `erpazul_correccion_test`, `erpazul_migration_test`) y sus
copias descartables del corredor. Producción no se tocó: lo único leído de
producción fue la Bitácora del 2026-11-16 y la historia del producto 2210, de
solo lectura, para el punto 1.a. Sin navegador ni capturas.

Alcance de los arreglos: AUD-01 está corregido, y AUD-31 en la tanda siguiente
del mismo día (sin leer producción). Cada otro confirmado tiene
su prueba, que falla hoy y está marcada `todo` con su id, así la suite queda en
verde. Las correcciones van en tandas siguientes, una por defecto.

Las sospechas se investigaron el 2026-12-20 (rama `investigacion/sospechas`):
cada una terminó CONFIRMADA o DESCARTADA en su sección. Las confirmadas son
AUD-56 a AUD-61, y sus pruebas están en `aud6Sospechas.mjs`.

Las pruebas nuevas: `scripts/pruebas-db/aud2*.mjs`, `aud3BolsaDe78.mjs`,
`aud4IntegridadVentaInterna.mjs`, `aud5RendimientoAnomalias.mjs` (va en
CORREN_SOLAS: cronometra), `aud5PoolEnTransaccion.mjs`, y el candado puro
`lib/pos-ventas/aud31ConsumoDePiezaFueraDeKilo.test.mjs`. En los `todo`, las
precondiciones (que el caso se armó, que la carrera quedó forzada) NO son
`todo`: si se rompen, la corrida da rojo. Solo la afirmación del defecto lo es.

Ordenados por impacto en plata.

**Medir el daño histórico (2026-12-20):** las consultas de medición de abajo
están juntas en `scripts/medir-danos-auditoria.mjs`, de solo lectura, que viaja
en la imagen. Cómo se corre en el VPS: `docs/deploy/MEDIR-DANOS-AUDITORIA.md`.
Dos cambios respecto de lo escrito acá: AUD-21 toma la escala de la
reinterpretación de origen `CAMBIO_DE_ESCALA` de la misma ficha (la que escribe
el mismo cambio), y AUD-22 y AUD-22b convierten `origenRef` a número solo si lo
es, para que un origen no numérico no corte la consulta.

## CONFIRMADOS

### AUD-31 · POS del depósito: una bolsa "por pieza" descuenta 1 en vez de 78

- Módulo: POS / stock del depósito. Archivo y función:
  `lib/pos-ventas/consumoStock.js`, `cantidadParaStockNormal`.
- Causa raíz: decide "vende por pieza" con `modoVentaDeposito === "PIEZA"` y
  `pesoReferenciaKg > 0`, sin preguntar si el producto se mide en kilos. El
  predicado canónico `esFiambreFijoEnUbicacion` sí lo pregunta; por eso el
  remito de la misma venta salió "0 PACK x78 + 1". Es la causa raíz del 2210:
  cada bolsa descontó 1 unidad de stock, el remito valió 1/78 de bolsa
  ($ 93,81) y la venta cobró $ 7.316,96. La divergencia ya figuraba como deuda
  en `copiasPredicadoFiambre.test.mjs`; desde el 2026-11-16 la tapa solo que
  crear y editar producto rechazan esa ficha (`piezaFijaFueraDeKilo`). Una
  ficha así que ya esté en la base sigue vendiendo de a 1/78, y ningún chequeo
  de salud las busca.
- Reproducir: ficha `pack`, factor 78, `modoVentaDeposito` PIEZA, peso 0,5 kg;
  vender 1 bolsa en el depósito: `cantidadStock` 1, no 78.
- Impacto: el depósito queda con 77 unidades de más por bolsa vendida, el
  destino con 77 de menos, y el remito valorizado a 1/78. En el 2210 obligó a
  una corrección a mano de trece ventas internas; en la #342 derivó en una venta
  inflada a $ 570.722,88 (arreglado en el código por `26e871d4`).
- Corrección: **CORREGIDO el 2026-12-18** en la rama `auditoria/2026-12-18`.
  `cantidadParaStockNormal` decide "se cuenta en piezas" con
  `esFiambreFijoEnUbicacion`, el predicado único. Todos los caminos que
  calculan cuánto stock sale de una venta pasan por esa función: el cobro
  (`pos-ventas/crear`, que también recibe la venta en espera retomada y la cola
  offline, porque las dos terminan en esa ruta), la venta interna con
  transferencia (el remito sale del `cantidadStock` que congela el cobro), el
  consumo personal y la corrección completa (`resolverLineasCorregidas`). Tenían
  copia propia del predicado viejo y se unificaron: la reconstrucción legacy de
  la corrección (`enriquecerReconstruccion`, `reconEsPiezaFiambre`) y una
  bandera `esFiambrePieza` del editor que no leía nadie y se borró.
  `cargarMapsProductos` no traía `modoCompraProveedor` ni `pesoEsFijo`, que el
  predicado necesita: ahora los trae. `copiasPredicadoFiambre.test.mjs` bajó de
  15 a 12 copias conocidas y su tope con ellas.
- Lo que el arreglo NO cambia, y es a propósito: anular y corregir devuelven lo
  congelado en `VentaDetalle.cantidadStock`, no lo recalculado. Una venta vieja
  de dos bolsas que descontó 2 devuelve 2 al anularse, no 156. Si la devolución
  se recalculara, el factor se aplicaría dos veces para el otro lado.
- Cambio de alcance que conviene saber: el predicado único exige además
  `modoCompraProveedor = UNIDAD`. Una ficha en kilos con pieza en el depósito
  pero comprada por bulto deja de contarse en piezas en la venta, igual que ya
  no se contaba en la recepción ni en el remito. La primera consulta de abajo
  la incluye.
- Pruebas: `lib/pos-ventas/aud31ConsumoDePiezaFueraDeKilo.test.mjs` (dejó de ser
  `todo`; contraprueba: con la función vieja, rojo "esperaba 78 y salió 1") y
  `scripts/pruebas-db/aud31VentaViejaDeBolsa.mjs`: una bolsa vendida hoy por la
  ruta descuenta 78; anular una venta vieja devuelve lo congelado; corregirla
  devuelve lo congelado y descuenta lo nuevo con el cálculo de hoy.
  Contrapruebas: con la función vieja, rojo; con la devolución recalculada en
  la anulación y en la corrección, rojo.
- Producción, solo lectura, SIN CORRER. Las fichas que hoy están en esta
  configuración (todas las que la venta trataba como pieza y el predicado único
  no): SELECT id, nombre, unidad_medida, "modoCompraProveedor", factor_pack,
  modo_envio, "modoVentaDeposito", "pesoEsFijo", "pesoReferenciaKg", activo
  FROM "ProductoBase" WHERE "modoVentaDeposito" = 'PIEZA' AND
  COALESCE("pesoReferenciaKg", 0) > 0 AND NOT (unidad_medida::text = 'kg' AND
  "modoCompraProveedor"::text = 'UNIDAD') ORDER BY id;
- Producción, solo lectura, SIN CORRER. Las ventas históricas afectadas y el
  faltante por ubicación. Un renglón afectado es una venta no anulada del
  depósito, de una de esas fichas (más la 2210, que ya se corrigió y no sale en
  la consulta anterior), que congeló 1 por bolsa y cuyo producto sale por
  bulto. En el depósito el sistema quedó con unidades DE MÁS (las que salieron
  y no se descontaron); en el local destino de una venta interna, con unidades
  DE MENOS (el remito valió 1 por bolsa): WITH fichas AS (SELECT id FROM
  "ProductoBase" WHERE ("modoVentaDeposito" = 'PIEZA' AND
  COALESCE("pesoReferenciaKg", 0) > 0 AND NOT (unidad_medida::text = 'kg' AND
  "modoCompraProveedor"::text = 'UNIDAD')) OR id = 2210), lineas AS (SELECT
  v.id AS venta, v."createdAt" AS fecha, v."localId" AS deposito, t."destinoId"
  AS destino, b.id AS base, b.nombre, vd.cantidad, vd."cantidadStock",
  vd.cantidad * b.factor_pack - vd."cantidadStock" AS diferencia FROM
  "VentaDetalle" vd JOIN "Venta" v ON v.id = vd."ventaId" JOIN "Local" l ON
  l.id = v."localId" JOIN fichas f ON f.id = vd."productoBaseId" JOIN
  "ProductoBase" b ON b.id = f.id LEFT JOIN "Transferencia" t ON t."ventaId" =
  v.id AND t."canceladaEn" IS NULL WHERE l.es_deposito AND v."anuladaEn" IS
  NULL AND vd."cantidadStock" = vd.cantidad AND COALESCE(b.factor_pack, 1) > 1
  AND COALESCE(b.modo_envio::text, CASE WHEN b.unidad_medida::text IN ('pack',
  'cajon') THEN 'SOLO_BULTO' ELSE 'SOLO_UNIDAD' END) <> 'SOLO_UNIDAD') SELECT
  'deposito: de mas en sistema' AS lado, deposito AS ubicacion, base, nombre,
  COUNT(*) AS renglones, MIN(fecha) AS desde, MAX(fecha) AS hasta,
  SUM(diferencia) AS unidades FROM lineas GROUP BY deposito, base, nombre UNION
  ALL SELECT 'destino: de menos en sistema', destino, base, nombre, COUNT(*),
  MIN(fecha), MAX(fecha), SUM(diferencia) FROM lineas WHERE destino IS NOT NULL
  GROUP BY destino, base, nombre ORDER BY 1, 2, 3;
  Dos límites que hay que leer junto con el resultado: usa el factor de HOY de
  la ficha (si cambió desde la venta, la diferencia cambia con él), y no sabe
  de la corrección a mano del 2026-11-16 (bitácora 7827–7840), que ya compensó
  trece ventas internas de la 2210: esas aparecen y hay que restarlas.

### AUD-41 · Venta interna fiada recibida con faltante: la cuenta corriente sigue cobrando lo que no llegó

- Módulo: transferencias / ventas internas / cuenta corriente. Archivo y
  función: `lib/transferencias/aplicarCorreccionEconomica.js`,
  `aplicarCorreccionEconomica`, llamada desde
  `app/api/transferencias/confirmar-recepcion/route.js`.
- Causa raíz: si la venta interna fue FIADO, `pos-ventas/crear` escribe el
  débito en `MovimientoCuenta` por el total. Al recibir con faltante, la
  corrección económica baja `Venta.total` y el `VentaPago` FIADO, pero no
  compensa `MovimientoCuenta`. Es explícito ("no crea MovimientoCuenta", y lo
  sostienen el candado 42 de `integracionVenta.test.mjs` y el 20c de
  `recepcionDiferencias.test.mjs`): vale para no inventar deuda nueva, pero acá
  la deuda ya existía y queda inflada. La corrección desde Reportes sí compensa
  (`ajustarCuentaCorriente`).
- Reproducir: venta interna FIADO de 2 packs de Coca y 5 CIF; el local recibe
  con un CIF de menos.
- Impacto: la venta baja de $ 54.163,35 a $ 52.330,68 y la cuenta corriente
  sigue debiendo $ 54.163,35. Por cada venta interna fiada recibida con
  faltante, el local queda debiendo la mercadería que no llegó.
- **Decisión de negocio de Emanuel (2026-12-18):** cuando un local recibe con
  faltante una venta interna fiada, su cuenta corriente baja exactamente lo
  mismo que baja la venta. Cada local paga solo la mercadería que le llegó.
- Corrección: **CORREGIDO el 2026-12-18** en la rama `arreglo/aud-41`, sin
  juntar con `main`. `aplicarCorreccionEconomica`, después de escribir la
  `VentaCorreccion` de la recepción, llama a `ajustarCuentaCorriente` (la misma
  pieza que usan la corrección completa y la anulación) con los totales del
  MISMO plan que reescribe la venta: reversa de lo que se debía y débito de lo
  que llegó. Es la misma transacción de `confirmar-recepcion`. Los dos
  movimientos llevan `ventaId` y `correccionId`, y la corrección nombra la
  transferencia en su `idempotencyKey`: ése es el documento. Un reintento no
  aplica dos veces: la ruta rechaza una recepción ya confirmada, el plan no ve
  diferencia contra la venta ya corregida, y por debajo están los únicos
  `(ventaId, idempotencyKey)` de la corrección y `(ventaId, tipo,
  correccionId)` del movimiento. Si la venta es fiada y el local de origen no
  tiene grupo, la recepción entera se frena con un 409 legible
  (`VENTA_FIADA_SIN_GRUPO_PARA_CUENTA`) en vez de dejar la venta corregida y la
  cuenta vieja. Sin migración.
- Para poder reusarla, `ajustarCuentaCorriente` se mudó a
  `lib/pos-ventas/ajusteCuentaCorriente.js` (y `correccionCompletaServer` la
  reexporta): el aplicador tiene prohibido importar el flujo COMPLETA (candado
  20e de `recepcionDiferencias.test.mjs`). El candado 20c dejó de prohibir la
  cuenta corriente y el 20f nuevo exige el ajuste con la pieza compartida.
- El caso inverso: un **sobrante** no se factura (regla del 2026-11-16, "recibir
  de más no factura de más"), así que la venta y la cuenta quedan iguales. Un
  **producto agregado al recibir** sí sube la venta, y la cuenta sube lo mismo
  por el mismo camino.
- La anulación: **una recepción confirmada no se puede anular** por ningún
  camino. Cancelar el remito contesta 409 ("Ya fue recibida"). Anular la venta
  desde el POS se rechaza porque tiene remito. Las dos quedan con la cuenta
  igual a la venta corregida. La anulación de una venta sin remito revierte el
  total vigente, así que si algún día se abre ese camino, la cuenta llega a
  cero.
- Pruebas: `scripts/pruebas-db/aud4IntegridadVentaInterna.mjs`, cinco pruebas
  de AUD-41 normales: el faltante, el reintento (por la ruta y por el aplicador
  directo), el sobrante, el agregado y la anulación rechazada. Contraprueba:
  sin la llamada al ajuste, el faltante da rojo.
- Producción, solo lectura, **no corrida**: las ventas internas fiadas vivas
  cuya cuenta corriente no coincide con el total de la venta, con la diferencia
  por local que recibe. Diferencia positiva = el local debe de más. Una venta
  interna es la de un cliente con `localVinculadoId`. Fiada es el pago FIADO o
  el flag legado. Se validó contra el esquema de una base local vacía (corre,
  cero filas). WITH internas AS (SELECT v.id, v.numero, v."localId" AS
  local_vende, cl."localVinculadoId" AS local_recibe, v.total FROM "Venta" v
  JOIN "Cliente" cl ON cl.id = v."clienteId" WHERE cl."localVinculadoId" IS NOT
  NULL AND v."anuladaEn" IS NULL AND (v."esFiado" OR EXISTS (SELECT 1 FROM
  "VentaPago" p WHERE p."ventaId" = v.id AND p.medio = 'FIADO'))), deuda AS
  (SELECT m."ventaId", SUM(CASE WHEN m.direccion = 'DEBITO' THEN m.monto ELSE
  -m.monto END) AS deuda_cc FROM "MovimientoCuenta" m WHERE m."ventaId" IS NOT
  NULL GROUP BY m."ventaId") SELECT i.local_recibe, l.nombre, COUNT(*) AS
  ventas, SUM(ROUND(COALESCE(d.deuda_cc, 0) - i.total, 2)) AS diferencia,
  STRING_AGG(i.numero::text, ', ' ORDER BY i.numero) AS ventas_numero FROM
  internas i LEFT JOIN deuda d ON d."ventaId" = i.id JOIN "Local" l ON l.id =
  i.local_recibe WHERE ROUND(COALESCE(d.deuda_cc, 0), 2) <> ROUND(i.total, 2)
  GROUP BY i.local_recibe, l.nombre ORDER BY diferencia DESC;
- El arreglo corrige de acá en adelante. Lo que esa consulta encuentre ya está
  descuadrado y no se toca solo: repararlo es una migración de datos aparte,
  que se decide viendo el resultado.

### AUD-23 · Pago de cuenta corriente de un cliente acreditado dos veces

- Módulo: clientes / cuenta corriente. Archivo y función:
  `app/api/clientes/[id]/cuenta-corriente/pagos/route.js`, POST.
- Causa raíz: no tiene clave de idempotencia ni transacción: es un `create`
  directo de `MovimientoCuenta`. La pantalla (`app/modulos/clientes/page.jsx` y
  `[id]/page.jsx`) tampoco manda clave, y ante "Error de conexión" vuelve a
  habilitar el botón.
- Reproducir: un pago de $ 5.000; la respuesta se pierde; el reintento sale con
  el mismo cuerpo.
- Impacto: al cliente se le descuenta dos veces de lo que debe: plata perdida
  directa. La ruta hermana `cuenta-corriente/ajustes` tiene la misma forma, sin
  prueba.
- Corrección: **CORREGIDO el 2026-12-18** en la rama `arreglo/aud-23`, sin
  juntar con `main`. La pantalla (las dos que registran el pago) genera una
  clave por formulario abierto con `nuevaClaveDePago` y la reusa en el
  reintento. La ruta la exige (`validarIdempotencyKey`) y la guarda en
  `MovimientoCuenta.idempotencyKey`, con índice único `(clienteId,
  idempotencyKey)`: el patrón de la corrección de venta. Ante la misma clave
  devuelve el pago ya registrado sin escribir. Si dos envíos llegan juntos,
  chocan en el índice, y el que pierde devuelve el pago del que ganó. La misma
  clave con otro monto no es un reintento: contesta 409 y no escribe. Hay
  migración, solo aditiva:
  `20261218150000_idempotencia_pago_cuenta_corriente`.
- El cobro de una venta fiada no tiene camino propio: es este mismo pago de
  cuenta corriente, así que queda cubierto.
- Los otros que mueven plata, revisados el mismo día:
  - El pago a proveedor está defendido: `(cuentaId, idempotencyKey)`.
  - El gasto está defendido: `(localId, idempotencyKey)`.
  - El pago de un gasto está defendido: `(gastoId, idempotencyKey)`.
  - El sueldo está defendido: va como gasto.
  - El retiro formal de caja está defendido: confirma por token, con su clave.
  - El "Caja +/−", que también es un retiro, no estaba defendido (AUD-24).
    **CORREGIDO el 2026-12-18** en la rama `arreglo/aud-24`; el detalle está
    más abajo, en AUD-24.
  - El ajuste de cuenta corriente (`cuenta-corriente/ajustes`) tenía el mismo
    agujero que el pago. **CORREGIDO el 2026-12-18** en la rama
    `arreglo/aud-23-ajustes`; el detalle está más abajo, en "AUD-23 (ajustes)".
- Pruebas: `scripts/pruebas-db/aud2ReintentoSinClave.mjs`. El reintento con la
  misma clave da un solo pago y devuelve el mismo movimiento, y otra clave es
  otro pago. La misma clave con otro monto contesta 409. Un pago sin clave da
  400 y no escribe nada. Dos envíos simultáneos con la misma clave dan un solo
  pago: la carrera se fuerza reteniendo la tabla hasta ver los dos INSERT
  parados, y los dos contestan el mismo movimiento. Contrapruebas: sin guardar
  la clave, rojo; sin la rama del índice único, rojo.
- Producción, solo lectura, SIN CORRER. Los pagos de cuenta corriente que ya
  entraron duplicados. Un duplicado es un segundo PAGO del mismo cliente, con
  el mismo monto, la misma nota y la misma persona, a menos de dos minutos del
  anterior. Antes de la columna ningún pago tenía clave, así que la firma es
  esa. La consulta: SELECT a.id AS pago,
  b.id AS repetido, a."clienteId", c.nombre AS cliente, a."localId", a.monto,
  a.nota, a."userId", a."createdAt", b."createdAt" - a."createdAt" AS
  separacion FROM "MovimientoCuenta" a JOIN "MovimientoCuenta" b ON
  b."clienteId" = a."clienteId" AND b.tipo = 'PAGO' AND b.direccion =
  a.direccion AND b.monto = a.monto AND b.nota IS NOT DISTINCT FROM a.nota AND
  b."userId" IS NOT DISTINCT FROM a."userId" AND b.id > a.id AND b."createdAt"
  - a."createdAt" BETWEEN interval '0' AND interval '2 minutes' JOIN "Cliente"
  c ON c.id = a."clienteId" WHERE a.tipo = 'PAGO' AND a."ventaId" IS NULL AND
  b."ventaId" IS NULL AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS
  NULL ORDER BY a."createdAt";
  Hay que leerla con el cliente al lado: dos pagos iguales y seguidos pueden
  ser de verdad. Por eso cada uno se confirma con la persona antes de
  revertirlo. Las dos condiciones sobre `idempotencyKey` hacen que, una vez
  desplegado el arreglo, ya no aparezcan pagos nuevos: después de la
  migración, solo hace falta correr esa consulta una vez.

### AUD-23 (ajustes) · Ajuste de cuenta corriente aplicado dos veces al reintentar

- Elegido después de AUD-41 por ser el de más plata directa: mueve la deuda del
  cliente, igual que el pago. AUD-24 (Caja +/−) mueve el esperado del turno y
  deja un sobrante o faltante falso en el arqueo. AUD-26 mueve stock.
- Módulo: clientes / cuenta corriente. Archivo y función:
  `app/api/clientes/[id]/cuenta-corriente/ajustes/route.js`, POST.
- Causa raíz: la misma del pago. Era un `create` directo, sin clave. La
  pantalla, ante "Error de conexión", deja tocar otra vez.
- Impacto: un débito o un crédito a mano sobre la deuda del cliente, aplicado
  dos veces.
- Corrección: **CORREGIDO el 2026-12-18** en la rama `arreglo/aud-23-ajustes`.
  Es el patrón de AUD-23, y con la misma pieza. La decisión de "ya registrado"
  se sacó de la ruta del pago a `lib/clientes/idempotenciaCuentaCorriente.js`
  (`movimientoYaRegistrado`), y la usan las dos rutas. La misma clave con otro
  tipo, otra dirección u otro monto contesta 409 y no escribe. Por eso la
  clave de un pago no devuelve un ajuste, ni al revés. Las dos pantallas de
  clientes generan una clave por formulario de ajuste abierto. **Sin
  migración**: usa la columna `idempotencyKey` y el índice único
  `(clienteId, idempotencyKey)` que trajo
  `20261218150000_idempotencia_pago_cuenta_corriente`, ya aplicada.
- Pruebas: `scripts/pruebas-db/aud2ReintentoSinClave.mjs`. El reintento da un
  solo ajuste y devuelve el mismo, y otra clave es otro ajuste. Otro monto u
  otra dirección con la misma clave da 409. La clave de un pago da 409. Sin
  clave, 400. Dos simultáneos con la carrera forzada dan uno solo, y los dos
  contestan ése. Contrapruebas: sin guardar la clave, rojo; sin la rama del
  índice único, rojo.
- Producción, solo lectura, SIN CORRER. Los ajustes que ya entraron
  duplicados: un segundo AJUSTE a mano del mismo cliente, con la misma
  dirección, el mismo monto, la misma nota y la misma persona, a menos de dos
  minutos del anterior. Los ajustes de una corrección o de una recepción tienen
  `ventaId` y quedan afuera. La consulta: SELECT a.id AS ajuste, b.id AS
  repetido, a."clienteId", c.nombre AS cliente, a."localId", a.direccion,
  a.monto, a.nota, a."userId", a."createdAt", b."createdAt" - a."createdAt" AS
  separacion FROM "MovimientoCuenta" a JOIN "MovimientoCuenta" b ON
  b."clienteId" = a."clienteId" AND b.tipo = 'AJUSTE' AND b.direccion =
  a.direccion AND b.monto = a.monto AND b.nota IS NOT DISTINCT FROM a.nota AND
  b."userId" IS NOT DISTINCT FROM a."userId" AND b.id > a.id AND b."createdAt"
  - a."createdAt" BETWEEN interval '0' AND interval '2 minutes' JOIN "Cliente"
  c ON c.id = a."clienteId" WHERE a.tipo = 'AJUSTE' AND a."ventaId" IS NULL AND
  b."ventaId" IS NULL AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS
  NULL ORDER BY a."createdAt";
  Se lee igual que la del pago: dos ajustes iguales y seguidos pueden ser de
  verdad, así que cada caso se confirma antes de revertirlo.

### AUD-24 · Caja +/− duplicado al reintentar

- Módulo: POS / caja. Archivo y función:
  `app/api/pos-ventas/caja-movimientos/crear/route.js`, POST.
- Causa raíz: tiene transacción pero no clave de idempotencia; desde
  `ModalCajaMovimiento` cada toque es un movimiento nuevo.
- Reproducir: un RETIRO de $ 3.000; la respuesta se pierde; se reintenta.
- Impacto: el esperado de la caja baja dos veces y aparece un sobrante o
  faltante falso en el cierre; pega en el arqueo y en Tesorería.
- Corrección: **CORREGIDO** en la rama `arreglo/aud-24` (2026-12-18). Se tomó
  después del ajuste de cuenta corriente porque es el siguiente que mueve plata:
  el duplicado cambia el esperado del turno y deja un sobrante o faltante falso
  en el cierre; AUD-26, AUD-21 y AUD-22 son de stock. El patrón es el de AUD-23,
  reusado y no copiado: la decisión de "¿es el mismo intento?" se mudó a
  `veredictoDeReintento` en `lib/caja/retiroDinero.js`, y la usan las tres
  rutas (pago y ajuste de cuenta corriente, y ésta).
  - El modal manda una clave por modal abierto (`nuevaClaveDePago`) y la reusa
    si se vuelve a tocar. La ruta la exige (400 `idempotency_requerida` sin
    ella).
  - Con el turno tomado (`bloquearTurno`), busca el movimiento de esa clave en
    ese turno. Si coincide en tipo, monto y usuario, devuelve el ya registrado
    con `yaRegistrado: true`, sin mover la caja ni escribir otro renglón de
    Bitácora. Si difiere, contesta 409 `idempotency_conflicto` sin escribir.
    La búsqueda va antes de releer el turno: un reintento que llega después
    del corte devuelve lo que ya contó, no un rechazo.
  - Migración aditiva `20261218233000_idempotencia_caja_movimiento`: la columna
    nula `idempotencyKey` y el índice único `(turnoId, idempotencyKey)`.
  - No hay rama de P2002: dos envíos de la misma clave van al mismo turno y el
    FOR UPDATE los pone en fila. El índice queda de red.
- Prueba: `aud2ReintentoSinClave.mjs`, AUD-24, ya no es `todo`. Más tres
  casos: misma clave con otro monto u otro tipo da 409; sin clave da 400; dos
  envíos simultáneos forzados sobre el turno retenido dan uno solo y la misma
  respuesta. Contrapruebas: sin guardar la clave da 3 rojos; sin la búsqueda
  previa da 3 rojos.
- Producción, solo lectura, **sin correr** (validada contra una base local, donde
  encontró justo los duplicados que dejaron la prueba vieja y las contrapruebas
  y dejó afuera los que tienen clave). Solo Caja +/− a mano: deja afuera el
  retiro de recaudación, los pagos y sus anulaciones. SELECT a.id AS primero,
  b.id AS repetido, a."turnoId", t."localId", a.tipo, a.monto, a.motivo,
  a."usuarioId", a."createdAt", b."createdAt" - a."createdAt" AS separacion
  FROM "CajaMovimiento" a JOIN "CajaMovimiento" b ON b."turnoId" = a."turnoId"
  AND b.tipo = a.tipo AND b.monto = a.monto AND b.motivo IS NOT DISTINCT FROM
  a.motivo AND b."usuarioId" = a."usuarioId" AND b.id > a.id AND b."createdAt"
  - a."createdAt" BETWEEN interval '0' AND interval '2 minutes' JOIN "Turno" t
  ON t.id = a."turnoId" WHERE a."idempotencyKey" IS NULL AND b."idempotencyKey"
  IS NULL AND a.motivo NOT ILIKE 'Retiro de recaudaci%' AND NOT EXISTS (SELECT 1
  FROM "ArqueoCaja" x WHERE x."cajaMovimientoRetiroId" IN (a.id, b.id)) AND NOT
  EXISTS (SELECT 1 FROM "PagoProveedor" x WHERE x."cajaMovimientoId" IN (a.id,
  b.id) OR x."movimientoAnulacionId" IN (a.id, b.id)) AND NOT EXISTS (SELECT 1
  FROM "PagoGasto" x WHERE x."cajaMovimientoId" IN (a.id, b.id) OR
  x."movimientoAnulacionId" IN (a.id, b.id)) AND NOT EXISTS (SELECT 1 FROM
  "CajaMovimientoDePago" x WHERE x."cajaMovimientoId" IN (a.id, b.id)) ORDER BY
  a."createdAt";
  Dos Caja +/− iguales y seguidos pueden ser legítimos (dos pagos al fletero),
  así que cada caso se confirma con el cajero antes de revertirlo.

### AUD-21 · El cambio de escala pisa una venta que confirmó en el medio

- Módulo: productos / stock. Archivo y función:
  `lib/productos/cambioDeEscala.js`, `cambiarSueltosPorUnidad` (lo llama
  `app/api/productos/editar/[id]`).
- Causa raíz: lee `StockLocal` sin FOR UPDATE, convierte y escribe el resultado
  como valor absoluto (`cantidad: X`), no como delta.
- Reproducir (carrera forzada): otra sesión retiene la ficha con FOR NO KEY
  UPDATE, así el cambio queda frenado después de leer el stock; se vende 1 por
  la ruta real del POS (100 → 99); se suelta.
- Impacto: la unidad vendida vuelve al stock multiplicada por los sueltos.
- Corrección: CORREGIDO 2026-12-19, rama `arreglo/aud-21`, sin migración. Se
  eligió después de AUD-26 porque, de lo que quedaba, es lo que más plata mueve:
  la venta perdida vuelve multiplicada por los sueltos (AUD-22 deja el stock
  alto en N−1; el resto es poco en plata o de rendimiento).
  - `cambiarSueltosPorUnidad` ahora primero toma y después lee: la ficha con
    `FOR NO KEY UPDATE` (dos cambios del mismo producto quedan en fila) y las
    filas de `StockLocal` de sus ubicaciones con `FOR UPDATE`, ordenadas por id,
    antes de leer nada. Una venta que confirmó antes ya está en lo leído; una
    que llega después espera al cambio. La venta solo toma KEY SHARE sobre la
    ficha, así que no hay ciclo.
  - Pruebas (ya no son `todo`): la venta que entra con el cambio frenado en la
    ficha da 990; una venta que llega con el stock ya leído espera y no se
    cuela; una ficha sin ubicaciones cambia de escala sin caerse.
  - Contrapruebas: sin el bloqueo de la ficha la primera da rojo; sin el de las
    filas de stock, la segunda.
  - Quedaba abierto AUD-22 —la venta que esperó descontaba con la escala
    vieja—: corregido el mismo día, ver su sección.
- Prueba: `scripts/pruebas-db/aud2CambioDeEscalaConVenta.mjs`, AUD-21.
- Producción, solo lectura, sin correr (el trigger del libro anota el
  `cantidadAnterior` real, ya con la venta descontada, mientras que el cambio
  escribía lo convertido de lo leído antes; por eso el cociente deja de ser
  entero. Punto ciego: si la venta dejó un valor que justo divide, no aparece):
  SELECT c.id, c."stockLocalId", c."origenRef" AS
  base_id, c.instante, c."cantidadAnterior", c."cantidadPosterior",
  v."origenRef" AS venta_id FROM "MovimientoStock" c JOIN "MovimientoStock" v ON
  v."stockLocalId" = c."stockLocalId" AND v.origen IN ('VENTA',
  'AJUSTE_MANUAL', 'CORRECCION_VENTA') AND v.id < c.id AND v.instante >=
  c.instante - interval '60 seconds' WHERE c.origen = 'CAMBIO_DE_ESCALA' AND
  c."cantidadAnterior" <> 0 AND c."cantidadPosterior" % c."cantidadAnterior" <>
  0 AND (c."cantidadPosterior" = 0 OR c."cantidadAnterior" %
  c."cantidadPosterior" <> 0);

### AUD-22 · Una venta descuenta con la escala vieja sobre el stock ya convertido

- Módulo: POS / productos. Archivo y función: `app/api/pos-ventas/crear/route.js`
  (lee `sueltos_por_unidad` antes de su transacción, ~línea 701) junto con
  `cambiarSueltosPorUnidad`.
- Causa raíz: la venta leyó la ficha con la escala vieja; el cambio confirma
  primero; la venta descuenta 1 con el factor viejo y queda con
  `sueltosPorUnidadCongelado` en null.
- Reproducir: se retiene la fila de `StockLocal`; el cambio y la venta esperan,
  el cambio primero; se suelta.
- Impacto: el stock queda alto por N−1 sueltos por unidad vendida. Sin
  verificar: anular después esa venta probablemente devuelva N sueltos donde se
  descontó 1.
- Corrección: CORREGIDO 2026-12-19, rama `arreglo/aud-22`, sin migración.
  - La operación toma las filas de `StockLocal` que va a tocar —el producto de
    cada línea en la ubicación y los componentes de sus combos— con
    `FOR UPDATE` por `productoId` ascendente, y RECIÉN DESPUÉS lee la escala,
    adentro de su transacción. La pieza es `bloquearStockDeLosProductos`
    (`lib/combos/ventaConsumo.js`); los mapas de producto
    (`cargarMapasDeProductos`) se mudaron adentro, después de ella.
  - Por qué alcanza: el cambio de escala toma esas mismas filas antes de leer
    (AUD-21). Cuando la venta consigue la fila, el cambio o ya confirmó —y la
    venta ve el N nuevo con el stock convertido— o todavía no la tomó —y espera
    a la venta para convertir lo que quedó—.
  - Sin abrazo mortal: la venta no toma la ficha (sus detalles piden KEY SHARE,
    compatible con el FOR NO KEY UPDATE del cambio); toma el stock en el mismo
    orden en que ya lo tomaba `aplicarConsumoStock`, solo que antes de leer. Y
    el cambio (un producto en todas sus ubicaciones) y una venta (una ubicación)
    comparten a lo sumo una fila, así que no pueden cerrar un ciclo.
  - Caminos: la venta del POS (`pos-ventas/crear`), que es también la cola
    offline y la venta interna; el consumo del personal
    (`consumoPersonalServer.js`); y la corrección completa
    (`pos-ventas/venta/[id]/corregir`), que toma además las filas de los
    componentes que consumió la venta original. La venta en espera no toca
    stock. No se tocó la anulación, que no descuenta pero tiene la misma forma:
    lee la escala de hoy antes de tomar el stock para devolver. Quedó como
    AUD-22b, confirmado y corregido después.
  - Pruebas: la de AUD-22 dejó de ser `todo` y da 990; la segunda de AUD-21
    ahora exige 990 exacto; y una nueva cruza las dos operaciones en el peor
    momento —la venta con el stock tomado, el cambio con la ficha— y exige que
    las dos confirmen.
  - Contrapruebas: sin el bloqueo previo en la venta, las dos de escala dan
    rojo (999); si la venta, con el stock tomado, pide la ficha en modo
    `FOR SHARE`, la cruzada da rojo con `40P01 deadlock detected`.
- Prueba: `aud2CambioDeEscalaConVenta.mjs`, AUD-22.
- Producción, solo lectura, sin correr. Compara la escala con que la venta
  descontó (`sueltosPorUnidadCongelado`) contra la que regía cuando escribió el
  stock (la última `ReinterpretacionDeStock` de esa ficha antes del movimiento).
  **No tiene el punto ciego de la de AUD-21**: no divide cantidades, compara
  escalas, así que un número que divide justo no la engaña. Lo que no ve: los
  componentes de combo (`VentaDetalleComponente`), el consumo del personal y la
  corrección, y los cambios de escala anteriores a que existiera el registro de
  reinterpretaciones. Validada en una base local: trae las ventas que
  descontaron 999 y ninguna de las que descontaron bien.
  SELECT v."origenRef" AS venta_id, v."productoBaseId", v.instante AS
  descuento, r.instante AS cambio_de_escala, r."valorPosterior" AS
  escala_vigente, d."sueltosPorUnidadCongelado" AS escala_con_que_desconto,
  d."cantidadStock" FROM "MovimientoStock" v JOIN LATERAL (SELECT r.instante,
  r."valorPosterior" FROM "ReinterpretacionDeStock" r WHERE r.entidad =
  'ProductoBase' AND r.campo = 'sueltos_por_unidad' AND r."entidadId" =
  v."productoBaseId" AND r.instante <= v.instante ORDER BY r.instante DESC,
  r.id DESC LIMIT 1) r ON true JOIN "VentaDetalle" d ON d."ventaId" =
  v."origenRef"::int AND d."productoBaseId" = v."productoBaseId" WHERE v.origen
  = 'VENTA' AND COALESCE(d."sueltosPorUnidadCongelado", 1) <>
  COALESCE(NULLIF(r."valorPosterior", '')::int, 1) ORDER BY v.instante;

### AUD-22b · Una anulación devuelve con la escala vieja sobre el stock ya convertido

- Módulo: POS / ventas. Archivo y función: `lib/pos-ventas/reversionVenta.js`,
  `revertirVenta` (la usan la anulación desde el detalle de la venta, la
  herramienta `anular_venta` y la cancelación de la transferencia de una venta
  interna).
- Causa raíz: la devolución convierte lo consumido al N de hoy, y ese N venía
  con la venta que cargó el llamador, ANTES de tomar el stock. Si en ese momento
  corría un cambio de escala, la anulación lo esperaba en `aplicarDeltaStock`
  con el N viejo y devolvía en esa escala sobre el stock ya convertido. Es
  AUD-22 del lado de la devolución; quedó anotado ahí y se confirmó aparte.
- Reproducir: venta de 1 unidad sin sueltos (100 → 99); se retiene la fila de
  `StockLocal`; el cambio a 10 sueltos y la anulación la esperan, el cambio
  primero; se suelta. Antes: 991 (990 convertidos + 1). Debe dar 1000.
- Impacto: por cada unidad anulada en el cruce el stock queda bajo en N−1
  sueltos (o alto, si la escala baja). Pega en el valorizado y en los pedidos
  hasta el próximo conteo. Necesita que un cambio de escala caiga en medio de
  una anulación.
- Corrección: CORREGIDO 2026-12-19, rama `arreglo/aud-22b`, sin migración. Se
  eligió después de AUD-22 porque, de lo que quedaba, es el que mueve stock
  valorizado: AUD-42 es poco en plata, AUD-25 no lo llama ninguna pantalla y
  AUD-52, 53 y 54 son de rendimiento.
  - `revertirVenta` ahora toma las filas de stock de la venta —las de sus
    líneas y las de los componentes que consumió— con
    `bloquearStockDeLosProductos`, la pieza de AUD-22, y recién después relee
    el N de hoy de cada producto. Lo congelado de la venta no cambia.
  - Dónde: justo después de marcar la venta como anulada, no al principio. La
    primera versión lo tomaba al principio y `aud2PuntosAnulacionYCanje` se
    colgó: la anulación retenía el stock mientras esperaba la fila de la venta,
    y una caja que vendía ese producto quedaba esperándola. Tomado ahí, la
    anulación no retiene el stock más tiempo que antes, cuando lo tomaba al
    devolver.
  - Sin abrazo mortal por el mismo motivo que la venta: no toma la ficha, y el
    stock lo toma en el mismo orden que `aplicarDeltaStock`.
  - Prueba: `aud2CambioDeEscalaConVenta.mjs`, AUD-22b. No había prueba `todo`
    para este caso: se escribió, dio rojo sin el arreglo (991) y verde con él.
- Producción, solo lectura, sin correr. Compara lo que devolvió cada movimiento
  de anulación contra lo que tenía que devolver en la escala vigente en ese
  instante (la última `ReinterpretacionDeStock` de la ficha). Compara escalas,
  así que no tiene el punto ciego de dividir de AUD-21. No ve los componentes
  de combo ni los cambios anteriores al registro de reinterpretaciones.
  Validada en una base local: trae el caso de 991 y no el corregido.
  WITH dev AS (SELECT m.id, m."productoLocalId", m."productoBaseId",
  m.instante, vc."ventaId", m."cantidadPosterior" - m."cantidadAnterior" AS
  devuelto FROM "MovimientoStock" m JOIN "VentaCorreccion" vc ON vc.id =
  m."origenRef"::int WHERE m.origen = 'ANULACION_VENTA') SELECT dev.id AS
  movimiento, dev."ventaId", dev."productoBaseId", dev.instante, dev.devuelto,
  SUM(d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::int, 1) /
  COALESCE(d."sueltosPorUnidadCongelado", 1)) AS esperado, r."valorPosterior"
  AS escala_vigente FROM dev JOIN LATERAL (SELECT r."valorPosterior" FROM
  "ReinterpretacionDeStock" r WHERE r.entidad = 'ProductoBase' AND r.campo =
  'sueltos_por_unidad' AND r."entidadId" = dev."productoBaseId" AND r.instante
  <= dev.instante ORDER BY r.instante DESC, r.id DESC LIMIT 1) r ON true JOIN
  "VentaDetalle" d ON d."ventaId" = dev."ventaId" AND d."productoLocalId" =
  dev."productoLocalId" GROUP BY dev.id, dev."ventaId", dev."productoBaseId",
  dev.instante, dev.devuelto, r."valorPosterior" HAVING dev.devuelto <>
  SUM(d."cantidadStock" * COALESCE(NULLIF(r."valorPosterior", '')::int, 1) /
  COALESCE(d."sueltosPorUnidadCongelado", 1)) ORDER BY dev.instante;

### AUD-55 · El cierre directo cierra la caja con un retiro a medio contar

- Módulo: caja. Archivo y función: `app/api/pos-ventas/turnos/cerrar/route.js`,
  `POST`. Hallado el 2026-12-19 investigando la prueba que fallaba a veces
  (`carreraVentaCorte.mjs`, sección 7): no fue lo que la ponía en rojo, pero
  apareció en la misma carrera.
- Causa raíz: el retiro de recaudación y el corte de cierre se excluyen —los dos
  congelan el esperado del mismo turno—, y la exclusión está escrita en
  `cierres/iniciar` (corte con retiro en preparación → 409) y en
  `retiros/iniciar` (retiro con corte tomado → 409). El cierre directo,
  `turnos/cerrar`, no la tenía: con un retiro en preparación cerraba igual.
- Reproducir: venta de $1.000 (caja con $2.000); se inicia el retiro; se cierra
  por `turnos/cerrar`. Antes: el cierre da 200, la caja queda cerrada y el
  retiro sigue en PREPARANDO. Debe dar 409 con el retiro que bloquea.
- Impacto: el esperado del cierre incluye la plata del retiro, porque el retiro
  todavía no es un movimiento; si el cajero ya la separó del cajón, el cierre
  sale con faltante por todo el retiro. Y el retiro no se puede confirmar
  después, porque `confirmar` rechaza un turno cerrado: queda colgado y la plata
  sin registro. Alcance chico: ninguna pantalla llama hoy a `turnos/cerrar`
  (`app/modulos/pos-ventas/page.jsx` lo deja como vía administrativa), así que
  solo entra por la API.
- Corrección: CORREGIDO 2026-12-19, rama `investigacion/retiro-vs-corte`, sin
  migración. `turnos/cerrar` hace el mismo chequeo que el corte, con el turno
  ya bloqueado —el mismo `bloquearTurno` que toma el retiro al iniciarse, así
  que uno iniciado un instante antes se ve— y responde 409 con
  `ERROR_RETIRO_EN_PREPARACION_PARA_CIERRE`, el token del retiro y su
  `procesoPendiente`, igual que el corte. Reusa `retiroEnPreparacion`
  (`lib/caja/retiroRelevoServer.js`), que no tenía llamadores, con el `select`
  que necesita el aviso. No toma ningún candado nuevo: es una lectura dentro del
  lock que ya tenía, así que no abre ningún ciclo con la venta.
  - Prueba: `carreraVentaCorte.mjs`, sección 8c, con el orden "el retiro gana"
    forzado en serie. Rojo sin el arreglo (cierre 200, "1 retiros, 0 cortes,
    cierre sí"), verde con él. Contraprueba RC-2 en `contrapruebasRevision.mjs`.
- La prueba que fallaba a veces era un error de la PRUEBA, no de la caja: la
  sección 7 exigía que el corte se tomara en las seis rondas, y cuando el retiro
  llegaba primero el corte recibía su 409 de diseño. Ahora acepta los dos
  órdenes y exige que gane uno solo, que el otro salga con 409 y que la caja
  quede con un solo proceso tomado y su esperado cerrando. Contrapruebas RC-1 y
  RC-3: rompiendo la exclusión del corte o el esperado del retiro, da rojo.
- Producción, solo lectura, sin correr. Retiros que estaban vivos —iniciados y
  ni confirmados ni cancelados— cuando su turno se cerró. Con el corte de
  `cierres/iniciar` no puede pasar (el corte los rechaza y el retiro no arranca
  después del corte), así que todo lo que traiga es del cierre directo.
  Validada en una base local: con el código viejo trae el retiro de 8c ($2.000
  en PREPARANDO, cierre con −$1.000) y con el arreglado no trae nada.
  SELECT r.id AS retiro, r."turnoId", r.estado, r."corteEn",
  r."efectivoRetiradoEsperado", r."confirmadoEn", r."canceladoEn", t.cierre,
  t."diferenciaEfectivo" FROM "RetiroPreparacion" r JOIN "Turno" t ON t.id =
  r."turnoId" WHERE t.cierre IS NOT NULL AND r."corteEn" < t.cierre AND
  (r."confirmadoEn" IS NULL OR r."confirmadoEn" > t.cierre) AND
  (r."canceladoEn" IS NULL OR r."canceladoEn" > t.cierre) ORDER BY t.cierre;

### AUD-26 · Ajuste manual de stock aplicado dos veces al reintentar

- Módulo: stock. Archivo y función: `app/api/stock_locales/ajustar/route.js`.
- Causa raíz: sin clave de idempotencia; un ajuste relativo (sumar o restar)
  reintentado se aplica dos veces.
- Reproducir: restar 12 con "Producto dañado" y reintentar.
- Impacto: movimiento de stock duplicado con dos auditorías; el stock queda mal
  hasta el próximo conteo.
- Corrección: **CORREGIDO el 2026-12-19** en la rama `arreglo/aud-26`. Se tomó
  después de AUD-24 porque, entre los de stock que quedan, es el que pasa con
  cualquier corte de wifi: AUD-21 y AUD-22 necesitan que un cambio de escala
  (acción rara de administración) caiga en medio de una venta. El stock mal
  pega en el valorizado y en los pedidos hasta el próximo conteo.
  - Es el patrón de AUD-23 y AUD-24, reusando `veredictoDeReintento`. El modal
    `ModalAjuste` manda una clave por intento: la reusa solo si reenvía
    exactamente el mismo ajuste, y la descarta al registrarse (el próximo
    ajuste igual es otro). El modo ajuste de la ruta la exige; sin ella
    contesta 400 `idempotency_requerida` con "Recargá la página", para la
    pantalla vieja que quedó abierta. Los límites no la piden: se guardan como
    valor absoluto.
  - Con la fila de stock tomada, busca el ajuste de esa clave en ese local. Si
    coincide en producto, acción, causa, detalle y persona, devuelve el stock
    como quedó, con `yaRegistrado: true`, sin otra auditoría. Si difiere, 409
    sin tocar nada. La búsqueda va antes de calcular: si no, un "fijar"
    repetido ya no tiene diferencia y su causa se rechaza.
  - El primer ajuste de un producto sin fila de stock no tiene fila que
    bloquear: ahí los dos envíos chocan en el índice único al escribir la
    auditoría, y la rama de P2002 devuelve el que ganó.
  - Migración aditiva `20261219010000_idempotencia_ajuste_stock`: la columna
    nula `idempotencyKey` en `AuditoriaStock` y el índice único
    `(localId, idempotencyKey)`.
- Prueba: `aud2ReintentoSinClave.mjs`, AUD-26. Ya no es `todo`, y suma cinco
  casos más: un "fijar" reintentado; la misma clave con otro tipo u otra
  causa da 409; sin clave da 400 con "Recargá la página"; dos envíos
  simultáneos sobre la fila retenida dan uno solo; dos envíos simultáneos sin
  fila de stock dan uno solo. Contrapruebas: no guardar la clave da 4 rojos;
  sacar la rama P2002 da 1 rojo; sacar la búsqueda previa da 1 rojo.
- Producción, solo lectura, **sin correr**. La validé contra una base local:
  encontró justo los dos duplicados que dejó la contraprueba sin clave y dejó
  afuera los ajustes con clave. Busca solo sumar y restar, porque un "fijar"
  repetido no mueve nada. SELECT a.id AS primero, b.id AS repetido,
  a."localId", a."productoLocalId", a."userId", a.accion,
  a."cantidadAnterior", a."cantidadNueva", b."cantidadNueva" AS tras_repetir,
  a."motivoPrincipal", a.motivo, a."createdAt", b."createdAt" - a."createdAt"
  AS separacion FROM "AuditoriaStock" a JOIN "AuditoriaStock" b ON
  b."localId" = a."localId" AND b."productoLocalId" = a."productoLocalId" AND
  b."userId" = a."userId" AND b.accion = a.accion AND b.id > a.id AND
  b."cantidadAnterior" = a."cantidadNueva" AND b."cantidadNueva" -
  b."cantidadAnterior" = a."cantidadNueva" - a."cantidadAnterior" AND
  b."motivoPrincipal" IS NOT DISTINCT FROM a."motivoPrincipal" AND b.motivo IS
  NOT DISTINCT FROM a.motivo AND b."createdAt" - a."createdAt" BETWEEN
  interval '0' AND interval '2 minutes' WHERE a.accion IN ('AJUSTE_SUMAR',
  'AJUSTE_RESTAR') AND a."idempotencyKey" IS NULL AND b."idempotencyKey" IS
  NULL AND a."controlStockId" IS NULL AND a."transferenciaId" IS NULL AND
  a."cantidadNueva" <> a."cantidadAnterior" ORDER BY a."createdAt";
  Dos ajustes iguales y seguidos pueden ser legítimos (se rompieron dos
  cajones), así que cada caso se confirma antes de corregirlo con un ajuste.

### AUD-42 · Puntos de fidelidad que se pierden si su escritura falla

- Módulo: POS / puntos. Archivo y función: `app/api/pos-ventas/crear/route.js`,
  bloque "Post-transacción: puntos de fidelidad".
- Causa raíz: la acreditación va fuera de la transacción, en un try/catch que
  solo escribe en la consola; el reintento con el mismo `clientTxnId` contesta
  "ya registrada" y no vuelve a acreditar.
- Reproducir: falla forzada con un trigger sobre `ClientePuntoMovimiento` en la
  copia descartable: cobro 200, reintento 200, una venta y 0 movimientos de
  puntos.
- Impacto: puntos perdidos para siempre; poco en plata.
- Corrección: CORREGIDO 2026-12-20, rama `arreglo/aud-42`, con la migración
  aditiva `20261220120000_puntos_acreditables_de_la_venta`. La regla (Emanuel):
  una venta cobrada nunca se rechaza ni se pierde por los puntos, y los puntos
  nunca se pierden en silencio; si no se acreditaron, quedan pendientes y se
  acreditan solos, una sola vez. Todo en `lib/pos-ventas/puntosPendientes.js`.
  - Lo que corresponde queda congelado en la venta: `Venta.puntosAcreditables`,
    calculado dentro de la transacción con el mismo cálculo de antes
    (`puntosQueGanaLaVenta`). Pendiente es "corresponde algo y no está el
    movimiento ACREDITACION del alta": dos hechos y un predicado, sin una
    columna de estado que se desincronice.
  - La acreditación va en la transacción de la venta, en un SAVEPOINT
    (`acreditarSinArriesgarLaVenta`): si su escritura falla se vuelve al
    savepoint, la venta se escribe igual y los puntos quedan pendientes.
  - Se acreditan solos: el reintento del mismo cobro acredita los de esa venta,
    cada venta del local barre las 200 anteriores por número, y la lectura de
    los puntos del cliente (y el canje, antes de validar el saldo) acredita los
    suyos. Un fallo ahí se anota y no toca la respuesta.
  - Una sola vez: lo garantiza el índice único que el libro ya tenía,
    `(ventaId, tipo, correccionId)`, con `skipDuplicates` para que un choque no
    aborte nada; y la fila de la venta se toma FOR UPDATE antes de mirar. No
    hizo falta `veredictoDeReintento`: el reintento no trae datos propios, los
    puntos salen siempre de la venta.
  - Anulación y corrección (`revertirVenta`, `venta/[id]/corregir`): antes de
    leer el libro acreditan el pendiente con la venta tomada, así descuentan o
    ajustan contra lo que la venta ganó y no contra cero. Una acreditación
    tardía no puede caer sobre una venta ya anulada: ve `anuladaEn` y no escribe.
  - La historia queda en NULL y no se acredita sola.
- Prueba: `aud4IntegridadVentaInterna.mjs`, AUD-42 (ya no `todo`), y "los
  puntos pendientes se acreditan una sola vez aunque el reintento corra dos
  veces a la vez". `anulacionPuntosTesoreria.mjs`, sección 7: anular y corregir
  una venta con los puntos pendientes. Contrapruebas a mano: sin la acreditación
  del reintento, rojo; sin el savepoint, la venta da 500 y rojo.
- Producción, solo lectura, sin correr. Dos partes, porque la historia no tiene
  la columna. Desde el despliegue, exacta: las ventas con puntos que les
  corresponden y sin su acreditación del alta.
  SELECT v.id, v.numero, v."localId", v."clienteId", v."puntosAcreditables",
  v.fecha FROM "Venta" v WHERE v."clienteId" IS NOT NULL AND v."anuladaEn" IS
  NULL AND v."puntosAcreditables" > 0 AND NOT EXISTS (SELECT 1 FROM
  "ClientePuntoMovimiento" c WHERE c."ventaId" = v.id AND c.tipo =
  'ACREDITACION' AND c."correccionId" = 0) ORDER BY v.id;
  Lo anterior al despliegue (`puntosAcreditables` NULL), cota superior: no
  descuenta exclusiones ni cambios de configuración. Las dos se corrieron en
  una base local para comprobar que el esquema las acepta.
  SELECT v.id, v.numero, v."localId", v."clienteId",
  v.total, v."createdAt" FROM "Venta" v JOIN "PuntosConfigLocal" p ON
  p."localId" = v."localId" AND p.activo WHERE v."clienteId" IS NOT NULL AND
  v."anuladaEn" IS NULL AND v."puntosAcreditables" IS NULL AND
  FLOOR(v.total * COALESCE((p."reglasJson" ->>
  'puntosPorPeso')::numeric, 0)) > 0 AND NOT EXISTS (SELECT 1 FROM
  "ClientePuntoMovimiento" c WHERE c."ventaId" = v.id AND c.tipo =
  'ACREDITACION') ORDER BY v.id;

### AUD-25 · Dos canjes de puntos simultáneos gastan los mismos puntos

- Módulo: clientes / puntos. Archivo y función:
  `app/api/clientes/[id]/puntos/route.js`, POST.
- Causa raíz: `groupBy` del saldo, comparación y `create` del DEBITO, sin
  transacción ni bloqueo.
- Reproducir: cliente con 100 puntos de una venta real; otra sesión retiene la
  fila del cliente; los dos canjes leen 100 y esperan; se suelta. Los dos
  responden 200 y el saldo queda en −100.
- Impacto hoy: bajo. Ninguna pantalla llama a ese POST (la ficha y el POS solo
  hacen GET; el canje del POS va dentro de `pos-ventas/crear`, con su candado),
  pero la ruta responde a cualquiera con `clientes.puntos.canjear`. Por la regla
  de borrar el código sin uso, la tanda que lo cierre la borra.
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-60-61`, con
  AUD-60: el POST lee el saldo y escribe el débito en una transacción, con la
  fila del cliente tomada antes de leer (`lib/pos-ventas/saldoDePuntos.js`).
  El segundo canje lee el saldo con el débito del primero y responde 400. La
  ruta NO se borró: esa tanda pedía arreglar el cruce, no sacar una ruta
  publicada; borrarla sigue abierto como decisión aparte.
- Prueba: `scripts/pruebas-db/aud2CanjePuntosSimultaneo.mjs`, AUD-25 (firme
  desde el 2026-12-21; contraprueba sin el FOR UPDATE: rojo, dos canjes de 100).
- Producción, solo lectura: SELECT "clienteId", "localId", SUM(CASE WHEN
  direccion = 'CREDITO' THEN puntos ELSE -puntos END) AS saldo, COUNT(*) FILTER
  (WHERE tipo = 'CANJE' AND "ventaId" IS NULL) AS canjes_sueltos FROM
  "ClientePuntoMovimiento" GROUP BY 1, 2 HAVING SUM(CASE WHEN direccion =
  'CREDITO' THEN puntos ELSE -puntos END) < 0 OR COUNT(*) FILTER (WHERE tipo =
  'CANJE' AND "ventaId" IS NULL) > 0;

### AUD-54 · Cada escritura auditada dentro de una transacción pide una segunda conexión del pool

- Módulo: auditoría (transversal). Archivo y función:
  `lib/auditoria/interceptor.js`, `auditarParaBitacora`: en cada update, upsert
  o delete de un modelo auditado lee el "antes" con el cliente base
  (`delegate.findFirst`, o `findMany` en los masivos), fuera del tx, mientras el
  tx retiene su conexión.
- Reproducir: `scripts/pruebas-db/aud5PoolEnTransaccion.mjs`, con el cliente de
  la app (`lib/prisma.js`), pool de 2 y `pool_timeout` de 3 s. Una transacción
  sola: 113 ms (contraprueba, pasa). Dos a la vez: 3.018 ms cada una, exactamente
  el `pool_timeout`. Inferido de esos 3.018 ms y no comprobado: la lectura del
  "antes" se corta por el tope y el `catch {}` se la traga, así que la Bitácora
  pierde el estado anterior.
- Impacto: operativo. Con el pool de producción ocupado, cada escritura auditada
  en un tx espera una conexión libre; un bucle de escrituras auditadas pide una
  por vuelta. Termina en transacciones vencidas (P2028) y pool agotado (P2024).
  Lo agravan los bucles de `productos/precios/apply/route.js:316` y
  `lib/proveedores/listas/revertirEnLaBase.js:178` y `:184`.
- Corrección: CORREGIDO 2026-12-20, rama `arreglo/aud-54`, sin migración. Las
  lecturas de la Bitácora (el "antes", el "después" de los masivos, las de la
  prueba del MCP y `leerAntesParaAuditar`) van por la conexión de la
  transacción en curso: `lib/prisma.js` envuelve `$transaction` con
  `conTransaccionALaVista`, que deja el `tx` en un AsyncLocalStorage, y el
  interceptor lee con `lectorDe`. Sin transacción lee con el base, como antes.
  La fila de la Bitácora se sigue escribiendo fuera de la transacción, en el
  flush, y su falla se sigue tragando. No se tocó el tamaño del pool ni
  ningún tiempo de espera.
- Medido (verificado en código y ejecutado), con la misma prueba sobre `main`
  (`0cf89ae5`) y sobre la rama, pool de 5 y `pool_timeout` de 3 s:
  - Conexiones que abre una transacción con una escritura auditada: antes 2,
    ahora 1.
  - 5 transacciones a la vez con 3 escrituras auditadas cada una: antes
    9.022 a 9.028 ms cada una (3 esperas de 3 s); ahora 30 a 61 ms.
  - Ventas internas y recepciones completas de sus remitos, a la vez, por sus
    rutas. Antes: 1 y 5 a la vez bien; con 10 fallaron 5 ventas (5 P2024); con
    20 fallaron 15 (10 P2024, 5 P2028); con 40, las 40 (20 P2024, 20 P2028). El
    pool se agotaba al doble de su tamaño. Ahora: 1, 5, 10, 20 y 40 a la vez,
    todas bien, sin P2024 ni P2028; la peor tardó 2.373 ms con 40.
  - Bitácora: ninguna entrada perdió su "antes" y el flush no se tragó ninguna
    fila, ni antes ni ahora. Lo que se perdía antes eran las operaciones
    mismas, que fallaban con 500.
- Prueba: `aud5PoolEnTransaccion.mjs`, normal (ya no `todo`). Afirma 1 conexión
  por transacción, que el pool lleno no espera, la carga hasta cuatro veces el
  pool sin fallas ni Bitácora perdida (la de ocho se mide e imprime), y que con
  la Bitácora rota (un trigger rechaza todo INSERT en `AuditoriaBitacora`) la
  venta y la recepción quedan grabadas. Con `INFORME_DE_CARGA=<archivo>` deja
  las medidas en ese archivo. Contrapruebas: sobre el código de `main`, 3 en
  rojo; con el flush relanzando su error, rojo en la de Bitácora rota.
- Qué afirma la prueba desde el 2026-12-27. Con las 5 conexiones del pool
  tomadas por 5 transacciones, cada escritura auditada deja su "antes". Las
  ventas y recepciones de a una, con una sola conexión libre, salen sin fallas
  ni Bitácora perdida. Y con la Bitácora rota, la venta y la recepción quedan
  grabadas. Ya no cuenta las conexiones que abre una transacción ni afirma la
  carga: por qué, en "Las pruebas que fallaban a veces". Contraprueba: con
  `lectorDe` leyendo siempre con el base, las dos primeras dan rojo.
- Lo que no cubre: las operaciones que escriben su fila de Bitácora ADENTRO de
  la transacción (`registrarEnBitacora`, decidido el 2026-12-05 para las que
  se deshacen) siguen cayéndose si esa fila no se puede escribir; es el
  contrato de esas filas, no el del flush.
- Producción, solo lectura: SELECT state, wait_event_type, wait_event, count(*)
  FROM pg_stat_activity WHERE datname = current_database() GROUP BY 1, 2, 3; y
  SELECT "creadoEn", "ruta", "herramienta", "mensaje" FROM "ErrorDelSistema"
  WHERE "mensaje" ILIKE ANY (ARRAY['%P2024%', '%P2028%', '%connection pool%',
  '%Transaction already closed%', '%expired%']) ORDER BY "creadoEn" DESC LIMIT
  50;

### AUD-52 · Las anomalías de costos recorren todas las ventas del local, no las del período

- Módulo: anomalías. Archivo y función: `lib/anomalias/detectoresCostos.js`,
  `ventasDelPeriodo`; la misma forma en `lib/anomalias/costoDivididoPorElPack.js`
  líneas 171, 254 y 348.
- Causa raíz: el filtro `"libro_stock_dia"(v."fecha") BETWEEN …` no puede usar
  el índice de fecha: Postgres lee todas las ventas del local y descarta.
- Reproducir: `aud5RendimientoAnomalias.mjs` toma el plan real: con 180 días de
  ventas previas examina 22.400 ventas para devolver 7.120.
- Impacto: operativo; crece con la historia de la tabla, no con el período.
- Corrección: CORREGIDO 2026-12-20, rama `arreglo/aud-52-53`, con migración
  (`20261220041946_venta_local_fecha_indice`, solo el índice `Venta(localId,
  fecha)`, CONCURRENTLY). `ventasDelPeriodo` lee los renglones del período UNA
  vez por ubicación (un CTE materializado) y saca de ahí las tres agrupaciones
  de antes, con las mismas columnas y el mismo orden. El filtro por
  `libro_stock_dia` sigue decidiendo; se le agregó un rango por `v.fecha` de un
  día de margen a cada lado, que sí usa el índice nuevo. La misma forma en
  `costoDivididoPorElPack.js` NO se tocó: no la llama la herramienta, solo
  scripts de auditoría.
- Medido sobre la misma base sembrada (ver AUD-53): para las 14.240 ventas del
  período de un local, antes examinaba 44.800; ahora 14.401. Prueba:
  `aud5RendimientoAnomalias.mjs`, ya no `todo`; con `main` en `230dac53` da rojo.
- Producción, solo lectura: SELECT "localId", count(*) AS examinadas, count(*)
  FILTER (WHERE "libro_stock_dia"("fecha") >= current_date - 89) AS del_periodo,
  min("fecha") FROM "Venta" WHERE "anuladaEn" IS NULL GROUP BY 1;

### AUD-53 · Una llamada a consultar_anomalias_operativas lee 29 veces cada venta del período

- Módulo: anomalías. Archivos: `ventasDelPeriodo` (3 consultas por ubicación),
  `filasDeTurnosYCierres` (caja_diferencia), `lecturaTesoreria`, y los cobros
  de `detectoresFinanzas.js:516`.
- Medido: 834.911 filas de Venta leídas para 28.801 ventas del período (29
  veces); MovimientoStock 8,9 veces los del período; ProductoLocal 8 veces el
  catálogo; las fichas se piden 6 veces.
- Impacto: operativo. Prueba: `aud5RendimientoAnomalias.mjs` (afirma 2
  lecturas o menos), ya no `todo`; con `main` en `230dac53` da rojo.
- Corrección: CORREGIDO 2026-12-20, rama `arreglo/aud-52-53`, junto con AUD-52
  y con su migración. Cada lectura de más, por dónde se iba:
  - `ventasDelPeriodo`: 3 consultas por ubicación sobre toda la historia → 1
    sobre el período (AUD-52).
  - Tesorería (`detectarTesoreria`) leía las ventas del período de cada local
    con `leerTesoreria` y solo usa las entregas de efectivo: `leerTesoreria`
    acepta `conVentas: false` y el detector la pide así. La pantalla no cambia.
  - Diferencias de caja leía con `filasDeTurnosYCierres` todas las ventas sin
    caja de cada local y no las usa: `conVentasSinCaja: false`. La pantalla
    tampoco cambia.
  - `documentosQueExisten` (movimientos sin comprobante) preguntaba con
    `findMany({ id: { in } })` por miles de ventas y Postgres recorría la tabla
    entera, una vez por ubicación: ahora pregunta por la clave primaria
    (`unnest` + `EXISTS`), que no lee las filas.
  - Las fichas se leen una vez para todas las ubicaciones, no una por ubicación.
  - Fuera de la base: los formateadores de fecha y hora (`fechaArgentinaISO`,
    `horaAR`) se construían en cada llamada; ahora una vez. Y
    `ventasContraElLibro` buscaba el día siguiente armando la lista de días por
    cada renglón; ahora por bisección.
- Medido (verificado ejecutando) sobre UNA base sembrada y conservada —
  `AUD5_ESCALA=2`: 179.200 ventas (57.601 del período), 716.449 renglones,
  312.876 movimientos (265.106 del período), 300 transferencias, 100
  recepciones, 5 ubicaciones con 3.000 productos—, el código de `main`
  (`230dac53`) contra el de la rama:
  - Venta leída: antes 1.669.791 filas (29,0 veces); ahora 114.561 (2,0).
    VentaDetalle: 683.193 (3,0) → 227.726 (1,0).
  - 90 días: antes 20,8 s (21,2 repetida); ahora 18,5 s (18,2). El detector
    más lento sigue siendo `stock_movimiento_desproporcionado`, 9,3 → 8,6 s,
    porque es el primero que pide el motor del Valor del Stock de las cinco
    ubicaciones. `costo_multiplicado_por_pack` pasó de 3,8 a 4,5 s: ahora paga
    entera la lectura de ventas que antes se repartía.
  - Igualdad: el resultado completo de la llamada (las 2.182 anomalías, sin
    paginar, sin la hora del cálculo) es idéntico byte a byte antes y después.
  - Lo que queda: MovimientoStock se sigue leyendo 8,7 veces los del período, y
    es casi todo del motor del Valor del Stock (`valorDelPeriodo`: cadenas,
    cierres y efectos, cada uno sobre el período) más los movimientos
    valorizados del contexto. El motor es el de Finanzas y no se tocó acá.
    Turnos y cierres lee las ventas de las cajas del período: la siembra no
    tiene cajas, así que en producción —donde casi toda venta es de una caja—
    esa es una tercera lectura de las ventas que esta medición no ve.
- Producción, solo lectura: leer SELECT relname, seq_tup_read +
  coalesce(idx_tup_fetch, 0) FROM pg_stat_user_tables WHERE relname IN
  ('Venta', 'VentaDetalle', 'MovimientoStock', 'ProductoLocal') justo antes y
  justo después de una llamada real a la herramienta, y restar.
- **La prueba intermitente (2026-12-20).** El candado de AUD-53 dio rojo una
  vez en CI después de juntar. Era error DE LA PRUEBA, no del código. La foto
  de `pg_stat_user_tables` la publica cada conexión al terminar una
  transacción, pero solo si pasó un segundo desde la última vez, y si la
  entrada está ocupada la difiere hasta 10 s. La prueba esperaba 1,5 s fijos,
  así que lo leído por la SIEMBRA (el `count(*)` de 32.000 ventas, de otra
  conexión) a veces caía adentro de la ventana medida. El margen era chico: 2
  lecturas son 57.602 filas y la llamada lee 57.281. Atrapado en un bucle
  sobre la medición vieja: 3 rojos en 10 vueltas (59.200, 61.553 y 64.959
  filas de Venta), las tres con otras corridas en la misma máquina.
  Arreglo, igual de estricto: antes de cada foto la prueba cierra sus
  conexiones y espera a que no quede ningún otro cliente conectado a la base.
  Una conexión que se cierra publica todo lo pendiente, sin esperas. Así la
  foto no depende del reloj ni de la máquina. Se agregó además que la llamada
  repetida lea EXACTAMENTE las mismas filas de cada tabla. Contraprueba: con
  el código de `230dac53`, rojo a 773.760 filas de Venta (26,9 veces). Con el
  de hoy, 57.281 en las dos llamadas. El tope (2 lecturas) no cambió.

### Confirmados de las sospechas (investigación del 2026-12-20)

Salieron de reproducir S-01 a S-09 en base de prueba (rama
`investigacion/sospechas`, sin tocar código de la aplicación). Van ordenados
entre sí por plata. Las pruebas están todas en
`scripts/pruebas-db/aud6Sospechas.mjs`, marcadas `todo` con su id: fallan hoy y
la suite queda en verde. Las precondiciones (que la carrera quedó forzada, que
el caso se armó) no son `todo`.

### AUD-56 · Un renglón de venta sin costo del cliente se congela con costo 0

- Viene de S-02. Módulo: POS / ventas. Archivo y función:
  `lib/combos/ventaConsumo.js`, el armado del consumo del renglón normal
  (líneas 163 a 179): si `Number(item.precioCosto)` es finito y mayor o igual a
  0, se usa ese; si no, el costo del bulto ÷ factor de la ficha.
- Causa raíz: el costo que se congela en `VentaDetalle.precioCosto` lo decide
  el cliente. `Number(null)` es 0, que pasa el filtro, así que un `null` NO cae
  en la ficha: se congela 0. Y el POS manda 0 cuando el producto del carrito no
  trae costo: `app/modulos/pos-ventas/reducer/posVentaReducer.js:152`,
  `precioCosto: producto.precioCosto ?? 0`. Peor de lo que decía la sospecha:
  no hace falta un cliente viejo, alcanza con un producto que llegó al carrito
  sin el campo.
- Reproducir: ficha con costo $ 600. Una venta que manda `precioCosto: 1`
  congela 1; una que manda `null` congela 0. Lo correcto: 600 en los dos. La
  contracara, sin el campo, sí toma la ficha (S-02, prueba normal en verde).
- Impacto: plata en los informes. Cada renglón así infla la ganancia en el
  costo entero del producto y baja el CMV; no mueve stock ni caja. Es el único
  confirmado nuevo que toca números que se usan para decidir precios.
- Corrección: CORREGIDO el 2026-12-21, rama `arreglo/aud-56`. Regla de
  Emanuel: el costo de cada renglón lo pone SIEMPRE el servidor, desde la ficha
  de esa ubicación al momento de la venta; el del POS no se lee. Una sola
  función, `costoDelRenglon` en `lib/pos-ventas/costoDelRenglon.js`: lo que
  vale una unidad de stock (`valorDeUnaUnidadDeStock`, la cuenta del componente
  de combo en `lib/combos/costo.js`) × las unidades de stock que descuenta una
  que se cobra (`cantidadParaStockNormal`, la del consumo). El factor del pack
  se aplica una vez: la bolsa de 78 por bulto vale el bulto, por unidad el
  bulto ÷ 78. Sin costo en la ficha, el renglón queda `sinCosto = true`
  (columna nueva, migración aditiva `20261221001952_venta_detalle_sin_costo`)
  y el detector `venta_sin_costo` lo ve. La usan `construirLineasComerciales`
  (crear, y por ahí la venta en espera, la cola offline y la venta interna) y
  el consumo personal; la corrección completa (`resolverLineasCorregidas`)
  conserva el costo congelado del renglón que ya estaba —leído de la base— y
  costea con la ficha el que se agrega; la corrección económica de la venta
  interna copia la marca. La cola offline sigue guardando `precioCosto` para
  no cambiarle el hash a un cobro en vuelo, pero el servidor no lo lee.
  Pruebas: `aud6Sospechas.mjs` (AUD-56, ya normal),
  `aud56CostoDelRenglon.mjs` (por la ruta) y
  `lib/pos-ventas/costoDelRenglon.test.mjs`.
- Producción, solo lectura: la clave `AUD-56` de
  `scripts/medir-danos-auditoria.mjs` (renglones no anulados, no servicio, sin
  componentes de combo, con costo 0, que debían tener costo según el libro de
  costos; por ubicación, con la ganancia inflada al costo del momento de la
  venta).

### AUD-60 · Anular una venta con un canje que confirma en el medio deja puntos negativos

- Viene de S-07 (b). Módulo: clientes / puntos. Archivo y función:
  `lib/pos-ventas/reversionVenta.js`, la reversión: el plan de puntos se lee en
  el paso 0 (`leerPuntosDeLaAnulacion`, línea 638) y se escribe en el paso 4 con
  `ajustarPuntosCorreccion` (`lib/pos-ventas/correccionCompletaServer.js:370`),
  que vuelve a leer el saldo con `saldoPuntos` sin bloquear al cliente. El canje
  de `app/api/pos-ventas/crear/route.js` (1652 a 1682) tampoco bloquea al
  cliente: lee el saldo, compara y escribe el DEBITO.
- Causa raíz: dos lecturas del mismo saldo sin un candado común. Si el canje
  confirma entre la relectura del saldo y el INSERT del débito de la anulación,
  los dos descuentan sobre el mismo saldo.
- Reproducir: cliente con 100 puntos de una venta; un trigger de la prueba
  frena el INSERT "Anulación de venta…" con un candado que la prueba retiene;
  mientras, un canje de 90 confirma; se suelta. La anulación responde 200 y el
  saldo queda en −90.
- Impacto: plata, chica. Un saldo negativo son puntos que ya se canjearon como
  descuento y que la anulación debía sacar; el cliente se llevó ese descuento
  de más. Necesita un canje y una anulación del mismo cliente en la misma
  fracción de segundo.
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-60-61`, junto
  con AUD-61. Todo lo que descuenta puntos —el canje de la venta, el canje
  suelto de la ficha del cliente (`app/api/clientes/[id]/puntos`, que además
  pasó a leer y escribir en una sola transacción), la anulación y la
  corrección— toma la fila del `Cliente` con FOR UPDATE antes de leer el saldo
  (`lib/pos-ventas/saldoDePuntos.js`). Es el ÚLTIMO candado de cada uno,
  después del local y del stock (orden de AUD-22b), así que no se traban entre
  sí. El segundo que llega lee el saldo con el débito del primero: un canje
  que espera a la anulación ve el saldo de después y se rechaza si no alcanza.
  Prueba: `aud6Sospechas.mjs`, AUD-60 (las dos, firmes; contraprueba sin el
  FOR UPDATE: rojo).
- Producción, solo lectura: `scripts/medir-danos-auditoria.mjs`, medición
  `AUD-60`: los clientes con saldo negativo hoy, con el saldo y su último
  débito. La de AUD-25 también lista los saldos negativos por cliente y local.

### AUD-61 · Anular con un canje simultáneo se rechaza en vez de descontar hasta 0

- Viene de S-07 (c). Módulo: clientes / puntos. Mismo camino que AUD-60:
  `ajustarPuntosCorreccion`, que tira 409 `puntos_insuficientes_para_corregir`
  si el saldo no alcanza.
- Causa raíz: la anulación calcula cuánto descontar (recortado al saldo, regla
  del 2026-12-06) con el saldo del paso 0; si un canje lo baja antes del paso
  4, la relectura ya no alcanza y en vez de recortar otra vez, rechaza.
- Reproducir: se retiene la fila de stock de un producto de la venta, así la
  anulación queda esperando después de leer el saldo; un canje confirma; se
  suelta. Responde 409 y el saldo queda en 10, con la venta sin anular.
- Impacto: operativo. La anulación no se hace y hay que reintentarla. Que el
  reintento recorte con el saldo nuevo lo dijo la auditoría del 18; acá no se
  volvió a ejercer. No se pierde plata.
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-60-61`. Regla
  de Emanuel: el saldo nunca queda negativo y una anulación nunca se rechaza
  por los puntos. `revertirVenta` (`lib/pos-ventas/reversionVenta.js`), con la
  venta marcada y el stock tomado, toma a los clientes y relee el plan de
  puntos (paso 1c): el rastro, la Bitácora y el débito usan ese plan. Se
  descuenta lo que hay y lo que falta queda escrito en el débito de la
  anulación, en la columna nueva `ClientePuntoMovimiento.puntosNoDescontados`
  (migración `20261221034002_puntos_no_descontados_en_la_anulacion`) y en la
  nota ("faltaron N puntos por descontar"); si el saldo ya estaba en 0, el
  débito es de 0 puntos y se escribe igual. La corrección completa sigue
  rechazando cuando no alcanza: esa regla no cambió, solo se lee con el
  cliente tomado. Prueba: `aud6Sospechas.mjs`, AUD-61, "ya canjeados", "parte
  canjeada" y "lanzados juntos" (firmes; contraprueba sin la relectura: AUD-61
  rojo con 409).

### AUD-57 · Crear un pedido a proveedor dos veces crea dos pedidos

- Viene de S-04. Módulo: compras a proveedor. Archivo y función:
  `app/api/compras-proveedor/crear/route.js`, POST: no tiene clave de
  idempotencia ni nada que reconozca el reintento.
- Causa raíz: un doble toque o un reintento por red crea otro pedido. El común
  nace BORRADOR; el que nace de una factura (`nacidoDeFactura`, con
  `datosDePedidoNacidoDeFactura` de `lib/compras-proveedor/compraPorCargar.js`)
  nace ENVIADO, es decir listo para recibir.
- Reproducir: los dos cuerpos mandados dos veces: 4 pedidos (2 BORRADOR y 2
  ENVIADO). Lo correcto: 2.
- Impacto: operativo, con riesgo de plata indirecto. Dos ENVIADO de la misma
  factura pueden recibirse los dos, y cada recepción suma stock y deuda con el
  proveedor; eso no se ejerció acá (lo que sí se probó es que UN pedido
  recibido dos veces a la vez no duplica nada, ver S-09).
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-57`, con la
  migración `20261221101758_pedido_proveedor_clave_de_intento` (dos columnas
  nullable y un índice único; ver `docs/deploy/MIGRACIONES-SIN-APLICAR.md`).
  El patrón de AUD-23/24/26: una sola función crea el pedido con la clave de
  su intento, `crearPedidoConClave` / `crearPedidoEnTransaccion` de
  `lib/compras-proveedor/crearPedidoConClave.js`. La clave es única por
  ubicación; un envío con una clave ya usada devuelve el pedido ya creado
  (`yaCreado`) sin escribir; si el contenido es otro (proveedor, persona,
  origen o la huella de los renglones, comparado con `veredictoDeReintento`)
  se rechaza con 409; dos envíos a la vez chocan en el índice y el segundo
  relee. La ruta exige la clave: una pantalla abierta desde antes contesta
  "Recargá la página" (400, `idempotency_requerida`) y no crea nada.
  Caminos: el carrito (`nueva/page.jsx`), "Llegó algo sin pedido"
  (`recepcion/page.jsx`), "Crear borrador desde archivo"
  (`ImportarPedidoDesdeArchivo.jsx`) —las tres con la clave del intento de
  `lib/compras-proveedor/claveDelIntento.js`, que se repite solo si se reenvía
  el mismo cuerpo—, las herramientas del chat `crear_pedido_proveedor` y
  `preparar_recepcion_factura` (clave de quién llama y con qué argumentos, por
  tramos de 10 minutos, `lib/mcp/claveDelPedidoDelChat.js`) y "Pagar" del POS
  (`lib/caja/pagarDesdeElPosServer.js`, que ya reconocía el reintento por la
  clave del pago y ahora además pasa por el índice).
- Lo de recibir dos veces: con la clave, un reintento cae en el mismo pedido
  nacido de factura, así que no queda un segundo ENVIADO de la misma
  mercadería. Se midió que hacía falta: sin la clave, la misma factura
  mandada dos veces a la vez por `preparar_recepcion_factura` quedaba
  preparada en DOS pedidos ENVIADO —el control de papel duplicado de
  `desde-datos` mira antes de escribir y las dos llamadas lo pasan juntas—;
  con la clave queda uno, y la otra llamada contesta ese pedido o que se está
  preparando, sin anularlo. Lo que la clave no cubre a propósito: dos
  "Llegó algo sin pedido" hechos a propósito por separado son dos pedidos, y
  si a los dos se les sube el MISMO papel a la vez, la carrera es la de
  `desde-datos`, no la de crear.
- Pruebas: `aud6Sospechas.mjs`, AUD-57 (firme) y cuatro más —tres a la vez con
  la misma clave, el reintento después de la respuesta perdida, la misma clave
  con otro contenido, la pantalla vieja sin clave—; `mcpComprasYRecepcion.mjs`,
  C6b y el reintento de `crear_pedido_proveedor`; censo de llamadores en
  `lib/compras-proveedor/claveDelIntento.test.mjs`. Contrapruebas corridas:
  sin la búsqueda de la clave y sin el índice, 4 pedidos en vez de 2; sin el
  índice, tres a la vez dejan tres ENVIADO; con la comparación apagada, la
  clave repetida con otros renglones devuelve el pedido viejo; con claves al
  azar en el chat, las dos facturas a la vez dejan dos ENVIADO.
- Producción, solo lectura: `scripts/medir-danos-auditoria.mjs`, medición
  `AUD-57`: los pares de pedidos que parecen duplicados (mismo proveedor,
  ubicación y renglones, a menos de 2 minutos), con su estado y si se
  recibieron o pagaron los dos.

### AUD-58 · Pedidos al depósito duplicados, y dos solicitados del mismo par a la vez

- Viene de S-04. Módulo: pedidos al depósito. Archivos y funciones:
  `app/api/pos-transferencias/crear/route.js`, POST, sin clave de idempotencia;
  y `app/api/pos-transferencias/solicitar/route.js`, POST: la barrera "un solo
  Solicitado por par" (línea 98) es un `findFirst` y después un `update`, sin
  transacción ni candado. El candado del par ya existe
  (`lib/pedidos/bloqueoDelPedido.js`) y esta ruta no lo toma.
- Causa raíz: crear dos veces da dos borradores; y dos borradores del mismo par
  solicitados a la vez pasan los dos el `findFirst` antes de que el otro
  escriba.
- Reproducir: crear dos veces → 2 borradores. Dos borradores del mismo par
  solicitados a la vez → los dos 200 y 2 Solicitado. Lo que sí está protegido
  (S-04, prueba normal en verde): solicitar el MISMO pedido dos veces lo deja
  solicitado una vez (el segundo, 400).
- Impacto: operativo. El depósito ve dos pedidos del mismo local y puede
  preparar dos veces. Inferido y sin ejercer: cada preparación termina en una
  transferencia real, con su stock y su Pago a depósito.
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-58`, sin
  migración. La regla ya estaba escrita en el código y no se cambió: un local
  tiene a lo sumo UN pedido Solicitado con su depósito, y mientras el
  depósito no lo empieza el local le sigue sumando productos a ese mismo
  pedido, sin abrir otro (`lib/pedidos/pedidoQueSeArma.js`); un cancelado no
  cuenta. `docs/business-rules/` no tiene nada sobre pedidos al depósito.
  - Solicitar: `solicitar/route.js` hace la mirada y la escritura en una
    transacción con el bloqueo del par (`bloquearParDelPedido`, el mismo de
    `set-cantidad`, `cargar-lista` y las rutas del depósito) y la fila
    releída con `FOR UPDATE`. De dos borradores del mismo par solicitados a la
    vez, el primero queda Solicitado y el segundo contesta 409 "Ya hay un
    pedido enviado de este local al depósito (pedido #N). Este no se envió:
    sumale los productos a ese pedido, o esperá a que el depósito lo
    procese." y queda como estaba. Las tres pantallas que envían
    (`app/modulos/pedidos/page.jsx`, `PedidosEscritorio.jsx`,
    `pos-transferencias/nueva/page.jsx`) ya muestran el `error` de la ruta.
    Dos borradores del mismo par existen de verdad: `nueva` abre uno por
    usuario (INC-0015).
  - Crear: `pos-transferencias/crear` se BORRÓ. No la llamaba ninguna
    pantalla, herramienta ni script (`git grep --untracked`), y era el único
    camino que creaba un borrador sin mirar si había uno abierto. Los que
    crean de verdad ya eligen el pedido bajo el bloqueo del par: la pantalla de
    Pedidos (`set-cantidad`, que FIJA la cantidad, así que repetir el envío no
    suma) y `armar_pedido_deposito` (`cargar-lista`, cuya clave es la huella de
    cada renglón, `huellasDeLaLista`, mirada adentro del bloqueo). Por eso no
    hizo falta la clave de AUD-57: el pedido abierto del par ES la clave, y
    no hay pantalla vieja que mande algo que haya que rechazar.
    `preparar_pedido_deposito` no crea ni envía: escribe lo preparado.
- Pruebas: `aud6Sospechas.mjs`, cinco firmes —tres envíos a la vez de la
  pantalla, el reintento de la pantalla, dos envíos a la vez del chat con la
  misma huella, el reintento del chat después de la respuesta perdida, y dos
  borradores solicitados a la vez con la carrera forzada mirando `pg_locks`—
  más S-04. Contrapruebas corridas: sin el bloqueo del par en `set-cantidad`,
  tres borradores; en `cargar-lista`, dos; en `solicitar`, ninguna espera y
  dos Solicitado.
- Producción, solo lectura: `scripts/medir-danos-auditoria.mjs`, medición
  `AUD-58`: los pares de pedidos al depósito que parecen duplicados (mismo
  local, depósito y renglones, a menos de 2 minutos), con su estado y si el
  depósito preparó o envió los dos.

### AUD-59 · Anular la venta #N frena las ventas del local N

- Viene de S-08. Archivo: `app/api/pos-ventas/venta/[id]/anular/route.js:227`
  y `corregir/route.js:105`, `pg_advisory_xact_lock(ventaId)` de un solo
  entero; el candado del local es `pg_advisory_xact_lock(localId)`
  (`lib/pos-ventas/candadoDelLocal.js:30`). Mismo espacio de llaves.
- Reproducir: se retiene `pg_advisory_xact_lock(<id del local>)`, que es
  exactamente lo que hace anular la venta con ese id; una venta del local queda
  esperando hasta que se suelta.
- Impacto: operativo y casi nulo: solo las ventas con id menor o igual al id de
  local más alto, y solo mientras dura esa anulación. No hay daño de datos: es
  una espera.
- Corrección: **CORREGIDO el 2026-12-21** en la rama `arreglo/aud-59`, sin
  migración. La forma de dos enteros no alcanzaba: los tres bloqueos que la
  usaban (par del pedido, códigos de barras, borrador de transferencia)
  compartían ESE espacio, y el par del pedido chocaba con los otros dos si un
  depósito tenía el id de sus constantes. Ahora hay una sola fábrica,
  `lib/bloqueos/claveDeBloqueo.js` (`claveDeBloqueo` y `tomarBloqueo`): cada
  tipo de bloqueo tiene su número de espacio en los 15 bits altos de un solo
  `bigint`, y el id en los 48 de abajo; un id que no entra es un error, no se
  recorta.
  - Relevado con `git grep --untracked pg_advisory` sobre `app`, `lib`,
    `components`, `scripts` y `prisma`: 11 lugares que tomaban un bloqueo, de
    9 clases. Ventas del local (`candadoDelLocal`), las cuatro rutas de
    ofertas y `scripts/integracion-combos.mjs` usaban el `localId` pelado —el
    mismo candado a propósito, y lo siguen compartiendo: ahora llaman a
    `tomarCandadoDelLocal`—; anular y corregir, el `ventaId` (el choque de
    AUD-59); la cuota de la IA, 8262026, que chocaba con la venta o el local
    8262026 (latente); y los tres de dos enteros de arriba (latentes). Las
    migraciones no toman ninguno.
  - El orden de bloqueo no cambió: no se movió ninguna llamada, solo el número
    que piden. Anular sigue tomando venta → turno → stock y cliente; vender,
    local → stock → cliente (AUD-22, AUD-22b, AUD-60/61).
  - Al desplegar, un proceso viejo y uno nuevo conviviendo unos segundos piden
    números distintos para el mismo bloqueo; es la misma ventana de cualquier
    cambio de código, sin datos en juego.
- Pruebas: `aud6Sospechas.mjs`, AUD-59 firme (era `todo`): con el candado de la
  venta #N retenido la venta del local N entra, y con el del local retenido
  espera. Candado nuevo, `lib/bloqueos/bloqueosPorClave.test.mjs`: ningún
  `pg_advisory` fuera de la fábrica (las tres pruebas de base que usan llaves
  propias del espacio 0 están exentas con su motivo), y que los espacios no
  choquen. Contrapruebas corridas: con el bloqueo crudo devuelto a
  `anular/route.js`, el candado da rojo nombrando la ruta; con VENTA en el
  espacio de VENTAS_DEL_LOCAL, la prueba de base y el candado dan rojo.

### AUD-62 · La página que reusa el cálculo de anomalías dice otra hora de cálculo

- Encontrado el 2026-12-21, en la vuelta 19 de 50 de `mcpAnomaliasOperativas`
  con la máquina cargada. Sin corregir: la tanda de las pruebas intermitentes
  no arregla código de la aplicación.
- Archivo: `lib/anomalias/consultar.js`. `calculoDeAnomalias` toma
  `Date.now()` para la respuesta (`const en = Date.now()`), y `guardarCalculo`
  toma otro para lo que guarda. Si entre los dos pasa un milisegundo, la
  primera página dice "calculado a las X" y las siguientes, que reusan ese
  mismo cálculo, "X + 1 ms". `vigenteHasta` también difiere en lo mismo.
  Verificado en código.
- Reproducir: con el reloj avanzando un milisegundo por lectura durante la
  primera llamada, sale siempre. Medido: `…15.577` contra `…15.578`.
- Impacto: ninguno en plata ni en datos. Es la hora que informa la respuesta,
  y dos páginas del mismo cálculo no coinciden.
- Corrección propuesta, sin hacer: tomar la hora una vez y guardar esa misma.
- Pruebas: `aud5RendimientoAnomalias.mjs`, "AUD-62", marcada `todo`. La
  precondición (la primera calcula, la segunda reusa) no es `todo`. En
  `mcpAnomaliasOperativas` el reloj queda quieto durante la primera página,
  porque esa afirmación mide el reuso y no este defecto.

### AUD-01 · Falsos "sin comprobante" en CORRECCION_VENTA — CORREGIDO

- Módulo: anomalías. Archivo y función: `lib/anomalias/detectoresCompras.js`,
  `documentosQueExisten` y `faltaElDocumento` (y `ORIGENES_CON_REFERENCIA` de
  `lib/stock/libro/origenesDeStock.js`, que no se tocó).
- Quién escribió esos movimientos (1.a): **ningún archivo del repo ni ningún
  commit.** Fue una corrección hecha a mano directamente sobre la base de
  producción el 2026-11-16, entre 15:14 y 15:23 UTC: Bitácora 7827
  (`producto.corregir` del 2210: venta en depósito PIEZA → PESO, peso fijo 0,5
  kg → ninguno) y 7828 a 7840 (`venta.corregir`, sin usuario, motivo
  «Corrección directa autorizada por Emanuel (2026-11-16): cada salida de
  Gusanitos Extreme del depósito desde el 2026-07-31 fue 1 bolsa = 78 unidades a
  $ 7.316,96; se había registrado como 1 unidad por bolsa»). Las acciones
  `producto.corregir` y `venta.corregir` no existen en el código de ninguna
  revisión (buscado en todo el historial). El código de la app declara el id del
  VentaCorreccion desde que existe el origen (`cec81f13`, 2026-09-30) y en la
  revisión vigente el 16/11 (`1fa0bddc`) también. Ese día se commiteó
  `26e871d4`, el tope de lo facturado para la #342, sin desplegar.
- Por qué 15 movimientos y 12 ventas: la corrección tocó **13** ventas (3157,
  4351, 9351, 10484, 16832, 17196, 19237, 31195, 33009, 58346, 65670, 68445 y
  78054). La 33009 (venta 1364, #342) ya tenía stock 78: solo se le corrigió la
  plata (de $ 1.765.197,84 a $ 1.201.791,92) y no movió stock, por eso no está
  entre las referencias. Las otras 12 movieron una fila en el depósito cada una
  (−77 o −154; cuando la transferencia no estaba recibida, el tránsito subió en
  la misma fila, que es un solo movimiento). Tres estaban recibidas y movieron
  además el destino: 10484 (#130, Casiano +154), 31195 (#329, Mini unidas +77) y
  68445 (#588, Mini unidas +77). 12 + 3 = 15.
- Causa raíz del falso positivo: el detector buscaba `origenRef` solo en
  VentaCorreccion.
- Corrección hecha (1.b): para CORRECCION_VENTA y ANULACION_VENTA, si la
  referencia no es un VentaCorreccion, se acepta la venta solo si existe y
  contiene el producto del movimiento (línea o componente de combo). Queda como
  **resuelta**, impacto 0, con «la referencia es la venta, no la corrección» en
  la evidencia. Venta sin el producto o id inexistente: sigue pendiente, "el
  documento no existe". Los movimientos no se tocaron.
- 1.c: el escritor no está vivo en el código: no hay nada que corregir del lado
  de la escritura. Lo que hay que evitar es el procedimiento (corregir a mano en
  producción); el CLAUDE.md ya lo prohíbe desde entonces.
- Pruebas (1.d): `scripts/pruebas-db/mcpAnomaliasFinanzas.mjs`, sección "AUD-01",
  por la ruta del MCP: corrección con referencia a venta que contiene el
  producto → resuelta; a venta sin el producto → pendiente; a id inexistente →
  pendiente. Contraprueba: con el detector anterior, los dos casos dan rojo (la
  venta con el producto cae en "el documento no existe").
- 1.e, la venta 10484: **no es error de conversión.** La venta original
  descontó 2 (stock 2) y la corrección −154: 156 = 2 bolsas × 78. Casiano
  había recibido 2 y la corrección le sumó 154: 156. El 154 es 156 − 2.
- Producción, solo lectura (lo que queda con referencia a algo que no es
  corrección): SELECT m.id, m."localId", m."productoBaseId", m.origen,
  m."origenRef", m."cantidadPosterior" - m."cantidadAnterior" AS delta, m.dia
  FROM "MovimientoStock" m WHERE m.origen IN ('CORRECCION_VENTA',
  'ANULACION_VENTA') AND NOT EXISTS (SELECT 1 FROM "VentaCorreccion" vc WHERE
  vc.id::text = m."origenRef") ORDER BY m.id;

## SIN-ORIGEN-30-09 · Los 646 movimientos sin origen del 2026-09-30

Investigado el 2026-12-20, rama `investigacion/sin-origen-30-09`. **Producción no
se tocó, ni para leer:** el dato de partida es el que leyó el chat con la
herramienta de anomalías (90 días, toda la empresa: depo 146, Mini unidas 234,
Casiano casas 219 y Minimarket ayala 47, todos SIN_ORIGEN y todos del 30/09).

**Qué escribía sin origen, y entre qué commits** (verificado en código y en
`git log`). No era una ruta: eran **todas**. El libro se instaló con
`83ecd519` (migración `20260927120000_libro_stock`, desplegada con `8d393aa0`,
PR #93, punto cero 2026-09-28 00:19:13 UTC) y su trigger anota `SIN_ORIGEN`
cuando la transacción no declara (`libro_stock_origen()`). Hasta `cec81f13`
("cada movimiento del Libro de Stock nombra su documento", juntado con
`d2c8a86e`, PR #114, el 2026-09-30 a las 10:43 de Argentina) **ninguno de los
27 escritores de StockLocal llamaba a `declararOrigenDeStock`**: el primer
movimiento real del libro, una venta, ya salió SIN_ORIGEN y así quedó anotado en
`docs/deploy/MIGRACIONES-SIN-APLICAR.md`. Los que producen el volumen del 30/09
son la venta del POS —`POST` de `app/api/pos-ventas/crear/route.js`, que
descuenta con `aplicarConsumoStock` de `lib/combos/ventaConsumo.js`, la venta
interna incluida—, el envío (`crearTransferencia` de
`lib/transferencias/crearTransferencia.js`) y la recepción
(`app/api/transferencias/confirmar-recepcion/route.js`) de transferencias, la
anulación y la corrección de venta (`aplicarDeltaStock` desde
`lib/pos-ventas/reversionVenta.js` y `venta/[id]/corregir`), el ajuste manual
(`app/api/stock_locales/ajustar/route.js`) y la compra
(`compras-proveedor/recibir/[id]`). La cola offline no existía todavía
(`20261003120000_cobro_offline`).

**Por qué solo aparece el 30/09** (verificado en código): el 27 a la noche, el
28 y el 29 también son SIN_ORIGEN —desde el movimiento 12279—, pero el
detector mira solo días VALORIZADOS (`contexto.movimientos` lee desde
`alcance.desdeValorizado`), y el primero es el día siguiente a la activación
del Libro de Costos (`primerDiaValorizable`, el 29/09): el 30/09. Lo de antes
no entra en ninguna anomalía. **Cuándo se desplegó `cec81f13` no está escrito**
(la nota de esa migración dice que no se sabe en qué despliegue entró); el
último movimiento SIN_ORIGEN del 30/09 en producción lo fecha.

**Hoy no hay ninguna ruta viva sin origen** (verificado en código, enumerado con
`git ls-files --cached --others --exclude-standard` sobre `app`, `lib` y
`components`). Lo vigila `lib/stock/libro/origenDeStock.test.mjs`: el censo
de los escritores con la cantidad exacta de escrituras de cada uno, que cada uno
declare con el `tx` y ANTES de escribir, y los heredados con sus llamadores. Le
faltaba la escritura anidada (`stock: { create: … }` desde ProductoLocal o
Local), que el censo de llamadas `stockLocal.x(` no ve: se agregó a su
candado del SQL crudo, con contraprueba (un archivo sin commitear con cada
forma lo pone rojo). No hay escrituras anidadas ni SQL que escriba StockLocal,
y StockLocal no tiene borrado en cascada.

**El emparejamiento** vive hoy en el núcleo de la migración de datos
`20261220152536_sin_origen_30_09_anotacion` (entre `-- <núcleo>` y
`-- </núcleo>`); la consulta suelta de solo lectura que lo tuvo primero se
borró para que no haya dos. Empareja cada movimiento SIN_ORIGEN que cambió la
cantidad, entre el 2026-09-28 00:19 UTC y el 2026-09-30 13:43 UTC (10:43 de
Argentina), con los documentos de esa ventana por ubicación, ficha, cantidad e
instante (15 s para los dos lados). **El libro no guarda el txid**: por eso la ventana y la
unicidad. Devuelve por ubicación cuántos son UNO_A_UNO (un solo candidato, que
no es candidato de otro), AMBIGUO y SIN_PAREJA, y con qué origen. Lo que no es
obvio y está escrito en el archivo: la venta interna descuenta por la VENTA y
su remito solo mueve el tránsito; lo que consumió una venta al crearse no es
lo que dicen hoy sus líneas cuando la recepción o una corrección las
reescribieron (se toma lo enviado en el remito, o las líneas más lo que
devolvió cada corrección); la recepción se empareja sin cantidad, porque la que
entra sale de un plan de conversión que no se guarda; y el ajuste manual por la
cantidad final, porque el viejo escribía un valor absoluto.

**Descartado: corregir el origen en el libro.** El primer borrador de la
reparación hacía un `UPDATE` del origen en `MovimientoStock` y, para poder,
apagaba el trigger `MovimientoStock_inmutable` dentro de su transacción. Se
borró sin aplicarse, con su reposición. Por qué: el libro es inmutable a
propósito —su migración lo dice: un movimiento no se edita ni se borra, lo que
corresponde es otro que lo corrija— y no trae ningún camino previsto para
cambiar un origen; apagar la traba, aunque sea un instante y dentro de una
migración, es saltearla, y un libro que se edita "cuando hace falta" deja de
ser la prueba de lo que pasó. Emanuel decidió (2026-12-20) que **la traba no se
apaga, ni dentro de una migración ni de ninguna forma**, y que el origen va en
una tabla aparte.

**La anotación aparte** (decidida por Emanuel el 2026-12-20, SIN APLICAR en
producción):

- `20261220152452_origen_anotado_de_stock` crea `OrigenAnotadoDeStock`:
  movimiento → origen y referencia, con la tanda y la fecha que lo anotó. Sin
  clave foránea, para que el libro no reciba ni un trigger interno.
- `20261220152536_sin_origen_30_09_anotacion` es la MIGRACIÓN DE DATOS que la
  llena con los UNO_A_UNO de la ventana y con nada más; los ambiguos y los sin
  pareja no se anotan. Idempotente, y deja el resumen por ubicación en NOTICE
  y en el comentario de la tabla (Prisma no muestra los NOTICE: medido).
- **Una sola función resuelve el origen** de un movimiento:
  `movimientosConOrigenResuelto()` de `lib/stock/libro/origenResuelto.js` —el
  del libro, y si es SIN_ORIGEN, el anotado—. Por ella pasan el detector
  (`stock_movimiento_sin_comprobante`, vía `lib/anomalias/contexto.js`) y el
  Valor del Stock (la clasificación de "¿Por qué cambió?"). Nadie más lee la
  tabla: lo vigila `lib/stock/libro/origenResuelto.test.mjs`, con contraprueba.
  Las demás lecturas del libro —el historial de un producto, los otros
  detectores— siguen viendo SIN_ORIGEN.
- La reposición, `scripts/deploy/sin-origen-30-09/reposicion.sql`, borra las
  filas de la tanda y el comentario.

Sigue siendo una deducción por cercanía, lo que `lib/stock/libro/libroStock.js`
dice que el libro no hace ("no se les deduce una causa por cercanía en el
tiempo"): por eso va AL LADO del libro, con su tanda, y no adentro.

**Probada en una base de prueba** (verificado ejecutando,
`scripts/pruebas-db/sinOrigen3009Anotacion.mjs`): el caso armado con las rutas
de la app —venta común, dos ventas iguales seguidas, venta interna con su
recepción y un faltante dañado, remito común, venta corregida, anulación,
ajuste manual, compra recibida y una escritura suelta sin documento—, con el
origen verdadero guardado y después borrado. De 17 movimientos, **14
anotados, todos con el origen y el documento verdaderos**; las 2 ventas
iguales quedan ambiguas y la escritura suelta sin pareja. La segunda corrida
no cambia nada, la reposición deja la tabla como estaba, y `MovimientoStock`
queda **igual byte a byte** (COPY entero antes y después de cada paso) con el
trigger prendido. El detector deja de mostrar los 14 y sigue mostrando los 3;
el Valor del Stock clasifica los 14 por su documento y deja los 3 sin
clasificar. Contraprueba: con la función rota, esas dos afirmaciones dan rojo.
Una corrida dio rojo con una compra de 12 Cocas a la par de la anulación que
devolvía 12: las dos quedaron ambiguas, con razón, y el caso se armó con 7.
**SIN VERIFICAR:** cuánto empareja de los movimientos reales; lo dice la
migración al aplicarse.

## SOSPECHAS

### S-01 · Lo que dejó la corrección a mano del 2210 en los remitos (plata posible)

Lo que la Bitácora sí dice: la #342 recibió solo corrección de plata (no se
movió dos veces); la #588 sumó +77 en Mini unidas; la #653 se envió a las 11:47
UTC como 1 UNIDAD, la corrección la pasó a 1 bolsa = 78 con +77 en tránsito, y
se recibió a las 18:11 contando "1".

- #653: **coherente.** Reproducida con los mismos números
  (`aud3BolsaDe78.mjs`, caso B, verde): con el remito corregido a 1 PACK x78 y
  sueltas en 0, contar "1" acredita 78 y el tránsito queda en 0. La "presentación
  UNIDAD" es `unidadEnviada`, que toda venta interna escribe como UNIDAD; la
  escala real está en `presentacionEnvio`. Que entraran 78 y no 79 prueba que a
  la #653 sí le pusieron las sueltas en 0.
- #588: el stock cierra (1 + 77 = 78 de cada lado). Queda abierto si se
  reescribió `recibido`: la recepción se hizo sobre "0 PACK + 1"; si quedó
  "recibido 0 + 1 suelta", el renglón se lee "enviado 78, recibido 1", con un
  faltante falso de 77 y Pago a depósito cobrando $ 93,81 en vez de $ 7.316,96.
- #342: el stock estaba bien desde la recepción; la plata la corrigió la entrada
  7836. Falta confirmar que el `recibido` del renglón se lea como 78 físicas y no
  78 bolsas (sería $ 570.722,88 en Pago a depósito).
- #685: sin datos; por el código, si salió antes de las 15:14 y no estuvo entre
  las trece, es el caso C (`aud3BolsaDe78.mjs`, verde): remito "0 PACK x78 + 1",
  cierra consigo mismo pero la bolsa física son 78: el depósito queda con 77 de
  más y el local con 77 de menos.
- Las 1014 en tránsito del depósito son exactamente 13 bolsas. O son remitos
  abiertos (casi seguro hacia locales que no confirman la recepción, ver S-04),
  o tránsito huérfano que la corrección sumó a remitos ya recibidos.
- Consultas de solo lectura que lo resuelven. Los remitos: SELECT t.id,
  t.estado, t."fechaEnvio", t."fechaRecepcion", t."ventaId", l.nombre AS
  destino, l."noConfirmaRecepcion", d.id AS detalle, d.cantidad,
  d."unidadEnviada", d."presentacionEnvio", d."cantidadPresentada",
  d."sueltasEnviadas", d."factorPresentacion", d.recibido,
  d."recibidoUnidadesSueltas", d."precioCosto" FROM "TransferenciaDetalle" d
  JOIN "Transferencia" t ON t.id = d."transferenciaId" JOIN "ProductoLocal" pl
  ON pl.id = d."productoId" JOIN "Local" l ON l.id = t."destinoId" WHERE
  pl."baseId" = 2210 ORDER BY t.id; El tránsito contra los documentos: SELECT
  s."localId", s.cantidad, s."enTransito", (SELECT COALESCE(SUM(CASE WHEN
  d."presentacionEnvio" IN ('PACK', 'CAJON') AND d."factorPresentacion" > 1 THEN
  d."cantidadPresentada" * d."factorPresentacion" + COALESCE(d."sueltasEnviadas",
  0) WHEN d."presentacionEnvio" IS NULL THEN d.cantidad ELSE
  COALESCE(d."cantidadPresentada", d.cantidad) END), 0) FROM
  "TransferenciaDetalle" d JOIN "Transferencia" t ON t.id = d."transferenciaId"
  JOIN "ProductoLocal" p2 ON p2.id = d."productoId" WHERE p2."baseId" = 2210 AND
  t."origenId" = s."localId" AND t.estado IN ('Enviada', 'Recibiendo',
  'Confirmando') AND NOT d."agregadoEnRecepcion") AS transito_de_los_documentos
  FROM "StockLocal" s JOIN "ProductoLocal" pl ON pl.id = s."productoId" WHERE
  pl."baseId" = 2210 AND s."enTransito" <> 0; Si da 1014, son remitos abiertos;
  si da menos, la diferencia es tránsito huérfano.

**Veredicto (2026-12-20): DESCARTADA como defecto del código.** El código lee
cada estado del remito de una sola manera y bien: `aud3BolsaDe78.mjs` casos A,
B y C en verde. Y la medición nueva (`scripts/pruebas-db/medirDanosAuditoria.mjs`)
siembra el estado dudoso de la #588 y comprueba que el sistema lo lee como dice
arriba: "1 PACK x78, recibido 0 + 1 suelta" da un faltante de 77. Parecía un
error porque la corrección a mano tocó remitos ya recibidos, pero lo que puede
estar mal son DATOS de producción que dejó esa corrección, no la lógica. Eso se
mide sin correr nada a mano: las dos consultas de arriba están en
`scripts/medir-danos-auditoria.mjs`, claves `S-01 remitos del 2210` (remitos
cerrados cuyo recibido no cierra con lo enviado, en unidades físicas) y
`S-01 tránsito del 2210 sin documento` (tránsito que ningún remito abierto
explica). Si dan cero casos, no quedó daño. Sin correr todavía.

### S-02 · El costo de la línea de venta lo pone el cliente

`lib/combos/ventaConsumo.js` congela `precioCosto` del renglón normal con lo que
manda el cliente; solo si no manda nada usa el costo del bulto ÷ factor. Un POS
viejo o la cola offline pueden escribir costos falsos, que llegan a ganancia y
CMV. Se mide con el detector que ya existe, `costo_multiplicado_por_pack`.

**Veredicto (2026-12-20): CONFIRMADA → AUD-56**, y peor de lo sospechado: un
`null`, o un producto que llega al carrito sin costo, congela 0 y no el de la
ficha. Que sin el campo sí use la ficha es una prueba normal en verde. El
detector citado no lo mide (busca costos MULTIPLICADOS); la medición es la
clave `AUD-56` del script.

### S-03 · Tránsito eterno hacia los locales que no confirman la recepción

Lo que va a un local con `noConfirmaRecepcion` queda "Enviada" (decisión del
2026-12-17): el tránsito del depósito no baja y el stock del local no sube.
Ningún chequeo de salud concilia el tránsito; solo el Valor del Stock
(`productosNoConciliados`). Solo lectura: SELECT l.id, l.nombre,
l."noConfirmaRecepcion", COUNT(DISTINCT t.id) AS transferencias,
MIN(t."fechaEnvio") AS desde, SUM(d.cantidad) AS unidades FROM "Transferencia" t
JOIN "TransferenciaDetalle" d ON d."transferenciaId" = t.id JOIN "Local" l ON
l.id = t."destinoId" WHERE t.estado IN ('Enviada', 'Recibiendo') GROUP BY l.id,
l.nombre, l."noConfirmaRecepcion" ORDER BY unidades DESC;

**Veredicto (2026-12-20): DESCARTADA.** Es el comportamiento decidido el
2026-12-17 y el sistema lo hace como se decidió: no hay un estado que el código
deje mal. Parecía un error porque el tránsito no baja nunca, pero eso es lo que
el local pidió al no confirmar, y el Valor del Stock lo muestra como no
conciliado. Lo que queda es saber CUÁNTO hay, y no se decide leyendo código: va
en la clave `S-03` de `scripts/medir-danos-auditoria.mjs`, renglón por renglón
y en unidades físicas, con su caso y sus casi-casos sembrados en
`medirDanosAuditoria.mjs` (hacia un local que confirma no cuenta; una ya
recibida no cuenta). La consulta de arriba sumaba `cantidad` sin la escala del
envío; la del script usa unidades físicas. Si el número es grande, es una
pregunta de negocio (cerrarlas a mano o cambiar la decisión), no un arreglo.

### S-04 · Más escrituras sin clave de idempotencia

Relevamiento: 248 rutas que escriben (`git ls-files --cached --others
--exclude-standard 'app/api/**/route.js'` filtrado por exportar
POST/PUT/PATCH/DELETE); 17 con clave (`git grep -l --untracked -iE
"idempotencyKey|clientTxnId|idempotenc" -- app/api`). Sin clave ni protección
por estado y sin prueba: `clientes/[id]/cuenta-corriente/ajustes` (misma forma
que AUD-23), y `compras-proveedor/crear`, `pos-transferencias/crear` y
`solicitar`, que crean documentos duplicados sin mover plata hasta otro paso.

**Veredicto (2026-12-20): CONFIRMADA → AUD-57 y AUD-58.** `compras-proveedor/crear`
duplica, y el que nace de una factura nace ENVIADO (AUD-57).
`pos-transferencias/crear` duplica, y dos borradores del mismo par solicitados
a la vez quedan los dos Solicitado (AUD-58). Descartado dentro de la misma
sospecha: solicitar el MISMO pedido dos veces (prueba normal en verde, el
segundo da 400) y `cuenta-corriente/ajustes`, que ya se cerró con AUD-23
(ajustes) y tiene su prueba.

### S-05 · consultar_anomalias_operativas a 90 días (AUD-51, sin reproducir)

En la base de prueba, con 151.245 movimientos en el período, 28.801 ventas del
período y 15.000 ProductoLocal, tarda 12,5 a 14 s (corrida dos veces); al doble
20 s, al cuádruple 37,6 s: lineal. No reproduce los 72,5 s de producción y la
prueba (`aud5RendimientoAnomalias.mjs`, tope 25 s, marcada `todo`) hoy pasa en
esta máquina. Ninguna consulta sola pasa de 0,6 s: el tiempo se reparte entre
30 detectores en serie, en una transacción REPEATABLE READ con una sola conexión
(`lib/anomalias/consultar.js:171`, tope 120 s, mayor que el del conector: cuando
el chat corta, el servidor sigue calculando con la conexión tomada). Lo más caro:
el motor del Valor del Stock por ubicación (0,7 a 1,1 s cada una, el WITH
RECURSIVE de las cadenas está bien planeado), `ventasDelPeriodo` (4,5 s sumados,
AUD-52) y leer las fichas 5 veces (1,1 s). No faltan índices en MovimientoStock
para lo que domina: usan (localId, dia) y (localId, productoLocalId, dia, id).
Las diferencias con producción pueden venir de más volumen, de la CPU del VPS
compartida con el POS, o de datos que no se sembraron (los negativos heredados,
más versiones de costo y precio). Solo lectura para recalibrar: SELECT
"creadoEn", "duracionMs", "ok", "estado", "argumentos" FROM "McpLlamada" WHERE
"herramienta" = 'consultar_anomalias_operativas' ORDER BY "creadoEn" DESC LIMIT
30; SELECT "localId", count(*) FROM "MovimientoStock" WHERE "dia" >=
current_date - 89 GROUP BY 1; SELECT "localId", count(*) FROM "ProductoLocal"
GROUP BY 1; y SELECT relname, n_live_tup,
pg_size_pretty(pg_total_relation_size(relid)) FROM pg_stat_user_tables WHERE
relname IN ('MovimientoStock', 'Venta', 'VentaDetalle', 'ProductoLocal',
'PrecioVentaVersion', 'CostoBaseVersion') ORDER BY 2 DESC;

**2026-12-20, después de AUD-52 y AUD-53.** Lo que crecía con la historia de
`Venta` —las consultas sobre todas las ventas del local y los recorridos de la
tabla entera— ya no está; en la base de prueba la llamada bajó de 20,8 a 18,5
s y lee cada venta 2 veces en lugar de 29 (detalle en AUD-53). AUD-51 sigue
abierto: la prueba de 25 s queda `todo` porque en desarrollo nunca se cruzó, y
lo que falta es saber dónde se va el tiempo EN PRODUCCIÓN. La consulta, de solo
lectura y sin correrla todavía: se toma una foto justo antes de una llamada
real a `consultar_anomalias_operativas` de 90 días, otra justo después, y se
restan. Las filas leídas dicen qué tabla se recorre; los bloques leídos de
disco contra los encontrados en memoria dicen si el tiempo es de disco o de
CPU; y la duración la da la fila de `McpLlamada` de esa llamada.

SELECT now() AS foto, s.relname AS tabla, s.seq_scan + coalesce(s.idx_scan, 0)
AS lecturas, s.seq_tup_read + coalesce(s.idx_tup_fetch, 0) AS filas_leidas,
io.heap_blks_read + coalesce(io.idx_blks_read, 0) AS bloques_de_disco,
io.heap_blks_hit + coalesce(io.idx_blks_hit, 0) AS bloques_en_memoria,
s.n_live_tup AS filas_vivas FROM pg_stat_user_tables s JOIN
pg_statio_user_tables io USING (relid) WHERE s.relname IN ('Venta',
'VentaDetalle', 'VentaPago', 'MovimientoStock', 'ProductoLocal', 'ProductoBase',
'StockLocal', 'Turno', 'CajaMovimiento', 'Transferencia', 'TransferenciaDetalle',
'CostoBaseVersion', 'CostoUbicacionVersion', 'PrecioVentaVersion') ORDER BY
s.relname;

Y la duración de esa llamada: SELECT "creadoEn", "duracionMs", "ok",
"estado", "argumentos" FROM "McpLlamada" WHERE "herramienta" =
'consultar_anomalias_operativas' ORDER BY "creadoEn" DESC LIMIT 1;

Las estadísticas se publican al terminar una transacción, pero cada conexión lo
hace como mucho una vez por segundo y, si la entrada está ocupada, lo difiere
hasta 10 s (corregido el 2026-12-20: antes decía "hasta un segundo", y por
eso falló el candado de AUD-53, ver allí). La segunda foto va por lo menos 15 s
después de que conteste. Y la resta es de todo el servidor, no solo de la
llamada: tomarla en un momento sin ventas, o repetirla dos veces y quedarse con
lo que coincide.

**Veredicto (2026-12-20): CONFIRMADA en su forma medible, y ya es AUD-51 (no
lleva id nuevo).** La duración está medida en producción después de AUD-52 y
AUD-53: unos 45 s para 90 días de toda la empresa. Qué parte es del motor del
Valor del Stock, con números de la base sembrada de AUD-53 (`AUD5_ESCALA=2`, 5
ubicaciones, 57.601 ventas y 265.106 movimientos del período), cronometrado
detector por detector y consulta por consulta:
- La llamada entera: 14,7 a 17,8 s.
- El motor solo (`valorDelPeriodo` de las cinco ubicaciones): 0,9 a 1,0 s cada
  una, 4,6 s en total, el 26 al 31 % de la llamada.
- El detector que lo dispara, `stock_movimiento_desproporcionado` (el motor,
  los movimientos valorizados y la comparación): 9,5 s de 17,8, el 53 %. Lo más
  caro adentro: el WITH RECURSIVE de las cadenas, 1,9 s por ubicación; los
  movimientos, 1,4 s; y otra lectura del período, 0,9 s.
- Lo que sigue: `costo_multiplicado_por_pack` 3,6 s, `stock_negativo` 1,5 s,
  los cobros de ventas 0,9 s, `transferencia_duplicada` 0,8 s, y el resto de
  los 30 detectores debajo de 0,5 s cada uno.
- Llevado en proporción a los 45 s de producción: el motor solo explica 12 a
  14 s, y el detector que lo usa, unos 24 s. Es proporción, no medición: en
  producción puede pesar distinto si sus datos tienen otra forma (más versiones
  de costo, más negativos heredados). La foto de arriba lo diría.

**2026-12-22, una lectura del período por ubicación (verificado en código y
medido).** Por cada ubicación, el motor leía el período del libro tres veces: las
cadenas con su suma de lo movido, el cierre de cada día y los efectos por origen.
Después el contexto de los detectores lo leía dos veces más: los orígenes
presentes y todos los movimientos. Eran cinco lecturas y ahora es una:
`valorDelPeriodo` lee todas las filas del período con `sqlMovimientosDeCategoria`
(opción `todos`, el origen resuelto) y saca de ahí, en `delLibroDelPeriodo`, qué
cadenas se movieron, el cierre de cada día y los efectos. `sqlStockDelLocal`
recibe esas cadenas (`conMovimiento`) en lugar de volver a sumarlas; la forma
vieja se queda para el Stock Diario. Las filas que mueven cantidad viajan en el
resultado bajo la clave `LIBRO_DEL_PERIODO` (un Symbol, así ninguna respuesta las
serializa) y `lib/anomalias/contexto.js` las reusa sin consultar.

Medido sobre la base sembrada de AUD-53 (`AUD5_ESCALA=2`, la misma antes y
después, `aud5RendimientoAnomalias.mjs`). Antes, `MovimientoStock` se leía
2.299.340 filas por llamada, 8,7 veces el período; ahora 1.238.892, 4,7 veces.
La espera de la base bajó de 10,7 s a 9,4 s, y el detector
`stock_movimiento_desproporcionado` pasó de 4,7 a 3,2-3,4 s de base. La llamada
entera dio 14,7 s antes y 14,5-14,6 s después, con repeticiones de 12,1 a 14,7 s
para el mismo código. En esta máquina la ganancia queda dentro del ruido. El
motor solo, cronometrado tres vueltas por versión, dio 3,7-3,9 s antes y
3,6-3,7 s después: trae en filas sueltas los mismos datos que antes traía
agregados. Lo que se ahorra es la relectura del contexto.

Lo que sigue leyendo el libro, y por qué no se reusó. El historial del detector
desproporcionado, 313 mil filas, necesita los días ANTERIORES al período
(`movimientoDiasDeHistorial`). El chequeo `stock_vs_libro`, 626 mil filas, recorre
la tabla entera dos veces. Ninguno de los dos se puede sacar de las filas del
período sin cambiar lo que informa.

Igualdad comprobada sobre la misma base, byte a byte: el resultado completo de
las anomalías de 90 días es idéntico, y también lo que devuelven las rutas del
Valor del Stock para las cinco ubicaciones, 24 MB en total (el resumen, los
productos con su valor, las transferencias y las páginas 1, 2 y última de cada
categoría de "¿Por qué cambió?").

El resultado interno del motor, el que no sale por ninguna ruta, cambió en un
solo lugar: el orden de las partes de un mismo día. El GROUP BY viejo agrupaba
por hash en las ubicaciones chicas, así que ese orden no era ninguno. Ahora va
por origen y dirección, el orden que daba cuando agrupaba ordenando. Con ese
orden normalizado, el resultado interno también da idéntico: no cambió un solo
centavo.

### S-06 · Transacciones largas y riesgosas

Enumerado con `git grep --untracked` de `$transaction(` sobre `app` y `lib` sin
tests: 177 llamadas en 141 archivos. No hay llamadas a IA ni `fetch` dentro de
un tx, y el único PrismaClient es `lib/prisma.js:9`. Las de riesgo: tope de 300 s
en `proveedores/listas/[id]/aplicar/route.js:396` y `:737` (y
`columna-de-precio`, `pasar-a-actualizar`, `pasar-a-controlar`); 120 s en
`productos/precios/apply/route.js:383` con un bucle de updates auditados (ver
AUD-54) y en `lib/stock/control/controlStockServer.js:118`, `:1157` y `:1302`;
30 minutos en `lib/mcp/reversionDePrueba.js:1011`; 60 s en
`productos/import/apply`, `recepcion/anular/[id]`, cambio de presentación,
unificación, edición de renglón, reprocesar macheo y persistencia de listas.

**Veredicto (2026-12-20): DESCARTADA.** Un tope es un techo, no una duración:
lo que importa es qué bloquean mientras corren. Prueba normal en verde
(`aud6Sospechas.mjs`, S-06): una transacción abierta que actualiza costo y
precio de la ficha y del producto del local, que es lo que hacen las listas y
los precios masivos, NO frena una venta de ese mismo producto (termina en
menos de 10 s con la transacción todavía abierta). La misma prueba trae su
contraprueba: retener la fila de `StockLocal` sí la frena. Las que tocan
`StockLocal` (el control de stock) tienen duraciones medidas cortas
(`docs/architecture/topes-de-transaccion.md`: finalizar 0,7 s contra un tope
de 120 s). Parecía un riesgo porque los topes son largos, pero lo que el POS
necesita no lo retienen.

### S-07 · Puntos: carreras chicas

La acreditación posterior a la venta no mira `anuladaEn`: si la venta se anula
entre el commit y la acreditación, quedan los puntos de una venta anulada.
`ajustarPuntosCorreccion` relee el saldo sin bloquear al cliente: una ventana de
una sentencia contra un canje simultáneo (no se pudo forzar). Y anular con un
canje simultáneo se rechaza con 409 `puntos_insuficientes_para_corregir` en vez
de descontar hasta 0 como dice la regla del 2026-12-06 (reintentar funciona).

**Veredicto (2026-12-20), en tres partes:**
- (a) Los puntos de una venta anulada antes de acreditarse: **DESCARTADA.** Desde
  AUD-42 hay tres capas: la anulación acredita lo pendiente en su paso 0 (y
  después lo revierte), el barrido de pendientes filtra `anuladaEn`, y
  `acreditarPuntosDeLaVenta` vuelve a mirarlo. Prueba normal en verde
  (`aud6Sospechas.mjs`, S-07): una venta con los puntos pendientes (un trigger
  hace fallar la acreditación), se anula, se corre el barrido, y el saldo queda
  en 0. Contraprueba: da rojo solo apagando las tres capas, así que cada una
  sola alcanza. Parecía un error porque la sospecha se escribió mirando el
  código de antes de AUD-42.
- (b) La ventana de una sentencia contra un canje: **CONFIRMADA → AUD-60.**
  Forzada con un trigger que frena el débito de la anulación: saldo −90.
- (c) El 409 en vez de recortar: **CONFIRMADA → AUD-61.**

### S-08 · El candado de anular comparte espacio de llaves con el del local

`pg_advisory_xact_lock(ventaId)` en anular y corregir usa el mismo espacio que
el candado del local: anular la venta #N frena las ventas del local N mientras
dura. Solo afecta ventas con id menor o igual al id de local más alto. Ya
anotado en `lib/semanaOperativa/semanaOperativaServer.js`.

**Veredicto (2026-12-20): CONFIRMADA → AUD-59.** Reproducida: retener la llave
con el id del local, que es lo que hace anular la venta de ese número, deja
esperando una venta del local. Corregida el 2026-12-21 (ver AUD-59).

### S-09 · Otras

`preciosBajoCosto` (`detectoresCostos.js:489`) hace una consulta por versión de
precio que corrige (N+1); con los datos sembrados no pesó.
`compras-proveedor/recibir/[id]` lee lo ya pagado desde el POS fuera de la
transacción; por código, un pago que se cruce choca contra el UNIQUE y falla, no
duplica (sin ejecutar). `carreraVentaCorte.mjs`, sección 7 (prueba existente),
dio rojo una vez corriendo junto con otras 14 (5 de 6 cortes) y verde 3 de 3
sola: posible inestabilidad por tiempos.

**Veredicto (2026-12-20), las tres DESCARTADAS:**
- `preciosBajoCosto`: es N+1, pero no es un problema de rendimiento. Cronometrado
  sobre la base sembrada de AUD-53, el detector entero tarda 0,3 s en 5
  consultas: no figura entre los que pesan (ver S-05).
- Recibir una compra pagada desde el POS: el sistema hace lo correcto. Prueba
  normal en verde, `scripts/pruebas-db/pagarDesdeElPos.mjs`, sección 10.ter. El
  diseño de la sospecha (que Finanzas pague en el medio) no puede ocurrir: la
  cuenta de una compra por cargar ya está saldada y Finanzas lo rechaza ("Esta
  cuenta ya está pagada."), y eso también lo afirma la prueba. La carrera que sí
  existe es recibir dos veces a la vez: los dos responden 200, pero el dinero
  pagado es exactamente el total, la caja tiene un solo movimiento y el stock
  sube una sola vez. Parecía un error porque lo ya pagado se lee fuera de la
  transacción. Pero adentro, el pedido se relee bloqueado con su estado
  (`app/api/compras-proveedor/recibir/[id]/route.js`, 927 a 932), la deuda se
  relee al crearse, y el pago inicial tiene su clave. Contraprueba: sin la
  relectura del estado, el stock sube dos veces (13 contra 12), y la plata la
  sigue frenando la clave del pago inicial.
- `carreraVentaCorte.mjs`, sección 7: el rojo era de la prueba, que exigía que
  el corte ganara siempre. Detrás había además un error real del cierre. Las dos
  cosas las cerró AUD-55 el 2026-12-19 (`d93489a3`, medido sobre 200 corridas).
  Recorrida otra vez el 2026-12-20: 10 de 10 en verde, de a dos en paralelo, 95
  afirmaciones cada una.

## Las pruebas que fallaban a veces (2026-12-21, rama `arreglo/pruebas-intermitentes`)

En CI dieron rojo y verde al relanzar, sin cambios de código,
`aud5RendimientoAnomalias` (dos veces, una después del arreglo de arriba) y
`aud5PoolEnTransaccion` (una vez). Y un despliegue dio un rojo que nadie
identificó.

**Cuántas eran — verificado en código.** Se recorrieron con `git grep
--untracked` los `scripts/pruebas-db/*.mjs` y los `*.test.mjs` buscando
`setTimeout`, `Date.now`, `performance.now`, `pg_sleep`, `pg_stat_*`,
`Promise.race` con reloj y topes en milisegundos. Después se leyó cada
aparición. Dependían del reloj, de la velocidad de la máquina o de
estadísticas de Postgres 26 pruebas de base y 5 unitarias.

- Las de base: `aud5PoolEnTransaccion`, `aud5RendimientoAnomalias`,
  `carreraVentaCorte`, `semanaOperativa`, `libroStock`,
  `recuperacionLibroStock`, `recuperacionLibroCostos`, `libroCostos`,
  `migracionCajaPorOperador`, `aud6Sospechas`, `cobrosOffline`,
  `confirmarRecepcionEnLote`, `cierreDirectoAtomico`, `verificacionEfectivo`,
  `verificacionEfectivoAcciones`, `diagnosticoDelSistema`,
  `corregirCodigosEnLote`, `mcpAnomaliasOperativas`, `mcpAnomaliasFinanzas`,
  `autorizacionAzulChatSimultanea`, `ajusteStockTrazable`,
  `mcpUnificarProductos`, `aud2CambioDeEscalaConVenta`, `stockDiario`,
  `mcpStockLimitesYControl` y `topesDeTransaccion`.
- Las unitarias: `entradaEscritorio`, `celularRediseno`, `lecturasEnCurso`,
  `operadorSesionTrasCierre` y `sesionCuentaSinVencimiento`.

**Qué fallaba en cada una — medido.** Se corrió el código de `fa31ddeb` 5 veces
por prueba, las 26 a la vez, cada una en su base fresca, con un proceso
quemando CPU por núcleo más uno y un disco con escrituras sincrónicas.

- `aud5RendimientoAnomalias`: 3 rojas de 5. Ya no era el número de filas: la
  espera a que "no quede ningún otro cliente en la base" vencía a los 30 s
  ("quedan N conexiones abiertas"). El arreglo del 2026-12-20 movió el reloj de
  lugar, no lo sacó.
- `aud5PoolEnTransaccion`: 2 de 5. AUD-54, "veinte a la vez sin fallas": ventas
  y recepciones con 500 porque el pool de 5 con `pool_timeout` de 3 s vence
  cuando la máquina va lenta.
- `confirmarRecepcionEnLote`: 5 de 5, en "300 masivo: aplicar en menos de 10
  s" y siguientes.
- `corregirCodigosEnLote`: 2 de 5, en "50: aplicar por el MCP entra en el tope
  (15000 ms)".
- `topesDeTransaccion`: 4 de 5, en "ninguna transacción pasa de la mitad de su
  tope", con milisegundos de reloj.
- `libroCostos`: 5 de 5. "Con una transacción reteniendo ProductoBase, migrate
  deploy falla: P3018 y 55P03": el `pg_sleep` de la retención terminaba antes
  de que el deploy llegara al candado, así que el deploy pasaba.
- `recuperacionLibroCostos`: 2 de 5, y `recuperacionLibroStock`: 1 de 5. Lo
  mismo: la retención con `pg_sleep` vencía antes.
- `migracionCajaPorOperador`: 2 de 5, en "y falla rápido: 21,4 s / 28,5 s, con
  la otra sesión reteniendo 30 s".
- `libroStock`: 1 de 5, en "el reloj del segundo es el de cuando CONSIGUIÓ la
  fila": 1.552 ms de separación contra un mínimo fijo.
- Las otras 15 de base: 5 de 5 en verde. Igual dependían del reloj, con pausas
  fijas de 20 a 600 ms "para que la otra llegue", topes de 2 a 20 s, `pg_sleep`
  o el día calculado al arrancar.
- Las 5 unitarias: 30 de 30 en verde bajo carga. No se reprodujeron. Tenían
  márgenes de reloj y se cambiaron igual.

**El rojo sin identificar del despliegue — inferido.** El corredor de la suite
de base mostraba solo las últimas 25 líneas de la salida de una prueba que
falla. En las pruebas largas, la afirmación que falló queda mucho más arriba.
Ahora el corredor muestra primero "Lo que falló:" con cada afirmación roja
(`scripts/test/corridaDeBase.mjs`, `474ab264`). No se puede saber cuál fue
aquel rojo.

**Cómo miden ahora — verificado en código.** Con el mismo límite que antes:

- Filas leídas (AUD-52/53): los contadores de la transacción en curso
  (`pg_stat_xact_user_tables`), con la siembra de semilla fija. No se usan las
  estadísticas publicadas.
- Conexiones del pool (AUD-54): la prueba toma las conexiones —las cinco, con
  una barrera, o cuatro de las cinco— y la operación tiene que arreglarse con
  la que le queda. Las rondas de 20 y 40 a la vez se siguen imprimiendo, pero
  no se afirman.
- Sentencias y filas de una operación: un pasamanos TCP del protocolo de
  Postgres, `scripts/pruebas-db/lib/contadorDeConsultas.mjs`. Lo usan la
  confirmación en lote y los topes.
- Cuántas veces corre una función de la app: la cobertura precisa de V8,
  `lib/contadorDeLlamadas.mjs`.
- Carreras y candados: se espera a que la operación quede parada en `pg_locks`
  o termine. Las retenciones son sesiones que se sueltan a mano,
  `lib/sesionRetenida.mjs`.
- Lo que la app escribe afuera de la llamada: se espera a que el cliente quede
  quieto, `lib/clienteSeguido.mjs`.
- `stockDiario` G: estadísticas de todas las filas y sin autovacuum. El plan y
  las filas leídas salen iguales en cada corrida (9.051 / 2.501 / 1.012.500 /
  50 / 1.179.051).

Cada una dio rojo contra una mutación del código que defiende: a mano, o por
los casos de `contrapruebasRevision`.

**Las carreras libres, que no tenían reloj — medido y verificado en código.**
En las 50 vueltas, `aud6Sospechas` dio rojo en la vuelta 8 sin ningún reloj de
por medio. Pasaba en "canje y anulación lanzados juntos". El canje perdió con
400 "Saldo de puntos insuficiente.", y la prueba solo aceptaba el 409. Pasa
cuando la anulación confirma antes de la consulta previa de
`pos-ventas/crear` (línea ~1110), en vez de entre esa y la de adentro de la
transacción. Se revisaron las 104 carreras con `Promise.all` de
`scripts/pruebas-db`, y tenían la misma forma cuatro más:

- `cierreDirectoAtomico`, doble cierre, y `carreraVentaCorte`, retiro contra
  cierre. `turnos/cerrar` invalida la sesión de PIN del operador adentro de su
  transacción (`invalidarSesionDeOperador`). Así, el pedido que llega después
  rebota con 428 antes de mirar la caja. Ahora se acepta el 428 solo cuando
  ganó el cierre, y se afirma sin carrera: cerrar otra vez, y un retiro con la
  caja ya cerrada.
- `pedidosEnviarCancelar` 14b y 15d le exigían a la máquina que un lado ganara
  al menos una vez, en 10 y en 20 vueltas. Ahora se fuerzan. La transacción de
  `enviar` espera en una compuerta después de su lectura de afuera, y ahí el
  local suma o el depósito cancela.

Y había un tercer tipo, que también apareció en las 50 vueltas: exigirle a la
máquina que una carrera libre cayera de cierto lado al menos una vez. Pasaba
en `cierreDirectoAtomico` 6, con "hubo ventas que entraron y ventas
rechazadas", que dio rojo en la vuelta 39. También en `carreraVentaCorte` 7,
con "hubo ventas que entraron", y en la 8c de `pedidosEnviarCancelar`, que
pedía al menos dos repetidos de la ruta vieja en 25 carreras libres. Las
rondas libres ahora solo informan cómo cayeron, y lo que se exigía se fuerza:

- Con el turno retenido, la venta que pidió la fila antes que el cierre
  entra, y la que la pidió después sale con `TURNO_CERRADO`. Son dos cajas, y
  la primera versión, en una sola, también estaba mal forzada. Ahí la venta de
  después esperaba el candado del local, no la fila. Cuando la de antes
  terminaba, los dos se liberaban juntos, y Postgres no le hace cola a quien
  todavía no espera la fila. En la vuelta 35 de 50 la venta tomó la fila
  antes de que el cierre despertara, y entró (200 200 200). El resultado era
  coherente: el cierre la contó.
- Con la tabla de líneas retenida contra escrituras, la ruta vieja repite 24
  de 25 siempre.

Contraprueba de las forzadas y de los 428: sin la relectura de las líneas, sin
mirar si el pedido está cancelado o sin invalidar la sesión, dan rojo. Las
cinco quedaron con 50 vueltas aparte, con la versión nueva.

No es un error de plata, pero queda anotado: el mismo rechazo sale con dos
códigos según el orden. Un canje sin saldo da 400 o 409. Una operación contra
una caja que se acaba de cerrar da 428 ("poné el PIN") o 409 ("ya se cerró").

Y una contraprueba con la misma forma, que dio rojo en CI sobre `792e84ff`:
TT-3 (`contrapruebasRevision`, el índice de códigos armado por vínculo). Con
el defecto puesto, cuántas tandas de `corregirCodigosEnLote` aplicaban antes
de vencer el tope lo decidía la máquina. En CI ya vencía la de 1 y la suite
se cortaba con 2 afirmaciones, debajo del piso de 3: "la suite no llegó a
correr". Ahora la cuenta del índice al previsualizar, que no tiene tope, se
afirma antes de aplicar. TT-3 espera ese rojo, con piso 2. Tres corridas con
ocho quemadores, junto con CL-1, que usa la misma suite: las tres en rojo
donde debían.

**`aud5PoolEnTransaccion` volvió a dar rojo el 2026-12-27.** Verificado en el
log de Actions (trabajo 161334878918, sobre `a09c5f79`): falló solo el punto 1,
"abrió 2", con los otros cuatro en verde. Ese punto contaba en
`pg_stat_activity` las conexiones que quedaban abiertas después de una
transacción, como si fueran las que había necesitado a la vez. No lo son: el
pool de Prisma (mobc) devuelve cada conexión en una tarea aparte, y si con la
máquina cargada se pide otra antes de que la anterior haya vuelto, abre una
segunda que nadie necesitaba. No había falla en el sistema. El punto se sacó:
lo que quería probar lo afirman el 2 y el 3, que toman ellos las conexiones en
vez de contar las que abrió el pool. No se le agregaron reintentos ni se la
pasó a las que corren solas, que taparían un rojo de verdad.

Al hacer la contraprueba, el punto 3 quedó en verde con el código roto. Medido:
las cuatro recepciones tardaban 15 s y perdían su "antes", y la prueba contaba
cero. La cuenta pedía un id numérico y la entrada de la Bitácora lo lleva como
texto (`pickId`). Corregida la cuenta, el 3 da rojo. Por lo mismo, los "ninguna
entrada perdió su antes" medidos con ella (los de AUD-54 del 2026-12-20) no
probaban nada para el código de antes del arreglo.

**Lo que se vio de paso.**

- Con la máquina diez veces sobrecargada (las 26 a la vez y los quemadores),
  la app misma vence sus topes de transacción reales: la confirmación de 300
  renglones a los 30 s, la corrección de 100 códigos a los 15 s y los costos
  masivos a los 120 s. Las pruebas rehechas siguen exigiendo que apliquen.
  Esto no es un error: ese tope es el de producción, y sobre una máquina así
  vence igual.
- Un `timeout` de una transacción interactiva de Prisma no cancela una
  sentencia que está esperando un candado: la transacción queda abierta en
  Postgres hasta que la sentencia termina. Prisma sí la cancela cuando la
  función de la transacción falla. Por eso las carreras forzadas se sueltan a
  mano y no por vencimiento.
- `pg_stat_xact_user_tables` cuenta las filas leídas de forma distinta entre
  corridas iguales. Por eso las lecturas no entran en la cuenta de los topes.
  Las sentencias y las filas devueltas sí salen idénticas.
- Quedan unas 70 esperas con el tope por defecto de 30 s de
  `carreraForzada.mjs`. No son mediciones: si se cumplen, la prueba falla
  diciendo qué no llegó, en vez de colgarse.

## Lo verificado que está bien defendido

Misma venta confirmada dos veces, cola offline con voucher incluida
(`ventaDuplicada`, `cobroIdempotente`, `cobrosOffline`); transferencia enviada
dos veces (`ventaDuplicada` 14 y 15) y recibida dos veces
(`recepcionTransferencias`, "Carrera"); recepción de compra desde dos
dispositivos (`recepcionCompras` 11, FOR UPDATE sobre el pedido); dos cajas
descontando el mismo producto (FOR UPDATE en `crear` y `aplicarDeltaStock` por
delta; `ajusteStockTrazable` B); dos anulaciones simultáneas de la misma venta,
del mismo pago a proveedor y del mismo gasto con su pago
(`aud2AnulacionesSimultaneas.mjs`, nueva); anulación con canje simultáneo sin
saldo negativo (`aud2PuntosAnulacionYCanje.mjs`, nueva); la bolsa de 78 con la
ficha de hoy, de la venta a Pago a depósito (`aud3BolsaDe78.mjs`, caso A);
`confirmar-recepcion` y `pos-ventas/crear` escriben stock, plata y fiado en una
sola transacción (el único escape eran los puntos, AUD-42, corregido el
2026-12-20); recepción de compras
con deuda y pago inicial en la misma transacción; pagos a proveedor rechazan otra
ubicación con 403. Por lectura de código y sin ejecutar: cancelar dos veces la
misma transferencia (barrera `updateMany` a Cancelando) y anular dos veces la
misma recepción.

Lo que no se revisó a fondo: kg ↔ g y el motor del Valor del Stock más allá del
tránsito (los cubren sus candados de `lib/stock/libro` y `libroCostos`).

## Preguntas de negocio

1. AUD-41: cuando un local recibe con faltante una venta interna fiada, ¿la
   cuenta corriente del local tiene que bajar lo mismo que baja la venta? Hoy la
   venta baja y la deuda no. Si sí, el arreglo es compensar el débito en la
   misma transacción de la recepción, como ya hace la corrección desde Reportes.
   **Contestada el 2026-12-18: sí.** La cuenta corriente baja exactamente lo
   mismo que baja la venta; cada local paga solo la mercadería que le llegó.
