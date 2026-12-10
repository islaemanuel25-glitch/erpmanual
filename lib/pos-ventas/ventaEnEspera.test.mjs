// lib/pos-ventas/ventaEnEspera.test.mjs
//
// LA VENTA EN ESPERA DEL POS, en lo que no toca la base: cómo cuenta el POS
// cada cantidad, el carrito que arma al retomarla, la vista con el total, el
// chip, la pregunta antes de reemplazar el carrito, y cómo decide el chat qué
// producto y qué cliente es cada texto (sin elegir nunca entre candidatos).
//
// Lo que sí toca la base —crear, retomar, dos cajas, descartar, cobrar— lo
// ejercía `scripts/mcp/probarMcpContraBase.mjs`, sección "LA VENTA EN ESPERA",
// borrado el 2026-12-10 porque no corría en `test:db` ni en CI.
//
// Los productos tienen la forma que devuelve `pos-ventas/buscar-producto` en
// un local (`construirItems`): `modoSalidaDefault` "UNIDAD" y el precio de una
// unidad; en el depósito, el pack sale por "BULTO".

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  cantidadQueElPosCarga,
  carritoDeLaVentaEnEspera,
  comoLaCuentaElPos,
  esServicioDeImporte,
  hayQuePreguntarAntesDeRetomar,
  juntarRenglones,
  PREGUNTA_DESCARTAR_VENTA_EN_ESPERA,
  renglonDeLaVenta,
  renglonesEditados,
  textoDelChip,
  vistaDeLaVentaEnEspera,
} from "./ventaEnEspera.js";
const { ventaPedida } = await import("../mcp/ventaEnEsperaDelChat.js");

const { productoDelPos, clienteDelTexto } = await import("../mcp/herramientasEscritura.js");

const item = (id, extra = {}) => ({
  productoBaseId: id,
  productoLocalId: id * 10,
  nombre: `Producto ${id}`,
  precioVenta: 100,
  precioCosto: 60,
  unidadMedida: "unidad",
  factorPack: 1,
  modoSalidaDefault: "UNIDAD",
  codigoBarra: `779000${id}`,
  ...extra,
});

test("cómo cuenta el POS: en un local, unidades enteras; lo que se pesa, kilos con hasta tres decimales", () => {
  const gaseosa = item(1, { unidadMedida: "pack", factorPack: 10 });
  const queso = item(2, { unidadMedida: "kg" });
  assert.deepEqual(cantidadQueElPosCarga(gaseosa, 5), { ok: true });
  assert.equal(cantidadQueElPosCarga(gaseosa, 1.5).ok, false);
  assert.equal(cantidadQueElPosCarga(gaseosa, 0).ok, false);
  assert.deepEqual(cantidadQueElPosCarga(queso, 1.25), { ok: true });
  assert.deepEqual(cantidadQueElPosCarga(queso, 0.125), { ok: true });
  assert.equal(cantidadQueElPosCarga(queso, 0.1255).ok, false);
  // Un pack en un local se cuenta por UNIDAD; en el depósito, por pack.
  assert.equal(comoLaCuentaElPos(gaseosa, 5), "5 UNIDAD");
  assert.equal(comoLaCuentaElPos({ ...gaseosa, modoSalidaDefault: "BULTO" }, 2), "2 PACK x10");
  assert.equal(comoLaCuentaElPos(queso, 1.25), "1,250 KG");
  assert.equal(esServicioDeImporte(item(3, { esServicioImporteVariable: true })), true);
  assert.equal(esServicioDeImporte(gaseosa), false);
});

test("el mismo producto dos veces suma, en el orden en que apareció", () => {
  assert.deepEqual(
    juntarRenglones([
      { productoLocalId: 10, cantidad: 3 },
      { productoLocalId: 20, cantidad: 0.25 },
      { productoLocalId: 10, cantidad: 2 },
      { productoLocalId: 20, cantidad: 0.125 },
    ]),
    [
      { productoLocalId: 10, cantidad: 5 },
      { productoLocalId: 20, cantidad: 0.375 },
    ]
  );
});

test("el carrito de la caja al retomarla: la acción del buscador, en el orden de la lista y con sus cantidades", () => {
  const carrito = carritoDeLaVentaEnEspera([
    { producto: item(1), cantidad: 5 },
    { producto: item(2, { unidadMedida: "kg", precioVenta: 8000 }), cantidad: 0.25 },
    { producto: item(3, { precioVenta: 150 }), cantidad: 2 },
  ]);
  assert.deepEqual(
    carrito.map((l) => [l.productoBaseId, l.cantidad, l.precio]),
    [[1, 5, 100], [2, 0.25, 8000], [3, 2, 150]]
  );
});

test("la vista: el total es el subtotal del carrito de la caja, y un producto que ya no está se dice sin inventar precio", () => {
  const productos = new Map([
    [10, item(1, { precioVenta: 100 })],
    [20, item(2, { unidadMedida: "kg", precioVenta: 8000 })],
  ]);
  const v = vistaDeLaVentaEnEspera(
    {
      id: 7, localId: 3, clienteId: null, origen: "CHAT", creadoEn: new Date("2026-12-04T15:00:00Z"),
      renglones: [
        { productoLocalId: 20, cantidad: "0.250", orden: 1 },
        { productoLocalId: 10, cantidad: "5", orden: 0 },
        { productoLocalId: 99, cantidad: "1", orden: 2 },
      ],
    },
    productos,
    { local: "Local 1", autor: "Ana" }
  );
  assert.deepEqual(
    v.renglones.map((r) => [r.productoLocalId, r.cantidad, r.comoSeTomo, r.precio, r.subtotal, r.falta ?? false]),
    [
      [10, 5, "5 UNIDAD", 100, 500, false],
      [20, 0.25, "0,250 KG", 8000, 2000, false],
      [99, 1, null, null, null, true],
    ]
  );
  assert.deepEqual([v.total, v.productos, v.etiqueta, v.cliente, v.creadoEn], [2500, 3, "Desde el chat", null, "2026-12-04T15:00:00.000Z"]);
});

test("editar: qué renglón de la venta nombra el chat — por productoId, o por un nombre que dé uno solo; si no, candidatos", () => {
  const renglones = [
    { productoLocalId: 10, productoId: 1, producto: "Alfajor negro", cantidad: 2, comoSeTomo: "2 UNIDAD" },
    { productoLocalId: 20, productoId: 2, producto: "Alfajor blanco", cantidad: 1, comoSeTomo: "1 UNIDAD" },
    { productoLocalId: 30, productoId: 3, producto: "Queso", cantidad: 0.5, comoSeTomo: "0,500 KG" },
    { productoLocalId: 40, productoId: 4, producto: "Queso cremoso", cantidad: 1, comoSeTomo: "1,000 KG" },
  ];
  assert.equal(renglonDeLaVenta({ productoId: 2 }, renglones).renglon.productoLocalId, 20);
  // El nombre exacto gana aunque sea parte de otro.
  assert.equal(renglonDeLaVenta({ texto: "queso" }, renglones).renglon.productoLocalId, 30);
  assert.equal(renglonDeLaVenta({ texto: "cremoso" }, renglones).renglon.productoLocalId, 40);
  assert.equal(renglonDeLaVenta({ texto: "ALFAJOR NEGRO" }, renglones).renglon.productoLocalId, 10);
  const varios = renglonDeLaVenta({ texto: "alfajor" }, renglones);
  assert.deepEqual([varios.renglon, varios.candidatos.map((c) => c.productoId)], [undefined, [1, 2]]);
  const ninguno = renglonDeLaVenta({ texto: "yerba" }, renglones);
  assert.deepEqual(ninguno.candidatos.map((c) => c.productoId), [1, 2, 3, 4]);
  assert.ok(renglonDeLaVenta({ productoId: 9 }, renglones).pendiente);
  assert.ok(renglonDeLaVenta({}, renglones).pendiente);
});

test("editar: la lista que queda — se quita, se cambia la cantidad y se agrega; el repetido suma y el orden se conserva", () => {
  const actuales = [
    { productoLocalId: 10, cantidad: 2 },
    { productoLocalId: 20, cantidad: 1 },
    { productoLocalId: 30, cantidad: 0.5 },
  ];
  assert.deepEqual(
    renglonesEditados(actuales, {
      quitar: [20],
      cambiar: [{ productoLocalId: 30, cantidad: 1.25 }],
      agregar: [{ productoLocalId: 40, cantidad: 3 }, { productoLocalId: 10, cantidad: 1 }],
    }),
    [
      { productoLocalId: 10, cantidad: 3 },
      { productoLocalId: 30, cantidad: 1.25 },
      { productoLocalId: 40, cantidad: 3 },
    ]
  );
  assert.deepEqual(renglonesEditados(actuales, {}), actuales);
  assert.deepEqual(renglonesEditados(actuales, { quitar: [10, 20, 30] }), []);
});

test("editar: la venta pedida — sin número, las de la ubicación para preguntar; con uno que no está, un error que nombra las que sí", () => {
  const v = { id: 7, cliente: null, etiqueta: "Desde el chat", autor: "Ana", creadoEn: "2026-12-04T15:00:00.000Z", productos: 2, total: 500, version: 3 };
  assert.equal(ventaPedida([v], 7).venta, v);
  const sin = ventaPedida([v], undefined, { local: "Local 1" });
  assert.deepEqual([sin.status, sin.datos.venta, sin.datos.ventaPendiente.candidatas.map((c) => [c.numero, c.version])], [200, null, [[7, 3]]]);
  const fuera = ventaPedida([v], 9, { local: "Local 1" });
  // 404: un 409 que nombra un local el MCP lo leería como "falta elegir el local".
  assert.equal(fuera.status, 404);
  assert.match(fuera.datos.error, /ya no está en espera[\s\S]*#7 \(sin cliente, 2 producto\(s\)\)/);
});

test("el chip: solo con ventas en espera, con cuántas son", () => {
  assert.equal(textoDelChip([]), null);
  assert.equal(textoDelChip(undefined), null);
  assert.equal(textoDelChip([{ id: 1 }]), "En espera · 1");
  assert.equal(textoDelChip([{ id: 1 }, { id: 2 }]), "En espera · 2");
});

test("retomar con productos en el carrito pregunta antes de reemplazarlo; con el carrito vacío, no", () => {
  assert.equal(hayQuePreguntarAntesDeRetomar([]), false);
  assert.equal(hayQuePreguntarAntesDeRetomar([{ productoBaseId: 1 }]), true);
});

// Lo que la página hace con esas dos decisiones. Sin comentarios: un candado
// que busca texto encuentra la prosa (CLAUDE.md, regla 5).
const pagina = readFileSync(new URL("../../app/modulos/pos-ventas/page.jsx", import.meta.url), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

test("la página pone el chip en la fila del título (celular) y en la barra (computadora), lo refresca al cerrar, retomar y descartar, y retomar pregunta", () => {
  // Las ventas salen del hook que consulta cada 30 s; el chip del celular va al
  // shell. El que queda en la barra solo se ve desde md: en el teléfono esa
  // barra lo tapa (2026-12-04).
  assert.match(pagina, /const \{ ventas: ventasEnEspera, consultar: cargarVentasEnEspera \} = useVentasEnEspera\(localActual\);/);
  assert.match(pagina, /useChipVentasEnEsperaEnElTitulo\(ventasEnEspera, abrirVentasEnEspera\);/);
  const barra = pagina.slice(pagina.indexOf("{localNombre || \"Sin local\"}"), pagina.indexOf("<StatsDelDia"));
  assert.match(barra, /<ChipVentasEnEspera ventas=\{ventasEnEspera\} onAbrir=\{abrirVentasEnEspera\} className="hidden md:inline-flex" \/>/);
  // Cerrar la hoja vuelve a consultar.
  const cerrar = pagina.slice(pagina.indexOf("const cerrarVentasEnEspera"), pagina.indexOf("useChipVentasEnEsperaEnElTitulo("));
  assert.match(cerrar, /setMostrarEnEspera\(false\);\s*cargarVentasEnEspera\(\);/);
  assert.match(pagina, /onCerrar=\{cerrarVentasEnEspera\}/);
  // Retomar y descartar, también, pase lo que pase (en el finally).
  for (const [desde, hasta] of [
    ["const retomarVentaEnEspera", "const handleRetomarVentaEnEspera"],
    ["const descartarVentaEnEspera", "const handleDescartarVentaEnEspera"],
  ]) {
    assert.ok(pagina.indexOf(hasta) > pagina.indexOf(desde), `${desde} → ${hasta}`);
    const cuerpo = pagina.slice(pagina.indexOf(desde), pagina.indexOf(hasta, pagina.indexOf(desde)));
    assert.match(cuerpo, /finally \{[\s\S]*cargarVentasEnEspera\(\);[\s\S]*\}, \[localActual, cargarVentasEnEspera\]\);/, desde);
  }
  const handler = pagina.slice(pagina.indexOf("const handleRetomarVentaEnEspera"), pagina.indexOf("const handleDescartarVentaEnEspera"));
  assert.match(handler, /if \(!hayQuePreguntarAntesDeRetomar\(state\.carrito\)\) \{\s*retomarVentaEnEspera\(venta\);\s*return;/);
  assert.match(handler, /modal: "modalConfirmacion"[\s\S]*mensaje: PREGUNTA_REEMPLAZAR_CARRITO/);
  // El carrito se REEMPLAZA (RESTORE_CART), nunca se le agregan los renglones.
  const retomar = pagina.slice(pagina.indexOf("const retomarVentaEnEspera"), pagina.indexOf("const handleRetomarVentaEnEspera"));
  assert.match(retomar, /type: ActionTypes\.RESTORE_CART,\s*payload: \{ carrito: carritoDeLaVentaEnEspera\(data\.renglones\)/);
  assert.doesNotMatch(retomar, /ADD_ITEM/);
});

test("descartar pregunta con la confirmación del POS y manda la versión que la hoja muestra (2026-12-05)", () => {
  // Lo que el botón llama: abre la confirmación, no borra.
  const pregunta = pagina.slice(pagina.indexOf("const handleDescartarVentaEnEspera"), pagina.indexOf("const reimprimirUltimoTicket"));
  assert.match(pregunta, /modal: "modalConfirmacion"[\s\S]*mensaje: PREGUNTA_DESCARTAR_VENTA_EN_ESPERA/);
  assert.match(pregunta, /onConfirmar: \(\) => \{\s*cerrar\(\);\s*descartarVentaEnEspera\(venta\);/);
  assert.doesNotMatch(pregunta, /fetch\(/, "el botón no borra sin preguntar");
  // Y el borrado se llama UNA vez, desde el Confirmar: ningún atajo antes.
  assert.equal(pregunta.match(/descartarVentaEnEspera\(/g)?.length, 1, "el botón no borra sin preguntar");
  assert.match(pagina, /onDescartar=\{handleDescartarVentaEnEspera\}/);
  // El borrado lleva la versión de la venta que se ve.
  const borra = pagina.slice(pagina.indexOf("const descartarVentaEnEspera"), pagina.indexOf("const handleDescartarVentaEnEspera"));
  assert.match(borra, /fetch\(`\/api\/pos-ventas\/en-espera\/\$\{venta\.id\}\?localId=\$\{localActual\}&version=\$\{venta\.version\}`/);
  // Y la pregunta es la constante, no un texto en la pantalla.
  assert.match(PREGUNTA_DESCARTAR_VENTA_EN_ESPERA, /^¿Descartar esta venta en espera\?/);
});

test("el servidor descarta solo con la versión que se leyó; si cambió, 409 y no borra", () => {
  const ruta = readFileSync("app/api/pos-ventas/en-espera/[id]/route.js", "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
  const del = ruta.slice(ruta.indexOf("export async function DELETE"), ruta.indexOf("export async function PATCH"));
  assert.match(del, /if \(!Number\.isInteger\(version\) \|\| version <= 0\) return rechazo\(400/);
  assert.match(del, /deleteMany\(\{ where: \{ id: ventaId, localId: ctx\.localId, version \} \}\)/);
  assert.match(del, /if \(sigue\) return rechazo\(409, ERROR_EDITADA_AL_RETOMAR\)/);
});

test("el chat: un código exacto o un único resultado es claro; varios vuelven con candidatos y la IA no elige", () => {
  const a = item(1, { nombre: "Alfajor negro" });
  const b = item(2, { nombre: "Alfajor blanco", codigoBarra: "7790002" });
  assert.equal(productoDelPos({ texto: "alfajor negro" }, [a]).producto, a);
  assert.equal(productoDelPos({ texto: "7790002" }, [a, b]).producto, b);
  const varios = productoDelPos({ texto: "alfajor" }, [a, b]);
  assert.equal(varios.producto, undefined);
  assert.deepEqual(varios.candidatos.map((c) => c.productoId), [1, 2]);
  assert.equal(varios.candidatos[0].seCuentaDeA, "1 UNIDAD");
  const ninguno = productoDelPos({ texto: "nada" }, []);
  assert.deepEqual([ninguno.producto, ninguno.candidatos], [undefined, []]);
  // Con el productoId que eligió el usuario: ese, si está entre los resultados.
  assert.equal(productoDelPos({ texto: "alfajor", productoId: 2 }, [a, b]).producto, b);
  assert.ok(productoDelPos({ texto: "alfajor", productoId: 9 }, [a, b]).pendiente);
});

test("el chat: el cliente exacto (documento, teléfono, email o nombre) o el único; varios vuelven con candidatos", () => {
  const juan = { id: 1, nombre: "Pérez Juan", documento: "20111", telefono: null, email: null };
  const ana = { id: 2, nombre: "Pérez Ana", documento: "27222", telefono: "351555", email: "ana@x" };
  assert.equal(clienteDelTexto("pérez", [juan]).cliente, juan);
  assert.equal(clienteDelTexto("27222", [juan, ana]).cliente, ana);
  assert.equal(clienteDelTexto("PÉREZ ANA", [juan, ana]).cliente, ana);
  const varios = clienteDelTexto("Pérez", [juan, ana]);
  assert.equal(varios.cliente, undefined);
  assert.deepEqual(varios.candidatos.map((c) => c.clienteId), [1, 2]);
  assert.deepEqual(clienteDelTexto("nadie", []).candidatos, []);
});
