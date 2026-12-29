// LA ACTUALIZACIÓN MASIVA DE COSTOS LE PONE A CADA LOCAL EL PRECIO DE SU REGLA, Y
// DESHACER SE LO DEVUELVE, CONTRA POSTGRES (2026-12-26).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/masivoPrecioPorLocal.mjs
//
// EL CASO: masivo:28 (2026-12-21) subió el costo de 780 a 820 y un local con
// margen 30 siguió vendiendo a 900, cuando le tocan 1.100.
//
// Todo por las rutas reales. Los renglones que se aplican son los que contesta
// `preview`, como hace el chat: no se arman a mano. El deshacer es la herramienta
// `deshacer_cambio_precio`, y la historia que lee la escriben los triggers.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-masivo-por-local-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { modoDeLaTanda, renglonDeExcel, renglonDeFila } = await import("../../lib/precios/renglonesDeActualizacion.js");
const { fichaConCosto, fichaConMargen, fichaConVenta, fichaDelFormulario, pedidoDeGuardado } = await import("../../lib/productos/formularioDeProducto.js");
const { crearTransferencia, DESCONTAR_Y_TRANSITO } = await import("../../lib/transferencias/crearTransferencia.js");
const { PERMISO_REGISTRAR_PAGOS } = await import("../../lib/finanzas/pagosProveedores.js");
const { asegurarProductoEnElLocal, filasQueFaltan } = await import("../../lib/transferencias/recepcionServidor.js");
const R = {
  preview: await import("../../app/api/productos/precios/preview/route.js"),
  apply: await import("../../app/api/productos/precios/apply/route.js"),
  obtener: await import("../../app/api/productos/obtener/route.js"),
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
  crear: await import("../../app/api/productos/crear/route.js"),
  importar: await import("../../app/api/productos/import/apply/route.js"),
  promover: await import("../../app/api/productos/promover-a-deposito/route.js"),
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  locales: await import("../../app/api/locales/route.js"),
  grupoLocales: await import("../../app/api/grupos/[id]/locales/route.js"),
  sincronizar: await import("../../app/api/grupos/[id]/sync-productos/route.js"),
  stock: await import("../../app/api/stock_locales/listar/route.js"),
};
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t}`); };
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
const n = (v) => (v === null || v === undefined ? null : Number(v));

const marca = `ci-masivolocal-${Date.now()}`;

try {
  seccion("Siembra");
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const locales = [];
  for (let i = 0; i < 8; i++) {
    const l = await c.local.create({ data: { nombre: `${marca}-local-${i}`, es_deposito: false } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    locales.push(l);
  }
  for (const l of [dep, ...locales]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = await c.usuario.create({
    data: { nombre: marca, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true },
  });
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-proveedor`, creadoEnLocalId: dep.id } });

  /** Las ubicaciones van en el orden de `locales`; la clave `deposito` es la del depósito. */
  async function producto(nombre, ficha, ubicaciones) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, proveedor_id: proveedor.id,
        unidad_medida: "unidad", redondeo_100: true, activo: true, ...ficha,
      },
    });
    const ids = {};
    let i = 0;
    for (const [clave, data] of Object.entries(ubicaciones)) {
      const localId = clave === "deposito" ? dep.id : locales[i++].id;
      const pl = await c.productoLocal.create({
        data: { localId, baseId: base.id, activo: true, precio_costo: ficha.precio_costo, ...data },
      });
      ids[clave] = pl.id;
    }
    return { baseId: base.id, ids };
  }
  /** `{ clave: [costo, venta] }` de la ficha y de cada local. */
  const estado = async (p) => {
    const b = await c.productoBase.findUnique({ where: { id: p.baseId } });
    const de = new Map((await c.productoLocal.findMany({ where: { baseId: p.baseId } })).map((f) => [f.id, f]));
    return {
      ficha: [n(b.precio_costo), n(b.precio_venta)],
      ...Object.fromEntries(Object.entries(p.ids).map(([k, id]) => [k, [n(de.get(id).precio_costo), n(de.get(id).precio_venta)]])),
    };
  };
  const revisados = async (p) => {
    const de = new Map((await c.productoLocal.findMany({ where: { baseId: p.baseId } })).map((f) => [f.id, f.precioRevisadoAt !== null]));
    return Object.entries(p.ids).filter(([, id]) => de.get(id)).map(([k]) => k);
  };

  // En el depósito opera el administrador; en un local, su encargado: el
  // administrador edita la ficha aunque esté parado en un local.
  const rolEncargado = await c.rol.create({
    data: {
      nombre: `${marca}-encargado`,
      permisos: ["productos.ver", "productos.editar", "productos.importar", "costos.ver", "compras.ver", "compras.crear", "compras.recibir", PERMISO_REGISTRAR_PAGOS],
    },
  });
  const encargados = new Map();
  async function quienOperaEn(local) {
    if (local === dep) return usuario.id;
    if (!encargados.has(local.id)) {
      const e = await c.usuario.create({
        data: { nombre: `${marca}-${local.id}`, email: `${marca}-${local.id}@ci.local`, passwordHash: "x", rolId: rolEncargado.id, localId: local.id, activo: true },
      });
      encargados.set(local.id, e.id);
    }
    return encargados.get(local.id);
  }
  async function pedir(ruta, metodo, url, { cuerpo, params = {}, local = dep } = {}) {
    const headers = {
      cookie: cookiesDelUsuario(await leerUsuario(c, await quienOperaEn(local)), local === dep ? { localId: dep.id, esDeposito: true } : null),
      "content-type": "application/json",
    };
    const req = new NextRequest(new URL(url, "http://ci"), { method: metodo, headers, body: cuerpo && json(cuerpo) });
    let res;
    await conAuditoriaPropia(async () => {
      res = await ruta[metodo](req, { params: Promise.resolve(params) });
      await flushAuditoria(c, getStore());
    }, {});
    return res.json();
  }
  const llamar = (ruta, url, cuerpo, local = dep) => pedir(ruta, "POST", url, { cuerpo: { localId: local.id, ...cuerpo }, local });
  /** Previsualiza el costo nuevo de un producto y aplica lo que contestó, como el chat. */
  async function masivo(p, costoNuevo, { pricingMode = "RECALC_BY_MARGIN", ventaNueva, metodo = "MANUAL", local = dep, pantallaVieja = {} } = {}) {
    const pedido = { proveedorId: proveedor.id, metodo: "MANUAL", pricingMode };
    const previa = await llamar(R.preview, "/api/productos/precios/preview", { ...pedido, manualEdits: [{ productoBaseId: p.baseId, costoNuevo, ventaNueva }] }, local);
    const item = previa.items?.find((i) => i.productoBaseId === p.baseId);
    requerir("se previsualiza", Boolean(item), json(previa).slice(0, 300));
    const r = await llamar(R.apply, "/api/productos/precios/apply", {
      ...pedido, metodo,
      items: [{
        productoBaseId: p.baseId, costoAnterior: item.costoAnterior, costoNuevo: item.costoNuevo,
        ventaAnterior: item.ventaAnterior, ventaNueva: item.ventaNueva, ...pantallaVieja,
      }],
    }, local);
    requerir("se aplica", r.ok === true && r.applied === 1, json(r).slice(0, 300));
    return `masivo:${r.updateId}`;
  }
  /** Una herramienta del chat; las de dos pasos, previsualizada y confirmada. */
  async function chat(nombre, args) {
    const correr = async (cual, conQue) => {
      const r = await ejecutarHerramienta(HERRAMIENTA[cual], conQue, {
        usuario: await leerUsuario(c, usuario.id), clienteId: null, origen: "http://ci", db: c,
      });
      const texto = r.content?.[0]?.text ?? "";
      requerir(`${cual} contesta`, r.isError !== true, texto.slice(0, 300));
      return JSON.parse(texto);
    };
    if (!HERRAMIENTA[`previsualizar_${nombre}`]) return correr(nombre, args);
    const { confirmacionId } = await correr(`previsualizar_${nombre}`, args);
    return correr(nombre, { ...args, confirmacionId });
  }
  const deshacer = (operacion) => chat("deshacer_cambio_precio", { operacion, localId: dep.id });
  ok("sembrado", true);

  seccion("masivo:28: margen 30, costo de 780 a 820");
  const caso28 = await producto("Caso 28", { precio_costo: 780, precio_venta: 1100, margen: 30 }, {
    margen30: { margen: 30, precio_venta: 900 },
  });
  const antes28 = await estado(caso28);
  const op28 = await masivo(caso28, 820);
  igual("el local queda en 1.100", (await estado(caso28)).margen30, [820, 1100]);
  igual("y su precio queda revisado", await revisados(caso28), ["margen30"]);
  await deshacer(op28);
  igual("deshacer lo devuelve a 900", await estado(caso28), antes28);

  seccion("Cada local, el precio de su regla");
  const FICHA = { precio_costo: 1000, precio_venta: 1300, margen: 30 };
  const UBICACIONES = {
    margen40: { margen: 40, precio_venta: 1400 },
    aMano: { precio_venta: 1700 },
    comoLaFicha: { precio_venta: 1300 },
    masAlto: { margen: 40, precio_venta: 2500 },
    costoPropio: { margen: 40, precio_costo: 1050, precio_venta: 1500 },
    costoPropioComoLaFicha: { margen: 40, precio_costo: 1050, precio_venta: 1300 },
    sinPrecioNiCosto: { margen: 40, precio_costo: null, precio_venta: null },
    margenComoLaFicha: { margen: 40, precio_venta: 1300 },
  };
  const varios = await producto("Varios", FICHA, UBICACIONES);
  const antesVarios = await estado(varios);
  const DESPUES = {
    ficha: [1500, 2000],
    margen40: [1500, 2100],
    aMano: [1500, 2000],
    comoLaFicha: [1500, 2000],
    masAlto: [1500, 2500],
    costoPropio: [1500, 2100],
    costoPropioComoLaFicha: [1500, 2100],
    sinPrecioNiCosto: [1500, 2100],
    margenComoLaFicha: [1500, 2100],
  };
  const opVarios = await masivo(varios, 1500);
  igual("el costo le llega a todos, también al que lo tenía viejo; margen 40: 2.100; sin regla, el del depósito; el más alto no baja", await estado(varios), DESPUES);
  igual("revisado solo el que cambió de importe", await revisados(varios), ["margen40", "aMano", "comoLaFicha", "costoPropio", "costoPropioComoLaFicha", "sinPrecioNiCosto", "margenComoLaFicha"]);
  await deshacer(opVarios);
  igual("deshacer devuelve a cada uno lo suyo, y el que no tenía precio vuelve a no tenerlo", await estado(varios), antesVarios);

  const carton = await producto("Carton x10", { precio_costo: 40260, precio_venta: 46000, margen: 12, unidad_medida: "pack", factor_pack: 10 }, {
    // Con un margen viejo guardado, que en recargo fijo no rige.
    recargo300: { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 300, margen: 5, precio_venta: 44000 },
  });
  const antesCarton = await estado(carton);
  const opCarton = await masivo(carton, 46000);
  igual("cartón x10 con recargo de $300: 49.000", (await estado(carton)).recargo300, [46000, 49000]);
  await deshacer(opCarton);
  igual("deshacer: 44.000", await estado(carton), antesCarton);

  seccion("Si el costo baja, vale la regla");
  const baja = await producto("Baja", FICHA, { margen40: UBICACIONES.margen40 });
  await masivo(baja, 900);
  igual("margen 40 sobre 900: 1.300", (await estado(baja)).margen40, [900, 1300]);

  seccion("El antes sale de la base, no del pedido");
  const vieja = await producto("Pantalla vieja", FICHA, { margen40: UBICACIONES.margen40, costoPropio: UBICACIONES.costoPropio });
  await masivo(vieja, 1500, { pantallaVieja: { costoAnterior: 1050, ventaAnterior: 1500 } });
  igual("con un anterior equivocado decide lo mismo", await estado(vieja), { ficha: [1500, 2000], margen40: [1500, 2100], costoPropio: [1500, 2100] });

  seccion("Los otros modos: el costo a todos; el precio, el de la regla de cada uno");
  // El que sigue al depósito toma el precio de la ficha; el del 40 %, el suyo.
  const segunSuRegla = (venta) => ({
    ...DESPUES,
    ficha: [1500, venta],
    aMano: [1500, venta],
    comoLaFicha: [1500, venta],
  });
  const keep = await producto("Mantener", FICHA, UBICACIONES);
  await masivo(keep, 1500, { pricingMode: "KEEP_VENTA" });
  igual(
    "KEEP_VENTA: llega el costo a todos y no se mueve ningún precio",
    await estado(keep),
    Object.fromEntries(Object.entries(antesVarios).map(([k, [, venta]]) => [k, [1500, venta]]))
  );
  const set = await producto("A mano", FICHA, UBICACIONES);
  await masivo(set, 1500, { pricingMode: "SET_VENTA", ventaNueva: 1900 });
  igual("SET_VENTA", await estado(set), segunSuRegla(1900));
  const margenMasivo = await producto("Margen masivo", FICHA, UBICACIONES);
  await masivo(margenMasivo, 1500, { metodo: "MARGEN_MASIVO" });
  igual("margen masivo", await estado(margenMasivo), segunSuRegla(2000));

  seccion("Desde un local: solo su precio");
  const desdeLocal = await producto("Desde un local", FICHA, UBICACIONES);
  const antesLocal = await estado(desdeLocal);
  await masivo(desdeLocal, 1500, { local: locales[0] });
  const { margen40: suyo, ...resto } = await estado(desdeLocal);
  const { margen40: _suyoAntes, ...restoAntes } = antesLocal;
  igual("la ficha y los demás no se mueven", resto, restoAntes);
  igual("el suyo cambia de precio y no de costo", suyo, [1000, 2100]);

  // ── LA PANTALLA ACTUALIZACIÓN DE PRECIOS (2026-12-26) ─────────────────────
  //
  // Los productos los contesta `preview`, los renglones los arma el módulo que
  // usa la pantalla y los escribe `apply`: el mismo recorrido, sin navegador.
  const cargarEnPantalla = async (local) => {
    const r = await llamar(R.preview, "/api/productos/precios/preview", {
      proveedorId: proveedor.id, metodo: "AUMENTO", pricingMode: "KEEP_VENTA", increase: { kind: "PCT", value: 0 },
    }, local);
    return new Map(r.items.map((i) => [i.productoBaseId, i]));
  };
  const aplicarPantalla = async (cuerpo, local) => {
    const r = await llamar(R.apply, "/api/productos/precios/apply", { proveedorId: proveedor.id, ...cuerpo }, local);
    requerir("se aplica", r.ok === true && r.applied === cuerpo.items.length, json(r).slice(0, 300));
    return `masivo:${r.updateId}`;
  };
  /** Pestaña Proveedor: se escribe el costo nuevo en la fila y se aplica. */
  async function pestanaProveedor(p, costoNuevo, local) {
    const i = (await cargarEnPantalla(local)).get(p.baseId);
    const renglon = renglonDeFila({
      productoBaseId: i.productoBaseId, compraActual: i.costoAnterior, ventaActual: i.ventaAnterior,
      margen: i.margen, redondeo100: i.redondeo100, compraNueva: String(costoNuevo),
    });
    const operacion = await aplicarPantalla({ metodo: "AUMENTO", pricingMode: "RECALC_BY_MARGIN", items: [renglon] }, local);
    return { operacion, seVe: renglon.ventaNueva };
  }

  seccion("Pantalla, pestaña Proveedor: margen 30, costo de 780 a 820");
  const pant = await producto("Pantalla margen", { precio_costo: 780, precio_venta: 1100, margen: 30 }, {
    margen30: { margen: 30, precio_venta: 900 },
    aMano: { precio_venta: 950 },
  });
  const antesPant = await estado(pant);
  const rPant = await pestanaProveedor(pant, 820);
  igual("ficha y locales en 1.100", await estado(pant), { ficha: [820, 1100], margen30: [820, 1100], aMano: [820, 1100] });
  igual("lo que se ve es lo que se guarda en la ficha", rPant.seVe, (await estado(pant)).ficha[1]);
  await deshacer(rPant.operacion);
  igual("deshacer", await estado(pant), antesPant);

  seccion("Pantalla, pestaña Proveedor: producto sin margen");
  const sinMargen = await producto("Pantalla sin margen", { precio_costo: 1000, precio_venta: 1500, margen: null }, {
    comoLaFicha: { precio_venta: 1500 },
  });
  const rSin = await pestanaProveedor(sinMargen, 1200);
  igual("la venta queda en 1.500", await estado(sinMargen), { ficha: [1200, 1500], comoLaFicha: [1200, 1500] });
  igual("y es la que se ve", rSin.seVe, 1500);

  seccion("Pantalla desde un local, sobre un producto del depósito");
  const pantLocal = await producto("Pantalla desde un local", FICHA, { margen40: UBICACIONES.margen40, comoLaFicha: UBICACIONES.comoLaFicha });
  await pestanaProveedor(pantLocal, 1500, locales[0]);
  igual("solo el precio de ese local", await estado(pantLocal), { ficha: [1000, 1300], margen40: [1000, 2100], comoLaFicha: [1000, 1300] });

  seccion("Pantalla, pestaña Excel: un renglón a mano y otro solo con el costo");
  const UN_LOCAL = { margen40: { margen: 40, precio_venta: 1400 }, comoLaFicha: { precio_venta: 1300 } };
  const xMano = await producto("Excel a mano", FICHA, UN_LOCAL);
  const xCosto = await producto("Excel costo", FICHA, UN_LOCAL);
  const antesExcel = [await estado(xMano), await estado(xCosto)];
  const enPantalla = await cargarEnPantalla();
  const renglones = [
    renglonDeExcel({ compra_nueva: 1500, venta_nueva: 2000 }, enPantalla.get(xMano.baseId)),
    renglonDeExcel({ compra_nueva: 1600, venta_nueva: "" }, enPantalla.get(xCosto.baseId)),
  ];
  const deExcel = { metodo: "XLSX", pricingMode: modoDeLaTanda(renglones), items: renglones };

  const cuantas = () => c.precioUpdate.count({ where: { grupoId: grupo.id } });
  const antesInvalido = await cuantas();
  const rInvalido = await llamar(R.apply, "/api/productos/precios/apply", {
    proveedorId: proveedor.id, ...deExcel, items: [renglones[0], { ...renglones[1], pricingMode: "CUALQUIERA" }],
  });
  igual("un modo inválido en un item rechaza la tanda", [rInvalido.ok, rInvalido.error], [false, "pricingMode inválido en un item"]);
  igual("sin escribir nada", [await estado(xMano), await estado(xCosto), await cuantas()], [...antesExcel, antesInvalido]);

  const opExcel = await aplicarPantalla(deExcel);
  igual("una sola operación", await cuantas(), antesInvalido + 1);
  igual("el de a mano queda en 2.000", await estado(xMano), { ficha: [1500, 2000], margen40: [1500, 2100], comoLaFicha: [1500, 2000] });
  igual("el otro sale de su margen", await estado(xCosto), { ficha: [1600, 2100], margen40: [1600, 2300], comoLaFicha: [1600, 2100] });
  await deshacer(opExcel);
  igual("deshacerla devuelve los dos", [await estado(xMano), await estado(xCosto)], antesExcel);

  // ── EL LOCAL QUE TOCÓ SU % Y EL QUE SIGUE AL DEPÓSITO (2026-12-29) ────────
  //
  // El depósito en 40 %, un local que puso 30 % y uno que nunca lo tocó. Los
  // mismos números por cada camino que cambia un costo o un precio.

  /** `{ clave: [costo, venta, %] }`; con recargo fijo, `$300` en lugar del %. */
  const conRegla = async (p) => {
    const b = await c.productoBase.findUnique({ where: { id: p.baseId } });
    const de = new Map((await c.productoLocal.findMany({ where: { baseId: p.baseId } })).map((f) => [f.id, f]));
    const fila = (f) => [n(f.precio_costo), n(f.precio_venta), f.reglaPrecio === "RECARGO_FIJO_UNIDAD" ? `$${n(f.recargoFijoUnidad)}` : n(f.margen)];
    return {
      ficha: [n(b.precio_costo), n(b.precio_venta), n(b.margen)],
      ...Object.fromEntries(Object.entries(p.ids).map(([k, id]) => [k, fila(de.get(id))])),
    };
  };
  const leer = async (p, local) => {
    const r = await pedir(R.obtener, "GET", `/api/productos/obtener?id=${p.baseId}`, { local });
    requerir("la pantalla lee el producto", r.ok === true, json(r).slice(0, 300));
    return r;
  };
  /** Abre la ficha en una ubicación, le cambia algo y la guarda, como el formulario. */
  async function guardar(p, cambio, local = dep) {
    const leido = await leer(p, local);
    const cuerpo = pedidoDeGuardado(cambio(fichaDelFormulario(leido.item)), { puedeEditarCosto: leido.puedeEditarCosto !== false });
    const r = await pedir(R.editar, "PUT", `/api/productos/editar/${p.baseId}`, { cuerpo, params: { id: String(p.baseId) }, local });
    requerir("se guarda", r.ok === true, json(r).slice(0, 300));
  }
  /** El Excel de productos con un solo renglón. */
  async function importar(p, { costo, venta, margen = null }, local = dep) {
    const { nombre } = await c.productoBase.findUnique({ where: { id: p.baseId } });
    const r = await llamar(R.importar, "/api/productos/import/apply", {
      productos: [{ fila: 2, accion: "actualizar", productoBaseId: p.baseId, nombre, unidad_medida: "unidad", precio_costo: costo, precio_venta: venta, margen, activo: true }],
    }, local);
    requerir("se importa", r.ok === true && r.actualizados === 1 && r.errores === 0, json(r).slice(0, 300));
  }
  /** Una compra del depósito (o de un local) que se recibe entera. */
  async function recibir(p, costo, local = dep) {
    const pedido = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: local.id, proveedorId: proveedor.id, estado: "ENVIADO",
        detalles: { create: [{ productoLocalId: p.ids.deposito, cantidad: 2, unidad: "UNIDAD", precioCosto: costo }] },
      },
      include: { detalles: { select: { id: true } } },
    });
    const r = await pedir(R.recibir, "POST", `/api/compras-proveedor/recibir/${pedido.id}`, {
      cuerpo: {
        recibidos: { [pedido.detalles[0].id]: 2 },
        // Un 50 % de suba lo acepta una persona: si no, el cierre frena.
        costosAceptados: [pedido.detalles[0].id],
        pagoAlProveedor: { estado: "PAGADA", totalAPagar: "3000", totalConfirmado: true, pago: { medio: "TRANSFERENCIA", localOrigenId: local.id } },
      },
      params: { id: String(pedido.id) }, local,
    });
    requerir("se recibe", r.ok === true, json(r).slice(0, 300));
  }
  /** Actualización de precios con un %, para un solo producto: la pantalla del margen masivo. */
  async function margenEnTanda(p, porcentaje, local = dep) {
    const pedido = { metodo: "MARGEN_MASIVO", pricingMode: "SET_VENTA", margenPorcentaje: porcentaje };
    const previa = await llamar(R.preview, "/api/productos/precios/preview", {
      ...pedido, redondeo: "CIEN_ARRIBA", soloDondeVentaIgualCosto: false, forzar: true, filtros: { proveedorId: proveedor.id },
    }, local);
    const item = previa.items?.find((i) => i.productoBaseId === p.baseId);
    requerir("se previsualiza", Boolean(item), json(previa).slice(0, 300));
    // El renglón, como lo arma `handleMargenAplicar`.
    const { productoBaseId, precioCosto, ventaAnterior, ventaNueva } = item;
    const items = [{ productoBaseId, costoAnterior: precioCosto, costoNuevo: precioCosto, ventaAnterior, ventaNueva }];
    const r = await llamar(R.apply, "/api/productos/precios/apply", { ...pedido, proveedorId: proveedor.id, items }, local);
    requerir("se aplica", r.ok === true && r.applied === 1, json(r).slice(0, 300));
    return `masivo:${r.updateId}`;
  }

  const EN_40 = { precio_costo: 1000, precio_venta: 1400, margen: 40 };
  // El que sigue venía con un precio más bajo que el del depósito.
  const DOS = { deposito: { margen: 40, precio_venta: 1400 }, puso30: { margen: 30, precio_venta: 1300 }, sigue: { precio_venta: 1200 } };
  const SUBIO = { ficha: [1500, 2100, 40], deposito: [1500, 2100, 40], puso30: [1500, 2000, 30], sigue: [1500, 2100, null] };

  seccion("El depósito en 40 % y el costo de 1.000 a 1.500, por cada camino");
  for (const [camino, subir] of [
    ["masiva por margen", (p) => masivo(p, 1500)],
    ["masiva con precio", (p) => masivo(p, 1500, { pricingMode: "SET_VENTA", ventaNueva: 2100 })],
    ["importar", (p) => importar(p, { costo: 1500, venta: 2100, margen: 40 })],
    ["importar con el % vacío", (p) => importar(p, { costo: 1500, venta: 2100 })],
    ["la ficha", (p) => guardar(p, (f) => fichaConCosto(f, 1500))],
    ["una recepción", (p) => recibir(p, 1500)],
    ["el chat", (p) => chat("cambiar_costo", { productoId: p.baseId, precioCosto: 1500, localId: dep.id })],
    ["la masiva del chat", (p) => chat("actualizar_costos_masivo", { proveedorId: proveedor.id, costos: [{ productoId: p.baseId, precioCosto: 1500 }], localId: dep.id })],
  ]) {
    const p = await producto(`Sube por ${camino}`, EN_40, DOS);
    await subir(p);
    igual(`${camino}: 2.100 el depósito y el que lo sigue; 2.000 el que puso 30, que sigue en 30`, await conRegla(p), SUBIO);
  }

  seccion("El depósito pasa de 30 a 40 % sin cambiar el costo");
  const EN_30 = { precio_costo: 1000, precio_venta: 1300, margen: 30 };
  const TRES = { deposito: { margen: 30, precio_venta: 1300 }, puso30: { margen: 30, precio_venta: 1300 }, sigue: { precio_venta: 1300 } };
  const PASO_A_40 = { ficha: [1000, 1400, 40], deposito: [1000, 1400, 40], puso30: [1000, 1300, 30], sigue: [1000, 1400, null] };
  for (const [camino, cambiar] of [
    ["la ficha", (p) => guardar(p, (f) => fichaConMargen(f, 40))],
    ["la masiva con %", (p) => margenEnTanda(p, 40)],
    ["el chat", (p) => chat("cambiar_precio_venta", { productoId: p.baseId, margen: 40, localId: dep.id })],
    ["importar", (p) => importar(p, { costo: 1000, venta: 1400, margen: 40 })],
  ]) {
    const p = await producto(`Pasa a 40 por ${camino}`, EN_30, TRES);
    await cambiar(p);
    igual(`${camino}: 1.400 el que lo sigue, 1.300 el que puso 30, y la ficha guarda el 40`, await conRegla(p), PASO_A_40);
  }
  // La masiva con % del chat toma a todo el proveedor: va con uno propio.
  const provChat = await c.proveedor.create({ data: { nombre: `${marca}-prov-chat`, creadoEnLocalId: dep.id } });
  const enChat = await producto("Pasa a 40 por la masiva del chat", { ...EN_30, proveedor_id: provChat.id }, TRES);
  const antesChat = await conRegla(enChat);
  const rChat = await chat("actualizar_precios_masivo", {
    margen: { porcentaje: 40, redondearA100: true, soloDondeVentaIgualCosto: false, forzar: true }, proveedorId: provChat.id, localId: dep.id,
  });
  igual("la masiva con % del chat: lo mismo", await conRegla(enChat), PASO_A_40);
  const opChat = (await c.precioVentaVersion.findFirst({ where: { productoBaseId: enChat.baseId }, orderBy: { version: "desc" } })).operacion;
  requerir("dejó su operación", /^masivo:/.test(opChat ?? ""), json(rChat).slice(0, 200));
  await deshacer(opChat);
  igual("y deshacerla devuelve el 30 a la ficha y el que seguía lo sigue", await conRegla(enChat), antesChat);
  // Y para el otro lado: baja también.
  const baja30 = await producto("Pasa de 40 a 30", EN_40, { ...DOS, sigue: { precio_venta: 1400 } });
  await guardar(baja30, (f) => fichaConMargen(f, 30));
  igual("de 40 a 30: el que lo sigue baja a 1.300", await conRegla(baja30), { ficha: [1000, 1300, 30], deposito: [1000, 1300, 30], puso30: [1000, 1300, 30], sigue: [1000, 1300, null] });

  seccion("El depósito escribe 4.100 en un producto que cuesta 3.100");
  const F3100 = { precio_costo: 3100, precio_venta: 4000, margen: 29.03 };
  for (const [camino, escribir] of [
    ["la ficha", (p) => guardar(p, (f) => fichaConVenta(f, 4100))],
    ["la masiva con precio", (p) => masivo(p, 3100, { pricingMode: "SET_VENTA", ventaNueva: 4100 })],
    ["el chat", (p) => chat("cambiar_precio_venta", { productoId: p.baseId, precioVenta: 4100, localId: dep.id })],
  ]) {
    const p = await producto(`4.100 por ${camino}`, F3100, { deposito: { margen: 29.03, precio_venta: 4000 }, sigue: { precio_venta: 4000 } });
    await escribir(p);
    igual(`${camino}: el que lo sigue queda en 4.100, no en 4.200`, await conRegla(p), { ficha: [3100, 4100, 32.26], deposito: [3100, 4100, 32.26], sigue: [3100, 4100, null] });
  }

  seccion("Guardar desde un local");
  const suelto = await producto("Desde el local", EN_40, { sigue: { precio_venta: 1400 }, deposito: DOS.deposito });
  await guardar(suelto, (f) => ({ ...f, activo: false, codigo_barra_propio: `77${String(Date.now()).slice(-10)}` }), locales[0]);
  igual("sin tocar el % ni el precio, sigue al depósito", (await conRegla(suelto)).sigue, [1000, 1400, null]);
  igual("aunque haya cambiado su estado", (await c.productoLocal.findUnique({ where: { id: suelto.ids.sigue } })).activo, false);
  igual("y muestra el % del depósito", n((await leer(suelto, locales[0])).item.margen), 40);
  await guardar(suelto, (f) => fichaConMargen(f, 30), locales[0]);
  igual("cambia el %: pasa a tener el suyo", (await conRegla(suelto)).sigue, [1000, 1300, 30]);
  const conPrecio = await producto("Precio desde el local", EN_40, { sigue: { precio_venta: 1400 }, deposito: DOS.deposito });
  await guardar(conPrecio, (f) => fichaConVenta(f, 1700), locales[0]);
  igual("cambia el precio: queda el % de ese precio", (await conRegla(conPrecio)).sigue, [1000, 1700, 70]);
  igual("y al depósito no se le mueve nada", [(await conRegla(conPrecio)).ficha, (await conRegla(conPrecio)).deposito], [[1000, 1400, 40], [1000, 1400, 40]]);
  const porMasiva = await producto("Precio por la masiva de un local", EN_40, { sigue: { precio_venta: 1400 }, deposito: DOS.deposito });
  const opMasivaLocal = await masivo(porMasiva, 1000, { pricingMode: "SET_VENTA", ventaNueva: 1600, local: locales[0] });
  igual("la masiva desde un local deja su %", await conRegla(porMasiva), { ficha: [1000, 1400, 40], sigue: [1000, 1600, 60], deposito: [1000, 1400, 40] });
  await masivo(porMasiva, 1500);
  igual("y el próximo costo lo respeta", (await conRegla(porMasiva)).sigue, [1500, 2400, 60]);
  ok("la operación es la del local", /^masivo:/.test(opMasivaLocal));
  const porTanda = await producto("% por la masiva de un local", EN_40, { sigue: { precio_venta: 1400 }, deposito: DOS.deposito });
  const opTanda = await margenEnTanda(porTanda, 50, locales[0]);
  igual("la masiva con % desde un local deja ese %", (await conRegla(porTanda)).sigue, [1000, 1500, 50]);
  await chat("deshacer_cambio_precio", { operacion: opTanda, localId: locales[0].id });
  igual("deshacerla: sigue otra vez al depósito", (await conRegla(porTanda)).sigue, [1000, 1400, null]);
  const porExcel = await producto("Importar desde un local", EN_40, { sigue: { precio_venta: 1400 }, deposito: DOS.deposito });
  await importar(porExcel, { costo: 9999, venta: 1400 }, locales[0]);
  igual("importar desde un local sin cambiar el precio: sigue, y el costo no se toca", await conRegla(porExcel), { ficha: [1000, 1400, 40], sigue: [1000, 1400, null], deposito: [1000, 1400, 40] });
  await importar(porExcel, { costo: 1000, venta: 1800 }, locales[0]);
  igual("con otro precio: el % de ese precio", (await conRegla(porExcel)).sigue, [1000, 1800, 80]);

  seccion("Guardar la ficha cambiando solo el nombre");
  // Ninguno coincide con su regla: ni el del depósito, ni los dos locales.
  const nombre = await producto("Solo el nombre", { ...EN_40, precio_venta: 1450 }, { deposito: { margen: 40, precio_venta: 1450 }, puso30: { margen: 30, precio_venta: 1900 }, sigue: { precio_venta: 1250 } });
  const antesNombre = await conRegla(nombre);
  await guardar(nombre, (f) => ({ ...f, nombre: `${f.nombre} NUEVO` }));
  const { ficha: _f, deposito: _d, ...localesNombre } = await conRegla(nombre);
  igual("ningún precio de ningún local se mueve", localesNombre, { puso30: antesNombre.puso30, sigue: antesNombre.sigue });

  seccion("Cigarrillos: recargo fijo por unidad");
  const RECARGO = (recargoFijoUnidad, precio_venta) => ({ reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad, precio_venta });
  const cigarrillos = await producto("Cigarrillos x10", { precio_costo: 40000, precio_venta: 45000, margen: 12.5, unidad_medida: "pack", factor_pack: 10 }, {
    deposito: RECARGO(500, 45000), con300: RECARGO(300, 43000), sigue: { precio_venta: 45000 },
  });
  igual("el que lo sigue muestra el recargo del depósito", [(await leer(cigarrillos, locales[1])).item.reglaPrecio, n((await leer(cigarrillos, locales[1])).item.recargoFijoUnidad)], ["RECARGO_FIJO_UNIDAD", 500]);
  await masivo(cigarrillos, 46000);
  igual("sube el costo: el de $300 sigue con sus $300", await conRegla(cigarrillos), {
    ficha: [46000, 51000, 12.5], deposito: [46000, 51000, "$500"], con300: [46000, 49000, "$300"], sigue: [46000, 51000, null],
  });
  await guardar(cigarrillos, (f) => ({ ...f, recargoFijoUnidad: 600, precio_venta: 52000 }));
  const { ficha: _ficha600, ...con600 } = await conRegla(cigarrillos);
  igual("el depósito pasa a $600: lo sigue el que lo seguía", con600, { deposito: [46000, 52000, "$600"], con300: [46000, 49000, "$300"], sigue: [46000, 52000, null] });

  seccion("Un producto creado por un local no cambia por nada de lo que haga el depósito");
  const ajeno = await producto("Del local", { ...EN_40, creadoEnLocalId: locales[0].id }, { suyo: { margen: 40, precio_venta: 1400 } });
  const antesAjeno = await conRegla(ajeno);
  await llamar(R.apply, "/api/productos/precios/apply", {
    proveedorId: proveedor.id, metodo: "MANUAL", pricingMode: "SET_VENTA",
    items: [{ productoBaseId: ajeno.baseId, costoAnterior: 1000, costoNuevo: 1500, ventaAnterior: 1400, ventaNueva: 5000 }],
  });
  await llamar(R.importar, "/api/productos/import/apply", {
    productos: [{ fila: 2, accion: "actualizar", productoBaseId: ajeno.baseId, nombre: "PISADO", unidad_medida: "unidad", precio_costo: 1500, precio_venta: 5000, margen: 50, activo: true }],
  });
  igual("ni la masiva ni importar le tocan nada", await conRegla(ajeno), antesAjeno);
  // Con la fila de otra ubicación, el dueño manda igual que el depósito en lo suyo.
  await masivo(ajeno, 1500, { local: locales[0] });
  igual("y su dueño lo maneja como siempre", await conRegla(ajeno), { ficha: [1500, 2100, 40], suyo: [1500, 2100, 40] });

  seccion("Una fila nueva nace siguiendo al depósito, por cada camino");
  const filaEn = async (baseId, local) => {
    const f = await c.productoLocal.findUnique({ where: { localId_baseId: { localId: local.id, baseId } } });
    return f && [n(f.precio_costo), n(f.precio_venta), n(f.margen), f.reglaPrecio, n(f.recargoFijoUnidad)];
  };
  const NACE = [1000, 1450, null, "MARGEN_PORCENTUAL", null];
  // La fila del depósito con un precio que no es el de la ficha: el que lo sigue nace con ése.
  const soloDeposito = (nombre_) => producto(nombre_, EN_40, { deposito: { margen: 40, precio_venta: 1450 } });

  const rCrear = await pedir(R.crear, "POST", "/api/productos/crear", {
    cuerpo: { nombre: `Creado ${marca}`, unidad_medida: "unidad", precio_costo: 1000, precio_venta: 1450, margen: 45, redondeo_100: false, activo: true, proveedor_id: proveedor.id },
  });
  requerir("crear", rCrear.ok === true, json(rCrear).slice(0, 300));
  const creado = await c.productoBase.findFirst({ where: { nombre: `Creado ${marca}` } });
  igual("crear desde el depósito: el local lo sigue y la fila del depósito nace con su %", [await filaEn(creado.id, locales[3]), await filaEn(creado.id, dep)], [NACE, [1000, 1450, 45, "MARGEN_PORCENTUAL", null]]);

  const paraHeredar = await soloDeposito("Para heredar");
  const paraHeredarCigarro = await producto("Cigarrillo para heredar", { precio_costo: 1000, precio_venta: 1300, margen: 30 }, { deposito: RECARGO(300, 1300) });
  const rSync = await pedir(R.sincronizar, "POST", `/api/grupos/${grupo.id}/sync-productos`, { cuerpo: {}, params: { id: String(grupo.id) } });
  requerir("sincronizar", rSync.ok === true, json(rSync).slice(0, 300));
  igual("sincronizar el grupo", await filaEn(paraHeredar.baseId, locales[2]), NACE);
  const rLocal = await pedir(R.locales, "POST", "/api/locales", { cuerpo: { nombre: `${marca}-nuevo`, tipo: "local", grupoId: grupo.id } });
  requerir("crear un local", rLocal.ok === true, json(rLocal).slice(0, 300));
  igual("un local nuevo", await filaEn(paraHeredar.baseId, rLocal.data), NACE);
  const suma = await c.local.create({ data: { nombre: `${marca}-se-suma`, es_deposito: false } });
  const rSuma = await pedir(R.grupoLocales, "POST", `/api/grupos/${grupo.id}/locales`, { cuerpo: { localId: suma.id }, params: { id: String(grupo.id) } });
  requerir("sumar un local al grupo", rSuma.ok === true, json(rSuma).slice(0, 300));
  igual("un local que se suma al grupo", await filaEn(paraHeredar.baseId, suma), NACE);
  await c.configuracionLocal.create({ data: { localId: suma.id, exigirOperador: false } });
  const enSuma = (await leer(paraHeredarCigarro, suma)).item;
  igual("los cigarrillos: el local nuevo arranca con el recargo del depósito", [n(enSuma.precioVenta), enSuma.reglaPrecio, n(enSuma.recargoFijoUnidad)], [1300, "RECARGO_FIJO_UNIDAD", 300]);
  await guardar(paraHeredarCigarro, (f) => ({ ...f, recargoFijoUnidad: 400, precio_venta: 1400 }));
  igual("y si el depósito lo cambia, también", (await filaEn(paraHeredarCigarro.baseId, suma)).slice(0, 3), [1000, 1400, null]);

  const compradoPorLocal = await soloDeposito("Comprado por un local");
  await recibir(compradoPorLocal, 1000, locales[1]);
  igual("comprárselo un local a un proveedor", await filaEn(compradoPorLocal.baseId, locales[1]), NACE);

  const importadoPorLocal = await soloDeposito("Importado por un local");
  await importar(importadoPorLocal, { costo: 1000, venta: 1450 }, locales[1]);
  igual("importar desde un local", await filaEn(importadoPorLocal.baseId, locales[1]), NACE);
  igual("y los demás locales, en la importación del depósito", await (async () => {
    const p = await soloDeposito("Importado por el depósito");
    await importar(p, { costo: 1000, venta: 1450, margen: 45 });
    return filaEn(p.baseId, locales[4]);
  })(), NACE);

  // Sin fila en el local, la pantalla muestra —y reenvía— el precio de la ficha.
  const editadoEnLocal = await producto("Editado en un local", { ...EN_40, precio_venta: 1450, redondeo_100: false }, { deposito: { margen: 40, precio_venta: 1450 } });
  await guardar(editadoEnLocal, (f) => ({ ...f, codigo_barra_propio: `78${String(Date.now()).slice(-10)}` }), locales[1]);
  igual("guardarlo desde un local donde no estaba", (await filaEn(editadoEnLocal.baseId, locales[1]))?.slice(0, 3), [1000, 1450, null]);

  const enviado = await soloDeposito("Enviado");
  const plEnviado = await c.productoLocal.findUnique({ where: { id: enviado.ids.deposito }, include: { base: true } });
  await c.stockLocal.create({ data: { localId: dep.id, productoId: plEnviado.id, cantidad: 10 } });
  await c.$transaction((tx) => crearTransferencia({
    tx, origenId: dep.id, destinoId: locales[1].id, creadoPorId: usuario.id, politicaStockOrigen: DESCONTAR_Y_TRANSITO,
    items: [{ baseId: enviado.baseId, productoLocalOrigenId: plEnviado.id, cantidad: 2, unidadEnviada: "UNIDAD", factorPack: 1, productoLocalOrigen: plEnviado }],
  }));
  igual("enviarlo a un local", await filaEn(enviado.baseId, locales[1]), NACE);
  const recibido = await soloDeposito("Recibido");
  const plRecibido = await c.productoLocal.findUnique({ where: { id: recibido.ids.deposito }, include: { base: true } });
  await c.$transaction(async (tx) => asegurarProductoEnElLocal(tx, {
    localId: locales[1].id, producto: plRecibido, existentes: new Map(), nuevas: await filasQueFaltan(tx, locales[1].id, [recibido.baseId], new Map()),
  }));
  igual("recibirlo en un local", await filaEn(recibido.baseId, locales[1]), NACE);

  const sinFila = await producto("Sin fila en el depósito", EN_40, {});
  const rStock = await pedir(R.stock, "GET", `/api/stock_locales/listar?localId=${dep.id}`);
  requerir("listar el stock", rStock.ok === true, json(rStock).slice(0, 300));
  igual("la fila del depósito que falta nace con su %, no siguiendo a nadie", await filaEn(sinFila.baseId, dep), [1000, 1400, 40, "MARGEN_PORCENTUAL", null]);

  const promovido = await producto("Promovido", { ...EN_40, creadoEnLocalId: locales[0].id }, { creador: { precio_venta: 1400 } });
  const rPromover = await pedir(R.promover, "POST", "/api/productos/promover-a-deposito", { cuerpo: { baseId: promovido.baseId }, local: locales[0] });
  requerir("promover", rPromover.ok === true, json(rPromover).slice(0, 300));
  igual("promover: el que lo creó conserva su %, el depósito nace con él y los demás lo siguen", [
    await filaEn(promovido.baseId, locales[0]), await filaEn(promovido.baseId, dep), await filaEn(promovido.baseId, locales[1]),
  ], [
    [1000, 1400, 40, "MARGEN_PORCENTUAL", null], [1000, 1400, 40, "MARGEN_PORCENTUAL", null], [1000, 1400, null, "MARGEN_PORCENTUAL", null],
  ]);
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
