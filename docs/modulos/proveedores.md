# Modulo: Proveedores

**Última actualización:** 2026-12-31 11:34

## Ubicacion
- UI: `app/modulos/proveedores/page.jsx`
- APIs: `app/api/proveedores/`
- Componentes: `components/proveedores/`

## Descripcion
ABM de proveedores con informacion de contacto y dias de pedido.

## Funcionalidad principal
- Listado paginado con busqueda (nombre, CUIT, email, direccion) y filtro de estado
- Crear proveedor con dias de pedido
- Editar datos
- Eliminar (solo si no tiene productos asignados)
- Selector de opciones para dropdowns

## Dependencias

### Usado por
- Productos (proveedor_id)
- Actualizacion de Precios (proveedorId)

## APIs

### Expone
- `GET /api/proveedores/listar?search=&estado=&page=&pageSize=`
- `GET /api/proveedores/obtener?id=`
- `POST /api/proveedores/crear`
- `PUT /api/proveedores/editar`
- `DELETE /api/proveedores/eliminar`
- `GET /api/proveedores/opciones` — proveedores activos para dropdowns

### Alias
- `GET /api/catalogos/proveedores` — wrapper

## Componentes principales
- `ModalProveedor`: Modal de crear/editar

## Estado y hooks
- Estado local con `useState`

## Permisos requeridos
- `proveedores.ver`

## Modelo de datos

```prisma
model Proveedor {
  id          Int         @id @default(autoincrement())
  nombre      String
  cuit        String?     @unique
  telefono    String?
  email       String?
  direccion   String?
  dias_pedido DiaPedido[]
  activo      Boolean     @default(true)
}

enum DiaPedido {
  Lunes
  Martes
  Miercoles
  Jueves
  Viernes
  Sabado
  Domingo
}
```

## Cambios recientes
- 2026-12-31: fix: las líneas de separación no salen como cajas
- 2026-12-29: feat: el costo del depósito llega siempre a todos los locales, y cada local usa su % o el del depósito
- 2026-12-27: fix: aplicar, deshacer y cancelar una lista toman la lista y sus productos antes de decidir
- 2026-12-25: fix: aplicar una lista le pone a cada local el precio de su margen o su recargo
- 2026-12-22: feat: un vínculo activo alcanza para reconocer el producto, esté o no el proveedor en la ficha
- 2026-12-20: fix: la Bitácora lee por la conexión de la transacción en curso (AUD-54)
- 2026-12-16: fix: en `editar_renglon_recepcion` y `deshacer_edicion_renglon_recepcion` el motivo no entra en la huella de la confirmación: vale el del paso de confirmar o, si no viene, el de la previsualización
- 2026-12-16: fix: el motor de lectura (`deducirUnidad`) prueba la caja de varios bultos —del papel ("X10", "10 cajitas", "caja de 10") o del precio, desde 4 bultos y cerrando contra el subtotal impreso— (DAB #1104: 50 y 70 cajitas en vez de 5 y 7)
- 2026-12-16: feat: editar en qué factura el proveedor uno o varios renglones de una recepción preparada, y deshacerlo (MCP `previsualizar_editar_renglon_recepcion` / `editar_renglon_recepcion` y `previsualizar_deshacer_edicion_renglon_recepcion` / `deshacer_edicion_renglon_recepcion`): guarda la lectura en el renglón y lo anterior en `edicionDeLectura`, no toca ficha, stock, costos ni deuda, con Bitácora
- 2026-12-15: fix: «Coincide» en Recibir mercadería es un solo pedido (marcar-revisada lleva la decisión de precio y devuelve solo las filas de ese renglón); el botón queda ocupado hasta la respuesta y, si falla, el renglón vuelve atrás con el error a la vista
- 2026-12-15: feat: reprocesar el macheo de una recepción preparada (pantalla de Recibir mercadería y MCP `previsualizar_reprocesar_macheo_recepcion` / `reprocesar_macheo_recepcion`): completa solo los renglones sin producto, con Bitácora
- 2026-12-15: fix: la lectura corrida se decide por renglón y con evidencia, no por papel (Arcor #1085: los 65 renglones quedaban sin producto por seis vínculos aprendidos como «TABL. TOP LINE»)
- 2026-12-10: fix(mcp): un solo criterio de sobrantes y faltantes, sin recortes callados y negativos sin ambigüedad
- 2026-12-09: fix: corregir_codigo_proveedor ya no vence con muchas operaciones: el plan armaba el índice de códigos una vez por vínculo
- 2026-12-07: feat: herramientas MCP para consultar, corregir y deshacer códigos del proveedor
- 2026-12-06: feat: historia del precio de venta y deshacer un cambio de costo y precio (MCP)
- 2026-12-05: feat: las operaciones que no dejaban rastro escriben su fila en la Bitácora
- 2026-12-05: fix: ningún camino que vuelve a conciliar una lista ata un surtido a una variedad
- 2026-12-05: fix: la carga de listas por archivo respeta los surtidos del proveedor
- 2026-12-05: feat: herramienta MCP procesar_lista_precios sobre el módulo de listas de proveedor
- 2026-12-02: feat: el kit suma el estado vacío para listas (SunmiVacio)
- 2026-12-01: feat: el historial de Listas de proveedor usa el filtro de estado estándar, con el número de cada estado — SIN VERIFICAR EN PANTALLA
- 2026-11-25: fix: «Dejar como está» elegido ya no se sale de la tarjeta
- 2026-11-25: perf: tocar una tarjeta trae esa tarjeta y no la lista entera — SIN VERIFICAR en pantalla
- 2026-11-25: perf: aplicar una lista escribe en lote, con la misma auditoría y el mismo Libro de Costos
- 2026-11-25: perf: abrir una lista ya no pasa por el motor los renglones que no puede atar por nombre
- 2026-11-25: feat: una tarjeta fuera de rango ofrece «Usar precio nuevo» y «Dejar como está» — SIN VERIFICAR en pantalla
- 2026-11-25: fix: una lista leída con el lector propio del proveedor, sin decisión de columna, ya no tira la pantalla de la lista — SIN VERIFICAR en pantalla
- 2026-11-25: fix: Listas nunca queda en pantalla negra: límite de error por tarjeta y del segmento, que ofrece recargar si el sistema se actualizó — SIN VERIFICAR la causa
- 2026-11-18: fix: el texto de un vínculo por texto ya no se muestra como código, y la corrección de la recepción respeta el código compartido — SIN VERIFICAR en pantalla
- 2026-11-18: feat: las latas van por plancha entera y la pregunta del precio sigue al Factor pack en vivo — SIN VERIFICAR en pantalla
- 2026-11-06: feat: el alta desde la lista trae el costo y pregunta si el precio es por la caja o por unidad — SIN VERIFICAR en pantalla
- 2026-11-06: fix: una lista sin columna de código se lee con producto, cantidad y precio separados, y nunca toma el precio como código — SIN VERIFICAR en pantalla
- 2026-11-05: fix: la lista de precios ve lo que la recepción ya vinculó por nombre, y «Tus productos» muestra solo lo que la lista trae — SIN VERIFICAR en pantalla
- 2026-11-05: feat: regla única de unidades, tanda 5 — aplicar, confirmar la presentación y Arcor usan la pieza
- 2026-11-04: feat: listas — paquete «Sin producto en tu catálogo»: vincular o crear desde la lista
- 2026-11-04: feat: listas — con la caja cargada, el pack de la lista se pregunta también cuando nada cae en el rango
- 2026-11-04: fix: listas — el precio de un pack de la lista contra la caja del catálogo (SIN VERIFICAR en pantalla)
- 2026-11-03: fix: el recargo fijo por unidad vuelve a sumarse a cada unidad del bulto
- 2026-10-31: feat: listas — el renglón muestra su presentación, la hoja ordena y busca por tamaño (SIN VERIFICAR EN PANTALLA)
- 2026-10-31: fix: "Pueden ser de…" empareja por nombre los vinos de Carozo (tamaños, presentación, abreviaturas)
- 2026-10-31: fix: una receta que lee bien se reaplica sin preguntar, tenga títulos o no (SIN VERIFICAR en la ruta)
- 2026-10-31: fix: la receta sin títulos no se reaplica en silencio, ni la que descarta de más (SIN VERIFICAR en la ruta)
- 2026-10-31: feat: botón "Ver" en el archivo elegido al subir una lista (SIN VERIFICAR en el teléfono)
- 2026-10-24: feat: listas — "Te quedan precios sin aplicar" muestra cada producto con su «✓ Usar» y aplica esos N — SIN VERIFICAR EN PANTALLA
- 2026-10-24: feat: listas — una lista con todo aplicado se cancela o se termina; solo Terminada y Cancelada cierran — SIN VERIFICAR EN PANTALLA
- 2026-10-24: feat: listas — cancelar una lista aplicada deshace lo aplicado; terminar la deja como está — SIN VERIFICAR EN PANTALLA
- 2026-10-24: refactor: listas — la escritura de «Deshacer» sale de su ruta a revertirEnLaBase.js
- 2026-10-24: feat: listas — aviso de bajas antes de aplicar, «Para revisar» con las bajas primero y la columna sin «» — SIN VERIFICAR EN PANTALLA
- 2026-10-24: feat: listas de proveedor en dos paquetes, "Tus productos de X" y "Pueden ser de X" — SIN VERIFICAR EN PANTALLA
- 2026-10-24: fix: listas — el alcance de una lista es lo que ve la ubicación donde se subió, activo, en una sola función (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: fix: listas — los «✓ Sí» de antes de la tabla de sumados se reconstruyen, y el universo queda atado a los tres lugares (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — «Pueden ser de…» con «Aceptados» aparte, «Deshacer» y «Otro» (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: fix: listas — terminar o cancelar con precios sin aplicar abre una hoja en vez de cerrar directo (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — «Buscar en el resto de mis productos» (Pueden ser de…) SIN VERIFICAR EN PANTALLA
- 2026-10-24: feat: listas — una lista terminada tiene el reporte en la barra y en una hoja, y cuenta en pasado lo que no se aplicó (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: fix: listas — ningún nombre de la revisión se corta con "…" (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — la hoja de «Corregir» deja contestar los kilos o la caja, precargados del nombre (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: listas — un producto por kilo se compara por kilo en vez de quedar bloqueado (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: feat: revisión de una lista — elegido visible, % por dirección, «¿Es este?», caja, progreso y deshacer (SIN VERIFICAR EN PANTALLA)
- 2026-10-24: fix(listas): chip de vinculados y nunca comparar la unidad contra la caja
- 2026-10-24: fix(listas): la revisión avisa desde dónde se trabaja y vincula en un solo paso
- 2026-10-24: feat(listas): la revisión de una lista con la forma de recibir una transferencia
- 2026-10-24: refactor(listas): borrar las tres rutas que quedaron sin pantalla
- 2026-10-24: feat(listas): la revisión de una lista es una sola pantalla que arranca de tus productos (pantalla SIN VERIFICAR en navegador)
- 2026-10-23: fix(proveedores/listas): el recargo vacío vale 0 y no frena la lectura
- 2026-10-18: fix: el dueño de un local elimina sus proveedores y lleva sus listas de precios
- 2026-10-18: fix: el dueño de un local crea y edita sus propios proveedores
- 2026-10-10: feat: una explicación por tipo de papel, el CAE contra el duplicado, el cargo repartido en el costo, y se va el código de formato
- 2026-09-28: feat: declarar el origen de las escrituras de costo para el Libro de Costos
- 2026-09-19: fix: el cartel dice en cuánto difiere en vez de afirmar que el precio cambió
- 2026-09-19: feat: el resultado dice cuáles no se van a actualizar y por qué
- 2026-09-19: feat: el resultado revalida lo mismo que aplicar, y ofrece volver a leer
- 2026-09-19: fix: aplicar cero no es un cartel verde que diga "Listo"
- 2026-09-19: fix: deshacer devuelve la fila TILDADA, no solo sin aplicar
- 2026-09-19: fix: lo que el resultado cuenta es lo que aplicar escribe
- 2026-09-18: fix(listas): un producto dado de baja no participa de una lista de proveedor
- 2026-09-18: fix: el rechazo del servidor se ve donde está el pulgar
- 2026-09-18: fix: la hoja de un producto que no vino deja de ser un callejón sin salida
- 2026-09-18: feat: elegir el renglón de la lista se entra por dos puertas
- 2026-09-18: feat: un producto que "no vino" se puede buscar en la lista
- 2026-09-18: fix(listas): una lista abierta se puede cancelar, y desde los dos lados
- 2026-09-18: fix(listas): un título de rubro no es un producto
- 2026-09-18: feat(listas): la evidencia de cada columna a la vista, y cómo salir si se leyó mal
- 2026-09-17: feat: rescatar la lista que ya quedó leída con el rango en cero
- 2026-09-17: feat: "No lo cambio" deja de ser por lista y vale para las que vengan
- 2026-09-17: feat: "No es este producto" — elegir el renglón correcto de la lista
- 2026-09-17: feat: la pantalla del control, pasar a actualizar y bajar el control
- 2026-09-17: feat: la pantalla de subir pregunta para qué, y el resultado cuenta el control
- 2026-09-17: feat: subir una lista para controlar, y el 0 a 0 como control con su aviso
- 2026-09-17: feat: el modo controlar llega al motor, y controlar no escribe costos
- 2026-09-17: fix: el volver mide 44, y el nombre de la pantalla va una sola vez
- 2026-09-17: fix: lo que ya se escribió no se cuenta como "se actualiza"
- 2026-09-17: feat: pantalla 7 — tus productos de este proveedor que no cambian
- 2026-09-17: feat: Se actualizan (v2) — cada producto se toca y se puede sacar de la lista
- 2026-09-17: feat: Resultado (v2) — todas las tarjetas se tocan y llevan a su lista
- 2026-09-17: fix: la barra de la app dice dónde estás, y el volver no se va de pantalla
- 2026-09-17: fix: dos textos que no entraban a 360, vistos en la captura
- 2026-09-17: fix: "Se actualizan" dice cuántos son y cuánto aumentan de verdad
- 2026-09-17: fix: deshacer ya no se cae con 500 cuando la lista se subió dos veces
- 2026-09-17: fix: el rango que anuncia el resumen nunca se sale del configurado
- 2026-09-17: fix: el botón principal de revisar ya no ofrece un costo fuera de rango
- 2026-09-17: refactor: sacar el orden de la cola de revisión a una función pura
- 2026-09-17: fix: sacar "Arcor" escrito fijo de todo el módulo de listas
- 2026-09-17: fix: un solo título en el historial de listas
- 2026-09-17: fix: el selector de proveedor dice por qué está vacío
- 2026-09-17: feat: revisar de a uno también sirve para vincular los que no tenés
- 2026-09-17: feat: el resultado separa lo que no es trabajo y nombra el motivo real
- 2026-09-17: feat: pantalla "Los que se actualizan" (4b) en vez de la tabla vieja
- 2026-09-17: refactor: borrar la pantalla vieja del detalle de listas
- 2026-09-17: feat(listas): el sistema se acuerda de cómo se lee cada producto
- 2026-09-17: fix(listas): ningún costo fuera del rango queda listo ni se escribe solo
- 2026-09-16: fix(listas): tres cosas que la pantalla decía mal, encontradas recorriéndola
- 2026-09-16: feat(listas): las seis pantallas del diseño, enganchadas con el motor
- 2026-09-16: fix(listas): aplicar usa las reglas del lector que leyó la lista
- 2026-09-16: feat(listas): el resultado de una lista, contado como lo mira una persona
- 2026-09-16: feat(listas): la importación acepta la lista de cualquier proveedor
- 2026-09-16: feat(listas): una puerta de entrada para cualquier formato, y la API que confirma las columnas
- 2026-09-16: fix(listas): la fila que queda para revisar muestra su costo y su porcentaje
- 2026-09-16: feat(listas): la pantalla de subir pide y edita la configuración del proveedor
- 2026-09-16: feat(listas): el rango del proveedor elige la lectura, y el display deja de bloquear
- 2026-08-27: feat(compras): Facturas y Listas escriben y leen la misma memoria del proveedor
- 2026-08-09: feat(listas): TERMINADA cierra el trabajo sin cerrar la vuelta atrás
- 2026-08-09: fix(listas): la tapa cuenta lo mismo que adentro, y en productos
- 2026-08-09: feat(listas): deshacer una aplicacion, con la previa a la vista antes de confirmar
- 2026-08-09: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- 2026-08-09: fix(listas): la tapa cuenta lo mismo que adentro, y en productos
- 2026-08-09: feat(listas): deshacer una aplicacion, con la previa a la vista antes de confirmar
- 2026-08-09: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- 2026-08-09: feat(listas): deshacer una aplicacion, con la previa a la vista antes de confirmar
- 2026-08-09: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- 2026-08-09: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- 2026-08-09: feat(listas): una fila resuelta muestra qué se decidió y se puede corregir
- 2026-08-08: feat(listas): las cards son el filtro y el panel no repite el producto
- 2026-08-08: feat(listas): la pantalla dada vuelta — el producto como unidad
- 2026-08-08: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): las cards son el filtro y el panel no repite el producto
- 2026-08-08: feat(listas): la pantalla dada vuelta — el producto como unidad
- 2026-08-08: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): las cards son el filtro y el panel no repite el producto
- 2026-08-08: feat(listas): la pantalla dada vuelta — el producto como unidad
- 2026-08-08: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): la pantalla dada vuelta — el producto como unidad
- 2026-08-08: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): el catálogo del proveedor, paginado por PRODUCTO — endpoint nuevo
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): queda registrado si el vínculo lo decidió una persona o el motor
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): el macheo se guarda cuando la fila se aplica
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: fix(listas): el reporte no podía ver una confirmación al resolver el rango
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: refactor(listas): el rango sale de rangoDeLaFila en los cinco lectores
- 2026-08-08: feat(listas): la cola de pendientes se filtra en el servidor por la columna
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): el rango esperado se asienta en la cabecera, no se deja implícito
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-08: feat(listas): el motor calcula la interpretación y la confirmación vencida deja de contar — rutas SIN VERIFICAR
- 2026-08-08: feat(listas): candidatos por parecido de nombre, calculados en el servidor
- 2026-08-08: wip(listas): panel de decisión con SunmiTable — SIN VERIFICAR
- 2026-08-06: feat(listas): vistas por producto en el área principal y reportes PDF
- 2026-08-06: feat(listas): resumen orientado al ERP, con detalle por producto
- 2026-08-06: feat(listas): grilla operativa para conciliar 190 productos
- 2026-08-06: feat(listas): conciliar presentación y precio por separado, con rango esperado
- 2026-08-06: feat(listas): vistas por producto en el área principal y reportes PDF
- 2026-08-06: feat(listas): resumen orientado al ERP, con detalle por producto
- 2026-08-06: feat(listas): grilla operativa para conciliar 190 productos
- 2026-08-06: feat(listas): conciliar presentación y precio por separado, con rango esperado
- 2026-08-06: feat(listas): resumen orientado al ERP, con detalle por producto
- 2026-08-06: feat(listas): grilla operativa para conciliar 190 productos
- 2026-08-06: feat(listas): conciliar presentación y precio por separado, con rango esperado
- 2026-08-06: feat(listas): grilla operativa para conciliar 190 productos
- 2026-08-06: feat(listas): conciliar presentación y precio por separado, con rango esperado
- 2026-08-06: feat(listas): conciliar presentación y precio por separado, con rango esperado
- 2026-08-05: fix(listas): separar la cantidad contenida de la base del precio
- 2026-08-05: fix(listas): dar salida operativa a las filas por revisar
- 2026-08-05: fix(precios): la vista "Listas" mostraba solo las filas ya aplicadas
- 2026-08-05: fix(precios): aplicar listas por tandas sin cerrar la importación
- 2026-08-05: fix(precios): permitir cancelar una importación y liberar su archivo
- 2026-08-05: feat(precios): pantalla de revisión producto por producto antes de aplicar
- 2026-08-05: feat(precios): aplicar los costos de una lista de proveedor
- 2026-08-05: feat(precios): vincular a mano las filas no macheadas de una lista
- 2026-08-05: feat(precios): agregar interfaz de listas de proveedores
- 2026-08-05: feat(precios): persistir conciliaciones de proveedores
- 2026-08-05: fix(listas): separar la cantidad contenida de la base del precio
- 2026-08-05: fix(listas): dar salida operativa a las filas por revisar
- 2026-08-05: fix(precios): la vista "Listas" mostraba solo las filas ya aplicadas
- 2026-08-05: fix(precios): aplicar listas por tandas sin cerrar la importación
- 2026-08-05: fix(precios): permitir cancelar una importación y liberar su archivo
- 2026-08-05: feat(precios): pantalla de revisión producto por producto antes de aplicar
- 2026-08-05: feat(precios): aplicar los costos de una lista de proveedor
- 2026-08-05: feat(precios): vincular a mano las filas no macheadas de una lista
- 2026-08-05: feat(precios): agregar interfaz de listas de proveedores
- 2026-08-05: feat(precios): persistir conciliaciones de proveedores
- 2026-08-05: fix(listas): dar salida operativa a las filas por revisar
- 2026-08-05: fix(precios): la vista "Listas" mostraba solo las filas ya aplicadas
- 2026-08-05: fix(precios): aplicar listas por tandas sin cerrar la importación
- 2026-08-05: fix(precios): permitir cancelar una importación y liberar su archivo
- 2026-08-05: feat(precios): pantalla de revisión producto por producto antes de aplicar
- 2026-08-05: feat(precios): aplicar los costos de una lista de proveedor
- 2026-08-05: feat(precios): vincular a mano las filas no macheadas de una lista
- 2026-08-05: feat(precios): agregar interfaz de listas de proveedores
- 2026-08-05: feat(precios): persistir conciliaciones de proveedores
- 2026-07-26: fix(security): completar aislamiento y permisos por local
- 2026-07-26: fix(security): endurecer permisos y aislamiento entre grupos y locales
- 2026-07-26: feat(ui): desactivar historial/autocompletado nativo del navegador en buscadores
- 2026-07-23: feat(productos,proveedores): visibilidad depósito ↔ locales
