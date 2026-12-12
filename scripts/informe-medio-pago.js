// INFORME DE VENTAS POR MEDIO DE PAGO, EN CSV. SOLO LEE.
//
//   DATABASE_URL=… node --import ./scripts/alias-loader.mjs scripts/informe-medio-pago.js \
//     [--locales 4,5] [--desde 2026-10-12] [--hasta 2026-12-12] [--salida informe-medio-pago.csv]
//
// Llama a la MISMA función que la herramienta del MCP
// `analizar_ventas_por_medio_pago` (`analizarVentasPorMedioPago`, en
// `lib/reportes-ventas/ventasPorMedioPago.js`): por semana (lunes a domingo) ×
// medio de pago × franjas 00–08, 08–16 y 16–24, con el top 20 por cantidad de
// cada combinación. Un CSV por corrida, todos los locales juntos.
//
// Además, el BLOQUE DE CONTROL: por cada local, los totales del análisis contra
// los del servicio de Reportes de ventas para el mismo rango —las mismas piezas
// que usa `app/api/reportes-ventas/general`: `whereVentasDelPeriodo`,
// `resumirVentas`, `desglosarPorMedio` y `rentabilidadPorProducto`—, con la
// diferencia peso por peso de cada número. Va a la consola y a
// `<salida>.control.csv`. Sale con código 1 si alguna diferencia no es cero.
//
// Nivel LECTURA: la fábrica exige la URL explícita y no habilita escrituras. Se
// corre en el entorno de pruebas, no contra producción.
import { crearClientePrisma, LECTURA } from "./lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: LECTURA });
const { writeFileSync } = await import("node:fs");
const { analizarVentasPorMedioPago, leerParametros } = await import("../lib/reportes-ventas/ventasPorMedioPago.js");
const { whereVentasDelPeriodo, SELECT_RESUMEN_VENTA, resumirVentas, desglosarPorMedio } = await import("../lib/reportes-ventas/resumenVentas.js");
const { rentabilidadPorProducto } = await import("../lib/reportes-ventas/rentabilidadProductos.js");

const argumento = (nombre, porDefecto) => {
  const i = process.argv.indexOf(`--${nombre}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : porDefecto;
};
const LOCALES = argumento("locales", "4,5").split(",").map(Number);
const DESDE = argumento("desde", "2026-10-12");
const HASTA = argumento("hasta", "2026-12-12");
const SALIDA = argumento("salida", "informe-medio-pago.csv");

const leidos = leerParametros({
  fechaDesde: DESDE,
  fechaHasta: HASTA,
  agrupacion: "semana",
  inicioSemana: "lunes",
  franjas: ["00:00-08:00", "08:00-16:00", "16:00-24:00"],
  orden: "cantidad",
  limite: 20,
});
if (!leidos.ok) {
  console.error(leidos.error);
  process.exit(2);
}

const celda = (v) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const renglon = (valores) => valores.map(celda).join(",");
const plata = (n) => Number(Number(n).toFixed(2));

// ── EL INFORME ──────────────────────────────────────────────────────────────

const COLUMNAS = [
  "local_id", "local", "semana_desde", "semana_hasta", "medio", "tipo_modalidad", "tipo_real", "franja", "puesto",
  "producto_id", "producto", "categoria", "unidad", "cantidad", "tickets",
  "importe_bruto", "costo", "comisiones", "neto_recibido", "ganancia_neta", "rentabilidad_pct",
];
const lineas = [renglon(COLUMNAS)];
const analisisPorLocal = new Map();
for (const localId of LOCALES) {
  let pagina = 1;
  for (;;) {
    const r = await analizarVentasPorMedioPago(prisma, { localIds: [localId], parametros: { ...leidos.parametros, pagina } });
    if (pagina === 1) analisisPorLocal.set(localId, r);
    for (const f of r.filas) {
      lineas.push(renglon([
        f.localId, f.local, f.periodo.desde, f.periodo.hasta, f.medio, f.tipoModalidad, f.tipoReal, f.franja, f.puesto,
        f.productoId, f.nombre, f.categoria, f.unidad, f.cantidad, f.tickets,
        f.importeBruto, f.costo, f.comisiones, f.netoRecibido, f.gananciaNeta, f.rentabilidadPct,
      ]));
    }
    if (pagina >= r.paginacion.totalPaginas) break;
    pagina += 1;
  }
}
writeFileSync(SALIDA, `${lineas.join("\n")}\n`);
console.log(`${lineas.length - 1} filas en ${SALIDA}`);

// ── EL CONTROL CONTRA REPORTES DE VENTAS ───────────────────────────────────

const control = [renglon(["local_id", "que", "reportes_de_ventas", "analisis", "diferencia"])];
let diferencias = 0;
const comparar = (localId, que, reporte, analisis) => {
  const dif = plata(analisis - reporte);
  if (dif !== 0) diferencias += 1;
  control.push(renglon([localId, que, plata(reporte), plata(analisis), dif]));
  console.log(`  ${dif === 0 ? "✓" : "✗"} ${que.padEnd(36)} reporte ${plata(reporte).toFixed(2).padStart(16)}  análisis ${plata(analisis).toFixed(2).padStart(16)}  diferencia ${dif.toFixed(2)}`);
};

for (const localId of LOCALES) {
  const a = analisisPorLocal.get(localId);
  console.log(`\nControl del local ${localId} (${a.locales[0]?.nombre ?? "?"}), ${DESDE} a ${HASTA}`);
  const ventas = await prisma.venta.findMany({
    where: whereVentasDelPeriodo({ fechaDesde: DESDE, fechaHasta: HASTA, localId }),
    select: {
      ...SELECT_RESUMEN_VENTA,
      recargoPagoImporte: true,
      corregida: true,
      detalles: { select: { nombre: true, cantidad: true, subtotal: true, precioCosto: true, esServicio: true } },
    },
  });
  const s = resumirVentas(ventas);
  comparar(localId, "tickets", s.cantidadVentas, a.totales.tickets);
  comparar(localId, "importe bruto", s.totalBruto, a.totales.importeBruto);
  comparar(localId, "costo", s.totalCostos, a.totales.costo);
  comparar(localId, "comisiones", s.totalComisiones, a.totales.comisiones);
  comparar(localId, "neto recibido", s.totalNeto, a.totales.netoRecibido);
  comparar(localId, "ganancia neta", s.gananciaNeta, a.totales.gananciaNeta);
  // El reporte desglosa por tipo contable; las filas del análisis (medio +
  // modalidad) se juntan por el suyo.
  for (const d of desglosarPorMedio(ventas)) {
    const m = a.porMedio.filter((x) => x.tipoContable === d.formaPago);
    comparar(localId, `${d.formaPago}: importe`, d.total, m.reduce((x, y) => x + y.importeBruto, 0));
    comparar(localId, `${d.formaPago}: comisión`, d.comision, m.reduce((x, y) => x + y.comisiones, 0));
  }
  comparar(localId, "cierre: Σ por medio − sin separar", 0, Object.values(a.control.diferencias).reduce((x, y) => x + Math.abs(y), 0));
  // Los productos: la suma de lo que ganó cada uno, con la cuenta del reporte.
  const productos = rentabilidadPorProducto(ventas);
  const suma = (k) => productos.reduce((x, p) => x + p[k], 0);
  console.log(`  (productos del reporte: cobrado ${plata(suma("cobrado"))}, costo ${plata(suma("totalCosto"))}, comisión ${plata(suma("comision"))}, ganancia ${plata(suma("ganancia"))})`);
  if (s.estadoFinanciero && s.estadoFinanciero.exacto === false) console.log(`  aviso: hay ventas con la comisión pendiente (${JSON.stringify(s.estadoFinanciero)})`);
}
writeFileSync(`${SALIDA}.control.csv`, `${control.join("\n")}\n`);
console.log(`\nControl en ${SALIDA}.control.csv — ${diferencias ? `${diferencias} diferencias` : "sin diferencias"}`);
await prisma.$disconnect();
process.exit(diferencias ? 1 : 0);
