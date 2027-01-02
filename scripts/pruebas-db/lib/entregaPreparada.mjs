// UNA ENTREGA PREPARADA DESDE LA FACTURA, CON LO QUE HACEN LA PANTALLA Y EL CHAT.
//
// Lo usan `pagoYRegaloEnDosRenglones.mjs` (el stock) y `costoConRegalo.mjs` (el
// costo). Cada paso es la ruta de la hoja o la herramienta del chat: acá no se
// escribe nada en la base que la app escriba sola, salvo las fichas del caso.
//
// `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV distinto de
// production: no corre contra producción.

import { crearClientePrisma, ESCRITURA } from "../../lib/clientePrisma.mjs";
import { randomUUID } from "node:crypto";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-entrega-preparada-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../../lib/mcp/rutaDelErp.js");
const { elTotalLoDicenLasBoletas, pagoDelCierreEnPantalla } = await import("../../../lib/compras-proveedor/pagoDelCierre.js");
const { cuentaDelCierre } = await import("../../../lib/compras-proveedor/cuentaDelCierre.js");
const { conLaHoja } = await import("../../lib/hojaCorregirMontada.mjs");
const { costosQueNoSeTocan, kilosCargados, kilosDelCierre, laLineaEntera, llegaronSinPapel, loContadoDeLaLinea, loContadoDelCierre, loQueSeMandaARecibir } = await import("../../../lib/compras-proveedor/cierreDeRecepcion.js");
const { filaSinPapel } = await import("../../../lib/compras-proveedor/comprobante/filasDeConciliacion.js");
const { lecturaDesdeDatos } = await import("../../../lib/compras-proveedor/comprobante/lecturaDesdeDatos.js");
const { guardarLaLectura, procesarLoGuardado } = await import("../../../lib/compras-proveedor/comprobante/guardarLaLectura.js");
const { calcularVencimiento } = await import("../../../lib/compras-proveedor/comprobante/retencionImagen.js");
const { MOTIVO_DIFERENCIA } = await import("../../../lib/stock/motivosDeDiferencia.js");

const R = {
  crear: await import("../../../app/api/compras-proveedor/crear/route.js"),
  recibir: await import("../../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  correccion: await import("../../../app/api/compras-proveedor/recepcion/correccion/route.js"),
  marcar: await import("../../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
  aceptar: await import("../../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js"),
  vincular: await import("../../../app/api/compras-proveedor/comprobantes/vincular/route.js"),
  corregir: await import("../../../app/api/compras-proveedor/comprobantes/corregir/[id]/route.js"),
};

// ── LAS AFIRMACIONES ──────────────────────────────────────────────────────
let pasadas = 0;
const fallas = [];
let seccionActual = "";
export const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
export function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
export const json = (x) => JSON.stringify(x);
export const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
export function requerir(t, cond, d = "") {
  if (!cond) { ok(t, cond, d); throw new Error(`requisito: ${t} — ${d}`); }
}
export const n = (x) => (x === null || x === undefined ? null : Number(x));

const ORIGEN = "http://ci";
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/**
 * @param marca        el prefijo de los datos de la prueba
 * @param clienteId    la conexión del chat
 * @param conLocal     también un local que vende, con su propio porcentaje
 * @param recibeElLocal la compra es de ese local, y no del depósito
 */
async function armar({ marca, clienteId, conLocal, recibeElLocal }) {
  async function herramienta(nombre, args) {
    const u = await leerUsuario(c, usuario.id);
    const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId, origen: ORIGEN, db: c });
    const texto = r.content?.[0]?.text ?? "";
    let datos = null;
    try { datos = JSON.parse(texto); } catch { datos = null; }
    return { error: r.isError === true, texto, datos };
  }

  /** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
  async function comoPantalla(handler, metodo, ruta, { cuerpo, params } = {}) {
    const u = await leerUsuario(c, usuario.id);
    const headers = { cookie: cookiesDelUsuario(u, { localId: donde.id, esDeposito: !recibeElLocal }) };
    if (cuerpo !== undefined) headers["content-type"] = "application/json";
    const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
    let res;
    await conAuditoriaPropia(async () => {
      res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
      await flushAuditoria(c, getStore());
    });
    if (res.headers.get("content-type")?.includes("application/pdf")) return { status: res.status, pdf: await res.arrayBuffer() };
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  }

  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const local = conLocal ? await c.local.create({ data: { nombre: `${marca}-local` } }) : null;
  if (local) {
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
    await c.configuracionLocal.create({ data: { localId: local.id, exigirOperador: false } });
  }
  const donde = recibeElLocal ? local : dep;
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = await c.usuario.create({ data: { nombre: `${marca}-deposito`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: donde.id, activo: true } });
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  let cuantos = 0;
  /**
   * Un producto con 10 de stock y su código del proveedor.
   *
   * @param margenes  `{ dep, local }`: el % de cada ubicación
   * @param ficha     otros campos de la ficha (un fiambre por pieza)
   */
  async function producto({ costo = 12000, factor = 12, enKilos = false, margenes = {}, ficha = {} } = {}) {
    cuantos += 1;
    const codigo = `P${cuantos}${marca}`;
    const venta = (pct) => Math.round(costo * (1 + pct / 100) * 100) / 100;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `TORO ${cuantos} ${marca}`, redondeo_100: false,
        unidad_medida: enKilos ? "kg" : factor > 1 ? "pack" : "unidad", factor_pack: enKilos ? null : factor,
        // El de peso variable: el depósito lo cuenta por kilo y el papel factura los kilos que pesó.
        ...(enKilos ? { pesoReferenciaKg: 4 } : {}),
        modoCompraProveedor: enKilos || factor === 1 ? "UNIDAD" : "BULTO",
        precio_costo: costo, precio_venta: venta(margenes.dep ?? 100), margen: margenes.dep ?? null, activo: true,
        ...ficha,
      },
    });
    const enUbicacion = (localId, pct) =>
      c.productoLocal.create({ data: { localId, baseId: base.id, activo: true, precio_costo: costo, precio_venta: venta(pct ?? 100), margen: pct ?? null } });
    const delDep = await enUbicacion(dep.id, margenes.dep);
    const delLocal = local ? await enUbicacion(local.id, margenes.local) : null;
    const pl = recibeElLocal ? delLocal : delDep;
    await c.stockLocal.create({ data: { localId: donde.id, productoId: pl.id, cantidad: 10 } });
    await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: base.id, proveedorId: proveedor.id, codigoInterno: codigo, descripcionProveedor: `TORO ${cuantos}` } });
    return { baseId: base.id, plId: pl.id, codigo, nombre: `TORO ${cuantos}`, factor, costo, unidad: base.modoCompraProveedor };
  }

  /** El renglón de la factura, con la forma que pide preparar_recepcion_factura. */
  const renglon = (p, cantidad, precioUnitario, viene = { enQueViene: "unidad" }, descripcion = p.nombre) => ({
    codigoProveedor: p.codigo, descripcion, cantidad, ...viene, precioUnitario, subtotal: Math.round(cantidad * precioUnitario * 100) / 100,
  });

  let papeles = 0;
  /** La recepción preparada con esos renglones, por el chat. */
  async function preparar(renglones, extra = {}) {
    papeles += 1;
    const total = Math.round(renglones.reduce((a, r) => a + r.subtotal, 0) * 100) / 100;
    const prep = await herramienta("preparar_recepcion_factura", {
      proveedorId: proveedor.id, tipo: "B", numero: `0001-${String((Date.now() + papeles * 7919) % 1e8).padStart(8, "0")}`, fecha: "2026-12-07", total, localId: donde.id, renglones, ...extra,
    });
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    return { ...(await leerEntrega(Number(prep.datos.recepcion.pedidoId))), total, prep };
  }
  /** Los renglones de la recepción, como quedaron en la base. */
  async function leerEntrega(pedidoId) {
    const lineas = await c.comprobanteLinea.findMany({
      where: { comprobante: { pedidoId } }, orderBy: [{ comprobanteId: "asc" }, { orden: "asc" }],
      select: { id: true, orden: true, comprobanteId: true, pedidoDetalleId: true, cantidad: true, netoUnitario: true, textoCrudo: true },
    });
    return { pedidoId, lineas, det: lineas[0]?.pedidoDetalleId ?? null };
  }

  /** Otro papel de la misma entrega, sin leer todavía: la foto recién subida. */
  const papelSinLeer = (P) =>
    c.comprobanteProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: P.pedidoId, localOperativoId: donde.id, usuarioId: usuario.id, estado: "PENDIENTE_LECTURA", venceEn: calcularVencimiento(new Date()) },
      select: { id: true, proveedorId: true, pedidoId: true, intentosLectura: true, cerroEnIntento: true },
    });
  /** Otro papel de la misma entrega, leído: el camino de después de la lectura. */
  async function sumarPapel(P, renglones) {
    papeles += 1;
    const comprobante = await papelSinLeer(P);
    const total = Math.round(renglones.reduce((a, r) => a + r.subtotal, 0) * 100) / 100;
    const lectura = lecturaDesdeDatos({ tipo: "B", numero: `0002-${String((Date.now() + papeles * 7919) % 1e8).padStart(8, "0")}`, fecha: "2026-12-07", total, renglones });
    await guardarLaLectura(c, { comprobante, grupoId: grupo.id, lectura });
    await procesarLoGuardado(c, { comprobante, grupoId: grupo.id, localId: donde.id, conIa: false });
    return { ...P, ...(await leerEntrega(P.pedidoId)), total: P.total + total };
  }

  /**
   * Un pedido armado antes, como lo manda el editor de pedidos, y enviado.
   *
   * @param lineas  `{ p, cantidad, unidad, precio }`: sin precio viaja el costo
   *                que tenía el producto al crearlo
   * @returns la entrega sin ningún papel, con `dets`: su línea por producto
   */
  async function pedir(lineas) {
    const creado = await comoPantalla(R.crear, "POST", "/api/compras-proveedor/crear", {
      cuerpo: {
        proveedorId: proveedor.id, idempotencyKey: randomUUID(),
        items: lineas.map(({ p, cantidad, unidad = p.unidad, precio }) => ({ productoLocalId: p.plId, cantidad, unidad, precioCosto: precio === undefined ? p.costo : precio })),
      },
    });
    requerir("se crea el pedido", creado.ok === true, json(creado).slice(0, 400));
    const pedidoId = creado.item.id;
    for (const estado of ["confirmado", "enviado"]) {
      const args = { localId: donde.id, pedido: pedidoId, estado };
      const vista = await herramienta("previsualizar_cambiar_estado_pedido_proveedor", args);
      const hecho = await herramienta("cambiar_estado_pedido_proveedor", { ...args, confirmacionId: vista.datos?.confirmacionId });
      requerir(`queda ${estado}`, !hecho.error, hecho.texto);
    }
    const suyas = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId }, select: { id: true, productoLocalId: true } });
    const dets = lineas.map(({ p }) => suyas.find((d) => d.productoLocalId === p.plId).id);
    return { pedidoId, lineas: [], det: dets[0], dets, total: 0 };
  }
  /** Un producto nuevo pedido al proveedor y enviado, que llega sin factura. */
  async function pedirSinFactura(ficha, cantidad) {
    const p = await producto(ficha);
    return { p, P: await pedir([{ p, cantidad }]) };
  }

  /** Lo que se leyó del papel, como lo pide el recuadro del que no cierra. */
  const loLeido = async (P) => (await comoPantalla(R.corregir, "GET", `/api/compras-proveedor/comprobantes/corregir/${P.lineas[0].comprobanteId}`, { params: { id: String(P.lineas[0].comprobanteId) } })).lectura;
  const conciliacionDe = (P) => comoPantalla(R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${P.pedidoId}`, { params: { pedidoId: String(P.pedidoId) } });
  const filasDe = async (P) => (await conciliacionDe(P)).grupos.flatMap((g) => g.filas);
  const marcar = (P, i, revisada, extra = {}) =>
    comoPantalla(R.marcar, "POST", "/api/compras-proveedor/comprobantes/marcar-revisada", { cuerpo: { pedidoId: P.pedidoId, lineaId: P.lineas[i].id, revisada, ...extra } });
  /**
   * Lo que guarda Corregir al contar: los enteros, las sueltas y las unidades. De
   * lo que se pesa, los kilos, y las piezas solo si se contaron.
   */
  const contar = (P, unidades, { factor = 12, kilos = null, piezas = null, motivo = MOTIVO_DIFERENCIA.FALTANTE } = {}) =>
    comoPantalla(R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", {
      cuerpo: {
        pedidoId: P.pedidoId, pedidoDetalleId: P.det, motivoPrincipal: motivo,
        ...(kilos !== null
          ? { cantidadRecibida: piezas, unidadesSueltas: null, unidadesFisicas: piezas === null ? null : kilos, kgRecibidos: kilos }
          : { cantidadRecibida: Math.floor(unidades / factor), unidadesSueltas: unidades % factor, unidadesFisicas: unidades, kgRecibidos: null }),
      },
    });
  /**
   * «Llegó sin papel» / «No llegó» en una línea que ninguna boleta trae, con lo
   * que se contó (`cantidadRecibida`, `unidadesSueltas`, `kgRecibidos`).
   */
  const sinPapel = async (P, pedidoDetalleId, { llego = true, ...contado } = {}) => {
    const r = await comoPantalla(R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", { cuerpo: { pedidoId: P.pedidoId, pedidoDetalleId, llegoSinPapel: llego, ...contado } });
    requerir("se guarda si llegó sin papel", r.ok === true, json(r).slice(0, 400));
  };
  /** Lo que dice el papel, corregido en la hoja: `{ i: { cantidad, importe } }` por renglón, o `{ noVino }`. */
  const corregirPapel = (P, cambios) =>
    comoPantalla(R.corregir, "POST", `/api/compras-proveedor/comprobantes/corregir/${P.lineas[0].comprobanteId}`, {
      params: { id: String(P.lineas[0].comprobanteId) },
      cuerpo: { renglones: Object.fromEntries(Object.entries(cambios).map(([i, r]) => [P.lineas[i].orden, r])) },
    });
  const noVino = (P, i) =>
    comoPantalla(R.corregir, "POST", `/api/compras-proveedor/comprobantes/corregir/${P.lineas[i].comprobanteId}`, {
      params: { id: String(P.lineas[i].comprobanteId) }, cuerpo: { renglones: { [P.lineas[i].orden]: { noVino: true } } },
    });
  /** Las opciones de precio de Corregir, sobre lo que la hoja dice que entra. */
  const elegirPrecio = (P, fila, decision, entra) =>
    comoPantalla(R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
      cuerpo: { pedidoId: P.pedidoId, lineaId: fila.lineaId, textoCrudo: fila.textoCrudo, unidad: fila.unidad?.elegida, decision, entra },
    });

  /** El renglón que se paga, y el i-ésimo si son varios. */
  const elPago = async (P, i = 0) => (await filasDe(P)).filter((f) => f.bonificado !== true)[i];
  /** Elegir su precio en Corregir. */
  const elegir = async (P, decision, { i = 0, entra = null } = {}) => {
    const r = await elegirPrecio(P, await elPago(P, i), decision, entra);
    requerir("se guarda lo elegido", r.ok === true, json(r).slice(0, 400));
  };
  /** El costo del producto cambia por fuera de la recepción. */
  const moverLaFicha = async (p, costo) => {
    await c.productoBase.update({ where: { id: p.baseId }, data: { precio_costo: costo } });
    await c.productoLocal.updateMany({ where: { baseId: p.baseId }, data: { precio_costo: costo } });
  };

  /** «Es este producto», en la hoja del renglón sin producto. */
  const vincular = (P, linea, p) =>
    comoPantalla(R.vincular, "POST", "/api/compras-proveedor/comprobantes/vincular", {
      cuerpo: { pedidoId: P.pedidoId, lineaId: linea.id, textoCrudo: linea.textoCrudo, productoBaseId: p.baseId },
    });

  const detalleDe = (P) =>
    c.pedidoProveedorDetalle.findUnique({ where: { id: P.det }, select: { cantidad: true, cantidadRecibida: true, unidadesSueltas: true, unidadesFisicas: true, kgRecibidos: true, motivoPrincipal: true, precioCosto: true } });
  const stockDe = async (p) => n((await c.stockLocal.findFirst({ where: { localId: donde.id, productoId: p.plId } })).cantidad) - 10;
  const costoDe = async (p) => n((await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true } })).precio_costo);

  /** Lo que quedó: costo, venta del depósito y del local, lo que entró y la deuda. */
  async function loQueQuedo(p, P) {
    const { locales, precio_costo } = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true, locales: { select: { localId: true, precio_costo: true, precio_venta: true } } } });
    const de = (u) => locales.find((l) => l.localId === u.id);
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId } });
    igual("el costo de cada ubicación es el de la ficha", [n(de(dep).precio_costo), n(de(local).precio_costo)], [n(precio_costo), n(precio_costo)]);
    return { costo: n(precio_costo), venta: n(de(dep).precio_venta), ventaLocal: n(de(local).precio_venta), entran: Math.round((await stockDe(p)) * 1000) / 1000, deuda: n(cuenta?.total) };
  }

  /**
   * Lo que tiene la pantalla recién abierta: las filas y lo contado, con lo que
   * contesta la base. Sin factura las filas son las del pedido.
   */
  async function abrirLaPantalla(P) {
    const g = await conciliacionDe(P);
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: P.pedidoId }, include: { producto: { include: { base: true } } } });
    // Sin factura las filas son las del pedido, con lo contado: «Llegó sin factura».
    const delPedido = P.lineas.length ? [] : g.sinComprobante.map((d) => {
      const det = detalles.find((x) => x.id === d.pedidoDetalleId);
      return filaSinPapel(d, {
        cantidadRecibida: n(det.cantidadRecibida) ?? n(det.cantidad), kgRecibidos: n(det.kgRecibidos), unidadesSueltas: n(det.unidadesSueltas), unidadesFisicas: n(det.unidadesFisicas),
        motivoPrincipal: det.motivoPrincipal, motivoDetalle: det.motivoDetalle,
      });
    });
    const filas = [...(g.grupos || []).flatMap((x) => x.filas), ...delPedido].map((f) => ({ ...f, revisada: f.noVino !== true && f.revisada === true }));
    const de = (armarUno) => Object.fromEntries(detalles.map((d) => [d.id, armarUno(d)]).filter(([, v]) => v !== null));
    const loContado = {
      filas,
      recibidos: de((d) => n(d.cantidadRecibida) ?? n(d.cantidad)),
      sueltas: de((d) => n(d.unidadesSueltas)),
      fisicas: de((d) => n(d.unidadesFisicas)),
      kgRecibidos: kilosCargados(detalles),
      motivos: de((d) => (d.motivoPrincipal ? { principal: d.motivoPrincipal, detalle: "" } : null)),
      porDefecto: de((d) => (d.cantidadRecibida === null ? n(d.cantidad) : null)),
    };
    const pantalla = loContadoDelCierre(loContado);
    const kgRecibidos = kilosDelCierre({ ...pantalla, filas });
    return { g, filas, pantalla, kgRecibidos, lleva: loContado };
  }
  /**
   * Corregir, usada de verdad: abre la hoja del renglón `i`, `usar` escribe y
   * toca, y lo que la hoja manda va a las rutas como lo manda la página.
   *
   * @returns `{ guardado, visto }`: lo que mandó, o null si no se guardó, y lo
   *          que devolvió `usar`
   */
  async function enLaHoja(P, usar, i = 0) {
    const { filas, lleva } = await abrirLaPantalla(P);
    let datos = null;
    const visto = await conLaHoja(filas[i], {
      lineaEntera: (f) => laLineaEntera(f, lleva),
      loContado: (f) => loContadoDeLaLinea(f, lleva),
      onAceptarPrecio: (f, entra) => elegirPrecio(P, f, "ACEPTA_FACTURA", entra),
      onDejarMiPrecio: (f, entra) => elegirPrecio(P, f, "DEJA_EL_MIO", entra),
      onGuardar: (d) => { datos = d; },
    }, usar);
    if (!datos) return { guardado: null, visto };
    const { cantidadRecibida, unidadesSueltas, unidadesFisicas, kgRecibidos, motivoPrincipal, motivoDetalle, pedidoDetalleId } = datos;
    const r = await comoPantalla(R.correccion, "POST", "/api/compras-proveedor/recepcion/correccion", {
      cuerpo: { pedidoId: P.pedidoId, pedidoDetalleId, lineaId: datos.lineaId ?? null, textoCrudo: datos.textoCrudo, cantidadRecibida, unidadesSueltas, unidadesFisicas, kgRecibidos, motivoPrincipal, motivoDetalle },
    });
    requerir("se guarda Corregir", r.ok === true, json(r).slice(0, 400));
    if (P.lineas.length) requerir("se marca", (await marcar(P, i, true)).ok === true);
    return { guardado: datos, visto };
  }
  /**
   * La hoja de cierre abierta: lo que se va a recibir y la cuenta del total, con
   * las mismas funciones y los mismos datos que la página.
   */
  async function abrirElCierre(P) {
    const { g, filas, pantalla, kgRecibidos } = await abrirLaPantalla(P);
    // Sin ninguna boleta las filas ya son las del pedido.
    const huerfanas = P.lineas.length ? g.sinComprobante : [];
    const entra = loQueSeMandaARecibir({ filas, sinComprobante: huerfanas, contado: pantalla, kgRecibidos });
    const marcadas = llegaronSinPapel({ sinComprobante: huerfanas });
    const cuenta = cuentaDelCierre({ grupos: g.grupos, sinComprobante: g.sinComprobante, entra, marcadas });
    return { filas, cuenta, cuerpo: { ...entra, costosExcluidos: costosQueNoSeTocan(filas), llegaronSinPapel: marcadas } };
  }
  /**
   * Cierra como la pantalla recién abierta, con lo que decide la hoja
   * (`pagoDelCierreEnPantalla`): si el botón no se puede tocar, no se manda nada.
   *
   * @param total       lo escrito en el campo; vacío, queda el calculado
   * @param confirmado  si se tocó "Confirmo que el total es éste"
   * @param estado,pago cómo queda el pago
   * @param mandar      otros datos en lugar de los de la hoja: la pantalla vieja
   * @param conLineas   otras cantidades en lugar de las de la pantalla
   */
  async function cerrarPorPantalla(P, { total = "", confirmado = true, estado = "PENDIENTE", pago = {}, yaPagado = 0, saldoConfirmado, mandar = null, conLineas = null } = {}) {
    const { cuenta, cuerpo } = await abrirElCierre(P);
    // Sin nada con qué calcularlo hay que escribirlo, como siempre.
    const totalEscrito = total !== "" ? String(total) : elTotalLoDicenLasBoletas(cuenta) || cuenta.propuesto !== null ? "" : "60000";
    const centavos = totalEscrito === "" ? cuenta.propuesto : Math.round(Number(totalEscrito) * 100);
    const origen = estado === "PENDIENTE" ? null : { localOrigenId: donde.id, medio: "TRANSFERENCIA", ...pago };
    const hoja = pagoDelCierreEnPantalla({
      ...cuenta, totalEscrito, totalConfirmado: confirmado ? centavos : null, estado, pago: origen ?? {}, yaPagadoCentavos: Math.round(yaPagado * 100),
    });
    if (!hoja.listo && !mandar) return { ok: false, error: hoja.error, hoja, sinMandar: true };
    const r = await comoPantalla(R.recibir, "POST", `/api/compras-proveedor/recibir/${P.pedidoId}`, {
      params: { id: String(P.pedidoId) },
      cuerpo: {
        ...cuerpo,
        ...conLineas,
        pagoAlProveedor: {
          estado,
          totalAPagar: !hoja.pideTotal ? undefined : hoja.calculado ? hoja.total : totalEscrito,
          totalCalculado: hoja.calculado || undefined,
          totalConfirmado: hoja.pideTotal ? hoja.confirmado : undefined,
          pago: origen,
          saldoConfirmado,
          ...mandar,
        },
      },
    });
    return { ...r, hoja };
  }
  /** Cierra desde el chat, en dos pasos. */
  async function cerrarPorChat(P, args = {}) {
    const pedido = { recepcion: P.pedidoId, localId: donde.id, ...args };
    const vista = await herramienta("previsualizar_confirmar_recepcion", pedido);
    if (vista.error || !vista.datos?.confirmacionId) return { ok: false, vista, texto: vista.texto };
    const hecho = await herramienta("confirmar_recepcion", { ...pedido, confirmacionId: vista.datos.confirmacionId });
    return { ok: !hecho.error, vista, texto: hecho.texto };
  }

  return {
    grupo, dep, local, proveedor, herramienta, comoPantalla, producto, renglon, preparar, leerEntrega, papelSinLeer, sumarPapel, pedir, pedirSinFactura, vincular, loLeido, conciliacionDe, filasDe, marcar, contar, sinPapel, noVino, corregirPapel, elegirPrecio, elPago, elegir, moverLaFicha,
    detalleDe, stockDe, costoDe, loQueQuedo, abrirLaPantalla, enLaHoja, abrirElCierre, cerrarPorPantalla, cerrarPorChat,
  };
}

/** Corre la prueba con su entrega armada, informa y sale con error si algo falló. */
export async function correr({ marca, clienteId, conLocal = false, recibeElLocal = false }, prueba) {
  try {
    await prueba({ c, MOTIVO_DIFERENCIA, ...(await armar({ marca: `${marca}-${Date.now()}`, clienteId, conLocal, recibeElLocal })) });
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
}
