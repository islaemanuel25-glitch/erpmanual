// CUÁNTO VALE LO QUE ENTRA Y QUÉ TOTAL SE PROPONE AL RECIBIR (2027-01-01).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/cuentaDelCierre.test.mjs
//
// Las dos reglas puras: `precioDeCompra.js` y `cuentaDelCierre.js`. El camino
// entero, con la base, está en `scripts/pruebas-db/totalCalculado.mjs`.

import { test } from "node:test";
import assert from "node:assert/strict";

import { cuentaDelCierre, textoDeLoQueEntraSinPapel, textoDelTotal } from "@/lib/compras-proveedor/cuentaDelCierre";
import { losDosTotalesDelPapel } from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import { pagoDelCierreEnPantalla, totalAPagarDelComprobante } from "@/lib/compras-proveedor/pagoDelCierre";
import { FALTA_PRECIO, importeDeLoQueEntra, precioDeCompraDeLaLinea, precioEnLaLinea } from "@/lib/compras-proveedor/precioDeCompra";

const PACK = (factor, costo) => ({ factor_pack: factor, precio_costo: costo, unidad_medida: "pack", modoCompraProveedor: "BULTO" });
const PIEZA = { factor_pack: 1, precio_costo: 6000, unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4 };
const FIJA = { ...PIEZA, pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" };
const SOLO_KILOS = { ...PIEZA, pesoReferenciaKg: null, pesoPromedioKg: null };
const AYER = "2026-12-30T10:00:00Z";
const HOY = "2026-12-31T10:00:00Z";
const desde = (...costos) => costos.map(([costo, factorPack = 6]) => ({ costo, factorPack, desde: AYER }));

const importe = (base, linea, entra) =>
  importeDeLoQueEntra(precioDeCompraDeLaLinea({ precio: base.precio_costo, unidad: "BULTO", base, ...linea }), entra);
const pesos = (...args) => importe(...args).centavos / 100;

test("lo que entra por su precio: bultos, unidades, sueltas, kilos y peso fijo", () => {
  const vino = PACK(6, 90000);
  assert.equal(pesos(vino, {}, { cantidad: 12 }), 1080000);
  // La línea por UNIDAD con el precio del pack: 72 botellas no son 72 packs.
  assert.equal(pesos(vino, { unidad: "UNIDAD" }, { cantidad: 72 }), 1080000);
  assert.equal(pesos(vino, { unidad: "UNIDAD", precio: 15000 }, { cantidad: 72 }), 1080000);
  // Las sueltas se pagan, con bultos enteros o sin ninguno.
  assert.equal(pesos(vino, {}, { cantidad: 2, sueltas: 3 }), 225000);
  assert.equal(pesos(vino, {}, { cantidad: 0, sueltas: 3 }), 45000);
  // Por pieza y por kilo: los kilos pesados, o los estimados.
  assert.deepEqual(importe(PIEZA, {}, { cantidad: 10 }), { centavos: 24000000, kilos: 40, estimados: true });
  assert.deepEqual(importe(PIEZA, {}, { cantidad: 10, kilos: 41.5 }), { centavos: 24900000, kilos: 41.5, estimados: false });
  assert.equal(pesos(FIJA, {}, { cantidad: 8 }), 216000);
  // Lo que se recibe solo en kilos ya trae los kilos en la cantidad.
  assert.deepEqual(importe(SOLO_KILOS, { unidad: "UNIDAD" }, { cantidad: 12.5 }), { centavos: 7500000, kilos: 12.5, estimados: false });
});

test("contar cero no suma, aunque haya kilos de antes", () => {
  for (const base of [PACK(6, 90000), PIEZA, FIJA, SOLO_KILOS]) assert.equal(importe(base, {}, { cantidad: 0, kilos: 40 }).centavos, 0);
});

test("el precio es el costo de hoy, salvo que una persona haya escrito otro en el pedido", () => {
  const base = PACK(6, 95000);
  const costo = (linea) => precioDeCompraDeLaLinea({ base, unidad: "BULTO", creada: HOY, costos: desde([90000]), ...linea }).costo;
  assert.equal(costo({ precio: 90000 }), 95000, "lo copió el ERP y después el costo cambió");
  assert.equal(costo({ precio: 15000, unidad: "UNIDAD" }), 95000, "copiado por unidad");
  assert.equal(costo({ precio: 88000 }), 88000, "nunca fue un costo: lo escribió alguien");
  // Si el libro no llega hasta el día del pedido, no se supone.
  assert.equal(costo({ precio: 88000, costos: [] }), 95000);
  assert.equal(costo({ precio: 88000, creada: null }), 95000);
  assert.equal(costo({ precio: null }), 95000);
});

test("sin costo, o sin saber en qué escala está, no se inventa un precio", () => {
  assert.equal(precioDeCompraDeLaLinea({ base: PACK(6, 0), unidad: "BULTO", precio: null }).falta, FALTA_PRECIO.SIN_COSTO);
  // $4.416 escrito en una línea por unidad, contra el pack de 12 a $38.400: ni
  // la unidad ni el bulto lo explican (`escalaDelCosto`).
  const raro = { unidad: "UNIDAD", precio: 4416, creada: HOY, costos: desde([38400, 12]) };
  assert.equal(precioDeCompraDeLaLinea({ base: PACK(12, 38400), ...raro }).falta, FALTA_PRECIO.SIN_ESCALA);
  assert.equal(importe(PACK(12, 38400), raro, { cantidad: 12 }).centavos, null);
});

test("el precio vuelve a la unidad de la línea", () => {
  const de = (unidad) => precioEnLaLinea(precioDeCompraDeLaLinea({ base: PACK(12, 13200), unidad, precio: null }));
  assert.deepEqual([de("BULTO"), de("UNIDAD")], [13200, 1100]);
});

// ── LA CUENTA ENTERA ────────────────────────────────────────────────────────

const linea = (id, producto, base, unidad = "BULTO") => ({ pedidoDetalleId: id, producto, compra: precioDeCompraDeLaLinea({ base, unidad, precio: base.precio_costo }) });
const papel = (id, totalAPagar, filas) => ({ comprobante: { id, totalAPagar }, filas });
const resumen = (cuenta) => [cuenta.propuesto, cuenta.faltan];

test("sin ninguna boleta: todo lo que entra, y lo que no tiene costo se nombra", () => {
  const vino = linea(1, "Vino", PACK(6, 90000));
  const nuevo = linea(2, "Nuevo", PACK(1, 0));
  const con = (recibidos, lineas = [vino, nuevo]) => cuentaDelCierre({ grupos: [], sinComprobante: lineas, entra: { recibidos } });
  assert.deepEqual(resumen(con({ 1: 2 }, [vino])), [18000000, []]);
  assert.deepEqual(resumen(con({ 1: 2, 2: 5 })), [18000000, ["Nuevo"]]);
  // No llegó: no falta su precio, porque no se paga.
  assert.deepEqual(resumen(con({ 1: 2, 2: 0 })), [18000000, []]);
  // Nunca $0.
  assert.equal(con({ 2: 5 }).propuesto, null);
  assert.equal(con({ 1: 0, 2: 0 }).propuesto, null);
});

test("con boletas que traen total no se calcula nada, y lo que llegó sin papel suma lo que entra", () => {
  const con = (sinComprobante, marcadas, recibidos, mas = {}) =>
    cuentaDelCierre({ grupos: [papel(1, 100, [linea(1, "Vino", PACK(6, 90000))])], sinComprobante, marcadas, entra: { recibidos: { 1: 2, ...recibidos }, ...mas } });
  const ver = (c) => [c.sinPapelCentavos, c.propuesto, c.faltan, textoDeLoQueEntraSinPapel(c.sinPapel)];
  const sin = con([], [], {});
  assert.deepEqual([sin.totales, ...ver(sin)], [[100], 0, null, [], ""]);

  const salame = linea(2, "Salame", PIEZA, "UNIDAD");
  const vino = linea(3, "Otro vino", PACK(6, 90000));
  assert.deepEqual(ver(con([salame], [2], { 2: 10 })), [24000000, null, [], "40 kg estimados"]);
  assert.deepEqual(ver(con([salame], [2], { 2: 10 }, { kgRecibidos: { 2: 41 } })), [24600000, null, [], "41 kg"]);
  assert.deepEqual(ver(con([salame], [2], { 2: 0 })), [0, null, [], ""]);
  // Sin marcar no llegó: no suma.
  assert.deepEqual(ver(con([salame], [], { 2: 0 })), [0, null, [], ""]);
  const solo = linea(2, "Queso", SOLO_KILOS, "UNIDAD");
  assert.deepEqual(ver(con([solo], [2], { 2: 12.5 })), [7500000, null, [], "12,5 kg"]);
  assert.deepEqual(ver(con([salame, vino], [2, 3], { 2: 10, 3: 2 }, { sueltas: { 3: 1 } })), [24000000 + 19500000, null, [], "2 bultos, 1 unidad y 40 kg estimados"]);
  // Lo que se compra por unidad no son bultos.
  const unidad = linea(3, "Otro vino", PACK(6, 90000), "UNIDAD");
  assert.deepEqual(ver(con([unidad], [3], { 3: 12 })), [18000000, null, [], "12 unidades"]);
  // Sin precio, la boleta no alcanza: se propone lo que se sabe y se nombra.
  const nuevo = linea(4, "Nuevo", PACK(6, null));
  assert.deepEqual(ver(con([salame, nuevo], [2, 4], { 2: 10, 4: 1 })), [24000000, 24010000, ["Nuevo"], "1 bulto y 40 kg estimados"]);
});

test("varias boletas y una sin total: lo que dicen las otras, más lo recibido de ésa", () => {
  const vino = linea(1, "Vino", PACK(6, 90000));
  const otro = linea(2, "Otro", PACK(1, 1000));
  const con = (filas, recibidos = { 1: 2, 2: 3 }, extra = {}) =>
    cuentaDelCierre({ grupos: [papel(1, 50000, [vino]), papel(2, null, filas)], entra: { recibidos }, ...extra });
  assert.deepEqual(resumen(con([otro])), [5300000, []]);
  // El producto que también está en la boleta con total no se separa.
  assert.deepEqual(resumen(con([otro, { ...vino }])), [5300000, ["Vino"]]);
  assert.deepEqual(resumen(con([otro, { pedidoDetalleId: null, textoCrudo: "ALGO" }])), [5300000, ["ALGO"]]);
  // Lo que no vino y los envases no son un producto que falte.
  assert.deepEqual(resumen(con([otro, { pedidoDetalleId: null, envase: true }, { pedidoDetalleId: null, noVino: true }])), [5300000, []]);
  // Todo de regalo no se paga; parte de regalo no se sabe cuánto.
  assert.deepEqual(resumen(con([{ ...otro, bonificado: true }])), [5000000, []]);
  assert.deepEqual(resumen(con([otro, { ...otro, bonificado: true }])), [5000000, ["Otro"]]);
  // La foto que no se leyó: lo recibido que no está en ningún papel, y lo
  // marcado "Llegó sin papel" aparte, una sola vez.
  const suelto = linea(3, "Suelto", PACK(1, 700));
  assert.deepEqual(resumen(con([], { 1: 2, 3: 10 }, { sinComprobante: [suelto] })), [5700000, []]);
  assert.deepEqual(resumen(con([otro], { 1: 2, 2: 3, 3: 10 }, { sinComprobante: [suelto], marcadas: [3] })), [6000000, []]);
  assert.deepEqual(resumen(con([], { 1: 2 })), [5000000, ["una boleta sin productos leídos"]]);
});

const queNoCierra = (id, dice, suman, filas) => ({ comprobante: { id, totalAPagar: null, noCierra: { dice, suman } }, filas });

test("una boleta que no cierra propone el número que está más cerca de lo recibido", () => {
  const vino = linea(1, "Vino", PACK(6, 90000));
  const con = (dice, suman, recibidos, grupos = []) =>
    resumen(cuentaDelCierre({ grupos: [queNoCierra(1, dice, suman, [vino]), ...grupos], entra: { recibidos } }));
  assert.deepEqual(con(913000, 5679200, { 1: 60 }), [567920000, []]);
  assert.deepEqual(con(913000, 5679200, { 1: 10 }), [91300000, []]);
  // Sin con qué comparar, el impreso: no entró nada, no se sabe la suma, o no se sabe el precio.
  assert.deepEqual(con(913000, 5679200, { 1: 0 }), [91300000, []]);
  assert.deepEqual(con(913000, null, { 1: 60 }), [91300000, []]);
  const sinCosto = cuentaDelCierre({ grupos: [queNoCierra(1, 913000, 5679200, [linea(1, "Nuevo", PACK(1, 0))])], entra: { recibidos: { 1: 5 } } });
  assert.deepEqual(resumen(sinCosto), [91300000, []]);
  // Con otra que cierra se suman; lo que también trae la otra no sirve para comparar.
  assert.deepEqual(con(913000, 5679200, { 1: 60 }, [papel(2, 50000, [linea(2, "Otro", PACK(1, 1000))])]), [572920000, []]);
  const junto = { ...vino, papeles: [{ comprobanteId: 1 }, { comprobanteId: 2 }] };
  const compartida = cuentaDelCierre({ grupos: [queNoCierra(1, 913000, 5679200, [junto]), papel(2, 50000, [])], entra: { recibidos: { 1: 60 } } });
  assert.deepEqual(resumen(compartida), [96300000, []]);
});

test("una boleta que no cierra siempre se confirma, y se puede poner otro total", () => {
  const cuenta = cuentaDelCierre({ grupos: [queNoCierra(1, 913000, 5679200, [linea(1, "Vino", PACK(6, 90000))])], entra: { recibidos: { 1: 60 } } });
  const hoja = (mas) => pagoDelCierreEnPantalla({ ...cuenta, estado: "PENDIENTE", ...mas });
  const sin = hoja({});
  assert.deepEqual([sin.listo, sin.pideTotal, sin.pideConfirmar, sin.calculado, sin.total], [false, true, true, true, 5679200]);
  assert.deepEqual([hoja({ totalConfirmado: 567920000 }).listo, hoja({ totalConfirmado: 567920000 }).totalCentavos], [true, 567920000]);
  assert.equal(hoja({ totalEscrito: "913000", totalConfirmado: 91300000 }).totalCentavos, 91300000);
  const textos = [textoDelTotal(cuenta), textoDelTotal(cuenta, { calculado: false })];
  assert.deepEqual(textos, [
    "La boleta dice $913.000,00 y sus productos suman $5.679.200,00. Mirá la foto y confirmá el total.",
    "La boleta dice $913.000,00 y sus productos suman $5.679.200,00. Calculado: $5.679.200,00.",
  ]);
  const sinSuma = { ...cuenta, noCierran: [{ dice: 913000, suman: null, propone: 913000 }] };
  assert.match(textoDelTotal(sinSuma), /^La boleta dice \$913\.000,00, pero falta un dato de sus productos\./);
});

test("los dos números salen del papel que no cierra, y solo de ése", () => {
  const renglon = (orden, costoFinalRenglon, subtotalImpreso = costoFinalRenglon, extra = {}) =>
    ({ orden, textoCrudo: `P${orden}`, cantidad: 1, netoUnitario: 1, subtotalImpreso, costoFinalRenglon, tipoRenglon: "MERCADERIA", ...extra });
  const p = (estado, totalLeido, lineas) => ({ estado, totalLeido, explicacionLeida: "x", lineas });
  const dos = [renglon(1, 3000000), renglon(2, 2679200)];
  assert.deepEqual(losDosTotalesDelPapel(p("MAL_LEIDO", 913000, dos)), { dice: 913000, suman: 5679200 });
  // Con un costo que falta, los importes impresos, con lo corregido a mano.
  assert.deepEqual(losDosTotalesDelPapel(p("MAL_LEIDO", 913000, [renglon(1, null, 100, { subtotalCorregido: 200 }), renglon(2, 50, 300)])), { dice: 913000, suman: 500 });
  assert.deepEqual(losDosTotalesDelPapel(p("MAL_LEIDO", 913000, [])), { dice: 913000, suman: null });
  for (const otro of [p("CARGADO", 913000, dos), p("SIN_TOTAL", null, dos), p("MAL_LEIDO", null, dos)]) assert.equal(losDosTotalesDelPapel(otro), null);
  // Y ése no dice cuánto se debe, aunque traiga total.
  assert.equal(totalAPagarDelComprobante(p("MAL_LEIDO", 913000, dos)), null);
  assert.equal(totalAPagarDelComprobante(p("CARGADO", 913000, dos)), 913000);
});

test("los textos: de dónde sale, qué falta y el calculado al lado del escrito", () => {
  const sola = (faltan, propuesto = 1000000) => ({ propuesto, faltan, sinBoletas: true, nadaLeido: true });
  assert.equal(textoDelTotal(sola([])), "Calculado con lo que contaste, a tu precio de compra. Si te cobró otra cosa, cambialo.");
  assert.equal(textoDelTotal(sola(["Azúcar", "Yerba"])), "Falta Azúcar y Yerba: no se sabe su precio. Poné el total y confirmalo.");
  assert.equal(textoDelTotal(sola([]), { calculado: false }), "Calculado: $10.000,00.");
  assert.equal(textoDelTotal(sola(["Azúcar"]), { calculado: false }), "Calculado: $10.000,00, sin Azúcar.");
  assert.match(textoDelTotal(sola(["Azúcar"], null)), /^Llegó sin factura\. Escribí .* Azúcar: no se sabe su precio\.$/);
});
