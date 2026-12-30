// PEDIR AL DEPÓSITO DESDE EL CHAT LO MISMO QUE YA SALIÓ (2026-12-30).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/listaDelChatConPedidoPreparado.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Un renglón igual a otro de los últimos 10 minutos no se cargaba, aunque aquel
// pedido ya se hubiera enviado y preparado: se pidieron 3 productos, el chat
// dijo 3 y cargó 2. Con `armar_pedido_deposito` y las rutas del pedido:
//
//   A. Aquel pedido ya salió: el renglón igual es nuevo y se carga.
//   B. Un reintento de verdad, sobre el pedido que se está armando, no duplica,
//      y la respuesta dice cuántos se cargaron ahora y cuáles ya estaban.
//   C. Sobre el enviado que el depósito no empezó, tampoco duplica.
//   D. Empezado, no se carga nada y lo dice.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-lista-del-chat-0123456789";
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { montarLocalPos, pedido, leer, sesionDe } = await import("./lib/aud2Fixture.mjs");
const R = {
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  editar: await import("../../app/api/pos-transferencias/detalle/editar/route.js"),
  enviar: await import("../../app/api/pos-transferencias/enviar/route.js"),
};

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  if (!cond) { ok(t, cond, d); throw new Error(`requisito: ${t} — ${d}`); }
}

const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
const marca = `ci-lista-chat-${Date.now()}`;
const PERMISOS = ["pedidos.editar", "pedidos.solicitar", "pedidos.ver", "pos_transferencias.enviar", "pos_transferencias.ver"];

try {
  const f = await montarLocalPos(c, { marca, permisos: PERMISOS });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: f.grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id } });
  const cuentaDep = await c.usuario.create({ data: { nombre: `${marca}-dep`, email: `${marca}-dep@ci.local`, passwordHash: "x", rolId: f.rol.id, localId: dep.id } });
  const enDep = { sesion: sesionDe(cuentaDep, dep.id, PERMISOS) };
  const [YERBA, ARROZ, FIDEOS] = ["yerba", "arroz", "fideos"].map((x) => `${x} ${marca}`);
  const ids = {};
  for (const nombre of [YERBA, ARROZ, FIDEOS]) {
    ids[nombre] = (await crearProductoVendible(c, { grupoId: f.grupo.id, localId: dep.id, nombre, precioVenta: 1000, precioCosto: 600, stock: 1000 })).productoLocalId;
  }

  async function armar(...renglones) {
    const usuario = await leerUsuario(c, f.cuenta.id);
    const r = await ejecutarHerramienta(HERRAMIENTA.armar_pedido_deposito, { localId: f.local.id, renglones: renglones.map(([texto, cantidad]) => ({ texto, cantidad })) }, { usuario, clienteId: 8105, origen: "http://ci", db: c });
    const texto = r.content?.[0]?.text ?? "";
    let datos = null;
    try { datos = JSON.parse(texto); } catch { datos = null; }
    return { error: r.isError === true, texto, datos };
  }
  const estados = (r) => r.datos?.renglones?.map((x) => x.estado);
  const ruta = async (cual, url, quien, cuerpo) => {
    const r = await leer(await R[cual].POST(pedido(`http://ci/api/pos-transferencias/${url}`, quien, cuerpo)));
    requerir(`${url} contesta ok`, r.ok === true, json(r).slice(0, 300));
    return r;
  };
  const solicitar = (posId) => ruta("solicitar", "solicitar", f.quien, { posId });
  const linea = (posId, nombre) => c.posTransferenciaDetalle.findFirst({ where: { posTransferenciaId: posId, productoId: ids[nombre] } });
  const preparar = async (posId, nombre) => ruta("editar", "detalle/editar", enDep, { detalleId: (await linea(posId, nombre)).id, preparado: 5, unidadPreparada: "UNIDAD" });
  const pide = async (posId) => {
    const lineas = await c.posTransferenciaDetalle.findMany({ where: { posTransferenciaId: posId }, orderBy: { id: "asc" }, select: { sugerido: true } });
    return lineas.map((l) => Number(l.sugerido));
  };

  seccion("A · Aquel pedido ya salió");
  const primero = await armar([YERBA, 5]);
  igual("el primero se carga", estados(primero), ["cargado"]);
  const viejo = primero.datos.pedido;
  await solicitar(viejo);
  await preparar(viejo, YERBA);
  await ruta("enviar", "enviar", enDep, { posId: viejo });
  const segundo = await armar([YERBA, 5], [ARROZ, 3], [FIDEOS, 2]);
  igual("se piden 3 y se cargan 3", estados(segundo), ["cargado", "cargado", "cargado"]);
  const nuevo = segundo.datos.pedido;
  ok("en un pedido nuevo", nuevo !== viejo, `${viejo} y ${nuevo}`);
  igual("los 3 están en el pedido", await pide(nuevo), [5, 3, 2]);
  ok("y lo dice", /^3 productos cargados\. /.test(segundo.datos.mensaje), segundo.datos.mensaje);

  seccion("B · Un reintento de verdad");
  const otraVez = await armar([YERBA, 5], [ARROZ, 3], [FIDEOS, 4]);
  igual("lo que ya entró no suma y lo nuevo sí", [estados(otraVez), await pide(nuevo)], [["ya cargado", "ya cargado", "cargado"], [5, 3, 6]]);
  ok(
    "la respuesta dice cuántos se cargaron ahora y cuáles ya estaban",
    otraVez.datos.mensaje.startsWith(`1 producto cargado ahora; ya estaban de hace un momento y no se volvieron a sumar: «${YERBA}», «${ARROZ}». `),
    otraVez.datos.mensaje
  );

  seccion("C · El enviado que el depósito no empezó");
  await solicitar(nuevo);
  const enviado = await armar([YERBA, 5]);
  igual("el reintento no queda por aceptar", [estados(enviado), await c.posTransferenciaPorAceptar.count({ where: { posTransferenciaId: nuevo } })], [["ya cargado"], 0]);

  seccion("D · El depósito ya lo empezó");
  await preparar(nuevo, YERBA);
  const empezado = await armar([YERBA, 5]);
  ok("no se carga nada, y lo dice", empezado.error && /ya está preparando/.test(empezado.texto), empezado.texto.slice(0, 300));
  igual("el pedido queda igual", await pide(nuevo), [5, 3, 6]);
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
