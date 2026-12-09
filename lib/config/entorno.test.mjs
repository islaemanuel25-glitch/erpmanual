// EL ERP DE PRUEBAS NO SALE A LA RED, Y SU MCP SE PRESENTA COMO TAL.
//
//   node --import ./scripts/alias-loader.mjs --test lib/config/entorno.test.mjs
//
// pruebas.operix.cloud corre la misma imagen que producción contra una copia de
// su base (`scripts/pruebas/`). Lo único que lo distingue es `ENTORNO=pruebas`,
// y con eso:
//
//   1. cada integración que sale del servidor contesta "Deshabilitado en el
//      entorno de pruebas" SIN llamar: Gemini (las tres puertas: `pedirJson`,
//      `consultarGemini` y el chequeo del modelo), el registro de lectores
//      —Groq incluido— y el push;
//   2. la que entra —Azul Chat— se rechaza;
//   3. el MCP marca sus instrucciones y todas sus respuestas.
//
// Cada puerta se prueba con un `fetch` espía que cuenta, y con su contraprueba:
// sin `ENTORNO=pruebas` el mismo pedido SÍ llega al espía. Sin la contraprueba,
// un espía que no se llama no distingue "la guardia frenó" de "el código no iba
// a llamar de todos modos".

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

import {
  MARCA_ENTORNO_PRUEBAS,
  TEXTO_DESHABILITADO_EN_PRUEBAS,
  esEntornoPruebas,
} from "./entorno.js";
import { MOTIVO_IA, pedirJson, textoMotivoIa } from "../ia/salidaEstructurada.js";
import { contadorEnMemoria } from "../ia/contadorDeIa.js";
import { consultarGemini, verificarModelo, verificarModelosPro } from "../compras-proveedor/comprobante/lector/gemini.js";
import { crearLectorGroq } from "../compras-proveedor/comprobante/lector/groq.js";
import { MOTIVO_LECTURA, elegirLector, estadoDeLaFalla, queHacerLectura } from "../compras-proveedor/comprobante/lector/contrato.js";
import { autenticarAplicacion, firmarSolicitud, CABECERAS } from "../integraciones/azul-chat/autenticacionAplicacion.js";
import { conMarca, conMarcaDePruebas, marcarCuerpoJsonRpc } from "../mcp/marcaPruebas.js";
import { metadatosDelRecurso } from "../mcp/metadatos.js";

const PRUEBAS = Object.freeze({ ENTORNO: "pruebas", GEMINI_API_KEY: "clave-de-mentira", GROQ_API_KEY: "clave-de-mentira" });
const REAL = Object.freeze({ GEMINI_API_KEY: "clave-de-mentira", GROQ_API_KEY: "clave-de-mentira" });

/** Un fetch que cuenta y contesta un error, para que nadie siga de largo. */
function espia() {
  const f = async () => {
    f.llamadas++;
    return new Response("{}", { status: 500, headers: { "content-type": "application/json" } });
  };
  f.llamadas = 0;
  return f;
}

/** Corre `fn` con `ENTORNO` puesto en el proceso, y lo deja como estaba. */
async function conProcesoEnPruebas(fn) {
  const antes = process.env.ENTORNO;
  process.env.ENTORNO = "pruebas";
  try {
    return await fn();
  } finally {
    if (antes === undefined) delete process.env.ENTORNO;
    else process.env.ENTORNO = antes;
  }
}

test("esEntornoPruebas: solo con ENTORNO=pruebas, del env inyectado o del proceso", async () => {
  assert.equal(esEntornoPruebas({ ENTORNO: "pruebas" }), true);
  assert.equal(esEntornoPruebas({ ENTORNO: " Pruebas " }), true);
  assert.equal(esEntornoPruebas({}), false);
  assert.equal(esEntornoPruebas({ ENTORNO: "produccion" }), false);
  // Un env inyectado SIN la variable no saca a la llamada del entorno del proceso.
  await conProcesoEnPruebas(() => assert.equal(esEntornoPruebas({ GEMINI_API_KEY: "x" }), true));
});

test("pedirJson no llama a Gemini en pruebas, y sin pruebas sí", async () => {
  const pedido = { instrucciones: "x", esquema: { type: "object" }, contador: contadorEnMemoria({ limite: 99 }) };
  const f = espia();
  const r = await pedirJson({ ...pedido, env: PRUEBAS, fetchImpl: f });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, MOTIVO_IA.DESHABILITADO_EN_PRUEBAS);
  assert.equal(f.llamadas, 0);
  assert.ok(textoMotivoIa(r.motivo).startsWith(TEXTO_DESHABILITADO_EN_PRUEBAS));

  const g = espia();
  await pedirJson({ ...pedido, env: REAL, fetchImpl: g });
  assert.ok(g.llamadas > 0, "contraprueba: sin ENTORNO=pruebas el pedido tiene que salir");
});

test("consultarGemini no llama ni reserva cupo en pruebas, y sin pruebas sí", async () => {
  const reservas = [];
  const contador = {
    reservar: async (x) => (reservas.push(x), { ok: true, id: 1 }),
    cerrar: async () => {},
  };
  const pedido = { contador, modelo: "m", texto: "x", archivos: [], espera: 1000, esquema: { type: "object" } };
  const f = espia();
  const r = await consultarGemini({ ...pedido, env: PRUEBAS, fetchImpl: f });
  assert.equal(r.motivo, MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS);
  assert.equal(f.llamadas, 0);
  assert.equal(reservas.length, 0);

  const g = espia();
  await consultarGemini({ ...pedido, env: REAL, fetchImpl: g }).catch(() => {});
  assert.ok(g.llamadas > 0, "contraprueba: sin ENTORNO=pruebas la consulta tiene que salir");
});

test("el chequeo del modelo al arrancar no le pregunta a Google en pruebas", async () => {
  const f = espia();
  const v = await verificarModelo({ env: PRUEBAS, fetchImpl: f });
  assert.equal(v.ok, false);
  assert.equal(v.motivo, MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS);
  assert.deepEqual(await verificarModelosPro({ env: PRUEBAS, fetchImpl: f }), []);
  assert.equal(f.llamadas, 0);

  const g = espia();
  await verificarModelo({ env: REAL, fetchImpl: g });
  assert.equal(g.llamadas, 1, "contraprueba: sin ENTORNO=pruebas se pregunta");
});

test("el registro de lectores no arma ninguno en pruebas, con su texto y su estado", () => {
  for (const nombre of ["gemini", "gemini-respaldo", "groq", ""]) {
    const r = elegirLector({ nombre, env: PRUEBAS });
    assert.equal(r.ok, false, nombre);
    assert.equal(r.motivo, MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS, nombre);
    assert.ok(r.queHacer.startsWith(TEXTO_DESHABILITADO_EN_PRUEBAS), nombre);
  }
  assert.match(queHacerLectura(MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS), /quedó subido/);
  assert.equal(estadoDeLaFalla(MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS), 503);
  // Contraprueba: sin pruebas, el mismo nombre sí arma su lector.
  assert.notEqual(elegirLector({ nombre: "gemini", env: REAL }).motivo, MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS);
});

test("Groq construido directo tampoco sale en pruebas", async () => {
  const archivos = [{ mime: "image/png", bytes: new Uint8Array([1, 2, 3]) }];
  const f = espia();
  const r = await crearLectorGroq({ env: PRUEBAS, fetchImpl: f }).leer({ archivos });
  assert.equal(r.motivo, MOTIVO_LECTURA.DESHABILITADO_EN_PRUEBAS);
  assert.equal(f.llamadas, 0);

  const g = espia();
  await crearLectorGroq({ env: REAL, fetchImpl: g }).leer({ archivos }).catch(() => {});
  assert.ok(g.llamadas > 0, "contraprueba: sin ENTORNO=pruebas Groq sale");
});

test("el push no sale en pruebas y dice por qué", async () => {
  const { enviarPush, pushConfigurado } = await import("../notificaciones/enviarPush.js");
  await conProcesoEnPruebas(async () => {
    assert.equal(pushConfigurado(), false);
    const r = await enviarPush([{ endpoint: "https://push.invalid/x", keys: { p256dh: "a", auth: "b" } }], { titulo: "t" }, {});
    assert.equal(r.enviadas, 0);
    assert.ok(String(r.motivo).startsWith(TEXTO_DESHABILITADO_EN_PRUEBAS));
  });
});

test("Azul Chat se rechaza en pruebas aunque la firma sea buena", async () => {
  const secreto = "s".repeat(40);
  const cuerpo = "{}";
  const marca = String(Math.floor(Date.now() / 1000));
  const headers = {
    [CABECERAS.aplicacion]: "azul-chat",
    [CABECERAS.marca]: marca,
    [CABECERAS.firma]: firmarSolicitud({ secreto, aplicacion: "azul-chat", marca, cuerpo }),
  };
  const enPruebas = autenticarAplicacion({ headers, cuerpo, entorno: { ENTORNO: "pruebas", AZUL_CHAT_INTEGRACION_SECRET: secreto } });
  assert.equal(enPruebas.ok, false);
  assert.equal(enPruebas.status, 503);
  assert.ok(enPruebas.error.startsWith(TEXTO_DESHABILITADO_EN_PRUEBAS));
  // Contraprueba: la misma solicitud, sin pruebas, pasa.
  assert.equal(autenticarAplicacion({ headers, cuerpo, entorno: { AZUL_CHAT_INTEGRACION_SECRET: secreto } }).ok, true);
});

test("el MCP de pruebas marca instrucciones, resultados, errores y lotes", () => {
  const init = marcarCuerpoJsonRpc({ jsonrpc: "2.0", id: 1, result: { instructions: "Herramientas", serverInfo: { name: "erp-azul" } } });
  assert.ok(init.result.instructions.startsWith(MARCA_ENTORNO_PRUEBAS));
  assert.equal(init.result.serverInfo.title, "ERP Azul PRUEBAS");

  const ok = marcarCuerpoJsonRpc({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: '{"ok":true}' }] } });
  assert.ok(ok.result.content[0].text.startsWith(MARCA_ENTORNO_PRUEBAS));
  assert.ok(ok.result.content[0].text.endsWith('{"ok":true}'));

  const sinTexto = marcarCuerpoJsonRpc({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "image", data: "x" }] } });
  assert.equal(sinTexto.result.content[0].text, MARCA_ENTORNO_PRUEBAS);
  assert.equal(sinTexto.result.content[1].type, "image");

  const error = marcarCuerpoJsonRpc({ jsonrpc: "2.0", id: 4, error: { code: -32602, message: "Input validation error" } });
  assert.ok(error.error.message.startsWith(MARCA_ENTORNO_PRUEBAS));

  const lote = marcarCuerpoJsonRpc([{ id: 5, result: { content: [] } }, { id: 6, error: { message: "x" } }]);
  assert.equal(lote[0].result.content[0].text, MARCA_ENTORNO_PRUEBAS);
  assert.ok(lote[1].error.message.startsWith(MARCA_ENTORNO_PRUEBAS));

  // Una sola vez, aunque pase dos veces.
  assert.equal(conMarca(conMarca("hola")), conMarca("hola"));
});

test("fuera de pruebas la respuesta del MCP sale intacta, sin leerla", async () => {
  const res = new Response('{"result":{"content":[]}}', { headers: { "content-type": "application/json" } });
  assert.equal(await conMarcaDePruebas(res, {}), res);
  assert.equal(res.bodyUsed, false);
});

test("en pruebas la respuesta HTTP del MCP sale marcada, y lo que no es JSON queda igual", async () => {
  const res = new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "x" }] } }), {
    status: 200,
    headers: { "content-type": "application/json", "content-length": "999" },
  });
  const marcada = await conMarcaDePruebas(res, { ENTORNO: "pruebas" });
  const cuerpo = await marcada.json();
  assert.ok(cuerpo.result.content[0].text.startsWith(MARCA_ENTORNO_PRUEBAS));
  assert.equal(marcada.headers.get("content-length"), null);

  const vacio = new Response(null, { status: 202 });
  assert.equal(await conMarcaDePruebas(vacio, { ENTORNO: "pruebas" }), vacio);
});

test("los metadatos del recurso nombran al de pruebas distinto", () => {
  assert.equal(metadatosDelRecurso({ ENTORNO: "pruebas" }).resource_name, "ERP Azul PRUEBAS");
  assert.equal(metadatosDelRecurso({}).resource_name, "ERP Azul");
});

// ── LA RUTA DEL MCP PASA TODO POR LA MARCA ─────────────────────────────────
//
// La marca vive en un solo lugar, y eso solo sirve si la ruta efectivamente lo
// usa en todas sus salidas JSON-RPC. Se mira el código sin comentarios: un
// comentario que nombre la función no la llama.
test("app/api/mcp/route.js marca la respuesta del transporte y los dos errores propios", () => {
  const codigo = fs.readFileSync("app/api/mcp/route.js", "utf8").replace(/\/\/[^\n]*/g, "");
  assert.match(codigo, /conMarcaDePruebas\(new Response\(res\.body/);
  const errores = codigo.match(/conMarcaDePruebas\(\s*jsonAbierto\(\s*\{\s*jsonrpc/g) ?? [];
  assert.equal(errores.length, 2, "el 500 y el 405 también llevan la marca");
});

// ── LOS SCRIPTS DE PRUEBAS NO NOMBRAN NADA DE PRODUCCIÓN ──────────────────
//
// Refrescar y actualizar el entorno de pruebas corre solo, de noche y al final
// de cada despliegue. Lo que garantiza que no toque producción es que ni
// siquiera la nombra: ni su contenedor, ni su base, ni su `.env`. Se enumera
// con las banderas que ven lo sin commitear (regla 10).
test("scripts/pruebas/* no nombra el contenedor, la base ni los .env de producción", () => {
  const archivos = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "scripts/pruebas/"], { encoding: "utf8" })
    .split("\n")
    .filter((a) => a && !a.endsWith(".test.mjs"));
  assert.ok(archivos.some((a) => a.endsWith("refrescar.sh")), "falta scripts/pruebas/refrescar.sh");
  for (const a of archivos) {
    const codigo = fs.readFileSync(a, "utf8").replace(/^\s*#[^\n]*$/gm, "").replace(/\s#\s[^\n]*/g, "");
    for (const prohibido of ["erpazul_db", "erpazul_app", ".env.prod", "/srv/produccion/erpazul/.env"]) {
      assert.ok(!codigo.includes(prohibido), `${a} nombra ${prohibido}`);
    }
  }
});
