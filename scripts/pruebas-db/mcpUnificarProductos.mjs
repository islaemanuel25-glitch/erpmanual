// UNIFICAR PRODUCTOS DUPLICADOS DESDE EL MCP, CONTRA POSTGRES (2026-12-08).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpUnificarProductos.mjs
//
// unificar_productos y deshacer_unificacion, corridas por `ejecutarHerramienta`
// —lo mismo que corre el servidor MCP— con sus dos pasos, sobre productos de
// PRUEBA sembrados acá (nunca los reales):
//
//   · la previsualización no escribe en ninguna tabla y muestra stock, costo y
//     precio por ubicación, el factor distinto y los códigos;
//   · al aplicar: el stock suma unidades por ubicación (+40 y −40 dan 0), el
//     libro lo anota como UNIFICACION neto cero, los duplicados quedan en cero,
//     desactivados, sin códigos y marcados en la Bitácora; vínculos, surtidos y
//     el código propio pasan al principal; el escáner ya no encuentra al
//     duplicado; la confirmación es de un solo uso;
//   · consultar_historial_producto del principal trae la historia del absorbido,
//     marcada, y el cuadre cierra por producto y con los absorbidos;
//   · bloqueos: kilo contra unidad, cada pendiente del duplicado listado, códigos
//     que no entran (y elegirlos), quien no administra la ficha, otra empresa,
//     sin permiso y un duplicado ya unificado;
//   · deshacer después de una venta real: devuelve lo transferido aunque el
//     principal quede negativo, devuelve códigos, código propio, vínculos y
//     surtidos; lo que alguien cambió después no se toca y se informa; dos veces no;
//   · confirmación vencida o con el estado cambiado → no aplica;
//   · concurrencia: dos unificaciones a la vez aplican una; una venta que tiene
//     la fila de stock hace esperar a la unificación; una venta real en carrera
//     no deja el stock mal;
//   · revertir_prueba_erp deshace una unificación hecha en una prueba;
//   · ventas, compras, transferencias, pedidos y movimientos: intactos.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-unificar-0123456789abcdef";
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { retenerFilaDeStock, esperarEnFila } = await import("./carreraForzada.mjs");
const { ACCION_UNIFICAR, ACCION_DESHACER, MOTIVO_CAMBIO, unificarProductos } = await import("../../lib/productos/unificacion/unificacionServer.js");
const { categoriaDelOrigen, CATEGORIA } = await import("../../lib/stock/libro/explicacionDelValor.js");
const { TIPO } = await import("../../lib/productos/historial/lineaDeTiempo.js");
const rutaVender = await import("../../app/api/pos-ventas/crear/route.js");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}
const N = (v) => (v == null ? null : Number(v));

const ORIGEN = "http://ci";
const CONEXION = 8209;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Corre una herramienta como el usuario; una de dos pasos sin confirmacionId, por su previsualizar_. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada], args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}
/** Previsualiza y, si da confirmacionId, aplica con los mismos argumentos. */
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}
const unificar = (u, args) => enDos("unificar_productos", u, args);
const deshacer = (u, args) => enDos("deshacer_unificacion", u, args);
const historial = (u, args) => herramienta("consultar_historial_producto", u, args);

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(handler, metodo, ruta, { cuerpo, cookie }) {
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** Las filas de TODAS las tablas del esquema, para afirmar que una previsualización no escribió nada. */
async function filasDeTodo() {
  const tablas = await c.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`;
  const r = {};
  for (const { tablename } of tablas) {
    // El registro del MCP (la llamada y la confirmación) es lo único que la previsualización escribe.
    if (tablename.startsWith("Mcp")) continue;
    const [{ n }] = await c.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
    r[tablename] = n;
  }
  return r;
}

// La marca DECRECE con el tiempo y empieza en "ci-0": el MCP recorre a lo sumo
// 30 ubicaciones por nombre, así que las de ésta van antes que las de corridas
// anteriores y que las de las otras pruebas ("ci-h…", "ci-p…").
const marca = `ci-0unif-0${9_999_999_999_999 - Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra (solo datos de prueba)");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-otra` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otra`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-solo-ver`, permisos: ["productos.ver"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uVer = await usuario("solo-ver", rolVer.id, dep.id);
  const uOtro = await usuario("admin-otra", rolAdmin.id, depOtro.id);
  // Del local A, con todos los permisos: su alcance es su local, y las fichas son del depósito.
  const uLocalA = await usuario("local-a", rolAdmin.id, localA.id);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Distribuidora`, creadoEnLocalId: dep.id } });

  let nBarra = 0;
  const barra = () => `77${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
  /** Un producto del depósito; `stocks`: localId → { cantidad, venta, propio }. */
  async function producto(nombre, { unidad = "pack", factor = 12, codigo = barra(), secundario = null, costo = 1200, venta = 1800, stocks = {} } = {}) {
    const p = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${marca} ${nombre}`, codigo_barra: codigo, codigo_barra_secundario: secundario,
        unidad_medida: unidad, factor_pack: unidad === "pack" ? factor : null, modo_stock: unidad === "pack" ? "BULTO" : undefined,
        precio_costo: costo, precio_venta: venta, margen: 50, redondeo_100: false, activo: true,
      },
    });
    const pl = {};
    for (const [localId, s] of Object.entries(stocks)) {
      const fila = await c.productoLocal.create({ data: { localId: Number(localId), baseId: p.id, activo: true, precio_venta: s.venta ?? null, codigo_barra_propio: s.propio ?? null } });
      await c.stockLocal.create({ data: { localId: Number(localId), productoId: fila.id, cantidad: s.cantidad } });
      pl[localId] = fila.id;
    }
    return { ...p, pl };
  }
  /** El stock de un producto en una ubicación, o null si no está ahí. */
  async function stockDe(p, localId) {
    const pl = await c.productoLocal.findUnique({ where: { localId_baseId: { localId, baseId: p.id } }, select: { id: true } });
    if (!pl) return null;
    return N((await c.stockLocal.findFirst({ where: { productoId: pl.id } }))?.cantidad);
  }
  const stocks = async (p) => [await stockDe(p, dep.id), await stockDe(p, localA.id), await stockDe(p, localB.id)];
  const ficha = (p) => c.productoBase.findUnique({ where: { id: p.id }, select: { activo: true, codigo_barra: true, codigo_barra_secundario: true, nombre: true } });

  const cP1 = barra();
  const propioD1 = `PROP-${String(Date.now()).slice(-6)}`;
  const P1 = await producto("Gaseosa 1L x12", { codigo: cP1, stocks: { [dep.id]: { cantidad: 40 }, [localA.id]: { cantidad: 5, venta: 2000 } } });
  const cD1 = barra();
  const D1 = await producto("Gaseosa 1L x6", { factor: 6, codigo: cD1, secundario: cP1, costo: 660, venta: 900, stocks: { [dep.id]: { cantidad: -40 }, [localA.id]: { cantidad: 7, propio: propioD1 }, [localB.id]: { cantidad: 3 } } });
  const PX = await producto("Gaseosa 1L naranja", { stocks: { [dep.id]: { cantidad: 1 } } });
  const vP1 = await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: P1.id, proveedorId: proveedor.id, codigoInterno: "P-1", descripcionProveedor: "GASEOSA X12", activo: true } });
  const vD1 = await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: D1.id, proveedorId: proveedor.id, codigoInterno: "D-1", descripcionProveedor: "GASEOSA X6", activo: true } });
  const surtido = await c.codigoProveedorSurtido.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, codigoInterno: "S-1", candidatos: [P1.id, D1.id, PX.id] } });

  const D2kilo = await producto("Gaseosa suelta por kilo", { unidad: "kg", stocks: { [dep.id]: { cantidad: 2 } } });
  const D3docs = await producto("Gaseosa con pendientes", { stocks: { [dep.id]: { cantidad: 20 }, [localA.id]: { cantidad: 4 } } });
  const c2a = barra(), c2b = barra(), c4 = barra();
  const P2 = await producto("Agua 2L", { codigo: c2a, secundario: c2b, stocks: { [dep.id]: { cantidad: 10 } } });
  const D4 = await producto("Agua 2L duplicada", { codigo: c4, stocks: { [dep.id]: { cantidad: 5 } } });
  const P3 = await producto("Soda 1.5L", { stocks: { [dep.id]: { cantidad: 8 }, [localA.id]: { cantidad: 2 } } });
  const D6 = await producto("Soda 1.5L dup", { stocks: { [dep.id]: { cantidad: 1 }, [localA.id]: { cantidad: 1 } } });
  const P4 = await producto("Jugo 1L", { stocks: { [dep.id]: { cantidad: 6 } } });
  const D7 = await producto("Jugo 1L dup", { stocks: { [dep.id]: { cantidad: 4 } } });
  const P5 = await producto("Tónica", { stocks: { [localA.id]: { cantidad: 9 } } });
  const D8 = await producto("Tónica dup", { stocks: { [localA.id]: { cantidad: 6 } } });
  const P6 = await producto("Cola light", { stocks: { [localA.id]: { cantidad: 10 } } });
  const D9 = await producto("Cola light dup", { stocks: { [localA.id]: { cantidad: 10 } } });
  const P7 = await producto("Pomelo", { stocks: { [dep.id]: { cantidad: 3 } } });
  const D10 = await producto("Pomelo dup", { stocks: { [dep.id]: { cantidad: 2 } } });

  // Los pendientes de D3, uno de cada tipo.
  const tEnviada = await c.transferencia.create({ data: { origenId: dep.id, destinoId: localA.id, estado: "Enviada", creadaPor: uAdmin.id } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: tEnviada.id, productoId: D3docs.pl[dep.id], cantidad: 2, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, D3docs.pl[dep.id])) } });
  const pedidoDep = await c.posTransferencia.create({ data: { origenId: localA.id, destinoId: dep.id, usuarioId: uAdmin.id, estado: "Solicitado" } });
  await c.posTransferenciaDetalle.create({ data: { posTransferenciaId: pedidoDep.id, productoId: D3docs.pl[dep.id], sugerido: 2, unidadSugerida: "BULTO" } });
  const pedidoProv = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "CONFIRMADO" } });
  await c.pedidoProveedorDetalle.create({ data: { pedidoId: pedidoProv.id, productoLocalId: D3docs.pl[dep.id], cantidad: 3, unidad: "BULTO", precioCosto: 1200 } });
  const comp = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: pedidoProv.id, localOperativoId: dep.id, estado: "CARGADO" } });
  await c.comprobanteLinea.create({ data: { comprobanteId: comp.id, orden: 1, textoCrudo: `${marca} renglón`, cantidad: 3, netoUnitario: 1200, subtotalImpreso: 3600, productoLocalId: D3docs.pl[dep.id], tipoRenglon: "MERCADERIA" } });
  const espera = await c.ventaEnEspera.create({ data: { localId: localA.id, origen: "CHAT", autorId: uAdmin.id, huella: `${marca}-espera` } });
  await c.ventaEnEsperaRenglon.create({ data: { ventaEnEsperaId: espera.id, productoLocalId: D3docs.pl[localA.id], cantidad: 2, orden: 1 } });

  // La caja del local A, para las ventas reales.
  const op = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-op` });
  const cajero = await usuario("cajero", rolAdmin.id, localA.id);
  const turno = await abrirTurnoDePrueba(c, { localId: localA.id, vendedorId: cajero.id, operadorId: op.id, montoInicial: 10000 });
  const tokenCaja = jwt.sign({ id: cajero.id, nombre: cajero.nombre, email: cajero.email, rolId: cajero.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
  const cookieCaja = `erpazul_sesion=${tokenCaja}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
  const vender = (p, cantidad) =>
    comoPantalla(rutaVender, "POST", "/api/pos-ventas/crear", {
      cookie: cookieCaja,
      cuerpo: {
        clientTxnId: clave(), localId: localA.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: p.id, nombre: p.nombre, precio: 150, cantidad, precioCosto: 100 })],
      },
    });

  // Lo que nunca se toca.
  const todos = [P1, D1, PX, D2kilo, D3docs, P2, D4, P3, D6, P4, D7, P5, D8, P6, D9, P7, D10];
  const baseIds = todos.map((p) => p.id);
  const plIdsSembrados = todos.flatMap((p) => Object.values(p.pl));
  const documentos = async () => ({
    transferencias: await c.transferenciaDetalle.findMany({ where: { productoId: { in: plIdsSembrados } }, orderBy: { id: "asc" } }),
    pedidosDeposito: await c.posTransferenciaDetalle.findMany({ where: { productoId: { in: plIdsSembrados } }, orderBy: { id: "asc" } }),
    pedidosProveedor: await c.pedidoProveedorDetalle.findMany({ where: { productoLocalId: { in: plIdsSembrados } }, orderBy: { id: "asc" } }),
    recepciones: await c.comprobanteLinea.findMany({ where: { productoLocalId: { in: plIdsSembrados } }, orderBy: { id: "asc" } }),
    enEspera: await c.ventaEnEsperaRenglon.findMany({ where: { productoLocalId: { in: plIdsSembrados } }, orderBy: { id: "asc" } }),
  });
  const documentosAntes = await documentos();
  const movimientosAntes = await c.movimientoStock.findMany({ where: { productoBaseId: { in: baseIds } }, orderBy: { id: "asc" } });
  igual("siembra: el principal y el duplicado con stock en las ubicaciones", [await stocks(P1), await stocks(D1)], [[40, 5, null], [-40, 7, 3]]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · la previsualización no escribe y muestra cada ubicación");
  // ═════════════════════════════════════════════════════════════════════════
  const args1 = { localId: dep.id, principalId: P1.id, duplicadoIds: [D1.id], motivo: "Se cargó dos veces la misma gaseosa" };
  {
    const antes = await filasDeTodo();
    const vista = await herramienta("unificar_productos", uAdmin, args1);
    requerir("da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("no escribió en ninguna tabla (fuera del registro del MCP)", await filasDeTodo(), antes);
    const u = Object.fromEntries(vista.datos.ubicaciones.map((x) => [x.localId, x]));
    igual("depósito: 40 + (−40) = 0", [u[dep.id].stock.principal.unidades, u[dep.id].stock.duplicados[0].unidades, u[dep.id].stock.despues.unidades], [40, -40, 0]);
    igual("local A: 5 + 7 = 12 (1 bulto de 12)", [u[localA.id].stock.despues.unidades, u[localA.id].stock.despues.bultos], [12, 1]);
    igual("local B: el principal no estaba, se crea con 3", [u[localB.id].seCreaEnElPrincipal, u[localB.id].stock.despues.unidades], [true, 3]);
    igual("local A: el precio propio del principal antes y después; el costo hereda", [u[localA.id].precio.antes.bulto, u[localA.id].precio.despues.bulto, u[localA.id].costo.hereda, u[localA.id].costo.despues.bulto], [2000, 2000, true, 1200]);
    ok("marca el factor distinto (unidades, no bultos)", vista.datos.avisos.some((a) => a.includes("se suman UNIDADES, no bultos")), json(vista.datos.avisos));
    igual("los códigos: los dos distintos, el repetido una vez", [vista.datos.codigos.todos, vista.datos.codigos.noEntran], [[cP1, cD1], []]);
    ok("el mensaje dice cada ubicación", vista.datos.mensaje.includes(`${marca}-localA: stock 5 u + #${D1.id} 7 u → 12 u`), vista.datos.mensaje);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · aplicar: stock, libro, duplicados, códigos y macheo");
  // ═════════════════════════════════════════════════════════════════════════
  let op1;
  const ultimoAntes = (await c.movimientoStock.aggregate({ _max: { id: true } }))._max.id ?? 0;
  {
    const r = await unificar(uAdmin, args1);
    requerir("aplica", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    op1 = r.hecho.datos.operacion;
    ok("devuelve la operación unificacion:N", /^unificacion:\d+$/.test(op1), op1);
    igual("el principal: 0 en el depósito, 12 en A, 3 en B", await stocks(P1), [0, 12, 3]);
    igual("el duplicado: 0 en todas", await stocks(D1), [0, 0, 0]);
    const movs = await c.movimientoStock.findMany({ where: { id: { gt: ultimoAntes }, productoBaseId: { in: [P1.id, D1.id] } }, orderBy: { id: "asc" } });
    igual("el libro: todo con origen UNIFICACION", [...new Set(movs.map((m) => m.origen))], ["UNIFICACION"]);
    const neto = {};
    for (const m of movs) neto[m.localId] = (neto[m.localId] ?? 0) + (N(m.cantidadPosterior) ?? 0) - (N(m.cantidadAnterior) ?? 0);
    igual("neto cero para la empresa en cada ubicación", [neto[dep.id], neto[localA.id], neto[localB.id]], [0, 0, 0]);
    igual("salida del duplicado y entrada del principal, misma cantidad", movs.filter((m) => m.localId === localA.id).map((m) => [m.productoBaseId, N(m.cantidadAnterior), N(m.cantidadPosterior)]), [[D1.id, 7, 0], [P1.id, 5, 12]]);
    ok("todas las filas con la misma referencia de la escritura", new Set(movs.map((m) => m.origenRef)).size === 1 && /^unificacion:[0-9a-f-]{36}$/.test(movs[0].origenRef), json(movs.map((m) => m.origenRef)));
    igual("no es compra, venta ni conteo: va a OTROS", categoriaDelOrigen("UNIFICACION"), CATEGORIA.OTROS);

    igual("el duplicado: desactivado y sin códigos", await ficha(D1), { activo: false, codigo_barra: null, codigo_barra_secundario: null, nombre: D1.nombre });
    const f1 = await ficha(P1);
    igual("el principal: activo con los dos códigos", [f1.activo, f1.codigo_barra, f1.codigo_barra_secundario], [true, cP1, cD1]);
    const porCodigo = await c.productoBase.findMany({ where: { grupoId: grupo.id, OR: [{ codigo_barra: cD1 }, { codigo_barra_secundario: cD1 }] }, select: { id: true } });
    igual("el escáner encuentra el código del duplicado solo en el principal", porCodigo.map((x) => x.id), [P1.id]);
    const propios = await c.productoLocal.findMany({ where: { localId: localA.id, codigo_barra_propio: propioD1 }, select: { baseId: true } });
    igual("el código propio del duplicado en A pasó al principal", propios.map((x) => x.baseId), [P1.id]);
    const vinc = await c.productoCodigoProveedor.findMany({ where: { id: { in: [vP1.id, vD1.id] } }, orderBy: { id: "asc" }, select: { productoBaseId: true } });
    igual("los vínculos del proveedor apuntan al principal", vinc.map((v) => v.productoBaseId), [P1.id, P1.id]);
    igual("el surtido: el duplicado reemplazado por el principal, sin repetir", (await c.codigoProveedorSurtido.findUnique({ where: { id: surtido.id } })).candidatos, [P1.id, PX.id]);
    const plB = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: localB.id, baseId: P1.id } } });
    igual("en B el principal hereda costo y precio de la ficha", [N(plB?.precio_costo), N(plB?.precio_venta)], [null, null]);

    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(op1.split(":")[1]) } });
    const u = fila.cambios[0].unificacion;
    igual("la Bitácora: acción, origen MCP, usuario, marca y motivo", [fila.accion, fila.origen, fila.usuarioId, u.principalId, u.duplicados.map((d) => d.productoId), u.motivo], [ACCION_UNIFICAR, "MCP", uAdmin.id, P1.id, [D1.id], args1.motivo]);
    const reenviada = await herramienta("unificar_productos", uAdmin, { ...args1, confirmacionId: r.vista.datos.confirmacionId });
    ok("la confirmación reenviada no aplica", reenviada.error && reenviada.texto.includes(MOTIVO_CONFIRMACION.USADA), reenviada.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · el historial del principal trae al absorbido y cierra");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const h = await historial(uAdmin, { productoId: P1.id });
    requerir("lee el historial", !h.error && h.datos?.ok, h.texto);
    igual("absorbidos: el duplicado, con la operación", h.datos.absorbidos.map((a) => [a.productoId, a.operacion]), [[D1.id, op1]]);
    const propia = h.datos.eventos.find((e) => e.tipo === TIPO.UNIFICACION && !e.absorbidoDe);
    ok("el evento de la unificación en el principal", propia && propia.descripcion.includes(`absorbió a #${D1.id}`), json(propia));
    igual("con lo que entró en A según el libro", propia?.stock?.find((s) => s.localId === localA.id)?.unidades, 7);
    const delAbsorbido = h.datos.eventos.filter((e) => e.absorbidoDe?.productoId === D1.id);
    ok("la historia del absorbido viene marcada", delAbsorbido.length >= 2 && delAbsorbido.every((e) => e.descripcion.startsWith(`[absorbido: #${D1.id}`)), json(delAbsorbido.map((e) => e.descripcion)));
    ok("incluye su propia salida por la unificación", delAbsorbido.some((e) => e.tipo === TIPO.UNIFICACION && e.stock.some((s) => s.localId === localA.id && s.unidades === -7)), json(delAbsorbido.map((e) => [e.tipo, e.stock])));
    requerir("el cuadre aplica", h.datos.cuadre.aplica === true, json(h.datos.cuadre));
    ok("cierra en cada ubicación, por producto y con los absorbidos", h.datos.cuadre.cierra === true && h.datos.cuadre.ubicaciones.every((u) => u.conAbsorbidos?.cierra === true), json(h.datos.cuadre.ubicaciones.map((u) => [u.ubicacion, u.cierra, u.conAbsorbidos])));
    const enA = h.datos.cuadre.ubicaciones.find((u) => u.localId === localA.id);
    igual("en A: la suma de los dos productos da el stock del principal", [enA.conAbsorbidos.sumaDeMovimientos, enA.conAbsorbidos.stockActual], [12, 12]);
    const hd = await historial(uAdmin, { productoId: D1.id });
    const marcaDup = hd.datos?.eventos?.find((e) => e.tipo === TIPO.UNIFICACION);
    ok("el historial del duplicado dice en quién se unificó", marcaDup?.descripcion?.includes(`Unificado en #${P1.id}`) && hd.datos.cuadre.cierra === true, json(marcaDup));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · lo que no se unifica");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const kilo = await herramienta("unificar_productos", uAdmin, { localId: dep.id, principalId: P3.id, duplicadoIds: [D2kilo.id], motivo: "x" });
    ok("kilo contra unidad: no, y lo dice", kilo.error && !kilo.datos?.confirmacionId && kilo.texto.includes("kilo contra unidad"), kilo.texto);
    const docs = await herramienta("unificar_productos", uAdmin, { localId: dep.id, principalId: P3.id, duplicadoIds: [D3docs.id], motivo: "x" });
    ok("con pendientes: no", docs.error && !docs.datos?.confirmacionId, docs.texto);
    ok("lista el pedido a proveedor", docs.texto.includes(`pedido a proveedor #${pedidoProv.id}`), docs.texto);
    ok("lista el pedido al depósito", docs.texto.includes(`pedido al depósito #${pedidoDep.id}`), docs.texto);
    ok("lista la transferencia sin recibir", docs.texto.includes(`transferencia #${tEnviada.id}`), docs.texto);
    ok("lista la recepción preparada", docs.texto.includes(`recepción preparada #${comp.id}`), docs.texto);
    ok("lista la venta en espera", docs.texto.includes(`venta en espera #${espera.id}`), docs.texto);
    const otra = await herramienta("unificar_productos", uOtro, { localId: depOtro.id, principalId: P3.id, duplicadoIds: [D6.id], motivo: "x" });
    ok("otra empresa: no existe para ella", otra.error && otra.texto.includes("no existe en tu empresa"), otra.texto);
    const sinPermiso = await herramienta("unificar_productos", uVer, { localId: dep.id, principalId: P3.id, duplicadoIds: [D6.id], motivo: "x" });
    ok("sin productos.editar: no", sinPermiso.error && /productos\.editar/.test(sinPermiso.texto), sinPermiso.texto);
    const local = await herramienta("unificar_productos", uLocalA, { principalId: P3.id, duplicadoIds: [D6.id], motivo: "x" });
    ok("un local que no administra las fichas: no", local.error && local.texto.includes("la administra otra ubicación"), local.texto);
    const ya = await herramienta("unificar_productos", uAdmin, { localId: dep.id, principalId: P3.id, duplicadoIds: [D1.id], motivo: "x" });
    ok("un duplicado ya unificado: no", ya.error && ya.texto.includes(`ya está unificado en #${P1.id}`), ya.texto);
    igual("nada de eso escribió", [await stocks(P3), await stocks(D6), (await ficha(D3docs)).activo], [[8, 2, null], [1, 1, null], true]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · códigos que no entran: se elige, y lo cambiado después no se pisa");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { localId: dep.id, principalId: P2.id, duplicadoIds: [D4.id], motivo: "Agua duplicada" };
    const sin = await herramienta("unificar_productos", uAdmin, args);
    ok("tres códigos y la ficha guarda dos: pide elegir y los lista", sin.error && !sin.datos?.confirmacionId && sin.texto.includes("codigosDeBarras") && [c2a, c2b, c4].every((x) => sin.texto.includes(x)), sin.texto);
    const r = await unificar(uAdmin, { ...args, codigosDeBarras: [c4, c2a] });
    requerir("eligiendo, aplica", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    ok("la previsualización dijo cuál se pierde", r.vista.datos.mensaje.includes(`se pierden ${c2b}`), r.vista.datos.mensaje);
    const f = await ficha(P2);
    igual("quedan los elegidos, el primero como principal", [f.codigo_barra, f.codigo_barra_secundario], [c4, c2a]);
    igual("stock sumado en el depósito", await stockDe(P2, dep.id), 15);
    // Alguien cambia el código secundario del principal desde la ficha.
    const edit = await herramienta("editar_producto", uAdmin, { productoId: P2.id, codigoBarraSecundario: c2b, localId: dep.id });
    requerir("se edita el código del principal", !edit.error, edit.texto);
    const d = await deshacer(uAdmin, { operacion: r.hecho.datos.operacion, localId: dep.id });
    requerir("deshace igual", d.hecho && !d.hecho.error, d.hecho?.texto ?? d.vista.texto);
    ok("e informa que los códigos no se tocan", d.vista.datos.noSeTocan.some((t) => t.includes("(codigos)")) && d.vista.datos.noSeTocan.some((t) => t.includes("sus códigos de barras no vuelven")), json(d.vista.datos.noSeTocan));
    const f2 = await ficha(P2);
    igual("el principal queda con lo que alguien puso después", [f2.codigo_barra, f2.codigo_barra_secundario], [c4, c2b]);
    igual("el duplicado vuelve activo, sin pisar códigos", await ficha(D4), { activo: true, codigo_barra: null, codigo_barra_secundario: null, nombre: D4.nombre });
    igual("y cada uno con su stock", [await stockDe(P2, dep.id), await stockDe(D4, dep.id)], [10, 5]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · deshacer después de una venta: negativo, códigos y macheo");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const v = await vender(P1, 10);
    requerir("una venta real de 10 del principal en A", v.ok === true, json(v));
    igual("A quedó en 2", await stockDe(P1, localA.id), 2);
    const vista = await herramienta("deshacer_unificacion", uAdmin, { operacion: op1, localId: dep.id });
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const enA = vista.datos.stockDelPrincipal.find((s) => s.localId === localA.id);
    igual("muestra el principal en A: 2 → −5 (devuelve 7)", [enA.antes, enA.devuelve, enA.despues], [2, 7, -5]);
    ok("avisa el negativo y la venta posterior", vista.datos.avisos.some((a) => a.includes("stock negativo")) && vista.datos.avisos.some((a) => a.includes("1 movimiento(s)")), json(vista.datos.avisos));
    const hecho = await herramienta("deshacer_unificacion", uAdmin, { operacion: op1, localId: dep.id, confirmacionId: vista.datos.confirmacionId });
    requerir("deshace", !hecho.error, hecho.texto);
    igual("el principal: 40, −5 y 0", await stocks(P1), [40, -5, 0]);
    igual("el duplicado recupera exactamente lo que pasó", await stocks(D1), [-40, 7, 3]);
    igual("el duplicado: activo, con sus códigos", await ficha(D1), { activo: true, codigo_barra: cD1, codigo_barra_secundario: cP1, nombre: D1.nombre });
    const f1 = await ficha(P1);
    igual("el principal: su código de antes", [f1.codigo_barra, f1.codigo_barra_secundario], [cP1, null]);
    const propios = await c.productoLocal.findMany({ where: { localId: localA.id, codigo_barra_propio: propioD1 }, select: { baseId: true } });
    igual("el código propio vuelve al duplicado en A", propios.map((x) => x.baseId), [D1.id]);
    const vinc = await c.productoCodigoProveedor.findMany({ where: { id: { in: [vP1.id, vD1.id] } }, orderBy: { id: "asc" }, select: { productoBaseId: true } });
    igual("los vínculos vuelven a cada uno", vinc.map((x) => x.productoBaseId), [P1.id, D1.id]);
    igual("el surtido vuelve como estaba", (await c.codigoProveedorSurtido.findUnique({ where: { id: surtido.id } })).candidatos, [P1.id, D1.id, PX.id]);
    const movs = await c.movimientoStock.findMany({ where: { origen: "DESHACER_UNIFICACION", productoBaseId: { in: [P1.id, D1.id] } } });
    ok("el libro lo anota como deshacer unificación", movs.length >= 5, String(movs.length));
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(hecho.datos.operacion.split(":")[1]) } });
    igual("la Bitácora del deshacer", [fila.accion, fila.cambios[0].deshace], [ACCION_DESHACER, op1]);
    const otra = await herramienta("deshacer_unificacion", uAdmin, { operacion: op1, localId: dep.id });
    ok("la segunda vez no", otra.error && otra.texto.includes("ya se deshizo"), otra.texto);
    const h = await historial(uAdmin, { productoId: P1.id });
    ok("el historial: ya no absorbe a nadie, muestra unificar y deshacer, y cierra", h.datos.absorbidos.length === 0 && h.datos.eventos.some((e) => e.tipo === TIPO.UNIFICACION_DESHECHA) && h.datos.cuadre.cierra === true, json([h.datos.absorbidos, h.datos.cuadre.cierra]));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · confirmación vencida o con el estado cambiado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { localId: dep.id, principalId: P3.id, duplicadoIds: [D6.id], motivo: "Soda duplicada" };
    const vista = await herramienta("unificar_productos", uAdmin, args);
    requerir("previsualiza", !!vista.datos?.confirmacionId, vista.texto);
    const conf = await c.mcpConfirmacion.findFirst({ where: { herramienta: "unificar_productos", usuarioId: uAdmin.id }, orderBy: { id: "desc" } });
    await c.mcpConfirmacion.update({ where: { id: conf.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
    const vencida = await herramienta("unificar_productos", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("vencida: no aplica", vencida.error && vencida.texto.includes(MOTIVO_CONFIRMACION.VENCIDA), vencida.texto);
    const otra = await herramienta("unificar_productos", uAdmin, args);
    // En el medio, el duplicado vende en A.
    const v = await vender(D6, 1);
    requerir("una venta del duplicado en el medio", v.ok === true, json(v));
    const cambiada = await herramienta("unificar_productos", uAdmin, { ...args, confirmacionId: otra.datos.confirmacionId });
    ok("con el estado cambiado: no aplica", cambiada.error, cambiada.texto);
    igual("y no escribió", [await stocks(P3), await stocks(D6), (await ficha(D6)).activo], [[8, 2, null], [1, 0, null], true]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · concurrencia");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const aplicar = (principal, dup, esperado) =>
      conAuditoriaPropia(() => unificarProductos(c, { grupoId: grupo.id, localId: dep.id, usuarioId: uAdmin.id, principalId: principal.id, duplicadoIds: [dup.id], motivo: "carrera", aplicar: true, esperado }));
    const previa = (principal, dup) => unificarProductos(c, { grupoId: grupo.id, localId: dep.id, principalId: principal.id, duplicadoIds: [dup.id], motivo: "carrera" });

    // Dos unificaciones iguales a la vez: una aplica, la otra ve lo que dejó la primera.
    const p4 = await previa(P4, D7);
    const [r1, r2] = await Promise.all([aplicar(P4, D7, p4.huella), aplicar(P4, D7, p4.huella)]);
    igual("dos a la vez: una aplica y la otra no", [r1.aplicado === true, r2.aplicado === true].sort(), [false, true]);
    igual("el stock sumado una sola vez", [await stockDe(P4, dep.id), await stockDe(D7, dep.id)], [10, 0]);
    igual("una sola fila de la Bitácora", await c.auditoriaBitacora.count({ where: { grupoId: grupo.id, accion: ACCION_UNIFICAR, entidadId: String(P4.id) } }), 1);

    // Una venta real del duplicado que escribe ANTES que la unificación: la
    // unificación tiene que planificar sobre lo que dejó la venta, no sobre lo
    // que leyó antes. La fila se retiene para forzar el orden: la venta queda
    // encolada primero y la unificación detrás. Sin el FOR UPDATE del stock en
    // `bloquear`, la unificación lee 6 antes de encolarse y, al soltar, escribe
    // 9 + 6 en el principal después de que la venta dejó 5: inventa una unidad.
    const p5 = await previa(P5, D8);
    const retencion = await retenerFilaDeStock(c, { localId: localA.id, productoLocalId: D8.pl[localA.id] });
    const ventaEnCola = vender(D8, 1);
    // Hasta que cada una quede parada o termine, sin tope de reloj: si una no
    // espera, termina y la cuenta no llega.
    igual("la venta queda esperando la fila de stock", await esperarEnFila(c, 1, ventaEnCola), 1);
    const unificacionEnCola = aplicar(P5, D8, p5.huella);
    igual("la unificación queda esperando detrás", await esperarEnFila(c, 2, unificacionEnCola), 2);
    await retencion.soltar();
    const [venta5, r5] = await Promise.all([ventaEnCola, unificacionEnCola]);
    requerir("la venta entra", venta5.ok === true, json(venta5));
    ok("la unificación no aplica con lo que había leído antes de la venta", r5.aplicado !== true && r5.status === 409, json([r5.status, r5.error]));
    igual("y no se inventa ni se pierde stock: 9 + 6 − 1", (await stockDe(P5, localA.id)) + (await stockDe(D8, localA.id)), 14);
    const otraVez = await previa(P5, D8);
    const r5b = await aplicar(P5, D8, otraVez.huella);
    igual("previsualizada de nuevo, aplica sobre lo que dejó la venta", [r5b.aplicado, await stockDe(P5, localA.id), await stockDe(D8, localA.id)], [true, 14, 0]);

    // Una venta real en carrera con la unificación: gane quien gane, no se pierde ni se inventa stock.
    const p6 = await previa(P6, D9);
    const [venta, r6] = await Promise.all([vender(D9, 2), aplicar(P6, D9, p6.huella)]);
    const vendio = venta.ok === true ? 2 : 0;
    const total = (await stockDe(P6, localA.id)) + (await stockDe(D9, localA.id));
    igual("la suma de los dos es lo que había menos lo vendido", total, 20 - vendio);
    ok("si la venta entró antes, la unificación no aplicó con lo viejo", r6.aplicado !== true || (await stockDe(D9, localA.id)) <= 0, json([r6.status, venta.ok]));
    const h6 = await historial(uAdmin, { productoId: P6.id, localId: localA.id });
    const h9 = await historial(uAdmin, { productoId: D9.id, localId: localA.id });
    ok("y los dos cuadres cierran contra el libro", h6.datos?.cuadre?.cierra === true && h9.datos?.cuadre?.cierra === true, json([h6.datos?.cuadre, h9.datos?.cuadre]));
    console.log(`    (carrera real: venta ${venta.ok ? "entró" : "no entró"}, unificación ${r6.aplicado ? "aplicó" : `no aplicó (${r6.status})`})`);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · revertir_prueba_erp deshace una unificación de la prueba");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ini = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "Prueba de unificación", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const prueba = ini.datos.prueba;
    const r = await unificar(uAdmin, { localId: dep.id, sesionPrueba: prueba.id, principalId: P7.id, duplicadoIds: [D10.id], motivo: "Pomelo duplicado" });
    requerir("unifica en la prueba", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    const vista = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const item = vista.datos.items.find((i) => i.herramienta === "unificar_productos");
    igual("se revierte con deshacer_unificacion", [item?.decision, item?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["deshacer_unificacion"]]);
    const hecho = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id, confirmacionId: vista.datos.confirmacionId });
    requerir("revierte", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("los dos como antes de la prueba", [await stockDe(P7, dep.id), await stockDe(D10, dep.id), (await ficha(D10)).activo], [3, 2, true]);
    await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("10 · lo que nunca se toca");
  // ═════════════════════════════════════════════════════════════════════════
  igual("transferencias, pedidos, recepciones y ventas en espera: intactos", await documentos(), documentosAntes);
  const movimientosDespues = await c.movimientoStock.findMany({ where: { productoBaseId: { in: baseIds } }, orderBy: { id: "asc" } });
  igual("los movimientos de antes, intactos", movimientosDespues.slice(0, movimientosAntes.length), movimientosAntes);
  igual(
    "los nuevos: unificación, deshacer y las ventas reales",
    [...new Set(movimientosDespues.slice(movimientosAntes.length).map((m) => m.origen))].sort(),
    ["DESHACER_UNIFICACION", "UNIFICACION", "VENTA"]
  );
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-0unif-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
