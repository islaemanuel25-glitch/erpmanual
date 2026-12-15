// UN PRODUCTO POR KILO, DEL DEPÓSITO AL LOCAL Y A LA CAJA, CONTRA POSTGRES
// (2026-12-15).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/porKiloTransferenciaYPos.mjs
//
// Nació de la Mozzarella Paladini (3749): creada por kilo con compra por bulto,
// la recepción no le aceptaba 14,13 kg. `crear_producto` arma la ficha como el
// formulario, con la configuración que pide quien la crea: acá, la que
// funciona para una barra (compra por pieza con peso de referencia, guarda y
// vende por peso, pide y envía por unidad, sin factor).
// Esta prueba recorre el tramo que sigue a la recepción con decimales:
//
//   · crear_producto kg por pieza con peso → esa ficha;
//   · stock de 14,13 kg en el depósito;
//   · el local pide (armar_pedido_deposito + solicitar con PIN), el depósito
//     prepara 2,35 kg (preparar_pedido_deposito, corregir con peso) y envía;
//   · el local recibe 2,35 kg por las rutas de la pantalla;
//   · el POS del local vende 0,75 kg.
//
// La siembra va directo (grupo, locales, usuarios, operador, proveedor); cada
// OPERACIÓN va por su herramienta o por la ruta de la pantalla. NO se corre
// contra producción: `clientePrisma.mjs` en ESCRITURA exige host local y
// NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-por-kilo-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");
const R = {
  ajustar: await import("../../app/api/stock_locales/ajustar/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  enviar: await import("../../app/api/pos-transferencias/enviar/route.js"),
  guardar: await import("../../app/api/transferencias/guardar-recepcion/route.js"),
  revisar: await import("../../app/api/transferencias/revisar-producto/route.js"),
  confirmar: await import("../../app/api/transferencias/confirmar-recepcion/route.js"),
  venta: await import("../../app/api/pos-ventas/crear/route.js"),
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
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
/** Kilos comparados en milésimas enteras, como el resto del repo. */
const igualKg = (t, o, e) => ok(t, Math.round(Number(o) * 1000) === Math.round(Number(e) * 1000), `esperado ${e}, obtenido ${o}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8315;
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));

/** Como un cliente MCP: valida con el esquema publicado y previsualiza las de dos pasos. */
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
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto, extraCookie } = {}) {
  const u = await leerUsuario(c, usuario.id);
  let cookie = cookiesDelUsuario(u, contexto);
  if (extraCookie) cookie = `${cookie}; ${extraCookie}`;
  const headers = { cookie };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-porkilo-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-local` } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  // El local: "*" no alcanza para solicitar un pedido teniendo local —la ruta
  // pide el permiso escrito (`pos-transferencias/solicitar`)—, así que va con
  // los dos, como un encargado con todo.
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-local`, permisos: ["*", "pedidos.solicitar"] } });
  const usuario = (nombre, localId, rolId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", dep.id, rolAdmin.id);
  const uLocal = await usuario("local", local.id, rolLocal.id);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Progreso`, creadoEnLocalId: dep.id } });
  const operador = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-cajera` });
  const pin = `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: operador.id, nombre: operador.nombre, localId: local.id })}`;
  const enDep = { localId: dep.id, esDeposito: true };
  const enLocal = { localId: local.id, esDeposito: false };
  ok("grupo, depósito, local, usuarios, proveedor y operador", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · crear_producto por kilo");
  // ═════════════════════════════════════════════════════════════════════════
  const alta = await herramienta("crear_producto", uDep, {
    nombre: `Mozzarella prueba ${marca}`,
    unidadMedida: "kg",
    // "Por pieza / barra", como lo elige quien la crea en el formulario: el
    // chat ya no lo decide por su cuenta (2026-12-15).
    modoCompraProveedor: "UNIDAD",
    pesoReferenciaKg: 4.3,
    precioCosto: 8600,
    margen: 40,
    proveedorId: proveedor.id,
    localId: dep.id,
  });
  requerir("se crea", !alta.error && alta.datos?.ok === true, alta.texto);
  const baseId = Number(alta.datos.producto?.id ?? alta.datos.producto?.baseId);
  requerir("con su id", Number.isInteger(baseId) && baseId > 0, json(alta.datos.producto));
  const ficha = await c.productoBase.findUnique({ where: { id: baseId } });
  igual(
    "la ficha por pieza con peso, como la pidió quien la crea",
    {
      unidad_medida: ficha.unidad_medida, factor_pack: ficha.factor_pack, modoCompraProveedor: ficha.modoCompraProveedor,
      pesoReferenciaKg: n(ficha.pesoReferenciaKg), pesoEsFijo: ficha.pesoEsFijo, modoVentaDeposito: ficha.modoVentaDeposito,
      modo_stock: ficha.modo_stock, modo_pedido: ficha.modo_pedido, modo_envio: ficha.modo_envio,
    },
    {
      unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3, pesoEsFijo: false,
      modoVentaDeposito: "PESO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD",
    }
  );
  igual("el costo de la ficha no se tocó", n(ficha.precio_costo), 8600);
  const ubicaciones = await c.productoLocal.findMany({ where: { baseId }, select: { id: true, localId: true } });
  console.log(`  · crear_producto dejó el producto en: ${json(ubicaciones.map((u) => u.localId))} (depósito ${dep.id}, local ${local.id})`);
  const plDep = ubicaciones.find((u) => u.localId === dep.id)?.id;
  requerir("existe en el depósito", !!plDep, json(ubicaciones));
  const plLocalAlCrear = ubicaciones.find((u) => u.localId === local.id)?.id ?? null;
  ok("crear_producto lo deja también en el local", !!plLocalAlCrear, "no lo crea en el local: se informa");

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2b · 14,13 kg en el depósito, por la ruta de ajuste");
  // ═════════════════════════════════════════════════════════════════════════
  const stockDe = async (localId, productoId) => {
    const s = productoId ? await c.stockLocal.findFirst({ where: { localId, productoId } }) : null;
    return { cantidad: n(s?.cantidad ?? 0), enTransito: n(s?.enTransito ?? 0) };
  };
  const antesAjuste = await stockDe(dep.id, plDep);
  const ajuste = await comoPantalla(uDep, R.ajustar, "POST", "/api/stock_locales/ajustar", {
    cuerpo: { modo: "ajuste", localId: dep.id, productoLocalId: plDep, tipo: "sumar", cantidad: 14.13, motivoPrincipal: MOTIVO_DIFERENCIA.SOBRANTE },
    contexto: enDep,
  });
  let ajustoPorRuta = ajuste.status === 200 && ajuste.ok !== false;
  let stockDep = await stockDe(dep.id, plDep);
  if (!ajustoPorRuta || Math.round(stockDep.cantidad * 1000) !== 14130) {
    console.log(`  · el ajuste por la ruta no dejó 14,13 (status ${ajuste.status}: ${json(ajuste).slice(0, 400)}; stock ${stockDep.cantidad}, antes ${antesAjuste.cantidad})`);
    ajustoPorRuta = false;
  }
  ok("la ruta de ajuste deja 14,13 kg", ajustoPorRuta, `status ${ajuste.status} ${ajuste.error ?? ""}`);
  if (!ajustoPorRuta) {
    // SEMBRADO (se informa): la recepción de 14,13 kg la cubre otra prueba.
    await c.stockLocal.upsert({
      where: { localId_productoId: { localId: dep.id, productoId: plDep } },
      update: { cantidad: 14.13 },
      create: { localId: dep.id, productoId: plDep, cantidad: 14.13 },
    });
    stockDep = await stockDe(dep.id, plDep);
  }
  igualKg("el depósito tiene 14,13 kg", stockDep.cantidad, 14.13);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · El local pide, el depósito prepara 2,35 kg y envía");
  // ═════════════════════════════════════════════════════════════════════════
  const nombreProducto = `Mozzarella prueba ${marca}`;
  let armado = await herramienta("armar_pedido_deposito", uLocal, { localId: local.id, renglones: [{ texto: nombreProducto, cantidad: 2.35 }] });
  console.log(`  · armar_pedido_deposito con 2,35: ${armado.error ? "rechazado" : "aceptado"} — ${armado.texto.slice(0, 300)}`);
  const cargoAlgo = (r) => !r.error && (r.datos?.renglones ?? []).some((x) => x.estado !== "pendiente");
  ok("armar_pedido_deposito no carga 2,35 (pide enteros: se pide 1 y el peso se corrige al preparar)", !cargoAlgo(armado), armado.texto.slice(0, 200));
  if (!cargoAlgo(armado)) {
    armado = await herramienta("armar_pedido_deposito", uLocal, { localId: local.id, renglones: [{ texto: nombreProducto, cantidad: 1 }] });
  }
  requerir("el local arma su pedido", !armado.error && armado.datos?.ok !== false, armado.texto);
  const pos = await c.posTransferencia.findFirst({ where: { origenId: dep.id, destinoId: local.id }, orderBy: { id: "desc" }, include: { detalles: true } });
  requerir("queda un pedido del local al depósito", !!pos, "no hay posTransferencia");
  console.log(`  · pedido #${pos.id} ${pos.estado}: ${json(pos.detalles.map((d) => ({ productoId: d.productoId, sugerido: n(d.sugerido) })))}`);
  const sol = await comoPantalla(uLocal, R.solicitar, "POST", "/api/pos-transferencias/solicitar", { cuerpo: { posId: pos.id }, contexto: enLocal, extraCookie: pin });
  requerir("el local lo envía al depósito (solicitar, con PIN)", sol.status === 200 && sol.ok === true, json(sol));

  const prep = await herramienta("preparar_pedido_deposito", uDep, { pedido: pos.id, renglones: [{ texto: nombreProducto, accion: "corregir", peso: 2.35 }] });
  requerir("el depósito prepara 2,35 kg", !prep.error && prep.datos?.ok !== false, prep.texto);
  console.log(`  · preparar: ${json(prep.datos?.acciones ?? prep.datos).slice(0, 400)}`);
  const env = await comoPantalla(uDep, R.enviar, "POST", "/api/pos-transferencias/enviar", { cuerpo: { posId: pos.id }, contexto: enDep });
  requerir("el depósito envía al local", env.status === 200 && env.ok !== false, json(env));

  stockDep = await stockDe(dep.id, plDep);
  igualKg("el depósito queda en 14,13 − 2,35 = 11,78 kg", stockDep.cantidad, 11.78);
  const transfFila = await c.transferencia.findFirst({ where: { origenId: dep.id, destinoId: local.id }, orderBy: { id: "desc" }, include: { detalle: { orderBy: { id: "asc" } } } });
  const transf = transfFila ? { ...transfFila, detalles: transfFila.detalle } : null;
  requerir("se creó la transferencia", !!transf, "no hay transferencia");
  igual("con un renglón", transf.detalles.length, 1);
  igualKg("de 2,35 kg", transf.detalles[0]?.cantidad, 2.35);
  const movsDep = await c.movimientoStock.findMany({ where: { localId: dep.id, productoLocalId: plDep }, orderBy: { id: "asc" }, select: { origen: true, cantidadAnterior: true, cantidadPosterior: true, origenRef: true } });
  console.log(`  · movimientos del depósito: ${json(movsDep.map((m) => [m.origen, n(m.cantidadAnterior), n(m.cantidadPosterior), m.origenRef]))}`);
  const ultimoDep = movsDep.at(-1);
  ok("el último movimiento del depósito es la transferencia, 14,13 → 11,78", /TRANSFER/i.test(String(ultimoDep?.origen)) && Math.round(n(ultimoDep?.cantidadAnterior) * 1000) === 14130 && Math.round(n(ultimoDep?.cantidadPosterior) * 1000) === 11780, json(ultimoDep));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · El local recibe 2,35 kg");
  // ═════════════════════════════════════════════════════════════════════════
  const plLocal = (await c.productoLocal.findFirst({ where: { baseId, localId: local.id }, select: { id: true } }))?.id;
  requerir("el producto existe en el local", !!plLocal, "no hay productoLocal en el local");
  const antesLocal = await stockDe(local.id, plLocal);
  console.log(`  · stock del local antes de recibir: ${json(antesLocal)}`);
  const det = transf.detalles[0];
  const g = await comoPantalla(uLocal, R.guardar, "POST", "/api/transferencias/guardar-recepcion", {
    cuerpo: { transferenciaId: transf.id, items: [{ id: det.id, recibido: 2.35 }] },
    contexto: enLocal, extraCookie: pin,
  });
  ok("se guarda la recepción con 2,35", g.status === 200 && g.ok === true, json(g));
  const rv = await comoPantalla(uLocal, R.revisar, "POST", "/api/transferencias/revisar-producto", {
    cuerpo: { transferenciaId: transf.id, detalleId: det.id, recibido: 2.35, motivoPrincipal: null },
    contexto: enLocal, extraCookie: pin,
  });
  ok("se revisa el producto con 2,35", rv.status === 200 && rv.ok === true, json(rv));
  const cf = await comoPantalla(uLocal, R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", {
    cuerpo: { transferenciaId: transf.id },
    contexto: enLocal, extraCookie: pin,
  });
  ok("se confirma la recepción", cf.status === 200 && cf.ok === true, json(cf));
  const despuesLocal = await stockDe(local.id, plLocal);
  igualKg("el local suma 2,35 kg", despuesLocal.cantidad - antesLocal.cantidad, 2.35);
  const detFinal = await c.transferenciaDetalle.findUnique({ where: { id: det.id } });
  igualKg("el recibido quedó en 2,35 (decimales aceptados)", detFinal.recibido, 2.35);
  const cab = await c.transferencia.findUnique({ where: { id: transf.id } });
  igual("la transferencia queda recibida sin diferencias", [cab.estado, cab.tieneDiferencias], ["Recibida", false]);
  stockDep = await stockDe(dep.id, plDep);
  igualKg("el tránsito del depósito vuelve a 0", stockDep.enTransito, 0);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · El POS del local vende 0,75 kg");
  // ═════════════════════════════════════════════════════════════════════════
  const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: uLocal.id, operadorId: operador.id });
  const plLocalFila = await c.productoLocal.findUnique({ where: { id: plLocal }, select: { precio_venta: true, precio_costo: true } });
  const precioKg = n(plLocalFila.precio_venta) ?? n(ficha.precio_venta);
  const total = Math.round(precioKg * 0.75 * 100) / 100;
  const venta = await comoPantalla(uLocal, R.venta, "POST", "/api/pos-ventas/crear", {
    cuerpo: {
      clientTxnId: `${marca}-venta-1`, localId: local.id, turnoId: turno.id, formaPago: "efectivo", totalPantalla: total,
      pagos: [{ medio: "EFECTIVO", monto: total }],
      items: [{ productoBaseId: baseId, nombre: nombreProducto, precio: precioKg, cantidad: 0.75, precioCosto: n(plLocalFila.precio_costo) ?? 8600, esServicio: false }],
    },
    contexto: enLocal, extraCookie: pin,
  });
  ok("la venta de 0,75 kg se registra", venta.status === 200 && venta.ok === true, json(venta));
  const trasVenta = await stockDe(local.id, plLocal);
  igualKg("el stock del local baja 0,75 kg", despuesLocal.cantidad - trasVenta.cantidad, 0.75);
  const ultimoLocal = await c.movimientoStock.findFirst({ where: { localId: local.id, productoBaseId: baseId }, orderBy: { id: "desc" } });
  igual("el movimiento es VENTA y nombra la venta", [ultimoLocal?.origen, ultimoLocal?.origenRef], ["VENTA", String(venta.ventaId)]);
  const renglon = venta.ventaId ? await c.ventaDetalle.findFirst({ where: { ventaId: venta.ventaId } }).catch(() => null) : null;
  if (renglon) igualKg("el renglón de la venta guarda 0,75", renglon.cantidad, 0.75);

  console.log(`\n  · stock final: depósito ${stockDep.cantidad} kg, local ${trasVenta.cantidad} kg`);
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e.message}`);
  console.log(`  ✗ excepción: ${e.stack}`);
} finally {
  console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
  for (const f of fallas) console.log(`  - ${f}`);
  await c.$disconnect();
  process.exit(fallas.length ? 1 : 0);
}
