// CAMBIAR LA PRESENTACIÓN DE PRODUCTOS DESDE EL MCP, CONTRA POSTGRES (2026-12-08).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpCambiarPresentacion.mjs
//
// cambiar_presentacion y deshacer_cambio_presentacion, corridas por
// `ejecutarHerramienta` —lo mismo que corre el servidor MCP— con sus dos pasos,
// sobre productos armados como el caso Poosh: x38 que pasa a x40, con stock en
// el depósito y en dos locales, uno heredando el precio y otro con precio
// propio.
//
//   · la previsualización no escribe y muestra cada ubicación;
//   · cambio_proveedor: las unidades iguales en todas las ubicaciones, el costo
//     por unidad igual y el del bulto × 40, el precio por unidad de los locales
//     igual, la herencia respetada, el depósito con su margen;
//   · correccion sin elegir → sin confirmacionId; con unidades y con bultos →
//     lo que mostró la previsualización;
//   · el libro de stock lo registra como CAMBIO_PRESENTACION (no entrada,
//     salida ni conteo); el Libro de Costos y la historia de precios, con su
//     origen y la operación;
//   · masivo de tres productos en una llamada;
//   · avisos de transferencias, pedidos, recepciones y ventas en espera, y
//     conservar bultos con mercadería en tránsito no se puede;
//   · deshacer vuelve todo; dos veces no; un cambio posterior no se pisa;
//   · confirmación vencida, reenviada o con el estado cambiado → no aplica;
//   · otra empresa no toca; sin permiso no; un local que no administra la
//     ficha, tampoco; la pantalla (sin MCP) deja la fila sin origen MCP;
//   · revertir_prueba_erp deshace un cambio hecho en una prueba;
//   · deshacer_cambio_precio no acepta la operación de un cambio de presentación;
//   · ventas, compras, transferencias, pedidos y movimientos: intactos.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-presentacion-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { ACCION_CAMBIAR, ACCION_DESHACER } = await import("../../lib/productos/presentacion/cambioDePresentacionServer.js");
const { TEXTO_PRESENTACION } = await import("../../lib/productos/presentacion/cambioDePresentacion.js");
const { categoriaDelOrigen, CATEGORIA } = await import("../../lib/stock/libro/explicacionDelValor.js");
const { ERROR_ES_CAMBIO_DE_PRESENTACION } = await import("../../app/api/productos/precios/deshacer/route.js");
const rutaCambiar = await import("../../app/api/productos/presentacion/route.js");
const rutaDeshacer = await import("../../app/api/productos/presentacion/deshacer/route.js");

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
// Las versiones de los libros traen BigInt (`version`, `txid`).
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8208;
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
const cambiar = (u, args) => enDos("cambiar_presentacion", u, args);
const deshacer = (u, args) => enDos("deshacer_cambio_presentacion", u, args);

/** La ruta como la llama una pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto), "content-type": "application/json" };
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-presen-${Date.now()}`;
const N = (v) => (v == null ? null : Number(v));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const localA = await c.local.create({ data: { nombre: `${marca}-local-hereda` } });
  const localB = await c.local.create({ data: { nombre: `${marca}-local-propio` } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-grupo-otro` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otro`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-solo-ver`, permisos: ["productos.ver"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uVer = await usuario("solo-ver", rolVer.id, dep.id);
  const uOtro = await usuario("admin-otro", rolAdmin.id, depOtro.id);
  // Del local con precio propio: su alcance es su local (no es administrador del sistema).
  const uLocalB = await usuario("local-propio", rolAdmin.id, localB.id);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Proveedor`, creadoEnLocalId: dep.id } });

  let nBarra = 0;
  const barra = () => `78${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
  /** Un producto del depósito x38: stock 95 en el depósito, 40 en el local que hereda y 10 en el de precio propio. */
  async function poosh(nombre) {
    const p = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} ${nombre}`, codigo_barra: barra(),
        unidad_medida: "pack", factor_pack: 38, modo_stock: "BULTO", precio_costo: 38000, precio_venta: 49400, margen: 30, redondeo_100: false, activo: true, proveedor_id: proveedor.id,
      },
    });
    const pl = {};
    for (const [l, venta, cantidad] of [[dep, null, 95], [localA, null, 40], [localB, 57000, 10]]) {
      const fila = await c.productoLocal.create({ data: { localId: l.id, baseId: p.id, activo: true, precio_venta: venta } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: fila.id, cantidad } });
      pl[l.id] = fila.id;
    }
    return { ...p, pl };
  }
  const p1 = await poosh("Poosh Lavanda");
  const p2 = await poosh("Poosh Cítrico");
  const p3 = await poosh("Poosh Marino");
  const p4 = await poosh("Poosh Bambú");
  const pDocs = await poosh("Poosh Con Documentos");

  /** El estado de un producto: ficha, cada ubicación y su stock. */
  async function estado(p) {
    const b = await c.productoBase.findUnique({ where: { id: p.id }, select: { unidad_medida: true, factor_pack: true, precio_costo: true, precio_venta: true } });
    const ubic = {};
    for (const [localId, plId] of Object.entries(p.pl)) {
      const f = await c.productoLocal.findUnique({ where: { id: plId }, select: { precio_costo: true, precio_venta: true } });
      const s = await c.stockLocal.findFirst({ where: { productoId: plId }, select: { cantidad: true } });
      ubic[localId] = { costo: N(f.precio_costo), venta: N(f.precio_venta), stock: N(s.cantidad) };
    }
    return { unidad: b.unidad_medida, factor: b.factor_pack, costo: N(b.precio_costo), venta: N(b.precio_venta), ubic };
  }
  /** El precio por unidad que se ve en una ubicación: el suyo o el de la ficha, dividido el factor. */
  const unitarioEn = (e, localId) => Math.round(((e.ubic[localId].venta || e.venta) / e.factor) * 100) / 100;

  // Los documentos abiertos de pDocs, para los avisos.
  const tCong = await c.transferencia.create({ data: { origenId: dep.id, destinoId: localA.id, estado: "Enviada", creadaPor: uAdmin.id } });
  await c.transferenciaDetalle.create({
    data: { transferenciaId: tCong.id, productoId: pDocs.pl[dep.id], cantidad: 38, unidadEnviada: "BULTO", presentacionEnvio: "PACK", cantidadPresentada: 1, factorPresentacion: 38, ...(await presentacionDeLaFicha(c, pDocs.pl[dep.id])) },
  });
  const tVieja = await c.transferencia.create({ data: { origenId: dep.id, destinoId: localB.id, estado: "Enviada", creadaPor: uAdmin.id } });
  await c.transferenciaDetalle.create({ data: { transferenciaId: tVieja.id, productoId: pDocs.pl[dep.id], cantidad: 10, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, pDocs.pl[dep.id])) } });
  const pedidoDep = await c.posTransferencia.create({ data: { origenId: localA.id, destinoId: dep.id, usuarioId: uAdmin.id, estado: "Solicitado" } });
  await c.posTransferenciaDetalle.create({ data: { posTransferenciaId: pedidoDep.id, productoId: pDocs.pl[dep.id], sugerido: 2, unidadSugerida: "BULTO" } });
  const pedidoProv = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "CONFIRMADO" } });
  await c.pedidoProveedorDetalle.create({ data: { pedidoId: pedidoProv.id, productoLocalId: pDocs.pl[dep.id], cantidad: 3, unidad: "BULTO", precioCosto: 38000 } });
  const comp = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: pedidoProv.id, localOperativoId: dep.id, estado: "CARGADO" } });
  await c.comprobanteLinea.create({ data: { comprobanteId: comp.id, orden: 1, textoCrudo: `${marca} renglón`, cantidad: 3, netoUnitario: 38000, subtotalImpreso: 114000, productoLocalId: pDocs.pl[dep.id], tipoRenglon: "MERCADERIA" } });
  const espera = await c.ventaEnEspera.create({ data: { localId: localA.id, origen: "CHAT", autorId: uAdmin.id, huella: `${marca}-espera` } });
  await c.ventaEnEsperaRenglon.create({ data: { ventaEnEsperaId: espera.id, productoLocalId: pDocs.pl[localA.id], cantidad: 2, orden: 1 } });

  // Lo que nunca se toca: los documentos y los movimientos de estos productos.
  const todos = [p1, p2, p3, p4, pDocs];
  const plIds = todos.flatMap((p) => Object.values(p.pl));
  const historial = async () => ({
    transferencias: await c.transferenciaDetalle.findMany({ where: { productoId: { in: plIds } }, orderBy: { id: "asc" } }),
    pedidosDeposito: await c.posTransferenciaDetalle.findMany({ where: { productoId: { in: plIds } }, orderBy: { id: "asc" } }),
    pedidosProveedor: await c.pedidoProveedorDetalle.findMany({ where: { productoLocalId: { in: plIds } }, orderBy: { id: "asc" } }),
    recepciones: await c.comprobanteLinea.findMany({ where: { productoLocalId: { in: plIds } }, orderBy: { id: "asc" } }),
    enEspera: await c.ventaEnEsperaRenglon.findMany({ where: { productoLocalId: { in: plIds } }, orderBy: { id: "asc" } }),
  });
  const historialAntes = await historial();
  const movimientosAntes = await c.movimientoStock.findMany({ where: { productoLocalId: { in: plIds } }, orderBy: { id: "asc" } });
  const inicial1 = await estado(p1);
  requerir("siembra: x38 con stock en tres ubicaciones", inicial1.factor === 38 && inicial1.ubic[dep.id].stock === 95, json(inicial1));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · la previsualización no escribe y muestra cada ubicación");
  // ═════════════════════════════════════════════════════════════════════════
  const argsProveedor = { localId: dep.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }] };
  {
    const vista = await herramienta("cambiar_presentacion", uAdmin, argsProveedor);
    requerir("da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("no escribió nada", await estado(p1), inicial1);
    const paso = vista.datos.pasos[0];
    igual("muestra las tres ubicaciones", paso.ubicaciones.map((u) => u.localId).sort(), [dep.id, localA.id, localB.id].sort());
    const d = paso.ubicaciones.find((u) => u.localId === dep.id);
    igual("stock antes y después, en unidades y en bultos", [d.stock.antes, d.stock.despues], [{ unidades: 95, bultos: 2, sueltas: 19 }, { unidades: 95, bultos: 2, sueltas: 15 }]);
    igual("costo por unidad y por bulto, antes y después", [d.costo.antes, d.costo.despues], [{ unidad: 1000, bulto: 38000 }, { unidad: 1000, bulto: 40000 }]);
    ok("el mensaje lo dice por ubicación", vista.datos.mensaje?.includes(`${marca}-local-hereda`) && vista.datos.mensaje.includes("(hereda)"), vista.datos.mensaje);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · cambio_proveedor x38 → x40");
  // ═════════════════════════════════════════════════════════════════════════
  let op1;
  {
    const r = await cambiar(uAdmin, { ...argsProveedor, nota: "El proveedor ahora manda de a 40" });
    requerir("aplica", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    op1 = r.hecho.datos.operacion;
    const e = await estado(p1);
    igual("la ficha: x40, costo 40000 (1000 por unidad), precio 52000 por su margen", [e.factor, e.costo, e.venta], [40, 40000, 52000]);
    igual("las unidades, iguales en todas las ubicaciones", [dep.id, localA.id, localB.id].map((l) => e.ubic[l].stock), [95, 40, 10]);
    igual("el precio por unidad de los locales, igual", [unitarioEn(e, localA.id), unitarioEn(e, localB.id)], [unitarioEn(inicial1, localA.id), unitarioEn(inicial1, localB.id)]);
    igual("el que hereda sigue heredando; el propio pasa a 60000", [e.ubic[localA.id].venta, e.ubic[localB.id].venta], [null, 60000]);
    const movs = await c.movimientoStock.count({ where: { productoBaseId: p1.id, origen: "CAMBIO_PRESENTACION" } });
    igual("conservando unidades, el libro de stock no anota nada", movs, 0);
    const costo = await c.costoBaseVersion.findFirst({ where: { productoBaseId: p1.id }, orderBy: { version: "desc" } });
    igual("el Libro de Costos: origen y factor nuevo", [costo.origen, costo.factorPack, N(costo.precioCosto), costo.origenRef], ["CAMBIO_PRESENTACION", 40, 40000, String(p1.id)]);
    const precios = await c.precioVentaVersion.findMany({ where: { productoBaseId: p1.id, origen: "CAMBIO_PRESENTACION" } });
    ok("la historia de precios: la ficha y el local propio, con la operación", precios.length === 2 && precios.every((v) => /^presentacion:[0-9a-f-]{36}$/.test(v.operacion) && v.usuarioId === uAdmin.id), json(precios));
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(op1.split(":")[1]) } });
    const campos = fila.cambios[0].campos;
    igual("la Bitácora: acción, origen MCP, usuario", [fila.accion, fila.origen, fila.usuarioId], [ACCION_CAMBIAR, "MCP", uAdmin.id]);
    ok("con el motivo, la nota, el antes y el después", campos.some((x) => x.label === "Motivo del cambio" && x.despues === "cambio_proveedor") && campos.some((x) => x.label === "Factor del pack" && x.antes === 38 && x.despues === 40) && campos.some((x) => x.label === "Motivo" && /40/.test(x.despues)), json(campos));
    const otras = await c.auditoriaBitacora.count({ where: { accion: { not: ACCION_CAMBIAR }, entidadId: String(p1.id), createdAt: { gte: fila.createdAt } } });
    igual("una sola fila: no se duplica con la del interceptor", otras, 0);
    const reenviada = await herramienta("cambiar_presentacion", uAdmin, { ...argsProveedor, confirmacionId: r.vista.datos.confirmacionId });
    ok("la confirmación reenviada no aplica", reenviada.error && reenviada.texto.includes(MOTIVO_CONFIRMACION.USADA), reenviada.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · deshacer vuelve todo; dos veces no");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await deshacer(uAdmin, { operacion: op1, localId: dep.id });
    requerir("deshace", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    igual("factor, unidad, costos, precios y stock como estaban", await estado(p1), inicial1);
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(r.hecho.datos.operacion.split(":")[1]) } });
    igual("la Bitácora del deshacer", [fila.accion, fila.cambios[0].deshace], [ACCION_DESHACER, op1]);
    const otra = await herramienta("deshacer_cambio_presentacion", uAdmin, { operacion: op1, localId: dep.id });
    ok("la segunda vez no hay nada que deshacer", otra.error && /No hay nada que deshacer/.test(otra.texto), otra.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · correccion: sin elegir, con unidades y con bultos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sin = await herramienta("cambiar_presentacion", uAdmin, { localId: dep.id, productos: [{ productoId: p2.id, factorPack: 40, motivo: "correccion" }] });
    ok("sin conservarStock no da confirmacionId", sin.error && !sin.datos?.confirmacionId && sin.texto.includes("conservarStock"), sin.texto);
    ok(
      "pero muestra las dos opciones por ubicación",
      sin.texto.includes(`${marca}-deposito: stock 95 u (2 bultos + 19) → conservando unidades 95 u (2 bultos + 15) o bultos 99 u (2 bultos + 19)`) &&
        sin.texto.includes(`${marca}-local-hereda: stock 40 u (1 bultos + 2) → conservando unidades 40 u (1 bultos + 0) o bultos 42 u (1 bultos + 2)`),
      sin.texto
    );
    // Lo mismo, en números, desde la ruta: es lo que se compara con lo aplicado.
    const previaRuta = await comoPantalla(uAdmin, rutaCambiar, "POST", "/api/productos/presentacion", {
      cuerpo: { productos: [{ productoId: p2.id, factorPack: 40, motivo: "correccion" }] },
      contexto: { localId: dep.id, esDeposito: true },
    });
    const opciones = Object.fromEntries((previaRuta.pasos?.[0]?.ubicaciones ?? []).map((u) => [u.localId, u.stock.opciones]));
    igual("la ruta: las dos opciones, en unidades y en bultos", opciones[dep.id], { unidades: { unidades: 95, bultos: 2, sueltas: 15 }, bultos: { unidades: 99, bultos: 2, sueltas: 19 } });
    ok("y no se puede aplicar", previaRuta.sePuede === false && previaRuta.bloqueadas === 1, json(previaRuta.bloqueadas));

    const uni = await cambiar(uAdmin, { localId: dep.id, productos: [{ productoId: p2.id, factorPack: 40, motivo: "correccion", conservarStock: "unidades" }] });
    requerir("con unidades aplica", uni.hecho && !uni.hecho.error, uni.hecho?.texto ?? uni.vista.texto);
    const e2 = await estado(p2);
    igual("con unidades: el stock es lo que mostró la opción", [dep.id, localA.id, localB.id].map((l) => e2.ubic[l].stock), [dep.id, localA.id, localB.id].map((l) => opciones[l].unidades.unidades));

    const bul = await cambiar(uAdmin, { localId: dep.id, productos: [{ productoId: p3.id, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }] });
    requerir("con bultos aplica", bul.hecho && !bul.hecho.error, bul.hecho?.texto ?? bul.vista.texto);
    const e3 = await estado(p3);
    igual("con bultos: el stock es lo que mostró la opción", [dep.id, localA.id, localB.id].map((l) => e3.ubic[l].stock), [dep.id, localA.id, localB.id].map((l) => opciones[l].bultos.unidades));
    const movs = await c.movimientoStock.findMany({ where: { productoBaseId: p3.id, origen: "CAMBIO_PRESENTACION" }, orderBy: { id: "asc" } });
    igual(
      "el libro de stock: un CAMBIO por ubicación ajustada, con las cantidades antes y después",
      movs.map((m) => [m.localId, m.tipo, N(m.cantidadAnterior), N(m.cantidadPosterior), m.origenRef]),
      [[dep.id, "CAMBIO", 95, 99, String(p3.id)], [localA.id, "CAMBIO", 40, 42, String(p3.id)]]
    );
    igual("no es entrada, salida ni diferencia de conteo: va a OTROS", categoriaDelOrigen("CAMBIO_PRESENTACION"), CATEGORIA.OTROS);
    const d3 = await deshacer(uAdmin, { operacion: bul.hecho.datos.operacion, localId: dep.id });
    requerir("el deshacer de la corrección aplica", d3.hecho && !d3.hecho.error, d3.hecho?.texto ?? d3.vista.texto);
    igual("el stock vuelve con la conversión inversa, y la ficha como antes", await estado(p3), inicial1);
    const movs2 = await c.movimientoStock.count({ where: { productoBaseId: p3.id, origen: "CAMBIO_PRESENTACION" } });
    igual("y el libro anota la vuelta, también como cambio de presentación", movs2, 4);
    await deshacer(uAdmin, { operacion: uni.hecho.datos.operacion, localId: dep.id });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · masivo: tres productos en una llamada");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const productos = [p2, p3, p4].map((p) => ({ productoId: p.id, factorPack: 40, motivo: "cambio_proveedor" }));
    const r = await cambiar(uAdmin, { localId: dep.id, productos });
    requerir("aplica los tres", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    igual("los tres a x40, con el costo por unidad igual", await Promise.all([p2, p3, p4].map(async (p) => { const e = await estado(p); return [e.factor, e.costo]; })), [[40, 40000], [40, 40000], [40, 40000]]);
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(r.hecho.datos.operacion.split(":")[1]) } });
    igual("una fila de la Bitácora con los tres", fila.cambios.map((x) => Number(x.id)), [p2.id, p3.id, p4.id]);
    const malo = await herramienta("cambiar_presentacion", uAdmin, { localId: dep.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }, { productoId: 999999999, factorPack: 40, motivo: "cambio_proveedor" }] });
    ok("uno que no se puede frena la llamada entera", malo.error && !malo.datos?.confirmacionId && /no existe en tu empresa/.test(malo.texto), malo.texto);
    // Uno que ya está así no frena: se informa y no se escribe.
    const yaEsta = await herramienta("cambiar_presentacion", uAdmin, { localId: dep.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }, { productoId: p4.id, factorPack: 40, motivo: "cambio_proveedor" }] });
    igual("uno que ya está así se informa como sin cambio", yaEsta.datos?.pasos?.map((p) => p.resultado), ["CAMBIA", "SIN_CAMBIO"]);
    const d = await deshacer(uAdmin, { operacion: r.hecho.datos.operacion, localId: dep.id });
    requerir("deshace los tres", d.hecho && !d.hecho.error, d.hecho?.texto ?? d.vista.texto);
    igual("los tres como antes", await Promise.all([p2, p3, p4].map(estado)), [inicial1, inicial1, inicial1]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · avisos de lo que está abierto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const vista = await herramienta("cambiar_presentacion", uAdmin, { localId: dep.id, productos: [{ productoId: pDocs.id, factorPack: 40, motivo: "cambio_proveedor" }] });
    requerir("con documentos abiertos, conservando unidades se puede", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const avisos = vista.datos.pasos[0].avisos.join("\n");
    ok("la transferencia que guardó la presentación sigue con la vieja", new RegExp(`siguen con la vieja \\(x38\\)[^\\n]*#${tCong.id}`).test(avisos), avisos);
    ok("la que no la guardó: el riesgo", new RegExp(`NO guardó la presentación[^\\n]*#${tVieja.id}`).test(avisos), avisos);
    ok("el pedido al depósito abierto", new RegExp(`Pedidos al depósito abiertos[^\\n]*#${pedidoDep.id}`).test(avisos), avisos);
    ok("el pedido a proveedor abierto", new RegExp(`Pedidos a proveedor abiertos[^\\n]*#${pedidoProv.id}`).test(avisos), avisos);
    ok("la recepción preparada", new RegExp(`Recepciones preparadas[^\\n]*comprobante #${comp.id}`).test(avisos), avisos);
    ok("la venta en espera", new RegExp(`Ventas en espera[^\\n]*#${espera.id}`).test(avisos), avisos);
    ok("y el mensaje los lleva", vista.datos.mensaje.includes("Avisos:"), vista.datos.mensaje);
    const bultos = await herramienta("cambiar_presentacion", uAdmin, { localId: dep.id, productos: [{ productoId: pDocs.id, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }] });
    ok("conservar bultos con mercadería en tránsito no se puede", bultos.error && bultos.texto.includes("tránsito"), bultos.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · confirmación vencida o con el estado cambiado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { localId: dep.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }] };
    const vista = await herramienta("cambiar_presentacion", uAdmin, args);
    requerir("previsualiza", !!vista.datos?.confirmacionId, vista.texto);
    const conf = await c.mcpConfirmacion.findFirst({ where: { herramienta: "cambiar_presentacion", usuarioId: uAdmin.id }, orderBy: { id: "desc" } });
    await c.mcpConfirmacion.update({ where: { id: conf.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
    const vencida = await herramienta("cambiar_presentacion", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("vencida: no aplica", vencida.error && vencida.texto.includes(MOTIVO_CONFIRMACION.VENCIDA), vencida.texto);
    igual("y no escribió", (await estado(p1)).factor, 38);

    const otra = await herramienta("cambiar_presentacion", uAdmin, args);
    // En el medio, el local con precio propio cambia su precio.
    await c.productoLocal.update({ where: { id: p1.pl[localB.id] }, data: { precio_venta: 58900 } });
    const cambiada = await herramienta("cambiar_presentacion", uAdmin, { ...args, confirmacionId: otra.datos.confirmacionId });
    ok("con el estado cambiado: no aplica", cambiada.error, cambiada.texto);
    igual("y no escribió", (await estado(p1)).factor, 38);
    await c.productoLocal.update({ where: { id: p1.pl[localB.id] }, data: { precio_venta: 57000 } });

    // Un cambio posterior a uno aplicado no se pisa al deshacer.
    const r = await cambiar(uAdmin, args);
    requerir("aplica", r.hecho && !r.hecho.error, r.hecho?.texto);
    // El deshacer también queda atado al estado que mostró: si el local cambia
    // su precio entre la previsualización y la confirmación, no aplica nada.
    const argsDeshacer = { operacion: r.hecho.datos.operacion, localId: dep.id };
    const vistaDeshacer = await herramienta("deshacer_cambio_presentacion", uAdmin, argsDeshacer);
    requerir("previsualiza el deshacer", !!vistaDeshacer.datos?.confirmacionId, vistaDeshacer.texto);
    await c.productoLocal.update({ where: { id: p1.pl[localB.id] }, data: { precio_venta: 61000 } });
    const deshacerCambiado = await herramienta("deshacer_cambio_presentacion", uAdmin, { ...argsDeshacer, confirmacionId: vistaDeshacer.datos.confirmacionId });
    ok("el deshacer con el estado cambiado: no aplica", deshacerCambiado.error, deshacerCambiado.texto);
    igual("y no escribió", (await estado(p1)).factor, 40);
    const d = await deshacer(uAdmin, { operacion: r.hecho.datos.operacion, localId: dep.id });
    requerir("el deshacer aplica lo que puede", d.hecho && !d.hecho.error, d.hecho?.texto ?? d.vista.texto);
    const e = await estado(p1);
    igual("la ficha vuelve; el precio que el local cambió después queda", [e.factor, e.venta, e.ubic[localB.id].venta], [38, 49400, 61000]);
    ok("y lo informa", d.hecho.datos.vuelven.some((t) => t.includes("cambió después")), json(d.hecho.datos));
    await c.productoLocal.update({ where: { id: p1.pl[localB.id] }, data: { precio_venta: 57000 } });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · otra empresa, permisos, dueño de la ficha y la pantalla");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const tocar = await herramienta("cambiar_presentacion", uOtro, { localId: depOtro.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }] });
    ok("otra empresa no lo toca", tocar.error && /no existe en tu empresa/.test(tocar.texto), tocar.texto);
    const desh = await herramienta("deshacer_cambio_presentacion", uOtro, { operacion: op1, localId: depOtro.id });
    ok("ni deshace un cambio de ésta", desh.error && /No hay ningún cambio de presentación/.test(desh.texto), desh.texto);
    const sinPermiso = await herramienta("cambiar_presentacion", uVer, { localId: dep.id, productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }] });
    ok("sin productos.editar no cambia", sinPermiso.error && /productos\.editar/.test(sinPermiso.texto), sinPermiso.texto);
    const desdeUnLocal = await herramienta("cambiar_presentacion", uLocalB, { productos: [{ productoId: p1.id, factorPack: 40, motivo: "cambio_proveedor" }] });
    ok("un local que no administra la ficha no la cambia", desdeUnLocal.error && desdeUnLocal.texto.includes(TEXTO_PRESENTACION.NO_ES_DUENO), desdeUnLocal.texto);
    igual("nada de eso escribió", await estado(p1), inicial1);

    const contexto = { localId: dep.id, esDeposito: true };
    const cuerpo = { productos: [{ productoId: p4.id, factorPack: 42, motivo: "cambio_proveedor" }] };
    const previa = await comoPantalla(uAdmin, rutaCambiar, "POST", "/api/productos/presentacion", { cuerpo, contexto });
    requerir("la ruta previsualiza", previa.status === 200 && previa.sePuede === true, json(previa));
    const malo = await comoPantalla(uAdmin, rutaCambiar, "POST", "/api/productos/presentacion", { cuerpo: { productos: [{ ...cuerpo.productos[0], factorPack: 44 }], aplicar: true, esperado: previa.huella }, contexto });
    ok("aplicar con una huella que no es la de lo pedido no escribe", malo.status === 409 && malo.sePuede === false && (await estado(p4)).factor === 38, json(malo));
    const aplica = await comoPantalla(uAdmin, rutaCambiar, "POST", "/api/productos/presentacion", { cuerpo: { ...cuerpo, aplicar: true, esperado: previa.huella }, contexto });
    requerir("la ruta aplica", aplica.status === 200 && aplica.aplicado === true, json(aplica));
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(aplica.operacion.split(":")[1]) } });
    igual("la fila sin MCP, sin origen MCP", [fila.accion, fila.origen], [ACCION_CAMBIAR, null]);
    // El deshacer, por la ruta: la segunda defensa (la de adentro de la
    // transacción) también se ejerce, sin la relectura de `enDosPasos` delante.
    const cuerpoDeshacer = { operacion: aplica.operacion };
    const previaDeshacer = await comoPantalla(uAdmin, rutaDeshacer, "POST", "/api/productos/presentacion/deshacer", { cuerpo: cuerpoDeshacer, contexto });
    requerir("la ruta previsualiza el deshacer", previaDeshacer.status === 200 && previaDeshacer.sePuede === true, json(previaDeshacer));
    const deshacerMalo = await comoPantalla(uAdmin, rutaDeshacer, "POST", "/api/productos/presentacion/deshacer", { cuerpo: { ...cuerpoDeshacer, aplicar: true, esperado: `${previaDeshacer.huella}-otra` }, contexto });
    ok("deshacer con una huella que no es la que se mostró no escribe", deshacerMalo.status === 409 && (await estado(p4)).factor === 42, json(deshacerMalo));
    const deshacerBueno = await comoPantalla(uAdmin, rutaDeshacer, "POST", "/api/productos/presentacion/deshacer", { cuerpo: { ...cuerpoDeshacer, aplicar: true, esperado: previaDeshacer.huella }, contexto });
    requerir("la ruta deshace", deshacerBueno.status === 200, json(deshacerBueno));
    igual("y su deshacer la deja como estaba", await estado(p4), inicial1);

    const precio = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: fila.cambios[0].presentacion.operacionDePrecio, localId: dep.id });
    ok("deshacer_cambio_precio no acepta un cambio de presentación", precio.error && precio.texto.includes(ERROR_ES_CAMBIO_DE_PRESENTACION.slice(0, 40)), precio.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · revertir_prueba_erp deshace un cambio de la prueba");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ini = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "Prueba de presentación", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const prueba = ini.datos.prueba;
    const r = await cambiar(uAdmin, { localId: dep.id, sesionPrueba: prueba.id, productos: [{ productoId: p2.id, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }] });
    requerir("cambia en la prueba", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    const vista = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const item = vista.datos.items.find((i) => i.herramienta === "cambiar_presentacion");
    igual("se revierte con deshacer_cambio_presentacion", [item?.decision, item?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["deshacer_cambio_presentacion"]]);
    const hecho = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id, confirmacionId: vista.datos.confirmacionId });
    requerir("revierte", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("el producto como antes de la prueba", await estado(p2), inicial1);
    igual("la prueba, revertida en total", (await c.pruebaErp.findUnique({ where: { id: prueba.id } })).reversion, "TOTAL");
    await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("10 · lo que nunca se toca");
  // ═════════════════════════════════════════════════════════════════════════
  igual("transferencias, pedidos, recepciones y ventas en espera: intactos", await historial(), historialAntes);
  const movimientosDespues = await c.movimientoStock.findMany({ where: { productoLocalId: { in: plIds } }, orderBy: { id: "asc" } });
  igual("los movimientos de antes, intactos", movimientosDespues.slice(0, movimientosAntes.length), movimientosAntes);
  igual("los nuevos, todos del cambio de presentación", [...new Set(movimientosDespues.slice(movimientosAntes.length).map((m) => m.origen))], ["CAMBIO_PRESENTACION"]);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-presen-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
