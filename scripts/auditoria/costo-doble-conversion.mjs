// scripts/auditoria/costo-doble-conversion.mjs
//
// LOS RENGLONES DE VENTA QUE CONGELARON EL COSTO DIVIDIDO DOS VECES POR EL PACK.
//
// ── DE DÓNDE SALE ───────────────────────────────────────────────────────────
//
// Hasta el 2026-12-17, cuando la recepción de una transferencia de venta
// interna no coincidía con el remito, `lineasCorregidasDeProducto`
// (`lib/transferencias/correccionEconomica.js`) reescribía los renglones de la
// venta partiéndolos en bultos y sueltas, y sacaba el costo por unidad física
// dividiendo `precioCosto` por el factor del pack. Un renglón vendido en modo
// UNIDAD ya tenía el costo por unidad: quedaba dividido otra vez. Coca Cola
// 1,5 L de la venta 102166: $ 3.750 → $ 625 y $ 50.000 de ganancia que no
// existe. Aceite Cocinero x15 de la 105262: $ 3.766,67 → $ 251,11.
//
// El arreglo cierra el camino; LO QUE YA SE ESCRIBIÓ, se escribió. Este script
// lo busca. No lo corrige: la reparación es un plan aparte, escrito en
// `docs/incidents/` y sin ejecutar.
//
// ── EL MISMO CRITERIO QUE EL CHEQUEO costo_multiplicado_por_pack ───────────
//
// No hay una consulta propia. Se corre `ventasContraElLibro`, la misma función
// del detector (`lib/anomalias/detectoresCostos.js`), con el mismo contexto
// (`contextoDeAnomalias`) y los mismos umbrales por defecto: el costo que
// congeló el renglón, llevado a la unidad del stock (`precioCosto × cantidad ÷
// cantidadStock`), contra el costo del Libro de Costos ESE DÍA y el siguiente;
// se marca si difiere justo por el factor del pack. Después, de cada grupo
// marcado se bajan sus renglones con la misma cuenta, y el script COMPRUEBA que
// la suma de renglones dé lo que el detector contó. Si no da, lo dice.
//
// Por qué el número puede no coincidir con el del chequeo, y no es un error:
//   · El chequeo mira los últimos 7 días; esto, el período que se le pida
//     (por defecto, desde la primera venta).
//   · El chequeo cuenta solo las PENDIENTES (las que el costo de hoy todavía
//     reproduce); esto cuenta también las resueltas: un renglón mal congelado
//     sigue mal aunque el producto hoy esté bien.
//   · El detector también marca SALTOS DEL LIBRO (un costo de la ficha que
//     cambió por el factor de un día al otro). Eso no es de ventas y no entra.
//   · El motor solo valoriza los días que tiene en el Libro de Costos: lo que
//     queda antes de su alcance no se puede comparar, y se informa el alcance.
//
// ── QUÉ SE INFORMA DE CADA RENGLÓN ─────────────────────────────────────────
//
//   · el costo congelado y el del libro, por unidad de stock;
//   · `impacto`: (costo del libro − congelado) × cantidadStock, con signo. Es
//     cuánto está INFLADA la ganancia (positivo) o achicada (negativo). Es la
//     misma cuenta que el `impacto` de la anomalía;
//   · `costoCorrectoDelRenglon`: el del libro llevado a la escala del renglón
//     (por pack si se vendió por pack), que es lo que el plan de reparación
//     escribiría;
//   · si es venta INTERNA (tiene transferencia) o comercial, y si la venta pasó
//     por la corrección de recepción (`VentaCorreccion` RECEPCION_TRANSFERENCIA),
//     que es la firma de esta causa;
//   · `firmaExacta`: si el congelado es el costo del libro ÷ factor al centavo.
//
// ── SOLO LECTURA, Y SE PUEDE COMPROBAR ─────────────────────────────────────
//
// Cliente en nivel LECTURA y ninguna llamada que escriba: solo `findMany` y
// `$queryRaw` de SELECT. `scripts/auditoria/soloLectura.test.mjs` lo afirma
// leyendo el fuente (y por eso no hay transacción: ese candado prohíbe
// `$transaction` en las auditorías). Sin instantánea única, una venta que entre
// mientras corre puede hacer que un grupo del detector no coincida con los
// renglones bajados; el informe lo dice por ubicación en `coincide`.
//
// Uso:
//   DATABASE_URL=... node --import ./scripts/alias-loader.mjs \
//     scripts/auditoria/costo-doble-conversion.mjs [--desde AAAA-MM-DD] [--hasta AAAA-MM-DD] [--local N] [--json]

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";

const args = process.argv.slice(2);
const pide = (nombre) => {
  const i = args.indexOf(`--${nombre}`);
  return i > -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};
const COMO_JSON = args.includes("--json");
const LOCAL = Number(pide("local")) || null;
const DESDE = pide("desde");
const HASTA = pide("hasta");

const r2 = (n) => Math.round(Number(n) * 100) / 100;
const plata = (v) =>
  Number.isFinite(Number(v)) && v !== null
    ? Number(v).toLocaleString("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2 })
    : "—";

/** Suma `impacto` y cuenta renglones y ventas por una clave. */
function agrupar(renglones, clave) {
  const m = new Map();
  for (const x of renglones) {
    const k = clave(x);
    const g = m.get(k) ?? { clave: k, renglones: 0, ventas: new Set(), impacto: 0 };
    g.renglones += 1;
    g.ventas.add(x.ventaId);
    g.impacto += x.impacto;
    m.set(k, g);
  }
  return [...m.values()]
    .map((g) => ({ clave: g.clave, renglones: g.renglones, ventas: g.ventas.size, impacto: r2(g.impacto) }))
    .sort((a, b) => Math.abs(b.impacto) - Math.abs(a.impacto));
}

const resumenDe = (renglones) => ({
  renglones: renglones.length,
  ventas: new Set(renglones.map((x) => x.ventaId)).size,
  impacto: r2(renglones.reduce((a, x) => a + x.impacto, 0)),
});

async function main() {
  const db = await crearClientePrisma({ nivel: LECTURA });
  // La fábrica va primero de todo; lo que arrastra a Prisma, después.
  const { Prisma } = await import("@prisma/client");
  const { ventasContraElLibro } = await import("../../lib/anomalias/detectoresCostos.js");
  const { contextoDeAnomalias, hoyParaAnomalias } = await import("../../lib/anomalias/contexto.js");
  const { ubicacionesPorId } = await import("../../lib/anomalias/chequeos.js");
  const { UMBRALES } = await import("../../lib/anomalias/umbrales.js");
  const { TIPO_CORRECCION_RECEPCION } = await import("../../lib/transferencias/correccionEconomica.js");

  const resultado = await (async (tx) => {
      const hoy = await hoyParaAnomalias(tx);
      const [{ primera }] = await tx.$queryRaw`
        SELECT to_char(min("libro_stock_dia"(v."fecha")), 'YYYY-MM-DD') AS "primera" FROM "Venta" v`;
      const desde = DESDE ?? primera ?? hoy;
      const hasta = HASTA ?? hoy;
      const ids = LOCAL ? [LOCAL] : (await tx.local.findMany({ select: { id: true } })).map((l) => l.id);
      const ubicaciones = await ubicacionesPorId(tx, ids);
      const ctx = contextoDeAnomalias(tx, { ubicaciones, desde, hasta, hoy, umbrales: UMBRALES });

      const renglones = [];
      const porUbicacion = [];
      for (const u of ubicaciones) {
        const v = await ctx.motor(u);
        const marcados = (await ventasContraElLibro(ctx, u)).filter((x) => x.pack);
        const contadosPorElDetector = marcados.reduce((a, x) => a + Number(x.f.renglones), 0);
        let bajados = 0;
        for (const { f, pl, c, dia, registrado, pack } of marcados) {
          // Los renglones de ESE grupo del detector: misma ubicación, producto,
          // día del libro y costo por unidad de stock, con los mismos filtros.
          const filas = await tx.$queryRaw`
            SELECT d."id" AS "ventaDetalleId", v."id" AS "ventaId", v."numero",
                   to_char(v."fecha", 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "fecha",
                   d."nombre", d."cantidad"::text AS "cantidad", d."cantidadStock"::text AS "cantidadStock",
                   d."precio"::text AS "precio", d."precioCosto"::text AS "precioCosto",
                   d."subtotal"::text AS "subtotal", d."ganancia"::text AS "ganancia", d."tipoPrecioAplicado",
                   t."id" AS "transferenciaId", ld."nombre" AS "destino",
                   EXISTS (SELECT 1 FROM "VentaCorreccion" vc WHERE vc."ventaId" = v."id" AND vc."tipo" = ${TIPO_CORRECCION_RECEPCION}) AS "corregidaPorRecepcion"
            FROM "VentaDetalle" d
            JOIN "Venta" v ON v."id" = d."ventaId"
            LEFT JOIN "Transferencia" t ON t."ventaId" = v."id"
            LEFT JOIN "Local" ld ON ld."id" = t."destinoId"
            WHERE v."localId" = ${u.id} AND v."anuladaEn" IS NULL AND d."esServicio" = false
              AND d."productoLocalId" = ${pl} AND d."cantidad" > 0 AND d."precioCosto" > 0 AND d."cantidadStock" > 0
              AND to_char("libro_stock_dia"(v."fecha"), 'YYYY-MM-DD') = ${f.dia}
              AND round(d."precioCosto" * d."cantidad" / d."cantidadStock", 2) = ${new Prisma.Decimal(f.costoPorUnidad)}
            ORDER BY v."id", d."id"`;
          bajados += filas.length;
          for (const x of filas) {
            const cantidad = Number(x.cantidad);
            const cantidadStock = Number(x.cantidadStock);
            renglones.push({
              ubicacion: u.nombre,
              ubicacionId: u.id,
              fecha: x.fecha,
              dia: f.dia,
              ventaId: Number(x.ventaId),
              numero: Number(x.numero),
              ventaDetalleId: Number(x.ventaDetalleId),
              productoBaseId: c.productoBaseId,
              producto: c.identidad?.nombre ?? x.nombre,
              tipo: x.transferenciaId ? "interna" : "comercial",
              destino: x.destino ?? null,
              transferenciaId: x.transferenciaId ?? null,
              corregidaPorRecepcion: x.corregidaPorRecepcion === true,
              tipoPrecioAplicado: x.tipoPrecioAplicado,
              factorDelPack: pack,
              cantidad,
              cantidadStock,
              precio: Number(x.precio),
              precioCosto: Number(x.precioCosto),
              ganancia: Number(x.ganancia),
              costoPorUnidadCongelado: registrado,
              costoPorUnidadDelLibro: r2(dia.costo),
              costoCorrectoDelRenglon: r2((dia.costo * cantidadStock) / cantidad),
              firmaExacta: Math.abs(r2(dia.costo / pack) - registrado) <= 0.01,
              impacto: r2((dia.costo - registrado) * cantidadStock),
            });
          }
        }
        porUbicacion.push({
          ubicacion: u.nombre,
          alcance: { desde: v.alcance?.desdeValorizado ?? null, hasta: v.alcance?.hastaValorizado ?? null },
          productosMarcados: new Set(marcados.map((x) => x.pl)).size,
          renglonesDelDetector: contadosPorElDetector,
          renglonesBajados: bajados,
          coincide: contadosPorElDetector === bajados,
        });
      }
      return { periodo: { desde, hasta, hoy }, porUbicacion, renglones };
  })(db);
  await db.$disconnect();

  const { renglones } = resultado;
  const internos = renglones.filter((x) => x.tipo === "interna");
  const comerciales = renglones.filter((x) => x.tipo === "comercial");
  const informe = {
    periodo: resultado.periodo,
    porUbicacion: resultado.porUbicacion,
    total: resumenDe(renglones),
    interna: resumenDe(internos),
    comercial: resumenDe(comerciales),
    conLaFirmaDeLaCausa: resumenDe(renglones.filter((x) => x.tipo === "interna" && x.corregidaPorRecepcion && x.firmaExacta)),
    porFecha: { interna: agrupar(internos, (x) => x.dia), comercial: agrupar(comerciales, (x) => x.dia) },
    porProducto: { interna: agrupar(internos, (x) => `${x.productoBaseId} · ${x.producto}`), comercial: agrupar(comerciales, (x) => `${x.productoBaseId} · ${x.producto}`) },
    porLocal: {
      interna: agrupar(internos, (x) => `${x.ubicacion} → ${x.destino ?? "?"}`),
      comercial: agrupar(comerciales, (x) => x.ubicacion),
    },
    porVenta: agrupar(renglones, (x) => `${x.tipo} · venta ${x.ventaId} (#${x.numero}) · ${x.ubicacion}${x.destino ? ` → ${x.destino}` : ""}`),
    renglones,
  };

  if (COMO_JSON) {
    console.log(JSON.stringify(informe, null, 2));
    return;
  }
  imprimir(informe);
}

function imprimir(i) {
  const linea = (g) => `  ${g.clave}: ${g.renglones} renglones, ${g.ventas} ventas, ganancia inflada ${plata(g.impacto)}`;
  console.log("");
  console.log("COSTO CONGELADO DIVIDIDO POR EL PACK (costo_multiplicado_por_pack en ventas)");
  console.log("=".repeat(72));
  console.log(`Período: ${i.periodo.desde} a ${i.periodo.hasta} (hoy ${i.periodo.hoy})`);
  console.log("");
  console.log("Por ubicación (alcance del Libro de Costos y control contra el detector):");
  for (const u of i.porUbicacion) {
    console.log(
      `  ${u.ubicacion}: libro ${u.alcance.desde ?? "—"} a ${u.alcance.hasta ?? "—"} · ${u.productosMarcados} productos · ` +
        `${u.renglonesDelDetector} renglones según el detector, ${u.renglonesBajados} bajados ${u.coincide ? "(coinciden)" : "(NO COINCIDEN: revisar)"}`
    );
  }
  console.log("");
  console.log(`TOTAL:     ${i.total.renglones} renglones en ${i.total.ventas} ventas · ganancia inflada ${plata(i.total.impacto)}`);
  console.log(`  interna:   ${i.interna.renglones} renglones en ${i.interna.ventas} ventas · ${plata(i.interna.impacto)}`);
  console.log(`  comercial: ${i.comercial.renglones} renglones en ${i.comercial.ventas} ventas · ${plata(i.comercial.impacto)}`);
  console.log(
    `  con la firma de esta causa (interna, corregida por recepción, costo = libro ÷ factor): ` +
      `${i.conLaFirmaDeLaCausa.renglones} renglones en ${i.conLaFirmaDeLaCausa.ventas} ventas · ${plata(i.conLaFirmaDeLaCausa.impacto)}`
  );
  if (!i.total.renglones) {
    console.log("");
    console.log("Ningún renglón marcado. Nada que reparar en este período.");
    console.log("");
    return;
  }
  for (const [titulo, grupo] of [["Por fecha", i.porFecha], ["Por producto", i.porProducto], ["Por local", i.porLocal]]) {
    console.log("");
    console.log(titulo);
    for (const tipo of ["interna", "comercial"]) {
      if (!grupo[tipo].length) continue;
      console.log(` ${tipo}:`);
      for (const g of grupo[tipo]) console.log(linea(g));
    }
  }
  console.log("");
  console.log("Por venta");
  for (const g of i.porVenta) console.log(linea(g));
  console.log("");
  console.log("Renglones");
  for (const x of i.renglones) {
    console.log(
      `  [${x.tipo}] venta ${x.ventaId} renglón ${x.ventaDetalleId} · ${x.dia} · ${x.producto} · ${x.cantidad} (stock ${x.cantidadStock}) · ` +
        `costo congelado ${plata(x.precioCosto)} → correcto ${plata(x.costoCorrectoDelRenglon)} · ` +
        `por unidad ${plata(x.costoPorUnidadCongelado)} vs libro ${plata(x.costoPorUnidadDelLibro)} (factor ${x.factorDelPack}) · ` +
        `ganancia inflada ${plata(x.impacto)}${x.corregidaPorRecepcion ? " · corregida por recepción" : ""}${x.firmaExacta ? " · firma exacta" : ""}`
    );
  }
  console.log("");
  console.log("Este informe NO corrige nada: solo mira. La reparación es el plan de");
  console.log("docs/incidents/INC-0016-costo-de-la-venta-interna-dividido-dos-veces.md, y no se ejecuta sin autorización.");
  console.log("");
}

main().catch((e) => {
  console.error("Falló la auditoría:", e?.message ?? e);
  process.exit(1);
});
