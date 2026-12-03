-- LOS IMPORTES DE LAS VENTAS CORREGIDAS CON DESCUENTO O CON RECARGO (2026-12-03).
--
-- Hasta este día "Corregir venta" (la corrección completa) armaba el total sin
-- recargo pero dejaba en la venta el recargo de antes de corregir: el
-- porcentaje, el importe, el medio que lo impuso y el "total antes del
-- recargo" quedaban de la venta original y contradecían al total. La
-- corrección ahora guarda la venta con la cuenta de la caja
-- (`app/api/pos-ventas/venta/[id]/corregir/route.js`); esto arregla las que ya
-- están guardadas.
--
-- QUÉ SE CONSIDERA BIEN, Y POR QUÉ NO SE SUMA UN RECARGO A LAS VIEJAS.
-- Los pagos de una venta corregida suman su total: es lo que se cobró, y está
-- en el arqueo del turno. Sumarle ahora un recargo rompería esa igualdad y
-- cambiaría plata ya rendida. Por eso el recargo de una venta corregida es lo
-- que el total tiene de más sobre subtotal − descuento (cero si no tiene), que
-- es lo mismo que ya muestran "Ver venta" y el reporte
-- (`recargoDeLaVenta`, `lib/reportes-ventas/rentabilidadProductos.js`). Y las
-- ganancias quedan como las guarda la caja: la bruta, la mercadería cobrada
-- (total − recargo) menos el costo; la neta, el neto recibido menos el costo.
-- El total y la comisión no cambian: salen de los pagos y ya cuadraban.
--
-- QUÉ TOCA: solo ventas con una corrección COMPLETA, no anuladas, que tengan o
-- hayan tenido descuento (`descuento` o sus tres partes) o recargo; y de ellas
-- solo las columnas de recargo y de ganancia que difieren. No toca líneas,
-- pagos, cantidades, precios ni costos, ni ventas sin corregir, ni la
-- corrección simple (no cambia importes).
--
-- CONSTANCIA: una fila de `AuditoriaBitacora` por venta cambiada, con el valor
-- viejo y el nuevo de cada columna que cambió
-- (accion = 'venta.migracion_importes_correccion').
--
-- Correrla dos veces no cambia nada la segunda: una venta ya arreglada no
-- difiere en ninguna columna y queda afuera.

WITH candidatas AS (
  SELECT
    v.id,
    v."localId",
    v.numero,
    v."totalAntesRecargo",
    v."recargoPagoPct",
    v."recargoPagoImporte",
    v."recargoPagoMedio",
    v."recargoPagoMedioCobroLocalId",
    v."recargoPagoMedioNombre",
    v."recargoPagoModalidadId",
    v."recargoPagoModalidadNombre",
    v."gananciaBruta",
    v."gananciaNeta",
    GREATEST(0, ROUND(v.total - (v.subtotal - v.descuento), 2)) AS recargo_nuevo,
    v."netoRecibido",
    v."costoTotal",
    v.total
  FROM "Venta" v
  WHERE v.corregida = true
    AND v."anuladaEn" IS NULL
    AND EXISTS (SELECT 1 FROM "VentaCorreccion" c WHERE c."ventaId" = v.id AND c.tipo = 'COMPLETA')
    AND (
      v.descuento > 0
      OR COALESCE(v."descuentoManual", 0) > 0
      OR COALESCE(v."descuentoAutomatico", 0) > 0
      OR COALESCE(v."descuentoPorPuntos", 0) > 0
      OR COALESCE(v."recargoPagoImporte", 0) > 0
      OR COALESCE(v."recargoPagoPct", 0) > 0
    )
),
calculadas AS (
  SELECT
    k.*,
    k.total - k.recargo_nuevo AS total_antes_nuevo,
    CASE WHEN k.recargo_nuevo = 0 THEN 0 ELSE k."recargoPagoPct" END AS pct_nuevo,
    CASE WHEN k.recargo_nuevo = 0 THEN NULL ELSE k."recargoPagoMedio" END AS medio_nuevo,
    CASE WHEN k.recargo_nuevo = 0 THEN NULL ELSE k."recargoPagoMedioCobroLocalId" END AS medio_cobro_nuevo,
    CASE WHEN k.recargo_nuevo = 0 THEN NULL ELSE k."recargoPagoMedioNombre" END AS medio_nombre_nuevo,
    CASE WHEN k.recargo_nuevo = 0 THEN NULL ELSE k."recargoPagoModalidadId" END AS modalidad_nueva,
    CASE WHEN k.recargo_nuevo = 0 THEN NULL ELSE k."recargoPagoModalidadNombre" END AS modalidad_nombre_nueva,
    (k.total - k.recargo_nuevo) - k."costoTotal" AS ganancia_bruta_nueva,
    k."netoRecibido" - k."costoTotal" AS ganancia_neta_nueva
  FROM candidatas k
),
objetivo AS (
  SELECT c.*
  FROM calculadas c
  WHERE c."totalAntesRecargo" IS DISTINCT FROM c.total_antes_nuevo
     OR c."recargoPagoPct" IS DISTINCT FROM c.pct_nuevo
     OR c."recargoPagoImporte" IS DISTINCT FROM c.recargo_nuevo
     OR c."recargoPagoMedio" IS DISTINCT FROM c.medio_nuevo
     OR c."recargoPagoMedioCobroLocalId" IS DISTINCT FROM c.medio_cobro_nuevo
     OR c."recargoPagoMedioNombre" IS DISTINCT FROM c.medio_nombre_nuevo
     OR c."recargoPagoModalidadId" IS DISTINCT FROM c.modalidad_nueva
     OR c."recargoPagoModalidadNombre" IS DISTINCT FROM c.modalidad_nombre_nueva
     OR c."gananciaBruta" IS DISTINCT FROM c.ganancia_bruta_nueva
     OR c."gananciaNeta" IS DISTINCT FROM c.ganancia_neta_nueva
),
constancia AS (
  INSERT INTO "AuditoriaBitacora" ("usuarioId", "operadorId", "localId", "grupoId", accion, entidad, "entidadId", "entidadNombre", cambios)
  SELECT
    NULL,
    NULL,
    o."localId",
    (SELECT c."grupoId" FROM "VentaCorreccion" c WHERE c."ventaId" = o.id ORDER BY c.id DESC LIMIT 1),
    'venta.migracion_importes_correccion',
    'Venta',
    o.id::text,
    'Ticket #' || o.numero,
    jsonb_build_array(jsonb_build_object(
      'entidad', 'Venta',
      'nombre', 'Ticket #' || o.numero,
      'id', o.id::text,
      'motivo', 'Corrección de los importes de una venta corregida: el recargo y la ganancia quedan con la cuenta de la caja',
      'campos', (
        SELECT jsonb_agg(jsonb_build_object('campo', x.campo, 'label', x.label, 'antes', x.antes, 'despues', x.despues))
        FROM (VALUES
          ('totalAntesRecargo', 'Total antes del recargo', to_jsonb(o."totalAntesRecargo"), to_jsonb(o.total_antes_nuevo)),
          ('recargoPagoPct', 'Recargo %', to_jsonb(o."recargoPagoPct"), to_jsonb(o.pct_nuevo)),
          ('recargoPagoImporte', 'Recargo', to_jsonb(o."recargoPagoImporte"), to_jsonb(o.recargo_nuevo)),
          ('recargoPagoMedio', 'Medio del recargo', to_jsonb(o."recargoPagoMedio"), to_jsonb(o.medio_nuevo)),
          ('recargoPagoMedioCobroLocalId', 'Medio de cobro del recargo', to_jsonb(o."recargoPagoMedioCobroLocalId"), to_jsonb(o.medio_cobro_nuevo)),
          ('recargoPagoMedioNombre', 'Nombre del medio del recargo', to_jsonb(o."recargoPagoMedioNombre"), to_jsonb(o.medio_nombre_nuevo)),
          ('recargoPagoModalidadId', 'Modalidad del recargo', to_jsonb(o."recargoPagoModalidadId"), to_jsonb(o.modalidad_nueva)),
          ('recargoPagoModalidadNombre', 'Nombre de la modalidad del recargo', to_jsonb(o."recargoPagoModalidadNombre"), to_jsonb(o.modalidad_nombre_nueva)),
          ('gananciaBruta', 'Ganancia bruta', to_jsonb(o."gananciaBruta"), to_jsonb(o.ganancia_bruta_nueva)),
          ('gananciaNeta', 'Ganancia neta', to_jsonb(o."gananciaNeta"), to_jsonb(o.ganancia_neta_nueva))
        ) AS x(campo, label, antes, despues)
        WHERE x.antes IS DISTINCT FROM x.despues
      )
    ))
  FROM objetivo o
)
UPDATE "Venta" v
SET
  "totalAntesRecargo" = o.total_antes_nuevo,
  "recargoPagoPct" = o.pct_nuevo,
  "recargoPagoImporte" = o.recargo_nuevo,
  "recargoPagoMedio" = o.medio_nuevo,
  "recargoPagoMedioCobroLocalId" = o.medio_cobro_nuevo,
  "recargoPagoMedioNombre" = o.medio_nombre_nuevo,
  "recargoPagoModalidadId" = o.modalidad_nueva,
  "recargoPagoModalidadNombre" = o.modalidad_nombre_nueva,
  "gananciaBruta" = o.ganancia_bruta_nueva,
  "gananciaNeta" = o.ganancia_neta_nueva
FROM objetivo o
WHERE v.id = o.id;
