// PRODUCTOS POR KILO DE PUNTA A PUNTA, CONTRA POSTGRES (2026-12-15).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpConfiguracionOperativa.mjs
//
// Nació de la recepción #1079 (depósito, Progreso): la Mozzarella Paladini
// (3749) se creó por el chat con "kg" y quedó con compra por bulto, así que la
// recepción no aceptaba 14,13 kg; y la barra cremac (2364) iba a ingresar
// 35,63 × 4,4 kg. Lo que se ejerce, todo por herramienta o por la ruta de la
// pantalla:
//
//   A · crear_producto con kg: pide el peso de referencia, rechaza el factor, y
//       deja la ficha por peso en todo el circuito; peso fijo es la bolsa. La
//       ruta de alta rechaza kilo + compra por bulto; la de edición no bloquea
//       una ficha vieja si no le cambia la configuración.
//   B · la recepción: 14,13 kg del papel entran como 14,13 kg, y la barra
//       recibe los 35,63 kg del papel, no 35,63 × 4,4. El caso 3749 tal cual
//       estaba se ve en bultos, y la herramienta nueva lo deja en kilos.
//   C · cambiar_configuracion_operativa y su deshacer: dos pasos, solo la
//       ficha, la Bitácora, los rechazos (kilo↔unidad con stock, factor, entre
//       unidades, combinación incompatible, otra empresa, estado cambiado).
//   D · el chequeo productos_por_kilo_incompatibles: lista las fichas y los
//       renglones que tiene que listar, y no los buenos.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-configuracion-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { ACCION_CAMBIAR, ACCION_DESHACER } = await import("../../lib/productos/cambioDeConfiguracionServer.js");
const { REGLA } = await import("../../lib/productos/configuracionOperativa.js");
const R = {
  crear: await import("../../app/api/productos/crear/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
  obtener: await import("../../app/api/productos/obtener/route.js"),
};
const { fichaDelFormulario, pedidoDeGuardado } = await import("../../lib/productos/formularioDeProducto.js");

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
const CONEXION = 8215;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Como un cliente MCP: valida con el esquema publicado; una de dos pasos sin confirmacionId va por su previsualizar_. */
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
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}
/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto), "content-type": "application/json" };
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-porkilo-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const CONF = { unidad_medida: true, factor_pack: true, modoCompraProveedor: true, pesoReferenciaKg: true, pesoEsFijo: true, modoVentaDeposito: true, modo_stock: true, modo_pedido: true, modo_envio: true, pesoPromedioKg: true };
const ficha = async (id) => {
  const b = await c.productoBase.findUnique({ where: { id }, select: { ...CONF, precio_costo: true, precio_venta: true, margen: true } });
  return { ...b, factor_pack: n(b.factor_pack), pesoReferenciaKg: n(b.pesoReferenciaKg), pesoPromedioKg: n(b.pesoPromedioKg), precio_costo: n(b.precio_costo), precio_venta: n(b.precio_venta), margen: n(b.margen) };
};
const stockDe = async (baseId, localId) => n((await c.stockLocal.findFirst({ where: { localId, producto: { baseId } }, select: { cantidad: true } }))?.cantidad);

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  const grupo2 = await c.grupo.create({ data: { nombre: `${marca}-grupo2` } });
  const dep2 = await c.local.create({ data: { nombre: `${marca}-deposito2`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo2.id, localId: dep2.id } });
  for (const l of [dep, localA, dep2]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (nm, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nm}`, email: `${marca}-${nm}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id, dep.id);
  const uA = await usuario("localA", rolTodo.id, localA.id);
  const uOtra = await usuario("otra", rolTodo.id, dep2.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Progreso`, creadoEnLocalId: dep.id } });

  /** Una ficha sembrada como están las de producción (para los casos viejos). */
  async function sembrada(nombre, data, { stock = 0 } = {}) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        precio_costo: 8600, precio_venta: 12100, margen: 40, redondeo_100: false, activo: true, ...data,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: 8600, precio_venta: 12100 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: stock } });
    return { baseId: base.id, plId: pl.id };
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · crear_producto con kg y las rutas de alta y edición");
  // ═════════════════════════════════════════════════════════════════════════
  const alta = (args) => herramienta("crear_producto", uDep, { localId: dep.id, proveedorId: proveedor.id, precioCosto: 8600, margen: 40, ...args });
  {
    const sinPeso = await alta({ nombre: `Sin peso ${marca}`, unidadMedida: "kg" });
    ok("kg sin peso de referencia se rechaza y dice qué falta", sinPeso.error && /peso de referencia/.test(sinPeso.texto), sinPeso.texto);
    const conFactor = await alta({ nombre: `Con factor ${marca}`, unidadMedida: "kg", pesoReferenciaKg: 4.3, factorPack: 12 });
    ok("kg con factor de pack se rechaza (antes se ignoraba)", conFactor.error && /no tiene factor de pack/.test(conFactor.texto), conFactor.texto);
    const pesoEnUnidad = await alta({ nombre: `Peso en unidad ${marca}`, unidadMedida: "unidad", pesoReferenciaKg: 2 });
    ok("el peso fuera de kg se rechaza", pesoEnUnidad.error && /solo para productos por kilo/.test(pesoEnUnidad.texto), pesoEnUnidad.texto);
    igual("ninguna de las tres dejó un producto", await c.productoBase.count({ where: { grupoId: grupo.id, nombre: { contains: marca }, NOT: { nombre: { startsWith: "Mozz" } } } }), 0);
  }
  const mozz = await alta({ nombre: `Mozzarella ${marca}`, unidadMedida: "kg", pesoReferenciaKg: 4.3 });
  requerir("kg con peso de referencia se crea", !mozz.error, mozz.texto);
  const mozzId = (await c.productoBase.findFirst({ where: { grupoId: grupo.id, nombre: `Mozzarella ${marca}` }, select: { id: true } })).id;
  {
    const f = await ficha(mozzId);
    igual("la ficha queda por peso en todo el circuito (el molde de 2888)",
      [f.unidad_medida, f.factor_pack, f.modoCompraProveedor, f.pesoReferenciaKg, f.pesoEsFijo, f.modoVentaDeposito, f.modo_stock, f.modo_pedido, f.modo_envio],
      ["kg", null, "UNIDAD", 4.3, false, "PESO", "BULTO", "UNIDAD", "SOLO_UNIDAD"]);
    igual("costo y margen los del alta", [f.precio_costo, f.margen], [8600, 40]);
  }
  {
    const bolsa = await alta({ nombre: `Bolsa mani ${marca}`, unidadMedida: "kg", pesoReferenciaKg: 0.5, pesoEsFijo: true });
    requerir("kg con peso fijo se crea", !bolsa.error, bolsa.texto);
    const id = (await c.productoBase.findFirst({ where: { grupoId: grupo.id, nombre: `Bolsa mani ${marca}` }, select: { id: true } })).id;
    const f = await ficha(id);
    igual("peso fijo es la ficha de la bolsa de peso", [f.modoCompraProveedor, f.pesoReferenciaKg, f.pesoEsFijo, f.modoVentaDeposito, f.modo_pedido, f.modo_envio], ["UNIDAD", 0.5, true, "PIEZA", "UNIDAD", "SOLO_UNIDAD"]);
  }
  {
    // La ruta de la pantalla, con lo que manda el formulario al elegir "Por kg".
    const cuerpo = { nombre: `Formulario por kg ${marca}`, unidad_medida: "kg", precio_costo: 1000, precio_venta: 1500, margen: 50, activo: true, modoCompraProveedor: "BULTO", proveedor_id: proveedor.id };
    const r = await comoPantalla(uDep, R.crear, "POST", "/api/productos/crear", { cuerpo, contexto: enDep });
    ok("la ruta de alta rechaza kilo + compra por bulto, con el motivo", r.status === 400 && /bultos ENTEROS/.test(r.error ?? "") && r.reglas?.[0]?.regla === REGLA.KILO_POR_BULTO, json(r));
    const unidad = await comoPantalla(uDep, R.crear, "POST", "/api/productos/crear", {
      cuerpo: { nombre: `Formulario unidad ${marca}`, unidad_medida: "unidad", factor_pack: 1, precio_costo: 1000, precio_venta: 1500, margen: 50, activo: true, proveedor_id: proveedor.id },
      contexto: enDep,
    });
    ok("un alta por unidad sigue pasando", unidad.status === 200 && unidad.ok, json(unidad));
    const pack = await comoPantalla(uDep, R.crear, "POST", "/api/productos/crear", {
      cuerpo: { nombre: `Formulario pack ${marca}`, unidad_medida: "pack", factor_pack: 24, modo_pedido: "BULTO", precio_costo: 24000, precio_venta: 36000, margen: 50, activo: true, proveedor_id: proveedor.id },
      contexto: enDep,
    });
    ok("un alta por pack sigue pasando", pack.status === 200 && pack.ok, json(pack));
  }
  // La Mozzarella Paladini como estaba en producción (3749): la regla nueva no
  // la bloquea para editar lo que no es su configuración.
  const paladini = await sembrada("Mozzarella Paladini", { unidad_medida: "kg", modoCompraProveedor: "BULTO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD", modoVentaDeposito: "PESO" });
  {
    // Por editar_producto, que guarda la ficha entera por la ruta de edición
    // como la pantalla (`fichaDelFormulario` + `pedidoDeGuardado`).
    const r = await herramienta("editar_producto", uDep, { localId: dep.id, productoId: paladini.baseId, nombre: `Mozzarella Paladini ${marca} (renombrada)` });
    ok("editar el nombre de una ficha vieja incompatible no se bloquea", !r.error, r.texto.slice(0, 300));
    // La ruta de la pantalla con el cuerpo del formulario y el envío cambiado.
    const leida = await comoPantalla(uDep, R.obtener, "GET", `/api/productos/obtener?id=${paladini.baseId}`, { contexto: enDep });
    requerir("la ficha se lee como la lee la pantalla", leida.status === 200 && !!leida.item, json(leida).slice(0, 300));
    const cuerpo = pedidoDeGuardado({ ...fichaDelFormulario(leida.item), modo_envio: "MIXTO" }, { puedeEditarCosto: true });
    const r2 = await comoPantalla(uDep, R.editar, "PUT", `/api/productos/editar/${paladini.baseId}`, { params: { id: String(paladini.baseId) }, contexto: enDep, cuerpo });
    ok("cambiarle la configuración sin arreglarla sí se rechaza, con el motivo", r2.status === 400 && r2.reglas?.some((x) => x.regla === REGLA.KILO_POR_BULTO), json(r2).slice(0, 300));
    igual("y no se guardó", (await ficha(paladini.baseId)).modo_envio, "SOLO_UNIDAD");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · La recepción: los kilos del papel");
  // ═════════════════════════════════════════════════════════════════════════
  const barraId = (await (async () => {
    const r = await alta({ nombre: `Barra cremac ${marca}`, unidadMedida: "kg", pesoReferenciaKg: 4.4 });
    requerir("la barra se crea por kilo", !r.error, r.texto);
    return c.productoBase.findFirst({ where: { grupoId: grupo.id, nombre: `Barra cremac ${marca}` }, select: { id: true } });
  })()).id;
  /** Prepara la recepción de un papel sin escala impresa, como el de Progreso. */
  const preparar = async (renglones, numero) => {
    const r = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "X", numero, fecha: "2026-12-15", localId: dep.id,
      total: renglones.reduce((s, x) => s + x.subtotal, 0),
      renglones: renglones.map((x) => ({ descripcion: x.descripcion, codigoBarra: x.codigo, cantidad: x.cantidad, precioUnitario: x.precio, subtotal: x.subtotal })),
    });
    requerir(`se prepara la recepción ${numero}`, !r.error && !!r.datos?.recepcion?.pedidoId, r.texto);
    return Number(r.datos.recepcion.pedidoId);
  };
  const codigoDe = async (id) => {
    const cod = `79${String(Date.now()).slice(-8)}${id % 1000}`;
    await c.productoBase.update({ where: { id }, data: { codigo_barra: cod } });
    return cod;
  };
  const renglonesDe = (v) => v.datos?.renglones ?? v.datos?.recepcion?.renglones ?? [];
  {
    const codMozz = await codigoDe(mozzId);
    const codBarra = await codigoDe(barraId);
    const stockAntes = { mozz: await stockDe(mozzId, dep.id), barra: await stockDe(barraId, dep.id) };
    const id = await preparar(
      [
        { descripcion: "BARRA CREMAC", codigo: codBarra, cantidad: 35.63, precio: 7000, subtotal: 249410 },
        { descripcion: "MOZZARELLA", codigo: codMozz, cantidad: 14.13, precio: 8600, subtotal: 121518 },
      ],
      `${marca}-1`
    );
    const v = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id });
    requerir("la previsualización da confirmacionId", !v.error && !!v.datos?.confirmacionId, v.texto.slice(0, 600));
    const rs = renglonesDe(v);
    const de = (pid) => rs.find((x) => x.productoId === pid)?.cantidad ?? null;
    igual("la barra: 35,63 kg del papel, no 35,63 × 4,4", [de(barraId)?.escala, de(barraId)?.aIngresar], ["kilos", 35.63]);
    igual("la mozzarella creada por kg: 14,13 kg, con decimales", [de(mozzId)?.escala, de(mozzId)?.aIngresar], ["kilos", 14.13]);
    const hecho = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id, confirmacionId: v.datos.confirmacionId });
    requerir("se confirma la recepción de prueba", !hecho.error, hecho.texto.slice(0, 600));
    igual("el stock del depósito sube exactamente los kilos del papel",
      [Math.round(((await stockDe(barraId, dep.id)) - stockAntes.barra) * 1000) / 1000, Math.round(((await stockDe(mozzId, dep.id)) - stockAntes.mozz) * 1000) / 1000],
      [35.63, 14.13]);
    const movs = await c.movimientoStock.findMany({ where: { productoBaseId: { in: [mozzId, barraId] } }, select: { productoBaseId: true, origen: true, cantidadAnterior: true, cantidadPosterior: true }, orderBy: { id: "asc" } });
    ok("los dos movimientos son de la recepción", movs.length >= 2 && movs.slice(-2).every((m) => /RECEPCION|COMPRA/.test(String(m.origen))), json(movs));
    const fm = await ficha(mozzId);
    ok("el costo por kilo queda en el del papel", fm.precio_costo === 8600, json(fm));
  }
  // El 3749 de producción: kg + compra por bulto. Se ve en bultos; con la
  // herramienta nueva, en kilos.
  let paladiniPedido = null;
  {
    const cod = await codigoDe(paladini.baseId);
    paladiniPedido = await preparar([{ descripcion: "MOZZARELLA PALADINI", codigo: cod, cantidad: 14.13, precio: 8600, subtotal: 121518 }], `${marca}-2`);
    const antes = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: paladiniPedido });
    const r0 = renglonesDe(antes).find((x) => x.productoId === paladini.baseId);
    ok("con la ficha vieja la recepción no lo lee en kilos (el defecto de #1079)", r0 && r0.cantidad.escala !== "kilos", json(r0 ?? antes.texto.slice(0, 400)));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · cambiar_configuracion_operativa y su deshacer");
  // ═════════════════════════════════════════════════════════════════════════
  const cambiar = (u, args) => enDos("cambiar_configuracion_operativa", u, { localId: dep.id, ...args });
  let operacion = null;
  {
    const antes = await ficha(paladini.baseId);
    const v = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: paladini.baseId, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3 });
    requerir("la previsualización da confirmacionId", !v.error && !!v.datos?.confirmacionId, v.texto);
    igual("la previsualización no escribe", await ficha(paladini.baseId), antes);
    ok("muestra los campos antes y después", /Compra al proveedor: BULTO → UNIDAD/.test(v.texto) && /Peso de referencia \(kg\): — → 4,3/.test(v.texto), v.texto);
    ok("muestra el stock por ubicación", /Stock por ubicación/.test(v.texto) && v.texto.includes(dep.nombre), v.texto);
    ok("avisa de la recepción preparada", new RegExp(`recepción preparada del pedido #${paladiniPedido}`).test(v.texto), v.texto);
    const h = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: paladini.baseId, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3, confirmacionId: v.datos.confirmacionId });
    requerir("se aplica", !h.error && /configuracion:\d+/.test(h.datos?.operacion ?? ""), h.texto);
    operacion = h.datos.operacion;
    const d = await ficha(paladini.baseId);
    igual("solo cambian los dos campos", { ...d, modoCompraProveedor: "BULTO", pesoReferenciaKg: null }, antes);
    const bit = await c.auditoriaBitacora.findFirst({ where: { id: Number(operacion.split(":")[1]) } });
    ok("la Bitácora lo registra con el antes y el después", bit?.accion === ACCION_CAMBIAR && json(bit.cambios).includes('"campo":"modoCompraProveedor"') && json(bit.cambios).includes('"antes":"BULTO"'), json(bit));
    const despues = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: paladiniPedido });
    const r1 = renglonesDe(despues).find((x) => x.productoId === paladini.baseId);
    igual("y la recepción ahora lee los 14,13 kg del papel", [r1?.cantidad?.escala, r1?.cantidad?.aIngresar], ["kilos", 14.13]);
  }
  {
    const otraVez = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: paladiniPedido });
    ok("(la recepción sigue sin confirmar)", (await c.pedidoProveedor.findUnique({ where: { id: paladiniPedido } })).estado !== "RECIBIDO", otraVez.texto.slice(0, 100));
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion });
    ok("deshacerla a la ficha vieja se rechaza: volvería a kilo por bulto", des.vista.error && /bultos ENTEROS/.test(des.vista.texto) && !des.hecho, des.vista.texto);
  }
  // Un cambio y su deshacer, dentro de por peso.
  {
    const { vista, hecho } = await cambiar(uDep, { productoId: mozzId, pesoReferenciaKg: 4.5, nota: "pesaron una barra" });
    requerir("dentro de por peso, con stock, se permite", hecho && !hecho.error, vista.texto);
    igual("el peso cambió", (await ficha(mozzId)).pesoReferenciaKg, 4.5);
    const stock = await stockDe(mozzId, dep.id);
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion: hecho.datos.operacion });
    requerir("se deshace", des.hecho && !des.hecho.error, des.vista.texto);
    igual("vuelve el peso y el stock no se tocó", [(await ficha(mozzId)).pesoReferenciaKg, await stockDe(mozzId, dep.id)], [4.3, stock]);
    const bit = await c.auditoriaBitacora.findFirst({ where: { accion: ACCION_DESHACER, entidadId: String(mozzId) }, orderBy: { id: "desc" } });
    ok("el deshacer queda en la Bitácora", !!bit && json(bit.cambios).includes(hecho.datos.operacion), json(bit));
    const dos = await herramienta("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion: hecho.datos.operacion });
    ok("dos veces no", dos.error && /ya tiene la configuración de antes/.test(dos.texto), dos.texto);
  }
  // Rechazos.
  {
    const aUnidad = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, unidadMedida: "unidad" });
    ok("kilo → unidad con stock se rechaza y dice qué hacer", aUnidad.error && /cambia qué significa el stock/.test(aUnidad.texto) && /contar_stock/.test(aUnidad.texto) && /cambiar_presentacion/.test(aUnidad.texto), aUnidad.texto);
    const bulto = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, modoCompraProveedor: "BULTO" });
    ok("kilo por bulto se rechaza con el motivo", bulto.error && /bultos ENTEROS/.test(bulto.texto), bulto.texto);
    const sinPeso = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, pesoReferenciaKg: null });
    ok("sacarle el peso de referencia se rechaza", sinPeso.error && /peso de referencia/.test(sinPeso.texto), sinPeso.texto);
    const pack = await sembrada("Crema pack", { unidad_medida: "pack", factor_pack: 24, modo_pedido: "BULTO" }, { stock: 72 });
    const factor = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: pack.baseId, factorPack: 12 });
    ok("el factor va por cambiar_presentacion (no lo acepta fuera del cambio de familia)", factor.error && /cambiar_presentacion/.test(factor.texto), factor.texto);
    const cajon = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: pack.baseId, unidadMedida: "cajon" });
    ok("pack → cajón va por cambiar_presentacion", cajon.error && /cambiar_presentacion/.test(cajon.texto), cajon.texto);
    const envio = await cambiar(uDep, { productoId: pack.baseId, modoEnvio: "MIXTO" });
    ok("en un pack se puede cambiar el envío", envio.hecho && !envio.hecho.error, envio.vista.texto);
    const otra = await herramienta("cambiar_configuracion_operativa", uOtra, { localId: dep2.id, productoId: mozzId, pesoReferenciaKg: 5 });
    ok("otra empresa no lo encuentra", otra.error && /No existe en tu empresa/.test(otra.texto), otra.texto);
    const local = await herramienta("cambiar_configuracion_operativa", uA, { localId: localA.id, productoId: mozzId, pesoReferenciaKg: 5 });
    ok("un local que no administra la ficha, tampoco", local.error && /administra el depósito/.test(local.texto), local.texto);
    // El estado cambió entre los dos pasos.
    const v = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, pesoPromedioKg: 4.4 });
    requerir("previsualiza", !!v.datos?.confirmacionId, v.texto);
    const pl = await c.productoLocal.findFirst({ where: { baseId: mozzId, localId: dep.id } });
    const st = await c.stockLocal.findFirst({ where: { productoId: pl.id } });
    await c.stockLocal.update({ where: { id: st.id }, data: { cantidad: { increment: 1 } } });
    const tarde = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, pesoPromedioKg: 4.4, confirmacionId: v.datos.confirmacionId });
    ok("si el stock cambió entre la previsualización y la confirmación, no aplica", tarde.error && (await ficha(mozzId)).pesoPromedioKg === null, tarde.texto);
    await c.stockLocal.update({ where: { id: st.id }, data: { cantidad: { decrement: 1 } } });
  }
  // Unidad → kilo sin stock ni pendientes: se permite, desde el molde.
  {
    const u = await sembrada("Queso en hormas", { unidad_medida: "unidad", factor_pack: 1, modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" });
    const sinPeso = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: u.baseId, unidadMedida: "kg" });
    ok("unidad → kilo sin peso se rechaza pidiéndolo", sinPeso.error && /peso de referencia/.test(sinPeso.texto), sinPeso.texto);
    const r = await cambiar(uDep, { productoId: u.baseId, unidadMedida: "kg", pesoReferenciaKg: 3 });
    requerir("unidad → kilo sin stock ni pendientes se permite", r.hecho && !r.hecho.error, r.vista.texto);
    const f = await ficha(u.baseId);
    igual("queda con el molde por kilo", [f.unidad_medida, f.factor_pack, f.modoCompraProveedor, f.pesoReferenciaKg, f.modoVentaDeposito, f.modo_pedido, f.modo_envio], ["kg", null, "UNIDAD", 3, "PESO", "UNIDAD", "SOLO_UNIDAD"]);
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion: r.hecho.datos.operacion });
    requerir("y se deshace", des.hecho && !des.hecho.error, des.vista.texto);
    const g = await ficha(u.baseId);
    igual("vuelve a unidad tal cual", [g.unidad_medida, g.factor_pack, g.modoCompraProveedor, g.pesoReferenciaKg], ["unidad", 1, "BULTO", null]);
  }
  // Una venta, una compra o un costo: ninguno se tocó.
  igual("costo y precio de la mozzarella intactos", [(await ficha(mozzId)).precio_costo, (await ficha(mozzId)).margen], [8600, 40]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · El chequeo productos_por_kilo_incompatibles");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sinPesoFicha = await sembrada("Fiambre sin peso", { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: null });
    const conFactor = await sembrada("Mani factor 2", { unidad_medida: "kg", factor_pack: 2, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 2, pesoEsFijo: true, modoVentaDeposito: "PIEZA" });
    const viejoBulto = await sembrada("Pan kilo bulto", { unidad_medida: "kg", modoCompraProveedor: "BULTO" });
    // Un pedido abierto de la barra con una cantidad con decimales y sin papel.
    const plBarra = await c.productoLocal.findFirst({ where: { baseId: barraId, localId: dep.id } });
    const ped = await c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", detalles: { create: [{ productoLocalId: plBarra.id, cantidad: 12.5, unidad: "UNIDAD" }] } },
    });
    const r = await herramienta("ejecutar_chequeos_salud", uDep, { localId: dep.id, chequeo: "productos_por_kilo_incompatibles", tamanioPagina: 200 });
    requerir("el chequeo corre", !r.error && Array.isArray(r.datos?.registros), r.texto.slice(0, 400));
    const fichas = r.datos.registros.filter((x) => x.tipo === "ficha");
    const ids = fichas.map((x) => x.productoId).sort((a, b) => a - b);
    igual("lista exactamente las fichas incompatibles", ids, [sinPesoFicha.baseId, conFactor.baseId, viejoBulto.baseId].sort((a, b) => a - b));
    const deBulto = fichas.find((x) => x.productoId === viejoBulto.baseId);
    ok("cada una dice qué campos están en conflicto y qué la arregla", deBulto?.enConflicto?.modoCompraProveedor === "BULTO" && /pieza con peso de referencia/.test(deBulto.loArregla), json(deBulto));
    ok("la Paladini arreglada y las creadas por kg no aparecen", !ids.includes(paladini.baseId) && !ids.includes(mozzId) && !ids.includes(barraId), json(ids));
    const renglon = r.datos.registros.find((x) => x.tipo === "renglon" && x.pedidoId === ped.id);
    ok("lista el renglón con decimales sin papel y dice cuánto ingresaría", renglon && renglon.conPapel === false && /12\.5 × 4\.4/.test(renglon.loArregla), json(r.datos.registros.filter((x) => x.tipo === "renglon")));
    const conPapel = r.datos.registros.find((x) => x.tipo === "renglon" && x.pedidoId === paladiniPedido);
    ok("el renglón con papel dice que la recepción usa los kilos del papel", !conPapel || conPapel.conPapel === true, json(conPapel));
    const ficha3749 = await ficha(viejoBulto.baseId);
    igual("el chequeo no corrige nada", ficha3749.modoCompraProveedor, "BULTO");
  }
} catch (e) {
  fallas.push(`excepción: ${e?.stack ?? e}`);
  console.log(e);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
for (const f of fallas) console.log(`  ✗ ${f}`);
process.exit(fallas.length ? 1 : 0);
