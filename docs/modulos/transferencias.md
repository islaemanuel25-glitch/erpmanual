# Modulo: Transferencias

**Última actualización:** 2026-12-31 01:58

## Ubicacion
- UI: `app/modulos/transferencias/page.jsx`, `app/modulos/transferencias/[id]/page.jsx`
- APIs: `app/api/transferencias/`
- Componentes: `components/transferencias/`

## Descripcion
Transferencias formales de mercaderia entre depositos y locales. Incluye workflow completo: envio → recepcion → confirmacion con control de diferencias.

## Funcionalidad principal
- Listado con filtros (estado, rango de fechas)
- Metricas del periodo: total, enviadas, recibidas, con diferencias e importe
- Detalle en pagina propia (`[id]`), sin modales ni filas desplegables
- Recepcion: registrar cantidades recibidas y motivos de diferencia
- Confirmacion: actualiza stock de destino en transaccion
- Generacion de PDF (envio y recepcion)
- Calculo de costo total

## Dependencias

### Usa
- Locales (origen, destino)
- Productos (ProductoLocal en detalle)
- Stock (actualiza al confirmar)
- Usuarios (confirmadoPor)

### Usado por
- POS Transferencias (se convierte en Transferencia al enviar)

## APIs

### Expone
- `GET /api/transferencias/listar?estado=&localId=&fechaDesde=&fechaHasta=&page=`
- `GET /api/transferencias/detalle?id=`
- `POST /api/transferencias/guardar-recepcion` — items con recibido y motivos
- `POST /api/transferencias/confirmar-recepcion` — actualiza stock en transaccion
- `GET /api/transferencias/pdf?id=` — PDF de envio
- `GET /api/transferencias/pdf-recepcion?id=` — PDF de recepcion

## Componentes principales
- `TablaTransferencias`: Tabla del listado (solo desde 1024 px). Columnas: Fecha /
  hora, Transferencia, Origen / destino, Items, Enviada, Recibida, Estado,
  Importe y Accion
- `FilaTransferencia`: Fila individual; no se expande, el acceso al detalle es el
  boton "Ver transferencia"
- `CardTransferencia`: Tarjeta del listado en mobile y tablet (hasta 1023 px)
- `EstadoTransferenciaBadge`: Badge de estado + badge de diferencias, compartido por listado y detalle
- `ColumnSettingsPanel`: Panel integrado (sin modal) para elegir columnas de la tabla desktop
- `TablaDetalleTransferencia`: Detalle de items
- `TransferenciaHeader`: Encabezado del detalle
- `AccionesRecepcion`: Botones de recepcion/confirmacion

El detalle completo vive en `app/modulos/transferencias/[id]/page.jsx`: el
listado solo muestra el resumen. Al pulsar "Ver transferencia" se guardan
filtros, pagina y scroll para restaurarlos al volver.

## Composicion visual: copia literal de Reportes de Ventas

La pantalla no "se inspira" en `app/modulos/reportes-ventas/page.jsx`: reusa su
misma estructura de bloques, en el mismo orden y con los mismos valores.

```
contenedor    w-full min-h-full p-2 lg:p-3 space-y-3
1 · franja    SunmiCard p-3 overflow-visible !backdrop-blur-0 -> titulo + filtros
2 · metricas  section space-y-2 -> SectionHead + grid 2 / md:3 / xl:5
3 · listado   section space-y-2 -> SectionHead + accion a la derecha, SunmiCard
4 · paginado  dentro de la card, mt-3 pt-3 border-t sunmi-divider
```

Medido en el navegador, los dos modulos coinciden en: padding del contenedor
(10,5 px), grilla y gap de metricas, padding y radio de la card de metrica,
tamano de `h1` y `h2`, padding de `th` (5,25 / 7 px) y de `td` (10,5 / 8,75 px),
alto de fila (58 px) y padding, tipografia y radio del boton de accion.

Diferencias deliberadas, y por que:

- **Dos secciones en vez de cuatro.** Ventas suma "Desglose por forma de pago" y
  "Productos mas vendidos"; transferencias no tiene equivalente.
- **Corte a `lg` (1024 px) en vez de `md`.** Con nueve columnas la tabla no es
  legible a 768 px; hasta 1023 px se usan cards (una columna hasta 767, dos
  desde 768).
- **Boton "Volver" en la fila del titulo.** Ventas no tiene; ponerlo suelto sobre
  la card rompia el ritmo vertical.
- **Titulo de la card en `line-clamp-2` y tercera linea sin `truncate`.** En
  Ventas el titulo es un solo nombre; aca son origen y destino, y con `truncate`
  el destino desaparecia por completo debajo de 768 px.
- **A 1024 px la tabla desborda ~61 px** y el contenedor `overflow-x-auto`
  scrollea (Ventas desborda 7 px con una columna menos y una etiqueta de accion
  mas corta). Desde 1280 px entra completa sin scroll. Ocultar "Items" en el
  panel de columnas la hace entrar exacto.

## Estado y hooks
- Estado local con `useState`
- Columnas visibles persistidas en localStorage

## Permisos requeridos
- `transferencias.crear`
- `transferencias.recibir`

### El alcance del tablero y el parámetro `destino`

*(Verificado contra PostgreSQL por `scripts/pruebas-db/transferenciasAlcance.mjs`.)*
`GET /api/transferencias/tablero` exige `transferencias.ver` y toma el alcance
de `resolveVistaOperativa`. El `?destino=` sirve para que el DEPÓSITO —o el admin
en vista global— abra la cuenta de uno de sus locales.

La regla es `resolverLocalPedido`, de `lib/finanzas/alcanceFinanciero.js`, la
misma que usa Finanzas para el mismo parámetro. Se decide antes de leer nada del
local pedido, y el resto del endpoint usa el local resuelto, no el parámetro:

- **Un local** no lo manda, porque su cuenta es la suya. Si lo manda, tiene que
  ser su propio local.
- **El depósito, o el admin en vista global**, pide uno de los locales de SU grupo
  (activo), según la lista `GrupoLocal` que ya lee el tablero. Sin `destino` sigue
  viendo su entrada o sus bloques como antes.
- Cualquier otro destino da 403 "Local fuera de tu alcance.": otro local, uno de
  otro grupo, uno que no existe, o el propio depósito para sí mismo. Algo que no
  es un número da 403 "Local inválido.". La respuesta trae solo `ok` y `error`.

Hasta el 2026-09-28 no era así, porque el `destino` se usaba tal cual:

- Para un local, reemplazaba su propio `destinoId` en el filtro. Con
  `?destino=<otro>` leía las transferencias que recibía otra ubicación, del grupo
  o de otro grupo: ids, estados, fechas, importes y el "a pagar" del período.
- Para el depósito, un local de otro grupo no traía las transferencias de otros
  orígenes. Sí traía el corte de su Semana Operativa, el rango de su semana y lo
  que ese mismo depósito le hubiera despachado.

## Modelo de datos

```prisma
model Transferencia {
  id                Int       @id @default(autoincrement())
  origenId          Int
  destinoId         Int
  estado            String    @default("Pendiente")
  fechaEnvio        DateTime?
  fechaRecepcion    DateTime?
  creadaPor         String?
  tieneDiferencias  Boolean   @default(false)
}

model TransferenciaDetalle {
  id                Int       @id @default(autoincrement())
  transferenciaId   Int
  productoId        Int       // FK a ProductoLocal
  cantidad          Decimal   @db.Decimal(12, 2)
  recibido          Decimal?  @db.Decimal(12, 2)
  precioCosto       Decimal?  @db.Decimal(12, 2)
  unidadEnviada     UnidadMedida?
  motivoPrincipal   String?
  motivoDetalle     String?
  confirmadoPorId   Int?
}
```

## Estados de transferencia

```
Pendiente → Enviada → Recibiendo → Recibida
                                  → (con diferencias)
```

Una recepción con faltante NO tiene estado propio: queda `Recibida` con
`tieneDiferencias = true`. No existe `CON_DIFERENCIA`.

## Recepción con diferencias: la mercadería que no llega vuelve al origen

Cuando el destino confirma una cantidad menor a la enviada, la diferencia
**se devuelve automáticamente al stock del local de origen**, en la misma
transacción de la recepción.

```
devolución = enviado - recibido

origen:   cantidad   += devolución
          enTransito -= enviado        (una sola escritura atómica)
destino:  cantidad   += recibido
```

Ejemplo: depósito con 100, envía 20, el local recibe 18.

| | Resultado |
|---|---|
| Stock del depósito | 82 (perdió solo lo que el otro local recibió) |
| Stock del local destino | +18 |
| `enTransito` del origen | 0 |
| `TransferenciaDetalle.cantidad` | 20 — **dato histórico, nunca se reescribe** |
| `TransferenciaDetalle.recibido` | 18 — lo que realmente ingresó |
| `Transferencia.tieneDiferencias` | `true` |
| Devolución auditada | 2 |

Puntos que hacen a la regla:

- **No distingue política de stock.** Da igual que la transferencia sea manual
  (`DESCONTAR_Y_TRANSITO`) o generada desde una venta interna
  (`SOLO_TRANSITO`): en las dos el origen ya perdió la cantidad enviada antes de
  la confirmación, así que el neto correcto es el mismo.
- **Escala física.** La diferencia se calcula en milésimas enteras y recién
  después se escala por `factor_pack`. Enviar 2 bultos de 12 y recibir 1 devuelve
  **12 unidades**, no 1.
- **Fiambre fijo.** El destino sigue recibiendo kilos (`piezasToKg`), pero la
  devolución al origen se acredita en **piezas**, que es como cuenta el depósito.
- **Auditoría obligatoria.** Toda devolución mayor a cero crea un `AuditoriaStock`
  con `accion = DIFERENCIA_RECEPCION_TRANSFERENCIA`, el stock anterior y nuevo del
  origen, y un motivo que cita transferencia, detalle, enviado, recibido y
  devuelto. Se escribe **dentro** de la transacción: si falla, la recepción entera
  se revierte. Una recepción completa no genera auditoría.
- **Sin fila de origen, no hay recepción.** Si el producto o su `StockLocal` no
  existen en el local de origen, la confirmación aborta con
  `STOCK_ORIGEN_NO_ENCONTRADO` y no se acredita nada al destino. Antes ese caso se
  salteaba en silencio.
- **Una sola vez.** La barrera de estado (`updateMany` condicional como primera
  escritura) hace que una segunda confirmación corte antes de devolver stock,
  acreditar destino, limpiar tránsito o auditar.

**Lo preparado se dice igual en el chat que en el PDF del pedido** (2027-01-01):
`previsualizar_cancelar_pedido_deposito` usa `textoDeLoPreparado`, así que lo que se
pesa dice "2,500 KG" y lo decidido en cero, "No hay".

**Lo que esto NO resuelve:** el ajuste comercial. Si la transferencia nació de una
venta interna, esa venta sigue facturando lo enviado aunque el inventario ya haya
vuelto al origen. La resolución contable de esa diferencia es una etapa aparte,
todavía no implementada.

## Cambios recientes
- 2026-12-31: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- 2026-12-31: fix(transferencias): Enviada, Recibida y Diferencia en la misma escala, y dicha
- 2026-12-31: fix(kit): el número del filtro elegido usa el color de su texto
- 2026-12-29: test: la migración de la regla del depósito queda declarada en los dos conteos
- 2026-12-29: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- 2026-12-24: fix: cancelar y enviar una transferencia grande no vence el tope de 5 segundos
- 2026-12-24: fix: confirmar una transferencia grande ya no vence el tope de 5 segundos
- 2026-12-21: fix: AUD-57, crear un pedido a proveedor dos veces deja uno solo
- 2026-12-21: fix: AUD-60/61/25 — el saldo de puntos no queda negativo y la anulación no se rechaza por los puntos
- 2026-12-21: fix: los candados que cuentan migraciones y la historia de septiembre de INC-0016, con AUD-56
- 2026-12-20: fix: SIN-ORIGEN-30-09, el origen anotado en una tabla aparte, sin tocar el libro
- 2026-12-20: fix: consultar_anomalias_operativas lee cada venta una vez (AUD-52, AUD-53)
- 2026-12-20: test: declarar la migración de AUD-42 en los dos conteos de transferencias
- 2026-12-19: fix(stock): un ajuste manual reintentado con la misma clave se aplica una sola vez (AUD-26)
- 2026-12-18: fix(caja): un Caja +/− reintentado con la misma clave es un solo movimiento (AUD-24)
- 2026-12-18: fix: la recepción con faltante de una venta interna fiada ajusta la cuenta corriente (AUD-41)
- 2026-12-18: test: los censos de migraciones declaran la de AUD-23
- 2026-12-18: feat: la reparación del INC-0017 generada contra producción
- 2026-12-18: feat: "no confirma la recepción" pasa a ser una opción del local, no su nombre
- 2026-12-17: feat: la reparación del costo dividido por el pack cubre los días sin Libro de Costos
- 2026-12-17: feat: reparación del costo dividido por el pack en las ventas internas, con su reversión
- 2026-12-16: feat: editar y deshacer en qué factura el proveedor los renglones de una recepción preparada (MCP)
- 2026-12-15: fix: kilos de la recepción — la estimación por pieza no pisa a los kilos del papel (#1079), y la mozzarella 3749 por peso
- 2026-12-13: fix: el chat no puede dejar al POS sin conexiones a la base
- 2026-12-10: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- 2026-12-08: fix: los candados de migraciones cuentan las dos del diagnóstico
- 2026-12-07: feat: MCP con previsualizar_* de solo lectura, enlaces con la raíz pública y origen guardado en la caja
- 2026-12-07: fix: el local de un no administrador sale de la sesión, nunca de la cookie
- 2026-12-07: feat: anular una recepción de mercadería ya confirmada (servidor y MCP)
- 2026-12-07: feat: un solo final para el remito que no llegó (cancelar y recibir todo en 0)
- 2026-12-06: feat: revertir_prueba_erp, revertir una sesión de prueba del MCP con las anulaciones de cada módulo
- 2026-12-06: feat: sesión de prueba en el MCP (iniciar, consultar y cerrar_prueba_erp)
- 2026-12-06: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- 2026-12-06: test: declarar la migración 124 y la anulación de pagos en los censos
- 2026-12-05: feat: herramientas MCP para anular con compensación (tanda 7)
- 2026-12-05: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- 2026-12-05: feat: la Bitácora puede escribir una fila por operación dentro de su transacción
- 2026-12-05: fix: confirmar lee la venta del remito por la transferencia, no con tx.venta
- 2026-12-05: fix: confirmar el remito de una venta anulada frena como cancelar
- 2026-12-05: fix: los censos de migraciones declaran la versión de la venta en espera
- 2026-12-04: fix: candados al día con la venta en espera
- 2026-12-04: fix: los candados que cuentan migraciones y el del carrito, al día con el pedido desde el chat
- 2026-12-04: feat(compras): dividir un renglón de la recepción en variedades, con surtido en el macheo y herramienta MCP
- 2026-12-04: feat: preparar_recepcion_factura acepta papeles sin número, sin inventarles uno
- 2026-12-04: feat: la Bitácora dice cuándo una acción entró por el MCP
- 2026-12-04: feat: el MCP escribe, por las mismas rutas que la pantalla
- 2026-12-03: feat: servidor MCP de solo lectura con OAuth propio, apagado por defecto
- 2026-12-03: feat: ninguna llamada a Gemini sale sin registrarse, y cada una guarda su costo
- 2026-12-03: fix: declarar la migración de las ventas corregidas en los censos y en pendientes
- 2026-12-02: feat: campo de fecha suelto y navegador de período pasan al kit
- 2026-12-02: feat: título de sección y tarjeta de números pasan al kit
- 2026-12-01: feat: Recibir transferencia en tablet usa el filtro de estado estándar, con su número — SIN VERIFICAR EN PANTALLA
- 2026-12-01: fix: «Otro» en la Cuenta de transferencias rechaza con 400 un día que no existe
- 2026-12-01: feat: «Otro» funciona en la Cuenta de transferencias, y Finanzas vuelve a ofrecer «Ver transferencias» con un rango elegido — SIN VERIFICAR EN PANTALLA NI CONTRA LA BASE
- 2026-11-30: feat: la lista de Transferencias en la compu usa el selector de fechas de Tesorería y arranca en la semana — SIN VERIFICAR EN PANTALLA
- 2026-11-11: refactor: las 8 cuentas de unidades que quedaban a mano piden a la pieza única — SIN VERIFICAR en pantalla
- 2026-11-11: fix: un papel sin total no se da por verificado, lo lee el lector grande y se dice cuántos productos se leyeron — SIN VERIFICAR en pantalla
- 2026-11-10: fix: un renglón con importe negativo es un descuento y baja el costo de los productos que nombra — SIN VERIFICAR en pantalla
- 2026-11-10: test: los conteos de migraciones declaran la de la Mortadela y el Liverpool sigue la regla del ERP
- 2026-11-07: feat: la IA propone producto y pack en los renglones dudosos de la recepción, y los números la verifican — SIN VERIFICAR en pantalla ni con la IA real
- 2026-11-05: fix: la lista de precios ve lo que la recepción ya vinculó por nombre, y «Tus productos» muestra solo lo que la lista trae — SIN VERIFICAR en pantalla
- 2026-11-04: feat: los componentes de combo congelan su N (migración aditiva)
- 2026-11-04: feat: el producto puede nombrar su bulto (columna nula, aditiva)
- 2026-11-04: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- 2026-11-03: feat: la venta descuenta en tres escalas y cobra el suelto en el servidor (camino del suelto por la ruta SIN VERIFICAR)
- 2026-11-03: feat: columnas del tercer nivel de empaque, vacías y sin lectores
- 2026-11-03: fix: el recargo fijo por unidad vuelve a sumarse a cada unidad del bulto
- 2026-11-03: feat: «Cambiar» en preparar pedido — mandar otro producto en lugar del pedido
- 2026-11-03: fix: las correcciones de precios del 30/10 vuelven a su regla
- 2026-10-31: docs: declarar la migración 20261031180000_fila_lista_contenido_ml como pendiente
- 2026-10-31: fix(transferencias): el valor de una línea ya no cambia al editar la presentación del producto — SIN VERIFICAR contra Postgres
- 2026-10-29: feat(control-stock): filtro "Stock alto" con máximos por categoría y ubicación (vista SIN VERIFICAR en pantalla)
- 2026-10-28: feat(pedidos): los dos depósitos de la empresa arman el mismo pedido, y cada renglón sale del stock del que lo resolvió
- 2026-10-28: feat(pedidos): el depósito carga en kilos los productos por peso al preparar en el celular
- 2026-10-28: fix(comprobantes): el lector interpretado pide los importes del pie, y un costo repartido por encima del importe prueba que el papel trae impuestos — Arcor #362
- 2026-10-26: fix(transferencias): el ticket POS imprime cada línea como una venta —presentación, cantidad, costo y subtotal— con el total valorizado
- 2026-10-26: refactor(kit): la acción rápida de las tarjetas —«✓ Coincide» y sus parientes— pasa al kit como SunmiAccionRapida
- 2026-10-26: feat: salida a mano en Corregir — cantidad, importe y «No vino» (SIN VERIFICAR en pantalla)
- 2026-10-26: fix(compras): un papel leído corrido una fila se detecta con el pedido y se acomoda solo; el % del papel baja en rojo
- 2026-10-26: feat(compras): recibir lo que llega sin ningún papel — SIN VERIFICAR en pantalla
- 2026-10-25: fix(transferencias): correcciones del detalle recibido en el teléfono tras probarlo con la 504 — SIN VERIFICAR en pantalla
- 2026-10-25: feat(transferencias): detalle recibido en el teléfono con filtros y tarjeta de alto fijo — SIN VERIFICAR en pantalla
- 2026-10-24: feat: listas de proveedor en dos paquetes, "Tus productos de X" y "Pueden ser de X" — SIN VERIFICAR EN PANTALLA
- 2026-10-24: fix: listas — los «✓ Sí» de antes de la tabla de sumados se reconstruyen, y el universo queda atado a los tres lugares (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — «Pueden ser de…» con «Aceptados» aparte, «Deshacer» y «Otro» (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — «Buscar en el resto de mis productos» (Pueden ser de…) SIN VERIFICAR EN PANTALLA
- 2026-10-24: feat: listas — un producto por kilo se compara por kilo en vez de quedar bloqueado (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat(turnos): Turnos y cierres, nueva y anterior, solo para dueño y admin — SIN VERIFICAR en pantalla
- 2026-10-24: feat(listas): la revisión de una lista es una sola pantalla que arranca de tus productos (pantalla SIN VERIFICAR en navegador)
- 2026-10-23: fix(deposito): lo que pidió el local se resalta igual que lo enviado en la recepción
- 2026-10-22: feat(deposito): preparar un pedido de local en el celular, como se recibe
- 2026-10-22: feat(deposito): cada línea de un pedido guarda cuándo la decidió el depósito
- 2026-10-22: fix: control de stock — cada conteo corrige el stock al aceptarlo, contra el stock vivo, y la reconstrucción de los conteos ya hechos (pantalla SIN VERIFICAR en navegador)
- 2026-10-22: fix(kit): el pie de SunmiPantallaDeTrabajo queda clavado abajo de la pantalla, con su lugar reservado medido (SIN VERIFICAR en navegador)
- 2026-10-22: fix(comprobantes): una factura cuya letra no se leyó no se propone como receta "sin factura" (SIN VERIFICAR contra el modelo real)
- 2026-10-21: fix: diferencias del control — Faltante y Sobrante en su renglón, y la cabecera del control en vez del segundo título (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock — terminar pregunta qué hacer con lo no contado, y "Terminar control" va en la cabecera (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock — la parte de arriba de recibir transferencia, y nada se guarda solo (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: control de stock con el listado de Stock y el informe de diferencias (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: fix: Control de stock — con PIN se cuenta pero no se empieza ni termina, el encargado gestiona, y terminar pide confirmación (pantalla SIN VERIFICAR en navegador)
- 2026-10-20: feat: Control de stock, conteo físico por local (pantalla SIN VERIFICAR en navegador)
- 2026-10-19: feat: Finanzas → Sueldos, sección propia con pagos atados a empleados del local (pantalla SIN VERIFICAR en navegador)
- 2026-10-19: fix: el horario del turno operativo no corta la venta; se saca el bloqueo por fin de turno
- 2026-10-19: feat: la sesión de la cuenta no vence por reloj; la valida el servidor en cada pedido
- 2026-10-19: fix: cerrar la caja cierra la sesión de PIN del operador en todos los dispositivos
- 2026-10-18: fix: el dueño de un local elimina sus proveedores y lleva sus listas de precios
- 2026-10-18: test: declarar la migración 69 (permisos de proveedores del dueño) en los contadores y en las pendientes de deploy
- 2026-10-17: fix: el ticket de una transferencia nacida de una venta imprime las líneas de la venta
- 2026-10-17: test: declarar la migración 68 (permiso ventas.ver_dia) en los contadores y en las pendientes de deploy
- 2026-10-16: fix: el ticket POS de Transferencias sale con la pieza de Posventa
- 2026-10-15: feat: operadores y empleados son de un local (SIN VERIFICAR en pantalla)
- 2026-10-15: feat: recibir con deuda se confirma, con campanita, "Pago parcial" y evento para Azul Chat (SIN VERIFICAR en pantalla)
- 2026-10-15: feat(empleados): empleados del local, y el consumo del personal pasa a Pagar — SIN VERIFICAR en pantalla
- 2026-10-15: feat(pos): consumo del personal y foto del ticket de un gasto — servidor
- 2026-10-15: feat(caja): Pagar desde el POS con pagos clasificados y compras por cargar — SIN VERIFICAR en pantalla
- 2026-10-14: fix(transferencias): el celular vuelve a e60edeb; la computadora con copias propias — SIN VERIFICAR en pantalla
- 2026-10-12: feat: cancelar un pedido lo marca en vez de borrarlo
- 2026-10-10: fix(ventas): anular una venta con su turno cerrado, con el ajuste en ese turno
- 2026-10-10: feat: una explicación por tipo de papel, el CAE contra el duplicado, el cargo repartido en el costo, y se va el código de formato
- 2026-10-10: feat: el modelo interpreta el papel y el código controla la cuenta
- 2026-10-10: feat(compras): con un papel que no cierra se recibe igual, y el renglón se corrige a mano
- 2026-10-10: fix: Flash razona con techo, y si igual no contesta lee el modelo grande (SIN VERIFICAR con Gemini real)
- 2026-10-10: fix: la lectura en curso vive en la base, y Flash ya no se corta a los 45 s (SIN VERIFICAR con Gemini real)
- 2026-10-10: fix: las sueltas cuentan en recibir una compra, en su valorización y en las listas de transferencias
- 2026-10-10: fix: la lista y el reporte por destino suman las sueltas recibidas, sin faltantes falsos
- 2026-10-09: fix: una línea no declarada con solo sueltas no traba Confirmar y cuenta como diferencia
- 2026-10-07: refactor(transferencias): el conteo de líneas con diferencia sale del tablero a lib
- 2026-10-05: feat: corregir el turno operativo de la caja abierta desde el POS
- 2026-10-04: feat(tesoreria): persistencia inmutable de la verificación de efectivo
- 2026-10-03: feat: modelo CobroOffline y su migración aditiva
- 2026-10-01: feat(finanzas): "Ver pendientes" abre en Transferencias el conjunto exacto de pendientes
- 2026-10-01: fix(finanzas): la nota de pendientes dice que es el estado de hoy
- 2026-10-01: feat(finanzas): Pago a depósito en el Resumen, consumido de Transferencias
- 2026-09-30: feat(finanzas): Stock Diario pasa a llamarse Valor del Stock y muestra la plata primero
- 2026-09-30: feat(stock): cada movimiento del Libro de Stock nombra su documento
- 2026-09-30: refactor(stock): un solo vocabulario para las causas de una diferencia
- 2026-09-29: fix(finanzas): un movimiento de caja es de a lo sumo un pago, de cualquier tipo
- 2026-09-29: feat(finanzas): núcleo de Gastos — el gasto de una ubicación y sus pagos
- 2026-09-29: feat(costos): la migración que activa el Libro de Costos
- 2026-09-29: feat(costos): el Libro de Costos, inerte hasta su activación
- 2026-09-28: feat: declarar el origen de las escrituras de costo para el Libro de Costos
- 2026-09-28: fix(transferencias): el depósito solo pide destinos de su grupo en el tablero
- 2026-09-28: fix(transferencias): un destino en la URL no amplía el alcance de un local en el tablero
- 2026-09-28: fix(libro): la BAJA no depende del orden de las sentencias
- 2026-09-28: feat(stock): Stock Diario derivado del libro, con el índice que lo hace posible
- 2026-09-27: docs(deploy): libro_stock pendiente, y los candados que cuentan migraciones la declaran
- 2026-09-26: feat(caja): tabla CorreccionCaja para las correcciones históricas
- 2026-09-26: feat(caja): estado CERRADO_SIN_CONTEO y la autoría de la resolución
- 2026-09-26: feat(compras): columna para el catálogo que se miró al decidir un precio
- 2026-09-25: fix(semana): «corte de semana» deja de ser un nombre de la app, con candado sobre el repo entero
- 2026-09-25: feat(semana): pantalla de Semana operativa en Configuración, con cancelar el cambio programado
- 2026-09-24: feat(semana): la semana operativa es de la ubicación, con su historia
- 2026-09-24: refactor(periodo): una sola banda del día, la de Recibir mercadería, y se acomoda cuando no entra — SIN VERIFICAR en teléfono con datos reales
- 2026-09-24: refactor(periodo): ResumenConImporte y FilaConImporte, sacados de Transferencias
- 2026-09-24: refactor: SunmiSelectorDeOpciones, sacado de ChipsDePeriodo
- 2026-09-17: feat: la pantalla de subir pregunta para qué, y el resultado cuenta el control
- 2026-09-17: fix(listas): ningún costo fuera del rango queda listo ni se escribe solo
- 2026-09-16: feat(listas): lector genérico de PDF con texto, para la lista de cualquier proveedor
- 2026-09-16: feat(listas): receta de lectura por proveedor — migración
- 2026-09-16: feat(listas): el rango del proveedor elige la lectura, y el display deja de bloquear
- 2026-09-14: fix(transferencias): las tarjetas dejan de ser del color de la página
- 2026-09-14: fix(transferencias): la tarjeta con fondo de tarjeta, el rótulo de la lista y el orden estable
- 2026-09-14: feat(transferencias): la entrada es la lista de locales y el período vive adentro
- 2026-09-13: feat(transferencias): el día como encabezado, el estado en palabras y la recibida que se abre
- 2026-09-13: fix(transferencias): el criterio es el CLIENTE VINCULADO, y vale en las tres pantallas
- 2026-09-13: fix(transferencias): el local dado de baja, y una sola puerta para los destinos
- 2026-09-13: fix(transferencias): todos los locales aparecen, tengan o no movimiento
- 2026-09-13: feat(transferencias): el botón sube al renglón del shell, la edición deja de ser un color y el corte entra al menú
- 2026-09-13: feat(transferencias): la pantalla móvil pasa a ser la lista de trabajo
- 2026-09-13: feat(transferencias): el corte de período sale del código y pasa a ser un acuerdo
- 2026-09-13: fix(transferencias): "Enviada" y "Recibida" en la misma escala, y el desglose se va de lectura
- 2026-09-13: fix(transferencias): "cuánto se envió y cuánto llegó" se pregunta en un solo lugar
- 2026-09-13: fix(transferencias): la recepción de escritorio lee la escala del remito, en el documento y en el editor
- 2026-09-13: feat(recepcion): si no salió ningún bulto entero, la línea se cuenta por unidad
- 2026-09-09: fix(transferencias): tres defectos de integración del control físico
- 2026-09-09: fix(transferencias): los siete defectos de la revisión arquitectónica
- 2026-09-08: fix(transferencias): recibiendo no hay guardado por lotes, y es por seguridad
- 2026-09-08: feat(transferencias): el puesto de trabajo del control fisico
- 2026-09-08: feat(transferencias): el modelo del control fisico y la aritmetica del pack incompleto
- 2026-09-08: fix(transferencias): una linea agregada no explica dos veces de donde salio
- 2026-09-08: fix(transferencias): agregar o quitar una linea ya no pisa lo que no se guardo
- 2026-09-08: feat(transferencias): la recepcion representa el excedente y el producto extra
- 2026-09-08: feat(transferencias): las decisiones de la recepcion, fuera de la pantalla
- 2026-09-08: feat(transferencias): el detalle expone el factor de pack de cada linea
- 2026-09-08: fix(transferencias): los tres defectos de la revisión de recepción
- 2026-09-08: feat(transferencias): la recepcion representa lo que llego
- 2026-07-30: fix(transferencias): respetar fecha local argentina
- 2026-07-30: fix(transferencias): normalizar costo según unidad enviada
- 2026-07-30: fix(transferencias): validar cantidades recibidas
- 2026-07-30: feat(ventas-internas): generar transferencia desde POS
- 2026-07-26: fix(security): cerrar fugas operativas entre ubicaciones
- 2026-07-26: fix(scope): exigir contexto operativo y vista global explícita
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
