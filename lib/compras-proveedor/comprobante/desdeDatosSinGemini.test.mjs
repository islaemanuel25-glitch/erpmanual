// LA FACTURA QUE LLEGA ESTRUCTURADA POR EL MCP NO PASA POR GEMINI; LA QUE SE
// SUBE DESDE EL ERP SIGUE PASANDO.
//
// Los dos caminos comparten lo que pasa DESPUÉS de la lectura
// (`guardarLaLectura` y `procesarLoGuardado`). La diferencia está en dos
// lugares, y los dos se afirman acá leyendo el fuente sin comentarios:
//
//   1. la ruta `desde-datos` no importa nada que llame a un modelo —ni el
//      lector, ni la cadena, ni Gemini, ni el razonador— y procesa con
//      `conIa: false`;
//   2. `procesarLoGuardado` solo manda a razonar los renglones dudosos si
//      `conIa` viene prendido.
//
// Y del otro lado, que la carga tradicional siga leyendo con la cadena y
// procese con `conIa: true`. Lo que se ejerce de verdad —que con datos del MCP
// no sale ningún pedido a Google y que con `conIa: true` sí— lo ejercía
// scripts/mcp/probarMcpContraBase.mjs, con una trampa sobre `fetch`; se borró
// el 2026-12-10 porque no corría en `test:db` ni en CI.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const leer = (ruta) => sinComentarios(fs.readFileSync(new URL(`../../../${ruta}`, import.meta.url), "utf8"));

const DESDE_DATOS = "app/api/compras-proveedor/comprobantes/desde-datos/route.js";
const LEER = "app/api/compras-proveedor/comprobantes/leer/[id]/route.js";
const LECTURA_DESDE_DATOS = "lib/compras-proveedor/comprobante/lecturaDesdeDatos.js";
const GUARDAR = "lib/compras-proveedor/comprobante/guardarLaLectura.js";

// Lo que llama a un modelo, directa o indirectamente. `lector/puerta`,
// `lector/contrato` y `lector/recetaDelProveedor` son puros y quedan afuera.
const LLAMAN_A_UN_MODELO = [
  /lector["/]\s*;?$/m,
  /comprobante\/lector"/,
  /lector\/cadena/,
  /lector\/gemini/,
  /lector\/groq/,
  /lector\/escalada/,
  /lector\/orientacion/,
  /razonarRenglones/,
  /lib\/ia\//,
];

test("LA RUTA DESDE-DATOS NO IMPORTA NADA QUE LLAME A UN MODELO Y PROCESA SIN IA", () => {
  for (const archivo of [DESDE_DATOS, LECTURA_DESDE_DATOS]) {
    const imports = leer(archivo)
      .split("\n")
      .filter((l) => /^\s*import\b|from\s+"/.test(l))
      .join("\n");
    for (const patron of LLAMAN_A_UN_MODELO) assert.doesNotMatch(imports, patron, `${archivo} importa ${patron}`);
  }
  const ruta = leer(DESDE_DATOS);
  assert.match(ruta, /procesarLoGuardado\(prisma, \{[^}]*conIa: false[^}]*\}\)/);
  assert.doesNotMatch(ruta, /conIa: true/);
});

test("PROCESAR LO GUARDADO SOLO RAZONA CON IA SI conIa VIENE PRENDIDO", () => {
  const fuente = leer(GUARDAR);
  assert.match(fuente, /if \(conIa && comprobante\.pedidoId\) \{\s*void razonarRenglonesDudosos\(/);
  // Una sola llamada al razonador, y es ésa.
  assert.equal(fuente.match(/razonarRenglonesDudosos\(/g).length, 1);
});

test("LA CARGA TRADICIONAL DESDE EL ERP SIGUE LEYENDO CON LA CADENA Y PROCESANDO CON IA", () => {
  const ruta = leer(LEER);
  assert.match(ruta, /import \{ armarCadena, leerConCadena \} from "@\/lib\/compras-proveedor\/comprobante\/lector\/cadena"/);
  assert.match(ruta, /leerConCadena\(/);
  assert.match(ruta, /procesarLoGuardado\(prisma, \{[^}]*conIa: true[^}]*\}\)/);
});
