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
//   · Los nombres de la LISTA 36: los tres que contradecían al papel, leídos de
//     la base de pruebas (copia de producción) el 2026-12-10 con el mismo
//     `cargarListaGuardada`. La lista dice "c.c" y el papel "CC X 6 UNID.".
//     Códigos sin ceros, como el vínculo 535 que nació de esa lista.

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

// ── LA LISTA 36, LOS TRES RENGLONES QUE DISPARABAN EL CONTROL ────────────
const filaLista = (id, codigo, descripcionProveedor, productoBaseId) => ({
  id, codigoCrudo: codigo, codigoNormalizado: codigo, descripcionProveedor, productoBaseId,
  precioConIva: null, unidadesPorBulto: 6, codigoBarraProveedor: null, costoMaestroPropuesto: null, costoUnitarioCalculado: null,
});
const FILAS_LISTA = [
  filaLista(1, "16", "PRITTY LIMON 3000 c.c", 467),
  filaLista(2, "73", "AG.S/G MAGNA 1500 c.c", 1683),
  filaLista(3, "74", "AG.S/G MAGNA 2000 c.c", 1678),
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

// ── MIRANDO SOLO LA LISTA, YA TAMPOCO SE CONGELA (2026-12-16) ───────────
//
// Este candado era la contraprueba de la #1006: con los vínculos sin su nombre
// confirmado, la lista contradecía a tres renglones y el papel entero quedaba
// "corrido", con el 000012 en producto null. Desde la #1085 de Arcor la regla
// es por renglón y con evidencia (`lecturaCorrida.js`): los tres renglones de
// la lista dicen "c.c" donde el papel dice "CC X 6 UNID." —escriben distinto,
// no nombran a otro producto—, así que nada está corrido, el 000012 (que la
// lista no nombra) se vincula, y el 000016 se vincula por su código y queda
// marcado para revisar. Lo que el candado viejo afirmaba es justo el defecto.
test("mirando solo la lista, la #1006 contradice sin evidencia: nada se congela, y lo que difiere queda marcado", () => {
  // Los vínculos SIN su nombre confirmado: lo que veía lecturaCorrida antes del 2026-12-10.
  const sinNombre = lista(VINCULOS.map(({ descripcionProveedor, ...v }) => v));
  const corrida = lecturaCorrida({ lineas: PAPEL, listaGuardada: sinNombre });
  assert.ok(corrida.renglones.length >= 2, "la lista sigue contradiciendo a varios renglones");
  assert.equal(corrida.renglones.filter((r) => r.corrido).length, 0, "pero ninguno nombra a otro producto");
  assert.equal(corrida.corrida, false);
  const filas = analizar(sinNombre);
  const doce = filas.find((l) => l.codigoProveedor === "000012");
  assert.equal(doce.productoBaseId, 2185, "el 000012 se vincula por su código");
  assert.equal(doce.posibleLecturaCorrida, false);
  const dieciseis = filas.find((l) => l.codigoProveedor === "000016");
  assert.equal(dieciseis.productoBaseId, 467, "el que contradice sin evidencia se vincula igual");
  assert.equal(dieciseis.posibleLecturaCorrida, false);
  assert.equal(dieciseis.difiereDeLoAprendido?.deLaLista, "PRITTY LIMON 3000 c.c", "y queda marcado para revisar");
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

test("la respuesta del MCP dice POR QUÉ un renglón quedó sin producto, y qué revisar del que se vinculó", () => {
  // Un renglón corrido de verdad: el 000012 del Limón 1L diciendo el nombre
  // confirmado del Pritty 3L (vínculo 1091), que es OTRO producto.
  const papel = PAPEL.map((l) => (l.codigoProveedor === "000012" ? { ...l, textoCrudo: "PRITTY LIMON 3000CC X 6 UNID." } : l));
  const filas = analizarLineas({ comprobante: { id: 155, proveedor: { id: 28 }, lineas: papel }, contexto: contextoCon(lista(VINCULOS)) });
  const resumen = resumenDeLaRecepcion({ conciliacion: { analizados: [{ id: 155, lineas: filas }] }, comprobanteId: 155 });
  const doce = resumen.find((r) => r.renglon === 1);
  assert.equal(doce.producto, null);
  assert.match(doce.problema ?? "", /lectura corrida/i);
  // Los demás no se frenan: el 000015 sigue con su producto.
  assert.equal(resumen.find((r) => r.renglon === 2).producto?.productoId, 466);
  // Y el que contradice sin evidencia viene vinculado y con qué revisar.
  const sinNombre = lista(VINCULOS.map(({ descripcionProveedor, ...v }) => v));
  const conLista = resumenDeLaRecepcion({ conciliacion: { analizados: [{ id: 155, lineas: analizar(sinNombre) }] }, comprobanteId: 155 });
  const dieciseis = conLista.find((r) => r.renglon === 3);
  assert.equal(dieciseis.producto?.productoId, 467);
  assert.match(dieciseis.revisar ?? "", /no coincide con la que se aprendió/);
});
