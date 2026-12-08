// La línea de tiempo de un producto (`lineaDeTiempo.js`) y lo que el chat
// recibe (`lib/mcp/historialDelChat.js`), sin base. Las filas del libro tienen
// la forma EXACTA de la consulta de `historialDelProductoServer.js`: decimales
// en texto, `dia` en AAAA-MM-DD, `instante` como Date. La prueba contra la base
// es `scripts/pruebas-db/mcpHistorialProducto.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  CATEGORIA,
  TIPO,
  armarLineaDeTiempo,
  claveDelMovimiento,
  cuadreConAbsorbidos,
  cuadreDelStock,
  marcarAbsorbido,
  deltaDelMovimiento,
  filtrar,
  ordenar,
  paginar,
  textoDelCuadre,
  totales,
  unirEventos,
} from "./lineaDeTiempo.js";
import { asignarDocumentos, mencionaAlProducto, unificacionesDelProducto } from "./historialDelProductoServer.js";
import { historialParaElChat, productoDeLaBusqueda } from "../../mcp/historialDelChat.js";

const DEP = 1;
const LOCAL = 2;
let nId = 0;
/** Una fila del libro como la devuelve la consulta del servidor. */
const mov = ({ localId = DEP, pl = 10, tipo = "CAMBIO", antes, despues, tAntes = "0.000", tDespues = "0.000", origen, ref = null, dia = "2026-12-01", clave } = {}) => ({
  id: (nId += 1),
  stockLocalId: 100 + pl,
  localId,
  productoLocalId: pl,
  tipo,
  cantidadAnterior: antes == null ? null : String(antes),
  cantidadPosterior: despues == null ? null : String(despues),
  enTransitoAnterior: tipo === "ESTADO_INICIAL" || tipo === "ALTA" ? null : tAntes,
  enTransitoPosterior: tDespues,
  instante: new Date(`${dia}T15:00:00.000Z`),
  dia,
  origen,
  origenRef: ref,
  ...(clave ? { clave } : {}),
});
const evento = (clave, tipo, extra = {}) => ({ clave, tipo, instante: "2026-12-01T15:00:00.000Z", dia: "2026-12-01", localId: DEP, ubicacion: "Depósito", descripcion: clave, datos: {}, ...extra });
const UBIC = new Map([[DEP, "Depósito"], [LOCAL, "Local"]]);

test("cada origen del libro cae en el evento de su documento", () => {
  assert.equal(claveDelMovimiento(mov({ origen: "VENTA", ref: "9", localId: LOCAL, dia: "2026-12-03" })), "ventas:2:2026-12-03");
  assert.equal(claveDelMovimiento(mov({ origen: "CORRECCION_VENTA", ref: "4", localId: LOCAL, dia: "2026-12-03" })), "ventas:2:2026-12-03");
  assert.equal(claveDelMovimiento(mov({ origen: "ANULACION_VENTA", ref: "5", localId: LOCAL, dia: "2026-12-04" })), "ventas_anuladas:2:2026-12-04");
  assert.equal(claveDelMovimiento(mov({ origen: "COMPRA_PROVEEDOR", ref: "7" })), "recepcion:7");
  assert.equal(claveDelMovimiento(mov({ origen: "ANULACION_RECEPCION", ref: "7" })), "recepcion_anulada:7");
  assert.equal(claveDelMovimiento(mov({ origen: "TRANSFERENCIA_ENVIO", ref: "3" })), "transferencia_enviada:3");
  assert.equal(claveDelMovimiento(mov({ origen: "TRANSFERENCIA_RECEPCION", ref: "3" })), "transferencia_recibida:3");
  assert.equal(claveDelMovimiento(mov({ origen: "TRANSFERENCIA_CANCELACION", ref: "3" })), "transferencia_cancelada:3");
  assert.equal(claveDelMovimiento(mov({ origen: "AJUSTE_MANUAL", ref: "44" })), "ajuste:44");
  assert.equal(claveDelMovimiento(mov({ origen: "ALTA_PRODUCTO" })), "ficha_creada");
  assert.equal(claveDelMovimiento(mov({ origen: "AJUSTE_POR_CONTROL", ref: "1" })), null, "un conteo se reconoce por su AuditoriaStock, en el servidor");
  assert.equal(claveDelMovimiento(mov({ origen: "AJUSTE_POR_CONTROL", ref: "1", clave: "ajuste:12" })), "ajuste:12");
  assert.equal(claveDelMovimiento(mov({ origen: "SIN_ORIGEN" })), null);
});

test("el delta: posterior menos anterior, la inexistencia en cero y el estado inicial entero", () => {
  assert.deepEqual(deltaDelMovimiento(mov({ antes: "10.000", despues: "7.500", origen: "VENTA" })), { cantidad: -2500, enTransito: 0 });
  assert.deepEqual(deltaDelMovimiento(mov({ tipo: "ALTA", antes: null, despues: "0.000", origen: "ALTA_PRODUCTO" })), { cantidad: 0, enTransito: 0 });
  assert.deepEqual(deltaDelMovimiento(mov({ tipo: "ESTADO_INICIAL", antes: null, despues: "40.000", origen: "ACTIVACION_DEL_LIBRO" })), { cantidad: 40000, enTransito: 0 });
  assert.deepEqual(deltaDelMovimiento({ ...mov({ antes: "5.000", despues: "0.000", origen: "TRANSFERENCIA_ENVIO" }), enTransitoAnterior: "0.000", enTransitoPosterior: "5.000" }), { cantidad: -5000, enTransito: 5000 });
});

test("cada fila del libro cae en UN evento: la del documento, o una propia si no se reconoce", () => {
  const movs = [
    mov({ tipo: "ALTA", antes: null, despues: "0.000", origen: "ALTA_PRODUCTO" }),
    mov({ antes: "0.000", despues: "24.000", origen: "COMPRA_PROVEEDOR", ref: "7" }),
    mov({ antes: "24.000", despues: "14.000", origen: "TRANSFERENCIA_ENVIO", ref: "3", tDespues: "10.000" }),
    mov({ antes: "14.000", despues: "13.000", origen: "SIN_ORIGEN" }),
    mov({ antes: "13.000", despues: "12.000", origen: "COMPRA_PROVEEDOR", ref: "99" }),
  ];
  const linea = armarLineaDeTiempo({
    eventos: [evento("ficha_creada", TIPO.FICHA_CREADA, { localId: null }), evento("recepcion:7", TIPO.RECEPCION), evento("transferencia_enviada:3", TIPO.TRANSFERENCIA_ENVIADA)],
    movimientos: movs,
    ubicaciones: UBIC,
  });
  const de = (k) => linea.find((e) => e.clave === k);
  assert.deepEqual(de("recepcion:7").stock, [{ localId: DEP, ubicacion: "Depósito", unidades: 24, enTransito: 0, movimientos: 1 }]);
  assert.deepEqual(de("transferencia_enviada:3").stock, [{ localId: DEP, ubicacion: "Depósito", unidades: -10, enTransito: 10, movimientos: 1 }]);
  assert.equal(de("ficha_creada").stock[0].unidades, 0);
  const sueltas = linea.filter((e) => e.tipo === TIPO.MOVIMIENTO_STOCK);
  assert.deepEqual(sueltas.map((e) => [e.datos.origen, e.stock[0].unidades]), [["SIN_ORIGEN", -1], ["COMPRA_PROVEEDOR", -1]], "la recepción #99 no apareció: queda sola, con su origen");
  const total = linea.flatMap((e) => e.stock).reduce((a, s) => a + s.movimientos, 0);
  assert.equal(total, movs.length, "ninguna fila se pierde ni se cuenta dos veces");
});

test("el cuadre cierra cuando la suma da el stock, y si no, dice la diferencia", () => {
  const movs = [
    mov({ tipo: "ESTADO_INICIAL", antes: null, despues: "30.000", origen: "ACTIVACION_DEL_LIBRO" }),
    mov({ antes: "30.000", despues: "25.000", origen: "VENTA", ref: "1" }),
    mov({ antes: "25.000", despues: "27.250", origen: "AJUSTE_MANUAL", ref: "8" }),
  ];
  const linea = armarLineaDeTiempo({ eventos: [], movimientos: movs, ubicaciones: UBIC });
  const bien = cuadreDelStock({ localId: DEP, eventos: linea, movimientos: movs, stock: { cantidad: "27.250", enTransito: "0.000" } });
  assert.deepEqual([bien.cierra, bien.sumaDeMovimientos, bien.stockActual, bien.diferencia, bien.cortesEnElLibro.length], [true, 27.25, 27.25, 0, 0]);
  assert.match(textoDelCuadre(bien, "Depósito"), /cierra con el stock actual \(27\.25\)/);

  const mal = cuadreDelStock({ localId: DEP, eventos: linea, movimientos: movs, stock: { cantidad: "31.250", enTransito: "0.000" } });
  assert.deepEqual([mal.cierra, mal.diferencia], [false, 4]);
  assert.match(textoDelCuadre(mal, "Depósito"), /NO CIERRA .* diferencia de 4 unidades/);

  const transito = cuadreDelStock({ localId: DEP, eventos: linea, movimientos: movs, stock: { cantidad: "27.250", enTransito: "2.000" } });
  assert.deepEqual([transito.cierra, transito.diferenciaEnTransito], [false, 2]);

  const sinFila = cuadreDelStock({ localId: DEP, eventos: [], movimientos: [], stock: null });
  assert.deepEqual([sinFila.cierra, sinFila.stockActual], [true, 0]);
});

test("una cadena cortada en el libro se informa aunque la suma coincida por casualidad", () => {
  const movs = [
    mov({ tipo: "ALTA", antes: null, despues: "10.000", origen: "ALTA_PRODUCTO" }),
    mov({ antes: "12.000", despues: "10.000", origen: "VENTA", ref: "1" }), // empieza en 12 y no en 10
  ];
  const linea = armarLineaDeTiempo({ eventos: [], movimientos: movs, ubicaciones: UBIC });
  const c = cuadreDelStock({ localId: DEP, eventos: linea, movimientos: movs, stock: { cantidad: "8.000", enTransito: "0.000" } });
  assert.equal(c.cortesEnElLibro.length, 1);
  assert.deepEqual(c.cortesEnElLibro[0], { movimientoId: movs[1].id, esperaba: 10, empieza: 12 });
  assert.match(textoDelCuadre(c), /la cadena del libro se corta/);
  // Un producto recreado (otra fila de ProductoLocal) es otra cadena: no es un corte.
  const otra = [mov({ pl: 10, tipo: "ALTA", antes: null, despues: "5.000", origen: "ALTA_PRODUCTO" }), mov({ pl: 11, tipo: "ALTA", antes: null, despues: "3.000", origen: "ALTA_PRODUCTO" }), mov({ pl: 10, antes: "5.000", despues: "4.000", origen: "VENTA", ref: "2" })];
  assert.equal(cuadreDelStock({ localId: DEP, eventos: armarLineaDeTiempo({ movimientos: otra }), movimientos: otra, stock: { cantidad: "7.000" } }).cortesEnElLibro.length, 0);
});

test("asignarDocumentos: el conteo por su AuditoriaStock y la presentación por su renglón de stock, una vez cada uno", () => {
  const m1 = mov({ antes: "10.000", despues: "7.000", origen: "AJUSTE_POR_CONTROL", ref: "5" });
  const m2 = mov({ antes: "7.000", despues: "10.000", origen: "AJUSTE_POR_CONTROL", ref: "5" });
  const m3 = mov({ antes: "48.000", despues: "50.000", origen: "CAMBIO_PRESENTACION", ref: "1" });
  const auditorias = [
    { id: 21, controlStockId: 5, productoLocalId: 10, cantidadAnterior: "10.000", cantidadNueva: "7.000" },
    { id: 22, controlStockId: 5, productoLocalId: 10, cantidadAnterior: "7.000", cantidadNueva: "10.000" },
  ];
  const presentaciones = [{ id: 300, stocks: [{ id: m3.stockLocalId, antes: "48", despues: "50" }] }];
  const r = asignarDocumentos([m1, m2, m3], { auditorias, presentaciones });
  assert.deepEqual(r.map((m) => m.clave), ["ajuste:21", "ajuste:22", "presentacion:300"]);
  const otroControl = asignarDocumentos([{ ...m1, origenRef: "6" }], { auditorias, presentaciones });
  assert.equal(otroControl[0].clave, undefined);
});

test("mencionaAlProducto: los códigos por productoBaseId o surtido, la presentación por productoId", () => {
  assert.ok(mencionaAlProducto([{ vinculo: { antes: { productoBaseId: 4 }, despues: { productoBaseId: 9 } } }], 4));
  assert.ok(mencionaAlProducto([{ vinculo: { antes: { candidatos: [1, 4] }, despues: { candidatos: [1] } } }], 4));
  assert.ok(mencionaAlProducto([{ presentacion: { productoId: 4, motivo: "correccion" } }], 4));
  assert.ok(!mencionaAlProducto([{ presentacion: { productoId: 5, motivo: "correccion" } }], 4));
  assert.ok(!mencionaAlProducto([{ campos: [{ label: "Producto", antes: "4", despues: null }] }], 4));
});

test("unir ubicaciones: lo general una vez y el stock de cada ubicación junto", () => {
  const dep = [{ ...evento("ficha_creada", TIPO.FICHA_CREADA), stock: [] }, { ...evento("transferencia_enviada:3", TIPO.TRANSFERENCIA_ENVIADA), stock: [{ localId: DEP, unidades: -10 }] }];
  const loc = [{ ...evento("ficha_creada", TIPO.FICHA_CREADA), stock: [] }, { ...evento("transferencia_enviada:3", TIPO.TRANSFERENCIA_ENVIADA), stock: [{ localId: LOCAL, unidades: 0 }] }];
  const u = unirEventos([dep, loc]);
  assert.equal(u.length, 2);
  assert.deepEqual(u.find((e) => e.clave === "transferencia_enviada:3").stock.map((s) => s.localId), [DEP, LOCAL]);
});

test("ordenar, filtrar, paginar y los totales del rango", () => {
  const ev = [
    { ...evento("ventas:2:2026-12-03", TIPO.VENTAS, { localId: LOCAL, dia: "2026-12-03", instante: "2026-12-03T20:00:00.000Z" }), datos: { ventas: 2, cantidad: 3, importe: 4500, anuladas: { ventas: 1, cantidad: 1, importe: 1500 } }, stock: [{ localId: LOCAL, unidades: -4 }] },
    { ...evento("ventas_anuladas:2:2026-12-04", TIPO.VENTAS_ANULADAS, { localId: LOCAL, dia: "2026-12-04", instante: "2026-12-04T10:00:00.000Z" }), stock: [{ localId: LOCAL, unidades: 1 }] },
    { ...evento("recepcion:7", TIPO.RECEPCION, { dia: "2026-12-02", instante: "2026-12-02T10:00:00.000Z" }), stock: [{ localId: DEP, unidades: 24 }] },
    { ...evento("recepcion_anulada:7", TIPO.RECEPCION_ANULADA, { dia: "2026-12-02", instante: "2026-12-02T11:00:00.000Z" }), stock: [{ localId: DEP, unidades: -24 }] },
    { ...evento("pedido:7", TIPO.PEDIDO_PROVEEDOR, { dia: "2026-12-01", instante: "2026-12-01T10:00:00.000Z" }), datos: { cantidadPedida: 2 }, stock: [] },
    { ...evento("transferencia_enviada:3", TIPO.TRANSFERENCIA_ENVIADA, { dia: "2026-12-02", instante: "2026-12-02T12:00:00.000Z" }), datos: { cantidadEnviada: 10, ubicaciones: [DEP, LOCAL] }, stock: [{ localId: DEP, unidades: -10 }] },
    { ...evento("transferencia_recibida:3", TIPO.TRANSFERENCIA_RECIBIDA, { localId: LOCAL, dia: "2026-12-02", instante: "2026-12-02T13:00:00.000Z" }), datos: { cantidadRecibida: 9, ubicaciones: [DEP, LOCAL] }, stock: [{ localId: LOCAL, unidades: 9 }, { localId: DEP, unidades: 1 }] },
    { ...evento("costo:10", TIPO.COSTO, { localId: null, dia: "2026-12-01", instante: "2026-12-01T09:00:00.000Z" }), stock: [] },
  ];
  const orden = ordenar(ev);
  assert.deepEqual(orden.map((e) => e.clave).slice(0, 2), ["ventas_anuladas:2:2026-12-04", "ventas:2:2026-12-03"]);
  assert.equal(orden.at(-1).clave, "costo:10");

  assert.deepEqual(filtrar(orden, { desde: "2026-12-02", hasta: "2026-12-02" }).map((e) => e.clave), ["transferencia_recibida:3", "transferencia_enviada:3", "recepcion_anulada:7", "recepcion:7"]);
  assert.deepEqual(filtrar(orden, { categorias: [CATEGORIA.PRECIOS] }).map((e) => e.clave), ["costo:10"]);
  const delLocal = filtrar(orden, { localId: LOCAL }).map((e) => e.clave);
  assert.ok(delLocal.includes("transferencia_enviada:3") && delLocal.includes("costo:10") && !delLocal.includes("recepcion:7"), JSON.stringify(delLocal));

  const t = totales(orden);
  assert.equal(t.eventos, 8);
  assert.deepEqual(t.ventas, { ventas: 2, cantidad: 3, importe: 4500, unidadesDeStock: 4, anuladas: { ventas: 1, cantidad: 1, importe: 1500, unidadesDevueltasAlStock: 1 } });
  assert.deepEqual(t.compras, { pedidos: 1, cantidadPedida: 2, recepciones: 1, unidadesRecibidas: 24, recepcionesAnuladas: 1, unidadesAnuladas: 24 });
  assert.deepEqual(t.transferencias, { enviadas: 1, cantidadEnviada: 10, recibidas: 1, cantidadRecibida: 9, canceladas: 0 });
  assert.equal(t.porTipo[TIPO.RECEPCION], 1);

  const p1 = paginar(orden, { pagina: 1, tamanio: 3 });
  const p3 = paginar(orden, { pagina: 3, tamanio: 3 });
  assert.deepEqual([p1.total, p1.totalPaginas, p1.eventos.length, p3.eventos.length], [8, 3, 3, 2]);
  const todas = [1, 2, 3].flatMap((p) => paginar(orden, { pagina: p, tamanio: 3 }).eventos.map((e) => e.clave));
  assert.deepEqual(todas, orden.map((e) => e.clave), "sin repetir ni saltear");
});

test("el chat: el cuadre solo sin fecha, los totales del rango y una página", () => {
  const respuesta = (localId, nombre, cuadre, eventos) => ({
    producto: { id: 4, nombre: "Yerba" },
    ubicacion: { id: localId, nombre },
    stockActual: { localId, unidades: cuadre.stockActual },
    cuadre,
    eventos,
  });
  const c = (localId, ok) => ({ localId, sumaDeMovimientos: 5, stockActual: ok ? 5 : 6, cierra: ok, diferencia: ok ? 0 : 1, sumaEnTransito: 0, enTransitoActual: 0, diferenciaEnTransito: 0, cortesEnElLibro: [] });
  const evs = [{ ...evento("ficha_creada", TIPO.FICHA_CREADA, { localId: null }), stock: [] }];
  const sinFecha = historialParaElChat([respuesta(DEP, "Depósito", c(DEP, true), evs), respuesta(LOCAL, "Local", c(LOCAL, false), evs)], {});
  assert.equal(sinFecha.cuadre.aplica, true);
  assert.equal(sinFecha.cuadre.cierra, false);
  assert.match(sinFecha.cuadre.ubicaciones[1].texto, /^Local: NO CIERRA/);
  assert.equal(sinFecha.eventos.length, 1, "la ficha, una sola vez");
  assert.equal(sinFecha.stockActual.length, 2);
  const conFecha = historialParaElChat([respuesta(DEP, "Depósito", c(DEP, true), evs)], { desde: "2026-12-01" });
  assert.equal(conFecha.cuadre.aplica, false);
});

test("el producto por texto: código exacto, nombre exacto, uno solo o los candidatos", () => {
  const items = [
    { productoBaseId: 1, nombre: "Yerba 1kg", codigoBarra: "779001" },
    { productoBaseId: 2, nombre: "Yerba 500g", codigoBarra: "779002" },
  ];
  assert.deepEqual(productoDeLaBusqueda(items, "779002"), { productoId: 2 });
  assert.deepEqual(productoDeLaBusqueda(items, "yerba 1KG"), { productoId: 1 });
  assert.deepEqual(productoDeLaBusqueda([items[0]], "yer"), { productoId: 1 });
  const amb = productoDeLaBusqueda(items, "yerba");
  assert.equal(amb.status, 409);
  assert.match(amb.error, /Yerba 1kg \(productoId 1, código 779001\); Yerba 500g \(productoId 2/);
  assert.equal(productoDeLaBusqueda([], "nada").status, 404);
});

// ── UNIFICACIÓN (2026-12-08) ───────────────────────────────────────────────

test("las filas de una unificación caen en su evento, por la referencia del libro", () => {
  assert.equal(claveDelMovimiento(mov({ origen: "UNIFICACION", ref: "unificacion:abc" })), "unificacion:unificacion:abc");
  assert.equal(claveDelMovimiento(mov({ origen: "DESHACER_UNIFICACION", ref: "unificacion:def" })), "unificacion_deshecha:unificacion:def");
  assert.equal(claveDelMovimiento(mov({ origen: "UNIFICACION" })), null);
});

test("las unificaciones de la Bitácora en que participó el producto, con el rol y si se deshizo", () => {
  // La forma de las filas: la de `cambiosParaLaBitacora` y la del deshacer en `unificacionServer.js`.
  const filas = [
    { id: 50, accion: "producto.unificar", usuarioId: 3, createdAt: new Date("2026-12-05T12:00:00Z"), cambios: [{ unificacion: { operacion: "unificacion:u1", principalId: 1, principalNombre: "P", duplicados: [{ productoId: 2, nombre: "D" }], motivo: "m" } }] },
    { id: 51, accion: "producto.unificar", usuarioId: 3, createdAt: new Date("2026-12-06T12:00:00Z"), cambios: [{ unificacion: { operacion: "unificacion:u2", principalId: 1, principalNombre: "P", duplicados: [{ productoId: 4, nombre: "E" }], motivo: null } }] },
    { id: 52, accion: "producto.unificacion.deshacer", usuarioId: 3, createdAt: new Date("2026-12-07T12:00:00Z"), cambios: [{ deshace: "unificacion:51", operacion: "unificacion:u3" }] },
    { id: 53, accion: "producto.unificar", usuarioId: 3, createdAt: new Date(), cambios: [{ unificacion: { operacion: "unificacion:u4", principalId: 7, duplicados: [{ productoId: 8 }] } }] },
  ];
  const deP = unificacionesDelProducto(filas, 1);
  assert.deepEqual(deP.map((u) => [u.operacion, u.rol, u.referencia, Boolean(u.deshecha)]), [["unificacion:50", "principal", "unificacion:u1", false], ["unificacion:51", "principal", "unificacion:u2", true]]);
  assert.equal(deP[1].deshecha.referencia, "unificacion:u3");
  assert.deepEqual(unificacionesDelProducto(filas, 2).map((u) => [u.operacion, u.rol]), [["unificacion:50", "duplicado"]]);
  assert.deepEqual(unificacionesDelProducto(filas, 9), []);
});

test("la historia del absorbido va marcada y con clave propia: no se junta con la del principal", () => {
  const principal = [evento("ventas:1:2026-12-01", TIPO.VENTAS, { stock: [{ localId: DEP, unidades: -2 }] })];
  const absorbido = marcarAbsorbido([evento("ventas:1:2026-12-01", TIPO.VENTAS, { stock: [{ localId: DEP, unidades: -3 }] })], { productoId: 2, nombre: "Dup", operacion: "unificacion:50" });
  assert.equal(absorbido[0].clave, "absorbido:2:ventas:1:2026-12-01");
  assert.deepEqual(absorbido[0].absorbidoDe, { productoId: 2, nombre: "Dup", operacion: "unificacion:50" });
  assert.match(absorbido[0].descripcion, /^\[absorbido: #2 Dup\] /);
  const unidos = unirEventos([[...principal, ...absorbido]]);
  assert.equal(unidos.length, 2);
});

test("el cuadre con absorbidos: cada uno contra su stock y todos juntos contra la suma", () => {
  // Principal: tenía 5 y recibió 7 de la unificación → 12. Duplicado: tenía 7 y salió todo → 0.
  const movsP = [mov({ pl: 10, tipo: "ALTA", antes: null, despues: "5.000", origen: "ALTA_PRODUCTO" }), mov({ pl: 10, antes: "5.000", despues: "12.000", origen: "UNIFICACION", ref: "unificacion:u1" })];
  const movsD = [mov({ pl: 20, tipo: "ALTA", antes: null, despues: "7.000", origen: "ALTA_PRODUCTO" }), mov({ pl: 20, antes: "7.000", despues: "0.000", origen: "UNIFICACION", ref: "unificacion:u1" })];
  const lineaP = armarLineaDeTiempo({ eventos: [evento("ficha_creada", TIPO.FICHA_CREADA), evento("unificacion:unificacion:u1", TIPO.UNIFICACION)], movimientos: movsP, ubicaciones: UBIC });
  const lineaD = armarLineaDeTiempo({ eventos: [evento("ficha_creada", TIPO.FICHA_CREADA), evento("unificacion:unificacion:u1", TIPO.UNIFICACION)], movimientos: movsD, ubicaciones: UBIC });
  const uni = lineaP.find((e) => e.tipo === TIPO.UNIFICACION);
  assert.deepEqual(uni.stock.map((s) => s.unidades), [7]);
  const cP = cuadreDelStock({ localId: DEP, eventos: lineaP, movimientos: movsP, stock: { cantidad: "12.000", enTransito: "0.000" } });
  const cD = cuadreDelStock({ localId: DEP, eventos: lineaD, movimientos: movsD, stock: { cantidad: "0.000", enTransito: "0.000" } });
  assert.equal(cP.cierra, true);
  assert.equal(cD.cierra, true);
  const todos = cuadreConAbsorbidos({ productoId: 1, nombre: "P", cuadre: cP }, [{ productoId: 2, nombre: "D", cuadre: cD }]);
  assert.equal(todos.cierra, true);
  assert.equal(todos.sumaDeMovimientos, 12);
  assert.equal(todos.stockActual, 12);
  assert.deepEqual(todos.productos.map((p) => [p.productoId, p.absorbido, p.cierra]), [[1, false, true], [2, true, true]]);
  // Contraprueba: si el duplicado no quedó en cero sin movimiento que lo explique, no cierra.
  const cDMal = cuadreDelStock({ localId: DEP, eventos: lineaD, movimientos: movsD, stock: { cantidad: "1.000", enTransito: "0.000" } });
  assert.equal(cuadreConAbsorbidos({ productoId: 1, cuadre: cP }, [{ productoId: 2, cuadre: cDMal }]).cierra, false);
  // Y el chat lo tiene en cuenta en el cuadre de la ubicación.
  const r = { producto: { id: 1 }, ubicacion: { nombre: "Depósito" }, stockActual: {}, cuadre: cP, eventos: lineaP, absorbidos: [{ productoId: 2, nombre: "D", operacion: "unificacion:50" }] };
  const bien = historialParaElChat([{ ...r, cuadreConAbsorbidos: todos }]);
  assert.equal(bien.cuadre.cierra, true);
  assert.deepEqual(bien.absorbidos.map((a) => a.productoId), [2]);
  const mal = historialParaElChat([{ ...r, cuadreConAbsorbidos: cuadreConAbsorbidos({ productoId: 1, cuadre: cP }, [{ productoId: 2, cuadre: cDMal }]) }]);
  assert.equal(mal.cuadre.cierra, false);
});
