// Candados del interruptor, de la configuración y de cómo una respuesta del ERP
// se vuelve respuesta de herramienta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpHabilitado, recursoMcp, emisorOauth, VIGENCIA } from "./config.js";
import { acotar, mensajeDeError, resultadoDeHerramienta, resumirArgumentos, MAX_ELEMENTOS } from "./resultado.js";
import { destinoTrasLogin } from "./volverTrasLogin.js";
import { metadatosDelRecurso, metadatosDelServidor } from "./metadatos.js";

test("el interruptor está apagado por defecto y solo '1' o 'true' lo prenden", () => {
  assert.equal(mcpHabilitado({}), false);
  assert.equal(mcpHabilitado({ MCP_HABILITADO: "0" }), false);
  assert.equal(mcpHabilitado({ MCP_HABILITADO: "si" }), false);
  assert.equal(mcpHabilitado({ MCP_HABILITADO: "1" }), true);
  assert.equal(mcpHabilitado({ MCP_HABILITADO: " TRUE " }), true);
});

test("el recurso es https://operix.cloud/api/mcp salvo que el ambiente diga otra cosa", () => {
  assert.equal(recursoMcp({}), "https://operix.cloud/api/mcp");
  assert.equal(emisorOauth({}), "https://operix.cloud");
  assert.equal(recursoMcp({ MCP_EMISOR: "https://prueba.example/" }), "https://prueba.example/api/mcp");
});

test("los vencimientos son los decididos: código 60 s, acceso 1 h, refresco 30 días, confirmación de dos pasos 10 min", () => {
  assert.deepEqual({ ...VIGENCIA }, { CODIGO: 60, ACCESO: 3600, REFRESCO: 2592000, CONFIRMACION: 600 });
});

test("los metadatos ofrecen el alcance de escritura solo con MCP_ESCRITURA prendido", () => {
  assert.deepEqual(metadatosDelServidor({}).scopes_supported, ["erp.lectura"]);
  assert.deepEqual(metadatosDelServidor({ MCP_ESCRITURA: "1" }).scopes_supported, ["erp.lectura", "erp.escritura"]);
  assert.deepEqual(metadatosDelRecurso({ MCP_ESCRITURA: "1" }).scopes_supported, ["erp.lectura", "erp.escritura"]);
});

test("los metadatos anuncian S256, el registro dinámico y el recurso", () => {
  const s = metadatosDelServidor({});
  assert.deepEqual(s.code_challenge_methods_supported, ["S256"]);
  assert.equal(s.registration_endpoint, "https://operix.cloud/api/oauth/register");
  assert.equal(s.revocation_endpoint, "https://operix.cloud/api/oauth/revoke");
  assert.deepEqual(metadatosDelRecurso({}).authorization_servers, ["https://operix.cloud"]);
});

test("acotar recorta las listas largas y lo dice; lo corto pasa igual", () => {
  const corto = { ok: true, items: [1, 2, 3] };
  assert.deepEqual(acotar(corto), { datos: corto, recortado: false });
  const largo = acotar({ items: Array.from({ length: 80 }, (_, i) => ({ i })) });
  assert.equal(largo.datos.items.length, MAX_ELEMENTOS);
  assert.equal(largo.recortado, true);
  assert.equal(largo.afuera, 30, "cuántos quedaron afuera");
  const r = resultadoDeHerramienta({ status: 200, datos: { items: Array.from({ length: 80 }, () => 1) } });
  // Dice que recortó Y cuántos quedaron afuera (2026-12-10): sin el número, el
  // chat no sabe si le falta uno o mil.
  assert.match(r.content[1].text, /una lista se recortó a 50 elementos y quedaron afuera 30 elemento\(s\)/);
  const dos = resultadoDeHerramienta({ status: 200, datos: { a: Array.from({ length: 60 }, () => 1), b: Array.from({ length: 51 }, () => 1) } });
  assert.match(dos.content[1].text, /2 listas se recortaron a 50 elementos y quedaron afuera 11 elemento\(s\)/);
});

test("una herramienta puede declarar su propio tope: el catálogo del proveedor devuelve sus 200", () => {
  const doscientos = { productos: Array.from({ length: 200 }, (_, i) => ({ i })) };
  assert.deepEqual(acotar(doscientos, { maxElementos: 200 }), { datos: doscientos, recortado: false });
  assert.equal(acotar(doscientos).datos.productos.length, MAX_ELEMENTOS);
  const r = resultadoDeHerramienta({ status: 200, datos: doscientos }, { maxElementos: 200 });
  assert.equal(r.content.length, 1);
});

test("los errores se dicen con el texto de la ruta: sin permiso, falta el local, sesión inválida", () => {
  assert.match(mensajeDeError({ status: 403, datos: { error: "Sin permiso: stock.ver" } }), /Sin permiso.*stock\.ver/);
  // El local se pide SOLO a una herramienta que acepta localId (2026-12-09).
  assert.match(mensajeDeError({ status: 409, datos: { error: "Seleccioná un contexto operativo." } }, { aceptaLocal: true }), /pasá localId.*listar_ubicaciones/);
  // El caso de producción: un 409 que menciona la ubicación, en una herramienta
  // SIN localId, no le pide al chat un argumento que el esquema rechaza.
  const sinLocal = mensajeDeError({ status: 409, datos: { error: "No se sabe de qué empresa es el usuario (su ubicación no está en ninguna)." } });
  assert.doesNotMatch(sinLocal, /localId|listar_ubicaciones/);
  assert.match(sinLocal, /su ubicación no está en ninguna/);
  assert.doesNotMatch(resultadoDeHerramienta({ status: 409, datos: { ok: false, needsContexto: true, error: "Seleccioná un contexto." } }).content[0].text, /localId/);
  assert.match(resultadoDeHerramienta({ status: 409, datos: { ok: false, needsContexto: true, error: "Seleccioná un contexto." } }, { aceptaLocal: true }).content[0].text, /localId/);
  // Un 409 de escritura que no es de local no pide un local.
  const yaCargada = mensajeDeError({ status: 409, datos: { error: "La factura B 0003-00012345 ya está cargada. Esa recepción ya se confirmó." } }, { aceptaLocal: true });
  assert.match(yaCargada, /ya se confirmó/);
  assert.doesNotMatch(yaCargada, /listar_ubicaciones/);
  assert.match(mensajeDeError({ status: 401, datos: null }), /volver a conectar/);
  assert.equal(resultadoDeHerramienta({ status: 200, datos: { ok: false, error: "x" } }).isError, true);
  assert.equal(resultadoDeHerramienta({ status: 403, datos: { ok: false, error: "Sin permiso: x" } }).isError, true);
});

test("el registro de llamadas guarda solo los argumentos conocidos, recortados", () => {
  const r = resumirArgumentos({ texto: "a".repeat(300), localId: 3, otro: "no" }, ["texto", "localId"]);
  assert.equal(r.texto.length, 100);
  assert.equal(r.localId, 3);
  assert.equal("otro" in r, false);
});

test("el login vuelve solo a la autorización del MCP; cualquier otro destino se ignora", () => {
  const q = (v) => `?volver=${encodeURIComponent(v)}`;
  assert.equal(destinoTrasLogin(q("/api/oauth/authorize?client_id=a&state=b")), "/api/oauth/authorize?client_id=a&state=b");
  assert.equal(destinoTrasLogin(""), null);
  assert.equal(destinoTrasLogin(q("/modulos/finanzas")), null);
  assert.equal(destinoTrasLogin(q("https://malo.example/api/oauth/authorize")), null);
  assert.equal(destinoTrasLogin(q("//malo.example/api/oauth/authorize")), null);
  assert.equal(destinoTrasLogin(q("/\\malo.example/api/oauth/authorize")), null);
  assert.equal(destinoTrasLogin(q("/api/oauth/authorizeX")), null);
});
