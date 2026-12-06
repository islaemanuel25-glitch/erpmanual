-- LA HISTORIA DEL PRECIO DE VENTA, Y QUIÉN Y POR QUÉ EN EL LIBRO DE COSTOS
-- (tanda 10 del relevamiento, 2026-12-06).
--
-- Hasta hoy el precio de venta no tenía historia propia: un cambio quedaba solo
-- en la Bitácora, en texto. Y el libro de costos guardaba qué costo quedó y un
-- origen, pero no QUIÉN lo cambió ni QUÉ OPERACIÓN lo agrupa (un masivo, una
-- edición, un deshacer). Sin esas dos cosas no se puede deshacer un cambio:
-- no se sabe qué filas son de él ni si alguien tocó el producto después.
--
-- ── QUÉ HACE ───────────────────────────────────────────────────────────────
--
--   · `PrecioVentaVersion`: una fila por cada cambio de `precio_venta` o de
--     `margen`, de la ficha (`ProductoBase`, precio general) o de una ubicación
--     (`ProductoLocal`), con el antes y el después de los dos que ve EL
--     TRIGGER —OLD y NEW—, nunca los que manda una pantalla. En una ubicación,
--     un NULL guardado es que heredaba de la ficha: el deshacer lo restaura. Numerada con `libro_costo_seq`,
--     la del libro de costos: un solo orden para costo y venta, que es lo que
--     usa el deshacer para saber si hubo un cambio posterior.
--   · `usuarioId` y `operacion` en `CostoBaseVersion` y `CostoUbicacionVersion`.
--   · Las tres configuraciones que leen los triggers, locales a la
--     transacción, como `erpazul.costo_origen`: `erpazul.precio_usuario`,
--     `erpazul.precio_operacion` y `erpazul.precio_origen`. Las declara
--     `declararContextoDePrecio` (`lib/precios/contextoDePrecio.js`). Sin
--     declarar, el usuario y la operación quedan en NULL y el origen del precio
--     cae en el del costo —una compra recalcula la venta y queda
--     COMPRA_PROVEEDOR— o en SIN_ORIGEN.
--
-- ── APLICARLA ANTES DE LEVANTAR LA IMAGEN ─────────────────────────────────
--
-- La imagen nueva declara las configuraciones y lee la tabla nueva. Las
-- funciones de captura del costo se reemplazan acá (CREATE OR REPLACE) con las
-- columnas nuevas; una imagen vieja sobre la base nueva sigue andando (no
-- declara, y quedan NULL), una imagen nueva sobre la base vieja no: la
-- herramienta de historial y la de deshacer leen `PrecioVentaVersion`.
--
-- ── ADITIVA ────────────────────────────────────────────────────────────────
--
-- Una tabla, cuatro columnas que admiten NULL, funciones y triggers. No
-- reescribe ni borra ninguna fila, y no cambia ningún valor que se escriba en
-- ProductoBase ni ProductoLocal: los triggers nuevos solo AGREGAN filas a la
-- tabla nueva.

-- ════════════════════════════════════════════════════════════════════════════
-- QUIÉN Y QUÉ OPERACIÓN, EN EL LIBRO DE COSTOS
-- ════════════════════════════════════════════════════════════════════════════

ALTER TABLE "CostoBaseVersion" ADD COLUMN "usuarioId" INTEGER;
ALTER TABLE "CostoBaseVersion" ADD COLUMN "operacion" TEXT;
ALTER TABLE "CostoUbicacionVersion" ADD COLUMN "usuarioId" INTEGER;
ALTER TABLE "CostoUbicacionVersion" ADD COLUMN "operacion" TEXT;

CREATE INDEX "CostoBaseVersion_operacion_idx" ON "CostoBaseVersion"("operacion");
CREATE INDEX "CostoUbicacionVersion_operacion_idx" ON "CostoUbicacionVersion"("operacion");

-- ════════════════════════════════════════════════════════════════════════════
-- LA HISTORIA DEL PRECIO DE VENTA
-- ════════════════════════════════════════════════════════════════════════════

CREATE TABLE "PrecioVentaVersion" (
    "version" BIGINT NOT NULL,
    "productoBaseId" INTEGER NOT NULL,
    "productoLocalId" INTEGER,
    "localId" INTEGER,
    "instante" TIMESTAMP(3) NOT NULL,
    "dia" DATE NOT NULL,
    "precioAntes" DECIMAL(12,2),
    "precioDespues" DECIMAL(12,2),
    "margenAntes" DECIMAL(6,2),
    "margenDespues" DECIMAL(6,2),
    "usuarioId" INTEGER,
    "origen" TEXT NOT NULL,
    "operacion" TEXT,
    "txid" BIGINT NOT NULL,

    CONSTRAINT "PrecioVentaVersion_pkey" PRIMARY KEY ("version")
);

CREATE INDEX "PrecioVentaVersion_productoBaseId_version_idx" ON "PrecioVentaVersion"("productoBaseId", "version");
CREATE INDEX "PrecioVentaVersion_localId_productoBaseId_version_idx" ON "PrecioVentaVersion"("localId", "productoBaseId", "version");
CREATE INDEX "PrecioVentaVersion_operacion_idx" ON "PrecioVentaVersion"("operacion");

-- ════════════════════════════════════════════════════════════════════════════
-- LO QUE LEEN LOS TRIGGERS
-- ════════════════════════════════════════════════════════════════════════════
--
-- El usuario se lee solo si es un número: una configuración mal escrita no
-- puede abortar la escritura de un precio por su metadata.
CREATE FUNCTION "libro_precio_usuario"() RETURNS integer
LANGUAGE sql STABLE AS $fn$
  SELECT CASE WHEN current_setting('erpazul.precio_usuario', true) ~ '^[0-9]{1,9}$'
              THEN current_setting('erpazul.precio_usuario', true)::integer END
$fn$;

CREATE FUNCTION "libro_precio_operacion"() RETURNS text
LANGUAGE sql STABLE AS $fn$
  SELECT NULLIF(current_setting('erpazul.precio_operacion', true), '')
$fn$;

-- El origen de un cambio de precio de venta. Si quien escribe no lo declaró,
-- el del costo de la misma transacción —una compra o una lista recalculan la
-- venta por margen—, y si tampoco, SIN_ORIGEN.
CREATE FUNCTION "libro_precio_origen"() RETURNS text
LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE(
    NULLIF(current_setting('erpazul.precio_origen', true), ''),
    NULLIF(current_setting('erpazul.costo_origen', true), ''),
    'SIN_ORIGEN'
  )
$fn$;

-- ════════════════════════════════════════════════════════════════════════════
-- LA CAPTURA DEL COSTO, CON LAS COLUMNAS NUEVAS
-- ════════════════════════════════════════════════════════════════════════════
--
-- Las mismas funciones que dejó `20261103230000_tercer_nivel_empaque` (la base)
-- y `20260929120000_libro_costos` (la ubicación), con `usuarioId` y
-- `operacion` al final. Nada más cambia.

CREATE OR REPLACE FUNCTION "libro_costo_base_insertar"(
  p "ProductoBase", p_tipo "TipoVersionCosto", p_campos text[], p_instante timestamp(3), p_baja boolean
) RETURNS void
LANGUAGE sql AS $fn$
  INSERT INTO "CostoBaseVersion" (
    "version", "productoBaseId", "grupoId", "tipo", "instante", "dia",
    "precioCosto", "unidadMedida", "factorPack", "pesoReferenciaKg", "pesoEsFijo",
    "modoCompraProveedor", "modoVentaDeposito", "esCombo", "sueltosPorUnidad",
    "camposCambiados", "origen", "origenRef", "txid",
    "nombreCongelado", "codigoBarraCongelado",
    "usuarioId", "operacion"
  ) VALUES (
    nextval('libro_costo_seq'), p."id", p."grupoId", p_tipo, p_instante, "libro_stock_dia"(p_instante),
    p."precio_costo", p."unidad_medida"::text, p."factor_pack", p."pesoReferenciaKg", p."pesoEsFijo",
    p."modoCompraProveedor"::text, p."modoVentaDeposito"::text, p."es_combo", p."sueltos_por_unidad",
    p_campos, "libro_costo_origen"(), "libro_costo_origen_ref"(), txid_current(),
    CASE WHEN p_baja THEN p."nombre" END, CASE WHEN p_baja THEN p."codigo_barra" END,
    "libro_precio_usuario"(), "libro_precio_operacion"()
  )
$fn$;

CREATE OR REPLACE FUNCTION "libro_costo_ubicacion_insertar"(
  p "ProductoLocal", p_tipo "TipoVersionCosto", p_campos text[], p_instante timestamp(3)
) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_es_deposito boolean;
BEGIN
  SELECT l."es_deposito" INTO v_es_deposito FROM "Local" l WHERE l."id" = p."localId";
  IF v_es_deposito IS NULL THEN
    RAISE EXCEPTION 'Libro de costos: el Local % de la ubicación % no existe; la escritura se aborta para no dejar historia sin escala',
      p."localId", p."id" USING ERRCODE = 'raise_exception';
  END IF;
  INSERT INTO "CostoUbicacionVersion" (
    "version", "productoLocalId", "productoBaseId", "localId", "tipo", "instante", "dia",
    "precioCosto", "esDeposito", "camposCambiados", "origen", "origenRef", "txid",
    "usuarioId", "operacion"
  ) VALUES (
    nextval('libro_costo_seq'), p."id", p."baseId", p."localId", p_tipo, p_instante, "libro_stock_dia"(p_instante),
    p."precio_costo", v_es_deposito, p_campos, "libro_costo_origen"(), "libro_costo_origen_ref"(), txid_current(),
    "libro_precio_usuario"(), "libro_precio_operacion"()
  );
END
$fn$;

-- ════════════════════════════════════════════════════════════════════════════
-- LA CAPTURA DEL PRECIO DE VENTA
-- ════════════════════════════════════════════════════════════════════════════
--
-- Un alta con precio deja su primera versión (antes NULL). Un UPDATE que no
-- cambia ni el precio ni el margen no deja nada. Una baja no es un cambio de
-- precio: no se registra, y la historia que tenía queda.
--
-- EL MARGEN VA CON EL PRECIO, y el NULL de la ubicación es un dato: en
-- `ProductoLocal`, `precio_venta` y `margen` en NULL significan que la
-- ubicación HEREDA los de la ficha (sigue sus cambios). Un deshacer que no
-- supiera si antes heredaba dejaría escrito un valor propio igual al de la
-- ficha, y la ubicación quedaría descolgada para siempre. Por eso cada versión
-- guarda el antes y el después de los dos, NULL incluido, y un cambio solo de
-- margen también deja versión.

CREATE FUNCTION "libro_precio_base_registrar"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_instante     timestamp(3) := "libro_stock_instante"();
  v_antes        numeric(12,2);
  v_margen_antes numeric(6,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."precio_venta" IS NOT DISTINCT FROM NEW."precio_venta"
       AND OLD."margen" IS NOT DISTINCT FROM NEW."margen" THEN
      RETURN NULL;
    END IF;
    v_antes := OLD."precio_venta";
    v_margen_antes := OLD."margen";
  END IF;
  INSERT INTO "PrecioVentaVersion" (
    "version", "productoBaseId", "productoLocalId", "localId", "instante", "dia",
    "precioAntes", "precioDespues", "margenAntes", "margenDespues",
    "usuarioId", "origen", "operacion", "txid"
  ) VALUES (
    nextval('libro_costo_seq'), NEW."id", NULL, NULL, v_instante, "libro_stock_dia"(v_instante),
    v_antes, NEW."precio_venta", v_margen_antes, NEW."margen",
    "libro_precio_usuario"(), "libro_precio_origen"(), "libro_precio_operacion"(), txid_current()
  );
  RETURN NULL;
END
$fn$;

CREATE FUNCTION "libro_precio_ubicacion_registrar"() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
  v_instante     timestamp(3) := "libro_stock_instante"();
  v_antes        numeric(12,2);
  v_margen_antes numeric(6,2);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD."precio_venta" IS NOT DISTINCT FROM NEW."precio_venta"
       AND OLD."margen" IS NOT DISTINCT FROM NEW."margen" THEN
      RETURN NULL;
    END IF;
    v_antes := OLD."precio_venta";
    v_margen_antes := OLD."margen";
  ELSIF NEW."precio_venta" IS NULL AND NEW."margen" IS NULL THEN
    -- Una ubicación que nace heredando precio y margen de la ficha no cambió nada.
    RETURN NULL;
  END IF;
  INSERT INTO "PrecioVentaVersion" (
    "version", "productoBaseId", "productoLocalId", "localId", "instante", "dia",
    "precioAntes", "precioDespues", "margenAntes", "margenDespues",
    "usuarioId", "origen", "operacion", "txid"
  ) VALUES (
    nextval('libro_costo_seq'), NEW."baseId", NEW."id", NEW."localId", v_instante, "libro_stock_dia"(v_instante),
    v_antes, NEW."precio_venta", v_margen_antes, NEW."margen",
    "libro_precio_usuario"(), "libro_precio_origen"(), "libro_precio_operacion"(), txid_current()
  );
  RETURN NULL;
END
$fn$;

-- Los nombres de trigger no llevan "libro" en minúscula: el diagnóstico del
-- libro de stock inventaría triggers con `LIKE '%libro%'`.
CREATE TRIGGER "ProductoBase_precio_venta_version"
  AFTER INSERT OR UPDATE OF "precio_venta", "margen" ON "ProductoBase"
  FOR EACH ROW EXECUTE FUNCTION "libro_precio_base_registrar"();

CREATE TRIGGER "ProductoLocal_precio_venta_version"
  AFTER INSERT OR UPDATE OF "precio_venta", "margen" ON "ProductoLocal"
  FOR EACH ROW EXECUTE FUNCTION "libro_precio_ubicacion_registrar"();

-- La historia no se reescribe y no la escribe cualquiera: las mismas dos
-- funciones del libro de costos.
CREATE TRIGGER "PrecioVentaVersion_inmutable"
  BEFORE UPDATE OR DELETE ON "PrecioVentaVersion"
  FOR EACH ROW EXECUTE FUNCTION "libro_costo_inmutable"();

CREATE TRIGGER "PrecioVentaVersion_solo_su_captura"
  BEFORE INSERT ON "PrecioVentaVersion"
  FOR EACH ROW EXECUTE FUNCTION "libro_costo_solo_el_libro_escribe"();
