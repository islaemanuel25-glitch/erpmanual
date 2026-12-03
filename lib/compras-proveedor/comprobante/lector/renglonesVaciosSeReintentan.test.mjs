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
// se reintenta, con tres llamadas en total, y el aviso queda solo para cuando
// fallan todas (`cadena.js`). Desde Colombres #40003010 (mismo día) la tercera
// es la del modelo grande y no el respaldo de Flash: ver abajo.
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

import { crearLectorGemini, armarInterpretes } from "./gemini.js";
import { leerConCadena, TOPE_DE_LLAMADAS_SIN_RENGLONES } from "./cadena.js";
import { lecturaSinRenglonesLeidos } from "./contrato.js";
import { pasarPorLaPuerta, ESTADO } from "./puerta.js";
import { verificarLecturaInterpretada } from "./lecturaInterpretada.js";
import { motivoDeEscalada, escalarAlModeloGrande } from "./escalada.js";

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
  const cuerpos = [];
  const fetchImpl = async (url, opciones) => {
    pedidos.push(url);
    cuerpos.push(opciones?.body ? JSON.parse(opciones.body) : null);
    const texto = respuestas[pedidos.length - 1];
    if (texto === undefined) throw new Error("una llamada de más");
    return deGoogle(texto);
  };
  const env = { GEMINI_API_KEY: "x" };
  return {
    pedidos,
    cuerpos,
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

// ── LA TERCERA ES DEL GRANDE, NO DEL RESPALDO (Colombres #40003010) ───────
//
// El 2026-12-03 la cadena gastaba las tres —Flash, Flash y su respaldo— y con
// eso no entraba el grande. El recibo de Colombres volvió vacío las tres y
// quedó "transcribió 0", cuando todos los papeles anteriores de Colombres los
// había leído el grande, bien. Ahora la cadena relee una vez y la tercera es
// la escalada de siempre.

test("VACÍAS LAS DOS DE FLASH: la cadena no gasta más y no llama al respaldo", async () => {
  const { cadena, pedidos } = cadenaQueContesta([VACIA, VACIA]);
  const r = await leer(cadena);
  assert.equal(TOPE_DE_LLAMADAS_SIN_RENGLONES, 2);
  assert.equal(pedidos.length, 2, "dos de Flash y ninguna más en la cadena");
  assert.ok(pedidos.every((u) => u.includes("gemini-3.6-flash")), "ninguna al respaldo");
  assert.equal(r.intentos.length, 2);
  assert.equal(lecturaSinRenglonesLeidos(r.lectura), true);
});

test("Y LA TERCERA ES DEL GRANDE: entra la escalada y, si lee, el papel queda leído y cerrado", async () => {
  const { cadena, pedidos } = cadenaQueContesta([VACIA, VACIA]);
  const r = await leer(cadena);
  const puerta = pasarPorLaPuerta({ lectura: r.lectura, receta: { interpretada: true } });
  assert.notEqual(motivoDeEscalada({ resultado: r, puerta }), null, "con los renglones vacíos entra el grande");
  const alGrande = [];
  const interpretes = armarInterpretes({
    env: { GEMINI_API_KEY: "x" },
    fetchImpl: async (url) => {
      alGrande.push(url);
      return deGoogle(BUENA);
    },
  });
  const escalada = await escalarAlModeloGrande({ resultado: r, explicaciones: [], interpretes, archivos: FOTO, proveedorNombre: "Dyssa" });
  assert.equal(escalada.llamo, true);
  assert.equal(escalada.cerro, true);
  assert.equal(pedidos.length + alGrande.length, 3, "tres llamadas en total: dos de Flash y la del grande");
  assert.match(alGrande[0], /pro/, "la tercera es del modelo grande");
  assert.equal(verificarLecturaInterpretada(escalada.lectura).cierra, true);
});

test("LA RELECTURA VA SIN LA EXPLICACIÓN DEL PROVEEDOR: releer igual repite el error", async () => {
  // Colombres #40003010: con su explicación confirmada, Flash volvió sin
  // números cinco de cinco; sin ella, cerró cuatro de cinco.
  const { cadena, cuerpos } = cadenaQueContesta([VACIA, BUENA]);
  const explicaciones = [{ tipoComprobante: "SIN_FACTURA", explicacion: "Recibo de venta: el costo es el importe impreso." }];
  const r = await leerConCadena({ cadena, archivos: FOTO, receta: { interpretada: true, explicaciones }, env: {} });
  assert.equal(r.ok, true);
  const texto = (c) => c.contents[0].parts.filter((p) => p.text).map((p) => p.text).join("\n");
  assert.match(texto(cuerpos[0]), /<<<EXPLICACIÓN/, "la primera, con la explicación confirmada");
  assert.doesNotMatch(texto(cuerpos[1]), /<<<EXPLICACIÓN/, "la relectura, sin ella");
  assert.equal(verificarLecturaInterpretada(r.lectura).cierra, true);
});

test("LA RUTA NO PIDE OTRA LECTURA ENTERA a una que volvió sin renglones", async () => {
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
