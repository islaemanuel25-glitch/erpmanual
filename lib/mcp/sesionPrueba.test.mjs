// Candados de la sesión de prueba del MCP, sin base (2026-12-06).
//
// Lo que se ejerce contra Postgres —anotar, no anotar, cerrar, una sola
// abierta, el permiso— está en scripts/pruebas-db/mcpPruebaErp.mjs. Acá va lo
// que decide qué herramienta cae en una prueba y cómo se declara.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { HERRAMIENTAS } = await import("./herramientas.js");
const { HERRAMIENTAS_ESCRITURA, PERMISOS_DE_ESCRITURA } = await import("./herramientasEscritura.js");
const { HERRAMIENTAS_PRUEBA } = await import("./herramientasPrueba.js");
const { herramientasDeLaConexion, argumentosDe, anotaEnPrueba, anotacionesDe, instruccionesDelServidor } = await import("./servidorMcp.js");
const { PERMISO_PRUEBA_ERP, ARGUMENTO_SESION_PRUEBA } = await import("./pruebaErp.js");
const { TABLAS_QUE_NO_SE_ANOTAN, LIBROS, capturaQueAnota, nuevaCaptura } = await import("../auditoria/pruebaEnCurso.js");

// La de los candados (2026-12-07): no se come lo que sigue a un "//" de un string.
import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";

/**
 * Las herramientas que escriben y NO aceptan sesionPrueba, con su motivo. Son
 * las que gestionan la prueba misma: anotar "abrí la prueba" adentro de la
 * prueba no sirve para revertir nada.
 */
const EXENTAS = Object.freeze({
  iniciar_prueba_erp: "Abre la prueba: todavía no hay dónde anotar.",
  cerrar_prueba_erp: "Cierra la prueba: no es una escritura del negocio.",
  revertir_prueba_erp:
    "Revierte la prueba con las anulaciones de cada módulo: anotarla en una prueba abierta mezclaría la reversión con lo que revierte.",
});

test("TODAS las herramientas que escriben aceptan sesionPrueba, salvo las que gestionan la prueba", () => {
  const todas = herramientasDeLaConexion({ puedeEscribir: true });
  const escriben = todas.filter((h) => h.permiso);
  // Las de escritura del negocio y las tres de la prueba que piden permiso
  // (iniciar, revertir y cerrar). Y desde el 2026-12-07, la previsualización
  // de cada una de dos pasos, que pide el mismo permiso y también lleva
  // sesionPrueba: son diecinueve (`lib/mcp/dosPasos.js`). Veintiuna con las
  // dos de los códigos del proveedor (2026-12-07). Veintitrés con las dos de la
  // presentación de productos (2026-12-08). Veinticinco con las dos de unificar
  // productos duplicados (2026-12-08). Veintiocho con las tres de límites y
  // terminar el control (2026-12-09). Treinta y una con las tres de Compras:
  // editar un pedido, cambiarle el estado y confirmar una recepción (2026-12-10).
  // Treinta y tres con las dos de la configuración operativa (2026-12-15).
  // Treinta y cuatro con reprocesar_macheo_recepcion (2026-12-16). Treinta y
  // seis con editar_renglon_recepcion y su deshacer (DAB #1104, 2026-12-16).
  const previsualizaciones = escriben.filter((h) => h.previsualizaPara);
  assert.equal(previsualizaciones.length, 36);
  assert.equal(escriben.length, HERRAMIENTAS_ESCRITURA.length + 3 + 36);
  const sinElArgumento = [];
  for (const h of escriben) {
    const declarados = argumentosDe(h);
    // La previsualización de una exenta (revertir_prueba_erp) también lo es.
    if (Object.hasOwn(EXENTAS, h.previsualizaPara ?? h.nombre)) {
      assert.equal(h.gestionaPrueba, true, `${h.nombre} está exenta y no gestiona la prueba`);
      // No se le agrega: cerrar_ y revertir_prueba_erp tienen su PROPIO sesionPrueba (la prueba que cierran o revierten).
      assert.equal(declarados, h.argumentos, `${h.nombre} está exenta y se le agregó sesionPrueba`);
      continue;
    }
    if (declarados.sesionPrueba !== ARGUMENTO_SESION_PRUEBA) sinElArgumento.push(h.nombre);
    assert.equal(anotaEnPrueba(h), true, h.nombre);
  }
  assert.deepEqual(sinElArgumento, [], "herramientas que escriben sin sesionPrueba");
  // Y ninguna exenta de más: cada una existe y escribe.
  for (const nombre of Object.keys(EXENTAS)) assert.ok(escriben.some((h) => h.nombre === nombre), nombre);
});

test("sesionPrueba es opcional, un entero positivo, y le explica a la IA que se anota aunque no lo mande", () => {
  assert.equal(ARGUMENTO_SESION_PRUEBA.safeParse(undefined).success, true);
  assert.equal(ARGUMENTO_SESION_PRUEBA.safeParse(12).success, true);
  assert.equal(ARGUMENTO_SESION_PRUEBA.safeParse(0).success, false);
  assert.equal(ARGUMENTO_SESION_PRUEBA.safeParse("12").success, false);
  assert.match(ARGUMENTO_SESION_PRUEBA.description, /iniciar_prueba_erp/);
  assert.match(ARGUMENTO_SESION_PRUEBA.description, /aunque no lo mandes/);
});

test("las de lectura no declaran sesionPrueba ni caen en una prueba", () => {
  for (const h of HERRAMIENTAS) {
    assert.ok(!("sesionPrueba" in argumentosDe(h)), h.nombre);
    assert.equal(anotaEnPrueba(h), false, h.nombre);
  }
});

test("el servidor registra cada herramienta con argumentosDe, no con sus argumentos crudos", () => {
  const fuente = sinComentarios(readFileSync(new URL("./servidorMcp.js", import.meta.url), "utf8"));
  assert.match(fuente, /inputSchema:\s*argumentosDe\(h\)/);
  assert.doesNotMatch(fuente, /inputSchema:\s*h\.argumentos/);
  // Y saca sesionPrueba antes de correr la herramienta.
  assert.match(fuente, /sesionPrueba:\s*pruebaPedida[^}]*\.\.\.propios/);
  assert.match(fuente, /herramienta\.ejecutar\(argsDeLaHerramienta,/);
});

test("las cuatro herramientas de la prueba: iniciar, revertir y cerrar piden el permiso del Admin; consultar es de lectura", () => {
  assert.deepEqual(HERRAMIENTAS_PRUEBA.map((h) => h.nombre), ["iniciar_prueba_erp", "consultar_prueba_erp", "revertir_prueba_erp", "cerrar_prueba_erp"]);
  const de = Object.fromEntries(HERRAMIENTAS_PRUEBA.map((h) => [h.nombre, h]));
  assert.equal(PERMISO_PRUEBA_ERP, "*");
  assert.equal(de.iniciar_prueba_erp.permiso, "*");
  assert.equal(de.cerrar_prueba_erp.permiso, "*");
  assert.equal(de.revertir_prueba_erp.permiso, "*");
  // Revertir escribe en el ERP (corre las anulaciones): la IA tiene que tratarla como destructiva.
  assert.equal(de.revertir_prueba_erp.destructiva, true);
  assert.equal(anotacionesDe(de.revertir_prueba_erp).destructiveHint, true);
  assert.equal(de.consultar_prueba_erp.permiso, undefined);
  assert.equal(anotacionesDe(de.consultar_prueba_erp).readOnlyHint, true);
  assert.ok(HERRAMIENTAS_PRUEBA.every((h) => h.gestionaPrueba === true));
  // Su permiso no decide si un usuario puede escribir con el MCP.
  assert.ok(!PERMISOS_DE_ESCRITURA.includes("*"));
  // Sin escritura no se listan.
  assert.ok(!herramientasDeLaConexion({ puedeEscribir: false }).some((h) => h.gestionaPrueba));
});

test("las descripciones explican el circuito y para qué NO se usa", () => {
  for (const h of HERRAMIENTAS_PRUEBA) {
    assert.match(h.descripcion, /iniciar_prueba_erp.*sesionPrueba.*consultar_prueba_erp.*revertir.*cerrar_prueba_erp/s, h.nombre);
  }
  const iniciar = HERRAMIENTAS_PRUEBA[0].descripcion;
  assert.match(iniciar, /pagos reales/);
  assert.match(iniciar, /comprobantes fiscales/);
  assert.match(iniciar, /fuera del ERP/);
  assert.match(iniciar, /una sola prueba abierta/i);
  const de = Object.fromEntries(HERRAMIENTAS_PRUEBA.map((h) => [h.nombre, h]));
  assert.match(de.cerrar_prueba_erp.descripcion, /NO revierte/);
  // Revertir dice que previsualiza primero, que va por las anulaciones de cada
  // módulo, que lo bloqueado se informa y que no promete dejar todo como antes.
  assert.match(de.revertir_prueba_erp.descripcion, /confirmacionId/);
  assert.match(de.revertir_prueba_erp.descripcion, /anulaci/);
  assert.match(de.revertir_prueba_erp.descripcion, /bloquead/i);
  const instrucciones = instruccionesDelServidor(true);
  assert.match(instrucciones, /iniciar_prueba_erp.*sesionPrueba.*consultar_prueba_erp.*cerrar_prueba_erp/s);
  assert.match(instrucciones, /pagos reales, comprobantes fiscales/);
  assert.doesNotMatch(instruccionesDelServidor(false), /prueba_erp/);
});

test("la captura anota solo escrituras, y nunca las tablas de la maquinaria, cada una con su motivo", () => {
  const store = { prueba: nuevaCaptura(1) };
  assert.equal(capturaQueAnota(store, "Gasto", "create"), store.prueba);
  assert.equal(capturaQueAnota(store, "StockLocal", "updateMany"), store.prueba);
  assert.equal(capturaQueAnota(store, "Gasto", "findMany"), null);
  assert.equal(capturaQueAnota({}, "Gasto", "create"), null);
  assert.equal(capturaQueAnota(null, "Gasto", "create"), null);
  for (const [tabla, motivo] of Object.entries(TABLAS_QUE_NO_SE_ANOTAN)) {
    assert.ok(motivo.length > 10, `${tabla} sin motivo`);
    assert.equal(capturaQueAnota(store, tabla, "create"), null, tabla);
  }
  // Los libros se referencian por txid: cada uno está exento como fila.
  for (const tabla of Object.keys(LIBROS)) assert.ok(Object.hasOwn(TABLAS_QUE_NO_SE_ANOTAN, tabla), tabla);
});

test("la migración es aditiva y garantiza una sola prueba abierta por usuario", () => {
  const sql = sinComentarios(
    readFileSync(new URL("../../prisma/migrations/20261206230000_prueba_erp/migration.sql", import.meta.url), "utf8").replace(/--[^\n]*/g, "")
  );
  // Ninguna sentencia que borre, cambie o vacíe algo existente. Las FK nuevas
  // dicen "ON DELETE RESTRICT": por eso se mira el comienzo de cada sentencia.
  assert.doesNotMatch(sql, /^\s*(DROP|DELETE|UPDATE|TRUNCATE|INSERT)\b/im);
  for (const alter of sql.match(/^\s*ALTER\s+TABLE\s+"[^"]+"/gim) ?? []) assert.match(alter, /"PruebaErp(Registro)?"/, alter);
  for (const alter of sql.match(/^\s*ALTER\s+TYPE\b/gim) ?? []) assert.fail(`altera un tipo existente: ${alter}`);
  assert.match(sql, /CREATE UNIQUE INDEX "PruebaErp_una_abierta_por_usuario" ON "PruebaErp"\("usuarioId"\) WHERE "estado" = 'ABIERTA'/);
});
