// EL VÍNCULO CONFIRMADO GANA A LA LISTA — Pritty, recepción #1006.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/vinculoConfirmadoGanaALaLista.test.mjs
//
// El caso (2026-12-10): `preparar_recepcion_factura` de la factura B
// 0002-00016134 de Pritty (proveedor 28, comprobante 155) devolvió los nueve
// renglones con código vinculado como `vinculadoPor: CODIGO_PROVEEDOR` y
// `producto: null` / SIN_PRODUCTO. El único camino del código que da esa
// combinación es `lecturaCorrida`: el candidato por código queda, el vínculo
// automático se anula. Y saltaba porque comparaba el papel solo contra la lista
// guardada, que nombra los códigos con otra escritura.
//
// DE DÓNDE SALE CADA DATO, para que nadie lo tome por más de lo que es:
//   · Los renglones del papel: los argumentos de la llamada 3653 del MCP, tal cual.
//   · Los vínculos: `consultar_codigos_proveedor` de producción, uno por código
//     (id, código guardado, producto y descripción), leídos el 2026-12-10.
//   · Los nombres de la LISTA 36 NO se pudieron leer desde el MCP. Los de acá
//     tienen la forma que hace saltar al detector ("3 LTS" contra "3000CC X 6")
//     y los códigos sin ceros, como el vínculo 535 que nació de esa lista. Son
//     un sustituto declarado, no la lista real.

import { test } from "node:test";
import assert from "node:assert/strict";

import { lecturaCorrida } from "./lecturaCorrida.js";
import { armarListaGuardada, nombresConfirmadosDelCodigo } from "./listaGuardada.js";
import { analizarLineas } from "./analisisDeComprobante.js";
import { aliasAEscribir, buscarCandidatos, ORIGEN_VINCULO } from "./vinculo.js";
import { resumenDeLaRecepcion } from "@/lib/compras-proveedor/recepcion/resumenDeLaRecepcion";
import { indexarCodigosProveedor, macheePorCodigo } from "@/lib/proveedores/listas/conciliarLista";

// ── LOS VÍNCULOS DE PRODUCCIÓN ───────────────────────────────────────────
const V = (id, codigoInterno, productoBaseId, nombre, descripcionProveedor) => ({
  id, codigoInterno, productoBaseId, nombre, descripcionProveedor, activo: true, origenAlta: "VINCULACION_MANUAL",
});
const VINCULOS = [
  V(1080, "000012", 2185, "PRITTY 1L", "PRITTY LIMON 1000 X 9 UNID."),
  V(1089, "000015", 466, "PRITTY 2.25L", "PRITTY LIMON 2250 CC X 6 UNI"),
  V(1091, "000016", 467, "PRITTY 3L", "PRITTY LIMON 3000CC X 6 UNID."),
  V(784, "000026", 220, "DOBLE COLA 3L", "DOBLE COLA 3000 X 6 UNID"),
  V(1094, "000073", 1683, "MAGNA AGUA MINERAL 1.5L", "AGUA MAGNA S/G 1500CC X6 UNID."),
  V(1096, "000074", 1678, "MAGNA AGUA MINERAL 2L", "AGUA MAGNA S/G 2000CC X6 UNID."),
  V(785, "000106", 578, "SODA SALDAN SIFON", "SODA SALDAN SIFON 2000 X 6 UNIDADES"),
  V(787, "000533", 331, "LIVRA 1.5L PERA", "LIVRA PERA 1500 X 6 UNID"),
  V(2198, "535", 329, "LIVRA 1.5L NARANJA", "LIVRA NARANJA 1500 c.c"),
];

// ── LA FACTURA, COMO LA MANDÓ EL MCP (llamada 3653) ──────────────────────
const PAPEL = [
  ["000012", "PRITTY LIMON 1000 X 9 UNID.", 57267.9],
  ["000015", "PRITTY LIMON 2250 CC X 6 UNI", 54253.34],
  ["000016", "PRITTY LIMON 3000CC X 6 UNID.", 74347.15],
  ["000026", "DOBLE COLA 3000 X 6 UNID", 108589.29],
  ["000073", "AGUA MAGNA S/G 1500CC X6 UNID.", 28132.58],
  ["000074", "AGUA MAGNA S/G 2000CC X6 UNID.", 32153.33],
  ["000106", "SODA SALDAN SIFON 2000X6 UNIDADES", 80196.75],
  ["000533", "LIVRA PERA 1500 X 6 UNID", 14470.6],
  ["000535", "LIVRA NARANJA 1500 X 6 UNID.", 14470.6],
  ["004370", "PROMO EXIBIDOR R2", 15455.02],
].map(([codigoProveedor, textoCrudo, subtotal], i) => ({
  orden: i + 1, codigoProveedor, textoCrudo, tipoRenglon: "MERCADERIA",
  cantidad: 5, subtotalImpreso: subtotal, costoFinalRenglon: subtotal, productoLocalId: null, pedidoDetalleId: null,
}));

// ── LA LISTA, CON OTRA ESCRITURA (sustituto declarado arriba) ────────────
const filaLista = (id, codigo, descripcionProveedor, productoBaseId) => ({
  id, codigoCrudo: codigo, codigoNormalizado: codigo, descripcionProveedor, productoBaseId,
  precioConIva: null, unidadesPorBulto: 6, codigoBarraProveedor: null, costoMaestroPropuesto: null, costoUnitarioCalculado: null,
});
const FILAS_LISTA = [
  filaLista(1, "12", "PRITTY LIMON 1 LT X 9", 2185),
  filaLista(2, "16", "PRITTY LIMON 3 LTS", 467),
  filaLista(3, "74", "AGUA MAGNA SIN GAS 2 LTS", 1678),
  filaLista(4, "535", "LIVRA NARANJA 1,5 LT", 329),
];
const lista = (vinculosDelProveedor) =>
  armarListaGuardada({ cabecera: { id: 36, recargoPct: "0", impuestoAdicionalPct: "0" }, filas: FILAS_LISTA, vinculosDelProveedor });

const contextoCon = (listaGuardada) => ({
  datos: {
    codigosProveedor: VINCULOS,
    productos: VINCULOS.map((v) => ({ productoBaseId: v.productoBaseId, nombre: v.nombre })),
    lecturasRecordadas: new Map(),
  },
  listaGuardada,
  catalogo: [], catalogoNormalizado: [],
  nombrePorBase: new Map(VINCULOS.map((v) => [v.productoBaseId, v.nombre])),
  datosPorBase: new Map(), decisionPorBase: new Map(),
});
const analizar = (listaGuardada) =>
  analizarLineas({ comprobante: { id: 155, proveedor: { id: 28 }, lineas: PAPEL }, contexto: contextoCon(listaGuardada) });

test("contraprueba: mirando solo la lista, la #1006 sale corrida y queda como la vio Emanuel", () => {
  // Los vínculos SIN su nombre confirmado: lo que veía lecturaCorrida antes.
  const sinNombre = lista(VINCULOS.map(({ descripcionProveedor, ...v }) => v));
  assert.equal(lecturaCorrida({ lineas: PAPEL, listaGuardada: sinNombre }).corrida, true);
  const r = analizar(sinNombre).find((l) => l.codigoProveedor === "000012");
  assert.equal(r.origen, ORIGEN_VINCULO.CODIGO_PROVEEDOR, "el candidato por código está");
  assert.equal(r.productoBaseId, null, "y el producto queda en null: el síntoma");
  assert.equal(r.candidatos[0].productoBaseId, 2185);
});

test("con el nombre confirmado del vínculo, el papel no está corrido y los nueve se vinculan solos", () => {
  const l36 = lista(VINCULOS);
  assert.equal(lecturaCorrida({ lineas: PAPEL, listaGuardada: l36 }).corrida, false);
  const filas = analizar(l36);
  for (const v of VINCULOS) {
    const sinCeros = (c) => c.replace(/^0+/, "");
    const f = filas.find((x) => sinCeros(x.codigoProveedor) === sinCeros(v.codigoInterno));
    assert.equal(f.productoBaseId, v.productoBaseId, `${f.codigoProveedor} → ${v.nombre}`);
    assert.equal(f.origen, ORIGEN_VINCULO.CODIGO_PROVEEDOR, `${f.codigoProveedor} se vincula por el código`);
    assert.equal(f.posibleLecturaCorrida, false);
  }
  // El 000012 concreto del caso: vínculo 1080 → producto 2185.
  const doce = filas.find((x) => x.codigoProveedor === "000012");
  assert.equal(doce.sugerido.vinculoId, 1080);
  // El que no tiene vínculo sigue sin producto: no se inventa nada.
  assert.equal(filas.find((x) => x.codigoProveedor === "004370").productoBaseId, null);
});

test("000535 del papel y 535 guardado son el mismo código: vincula y se dice 'por el código'", () => {
  assert.deepEqual(nombresConfirmadosDelCodigo(lista(VINCULOS), "000535"), ["LIVRA NARANJA 1500 c.c"]);
  const r = buscarCandidatos({ linea: { codigoProveedor: "000535", descripcion: "LIVRA NARANJA 1500 X 6 UNID." }, vinculos: VINCULOS, permitirCodigoAproximado: true });
  assert.equal(r.vinculoAutomatico?.productoBaseId, 329);
  assert.equal(r.origen, ORIGEN_VINCULO.CODIGO_PROVEEDOR);
});

test("Dab sigue saltando: un papel que contradice el nombre CONFIRMADO cuenta como corrido", () => {
  const P_LIMON = 9102, P_MARINA = 9103;
  const vinc = [
    { id: 1, codigoInterno: "002530", productoBaseId: P_LIMON, descripcionProveedor: "GIGANTE LIMPIADOR LIMON 900CC", activo: true },
    { id: 2, codigoInterno: "002531", productoBaseId: P_MARINA, descripcionProveedor: "GIGANTE LIMPIADOR MARINA 900CC", activo: true },
  ];
  const l = armarListaGuardada({ cabecera: { id: 15 }, filas: [], vinculosDelProveedor: vinc });
  const leido = [
    { orden: 5, codigoProveedor: "002530", textoCrudo: "GIGANTE LIMPIADOR CITRONELA 900CC" },
    { orden: 7, codigoProveedor: "002531", textoCrudo: "GIGANTE LIMPIADOR LIMON 900CC" },
  ];
  const r = lecturaCorrida({ lineas: leido, listaGuardada: l });
  assert.equal(r.corrida, true);
  assert.equal(r.renglones[0].deLaLista, "GIGANTE LIMPIADOR LIMON 900CC");
});

test("lo macheado a mano en una factura lo encuentra la lista, y lo de la lista lo encuentra la factura", () => {
  // Factura → lista: el alias que escribe la vinculación manual (pantalla y MCP
  // pasan por `aliasAEscribir`) lo encuentra la conciliación de listas con el
  // código sin ceros, como lo deja Excel.
  const alias = aliasAEscribir({ linea: { codigoProveedor: "000012", descripcion: "PRITTY LIMON 1000 X 9 UNID." }, productoBaseId: 2185, grupoId: 1, proveedorId: 28 });
  assert.equal(alias.codigoInterno, "000012");
  const enLista = macheePorCodigo(indexarCodigosProveedor([alias]), { codigoCrudo: "12" });
  assert.equal(enLista.candidatos[0]?.productoBaseId, 2185);
  // Lista → factura: el 535 que nació de la lista vincula el 000535 del papel.
  const enFactura = buscarCandidatos({ linea: { codigoProveedor: "000535", descripcion: "x" }, vinculos: [VINCULOS.at(-1)], permitirCodigoAproximado: true });
  assert.equal(enFactura.vinculoAutomatico?.productoBaseId, 329);
});

test("la respuesta del MCP dice POR QUÉ un renglón quedó sin producto", () => {
  const sinNombre = lista(VINCULOS.map(({ descripcionProveedor, ...v }) => v));
  const conciliacion = { analizados: [{ id: 155, lineas: analizar(sinNombre) }] };
  const resumen = resumenDeLaRecepcion({ conciliacion, comprobanteId: 155 });
  const doce = resumen.find((r) => r.renglon === 1);
  assert.equal(doce.producto, null);
  assert.match(doce.problema ?? "", /lectura corrida/i);
});
