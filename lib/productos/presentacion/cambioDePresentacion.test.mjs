// Candados del cambio de presentación (2026-12-08). La foto tiene la forma
// exacta que arma `foto()` de `cambioDePresentacionServer.js` —ficha con los
// montos en número, una ubicación por ProductoLocal con su stock y los
// documentos abiertos ya agrupados—: si esa forma cambia, cambia acá.
//
// El caso es el de Poosh: x38 que pasa a x40, con stock en el depósito y en
// dos locales, uno heredando el precio de la ficha y otro con precio propio.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AL_DESHACER,
  CONSERVAR_STOCK,
  RESULTADO,
  TEXTO_PRESENTACION,
  cambiosParaLaBitacora,
  cantidadConservandoBultos,
  huellaDelDeshacerPresentacion,
  planDeDeshacerPresentacion,
  planificarCambioDePresentacion,
} from "./cambioDePresentacion.js";

const DEPOSITO = 1;
const LOCAL_HEREDA = 2;
const LOCAL_PROPIO = 3;

const sinDocumentos = () => ({ transferencias: [], pedidosDeposito: [], pedidosProveedor: [], recepciones: [], ventasEnEspera: [], controlesAbiertos: [] });

/** Un producto como lo devuelve `foto()`. */
function poosh({ id = 10, factor = 38, costo = 38000, venta = 49400, margen = 30, creadoEnLocalId = null, documentos = sinDocumentos(), stocks = [95, 40, 10], redondeo = false } = {}) {
  return {
    base: {
      id,
      nombre: `Poosh ${id}`,
      grupoId: 1,
      unidad_medida: "pack",
      factor_pack: factor,
      sueltos_por_unidad: null,
      precio_costo: costo,
      precio_venta: venta,
      margen,
      redondeo_100: redondeo,
      creadoEnLocalId,
      es_combo: false,
    },
    ubicaciones: [
      {
        localId: DEPOSITO,
        local: "Depósito",
        esDeposito: true,
        pl: { id: id * 10 + 1, precio_costo: costo, precio_venta: null, margen: null, reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null },
        stock: { id: id * 10 + 1, cantidad: stocks[0], enTransito: 0 },
      },
      {
        localId: LOCAL_HEREDA,
        local: "Local que hereda",
        esDeposito: false,
        pl: { id: id * 10 + 2, precio_costo: null, precio_venta: null, margen: null, reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null },
        stock: { id: id * 10 + 2, cantidad: stocks[1], enTransito: 0 },
      },
      {
        localId: LOCAL_PROPIO,
        local: "Local con precio propio",
        esDeposito: false,
        pl: { id: id * 10 + 3, precio_costo: null, precio_venta: 57000, margen: null, reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null },
        stock: { id: id * 10 + 3, cantidad: stocks[2], enTransito: 0 },
      },
    ],
    documentos,
  };
}

const plan = (operaciones, productos, { operandoEnLocalId = DEPOSITO } = {}) =>
  planificarCambioDePresentacion({
    operaciones,
    productos: new Map(productos.map((p) => [p.base.id, p])),
    operandoEnLocalId,
    depositoLocalId: DEPOSITO,
  });

const ubic = (paso, localId) => paso.ubicaciones.find((u) => u.localId === localId);

test("cambio_proveedor x38 → x40: unidades iguales en todas las ubicaciones, costo por unidad igual y por bulto × 40", () => {
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [poosh()]);
  assert.equal(p.bloqueadas, 0);
  assert.equal(p.cambia, true);
  const [e] = p.escrituras;
  assert.deepEqual(e.stocks, [], "no se escribe stock");
  for (const u of p.pasos[0].ubicaciones) {
    assert.equal(u.stock.despues.unidades, u.stock.antes.unidades, u.local);
    assert.equal(u.costo.despues.unidad, u.costo.antes.unidad, u.local);
    assert.equal(u.costo.despues.bulto, u.costo.antes.unidad * 40, u.local);
  }
  assert.equal(e.base.despues.factor_pack, 40);
  assert.equal(e.base.despues.precio_costo, 40000);
  // El depósito: 2 bultos + 19 pasan a leerse 2 bultos + 15.
  assert.deepEqual(ubic(p.pasos[0], DEPOSITO).stock.antes, { unidades: 95, bultos: 2, sueltas: 19 });
  assert.deepEqual(ubic(p.pasos[0], DEPOSITO).stock.despues, { unidades: 95, bultos: 2, sueltas: 15 });
});

test("el precio por unidad de los locales no cambia; el que hereda sigue heredando y el propio pasa a × 40/38", () => {
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [poosh()]);
  const paso = p.pasos[0];
  for (const l of [LOCAL_HEREDA, LOCAL_PROPIO]) {
    assert.equal(ubic(paso, l).precio.despues.unidad, ubic(paso, l).precio.antes.unidad, `local ${l}`);
  }
  assert.equal(ubic(paso, LOCAL_HEREDA).precio.hereda, true);
  assert.equal(ubic(paso, LOCAL_PROPIO).precio.despues.bulto, 60000);
  const [e] = p.escrituras;
  assert.equal(e.locales.find((l) => l.localId === LOCAL_HEREDA), undefined, "el que hereda no se escribe");
  assert.deepEqual(e.locales.find((l) => l.localId === LOCAL_PROPIO).despues, { precio_costo: null, precio_venta: 60000 });
  // El depósito: la ficha sigue su margen del 30 % sobre el costo nuevo.
  assert.equal(e.base.despues.precio_venta, 52000);
  assert.equal(ubic(paso, DEPOSITO).precio.despues.bulto, 52000);
});

test("correccion sin conservarStock: no se puede aplicar, pero muestra las dos opciones por ubicación", () => {
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "correccion" }], [poosh()]);
  assert.equal(p.bloqueadas, 1);
  assert.equal(p.cambia, false);
  const paso = p.pasos[0];
  assert.equal(paso.resultado, RESULTADO.BLOQUEADA);
  assert.equal(paso.texto, TEXTO_PRESENTACION.SIN_ELEGIR_STOCK);
  assert.deepEqual(ubic(paso, DEPOSITO).stock.opciones, {
    unidades: { unidades: 95, bultos: 2, sueltas: 15 },
    bultos: { unidades: 99, bultos: 2, sueltas: 19 },
  });
  assert.deepEqual(ubic(paso, LOCAL_HEREDA).stock.opciones.bultos, { unidades: 42, bultos: 1, sueltas: 2 });
  assert.deepEqual(ubic(paso, LOCAL_PROPIO).stock.opciones.bultos, { unidades: 10, bultos: 0, sueltas: 10 });
});

test("correccion con bultos escribe exactamente lo que mostró la previsualización; con unidades no escribe stock", () => {
  const sin = plan([{ productoId: 10, factorPack: 40, motivo: "correccion" }], [poosh()]).pasos[0];
  const con = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }], [poosh()]);
  assert.equal(con.bloqueadas, 0);
  for (const s of con.escrituras[0].stocks) {
    assert.equal(s.despues.cantidad, ubic(sin, s.localId).stock.opciones.bultos.unidades, s.local);
  }
  assert.deepEqual(con.escrituras[0].stocks.map((s) => [s.localId, s.antes.cantidad, s.despues.cantidad]), [
    [DEPOSITO, 95, 99],
    [LOCAL_HEREDA, 40, 42],
  ]);
  const uni = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: "unidades" }], [poosh()]);
  assert.deepEqual(uni.escrituras[0].stocks, []);
  for (const u of uni.pasos[0].ubicaciones) assert.deepEqual(u.stock.despues, ubic(sin, u.localId).stock.opciones.unidades);
});

test("conservar bultos con stock negativo conserva los bultos con su signo, y con sueltos usa la escala de los sueltos", () => {
  assert.equal(cantidadConservandoBultos(-80, { factorViejo: 38, factorNuevo: 40, sueltos: null }), -84);
  // 2 bultos de 6 atados de 10 sueltos (120 por bulto) + 15 sueltos; a bultos de 8 atados: 2 × 160 + 15.
  assert.equal(cantidadConservandoBultos(255, { factorViejo: 6, factorNuevo: 8, sueltos: 10 }), 335);
});

test("conservarCosto bulto: los costos guardados no cambian y el depósito no recalcula su precio", () => {
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor", conservarCosto: "bulto" }], [poosh()]);
  const [e] = p.escrituras;
  assert.equal(e.base.despues.precio_costo, 38000);
  assert.equal(e.base.despues.precio_venta, 49400, "sin cambio de costo, la regla no corre");
  assert.equal(ubic(p.pasos[0], DEPOSITO).costo.despues.bulto, 38000);
  assert.equal(ubic(p.pasos[0], DEPOSITO).costo.despues.unidad, 950);
  // El local que hereda: el precio de la ficha por unidad bajaría, así que deja de heredar.
  assert.equal(ubic(p.pasos[0], LOCAL_HEREDA).precio.despues.unidad, 1300);
  assert.match(p.pasos[0].avisos.join(" "), /deja de heredarlo/);
});

test("un precio redondeado a 100 que cambia el unitario corta la herencia del local y lo avisa", () => {
  // 38000 + 30 % = 49400; a x40, 40000 + 30 % = 52000, redondeado da 52000: igual.
  // Con costo 37900 (997,37/u): x38 → 49270 → 49300 (1297,37/u); x40 → 39894,74 → 51863,16 → 51900 (1297,5/u).
  const prod = poosh({ costo: 37900, venta: 49300, redondeo: true });
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [prod]);
  const paso = p.pasos[0];
  assert.equal(p.escrituras[0].base.despues.precio_venta, 51900);
  assert.equal(ubic(paso, LOCAL_HEREDA).precio.hereda, false);
  assert.equal(ubic(paso, LOCAL_HEREDA).precio.despues.unidad, ubic(paso, LOCAL_HEREDA).precio.antes.unidad);
  assert.match(paso.avisos.join(" "), /Local que hereda: heredaba el precio/);
});

test("la ficha de un local (producto exclusivo): su precio conserva el unitario, sin regla de depósito", () => {
  const prod = poosh({ creadoEnLocalId: LOCAL_PROPIO });
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [prod], { operandoEnLocalId: LOCAL_PROPIO });
  assert.equal(p.bloqueadas, 0);
  assert.equal(p.escrituras[0].base.despues.precio_venta, 52000);
  // Y el depósito no puede cambiarla.
  const ajeno = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [prod], { operandoEnLocalId: DEPOSITO });
  assert.equal(ajeno.pasos[0].texto, TEXTO_PRESENTACION.NO_ES_DUENO);
});

test("en el depósito con precio propio: con margen se recalcula; sin regla queda el precio fijo", () => {
  const conMargen = poosh();
  // 38000 + 25 % = 47500; con el costo nuevo, 40000 + 25 % = 50000.
  conMargen.ubicaciones[0].pl = { ...conMargen.ubicaciones[0].pl, precio_venta: 47500, margen: 25 };
  const a = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [conMargen]);
  assert.equal(a.escrituras[0].locales.find((l) => l.localId === DEPOSITO).despues.precio_venta, 50000);
  const fijo = poosh({ margen: null });
  fijo.ubicaciones[0].pl = { ...fijo.ubicaciones[0].pl, precio_venta: 50000 };
  const b = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [fijo]);
  assert.equal(b.escrituras[0].base.despues.precio_venta, 49400, "la ficha sin margen: precio fijo");
  // Su costo propio conserva el unitario; su precio fijo no se toca.
  assert.deepEqual(b.escrituras[0].locales.find((l) => l.localId === DEPOSITO).despues, { precio_costo: 40000, precio_venta: 50000 });
});

test("masivo: tres productos en una llamada, todos o ninguno", () => {
  const ops = [10, 11, 12].map((productoId) => ({ productoId, factorPack: 40, motivo: "cambio_proveedor" }));
  const p = plan(ops, [poosh({ id: 10 }), poosh({ id: 11 }), poosh({ id: 12 })]);
  assert.equal(p.escrituras.length, 3);
  assert.equal(p.bloqueadas, 0);
  const uno = plan([...ops.slice(0, 2), { productoId: 12, factorPack: 1, motivo: "cambio_proveedor" }], [poosh({ id: 10 }), poosh({ id: 11 }), poosh({ id: 12 })]);
  assert.equal(uno.bloqueadas, 1, "uno mal y la llamada entera no se aplica");
});

test("lo que no se puede: kilo, combo, factor inválido, sin motivo, repetido, no existe, ya está así", () => {
  const kilo = poosh();
  kilo.base.unidad_medida = "kg";
  const combo = poosh({ id: 11 });
  combo.base.es_combo = true;
  const casos = [
    [[{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [kilo], TEXTO_PRESENTACION.KILO],
    [[{ productoId: 11, factorPack: 40, motivo: "cambio_proveedor" }], [combo], TEXTO_PRESENTACION.COMBO],
    [[{ productoId: 10, factorPack: 40, unidadMedida: "kg", motivo: "cambio_proveedor" }], [poosh()], TEXTO_PRESENTACION.KILO],
    [[{ productoId: 10, factorPack: 1.5, motivo: "cambio_proveedor" }], [poosh()], TEXTO_PRESENTACION.FACTOR],
    [[{ productoId: 10, factorPack: 40 }], [poosh()], TEXTO_PRESENTACION.MOTIVO],
    [[{ productoId: 99, factorPack: 40, motivo: "cambio_proveedor" }], [poosh()], TEXTO_PRESENTACION.NO_EXISTE(99)],
    [
      [
        { productoId: 10, factorPack: 40, motivo: "cambio_proveedor" },
        { productoId: 10, factorPack: 42, motivo: "cambio_proveedor" },
      ],
      [poosh()],
      TEXTO_PRESENTACION.REPETIDO,
    ],
  ];
  for (const [ops, prods, texto] of casos) {
    const p = plan(ops, prods);
    assert.equal(p.pasos[0].resultado, RESULTADO.BLOQUEADA, texto);
    assert.equal(p.pasos[0].texto, texto);
    assert.deepEqual(p.escrituras.filter((e) => e.productoId === ops[0].productoId && p.bloqueadas), p.escrituras.filter(() => false));
  }
  const igual = plan([{ productoId: 10, factorPack: 38, motivo: "cambio_proveedor" }], [poosh()]);
  assert.equal(igual.pasos[0].resultado, RESULTADO.SIN_CAMBIO);
  assert.equal(igual.cambia, false);
});

test("los documentos abiertos se avisan, diciendo qué pasa con cada uno", () => {
  const docs = {
    transferencias: [
      { id: 5, estado: "Enviada", origen: "Depósito", destino: "Local que hereda", congelada: true },
      { id: 6, estado: "Enviada", origen: "Depósito", destino: "Local con precio propio", congelada: false },
    ],
    pedidosDeposito: [{ id: 7, estado: "Solicitado", local: "Local que hereda" }],
    pedidosProveedor: [{ id: 8, estado: "CONFIRMADO" }],
    recepciones: [{ id: 9, pedidoId: 8, estado: "CARGADO" }],
    ventasEnEspera: [{ id: 4, local: "Local que hereda" }],
    controlesAbiertos: [],
  };
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], [poosh({ documentos: docs })]);
  const avisos = p.pasos[0].avisos.join("\n");
  assert.match(avisos, /guardaron la presentación del envío y la de su valorización: siguen con la vieja \(x38\)[^\n]*#5/);
  assert.match(avisos, /NO guardó la presentación[^\n]*#6/);
  assert.match(avisos, /Pedidos al depósito abiertos[^\n]*x40 en vez de x38[^\n]*#7/);
  assert.match(avisos, /Pedidos a proveedor abiertos[^\n]*#8/);
  assert.match(avisos, /Recepciones preparadas[^\n]*comprobante #9/);
  assert.match(avisos, /Ventas en espera[^\n]*#4/);
  assert.equal(p.bloqueadas, 0, "conservando unidades, nada de eso frena");
});

test("conservar bultos con mercadería en tránsito o un control abierto no se puede", () => {
  const conTransito = { ...sinDocumentos(), transferencias: [{ id: 5, estado: "Enviada", origen: "Depósito", destino: "Local", congelada: true }] };
  const conControl = { ...sinDocumentos(), controlesAbiertos: [{ id: 3, estado: "ABIERTO", local: "Depósito" }] };
  const enTransito = poosh();
  enTransito.ubicaciones[0].stock.enTransito = 5;
  for (const prod of [poosh({ documentos: conTransito }), poosh({ documentos: conControl }), enTransito]) {
    const p = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: CONSERVAR_STOCK.BULTOS }], [prod]);
    assert.equal(p.pasos[0].texto, TEXTO_PRESENTACION.TRANSITO);
  }
});

test("la huella: igual con la misma foto; cambia si cambia el stock, un precio o un documento abierto", () => {
  const ops = [{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }];
  const h = plan(ops, [poosh()]).huella;
  assert.equal(plan(ops, [poosh()]).huella, h);
  assert.notEqual(plan(ops, [poosh({ stocks: [94, 40, 10] })]).huella, h, "una venta en el medio");
  const otroPrecio = poosh();
  otroPrecio.ubicaciones[2].pl.precio_venta = 58000;
  assert.notEqual(plan(ops, [otroPrecio]).huella, h);
  assert.notEqual(plan(ops, [poosh({ documentos: { ...sinDocumentos(), ventasEnEspera: [{ id: 1, local: "x" }] } })]).huella, h);
  assert.notEqual(plan([{ ...ops[0], conservarCosto: "bulto" }], [poosh()]).huella, h, "otra opción, otra confirmación");
});

// ── DESHACER ───────────────────────────────────────────────────────────────

/** Los cambios de la Bitácora de un plan aplicado, como los guarda el servidor. */
const cambiosDe = (p) => cambiosParaLaBitacora(p.escrituras, { operacionDePrecio: "presentacion:x", ultimoMovimiento: 1 }).map((c) => c.presentacion);

/** El estado de la base después de aplicar un plan, en la forma que lee el deshacer. */
function despuesDe(p, prods) {
  const bases = new Map();
  const locales = new Map();
  const stocks = new Map();
  for (const prod of prods) {
    const e = p.escrituras.find((x) => x.productoId === prod.base.id);
    bases.set(prod.base.id, { ...prod.base, ...(e ? e.base.despues : {}) });
    for (const u of prod.ubicaciones) {
      const l = e?.locales.find((x) => x.id === u.pl.id);
      locales.set(u.pl.id, l ? { id: u.pl.id, ...l.despues } : { id: u.pl.id, precio_costo: u.pl.precio_costo, precio_venta: u.pl.precio_venta });
      const s = e?.stocks.find((x) => x.id === u.stock.id);
      stocks.set(u.stock.id, { id: u.stock.id, cantidad: s ? s.despues.cantidad : u.stock.cantidad });
    }
  }
  return { bases, locales, stocks };
}

test("deshacer: vuelve todo lo que sigue como lo dejó el cambio; el ajuste de stock se resta exacto", () => {
  const prods = [poosh()];
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }], prods);
  const actuales = despuesDe(p, prods);
  const [item] = planDeDeshacerPresentacion({ cambios: cambiosDe(p), actuales });
  assert.equal(item.decision, AL_DESHACER.VUELVE);
  assert.deepEqual(item.base.antes, { unidad_medida: "pack", factor_pack: 38, precio_costo: 38000, precio_venta: 49400 });
  assert.deepEqual(item.stocks.map((s) => [s.localId, s.queda.cantidad]), [
    [DEPOSITO, 95],
    [LOCAL_HEREDA, 40],
  ]);
  assert.ok(item.locales.every((l) => l.vuelve));
});

test("deshacer con ventas después: el stock conserva lo vendido y solo resta el ajuste", () => {
  const prods = [poosh()];
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }], prods);
  const actuales = despuesDe(p, prods);
  actuales.stocks.set(101, { id: 101, cantidad: 90 }); // 99 → 90: se vendieron 9.
  const [item] = planDeDeshacerPresentacion({ cambios: cambiosDe(p), actuales });
  const dep = item.stocks.find((s) => s.localId === DEPOSITO);
  assert.equal(dep.queda.cantidad, 86, "90 − el ajuste de 4");
  assert.match(item.texto, /se movió después/);
});

test("deshacer: si la ficha cambió después, el producto entero no se toca; si cambió una ubicación, esa no", () => {
  const prods = [poosh()];
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], prods);
  const tocadaLaFicha = despuesDe(p, prods);
  tocadaLaFicha.bases.set(10, { ...tocadaLaFicha.bases.get(10), precio_venta: 53000 });
  const [a] = planDeDeshacerPresentacion({ cambios: cambiosDe(p), actuales: tocadaLaFicha });
  assert.equal(a.decision, AL_DESHACER.CAMBIO);
  assert.match(a.texto, /precio_venta/);

  const tocadoUnLocal = despuesDe(p, prods);
  tocadoUnLocal.locales.set(103, { id: 103, precio_costo: null, precio_venta: 61000 });
  const [b] = planDeDeshacerPresentacion({ cambios: cambiosDe(p), actuales: tocadoUnLocal });
  assert.equal(b.decision, AL_DESHACER.VUELVE);
  assert.equal(b.locales.find((l) => l.id === 103).vuelve, false);
  assert.match(b.texto, /Local con precio propio: su costo o su precio cambió después/);
});

test("deshacer dos veces: la segunda ya está; la huella cambia si algo se mueve", () => {
  const prods = [poosh()];
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "cambio_proveedor" }], prods);
  const cambios = cambiosDe(p);
  const antes = despuesDe({ escrituras: [] }, prods);
  const [ya] = planDeDeshacerPresentacion({ cambios, actuales: antes });
  assert.equal(ya.decision, AL_DESHACER.YA_ESTA);
  const actuales = despuesDe(p, prods);
  const h = huellaDelDeshacerPresentacion(planDeDeshacerPresentacion({ cambios, actuales }));
  actuales.locales.set(103, { id: 103, precio_costo: null, precio_venta: 61000 });
  assert.notEqual(huellaDelDeshacerPresentacion(planDeDeshacerPresentacion({ cambios, actuales })), h);
});

test("la Bitácora lleva el motivo, el antes y el después de la ficha, cada ubicación y cada stock", () => {
  const p = plan([{ productoId: 10, factorPack: 40, motivo: "correccion", conservarStock: "bultos" }], [poosh()]);
  const [c] = cambiosParaLaBitacora(p.escrituras, { operacionDePrecio: "presentacion:abc" });
  const campo = (label) => c.campos.find((x) => x.label === label);
  assert.deepEqual(campo("Motivo del cambio"), { label: "Motivo del cambio", antes: null, despues: "correccion" });
  assert.deepEqual(campo("Factor del pack"), { label: "Factor del pack", antes: 38, despues: 40 });
  assert.deepEqual(campo("Stock en Depósito (unidades)"), { label: "Stock en Depósito (unidades)", antes: 95, despues: 99 });
  assert.equal(c.presentacion.operacionDePrecio, "presentacion:abc");
});
