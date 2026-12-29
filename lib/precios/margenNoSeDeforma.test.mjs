// Pruebas ESTRUCTURALES: candados sobre el código, no sobre valores.
//
// El defecto no era una fórmula mal escrita sino una escritura de más: el margen
// EFECTIVO se guardaba encima del CONFIGURADO. Una prueba de valores no lo
// detecta si mañana alguien vuelve a agregar esa asignación en otro lugar. Estas
// leen el fuente y fallan si el patrón reaparece.
//
// Se leen los archivos SIN comentarios: los comentarios de este repo describen
// justamente lo que ya no se hace, y matchearían falsos positivos.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const RAIZ = path.resolve(import.meta.dirname, "..", "..");

function leerSinComentarios(rel) {
  const src = fs.readFileSync(path.join(RAIZ, rel), "utf8");
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function archivosDe(dir, ext = [".js", ".jsx"]) {
  const salida = [];
  const caminar = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === "node_modules" || e.name === ".next") continue;
        caminar(p);
      } else if (ext.includes(path.extname(e.name))) {
        salida.push(p);
      }
    }
  };
  caminar(path.join(RAIZ, dir));
  return salida;
}

// Cuerpo de una función `const nombre = (…) => { … }` hasta su cierre, contando
// llaves. Suficiente para este archivo y evita depender de un parser.
function cuerpoDeFuncion(src, nombre) {
  const inicio = src.indexOf(`const ${nombre} =`);
  assert.notEqual(inicio, -1, `no se encontró ${nombre}`);
  const abre = src.indexOf("{", inicio);
  let nivel = 0;
  for (let i = abre; i < src.length; i++) {
    if (src[i] === "{") nivel++;
    else if (src[i] === "}") {
      nivel--;
      if (nivel === 0) return src.slice(inicio, i + 1);
    }
  }
  throw new Error(`no se cerró ${nombre}`);
}

const FORM = "components/productos/FormProducto.jsx";
// Desde el 2026-12-04 el CÁLCULO de lo que cambia al escribir costo, margen o
// venta vive acá, compartido con el MCP; el form lo llama desde sus onChange.
const FICHA = "lib/productos/formularioDeProducto.js";

// Cuerpo de una `export function nombre(…) { … }`, contando llaves.
function cuerpoDeFuncionDeclarada(src, nombre) {
  const inicio = src.indexOf(`export function ${nombre}(`);
  assert.notEqual(inicio, -1, `no se encontró ${nombre}`);
  const abre = src.indexOf("{", src.indexOf(")", inicio));
  let nivel = 0;
  for (let i = abre; i < src.length; i++) {
    if (src[i] === "{") nivel++;
    else if (src[i] === "}") {
      nivel--;
      if (nivel === 0) return src.slice(inicio, i + 1);
    }
  }
  throw new Error(`no se cerró ${nombre}`);
}

// ── 1. aplicarRedondeoVenta no toca el margen ────────────────────────────────

test("1. aplicarRedondeoVenta no escribe `margen`", () => {
  const cuerpo = cuerpoDeFuncion(leerSinComentarios(FORM), "aplicarRedondeoVenta");
  assert.ok(!/\bmargen\b/.test(cuerpo), "aplicarRedondeoVenta vuelve a mencionar margen");
});

test("1b. aplicarRedondeoVenta sí redondea precio_venta", () => {
  const cuerpo = cuerpoDeFuncion(leerSinComentarios(FORM), "aplicarRedondeoVenta");
  assert.ok(/precio_venta/.test(cuerpo));
  assert.ok(/redondear100/.test(cuerpo));
});

// ── 2. Solo onChangeVenta deriva margen desde un precio escrito ──────────────

test("2. solo escribir la venta deriva margen desde el precio (onChangeVenta → fichaConVenta)", () => {
  // Toda asignación de margen que se apoye en precio_venta / pv, en el form y
  // en la ficha compartida.
  const sospechosas = [];
  for (const rel of [FORM, FICHA]) {
    for (const m of leerSinComentarios(rel).matchAll(/margen:\s*([^,}\n]+)/g)) {
      if (/precio_venta|\bpv\b|pvR/.test(m[1])) sospechosas.push(`${rel}: ${m[0]}`);
    }
  }
  // La única derivación legítima vive en fichaConVenta y usa la variable `m`
  // calculada ahí; no debe existir ninguna otra expresión que arme el margen a
  // partir del precio en el mismo objeto.
  assert.deepEqual(sospechosas, [], `derivaciones de margen fuera de lugar: ${sospechosas.join(" | ")}`);

  const cuerpo = cuerpoDeFuncionDeclarada(leerSinComentarios(FICHA), "fichaConVenta");
  assert.ok(/pv \/ pc - 1/.test(cuerpo), "fichaConVenta debe seguir derivando el margen");
  // Y el form llega a ella desde onChangeVenta, no desde otro lado.
  const onChangeVenta = cuerpoDeFuncion(leerSinComentarios(FORM), "onChangeVenta");
  assert.ok(/fichaConVenta\(p, pv\)/.test(onChangeVenta), "onChangeVenta dejó de usar fichaConVenta");
  assert.equal(
    [...leerSinComentarios(FORM).matchAll(/fichaConVenta\(/g)].length,
    1,
    "fichaConVenta se llama desde más de un lugar del form"
  );
});

test("2b. ninguna otra función deriva margen del costo/venta", () => {
  const enElForm = [...leerSinComentarios(FORM).matchAll(/\/\s*pc\s*-\s*1|\/\s*precio_costo\s*-\s*1/g)];
  assert.equal(enElForm.length, 0, `el form volvió a derivar el margen por su cuenta (${enElForm.length})`);
  const enLaFicha = [...leerSinComentarios(FICHA).matchAll(/\/\s*pc\s*-\s*1|\/\s*precio_costo\s*-\s*1/g)];
  assert.equal(
    enLaFicha.length,
    1,
    `se esperaba 1 derivación (fichaConVenta), hay ${enLaFicha.length}`
  );
});

// ── 3. Nadie redondea a 100 con Math.round ───────────────────────────────────

test("3. ningún consumidor usa Math.round para redondear a 100", () => {
  const ofensores = [];
  for (const dir of ["app", "lib", "components"]) {
    for (const archivo of archivosDe(dir)) {
      if (archivo.includes(".test.")) continue;
      const src = fs
        .readFileSync(archivo, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      // Math.round(x / 100) * 100  → redondeo a 100 que puede bajar el precio.
      // No confundir con Math.round(x * 100) / 100, que es redondeo a centavos.
      if (/Math\.round\s*\([^)]*\/\s*100\s*\)\s*\*\s*100/.test(src)) {
        ofensores.push(path.relative(RAIZ, archivo));
      }
    }
  }
  assert.deepEqual(ofensores, [], `redondeo a 100 con Math.round en: ${ofensores.join(", ")}`);
});

// ── 4. Ninguna API deriva y persiste margen desde precio_venta/precio_costo ──

test("4. ninguna ruta de API arma `margen` a partir de los precios", () => {
  const ofensores = [];
  for (const archivo of archivosDe("app/api")) {
    const src = fs
      .readFileSync(archivo, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    for (const m of src.matchAll(/margen\s*[:=]\s*([^,;}\n]+)/g)) {
      if (/precio_venta|precio_costo|precioVenta|precioCosto/.test(m[1])) {
        ofensores.push(`${path.relative(RAIZ, archivo)} → ${m[0].trim()}`);
      }
    }
  }
  assert.deepEqual(ofensores, [], `APIs derivando margen: ${ofensores.join(" | ")}`);
});

// ── 5. Los consumidores usan el helper común ────────────────────────────────

test("5. los consumidores importan lib/precios/precioDesdeMargen", () => {
  // El editor de productos ya no calcula precios por su cuenta: delega la
  // propagación por costo en lib/precios/propagarCostoALocales, que es quien
  // importa el helper. Ese módulo entra a la lista en su lugar.
  //
  // La propagación ya no elige la regla por su cuenta: desde 2026-11-03 la elige
  // `ventaSegunRegla`, que comparten la propagación y aplicar una lista. Por eso
  // el que importa el helper es ese módulo, y la propagación tiene que delegar
  // en él (si no, volvería a haber dos lugares que eligen la regla).
  //
  // Desde el 2026-12-29 entre los dos está `reglaDeLaUbicacion`, que dice cuál es
  // la regla de cada ubicación: es la única que llama a `ventaSegunRegla`, y todos
  // los que ponen un precio por un costo nuevo —la ficha al recibir incluida— le
  // piden el precio a ella.
  const consumidores = [
    "components/productos/FormProducto.jsx",
    "lib/precios/ventaSegunRegla.js",
    "app/api/productos/precios/preview/route.js",
  ];
  for (const rel of consumidores) {
    const src = leerSinComentarios(rel);
    // Los módulos hermanos del helper lo importan como "./precioDesdeMargen.js";
    // el resto lo hace por ruta con carpeta.
    assert.ok(
      /precios\/precioDesdeMargen|\.\/precioDesdeMargen/.test(src),
      `${rel} no importa el helper común`
    );
  }
  assert.match(leerSinComentarios("lib/precios/reglaDeLaUbicacion.js"), /ventaSegunRegla\(\{/, "la regla de la ubicación no delega la cuenta");
  for (const rel of [
    "lib/precios/propagarCostoALocales.js",
    "app/api/proveedores/listas/[id]/aplicar/route.js",
    "lib/compras-proveedor/costoMaestro.js",
    "app/api/productos/precios/apply/route.js",
    "app/api/productos/import/apply/route.js",
  ]) {
    const src = leerSinComentarios(rel);
    assert.ok(/(precioDeLaRegla|ventasDeLasUbicaciones|propagarCostoALocales)\(/.test(src), `${rel} no le pide el precio a la regla de la ubicación`);
    assert.ok(!/ventaSegunRegla|precioDesdeMargen\(/.test(src), `${rel} volvió a elegir la regla por su cuenta`);
  }
});

test("5b. ya no quedan fórmulas costo×(1+margen/100) sueltas en los consumidores", () => {
  const consumidores = [
    "lib/compras-proveedor/costoMaestro.js",
    "app/api/productos/editar/[id]/route.js",
    "app/api/productos/precios/preview/route.js",
  ];
  for (const rel of consumidores) {
    const src = leerSinComentarios(rel);
    assert.ok(
      !/\(\s*1\s*\+\s*\w*[Mm]argen\w*\s*\/\s*100\s*\)/.test(src),
      `${rel} todavía repite la fórmula a mano`
    );
  }
});

// ── 6. la propagación por costo no cae a margen 0 ───────────────────────────
//
// La propagación depósito→locales vivía duplicada: una copia en el editor de
// productos y otra en el flujo de compras. Esa duplicación es lo que permitió que
// los dos caminos divergieran —por edición se propagaba a todos los locales y por
// compra solo al que compraba— y dejó locales vendiendo bajo costo. Ahora hay un
// único módulo y los candados apuntan ahí.

// Desde 2026-11-03 la elección de regla vive en `ventaSegunRegla` (la comparten
// la propagación y aplicar una lista), así que la compuerta se mira ahí y la
// propagación tiene que limitarse a escribir lo que esa función devolvió.

test("6. la elección de regla no usa el fallback `margen ?? 0`", () => {
  const cuerpo = leerSinComentarios("lib/precios/ventaSegunRegla.js");

  assert.ok(!/margen\w*\s*\?\?\s*0/i.test(cuerpo), "sigue el fallback a margen 0");
  assert.ok(!/:\s*0\s*;/.test(cuerpo.match(/const margenConfigurado[\s\S]{0,240}/)?.[0] || ""),
    "sigue habiendo un 0 como margen por defecto");
  assert.ok(/hayReglaAutomatica/.test(cuerpo), "debe usar la compuerta común");
  assert.ok(!/Math\.round/.test(cuerpo), "no debe redondear con Math.round");
  assert.ok(!/Math\.round/.test(leerSinComentarios("lib/precios/propagarCostoALocales.js")),
    "la propagación no debe redondear con Math.round");
});

test("6b. sin regla automática, propagarCostoALocales no escribe precio_venta", async () => {
  const cuerpo = leerSinComentarios("lib/precios/propagarCostoALocales.js");
  // Una sola asignación, condicionada a que la regla de la ubicación dé un precio
  // (`ventasDeLasUbicaciones` no devuelve la fila que no cambia).
  const asignaciones = [...cuerpo.matchAll(/data\.precio_venta\s*=/g)];
  assert.equal(asignaciones.length, 1, "una sola asignación: el precio lo decide ventasDeLasUbicaciones");
  assert.ok(/if \(venta !== undefined && [^\n]*\) data\.precio_venta = venta;/.test(cuerpo), "asignación sin condición");

  // Corriendo, y no solo leyendo: sin % ni en el local ni en la ficha, llega el
  // costo y el precio queda; y se avisa que quedó por debajo.
  const { propagarCostoALocales } = await import("./propagarCostoALocales.js");
  const escrito = [];
  const db = {
    productoLocal: {
      findMany: async () => [{ id: 7, localId: 2, margen: null, reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null, precio_costo: "1000.00", precio_venta: "1300.00" }],
      update: async (a) => escrito.push(a),
    },
  };
  const ficha = { id: 1, precio_costo: "1000.00", precio_venta: "1300.00", margen: null, redondeo_100: true, unidad_medida: "unidad", factor_pack: 1, es_combo: false, modalidad: null, creadoEnLocalId: null };
  const r = await propagarCostoALocales(db, { ficha, costo: 1500, duenoLocalId: 1 });
  assert.deepEqual(escrito.map((e) => e.data), [{ precio_costo: 1500 }]);

  // Y la función no da precio sin regla, en ninguna de las dos ramas.
  const { ventaSegunRegla } = await import("./ventaSegunRegla.js");
  for (const sinRegla of [
    { costo: 1000, margenLocal: null, margenBase: null },
    { costo: 1000, margenLocal: 0, margenBase: 30 },
    { costo: 1000, reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: null, margenLocal: 30 },
  ]) {
    const v = ventaSegunRegla(sinRegla);
    assert.equal(v.aplica, false, JSON.stringify(sinRegla));
    assert.equal(v.precioVenta, null, JSON.stringify(sinRegla));
  }
});

test("6e. la regla de recargo NO lee ningún margen", () => {
  // Importa `redondear100` de precioDesdeMargen —el redondeo es compartido—
  // pero no puede LEER un margen: ni el del local ni el de la ficha.
  const cuerpo = leerSinComentarios("lib/precios/recargoFijoUnidad.js");
  assert.ok(!/\.margen\b/.test(cuerpo), "no debe leer el campo margen de ningún registro");
  assert.ok(!/margenConfigurado/.test(cuerpo), "no debe usar el margen configurado");
  assert.ok(!/margenBase/.test(cuerpo), "no debe usar el margen de la ficha");
});

test("6f. en modo recargo, la propagación no cae al margen", async () => {
  // La rama de recargo vuelve ANTES de resolver ningún margen: si mañana alguien
  // la saca, el modo recargo empezaría a heredar el margen de la fila o de la
  // ficha. Se afirma corriendo, no leyendo: con un recargo inválido y márgenes
  // de sobra, no hay precio.
  const { ventaSegunRegla } = await import("./ventaSegunRegla.js");
  const conRecargo = ventaSegunRegla({
    costo: 40260, reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 300,
    margenLocal: 10.14, margenBase: 30, unidadMedida: "cajon", factorPack: 10,
  });
  assert.equal(conRecargo.margenConfigurado, null, "en modo recargo el margen configurado debe quedar en null");
  assert.equal(conRecargo.precioVenta, 43260, "en modo recargo el precio sale del recargo por unidad");
  const recargoInvalido = ventaSegunRegla({
    costo: 40260, reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: null, margenLocal: 10.14, margenBase: 30,
  });
  assert.equal(recargoInvalido.aplica, false, "un recargo inválido cayó al margen");
});

test("6c. el editor delega la propagación en el módulo común", () => {
  const src = leerSinComentarios("app/api/productos/editar/[id]/route.js");
  assert.ok(/propagarCostoALocales/.test(src), "el editor debe delegar, no recalcular");
  assert.ok(!/data\.precio_venta\s*=/.test(src.slice(src.indexOf("async function syncFromBaseToLocales"), src.indexOf("export async function PUT"))),
    "el editor no debe volver a calcular precios por su cuenta");
});

test("6d. el flujo de compras propaga a TODAS las ubicaciones, no solo a la que compra", () => {
  const src = leerSinComentarios("lib/compras-proveedor/costoMaestro.js");
  assert.ok(/propagarCostoALocales/.test(src),
    "actualizarCostoRealProducto debe propagar el costo a todas las ubicaciones");
});
