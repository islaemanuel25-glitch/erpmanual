// LA HISTORIA DEL PRECIO DE VENTA Y DESHACER UN CAMBIO DE COSTO Y PRECIO,
// CONTRA POSTGRES (tanda 10 del relevamiento, 2026-12-06).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/historialDePrecios.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
//   1. un cambio SUELTO desde la pantalla (el formulario, por la ruta de
//      editar): la historia del precio de venta y el libro de costos guardan
//      antes, después, usuario, origen PANTALLA y la operación `editor:…`; la
//      venta que recalcula la propagación por margen queda RECALCULO_MARGEN con
//      la MISMA operación;
//   2. un MASIVO (Actualización de precios): origen MASIVO, operación
//      `masivo:<id>`, usuario; y `PrecioUpdateItem` guarda el anterior de la
//      base aunque el cuerpo mande otro;
//   3. consultar_historial_precios coincide fila por fila con lo escrito, y no
//      muestra lo de otro local;
//   4. deshacer el suelto (deshacer_cambio_precio): la previsualización no
//      escribe; al confirmar vuelven costo y venta de la ficha, del depósito y
//      de cada local —con el margen de cada uno y el redondeo a 100—, con
//      origen DESHACER, y la Bitácora con origen MCP;
//   5. deshacer el masivo: una confirmación vencida no aplica; un estado
//      cambiado entre la previsualización y la confirmación no aplica; un
//      producto tocado después se saltea y se informa; la confirmación
//      reenviada no aplica;
//   6. un local no deshace en otro.
//
// La siembra —grupo, depósito, locales, roles, usuarios, proveedor, productos—
// va directo, como en `mcpAnulaciones.mjs`. Cada CAMBIO DE PRECIO va por el
// código de la app: la ruta de editar con el cuerpo que arma el formulario, la
// de Actualización de precios y las herramientas del MCP.
//
// NO DESMONTA: la historia no se borra (triggers). Las ubicaciones se apagan
// al final.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-historial-precios-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { HERRAMIENTAS } = await import("../../lib/mcp/herramientas.js");
const { HERRAMIENTAS_ESCRITURA } = await import("../../lib/mcp/herramientasEscritura.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { fichaConCosto, fichaConMargen, fichaDelFormulario, pedidoDeGuardado } = await import("../../lib/productos/formularioDeProducto.js");
const { MOTIVO_SALTEO, TEXTO_SALTEO, TEXTO_CONSERVA_CAMPO = {} } =await import("../../lib/precios/historialDePrecios.js");
const { operacionDeshacer } = await import("../../lib/precios/contextoDePrecio.js");

const R = {
  obtener: await import("../../app/api/productos/obtener/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
  apply: await import("../../app/api/productos/precios/apply/route.js"),
  previa: await import("../../app/api/productos/precios/deshacer/route.js"),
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
const json = (x) => JSON.stringify(x, (k, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
// Las herramientas como las publica el servidor (desde el 2026-12-07, las de
// dos pasos separadas en previsualizar_<nombre> y <nombre>: `lib/mcp/dosPasos.js`).
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
/** Como un cliente: una de dos pasos sin confirmacionId se previsualiza con su previsualizar_<nombre>. */
const publicada = (nombre, args) => (!args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre);
const n2 = (v) => (v === null || v === undefined ? null : Number(v));

/** Corre una herramienta como el usuario, igual que el servidor MCP. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada(nombre, args)], args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la cookie de sesión y la Bitácora volcada. */
// Con `auditoria` ({ origen, operacionDePrecio }): como la llama el MCP
// (`llamarRuta`), volcando la Bitácora a mano porque `after()` no corre fuera
// de Next. Por eso la Bitácora de una herramienta se mira así y no por
// `herramienta()`.
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, parametros = {}, contexto = null, auditoria = {} } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const url = new URL(ruta, ORIGEN);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(url, { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  }, auditoria);
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

async function vencerUltima(nombre, usuario) {
  const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: nombre, usuarioId: usuario.id }, orderBy: { id: "desc" } });
  await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
}

const marca = `ci-hist-precios-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  for (const l of [dep, localA, localB]) {
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  }
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const rolEnc = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: ["productos.ver", "productos.editar"] } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uA = await usuario("encargado-a", rolEnc.id, localA.id);
  const uB = await usuario("encargado-b", rolEnc.id, localB.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora` } });

  // Productos del depósito: costo 1000, margen 30 y redondeo a 100 → venta
  // 1300. Cada ubicación con el mismo costo y venta; el local B con margen
  // propio de 50 (venta 1500), para ver que la regla de cada ubicación se
  // respeta al volver.
  // `costoEnUbicaciones: null`: las ubicaciones heredan el costo de la ficha.
  // `enA`: la fila del local A tal cual (null en un campo = hereda de la ficha).
  async function producto(nombre, { costoEnUbicaciones = 1000, enA = null } = {}) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        unidad_medida: "unidad", precio_costo: 1000, precio_venta: 1300, margen: 30, redondeo_100: true, activo: true,
      },
    });
    const pl = {};
    for (const [l, venta, margen] of [[dep, 1300, null], [localA, 1300, null], [localB, 1500, 50]]) {
      const fila = l.id === localA.id && enA ? enA : { precio_costo: costoEnUbicaciones, precio_venta: venta, margen };
      pl[l.id] = (await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, activo: true, ...fila } })).id;
    }
    return { id: base.id, nombre: base.nombre, pl };
  }
  const P1 = await producto("Galletitas");
  const P2 = await producto("Yerba", { costoEnUbicaciones: null });
  const P3 = await producto("Azúcar");
  const P4 = await producto("Fideos");
  // El local A hereda todo de la ficha: precio, margen y costo en NULL.
  const P5 = await producto("Arroz", { enA: { precio_costo: null, precio_venta: null, margen: null } });
  // El local A tiene precio y margen propios, y hereda el costo. Margen 55 con
  // redondeo: 1550 → 1600. Recalculado desde la venta daría 60, así que volver
  // a 55 prueba que el margen sale de la historia.
  const P6 = await producto("Polenta", { enA: { precio_costo: null, precio_venta: 1600, margen: 55 } });

  /** Costo y venta de la ficha y de cada ubicación. */
  async function precios(p) {
    const b = await c.productoBase.findUnique({ where: { id: p.id }, select: { precio_costo: true, precio_venta: true, margen: true } });
    const pls = await c.productoLocal.findMany({ where: { baseId: p.id }, select: { localId: true, precio_costo: true, precio_venta: true } });
    const de = (l) => pls.find((x) => x.localId === l.id);
    return {
      base: [n2(b.precio_costo), n2(b.precio_venta), n2(b.margen)],
      dep: [n2(de(dep).precio_costo), n2(de(dep).precio_venta)],
      A: [n2(de(localA).precio_costo), n2(de(localA).precio_venta)],
      B: [n2(de(localB).precio_costo), n2(de(localB).precio_venta)],
    };
  }
  /** El margen de cada ubicación (null = hereda el de la ficha). */
  async function margenes(p) {
    const pls = await c.productoLocal.findMany({ where: { baseId: p.id }, select: { localId: true, margen: true } });
    const de = (l) => n2(pls.find((x) => x.localId === l.id).margen);
    return { dep: de(dep), A: de(localA), B: de(localB) };
  }
  /** La fila del local A, cruda: un null es que hereda. */
  const filaDeA = async (p) => {
    const f = await c.productoLocal.findUnique({ where: { id: p.pl[localA.id] }, select: { precio_costo: true, precio_venta: true, margen: true } });
    return { costo: n2(f.precio_costo), venta: n2(f.precio_venta), margen: n2(f.margen) };
  };
  const ids = [P1.id, P2.id, P3.id, P4.id, P5.id, P6.id];
  /** Lo que un deshacer podría tocar: las tres historias y los precios. */
  async function foto() {
    const [v, cb, cu] = await Promise.all([
      c.precioVentaVersion.count({ where: { productoBaseId: { in: ids } } }),
      c.costoBaseVersion.count({ where: { productoBaseId: { in: ids } } }),
      c.costoUbicacionVersion.count({ where: { productoBaseId: { in: ids } } }),
    ]);
    return json({ v, cb, cu, p: await Promise.all([P1, P2, P3, P4].map(precios)), m: await Promise.all([P1, P2, P3, P4, P5, P6].map(margenes)) });
  }
  const ventaDe = (p, extra = {}) => c.precioVentaVersion.findMany({ where: { productoBaseId: p.id, ...extra }, orderBy: { version: "asc" } });
  igual("la siembra deja la venta de cada producto en 1300 (y 1500 en el local B)", await precios(P1), { base: [1000, 1300, 30], dep: [1000, 1300], A: [1000, 1300], B: [1000, 1500] });
  {
    const altas = await ventaDe(P1);
    igual("las altas ya dejan su primera versión de venta: la ficha y las tres ubicaciones, sin antes", altas.map((v) => [v.productoLocalId === null ? "general" : v.localId, n2(v.precioAntes), n2(v.precioDespues), v.origen]), [
      ["general", null, 1300, "SIN_ORIGEN"], [dep.id, null, 1300, "SIN_ORIGEN"], [localA.id, null, 1300, "SIN_ORIGEN"], [localB.id, null, 1500, "SIN_ORIGEN"],
    ]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · un cambio suelto desde la pantalla");
  // ═════════════════════════════════════════════════════════════════════════
  // Lo que hace el formulario: lee la ficha, cambia el costo como al tipear
  // (con el margen 30 la venta sale de ahí) y guarda por la ruta de editar.
  {
    const leido = await comoPantalla(uAdmin, R.obtener, "GET", "/api/productos/obtener", { parametros: { id: P1.id }, contexto: enDep });
    requerir("la pantalla lee la ficha", leido.ok === true, json(leido));
    const ficha = fichaConCosto(fichaDelFormulario(leido.item), 1234);
    const g = await comoPantalla(uAdmin, R.editar, "PUT", `/api/productos/editar/${P1.id}`, { params: { id: String(P1.id) }, cuerpo: pedidoDeGuardado(ficha, { puedeEditarCosto: leido.puedeEditarCosto !== false }), contexto: enDep });
    requerir("guarda", g.ok === true, json(g));
  }
  // 1234 × 1,3 = 1604,2 → 1700 con el redondeo; el local B, con su margen de
  // 50: 1851 → 1900.
  igual("costo 1234: la ficha y el depósito a 1700, el local A a 1700 y el B a 1900", await precios(P1), { base: [1234, 1700, 30], dep: [1234, 1700], A: [1234, 1700], B: [1234, 1900] });
  const vSuelto = (await ventaDe(P1)).slice(4);
  const opSuelto = vSuelto[0]?.operacion;
  ok("la operación del suelto es del editor", /^editor:[0-9a-f-]{36}$/.test(opSuelto ?? ""), json(opSuelto));
  // La última es la alineación del editor sobre el depósito: no cambia el
  // precio, pero le escribe el margen de la ficha (antes heredaba, NULL). La
  // historia lo guarda porque es lo que descuelga a una ubicación.
  igual(
    "la historia de la venta: la ficha PANTALLA y cada ubicación RECALCULO_MARGEN, con antes, después, margen, el usuario y la misma operación",
    vSuelto.map((v) => [v.productoLocalId === null ? "general" : v.localId, n2(v.precioAntes), n2(v.precioDespues), n2(v.margenAntes), n2(v.margenDespues), v.origen, v.usuarioId, v.operacion === opSuelto]),
    [
      ["general", 1300, 1700, 30, 30, "PANTALLA", uAdmin.id, true],
      [dep.id, 1300, 1700, null, null, "RECALCULO_MARGEN", uAdmin.id, true],
      [localA.id, 1300, 1700, null, null, "RECALCULO_MARGEN", uAdmin.id, true],
      [localB.id, 1500, 1900, 50, 50, "RECALCULO_MARGEN", uAdmin.id, true],
      [dep.id, 1700, 1700, null, 30, "PANTALLA", uAdmin.id, true],
    ]
  );
  {
    const cb = await c.costoBaseVersion.findFirst({ where: { productoBaseId: P1.id }, orderBy: { version: "desc" } });
    igual("el libro de costos: la ficha con el usuario, la operación y EDICION_PRODUCTO", [n2(cb.precioCosto), cb.usuarioId, cb.operacion === opSuelto, cb.origen], [1234, uAdmin.id, true, "EDICION_PRODUCTO"]);
    const cu = await c.costoUbicacionVersion.findMany({ where: { productoBaseId: P1.id, operacion: opSuelto }, orderBy: { version: "asc" } });
    igual("y cada ubicación, también con usuario y operación", cu.map((x) => [x.localId, n2(x.precioCosto), x.usuarioId]).sort((a, b) => a[0] - b[0]), [dep.id, localA.id, localB.id].sort((a, b) => a - b).map((l) => [l, 1234, uAdmin.id]));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · un masivo (Actualización de precios)");
  // ═════════════════════════════════════════════════════════════════════════
  // P2 y P3: costo 1100 y venta 2000. Para la yerba el cuerpo manda un costo
  // anterior que NO es el de la base (1): el historial guarda el de la base.
  // Sus ubicaciones heredan el costo (null), así que lo siguen igual; las del
  // azúcar lo tienen escrito y la ruta solo las mueve si coincide con el
  // anterior que manda la pantalla, que para él es el verdadero.
  const masivo = await comoPantalla(uAdmin, R.apply, "POST", "/api/productos/precios/apply", {
    contexto: enDep,
    cuerpo: {
      localId: dep.id, proveedorId: proveedor.id, metodo: "MANUAL", pricingMode: "SET_VENTA",
      items: [[P2, 1], [P3, 1000]].map(([p, costoAnterior]) => ({ productoBaseId: p.id, costoAnterior, costoNuevo: 1100, ventaAnterior: 1300, ventaNueva: 2000 })),
    },
  });
  requerir("el masivo se aplica", masivo.ok === true && masivo.applied === 2, json(masivo));
  const opMasivo = `masivo:${masivo.updateId}`;
  igual("la ficha y los locales que tenían el precio anterior quedan a 2000; el B, con el suyo, no", await precios(P2), { base: [1100, 2000, 30], dep: [1100, 2000], A: [1100, 2000], B: [1100, 1500] });
  {
    const v = await ventaDe(P2, { operacion: opMasivo });
    igual("la historia de la venta: MASIVO, el usuario y la operación masivo:<id>", v.map((x) => [x.productoLocalId === null ? "general" : x.localId, n2(x.precioAntes), n2(x.precioDespues), x.origen, x.usuarioId]), [
      ["general", 1300, 2000, "MASIVO", uAdmin.id], [dep.id, 1300, 2000, "MASIVO", uAdmin.id], [localA.id, 1300, 2000, "MASIVO", uAdmin.id],
    ]);
    const cb = await c.costoBaseVersion.findFirst({ where: { productoBaseId: P2.id }, orderBy: { version: "desc" } });
    igual("el libro de costos, con usuario y operación", [n2(cb.precioCosto), cb.usuarioId, cb.operacion, cb.origen], [1100, uAdmin.id, opMasivo, "ACTUALIZACION_MASIVA_PRECIOS"]);
    const items = await c.precioUpdateItem.findMany({ where: { precioUpdateId: masivo.updateId }, orderBy: { productoBaseId: "asc" } });
    igual("PrecioUpdateItem guarda el costo y la venta anteriores DE LA BASE, no los del cuerpo", items.map((i) => [n2(i.costoAnterior), n2(i.ventaAnterior)]), [[1000, 1300], [1000, 1300]]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · consultar_historial_precios coincide con lo escrito");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const h = await herramienta("consultar_historial_precios", uAdmin, { productoId: P1.id, localId: dep.id });
    requerir("contesta", !h.error && h.datos?.ok, h.texto);
    const venta = (await c.precioVentaVersion.findMany({ where: { productoBaseId: P1.id, OR: [{ productoLocalId: null }, { localId: dep.id }] } }))
      .map((v) => [String(v.version), n2(v.precioAntes), n2(v.precioDespues), v.origen, v.operacion, v.usuarioId]).sort();
    igual("la venta: las mismas filas, con antes, después, origen, operación y quién", h.datos.cambios.filter((x) => x.campo === "venta").map((x) => [x.version, x.antes, x.despues, x.origen, x.operacion, x.quien?.id ?? null]).sort(), venta);
    // El alta cuenta como el primer cambio: el costo con el que nació, sin antes.
    const costo = (await c.costoBaseVersion.findMany({ where: { productoBaseId: P1.id, OR: [{ tipo: "ALTA" }, { tipo: "CAMBIO", camposCambiados: { has: "precio_costo" } }] } }))
      .map((v) => [String(v.version), n2(v.precioCosto), v.origen, v.operacion, v.usuarioId]).sort();
    igual("el costo general: el alta y los cambios del libro, con el después que guardó", h.datos.cambios.filter((x) => x.campo === "costo" && x.alcance === "general").map((x) => [x.version, x.despues, x.origen, x.operacion, x.quien?.id ?? null]).sort(), costo);
    const deSuelto = h.datos.cambios.find((x) => x.campo === "costo" && x.alcance === "general" && x.operacion === opSuelto);
    igual("el antes del costo es la versión anterior del libro, y dice quién con nombre", [deSuelto?.antes, deSuelto?.despues, deSuelto?.quien?.nombre], [1000, 1234, uAdmin.nombre]);
    ok("no muestra nada de otro local", h.datos.cambios.every((x) => x.alcance === "general" || x.localId === dep.id), json(h.datos.cambios.filter((x) => x.localId && x.localId !== dep.id)));
    const hB = await herramienta("consultar_historial_precios", uB, { productoId: P1.id });
    ok("el encargado del local B ve lo general y lo suyo", !hB.error && hB.datos.cambios.some((x) => x.localId === localB.id) && hB.datos.cambios.every((x) => x.alcance === "general" || x.localId === localB.id), hB.texto.slice(0, 300));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · deshacer el suelto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await foto();
    const p = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: opSuelto, localId: dep.id, motivo: "me equivoqué de costo" });
    requerir("previsualiza", !p.error && p.datos?.previsualizacion === true && p.datos.confirmacionId, p.texto);
    igual("muestra el actual y al que vuelve, con el margen", p.datos.seDeshace.map((i) => [i.productoId, i.actual, i.vuelveA, i.tocaCosto]), [[P1.id, { costo: 1234, venta: 1700, margen: 30 }, { costo: 1000, venta: 1300, margen: 30 }, true]]);
    igual(
      "y por ubicación si vuelve a heredar de la ficha o a lo propio: el depósito vuelve a heredar el margen que le escribió la alineación",
      p.datos.seDeshace[0].ubicaciones.map((u) => [u.localId, u.venta, u.margen, u.costo]),
      [[dep.id, "PROPIO", "HEREDA_DE_LA_FICHA", "PROPIO"], [localA.id, "PROPIO", "HEREDA_DE_LA_FICHA", "PROPIO"], [localB.id, "PROPIO", "PROPIO", "PROPIO"]]
    );
    ok("con un texto para mostrar", /heredar el margen de la ficha/.test(p.datos.seDeshace[0].ubicaciones[0].texto ?? ""), json(p.datos.seDeshace[0].ubicaciones[0]));
    igual("la previsualización no escribe nada", await foto(), antes);
    const a = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: opSuelto, localId: dep.id, motivo: "me equivoqué de costo", confirmacionId: p.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true && a.datos.ok === true, a.texto);
    igual("vuelven costo y venta: la ficha con margen 30, el depósito y A a 1300, el B a 1500 con su margen", await precios(P1), { base: [1000, 1300, 30], dep: [1000, 1300], A: [1000, 1300], B: [1000, 1500] });
    const opDeshacer = a.datos.operacion;
    ok("el deshacer tiene su propia operación", /^deshacer:[0-9a-f-]{36}$/.test(opDeshacer ?? ""), json(opDeshacer));
    const v = await ventaDe(P1, { operacion: opDeshacer });
    // Desde la auditoría sobre 10530898 el deshacer escribe cada fila directo,
    // sin el editor: una versión por fila, todas DESHACER (antes eran las
    // ubicaciones RECALCULO_MARGEN, por la propagación del editor, que es
    // justo lo que pisaba los precios propios). El depósito vuelve a heredar
    // el margen en la misma escritura.
    const enOrden = (filas) => filas.map((f) => JSON.stringify(f)).sort();
    igual(
      "y su historia: una versión DESHACER por fila —la ficha y cada ubicación—, y el depósito vuelve a heredar el margen",
      enOrden(v.map((x) => [x.productoLocalId === null ? "general" : x.localId, n2(x.precioAntes), n2(x.precioDespues), n2(x.margenAntes), n2(x.margenDespues), x.origen, x.usuarioId])),
      enOrden([
        ["general", 1700, 1300, 30, 30, "DESHACER", uAdmin.id],
        [dep.id, 1700, 1300, 30, null, "DESHACER", uAdmin.id],
        [localA.id, 1700, 1300, null, null, "DESHACER", uAdmin.id],
        [localB.id, 1900, 1500, 50, 50, "DESHACER", uAdmin.id],
      ])
    );
    igual("el margen de cada ubicación queda como antes del cambio: depósito y A heredan, B el suyo", await margenes(P1), { dep: null, A: null, B: 50 });
    const cb = await c.costoBaseVersion.findFirst({ where: { productoBaseId: P1.id }, orderBy: { version: "desc" } });
    igual("el libro de costos: DESHACER_CAMBIO_PRECIO, con usuario y la operación del deshacer", [n2(cb.precioCosto), cb.origen, cb.usuarioId, cb.operacion], [1000, "DESHACER_CAMBIO_PRECIO", uAdmin.id, opDeshacer]);
    const llamada = await c.mcpLlamada.findFirst({ where: { herramienta: "deshacer_cambio_precio", usuarioId: uAdmin.id }, orderBy: { id: "desc" } });
    igual("el registro del MCP guarda la llamada con el motivo y la operación del deshacer", [llamada?.ok, llamada?.argumentos?.motivo, llamada?.resultado?.operacion], [true, "me equivoqué de costo", opDeshacer]);
    // Deshecho, el suelto ya no se puede deshacer otra vez: el deshacer es un
    // cambio posterior. Sin nada que deshacer el chat recibe solo el texto del
    // error, así que el porqué va adentro.
    const otra = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: opSuelto, localId: dep.id });
    igual("deshacerlo de nuevo: nada que deshacer, y el texto dice por qué", [otra.error, otra.texto.includes(TEXTO_SALTEO[MOTIVO_SALTEO.POSTERIOR])], [true, true]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · deshacer el masivo: confirmaciones y un producto tocado después");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { operacion: opMasivo, localId: dep.id };
    // Vencida.
    const p1 = await herramienta("deshacer_cambio_precio", uAdmin, args);
    requerir("previsualiza los dos", !p1.error && p1.datos?.seDeshace?.length === 2, p1.texto);
    igual("cada uno vuelve a costo 1000, venta 1300 y margen 30", p1.datos.seDeshace.map((i) => i.vuelveA), [{ costo: 1000, venta: 1300, margen: 30 }, { costo: 1000, venta: 1300, margen: 30 }]);
    igual(
      "la yerba: sus ubicaciones heredaban el costo de la ficha, y la previsualización dice que lo vuelven a heredar",
      p1.datos.seDeshace.find((i) => i.productoId === P2.id).ubicaciones.map((u) => [u.localId, u.costo]),
      [[dep.id, "HEREDA_DE_LA_FICHA"], [localA.id, "HEREDA_DE_LA_FICHA"], [localB.id, "HEREDA_DE_LA_FICHA"]]
    );
    await vencerUltima("deshacer_cambio_precio", uAdmin);
    const antesVencida = await foto();
    const v = await herramienta("deshacer_cambio_precio", uAdmin, { ...args, confirmacionId: p1.datos.confirmacionId });
    igual("una confirmación vencida no aplica", [v.error, v.texto], [true, MOTIVO_CONFIRMACION.VENCIDA]);
    igual("y no escribe", await foto(), antesVencida);

    // Estado cambiado: entre la previsualización y la confirmación, alguien
    // cambia el precio del azúcar.
    const p2 = await herramienta("deshacer_cambio_precio", uAdmin, args);
    requerir("previsualiza de nuevo", !p2.error && p2.datos?.confirmacionId, p2.texto);
    const cambio = await herramienta("cambiar_precio_venta", uAdmin, { productoId: P3.id, precioVenta: 2500, localId: dep.id });
    requerir("alguien cambia el precio del azúcar", !cambio.error, cambio.texto);
    const antesCambiado = await foto();
    const x = await herramienta("deshacer_cambio_precio", uAdmin, { ...args, confirmacionId: p2.datos.confirmacionId });
    igual("con el estado cambiado no aplica", [x.error, x.texto.startsWith(MOTIVO_CONFIRMACION.CAMBIO)], [true, true], x.texto);
    igual("y no escribe", await foto(), antesCambiado);

    // Ahora: la yerba se deshace, el azúcar se saltea y se informa.
    const p3 = await herramienta("deshacer_cambio_precio", uAdmin, args);
    requerir("previsualiza", !p3.error && p3.datos?.confirmacionId, p3.texto);
    igual("la yerba se deshace; el azúcar se saltea por el cambio posterior, que dice quién y por dónde", [
      p3.datos.seDeshace.map((i) => i.productoId),
      p3.datos.seSaltean.map((s) => [s.productoId, s.motivo, s.posterior?.origen, s.posterior?.quien?.id]),
    ], [[P2.id], [[P3.id, MOTIVO_SALTEO.POSTERIOR, "MCP", uAdmin.id]]]);
    const a = await herramienta("deshacer_cambio_precio", uAdmin, { ...args, confirmacionId: p3.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true, a.texto);
    // El costo de las ubicaciones vuelve a NULL: heredan otra vez el de la ficha.
    igual("la yerba vuelve en la ficha y en cada ubicación, que vuelve a heredar el costo", await precios(P2), { base: [1000, 1300, 30], dep: [null, 1300], A: [null, 1300], B: [null, 1500] });
    igual("el azúcar conserva el cambio posterior", (await precios(P3)).base.slice(0, 2), [1100, 2500]);
    igual("y la respuesta informa el salteado", a.datos.seSaltean.map((s) => s.productoId), [P3.id]);

    // Reenviada.
    const antesReenvio = await foto();
    const r = await herramienta("deshacer_cambio_precio", uAdmin, { ...args, confirmacionId: p3.datos.confirmacionId });
    igual("la confirmación reenviada no aplica", [r.error, r.texto], [true, MOTIVO_CONFIRMACION.USADA]);
    igual("y no escribe", await foto(), antesReenvio);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · un local no deshace en otro");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // El local A pone su propio precio a los fideos: un override suyo.
    const g = await herramienta("cambiar_precio_venta", uA, { productoId: P4.id, precioVenta: 1800 });
    requerir("el local A cambia su precio", !g.error, g.texto);
    const fila = (await ventaDe(P4)).at(-1);
    igual("la historia: la ubicación A, origen MCP, el encargado de A", [fila.localId, n2(fila.precioAntes), n2(fila.precioDespues), fila.origen, fila.usuarioId], [localA.id, 1300, 1800, "MCP", uA.id]);
    const op = fila.operacion;
    const antes = await foto();
    const b = await herramienta("deshacer_cambio_precio", uB, { operacion: op });
    igual("desde el local B no hay nada que deshacer: el cambio fue en otro local, y lo dice", [b.error, /nada que deshacer/.test(b.texto), /otros locales/.test(b.texto)], [true, true, true], b.texto);
    const bEnA = await herramienta("deshacer_cambio_precio", uB, { operacion: op, localId: localA.id });
    ok("y el encargado de B no puede pedirlo en el local A", bEnA.error && !/confirmacionId/.test(bEnA.texto), bEnA.texto);
    igual("nada se escribió", await foto(), antes);
    const p = await herramienta("deshacer_cambio_precio", uA, { operacion: op });
    requerir("el local A sí lo previsualiza", !p.error && p.datos?.confirmacionId, p.texto);
    igual("solo su precio: el costo lo administra el depósito", p.datos.seDeshace.map((i) => [i.actual, i.vuelveA, i.tocaCosto]), [[{ costo: 1000, venta: 1800, margen: 80 }, { costo: 1000, venta: 1300, margen: 30 }, false]]);
    igual("y solo su ubicación: precio propio, margen heredado", p.datos.seDeshace[0].ubicaciones.map((u) => [u.localId, u.venta, u.margen]), [[localA.id, "PROPIO", "HEREDA_DE_LA_FICHA"]]);
    const a = await herramienta("deshacer_cambio_precio", uA, { operacion: op, confirmacionId: p.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true, a.texto);
    igual("vuelve el precio del local A; la ficha y los otros no se tocan", await precios(P4), { base: [1000, 1300, 30], dep: [1000, 1300], A: [1000, 1300], B: [1000, 1500] });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · la Bitácora del deshacer, y la operación solo la pone el MCP");
  // ═════════════════════════════════════════════════════════════════════════
  // La misma escritura que hace `deshacer_cambio_precio` por cada producto: la
  // ruta de editar dentro de `conAuditoriaPropia` con origen MCP y la
  // operación del deshacer, como `llamarRuta`, con la Bitácora volcada.
  const guardarCosto = async (costo, auditoria) => {
    const leido = await comoPantalla(uAdmin, R.obtener, "GET", "/api/productos/obtener", { parametros: { id: P4.id }, contexto: enDep });
    const ficha = fichaConCosto(fichaDelFormulario(leido.item), costo);
    const idAntes = (await c.auditoriaBitacora.aggregate({ _max: { id: true } }))._max.id ?? 0;
    const g = await comoPantalla(uAdmin, R.editar, "PUT", `/api/productos/editar/${P4.id}`, { params: { id: String(P4.id) }, cuerpo: pedidoDeGuardado(ficha, { puedeEditarCosto: true }), contexto: enDep, auditoria });
    requerir("guarda", g.ok === true, json(g));
    const filas = await c.auditoriaBitacora.findMany({ where: { id: { gt: idAntes }, entidad: "Producto", entidadId: String(P4.id) } });
    const general = (await ventaDe(P4, { productoLocalId: null })).at(-1);
    return { filas, general };
  };
  {
    const op = operacionDeshacer();
    const { filas, general } = await guardarCosto(1500, { origen: "MCP", operacionDePrecio: op });
    ok("la Bitácora deja la edición con origen MCP", filas.length >= 1 && filas.every((f) => f.origen === "MCP"), json(filas.map((f) => [f.accion, f.origen])));
    igual("y la historia toma la operación del deshacer, con origen DESHACER", [general.operacion, general.origen, n2(general.precioDespues)], [op, "DESHACER", 2000]);
  }
  {
    // La pantalla no puede ponerse una operación de deshacer: sin origen MCP,
    // el editor usa la suya.
    const op = operacionDeshacer();
    const { filas, general } = await guardarCosto(1000, { operacionDePrecio: op });
    ok("sin origen MCP, la Bitácora no dice MCP", filas.length >= 1 && filas.every((f) => f.origen === null), json(filas.map((f) => [f.accion, f.origen])));
    igual("y la operación es una del editor, con origen PANTALLA", [/^editor:/.test(general.operacion ?? ""), general.origen], [true, "PANTALLA"]);
  }

  const HEREDA = "HEREDA_DE_LA_FICHA";
  const enLocalA = { localId: localA.id, esDeposito: false };
  /** El precio que ve el local A (el suyo o el de la ficha), como lo lee la pantalla. */
  const precioEnA = async (p) => {
    const r = await comoPantalla(uA, R.obtener, "GET", "/api/productos/obtener", { parametros: { id: p.id }, contexto: enLocalA });
    requerir("el local A lee la ficha", r.ok === true, json(r));
    return n2(r.item.precioVenta);
  };
  /** La ficha cambia el margen desde el depósito, como en la pantalla. */
  const fichaConMargenDesdeElDeposito = async (p, margen) => {
    const leido = await comoPantalla(uAdmin, R.obtener, "GET", "/api/productos/obtener", { parametros: { id: p.id }, contexto: enDep });
    const g = await comoPantalla(uAdmin, R.editar, "PUT", `/api/productos/editar/${p.id}`, { params: { id: String(p.id) }, cuerpo: pedidoDeGuardado(fichaConMargen(fichaDelFormulario(leido.item), margen), { puedeEditarCosto: true }), contexto: enDep });
    requerir("la ficha guarda el margen nuevo", g.ok === true, json(g));
  };

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · un local que heredaba de la ficha vuelve a heredar");
  // ═════════════════════════════════════════════════════════════════════════
  {
    igual("el local A hereda todo del arroz: precio, margen y costo en NULL", await filaDeA(P5), { costo: null, venta: null, margen: null });
    const g = await herramienta("cambiar_precio_venta", uA, { productoId: P5.id, precioVenta: 1800 });
    requerir("el local A le pone precio propio", !g.error, g.texto);
    const descolgada = await filaDeA(P5);
    ok("el cambio le escribe precio y margen propios", descolgada.venta === 1800 && descolgada.margen !== null, json(descolgada));
    const op = (await ventaDe(P5)).at(-1).operacion;

    const antes = await foto();
    const p = await herramienta("deshacer_cambio_precio", uA, { operacion: op });
    requerir("previsualiza", !p.error && p.datos?.confirmacionId, p.texto);
    igual(
      "la previsualización dice que vuelve a heredar el precio y el margen de la ficha",
      p.datos.seDeshace[0].ubicaciones.map((u) => [u.localId, u.venta, u.margen, u.costo, u.texto]),
      [[localA.id, HEREDA, HEREDA, null, "Vuelve a heredar el precio y el margen de la ficha."]]
    );
    igual("la previsualización no escribe", await foto(), antes);

    const a = await herramienta("deshacer_cambio_precio", uA, { operacion: op, confirmacionId: p.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true && a.datos.ok === true, a.texto);
    igual("vuelve a heredar: precio, margen y costo otra vez en NULL, no un valor propio igual al de la ficha", await filaDeA(P5), { costo: null, venta: null, margen: null });
    igual("la respuesta lo dice", a.datos.deshechos[0].vuelvenAHeredar, [{ localId: localA.id, vuelvenAHeredar: ["precio_venta", "margen"] }]);
    const ultima = (await ventaDe(P5, { localId: localA.id })).at(-1);
    igual("y queda en la historia, con el deshacer", [n2(ultima.precioDespues), n2(ultima.margenDespues), ultima.origen, ultima.operacion], [null, null, "DESHACER", a.datos.operacion]);

    // La prueba de que quedó colgada de la ficha: la ficha sube el margen a 50
    // y al local A le llega. Con el margen propio que le había dejado el
    // cambio (80) seguiría en 1800.
    await fichaConMargenDesdeElDeposito(P5, 50);
    igual("un cambio posterior de la ficha le llega: margen 50 → 1500 en el local A", await precioEnA(P5), 1500);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · un local con precio propio vuelve a su precio propio");
  // ═════════════════════════════════════════════════════════════════════════
  {
    igual("el local A tiene propios precio 1600 y margen 55, y hereda el costo", await filaDeA(P6), { costo: null, venta: 1600, margen: 55 });
    const g = await herramienta("cambiar_precio_venta", uA, { productoId: P6.id, precioVenta: 1900 });
    requerir("el local A cambia su precio", !g.error, g.texto);
    const op = (await ventaDe(P6)).at(-1).operacion;
    const p = await herramienta("deshacer_cambio_precio", uA, { operacion: op });
    requerir("previsualiza", !p.error && p.datos?.confirmacionId, p.texto);
    igual(
      "la previsualización dice que vuelve a sus valores propios",
      p.datos.seDeshace[0].ubicaciones.map((u) => [u.localId, u.venta, u.margen, u.costo, u.texto]),
      [[localA.id, "PROPIO", "PROPIO", null, "Vuelve a tener propios el precio y el margen."]]
    );
    const a = await herramienta("deshacer_cambio_precio", uA, { operacion: op, confirmacionId: p.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true && a.datos.ok === true, a.texto);
    igual("vuelve su precio propio y su margen de la historia (55, no el 60 que da la venta); el costo sigue heredado", await filaDeA(P6), { costo: null, venta: 1600, margen: 55 });
    ok("no hubo nada que volver a heredar", a.datos.deshechos[0].vuelvenAHeredar === undefined, json(a.datos.deshechos[0]));
    // Con margen propio, un cambio de la ficha NO le llega: sigue con el suyo.
    await fichaConMargenDesdeElDeposito(P6, 50);
    igual("con su margen propio, el margen de la ficha no le cambia el precio (1000 × 1,55 → 1600)", await precioEnA(P6), 1600);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("10 · el depósito deshace sin pisar el precio propio que un local se puso después");
  // ═════════════════════════════════════════════════════════════════════════
  // EL HALLAZGO GRAVE DE LA AUDITORÍA SOBRE 10530898. El plan solo miraba la
  // ficha y la ubicación del depósito, y el deshacer escribía por el editor,
  // que propaga el costo y reescribe el precio de TODAS las ubicaciones: el
  // precio que el local A se había puesto después se perdía —aunque la vista
  // previa dijera otra cosa— y un local creado después, que heredaba, quedaba
  // con valores fijos.
  {
    const P7 = await producto("Harina");
    // 1. El depósito cambia el costo desde la pantalla: la ficha y cada
    //    ubicación se mueven (1234 → 1700; el B con su margen, 1900).
    const leido = await comoPantalla(uAdmin, R.obtener, "GET", "/api/productos/obtener", { parametros: { id: P7.id }, contexto: enDep });
    const g = await comoPantalla(uAdmin, R.editar, "PUT", `/api/productos/editar/${P7.id}`, { params: { id: String(P7.id) }, cuerpo: pedidoDeGuardado(fichaConCosto(fichaDelFormulario(leido.item), 1234), { puedeEditarCosto: true }), contexto: enDep });
    requerir("el depósito cambia el costo", g.ok === true, json(g));
    const opDep = (await ventaDe(P7, { productoLocalId: null })).at(-1).operacion;
    igual("todo a 1700, el B a 1900", await precios(P7), { base: [1234, 1700, 30], dep: [1234, 1700], A: [1234, 1700], B: [1234, 1900] });
    // 2. Después, el local A se pone su propio precio.
    const propio = await herramienta("cambiar_precio_venta", uA, { productoId: P7.id, precioVenta: 2100 });
    requerir("el local A se pone su precio", !propio.error, propio.texto);
    const filaA = await filaDeA(P7);
    igual("el local A queda con 2100 propio", filaA.venta, 2100);
    // 3. Y se abre un local C, que hereda todo de la ficha.
    const localC = await c.local.create({ data: { nombre: `${marca}-localC`, tipo: "local" } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localC.id } });
    await c.configuracionLocal.create({ data: { localId: localC.id, exigirOperador: false } });
    const plC = await c.productoLocal.create({ data: { localId: localC.id, baseId: P7.id, activo: true, precio_costo: null, precio_venta: null, margen: null } });
    const filaC = async () => {
      const f = await c.productoLocal.findUnique({ where: { id: plC.id }, select: { precio_costo: true, precio_venta: true, margen: true } });
      return { costo: n2(f.precio_costo), venta: n2(f.precio_venta), margen: n2(f.margen) };
    };

    // 4. El depósito deshace su cambio.
    const p = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: opDep, localId: dep.id });
    requerir("previsualiza", !p.error && p.datos?.confirmacionId, p.texto);
    const item = p.datos.seDeshace[0];
    // El costo y el precio son series distintas: el local A conserva el
    // precio que se puso después, y su costo —que nadie tocó— vuelve.
    igual(
      "la vista previa dice la verdad local por local: el depósito y el B vuelven entero; el A solo el costo",
      item.ubicaciones.map((u) => [u.localId, u.ahora?.costo, u.vuelveA?.costo, u.ahora?.venta, u.vuelveA?.venta]).sort((x, y) => x[0] - y[0]),
      [[dep.id, 1234, 1000, 1700, 1300], [localA.id, 1234, 1000, 2100, 2100], [localB.id, 1234, 1000, 1900, 1500]].sort((x, y) => x[0] - y[0])
    );
    igual("y el local A conserva su precio, con el texto", (item.conservan ?? []).map((u) => [u.localId, u.texto]), [[localA.id, TEXTO_CONSERVA_CAMPO.venta]]);
    ok("el local C, que la operación no tocó, ni aparece", ![...item.ubicaciones, ...(item.conservan ?? [])].some((u) => u.localId === localC.id), json(item));
    const a = await herramienta("deshacer_cambio_precio", uAdmin, { operacion: opDep, localId: dep.id, confirmacionId: p.datos.confirmacionId });
    requerir("aplica", !a.error && a.datos?.aplicado === true && a.datos.ok === true, a.texto);
    igual("el local A SIGUE con su precio propio de 2100 (y su margen); su costo vuelve a 1000", await filaDeA(P7), { ...filaA, costo: 1000 });
    igual("el local C sigue heredando: todo NULL", await filaC(), { costo: null, venta: null, margen: null });
    const fin = await precios(P7);
    igual("la ficha, el depósito y el B vuelven a como estaban", [fin.base, fin.dep, fin.B], [[1000, 1300, 30], [1000, 1300], [1000, 1500]]);
  }
} finally {
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-hist-precios-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
