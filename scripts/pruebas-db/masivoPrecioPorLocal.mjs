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
const R = {
  preview: await import("../../app/api/productos/precios/preview/route.js"),
  apply: await import("../../app/api/productos/precios/apply/route.js"),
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
      const pl = await c.productoLocal.create({
        data: { localId: locales[i++].id, baseId: base.id, activo: true, precio_costo: ficha.precio_costo, ...data },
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

  async function llamar(ruta, url, cuerpo, local = dep) {
    const headers = {
      cookie: cookiesDelUsuario(await leerUsuario(c, usuario.id), { localId: local.id, esDeposito: local === dep }),
      "content-type": "application/json",
    };
    const req = new NextRequest(new URL(url, "http://ci"), { method: "POST", headers, body: json({ localId: local.id, ...cuerpo }) });
    let res;
    await conAuditoriaPropia(async () => {
      res = await ruta.POST(req);
      await flushAuditoria(c, getStore());
    }, {});
    return res.json();
  }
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
  async function deshacer(operacion) {
    const correr = async (nombre, args) => {
      const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, {
        usuario: await leerUsuario(c, usuario.id), clienteId: null, origen: "http://ci", db: c,
      });
      const texto = r.content?.[0]?.text ?? "";
      requerir(`${nombre} contesta`, r.isError !== true, texto.slice(0, 300));
      return JSON.parse(texto);
    };
    const args = { operacion, localId: dep.id };
    const { confirmacionId } = await correr("previsualizar_deshacer_cambio_precio", args);
    await correr("deshacer_cambio_precio", { ...args, confirmacionId });
  }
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
    aMano: [1500, 1700],
    comoLaFicha: [1500, 2000],
    masAlto: [1500, 2500],
    costoPropio: [1050, 1500],
    costoPropioComoLaFicha: [1050, 1300],
    sinPrecioNiCosto: [1500, 2100],
    margenComoLaFicha: [1500, 2100],
  };
  const opVarios = await masivo(varios, 1500);
  igual("margen 40: 2.100; a mano, más alto y con costo propio no cambian de precio", await estado(varios), DESPUES);
  igual("revisado solo el que cambió de importe", await revisados(varios), ["margen40", "comoLaFicha", "sinPrecioNiCosto", "margenComoLaFicha"]);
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
  igual("con un anterior equivocado decide lo mismo", await estado(vieja), { ficha: [1500, 2000], margen40: [1500, 2100], costoPropio: [1050, 1500] });

  seccion("Los otros modos, como siempre: el de la ficha, y solo si tenía el anterior");
  // Solo la condición de siempre: el costo y la venta, cada uno por su lado.
  const comoSiempre = (costo, venta) => ({
    ficha: [costo, venta],
    margen40: [costo, 1400],
    aMano: [costo, 1700],
    comoLaFicha: [costo, venta],
    masAlto: [costo, 2500],
    costoPropio: [1050, 1500],
    costoPropioComoLaFicha: [1050, venta],
    sinPrecioNiCosto: [costo, venta],
    margenComoLaFicha: [costo, venta],
  });
  const keep = await producto("Mantener", FICHA, UBICACIONES);
  await masivo(keep, 1500, { pricingMode: "KEEP_VENTA" });
  igual("KEEP_VENTA", await estado(keep), comoSiempre(1500, 1300));
  const set = await producto("A mano", FICHA, UBICACIONES);
  await masivo(set, 1500, { pricingMode: "SET_VENTA", ventaNueva: 1900 });
  igual("SET_VENTA", await estado(set), comoSiempre(1500, 1900));
  const margenMasivo = await producto("Margen masivo", FICHA, UBICACIONES);
  await masivo(margenMasivo, 1500, { metodo: "MARGEN_MASIVO" });
  igual("margen masivo", await estado(margenMasivo), comoSiempre(1500, 2000));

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
  igual("ficha y local en 1.100; el precio a mano no cambia", await estado(pant), { ficha: [820, 1100], margen30: [820, 1100], aMano: [820, 950] });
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
  igual("el de a mano queda en 2.000", await estado(xMano), { ficha: [1500, 2000], margen40: [1500, 1400], comoLaFicha: [1500, 2000] });
  igual("el otro sale de su margen", await estado(xCosto), { ficha: [1600, 2100], margen40: [1600, 2300], comoLaFicha: [1600, 2100] });
  await deshacer(opExcel);
  igual("deshacerla devuelve los dos", [await estado(xMano), await estado(xCosto)], antesExcel);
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
