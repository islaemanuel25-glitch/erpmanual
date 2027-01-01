// LA HOJA DE CORREGIR DE SANTA JULIA, DEL PAPEL DE MILAGROS PARA PABLO #337.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pablo337Hoja.test.mjs
//
// Los números son los de producción del 2026-10-26, de solo lectura: el papel
// dice 30 × $3.890 = $116.700; Santa Julia Malbec es pack de 6 a $40.140 en el
// ERP —$6.690 la botella—; el pedido 337 nació de la factura; en "Cuánto
// entró" se habían cargado 5 en "Bultos de 6" y quedaron guardadas 30 unidades
// físicas; y sobre el producto había un "dejo mi precio".
//
// Y Chandon, del mismo papel: 72 × $7.700 = $554.400, pack de 6 a $90.000
// —$15.000 la botella—; el papel aclara "precio x2 15400".

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import HojaCorregirLinea from "./HojaCorregirLinea.jsx";
import TarjetaLineaFactura from "./TarjetaLineaFactura.jsx";
import { analizarPrecioDeLinea } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { cuantoSeValoriza } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { formatearMoneda } from "@/lib/moneda";
import { conLaHoja } from "../../scripts/lib/hojaCorregirMontada.mjs";
import {
  TEXTO_ELEGI_EN_QUE_VIENE,
  contadoEnLaEscala,
  cuantoEntroAlAbrir,
  frenoYaDecidido,
  loQueNoCuadra,
  motivoSinComparacion,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const codigoDe = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const aLaVista = (el) => renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

const SANTA_JULIA = { precio_costo: 40140, factor_pack: 6, unidad_medida: "pack", modoCompraProveedor: "BULTO" };
const CHANDON = { precio_costo: 90000, factor_pack: 6, unidad_medida: "pack", modoCompraProveedor: "BULTO" };
const DEJA_EL_MIO = { decision: "DEJA_EL_MIO", precioFacturado: 46680, precioPropio: 40140, costoMaestroObservado: 40140, decididaEn: "2026-10-26T10:48:51.510Z" };

/** La fila como la arma la conciliación del pedido 337. */
function fila({ texto, cantidad, neto, importe, producto, unidadesGuardadas = null, detalle, decision = null }) {
  const linea = { orden: 4, textoCrudo: texto, cantidad, netoUnitario: neto, subtotalImpreso: importe, costoFinalRenglon: importe, enQueViene: "unidad" };
  const precio = analizarPrecioDeLinea({ linea, producto, proveedor: { nombre: "Pablo" }, unidadesGuardadas });
  const det = { ...detalle, costoMaestroHoy: producto.precio_costo };
  const [f] = filasDeConciliacion({
    comprobantes: [{ id: 36, estado: "CARGADO", lineas: [{ ...linea, id: 458, pedidoDetalleId: det.id, productoLocalId: 1, pedidoDetalle: det, precio, unidad: precio.unidad, decisionPrecio: decision, costoMaestroCatalogo: producto.precio_costo }] }],
    detalles: [det],
    nacidoDeFactura: true,
  }).grupos[0].filas;
  return { ...f, costoMaestroHoy: producto.precio_costo, variacionNormalPct: 10, producto: texto };
}

const DETALLE = { id: 3218, cantidad: 30, precioCosto: 40140, unidad: "UNIDAD", productoBaseId: 1792, factorPack: 6, cantidadRecibida: 5, unidadesFisicas: 30, motivoPrincipal: "Faltante" };
const santaJulia30 = (decision = null) =>
  fila({ texto: "Santa Julia", cantidad: 30, neto: 3890, importe: 116700, producto: SANTA_JULIA, unidadesGuardadas: 3, detalle: DETALLE, decision });

test("1 · 5 BULTOS DE 6 QUE PASAN A UNIDADES SON 30, NO 5", async () => {
  // Como está hoy: el producto frena y "Cuánto entró" va en unidades.
  const enUnidades = santaJulia30();
  assert.deepEqual(contadoEnLaEscala(enUnidades), { completos: 30, sueltas: 0 }, "quedaba el 5: 5 botellas y 25 de faltante");
  assert.equal(cuantoSeValoriza(enUnidades), 30);
  // Y al revés: como estaba cuando se cargó —pack de 3, en bultos de 6—, las
  // mismas 30 son 5 bultos.
  const enBultos = fila({ texto: "Santa Julia", cantidad: 5, neto: 23340, importe: 116700, producto: SANTA_JULIA, unidadesGuardadas: 3, detalle: DETALLE });
  assert.deepEqual(contadoEnLaEscala(enBultos), { completos: 5, sueltas: 0 });
  assert.equal(cuantoSeValoriza(enBultos), 5);
  // Lo que no completa un bulto queda como sueltas: 32 botellas en bultos de 6.
  assert.deepEqual(contadoEnLaEscala({ ...enBultos, unidadesFisicas: 32 }), { completos: 5, sueltas: 2 });
  // Sin unidades físicas guardadas no se inventa nada: se usa lo de siempre.
  assert.equal(contadoEnLaEscala({ ...enUnidades, unidadesFisicas: null }), null);
  // La hoja arranca con esto, no con `cantidadRecibida` a secas, cuando el
  // renglón lo revisó una persona (`cuantoEntroAlAbrir`, 2026-11-06: si nadie
  // lo revisó arranca con lo que dice el papel).
  assert.deepEqual(cuantoEntroAlAbrir({ ...enUnidades, revisada: true }), { completos: 30, sueltas: 0 });
  assert.deepEqual(cuantoEntroAlAbrir({ ...enBultos, revisada: true }), { completos: 5, sueltas: 0 });
  // Los 5 bultos que lleva la pantalla, vueltos a abrir en las dos escalas.
  const contado = { cantidadRecibida: 5, unidadesSueltas: null, unidadesFisicas: 30, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null };
  for (const [f, campo, cuantos] of [[enUnidades, "Unidades", "30"], [enBultos, "Bultos de 6", "5"]]) {
    assert.equal(await conLaHoja(f, { loContado: () => contado }, (h) => h.valor(campo)), cuantos, campo);
  }
  // Con el bulto que trae el papel y la ficha no tiene (Cheddar, 2026-11-09)
  // el casillero cuenta bultos: los completos se dividen por ese bulto.
  const hoja = codigoDe("components/compras-proveedor/HojaCorregirLinea.jsx");
  assert.match(hoja, /: alAbrir\s*\? String\(bultoDelPapel \? alAbrir\.completos \/ bultoDelPapel : alAbrir\.completos\)/);
});

// Del 2026-10-26 al 2026-11-07 esta fila decía que lo que no cuadraba era el
// precio (−42 % por unidad). Con la regla de Emanuel del 2026-11-07 —gana la
// lectura que deja menos diferencia, si la segunda le saca el triple—, por
// unidad deja −41,9 % y por el pack de 6 −90,3 %: no hay ganadora clara y se
// pregunta, con las dos cuentas. Nunca "revisá la cantidad".
test("2 · SANTA JULIA: NINGUNA LECTURA GANA CLARA (−41,9 % CONTRA −90,3 %), ASÍ QUE SE PREGUNTA", () => {
  const f = santaJulia30();
  assert.equal(f.unidad.requiereDecision, true);
  const nc = loQueNoCuadra(f);
  assert.equal(nc.que, "ELEGIR");
  assert.equal(motivoSinComparacion(f), TEXTO_ELEGI_EN_QUE_VIENE);
  assert.doesNotMatch(motivoSinComparacion(f), /revisá la cantidad/);
  assert.deepEqual(
    f.unidad.lecturasCandidatas.map((l) => [l.unidadesPorFacturada, Math.round(l.diferenciaPct * 10) / 10]),
    [[1, -41.9], [6, -90.3]]
  );
  void formatearMoneda;
});

// Hasta el 2026-11-07 decía "No se puede saber en qué viene: revisá la
// cantidad" y frenaba. Con la regla de Emanuel de ese día: por unidad −48,7 %,
// por el pack de 6 −91,4 %; la segunda no le saca el triple a la primera, así
// que no hay ganadora y se pregunta en Corregir, sin frenar.
test("2 · CHANDON: NINGUNA LECTURA GANA CLARA, ASÍ QUE SE PREGUNTA EN QUÉ VIENE", () => {
  const f = fila({
    texto: "chandon precio x2 15400", cantidad: 72, neto: 7700, importe: 554400, producto: CHANDON,
    detalle: { id: 3216, cantidad: 72, precioCosto: 90000, unidad: "UNIDAD", productoBaseId: 163, factorPack: 6, cantidadRecibida: 72 },
  });
  assert.equal(f.unidad.requiereDecision, true);
  assert.deepEqual(loQueNoCuadra(f), { que: "ELEGIR", texto: TEXTO_ELEGI_EN_QUE_VIENE });
});

test("2 · CON «DEJO MI PRECIO» YA DECIDIDO, EL FRENO NO ES UN AVISO NI BLOQUEA", () => {
  const f = santaJulia30(DEJA_EL_MIO);
  assert.equal(frenoYaDecidido(f), true);
  // La tarjeta no lo marca: sin tono de alerta. Desde el 2026-10-29 la alerta
  // de un salto de precio es solo visual, así que el tono es lo que se mira.
  const tarjeta = renderToStaticMarkup(React.createElement(TarjetaLineaFactura, { fila: f }));
  assert.doesNotMatch(tarjeta, /sunmi-state-warning/);
  // La hoja lo dice como decidido, con el precio de UNA UNIDAD —la misma que el
  // "Precio de la unidad" del papel—, y sin nada en tono de alerta.
  const hoja = aLaVista(React.createElement(HojaCorregirLinea, { fila: f, abierta: true, onCerrar() {}, onGuardar() {}, onCorregirPapel() {}, onAceptarPrecio() {}, onDejarMiPrecio() {} }));
  assert.match(hoja, /Ya decidiste este precio/);
  assert.match(hoja, new RegExp(`Dejás tu precio · ${formatearMoneda(6690).replace(/\$/g, "\\$")} la unidad`));
  assert.match(hoja, /La mercadería entra igual y tu costo no se toca/);
  // Y el servidor no rechaza "dejo mi precio" bajo el freno: era el rojo de la hoja.
  // Los controles de la ruta viven en `aceptarPrecioServer.js` desde el 2026-12-10.
  const ruta = codigoDe("lib/compras-proveedor/comprobante/aceptarPrecioServer.js");
  assert.match(ruta, /const dejaElMioBajoFreno = decisionPedida === DECISION_DE_PRECIO\.DEJA_EL_MIO && escalaSinDeducir\(comparacion\);/);
  // Desde el 2026-10-29 la guarda deja pasar también un salto de precio que se
  // acepta (`picnicSaltoDePrecio.test.mjs`); "dejo mi precio" sigue pasando.
  // Desde el 2026-11-06 la guarda pregunta sobre la fila de la hoja cuando la
  // tiene (Mortadela Paladini), y "dejo mi precio" sigue pasando igual.
  assert.match(ruta, /if \(motivoQueFrena && !dejaElMioBajoFreno && !aceptaUnSalto\) \{/);
  // CONTRAPRUEBA: sin la decisión, la tarjeta sí avisa, con el tono.
  const sinDecidir = renderToStaticMarkup(React.createElement(TarjetaLineaFactura, { fila: santaJulia30() }));
  assert.match(sinDecidir, /sunmi-state-warning/);
});

test("2 · LOS DOS PRECIOS JUNTOS VAN EN LA MISMA UNIDAD, DICHA AL LADO", () => {
  // Santa Julia leída en packs de 3: $46.680 el pack de 6 contra $40.140, con
  // "dejo mi precio" sobre esos números.
  const f = fila({ texto: "Santa Julia", cantidad: 5, neto: 23340, importe: 116700, producto: SANTA_JULIA, unidadesGuardadas: 3, detalle: DETALLE, decision: DEJA_EL_MIO });
  const hoja = aLaVista(React.createElement(HojaCorregirLinea, { fila: f, abierta: true, onCerrar() {}, onGuardar() {}, onCorregirPapel() {}, onAceptarPrecio() {}, onDejarMiPrecio() {} }));
  assert.match(hoja, new RegExp(`Dejás tu precio · ${formatearMoneda(40140).replace(/\$/g, "\\$")} / pack`));
  const codigo = codigoDe("components/compras-proveedor/HojaCorregirLinea.jsx");
  // Sin porcentaje al lado de lo que tenías: lo dice el título (2026-12-30).
  // Y con pack, el papel dice el pack y la unidad (2026-11-07).
  assert.match(codigo, /Tenías \{formatearMoneda\(tenias\)\} \/ \{unidad\} · la factura trae\{" "\}\s*\{papelConPack \? papelConPack\.texto : `\$\{formatearMoneda\(trae\)\} \/ \$\{unidad\}`\}/);
  // Los de siempre, salvo un pack intermedio, que va por unidad como la
  // tarjeta (Colombres, 7UP LATA X 6, 2026-11-07).
  assert.match(codigo, /: losDosPrecios\(tuPrecio, costoQueProponeElPapel\(filaDelPrecio\), unidadDelPrecio\);/);
  assert.match(codigo, /esPackIntermedio\(fila\) && deUnaUnidad\s*\? losDosPrecios\(deUnaUnidad\.erp, deUnaUnidad\.papel, "u"\)/);
});
