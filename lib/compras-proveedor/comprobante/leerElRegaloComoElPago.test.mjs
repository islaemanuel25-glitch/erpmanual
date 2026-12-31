// EL REGALO EN RENGLÓN APARTE SE LEE COMO EL PAGO DE SU PRODUCTO (2026-12-30).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/leerElRegaloComoElPago.test.mjs
//
// 48 pagas y 12 de regalo de un producto en bultos de 12 entraban como 192: el
// regalo no tiene precio con qué saber en qué viene y sus 12 se leían como 12
// bultos. Todo pasa por `conciliar`, de donde leen la pantalla, "✓ Coincide", el
// cierre y el MCP, y por la cuenta de la siembra del pedido.

import { test } from "node:test";
import assert from "node:assert/strict";

import { CASOS, LINEA, conciliarPagoYRegalo, pagoYRegalo, unidadesDe } from "./pagoYRegalo.fixture.mjs";
import { unidadesFisicasDeLaFactura } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { unidadesDeLosRenglones } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { loQueHayQueSembrar } from "@/lib/compras-proveedor/pedidoDesdeFactura";

const filasDe = (caso, opciones, delPedido) => conciliarPagoYRegalo(pagoYRegalo(caso, opciones), delPedido).grupos.flatMap((g) => g.filas);

for (const caso of CASOS) {
  for (const regaloPrimero of [false, true]) {
    const nombre = `${caso.nombre}, el regalo ${regaloPrimero ? "primero" : "después"}`;
    const { pack = 1 } = caso;

    test(`${nombre}: cada renglón en unidades, y la suma`, () => {
      const filas = filasDe(caso, { regaloPrimero });
      assert.equal(filas.length, 2, "siguen siendo dos renglones");
      const regalo = filas.find((f) => f.bonificado);
      const pago = filas.find((f) => !f.bonificado);
      assert.equal(unidadesFisicasDeLaFactura(regalo), caso.regalo * pack);
      assert.equal(unidadesFisicasDeLaFactura(pago), caso.pagas * pack);
      assert.equal(unidadesDeLosRenglones(filas), unidadesDe(caso));
    });

    test(`${nombre}: el precio del papel no cambia, y el costo sale dividido`, () => {
      const pago = (filas) => filas.find((f) => !f.bonificado);
      const [conRegalo, solo] = [pago(filasDe(caso, { regaloPrimero })), pago(filasDe(caso, { conRegalo: false }))];
      assert.equal(conRegalo.costoFactura, solo.costoFactura, "el del papel es el del renglón pago");
      assert.equal(solo.costoConRegalo, null, "sin regalo no hay nada que dividir");
      const divide = caso.pagas / (caso.pagas + caso.regalo);
      // El centavo que cobra el papel por el regalo también entra, en un bulto de 12.
      const centavo = caso.simbolico ? (0.01 * caso.regalo * 12) / (caso.pagas + caso.regalo) : 0;
      assert.ok(Math.abs(costoQueProponeElPapel(conRegalo) - (solo.costoFactura * divide + centavo)) < 0.01, `${costoQueProponeElPapel(conRegalo)}`);
      const regalo = filasDe(caso, { regaloPrimero }).find((f) => f.bonificado);
      assert.equal(regalo.precio?.precioAEscribir ?? null, null, "y el regalo no propone ninguno");
    });

    test(`${nombre}: el pedido que nace de la factura se siembra con la suma`, () => {
      const base = pagoYRegalo(caso, { regaloPrimero });
      const { analizados } = conciliarPagoYRegalo(base);
      const { aCrear } = loQueHayQueSembrar({ filas: analizados.flatMap((c) => c.lineas), detalles: [] });
      assert.equal(aCrear.length, 1);
      assert.equal(aCrear[0].escalasMezcladas, false);
      const { cantidad, unidad } = aCrear[0];
      assert.equal(Math.round((unidad === "BULTO" ? cantidad * caso.factor : cantidad) * 1e6) / 1e6, unidadesDe(caso));
    });
  }
}

test("un regalo sin pago al lado sigue como antes: sin lectura, en la escala de la línea", () => {
  const base = pagoYRegalo(CASOS[0]);
  base.lineas = base.lineas.filter((l) => l.subtotalImpreso === 0);
  const [fila] = conciliarPagoYRegalo(base).grupos.flatMap((g) => g.filas);
  assert.equal(fila.unidad, null);
  assert.equal(fila.pedidoDetalleId, LINEA);
  assert.equal(unidadesFisicasDeLaFactura(fila), 144, "12 en una línea en bultos de 12, como siempre");
});

test("con dos pagos leídos en escalas distintas no se elige ninguna", () => {
  const base = pagoYRegalo(CASOS[0]);
  const [pago, regalo] = base.lineas;
  const porBulto = { ...pago, id: 9003, orden: 3, cantidad: 5, netoUnitario: 12000, subtotalImpreso: 60000, costoFinalRenglon: 60000, enQueViene: "bulto de 12", unidadElegida: "POR_BULTO" };
  base.lineas = [{ ...pago, unidadElegida: "POR_UNIDAD" }, porBulto, regalo];
  const filas = conciliarPagoYRegalo(base).grupos.flatMap((g) => g.filas);
  assert.equal(filas.find((f) => f.bonificado).unidad, null);
  assert.equal(unidadesDeLosRenglones(filas.filter((f) => !f.bonificado)), 48 + 60, "los dos pagos sí se saben");
});
