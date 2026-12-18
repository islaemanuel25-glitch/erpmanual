// ARMA LA MIGRACIÓN QUE REPARA EL COSTO DIVIDIDO DOS VECES POR EL PACK (INC-0016).
//
//   DATABASE_URL=<la base a reparar> node --import ./scripts/alias-loader.mjs \
//     scripts/correcciones/generarReparacionCostoDividido.mjs [--migracion <carpeta>] [--desde AAAA-MM-DD] [--hasta AAAA-MM-DD]
//
// Solo LEE la base (cliente en nivel LECTURA) y escribe un archivo: la
// migración, en `prisma/migrations/<fecha>_reparacion_costo_dividido_por_el_pack/`
// si no se le dice otra carpeta. Un paso de datos que corre en producción va
// como migración (CLAUDE.md, "Scripts que tocan la base"): esto solo la redacta.
//
// La selección es `renglonesDelCostoDividido` + `seleccionDeLaReparacion`
// (`lib/anomalias/costoDivididoPorElPack.js`), la misma de la auditoría y del
// chequeo `costo_multiplicado_por_pack`. Si encuentra un renglón comercial con
// la firma, uno que el detector no marcó o una ubicación donde el detector y
// los renglones no cuadran, NO ESCRIBE NADA y sale con código 1 diciendo
// cuáles. Sin renglones que reparar, tampoco escribe: una migración vacía no se
// despliega.
//
// Los días sin Libro de Costos se reparan con el precio de la venta al costo
// (COSTO_PURO); los expuestos de esos días sin esa fuente NO frenan: se
// imprimen como "sin fuente de costo, no reparado" y van listados en el
// encabezado de la migración.
//
// `--firma cantidad-en-unidades` arma solo la del INC-0017 (cantidad en
// unidades con costo por bulto) y `--firma doble-division` solo la del
// INC-0016; sin `--firma`, las dos. Lo que hace abortar mira TODO, pida la
// firma que pida: un comercial o un renglón fuera del detector frena igual.
//
// Por qué la migración lleva los renglones escritos, y qué vuelve a comprobar
// al aplicarse: `scripts/correcciones/reparacionCostoDividido.mjs`.

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";
import fs from "node:fs";
import path from "node:path";
import { firmaPedida } from "./firmaPedida.mjs";

const args = process.argv.slice(2);
const pide = (nombre) => {
  const i = args.indexOf(`--${nombre}`);
  return i > -1 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : null;
};

const RAIZ = path.resolve(import.meta.dirname, "../..");
export const SUFIJO_MIGRACION = "reparacion_costo_dividido_por_el_pack";

/** `20261217153000`, en UTC como las migraciones del repo. */
const sello = (d) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);

async function main() {
  const firma = firmaPedida(args);
  const db = await crearClientePrisma({ nivel: LECTURA });
  const { renglonesDelCostoDividido, seleccionDeLaReparacion } = await import("../../lib/anomalias/costoDivididoPorElPack.js");
  const { armarMigracionDeLaReparacion } = await import("./reparacionCostoDividido.mjs");

  const resultado = await renglonesDelCostoDividido(db, { desde: pide("desde"), hasta: pide("hasta") });
  await db.$disconnect();
  const seleccion = seleccionDeLaReparacion(resultado);
  const { motivos } = seleccion;
  const deLaFirma = (x) => !firma || x.firma === firma.firma;
  const reparar = seleccion.reparar.filter(deLaFirma);
  const sinFuente = seleccion.sinFuente.filter(deLaFirma);

  console.log(`Sin fuente de costo, no reparado: ${sinFuente.length} renglones.`);
  for (const x of sinFuente) {
    console.log(`  [${x.firma ?? "sin firma"}] venta ${x.ventaId} (#${x.numero}) renglón ${x.ventaDetalleId} · ${x.producto} · ${x.fecha} · ${x.motivo}`);
  }
  if (motivos.length) {
    console.error("NO se arma la reparación. Motivos:");
    for (const m of motivos) console.error(`  · ${m}`);
    process.exit(1);
  }
  if (!reparar.length) {
    console.log(`Ningún renglón que reparar entre ${resultado.periodo.desde} y ${resultado.periodo.hasta}. No se escribe nada.`);
    return;
  }

  const ahora = new Date();
  const sufijo = firma ? `reparacion_costo_${firma.sufijo}` : SUFIJO_MIGRACION;
  const carpeta = pide("migracion") ?? path.join(RAIZ, "prisma/migrations", `${sello(ahora)}_${sufijo}`);
  const sql = armarMigracionDeLaReparacion(reparar, { generadaEn: ahora.toISOString().slice(0, 16).replace("T", " ") + " UTC", periodo: resultado.periodo, sinFuente });
  fs.mkdirSync(carpeta, { recursive: true });
  fs.writeFileSync(path.join(carpeta, "migration.sql"), sql);
  const ventas = new Set(reparar.map((r) => r.ventaId)).size;
  console.log(`Migración escrita en ${path.relative(RAIZ, carpeta) || carpeta}: ${reparar.length} renglones de ${ventas} ventas internas.`);
}

main().catch((e) => {
  console.error("Falló el generador:", e?.message ?? e);
  process.exit(1);
});
