// lib/diagnostico/diagnostico.test.mjs
//
// Los candados de las piezas puras del diagnóstico (2026-12-08): qué se tapa,
// cómo se agrupa un error, cómo terminó una llamada, de dónde vino un pedido, y
// que registrar un error nunca rompe al que lo pidió. Lo que toca la base
// —grabar, borrar a los 90 y 30 días, los chequeos, la empresa— se prueba en
// `scripts/pruebas-db/diagnosticoDelSistema.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

const { TAPADO, taparTexto, taparValor, esNombreSensible } = await import("./sensible.js");
const R = await import("./registroDeErrores.js");
const { ESTADO_LLAMADA, estadoDeLaLlamada } = await import("./llamadasMcp.js");
const { MOTIVO_CONFIRMACION } = await import("../mcp/confirmaciones.js");
const { filtroDeErrores } = await import("./consultaDeErrores.js");
const { estaInactivo, mensajeProductoInactivo, errProductoInactivo } = await import("../pos-ventas/productoInactivo.js");

// ── LO SENSIBLE ────────────────────────────────────────────────────────────

test("taparTexto: la clave de una URL, un Bearer, un JWT y un clave=valor no quedan escritos", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MTIzNDV9.abcdefghijklmnop";
  const t = taparTexto(`conectando a postgresql://erp:SuperSecreta@db:5432/x con Authorization: Bearer abcdefgh12345678 y ${jwt}; password=hunter22 token: "tk_9999999"`);
  for (const secreto of ["SuperSecreta", "erp:", "abcdefgh12345678", jwt, "hunter22", "tk_9999999"]) assert.ok(!t.includes(secreto), `quedó ${secreto}: ${t}`);
  assert.ok(t.includes(`postgresql://${TAPADO}@db:5432/x`), t);
  // Lo que no es secreto sigue legible.
  assert.ok(t.startsWith("conectando a"), t);
});

test("taparValor: tapa por NOMBRE sin mirar el valor, en cualquier profundidad, y no muta el original", () => {
  const original = { productoId: 12, pin: "1234", cuerpo: { password: "x", items: [{ cookie: "a=b", nombre: "YERBA" }] }, confirmacionId: "c-1", motivo: "token=zzz123" };
  const tapado = taparValor(original);
  assert.deepEqual(tapado, { productoId: 12, pin: TAPADO, cuerpo: { password: TAPADO, items: [{ cookie: TAPADO, nombre: "YERBA" }] }, confirmacionId: TAPADO, motivo: `token=${TAPADO}` });
  assert.equal(original.pin, "1234");
  for (const n of ["password", "Contraseña", "AUTH_SECRET", "authorization", "apiKey", "pin"]) assert.ok(esNombreSensible(n), n);
  for (const n of ["productoId", "nombre", "cantidad", "localId", "opinion"]) assert.ok(!esNombreSensible(n), n);
});

// ── LA HUELLA ──────────────────────────────────────────────────────────────

test("la huella: el mismo error con otro id, otro número u otro nombre es el mismo; otra ruta u otro tipo, no", () => {
  const a = R.filaDelError(new TypeError("No existe el producto 12 «YERBA»"), { ruta: "/api/ventas/12/anular?x=1" });
  const b = R.filaDelError(new TypeError("No existe el producto 9981 «AZÚCAR»"), { ruta: "/api/ventas/77/anular" });
  const otraRuta = R.filaDelError(new TypeError("No existe el producto 12 «YERBA»"), { ruta: "/api/compras/12/anular" });
  const otroTipo = R.filaDelError(new RangeError("No existe el producto 12 «YERBA»"), { ruta: "/api/ventas/12/anular" });
  assert.equal(a.huella, b.huella);
  assert.notEqual(a.huella, otraRuta.huella);
  assert.notEqual(a.huella, otroTipo.huella);
  assert.equal(a.ruta, "/api/ventas/12/anular", "la ruta se guarda sin la consulta");
  assert.equal(a.tipo, "TypeError");
});

test("la fila del error: el mensaje y la pila salen tapados y recortados; el contexto no cambia la huella", () => {
  const e = new Error("falló con password=abc123 en postgresql://u:clave@h/db");
  const f = R.filaDelError(e, { origen: R.ORIGEN_ERROR.POS, metodo: "post", usuarioId: "7", operacionId: "unificacion:3", contexto: "[pos] crear venta" });
  assert.ok(!f.mensaje.includes("abc123") && !f.mensaje.includes("clave@"), f.mensaje);
  assert.ok(!f.pila.includes("abc123"), "la pila también");
  assert.ok(f.pila.split("\n").length <= 12);
  assert.equal(f.metodo, "POST");
  assert.equal(f.usuarioId, 7);
  assert.equal(f.origen, "POS");
  assert.ok(f.mensaje.startsWith("[pos] crear venta — "));
  assert.equal(f.huella, R.filaDelError(e, {}).huella, "quién lo anotó no separa errores");
});

test("de dónde vino: MCP, POS, pantalla o servidor", () => {
  assert.equal(R.origenDelPedido({ ruta: "/api/mcp" }), "MCP");
  assert.equal(R.origenDelPedido({ ruta: "/api/productos/obtener", enMcp: true }), "MCP");
  assert.equal(R.origenDelPedido({ ruta: "/api/pos-ventas/crear" }), "POS");
  assert.equal(R.origenDelPedido({ ruta: "/api/productos/obtener", referer: "https://erp/modulos/pos-ventas" }), "POS");
  assert.equal(R.origenDelPedido({ ruta: "/api/productos/obtener", referer: "https://erp/modulos/productos" }), "PANTALLA");
  assert.equal(R.origenDelPedido({}), "SERVIDOR");
});

// ── QUE EL REGISTRO NO ROMPA ───────────────────────────────────────────────

test("registrarError nunca tira: con la base caída devuelve null y no se cuelga", async () => {
  R.reiniciarRegistro();
  const caida = { errorDelSistema: { create: async () => { throw new Error("connection refused"); } }, usuario: { findUnique: async () => null } };
  assert.equal(await R.registrarError(caida, new Error("x"), {}), null);
  const colgada = { errorDelSistema: { create: () => new Promise(() => {}) }, usuario: { findUnique: async () => null } };
  const t0 = Date.now();
  // El tope está `unref`: en el servidor no retiene el proceso. Acá algo tiene
  // que mantener vivo el bucle mientras espera.
  const vivo = setTimeout(() => {}, 10_000);
  assert.equal(await R.registrarError(colgada, new Error("y"), {}), null);
  clearTimeout(vivo);
  assert.ok(Date.now() - t0 < 5_000, "el tope corta la espera");
});

test("registrarError: el mismo objeto se guarda una vez, y más de MAXIMO_POR_MINUTO por minuto no se guardan", async () => {
  R.reiniciarRegistro();
  const filas = [];
  const db = { errorDelSistema: { create: async ({ data }) => (filas.push(data), { id: filas.length }), deleteMany: async () => ({ count: 0 }) }, usuario: { findUnique: async () => null } };
  const e = new Error("una vez");
  assert.equal(await R.registrarError(db, e, {}), 1);
  assert.equal(await R.registrarError(db, e, {}), null);
  assert.ok(R.yaSeRegistro(e));
  for (let i = 0; i < R.MAXIMO_POR_MINUTO + 10; i += 1) await R.registrarError(db, new Error(`n${i}`), {});
  assert.equal(filas.length, R.MAXIMO_POR_MINUTO);
  assert.equal(filas[0].grupoId, null, "sin usuario, sin empresa");
  R.reiniciarRegistro();
});

// ── CÓMO TERMINÓ UNA LLAMADA ───────────────────────────────────────────────

test("estado de la llamada: bien, error, rechazada por permiso o por confirmación", () => {
  assert.equal(estadoDeLaLlamada({ ok: true, status: 200 }), ESTADO_LLAMADA.BIEN);
  assert.equal(estadoDeLaLlamada({ ok: false, status: 500, error: "La operación falló" }), ESTADO_LLAMADA.ERROR);
  assert.equal(estadoDeLaLlamada({ ok: false, status: 403, error: "Sin permiso" }), ESTADO_LLAMADA.RECHAZADA_PERMISO);
  assert.equal(estadoDeLaLlamada({ ok: false, status: 401 }), ESTADO_LLAMADA.RECHAZADA_PERMISO);
  for (const m of Object.values(MOTIVO_CONFIRMACION)) assert.equal(estadoDeLaLlamada({ ok: false, status: 409, error: m }), ESTADO_LLAMADA.RECHAZADA_CONFIRMACION, m);
  assert.equal(estadoDeLaLlamada({ ok: false, status: 400, error: "x", rechazo: ESTADO_LLAMADA.RECHAZADA_PERMISO }), ESTADO_LLAMADA.RECHAZADA_PERMISO);
});

// ── LA EMPRESA ─────────────────────────────────────────────────────────────

test("la consulta de errores exige la empresa, y ve la suya más los sin empresa", () => {
  assert.throws(() => filtroDeErrores({ desde: new Date(), hasta: new Date() }));
  const f = filtroDeErrores({ grupoId: 4, desde: new Date(0), hasta: new Date(1), origen: "POS" });
  assert.deepEqual(f.OR, [{ grupoId: 4 }, { grupoId: null }]);
  assert.equal(f.origen, "POS");
});

// ── EL PRODUCTO INACTIVO ───────────────────────────────────────────────────

test("producto inactivo: la ficha apagada o la fila de la ubicación apagada; el mensaje dice cuál", () => {
  assert.equal(estaInactivo({ activo: true, base: { activo: true } }), false);
  assert.equal(estaInactivo({ activo: false, base: { activo: true } }), true);
  assert.equal(estaInactivo({ activo: true, base: { activo: false } }), true);
  assert.equal(estaInactivo({ activo: true }), true, "sin la ficha no se puede afirmar que esté activo");
  assert.equal(mensajeProductoInactivo({ productoBaseId: 33, nombre: "YERBA" }).startsWith("El producto #33 está inactivo"), true);
  const e = errProductoInactivo({ productoBaseId: 33 });
  assert.equal(e.esProductoInactivo, true);
  assert.equal(e.status, 409);
  assert.equal(e.productoBaseId, 33);
});
