// LA CONFIGURACIÓN OPERATIVA: LA VALIDACIÓN DEL FORMULARIO, EN UN SOLO LUGAR,
// Y QUIÉN LA USA (2026-12-15, corregido el mismo día).
//
//   node --import ./scripts/alias-loader.mjs --test lib/productos/configuracionOperativa.test.mjs
//
// La regla de Emanuel: cómo es cada producto lo decide quien lo crea, y el
// sistema no lo reclasifica ni lo marca como error. La función de reglas es
// EXACTAMENTE la validación que ya hacían el formulario y sus rutas: un pack o
// un cajón con factor, la compra por pieza solo en kg, la venta por pieza del
// depósito solo en kg, y el modo de pedido normalizado. Ni una más.
//
// Las fichas son las de producción leídas el 2026-12-15 por el MCP (el pedido
// #1079, la mozzarella tremblay), la bolsa de `fichaDeBolsaDePesoFijo` y el
// maní (1881). Los chisitos son el caso que Emanuel dio como válido.
//
// Lo que se ejerce contra Postgres —el formulario por su ruta contra
// crear_producto, campo por campo— está en
// `scripts/pruebas-db/mcpConfiguracionOperativa.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { sinComentarios } from "../../scripts/test/sinComentarios.mjs";
import { defaultModoEnvio, fichaDeBolsaDePesoFijo } from "../conversiones/stock.js";
import {
  REGLA,
  TEXTO_REGLA,
  campoDelError,
  configuracionDeLaFicha,
  modoPedidoValido,
  validarConfiguracionOperativa,
} from "./configuracionOperativa.js";
import { fichaConFactor, fichaConUnidad, fichaDelFormulario } from "./formularioDeProducto.js";
import { fichaComoElFormulario } from "../mcp/herramientasEscritura.js";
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
  // Mozzarella Paladini como la dejó crear_producto con "kg": el formulario la acepta.
  paladini3749: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "BULTO", pesoReferenciaKg: null, pesoEsFijo: false, modoVentaDeposito: "PESO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" },
  tremblay2888: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.3", pesoEsFijo: false, modoVentaDeposito: "PESO", modo_stock: "BULTO", modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD" },
  crema2085: { unidad_medida: "pack", factor_pack: 24, modoCompraProveedor: "BULTO", modo_pedido: "BULTO" },
  mani1881: { unidad_medida: "kg", factor_pack: 2, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 2, pesoEsFijo: true, modoVentaDeposito: "PIEZA" },
  // Chisitos: bolsa sellada de 400 g, se compra y se envía por bulto y se vende por kilo en el local.
  chisitos: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "BULTO", modo_envio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 },
};
const reglasDe = (f) => validarConfiguracionOperativa(f).errores.map((e) => e.regla);

test("son tres reglas, con los textos del formulario y de las rutas letra por letra", () => {
  assert.deepEqual(Object.values(REGLA).sort(), ["compra_por_pieza_sin_kilo", "factor_en_pack", "pieza_fija_fuera_de_kilo"]);
  assert.equal(TEXTO_REGLA[REGLA.FACTOR_EN_PACK], "Definí un factor de pack válido (>0).");
  assert.equal(TEXTO_REGLA[REGLA.PIEZA_SIN_KILO], "Modo compra 'Por pieza / barra' solo aplica a productos con tipo de venta Kg.");
});

test("lo que el formulario aceptaba se acepta: las fichas de producción, la bolsa, los chisitos", () => {
  for (const k of Object.keys(FICHA)) assert.deepEqual(reglasDe(FICHA[k]), [], k);
  assert.deepEqual(reglasDe(fichaDeBolsaDePesoFijo(0.5)), [], "la bolsa de peso");
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", factor_pack: 1 }), []);
  // Combinaciones que el 2026-12-15 se habían vuelto error y no lo son.
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, pesoReferenciaKg: null }), [], "kilo por pieza sin peso");
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, factor_pack: 12 }), [], "kilo con factor");
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", factor_pack: 12 }), [], "unidad con factor");
  assert.deepEqual(reglasDe({ ...FICHA.tremblay2888, modo_envio: "SOLO_BULTO" }), [], "kilo enviado en bultos");
});

test("lo que el formulario rechazaba se rechaza, con su texto y su campo", () => {
  assert.deepEqual(reglasDe({ unidad_medida: "pack", factor_pack: "" }), [REGLA.FACTOR_EN_PACK]);
  assert.deepEqual(reglasDe({ unidad_medida: "cajon", factor_pack: null }), [REGLA.FACTOR_EN_PACK]);
  assert.deepEqual(reglasDe({ unidad_medida: "pack", factor_pack: 0 }), [REGLA.FACTOR_EN_PACK]);
  assert.deepEqual(reglasDe({ unidad_medida: "pack", factor_pack: 1 }), [], "el formulario pide > 0, no > 1");
  assert.deepEqual(reglasDe({ unidad_medida: "unidad", modoCompraProveedor: "UNIDAD" }), [REGLA.PIEZA_SIN_KILO]);
  const gusanitos = validarConfiguracionOperativa({ unidad_medida: "pack", factor_pack: 78, modoVentaDeposito: "PIEZA", pesoEsFijo: true });
  assert.deepEqual(gusanitos.errores.map((e) => e.regla), [REGLA.PIEZA_FIJA_FUERA_DE_KILO]);
  assert.equal(campoDelError(gusanitos.errores), "modoVentaDeposito", "el campo que señalaban las rutas");
});

test("normaliza el modo de pedido como las rutas, y nada más", () => {
  const n = (f) => validarConfiguracionOperativa(f).normalizada;
  assert.equal(n({ ...FICHA.tremblay2888, modo_pedido: "BULTO" }).modoPedido, "UNIDAD");
  assert.equal(n({ unidad_medida: "pack", factor_pack: 24, modo_pedido: null }).modoPedido, "BULTO");
  assert.equal(n(FICHA.chisitos).modoEnvio, "SOLO_BULTO", "el envío elegido no se toca");
  assert.equal(n(FICHA.chisitos).modoCompraProveedor, "BULTO", "la compra elegida no se toca");
  for (const [m, u, f, esperado] of [["BULTO", "unidad", 1, "UNIDAD"], ["BULTO", "pack", 12, "BULTO"], ["UNIDAD", "pack", 12, "UNIDAD"], [null, "cajon", 6, "BULTO"], ["BULTO", "kg", null, "UNIDAD"]]) {
    assert.equal(modoPedidoValido(m, u, f), esperado, `${m} ${u} ${f}`);
  }
  assert.equal(configuracionDeLaFicha({ factor_pack: "" }).factorPack, null, "el factor vacío del formulario es nada");
});

// ══════════════════════════════════════════════════════════════════════════
// EL ALTA DEL CHAT ES EL ALTA DEL FORMULARIO
// ══════════════════════════════════════════════════════════════════════════

// Una persona en "Nuevo producto", escrita aparte: el formulario vacío, el
// tipo de venta, el factor (solo pack y cajón) y los selectores.
function comoLaPantalla({ unidad, factor, selectores = {} }) {
  let f = fichaDelFormulario({ unidad_medida: "unidad", redondeo_100: true });
  f = fichaConUnidad(f, unidad, { esAlta: true });
  if (factor !== undefined) f = fichaConFactor(f, factor);
  return { ...f, ...selectores };
}
const CONFIG = ["unidad_medida", "factor_pack", "modo_pedido", "modo_envio", "modoCompraProveedor", "modoVentaDeposito", "pesoReferenciaKg", "pesoEsFijo", "modo_stock"];
const config = (f) => Object.fromEntries(CONFIG.map((k) => [k, f[k]]));

test("con los mismos datos, crear_producto arma la misma configuración que la pantalla: kg, unidad, pack y cajón", () => {
  const casos = [
    { args: { unidadMedida: "kg" }, pantalla: { unidad: "kg" } },
    { args: { unidadMedida: "unidad" }, pantalla: { unidad: "unidad" } },
    { args: { unidadMedida: "pack", factorPack: 12 }, pantalla: { unidad: "pack", factor: 12 } },
    { args: { unidadMedida: "cajon", factorPack: 6 }, pantalla: { unidad: "cajon", factor: 6 } },
  ];
  for (const { args, pantalla } of casos) {
    assert.deepEqual(config(fichaComoElFormulario({ nombre: "X", ...args })), config(comoLaPantalla(pantalla)), args.unidadMedida);
  }
  // La diferencia que había: con un pack, la pantalla deja el pedido por
  // unidad (elige el tipo de venta antes que el factor) y el chat lo dejaba por bulto.
  assert.equal(fichaComoElFormulario({ nombre: "X", unidadMedida: "pack", factorPack: 12 }).modo_pedido, "UNIDAD");
  assert.equal(fichaComoElFormulario({ nombre: "X", unidadMedida: "kg" }).modo_envio, defaultModoEnvio("kg"));
});

test("los chisitos se arman igual por las dos vías y la función los acepta", () => {
  const selectores = { modoCompraProveedor: "BULTO", modo_envio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 };
  const chat = fichaComoElFormulario({ nombre: "Chisitos", unidadMedida: "kg", modoCompraProveedor: "BULTO", modoEnvio: "SOLO_BULTO", modoVentaDeposito: "PESO", pesoReferenciaKg: 0.4 });
  assert.deepEqual(config(chat), config(comoLaPantalla({ unidad: "kg", selectores })));
  assert.equal(validarConfiguracionOperativa(chat).ok, true);
});

test("fichaConUnidad y fichaConFactor hacen lo que hacían los onChange del formulario", () => {
  const vacia = fichaDelFormulario({ unidad_medida: "unidad", redondeo_100: true });
  assert.equal(fichaConUnidad({ ...vacia, modoCompraProveedor: "UNIDAD" }, "pack", { esAlta: true }).modoCompraProveedor, "BULTO", "fuera de kg la pieza vuelve a bulto");
  assert.equal(fichaConUnidad({ ...vacia, modo_envio: "MIXTO" }, "kg", { esAlta: false }).modo_envio, "MIXTO", "en una edición el envío elegido queda");
  assert.equal(fichaConUnidad({ ...vacia, modo_envio: "MIXTO" }, "kg", { esAlta: true }).modo_envio, defaultModoEnvio("kg"));
  assert.equal(fichaConUnidad({ ...vacia, factor_pack: 12, modo_pedido: "" }, "pack", { esAlta: true }).modo_pedido, "BULTO");
  assert.deepEqual(fichaConFactor({ modo_pedido: "BULTO" }, ""), { factor_pack: "", modo_pedido: "UNIDAD" });
  assert.equal(fichaConFactor({ modo_pedido: "" }, "12").modo_pedido, "BULTO");
  assert.equal(fichaConFactor({ modo_pedido: "UNIDAD" }, "12").modo_pedido, "UNIDAD");
  const p = { factor_pack: 3 };
  assert.equal(fichaConFactor(p, "-1"), p, "lo que no es un número válido no cambia nada");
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

test("la herramienta cambia lo que se le pide, tal cual: también kilo comprado y enviado por bulto", () => {
  const p = plan(FICHA.paladini3749, { modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.3 }, { stock: 12 });
  assert.equal(p.resultado, RESULTADO.CAMBIA);
  assert.deepEqual(p.campos.map((c) => c.campo), ["modoCompraProveedor", "pesoReferenciaKg"]);
  assert.match(p.texto, /Compra al proveedor: BULTO → UNIDAD; Peso de referencia \(kg\): — → 4,3/);
  const chisitos = plan(FICHA.tremblay2888, { modoCompraProveedor: "BULTO", modoEnvio: "SOLO_BULTO" }, { stock: 5 });
  assert.equal(chisitos.resultado, RESULTADO.CAMBIA);
  assert.deepEqual(chisitos.campos.map((c) => c.campo), ["modoCompraProveedor", "modoEnvio"]);
});

test("pasar entre kilo y unidad con stock, en tránsito o con pendientes se rechaza y dice qué hacer", () => {
  const aUnidad = plan(FICHA.tremblay2888, { unidadMedida: "unidad", modoCompraProveedor: "BULTO" }, { stock: 3.2 });
  assert.equal(aUnidad.resultado, RESULTADO.BLOQUEADA);
  assert.match(aUnidad.texto, /de kilos a unidades/);
  assert.match(aUnidad.texto, /contar_stock/);
  assert.match(aUnidad.texto, /cambiar_presentacion/);
  assert.equal(plan(FICHA.tremblay2888, { unidadMedida: "unidad" }, { enTransito: 1 }).resultado, RESULTADO.BLOQUEADA);
  const conRecepcion = plan(FICHA.tremblay2888, { unidadMedida: "unidad" }, { documentos: { recepciones: [{ id: 5, pedidoId: 1079 }] } });
  assert.equal(conRecepcion.resultado, RESULTADO.BLOQUEADA);
  assert.match(conRecepcion.texto, /recepción preparada del pedido #1079/);
});

test("sin stock ni pendientes, el cambio de tipo de venta hace lo del formulario en una edición, sin molde", () => {
  // De unidad a kg: el envío que tenía queda (edición), la compra queda en bulto.
  const libre = plan({ unidad_medida: "unidad", factor_pack: 1, modo_envio: "MIXTO", modoCompraProveedor: "BULTO" }, { unidadMedida: "kg" });
  assert.equal(libre.resultado, RESULTADO.CAMBIA);
  assert.equal(libre.despues.modoCompraProveedor, "BULTO");
  assert.equal(libre.despues.modoEnvio, "MIXTO");
  assert.equal(libre.despues.pesoReferenciaKg, null, "no se inventa un peso");
  // De kg a unidad: la compra por pieza vuelve a bulto, como en el formulario.
  const aUnidad = plan(FICHA.tremblay2888, { unidadMedida: "unidad" });
  assert.equal(aUnidad.resultado, RESULTADO.CAMBIA);
  assert.equal(aUnidad.despues.modoCompraProveedor, "BULTO");
  assert.equal(aUnidad.despues.factorPack, 1);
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
  const bolsa = plan(fichaDeBolsaDePesoFijo(0.5), { pesoReferenciaKg: 0.25 });
  assert.deepEqual(bolsa.campos.map((c) => c.campo), ["pesoReferenciaKg"]);
});

test("lo que no se puede: sin cambios, una regla del formulario, dueño, servicio, combo", () => {
  assert.equal(plan(FICHA.tremblay2888, { pesoReferenciaKg: 4.3 }).resultado, RESULTADO.SIN_CAMBIO);
  const pieza = plan(FICHA.crema2085, { modoCompraProveedor: "UNIDAD" });
  assert.equal(pieza.resultado, RESULTADO.BLOQUEADA);
  assert.equal(pieza.errores[0].regla, REGLA.PIEZA_SIN_KILO);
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

test("el deshacer: vuelve si nadie tocó y no si cambió después; la fila de la migración de la Paladini se puede volver", () => {
  const cambio = { productoId: 9, campos: [{ campo: "pesoReferenciaKg", label: "Peso de referencia (kg)", antes: 4.3, despues: 4.5 }] };
  const deshacer = (base) => planDeDeshacerConfiguracion({ cambio, producto: producto(base), operandoEnLocalId: 1, depositoLocalId: 1 });
  assert.equal(deshacer({ ...FICHA.tremblay2888, pesoReferenciaKg: 4.5 }).decision, AL_DESHACER.VUELVE);
  assert.equal(deshacer(FICHA.tremblay2888).decision, AL_DESHACER.YA_ESTA);
  const despues = deshacer({ ...FICHA.tremblay2888, pesoReferenciaKg: 5 });
  assert.equal(despues.decision, AL_DESHACER.CAMBIO);
  assert.match(despues.texto, /hoy es 5, el cambio la dejó en 4,5/);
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
  // Volver a comprar por bulto es una configuración que el formulario acepta:
  // quien la pide decide.
  const volver = planDeDeshacerConfiguracion({ cambio: migracion, producto: producto({ ...FICHA.paladini3749, modoCompraProveedor: "UNIDAD", pesoReferenciaKg: "4.300" }), operandoEnLocalId: 1, depositoLocalId: 1 });
  assert.equal(volver.decision, AL_DESHACER.VUELVE);
});

// ══════════════════════════════════════════════════════════════════════════
// QUIÉN LA USA: UNA SOLA FUNCIÓN, EN CADA CAMINO
// ══════════════════════════════════════════════════════════════════════════

const codigoDe = (ruta) => sinComentarios(readFileSync(new URL(`../../${ruta}`, import.meta.url), "utf8"));

test("el formulario, sus dos rutas, crear_producto y la herramienta validan con validarConfiguracionOperativa", () => {
  for (const ruta of ["components/productos/FormProducto.jsx", "app/api/productos/crear/route.js", "app/api/productos/editar/[id]/route.js", "lib/mcp/herramientasEscritura.js", "lib/productos/cambioDeConfiguracion.js"]) {
    assert.match(codigoDe(ruta), /validarConfiguracionOperativa\(/, ruta);
  }
  // Ninguna copia de las reglas quedó escrita al lado.
  const form = codigoDe("components/productos/FormProducto.jsx");
  assert.doesNotMatch(form, /Definí un factor de pack válido/);
  assert.doesNotMatch(form, /solo aplica a productos con tipo de venta Kg/);
  for (const ruta of ["app/api/productos/crear/route.js", "app/api/productos/editar/[id]/route.js"]) {
    assert.doesNotMatch(codigoDe(ruta), /function validarModoPedido/, ruta);
    assert.doesNotMatch(codigoDe(ruta), /piezaFijaFueraDeKilo\(/, ruta);
    assert.match(codigoDe(ruta), /modoPedidoValido\(/, ruta);
  }
});

test("el formulario y crear_producto arman la ficha con las mismas funciones", () => {
  const form = codigoDe("components/productos/FormProducto.jsx");
  assert.match(form, /fichaConUnidad\(p, v, \{ esAlta: !initialData\?\.id \}\)/);
  assert.match(form, /fichaConFactor\(p, raw\)/);
  const mcp = codigoDe("lib/mcp/herramientasEscritura.js");
  const cuerpo = mcp.slice(mcp.indexOf('nombre: "crear_producto"'), mcp.indexOf('nombre: "editar_producto"'));
  assert.match(cuerpo, /fichaComoElFormulario\(a\)/);
  assert.match(cuerpo, /validarConfiguracionOperativa\(ficha0\)/);
});

test("las rutas rechazan ANTES de escribir, salvo un servicio", () => {
  const alta = codigoDe("app/api/productos/crear/route.js");
  const i = alta.indexOf("validarConfiguracionOperativa(");
  assert.ok(i > 0 && i < alta.indexOf("productoBase.create"), "el alta valida antes de crear");
  assert.match(alta.slice(i - 120, i + 300), /IMPORTE_VARIABLE[\s\S]*status: 400/);
  const edicion = codigoDe("app/api/productos/editar/[id]/route.js");
  const j = edicion.indexOf("validarConfiguracionOperativa(");
  assert.ok(j > 0 && j < edicion.indexOf("editarBase(baseId"), "la edición valida antes de escribir");
});
