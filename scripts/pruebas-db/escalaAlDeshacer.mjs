// DESHACER DESPUÉS DE CAMBIAR LOS SUELTOS POR UNIDAD, Y ELIMINAR LO QUE YA SE
// MOVIÓ, CONTRA LAS RUTAS REALES Y POSTGRES (2026-12-27).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- escalaAlDeshacer
//
//   A. ANULAR UNA RECEPCIÓN: lo que sale es lo que entró, en la escala de hoy.
//   B. DESHACER UN PUESTO EN CERO: vuelve lo que tenía, en la escala de hoy.
//   C. UN CAMBIO DE SUELTOS A LA VEZ que cada deshacer, en los dos órdenes: la
//      carrera se fuerza reteniendo la fila de stock, no se espera.
//   D. ELIMINAR un producto con una venta, un pedido o un combo: 400 con el motivo.
//
// Los sueltos se cargan y se vacían desde la ficha (`productos/editar`), que
// convierte el stock y deja la `ReinterpretacionDeStock` por su trigger.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-escala-al-deshacer-0123456789";

const jwt = (await import("jsonwebtoken")).default;
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { MOTIVO_NO_ANULAR_RECEPCION } = await import("../../lib/compras-proveedor/anularRecepcion.js");
const { CODIGO_PLAN_CAMBIO } = await import("../../lib/compras-proveedor/anularRecepcionServer.js");
const { TEXTO_CERO_NO_ENTERO } = await import("../../lib/stock/control/controlStockServer.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { esperarEnFila, retenerFilaDeStock } = await import("./carreraForzada.mjs");

const API = "../../app/api";
const R = {
  recibir: await import(`${API}/compras-proveedor/recibir/[id]/route.js`),
  anular: await import(`${API}/compras-proveedor/recepcion/anular/[id]/route.js`),
  ficha: await import(`${API}/productos/editar/[id]/route.js`),
  eliminar: await import(`${API}/productos/eliminar/[id]/route.js`),
  vender: await import(`${API}/pos-ventas/crear/route.js`),
  abrir: await import(`${API}/stock_locales/control/abrir/route.js`),
  terminar: await import(`${API}/stock_locales/control/terminar/route.js`),
  ceros: await import(`${API}/stock_locales/control/puestos-en-cero/route.js`),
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
  if (cond) return;
  ok(t, false, d);
  throw new Error(`requisito: ${t} — ${d}`);
}
const n = (x) => (x === null || x === undefined ? null : Number(x));

const SUELTOS = 20;
const marca = `ci-escala-${Date.now()}`;

try {
  // ── Siembra ──────────────────────────────────────────────────────────────
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const cuenta = (nombre, l) => c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId: rol.id, localId: l.id, activo: true } });
  const usuario = await cuenta("local", local);
  const delDeposito = await cuenta("deposito", dep);
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-prov`, creadoEnLocalId: dep.id } });
  const usuarioDe = { [local.id]: await leerUsuario(c, usuario.id), [dep.id]: await leerUsuario(c, delDeposito.id) };

  /** Una ruta como la llama la pantalla, parada en `lugar`. */
  async function llamar(handler, metodo, ruta, { lugar = dep, cuerpo, params = {}, cookie } = {}) {
    const headers = { cookie: cookie ?? cookiesDelUsuario(usuarioDe[lugar.id], { localId: lugar.id, esDeposito: lugar.id === dep.id }), "content-type": "application/json" };
    const req = new NextRequest(new URL(ruta, "http://ci"), { method: metodo, headers, body: cuerpo === undefined ? undefined : json(cuerpo) });
    let res;
    await conAuditoriaPropia(async () => {
      res = await handler[metodo](req, { params: Promise.resolve(params) });
      await flushAuditoria(c, getStore());
    });
    return { status: res.status, ...(await res.json().catch(() => ({}))) };
  }

  /** Un producto del depósito, con el mismo stock en los dos lugares. */
  async function producto(nombre, { stock = 10, sueltos = null } = {}) {
    const b = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`, unidad_medida: "unidad",
        modoCompraProveedor: "BULTO", precio_costo: 1000, precio_venta: 2000, margen: 100, redondeo_100: false, activo: true, sueltos_por_unidad: sueltos,
      },
    });
    const pl = {};
    for (const l of [dep, local]) {
      pl[l.id] = (await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo: true, precio_costo: 1000, precio_venta: 2000 } })).id;
      await c.stockLocal.create({ data: { localId: l.id, productoId: pl[l.id], cantidad: stock } });
    }
    return { id: b.id, nombre: b.nombre, pl };
  }
  const stockDe = async (p, l = dep) => n((await c.stockLocal.findFirst({ where: { localId: l.id, productoId: p.pl[l.id] } })).cantidad);

  /** Guarda la ficha desde el depósito, con todos sus campos y otros sueltos. */
  async function fichaConSueltos(p, sueltos) {
    const b = await c.productoBase.findUnique({ where: { id: p.id } });
    const cuerpo = Object.fromEntries(
      ["nombre", "descripcion", "sku", "codigo_barra", "codigo_barra_secundario", "categoria_id", "proveedor_id", "proveedor2_id", "proveedor3_id", "area_fisica_id",
        "unidad_medida", "factor_pack", "modo_pedido", "modo_envio", "modo_stock", "fecha_vencimiento", "redondeo_100", "activo", "imagen_url", "es_combo", "modalidad",
        "modoCompraProveedor", "pesoEsFijo", "modoVentaDeposito", "actualizaPromedioPorRecepcion"].map((k) => [k, b[k]])
    );
    for (const k of ["peso_kg", "volumen_ml", "precio_costo", "precio_venta", "margen", "precio_sugerido", "iva_porcentaje", "pesoReferenciaKg"]) cuerpo[k] = n(b[k]);
    return llamar(R.ficha, "PUT", `/api/productos/editar/${p.id}?localId=${dep.id}`, { params: { id: String(p.id) }, cuerpo: { ...cuerpo, sueltos_por_unidad: sueltos } });
  }
  async function cambiarSueltos(p, sueltos) {
    const r = await fichaConSueltos(p, sueltos);
    requerir(`la ficha guarda ${sueltos} sueltos en ${p.nombre}`, r.status === 200 && r.ok, `${r.status} ${r.error}`);
  }

  /** Un pedido de esos productos, confirmado por la ruta de recibir. `fisicas`: unidades que entran, por producto. */
  async function recibir(lineas, { lugar = dep } = {}) {
    const p = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: lugar.id, proveedorId: proveedor.id, estado: "ENVIADO",
        detalles: { create: lineas.map((l) => ({ productoLocalId: l.p.pl[dep.id], cantidad: l.cantidad, unidad: "UNIDAD", precioCosto: 1000 })) },
      },
      include: { detalles: { orderBy: { id: "asc" } } },
    });
    const r = await llamar(R.recibir, "POST", `/api/compras-proveedor/recibir/${p.id}`, {
      lugar, params: { id: String(p.id) },
      cuerpo: {
        recibidos: Object.fromEntries(p.detalles.map((d) => [d.id, Number(d.cantidad)])),
        fisicas: Object.fromEntries(p.detalles.flatMap((d, i) => (lineas[i].fisicas ? [[d.id, lineas[i].fisicas]] : []))),
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: "1000", totalConfirmado: true },
      },
    });
    requerir(`se confirma la recepción #${p.id}`, r.status === 200 && r.ok, `${r.status} ${r.error ?? json(r)}`);
    return { id: p.id, lugar };
  }
  const rutaAnular = (P) => `/api/compras-proveedor/recepcion/anular/${P.id}`;
  const previa = (P) => llamar(R.anular, "GET", rutaAnular(P), { lugar: P.lugar, params: { id: String(P.id) } });
  const anular = (P, huella) => llamar(R.anular, "POST", rutaAnular(P), { lugar: P.lugar, params: { id: String(P.id) }, cuerpo: { motivo: "se cargó dos veces", huella } });
  const salen = (r) => (r.stock ?? []).map((s) => [s.sale, s.queda]);

  const op = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-op` });
  const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: usuario.id, operadorId: op.id, montoInicial: 0 });
  const cookieDeCaja = `erpazul_sesion=${jwt.sign(
    { id: usuario.id, nombre: usuario.nombre, email: usuario.email, rolId: rol.id, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: local.id, esDeposito: false },
    process.env.AUTH_SECRET, { expiresIn: "1h" }
  )}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`;
  let nVenta = 0;
  async function vender(p, cantidad) {
    const v = await llamar(R.vender, "POST", "/api/pos-ventas/crear", {
      cookie: cookieDeCaja,
      cuerpo: {
        clientTxnId: `${marca}-venta-${++nVenta}`, localId: local.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: p.id, nombre: p.nombre, precio: 2000, cantidad, precioCosto: 1000 })],
      },
    });
    requerir(`se vende ${cantidad} de ${p.nombre}`, v.ok === true, json(v));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Anular una recepción");
  // ═════════════════════════════════════════════════════════════════════════
  {
    /** Anula con la huella de su vista previa y comprueba que las dos digan lo mismo. */
    async function anularComoDice(t, P, p, { sale, queda, lugar = dep }) {
      const v = await previa(P);
      igual(`${t}: la vista previa dice que salen ${sale} y quedan ${queda}`, [v.anulable, salen(v)], [true, [[sale, queda]]]);
      const r = await anular(P, v.huella);
      igual(`${t}: y se anula así`, [r.status, salen(r), await stockDe(p, lugar)], [200, [[sale, queda]], queda]);
      const b = await c.auditoriaBitacora.findFirst({ where: { accion: "compra.anular_recepcion", entidadId: String(P.id) } });
      const renglon = b?.cambios?.[0]?.campos?.find((x) => x.label.startsWith("Stock"));
      igual(`${t}: la Bitácora, igual`, [renglon?.antes, renglon?.despues], [String(sale + queda), String(queda)]);
    }

    const cargado = await producto("CARGADO");
    const P1 = await recibir([{ p: cargado, cantidad: 10 }]);
    await cambiarSueltos(cargado, SUELTOS);
    igual("entran 10 atados sobre 10, y con 20 sueltos son 400", await stockDe(cargado), 400);
    await anularComoDice("se cargan 20 sueltos", P1, cargado, { sale: 200, queda: 200 });

    const vaciado = await producto("VACIADO", { stock: 200, sueltos: SUELTOS });
    const P2 = await recibir([{ p: vaciado, cantidad: 10 }]);
    await cambiarSueltos(vaciado, null);
    igual("entran 200 sueltos sobre 200, y vaciados son 20 atados", await stockDe(vaciado), 20);
    await anularComoDice("se vacían", P2, vaciado, { sale: 10, queda: 10 });

    const antes = await producto("CARGADO ANTES");
    await cambiarSueltos(antes, SUELTOS);
    const P3 = await recibir([{ p: antes, cantidad: 10 }]);
    await anularComoDice("se cargan antes de recibir", P3, antes, { sale: 200, queda: 200 });

    const nunca = await producto("SIN SUELTOS");
    await anularComoDice("nunca tuvo sueltos", await recibir([{ p: nunca, cantidad: 3 }]), nunca, { sale: 3, queda: 10 });

    const dosVeces = await producto("DOS CAMBIOS");
    const P4 = await recibir([{ p: dosVeces, cantidad: 10 }]);
    await cambiarSueltos(dosVeces, SUELTOS);
    await cambiarSueltos(dosVeces, 10);
    await anularComoDice("dos cambios, 20 y después 10", P4, dosVeces, { sale: 100, queda: 100 });

    // En el local: 10 + 10, una venta antes del cambio y otra después.
    const vendido = await producto("VENDIDO");
    const P5 = await recibir([{ p: vendido, cantidad: 10 }], { lugar: local });
    await vender(vendido, 1);
    await cambiarSueltos(vendido, SUELTOS);
    await vender(vendido, 1);
    igual("quedan 18 atados de los 20", await stockDe(vendido, local), 360);
    await anularComoDice("las dos ventas siguen descontadas", P5, vendido, { sale: 200, queda: 160, lugar: local });

    // 15 cigarrillos no son atados enteros: la recepción entera no se anula.
    const abierto = await producto("ATADO ABIERTO", { stock: 5, sueltos: SUELTOS });
    const entero = await producto("ENTERO");
    const P6 = await recibir([{ p: abierto, cantidad: 1, fisicas: 0.75 }, { p: entero, cantidad: 2 }]);
    igual("entran 15 sueltos sobre 5", await stockDe(abierto), 20);
    // Los 5 sembrados en el local no dejarían vaciar la ficha: se sacan de la siembra.
    await c.stockLocal.updateMany({ where: { localId: local.id, productoId: abierto.pl[local.id] }, data: { cantidad: 0 } });
    await cambiarSueltos(abierto, null);
    const foto = async () => [
      await stockDe(abierto), await stockDe(entero),
      await c.pedidoProveedor.findUnique({ where: { id: P6.id }, select: { estado: true, recepcionAnuladaEn: true } }),
      await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P6.id }, select: { anuladaEn: true } }),
      n((await c.productoBase.findUnique({ where: { id: abierto.id } })).precio_costo),
      await c.movimientoStock.count(), await c.auditoriaBitacora.count(),
    ];
    const estaba = await foto();
    const v6 = await previa(P6);
    igual("la vista previa no deja, con su código", [v6.anulable, v6.codigo], [false, MOTIVO_NO_ANULAR_RECEPCION.NO_ENTERO]);
    ok("y nombra ese producto, no al otro", v6.motivoBloqueo?.includes(abierto.nombre) && !v6.motivoBloqueo.includes(entero.nombre), v6.motivoBloqueo);
    const r6 = await anular(P6, v6.huella);
    igual("anular contesta lo mismo", [r6.status, r6.codigo, r6.error], [409, v6.codigo, v6.motivoBloqueo]);
    igual("y no cambió nada", await foto(), estaba);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Deshacer un puesto en cero");
  // ═════════════════════════════════════════════════════════════════════════
  const CONTROL = "/api/stock_locales/control";
  /** Un control del local que pone en cero todo lo que tiene stock. */
  async function controlEnCero() {
    const a = await llamar(R.abrir, "POST", `${CONTROL}/abrir`, { lugar: local, cuerpo: {} });
    requerir("se abre el control", a.ok, json(a));
    const t = await llamar(R.terminar, "GET", `${CONTROL}/terminar`, { lugar: local });
    const fin = await llamar(R.terminar, "POST", `${CONTROL}/terminar`, { lugar: local, cuerpo: { productos: t.aCero.map((p) => p.productoLocalId ?? p.id), decision: "EN_CERO" } });
    requerir("termina en cero", fin.ok && fin.puestosEnCero === t.aCero.length, json(fin));
    return a.control.id;
  }
  const cerosDe = (controlId, p) => llamar(R.ceros, "GET", `${CONTROL}/puestos-en-cero?controlId=${controlId}${p ? `&productos=${p.pl[local.id]}` : ""}`, { lugar: local });
  const deshacer = (controlId, esperado, p) => llamar(R.ceros, "POST", `${CONTROL}/puestos-en-cero`, { lugar: local, cuerpo: { controlId, esperado, ...(p ? { productos: [p.pl[local.id]] } : {}) } });
  {
    // Se tira lo que dejó la sección A en el local, para que el control sea de estos.
    await c.stockLocal.updateMany({ where: { localId: local.id }, data: { cantidad: 0 } });
    const cargado = await producto("CERO CARGADO");
    const vaciado = await producto("CERO VACIADO", { stock: 200, sueltos: SUELTOS });
    const igualQueHoy = await producto("CERO SIN CAMBIOS", { stock: 7 });
    const roto = await producto("CERO ABIERTO", { stock: 15, sueltos: SUELTOS });
    await c.stockLocal.updateMany({ where: { localId: dep.id, productoId: roto.pl[dep.id] }, data: { cantidad: 0 } });
    const controlId = await controlEnCero();
    igual("los cuatro en cero", await Promise.all([cargado, vaciado, igualQueHoy, roto].map((p) => stockDe(p, local))), [0, 0, 0, 0]);
    const informe = () => c.diferenciaControlStock.findMany({ where: { controlId }, orderBy: { id: "asc" } });
    const informeAntes = await informe();
    await cambiarSueltos(cargado, SUELTOS);
    await cambiarSueltos(vaciado, null);
    await cambiarSueltos(roto, null);
    await vender(cargado, 1);

    const soloRoto = await cerosDe(controlId, roto);
    const rSolo = await deshacer(controlId, soloRoto.huella, roto);
    ok("pedir solo el que no da entero: 409, lo nombra y dice por qué", rSolo.status === 409 && rSolo.error.includes(roto.nombre) && rSolo.error.includes(TEXTO_CERO_NO_ENTERO), json(rSolo));

    const v = await cerosDe(controlId);
    const de = (p) => v.items.find((i) => i.productoLocalId === p.pl[local.id]);
    const visto = (p) => [de(p).teniaAlTerminar, de(p).stockAhora, de(p).stockQueda, de(p).noSePuede];
    igual("10 atados con 20 sueltos: vuelven 200 sobre la venta de 20", visto(cargado), [200, -20, 180, null]);
    igual("200 sueltos vaciados: vuelven 10", visto(vaciado), [10, 0, 10, null]);
    igual("sin cambios: los 7 de siempre", visto(igualQueHoy), [7, 0, 7, null]);
    igual("15 sueltos vaciados: queda como está y dice por qué", visto(roto), [0.75, 0, 0, TEXTO_CERO_NO_ENTERO]);
    const r = await deshacer(controlId, v.huella);
    igual("se deshacen tres", [r.status, r.deshechos?.length], [200, 3]);
    igual("y el otro vuelve con su motivo", r.noSeDeshacen, [{ productoLocalId: roto.pl[local.id], nombre: roto.nombre, motivo: TEXTO_CERO_NO_ENTERO }]);
    igual("el stock quedó como dijo la vista previa", await Promise.all([cargado, vaciado, igualQueHoy, roto].map((p) => stockDe(p, local))), [180, 10, 7, 0]);
    igual("el informe guardado del control no cambió", await informe(), informeAntes);

    // El que no se deshizo no quedó marcado: con los sueltos de vuelta, vuelve.
    await cambiarSueltos(roto, SUELTOS);
    const otra = await cerosDe(controlId, roto);
    igual("con los sueltos cargados otra vez, sí se deshace", [(await deshacer(controlId, otra.huella, roto)).status, await stockDe(roto, local)], [200, 15]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Un cambio de sueltos a la vez");
  // ═════════════════════════════════════════════════════════════════════════
  {
    /**
     * Con la fila de stock retenida, larga `primera`, espera a que quede en
     * fila, larga `segunda`, espera lo mismo, y recién ahí suelta.
     */
    async function cruzadas(p, lugar, primera, segunda) {
      const fila = await retenerFilaDeStock(c, { localId: lugar.id, productoLocalId: p.pl[lugar.id] });
      let a;
      let b;
      try {
        a = primera();
        const esperaA = await esperarEnFila(c, 1, a);
        b = segunda();
        const esperaB = await esperarEnFila(c, 2, b);
        igual("las dos quedaron en fila", [esperaA, esperaB], [1, 2]);
      } finally {
        await fila.soltar();
      }
      return Promise.all([a, b]);
    }

    const uno = await producto("A LA VEZ 1");
    const P1 = await recibir([{ p: uno, cantidad: 10 }]);
    const h1 = (await previa(P1)).huella;
    const [a1, f1] = await cruzadas(uno, dep, () => anular(P1, h1), () => fichaConSueltos(uno, SUELTOS));
    igual("anula primero y después cambia: terminan las dos", [a1.status, f1.status], [200, 200]);
    igual("los 10 de antes, convertidos", await stockDe(uno), 200);

    const dos = await producto("A LA VEZ 2");
    const P2 = await recibir([{ p: dos, cantidad: 10 }]);
    const h2 = (await previa(P2)).huella;
    const [f2, a2] = await cruzadas(dos, dep, () => fichaConSueltos(dos, SUELTOS), () => anular(P2, h2));
    igual("cambia primero: la anulación espera y pide ver de nuevo lo que va a hacer", [f2.status, a2.status, a2.codigo], [200, 409, CODIGO_PLAN_CAMBIO]);
    igual("sin tocar el stock", await stockDe(dos), 400);
    const nueva = await anular(P2, (await previa(P2)).huella);
    igual("y con la vista previa nueva sale bien", [nueva.status, await stockDe(dos)], [200, 200]);

    const sinHuella = await producto("A LA VEZ 3");
    const P3 = await recibir([{ p: sinHuella, cantidad: 10 }]);
    const [f3, a3] = await cruzadas(sinHuella, dep, () => fichaConSueltos(sinHuella, SUELTOS), () => anular(P3));
    igual("sin vista previa: lee los sueltos nuevos y anula bien", [f3.status, a3.status, await stockDe(sinHuella)], [200, 200, 200]);

    await c.stockLocal.updateMany({ where: { localId: local.id }, data: { cantidad: 0 } });
    const ceroA = await producto("CERO A LA VEZ 1");
    const ceroB = await producto("CERO A LA VEZ 2");
    const controlId = await controlEnCero();
    const hA = (await cerosDe(controlId, ceroA)).huella;
    const [dA, fA] = await cruzadas(ceroA, local, () => deshacer(controlId, hA, ceroA), () => fichaConSueltos(ceroA, SUELTOS));
    igual("deshace el cero primero y después cambia: 10 atados, 200 sueltos", [dA.status, fA.status, await stockDe(ceroA, local)], [200, 200, 200]);
    const hB = (await cerosDe(controlId, ceroB)).huella;
    const [fB, dB] = await cruzadas(ceroB, local, () => fichaConSueltos(ceroB, SUELTOS), () => deshacer(controlId, hB, ceroB));
    igual("cambia primero: el deshacer pide previsualizar de nuevo y no toca nada", [fB.status, dB.status, await stockDe(ceroB, local)], [200, 409, 0]);
    const rB = await deshacer(controlId, (await cerosDe(controlId, ceroB)).huella, ceroB);
    igual("y de nuevo, vuelven los 200", [rB.status, await stockDe(ceroB, local)], [200, 200]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Eliminar un producto que ya se movió");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const eliminar = (p) => llamar(R.eliminar, "DELETE", `/api/productos/eliminar/${p.id}`, { params: { id: String(p.id) } });
    const vendido = await producto("CON VENTA");
    await vender(vendido, 1);
    const pedido = await producto("CON PEDIDO");
    await c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", detalles: { create: [{ productoLocalId: pedido.pl[dep.id], cantidad: 1, unidad: "UNIDAD", precioCosto: 1000 }] } },
    });
    const componente = await producto("EN UN COMBO");
    const combo = await c.productoBase.create({ data: { grupoId: grupo.id, creadoEnLocalId: local.id, nombre: `COMBO ${marca}`, unidad_medida: "unidad", es_combo: true, precio_costo: 1000, precio_venta: 2000, activo: true } });
    const plCombo = await c.productoLocal.create({ data: { localId: local.id, baseId: combo.id, activo: true } });
    await c.comboComponente.create({ data: { comboProductoLocalId: plCombo.id, comboLocalId: local.id, componenteProductoLocalId: componente.pl[local.id], componenteLocalId: local.id, cantidad: 1 } });

    const ficha = (p) => c.productoBase.findUnique({ where: { id: p.id }, include: { locales: { orderBy: { id: "asc" }, include: { stock: true } } } });
    for (const [que, p] of [["una venta", vendido], ["un pedido a proveedor", pedido], ["un combo", componente]]) {
      const antes = await ficha(p);
      const r = await eliminar(p);
      igual(`con ${que}: 400 con el motivo`, r, { status: 400, ok: false, error: "No se puede eliminar: tiene movimientos/historial" });
      igual(`con ${que}: ficha, precios y stock iguales`, await ficha(p), antes);
    }
    const limpio = await producto("SIN HISTORIAL");
    igual("sin historial se elimina", [await eliminar(limpio), await ficha(limpio)], [{ status: 200, ok: true }, null]);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  · ${f}`);
  process.exit(1);
}
