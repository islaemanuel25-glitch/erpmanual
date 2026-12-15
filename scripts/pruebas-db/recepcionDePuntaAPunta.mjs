// DEL PAPEL DEL PROVEEDOR A LA CAJA DEL LOCAL, POR CADA TIPO DE PRODUCTO,
// CONTRA POSTGRES (2026-12-15).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/recepcionDePuntaAPunta.mjs
//
// Nació de la #1074 de la prueba de Emanuel: un producto por kilo creado sin
// tocar nada después no se podía recibir en kilos. Recorre, con números reales
// y por las herramientas y rutas de verdad, el camino entero de cada tipo:
//
//   alta (por el formulario o por crear_producto) → recepción del papel
//   (preparar, previsualizar y confirmar) → stock del depósito y deuda con el
//   proveedor → el local pide, el depósito prepara y envía → el local recibe →
//   el POS del local vende.
//
// Los tipos: por kilo sin peso por pieza (formulario y chat), por pieza con
// peso (la barra), los chisitos (bolsa de 400 g comprada por bulto, pesada al
// recibir y al enviar, vendida por kilo), por unidad y por pack. Los cuatro últimos no
// cambian con la #1074: sus números se midieron con el código de antes y son
// los mismos.
//
// Reemplaza a `porKiloTransferenciaYPos.mjs`, que hacía el tramo del depósito a
// la caja con el stock sembrado por un ajuste: acá entra por la recepción.
//
// La siembra va directo (grupo, locales, usuarios, operador, proveedor); cada
// OPERACIÓN va por su herramienta o por la ruta de la pantalla. NO se corre
// contra producción: `clientePrisma.mjs` en ESCRITURA exige host local y
// NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-punta-a-punta-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { fichaConCosto, fichaConFactor, fichaConMargen, fichaConUnidad, fichaDelFormulario, pedidoDeGuardado } = await import(
  "../../lib/productos/formularioDeProducto.js"
);
const R = {
  crear: await import("../../app/api/productos/crear/route.js"),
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
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8515;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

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

const marca = `ci-punta-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const r3 = (x) => Math.round(Number(x ?? 0) * 1000) / 1000;

// ═══════════════════════════════════════════════════════════════════════════
// LOS CASOS
// ═══════════════════════════════════════════════════════════════════════════
//
// `papel`: el renglón de la factura (cantidad × precio). `pide`: lo que el
// local pide al depósito (armar_pedido_deposito pide enteros). `prepara`: con
// qué lo corrige el depósito (el peso de lo que se pesa). `vende`: lo que vende
// el POS. `espera`: el stock que tiene que quedar —depósito después de
// recibir, depósito después de enviar, local después de recibir, local después
// de vender— y la deuda con el proveedor.
const CASOS = [
  {
    nombre: "Kilo por el formulario", alta: { formulario: { unidad: "kg" } },
    papel: { cantidad: 14.13, precio: 8600 }, pide: 1, prepara: { peso: 2.35 }, vende: 0.75,
    espera: { deposito: 14.13, depositoTrasEnviar: 11.78, local: 2.35, localTrasVender: 1.6, deuda: 121518, unidadDelStock: "UNIDAD" },
  },
  {
    nombre: "Kilo por crear_producto", alta: { chat: { unidadMedida: "kg" } },
    papel: { cantidad: 14.13, precio: 8600 }, pide: 1, prepara: { peso: 2.35 }, vende: 0.75,
    espera: { deposito: 14.13, depositoTrasEnviar: 11.78, local: 2.35, localTrasVender: 1.6, deuda: 121518, unidadDelStock: "UNIDAD" },
  },
  {
    nombre: "Barra por pieza con peso", alta: { chat: { unidadMedida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3 } },
    papel: { cantidad: 14.13, precio: 8600 }, pide: 1, prepara: { peso: 2.35 }, vende: 0.75,
    espera: { deposito: 14.13, depositoTrasEnviar: 11.78, local: 2.35, localTrasVender: 1.6, deuda: 121518, unidadDelStock: "KG" },
  },
  {
    nombre: "Chisitos", alta: { chat: { unidadMedida: "kg", modoCompraProveedor: "BULTO", modoEnvio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 } },
    // 10 bolsas de 400 g a $3.440 cada una: 4 kg, que se pesan al recibir.
    // La ficha cuesta $8.600 el kilo. El local pide 2 bolsas y el depósito,
    // que la cuenta por kilo, pesa lo que manda: 0,8 kg.
    papel: { cantidad: 10, precio: 3440 }, costoDeAlta: 8600, kilosAlRecibir: 4, pide: 2, prepara: { peso: 0.8 }, vende: 0.75,
    // Medido igual con el código de antes de la #1074 y con el de ahora.
    espera: { deposito: 4, depositoTrasEnviar: 3.2, local: 0.8, localTrasVender: 0.05, deuda: 34400, unidadDelStock: "KG" },
  },
  {
    nombre: "Por unidad", alta: { chat: { unidadMedida: "unidad" } },
    papel: { cantidad: 12, precio: 1000 }, pide: 3, prepara: null, vende: 2,
    espera: { deposito: 12, depositoTrasEnviar: 9, local: 3, localTrasVender: 1, deuda: 12000, unidadDelStock: "UNIDAD" },
  },
  {
    nombre: "Por pack de 12", alta: { chat: { unidadMedida: "pack", factorPack: 12 } },
    // 5 packs entran como 60 unidades; el local pide 2 packs (24) y vende 5
    // sueltas. Medido igual con el código de antes y con el de ahora.
    papel: { cantidad: 5, precio: 12000 }, pide: 2, prepara: null, vende: 5,
    espera: { deposito: 60, depositoTrasEnviar: 36, local: 24, localTrasVender: 19, deuda: 60000, unidadDelStock: "UNIDAD" },
  },
];

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-local` } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  // El local: "*" no alcanza para solicitar un pedido teniendo local —la ruta
  // pide el permiso escrito—, así que va con los dos.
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
  const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: uLocal.id, operadorId: operador.id });
  ok("grupo, depósito, local, usuarios, proveedor, operador y turno", true);

  const stockDe = async (localId, baseId) => {
    const pl = await c.productoLocal.findFirst({ where: { baseId, localId }, select: { id: true } });
    const s = pl ? await c.stockLocal.findFirst({ where: { localId, productoId: pl.id } }) : null;
    return { pl: pl?.id ?? null, cantidad: r3(s?.cantidad), enTransito: r3(s?.enTransito) };
  };
  const movimientos = async (localId, baseId) =>
    (await c.movimientoStock.findMany({ where: { localId, productoBaseId: baseId }, orderBy: { id: "asc" }, select: { origen: true, cantidadAnterior: true, cantidadPosterior: true } }))
      .map((m) => [m.origen, r3(m.cantidadAnterior), r3(m.cantidadPosterior)]);

  /** "Nuevo producto" paso a paso, como en `mcpConfiguracionOperativa.mjs`, y guardar por la ruta de alta. */
  async function altaPorElFormulario(nombre, { unidad, factor, codigo, costo }) {
    let f = fichaDelFormulario({ unidad_medida: "unidad", redondeo_100: true });
    f = { ...f, nombre, proveedor_id: proveedor.id, codigo_barra: codigo };
    f = fichaConUnidad(f, unidad, { esAlta: true });
    if (factor !== undefined) f = fichaConFactor(f, factor);
    f = fichaConCosto(f, costo);
    f = fichaConMargen(f, 40);
    return comoPantalla(uDep, R.crear, "POST", "/api/productos/crear", { cuerpo: pedidoDeGuardado(f), contexto: enDep });
  }

  const medido = {};
  // Cada caso es independiente: si uno se cae, los otros se recorren igual
  // (así se midieron los de siempre sobre el código de antes de la #1074,
  // donde el kilo se caía en la confirmación).
  const recorrer = async (i, caso) => {
    // ═══════════════════════════════════════════════════════════════════════
    seccion(caso.nombre);
    // ═══════════════════════════════════════════════════════════════════════
    const nombre = `${caso.nombre} ${marca}`;
    const precioPapel = caso.papel.precio;
    // El código va en el alta: después del alta no se toca nada de la ficha.
    const codigo = `77${String(Date.now()).slice(-8)}${i}`;
    if (caso.alta.formulario) {
      const r = await altaPorElFormulario(nombre, { ...caso.alta.formulario, codigo, costo: precioPapel });
      requerir("se crea por el formulario", r.status === 200 && r.ok, json(r).slice(0, 300));
    } else {
      const r = await herramienta("crear_producto", uDep, { localId: dep.id, proveedorId: proveedor.id, precioCosto: caso.costoDeAlta ?? precioPapel, margen: 40, nombre, codigoBarra: codigo, ...caso.alta.chat });
      requerir("se crea por crear_producto", !r.error, r.texto.slice(0, 300));
    }
    const base = await c.productoBase.findFirst({ where: { grupoId: grupo.id, nombre } });
    requerir("la ficha existe", !!base, nombre);
    console.log(`  · ficha: ${json({ unidad: base.unidad_medida, compra: base.modoCompraProveedor, peso: n(base.pesoReferenciaKg), factor: base.factor_pack, envio: base.modo_envio, pedido: base.modo_pedido })}`);

    // ── La recepción del papel ────────────────────────────────────────────
    const subtotal = Math.round(caso.papel.cantidad * precioPapel * 100) / 100;
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "X", numero: `${String(Date.now()).slice(-8)}-${i}`, fecha: "2026-12-15", localId: dep.id, total: subtotal,
      renglones: [{ descripcion: caso.nombre.toUpperCase(), codigoBarra: codigo, cantidad: caso.papel.cantidad, precioUnitario: precioPapel, subtotal }],
    });
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    // Lo que se pesa al recibir va con sus kilos, como los pide Corregir.
    const argsRecepcion = { localId: dep.id, recepcion: pedidoId, ...(caso.kilosAlRecibir ? { renglones: [{ renglon: 1, kilos: caso.kilosAlRecibir }] } : {}) };
    const vista = await herramienta("confirmar_recepcion", uDep, argsRecepcion);
    requerir("la previsualización da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 500));
    const cant = vista.datos.renglones?.[0]?.cantidad;
    console.log(`  · previsualización: ${json(cant)}`);
    const hecho = await herramienta("confirmar_recepcion", uDep, { ...argsRecepcion, confirmacionId: vista.datos.confirmacionId });
    requerir("la confirmación la acepta", !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 500));
    const trasRecibir = await stockDe(dep.id, base.id);
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: pedidoId } });
    const linea = await c.pedidoProveedorDetalle.findFirst({ where: { pedidoId } });
    const costo = n((await c.productoBase.findUnique({ where: { id: base.id } })).precio_costo);

    // ── El local pide, el depósito prepara y envía ───────────────────────
    const armado = await herramienta("armar_pedido_deposito", uLocal, { localId: local.id, renglones: [{ texto: nombre, cantidad: caso.pide }] });
    requerir("el local arma su pedido", !armado.error && armado.datos?.ok !== false, armado.texto.slice(0, 300));
    const pos = await c.posTransferencia.findFirst({ where: { origenId: dep.id, destinoId: local.id }, orderBy: { id: "desc" } });
    const sol = await comoPantalla(uLocal, R.solicitar, "POST", "/api/pos-transferencias/solicitar", { cuerpo: { posId: pos.id }, contexto: enLocal, extraCookie: pin });
    requerir("lo manda al depósito (solicitar, con PIN)", sol.status === 200 && sol.ok === true, json(sol).slice(0, 300));
    const renglon = caso.prepara ? { texto: nombre, accion: "corregir", ...caso.prepara } : { texto: nombre, accion: "va_completo" };
    const preparado = await herramienta("preparar_pedido_deposito", uDep, { pedido: pos.id, renglones: [renglon] });
    requerir("el depósito lo prepara", !preparado.error && preparado.datos?.ok !== false, preparado.texto.slice(0, 300));
    const env = await comoPantalla(uDep, R.enviar, "POST", "/api/pos-transferencias/enviar", { cuerpo: { posId: pos.id }, contexto: enDep });
    requerir("y lo envía", env.status === 200 && env.ok !== false, json(env).slice(0, 300));
    const trasEnviar = await stockDe(dep.id, base.id);

    // ── El local recibe lo que salió ─────────────────────────────────────
    const transf = await c.transferencia.findFirst({ where: { origenId: dep.id, destinoId: local.id }, orderBy: { id: "desc" }, include: { detalle: true } });
    const det = transf.detalle[0];
    const enviado = n(det.cantidad);
    const g = await comoPantalla(uLocal, R.guardar, "POST", "/api/transferencias/guardar-recepcion", { cuerpo: { transferenciaId: transf.id, items: [{ id: det.id, recibido: enviado }] }, contexto: enLocal, extraCookie: pin });
    const rv = await comoPantalla(uLocal, R.revisar, "POST", "/api/transferencias/revisar-producto", { cuerpo: { transferenciaId: transf.id, detalleId: det.id, recibido: enviado, motivoPrincipal: null }, contexto: enLocal, extraCookie: pin });
    const cf = await comoPantalla(uLocal, R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", { cuerpo: { transferenciaId: transf.id }, contexto: enLocal, extraCookie: pin });
    requerir("el local recibe sin diferencias", [g.status, rv.status, cf.status].every((s) => s === 200), json([g, rv, cf]).slice(0, 400));
    const trasRecibirLocal = await stockDe(local.id, base.id);

    // ── El POS del local vende ───────────────────────────────────────────
    const plFila = await c.productoLocal.findUnique({ where: { id: trasRecibirLocal.pl }, select: { precio_venta: true, precio_costo: true } });
    const precio = n(plFila.precio_venta);
    const total = Math.round(precio * caso.vende * 100) / 100;
    const venta = await comoPantalla(uLocal, R.venta, "POST", "/api/pos-ventas/crear", {
      cuerpo: {
        clientTxnId: `${marca}-venta-${i}`, localId: local.id, turnoId: turno.id, formaPago: "efectivo", totalPantalla: total,
        pagos: [{ medio: "EFECTIVO", monto: total }],
        items: [{ productoBaseId: base.id, nombre, precio, cantidad: caso.vende, precioCosto: n(plFila.precio_costo), esServicio: false }],
      },
      contexto: enLocal, extraCookie: pin,
    });
    requerir("el POS vende", venta.status === 200 && venta.ok === true, json(venta).slice(0, 300));
    const trasVender = await stockDe(local.id, base.id);

    const numeros = {
      deposito: trasRecibir.cantidad,
      depositoTrasEnviar: trasEnviar.cantidad,
      local: trasRecibirLocal.cantidad,
      localTrasVender: trasVender.cantidad,
      deuda: n(cuenta?.total),
      unidadDelStock: linea.stockIngresadoUnidad,
    };
    medido[caso.nombre] = { ...numeros, escala: cant?.escala, costo, enviado, movDeposito: await movimientos(dep.id, base.id), movLocal: await movimientos(local.id, base.id) };
    console.log(`  · medido: ${json(medido[caso.nombre])}`);
    if (caso.espera) igual("stock del depósito, del local y deuda con el proveedor", numeros, caso.espera);
    igual("el costo del producto es el del papel", costo, caso.costoDeAlta ?? precioPapel);
    igual("la deuda es el total del papel", n(cuenta?.total), subtotal);
    igual("el tránsito del depósito vuelve a 0", (await stockDe(dep.id, base.id)).enTransito, 0);
    // Los movimientos, con su antes y su después. El depósito anota también la
    // recepción del local, sin mover su cantidad: es el cierre del tránsito.
    const { deposito: d1, depositoTrasEnviar: d2, local: l1, localTrasVender: l2 } = numeros;
    igual("los movimientos del depósito: alta, compra, envío y cierre del tránsito", medido[caso.nombre].movDeposito, [
      ["ALTA_PRODUCTO", 0, 0], ["COMPRA_PROVEEDOR", 0, d1], ["TRANSFERENCIA_ENVIO", d1, d2], ["TRANSFERENCIA_RECEPCION", d2, d2],
    ]);
    igual("los movimientos del local: alta, recepción y venta", medido[caso.nombre].movLocal, [
      ["ALTA_PRODUCTO", 0, 0], ["TRANSFERENCIA_RECEPCION", 0, l1], ["VENTA", l1, l2],
    ]);
  };
  for (const [i, caso] of CASOS.entries()) {
    try {
      await recorrer(i, caso);
    } catch (e) {
      fallas.push(`[${caso.nombre}] excepción: ${e.message}`);
      console.log(`  ✗ excepción: ${e.message}`);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La cuenta corriente del proveedor");
  // ═════════════════════════════════════════════════════════════════════════
  const cuentas = await c.cuentaPorPagarProveedor.findMany({ where: { proveedorId: proveedor.id }, select: { total: true, anuladaEn: true } });
  const esperada = Math.round(CASOS.reduce((s, x) => s + x.papel.cantidad * x.papel.precio, 0) * 100) / 100;
  igual("una cuenta por recepción, ninguna anulada", [cuentas.length, cuentas.every((x) => x.anuladaEn === null)], [CASOS.length, true]);
  // Como la lee el chat (y la pantalla de Finanzas, que es la misma ruta).
  const cc = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { proveedorId: proveedor.id, localId: dep.id });
  requerir("se lee la cuenta corriente del proveedor", !cc.error, cc.texto.slice(0, 300));
  igual(`la cuenta corriente del proveedor debe la suma exacta de los papeles: $${esperada}`, n(cc.datos?.deuda), esperada);
  console.log(`\n  · MEDIDO: ${json(medido)}`);
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e.message}`);
  console.log(`  ✗ excepción: ${e.stack}`);
} finally {
  console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
  for (const f of fallas) console.log(`  - ${f}`);
  await c.$disconnect();
  process.exit(fallas.length ? 1 : 0);
}
