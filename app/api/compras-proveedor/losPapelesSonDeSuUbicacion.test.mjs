// LOS PAPELES DE UN PEDIDO SON DE SU UBICACIÓN, EN CADA PUERTA (2026-12-26).
//
//   node --import ./scripts/alias-loader.mjs --test app/api/compras-proveedor/losPapelesSonDeSuUbicacion.test.mjs
//
// Recorre las rutas de comprobantes, de recepción y de conciliación, método por
// método, y falla si una no usa la regla de `lib/compras/scope.js` ni una de las
// funciones compartidas que la controlan adentro. Una ruta nueva que busque el
// papel solo por grupo sale acá. Que el control funcione de verdad lo prueba
// `scripts/pruebas-db/papelesPorUbicacion.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CARPETAS = ["comprobantes", "recepcion", "conciliacion"].map((c) => `app/api/compras-proveedor/${c}/`);

const REGLA = ["comprobantesDeLaUbicacion", "pedidoDeLaUbicacion", "pedidoEnAlcance"];

/** Las compartidas que controlan la ubicación adentro, y dónde viven. */
const CONTROLADAS = {
  resolverLineaDelPapel: "lib/compras-proveedor/comprobante/resolverLineaDelPapel.js",
  aceptarPrecioDelRenglon: "lib/compras-proveedor/comprobante/aceptarPrecioServer.js",
  cargarConciliacion: "lib/compras-proveedor/comprobante/conciliacionDelPedido.js",
  editarRenglones: "lib/compras-proveedor/recepcion/edicionDeRenglon.js",
  deshacerEdicion: "lib/compras-proveedor/recepcion/edicionDeRenglon.js",
  reprocesarMacheo: "lib/compras-proveedor/recepcion/reprocesarMacheo.js",
  simularDivision: "lib/compras-proveedor/recepcion/dividirRenglon.js",
  dividirRenglon: "lib/compras-proveedor/recepcion/dividirRenglon.js",
  deshacerDivision: "lib/compras-proveedor/recepcion/dividirRenglon.js",
  planDeAnulacionDeRecepcion: "lib/compras-proveedor/anularRecepcionServer.js",
  anularRecepcion: "lib/compras-proveedor/anularRecepcionServer.js",
};

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** Las declaraciones de primer nivel de un archivo: nombre → código. */
function bloques(codigo) {
  const inicios = [...codigo.matchAll(/^(?:export )?(?:async )?(?:function|const) (\w+)/gm)];
  return new Map(inicios.map((m, i) => [m[1], codigo.slice(m.index, inicios[i + 1]?.index)]));
}

const llama = (codigo, nombre) => new RegExp(`\\b${nombre}\\(`).test(codigo);

/** ¿La función, o una del mismo archivo a la que llama, usa alguno de `nombres`? */
function usa(declaradas, nombre, nombres, vistas = new Set()) {
  if (vistas.has(nombre)) return false;
  vistas.add(nombre);
  const codigo = declaradas.get(nombre) ?? "";
  // Su propio encabezado no es una llamada a sí misma.
  const cuerpo = codigo.slice(codigo.indexOf("(") + 1);
  if (nombres.some((n) => llama(cuerpo, n))) return true;
  return [...declaradas.keys()].some((otra) => otra !== nombre && llama(cuerpo, otra) && usa(declaradas, otra, nombres, vistas));
}

/** Los métodos de una ruta que no controlan la ubicación. */
function metodosSinControl(fuente) {
  const declaradas = bloques(sinComentarios(fuente));
  return [...declaradas]
    .filter(([nombre, codigo]) => /^export/.test(codigo) && /^(GET|POST|PUT|PATCH|DELETE)$/.test(nombre))
    .map(([nombre]) => nombre)
    .filter((metodo) => !usa(declaradas, metodo, [...REGLA, ...Object.keys(CONTROLADAS)]));
}

const leer = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");
const rutas = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", ...CARPETAS], { cwd: RAIZ, encoding: "utf8" })
  .split("\n")
  .filter((r) => r.endsWith("/route.js") && fs.existsSync(path.join(RAIZ, r)));

test("cada método de cada ruta de papeles controla la ubicación", () => {
  assert.ok(rutas.length >= 18, `solo se enumeraron ${rutas.length} rutas`);
  const sinControl = rutas.flatMap((r) => metodosSinControl(leer(r)).map((m) => `${m} ${r}`));
  assert.deepEqual(sinControl, [], "buscan el papel sin mirar de qué ubicación es: usar la regla de lib/compras/scope.js");
});

test("las compartidas que cuentan como control, lo hacen", () => {
  for (const [nombre, archivo] of Object.entries(CONTROLADAS)) {
    const declaradas = bloques(sinComentarios(leer(archivo)));
    assert.ok(declaradas.has(nombre), `${archivo} ya no declara ${nombre}`);
    const otras = Object.keys(CONTROLADAS).filter((n) => n !== nombre && CONTROLADAS[n] !== archivo);
    assert.ok(usa(declaradas, nombre, [...REGLA, ...otras]), `${nombre} dejó de controlar la ubicación`);
  }
});

test("la receta prueba y ofrece releer solo papeles de esta ubicación", () => {
  for (const ruta of ["recetas/explicacion", "recetas/listar"]) {
    assert.match(sinComentarios(leer(`app/api/compras-proveedor/${ruta}/route.js`)), /await comprobantesDeLaUbicacion\(prisma,/, ruta);
  }
});

test("el aviso de factura repetida lo decide una sola función, y mira la ubicación", () => {
  const DUENA = "lib/compras-proveedor/comprobante/facturaRepetida.js";
  assert.ok(usa(bloques(sinComentarios(leer(DUENA))), "avisoDeRepetida", REGLA), "avisoDeRepetida dejó de mirar la ubicación");
  for (const archivo of [
    "app/api/compras-proveedor/comprobantes/leer/[id]/route.js",
    "app/api/compras-proveedor/comprobantes/subir/route.js",
    "app/api/compras-proveedor/comprobantes/desde-datos/route.js",
    "lib/mcp/herramientasCompras.js",
  ]) {
    // La foto tiene su aviso, en el mismo archivo y armado con el de siempre.
    assert.match(sinComentarios(leer(archivo)), /await avisoDe(Foto)?Repetida\(/, archivo);
  }
  assert.match(sinComentarios(leer(DUENA)), /function avisoDeFotoRepetida\([\s\S]*?await avisoDeRepetida\(db, ubicacion,/);
  // Quien arme el texto por su cuenta vuelve a nombrar el pedido de otro local.
  const porFuera = execFileSync("git", ["grep", "-l", "--untracked", "textoDeDuplicado(", "--", "app", "lib", ":!*.test.mjs"], { cwd: RAIZ, encoding: "utf8" })
    .split("\n")
    .filter((a) => a && a !== DUENA && llama(sinComentarios(leer(a)), "textoDeDuplicado"));
  assert.deepEqual(porFuera, []);
});

test("el candado ve una ruta que busca solo por grupo, y no lo engaña un comentario", () => {
  const mala = `
    // comprobantesDeLaUbicacion(prisma, ctx, { id })
export async function GET(req) {
  return prisma.comprobanteProveedor.findFirst({ where: { id, grupoId } });
}
async function traer(ctx) {
  return comprobantesDeLaUbicacion(prisma, ctx, { id });
}
export async function POST(req) {
  return traer(ctx);
}`;
  assert.deepEqual(metodosSinControl(mala), ["GET"]);
});
