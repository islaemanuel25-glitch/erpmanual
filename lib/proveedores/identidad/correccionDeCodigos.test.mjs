// CORREGIR LOS CÓDIGOS DEL PROVEEDOR: EL PLAN, PURO (2026-12-07).
//
//   node --import ./scripts/alias-loader.mjs --test lib/proveedores/identidad/correccionDeCodigos.test.mjs
//
// Lo que decide `planificarCorreccion` sobre una foto del estado, sin base. Las
// filas tienen la forma de `cargarVinculosDelProveedor({ conBajas: true })` y de
// `cargarSurtidosDelProveedor` (`lib/proveedores/listas/cargaErp.js`): id,
// productoBaseId, codigoInterno, activo y los campos de la identidad. Contra
// Postgres, con el MCP de verdad: `scripts/pruebas-db/mcpCorregirCodigos.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AHORA,
  AL_DESHACER,
  RESULTADO,
  TABLA,
  avisosDeFormaCorta,
  cambiosParaLaBitacora,
  conInstante,
  huellaDelDeshacer,
  planDeDeshacer,
  planificarCorreccion,
} from "./correccionDeCodigos.js";
import { claveDeAlias } from "./servicioIdentidad.js";

// Un proveedor armado como Arcor: guarda los códigos con "10" adelante.
const vinculo = (id, productoBaseId, codigoInterno, extra = {}) => ({
  id,
  productoBaseId,
  codigoInterno,
  activo: true,
  descripcionProveedor: null,
  descripcionNormalizada: null,
  presentacionProveedor: null,
  unidadesPorPresentacion: null,
  origenAlta: "APLICACION_AUTOMATICA",
  metodoDeteccion: "CODIGO_EXACTO",
  confirmadaPorUsuarioId: null,
  confirmadaEn: null,
  ...extra,
});
const PRODUCTOS = new Map([
  [1, "Alfajor"],
  [2, "Bon o Bon"],
  [3, "Turron"],
  [4, "Chicle"],
  [5, "Palito"],
  [6, "Barra"],
  [7, "Mogul F"],
  [8, "Mogul L"],
  [9, "Mogul N"],
]);
const FOTO = {
  grupoId: 1,
  proveedorId: 10,
  usuarioId: 99,
  productos: PRODUCTOS,
  vinculos: [vinculo(101, 1, "1001999"), vinculo(102, 2, "1012631"), vinculo(105, 5, "1007777")],
  surtidos: [{ id: 201, codigoInterno: "1020000", candidatos: [7, 8] }],
};
const plan = (operaciones, foto = FOTO) => planificarCorreccion({ ...foto, operaciones });

test("C1 · agregar: una fila nueva, como la escribe el motor, confirmada por una persona", () => {
  const p = plan([{ tipo: "agregar", productoId: 3, codigo: "1003750" }]);
  assert.equal(p.bloqueadas, 0);
  assert.equal(p.pasos[0].resultado, RESULTADO.CAMBIA);
  assert.equal(p.escrituras.length, 1);
  const [e] = p.escrituras;
  assert.equal(e.id, null);
  assert.equal(e.antes, null);
  assert.deepEqual(
    [e.despues.productoBaseId, e.despues.codigoInterno, e.despues.activo, e.despues.origenAlta, e.despues.metodoDeteccion, e.despues.confirmadaPorUsuarioId, e.despues.confirmadaEn],
    [3, "1003750", true, "VINCULACION_MANUAL", "MANUAL", 99, AHORA]
  );
});

test("C2 · quitar por la forma que imprime el papel: se da de baja, no se borra", () => {
  const p = plan([{ tipo: "quitar", productoId: 1, codigo: "1999" }]);
  assert.equal(p.pasos[0].resultado, RESULTADO.CAMBIA);
  assert.deepEqual(p.escrituras.map((e) => [e.id, e.antes.activo, e.despues.activo]), [[101, true, false]]);
  // Un código que el producto no tiene: nada.
  assert.equal(plan([{ tipo: "quitar", productoId: 1, codigo: "5555" }]).pasos[0].resultado, RESULTADO.NADA);
});

test("C3 · reemplazar: baja del anterior y alta del nuevo; sin el anterior, bloqueado", () => {
  const p = plan([{ tipo: "reemplazar", productoId: 2, codigoAnterior: "1012631", codigo: "1012632" }]);
  assert.deepEqual(p.escrituras.map((e) => [e.id, e.despues.codigoInterno, e.despues.activo]), [[102, "1012631", false], [null, "1012632", true]]);
  assert.equal(plan([{ tipo: "reemplazar", productoId: 2, codigoAnterior: "9999", codigo: "1012632" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.equal(plan([{ tipo: "reemplazar", productoId: 2, codigo: "1012632" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
});

test("C4 · varias en una llamada: cada una ve lo que dejó la anterior, y una bloqueada no deja nada a medias", () => {
  const p = plan([
    { tipo: "agregar", productoId: 3, codigo: "1003750" },
    { tipo: "agregar", productoId: 4, codigo: "1003750" },
  ]);
  // La segunda ve el código que acaba de agregar la primera: es de otro.
  assert.deepEqual(p.pasos.map((x) => x.resultado), [RESULTADO.CAMBIA, RESULTADO.BLOQUEADA]);
  assert.equal(p.escrituras.length, 1);
  // Un reemplazo cuyo alta se bloquea no deja la baja escrita.
  const r = plan([{ tipo: "reemplazar", productoId: 2, codigoAnterior: "1012631", codigo: "1007777" }]);
  assert.equal(r.pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.deepEqual(r.escrituras, []);
});

test("C5 · el código es de otro producto: sin decir qué hacer, bloqueado y con las dos salidas", () => {
  const p = plan([{ tipo: "agregar", productoId: 3, codigo: "1001999" }]);
  assert.equal(p.pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.match(p.pasos[0].texto, /mover/);
  assert.match(p.pasos[0].texto, /dejarEnLosDos/);
  assert.deepEqual(p.escrituras, []);
  // El mismo código con otros ceros adelante es el mismo código.
  assert.equal(plan([{ tipo: "agregar", productoId: 3, codigo: "001001999" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
});

test("C6 · mover: la misma fila cambia de producto (un producto por código)", () => {
  const p = plan([{ tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "mover" }]);
  assert.deepEqual(p.escrituras.map((e) => [e.id, e.antes.productoBaseId, e.despues.productoBaseId, e.despues.activo]), [[101, 1, 3, true]]);
});

test("C7 · dejarEnLosDos: el código queda donde está y el nuevo se reconoce por código + texto", () => {
  const sinTexto = plan([{ tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "dejarEnLosDos" }]);
  assert.equal(sinTexto.pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.match(sinTexto.pasos[0].texto, /descripcionProveedor/);
  const p = plan([{ tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "dejarEnLosDos", descripcionProveedor: "TURRON 25G" }]);
  assert.deepEqual(p.escrituras.map((e) => [e.id, e.despues.codigoInterno, e.despues.productoBaseId]), [[null, claveDeAlias("TURRON 25G"), 3]]);
  // Un texto que ya reconoce a otro producto: bloqueado.
  const conTexto = { ...FOTO, vinculos: [...FOTO.vinculos, vinculo(110, 4, claveDeAlias("TURRON 25G"), { descripcionProveedor: "TURRON 25G" })] };
  assert.equal(plan([{ tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "dejarEnLosDos", descripcionProveedor: "TURRON 25G" }], conTexto).pasos[0].resultado, RESULTADO.BLOQUEADA);
});

test("C8 · surtido: no se ata a una variedad; las variedades se agregan y se quitan, nunca por debajo de dos", () => {
  const atar = plan([{ tipo: "agregar", productoId: 7, codigo: "1020000" }]);
  assert.equal(atar.pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.match(atar.pasos[0].texto, /SURTIDO/);
  assert.match(atar.pasos[0].texto, /agregarVariedad/);
  assert.equal(plan([{ tipo: "quitar", productoId: 7, codigo: "1020000" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
  const sumar = plan([{ tipo: "agregarVariedad", productoId: 9, codigo: "1020000" }]);
  assert.deepEqual(sumar.escrituras.map((e) => [e.tabla, e.antes.candidatos, e.despues.candidatos]), [[TABLA.SURTIDO, [7, 8], [7, 8, 9]]]);
  assert.equal(plan([{ tipo: "quitarVariedad", productoId: 8, codigo: "1020000" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.equal(plan([{ tipo: "agregarVariedad", productoId: 9, codigo: "5555" }]).pasos[0].resultado, RESULTADO.BLOQUEADA);
});

test("C9 · duplicado: el mismo código en el mismo producto no hace nada", () => {
  for (const codigo of ["1007777", "01007777"]) {
    const p = plan([{ tipo: "agregar", productoId: 5, codigo }]);
    assert.equal(p.pasos[0].resultado, RESULTADO.NADA, codigo);
    assert.equal(p.cambia, false);
  }
});

test("C10 · la forma corta: se informa, no bloquea", () => {
  // El código nuevo es la forma corta de uno de otro producto.
  const corto = plan([{ tipo: "agregar", productoId: 6, codigo: "7777" }]);
  assert.equal(corto.pasos[0].resultado, RESULTADO.CAMBIA);
  assert.ok(corto.pasos[0].avisos.some((a) => /7777/.test(a) && /1007777/.test(a) && /Palito/.test(a)), corto.pasos[0].avisos.join(" | "));
  // La forma sin prefijo del código nuevo también machea con otro producto.
  const conRocklets = { ...FOTO, vinculos: [...FOTO.vinculos, vinculo(106, 2, "1008888")] };
  const choque = plan([{ tipo: "agregar", productoId: 6, codigo: "108888" }], conRocklets);
  assert.ok(choque.pasos[0].avisos.some((a) => /8888/.test(a) && /Bon o Bon/.test(a)), choque.pasos[0].avisos.join(" | "));
  // Uno que no choca con nada no avisa.
  assert.deepEqual(plan([{ tipo: "agregar", productoId: 6, codigo: "1003210" }]).pasos[0].avisos, []);
});

test("C11 · un código de barras nunca por terminación", () => {
  const conBarras = { ...FOTO, vinculos: [...FOTO.vinculos, vinculo(107, 6, "7790580123456")] };
  // Su cola no lo nombra para quitarlo.
  assert.equal(plan([{ tipo: "quitar", productoId: 6, codigo: "123456" }], conBarras).pasos[0].resultado, RESULTADO.NADA);
  // Y un código con su cola no avisa que choque con él.
  assert.deepEqual(avisosDeFormaCorta({ antes: conBarras.vinculos, despues: [...conBarras.vinculos, vinculo(108, 4, "123456")], productoBaseId: 4 }), []);
});

test("C12 · la huella: la misma foto y lo mismo pedido dan la misma; otro estado, otra", () => {
  const ops = [{ tipo: "agregar", productoId: 3, codigo: "1003750" }];
  assert.equal(plan(ops).huella, plan(ops).huella);
  // Un cambio en una fila que la corrección no escribe también la cambia: la
  // confirmación queda atada al estado exacto que se previsualizó.
  const cambiado = { ...FOTO, vinculos: FOTO.vinculos.map((v) => (v.id === 101 ? { ...v, activo: false } : v)) };
  assert.notEqual(plan(ops, cambiado).huella, plan(ops).huella);
  const conOtroVinculo = { ...FOTO, vinculos: [...FOTO.vinculos, vinculo(120, 4, "1003210")] };
  assert.notEqual(plan(ops, conOtroVinculo).huella, plan(ops).huella);
  // El orden en que llegan las filas no.
  assert.equal(plan(ops, { ...FOTO, vinculos: [...FOTO.vinculos].reverse() }).huella, plan(ops).huella);
  assert.notEqual(plan([{ tipo: "agregar", productoId: 3, codigo: "1003751" }]).huella, plan(ops).huella);
  // El instante de la confirmación no entra: va el marcador, que se reemplaza al escribir.
  const [e] = plan(ops).escrituras;
  assert.equal(e.despues.confirmadaEn, AHORA);
  assert.equal(conInstante(e.despues, "2026-12-07T10:00:00Z").confirmadaEn, "2026-12-07T10:00:00.000Z");
});

test("C13 · un producto que no está en la foto (de otra empresa) se bloquea", () => {
  const p = plan([{ tipo: "agregar", productoId: 777, codigo: "1003750" }]);
  assert.equal(p.pasos[0].resultado, RESULTADO.BLOQUEADA);
  assert.match(p.pasos[0].texto, /no existe en tu empresa/);
});

test("C14 · la Bitácora guarda antes y después de cada fila, y dice qué cambió en palabras", () => {
  const p = plan([{ tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "mover" }]);
  const [c] = cambiosParaLaBitacora(p.escrituras, { nombre: (id) => PRODUCTOS.get(id) });
  assert.equal(c.nombre, "Código 1001999 → Turron");
  assert.deepEqual(c.campos, [{ label: "Producto", antes: "Alfajor", despues: "Turron" }]);
  assert.deepEqual(c.vinculo, { tabla: TABLA.VINCULO, id: 101, antes: p.escrituras[0].antes, despues: p.escrituras[0].despues });
});

test("C15 · deshacer: vuelve lo que sigue como lo dejó la corrección; lo tocado después no", () => {
  const p = plan([
    { tipo: "agregar", productoId: 3, codigo: "1001999", siYaEsDeOtro: "mover" },
    { tipo: "quitar", productoId: 2, codigo: "1012631" },
    { tipo: "agregar", productoId: 4, codigo: "1004444" },
  ]);
  const instante = "2026-12-07T10:00:00Z";
  const cambios = p.escrituras.map((e, n) => ({ ...e, id: e.id ?? 500 + n, despues: conInstante(e.despues, instante) }));
  const fila = (c, sobre = {}) => ({ id: c.id, ...c.despues, ...sobre });
  const [mov, baja, nueva] = cambios;
  // Todo como lo dejó: todo vuelve, y la creada se borra.
  const todos = planDeDeshacer({ cambios, actuales: new Map(cambios.map((c) => [`${c.tabla}:${c.id}`, fila(c)])) });
  assert.deepEqual(todos.map((i) => i.decision), [AL_DESHACER.VUELVE, AL_DESHACER.VUELVE, AL_DESHACER.VUELVE]);
  assert.match(todos[2].texto, /se borra/);
  // El motor aprendió algo después sobre el movido; la baja ya volvió a mano.
  const actuales = new Map([
    [`${mov.tabla}:${mov.id}`, fila(mov, { descripcionProveedor: "DE UNA FACTURA" })],
    [`${baja.tabla}:${baja.id}`, { id: baja.id, ...baja.antes }],
    [`${nueva.tabla}:${nueva.id}`, fila(nueva)],
  ]);
  const items = planDeDeshacer({ cambios, actuales });
  assert.deepEqual(items.map((i) => i.decision), [AL_DESHACER.CAMBIO, AL_DESHACER.YA_ESTA, AL_DESHACER.VUELVE]);
  assert.match(items[0].texto, /no se toca/);
  // La huella del deshacer cambia si cambia el estado actual.
  assert.notEqual(huellaDelDeshacer(items), huellaDelDeshacer(todos));
  // Una fila que ya no existe y la corrección había creado: ya está como antes.
  assert.equal(planDeDeshacer({ cambios: [nueva], actuales: new Map() })[0].decision, AL_DESHACER.YA_ESTA);
});
