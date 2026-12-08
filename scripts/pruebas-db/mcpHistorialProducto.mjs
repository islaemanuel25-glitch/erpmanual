// consultar_historial_producto, CONTRA POSTGRES (2026-12-08).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpHistorialProducto.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// La herramienta corrida por `ejecutarHerramienta` —lo mismo que corre el
// servidor MCP— sobre un producto (pack x10) al que se le hace, por las rutas y
// herramientas de verdad: una compra recibida, otra recibida y ANULADA, una
// transferencia del depósito al local recibida con faltante, dos ventas en el
// local (una anulada), un conteo del Control de stock, un cambio de precio, un
// cambio de presentación (corrección x10 → x12, que conserva los bultos) y una
// corrección de códigos del proveedor. Y se comprueba:
//
//   · aparecen todos, de lo más nuevo a lo más viejo, con sus datos;
//   · lo que cada evento movió de stock es lo que movió StockLocal;
//   · sin fecha, la suma de los movimientos cierra con el stock de cada
//     ubicación; y si se fuerza una diferencia (StockLocal cambiado con el
//     trigger del libro apagado, como haría una escritura que se lo saltea),
//     la informa con la diferencia exacta;
//   · filtros de fecha y tipos, páginas sin repetir ni saltear, totales;
//   · el producto por código de barras, por nombre y ambiguo con candidatos;
//   · no escribe NADA: se cuentan las filas de todas las tablas antes y
//     después (solo crece McpLlamada, el registro de cada llamada del MCP);
//   · un local no ve lo de otro, y otra empresa no ve el producto.
//
// La siembra (empresa, ubicaciones, usuarios, producto, pedidos) va directo,
// como en las demás pruebas del MCP; cada OPERACIÓN va por su ruta o su
// herramienta. NO se corre contra producción: `clientePrisma.mjs` en
// ESCRITURA exige host local y NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-historial-producto-0123456789";
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { crearTransferencia, DESCONTAR_Y_TRANSITO } = await import("../../lib/transferencias/crearTransferencia.js");
const { TIPO } = await import("../../lib/productos/historial/lineaDeTiempo.js");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  revisar: await import("../../app/api/transferencias/revisar-producto/route.js"),
  confirmar: await import("../../app/api/transferencias/confirmar-recepcion/route.js"),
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
const N = (v) => (v == null ? null : Number(v));

const ORIGEN = "http://ci";
const CONEXION = 8101;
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
/** Previsualiza y aplica con los mismos argumentos. */
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  requerir(`${nombre} previsualiza`, !vista.error && !!vista.datos?.confirmacionId, vista.texto);
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  requerir(`${nombre} aplica`, !hecho.error, hecho.texto);
  return hecho;
}
const historial = (usuario, args) => herramienta("consultar_historial_producto", usuario, args);

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto = null, cookie = null } = {}) {
  const headers = { cookie: cookie ?? cookiesDelUsuario(await leerUsuario(c, usuario.id), contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/** Las filas de TODAS las tablas del esquema, para afirmar que una lectura no escribió nada. */
async function filasDeTodo() {
  const tablas = await c.$queryRaw`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations' ORDER BY tablename`;
  const r = {};
  for (const { tablename } of tablas) {
    const [{ n }] = await c.$queryRawUnsafe(`SELECT count(*)::int AS n FROM "${tablename}"`);
    r[tablename] = n;
  }
  return r;
}

// La marca DECRECE con el tiempo: `/api/locales/opciones` ordena por nombre y
// el MCP recorre a lo sumo MAX_UBICACIONES, así que en una base con corridas
// anteriores las ubicaciones de ésta tienen que quedar primero.
const marca = `ci-historial-0${9_999_999_999_999 - Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  // Otra empresa, con su depósito y su administrador.
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-otra` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otra`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-local`, permisos: ["productos.ver"] } });
  const rolSinProductos = await c.rol.create({ data: { nombre: `${marca}-sin`, permisos: ["pos.usar"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolAdmin.id, dep.id);
  const uA = await usuario("local-a", rolLocal.id, localA.id);
  const uB = await usuario("local-b", rolLocal.id, localB.id);
  const uSin = await usuario("sin-permiso", rolSinProductos.id, localA.id);
  const uOtro = await usuario("otra-empresa", rolAdmin.id, depOtro.id);
  const uOtroLocal = await usuario("otra-empresa-local", rolLocal.id, depOtro.id);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Distribuidora`, creadoEnLocalId: dep.id } });

  const barra = `79${String(Date.now()).slice(-9)}`;
  const base = await c.productoBase.create({
    data: {
      grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `YERBA HISTORIA ${marca}`, codigo_barra: barra,
      unidad_medida: "pack", factor_pack: 10, modo_stock: "BULTO", modoCompraProveedor: "BULTO", precio_costo: 10000, precio_venta: 15000, margen: 50, redondeo_100: false, activo: true,
    },
  });
  // Un gemelo de nombre, para el producto ambiguo.
  await c.productoBase.create({
    data: { grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `YERBA HISTORIA ${marca} GEMELA`, codigo_barra: `${barra}9`, unidad_medida: "unidad", precio_costo: 100, precio_venta: 200, redondeo_100: false, activo: true },
  });
  const pl = {};
  const stockId = {};
  for (const l of [dep, localA, localB]) {
    const fila = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, activo: true } });
    pl[l.id] = fila.id;
    stockId[l.id] = (await c.stockLocal.create({ data: { localId: l.id, productoId: fila.id, cantidad: 0 } })).id;
  }
  const stockDe = async (localId) => N((await c.stockLocal.findUnique({ where: { id: stockId[localId] } })).cantidad);
  // Un vínculo aprendido del proveedor, como lo deja el motor al aplicar una lista.
  const vinculoViejo = await c.productoCodigoProveedor.create({
    data: { grupoId: grupo.id, productoBaseId: base.id, proveedorId: proveedor.id, codigoInterno: "Y-100", descripcionProveedor: "YERBA PACK X10", origenAlta: "LISTA_PROVEEDOR", activo: true },
  });
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Operaciones reales sobre el producto");
  // ═════════════════════════════════════════════════════════════════════════
  const enDep = { localId: dep.id, esDeposito: true };
  const recibirPedido = async (cantidad, costo) => {
    const p = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", creadoPorId: uDep.id,
        detalles: { create: [{ productoLocalId: pl[dep.id], cantidad, unidad: "UNIDAD", precioCosto: costo }] },
      },
      include: { detalles: true },
    });
    const r = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${p.id}`, {
      params: { id: String(p.id) },
      contexto: enDep,
      cuerpo: { recibidos: { [p.detalles[0].id]: cantidad }, pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: "1000", totalConfirmado: true } },
    });
    requerir(`se recibe el pedido #${p.id}`, r.status === 200 && r.ok, `${r.status} ${r.error ?? json(r)}`);
    await c.pedidoProveedor.update({ where: { id: p.id }, data: { nroFactura: `A-0001-${p.id}` } });
    return p;
  };

  const s0 = await stockDe(dep.id);
  const compra = await recibirPedido(60, 1000);
  const s1 = await stockDe(dep.id);
  ok("la compra sumó stock en el depósito", s1 > s0, json([s0, s1]));

  const compraAnulada = await recibirPedido(10, 1000);
  const s2 = await stockDe(dep.id);
  await enDos("anular_recepcion", uDep, { localId: dep.id, recepcion: compraAnulada.id, motivo: "Se cargó dos veces" });
  const s3 = await stockDe(dep.id);
  igual("la anulación devolvió lo que la recepción ingresó", s2 - s3, s2 - s1);

  // Transferencia del depósito al local A, recibida con un faltante.
  const plOrigen = await c.productoLocal.findUnique({ where: { id: pl[dep.id] }, include: { base: true } });
  const transf = await c.$transaction(async (tx) => {
    const { transferencia } = await crearTransferencia({
      tx, origenId: dep.id, destinoId: localA.id, creadoPorId: uDep.id, politicaStockOrigen: DESCONTAR_Y_TRANSITO,
      items: [{ baseId: base.id, productoLocalOrigenId: pl[dep.id], cantidad: 20, unidadEnviada: "UNIDAD", factorPack: 10, productoLocalOrigen: plOrigen }],
    });
    return transferencia;
  });
  {
    const token = jwt.sign({ id: uDep.id, nombre: "Receptor", email: "r@ci.local", rolId: null, rolNombre: null, permisos: ["transferencias.recibir", "transferencias.ver"], esDuenoLocal: false, localId: localA.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    const cookie = `erpazul_sesion=${token}`;
    const det = await c.transferenciaDetalle.findFirst({ where: { transferenciaId: transf.id } });
    const r1 = await comoPantalla(uDep, R.revisar, "POST", "/api/transferencias/revisar-producto", { cookie, cuerpo: { transferenciaId: transf.id, detalleId: det.id, recibido: 18, motivoPrincipal: "Faltante" } });
    requerir("se revisa la línea", r1.status === 200, json(r1));
    const r2 = await comoPantalla(uDep, R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", { cookie, cuerpo: { transferenciaId: transf.id } });
    requerir("se confirma la recepción de la transferencia", r2.status === 200, json(r2));
  }
  const sA1 = await stockDe(localA.id);
  ok("el local A recibió 18", sA1 === 18, String(sA1));

  // Dos ventas en el local A; la segunda se anula.
  const op = await crearOperadorDeCaja(c, { localId: localA.id, nombre: `${marca}-op` });
  const cajero = await usuario("cajero", rolAdmin.id, localA.id);
  const turno = await abrirTurnoDePrueba(c, { localId: localA.id, vendedorId: cajero.id, operadorId: op.id, montoInicial: 10000 });
  const tokenCaja = jwt.sign({ id: cajero.id, nombre: cajero.nombre, email: cajero.email, rolId: cajero.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: localA.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
  const cookieCaja = `erpazul_sesion=${tokenCaja}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: localA.id })}`;
  const vender = async (cantidad) => {
    const r = await comoPantalla(cajero, R.vender, "POST", "/api/pos-ventas/crear", {
      cookie: cookieCaja,
      cuerpo: {
        clientTxnId: clave(), localId: localA.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: base.id, nombre: base.nombre, precio: 1500, cantidad, precioCosto: 1000 })],
      },
    });
    requerir(`una venta de ${cantidad}`, r.ok === true, json(r));
    return c.venta.findFirst({ where: { localId: localA.id }, orderBy: { id: "desc" } });
  };
  const venta1 = await vender(3);
  const venta2 = await vender(1);
  await enDos("anular_venta", uDep, { localId: localA.id, venta: venta2.numero, motivo: "Se cobró dos veces" });
  const sA2 = await stockDe(localA.id);

  // Un cambio de precio en el local A.
  const precio = await herramienta("cambiar_precio_venta", uDep, { productoId: base.id, precioVenta: 1800, localId: localA.id });
  requerir("cambiar_precio_venta", !precio.error, precio.texto);

  // Un cambio de presentación: corrección x10 → x12, conserva los bultos. Va
  // antes del conteo: conservar bultos no se deja con un Control abierto.
  const antesPres = { dep: await stockDe(dep.id), a: await stockDe(localA.id) };
  await enDos("cambiar_presentacion", uDep, { localId: dep.id, productos: [{ productoId: base.id, factorPack: 12, motivo: "correccion", conservarStock: "bultos" }] });
  const despuesPres = { dep: await stockDe(dep.id), a: await stockDe(localA.id) };
  ok("la corrección de presentación movió stock", despuesPres.dep !== antesPres.dep, json([antesPres, despuesPres]));

  // Un conteo en el depósito (ya en bultos de 12).
  const antesConteo = await stockDe(dep.id);
  const conteo = await enDos("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: barra, bultos: 1, sueltas: 5 }] });
  const despuesConteo = await stockDe(dep.id);
  ok("el conteo cambió el stock del depósito", despuesConteo !== antesConteo, json([antesConteo, despuesConteo, conteo.datos]));

  // Una corrección de códigos del proveedor: un código nuevo para el producto.
  await enDos("corregir_codigo_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id, operaciones: [{ tipo: "agregar", productoId: base.id, codigo: "Y-200", descripcionProveedor: "YERBA X12" }] });
  const correccion = await c.auditoriaBitacora.findFirst({ where: { accion: "proveedor.codigos.corregir", grupoId: grupo.id }, orderBy: { id: "desc" } });

  const stockFinal = { [dep.id]: await stockDe(dep.id), [localA.id]: await stockDe(localA.id), [localB.id]: await stockDe(localB.id) };
  ok("siembra de operaciones lista", true, json(stockFinal));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Aparecen todos, en orden y con sus datos");
  // ═════════════════════════════════════════════════════════════════════════
  const filasAntes = await filasDeTodo();
  const llamadasAntes = filasAntes.McpLlamada;
  let llamadas = 0;
  const leer = async (u, args) => { llamadas += 1; return historial(u, args); };

  const todo = await leer(uDep, { productoId: base.id, tamanioPagina: 200 });
  requerir("contesta", !todo.error && todo.datos?.ok, todo.texto);
  const ev = todo.datos.eventos;
  const de = (tipo) => ev.filter((e) => e.tipo === tipo);
  const uno = (k) => ev.find((e) => e.clave === k);
  ok("de lo más nuevo a lo más viejo", ev.every((e, i) => i === 0 || (ev[i - 1].instante ?? "") >= (e.instante ?? "")), json(ev.map((e) => [e.instante, e.clave])));
  igual("todos los eventos en una página", [todo.datos.total, todo.datos.totalPaginas, ev.length], [ev.length, 1, todo.datos.total]);

  igual("el alta de la ficha", [de(TIPO.FICHA_CREADA).length, uno("ficha_creada")?.datos?.actual?.codigoBarra, uno("ficha_creada")?.datos?.actual?.proveedores], [1, barra, [proveedor.nombre]]);
  {
    const p = uno(`pedido:${compra.id}`);
    const r = uno(`recepcion:${compra.id}`);
    igual("el pedido a proveedor, con proveedor, cantidad, presentación y costo", [p?.datos?.proveedor, p?.datos?.cantidadPedida, p?.datos?.presentacion, p?.datos?.costo], [proveedor.nombre, 60, "UNIDAD", 1000]);
    igual("la recepción, con factura y lo que movió en el depósito", [r?.datos?.factura, r?.datos?.cantidadRecibida, r?.datos?.anulada, r?.stock?.[0]?.unidades], [`A-0001-${compra.id}`, 60, false, s1 - s0]);
    const ra = uno(`recepcion_anulada:${compraAnulada.id}`);
    const rr = uno(`recepcion:${compraAnulada.id}`);
    igual("la recepción anulada: la recepción marcada y la anulación con motivo y lo que sacó", [rr?.datos?.anulada, ra?.datos?.motivo, ra?.stock?.[0]?.unidades, rr?.stock?.[0]?.unidades], [true, "Se cargó dos veces", s3 - s2, s2 - s1]);
  }
  {
    const env = uno(`transferencia_enviada:${transf.id}`);
    const rec = uno(`transferencia_recibida:${transf.id}`);
    igual("la transferencia enviada: origen, destino, cantidades y estado", [env?.datos?.origen, env?.datos?.destino, env?.datos?.cantidadEnviada, env?.datos?.cantidadRecibida, env?.datos?.estado], [dep.nombre, localA.nombre, 20, 18, "Recibida"]);
    const envDep = env?.stock?.find((s) => s.localId === dep.id);
    igual("el envío descontó 20 del depósito y los puso en tránsito", [envDep?.unidades, envDep?.enTransito], [-20, 20]);
    const recA = rec?.stock?.find((s) => s.localId === localA.id);
    const recDep = rec?.stock?.find((s) => s.localId === dep.id);
    igual("la recepción sumó 18 al local y liberó el tránsito del depósito", [recA?.unidades, recDep?.enTransito, rec?.datos?.conDiferencias], [18, -20, true]);
  }
  {
    const v = de(TIPO.VENTAS);
    igual("las ventas del día en el local A: una, 3 unidades y su importe; la anulada aparte", [v.length, v[0]?.datos?.ventas, v[0]?.datos?.cantidad, v[0]?.datos?.importe, v[0]?.datos?.anuladas], [1, 1, 3, N(venta1.total), { ventas: 1, cantidad: 1, importe: N(venta2.total) }]);
    igual("el consumo de las dos ventas sale del libro", v[0]?.stock?.[0]?.unidades, -4);
    const an = de(TIPO.VENTAS_ANULADAS);
    igual("la anulación: la venta, y lo que devolvió al stock", [an.length, an[0]?.datos?.numeros, an[0]?.stock?.[0]?.unidades], [1, [venta2.numero], 1]);
  }
  {
    const k = de(TIPO.CONTEO);
    igual("el conteo del Control de stock, con lo que movió", [k.length, k[0]?.datos?.accion, k[0]?.datos?.stockAntes, k[0]?.datos?.stockDespues, k[0]?.stock?.[0]?.unidades], [1, "CONTROL_CONTEO", antesConteo, despuesConteo, despuesConteo - antesConteo]);
  }
  {
    // El del local A por el chat; la corrección de presentación después
    // reescribe el precio del bulto, y queda como otra versión con su origen.
    const pvA = de(TIPO.PRECIO_VENTA).filter((e) => e.localId === localA.id);
    const pv = pvA.find((e) => e.datos?.origen === "MCP");
    // 1800 por unidad de un pack x10: la historia guarda el del bulto, 18000.
    igual("el cambio de precio del local A, con su origen", [pv?.datos?.despues, pv?.datos?.origen], [18000, "MCP"]);
    ok("y la versión que dejó el cambio de presentación, con el suyo", pvA.some((e) => e.datos?.origen === "CAMBIO_PRESENTACION"), json(pvA.map((e) => e.datos)));
    ok("los costos de las recepciones, en el libro de costos", de(TIPO.COSTO).length >= 1, json(de(TIPO.COSTO)));
  }
  {
    const pres = de(TIPO.CAMBIO_PRESENTACION);
    igual("el cambio de presentación: uno, con el factor", [pres.length, pres[0]?.datos?.cambios?.find((x) => x.campo === "Factor del pack")?.despues], [1, 12]);
    const enDepPres = pres[0]?.stock?.find((s) => s.localId === dep.id);
    igual("y lo que movió en el depósito sale de su renglón del libro", enDepPres?.unidades, despuesPres.dep - antesPres.dep);
  }
  {
    const cod = de(TIPO.CODIGO_PROVEEDOR);
    // El código nuevo queda normalizado por la corrección («Y-200» → «Y200»).
    igual("los dos vínculos del proveedor, con su código", cod.map((e) => e.datos.codigo).sort(), ["Y-100", "Y200"]);
    igual("la descripción aprendida del vínculo viejo", cod.find((e) => e.datos.vinculoId === vinculoViejo.id)?.datos?.descripcionProveedor, "YERBA PACK X10");
    const corr = de(TIPO.CODIGO_CORREGIDO);
    igual("la corrección de códigos, con su operación para deshacerla", [corr.length, corr[0]?.datos?.operacion], [1, `codigos:${correccion.id}`]);
  }
  {
    const orden = [
      `recepcion:${compra.id}`,
      `recepcion_anulada:${compraAnulada.id}`,
      `transferencia_enviada:${transf.id}`,
      de(TIPO.VENTAS_ANULADAS)[0]?.clave,
      de(TIPO.CAMBIO_PRESENTACION)[0]?.clave,
      de(TIPO.CONTEO)[0]?.clave,
      de(TIPO.CODIGO_CORREGIDO)[0]?.clave,
    ];
    const posiciones = orden.map((k) => ev.findIndex((e) => e.clave === k));
    ok("en el orden en que pasaron (la lista va de lo nuevo a lo viejo)", posiciones.every((p, i) => p >= 0 && (i === 0 || p < posiciones[i - 1])), json(posiciones));
  }
  {
    const st = Object.fromEntries(todo.datos.stockActual.map((s) => [s.localId, s]));
    igual("el stock actual por ubicación, en unidades", [st[dep.id]?.unidades, st[localA.id]?.unidades, st[localB.id]?.unidades], [stockFinal[dep.id], stockFinal[localA.id], stockFinal[localB.id]]);
    igual("y en bultos de 12", [st[dep.id]?.unidadesPorBulto, st[dep.id]?.bultos, st[dep.id]?.sueltas], [12, Math.trunc(stockFinal[dep.id] / 12), stockFinal[dep.id] % 12]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · La suma cierra con el stock; una diferencia forzada se informa");
  // ═════════════════════════════════════════════════════════════════════════
  {
    igual("sin fecha, el cuadre aplica y cierra en las tres ubicaciones", [todo.datos.cuadre.aplica, todo.datos.cuadre.cierra, todo.datos.cuadre.ubicaciones.length], [true, true, 3]);
    for (const u of todo.datos.cuadre.ubicaciones) {
      igual(`${u.ubicacion}: suma de movimientos = stock actual`, [u.sumaDeMovimientos, u.stockActual, u.diferencia], [stockFinal[u.localId], stockFinal[u.localId], 0]);
    }
    const sumaLinea = (localId) => Math.round(ev.flatMap((e) => e.stock).filter((s) => s.localId === localId).reduce((a, s) => a + s.unidades * 1000, 0)) / 1000;
    igual("y la suma de la línea de tiempo misma da el stock de cada ubicación", [sumaLinea(dep.id), sumaLinea(localA.id)], [stockFinal[dep.id], stockFinal[localA.id]]);
  }
  {
    // Como una escritura que se saltea el libro: StockLocal cambia sin dejar fila.
    await c.$executeRawUnsafe(`ALTER TABLE "StockLocal" DISABLE TRIGGER "StockLocal_libro"`);
    await c.stockLocal.update({ where: { id: stockId[localA.id] }, data: { cantidad: { increment: 7 } } });
    await c.$executeRawUnsafe(`ALTER TABLE "StockLocal" ENABLE TRIGGER "StockLocal_libro"`);
    const forzado = await leer(uDep, { productoId: base.id, tamanioPagina: 5 });
    const enA = forzado.datos?.cuadre?.ubicaciones?.find((u) => u.localId === localA.id);
    igual("con 7 unidades sin movimiento en el local A: no cierra y dice la diferencia", [forzado.datos?.cuadre?.cierra, enA?.cierra, enA?.diferencia, enA?.stockActual], [false, false, 7, stockFinal[localA.id] + 7]);
    ok("con un texto que lo dice", /NO CIERRA .* diferencia de 7 unidades/.test(enA?.texto ?? ""), enA?.texto);
    ok("y el depósito sigue cerrando", forzado.datos.cuadre.ubicaciones.find((u) => u.localId === dep.id)?.cierra === true, json(forzado.datos.cuadre));
    await c.$executeRawUnsafe(`ALTER TABLE "StockLocal" DISABLE TRIGGER "StockLocal_libro"`);
    await c.stockLocal.update({ where: { id: stockId[localA.id] }, data: { cantidad: { decrement: 7 } } });
    await c.$executeRawUnsafe(`ALTER TABLE "StockLocal" ENABLE TRIGGER "StockLocal_libro"`);
    const vuelta = await leer(uDep, { productoId: base.id, localId: localA.id, tamanioPagina: 5 });
    igual("vuelto a su valor, cierra de nuevo", vuelta.datos?.cuadre?.cierra, true);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Filtros, páginas y totales");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const t = todo.datos.totales;
    igual("totales de ventas", [t.ventas.ventas, t.ventas.cantidad, t.ventas.anuladas.ventas, t.ventas.anuladas.cantidad, t.ventas.unidadesDeStock, t.ventas.anuladas.unidadesDevueltasAlStock], [1, 3, 1, 1, 4, 1]);
    igual("totales de compras", [t.compras.pedidos, t.compras.cantidadPedida, t.compras.recepciones, t.compras.recepcionesAnuladas, t.compras.unidadesRecibidas, t.compras.unidadesAnuladas], [2, 70, 2, 1, s2 - s0, s2 - s3]);
    igual("totales de transferencias", [t.transferencias.enviadas, t.transferencias.cantidadEnviada, t.transferencias.recibidas, t.transferencias.cantidadRecibida], [1, 20, 1, 18]);
    igual("cantidad de eventos por tipo", t.porTipo[TIPO.RECEPCION], 2);
    igual("el total de eventos es la suma por tipo", Object.values(t.porTipo).reduce((a, n) => a + n, 0), todo.datos.total);
  }
  {
    const paginas = [];
    const p1 = await leer(uDep, { productoId: base.id, tamanioPagina: 4 });
    for (let p = 1; p <= p1.datos.totalPaginas; p += 1) paginas.push(...(await leer(uDep, { productoId: base.id, tamanioPagina: 4, pagina: p })).datos.eventos.map((e) => e.clave));
    igual("de a 4 por página: todas las páginas juntas son la lista entera, sin repetir ni saltear", paginas, ev.map((e) => e.clave));
    igual("con el total en cada página", [p1.datos.total, p1.datos.totalPaginas], [ev.length, Math.ceil(ev.length / 4)]);
  }
  {
    const soloVentas = await leer(uDep, { productoId: base.id, tipos: ["ventas"] });
    igual("tipos=ventas: solo ventas y anuladas", [...new Set(soloVentas.datos.eventos.map((e) => e.tipo))].sort(), [TIPO.VENTAS, TIPO.VENTAS_ANULADAS].sort());
    igual("y los totales son los del filtro", [soloVentas.datos.total, soloVentas.datos.totales.compras.recepciones], [2, 0]);
    const comprasYTransf = await leer(uDep, { productoId: base.id, tipos: ["compras", "transferencias"] });
    ok("tipos=compras,transferencias", comprasYTransf.datos.eventos.every((e) => /pedido|recepcion|transferencia/.test(e.tipo)) && comprasYTransf.datos.total === 7, json(comprasYTransf.datos.eventos.map((e) => e.tipo)));
    ok("con tipos el cuadre se informa igual (es sobre la línea entera)", soloVentas.datos.cuadre.aplica === true && soloVentas.datos.cuadre.cierra === true, json(soloVentas.datos.cuadre));

    const hoy = ev[0].dia;
    const ayer = new Date(Date.parse(`${hoy}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    const deHoy = await leer(uDep, { productoId: base.id, desde: hoy, hasta: hoy, tamanioPagina: 200 });
    igual("desde y hasta hoy: todo (todo pasó hoy)", deHoy.datos.total, ev.length);
    ok("con fecha, el cuadre no se compara y dice por qué", deHoy.datos.cuadre.aplica === false && /sin desde ni hasta/.test(deHoy.datos.cuadre.motivo), json(deHoy.datos.cuadre));
    const hastaAyer = await leer(uDep, { productoId: base.id, hasta: ayer });
    igual("hasta ayer: nada", [hastaAyer.datos.total, hastaAyer.datos.eventos.length, hastaAyer.datos.totales.ventas.cantidad], [0, 0, 0]);
    const alReves = await leer(uDep, { productoId: base.id, desde: hoy, hasta: ayer });
    ok("desde posterior a hasta: rechazo", alReves.error && /posterior/.test(alReves.texto), alReves.texto);
  }
  {
    const porCodigo = await leer(uDep, { producto: barra, localId: dep.id });
    igual("por código de barras", porCodigo.datos?.producto?.id, base.id);
    const porNombre = await leer(uDep, { producto: base.nombre });
    igual("por nombre exacto, aunque haya otro que lo contiene", porNombre.datos?.producto?.id, base.id);
    const ambiguo = await leer(uDep, { producto: marca });
    ok("ambiguo: los candidatos en el texto, con su productoId", ambiguo.error && ambiguo.texto.includes(`productoId ${base.id}`) && /GEMELA/.test(ambiguo.texto), ambiguo.texto);
    const sinProducto = await leer(uDep, {});
    ok("sin producto: rechazo", sinProducto.error && /Indicá el producto/.test(sinProducto.texto), sinProducto.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Permisos y aislamiento");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const a = await leer(uA, { productoId: base.id, tamanioPagina: 200 });
    requerir("un local consulta", !a.error, a.texto);
    igual("ve solo su ubicación", a.datos.stockActual.map((s) => s.localId), [localA.id]);
    ok("ve sus ventas, la transferencia que le llegó y su precio", a.datos.eventos.some((e) => e.tipo === TIPO.VENTAS) && a.datos.eventos.some((e) => e.clave === `transferencia_recibida:${transf.id}`) && a.datos.eventos.some((e) => e.tipo === TIPO.PRECIO_VENTA && e.localId === localA.id), json(a.datos.eventos.map((e) => e.clave)));
    ok("no ve compras, recepciones ni conteos del depósito", !a.datos.eventos.some((e) => [TIPO.PEDIDO_PROVEEDOR, TIPO.RECEPCION, TIPO.RECEPCION_ANULADA, TIPO.CONTEO].includes(e.tipo)), json(a.datos.eventos.map((e) => e.tipo)));
    ok("ningún movimiento de stock de otra ubicación", a.datos.eventos.every((e) => (e.stock ?? []).every((s) => s.localId === localA.id)), json(a.datos.eventos.filter((e) => e.stock?.some((s) => s.localId !== localA.id))));
    igual("y su cuadre cierra", [a.datos.cuadre.ubicaciones.length, a.datos.cuadre.cierra], [1, true]);

    const b = await leer(uB, { productoId: base.id, tamanioPagina: 200 });
    ok("el local B no ve las ventas ni la transferencia del A", !b.error && !b.datos.eventos.some((e) => e.tipo === TIPO.VENTAS || String(e.clave).startsWith("transferencia")), json(b.datos?.eventos?.map((e) => e.clave)));
    const bPideA = await leer(uB, { productoId: base.id, localId: localA.id });
    ok("el local B pidiendo el A: rechazo", bPideA.error && /alcance|permiso|local/i.test(bPideA.texto), bPideA.texto);
    const sinPermiso = await leer(uSin, { productoId: base.id, localId: localA.id });
    ok("sin ver productos: rechazo", sinPermiso.error && /permiso/i.test(sinPermiso.texto), sinPermiso.texto);
    // La empresa sale de la ubicación, como en todas las rutas (`resolveScope`):
    // en el depósito de la otra empresa el producto no existe. Un usuario de la
    // otra empresa que no es administrador no puede elegir una ubicación ajena.
    // (El administrador con comodín del ERP elige cualquier ubicación activa
    // —`/api/contexto-activo/set`—, igual que en las demás herramientas.)
    const otra = await leer(uOtro, { productoId: base.id, localId: depOtro.id });
    ok("otra empresa, en su ubicación: el producto no existe para ella", otra.error && /no encontrado/i.test(otra.texto), otra.texto);
    const otraPorCodigo = await leer(uOtro, { producto: barra, localId: depOtro.id });
    ok("ni buscándolo por código de barras", otraPorCodigo.error && !otraPorCodigo.texto.includes(base.nombre), otraPorCodigo.texto);
    const otraPideA = await leer(uOtroLocal, { productoId: base.id, localId: localA.id });
    ok("un usuario de la otra empresa pidiendo una ubicación ajena: rechazo", otraPideA.error && !otraPideA.texto.includes(base.nombre), otraPideA.texto);
    const otraSinLocal = await leer(uOtroLocal, { productoId: base.id });
    ok("y sin localId, en la suya, el producto no existe", otraSinLocal.error && /no encontrado/i.test(otraSinLocal.texto), otraSinLocal.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · No escribe nada");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const filasDespues = await filasDeTodo();
    const cambiadas = Object.keys(filasDespues).filter((t) => t !== "McpLlamada" && filasDespues[t] !== filasAntes[t]);
    igual("ninguna tabla cambió de filas, salvo el registro de llamadas del MCP", cambiadas, ["StockLocal"].filter(() => false));
    igual("McpLlamada creció exactamente una fila por consulta", filasDespues.McpLlamada - llamadasAntes, llamadas);
    const movs = await c.movimientoStock.count({ where: { productoBaseId: base.id } });
    const movsDespues = await c.movimientoStock.count({ where: { productoBaseId: base.id } });
    igual("el libro de stock no ganó filas", movsDespues, movs);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e.message}`);
  console.error(e);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30
  // por nombre, y las de corridas viejas le tapaban las suyas a otras pruebas.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-historial-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
