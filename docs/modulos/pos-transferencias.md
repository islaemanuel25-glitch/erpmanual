# Modulo: POS Transferencias

**Última actualización:** 2026-12-31 22:06

## Ubicacion
- UI: `app/modulos/pos-transferencias/page.jsx`, `app/modulos/pos-transferencias/nueva/page.jsx`
- APIs: `app/api/pos-transferencias/`
- Componentes: `components/pos-transferencias/`

## Descripcion
Pedidos rapidos de mercaderia desde un local hacia un deposito. El sistema sugiere cantidades basandose en stock faltante. Al enviar, se convierte en una Transferencia formal.

## Funcionalidad principal
- Dos modos: Deposito (operador de deposito) y Admin
- Sugerencia automatica de productos faltantes
- Busqueda manual de productos del deposito
- Ajuste de cantidades preparadas
- Envio: convierte POS → Transferencia formal
- Cancelación de pedidos **solicitados** (no de borradores, que esa ruta
  rechaza con 409). Desde la Tanda 9A (2026-10-12) cancelar **marca** el
  pedido —estado `Cancelado`, `canceladoAt`, `canceladoPorUserId`— y deja sus
  líneas; antes lo borraba. Toda lectura de pedidos lo deja afuera con
  `sinCancelados` (`lib/pedidos/estados.js`), así que para las pantallas sigue
  sin existir, y el local puede volver a pedir igual que antes. Ver DEC-0013,
  "Los pedidos pendientes de un local". *(verificado en código y contra
  PostgreSQL: `scripts/pruebas-db/azulChatPedidosPendientes.mjs`)*
- Lo que el local le pide al depósito (`/modulos/pedidos`): lo que se pide en
  kilos (`sePideEnKilos`) acepta coma o punto y hasta dos decimales; lo que va
  por unidad, por pieza o por bulto, enteros. Vale en el teléfono, en la
  computadora, al sumar a un pedido enviado y por el chat, y el servidor lo
  revisa siempre (`validarCambio`). Los combos y las cargas de importe variable
  no aparecen en el catálogo ni se pueden pedir. *(verificado:
  `app/modulos/pedidos/kilosConComa.test.mjs` y
  `scripts/pruebas-db/pedidoAGranel.mjs`)*

## Dependencias

### Usa
- Locales (origen deposito, destino local)
- Grupos (para validar misma agrupacion)
- Productos (ProductoLocal del deposito)
- Stock (StockLocal para calcular sugeridos)
- Usuarios (usuarioId creador)

### Genera
- Transferencias (al enviar se crea Transferencia + TransferenciaDetalle)

## APIs

### Consume
- `GET /api/me`
- `GET /api/locales/listar`
- `GET /api/grupos/opciones`

### Expone
- `GET /api/pos-transferencias/nueva?destinoId=&origenId=` — obtiene o crea borrador
- `GET /api/pos-transferencias/detalle?posId=`
- `GET /api/pos-transferencias/buscarProductos?origenId=&q=`
- `GET /api/pos-transferencias/sugeridos?destinoId=&posId=`
- `POST /api/pos-transferencias/agregarItem`
- `POST /api/pos-transferencias/enviar` — convierte a Transferencia
- `POST /api/pos-transferencias/cancelar` — marca un pedido Solicitado como
  Cancelado (no borra)

## Componentes principales
- `Encabezado`: Info de origen/destino
- `BuscadorManual`: Busqueda de productos del deposito. Lo que muestra lo lleva `lib/pos-transferencias/useBuscarProductos.js`: la lista se vacía al empezar otra búsqueda y una respuesta que llega tarde no la pisa, así que no se puede agregar un resultado de lo que estaba escrito antes
- `TablaSugeridos`: Tabla de productos sugeridos (faltantes)
- `PreparadosTable`: Tabla de items preparados para enviar
- `ResumenPreparados`: Resumen con totales

## Estado y hooks
- Estado local con `useState`

## Permisos requeridos
- `pos.usar`
- `pos.anular` (para cancelar)

## Modelo de datos

```prisma
model PosTransferencia {
  id          Int       @id @default(autoincrement())
  origenId    Int
  destinoId   Int
  usuarioId   Int
  estado      String    @default("Borrador")
}

model PosTransferenciaDetalle {
  id                    Int       @id @default(autoincrement())
  posTransferenciaId    Int
  productoId            Int       // FK a ProductoLocal
  sugerido              Decimal?  @db.Decimal(12, 2)
  preparado             Decimal?  @db.Decimal(12, 2)
  tipo                  String    @default("sugerido")
  unidadSugerida        ModoPedido @default(BULTO)
  unidadPreparada       ModoPedido?
}
```

## Flujo

```
1. Seleccionar origen (deposito) y destino (local)
2. Sistema calcula sugeridos: stockMax - stockActual del local
3. Operador ajusta cantidades preparadas
4. Puede agregar productos manualmente
5. Enviar → crea Transferencia formal con estado "Enviada"
6. POS se elimina despues del envio
```

## Cambios recientes
- 2026-12-31: fix(pos): el Enter agrega solo de lo que está escrito
- 2026-12-31: fix: la transferencia sin pedido viene con el depósito donde estás
- 2026-12-31: fix(pos-transferencias): Usuario y Modo se leen, y la flecha dice a qué depósito
- 2026-12-24: fix: cancelar y enviar una transferencia grande no vence el tope de 5 segundos
- 2026-12-21: fix: cada tipo de bloqueo consultivo tiene su espacio de claves (AUD-59)
- 2026-12-21: fix: un solo pedido al depósito solicitado por local, también a la vez (AUD-58)
- 2026-12-14: fix: dos pestañas abriendo "Transferencia nueva" a la vez no crean dos borradores
- 2026-12-14: fix: el botón de enviar transferencia no sale dos veces ni queda trabado
- 2026-12-10: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- 2026-12-05: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- 2026-12-05: fix: lo que el chat dejó por aceptar se descarta cuando el pedido ya no lo admite
- 2026-12-05: fix: Quitar preparado frena Enviando y deja la línea como Volver a pendiente
- 2026-12-05: refactor: borrar la ruta huérfana eliminarItem de pedidos al depósito
- 2026-12-02: refactor: se borran las siete piezas del kit sin uso y siete archivos muertos
- 2026-11-10: refactor: tanda 17 de la regla de unidades — bultos y sueltas, la pieza de fiambre y el menor % salen de la pieza única — SIN VERIFICAR en pantalla
- 2026-11-05: fix: preparados lee el bulto con la pieza única; el maní 1881 deja de partirse (regla de unidades, tanda 10)
- 2026-11-05: refactor: pedidos y pos-transferencias cuentan con la pieza única (regla de unidades, tanda 9)
- 2026-11-05: fix: stock lee el peso fijo con la pieza única (regla de unidades, tanda 7)
- 2026-11-04: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- 2026-11-04: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- 2026-11-03: feat: «Cambiar» en preparar pedido — mandar otro producto en lugar del pedido
- 2026-11-02: feat: descargar en PDF un pedido del local al depósito
- 2026-10-28: feat(pedidos): preparar un pedido del depósito en la computadora, desde 768 px
- 2026-10-28: feat(pedidos): un «solo por bulto» de bulto 1 sale aunque se haya preparado por unidad
- 2026-10-28: fix(pedidos): enviar nombra el producto que no se puede enviar, en vez de «Error interno al enviar POS» — pedido #19
- 2026-10-28: fix(pedidos): «No hay» baja a la fila de Corregir, a la derecha, y el nombre recupera su ancho
- 2026-10-28: feat(pedidos): los dos depósitos de la empresa arman el mismo pedido, y cada renglón sale del stock del que lo resolvió
- 2026-10-28: feat(pedidos): «No hay» en la preparación del celular, para lo pedido que no está
- 2026-10-28: feat(pedidos): el depósito carga en kilos los productos por peso al preparar en el celular
- 2026-10-28: feat(pedidos): volver a pendiente un renglón ya preparado en el celular
- 2026-10-26: fix(transferencias): el ticket POS imprime cada línea como una venta —presentación, cantidad, costo y subtotal— con el total valorizado
- 2026-10-26: refactor(kit): la acción rápida de las tarjetas —«✓ Coincide» y sus parientes— pasa al kit como SunmiAccionRapida
- 2026-10-23: fix(deposito): enviar dice "Este pedido se canceló." y la hoja de corregir habla como la tarjeta
- 2026-10-23: feat(deposito): cancelar el pedido desde la pantalla de preparar, en el celular
- 2026-10-23: feat(deposito): el depósito origen cancela un pedido de local, empezado o no
- 2026-10-23: fix(deposito): lo que pidió el local se resalta igual que lo enviado en la recepción
- 2026-10-22: feat(deposito): preparar un pedido de local en el celular, como se recibe
- 2026-10-22: feat(deposito): Pedidos de locales, la entrada del depósito en el celular
- 2026-10-22: feat(deposito): cada línea de un pedido guarda cuándo la decidió el depósito
- 2026-10-22: feat(pedidos): el local no cancela un pedido que el depósito ya empezó (pantalla SIN VERIFICAR en el celular)
- 2026-10-22: feat(pedidos): sumar al pedido enviado hasta que el depósito lo empieza
- 2026-10-12: feat: cancelar un pedido lo marca en vez de borrarlo
- 2026-09-13: fix(transferencias): el criterio es el CLIENTE VINCULADO, y vale en las tres pantallas
- 2026-09-13: fix(transferencias): el local dado de baja, y una sola puerta para los destinos
- 2026-07-28: feat(productos): codigo de barras propio por ubicacion
- 2026-07-27: feat(pos): agregar servicios de importe variable
- 2026-07-26: feat(operario): operario obligatorio configurable por local
- 2026-07-26: fix(security): cerrar fugas operativas entre ubicaciones
- 2026-07-26: fix(operadores): eximir dueño local con alcance seguro
- 2026-07-26: fix(security): endurecer permisos y aislamiento entre grupos y locales
- 2026-07-26: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-23: feat(productos,proveedores): visibilidad depósito ↔ locales
- 2026-07-23: feat(pos): exigir operario activo para operar el POS
- 2026-07-23: feat(pos): exigir operario activo para operar el POS
- 2026-06-10: fix(fiambre): stock operativo del deposito en PIEZAS para fiambre fijo por pieza
