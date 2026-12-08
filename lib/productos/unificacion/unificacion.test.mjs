// Candados de la unificación de productos duplicados (2026-12-08). La foto tiene
// la forma exacta que arma `foto()` de `unificacionServer.js` —ficha con los
// montos en número, una ubicación por ProductoLocal con su `pl` y su `stock`, los
// documentos abiertos ya agrupados, vínculos, surtidos y la marca de unificación—:
// si esa forma cambia, cambia acá.
//
// El caso: un principal del depósito en pack x12 y un duplicado en pack x6, con
// stock en el depósito (+40 contra −40) y en un local.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CAMPOS_A_CONSERVAR,
  TEXTO_UNIFICACION,
  cambiosParaLaBitacora,
  montoEnOtroFactor,
  pendientesDelDuplicado,
  planDeshacerUnificacion,
  planificarUnificacion,
} from "./unificacion.js";

const DEP = 1;
const LOC = 2;

function base(id, extra = {}) {
  return {
    id,
    nombre: `Producto ${id}`,
    grupoId: 1,
    activo: true,
    creadoEnLocalId: DEP,
    es_combo: false,
    modalidad: "NORMAL",
    unidad_medida: "pack",
    factor_pack: 12,
    sueltos_por_unidad: 1,
    modoCompraProveedor: null,
    pesoReferenciaKg: null,
    modoVentaDeposito: null,
    pesoEsFijo: false,
    codigo_barra: null,
    codigo_barra_secundario: null,
    categoria_id: 10,
    proveedor_id: 100,
    proveedor2_id: null,
    proveedor3_id: null,
    precio_costo: 1200,
    precio_venta: 1800,
    margen: 50,
    ...extra,
  };
}

let ids = 1000;
function ubicacion(localId, { cantidad = 0, enTransito = 0, pl = {}, sinStock = false, stockMin = null, stockMax = null } = {}) {
  ids += 1;
  return {
    localId,
    local: localId === DEP ? "Depósito" : `Local ${localId}`,
    esDeposito: localId === DEP,
    pl: { id: ids, precio_costo: null, precio_venta: null, margen: null, reglaPrecio: "MARGEN_PORCENTUAL", recargoFijoUnidad: null, codigo_barra_propio: null, ...pl },
    stock: sinStock ? null : { id: ids + 50000, cantidad, enTransito, stockMin, stockMax, limitesConfiguradosAt: null },
  };
}

const sinDocumentos = () => ({ transferencias: [], pedidosDeposito: [], pedidosProveedor: [], recepciones: [], ventasEnEspera: [], controlesAbiertos: [], combos: [] });

function producto(b, ubicaciones, extra = {}) {
  return { base: b, ubicaciones, documentos: sinDocumentos(), vinculos: [], surtidos: [], unificacion: { absorbidoEn: null, absorbio: [] }, ...extra };
}

function caso(over = {}) {
  ids = 1000;
  const P = producto(base(1, { codigo_barra: "7790001", nombre: "Gaseosa 1L x12" }), [ubicacion(DEP, { cantidad: 40 }), ubicacion(LOC, { cantidad: 5, pl: { precio_venta: 2000 } })]);
  const D = producto(base(2, { factor_pack: 6, codigo_barra: "7790002", precio_costo: 660, precio_venta: 900, nombre: "Gaseosa 1L x6" }), [ubicacion(DEP, { cantidad: -40 }), ubicacion(LOC, { cantidad: 7 })]);
  if (over.P) over.P(P);
  if (over.D) over.D(D);
  return { P, D, productos: new Map([[1, P], [2, D]]) };
}

const planDe = (productos, extra = {}) => planificarUnificacion({ principalId: 1, duplicadoIds: [2], productos, operandoEnLocalId: DEP, depositoLocalId: DEP, ...extra });

test("el stock se suma en UNIDADES por ubicación, positivo y negativo: +40 y −40 dan 0", () => {
  const { productos } = caso();
  const plan = planDe(productos);
  assert.equal(plan.sePuede, true, plan.bloqueos.join(" | "));
  const dep = plan.ubicaciones.find((u) => u.localId === DEP);
  const loc = plan.ubicaciones.find((u) => u.localId === LOC);
  assert.equal(dep.stock.despues.unidades, 0);
  assert.equal(loc.stock.despues.unidades, 12);
  // La escritura: el principal recibe, el duplicado queda en cero.
  const sDep = plan.escritura.stocks.find((s) => s.localId === DEP);
  assert.deepEqual(sDep.recibe.map((r) => r.cantidad), [-40]);
  assert.equal(sDep.despues.cantidad, 0);
  const dup = plan.escritura.duplicados[0];
  assert.deepEqual(dup.stocks.map((s) => [s.localId, s.antes.cantidad, s.despues.cantidad]), [[DEP, -40, 0], [LOC, 7, 0]]);
  // Neto cero para la empresa: lo que sale del duplicado entra al principal.
  const sale = dup.stocks.reduce((a, s) => a + s.antes.cantidad, 0);
  const entra = plan.escritura.stocks.reduce((a, s) => a + s.recibe.reduce((b, r) => b + r.cantidad, 0), 0);
  assert.equal(sale, entra);
});

test("un factor de pack distinto se marca y no frena; kilo contra unidad no se unifica", () => {
  const { productos } = caso();
  const plan = planDe(productos);
  assert.ok(plan.avisos.some((a) => a.includes("se suman UNIDADES, no bultos")), plan.avisos.join(" | "));
  const kilo = caso({ D: (d) => (d.base.unidad_medida = "kg") });
  const p2 = planDe(kilo.productos);
  assert.equal(p2.sePuede, false);
  assert.ok(p2.bloqueos.some((b) => b.includes("kilo contra unidad")), p2.bloqueos.join(" | "));
});

test("cada pendiente del duplicado frena y se lista", () => {
  const { productos, D } = caso();
  D.documentos = {
    ...sinDocumentos(),
    pedidosProveedor: [{ id: 11, estado: "Pendiente" }],
    pedidosDeposito: [{ id: 12, estado: "Pendiente", local: "Local 2" }],
    transferencias: [{ id: 13, estado: "Enviada", origen: "Depósito", destino: "Local 2" }],
    recepciones: [{ id: 14, pedidoId: 11, estado: "PREPARADA" }],
    ventasEnEspera: [{ id: 15, local: "Local 2" }],
  };
  const plan = planDe(productos);
  assert.equal(plan.sePuede, false);
  assert.deepEqual(plan.pendientes.map((p) => p.tipo), ["pedido_proveedor", "pedido_deposito", "transferencia", "recepcion_preparada", "venta_en_espera"]);
  assert.deepEqual(pendientesDelDuplicado(D).map((p) => p.id), [11, 12, 13, 14, 15]);
  // Contraprueba: sin documentos, se puede.
  assert.equal(planDe(caso().productos).sePuede, true);
});

test("códigos: quedan todos en el principal, el repetido una vez, y los duplicados se quedan sin códigos", () => {
  const { productos } = caso({ D: (d) => (d.base.codigo_barra_secundario = "7790001") });
  const plan = planDe(productos);
  assert.deepEqual(plan.codigos.todos, ["7790001", "7790002"]);
  assert.equal(plan.escritura.base.despues.codigo_barra, "7790001");
  assert.equal(plan.escritura.base.despues.codigo_barra_secundario, "7790002");
  assert.deepEqual(plan.escritura.duplicados[0].base.despues, { activo: false, codigo_barra: null, codigo_barra_secundario: null });
});

test("si no entran en la ficha, se listan y se pide elegir; elegidos, se aplica y los demás se pierden", () => {
  const tres = caso({ P: (p) => (p.base.codigo_barra_secundario = "7790009") });
  const plan = planDe(tres.productos);
  assert.equal(plan.sePuede, false);
  assert.ok(plan.bloqueos.some((b) => b.includes("Elegí cuáles quedan con codigosDeBarras")));
  assert.deepEqual(plan.codigos.noEntran, ["7790002"]);
  const elegido = planDe(tres.productos, { codigosDeBarras: ["7790002", "7790001"] });
  assert.equal(elegido.sePuede, true, elegido.bloqueos.join(" | "));
  assert.equal(elegido.escritura.base.despues.codigo_barra, "7790002");
  assert.deepEqual(elegido.codigos.noEntran, ["7790009"]);
  const ajeno = planDe(tres.productos, { codigosDeBarras: ["123"] });
  assert.ok(ajeno.bloqueos.includes(TEXTO_UNIFICACION.CODIGO_ELEGIDO("123")));
});

test("vínculos y surtidos pasan al principal; un surtido con los dos queda con uno solo", () => {
  const { productos, P, D } = caso();
  D.vinculos = [{ id: 501, proveedorId: 100, codigoInterno: "A-1", activo: true }];
  const surtido = { id: 601, codigoInterno: "S-9", candidatos: [1, 2, 3] };
  P.surtidos = [surtido];
  D.surtidos = [surtido];
  const plan = planDe(productos);
  assert.deepEqual(plan.escritura.vinculos.map((v) => [v.id, v.desde]), [[501, 2]]);
  assert.deepEqual(plan.escritura.surtidos.map((s) => [s.id, s.antes, s.despues]), [[601, [1, 2, 3], [1, 3]]]);
});

test("precios por ubicación: por defecto los del principal con su herencia; conservar.costo trae el del duplicado POR UNIDAD", () => {
  const { productos } = caso();
  const plan = planDe(productos);
  const loc = plan.ubicaciones.find((u) => u.localId === LOC);
  assert.equal(loc.precio.antes.bulto, 2000);
  assert.equal(loc.precio.despues.bulto, 2000);
  assert.equal(loc.costo.hereda, true);
  assert.equal(loc.costo.despues.bulto, 1200);
  // 660 el pack de 6 → 110 la unidad → 1320 el pack de 12.
  const conCosto = planDe(productos, { conservar: { costo: 2 } });
  assert.equal(conCosto.escritura.base.despues.precio_costo, 1320);
  assert.equal(montoEnOtroFactor(660, { desde: base(2, { factor_pack: 6 }), hacia: base(1) }), 1320);
  const malo = planDe(productos, { conservar: { nombre: 99 } });
  assert.ok(malo.bloqueos.includes(TEXTO_UNIFICACION.CONSERVAR("nombre", 99)));
  assert.deepEqual(Object.keys(conCosto.conservar), CAMPOS_A_CONSERVAR);
});

test("otros bloqueos: tránsito, Control abierto, ya unificado, cadena y quien no es dueño", () => {
  const transito = caso({ D: (d) => (d.ubicaciones[0].stock.enTransito = 3) });
  assert.ok(planDe(transito.productos).bloqueos.some((b) => b.includes("en tránsito")));
  const control = caso({ D: (d) => (d.documentos.controlesAbiertos = [{ id: 77, localId: LOC, local: "Local 2" }]) });
  assert.ok(planDe(control.productos).bloqueos.some((b) => b.includes("Control de stock abierto")));
  const ya = caso({ D: (d) => (d.unificacion.absorbidoEn = { principalId: 9, operacion: "unificacion:5" }) });
  assert.ok(planDe(ya.productos).bloqueos.some((b) => b.includes("ya está unificado en #9")));
  const cadena = caso({ D: (d) => (d.unificacion.absorbio = [8]) });
  assert.ok(planDe(cadena.productos).bloqueos.some((b) => b.includes("absorbió a #8")));
  const ajeno = planDe(caso().productos, { operandoEnLocalId: LOC });
  assert.ok(ajeno.bloqueos.some((b) => b.includes("la administra otra ubicación")));
});

test("la huella cambia con un centavo de stock", () => {
  const a = planDe(caso().productos).huella;
  const b = planDe(caso({ D: (d) => (d.ubicaciones[1].stock.cantidad = 7.001) }).productos).huella;
  assert.notEqual(a, b);
  assert.equal(a, planDe(caso().productos).huella);
});

// ── DESHACER ───────────────────────────────────────────────────────────────

/** El estado de hoy, con la forma de `leerParaDeshacer`, después de aplicar `plan`. */
function despuesDeAplicar(plan, { venta = 0 } = {}) {
  const e = plan.escritura;
  const bases = new Map([[1, { ...e.base.despues, activo: true }]]);
  for (const d of e.duplicados) bases.set(d.productoId, { nombre: d.nombre, ...d.base.despues });
  const stocks = new Map();
  for (const s of e.stocks) stocks.set(s.id, { cantidad: s.despues.cantidad - (s.localId === LOC ? venta : 0), stockMin: s.despues.stockMin, stockMax: s.despues.stockMax, limitesConfiguradosAt: s.despues.limitesConfiguradosAt });
  for (const d of e.duplicados) for (const s of d.stocks) stocks.set(s.id, { cantidad: 0 });
  const locales = new Map();
  for (const l of e.locales) locales.set(l.id, { ...l.despues });
  for (const d of e.duplicados) for (const l of d.locales) locales.set(l.id, { codigo_barra_propio: null });
  return {
    bases,
    locales,
    stocks,
    vinculos: new Map(e.vinculos.map((v) => [v.id, { id: v.id, productoBaseId: 1, proveedorId: v.proveedorId, codigoInterno: v.codigoInterno }])),
    surtidos: new Map(e.surtidos.map((s) => [s.id, { id: s.id, candidatos: s.despues }])),
    propiosEnUso: new Set([...locales.values()].filter((l) => l.codigo_barra_propio).map((l) => `${LOC}:${l.codigo_barra_propio}`)),
    nombresLocales: new Map([[DEP, "Depósito"], [LOC, "Local 2"]]),
  };
}

test("deshacer devuelve a cada ubicación lo que se pasó, aunque el principal quede negativo", () => {
  const { productos } = caso();
  const plan = planDe(productos);
  const d = planDeshacerUnificacion({ registro: plan.escritura, actuales: despuesDeAplicar(plan, { venta: 10 }) });
  const loc = d.stocksDelPrincipal.find((s) => s.localId === LOC);
  // Tenía 5, recibió 7 (12), vendió 10 (2): devuelve 7 y queda en −5.
  assert.deepEqual([loc.antes, loc.devuelve, loc.despues], [2, 7, -5]);
  assert.ok(d.avisos.some((a) => a.includes("stock negativo")));
  assert.deepEqual(d.devueltosA.map((x) => [x.localId, x.recibe, x.despues]), [[DEP, -40, -40], [LOC, 7, 7]]);
  // Vuelven a estar activos con sus códigos.
  const dup = d.escritura.duplicados.find((x) => x.productoId === 2);
  assert.equal(dup.base.despues.activo, true);
  assert.equal(dup.base.despues.codigo_barra, "7790002");
});

test("deshacer no toca lo que alguien cambió después, y lo informa", () => {
  const { productos, D } = caso();
  D.vinculos = [{ id: 501, proveedorId: 100, codigoInterno: "A-1", activo: true }];
  const plan = planDe(productos);
  const actuales = despuesDeAplicar(plan);
  actuales.vinculos.get(501).productoBaseId = 77;
  actuales.bases.get(1).codigo_barra = "999";
  const d = planDeshacerUnificacion({ registro: plan.escritura, actuales });
  assert.equal(d.escritura.vinculos.length, 0);
  assert.ok(d.informes.some((i) => i.includes("A-1")));
  assert.ok(d.informes.some((i) => i.includes("(codigos)")));
  // Y los códigos del duplicado no vuelven: el principal los cambió.
  assert.ok(d.informes.some((i) => i.includes("sus códigos de barras no vuelven")));
});

test("deshacer devuelve el código propio que el duplicado le pasó al principal en una ubicación", () => {
  // El principal no tenía código propio en el local; el duplicado sí.
  const { productos } = caso({ D: (d) => (d.ubicaciones[1].pl.codigo_barra_propio = "PROP-7") });
  const plan = planDe(productos);
  const enLoc = plan.escritura.locales.find((l) => l.localId === LOC);
  assert.equal(enLoc.despues.codigo_barra_propio, "PROP-7");
  const d = planDeshacerUnificacion({ registro: plan.escritura, actuales: despuesDeAplicar(plan) });
  // El principal lo suelta y el duplicado lo recupera en la misma escritura.
  assert.equal(d.escritura.locales.find((l) => l.localId === LOC).despues.codigo_barra_propio, null);
  const dup = d.escritura.duplicados.find((x) => x.productoId === 2);
  assert.deepEqual(dup.locales.map((l) => l.despues.codigo_barra_propio), ["PROP-7"]);
  assert.ok(!d.informes.some((i) => i.includes("PROP-7")), d.informes.join(" | "));
});

test("la Bitácora guarda quién absorbió a quién, con la referencia del libro y los ids creados", () => {
  const { productos } = caso();
  const plan = planDe(productos);
  const [c] = cambiosParaLaBitacora({ plan, operacion: "unificacion:abc", motivo: "duplicado de carga", ultimoMovimiento: 9, creados: { locales: new Map(), stocks: new Map() } });
  assert.equal(c.unificacion.operacion, "unificacion:abc");
  assert.equal(c.unificacion.principalId, 1);
  assert.deepEqual(c.unificacion.duplicados, [{ productoId: 2, nombre: "Gaseosa 1L x6" }]);
  assert.equal(c.unificacion.motivo, "duplicado de carga");
});
