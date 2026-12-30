// UN RENGLÓN DEL PAPEL SIN PRODUCTO, DE PUNTA A PUNTA (2026-12-30).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/renglonSinProducto.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Por las rutas que usa la hoja de Corregir, sobre una recepción preparada
// desde la factura (`preparar_recepcion_factura`):
//
//  A. Un renglón sin producto: se corrige la cantidad sin elegir ninguno, frena
//     el cierre, se marca que no vino, se deshace —y vuelve a frenar—, se vuelve
//     a marcar y se cierra. No entra stock por él.
//  B. El combo de la #1227: 4 por $94.818,44 que son 48 unidades de 5
//     productos. Corregida la cantidad a 48, «Dividir renglón» reparte 48 —con
//     el renglón leído por unidad y como bulto de 12— y el importe no cambia.
//  C. Lo que ya andaba: corregir de 7 a 8 cajas sigue siendo de cajas.
//  D. Lo contado en Corregir es lo que entra: contado 0 de 5 no mueve stock,
//     contado 3 de 5 entra 3, con el cuerpo que arma la pantalla.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-renglon-sin-producto-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");

const R = {
  dividir: await import("../../app/api/compras-proveedor/comprobantes/dividir-renglon/route.js"),
  corregir: await import("../../app/api/compras-proveedor/comprobantes/corregir/[id]/route.js"),
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  correccion: await import("../../app/api/compras-proveedor/recepcion/correccion/route.js"),
  marcar: await import("../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
};
const { loContadoDelCierre, recibidosDelCierre, sueltasDelCierre } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { filaRevisada } = await import("../../lib/compras-proveedor/recepcion/listaDeLaRecepcion.js");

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
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: 8102, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-sin-producto-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  for (const l of [dep, localA]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  // Un encargado de local: NO es administrador, así que su local sale de la sesión.
  const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: ["compras.ver", "compras.crear", "compras.recibir", "productos.ver"] } });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id, dep.id);
  const uA = await usuario("encargado-a", rolEncargado.id, localA.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  /** Un producto del proveedor en el depósito, con 10 de stock. `factor` > 1: se compra por caja. */
  async function producto(nombre, { factor = 1, costo = 1000 } = {}) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        unidad_medida: factor > 1 ? "pack" : "unidad", factor_pack: factor, modoCompraProveedor: "BULTO",
        precio_costo: costo, precio_venta: costo * 2, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    return { baseId: base.id, plId: pl.id };
  }
  const vinculo = (p, codigoInterno, descripcionProveedor) =>
    c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: p.baseId, proveedorId: proveedor.id, codigoInterno, descripcionProveedor } });

  let nFactura = 0;
  /** Prepara la recepción desde la factura y devuelve el pedido y el renglón del papel. */
  async function preparar(papel, total = papel.subtotal) {
    const renglones = [papel].flat();
    nFactura += 1;
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "B", numero: `0001-${String(Date.now() % 1e7).padStart(7, "0")}${nFactura}`, fecha: "2026-12-07",
      total, localId: dep.id, renglones,
    });
    requerir(`se prepara la recepción ${nFactura}`, !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const linea = await c.comprobanteLinea.findFirst({ where: { comprobante: { pedidoId }, divididaDeId: null }, orderBy: { id: "asc" } });
    return { pedidoId, linea };
  }
  const dividir = (quien, lineaId, partes, { soloVer = false, contexto = enDep } = {}) =>
    comoPantalla(quien, R.dividir, "POST", "/api/compras-proveedor/comprobantes/dividir-renglon", { cuerpo: { lineaId, partes, soloVer }, contexto });
  const partesDe = (lineaId) => c.comprobanteLinea.findMany({ where: { divididaDeId: lineaId }, orderBy: { id: "asc" }, select: { id: true, productoLocalId: true, cantidad: true } });
  const activo = async (v) => (await c.productoCodigoProveedor.findUnique({ where: { id: v.id }, select: { activo: true } })).activo;

  // La hoja manda siempre la cantidad y el importe, los dos.
  const corregir = (linea, puesto) =>
    comoPantalla(uDep, R.corregir, "POST", `/api/compras-proveedor/comprobantes/corregir/${linea.comprobanteId}`, {
      params: { id: String(linea.comprobanteId) }, contexto: enDep, cuerpo: { renglones: { [linea.orden]: puesto } },
    });
  const conciliacionDe = (pedidoId) =>
    comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${pedidoId}`, { params: { pedidoId: String(pedidoId) }, contexto: enDep });
  const importe = async (linea) => {
    const l = await c.comprobanteLinea.findUnique({ where: { id: linea.id }, select: { subtotalImpreso: true, subtotalCorregido: true } });
    return n(l.subtotalCorregido ?? l.subtotalImpreso);
  };
  async function cerrar(pedidoId, total) {
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId }, select: { id: true, cantidad: true } });
    const g = await conciliacionDe(pedidoId);
    const pideTotal = !totalDeLasFacturasDelCierre((g.grupos || []).map((x) => x?.comprobante?.totalAPagar ?? null)).completo;
    return comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${pedidoId}`, {
      params: { id: String(pedidoId) },
      contexto: enDep,
      cuerpo: {
        recibidos: Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)])),
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: pideTotal ? String(total) : undefined, totalConfirmado: pideTotal ? true : undefined },
      },
    });
  }
  const stockDe = async (p) => n((await c.stockLocal.findFirst({ where: { localId: dep.id, productoId: p.plId } })).cantidad);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Sin producto: corregir la cantidad, no vino, deshacer y cerrar");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const conocido = await producto("JABON CONOCIDO");
    await vinculo(conocido, `J${marca}`, "JABON CONOCIDO");
    const { pedidoId } = await preparar([
      { codigoProveedor: `J${marca}`, descripcion: "JABON CONOCIDO", cantidad: 5, enQueViene: "unidad", precioUnitario: 1000, subtotal: 5000 },
      { codigoProveedor: `X${marca}`, descripcion: `COSA RARA ${marca}`, cantidad: 4, enQueViene: "unidad", precioUnitario: 1000, subtotal: 4000 },
    ], 9000);
    const linea = await c.comprobanteLinea.findFirst({ where: { comprobante: { pedidoId }, productoLocalId: null } });
    requerir("hay un renglón sin producto", linea != null);
    const suFila = async () => (await conciliacionDe(pedidoId)).grupos.flatMap((g) => g.filas).find((f) => f.correccionDelPapel?.orden === linea.orden);
    const frenan = async () => (await conciliacionDe(pedidoId)).sinProductoDelChat.length;

    const r = await corregir(linea, { cantidad: 6, importe: 4000 });
    requerir("se corrige la cantidad sin elegir producto", r.ok === true, json(r));
    let f = await suFila();
    igual("queda en 6, sin producto y sin marcar revisado", [n(f.cantidad), f.productoBaseId, f.revisada], [6, null, false]);
    igual("y el importe del papel no cambia", await importe(linea), 4000);
    igual("el renglón frena el cierre", await frenan(), 1);
    const frenado = await cerrar(pedidoId, 9000);
    ok("el servidor tampoco deja cerrar", frenado.ok !== true && Array.isArray(frenado.renglonesSinProducto), json(frenado).slice(0, 300));

    ok("se marca que no vino", (await corregir(linea, { noVino: true })).ok === true);
    igual("deja de frenar", [(await suFila()).noVino, await frenan()], [true, 0]);
    ok("se deshace", (await corregir(linea, { noVino: false })).ok === true);
    f = await suFila();
    igual("y vuelve a frenar, con lo que se había corregido", [f.noVino, n(f.cantidad), await frenan()], [false, 6, 1]);
    ok("se vuelve a marcar", (await corregir(linea, { noVino: true })).ok === true);
    igual("el importe del papel sigue igual", await importe(linea), 4000);

    const cierre = await cerrar(pedidoId, 9000);
    requerir("se cierra la recepción", cierre.ok === true, json(cierre).slice(0, 300));
    igual("entró lo que vino, y nada más", await stockDe(conocido), 15);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · #1227: 4 combos corregidos a 48 unidades, en 5 productos");
  // ═════════════════════════════════════════════════════════════════════════
  for (const [caso, comoViene] of [["leído por unidad", { enQueViene: "unidad" }], ["leído como bulto de 12", { enQueViene: "bulto", unidadesPorBulto: 12 }]]) {
    const ps = [];
    for (const v of ["SHAMPOO", "ACONDICIONADOR", "CREMA", "SECRET ROLL", "SECRET SPRAY"]) ps.push(await producto(`${v} ${caso}`));
    const { pedidoId, linea } = await preparar({ codigoProveedor: `C${caso.length}${marca}`, descripcion: `COMBO PANTENE + SECRET ${caso}`, cantidad: 4, ...comoViene, precioUnitario: 23704.61, subtotal: 94818.44 });
    const r = await corregir(linea, { cantidad: 48, importe: 94818.44 });
    requerir(`${caso}: la cantidad se corrige a 48`, r.ok === true, json(r));
    const cuantas = [10, 10, 10, 9, 9];
    const partes = ps.map((p, i) => ({ productoId: p.baseId, cantidad: cuantas[i] }));
    const vista = await dividir(uDep, linea.id, partes, { soloVer: true });
    igual(`${caso}: se reparten 48 unidades, y cierra`, [vista.renglonDelPapel?.cantidadEnUnidades, vista.sePuedeGuardar], [48, true]);
    const hecho = await dividir(uDep, linea.id, partes);
    requerir(`${caso}: se divide en 5`, hecho.ok === true, json(hecho).slice(0, 300));
    igual(`${caso}: las 5 partes, en unidades`, (await partesDe(linea.id)).map((p) => n(p.cantidad)), cuantas);
    igual(`${caso}: el importe del renglón sigue siendo el del papel`, await importe(linea), 94818.44);
    const subtotales = await c.comprobanteLinea.findMany({ where: { divididaDeId: linea.id }, select: { subtotalImpreso: true, subtotalCorregido: true } });
    igual(`${caso}: y las partes suman lo mismo`, Math.round(subtotales.reduce((a, l) => a + n(l.subtotalCorregido ?? l.subtotalImpreso) * 100, 0)), 9481844);
    const cierre = await cerrar(pedidoId, 94818.44);
    requerir(`${caso}: se cierra`, cierre.ok === true, json(cierre).slice(0, 300));
    const stock = [];
    for (const p of ps) stock.push(await stockDe(p));
    igual(`${caso}: entran las 48`, stock, cuantas.map((x) => x + 10));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Corregir de 7 a 8 cajas sigue siendo de cajas");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const a = await producto("GANCIA A", { factor: 12, costo: 12000 });
    const b = await producto("GANCIA B", { factor: 12, costo: 12000 });
    const { linea } = await preparar({ codigoProveedor: `GA${marca}`, descripcion: "GANCIA SURTIDO", cantidad: 7, enQueViene: "bulto", unidadesPorBulto: 12, precioUnitario: 12000, subtotal: 96000 });
    requerir("se corrige a 8", (await corregir(linea, { cantidad: 8, importe: 96000 })).ok === true);
    const vista = await dividir(uDep, linea.id, [{ productoId: a.baseId, cantidad: 48 }, { productoId: b.baseId, cantidad: 48 }], { soloVer: true });
    igual("8 cajas de 12 son 96 unidades", vista.renglonDelPapel?.cantidadEnUnidades, 96);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Lo contado en Corregir es lo que entra: 0 no mueve stock");
  // ═════════════════════════════════════════════════════════════════════════
  for (const [contado, entran] of [[0, 0], [3, 36]]) {
    const p = await producto(`FERNET ${contado}`, { factor: 12, costo: 12000 });
    await vinculo(p, `D${contado}${marca}`, `FERNET ${contado}`);
    const { pedidoId, linea } = await preparar({ codigoProveedor: `D${contado}${marca}`, descripcion: `FERNET ${contado}`, cantidad: 5, enQueViene: "bulto", unidadesPorBulto: 12, precioUnitario: 12000, subtotal: 60000 });
    const det = linea.pedidoDetalleId;
    // La conciliación que tiene la pantalla es la de antes de contar.
    const filas = (await conciliacionDe(pedidoId)).grupos.flatMap((g) => g.filas);
    const guardado = await comoPantalla(uDep, R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", {
      contexto: enDep, cuerpo: { pedidoId, pedidoDetalleId: det, cantidadRecibida: contado, unidadesSueltas: 0, unidadesFisicas: entran, motivoPrincipal: "FALTANTE" },
    });
    requerir(`contado ${contado}: se guarda`, guardado.ok === true, json(guardado));
    const marcado = await comoPantalla(uDep, R.marcar, "POST", "/api/compras-proveedor/comprobantes/marcar-revisada", { contexto: enDep, cuerpo: { pedidoId, lineaId: linea.id, revisada: true } });
    requerir(`contado ${contado}: se marca revisado`, marcado.ok === true, json(marcado));
    const delCierre = {
      filas: filas.map((f) => ({ ...f, revisada: filaRevisada(f, { [linea.id]: true }) })),
    };
    const pantalla = loContadoDelCierre({ ...delCierre, recibidos: { [det]: contado }, sueltas: { [det]: 0 }, fisicas: { [det]: entran } });
    const cierre = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${pedidoId}`, {
      params: { id: String(pedidoId) }, contexto: enDep,
      cuerpo: {
        recibidos: recibidosDelCierre({ ...delCierre, contados: pantalla.contados }),
        sueltas: sueltasDelCierre({ ...delCierre, contados: pantalla.contados, sueltas: pantalla.sueltas }),
        fisicas: pantalla.fisicas,
        motivos: { [det]: { principal: "FALTANTE", detalle: "" } },
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: "60000", totalConfirmado: true },
      },
    });
    requerir(`contado ${contado}: se cierra`, cierre.ok === true, json(cierre).slice(0, 300));
    igual(`contado ${contado}: entran ${entran} al stock`, await stockDe(p), 10 + entran);
    const quedo = await c.pedidoProveedorDetalle.findUnique({ where: { id: det }, select: { cantidadRecibida: true } });
    igual(`contado ${contado}: y queda como recibido`, n(quedo.cantidadRecibida), contado);
  }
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
