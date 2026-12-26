// DIVIDIR UN RENGLÓN: LAS CUENTAS, EL SURTIDO Y EL FILTRO, SIN BASE.
//
// El caso es la recepción #915 Colombres: 84 "Skyy saborizados" a $8.600
// ($722.400) que llegaron como 36 Raspberry, 36 Cosmic y 12 Jungle. Lo que toca
// la base —las partes, la siembra, el cierre— lo ejerce
// `scripts/pruebas-db/dividirRenglonDefectos.mjs` contra Postgres (el probador
// viejo del MCP, que también lo hacía, se borró el 2026-12-10); acá van las cuentas, que
// son las que deciden si se divide o se rechaza.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { cuentasDeLaDivision, MOTIVO_DIVISION } from "./dividirRenglon.js";
import { claveDelSurtido, surtidoDeLaLinea } from "../comprobante/surtido.js";
import { buscarCandidatos, ORIGEN_VINCULO } from "../comprobante/vinculo.js";
import { papelConDivision, RENGLON_VIGENTE } from "./renglonDividido.js";
import { descuentosDelPapel } from "../comprobante/cargos.js";

const R915 = { unidades: 84, subtotal: 722400, costoFinal: 722400 };
const SKYY = [
  { productoId: 11, cantidad: 36 },
  { productoId: 12, cantidad: 36 },
  { productoId: 13, cantidad: 12 },
];

test("#915: sin importes, cada parte va al precio por unidad del papel: 309.600 + 309.600 + 103.200 = 722.400", () => {
  const r = cuentasDeLaDivision({ original: R915, partes: SKYY });
  assert.equal(r.ok, true, r.porque);
  assert.deepEqual(r.partes.map((p) => p.importe), [309600, 309600, 103200]);
  assert.deepEqual(r.partes.map((p) => p.cantidad), [36, 36, 12]);
  assert.equal(r.precioDelPapelPorUnidad, 8600);
  // El costo final del lector se reparte igual y suma exacto.
  assert.deepEqual(r.partes.map((p) => p.costoFinal), [309600, 309600, 103200]);
});

test("la última parte sin importe absorbe el redondeo, y la suma da exacto el subtotal", () => {
  // $100 en 3 unidades: 33,33 + 33,33 + 33,34.
  const r = cuentasDeLaDivision({
    original: { unidades: 3, subtotal: 100, costoFinal: 121 },
    partes: [{ productoId: 1, cantidad: 1 }, { productoId: 2, cantidad: 1 }, { productoId: 3, cantidad: 1 }],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.partes.map((p) => p.importe), [33.33, 33.33, 33.34]);
  assert.equal(r.partes.reduce((s, p) => s + Math.round(p.importe * 100), 0), 10000);
  // El costo final también: 40,33 + 40,33 + 40,34 = 121.
  assert.equal(r.partes.reduce((s, p) => s + Math.round(p.costoFinal * 100), 0), 12100);
});

test("cantidades que no suman: se rechaza diciendo por cuánto", () => {
  const r = cuentasDeLaDivision({ original: R915, partes: [SKYY[0], SKYY[1], { productoId: 13, cantidad: 10 }] });
  assert.equal(r.ok, false);
  assert.equal(r.motivo, MOTIVO_DIVISION.CANTIDAD_NO_CIERRA);
  assert.equal(r.diferenciaUnidades, -2);
  assert.match(r.porque, /faltan 2/);
  assert.match(r.porque, /No se cambió nada/);
  // CONTRAPRUEBA: una de más también.
  const mas = cuentasDeLaDivision({ original: R915, partes: [SKYY[0], SKYY[1], { productoId: 13, cantidad: 13 }] });
  assert.equal(mas.motivo, MOTIVO_DIVISION.CANTIDAD_NO_CIERRA);
  assert.match(mas.porque, /sobran 1/);
});

test("importes que no suman: se rechaza diciendo por cuánto; dentro de la tolerancia del renglón, la última absorbe", () => {
  const conImportes = (ultimo) =>
    cuentasDeLaDivision({
      original: R915,
      partes: [
        { ...SKYY[0], importe: 309600 },
        { ...SKYY[1], importe: 309600 },
        { ...SKYY[2], importe: ultimo },
      ],
    });
  const mal = conImportes(100000);
  assert.equal(mal.ok, false);
  assert.equal(mal.motivo, MOTIVO_DIVISION.IMPORTE_NO_CIERRA);
  assert.equal(mal.diferenciaImporte, -3200);
  assert.match(mal.porque, /faltan \$3\.200,00/);
  // La tolerancia de un renglón de 84 es $0,84 (`toleranciaDelRenglon`): 50
  // centavos de menos entran y los absorbe la última; 90 no.
  const dentro = conImportes(103199.5);
  assert.equal(dentro.ok, true);
  assert.equal(dentro.partes[2].importe, 103200);
  assert.equal(conImportes(103199.1).ok, false);
});

test("un importe propio en una parte: las otras van al precio del papel y absorbe la última SIN importe", () => {
  const r = cuentasDeLaDivision({
    original: R915,
    partes: [{ ...SKYY[0], importe: 309600 }, SKYY[1], SKYY[2]],
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.partes.map((p) => p.importe), [309600, 309600, 103200]);
  // Con un precio por unidad distinto, la diferencia no se esconde: no cierra.
  const otro = cuentasDeLaDivision({ original: R915, partes: [{ ...SKYY[0], precioUnitario: 9000 }, SKYY[1], SKYY[2]] });
  assert.equal(otro.motivo, MOTIVO_DIVISION.IMPORTE_NO_CIERRA);
  assert.match(otro.porque, /sobran \$14\.400,00/);
});

test("partes inválidas: menos de dos, productos repetidos o cantidades en cero", () => {
  assert.equal(cuentasDeLaDivision({ original: R915, partes: [{ productoId: 1, cantidad: 84 }] }).motivo, MOTIVO_DIVISION.PARTES_INVALIDAS);
  assert.equal(
    cuentasDeLaDivision({ original: R915, partes: [{ productoId: 1, cantidad: 42 }, { productoId: 1, cantidad: 42 }] }).motivo,
    MOTIVO_DIVISION.PARTES_INVALIDAS
  );
  assert.equal(
    cuentasDeLaDivision({ original: R915, partes: [{ productoId: 1, cantidad: 84 }, { productoId: 2, cantidad: 0 }] }).motivo,
    MOTIVO_DIVISION.PARTES_INVALIDAS
  );
});

test("el surtido se reconoce por el código, y sin código por el texto; otro código con el mismo nombre no", () => {
  const surtidos = [
    { id: 1, ...claveDelSurtido({ codigoProveedor: "SKY-01", textoCrudo: "SKYY SABORIZADOS" }), candidatos: [11, 12, 13] },
    { id: 2, ...claveDelSurtido({ codigoProveedor: null, textoCrudo: "Gomitas surtidas" }), candidatos: [21, 22] },
  ];
  assert.equal(surtidoDeLaLinea({ linea: { codigoProveedor: "SKY-01", descripcion: "otro texto" }, surtidos })?.id, 1);
  assert.equal(surtidoDeLaLinea({ linea: { codigoProveedor: null, descripcion: "GOMITAS  SURTIDAS" }, surtidos })?.id, 2);
  assert.equal(surtidoDeLaLinea({ linea: { codigoProveedor: "SKY-02", descripcion: "SKYY SABORIZADOS" }, surtidos }), null);
  assert.equal(surtidoDeLaLinea({ linea: { codigoProveedor: null, descripcion: "SKYY SABORIZADOS" }, surtidos })?.id, 1);
});

test("la cascada no ata un surtido a una variedad, aunque un vínculo exclusivo lo nombre: lo devuelve para dividir", () => {
  const vinculos = [{ id: 9, productoBaseId: 11, codigoInterno: "SKY-01", descripcionProveedor: "SKYY SABORIZADOS", activo: true, nombre: "Skyy Raspberry" }];
  const linea = { codigoProveedor: "SKY-01", descripcion: "SKYY SABORIZADOS" };
  // Sin surtido, el código vincula solo a Raspberry.
  assert.equal(buscarCandidatos({ linea, vinculos }).vinculoAutomatico?.productoBaseId, 11);
  const surtidos = [{ id: 1, ...claveDelSurtido({ codigoProveedor: "SKY-01", textoCrudo: "SKYY SABORIZADOS" }), candidatos: [11, 12, 13] }];
  const r = buscarCandidatos({ linea, vinculos, surtidos });
  assert.equal(r.origen, ORIGEN_VINCULO.SURTIDO);
  assert.equal(r.vinculoAutomatico, null);
  assert.equal(r.requiereDecision, true);
  assert.deepEqual(r.candidatos.map((c) => c.productoBaseId), [11, 12, 13]);
});

test("un descuento que nombraba al renglón del papel por su código le toca a sus partes", () => {
  const lineas = [
    { orden: 1, codigoProveedor: "SKY-01", textoCrudo: "SKYY SABORIZADOS", subtotalImpreso: 722400, divididoEn: new Date() },
    { orden: 2, textoCrudo: "OTRO", codigoProveedor: "OT-1", subtotalImpreso: 100000 },
    { orden: 3, textoCrudo: "DESC SKYY", tipoRenglon: "DESCUENTO", subtotalImpreso: -7224, costoFinalRenglon: -7224, descuentoAplicaA: ["SKY-01"] },
    { orden: 4, textoCrudo: "SKYY SABORIZADOS · Skyy Raspberry", subtotalImpreso: 309600, renglonOriginal: { codigoProveedor: "SKY-01", descripcion: "SKYY SABORIZADOS" } },
    { orden: 5, textoCrudo: "SKYY SABORIZADOS · Skyy Jungle", subtotalImpreso: 103200, renglonOriginal: { codigoProveedor: "SKY-01", descripcion: "SKYY SABORIZADOS" } },
  ].filter((l) => l.divididoEn == null);
  const r = descuentosDelPapel(lineas);
  assert.equal(r.get(2), undefined, "el otro renglón no se lleva nada");
  assert.equal((r.get(4)?.centavos ?? 0) + (r.get(5)?.centavos ?? 0), -722400);
});

test("el filtro del original dividido: la constante y quién la lleva", () => {
  assert.deepEqual(RENGLON_VIGENTE, { divididoEn: null });
  assert.equal(papelConDivision([{ divididoEn: null }, { divididaDeId: 4 }]), true);
  assert.equal(papelConDivision([{ divididoEn: null, divididaDeId: null }]), false);
  // Los lectores operativos que el relevamiento marcó llevan el filtro. Se mira
  // el código sin comentarios: un comentario que nombra la constante no filtra.
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const lee = (ruta) => sinComentarios(fs.readFileSync(new URL(`../../../${ruta}`, import.meta.url), "utf8"));
  const conFiltro = {
    "lib/compras-proveedor/comprobante/conciliacionDelPedido.js": 1,
    "lib/compras-proveedor/sembrarPedidoDesdeFactura.js": 1,
    "lib/compras-proveedor/comprobante/hermanosDelRenglon.js": 1,
    // Uno solo desde el 2026-12-26: las tres consultas usan `renglonesDeLaUbicacion`.
    "lib/compras-proveedor/comprobante/resolverLineaDelPapel.js": 1,
    "lib/compras-proveedor/comprobante/vincularContraElPedido.js": 1,
    "lib/compras-proveedor/comprobante/fusionarHojas.js": 2,
    "app/api/compras-proveedor/recibir/[id]/route.js": 3,
    // 2026-12-10: las lecturas de aceptar-precio se mudaron a sus piezas.
    "lib/compras-proveedor/comprobante/aceptarPrecioServer.js": 2,
    "app/api/compras-proveedor/comprobantes/listar/route.js": 3,
    "app/api/compras-proveedor/comprobantes/corregir/[id]/route.js": 1,
  };
  for (const [ruta, veces] of Object.entries(conFiltro)) {
    const sinImports = lee(ruta).replace(/^import[^;]*;/gm, "");
    const usos = (sinImports.match(/RENGLON_VIGENTE/g) ?? []).length;
    assert.ok(usos >= veces, `${ruta}: lleva el filtro ${usos} veces, se esperaban ${veces}`);
  }
});
