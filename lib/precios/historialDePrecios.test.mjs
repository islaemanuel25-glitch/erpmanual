// Candados de la historia del precio y del deshacer de un cambio de costo y
// precio (tanda 10 del relevamiento, 2026-12-06).
//
// Lo que defienden:
//  · el plan del deshacer, producto por producto (`planDelProducto`): vuelve al
//    antes de la operación, se saltea si alguien tocó el producto después, no
//    vuelve el costo donde la ubicación no lo administra, y mira lo que se ve
//    en la ubicación (lo propio y, si no hay, lo general);
//  · el contexto del editor: la operación de un deshacer SOLO la pone el MCP,
//    nunca el cuerpo de la pantalla;
//  · que cada escritor declare: el editor en cada escritura de precio, el
//    masivo y la lista con su operación;
//  · que la migración tenga las capturas.
//
// Los que leen fuentes sacan los comentarios antes de mirar (CLAUDE.md, regla
// 5): un patrón en prosa no cuenta como código.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  ESTADO_UBICACION,
  MOTIVO_SALTEO,
  camposQueVuelvenAHeredar,
  cambiosDelProducto,
  estadoDeLaUbicacion,
  huellaDelDeshacer,
  planDelProducto,
  textoDeLaUbicacion,
} from "./historialDePrecios.js";
import {
  CONFIG_PRECIO_ORIGEN,
  CONFIG_PRECIO_OPERACION,
  CONFIG_PRECIO_USUARIO,
  ORIGEN_PRECIO,
  contextoDelEditor,
  declararContextoDePrecio,
  operacionDeshacer,
} from "./contextoDePrecio.js";

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
const fuente = (ruta) => sinComentarios(readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8"));
const sql = (ruta) => readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8").replace(/--[^\n]*/g, "");

// ── Un producto de prueba: la forma de las filas es la de `versionesQueVe` ──
// (los SELECT de historialDePrecios.js), copiada de lo que devuelve Prisma.

const OP = "editor:11111111-1111-1111-1111-111111111111";
const OTRA = "masivo:7";
const costoBase = (version, tipo, precioCosto, operacion = null, camposCambiados = tipo === "CAMBIO" ? ["precio_costo"] : []) => ({
  version: BigInt(version), productoBaseId: 1, tipo, precioCosto, camposCambiados, usuarioId: 5, origen: "X", operacion, instante: new Date(0),
});
// Prisma devuelve el margen como Decimal o null; acá, string o null (lo mismo para `num`).
const venta = (version, productoLocalId, precioAntes, precioDespues, operacion = null, margenAntes = null, margenDespues = null) => ({
  version: BigInt(version), productoBaseId: 1, productoLocalId, localId: productoLocalId === null ? null : 3, precioAntes, precioDespues,
  margenAntes, margenDespues, usuarioId: 5, origen: "X", operacion, instante: new Date(0),
});
const costoUbic = (version, precioCosto, operacion = null) => ({ ...costoBase(version, "CAMBIO", precioCosto, operacion), productoLocalId: 10, localId: 3 });

/**
 * Alta a 1000 / 1300 (margen 30) y un cambio de la operación OP a 1234 / 1700
 * (margen 37,77), general y en la ubicación 10, que hereda el margen.
 */
const versionesDelSuelto = () => ({
  costoBase: [costoBase(1, "ALTA", "1000"), costoBase(5, "CAMBIO", "1234", OP)],
  costoUbicacion: [],
  venta: [venta(2, null, null, "1300", null, null, "30"), venta(3, 10, null, "1300"), venta(6, null, "1300", "1700", OP, "30", "37.77"), venta(7, 10, "1300", "1700", OP)],
});
const ahoraDelSuelto = { costoGeneral: 1234, ventaGeneral: 1700, margenGeneral: "37.77", costoUbicacion: null, ventaUbicacion: 1700, margenUbicacion: null };

test("el plan vuelve al costo, a la venta y al margen de antes de la operación", () => {
  const plan = planDelProducto({ operacion: OP, versiones: versionesDelSuelto(), actual: ahoraDelSuelto, administraCosto: true });
  assert.deepEqual(plan, { deshace: true, actual: { costo: 1234, venta: 1700, margen: 37.77 }, vuelveA: { costo: 1000, venta: 1300, margen: 30 }, tocaCosto: true });
});

test("con los valores ya iguales, falta igual volver a heredar: no es YA_ESTA", () => {
  const actual = { costoGeneral: 1000, ventaGeneral: 1300, margenGeneral: "30", costoUbicacion: null, ventaUbicacion: 1300, margenUbicacion: null };
  assert.equal(planDelProducto({ operacion: OP, versiones: versionesDelSuelto(), actual, administraCosto: true }).motivo, MOTIVO_SALTEO.YA_ESTA);
  const plan = planDelProducto({ operacion: OP, versiones: versionesDelSuelto(), actual, administraCosto: true, herenciaPendiente: true });
  assert.equal(plan.deshace, true);
  assert.deepEqual(plan.vuelveA, { costo: 1000, venta: 1300, margen: 30 });
});

test("si alguien tocó el producto después, se saltea y dice cuál fue el cambio", () => {
  const v = versionesDelSuelto();
  v.venta.push(venta(9, 10, "1700", "1800", OTRA));
  const plan = planDelProducto({ operacion: OP, versiones: v, actual: { ...ahoraDelSuelto, ventaUbicacion: 1800 }, administraCosto: true });
  assert.equal(plan.deshace, false);
  assert.equal(plan.motivo, MOTIVO_SALTEO.POSTERIOR);
  assert.equal(plan.posterior.version, "9");
  assert.equal(plan.posterior.operacion, OTRA);
});

test("un cambio posterior de la MISMA operación no frena (el editor escribe la ficha y después cada ubicación)", () => {
  const v = versionesDelSuelto();
  v.venta.push(venta(8, 11, "1500", "1900", OP));
  assert.equal(planDelProducto({ operacion: OP, versiones: v, actual: ahoraDelSuelto, administraCosto: true }).deshace, true);
});

test("un costo posterior también frena: lo que importa es cualquier cambio de costo o precio", () => {
  const v = versionesDelSuelto();
  v.costoBase.push(costoBase(9, "CAMBIO", "1500", OTRA));
  assert.equal(planDelProducto({ operacion: OP, versiones: v, actual: { ...ahoraDelSuelto, costoGeneral: 1500 }, administraCosto: true }).motivo, MOTIVO_SALTEO.POSTERIOR);
});

test("si ya está como antes, no hay nada que deshacer", () => {
  const plan = planDelProducto({ operacion: OP, versiones: versionesDelSuelto(), actual: { costoGeneral: 1000, ventaGeneral: 1300, margenGeneral: "30", costoUbicacion: null, ventaUbicacion: 1300 }, administraCosto: true });
  assert.deepEqual(plan, { deshace: false, motivo: MOTIVO_SALTEO.YA_ESTA });
});

test("donde no se administra el costo, solo vuelve el precio y avisa el costo que no se toca", () => {
  // La ubicación hereda el margen: el que se ve es el de la ficha, y vuelve el de antes de la ficha.
  const plan = planDelProducto({ operacion: OP, versiones: versionesDelSuelto(), actual: ahoraDelSuelto, administraCosto: false });
  assert.deepEqual(plan, { deshace: true, actual: { costo: 1234, venta: 1700, margen: 37.77 }, vuelveA: { costo: 1234, venta: 1300, margen: 30 }, tocaCosto: false, costoNoSeToca: 1000 });
});

test("donde no se administra el costo y la ubicación tenía margen propio, vuelve ese margen, no el de la ficha", () => {
  const v = versionesDelSuelto();
  v.venta[3] = venta(7, 10, "1300", "1700", OP, "55", "60");
  const plan = planDelProducto({ operacion: OP, versiones: v, actual: { ...ahoraDelSuelto, margenUbicacion: "60" }, administraCosto: false });
  assert.deepEqual([plan.actual.margen, plan.vuelveA.margen], [60, 55]);
});

test("si la operación no tocó nada que esta ubicación vea, no es de acá (null)", () => {
  assert.equal(planDelProducto({ operacion: "masivo:999", versiones: versionesDelSuelto(), actual: ahoraDelSuelto, administraCosto: true }), null);
});

test("un costo general sin versión anterior no se sabe: se saltea en vez de inventar", () => {
  const v = { costoBase: [costoBase(5, "CAMBIO", "1234", OP)], costoUbicacion: [], venta: [venta(6, null, "1300", "1700", OP)] };
  assert.deepEqual(planDelProducto({ operacion: OP, versiones: v, actual: ahoraDelSuelto, administraCosto: true }), { deshace: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA });
});

test("lo que se ve en la ubicación: su precio propio de antes manda sobre el general", () => {
  // La operación cambió solo el precio PROPIO de la ubicación (1500 → 1800);
  // la ficha sigue en 1300. Vuelve a 1500, no a 1300.
  const v = { costoBase: [costoBase(1, "ALTA", "1000")], costoUbicacion: [], venta: [venta(2, null, null, "1300"), venta(3, 10, null, "1500"), venta(6, 10, "1500", "1800", OP)] };
  const plan = planDelProducto({ operacion: OP, versiones: v, actual: { costoGeneral: 1000, ventaGeneral: 1300, costoUbicacion: null, ventaUbicacion: 1800 }, administraCosto: true });
  assert.deepEqual(plan, { deshace: true, actual: { costo: 1000, venta: 1800, margen: null }, vuelveA: { costo: 1000, venta: 1500, margen: null }, tocaCosto: false });
});

// ── Heredar de la ficha es un estado ────────────────────────────────────────
// Las filas son las de `SELECT_VENTA` y `SELECT_COSTO_UBICACION` de UNA
// ubicación: lo que guardan los disparadores de la migración (OLD.precio_venta
// y OLD.margen en el antes; NULL cuando la ubicación heredaba).

const { HEREDA, PROPIO } = ESTADO_UBICACION;
const DESHACER = "deshacer:22222222-2222-2222-2222-222222222222";

test("estado: un antes NULL (o cero) en la venta y NULL en el margen es que heredaba de la ficha", () => {
  assert.deepEqual(estadoDeLaUbicacion({ operacion: OP, venta: [venta(7, 10, null, "1800", OP, null, "38.46")] }), { venta: HEREDA, margen: HEREDA, costo: null, posterior: null });
  assert.equal(estadoDeLaUbicacion({ operacion: OP, venta: [venta(7, 10, "0", "1800", OP)] }).venta, HEREDA, "cero no es un precio: precioDeLaUbicacion hereda");
  assert.deepEqual(estadoDeLaUbicacion({ operacion: OP, venta: [venta(7, 10, "1600", "1900", OP, "55", "90")] }), { venta: PROPIO, margen: PROPIO, costo: null, posterior: null });
  assert.equal(estadoDeLaUbicacion({ operacion: OP, venta: [venta(7, 10, "1600", "1900", OP, null, "90")] }).margen, HEREDA, "por campo: precio propio y margen heredado");
});

test("estado del costo: el de la versión del libro ANTERIOR a la operación; sin anterior no se sabe", () => {
  assert.equal(estadoDeLaUbicacion({ operacion: OP, costoUbicacion: [costoUbic(2, null), costoUbic(5, "900", OP)] }).costo, HEREDA);
  assert.equal(estadoDeLaUbicacion({ operacion: OP, costoUbicacion: [costoUbic(2, "800"), costoUbic(5, "900", OP)] }).costo, PROPIO);
  assert.equal(estadoDeLaUbicacion({ operacion: OP, costoUbicacion: [costoUbic(5, "900", OP)] }).costo, null);
});

test("estado: un cambio posterior de otra operación frena; el del deshacer que corre (excluir) no", () => {
  const v = [venta(7, 10, null, "1800", OP), venta(9, 10, "1800", "1300", DESHACER)];
  assert.equal(estadoDeLaUbicacion({ operacion: OP, venta: v, excluir: DESHACER }).posterior, null);
  assert.deepEqual(estadoDeLaUbicacion({ operacion: OP, venta: v }).posterior, { version: "9", operacion: DESHACER });
  assert.equal(estadoDeLaUbicacion({ operacion: OP, venta: [venta(3, 10, null, "1300")] }), null, "la operación no tocó esta ubicación");
});

test("vuelven a NULL solo los campos que heredaban y hoy tienen valor; nada si alguien la cambió después", () => {
  const fila = { precio_venta: "1300", margen: "30", precio_costo: "1000" };
  assert.deepEqual(camposQueVuelvenAHeredar({ venta: HEREDA, margen: HEREDA, costo: HEREDA, posterior: null }, fila), { precio_venta: null, margen: null, precio_costo: null });
  assert.deepEqual(camposQueVuelvenAHeredar({ venta: PROPIO, margen: HEREDA, costo: null, posterior: null }, fila), { margen: null });
  assert.deepEqual(camposQueVuelvenAHeredar({ venta: HEREDA, margen: HEREDA, costo: null, posterior: null }, { precio_venta: null, margen: null, precio_costo: "1" }), {});
  assert.deepEqual(camposQueVuelvenAHeredar({ venta: HEREDA, margen: HEREDA, costo: HEREDA, posterior: { version: "9" } }, fila), {});
});

test("la previsualización dice, por ubicación, si vuelve a heredar o a lo propio", () => {
  assert.equal(textoDeLaUbicacion({ venta: HEREDA, margen: HEREDA, costo: null }), "Vuelve a heredar el precio y el margen de la ficha.");
  assert.equal(textoDeLaUbicacion({ venta: PROPIO, margen: PROPIO, costo: null }), "Vuelve a tener propios el precio y el margen.");
  assert.equal(textoDeLaUbicacion({ venta: PROPIO, margen: HEREDA, costo: HEREDA }), "Vuelve a heredar el margen y el costo de la ficha; vuelve a tener propio el precio.");
  assert.match(textoDeLaUbicacion({ venta: HEREDA, margen: HEREDA, costo: null, posterior: { version: "9" } }), /conserva ese cambio/);
});

test("volver a heredar: el POST solo corre dentro del deshacer del chat y no recibe valores", () => {
  const t = fuente("app/api/productos/precios/deshacer/route.js");
  const post = t.slice(t.indexOf("export async function POST("));
  assert.ok(post.length > 0);
  const guardia = post.indexOf("store?.origen === ORIGEN_PRECIO.MCP && esOperacionDeshacer(store?.operacionDePrecio)");
  assert.ok(guardia !== -1, "exige el origen MCP y una operación de deshacer, sacados del contexto del pedido");
  assert.ok(guardia < post.indexOf("ERROR_HERENCIA_SOLO_DESDE_EL_DESHACER") && guardia < post.indexOf("tx.productoLocal.update("), "la guardia va antes de escribir");
  assert.match(post, /herenciaParaRestaurar\(tx,\s*\{[^}]*excluir:\s*deshacer/, "lo que vuelve a NULL lo calcula el servidor, sin contar el propio deshacer como posterior");
  assert.match(post, /tx\.productoLocal\.update\(\{\s*where:\s*\{\s*id:\s*r\.productoLocalId\s*\},\s*data:\s*r\.data\s*\}\)/, "escribe solo lo que salió de la historia");
  assert.doesNotMatch(post, /body\?\.(precio|margen|costo|data)/, "ningún valor viene del cuerpo");
  assert.match(post, /declararContextoDePrecio\(tx,\s*\{\s*origen:\s*ORIGEN_PRECIO\.DESHACER,\s*operacion:\s*deshacer/);
  assert.match(post, /declararOrigenDeCosto\(tx,\s*\{\s*origen:\s*ORIGEN_COSTO\.DESHACER_CAMBIO_PRECIO/);
});

test("el deshacer del chat vuelve el margen por el editor y, después, vuelve a heredar donde heredaba", () => {
  const t = fuente("lib/mcp/herramientasEscritura.js");
  assert.match(t, /margen:\s*item\.vuelveA\.margen/, "el margen de antes, no el que recalcula fichaConVenta");
  const llamada = t.indexOf("consultar(rutaVolverAHeredar,");
  assert.ok(llamada !== -1, "llama a volver a heredar");
  const previo = t.slice(Math.max(0, llamada - 600), llamada);
  assert.match(previo, /ESTADO_UBICACION\.HEREDA/, "solo si alguna ubicación heredaba");
  assert.match(previo, /!u\.conservaCambioPosterior/, "y no se pisa un cambio posterior");
});

test("el libro de costos guarda el estado: el antes es la versión anterior, y solo cuentan las que cambiaron el costo", () => {
  const cambios = cambiosDelProducto({
    costoBase: [costoBase(1, "PUNTO_CERO", "900"), costoBase(2, "CAMBIO", "950", null, ["nombre"]), costoBase(3, "CAMBIO", "1000", OP)],
    costoUbicacion: [],
    venta: [],
  });
  assert.deepEqual(cambios.map((c) => [c.version, c.antes, c.despues]), [["3", 950, 1000]]);
});

test("la huella cambia si cambia lo actual de un producto, o lo que frena a un salteado", () => {
  const plan = { items: [{ productoId: 1, actual: { costo: 1, venta: 2 }, vuelveA: { costo: 3, venta: 4 }, tocaCosto: true }], salteados: [{ productoId: 2, motivo: "X", posterior: { version: "9" } }], enOtrasUbicaciones: 0 };
  const h = JSON.stringify(huellaDelDeshacer(plan));
  assert.notEqual(JSON.stringify(huellaDelDeshacer({ ...plan, items: [{ ...plan.items[0], actual: { costo: 1, venta: 5 } }] })), h);
  assert.notEqual(JSON.stringify(huellaDelDeshacer({ ...plan, salteados: [{ ...plan.salteados[0], posterior: { version: "10" } }] })), h);
});

// ── El contexto del editor ──────────────────────────────────────────────────

test("la operación de un deshacer la pone SOLO el MCP; la pantalla siempre tiene la suya", () => {
  const op = operacionDeshacer();
  assert.deepEqual(contextoDelEditor({ usuarioId: 4, origenDelPedido: "MCP", operacionDePrecio: op }), { usuarioId: 4, origen: ORIGEN_PRECIO.DESHACER, operacion: op });
  const pantalla = contextoDelEditor({ usuarioId: 4, origenDelPedido: null, operacionDePrecio: op });
  assert.equal(pantalla.origen, ORIGEN_PRECIO.PANTALLA);
  assert.match(pantalla.operacion, /^editor:[0-9a-f-]{36}$/);
  const chat = contextoDelEditor({ usuarioId: 4, origenDelPedido: "MCP", operacionDePrecio: "masivo:7" });
  assert.equal(chat.origen, ORIGEN_PRECIO.MCP, "una operación que no es de deshacer no se toma prestada");
  assert.match(chat.operacion, /^editor:/);
  assert.notEqual(contextoDelEditor({}).operacion, contextoDelEditor({}).operacion, "cada guardado, su operación");
});

test("declarar: tres set_config locales a la transacción; nunca sobre el cliente raíz ni con un origen inventado", async () => {
  const llamadas = [];
  const tx = { $queryRaw: async (partes, ...valores) => llamadas.push({ sql: partes.join("?"), valores }) };
  assert.equal(await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.MASIVO, operacion: "masivo:7", usuarioId: 4 }), true);
  assert.deepEqual(llamadas[0].valores, [CONFIG_PRECIO_ORIGEN, "MASIVO", CONFIG_PRECIO_OPERACION, "masivo:7", CONFIG_PRECIO_USUARIO, "4"]);
  assert.equal((llamadas[0].sql.match(/,\s*true\)/g) || []).length, 3, "is_local = true: muere con la transacción");

  const raiz = { $queryRaw: tx.$queryRaw, $transaction: async () => {} };
  const avisos = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await declararContextoDePrecio(raiz, { origen: ORIGEN_PRECIO.MASIVO }), false, "en el cliente raíz quedaría para la conexión del pool");
    assert.equal(await declararContextoDePrecio(tx, { origen: "PANTALLITA" }), false);
    assert.equal(await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.MASIVO, operacion: "sin forma" }), false);
    assert.equal(await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.MASIVO, usuarioId: -1 }), false);
  } finally {
    console.warn = avisos;
  }
  assert.equal(llamadas.length, 1);
});

// ── Cada escritor declara ───────────────────────────────────────────────────

/** El texto de cada llamada `<prefijo>(…)`, con los paréntesis balanceados. */
function llamadas(texto, prefijo) {
  const out = [];
  let i = texto.indexOf(prefijo);
  while (i !== -1) {
    let j = i + prefijo.length;
    let nivel = 1;
    while (j < texto.length && nivel > 0) {
      if (texto[j] === "(") nivel += 1;
      else if (texto[j] === ")") nivel -= 1;
      j += 1;
    }
    out.push(texto.slice(i, j));
    i = texto.indexOf(prefijo, j);
  }
  return out;
}

test("editar producto: costo y venta se escriben solo por `escribir`, con el contexto declarado", () => {
  const t = fuente("app/api/productos/editar/[id]/route.js");
  // El escritor: una transacción que declara el origen de costo y el contexto de precio.
  const [escritor] = llamadas(t, "function escritorDePrecio(");
  assert.ok(t.includes("function escritorDePrecio("), "existe el escritor");
  const cuerpoEscritor = t.slice(t.indexOf("function escritorDePrecio("), t.indexOf("function escritorDePrecio(") + 900);
  assert.match(cuerpoEscritor, /declararOrigenDeCosto\(tx/);
  assert.match(cuerpoEscritor, /declararContextoDePrecio\(tx/);
  assert.ok(escritor);

  // Las escrituras de la ficha y de las ubicaciones que mueven precios van por `escribir`.
  const porEscribir = llamadas(t, "escribir(").join("\n");
  assert.equal((porEscribir.match(/tx\.productoBase\.update\(/g) || []).length, 2, "las dos de la ficha");
  assert.match(porEscribir, /tx\.productoLocal\.updateMany\(/, "la alineación de las ubicaciones");
  assert.match(porEscribir, /tx\.productoLocal\.update\(/, "el override");
  assert.match(porEscribir, /tx\.productoLocal\.create\(/, "el override nuevo");
  assert.match(porEscribir, /propagarCostoALocales\(tx[\s\S]*ORIGEN_PRECIO\.RECALCULO_MARGEN/, "la propagación, como recálculo por margen");

  // Lo que queda por `prisma.` directo no puede tocar costo ni venta: cada
  // `data` es un objeto literal con claves de una lista cerrada.
  const PERMITIDAS = new Set(["activo", "precio_venta_suelto", "codigo_barra_propio", "precioRevisadoAt", "reglaPrecio", "recargoFijoUnidad"]);
  const directas = ["productoBase", "productoLocal"].flatMap((m) =>
    ["update(", "updateMany(", "create(", "upsert(", "createMany("].flatMap((w) => llamadas(t, `prisma.${m}.${w}`))
  );
  assert.ok(directas.length >= 5, `se encontraron las escrituras directas (${directas.length})`);
  for (const d of directas) {
    const data = d.match(/data:\s*(\{[\s\S]*\})\s*,?\s*\}\s*\)$/);
    assert.ok(data, `una escritura directa con data que no es literal: ${d.slice(0, 120)}`);
    const claves = [...data[1].matchAll(/(?:^|[{,]\s*)([A-Za-z_]\w*)\s*:/g)].map((m) => m[1]);
    for (const k of claves.filter((k) => !["where", "id", "in", "localId", "baseId", "localId_baseId"].includes(k))) {
      assert.ok(PERMITIDAS.has(k), `una escritura directa toca "${k}" sin pasar por escribir: ${d.slice(0, 160)}`);
    }
  }
});

test("el masivo y la lista declaran su origen, su operación y el usuario, en su transacción", () => {
  const apply = fuente("app/api/productos/precios/apply/route.js");
  assert.match(apply, /declararContextoDePrecio\(tx,\s*\{\s*origen:\s*ORIGEN_PRECIO\.MASIVO,\s*operacion:\s*operacionDelMasivo\(update\.id\),\s*usuarioId/);
  assert.ok(apply.indexOf("tx.precioUpdate.create(") < apply.indexOf("declararContextoDePrecio(tx"), "después de crear la actualización: su id es la operación");
  const lista = fuente("app/api/proveedores/listas/[id]/aplicar/route.js");
  assert.match(lista, /declararContextoDePrecio\(tx,\s*\{\s*origen:\s*ORIGEN_PRECIO\.LISTA_PROVEEDOR,\s*operacion:\s*operacionDeLaLista\(importacionId\),\s*usuarioId/);
});

test("el masivo guarda el anterior que lee el servidor, nunca el del cuerpo", () => {
  const apply = fuente("app/api/productos/precios/apply/route.js");
  const items = llamadas(apply, "tx.precioUpdateItem.create(");
  assert.equal(items.length, 2);
  for (const i of items) {
    assert.match(i, /costoAnterior:\s*baseInfo\.precio_costo/);
    assert.doesNotMatch(i, /costoAnterior:\s*costoAnterior|ventaAnterior:\s*ventaAnterior|item\?\.\w+Anterior/, "el anterior del cuerpo no se guarda");
  }
});

test("la migración: capturas de la venta en la ficha y en cada ubicación, inmutables, y el libro de costos con usuario y operación", () => {
  const m = sql("prisma/migrations/20261206200000_historia_precio_venta/migration.sql");
  // Venta Y margen: el estado de herencia de una ubicación es su NULL en los dos.
  assert.match(m, /CREATE TRIGGER "ProductoBase_precio_venta_version"\s+AFTER INSERT OR UPDATE OF "precio_venta", "margen" ON "ProductoBase"/);
  assert.match(m, /CREATE TRIGGER "ProductoLocal_precio_venta_version"\s+AFTER INSERT OR UPDATE OF "precio_venta", "margen" ON "ProductoLocal"/);
  assert.match(m, /"margenAntes" DECIMAL\(6,\s*2\),\s*"margenDespues" DECIMAL\(6,\s*2\)/);
  for (const f of ["libro_precio_base_registrar", "libro_precio_ubicacion_registrar"]) {
    const desde = m.indexOf(`CREATE FUNCTION "${f}"`);
    assert.ok(desde !== -1, f);
    const cuerpo = m.slice(desde, m.indexOf("$fn$;", desde));
    assert.match(cuerpo, /v_margen_antes := OLD\."margen"/, `${f} guarda el margen de antes, NULL incluido`);
    assert.match(cuerpo, /OLD\."precio_venta" IS NOT DISTINCT FROM NEW\."precio_venta"\s+AND OLD\."margen" IS NOT DISTINCT FROM NEW\."margen"/, `${f}: un cambio solo de margen también es una versión`);
  }
  assert.match(m, /CREATE TRIGGER "PrecioVentaVersion_inmutable"\s+BEFORE UPDATE OR DELETE ON "PrecioVentaVersion"/);
  assert.match(m, /CREATE TRIGGER "PrecioVentaVersion_solo_su_captura"\s+BEFORE INSERT ON "PrecioVentaVersion"/);
  for (const f of ["libro_costo_base_insertar", "libro_costo_ubicacion_insertar"]) {
    const desde = m.indexOf(`CREATE OR REPLACE FUNCTION "${f}"`);
    assert.ok(desde !== -1, f);
    const cuerpo = m.slice(desde, m.indexOf("$fn$;", desde));
    assert.match(cuerpo, /"usuarioId"/, `${f} guarda el usuario`);
    assert.match(cuerpo, /"operacion"/, `${f} guarda la operación`);
  }
  assert.doesNotMatch(m, /DROP\s+(TABLE|COLUMN)|ALTER COLUMN[^;]*TYPE/i, "aditiva");
});
