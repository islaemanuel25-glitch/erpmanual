// UN PRESUPUESTO DE DYSSA NO SE LEE CON LA RECETA DE SUS FACTURAS.
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/comprobante/lector/dyssaPresupuesto893.test.mjs
//
// ── EL CASO, DE PRODUCCIÓN (Emanuel, 2026-12-03) ─────────────────────────
//
// Pedido #893 "Llegó sin pedido", comprobante 131, una hoja y nueve renglones.
// El papel es un PRESUPUESTO tipo X —venta sin IVA— y Flash lo leyó con la
// explicación de las facturas de DYSSA: le sumó el 21 % a cada renglón y dejó
// afuera el impuesto interno. La pantalla dijo "No cierra por $65.400,30: los
// costos de los productos suman $638.257,77 y el papel dice $572.857,47".
//
// Columnas: Cantidad (unidades) | Pr Unit S/Desc | Desc % | Imp Int (por
// unidad) | Importe. Importe = cantidad × precio × (1 − desc), sin IVA. Suma de
// importes 527.447,22, más el «Impuesto Interno» del pie 45.410,24 —cantidad ×
// Imp Int de cada renglón— da 572.857,46 contra 572.857,47 impreso.
//
// ── DE DÓNDE SALE CADA DATO ───────────────────────────────────────────────
//
// Código, descripción, cantidad, precio, importe y descuento de cada renglón,
// el total y el interno del pie: lo guardado en producción (`ComprobanteLinea`
// del comprobante 131, leído el 2026-12-03, solo lectura). El Imp Int por
// unidad lo verificó Emanuel contra la foto: el lector no lo devolvía porque el
// esquema no lo pedía, y desde este arreglo lo pide. Los costos de Flash NO se
// guardaron —el papel quedó sin cerrar—: acá van como importe × 1,21, que es lo
// que hizo según la explicación que aplicó. La suma da $638.211,14 y no los
// $638.257,77 de la pantalla; lo que afirma este candado es que con IVA no
// cierra y sin IVA sí, no el número exacto de Flash.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { normalizarLectura } from "./contrato.js";
import { pasarPorLaPuerta, ESTADO } from "./puerta.js";
import {
  costosPorLaFormaQueCierra,
  verificarLecturaInterpretada,
  FORMA_DEL_IVA,
  esquemaInterpretado,
  instruccionesInterpretadas,
} from "./lecturaInterpretada.js";
import { juntarElMismoProducto } from "../juntarElMismoProducto.js";

const alCentavo = (n) => Math.round(n * 100) / 100;
const conIva = (importe) => alCentavo(importe * 1.21);

// Los nueve renglones, en el orden del papel. `detalle` es el `pedidoDetalleId`
// al que se vinculó cada uno en producción; el SUSSEX quedó sin vincular.
const RENGLONES = [
  { codigoProveedor: "90000005688", descripcion: "SUSSEX RC CLASICO MAS BLANCO 50X3X10", cantidad: 50, precioImpreso: 1849.48, importeImpreso: 92474.25, detalle: null },
  { codigoProveedor: "50000010027", descripcion: "AMARGO OBRERO 19 950MLX12", cantidad: 36, precioImpreso: 3414.92, importeImpreso: 122937.21, internoUnitario: 585.61, detalle: 4339 },
  { codigoProveedor: "5000013909", descripcion: "1882 FERNET CON COLA S/TACC 473MLX6X4", cantidad: 4, precioImpreso: 10422.77, importeImpreso: 41691.08, internoUnitario: 532.07, detalle: 4340 },
  { codigoProveedor: "5000013179", descripcion: "GANCIA AMERICANO 950MLX12", cantidad: 12, precioImpreso: 5393.97, importeImpreso: 64727.69, internoUnitario: 925, detalle: 4341 },
  { codigoProveedor: "1000043316", descripcion: "PREFERIDO PAN RALLADO 500GRX20", cantidad: 20, precioImpreso: 1548.04, importeImpreso: 30960.75, detalle: 4342 },
  { codigoProveedor: "1000043311", descripcion: "GALLO ARROZ PARBOIL BOLSA 500GRX10", cantidad: 10, precioImpreso: 1143.4, importeImpreso: 11434.02, detalle: 4343 },
  { codigoProveedor: "31100001030", descripcion: "DURACELL PILA ALC AAA x 12 TIRA - COD NUEVO", cantidad: 4, precioImpreso: 13120.91, importeImpreso: 52483.65, detalle: 4344 },
  { codigoProveedor: "31100001028", descripcion: "DURACELL PILA ALCALINA AA TIRA X 12", cantidad: 4, precioImpreso: 13120.91, importeImpreso: 52483.65, detalle: 4345 },
  { codigoProveedor: "5000013179", descripcion: "(P) GANCIA AMERICANO 950MLX12", cantidad: 12, precioImpreso: 5393.97, bonificacion: 10, importeImpreso: 58254.92, internoUnitario: 925, detalle: 4341 },
];
const PIE = { total: 572857.47, interno: 45410.24 };

/** Lo que devolvió Flash, con el IVA que le sumó a cada renglón. */
const leer = (costo = (r) => conIva(r.importeImpreso)) =>
  normalizarLectura(
    {
      identidad: {},
      lineas: RENGLONES.map(({ detalle, ...r }) => ({ ...r, enQueViene: "unidades", costoFinal: costo(r), tipo: "MERCADERIA" })),
      pie: PIE,
      hayTotalImpreso: true,
      lineasEnElPapel: 9,
      explicacion: "Se ingresa la mercadería con sus importes unitarios netos expresados sin IVA.",
    },
    { interpretada: true }
  );

const costoDe = (lectura, descripcion) => lectura.lineas.find((l) => l.descripcion === descripcion).costoFinal;

test("LA CAUSA: con el IVA de la receta de las facturas, el papel no cierra", () => {
  const conLaReceta = { lineas: RENGLONES.map((r) => ({ ...r, subtotalImpreso: r.importeImpreso, costoFinal: conIva(r.importeImpreso) })), pie: PIE, hayTotalImpreso: true };
  const v = verificarLecturaInterpretada(conLaReceta);
  assert.equal(v.cierra, false);
  assert.ok(Math.abs(v.diferenciaCentavos) > 6000000, "más de $60.000 de diferencia, como en la pantalla");
  // Y con el interno además del IVA, tampoco: no es que solo faltaba el interno.
  const conTodo = {
    ...conLaReceta,
    lineas: conLaReceta.lineas.map((l) => ({ ...l, costoFinal: alCentavo(l.costoFinal + l.cantidad * (l.internoUnitario ?? 0)) })),
  };
  assert.equal(verificarLecturaInterpretada(conTodo).cierra, false);
});

test("CIERRA CON UN CENTAVO: el importe es el costo, más el interno por unidad, sin IVA", () => {
  const l = leer();
  const v = verificarLecturaInterpretada(l);
  assert.equal(v.cierra, true);
  assert.equal(v.sumaCentavos, 57285746, "527.447,22 de importes + 45.410,24 de interno");
  assert.ok(Math.abs(v.diferenciaCentavos) <= 1, `diferencia ${v.diferenciaCentavos} centavos`);
  assert.deepEqual(l.formaQueCerro, { iva: FORMA_DEL_IVA.EN_EL_IMPORTE, conInterno: true, delPie: [] });
  assert.equal(pasarPorLaPuerta({ lectura: l, receta: { interpretada: true, explicacion: null, tipoComprobante: null } }).estado, ESTADO.CARGADO);
});

test("CONTRAPRUEBA: si se vuelve a sumar el IVA, el candado se pone rojo", () => {
  const l = leer();
  for (const r of RENGLONES) {
    assert.notEqual(costoDe(l, r.descripcion), conIva(r.importeImpreso), `«${r.descripcion}» no lleva IVA`);
  }
  // Los costos con IVA, puestos a mano sobre la lectura que cerró, no cierran.
  const conIvaOtraVez = { ...l, lineas: l.lineas.map((x) => ({ ...x, costoFinal: alCentavo(x.costoFinal + x.subtotalImpreso * 0.21) })) };
  assert.equal(verificarLecturaInterpretada(conIvaOtraVez).cierra, false);
});

test("EL COSTO DE CADA RENGLÓN: importe + cantidad × Imp Int", () => {
  const l = leer();
  assert.equal(costoDe(l, "AMARGO OBRERO 19 950MLX12"), 144019.17, "122.937,21 + 36 × 585,61");
  assert.equal(costoDe(l, "1882 FERNET CON COLA S/TACC 473MLX6X4"), 43819.36, "41.691,08 + 4 × 532,07");
  assert.equal(costoDe(l, "GANCIA AMERICANO 950MLX12"), 75827.69, "64.727,69 + 12 × 925");
  assert.equal(costoDe(l, "(P) GANCIA AMERICANO 950MLX12"), 69354.92, "58.254,92 + 12 × 925: el interno sin descuento");
  assert.equal(costoDe(l, "PREFERIDO PAN RALLADO 500GRX20"), 30960.75);
  assert.equal(costoDe(l, "GALLO ARROZ PARBOIL BOLSA 500GRX10"), 11434.02);
  assert.equal(costoDe(l, "DURACELL PILA ALC AAA x 12 TIRA - COD NUEVO"), 52483.65, "sin IVA");
  assert.equal(costoDe(l, "DURACELL PILA ALCALINA AA TIRA X 12"), 52483.65, "sin IVA");
  assert.equal(costoDe(l, "SUSSEX RC CLASICO MAS BLANCO 50X3X10"), 92474.25, "sin IVA");
});

test("POR PACK: Amargo, Pan rallado, Arroz y Fernet, con las unidades del pack del ERP", () => {
  const l = leer();
  // Las unidades del pack son las del producto del ERP: x12, x20, x10, y el
  // Fernet viene en "unidades" que ya son packs de 6.
  assert.equal(alCentavo(costoDe(l, "AMARGO OBRERO 19 950MLX12") / (36 / 12)), 48006.39);
  assert.equal(alCentavo(costoDe(l, "PREFERIDO PAN RALLADO 500GRX20") / (20 / 20)), 30960.75);
  assert.equal(alCentavo(costoDe(l, "GALLO ARROZ PARBOIL BOLSA 500GRX10") / (10 / 10)), 11434.02);
  assert.equal(alCentavo(costoDe(l, "1882 FERNET CON COLA S/TACC 473MLX6X4") / 4), 10954.84);
});

test("LOS DOS GANCIA SE JUNTAN EN 2 PACKS CON EL COSTO PROMEDIO, NO CON EL DE UNO", () => {
  const l = leer();
  const lineas = l.lineas.map((x, i) => ({
    id: i + 1,
    pedidoDetalleId: RENGLONES[i].detalle,
    cantidad: x.cantidad,
    subtotalImpreso: x.subtotalImpreso,
    costoFinalRenglon: x.costoFinal,
    unidad: { unidadesPorFacturada: 1 },
    precio: {},
  }));
  const { juntados, analizados } = juntarElMismoProducto({
    analizados: [{ id: 131, tipo: null, lineas }],
    analizarJuntas: (c, linea) => linea,
  });
  const gancia = [...juntados.values()].find((j) => j.lineaIds.includes(4) && j.lineaIds.includes(9));
  assert.ok(gancia, "los dos renglones del Gancia quedan juntos");
  assert.equal(gancia.unidades, 24);
  const porPack = gancia.porUnidad * 12;
  assert.ok(Math.abs(porPack - 72591.305) < 0.006, `(64.727,69 + 58.254,92 + 24 × 925) / 2 = 72.591,31; dio ${porPack}`);
  assert.equal(analizados[0].lineas.length, 8, "nueve renglones, ocho productos");
});

test("LAS FACTURAS REALES QUE YA CERRABAN NO SE TOCAN: DYSSA, DAS, SECCO Y CCU", () => {
  const fixture = JSON.parse(fs.readFileSync(new URL("../lecturaInterpretada.fixture.json", import.meta.url), "utf8"));
  for (const quien of ["dyssa", "das", "secco", "ccu"]) {
    const cruda = fixture[quien];
    const l = normalizarLectura({ ...cruda, explicacion: cruda.explicacionFlash }, { interpretada: true });
    assert.equal(verificarLecturaInterpretada(l).cierra, true, `${quien} cierra`);
    assert.equal(l.formaQueCerro, undefined, `${quien}: no se probó ninguna forma`);
    // Los costos son los del lector, salvo las reglas de antes.
    const sinLaForma = costosPorLaFormaQueCierra(l);
    assert.equal(sinLaForma.forma, null);
    assert.equal(sinLaForma.lineas, l.lineas);
  }
});

test("LO QUE SE LE PIDE AL MODELO: el interno por unidad de la misma fila, controlado contra el pie, y el presupuesto sin IVA", () => {
  // Medido con la foto real del #893 el 2026-12-03, en un contenedor
  // descartable y sin escribir: sin este control Flash devolvió el interno
  // corrido una fila —el Fernet con el del Amargo— y ninguna forma cerraba;
  // con él, cerró a un centavo.
  const esquema = esquemaInterpretado().properties.lineas.items.properties;
  assert.ok(esquema.internoUnitario && esquema.alicuotaIva, "el esquema pide el interno y la alícuota del renglón");
  assert.ok(!esquemaInterpretado().properties.lineas.items.required.includes("internoUnitario"), "opcional: no se inventa");
  const texto = instruccionesInterpretadas({});
  assert.match(texto, /suma de cantidad × internoUnitario de todas las filas tiene que dar ese importe del pie/);
  assert.match(texto, /Un PRESUPUESTO —dice «PRESUPUESTO» o lleva la letra X— no discrimina IVA/);
});

test("SIN LOS DATOS PARA REHACER LA CUENTA, NO SE ADIVINA: la factura de DYSSA con el IVA olvidado", () => {
  // La factura A de `lecturaInterpretada.fixture.json` guarda del pie solo el
  // total —ni percepciones, ni alícuotas, ni el interno por unidad—. Con los
  // costos del lector puestos en el importe, como si hubiera olvidado todo,
  // ninguna forma explica el total y el papel sigue sin cerrar: las variantes
  // no inventan una cuenta.
  const fixture = JSON.parse(fs.readFileSync(new URL("../lecturaInterpretada.fixture.json", import.meta.url), "utf8"));
  const cruda = fixture.dyssa;
  const olvidada = normalizarLectura(
    { ...cruda, lineas: cruda.lineas.map((x) => ({ ...x, costoFinal: x.importeImpreso })), explicacion: "x" },
    { interpretada: true }
  );
  assert.equal(verificarLecturaInterpretada(olvidada).cierra, false);
  assert.equal(olvidada.formaQueCerro, undefined);
});
