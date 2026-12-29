-- MIGRACIÓN DE DATOS · EL COSTO DEL DEPÓSITO EN TODOS LOS LOCALES, Y QUÉ LOCALES
-- SIGUEN SU REGLA DE PRECIO.
--
-- LA REGLA (la fijó Emanuel, 2026-12-29; el código, en
-- `lib/precios/reglaDeLaUbicacion.js`): el costo de un producto del depósito llega
-- a todos los locales; el local que tocó su % o su recargo vale con el suyo; el
-- que nunca lo tocó sigue al depósito. "Sigue al depósito" se guarda como `margen`
-- NULL, `reglaPrecio` MARGEN_PORCENTUAL y `recargoFijoUnidad` NULL.
--
-- Lo que había: costos viejos trabados —una lista salteaba al local cuyo costo no
-- era el de la ficha, y un local no lo puede cargar— y filas nacidas con el %
-- copiado de la ficha, que no se distinguen de un % puesto por el local.
--
-- ── ALCANCE ────────────────────────────────────────────────────────────────
--
-- Filas de LOCALES (no de depósitos) de productos del depósito: `creadoEnLocalId`
-- NULL o el depósito del grupo. No toca combos, servicios de importe variable,
-- filas del depósito, fichas ni productos de un local.
--
-- ── QUÉ ESCRIBE ────────────────────────────────────────────────────────────
--
--   a. COSTO. El costo propio distinto al de la ficha pasa al de la ficha. No, si
--      el de la ficha es cero o si la fila del depósito no coincide con la ficha.
--   b. REGLA, solo en filas que van por %:
--      · con un cambio de margen hecho en esa fila desde la pantalla o el chat, es
--        del local: queda. El alta de la fila no cuenta;
--      · con un % distinto al del depósito, es del local: queda;
--      · si el último precio lo puso el local a mano —la pantalla, el chat o una
--        masiva aplicada en ese local— y no es el que da su regla con el costo de
--        la ficha, se le anota el % de ese precio, también si estaba en NULL;
--      · con el depósito en recargo fijo conserva su cuenta: en NULL se le anota el
--        % de la ficha —o 0, que no recalcula nada, si la ficha no tiene—;
--      · si no, y es igual al del depósito, pasa a NULL: sigue al depósito.
--
-- ── NINGÚN PRECIO CAMBIA ───────────────────────────────────────────────────
--
-- Ni `precio_venta`, ni el del suelto, ni el recargo, ni la regla, ni la fecha de
-- revisión. Antes de terminar compara todas las filas y todas las fichas con cómo
-- estaban: si una cambió, falla y no queda nada escrito. Las dos tablas quedan
-- tomadas mientras corre, para que esa comparación no vea una edición de otro; si
-- no las consigue en 3 segundos, falla sin escribir.
--
-- Origen declarado en los dos libros: REGLA_DEL_DEPOSITO. Sin operación, para que
-- nadie la deshaga desde el chat como si fuera un cambio de precio.
--
-- IDEMPOTENTE: el plan sale del estado actual y solo escribe lo que cambia; la
-- segunda corrida no encuentra nada.
--
-- INFORMA por local los costos puestos al día, cuántas filas quedaron siguiendo al
-- depósito y cuántas con regla propia: con NOTICE —que Prisma no muestra— y con una
-- fila por local en la Bitácora, `precios.regla_del_deposito`.
--
-- PROBADA con `scripts/pruebas-db/migracionReglaDelDeposito.mjs`.

DO $regla$
DECLARE
  v_origen constant text := 'REGLA_DEL_DEPOSITO';
  v_ref    constant text := '20261229150000_regla_del_deposito';
  r        record;
  v_cambio bigint;
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  LOCK TABLE "ProductoBase", "ProductoLocal" IN SHARE ROW EXCLUSIVE MODE;

  PERFORM set_config('erpazul.costo_origen', v_origen, true),
          set_config('erpazul.costo_origen_ref', v_ref, true),
          set_config('erpazul.precio_origen', v_origen, true),
          set_config('erpazul.precio_operacion', '', true),
          set_config('erpazul.precio_usuario', '', true);

  -- Temporales y ON COMMIT DROP: se van solas al terminar.
  CREATE TEMP TABLE "_regla_antes_local" ON COMMIT DROP AS
    SELECT "id", "precio_venta", "precio_venta_suelto", "reglaPrecio", "recargoFijoUnidad", "precioRevisadoAt"
    FROM "ProductoLocal";
  CREATE TEMP TABLE "_regla_antes_ficha" ON COMMIT DROP AS
    SELECT "id", "precio_costo", "precio_venta", "margen" FROM "ProductoBase";

  CREATE TEMP TABLE "_regla_plan" ON COMMIT DROP AS
  WITH deposito AS (
    SELECT DISTINCT ON ("grupoId") "grupoId", "localId" FROM "GrupoDeposito" ORDER BY "grupoId", "id"
  ),
  fila AS (
    SELECT pl."id", pl."localId", d."grupoId",
           pl."precio_costo" AS costo, pl."precio_venta" AS venta, pl."margen", pl."reglaPrecio", pl."recargoFijoUnidad",
           pb."precio_costo" AS "costoFicha", pb."margen" AS "margenFicha", COALESCE(pb."redondeo_100", false) AS redondea,
           dep."precio_costo" AS "costoDeposito",
           COALESCE(dep."reglaPrecio" = 'RECARGO_FIJO_UNIDAD', false) AS "depositoPorRecargo",
           (pl."reglaPrecio" = 'MARGEN_PORCENTUAL' AND pl."recargoFijoUnidad" IS NULL) AS "porMargen",
           COALESCE(pl."margen", pb."margen") AS "margenVigente"
    FROM "ProductoLocal" pl
    JOIN "ProductoBase" pb ON pb."id" = pl."baseId"
    JOIN deposito d ON d."grupoId" = pb."grupoId"
    JOIN "Local" l ON l."id" = pl."localId"
    LEFT JOIN "ProductoLocal" dep ON dep."baseId" = pb."id" AND dep."localId" = d."localId"
    WHERE (pb."creadoEnLocalId" IS NULL OR pb."creadoEnLocalId" = d."localId")
      AND NOT COALESCE(pb."es_combo", false)
      AND pb."modalidad" <> 'IMPORTE_VARIABLE'
      AND NOT l."es_deposito"
      AND pl."localId" <> d."localId"
  ),
  con_historia AS (
    SELECT f.*,
           -- El alta de la fila deja una versión en el libro de costos en la misma
           -- transacción: así se la distingue de un cambio.
           EXISTS (
             SELECT 1 FROM "PrecioVentaVersion" v
             WHERE v."productoLocalId" = f."id" AND v."origen" IN ('PANTALLA', 'MCP')
               AND v."margenAntes" IS DISTINCT FROM v."margenDespues"
               AND NOT EXISTS (
                 SELECT 1 FROM "CostoUbicacionVersion" a
                 WHERE a."productoLocalId" = f."id" AND a."localId" = f."localId" AND a."tipo" = 'ALTA' AND a."txid" = v."txid")
           ) AS "margenAMano",
           COALESCE(ultimo.a_mano, false) AS "precioAMano",
           -- `precioDesdeMargen` y `redondear100`, con el costo de la ficha.
           CASE
             WHEN f."margenVigente" IS NULL OR f."margenVigente" <= 0 THEN NULL
             WHEN f.redondea THEN ceil(round(f."costoFicha" * (1 + f."margenVigente" / 100), 2) / 100) * 100
             ELSE round(f."costoFicha" * (1 + f."margenVigente" / 100), 2)
           END AS "precioDeLaRegla",
           -- El % de un precio puesto a mano: la cuenta de la pantalla (`fichaConVenta`).
           CASE WHEN f."costoFicha" > 0 AND f.venta IS NOT NULL
                THEN GREATEST(-9999.99, LEAST(9999.99, round((f.venta / f."costoFicha" - 1) * 100, 2)))
                ELSE 0 END AS "margenDelPrecio"
    FROM fila f
    LEFT JOIN LATERAL (
      SELECT v."origen" IN ('PANTALLA', 'MCP')
             OR (v."origen" = 'MASIVO' AND EXISTS (
                  SELECT 1 FROM "AuditoriaBitacora" b
                  WHERE b."accion" = 'precios.aplicar_masivo' AND b."localId" = f."localId"
                    AND 'masivo:' || b."entidadId" = v."operacion")) AS a_mano
      FROM "PrecioVentaVersion" v
      WHERE v."productoLocalId" = f."id"
        AND v."precioAntes" IS DISTINCT FROM v."precioDespues"
        AND NOT EXISTS (
          SELECT 1 FROM "CostoUbicacionVersion" a
          WHERE a."productoLocalId" = f."id" AND a."localId" = f."localId" AND a."tipo" = 'ALTA' AND a."txid" = v."txid")
      ORDER BY v."version" DESC
      LIMIT 1
    ) ultimo ON true
  )
  SELECT h."id", h."localId", h."grupoId", h.costo, h."margen", h."reglaPrecio", h."recargoFijoUnidad",
         CASE
           WHEN h.costo IS NOT NULL AND h.costo <> h."costoFicha" AND h."costoFicha" <> 0
                AND (h."costoDeposito" IS NULL OR h."costoDeposito" = h."costoFicha")
             THEN h."costoFicha"
           ELSE h.costo
         END AS "costoNuevo",
         CASE
           WHEN NOT h."porMargen" THEN h."margen"
           WHEN h."margen" IS NOT NULL AND (h."margenAMano" OR h."margen" IS DISTINCT FROM h."margenFicha") THEN h."margen"
           WHEN NOT h."margenAMano" AND h."precioAMano" AND h.venta IS NOT NULL
                AND (h."precioDeLaRegla" IS NULL OR abs(h.venta - h."precioDeLaRegla") > 0.01)
             THEN h."margenDelPrecio"
           WHEN h."depositoPorRecargo" THEN COALESCE(h."margen", h."margenFicha", 0)
           ELSE NULL
         END AS "margenNuevo"
  FROM con_historia h;

  UPDATE "ProductoLocal" pl
     SET "precio_costo" = p."costoNuevo", "margen" = p."margenNuevo", "updatedAt" = CURRENT_TIMESTAMP
    FROM pg_temp."_regla_plan" p
   WHERE pl."id" = p."id"
     AND (pl."precio_costo" IS DISTINCT FROM p."costoNuevo" OR pl."margen" IS DISTINCT FROM p."margenNuevo");

  SELECT count(*) INTO v_cambio
  FROM pg_temp."_regla_antes_local" a
  FULL JOIN "ProductoLocal" pl ON pl."id" = a."id"
  WHERE (a."id", a."precio_venta", a."precio_venta_suelto", a."reglaPrecio", a."recargoFijoUnidad", a."precioRevisadoAt")
        IS DISTINCT FROM
        (pl."id", pl."precio_venta", pl."precio_venta_suelto", pl."reglaPrecio", pl."recargoFijoUnidad", pl."precioRevisadoAt");
  IF v_cambio > 0 THEN
    RAISE EXCEPTION 'regla del depósito: cambiaron el precio, el recargo o la revisión de % ubicaciones; no se escribió nada', v_cambio;
  END IF;
  SELECT count(*) INTO v_cambio
  FROM pg_temp."_regla_antes_ficha" a
  FULL JOIN "ProductoBase" pb ON pb."id" = a."id"
  WHERE (a."id", a."precio_costo", a."precio_venta", a."margen")
        IS DISTINCT FROM (pb."id", pb."precio_costo", pb."precio_venta", pb."margen");
  IF v_cambio > 0 THEN
    RAISE EXCEPTION 'regla del depósito: cambiaron % fichas; no se escribió nada', v_cambio;
  END IF;

  FOR r IN
    SELECT p."localId", min(p."grupoId") AS "grupoId", l."nombre",
           count(*) FILTER (WHERE p."costoNuevo" IS DISTINCT FROM p.costo) AS costos,
           count(*) FILTER (WHERE p."margenNuevo" IS DISTINCT FROM p."margen") AS reglas,
           count(*) FILTER (WHERE p."margenNuevo" IS NULL AND p."reglaPrecio" = 'MARGEN_PORCENTUAL' AND p."recargoFijoUnidad" IS NULL) AS siguen,
           count(*) FILTER (WHERE NOT (p."margenNuevo" IS NULL AND p."reglaPrecio" = 'MARGEN_PORCENTUAL' AND p."recargoFijoUnidad" IS NULL)) AS propias
    FROM pg_temp."_regla_plan" p
    JOIN "Local" l ON l."id" = p."localId"
    GROUP BY p."localId", l."nombre"
    ORDER BY p."localId"
  LOOP
    RAISE NOTICE 'regla del depósito · %: % costos puestos al día, % filas siguen al depósito, % con regla propia',
      r."nombre", r.costos, r.siguen, r.propias;
    IF r.costos > 0 OR r.reglas > 0 THEN
      INSERT INTO "AuditoriaBitacora"
        ("createdAt", "localId", "grupoId", "accion", "entidad", "entidadId", "entidadNombre", "cambios", "origen")
      VALUES (CURRENT_TIMESTAMP, r."localId", r."grupoId", 'precios.regla_del_deposito', 'Regla de precio', v_ref, r."nombre",
        jsonb_build_array(jsonb_build_object(
          'entidad', 'Regla de precio', 'nombre', r."nombre", 'id', r."localId"::text,
          'motivo', 'El costo del depósito llega a todos los locales, y el local que nunca tocó su % sigue al del depósito. Ningún precio cambió.',
          'campos', jsonb_build_array(
            jsonb_build_object('campo', 'costos', 'label', 'Costos puestos al día', 'antes', NULL, 'despues', r.costos::text),
            jsonb_build_object('campo', 'siguen', 'label', 'Productos que siguen al depósito', 'antes', NULL, 'despues', r.siguen::text),
            jsonb_build_object('campo', 'propias', 'label', 'Productos con regla propia', 'antes', NULL, 'despues', r.propias::text)))),
        'MIGRACION');
    END IF;
  END LOOP;
END
$regla$;
