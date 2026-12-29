// Candados de la historia del precio y del deshacer de un cambio de costo y
// precio (tanda 10 del relevamiento, 2026-12-06).
//
// Lo que defienden:
//  · la regla de volver atrás, serie por serie (`restauracionDeVersiones`,
//    reescrita tras la auditoría sobre 10530898): cada serie —la ficha y cada
//    ubicación— vuelve al antes de la operación, NULL incluido; un cambio
//    posterior en la ficha saltea el producto; uno en una ubicación hace que
//    ESA conserve lo suyo y las demás vuelvan; lo que la operación no tocó no
//    se escribe; un local solo vuelve lo suyo y sin el costo;
//  · que el deshacer escriba por su ruta, directo, y no por el editor (cuya
//    propagación del costo pisaba los precios propios de los locales);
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
  TEXTO_CONSERVA,
  cambiosDelProducto,
  huellaDeUnItem,
  huellaDelDeshacer,
  restauracionDeVersiones,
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
const { HEREDA, PROPIO } = ESTADO_UBICACION;
const deOP = (c) => c.operacion === OP;
const vuelta = (versiones, extra = {}) => restauracionDeVersiones({ esDe: deOP, versiones, ...extra });

test("cada serie vuelve al antes de la operación: la ficha con su margen, la ubicación con su precio", () => {
  assert.deepEqual(vuelta(versionesDelSuelto()), {
    vuelve: true,
    base: { precio_costo: 1000, precio_venta: 1300, margen: 30 },
    // La ubicación tenía 1300 propio y heredaba el margen (NULL → NULL: no se escribe).
    ubicaciones: [{ productoLocalId: 10, localId: 3, data: { precio_venta: 1300 }, estado: { venta: PROPIO, margen: HEREDA, costo: null } }],
    conservan: [],
  });
});

test("un cambio posterior de otra operación en la FICHA saltea el producto, y dice cuál fue", () => {
  const v = versionesDelSuelto();
  v.costoBase.push(costoBase(9, "CAMBIO", "1500", OTRA));
  const r = vuelta(v);
  assert.equal(r.vuelve, false);
  assert.equal(r.motivo, MOTIVO_SALTEO.POSTERIOR);
  assert.equal(r.posterior.version, "9");
  assert.equal(r.posterior.operacion, OTRA);
});

test("EL CASO DE LA AUDITORÍA: un local que después se puso su propio precio lo CONSERVA, y la ficha vuelve igual", () => {
  // Hasta 10530898 el plan no miraba esta ubicación (era de otro local) y el
  // editor la pisaba al propagar el costo.
  const v = versionesDelSuelto();
  v.venta.push(venta(9, 10, "1700", "1800", OTRA));
  const r = vuelta(v);
  assert.equal(r.vuelve, true);
  assert.deepEqual(r.base, { precio_costo: 1000, precio_venta: 1300, margen: 30 });
  assert.deepEqual(r.ubicaciones, [], "la ubicación 10 no se escribe");
  assert.equal(r.conservan.length, 1);
  assert.deepEqual([r.conservan[0].productoLocalId, r.conservan[0].localId, r.conservan[0].campo, r.conservan[0].posterior.version], [10, 3, "venta", "9"]);
});

test("el costo y el precio de una ubicación son series distintas: conserva el precio que cambió después, y el costo vuelve", () => {
  const v = versionesDelSuelto();
  v.costoUbicacion.push(costoUbic(4, "1000"), costoUbic(5, "1234", OP));
  v.venta.push(venta(9, 10, "1700", "2100", OTRA));
  const r = vuelta(v);
  assert.deepEqual(r.ubicaciones.map((u) => [u.productoLocalId, u.data, u.estado]), [[10, { precio_costo: 1000 }, { venta: null, margen: null, costo: PROPIO }]]);
  assert.deepEqual(r.conservan.map((u) => [u.productoLocalId, u.campo]), [[10, "venta"]]);
  // Y al revés: un costo posterior en la ubicación conserva el costo, y el precio vuelve.
  const w = versionesDelSuelto();
  w.costoUbicacion.push(costoUbic(4, "1000"), costoUbic(5, "1234", OP), costoUbic(9, "1500", OTRA));
  const s = vuelta(w);
  assert.deepEqual(s.ubicaciones.map((u) => [u.productoLocalId, u.data]), [[10, { precio_venta: 1300 }]]);
  assert.deepEqual(s.conservan.map((u) => [u.productoLocalId, u.campo]), [[10, "costo"]]);
});

test("un cambio posterior de la MISMA operación no frena (la ficha y después cada ubicación)", () => {
  const v = versionesDelSuelto();
  v.venta.push(venta(8, 11, "1500", "1900", OP));
  const r = vuelta(v);
  assert.equal(r.vuelve, true);
  assert.deepEqual(r.ubicaciones.map((u) => [u.productoLocalId, u.data.precio_venta]), [[10, 1300], [11, 1500]]);
});

test("lo que la operación no tocó no se escribe: un local creado después, que hereda, sigue heredando", () => {
  const v = versionesDelSuelto();
  // Ubicación 12, creada después de la operación, heredando (sin precio propio).
  v.costoUbicacion.push({ ...costoBase(20, "ALTA", null), productoLocalId: 12, localId: 4 });
  const r = vuelta(v);
  assert.deepEqual(r.ubicaciones.map((u) => u.productoLocalId), [10]);
  assert.deepEqual(r.conservan, [], "una serie que la operación no tocó no tiene posterior que conservar");
});

test("el margen que otra versión de la MISMA operación cambió en la serie también vuelve, al de antes de la primera", () => {
  // La forma real del editor (sección 1 de la prueba de base): el precio del
  // depósito con el margen sin tocar y, después, la alineación que le escribe
  // el margen de la ficha (NULL → 30) sin cambiar el precio.
  const v = versionesDelSuelto();
  v.venta.push(venta(8, 10, "1700", "1700", OP, null, "30"));
  assert.deepEqual(vuelta(v).ubicaciones[0].data, { precio_venta: 1300, margen: null });
});

test("un local que no administra la ficha: solo su ubicación, sin el costo y sin la ficha", () => {
  const v = versionesDelSuelto();
  v.costoUbicacion.push(costoUbic(4, "800"), costoUbic(7, "900", OP));
  v.venta.push(venta(8, 11, "1500", "1900", OP));
  const r = vuelta(v, { conFicha: false, soloLocalId: 3, conCostoDeUbicacion: false });
  assert.deepEqual(r.base, {});
  // La ubicación 11 también es del local 3 en estas filas (`venta` pone localId 3).
  assert.deepEqual(r.ubicaciones.map((u) => [u.productoLocalId, u.data]), [[10, { precio_venta: 1300 }], [11, { precio_venta: 1500 }]]);
  assert.equal(vuelta(v, { conFicha: false, soloLocalId: 99, conCostoDeUbicacion: false }), null, "en un local que la operación no tocó, no hay nada");
});

test("si la operación no tocó nada de lo que se mira, null; sin el costo de antes en la ficha, no se inventa", () => {
  assert.equal(restauracionDeVersiones({ esDe: (c) => c.operacion === "masivo:999", versiones: versionesDelSuelto() }), null);
  const v = { costoBase: [costoBase(5, "CAMBIO", "1234", OP)], costoUbicacion: [], venta: [venta(6, null, "1300", "1700", OP)] };
  assert.deepEqual(vuelta(v), { vuelve: false, motivo: MOTIVO_SALTEO.SIN_HISTORIA });
});

test("estado de una ubicación: venta NULL o cero y margen NULL es que heredaba; el costo, por la versión anterior", () => {
  const una = (venta = [], costoUbicacion = []) => vuelta({ costoBase: [], costoUbicacion, venta }).ubicaciones[0];
  assert.deepEqual(una([venta(7, 10, null, "1800", OP, null, "38.46")]).estado, { venta: HEREDA, margen: HEREDA, costo: null });
  assert.deepEqual(una([venta(7, 10, null, "1800", OP, null, "38.46")]).data, { precio_venta: null, margen: null }, "vuelve a NULL: a heredar");
  assert.equal(una([venta(7, 10, "0", "1800", OP)]).estado.venta, HEREDA, "cero no es un precio: precioDeLaUbicacion hereda");
  assert.deepEqual(una([venta(7, 10, "1600", "1900", OP, "55", "90")]).estado, { venta: PROPIO, margen: PROPIO, costo: null });
  assert.equal(una([venta(7, 10, "1600", "1900", OP, null, "90")]).estado.margen, HEREDA, "por campo: precio propio y margen heredado");
  assert.deepEqual(una([], [costoUbic(2, null), costoUbic(5, "900", OP)]).estado.costo, HEREDA);
  assert.deepEqual(una([], [costoUbic(2, "800"), costoUbic(5, "900", OP)]).data, { precio_costo: 800 });
  assert.deepEqual(una([], [costoUbic(5, "900", OP)]).data, { precio_costo: null }, "en una ubicación, sin versión anterior es que heredaba");
});

test("la previsualización dice, por ubicación, si vuelve a heredar o a lo propio", () => {
  assert.equal(textoDeLaUbicacion({ venta: HEREDA, margen: HEREDA, costo: null }), "Vuelve a heredar el precio y el margen de la ficha.");
  assert.equal(textoDeLaUbicacion({ venta: PROPIO, margen: PROPIO, costo: null }), "Vuelve a tener propios el precio y el margen.");
  assert.equal(textoDeLaUbicacion({ venta: PROPIO, margen: HEREDA, costo: HEREDA }), "Vuelve a heredar el margen y el costo de la ficha; vuelve a tener propio el precio.");
  assert.equal(textoDeLaUbicacion({ venta: HEREDA, margen: HEREDA, costo: null, posterior: { version: "9" } }), TEXTO_CONSERVA);
});

test("el POST del deshacer: solo dentro del deshacer del chat, recalcula el plan en su transacción y escribe solo lo de la historia", () => {
  const t = fuente("app/api/productos/precios/deshacer/route.js");
  const post = t.slice(t.indexOf("export async function POST("));
  assert.ok(post.length > 0);
  const guardia = post.indexOf("store?.origen === ORIGEN_PRECIO.MCP && esOperacionDeshacer(store?.operacionDePrecio)");
  assert.ok(guardia !== -1, "exige el origen MCP y una operación de deshacer, sacados del contexto del pedido");
  const escritura = post.indexOf("tx.productoLocal.update(");
  assert.ok(escritura !== -1 && guardia < post.indexOf("ERROR_HERENCIA_SOLO_DESDE_EL_DESHACER") && guardia < escritura, "la guardia va antes de escribir");
  assert.match(post, /SELECT id FROM "ProductoBase" WHERE id = \$\{productoBaseId\} FOR UPDATE/, "bloquea la ficha");
  assert.match(post, /planDelDeshacer\(tx,\s*\{[^}]*productoBaseIds:\s*\[productoBaseId\]/, "el plan se recalcula en la transacción, para ese producto");
  assert.match(post, /JSON\.stringify\(huellaDeUnItem\(item\)\)\s*!==\s*esperado/, "y si no es el que se vio, no escribe");
  assert.match(post, /tx\.productoBase\.update\(\{\s*where:\s*\{\s*id:\s*productoBaseId\s*\},\s*data:\s*item\.base\.data\s*\}\)/, "la ficha: lo que salió de la historia");
  assert.match(post, /tx\.productoLocal\.update\(\{\s*where:\s*\{\s*id:\s*u\.productoLocalId\s*\},\s*data:\s*u\.data\s*\}\)/, "cada ubicación: lo que salió de la historia");
  assert.doesNotMatch(post, /body\?\.(precio|margen|costo|data)/, "ningún valor viene del cuerpo");
  assert.doesNotMatch(post, /propagarCostoALocales/, "no propaga: cada fila vuelve a lo suyo");
  assert.match(post, /declararContextoDePrecio\(tx,\s*\{\s*origen:\s*ORIGEN_PRECIO\.DESHACER,\s*operacion:\s*deshacer/);
  assert.match(post, /declararOrigenDeCosto\(tx,\s*\{\s*origen:\s*ORIGEN_COSTO\.DESHACER_CAMBIO_PRECIO/);
});

test("el deshacer del chat escribe por el POST, con la huella de lo que se vio, y NO por el editor", () => {
  const t = fuente("lib/mcp/herramientasEscritura.js");
  const desde = t.indexOf('nombre: "deshacer_cambio_precio"');
  assert.ok(desde !== -1);
  const herramienta = t.slice(desde, t.indexOf("\n  },\n", desde));
  assert.match(herramienta, /consultar\(rutaDeshacerAplicar,[\s\S]*esperado:\s*huellaDeUnItem\(item\)/);
  assert.doesNotMatch(herramienta, /editarFicha\(/, "el editor propaga el costo a todas las ubicaciones y pisa los precios propios");
});

test("el libro de costos guarda el estado: el antes es la versión anterior, y solo cuentan las que cambiaron el costo", () => {
  const cambios = cambiosDelProducto({
    costoBase: [costoBase(1, "PUNTO_CERO", "900"), costoBase(2, "CAMBIO", "950", null, ["nombre"]), costoBase(3, "CAMBIO", "1000", OP)],
    costoUbicacion: [],
    venta: [],
  });
  assert.deepEqual(cambios.map((c) => [c.version, c.antes, c.despues]), [["3", 950, 1000]]);
});

test("la huella cambia si cambia la ficha, una ubicación, una que conserva, o lo que frena a un salteado", () => {
  const u = { productoLocalId: 10, ahora: { costo: 1, venta: 2, margen: null }, vuelveA: { costo: 1, venta: 3, margen: null }, venta: PROPIO, margen: HEREDA, costo: null };
  const item = { productoId: 1, base: { ahora: { costo: 1, venta: 2, margen: 30 }, vuelveA: { costo: 3, venta: 4, margen: 30 } }, ubicaciones: [u], conservan: [] };
  const plan = { items: [item], salteados: [{ productoId: 2, motivo: "X", posterior: { version: "9" } }], enOtrasUbicaciones: 0 };
  const h = JSON.stringify(huellaDelDeshacer(plan));
  const con = (i) => JSON.stringify(huellaDelDeshacer({ ...plan, items: [i] }));
  assert.notEqual(con({ ...item, base: { ...item.base, ahora: { costo: 1, venta: 5, margen: 30 } } }), h);
  assert.notEqual(con({ ...item, ubicaciones: [{ ...u, ahora: { costo: 1, venta: 9, margen: null } }] }), h, "un local que cambió su precio desde la vista previa");
  assert.notEqual(con({ ...item, conservan: [{ productoLocalId: 11, campo: "venta", posterior: { version: "12" } }] }), h);
  assert.notEqual(JSON.stringify(huellaDelDeshacer({ ...plan, salteados: [{ ...plan.salteados[0], posterior: { version: "10" } }] })), h);
  assert.deepEqual(huellaDelDeshacer(plan).items[0], huellaDeUnItem(item), "la del plan y la que compara el POST son la misma");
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
  const PERMITIDAS = new Set(["activo", "precio_venta_suelto", "codigo_barra_propio", "precioRevisadoAt"]);
  const directas = ["productoBase", "productoLocal"].flatMap((m) =>
    ["update(", "updateMany(", "create(", "upsert(", "createMany("].flatMap((w) => llamadas(t, `prisma.${m}.${w}`))
  );
  // Eran cinco: las dos que tocan varias ubicaciones a la vez (activo y precio
  // revisado) van por `escribir` desde el 2026-12-27, que toma la ficha antes. Y
  // la regla del depósito también (2026-12-29): se guarda junto con lo que mueve.
  // Quedan el código de barras propio y el precio del suelto.
  assert.ok(directas.length >= 2,`se encontraron las escrituras directas (${directas.length})`);
  assert.ok(!directas.some((d) => /updateMany\(\{\s*where: \{ (baseId \}|id: \{ in)/.test(d)), "una escritura de varias ubicaciones sin tomar la ficha");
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
