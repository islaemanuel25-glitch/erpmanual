// SI EL LECTOR DEVUELVE LOS RENGLONES VACÍOS, SE REINTENTA SOLO ANTES DE AVISAR.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/lector/renglonesVaciosSeReintentan.test.mjs
//
// ── EL CASO, DE PRODUCCIÓN (DYSSA #893, 2026-12-03) ──────────────────────
//
// Emanuel tocó "Volver a leer el papel" y la pantalla dijo "El lector dice ver
// 9 productos y transcribió 0": los nueve renglones volvieron con la
// descripción y sin un solo número. Pasó tres veces con ese papel, y cinco de
// 153 en las llamadas guardadas antes. Regla de Emanuel: antes de mostrar nada
// se reintenta —primero el mismo modelo, después el respaldo, tres llamadas en
// total— y el aviso queda solo para cuando fallan todas (`cadena.js`).
//
// ── DE DÓNDE SALE CADA RESPUESTA ──────────────────────────────────────────
//
// La vacía es la respuesta cruda de la llamada 365 de `LlamadaLector`, la que
// Emanuel vio fallar, copiada tal cual (`dyssa893RenglonesVacios.fixture.json`).
// La buena es la que dio Flash con la foto derecha en la medición del mismo día
// (contenedor descartable, sin escribir): los nueve renglones con su interno
// por unidad y el costo sin IVA. Las dos pasan por el lector de Gemini de
// verdad, con el `fetch` simulado.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { crearLectorGemini } from "./gemini.js";
import { leerConCadena, POR_QUE_PASO_SIN_RENGLONES, TOPE_DE_LLAMADAS_SIN_RENGLONES } from "./cadena.js";
import { lecturaSinRenglonesLeidos } from "./contrato.js";
import { pasarPorLaPuerta, ESTADO } from "./puerta.js";
import { verificarLecturaInterpretada } from "./lecturaInterpretada.js";
import { motivoDeEscalada } from "./escalada.js";

const VACIA = fs.readFileSync(new URL("./dyssa893RenglonesVacios.fixture.json", import.meta.url), "utf8").trim();

const renglon = (codigoProveedor, descripcion, cantidad, precioImpreso, importeImpreso, internoUnitario = null, bonificacion = null) => ({
  codigoProveedor,
  descripcion,
  cantidad,
  enQueViene: "Unidades",
  precioImpreso,
  ...(bonificacion ? { bonificacion } : {}),
  importeImpreso,
  ...(internoUnitario ? { internoUnitario } : {}),
  costoFinal: Math.round((importeImpreso + cantidad * (internoUnitario ?? 0)) * 100) / 100,
  tipo: "MERCADERIA",
});

const BUENA = JSON.stringify({
  identidad: {},
  lineas: [
    renglon("90000005688", "SUSSEX RC CLASICO MAS BLANCO 50X3X10", 50, 1849.48, 92474.25),
    renglon("50000010027", "AMARGO OBRERO 19 950MLX12", 36, 3414.92, 122937.21, 585.61),
    renglon("5000013909", "1882 FERNET CON COLA S/TACC 473MLX6X4", 4, 10422.77, 41691.08, 532.07),
    renglon("5000013179", "GANCIA AMERICANO 950MLX12", 12, 5393.97, 64727.69, 925),
    renglon("1000043316", "PREFERIDO PAN RALLADO 500GRX20", 20, 1548.04, 30960.75),
    renglon("1000043311", "GALLO ARROZ PARBOIL BOLSA 500GRX10", 10, 1143.4, 11434.02),
    renglon("31100001030", "DURACELL PILA ALC AAA x 12 TIRA - COD NUEVO", 4, 13120.91, 52483.65),
    renglon("31100001028", "DURACELL PILA ALCALINA AA TIRA X 12", 4, 13120.91, 52483.65),
    renglon("5000013179", "(P) GANCIA AMERICANO 950MLX12", 12, 5393.97, 58254.92, 925, 10),
  ],
  pie: { interno: 45410.24, total: 572857.47 },
  lineasEnElPapel: 9,
  hayTotalImpreso: true,
  discriminaImpuestos: false,
  explicacion: "Presupuesto de Dyssa sin IVA: el importe más el impuesto interno por unidad.",
});

/** Una respuesta de `generateContent` con este texto adentro. */
const deGoogle = (texto) => ({
  ok: true,
  status: 200,
  json: async () => ({
    candidates: [{ finishReason: "STOP", content: { parts: [{ text: texto }] } }],
    usageMetadata: { promptTokenCount: 4200, candidatesTokenCount: 900 },
  }),
});

/** Titular y respaldo de verdad, contestando en orden lo que se les da. */
function cadenaQueContesta(respuestas) {
  const pedidos = [];
  const fetchImpl = async (url) => {
    pedidos.push(url);
    const texto = respuestas[pedidos.length - 1];
    if (texto === undefined) throw new Error("una llamada de más");
    return deGoogle(texto);
  };
  const env = { GEMINI_API_KEY: "x" };
  return {
    pedidos,
    cadena: {
      titular: { ok: true, lector: crearLectorGemini({ env, fetchImpl }) },
      respaldo: { ok: true, lector: crearLectorGemini({ env: { ...env, GEMINI_MODELO: "gemini-3.5-flash" }, fetchImpl }) },
      respaldoInutil: false,
    },
  };
}

const FOTO = [{ mime: "image/jpeg", bytes: Buffer.from("x") }];
const leer = (cadena) => leerConCadena({ cadena, archivos: FOTO, receta: { interpretada: true, explicaciones: [] }, env: {} });

test("LA FORMA REAL DE LOS RENGLONES VACÍOS es una lectura sin renglones leídos, y la buena no", async () => {
  const vacia = await leer(cadenaQueContesta([VACIA, VACIA, VACIA]).cadena);
  // La de la llamada 365 tiene los nueve renglones, todos sin números.
  assert.equal(JSON.parse(VACIA).lineas.length, 9);
  assert.ok(JSON.parse(VACIA).lineas.every((l) => l.cantidad === undefined && l.importeImpreso === undefined));
  assert.equal(lecturaSinRenglonesLeidos(vacia.lectura), true);
  const buena = await leer(cadenaQueContesta([BUENA]).cadena);
  assert.equal(lecturaSinRenglonesLeidos(buena.lectura), false);
});

test("VACÍA LA PRIMERA Y BIEN LA SEGUNDA: el mismo modelo la relee y el papel queda leído y cerrado", async () => {
  const { cadena, pedidos } = cadenaQueContesta([VACIA, BUENA]);
  const r = await leer(cadena);
  assert.equal(r.ok, true);
  assert.equal(pedidos.length, 2, "una sola relectura");
  assert.ok(pedidos.every((u) => u.includes("gemini-3.6-flash")), "las dos al titular");
  assert.equal(r.usoRespaldo, false);
  assert.equal(r.lectura.lineas.length, 9);
  // Las dos llamadas a la bitácora, que es lo que cuenta la cuota.
  assert.equal(r.intentos.length, 2);
  assert.ok(r.intentos.every((i) => i.ok === true));
  // Y el comprobante queda leído y cerrado a un centavo.
  const v = verificarLecturaInterpretada(r.lectura);
  assert.equal(v.cierra, true);
  assert.ok(Math.abs(v.diferenciaCentavos) <= 1);
  const puerta = pasarPorLaPuerta({ lectura: r.lectura, receta: { interpretada: true, explicacion: null, tipoComprobante: "SIN_FACTURA" } });
  assert.equal(puerta.estado, ESTADO.CARGADO);
});

test("VACÍAS LAS DOS DEL TITULAR: la tercera es del respaldo, y si lee, queda la del respaldo", async () => {
  const { cadena, pedidos } = cadenaQueContesta([VACIA, VACIA, BUENA]);
  const r = await leer(cadena);
  assert.equal(pedidos.length, 3);
  assert.match(pedidos[2], /gemini-3\.5-flash/, "la tercera, al respaldo");
  assert.equal(r.usoRespaldo, true);
  assert.equal(r.porQuePaso, POR_QUE_PASO_SIN_RENGLONES);
  assert.equal(r.intentos.length, 3);
  assert.equal(verificarLecturaInterpretada(r.lectura).cierra, true);
});

test("VACÍAS LAS TRES: no hay cuarta llamada, y recién ahí se muestra el aviso", async () => {
  const { cadena, pedidos } = cadenaQueContesta([VACIA, VACIA, VACIA]);
  const r = await leer(cadena);
  assert.equal(TOPE_DE_LLAMADAS_SIN_RENGLONES, 3);
  assert.equal(pedidos.length, 3, "el tope son tres en total");
  assert.equal(r.intentos.length, 3);
  assert.equal(lecturaSinRenglonesLeidos(r.lectura), true);
  const puerta = pasarPorLaPuerta({ lectura: r.lectura, receta: { interpretada: true, explicacion: null, tipoComprobante: null } });
  assert.equal(puerta.estado, ESTADO.MAL_LEIDO);
});

test("EL TOPE ES DE TODA LA LECTURA: con las tres gastadas no se llama al grande, ni se pide otra lectura", async () => {
  const { cadena } = cadenaQueContesta([VACIA, VACIA, VACIA]);
  const r = await leer(cadena);
  const puerta = pasarPorLaPuerta({ lectura: r.lectura, receta: { interpretada: true } });
  assert.equal(motivoDeEscalada({ resultado: r, puerta }), null, "el grande sería la cuarta");
  assert.equal(motivoDeEscalada({ resultado: r, puerta, sinExplicacion: true }), null, "tampoco por falta de receta");
  // CONTRAPRUEBA: una sola llamada vacía —sin la cadena nueva— sí escalaba.
  const una = { ...r, intentos: r.intentos.slice(0, 1) };
  assert.notEqual(motivoDeEscalada({ resultado: una, puerta }), null);
  // Y la ruta no le pide otra lectura entera a una que volvió sin renglones.
  const ruta = fs
    .readFileSync(new URL("../../../../app/api/compras-proveedor/comprobantes/leer/[id]/route.js", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  assert.match(ruta, /if \(!escalada\.llamo && quedoCorta\(resultado\) && !lecturaSinRenglonesLeidos\(resultado\.lectura\)\)/);
});

test("UNA LECTURA QUE TRAE SUS RENGLONES NO SE RELEE: una sola llamada", async () => {
  const { cadena, pedidos } = cadenaQueContesta([BUENA]);
  const r = await leer(cadena);
  assert.equal(pedidos.length, 1);
  assert.equal(r.intentos.length, 1);
});
