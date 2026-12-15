-- LA MOZZARELLA PALADINI (3749) PASA A COMPRARSE POR PIEZA Y CONTARSE POR PESO.
--
-- Pedido de Emanuel del 2026-12-15, urgente: la recepción #1079 del depósito
-- (Progreso) no se podía cargar porque la pantalla exigía un número entero y el
-- papel trae 14,13 kg.
--
-- ── POR QUÉ ESTABA MAL ────────────────────────────────────────────────────
--
-- `crear_producto` con "kg" la dejó con `modoCompraProveedor` BULTO y sin peso
-- de referencia. Kilo + compra por bulto es la configuración del trozado y el
-- pan: la cantidad del papel cuenta CAJONES, enteros (`kilosQueFacturaElRenglon`
-- no la toma como kilos). Una barra que el proveedor factura por peso necesita la
-- del fiambre de peso variable: compra por pieza, peso de referencia, depósito
-- por peso (`esProductoFiambre` + `elDepositoCuentaPorKilo`).
--
-- ── EL MOLDE ──────────────────────────────────────────────────────────────
--
-- "mozzarella tremblay" (2888), la otra barra de mozzarella del depósito, que
-- funciona: kg, compra UNIDAD, peso de referencia 4,3, peso variable, venta en
-- depósito PESO, stock BULTO, pedido UNIDAD, envío SOLO_UNIDAD. Los tres
-- últimos la 3749 ya los tiene. Cambian solo la compra y el peso de referencia.
-- No se tocan costos, precios, márgenes, stock ni la recepción.
--
-- ── VA JUNTO CON EL ARREGLO DE LOS KILOS ─────────────────────────────────
--
-- Con compra por pieza, la recepción estimaba los kilos de una línea como
-- `cantidad × peso de referencia` aunque la cantidad ya fueran kilos (el
-- defecto de la barra cremac en la misma #1079). El arreglo
-- (`kilosAlAbrirElPedido` / `kilosDelCierre`) sale en el mismo despliegue; sin
-- él, esta migración haría ingresar 14,13 × 4,3.
--
-- ── SEGURIDAD ─────────────────────────────────────────────────────────────
--
-- Solo toca la fila si HOY tiene exactamente la configuración que dejó el alta
-- (nombre, kg, compra BULTO, sin peso de referencia). En cualquier otra base
-- —desarrollo, pruebas— o si alguien ya la cambió, no hace nada. La fila de la
-- Bitácora se escribe solo si el UPDATE tocó algo, así que es idempotente.

WITH cambiada AS (
  UPDATE "ProductoBase"
     SET "modoCompraProveedor" = 'UNIDAD',
         "pesoReferenciaKg"    = 4.3,
         "pesoEsFijo"          = false,
         "modoVentaDeposito"   = 'PESO',
         "updatedAt"           = CURRENT_TIMESTAMP
   WHERE "id" = 3749
     AND "nombre" = 'Mozzarella Paladini'
     AND "unidad_medida" = 'kg'
     AND "modoCompraProveedor" = 'BULTO'
     AND "pesoReferenciaKg" IS NULL
  RETURNING "id", "grupoId", "creadoEnLocalId", "nombre"
)
INSERT INTO "AuditoriaBitacora"
  ("createdAt", "usuarioId", "operadorId", "localId", "grupoId", "accion", "entidad", "entidadId", "entidadNombre", "cambios", "origen")
SELECT CURRENT_TIMESTAMP, NULL, NULL, c."creadoEnLocalId", c."grupoId",
       'producto.configuracion_operativa', 'Producto', c."id"::text, c."nombre",
       jsonb_build_array(jsonb_build_object(
         'entidad', 'Producto',
         'nombre', c."nombre",
         'motivo', 'Corrección urgente de la recepción #1079: la barra se factura por peso (14,13 kg) y la ficha la compraba por bulto, con enteros. Molde: mozzarella tremblay (2888).',
         'campos', jsonb_build_array(
           jsonb_build_object('campo', 'modoCompraProveedor', 'label', 'Compra al proveedor', 'antes', 'BULTO', 'despues', 'UNIDAD'),
           jsonb_build_object('campo', 'pesoReferenciaKg', 'label', 'Peso de referencia (kg)', 'antes', NULL, 'despues', 4.3)
         )
       )),
       'MIGRACION'
  FROM cambiada c;
