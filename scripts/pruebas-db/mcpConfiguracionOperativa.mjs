// LA CONFIGURACIÓN OPERATIVA DE PUNTA A PUNTA, CONTRA POSTGRES (2026-12-15,
// corregida el mismo día).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpConfiguracionOperativa.mjs
//
// La regla de Emanuel: cómo es cada producto lo decide quien lo crea, y el
// sistema lo respeta. El defecto de la Mozzarella Paladini (3749) no era una
// configuración "incompatible": crear_producto no la armaba como el
// formulario. Lo que se ejerce, todo por herramienta o por la ruta de la
// pantalla:
//
//   A · EQUIVALENCIA: el mismo alta por el formulario (sus pasos, escritos
//       aparte, y su ruta) y por crear_producto da la misma ficha, columna por
//       columna, en kg, unidad, pack y cajón. Los chisitos —kg, comprados y
//       enviados por bulto, vendidos por kilo— se aceptan por el formulario,
//       por crear_producto y por cambiar_configuracion_operativa. Lo que el
//       formulario rechaza, se rechaza igual por las tres.
//   B · la recepción (el arreglo de #1079, que no se toca): los 14,13 kg del
//       papel entran como 14,13 kg, y la barra recibe 35,63 kg, no 35,63 × 4,4.
//       El 3749 tal cual estaba (kg por bulto, sin peso ni factor) se recibe en
//       kilos desde el 2026-12-15 (`seRecibeEnKilos`), y la herramienta lo
//       deja por pieza con su peso.
//   C · cambiar_configuracion_operativa y su deshacer: dos pasos, solo la
//       ficha, la Bitácora, y lo que no hace (kilo↔unidad con stock, factor,
//       entre unidades, otra empresa, estado cambiado).
//   D · el chequeo renglones_con_kilos_sin_papel sobre lo que dejó el recorrido.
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
const { TEXTO_REGLA, REGLA } = await import("../../lib/productos/configuracionOperativa.js");
const R = {
  crear: await import("../../app/api/productos/crear/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
  obtener: await import("../../app/api/productos/obtener/route.js"),
};
const { fichaConCosto, fichaConFactor, fichaConMargen, fichaConUnidad, fichaDelFormulario, pedidoDeGuardado } = await import(
  "../../lib/productos/formularioDeProducto.js"
);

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
const idDe = async (grupoId, nombre) => (await c.productoBase.findFirst({ where: { grupoId, nombre }, select: { id: true } }))?.id ?? null;
const stockDe = async (baseId, localId) => n((await c.stockLocal.findFirst({ where: { localId, producto: { baseId } }, select: { cantidad: true } }))?.cantidad);

// Lo que distingue a dos altas y no es la ficha: identidad, nombre, códigos y fechas.
const NO_ES_LA_FICHA = new Set(["id", "nombre", "codigo_barra", "codigo_barra_secundario", "sku", "createdAt", "updatedAt"]);
const columnas = async (id) => {
  const b = await c.productoBase.findUnique({ where: { id } });
  return Object.fromEntries(Object.entries(b).filter(([k]) => !NO_ES_LA_FICHA.has(k)).map(([k, v]) => [k, v === null || v === undefined ? null : typeof v === "object" && !(v instanceof Date) ? String(v) : v]));
};
const diferencias = (a, b) => Object.keys({ ...a, ...b }).filter((k) => json(a[k]) !== json(b[k])).map((k) => `${k}: ${json(a[k])} ≠ ${json(b[k])}`);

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
  seccion("A · El alta del chat es el alta del formulario");
  // ═════════════════════════════════════════════════════════════════════════
  const alta = (args) => herramienta("crear_producto", uDep, { localId: dep.id, proveedorId: proveedor.id, precioCosto: 8600, margen: 40, ...args });

  /**
   * Una persona en "Nuevo producto", paso a paso y escrito aparte del MCP: el
   * formulario vacío, el nombre y el proveedor, el tipo de venta, el factor
   * (que la pantalla muestra solo en pack y cajón), los selectores, el costo y
   * el margen; después, lo que manda al guardar, por la ruta de alta.
   */
  async function altaPorElFormulario(nombre, { unidad, factor, selectores = {} }) {
    let f = fichaDelFormulario({ unidad_medida: "unidad", redondeo_100: true });
    f = { ...f, nombre, proveedor_id: proveedor.id };
    f = fichaConUnidad(f, unidad, { esAlta: true });
    if (factor !== undefined) f = fichaConFactor(f, factor);
    f = { ...f, ...selectores };
    f = fichaConCosto(f, 8600);
    f = fichaConMargen(f, 40);
    return comoPantalla(uDep, R.crear, "POST", "/api/productos/crear", { cuerpo: pedidoDeGuardado(f), contexto: enDep });
  }

  const CASOS = [
    { nombre: "kg", unidad: "kg", args: { unidadMedida: "kg" } },
    { nombre: "unidad", unidad: "unidad", args: { unidadMedida: "unidad" } },
    { nombre: "pack", unidad: "pack", factor: 12, args: { unidadMedida: "pack", factorPack: 12 } },
    { nombre: "cajón", unidad: "cajon", factor: 6, args: { unidadMedida: "cajon", factorPack: 6 } },
  ];
  for (const caso of CASOS) {
    const nombreForm = `Formulario ${caso.nombre} ${marca}`;
    const nombreChat = `Chat ${caso.nombre} ${marca}`;
    const porForm = await altaPorElFormulario(nombreForm, { unidad: caso.unidad, factor: caso.factor });
    requerir(`${caso.nombre}: el formulario lo crea`, porForm.status === 200 && porForm.ok, json(porForm).slice(0, 300));
    const porChat = await alta({ nombre: nombreChat, ...caso.args });
    requerir(`${caso.nombre}: crear_producto lo crea`, !porChat.error, porChat.texto.slice(0, 300));
    const a = await columnas(await idDe(grupo.id, nombreForm));
    const b = await columnas(await idDe(grupo.id, nombreChat));
    igual(`${caso.nombre}: la misma ficha, columna por columna (${Object.keys(a).length} columnas)`, diferencias(a, b), []);
  }
  // Lo que se había vuelto distinto: con un pack el formulario deja el pedido
  // por unidad (elige el tipo de venta antes que el factor), y ahora el chat también.
  igual("pack: el pedido queda por unidad, como en el formulario", (await ficha(await idDe(grupo.id, `Chat pack ${marca}`))).modo_pedido, "UNIDAD");

  // Los chisitos: bolsa sellada de 400 g, se compra y se envía por bulto y se
  // vende por kilo en el local.
  const CHISITOS = { modoCompraProveedor: "BULTO", modo_envio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 };
  {
    const porForm = await altaPorElFormulario(`Chisitos formulario ${marca}`, { unidad: "kg", selectores: CHISITOS });
    ok("chisitos: el formulario lo acepta", porForm.status === 200 && porForm.ok, json(porForm).slice(0, 300));
    const porChat = await alta({ nombre: `Chisitos chat ${marca}`, unidadMedida: "kg", modoCompraProveedor: "BULTO", modoEnvio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 });
    ok("chisitos: crear_producto lo acepta", !porChat.error, porChat.texto.slice(0, 300));
    const a = await columnas(await idDe(grupo.id, `Chisitos formulario ${marca}`));
    const b = await columnas(await idDe(grupo.id, `Chisitos chat ${marca}`));
    igual("chisitos: la misma ficha por las dos vías", diferencias(a, b), []);
    const f = await ficha(await idDe(grupo.id, `Chisitos chat ${marca}`));
    igual("chisitos: queda como lo pidió quien lo creó", [f.unidad_medida, f.modoCompraProveedor, f.modo_envio, f.modoVentaDeposito, f.pesoReferenciaKg], ["kg", "BULTO", "SOLO_BULTO", "PESO", 0.4]);
  }
  // Lo que el formulario rechaza se rechaza igual: compra por pieza fuera de
  // kg, y la venta por pieza del depósito fuera de kg.
  {
    const r1 = await altaPorElFormulario(`Pieza en unidad form ${marca}`, { unidad: "unidad", selectores: { modoCompraProveedor: "UNIDAD" } });
    ok("compra por pieza en unidad: la ruta del formulario la rechaza con su texto", r1.status === 400 && r1.error === TEXTO_REGLA[REGLA.PIEZA_SIN_KILO], json(r1));
    const r2 = await alta({ nombre: `Pieza en unidad chat ${marca}`, unidadMedida: "unidad", modoCompraProveedor: "UNIDAD" });
    ok("…y crear_producto, con el mismo texto", r2.error && r2.texto.includes(TEXTO_REGLA[REGLA.PIEZA_SIN_KILO]), r2.texto);
    const r3 = await alta({ nombre: `Gusanitos chat ${marca}`, unidadMedida: "pack", factorPack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true });
    ok("venta por pieza del depósito en un pack: crear_producto la rechaza", r3.error && r3.texto.includes(TEXTO_REGLA[REGLA.PIEZA_FIJA_FUERA_DE_KILO]), r3.texto);
    igual("ninguno dejó un producto", await c.productoBase.count({ where: { grupoId: grupo.id, nombre: { in: [`Pieza en unidad form ${marca}`, `Pieza en unidad chat ${marca}`, `Gusanitos chat ${marca}`] } } }), 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · La recepción: los kilos del papel (#1079)");
  // ═════════════════════════════════════════════════════════════════════════
  // Como las armaría una persona en el formulario: "Por pieza / barra" con su peso.
  const porPieza = async (nombre, peso) => {
    const r = await alta({ nombre: `${nombre} ${marca}`, unidadMedida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: peso });
    requerir(`${nombre} se crea por pieza con peso`, !r.error, r.texto);
    return idDe(grupo.id, `${nombre} ${marca}`);
  };
  const mozzId = await porPieza("Mozzarella", 4.3);
  const barraId = await porPieza("Barra cremac", 4.4);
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
    igual("la mozzarella: 14,13 kg, con decimales", [de(mozzId)?.escala, de(mozzId)?.aIngresar], ["kilos", 14.13]);
    const hecho = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id, confirmacionId: v.datos.confirmacionId });
    requerir("se confirma la recepción de prueba", !hecho.error, hecho.texto.slice(0, 600));
    igual("el stock del depósito sube exactamente los kilos del papel",
      [Math.round(((await stockDe(barraId, dep.id)) - stockAntes.barra) * 1000) / 1000, Math.round(((await stockDe(mozzId, dep.id)) - stockAntes.mozz) * 1000) / 1000],
      [35.63, 14.13]);
    const movs = await c.movimientoStock.findMany({ where: { productoBaseId: { in: [mozzId, barraId] } }, select: { productoBaseId: true, origen: true }, orderBy: { id: "asc" } });
    ok("los dos movimientos son de la recepción", movs.length >= 2 && movs.slice(-2).every((m) => /RECEPCION|COMPRA/.test(String(m.origen))), json(movs));
    ok("el costo por kilo queda en el del papel", (await ficha(mozzId)).precio_costo === 8600, json(await ficha(mozzId)));
  }
  // El 3749 de producción: kg + compra por bulto, sin peso. Se ve en bultos;
  // con la herramienta, en kilos.
  const paladini = await sembrada("Mozzarella Paladini", { unidad_medida: "kg", modoCompraProveedor: "BULTO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD", modoVentaDeposito: "PESO" });
  let paladiniPedido = null;
  {
    // Una ficha así se edita sin problema: el formulario la acepta.
    const r = await herramienta("editar_producto", uDep, { localId: dep.id, productoId: paladini.baseId, nombre: `Mozzarella Paladini ${marca} (renombrada)` });
    ok("editar una ficha kg por bulto no se bloquea", !r.error, r.texto.slice(0, 300));
    const leida = await comoPantalla(uDep, R.obtener, "GET", `/api/productos/obtener?id=${paladini.baseId}`, { contexto: enDep });
    requerir("la ficha se lee como la lee la pantalla", leida.status === 200 && !!leida.item, json(leida).slice(0, 300));
    const cuerpo = pedidoDeGuardado({ ...fichaDelFormulario(leida.item), modo_envio: "MIXTO" }, { puedeEditarCosto: true });
    const r2 = await comoPantalla(uDep, R.editar, "PUT", `/api/productos/editar/${paladini.baseId}`, { params: { id: String(paladini.baseId) }, contexto: enDep, cuerpo });
    ok("ni cambiarle el envío desde la pantalla", r2.status === 200 && r2.ok, json(r2).slice(0, 300));
    igual("y se guardó", (await ficha(paladini.baseId)).modo_envio, "MIXTO");
    const cod = await codigoDe(paladini.baseId);
    paladiniPedido = await preparar([{ descripcion: "MOZZARELLA PALADINI", codigo: cod, cantidad: 14.13, precio: 8600, subtotal: 121518 }], `${marca}-2`);
    const antes = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: paladiniPedido });
    const r0 = renglonesDe(antes).find((x) => x.productoId === paladini.baseId);
    // Hasta el 2026-12-15 esta ficha (kg, compra por bulto, sin peso ni
    // factor) se veía en bultos enteros y los 14,13 se rechazaban al cerrar.
    // Decidido por Emanuel tras la #1074: se recibe EN KILOS, con decimales
    // (`seRecibeEnKilos`). Lo que entra al stock es el mismo número.
    igual("con la ficha por bulto sin peso ni factor, la recepción la lee en kilos (la #1074)", [r0?.cantidad?.escala, r0?.cantidad?.aIngresar], ["kilos", 14.13]);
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
    ok("(la recepción sigue sin confirmar)", (await c.pedidoProveedor.findUnique({ where: { id: paladiniPedido } })).estado !== "RECIBIDO");
  }
  // Los chisitos por la herramienta: una pieza con stock pasa a comprarse y
  // enviarse por bulto. Es la misma familia, así que se permite.
  {
    const { vista, hecho } = await cambiar(uDep, { productoId: mozzId, modoCompraProveedor: "BULTO", modoEnvio: "SOLO_BULTO", pesoReferenciaKg: 0.4 });
    requerir("chisitos: cambiar_configuracion_operativa lo acepta, con stock", hecho && !hecho.error, vista.texto);
    const f = await ficha(mozzId);
    igual("queda tal cual lo pidió", [f.modoCompraProveedor, f.modo_envio, f.pesoReferenciaKg], ["BULTO", "SOLO_BULTO", 0.4]);
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion: hecho.datos.operacion });
    requerir("y se deshace", des.hecho && !des.hecho.error, des.vista.texto);
    const g = await ficha(mozzId);
    igual("vuelve a la pieza de 4,3 kg", [g.modoCompraProveedor, g.modo_envio, g.pesoReferenciaKg], ["UNIDAD", "SOLO_UNIDAD", 4.3]);
  }
  // Un cambio y su deshacer, con la Bitácora.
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
  // Lo que no hace.
  {
    const aUnidad = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: mozzId, unidadMedida: "unidad" });
    ok("kilo → unidad con stock se rechaza y dice qué hacer", aUnidad.error && /cambia qué significa el stock/.test(aUnidad.texto) && /contar_stock/.test(aUnidad.texto) && /cambiar_presentacion/.test(aUnidad.texto), aUnidad.texto);
    const pack = await sembrada("Crema pack", { unidad_medida: "pack", factor_pack: 24, modo_pedido: "BULTO" }, { stock: 72 });
    const pieza = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: pack.baseId, modoCompraProveedor: "UNIDAD" });
    ok("compra por pieza en un pack: la regla del formulario, con su texto", pieza.error && pieza.texto.includes(TEXTO_REGLA[REGLA.PIEZA_SIN_KILO]), pieza.texto);
    const factor = await herramienta("cambiar_configuracion_operativa", uDep, { localId: dep.id, productoId: pack.baseId, factorPack: 12 });
    ok("el factor va por cambiar_presentacion", factor.error && /cambiar_presentacion/.test(factor.texto), factor.texto);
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
  // Unidad → kilo sin stock ni pendientes: se permite, y hace lo que el
  // formulario al elegir "Kg" en una edición. Sin molde: lo demás lo pide quien cambia.
  {
    const u = await sembrada("Queso en hormas", { unidad_medida: "unidad", factor_pack: 1, modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" });
    const r = await cambiar(uDep, { productoId: u.baseId, unidadMedida: "kg" });
    requerir("unidad → kilo sin stock ni pendientes se permite, sin pedir nada más", r.hecho && !r.hecho.error, r.vista.texto);
    const f = await ficha(u.baseId);
    igual("queda kg con lo demás como lo deja el formulario", [f.unidad_medida, f.modoCompraProveedor, f.pesoReferenciaKg, f.modo_pedido, f.modo_envio], ["kg", "BULTO", null, "UNIDAD", "SOLO_UNIDAD"]);
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion: r.hecho.datos.operacion });
    requerir("y se deshace", des.hecho && !des.hecho.error, des.vista.texto);
    const g = await ficha(u.baseId);
    igual("vuelve a unidad tal cual", [g.unidad_medida, g.factor_pack, g.modoCompraProveedor, g.pesoReferenciaKg], ["unidad", 1, "BULTO", null]);
  }
  // La migración de la Paladini se puede volver atrás: es una configuración
  // que el formulario acepta, y quien la pide decide.
  {
    const des = await enDos("deshacer_cambio_configuracion_operativa", uDep, { localId: dep.id, operacion });
    requerir("deshacer el arreglo de la Paladini se permite", des.hecho && !des.hecho.error, des.vista.texto);
    igual("vuelve a kg por bulto", [(await ficha(paladini.baseId)).modoCompraProveedor, (await ficha(paladini.baseId)).pesoReferenciaKg], ["BULTO", null]);
  }
  igual("costo y precio de la mozzarella intactos", [(await ficha(mozzId)).precio_costo, (await ficha(mozzId)).margen], [8600, 40]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · El chequeo renglones_con_kilos_sin_papel");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Un pedido abierto de la barra con 12,5 y sin papel.
    const plBarra = await c.productoLocal.findFirst({ where: { baseId: barraId, localId: dep.id } });
    const ped = await c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO", detalles: { create: [{ productoLocalId: plBarra.id, cantidad: 12.5, unidad: "UNIDAD" }] } },
    });
    const r = await herramienta("ejecutar_chequeos_salud", uDep, { localId: dep.id, chequeo: "renglones_con_kilos_sin_papel", tamanioPagina: 200 });
    requerir("el chequeo corre", !r.error && Array.isArray(r.datos?.registros), r.texto.slice(0, 400));
    const regs = r.datos.registros;
    ok("ningún registro es una ficha", regs.every((x) => x.detalleId != null), json(regs));
    const barra = regs.find((x) => x.pedidoId === ped.id);
    ok("lista el renglón de 12,5 sin papel y dice cuánto ingresaría", barra && barra.conPapel === false && /12\.5 × 4\.4/.test(barra.loArregla), json(regs));
    // Hasta el 2026-12-31 la listaba. Sin peso ni factor se recibe en kilos, y
    // un papel con 14,13 no cuenta piezas: el chequeo pregunta con la misma
    // función que la recepción, que la lee en kilos (arriba, la #1074).
    ok("no lista el de la Paladini otra vez por bulto: la recepción toma los 14,13 como kilos", regs.every((x) => x.pedidoId !== paladiniPedido), json(regs));
    const leida = renglonesDe(await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: paladiniPedido })).find((x) => x.productoId === paladini.baseId);
    igual("y es verdad: sigue leyendo 14,13 kg", [leida?.cantidad?.escala, leida?.cantidad?.aIngresar], ["kilos", 14.13]);
    ok("no lista la recepción ya confirmada ni los chisitos", regs.every((x) => x.productoId === barraId), json(regs));
    igual("el chequeo no corrige nada", (await ficha(paladini.baseId)).modoCompraProveedor, "BULTO");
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
