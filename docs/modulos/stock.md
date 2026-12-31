# Modulo: Stock Locales

**Última actualización:** 2026-12-31 01:58

## Ubicacion
- UI: `app/modulos/stock_locales/page.jsx`
- APIs: `app/api/stock_locales/`
- Componentes: `components/stock_locales/`

## Descripcion
Gestion de inventario por local. Permite ver stock actual, ajustar cantidades y configurar limites min/max. Los depositos muestran stock en bultos, los locales en unidades.

## Funcionalidad principal
- Ver stock por local con filtros (categoria, proveedor, area, con/sin stock, faltantes)
- Ajustar stock (sumar/restar cantidades)
- Configurar limites minimos y maximos
- Importacion masiva de productos
- Deteccion automatica de faltantes (stock < stockMin)

## Dependencias

### Usa
- Productos (ProductoLocal)
- Locales (localId)
- Categorias, Proveedores, Areas Fisicas (filtros)

### Usado por
- Transferencias (descuenta/suma stock al confirmar recepcion)
- POS Transferencias (lee stock para sugeridos)

## APIs

### Consume
- `GET /api/locales/listar`

### Expone
- `GET /api/stock_locales/listar?localId=&q=&categoria=&proveedor=&area=&conStock=&sinStock=&faltantes=&page=`
- `GET /api/stock_locales/obtener?id=`
- `POST /api/stock_locales/ajustar` — modo: "ajuste"|"limites", tipo: "sumar"|"restar"
- `POST /api/stock_locales/limites`
- `GET /api/stock_locales/diario/resumen`, `/productos`, `/producto`, `/movimientos` —
  el Stock Diario, de solo lectura; ver "La API del Stock Diario" más abajo.

## Componentes principales
- `TablaStock`: Tabla de stock con paginacion
- `FiltrosStock`: Filtros de busqueda y categoria
- `ModalAjuste`: Modal para ajustar cantidades
- `ModalLimites`: Modal para configurar min/max

## Estado y hooks
- Estado local con `useState`
- `localSeleccionado` persistido en localStorage

## Permisos requeridos
- `stock.ver`

## Modelo de datos

```prisma
model StockLocal {
  id          Int      @id @default(autoincrement())
  localId     Int
  productoId  Int      // FK a ProductoLocal
  cantidad    Decimal  @db.Decimal(12, 2)
  stockMin    Decimal? @db.Decimal(12, 2)
  stockMax    Decimal? @db.Decimal(12, 2)
  @@unique([localId, productoId])
}
```

## Conversion de unidades

Depositos almacenan en bultos, locales en unidades:

```
precioUnitario = precioCosto / factor_pack
stockUnidades = stockBultos * factor_pack
```

## Libro histórico físico

**Historia física de stock confiable desde 2026-09-28 00:19:13.587 UTC
(2026-09-27 21:19:13.587 Argentina).**

La BAJA no depende del orden de las sentencias
(`20260928180000_libro_stock_baja_atomica`, en `main`; en producción rige recién
desde el despliegue que la aplique —ver `docs/deploy/MIGRACIONES-SIN-APLICAR.md`—):
una sola sentencia que borra un
StockLocal y su ProductoLocal —o re-vincula la fila— deja su BAJA con la identidad
completa, porque la identidad se recuerda en el momento en que el producto se
borra. Y el libro falla cerrado: si un movimiento no puede escribirse, la
sentencia aborta y la fila de stock no cambia. No es una frontera nueva: el punto
cero es el mismo, y ningún camino de la aplicación había usado ese hueco.

Desde ese instante, cada cambio de `StockLocal.cantidad` o `StockLocal.enTransito`
queda en `MovimientoStock`, escrito por un trigger de PostgreSQL en la misma
transacción que el cambio. El punto cero —12.278 filas `ESTADO_INICIAL`, una por
fila de `StockLocal`, con un único instante— y la evidencia del despliegue están en
`docs/deploy/MIGRACIONES-SIN-APLICAR.md`. El porqué de cada columna, en
`prisma/schema.prisma` junto a `MovimientoStock`. El verificador de solo lectura
es `scripts/verificar-libro-stock.mjs`.

Los escritores todavía no declaran origen, así que sus movimientos quedan como
`SIN_ORIGEN`. Eso no vuelve dudosa la cantidad.

## Stock Diario

Con cuánto empezó, qué movimientos tuvo y con cuánto terminó cada producto en
cada ubicación, un día o un período. **Se deriva del libro al consultar**: no hay
foto diaria, ni cron, ni tabla de saldos. La semántica está en
`lib/stock/libro/stockDiario.js` (puro) y las consultas en
`lib/stock/libro/stockDiarioServer.js`. Se consulta por la API de solo lectura
de más abajo y por la pantalla móvil —"La pantalla del Stock Diario", más abajo—. Para mirar un local desde la terminal está
`scripts/stock-diario.mjs`, de solo lectura.

- **El día** es el argentino, la columna `dia` que la base calculó al escribir el
  movimiento. Viaja como texto `YYYY-MM-DD` y "hoy" lo decide PostgreSQL.
- **Apertura** de D: el último movimiento de la cadena con `dia < D`, por
  `(dia, id)`. **Cierre**: lo mismo con `dia <= D`. Un día sin movimientos abre y
  cierra con el último saldo anterior.
- **Estados**: `FUERA_DE_HISTORIA` antes del 27/09/2026; `PARCIAL_PUNTO_CERO` el
  27/09 (apertura desconocida, `SIN_APERTURA_HISTORICA`; se parte del
  `ESTADO_INICIAL`); `COMPLETO`; `EN_CURSO` hoy, con el cierre provisional.
- **Existencia** aparte del número: `EXISTE`, `NO_EXISTE` y `DESCONOCIDA`. Un ALTA
  abre en "no existe" y un BAJA cierra en "no existe"; ninguno de los dos es cero.
- **Cantidad y tránsito** siempre por separado. Delta solo en los CAMBIO; ALTA y
  BAJA se muestran como "aparece con" y "desaparece con".
- **Identidad**: el nombre y la categoría son los de hoy; de un producto eliminado,
  lo que congeló su BAJA. La categoría no tiene historia. Una reinterpretación de
  unidad marca el día, sin convertir nada.
- **Semana, mes, año, rango**: agrupan días. La semana usa la Semana Operativa con
  la vigencia que regía ese día.

Lo prueba contra PostgreSQL `scripts/pruebas-db/stockDiario.mjs`, con una fuerza
bruta y con el plan de un local entero sobre un millón de movimientos.

### La API del Stock Diario

Cuatro rutas GET en `app/api/stock_locales/diario/`. Cada una exige la sesión y
`stock.ver` a la vista y delega el resto en `lib/stock/libro/stockDiarioRutas.js`.
El contrato, la parte pura, vive en `lib/stock/libro/stockDiarioApi.js`.
*(Verificado en código y contra PostgreSQL por `scripts/pruebas-db/stockDiarioApi.mjs`.)*

- `resumen`: el estado del período y los totales de cantidad y de tránsito por
  separado. Los totales son apertura, cierre, entradas, salidas, cambio neto,
  "aparece con" y "desaparece con". Trae además los conteos de productos, con
  movimientos, que aparecen, que desaparecen, reinterpretados y sin clasificar.
  Fuera de historia, totales y conteos van en `null`.
  Desde la pantalla móvil trae también **conteos, no cantidades**, para no sumar
  UNIDAD con KG *(verificado contra PostgreSQL, sección B.bis)*:
  - `totales.cantidad.movimientosDeEntrada` y `movimientosDeSalida`, y lo mismo
    en `totales.enTransito`. Son los mismos CAMBIO que suman `entradas` y
    `salidas`, con el mismo filtro de la consulta, contados. ALTA, BAJA y el
    punto de partida no son entrada ni salida; un SIN_ORIGEN tiene dirección y
    además cuenta como sin clasificar.
  - `conteos.conTransitoAlCierre`: los productos que TERMINAN el período con
    tránsito, mirando el cierre —en curso, el ahora—. No los que movieron
    tránsito: uno que lo abrió y lo cerró en el período no cuenta.
- `productos`: una fila por cadena física que existió en el período, con
  identidad, apertura, cierre y lo que se movió. Se pagina con `page` y
  `pageSize` —50 por defecto, 200 como tope, más es 400— y se filtra con
  `filtro`, `q` y `categoriaId`. Los valores de `filtro` son `todos`,
  `con_movimientos`, `con_valor`, `aparecen`, `desaparecen`, `reinterpretados` y
  `sin_clasificar`. `q` busca en el nombre y el código, sin distinguir tildes.
  `categoriaId` es la categoría ACTUAL. El orden es por nombre y después por id,
  estable entre páginas; con `con_valor`, primero los que no tienen costo y
  después por el tamaño de su variación en pesos.
  Desde el 2026-09-30 cada fila trae `escala` —factor, peso de referencia y
  modos ACTUALES del producto— y `valor`, su valorización en el período (ver
  "Valor del Stock" más abajo) *(verificado contra PostgreSQL,
  `scripts/pruebas-db/valorDelStock.mjs`)*.
- `producto?productoLocalId=`: una cadena, con las reinterpretaciones una por una
  y sus movimientos paginados. Trae el total de movimientos, así que no hay un
  límite callado.
- `movimientos`: los del local, o los de una cadena con `productoLocalId`. Se
  paginan EN LA BASE, en orden `(instante, id)`.

**El período**: `unidad=DIA|SEMANA|MES|ANIO` con `fecha`, o `desde` y `hasta`.
Sin fecha, es hoy según PostgreSQL. Las dos formas juntas son 400. Lo que pasa de
hoy se recorta, y la respuesta lo dice en `recortadoAHoy`. Un período entero en el
futuro es 400.

**El alcance** se copia del de `stock_locales` y sale de `resolveVistaOperativa`:

- Un usuario con local ve el suyo, y un `localId` distinto es 403 "Local fuera de
  tu alcance."; no se ignora en silencio.
- El depósito es un local más: ve solo su propio Stock Diario, no el de los
  locales de su grupo.
- El admin en vista global tiene que elegir `localId`. Sin él es 400, y uno fuera
  de su grupo activo es 403. Nunca se suman ubicaciones: sumar mezclaría los
  bultos del depósito con las unidades de los locales.
- Una cadena de otra ubicación pedida desde la propia no se encuentra: todo se
  busca dentro del libro del local del alcance, así que no aparece ni el nombre
  congelado de un producto eliminado ajeno.

**Los errores**: los de la pregunta —día, unidad, rango, página, filtro, id— son
400, con el texto del motor y un `codigo`. Los demás son 500 con un texto propio
("No se pudo armar el Stock Diario…") y, si Prisma lo dio, su código P####. El
mensaje crudo nunca sale, porque el de Prisma puede traer el SQL, el host o el
nombre de la base: queda en el log del servidor.

**El plan**: la página del local se ordena como `(dia, instante, id)`. Así
PostgreSQL recorre `(localId, dia)` y ordena dentro de cada día. Medido en
`stockDiario.mjs` sobre un millón de movimientos, la página 21 de un año lee 2.501
filas; ordenada solo por `(instante, id)`, lee el año entero.

**Por qué es el mismo orden que el contrato**, `(instante, id)`. *(Verificado
contra PostgreSQL, sección H de `scripts/pruebas-db/stockDiario.mjs`.)* Dos
hechos:

1. En cada fila, `dia` es la fecha argentina de su `instante`. Lo escribe el
   trigger con `libro_stock_dia`, el libro no admite UPDATE y el verificador lo
   exige fila por fila.
2. La fecha argentina no retrocede cuando el instante avanza. Se comprobó para la
   zona tal como la conoce PostgreSQL, de 1920 a 2040 cada 15 minutos: cero
   retrocesos.

Con esos dos hechos, un instante menor nunca tiene un día mayor. Si los días
difieren, los dos órdenes coinciden; si son iguales, decide `(instante, id)` en
los dos. A igual instante hay igual día, y decide el id.

La prueba ejerce los bordes del día:

- 21:00 argentinas, que ya es otra fecha UTC con el mismo día argentino;
- la medianoche argentina;
- cuatro y quince movimientos en un mismo instante;
- un id mayor con un instante anterior del día previo;
- páginas de 1 a 200 que atraviesan el cambio de día.

En todos esos casos, las páginas pegadas son exactamente `ORDER BY instante, id`.

La contraprueba: con UNA fila cuyo día no es el de su instante, el orden se rompe,
y el verificador del libro lo marca en rojo. **La equivalencia depende de que el
verificador esté verde.** Si alguna vez una actualización de tzdata cambiara
retroactivamente la regla de la zona, el verificador lo vería antes que la API.

### Las cantidades del libro se leen con la presentación de Stock Locales

*(Verificado en código y con candado, `lib/stock/libro/cantidadesDelLibro.test.mjs`.)*
El libro copia `StockLocal.cantidad`, que está **siempre en unidades físicas**:
unidades, kilos o piezas, nunca bultos. Hasta el 2026-09-30 la pantalla le
pegaba al número la `unidad_medida` en mayúsculas, así que 36 botellas de un
pack x6 se leían "36 PACK". **El libro estaba bien; mentía el rótulo.** Desde
entonces la cantidad se lee con `presentacionCantidadStock`
(`lib/stock/presentacion.js`), la misma que la tabla y la tarjeta de Stock
Locales: en el depósito un pack o cajón con factor se desglosa en bultos +
sueltas ("4 bultos", "1 bulto + 2 uds"), en un local va en unidades, el kilo
en kilos y la pieza del depósito en piezas. Desde el 2026-09-30 el singular es
"1 bulto" (también "-1 bulto"): la regla es `textoDeBultos` /
`palabraDeBultos` de ese mismo archivo, y la usan también la tabla y el modal
de ajuste de Stock Locales, que escribían "bultos" por su cuenta. Cambia solo la
palabra: número, signo y desglose son los de antes *(candado
`lib/stock/presentacionBultos.test.mjs`)*.

## Valor del Stock

*(Verificado contra PostgreSQL con escrituras reales reubicadas en el tiempo,
`scripts/pruebas-db/valorDelStock.mjs`; la cuenta en
`lib/stock/libro/valorDelStock.test.mjs`.)* Cuánto capital había en mercadería
en una ubicación al empezar un período y cuánto al terminarlo, y de dónde salió
la diferencia. La cuenta está en `lib/stock/libro/valorDelStock.js` (pura) y las
consultas en `lib/stock/libro/valorDelStockServer.js`. Viaja en el `valor` de
`/resumen` y de cada fila de `/productos`, en la misma instantánea que las
cantidades.

- **La cantidad** sale del Libro de Stock. **El costo** sale del Libro de
  Costos: la última `CostoBaseVersion` y la última `CostoUbicacionVersion` con
  `dia` ANTERIOR al día —el costo de las 00:00 argentinas—, combinadas con
  `precioDeLaUbicacion` y llevadas a la unidad física con
  `costoPorUnidadFisica`. No hay otra conversión.
- **Corte diario:** cada día se valoriza con su costo de las 00:00, congelado.
  Un cambio de costo durante el día aparece recién en el corte siguiente, como
  revalorización. "Ahora" usa el costo de hoy a las 00:00.
- **Valor inicial:** cantidad al abrir el primer día × su costo congelado.
  **Valor final:** cantidad al cerrar el último día (o ahora) × el costo
  congelado de ese día.
- **Producto que nace durante el día:** si a las 00:00 la ubicación no existía
  en el Libro de Costos y ese día tiene su ALTA, ese primer día se valoriza con
  el costo efectivo del ALTA (la versión de la ubicación y la de su base vigente
  en ese momento, por la secuencia única del libro), congelado el resto del día.
  Antes del alta no hay stock que valorizar. Desde el día siguiente, la regla de
  las 00:00. Si nace sin costo válido, falta. No cambia la regla intradía de un
  producto que ya existía.
- **Movimiento físico** de un día: (cierre − apertura) × costo del día.
  La diferencia de costo entre días, sobre la cantidad al abrir, se parte en
  dos con un costo intermedio —el costo comercial nuevo leído con la escala
  vieja, por `costoPorUnidadFisica`—:
  - **Revalorización** (por costo): Q × C(costo nuevo, escala vieja) − Q × C(viejo).
  - **Reexpresión por escala**: Q × C(nuevo) − Q × C(costo nuevo, escala vieja).
    Escala es todo lo que no es el costo comercial: unidad de medida, factor,
    peso de referencia, modos, combo y si la ubicación es depósito. Un pack de
    x12 a $1.200 que pasa a x24 a $1.200: 96 unidades pasan de $100 a $50, y los
    −$4.800 son reexpresión, no revalorización ni movimiento.
  Como el cierre de un día es la apertura del siguiente, `final − inicial =
  físico + revalorización + reexpresión` es exacta en centavos; la cuenta la
  verifica y la informa en `cuadra`.
- **La evolución** es el valor al cierre de cada día: fotografías, no se suman.
- **Costo faltante:** una cadena con cantidad y sin costo válido ese día (sin
  versión, costo cero, combo, unidad desconocida) queda FUERA de los totales,
  se nombra en `faltantes` y el total dice `completo: false`. Nunca vale cero.
- **Stock negativo:** se valoriza negativo y se cuenta en
  `productosConStockNegativo`.
- **En tránsito** no entra en el stock disponible. Se valoriza aparte, al abrir y
  al cerrar, con las líneas de transferencia que salieron del local y no se
  recibieron ni cancelaron, al costo que CONGELÓ la línea
  (`valorizarLineaDelRemito`), y se concilia con el `enTransito` del libro. Una
  línea sin costo congelado no toma el de hoy: se cuenta como sin valor.
- **Desde cuándo:** el primer día valorizable es el siguiente a la activación
  del Libro de Costos y al punto cero del de Stock. En producción, el
  **2026-09-30**. Un período que empieza antes se valoriza desde ahí y lo dice
  (`PARCIAL`); uno que termina antes no tiene valor (`NO_DISPONIBLE`), no ceros.
- **Rendimiento:** nueve consultas agrupadas por local, sean un día o un año. El
  candado `valorDelStock.test.mjs` las cuenta con un cliente falso.
- **SIN_ORIGEN** no se reclasifica: la valorización no lee el origen.
- **Qué ubicación:** un usuario con local mira la suya y un `localId` ajeno es
  403. Un admin en vista global elige entre las ubicaciones del grupo activo
  que ya le da `resolveVistaOperativa`: sin elegir, las rutas contestan 400 con
  `codigo: "FALTA_UBICACION"` y la lista en `ubicaciones`; con una elegida, 200
  con la misma lista para cambiar. La pantalla la ofrece con `SunmiSelectAdv` y
  la guarda en la URL (`localId`). No se suman ubicaciones ni se cambia el
  contexto de toda la app *(verificado contra PostgreSQL, sección I)*.

### ¿Por qué cambió? — el movimiento físico por origen

*(Verificado contra PostgreSQL, sección J de `scripts/pruebas-db/valorDelStock.mjs`;
la cuenta en `lib/stock/libro/explicacionDelValor.test.mjs`.)* El movimiento
físico se parte por el ORIGEN que declaró cada operación en el Libro de Stock
(`declararOrigenDeStock`, dentro de su transacción). La tabla vive en
`lib/stock/libro/explicacionDelValor.js` y un candado exige que cada valor de
`ORIGEN_STOCK` esté clasificado. La auditoría del 2026-09-30 leyó cada
escritor [código]:

- **Compras a proveedor** ← `COMPRA_PROVEEDOR`: la recepción de un pedido
  (`compras-proveedor/recibir/[id]`), declarado al abrir la transacción que suma
  el stock. Referencia: `PedidoProveedor.id`.
- **Ventas** ← `VENTA` (`pos-ventas/crear`), `CORRECCION_VENTA`,
  `ANULACION_VENTA` (pueden devolver stock). Referencia: `Venta.id` o
  `VentaCorreccion.id`.
- **Transferencias** ← `TRANSFERENCIA_ENVIO` (`crearTransferencia`: descuenta el
  origen), `TRANSFERENCIA_RECEPCION` (`confirmar-recepcion`: suma al destino y en
  el origen devuelve —o descuenta— la diferencia), `TRANSFERENCIA_CANCELACION`.
  Referencia: `Transferencia.id`.
- **Ajustes de stock** ← `AJUSTE_MANUAL`. Referencia: `AuditoriaStock.id`.
- **Altas, importaciones y bajas** ← `ALTA_PRODUCTO`, `ALTA_PRODUCTO_DESDE_STOCK`,
  `ALTA_AL_LISTAR_STOCK`, `IMPORTACION_PRODUCTOS`, `IMPORTACION_STOCK`,
  `PROMOCION_A_DEPOSITO`, `HERENCIA_DEL_DEPOSITO`, `ELIMINACION_PRODUCTO`,
  `LIMITES_STOCK` (estos dos últimos casi nunca mueven cantidad).
  `ALTA_PRODUCTO_DESDE_STOCK` e `IMPORTACION_STOCK` son solo del historial: sus
  rutas se borraron el 2026-12-27.
- **Otros** ← `RESET_OPERATIVO`, `ACTIVACION_DEL_LIBRO`, y cualquier origen que
  aparezca en el libro sin estar en la tabla (se muestra su nombre).
- **Sin clasificar** ← `SIN_ORIGEN`. No se reclasifica ni se infiere.

La **dirección** no sale del origen sino del delta físico de cada movimiento
(`posterior − anterior`, con la inexistencia en cero): una misma categoría puede
tener entradas y salidas, y se muestran por separado. Un movimiento que solo
cambia `enTransito` tiene delta cero y no entra: el tránsito sigue aparte.

**La plata:** una consulta agrupada por (producto, día, origen, dirección) trae
el delta exacto; cada grupo vale delta × el costo congelado de ese día —el
mismo de la valorización—. El redondeo se reparte dentro de cada producto y día
(al grupo de mayor valor) para que `Σ categorías = movimiento físico` cierre al
centavo. La API lo verifica en `explicacion.cuadra` e informa el mayor ajuste
en `desvioMaximoDeRedondeo`: con un libro continuo es de centavos; más que eso
delata una cadena que no suma, y la pantalla lo avisa. Los productos sin costo
no están en el movimiento físico del total y tampoco en su explicación.

**El detalle** de cada categoría es `/api/stock_locales/diario/movimientos` con
`categoria=`: paginado, cada movimiento con fecha, producto, delta, efecto con el
costo de su día y el documento (`origen` + `origenRef`, sin consultar la
operación). *(verificado en código y en PostgreSQL, 2026-09-30)*:

- **Σ filas = total de la categoría, al centavo.** El detalle corre la MISMA
  valorización que el resumen y toma, para cada (producto, día, origen,
  dirección), el importe ya repartido de esa parte; ese importe se reparte entre
  TODOS los movimientos de la parte (`repartirParteEntreMovimientos`: cada uno
  redondeado, y los centavos que faltan de a uno a los que el redondeo dejó más
  lejos de su valor exacto, a igual distancia al de `id` menor). Por eso el
  efecto de una fila no cambia según la página ni el orden en que se pide, y no
  hay fila de "ajuste de redondeo". La respuesta trae `totalDeLaCategoria`.
- **La cantidad se lee con la escala de SU momento**, no con la de hoy: la
  versión del Libro de Costos vigente en el instante del movimiento
  (`escalaDelMomento`) da unidad, factor, peso, modos y si la ubicación era
  depósito, y se escribe con el mismo `presentacionCantidadStock` de Stock
  Locales. Un pack x6 de ayer se sigue leyendo x6 aunque hoy sea x12. Sin
  versión del libro en ese instante, cae a la escala actual
  (`esDepositoDelMomento` en null).
- El pedido del detalle cuesta las 13 consultas del resumen más la página, una
  consulta con todos los movimientos de las partes que toca la página, y —solo
  en OTROS— la de orígenes presentes.

**Desde el 2026-10-01 la pantalla ya no usa ese detalle** *(verificado en
código)*. La ruta sigue existiendo para auditar, pero Valor del Stock explica el
capital y no copia los módulos: el detalle de cada operación es de su módulo.

- Arriba de las categorías dice que todo es **a costo** —"No son precios de
  venta"— y que cada operación cuenta el día en que cambió el stock de la
  ubicación, así que puede no coincidir con los reportes de cada módulo.
- **Transferencias** se abre y muestra UNA fila por transferencia, con su
  impacto a costo en la ubicación mirada, de dónde vino o hacia dónde fue, y
  cuándo se envió y se recibió o canceló. Sale de
  `/api/stock_locales/diario/transferencias` (`transferenciasDelValor`): los
  movimientos del libro que entraron en la valorización, agrupados por su
  documento (`agruparPorDocumento`), con el mismo efecto por movimiento que el
  detalle (`efectosDeLasPartes`). Por eso una transferencia enviada el 29 y
  recibida el 30 está el 30 en el destino, el signo es el del cambio físico de
  la ubicación —un envío resta, una diferencia devuelta suma— y la suma de las
  filas es la categoría al centavo (`cuadra`). Cuesta las 13 consultas del
  resumen, los movimientos de la categoría y las cabeceras de todas sus
  transferencias en una consulta. Cada fila lleva "Ir a transferencia" al
  detalle real (`/modulos/transferencias/[id]`) solo si el usuario tiene
  `transferencias.ver`.
- **Ventas** lleva al reporte de ventas con la ubicación y los días valorizados
  (`reportes.ver`); **Compras**, al historial de pedidos (`compras.ver`), que no
  recibe período. El importe es costo de la mercadería, no lo facturado ni lo
  pagado. **Ajustes, altas y bajas y otros** no tienen una pantalla que liste sus
  operaciones: quedan como resumen.
- **SIN_ORIGEN** se muestra como "Movimientos anteriores a la trazabilidad": el
  stock cambió antes de que el ERP registrara el origen. En el libro sigue
  siendo SIN_ORIGEN y la categoría de la API sigue siendo `SIN_CLASIFICAR`; no se
  reclasifica. No lleva fecha de inicio: no hay en la base una fuente que diga
  desde cuándo se registra el origen.

**No es plata que entró o salió:** una compra recibida aumenta el capital en
mercadería aunque no esté pagada. La conciliación con pagos, gastos, cobros y
caja es otra etapa [pendiente].

### La pantalla: Valor del Stock

**Desde el 2026-09-30 vive en Finanzas y se llama Valor del Stock**:
`/modulos/finanzas/stock-diario` —la ruta conserva el nombre viejo a
propósito—, en el menú Finanzas → Valor del Stock, y ya no aparece en el grupo
Stock *(verificado en código, `lib/menu/registry.js` y
`lib/menu/stockDiarioEnFinanzas.test.mjs`)*. El ítem lleva
`requiredFeature: "stockPorLocal"`, igual que Stock Locales.
La ubicación no cambió la autorización: la pantalla y su ítem piden `stock.ver`,
**no** `finanzas.ver`, igual que sus rutas de datos —que no se movieron, siguen
en `/api/stock_locales/diario/` con `stock.ver` y solo GET—. El grupo Finanzas
se ve con `finanzas.ver` o con `stock.ver`; quien tiene solo `stock.ver`
—ENCARGADO y DUEÑO_LOCAL por defecto— ve Finanzas con Valor del Stock como
única herramienta y ninguna de las de ventas, pagos o gastos, que siguen pidiendo
`finanzas.ver` en el menú, en su pantalla y en su ruta. Los importes que muestra
son cantidades por costos, que `stock.ver` ya ve producto por producto en la
columna Costo de Stock Locales. `/modulos/stock_locales/diario`, donde vivía
antes, solo redirige a la nueva con su dirección completa. Es el diseño móvil de
Figma (`EVJ2KvVCrY0oVSowfboymQ`, nodos 300:478 y 300:676), armado con las piezas
de las pantallas por período *(verificado en código,
`components/stock_diario/` y `lib/stock/libro/stockDiarioPantalla.js`)*:

- Día, Semana, Mes y **Año** se piden con `unidad` y `fecha`; **Otro** es el
  rango `desde`/`hasta` de la API, con `SunmiDateRangePicker`. Año es un chip
  opcional de `ChipsDePeriodo` (`conAnio`): las otras pantallas siguen con
  cuatro. Las flechas navegan con las puntas que devuelve el servidor, así que la
  semana es siempre la de Semana Operativa y la pantalla no calcula ninguna.
**Desde el 2026-10-01 es un tablero y NO muestra productos** (Figma
`EVJ2KvVCrY0oVSowfboymQ`, página "Finanzas · Valor del Stock · Dashboard móvil",
329-624 y 329-802). Regla de Emanuel: "Valor del Stock informa; los otros
módulos muestran el detalle". Se sacaron el buscador, la lista de productos con
su paginador, la evolución en renglones y el bloque de actividad física; sus
piezas (`FilaStockDiario`, `ResumenStockDiario`, `ResumenValorDelStock`) se
borraron. La API de la lista (`/productos`, `/producto`, `/movimientos`) sigue
existiendo *(verificado en código y con candado en
`components/stock_diario/stockDiarioMobile.test.mjs`)*. De arriba abajo:

- **La tarjeta del capital** (`CapitalEnMercaderia`): "Capital en mercadería" con
  la píldora A COSTO, el valor de ahora o el final, el cambio (final − inicial)
  con su % sobre la apertura —solo si la apertura es positiva—, la apertura, el
  **gráfico de evolución** y el tránsito aparte. El gráfico (`GraficoDeEvolucion`,
  SVG sin librerías) va de la apertura al cierre de cada día —de cada mes en el
  año— y su eje cubre como mínimo ±3 % de la apertura más un 10 % de aire, así
  un stock estable se ve plano.
- **¿Por qué cambió?** (`PorQueCambio`): una fila por causa —las categorías del
  movimiento físico, la revalorización y la reexpresión si hubo—, de mayor a
  menor |importe|, que juntas suman final − inicial al centavo. Cada una con una
  barra divergente desde el cero (a la derecha suma, en acento; a la izquierda
  resta, en gris; sin rojo ni verde) y el enlace a su módulo: Ventas, Compras,
  Stock (ajustes). Todas las filas reservan el mismo lugar para la acción, así
  las pistas miden lo mismo y las barras se comparan. Transferencias se abre con
  Ver/Ocultar y muestra sus transferencias. El pie dice cuándo cuenta una
  operación.
- **Atención** (`AtencionDelValor`), solo si hay algo: stock negativo (con
  enlace a Stock), productos sin costo (sin enlace: no hay una pantalla que lleve
  directo a corregir el costo de esos productos), período recortado y una cuenta
  que no cierra.
- No se habla de ganancia ni de pérdida. Sin costos históricos se dice por qué,
  sin ceros.
- Revisado a 360 px en tema claro sobre la app construida: sin desborde, sin
  errores de página, pistas de 208 px iguales en todas las filas.

### Un posible hueco de alcance en Transferencias (sin corregir)

*(Leído en código, no ejercido.)* En `app/api/transferencias/tablero/route.js`,
para un local que no es depósito el alcance base es `{ destinoId: vista.localId }`,
pero un `?destino=` en la URL lo pisa: `localPedido = destinoPedido || …`, y
después `{ ...alcanceBase, destinoId: localPedido }`. Si es así, un local podría
leer las transferencias hacia otro local pasando su id. Está fuera del alcance de
la API del Stock Diario y no se tocó; hay que confirmarlo ejerciéndolo antes de
corregirlo.

## Límites y Control de stock desde el MCP (2026-12-09)

*(Verificado en código y ejercido contra Postgres en
`scripts/pruebas-db/mcpStockLimitesYControl.mjs`.)* El MCP hace lo mismo que la
pantalla, por las mismas rutas o por rutas nuevas que usan las mismas funciones:

- **Límites en lote** — `configurar_limites_stock` y `deshacer_limites_stock`,
  en dos pasos, hasta 500 productos (`lib/stock/limitesEnLote.js`, rutas
  `stock_locales/limites/lote` y `limites/deshacer`, permiso `stock.editar`). Se
  guardan en `StockLocal.stockMin/stockMax`, en la unidad de la fila: en el
  depósito se piden en bultos y sueltas y se convierten con el embudo del modal
  (`limiteParaEnviar`, `factorPack`); en un local, en unidades. Se redondean a
  los dos decimales de la columna. **No hay campo de marca**: "por texto" usa el
  buscador de la caja. Una regla que la pantalla NO tiene: si el máximo queda
  menor que el mínimo —también contando el que ya tenía— el lote entero no se
  aplica. El deshacer devuelve solo los productos que siguen como los dejó la
  operación. Bitácora `stock.limites` / `stock.limites.deshacer`.
- **`contar_stock`** acepta `minimo` y `maximo` por renglón, en cualquier
  combinación, con o sin cantidad; los límites se aplican antes del conteo.
- **Control de stock** — `consultar_control_stock` (resumen, contados,
  pendientes, diferencias; paginado), `consultar_historial_controles` y
  `finalizar_control_stock` con `noContados` obligatorio (`poner_en_cero` |
  `dejar_como_estan`). Terminar ahora deja una fila en la Bitácora
  (`stock.control.terminar`), también desde la pantalla.
- **Deshacer la puesta en cero** — antes NO se podía: deshacer un conteo exige el
  control abierto y la puesta en cero ocurre al cerrarlo. Ahora
  `deshacer_conteo` con `controlId` usa `stock_locales/control/puestos-en-cero`:
  devuelve a cada producto lo que tenía al terminar, sumado a lo que se movió
  después, con auditoría `CONTROL_PUESTO_EN_CERO_DESHECHO`. No se deshace dos
  veces. El informe de diferencias del control terminado queda como se congeló.
- El listado (`stock_locales/listar`) desempata por id: con nombres repetidos el
  orden entre páginas era indefinido.

### Lo que corrigieron las pruebas reales (2026-12-09)

*(Verificado en código y ejercido por la ruta del MCP, con la validación del
esquema publicado, en `scripts/pruebas-db/mcpStockReversionYErrores.mjs`;
contrapruebas MS-3 a MS-10.)*

- **El deshacer de los límites devuelve `limitesConfiguradosAt`** al valor
  exacto de antes —`null` si nunca se había configurado—, junto con el mínimo y
  el máximo. La Bitácora del lote guarda la marca de antes y la de después.
- **`deshacer_conteo` trae el producto** como `{ id, nombre, ubicacion }` (el
  `id` es el `productoId` de las demás herramientas), en el deshacer de un
  conteo y en el de la puesta en cero, individual y masivo.
- **Un solo formato de cantidades**, `textoDeStock` en
  `lib/stock/control/controlStock.js`. Reemplazado el 2026-12-10 (ver abajo):
  "−2 bultos + 3 sueltas (−27 un)" se podía leer como −21.
- **Bultos para un producto sin pack no se interpretan**: en
  `configurar_limites_stock` el producto sale rechazado ("no tiene pack:
  mandalo en sueltas") y el lote no se aplica; en `contar_stock` el renglón sale
  rechazado y no se aplica nada del pedido. Antes los bultos se tomaban como
  sueltas.
- **La lista de no contados de `finalizar_control_stock` va paginada**, como
  `consultar_control_stock` (50 por defecto, hasta 200, orden por nombre con el
  id de desempate), con el resumen completo arriba. El `confirmacionId` cubre a
  TODOS los no contados: su huella lleva producto, stock y costo de cada uno, y
  un cambio en uno que no estaba en la página vista invalida la confirmación.

### Un solo criterio, sin recortes y sin ambigüedad (2026-12-10)

*(Verificado en código y ejercido por la ruta del MCP en
`scripts/pruebas-db/mcpStockCriterioYPaginas.mjs`; contrapruebas MS-11 a
MS-16. Sale de los controles #6, #7 y #8 del ERP de pruebas, reproducidos en
`erpazul_al`: los datos del ERP de pruebas no se leyeron.)*

- **Sobrantes y faltantes salen de una sola función**, `resumenDeDiferencias`
  en `lib/stock/control/controlStock.js`, vía `diferenciasDelControl` en
  `controlStockServer.js`. La usan `consultar_control_stock`,
  `consultar_historial_controles` y el informe de la pantalla
  (`/api/stock_locales/control/diferencias`). Antes el resumen del MCP sacaba
  los puestos en cero (por eso decía 0 y 0 en el control #6), y el historial y
  la pantalla los contaban. El MCP era el que estaba mal. La diferencia es
  contado − sistema: un puesto en cero con stock positivo es faltante y con
  negativo sobrante. Los signos del historial ya estaban bien.
- **El desglose**: `contadosAMano`, `puestosEnCero`, `revertidos` (los puestos
  en cero deshechos después, que se reconocen por la auditoría
  `PUESTO_EN_CERO_DESHECHO`) y `total`. Cada grupo trae productos, sobrantes,
  faltantes, sobrante, faltante, neto y sinCosto. Lo revertido no suma en el
  total ni en el impacto, ni en la pantalla: sus `totales` salen de la misma
  función. La lista de filas de la pantalla sigue mostrando la fila revertida,
  y la ruta la marca con `revertido: true`.
- **`deshacer_conteo` masivo sin recorte**: el resumen completo arriba
  (productos, unidades, porUnidad, costo, sinCosto y yaDeshechos) y el detalle
  paginado como `finalizar_control_stock`. El `confirmacionId` cubre a todos.
  Antes se cortaba en 1000.
- **Formato único**: primero las unidades con su signo y el desglose entre
  paréntesis sin signo. "−27 un (2 bultos y 3 sueltas)", "30 un (2 bultos y 6
  sueltas)", "−24 un (2 bultos)", "−4 un" en un local, "0 un", y "7 un" sin
  pack. Cada cantidad trae además `xPartes: { bultos, sueltas }` en positivo,
  solo cuando hay desglose; las unidades con signo van en el campo numérico.
- **Ningún corte callado**: cada lista del MCP pagina, o dice cuántos quedaron
  afuera (`lib/mcp/recorte.js`; candado `lib/mcp/recortesDicenCuantos.test.mjs`).
  El buscador del Control recorre sus páginas buscando un productoId; antes
  miraba solo las primeras 25.

## Cambios recientes
- 2026-12-31: fix(kit): el número del filtro elegido usa el color de su texto
- 2026-12-29: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- 2026-12-27: refactor(stock): se borran las dos altas de producto desde stock, sin uso
- 2026-12-19: fix(stock): un ajuste manual reintentado con la misma clave se aplica una sola vez (AUD-26)
- 2026-12-14: fix: control de stock escritorio — una sola diferencia por pregunta, y la tabla entra entera
- 2026-12-14: feat: control de stock — vista de escritorio desde 1024 px
- 2026-12-14: feat: control de stock — `control/productos` contesta también el costo por unidad
- 2026-12-09: feat(mcp): límites de stock en lote y control de stock completo
- 2026-12-02: feat: campo de fecha suelto y navegador de período pasan al kit
- 2026-12-02: feat: el kit suma insignia, botón ancho, cifra grande y encabezado de detalle
- 2026-11-11: refactor: las 8 cuentas de unidades que quedaban a mano piden a la pieza única — SIN VERIFICAR en pantalla
- 2026-11-05: feat: regla única de unidades, tanda 6 — stock divide con la pieza y el conversor de cantidades entra a ella
- 2026-11-04: feat: tercer nivel de empaque, tanda 8 — el suelto como un resultado más del POS
- 2026-11-04: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- 2026-11-04: feat: el ajuste, los límites y el conteo aceptan unidades + sueltos y el control valoriza al costo del suelto
- 2026-10-29: feat(stock-locales): filtros con la pieza del Control de stock, más En negativo y Stock alto (vista SIN VERIFICAR en pantalla)
- 2026-10-29: feat(control-stock): filtro "Stock alto" con máximos por categoría y ubicación (vista SIN VERIFICAR en pantalla)
- 2026-10-29: feat(control-stock): filtro "En negativo" en un carrusel de a cuatro (alto de la página 2 SIN VERIFICAR)
- 2026-10-27: revert: se saca la lectura con cámara del Control de stock — vuelve a 78c98a2
- 2026-10-27: fix(escaner): la cámara lee — zxing en todos los equipos, con el .wasm servido desde el sitio
- 2026-10-27: feat(stock): leer el código de barras con la cámara en Control de stock
- 2026-10-22: fix: tarjeta de stock — "Sin mín/máx", o solo el límite que existe, en vez de "mín Sin ajustar · máx Sin ajustar" (pantalla SIN VERIFICAR en navegador)
- 2026-10-22: fix: control de stock — el recuadro de la revisión carga siempre y los errores del listado dicen su motivo (causa en producción SIN CONFIRMAR; pantalla SIN VERIFICAR en navegador)
- 2026-10-22: fix: control de stock — cada conteo corrige el stock al aceptarlo, contra el stock vivo, y la reconstrucción de los conteos ya hechos (pantalla SIN VERIFICAR en navegador)
- 2026-10-21: fix: diferencias del control — Faltante y Sobrante en su renglón, y la cabecera del control en vez del segundo título (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock — terminar pregunta qué hacer con lo no contado, y "Terminar control" va en la cabecera (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: tarjeta de stock — el desglose en dos renglones y el recuadro que no desborda (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock — lo contado sale del chip, un código muestra solo ese producto y el texto se busca como en la caja (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: control de stock — "Está bien" queda guardado, botón Aceptar y el rótulo de sin contar (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: control de stock — la tarjeta lee la fila del local, revisión que corrige el stock y campos grandes (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock con el listado de Stock y el informe de diferencias (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: Control de stock es la pantalla de Stock con un campo "Contado" por tarjeta (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: Control de stock — con PIN se cuenta pero no se empieza ni termina, el encargado gestiona, y terminar pide confirmación (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: Stock encuentra por el código propio del local con el buscador de la caja
- 2026-10-17: fix: con un operador activo por PIN, el Panel deja de mostrar el total del día y Finanzas
- 2026-10-01: feat(finanzas): Valor del Stock como tablero móvil, sin lista de productos
- 2026-10-01: feat(finanzas): "¿Por qué cambió?" explica el capital y deriva a cada módulo
- 2026-09-30: feat(finanzas): Valor del Stock — "¿Por qué cambió?", el movimiento físico por origen real
- 2026-09-30: feat(finanzas): Valor del Stock — nacidos en el día, reexpresión por escala y ubicación del admin
- 2026-09-30: fix(stock): "1 bulto" y no "1 bultos", con una sola regla para Stock Locales y el Valor del Stock
- 2026-09-30: feat(finanzas): Stock Diario pasa a llamarse Valor del Stock y muestra la plata primero
- 2026-09-30: fix(stock): el Stock Diario lee la cantidad del libro con la presentación de Stock Locales
- 2026-09-30: fix(finanzas): Stock Diario en Finanzas se autoriza con stock.ver, no con finanzas.ver
- 2026-09-30: feat(finanzas): Stock Diario se muda de Stock a Finanzas
- 2026-09-30: feat(stock): cada movimiento del Libro de Stock nombra su documento
- 2026-09-29: feat(stock): Stock Diario móvil — la pantalla del diseño, sobre la API que ya existía
- 2026-09-28: fix(stock): el ajuste y los límites del peso fijo en el depósito van en piezas
- 2026-09-28: feat: declarar el origen de las escrituras de costo para el Libro de Costos
- 2026-09-28: feat(stock): API de solo lectura del Stock Diario
- 2026-08-25: fix(stock): mostrar packs y unidades en movil (#12)
- 2026-07-28: feat(productos): codigo de barras propio por ubicacion
- 2026-07-26: fix(security): cerrar fugas operativas entre ubicaciones
- 2026-07-26: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-23: feat(productos,proveedores): visibilidad depósito ↔ locales
- 2026-06-16: perf: paginar stock deposito en base de datos
- 2026-06-15: perf: paginar stock locales en base de datos
- 2026-06-15: perf: filtrar estados de stock locales en base de datos
- 2026-06-15: refactor: ordenar stock locales sin cambiar comportamiento
- 2026-06-15: perf: paginar stock locales en base de datos
- 2026-06-15: perf: filtrar estados de stock locales en base de datos
- 2026-06-15: refactor: ordenar stock locales sin cambiar comportamiento
- 2026-06-10: fix(fiambre): stock operativo del deposito en PIEZAS para fiambre fijo por pieza
- 2026-06-10: fix(fiambre): mostrar piezas reales en depósito y topar carrito por piezas
