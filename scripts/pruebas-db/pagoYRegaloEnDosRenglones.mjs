// EL MISMO PRODUCTO, PAGO EN UN RENGLÓN Y DE REGALO EN OTRO (2026-12-30).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/pagoYRegaloEnDosRenglones.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Sobre recepciones preparadas desde la factura, con las rutas de la hoja y con
// las herramientas del chat: entra siempre la suma de los dos renglones en
// unidades, venga el regalo primero o después, se cierre desde la pantalla o por
// el chat, sin tocar nada, con «Coincide» en uno o en los dos.
//
//  A. Los seis casos, por la pantalla y por el chat; el costo queda como con el
//     renglón pago solo.
//  B. Lo contado vale para la línea: 24 en 18 + 6 no pide motivo, 4 entran 4
//     aunque después se toque «Coincide» en el otro renglón, 0 entra 0.
//  C. Contado 3, desmarcado y «Coincide»: la base queda sin nada contado.
//  D. Dos renglones pagos, uno en bultos y otro en unidades: 120.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-pago-y-regalo-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");
const { costosQueNoSeTocan, loContadoDelCierre, recibidosDelCierre, sueltasDelCierre } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");

const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  correccion: await import("../../app/api/compras-proveedor/recepcion/correccion/route.js"),
  marcar: await import("../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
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
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: 8103, origen: ORIGEN, db: c });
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

const marca = `ci-pago-regalo-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const COSTO = 12000;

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
    const codigo = `P${cuantos}${marca}`;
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

  const renglon = (p, cantidad, precioUnitario, viene = { enQueViene: "unidad" }, descripcion = p.nombre) => ({
    codigoProveedor: p.codigo, descripcion, cantidad, ...viene, precioUnitario, subtotal: cantidad * precioUnitario,
  });
  /** La recepción preparada con esos renglones, con la línea del pedido en la unidad del caso. */
  async function preparar(renglones, unidad) {
    const total = renglones.reduce((a, r) => a + r.subtotal, 0);
    const prep = await herramienta("preparar_recepcion_factura", usuario, {
      proveedorId: proveedor.id, tipo: "B", numero: `0001-${String((Date.now() + cuantos * 7919) % 1e8).padStart(8, "0")}`, fecha: "2026-12-07", total, localId: dep.id, renglones,
    });
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const lineas = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" }, select: { id: true, pedidoDetalleId: true, cantidad: true, netoUnitario: true } });
    const det = lineas[0].pedidoDetalleId;
    requerir("los dos renglones van a la misma línea", lineas.every((l) => l.pedidoDetalleId === det && det != null), json(lineas));
    const d = await c.pedidoProveedorDetalle.findUnique({ where: { id: det }, select: { unidad: true, cantidad: true } });
    // Lo que se pidió en la otra unidad: es un dato del pedido, no de la factura.
    if (unidad && d.unidad !== unidad) {
      const enUnidades = d.unidad === "BULTO" ? n(d.cantidad) * 12 : n(d.cantidad);
      await c.pedidoProveedorDetalle.update({ where: { id: det }, data: { unidad, cantidad: unidad === "BULTO" ? Math.ceil(enUnidades / 12) : enUnidades, precioCosto: unidad === "BULTO" ? COSTO : COSTO / 12 } });
    }
    return { pedidoId, lineas, det, total };
  }

  const conciliacionDe = (P) => comoPantalla(usuario, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${P.pedidoId}`, { params: { pedidoId: String(P.pedidoId) }, contexto: enDep });
  const marcar = (P, i, revisada, extra = {}) =>
    comoPantalla(usuario, R.marcar, "POST", "/api/compras-proveedor/comprobantes/marcar-revisada", { contexto: enDep, cuerpo: { pedidoId: P.pedidoId, lineaId: P.lineas[i].id, revisada, ...extra } });
  const contar = (P, unidades) =>
    comoPantalla(usuario, R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", {
      contexto: enDep, cuerpo: { pedidoId: P.pedidoId, pedidoDetalleId: P.det, cantidadRecibida: Math.floor(unidades / 12), unidadesSueltas: unidades % 12, unidadesFisicas: unidades, motivoPrincipal: MOTIVO_DIFERENCIA.FALTANTE },
    });
  const detalleDe = (P) => c.pedidoProveedorDetalle.findUnique({ where: { id: P.det }, select: { cantidad: true, cantidadRecibida: true, unidadesSueltas: true, unidadesFisicas: true, motivoPrincipal: true } });
  const stockDe = async (p) => n((await c.stockLocal.findFirst({ where: { localId: dep.id, productoId: p.plId } })).cantidad) - 10;
  const costoDe = async (p) => n((await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true } })).precio_costo);

  /** Cierra como la pantalla recién abierta: con lo que contesta la base y las funciones del cierre. */
  async function cerrarPorPantalla(P) {
    const g = await conciliacionDe(P);
    const filas = (g.grupos || []).flatMap((x) => x.filas).map((f) => ({ ...f, revisada: f.noVino !== true && f.revisada === true }));
    const d = await detalleDe(P);
    const [recibida, det] = [n(d.cantidadRecibida), P.det];
    const pantalla = loContadoDelCierre({
      filas,
      recibidos: { [det]: recibida ?? n(d.cantidad) },
      sueltas: d.unidadesSueltas === null ? {} : { [det]: n(d.unidadesSueltas) },
      fisicas: d.unidadesFisicas === null ? {} : { [det]: n(d.unidadesFisicas) },
      porDefecto: recibida === null ? { [det]: n(d.cantidad) } : {},
    });
    const facturas = totalDeLasFacturasDelCierre((g.grupos || []).map((x) => x?.comprobante?.totalAPagar ?? null));
    return comoPantalla(usuario, R.recibir, "POST", `/api/compras-proveedor/recibir/${P.pedidoId}`, {
      params: { id: String(P.pedidoId) }, contexto: enDep,
      cuerpo: {
        recibidos: recibidosDelCierre({ filas, contados: pantalla.contados }),
        sueltas: sueltasDelCierre({ filas, contados: pantalla.contados, sueltas: pantalla.sueltas }),
        fisicas: pantalla.fisicas,
        motivos: d.motivoPrincipal ? { [det]: { principal: d.motivoPrincipal, detalle: "" } } : {},
        costosExcluidos: costosQueNoSeTocan(filas),
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: facturas.completo ? undefined : String(P.total), totalConfirmado: facturas.completo ? undefined : true },
      },
    });
  }
  /**
   * Cierra desde el chat, en dos pasos. En una línea por unidades el chat no
   * compara un papel leído en bultos con el costo de la unidad y pide que se
   * elija: se elige el del ERP. Es así también con un renglón solo.
   */
  async function cerrarPorChat(P, args = {}) {
    const { unidad } = await c.pedidoProveedorDetalle.findUnique({ where: { id: P.det }, select: { unidad: true } });
    const pedido = { recepcion: P.pedidoId, localId: dep.id, ...(unidad === "UNIDAD" ? { costoMasivo: "erp" } : {}), ...args };
    const vista = await herramienta("previsualizar_confirmar_recepcion", usuario, pedido);
    if (vista.error || !vista.datos?.confirmacionId) return { ok: false, vista, texto: vista.texto };
    const hecho = await herramienta("confirmar_recepcion", usuario, { ...pedido, confirmacionId: vista.datos.confirmacionId });
    return { ok: !hecho.error, vista, texto: hecho.texto };
  }
  const CIERRES = [["pantalla", cerrarPorPantalla], ["chat", cerrarPorChat]];

  const CASOS = [
    { nombre: "48 + 12 en bultos", unidad: "BULTO", pagas: 48, regalo: 12 },
    { nombre: "48 + 6 en bultos", unidad: "BULTO", pagas: 48, regalo: 6 },
    { nombre: "18 + 6 en unidades", unidad: "UNIDAD", pagas: 18, regalo: 6 },
    { nombre: "3 + 3 en unidades", unidad: "UNIDAD", pagas: 3, regalo: 3 },
    { nombre: "5 + 1 a $0,01", unidad: "UNIDAD", pagas: 5, regalo: 1, precioRegalo: 0.01 },
    { nombre: "9 + 1 packs de 6", unidad: "UNIDAD", pagas: 9, regalo: 1, pack: 6 },
  ];
  // Un peso con diez más que el del ERP: así se ve si el regalo mueve el costo.
  const POR_UNIDAD = 1010;
  const dosRenglones = (p, { pagas, regalo, precioRegalo = 0, pack = 1 }, regaloPrimero = false) => {
    const viene = pack > 1 ? { enQueViene: "pack", unidadesPorBulto: pack } : undefined;
    const como = pack > 1 ? `${p.nombre} X ${pack}` : undefined;
    const r = [renglon(p, pagas, POR_UNIDAD * pack, viene, como), renglon(p, regalo, precioRegalo, viene, como)];
    return regaloPrimero ? r.reverse() : r;
  };

  seccion("A · Los seis casos: entra la suma, en unidades");
  const TOQUES = [["sin tocar nada", []], ["«Coincide» en uno", [0]], ["«Coincide» en los dos", [0, 1]]];
  for (const caso of CASOS) {
    const entran = (caso.pagas + caso.regalo) * (caso.pack ?? 1);
    // El costo que deja el renglón pago solo, por cada camino.
    const costoSolo = {};
    for (const [quien, cerrar] of CIERRES) {
      const solo = await producto();
      const S = await preparar([dosRenglones(solo, caso)[0]], caso.unidad);
      const r = await cerrar(S);
      requerir(`${caso.nombre}: se cierra el renglón pago solo por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 300));
      costoSolo[quien] = await costoDe(solo);
    }
    for (const regaloPrimero of [false, true]) {
      for (const [quien, cerrar] of CIERRES) {
        for (const [toque, cuales] of TOQUES) {
          const t = `${caso.nombre}, ${regaloPrimero ? "regalo primero" : "pago primero"}, ${toque}, por ${quien}`;
          const p = await producto();
          const P = await preparar(dosRenglones(p, caso, regaloPrimero), caso.unidad);
          for (const i of cuales) requerir(`${t}: marca`, (await marcar(P, i, true, { comoElPapel: true })).ok === true);
          const r = await cerrar(P);
          requerir(`${t}: se cierra`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
          igual(t, [await stockDe(p), await costoDe(p)], [entran, costoSolo[quien]]);
        }
      }
    }
  }

  seccion("B · Lo contado vale para la línea entera");
  const CASO = CASOS[2];
  for (const [quien, cerrar] of CIERRES) {
    for (const contado of [4, 0]) {
      const p = await producto();
      const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
      requerir("se cuenta", (await contar(P, contado)).ok === true);
      requerir("se marca", (await marcar(P, 0, true)).ok === true);
      requerir("y «Coincide» en el otro", (await marcar(P, 1, true, { comoElPapel: true })).ok === true);
      const r = await cerrar(P);
      requerir(`contado ${contado}: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
      igual(`contado ${contado} y «Coincide» en el otro, por ${quien}`, await stockDe(p), contado);
    }
  }
  for (const [quien, cerrar] of CIERRES) {
    // Se habían pedido 36: marcado desde la pantalla, lo pedido no es un conteo.
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    await c.pedidoProveedorDetalle.update({ where: { id: P.det }, data: { cantidad: 36 } });
    requerir("se marca", (await marcar(P, 0, true, { comoElPapel: true })).ok === true);
    const r = await cerrar(P);
    requerir(`pedidas 36, marcado: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`pedidas 36 y marcado, entran las 24 del papel, por ${quien}`, await stockDe(p), 24);
  }
  {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    const v =await herramienta("previsualizar_confirmar_recepcion", usuario, { recepcion: P.pedidoId, localId: dep.id, costoMasivo: "erp" });
    igual("el chat dice las unidades que entran", v.datos?.renglones?.map((r) => [r.cantidad.escala, r.cantidad.delPapel, r.cantidad.aIngresar]), [["unidades", 18, 24], ["unidades", 6, 24]]);
    const r = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 24 }] });
    ok("24 por el chat no pide motivo", r.ok === true, r.texto?.slice(0, 300));
    igual("y entran 24", await stockDe(p), 24);
  }
  {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    const sin = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 18 }] });
    ok("18 por el chat, sobre 24, pide el motivo", !sin.ok && /24 unidades en 2 renglones/.test(sin.texto), sin.texto?.slice(0, 300));
    const con = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 18, motivo: MOTIVO_DIFERENCIA.FALTANTE }] });
    ok("con el motivo se cierra", con.ok === true, con.texto?.slice(0, 300));
    igual("y entran 18", await stockDe(p), 18);
  }

  seccion("C · Contado 3, desmarcado y «Coincide»: queda lo del papel");
  for (const [quien, cerrar] of CIERRES) {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    requerir("se cuenta 3", (await contar(P, 3)).ok === true);
    requerir("se marca", (await marcar(P, 0, true)).ok === true);
    requerir("se desmarca", (await marcar(P, 0, false)).ok === true);
    const m = await marcar(P, 0, true, { comoElPapel: true });
    igual("la ruta dice que borró lo contado", [m.ok, m.borroLoContado], [true, true]);
    const d = await detalleDe(P);
    igual("en la base no queda nada contado", [d.cantidadRecibida, d.unidadesSueltas, d.unidadesFisicas, d.motivoPrincipal], [null, null, null, null]);
    const r = await cerrar(P);
    requerir(`se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`entran 24, por ${quien}`, await stockDe(p), 24);
  }

  seccion("D · Dos renglones pagos, uno en bultos y otro en unidades");
  for (const [quien, cerrar] of CIERRES) {
    const p = await producto();
    const P = await preparar([renglon(p, 5, COSTO, { enQueViene: "bulto", unidadesPorBulto: 12 }), renglon(p, 60, COSTO / 12)]);
    const r = await cerrar(P);
    requerir(`se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`5 bultos y 60 unidades son 120, por ${quien}`, await stockDe(p), 120);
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
