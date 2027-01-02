# Compras a proveedor

> **Escrito a mano el 2026-08-10** sobre el commit `d20afa9`. **No lo genera
> `scripts/update-docs.js`**: este módulo no está en su `MODULO_MAP`, así que no
> se pisa solo. Si se agrega al mapa, este archivo se sobrescribe.

**Es el segundo camino que escribe el precio de costo maestro en producción**, y
el único de los dos que **no tiene candados propios**. Por eso se documenta
primero.

## Propósito

Armar, confirmar, enviar y recibir pedidos a proveedor, y que la recepción mueva
el stock y actualice el costo.

**No confundir con `pedidos`**, que a pesar del nombre es el pedido interno
local→depósito y trabaja sobre `PosTransferencia`.

## Entradas

**Pantallas** — `app/modulos/compras-proveedor/`: `page.jsx`, `nueva`, `[id]`,
`recepcion`, `pendientes`, `activos`, `historial`, `ganancia`.

Hay además un panel de entrada, `app/modulos/compras/page.jsx`, que no tiene API
propia: consume `GET /api/compras-proveedor/resumen` y exige `compras.ver`.

**Endpoints** (15 en total; los que cambian estado o dinero): `crear`,
`agregar-item/[id]`, `editar-item/[id]`, `eliminar-item/[id]`, `confirmar/[id]`,
`marcar-enviado/[id]`, `recibir/[id]`, `anular/[id]`.

## Crear un borrador desde foto, PDF o Excel

Desde `nueva` se elige el proveedor y se navega a la pantalla dedicada
`/modulos/compras-proveedor/importar`, que crea un borrador desde una foto, PDF,
XLSX o XLS. No es la pantalla de recepción ni modifica ese circuito:

1. `POST /api/compras-proveedor/importar/analizar` lee una foto/PDF con la misma
   configuración de Gemini que usa el sistema, o un XLSX/XLS de forma
   determinista con `xlsx`.
2. La pantalla muestra código, descripción, cantidad y unidad crudos, el costo
   vigente del sistema y el precio leído del papel en la misma escala. Si son
   distintos, exige elegir explícitamente cuál usar antes de crear el borrador;
   el valor sigue siendo revisable.
3. El vínculo intenta, en orden, un código o alias aprendido exacto y luego una
   terminación única del código (de mayor a menor precisión, hasta cuatro
   dígitos). Si el código aproximado es ambiguo no elige. El nombre solo ordena
   sugerencias y siempre exige confirmación humana.
4. Cada producto confirmado guarda para ese proveedor el código del papel y un
   alias normalizado de la descripción. Así una factura futura puede reconocer
   incluso un renglón sin código. Se recuerda el producto y la escala del precio,
   no se congela el importe numérico del catálogo.
5. `UN` se convierte a `BULTO` únicamente cuando `cantidad / factor_pack` es
   entero. Una división no exacta queda en unidades y exige revisión; `DI`, una
   unidad ausente o una cantidad no entera también bloquean hasta revisar.
6. Al confirmar, un pedido nuevo entra por el endpoint normal `crear` y queda en
   `BORRADOR`. Si ya se abrió un borrador, `importar/aplicar/[id]` suma las líneas
   al mismo pedido en una transacción, sin crear otro.

La recepción de un pedido ya enviado conserva otra regla: compara el comprobante
solo con las líneas de ese pedido. La importación de esta sección arma o amplía
un borrador y, por eso, busca dentro del catálogo autorizado del proveedor.

La primera versión no persiste el archivo fuente: lo usa para armar la revisión
y lo descarta. Tampoco toca stock, recepción, recetas fiscales, impuestos,
envío ni producción.

## Modelos

`PedidoProveedor`, `PedidoProveedorDetalle`, `ProductoBase`, `ProductoLocal`,
`StockLocal`, `Proveedor`, `GrupoDeposito`, `ProductoCodigoProveedor`.

Estados: enum `EstadoPedidoProveedor` (`prisma/schema.prisma:648`) — `BORRADOR`,
`CONFIRMADO`, `ENVIADO`, `RECIBIDO`, `ANULADO`.

## Reglas verificadas en código

- **Cada estado tiene su pantalla en `/[id]`** (2027-01-02). `ENVIADO` es recibir;
  recibido, o anulado después de recibido, `PedidoRecibido`; `CONFIRMADO` y
  `ANULADO` sin recepción, `components/compras-proveedor/PedidoConfirmado.jsx`, en
  el celular y en la computadora. `BORRADOR` se edita en `/nueva`. **[VERIFICADO]**
  - El anulado no tiene ninguna acción. Marcar como enviado y anular aparecen con
    `compras.crear`, el permiso de sus rutas; si la ruta rechaza, el motivo queda
    en la misma ventana.
  - Los botones del PDF, la prefactura y copiar van rellenos, del color de «Volver»
    (`secundarioRelleno` de `SunmiBotonAncho`).
  - Lo cuida `pedidoConfirmado.test.mjs`, montando la página en los dos anchos.
- **Cuánto vale un renglón sin recibir lo dice una función** (2027-01-02):
  `cuentaDelRenglon` (`lib/compras-proveedor/renglonDelPedido.js`), sobre
  `subtotalLinea`. La usan la pantalla, el texto y el PDF de la prefactura y el
  total de la ventana que se abre al guardar. Lo que va por pieza y se paga por
  kilo vale sus kilos; sin costo, o sin el peso de la pieza, no tiene importe y no
  suma. Antes la prefactura multiplicaba piezas por el costo del kilo. Lo cuida
  `scripts/pruebas-db/prefacturaPorPieza.mjs`. **[VERIFICADO]**
- **Pedidos pendientes trae `BORRADOR` y `CONFIRMADO`** (2027-01-02). Un
  confirmado sin enviar no estaba en ninguna lista. Se abre con «Ver pedido».
  Lo cuida `confirmadosEnPendientes.test.mjs`. **[VERIFICADO]**
  - Si el período elegido incluye hoy, la lista trae además todos los pendientes
    de antes, sin límite (`conLosDeAntes=1`); yendo para atrás, solo los del
    período. Lo cuida `pendientesDeAntes.test.mjs`, en los dos anchos.
  - Anular usa la misma ventana que la pantalla del pedido,
    `components/compras-proveedor/VentanaDeAnular.jsx`. Si la ruta lo rechaza o
    se corta la conexión, el motivo queda ahí y, al cerrarla, se vuelve a pedir
    la lista: puede haberlo anulado otro. Cerrar sin intentar no pide nada.
  - **En la computadora es el molde de Recibir mercadería**: las dos dibujan
    `components/compras-proveedor/BandejaDePedidosEscritorio.jsx` (la fila de
    arriba, el buscador con el resumen y la tabla de columnas fijas) y cada una
    pone sus palabras y sus botones. Trae todos, sin páginas, en los dos anchos.
  - El estado, el rojo y los días salen de `diasEsperando`, que cuenta días de
    calendario de Argentina: con más de siete dice "Antiguo · revisar".
  - El buscador de las dos bandejas es `lib/compras-proveedor/buscarPedidos.js`:
    `#1338` y `1338` encuentran lo mismo.
  - «Anular» y «Continuar pedido» piden `compras.crear`; «Ver pedido»,
    `compras.ver`. Lo cuida `pedidosPendientes.test.mjs`, montando la página.
- **Por el chat, una cantidad con coma no se redondea** (2027-01-02). El pedido va
  en enteros. `crear_pedido_proveedor` con 3,5 —kilos, piezas o bultos, con
  `productoId` o sin él— deja el renglón pendiente con el motivo y no crea nada.
  Antes, con `productoId`, guardaba 4 sin avisar. Si ya vino `unidad: "kg"` y el
  producto va por kilo, es fiambre o falta elegirlo, no vuelve a pedir la unidad;
  en un pack sí. Y la previsualización de anular
  dice lo mismo que la pantalla según el estado. Lo cuida
  `scripts/pruebas-db/pedirPorElChat.mjs`. **[VERIFICADO]**
- **Recibir mercadería muestra y suma todos los pedidos del período**
  (2027-01-02). Abre en la semana en curso, sin los de antes. Cada período se le
  pide a la base (`fechaPor=envio`, `todos=1` en `listar`), por la fecha de envío
  o la de creación si no tiene. Antes se pedían 200, la ruta cortaba en 50 y las
  semanas viejas salían vacías. Pedidos pendientes pide igual. Sin
  esos parámetros —Historial y el chat— `listar` sigue por fecha de creación y de
  a 50 como mucho. Lo cuidan `recibirTodosLosDelPeriodo.test.mjs` y
  `scripts/pruebas-db/bandejasDePedidos.mjs`. **[VERIFICADO]**
- **Solo se recibe un pedido `ENVIADO`** — `recibir/[id]/route.js:107`.
- **El destino del stock no viene del body.** El `depositoId` es siempre el
  depósito del grupo, y el destino real lo fija `creadoEnLocalId` desde el
  contexto autorizado — `crear/route.js:34-35` y `:92-95`.
- **El dinero nunca lleva `factor_pack`.** La fórmula económica está en
  `lib/compras-proveedor/calculoPedido.js`: `naturalezaLinea` (15) distingue
  FIAMBRE / KG / PACK / UNIDAD, y `subtotalLinea` (54) no mete el factor en el
  importe. El factor entra **solo** en la entrada de stock
  (`recibir/[id]/route.js:246`).
- **El fiambre se cobra por kg y, sin peso por pieza, no inventa subtotal** —
  `calculoPedido.js:64`.
- **El costo maestro se guarda en la escala del producto**: por bulto si
  `factor_pack > 1`, por kg para fiambre y kg — `costoMaestro.js:41-49`
  (`costoLineaAMaestro`).
- **El costo se divide con lo que vino gratis** (2026-12-31): lo que se pagó por
  el producto en la entrega —pagos y regalos, con impuestos y cargos— dividido
  por TODAS sus unidades, o sus kilos. 5 bultos a $59.718,55 más 1 de regalo:
  $49.765,46 el bulto. La cuenta es una, `dividirElCosto`
  (`lib/compras-proveedor/costoConRegalo.js`); quien necesita el número lo pide a
  `costoQueProponeElPapel`. `costoFactura` sigue siendo el precio del papel: con
  él se decide en qué viene y se controla que la cuenta dé el importe.
  - Divide solo el regalo que entró: lo que falta se descuenta primero del
    regalo. Por eso el cierre arma la conciliación con lo que está por recibir
    (`loQueEntraEnElCierre`), y si el costo aceptado ya no es el que da, vuelve a
    preguntar y no entra nada.
  - Los renglones siguen separados: el pago lleva el costo, el de regalo no
    pregunta nada. Un regalo de otro producto, o sin pago en la entrega, no toca
    ningún costo. Con los pagos en escalas distintas, o sin leer un papel, no se
    propone.
  - Lo cuidan `costoConRegalo.test.mjs` y `scripts/pruebas-db/costoConRegalo.mjs`,
    por la pantalla y por el chat. **[VERIFICADO]**
- **Facturado por kilo, el costo aceptado entra como costo del kilo** (2026-12-31).
  Con la cantidad del papel en kilos no hay bulto que decidir: `unidad` viene en
  null, y eso NO es "sin decidir". Lo que frena es solo una unidad que pide elegir
  (`requiereDecision`) — `precioDeLaLectura`, `lib/compras-proveedor/lecturaDelCierre.js`.
  Entre el 7/11 y el 31/12 el costo aceptado se perdía callado. **[VERIFICADO]**
- **Un costo aceptado que no va a entrar frena el cierre** (2026-12-31): si se
  aceptó en esta recepción y el cierre no lo escribiría, `recibir` dice qué
  producto es y no entra nada (`aceptadoQueNoEntraria`). Si después se movió la
  ficha, pide elegir de nuevo. No frena si se dejó el que tenía, si está en "No
  vino", bonificado o sin precio, si el papel no cierra, si hay un costo escrito a
  mano por el chat, si quien cierra no puede tocar ese costo, si viene en dos
  escalas, ni si el producto ya tiene ese costo. Lo cuidan
  `lecturaDelCierre.test.mjs` y `scripts/pruebas-db/costoAceptadoPorKilo.mjs`.
  **[VERIFICADO]**
  - Y siempre hay salida: si después de aceptar el renglón ya no tiene un precio
    que preguntar —hay que elegir en qué viene, falta leer un papel, los números
    pueden ser los de otra fila—, Corregir ofrece "Dejar el que tenía", sin
    marcarlo (`soloQuedaDejarElMio`, `lecturaDelCierre.js`). Un papel que no
    cierra o de una lectura anterior no frena. Lo cuida
    `scripts/pruebas-db/salidaDelFreno.mjs`. **[VERIFICADO]**
- **En lo que el depósito cuenta por kilo entran los kilos de la factura**
  (2026-12-31), vengan en la cantidad o en su columna, con los renglones del mismo
  producto sumados. Mandan los que cargó una persona, después los del papel, y el
  peso de referencia por pieza solo si a algún renglón le faltan: no se mezcla un
  pedazo del papel con la estimación. Sin tocar nada, con "Coincide", guardando
  Corregir igual o por el chat entra lo mismo, y con esos kilos se recalcula el
  peso promedio. Lo que "No vino" no suma ningún kilo. Por el chat, contar otras
  piezas que las del papel pide los kilos.
  `kilosDelCierre` y `kilosQueTraeElPapel`, `lib/compras-proveedor/cierreDeRecepcion.js`;
  lo cuida `scripts/pruebas-db/kilosDelPapel.mjs`. **[VERIFICADO]**
- **Lo pesado vale mientras valga el conteo** (2027-01-01): si se desmarca el producto,
  de una línea con papel entran las piezas y los kilos del papel, no los pesados. Lo que
  se factura en kilos y se pesó sin contar piezas es un conteo. La regla es una,
  `loContadoDelCierre`, para la lista, la hoja, el total a pagar, el cierre y el chat; los
  kilos dichos al confirmar por el chat valen. Las líneas sin papel siguen igual. Lo
  cuidan `scripts/pruebas-db/loContadoConRegaloYKilos.mjs` y
  `recibirMercaderiaEscritorio.test.mjs`. **[VERIFICADO]**
- **El motivo sigue al conteo** (2027-01-01): desmarcado el producto, al cerrar va en
  null, por la pantalla y por el chat, y la ruta de recibir vuelve a controlar la escala
  ("entrarían N unidades y el papel factura M"), que con un motivo no mira. Antes la línea
  quedaba recibida con "Faltante" y la cantidad del papel. Va en null y no se omite: lo
  que no viaja, la ruta lo deja como está escrito. Viaja lo contado y revisado, lo pesado
  sin contar piezas, lo que "No vino" y las líneas sin papel. Es la misma
  `loContadoDelCierre`; lo cuidan `scripts/pruebas-db/loDesmarcadoYLoDichoPorChat.mjs` y
  `recibirMercaderiaEscritorio.test.mjs`. **[VERIFICADO]**
- **Lo dicho al confirmar por el chat es un conteo, también en kilos** (2027-01-01): 0
  kilos es que no llegó nada, aunque el producto estuviera desmarcado, y entran 0; antes
  entraban los del papel. Al revés también: dichos unos kilos, un 0 contado antes ya no
  vale. Sin decir nada vale lo que lleva la recepción. `leerRecepcion`,
  `lib/mcp/herramientasCompras.js`; lo cuida
  `scripts/pruebas-db/loDesmarcadoYLoDichoPorChat.mjs`. **[VERIFICADO]**
- **Lo contado en 0 se ve en 0** (2027-01-01): papel 41 kg y 0 cargado, la lista dice
  "contaste 0 kg · falta 41 kg", queda en Distintas, y la ganancia y "A tus precios"
  cuentan 0; antes decía "41 kg" y "✓". Vale con los kilos en 0 y sin ninguna pieza, en un
  renglón o en dos, al guardar y al recargar. Al cierre no cambia nada: el 0 no viaja en
  `kilosDelCierre`, así que la pantalla le pasa a `filasConLoContado` lo que cargó la
  persona (`pesados`). Con piezas contadas y los kilos en 0 sigue como antes: esas
  piezas entran igual, con los kilos del papel o los estimados. `contadaEnCero`, `lib/compras-proveedor/costoConRegalo.js`; lo
  cuidan `loContadoALaVista.test.mjs` y `recibirMercaderiaEscritorio.test.mjs`. **[VERIFICADO]**
- **Lo recibido en 0 se ve en 0 en la compra ya recibida** (2027-01-01): cantidad 0 y $0
  en "Entró esto", en "A tus precios vale" y en la ganancia, se haya dicho en la pantalla o
  por el chat; antes mostraba lo del papel. Se recibió en 0 si el cierre no sumó nada al
  stock (`stockIngresado` en 0) **y** la línea quedó contada en 0. Con uno solo no se sabe,
  y sigue como siempre: las compras de antes del 2026-09-25, y los combos, no tienen
  `stockIngresado`, y una línea que nadie contó también suma 0. `seRecibioEnCero`,
  `lib/compras-proveedor/costoConRegalo.js`; lo cuidan
  `scripts/pruebas-db/loContadoEnCero.mjs` y `recibirMercaderiaEscritorio.test.mjs`. **[VERIFICADO]**
- **La vista previa del chat dice 0 con los 0 kilos ya cargados en la pantalla**
  (2027-01-01): `aIngresar` 0 y las dos diferencias, lo mismo que si se dice 0 por el chat;
  antes venía vacío. `leerRecepcion`, `lib/mcp/herramientasCompras.js`; lo cuida
  `scripts/pruebas-db/loContadoEnCero.mjs`. **[VERIFICADO]**
- **Al stock entra lo que se contó** (2026-12-31): papel 10 y contadas 8, entran 8;
  12, entran 12; 0, nada, aunque el papel traiga kilos. Vale por unidad, por bulto
  con o sin sueltas, por pieza, por kilo y sin factura; con regalo aparte, para los
  dos renglones juntos. Sin tocar nada o con "Coincide" entra lo del papel. La deuda
  es la del papel y la diferencia queda con su motivo.
  Desde el 2026-02-24 se estimaban al abrir, con lo pedido, y tapaban lo contado: las
  recepciones de antes no se corrigieron. Un producto comprado "por pieza" que no se
  mide en kilos no guarda kilos ni peso promedio.
  `kilosEstimados`, `lib/compras-proveedor/calculoPedido.js`; `kilosDelCierre`,
  `lib/compras-proveedor/cierreDeRecepcion.js`; lo cuidan
  `scripts/pruebas-db/loContadoEntra.mjs` y `loContadoConRegaloYKilos.mjs`, que usan
  la hoja de Corregir de verdad. **[VERIFICADO]**
- **El cero dicho por el chat** (2026-12-31): en lo que va por kilo,
  `previsualizar_confirmar_recepcion` dice 0 kilos y cuánto falta, y al confirmar
  queda contado en cero con su motivo. `leerRecepcion`, `lib/mcp/herramientasCompras.js`. **[VERIFICADO]**
- **Sin factura, lo que va por kilo se dice y se valoriza en kilos** (2026-12-31):
  los pesados, o lo contado por lo que pesa cada pieza —8 salames de 4 kg a $6.000
  son 32 kg y $192.000—. La hoja, la fila, el encabezado, el cierre y el pedido
  recibido salen de `cuantoSeValoriza`, `lib/compras-proveedor/gananciaDelDeposito.js`.
  Los kilos y el peso llegan en `sinComprobante`, `filasDeConciliacion.js`. **[VERIFICADO]**
- **Sin factura, el total a pagar lo calcula el ERP** (2027-01-01): lo
  que entra al stock por su precio de compra, puesto en el campo en la compu y en el
  celular. Cambia con lo contado mientras nadie escriba otro; borrarlo vuelve al
  calculado. El calculado no pide confirmar; el escrito a mano sí. Un producto sin
  costo, o con la escala dudosa, se nombra y ahí hay que confirmar; sin ningún costo
  viene vacío, nunca $0. El servidor lo vuelve a calcular con lo que recibe y, si no
  coincide, frena. Por el chat lo propone la previsualización, y `totalAPagar` lo cambia.
  - El precio es el costo de HOY del producto, salvo que una persona haya escrito
    otro en ese pedido. Nada guarda quién lo escribió: un precio que el producto nunca
    tuvo en el Libro de Costos lo escribió alguien; si el libro no llega hasta el día
    del pedido, vale el costo. `precioDeCompraDeLaLinea`,
    `lib/compras-proveedor/precioDeCompra.js`, con `escalaDelCosto`.
  - La deuda, el total y `totalFactura` salen de `importeDeLoQueEntra`. Con varios
    papeles y alguno sin total: lo que dicen los otros, más lo recibido de ése.
    `cuentaDelCierre`, `lib/compras-proveedor/cuentaDelCierre.js`; lo cuida
    `scripts/pruebas-db/totalCalculado.mjs`. **[VERIFICADO]**
- **Una boleta que no cierra no fija la deuda** (2027-01-01): si dice $913.000 y sus
  productos suman $5.679.200, se muestran los dos, viene puesto el que está más cerca
  de lo recibido a precio de compra, se puede cambiar y hay que confirmarlo. El
  servidor no la recibe sin eso, y el chat muestra lo mismo. La que cierra no cambia:
  la deuda es la de la factura. `losDosTotalesDelPapel`,
  `comprobante/lecturaGuardada.js`; lo cuida `scripts/pruebas-db/deudaConBoleta.mjs`.
  **[VERIFICADO]**
- **Lo que llega sin papel junto con una factura suma lo que entra** (2027-01-01):
  10 salames de 4 kg a $6.000 el kilo son 40 kg y $240.000, no $60.000. Con kilos
  pesados mandan ésos, y las sueltas se pagan. Si de alguno no se sabe el precio, se
  nombra y hay que confirmar el total. «No llegó» no entra ni suma, aunque antes se le
  hubieran contado sueltas; y escribir otra cantidad borra las sueltas y los kilos del
  conteo anterior. La pantalla y el chat arman lo que entra con `loQueSeMandaARecibir`
  (`cierreDeRecepcion.js`), y el chat manda `llegaronSinPapel`: antes entraba y no se
  debía. El costo de esas líneas no se toca. Lo cuidan
  `scripts/pruebas-db/sinPapelConBoletaDeposito.mjs` y `sinPapelConBoletaLocal.mjs`.
  Las deudas de antes no se corrigieron. **[VERIFICADO]**
- **Lo que "No vino" cuenta en "Distintas"** (2026-12-31), no en "Coinciden": el
  papel lo cobra y no entró. `pasaFiltro`, `lib/compras-proveedor/estadoDeLineaFacturada.js`. **[VERIFICADO]**
- **Por kilo sin peso de referencia en la ficha** (2026-12-31): si la cuenta del
  renglón da el kilo —la cantidad tiene decimales, o lo que cobra por cada uno está
  a menos de un 35 % del costo por kilo— la cantidad del papel son kilos: se compara
  y se propone el precio, y todo se dice en kg. Si no, falta el peso por pieza en la
  ficha, y la hoja lo dice; antes decía que faltaba saber el producto. El aviso
  "espera que lo peses" se va cuando alguien cargó los kilos, también en el pedido
  recibido: se compara el importe del papel contra esos kilos a tu costo.
  `kilosQueFacturaElRenglon`, `lib/compras-proveedor/comprobante/precioDeLinea.js`. **[VERIFICADO]**
- **Contar otras piezas cambia los kilos que nadie pesó** (2026-12-31): papel 10
  piezas y 41 kg, contadas 8, entran 32,8 —las contadas por lo que pesa cada una en
  ESE papel, no por el peso de la ficha—. El casillero Kilos lo muestra al momento,
  editable y con "estimado" al lado; con las 10 vuelven los 41. Si alguien escribió
  los kilos, mandan ésos cambien o no las piezas. Los que nadie escribió no se
  guardan como cargados por una persona: el cierre hace la misma cuenta.
  Donde el papel trae los kilos en la cantidad y no dice piezas (Das) no hay con qué
  recalcular: si se cuentan otras piezas que las esperadas, la hoja pide pesar.
  Antes quedaban los kilos del papel y se guardaban como pesados; esas recepciones
  no se corrigieron. `kilosDeLasPiezas`, `lib/compras-proveedor/cierreDeRecepcion.js`,
  para la hoja y para el cierre. **[VERIFICADO]**
- **Confirmar por el chat respeta lo elegido en la pantalla** (2026-12-31): un
  renglón contestado (`decisionVigente`) queda como se eligió, y solo lo cambia el
  costo dicho para ese renglón, que se avisa. `costoMasivo` vale para los que nadie
  contestó; sin decir nada va el más alto. Una elección que dejó de valer —cambió el
  papel, lo contado, el regalo o la ficha— cuenta como sin contestar.
  `costoDelRenglon`, `lib/mcp/herramientasCompras.js`; lo cuida
  `scripts/pruebas-db/precioYaContestado.mjs`. **[VERIFICADO]**
- **La ganancia es tu precio por todo lo que entra, menos lo que se pagó**
  (2026-12-31): 3 pagas a $21.000 y 1 de regalo, a $20.000, dan 80.000 − 63.000.
  La cuenta es por producto (`gananciaDelDeposito`), la misma en la lista y en el
  pedido recibido; con el costo dividido aceptado da cero. Lo que entra es lo
  contado —`loContado`, que pone `filasConLoContado` en cada dibujo— o, sin
  contar, lo del papel. "Ganás" es la resta de los dos importes que se ven, y abajo
  dice si lo gana el local o el depósito, según quién compró (2027-01-01).
  **[VERIFICADO]**
- **El estimado al pedir es el del día del pedido** (2026-12-31): lo pedido por el
  costo que tenía la línea antes de aceptar un precio (`precioPedidoPrevio`). Lo
  contado, los kilos pesados y lo agregado con el pedido ya enviado no lo
  cambian. La cuenta es una, `estimadoAlPedir.js`, y la muestran la bandeja y el
  detalle. En un pedido viejo con un precio aceptado dos veces, el primero ya se
  había perdido. **[VERIFICADO]**
- **La compra que nació de una factura no se estimó** (2026-12-31): su total, en "Por
  entrar", en la lista, en el detalle y en el chat, es el de la factura leída. Si el
  papel no trae total, se suman sus líneas, y la cantidad que el papel dio en kilos no
  se multiplica por el peso de la pieza —la 1309 daba $698.920 con una factura de
  $311.080—. El chat dice "20.2 kg". `loQueDicenLosPapeles`, `estimadoAlPedir.js`. **[VERIFICADO]**
  - Anulada dice lo mismo que antes (2027-01-02): cuentan las facturas que se
    anularon con el pedido —las escribe la Bitácora; en los viejos, por las
    fechas— y no una anulada antes. Lo cuida `scripts/pruebas-db/estimadoAlPedir.mjs`.
- **Con una foto que no se pudo leer se carga a mano sin borrarla** (2026-12-31):
  «Cargar a mano, sin papel» aparece debajo del papel cuando ninguno trajo renglones,
  abre las mismas filas que «Llegó sin factura» y la foto queda en el pedido.
  `sinPapel` en `app/modulos/compras-proveedor/[id]/page.jsx`. **[VERIFICADO]**
- **Sin ningún papel leído, Pedido recibido muestra todo lo que entró** (2027-01-01),
  haya nacido de un pedido o de una factura; con el papel leído, también lo agregado a
  mano que entró sin estar en él. El cartel de la foto sin leer tiene «Ver la foto», uno
  por foto. `PedidoRecibido.jsx`; lo cuida `recepcionCargadaAMano.test.mjs`. **[VERIFICADO]**
- **Al cerrar con una foto sin leer, la hoja habla de lo contado y no de una boleta**
  (2027-01-01): `nadaLeido` de `cuentaDelCierre` decide solo los textos; qué se exige y
  qué se guarda sigue saliendo de `sinBoletas`. **[VERIFICADO]**
- **En Corregir cada aviso sale donde se corrige** (2027-01-01): los de la cantidad, el
  motivo y el precio, dentro de su bloque; lo que no es de un bloque, al pie. La hoja va
  hasta ahí, y el aviso se va al corregir. `BLOQUE` en `HojaCorregirLinea.jsx`, que es el
  único mecanismo; lo cuida `avisosDondeSeCorrigen.test.mjs`. **[VERIFICADO]**
- **Los motivos van según el signo** (2027-01-01): de menos, Faltante, Dañado u Otro; de
  más, Sobrante u Otro, como en transferencias. Si se recuenta y el elegido ya no
  corresponde, se pide de nuevo; uno viejo guardado se ve como está hasta que se recuente.
  `lib/stock/motivosDeDiferencia.js`; lo cuida `motivoSegunLoContado.test.mjs`. **[VERIFICADO]**
- **Lo que solo se recibe en kilos se dice en kilos** (2027-01-01), se compre por bulto o
  por unidad: "Entra al stock 5 kg", "por kilo". Es `seDiceEnKilos`, y es solo para
  escribir: las cuentas siguen mirando `porKilo`. **[VERIFICADO]**
- **Corregir abre con lo que se contó** (2027-01-01), sin esperar la conciliación nueva:
  bultos, sueltas, kilos, motivo y detalle salen de los mapas de la pantalla, con uno o
  varios renglones, con factura y sin factura. Lo arma `loContadoDeLaLinea`, en
  `cierreDeRecepcion.js`, y es la única. Qué es un conteo lo dice `laContoAlguien`: con un
  "✓ Coincide" abre con lo del papel. Sin factura abre con lo que muestra la lista, y
  Desmarcar vuelve la línea a lo pedido en la lista y en la base. Lo cuida
  `recibirMercaderiaEscritorio.test.mjs`, en los dos anchos. **[VERIFICADO]**
- **Lo pesado sin contar las piezas se ve como un conteo** (2027-01-01): el papel factura
  41 kg, se pesan 33,5, y la lista dice "contaste 33,5 kg · falta 7,5 kg"; sale de
  Coinciden, y la ganancia y "A tus precios" salen de los 33,5. Antes decía 41 kg y "✓".
  Qué es un conteo lo contesta `loContadoDeLaLinea`, también para la lista
  (`recepcion/loContadoALaVista.js`). Corregir pide el motivo cuando los kilos escritos se
  apartan de los del papel más que la variación normal del proveedor
  (`seApartaDeLoNormal`, `estadoDeLineaFacturada.js`); adentro se ve y no lo pide. Con el
  producto en varios renglones se compara contra la suma, también sin pesar. Borrados los
  kilos, vale el papel. Lo cuidan `recibirMercaderiaEscritorio.test.mjs`, en los dos
  anchos, y `loContadoALaVista.test.mjs`. **[VERIFICADO]**
- **Con la cantidad vacía no se guarda** (2027-01-01): Corregir avisa en "Cuánto entró"
  —"Poné cuánto entró. Si no llegó nada, poné 0."— y "Entra al stock" dice "—". Antes
  guardaba sin contar y al cerrar entraba lo contado antes, o lo del papel. El 0 escrito
  pide el motivo y entran 0. Lo que el papel factura en kilos sin decir piezas se sigue
  guardando sin contarlas. `HojaCorregirLinea.jsx`; lo cuida
  `recibirMercaderiaEscritorio.test.mjs`, en los dos anchos. **[VERIFICADO]**
- **Un bulto incompleto se dice en unidades** ("6 u", "1 PACK x24 y 6 u"), nunca
  con decimales: `cantidadesEnTexto.js`. Las sueltas contadas sin papel también se
  nombran en la lista, y la diferencia las cuenta ("2 PACK x6 y 3 u · falta 3 u",
  `unidadesConSueltas`); en Pedido recibido, el precio al lado de bultos incompletos es
  "el bulto" y no "cada uno" (2027-01-01). Con bultos y sueltas juntos el bulto va con su
  nombre ("falta 2 PACK x6 y 1 u"), lo revisado también dice la presentación, y lo que va
  en kilos lleva "kg" (`textoDeLoQueFalta`). **[VERIFICADO]**
- **El papel que no cierra dice kilos en lo que va por kilo** (2027-01-01): "41 kg", y el
  precio "el kilo". Si la cantidad del renglón son kilos lo sabe la ficha, no la lectura,
  así que lo marca el servidor (`conLosKilosMarcados`, con `kilosQueFacturaElRenglon`) en
  la recepción y en la receta propuesta. Lo cuidan `papelSinCerrarEnPantalla.test.mjs` y
  `scripts/pruebas-db/kilosDelPapel.mjs`. **[VERIFICADO]**
- **Una foto que ya se usó dice en qué pedido está** (2027-01-01), si es de la misma
  ubicación: `avisoDeFotoRepetida`. En el mismo pedido, "ya está en la lista"; sin pedido,
  que ya está cargada; de otra ubicación no se dice cuál. Si no entró ninguna foto va solo
  el motivo (`mensajeDeLoSubido`). **[VERIFICADO]**
- **El margen nunca se toca desde compras**, pero el precio de venta **sí** se
  recalcula en todas las ubicaciones, usando el margen de **cada una** —
  `costoMaestro.js:11-14` y `:136`.
- **Un local que compra un producto del depósito no toca ningún costo** —
  `costoMaestro.js:105-112`, vía `puedeEditarCosto`. Es DEC-0002 aplicada acá.
- **Alcance por grupo Y por ubicación dueña** — `lib/compras/scope.js`,
  `ownerLocalIdDePedido` y `pedidoEnAlcance`.
- **Los papeles son de la ubicación de su pedido** (desde 2026-12-26): un
  comprobante es de la ubicación dueña de su pedido y, si no tiene pedido, de su
  `localOperativoId` (`comprobanteEnAlcance`, `comprobantesDeLaUbicacion` y
  `pedidoDeLaUbicacion`, en `lib/compras/scope.js`). Desde otra ubicación, toda
  ruta de comprobantes, de recepción y de conciliación contesta lo mismo que con
  un número inexistente. Siguen siendo de toda la empresa la receta de lectura
  del proveedor y el control de factura repetida, que frena igual pero de una de
  otra ubicación solo dice que ya está cargada: al leer, al subir, al preparar y
  al confirmar por el chat lo decide `avisoDeRepetida` (2026-12-27). Lo cuidan
  `app/api/compras-proveedor/losPapelesSonDeSuUbicacion.test.mjs` (una ruta
  nueva sin la regla) y `scripts/pruebas-db/papelesPorUbicacion.mjs` (cada
  puerta, contra Postgres). **[VERIFICADO]**
- **Sin línea en el pedido no se decide el precio** (2026-12-27): ni aceptar el
  del papel ni dejar el propio, en un papel sin pedido o con un producto que no
  está en el pedido. Contesta 409 con el motivo y no guarda la decisión
  (`aceptarPrecioServer.js`; vale para la ruta, marcar revisada y el cierre).
- **Lo que una línea sumó al stock queda congelado en la línea** (desde
  2026-09-25): `PedidoProveedorDetalle.stockIngresado` es la misma variable que
  `recibir/[id]` pasa al `increment` de `StockLocal`, y `stockIngresadoUnidad`
  (`UNIDAD` / `KG` / `PIEZA`) sale de la rama que lo decidió
  (`lib/compras-proveedor/stockIngresado.js`). Un 0 con unidad es "este cierre
  le sumó 0 al stock", tanto para la línea declarada en 0 como para la que no
  vino en el cuerpo del cierre; NULL es "no hay hecho de stock congelado
  utilizable": un combo o una compra recibida antes de esa fecha, y **no se
  reconstruye** con el producto de hoy. Solo el cierre lo escribe — censo en
  `lib/compras-proveedor/stockIngresado.test.mjs` — y
  `scripts/pruebas-db/recepcionCompras.mjs` lo compara contra el delta real del
  stock. **[VERIFICADO]**

  **Definición canónica:** `stockIngresado` es el delta que esa línea aplicó a
  `StockLocal` durante la recepción — el movimiento que registró el ERP. **NO**
  es la cantidad que físicamente llegó del proveedor: ninguna declaración lo
  prueba, porque una línea que nadie tocó se declara con lo pedido o con lo que
  dice el papel, y "no llegó" viene marcado de entrada. Finanzas y el snapshot
  lo leen como "esta recepción agregó X al stock", no como una comprobación
  física independiente. **[DECIDIDO 2026-09-25]**

## Dependencias

Productos, stock, precios (`lib/precios/precioDesdeMargen.js`,
`propagarCostoALocales.js`), combos (`lib/combos/guards.js`), visibilidad,
proveedores.

**Y al revés:** el módulo de listas de proveedor depende de `costoMaestro.js` y
`calculoPedido.js` para no reinventar la conversión. Tocar esos dos archivos toca
los dos módulos.

## Candados

La importación agrega `lib/compras-proveedor/importacion/*.test.mjs` para el
parser tabular, el contrato del lector visual, los vínculos exactos y por sufijo,
los alias persistentes, la elección entre ambos precios, la conversión de
cantidades y la suma sobre un borrador existente. La sonda
`scripts/sonda-importar-pedido-desde-archivo.mjs` recorre la pantalla dedicada en
escritorio y celular con datos sintéticos y bloquea escrituras no interceptadas.

### Cómo se corre la sonda, sin credenciales de nadie

La sonda hace login REAL contra `/api/login`: no firma tokens ni inyecta
cookies, para que lo que mide sea la aplicación y no una maqueta. El usuario con
el que entra es dedicado y se asegura antes de correrla:

    DATABASE_URL=<la de desarrollo>  node scripts/usuario-de-sonda.mjs --clave <una generada al vuelo>
    node scripts/sonda-importar-pedido-desde-archivo.mjs --base http://localhost:3111 \
      --usuario sonda@local.test --clave <la misma>

**El `.env` de desarrollo trae `?schema=` VACÍO.** Cuando el cliente de Prisma
carga el archivo por su cuenta lo tolera, pero pasado como variable de entorno
llega tal cual y Postgres contesta «un identificador delimitado tiene largo
cero». Hay que sacar el parámetro vacío antes de exportarlo.

**Contra desarrollo, nunca contra producción**: hace login y toca la interfaz.

### Qué afirma, y qué encontró

89 afirmaciones. Además del recorrido de siempre —reintento, macheo, los dos
precios, el ranking del selector, los dos guardados— ejerce el panel
conversacional entero, que la receta releyó las COLUMNAS y no solo las escalas,
que el renglón sin cantidad aparece nombrado como no enviado, el bloqueo por
importe incoherente con sus botones de corrección, y los dos anchos sobre esas
dos formas nuevas.

Encontró tres cosas que los 4.289 candados no veían:

1. **La tolerancia de redondeo se calculaba sobre la cantidad del pedido.** Con
   un pack, esa cantidad es más chica que la del papel y el margen quedaba corto:
   una factura con bonificación se bloqueaba sola por tres centavos.
2. **El panel del proveedor desaparecía al revisar**, y con él el control del
   formato — justo cuando alguien se da cuenta de que se leyó mal.
3. **Remapear sin mapear la columna de código** pierde el vínculo por código: una
   línea que se machaba sola dejaba de macharse.

`lib/compras/scope.test.mjs` cubre el alcance. El resto del armado histórico aún
mantiene la deuda indicada abajo.

`calculoPedido.js`, `costoMaestro.js` y `textoPedido.js` **no tienen tests
propios**. La única cobertura es indirecta: `lib/precios/margenNoSeDeforma.test.mjs`
los lee **como texto** para verificar que deleguen la fórmula, lo cual detecta que
alguien copie la fórmula pero no que la fórmula esté mal.

**Es la superficie con menos candados de todo el dominio de compras, y es la que
escribe costos en producción.** Está en el roadmap como deuda 2.

## Deuda e inconsistencias

- Sin candados (arriba).
- Sin documentación hasta este archivo.
- `app/api/proveedores/eliminar/route.js:29` cuenta **solo** `ProductoBase` antes
  de borrar un proveedor. `Proveedor` tiene además relaciones a `PedidoProveedor`,
  `ProductoCodigoProveedor` e `ImportacionListaProveedor`
  (`prisma/schema.prisma:251-253`). Un proveedor sin productos pero con pedidos o
  con importaciones aplicadas **hoy pasa el chequeo**. **[DUDA]** — no se leyó el
  `onDelete` de esas tres relaciones.
- **Relevado al congelar `stockIngresado` (2026-09-25), sin corregir a propósito:**
  - ~~**El freno de costo del pedido 242 no puede saltar.**~~ **Corregido el
    2026-09-25.** El `select` de la base en `recibir/[id]` no traía
    `precio_costo`, así que las tres defensas del costo comparaban contra cero
    desde el 2026-08-11. Ahora lo trae; el cierre reconoce como aceptado el
    costo que `aceptar-precio` dejó en `costoFinalUnitario` del renglón —la
    pantalla no manda `costosAceptados`—, y el freno solo corre sobre líneas
    que van a escribir costo. "Dejar el que tenía" VIGENTE —leído con
    `decisionVigente`, no con la última decisión del producto— excluye esa
    línea de escribir costo por `costosQueNoSeTocan`, así que tampoco frena.
    Lo ejerce `scripts/pruebas-db/frenoDeCosto.mjs` contra Postgres, con sus
    contrapruebas FC-1 a FC-8. **[VERIFICADO]**
  - ~~**Queda sin salida un caso:** papel igual a la línea y catálogo movido
    después.~~ **Corregido el 2026-09-26.** La conciliación marca la fila con
    `catalogoMovido` —`elCatalogoSeMovio`, la misma `decisionDeCostoSugerida`
    del cierre con la variación vigente del proveedor, comparando el papel
    contra el costo maestro de hoy (`costoMaestroHoy`)—, y la hoja pregunta con
    las dos opciones de siempre mostrando ese costo como "Tenías". Dejar el que
    tenía excluye la línea; aceptar guarda la decisión también en este caso
    (antes no la guardaba porque papel y línea eran el mismo número) y el
    cierre escribe lo aceptado. Una baja grande contra el catálogo sigue sin
    poder aceptarse de un clic, como siempre. Casos M-A a M-E de
    `frenoDeCosto.mjs`, contrapruebas FC-7 y FC-8. **[VERIFICADO contra Postgres]**
  - ~~**La carrera entre decidir y cerrar.**~~ **Corregida el 2026-09-26.**
    `DecisionDePrecioProveedor.costoMaestroObservado` —Decimal(12,2), la escala
    de `ProductoBase.precio_costo`— guarda el costo maestro crudo que
    `aceptar-precio` leyó del catálogo al decidir, en las dos respuestas. No es
    `precioPropio`, que sigue siendo el costo de la línea. Una decisión vale
    solo si el catálogo sigue en ese número, al centavo y sin tolerancia
    (`mismoCatalogoQueAlDecidir`): la hoja la da por vencida y vuelve a
    preguntar contra el catálogo de hoy, y el cierre no toma como autorizada
    una aceptación cuya decisión es de otro catálogo. Las decisiones
    anteriores a la columna quedan en NULL, no se rellenan y no valen: la hoja
    vuelve a preguntar. Casos N1 a N8 de `frenoDeCosto.mjs`, contrapruebas FC-9
    a FC-13. **[VERIFICADO contra Postgres]**
  - **Lo que la protección no cubre:** una pantalla abierta ANTES de que el
    catálogo cambie todavía manda en `costosExcluidos` la exclusión de un
    "dejar el que tenía" vencido, y el servidor no la distingue de una
    exclusión a mano. Excluir no escribe, así que el catálogo nuevo queda
    intacto (N5). Y una aceptación vencida cuyo costo cae dentro de la
    variación del nuevo catálogo se escribe por la regla normal, que no
    necesita autorización. **[VERIFICADO contra Postgres el primero; en código
    el segundo]**
  - **La pantalla manda en `costos` el costo de cada línea tal como estaba al
    cargar el pedido**, y aceptar un precio en Corregir no la recarga. Si se
    cierra sin recargar, el cierre escribe el costo viejo en la línea y el
    precio aceptado no llega al catálogo, sin frenar. Recargar la pantalla lo
    evita. **[VERIFICADO en código, no ejercido en pantalla]**
  - Sin `fisicas`, las `unidadesSueltas` no suman al stock: entra
    `cantidadRecibida × factor`. **[VERIFICADO en código]**
  - `precioCosto` de la línea se reescribe sobre un pedido RECIBIDO desde
    `comprobantes/aceptar-precio` y `comprobantes/vincular`: su guarda es
    `comprobante.confirmadoEn`, y ninguna ruta de compras la escribe.
    **[VERIFICADO en código]**
  - Un combo con cantidad no guarda `cantidadRecibida`: sale del bucle antes.
    **[VERIFICADO]**
  - Un producto por kilo comprado por bulto y cerrado sin pesar entra por la rama
    de unidades en una fila que el depósito cuenta en kilos; hoy se congela como
    `UNIDAD`, que es lo que pasó. **[VERIFICADO]**

## Fuentes

`app/modulos/compras-proveedor/**`, `app/api/compras-proveedor/**`,
`app/modulos/compras/page.jsx`, `lib/compras-proveedor/{calculoPedido,costoMaestro,textoPedido}.js`,
`lib/compras/scope.js`, `prisma/schema.prisma`. Enumerado con `git ls-files`.
