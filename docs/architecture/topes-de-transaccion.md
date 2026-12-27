# Topes de las transacciones de las herramientas que escriben en lote

Relevado el 2026-12-09, a raíz del vencimiento de `corregir_codigo_proveedor` en
producción (16 operaciones sobre Arcor: 6966 ms contra el tope de 5000 ms de
Prisma, tres veces). El candado es `scripts/pruebas-db/topesDeTransaccion.mjs`:
corre cada herramienta con el máximo que deja su esquema, mide cada transacción
interactiva que abre (`scripts/pruebas-db/lib/medirTransacciones.mjs`) y falla
si alguna pasa de la mitad de su propio tope. Corre sola (`CORREN_SOLAS`).

**Desde el 2026-12-21 no cronometra: cuenta.** Con reloj, dio rojo 4 de 5
veces con la máquina cargada. De cada transacción cuenta tres cosas:

- las sentencias que manda a Postgres y las filas que recibe, con el
  pasamanos del protocolo `lib/contadorDeConsultas.mjs`;
- las llamadas a funciones de `lib/` y `app/`, con la cobertura precisa de V8
  (`lib/contadorDeLlamadas.mjs`).

Esas cuentas se pasan a milisegundos con `COSTO_MS` (1 ms por sentencia, 0,07
por fila y 0,00012 por llamada). Los costos se calibraron por mínimos
cuadrados sobre 620 transacciones de dos corridas con la máquina quieta, en la
sesión de desarrollo. El estimado se compara contra la mitad del tope, como
antes. Las sentencias y las filas salen idénticas entre corridas, y las
llamadas varían hasta un 3 % solo en `confirmar_recepcion`. Además exige que
ninguna transacción se solape con otra, para que las cuentas sean de cada una.

Peores estimados medidos ese día: `confirmar_recepcion` 5.088 de 30.000 ms,
`corregir_codigo_proveedor` 2.262 de 15.000 y `actualizar_costos_masivo`
13.373 de 120.000. Las duraciones de abajo son mediciones con reloj de su
fecha y quedan como historia.

## Qué era lo lento en corregir códigos — verificado en código y medido

El plan (`planificarCorreccion`) reconstruía el índice de códigos del proveedor
—todos sus vínculos— una vez POR VÍNCULO, en cada operación: en `deP` (quitar,
reemplazar) y en `avisosDeFormaCorta` (agregar). Cuadrático en la cantidad de
vínculos, multiplicado por las operaciones. No eran consultas: era CPU adentro
de la transacción. Ahora el índice se arma una vez por operación
(`formasEnElIndice`). La consulta de códigos (`consultarCodigos`) tenía lo mismo
y se arregló igual.

Medido sobre 1.500 vínculos con prefijo "10", previsualizar / aplicar:

- antes: 1 operación 5,5 s / 5,0 s (vencía); 8 operaciones 19,7 s / 20,6 s
  (vencía); 16 operaciones 38,4 s / 39,0 s (vencía); 100 operaciones 258 s /
  270 s (vencía).
- después: 1 operación 0,15 s / 0,16 s; 16 operaciones 0,30 s / 0,25 s; 100
  operaciones 1,1 s / 1,3 s.

El tope quedó escrito (`OPCIONES_TX_CORRECCION`: 15 s, `maxWait` 5 s), para la
corrección y su deshacer.

## Lo que mide el candado — medido el 2026-12-09 en la sesión de desarrollo

Peor transacción de cada herramienta, al máximo de su esquema, contra su tope:

- `corregir_codigo_proveedor`, 100 operaciones sobre 1.500 vínculos: 1,3 s de 15 s.
- `deshacer_correccion_codigo`, esas 100: 0,2 s de 15 s.
- `actualizar_costos_masivo`, 500 productos: 17 s de 120 s.
- `actualizar_precios_masivo`, 500 productos: 4,3 s de 120 s.
- `crear_pedido_proveedor`, 300 renglones: 1,9 s; tenía el tope por defecto
  (5 s) y quedó escrito en 20 s (`OPCIONES_TX_CREAR`).
- `armar_pedido_deposito`, 100 renglones: 0,6 s de 5 s.
- `unificar_productos` y `deshacer_unificacion`, 10 duplicados: 0,2 s de 60 s.
- `contar_stock`, 200 renglones: una transacción por producto, la peor 0,04 s de
  5 s (la llamada entera tarda 45 s: ver abajo).
- `deshacer_conteo`, 100 productos: una por producto, la peor 0,2 s de 5 s.
- `cambiar_presentacion` y su deshacer, 100 productos: 1,8 s de 60 s.
- `finalizar_control_stock` con `poner_en_cero`, el local entero (~2.100 no
  contados): 0,7 s de 120 s; y su deshacer (`deshacer_conteo` con `controlId`),
  3 s de 120 s (agregados el 2026-12-09).
- `configurar_limites_stock` y `deshacer_limites_stock`, 500 productos: 0,8 s
  de 30 s (`OPCIONES_TX_LIMITES`).

Agregadas el 2026-12-10 con las herramientas de compras desde el chat:

- `editar_pedido_proveedor`, 300 cambios y 300 altas en una llamada: la peor
  0,01 s de 5 s; y 300 bajas en otra: una transacción por baja, la peor
  0,01 s de 5 s. Usa las rutas de la pantalla renglón por renglón (editar,
  agregar y eliminar ítem), así que la llamada tarda 3 a 4 s.
- `cambiar_estado_pedido_proveedor`, un pedido de 300: 0,006 s de 5 s.
- `confirmar_recepcion`, 300 renglones del papel con el costo elegido en cada
  uno: hasta el 2026-12-10 la peor era 1,4 s de 5 s, en 152 transacciones (la
  de cada precio aceptado y la de recibir). Desde el lote (ver abajo) es UNA:
  las 300 elecciones y el cierre, 3,9 s de 30 s (`OPCIONES_TX_CIERRE_CON_PRECIOS`,
  en `lib/compras-proveedor/recepcion/cierreConPrecios.js`). El candado exige
  además que sea una sola, con ese tope.

## confirmar_recepcion en lote y todo o nada — medido el 2026-12-10

Qué era lo lento, medido sobre un pedido de 300: cada elección de costo pasaba
por la ruta `aceptar-precio` de la pantalla, y cada llamada volvía a cargar el
universo del proveedor (`cargarContexto`, ~115 ms) y la conciliación entera
del pedido (`cargarConciliacion`, ~250 ms) para decidir UN renglón: ≈113 s de
los 127 s del aplicar. Además cada elección era su propia transacción, así que
un fallo o un corte después de la elección 249 dejaba 249 elecciones guardadas
con la recepción sin confirmar — comprobado provocando el fallo en el renglón
250 y un vencimiento, con el código de antes.

Ahora `recibir/[id]` acepta `decisionesDePrecio` (solo lo manda el MCP) y en
UNA transacción guarda las elecciones con `aceptarPreciosEnLote` —que lee una
vez lo que no depende del renglón y valida cada una con `planDeAceptacion`, la
misma función que usa la ruta de la pantalla— y después corre el mismo cierre
de siempre (`cerrarLaRecepcion`, con el cliente de la transacción). Si una
elección no pasa, si el cierre frena o si la transacción vence, no queda nada.

Duraciones del aplicar, antes y después (previsualizar: 0,1 a 0,5 s en los dos):

- 16 renglones: 5,0 s → 0,8 s con costo masivo; 4,5 s → 0,6 s por renglón.
- 100 renglones: 29,7 s → 2,1 s masivo; 30,3 s → 1,8 s por renglón.
- 300 renglones: 134,8 s → 6,3 s masivo; 126,5 s → 4,4 s por renglón.

**2026-12-11, en Actions dio rojo:** 300 masivo tardaba 11,0–11,7 s contra el
tope de 10 s de la prueba (aquí, 7,5 s). Medido con el registro de sentencias
de Postgres (verificado): la transacción grande hacía 4.907 sentencias a ~1,6 ms
cada una y el tiempo sigue a esa cuenta. Sobraban ~2.100 lecturas renglón por
renglón —el renglón del papel, sus hermanos, la línea del pedido antes de
escribirla y las cuatro que `actualizarCostoRealProducto` hace por producto—, y
ahora cada una es una consulta para todos. Quedaron 2.814 sentencias; lo que
queda son escrituras, una por fila, y la lectura de la auditoría antes de cada
update. En esta máquina, 300 renglones: 7,5 → 5,4 s masivo y 5,4 → 3,9 s por
renglón; lo escrito es idéntico al de antes en las 8 situaciones de la prueba.

Que masivo tarde más que "por renglón" no es el camino: en la prueba "por
renglón" acepta el papel en la mitad de los renglones y deja el costo del ERP
en la otra mitad, así que cambia 150 costos y masivo cambia 300. Cada costo que
cambia son unas siete escrituras más (el producto, su ubicación, la línea del
pedido, el renglón del papel y sus lecturas de auditoría).

Lo prueba `scripts/pruebas-db/confirmarRecepcionEnLote.mjs` (duración, el
fallo en el renglón 250, el vencimiento, y un gemelo hecho por las rutas de la
pantalla que tiene que quedar igual), con las contrapruebas MC-12 (elecciones
fuera de la transacción) y TT-4 (el tope).

Lo que NO cambió: la pantalla. La hoja de Corregir guarda cada elección en el
momento con `aceptar-precio`, que sigue recargando el universo y la
conciliación en cada clic (~0,4 s por clic sobre 300 renglones), y una
elección guardada queda aunque nadie confirme: es a propósito, para que la
hoja sobreviva a un refresco. No se tocó.

## Confirmar la recepción de una transferencia — medido el 2026-12-24

`transferencias/confirmar-recepcion` venció en producción el 2026-12-23 (5.022
ms contra los 5.000 de Prisma): leía tres veces por renglón adentro de la
transacción, y una más por cada sobrante cuando el origen no permite stock
negativo. Ahora lee los productos y el stock de las dos puntas de una sola vez,
y el tope quedó escrito (`OPCIONES_TX_RECEPCION`: 30 s, `maxWait` 10 s). No
puede pasar de la mitad del margen de 60 s de Azul Chat (`frontera.test.mjs`).

Con 150 renglones, 30 diferencias y un producto agregado: de 525 lecturas a 29,
las mismas 29 que con 15 renglones. Lo que queda por renglón son escrituras. Lo
prueba `scripts/pruebas-db/recepcionGrande.mjs`, que cuenta lecturas y no
cronometra; lo escrito es idéntico al de antes en las doce tablas comparadas.

## Cancelar y enviar una transferencia — medido el 2026-12-24

El mismo defecto, antes de que fallara en producción. `transferencias/cancelar`
(y la recepción con todo en 0, que termina en el mismo `cancelarRemito`) y
`pos-transferencias/enviar` leían por renglón con el tope de 5 s. Ahora leen de
una sola vez con `productosDelLocalPorBase` y usan `OPCIONES_TX_RECEPCION`; los
productos que el destino no tiene se dan de alta juntos (`crearTransferencia`,
que también usa la venta interna).

Lecturas con 150 renglones, antes y ahora: enviar 431 y 31; cancelar el remito
de una venta 366 y 38; cancelar el de un pedido 288 y 20; todo en 0, 340 y 42.
Las de ahora son las mismas con 15 renglones. Lo prueba
`scripts/pruebas-db/cancelarYEnviarGrande.mjs`; lo escrito es idéntico al de
antes en las trece tablas comparadas.

## Recibir una compra a proveedor desde la pantalla — medido el 2026-12-24

Tampoco había fallado. El cierre de la pantalla (`cerrarLaRecepcion`, en
`compras-proveedor/recibir/[id]`) corría con el tope de 5 s de Prisma; ahora usa
`OPCIONES_TX_CIERRE_CON_PRECIOS`, el mismo del chat (30 s, a lo sumo la mitad
del margen de 60 s de Azul Chat: `frontera.test.mjs`).

Lecturas del cierre con 150 renglones, antes y ahora: en el depósito 593 y 81;
en un local 788 y 80. Las de ahora son las mismas con 15 renglones. Eran dos
cosas:

- En un local, el producto del local y su costo se leían por renglón. Ahora
  salen de `precargarCostoReal`, igual que en el depósito. La ubicación que el
  local no tiene se crea al llegar a su renglón (lo que no vino no se da de
  alta) y se anota en la precarga con `conSuUbicacion`.
- En los dos, la Bitácora leía cada producto antes de cada cambio de costo.
  Ahora esos "antes" se leen juntos (`precargarAntes`, en el interceptor); solo
  cambia para quien lo pide. Adentro de una sesión de prueba del chat la captura
  de la prueba sigue leyendo fila por fila.

Lo prueba `scripts/pruebas-db/compraGrande.mjs`; lo escrito es idéntico al de
antes en las catorce tablas comparadas, con la Bitácora y los libros.

Al probarlo apareció un defecto anterior: los renglones del pedido se leían sin
orden, y con un producto en dos renglones de distinto costo quedaba el del que
Postgres devolviera último (reproducido sobre `4cd6a94`). Ahora se leen en el
orden en que se cargaron y queda el del último.

## Lo que NO mide todavía, y por qué — inferido del código, sin medir

Leído en el código, sin correrlo al máximo; queda para la próxima tanda:

- `procesar_lista_precios` (2.000 renglones): sus transacciones tienen topes de
  60 s y 300 s y escriben en lote (`escribirEnLote`); lo mide aparte
  `listasRendimiento.mjs`, que no es parte de la corrida.
- `deshacer_lista_proveedor`: desde el 2026-12-27 escribe en lote y con el tope
  de aplicar (`OPCIONES_TX_LISTA_ENTERA`, 300 s). Medido con
  `listasRendimiento.mjs --escala 5`: 933 productos en 0,7 s y 29 sentencias;
  antes, 10,2 s y 10.465. Con 2.000 filas no se midió.
- `preparar_recepcion_factura` (300 renglones): varias transacciones con el
  tope por defecto, una por renglón vinculado, y cada vínculo vuelve a sembrar
  el pedido entero (`sembrarPedidoDesdeFactura`). Cada transacción es chica,
  pero la siembra crece con el pedido.
- `dividir_renglon_recepcion` (50 partes), `anular_recepcion`,
  `revertir_prueba_erp` (tope de 30 minutos, a propósito),
  `deshacer_cambio_precio` (una transacción por producto, 30 s),
  `preparar_pedido_deposito`, `registrar_gasto`, `registrar_pago_proveedor`,
  `anular_venta`, `cancelar_transferencia`, `editar_venta_en_espera`: su
  trabajo por transacción es constante o acotado por un documento.

## Lo que se vio de paso — medido, no arreglado

- `contar_stock` y `deshacer_conteo` tardan 45 s y 34 s de punta a punta con
  200 y 100 renglones: abren una transacción por producto (cortas) pero después
  de cada una vuelven a leer el listado entero del control. No vence nada, pero
  la llamada del chat es larga.
- La ruta del catálogo del proveedor (`/api/compras-proveedor/productos`) trae
  como mucho 1.000 productos: en un proveedor con más, `crear_pedido_proveedor`
  no encuentra los que quedan afuera.
- ARREGLADO el mismo 2026-12-10 (ver "confirmar_recepcion en lote", arriba).
  Lo que se había anotado: `confirmar_recepcion` con 300 renglones y un costo elegido en cada uno tardó
  143 s de punta a punta (2026-12-10): cada costo elegido pasa por la ruta
  `aceptar-precio` de la pantalla, uno por uno, como los clics de la hoja, y
  cada llamada tarda casi un segundo. No vence ninguna transacción, pero un
  cliente del chat con un límite de espera más corto puede cortar antes de la
  respuesta. El stock, el costo y la deuda entran juntos en la última llamada
  (recibir); lo que puede quedar a medias son las decisiones de precio ya
  guardadas en el papel, como si la persona hubiera dejado la hoja a medio
  marcar (inferido del código, sin cortar una llamada a propósito). Sin elegir costo por renglón (el mayor, por defecto)
  solo se aceptan los renglones donde gana el papel.
