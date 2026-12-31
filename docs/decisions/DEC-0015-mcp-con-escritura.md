# DEC-0015 — El MCP escribe por las mismas rutas que la pantalla, con un alcance aparte y dos pasos para lo masivo

**Fecha:** 2026-12-04
**Estado:** Vigente, en la rama `mcp-escritura`, SIN DESPLEGAR. Interruptor
`MCP_ESCRITURA` en `docker-compose.prod.yml`, puesto en "1" en la rama: el
despliegue lo dispara Emanuel.
**Alcance:** qué puede escribir el chat del cliente en su ERP y con qué
resguardos. Continúa [DEC-0014](DEC-0014-servidor-mcp-de-solo-lectura.md).

## Contexto

La primera tanda (solo lectura) está en producción desde `66112113` y se probó
con datos reales. El paso siguiente es que el chat cargue cosas: un producto,
un costo, un aumento de una lista, el pedido que está en una foto. El riesgo es
el obvio: que el MCP termine teniendo su propia versión de las reglas de
negocio, o que un "subí todo un 10 %" se ejecute sin que nadie vea qué toca.

## Decisión

1. **Cada herramienta de escritura corre adentro del servidor LA MISMA RUTA que
   usa la pantalla**, como el usuario dueño del token (igual que la lectura:
   `lib/mcp/rutaDelErp.js`). No hay reglas copiadas. Donde la pantalla arma el
   cuerpo en el cliente, el armado se sacó a una función compartida y la
   pantalla la usa igual: `lib/productos/formularioDeProducto.js` para el
   formulario de producto (incluido el margen derivado de la venta, que antes
   vivía en `onChangeVenta`) y `lineaLista` en
   `lib/compras-proveedor/importacion/payload.js` para el pedido importado.
2. **Dos alcances OAuth**: `erp.lectura` y `erp.escritura` (se acepta también
   con dos puntos). Escritura incluye lectura. Las conexiones existentes quedan
   en lectura; para escribir hay que volver a autorizar, y la pantalla de
   consentimiento dice "Lectura y escritura". Con `MCP_ESCRITURA` apagado, un
   pedido de escritura se concede como lectura y las herramientas de escritura
   no se listan.
3. **Además del alcance, el permiso del ERP de la pantalla equivalente**:
   `productos.crear` para crear un producto, `productos.editar` para editarlo,
   cambiar costo o precio y los dos masivos, `compras.crear` para el pedido a
   proveedor. Se mira antes de llamar y la ruta lo vuelve a mirar. El usuario
   con "*" pasa todo.
4. **Todas van marcadas como no readOnly**, y `destructiveHint` en las que
   pisan un dato existente (editar, costo, precio, masivos). Crear producto y
   crear pedido no son destructivas.
5. **Lo que toca más de un producto va en dos pasos**: previsualizar (la misma
   ruta de previsualización que usa la pantalla de actualización de precios)
   devuelve antes → después producto por producto y un id de confirmación que
   vence a los 10 minutos (`McpConfirmacion`, guardado como hash); aplicar exige
   ese id, del mismo usuario, cliente y herramienta, con los mismos argumentos,
   sin usar, y vuelve a previsualizar: si un solo centavo de un solo producto
   cambió, rechaza y pide previsualizar de nuevo.
6. **El pedido a proveedor no machea por su cuenta**: corre la misma
   preparación que la importación de un pedido desde archivo
   (`prepararLineasImportadas`, el motor de vínculos de siempre). Lo que no
   queda listo vuelve al chat como pendiente, con qué le falta y sus
   candidatos, y no se crea nada hasta que el chat lo resuelva.
7. **Auditoría doble**: la Bitácora del ERP con el usuario real como autor (la
   ruta siembra el contexto con `getUsuarioSession`; el MCP le abre a cada
   llamada su propio contexto con `conAuditoriaPropia` para que dos llamadas no
   compartan buffer) y el registro de llamadas del MCP con argumentos y, para
   las escrituras, el resultado (`McpLlamada.resultado`).
8. **Seguridad del OAuth**: límite de pedidos por IP y total en
   `/api/oauth/register` y `/api/oauth/token` (429 con `Retry-After`), y
   limpieza de códigos, tokens y confirmaciones vencidos hace más de un día,
   como mucho cada diez minutos, sin bloquear el pedido.

## Lecturas que cambiaron en la misma tanda

- `buscar_productos` y `ver_producto` aceptan no indicar local: recorren las
  ubicaciones que el usuario puede ver (hasta 30) y juntan costo y precio de
  cada una.
- `consultar_ventas` trae el operario de cada venta (`operadorId` del POS),
  filtra por franja horaria (hora de Argentina, de cada día del período, el
  hasta no incluido, puede cruzar la medianoche) y por operario, y el resumen
  trae totales por operario y por turno de caja (con el nombre del turno
  operativo cuando lo tiene). Las rutas de reportes de ventas aceptan esos
  parámetros opcionales; sin ellos contestan lo mismo que antes.

## Compras y recepción desde el chat (2026-12-10)

Verificado en código y contra Postgres (`scripts/pruebas-db/mcpComprasYRecepcion.mjs`,
contrapruebas `MC-`). Las herramientas están en `lib/mcp/herramientasCompras.js`
y llaman a las rutas de la pantalla; las reglas que no estaban claras se
sacaron de las pantallas, no se inventaron.

- **Estados de pedido**: el ERP tiene Borrador, Confirmado, Enviado, Recibido y
  Anulado (`EstadoPedidoProveedor`). No hizo falta inventar ninguno.
  `cambiar_estado_pedido_proveedor` confirma un borrador o lo marca enviado
  (sobre un borrador, confirma y envía, como la pantalla). No hay vuelta a
  borrador.
- **Editar** (`editar_pedido_proveedor`): solo en Borrador, que es lo único que
  la pantalla edita, aunque la ruta de quitar ítems acepte uno enviado. Pasa
  por `editar-item`, `agregar-item` y `eliminar-item`. Esa ruta de editar no
  escribe fila en la Bitácora (anterior a esta tanda); la operación del MCP sí,
  con el antes y el después de cada renglón. No tiene anulación: dentro de una
  prueba, `revertir_prueba_erp` la bloquea mostrando el antes.
- **Confirmar la recepción** (`confirmar_recepcion`): las decisiones de precio
  y el cierre van en UNA llamada a `recibir`, con el campo `decisionesDePrecio`
  (la pantalla no lo manda). Hasta el 2026-12-10 iban por `aceptar-precio` una
  por una, como los clics de la hoja: 300 renglones tardaban más de dos minutos
  y un corte a mitad dejaba elecciones guardadas sin recepción. Ahora `recibir`
  las guarda en lote con los controles de esa misma ruta
  (`lib/compras-proveedor/comprobante/aceptarPrecioServer.js`, que la ruta
  también usa) en la misma transacción que el cierre: o entra todo o no entra
  nada (`docs/architecture/topes-de-transaccion.md`).
  Lo que ya se eligió en la pantalla queda, y solo lo cambia el costo dicho para
  ese renglón (2026-12-31). En los que nadie contestó, el costo por defecto es el
  más alto de los dos (`decisionDeCostoSugerida`).
  Un monto escrito a mano viaja en `costosElegidos` de `recibir` —campo nuevo,
  la pantalla no lo manda— y no entra si se mueve más del 35 %
  (`lib/compras-proveedor/recepcion/costoElegido.js`). Pide también
  `compras.crear`, como la ruta de recibir, y lo pregunta antes de escribir.
- **Defecto anotado, no arreglado** (no cambia ninguna pantalla):
  `aceptar-precio` guarda la diferencia en `ComprobanteLinea.diferenciaPct`,
  `Decimal(6,3)`; una diferencia de 1000 % o más desborda y la ruta contesta
  500. La pantalla, entonces, no puede aceptar ese precio, y el MCP lo bloquea
  antes de escribir con el mismo criterio
  (`DIFERENCIA_PCT_QUE_SE_PUEDE_GUARDAR`).
- **Diferencia conocida con la pantalla**: el Corregir de la pantalla llama
  además a `recepcion/correccion` y `marcar-revisada`; el MCP no.
- **Faltantes** (`consultar_faltantes_proveedor`): máximo − stock − pendiente de
  recibir, en el formato de compra y para arriba a bulto entero; sin máximo,
  hasta el mínimo. Los renglones que devuelve los acepta
  `crear_pedido_proveedor` tal cual. La ruta del catálogo trae tres campos
  nuevos, aditivos: `stockUnidades`, `stockMinUnidades`, `stockMaxUnidades`.
- **Cuenta corriente** (`consultar_cuenta_corriente_proveedor`): lee la misma
  ruta que Finanzas (`/api/finanzas/pagos-proveedores`), sin las anuladas, por
  ubicación; `todasLasUbicaciones` da el total con el desglose por local.
- Sin migración. La operación madre de cada escritura pasa su `operacionId` a
  las filas que escriben las rutas (`conAuditoriaPropia` y `llamarRuta`). Que
  las filas del `after()` de una ruta cuelguen de la madre está verificado
  solo como mecanismo: en un script `after()` no corre.

## Consecuencias

- Una regla de negocio que cambie en la ruta cambia también para el chat, sin
  tocar el MCP.
- Una conexión vieja no escribe nunca: el usuario tiene que reconectar.
- La previsualización se hace dos veces (al pedir y al aplicar): es el precio
  de detectar que los datos cambiaron en el medio.
- Verificado de punta a punta contra `next start` el 2026-12-04: una escritura
  por el MCP queda en la Bitácora con el usuario del token como autor.
