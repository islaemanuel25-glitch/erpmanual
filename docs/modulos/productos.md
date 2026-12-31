# Modulo: Productos

**Última actualización:** 2026-12-31 16:13

## Ubicacion
- UI: `app/modulos/productos/page.jsx`
- APIs: `app/api/productos/`
- Componentes: `components/productos/`

## Descripcion
Catalogo centralizado de productos por grupo. Cada ProductoBase se replica como ProductoLocal en cada local del grupo, permitiendo overrides de precio por local.

## Funcionalidad principal
- Listado paginado con filtros (categoria, proveedor, area, estado, busqueda)
- Crear producto (replica automaticamente a locales del grupo)
- Editar producto (base o override local)
- Eliminar producto (solo si no tiene movimientos)
- Gestion de columnas visibles (persistido en localStorage)
- Selector de local para ver precios/stock especificos

## Dependencias

### Usa
- Categorias (categoria_id)
- Proveedores (proveedor_id)
- Areas Fisicas (area_fisica_id)
- Grupos (grupoId)
- Locales (localId, creadoEnLocalId)

### Usado por
- Stock Locales (ProductoLocal → StockLocal)
- Transferencias (TransferenciaDetalle → ProductoLocal)
- POS Transferencias (PosTransferenciaDetalle → ProductoLocal)
- Actualizacion de Precios (precio_costo, precio_venta)

## APIs

### Consume
- `GET /api/catalogos/categorias`
- `GET /api/catalogos/proveedores`
- `GET /api/catalogos/areas-fisicas`

### Expone
- `GET /api/productos/listar?localId=&q=&categoriaId=&proveedorId=&areaFisicaId=&activo=&page=`
- `GET /api/productos/obtener?id=&localId=`
- `POST /api/productos/crear`
- `PUT /api/productos/editar/[id]?localId=`
  - Lo que no viene en el pedido no se toca (2026-12-31): solo se vacía lo que se
    manda vacío, y las validaciones miran la ficha como queda. Antes, guardar la
    ficha o cambiar el costo por el chat borraba `pesoPromedioKg`, que el
    formulario no manda. `splitUiToDb`, `lib/mappers/producto.js`; lo cuida
    `scripts/pruebas-db/fichaSinPerderCampos.mjs`, que recorre las columnas del
    esquema. **[VERIFICADO]**
- `DELETE /api/productos/eliminar/[id]`

## Componentes principales
- `TablaProductos` / `SunmiTablaProductos`: Tabla principal con acciones inline
- `FiltrosProductos`: Barra de filtros
- `ModalProductoFinal`: Modal de crear/editar
- `ColumnManager`: Gestor de columnas visibles

**Nota:** El contexto se elige solo en /inicio y se muestra en Header.

## Estado y hooks
- Estado local con `useState`
- Filtros y columnas persistidos en localStorage

## Permisos requeridos
- `productos.ver`
- `productos.crear`
- `productos.editar`
- `productos.eliminar`

## Modelo de datos

```prisma
model ProductoBase {
  id              Int       @id @default(autoincrement())
  grupoId         Int
  nombre          String
  descripcion     String?
  sku             String?
  codigo_barra    String?
  categoria_id    Int?
  proveedor_id    Int?
  area_fisica_id  Int?
  unidad_medida   UnidadMedida
  factor_pack     Int?
  precio_costo    Decimal   @db.Decimal(12, 2)
  precio_venta    Decimal   @db.Decimal(12, 2)
  margen          Decimal?  @db.Decimal(6, 2)
  activo          Boolean   @default(true)
  // ... mas campos
  @@unique([grupoId, codigo_barra])
}

model ProductoLocal {
  id            Int       @id @default(autoincrement())
  localId       Int
  baseId        Int
  nombre        String?   // override
  precio_costo  Decimal?  // override
  precio_venta  Decimal?  // override
  margen        Decimal?  // override
  activo        Boolean   @default(true)
  @@unique([localId, baseId])
}
```

## Cambios recientes
- 2026-12-31: fix: editar la ficha no borra lo que el formulario no manda
- 2026-12-31: fix: las líneas de separación no salen como cajas
- 2026-12-31: fix(fechas): cinco lugares escribían las 18:15 como 06:15, sin decir p. m.
- 2026-12-29: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- 2026-12-27: fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir
- 2026-12-27: fix(productos): eliminar un producto ya vendido dice por qué no se puede
- 2026-12-27: fix(productos): importar y eliminar solo tocan lo de la ubicación del usuario
- 2026-12-27: fix(productos): el Excel, su vuelta y subir al depósito respetan de quién es el producto
- 2026-12-26: fix: Actualización de precios calcula la venta con el margen y la regla de cada local
- 2026-12-26: fix: el masivo de costos le pone a cada local el precio de su margen o su recargo
- 2026-12-26: fix: el pedido a proveedor sugiere en la unidad en que se compra
- 2026-12-18: fix: la venta del depósito cuenta piezas con el predicado único (AUD-31)
- 2026-12-15: fix: confirmar una recepción es todo o nada, la previsualización ensaya el cierre y lo por kilo sin peso se recibe en kilos (#1074)
- 2026-12-15: fix: la configuración operativa la decide quien crea el producto — las reglas son las del formulario y nada más
- 2026-12-15: feat: configuración operativa — una sola regla, la herramienta para cambiarla y el chequeo de los por kilo
- 2026-12-08: feat: unificar productos duplicados desde el MCP, y deshacerlo
- 2026-12-08: feat: consultar_historial_producto, el historial completo de un producto por el MCP (solo lectura)
- 2026-12-08: fix: deshacer_cambio_precio no acepta la operación de un cambio de presentación
- 2026-12-08: feat: cambiar la presentación (factor del pack y unidad) de productos existentes
- 2026-12-07: feat: herramienta MCP de solo lectura listar_productos_proveedor
- 2026-12-07: fix: deshacer un cambio de precio no pisa los precios propios de los locales
- 2026-12-06: fix: deshacer un cambio de precio vuelve a heredar de la ficha donde heredaba
- 2026-12-06: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- 2026-12-05: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- 2026-12-04: refactor: se borran el hook y la tabla de previsualización de precios que nadie usaba
- 2026-12-04: fix: en un local, la actualización masiva parte del precio de ese local (SIN VERIFICAR contra Postgres)
- 2026-12-04: fix: en un local el MCP toma precio y costo por unidad (SIN VERIFICAR contra Postgres ni de punta a punta)
- 2026-12-04: refactor: el armado del formulario de producto pasa a una función compartida
- 2026-12-02: Revert "feat(kit): SunmiSection plegable y la forma "bloque" de la foto del producto"
- 2026-12-02: Revert "feat: la ficha de producto (alta y edición) tiene su forma celular — SIN VERIFICAR EN PANTALLA"
- 2026-12-02: feat: la ficha de producto (alta y edición) tiene su forma celular — SIN VERIFICAR EN PANTALLA
- 2026-12-02: feat(kit): SunmiSection plegable y la forma "bloque" de la foto del producto
- 2026-11-18: feat: ningún alta se guarda sin ganancia, y si no se elige se propone la de la categoría — SIN VERIFICAR en pantalla
- 2026-11-18: fix: el texto de un vínculo por texto ya no se muestra como código, y la corrección de la recepción respeta el código compartido — SIN VERIFICAR en pantalla
- 2026-11-18: feat: las latas van por plancha entera y la pregunta del precio sigue al Factor pack en vivo — SIN VERIFICAR en pantalla
- 2026-11-17: feat: «Nuevo producto» desde el comprobante crea por kilo la bolsa de peso fijo — SIN VERIFICAR en pantalla
- 2026-11-07: fix: la recepción lee el fiambre por pieza en piezas y escribe el kilo; se va el freno de los 64 productos — SIN VERIFICAR en pantalla
- 2026-11-06: feat: la pregunta "caja o unidad" del alta con el diseño de Emanuel, y SunmiOpcionElegible en el kit — SIN VERIFICAR en pantalla
- 2026-11-06: feat: el alta desde la lista trae el costo y pregunta si el precio es por la caja o por unidad — SIN VERIFICAR en pantalla
- 2026-11-05: refactor: combos, stock valorizado y cantidad en pedido cuentan con la pieza única (regla de unidades, tanda 15)
- 2026-11-04: feat: la ficha activa el tercer nivel de empaque ("+ Se vende más chico")
- 2026-11-04: feat: el stock con sueltos se escribe en sus tres niveles, nunca en sueltos pelados
- 2026-11-04: feat: el ajuste, los límites y el conteo aceptan unidades + sueltos y el control valoriza al costo del suelto
- 2026-11-04: feat: las entradas de mercadería cuentan sueltos y la transferencia congela N (compra con sueltos SIN VERIFICAR contra la base)
- 2026-11-03: feat: la venta descuenta en tres escalas y cobra el suelto en el servidor (camino del suelto por la ruta SIN VERIFICAR)
- 2026-11-03: feat: el costo se reparte hasta el suelto, con una sola definición
- 2026-11-03: feat: columnas del tercer nivel de empaque, vacías y sin lectores
- 2026-11-03: refactor: embudo de la escala para el tercer nivel de empaque
- 2026-10-31: fix(productos): la lista de precios se baja solo de la ubicación actual, dice "Categoría" y busca al elegir
- 2026-10-31: feat(productos): descargar la lista de precios del catálogo en PDF, por ubicación, proveedor y tipo
- 2026-10-29: fix(recepcion): el alta desde el papel viene en Pack con el costo del bulto, y muestra el código del proveedor
- 2026-10-29: feat(recepcion): «Crear producto» desde la hoja cuando el renglón no existe en el catálogo
- 2026-10-29: fix(productos): con Inactivos o Todos, el buscador encuentra también los inactivos y los sin alta
- 2026-10-29: fix(productos): el buscador del catálogo busca como la caja
- 2026-10-29: feat(stock-locales): filtros con la pieza del Control de stock, más En negativo y Stock alto (vista SIN VERIFICAR en pantalla)
- 2026-10-24: fix: listas — los «✓ Sí» de antes de la tabla de sumados se reconstruyen, y el universo queda atado a los tres lugares (SIN VERIFICAR EN PANTALLA)
- 2026-10-22: feat(pedidos): la foto del producto a la izquierda de cada tarjeta, con la inicial si no hay (pantalla SIN VERIFICAR en navegador)
- 2026-10-18: fix: el dueño de un local crea y edita sus propios proveedores
- 2026-09-30: feat(stock): cada movimiento del Libro de Stock nombra su documento
- 2026-09-28: fix: separar compra por bulto de la divergencia con los escritores
- 2026-09-28: feat: función canónica de costo por unidad física de stock
- 2026-09-28: feat: origen de las bajas y censo ampliado a todo lo que versiona el Libro de Costos
- 2026-09-28: feat: declarar el origen de las escrituras de costo para el Libro de Costos
- 2026-09-18: fix: el carrusel pagina por grupo, así ninguna página mezcla temas
- 2026-09-18: feat: el aviso del código de caja, con su confirmación y su botón
- 2026-09-14: test: las enumeraciones de los candados ven lo que todavía no se commiteó
- 2026-09-05: test(alertas): mandar la ficha entera, y que la ruta diga que salio mal
- 2026-09-04: feat(productos): el listado informa si un producto está en una oferta vigente SIN VERIFICAR
- 2026-09-02: fix(productos): el combo de escritorio vuelve a donde volvía, y el celular no
- 2026-09-02: fix(productos): escritorio recupera su retorno, que el hotfix anterior le sacó
- 2026-09-02: fix(productos): la restauración de posición es de la vista móvil y de ninguna otra
- 2026-09-02: fix(productos): el estado de retorno solo restaura en el listado del que salió
- 2026-09-02: fix(productos): volver de editar deja al mismo producto donde estaba
- 2026-09-02: fix(productos): un solo carrusel de doce cards, y no dos bloques
- 2026-09-02: fix(productos): la card encendida se ve, aunque esté en la otra página
- 2026-09-02: fix(productos): Atrás deshace una card, y el buscador no llena el historial
- 2026-09-02: feat(productos): en qué presentación se vende y en cuál se compra cada producto
- 2026-08-22: refactor(productos): alinear el carrusel con el Figma aprobado
- 2026-08-22: test(productos): la sonda del navegador mide las dos caras, no la franja
- 2026-08-22: feat(productos): Personalizar card prende y apaga, y ya no reordena
- 2026-08-22: fix(productos): la card mostraba el ID del producto como "código interno"
- 2026-08-22: feat(productos): la card del celular pasa a tener frente y dorso
- 2026-08-21: feat(productos): "Para revisar" pasa de grilla 2x2 a riel, y la card activa se enciende
- 2026-08-21: fix(productos): la pantalla deja de esperar al contexto, y se retira el chip
- 2026-08-21: perf(productos): el conteo de "Para revisar" pasa de 504 a 289 ms
- 2026-08-21: fix(productos): la equivalencia sale del mismo precio que el número grande, y Import / Export deja de estar duplicado
- 2026-08-21: fix(productos): el corte de 5.000 usa el mismo orden en las dos consultas, y se saca un comentario que ya era falso
- 2026-08-21: fix(productos): `precios/apply` decide la revisión con el precio de la base, no con el del navegador
- 2026-08-21: fix(productos): el contraste se mide con el umbral que corresponde, y se resuelve sin tocar ningún theme
- 2026-08-21: fix(productos): con un control activo, la lista ES la población de esa card — siempre
- 2026-08-21: fix(productos): la card y el listado dan el mismo número, y un conteo parcial deja de verse sano
- 2026-08-21: fix(productos): la revisión de precio se marca donde el precio cambia, y solo ahí
- 2026-08-21: fix(productos): el contador de "Para revisar" miraba un universo distinto que el listado
- 2026-08-21: feat(productos): la pantalla del celular sale de la tarjeta gigante y estrena "Para revisar"
- 2026-08-18: feat(productos): la tarjeta avisa cuando un producto se vende sin ganancia, y el botón llega a 44 px
- 2026-08-18: fix(productos): el listado pide los cuatro campos que el mapper leía y nadie traía
- 2026-08-18: feat(productos): la ficha de sólo lectura, y Ver deja de llevar al mismo lado que Editar
- 2026-08-18: feat(productos): los botones van a la vista y la capa superpuesta se saca
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: feat(productos): la tarjeta avisa cuando un producto se vende sin ganancia, y el botón llega a 44 px
- 2026-08-18: fix(productos): el listado pide los cuatro campos que el mapper leía y nadie traía
- 2026-08-18: feat(productos): la ficha de sólo lectura, y Ver deja de llevar al mismo lado que Editar
- 2026-08-18: feat(productos): los botones van a la vista y la capa superpuesta se saca
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: feat(productos): la ficha de sólo lectura, y Ver deja de llevar al mismo lado que Editar
- 2026-08-18: feat(productos): los botones van a la vista y la capa superpuesta se saca
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: feat(productos): los botones van a la vista y la capa superpuesta se saca
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: feat(productos): los botones van a la vista y la capa superpuesta se saca
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: fix(productos): la tarjeta muestra el precio que se cobra, y el servicio no dice $0,00
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: feat(productos): la lista de tarjetas pagina, y todas las tarjetas miden lo mismo
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-18: fix(productos): el precio de la tarjeta dice en qué escala está, y Editar entra
- 2026-08-18: feat(productos): la línea de equivalencia en la tarjeta — sin tocar la API
- 2026-08-18: feat(productos): las tarjetas en angosto, la tabla intacta en escritorio
- 2026-08-07: refactor(sunmi): separar el tono de la fila de su intensidad
- 2026-08-07: SunmiTable: densidad, align, render, ordenable, filaExpandible y tono de fila
- 2026-08-07: feat(precios): regla de recargo fijo por unidad, por ubicación
- 2026-08-07: fix(productos): mostrar el costo unitario también en los locales
- 2026-08-07: fix(precios): que una suba de costo arrastre el precio de venta de cada local
- 2026-08-07: refactor(sunmi): separar el tono de la fila de su intensidad
- 2026-08-07: SunmiTable: densidad, align, render, ordenable, filaExpandible y tono de fila
- 2026-08-07: SunmiTable: densidad, align, render, ordenable, filaExpandible y tono de fila
- 2026-08-06: feat(listas): vistas por producto en el área principal y reportes PDF
- 2026-08-06: feat(listas): vistas por producto en el área principal y reportes PDF
- 2026-07-28: feat(productos): codigo de barras propio por ubicacion
- 2026-07-28: fix(productos): permitir editar la ficha al local propietario
- 2026-07-27: feat(pos): agregar servicios de importe variable
- 2026-07-26: fix(productos): aislar el precio de costo según origen y propietario
- 2026-07-26: fix(security): cerrar fugas operativas entre ubicaciones
- 2026-07-26: fix(security): completar aislamiento y permisos por local
- 2026-07-26: fix(security): endurecer permisos y aislamiento entre grupos y locales
- 2026-07-26: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- 2026-07-25: feat(combos): permitir activar y desactivar combos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-25: feat(combos): módulo de combos exclusivos por local
- 2026-07-23: feat(productos,proveedores): visibilidad depósito ↔ locales
- 2026-06-16: fix: asegurar productos del deposito al crear producto
- 2026-06-10: feat: productos — go-to-page, sticky header and optional internal code column
