// lib/reportes-ventas/ventasPorMedioPago.js
//
// LAS VENTAS POR MEDIO DE PAGO, FRANJA, PERÍODO Y LOCAL (2026-12-12).
//
// Lo usan la ruta `app/api/reportes-ventas/medio-pago` —y por ella la
// herramienta del MCP `analizar_ventas_por_medio_pago`— y el script
// `scripts/informe-medio-pago.js`. Los dos llaman a `analizarVentasPorMedioPago`:
// el script no tiene una cuenta propia.
//
// ── DE DÓNDE SALE CADA CRITERIO ────────────────────────────────────────────
//
// La fuente de verdad es Reportes de ventas (`app/api/reportes-ventas/general`).
// Lo que se reusa tal cual, importado:
//
//   · el rango del día argentino: `getRangoArgentina`;
//   · el medio de una venta histórica sin filas de pago: `tendersParaAgregar`,
//     corrido en JS sobre cada combinación distinta de `formaPago` y `esFiado`
//     (son pocas) y pasado a la consulta como tabla;
//   · la forma de leer las horas: `minutosDeHora`.
//
// Lo que NO se puede importar, porque la regla es agrupar en la base y no
// traer ticket por ticket, y está escrito en SQL con la MISMA fórmula, línea
// por línea, que su original en JS:
//
//   · qué venta entra: `whereVentaComercial` — `anuladaEn` nulo y sin
//     `Transferencia` con su `ventaId` (venta interna). El candado
//     `ventasPorMedioPago.test.mjs` se pone rojo si esa pieza gana o pierde una
//     condición, para que esta copia no quede atrás sin que nadie se entere;
//   · cómo se reparte una venta entre sus productos: `repartirVenta` y
//     `recargoDeLaVenta` (descuento solo entre la mercadería, recargo y
//     comisión por lo que pesó cada línea, costo = precio de costo GUARDADO en
//     la línea × cantidad).
//
// Que la copia SQL diga lo mismo que el original lo prueba
// `scripts/pruebas-db/ventasPorMedioPago.mjs` contra el handler real del
// reporte: mismos totales de bruto, costo, comisión, neto y ganancia.
//
// ── EL PAGO MIXTO ──────────────────────────────────────────────────────────
//
// Cada venta se parte entre sus pagos por la proporción del monto de cada uno
// (`s`). El bruto, el costo, el neto y la ganancia van por esa proporción. La
// comisión va por la proporción de la comisión REAL de cada pago (`sc`): en un
// mixto efectivo + Mercado Pago la comisión es toda de Mercado Pago, que es
// como la cuenta el desglose por medio del reporte (`desglosarPorMedio`). Las
// dos proporciones suman 1 dentro de cada venta, así que cada importe partido
// suma exactamente el de la venta entera: los totales por medio cierran contra
// los totales sin separar por construcción, y `control` lo comprueba igual.
//
// La cantidad y el ticket no se parten: van enteros al pago de mayor monto (a
// igual monto, al primero que se registró).
//
// ── LO QUE NO SE SUMA ──────────────────────────────────────────────────────
//
// Una cantidad solo existe en la fila de un producto. Los totales que mezclan
// productos —por medio, franja, local y período— llevan importes y tickets,
// nunca unidades: 3 kg y 3 latas no son 6 de nada.
//
// ── SOLO LEE ───────────────────────────────────────────────────────────────
//
// Todas las consultas corren en una transacción READ ONLY (Postgres rechaza
// cualquier escritura adentro) y REPEATABLE READ: las cinco ven la misma foto,
// así que una venta que entra mientras tanto no descuadra el control.

import { Prisma } from "@prisma/client";
import { getRangoArgentina } from "@/lib/fechas/rangoArgentina";
import { tendersParaAgregar, MEDIO_LABEL } from "@/lib/pos-ventas/pagos";
import { minutosDeHora } from "@/lib/reportes-ventas/franjaHoraria";

/** La zona de los días, las semanas y las franjas. */
export const ZONA_ARGENTINA = "America/Argentina/Buenos_Aires";

export const AGRUPACIONES = Object.freeze(["dia", "semana", "mes"]);
export const ORDENES = Object.freeze(["cantidad", "facturacion", "ganancia"]);
/** Los días como los dice el negocio; el número es el ISODOW de Postgres. */
export const DIAS_SEMANA = Object.freeze({ lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6, domingo: 7 });

export const LIMITE_POR_DEFECTO = 20;
export const LIMITE_MAXIMO = 100;
export const FILAS_POR_PAGINA = 200;
export const MAX_DIAS = 400;
export const MAX_FRANJAS = 12;
export const MAX_PRODUCTOS_CON_PERDIDA = 50;
/** Lo que dice `tipoReal` cuando el pago no guardó si fue QR, débito o crédito. */
export const TIPO_NO_REGISTRADO = "no registrado";

const MINUTOS_DEL_DIA = 24 * 60;

// ═══════════════════════════════════════════════════════════════════════════
// LOS PARÁMETROS
// ═══════════════════════════════════════════════════════════════════════════

const lista = (v) => {
  if (v === undefined || v === null || v === "") return [];
  if (Array.isArray(v)) return v;
  return String(v).split(",").map((x) => x.trim()).filter(Boolean);
};
const sinTildes = (s) => String(s).trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const fechaValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const entero = (v) => (v === undefined || v === null || v === "" ? null : Number(v));

/**
 * Una franja "HH:MM-HH:MM" o `{desde, hasta}`. "00:00" o "24:00" como hasta es
 * el fin del día; un hasta menor que el desde cruza la medianoche.
 */
export function leerFranja(f) {
  let desde;
  let hasta;
  if (f && typeof f === "object") ({ desde, hasta } = f);
  else [desde, hasta] = String(f ?? "").split(/[-–]/).map((x) => x.trim());
  const d = minutosDeHora(desde);
  let h = minutosDeHora(hasta);
  if (d === null || h === null || d === MINUTOS_DEL_DIA) return { ok: false, error: `Franja inválida: "${desde ?? ""}–${hasta ?? ""}". Usá HH:MM.` };
  if (h === 0) h = MINUTOS_DEL_DIA;
  if (d === h) return { ok: false, error: `La franja ${desde}–${hasta} no puede empezar y terminar a la misma hora.` };
  return { ok: true, franja: { desde: d, hasta: h, cruza: h < d } };
}

/** Los minutos del día que cubre una franja, como intervalos sin cruzar la medianoche. */
const tramos = (f) => (f.cruza ? [[f.desde, MINUTOS_DEL_DIA], [0, f.hasta]] : [[f.desde, f.hasta]]);
const seTocan = (a, b) => tramos(a).some(([a1, a2]) => tramos(b).some(([b1, b2]) => a1 < b2 && b1 < a2));

/**
 * Cómo se comparan los nombres de un medio y de una modalidad: sin tildes, sin
 * mayúsculas y sin nada que no sea letra o número. "Mercado Pago" y
 * "mercadopago" son el mismo. `sqlComparable` hace lo mismo en la base.
 */
export const comparable = (s) => sinTildes(s).replace(/[^a-z0-9]/g, "");
const sqlComparable = (col) =>
  Prisma.sql`regexp_replace(lower(translate(${col}, 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun')), '[^a-z0-9]', '', 'g')`;

/** Lo que dice el medio de un pago de Mercado Pago que no guardó la modalidad. */
export const SIN_REGISTRAR = "sin registrar";

/**
 * Un filtro de medio: "Mercado Pago" (todas sus modalidades), "Mercado Pago ·
 * Crédito" o "mercadopago:credito" (solo esa), "Mercado Pago · sin registrar"
 * (las de ese medio sin modalidad). `modalidad`: undefined = todas, null = sin
 * modalidad, texto = esa.
 */
export function leerFiltroDeMedio(texto) {
  const crudo = String(texto ?? "");
  const corte = crudo.search(/[·:]/);
  const medio = comparable(corte < 0 ? crudo : crudo.slice(0, corte));
  if (!medio) return { ok: false, error: `Medio de pago inválido: "${crudo}".` };
  if (corte < 0) return { ok: true, filtro: { medio, modalidad: undefined } };
  const modalidad = comparable(crudo.slice(corte + 1));
  if (!modalidad) return { ok: false, error: `Falta la modalidad después del separador: "${crudo}".` };
  return { ok: true, filtro: { medio, modalidad: modalidad === comparable(SIN_REGISTRAR) ? null : modalidad } };
}

export const etiquetaMinuto =(m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
export const etiquetaFranja = (f) => `${etiquetaMinuto(f.desde)}–${etiquetaMinuto(f.hasta)}`;

/**
 * Lee y valida los parámetros. Acepta lo que manda la URL (listas separadas
 * por comas) o lo que pasa un script (listas de verdad).
 *
 * @returns {{ ok:true, parametros:object } | { ok:false, error:string }}
 */
export function leerParametros(fuente = {}) {
  const desde = String(fuente.fechaDesde ?? fuente.desde ?? "");
  const hasta = String(fuente.fechaHasta ?? fuente.hasta ?? "");
  if (!fechaValida(desde) || !fechaValida(hasta)) return { ok: false, error: "Indicá desde y hasta en AAAA-MM-DD." };
  if (hasta < desde) return { ok: false, error: "La fecha hasta es anterior a la fecha desde." };
  const dias = (Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000 + 1;
  if (dias > MAX_DIAS) return { ok: false, error: `El rango puede tener hasta ${MAX_DIAS} días.` };

  const agrupacion = String(fuente.agrupacion || "semana");
  if (!AGRUPACIONES.includes(agrupacion)) return { ok: false, error: `agrupacion: ${AGRUPACIONES.join(", ")}.` };
  const inicioSemana = DIAS_SEMANA[sinTildes(fuente.inicioSemana || "lunes")];
  if (!inicioSemana) return { ok: false, error: `inicioSemana: ${Object.keys(DIAS_SEMANA).join(", ")}.` };

  const diasSemana = [];
  for (const d of lista(fuente.diasSemana)) {
    const n = DIAS_SEMANA[sinTildes(d)];
    if (!n) return { ok: false, error: `Día de la semana desconocido: "${d}".` };
    if (!diasSemana.includes(n)) diasSemana.push(n);
  }

  const franjas = [];
  const pedidas = lista(fuente.franjas);
  if (pedidas.length > MAX_FRANJAS) return { ok: false, error: `Hasta ${MAX_FRANJAS} franjas.` };
  for (const f of pedidas) {
    const r = leerFranja(f);
    if (!r.ok) return r;
    const choca = franjas.find((o) => seTocan(o, r.franja));
    if (choca) return { ok: false, error: `Las franjas ${etiquetaFranja(choca)} y ${etiquetaFranja(r.franja)} se pisan: una venta contaría dos veces.` };
    franjas.push(r.franja);
  }

  const mediosPago = [];
  for (const m of lista(fuente.mediosPago)) {
    const f = leerFiltroDeMedio(m);
    if (!f.ok) return f;
    if (!mediosPago.some((o) => o.medio === f.filtro.medio && o.modalidad === f.filtro.modalidad)) mediosPago.push(f.filtro);
  }

  const productoId = entero(fuente.productoId);
  const categoriaId = entero(fuente.categoriaId);
  for (const [n, v] of [["productoId", productoId], ["categoriaId", categoriaId]]) {
    if (v !== null && (!Number.isInteger(v) || v <= 0)) return { ok: false, error: `${n} inválido.` };
  }

  const orden = String(fuente.orden || "cantidad");
  if (!ORDENES.includes(orden)) return { ok: false, error: `orden: ${ORDENES.join(", ")}.` };
  const limite = entero(fuente.limite) ?? LIMITE_POR_DEFECTO;
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_MAXIMO) return { ok: false, error: `limite: de 1 a ${LIMITE_MAXIMO}.` };
  const pagina = entero(fuente.pagina ?? fuente.page) ?? 1;
  if (!Number.isInteger(pagina) || pagina < 1) return { ok: false, error: "pagina: desde 1." };

  return {
    ok: true,
    parametros: { desde, hasta, agrupacion, inicioSemana, diasSemana, franjas, mediosPago, productoId, categoriaId, orden, limite, pagina },
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// LA CONSULTA
// ═══════════════════════════════════════════════════════════════════════════

/** Un instante como lo guarda `Venta.fecha`: TIMESTAMP sin zona, en UTC. */
const utcSinZona = (d) => d.toISOString().replace("Z", "");

function sqlPeriodo(p) {
  if (p.agrupacion === "dia") return Prisma.sql`dia`;
  if (p.agrupacion === "mes") return Prisma.sql`date_trunc('month', dia)::date`;
  return Prisma.sql`(dia - ((dow - ${p.inicioSemana}::int + 7) % 7))`;
}

function sqlFranja(p) {
  if (!p.franjas.length) return Prisma.sql`0`;
  const casos = p.franjas.map((f, i) =>
    f.cruza
      ? Prisma.sql`WHEN minuto >= ${f.desde}::int OR minuto < ${f.hasta}::int THEN ${i}::int`
      : Prisma.sql`WHEN minuto >= ${f.desde}::int AND minuto < ${f.hasta}::int THEN ${i}::int`
  );
  return Prisma.sql`CASE ${Prisma.join(casos, " ")} END`;
}

/**
 * Las CTE comunes: las ventas que entran (`vf`), sus pagos con su proporción
 * (`tw`), cada venta partida entre sus pagos (`vt`) y cada línea partida entre
 * los pagos de su venta (`lt`).
 */
function sqlBase(p, { localIds, mapaLegado }) {
  const { fechaInicio, fechaFin } = getRangoArgentina(p.desde, p.hasta);
  const filtroDias = p.diasSemana.length ? Prisma.sql`dow = ANY(${p.diasSemana}::int[])` : Prisma.sql`TRUE`;
  const filtroMedio = p.mediosPago.length
    ? Prisma.sql`(${Prisma.join(
        p.mediosPago.map((f) => {
          const medio = Prisma.sql`${sqlComparable(Prisma.sql`tw.medio_nombre`)} = ${f.medio}`;
          if (f.modalidad === undefined) return medio;
          if (f.modalidad === null) return Prisma.sql`(${medio} AND tw.modalidad IS NULL)`;
          return Prisma.sql`(${medio} AND ${sqlComparable(Prisma.sql`tw.modalidad`)} = ${f.modalidad})`;
        }),
        " OR "
      )})`
    : Prisma.sql`TRUE`;
  const tipos = Object.keys(MEDIO_LABEL);
  const etiquetas = tipos.map((t) => MEDIO_LABEL[t]);
  const filtroProducto = p.productoId ? Prisma.sql`lr.producto_id = ${p.productoId}::int` : Prisma.sql`TRUE`;
  const filtroCategoria = p.categoriaId
    ? Prisma.sql`EXISTS (SELECT 1 FROM "ProductoBase" pbf WHERE pbf.id = lr.producto_id AND pbf.categoria_id = ${p.categoriaId}::int)`
    : Prisma.sql`TRUE`;
  const crudos = mapaLegado.map((m) => m.formaPago);
  const fiados = mapaLegado.map((m) => m.esFiado);
  const medios = mapaLegado.map((m) => m.medio);

  return Prisma.sql`
    WITH v0 AS (
      -- Qué venta entra: la de whereVentasDelPeriodo → whereVentaComercial.
      SELECT v.id, v."localId" AS local_id, v.total, v.subtotal, v.descuento,
             v."comisionBancaria" AS comision_v, v."netoRecibido" AS neto_v, v."costoTotal" AS costo_v,
             v."gananciaNeta" AS ganancia_v, v."esFiado" AS es_fiado, v."formaPago" AS forma_pago,
             v.corregida, v."recargoPagoImporte" AS recargo_imp,
             ((v.fecha AT TIME ZONE 'UTC') AT TIME ZONE ${ZONA_ARGENTINA}) AS ts
      FROM "Venta" v
      WHERE v."localId" = ANY(${localIds}::int[])
        AND v.fecha >= ${utcSinZona(fechaInicio)}::timestamp
        AND v.fecha <= ${utcSinZona(fechaFin)}::timestamp
        AND v."anuladaEn" IS NULL
        AND NOT EXISTS (SELECT 1 FROM "Transferencia" tr WHERE tr."ventaId" = v.id)
    ),
    v1 AS (
      SELECT v0.*, ts::date AS dia,
             (EXTRACT(HOUR FROM ts) * 60 + EXTRACT(MINUTE FROM ts))::int AS minuto,
             EXTRACT(ISODOW FROM ts)::int AS dow
      FROM v0
    ),
    v2 AS (
      SELECT v1.*, ${sqlPeriodo(p)} AS periodo, ${sqlFranja(p)} AS franja FROM v1 WHERE ${filtroDias}
    ),
    vf AS (SELECT * FROM v2 WHERE franja IS NOT NULL),
    et AS (
      -- El nombre del tipo contable (MEDIO_LABEL), para el pago que no congeló el de su medio.
      SELECT * FROM UNNEST(${tipos}::text[], ${etiquetas}::text[]) AS et(tipo, etiqueta)
    ),
    pg0 AS (
      -- Los pagos, como tendersParaAgregar: las filas de VentaPago, o uno solo
      -- con el total para la venta histórica que no las tiene. \`medio\` es el
      -- tipo contable; con modalidad, el DE LA MODALIDAD (un Mercado Pago ·
      -- Débito guarda DEBITO): el medio que cobró es \`medioNombre\`.
      SELECT p."ventaId" AS venta_id, p.id AS pid, p.medio::text AS medio, p.monto, p.comision,
             NULLIF(BTRIM(p."medioNombre"), '') AS medio_guardado,
             NULLIF(BTRIM(p."modalidadNombre"), '') AS modalidad
      FROM "VentaPago" p JOIN vf ON vf.id = p."ventaId"
      UNION ALL
      SELECT vf.id, 0, COALESCE(m.medio, 'EFECTIVO'), vf.total, vf.comision_v, NULL, NULL
      FROM vf
      LEFT JOIN UNNEST(${crudos}::text[], ${fiados}::bool[], ${medios}::text[]) AS m(crudo, fiado, medio)
        ON m.crudo = vf.forma_pago AND m.fiado = vf.es_fiado
      WHERE NOT EXISTS (SELECT 1 FROM "VentaPago" p2 WHERE p2."ventaId" = vf.id)
    ),
    pg AS (
      SELECT pg0.*, COALESCE(pg0.medio_guardado, et.etiqueta, pg0.medio) AS medio_nombre
      FROM pg0 LEFT JOIN et ON et.tipo = pg0.medio
    ),
    tw AS (
      SELECT pg.*,
        CASE WHEN SUM(monto) OVER w > 0 THEN monto / SUM(monto) OVER w ELSE 1.0 / COUNT(*) OVER w END AS s,
        CASE WHEN SUM(comision) OVER w <> 0 THEN comision / SUM(comision) OVER w
             WHEN SUM(monto) OVER w > 0 THEN monto / SUM(monto) OVER w
             ELSE 1.0 / COUNT(*) OVER w END AS sc,
        ROW_NUMBER() OVER (PARTITION BY venta_id ORDER BY monto DESC, pid) = 1 AS principal
      FROM pg WINDOW w AS (PARTITION BY venta_id)
    ),
    vt AS (
      -- La venta entera, partida entre sus pagos. Suma exacta: Σs = Σsc = 1.
      SELECT vf.local_id, vf.periodo, vf.franja, tw.medio, tw.medio_nombre, tw.modalidad,
             vf.total * tw.s AS bruto,
             vf.costo_v * tw.s AS costo,
             vf.comision_v * tw.sc AS comision,
             vf.neto_v * tw.s - (vf.comision_v * tw.sc - vf.comision_v * tw.s) AS neto,
             vf.ganancia_v * tw.s - (vf.comision_v * tw.sc - vf.comision_v * tw.s) AS ganancia,
             CASE WHEN tw.principal THEN vf.id END AS venta_ticket
      FROM tw JOIN vf ON vf.id = tw.venta_id
      WHERE ${filtroMedio}
    ),
    d0 AS (
      SELECT d."ventaId" AS venta_id, d."productoBaseId" AS producto_id, d.cantidad, d.subtotal,
             d."precioCosto" AS precio_costo, d."esServicio" AS es_servicio,
             SUM(d.subtotal) OVER w AS peso_total,
             SUM(CASE WHEN d."esServicio" THEN 0 ELSE d.subtotal END) OVER w AS peso_merc
      FROM "VentaDetalle" d JOIN vf ON vf.id = d."ventaId"
      WINDOW w AS (PARTITION BY d."ventaId")
    ),
    lr AS (
      -- repartirVenta + recargoDeLaVenta, la misma cuenta línea por línea.
      SELECT d0.venta_id, d0.producto_id, d0.cantidad,
             d0.precio_costo * d0.cantidad AS costo_l,
             vf.comision_v * (CASE WHEN d0.peso_total > 0 THEN d0.subtotal / d0.peso_total ELSE 0 END) AS comision_l,
             d0.subtotal
               - (CASE WHEN d0.peso_merc > 0 THEN (CASE WHEN d0.es_servicio THEN 0 ELSE vf.descuento * d0.subtotal / d0.peso_merc END)
                       WHEN d0.peso_total > 0 THEN vf.descuento * d0.subtotal / d0.peso_total
                       ELSE 0 END)
               + (CASE WHEN vf.corregida THEN GREATEST(ROUND(vf.total - vf.subtotal + vf.descuento, 2), 0)
                       ELSE COALESCE(vf.recargo_imp, 0) END)
                 * (CASE WHEN d0.peso_total > 0 THEN d0.subtotal / d0.peso_total ELSE 0 END) AS cobrado
      FROM d0 JOIN vf ON vf.id = d0.venta_id
    ),
    lt AS (
      -- Cada línea partida entre los pagos de su venta.
      SELECT vf.local_id, vf.periodo, vf.franja, tw.medio, tw.medio_nombre, tw.modalidad, lr.producto_id,
             lr.cobrado * tw.s AS bruto,
             lr.costo_l * tw.s AS costo,
             lr.comision_l * tw.sc AS comision,
             lr.cobrado * tw.s - lr.comision_l * tw.sc AS neto,
             lr.cobrado * tw.s - lr.comision_l * tw.sc - lr.costo_l * tw.s AS ganancia,
             CASE WHEN tw.principal THEN lr.cantidad ELSE 0 END AS cantidad,
             CASE WHEN tw.principal THEN lr.venta_id END AS venta_ticket
      FROM lr JOIN vf ON vf.id = lr.venta_id JOIN tw ON tw.venta_id = lr.venta_id
      WHERE ${filtroMedio} AND ${filtroProducto} AND ${filtroCategoria}
    )`;
}

const METRICA_ORDEN = {
  cantidad: Prisma.sql`cantidad`,
  facturacion: Prisma.sql`bruto`,
  ganancia: Prisma.sql`ganancia`,
};

/** Las consultas. Cada una agrupa en la base y devuelve pocas filas. */
export function consultasDelAnalisis(p, ctx) {
  const base = sqlBase(p, ctx);
  // Con un filtro de producto o categoría la venta entera no sirve: los
  // totales salen de las líneas que cumplen el filtro.
  const fuente = p.productoId || p.categoriaId ? Prisma.sql`lt` : Prisma.sql`vt`;
  const offset = (p.pagina - 1) * FILAS_POR_PAGINA;
  return {
    filas: Prisma.sql`${base},
      prod AS (
        SELECT local_id, periodo, franja, medio, medio_nombre, modalidad, producto_id,
               SUM(cantidad) AS cantidad, COUNT(DISTINCT venta_ticket) AS tickets,
               SUM(bruto) AS bruto, SUM(costo) AS costo, SUM(comision) AS comision,
               SUM(neto) AS neto, SUM(ganancia) AS ganancia
        FROM lt GROUP BY local_id, periodo, franja, medio, medio_nombre, modalidad, producto_id
      ),
      rk AS (
        SELECT prod.*, ROW_NUMBER() OVER (
          PARTITION BY local_id, periodo, franja, medio, medio_nombre, modalidad
          ORDER BY ${METRICA_ORDEN[p.orden]} DESC, producto_id) AS puesto
        FROM prod
      )
      SELECT rk.*, pb.nombre, pb.unidad_medida::text AS unidad, c.nombre AS categoria, COUNT(*) OVER () AS total_filas
      FROM rk
      JOIN "ProductoBase" pb ON pb.id = rk.producto_id
      LEFT JOIN "Categoria" c ON c.id = pb.categoria_id
      WHERE puesto <= ${p.limite}::int
      ORDER BY local_id, periodo, franja, medio_nombre, modalidad NULLS FIRST, medio, puesto
      LIMIT ${FILAS_POR_PAGINA}::int OFFSET ${offset}::int`,
    combinaciones: Prisma.sql`${base}
      SELECT local_id, periodo, franja, medio, medio_nombre, modalidad,
             COUNT(DISTINCT venta_ticket) AS tickets,
             SUM(bruto) AS bruto, SUM(costo) AS costo, SUM(comision) AS comision,
             SUM(neto) AS neto, SUM(ganancia) AS ganancia
      FROM ${fuente}
      GROUP BY local_id, periodo, franja, medio, medio_nombre, modalidad`,
    sinSeparar: Prisma.sql`${base}
      SELECT COUNT(*) AS tickets, COALESCE(SUM(total), 0) AS bruto, COALESCE(SUM(costo_v), 0) AS costo,
             COALESCE(SUM(comision_v), 0) AS comision, COALESCE(SUM(neto_v), 0) AS neto,
             COALESCE(SUM(ganancia_v), 0) AS ganancia
      FROM vf`,
    conPerdida: Prisma.sql`${base},
      porProducto AS (
        SELECT local_id, producto_id, SUM(cantidad) AS cantidad, COUNT(DISTINCT venta_ticket) AS tickets,
               SUM(bruto) AS bruto, SUM(costo) AS costo, SUM(comision) AS comision,
               SUM(neto) AS neto, SUM(ganancia) AS ganancia
        FROM lt GROUP BY local_id, producto_id
      )
      SELECT pp.*, pb.nombre, pb.unidad_medida::text AS unidad, c.nombre AS categoria
      FROM porProducto pp
      JOIN "ProductoBase" pb ON pb.id = pp.producto_id
      LEFT JOIN "Categoria" c ON c.id = pb.categoria_id
      WHERE ROUND(pp.ganancia, 2) < 0
      ORDER BY pp.ganancia ASC, pp.producto_id
      LIMIT ${MAX_PRODUCTOS_CON_PERDIDA}::int`,
  };
}

/**
 * El medio de cada venta histórica sin filas de pago, decidido por
 * `tendersParaAgregar` —la pieza del reporte— y no por una copia en SQL.
 */
export async function mapaDeMediosLegado(db, p, localIds) {
  const { fechaInicio, fechaFin } = getRangoArgentina(p.desde, p.hasta);
  const distintos = await db.$queryRaw`
    SELECT DISTINCT v."formaPago" AS "formaPago", v."esFiado" AS "esFiado"
    FROM "Venta" v
    WHERE v."localId" = ANY(${localIds}::int[])
      AND v.fecha >= ${utcSinZona(fechaInicio)}::timestamp
      AND v.fecha <= ${utcSinZona(fechaFin)}::timestamp
      AND NOT EXISTS (SELECT 1 FROM "VentaPago" p WHERE p."ventaId" = v.id)`;
  return distintos.map((d) => ({
    formaPago: d.formaPago,
    esFiado: d.esFiado === true,
    medio: tendersParaAgregar({ formaPago: d.formaPago, esFiado: d.esFiado, pagos: [] })[0].medio,
  }));
}

// ═══════════════════════════════════════════════════════════════════════════
// LOS NÚMEROS
// ═══════════════════════════════════════════════════════════════════════════

const IMPORTES = Object.freeze(["bruto", "costo", "comision", "neto", "ganancia"]);
const NOMBRE_IMPORTE = Object.freeze({ bruto: "importeBruto", costo: "costo", comision: "comisiones", neto: "netoRecibido", ganancia: "gananciaNeta" });

const D = (v) => new Prisma.Decimal(v ?? 0);
const centavos = (v) => D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
const num = (v) => Number(centavos(v).toFixed(2));
const pct = (parte, total) => (D(total).isZero() ? null : Number(D(parte).div(total).mul(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2)));

/**
 * Reparte un total redondeado a centavos entre partes sin redondear, por el
 * mayor resto: cada parte queda a menos de un centavo de su valor y la suma de
 * las partes es EXACTAMENTE el total redondeado. Es lo que hace que una tabla
 * por medio sume, peso por peso, lo mismo que el total sin separar.
 */
export function repartirCentavos(partes) {
  const total = partes.reduce((a, v) => a.add(D(v)), D(0));
  const objetivo = centavos(total).mul(100);
  const base = partes.map((v) => D(v).mul(100).floor());
  let faltan = objetivo.sub(base.reduce((a, v) => a.add(v), D(0))).toNumber();
  const orden = partes
    .map((v, i) => ({ i, resto: D(v).mul(100).sub(base[i]) }))
    .sort((a, b) => b.resto.comparedTo(a.resto) || a.i - b.i);
  const res = base.map((v) => v);
  for (let k = 0; faltan > 0 && k < orden.length; k += 1, faltan -= 1) res[orden[k].i] = res[orden[k].i].add(1);
  for (let k = orden.length - 1; faltan < 0 && k >= 0; k -= 1, faltan += 1) res[orden[k].i] = res[orden[k].i].sub(1);
  return res.map((v) => Number(v.div(100).toFixed(2)));
}

/** Agrupa las combinaciones por una clave y reparte los centavos de cada importe. */
function agrupar(combinaciones, clave, describir) {
  const grupos = new Map();
  for (const c of combinaciones) {
    const k = clave(c);
    if (!grupos.has(k)) grupos.set(k, { muestra: c, tickets: 0, ...Object.fromEntries(IMPORTES.map((i) => [i, D(0)])) });
    const g = grupos.get(k);
    g.tickets += Number(c.tickets);
    for (const i of IMPORTES) g[i] = g[i].add(D(c[i]));
  }
  const lista = [...grupos.values()];
  const repartidos = Object.fromEntries(IMPORTES.map((i) => [i, repartirCentavos(lista.map((g) => g[i]))]));
  const brutoTotal = lista.reduce((a, g) => a.add(g.bruto), D(0));
  return lista.map((g, n) => ({
    ...describir(g.muestra),
    tickets: g.tickets,
    ...Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], repartidos[i][n]])),
    rentabilidadPct: pct(g.ganancia, g.bruto),
    ticketPromedio: g.tickets > 0 ? num(g.bruto.div(g.tickets)) : null,
    participacionPct: pct(g.bruto, brutoTotal),
  }));
}

const isoDia = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const masDias = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
function finDelPeriodo(inicio, agrupacion) {
  if (agrupacion === "dia") return inicio;
  if (agrupacion === "semana") return masDias(inicio, 6);
  const [y, m] = inicio.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/**
 * Los días que un período cubre DE VERDAD: la semana o el mes entero, cortado
 * al rango pedido. Pedir del 12/10 al 12/12 no puede devolver una última
 * semana "hasta el 13/12", que es un día que no se consultó.
 */
export function periodoRecortado(inicio, agrupacion, desde, hasta) {
  const fin = finDelPeriodo(inicio, agrupacion);
  return { desde: inicio < desde ? desde : inicio, hasta: fin > hasta ? hasta : fin };
}

/** `tipoReal`: la modalidad guardada en el pago, o lo que el medio ya dice. */
export function tipoRealDelPago(medio, modalidad) {
  if (modalidad) return modalidad;
  if (medio === "MERCADOPAGO") return TIPO_NO_REGISTRADO;
  return String(medio).toLowerCase();
}

/**
 * El medio de una fila: el que cobró más la modalidad, si se guardó.
 * "Mercado Pago · Débito o QR", "Mercado Pago · sin registrar", "Efectivo".
 * `tipoContable` es el que agrupa Reportes de ventas (`desglosarPorMedio`).
 */
export function medioDeLaFila({ medioNombre, tipo, modalidad }) {
  const sinRegistrar = !modalidad && tipo === "MERCADOPAGO";
  return {
    medio: modalidad ? `${medioNombre} · ${modalidad}` : sinRegistrar ? `${medioNombre} · ${SIN_REGISTRAR}` : medioNombre,
    medioCobro: medioNombre,
    modalidad: modalidad || null,
    tipoModalidad: modalidad ? tipo : null,
    tipoContable: String(tipo).toLowerCase(),
    tipoReal: tipoRealDelPago(tipo, modalidad),
  };
}

/**
 * EL ANÁLISIS. `db` es un cliente de Prisma; `localIds`, las ubicaciones ya
 * autorizadas por quien llama (la ruta o el script).
 */
export async function analizarVentasPorMedioPago(db, { localIds, parametros: p }) {
  const ids = [...new Set(localIds.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
  const mapaLegado = await mapaDeMediosLegado(db, p, ids);
  const q = consultasDelAnalisis(p, { localIds: ids, mapaLegado });
  const [, , filas, combinaciones, [sinSeparar], conPerdida] = await db.$transaction([
    db.$executeRaw`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`,
    // Sin JIT: el planificador estima millones de filas en el cruce de pagos
    // con ventas (son tantas como pagos) y compila. Medido con EXPLAIN ANALYZE
    // sobre 23.000 ventas de un local: 845 ms de JIT en 1.203 de consulta.
    // `SET LOCAL` vale solo dentro de esta transacción.
    db.$executeRaw`SET LOCAL jit = off`,
    db.$queryRaw(q.filas),
    db.$queryRaw(q.combinaciones),
    db.$queryRaw(q.sinSeparar),
    db.$queryRaw(q.conPerdida),
  ]);
  const locales = await db.local.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true }, orderBy: { id: "asc" } });
  const nombreLocal = new Map(locales.map((l) => [l.id, l.nombre]));
  const franjas = p.franjas.length ? p.franjas : [{ desde: 0, hasta: MINUTOS_DEL_DIA, cruza: false }];

  const medioDe = (c) => medioDeLaFila({ medioNombre: c.medio_nombre, tipo: String(c.medio), modalidad: c.modalidad });
  const claveMedio = (c) => `${c.medio_nombre}|${c.modalidad ?? ""}|${c.medio}`;
  const periodoDe = (c) => ({ periodo: periodoRecortado(isoDia(c.periodo), p.agrupacion, p.desde, p.hasta) });
  const franjaDe = (c) => ({ franja: etiquetaFranja(franjas[Number(c.franja)]) });
  const localDe = (c) => ({ localId: Number(c.local_id), local: nombreLocal.get(Number(c.local_id)) ?? null });

  const [totales] = agrupar(combinaciones.length ? combinaciones : [{ tickets: 0 }], () => "todo", () => ({}));
  delete totales.participacionPct;

  const porPeriodo = agrupar(combinaciones, (c) => isoDia(c.periodo), periodoDe).sort((a, b) => a.periodo.desde.localeCompare(b.periodo.desde));
  porPeriodo.forEach((x, i) => {
    const antes = porPeriodo[i - 1];
    x.variacionBrutoPct = antes && antes.importeBruto ? Number((((x.importeBruto - antes.importeBruto) / antes.importeBruto) * 100).toFixed(2)) : null;
    x.variacionGananciaPct = antes && antes.gananciaNeta ? Number((((x.gananciaNeta - antes.gananciaNeta) / Math.abs(antes.gananciaNeta)) * 100).toFixed(2)) : null;
  });

  const porMedio = agrupar(combinaciones, claveMedio, medioDe).sort((a, b) => b.importeBruto - a.importeBruto);

  // El medio con todas sus modalidades juntas. Se SUMA de las filas de
  // porMedio, ya repartidas al centavo, y no se reparte de nuevo: así las
  // modalidades de un medio dan exactamente su total.
  const porMedioCobro = [];
  for (const m of porMedio) {
    let g = porMedioCobro.find((x) => x.medioCobro === m.medioCobro);
    if (!g) {
      g = { medioCobro: m.medioCobro, modalidades: [], tickets: 0, ...Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], D(0)])) };
      porMedioCobro.push(g);
    }
    g.modalidades.push(m.medio);
    g.tickets += m.tickets;
    for (const i of IMPORTES) g[NOMBRE_IMPORTE[i]] = g[NOMBRE_IMPORTE[i]].add(D(m[NOMBRE_IMPORTE[i]]));
  }
  const brutoDeTodos = porMedioCobro.reduce((a, g) => a.add(g.importeBruto), D(0));
  for (const g of porMedioCobro) {
    g.rentabilidadPct = pct(g.gananciaNeta, g.importeBruto);
    g.ticketPromedio = g.tickets > 0 ? num(g.importeBruto.div(g.tickets)) : null;
    g.participacionPct = pct(g.importeBruto, brutoDeTodos);
    for (const i of IMPORTES) g[NOMBRE_IMPORTE[i]] = num(g[NOMBRE_IMPORTE[i]]);
  }

  // El candado de cierre: por medio contra sin separar, peso por peso. Solo
  // tiene sentido si no se filtró por medio ni por producto: sin separar es la
  // venta entera.
  const comparable = !p.mediosPago.length && !p.productoId && !p.categoriaId;
  const sumaPorMedio = Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], Number(porMedio.reduce((a, m) => a.add(D(m[NOMBRE_IMPORTE[i]])), D(0)).toFixed(2))]));
  sumaPorMedio.tickets = porMedio.reduce((a, m) => a + m.tickets, 0);
  const sinSepararN = { tickets: Number(sinSeparar.tickets), ...Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], num(sinSeparar[i])])) };
  const diferencias = Object.fromEntries(Object.keys(sinSepararN).map((k) => [k, Number((sumaPorMedio[k] - sinSepararN[k]).toFixed(2))]));

  return {
    ok: true,
    parametros: {
      desde: p.desde,
      hasta: p.hasta,
      agrupacion: p.agrupacion,
      inicioSemana: Object.keys(DIAS_SEMANA).find((k) => DIAS_SEMANA[k] === p.inicioSemana),
      diasSemana: p.diasSemana.map((n) => Object.keys(DIAS_SEMANA).find((k) => DIAS_SEMANA[k] === n)),
      franjas: franjas.map(etiquetaFranja),
      mediosPago: p.mediosPago.map((f) => (f.modalidad === undefined ? f.medio : `${f.medio} · ${f.modalidad ?? SIN_REGISTRAR}`)),
      productoId: p.productoId,
      categoriaId: p.categoriaId,
      orden: p.orden,
      limite: p.limite,
      zonaHoraria: ZONA_ARGENTINA,
    },
    locales,
    totales,
    porMedio,
    porMedioCobro,
    porFranja: agrupar(combinaciones, (c) => Number(c.franja), franjaDe).sort((a, b) => a.franja.localeCompare(b.franja)),
    // Medio (con su modalidad) × franja, la participación sobre el total.
    porMedioYFranja: agrupar(combinaciones, (c) => `${claveMedio(c)}|${c.franja}`, (c) => ({ ...medioDe(c), ...franjaDe(c) })).sort(
      (a, b) => a.franja.localeCompare(b.franja) || b.importeBruto - a.importeBruto
    ),
    porLocal: agrupar(combinaciones, (c) => Number(c.local_id), localDe).sort((a, b) => a.localId - b.localId),
    porPeriodo,
    control: comparable
      ? { aplica: true, sinSeparar: sinSepararN, sumaPorMedio, diferencias, cierra: Object.values(diferencias).every((d) => d === 0) }
      : { aplica: false, motivo: "Con filtro de medio, producto o categoría los totales no se comparan con la venta entera." },
    productosConPerdida: conPerdida.map((r) => ({
      productoId: Number(r.producto_id),
      nombre: r.nombre,
      categoria: r.categoria ?? null,
      unidad: r.unidad,
      ...localDe(r),
      cantidad: Number(r.cantidad),
      tickets: Number(r.tickets),
      ...Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], num(r[i])])),
      rentabilidadPct: pct(r.ganancia, r.bruto),
    })),
    filas: filas.map((r) => ({
      productoId: Number(r.producto_id),
      nombre: r.nombre,
      categoria: r.categoria ?? null,
      unidad: r.unidad,
      cantidad: Number(r.cantidad),
      tickets: Number(r.tickets),
      ...Object.fromEntries(IMPORTES.map((i) => [NOMBRE_IMPORTE[i], num(r[i])])),
      rentabilidadPct: pct(r.ganancia, r.bruto),
      ...medioDe(r),
      ...franjaDe(r),
      ...localDe(r),
      ...periodoDe(r),
      puesto: Number(r.puesto),
    })),
    paginacion: {
      pagina: p.pagina,
      filasPorPagina: FILAS_POR_PAGINA,
      totalFilas: filas.length ? Number(filas[0].total_filas) : 0,
      totalPaginas: filas.length ? Math.ceil(Number(filas[0].total_filas) / FILAS_POR_PAGINA) : 0,
    },
    notas: [
      `El medio es el que cobró más la modalidad que guardó el pago (VentaPago.modalidadNombre; tipoModalidad, su tipo contable). "${SIN_REGISTRAR}" y tipoReal "${TIPO_NO_REGISTRADO}": el pago no guardó si fue QR, débito o crédito; no se infiere.`,
      "porMedioCobro junta las modalidades de cada medio: es la suma exacta de sus filas de porMedio.",
      "Las cantidades solo se dan por producto: los totales que mezclan productos llevan importes, no unidades.",
      "En un pago mixto los importes se reparten por la proporción de cada pago (la comisión, por la comisión real de cada uno); la cantidad y el ticket van enteros al pago de mayor monto.",
      "Costo: el guardado en cada venta al vender, nunca el costo actual del producto.",
    ],
  };
}
