// El UNIVERSO de una conciliación: qué productos pueden participar.
//
// Un producto participa si el proveedor está en alguno de los tres lugares de su
// ficha —proveedor_id, proveedor2_id, proveedor3_id— O si tiene un vínculo
// ACTIVO con él (`ProductoCodigoProveedor`). Decidido por Emanuel el
// 2026-12-22, y reemplaza lo de `c95eae6f` (2026-08-05), que pedía la ficha:
// Colombres #1157 traía tres productos vinculados con el código idéntico y la
// recepción los volvía a pedir en cada factura.
//
// Nada más lo habilita: ni un vínculo dado de baja, ni un código igual en otro
// proveedor, ni un sufijo igual, ni el mismo código de barras, ni un nombre
// parecido. Y el vínculo no saltea nada: un producto de baja o exclusivo de otro
// local sigue afuera.
//
// Los casos de punta a punta, contra Postgres y por las rutas:
// `scripts/pruebas-db/macheoFueraDeLaFicha.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  alcanceDeLaListaWhere,
  cargarDatosDeConciliacion,
  idsVinculadosDelProveedor,
  idsVinculadosPorProveedor,
  productoDelProveedorWhere,
} from "@/lib/proveedores/listas/cargaErp";
import { productoActivoWhere } from "@/lib/proveedores/listas/productoDeBaja";
import { productoVisibleWhere } from "@/lib/visibilidad";
import {
  TIPO_COINCIDENCIA,
  MOTIVO_CONCILIACION,
  MIN_PARECIDO_NOMBRE,
  conciliarLista,
  parecidoNombre,
  sugerirPorNombre,
  macheePorCodigoBarra,
  indexarCodigosBarra,
} from "@/lib/proveedores/listas/conciliarLista";
import { CONFIG_ARCOR } from "@/lib/proveedores/listas/configuraciones/arcor";

const ARCOR = 20;
const OTRO = 33;

/** Un producto del ERP tal como lo entrega la carga, ya recortado al universo. */
function producto(id, extra = {}) {
  return {
    productoBaseId: id,
    nombre: `Producto ${id}`,
    precioCostoActual: 1000,
    factorPack: null,
    unidadMedida: "unidad",
    modoCompraProveedor: "BULTO",
    pesoReferenciaKg: null,
    creadoEnLocalId: 1,
    esCombo: false,
    codigosBarra: [],
    relacionProveedor: 1,
    ...extra,
  };
}

const filaLista = (codigo, extra = {}) => ({
  filaExcel: 2,
  hojaNombre: "Hoja1",
  codigoCrudo: String(codigo),
  codigoNormalizado: String(codigo),
  descripcionProveedor: "PRODUCTO DE LISTA",
  unidadProveedor: "UN",
  unidadesPorBulto: 1,
  precioConIva: 100,
  ...extra,
});

const conciliar = ({ productos, codigos = [], filas }) =>
  conciliarLista({
    filas,
    productos,
    codigosProveedor: codigos,
    contexto: { grupoId: 1, proveedorId: ARCOR, operandoEnLocalId: 1, depositoLocalId: 1 },
    config: CONFIG_ARCOR,
  });

// ── El predicado de la consulta ─────────────────────────────────────────────

test("estar en la ficha son las TRES relaciones reales del modelo", () => {
  const w = productoDelProveedorWhere(ARCOR);
  assert.deepEqual(w, {
    OR: [
      { proveedor_id: ARCOR },
      { proveedor2_id: ARCOR },
      { proveedor3_id: ARCOR },
    ],
  });
});

test("estar en la ficha no mira los vínculos: esa mitad la suma el alcance", () => {
  // La usan también quienes preguntan solo por la ficha (el catálogo de compras,
  // las anomalías). Los vínculos entran por `alcanceDeLaListaWhere`.
  const json = JSON.stringify(productoDelProveedorWhere(ARCOR));
  assert.equal(/codigo|"id"/i.test(json), false);
});

test("el universo es la ficha O el vínculo activo, en UN solo OR, y lo demás se le exige a todos", () => {
  const w = alcanceDeLaListaWhere({ grupoId: 1, localId: 3, proveedorId: ARCOR, vinculados: [77, 78] });
  assert.deepEqual(w, {
    AND: [
      { grupoId: 1 },
      productoVisibleWhere(3),
      productoActivoWhere(),
      { OR: [{ proveedor_id: ARCOR }, { proveedor2_id: ARCOR }, { proveedor3_id: ARCOR }, { id: { in: [77, 78] } }] },
    ],
  });
});

test("pedir el universo de un proveedor sin decir sus vinculados explota, no cuenta de menos", () => {
  assert.throws(() => alcanceDeLaListaWhere({ grupoId: 1, localId: 3, proveedorId: ARCOR }), /vinculados/);
  // Sin proveedor no hay nada que decir.
  assert.doesNotThrow(() => alcanceDeLaListaWhere({ grupoId: 1, localId: 3 }));
});

test("los vinculados son los ACTIVOS del grupo, en una consulta para todos los proveedores", async () => {
  const pedidos = [];
  const db = {
    productoCodigoProveedor: {
      findMany: async (args) => {
        pedidos.push(args);
        return [{ proveedorId: ARCOR, productoBaseId: 77 }, { proveedorId: ARCOR, productoBaseId: 78 }];
      },
    },
  };
  const mapa = await idsVinculadosPorProveedor(db, { grupoId: 1, proveedorIds: [ARCOR, OTRO, ARCOR] });
  assert.deepEqual([...mapa], [[ARCOR, [77, 78]], [OTRO, []]], "el que no tiene ninguno va vacío, no falta");
  assert.equal(pedidos.length, 1);
  assert.deepEqual(pedidos[0].where, { grupoId: 1, proveedorId: { in: [ARCOR, OTRO] }, activo: true });
  assert.deepEqual(await idsVinculadosDelProveedor(db, { grupoId: 1, proveedorId: ARCOR }), [77, 78]);
});

// ── Participa: las tres relaciones y la combinación ─────────────────────────

for (const [rel, etiqueta] of [[1, "principal"], [2, "secundario"], [3, "terciario"]]) {
  test(`un producto con Arcor como proveedor ${etiqueta} participa`, () => {
    const p = producto(10, { relacionProveedor: rel });
    const r = conciliar({
      productos: [p],
      codigos: [{ id: 1, productoBaseId: 10, codigoInterno: "5001", activo: true }],
      filas: [filaLista(5001)],
    });
    assert.equal(r.filas[0].tipoCoincidencia, TIPO_COINCIDENCIA.CODIGO_INTERNO);
    assert.equal(r.filas[0].producto.productoBaseId, 10);
  });
}

test("un producto con varios proveedores participa si Arcor es uno de ellos", () => {
  // La carga ya lo resolvió: el producto llegó al universo, con la relación en
  // la que apareció Arcor. Lo que se prueba acá es que el motor no lo descarta
  // por tener otros proveedores encima.
  const p = producto(10, { relacionProveedor: 2 });
  const r = conciliar({
    productos: [p],
    codigos: [{ id: 1, productoBaseId: 10, codigoInterno: "5001", activo: true }],
    filas: [filaLista(5001)],
  });
  assert.equal(r.filas[0].estado !== "NO_MACHEADO", true);
  assert.equal(r.filas[0].producto.productoBaseId, 10);
});

// ── Participa por el vínculo, sin estar en la ficha ─────────────────────────

/**
 * La carga con un Prisma de mentira: `vinculos` son los activos del proveedor y
 * `visibles` los productos que la base devuelve para el `where` que se le pide.
 * Lo que ese `where` filtra de verdad lo prueba Postgres
 * (`macheoFueraDeLaFicha.mjs`); acá, qué hace la carga con lo que vuelve.
 */
async function cargarCon({ vinculos, visibles }) {
  const pedidos = { productoBase: [], productoCodigoProveedor: 0 };
  const vacia = { findMany: async () => [] };
  const db = {
    productoCodigoProveedor: { findMany: async () => { pedidos.productoCodigoProveedor += 1; return vinculos; } },
    productoLocal: vacia,
    productoBase: { findMany: async ({ where }) => { pedidos.productoBase.push(where); return visibles; } },
    lecturaProductoProveedor: vacia,
    productoQueNoSeCambia: vacia,
    codigoProveedorSurtido: vacia,
  };
  return { datos: await cargarDatosDeConciliacion({ grupoId: 1, proveedorId: ARCOR, localId: 1 }, db), pedidos };
}
const vinculo = (id, productoBaseId, codigoInterno) =>
  ({ id, productoBaseId, codigoInterno, descripcionProveedor: null, activo: true, unidadesPorPresentacion: null });
const base = (id, lugares = {}) => ({
  id, nombre: `Producto ${id}`, precio_costo: "1000", factor_pack: null, unidad_medida: "unidad", modoCompraProveedor: "BULTO",
  pesoReferenciaKg: null, creadoEnLocalId: 1, es_combo: false, codigo_barra: null, codigo_barra_secundario: null,
  proveedor_id: null, proveedor2_id: null, proveedor3_id: null, ...lugares,
});

test("con un vínculo activo de Arcor y sin Arcor en la ficha, participa y machea por código", async () => {
  const { datos, pedidos } = await cargarCon({
    vinculos: [vinculo(1, 77, "5001"), vinculo(2, 77, "5002")],
    visibles: [base(77, { proveedor_id: OTRO })],
  });
  // La carga pide el universo con los que ya tenía cargados, sin repetir ni volver a consultar.
  assert.deepEqual(pedidos.productoBase, [alcanceDeLaListaWhere({ grupoId: 1, localId: 1, proveedorId: ARCOR, vinculados: [77] })]);
  assert.equal(pedidos.productoCodigoProveedor, 1);
  assert.equal(datos.productos[0].relacionProveedor, null, "no está en la ficha, y se dice");
  assert.equal(datos.diagnostico.productosPorRelacion.soloPorVinculo, 1);
  assert.equal(datos.diagnostico.vinculosFueraDelUniverso, 0);

  const r = conciliar({ productos: datos.productos, codigos: datos.codigosProveedor, filas: [filaLista(5001)] });
  assert.equal(r.filas[0].tipoCoincidencia, TIPO_COINCIDENCIA.CODIGO_INTERNO);
  assert.equal(r.filas[0].producto.productoBaseId, 77);
});

// ── NO participa ────────────────────────────────────────────────────────────

test("la carga descarta el vínculo de un producto de baja o que la ubicación no ve, y lo cuenta", async () => {
  // La base no devuelve el 77 —de baja, o exclusivo de otro local—.
  const { datos } = await cargarCon({
    vinculos: [vinculo(1, 77, "5001"), vinculo(2, 99, "5009")],
    visibles: [base(99, { proveedor_id: ARCOR })],
  });
  assert.deepEqual(datos.codigosProveedor.map((v) => v.productoBaseId), [99]);
  assert.equal(datos.diagnostico.vinculosFueraDelUniverso, 1);
  const r = conciliar({ productos: datos.productos, codigos: datos.codigosProveedor, filas: [filaLista(5001)] });
  assert.equal(r.filas[0].estado, "NO_MACHEADO");
  assert.equal(r.filas[0].producto, null);
});

test("un vínculo que apunta fuera del universo no machea aunque el código sea idéntico", () => {
  // Se fuerza el caso pasando el vínculo pero NO el producto: aunque la carga
  // no lo filtrara, el motor no le propone costo a algo que no recibió.
  const r = conciliar({
    productos: [producto(99)],
    codigos: [{ id: 1, productoBaseId: 77, codigoInterno: "5001", activo: true }],
    filas: [filaLista(5001)],
  });
  assert.equal(r.filas[0].estado, "NO_MACHEADO");
  assert.equal(r.filas[0].producto, null);
});

test("el mismo código en un producto que no es de Arcor no machea", () => {
  // El producto 77 tiene el código 5001 pero no está en el universo: no llega.
  const r = conciliar({
    productos: [producto(10, { nombre: "Otro producto de Arcor" })],
    codigos: [{ id: 1, productoBaseId: 10, codigoInterno: "9999", activo: true }],
    filas: [filaLista(5001)],
  });
  assert.equal(r.filas[0].estado, "NO_MACHEADO");
});

test("el mismo SUFIJO en un producto que no es de Arcor no machea", () => {
  const r = conciliar({
    productos: [producto(10)],
    codigos: [{ id: 1, productoBaseId: 10, codigoInterno: "7778888", activo: true }],
    filas: [filaLista(3312)],
  });
  assert.equal(r.filas[0].estado, "NO_MACHEADO");
});

test("el mismo código de barras en un producto que no es de Arcor no machea", () => {
  // El universo no lo contiene, así que el índice de barras tampoco.
  const r = conciliar({
    productos: [],
    codigos: [],
    filas: [filaLista(5001, { codigoBarraProveedor: "7790000000001" })],
  });
  assert.equal(r.filas[0].estado, "NO_MACHEADO");
  assert.equal(r.filas[0].producto, null);
  assert.equal(r.filas[0].sugerencia, null);
});

test("un nombre parecido en un producto que no es de Arcor no sugiere nada", () => {
  const r = conciliar({
    productos: [],
    codigos: [],
    filas: [filaLista(5001, { descripcionProveedor: "GALLETITAS SURTIDAS 300G" })],
  });
  assert.equal(r.filas[0].sugerencia, null);
});

// ── Código de barras: ahora SÍ machea, dentro del universo ──────────────────

test("dentro del universo, el código de barras machea", () => {
  const p = producto(10, { codigosBarra: ["7790000000001"] });
  const r = conciliar({
    productos: [p],
    codigos: [],
    filas: [filaLista(5001, { codigoBarraProveedor: "7790000000001" })],
  });
  assert.equal(r.filas[0].tipoCoincidencia, TIPO_COINCIDENCIA.CODIGO_BARRA);
  assert.equal(r.filas[0].producto.productoBaseId, 10);
});

test("el código interno le gana al código de barras", () => {
  const pA = producto(10, { codigosBarra: [] });
  const pB = producto(20, { codigosBarra: ["7790000000001"] });
  const r = conciliar({
    productos: [pA, pB],
    codigos: [{ id: 1, productoBaseId: 10, codigoInterno: "5001", activo: true }],
    filas: [filaLista(5001, { codigoBarraProveedor: "7790000000001" })],
  });
  assert.equal(r.filas[0].tipoCoincidencia, TIPO_COINCIDENCIA.CODIGO_INTERNO);
  assert.equal(r.filas[0].producto.productoBaseId, 10);
});

test("dos productos del universo con el mismo código de barras dan ambiguo", () => {
  const r = conciliar({
    productos: [
      producto(10, { codigosBarra: ["7790000000001"] }),
      producto(20, { codigosBarra: ["7790000000001"] }),
    ],
    codigos: [],
    filas: [filaLista(5001, { codigoBarraProveedor: "7790000000001" })],
  });
  assert.equal(r.filas[0].estado, "CODIGO_DUPLICADO");
  assert.equal(r.filas[0].tipoCoincidencia, TIPO_COINCIDENCIA.AMBIGUA);
});

test("macheePorCodigoBarra sin código no busca", () => {
  const idx = indexarCodigosBarra([producto(10, { codigosBarra: ["7790000000001"] })]);
  assert.equal(macheePorCodigoBarra(idx, {}).tipo, TIPO_COINCIDENCIA.NINGUNA);
});

// ── Nombre: solo sugerencia ─────────────────────────────────────────────────

test("el parecido de nombre es por palabras compartidas", () => {
  assert.equal(parecidoNombre("PURE LA HUERTA 530G", "Pure la huerta 530g"), 1);
  assert.ok(parecidoNombre("PURE LA HUERTA 530G", "Pure la huerta 520g") >= 0.6);
  assert.ok(parecidoNombre("PURE LA HUERTA", "Gaseosa cola 2L") < 0.2);
});

test("el nombre SUGIERE pero nunca machea", () => {
  const p = producto(10, { nombre: "PURE LA HUERTA 530G" });
  const r = conciliar({
    productos: [p],
    codigos: [],
    filas: [filaLista(5001, { descripcionProveedor: "PURE LA HUERTA 530G" })],
  });
  assert.equal(r.filas[0].estado, "NO_MACHEADO", "sigue sin vincular");
  assert.equal(r.filas[0].producto, null);
  assert.equal(r.filas[0].sugerencia.motivo, MOTIVO_CONCILIACION.SUGERENCIA_NOMBRE);
  assert.equal(r.filas[0].sugerencia.producto.productoBaseId, 10);
});

test("dos nombres igual de parecidos no sugieren ninguno", () => {
  const r = sugerirPorNombre(
    [producto(10, { nombre: "PURE LA HUERTA 530G" }), producto(20, { nombre: "PURE LA HUERTA 530G" })],
    { descripcionProveedor: "PURE LA HUERTA 530G" }
  );
  assert.equal(r, null);
});

test("por debajo del umbral no se sugiere nada", () => {
  const r = sugerirPorNombre([producto(10, { nombre: "Gaseosa cola 2L" })], {
    descripcionProveedor: "PURE LA HUERTA 530G",
  });
  assert.equal(r, null);
  assert.equal(MIN_PARECIDO_NOMBRE, 0.6);
});

test("sin descripción no se sugiere nada", () => {
  assert.equal(sugerirPorNombre([producto(10)], { descripcionProveedor: "" }), null);
});
