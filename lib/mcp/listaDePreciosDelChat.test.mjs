// QUÉ VE EL CHAT DE CADA FILA DE UNA LISTA DE PROVEEDOR, Y QUÉ PUEDE APROBAR.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/listaDePreciosDelChat.test.mjs
//
// ── DE DÓNDE SALEN LOS FIXTURES ─────────────────────────────────────────────
//
// Las filas son las que devolvió `GET /api/proveedores/listas/[id]` contra
// erpazul_al el 2026-12-05, sobre la lista que siembra
// scripts/mcp/probarMcpContraBase.mjs —borrado el 2026-12-10— (sin la clave `productoBase`, que la
// herramienta no lee). Copiadas, no escritas a mano: una lista para actualizar
// por terminación, una fuera de la variación normal —que el motor guarda como
// FACTOR_DUDOSO con FUERA_DE_RANGO y sin costo propuesto—, una sin cambios y una
// no macheada. Las variaciones (aplicada, excluida, una baja) cambian un solo
// campo de una fila real, el que cambia la ruta en esos casos.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ESTADO_EN_EL_CHAT,
  costoDeLaLista,
  filaParaElChat,
  resumenDeLaLista,
  aprobablesDe,
  elegirAprobados,
  resolucionesDeLaLista,
} from "./listaDePreciosDelChat.js";

const IMPORTACION = { id: 2, estado: "CONCILIADA", recargoPct: 0, umbralVariacionPct: 10, modoPrecioVenta: "NO_TOCAR", aumentoEsperadoMinPct: 0, aumentoEsperadoMaxPct: 10, localOperativoId: 1349 };

const POR_TERMINACION = {"id":12,"importacionId":2,"filaExcel":3,"hojaNombre":"Página 1","codigoCrudo":"1999","codigoNormalizado":"1999","codigoBarraProveedor":null,"descripcionProveedor":"OSITOS MOGUL","categoriaCruda":null,"unidadProveedor":"","unidadesPorBulto":null,"precioConIva":1020,"precioSinIva":null,"productoBaseId":2492,"tipoCoincidencia":"SUFIJO_4","sufijoDigitos":4,"sugerenciaProductoBaseId":null,"sugerenciaCodigoBarra":null,"costoAnterior":1000,"recargoPct":0,"montoRecargo":0,"precioConRecargo":1020,"factorErp":null,"costoUnitarioCalculado":1020,"costoMaestroPropuesto":1020,"diferencia":20,"diferenciaPct":2,"variacionAlta":false,"estado":"LISTO_PARA_ACTUALIZAR","motivo":null,"seleccionable":true,"seleccionada":true,"aplicada":false,"costoAplicado":null,"resultadoAplicacion":null,"motivoAplicacion":null,"costoPrevioAplicacion":null,"ventaAnterior":null,"ventaNueva":null,"excluidaManual":false,"multiplicadorConfirmado":null,"cantidadPresentacion":null,"confirmadoEn":null,"aumentoEsperadoMinPct":null,"aumentoEsperadoMaxPct":null,"textoMotivoAplicacion":null,"erp":{"id":2492,"nombre":"Caramelo ositos lista b078c8","codigosProveedor":["1001999"],"codigoBarra":null,"codigoBarraSecundario":null,"codigoBarraPropio":null,"actualizadoEn":"2026-12-05T10:44:47.157Z","presentacion":"unidad","unidadMedida":"unidad","factorPack":null,"modoCompraProveedor":"BULTO","costoActual":1000,"ventaActual":1300,"margen":30,"redondeo100":true,"esCombo":false},"costoNuevo":1020,"ventaNuevaProyectada":1400,"ventaSeRecalcula":true,"alertas":[],"tieneAlerta":false,"candidatos":null,"candidatosSufijoDigitos":null};

const FUERA_DE_RANGO = {"id":16,"importacionId":2,"filaExcel":7,"hojaNombre":"Página 1","codigoCrudo":"F100","codigoNormalizado":"F100","codigoBarraProveedor":null,"descripcionProveedor":"FIDEO MOÑO 500","categoriaCruda":null,"unidadProveedor":"","unidadesPorBulto":null,"precioConIva":1300,"precioSinIva":null,"productoBaseId":2497,"tipoCoincidencia":"CODIGO_INTERNO","sufijoDigitos":null,"sugerenciaProductoBaseId":null,"sugerenciaCodigoBarra":null,"costoAnterior":1000,"recargoPct":0,"montoRecargo":0,"precioConRecargo":1300,"factorErp":null,"costoUnitarioCalculado":1300,"costoMaestroPropuesto":null,"diferencia":300,"diferenciaPct":30,"variacionAlta":true,"estado":"FACTOR_DUDOSO","motivo":"FUERA_DE_RANGO","seleccionable":false,"seleccionada":false,"aplicada":false,"costoAplicado":null,"resultadoAplicacion":null,"motivoAplicacion":null,"costoPrevioAplicacion":null,"ventaAnterior":null,"ventaNueva":null,"excluidaManual":false,"multiplicadorConfirmado":null,"cantidadPresentacion":null,"confirmadoEn":null,"aumentoEsperadoMinPct":null,"aumentoEsperadoMaxPct":null,"textoMotivoAplicacion":null,"erp":{"id":2497,"nombre":"Fideo moño lista b078c8","codigosProveedor":["F100"],"codigoBarra":null,"codigoBarraSecundario":null,"codigoBarraPropio":null,"actualizadoEn":"2026-12-05T10:44:47.176Z","presentacion":"unidad","unidadMedida":"unidad","factorPack":null,"modoCompraProveedor":"BULTO","costoActual":1000,"ventaActual":1300,"margen":30,"redondeo100":true,"esCombo":false},"costoNuevo":null,"ventaNuevaProyectada":1300,"ventaSeRecalcula":false,"alertas":[{"tipo":"VARIACION_ALTA","texto":"La variación de costo supera el umbral del proveedor.","detalle":"+30.0 %"}],"tieneAlerta":true,"candidatos":null,"candidatosSufijoDigitos":null};

const SIN_CAMBIOS = {"id":17,"importacionId":2,"filaExcel":8,"hojaNombre":"Página 1","codigoCrudo":"G100","codigoNormalizado":"G100","codigoBarraProveedor":null,"descripcionProveedor":"GALLETA AGUA","categoriaCruda":null,"unidadProveedor":"","unidadesPorBulto":null,"precioConIva":1000,"precioSinIva":null,"productoBaseId":2498,"tipoCoincidencia":"CODIGO_INTERNO","sufijoDigitos":null,"sugerenciaProductoBaseId":null,"sugerenciaCodigoBarra":null,"costoAnterior":1000,"recargoPct":0,"montoRecargo":0,"precioConRecargo":1000,"factorErp":null,"costoUnitarioCalculado":1000,"costoMaestroPropuesto":1000,"diferencia":0,"diferenciaPct":0,"variacionAlta":false,"estado":"SIN_CAMBIOS","motivo":null,"seleccionable":false,"seleccionada":false,"aplicada":false,"costoAplicado":null,"resultadoAplicacion":null,"motivoAplicacion":null,"costoPrevioAplicacion":null,"ventaAnterior":null,"ventaNueva":null,"excluidaManual":false,"multiplicadorConfirmado":null,"cantidadPresentacion":null,"confirmadoEn":null,"aumentoEsperadoMinPct":null,"aumentoEsperadoMaxPct":null,"textoMotivoAplicacion":null,"erp":{"id":2498,"nombre":"Galleta agua lista b078c8","codigosProveedor":["G100"],"codigoBarra":null,"codigoBarraSecundario":null,"codigoBarraPropio":null,"actualizadoEn":"2026-12-05T10:44:47.181Z","presentacion":"unidad","unidadMedida":"unidad","factorPack":null,"modoCompraProveedor":"BULTO","costoActual":1000,"ventaActual":1300,"margen":30,"redondeo100":true,"esCombo":false},"costoNuevo":1000,"ventaNuevaProyectada":1300,"ventaSeRecalcula":true,"alertas":[],"tieneAlerta":false,"candidatos":null,"candidatosSufijoDigitos":null};

const NO_MACHEADA = {"id":18,"importacionId":2,"filaExcel":9,"hojaNombre":"Página 1","codigoCrudo":"H500","codigoNormalizado":"H500","codigoBarraProveedor":null,"descripcionProveedor":"HARINA 0000 LEUD X1","categoriaCruda":null,"unidadProveedor":"","unidadesPorBulto":null,"precioConIva":1000,"precioSinIva":null,"productoBaseId":null,"tipoCoincidencia":"NINGUNA","sufijoDigitos":null,"sugerenciaProductoBaseId":null,"sugerenciaCodigoBarra":null,"costoAnterior":null,"recargoPct":0,"montoRecargo":0,"precioConRecargo":1000,"factorErp":null,"costoUnitarioCalculado":null,"costoMaestroPropuesto":null,"diferencia":null,"diferenciaPct":null,"variacionAlta":false,"estado":"NO_MACHEADO","motivo":"SIN_VINCULO","seleccionable":false,"seleccionada":false,"aplicada":false,"costoAplicado":null,"resultadoAplicacion":null,"motivoAplicacion":null,"costoPrevioAplicacion":null,"ventaAnterior":null,"ventaNueva":null,"excluidaManual":false,"multiplicadorConfirmado":null,"cantidadPresentacion":null,"confirmadoEn":null,"aumentoEsperadoMinPct":null,"aumentoEsperadoMaxPct":null,"textoMotivoAplicacion":null,"erp":null,"costoNuevo":null,"ventaNuevaProyectada":null,"ventaSeRecalcula":false,"alertas":[],"tieneAlerta":false,"candidatos":null,"candidatosSufijoDigitos":null};

// La del surtido, de la lista subida por ARCHIVO (importación 56 del arnés,
// 2026-12-05): el motor la guardó sin vincular y con motivo SURTIDO.
const SURTIDO = {"id":225,"importacionId":56,"filaExcel":7,"hojaNombre":"Página 1","codigoCrudo":"SKY1","codigoNormalizado":"SKY1","codigoBarraProveedor":null,"descripcionProveedor":"Chicle surtido menta lista 5f5376","categoriaCruda":null,"unidadProveedor":"","unidadesPorBulto":null,"precioConIva":1040,"precioSinIva":null,"productoBaseId":null,"tipoCoincidencia":"NINGUNA","sufijoDigitos":null,"sugerenciaProductoBaseId":null,"sugerenciaCodigoBarra":null,"costoAnterior":null,"recargoPct":0,"montoRecargo":0,"precioConRecargo":1040,"factorErp":null,"costoUnitarioCalculado":null,"costoMaestroPropuesto":null,"diferencia":null,"diferenciaPct":null,"variacionAlta":false,"estado":"NO_MACHEADO","motivo":"SURTIDO","seleccionable":false,"seleccionada":false,"aplicada":false,"costoAplicado":null,"resultadoAplicacion":null,"motivoAplicacion":null,"costoPrevioAplicacion":null,"ventaAnterior":null,"ventaNueva":null,"excluidaManual":false,"multiplicadorConfirmado":null,"cantidadPresentacion":null,"confirmadoEn":null,"aumentoEsperadoMinPct":null,"aumentoEsperadoMaxPct":null,"textoMotivoAplicacion":null,"erp":null,"costoNuevo":null,"ventaNuevaProyectada":null,"ventaSeRecalcula":false,"alertas":[],"tieneAlerta":false,"candidatos":null,"candidatosSufijoDigitos":null};

const chat = (f, renglon = null) => filaParaElChat(f, { importacion: IMPORTACION, renglon });

test("UNA FILA LISTA: EL PRODUCTO, EL COSTO DE HOY Y EL DE LA LISTA, LA DIFERENCIA CON EL COLOR DE LA PANTALLA Y LA VARIACIÓN NORMAL; SE PUEDE APROBAR", () => {
  const f = chat(POR_TERMINACION, 3);
  assert.equal(f.estado, ESTADO_EN_EL_CHAT.PARA_APROBAR);
  assert.deepEqual(f.producto, { productoId: 2492, nombre: "Caramelo ositos lista b078c8" });
  assert.deepEqual([f.renglon, f.filaId, f.codigoProveedor], [3, 12, "1999"]);
  assert.deepEqual([f.costoActual, f.costoDeLista, f.diferenciaPct, f.color], [1000, 1020, 2, "rojo"]);
  assert.deepEqual([f.variacionNormal.minPct, f.variacionNormal.maxPct, f.variacionNormal.dentro], [0, 10, true]);
  assert.ok(f.variacionNormal.veredicto, "dice el veredicto en palabras");
  assert.deepEqual([f.ventaActual, f.ventaQueQuedaria], [1300, 1400]);
  assert.deepEqual(f.escala, { unidadMedida: "unidad", factorPack: null });
});

test("UNA FILA FUERA DE LA VARIACIÓN NORMAL NO SE APRUEBA DESDE EL CHAT: SE REVISA EN EL MÓDULO, Y SE DICE QUE EL COSTO ES LA LECTURA MÁS CERCANA", () => {
  const f = chat(FUERA_DE_RANGO, 8);
  assert.equal(f.estado, ESTADO_EN_EL_CHAT.REVISAR_EN_EL_MODULO);
  assert.deepEqual(costoDeLaLista(FUERA_DE_RANGO), { costo: 1300, lecturaMasCercana: true });
  assert.deepEqual([f.costoDeLista, f.diferenciaPct, f.color, f.variacionNormal.dentro], [1300, 30, "rojo", false]);
  assert.ok(f.costoDeListaEs);
  assert.match(f.motivo, /variación normal/);
  // Una baja fuera de la variación normal (que empieza en 0 %): verde, y tampoco se aprueba.
  const baja = chat({ ...FUERA_DE_RANGO, diferencia: -50, diferenciaPct: -5 });
  assert.deepEqual([baja.estado, baja.costoDeLista, baja.color, baja.variacionNormal.dentro], [ESTADO_EN_EL_CHAT.REVISAR_EN_EL_MODULO, 950, "verde", false]);
});

test("SIN CAMBIOS, PENDIENTE, YA APLICADA Y EXCLUIDA: NINGUNA SE APRUEBA", () => {
  assert.deepEqual([chat(SIN_CAMBIOS).estado, chat(SIN_CAMBIOS).color], [ESTADO_EN_EL_CHAT.QUEDA_IGUAL, "gris"]);
  const p = chat(NO_MACHEADA, 10);
  assert.equal(p.estado, ESTADO_EN_EL_CHAT.PENDIENTE);
  assert.deepEqual(p.candidatos, []);
  assert.equal(p.producto, undefined, "un pendiente no trae producto: lo elige el usuario");
  assert.equal(chat({ ...NO_MACHEADA, estado: "CODIGO_DUPLICADO" }).estado, ESTADO_EN_EL_CHAT.PENDIENTE);
  // Lo que deja la ruta de "Aplicar" en la fila: aplicada y deseleccionada.
  assert.equal(chat({ ...POR_TERMINACION, aplicada: true, seleccionada: false }).estado, ESTADO_EN_EL_CHAT.YA_APLICADA);
  assert.equal(chat({ ...POR_TERMINACION, excluidaManual: true, seleccionable: false }).estado, ESTADO_EN_EL_CHAT.NO_SE_CAMBIA);
});

test("UN SURTIDO SE DICE COMO SURTIDO: SIN PRODUCTO, NO ES UN PENDIENTE PARA ELEGIR VARIEDAD Y NO SE APRUEBA", () => {
  const s = chat(SURTIDO, 7);
  assert.equal(s.estado, ESTADO_EN_EL_CHAT.SURTIDO);
  assert.match(s.motivo, /surtido/);
  assert.equal(s.producto, undefined);
  assert.equal(s.candidatos, undefined, "no se le ofrecen variedades para elegir");
  assert.deepEqual(aprobablesDe([s]), []);
  // Un no macheado cualquiera sigue siendo un pendiente.
  assert.equal(chat(NO_MACHEADA).estado, ESTADO_EN_EL_CHAT.PENDIENTE);
});

test("EL RESUMEN: CUÁNTAS SUBEN, BAJAN, QUEDAN IGUAL Y SON PENDIENTES", () => {
  const filas = [chat(POR_TERMINACION), chat(FUERA_DE_RANGO), chat({ ...FUERA_DE_RANGO, id: 99, diferencia: -50 }), chat(SIN_CAMBIOS), chat(NO_MACHEADA), chat(SURTIDO, 7)];
  assert.deepEqual(resumenDeLaLista(filas, { descartadas: [] }), {
    suben: 2, bajan: 1, quedanIgual: 1, pendientes: 1, paraAprobar: 1, revisarEnElModulo: 2, fueraDeLaVariacionNormal: 2, yaAplicadas: 0, surtidos: 1, descartadas: 0,
  });
});

test("SE APRUEBA SOLO LO QUE SE PUEDE: TODOS, O LOS productoId DEL USUARIO; UNO AJENO NO APLICA NADA", () => {
  const filas = [chat(POR_TERMINACION), chat(FUERA_DE_RANGO), chat(SIN_CAMBIOS), chat(NO_MACHEADA)];
  const aprobables = aprobablesDe(filas);
  assert.deepEqual(aprobables, [{ filaId: 12, productoId: 2492, costoActual: 1000, costoDeLista: 1020 }]);
  assert.deepEqual(elegirAprobados("todos", aprobables), { filas: aprobables });
  assert.deepEqual(elegirAprobados([2492, 2492], aprobables), { filas: aprobables }, "un id repetido no aplica dos veces");
  const ajeno = elegirAprobados([2492, 2497], aprobables);
  assert.equal(ajeno.filas, undefined);
  assert.match(ajeno.error, /2497/);
  assert.match(elegirAprobados([], aprobables).error, /aprobados/);
  assert.match(elegirAprobados(undefined, aprobables).error, /aprobados/);
  assert.match(elegirAprobados("todos", []).error, /ninguna/);
});

test("UNA RESOLUCIÓN DE PENDIENTE SE VINCULA SOLO SI EL RENGLÓN ES UNA FILA DE LA LISTA; UN SURTIDO NO SE ATA A NINGUNA VARIEDAD", () => {
  const filaDelRenglon = new Map([[10, 18], [3, 12]]);
  const r = resolucionesDeLaLista(
    [{ renglon: 10, productoId: 2499 }, { renglon: 7, productoId: 31 }, { renglon: 40, productoId: 5 }],
    filaDelRenglon,
    [7]
  );
  assert.deepEqual(r.vincular, [{ renglon: 10, filaId: 18, productoId: 2499 }]);
  assert.deepEqual(r.rechazadas.map((x) => x.renglon), [7, 40]);
  assert.match(r.rechazadas[0].motivo, /surtido/);
});
