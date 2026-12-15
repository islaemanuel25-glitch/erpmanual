// LA RECEPCIÓN #1085 DE ARCOR: LA LECTURA CORRIDA SE DECIDE POR RENGLÓN.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/arcor1085.test.mjs
//
// El caso (2026-12-16): los 65 renglones de la recepción #1085 (depósito,
// comprobante #173, $2.544.987,66) quedaron sin producto. 64 tienen un vínculo
// único por el código de Arcor; solo el 12385 («EVOLUTION EXTREME DUO X24u») no
// tiene. Los vínculos de los seis TOP LINE se aprendieron como "TABL. TOP LINE
// 7 …": el motor lee "TABL" como otra marca, los seis contradecían a su código,
// y la regla de entonces —dos renglones que contradicen y el papel ENTERO no se
// vincula solo— congeló los 65.
//
// DE DÓNDE SALE CADA DATO (`arcor1085.fixture.json`, campo `fuente`): los
// renglones, tal cual los devolvió previsualizar_confirmar_recepcion de
// producción; los 407 productos de Arcor con sus códigos y su descripción del
// proveedor, de listar_productos_proveedor. Leídos en solo lectura por el MCP.
// La descripción va en el último código de cada producto: el listado la da por
// producto y no por código.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { lecturaCorrida, MINIMO_RENGLONES_CORRIDOS, TEXTO_LECTURA_CORRIDA } from "./lecturaCorrida.js";
import { armarListaGuardada } from "./listaGuardada.js";
import { analizarLineas } from "./analisisDeComprobante.js";
import { ORIGEN_VINCULO } from "./vinculo.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "..", "..", "..");
const FIXTURE = JSON.parse(fs.readFileSync(path.join(AQUI, "arcor1085.fixture.json"), "utf8"));
const codigoDe = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

// ── LOS VÍNCULOS DE ARCOR, COMO LOS CARGA EL CONTEXTO ─────────────────────
const PRODUCTOS = FIXTURE.productos.map(([id, nombre, codigos, descripcion]) => ({ id, nombre, codigos, descripcion }));
let idVinculo = 0;
const VINCULOS = PRODUCTOS.flatMap((p) =>
  p.codigos.map((codigoInterno, i) => ({
    id: ++idVinculo,
    codigoInterno,
    productoBaseId: p.id,
    descripcionProveedor: i === p.codigos.length - 1 ? p.descripcion : null,
    activo: true,
  }))
);

const contextoCon = ({ vinculos = VINCULOS, surtidos = [] } = {}) => ({
  datos: {
    codigosProveedor: vinculos,
    productos: PRODUCTOS.map((p) => ({ productoBaseId: p.id, nombre: p.nombre })),
    lecturasRecordadas: new Map(),
  },
  listaGuardada: armarListaGuardada({ cabecera: { id: 1 }, filas: [], vinculosDelProveedor: vinculos }),
  surtidos,
  catalogo: [],
  catalogoNormalizado: [],
  nombrePorBase: new Map(PRODUCTOS.map((p) => [p.id, p.nombre])),
  datosPorBase: new Map(),
  decisionPorBase: new Map(),
});

const renglon = (r) => ({
  ...r,
  tipoRenglon: "MERCADERIA",
  cantidad: 1,
  subtotalImpreso: 1000,
  costoFinalRenglon: 1000,
  productoLocalId: null,
  pedidoDetalleId: null,
});
const analizar = (renglones = FIXTURE.renglones, contexto = contextoCon()) =>
  analizarLineas({ comprobante: { id: 173, proveedor: { id: 20 }, lineas: renglones.map(renglon) }, contexto });

// El producto de cada código del papel: el ÚNICO producto de Arcor que tiene
// ese código guardado tal cual. Lo que Emanuel verificó contra el catálogo.
const productoDelCodigo = (codigo) => {
  const duenos = PRODUCTOS.filter((p) => p.codigos.includes(codigo));
  return duenos.length === 1 ? duenos[0].id : null;
};

test("los datos son los de producción: 65 renglones, 64 con un dueño único por código y el 12385 sin ninguno", () => {
  assert.equal(FIXTURE.renglones.length, 65);
  assert.equal(PRODUCTOS.length, 407);
  const sinDueno = FIXTURE.renglones.filter((r) => productoDelCodigo(r.codigoProveedor) == null);
  assert.deepEqual(sinDueno.map((r) => r.codigoProveedor), ["12385"]);
  // Los seis TOP LINE aprendidos con el "TABL." adelante: lo que disparaba.
  for (const c of ["15404", "15405", "15518", "15519", "15521", "15522"]) {
    assert.match(PRODUCTOS.find((p) => p.codigos.includes(c)).descripcion, /^TABL\. TOP LINE 7/, c);
  }
});

test("la #1085 con el motor nuevo: 64 macheados al producto de su vínculo y solo el 12385 pendiente", () => {
  const filas = analizar();
  const pendientes = filas.filter((f) => f.productoBaseId == null);
  assert.deepEqual(pendientes.map((f) => f.codigoProveedor), ["12385"]);
  for (const f of filas.filter((x) => x.codigoProveedor !== "12385")) {
    assert.equal(f.productoBaseId, productoDelCodigo(f.codigoProveedor), `${f.orden} · ${f.codigoProveedor} «${f.textoCrudo}»`);
    assert.equal(f.origen, ORIGEN_VINCULO.CODIGO_PROVEEDOR, `${f.codigoProveedor} se vincula por el código exacto`);
    assert.equal(f.posibleLecturaCorrida, false, f.codigoProveedor);
  }
  assert.equal(filas.filter((f) => f.productoBaseId != null).length, 64);
});

test("los seis TOP LINE siguen contradiciendo lo aprendido: se vinculan por el código y quedan marcados para revisar", () => {
  const corrida = lecturaCorrida({ lineas: FIXTURE.renglones, listaGuardada: contextoCon().listaGuardada });
  assert.deepEqual(corrida.renglones.map((r) => r.orden), [13, 14, 15, 16, 18, 19]);
  assert.ok(corrida.renglones.every((r) => r.corrido === false), "ninguno nombra a otro producto de Arcor");
  assert.equal(corrida.corrida, false);
  const filas = analizar();
  for (const orden of [13, 14, 15, 16, 18, 19]) {
    const f = filas.find((x) => x.orden === orden);
    assert.ok(f.productoBaseId != null, `${orden} vinculado`);
    assert.match(f.difiereDeLoAprendido?.texto ?? "", /no coincide con la que se aprendió/, `${orden} marcado`);
  }
  // Los otros 58 con producto no traen marca.
  assert.equal(filas.filter((f) => f.difiereDeLoAprendido).length, 6);
});

test("contraprueba: con la regla de antes —dos que contradicen congelan el papel— se bloqueaban los 65", () => {
  // La regla vieja era `corrida = renglones.length >= MINIMO_RENGLONES_CORRIDOS`
  // y, con el papel corrido, ningún renglón se vinculaba solo. Se reconstruye
  // sobre lo mismo que mide la nueva, para que el candado vea la diferencia.
  const corrida = lecturaCorrida({ lineas: FIXTURE.renglones, listaGuardada: contextoCon().listaGuardada });
  const corridaDeAntes = corrida.renglones.length >= MINIMO_RENGLONES_CORRIDOS;
  assert.equal(corridaDeAntes, true, "seis contradecían: el papel entero quedaba corrido");
  const filas = analizar();
  const vinculadasDeAntes = corridaDeAntes ? [] : filas.filter((f) => f.sugerido);
  assert.equal(FIXTURE.renglones.length - vinculadasDeAntes.length, 65, "los 65 sin producto, como en producción");
});

test("un corrimiento real de UN renglón: se frena ese y los otros 63 se vinculan", () => {
  // El 11803 (Evolution cereza) llega con el texto del Mogul frutilla con crema
  // del renglón 1: dice otro producto de Arcor que el de su código.
  const corridos = FIXTURE.renglones.map((r) => (r.orden === 3 ? { ...r, textoCrudo: "MOGUL 500G FRUTILLA C/CREMA" } : r));
  const filas = analizar(corridos);
  const tres = filas.find((f) => f.orden === 3);
  assert.equal(tres.productoBaseId, null, "el corrido no se ata solo");
  assert.equal(tres.posibleLecturaCorrida, true);
  assert.ok(tres.problema.startsWith(TEXTO_LECTURA_CORRIDA));
  assert.equal(tres.candidatos[0]?.productoBaseId, productoDelCodigo("11803"), "el de su código queda como sugerencia");
  const conProducto = filas.filter((f) => f.productoBaseId != null);
  assert.equal(conProducto.length, 63);
  assert.ok(!conProducto.some((f) => f.posibleLecturaCorrida));
});

test("el prefijo de Arcor: un código del papel machea el guardado con el 10 adelante, por la terminación, único y del mismo proveedor", () => {
  // Real: el Topline7 Mandarina (616) tiene guardado el 1003269 y no el 3269.
  const [f] = analizar([{ orden: 1, codigoProveedor: "3269", textoCrudo: "TOP LINE 7 MANDARINA 16X14G" }]);
  assert.equal(f.productoBaseId, 616);
  assert.equal(f.origen, ORIGEN_VINCULO.CODIGO_APROXIMADO);
  // Con tres dígitos no: la terminación pide cuatro como mínimo.
  const vinculos = [...VINCULOS, { id: 9002, codigoInterno: "1000999", productoBaseId: 9998, descripcionProveedor: "CARAMELO DE PRUEBA", activo: true }];
  const [g] = analizar([{ orden: 1, codigoProveedor: "999", textoCrudo: "PRODUCTO SIN NOMBRE CONOCIDO" }], contextoCon({ vinculos }));
  assert.equal(g.productoBaseId, null, `${g.origen} ${g.textoOrigen}`);
  // Y si la terminación toca dos productos, no vincula: no elige entre dos.
  const dos = [...VINCULOS, { id: 9003, codigoInterno: "1027777", productoBaseId: 9101, activo: true }, { id: 9004, codigoInterno: "1037777", productoBaseId: 9102, activo: true }];
  const [h] = analizar([{ orden: 1, codigoProveedor: "7777", textoCrudo: "X" }], contextoCon({ vinculos: dos }));
  assert.equal(h.productoBaseId, null);
});

test("un código de BARRAS que solo termina igual que otro no machea: coincide entero o es otro producto", () => {
  // SCHNEIDER 710 cc x 24 (2737378282828) contra 361 LATA X24 (2837737282828).
  const vinculos = [{ id: 1, codigoInterno: "2737378282828", productoBaseId: 7001, descripcionProveedor: "SCHNEIDER 710 cc x 24", activo: true }];
  const contexto = contextoCon({ vinculos });
  contexto.nombrePorBase.set(7001, "SCHNEIDER 710CC");
  const [otro] = analizar([{ orden: 1, codigoProveedor: "2837737282828", textoCrudo: "361 LATA X24" }], contexto);
  assert.equal(otro.productoBaseId, null);
  const [mismo] = analizar([{ orden: 1, codigoProveedor: "2737378282828", textoCrudo: "SCHNEIDER 710 cc x 24" }], contexto);
  assert.equal(mismo.productoBaseId, 7001);
});

test("un surtido no se ata solo, aunque su código tenga un vínculo único", () => {
  // El 13357 (Aguila blanco) declarado surtido de blanco y clásico.
  const surtidos = [{ id: 1, codigoInterno: "13357", descripcionNormalizada: null, candidatos: [43, 45] }];
  const filas = analizar(FIXTURE.renglones, contextoCon({ surtidos }));
  const aguila = filas.find((f) => f.codigoProveedor === "13357");
  assert.equal(aguila.productoBaseId, null);
  assert.equal(aguila.surtido, true);
  assert.equal(aguila.origen, ORIGEN_VINCULO.SURTIDO);
  // Y no arrastra a los demás.
  assert.equal(filas.filter((f) => f.productoBaseId != null).length, 63);
});

test("facturas, boletas, listas, la pantalla y el MCP pasan por el mismo motor", () => {
  // Un papel —factura o boleta, del lector o del chat— se guarda y se procesa
  // con `procesarLoGuardado`; una recepción nacida del papel se siembra con
  // `loQueDecideLaSiembra`, que analiza con `analizarLineas`.
  const leer = codigoDe("app/api/compras-proveedor/comprobantes/leer/[id]/route.js");
  const delChat = codigoDe("app/api/compras-proveedor/comprobantes/desde-datos/route.js");
  for (const ruta of [leer, delChat]) assert.match(ruta, /procesarLoGuardado\(prisma/);
  const guardar = codigoDe("lib/compras-proveedor/comprobante/guardarLaLectura.js");
  assert.match(guardar, /sembrarPedidoDesdeFactura\(prisma/);
  assert.match(guardar, /vincularContraElPedido\(prisma/);
  const siembra = codigoDe("lib/compras-proveedor/sembrarPedidoDesdeFactura.js");
  assert.match(siembra, /analizarLineas\(\{ comprobante: c, contexto, detallesPlanos, porProductoLocal \}\)/);
  // La pantalla al abrir el pedido y el MCP reprocesan con la misma función.
  assert.match(codigoDe("app/api/compras-proveedor/recepcion/recalcular/route.js"), /completarElMacheo\(prisma/);
  assert.match(codigoDe("app/api/compras-proveedor/recepcion/reprocesar-macheo/route.js"), /reprocesarMacheo\(prisma/);
  const reproceso = codigoDe("lib/compras-proveedor/recepcion/reprocesarMacheo.js");
  assert.match(reproceso, /loQueDecideLaSiembra\(db/);
  assert.match(reproceso, /escribirLaSiembra\(tx/);
  assert.match(codigoDe("lib/mcp/herramientasReprocesoMacheo.js"), /recepcion\/reprocesar-macheo\/route/);
  // La cascada de un renglón y la conciliación de una lista usan el mismo
  // índice y la misma escalera de códigos.
  const vinculo = codigoDe("lib/compras-proveedor/comprobante/vinculo.js");
  assert.match(vinculo, /macheePorCodigo\(indexarCodigosProveedor\(vinculos\)/);
  assert.match(codigoDe("lib/proveedores/listas/conciliarLista.js"), /export function macheePorCodigo\(indice, fila\)/);
  // Y la protección por renglón vale en los dos caminos que vinculan solos.
  assert.match(codigoDe("lib/compras-proveedor/comprobante/analisisDeComprobante.js"), /const corridoEsteRenglon = contradice\?\.corrido === true;/);
  assert.match(codigoDe("lib/compras-proveedor/comprobante/vincularContraElPedido.js"), /\.renglones\.filter\(\(r\) => r\.corrido\)/);
});
