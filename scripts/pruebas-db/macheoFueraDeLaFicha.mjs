// UN VÍNCULO ACTIVO ALCANZA PARA RECONOCER EL PRODUCTO, TENGA O NO AL PROVEEDOR
// EN LA FICHA, CONTRA POSTGRES (Colombres #1157, 2026-12-22).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/macheoFueraDeLaFicha.mjs
//
// EL CASO: Colombres factura Quilmes 1 L, Sprite 500 y Coca lata. Los tres se
// vincularon a mano, el vínculo quedó guardado y activo, y cada factura nueva
// los volvía a pedir: Colombres no está en ninguno de los tres lugares de la
// ficha y la carga descartaba el vínculo (`cargarDatosDeConciliacion`).
//
// Todo por las rutas reales: `preparar_recepcion_factura`, `comprobantes/vincular`,
// `corregir_codigo_proveedor`, `reprocesar_macheo_recepcion`, y para las listas
// las de la pantalla (`importar`, `resultado`, `revertir`) y
// `procesar_lista_precios` del MCP.
//
//   A. Recepción: la primera factura no vincula nada, se vincula a mano, y la
//      segunda y la tercera entran solas. El reproceso tampoco deja nada.
//      Y lo que NO se vincula solo: vínculo dado de baja, producto inactivo,
//      exclusivo de otro local y código de otro proveedor.
//   B. Listas: el mismo código machea, se aplica, se deshace y el costo vuelve
//      exacto. La lista de la pantalla y la del MCP dan lo mismo.
//   C. El chequeo de salud `vinculos_que_no_se_usan` da cero.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-fuera-de-la-ficha-0123456789abcdef";
const { NextRequest } = await import("next/server");
const XLSX = (await import("xlsx")).default;

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { cargarDatosDeConciliacion } = await import("../../lib/proveedores/listas/cargaErp.js");
const R = {
  vincular: await import("../../app/api/compras-proveedor/comprobantes/vincular/route.js"),
  recalcular: await import("../../app/api/compras-proveedor/recepcion/recalcular/route.js"),
  importar: await import("../../app/api/proveedores/listas/importar/route.js"),
  listas: await import("../../app/api/proveedores/listas/route.js"),
  lista: await import("../../app/api/proveedores/listas/[id]/route.js"),
  resultado: await import("../../app/api/proveedores/listas/[id]/resultado/route.js"),
  sistema: await import("../../app/api/proveedores/listas/[id]/sistema/route.js"),
  cancelar: await import("../../app/api/proveedores/listas/[id]/cancelar/route.js"),
  revertir: await import("../../app/api/proveedores/listas/[id]/revertir/route.js"),
};

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS (el de reprocesarMacheo.mjs)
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
const CONEXION = 8313;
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
/** Los dos pasos de una herramienta que confirma. */
async function enDosPasos(nombre, usuario, args, extra = {}) {
  const v = await herramienta(nombre, usuario, args);
  requerir(`${nombre}: previsualiza`, !v.error && !!v.datos?.confirmacionId, v.texto.slice(0, 400));
  const r = await herramienta(nombre, usuario, { ...args, ...extra, confirmacionId: v.datos.confirmacionId });
  requerir(`${nombre}: aplica`, !r.error, r.texto.slice(0, 400));
  return { vista: v.datos, hecho: r.datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, formulario, contexto, id } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const body = formulario ?? (cuerpo === undefined ? undefined : JSON.stringify(cuerpo));
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, id === undefined ? undefined : { params: Promise.resolve({ id: String(id) }) });
    await flushAuditoria(c, getStore());
  }, {});
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-fuera-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const otroLocal = await c.local.create({ data: { nombre: `${marca}-local`, es_deposito: false } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: otroLocal.id } });
  for (const l of [dep, otroLocal]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uDep = await c.usuario.create({
    data: { nombre: `${marca}-deposito`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true },
  });
  const enDep = { localId: dep.id, esDeposito: true };

  const proveedorNuevo = (nombre, extra = {}) => c.proveedor.create({ data: { nombre: `${marca}-${nombre}`, creadoEnLocalId: dep.id, ...extra } });
  const colombres = await proveedorNuevo("Colombres", {
    parserListaId: "ARCOR_XLSX", listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 15,
    listaRecargoPct: 0, listaImpuestosDefinidos: true, listaImpuestoAdicionalPct: 0,
  });
  const quilmes = await proveedorNuevo("Quilmes");
  const coca = await proveedorNuevo("Coca cola");

  async function producto(nombre, lugares, { local = dep, costo = 1000 } = {}) {
    const [p1, p2, p3] = lugares;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: local.id, nombre: `${nombre} ${marca}`,
        proveedor_id: p1?.id ?? null, proveedor2_id: p2?.id ?? null, proveedor3_id: p3?.id ?? null,
        unidad_medida: "unidad", precio_costo: costo, precio_venta: costo * 1.3, margen: 30, redondeo_100: false, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: local.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 1.3 } });
    await c.stockLocal.create({ data: { localId: local.id, productoId: pl.id, cantidad: 10 } });
    return { baseId: base.id, plId: pl.id, nombre: base.nombre };
  }
  // Las fichas como están en producción: Colombres solo está en dos.
  const LOS_CINCO = [
    { codigo: "4001", papel: "PEPSI X 3 LTS", p: await producto("Pepsi 3L", [colombres]) },
    { codigo: "4002", papel: "CERV QUILMES 473", p: await producto("Quilmes lata 473", [quilmes, colombres]) },
    { codigo: "02092939393", papel: "CERV RETORNABLE LITRO", p: await producto("Quilmes 1L", [quilmes]) },
    { codigo: "7373838383", papel: "GASEOSA LIMA 500CC", p: await producto("Sprite 500", [coca]) },
    { codigo: "2838838383", papel: "GASEOSA COLA 354", p: await producto("Coca lata", [coca]) },
  ];
  const quilmes1L = LOS_CINCO[2];
  const esperados = LOS_CINCO.map((x) => x.p.plId);
  ok("sembrado", true);

  let nFactura = 0;
  const factura = (renglones, proveedorId = colombres.id) => {
    nFactura += 1;
    return {
      proveedorId, tipo: "A", puntoVenta: "0001", numero: `${String(Date.now()).slice(-6)}${nFactura}`, fecha: "2026-12-22", localId: dep.id,
      total: renglones.length * 1000,
      renglones: renglones.map((r) => ({ codigoProveedor: r.codigo, descripcion: r.papel, cantidad: 1, precioUnitario: 1000, subtotal: 1000 })),
    };
  };
  const preparar = async (renglones) => {
    const r = await herramienta("preparar_recepcion_factura", uDep, factura(renglones));
    requerir("la factura se prepara", !r.error && !!r.datos?.recepcion?.pedidoId, r.texto.slice(0, 500));
    return Number(r.datos.recepcion.pedidoId);
  };
  const lineasDe = (pedidoId) =>
    c.comprobanteLinea.findMany({
      where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" },
      select: { id: true, textoCrudo: true, codigoProveedor: true, productoLocalId: true },
    });
  const vinculadosDe = async (pedidoId) => (await lineasDe(pedidoId)).map((l) => l.productoLocalId);
  const agregarCodigo = (productoId, codigo) =>
    enDosPasos("corregir_codigo_proveedor", uDep, { proveedorId: colombres.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId, codigo }] });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A1 · Primera factura: nada vinculado, y se vincula a mano");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const pedidoId = await preparar(LOS_CINCO);
    const lineas = await lineasDe(pedidoId);
    igual("ninguno de los cinco se vincula solo", lineas.map((l) => l.productoLocalId), [null, null, null, null, null]);
    for (const [i, l] of lineas.entries()) {
      // El cuerpo es el que manda la pantalla (`vincularLinea`).
      const r = await comoPantalla(uDep, R.vincular, "POST", "/api/compras-proveedor/comprobantes/vincular", {
        cuerpo: { lineaId: l.id, pedidoId, textoCrudo: l.textoCrudo, productoBaseId: LOS_CINCO[i].p.baseId, codigoProveedor: l.codigoProveedor },
        contexto: enDep,
      });
      requerir(`se vincula a mano ${LOS_CINCO[i].codigo}`, r.ok === true, json(r).slice(0, 300));
    }
    const vinculos = await c.productoCodigoProveedor.findMany({
      where: { grupoId: grupo.id, proveedorId: colombres.id, activo: true }, orderBy: { productoBaseId: "asc" },
      select: { productoBaseId: true, codigoInterno: true },
    });
    igual("quedan cinco vínculos activos, uno por producto", vinculos.map((v) => v.productoBaseId), LOS_CINCO.map((x) => x.p.baseId));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A2 · Segunda y tercera factura: los cinco entran solos");
  // ═════════════════════════════════════════════════════════════════════════
  let tercera = null;
  for (const cual of ["segunda", "tercera"]) {
    tercera = await preparar(LOS_CINCO);
    igual(`${cual} factura: los cinco con su producto`, await vinculadosDe(tercera), esperados);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A3 · Reprocesar: ningún renglón con vínculo activo queda pendiente");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: tercera, localId: dep.id });
    ok("la tercera factura no tiene nada que completar", !r.datos?.confirmacionId && /todos sus renglones ya tienen producto/.test(r.texto), r.texto.slice(0, 400));

    // Preparadas ANTES de que exista el vínculo: el reproceso las completa.
    const speed = { codigo: "5150001", papel: "BEBIDA ENERGIZANTE 250", p: await producto("Speed 250", [coca]) };
    const porElChat = await preparar([speed]);
    const porLaPantalla = await preparar([speed]);
    igual("sin vínculo todavía, quedan pendientes", [await vinculadosDe(porElChat), await vinculadosDe(porLaPantalla)], [[null], [null]]);
    await agregarCodigo(speed.p.baseId, speed.codigo);
    const vista = await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: porElChat, localId: dep.id });
    igual("la previsualización lo asigna", (vista.datos?.renglones ?? []).map((x) => [x.queda, x.producto?.productoId ?? null]), [["SE_ASIGNA", speed.p.baseId]]);
    if (vista.datos?.confirmacionId) await herramienta("reprocesar_macheo_recepcion", uDep, { recepcion: porElChat, localId: dep.id, confirmacionId: vista.datos.confirmacionId });
    igual("y al aplicar queda con su producto", await vinculadosDe(porElChat), [speed.p.plId]);
    const p = await comoPantalla(uDep, R.recalcular, "POST", "/api/compras-proveedor/recepcion/recalcular", { cuerpo: { pedidoId: porLaPantalla }, contexto: enDep });
    ok("la ruta de la pantalla contesta", p.status === 200 && p.ok === true, json(p).slice(0, 300));
    igual("y abrir el pedido en la pantalla completa lo mismo", await vinculadosDe(porLaPantalla), [speed.p.plId]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A4 · La carga le entrega los cinco vínculos al motor");
  // ═════════════════════════════════════════════════════════════════════════
  const cargar = (localId = dep.id) => cargarDatosDeConciliacion({ grupoId: grupo.id, proveedorId: colombres.id, localId }, c);
  {
    const datos = await cargar();
    const entregados = new Map(datos.codigosProveedor.map((v) => [v.codigoInterno, v.productoBaseId]));
    igual("cada código con su producto", LOS_CINCO.map((x) => entregados.get(x.codigo) ?? null), LOS_CINCO.map((x) => x.p.baseId));
    const enCatalogo = new Map(datos.productos.map((p) => [p.productoBaseId, p.relacionProveedor]));
    igual("los cinco productos participan, y cada uno dice en qué lugar de la ficha está (o en ninguno)",
      LOS_CINCO.map((x) => enCatalogo.get(x.p.baseId)), [1, 2, null, null, null]);
    igual("y no descarta ninguno", datos.diagnostico.vinculosFueraDelUniverso, 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A5 · Lo que sigue SIN vincularse solo");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const deBaja = { codigo: "6100001", papel: "NARANJA DOS LITROS", p: await producto("Fanta 2L", [coca]) };
    const inactivo = { codigo: "6100002", papel: "TONICA LITRO Y MEDIO", p: await producto("Schweppes 1,5L", [coca]) };
    const exclusivo = { codigo: "6100003", papel: "HIELO BOLSA", p: await producto("Hielo del local", [coca], { local: otroLocal }) };
    const ajeno = { codigo: "6100004", papel: "MALTA DE LITRO", p: await producto("Stout 1L", [quilmes]) };
    await agregarCodigo(deBaja.p.baseId, deBaja.codigo);
    await enDosPasos("corregir_codigo_proveedor", uDep, { proveedorId: colombres.id, localId: dep.id, operaciones: [{ tipo: "quitar", productoId: deBaja.p.baseId, codigo: deBaja.codigo }] });
    await agregarCodigo(inactivo.p.baseId, inactivo.codigo);
    await c.productoBase.update({ where: { id: inactivo.p.baseId }, data: { activo: false } });
    // Los dos que se siembran: el del local, que desde el depósito no se ve, y
    // el código que tiene dueño en OTRO proveedor.
    const sembrar = (proveedorId, x) =>
      c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, proveedorId, productoBaseId: x.p.baseId, codigoInterno: x.codigo, activo: true, origenAlta: "VINCULACION_MANUAL" } });
    await sembrar(colombres.id, exclusivo);
    await sembrar(quilmes.id, ajeno);

    const pedidoId = await preparar([deBaja, inactivo, exclusivo, ajeno, quilmes1L]);
    igual("vínculo de baja, producto inactivo, exclusivo de otro local y código de otro proveedor: sin producto; el quinto, sí",
      await vinculadosDe(pedidoId), [null, null, null, null, quilmes1L.p.plId]);
    const ids = new Set((await cargar()).codigosProveedor.map((v) => v.productoBaseId));
    igual("la carga del depósito no entrega ninguno de los cuatro", [deBaja, inactivo, exclusivo, ajeno].map((x) => ids.has(x.p.baseId)), [false, false, false, false]);
    ok("el exclusivo sí se entrega en su local", (await cargar(otroLocal.id)).codigosProveedor.some((v) => v.productoBaseId === exclusivo.p.baseId), "no llegó");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A6 · Los tres lugares ocupados por otros: el cuarto lo reconoce");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const tercero = await proveedorNuevo("Tercero");
    const lleno = { codigo: "6200001", papel: "AGUA MINERAL 2L", p: await producto("Agua 2L", [quilmes, coca, tercero]) };
    await agregarCodigo(lleno.p.baseId, lleno.codigo);
    igual("la factura de Colombres lo vincula sola", await vinculadosDe(await preparar([lleno])), [lleno.p.plId]);
    const ficha = await c.productoBase.findUnique({ where: { id: lleno.p.baseId }, select: { proveedor_id: true, proveedor2_id: true, proveedor3_id: true } });
    igual("y la ficha no cambia", Object.values(ficha), [quilmes.id, coca.id, tercero.id]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Una lista de Colombres con el código de Quilmes 1L");
  // ═════════════════════════════════════════════════════════════════════════
  const precios = async () => {
    const b = await c.productoBase.findUnique({ where: { id: quilmes1L.p.baseId }, select: { precio_costo: true, precio_venta: true } });
    const l = await c.productoLocal.findUnique({ where: { id: quilmes1L.p.plId }, select: { precio_costo: true, precio_venta: true } });
    return [b.precio_costo, b.precio_venta, l.precio_costo, l.precio_venta].map(String);
  };
  const filasDe = (importacionId) =>
    c.importacionListaFila.findMany({
      where: { importacionId }, orderBy: { filaExcel: "asc" },
      select: { codigoCrudo: true, productoBaseId: true, tipoCoincidencia: true, estado: true, costoMaestroPropuesto: true },
    });
  const RENGLONES = [
    { codigo: quilmes1L.codigo, descripcion: quilmes1L.papel, precio: 1100 },
    { codigo: LOS_CINCO[3].codigo, descripcion: LOS_CINCO[3].papel, precio: 1050 },
    { codigo: "9999001", descripcion: "PRODUCTO QUE NADIE COMPRA", precio: 500 },
  ];
  /** Lo que las tres pantallas dicen de la lista, que tiene que ser lo mismo. */
  const loQueDicenLasPantallas = async (id) => {
    const ruta = `/api/proveedores/listas/${id}`;
    const resultado = await comoPantalla(uDep, R.resultado, "GET", `${ruta}/resultado`, { contexto: enDep, id });
    const tapa = await comoPantalla(uDep, R.listas, "GET", `/api/proveedores/listas?proveedorId=${colombres.id}`, { contexto: enDep });
    const detalle = await comoPantalla(uDep, R.lista, "GET", ruta, { contexto: enDep, id });
    const sistema = {};
    for (const s of ["PENDIENTES", "ACTUALIZADOS", "AUSENTES"]) {
      const r = await comoPantalla(uDep, R.sistema, "GET", `${ruta}/sistema?situacion=${s}&todo=1`, { contexto: enDep, id });
      sistema[s] = (r.items ?? []).map((x) => x.id);
    }
    return { resultado, tapa: (tapa.items ?? []).find((x) => x.id === id), detalle, sistema };
  };
  const PARTICIPAN = [quilmes1L.p.baseId, LOS_CINCO[3].p.baseId];

  // ── La del MCP: previsualiza, aplica y se deshace ───────────────────────
  const antes = await precios();
  const LISTA = {
    localId: dep.id, proveedorId: colombres.id, fecha: "2026-12-22",
    renglones: RENGLONES.map((r) => ({ codigoProveedor: r.codigo, descripcion: r.descripcion, precio: r.precio })),
  };
  const previa = await herramienta("procesar_lista_precios", uDep, LISTA);
  ok("la lista del MCP se previsualiza", !previa.error, previa.texto.slice(0, 400));
  const delMcp = await c.importacionListaProveedor.findFirst({ where: { grupoId: grupo.id, proveedorId: colombres.id }, orderBy: { id: "desc" }, select: { id: true } });
  const filasMcp = await filasDe(delMcp.id);
  igual("machea por código a Quilmes 1L y a Sprite, y el que nadie compra queda sin producto",
    filasMcp.map((f) => [f.productoBaseId, f.tipoCoincidencia]), [[quilmes1L.p.baseId, "CODIGO_INTERNO"], [LOS_CINCO[3].p.baseId, "CODIGO_INTERNO"], [null, "NINGUNA"]]);
  {
    const v = await loQueDicenLasPantallas(delMcp.id);
    igual("la revisión muestra las dos tarjetas", (v.resultado.tusProductos?.items ?? []).map((x) => x.id ?? x.productoBaseId).sort((a, b) => a - b), [...PARTICIPAN].sort((a, b) => a - b));
    igual("la tapa cuenta los mismos dos", v.tapa?.paquetes?.tusProductos, 2);
    igual("y el detalle del sistema también", [...v.sistema.PENDIENTES].sort((a, b) => a - b), [...PARTICIPAN].sort((a, b) => a - b));
    igual("el tamaño del universo es el de la carga del motor", v.detalle.resumenSistema?.universo ?? v.detalle.sistema?.universo, (await cargar()).productos.length);
  }

  // ── La de la pantalla: el mismo contenido subido como archivo ───────────
  {
    const wb = XLSX.utils.book_new();
    const aoa = [
      ["Producto", "Descripción", "U.M.", "UxBU", "Precio S/IVA", "Precio C/IVA"],
      ...RENGLONES.map((r) => [r.codigo, r.descripcion, "UN", 1, Math.round((r.precio / 1.21) * 100) / 100, r.precio]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Hoja1");
    const formulario = new FormData();
    formulario.append("archivo", new File([Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))], "colombres.xlsx"), "colombres.xlsx");
    formulario.append("proveedorId", String(colombres.id));
    const r = await comoPantalla(uDep, R.importar, "POST", "/api/proveedores/listas/importar", { formulario, contexto: enDep });
    requerir("la lista de la pantalla se importa", r.ok === true, json(r).slice(0, 400));
    igual("la de la pantalla y la del MCP dan lo mismo, renglón por renglón", await filasDe(r.importacionId), filasMcp);
    const x = await comoPantalla(uDep, R.cancelar, "POST", `/api/proveedores/listas/${r.importacionId}/cancelar`, { cuerpo: {}, contexto: enDep, id: r.importacionId });
    ok("y se cancela sin haber aplicado nada", x.ok === true, json(x).slice(0, 300));
  }

  const aplicarLista = async () => {
    const { hecho } = await enDosPasos("procesar_lista_precios", uDep, LISTA, { aprobados: [quilmes1L.p.baseId] });
    requerir("se aplica", hecho?.aplicado === true, json(hecho).slice(0, 300));
    const importacion = await c.importacionListaFila.findFirst({
      where: { productoBaseId: quilmes1L.p.baseId, aplicada: true, importacion: { proveedorId: colombres.id } },
      orderBy: { aplicadaEn: "desc" }, select: { importacionId: true },
    });
    const despues = await precios();
    igual("el costo cambió, en la ficha y en el depósito", [Number(despues[0]), Number(despues[2])], [1100, 1100]);
    return importacion.importacionId;
  };
  {
    const id = await aplicarLista();
    const previaPantalla = await comoPantalla(uDep, R.revertir, "GET", `/api/proveedores/listas/${id}/revertir`, { contexto: enDep, id });
    igual("la previa de deshacer encuentra al producto", (previaPantalla.items ?? []).map((x) => x.productoBaseId), [quilmes1L.p.baseId]);
    await enDosPasos("deshacer_lista_proveedor", uDep, { lista: id, motivo: "prueba" });
    igual("deshacer devuelve el costo y la venta EXACTOS de antes", await precios(), antes);
  }
  {
    // Y cancelarla después de aplicar, que también deshace.
    const id = await aplicarLista();
    const p = await comoPantalla(uDep, R.revertir, "GET", `/api/proveedores/listas/${id}/revertir`, { contexto: enDep, id });
    const { revierten, ventasQueSeTocan, omitidos } = p.resumen ?? {};
    const x = await comoPantalla(uDep, R.cancelar, "POST", `/api/proveedores/listas/${id}/cancelar`, { cuerpo: { confirmacion: { revierten, ventasQueSeTocan, omitidos } }, contexto: enDep, id });
    ok("cancelar una aplicada la cancela", x.ok === true, json(x).slice(0, 300));
    igual("y devuelve el costo y la venta exactos", await precios(), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · El chequeo de salud: ningún vínculo activo sin usar");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await herramienta("ejecutar_chequeos_salud", uDep, { localId: dep.id, chequeo: "vinculos_que_no_se_usan" });
    ok("el chequeo corre", !r.error, r.texto.slice(0, 300));
    igual("da cero", [r.datos?.estado, r.datos?.totalRegistros, r.datos?.registros], ["OK", 0, []]);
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
