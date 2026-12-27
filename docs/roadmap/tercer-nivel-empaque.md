# El tercer nivel de empaque: diez tandas, en orden

Relevado el 2026-11-01 leyendo el repo, sin datos de producción (sesión de
nube). El diseño de negocio lo decidió Emanuel; las decisiones técnicas están
marcadas como tales. Cada afirmación lleva su etiqueta: **[verificado en
código]**, **[decidido]** o **[inferido]**.

## El problema

Hoy un producto tiene un solo escalón entre el bulto y la unidad: `factor_pack`
en `ProductoBase` **[verificado en código]**. Hay productos con tres:

- Cigarrillos: cartón (10 atados) → atado (20 cigarrillos) → cigarrillo suelto.
  El local vende el atado Y el suelto del mismo producto.
- Café: pack de 10 cajas → caja de 10 unidades → unidad suelta. Si el depósito
  manda por pack, al local le llega el precio de la caja y no lo puede vender
  suelto.

Hoy esos productos se arman a mano, y quedan mal (ej. "Camel yellow 20" en Mini
unidas). Cuántos son no se pudo contar: hace falta la base de producción, y
"armado a mano" no tiene una firma en los datos. Sale en la tanda 10.

## El diseño **[decidido]**

1. El stock se cuenta por dentro en el escalón más chico. Vender un atado
   descuenta 20, un suelto 1; un cartón que llega suma 200.
2. En pantalla nunca se muestra el escalón más chico pelado: "1 cartón" en el
   depósito, "10 atados" en el local, y si se abrió uno "9 atados y 15 sueltos".
3. Todos los productos tienen el dato opcional **sueltos por unidad**. Vacío =
   el producto funciona exactamente como hoy. Solo se completa en los de tres
   niveles.
4. **Los rótulos no son genéricos** (corrección de Emanuel al relevamiento):
   junto a `sueltos_por_unidad`, el producto lleva un **nombre opcional de la
   unidad** ("atado", "caja"), que se carga en la ficha al completar el dato. El
   escalón de abajo se rotula siempre **"sueltos"**. Si el nombre está vacío, la
   unidad se rotula **"unidades"**. El bulto conserva el nombre que ya tiene.
5. Cada escalón tiene su propio precio de venta por ubicación. El suelto NO es
   la unidad dividida: se carga aparte.
6. El costo se reparte hacia abajo solo: el local recibe el costo correcto del
   atado y del suelto (costo de la unidad ÷ sueltos por unidad).
7. En el POS del local el cajero elige si vende la unidad o el suelto, y el
   stock baja lo que corresponde. El depósito sigue vendiendo bulto y unidad
   **[decisión técnica]**.

## Lo que ya está a favor **[verificado en código]**

`StockLocal.cantidad` ya está siempre en el escalón más chico que existe hoy, la
unidad —lo dice `lib/pos-ventas/consumoStock.js`—, salvo la pieza de fiambre en
el depósito. El tercer nivel es el mismo invariante con un escalón más abajo:
cuando un producto tenga sueltos, la columna pasa a contar sueltos.

## La regla de orden, que es la que impide cobrar en una escala y descontar en otra

**El campo no se puede cargar hasta la tanda 9.** Hasta entonces la unidad vale
1 suelto en todos los productos, así que cada tanda intermedia es inerte: cambia
el camino del número, no el número. Ninguna tanda puede dejar la venta cobrando
en una escala y descontando en otra, porque el escalón nuevo no existe para
ningún producto hasta que todos los caminos lo conocen.

El candado que lo vigila es la atadura de `lib/precios/escalaDeVenta.test.mjs`:
exige que, mientras no haya venta suelta, una unidad valga exactamente un
suelto. La tanda 4 lo reescribe a sabiendas cuando la venta suelta exista.

## Las dos trampas

**1. La cantidad guardada en ventas y transferencias viejas está en la escala de
entonces.** `VentaDetalle.cantidadStock` y la cantidad de `TransferenciaDetalle`
se escribieron en unidades. Si después se carga "20 sueltos por unidad", anular
una venta vieja devolvería 1 donde tiene que devolver 20, y una transferencia en
tránsito acreditaría la vigésima parte. Por eso ventas y transferencias guardan
**N congelado**: los sueltos por unidad del momento, igual que hoy se congela el
factor (`factorPresentacion`, `valorizacionFactorPack`). Anular, corregir,
editar, revertir, cancelar y recibir leen ese N y no el de la ficha viva.

**2. Al cargar el dato en un producto con stock, el stock existente se
multiplica.** En la misma transacción en que la ficha guarda
`sueltos_por_unidad`, cada `StockLocal` del producto multiplica `cantidad`,
`enTransito`, `stockMin` y `stockMax` por N, y queda la constancia en
`ReinterpretacionDeStock`. Sin eso, "10 atados" pasarían a leerse como "10
sueltos". Mientras haya transferencias en tránsito o conteos de control abiertos
de ese producto, el dato no se deja cambiar.

## Las tandas

### 1 · El embudo — sin migración — HECHA

Una sola función, `unidadesDeStockPorEscalon` en `lib/conversiones/stock.js`,
contesta cuántas unidades de stock son un bulto, una unidad y un suelto. Pasan
por ella `cantidadParaStockNormal`, `toUnidades`/`fromUnidades` y
`costoPorUnidadFisica`. El suelto vale 1 (`SUELTOS_POR_UNIDAD_SIN_DATO`) y el
resultado es idéntico al de antes. La atadura de las 32 combinaciones se
extendió con el escalón suelto y tiene contraprueba.

### 2 · Las columnas — LLEVA MIGRACIÓN — HECHA

Migración `20261103230000_tercer_nivel_empaque`, anotada en
`docs/deploy/MIGRACIONES-SIN-APLICAR.md` (no aditiva para el clasificador por
sus dos bloques `DO`).

- `ProductoBase.sueltos_por_unidad` (entero, nulo, CHECK mayor que 1) y
  `ProductoBase.nombre_unidad` (texto, nulo, CHECK no vacío).
- `ProductoLocal.precio_venta_suelto` (nulo, CHECK mayor que cero).
- `sueltosPorUnidadCongelado` en `VentaDetalle` y en `TransferenciaDetalle`
  (nulo = 1, CHECK mayor que 1).
- **Solo `sueltos_por_unidad` reinterpreta**: `nombre_unidad` es un rótulo y no
  cambia ninguna cantidad ni costo, así que ningún libro lo mira
  **[decisión técnica]**. Entra en el trigger de reinterpretación del libro de
  stock, en `CAMPOS_QUE_REINTERPRETAN` de `libroStock.js`, en
  `CAMPOS_DE_ESCALA_BASE` de `valorDelStock.js` y, para que esa última no mire
  un dato que nunca llega, en la captura del libro de costos: columna
  `CostoBaseVersion.sueltosPorUnidad` y `CAMPOS_BASE` de `lib/libros/libroCostos.js`.
- Los triggers de los dos libros se recrean solo si ya existen; la migración no
  activa nada. `libro_costo_activar()` queda como estaba: crea el trigger con la
  lista vieja, pero en una base que aplica todas las migraciones en orden esta
  migración corre después de la activación y lo recrea.
- **El embudo sigue sin leer la columna** (`SUELTOS_POR_UNIDAD_SIN_DATO = 1`).
  Empieza a leerla la tanda que la necesite, con la venta, las entradas y las
  pantallas ya preparadas; leerla antes sería abrir la puerta que la regla de
  orden cierra.
- Pendiente para la tanda 3: un candado que vea que un cambio de
  `sueltosPorUnidad` entre versiones se trata como cambio de escala. Hoy no se
  puede observar, porque el embudo devuelve 1 de los dos lados.

### 3 · El costo hacia abajo — sin migración — HECHA

- **Una sola definición:** `costoDelSuelto` en `lib/conversiones/stock.js`, el
  costo de la unidad dividido los sueltos por unidad. `costoPorUnidadFisica` la
  usa después de llevar el bulto a la unidad, en pack y en productos por unidad;
  el kilo y la pieza no se reparten.
- **El embudo lee los sueltos solo si el que pregunta se los pasa.** El costo se
  los pasa (desde la ficha, `sueltos_por_unidad`, o desde la versión del libro,
  `sueltosPorUnidad`). La venta y el stock todavía no: para ellos la unidad sigue
  valiendo 1 aunque la columna tuviera un número, y así sigue cerrada la puerta
  de cobrar en una escala y descontar en otra hasta las tandas 4 y 5.
- **`fronteraCosto` no se tocó porque no convierte escala**
  **[verificado en código]**: compara dos costos que ya le llegan en la misma.
- **La valuación del stock no divide por su cuenta**
  **[verificado en código]**: `costoDeLasVersiones` le pasa la versión a
  `costoPorUnidadFisica`, que desde la tanda 2 trae `sueltosPorUnidad`.
- Candados: el costo del cigarrillo × 20 cierra con el atado y × 200 con el
  cartón; 10 atados y 200 sueltos valen lo mismo, y en la cadena el período abre
  y cierra con la misma plata, sin revalorización.
- **Defecto que la tanda 9 TIENE QUE RESOLVER [verificado ejecutando]:** el
  costo de un día es el vigente a sus 00:00, así que el DÍA en que se carga el
  dato cierra con los sueltos valorizados al costo del atado (200 × $1.200 =
  $240.000 por $12.000 de mercadería). **No es una divergencia aceptada**
  (corrección de Emanuel, 2026-11-03): al cargar el dato, el costo vigente de ese
  día tiene que quedar en la escala nueva. El candado de
  `valorDelStock.test.mjs` exige el valor correcto ($12.000 los dos días) y está
  marcado `todo` hasta la tanda 9, que lo tiene que poner en verde y sacarle la
  marca.
- **Para la tanda 6 [verificado en código]:** el control de stock valoriza la
  diferencia de un conteo con `costoPorUnidadFisica`, pero su `SELECT_BASE`
  (`lib/stock/control/controlStockServer.js`) no trae `sueltos_por_unidad`.
  Hay que agregarlo cuando el conteo pase a cargarse en sueltos.

### 4 · La venta en el servidor — sin migración — HECHA

- **El descuento:** `cantidadParaStockNormal` le pasa al embudo los sueltos del
  `baseStock` (que ahora traen los dos mapas de productos). BULTO descuenta
  factor × N, UNIDAD descuenta N y el modo nuevo `SUELTO` descuenta 1. El kilo
  no tiene sueltos.
- **El cobro del suelto lo pone el servidor**, como en los servicios:
  `lib/pos-ventas/lineaSuelta.js` (`resolverLineaSuelta`) decide quién puede
  vender suelto y pisa el precio con `precio_venta_suelto` (con la lista del
  cliente aplicada como en `buscar-producto`) y el costo con el del suelto
  (`costoPorUnidadFisica` → `costoDelSuelto`). Rechaza con código y mensaje: en
  el depósito, sin `sueltos_por_unidad`, sin precio de suelto en la ubicación, y
  en kilo, combo o servicio. Las ofertas no se aplican a una línea suelta (son
  un precio por unidad): motivo `SUELTO` en el motor.
- **El N congelado:** `planConsumoVenta` lo devuelve junto a `cantidadStock`, y
  `crear` y `corregir` lo guardan en `VentaDetalle.sueltosPorUnidadCongelado`.
- **La vuelta del stock:** `cantidadDeStockEnLaEscalaDeHoy` (en el embudo)
  convierte del N de la venta al de hoy. La usan `deltaDeDevolucion` (anular y
  cancelar transferencia) y `reconstruirConsumoOriginal` (corregir, editar,
  revisar). Ventas viejas sin N congelado = 1. Lo que no congela el N —anular una
  recepción y deshacer un puesto en cero— lo saca de `ReinterpretacionDeStock`
  con `lib/stock/libro/sueltosDeEntonces.js` (2026-12-27).
- `buscar-producto` del POS devuelve `sueltosPorUnidad`, `precioVentaSuelto` y
  `precioCostoSuelto`, con la misma pieza que cobra. Null en todo producto hoy.
- `detectarEscalaContradictoria` conoce el suelto (costo de unidad en línea
  suelta y al revés). Sigue sin estar enganchada en ningún lado, como antes.
- La atadura de `escalaDeVenta.test.mjs` recorre las 32 combinaciones con N = 1
  y con N = 20, en las tres escalas, con cinco contrapruebas.

**Lo que esta tanda deja para otras [verificado en código]:**

- **Tanda 5:** los combos. `VentaDetalleComponente` no tiene N congelado y su
  consumo vuelve sin convertir; `ComboComponente.cantidad` está en unidades de
  stock y hay que decidir qué significa con sueltos. También la venta interna
  (`mapearVentaATransferencia`) y la transferencia que genera: su cantidad ya
  sale con N, pero `TransferenciaDetalle.sueltosPorUnidadCongelado` todavía no
  se escribe.
- **Tanda 7:** la copia de `stock_locales/buscar-producto` no trae el suelto. Y
  el `stock` que devuelve `buscar-producto` está en la escala de StockLocal
  (sueltos, cuando haya), así que el carrito tiene que mostrarlo en unidades y
  sueltos. `lib/reportes-ventas/modoLineaDeposito.js` deduce el modo de una
  línea del depósito comparando contra el factor sin N.
- **Tanda 8:** el editor de corrección del depósito (`lineaModoDeposito.js`)
  calcula su vista previa sin N; el servidor recalcula con N, así que lo que se
  guarda está bien. Los códigos de rechazo del suelto no están en
  `CODIGO_RECHAZO_VENTA`: la cola offline los trata como un rechazo genérico.
- **Consumo del personal:** no admite SUELTO (lo frena con mensaje).
  `ConsumoPersonalLinea` no tiene N congelado; hoy nada revierte un consumo, pero
  si algo llega a revertirlo, necesita la columna.
- **En la corrección, el precio del suelto es el del editor**, como en toda
  línea corregida: la corrección no resuelve la lista del cliente. El costo sí lo
  pone el servidor. Es la misma deuda que la Gravedad 1 de
  `docs/roadmap/el-precio-que-se-cobra.md`.
- **Deuda de la regla 1, anotada y no tocada:** `cargarMapsProductos`
  (`correccionCompletaServer.js`) es una copia de `cargarMapasDeProductos` con
  su propio select; en esta tanda hubo que sumar `sueltos_por_unidad` en los
  dos.

### 5 · Las entradas de mercadería — sin migración — HECHA

**Lo que quedó sin verificar en la tanda 4, verificado:** una venta suelta de
punta a punta por las rutas reales, en `scripts/pruebas-db/tercerNivelEmpaque.mjs`
(base descartable, que el CI corre): 1 suelto descuenta 1 y cobra el precio del
servidor, 1 atado descuenta 20, 1 cartón en el depósito descuenta 200, el
suelto se rechaza en el depósito, y anular las tres vuelve el stock exacto.

**La regla de las transferencias [decisión técnica]:**
`TransferenciaDetalle.cantidad` sigue contando bultos o UNIDADES (atados): una
unidad es la misma con cualquier N. Las unidades de stock son esa cantidad ×
factor (si es bulto) × el N CONGELADO en la línea; vacío = 1, que es lo que vale
toda transferencia vieja. La tanda 9 no deja cambiar N con transferencias en
tránsito, así que el N congelado es siempre el de hoy.

- **Envío:** `toUnidades` acepta `sueltosPorUnidad`. `crearTransferencia` lo usa
  (el del llamador si lo dice, si no el de la ficha) y lo congela en
  `sueltosPorUnidadCongelado`. `pos-transferencias/enviar` valida el stock con
  él. Una línea que no sea BULTO o UNIDAD se rechaza antes de escribir: el
  depósito no manda sueltos (el enum de la columna ya lo impedía).
- **Recepción y cancelación:** `milesimasFisicas` multiplica el total entero por
  N. Le llega por `detalleParaValidar` (confirmar, guardar, revisar) y por
  `fisicasEnviadasDe(d, { sueltosPorUnidad })` (cancelar). Sin la opción,
  `fisicasEnviadasDe` sigue contando atados, que es lo que muestra la pantalla.
  La línea agregada en recepción (`linea-recepcion`) congela el N de la ficha.
- **Venta interna:** viaja en UNIDADES con su N cuando la cantidad física es
  múltiplo entero de N (lo normal: el depósito vende bultos y unidades); si no
  —un combo con sueltos sueltos—, en unidades de stock con N vacío. Las dos
  mueven exactamente lo que la venta descontó. El snapshot de presentación
  cuenta bultos y unidades y se compara × N. `snapshotDePresentacion` no
  cambió: no conoce la escala física.
- **Corrección económica de la venta interna:** recibe factor × N y congela el N
  en las líneas que reescribe, para que anularlas después convierta bien.
- **Compra:** lo que entra se cuenta en unidades —la hoja, el papel y el control
  de escala hablan en unidades— y se multiplica por N recién después de ese
  control. `stockIngresado` queda en unidades de stock; nada lo revierte.
- **Combos:** el costo de un componente es el del suelto (`costoDelSuelto`).
- **Pedidos sugeridos:** el faltante (en unidades de stock) se lleva a bultos o
  unidades por el embudo.

**Verificado:** la misma comparación de siempre, ahora con `milesimasFisicas`,
`validarDetalleRecepcion` y el costo de los componentes, da 108.480 casos y cero
diferencias. El candado de base cubre también la transferencia: 1 cartón suma
200 al confirmar y devuelve 200 al cancelar, 1 atado son 20, y una línea sin N
se lee × 1. Sacarle el N a `detalleParaValidar` pone siete afirmaciones en rojo.

**Sin verificar contra la base:** el ingreso de una COMPRA de un producto con
sueltos (la multiplicación está cubierta por el embudo y la ruta corre igual
que antes sin sueltos, `recepcionCompras.mjs` en verde) y los pedidos
sugeridos con sueltos.

**Lo que la tanda 9 tiene que hacer por esto [verificado en código]:**

- `ComboComponente.cantidad` está en unidades de stock: al cargar N, los
  componentes de ese producto se multiplican por N junto con el stock, o los
  combos pasarían a llevar 1 cigarrillo donde llevaban 1 atado.
- `VentaDetalleComponente` no tiene N congelado: anular un combo vendido antes
  de cargar N devolvería sin convertir. Lleva la columna en la migración de la
  tanda 9.
- `PedidoProveedorDetalle.stockIngresado` no tiene N congelado. Hoy nada lo lee
  para revertir; si algo empieza a hacerlo, necesita la columna.

### 6 · La carga manual — sin migración — HECHA

**Lo que quedó sin verificar en la tanda 5, verificado** en el mismo candado de
base (`tercerNivelEmpaque.mjs`, secciones C y D): recibir una compra de 1 cartón
suma 200 al depósito, y los pedidos sugeridos con 400 sueltos de faltante piden
2 cartones (sin sueltos serían 40).

- **Una sola pieza:** `cantidadDeStockDeUnaCarga` en el embudo. Acepta
  `cantidad` (unidades de stock, como siempre: pasa tal cual) o `unidades` +
  `sueltos` (solo un producto con sueltos; "9 atados y 15 sueltos" = 195).
  Rechaza con mensaje la forma nueva sin sueltos, las dos formas juntas y lo que
  no sea entero. `interpretarLimiteDeUnaCarga` (`lib/stock/limites.js`) hace lo
  mismo para un límite que llega como `{ unidades, sueltos }`.
- **La usan:** el ajuste (`stock_locales/ajustar`, modo ajuste y modo límites),
  la ruta duplicada `stock_locales/limites` y el conteo del control
  (`control/conteos` → `fijarTotal`).
- **El control trae `sueltos_por_unidad`** en su `SELECT_BASE` (el hallazgo de
  la tanda 3): la diferencia de un conteo se valoriza al costo del suelto.
- **La importación no se tocó [verificado en código]:** solo crea productos con
  stock en cero, no carga ninguna cantidad. Tampoco puede cargar el dato antes de
  la tanda 9: no mapea `sueltos_por_unidad`.
- Candado de base (secciones E y F): ajustar "9 atados y 15 sueltos" deja 195;
  los límites se guardan en sueltos; contar "9 atados y 15 sueltos" sobre 200 da
  5 de diferencia a $60 = $300. Contraprueba: el mismo pack sin sueltos rechaza
  la forma nueva, acepta la cantidad de siempre, y su diferencia vale $1.200 por
  unidad. Sacar la columna del `SELECT_BASE` del control pone el candado en rojo.

**Lo que la tanda 2 había roto y nadie vio [verificado ejecutando]:**
`scripts/pruebas-db/controlStock.mjs` arma su base con una lista de migraciones
elegida a mano que terminaba el 29/10. Desde `4ed995c` el cliente de Prisma pide
`ProductoBase.sueltos_por_unidad` y esa base no lo tenía: la prueba, que corre
en el CI, se caía en la siembra. Se sumó la migración del tercer nivel a la
lista; vuelve a pasar (189).

**Tres pruebas de base que fallan desde ANTES de este plan** (comprobado sobre
`7ba0415`, anterior a la tanda 1): `stockDiario.mjs`, `stockDiarioApi.mjs` y
`valorDelStock.mjs` caen al aplicar por psql
`20261103120000_precios_del_30_10_vuelven_a_su_regla`, que no encuentra cuándo
terminó `20261030230000_precios_sin_regla`; `azulChatVentasResumen.mjs` cae
porque su base no tiene `Usuario.sesionInvalidadaEn`. No son de este plan y no
se tocaron.

### 7 · Cómo se escribe el stock — LLEVA MIGRACIÓN (aditiva) — HECHA

**Corrección de Emanuel:** el depósito ve "1 cartón", no "1 pack" ni "1 bulto".
No había ningún campo que nombrara el bulto del producto, así que entra
`ProductoBase.nombre_bulto` (`20261104120000_nombre_del_bulto`, aditiva, anotada
en `docs/deploy/MIGRACIONES-SIN-APLICAR.md`). **La ficha la carga en la tanda 9**,
en singular, junto con los sueltos y el nombre de la unidad. Vacío = "bulto",
el rótulo de hoy.

- `fromUnidades` acepta `sueltosPorUnidad` y parte en bultos, unidades y
  sueltos. Sin sueltos devuelve el objeto de siempre, sin la clave nueva.
- **Una sola función de texto:** `textoDeStockEnTresNiveles` en
  `lib/stock/presentacion.js`. Escribe "1 cartón" en el depósito, "10 atados"
  en el local, "9 atados y 15 sueltos" si se abrió uno, y "15 sueltos" solo
  cuando no hay un atado entero; el suelto nunca pasa de N − 1. El plural lo
  arma `pluralDe` ("cartón" → "cartones"). Para un producto sin sueltos
  devuelve null, y cada superficie sigue con su texto de siempre.
- **Dónde se aplica:** `presentacionCantidadStock` y `formatLimiteStock` (tabla
  y tarjeta de Stock, Stock Diario, Valor del Stock, Azul Chat), el modal de
  ajuste, el buscador del POS y el buscador del pedido de transferencias. Los
  datos llegan por `mapItem` (con `CAMPOS_DE_ESCALA_DEL_STOCK` en cada consulta),
  `buscar-producto`, `mapItemCatalogo` y la escala del Stock Diario (que suma los
  campos solo si hay sueltos, para no cambiar la respuesta de hoy).
- **La copia de `stock_locales/buscar-producto`** ahora devuelve los sueltos,
  el precio y el costo del suelto (con `resolverLineaSuelta`, sin lista: esa
  copia no resuelve listas) y los nombres.
- **Verificado:** los textos de antes y de ahora sobre 9.120 combinaciones sin
  sueltos dan idéntico; el candado de base pasa por el listado real y escribe
  "1 cartón" y "9 atados y 15 sueltos" (y el pack sin sueltos, "195 uds").
- **Pendiente para la tanda 8:** el chip y el renglón de stock del CARRITO del
  POS (sus líneas se arman campo por campo en el reducer y no llevan los
  nombres) y los campos de los modales de límites, que se cargan en bultos.
- **Valor del Stock y "¿Por qué cambió?"** escriben con la escala de la VERSIÓN
  del libro de costos, que guarda los sueltos pero no los nombres: con sueltos
  dicen "bulto" y "unidad". Si hace falta el nombre, el libro tendría que
  capturarlo (extensión de la captura, como en la tanda 2).
Tabla de stock, buscador del POS, `lib/stock/mapItem.js`, Stock Diario y
transferencias. **Y la copia de `app/api/stock_locales/buscar-producto`**, que
en la tanda 4 quedó sin el precio y el costo del suelto a propósito: se le
agrega con la misma pieza (`resolverLineaSuelta`), no con una cuenta propia.

### 8 · El POS en pantalla — sin migración — HECHA

**Decisión de Emanuel (2026-11-04), reemplaza el selector en el carrito:** el
suelto aparece en el buscador del POS como UN PRODUCTO DIFERENTE. Si "Camel
Yellow 20" tiene sueltos y la ubicación tiene precio de suelto, el buscador
muestra dos resultados: "Camel Yellow 20" con el precio del atado y "Camel
Yellow 20 · suelto" con el precio del cigarrillo. Por detrás es el mismo
producto y comparten el stock. En el depósito, sin precio de suelto o sin el
dato, un solo resultado, como hoy.

- El resultado suelto es la MISMA fila del buscador, con otro nombre y otro
  precio. Elegirlo agrega una línea en modo SUELTO (que el servidor de la tanda
  4 ya cobra y descuenta); + y − suman de a un cigarrillo.
- Escanear el código agrega siempre el atado: el suelto no tiene código propio.
- El chip y el renglón de stock del carrito usan el texto de tres niveles.
- Los límites se siguen cargando como hoy, convertidos por el embudo.
- El valor del stock con sueltos toma los nombres del producto actual.

**Cómo quedó (verificado en código y contra la base):**

- El gemelo lo arma `gemeloSuelto` en `lib/pos-ventas/lineaSuelta.js`: el
  mismo ítem que devuelve `buscar-producto`, con `esSuelto`, el nombre con
  `SUFIJO_SUELTO`, el precio y el costo del suelto, sin códigos de barra y sin
  oferta. La fila del buscador no se tocó: solo su `key` distingue al gemelo.
- Los gemelos se piden con `conSueltos=1`, y lo pide solamente el buscador del
  POS. Ofertas, combos, consumo del personal y corrección de ventas usan el
  mismo endpoint y siguen recibiendo un resultado por producto. El camino del
  código exacto (escáner) no agrega gemelos nunca.
- En el carrito, atado y suelto son líneas distintas (`esLaMismaLinea`); el
  tope de la línea de atado son los atados enteros y el de la suelta los
  sueltos (`topeDeLineaDelCarrito`). Una línea sin sueltos no gana ningún campo.
- Límites: `limiteEnLaEscalaDeCarga` / `limiteParaEnviar` en
  `lib/stock/limites.js`. En el depósito pack se siguen escribiendo bultos
  (bulto = factor × N por el embudo); fuera de él, con sueltos, se escriben
  unidades y se mandan como `{ unidades }`, que la ruta de la tanda 6 lleva a
  sueltos. Un límite guardado que no sea múltiplo de N (solo posible cargándolo
  por otro camino) se muestra redondeado hacia abajo a unidades enteras.
- Valor del stock: `escalaDelMomento(versiones, escalaDeHoy)` toma los nombres
  de la identidad de hoy; sin sueltos `escalaDe` no los mira.
- Candados: `lib/pos-ventas/posSuelto.test.mjs` (H1–H7) y la sección H de
  `scripts/pruebas-db/tercerNivelEmpaque.mjs`, con contraprueba en los dos.

### 9 · La activación — LLEVA MIGRACIÓN (aditiva) — HECHA

La ficha muestra "se vende más chico: cuántos sueltos trae cada unidad", el
nombre de la unidad, **el nombre del bulto (`nombre_bulto`, desde la tanda 7)** y
el precio del suelto por ubicación. Los dos nombres van en singular. Al guardar el dato se
multiplica el stock existente (trampa 2). No se deja cambiar con transferencias
en tránsito ni conteos abiertos. Es la primera tanda que cambia algo para el
usuario. Lleva migración solo si el bloqueo necesita una restricción en la base.

**Lo que quedó de la tanda 8, resuelto:** la "baja" de 10.067 a 10.017 candados
no fue tal: 10.067 era el total de la tanda 7 y 10.017 los que PASAN en la 8
(10.074 en total; la diferencia son los 55 omitidos y 2 `todo` de siempre). No
se perdió ninguno. El suelto vendido con lista de precios de cliente quedó en el
candado de base (sección H: lista al costo + 25 %, el suelto cobra $75). El
modal de límites escrito por script quedó igual que con el editor (sin barras,
tabs ni CR en el diff) y el hook del trinquete corrido sobre él no avisa nada.

**Cómo quedó (verificado en código y contra la base):**

- **La ficha** (`components/productos/FormProducto.jsx`): dentro del campo del
  factor, un `SunmiLinkButton` "+ Se vende más chico", cerrado por defecto y
  abierto si el producto ya tiene el dato. Al abrirlo, tres `Field` +
  `SunmiInput` copiados del factor: sueltos por unidad, nombre de la unidad y
  nombre del bulto. Va adentro del campo para no mover la grilla: 146 fichas sin
  el dato renderizadas antes y después difieren solo en el enlace. No aparece en
  un producto por kilo (el servidor también lo rechaza) ni en un combo.
- **El precio del suelto**: en Precios, `Field` + `SunmiInput` "Venta suelto",
  solo si el producto tiene el dato. Se guarda en el `ProductoLocal` de la
  ubicación que edita, por las dos rutas (dueño y no dueño), como el código propio.
- **El cambio de escala** (`lib/productos/cambioDeEscala.js`): una transacción
  que guarda `sueltos_por_unidad` y reinterpreta cantidad, tránsito, mínimo y
  máximo de todas las ubicaciones y las cantidades de `ComboComponente`, con
  `cantidadDeStockEnLaEscalaDeHoy` (la misma conversión que anulaciones y
  correcciones). Declara el origen `CAMBIO_DE_ESCALA` en los dos libros; la
  `ReinterpretacionDeStock` la escribe el trigger. Vaciar el dato es la misma
  operación al revés. Corre antes que el resto de la ficha: si se rechaza, no se
  guarda nada. Solo el dueño de la ficha lo cambia (403 para un local sobre un
  producto del depósito).
- **Cuándo no se deja**: con transferencias en `Enviada`, `Recibiendo`,
  `Confirmando` o `Cancelando`; con un control de stock ABIERTO en una ubicación
  del producto; si alguna cantidad no da entera en la escala nueva (vaciar con
  sueltos abiertos) **[decisión técnica: no se redondea en silencio, se dice
  cuál]**; en kilo o en combo. Cada caso con su mensaje.
- **El costo del día** (`escalaDeCierre` en `costoCongeladoPorDia`): el día en
  que cambian los sueltos, el precio sigue siendo el de las 00:00 pero la escala
  es la del cierre; la apertura se valoriza con la de las 00:00. El candado de
  los $12.000 está en verde y sin la marca `todo`. Cubre también el producto que
  nace y carga el dato el mismo día. Un cambio de COSTO del mismo día sigue
  esperando al corte. Los movimientos `CAMBIO_DE_ESCALA` valen cero en "¿Por qué
  cambió?".
- **Migración `20261104200000_componente_con_sueltos_congelados`** (aditiva):
  `VentaDetalleComponente.sueltosPorUnidadCongelado`, lo que la tanda 5 dejó
  anotado. La venta y la corrección de un combo la escriben; la anulación, la
  cancelación de una venta interna y la corrección la leen. Sin ella, anular un
  combo vendido antes de cargar el dato devolvía 1 donde el stock ya cuenta 20.
- **Candados:** `lib/productos/cambioDeEscala.test.mjs` (I1–I7),
  `components/productos/fichaSeVendeMasChico.test.mjs` (F1–F3), tres en
  `valorDelStock.test.mjs`, y la sección I del candado de base: ciclo completo por
  las rutas reales (ficha → stock × 20 y costo del día en la escala nueva →
  anular un combo viejo → precio del suelto del local → vender 1 suelto → vaciar
  bloqueado por tránsito → bloqueado por sueltos abiertos → vaciar). Contraprueba
  en todos.

### 10 · Los datos — sin migración, desde la aplicación

Cargar el dato en cigarrillos y café, y dar de baja los productos armados a
mano, pasando su stock al producto de tres niveles por las rutas de la
aplicación, no por script. Acá sale el conteo que en el relevamiento no se pudo
hacer.

## Tamaño del terreno **[verificado en código, 2026-11-01]**

Enumerado con `git grep --untracked` sobre `app`, `lib`, `components` y
`scripts`, sin tests: 253 archivos nombran el factor, 22 escriben en
`StockLocal` y 19 leen `cantidadStock`. Cada tanda vuelve a enumerar los suyos
antes de empezar.
