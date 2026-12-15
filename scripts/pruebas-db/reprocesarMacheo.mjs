// REPROCESAR EL MACHEO DE UNA RECEPCIÓN PREPARADA, CONTRA POSTGRES
// (Arcor #1085, 2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/reprocesarMacheo.mjs
//
// Lo que se ejerce, todo por las herramientas del MCP y por la ruta que llama
// la pantalla, sin escribir en la base para simular nada:
//
//   A. El patrón de la #1085: vínculos aprendidos como "TABL. TOP LINE 7 …"
//      contra un papel que dice "TOP LINE 7 …". Preparar la factura vincula
//      los renglones por su código: ninguno queda sin producto.
//   B. previsualizar_reprocesar_macheo_recepcion + reprocesar_macheo_recepcion
//      sobre una recepción preparada con renglones sin producto: completa solo
//      esos, por el código que se agregó después con corregir_codigo_proveedor;
//      lo resuelto a mano no se toca; no mueve stock, costos ni deuda; queda en
//      la Bitácora; si algo cambió entre los dos pasos no aplica; y sin el
//      permiso de recibir no corre.
//   C. La pantalla: `recepcion/recalcular`, al abrir el pedido, completa lo
//      mismo con el mismo reproceso.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-reprocesar-macheo-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const R = {
  recalcular: await import("../../app/api/compras-proveedor/recepcion/recalcular/route.js"),
};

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
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8312;
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));

/** Como un cliente MCP: el esquema publicado y, sin confirmacionId, la previsualización. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const h = HERRAMIENTA[publicada];
  if (!h) throw new Error(`no hay herramienta ${publicada}`);
  const esquema = (await import("zod")).z.object(argumentosDe(h)).strict();
  const valido = esquema.safeParse(args ?? {});
  if (!valido.success) return { error: true, esquema: true, texto: valido.error.message, datos: null };
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  }, {});
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-reproceso-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-ver`, permisos: ["compras.ver", "productos.ver"] } });
  const usuario = (nombre, rolId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId: dep.id, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id);
  const uVer = await usuario("ver", rolVer.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Arcor`, creadoEnLocalId: dep.id } });

  async function producto(nombre, costo = 1000) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        unidad_medida: "unidad", precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    return { baseId: base.id, plId: pl.id, nombre: base.nombre };
  }
  const menthol = await producto("TOPLINE7 MENTHOL 14gr");
  const strong = await producto("Topline7 Strong Negro 14g");
  const mogul = await producto("MOGUL FRUTILLAS Y CREMA 500g");
  const evolution = await producto("POP EVOLUTION CHUPETIN ROJO");
  const aguila = await producto("AGUILA ALFAJOR 69g CLASICO");
  const cereza = await producto("EVOLUTION EXTREME DUO");
  // Los vínculos como los aprendió el motor en producción: los TOP LINE con el
  // "TABL." adelante, que es lo que disparaba la lectura corrida.
  await c.productoCodigoProveedor.createMany({
    data: [
      [menthol, "15522", "TABL. TOP LINE 7 MENTHOL 16u x 14g"],
      [strong, "15405", "TABL. TOP LINE 7 STRONG 16X14G"],
      [mogul, "10747", "MOGUL x 500GRS FRUTILLA C/CREMA (1"],
    ].map(([p, codigoInterno, descripcionProveedor]) => ({
      grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: p.baseId, codigoInterno, descripcionProveedor,
      activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO",
    })),
  });
  // Y una lista importada del proveedor, como la de Arcor: sin lista guardada
  // la protección de lectura corrida no mira nada (`cargarListaGuardada`), y
  // la sección A no ejercería lo que dice.
  await c.importacionListaProveedor.create({
    data: { grupoId: grupo.id, proveedorId: proveedor.id, usuarioId: uDep.id, localOperativoId: dep.id, archivoNombre: "lista.xlsx", archivoTamano: 1, archivoHash: marca, parser: "ci", parserVersion: "1", recargoPct: 0, umbralVariacionPct: 10 },
  });
  ok("sembrado", true);

  let nFactura = 0;
  /** Los argumentos de una factura: la segunda llamada, con resoluciones, va con los MISMOS. */
  const factura = (renglones) => {
    nFactura += 1;
    return {
      proveedorId: proveedor.id, tipo: "A", puntoVenta: "0001", numero: `${String(Date.now()).slice(-6)}${nFactura}`, fecha: "2026-12-16", localId: dep.id,
      total: renglones.reduce((a, r) => a + r.subtotal, 0),
      renglones: renglones.map((r) => ({ ...r, cantidad: 1, precioUnitario: r.subtotal })),
    };
  };
  const preparar = (renglones) => herramienta("preparar_recepcion_factura", uDep, factura(renglones));
  const lineasDe = (pedidoId) =>
    c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" }, select: { id: true, orden: true, codigoProveedor: true, productoLocalId: true, pedidoDetalleId: true } });
  /** Lo que el reproceso no puede tocar: stock, costos, deuda y estado del pedido. */
  const foto = async (pedidoId) => ({
    stock: (await c.stockLocal.findMany({ where: { localId: dep.id }, orderBy: { productoId: "asc" }, select: { productoId: true, cantidad: true } })).map((s) => [s.productoId, String(s.cantidad)]),
    costos: (await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true, precio_costo: true, precio_venta: true } })).map((p) => [p.id, String(p.precio_costo), String(p.precio_venta)]),
    deudas: await c.cuentaPorPagarProveedor.count({ where: { pedidoProveedorId: pedidoId } }),
    estado: (await c.pedidoProveedor.findUnique({ where: { id: pedidoId }, select: { estado: true } })).estado,
  });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · El patrón de la #1085: el código manda aunque lo aprendido diga TABL.");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const prep = await preparar([
      { codigoProveedor: "10747", descripcion: "MOGUL 500G FRUTILLA C/CREMA", subtotal: 1000 },
      { codigoProveedor: "15405", descripcion: "TOP LINE 7 STRONG 16X14G", subtotal: 1000 },
      { codigoProveedor: "15522", descripcion: "TOP LINE 7 MENTHOL 16u X14g", subtotal: 1000 },
    ]);
    requerir("se prepara", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 500));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const lineas = await lineasDe(pedidoId);
    igual("los tres renglones quedan con el producto de su código", lineas.map((l) => l.productoLocalId), [mogul.plId, strong.plId, menthol.plId]);
    const vista = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: pedidoId });
    ok("la recepción se puede confirmar: ningún renglón sin producto", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 400));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · reprocesar_macheo_recepcion, en dos pasos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = factura([
      { codigoProveedor: "10747", descripcion: "MOGUL 500G FRUTILLA C/CREMA", subtotal: 1000 },
      { codigoProveedor: "11803", descripcion: "EVOLUTION CEREZA X24U", subtotal: 1000 },
      { codigoProveedor: "12385", descripcion: "EVOLUTION EXTREME DUO X24u", subtotal: 1000 },
      { codigoProveedor: "13358", descripcion: "MINITORTO AGUILA x 69grs", subtotal: 1000 },
    ]);
    const prep = await herramienta("preparar_recepcion_factura", uDep, args);
    requerir("se prepara con tres renglones sin producto", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 500));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    let lineas = await lineasDe(pedidoId);
    igual("al prepararla: solo el Mogul tiene producto", lineas.map((l) => l.productoLocalId != null), [true, false, false, false]);
    // Una persona resuelve el Aguila a mano (la segunda llamada con resoluciones).
    const resuelto = await herramienta("preparar_recepcion_factura", uDep, { ...args, resoluciones: [{ renglon: 4, productoId: aguila.baseId }] });
    lineas = await lineasDe(pedidoId);
    requerir("el Aguila quedó resuelto a mano", lineas[3].productoLocalId === aguila.plId, `${resuelto.texto.slice(0, 300)} ${json(lineas)}`);
    const aguilaAntes = lineas[3];

    // Después de preparada, se le enseña al motor el código del Evolution.
    const corr = await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: evolution.baseId, codigo: "11803" }] });
    requerir("se previsualiza el código nuevo", !corr.error && !!corr.datos?.confirmacionId, corr.texto.slice(0, 300));
    const corrHecha = await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: evolution.baseId, codigo: "11803" }], confirmacionId: corr.datos.confirmacionId });
    requerir("se agrega el 11803 al Evolution", !corrHecha.error, corrHecha.texto.slice(0, 300));

    const sinPermiso = await herramienta("reprocesar_macheo_recepcion", uVer, { recepcion: pedidoId, localId: dep.id });
    ok("sin el permiso de recibir, no corre", sinPermiso.error, sinPermiso.texto.slice(0, 200));

    const antes = await foto(pedidoId);
    const vista = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    requerir("la previsualización da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 500));
    const porRenglon = (vista.datos.renglones ?? []).map((r) => [r.renglon, r.queda, r.producto?.productoId ?? null]);
    igual("por renglón: el Evolution se asigna, el 12385 queda pendiente, lo resuelto no aparece", porRenglon, [[2, "SE_ASIGNA", evolution.baseId], [3, "PENDIENTE", null]]);
    const ev = vista.datos.renglones.find((r) => r.renglon === 2);
    ok("y dice por qué: código exacto", /Código exacto del proveedor/.test(ev.porque ?? ""), ev.porque);
    const pend = vista.datos.renglones.find((r) => r.renglon === 3);
    ok("y por qué queda pendiente el 12385", /12385 no está vinculado/.test(pend.porque ?? ""), pend.porque);
    igual("la previsualización no escribió nada", await lineasDe(pedidoId), lineas);

    // Entre los dos pasos alguien le enseña al motor el 12385: no se aplica.
    const corr2 = await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: cereza.baseId, codigo: "12385" }] });
    await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: cereza.baseId, codigo: "12385" }], confirmacionId: corr2.datos?.confirmacionId });
    const tarde = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, confirmacionId: vista.datos.confirmacionId });
    ok("si cambió entre los dos pasos, no aplica", tarde.error || tarde.datos?.aplicado !== true, tarde.texto.slice(0, 300));
    igual("y no escribió nada", await lineasDe(pedidoId), lineas);

    const vista2 = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    igual("previsualizada de nuevo, se asignan los dos", (vista2.datos?.renglones ?? []).map((r) => [r.renglon, r.queda, r.producto?.productoId ?? null]), [[2, "SE_ASIGNA", evolution.baseId], [3, "SE_ASIGNA", cereza.baseId]]);
    const hecho = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, confirmacionId: vista2.datos.confirmacionId });
    requerir("se aplica", !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 500));
    const despues = await lineasDe(pedidoId);
    igual("los dos renglones quedan con su producto", [despues[1].productoLocalId, despues[2].productoLocalId], [evolution.plId, cereza.plId]);
    ok("y con la línea del pedido que los recibe", despues[1].pedidoDetalleId != null && despues[2].pedidoDetalleId != null, json(despues));
    igual("lo resuelto a mano no se tocó", despues[3], aguilaAntes);
    igual("ni el Mogul", [despues[0].productoLocalId], [mogul.plId]);
    igual("no tocó stock, costos, precios, deuda ni el estado", await foto(pedidoId), antes);
    const bitacora = await c.auditoriaBitacora.findMany({ where: { accion: "pedido.reprocesar_macheo", entidadId: String(pedidoId) }, select: { cambios: true, origen: true } });
    igual("queda una fila en la Bitácora, con origen MCP", bitacora.map((b) => b.origen), ["MCP"]);
    ok("que nombra los dos renglones", json(bitacora[0]?.cambios).includes("Renglón 2 (11803)") && json(bitacora[0]?.cambios).includes("Renglón 3 (12385)"), json(bitacora[0]?.cambios).slice(0, 300));
    const otra = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    ok("otra vez: nada que completar, sin confirmacionId", !otra.datos?.confirmacionId && /todos sus renglones ya tienen producto/.test(otra.texto), otra.texto.slice(0, 300));
    const conf = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: pedidoId });
    ok("y la recepción ya se puede confirmar (no se confirmó)", !conf.error && !!conf.datos?.confirmacionId, conf.texto.slice(0, 400));
    igual("sigue preparada", (await foto(pedidoId)).estado, "ENVIADO");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · La pantalla, al abrir el pedido, corre el mismo reproceso");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const nuevo = await producto("CHUPETIN NUEVO");
    const prep = await preparar([{ codigoProveedor: "16001", descripcion: "CHUPETIN NUEVO X24", subtotal: 1000 }]);
    requerir("se prepara sin producto", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 300));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    igual("al prepararla, sin producto", (await lineasDe(pedidoId)).map((l) => l.productoLocalId), [null]);
    const v = await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: nuevo.baseId, codigo: "16001" }] });
    await herramienta("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: nuevo.baseId, codigo: "16001" }], confirmacionId: v.datos?.confirmacionId });
    const antes = await foto(pedidoId);
    const r = await comoPantalla(uDep, R.recalcular, "POST", "/api/compras-proveedor/recepcion/recalcular", { cuerpo: { pedidoId }, contexto: enDep });
    requerir("la ruta de la pantalla contesta", r.status === 200 && r.ok === true, json(r).slice(0, 300));
    igual("y deja el renglón con su producto", (await lineasDe(pedidoId)).map((l) => l.productoLocalId), [nuevo.plId]);
    igual("sin mover stock, costos ni deuda", await foto(pedidoId), antes);
    igual("con su fila en la Bitácora", await c.auditoriaBitacora.count({ where: { accion: "pedido.reprocesar_macheo", entidadId: String(pedidoId) } }), 1);
    const otra = await comoPantalla(uDep, R.recalcular, "POST", "/api/compras-proveedor/recepcion/recalcular", { cuerpo: { pedidoId }, contexto: enDep });
    igual("abrirlo otra vez no escribe nada más", [otra.status, await c.auditoriaBitacora.count({ where: { accion: "pedido.reprocesar_macheo", entidadId: String(pedidoId) } })], [200, 1]);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
