-- REPARACIÓN DEL COSTO DIVIDIDO DOS VECES POR EL PACK EN LAS VENTAS INTERNAS (INC-0016).
--
-- Generada el 2026-12-18 02:47 UTC por scripts/correcciones/generarReparacionCostoDividido.mjs
-- con la selección de lib/anomalias/costoDivididoPorElPack.js —la del chequeo
-- costo_multiplicado_por_pack—, período 2026-05-12 a 2026-12-17:
-- 267 renglones de 5 ventas internas, -96254145.71 de ganancia que no existía.
--   fuente "libro del día": 0 renglones
--   fuente "precio de la venta al costo": 0 renglones
--   fuente "precio del renglón llevado a la unidad" (INC-0017): 267 renglones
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
--   ninguno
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
    -- venta 13317 (#1127) · depo → Casiano casas · Only 1l PACK X 6 · 30 (stock 30) · costo 4600 → 766.67 · ganancia -115000 → 0 · precio del renglón llevado a la unidad
    (67814, 13317, 4600.00, -115000.00, 766.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 766.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · CASSONI 1L · 30 (stock 30) · costo 5000 → 833.33 · ganancia -125000 → 0 · precio del renglón llevado a la unidad
    (67815, 13317, 5000.00, -125000.00, 833.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 833.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · CERVEZA 361 1L · 30 (stock 30) · costo 8880 → 1480 · ganancia -222000 → 0 · precio del renglón llevado a la unidad
    (67816, 13317, 8880.00, -222000.00, 1480.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1480.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · MOGUL MORAS 500G · 83 (stock 83) · costo 7316.96 → 88.16 · ganancia -599990.72 → 0 · precio del renglón llevado a la unidad
    (67822, 13317, 7316.96, -599990.72, 88.16, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 88.1561),
    -- venta 13317 (#1127) · depo → Casiano casas · MOGUL EXTREME SANDIA · 142 (stock 142) · costo 7316.96 → 51.53 · ganancia -1031691.36 → 0 · precio del renglón llevado a la unidad
    (67823, 13317, 7316.96, -1031691.36, 51.53, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 51.5279),
    -- venta 13317 (#1127) · depo → Casiano casas · ARCOR MASTICABLES 800g · 484 (stock 484) · costo 8035 → 33.2 · ganancia -3872870 → 0 · precio del renglón llevado a la unidad
    (67824, 13317, 8035.00, -3872870.00, 33.20, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 33.2025),
    -- venta 13317 (#1127) · depo → Casiano casas · TOPLINE7 VIOLET CHERRY 14gr · 16 (stock 16) · costo 10651 → 665.69 · ganancia -159765 → 0 · precio del renglón llevado a la unidad
    (67825, 13317, 10651.00, -159765.00, 665.69, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 665.6875),
    -- venta 13317 (#1127) · depo → Casiano casas · MENTHOPLUS MENTA VERDE · 12 (stock 12) · costo 5060 → 421.67 · ganancia -55660 → 0 · precio del renglón llevado a la unidad
    (67826, 13317, 5060.00, -55660.00, 421.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 421.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · HALLS MIEL LIMON · 12 (stock 12) · costo 7940 → 661.67 · ganancia -87340 → 0 · precio del renglón llevado a la unidad
    (67827, 13317, 7940.00, -87340.00, 661.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 661.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · MOGUL FRUTILLAS Y CREMA 500g · 119 (stock 119) · costo 7316.96 → 61.49 · ganancia -863401.28 → 0 · precio del renglón llevado a la unidad
    (67828, 13317, 7316.96, -863401.28, 61.49, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 61.4871),
    -- venta 13317 (#1127) · depo → Casiano casas · Furtilla Extreme x500 · 83 (stock 83) · costo 5930 → 71.45 · ganancia -486260 → 0 · precio del renglón llevado a la unidad
    (67829, 13317, 5930.00, -486260.00, 71.45, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 71.4458),
    -- venta 13317 (#1127) · depo → Casiano casas · Mogul Tubito Mix Frutal · 70 (stock 70) · costo 10996.51 → 157.09 · ganancia -758759.19 → 0 · precio del renglón llevado a la unidad
    (67830, 13317, 10996.51, -758759.19, 157.09, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 157.0930),
    -- venta 13317 (#1127) · depo → Casiano casas · MOGUL TIBURONCITOS 30G · 12 (stock 12) · costo 6777.28 → 564.77 · ganancia -74550.08 → 0 · precio del renglón llevado a la unidad
    (67831, 13317, 6777.28, -74550.08, 564.77, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 564.7733),
    -- venta 13317 (#1127) · depo → Casiano casas · MOGUL PIECITOS 30G · 12 (stock 12) · costo 6777.28 → 564.77 · ganancia -74550.08 → 0 · precio del renglón llevado a la unidad
    (67832, 13317, 6777.28, -74550.08, 564.77, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 564.7733),
    -- venta 13317 (#1127) · depo → Casiano casas · BELDENT NEGRO MENTA FUERTE · 20 (stock 20) · costo 12640 → 632 · ganancia -240160 → 0 · precio del renglón llevado a la unidad
    (67833, 13317, 12640.00, -240160.00, 632.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 632.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · Rasta Negro X18 · 18 (stock 18) · costo 17800 → 988.89 · ganancia -302600 → 0 · precio del renglón llevado a la unidad
    (67834, 13317, 17800.00, -302600.00, 988.89, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 988.8889),
    -- venta 13317 (#1127) · depo → Casiano casas · Rasta Blanco X18 · 18 (stock 18) · costo 17800 → 988.89 · ganancia -302600 → 0 · precio del renglón llevado a la unidad
    (67835, 13317, 17800.00, -302600.00, 988.89, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 988.8889),
    -- venta 13317 (#1127) · depo → Casiano casas · PIPAS GIGANTE 50G X12 · 12 (stock 12) · costo 7600 → 633.33 · ganancia -83600 → 0 · precio del renglón llevado a la unidad
    (67841, 13317, 7600.00, -83600.00, 633.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 633.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · SUSSEX ROLISEX · 10 (stock 10) · costo 16400 → 1640 · ganancia -147600 → 0 · precio del renglón llevado a la unidad
    (67842, 13317, 16400.00, -147600.00, 1640.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1640.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · HIGIENOL FRESH · 12 (stock 12) · costo 17800 → 1483.33 · ganancia -195800 → 0 · precio del renglón llevado a la unidad
    (67843, 13317, 17800.00, -195800.00, 1483.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1483.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · GUAYMALLEN ALFAJOR NEGRO · 24 (stock 24) · costo 10850 → 452.08 · ganancia -249550 → 0 · precio del renglón llevado a la unidad
    (67844, 13317, 10850.00, -249550.00, 452.08, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 452.0833),
    -- venta 13317 (#1127) · depo → Casiano casas · FANTOCHE ALFAJOR NEGRO 24 U · 24 (stock 24) · costo 16320 → 680 · ganancia -375360 → 0 · precio del renglón llevado a la unidad
    (67845, 13317, 16320.00, -375360.00, 680.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 680.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · PANTENE ACONDICIONADOR 1Oml x24 · 24 (stock 24) · costo 4300 → 179.17 · ganancia -98900 → 0 · precio del renglón llevado a la unidad
    (67847, 13317, 4300.00, -98900.00, 179.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 179.1667),
    -- venta 13317 (#1127) · depo → Casiano casas · SHAMPOO Pantene 10ML · 24 (stock 24) · costo 4300 → 179.17 · ganancia -98900 → 0 · precio del renglón llevado a la unidad
    (67848, 13317, 4300.00, -98900.00, 179.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 179.1667),
    -- venta 13317 (#1127) · depo → Casiano casas · MAÑANITA YERBA 500G · 10 (stock 10) · costo 15500 → 1550 · ganancia -139500 → 0 · precio del renglón llevado a la unidad
    (67865, 13317, 15500.00, -139500.00, 1550.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1550.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · PLAYADITO YERBA 500G · 10 (stock 10) · costo 20000 → 2000 · ganancia -180000 → 0 · precio del renglón llevado a la unidad
    (67866, 13317, 20000.00, -180000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · UNION YERBA 500G · 10 (stock 10) · costo 15500 → 1550 · ganancia -139500 → 0 · precio del renglón llevado a la unidad
    (67867, 13317, 15500.00, -139500.00, 1550.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1550.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · ACEITE ZANONI X900ML X12 · 12 (stock 12) · costo 35880 → 2990 · ganancia -394680 → 0 · precio del renglón llevado a la unidad
    (67868, 13317, 35880.00, -394680.00, 2990.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2990.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · AZUCAR BAITY 1k Pack X 10 · 10 (stock 10) · costo 10500 → 1050 · ganancia -94500 → 0 · precio del renglón llevado a la unidad
    (67869, 13317, 10500.00, -94500.00, 1050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1050.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · Vino Santa Julia Blanco Dulce x6 · 6 (stock 6) · costo 40140 → 6690 · ganancia -200700 → 0 · precio del renglón llevado a la unidad
    (67870, 13317, 40140.00, -200700.00, 6690.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 6690.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO ESTANCIA MENDOZA MALBEC 750ML · 6 (stock 6) · costo 17634 → 2939 · ganancia -88170 → 0 · precio del renglón llevado a la unidad
    (67871, 13317, 17634.00, -88170.00, 2939.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2939.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · TORO AMARRILLA 700ML PACK X 6 · 6 (stock 6) · costo 8400 → 1400 · ganancia -42000 → 0 · precio del renglón llevado a la unidad
    (67872, 13317, 8400.00, -42000.00, 1400.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1400.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · Otro Loco Mas XCAJA · 6 (stock 6) · costo 21000 → 3500 · ganancia -105000 → 0 · precio del renglón llevado a la unidad
    (67873, 13317, 21000.00, -105000.00, 3500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3500.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO PROFUGO FRUTOS ROJOS · 6 (stock 6) · costo 15000 → 2500 · ganancia -75000 → 0 · precio del renglón llevado a la unidad
    (67874, 13317, 15000.00, -75000.00, 2500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2500.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO CANCILLER BLEND TINTO 1.125ML X6 · 6 (stock 6) · costo 12700 → 2116.67 · ganancia -63500 → 0 · precio del renglón llevado a la unidad
    (67875, 13317, 12700.00, -63500.00, 2116.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2116.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO CANCILLER BLANCO DULCE 1125ml · 18 (stock 18) · costo 12700 → 2116.67 · ganancia -190500 → 0 · precio del renglón llevado a la unidad
    (67876, 13317, 12700.00, -190500.00, 2116.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2116.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO DILEMA ROSADO DULCE XCAJA · 6 (stock 6) · costo 16590 → 2765 · ganancia -82950 → 0 · precio del renglón llevado a la unidad
    (67877, 13317, 16590.00, -82950.00, 2765.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2765.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · CHANDON ROSÈ XCAJA · 6 (stock 6) · costo 90000 → 15000 · ganancia -450000 → 0 · precio del renglón llevado a la unidad
    (67878, 13317, 90000.00, -450000.00, 15000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 15000.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · DERNA PETACA CAFE AL COGNAC XCAJA · 24 (stock 24) · costo 14000 → 1166.67 · ganancia -308000 → 0 · precio del renglón llevado a la unidad
    (67879, 13317, 14000.00, -308000.00, 1166.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1166.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · Schweppes 1.5L tonica · 6 (stock 6) · costo 20000 → 3333.33 · ganancia -100000 → 0 · precio del renglón llevado a la unidad
    (67880, 13317, 20000.00, -100000.00, 3333.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3333.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · LIVRA 1.5L POMELO · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (67881, 13317, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · LIVRA NARANJA- MANGO 1.5L · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (67882, 13317, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · LIVRA 1.5L NARANJA · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (67883, 13317, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · COCA COLA 1L x9 · 9 (stock 9) · costo 22500 → 2500 · ganancia -180000 → 0 · precio del renglón llevado a la unidad
    (67884, 13317, 22500.00, -180000.00, 2500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2500.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · BAGGIO 200ML MULTIFRUTA · 18 (stock 18) · costo 8380 → 465.56 · ganancia -142460 → 0 · precio del renglón llevado a la unidad
    (67885, 13317, 8380.00, -142460.00, 465.56, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 465.5556),
    -- venta 13317 (#1127) · depo → Casiano casas · CEPITA 1L NARANJA · 6 (stock 6) · costo 13440 → 2240 · ganancia -67200 → 0 · precio del renglón llevado a la unidad
    (67886, 13317, 13440.00, -67200.00, 2240.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2240.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO TORO TETRA TINTO 1L · 12 (stock 12) · costo 20000 → 1666.67 · ganancia -220000 → 0 · precio del renglón llevado a la unidad
    (67887, 13317, 20000.00, -220000.00, 1666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1666.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · VINO TORO TETRA BLANCO 1L · 12 (stock 12) · costo 16400 → 1366.67 · ganancia -180400 → 0 · precio del renglón llevado a la unidad
    (67888, 13317, 16400.00, -180400.00, 1366.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1366.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · Cunnington lima · 4 (stock 4) · costo 7350 → 1837.5 · ganancia -22050 → 0 · precio del renglón llevado a la unidad
    (67889, 13317, 7350.00, -22050.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 13317 (#1127) · depo → Casiano casas · MAGNA AGUA MINERAL 500ML · 6 (stock 6) · costo 4325 → 720.83 · ganancia -21625 → 0 · precio del renglón llevado a la unidad
    (67890, 13317, 4325.00, -21625.00, 720.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 720.8333),
    -- venta 13317 (#1127) · depo → Casiano casas · PEPSI 3L · 6 (stock 6) · costo 16000 → 2666.67 · ganancia -80000 → 0 · precio del renglón llevado a la unidad
    (67891, 13317, 16000.00, -80000.00, 2666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2666.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · Seven up 3L · 6 (stock 6) · costo 16000 → 2666.67 · ganancia -80000 → 0 · precio del renglón llevado a la unidad
    (67892, 13317, 16000.00, -80000.00, 2666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2666.6667),
    -- venta 13317 (#1127) · depo → Casiano casas · COCA COLA 1.5L · 6 (stock 6) · costo 20000 → 3333.33 · ganancia -100000 → 0 · precio del renglón llevado a la unidad
    (67893, 13317, 20000.00, -100000.00, 3333.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3333.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · LIVRA 1.5L PERA · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (67894, 13317, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 13317 (#1127) · depo → Casiano casas · CEPITA 1.5L DURAZNO · 4 (stock 4) · costo 11840 → 2960 · ganancia -35520 → 0 · precio del renglón llevado a la unidad
    (67895, 13317, 11840.00, -35520.00, 2960.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2960.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · FANTA 500ML · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (67896, 13317, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 13317 (#1127) · depo → Casiano casas · Coca cola 500ml · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (67897, 13317, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 13317 (#1127) · depo → Casiano casas · SPRITE 500ML · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (67898, 13317, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 13317 (#1127) · depo → Casiano casas · SODA SALDAN SIFON · 6 (stock 6) · costo 7607 → 1267.83 · ganancia -38035 → 0 · precio del renglón llevado a la unidad
    (67899, 13317, 7607.00, -38035.00, 1267.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1267.8333),
    -- venta 13317 (#1127) · depo → Casiano casas · MOCOVI ARROZ 500G · 10 (stock 10) · costo 4900 → 490 · ganancia -44100 → 0 · precio del renglón llevado a la unidad
    (67900, 13317, 4900.00, -44100.00, 490.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 490.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · Harina 0000 Venado Tuerto X10 · 10 (stock 10) · costo 9605 → 960.5 · ganancia -86445 → 0 · precio del renglón llevado a la unidad
    (67901, 13317, 9605.00, -86445.00, 960.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 960.5000),
    -- venta 13317 (#1127) · depo → Casiano casas · PURE LA HUERTA 530G X12 · 12 (stock 12) · costo 9660 → 805 · ganancia -106260 → 0 · precio del renglón llevado a la unidad
    (67902, 13317, 9660.00, -106260.00, 805.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 805.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · Huerta 1030ml · 8 (stock 8) · costo 12000 → 1500 · ganancia -84000 → 0 · precio del renglón llevado a la unidad
    (67903, 13317, 12000.00, -84000.00, 1500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1500.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · SALADIX 40G JAMON · 6 (stock 6) · costo 4290 → 715 · ganancia -21450 → 0 · precio del renglón llevado a la unidad
    (67907, 13317, 4290.00, -21450.00, 715.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 715.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · SALADIX 33g x6 DUO · 6 (stock 6) · costo 4290 → 715 · ganancia -21450 → 0 · precio del renglón llevado a la unidad
    (67908, 13317, 4290.00, -21450.00, 715.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 715.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · SALADIX PIZZA TIRA X6U · 6 (stock 6) · costo 4290 → 715 · ganancia -21450 → 0 · precio del renglón llevado a la unidad
    (67909, 13317, 4290.00, -21450.00, 715.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 715.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · saladix cheddar 35gr · 6 (stock 6) · costo 4290 → 715 · ganancia -21450 → 0 · precio del renglón llevado a la unidad
    (67910, 13317, 4290.00, -21450.00, 715.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 715.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · ALICANTE PIMENTON 25G · 24 (stock 24) · costo 16700 → 695.83 · ganancia -384100 → 0 · precio del renglón llevado a la unidad
    (67911, 13317, 16700.00, -384100.00, 695.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 695.8333),
    -- venta 13317 (#1127) · depo → Casiano casas · COCA COLA 2L · 16 (stock 16) · costo 23333.33 → 2916.67 · ganancia -326666.62 → 0 · precio del renglón llevado a la unidad
    (67924, 13317, 23333.33, -326666.62, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 13317 (#1127) · depo → Casiano casas · Coca Cola Vidrio · 8 (stock 8) · costo 18666.67 → 2333.33 · ganancia -130666.69 → 0 · precio del renglón llevado a la unidad
    (67925, 13317, 18666.67, -130666.69, 2333.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2333.3337),
    -- venta 13317 (#1127) · depo → Casiano casas · SPRITE 2L · 8 (stock 8) · costo 23333.33 → 2916.67 · ganancia -163333.31 → 0 · precio del renglón llevado a la unidad
    (67926, 13317, 23333.33, -163333.31, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 13317 (#1127) · depo → Casiano casas · CERVEZA STELLA ARTOIS 1L · 12 (stock 12) · costo 48000 → 4000 · ganancia -528000 → 0 · precio del renglón llevado a la unidad
    (67927, 13317, 48000.00, -528000.00, 4000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4000.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · si diet 200ml · 6 (stock 6) · costo 7398 → 1233 · ganancia -36990 → 0 · precio del renglón llevado a la unidad
    (67936, 13317, 7398.00, -36990.00, 1233.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1233.0000),
    -- venta 13317 (#1127) · depo → Casiano casas · TANG NARANJA · 20 (stock 20) · costo 7682 → 384.1 · ganancia -145958 → 0 · precio del renglón llevado a la unidad
    (67942, 13317, 7682.00, -145958.00, 384.10, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 384.1000),
    -- venta 14029 (#1142) · depo → Casiano casas · Budin fantoche con frutas · 18 (stock 18) · costo 36000 → 2000 · ganancia -612000 → 0 · precio del renglón llevado a la unidad
    (67961, 14029, 36000.00, -612000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · budin fantoche marmolado · 18 (stock 18) · costo 36000 → 2000 · ganancia -612000 → 0 · precio del renglón llevado a la unidad
    (67962, 14029, 36000.00, -612000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · budin fantoche vainilla · 18 (stock 18) · costo 36000 → 2000 · ganancia -612000 → 0 · precio del renglón llevado a la unidad
    (67963, 14029, 36000.00, -612000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · budin fantche chips · 18 (stock 18) · costo 36000 → 2000 · ganancia -612000 → 0 · precio del renglón llevado a la unidad
    (67964, 14029, 36000.00, -612000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · AZUCAR BAITY 1k Pack X 10 · 10 (stock 10) · costo 10500 → 1050 · ganancia -94500 → 0 · precio del renglón llevado a la unidad
    (67976, 14029, 10500.00, -94500.00, 1050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1050.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · MAÑANITA YERBA 500G · 10 (stock 10) · costo 15500 → 1550 · ganancia -139500 → 0 · precio del renglón llevado a la unidad
    (67977, 14029, 15500.00, -139500.00, 1550.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1550.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · TRIMACER ARROZ 1KG · 10 (stock 10) · costo 12000 → 1200 · ganancia -108000 → 0 · precio del renglón llevado a la unidad
    (67978, 14029, 12000.00, -108000.00, 1200.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1200.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · TRIMACER ARROZ 500G · 10 (stock 10) · costo 6300 → 630 · ganancia -56700 → 0 · precio del renglón llevado a la unidad
    (67979, 14029, 6300.00, -56700.00, 630.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 630.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · MOCOVI ARROZ 500G · 10 (stock 10) · costo 4900 → 490 · ganancia -44100 → 0 · precio del renglón llevado a la unidad
    (67980, 14029, 4900.00, -44100.00, 490.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 490.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · SOL PAMPEANO CODITO · 15 (stock 15) · costo 10070 → 671.33 · ganancia -140980 → 0 · precio del renglón llevado a la unidad
    (67981, 14029, 10070.00, -140980.00, 671.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 671.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · SOL PAMPEANO MOSTACHOL · 13 (stock 13) · costo 10070 → 671.33 · ganancia -122182.67 → 0 · precio del renglón llevado a la unidad
    (67982, 14029, 10070.00, -122182.67, 671.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 671.3331),
    -- venta 14029 (#1142) · depo → Casiano casas · MAYONESA NATURA 250 · 12 (stock 12) · costo 16100 → 1341.67 · ganancia -177100 → 0 · precio del renglón llevado a la unidad
    (67983, 14029, 16100.00, -177100.00, 1341.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1341.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · TANG MANZANA · 20 (stock 20) · costo 7682 → 384.1 · ganancia -145958 → 0 · precio del renglón llevado a la unidad
    (67984, 14029, 7682.00, -145958.00, 384.10, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 384.1000),
    -- venta 14029 (#1142) · depo → Casiano casas · HELLMANS MAYONESA 125G · 20 (stock 20) · costo 13250 → 662.5 · ganancia -251750 → 0 · precio del renglón llevado a la unidad
    (67985, 14029, 13250.00, -251750.00, 662.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 662.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · MAYONESA NATURA 125 · 20 (stock 20) · costo 11600 → 580 · ganancia -220400 → 0 · precio del renglón llevado a la unidad
    (67986, 14029, 11600.00, -220400.00, 580.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 580.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · KNORR CALDO GALLINA 24U · 48 (stock 48) · costo 10650 → 443.75 · ganancia -489900 → 0 · precio del renglón llevado a la unidad
    (67987, 14029, 10650.00, -489900.00, 443.75, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 443.7500),
    -- venta 14029 (#1142) · depo → Casiano casas · LA VIRGINIA TE NEGRO X PACK · 10 (stock 10) · costo 8105 → 810.5 · ganancia -72945 → 0 · precio del renglón llevado a la unidad
    (67988, 14029, 8105.00, -72945.00, 810.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 810.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · Pure de tomate molto 520g X24 · 24 (stock 24) · costo 16000 → 666.67 · ganancia -368000 → 0 · precio del renglón llevado a la unidad
    (67989, 14029, 16000.00, -368000.00, 666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 666.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · PLAYADITO YERBA 500G · 10 (stock 10) · costo 20000 → 2000 · ganancia -180000 → 0 · precio del renglón llevado a la unidad
    (67990, 14029, 20000.00, -180000.00, 2000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · chanita higienico · 24 (stock 24) · costo 13400 → 1116.67 · ganancia -294800 → 0 · precio del renglón llevado a la unidad
    (67991, 14029, 13400.00, -294800.00, 1116.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1116.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · CHUPETIN PICO DULCE · 48 (stock 48) · costo 9400 → 195.83 · ganancia -441800 → 0 · precio del renglón llevado a la unidad
    (67992, 14029, 9400.00, -441800.00, 195.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 195.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · DURACELL PILAS AA x12 · 24 (stock 24) · costo 13300 → 1108.33 · ganancia -292600 → 0 · precio del renglón llevado a la unidad
    (67995, 14029, 13300.00, -292600.00, 1108.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1108.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · BIC ENCENDEDOR MAXI · 12 (stock 12) · costo 18260 → 1521.67 · ganancia -200860 → 0 · precio del renglón llevado a la unidad
    (67996, 14029, 18260.00, -200860.00, 1521.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1521.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · PILAS DURACELL AAA X12 · 12 (stock 12) · costo 13300 → 1108.33 · ganancia -146300 → 0 · precio del renglón llevado a la unidad
    (67997, 14029, 13300.00, -146300.00, 1108.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1108.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · MONSTER NARANJA · 6 (stock 6) · costo 15235 → 2539.17 · ganancia -76175 → 0 · precio del renglón llevado a la unidad
    (68002, 14029, 15235.00, -76175.00, 2539.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2539.1667),
    -- venta 14029 (#1142) · depo → Casiano casas · PEPSI 354ML · 24 (stock 24) · costo 22000 → 916.67 · ganancia -506000 → 0 · precio del renglón llevado a la unidad
    (68003, 14029, 22000.00, -506000.00, 916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 916.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · SANTA FE 473ML · 24 (stock 24) · costo 36000 → 1500 · ganancia -828000 → 0 · precio del renglón llevado a la unidad
    (68004, 14029, 36000.00, -828000.00, 1500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1500.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · MONSTER ROSA · 6 (stock 6) · costo 15235 → 2539.17 · ganancia -76175 → 0 · precio del renglón llevado a la unidad
    (68005, 14029, 15235.00, -76175.00, 2539.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2539.1667),
    -- venta 14029 (#1142) · depo → Casiano casas · SPEED XL · 12 (stock 12) · costo 23500 → 1958.33 · ganancia -258500 → 0 · precio del renglón llevado a la unidad
    (68006, 14029, 23500.00, -258500.00, 1958.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1958.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · COCA COLA LATA 354ML · 12 (stock 12) · costo 7115 → 1185.83 · ganancia -71150 → 0 · precio del renglón llevado a la unidad
    (68008, 14029, 7115.00, -71150.00, 1185.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1185.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · PETACA CREMA AL WHISKY · 12 (stock 12) · costo 15035 → 1252.92 · ganancia -165385 → 0 · precio del renglón llevado a la unidad
    (68009, 14029, 15035.00, -165385.00, 1252.92, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1252.9167),
    -- venta 14029 (#1142) · depo → Casiano casas · Federico Extra Dulce · 6 (stock 6) · costo 23000 → 3833.33 · ganancia -115000 → 0 · precio del renglón llevado a la unidad
    (68010, 14029, 23000.00, -115000.00, 3833.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3833.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · VINO CANCILLER BLANCO DULCE 1125ml · 18 (stock 18) · costo 12700 → 2116.67 · ganancia -190500 → 0 · precio del renglón llevado a la unidad
    (68011, 14029, 12700.00, -190500.00, 2116.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2116.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · manteca de cacao luyagus · 10 (stock 10) · costo 10500 → 1050 · ganancia -94500 → 0 · precio del renglón llevado a la unidad
    (68015, 14029, 10500.00, -94500.00, 1050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1050.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL MORAS 500G · 83 (stock 83) · costo 7316.96 → 88.16 · ganancia -599990.72 → 0 · precio del renglón llevado a la unidad
    (68018, 14029, 7316.96, -599990.72, 88.16, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 88.1561),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL EXTREME LADRILLOS 500G · 71 (stock 71) · costo 7370.26 → 103.81 · ganancia -515918.2 → 0 · precio del renglón llevado a la unidad
    (68019, 14029, 7370.26, -515918.20, 103.81, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 103.8065),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL ANILLOS 1Kg · 156 (stock 156) · costo 11601.86 → 74.37 · ganancia -1798288.3 → 0 · precio del renglón llevado a la unidad
    (68020, 14029, 11601.86, -1798288.30, 74.37, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 74.3709),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL COLA 500g · 100 (stock 100) · costo 7316.96 → 73.17 · ganancia -724379.04 → 0 · precio del renglón llevado a la unidad
    (68021, 14029, 7316.96, -724379.04, 73.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 73.1696),
    -- venta 14029 (#1142) · depo → Casiano casas · Furtilla Extreme x500 · 83 (stock 83) · costo 5930 → 71.45 · ganancia -486260 → 0 · precio del renglón llevado a la unidad
    (68022, 14029, 5930.00, -486260.00, 71.45, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 71.4458),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL EXTREME LADRILLO MIX FRUTAL · 100 (stock 100) · costo 7370.26 → 73.7 · ganancia -729655.74 → 0 · precio del renglón llevado a la unidad
    (68023, 14029, 7370.26, -729655.74, 73.70, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 73.7026),
    -- venta 14029 (#1142) · depo → Casiano casas · gummi doggie · 24 (stock 24) · costo 4920 → 205 · ganancia -113160 → 0 · precio del renglón llevado a la unidad
    (68024, 14029, 4920.00, -113160.00, 205.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 205.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · mogul 360 mango verde · 20 (stock 20) · costo 16300 → 815 · ganancia -309700 → 0 · precio del renglón llevado a la unidad
    (68025, 14029, 16300.00, -309700.00, 815.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 815.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · Tic tac citrus · 12 (stock 12) · costo 9850 → 820.83 · ganancia -108350 → 0 · precio del renglón llevado a la unidad
    (68026, 14029, 9850.00, -108350.00, 820.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 820.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · Tic tac naranja · 12 (stock 12) · costo 9850 → 820.83 · ganancia -108350 → 0 · precio del renglón llevado a la unidad
    (68027, 14029, 9850.00, -108350.00, 820.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 820.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · Tic tac mix de frutas · 12 (stock 12) · costo 9850 → 820.83 · ganancia -108350 → 0 · precio del renglón llevado a la unidad
    (68028, 14029, 9850.00, -108350.00, 820.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 820.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · BELDEN FRUTOS ROJOS · 8 (stock 8) · costo 8100 → 1012.5 · ganancia -56700 → 0 · precio del renglón llevado a la unidad
    (68029, 14029, 8100.00, -56700.00, 1012.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1012.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · TOPLINE7 VIOLET CHERRY 14gr · 16 (stock 16) · costo 10651 → 665.69 · ganancia -159765 → 0 · precio del renglón llevado a la unidad
    (68030, 14029, 10651.00, -159765.00, 665.69, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 665.6875),
    -- venta 14029 (#1142) · depo → Casiano casas · MAGNA AGUA MINERAL 2L · 6 (stock 6) · costo 6353 → 1058.83 · ganancia -31765 → 0 · precio del renglón llevado a la unidad
    (68044, 14029, 6353.00, -31765.00, 1058.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1058.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · PRITTY 1L · 9 (stock 9) · costo 10798 → 1199.78 · ganancia -86384 → 0 · precio del renglón llevado a la unidad
    (68045, 14029, 10798.00, -86384.00, 1199.78, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1199.7778),
    -- venta 14029 (#1142) · depo → Casiano casas · PRITTY 1.5L · 6 (stock 6) · costo 8046 → 1341 · ganancia -40230 → 0 · precio del renglón llevado a la unidad
    (68046, 14029, 8046.00, -40230.00, 1341.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1341.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · DOBLE COLA 1L · 9 (stock 9) · costo 6210 → 690 · ganancia -49680 → 0 · precio del renglón llevado a la unidad
    (68047, 14029, 6210.00, -49680.00, 690.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 690.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · Cunnington cola · 4 (stock 4) · costo 7350 → 1837.5 · ganancia -22050 → 0 · precio del renglón llevado a la unidad
    (68048, 14029, 7350.00, -22050.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · SECCO 3L LIMON INTENSO · 6 (stock 6) · costo 9400 → 1566.67 · ganancia -47000 → 0 · precio del renglón llevado a la unidad
    (68049, 14029, 9400.00, -47000.00, 1566.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1566.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · CASSONI 1L · 30 (stock 30) · costo 5000 → 833.33 · ganancia -125000 → 0 · precio del renglón llevado a la unidad
    (68050, 14029, 5000.00, -125000.00, 833.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 833.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · CERVEZA 361 1L · 24 (stock 24) · costo 8880 → 1480 · ganancia -177600 → 0 · precio del renglón llevado a la unidad
    (68051, 14029, 8880.00, -177600.00, 1480.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1480.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · Only 1l PACK X 6 · 18 (stock 18) · costo 4600 → 766.67 · ganancia -69000 → 0 · precio del renglón llevado a la unidad
    (68052, 14029, 4600.00, -69000.00, 766.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 766.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · LIVRA 1.5L MANZANA · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (68053, 14029, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · SODA SALDAN SIFON · 12 (stock 12) · costo 7607 → 1267.83 · ganancia -76070 → 0 · precio del renglón llevado a la unidad
    (68054, 14029, 7607.00, -76070.00, 1267.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1267.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · Coca cola 500ml · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (68055, 14029, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · Seven up 3L · 6 (stock 6) · costo 16000 → 2666.67 · ganancia -80000 → 0 · precio del renglón llevado a la unidad
    (68056, 14029, 16000.00, -80000.00, 2666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2666.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · PEPSI 3L · 6 (stock 6) · costo 16000 → 2666.67 · ganancia -80000 → 0 · precio del renglón llevado a la unidad
    (68057, 14029, 16000.00, -80000.00, 2666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2666.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · cunnington limon · 4 (stock 4) · costo 7350 → 1837.5 · ganancia -22050 → 0 · precio del renglón llevado a la unidad
    (68058, 14029, 7350.00, -22050.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · PRITTY 3L · 12 (stock 12) · costo 14400 → 2400 · ganancia -144000 → 0 · precio del renglón llevado a la unidad
    (68059, 14029, 14400.00, -144000.00, 2400.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2400.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · LIVRA 1.5L PERA · 12 (stock 12) · costo 6776 → 1129.33 · ganancia -67760 → 0 · precio del renglón llevado a la unidad
    (68060, 14029, 6776.00, -67760.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 14029 (#1142) · depo → Casiano casas · DOBLE COLA 3L · 12 (stock 12) · costo 11597 → 1932.83 · ganancia -115970 → 0 · precio del renglón llevado a la unidad
    (68061, 14029, 11597.00, -115970.00, 1932.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1932.8333),
    -- venta 14029 (#1142) · depo → Casiano casas · Cunnington Pomelo · 8 (stock 8) · costo 7350 → 1837.5 · ganancia -44100 → 0 · precio del renglón llevado a la unidad
    (68062, 14029, 7350.00, -44100.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 14029 (#1142) · depo → Casiano casas · BAGGIO 1L MULTIFRUTA · 8 (stock 8) · costo 12400 → 1550 · ganancia -86800 → 0 · precio del renglón llevado a la unidad
    (68063, 14029, 12400.00, -86800.00, 1550.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1550.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · VINO TORO TETRA BLANCO 1L · 12 (stock 12) · costo 16400 → 1366.67 · ganancia -180400 → 0 · precio del renglón llevado a la unidad
    (68064, 14029, 16400.00, -180400.00, 1366.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1366.6667),
    -- venta 14029 (#1142) · depo → Casiano casas · COCA COLA 2.5L · 8 (stock 8) · costo 28666.67 → 3583.33 · ganancia -200666.69 → 0 · precio del renglón llevado a la unidad
    (68065, 14029, 28666.67, -200666.69, 3583.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3583.3338),
    -- venta 14029 (#1142) · depo → Casiano casas · COCA COLA 2L · 16 (stock 16) · costo 23333.33 → 2916.67 · ganancia -326666.62 → 0 · precio del renglón llevado a la unidad
    (68066, 14029, 23333.33, -326666.62, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 14029 (#1142) · depo → Casiano casas · Coca cola 2L zero · 8 (stock 8) · costo 23333.33 → 2916.67 · ganancia -163333.31 → 0 · precio del renglón llevado a la unidad
    (68067, 14029, 23333.33, -163333.31, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 14029 (#1142) · depo → Casiano casas · FANTA 2L · 8 (stock 8) · costo 23333.33 → 2916.67 · ganancia -163333.31 → 0 · precio del renglón llevado a la unidad
    (68068, 14029, 23333.33, -163333.31, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 14029 (#1142) · depo → Casiano casas · SPRITE 2L · 8 (stock 8) · costo 23333.33 → 2916.67 · ganancia -163333.31 → 0 · precio del renglón llevado a la unidad
    (68069, 14029, 23333.33, -163333.31, 2916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2916.6663),
    -- venta 14029 (#1142) · depo → Casiano casas · CERVEZA STELLA ARTOIS 1L · 12 (stock 12) · costo 48000 → 4000 · ganancia -528000 → 0 · precio del renglón llevado a la unidad
    (68070, 14029, 48000.00, -528000.00, 4000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4000.0000),
    -- venta 14029 (#1142) · depo → Casiano casas · ARCOR FLICS TUTTI FRUTTI · 12 (stock 12) · costo 7152.24 → 596.02 · ganancia -78674.64 → 0 · precio del renglón llevado a la unidad
    (68073, 14029, 7152.24, -78674.64, 596.02, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 596.0200),
    -- venta 14029 (#1142) · depo → Casiano casas · ARCOR FLICS MENTA · 12 (stock 12) · costo 7152.24 → 596.02 · ganancia -78674.64 → 0 · precio del renglón llevado a la unidad
    (68074, 14029, 7152.24, -78674.64, 596.02, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 596.0200),
    -- venta 14029 (#1142) · depo → Casiano casas · Butter Toffees Chocolate · 137 (stock 137) · costo 10741.99 → 78.41 · ganancia -1460910.64 → 0 · precio del renglón llevado a la unidad
    (68075, 14029, 10741.99, -1460910.64, 78.41, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 78.4087),
    -- venta 14029 (#1142) · depo → Casiano casas · BUTTER TOFFEES CHOKKO MINT · 137 (stock 137) · costo 10741.99 → 78.41 · ganancia -1460910.64 → 0 · precio del renglón llevado a la unidad
    (68076, 14029, 10741.99, -1460910.64, 78.41, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 78.4087),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL JELLY BUTTONS 1Kg · 208 (stock 208) · costo 11601.86 → 55.78 · ganancia -2401585.02 → 0 · precio del renglón llevado a la unidad
    (68077, 14029, 11601.86, -2401585.02, 55.78, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 55.7782),
    -- venta 14029 (#1142) · depo → Casiano casas · MOGUL DIENTES 500G · 86 (stock 86) · costo 7316.96 → 85.08 · ganancia -621941.6 → 0 · precio del renglón llevado a la unidad
    (68078, 14029, 7316.96, -621941.60, 85.08, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 85.0809),
    -- venta 14029 (#1142) · depo → Casiano casas · ARCOR CARAMELOS RELLENOS MIEL 675g · 135 (stock 135) · costo 8952.96 → 66.32 · ganancia -1199696.64 → 0 · precio del renglón llevado a la unidad
    (68079, 14029, 8952.96, -1199696.64, 66.32, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 66.3182),
    -- venta 15234 (#1164) · depo → Casiano casas · Pan hamburguesa X24 ALS · 72 (stock 72) · costo 4750 → 197.92 · ganancia -327750 → 0 · precio del renglón llevado a la unidad
    (70655, 15234, 4750.00, -327750.00, 197.92, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 197.9167),
    -- venta 15234 (#1164) · depo → Casiano casas · Pancho 24 Als · 72 (stock 72) · costo 4750 → 197.92 · ganancia -327750 → 0 · precio del renglón llevado a la unidad
    (70656, 15234, 4750.00, -327750.00, 197.92, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 197.9167),
    -- venta 15234 (#1164) · depo → Casiano casas · Lucky origen 20 comun · 20 (stock 20) · costo 37260 → 3726 · ganancia -670680 → 0 · precio del renglón llevado a la unidad
    (70657, 15234, 37260.00, -670680.00, 3726.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3726.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 Crafted Box · 10 (stock 10) · costo 40500 → 4050 · ganancia -364500 → 0 · precio del renglón llevado a la unidad
    (70658, 15234, 40500.00, -364500.00, 4050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4050.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 crafted coral box · 10 (stock 10) · costo 40500 → 4050 · ganancia -364500 → 0 · precio del renglón llevado a la unidad
    (70659, 15234, 40500.00, -364500.00, 4050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4050.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 Box · 10 (stock 10) · costo 65880 → 6588 · ganancia -592920 → 0 · precio del renglón llevado a la unidad
    (70660, 15234, 65880.00, -592920.00, 6588.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 6588.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Chester 20 común · 10 (stock 10) · costo 46980 → 4698 · ganancia -422820 → 0 · precio del renglón llevado a la unidad
    (70661, 15234, 46980.00, -422820.00, 4698.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4698.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Lucky 10 mentolado · 10 (stock 10) · costo 35035.2 → 3503.52 · ganancia -315316.8 → 0 · precio del renglón llevado a la unidad
    (70662, 15234, 35035.20, -315316.80, 3503.52, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3503.5200),
    -- venta 15234 (#1164) · depo → Casiano casas · Philips 20 común · 20 (stock 20) · costo 54594 → 5459.4 · ganancia -982692 → 0 · precio del renglón llevado a la unidad
    (70663, 15234, 54594.00, -982692.00, 5459.40, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 5459.4000),
    -- venta 15234 (#1164) · depo → Casiano casas · Philips 10 · 10 (stock 10) · costo 34603.2 → 3460.32 · ganancia -311428.8 → 0 · precio del renglón llevado a la unidad
    (70664, 15234, 34603.20, -311428.80, 3460.32, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3460.3200),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 Crafted suave · 10 (stock 10) · costo 37260 → 3726 · ganancia -335340 → 0 · precio del renglón llevado a la unidad
    (70665, 15234, 37260.00, -335340.00, 3726.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3726.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · milenio mentolado · 20 (stock 20) · costo 16300 → 1630 · ganancia -293400 → 0 · precio del renglón llevado a la unidad
    (70666, 15234, 16300.00, -293400.00, 1630.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1630.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 crafted común · 20 (stock 20) · costo 37260 → 3726 · ganancia -670680 → 0 · precio del renglón llevado a la unidad
    (70667, 15234, 37260.00, -670680.00, 3726.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3726.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · chester 20 mentolado comun · 10 (stock 10) · costo 46980 → 4698 · ganancia -422820 → 0 · precio del renglón llevado a la unidad
    (70668, 15234, 46980.00, -422820.00, 4698.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4698.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Philips 20 box · 10 (stock 10) · costo 58266 → 5826.6 · ganancia -524394 → 0 · precio del renglón llevado a la unidad
    (70669, 15234, 58266.00, -524394.00, 5826.60, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 5826.6000),
    -- venta 15234 (#1164) · depo → Casiano casas · Marlboro 20 Crafted Uva Box · 10 (stock 10) · costo 41580 → 4158 · ganancia -374220 → 0 · precio del renglón llevado a la unidad
    (70670, 15234, 41580.00, -374220.00, 4158.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4158.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Lucky 20 convertible xl · 10 (stock 10) · costo 59346 → 5934.6 · ganancia -534114 → 0 · precio del renglón llevado a la unidad
    (70671, 15234, 59346.00, -534114.00, 5934.60, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 5934.6000),
    -- venta 15234 (#1164) · depo → Casiano casas · Pier rojo · 20 (stock 20) · costo 13200 → 1320 · ganancia -237600 → 0 · precio del renglón llevado a la unidad
    (70672, 15234, 13200.00, -237600.00, 1320.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1320.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · liverpool pop · 20 (stock 20) · costo 16500 → 1650 · ganancia -297000 → 0 · precio del renglón llevado a la unidad
    (70673, 15234, 16500.00, -297000.00, 1650.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1650.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Liverpool rojo · 20 (stock 20) · costo 13200 → 1320 · ganancia -237600 → 0 · precio del renglón llevado a la unidad
    (70674, 15234, 13200.00, -237600.00, 1320.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1320.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Milenio coral · 20 (stock 20) · costo 18300 → 1830 · ganancia -329400 → 0 · precio del renglón llevado a la unidad
    (70675, 15234, 18300.00, -329400.00, 1830.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1830.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Hamburguesa Casera XL · 90 (stock 90) · costo 13000 → 433.33 · ganancia -1131000 → 0 · precio del renglón llevado a la unidad
    (70676, 15234, 13000.00, -1131000.00, 433.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 433.3333),
    -- venta 15234 (#1164) · depo → Casiano casas · Milenio uva · 20 (stock 20) · costo 18300 → 1830 · ganancia -329400 → 0 · precio del renglón llevado a la unidad
    (70677, 15234, 18300.00, -329400.00, 1830.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1830.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Salchicha Tres Cruces x12 · 12 (stock 12) · costo 21600 → 1800 · ganancia -237600 → 0 · precio del renglón llevado a la unidad
    (70681, 15234, 21600.00, -237600.00, 1800.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1800.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · salchicha paladini · 24 (stock 24) · costo 40200 → 1675 · ganancia -924600 → 0 · precio del renglón llevado a la unidad
    (70682, 15234, 40200.00, -924600.00, 1675.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1675.0000),
    -- venta 15234 (#1164) · depo → Casiano casas · Salchicha Super Pancho Paladini · 24 (stock 24) · costo 8850 → 368.75 · ganancia -203550 → 0 · precio del renglón llevado a la unidad
    (70688, 15234, 8850.00, -203550.00, 368.75, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 368.7500),
    -- venta 15234 (#1164) · depo → Casiano casas · Encendedor Cancun · 50 (stock 50) · costo 9500 → 190 · ganancia -465500 → 0 · precio del renglón llevado a la unidad
    (70691, 15234, 9500.00, -465500.00, 190.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 190.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · AZUCAR BAITY 1k Pack X 10 · 20 (stock 20) · costo 10500 → 1050 · ganancia -189000 → 0 · precio del renglón llevado a la unidad
    (70693, 15973, 10500.00, -189000.00, 1050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1050.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Bon O Bon Negro · 30 (stock 30) · costo 15159.78 → 505.33 · ganancia -439633.62 → 0 · precio del renglón llevado a la unidad
    (70696, 15973, 15159.78, -439633.62, 505.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 505.3260),
    -- venta 15973 (#1180) · depo → Casiano casas · CHOCOLATE DOS CORAZONES · 20 (stock 20) · costo 22000 → 1100 · ganancia -418000 → 0 · precio del renglón llevado a la unidad
    (70697, 15973, 22000.00, -418000.00, 1100.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1100.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · als hamb artesanalx24 · 72 (stock 72) · costo 5000 → 208.33 · ganancia -345000 → 0 · precio del renglón llevado a la unidad
    (70698, 15973, 5000.00, -345000.00, 208.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 208.3333),
    -- venta 15973 (#1180) · depo → Casiano casas · als hamb papax12u · 12 (stock 12) · costo 5750 → 479.17 · ganancia -63250 → 0 · precio del renglón llevado a la unidad
    (70699, 15973, 5750.00, -63250.00, 479.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 479.1667),
    -- venta 15973 (#1180) · depo → Casiano casas · Pan Super Pancho · 12 (stock 12) · costo 4750 → 395.83 · ganancia -52250 → 0 · precio del renglón llevado a la unidad
    (70700, 15973, 4750.00, -52250.00, 395.83, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 395.8333),
    -- venta 15973 (#1180) · depo → Casiano casas · Pancho 24 Als · 72 (stock 72) · costo 4750 → 197.92 · ganancia -327750 → 0 · precio del renglón llevado a la unidad
    (70703, 15973, 4750.00, -327750.00, 197.92, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 197.9167),
    -- venta 15973 (#1180) · depo → Casiano casas · Pan hamburguesa X24 ALS · 72 (stock 72) · costo 4750 → 197.92 · ganancia -327750 → 0 · precio del renglón llevado a la unidad
    (70704, 15973, 4750.00, -327750.00, 197.92, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 197.9167),
    -- venta 15973 (#1180) · depo → Casiano casas · Lucky 10 mentolado · 10 (stock 10) · costo 35035.2 → 3503.52 · ganancia -315316.8 → 0 · precio del renglón llevado a la unidad
    (70706, 15973, 35035.20, -315316.80, 3503.52, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3503.5200),
    -- venta 15973 (#1180) · depo → Casiano casas · Pier rojo · 10 (stock 10) · costo 13200 → 1320 · ganancia -118800 → 0 · precio del renglón llevado a la unidad
    (70707, 15973, 13200.00, -118800.00, 1320.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1320.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Lucky 20 Origen Menta Box · 10 (stock 10) · costo 40500 → 4050 · ganancia -364500 → 0 · precio del renglón llevado a la unidad
    (70708, 15973, 40500.00, -364500.00, 4050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4050.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Eight Click Mentolado · 20 (stock 20) · costo 13000 → 1300 · ganancia -234000 → 0 · precio del renglón llevado a la unidad
    (70709, 15973, 13000.00, -234000.00, 1300.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1300.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · chester 20 mentolado comun · 10 (stock 10) · costo 46980 → 4698 · ganancia -422820 → 0 · precio del renglón llevado a la unidad
    (70710, 15973, 46980.00, -422820.00, 4698.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4698.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Marlboro 20 Crafted Uva Box · 10 (stock 10) · costo 41580 → 4158 · ganancia -374220 → 0 · precio del renglón llevado a la unidad
    (70711, 15973, 41580.00, -374220.00, 4158.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4158.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Milenio uva · 20 (stock 20) · costo 18300 → 1830 · ganancia -329400 → 0 · precio del renglón llevado a la unidad
    (70712, 15973, 18300.00, -329400.00, 1830.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1830.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Marlboro 20 Box · 10 (stock 10) · costo 65880 → 6588 · ganancia -592920 → 0 · precio del renglón llevado a la unidad
    (70713, 15973, 65880.00, -592920.00, 6588.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 6588.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Lucky origen 20 común mentolado · 30 (stock 30) · costo 37260 → 3726 · ganancia -1006020 → 0 · precio del renglón llevado a la unidad
    (70714, 15973, 37260.00, -1006020.00, 3726.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3726.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Eight Comun · 30 (stock 30) · costo 9500 → 950 · ganancia -256500 → 0 · precio del renglón llevado a la unidad
    (70715, 15973, 9500.00, -256500.00, 950.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 950.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Liverpool rojo · 30 (stock 30) · costo 13200 → 1320 · ganancia -356400 → 0 · precio del renglón llevado a la unidad
    (70716, 15973, 13200.00, -356400.00, 1320.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1320.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Chester 20 común · 20 (stock 20) · costo 46980 → 4698 · ganancia -845640 → 0 · precio del renglón llevado a la unidad
    (70717, 15973, 46980.00, -845640.00, 4698.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4698.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Philips 20 común · 20 (stock 20) · costo 54594 → 5459.4 · ganancia -982692 → 0 · precio del renglón llevado a la unidad
    (70718, 15973, 54594.00, -982692.00, 5459.40, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 5459.4000),
    -- venta 15973 (#1180) · depo → Casiano casas · Philips 20 red común · 30 (stock 30) · costo 26460 → 2646 · ganancia -714420 → 0 · precio del renglón llevado a la unidad
    (70719, 15973, 26460.00, -714420.00, 2646.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2646.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Philips 10 · 20 (stock 20) · costo 34603.2 → 3460.32 · ganancia -622857.6 → 0 · precio del renglón llevado a la unidad
    (70720, 15973, 34603.20, -622857.60, 3460.32, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3460.3200),
    -- venta 15973 (#1180) · depo → Casiano casas · marlboro 20 comun · 10 (stock 10) · costo 60480 → 6048 · ganancia -544320 → 0 · precio del renglón llevado a la unidad
    (70721, 15973, 60480.00, -544320.00, 6048.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 6048.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · PRIME PRESERVATIVO · 24 (stock 24) · costo 77700 → 3237.5 · ganancia -1787100 → 0 · precio del renglón llevado a la unidad
    (70722, 15973, 77700.00, -1787100.00, 3237.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3237.5000),
    -- venta 15973 (#1180) · depo → Casiano casas · salchicha paladini · 24 (stock 24) · costo 40200 → 1675 · ganancia -924600 → 0 · precio del renglón llevado a la unidad
    (70725, 15973, 40200.00, -924600.00, 1675.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1675.0000),
    -- venta 15973 (#1180) · depo → Casiano casas · Hamburguesa Casera XL · 90 (stock 90) · costo 13000 → 433.33 · ganancia -1131000 → 0 · precio del renglón llevado a la unidad
    (70727, 15973, 13000.00, -1131000.00, 433.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 433.3333),
    -- venta 15973 (#1180) · depo → Casiano casas · Levadura calsa 50gr · 20 (stock 20) · costo 6600 → 660 · ganancia -118800 → 0 · precio del renglón llevado a la unidad
    (70734, 15973, 6600.00, -118800.00, 660.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 660.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · 361 LATA X24 · 24 (stock 24) · costo 23500 → 979.17 · ganancia -540500 → 0 · precio del renglón llevado a la unidad
    (70738, 15976, 23500.00, -540500.00, 979.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 979.1667),
    -- venta 15976 (#1181) · depo → Casiano casas · SPEED XL · 12 (stock 12) · costo 23500 → 1958.33 · ganancia -258500 → 0 · precio del renglón llevado a la unidad
    (70739, 15976, 23500.00, -258500.00, 1958.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1958.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · MONSTER MANGO LOCO · 6 (stock 6) · costo 15235 → 2539.17 · ganancia -76175 → 0 · precio del renglón llevado a la unidad
    (70740, 15976, 15235.00, -76175.00, 2539.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2539.1667),
    -- venta 15976 (#1181) · depo → Casiano casas · MONSTER NEGRO · 6 (stock 6) · costo 15235 → 2539.17 · ganancia -76175 → 0 · precio del renglón llevado a la unidad
    (70741, 15976, 15235.00, -76175.00, 2539.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2539.1667),
    -- venta 15976 (#1181) · depo → Casiano casas · SCHNEIDER 710ML · 24 (stock 24) · costo 53500 → 2229.17 · ganancia -1230500 → 0 · precio del renglón llevado a la unidad
    (70742, 15976, 53500.00, -1230500.00, 2229.17, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2229.1667),
    -- venta 15976 (#1181) · depo → Casiano casas · SEVEN UP LATA 354ML x24 · 24 (stock 24) · costo 22000 → 916.67 · ganancia -506000 → 0 · precio del renglón llevado a la unidad
    (70743, 15976, 22000.00, -506000.00, 916.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 916.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · SOL PAMPEANO SPAGUETTIS · 20 (stock 20) · costo 12700 → 635 · ganancia -241300 → 0 · precio del renglón llevado a la unidad
    (70755, 15976, 12700.00, -241300.00, 635.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 635.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · SOL PAMPEANO CODITO · 15 (stock 15) · costo 10070 → 671.33 · ganancia -140980 → 0 · precio del renglón llevado a la unidad
    (70756, 15976, 10070.00, -140980.00, 671.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 671.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · TRIMACER ARROZ 500G · 10 (stock 10) · costo 6300 → 630 · ganancia -56700 → 0 · precio del renglón llevado a la unidad
    (70757, 15976, 6300.00, -56700.00, 630.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 630.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · PELEADOR ARROZ 500G · 10 (stock 10) · costo 6500 → 650 · ganancia -58500 → 0 · precio del renglón llevado a la unidad
    (70758, 15976, 6500.00, -58500.00, 650.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 650.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · VENADO TUERTO HARINA 000 · 10 (stock 10) · costo 8120 → 812 · ganancia -73080 → 0 · precio del renglón llevado a la unidad
    (70759, 15976, 8120.00, -73080.00, 812.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 812.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · CLIGHT NARANJA · 20 (stock 20) · costo 8066 → 403.3 · ganancia -153254 → 0 · precio del renglón llevado a la unidad
    (70761, 15976, 8066.00, -153254.00, 403.30, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 403.3000),
    -- venta 15976 (#1181) · depo → Casiano casas · Alicante saborizante finas hierbas · 10 (stock 10) · costo 3525 → 352.5 · ganancia -31725 → 0 · precio del renglón llevado a la unidad
    (70765, 15976, 3525.00, -31725.00, 352.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 352.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · ARCOR RELLENOS FRUTALES X135U · 135 (stock 135) · costo 8952.96 → 66.32 · ganancia -1199696.64 → 0 · precio del renglón llevado a la unidad
    (70766, 15976, 8952.96, -1199696.64, 66.32, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 66.3182),
    -- venta 15976 (#1181) · depo → Casiano casas · ARCOR MENTA C/CHOCOLATE 715G · 134 (stock 134) · costo 8952.96 → 66.81 · ganancia -1190743.68 → 0 · precio del renglón llevado a la unidad
    (70767, 15976, 8952.96, -1190743.68, 66.81, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 66.8131),
    -- venta 15976 (#1181) · depo → Casiano casas · CARAMELOS ALKA ROJO CHERRY 400u · 400 (stock 400) · costo 10100 → 25.25 · ganancia -4029900 → 0 · precio del renglón llevado a la unidad
    (70768, 15976, 10100.00, -4029900.00, 25.25, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 25.2500),
    -- venta 15976 (#1181) · depo → Casiano casas · CARAMELOS ALKA MENTA VERDE · 400 (stock 400) · costo 10100 → 25.25 · ganancia -4029900 → 0 · precio del renglón llevado a la unidad
    (70769, 15976, 10100.00, -4029900.00, 25.25, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 25.2500),
    -- venta 15976 (#1181) · depo → Casiano casas · CARAMELOS ALKA NEGRO STRONG · 400 (stock 400) · costo 10260 → 25.65 · ganancia -4093740 → 0 · precio del renglón llevado a la unidad
    (70770, 15976, 10260.00, -4093740.00, 25.65, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 25.6500),
    -- venta 15976 (#1181) · depo → Casiano casas · MOGUL JELLY BUTTONS 1Kg · 208 (stock 208) · costo 11601.86 → 55.78 · ganancia -2401585.02 → 0 · precio del renglón llevado a la unidad
    (70771, 15976, 11601.86, -2401585.02, 55.78, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 55.7782),
    -- venta 15976 (#1181) · depo → Casiano casas · GUAYMALLEN ALFAJOR BLANCO · 24 (stock 24) · costo 10850 → 452.08 · ganancia -249550 → 0 · precio del renglón llevado a la unidad
    (70772, 15976, 10850.00, -249550.00, 452.08, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 452.0833),
    -- venta 15976 (#1181) · depo → Casiano casas · Rasta Blanco X18 · 18 (stock 18) · costo 17800 → 988.89 · ganancia -302600 → 0 · precio del renglón llevado a la unidad
    (70773, 15976, 17800.00, -302600.00, 988.89, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 988.8889),
    -- venta 15976 (#1181) · depo → Casiano casas · RAMEN CUP POLLO · 12 (stock 12) · costo 28929.82 → 2410.82 · ganancia -318228.02 → 0 · precio del renglón llevado a la unidad
    (70774, 15976, 28929.82, -318228.02, 2410.82, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2410.8183),
    -- venta 15976 (#1181) · depo → Casiano casas · HELLMANNS MAYONESA 250G · 24 (stock 24) · costo 28840 → 1201.67 · ganancia -663320 → 0 · precio del renglón llevado a la unidad
    (70775, 15976, 28840.00, -663320.00, 1201.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1201.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · CEREAL MIX BARRITA YOGHURT & FRUTILLA · 20 (stock 20) · costo 16900 → 845 · ganancia -321100 → 0 · precio del renglón llevado a la unidad
    (70776, 15976, 16900.00, -321100.00, 845.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 845.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · SHAMPOO sedal 10ML 24 U CERAMIDAS · 24 (stock 24) · costo 5040 → 210 · ganancia -115920 → 0 · precio del renglón llevado a la unidad
    (70780, 15976, 5040.00, -115920.00, 210.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 210.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · SEDAL SHAMPOO x10ml 24u BALANCE · 24 (stock 24) · costo 5040 → 210 · ganancia -115920 → 0 · precio del renglón llevado a la unidad
    (70781, 15976, 5040.00, -115920.00, 210.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 210.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · Queso Rallado Tremblay 20 U 40G · 20 (stock 20) · costo 20600 → 1030 · ganancia -391400 → 0 · precio del renglón llevado a la unidad
    (70783, 15976, 20600.00, -391400.00, 1030.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1030.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · LITORAL MATE COCIDO 10PACKX25U · 10 (stock 10) · costo 9520 → 952 · ganancia -85680 → 0 · precio del renglón llevado a la unidad
    (70784, 15976, 9520.00, -85680.00, 952.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 952.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · FANTOCHE ALFAJOR NEGRO 24 U · 24 (stock 24) · costo 16320 → 680 · ganancia -375360 → 0 · precio del renglón llevado a la unidad
    (70785, 15976, 16320.00, -375360.00, 680.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 680.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · Harina Blanca Flor Leudante · 13 (stock 13) · costo 27950 → 1863.33 · ganancia -339126.67 → 0 · precio del renglón llevado a la unidad
    (70786, 15976, 27950.00, -339126.67, 1863.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1863.3331),
    -- venta 15976 (#1181) · depo → Casiano casas · AZUCAR BAITY 1k Pack X 10 · 20 (stock 20) · costo 10500 → 1050 · ganancia -189000 → 0 · precio del renglón llevado a la unidad
    (70787, 15976, 10500.00, -189000.00, 1050.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1050.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · PURE LA HUERTA 530G X12 · 12 (stock 12) · costo 9660 → 805 · ganancia -106260 → 0 · precio del renglón llevado a la unidad
    (70788, 15976, 9660.00, -106260.00, 805.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 805.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · PIPAS SNACK SKINNY 150G CAJA · 12 (stock 12) · costo 23500 → 1958.33 · ganancia -258500 → 0 · precio del renglón llevado a la unidad
    (70791, 15976, 23500.00, -258500.00, 1958.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1958.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · PIPAS GIGANTE 50G X12 · 24 (stock 24) · costo 7600 → 633.33 · ganancia -167200 → 0 · precio del renglón llevado a la unidad
    (70792, 15976, 7600.00, -167200.00, 633.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 633.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · Frizze manxana pop · 6 (stock 6) · costo 15000 → 2500 · ganancia -75000 → 0 · precio del renglón llevado a la unidad
    (70798, 15976, 15000.00, -75000.00, 2500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2500.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · Frizze bubble · 6 (stock 6) · costo 15000 → 2500 · ganancia -75000 → 0 · precio del renglón llevado a la unidad
    (70799, 15976, 15000.00, -75000.00, 2500.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2500.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · CERVEZA STELLA ARTOIS 1L · 12 (stock 12) · costo 48000 → 4000 · ganancia -528000 → 0 · precio del renglón llevado a la unidad
    (70800, 15976, 48000.00, -528000.00, 4000.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 4000.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · CERVEZA IGUANA 1L · 12 (stock 12) · costo 25500 → 2125 · ganancia -280500 → 0 · precio del renglón llevado a la unidad
    (70801, 15976, 25500.00, -280500.00, 2125.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2125.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · LIVRA 1.5L POMELO · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (70802, 15976, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · VINO CANCILLER BLEND TINTO 1.125ML X6 · 12 (stock 12) · costo 12700 → 2116.67 · ganancia -127000 → 0 · precio del renglón llevado a la unidad
    (70803, 15976, 12700.00, -127000.00, 2116.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2116.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · TORO AMARRILLA 700ML PACK X 6 · 6 (stock 6) · costo 8400 → 1400 · ganancia -42000 → 0 · precio del renglón llevado a la unidad
    (70804, 15976, 8400.00, -42000.00, 1400.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1400.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · DERNA PETACA WHISKY XCAJA · 12 (stock 12) · costo 14000 → 1166.67 · ganancia -154000 → 0 · precio del renglón llevado a la unidad
    (70805, 15976, 14000.00, -154000.00, 1166.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1166.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · DERNA PETACA CAFE AL COGNAC XCAJA · 12 (stock 12) · costo 14000 → 1166.67 · ganancia -154000 → 0 · precio del renglón llevado a la unidad
    (70806, 15976, 14000.00, -154000.00, 1166.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1166.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · VINO VIÑAS DE BALBO 1125ML · 6 (stock 6) · costo 13200 → 2200 · ganancia -66000 → 0 · precio del renglón llevado a la unidad
    (70807, 15976, 13200.00, -66000.00, 2200.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2200.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · LIVRA 1.5L NARANJA · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (70808, 15976, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · PASO DE LOS TOROS TONICA 1 5lts X6 · 6 (stock 6) · costo 14200 → 2366.67 · ganancia -71000 → 0 · precio del renglón llevado a la unidad
    (70809, 15976, 14200.00, -71000.00, 2366.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2366.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · PASO DE LOS TOROS 1.5L POMELO X 6 · 6 (stock 6) · costo 14200 → 2366.67 · ganancia -71000 → 0 · precio del renglón llevado a la unidad
    (70810, 15976, 14200.00, -71000.00, 2366.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2366.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · Cunnington naranja · 4 (stock 4) · costo 7350 → 1837.5 · ganancia -22050 → 0 · precio del renglón llevado a la unidad
    (70811, 15976, 7350.00, -22050.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · LIVRA 1.5L MANZANA · 6 (stock 6) · costo 6776 → 1129.33 · ganancia -33880 → 0 · precio del renglón llevado a la unidad
    (70812, 15976, 6776.00, -33880.00, 1129.33, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1129.3333),
    -- venta 15976 (#1181) · depo → Casiano casas · cunnington limon · 4 (stock 4) · costo 7350 → 1837.5 · ganancia -22050 → 0 · precio del renglón llevado a la unidad
    (70813, 15976, 7350.00, -22050.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · FANTA 500ML · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (70814, 15976, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · SPRITE 500ML · 12 (stock 12) · costo 16890 → 1407.5 · ganancia -185790 → 0 · precio del renglón llevado a la unidad
    (70815, 15976, 16890.00, -185790.00, 1407.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1407.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · Cunnington Pomelo · 8 (stock 8) · costo 7350 → 1837.5 · ganancia -44100 → 0 · precio del renglón llevado a la unidad
    (70816, 15976, 7350.00, -44100.00, 1837.50, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1837.5000),
    -- venta 15976 (#1181) · depo → Casiano casas · DOBLE COLA 1L · 9 (stock 9) · costo 6210 → 690 · ganancia -49680 → 0 · precio del renglón llevado a la unidad
    (70817, 15976, 6210.00, -49680.00, 690.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 690.0000),
    -- venta 15976 (#1181) · depo → Casiano casas · VINO TORO TETRA BLANCO 1L · 12 (stock 12) · costo 16400 → 1366.67 · ganancia -180400 → 0 · precio del renglón llevado a la unidad
    (70818, 15976, 16400.00, -180400.00, 1366.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 1366.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · PEPSI 3L · 6 (stock 6) · costo 16000 → 2666.67 · ganancia -80000 → 0 · precio del renglón llevado a la unidad
    (70819, 15976, 16000.00, -80000.00, 2666.67, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 2666.6667),
    -- venta 15976 (#1181) · depo → Casiano casas · ACEITE ZANONI X900ML X12 · 12 (stock 12) · costo 37200 → 3100 · ganancia -409200 → 0 · precio del renglón llevado a la unidad
    (70820, 15976, 37200.00, -409200.00, 3100.00, 0.00, 'precio del renglón llevado a la unidad', NULL, NULL, 3100.0000);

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
                    AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0)
                OR (r."fuenteDelCosto" = 'precio del renglón llevado a la unidad' AND r."costoPorUnidadDeLaVenta" > 0
                    AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0
                    AND d."cantidad" = d."cantidadStock"))) THEN
    RAISE EXCEPTION 'INC-0016: la reparación lista renglones sin fuente de costo: %',
      (SELECT string_agg(r."ventaDetalleId"::text, ', ') FROM "_reparacion_costo" r JOIN "VentaDetalle" d ON d."id" = r."ventaDetalleId"
        WHERE NOT (
          (r."fuenteDelCosto" = 'libro del día' AND r."costoPorUnidadDelLibro" > 0 AND r."diaDelLibro" IS NOT NULL)
          OR (r."fuenteDelCosto" = 'precio de la venta al costo' AND r."costoPorUnidadDeLaVenta" > 0
              AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0)
          OR (r."fuenteDelCosto" = 'precio del renglón llevado a la unidad' AND r."costoPorUnidadDeLaVenta" > 0
              AND d."tipoPrecioAplicado" = 'COSTO_PURO' AND r."gananciaDespues" = 0
              AND d."cantidad" = d."cantidadStock")));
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
             'motivo', 'INC-0016: la recepción con diferencias había dividido dos veces por el pack el costo de un renglón vendido en unidades. Costo del Libro de Costos del día de la venta o, en los días sin libro, el precio de la venta al costo. INC-0017: la recepción había dejado la cantidad en unidades con el costo del bulto; costo = el precio del renglón llevado a la unidad.',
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
