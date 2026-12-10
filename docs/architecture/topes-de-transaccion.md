# Topes de las transacciones de las herramientas que escriben en lote

Relevado el 2026-12-09, a raíz del vencimiento de `corregir_codigo_proveedor` en
producción (16 operaciones sobre Arcor: 6966 ms contra el tope de 5000 ms de
Prisma, tres veces). El candado es `scripts/pruebas-db/topesDeTransaccion.mjs`:
corre cada herramienta con el máximo que deja su esquema, mide cada transacción
interactiva que abre (`scripts/pruebas-db/lib/medirTransacciones.mjs`) y falla
si alguna pasa de la mitad de su propio tope. Corre sola (`CORREN_SOLAS`), para
medir la herramienta y no la carga de la máquina.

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
  uno: la peor 1,4 s de 5 s (152 transacciones: la de cada precio aceptado y
  la de recibir).

## Lo que NO mide todavía, y por qué — inferido del código, sin medir

Leído en el código, sin correrlo al máximo; queda para la próxima tanda:

- `procesar_lista_precios` (2.000 renglones): sus transacciones tienen topes de
  60 s y 300 s y escriben en lote (`escribirEnLote`); lo mide aparte
  `listasRendimiento.mjs`, que no es parte de la corrida.
- `deshacer_lista_proveedor`: escribe producto por producto (no en lote, a
  diferencia de aplicar) contra un tope de 60 s. Es el candidato más claro a
  medir con una lista de 2.000 filas.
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
- `confirmar_recepcion` con 300 renglones y un costo elegido en cada uno tardó
  143 s de punta a punta (2026-12-10): cada costo elegido pasa por la ruta
  `aceptar-precio` de la pantalla, uno por uno, como los clics de la hoja, y
  cada llamada tarda casi un segundo. No vence ninguna transacción, pero un
  cliente del chat con un límite de espera más corto puede cortar antes de la
  respuesta. El stock, el costo y la deuda entran juntos en la última llamada
  (recibir); lo que puede quedar a medias son las decisiones de precio ya
  guardadas en el papel, como si la persona hubiera dejado la hoja a medio
  marcar (inferido del código, sin cortar una llamada a propósito). Sin elegir costo por renglón (el mayor, por defecto)
  solo se aceptan los renglones donde gana el papel.
