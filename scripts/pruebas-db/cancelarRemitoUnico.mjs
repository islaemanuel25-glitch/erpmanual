// UN SOLO FINAL PARA EL REMITO QUE NO LLEGÓ, CONTRA POSTGRES
// (tanda 8 del relevamiento, 2026-12-07).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/cancelarRemitoUnico.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Un remito enviado se anulaba por dos caminos que terminaban distinto: el
// botón de cancelar (venta ANULADA, remito Cancelado) y recibir todo en 0 y
// confirmar (venta REESCRITA, remito "Recibida" con diferencias). Ahora los dos
// corren `cancelarRemito`. Acá, con los handlers reales:
//
//   1. Mismo estado final, campo por campo, de tres caminos sobre mundos
//      idénticos —(A) el botón con el remito recién enviado, (B) el destino
//      guarda todo en 0 y después el botón, (C) el destino guarda todo en 0 y
//      confirma—, para un remito de un pedido del local y para uno de una
//      venta: stock del origen y del destino, tránsito, la venta, el remito,
//      el pedido del local, la Bitácora, el Libro de Stock y la auditoría de
//      stock. B y C tienen que dar EXACTAMENTE lo mismo; A, lo mismo salvo lo
//      que el destino guardó (los 0 de las líneas y el estado del que partió
//      la Bitácora).
//   2. La recepción parcial sigue como antes: Recibida, con diferencias, la
//      venta corregida por lo recibido y el pedido sin tocar.
//   3. El renglón cuyo producto falta en el origen —entero, o solo su fila de
//      stock— lo lista la vista previa y la cancelación lo crea y lo devuelve.
//   4. Lo guardado en 0 no impide cancelar; lo guardado con algo, sí.
//   5. Con la venta ya anulada, los frenos de b30c4df siguen en los dos
//      caminos y no se mueve nada.
//
// La siembra —grupo, ubicaciones, usuario, productos, venta, pedido y remito—
// va directo, como en `frenosDeReversion.mjs` (de donde salen los fixtures).
// Cada OPERACIÓN va por su ruta: guardar, revisar, confirmar y cancelar.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { presentacionDeLaFicha } from "../lib/presentacionDeLaFicha.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { motivoDeLaRecepcionEnCero } = await import("../../lib/transferencias/cancelarTransferencia.js");

const R = {
  cancelar: await import("../../app/api/transferencias/cancelar/route.js"),
  guardar: await import("../../app/api/transferencias/guardar-recepcion/route.js"),
  revisar: await import("../../app/api/transferencias/revisar-producto/route.js"),
  confirmar: await import("../../app/api/transferencias/confirmar-recepcion/route.js"),
  detalle: await import("../../app/api/transferencias/detalle/route.js"),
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

const ORIGEN_URL = "http://ci";
const marca = `ci-remito-unico-${Date.now()}`;
const MOTIVO_RENGLON = "Faltante";
// El motivo que la recepción en 0 arma con los renglones: el botón usa el
// mismo, para que el remito quede igual por los dos caminos.
const MOTIVO = motivoDeLaRecepcionEnCero([{ motivoPrincipal: MOTIVO_RENGLON }]);

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function llamar(handler, metodo, ruta, sesion, { cuerpo, parametros = {}, cookieExtra = "" } = {}) {
  const url = new URL(ruta, ORIGEN_URL);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const headers = { cookie: `erpazul_sesion=${sesion}${cookieExtra ? `; ${cookieExtra}` : ""}` };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(url, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const origen = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const destino = await c.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: origen.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: destino.id } });
  for (const l of [origen, destino]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-rol`, permisos: ["*"] } });
  const usuario = await c.usuario.create({
    data: { nombre: `${marca}-encargado`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: destino.id, activo: true },
  });
  const sesion = jwt.sign(
    { id: usuario.id, nombre: usuario.nombre, email: usuario.email, rolId: rol.id, rolNombre: null, permisos: ["transferencias.ver", "transferencias.recibir", "transferencias.cancelar"], esDuenoLocal: false, localId: destino.id, esDeposito: false },
    process.env.AUTH_SECRET,
    { expiresIn: "1h" }
  );
  let nProducto = 0;
  let numeroVenta = 700000 + (Date.now() % 100000);

  /**
   * UN MUNDO: dos productos con 100 en el origen, y un remito ENVIADO de 10 y
   * de 4. `tipo` "pedido": nació de un pedido del local que está Enviado
   * (DESCONTAR_Y_TRANSITO). `tipo` "venta": nació de una venta del depósito
   * (SOLO_TRANSITO); el origen ya perdió lo vendido y lo tiene en tránsito.
   * `ventaAnulada` siembra la venta ya anulada. `faltaEnElOrigen`: "PRODUCTO"
   * o "STOCK" quita del origen el segundo producto entero o su fila de stock.
   */
  async function mundo({ tipo, ventaAnulada = false, faltaEnElOrigen = null }) {
    const prod = async (enOrigen = true) => {
      nProducto += 1;
      const p = await crearProductoVendible(c, { grupoId: grupo.id, localId: enOrigen ? origen.id : destino.id, nombre: `${marca}-P${nProducto}`, stock: 100 });
      return p;
    };
    const p1 = await prod();
    const p2 = await prod(faltaEnElOrigen !== "PRODUCTO");
    if (faltaEnElOrigen === "STOCK") await c.stockLocal.deleteMany({ where: { localId: origen.id, productoId: p2.productoLocalId } });
    const lineas = [[p1, 10], [p2, 4]];
    let venta = null;
    let pedido = null;
    if (tipo === "venta") {
      const total = lineas.reduce((s, [, n]) => s + 1000 * n, 0);
      venta = await c.venta.create({
        data: {
          localId: origen.id, vendedorId: usuario.id, numero: (numeroVenta += 1), subtotal: total, total, formaPago: "efectivo", netoRecibido: total,
          anuladaEn: ventaAnulada ? new Date() : null, anuladaPorId: ventaAnulada ? usuario.id : null, motivoAnulacion: ventaAnulada ? "prueba de freno" : null,
          detalles: {
            create: lineas.map(([p, n]) => ({ productoBaseId: p.baseId, productoLocalId: faltaEnElOrigen === "PRODUCTO" && p === p2 ? null : p.productoLocalId, nombre: "linea", precio: 1000, cantidad: n, cantidadStock: n, subtotal: 1000 * n })),
          },
        },
      });
    } else {
      pedido = await c.posTransferencia.create({ data: { origenId: origen.id, destinoId: destino.id, usuarioId: usuario.id, estado: "Enviado", solicitadoAt: new Date() } });
    }
    const t = await c.transferencia.create({
      data: { origenId: origen.id, destinoId: destino.id, estado: "Enviada", creadaPor: usuario.id, ventaId: venta?.id ?? null, posTransferenciaId: pedido?.id ?? null },
    });
    for (const [p, n] of lineas) {
      await c.transferenciaDetalle.create({
        data: { transferenciaId: t.id, productoId: p.productoLocalId, cantidad: n, unidadEnviada: "UNIDAD", ...(await presentacionDeLaFicha(c, p.productoLocalId)) },
      });
      // Lo que dejó el envío: el origen sin lo enviado y con su tránsito.
      await c.stockLocal.updateMany({
        where: { localId: origen.id, productoId: p.productoLocalId },
        data: { cantidad: { decrement: n }, enTransito: { increment: n } },
      });
    }
    return { t, venta, pedido, productos: [p1, p2], lineas };
  }

  /** El destino guarda cada renglón y lo revisa, por la pantalla. */
  async function guardarTodo(m, recibidos) {
    const dets = await c.transferenciaDetalle.findMany({ where: { transferenciaId: m.t.id }, orderBy: { id: "asc" } });
    const items = dets.map((d, i) => ({ id: d.id, recibido: recibidos[i], motivoPrincipal: recibidos[i] < Number(d.cantidad) ? MOTIVO_RENGLON : null }));
    const g = await llamar(R.guardar, "POST", "/api/transferencias/guardar-recepcion", sesion, { cuerpo: { transferenciaId: m.t.id, items } });
    requerir("el destino guarda por la pantalla", g.ok === true, json(g));
    for (const it of items) {
      const rv = await llamar(R.revisar, "POST", "/api/transferencias/revisar-producto", sesion, { cuerpo: { transferenciaId: m.t.id, detalleId: it.id, recibido: it.recibido, motivoPrincipal: it.motivoPrincipal } });
      requerir("y revisa el renglón", rv.ok === true, json(rv));
    }
  }
  const cancelarConBoton = (m) => llamar(R.cancelar, "POST", "/api/transferencias/cancelar", sesion, { cuerpo: { transferenciaId: m.t.id, motivo: MOTIVO } });
  const confirmar = (m) => llamar(R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", sesion, { cuerpo: { transferenciaId: m.t.id } });
  const vistaPrevia = (m) => llamar(R.cancelar, "GET", "/api/transferencias/cancelar", sesion, { parametros: { id: m.t.id } });

  const stockDe = async (localId, baseId) => {
    const pl = await c.productoLocal.findUnique({ where: { localId_baseId: { localId, baseId } }, select: { id: true } });
    if (!pl) return null;
    const s = await c.stockLocal.findUnique({ where: { localId_productoId: { localId, productoId: pl.id } } });
    return s ? { cantidad: Number(s.cantidad), enTransito: Number(s.enTransito) } : "sin fila";
  };

  /**
   * TODO lo que una anulación puede tocar, sin ids ni fechas: lo que se puede
   * comparar entre dos mundos sembrados igual.
   */
  async function estadoFinal(m, desdeBitacora, desdeLibro) {
    const t = await c.transferencia.findUnique({
      where: { id: m.t.id },
      select: {
        estado: true, canceladaEn: true, canceladaPorId: true, motivoCancelacion: true, tieneDiferencias: true, fechaRecepcion: true,
        detalle: { select: { recibido: true, recibidoUnidadesSueltas: true, motivoPrincipal: true, confirmadoPorId: true, fechaRecepcion: true, revisadoEnRecepcion: true }, orderBy: { id: "asc" } },
      },
    });
    const stock = [];
    for (const p of m.productos) stock.push({ origen: await stockDe(origen.id, p.baseId), destino: await stockDe(destino.id, p.baseId) });
    const venta = m.venta
      ? await c.venta.findUnique({
          where: { id: m.venta.id },
          select: { total: true, anuladaEn: true, motivoAnulacion: true, anuladaPorId: true, detalles: { select: { cantidad: true, cantidadStock: true, subtotal: true }, orderBy: { id: "asc" } } },
        })
      : null;
    if (venta) {
      venta.correcciones = await c.ventaCorreccion.findMany({ where: { ventaId: m.venta.id }, select: { tipo: true, motivo: true, turnoIdCorreccion: true }, orderBy: { id: "asc" } });
    }
    const pedido = m.pedido
      ? await c.posTransferencia.findUnique({ where: { id: m.pedido.id }, select: { estado: true, canceladoAt: true, canceladoPorUserId: true } })
      : null;
    const ids = new Set([String(m.t.id), String(m.venta?.id ?? ""), String(m.pedido?.id ?? "")]);
    const bitacora = (await c.auditoriaBitacora.findMany({ where: { id: { gt: desdeBitacora } }, orderBy: { id: "asc" } }))
      .filter((f) => ids.has(String(f.entidadId)))
      .map((f) => ({
        accion: f.accion,
        entidad: f.entidad,
        usuario: f.usuarioId === usuario.id,
        campos: (f.cambios ?? []).flatMap((x) => x.campos ?? []).map((x) => [x.label, sinFecha(x.antes), sinFecha(x.despues)]),
      }));
    const plIds = (await c.productoLocal.findMany({ where: { baseId: { in: m.productos.map((p) => p.baseId) } }, select: { id: true, localId: true, baseId: true } }));
    const libro = (await c.movimientoStock.findMany({ where: { id: { gt: desdeLibro }, productoLocalId: { in: plIds.map((p) => p.id) } }, orderBy: { id: "asc" } }))
      .map((x) => ({
        local: x.localId === origen.id ? "origen" : "destino",
        producto: m.productos.findIndex((p) => p.baseId === x.productoBaseId),
        tipo: x.tipo,
        origen: x.origen,
        referencia: x.origenRef === String(m.t.id) ? "remito" : x.origenRef ? "otro" : null,
        cantidad: [n(x.cantidadAnterior), n(x.cantidadPosterior)],
        transito: [n(x.enTransitoAnterior), n(x.enTransitoPosterior)],
      }));
    const auditoriaStock = await c.auditoriaStock.count({ where: { transferenciaId: m.t.id } });
    return JSON.parse(json({
      transferencia: { ...t, canceladaEn: t.canceladaEn != null, fechaRecepcion: t.fechaRecepcion != null, detalle: t.detalle.map((d) => ({ ...d, recibido: n(d.recibido), recibidoUnidadesSueltas: n(d.recibidoUnidadesSueltas), fechaRecepcion: d.fechaRecepcion != null })) },
      stock,
      venta: venta ? { ...venta, total: n(venta.total), anuladaEn: venta.anuladaEn != null, detalles: venta.detalles.map((d) => [n(d.cantidad), n(d.cantidadStock), n(d.subtotal)]) } : null,
      pedido: pedido ? { ...pedido, canceladoAt: pedido.canceladoAt != null } : null,
      bitacora,
      libro,
      auditoriaStock,
    }));
  }
  const n = (v) => (v == null ? null : Number(v));
  const sinFecha = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? "<fecha>" : v);
  const marcas = async () => ({
    bitacora: (await c.auditoriaBitacora.aggregate({ _max: { id: true } }))._max.id ?? 0,
    libro: (await c.movimientoStock.aggregate({ _max: { id: true } }))._max.id ?? 0,
  });

  /** Corre un camino sobre un mundo nuevo y devuelve su estado final. */
  async function camino(tipo, cual, opciones = {}) {
    const m = await mundo({ tipo, ...opciones });
    if (cual !== "A") await guardarTodo(m, m.lineas.map(() => 0));
    const desde = await marcas();
    const r = cual === "C" ? await confirmar(m) : await cancelarConBoton(m);
    return { m, r, final: await estadoFinal(m, desde.bitacora, desde.libro) };
  }

  /** B y C idénticos; A igual salvo lo que el destino guardó. */
  function comparar(tipo, A, B, C) {
    igual(`${tipo}: el botón (A) contesta 200`, [A.r.status, A.r.ok], [200, true]);
    igual(`${tipo}: el botón después de guardar todo en 0 (B) contesta 200`, [B.r.status, B.r.ok], [200, true]);
    igual(`${tipo}: confirmar con todo en 0 (C) contesta 200 y dice que canceló`, [C.r.status, C.r.ok, C.r.cancelada], [200, true, true]);
    igual(`${tipo}: B y C dejan EXACTAMENTE el mismo estado final`, C.final, B.final);
    const sinLoGuardado = (f) => ({
      ...f,
      transferencia: { ...f.transferencia, detalle: f.transferencia.detalle.map((d) => ({ ...d, recibido: null, recibidoUnidadesSueltas: null, motivoPrincipal: null, revisadoEnRecepcion: null })) },
      bitacora: f.bitacora.map((b) => ({ ...b, campos: b.campos.map(([l, a, d]) => [l, l === "Estado" ? "<partida>" : a, d]) })),
    });
    igual(`${tipo}: A deja lo mismo que C, salvo lo que el destino guardó`, sinLoGuardado(A.final), sinLoGuardado(C.final));
    return C.final;
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1a · Remito de un pedido del local: los tres caminos, el mismo final");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const A = await camino("pedido", "A");
    const B = await camino("pedido", "B");
    const C = await camino("pedido", "C");
    const f = comparar("pedido", A, B, C);
    igual("el remito queda Cancelado, con quién y el motivo de los renglones", [f.transferencia.estado, f.transferencia.canceladaEn, f.transferencia.canceladaPorId === usuario.id, f.transferencia.motivoCancelacion], ["Cancelada", true, true, MOTIVO]);
    igual("no queda 'Recibida con diferencias'", [f.transferencia.tieneDiferencias, f.transferencia.fechaRecepcion], [false, false]);
    igual("la mercadería vuelve al origen y se libera el tránsito; el destino no suma", f.stock, [
      { origen: { cantidad: 100, enTransito: 0 }, destino: null },
      { origen: { cantidad: 100, enTransito: 0 }, destino: null },
    ]);
    igual("el pedido del local deja de decir Enviado: Cancelado, con quién y cuándo", f.pedido, { estado: "Cancelado", canceladoAt: true, canceladoPorUserId: usuario.id });
    ok("la Bitácora tiene UNA fila transferencia.cancelar", f.bitacora.filter((b) => b.accion === "transferencia.cancelar").length === 1, json(f.bitacora));
    ok("y ninguna de recepción", !f.bitacora.some((b) => /recib/i.test(b.accion)), json(f.bitacora));
    ok("el Libro de Stock anota solo a nombre de la cancelación del remito", f.libro.length === 2 && f.libro.every((x) => x.origen === "TRANSFERENCIA_CANCELACION" && x.referencia === "remito"), json(f.libro));
    igual("sin auditoría de diferencia de recepción", f.auditoriaStock, 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1b · Remito de una venta: los tres caminos, el mismo final, venta ANULADA");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const A = await camino("venta", "A");
    const B = await camino("venta", "B");
    const C = await camino("venta", "C");
    const f = comparar("venta", A, B, C);    igual("el remito queda Cancelado", f.transferencia.estado, "Cancelada");
    igual("la venta queda ANULADA, sin reescribir sus líneas", [f.venta.anuladaEn, f.venta.total, f.venta.detalles], [true, 14000, [[10, 10, 10000], [4, 4, 4000]]]);
    igual("el stock vuelve al depósito una sola vez y se libera el tránsito", f.stock.map((s) => s.origen), [{ cantidad: 100, enTransito: 0 }, { cantidad: 100, enTransito: 0 }]);
    ok("la Bitácora tiene la anulación de la venta y la cancelación del remito, una vez cada una", f.bitacora.filter((b) => b.accion === "venta.anular").length === 1 && f.bitacora.filter((b) => b.accion === "transferencia.cancelar").length === 1, json(f.bitacora));
    igual("el Libro de Stock: el tránsito a nombre del remito, la devolución a nombre de la anulación", [...new Set(f.libro.map((x) => x.origen))].sort(), ["ANULACION_VENTA", "TRANSFERENCIA_CANCELACION"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · La recepción parcial sigue como antes");
  // ═════════════════════════════════════════════════════════════════════════
  for (const tipo of ["pedido", "venta"]) {
    const m = await mundo({ tipo });
    await guardarTodo(m, [6, 4]);
    const r = await confirmar(m);
    igual(`${tipo}: confirma 200, sin cancelar`, [r.status, r.ok, r.cancelada ?? null], [200, true, null]);
    const t = await c.transferencia.findUnique({ where: { id: m.t.id }, select: { estado: true, tieneDiferencias: true, canceladaEn: true } });
    igual(`${tipo}: Recibida con diferencias`, [t.estado, t.tieneDiferencias, t.canceladaEn], ["Recibida", true, null]);
    igual(`${tipo}: el origen recupera lo que no llegó y el destino suma lo que llegó`, [await stockDe(origen.id, m.productos[0].baseId), (await stockDe(destino.id, m.productos[0].baseId))?.cantidad], [{ cantidad: 94, enTransito: 0 }, 6]);
    if (tipo === "venta") {
      const v = await c.venta.findUnique({ where: { id: m.venta.id }, select: { anuladaEn: true, total: true } });
      igual("venta: se corrige por lo recibido, no se anula", [v.anuladaEn, Number(v.total)], [null, 10000]);
    } else {
      igual("pedido: el pedido del local sigue Enviado", (await c.posTransferencia.findUnique({ where: { id: m.pedido.id }, select: { estado: true } })).estado, "Enviado");
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · El producto que falta en el origen: listado y resuelto");
  // ═════════════════════════════════════════════════════════════════════════
  for (const falta of ["PRODUCTO", "STOCK"]) {
    for (const cual of ["A", "C"]) {
      const m = await mundo({ tipo: "pedido", faltaEnElOrigen: falta });
      const p2 = m.productos[1];
      if (cual === "A") {
        const pv = await vistaPrevia(m);
        igual(`${falta}: la vista previa lo lista aparte`, (pv.renglonesQueSeCrean ?? []).map((x) => [x.unidades, x.crea]), [[4, falta]]);
        ok(`${falta}: y lo dice entre los efectos de la pantalla`, (pv.efectos ?? []).some((e) => /no (existe|tiene fila de stock) en el origen: se crea/.test(e)), json(pv.efectos));
        ok(`${falta}: sin dejar de ser cancelable`, pv.cancelable === true, json(pv));
      } else {
        await guardarTodo(m, [0, 0]);
      }
      const r = cual === "A" ? await cancelarConBoton(m) : await confirmar(m);
      igual(`${falta} por ${cual === "A" ? "el botón" : "la recepción en 0"}: cancela`, [r.status, r.ok], [200, true]);
      igual(`${falta} por ${cual === "A" ? "el botón" : "la recepción en 0"}: la fila se crea en el origen y las 4 vuelven, sin tránsito negativo`, await stockDe(origen.id, p2.baseId), { cantidad: 4, enTransito: 0 });
      igual(`${falta} por ${cual === "A" ? "el botón" : "la recepción en 0"}: el otro renglón vuelve como siempre`, await stockDe(origen.id, m.productos[0].baseId), { cantidad: 100, enTransito: 0 });
      if (falta === "PRODUCTO") {
        const pl = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: origen.id, baseId: p2.baseId } }, select: { activo: true } });
        const s = await c.stockLocal.findFirst({ where: { localId: origen.id, producto: { baseId: p2.baseId } }, select: { stockMin: true, stockMax: true } });
        igual("con el alta de la recepción: activo y sin límites", [pl?.activo, s?.stockMin, s?.stockMax], [true, null, null]);
      }
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Lo guardado en 0 no impide cancelar; lo guardado con algo, sí");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const m = await mundo({ tipo: "pedido" });
    await guardarTodo(m, [0, 0]);
    const pv = await vistaPrevia(m);
    igual("en Recibiendo con todo en 0 la vista previa dice que se puede", [pv.cancelable, pv.codigo], [true, "CANCELAR_OK"]);
  }
  {
    const m = await mundo({ tipo: "pedido" });
    await guardarTodo(m, [0, 1]);
    const antes = await estadoFinal(m, 0, 0);
    const r = await cancelarConBoton(m);
    igual("con algo recibido el botón se niega: 409 CON_RECEPCION", [r.status, r.code], [409, "TRANSFERENCIA_CON_RECEPCION"]);
    igual("y no cambia nada", await estadoFinal(m, 0, 0), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · Venta ya anulada: los frenos de b30c4df siguen en los dos caminos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const m = await mundo({ tipo: "venta", ventaAnulada: true });
    const antes = await estadoFinal(m, 0, 0);
    const r = await cancelarConBoton(m);
    ok("el botón se niega con 409 diciendo que el ticket ya está anulado", r.status === 409 && /ya está anulado/.test(r.error ?? ""), json(r));
    igual("sin cambios", await estadoFinal(m, 0, 0), antes);
    await guardarTodo(m, [0, 0]);
    const antes2 = await estadoFinal(m, 0, 0);
    const r2 = await confirmar(m);
    igual("confirmar con todo en 0 se niega: 409 VENTA_ANULADA", [r2.status, r2.codigo], [409, "VENTA_ANULADA"]);
    igual("sin cambios: ni stock, ni venta, ni remito, ni Bitácora", await estadoFinal(m, 0, 0), antes2);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · Un no administrador de OTRO local con la cookie del destino: no cancela ni ve");
  // ═════════════════════════════════════════════════════════════════════════
  // EL HALLAZGO DE LA AUDITORÍA SOBRE 10530898: `cancelar` tomaba el local de
  // la cookie `erpazul_contexto_activo` —que no está firmada— también para un
  // no administrador, y `detalle` igual. Escribiéndola, el encargado de otro
  // local cancelaba un remito ajeno (y veía su detalle).
  {
    const otro = await c.local.create({ data: { nombre: `${marca}-otro-local`, tipo: "local" } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: otro.id } });
    await c.configuracionLocal.create({ data: { localId: otro.id, exigirOperador: false } });
    const permisos = ["transferencias.ver", "transferencias.recibir", "transferencias.cancelar"];
    const rolEnc = await c.rol.create({ data: { nombre: `${marca}-rol-encargado`, permisos } });
    const firmar = async (nombre, localId) => {
      const u = await c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId: rolEnc.id, localId, activo: true } });
      return jwt.sign({ id: u.id, nombre: u.nombre, email: u.email, rolId: rolEnc.id, rolNombre: null, permisos, esDuenoLocal: false, localId, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    };
    const deOtro = await firmar("encargado-otro", otro.id);
    const sinLocal = await firmar("sin-local", null);
    const cookieDelDestino = `erpazul_contexto_activo=${encodeURIComponent(json({ localId: destino.id, esDeposito: false }))}`;
    const m = await mundo({ tipo: "pedido" });
    const antes = await estadoFinal(m, 0, 0);
    for (const [quien, sesionX] of [["el encargado de otro local", deOtro], ["un usuario sin local", sinLocal]]) {
      const r = await llamar(R.cancelar, "POST", "/api/transferencias/cancelar", sesionX, { cuerpo: { transferenciaId: m.t.id, motivo: MOTIVO }, cookieExtra: cookieDelDestino });
      ok(`${quien}, con la cookie del destino, no cancela`, r.status >= 400 && r.ok !== true, json(r));
      const pv = await llamar(R.cancelar, "GET", "/api/transferencias/cancelar", sesionX, { parametros: { id: m.t.id }, cookieExtra: cookieDelDestino });
      // La vista previa contesta siempre con un código (es lo que dibuja la hoja).
      igual(`${quien}: la vista previa dice que está fuera de su alcance`, [pv.cancelable, pv.codigo], [false, "FUERA_DE_ALCANCE"]);
      const d = await llamar(R.detalle, "GET", "/api/transferencias/detalle", sesionX, { parametros: { id: m.t.id }, cookieExtra: cookieDelDestino });
      ok(`${quien}: ni el detalle del remito`, d.status >= 400 && d.ok !== true, `${d.status} ${d.error ?? ""}`);
    }
    igual("el remito sigue como estaba", await estadoFinal(m, 0, 0), antes);
    // Y el que sí es del destino, con su sesión, sigue cancelando.
    const r = await cancelarConBoton(m);
    igual("el encargado del destino sí cancela", [r.status, r.ok], [200, true]);
  }
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
