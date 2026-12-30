// DÓNDE SE CAPTURA LA PRESENTACIÓN, Y QUÉ PASA CUANDO HAY VARIAS FUENTES.
//
//   node --import ./scripts/alias-loader.mjs --test lib/ventas-internas/snapshotDePresentacion.test.mjs
//
// La información de cómo se contó lo que salió NO se perdía antes de
// `mapearVentaATransferencia`: se perdía DENTRO, al quedarse solo con el total
// físico consolidado. En `lineasComerciales` —que esa función ya recibía— está
// `modoVentaLinea`, que distingue el pack de la unidad suelta, y `baseStock`, con
// la unidad de medida, el factor y el peso.
//
// Estos candados fijan que se capture de ahí y que la consolidación no invente.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PRESENTACION } from "@/lib/productos/presentacionDeProducto";
import { snapshotDeLineas, snapshotsPorProductoLocal } from "./snapshotDePresentacion.js";
import { mapearVentaATransferencia } from "./mapearVentaATransferencia.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const leer = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");

/** Una línea comercial como la devuelve `planConsumoVenta`. */
const linea = (extra = {}) => ({
  tipo: "NORMAL",
  productoLocalId: 7,
  productoBaseId: 70,
  cantidad: 1,
  consumoFisico: { productoLocalId: 7, cantidadStock: 1 },
  baseStock: { factorPack: 1, unidad_medida: "unidad", modoVentaDeposito: "PESO" },
  ...extra,
});

// ═══════════════════════════════════════════════════════════════════════════
// LAS CINCO PRESENTACIONES, CAPTURADAS DESDE LA LÍNEA COMERCIAL
// ═══════════════════════════════════════════════════════════════════════════

test("un cajón se captura como CAJÓN con su factor", () => {
  const s = snapshotDeLineas([
    linea({ cantidad: 6, baseStock: { factorPack: 8, unidad_medida: "cajon" } }),
  ]);
  assert.equal(s.presentacionEnvio, PRESENTACION.CAJON);
  assert.equal(s.cantidadPresentada, 6);
  assert.equal(s.factorPresentacion, 8);
  assert.equal(s.sueltasEnviadas, 0);
});

test("un pack se captura como PACK, no como cajón", () => {
  const s = snapshotDeLineas([
    linea({ cantidad: 6, baseStock: { factorPack: 6, unidad_medida: "pack" } }),
  ]);
  assert.equal(s.presentacionEnvio, PRESENTACION.PACK);
  assert.equal(s.factorPresentacion, 6);
});

test("un kilo se captura como KG y sin factor", () => {
  const s = snapshotDeLineas([
    linea({ cantidad: 3.25, baseStock: { unidad_medida: "kg", modoVentaDeposito: "PESO" } }),
  ]);
  assert.equal(s.presentacionEnvio, PRESENTACION.KG);
  assert.equal(s.cantidadPresentada, 3.25);
  assert.equal(s.factorPresentacion, null);
  assert.equal(s.pesoPiezaKg, null);
});

test("una pieza fija se captura como PIEZA y CONGELA su peso", () => {
  const s = snapshotDeLineas([
    linea({
      cantidad: 2,
      baseStock: {
        unidad_medida: "kg", modoVentaDeposito: "PIEZA", pesoReferenciaKg: 4.45,
        modoCompraProveedor: "UNIDAD",
      },
    }),
  ]);
  assert.equal(s.presentacionEnvio, PRESENTACION.PIEZA);
  assert.equal(s.cantidadPresentada, 2);
  // Es el número del que sale cuántos KILOS acredita `confirmar-recepcion`.
  assert.equal(s.pesoPiezaKg, 4.45);
});

test("fuera de un depósito no hay piezas: manda lo que el producto es", () => {
  const s = snapshotDeLineas(
    [linea({ cantidad: 2, baseStock: { unidad_medida: "kg", modoVentaDeposito: "PIEZA", pesoReferenciaKg: 4.45, modoCompraProveedor: "UNIDAD" } })],
    { esDeposito: false }
  );
  assert.equal(s.presentacionEnvio, PRESENTACION.KG);
});

// ═══════════════════════════════════════════════════════════════════════════
// CONSOLIDACIÓN: EL MISMO PRODUCTO CON VARIAS FUENTES
// ═══════════════════════════════════════════════════════════════════════════

test("packs completos y unidades sueltas del MISMO producto no se aplastan", () => {
  // El POS permite vender el mismo producto en dos modos. Consolidado da 29
  // unidades físicas, y de ahí no se puede volver: 29/6 no es entero.
  const s = snapshotDeLineas([
    linea({ cantidad: 4, modoVentaLinea: "NORMAL", baseStock: { factorPack: 6, unidad_medida: "pack" } }),
    linea({ cantidad: 5, modoVentaLinea: "UNIDAD_REMANENTE", baseStock: { factorPack: 6, unidad_medida: "pack" } }),
  ]);
  assert.equal(s.presentacionEnvio, PRESENTACION.PACK);
  assert.equal(s.cantidadPresentada, 4, "cuatro bultos completos");
  assert.equal(s.sueltasEnviadas, 5, "y cinco sueltas");
  assert.equal(s.factorPresentacion, 6);
  // La cuenta cierra y es exacta: 4 × 6 + 5 = 29.
  assert.equal(s.cantidadPresentada * s.factorPresentacion + s.sueltasEnviadas, 29);
});

test("dos líneas de packs del mismo producto se SUMAN", () => {
  const s = snapshotDeLineas([
    linea({ cantidad: 2, baseStock: { factorPack: 6, unidad_medida: "pack" } }),
    linea({ cantidad: 3, baseStock: { factorPack: 6, unidad_medida: "pack" } }),
  ]);
  assert.equal(s.cantidadPresentada, 5);
  assert.equal(s.sueltasEnviadas, 0);
});

test("si dos líneas describen presentaciones INCOMPATIBLES no se inventa ninguna", () => {
  // No debería poder pasar, y si pasa se prefiere no registrar antes que elegir
  // una al azar. Una línea sin snapshot dice "no se registró", que es la verdad.
  const s = snapshotDeLineas([
    linea({ cantidad: 1, baseStock: { factorPack: 6, unidad_medida: "pack" } }),
    linea({ cantidad: 1, baseStock: { factorPack: 8, unidad_medida: "cajon" } }),
  ]);
  assert.equal(s, null);
});

test("agrupa por ProductoLocal y saltea lo que no es mercadería", () => {
  const mapa = snapshotsPorProductoLocal([
    linea({ productoLocalId: 1, cantidad: 6, consumoFisico: { productoLocalId: 1, cantidadStock: 36 }, baseStock: { factorPack: 6, unidad_medida: "pack" } }),
    linea({ productoLocalId: 2, cantidad: 3.25, consumoFisico: { productoLocalId: 2, cantidadStock: 3.25 }, baseStock: { unidad_medida: "kg" } }),
    // Un servicio no es mercadería.
    linea({ productoLocalId: 3, tipo: "SERVICIO" }),
    // Un combo viaja expandido en sus componentes, no como línea.
    linea({ productoLocalId: 4, tipo: "COMBO" }),
    // Una línea sin consumo físico no aporta.
    linea({ productoLocalId: 5, consumoFisico: null }),
  ]);

  assert.deepEqual([...mapa.keys()].sort((a, b) => a - b), [1, 2]);
  assert.equal(mapa.get(1).presentacionEnvio, PRESENTACION.PACK);
  assert.equal(mapa.get(2).presentacionEnvio, PRESENTACION.KG);
});

// ═══════════════════════════════════════════════════════════════════════════
// DÓNDE SE ENGANCHA, Y QUÉ NO SE TOCÓ
// ═══════════════════════════════════════════════════════════════════════════

test("el mapper captura la presentación SIN tocar la cantidad física", () => {
  const src = leer("lib/ventas-internas/mapearVentaATransferencia.js");

  // Se engancha donde la información todavía existe: las líneas comerciales.
  assert.match(src, /snapshotsPorProductoLocal\(lineasComerciales/);
  // Y se guarda SOLO si describe la misma mercadería que la línea va a mover.
  // La comparación es en milésimas enteras contra el consolidado, con los
  // helpers canónicos: ver `directo + combo` más abajo.
  // Con tercer nivel de empaque el snapshot cuenta bultos y unidades y el
  // consolidado sueltos: se compara × N, el mismo N con que viaja la línea.
  // Desde la tanda 18 el N sale del embudo de la pieza única, con el N de la
  // línea, y no de un `?? 1` escrito en el mapper.
  assert.match(
    src,
    /const sueltosPorCadaUnidad = unidadesDeStockPorEscalon\(\{ sueltos_por_unidad: item\.sueltosPorUnidad \}\)\.unidad;/,
    "el N de la comparación dejó de salir de la pieza única con el N de la línea"
  );
  assert.match(
    src,
    /aMilesimas\(fisicasDelSnapshot\(presentacion\)\) \* sueltosPorCadaUnidad === c\.milesimas/,
    "el snapshot volvió a guardarse sin comprobar contra el consumo consolidado"
  );
  assert.match(src, /unidadesFisicasDelDescriptor\(descriptorDeEnvio\(presentacion\)\)/);

  // Y la regla física NO cambió: sigue mandando UNIDAD y factor 1, que es lo que
  // mantiene la paridad con el descuento de stock que la venta ya hizo.
  assert.match(src, /unidadEnviada: UNIDAD_ENVIADA/);
  assert.match(src, /factorPack: FACTOR_PACK/);
  assert.match(src, /export const UNIDAD_ENVIADA = "UNIDAD"/);
  assert.match(src, /export const FACTOR_PACK = 1/);
});

test("crearTransferencia persiste el snapshot y no lo inventa", () => {
  const src = leer("lib/transferencias/crearTransferencia.js");
  assert.match(src, /presentacionEnvio: p\.presentacionEnvio/);
  assert.match(src, /cantidadPresentada: p\.cantidadPresentada/);
  assert.match(src, /sueltasEnviadas: p\.sueltasEnviadas \?\? 0/);
  assert.match(src, /factorPresentacion: p\.factorPresentacion \?\? null/);
  assert.match(src, /pesoPiezaKg: p\.pesoPiezaKg \?\? null/);
  // Sin snapshot no se escribe nada: la línea queda con los cinco en null, que
  // es lo mismo que les pasa a las anteriores a la migración.
  assert.match(src, /const p = item\.presentacion \|\| null;/);
  assert.match(src, /\.\.\.\(p\s*\?\s*\{/);
});

test("y el camino manual congela lo que ya sabía", () => {
  const src = leer("app/api/pos-transferencias/enviar/route.js");
  assert.match(src, /function snapshotDeEnvioManual/);
  // Usa la unidad REALMENTE preparada, que este flujo sí registra.
  assert.match(src, /contadoEn: item\.unidadEnviada/);
  assert.match(src, /presentacion: snapshotDeEnvioManual\(item\)/);
});

// ═══════════════════════════════════════════════════════════════════════════
// EL CAMINO REAL DEL POS: LO QUE PRISMA NO SELECCIONA, NO EXISTE
// ═══════════════════════════════════════════════════════════════════════════
//
// El candado de la PIEZA de más arriba llama a `snapshotDeLineas` con un objeto
// escrito a mano donde `modoCompraProveedor` está puesto. Por eso pasaba en
// verde mientras el camino real del POS lo tenía en `undefined`: el `select` del
// `findMany` de `ProductoBase` no lo pedía, y `baseStockMap` lo leía igual.
//
// `esProductoFiambre` —la puerta de `esFiambreFijo`— exige ese campo, así que
// daba false SIEMPRE. Un fiambre de pieza fija tiene `unidad_medida = "kg"`, o
// sea que caía en la rama del kilo: "2 PIEZA" se congelaba como "2 KG", y de ese
// número sale cuántos kilos le acredita `confirmar-recepcion` al destino.
//
// Estos candados miran el FUENTE de la ruta, no un objeto de laboratorio.

const RUTA_POS = "app/api/pos-ventas/crear/route.js";
// El `select` y el armado de `baseStockMap` se mudaron de la ruta a esta pieza
// el 2026-10-15, cuando el consumo del personal los necesitó también. Los
// candados de abajo los leen acá, y este exige que la ruta los use de acá: sin
// eso podría tener una copia vieja que nadie mira.
const MAPAS_POS = "lib/pos-ventas/mapasDeProductos.js";

test("el POS arma sus mapas de producto con la pieza compartida", () => {
  const ruta = leer(RUTA_POS);
  assert.match(ruta, /import \{ cargarMapasDeProductos \} from "@\/lib\/pos-ventas\/mapasDeProductos";/);
  // Desde AUD-22 (2026-12-19) los lee con `tx`, adentro de la transacción y
  // después de tomar el stock: leídos afuera, la escala podía ser la de antes
  // de un cambio de escala que la venta esperó. El orden lo ata
  // `scripts/pruebas-db/aud2CambioDeEscalaConVenta.mjs`; acá, que siga siendo
  // la pieza compartida.
  assert.match(ruta, /await cargarMapasDeProductos\(\s*tx,\s*productoBaseIds\s*\)/);
  assert.doesNotMatch(ruta, /baseStockMap\[p\.id\] =/, "la ruta volvió a armar su propio baseStockMap");
  assert.doesNotMatch(ruta, /const productosBase = await prisma\.productoBase\.findMany\(/, "la ruta volvió a tener su propia consulta");
});

/** El bloque `{...}` que arranca en `desde`, contando llaves. */
function bloqueDesde(src, desde) {
  const inicio = src.indexOf("{", desde);
  let prof = 0;
  for (let i = inicio; i < src.length; i += 1) {
    if (src[i] === "{") prof += 1;
    else if (src[i] === "}") {
      prof -= 1;
      if (prof === 0) return src.slice(inicio, i + 1);
    }
  }
  return "";
}

/** El `select` del `findMany` que alimenta `baseStockMap`, tal como está escrito. */
function selectDeBaseStock() {
  const src = leer(MAPAS_POS);
  const anclaje = src.indexOf("const productosBase = await db.productoBase.findMany(");
  assert.ok(anclaje > 0, "cambió el nombre de la consulta que alimenta baseStockMap");
  const cuerpo = bloqueDesde(src, anclaje);
  const bloque = bloqueDesde(cuerpo, cuerpo.indexOf("select:"));
  // Sin comentarios: adentro de este select hay prosa que nombra campos.
  return bloque
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Los campos que `baseStockMap` LEE de la fila. */
function camposQueLeeBaseStock() {
  const src = leer(MAPAS_POS);
  const anclaje = src.indexOf("baseStockMap[p.id] = ");
  assert.ok(anclaje > 0, "cambió cómo se arma baseStockMap");
  const bloque = bloqueDesde(src, anclaje)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  return [...new Set([...bloque.matchAll(/\bp\.(\w+)/g)].map((m) => m[1]))];
}

test("el POS SELECCIONA todos los campos que después lee para el snapshot", () => {
  const select = selectDeBaseStock();
  const leidos = camposQueLeeBaseStock();

  assert.ok(leidos.length > 0, "no se encontró ningún campo leído");
  for (const campo of leidos) {
    assert.ok(
      new RegExp(`\\b${campo}\\s*:\\s*true`).test(select),
      `baseStockMap lee \`p.${campo}\` y el select del findMany no lo pide: ` +
        "llega undefined y nadie avisa"
    );
  }

  // Y los dos que faltaban, nombrados: si el relevamiento de arriba se rompe,
  // estos siguen afirmando el caso concreto que costó la corrección.
  assert.match(select, /modoCompraProveedor:\s*true/);
  assert.match(select, /pesoEsFijo:\s*true/);
});

test("una PIEZA congela PIEZA y su peso, pasando por lo que el POS realmente trae", () => {
  // Se PROYECTA el producto por el select real, que es lo que Prisma hace: los
  // campos que el select no pide no llegan. Si el select vuelve a quedarse
  // corto, la proyección los pierde y el snapshot sale KG.
  const select = selectDeBaseStock();
  const filaCompleta = {
    id: 70,
    precio_costo: 1000,
    factor_pack: 1,
    categoria_id: 3,
    unidad_medida: "kg",
    modoCompraProveedor: "UNIDAD",
    modoVentaDeposito: "PIEZA",
    pesoReferenciaKg: 3.5,
    pesoEsFijo: null,
    modo_envio: null,
    es_combo: false,
  };
  const p = Object.fromEntries(
    Object.entries(filaCompleta).filter(([k]) => new RegExp(`\\b${k}\\s*:\\s*true`).test(select))
  );

  assert.ok("modoCompraProveedor" in p, "el select no trajo modoCompraProveedor");
  assert.ok("pesoEsFijo" in p, "el select no trajo pesoEsFijo");

  // `baseStock`, armado como lo arma la ruta a partir de esa fila proyectada.
  const baseStock = {
    modoVentaDeposito: p.modoVentaDeposito || "PESO",
    pesoReferenciaKg: Number(p.pesoReferenciaKg || 0),
    modoCompraProveedor: p.modoCompraProveedor || null,
    pesoEsFijo: p.pesoEsFijo ?? null,
    factorPack: Math.max(1, Number(p.factor_pack) || 1),
    unidad_medida: p.unidad_medida || "unidad",
  };

  const s = snapshotDeLineas([linea({ cantidad: 2, productoBaseId: 70, baseStock })]);
  assert.equal(s.presentacionEnvio, PRESENTACION.PIEZA, "el POS volvió a congelar una pieza como kilo");
  assert.equal(s.cantidadPresentada, 2);
  assert.equal(s.pesoPiezaKg, 3.5);
  assert.equal(s.factorPresentacion, null);
});

test("CONTRAPRUEBA: sin esos dos campos, la misma pieza se congela como KG", () => {
  // Es literalmente lo que producía el select viejo. Si esto dejara de dar KG,
  // el candado de arriba dejaría de probar el defecto que dice probar.
  const sinLosDos = {
    modoVentaDeposito: "PIEZA",
    pesoReferenciaKg: 3.5,
    modoCompraProveedor: null,
    pesoEsFijo: null,
    factorPack: 1,
    unidad_medida: "kg",
  };
  const s = snapshotDeLineas([linea({ cantidad: 2, baseStock: sinLosDos })]);
  assert.equal(s.presentacionEnvio, PRESENTACION.KG);
});

// ═══════════════════════════════════════════════════════════════════════════
// EL SNAPSHOT TIENE QUE DESCRIBIR LA MERCADERÍA QUE LA LÍNEA VA A MOVER
// ═══════════════════════════════════════════════════════════════════════════

test("directo + componente de combo NO genera un snapshot físicamente falso", () => {
  // 1 Coca vendida directa y 1 combo que lleva 2 Coca. El consumo consolidado es
  // 3, y así se persiste `cantidad`. El combo NO tiene línea comercial propia
  // —viaja expandido en sus componentes— así que el snapshot solo ve la línea
  // directa y diría "1 UNIDAD".
  //
  // Esa línea después se RECIBE en la escala del snapshot: el operador contaría
  // 1 contra un envío de 3, y la recepción informaría un faltante de 2 que nunca
  // faltó. Antes de esta corrección se guardaba igual.
  const r = mapearVentaATransferencia({
    consumoFisicoConsolidado: [{ productoLocalId: 7, productoBaseId: 70, cantidad: 3 }],
    lineasComerciales: [
      linea({ productoLocalId: 7, cantidad: 1, consumoFisico: { productoLocalId: 7, cantidadStock: 1 } }),
      { tipo: "COMBO", productoLocalId: 9, cantidad: 1, consumoFisico: null },
    ],
  });

  const item = r.items.find((i) => i.productoLocalOrigenId === 7);
  assert.equal(item.cantidad, 3, "la cantidad física consolidada no se toca");
  assert.equal(
    item.presentacion,
    undefined,
    "se persistió un snapshot que afirma 1 sobre una línea que mueve 3"
  );
});

test("y cuando el snapshot SÍ describe el consolidado, se guarda", () => {
  // El caso normal: 6 packs de 6 son 36 físicas, y el consolidado dice 36.
  const r = mapearVentaATransferencia({
    consumoFisicoConsolidado: [{ productoLocalId: 7, productoBaseId: 70, cantidad: 36 }],
    lineasComerciales: [
      linea({
        productoLocalId: 7, cantidad: 6,
        consumoFisico: { productoLocalId: 7, cantidadStock: 36 },
        baseStock: { factorPack: 6, unidad_medida: "pack" },
      }),
    ],
  });
  const item = r.items[0];
  assert.equal(item.cantidad, 36);
  assert.equal(item.presentacion.presentacionEnvio, PRESENTACION.PACK);
  assert.equal(item.presentacion.cantidadPresentada, 6);
  assert.equal(item.presentacion.factorPresentacion, 6);
});

test("un despacho MIXTO cuadra contra el consolidado y se guarda entero", () => {
  // 4 packs de 6 más 5 sueltas: 29. La equivalencia usa las dos mitades, así que
  // la comparación cierra y el snapshot sobrevive.
  const r = mapearVentaATransferencia({
    consumoFisicoConsolidado: [{ productoLocalId: 7, productoBaseId: 70, cantidad: 29 }],
    lineasComerciales: [
      linea({ productoLocalId: 7, cantidad: 4, modoVentaLinea: "NORMAL",
        consumoFisico: { productoLocalId: 7, cantidadStock: 24 },
        baseStock: { factorPack: 6, unidad_medida: "pack" } }),
      linea({ productoLocalId: 7, cantidad: 5, modoVentaLinea: "UNIDAD_REMANENTE",
        consumoFisico: { productoLocalId: 7, cantidadStock: 5 },
        baseStock: { factorPack: 6, unidad_medida: "pack" } }),
    ],
  });
  const item = r.items[0];
  assert.equal(item.cantidad, 29);
  assert.equal(item.presentacion.cantidadPresentada, 4);
  assert.equal(item.presentacion.sueltasEnviadas, 5);
});

test("un KG con decimales compara exacto y no se pierde por punto flotante", () => {
  const r = mapearVentaATransferencia({
    consumoFisicoConsolidado: [{ productoLocalId: 7, productoBaseId: 70, cantidad: 3.25 }],
    lineasComerciales: [
      linea({ productoLocalId: 7, cantidad: 3.25,
        consumoFisico: { productoLocalId: 7, cantidadStock: 3.25 },
        baseStock: { unidad_medida: "kg" } }),
    ],
  });
  assert.equal(r.items[0].presentacion.presentacionEnvio, PRESENTACION.KG);
  assert.equal(r.items[0].presentacion.cantidadPresentada, 3.25);
});

// ═══════════════════════════════════════════════════════════════════════════
// 20. NINGÚN BACKFILL, Y NINGUNA MIGRACIÓN DE MÁS
// ═══════════════════════════════════════════════════════════════════════════

test("la migración es ADITIVA y no rellena ningún histórico", () => {
  const sql = leer("prisma/migrations/20260909170000_presentacion_envio_snapshot/migration.sql")
    .replace(/^\s*--.*$/gm, "");

  // Lo que tiene que estar.
  assert.match(sql, /CREATE TYPE "PresentacionEnvio"/);
  for (const col of [
    "presentacionEnvio", "cantidadPresentada", "sueltasEnviadas",
    "factorPresentacion", "pesoPiezaKg",
  ]) {
    assert.ok(
      new RegExp(`ADD COLUMN IF NOT EXISTS "${col}"`).test(sql),
      `falta la columna ${col}`
    );
  }

  // Lo que NO puede estar. Un backfill acá sería inventar cómo se despachó.
  for (const prohibido of [/\bDROP\b/i, /\bUPDATE\b/i, /\bDELETE\b/i, /\bINSERT\b/i, /\bALTER COLUMN\b/i]) {
    assert.ok(!prohibido.test(sql), `la migración contiene ${prohibido}`);
  }
  // Ninguna columna nueva es obligatoria: los históricos quedan en null.
  assert.ok(!/NOT NULL/i.test(sql), "una columna nueva quedó obligatoria");
});

test("esta tanda agrega UNA migración y ninguna más", () => {
  const dirs = fs
    .readdirSync(path.join(RAIZ, "prisma/migrations"))
    .filter((d) => /^\d/.test(d))
    .sort();
  // El arbol lleva 10: las 8 de antes, la del snapshot de despacho y la de la
  // procedencia de una presentacion adoptada en recepcion. El candado cuenta
  // para que no entre una migracion de contrabando, asi que el numero se
  // actualiza a proposito cuando una tanda agrega la suya.
  // Sube a 11 el 2026-09-13: entró `20260913120000_acuerdo_deposito_local`, el
  // corte de período por relación depósito–local, de otra tanda y autorizada. Lo
  // que este candado afirma —que la del snapshot esté y que no entre ninguna de
  // contrabando— no cambia; por eso se la nombra a ella y no "la última", que
  // ahora es otra.
  // 12 desde el 2026-09-15: la migración de datos que borra la oferta con las
  // referencias en escala de bulto. No rellena ninguna fila histórica: borra una.
  // 15 desde el 2026-09-16: entra `20260916120000_configuracion_lista_por_proveedor`,
  // que saca del código el rango de aumento esperado, el recargo y los impuestos
  // adicionales de las listas de proveedor y los pone en la ficha del proveedor.
  // Cinco columnas nullable en `Proveedor` y una en `ImportacionListaProveedor`,
  // sin DROP y sin backfill. Se declara acá porque eso es lo que este conteo
  // existe para obligar.
  // 16 desde el 2026-09-16: entra `20260916140000_receta_de_lectura_de_listas`,
  // que guarda por proveedor CÓMO se lee su lista de precios —el mapa de
  // columnas y la firma del archivo con el que se confirmó— y qué se decidió
  // para cada importación. Dos columnas en `Proveedor`, tres en la cabecera de
  // importación y una en la fila; todas nullable, sin DROP y sin backfill.
  // 17 desde el 2026-09-17: entra
  // `20260917120000_lectura_por_producto_y_fuera_de_rango`, que guarda por
  // producto y proveedor CÓMO se lee su precio —para no volver a preguntar lo
  // que Emanuel ya contestó— y deja registrado cuándo una persona aceptó un
  // costo que NO cae en el rango del proveedor. Una tabla nueva y dos columnas
  // nullable, sin DROP y sin backfill.
  // 18 desde el 2026-09-17: entra `20260917130000_modo_de_lista_y_no_lo_cambio`,
  // que guarda PARA QUÉ se subió una lista —actualizar precios o solo
  // controlarlos— y qué productos se dejan sin cambiar para un proveedor, para
  // que eso deje de ser una decisión por lista y valga para las que vengan. Una
  // columna nullable en la cabecera de importación y una tabla nueva, sin DROP
  // y sin backfill: las importaciones viejas leen `modo` en null y se
  // interpretan como de actualizar, que es lo que eran.
  // 19 desde el 2026-09-17: entra `20260917150000_precios_por_columna`, que
  // guarda por fila lo que decía CADA columna de precio del archivo. Hace falta
  // porque el archivo no se guarda y hasta ahora de cada fila quedaba solo el
  // precio de la columna elegida: descubrir que se leyó con la equivocada
  // obligaba a volver a subir el archivo. Una sola columna nullable, sin DROP y
  // sin backfill — las filas viejas quedan en null y no admiten cambio de
  // columna, y la pantalla lo dice.
  // ── Y EL 2026-09-20 ENTRÓ LA VIGÉSIMA ──────────────────────────────────
  //
  // `20260920120000_recepcion_motivo_y_sueltas`: tres columnas nullable sobre
  // `PedidoProveedorDetalle` —el motivo de una diferencia, su detalle y las
  // unidades sueltas— para la hoja de corregir una línea al recibir un pedido a
  // proveedor. Aditiva, sin backfill y de OTRO módulo. Se nombra acá porque
  // este candado existe para que ninguna migración aparezca sin que se note.
  // ── Y EL 2026-09-20 ENTRÓ LA VIGÉSIMA PRIMERA ──────────────────────────
  //
  // `20260920190000_decision_de_precio_por_proveedor`: una tabla nueva que
  // guarda lo que ya se decidió sobre el precio de un producto de un proveedor
  // —aceptar el de la factura o dejar el propio— con los dos precios que se
  // compararon, para que la próxima factura no vuelva a preguntar lo mismo.
  // Aditiva, sin backfill y de OTRO módulo. Se nombra acá porque este candado
  // existe para que ninguna migración aparezca sin que se note.
  // ── Y EL 2026-09-20 ENTRÓ LA VIGÉSIMA SEGUNDA ──────────────────────────
  //
  // `20260920223000_linea_de_factura_revisada`: tres columnas sobre
  // `ComprobanteLinea` —la bandera con default `false` y el autor y la fecha
  // nullables— para que "este renglón ya lo controlé" deje de ser estado de
  // React y sobreviva a un refresco. Aditiva, sin backfill y de OTRO módulo. Se
  // nombra acá porque este candado existe para que ninguna migración aparezca
  // sin que se note.
  // ── Y EL 2026-09-21 LA VIGÉSIMA TERCERA ────────────────────────────────
  //
  // `20260921020000_pedido_nacido_de_factura`: una columna booleana con default
  // `false` en `PedidoProveedor`, para los pedidos que nacen de una factura
  // —llegó mercadería de un proveedor al que nadie le pidió nada—. Aditiva, sin
  // backfill y de OTRO módulo. Se nombra por lo mismo que las anteriores.
  // 24 desde el 2026-09-21: entra `20260921160000_llamada_lector_detalle`, una
  // columna de texto nullable en `LlamadaLector` para guardar lo que contestó el
  // servicio de lectura. Aditiva, sin DROP y sin backfill, y de otro módulo: se
  // declara porque eso es lo que este conteo obliga.
  // 25 desde el 2026-09-21: entra `20260921180000_receta_explicada_y_kilos`,
  // cinco columnas nullable —tres en `RecetaProveedor` para la explicación en
  // castellano de cómo se lee el papel del proveedor, y dos en
  // `ComprobanteLinea` para los kilos y el descuento del renglón—. Aditiva, sin
  // DROP y sin backfill, y de otro módulo: se declara porque eso es lo que este
  // conteo obliga.
  // 26 desde el 2026-09-22: entra `20260922010000_giro_de_la_foto`, una columna
  // entera nullable en `ComprobanteArchivo` con los grados que alguien eligió
  // para ver derecha la foto de un comprobante. Aditiva, sin DROP y sin
  // backfill, y de otro módulo: se declara porque eso es lo que este conteo
  // obliga.
  // 27 desde el 2026-09-22: entra `20260922040000_recepcion_sobrevive_al_refresco`,
  // tres columnas nullable —la elección de unidad del renglón del papel, quién
  // pidió cada lectura y las unidades que la hoja dijo que entran al stock—
  // para que lo corregido en una recepción no se pierda al refrescar la
  // pantalla. Sin DROP y sin backfill.
  // Sube a 28 el 2026-09-22: entró `20260922110000_subtotal_corregido`, la
  // columna donde queda el subtotal que alguien —o la cuenta del papel—
  // dijo que dice el renglón, sin pisar lo que el lector leyó.
  // Sube a 29 el 2026-09-22: entró `20260922143000_restaurar_costo_hamburguesa`,
  // que devuelve el costo y el precio de venta que un cierre escribió mal. Es
  // de DATOS y toca dos columnas de seis filas nombradas, con el valor viejo
  // en el WHERE para no pisar una corrección posterior.
  // Sube a 30 el 2026-09-22: entró `20260922150000_variacion_normal_de_precios`,
  // la columna donde cada proveedor dice cuánto se le mueve el precio sin que
  // sea raro. Aditiva, con default 10 y sin backfill.
  // Sube a 31 el 2026-09-22: entró `20260922170000_conceptos_del_pie`, la
  // columna JSON con todo lo que el papel imprime entre el subtotal y el
  // total. Aditiva, nullable, sin backfill.
  // Sube a 32 el 2026-09-23: entró `20260923120000_costo_con_el_pie_del_245`,
  // una migración de DATOS —no de schema— que corrige el costo de los cuatro
  // productos del pedido 245 que se cerraron con "Aceptar el precio nuevo"
  // antes de que el precio llevara los conceptos del pie adentro. No agrega ni
  // borra columnas: son UPDATE con el valor viejo en el WHERE. Se declara acá
  // porque eso es lo que este conteo existe para obligar.
  // Sube a 33 el 2026-09-23: entró `20260923205422_pagos_a_proveedores`, las
  // dos tablas de Finanzas —cuenta por pagar de una compra y sus pagos— con su
  // enum. Aditiva y sin backfill: no toca ninguna tabla de ventas internas.
  // Sube a 34 el 2026-09-24: entró `20260924230000_semana_operativa_ubicacion`,
  // la semana operativa de cada ubicación. Aditiva y sin DROP; su backfill solo
  // INSERTA en la tabla nueva leyendo `AcuerdoDepositoLocal`, que queda como
  // estaba. No toca ninguna tabla de ventas internas.
  // Sube a 35 el 2026-09-25: entró `20260925195156_stock_ingresado_congelado`,
  // un enum y dos columnas nullable sin default en `PedidoProveedorDetalle`.
  // Aditiva, sin backfill. No toca ninguna tabla de ventas internas.
  // Sube a 36 el 2026-09-26: entró `20260926020000_decision_precio_costo_observado`,
  // una columna nullable sin default en `DecisionDePrecioProveedor`. Aditiva,
  // sin backfill. No toca ninguna tabla de ventas internas.
  // Sube a 37 el 2026-09-26: entró `20260926122404_cierre_sin_conteo`, un valor
  // de enum en `EstadoCierrePreparacion` y tres columnas nullable sin default en
  // `CierrePreparacion`. Aditiva, sin backfill. No toca ninguna tabla de ventas
  // internas.
  // Sube a 38 el 2026-09-26: entró `20260926195732_correccion_caja`, una tabla
  // nueva y vacía para las correcciones históricas de caja. Aditiva, sin
  // backfill. No toca ninguna tabla de ventas internas.
  // Sube a 39 el 2026-09-27: entró `20260927120000_libro_stock`, el libro
  // histórico físico de stock. Dos tablas nuevas y triggers; no toca ninguna
  // tabla de ventas internas.
  // Sube a 40 el 2026-09-28: entró `20260928180000_libro_stock_baja_atomica`, la
  // BAJA del libro de stock sin depender del orden de las sentencias. Funciones y
  // dos triggers; no toca ventas internas.
  // Y a 41 el mismo día: entró `20260928150000_stock_diario_indice`, un solo
  // índice sobre `MovimientoStock` para el Stock Diario. No toca ventas internas.
  // Sube a 42 el 2026-09-29: entró `20260929120000_libro_costos`, el Libro de
  // Costos inerte hasta su activación. No toca ventas internas.
  // Y a 43 el mismo día: entró `20260929200000_libro_costo_activacion`, que
  // enciende ese libro. No toca ventas internas.
  // Y a 44 el mismo día: entró `20260929230000_gastos`, tablas nuevas de
  // Finanzas. No toca ventas internas.
  // Sube a 45 el 2026-09-30: entró `20260930120000_auditoria_stock_motivo_principal`,
  // una columna nullable en `AuditoriaStock` —la causa estructurada del ajuste
  // manual— y un CHECK sobre ella. Aditiva, sin backfill. No toca ninguna tabla
  // de ventas internas.
  // Sube a 46 el 2026-10-02: entró `20261002120000_caja_por_operador`, que
  // reemplaza el índice único parcial de la caja abierta de `Turno` por dos —por
  // operador y por cuenta sin operador—. Solo índices, sin datos. No toca ninguna
  // tabla de ventas internas.
  // Sube a 47 el 2026-10-03: entró `20261003120000_cobro_offline`, una tabla
  // nueva con su enum (la evidencia de los cobros offline), sin claves foráneas
  // ni datos. No toca ninguna tabla de ventas internas.
  // Sube a 48 el 2026-10-04: entró `20261004120000_verificacion_efectivo`, dos
  // tablas nuevas de Tesorería (la verificación del efectivo entregado), sin
  // backfill. No toca ninguna tabla de ventas internas.
  // Sube a 49 el 2026-10-04: entró `20261004200000_turno_operativo`, el catálogo
  // de turnos operativos por local y dos columnas NULL en `Turno` y
  // `VerificacionEfectivo`, sin backfill. No toca ninguna tabla de ventas internas.
  // Sube a 50 el 2026-10-05: entró `20261005100000_correccion_turno_operativo_de_caja`,
  // que solo reemplaza el cuerpo de una función de trigger de `Turno`. No toca
  // ninguna tabla de ventas internas.
  // Sube a 51 el 2026-10-06: entró `20261006120000_vinculo_integracion`, una
  // tabla nueva (`VinculoIntegracion`) con FK a `Usuario`. No toca ninguna
  // tabla de ventas internas.
  // Sube a 52 el 2026-10-06: entró `20261006150000_delegacion_integracion`, una
  // tabla nueva (`DelegacionIntegracion`) con FK a `VinculoIntegracion`. No toca
  // ninguna tabla de ventas internas.
  // Sube a 53 el 2026-10-08: entró `20261008120000_receta_dyssa_iva_por_renglon`,
  // un paso de datos sobre `RecetaProveedor` (las percepciones de Dyssa), sin
  // DDL. No toca ninguna tabla de ventas internas.
  // Sube a 54 el 2026-10-09: entró `20261009222956_escalada_a_pro`, una columna
  // nullable en `LlamadaLector` y la tabla nueva `RecetaPropuestaProveedor`.
  // No toca ninguna tabla de ventas internas.
  // Sube a 55 el 2026-10-10: entró `20261010004408_lectura_en_segundo_plano`,
  // columnas nullable en `ComprobanteProveedor` y `LlamadaLector`. No toca
  // ninguna tabla de ventas internas.
  // Sube a 56 el 2026-10-10: entró `20261010025546_tokens_de_cada_llamada`,
  // tres columnas nullable en `LlamadaLector`. No toca ventas internas.
  // Sube a 57 el 2026-10-10: entró `20261010123108_recibir_sin_cerrar`, dos
  // columnas en `PedidoProveedor`, una nullable en `LlamadaLector` y la tabla
  // `CorreccionManualRenglon`. No toca ventas internas.
  // Sube a 58 el 2026-10-10: entró `20261010130441_lectura_interpretada`, tres
  // columnas nullable en `ComprobanteLinea` y una en `ComprobanteProveedor`,
  // más la explicación de las recetas de proveedor. No toca ventas internas.
  // Sube a 59 el 2026-10-10: entró `20261010180000_explicacion_por_tipo`, la
  // tabla `ExplicacionPorTipo`, el CAE del comprobante y las columnas de
  // formato que salen de `RecetaProveedor`. No toca ventas internas.
  // Sube a 60 el 2026-10-12: entró `20261012120000_pedido_cancelado`, dos
  // columnas nullable en `PosTransferencia` para marcar el pedido cancelado en
  // vez de borrarlo. No toca ventas internas.
  // Sube a 61 el 2026-10-14: entró `20261014165350_cierre_forzado`, una columna
  // nullable en `CierrePreparacion` y otra en `Turno` para el cierre forzado.
  // No toca ventas internas.
  // Sube a 62 el mismo día: `20261014191303_caja_de_cuenta_y_retiro_intervenido`,
  // una columna nullable en `Turno` y otra en `RetiroPreparacion`. No toca
  // ventas internas.
  // Sube a 63 el 2026-10-15: `20261015120000_tipo_egreso_caja`, un enum y una
  // columna nullable en `CajaMovimiento`. No toca ventas internas.
  // Sube a 64 el mismo día: `20261015140949_consumo_personal_y_archivo_de_gasto`,
  // tres tablas nuevas (el consumo del personal, sus líneas y la foto de un
  // gasto) y una categoría de gasto. No toca ventas internas.
  // Sube a 65 el mismo día: `20261015154425_empleados`, Empleado y sus locales
  // con su relleno desde los operadores. No toca ventas internas.
  // Sube a 66 el mismo día: `20261015164915_compra_con_saldo`, una tabla nueva
  // sin relleno. No toca ventas internas.
  // Sube a 67 el mismo día: `20261015232632_operadores_y_empleados_por_local`,
  // el local de cada operador y empleado. No toca ventas internas.
  // Sube a 68 el 2026-10-17: `20261017120000_permiso_ventas_ver_dia`, solo
  // agrega un permiso a roles existentes. No toca ventas internas.
  // Sube a 69 el 2026-10-18: `20261018120000_permisos_proveedores_dueno_local`,
  // solo agrega permisos de proveedores a DUEÑO_LOCAL. No toca ventas internas.
  // Sube a 70 el 2026-10-18: `20261018180000_permisos_proveedores_eliminar_y_listas`,
  // dos permisos más de proveedores para DUEÑO_LOCAL. No toca ventas internas.
  // Sube a 71 el 2026-10-19: `20261019120000_operador_sesion_invalidada_en`, una
  // columna nula en OperadorLocal. No toca ventas internas.
  // Sube a 72 el 2026-10-19: `20261019180000_usuario_sesion_invalidada_en`, una
  // columna nula en Usuario. No toca ventas internas.
  // Sube a 73 el 2026-10-19: `20261019190000_cobros_offline_turno_terminado_a_pendiente`,
  // un UPDATE de CobroOffline. No toca ventas internas.
  // Sube a 74 el 2026-10-19: `20261019200000_gasto_modalidad_sueldo`, una
  // columna nula en Gasto con su relleno. No toca ventas internas.
  // Sube a 75 el 2026-10-20: `20261020120000_control_de_stock`, dos tablas
  // nuevas y una columna nula en AuditoriaStock. No toca ventas internas.
  // Sube a 76 el mismo día: `20261020120100_permisos_control_stock_dueno_local`,
  // solo agrega dos permisos a DUEÑO_LOCAL. No toca ventas internas.
  // Sube a 77 el mismo día: `20261020180000_permisos_control_stock_encargado`,
  // solo agrega dos permisos a ENCARGADO. No toca ventas internas.
  // Sube a 78 el 2026-10-20: `20261020200000_control_stock_diferencias`, dos
  // columnas nulas y una tabla nueva del Control de stock. No toca ventas internas.
  // Sube a 79 el mismo día: `20261020210000_control_stock_decision_no_contados`,
  // dos columnas nulas en `ControlStock`. No toca ventas internas.
  // Sube a 80 el 2026-10-22: `20261022120000_descartar_propuesta_coca_cola_sin_factura`,
  // borra una receta PROPUESTA de Coca-Cola. No toca ventas internas.
  // Sube a 81 el 2026-10-22: `20261022180000_control_stock_sistema_al_contar`,
  // una columna nula en `ConteoControlStock`. No toca ventas internas.
  // Sube a 82 el 2026-10-22: `20261022215306_deposito_revision_de_linea`, una
  // columna nula en `PosTransferenciaDetalle`. No toca ventas internas.
  // Sube a 83 el 2026-10-24: `20261024000040_lista_producto_que_no_viene`, una
  // tabla nueva para "No viene en esta lista". No toca ventas internas.
  // Sube a 84 el 2026-10-24: `20261024120000_permiso_turnos_y_cierres`, un
  // permiso más en el rol DUEÑO_LOCAL. No toca ventas internas.
  // Sube a 85 el 2026-10-24: `20261024135738_lista_kilos_por_pieza`, dos
  // columnas nulas para los kilos de la pieza en las listas de proveedor. No
  // toca ventas internas.
  // Sube a 86 el 2026-10-24: `20261024164309_lista_renglon_que_no_es_el_producto`,
  // una tabla nueva para el «No» de "Pueden ser de…" en las listas de
  // proveedor. No toca ventas internas.
  // Sube a 87 el 2026-10-24: `20261024190123_lista_producto_sumado`, una tabla
  // nueva para los aceptados de "Pueden ser de…". No toca ventas internas.
  // Sube a 88 el 2026-10-24: `20261024193235_lista_sumados_de_antes`, de datos:
  // reconstruye la marca de los «✓ Sí» de antes en las listas de proveedor. No
  // toca ventas internas.
  // Sube a 89 el 2026-10-24: `20261024204758_lista_pueden_ser`, aditiva: guarda
  // el paquete 2 de una lista de proveedor. No toca ventas internas.
  // Sube a 90 el 2026-10-26: `20261026005002_detalle_llego_sin_papel`, aditiva:
  // una columna nula en la línea de un pedido a proveedor. No toca ventas internas.
  // Sube a 91 el 2026-10-26: `20261026030000_comprobante_linea_acomodo`, aditiva:
  // una columna nula en la fila de un comprobante de proveedor. No toca ventas internas.
  // Sube a 92 el 2026-10-26: `20261026032827_renglon_no_vino_y_corregido`, aditiva:
  // dos columnas en la fila de un comprobante de proveedor. No toca ventas internas.
  // Sube a 93 el 2026-10-28: `20261028120000_arcor_362_pie_leido`, de datos: el pie
  // leído de UN comprobante de proveedor (Arcor #362). No toca ventas internas.
  // Sube a 94 el 2026-10-28: `20261028180000_preparado_tres_decimales`, ensancha
  // `PosTransferenciaDetalle.preparado` a (13,3). No toca ventas internas.
  // Sube a 95 el 2026-10-28: `20261028200000_detalle_resuelto_por_deposito`, aditiva:
  // una columna nula en `PosTransferenciaDetalle`. No toca ventas internas.
  // Sube a 96 el 2026-10-29: `20261029120000_maximo_stock_por_categoria`, aditiva:
  // la tabla `MaximoStockCategoria`. No toca ventas internas.
  // Sube a 97 el 2026-10-30: `20261030220000_precios_bajo_su_regla`, de datos: precios
  // de venta de `ProductoLocal`. No toca ventas internas.
  // Sube a 98 el 2026-10-30: `20261030230000_precios_sin_regla`, de datos: precio y
  // margen de `ProductoLocal`. No toca ventas internas.
  // Sube a 99 el 2026-10-30: `20261030235000_promociones_vuelven`, de datos: 12 combos
  // de `ProductoLocal`. No toca ventas internas.
  // Sube a 100 el 2026-10-31: `20261031120000_transferencia_presentacion_valorizada`,
  // seis columnas nullable en `TransferenciaDetalle` con la presentación con la
  // que se valorizó cada línea, y su relleno. No toca ventas internas.
  // Sube a 101 el 2026-10-31: `20261031180000_fila_lista_contenido_ml`, aditiva: una
  // columna nula en `ImportacionListaFila`. No toca ventas internas.
  // Sube a 102 el 2026-11-03: `20261103120000_precios_del_30_10_vuelven_a_su_regla`, de
  // datos: corrige las dos correcciones de precios del 30/10. No toca ventas internas.
  // Sube a 103 el 2026-11-03: `20261103142413_pedido_cambiar_por_otro`, aditiva: una
  // columna nula en `PosTransferenciaDetalle` y otra en `TransferenciaDetalle`, que
  // solo escribe el envío de un pedido. No toca ventas internas.
  // Sube a 104 el 2026-11-03: `20261103210000_recargo_fijo_en_cada_unidad`, de
  // datos: recalcula precios con recargo fijo por unidad. No toca ventas internas.
  // Sube a 105 el 2026-11-03: `20261103230000_tercer_nivel_empaque`, columnas nulas
  // del tercer nivel de empaque (en `TransferenciaDetalle`, `sueltosPorUnidadCongelado`)
  // que nadie escribe todavía. No toca ventas internas.
  // Sube a 106 el 2026-11-04: `20261104120000_nombre_del_bulto`, una columna nula en
  // `ProductoBase`. No toca ventas internas.
  // Sube a 107 el 2026-11-04: `20261104200000_componente_con_sueltos_congelados`,
  // una columna nula en `VentaDetalleComponente` (el N de los componentes de
  // combo). No toca ventas internas.
  // Sube a 108 el 2026-11-05: `20261105220000_lista_machea_por_nombre_vinculado`,
  // un valor al final del enum `TipoCoincidenciaLista`. No toca ventas internas.
  // Sube a 109 el 2026-11-07: `20261107025108_propuesta_ia_renglon`, una tabla
  // nueva `PropuestaIaRenglon` (recepción de compras). No toca ventas internas.
  // Sube a 110 el 2026-11-07: `20261107180000_mortadela_paladini_vuelve_a_su_precio`,
  // un paso de datos sobre el costo de la Mortadela Paladini, autorizado. No
  // toca ventas internas. El número va escrito a propósito: leído de las
  // carpetas se compararía contra sí mismo y no atajaría ninguna de contrabando.
  // Sube a 111 el 2026-11-10: `20261110120000_descuento_aplica_a`, una columna
  // nula en `ComprobanteLinea` (recepción de compras). No toca ventas internas.
  // Sube a 112 el 2026-11-11: `20261111120000_hoja_impresa`, una columna nula
  // en `ComprobanteProveedor` (recepción de compras). No toca ventas internas.
  // Sube a 113 el 2026-12-03: `20261203120000_importes_venta_corregida`, un
  // paso de datos sobre el recargo y la ganancia de las ventas corregidas por
  // la corrección completa. No toca el snapshot de presentación.
  // Sube a 114 el 2026-12-03: `20261203200000_costo_de_cada_llamada`, dos
  // columnas nulas en `LlamadaLector` (la bitácora de la IA). No toca ventas
  // internas.
  // Sube a 115 el 2026-12-03: `20261203230000_mcp_oauth`, cuatro tablas nuevas
  // del servidor MCP. No toca ventas internas.
  // Sube a 116 el 2026-12-04: `20261204010000_mcp_escritura`, una columna nula
  // en `McpLlamada` y la tabla `McpConfirmacion`. No toca ventas internas.
  // Sube a 117 el 2026-12-04: `20261204120000_bitacora_origen`, una columna
  // nula en `AuditoriaBitacora`. No toca ventas internas.
  assert.ok(dirs.includes("20261204120000_bitacora_origen"));
  // Sube a 118 el 2026-12-04: `20261204130000_comprobante_huella`, una columna
  // nula y su índice en `ComprobanteProveedor`. No toca ventas internas.
  assert.ok(dirs.includes("20261204130000_comprobante_huella"));
  // Sube a 119 el 2026-12-04: `20261204140000_renglon_dividido_y_surtido`, tres
  // columnas nulas en `ComprobanteLinea` y la tabla `CodigoProveedorSurtido`.
  // No toca ventas internas.
  // Sube a 120 el 2026-12-04: `20261204160000_pedido_desde_el_chat`, dos tablas
  // nuevas (lo por aceptar de un pedido del local y la huella de cada renglón
  // del chat). No toca ventas internas.
  // Sube a 121 el 2026-12-04: `20261204221630_venta_en_espera`, dos tablas
  // nuevas para la venta en espera del POS. No toca ventas internas: la
  // transferencia de una venta retomada la genera `pos-ventas/crear`, igual
  // que la de cualquier venta.
  // Sube a 122 el 2026-12-05: `20261205004808_venta_en_espera_version`, una
  // columna con default en `VentaEnEspera` para editarla desde el chat. No toca
  // ventas internas: editarla no genera transferencia.
  // Sube a 123 el 2026-12-05: `20261205180000_bitacora_operacion`, una columna
  // nula y su índice en `AuditoriaBitacora`. No toca ventas internas.
  // Sube a 124 el 2026-12-06: `20261206120000_anular_gastos_y_pagos`, columnas
  // nulas de anulación en `Gasto`, `PagoGasto` y `PagoProveedor`. No toca
  // ventas internas.
  // Sube a 125 el 2026-12-06: `20261206200000_historia_precio_venta`, la tabla
  // `PrecioVentaVersion` y dos columnas nulas en el libro de costos. No toca
  // ventas internas.
  // Sube a 126 el 2026-12-06: `20261206230000_prueba_erp`, dos tablas nuevas
  // de la sesión de prueba del MCP. No toca ventas internas.
  // Sube a 127 el 2026-12-06: `20261206233000_reversion_prueba_erp`, un enum y
  // cuatro columnas nulas en las tablas de la prueba. No toca ventas internas.
  // Sube a 128 el 2026-12-07: `20261207120000_anular_recepcion`, seis columnas
  // nulas en `PedidoProveedor` y `CuentaPorPagarProveedor`. No toca ventas
  // internas.
  // Sube a 130 el 2026-12-07: `20261207150000_origen_movimiento_caja` y
  // `20261207150100_origen_venta_correccion`, un enum y una columna nula en
  // `CajaMovimiento` y otra en `VentaCorreccion`. No tocan ventas internas.
  // Sube a 132 el 2026-12-08: `20261208120000_registro_de_errores_y_llamadas` y
  // `20261208130000_diagnostico_por_empresa`, los registros del diagnóstico. No
  // tocan ventas internas.
  // Sube a 133 el 2026-12-15: `20261215120000_mozzarella_paladini_por_peso`,
  // un dato de una ficha (la 3749) y su fila de la Bitácora. No toca ventas
  // internas.
  // Sube a 134 el 2026-12-16: `20261216180000_edicion_de_lectura_del_renglon`,
  // una columna JSON nula en `ComprobanteLinea` (DAB #1104). No toca ventas
  // internas.
  // Sube a 135 el 2026-12-17: `20261217120000_reparacion_costo_venta`, la
  // tabla `ReparacionCostoVenta` del INC-0016, vacía. No toca el snapshot de
  // las ventas internas (la reparación, que sí toca su costo, es otra
  // migración, generada contra la base).
  // Sube a 136 el mismo día: `20261217190000_reparacion_costo_venta_fuente`,
  // la fuente del costo en esa tabla. No toca el snapshot.
  // Sube a 137 el mismo día: `20261217200000_reparacion_costo_dividido_por_el_pack`,
  // la reparación del INC-0016, generada contra la base de pruebas. Corrige el
  // costo y la ganancia de renglones de venta interna; no toca el snapshot.
  // Sube a 138 el 2026-12-18: `20261218120000_local_no_confirma_recepcion`,
  // una columna booleana en `Local`. No toca el snapshot.
  // Sube a 139 el mismo día: `20261218024700_reparacion_costo_cantidad_en_unidades`,
  // la reparación del INC-0017, generada contra la base de producción. Corrige
  // el costo y la ganancia de renglones de venta interna; no toca el snapshot.
  // Sube a 140 el mismo día: `20261218150000_idempotencia_pago_cuenta_corriente`
  // (AUD-23), una columna nula y un índice único en `MovimientoCuenta`. No toca
  // el snapshot.
  // Sube a 141 el mismo día: `20261218233000_idempotencia_caja_movimiento`
  // (AUD-24), una columna nula y un índice único en `CajaMovimiento`. No toca
  // el snapshot.
  // Sube a 142 el 2026-12-19: `20261219010000_idempotencia_ajuste_stock`
  // (AUD-26), una columna nula y un índice único en `AuditoriaStock`. No toca
  // el snapshot.
  // Sube a 143 el 2026-12-20: `20261220120000_puntos_acreditables_de_la_venta`
  // (AUD-42), una columna nula en `Venta`. No toca el snapshot.
  // Sube a 144 el 2026-12-20: `20261220041946_venta_local_fecha_indice`
  // (AUD-52), un índice (localId, fecha) en `Venta`. No toca el snapshot.
  // Sube a 146 el 2026-12-20: `20261220152452_origen_anotado_de_stock` y
  // `20261220152536_sin_origen_30_09_anotacion` (SIN-ORIGEN-30-09): una tabla
  // nueva y su llenado. No tocan el snapshot.
  // Sube a 147 el 2026-12-21: `20261221001952_venta_detalle_sin_costo`
  // (AUD-56), una columna con default en VentaDetalle. No toca el snapshot.
  // Sube a 148 el 2026-12-21: `20261221034002_puntos_no_descontados_en_la_anulacion`
  // (AUD-61), una columna nullable en ClientePuntoMovimiento. No toca el snapshot.
  // Sube a 149 el 2026-12-21: `20261221101758_pedido_proveedor_clave_de_intento`
  // (AUD-57), dos columnas nullable y un índice único en PedidoProveedor. No
  // toca el snapshot.
  // Sube a 150 el 2026-12-29: `20261229150000_regla_del_deposito`, de datos: el
  // costo y el % de las filas de los locales. No toca el snapshot.
  // Sube a 151 el 2026-12-30: `20261230220000_medio_del_cobro_de_fiado`, dos
  // columnas nullable y un índice único en MovimientoCuenta. No toca el snapshot.
  assert.equal(dirs.length, 151);
  assert.ok(dirs.includes("20261230220000_medio_del_cobro_de_fiado"));
  assert.ok(dirs.includes("20261229150000_regla_del_deposito"));
  assert.ok(dirs.includes("20261221101758_pedido_proveedor_clave_de_intento"));
  assert.ok(dirs.includes("20261221001952_venta_detalle_sin_costo"));
  assert.ok(dirs.includes("20261221034002_puntos_no_descontados_en_la_anulacion"));
  assert.ok(dirs.includes("20261220041946_venta_local_fecha_indice"));
  assert.ok(dirs.includes("20261220152536_sin_origen_30_09_anotacion"));
  assert.ok(dirs.includes("20261220120000_puntos_acreditables_de_la_venta"));
  assert.ok(dirs.includes("20261219010000_idempotencia_ajuste_stock"));
  assert.ok(dirs.includes("20261218233000_idempotencia_caja_movimiento"));
  assert.ok(dirs.includes("20261218150000_idempotencia_pago_cuenta_corriente"));
  assert.ok(dirs.includes("20261206233000_reversion_prueba_erp"));
  assert.ok(dirs.includes("20261207120000_anular_recepcion"));
  assert.ok(dirs.includes("20261206230000_prueba_erp"));
  assert.ok(dirs.includes("20261205180000_bitacora_operacion"));
  assert.ok(dirs.includes("20261205004808_venta_en_espera_version"));
  assert.ok(dirs.includes("20261204221630_venta_en_espera"));
  assert.ok(dirs.includes("20261204160000_pedido_desde_el_chat"));
  assert.ok(dirs.includes("20261204140000_renglon_dividido_y_surtido"));
  assert.ok(dirs.includes("20261204010000_mcp_escritura"));
  assert.ok(dirs.includes("20261203230000_mcp_oauth"));
  assert.ok(dirs.includes("20261203200000_costo_de_cada_llamada"));
  assert.ok(dirs.includes("20261203120000_importes_venta_corregida"));
  assert.ok(dirs.includes("20261111120000_hoja_impresa"));
  assert.ok(dirs.includes("20261107180000_mortadela_paladini_vuelve_a_su_precio"));
  assert.ok(dirs.includes("20261110120000_descuento_aplica_a"));
  assert.ok(dirs.includes("20261015164915_compra_con_saldo"));
  assert.ok(dirs.includes("20261015232632_operadores_y_empleados_por_local"));
  assert.ok(dirs.includes("20261015154425_empleados"));
  assert.ok(dirs.includes("20261015120000_tipo_egreso_caja"));
  assert.ok(dirs.includes("20261015140949_consumo_personal_y_archivo_de_gasto"));
  assert.ok(dirs.includes("20260909170000_presentacion_envio_snapshot"));
  assert.ok(dirs.includes("20260913120000_acuerdo_deposito_local"));
});
