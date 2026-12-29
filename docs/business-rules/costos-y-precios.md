# Costos y precios

Lo que decide qué plata se escribe en la base. Es el área más delicada del
sistema: un cambio acá cambia precios reales en producción.

---

## RN-10 — Solo el dueño del producto edita su costo · **[CÓDIGO]**

Regla única, módulo puro, sin imports de servidor:
**`lib/productos/propiedadCosto.js`**.

- `esProductoDeDeposito(creadoEnLocalId, depositoLocalId)` (línea 22) — sin
  creador, es del depósito. **Sin depósito resoluble, no asume depósito**: falla
  cerrado.
- `puedeEditarCosto(operandoEnLocalId, creadoEnLocalId, depositoLocalId)` (41) —
  solo el dueño. `localId` inválido o dueño irresoluble → `false`.
- `puedeEditarBaseProducto` (62) — **reusa** `puedeEditarCosto`, para que la
  propiedad del costo y la de la ficha maestra no puedan divergir.
- `alcanceEdicionProducto` (74) — devuelve `base` / `override` / `deny`.
- `mismoCosto` (117) — tolerancia de 0,005, para que reenviar el formulario sin
  tocar nada no cuente como intento de cambio.

Candado: `lib/productos/propiedadCosto.test.mjs`, 32 tests.

### Quién la respeta

Verificado con `git grep -ln "puedeEditarCosto"`: nueve lugares de servidor
—`productos/editar/[id]`, `productos/obtener`, `productos/import/apply`,
`productos/precios/apply`, `lib/compras-proveedor/costoMaestro.js:106`,
`lib/proveedores/listas/aplicacion.js:175`, y tres rutas de listas de proveedor—
más cinco pantallas que lo usan como bandera informativa.

**No lo respetan todos los caminos que escriben costo.** Ver RN-13.

---

### El admin también pasa por la propiedad · *desde el 2026-09-19*

`resolverRutaEdicion` (`:91`) tenía una rama para el admin que se ruteaba **solo
por la ubicación desde la que se opera** y nunca miraba `creadoEnLocalId`. Un
admin parado en un local recibía 403 sobre un producto que ese mismo local había
creado, con el texto "administrado por el depósito" — el dueño podía menos que un
usuario común sobre lo suyo. Es el
[INC-0012](../incidents/INC-0012-el-local-no-manda-en-su-propio-producto.md).

Ahora, si la ubicación que opera es la **dueña**, la ruta es `'base'` para
cualquiera. El resto de la rama del admin queda igual: el cambio solo convierte
un `'override'` en `'base'`, nunca al revés, y un candado lo afirma casilla por
casilla.

**Un producto creado por un local es de ese local**: lo edita, le pone proveedor
y le carga costo y precio, igual que el depósito con los suyos. Lo del depósito
sigue siendo del depósito.

---

## RN-11 — Sin guardado engañoso · **[CÓDIGO]**

Si un local que no es dueño manda cambios de ficha maestra, el servidor
**rechaza con 403** en vez de descartarlos en silencio.

`app/api/productos/editar/[id]/route.js:60-93` (`CAMPOS_FICHA_MAESTRA`,
`detectarCambioFichaMaestra`) y `:331-338`.

Corolario del mismo archivo: `precio_costo: baseData.precio_costo ?? undefined`
(línea 407). Un `null` significa **"no cambiar"**, nunca "borrar".

---

## RN-12 — El costo del depósito llega a todos los locales, y cada local usa su % o el del depósito · **[CÓDIGO]**

La fijó Emanuel el 2026-12-29. Vale para los productos del depósito; el que creó
un local es de ese local y el depósito no le toca nada.

1. El costo lo da el depósito y llega siempre a todos los locales, tengan el que
   tengan.
2. Un local que tocó su % (o su recargo fijo por unidad) usa siempre el suyo.
3. El que nunca lo tocó **sigue al depósito**: mismo % o recargo, y mismo precio
   cuando el del depósito cambia.
4. Un local nuevo nace siguiendo al depósito.

**Cómo se guarda.** `ProductoLocal` con `margen` null, `reglaPrecio`
`MARGEN_PORCENTUAL` y `recargoFijoUnidad` null = sigue al depósito. Cualquier otra
cosa es la regla propia. "El depósito" es la fila de la ubicación dueña de la
ficha, que no sigue a nadie. Los combos y los servicios de importe variable
tampoco.

**Quién lo decide** — `lib/precios/reglaDeLaUbicacion.js`, y nadie más:

- `reglaQueVale`: qué regla vale en una ubicación. La usan todos los que muestran
  o calculan un % o un recargo. El recargo del depósito vive en su fila, y lo lee
  `recargosDelDeposito` (`lib/precios/filaDelDeposito.js`).
- `reglaQueQueda`: si lo que se mandó cambia la regla. Un % o un recargo distinto,
  sí. Un precio distinto del que tiene y del que da su regla deja el % de ese
  precio. Reenviar lo mismo, o un precio que solo difiere por el redondeo a 100,
  no escribe nada.
- `ventasDeLasUbicaciones`: qué precio le queda a cada una. Cambió el costo: el de
  su regla, o el del depósito si lo sigue. Cambió solo el % o el precio del
  depósito: se mueve el que lo sigue, suba o baje. No cambió nada: ninguno.
- `filaNuevaDeUbicacion`: con qué nace una fila, por cualquier camino.

**Quién lo escribe** — `propagarCostoALocales` desde la ficha, una recepción, la
masiva e importar; aplicar una lista escribe en lote con la misma cuenta. En listas
y masiva, si el costo no baja, el precio de un local no baja. "Mantener el precio"
y `KEEP_VENTA` llevan el costo y no mueven ningún precio. Sin una regla que dé un
precio, no se toca y vuelve en `sinMargen` con la bandera `bajoCosto`.

**Deshacer y Cancelar una lista** devuelven a cada local el costo que tenía
(`CostoUbicacionVersion`; si el Libro no lo sabe, el de la ficha) y su precio
(`PrecioVentaVersion`, operación `lista:<id>`). Deshacer un cambio de precio
devuelve también si seguía al depósito.

**Los datos de antes** los acomodó la migración `20261229150000_regla_del_deposito`,
que no mueve ningún precio.

Pruebas contra la base: `listaPrecioPorLocal.mjs`, `masivoPrecioPorLocal.mjs` y
`migracionReglaDelDeposito.mjs`, en `scripts/pruebas-db/`.

**La pantalla Actualización de precios** arma sus renglones en
`lib/precios/renglonesDeActualizacion.js`, con la misma cuenta que la vista previa
(`ventaConCostoNuevo`): sin margen queda la venta que había. La pestaña Proveedor
manda `RECALC_BY_MARGIN`. En la de Excel cada renglón lleva su `pricingMode`: con
`venta_nueva` es a mano (`SET_VENTA`) y con solo `compra_nueva` sale del margen. Es
una sola operación, y un modo inválido en un renglón la rechaza entera.

**[ACCIDENTE POSIBLE]** — quien la llama solo escribe esa bandera en la consola
(`app/api/productos/editar/[id]/route.js:122-129`). Un producto que quedó vendiéndose
por debajo del costo se informa a un log que nadie mira.

---

## RN-13 — La superficie que escribe el costo maestro es amplia · **[CÓDIGO]**

Enumerado con un patrón sobre `productoBase|productoLocal.(update|create…)` que
lleve `precio_costo` en el bloque `data`, más lo encontrado leyendo:

`productos/crear` · `productos/editar/[id]` · `productos/import/apply` ·
`productos/precios/apply` · `productos/promover-a-deposito` ·
`compras-proveedor/recibir/[id]` · `stock_locales/listar` ·
`transferencias/confirmar-recepcion` · `grupos/[id]/sync-productos` ·
`lib/combos/service.js` · `lib/precios/propagarCostoALocales.js` ·
`lib/compras-proveedor/costoMaestro.js` · `proveedores/listas/[id]/aplicar` ·
`proveedores/listas/[id]/revertir`.

**Ese número es un piso.** El patrón no ve las escrituras cuyo objeto `data` se
arma en una variable aparte. Antes de cambiar la regla de propiedad del costo hay
que revisar todos, no los que aparecen primero.

---

## RN-14 — La fórmula de precio por margen es una sola… y tiene dos copias · **[CONTRADICCIÓN]**

La canónica es `lib/precios/precioDesdeMargen.js:96`.

Pero hay **dos copias** con la misma firma y otro comportamiento:

1. `lib/combos/service.js:35` — cuando **no** hay redondeo a 100, aplica `round2`
   en vez de dejar la precisión completa.
2. `lib/combos/formComboLogic.js:20` — copia en el front del combo.

El día que cambie la regla de precio, los combos quedan atrás y **nada se pone
rojo**. Es el caso textual de la regla 1 de `CLAUDE.md`.

---

## RN-15 — El redondeo a 100: una sola función · **[CÓDIGO]** · *unificada 2026-08-10*

**No conviven `ceil` y `round`.** Buscado el patrón `/ 100) * 100` en todo el
repo: las dos apariciones vivas son `Math.ceil`, y la tercera es un comentario de
test que advierte justamente contra `Math.round`
(`lib/precios/margenNoSeDeforma.test.mjs:113-114`).

Hoy hay **una sola**: `redondear100` en `lib/precios/redondeo.js`, con **diez
llamadores** que la importan de ese archivo. Normaliza a centavos antes de subir y
devuelve 0 ante un valor ≤ 0 o inválido.

**Hasta el 2026-08-10 eran dos**, ambas hacia arriba pero distintas:
`redondear100` no normalizaba a centavos —así que un 1400,0000000001 salido de un
cálculo lo empujaba a **1500: cien pesos de más**— y `redondearA100Arriba` sí. La
que usaba el POS era la defectuosa, o sea que el precio impreso en el ticket salía
de ella.

Se unificó en el nombre y el archivo que usa el POS, pero con el comportamiento
correcto de las dos. Candado en `lib/precios/redondeo.test.mjs`, con el caso de
los centavos, que es donde diferían, y uno estructural que recorre `lib/` y `app/`
buscando redondeos a 100 escritos a mano.

---

## RN-16 — `||` contra `??` al leer el override de costo · **[CONTRADICCIÓN]**

Tres lecturas del mismo hecho, con dos operadores:

- `lib/stock/mapItem.js:25` y `:30` → `pl.precio_costo || base.precio_costo`. Un
  override en **0 cae al de la base**.
- `app/api/reportes-stock/valorizado/route.js:110` y `:115` → `??`. Un 0 se
  respeta.
- `lib/combos/costo.js:42` → `??`, y **deja escrito en el comentario** que el POS
  usa `||` y que la divergencia es conocida y no resuelta (`costo.js:11-12`).

Consecuencia verificable: Stock Locales y Reporte Valorizado pueden mostrar el
**mismo producto con costo distinto**.

---

## RN-17 — El costo se guarda en la escala del producto · **[CÓDIGO]**

`lib/compras-proveedor/costoMaestro.js:41-49` (`costoLineaAMaestro`): por bulto si
`factor_pack > 1`; por kg para fiambre y para productos por kilo.

El dinero **nunca** lleva `factor_pack`: la fórmula económica está en
`lib/compras-proveedor/calculoPedido.js`, `subtotalLinea` (54), y el factor entra
solo en la entrada de stock. El fiambre se cobra por kg y, sin peso por pieza, no
inventa subtotal (`:64`).

**Este archivo no tiene candados propios.** Ver
[../CURRENT_STATE.md](../CURRENT_STATE.md), deuda 2.

---

## RN-18 — Un local que compra un producto del depósito no toca ningún costo · **[CÓDIGO]**

`lib/compras-proveedor/costoMaestro.js:105-112`, vía `puedeEditarCosto`. Es RN-10
aplicada al camino de compras.

---

## RN-19 — Prioridad del precio de venta en la venta · **[CÓDIGO]**

`lib/precios/resolverListaCliente.js:83-124`:

1. Lista de precios **del cliente**, si tiene.
2. Si no, **lista default del depósito** (`GrupoDeposito.listaPrecioDefaultId`).
3. Si no, el precio de la ubicación.

La ubicación se determina de forma autoritativa por `GrupoDeposito`/`GrupoLocal`,
**no** por `Local.es_deposito` ni por lo que diga el front (`:60-79`).

Un local normal no puede tener lista predeterminada
(`lib/precios/defaultDeposito.js:61-63`), y la default debe ser del mismo grupo y
estar activa (`:69-76`).

En la venta, una lista distinta declarada por el ítem devuelve **409**
(`app/api/pos-ventas/crear/route.js:461-470`): la única válida es la que resuelve
el servidor.

---

## RN-20 — `ListaPrecio.esDefault` no lo lee ningún camino de venta · **[CÓDIGO]** · *el control salió de la UI el 2026-08-10*

El campo se escribe desde la UI y dos endpoints (`crear`, `marcar-default`) lo
mantienen, desmarcando el anterior en transacción. Pero
`lib/precios/resolverListaCliente.js:10` dice, textual: *"La ListaPrecio.esDefault
del grupo NUNCA se consulta en runtime."* Verificado: no aparece en la resolución
de precio ni en `pos-ventas/crear`.

Era un botón que no cambiaba nada funcional: alguien lo marcaba, veía una pill
ámbar y se iba creyendo que había configurado los precios de la ubicación.

**El control se sacó de la pantalla el 2026-08-10** —la columna "Default", la pill,
el botón de la estrella y el toggle del modal—. **La columna NO se borró y no hubo
migración**: el dato queda por si algún día se conecta. La lista que sí se aplica
se elige en la tarjeta "Lista predeterminada del depósito", que escribe
`GrupoDeposito.listaPrecioDefaultId`.

Reconectarlo toca la resolución de precio y sigue siendo una tanda propia.

---

## RN-21 — El costo que propone una lista sale de `precio → recargo → impuesto`, y lo arma UNA función · **[CÓDIGO]**

`lib/proveedores/listas/configuracionProveedor.js` (`precioBaseDelCosto`). El
orden no es libre: el **recargo comercial** construye el costo del proveedor y el
**impuesto adicional** es lo que ese proveedor agrega por fuera de los de su
lista, así que va sobre el costo ya armado. El multiplicador de la presentación
va después de los dos y conmuta, que es por qué no se pregunta "por unidad o por
pack".

La consultan los tres que deciden un costo: `hipotesisDeCosto`, el
`lecturasPosibles` del lector genérico y el atajo de fila confirmada de
`revalidarFila`.

**Los tres, desde el 2026-09-19.** Antes la composición estaba escrita dos veces
y **faltaba en la tercera** —la que escribe—, así que toda fila confirmada a mano
de un proveedor con impuesto distinto de cero se omitía al aplicar con
PROPUESTA_DIFERENTE. Es el [INC-0010](../incidents/INC-0010-la-propuesta-confirmada-a-mano-no-se-podia-aplicar.md).

**La columna `precioConRecargo` de la fila es otra cosa y sigue siéndolo**: guarda
**solo el recargo comercial**, fiel a su nombre. El costo se reconstruye desde la
fila como precio con recargo, por el impuesto, por el multiplicador.

---

## RN-22 — Lo que la pantalla del resultado cuenta es lo que aplicar va a escribir, revalidado contra el producto de hoy · **[CÓDIGO]**

`lib/proveedores/listas/aplicacion.js` (`revisarAntesDeAplicar` → `revalidarFila`).
El resultado y el previo de aplicar preguntan a la **misma** función, con el
**mismo** `where` —`seleccionada: true, aplicada: false`— y el **mismo** `select`
de producto (`CAMPOS_PRODUCTO_PARA_REVALIDAR`).

Hasta el 2026-09-19 el contador decidía solo con lo que dice la fila, y su propio
comentario afirmaba que el resto "no se puede saber sin leer los productos". Se
puede: aplicar los lee. La importación #12 contaba 11 y aplicar escribió 3.

Las que el recálculo va a omitir salen de `listos`, tienen su propio contador
—`omitidasAlAplicar`— y se muestran con el valor de antes y el de ahora.

---

## RN-23 — El precio se multiplica por el bulto a precisión completa, y la comparación no es al centavo · **[CÓDIGO]**

Dos mitades de la misma regla.

**La cuenta**: el unitario NO se redondea antes de multiplicarlo por el factor
del bulto. Está escrito en `calculoCosto.js` desde el principio —redondear antes
arrastra el error por el factor— y hasta el 2026-09-19 el `lecturasPosibles` del
lector genérico era el único lugar que no lo seguía: conciliar guardaba
`round2(round2(P) × F)` y aplicar recalculaba `round2(P × F)`.

**La comparación**: al aplicar, el costo recalculado se compara con el guardado
usando `difierenSoloEnElRedondeo` (`calculoCosto.js`), no al centavo. El margen es
`TOLERANCIA_REDONDEO_PESOS` — **un peso fijo**, el mismo para un costo de $40 que
para uno de $65.000. Por debajo se escribe el **recalculado**, que es el que sale
de los datos de hoy.

Empezó siendo el mayor entre un 0,1 % y ese peso, y el porcentaje se apagó el
2026-09-19: sobre costos grandes admitía decenas de pesos —$65 sobre $65.000—
cuando lo que hay que tolerar son centavos. `TOLERANCIA_REDONDEO_PCT` sigue
existiendo, vale 0, y hay un candado que afirma que el corte no depende del
tamaño del costo.

Es el [INC-0011](../incidents/INC-0011-siete-centavos-frenaban-la-aplicacion.md):
siete centavos sobre $31.428 —el 0,0002 %— frenaban la escritura, y el cartel
afirmaba que el precio había cambiado. La tolerancia es la red para las filas ya
conciliadas con el número viejo, no el arreglo.
