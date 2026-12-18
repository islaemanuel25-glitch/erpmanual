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
// lo busca. No lo corrige: la reparación es una migración que arma
// `scripts/correcciones/generarReparacionCostoDividido.mjs` con ESTA MISMA
// selección (INC-0016).
//
// ── EL MISMO CRITERIO QUE EL CHEQUEO costo_multiplicado_por_pack ───────────
//
// La selección no vive acá: es `renglonesDelCostoDividido`
// (`lib/anomalias/costoDivididoPorElPack.js`), que corre `ventasContraElLibro`
// —la misma función del detector, con el mismo contexto y los mismos umbrales
// por defecto— y de cada grupo marcado baja sus renglones con la misma cuenta;
// el informe COMPRUEBA que la suma de renglones dé lo que el detector contó. Si
// no da, lo dice.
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
//   · `costoCorrectoDelRenglon` y `despues`: el costo del libro llevado a la
//     escala del renglón y la ganancia contra él, que es lo que escribe la
//     reparación;
//   · si es venta INTERNA (tiene transferencia) o comercial, y si la venta pasó
//     por la corrección de recepción (`VentaCorreccion` RECEPCION_TRANSFERENCIA),
//     que es la firma de esta causa;
//   · `firmaExacta`: si el congelado es el costo del libro ÷ factor al centavo;
//   · `reparable`: las tres cosas juntas.
//
// Los días SIN Libro de Costos (antes del 30/09/2026) entran también, con la
// segunda fuente: el precio de una venta al costo (`COSTO_PURO`). El informe
// separa las dos fuentes —`porFuente`—, y lista aparte los expuestos de esos
// días que no tienen fuente (`sinFuente`): no se reparan y no frenan nada.
// Los números son los del generador porque la selección es la misma.
//
// La segunda firma (INC-0017, venta 15234): renglones internos al costo con la
// CANTIDAD en unidades y el precio y el costo del bulto. Los busca la misma
// selección, con el factor de la fecha de la venta; el informe separa las dos
// firmas —`porFirma`— y cada sin fuente dice la suya.
//
// Y aparte, lo que haría abortar la reparación: los que tienen la firma y el
// detector no marcó, y los comerciales con la firma.
//
// ── SOLO LECTURA, Y SE PUEDE COMPROBAR ─────────────────────────────────────
//
// Cliente en nivel LECTURA y ninguna llamada que escriba: la selección solo
// hace `findMany` y `$queryRaw` de SELECT. `scripts/auditoria/soloLectura.test.mjs`
// lo afirma leyendo el fuente (y por eso no hay transacción: ese candado
// prohíbe `$transaction` en las auditorías). Sin instantánea única, una venta
// que entre mientras corre puede hacer que un grupo del detector no coincida
// con los renglones bajados; el informe lo dice por ubicación en `coincide`.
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
  const { renglonesDelCostoDividido, seleccionDeLaReparacion, FUENTE_DEL_COSTO, FIRMA } = await import("../../lib/anomalias/costoDivididoPorElPack.js");

  const resultado = await renglonesDelCostoDividido(db, { desde: DESDE, hasta: HASTA, localId: LOCAL });
  await db.$disconnect();

  const { renglones } = resultado;
  const internos = renglones.filter((x) => x.tipo === "interna");
  const comerciales = renglones.filter((x) => x.tipo === "comercial");
  const { motivos } = seleccionDeLaReparacion(resultado);
  const informe = {
    periodo: resultado.periodo,
    porUbicacion: resultado.porUbicacion,
    total: resumenDe(renglones),
    interna: resumenDe(internos),
    comercial: resumenDe(comerciales),
    conLaFirmaDeLaCausa: resumenDe(renglones.filter((x) => x.reparable)),
    porFuente: {
      libro: resumenDe(renglones.filter((x) => x.reparable && x.fuenteDelCosto === FUENTE_DEL_COSTO.LIBRO)),
      ventaAlCosto: resumenDe(renglones.filter((x) => x.reparable && x.fuenteDelCosto === FUENTE_DEL_COSTO.VENTA_AL_COSTO)),
      precioDelRenglon: resumenDe(renglones.filter((x) => x.reparable && x.fuenteDelCosto === FUENTE_DEL_COSTO.PRECIO_DEL_RENGLON)),
    },
    porFirma: {
      dobleDivision: {
        reparables: resumenDe(renglones.filter((x) => x.reparable && x.firma === FIRMA.DOBLE_DIVISION)),
        sinFuente: resultado.sinFuente.filter((x) => x.firma === FIRMA.DOBLE_DIVISION).length,
      },
      cantidadEnUnidades: {
        reparables: resumenDe(renglones.filter((x) => x.reparable && x.firma === FIRMA.CANTIDAD_EN_UNIDADES)),
        sinFuente: resultado.sinFuente.filter((x) => x.firma === FIRMA.CANTIDAD_EN_UNIDADES).length,
      },
    },
    sinFuente: resultado.sinFuente,
    fueraDelDetector: resultado.fueraDelDetector,
    impideLaReparacion: motivos,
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
  console.log(`    fuente "libro del día": ${i.porFuente.libro.renglones} renglones en ${i.porFuente.libro.ventas} ventas · ${plata(i.porFuente.libro.impacto)}`);
  console.log(
    `    fuente "precio de la venta al costo" (días sin libro): ${i.porFuente.ventaAlCosto.renglones} renglones en ` +
      `${i.porFuente.ventaAlCosto.ventas} ventas · ${plata(i.porFuente.ventaAlCosto.impacto)}`
  );
  console.log(
    `    fuente "precio del renglón llevado a la unidad": ${i.porFuente.precioDelRenglon.renglones} renglones en ` +
      `${i.porFuente.precioDelRenglon.ventas} ventas · ${plata(i.porFuente.precioDelRenglon.impacto)}`
  );
  console.log("");
  console.log("Por firma:");
  for (const [nombre, f] of [
    ['"doble división" (INC-0016)', i.porFirma.dobleDivision],
    ['"cantidad en unidades con costo por bulto" (INC-0017)', i.porFirma.cantidadEnUnidades],
  ]) {
    console.log(
      `  ${nombre}: ${f.reparables.renglones} reparables en ${f.reparables.ventas} ventas · ${plata(f.reparables.impacto)} · ` +
        `${f.sinFuente} sin fuente`
    );
  }
  console.log("");
  console.log(`Sin fuente de costo, no reparado: ${i.sinFuente.length} renglones`);
  for (const x of i.sinFuente) {
    console.log(`  [${x.firma ?? "sin firma"}] venta ${x.ventaId} (#${x.numero}) renglón ${x.ventaDetalleId} · ${x.producto} · ${x.fecha} · ${x.motivo}`);
  }
  console.log("");
  if (i.impideLaReparacion.length) {
    console.log("La reparación NO se podría generar:");
    for (const m of i.impideLaReparacion) console.log(`  · ${m}`);
  } else {
    console.log("Nada impide generar la reparación.");
  }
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
        `por unidad ${plata(x.costoPorUnidadCongelado)} vs ${x.fuenteDelCosto} ${plata(x.costoPorUnidadDelLibro ?? x.costoPorUnidadDeLaVenta)} (factor ${x.factorDelPack}) · ` +
        `ganancia inflada ${plata(x.impacto)}${x.corregidaPorRecepcion ? " · corregida por recepción" : ""}${x.firmaExacta ? " · firma exacta" : ""}`
    );
  }
  console.log("");
  console.log("Este informe NO corrige nada: solo mira. La reparación es la migración que arma");
  console.log("scripts/correcciones/generarReparacionCostoDividido.mjs (INC-0016).");
  console.log("");
}

main().catch((e) => {
  console.error("Falló la auditoría:", e?.message ?? e);
  process.exit(1);
});
