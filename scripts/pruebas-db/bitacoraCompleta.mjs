// PRUEBAS DE BASE DE LA BITÁCORA COMPLETA (tanda 3 del relevamiento sobre 76987ee).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/bitacoraCompleta.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Por cada operación que antes no dejaba rastro, corrida por su RUTA REAL con
// sesiones firmadas como las del login:
//
//   · deja UNA fila en la Bitácora con quién (usuario y operador), la
//     ubicación, el origen y el antes/después;
//   · una que falla no deja fila;
//   · no se duplica: lo que el interceptor ya contaba (el pedido anulado) o
//     lo que ya registraba otra ruta (confirmar una recepción) no aparece dos
//     veces;
//   · corrida como la corre el MCP (`conAuditoriaPropia` con origen "MCP"),
//     la fila dice MCP; corrida como la pantalla, no dice nada.
//
// Dividir un renglón (punto 7) y el masivo de precios desde el chat se
// prueban en `scripts/mcp/probarMcpContraBase.mjs`, que ya arma esos casos de
// punta a punta por el MCP; acá va el masivo por la pantalla.
//
// La siembra —grupo, ubicaciones, cuentas, productos, stock, la caja, el
// pedido BORRADOR y el remito enviado— va directo, como en
// `frenosDeReversion.mjs`; cada OPERACIÓN va por su ruta.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-bitacora-completa-0123456789abcdef";
const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { DENOMINACIONES } = await import("../../lib/caja/conteoBilletes.js");
const { NOMBRE_CENTINELA } = await import("../../lib/compras-proveedor/comprobante/almacenImagenes.js");
const { VARIABLE_RUTA } = await import("../../lib/compras-proveedor/comprobante/almacenDisco.js");
const { crearProductoVendible, abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");

const R = {
  vender: await import("../../app/api/pos-ventas/crear/route.js"),
  anularVenta: await import("../../app/api/pos-ventas/venta/[id]/anular/route.js"),
  corregir: await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js"),
  mover: await import("../../app/api/pos-ventas/caja-movimientos/crear/route.js"),
  retiroIniciar: await import("../../app/api/pos-ventas/retiros/iniciar/route.js"),
  retiroConfirmar: await import("../../app/api/pos-ventas/retiros/[token]/confirmar/route.js"),
  anularPedido: await import("../../app/api/compras-proveedor/anular/[id]/route.js"),
  quitarDelPedido: await import("../../app/api/compras-proveedor/eliminar-item/[id]/route.js"),
  subir: await import("../../app/api/compras-proveedor/comprobantes/subir/route.js"),
  borrarComprobante: await import("../../app/api/compras-proveedor/comprobantes/borrar/[id]/route.js"),
  setCantidad: await import("../../app/api/pedidos/set-cantidad/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  cancelarPedido: await import("../../app/api/pos-transferencias/cancelar/route.js"),
  editarLinea: await import("../../app/api/pos-transferencias/detalle/editar/route.js"),
  lineaRecepcion: await import("../../app/api/transferencias/linea-recepcion/route.js"),
  guardar: await import("../../app/api/transferencias/guardar-recepcion/route.js"),
  revisar: await import("../../app/api/transferencias/revisar-producto/route.js"),
  confirmarRecepcion: await import("../../app/api/transferencias/confirmar-recepcion/route.js"),
  abrirControl: await import("../../app/api/stock_locales/control/abrir/route.js"),
  conteos: await import("../../app/api/stock_locales/control/conteos/route.js"),
  aplicarPrecios: await import("../../app/api/productos/precios/apply/route.js"),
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

const B = "http://ci/api";
/** La ruta como la pide la pantalla: `metodo`, cookie y cuerpo JSON (o un form). */
async function pedir(ruta, metodo, url, cookie, { cuerpo, form, params } = {}) {
  const headers = { cookie };
  if (!form) headers["content-type"] = "application/json";
  const req = new Request(url, {
    method: metodo,
    headers,
    ...(metodo === "GET" ? {} : { body: form ?? JSON.stringify(cuerpo ?? {}) }),
  });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  const r = await ruta[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}
/**
 * Corre la ruta con un contexto de auditoría propio —con `origen` si lo corre
 * el MCP— y escribe el flush a mano: en un script no hay `after()`. Es el
 * patrón de `scripts/mcp/probarMcpContraBase.mjs`.
 */
async function auditado(fn, origen = null) {
  let r;
  await conAuditoriaPropia(async () => {
    r = await fn();
    await flushAuditoria(c, getStore());
  }, { origen });
  return r;
}
const MCP = "MCP";

/** Las filas de una acción sobre una entidad. */
const filas = (accion, entidadId) =>
  c.auditoriaBitacora.findMany({ where: { accion, entidadId: String(entidadId) }, orderBy: { id: "asc" } });
const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);
const campo = (fila, label) => campos(fila).find((x) => x.label === label || (label instanceof RegExp && label.test(x.label)));

/** Un desglose de billetes que suma exactamente `monto` (múltiplo de 100). */
function desgloseDe(monto) {
  const d = {};
  let resto = monto;
  for (const { valor } of DENOMINACIONES) {
    const n = Math.floor(resto / valor);
    if (n > 0) { d[valor] = n; resto -= n * valor; }
  }
  if (resto !== 0) throw new Error(`desgloseDe: ${monto} no es múltiplo de 100`);
  return d;
}

const marca = `ci-bitacora-${Date.now()}`;
let nClave = 0;
const clave = () => `${marca}-${(nClave += 1)}`;
let almacen = null;

const firmar = (u, localId, { esDeposito = false, esDuenoLocal = false } = {}) =>
  jwt.sign(
    // "*" y además los que alguna ruta mira por su nombre (`pedidos.solicitar`).
    { id: u.id, nombre: u.nombre, email: u.email, rolId: u.rolId, rolNombre: null, permisos: ["*", "pedidos.solicitar", "pedidos.editar", "pos_transferencias.enviar"], esDuenoLocal, localId, esDeposito },
    process.env.AUTH_SECRET,
    { expiresIn: "1h" }
  );
const conPin = (sesion, op, localId) =>
  `erpazul_sesion=${sesion}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId })}`;

try {
  // ── Siembra ───────────────────────────────────────────────────────────────
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-mini`, tipo: "local" } });
  const deposito = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
  for (const l of [local, deposito]) await c.configuracionLocal.create({ data: { localId: l.id } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const cuentaLocal = await c.usuario.create({
    data: { nombre: `${marca}-cuenta-mini`, email: `${marca}-mini@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
  });
  const cuentaDepo = await c.usuario.create({
    data: { nombre: `${marca}-cuenta-depo`, email: `${marca}-depo@ci.local`, passwordHash: "x", rolId: rol.id, localId: deposito.id },
  });
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(cuentaLocal.id);
  const operadora = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-Caro` });
  const sesionLocal = firmar(cuentaLocal, local.id);
  const sLocal = `erpazul_sesion=${sesionLocal}`;
  const sPin = conPin(sesionLocal, operadora, local.id);
  const sDepo = `erpazul_sesion=${firmar(cuentaDepo, deposito.id, { esDeposito: true })}`;
  const sDueno = `erpazul_sesion=${firmar(cuentaLocal, local.id, { esDuenoLocal: true })}`;
  const sDuenoPin = conPin(firmar(cuentaLocal, local.id, { esDuenoLocal: true }), operadora, local.id);

  const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: cuentaLocal.id, operadorId: operadora.id, montoInicial: 50000 });
  const prod = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: `${marca}-yerba`, precioVenta: 1000, precioCosto: 600, stock: 1000 });

  /** El usuario, el operador, la ubicación y el origen de una fila. */
  const quien = (f) => [f?.usuarioId ?? null, f?.operadorId ?? null, f?.localId ?? null, f?.origen ?? null];

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Ventas: anular y corrección completa");
  // ═════════════════════════════════════════════════════════════════════════
  const vender = async (cantidad) => {
    const r = await pedir(R.vender, "POST", `${B}/pos-ventas/crear`, sPin, {
      cuerpo: {
        clientTxnId: clave(), localId: local.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo",
        esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: prod.baseId, nombre: "Yerba", precio: 1000, cantidad, precioCosto: 600 })],
      },
    });
    requerir(`vende ${cantidad} por $${cantidad * 1000}`, r.ok === true, `${r.status} ${r.error ?? ""}`);
    return r.ventaId ?? r.venta?.id;
  };
  const anularVenta = async (ventaId, origen = null) => {
    const v = await c.venta.findUnique({ where: { id: ventaId }, select: { version: true } });
    return auditado(() => pedir(R.anularVenta, "POST", `${B}/pos-ventas/venta/${ventaId}/anular`, sPin, {
      cuerpo: { motivo: "se cobró dos veces", version: v.version }, params: { id: String(ventaId) },
    }), origen);
  };
  {
    const ventaId = await vender(3);
    const a = await anularVenta(ventaId, MCP);
    igual("anular contesta ok", [a.status, a.ok], [200, true]);
    const fs1 = await filas("venta.anular", ventaId);
    igual("deja UNA fila venta.anular", fs1.length, 1);
    igual("con quién, la operadora, el local y origen MCP", quien(fs1[0]), [cuentaLocal.id, operadora.id, local.id, MCP]);
    igual("el estado pasa de Vigente a Anulada", [campo(fs1[0], "Estado")?.antes, campo(fs1[0], "Estado")?.despues], ["Vigente", "Anulada"]);
    igual("el motivo", campo(fs1[0], "Motivo")?.despues, "se cobró dos veces");
    igual("el importe, de 3000 a 0", [Number(campo(fs1[0], "Importe")?.antes), Number(campo(fs1[0], "Importe")?.despues)], [3000, 0]);
    igual("y el pago que se devolvió", [campo(fs1[0], "Pago efectivo")?.antes, campo(fs1[0], "Pago efectivo")?.despues], ["3000", "0"]);
    igual("el turno donde impactó", campo(fs1[0], "Turno")?.despues, `Caja #${turno.id}`);
    ok("y lo necesario para deshacerla: el id de la corrección", (fs1[0].cambios ?? []).some((x) => Number(x.correccionId) > 0), json(fs1[0].cambios));
    const otra = await anularVenta(ventaId);
    ok("anular una ya anulada falla", otra.ok !== true, json(otra));
    igual("y no deja otra fila", (await filas("venta.anular", ventaId)).length, 1);
  }
  {
    const ventaId = await vender(2);
    const v = await c.venta.findUnique({ where: { id: ventaId }, select: { version: true } });
    const corr = await auditado(() => pedir(R.corregir, "POST", `${B}/pos-ventas/venta/${ventaId}/corregir`, sPin, {
      cuerpo: {
        motivo: "llevó una sola", idempotencyKey: clave(), version: v.version,
        lineas: [{ productoBaseId: prod.baseId, cantidad: 1, precio: 1000 }],
        pagos: [{ medio: "EFECTIVO", monto: 1000 }],
      },
      params: { id: String(ventaId) },
    }));
    igual("la corrección completa contesta ok", [corr.status, corr.ok !== false], [200, true]);
    const fc = await filas("venta.corregir_completa", ventaId);
    igual("deja UNA fila venta.corregir_completa", fc.length, 1);
    igual("con quién, la operadora, el local y sin origen (pantalla)", quien(fc[0]), [cuentaLocal.id, operadora.id, local.id, null]);
    // El motor de la corrección compara renglón por renglón: el del ticket
    // ("Yerba", 2 × 1000) se va y entra el nuevo (1 × 1000). La fila cuenta
    // exactamente eso.
    const productos = campos(fc[0]).filter((x) => /^Producto /.test(x.label)).map((x) => [x.antes, x.despues]);
    igual("los productos, antes y después", productos.sort(), [["2 × 1000", null], [null, "1 × 1000"]].sort());
    const pago = campo(fc[0], /^Pago /);
    igual("el pago, antes y después", [Number(pago?.antes), Number(pago?.despues)], [2000, 1000]);
    const otra = await auditado(() => pedir(R.corregir, "POST", `${B}/pos-ventas/venta/${ventaId}/corregir`, sPin, {
      cuerpo: { motivo: "versión vieja", idempotencyKey: clave(), version: v.version, lineas: [{ productoBaseId: prod.baseId, cantidad: 5, precio: 1000 }], pagos: [{ medio: "EFECTIVO", monto: 5000 }] },
      params: { id: String(ventaId) },
    }));
    ok("una corrección con la versión vieja falla", otra.ok !== true, json(otra));
    igual("y no deja otra fila", (await filas("venta.corregir_completa", ventaId)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · Caja a mano: Caja +/− y retiro de recaudación");
  // ═════════════════════════════════════════════════════════════════════════
  const mover = (tipo, monto, motivo, origen = null) =>
    auditado(() => pedir(R.mover, "POST", `${B}/pos-ventas/caja-movimientos/crear`, sPin, { cuerpo: { turnoId: turno.id, tipo, monto, motivo } }), origen);
  {
    const ing = await mover("INGRESO", 2500, "cambio que trajo el dueño");
    requerir("el ingreso a mano se carga", ing.ok === true, json(ing));
    const ret = await mover("RETIRO", 700, "pago al sodero", MCP);
    requerir("el retiro a mano se carga", ret.ok === true, json(ret));
    const fi = (await filas("caja.ingreso_manual", turno.id)).filter((f) => f.cambios?.[0]?.id === String(ing.item.id));
    const fr = (await filas("caja.retiro_manual", turno.id)).filter((f) => f.cambios?.[0]?.id === String(ret.item.id));
    igual("una fila por movimiento", [fi.length, fr.length], [1, 1]);
    igual("el ingreso: quién, operadora, local, pantalla", quien(fi[0]), [cuentaLocal.id, operadora.id, local.id, null]);
    igual("el retiro: origen MCP", quien(fr[0]), [cuentaLocal.id, operadora.id, local.id, MCP]);
    igual("con importe, caja, turno y motivo",
      [campo(fi[0], "Importe")?.despues, campo(fi[0], "Turno")?.despues, campo(fi[0], "Motivo")?.despues, fi[0].entidadNombre],
      ["2500", `Caja #${turno.id}`, "cambio que trajo el dueño", `Caja #${turno.id}`]);
    const antes = await c.auditoriaBitacora.count({ where: { accion: { in: ["caja.ingreso_manual", "caja.retiro_manual"] }, entidadId: String(turno.id) } });
    const malo = await mover("RETIRO", -5, "negativo");
    ok("un movimiento inválido falla", malo.ok !== true, json(malo));
    const reservado = await mover("RETIRO", 100, "Retiro de recaudación");
    ok("uno con el motivo reservado falla", reservado.ok !== true, json(reservado));
    igual("y ninguno de los dos deja fila", await c.auditoriaBitacora.count({ where: { accion: { in: ["caja.ingreso_manual", "caja.retiro_manual"] }, entidadId: String(turno.id) } }), antes);
  }
  {
    const ini = await auditado(() => pedir(R.retiroIniciar, "POST", `${B}/pos-ventas/retiros/iniciar`, sPin, { cuerpo: { turnoId: turno.id, desgloseCambio: desgloseDe(10000) } }));
    requerir("inicia el retiro de recaudación", ini.ok === true, json(ini));
    const tok = ini.retiro?.token ?? ini.preparacion?.token ?? ini.token;
    const fin = await auditado(() => pedir(R.retiroConfirmar, "POST", `${B}/pos-ventas/retiros/${tok}/confirmar`, sPin, {
      cuerpo: { desgloseRetiroContado: desgloseDe(30000) }, params: { token: tok },
    }), MCP);
    requerir("confirma el retiro", fin.ok === true, json(fin));
    const fr = await filas("caja.retiro_recaudacion", turno.id);
    igual("deja UNA fila de retiro de recaudación", fr.length, 1);
    igual("con quién, local y origen MCP", [fr[0]?.usuarioId, fr[0]?.localId, fr[0]?.origen], [cuentaLocal.id, local.id, MCP]);
    igual("con el importe retirado", campo(fr[0], "Importe")?.despues, "30000");
    const otra = await auditado(() => pedir(R.retiroConfirmar, "POST", `${B}/pos-ventas/retiros/${tok}/confirmar`, sPin, {
      cuerpo: { desgloseRetiroContado: desgloseDe(30000) }, params: { token: tok },
    }));
    ok("confirmarlo de nuevo contesta como repetido", otra.repetido === true || otra.ok !== true, json(otra));
    igual("y no deja otra fila", (await filas("caja.retiro_recaudacion", turno.id)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Pedido a proveedor: anular y quitar productos o el borrador");
  // ═════════════════════════════════════════════════════════════════════════
  almacen = await mkdtemp(join(tmpdir(), "ci-bitacora-comprobantes-"));
  await writeFile(join(almacen, NOMBRE_CENTINELA), "");
  process.env[VARIABLE_RUTA] = almacen;
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Panaderia`, creadoEnLocalId: local.id } });
  const pan = await c.productoLocal.findUnique({ where: { id: prod.productoLocalId } });
  let nFoto = 0;
  const subirFoto = async (pedidoId) => {
    const form = new FormData();
    form.append("proveedorId", String(proveedor.id));
    form.append("pedidoId", String(pedidoId));
    nFoto += 1;
    form.append("archivos", new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, nFoto, 9, (Date.now() + nFoto) % 255])], `remito-${nFoto}.jpg`, { type: "image/jpeg" }));
    const r = await pedir(R.subir, "POST", `${B}/compras-proveedor/comprobantes/subir`, sLocal, { form });
    requerir("sube la foto del comprobante", r.ok === true, json(r));
    return (await c.comprobanteProveedor.findFirst({ where: { pedidoId }, orderBy: { id: "desc" }, select: { id: true } })).id;
  };
  const pedidoProveedor = (estado, extra = {}) =>
    c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: deposito.id, creadoEnLocalId: local.id, proveedorId: proveedor.id, estado, ...extra },
      select: { id: true },
    });
  {
    const p = await pedidoProveedor("ENVIADO");
    const comprobanteId = await subirFoto(p.id);
    const a = await auditado(() => pedir(R.anularPedido, "POST", `${B}/compras-proveedor/anular/${p.id}`, sLocal, { params: { id: String(p.id) } }), MCP);
    igual("anular el pedido contesta ok, con su factura", [a.status, a.ok, a.comprobantesAnulados], [200, true, 1]);
    const fa = await c.auditoriaBitacora.findMany({ where: { entidad: "Pedido", entidadId: String(p.id) } });
    igual("UNA sola fila del pedido (el update del interceptor no se repite)", fa.map((f) => f.accion), ["pedido.anular"]);
    igual("quién, local y origen MCP", [fa[0]?.usuarioId, fa[0]?.localId, fa[0]?.origen], [cuentaLocal.id, local.id, MCP]);
    igual("el estado, de ENVIADO a ANULADO", [campo(fa[0], "Estado")?.antes, campo(fa[0], "Estado")?.despues], ["ENVIADO", "ANULADO"]);
    const factura = campo(fa[0], new RegExp(`^Factura #${comprobanteId}`));
    ok("y qué factura pasó a Anulado, con el estado que tenía", factura && factura.despues === "ANULADO" && factura.antes && factura.antes !== "ANULADO", json(campos(fa[0])));
    const otra = await auditado(() => pedir(R.anularPedido, "POST", `${B}/compras-proveedor/anular/${p.id}`, sLocal, { params: { id: String(p.id) } }));
    igual("anular un ANULADO falla (400)", otra.status, 400);
    igual("y no deja otra fila", await c.auditoriaBitacora.count({ where: { entidad: "Pedido", entidadId: String(p.id) } }), 1);
  }
  {
    const p = await pedidoProveedor("BORRADOR");
    const d1 = await c.pedidoProveedorDetalle.create({ data: { pedidoId: p.id, productoLocalId: pan.id, cantidad: 6, unidad: "UNIDAD", precioCosto: 250 } });
    const d2 = await c.pedidoProveedorDetalle.create({ data: { pedidoId: p.id, productoLocalId: pan.id, cantidad: 4, unidad: "UNIDAD", precioCosto: 260 } });
    const quitar = (detalleId, origen = null) =>
      auditado(() => pedir(R.quitarDelPedido,"POST", `${B}/compras-proveedor/eliminar-item/${p.id}`, sLocal, { cuerpo: { detalleId }, params: { id: String(p.id) } }), origen);
    const q1 = await quitar(d1.id);
    igual("quitar un producto del borrador contesta ok", [q1.ok, q1.pedidoEliminado], [true, false]);
    const fq = await filas("pedido.quitar_renglon", p.id);
    igual("deja UNA fila pedido.quitar_renglon", fq.length, 1);
    igual("quién, local y pantalla", [fq[0]?.usuarioId, fq[0]?.localId, fq[0]?.origen], [cuentaLocal.id, local.id, null]);
    const r = fq[0]?.cambios?.[0]?.renglon ?? {};
    igual("con lo que hace falta para volver a cargarlo", [r.id, r.productoLocalId, r.cantidad, r.unidad, r.precioCosto], [d1.id, pan.id, "6", "UNIDAD", "250"]);
    const malo = await quitar(999999999);
    ok("quitar uno que no es del pedido falla", malo.ok !== true, json(malo));
    igual("y no deja otra fila", (await filas("pedido.quitar_renglon", p.id)).length, 1);
    const q2 = await quitar(d2.id, MCP);
    igual("quitar el último borra el borrador", [q2.ok, q2.pedidoEliminado], [true, true]);
    const fb = await filas("pedido.borrar_borrador", p.id);
    igual("deja UNA fila pedido.borrar_borrador, con origen MCP", [fb.length, fb[0]?.origen], [1, MCP]);
    igual("que dice que el borrador se fue", campo(fb[0], "Pedido")?.despues, "Borrado (era su último producto)");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Cancelar un pedido del local al depósito");
  // ═════════════════════════════════════════════════════════════════════════
  const NOMBRES = ["ACEITE", "ARROZ"];
  const ids = {};
  for (const [i, nombre] of NOMBRES.entries()) {
    const b = await c.productoBase.create({
      data: { grupoId: grupo.id, nombre: `${nombre} ${marca}`, codigo_barra: `79${Date.now()}`.slice(0, 10) + String(i).padStart(3, "0"), unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true },
    });
    const pl = await c.productoLocal.create({ data: { localId: deposito.id, baseId: b.id, activo: true, precio_costo: 600, precio_venta: 1000 } });
    await c.stockLocal.create({ data: { localId: deposito.id, productoId: pl.id, cantidad: 1000 } });
    ids[nombre] = pl.id;
  }
  const pedidoAlDeposito = async (lineas) => {
    let posId = null;
    for (const [id, cantidad] of lineas) {
      const r = await pedir(R.setCantidad, "POST", `${B}/pedidos/set-cantidad`, sPin, { cuerpo: { productoLocalId: id, cantidad, unidad: "UNIDAD" } });
      requerir("carga una línea del pedido", r.ok === true, json(r));
      posId = r.posId;
    }
    const s = await pedir(R.solicitar, "POST", `${B}/pos-transferencias/solicitar`, sPin, { cuerpo: { posId } });
    requerir("solicita el pedido", s.ok === true, json(s));
    return posId;
  };
  const cancelarPedido = (posId, cookie, origen = null) =>
    auditado(() => pedir(R.cancelarPedido, "POST", `${B}/pos-transferencias/cancelar`, cookie, { cuerpo: { posId } }), origen);
  {
    const posId = await pedidoAlDeposito([[ids.ACEITE, 3], [ids.ARROZ, 5]]);
    const cc = await cancelarPedido(posId, sPin);
    igual("el local cancela", cc.ok, true);
    const fc = await filas("pos_transferencia.cancelar", posId);
    igual("deja UNA fila", fc.length, 1);
    igual("quién, operadora, local y pantalla", quien(fc[0]), [cuentaLocal.id, operadora.id, local.id, null]);
    igual("canceló el Local", campo(fc[0], "Canceló")?.despues, "Local");
    igual("con sus productos y cantidades", campos(fc[0]).filter((x) => /^Producto /.test(x.label)).map((x) => x.antes).sort(), ["3 UNIDAD", "5 UNIDAD"]);
    const otra = await cancelarPedido(posId, sPin);
    ok("cancelar un cancelado falla", otra.ok !== true, json(otra));
    igual("y no deja otra fila", (await filas("pos_transferencia.cancelar", posId)).length, 1);
  }
  {
    // El depósito lo cancela, aunque ya lo haya empezado.
    const posId = await pedidoAlDeposito([[ids.ACEITE, 2]]);
    const linea = await c.posTransferenciaDetalle.findFirst({ where: { posTransferenciaId: posId } });
    const e = await pedir(R.editarLinea, "POST", `${B}/pos-transferencias/detalle/editar`, sDepo, { cuerpo: { detalleId: linea.id, preparado: 1, unidadPreparada: "UNIDAD" } });
    requerir("el depósito prepara una", e.ok === true, json(e));
    const cc = await cancelarPedido(posId, sDepo, MCP);
    igual("el depósito cancela", cc.ok, true);
    const fc = await filas("pos_transferencia.cancelar", posId);
    igual("una fila que dice Depósito, con su ubicación y origen MCP", [fc.length, campo(fc[0], "Canceló")?.despues, fc[0]?.localId, fc[0]?.origen], [1, "Depósito", deposito.id, MCP]);
    ok("y lo que ya estaba preparado", campos(fc[0]).some((x) => /preparado 1/.test(x.antes ?? "")), json(campos(fc[0])));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · Recepción de una transferencia");
  // ═════════════════════════════════════════════════════════════════════════
  const sTransf = `erpazul_sesion=${firmar(cuentaLocal, local.id)}`;
  const enviado = await crearProductoVendible(c, { grupoId: grupo.id, localId: deposito.id, nombre: `${marca}-enviado`, stock: 100 });
  const extra = await crearProductoVendible(c, { grupoId: grupo.id, localId: deposito.id, nombre: `${marca}-extra`, stock: 100 });
  const t = await c.transferencia.create({ data: { origenId: deposito.id, destinoId: local.id, estado: "Enviada", creadaPor: cuentaDepo.id } });
  const det = await c.transferenciaDetalle.create({
    data: { transferenciaId: t.id, productoId: enviado.productoLocalId, cantidad: 10, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, enviado.productoLocalId)) },
  });
  await c.stockLocal.update({
    where: { localId_productoId: { localId: deposito.id, productoId: enviado.productoLocalId } },
    data: { cantidad: { decrement: 10 }, enTransito: { increment: 10 } },
  });
  const contar = (accion) => c.auditoriaBitacora.count({ where: { accion, entidadId: String(t.id) } });
  {
    const ag = await auditado(() => pedir(R.lineaRecepcion, "POST", `${B}/transferencias/linea-recepcion`, sTransf, {
      cuerpo: { transferenciaId: t.id, productoLocalId: extra.productoLocalId, unidadEnviada: "UNIDAD", recibido: 2 },
    }), MCP);
    igual("agregar un producto no declarado contesta ok", [ag.ok, ag.yaExistia], [true, false]);
    const fa = await filas("transferencia.agregar_renglon", t.id);
    igual("deja UNA fila, con el destino y origen MCP", [fa.length, fa[0]?.usuarioId, fa[0]?.localId, fa[0]?.origen], [1, cuentaLocal.id, local.id, MCP]);
    const repetido = await auditado(() => pedir(R.lineaRecepcion, "POST", `${B}/transferencias/linea-recepcion`, sTransf, {
      cuerpo: { transferenciaId: t.id, productoLocalId: extra.productoLocalId, unidadEnviada: "UNIDAD" },
    }));
    igual("agregarlo de nuevo no lo duplica", repetido.yaExistia, true);
    igual("y no deja otra fila", await contar("transferencia.agregar_renglon"), 1);
    const qd = await auditado(() => pedir(R.lineaRecepcion, "DELETE", `${B}/transferencias/linea-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, detalleId: ag.detalleId } }));
    igual("sacarlo contesta ok", qd.ok, true);
    const fq = await filas("transferencia.quitar_renglon", t.id);
    igual("deja UNA fila, con lo que tenía cargado", [fq.length, fq[0]?.cambios?.[0]?.renglon?.recibido], [1, "2"]);
    const malo = await auditado(() => pedir(R.lineaRecepcion, "DELETE", `${B}/transferencias/linea-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, detalleId: det.id } }));
    ok("sacar una línea del remito falla", malo.ok !== true, json(malo));
    igual("y no deja fila", await contar("transferencia.quitar_renglon"), 1);
  }
  {
    // Guardar sin diferencia no deja fila; con diferencia y motivo, sí.
    const g0 = await auditado(() => pedir(R.guardar, "POST", `${B}/transferencias/guardar-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 10 }] } }));
    igual("guardar lo enviado contesta ok", g0.ok, true);
    igual("sin diferencia no deja fila", await contar("transferencia.recibido_con_diferencia"), 0);
    const g1 = await auditado(() => pedir(R.guardar, "POST", `${B}/transferencias/guardar-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 8, motivoPrincipal: "Faltante" }] } }));
    igual("guardar 8 con Faltante contesta ok", g1.ok, true);
    const fg = await filas("transferencia.recibido_con_diferencia", t.id);
    igual("deja UNA fila", fg.length, 1);
    const cg = campo(fg[0], /^Recibido /);
    igual("con el antes y el después, y el motivo", [cg?.antes, cg?.despues], ["10 · sin motivo", "8 · Faltante"]);
    const g2 = await auditado(() => pedir(R.guardar, "POST", `${B}/transferencias/guardar-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 8, motivoPrincipal: "Faltante" }] } }));
    igual("guardar lo mismo otra vez", g2.ok, true);
    igual("no deja otra fila", await contar("transferencia.recibido_con_diferencia"), 1);
    const malo = await auditado(() => pedir(R.guardar, "POST", `${B}/transferencias/guardar-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id, items: [{ id: det.id, recibido: 7, motivoPrincipal: "Otro" }] } }));
    ok("con «Otro» y sin detalle falla", malo.ok !== true, json(malo));
    igual("y no deja fila", await contar("transferencia.recibido_con_diferencia"), 1);
    const rv = await auditado(() => pedir(R.revisar, "POST", `${B}/transferencias/revisar-producto`, sTransf, {
      cuerpo: { transferenciaId: t.id, detalleId: det.id, recibido: 7, motivoPrincipal: "Faltante" },
    }), MCP);
    igual("revisar con 7 y Faltante contesta ok", rv.ok, true);
    const fr = await filas("transferencia.recibido_con_diferencia", t.id);
    igual("deja su fila, con origen MCP", [fr.length, fr[1]?.origen, fr[1]?.localId], [2, MCP, local.id]);
    igual("de 8 a 7", [campo(fr[1], /^Recibido /)?.antes, campo(fr[1], /^Recibido /)?.despues], ["8 · Faltante", "7 · Faltante"]);
    // Confirmar ya se registraba (el paso a Recibida, "transferencia.editar"):
    // deja esa fila y ninguna de las de esta tanda.
    const NUEVAS = ["transferencia.agregar_renglon", "transferencia.quitar_renglon", "transferencia.recibido_con_diferencia"];
    const nuevas = () => c.auditoriaBitacora.count({ where: { entidadId: String(t.id), accion: { in: NUEVAS } } });
    const antes = await nuevas();
    const editarAntes = await contar("transferencia.editar");
    const conf = await auditado(() => pedir(R.confirmarRecepcion, "POST", `${B}/transferencias/confirmar-recepcion`, sTransf, { cuerpo: { transferenciaId: t.id } }));
    igual("confirmar contesta ok", [conf.status, conf.ok], [200, true]);
    igual("deja su fila de siempre, una", (await contar("transferencia.editar")) - editarAntes, 1);
    igual("y no repite ninguna de la recepción", await nuevas(), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · Borrar un comprobante");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const p = await pedidoProveedor("ENVIADO", { nacidoDeFactura: true });
    const comprobanteId = await subirFoto(p.id);
    const b = await auditado(() => pedir(R.borrarComprobante, "DELETE", `${B}/compras-proveedor/comprobantes/borrar/${comprobanteId}`, sLocal, { params: { id: String(comprobanteId) } }), MCP);
    igual("borrar contesta ok", [b.status, b.ok], [200, true]);
    const fb = await filas("comprobante.borrar", comprobanteId);
    igual("deja UNA fila, con quién y origen MCP", [fb.length, fb[0]?.usuarioId, fb[0]?.origen], [1, cuentaLocal.id, MCP]);
    igual("el proveedor, el pedido y el total", [campo(fb[0], "Proveedor")?.antes, campo(fb[0], "Pedido")?.antes, campo(fb[0], "Total")?.antes], [proveedor.nombre, `#${p.id}`, "Sin total impreso"]);
    const otra = await auditado(() => pedir(R.borrarComprobante, "DELETE", `${B}/compras-proveedor/comprobantes/borrar/${comprobanteId}`, sLocal, { params: { id: String(comprobanteId) } }));
    igual("borrarlo de nuevo: 404", otra.status, 404);
    igual("y no deja otra fila", (await filas("comprobante.borrar", comprobanteId)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · Borrar (vaciar) un conteo del control de stock");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const contado = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: `${marca}-contado`, stock: 12 });
    const a = await pedir(R.abrirControl, "POST", `${B}/stock_locales/control/abrir`, sDueno);
    requerir("el dueño abre el control", a.status === 200 && a.control?.id > 0, json(a));
    const fijar = (total, origen = null) =>
      auditado(() => pedir(R.conteos, "PUT", `${B}/stock_locales/control/conteos`, sDuenoPin, { cuerpo: { productoLocalId: contado.productoLocalId, total } }), origen);
    const f1 = await fijar(9);
    requerir("cuenta 9", f1.ok !== false && f1.status === 200, json(f1));
    const vacio = await fijar(null, MCP);
    igual("vaciar el conteo contesta ok", vacio.status, 200);
    const fb = await filas("control_stock.borrar_conteo", a.control.id);
    igual("deja UNA fila, con quién, operadora, local y origen MCP", [fb.length, ...quien(fb[0])], [1, cuentaLocal.id, operadora.id, local.id, MCP]);
    igual("lo contado y el stock en ese momento", [campo(fb[0], "Contado")?.antes, campo(fb[0], "Stock")?.antes, campo(fb[0], "Stock")?.despues], ["9", "9", "12"]);
    const otra = await fijar(null);
    igual("vaciar uno sin contar no hace nada", otra.status, 200);
    igual("y no deja otra fila", (await filas("control_stock.borrar_conteo", a.control.id)).length, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · Masivo de precios y costos, por la pantalla");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const masivo = [];
    for (const n of [1, 2]) {
      const b = await c.productoBase.create({
        data: { grupoId: grupo.id, nombre: `${marca}-masivo-${n}`, creadoEnLocalId: deposito.id, proveedor_id: proveedor.id, precio_costo: 500, precio_venta: 900, unidad_medida: "unidad", redondeo_100: false, activo: true },
      });
      await c.productoLocal.create({ data: { localId: deposito.id, baseId: b.id, activo: true } });
      masivo.push(b.id);
    }
    const item = (id) => ({ productoBaseId: id, costoAnterior: 500, costoNuevo: 550, ventaAnterior: 900, ventaNueva: 990 });
    const aplicar = (items) => auditado(() => pedir(R.aplicarPrecios, "POST", `${B}/productos/precios/apply`, sDepo, {
      cuerpo: { proveedorId: proveedor.id, metodo: "AUMENTO", pricingMode: "SET_VENTA", localId: deposito.id, items },
    }));
    const antes = await c.auditoriaBitacora.count({ where: { accion: "precios.aplicar_masivo" } });
    const malo = await aplicar([item(masivo[0]), item(999999999)]);
    ok("una tanda con un producto fuera de alcance falla", malo.ok !== true, json(malo));
    igual("y no deja fila de la operación (la transacción se volvió atrás)", await c.auditoriaBitacora.count({ where: { accion: "precios.aplicar_masivo" } }), antes);
    igual("ni tocó el costo", Number((await c.productoBase.findUnique({ where: { id: masivo[0] } })).precio_costo), 500);
    const r = await aplicar(masivo.map(item));
    igual("aplicar dos productos contesta ok", [r.ok, r.applied], [true, 2]);
    const fo = await filas("precios.aplicar_masivo", r.updateId);
    igual("deja UNA fila de la operación, con quién, el depósito y pantalla", [fo.length, fo[0]?.usuarioId, fo[0]?.localId, fo[0]?.origen], [1, cuentaDepo.id, deposito.id, null]);
    igual("con el resumen", [campo(fo[0], "Método")?.despues, campo(fo[0], "Productos aplicados")?.despues], ["AUMENTO", "2"]);
    const vinculadas = await c.auditoriaBitacora.findMany({ where: { operacionId: fo[0]?.id } });
    ok("las filas de los productos apuntan a la operación", vinculadas.length >= 1, json(vinculadas.map((v) => v.accion)));
    const nombres = vinculadas.flatMap((v) => (v.cambios ?? []).map((x) => x.nombre)).join(" | ");
    ok("una por cada producto tocado", masivo.every((_, i) => nombres.includes(`${marca}-masivo-${i + 1}`)), nombres);
    // Y la fila de la operación trae el antes y el después de cada producto,
    // leído de la base: las de los productos muestran el costo "antes" vacío
    // cuando el local no tiene uno propio (el interceptor mezcla la ficha y el
    // local), así que el dato que se puede deshacer está acá.
    igual("la operación trae, por producto, costo y venta antes y después",
      masivo.map((_, i) => campo(fo[0], `Producto ${marca}-masivo-${i + 1}`)).map((x) => [x?.antes, x?.despues]),
      [["costo 500 · venta 900", "costo 550 · venta 990"], ["costo 500 · venta 900", "costo 550 · venta 990"]]);
  }
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  if (almacen) await rm(almacen, { recursive: true, force: true }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
