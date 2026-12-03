// LA VENTA CORREGIDA SE GUARDA CON LA MISMA CUENTA QUE LA CAJA (2026-12-03).
//
// Hasta este día "Corregir venta" (la corrección completa) dejaba plata mal
// anotada de dos maneras, las dos medidas contra Postgres local con ventas
// hechas por la caja y corregidas por su ruta:
//   · con descuento: la pantalla no manda el descuento, así que la ruta lo
//     tomaba como cero, lo BORRABA de la venta y el total subía al subtotal; y
//     si un cliente sí lo mandaba, guardaba la ganancia sin restarlo (1.302 en
//     vez de 802 sobre 7.200 cobrados y 6.398 de costo);
//   · con recargo: el total se guardaba sin recargo pero el recargo de antes
//     (660 sobre un total de 5.400) quedaba en la venta.
//
// Los números de estos candados son los de esa siembra: Chester 5.300 (costo
// 4.998), Coca 3.500 (2.600), Yerba 4.200 (3.000), Galletitas 1.200 (700);
// crédito con 10 % de recargo y 6 % de comisión. Las líneas comerciales traen
// lo que `cuentaDeLaVentaCorregida` lee de `planConsumoVenta` —`tipo`,
// `subtotal`, `costoLinea`— y los pagos se resuelven con `resolverTenders`,
// como en la ruta.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cuentaDeLaVentaCorregida } from "./motorCorreccion.js";
import { resolverTenders } from "./modalidadesDeMedio.js";
import { prepararCambiosSimple } from "./correccion.js";
import { normalizarRecargos } from "../recargos-pago/recargoPago.js";

const sinComentarios = (ruta) => readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

// Lo que devuelve `recargosDelLocal` para el local de la siembra (filas de
// `RecargoPagoLocal`), y las comisiones del grupo.
const RECARGOS = normalizarRecargos([{ medio: "CREDITO", porcentaje: 10 }]);
const COMISIONES = { DEBITO: 2, CREDITO: 6, MERCADOPAGO: 4 };

const FICHA = { chester: [5300, 4998], coca: [3500, 2600], yerba: [4200, 3000], galletitas: [1200, 700] };
const lineas = (...items) => items.map(([nombre, cantidad]) => ({
  tipo: "NORMAL", subtotal: FICHA[nombre][0] * cantidad, costoLinea: FICHA[nombre][1] * cantidad,
}));

function corregir({ lineas: ls, descuento = 0, pagos }) {
  const r = resolverTenders({ medios: [], pagos, recargosPorMedio: RECARGOS, comisionPctPorMedio: COMISIONES });
  assert.equal(r.ok, true, r.error);
  return cuentaDeLaVentaCorregida({ lineasComerciales: ls, descuento, tenders: r.tenders });
}

// La regla, dicha una vez: la ganancia neta es lo cobrado − la comisión − el
// costo, con el descuento ya restado; y el total es subtotal − descuento + recargo.
function cierra(c) {
  assert.equal(c.error, undefined, c.error);
  assert.equal(Math.round((c.subtotal - c.descuento + c.recargoPagoImporte) * 100), Math.round(c.total * 100), "total = subtotal − descuento + recargo");
  assert.equal(Math.round((c.total - c.derivado.comisionBancaria - c.costoTotal) * 100), Math.round(c.gananciaNeta * 100), "ganancia neta = cobrado − comisión − costo");
  assert.equal(Math.round((c.totalAntesRecargo - c.costoTotal) * 100), Math.round(c.gananciaBruta * 100), "ganancia bruta = cobrado sin recargo − costo");
}

test("con descuento: se conserva y la ganancia lo descuenta", () => {
  const c = corregir({ lineas: lineas(["chester", 1], ["yerba", 1], ["galletitas", 1]), descuento: 500, pagos: [{ medio: "EFECTIVO", monto: 10200 }] });
  cierra(c);
  assert.equal(c.descuento, 500);
  assert.equal(c.total, 10200);
  assert.equal(c.gananciaNeta, 1502);
  assert.equal(c.recargoPagoImporte, 0);
});

test("el caso que guardaba 1.302: 7.200 cobrados y 6.398 de costo dan 802", () => {
  const c = corregir({ lineas: lineas(["chester", 1], ["galletitas", 2]), descuento: 500, pagos: [{ medio: "EFECTIVO", monto: 7200 }] });
  cierra(c);
  assert.equal(c.gananciaNeta, 802);
  assert.equal(c.gananciaBruta, 802);
});

test("con recargo: se recalcula sobre lo corregido y entra en el total", () => {
  const c = corregir({ lineas: lineas(["yerba", 1], ["galletitas", 1]), pagos: [{ medio: "CREDITO", monto: 5940 }] });
  cierra(c);
  assert.equal(c.recargoPagoPct, 10);
  assert.equal(c.recargoPagoImporte, 540);
  assert.equal(c.recargoPagoMedio, "CREDITO");
  assert.equal(c.total, 5940);
  assert.equal(c.derivado.comisionBancaria, 356.4, "la comisión, sobre lo cobrado con recargo, como en la caja");
  assert.equal(c.gananciaNeta, 1883.6);
  assert.equal(c.gananciaBruta, 1700, "la bruta no cuenta el recargo");
});

test("con descuento y recargo: el recargo va sobre lo que queda después del descuento", () => {
  const c = corregir({ lineas: lineas(["chester", 1], ["coca", 2]), descuento: 500, pagos: [{ medio: "CREDITO", monto: 12980 }] });
  cierra(c);
  assert.equal(c.totalAntesRecargo, 11800);
  assert.equal(c.recargoPagoImporte, 1180);
  assert.equal(c.total, 12980);
});

test("los pagos tienen que sumar el total CON recargo: el total viejo, sin él, no pasa", () => {
  const c = corregir({ lineas: lineas(["yerba", 1], ["galletitas", 1]), pagos: [{ medio: "CREDITO", monto: 5400 }] });
  assert.equal(c.code, "pagos_invalidos");
});

test("de crédito a efectivo: el recargo queda en cero y sin medio", () => {
  const c = corregir({ lineas: lineas(["coca", 1], ["galletitas", 1]), pagos: [{ medio: "EFECTIVO", monto: 4700 }] });
  cierra(c);
  assert.equal(c.recargoPagoImporte, 0);
  assert.equal(c.recargoPagoPct, 0);
  assert.equal(c.recargoPagoMedio, null);
  assert.equal(c.total, 4700);
  assert.equal(c.derivado.comisionBancaria, 0);
});

test("de efectivo a crédito: aparece el recargo del crédito", () => {
  const c = corregir({ lineas: lineas(["yerba", 1], ["galletitas", 1]), pagos: [{ medio: "CREDITO", monto: 5940 }] });
  cierra(c);
  assert.equal(c.recargoPagoImporte, 540);
  assert.equal(c.total, 5940);
});

test("sin descuento ni recargo: el total es el subtotal", () => {
  const c = corregir({ lineas: lineas(["coca", 1]), pagos: [{ medio: "EFECTIVO", monto: 3500 }] });
  cierra(c);
  assert.equal(c.total, 3500);
  assert.equal(c.totalAntesRecargo, 3500);
  assert.equal(c.gananciaNeta, 900);
});

test("un descuento más grande que la mercadería corregida no se guarda", () => {
  const c = corregir({ lineas: lineas(["galletitas", 1]), descuento: 1500, pagos: [{ medio: "EFECTIVO", monto: 1 }] });
  assert.equal(c.code, "descuento_excede");
});

// ── El camino: la ruta, la revisión y la pantalla usan esta cuenta ─────────

test("corregir guarda la cuenta entera y el descuento de la venta, no el del cuerpo", () => {
  const ruta = sinComentarios("app/api/pos-ventas/venta/[id]/corregir/route.js");
  assert.match(ruta, /cuentaDeLaVentaCorregida\(\{ lineasComerciales, descuento, tenders: resolucion\.tenders \}\)/);
  assert.match(ruta, /const descuento = round2\(Number\(venta\.descuento \|\| 0\)\)/);
  assert.doesNotMatch(ruta, /body\.descuento/, "el descuento volvió a salir del cuerpo, que la pantalla no manda");
  assert.match(ruta, /resolverTenders\(\{/);
  for (const campo of [
    "totalAntesRecargo", "recargoPagoPct", "recargoPagoImporte", "recargoPagoMedio",
    "recargoPagoMedioCobroLocalId", "recargoPagoMedioNombre", "recargoPagoModalidadId", "recargoPagoModalidadNombre",
  ]) {
    assert.match(ruta, new RegExp(`${campo}: cuenta\\.${campo},`), `la cabecera no guarda ${campo} de la cuenta nueva`);
  }
  assert.match(ruta, /const \{ costoTotal, gananciaBruta, gananciaNeta \} = cuenta;/);
});

test("la revisión muestra el mismo total: el descuento de la venta y el recargo de los pagos", () => {
  const ruta = sinComentarios("app/api/pos-ventas/venta/[id]/revisar/route.js");
  assert.match(ruta, /descuento: Number\(venta\.descuento \|\| 0\), condiciones: resolucion\.tenders/);
  assert.doesNotMatch(ruta, /body\.descuento/);
});

test("la pantalla arma el total con el paso de la caja, para que los pagos sumen lo que espera la ruta", () => {
  const editor = sinComentarios("components/reportes-ventas/EditorVentaCorreccion.jsx");
  // Desde 2026-12-03 la condición de cada pago sale de `resolverTenders` sobre
  // los medios de la caja (`condicionesDeLaCorreccion`), no de `condicionLegacy`:
  // con modalidad elegida, el recargo es el de la modalidad.
  assert.match(editor, /recargoYTotal\(baseCorregida, condicionesDeLaCorreccion\(pagos, contextoCobro\)\)/);
  assert.doesNotMatch(editor, /condicionLegacy\(/);
  assert.match(editor, /totalCentDeLineas\(lineas, aCent\(descuentoVenta\)\)/);
  assert.match(editor, /const totalCent = aCent\(cuentaNueva\.total\)/);
  const editar = sinComentarios("app/api/pos-ventas/venta/[id]/editar/route.js");
  assert.match(editar, /recargosPorMedio: await recargosDelLocal\(prisma, venta\.localId\)/);
  assert.match(editar, /medios: await mediosDelLocal\(prisma, \{ localId: venta\.localId, grupoId: await getGrupoIdDeLocal\(venta\.localId\) \}\)/);
});

// ── La corrección simple no toca importes ──────────────────────────────────

test("la corrección simple rechaza cualquier importe", () => {
  const venta = { clienteId: null, observaciones: null, referenciaInterna: null };
  for (const campo of ["total", "subtotal", "descuento", "recargoPagoImporte", "gananciaNeta", "comisionBancaria", "pagos"]) {
    const r = prepararCambiosSimple({ motivo: "x", version: 0, [campo]: 1 }, venta);
    assert.equal(r.code, "campos_no_permitidos", campo);
  }
  const ok = prepararCambiosSimple({ motivo: "x", version: 0, observaciones: "una nota" }, venta);
  assert.deepEqual(Object.keys(ok.cambios), ["observaciones"]);
});

test("y su ruta escribe solo esos cambios, la versión y la marca de corregida", () => {
  const ruta = sinComentarios("app/api/pos-ventas/corregir-simple/[id]/route.js");
  const bloque = ruta.match(/tx\.venta\.updateMany\(\{[\s\S]*?data: \{([\s\S]*?)\},\s*\}\);/);
  assert.ok(bloque, "no se encontró la escritura de la venta");
  const claves = bloque[1].split(",").map((s) => s.trim().split(":")[0].trim()).filter(Boolean);
  assert.deepEqual(claves, ["...prep.cambios", "version", "corregida", "ultimaCorreccionId"]);
});
