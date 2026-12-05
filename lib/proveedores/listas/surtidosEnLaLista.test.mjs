// UN SURTIDO DEL PROVEEDOR NO SE ATA A UNA VARIEDAD EN NINGUNA LISTA, VENGA DE
// UN ARCHIVO O LEÍDA POR EL CHAT.
//
//   node --import ./scripts/alias-loader.mjs --test lib/proveedores/listas/surtidosEnLaLista.test.mjs
//
// ── EL CASO (Emanuel, 2026-12-05) ─────────────────────────────────────────
//
// `procesar_lista_precios` separaba los surtidos (`CodigoProveedorSurtido`)
// antes de conciliar, pero "Importar lista" no los miraba: el mismo código, por
// archivo, se ataba a una variedad y la lista le escribía el costo. Regla del
// motor de macheo único: lo que vale en un camino vale en todos. Ahora lo
// decide `conciliarLista` con los surtidos que le pasa `procesarListaLeida`, por
// la que entran los dos caminos.
//
// ── DE DÓNDE SALEN LOS FIXTURES ────────────────────────────────────────────
//
// Los renglones, de `filasDelArchivo` + `aplicarEleccion`, como los produce el
// importador genérico (y la lista del chat, que pasa por el mismo lector). Los
// vínculos y los productos, con la forma que les da `cargarDatosDeConciliacion`;
// el del surtido, con el `select` de `procesarListaLeida`. El vínculo SKY1 →
// menta es el que deja "Aplicar" cuando una lista vieja aplicó ese código a la
// variedad (`vinculoAPersistirAlAplicar`): es por donde el surtido se ataba.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { filasDelArchivo, aplicarEleccion } from "./importacionGenerica.js";
import { conciliarLista, MOTIVO_CONCILIACION } from "./conciliarLista.js";
import { resolverParserPorId } from "./registro.js";
import { motorParaEstaLista } from "./vincularConUnaFila.js";
import { ESTADO_LINEA } from "./estados.js";
import { normalizarCodigo } from "./normalizarCodigo.js";
import { filasAPersistir, contadoresDeCabecera } from "./persistencia.js";

const GRUPO = 1;
const PROVEEDOR = 9;

const producto = (id, nombre, costo) => ({
  productoBaseId: id,
  nombre,
  precioCostoActual: costo,
  factorPack: null,
  unidadMedida: "unidad",
  modoCompraProveedor: null,
  pesoReferenciaKg: null,
  creadoEnLocalId: 1,
  esCombo: false,
  codigosBarra: [],
  relacionProveedor: 1,
});
const MENTA = producto(201, "CHICLE SURTIDO MENTA", 1000);
const FRUTILLA = producto(202, "CHICLE SURTIDO FRUTILLA", 1000);
const ACEITE = producto(203, "ACEITE GIRASOL 900", 1000);

const vinculo = (id, productoBaseId, codigo) => ({
  id,
  productoBaseId,
  codigoInterno: normalizarCodigo(codigo),
  descripcionProveedor: null,
  activo: true,
  unidadesPorPresentacion: null,
});
const VINCULOS = [vinculo(1, MENTA.productoBaseId, "SKY1"), vinculo(2, ACEITE.productoBaseId, "A100")];

/** Con el `select` con que lo lee `procesarListaLeida`. */
const SURTIDO = { id: 4, codigoInterno: normalizarCodigo("SKY1"), descripcionNormalizada: null, candidatos: [MENTA.productoBaseId, FRUTILLA.productoBaseId] };

const CABECERA = Object.freeze({
  id: 30, estado: "CONCILIADA", proveedorId: PROVEEDOR, parser: "GENERICO",
  recargoPct: 0, impuestoAdicionalPct: 0, modo: null, aumentoEsperadoMinPct: 0, aumentoEsperadoMaxPct: 10,
});

function conciliar(filas, surtidos) {
  const reg = resolverParserPorId(CABECERA.parser);
  const { config, contexto } = motorParaEstaLista({ cab: CABECERA, reg, grupoId: GRUPO, operandoEnLocalId: 1, depositoLocalId: null });
  return conciliarLista({ filas, productos: [MENTA, FRUTILLA, ACEITE], codigosProveedor: VINCULOS, contexto: { ...contexto, surtidos }, config });
}

/** El papel, por el lector genérico. */
const PAPEL = () => {
  const { filas } = filasDelArchivo({
    tabla: {
      titulos: ["Código", "Descripción", "Precio"],
      filas: [
        ["A100", "ACEITE GIRASOL 900", "1050"],
        ["SKY1", "CHICLE SURTIDO", "1040"],
      ].map((v, i) => ({ pagina: 1, y: i + 1, valores: v })),
    },
    mapeo: { codigo: 0, codigoBarra: null, descripcion: 1, cantidad: null, descuento: null, precios: [2] },
  });
  return aplicarEleccion({ filas, eleccion: { columna: 2, conDescuento: false } });
};

test("SIN LOS SURTIDOS, EL CÓDIGO SE ATA A UNA VARIEDAD Y QUEDA PARA ACTUALIZAR: ES EL DEFECTO", () => {
  const r = conciliar(PAPEL(), []);
  assert.equal(r.filas[1].producto?.productoBaseId, MENTA.productoBaseId);
  assert.equal(r.filas[1].estado, ESTADO_LINEA.LISTO_PARA_ACTUALIZAR);
});

test("CON LOS SURTIDOS, EL RENGLÓN QUEDA SIN VINCULAR, CON MOTIVO SURTIDO: SIN PRODUCTO, SIN SUGERENCIA Y SIN PODER APLICARSE", () => {
  const r = conciliar(PAPEL(), [SURTIDO]);
  const s = r.filas[1];
  assert.deepEqual([s.estado, s.motivo, s.producto, s.sugerencia ?? null], [ESTADO_LINEA.NO_MACHEADO, MOTIVO_CONCILIACION.SURTIDO, null, null]);
  assert.equal(s.seleccionable, false);
  assert.notEqual(s.seleccionadaPorDefecto, true);
  // Así se guarda: sin producto ni sugerencia, y la cabecera lo cuenta como no macheado.
  const [, guardada] = filasAPersistir(r);
  assert.deepEqual([guardada.estado, guardada.motivo, guardada.productoBaseId, guardada.sugerenciaProductoBaseId, guardada.costoMaestroPropuesto], ["NO_MACHEADO", "SURTIDO", null, null, null]);
  assert.equal(contadoresDeCabecera(r).noMacheadas, 1);
  assert.equal(r.resumen.porEstado.NO_MACHEADO, 1);
});

test("UN CÓDIGO QUE NO ES SURTIDO MACHEA Y QUEDA IGUAL QUE ANTES, Y EL SURTIDO NO CUENTA COMO FALTANTE", () => {
  const sin = conciliar(PAPEL(), []);
  const con = conciliar(PAPEL(), [SURTIDO]);
  assert.deepEqual(filasAPersistir(con)[0], filasAPersistir(sin)[0]);
  assert.equal(con.filas[0].producto?.productoBaseId, ACEITE.productoBaseId);
  // El vínculo SKY1 vino en la lista: no es un faltante.
  assert.deepEqual(con.faltantes, sin.faltantes);
  assert.deepEqual(con.faltantes, []);
});

test("PROCESAR UNA LISTA LEÍDA LE PASA AL MOTOR LOS SURTIDOS DEL PROVEEDOR: LA CARGA POR ARCHIVO Y LA DEL CHAT ENTRAN POR AHÍ", () => {
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const fuente = sinComentarios(fs.readFileSync(new URL("./procesarListaLeida.js", import.meta.url), "utf8"));
  assert.match(fuente, /const surtidos = await prisma\.codigoProveedorSurtido\.findMany\(\{\s*where: \{ grupoId, proveedorId \}/);
  assert.match(fuente, /conciliarLista\(\{[\s\S]*contexto: \{[\s\S]*surtidos,[\s\S]*\},\s*config,/);
});
