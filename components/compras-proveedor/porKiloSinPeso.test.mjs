// LO QUE SOLO SE RECIBE EN KILOS SE DICE EN KILOS, CON PAPEL Y SIN PAPEL (2027-01-01).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/porKiloSinPeso.test.mjs
//
// Un queso por kilo, sin peso por pieza y comprado por bulto: Corregir decía
// "Entra al stock: 5 unidades" y la lista "por unidad", y son 5 kg. Con papel,
// lo mismo cuando el precio daba un salto: "$6.000,00 / u".

import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { filaSinPapel, filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { loQueNoCuadra } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { filasDeLaTabla } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import { filasDelSalame, SALAME } from "./salamePorKilo.fixture.mjs";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";
import TablaDeLaRecepcion from "./TablaDeLaRecepcion.jsx";
import TarjetaLineaFactura from "./TarjetaLineaFactura.jsx";

const queso = (modoCompraProveedor) => ({ ...SALAME, nombre: "Queso", modoCompraProveedor, pesoReferenciaKg: null });
const sinPapel = (modo, contado = null) =>
  filaSinPapel(
    filasDeConciliacion({
      comprobantes: [],
      detalles: aplanarDetalles([{
        id: 1, cantidad: 5, unidad: modo, precioCosto: 6000, cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null,
        motivoPrincipal: null, motivoDetalle: null, producto: { id: 11, baseId: SALAME.id, base: queso(modo) },
      }]),
    }).sinComprobante[0],
    contado
  );
const conPapel = (modo, neto) => filasDelSalame([{ cantidad: 5, pesoKg: 5, neto }], { ficha: queso(modo), pedidas: 5, unidad: modo })[0];

const texto = (el) => renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/\u00a0/g, " ").replace(/\s+/g, " ").replace(/\$ /g, "$");
const enLaTabla = (fila) =>
  texto(React.createElement(TablaDeLaRecepcion, {
    items: filasDeLaTabla({ visibles: [fila] }), sinPapel: fila.sinPapel === true, corregida: () => false, yaRevisada: () => false, onCorregir() {}, onCoincide() {}, ocupadas: {},
  }));
const enLaTarjeta = (fila) => texto(React.createElement(TarjetaLineaFactura, { fila }));

const EN_UNIDADES = /\d unidad|por unidad|la unidad|\/ u(?![a-z])/;

const CASOS = {
  "sin papel": sinPapel,
  "con papel": (modo) => conPapel(modo, 6600),
  "con papel y un salto de precio": (modo) => conPapel(modo, 60000),
};

for (const modo of ["BULTO", "UNIDAD"]) {
  for (const [cual, fila] of Object.entries(CASOS)) {
    test(`queso comprado por ${modo}, ${cual}: dice kilos en la hoja y en la lista`, async () => {
      const f = fila(modo);
      assert.equal(f.recibeEnKilos, true);
      await conLaHoja(f, {}, async (h) => {
        assert.equal(h.entra(), "5 kg");
        assert.doesNotMatch(h.texto(), EN_UNIDADES);
        if (!f.sinPapel) assert.match(h.texto(), /Tenías \$\s?6\.000,00 \/ kg · la factura trae \$\s?[\d.]+,00 \/ kg/);
      });
      const [tabla, tarjeta] = [enLaTabla(f), enLaTarjeta(f)];
      for (const t of [tabla, tarjeta]) {
        assert.match(t, /5 kg/);
        assert.doesNotMatch(t, EN_UNIDADES);
      }
      assert.match(tabla, /por kilo/);
      assert.match(tarjeta, /\/ kg/);
    });

    test(`queso comprado por ${modo}, ${cual}: lo que viaja al servidor no cambia`, async () => {
      for (const contados of [5, 3.5]) {
        const guardados = [];
        await conLaHoja(fila(modo), { onGuardar: (d) => { guardados.push(d); }, onDejarMiPrecio: async () => ({ ok: true }) }, async (h) => {
          await h.contar(contados);
          if (contados < 5) await h.tocar("Faltante");
          const dejar = h.elQueDice("Dejar el que tenía");
          if (dejar) await h.tocar(dejar);
          await h.tocar("✓ Revisado y seguir");
        });
        assert.deepEqual(
          guardados.map((g) => [g.cantidadRecibida, g.unidadesSueltas, g.unidadesFisicas, g.kgRecibidos, g.motivoPrincipal]),
          [[contados, null, contados, null, contados < 5 ? "Faltante" : null]]
        );
      }
    });
  }
}

test("lo que falta, lo que sobra y lo pedido llevan «kg», en la tabla y en la tarjeta", () => {
  for (const [contados, diferencia] of [[6.5, "sobra 1,5 kg"], [3, "falta 2 kg"]]) {
    const f = sinPapel("BULTO", { cantidadRecibida: contados });
    for (const t of [enLaTabla(f), enLaTarjeta(f)]) assert.ok(t.includes(diferencia), t);
  }
  assert.match(enLaTabla(sinPapel("BULTO")), /pediste 5 kg/);
  assert.match(enLaTabla(conPapel("BULTO", 6600)), /pediste 5 kg/);
});

test("la frase del salto habla del kilo, y de la unidad en lo que no es por kilo", () => {
  assert.match(loQueNoCuadra(conPapel("BULTO", 60000)).texto, /^El papel cobra \$\s?60\.000,00 el kilo y vos lo tenés a /);
  const [suelto] = filasDelSalame([{ cantidad: 5, neto: 60000 }], { ficha: { ...queso("BULTO"), unidad_medida: "unidad" }, pedidas: 5 });
  assert.match(loQueNoCuadra(suelto).texto, /^El papel cobra \$\s?60\.000,00 la unidad y vos la tenés a /);
});
