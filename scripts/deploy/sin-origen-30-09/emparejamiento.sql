-- SIN-ORIGEN-30-09 · EMPAREJAMIENTO DE LOS MOVIMIENTOS SIN ORIGEN CON SU DOCUMENTO
--
-- SOLO LECTURA. Una sola sentencia, sin tablas ni vistas temporales (una
-- transacción READ ONLY no deja crear ni siquiera una vista temporal: medido).
-- Se corre así, y no de otra forma:
--
--   psql "$URL" -X -v ON_ERROR_STOP=1 \
--     -c 'BEGIN TRANSACTION READ ONLY' -f emparejamiento.sql -c 'ROLLBACK'
--
-- NO SE CORRIÓ CONTRA PRODUCCIÓN. Se validó en una copia descartable con
-- `scripts/pruebas-db/sinOrigen3009Emparejamiento.mjs`, que arma el mismo caso
-- con las rutas de la app y compara cada pareja contra el origen verdadero.
--
-- QUÉ EMPAREJA. Cada movimiento del Libro de Stock con origen SIN_ORIGEN del día
-- que cambió la CANTIDAD (los que cuenta `stock_movimiento_sin_comprobante`;
-- los que solo mueven el tránsito no cuentan) contra los documentos de la
-- aplicación que movían stock ese día, por:
--
--   · ubicación (`localId`) y ficha (`productoBaseId`), las dos del movimiento;
--   · instante: el del movimiento contra el del documento, con una ventana de
--     15 s para los dos lados (antes de `cec81f13` el stock se movía ANTES de
--     crear la venta y la cabecera de la transferencia; después, al revés);
--   · cantidad, según el documento:
--       VENTA                lo consumido por la venta en esa ficha, consolidado
--                            como lo consolida `aplicarConsumoStock`: la línea
--                            común en `cantidadStock` y, si es combo, sus
--                            componentes en vez de la línea; con signo menos.
--                            Lo consumido AL CREARLA: en la venta interna, lo
--                            que manda su remito (la recepción reescribe las
--                            líneas); en la corregida, las líneas de hoy más lo
--                            que cada corrección devolvió (`impactoStock`).
--       CORRECCION_VENTA y   `VentaCorreccion.impactoStock`, que guarda el delta
--       ANULACION_VENTA      exacto por `productoLocalId`.
--       TRANSFERENCIA_ENVIO  lo enviado (`TransferenciaDetalle.cantidad`, en
--                            unidades de stock), con signo menos, en el origen.
--                            Menos el remito de una venta interna: ése va
--                            SOLO_TRANSITO y el depósito lo descuenta la VENTA
--                            (igual el 30/09: `pos-ventas/crear` en `cec81f13^`).
--       COMPRA_PROVEEDOR     `PedidoProveedorDetalle.stockIngresado`, en el
--                            depósito.
--       AJUSTE_MANUAL        la cantidad FINAL de `AuditoriaStock` contra la
--                            cantidad posterior del movimiento. No el delta: el
--                            ajuste viejo escribía un valor absoluto y su
--                            auditoría podía decir 10 → 7 mientras el libro
--                            decía 9 → 7 (`cec81f13`).
--       TRANSFERENCIA_       SIN cantidad: la que entra al destino (y la que
--       RECEPCION            vuelve al origen por "Producto dañado") sale de un
--                            plan de conversión de presentaciones que no queda
--                            guardado. Se exige que la ficha esté en el remito,
--                            que el movimiento sume y que caiga en la ventana.
--
-- EL LIBRO NO GUARDA EL TXID. No hay con qué atar un movimiento a su
-- transacción: por eso la ventana y la unicidad.
--
-- CÓMO CLASIFICA. Un movimiento es:
--   UNO_A_UNO   tiene UN solo documento candidato, y ese documento (en esa
--               ubicación y ficha) no es candidato de ningún otro movimiento
--               sin origen. Solo éstos los toca la reparación.
--   AMBIGUO     más de un candidato, o un candidato compartido. Típico: dos
--               ventas iguales del mismo producto dentro de la ventana.
--   SIN_PAREJA  ningún candidato.
--
-- QUÉ DEVUELVE. Una fila por ubicación, clasificación y origen propuesto, y los
-- totales por ubicación y del día (las filas con `clasificacion` en null).

-- <núcleo>
WITH
param AS (
  SELECT DATE '2026-09-30' AS dia, interval '15 seconds' AS ventana
),
mov AS (
  SELECT m."id", m."localId", m."productoBaseId", m."instante", m."cantidadPosterior",
         COALESCE(m."cantidadPosterior", 0) - COALESCE(m."cantidadAnterior", 0) AS delta
  FROM "MovimientoStock" m CROSS JOIN param p
  WHERE m."origen" = 'SIN_ORIGEN'
    AND m."dia" = p.dia
    AND COALESCE(m."cantidadPosterior", 0) <> COALESCE(m."cantidadAnterior", 0)
),
-- Los documentos del día, con un día de margen para cada lado (el día del libro
-- es el argentino; los instantes de la app, UTC).
-- Lo que la venta CONSUMIÓ al crearse, que no siempre es lo que dicen hoy sus
-- líneas: la recepción de una venta interna y la corrección las reescriben.
consumo_venta AS (
  -- La venta interna: el depósito descontó lo que manda el remito, que la
  -- recepción no reescribe (reescribe las líneas de la venta).
  SELECT t."ventaId", pl."baseId" AS "productoBaseId", td."cantidad" AS cantidad
  FROM "Transferencia" t
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id" AND NOT td."agregadoEnRecepcion"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  WHERE t."ventaId" IS NOT NULL
  UNION ALL
  -- La venta común: sus líneas de hoy...
  SELECT d."ventaId", d."productoBaseId", COALESCE(d."cantidadStock", d."cantidad")
  FROM "VentaDetalle" d
  WHERE NOT d."esServicio"
    AND NOT EXISTS (SELECT 1 FROM "VentaDetalleComponente" k WHERE k."ventaDetalleId" = d."id")
    AND NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = d."ventaId")
  UNION ALL
  SELECT d."ventaId", k."productoBaseId", k."cantidad"
  FROM "VentaDetalle" d
  JOIN "VentaDetalleComponente" k ON k."ventaDetalleId" = d."id"
  WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = d."ventaId")
  UNION ALL
  -- ...más lo que cada corrección le devolvió al stock al reescribirlas. La
  -- anulación no reescribe las líneas, y la de recepción es de venta interna.
  SELECT vc."ventaId", pl."baseId", (e.fila ->> 'delta')::numeric
  FROM "VentaCorreccion" vc
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(vc."impactoStock") = 'array' THEN vc."impactoStock" ELSE '[]'::jsonb END
  ) AS e(fila)
  JOIN "ProductoLocal" pl ON pl."id" = (e.fila ->> 'productoLocalId')::int
  WHERE vc."tipo" NOT IN ('ANULACION', 'RECEPCION_TRANSFERENCIA')
    AND NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = vc."ventaId")
),
doc AS (
  SELECT 'VENTA'::text AS origen, v."id" AS ref, v."localId", c."productoBaseId",
         -SUM(c.cantidad) AS delta, NULL::numeric AS posterior, v."createdAt" AS instante
  FROM "Venta" v
  CROSS JOIN param p
  JOIN consumo_venta c ON c."ventaId" = v."id"
  WHERE v."createdAt" >= p.dia - interval '1 day' AND v."createdAt" < p.dia + interval '2 days'
  GROUP BY v."id", v."localId", c."productoBaseId", v."createdAt"

  UNION ALL
  SELECT CASE WHEN vc."tipo" = 'ANULACION' THEN 'ANULACION_VENTA' ELSE 'CORRECCION_VENTA' END,
         vc."id", v."localId", pl."baseId",
         SUM((e.fila ->> 'delta')::numeric), NULL::numeric, vc."createdAt"
  FROM "VentaCorreccion" vc
  CROSS JOIN param p
  JOIN "Venta" v ON v."id" = vc."ventaId"
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(vc."impactoStock") = 'array' THEN vc."impactoStock" ELSE '[]'::jsonb END
  ) AS e(fila)
  JOIN "ProductoLocal" pl ON pl."id" = (e.fila ->> 'productoLocalId')::int
  WHERE vc."createdAt" >= p.dia - interval '1 day' AND vc."createdAt" < p.dia + interval '2 days'
  GROUP BY vc."id", vc."tipo", v."localId", pl."baseId", vc."createdAt"

  UNION ALL
  SELECT 'TRANSFERENCIA_ENVIO', t."id", t."origenId", pl."baseId",
         -SUM(td."cantidad"), NULL::numeric, COALESCE(t."fechaEnvio", t."createdAt")
  FROM "Transferencia" t
  CROSS JOIN param p
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id" AND NOT td."agregadoEnRecepcion"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  WHERE t."createdAt" >= p.dia - interval '1 day' AND t."createdAt" < p.dia + interval '2 days'
    AND t."ventaId" IS NULL
  GROUP BY t."id", t."origenId", pl."baseId", COALESCE(t."fechaEnvio", t."createdAt")

  UNION ALL
  SELECT DISTINCT 'TRANSFERENCIA_RECEPCION', t."id", lado."localId", pl."baseId",
         NULL::numeric, NULL::numeric, t."fechaRecepcion"
  FROM "Transferencia" t
  CROSS JOIN param p
  JOIN "TransferenciaDetalle" td ON td."transferenciaId" = t."id"
  JOIN "ProductoLocal" pl ON pl."id" = td."productoId"
  CROSS JOIN LATERAL (VALUES (t."destinoId"), (t."origenId")) AS lado("localId")
  WHERE t."fechaRecepcion" >= p.dia - interval '1 day' AND t."fechaRecepcion" < p.dia + interval '2 days'

  UNION ALL
  SELECT 'COMPRA_PROVEEDOR', pp."id", pp."depositoId", pl."baseId",
         SUM(ppd."stockIngresado"), NULL::numeric, pp."fechaRecibido"
  FROM "PedidoProveedor" pp
  CROSS JOIN param p
  JOIN "PedidoProveedorDetalle" ppd ON ppd."pedidoId" = pp."id" AND ppd."stockIngresado" IS NOT NULL
  JOIN "ProductoLocal" pl ON pl."id" = ppd."productoLocalId"
  WHERE pp."fechaRecibido" >= p.dia - interval '1 day' AND pp."fechaRecibido" < p.dia + interval '2 days'
  GROUP BY pp."id", pp."depositoId", pl."baseId", pp."fechaRecibido"

  UNION ALL
  SELECT 'AJUSTE_MANUAL', a."id", a."localId", pl."baseId",
         NULL::numeric, a."cantidadNueva", a."createdAt"
  FROM "AuditoriaStock" a
  CROSS JOIN param p
  JOIN "ProductoLocal" pl ON pl."id" = a."productoLocalId"
  WHERE a."transferenciaId" IS NULL
    AND a."controlStockId" IS NULL
    AND a."cantidadNueva" IS NOT NULL
    AND a."cantidadAnterior" IS DISTINCT FROM a."cantidadNueva"
    AND a."createdAt" >= p.dia - interval '1 day' AND a."createdAt" < p.dia + interval '2 days'
),
candidato AS (
  SELECT m."id" AS "movimientoId", d.origen, d.ref, d."localId", d."productoBaseId"
  FROM mov m
  CROSS JOIN param p
  JOIN doc d ON d."localId" = m."localId"
            AND d."productoBaseId" = m."productoBaseId"
            AND d.instante BETWEEN m."instante" - p.ventana AND m."instante" + p.ventana
            AND CASE
                  WHEN d.delta IS NOT NULL THEN round(d.delta, 3) = round(m.delta, 3)
                  WHEN d.posterior IS NOT NULL THEN round(d.posterior, 3) = round(m."cantidadPosterior", 3)
                  ELSE m.delta > 0
                END
),
por_movimiento AS (
  SELECT "movimientoId", count(*) AS n FROM candidato GROUP BY "movimientoId"
),
por_documento AS (
  SELECT origen, ref, "localId", "productoBaseId", count(*) AS n
  FROM candidato GROUP BY origen, ref, "localId", "productoBaseId"
),
clasificado AS (
  SELECT m."id" AS "movimientoId", m."localId", m."productoBaseId", m.delta, m."instante",
         CASE
           WHEN pm.n IS NULL THEN 'SIN_PAREJA'
           WHEN pm.n = 1 AND pd.n = 1 THEN 'UNO_A_UNO'
           ELSE 'AMBIGUO'
         END AS clasificacion,
         CASE WHEN pm.n = 1 AND pd.n = 1 THEN c.origen END AS "origenPropuesto",
         CASE WHEN pm.n = 1 AND pd.n = 1 THEN c.ref::text END AS "refPropuesta",
         COALESCE(pm.n, 0) AS candidatos
  FROM mov m
  LEFT JOIN por_movimiento pm ON pm."movimientoId" = m."id"
  LEFT JOIN candidato c ON c."movimientoId" = m."id" AND pm.n = 1
  LEFT JOIN por_documento pd ON pd.origen = c.origen AND pd.ref = c.ref
                            AND pd."localId" = c."localId" AND pd."productoBaseId" = c."productoBaseId"
)
-- </núcleo>
SELECT l."nombre" AS ubicacion,
       x.clasificacion,
       x."origenPropuesto",
       count(*) AS movimientos,
       round(sum(x.delta), 3) AS cantidad
FROM clasificado x
JOIN "Local" l ON l."id" = x."localId"
GROUP BY GROUPING SETS ((), (l."nombre"), (l."nombre", x.clasificacion, x."origenPropuesto"))
ORDER BY l."nombre" NULLS FIRST, x.clasificacion NULLS FIRST, x."origenPropuesto" NULLS FIRST;
