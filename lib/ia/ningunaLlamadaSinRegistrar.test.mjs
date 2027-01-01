// NINGUNA LLAMADA A GEMINI SALE SIN QUEDAR REGISTRADA, Y CADA UNA GUARDA SU COSTO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/ia/ningunaLlamadaSinRegistrar.test.mjs
//
// ── EL CASO (Emanuel, 2026-12-03) ─────────────────────────────────────────
//
// Emanuel cargó saldo en Google tres veces sin saber cuánto le cobraba cada
// lectura, y el 2026-12-03 el saldo se terminó: unas cien lecturas de prueba,
// desde contenedores descartables, habían llamado al lector sin dejar rastro.
// `pedirJson` ya reservaba en el contador antes de salir; el lector de
// comprobantes no —las rutas escribían la bitácora después, con lo que les
// volvía—, así que cualquier script que lo usara directo gastaba a ciegas.
//
// Decisión de Emanuel: toda llamada, de la app o de una prueba, pasa por el
// mismo contador y la misma bitácora, cuenta contra el tope y guarda sus tokens
// y su costo. Que sea código, no una regla escrita. Esto lo fija:
//
//   1. un censo: en todo el repo, solo dos lugares llaman a `generateContent`,
//      y los dos reservan ANTES de salir;
//   2. el comportamiento: cada llamada deja su fila con tokens y costo, sin
//      cupo no sale, y la ruta completa esa fila en vez de escribir otra.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { crearLectorGemini, crearInterpreteGemini } from "../compras-proveedor/comprobante/lector/gemini.js";
import { leerConCadena } from "../compras-proveedor/comprobante/lector/cadena.js";
import { guardarEnLaBitacora } from "../compras-proveedor/comprobante/lector/medicionDeLaLlamada.js";
import { contadorEnMemoria } from "./contadorDeIa.js";
import { pedirJson } from "./salidaEstructurada.js";
import { costoMicroUsd, precioDelModelo } from "./precioDeGemini.js";

const sinComentarios = (texto) => texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const fuente = (ruta) => sinComentarios(fs.readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8"));

// ══════════════════════════════════════════════════════════════════════════
// 1. EL CENSO
// ══════════════════════════════════════════════════════════════════════════

test("EN TODO EL REPO, SOLO DOS LUGARES LLAMAN A GEMINI: el lector y pedirJson", () => {
  const salida = execFileSync(
    "git",
    ["grep", "-l", "--untracked", "generateContent", "--", "lib", "app", "components", "scripts", "instrumentation.js"],
    { encoding: "utf8", cwd: new URL("../../", import.meta.url) }
  );
  const conLlamada = salida
    .split("\n")
    .filter(Boolean)
    .filter((f) => !f.endsWith(".test.mjs"))
    .filter((f) => /fetch\w*\([^)]*generateContent/.test(fuente(f)) || /generateContent`,\s*\{/.test(fuente(f)));
  assert.deepEqual(conLlamada.sort(), ["lib/compras-proveedor/comprobante/lector/gemini.js", "lib/ia/salidaEstructurada.js"]);
});

test("EL LECTOR RESERVA ANTES DE SALIR: la red solo se toca desde consultarGemini, después de reservar", () => {
  const g = fuente("lib/compras-proveedor/comprobante/lector/gemini.js");
  // La llamada a la red vive en consultarGeminiSinMedir, y a ésa solo la llama consultarGemini.
  const usos = [...g.matchAll(/consultarGeminiSinMedir\(/g)].map((m) => m.index);
  const definicion = g.indexOf("async function consultarGeminiSinMedir(");
  const llamadas = usos.filter((i) => i !== definicion + "async function ".length);
  assert.equal(llamadas.length, 1, "consultarGeminiSinMedir se llama desde un solo lugar");
  const cuerpo = g.slice(g.indexOf("export async function consultarGemini("), g.indexOf("async function consultarGeminiSinMedir("));
  assert.ok(cuerpo.includes("consultarGeminiSinMedir("), "y ese lugar es consultarGemini");
  assert.ok(cuerpo.indexOf("cuenta.reservar(") > -1, "consultarGemini reserva");
  assert.ok(cuerpo.indexOf("cuenta.reservar(") < cuerpo.indexOf("consultarGeminiSinMedir("), "y reserva ANTES de salir");
  assert.match(cuerpo, /if \(!reserva\.ok\) return/, "sin cupo, no sale");
  assert.match(cuerpo, /cuenta\.cerrar\(/, "y cierra la fila con lo que pasó");
});

test("PEDIRJSON TAMBIÉN: reserva antes del fetch y cierra con los tokens", () => {
  const s = fuente("lib/ia/salidaEstructurada.js");
  const intento = s.slice(s.indexOf("const unIntento = async"));
  assert.ok(intento.indexOf("cuenta.reservar(") < intento.indexOf("fetchImpl("), "reserva antes del fetch");
  assert.match(intento, /cuenta\.cerrar\(\{ id: reserva\.id, ok: true, motivo: null, modelo, uso,/);
});

test("LAS RUTAS COMPLETAN LA FILA, NO ESCRIBEN OTRA", () => {
  for (const ruta of ["app/api/compras-proveedor/comprobantes/leer/[id]/route.js", "app/api/compras-proveedor/recetas/explicacion/route.js"]) {
    const r = fuente(ruta);
    assert.doesNotMatch(r, /llamadaLector\.createMany/, `${ruta} volvió a escribir filas`);
    assert.match(r, /guardarEnLaBitacora\(prisma, intentos,/);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// 2. EL COMPORTAMIENTO
// ══════════════════════════════════════════════════════════════════════════

const RESPUESTA = {
  identidad: {},
  lineas: [{ descripcion: "SKY SABORIZADOS x UNIDAD", cantidad: 84, precioImpreso: 8600, importeImpreso: 722400, costoFinal: 722400, tipo: "MERCADERIA" }],
  pie: { total: 722400 },
  lineasEnElPapel: 1,
  hayTotalImpreso: true,
  explicacion: "Recibo de venta sin impuestos.",
};
// Los tokens de una lectura real de Flash: el promedio de la bitácora al 2026-12-03.
const USO = { promptTokenCount: 3460, candidatesTokenCount: 1000, thoughtsTokenCount: 256, totalTokenCount: 4716 };
const google = (cuerpo) => ({
  ok: true,
  status: 200,
  json: async () => ({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(cuerpo) }] } }], usageMetadata: USO }),
});
const FOTO = [{ mime: "image/jpeg", bytes: Buffer.from("x") }];

// El precio de Flash depende del día en que sale la llamada, y la llamada toma
// la hora del reloj: la prueba que espera un importe fija en qué día mide. Sin
// esto se pusieron rojas solas el 2027-01-01, con el código bien.
const EN_2026 = Date.UTC(2026, 11, 3);
const fijarReloj = (t, cuando) => t.mock.timers.enable({ apis: ["Date"], now: cuando });

test("CADA LECTURA DEJA SU FILA, CON LOS TOKENS DE ENTRADA, SALIDA Y RAZONAMIENTO Y LO QUE COSTÓ", async (t) => {
  fijarReloj(t, EN_2026);
  const contador = contadorEnMemoria({ limite: 10 });
  let llamadas = 0;
  const lector = crearLectorGemini({ env: { GEMINI_API_KEY: "x" }, fetchImpl: async () => { llamadas += 1; return google(RESPUESTA); }, contador });
  const r = await lector.leer({ archivos: FOTO, receta: { interpretada: true, explicaciones: [] } });
  assert.equal(r.ok, true);
  assert.equal(llamadas, 1);
  assert.equal(contador.cuantasSeContaron(), 1, "contó contra el tope");
  const [fila] = contador.filasEscritas();
  assert.equal(fila.id, r.llamadaId, "la lectura dice cuál es su fila");
  assert.equal(fila.ok, true);
  assert.equal(fila.modelo, "gemini-3.6-flash");
  assert.equal(fila.tokensEntrada, 3460);
  assert.equal(fila.tokensSalida, 1000);
  assert.equal(fila.tokensRazonamiento, 256);
  // 3.460 × $0,75 + (1.000 + 256) × $3,75 por millón = 7.305 millonésimas.
  assert.equal(fila.costoMicroUsd, 7305);
  // Y el consumo del comprobante ya no es un cero fijo.
  assert.equal(r.lectura.consumo.costoMicroUsd, 7305);
});

test("SIN CUPO, NO SALE: ni una llamada a la red", async () => {
  const contador = contadorEnMemoria({ limite: 0 });
  let llamadas = 0;
  const lector = crearLectorGemini({ env: { GEMINI_API_KEY: "x" }, fetchImpl: async () => { llamadas += 1; return google(RESPUESTA); }, contador });
  const r = await lector.leer({ archivos: FOTO, receta: { interpretada: true, explicaciones: [] } });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, "LIMITE_DIARIO");
  assert.equal(llamadas, 0);
});

test("EL LECTOR GRANDE TAMBIÉN, a su precio: el razonamiento se cobra como salida", async () => {
  const contador = contadorEnMemoria({ limite: 10 });
  const grande = crearInterpreteGemini({ env: { GEMINI_API_KEY: "x" }, fetchImpl: async () => google(RESPUESTA), contador, modelo: "gemini-3.1-pro-preview" });
  const r = await grande.interpretar({ archivos: FOTO });
  assert.equal(r.ok, true);
  const [fila] = contador.filasEscritas();
  assert.equal(fila.id, r.llamadaId);
  assert.equal(fila.costoMicroUsd, 3460 * 2 + 1256 * 12);
});

test("LA CADENA LLEVA EL NÚMERO DE FILA HASTA LA RUTA, Y LA RUTA LA COMPLETA EN VEZ DE DUPLICARLA", async () => {
  const contador = contadorEnMemoria({ limite: 10 });
  const lector = crearLectorGemini({ env: { GEMINI_API_KEY: "x" }, fetchImpl: async () => google(RESPUESTA), contador });
  const r = await leerConCadena({ cadena: { titular: { ok: true, lector }, respaldo: null }, archivos: FOTO, receta: null, env: {} });
  assert.equal(r.intentos[0].llamadaId, contador.filasEscritas()[0].id);
  const escrito = { update: [], createMany: [] };
  const db = {
    llamadaLector: {
      update: async (a) => escrito.update.push(a),
      createMany: async (a) => escrito.createMany.push(a),
    },
  };
  await guardarEnLaBitacora(db, r.intentos, { origen: "BOTON", comprobanteId: 136 });
  assert.equal(escrito.createMany.length, 0, "no se escribe otra fila");
  assert.equal(escrito.update.length, 1);
  assert.equal(escrito.update[0].where.id, r.intentos[0].llamadaId);
  assert.equal(escrito.update[0].data.origen, "BOTON");
  assert.equal(escrito.update[0].data.comprobanteId, 136);
  assert.equal(escrito.update[0].data.costoMicroUsd, undefined, "el costo ya lo escribió la llamada: no se pisa");
});

test("PEDIRJSON: el importador y las recetas guardan sus tokens y su costo", async (t) => {
  fijarReloj(t, EN_2026);
  const contador = contadorEnMemoria({ limite: 10 });
  const r = await pedirJson({
    instrucciones: "x",
    esquema: { type: "object", properties: { a: { type: "string" } } },
    env: { GEMINI_API_KEY: "x", GEMINI_MODELO: "gemini-3.6-flash" },
    fetchImpl: async () => google({ a: "b" }),
    contador,
  });
  assert.equal(r.ok, true);
  const [fila] = contador.filasEscritas();
  assert.equal(fila.tokensEntrada, 3460);
  assert.equal(fila.costoMicroUsd, 7305);
});

test("DESDE EL PRIMER INSTANTE DE 2027 LA MISMA LECTURA CUESTA EL DOBLE, Y HASTA EL ÚLTIMO DE 2026 NO", async (t) => {
  const ENERO = Date.UTC(2027, 0, 1);
  fijarReloj(t, ENERO - 1);
  const costoAhora = async () => {
    const contador = contadorEnMemoria({ limite: 10 });
    const lector = crearLectorGemini({ env: { GEMINI_API_KEY: "x" }, fetchImpl: async () => google(RESPUESTA), contador });
    const r = await lector.leer({ archivos: FOTO, receta: { interpretada: true, explicaciones: [] } });
    assert.equal(r.ok, true);
    return contador.filasEscritas()[0].costoMicroUsd;
  };
  assert.equal(await costoAhora(), 7305, "31/12/2026 23:59:59.999 UTC");
  t.mock.timers.setTime(ENERO);
  // 3.460 × $1,50 + (1.000 + 256) × $7,50 por millón = 14.610 millonésimas.
  assert.equal(await costoAhora(), 14610, "1/1/2027 00:00 UTC");
});

test("EL PRECIO ES EL OFICIAL, CON SU FECHA: Flash se duplica el 2027-01-01", () => {
  assert.deepEqual(precioDelModelo("gemini-3.6-flash", new Date("2026-12-03")), { entrada: 0.75, salida: 3.75 });
  assert.deepEqual(precioDelModelo("gemini-3.6-flash", new Date("2027-01-02")), { entrada: 1.5, salida: 7.5 });
  assert.deepEqual(precioDelModelo("gemini-3.1-pro-preview"), { entrada: 2, salida: 12 });
  assert.deepEqual(precioDelModelo("gemini-3.1-flash-lite"), { entrada: 0.25, salida: 1.5 });
  // Un modelo sin precio no cuesta cero: no se sabe.
  assert.equal(costoMicroUsd({ modelo: "otro-modelo", tokens: { entrada: 100, salida: 10, razonamiento: 0 } }), null);
});
