// «NO VINO» EN UN PRODUCTO FACTURADO (2026-12-30).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/noVinoFacturado.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Una factura de tres productos que cierra; el del medio no llegó. Marcado «No
// vino» y contado en 0 con motivo Faltante tienen que terminar igual: la factura
// sigue cerrando, no entra stock ni cambia el costo de ése, los otros dos
// actualizan el suyo y la deuda es el total del papel. Cerrando desde la
// pantalla y por el chat.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-no-vino-facturado-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");
const { costosQueNoSeTocan, loContadoDelCierre, recibidosDelCierre, sueltasDelCierre } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { gananciaDelDeposito } = await import("../../lib/compras-proveedor/gananciaDelDeposito.js");
const { DECISION_DE_PRECIO } = await import("../../lib/compras-proveedor/decisionDePrecio.js");
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");

const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  correccion: await import("../../app/api/compras-proveedor/recepcion/correccion/route.js"),
  marcar: await import("../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
  aceptar: await import("../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js"),
  corregir: await import("../../app/api/compras-proveedor/comprobantes/corregir/[id]/route.js"),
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

const ORIGEN = "http://ci";
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: 8104, origen: ORIGEN, db: c });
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

const marca = `ci-no-vino-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const COSTO = 12000;
const EN_EL_PAPEL = 12600; // un 5 % más que el del ERP: así se ve qué costo cambió

try {
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = await c.usuario.create({ data: { nombre: `${marca}-deposito`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true } });
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  let cuantos = 0;
  /** Un producto de bultos de 12 con 10 de stock y su código del proveedor. */
  async function producto() {
    cuantos += 1;
    const codigo = `N${cuantos}${marca}`;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `TORO ${cuantos} ${marca}`,
        unidad_medida: "pack", factor_pack: 12, modoCompraProveedor: "BULTO", precio_costo: COSTO, precio_venta: COSTO * 2, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: COSTO, precio_venta: COSTO * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: base.id, proveedorId: proveedor.id, codigoInterno: codigo, descripcionProveedor: `TORO ${cuantos}` } });
    return { baseId: base.id, plId: pl.id, codigo, nombre: `TORO ${cuantos}` };
  }

  /** Una factura de tres productos, 24 unidades de cada uno. */
  async function preparar() {
    const productos = [await producto(), await producto(), await producto()];
    const precioUnitario = EN_EL_PAPEL / 12;
    const renglones = productos.map((p) => ({ codigoProveedor: p.codigo, descripcion: p.nombre, cantidad: 24, enQueViene: "unidad", precioUnitario, subtotal: 24 * precioUnitario }));
    const total = renglones.reduce((a, r) => a + r.subtotal, 0);
    const prep = await herramienta("preparar_recepcion_factura", usuario, {
      proveedorId: proveedor.id, tipo: "B", numero: `0001-${String((Date.now() + cuantos * 7919) % 1e8).padStart(8, "0")}`, fecha: "2026-12-07", total, localId: dep.id, renglones,
    });
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const papel = await c.comprobanteProveedor.findFirst({ where: { pedidoId }, select: { id: true, estado: true, lineas: { orderBy: { orden: "asc" }, select: { id: true, orden: true, pedidoDetalleId: true } } } });
    requerir("la factura cierra", papel.estado === "CARGADO", papel.estado);
    return { pedidoId, papel, productos, total };
  }

  const EL_QUE_FALTA = 1;
  const FALTANTES = {
    "«No vino»": (P) =>
      comoPantalla(usuario, R.corregir, "POST", `/api/compras-proveedor/comprobantes/corregir/${P.papel.id}`, {
        params: { id: String(P.papel.id) }, contexto: enDep, cuerpo: { renglones: { [P.papel.lineas[EL_QUE_FALTA].orden]: { noVino: true } } },
      }),
    // Lo que hace "Revisado y seguir": guarda lo contado y marca el renglón.
    "contar 0 y Faltante": async (P) => {
      const { id, pedidoDetalleId } = P.papel.lineas[EL_QUE_FALTA];
      const r = await comoPantalla(usuario, R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", {
        contexto: enDep,
        cuerpo: { pedidoId: P.pedidoId, pedidoDetalleId, cantidadRecibida: 0, unidadesSueltas: 0, unidadesFisicas: 0, motivoPrincipal: MOTIVO_DIFERENCIA.FALTANTE },
      });
      return r.ok !== true ? r : comoPantalla(usuario, R.marcar, "POST", "/api/compras-proveedor/comprobantes/marcar-revisada", { contexto: enDep, cuerpo: { pedidoId: P.pedidoId, lineaId: id, revisada: true } });
    },
  };
  /** «Aceptar el precio nuevo» en los dos que llegaron: con un papel que no cierra, la ruta no deja. */
  const aceptarLosPrecios = async (P) => {
    for (const { id } of P.papel.lineas.filter((_, i) => i !== EL_QUE_FALTA)) {
      const r = await comoPantalla(usuario, R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
        contexto: enDep, cuerpo: { lineaId: id, pedidoId: P.pedidoId, decision: DECISION_DE_PRECIO.ACEPTA_FACTURA },
      });
      if (r.ok !== true) return r;
    }
    return { ok: true };
  };

  const conciliacionDe = (P) => comoPantalla(usuario, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${P.pedidoId}`, { params: { pedidoId: String(P.pedidoId) }, contexto: enDep });

  /** Cierra como la pantalla recién abierta: con lo que contesta la base y las funciones del cierre. */
  async function cerrarPorPantalla(P) {
    const g = await conciliacionDe(P);
    const filas = (g.grupos || []).flatMap((x) => x.filas).map((f) => ({ ...f, revisada: f.noVino !== true && f.revisada === true }));
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: P.pedidoId } });
    const por = (valor, cuales = detalles) => Object.fromEntries(cuales.map((d) => [d.id, valor(d)]));
    const pantalla = loContadoDelCierre({
      filas,
      recibidos: por((d) => n(d.cantidadRecibida) ?? n(d.cantidad)),
      sueltas: por((d) => n(d.unidadesSueltas), detalles.filter((d) => d.unidadesSueltas !== null)),
      fisicas: por((d) => n(d.unidadesFisicas), detalles.filter((d) => d.unidadesFisicas !== null)),
      porDefecto: por((d) => n(d.cantidad), detalles.filter((d) => d.cantidadRecibida === null)),
    });
    const facturas = totalDeLasFacturasDelCierre((g.grupos || []).map((x) => x?.comprobante?.totalAPagar ?? null));
    return comoPantalla(usuario, R.recibir, "POST", `/api/compras-proveedor/recibir/${P.pedidoId}`, {
      params: { id: String(P.pedidoId) }, contexto: enDep,
      cuerpo: {
        recibidos: recibidosDelCierre({ filas, contados: pantalla.contados }),
        sueltas: sueltasDelCierre({ filas, contados: pantalla.contados, sueltas: pantalla.sueltas }),
        fisicas: pantalla.fisicas,
        motivos: por((d) => ({ principal: d.motivoPrincipal, detalle: "" }), detalles.filter((d) => d.motivoPrincipal)),
        costosExcluidos: costosQueNoSeTocan(filas),
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: facturas.completo ? undefined : String(P.total), totalConfirmado: facturas.completo ? undefined : true },
      },
    });
  }
  async function cerrarPorChat(P) {
    const pedido = { recepcion: P.pedidoId, localId: dep.id };
    const vista = await herramienta("previsualizar_confirmar_recepcion", usuario, pedido);
    if (vista.error || !vista.datos?.confirmacionId) return { ok: false, texto: vista.texto };
    const hecho = await herramienta("confirmar_recepcion", usuario, { ...pedido, confirmacionId: vista.datos.confirmacionId });
    return { ok: !hecho.error, texto: hecho.texto };
  }

  for (const [quien, cerrar] of [["la pantalla", cerrarPorPantalla], ["el chat", cerrarPorChat]]) {
    seccion(`Un facturado que no llegó, cerrando desde ${quien}`);
    const queda = {};
    for (const [como, avisar] of Object.entries(FALTANTES)) {
      const P = await preparar();
      const r = await avisar(P);
      requerir(`${como}: se guarda`, r.ok === true, json(r));
      const g = await conciliacionDe(P);
      const filas = (g.grupos || []).flatMap((x) => x.filas);
      const { interno, factura, ganancia } = gananciaDelDeposito(filas, { totalDelPapel: g.grupos[0].comprobante.totalDelPapel });
      const enLaPantalla = { cierra: filas.every((f) => f.papelNoCierra === false), interno, factura, ganancia };
      // El chat acepta el del papel solo; en la pantalla se toca en cada uno.
      if (cerrar === cerrarPorPantalla) await aceptarLosPrecios(P);
      const cierre = await cerrar(P);
      requerir(`${como}: se recibe`, cierre.ok === true, (cierre.texto ?? json(cierre)).slice(0, 400));
      const papel = await c.comprobanteProveedor.findUnique({ where: { id: P.papel.id }, select: { estado: true } });
      const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId }, select: { total: true } });
      const productos = [];
      for (const p of P.productos) {
        const stock = await c.stockLocal.findFirst({ where: { localId: dep.id, productoId: p.plId } });
        const base = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true } });
        productos.push([n(stock.cantidad) - 10, n(base.precio_costo)]);
      }
      queda[como] = { ...enLaPantalla, papel: papel.estado, deuda: n(cuenta.total) === P.total, productos };
    }
    igual(`«No vino», por ${quien}: la factura cierra, los otros dos entran y cambian el costo, y la deuda es la del papel`, queda["«No vino»"], {
      // Se paga el papel entero: la ganancia es la resta de los dos (2026-12-31).
      cierra: true, interno: 4 * COSTO, factura: 6 * EN_EL_PAPEL, ganancia: 4 * COSTO - 6 * EN_EL_PAPEL,
      papel: "CARGADO", deuda: true, productos: [[24, EN_EL_PAPEL], [0, COSTO], [24, EN_EL_PAPEL]],
    });
    igual(`«No vino», por ${quien}: queda igual que contar 0 y Faltante`, queda["«No vino»"], queda["contar 0 y Faltante"]);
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
