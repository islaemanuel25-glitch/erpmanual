-- REPARACIÓN DEL COSTO DIVIDIDO DOS VECES POR EL PACK EN LAS VENTAS INTERNAS (INC-0016).
--
-- Generada el 2026-12-17 19:54 UTC por scripts/correcciones/generarReparacionCostoDividido.mjs
-- con la selección de lib/anomalias/costoDivididoPorElPack.js —la del chequeo
-- costo_multiplicado_por_pack—, período 2026-05-12 a 2026-12-17:
-- 41 renglones de 25 ventas internas, 692650.12 de ganancia que no existía.
--   fuente "libro del día": 39 renglones
--   fuente "precio de la venta al costo": 2 renglones
--
-- Cada renglón lleva lo que tenía al generarse y lo que tiene que quedar: el
-- costo del Libro de Costos del DÍA DE LA VENTA o, en los días sin libro y solo
-- en ventas al costo (COSTO_PURO), el precio cobrado, en la escala del
-- renglón; y la ganancia contra ese costo. Se toca solo si sigue con el costo y
-- la ganancia de antes y no está ya en "ReparacionCostoVenta": correrla dos
-- veces no cambia nada la segunda. La cabecera se mueve por la diferencia
-- exacta de lo que se tocó. Aborta sin escribir nada si algún renglón que
-- existe en esta base es de una venta comercial o no trae su fuente de costo;
-- en una base sin esas ventas no hace nada.
--
-- Sin fuente de costo, NO reparados (días sin libro, no COSTO_PURO o el costo no
-- es el precio ÷ factor):
--   venta 15234 (#1164) renglón 70688 · Salchicha Super Pancho Paladini · 2026-09-07T12:44:56Z · el costo no es el precio ÷ el factor
--
-- Volver atrás: node scripts/correcciones/reversionReparacionCostoDividido.mjs
-- arma la migración que devuelve cada renglón y cada venta a su valor de antes,
-- leyendo de "ReparacionCostoVenta".

DO $reparacion$
DECLARE
  v record;
  cab record;
  ids int[];
  delta numeric(12,2);
  ventas int := 0;
  renglones int := 0;
BEGIN
  DROP TABLE IF EXISTS pg_temp."_reparacion_costo";
  CREATE TEMP TABLE "_reparacion_costo" (
    "ventaDetalleId" int PRIMARY KEY,
    "ventaId" int NOT NULL,
    "precioCostoAntes" numeric(12,2) NOT NULL,
    "gananciaAntes" numeric(12,2) NOT NULL,
    "precioCostoDespues" numeric(12,2) NOT NULL,
    "gananciaDespues" numeric(12,2) NOT NULL,
    "fuenteDelCosto" text NOT NULL,
    "costoPorUnidadDelLibro" numeric(14,4),
    "diaDelLibro" date,
    "costoPorUnidadDeLaVenta" numeric(14,4)
  );
  INSERT INTO "_reparacion_costo" VALUES
    -- venta 24393 (#1288) · depo → Mini unidas · sprite 1.5 · 1 (stock 6) · costo 3500 → 21000 · ganancia 17500 → 0 · precio de la venta al costo
    (83960, 24393, 3500.00, 17500.00, 21000.00, 0.00, 'precio de la venta al costo', NULL, NULL, 3500.0000),
    -- venta 24393 (#1288) · depo → Mini unidas · sprite 1.5 · 2 (stock 2) · costo 583.33 → 3500 · ganancia 5833.33 → 0 · precio de la venta al costo
    (83961, 24393, 583.33, 5833.33, 3500.00, 0.00, 'precio de la venta al costo', NULL, NULL, 3500.0000),
    -- venta 31145 (#1350) · depo → Casiano casas · Dulce De Leche La Serenisima x400g · 6 (stock 6) · costo 214.58 → 2575 · ganancia 14162.5 → 0 · libro del día
    (98625, 31145, 214.58, 14162.50, 2575.00, 0.00, 'libro del día', 2575.0000, '2026-09-30'::date, NULL),
    -- venta 31145 (#1350) · depo → Casiano casas · SALADIX 33g x6 DUO · 1 (stock 6) · costo 715 → 4290 · ganancia 3575 → 0 · libro del día
    (98663, 31145, 715.00, 3575.00, 4290.00, 0.00, 'libro del día', 715.0000, '2026-09-30'::date, NULL),
    -- venta 31145 (#1350) · depo → Casiano casas · SALADIX 33g x6 DUO · 1 (stock 1) · costo 119.17 → 715 · ganancia 595.83 → 0 · libro del día
    (98664, 31145, 119.17, 595.83, 715.00, 0.00, 'libro del día', 715.0000, '2026-09-30'::date, NULL),
    -- venta 33056 (#1367) · depo → Mini unidas · miller rubia 710cc · 12 (stock 12) · costo 136.81 → 3283.33 · ganancia 37758.29 → 0 · libro del día
    (103169, 33056, 136.81, 37758.29, 3283.33, 0.00, 'libro del día', 3283.3300, '2026-10-02'::date, NULL),
    -- venta 33056 (#1367) · depo → Mini unidas · Dulce De Leche La Serenisima x400g · 4 (stock 4) · costo 214.58 → 2575 · ganancia 9441.67 → 0 · libro del día
    (103196, 33056, 214.58, 9441.67, 2575.00, 0.00, 'libro del día', 2575.0000, '2026-10-02'::date, NULL),
    -- venta 34072 (#1375) · depo → Casiano casas · SPEED CHICO · 6 (stock 6) · costo 57.85 → 1388.33 · ganancia 7982.9 → 0 · libro del día
    (105570, 34072, 57.85, 7982.90, 1388.33, 0.00, 'libro del día', 1388.3300, '2026-10-03'::date, NULL),
    -- venta 38383 (#1402) · depo → Mini unidas · miller rubia 710cc · 12 (stock 12) · costo 136.81 → 3283.33 · ganancia 37758.29 → 0 · libro del día
    (115172, 38383, 136.81, 37758.29, 3283.33, 0.00, 'libro del día', 3283.3300, '2026-10-07'::date, NULL),
    -- venta 40208 (#1420) · depo → Mini unidas · SMIRNOFF LATA ORIGINAL · 6 (stock 6) · costo 107.99 → 2591.67 · ganancia 14902.1 → 0 · libro del día
    (122021, 40208, 107.99, 14902.10, 2591.67, 0.00, 'libro del día', 2591.6700, '2026-10-09'::date, NULL),
    -- venta 40208 (#1420) · depo → Mini unidas · SMIRNOFF LATA RED BERRIES · 6 (stock 6) · costo 107.99 → 2591.67 · ganancia 14902.1 → 0 · libro del día
    (122023, 40208, 107.99, 14902.10, 2591.67, 0.00, 'libro del día', 2591.6700, '2026-10-09'::date, NULL),
    -- venta 40208 (#1420) · depo → Mini unidas · SMIRNOFF LATA GREEN APPLE · 6 (stock 6) · costo 107.99 → 2591.67 · ganancia 14902.1 → 0 · libro del día
    (122025, 40208, 107.99, 14902.10, 2591.67, 0.00, 'libro del día', 2591.6700, '2026-10-09'::date, NULL),
    -- venta 50453 (#1502) · depo → Casiano casas · ACEITE ZANONI X900ML X12 · 1 (stock 12) · costo 3100 → 37200 · ganancia 34100 → 0 · libro del día
    (142404, 50453, 3100.00, 34100.00, 37200.00, 0.00, 'libro del día', 3100.0000, '2026-10-19'::date, NULL),
    -- venta 50453 (#1502) · depo → Casiano casas · ACEITE ZANONI X900ML X12 · 3 (stock 3) · costo 258.33 → 3100 · ganancia 8525 → 0 · libro del día
    (142405, 50453, 258.33, 8525.00, 3100.00, 0.00, 'libro del día', 3100.0000, '2026-10-19'::date, NULL),
    -- venta 52415 (#1519) · depo → Casiano casas · PICADILLO CHANGUITO 90g · 6 (stock 6) · costo 26.67 → 640 · ganancia 3680 → 0 · libro del día
    (146936, 52415, 26.67, 3680.00, 640.00, 0.00, 'libro del día', 640.0000, '2026-10-21'::date, NULL),
    -- venta 68445 (#1620) · depo → Mini unidas · COCA COLA 2.25L · 5 (stock 5) · costo 791.67 → 4750 · ganancia 19791.67 → 0 · libro del día
    (182795, 68445, 791.67, 19791.67, 4750.00, 0.00, 'libro del día', 4750.0000, '2026-11-06'::date, NULL),
    -- venta 74798 (#1663) · depo → Casiano casas · ROSAMONTE YERBA 500G · 9 (stock 9) · costo 150 → 1500 · ganancia 12150 → 0 · libro del día
    (197634, 74798, 150.00, 12150.00, 1500.00, 0.00, 'libro del día', 1500.0000, '2026-11-13'::date, NULL),
    -- venta 79882 (#1705) · depo → Mini unidas · SMIRNOFF LATA GREEN APPLE · 6 (stock 6) · costo 107.99 → 2591.67 · ganancia 14902.1 → 0 · libro del día
    (209251, 79882, 107.99, 14902.10, 2591.67, 0.00, 'libro del día', 2591.6700, '2026-11-18'::date, NULL),
    -- venta 79882 (#1705) · depo → Mini unidas · SMIRNOFF VODKA CLASICO · 1 (stock 12) · costo 7300 → 87600 · ganancia 80300 → 0 · libro del día
    (209252, 79882, 7300.00, 80300.00, 87600.00, 0.00, 'libro del día', 7300.0000, '2026-11-18'::date, NULL),
    -- venta 79882 (#1705) · depo → Mini unidas · SMIRNOFF VODKA CLASICO · 6 (stock 6) · costo 608.33 → 7300 · ganancia 40150 → 0 · libro del día
    (209253, 79882, 608.33, 40150.00, 7300.00, 0.00, 'libro del día', 7300.0000, '2026-11-18'::date, NULL),
    -- venta 81693 (#1722) · depo → Casiano casas · MONSTER NARANJA · 5 (stock 5) · costo 448.72 → 2692.31 · ganancia 11217.96 → 0 · libro del día
    (213544, 81693, 448.72, 11217.96, 2692.31, 0.00, 'libro del día', 2692.3100, '2026-11-20'::date, NULL),
    -- venta 81693 (#1722) · depo → Casiano casas · MONSTER BLANCO · 1 (stock 6) · costo 2692.31 → 16153.85 · ganancia 13461.55 → 0.01 · libro del día
    (213545, 81693, 2692.31, 13461.55, 16153.85, 0.01, 'libro del día', 2692.3100, '2026-11-20'::date, NULL),
    -- venta 81693 (#1722) · depo → Casiano casas · MONSTER BLANCO · 5 (stock 5) · costo 448.72 → 2692.31 · ganancia 11217.96 → 0 · libro del día
    (213546, 81693, 448.72, 11217.96, 2692.31, 0.00, 'libro del día', 2692.3100, '2026-11-20'::date, NULL),
    -- venta 81758 (#1723) · depo → Mini unidas · SMIRNOFF LATA GREEN APPLE · 6 (stock 6) · costo 107.99 → 2591.67 · ganancia 14902.1 → 0 · libro del día
    (213965, 81758, 107.99, 14902.10, 2591.67, 0.00, 'libro del día', 2591.6700, '2026-11-20'::date, NULL),
    -- venta 85738 (#1743) · depo → Casiano casas · salchicha paladini · 8 (stock 8) · costo 69.79 → 1675 · ganancia 12841.67 → 0 · libro del día
    (222653, 85738, 69.79, 12841.67, 1675.00, 0.00, 'libro del día', 1675.0000, '2026-11-24'::date, NULL),
    -- venta 85764 (#1745) · depo → Mini unidas · salchicha paladini · 8 (stock 8) · costo 69.79 → 1675 · ganancia 12841.67 → 0 · libro del día
    (222797, 85764, 69.79, 12841.67, 1675.00, 0.00, 'libro del día', 1675.0000, '2026-11-24'::date, NULL),
    -- venta 91788 (#1787) · depo → Casiano casas · Marlboro 20 crafted coral box · 9 (stock 9) · costo 435 → 4350 · ganancia 35235 → 0 · libro del día
    (235744, 91788, 435.00, 35235.00, 4350.00, 0.00, 'libro del día', 4350.0000, '2026-11-30'::date, NULL),
    -- venta 91809 (#1788) · depo → Casiano casas · HELLMANNS MAY LIVIANA DP 237G · 1 (stock 1) · costo 50.32 → 1207.72 · ganancia 1157.4 → 0 · libro del día
    (235669, 91809, 50.32, 1157.40, 1207.72, 0.00, 'libro del día', 1207.7200, '2026-11-30'::date, NULL),
    -- venta 93478 (#1798) · depo → Casiano casas · COCA COLA 1.5L · 1 (stock 6) · costo 3500 → 21000 · ganancia 17500 → 0 · libro del día
    (239706, 93478, 3500.00, 17500.00, 21000.00, 0.00, 'libro del día', 3500.0000, '2026-12-02'::date, NULL),
    -- venta 93478 (#1798) · depo → Casiano casas · COCA COLA 1.5L · 2 (stock 2) · costo 583.33 → 3500 · ganancia 5833.33 → 0 · libro del día
    (239707, 93478, 583.33, 5833.33, 3500.00, 0.00, 'libro del día', 3500.0000, '2026-12-02'::date, NULL),
    -- venta 93516 (#1800) · depo → Mini unidas · ACEITE ZANONI X900ML X12 · 5 (stock 5) · costo 258.33 → 3100 · ganancia 14208.33 → 0 · libro del día
    (239809, 93516, 258.33, 14208.33, 3100.00, 0.00, 'libro del día', 3100.0000, '2026-12-02'::date, NULL),
    -- venta 93526 (#1801) · depo → Mini unidas · Aceite Seda 10L · 1 (stock 1) · costo 22000 → 44000 · ganancia 22000 → 0 · libro del día
    (239932, 93526, 22000.00, 22000.00, 44000.00, 0.00, 'libro del día', 44000.0000, '2026-12-02'::date, NULL),
    -- venta 98554 (#1835) · depo → Casiano casas · FANTOCHE ALFAJOR NEGRO 24 U · 12 (stock 12) · costo 30.58 → 733.94 · ganancia 8440.31 → 0 · libro del día
    (251426, 98554, 30.58, 8440.31, 733.94, 0.00, 'libro del día', 733.9400, '2026-12-07'::date, NULL),
    -- venta 98554 (#1835) · depo → Casiano casas · sprite 1.5 · 1 (stock 6) · costo 3500 → 21000 · ganancia 17500 → 0 · libro del día
    (251477, 98554, 3500.00, 17500.00, 21000.00, 0.00, 'libro del día', 3500.0000, '2026-12-07'::date, NULL),
    -- venta 98554 (#1835) · depo → Casiano casas · sprite 1.5 · 2 (stock 2) · costo 583.33 → 3500 · ganancia 5833.33 → 0 · libro del día
    (251478, 98554, 583.33, 5833.33, 3500.00, 0.00, 'libro del día', 3500.0000, '2026-12-07'::date, NULL),
    -- venta 98648 (#1839) · depo → Mini unidas · agua lagoa 6l · 1 (stock 2) · costo 1923.84 → 3847.68 · ganancia 1923.84 → 0 · libro del día
    (251696, 98648, 1923.84, 1923.84, 3847.68, 0.00, 'libro del día', 1923.8400, '2026-12-07'::date, NULL),
    -- venta 98648 (#1839) · depo → Mini unidas · agua lagoa 6l · 1 (stock 1) · costo 961.92 → 1923.84 · ganancia 961.92 → 0 · libro del día
    (251697, 98648, 961.92, 961.92, 1923.84, 0.00, 'libro del día', 1923.8400, '2026-12-07'::date, NULL),
    -- venta 100374 (#1846) · depo → Casiano casas · LATA MILLER 473 · 6 (stock 6) · costo 79.86 → 1916.67 · ganancia 11020.85 → 0 · libro del día
    (255573, 100374, 79.86, 11020.85, 1916.67, 0.00, 'libro del día', 1916.6700, '2026-12-09'::date, NULL),
    -- venta 102166 (#1857) · depo → Casiano casas · COCA COLA 1.5L · 2 (stock 12) · costo 3750 → 22500 · ganancia 37500 → 0 · libro del día
    (260039, 102166, 3750.00, 37500.00, 22500.00, 0.00, 'libro del día', 3750.0000, '2026-12-11'::date, NULL),
    -- venta 102166 (#1857) · depo → Casiano casas · COCA COLA 1.5L · 4 (stock 4) · costo 625 → 3750 · ganancia 12500 → 0 · libro del día
    (260040, 102166, 625.00, 12500.00, 3750.00, 0.00, 'libro del día', 3750.0000, '2026-12-11'::date, NULL),
    -- venta 105262 (#1883) · depo → Mini unidas · ACEITE COCINERO 900ML x15 · 9 (stock 9) · costo 251.11 → 3766.67 · ganancia 31640.03 → 0 · libro del día
    (267073, 105262, 251.11, 31640.03, 3766.67, 0.00, 'libro del día', 3766.6700, '2026-12-14'::date, NULL);

  -- Los dos controles miran solo los renglones que EXISTEN en esta base. En una
  -- base sin esas ventas —la de la CI, que aplica todas las migraciones desde
  -- cero, o una de desarrollo— no hay nada que reparar ni que frenar: el ciclo
  -- de abajo ya las saltea. Sin esto, una venta que no existe se leía como
  -- comercial (no tiene transferencia) y la migración abortaba en cualquier
  -- base que no fuera la que la generó.
  -- Ninguna venta comercial: la causa es de la recepción de una transferencia.
  IF EXISTS (SELECT 1 FROM "_reparacion_costo" r JOIN "Venta" ve ON ve."id" = r."ventaId"
              WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = r."ventaId")) THEN
    RAISE EXCEPTION 'INC-0016: la reparación lista renglones de ventas sin transferencia (comerciales): %',
      (SELECT string_agg(DISTINCT r."ventaId"::text, ', ') FROM "_reparacion_costo" r JOIN "Venta" ve ON ve."id" = r."ventaId"
        WHERE NOT EXISTS (SELECT 1 FROM "Transferencia" t WHERE t."ventaId" = r."ventaId"));
  END IF;
  -- Ninguno sin su fuente de costo: el libro de su día, o el precio de una
  -- venta que de verdad fue al costo.
  IF EXISTS (SELECT 1 FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId"
              WHERE NOT (
                (r."fuenteDelCosto" = 'libro del día' AND r."costoPorUnidadDelLibro" > 0 AND r."diaDelLibro" IS NOT NULL)
                OR (r."fuenteDelCosto" = 'precio de la venta al costo' AND r."costoPorUnidadDeLaVenta" > 0
                    AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0))) THEN
    RAISE EXCEPTION 'INC-0016: la reparación lista renglones sin fuente de costo: %',
      (SELECT string_agg(r."ventaDetalleId"::text, ', ') FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId"
        WHERE NOT (
          (r."fuenteDelCosto" = 'libro del día' AND r."costoPorUnidadDelLibro" > 0 AND r."diaDelLibro" IS NOT NULL)
          OR (r."fuenteDelCosto" = 'precio de la venta al costo' AND r."costoPorUnidadDeLaVenta" > 0
              AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0)));
  END IF;

  FOR v IN SELECT DISTINCT r."ventaId" FROM "_reparacion_costo" r ORDER BY 1 LOOP
    SELECT ve."costoTotal", ve."gananciaBruta", ve."gananciaNeta", ve."localId", ve."numero" INTO cab
      FROM "Venta" ve WHERE ve."id" = v."ventaId" FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    PERFORM 1 FROM "VentaDetalle" d WHERE d."ventaId" = v."ventaId" FOR UPDATE;

    -- Los renglones que siguen como estaban al generarse y no se repararon ya.
    SELECT array_agg(r."ventaDetalleId" ORDER BY r."ventaDetalleId"), sum(r."gananciaAntes" - r."gananciaDespues")
      INTO ids, delta
      FROM "_reparacion_costo" r
      JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId" AND d."ventaId" = r."ventaId"
     WHERE r."ventaId" = v."ventaId"
       AND d."precioCosto" = r."precioCostoAntes" AND d."ganancia" = r."gananciaAntes"
       AND NOT EXISTS (SELECT 1 FROM "ReparacionCostoVenta" x WHERE x."ventaDetalleId" = r."ventaDetalleId");
    IF ids IS NULL THEN CONTINUE; END IF;

    INSERT INTO "ReparacionCostoVenta" (
      "ventaId", "ventaDetalleId", "precioCostoAntes", "precioCostoDespues", "gananciaAntes", "gananciaDespues",
      "ventaCostoTotalAntes", "ventaCostoTotalDespues", "ventaGananciaBrutaAntes", "ventaGananciaBrutaDespues",
      "ventaGananciaNetaAntes", "ventaGananciaNetaDespues", "fuenteDelCosto", "costoPorUnidadDelLibro", "diaDelLibro",
      "costoPorUnidadDeLaVenta")
    SELECT r."ventaId", r."ventaDetalleId", r."precioCostoAntes", r."precioCostoDespues", r."gananciaAntes", r."gananciaDespues",
           cab."costoTotal", cab."costoTotal" + delta, cab."gananciaBruta", cab."gananciaBruta" - delta,
           cab."gananciaNeta", cab."gananciaNeta" - delta, r."fuenteDelCosto", r."costoPorUnidadDelLibro", r."diaDelLibro",
           r."costoPorUnidadDeLaVenta"
      FROM "_reparacion_costo" r WHERE r."ventaDetalleId" = ANY (ids);

    UPDATE "VentaDetalle" d SET "precioCosto" = r."precioCostoDespues", "ganancia" = r."gananciaDespues"
      FROM "_reparacion_costo" r WHERE r."ventaDetalleId" = d."id" AND d."id" = ANY (ids);

    UPDATE "Venta" SET "costoTotal" = "costoTotal" + delta, "gananciaBruta" = "gananciaBruta" - delta,
           "gananciaNeta" = "gananciaNeta" - delta, "updatedAt" = CURRENT_TIMESTAMP
     WHERE "id" = v."ventaId";

    INSERT INTO "AuditoriaBitacora"
      ("createdAt", "usuarioId", "operadorId", "localId", "grupoId", "accion", "entidad", "entidadId", "entidadNombre", "cambios", "origen")
    SELECT CURRENT_TIMESTAMP, NULL, NULL, cab."localId",
           (SELECT gd."grupoId" FROM "GrupoDeposito" gd WHERE gd."localId" = cab."localId" ORDER BY gd."id" LIMIT 1),
           'venta.reparar_costo', 'Venta', v."ventaId"::text, 'Ticket #' || cab."numero",
           jsonb_build_array(jsonb_build_object(
             'entidad', 'Venta', 'nombre', 'Ticket #' || cab."numero", 'id', v."ventaId"::text,
             'motivo', 'INC-0016: la recepción con diferencias había dividido dos veces por el pack el costo de un renglón vendido en unidades. Costo del Libro de Costos del día de la venta o, en los días sin libro, el precio de la venta al costo.',
             'campos',
               jsonb_build_array(
                 jsonb_build_object('campo', 'costoTotal', 'label', 'Costo total', 'antes', cab."costoTotal", 'despues', cab."costoTotal" + delta),
                 jsonb_build_object('campo', 'gananciaBruta', 'label', 'Ganancia bruta', 'antes', cab."gananciaBruta", 'despues', cab."gananciaBruta" - delta),
                 jsonb_build_object('campo', 'gananciaNeta', 'label', 'Ganancia neta', 'antes', cab."gananciaNeta", 'despues', cab."gananciaNeta" - delta))
               || (SELECT jsonb_agg(c ORDER BY o, k)
                     FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId",
                          LATERAL (VALUES
                            (r."ventaDetalleId", 1, jsonb_build_object('campo', 'precioCosto', 'label', 'Costo · ' || d."nombre" || ' (renglón ' || r."ventaDetalleId" || ', ' || r."fuenteDelCosto" || ')',
                                                    'antes', r."precioCostoAntes", 'despues', r."precioCostoDespues")),
                            (r."ventaDetalleId", 2, jsonb_build_object('campo', 'ganancia', 'label', 'Ganancia · ' || d."nombre" || ' (renglón ' || r."ventaDetalleId" || ')',
                                                    'antes', r."gananciaAntes", 'despues', r."gananciaDespues"))) AS x(o, k, c)
                    WHERE r."ventaDetalleId" = ANY (ids))
           )),
           'MIGRACION';

    ventas := ventas + 1;
    renglones := renglones + cardinality(ids);
  END LOOP;

  DROP TABLE pg_temp."_reparacion_costo";
  RAISE NOTICE 'INC-0016: % renglones reparados en % ventas', renglones, ventas;
END
$reparacion$;
