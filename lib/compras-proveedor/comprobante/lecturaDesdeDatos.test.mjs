// Candados de la lectura que llega estructurada por el MCP, sin base.
//
// Lo que se ejerce contra Postgres —que prepare, que no duplique, que no llame
// a Gemini, que no mueva nada, que no se confirme con un renglón sin producto—
// lo ejercía scripts/mcp/probarMcpContraBase.mjs (borrado el 2026-12-10: no
// corría en `test:db` ni en CI; lo que corre hoy está en
// scripts/pruebas-db/mcpComprasYRecepcion.mjs). Acá van las cuentas puras: si
// la factura cierra, cómo se reparte el pie en el costo de cada renglón, qué
// identidad sale del número y qué renglones frenan la confirmación.
//
// Los renglones del #910 son los del pedido de producción del 2026-12-04, con
// el precio del papel tal cual (no el que quedó multiplicado en el pedido).

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cierreDeLosDatos,
  costosFinalesDeLosDatos,
  lecturaDesdeDatos,
  numeroDelComprobante,
  renglonesSinProductoDelMcp,
  MODELO_MCP,
} from "./lecturaDesdeDatos.js";

const RENGLONES_910 = [
  { descripcion: "Dover Rojo", cantidad: 50, enQueViene: "bulto", unidadesPorBulto: 10, precioUnitario: 8700, subtotal: 435000 },
  { descripcion: "OCB Negro", cantidad: 5, enQueViene: "bulto", unidadesPorBulto: 25, precioUnitario: 17400, subtotal: 87000 },
  { descripcion: "Papel Cellulosa Zeus", cantidad: 3, enQueViene: "bulto", unidadesPorBulto: 25, precioUnitario: 11500, subtotal: 34500 },
  { descripcion: "Milenio uva", cantidad: 25, enQueViene: "bulto", unidadesPorBulto: 10, precioUnitario: 18000, subtotal: 450000 },
  { descripcion: "Chester 20 común", cantidad: 5, enQueViene: "bulto", unidadesPorBulto: 10, precioUnitario: 46500, subtotal: 232500 },
  { descripcion: "Tabaco Pacha Mama", cantidad: 6, enQueViene: "bulto", unidadesPorBulto: 5, precioUnitario: 31250, subtotal: 187500 },
];
const factura910 = (cambios = {}) => ({ tipo: "B", numero: "0003-00012345", total: 1426500, renglones: RENGLONES_910, ...cambios });

test("EL #910 CIERRA CONTRA LA FACTURA: los seis renglones suman el total y no hay renglón que no dé su cuenta", () => {
  const c = cierreDeLosDatos(factura910());
  assert.equal(c.cierra, true, c.porque);
  assert.equal(c.sumaRenglones, 1426500);
  assert.equal(c.calculado, 1426500);
  assert.equal(c.diferencia, 0);
  assert.deepEqual(c.renglonesSinCuenta, []);
  assert.equal(c.porque, null);
});

test("UNA FACTURA QUE NO CIERRA DICE POR CUÁNTO Y CUÁL RENGLÓN MIRAR PRIMERO", () => {
  // El error de producción: el subtotal de Dover multiplicado por el factor.
  const renglones = RENGLONES_910.map((r, i) => (i === 0 ? { ...r, subtotal: 4350000 } : r));
  const c = cierreDeLosDatos(factura910({ renglones }));
  assert.equal(c.cierra, false);
  assert.equal(c.diferencia, 3915000);
  assert.deepEqual(
    c.renglonesSinCuenta.map((x) => x.renglon),
    [1]
  );
  assert.match(c.porque, /no cierra por 3915000/);
  assert.match(c.porque, /el renglón 1,/);

  // Sin renglón culpable, lo que falta está en el pie.
  const sinPercepcion = cierreDeLosDatos(factura910({ total: 1440000 }));
  assert.equal(sinPercepcion.cierra, false);
  assert.match(sinPercepcion.porque, /falte un renglón, un impuesto o una percepción/);
});

test("EL CIERRE CUENTA EL PIE: IVA, interno, percepciones y otros; y la tolerancia es la de la recepción", () => {
  const datos = {
    total: 1331,
    impuestos: { iva: 210, percepciones: [{ nombre: "Perc. IIBB", importe: 21 }] },
    renglones: [
      { descripcion: "A", cantidad: 5, precioUnitario: 200, subtotal: 1000 },
      { descripcion: "B", cantidad: 1, precioUnitario: 100, subtotal: 100 },
    ],
  };
  assert.equal(cierreDeLosDatos(datos).cierra, true);
  assert.deepEqual(cierreDeLosDatos(datos).impuestos, { iva: 210, impuestoInterno: 0, percepciones: 21, otros: 0 });
  // Dentro de la tolerancia (un peso) cierra; afuera no.
  assert.equal(cierreDeLosDatos({ ...datos, total: 1331.99 }).cierra, true);
  assert.equal(cierreDeLosDatos({ ...datos, total: 1333 }).cierra, false);
  // Sin total, sin renglones o sin subtotal no hay con qué cerrar.
  assert.match(cierreDeLosDatos({ ...datos, total: 0 }).porque, /Falta el total/);
  assert.match(cierreDeLosDatos({ ...datos, renglones: [] }).porque, /ningún renglón/);
  const sinSubtotal = cierreDeLosDatos({ ...datos, renglones: [datos.renglones[0], { descripcion: "B", cantidad: 1 }] });
  assert.equal(sinSubtotal.cierra, false);
  assert.deepEqual(sinSubtotal.renglonesSinSubtotal, [2]);
});

test("EL COSTO DE CADA RENGLÓN LLEVA TODO LO DE LA BOLETA Y LA SUMA DA EL TOTAL EXACTO", () => {
  // IVA por renglón cuando cada uno trae su alícuota y explica el pie; la
  // percepción, repartida por importe.
  const conAlicuota = {
    total: 1331,
    impuestos: { iva: 210, percepciones: [{ nombre: "Perc. IIBB", importe: 21 }] },
    renglones: [
      { descripcion: "A", subtotal: 1000, alicuotaIva: 21 },
      { descripcion: "B", subtotal: 100, alicuotaIva: 0 },
    ],
  };
  const c1 = costosFinalesDeLosDatos(conAlicuota);
  assert.deepEqual(c1, [122909, 10191]);
  assert.equal(c1.reduce((a, b) => a + b, 0), 133100);

  // Sin alícuota por renglón, el IVA del pie se reparte por importe.
  const sinAlicuota = { ...conAlicuota, renglones: conAlicuota.renglones.map(({ alicuotaIva, ...r }) => r) };
  const c2 = costosFinalesDeLosDatos(sinAlicuota);
  assert.deepEqual(c2, [121000, 12100]);
  assert.equal(c2.reduce((a, b) => a + b, 0), 133100);

  // El interno que trae el renglón es de él, no se reparte.
  const conInterno = {
    total: 1300,
    impuestos: { impuestoInterno: 200 },
    renglones: [
      { descripcion: "Cigarrillos", subtotal: 1000, impuestoInterno: 200 },
      { descripcion: "Encendedor", subtotal: 100 },
    ],
  };
  assert.deepEqual(costosFinalesDeLosDatos(conInterno), [120000, 10000]);

  // Los centavos que no se dividen parejo no se pierden.
  const impar = { total: 100, renglones: [1, 2, 3].map((i) => ({ descripcion: String(i), subtotal: 30 })) };
  assert.equal(costosFinalesDeLosDatos(impar).reduce((a, b) => a + b, 0), 10000);
});

test("LA LECTURA TIENE LA FORMA DE LA DE GEMINI, Y EL CÓDIGO DE BARRAS NO ENTRA COMO CÓDIGO DEL PROVEEDOR", () => {
  const l = lecturaDesdeDatos({
    tipo: "A",
    numero: "0003-00012345",
    total: 1331,
    impuestos: { iva: 210, percepciones: [{ nombre: "Perc. IIBB", importe: 21 }] },
    renglones: [
      { codigoProveedor: "X1", codigoBarra: "7790000000001", descripcion: "Dover", cantidad: 5, enQueViene: "bulto", unidadesPorBulto: 10, precioUnitario: 200, subtotal: 1000, alicuotaIva: 21 },
      { codigoBarra: "7790000000002", descripcion: "Otro", cantidad: 1, enQueViene: "unidad", precioUnitario: 100, subtotal: 100, alicuotaIva: 0 },
    ],
  });
  assert.equal(l.modelo, MODELO_MCP);
  assert.deepEqual(l.identidad, { tipo: "A", puntoVenta: "0003", numero: "00012345", fecha: null, cuit: null, cae: null });
  assert.equal(l.lineas[0].codigoProveedor, "X1");
  // El motor busca los códigos del proveedor también por terminación: un
  // código de barras ahí coincidiría con lo que no es.
  assert.equal(l.lineas[1].codigoProveedor, null);
  assert.equal(l.lineas[0].enQueViene, "bulto de 10");
  assert.equal(l.lineas[0].netoUnitario, 200);
  assert.equal(l.lineas[0].subtotalImpreso, 1000);
  assert.equal(l.lineas[0].costoFinal, 1229.09);
  assert.equal(l.lineas[1].costoFinal, 101.91);
  assert.equal(l.lineasEnElPapel, 2);
  assert.equal(l.hayTotalImpreso, true);
  assert.equal(l.pie.total, 1331);
  assert.equal(l.consumo.costoMicroUsd, 0);
  // Un subtotal negativo es un descuento, no mercadería.
  const conDescuento = lecturaDesdeDatos({ numero: "1-1", total: 90, renglones: [{ descripcion: "A", subtotal: 100 }, { descripcion: "Bonif.", subtotal: -10 }] });
  assert.equal(conDescuento.lineas[1].tipo, "DESCUENTO");
});

test("EL NÚMERO DEL COMPROBANTE: EL FISCAL SE PARTE, EL QUE NO ES FISCAL VA TAL CUAL, Y NINGUNO SE COMPLETA", () => {
  // Fiscal: se parte en punto de venta y número, sin agregar ceros.
  assert.deepEqual(numeroDelComprobante({ numero: "0003-00012345" }), { puntoVenta: "0003", numero: "00012345" });
  assert.deepEqual(numeroDelComprobante({ numero: "A 3 - 12345" }), { puntoVenta: "3", numero: "12345" });
  assert.deepEqual(numeroDelComprobante({ puntoVenta: "3", numero: "12345" }), { puntoVenta: "3", numero: "12345" });
  // No fiscal: entero, recortando solo los bordes.
  assert.deepEqual(numeroDelComprobante({ numero: "  N° 456 " }), { puntoVenta: null, numero: "N° 456" });
  assert.deepEqual(numeroDelComprobante({ numero: "R-0012" }), { puntoVenta: null, numero: "R-0012" });
  assert.deepEqual(numeroDelComprobante({ numero: "12345" }), { puntoVenta: null, numero: "12345" });
  assert.deepEqual(numeroDelComprobante({ numero: "Remito 12-345" }), { puntoVenta: null, numero: "Remito 12-345" });
  // Vacío solo sin número.
  assert.deepEqual(numeroDelComprobante({ numero: "   " }), { puntoVenta: null, numero: null });
  assert.deepEqual(numeroDelComprobante({}), { puntoVenta: null, numero: null });
});

test("UN NÚMERO NO FISCAL LLEGA A LA LECTURA TAL CUAL: EL CONTRATO NO LO DESCARTA EN ESTE CAMINO", () => {
  const l = lecturaDesdeDatos({ numero: " N° 456 ", total: 100, renglones: [{ descripcion: "A", cantidad: 1, precioUnitario: 100, subtotal: 100 }] });
  assert.equal(l.identidad.numero, "N° 456");
  assert.equal(l.identidad.puntoVenta, null);
  const f = lecturaDesdeDatos({ numero: "0003-00012345", total: 100, renglones: [{ descripcion: "A", cantidad: 1, precioUnitario: 100, subtotal: 100 }] });
  assert.deepEqual([f.identidad.puntoVenta, f.identidad.numero], ["0003", "00012345"]);
});

test("FRENAN LA CONFIRMACIÓN SOLO LOS RENGLONES DE MERCADERÍA SIN PRODUCTO DE UN PAPEL DEL MCP", () => {
  const linea = (orden, cambios = {}) => ({ orden, textoCrudo: `R${orden}`, tipoRenglon: "MERCADERIA", noVino: false, productoLocalId: null, ...cambios });
  const facturas = [
    {
      id: 1,
      modeloLectura: MODELO_MCP,
      lineas: [
        linea(1, { productoLocalId: 9 }),
        linea(2),
        linea(3, { noVino: true }),
        linea(4, { tipoRenglon: "DESCUENTO" }),
        linea(5, { tipoRenglon: null }),
      ],
    },
    // Lo cargado desde el ERP se cierra como siempre: no se toca.
    { id: 2, modeloLectura: "gemini-2.5-flash", lineas: [linea(1)] },
  ];
  assert.deepEqual(renglonesSinProductoDelMcp(facturas), [
    { comprobanteId: 1, orden: 2, descripcion: "R2" },
    { comprobanteId: 1, orden: 5, descripcion: "R5" },
  ]);
  assert.deepEqual(renglonesSinProductoDelMcp([]), []);
  assert.deepEqual(renglonesSinProductoDelMcp(undefined), []);
});
