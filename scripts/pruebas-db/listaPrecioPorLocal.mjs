// APLICAR UNA LISTA LE PONE A CADA LOCAL EL PRECIO DE SU REGLA, Y DESHACER Y
// CANCELAR SE LO DEVUELVEN, CONTRA POSTGRES (2026-12-25).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/listaPrecioPorLocal.mjs
//
// EL CASO: las listas del 4/11 y del 25/11 subieron el costo y dejaron el precio
// viejo en los locales con margen propio o recargo fijo: aplicar calculaba el
// precio con la regla del local y lo tiraba si el que tenía no era el de la ficha.
//
// Todo por las rutas reales de la pantalla: `importar`, `aplicar`, `revertir` y
// `cancelar`. La historia de precios de la que sale el deshacer la escriben los
// triggers, así que esto no se puede probar sin la base.
//
// Que con un costo que baja valga la regla está en `aplicacion.test.mjs`: una
// baja queda fuera del rango del proveedor y la tiene que confirmar una persona.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-precio-por-local-0123456789abcdef";
const { NextRequest } = await import("next/server");
const XLSX = (await import("xlsx")).default;

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const R = {
  importar: await import("../../app/api/proveedores/listas/importar/route.js"),
  aplicar: await import("../../app/api/proveedores/listas/[id]/aplicar/route.js"),
  revertir: await import("../../app/api/proveedores/listas/[id]/revertir/route.js"),
  cancelar: await import("../../app/api/proveedores/listas/[id]/cancelar/route.js"),
};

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

const marca = `ci-porlocal-${Date.now()}`;

try {
  seccion("Siembra");
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const locales = [];
  for (let i = 0; i < 6; i++) {
    const l = await c.local.create({ data: { nombre: `${marca}-local-${i}`, es_deposito: false } });
    await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
    locales.push(l);
  }
  for (const l of [dep, ...locales]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = await c.usuario.create({
    data: { nombre: marca, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true },
  });
  const proveedor = await c.proveedor.create({
    data: {
      nombre: `${marca}-proveedor`, creadoEnLocalId: dep.id, parserListaId: "ARCOR_XLSX",
      listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 60,
      listaRecargoPct: 0, listaImpuestosDefinidos: true, listaImpuestoAdicionalPct: 0,
    },
  });

  /** Un producto con sus códigos y sus ubicaciones, en el orden de `locales`; `deposito` es la del depósito. */
  async function producto(nombre, codigos, ficha, ubicaciones) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, proveedor_id: proveedor.id,
        unidad_medida: "unidad", redondeo_100: true, activo: true, ...ficha,
      },
    });
    for (const codigoInterno of codigos) {
      await c.productoCodigoProveedor.create({
        data: { grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: base.id, codigoInterno, activo: true, origenAlta: "VINCULACION_MANUAL" },
      });
    }
    const ids = {};
    let i = 0;
    for (const [clave, data] of Object.entries(ubicaciones)) {
      const pl = await c.productoLocal.create({
        data: { localId: clave === "deposito" ? dep.id : locales[i++].id, baseId: base.id, activo: true, precio_costo: ficha.precio_costo, ...data },
      });
      ids[clave] = pl.id;
    }
    return { baseId: base.id, ids };
  }
  /** Los precios de hoy, por local. */
  const precios = async (p) => {
    const filas = await c.productoLocal.findMany({ where: { baseId: p.baseId }, select: { id: true, precio_venta: true } });
    const de = new Map(filas.map((f) => [f.id, f.precio_venta === null ? null : Number(f.precio_venta)]));
    return Object.fromEntries(Object.entries(p.ids).map(([k, id]) => [k, de.get(id)]));
  };
  const costos = async (p) =>
    [...new Set((await c.productoLocal.findMany({ where: { baseId: p.baseId } })).map((f) => Number(f.precio_costo)))];
  const ponerPrecio = (id, precio_venta) => c.productoLocal.update({ where: { id }, data: { precio_venta } });

  const ANTES_MARGEN = { margen40: 1400, aMano: 1700, masAlto: 2500, sinPrecio: null, comoLaFicha: 1300, justoLaFichaNueva: 2000 };
  const porMargen = await producto("Por margen", ["8100001"], { precio_costo: 1000, precio_venta: 1300, margen: 30 }, {
    margen40: { margen: 40, precio_venta: 1400 },
    aMano: { precio_venta: 1700 },
    masAlto: { margen: 40, precio_venta: 2500 },
    sinPrecio: { margen: 40, precio_venta: null },
    comoLaFicha: { precio_venta: 1300 },
    // Su regla da 1.800 y ya tiene 2.000, que es lo que va a valer la ficha: la
    // lista no lo escribe, y deshacer no puede creer que sí.
    justoLaFichaNueva: { margen: 20, precio_venta: 2000 },
  });
  const carton = await producto(
    "Carton x10", ["8100002"],
    { precio_costo: 40260, precio_venta: 46000, margen: 12, unidad_medida: "pack", factor_pack: 10 },
    // Con un margen viejo guardado, que en recargo fijo no rige.
    { recargo300: { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 300, margen: 5, precio_venta: 44000 } }
  );
  // Dos renglones de la lista para el mismo producto: manda el último.
  const doble = await producto("En dos renglones", ["8100004", "8100005"], { precio_costo: 1000, precio_venta: 1300, margen: 30 }, {
    subeEnLosDos: { margen: 40, precio_venta: 1400 },
    subeSoloEnElPrimero: { margen: 40, precio_venta: 2000 },
  });
  const ANTES_DOBLE = { subeEnLosDos: 1400, subeSoloEnElPrimero: 2000 };

  /** Una ruta como la llama la pantalla. */
  async function llamar(ruta, metodo, url, { cuerpo, formulario, id } = {}) {
    const headers = { cookie: cookiesDelUsuario(await leerUsuario(c, usuario.id), { localId: dep.id, esDeposito: true }) };
    if (cuerpo !== undefined) headers["content-type"] = "application/json";
    const req = new NextRequest(new URL(url, "http://ci"), { method: metodo, headers, body: formulario ?? (cuerpo && JSON.stringify(cuerpo)) });
    let res;
    await conAuditoriaPropia(async () => {
      res = await ruta[metodo](req, { params: Promise.resolve({ id: String(id) }) });
      await flushAuditoria(c, getStore());
    }, {});
    return res.json();
  }
  async function importar(renglones) {
    const wb = XLSX.utils.book_new();
    const aoa = [
      ["Producto", "Descripción", "U.M.", "UxBU", "Precio S/IVA", "Precio C/IVA"],
      ...renglones.map(([codigo, precio, uxbu = 1]) => [codigo, `RENGLON ${codigo}`, "UN", uxbu, Math.round((precio / 1.21) * 100) / 100, precio]),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), "Hoja1");
    const formulario = new FormData();
    formulario.append("archivo", new File([Buffer.from(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }))], "lista.xlsx"), "lista.xlsx");
    formulario.append("proveedorId", String(proveedor.id));
    const r = await llamar(R.importar, "POST", "/api/proveedores/listas/importar", { formulario });
    requerir("la lista se importa", r.ok === true, json(r).slice(0, 400));
    return r.importacionId;
  }
  async function aplicar(id, renglones, modoPrecioVenta) {
    const r = await llamar(R.aplicar, "POST", `/api/proveedores/listas/${id}/aplicar`, { cuerpo: { modoPrecioVenta }, id });
    requerir("la lista se aplica entera", r.ok === true && r.resumen?.aplicadas === renglones, json(r).slice(0, 900));
  }
  const previa = async (id) => {
    const p = await llamar(R.revertir, "GET", `/api/proveedores/listas/${id}/revertir`, { id });
    const { revierten, ventasQueSeTocan, omitidos } = p.resumen ?? {};
    return { revierten, ventasQueSeTocan, omitidos };
  };
  async function deshacer(id) {
    const r = await llamar(R.revertir, "POST", `/api/proveedores/listas/${id}/revertir`, { cuerpo: { confirmacion: await previa(id) }, id });
    requerir("se deshace", r.ok === true, json(r).slice(0, 400));
  }
  ok("sembrado", true);

  const id = await importar([["8100001", 1500], ["8100002", 4600, 10], ["8100004", 1500], ["8100005", 1100]]);

  seccion("Aplicar: cada local, el precio de su regla");
  await aplicar(id, 4);
  const DESPUES = { margen40: 2100, aMano: 2000, masAlto: 2500, sinPrecio: 2100, comoLaFicha: 2000, justoLaFichaNueva: 2000 };
  igual("margen propio 2.100; sin regla, el del depósito; el más alto y el que ya valía más no cambian", await precios(porMargen), DESPUES);
  igual("cartón x10 con recargo de $300: 49.000", await precios(carton), { recargo300: 49000 });
  igual("el costo les llegó a todos", [await costos(porMargen), await costos(carton)], [[1500], [46000]]);
  igual("en dos renglones manda el último, sin dejar el precio del primero", [await precios(doble), await costos(doble)], [{ subeEnLosDos: 1600, subeSoloEnElPrimero: 2000 }, [1100]]);

  seccion("Deshacer: cada local vuelve al suyo");
  await deshacer(id);
  igual("los del margen, y el que no tenía precio propio vuelve a no tenerlo", await precios(porMargen), ANTES_MARGEN);
  igual("el del recargo", await precios(carton), { recargo300: 44000 });
  igual("el de los dos renglones", await precios(doble), ANTES_DOBLE);
  igual("y el costo", [await costos(porMargen), await costos(carton), await costos(doble)], [[1000], [40260], [1000]]);

  seccion("Aplicar de nuevo con otro precio a mano: vuelve a ése, no al de la primera vez");
  await ponerPrecio(porMargen.ids.margen40, 1600);
  await aplicar(id, 4);
  igual("se aplica igual", (await precios(porMargen)).margen40, 2100);
  await deshacer(id);
  igual("vuelve a 1.600", await precios(porMargen), { ...ANTES_MARGEN, margen40: 1600 });

  seccion("Mantener el precio de venta: ningún precio se mueve");
  await aplicar(id, 4, "MANTENER_VENTA");
  igual("ni al aplicar", [await precios(porMargen), await precios(carton), await costos(porMargen)], [{ ...ANTES_MARGEN, margen40: 1600 }, { recargo300: 44000 }, [1500]]);
  await deshacer(id);
  igual("ni al deshacer", [await precios(porMargen), await precios(carton), await costos(porMargen)], [{ ...ANTES_MARGEN, margen40: 1600 }, { recargo300: 44000 }, [1000]]);

  seccion("Cancelar: lo mismo, y lo que alguien cambió después no se toca");
  await ponerPrecio(porMargen.ids.margen40, 1400);
  await aplicar(id, 4);
  await ponerPrecio(porMargen.ids.sinPrecio, 2222);
  const x = await llamar(R.cancelar, "POST", `/api/proveedores/listas/${id}/cancelar`, { cuerpo: { confirmacion: await previa(id) }, id });
  requerir("se cancela", x.ok === true, json(x).slice(0, 300));
  igual("1.400 el del margen; el cambiado después queda", await precios(porMargen), { ...ANTES_MARGEN, sinPrecio: 2222 });
  igual("44.000 el del recargo", await precios(carton), { recargo300: 44000 });

  // ── EL COSTO LLEGA A TODOS, Y CADA LOCAL CON SU REGLA (2026-12-29) ────────

  /** `{ clave: [costo, venta, %] }`; con recargo fijo, `$300` en lugar del %. */
  const conRegla = async (p) => {
    const b = await c.productoBase.findUnique({ where: { id: p.baseId } });
    const de = new Map((await c.productoLocal.findMany({ where: { baseId: p.baseId } })).map((f) => [f.id, f]));
    const n = (v) => (v === null ? null : Number(v));
    const fila = (f) => [n(f.precio_costo), n(f.precio_venta), f.reglaPrecio === "RECARGO_FIJO_UNIDAD" ? `$${n(f.recargoFijoUnidad)}` : n(f.margen)];
    return {
      ficha: [n(b.precio_costo), n(b.precio_venta), n(b.margen)],
      ...Object.fromEntries(Object.entries(p.ids).map(([k, plId]) => [k, fila(de.get(plId))])),
    };
  };

  const dos = await producto("Depósito en 40", ["8200001"], { precio_costo: 1000, precio_venta: 1400, margen: 40 }, {
    deposito: { margen: 40, precio_venta: 1400 },
    puso30: { margen: 30, precio_venta: 1300 },
    sigue: { precio_venta: 1200 },
  });
  // EL CASO: la lista 38 (2026-12-16) le subió el costo a la ficha y salteó al
  // local que tenía 13.800, un costo viejo que nadie podía cambiarle.
  const rosamonte = await producto("Rosamonte 500g", ["8200002"], { precio_costo: 15000, precio_venta: 20000, margen: 33.33 }, {
    deposito: { margen: 33.33, precio_venta: 20000 },
    trabado: { margen: 33.33, precio_costo: 13800, precio_venta: 18400 },
    alDia: { precio_venta: 20000 },
  });
  const cigarrillos = await producto("Cigarrillos x10", ["8200003"], { precio_costo: 40000, precio_venta: 45000, margen: 12.5, unidad_medida: "pack", factor_pack: 10 }, {
    deposito: { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 500, precio_venta: 45000 },
    con300: { reglaPrecio: "RECARGO_FIJO_UNIDAD", recargoFijoUnidad: 300, precio_venta: 43000 },
    sigue: { precio_venta: 45000 },
  });
  const antes = [await conRegla(dos), await conRegla(rosamonte), await conRegla(cigarrillos)];
  const lista = await importar([["8200001", 1500], ["8200002", 18988.46], ["8200003", 4600, 10]]);

  seccion("Mantener el precio de venta: llega el costo a todos y ningún precio se mueve");
  await aplicar(lista, 3, "MANTENER_VENTA");
  const conCosto = (estado, costo) => Object.fromEntries(Object.entries(estado).map(([k, [, venta, regla]]) => [k, [costo, venta, regla]]));
  igual("también al que lo tenía trabado", [await conRegla(dos), await conRegla(rosamonte)], [conCosto(antes[0], 1500), conCosto(antes[1], 18988.46)]);
  await deshacer(lista);
  igual("deshacer: cada uno a su costo", [await conRegla(dos), await conRegla(rosamonte), await conRegla(cigarrillos)], antes);

  seccion("Aplicar: el que puso su %, el que sigue al depósito y el costo trabado");
  await aplicar(lista, 3);
  igual("2.100 el depósito y el que lo sigue; 2.000 el que puso 30, que sigue en 30", await conRegla(dos), {
    ficha: [1500, 2100, 40], deposito: [1500, 2100, 40], puso30: [1500, 2000, 30], sigue: [1500, 2100, null],
  });
  igual("Rosamonte: el que estaba en 13.800 queda en 18.988,46 y 25.400", await conRegla(rosamonte), {
    ficha: [18988.46, 25400, 33.33], deposito: [18988.46, 25400, 33.33], trabado: [18988.46, 25400, 33.33], alDia: [18988.46, 25400, null],
  });
  igual("cigarrillos: el de $300 sigue con sus $300 y el que no tiene, con los $500 del depósito", await conRegla(cigarrillos), {
    ficha: [46000, 51000, 12.5], deposito: [46000, 51000, "$500"], con300: [46000, 49000, "$300"], sigue: [46000, 51000, null],
  });
  await deshacer(lista);
  igual("deshacer: Rosamonte vuelve a 13.800 y a su precio, y los demás a 15.000", await conRegla(rosamonte), antes[1]);
  igual("y los otros dos, a lo suyo", [await conRegla(dos), await conRegla(cigarrillos)], [antes[0], antes[2]]);

  seccion("Cancelar devuelve lo mismo");
  await aplicar(lista, 3);
  const cancelada = await llamar(R.cancelar, "POST", `/api/proveedores/listas/${lista}/cancelar`, { cuerpo: { confirmacion: await previa(lista) }, id: lista });
  requerir("se cancela", cancelada.ok === true, json(cancelada).slice(0, 300));
  igual("el costo de cada local", [await conRegla(dos), await conRegla(rosamonte), await conRegla(cigarrillos)], antes);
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
