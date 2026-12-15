// LA CONFIGURACIÓN OPERATIVA: UNA SOLA FUNCIÓN DE REGLAS, Y QUIÉN LA USA
// (2026-12-15).
//
//   node --import ./scripts/alias-loader.mjs --test lib/productos/configuracionOperativa.test.mjs
//
// Las fichas son las de producción leídas el 2026-12-15 por el MCP (las del
// pedido #1079 y la mozzarella tremblay), más la bolsa de peso de
// `fichaDeBolsaDePesoFijo` y el maní (1881) que anota
// `altaPorKiloDesdeElPapel.test.mjs`. Ninguna es inventada: lo que se afirma
// es qué hace la regla con cada una.
//
// Lo que se ejerce contra Postgres —las rutas, el MCP, el chequeo— está en
// `scripts/pruebas-db/mcpConfiguracionOperativa.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";
import { fichaDeBolsaDePesoFijo } from "../conversiones/stock.js";
import {
  REGLA,
  camposQueCambian,
  configuracionDeLaFicha,
  configuracionPorKilo,
  modoPedidoValido,
  validarConfiguracionOperativa,
} from "./configuracionOperativa.js";
import {
  AL_DESHACER,
  RESULTADO,
  TEXTO_CONFIGURACION,
  cambioDeLaBitacora,
  planDeDeshacerConfiguracion,
  planificarCambioDeConfiguracion,
} from "./cambioDeConfiguracion.js";

// Las fichas, con los nombres de columna de `ProductoBase`.
const FICHA = {
  // Mozzarella Paladini como la dejó crear_producto con "kg".
  paladini3749: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "BULTO", pesoReferenciaKg: null, pesoEsFijo: false, modoVentaDeposito: "PESO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" },
  // mozzarella tremblay: el molde.
  tremblay2888: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.3", pesoEsFijo: false, modoVentaDeposito: "PESO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" },
  cremoso2086: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.5", pesoPromedioKg: "4.45", pesoEsFijo: false, modoVentaDeposito: "PESO" },
  barra2364: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.4", pesoEsFijo: false, modoVentaDeposito: "PESO" },
  crema2085: { unidad_medida: "pack", factor_pack: 24, modoCompraProveedor: "BULTO", modo_pedido: "BULTO" },
  mani1881: { unidad_medida: "kg", factor_pack: 2, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 2, pesoEsFijo: true, modoVentaDeposito: "PIEZA" },
};
const reglasDe = (f) => validarConfiguracionOperativa(configuracionDeLaFicha(f)).errores.map((e) => e.regla);

test("las fichas que funcionan en el circuito entero pasan", () => {
  for (const k of ["tremblay2888", "cremoso2086", "barra2364", "crema2085"]) assert.deepEqual(reglasDe(FICHA[k]), [], k);
  assert.deepEqual(reglasDe(fichaDeBolsaDePesoFijo(0.5)), [], "la bolsa de peso");
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", factor_pack: 1 }), [], "un producto por unidad");
});

test("la Mozzarella Paladini como nació se rechaza: kilo comprado por bulto exige enteros", () => {
  assert.deepEqual(reglasDe(FICHA.paladini3749), [REGLA.KILO_POR_BULTO]);
  const { errores } = validarConfiguracionOperativa(configuracionDeLaFicha(FICHA.paladini3749));
  assert.match(errores[0].texto, /14,13 kg no entra/);
  assert.match(errores[0].texto, /compra por pieza con peso de referencia/);
  // Con el molde de 2888, que es lo que aplicó la migración, pasa.
  assert.deepEqual(reglasDe({ ...FICHA.paladini3749, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3 }), []);
});

test("las demás combinaciones incompatibles, cada una con su regla", () => {
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, pesoReferenciaKg: null }), [REGLA.PIEZA_SIN_PESO]);
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, factor_pack: 12 }), [REGLA.FACTOR_EN_KILO]);
  assert.deepEqual(reglasDe(FICHA.mani1881), [REGLA.FACTOR_EN_KILO], "el maní de producción tiene factor 2: el chequeo lo lista");
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", factor_pack: 12 }), [REGLA.FACTOR_EN_UNIDAD]);
  assert.deepEqual(reglasDe({ unidad_medida: "pack", factor_pack: 1 }), [REGLA.FACTOR_EN_PACK]);
  assert.deepEqual(reglasDe({ unidad_medida: "cajon", factor_pack: null }), [REGLA.FACTOR_EN_PACK]);
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", modoCompraProveedor: "UNIDAD" }), [REGLA.PIEZA_SIN_KILO]);
  assert.ok(reglasDe({ unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true }).includes(REGLA.PIEZA_FIJA_FUERA_DE_KILO), "los gusanitos");
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, modo_envio: "SOLO_BULTO" }), [REGLA.ENVIO_EN_BULTOS_POR_KILO]);
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, pesoReferenciaKg: -1 }), [REGLA.PESO_INVALIDO, REGLA.PIEZA_SIN_PESO]);
  assert.deepEqual(reglasDe({ unidad_medida: "litro" }), [REGLA.UNIDAD_INVALIDA]);
});

test("normaliza lo que el ERP ya normalizaba, y nada más", () => {
  const n = (f) => validarConfiguracionOperativa(configuracionDeLaFicha(f)).normalizada;
  assert.equal(n({ ...FICHA.tremblay2888, modo_pedido: "BULTO" }).modoPedido, "UNIDAD", "un kilo se pide por unidad");
  assert.equal(n({ unidad_medida: "unidad", factor_pack: null }).factorPack, 1);
  assert.equal(n(fichaDeBolsaDePesoFijo(0.5)).factorPack, null, "factor 1 en kilo es nada");
  assert.equal(n({ unidad_medida: "pack", factor_pack: 24, modo_pedido: null }).modoPedido, "BULTO");
  // El envío por defecto lo sigue poniendo quien llama.
  assert.equal(n({ unidad_medida: "unidad", factor_pack: 1 }).modoEnvio, null);
  // `modoPedidoValido` es la de las dos rutas: misma respuesta que las copias que reemplazó.
  for (const [m, u, f, esperado] of [["BULTO", "unidad", 1, "UNIDAD"], ["BULTO", "pack", 12, "BULTO"], ["UNIDAD", "pack", 12, "UNIDAD"], [null, "cajon", 6, "BULTO"], ["BULTO", "kg", null, "UNIDAD"]]) {
    assert.equal(modoPedidoValido(m, u, f), esperado, `${m} ${u} ${f}`);
  }
});

test("el molde por kilo es el de 2888; con peso fijo, la bolsa de peso", () => {
  const molde = configuracionPorKilo({ pesoReferenciaKg: 4.3 });
  const tremblay = validarConfiguracionOperativa(configuracionDeLaFicha(FICHA.tremblay2888)).normalizada;
  assert.deepEqual(camposQueCambian(tremblay, molde), [], "el molde ES la ficha de 2888");
  const bolsa = configuracionPorKilo({ pesoReferenciaKg: 0.5, pesoEsFijo: true });
  assert.equal(bolsa.modoVentaDeposito, configuracionDeLaFicha(fichaDeBolsaDePesoFijo(0.5)).modoVentaDeposito);
  assert.equal(bolsa.pesoEsFijo, true);
  assert.deepEqual(reglasDe({ ...configuracionPorKilo({}) }), [REGLA.PIEZA_SIN_PESO], "sin peso no se inventa uno");
});

// ══════════════════════════════════════════════════════════════════════════
// EL PLAN DE LA HERRAMIENTA
// ══════════════════════════════════════════════════════════════════════════

const producto = (base, { stock = 0, enTransito = 0, documentos = {} } = {}) => ({
  base: { id: 9, nombre: "Prueba", creadoEnLocalId: 1, modalidad: "NORMAL", es_combo: false, ...base },
  ubicaciones: [{ localId: 1, local: "depo", stock: { cantidad: stock, enTransito } }],
  documentos,
});
const plan = (base, cambios, opciones) =>
  planificarCambioDeConfiguracion({ productoId: 9, cambios, producto: producto(base, opciones), operandoEnLocalId: 1, depositoLocalId: 1 });

test("arreglar la Paladini con la herramienta cambia solo los dos campos, con el stock que tenga", () => {
  const p = plan(FICHA.paladini3749, { modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3 }, { stock: 12 });
  assert.equal(p.resultado, RESULTADO.CAMBIA);
  assert.deepEqual(p.campos.map((c) => c.campo), ["modoCompraProveedor", "pesoReferenciaKg"]);
  assert.match(p.texto, /Compra al proveedor: BULTO → UNIDAD; Peso de referencia \(kg\): — → 4,3/);
  assert.equal(p.cambiaDeFamilia, false);
});

test("pasar entre kilo y unidad con stock, en tránsito o con pendientes se rechaza y dice qué hacer", () => {
  const aUnidad = plan(FICHA.tremblay2888, { unidadMedida: "unidad" }, { stock: 3.2 });
  assert.equal(aUnidad.resultado, RESULTADO.BLOQUEADA);
  assert.match(aUnidad.texto, /de kilos a unidades/);
  assert.match(aUnidad.texto, /contar_stock/);
  assert.match(aUnidad.texto, /cambiar_presentacion/);
  assert.equal(plan(FICHA.tremblay2888, { unidadMedida: "unidad" }, { enTransito: 1 }).resultado, RESULTADO.BLOQUEADA);
  const conRecepcion = plan(FICHA.tremblay2888, { unidadMedida: "unidad" }, { documentos: { recepciones: [{ id: 5, pedidoId: 1079 }] } });
  assert.equal(conRecepcion.resultado, RESULTADO.BLOQUEADA);
  assert.match(conRecepcion.texto, /recepción preparada del pedido #1079/);
  // Sin stock ni pendientes, se permite y parte del molde.
  const libre = plan({ unidad_medida: "unidad", factor_pack: 1 }, { unidadMedida: "kg", pesoReferenciaKg: 3 });
  assert.equal(libre.resultado, RESULTADO.CAMBIA);
  assert.equal(libre.despues.modoCompraProveedor, "UNIDAD");
  assert.equal(libre.despues.modoEnvio, "SOLO_UNIDAD");
});

test("dentro de la misma familia se permite con pendientes, y los avisa", () => {
  const p = plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.5 }, { stock: 20, documentos: { transferencias: [{ id: 7, estado: "ENVIADA", origen: "depo", destino: "local" }], ventasEnEspera: [{ id: 3, local: "local" }] } });
  assert.equal(p.resultado, RESULTADO.CAMBIA);
  assert.match(p.avisos[0], /transferencia #7 sin recibir/);
  assert.match(p.avisos[0], /venta en espera #3/);
});

test("el factor y el paso entre unidad, pack y cajón van por cambiar_presentacion", () => {
  assert.equal(plan(FICHA.crema2085, { factorPack: 12 }).texto, TEXTO_CONFIGURACION.FACTOR);
  assert.equal(plan(FICHA.crema2085, { unidadMedida: "cajon" }).texto, TEXTO_CONFIGURACION.ENTRE_UNIDADES);
  assert.equal(plan(FICHA.crema2085, { modoEnvio: "MIXTO" }).resultado, RESULTADO.CAMBIA);
  // Dentro de kilo, el factor 1 de la bolsa no se toca por normalizar.
  const bolsa = plan(fichaDeBolsaDePesoFijo(0.5), { pesoReferenciaKg: 0.25 });
  assert.deepEqual(bolsa.campos.map((c) => c.campo), ["pesoReferenciaKg"]);
});

test("lo que no se puede: sin cambios, combinación incompatible, dueño, servicio, combo", () => {
  assert.equal(plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.3 }).resultado, RESULTADO.SIN_CAMBIO);
  const bulto = plan(FICHA.tremblay2888, { modoCompraProveedor: "BULTO" });
  assert.equal(bulto.resultado, RESULTADO.BLOQUEADA);
  assert.equal(bulto.errores[0].regla, REGLA.KILO_POR_BULTO);
  const ajeno = planificarCambioDeConfiguracion({ productoId: 9, cambios: { pesoReferenciaKg: 5 }, producto: producto(FICHA.tremblay2888), operandoEnLocalId: 2, depositoLocalId: 1 });
  assert.equal(ajeno.texto, TEXTO_CONFIGURACION.NO_ES_DUENO);
  assert.equal(planificarCambioDeConfiguracion({ productoId: 9, cambios: {}, producto: null }).texto, TEXTO_CONFIGURACION.NO_EXISTE);
  assert.equal(plan({ ...FICHA.tremblay2888, modalidad: "IMPORTE_VARIABLE" }, { pesoReferenciaKg: 5 }).texto, TEXTO_CONFIGURACION.SERVICIO);
  assert.equal(plan({ ...FICHA.tremblay2888, es_combo: true }, { pesoReferenciaKg: 5 }).texto, TEXTO_CONFIGURACION.COMBO);
});

test("la huella cambia si cambia el stock o un pendiente: entre los dos pasos no se aplica a ciegas", () => {
  const a = plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.5 }, { stock: 1 });
  assert.equal(a.huella, plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.5 }, { stock: 1 }).huella);
  assert.notEqual(a.huella, plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.5 }, { stock: 2 }).huella);
  assert.notEqual(a.huella, plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.5 }, { stock: 1, documentos: { pedidosProveedor: [{ id: 4, estado: "ENVIADO" }] } }).huella);
});

test("el deshacer: vuelve si nadie tocó, no si cambió después, y no a una configuración incompatible", () => {
  const cambio = { productoId: 9, campos: [{ campo: "pesoReferenciaKg", label: "Peso de referencia (kg)", antes: 4.3, despues: 4.5 }] };
  const deshacer = (base) => planDeDeshacerConfiguracion({ cambio, producto: producto(base), operandoEnLocalId: 1, depositoLocalId: 1 });
  assert.equal(deshacer({ ...FICHA.tremblay2888, pesoReferenciaKg: 4.5 }).decision, AL_DESHACER.VUELVE);
  assert.equal(deshacer(FICHA.tremblay2888).decision, AL_DESHACER.YA_ESTA);
  const despues = deshacer({ ...FICHA.tremblay2888, pesoReferenciaKg: 5 });
  assert.equal(despues.decision, AL_DESHACER.CAMBIO);
  assert.match(despues.texto, /hoy es 5, el cambio la dejó en 4,5/);
  // La fila que escribió la migración de la Paladini tiene la misma forma, y
  // volver atrás sería volver a kilo por bulto: no.
  const fila = {
    entidadId: "3749",
    entidadNombre: "Mozzarella Paladini",
    cambios: [{ entidad: "Producto", nombre: "Mozzarella Paladini", campos: [
      { campo: "modoCompraProveedor", label: "Compra al proveedor", antes: "BULTO", despues: "UNIDAD" },
      { campo: "pesoReferenciaKg", label: "Peso de referencia (kg)", antes: null, despues: 4.3 },
    ] }],
  };
  const migracion = cambioDeLaBitacora(fila);
  assert.equal(migracion.productoId, 3749);
  const volver = planDeDeshacerConfiguracion({ cambio: migracion, producto: producto({ ...FICHA.paladini3749, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.300" }), operandoEnLocalId: 1, depositoLocalId: 1 });
  assert.equal(volver.decision, AL_DESHACER.CAMBIO);
  assert.match(volver.texto, /No se puede volver a la configuración de antes/);
  assert.match(volver.texto, /bultos ENTEROS/);
});

// ══════════════════════════════════════════════════════════════════════════
// QUIÉN LA USA: UNA SOLA FUNCIÓN, EN CADA CAMINO
// ══════════════════════════════════════════════════════════════════════════

const codigoDe = (ruta) => sinComentarios(readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8"));

test("el alta y la edición del ERP, crear_producto y el chequeo usan validarConfiguracionOperativa", () => {
  for (const ruta of ["app/api/productos/crear/route.js", "app/api/productos/editar/[id]/route.js", "lib/mcp/herramientasEscritura.js", "lib/diagnostico/chequeosDeSalud.js", "lib/productos/cambioDeConfiguracion.js"]) {
    assert.match(codigoDe(ruta), /validarConfiguracionOperativa\(/, ruta);
  }
  // Las dos copias de `validarModoPedido` se fueron.
  for (const ruta of ["app/api/productos/crear/route.js", "app/api/productos/editar/[id]/route.js"]) {
    assert.doesNotMatch(codigoDe(ruta), /function validarModoPedido/, ruta);
    assert.match(codigoDe(ruta), /modoPedidoValido\(/, ruta);
  }
});

test("las rutas rechazan ANTES de escribir, y la edición solo si cambia la configuración", () => {
  const alta = codigoDe("app/api/productos/crear/route.js");
  const i = alta.indexOf("validarConfiguracionOperativa(");
  assert.ok(i > 0 && i < alta.indexOf("productoBase.create"), "el alta valida antes de crear");
  assert.match(alta.slice(i, i + 400), /status: 400/);
  const edicion = codigoDe("app/api/productos/editar/[id]/route.js");
  const j = edicion.indexOf("validarConfiguracionOperativa(");
  assert.ok(j > 0 && j < edicion.indexOf("editarBase(baseId"), "la edición valida antes de escribir");
  assert.match(edicion.slice(j, j + 500), /camposQueCambian\(reglasAntes\.normalizada, reglas\.normalizada\)\.length > 0/);
});

test("crear_producto con kg arma la ficha con configuracionPorKilo y pide el peso", () => {
  const mcp = codigoDe("lib/mcp/herramientasEscritura.js");
  const i = mcp.indexOf('nombre: "crear_producto"');
  const cuerpo = mcp.slice(i, mcp.indexOf('nombre: "editar_producto"'));
  // Los pesos van en renglones separados (el candado de copias del predicado
  // de fiambre marca los dos juntos en una línea con comparación): se afirma
  // que salen de los argumentos y que son lo que recibe configuracionPorKilo.
  assert.match(cuerpo, /const pesos = \{\s*pesoReferenciaKg: a\.pesoReferenciaKg \?\? null,/);
  assert.match(cuerpo, /\n\s*pesoEsFijo: a\.pesoEsFijo === true,\s*\};/);
  assert.match(cuerpo, /configuracionPorKilo\(pesos\)/);
  assert.match(cuerpo, /columnasDeLaConfiguracion\(reglas\.normalizada\)/);
  assert.match(cuerpo, /pesoReferenciaKg: z/);
  assert.match(cuerpo, /pesoEsFijo: z/);
});
