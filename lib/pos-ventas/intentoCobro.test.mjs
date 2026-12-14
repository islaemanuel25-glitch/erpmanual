// UN MISMO COBRO, UN MISMO clientTxnId.
//
//   node --import ./scripts/alias-loader.mjs --test lib/pos-ventas/intentoCobro.test.mjs
//
// Antes la pantalla generaba un id nuevo en cada intento: si el servidor creaba
// la venta y la respuesta se perdía, el reintento del mismo carrito creaba una
// segunda venta. Acá se ejercen las funciones reales de
// lib/pos-ventas/intentoCobro.js en el orden en que las usa la pantalla, y abajo
// que la pantalla las use así: el id nace en un solo lugar, se conserva ante
// cualquier falla y se libera solo cuando la venta está confirmada o el carrito
// quedó vacío. Que el servidor resuelva el reintento con una sola venta lo
// ejerce scripts/pruebas-db/cobroIdempotente.mjs contra PostgreSQL.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  intentoParaCobro,
  huellaDeCobro,
  huellaDeCarrito,
  idParaGuardarOffline,
  generarClientTxnId,
  leerIntentoGuardado,
  guardarIntento,
  borrarIntento,
  claveIntento,
  VIGENCIA_INTENTO_MS,
  intentoDeEstaPestana,
  anotarConfirmado,
  leerConfirmados,
  idDePestana,
} from "@/lib/pos-ventas/intentoCobro";

const OPERADOR = 7;
const cuerpo = (cambios = {}) => ({
  localId: 1,
  clienteId: null,
  turnoId: 10,
  formaPago: "efectivo",
  totalPantalla: 2500,
  pagos: undefined,
  esFiado: false,
  descuento: 0,
  descuentoPorPuntos: 0,
  puntosCanje: 0,
  items: [{ productoBaseId: 5, nombre: "Yerba", precio: 2500, cantidad: 1 }],
  ...cambios,
});

let n = 0;
const generar = () => `id-${(n += 1)}`;
const huellas = (c, op = OPERADOR) => ({ huella: huellaDeCobro(c, op), huellaCarrito: huellaDeCarrito(c, op) });

/** Lo que hace `ejecutarCobro` con el ref, intento por intento. */
function cobrar(ref, c, op = OPERADOR) {
  ref.current = intentoParaCobro(ref.current, huellas(c, op), generar);
  return ref.current.clientTxnId;
}

test("el mismo cobro reintentado varias veces conserva EXACTAMENTE el mismo id", () => {
  const ref = { current: null };
  const primero = cobrar(ref, cuerpo());
  // Error de red, timeout, respuesta perdida, un rechazo, otro clic en Cobrar:
  // nada de eso toca el ref. El cuerpo se vuelve a armar igual.
  for (let i = 0; i < 5; i++) assert.equal(cobrar(ref, cuerpo()), primero);
  // Aunque el objeto se arme con las claves en otro orden.
  const { items, localId, ...resto } = cuerpo();
  assert.equal(cobrar(ref, { items, ...resto, localId }), primero);
});

test("confirmada la venta, el ref se libera y la venta siguiente nace con otro id", () => {
  const ref = { current: null };
  const primero = cobrar(ref, cuerpo());
  ref.current = null; // éxito o duplicado confirmado
  const segundo = cobrar(ref, cuerpo()); // el MISMO carrito, otra venta
  assert.notEqual(segundo, primero);
});

test("carrito vaciado (cancelar, nueva venta): el ref se libera y no se hereda el id", () => {
  const ref = { current: null };
  const primero = cobrar(ref, cuerpo());
  ref.current = null; // el carrito quedó vacío
  assert.notEqual(cobrar(ref, cuerpo()), primero);
});

// 2026-12-14 (tickets #1880 y #1881): el id es del CARRITO. Cambiar cómo se
// paga no hace que sea otra venta: si la primera se escribió y la respuesta se
// perdió, con un id nuevo el servidor la escribía dos veces.
test("si cambia solo cómo se paga, es el MISMO carrito: el mismo id", () => {
  const cambios = {
    "otro medio": { formaPago: "debito" },
    "pago dividido": { pagos: [{ medioCobroLocalId: 1, monto: 1000 }, { medioCobroLocalId: 2, monto: 1500 }] },
    "otro total en pantalla": { totalPantalla: 2600 },
    "otro descuento": { descuento: 100 },
  };
  for (const [nombre, cambio] of Object.entries(cambios)) {
    const ref = { current: null };
    const primero = cobrar(ref, cuerpo());
    assert.equal(cobrar(ref, cuerpo(cambio)), primero, nombre);
  }
});

test("si cambia el carrito es otra venta: otro id, nunca el de antes", () => {
  const cambios = {
    "otro cliente": { clienteId: 99 },
    "otro ítem": { items: [{ productoBaseId: 6, nombre: "Azúcar", precio: 2500, cantidad: 1 }] },
    "otra cantidad": { items: [{ productoBaseId: 5, nombre: "Yerba", precio: 2500, cantidad: 2 }] },
    "otra caja": { turnoId: 11 },
    "otro local": { localId: 2 },
  };
  for (const [nombre, cambio] of Object.entries(cambios)) {
    const ref = { current: null };
    const primero = cobrar(ref, cuerpo());
    assert.notEqual(cobrar(ref, cuerpo(cambio)), primero, nombre);
  }
  const ref = { current: null };
  const primero = cobrar(ref, cuerpo());
  assert.notEqual(cobrar(ref, cuerpo(), 8), primero, "otro operador");
});

test("volver al cobro anterior después de cambiarlo no recupera su id", () => {
  const ref = { current: null };
  const primero = cobrar(ref, cuerpo());
  cobrar(ref, cuerpo({ clienteId: 99 }));
  assert.notEqual(cobrar(ref, cuerpo()), primero, "el ref guarda solo el último intento");
});

test("guardar offline el mismo carrito de un cobro online sin resolver hereda su id", () => {
  const ref = { current: null };
  const online = cobrar(ref, cuerpo());
  // El offline no lleva total en pantalla ni pagos divididos: se compara el carrito.
  const offline = { localId: 1, turnoId: 10, clienteId: null, items: cuerpo().items };
  assert.equal(idParaGuardarOffline(ref.current, huellaDeCarrito(offline, OPERADOR), generar), online);
});

test("guardar offline otro carrito, o sin cobro online pendiente, nace con id nuevo", () => {
  const ref = { current: null };
  const online = cobrar(ref, cuerpo());
  const otro = { localId: 1, turnoId: 10, clienteId: 99, items: cuerpo().items };
  assert.notEqual(idParaGuardarOffline(ref.current, huellaDeCarrito(otro, OPERADOR), generar), online);
  assert.notEqual(idParaGuardarOffline(ref.current, huellaDeCarrito(otro, 8), generar), online);
  assert.match(idParaGuardarOffline(null, huellaDeCarrito(otro, OPERADOR), generar), /^id-/);
});

// ── El intento guardado al lado del borrador de la caja ─────────────────────
function almacenFalso() {
  const datos = new Map();
  return {
    getItem: (k) => (datos.has(k) ? datos.get(k) : null),
    setItem: (k, v) => datos.set(k, String(v)),
    removeItem: (k) => datos.delete(k),
    datos,
  };
}
const CAJA = "posVentasCarritoEnCurso_v1:1:3:7";

test("una recarga de la pantalla no pierde el id: el mismo carrito manda el mismo", () => {
  const almacen = almacenFalso();
  // Primera pestaña: cobra, guarda el intento, la respuesta nunca llega.
  const antes = intentoParaCobro(null, huellas(cuerpo()), generar);
  guardarIntento(almacen, CAJA, antes, 1_000);
  // Recarga: la memoria se perdió, el carrito vuelve del borrador.
  const ref = { current: null };
  const despues = intentoParaCobro(leerIntentoGuardado(almacen, CAJA, 2_000) ?? ref.current, huellas(cuerpo()), generar);
  assert.equal(despues.clientTxnId, antes.clientTxnId);
});

test("otra pestaña de la misma caja manda el mismo id; otra caja no lo ve", () => {
  const almacen = almacenFalso();
  const a = intentoParaCobro(null, huellas(cuerpo()), generar);
  guardarIntento(almacen, CAJA, a, 1_000);
  const b = intentoParaCobro(leerIntentoGuardado(almacen, CAJA, 1_500), huellas(cuerpo({ formaPago: "debito" })), generar);
  assert.equal(b.clientTxnId, a.clientTxnId);
  assert.equal(leerIntentoGuardado(almacen, "posVentasCarritoEnCurso_v1:1:3:8", 1_500), null);
});

test("confirmada la venta se borra; vencido o ilegible no se usa", () => {
  const almacen = almacenFalso();
  const a = intentoParaCobro(null, huellas(cuerpo()), generar);
  guardarIntento(almacen, CAJA, a, 1_000);
  assert.equal(leerIntentoGuardado(almacen, CAJA, 1_000 + VIGENCIA_INTENTO_MS + 1), null, "vencido");
  borrarIntento(almacen, CAJA);
  assert.equal(leerIntentoGuardado(almacen, CAJA, 1_000), null, "borrado");
  almacen.setItem(claveIntento(CAJA), "{no es json");
  assert.equal(leerIntentoGuardado(almacen, CAJA, 1_000), null, "ilegible");
  // Sin almacenamiento disponible no lanza.
  assert.doesNotThrow(() => guardarIntento({ setItem() { throw new Error("lleno"); } }, CAJA, a));
});

// La pestaña que quedó vieja: A cobró y la B sigue mostrando el mismo carrito.
function pestanaDe(almacen, pestana) {
  const p = { ref: null };
  p.cobrar = (c, ahora = 1_000) => {
    const h = huellas(c);
    const base = intentoDeEstaPestana({ storage: almacen, claveCaja: CAJA, pestana, memoria: p.ref, huellaCarrito: h.huellaCarrito, ahora });
    p.ref = intentoParaCobro(base, h, generar);
    guardarIntento(almacen, CAJA, p.ref, ahora);
    return p.ref.clientTxnId;
  };
  p.confirmar = (ahora = 1_000) => {
    anotarConfirmado(almacen, CAJA, p.ref, pestana, ahora);
    p.ref = null;
  };
  return p;
}

test("A cobró: la B con el mismo carrito manda el MISMO id y recibe la venta que ya estaba", () => {
  const almacen = almacenFalso();
  const a = pestanaDe(almacen, "A");
  const b = pestanaDe(almacen, "B");
  const id = a.cobrar(cuerpo());
  a.confirmar();
  assert.equal(b.cobrar(cuerpo({ formaPago: "debito" })), id);
});

test("A cobró: la venta siguiente de A con el mismo carrito es OTRA venta", () => {
  const almacen = almacenFalso();
  const a = pestanaDe(almacen, "A");
  const id = a.cobrar(cuerpo());
  a.confirmar();
  assert.notEqual(a.cobrar(cuerpo()), id, "el cliente siguiente que lleva lo mismo");
});

test("A cobró y después cobró otro carrito: la B vieja igual encuentra el primero", () => {
  const almacen = almacenFalso();
  const a = pestanaDe(almacen, "A");
  const b = pestanaDe(almacen, "B");
  const primero = a.cobrar(cuerpo());
  a.confirmar();
  a.cobrar(cuerpo({ clienteId: 99 }));
  assert.equal(b.cobrar(cuerpo()), primero);
});

test("la B que recibió 'ya registrada' no se adueña: A y B venden lo mismo al cliente siguiente", () => {
  const almacen = almacenFalso();
  const a = pestanaDe(almacen, "A");
  const b = pestanaDe(almacen, "B");
  const id = a.cobrar(cuerpo());
  a.confirmar();
  assert.equal(b.cobrar(cuerpo()), id);
  b.confirmar(); // el servidor le contestó la venta de A
  // Se mide de a una pestaña: la venta nueva de una queda en curso, y otra
  // pestaña con el mismo carrito tomaría ESE id, que es lo correcto.
  const copia = () => {
    const otro = almacenFalso();
    for (const [k, v] of almacen.datos) otro.setItem(k, v);
    return otro;
  };
  assert.notEqual(pestanaDe(copia(), "A").cobrar(cuerpo()), id, "A");
  assert.notEqual(pestanaDe(copia(), "B").cobrar(cuerpo()), id, "B");
  assert.equal(pestanaDe(copia(), "C").cobrar(cuerpo()), id, "una tercera pestaña vieja todavía la encuentra");
});

test("lo anotado vence, no crece sin tope y la pestaña sale de sessionStorage", () => {
  const almacen = almacenFalso();
  const a = pestanaDe(almacen, "A");
  const b = pestanaDe(almacen, "B");
  const id = a.cobrar(cuerpo());
  a.confirmar(1_000);
  assert.notEqual(b.cobrar(cuerpo(), 1_000 + VIGENCIA_INTENTO_MS + 1), id, "vencido");
  for (let i = 0; i < 30; i++) anotarConfirmado(almacen, CAJA, { clientTxnId: `x${i}`, huellaCarrito: `h${i}` }, "A", 2_000);
  assert.ok(leerConfirmados(almacen, CAJA, 2_000).length <= 20);
  const sesion = almacenFalso();
  const p1 = idDePestana(sesion, generar);
  assert.equal(idDePestana(sesion, generar), p1, "la recarga es la misma pestaña");
  assert.notEqual(idDePestana(almacenFalso(), generar), p1, "otra pestaña es otra");
});

test("generarClientTxnId da ids distintos", () => {
  const ids = new Set(Array.from({ length: 200 }, () => generarClientTxnId()));
  assert.equal(ids.size, 200);
});

// ── La pantalla, leída SIN comentarios ──────────────────────────────────────
const pantalla = readFileSync("app/modulos/pos-ventas/page.jsx", "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

function igualUnaVez(texto, patron) {
  assert.equal(texto.split(patron).length - 1, 1, `"${patron}" aparece una sola vez`);
}

function cuerpoDe(nombre) {
  const inicio = pantalla.indexOf(`const ${nombre} = `);
  assert.ok(inicio >= 0, `no está ${nombre}`);
  const fin = pantalla.indexOf("\n  const ", inicio + 1);
  return pantalla.slice(inicio, fin < 0 ? undefined : fin);
}

test("la pantalla no genera ids sueltos: nacen en intentoCobro", () => {
  assert.doesNotMatch(pantalla, /crypto\.randomUUID/);
});

test("ejecutarCobro: el id sale del intento y viaja en el pedido", () => {
  const cuerpo = cuerpoDe("ejecutarCobro");
  assert.match(cuerpo, /const huellaCarrito = huellaDeCarrito\(cuerpoCobro, operadorActivoId\);/);
  assert.match(cuerpo, /intentoParaCobro\(intentoDeLaCaja\(huellaCarrito\), \{/);
  assert.match(cuerpo, /huella: huellaDeCobro\(cuerpoCobro, operadorActivoId\)/);
  assert.match(cuerpo, /intentoCobroRef\.current = intento;/);
  assert.match(cuerpo, /body: JSON\.stringify\(\{ clientTxnId, \.\.\.cuerpoCobro \}\)/);
  // Guardado al lado del borrador ANTES de mandar el pedido: una recarga en el
  // medio lo encuentra.
  const guarda = cuerpo.indexOf("guardarIntento(localStorage, cajaCarrito.clave, intento)");
  assert.ok(guarda > 0 && guarda < cuerpo.indexOf('fetch("/api/pos-ventas/crear"'), "se guarda antes del pedido");
});

test("intentoDeLaCaja: decide intentoDeEstaPestana, con la pestaña de sessionStorage y la memoria", () => {
  const cuerpo = cuerpoDe("intentoDeLaCaja");
  assert.match(cuerpo, /intentoDeEstaPestana\(\{/);
  assert.match(cuerpo, /storage: localStorage,/);
  assert.match(cuerpo, /pestana: idDePestana\(sessionStorage\),/);
  assert.match(cuerpo, /memoria: intentoCobroRef\.current,/);
  assert.match(cuerpo, /huellaCarrito,/);
});

test("cobroConfirmado: suelta la memoria y anota el cobro con esta pestaña", () => {
  const cuerpo = cuerpoDe("cobroConfirmado");
  assert.match(cuerpo, /intentoCobroRef\.current = null;/);
  assert.match(cuerpo, /anotarConfirmado\(localStorage, cajaCarrito\.clave, \{ clientTxnId, huellaCarrito \}, idDePestana\(sessionStorage\)\)/);
  assert.doesNotMatch(pantalla, /borrarIntento\(/, "borrar sin anotar deja ciega a la otra pestaña");
});

test("ejecutarCobro: un segundo toque con el primero en camino no sale", () => {
  const cuerpo = cuerpoDe("ejecutarCobro");
  const chequeo = cuerpo.indexOf("if (cobroEnCursoRef.current) return;");
  const toma = cuerpo.indexOf("cobroEnCursoRef.current = true;");
  const pedidoHttp = cuerpo.indexOf('await fetch("/api/pos-ventas/crear"');
  assert.ok(chequeo > 0 && toma > chequeo && toma < pedidoHttp, "se chequea y se toma antes del primer await");
  assert.equal(cuerpo.slice(0, pedidoHttp).includes("await "), false, "ningún await antes del pedido");
  const suelta = cuerpo.lastIndexOf("cobroEnCursoRef.current = false;");
  assert.ok(suelta > cuerpo.lastIndexOf("} finally {"), "se suelta en el finally");
});

test("ejecutarCobro: el id se libera SOLO con la venta confirmada", () => {
  const cuerpo = cuerpoDe("ejecutarCobro");
  assert.equal(cuerpo.includes("intentoCobroRef.current = null"), false, "se libera solo por cobroConfirmado");
  igualUnaVez(cuerpo, "cobroConfirmado(clientTxnId, huellaCarrito)");
  const exito = cuerpo.indexOf("if (data.ok) {");
  const libera = cuerpo.indexOf("cobroConfirmado(clientTxnId, huellaCarrito)");
  const siguienteRama = cuerpo.indexOf('} else if (data.code === "TOTAL_DESACTUALIZADO")');
  assert.ok(exito > 0 && libera > exito && libera < siguienteRama, "la liberación está en la rama de éxito");
  // Ni el catch de red ni los rechazos lo liberan. Es el ÚLTIMO catch: el primero
  // es el de la copia del ticket, dentro de la rama de éxito.
  const captura = cuerpo.slice(cuerpo.lastIndexOf("} catch (err) {"));
  assert.match(captura, /console\.error\("Error cobrando:"/);
  assert.doesNotMatch(captura, /intentoCobroRef\.current = /);
  assert.match(captura, /ERROR_CONEXION_AL_COBRAR/);
});

test("el carrito vacío libera el id; el cobro guardado offline también", () => {
  assert.match(pantalla, /if \(state\.carrito\.length === 0\) intentoCobroRef\.current = null;/);
  const offline = cuerpoDe("guardarVentaPendiente");
  assert.match(offline, /const clientVentaId = idParaGuardarOffline\(intentoDeLaCaja\(huellaCarritoOffline\), huellaCarritoOffline\);/);
  const libera = offline.indexOf("cobroConfirmado(clientVentaId, huellaCarritoOffline)");
  assert.ok(libera > offline.indexOf("if (!encolada.ok)"), "se libera recién con la venta en la cola");
  // En toda la pantalla, solo el carrito vacío y cobroConfirmado sueltan el id.
  assert.equal(pantalla.split("intentoCobroRef.current = null").length - 1, 2);
});
