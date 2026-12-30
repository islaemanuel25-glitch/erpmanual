// UNA HISTÓRICA ABIERTA SE PUEDE RECIBIR, SIN INVENTARLE UN PASADO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/transferencias/adopcionDePresentacion.test.mjs
//
// ── EL CASO REAL ────────────────────────────────────────────────────────
//
// La transferencia #176 se creó antes de que el sistema congelara la
// presentación. Lo único escrito es la cantidad física:
//
//     COCA COLA 2L — Enviado 40 UNIDAD
//
// aunque hoy ese producto se trabaja en CAJÓN x8. **Eso es correcto**: nadie
// anotó cómo salió, y dividir 40 por el factor de hoy sería afirmar un hecho que
// nadie observó. Por eso no hay backfill.
//
// Pero el operador tiene cinco cajones en la mano. La salida es que él ADOPTE
// explícitamente la presentación de hoy PARA CONTAR — un hecho nuevo, de la
// recepción, con su autor y su fecha.
//
// ── LO QUE ESTOS CANDADOS DEFIENDEN ─────────────────────────────────────
//
// Que esa adopción no se pueda confundir después con un despacho registrado,
// que no redondee nunca, y que una vez tomada no vuelva a depender del catálogo.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { piezasToKg } from "@/lib/conversiones/stock";
import {
  MOTIVOS_ADOPCION,
  ORIGEN_PRESENTACION,
  admiteAdopcion,
  conversionParaAdoptar,
  hayPresentacionDistinta,
  origenDePresentacion,
} from "./adopcionDePresentacion.js";
import { descriptorDeEnvio, firmaDeEdicion, nombreDePresentacion } from "./presentacionEnvio.js";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import FichaProductoRecepcion from "@/components/transferencias/FichaProductoRecepcion";
// Los rótulos del bloque de adopción ya no se importan porque ya no existen. Los
// candados que afirman su AUSENCIA usan el texto literal a propósito: importar
// una constante para comprobar que no está es imposible, y escribirla acá deja
// el texto exacto que hay que buscar si alguien lo reintroduce.
import {
  escalaDeRecepcion,
  esPiezaParaRecepcion,
  pesoPiezaParaRecepcion,
  planificarRecepcion,
} from "./recepcionServidor.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const leer = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");
const codigoDe = (rel) =>
  leer(rel).replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const RUTA = "app/api/transferencias/adoptar-presentacion/route.js";
const FICHA = "components/transferencias/FichaProductoRecepcion.jsx";

/** Una línea histórica con la forma del DTO de `/api/transferencias/detalle`. */
const dtoHistorico = (extra = {}) => ({
  nombre: "COCA COLA 2L",
  cantidadEnviada: 40,
  cantidadRecibida: null,
  recibidoUnidadesSueltas: 0,
  agregadoEnRecepcion: false,
  unidadEnviada: "UNIDAD",
  factorPack: 8,
  unidadMedida: "cajon",
  presentacionEnvio: null,
  cantidadPresentada: null,
  sueltasEnviadas: null,
  factorPresentacion: null,
  pesoPiezaKg: null,
  presentacionAdoptadaAt: null,
  presentacionActual: { presentacion: "CAJON", factor: 8, pesoPiezaKg: null },
  ...extra,
});

/** La MISMA línea después de que el servidor persistió la adopción. */
const dtoAdoptado = (extra = {}) =>
  dtoHistorico({
    presentacionEnvio: "CAJON",
    cantidadPresentada: 5,
    sueltasEnviadas: 0,
    factorPresentacion: 8,
    presentacionAdoptadaAt: "2026-09-10T12:00:00.000Z",
    ...extra,
  });
const MIGRACION = "prisma/migrations/20260910120000_presentacion_adoptada_en_recepcion/migration.sql";

/** El catálogo de HOY: el producto pasó a trabajarse en cajones de 8. */
const CAJON_X8 = { presentacion: "CAJON", factor: 8, pesoPiezaKg: null };

/** Una fila de `TransferenciaDetalle` histórica, tal como la devuelve Prisma. */
const historica = (extra = {}, base = {}) => ({
  id: 1,
  cantidad: 40,
  unidadEnviada: "UNIDAD",
  recibido: null,
  recibidoUnidadesSueltas: null,
  motivoPrincipal: null,
  agregadoEnRecepcion: false,
  presentacionEnvio: null,
  cantidadPresentada: null,
  sueltasEnviadas: null,
  factorPresentacion: null,
  pesoPiezaKg: null,
  presentacionAdoptadaAt: null,
  presentacionAdoptadaPorId: null,
  producto: {
    base: {
      id: 10,
      nombre: "COCA COLA 2L",
      unidad_medida: "cajon",
      factor_pack: 8,
      es_combo: false,
      ...base,
    },
  },
  ...extra,
});

// ═══════════════════════════════════════════════════════════════════════════
// 9. SIN ADOPTAR, LA HISTÓRICA SIGUE DICIENDO LO QUE DECÍA
// ═══════════════════════════════════════════════════════════════════════════

test("9. una histórica sin adopción conserva su lectura legacy", () => {
  const d = historica();
  const e = escalaDeRecepcion(d);

  assert.equal(e.registrado, false, "se hizo pasar por registrada");
  assert.equal(e.unidad, "UNIDAD");
  assert.equal(e.factorPack, 1);
  assert.equal(e.cantidad, 40, "la cantidad histórica es la física y no se reinterpreta");
  assert.equal(origenDePresentacion(d), null, "sin snapshot no hay procedencia que declarar");
});

test("9b. y el catálogo de hoy sí dice otra cosa, que es lo que habilita ofrecerlo", () => {
  const d = historica();
  assert.equal(hayPresentacionDistinta(CAJON_X8, escalaDeRecepcion(d).envio), true);
  assert.equal(admiteAdopcion(d).ok, true);
});

// ═══════════════════════════════════════════════════════════════════════════
// 10-11. LA CONVERSIÓN: COMPLETOS Y RESTO, NUNCA UNA FRACCIÓN DE BULTO
// ═══════════════════════════════════════════════════════════════════════════

test("10. 40 físicas en CAJÓN x8 son 5 completos y 0 sueltas", () => {
  const c = conversionParaAdoptar({ fisicasM: 40000, presentacion: "CAJON", factor: 8 });
  assert.equal(c.ok, true, c.motivo);
  assert.equal(c.cantidadPresentada, 5);
  assert.equal(c.sueltasEnviadas, 0);
  assert.equal(c.factorPresentacion, 8);
  assert.equal(c.pesoPiezaKg, null);
  // Y la cuenta cierra contra la física, que es la autoridad.
  assert.equal(c.cantidadPresentada * c.factorPresentacion + c.sueltasEnviadas, 40);
});

test("11. 42 físicas en CAJÓN x8 son 5 completos y 2 sueltas", () => {
  const c = conversionParaAdoptar({ fisicasM: 42000, presentacion: "CAJON", factor: 8 });
  assert.equal(c.ok, true, c.motivo);
  assert.equal(c.cantidadPresentada, 5);
  assert.equal(c.sueltasEnviadas, 2);
  assert.equal(c.cantidadPresentada * c.factorPresentacion + c.sueltasEnviadas, 42);

  // Lo que NO es: 5,25 cajones. Ese número no existe en el depósito, y el
  // decimal es el mismo error de exactitud que todo este modelo evita.
  assert.notEqual(c.cantidadPresentada, 5.25);
  assert.ok(Number.isInteger(c.cantidadPresentada));
  assert.ok(Number.isInteger(c.sueltasEnviadas));
});

test("11b. un PACK y un KG también, cada uno en su escala", () => {
  const pack = conversionParaAdoptar({ fisicasM: 29000, presentacion: "PACK", factor: 6 });
  assert.deepEqual(
    { c: pack.cantidadPresentada, s: pack.sueltasEnviadas },
    { c: 4, s: 5 },
    "4 × 6 + 5 = 29"
  );

  // Los kilos admiten decimales: no hay conversión, se nombra lo mismo bien.
  const kg = conversionParaAdoptar({ fisicasM: 3250, presentacion: "KG" });
  assert.equal(kg.ok, true);
  assert.equal(kg.cantidadPresentada, 3.25);
  assert.equal(kg.sueltasEnviadas, 0);
  assert.equal(kg.factorPresentacion, null);
});

test("11c. un agrupado sin factor conocido NO se adopta: no se inventa un bulto", () => {
  for (const factor of [null, 1, 0, "x"]) {
    const c = conversionParaAdoptar({ fisicasM: 40000, presentacion: "CAJON", factor });
    assert.equal(c.ok, false, `factor ${factor} pasó`);
    assert.equal(c.motivo, MOTIVOS_ADOPCION.FACTOR_INVALIDO);
  }
});

test("11d. media unidad suelta no se puede representar, y no se redondea", () => {
  // 42,5 físicas en cajones de 8: el resto sería media unidad. No existe.
  const c = conversionParaAdoptar({ fisicasM: 42500, presentacion: "CAJON", factor: 8 });
  assert.equal(c.ok, false);
  assert.equal(c.motivo, MOTIVOS_ADOPCION.NO_REPRESENTABLE);
});

// ═══════════════════════════════════════════════════════════════════════════
// 12-13. UNA VEZ ADOPTADA, GOBIERNA ELLA Y NO EL CATÁLOGO
// ═══════════════════════════════════════════════════════════════════════════

/** La misma línea, después de que el servidor persistió la adopción. */
const adoptada = (extra = {}, base = {}) =>
  historica(
    {
      presentacionEnvio: "CAJON",
      cantidadPresentada: 5,
      sueltasEnviadas: 0,
      factorPresentacion: 8,
      pesoPiezaKg: null,
      presentacionAdoptadaAt: new Date("2026-09-10T12:00:00Z"),
      presentacionAdoptadaPorId: 4,
      ...extra,
    },
    base
  );

test("12. guardar y recargar conserva la adopción, y su procedencia", () => {
  const d = adoptada();
  const e = escalaDeRecepcion(d);

  assert.equal(e.unidad, "BULTO");
  assert.equal(e.factorPack, 8);
  assert.equal(e.cantidad, 5);
  assert.equal(e.sueltas, 0);

  // ── Y NO SE HACE PASAR POR UN DESPACHO REGISTRADO ───────────────────
  //
  // Es lo que más importa de este archivo: los cinco campos son los mismos que
  // usa el snapshot de despacho, así que sin la marca esta línea afirmaría que
  // el origen la despachó en cajones. Nadie registró eso.
  assert.equal(origenDePresentacion(d), ORIGEN_PRESENTACION.ADOPTADA);
  assert.notEqual(origenDePresentacion(d), ORIGEN_PRESENTACION.DESPACHO);

  // La cantidad física histórica sigue intacta: es la que movió stock.
  assert.equal(Number(d.cantidad), 40);
});

test("12b. las tres procedencias se distinguen, y el default no necesita backfill", () => {
  // Sin snapshot: reconstruida del catálogo de hoy.
  assert.equal(origenDePresentacion(historica()), null);

  // Con snapshot y SIN marca de adopción: se despachó así. Es el default
  // correcto para las filas que la tanda anterior escribió, sin tocarlas.
  assert.equal(
    origenDePresentacion(historica({ presentacionEnvio: "CAJON", cantidadPresentada: 6 })),
    ORIGEN_PRESENTACION.DESPACHO
  );

  // Agregada en recepción: la escala salió del catálogo al informarla.
  assert.equal(
    origenDePresentacion(
      historica({ presentacionEnvio: "PACK", cantidadPresentada: 0, agregadoEnRecepcion: true })
    ),
    ORIGEN_PRESENTACION.NO_DECLARADO
  );

  // Y adoptada.
  assert.equal(origenDePresentacion(adoptada()), ORIGEN_PRESENTACION.ADOPTADA);
});

test("13. cambiar el factor del catálogo DESPUÉS de adoptar no cambia la recepción", () => {
  // Alguien edita `factor_pack` de 8 a 12 entre adoptar y confirmar.
  const d = adoptada({ recibido: 5, recibidoUnidadesSueltas: 0 }, { factor_pack: 12 });

  assert.equal(escalaDeRecepcion(d).factorPack, 8, "leyó el factor de hoy");

  const r = planificarRecepcion([d]);
  assert.equal(r.ok, true, `no se pudo planificar: ${r.error}`);
  const plan = r.planes.get(1);
  assert.equal(plan.enviadaUnidades, 40, "5 × 8, con el factor congelado");
  assert.equal(plan.recibidaUnidades, 40);
  assert.equal(plan.hayDiferencia, false);

  // CONTRAPRUEBA: sin adoptar, esa misma edición sí se cuela en la lectura.
  const sinAdoptar = historica({ unidadEnviada: "BULTO", cantidad: 5 }, { factor_pack: 12 });
  assert.equal(escalaDeRecepcion(sinAdoptar).factorPack, 12, "la contraprueba dejó de probar");
});

test("13b. y una línea ya adoptada no se puede volver a adoptar", () => {
  const r = admiteAdopcion(adoptada());
  assert.equal(r.ok, false);
  assert.equal(r.motivo, MOTIVOS_ADOPCION.YA_TIENE_SNAPSHOT);
});

// ═══════════════════════════════════════════════════════════════════════════
// 14. PIEZA: NI SE REDONDEA NI SE INVENTA
// ═══════════════════════════════════════════════════════════════════════════

test("14. una PIEZA solo se adopta si la equivalencia es exacta", () => {
  // 2 piezas enteras: válido, y el peso queda congelado.
  const ok = conversionParaAdoptar({ fisicasM: 2000, presentacion: "PIEZA", pesoPiezaKg: 4.5 });
  assert.equal(ok.ok, true, ok.motivo);
  assert.equal(ok.cantidadPresentada, 2);
  assert.equal(ok.pesoPiezaKg, 4.5);
  assert.equal(piezasToKg(ok.cantidadPresentada, ok.pesoPiezaKg), 9);

  // 3,25 físicas: eso no es una cantidad de piezas. No se redondea a 3.
  const roto = conversionParaAdoptar({ fisicasM: 3250, presentacion: "PIEZA", pesoPiezaKg: 4.5 });
  assert.equal(roto.ok, false);
  assert.equal(roto.motivo, MOTIVOS_ADOPCION.NO_REPRESENTABLE);
  assert.equal(roto.cantidadPresentada, undefined, "devolvió un número igual");

  // Sin peso tampoco: de ese número sale cuántos kilos entran al destino.
  for (const peso of [null, 0, -1, "x"]) {
    const sinPeso = conversionParaAdoptar({ fisicasM: 2000, presentacion: "PIEZA", pesoPiezaKg: peso });
    assert.equal(sinPeso.ok, false, `peso ${peso} pasó`);
    assert.equal(sinPeso.motivo, MOTIVOS_ADOPCION.PESO_INVALIDO);
  }
});

test("14b. una PIEZA adoptada acredita kilos con el peso congelado", () => {
  const d = adoptada({
    presentacionEnvio: "PIEZA",
    cantidadPresentada: 2,
    factorPresentacion: null,
    pesoPiezaKg: 4.5,
    cantidad: 2,
    recibido: 2,
  }, {
    unidad_medida: "kg", modoCompraProveedor: "UNIDAD", modoVentaDeposito: "PIEZA",
    pesoReferenciaKg: 9.9, factor_pack: 1,
  });

  assert.equal(esPiezaParaRecepcion(d), true);
  assert.equal(pesoPiezaParaRecepcion(d), 4.5, "leyó el peso vivo");

  const plan = planificarRecepcion([d]).planes.get(1);
  assert.equal(piezasToKg(plan.recibida, pesoPiezaParaRecepcion(d)), 9, "2 × 4,5 = 9 KG");
});

// ═══════════════════════════════════════════════════════════════════════════
// 15-16. LOS LÍMITES: NI BACKFILL, NI PISAR UNA HISTORIA REGISTRADA
// ═══════════════════════════════════════════════════════════════════════════

test("15. la migración es ADITIVA y no rellena ninguna de las 6388 históricas", () => {
  const sql = leer(MIGRACION).replace(/^\s*--.*$/gm, "");

  assert.match(sql, /ADD COLUMN IF NOT EXISTS "presentacionAdoptadaAt"/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS "presentacionAdoptadaPorId"/);

  // ── LOS PATRONES SON A NIVEL SENTENCIA, NO PALABRA SUELTA ────────────
  //
  // `\bUPDATE\b` matchea "ON UPDATE CASCADE", que es la acción referencial que
  // Prisma genera para toda clave foránea opcional — justo lo que SÍ queremos
  // que haya. Un candado que se dispara con la forma correcta no informa nada, y
  // el remedio sería sacarle el `ON UPDATE` a la FK, que además haría derivar el
  // schema. Es el mismo criterio que `precisionStock.test.mjs` ya escribió para
  // la baseline; se reusa en vez de inventar un tercero.
  for (const [nombre, patron] of [
    ["DROP", /\bDROP\s+(COLUMN|TABLE|CONSTRAINT|INDEX|TYPE)\b/i],
    ["UPDATE de datos", /UPDATE\s+"/],
    ["INSERT INTO", /INSERT\s+INTO/i],
    ["DELETE FROM", /DELETE\s+FROM/i],
    ["TRUNCATE", /\bTRUNCATE\b/i],
    ["ALTER COLUMN", /\bALTER\s+COLUMN\b/i],
  ]) {
    assert.equal(patron.test(sql), false, `la migración contiene ${nombre}: es estructura, no datos`);
  }
  assert.ok(!/NOT NULL/i.test(sql), "una columna nueva quedó obligatoria");

  // Contraprueba del criterio: sobre un texto con el defecto puesto a mano, el
  // patrón de datos SÍ se dispara. Sin esto, un patrón que no matchea nada se
  // leería igual que uno que pasa.
  assert.equal(/UPDATE\s+"/.test('UPDATE "TransferenciaDetalle" SET x = 1;'), true);
  assert.equal(/UPDATE\s+"/.test("ON DELETE SET NULL ON UPDATE CASCADE;"), false);

  // ── EL CONTEO SUBE A 11, Y SE ACTUALIZA A PROPÓSITO ──────────────────
  //
  // Este número existe para que ninguna migración entre sin que se note, y acaba
  // de hacer exactamente eso: el 2026-09-13 entró
  // `20260913120000_acuerdo_deposito_local`, de OTRA tanda —el corte de período
  // por relación depósito–local, que hasta ahora estaba escrito en el código— y
  // está autorizada.
  //
  // Lo que este candado sigue afirmando es lo suyo: que LA MIGRACIÓN DE ESTA
  // TANDA, la de la presentación adoptada, siga siendo aditiva. Por eso se nombra
  // explícitamente en vez de mirar "la última": ahora la última es otra.
  const dirs = fs
    .readdirSync(path.join(RAIZ, "prisma/migrations"))
    .filter((x) => /^\d/.test(x))
    .sort();
  // 12 desde el 2026-09-15: la migración de datos del arreglo de escala de
  // ofertas. Ver el comentario de su propio `migration.sql`.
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
  // que guarda para qué se subió una lista de proveedor —actualizar precios o
  // solo controlarlos— y qué productos se dejan sin cambiar para ese proveedor.
  // Una columna nullable en la cabecera de importación y una tabla nueva, sin
  // DROP y sin backfill.
  // 19 desde el 2026-09-17: entra `20260917150000_precios_por_columna`, que
  // guarda por fila de importación lo que decía CADA columna de precio del
  // archivo, para poder cambiar con qué columna se leyó una lista sin volver a
  // subirla. Una sola columna nullable, sin DROP y sin backfill.
  // ── Y EL 2026-09-20 ENTRÓ LA VIGÉSIMA ──────────────────────────────────
  //
  // `20260920120000_recepcion_motivo_y_sueltas`: tres columnas nullable sobre
  // `PedidoProveedorDetalle` —el motivo de una diferencia, su detalle y las
  // unidades sueltas— para la hoja de corregir una línea al recibir un pedido a
  // proveedor. Aditiva, sin backfill y de OTRO módulo. Se nombra acá porque
  // este candado existe para que ninguna migración aparezca sin que se note.
  // 21 desde el 2026-09-20: entra
  // `20260920190000_decision_de_precio_por_proveedor`, una tabla nueva que
  // guarda lo que ya se decidió sobre el precio de un producto de un proveedor,
  // con los dos precios que se compararon, para que la próxima factura no
  // vuelva a preguntar lo mismo. De otro módulo, aditiva y sin backfill.
  // 22 desde el 2026-09-20: entra `20260920223000_linea_de_factura_revisada`,
  // que guarda quién dio por controlado cada renglón de una factura y cuándo,
  // para que esa marca sobreviva a un refresco. De otro módulo, aditiva y sin
  // backfill — lo marcado hasta hoy nunca salió de la memoria del navegador.
  // 23 desde el 2026-09-21: entra `20260921020000_pedido_nacido_de_factura`, una
  // columna booleana con default false en `PedidoProveedor`. Marca los pedidos
  // que nacen de una factura —llegó mercadería de un proveedor al que nadie le
  // pidió nada— y es de otra tanda: no toca nada de acá, no tiene DROP y no
  // tiene backfill. Se declara porque eso es lo que este conteo obliga.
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
  // Sube a 27 el 2026-09-22: entró `20260922040000_recepcion_sobrevive_al_refresco`,
  // tres columnas nullables para que lo corregido en la recepción no se
  // pierda al refrescar. De otra tanda y declarada acá a propósito.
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
  // enum. Aditiva y sin backfill: no toca ninguna tabla de transferencias.
  // Sube a 34 el 2026-09-24: entró `20260924230000_semana_operativa_ubicacion`,
  // la semana operativa de cada ubicación. Aditiva y sin DROP; su backfill solo
  // INSERTA en la tabla nueva leyendo `AcuerdoDepositoLocal`, que queda como
  // estaba. No toca `TransferenciaDetalle` ni ninguna de las 6388 históricas.
  // Sube a 35 el 2026-09-25: entró `20260925195156_stock_ingresado_congelado`,
  // un enum y dos columnas nullable sin default en `PedidoProveedorDetalle`.
  // Aditiva, sin backfill. No toca `TransferenciaDetalle` ni ninguna de las
  // 6388 históricas.
  // Sube a 36 el 2026-09-26: entró `20260926020000_decision_precio_costo_observado`,
  // una columna nullable sin default en `DecisionDePrecioProveedor`. Aditiva,
  // sin backfill. No toca `TransferenciaDetalle` ni ninguna de las 6388
  // históricas.
  // Sube a 37 el 2026-09-26: entró `20260926122404_cierre_sin_conteo`, un valor
  // de enum en `EstadoCierrePreparacion` y tres columnas nullable sin default en
  // `CierrePreparacion`. Aditiva, sin backfill. No toca `TransferenciaDetalle`
  // ni ninguna de las 6388 históricas.
  // Sube a 38 el 2026-09-26: entró `20260926195732_correccion_caja`, una tabla
  // nueva y vacía para las correcciones históricas de caja. Aditiva, sin
  // backfill. No toca `TransferenciaDetalle` ni ninguna de las 6388 históricas.
  // Sube a 39 el 2026-09-27: entró `20260927120000_libro_stock`, el libro
  // histórico físico de stock. Dos tablas nuevas y triggers sobre StockLocal,
  // ProductoBase y Local; no toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 40 el 2026-09-28: entró `20260928180000_libro_stock_baja_atomica`, la
  // BAJA del libro de stock sin depender del orden de las sentencias. No rellena
  // nada.
  // Y a 41 el mismo día: entró `20260928150000_stock_diario_indice`, un solo
  // índice sobre `MovimientoStock` para el Stock Diario. No rellena nada.
  // Sube a 42 el 2026-09-29: entró `20260929120000_libro_costos`, el Libro de
  // Costos inerte: tablas nuevas, vacías hasta que se lo active. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Y a 43 el mismo día: entró `20260929200000_libro_costo_activacion`, que
  // enciende ese libro con su punto cero. No toca `TransferenciaDetalle` ni
  // rellena nada.
  // Y a 44 el mismo día: entró `20260929230000_gastos`, tablas nuevas de
  // Finanzas. No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 45 el 2026-09-30: entró `20260930120000_auditoria_stock_motivo_principal`,
  // una columna nullable en `AuditoriaStock`. No toca `TransferenciaDetalle`
  // ni rellena nada.
  // Sube a 46 el 2026-10-02: entró `20261002120000_caja_por_operador`, solo
  // índices sobre `Turno`. No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 47 el 2026-10-03: entró `20261003120000_cobro_offline`, una tabla
  // nueva (`CobroOffline`). No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 48 el 2026-10-04: entró `20261004120000_verificacion_efectivo`, dos
  // tablas nuevas de Tesorería. No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 49 el 2026-10-04: entró `20261004200000_turno_operativo`, el catálogo
  // de turnos por local y dos columnas NULL en `Turno` y `VerificacionEfectivo`.
  // No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 50 el 2026-10-05: entró `20261005100000_correccion_turno_operativo_de_caja`,
  // que solo reemplaza el cuerpo de una función de trigger de `Turno`. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 51 el 2026-10-06: entró `20261006120000_vinculo_integracion`, una
  // tabla nueva (`VinculoIntegracion`) con FK a `Usuario`. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 52 el 2026-10-06: entró `20261006150000_delegacion_integracion`, una
  // tabla nueva (`DelegacionIntegracion`) con FK a `VinculoIntegracion`. No
  // toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 53 el 2026-10-08: entró `20261008120000_receta_dyssa_iva_por_renglon`,
  // un paso de datos sobre `RecetaProveedor`, sin DDL. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 54 el 2026-10-09: entró `20261009222956_escalada_a_pro`, una columna
  // nullable en `LlamadaLector` y la tabla nueva `RecetaPropuestaProveedor`.
  // No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 55 el 2026-10-10: entró `20261010004408_lectura_en_segundo_plano`,
  // columnas nullable en `ComprobanteProveedor` y `LlamadaLector`. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 56 el 2026-10-10: entró `20261010025546_tokens_de_cada_llamada`,
  // tres columnas nullable en `LlamadaLector`. No toca `TransferenciaDetalle`.
  // Sube a 57 el 2026-10-10: entró `20261010123108_recibir_sin_cerrar`, dos
  // columnas en `PedidoProveedor`, una nullable en `LlamadaLector` y la tabla
  // `CorreccionManualRenglon`. No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 58 el 2026-10-10: entró `20261010130441_lectura_interpretada`, tres
  // columnas nullable en `ComprobanteLinea` y una en `ComprobanteProveedor`,
  // más la explicación de las recetas de proveedor. No toca `TransferenciaDetalle`.
  // Sube a 59 el 2026-10-10: entró `20261010180000_explicacion_por_tipo`, la
  // tabla `ExplicacionPorTipo`, el CAE del comprobante y las columnas de
  // formato que salen de `RecetaProveedor`. No toca `TransferenciaDetalle`.
  // Sube a 60 el 2026-10-12: entró `20261012120000_pedido_cancelado`, dos
  // columnas nullable en `PosTransferencia` para marcar el pedido cancelado en
  // vez de borrarlo. No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 61 el 2026-10-14: entró `20261014165350_cierre_forzado`, una columna
  // nullable en `CierrePreparacion` y otra en `Turno`. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 62 el mismo día: `20261014191303_caja_de_cuenta_y_retiro_intervenido`,
  // una columna nullable en `Turno` y otra en `RetiroPreparacion`. No toca
  // `TransferenciaDetalle` ni rellena nada.
  // Sube a 63 el 2026-10-15: `20261015120000_tipo_egreso_caja`, un enum y una
  // columna nullable en `CajaMovimiento` (qué se pagó con una salida de caja).
  // No toca `TransferenciaDetalle` ni rellena nada.
  // Sube a 64 el mismo día: `20261015140949_consumo_personal_y_archivo_de_gasto`,
  // tres tablas nuevas y una categoría de gasto. No toca `TransferenciaDetalle`
  // ni rellena nada.
  // Sube a 65 el mismo día: `20261015154425_empleados`, Empleado y sus locales
  // con su relleno desde los operadores. No toca `TransferenciaDetalle`.
  // Sube a 66 el mismo día: `20261015164915_compra_con_saldo`, una tabla nueva
  // sin relleno. No toca `TransferenciaDetalle`.
  // Sube a 67 el mismo día: `20261015232632_operadores_y_empleados_por_local`,
  // el local de cada operador y empleado. No toca `TransferenciaDetalle`.
  // Sube a 68 el 2026-10-17: `20261017120000_permiso_ventas_ver_dia`, solo
  // agrega un permiso a roles existentes. No toca `TransferenciaDetalle`.
  // Sube a 69 el 2026-10-18: `20261018120000_permisos_proveedores_dueno_local`,
  // solo agrega permisos de proveedores a DUEÑO_LOCAL. No toca `TransferenciaDetalle`.
  // Sube a 70 el 2026-10-18: `20261018180000_permisos_proveedores_eliminar_y_listas`,
  // dos permisos más de proveedores para DUEÑO_LOCAL. No toca `TransferenciaDetalle`.
  // Sube a 71 el 2026-10-19: `20261019120000_operador_sesion_invalidada_en`, una
  // columna nula en OperadorLocal. No toca `TransferenciaDetalle`.
  // Sube a 72 el 2026-10-19: `20261019180000_usuario_sesion_invalidada_en`, una
  // columna nula en Usuario. No toca `TransferenciaDetalle`.
  // Sube a 73 el 2026-10-19: `20261019190000_cobros_offline_turno_terminado_a_pendiente`,
  // un UPDATE de CobroOffline. No toca `TransferenciaDetalle`.
  // Sube a 74 el 2026-10-19: `20261019200000_gasto_modalidad_sueldo`, una
  // columna nula en Gasto con su relleno. No toca `TransferenciaDetalle`.
  // Sube a 75 el 2026-10-20: `20261020120000_control_de_stock`, dos tablas
  // nuevas y una columna nula en AuditoriaStock. No toca `TransferenciaDetalle`.
  // Sube a 76 el mismo día: `20261020120100_permisos_control_stock_dueno_local`,
  // solo agrega dos permisos a DUEÑO_LOCAL. No toca `TransferenciaDetalle`.
  // Sube a 77 el mismo día: `20261020180000_permisos_control_stock_encargado`,
  // solo agrega dos permisos a ENCARGADO. No toca `TransferenciaDetalle`.
  // Sube a 78 el 2026-10-20: `20261020200000_control_stock_diferencias`, dos
  // columnas nulas y una tabla nueva del Control de stock. No toca `TransferenciaDetalle`.
  // Sube a 79 el mismo día: `20261020210000_control_stock_decision_no_contados`,
  // dos columnas nulas en `ControlStock`. No toca `TransferenciaDetalle`.
  // Sube a 80 el 2026-10-22: `20261022120000_descartar_propuesta_coca_cola_sin_factura`,
  // borra una receta PROPUESTA de Coca-Cola. No toca `TransferenciaDetalle`.
  // Sube a 81 el 2026-10-22: `20261022180000_control_stock_sistema_al_contar`,
  // una columna nula en `ConteoControlStock`. No toca `TransferenciaDetalle`.
  // Sube a 82 el 2026-10-22: `20261022215306_deposito_revision_de_linea`, una
  // columna nula en `PosTransferenciaDetalle`. No toca `TransferenciaDetalle`.
  // Sube a 83 el 2026-10-24: `20261024000040_lista_producto_que_no_viene`, una
  // tabla nueva para "No viene en esta lista". No toca `TransferenciaDetalle`.
  // Sube a 84 el 2026-10-24: `20261024120000_permiso_turnos_y_cierres`, un
  // permiso más en el rol DUEÑO_LOCAL. No toca `TransferenciaDetalle`.
  // Sube a 85 el 2026-10-24: `20261024135738_lista_kilos_por_pieza`, dos
  // columnas nulas para los kilos de la pieza en las listas de proveedor. No
  // toca `TransferenciaDetalle`.
  // Sube a 86 el 2026-10-24: `20261024164309_lista_renglon_que_no_es_el_producto`,
  // una tabla nueva para el «No» de "Pueden ser de…" en las listas de
  // proveedor. No toca `TransferenciaDetalle`.
  // Sube a 87 el 2026-10-24: `20261024190123_lista_producto_sumado`, una tabla
  // nueva para los aceptados de "Pueden ser de…". No toca `TransferenciaDetalle`.
  // Sube a 88 el 2026-10-24: `20261024193235_lista_sumados_de_antes`, de datos:
  // reconstruye la marca de los «✓ Sí» de antes en las listas de proveedor. No
  // toca `TransferenciaDetalle`.
  // Sube a 89 el 2026-10-24: `20261024204758_lista_pueden_ser`, aditiva: guarda
  // el paquete 2 de una lista de proveedor. No toca `TransferenciaDetalle`.
  // Sube a 90 el 2026-10-26: `20261026005002_detalle_llego_sin_papel`, aditiva:
  // una columna nula en la línea de un pedido a proveedor. No toca `TransferenciaDetalle`.
  // Sube a 91 el 2026-10-26: `20261026030000_comprobante_linea_acomodo`, aditiva:
  // una columna nula en la fila de un comprobante de proveedor. No toca `TransferenciaDetalle`.
  // Sube a 92 el 2026-10-26: `20261026032827_renglon_no_vino_y_corregido`, aditiva:
  // dos columnas en la fila de un comprobante de proveedor. No toca `TransferenciaDetalle`.
  // Sube a 93 el 2026-10-28: `20261028120000_arcor_362_pie_leido`, de datos: el pie
  // leído de UN comprobante de proveedor (Arcor #362). No toca `TransferenciaDetalle`.
  // Sube a 94 el 2026-10-28: `20261028180000_preparado_tres_decimales`, ensancha
  // `PosTransferenciaDetalle.preparado` a (13,3). No toca `TransferenciaDetalle`.
  // Sube a 95 el 2026-10-28: `20261028200000_detalle_resuelto_por_deposito`, aditiva:
  // una columna nula en `PosTransferenciaDetalle`. No toca `TransferenciaDetalle`.
  // Sube a 96 el 2026-10-29: `20261029120000_maximo_stock_por_categoria`, aditiva:
  // la tabla `MaximoStockCategoria`. No toca `TransferenciaDetalle`.
  // Sube a 97 el 2026-10-30: `20261030220000_precios_bajo_su_regla`, de datos: precios
  // de venta de `ProductoLocal`. No toca `TransferenciaDetalle`.
  // Sube a 98 el 2026-10-30: `20261030230000_precios_sin_regla`, de datos: precio y
  // margen de `ProductoLocal`. No toca `TransferenciaDetalle`.
  // Sube a 99 el 2026-10-30: `20261030235000_promociones_vuelven`, de datos: 12 combos
  // de `ProductoLocal`. No toca `TransferenciaDetalle`.
  // Sube a 100 el 2026-10-31: `20261031120000_transferencia_presentacion_valorizada`.
  // Ésta SÍ toca `TransferenciaDetalle`: le agrega seis columnas `valorizacion*`
  // nullable y las rellena. No toca las de la presentación adoptada.
  // Sube a 101 el 2026-10-31: `20261031180000_fila_lista_contenido_ml`, aditiva: una
  // columna nula en `ImportacionListaFila`. No toca `TransferenciaDetalle`.
  // Sube a 102 el 2026-11-03: `20261103120000_precios_del_30_10_vuelven_a_su_regla`, de
  // datos: corrige las dos correcciones de precios del 30/10. No toca `TransferenciaDetalle`.
  // Sube a 103 el 2026-11-03: `20261103142413_pedido_cambiar_por_otro`. Ésta SÍ toca
  // `TransferenciaDetalle`: una columna nula `reemplazaABaseId` (lo que el local
  // pidió cuando va otro producto). No toca las de la presentación adoptada.
  // Sube a 104 el 2026-11-03: `20261103210000_recargo_fijo_en_cada_unidad`, de
  // datos: recalcula precios con recargo fijo por unidad. No toca `TransferenciaDetalle`.
  // Sube a 105 el 2026-11-03: `20261103230000_tercer_nivel_empaque`. Ésta SÍ toca
  // `TransferenciaDetalle`: una columna nula `sueltosPorUnidadCongelado` que nadie
  // escribe todavía. No toca las de la presentación adoptada ni rellena nada.
  // Sube a 106 el 2026-11-04: `20261104120000_nombre_del_bulto`, una columna nula en
  // `ProductoBase`. No toca `TransferenciaDetalle`.
  // Sube a 107 el 2026-11-04: `20261104200000_componente_con_sueltos_congelados`,
  // una columna nula en `VentaDetalleComponente`. No toca `TransferenciaDetalle`.
  // Sube a 108 el 2026-11-05: `20261105220000_lista_machea_por_nombre_vinculado`,
  // un valor al final del enum `TipoCoincidenciaLista`. No toca `TransferenciaDetalle`.
  // Sube a 109 el 2026-11-07: `20261107025108_propuesta_ia_renglon`, una tabla
  // nueva `PropuestaIaRenglon`. No toca `TransferenciaDetalle`.
  // Sube a 110 el 2026-11-07: `20261107180000_mortadela_paladini_vuelve_a_su_precio`,
  // un paso de datos sobre el costo de la Mortadela Paladini, autorizado. No
  // toca `TransferenciaDetalle`. El número va escrito a propósito: leído de las
  // carpetas se compararía contra sí mismo y no atajaría ninguna de contrabando.
  // Sube a 111 el 2026-11-10: `20261110120000_descuento_aplica_a`, una columna
  // nula en `ComprobanteLinea`. No toca `TransferenciaDetalle`.
  // Sube a 112 el 2026-11-11: `20261111120000_hoja_impresa`, una columna nula
  // en `ComprobanteProveedor`. No toca `TransferenciaDetalle`.
  // Sube a 113 el 2026-12-03: `20261203120000_importes_venta_corregida`, un
  // paso de datos sobre `Venta` (recargo y ganancia de las corregidas). No toca
  // `TransferenciaDetalle`.
  // Sube a 114 el 2026-12-03: `20261203200000_costo_de_cada_llamada`, dos
  // columnas nulas en `LlamadaLector`. No toca `TransferenciaDetalle`.
  // Sube a 115 el 2026-12-03: `20261203230000_mcp_oauth`, cuatro tablas nuevas
  // del servidor MCP. No toca `TransferenciaDetalle`.
  // Sube a 116 el 2026-12-04: `20261204010000_mcp_escritura`, una columna nula
  // en `McpLlamada` y la tabla `McpConfirmacion`. No toca `TransferenciaDetalle`.
  // Sube a 117 el 2026-12-04: `20261204120000_bitacora_origen`, una columna
  // nula en `AuditoriaBitacora`. No toca `TransferenciaDetalle`.
  assert.ok(dirs.includes("20261204120000_bitacora_origen"));
  // Sube a 118 el 2026-12-04: `20261204130000_comprobante_huella`, una columna
  // nula y su índice en `ComprobanteProveedor`. No toca `TransferenciaDetalle`.
  assert.ok(dirs.includes("20261204130000_comprobante_huella"));
  // Sube a 119 el 2026-12-04: `20261204140000_renglon_dividido_y_surtido`, tres
  // columnas nulas en `ComprobanteLinea` y la tabla `CodigoProveedorSurtido`.
  // No toca `TransferenciaDetalle`.
  // Sube a 120 el 2026-12-04: `20261204160000_pedido_desde_el_chat`, dos tablas
  // nuevas (lo por aceptar de un pedido del local y la huella de cada renglón
  // del chat). No toca `TransferenciaDetalle`.
  // Sube a 121 el 2026-12-04: `20261204221630_venta_en_espera`, dos tablas
  // nuevas para la venta en espera del POS. No toca `TransferenciaDetalle`.
  // Sube a 122 el 2026-12-05: `20261205004808_venta_en_espera_version`, una
  // columna con default en `VentaEnEspera`. No toca `TransferenciaDetalle`.
  // Sube a 123 el 2026-12-05: `20261205180000_bitacora_operacion`, una columna
  // nula y su índice en `AuditoriaBitacora`. No toca `TransferenciaDetalle`.
  // Sube a 124 el 2026-12-06: `20261206120000_anular_gastos_y_pagos`, columnas
  // nulas de anulación en `Gasto`, `PagoGasto` y `PagoProveedor`. No toca
  // `TransferenciaDetalle`.
  // Sube a 125 el 2026-12-06: `20261206200000_historia_precio_venta`, la tabla
  // `PrecioVentaVersion` y dos columnas nulas en el libro de costos. No toca
  // `TransferenciaDetalle`.
  // Sube a 126 el 2026-12-06: `20261206230000_prueba_erp`, dos tablas nuevas
  // de la sesión de prueba del MCP. No toca `TransferenciaDetalle`.
  // Sube a 127 el 2026-12-06: `20261206233000_reversion_prueba_erp`, un enum y
  // cuatro columnas nulas en las tablas de la prueba. No toca `TransferenciaDetalle`.
  // Sube a 128 el 2026-12-07: `20261207120000_anular_recepcion`, seis columnas
  // nulas en `PedidoProveedor` y `CuentaPorPagarProveedor`. No toca
  // `TransferenciaDetalle`.
  // Sube a 130 el 2026-12-07: `20261207150000_origen_movimiento_caja` y
  // `20261207150100_origen_venta_correccion`, un enum y una columna nula en
  // `CajaMovimiento` y otra en `VentaCorreccion`. No tocan `TransferenciaDetalle`.
  // Sube a 132 el 2026-12-08: `20261208120000_registro_de_errores_y_llamadas` y
  // `20261208130000_diagnostico_por_empresa`, los registros del diagnóstico. No
  // tocan `TransferenciaDetalle`.
  // Sube a 133 el 2026-12-15: `20261215120000_mozzarella_paladini_por_peso`,
  // un dato de una ficha (la 3749) y su fila de la Bitácora. No toca
  // `TransferenciaDetalle`.
  // Sube a 134 el 2026-12-16: `20261216180000_edicion_de_lectura_del_renglon`,
  // una columna JSON nula en `ComprobanteLinea` (DAB #1104). No toca
  // `TransferenciaDetalle`.
  // Sube a 135 el 2026-12-17: `20261217120000_reparacion_costo_venta`, la
  // tabla `ReparacionCostoVenta` del INC-0016, vacía. No toca
  // `TransferenciaDetalle`.
  // Sube a 136 el mismo día: `20261217190000_reparacion_costo_venta_fuente`,
  // la fuente del costo en esa tabla. No toca `TransferenciaDetalle`.
  // Sube a 137 el mismo día: `20261217200000_reparacion_costo_dividido_por_el_pack`,
  // la reparación del INC-0016, generada contra la base de pruebas. Corrige el
  // costo y la ganancia de renglones de venta interna; no toca
  // `TransferenciaDetalle`.
  // Sube a 138 el 2026-12-18: `20261218120000_local_no_confirma_recepcion`,
  // una columna booleana en `Local`. No toca `TransferenciaDetalle`.
  // Sube a 139 el mismo día: `20261218024700_reparacion_costo_cantidad_en_unidades`,
  // la reparación del INC-0017, generada contra la base de producción. Corrige
  // el costo y la ganancia de renglones de venta interna; no toca
  // `TransferenciaDetalle`.
  // Sube a 140 el mismo día: `20261218150000_idempotencia_pago_cuenta_corriente`
  // (AUD-23), una columna nula y un índice único en `MovimientoCuenta`. No toca
  // `TransferenciaDetalle`.
  // Sube a 141 el mismo día: `20261218233000_idempotencia_caja_movimiento`
  // (AUD-24), una columna nula y un índice único en `CajaMovimiento`. No toca
  // `TransferenciaDetalle`.
  // Sube a 142 el 2026-12-19: `20261219010000_idempotencia_ajuste_stock`
  // (AUD-26), una columna nula y un índice único en `AuditoriaStock`. No toca
  // `TransferenciaDetalle` ni rellena ninguna fila histórica.
  // Sube a 143 el 2026-12-20: `20261220120000_puntos_acreditables_de_la_venta`
  // (AUD-42), una columna nula en `Venta`. No toca `TransferenciaDetalle` ni
  // rellena ninguna fila histórica.
  // Sube a 144 el 2026-12-20: `20261220041946_venta_local_fecha_indice`
  // (AUD-52), un índice (localId, fecha) en `Venta`. No toca
  // `TransferenciaDetalle` ni rellena ninguna fila histórica.
  // Sube a 146 el 2026-12-20: `20261220152452_origen_anotado_de_stock` y
  // `20261220152536_sin_origen_30_09_anotacion` (SIN-ORIGEN-30-09): una tabla
  // nueva y su llenado. No tocan `TransferenciaDetalle` ni ninguna fila suya.
  // Sube a 147 el 2026-12-21: `20261221001952_venta_detalle_sin_costo`
  // (AUD-56), una columna con default en `VentaDetalle`, sin llenado. No toca
  // `TransferenciaDetalle`.
  // Sube a 148 el 2026-12-21: `20261221034002_puntos_no_descontados_en_la_anulacion`
  // (AUD-61), una columna nullable en `ClientePuntoMovimiento`, sin llenado. No
  // toca `TransferenciaDetalle`.
  // Sube a 149 el 2026-12-21: `20261221101758_pedido_proveedor_clave_de_intento`
  // (AUD-57), dos columnas nullable y un índice único en `PedidoProveedor`, sin
  // llenado. No toca `TransferenciaDetalle`.
  // Sube a 150 el 2026-12-29: `20261229150000_regla_del_deposito`, de DATOS sobre
  // `ProductoLocal` (pone al día el costo viejo y deja en blanco el % que nunca
  // tocó el local). No toca `TransferenciaDetalle`.
  // Sube a 151 el 2026-12-30: `20261230220000_medio_del_cobro_de_fiado`, dos
  // columnas nullable y un índice único en `MovimientoCuenta`, sin llenado. No
  // toca `TransferenciaDetalle`.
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
  assert.ok(
    dirs.includes("20260910120000_presentacion_adoptada_en_recepcion"),
    "desapareció la migración que este candado defiende"
  );
});

test("16. una línea CON snapshot de despacho no ofrece adoptar nada", () => {
  // Es la protección central: adoptar acá reemplazaría un hecho observado por
  // una preferencia de hoy.
  const conDespacho = historica({
    presentacionEnvio: "CAJON", cantidadPresentada: 6, factorPresentacion: 8,
  });
  const r = admiteAdopcion(conDespacho);
  assert.equal(r.ok, false);
  assert.equal(r.motivo, MOTIVOS_ADOPCION.YA_TIENE_SNAPSHOT);
});

test("16b. y una línea agregada en recepción tampoco: no tiene historia que adoptar", () => {
  const r = admiteAdopcion(historica({ agregadoEnRecepcion: true }));
  assert.equal(r.ok, false);
  assert.equal(r.motivo, MOTIVOS_ADOPCION.ES_AGREGADA);
});

test("16c. si el catálogo dice lo mismo, no hay nada que adoptar", () => {
  const d = historica({ unidadEnviada: "BULTO", cantidad: 5 });
  const e = escalaDeRecepcion(d);
  assert.equal(e.factorPack, 8, "la reconstrucción ya lo lee como cajón de 8");
  assert.equal(hayPresentacionDistinta(CAJON_X8, e.envio), false);
});

// ═══════════════════════════════════════════════════════════════════════════
// EL SERVIDOR ES EL QUE DECIDE
// ═══════════════════════════════════════════════════════════════════════════

test("la ruta no lee presentación, factor ni peso del cuerpo del pedido", () => {
  const src = codigoDe(RUTA);

  // Del cuerpo salen DOS ids y nada más.
  assert.match(src, /const transferenciaId = Number\(body\?\.transferenciaId \|\| 0\)/);
  assert.match(src, /const detalleId = Number\(body\?\.detalleId \|\| 0\)/);
  for (const campo of [
    "body?.presentacion", "body?.factor", "body?.pesoPiezaKg",
    "body.presentacionEnvio", "body?.cantidadPresentada",
  ]) {
    assert.ok(!src.includes(campo), `la ruta lee ${campo} del cliente`);
  }

  // La presentación sale del catálogo releído, con la función canónica y sin
  // `contadoEn`: el pedido no puede influir en qué ES el producto.
  assert.match(src, /const actual = presentacionDeProducto\(\{/);
  assert.ok(!/contadoEn:/.test(src), "la resolución del servidor mira lo que mandó el cliente");

  // Y con el mismo mutex y la misma relectura que las otras escrituras.
  assert.match(src, /await reclamarOFallar\(tx, transferencia\.id, "Recibiendo"\)/);
  assert.match(src, /tx\.transferenciaDetalle\.findFirst\(/);

  // Vuelve a preguntar si la línea admite adopción, sobre SU relectura.
  assert.match(src, /const admite = admiteAdopcion\(d\)/);

  // Persiste la marca de procedencia junto con los cinco campos.
  assert.match(src, /presentacionAdoptadaAt: new Date\(\)/);
  assert.match(src, /presentacionAdoptadaPorId: usuarioId/);

  // Y NO toca la cantidad física, que es la autoridad.
  assert.ok(!/cantidad:\s*conv\./.test(src), "la ruta reescribió la cantidad física");
});

test("18. confirmar sigue moviendo el stock físico correcto sobre una adoptada", () => {
  // 40 físicas adoptadas como 5 CAJÓN x8. Llegan 4 cajones y 3 sueltas: 35.
  const d = adoptada({ recibido: 4, recibidoUnidadesSueltas: 3, motivoPrincipal: "Faltante" });
  const plan = planificarRecepcion([d]).planes.get(1);

  assert.equal(plan.enviadaUnidades, 40);
  assert.equal(plan.recibidaUnidades, 35, "4 × 8 + 3 = 35");
  assert.equal(plan.ajusteOrigenUnidades, 5, "al origen le vuelven 5 unidades físicas");
  assert.equal(plan.devolucionUnidades, 5);
  assert.equal(plan.tocaTransito, true);
});

// ═══════════════════════════════════════════════════════════════════════════
// ADOPTAR NO PUEDE DEJAR EL NÚMERO VIEJO EN EL CAMPO
// ═══════════════════════════════════════════════════════════════════════════

test("1c. adoptar 40 UNIDAD → CAJÓN x8 REMONTA la ficha, con el MISMO detalleId", () => {
  // ── EL DEFECTO ────────────────────────────────────────────────────────
  //
  // La ficha inicializa su estado una sola vez y se montaba con
  // `key={seleccionado.id}`. Adoptar cambia la ESCALA sin cambiar el id, así que
  // React conservaba el estado: el rótulo pasaba a "5 CAJÓN x8" y el campo
  // seguía diciendo 40. Y 40 cajones de 8 son 320 unidades.
  const antes = { id: 7, ...dtoHistorico({ cantidadEnviada: 40 }) };
  const despues = { id: 7, ...dtoAdoptado({ cantidadEnviada: 40, cantidadPresentada: 5 }) };

  assert.equal(antes.id, despues.id, "el caso pierde sentido si cambia el id");
  assert.notEqual(
    firmaDeEdicion(antes),
    firmaDeEdicion(despues),
    "la identidad no cambió: React conservaría el 40 en el campo"
  );

  // Y lo que el campo propone después de remontar es 5, no 40.
  assert.equal(descriptorDeEnvio(antes).cantidad, 40);
  assert.equal(descriptorDeEnvio(despues).cantidad, 5);
});

test("1d. 42 físicas quedan en 5 completos + 2 sueltas, y la firma también cambia", () => {
  const antes = { id: 7, ...dtoHistorico({ cantidadEnviada: 42 }) };
  const conv = conversionParaAdoptar({ fisicasM: 42000, presentacion: "CAJON", factor: 8 });
  const despues = {
    id: 7,
    ...dtoAdoptado({
      cantidadEnviada: 42,
      cantidadPresentada: conv.cantidadPresentada,
      sueltasEnviadas: conv.sueltasEnviadas,
    }),
  };

  assert.equal(conv.cantidadPresentada, 5);
  assert.equal(conv.sueltasEnviadas, 2);
  assert.notEqual(firmaDeEdicion(antes), firmaDeEdicion(despues));
  assert.equal(descriptorDeEnvio(despues).cantidad, 5);
  assert.equal(descriptorDeEnvio(despues).sueltas, 2);
});

test("1e. la firma NO cambia por escribir: solo por la escala", () => {
  // Si cambiara con cualquier cosa, la ficha se remontaría mientras el operador
  // escribe y le borraría lo que está tipeando. La `key` es identidad, no un
  // efecto que sincroniza.
  const base = { id: 7, ...dtoAdoptado({ cantidadEnviada: 40, cantidadPresentada: 5 }) };
  const conConteo = { ...base, cantidadRecibida: 4, recibidoUnidadesSueltas: 3 };
  assert.equal(firmaDeEdicion(base), firmaDeEdicion(conConteo));

  // Y sí cambia si cambia el producto.
  assert.notEqual(firmaDeEdicion(base), firmaDeEdicion({ ...base, id: 8 }));
});

test("1f. LAS DOS COMPOSICIONES montan con la firma, no con el id", () => {
  for (const rel of [
    "components/transferencias/WorkspaceRecepcion.jsx",
    "components/transferencias/RecepcionMovil.jsx",
  ]) {
    const src = codigoDe(rel);
    assert.match(src, /key=\{firmaDeEdicion\(seleccionado\)\}/, `${rel} no usa la firma`);
    assert.ok(
      !/key=\{seleccionado\.id\}/.test(src),
      `${rel} volvió a montar por id: adoptar dejaría el número viejo en el campo`
    );
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// LA HISTÓRICA SE CUENTA SOLA, Y NO SE PREGUNTA NADA
// ═══════════════════════════════════════════════════════════════════════════
//
// Acá había cuatro candados que defendían el bloque de adopción: que mostrara el
// remito original, la presentación de hoy y la equivalencia; que el CTA nombrara
// la presentación de verdad; y que la hoja fuera una vista DEDICADA a decidir,
// sin conteo, hasta que alguien eligiera.
//
// No se aflojaron: se dieron vuelta. Lo que defienden ahora es lo contrario —que
// no se pregunte— y siguen siendo la misma cantidad de afirmaciones sobre las
// mismas dos superficies. El motivo del cambio está en
// `docs/business-rules/unidad-medida-es-como-se-compra.md`.

/** La hoja, tal como la monta `RecepcionMovil`. */
const pintarHoja = (d, props = {}) =>
  renderToStaticMarkup(
    React.createElement(FichaProductoRecepcion, {
      producto: d,
      puedeRecibir: true,
      enHoja: true,
      onRevisar: () => {},
      ...props,
    })
  );

test("10. una histórica abierta muestra el CONTEO, no una decisión", () => {
  // El candado viejo exigía que en la hoja NO hubiera input hasta decidir. Éste
  // exige exactamente lo contrario, que es el arreglo: la línea entra derecho al
  // conteo porque su escala ya está resuelta.
  const html = pintarHoja({ id: 7, ...dtoHistorico({ cantidadEnviada: 40 }) });

  assert.ok(/<input/.test(html), "la histórica no llegó a tener campo de conteo");
  // "y seguir" y no "Marcar revisado": el V26 le sacó al botón las dos palabras
  // que no aportaban. Lo que este candado afirma es que la línea SE PUEDA
  // CERRAR, no cómo se llama el botón — el nombre lo defiende V22-5.
  assert.ok(html.includes("y seguir"), "no se puede cerrar la línea");
  assert.ok(
    !html.includes("Transferencia histórica"),
    "sigue rotulando la línea como un caso especial que hay que resolver"
  );
});

test("10b. y ninguno de los siete rótulos del bloque sobrevivió en el fuente", () => {
  // Por texto Y por constante. Una constante exportada que ningún render usa se
  // lee como capacidad disponible, y el próximo la vuelve a dibujar.
  const src = codigoDe(FICHA);
  for (const t of [
    "Transferencia histórica",
    "no registró cómo salió del depósito",
    "Remito original",
    "Presentación actual del depósito",
    "No cambia el remito original",
    "ROTULO_HISTORICA",
    "ACCION_ADOPTAR",
    "SUFIJO_ADOPTAR",
    "AYUDA_ADOPTAR",
    "bloqueAdopcion",
    "soloDecision",
  ]) {
    assert.ok(!src.includes(t), `quedó "${t}" en la ficha`);
  }
});

test("11. las dos funciones que solo servían para preguntar se BORRARON", () => {
  // Es el corolario de CLAUDE.md: cuando un candado se vuelve inalcanzable, la
  // salida no es arreglarle el fixture — es preguntar si la rama todavía tiene
  // que existir. Acá la respuesta fue que no.
  const dominio = codigoDe("lib/transferencias/adopcionDePresentacion.js");
  assert.ok(
    !/export function modoAdopcionHistorica/.test(dominio),
    "`modoAdopcionHistorica` sigue exportada sin un solo consumidor"
  );
  assert.ok(
    !/export function equivalenciaParaAdoptar/.test(dominio),
    "`equivalenciaParaAdoptar` sigue exportada sin un solo consumidor"
  );
});

test("11b. pero lo que el SERVIDOR usa sigue en pie, y no se tocó", () => {
  // Seis líneas adoptadas en producción dependen de que esta validación siga
  // siendo la misma. Aflojar acá sí sería aflojar un candado.
  const dominio = codigoDe("lib/transferencias/adopcionDePresentacion.js");
  for (const f of ["admiteAdopcion", "conversionParaAdoptar", "hayPresentacionDistinta"]) {
    assert.match(dominio, new RegExp(`export function ${f}`), `desapareció ${f}`);
  }
  // Y la conversión sigue dando lo mismo que antes de esta tanda.
  const conv = conversionParaAdoptar({ fisicasM: 42000, presentacion: "CAJON", factor: 8 });
  assert.equal(conv.cantidadPresentada, 5);
  assert.equal(conv.sueltasEnviadas, 2);
  const roto = conversionParaAdoptar({ fisicasM: 42500, presentacion: "CAJON", factor: 8 });
  assert.equal(roto.ok, false);
  assert.equal(roto.motivo, MOTIVOS_ADOPCION.NO_REPRESENTABLE);
});

test("12b. una línea YA adoptada sigue leyéndose en su presentación, y dice de dónde salió", () => {
  // Éste es el que protege a las seis líneas reales. Sacar la pregunta no puede
  // llevarse puesta la lectura de las que ya contestaron.
  const html = pintarHoja({ id: 7, ...dtoAdoptado({ cantidadEnviada: 40, cantidadPresentada: 5 }) });

  assert.ok(html.includes("CAJÓN x8 completos"), "perdió el rótulo de su presentación");
  const campo = (html.match(/<input[^>]*aria-label="Cantidad recibida en CAJÓN x8"[^>]*>/) || [])[0];
  assert.ok(campo, "el input no está rotulado en la presentación adoptada");
  assert.match(campo, /value="5"/, "el campo no nace en 5");
  assert.ok(
    html.includes("Presentación adoptada en la recepción"),
    "la ficha dejó de declarar que la presentación no la registró el origen"
  );
});

test("12. para 42 físicas el campo nace en 5 y las sueltas en 2", () => {
  const conv = conversionParaAdoptar({ fisicasM: 42000, presentacion: "CAJON", factor: 8 });
  const html = pintarHoja({
    id: 7,
    ...dtoAdoptado({
      cantidadEnviada: 42,
      cantidadPresentada: conv.cantidadPresentada,
      sueltasEnviadas: conv.sueltasEnviadas,
      cantidadRecibida: conv.cantidadPresentada,
      recibidoUnidadesSueltas: conv.sueltasEnviadas,
    }),
  });

  const campo = (t) => {
    const m = html.match(new RegExp('<input[^>]*aria-label="' + t + '"[^>]*>'));
    return m ? (m[0].match(/value="([^"]*)"/) || [])[1] : null;
  };
  assert.equal(campo("Cantidad recibida en CAJÓN x8"), "5");
  assert.equal(campo("Unidades sueltas"), "2");
});

test("la ficha no volvió a armar la condición por su cuenta en ningún lado", () => {
  // Éste sobrevive a la tanda casi intacto, y es el que más importa de los tres:
  // el peligro de sacar una derivación compartida es que alguien la reescriba a
  // mano en la pantalla. Antes defendía que la ficha NO rearmara las cinco
  // preguntas; ahora defiende que no rearme ninguna, que es más fuerte.
  const ficha = codigoDe(FICHA);

  for (const f of ["hayPresentacionDistinta", "admiteAdopcion", "conversionParaAdoptar"]) {
    assert.ok(!new RegExp(`${f}\\(`).test(ficha), `la ficha volvió a preguntar con ${f}`);
  }
  assert.ok(
    !/presentacionActual/.test(ficha),
    "la ficha volvió a mirar el catálogo de hoy para decidir cómo contar"
  );
  // Y no se quedó con una división de bultos escrita al lado de la canónica.
  assert.ok(!/Math\.floor\(/.test(ficha), "apareció una conversión de bulto hecha a mano");
});

// ═══════════════════════════════════════════════════════════════════════════
// V25 · NO SE PREGUNTA LA PRESENTACIÓN. MANDA EL FORMATO DE SALIDA.
// ═══════════════════════════════════════════════════════════════════════════
//
// ── LA CAUSA RAÍZ, MEDIDA EN PRODUCCIÓN ─────────────────────────────────
//
// `POETT PERFUMINA SOLO PARA TI` tiene en su ficha `unidad_medida: "pack"` y
// `factor_pack: 12`. Sus cuatro líneas históricas —#132, #149, #195— salieron
// con `unidadEnviada: "UNIDAD"` y sin snapshot.
//
// Los dos datos son CIERTOS y no se contradicen: el producto se COMPRA por pack
// de 12 y se VENDE de a una. `unidad_medida` guarda cómo se compra.
//
// Para contar una recepción manda el FORMATO DE SALIDA: si el depósito despachó
// suelto, se cuenta suelto. La ficha contesta otra pregunta y no se consulta.
//
// Es la SEGUNDA vez del mismo error con el mismo campo: la tarjeta de producto
// rotulaba con `unidad_medida` en 5.450 de 10.521 filas y se arregló en
// `ad10fcf`. El criterio quedó escrito en
// `docs/business-rules/unidad-medida-es-como-se-compra.md`.

/** La línea real de la #195: la ficha dice PACK x12, el remito dice UNIDAD. */
const dtoPoett = (extra = {}) =>
  dtoHistorico({
    nombre: "POETT PERFUMINA SOLO PARA TI",
    cantidadEnviada: 5,
    unidadEnviada: "UNIDAD",
    unidadMedida: "pack",
    factorPack: 12,
    presentacionEnvio: null,
    presentacionActual: { presentacion: "PACK", factor: 12, pesoPiezaKg: null },
    ...extra,
  });

test("V25-1. NO se pregunta la presentación, ni en la hoja ni en escritorio", () => {
  for (const [donde, props] of [
    ["la hoja", { enHoja: true }],
    ["escritorio", {}],
  ]) {
    const html = pintarHoja(dtoPoett(), props);
    assert.ok(
      !html.includes("Transferencia histórica"),
      `en ${donde} sigue el bloque "Transferencia histórica"`
    );
    assert.ok(
      !html.includes("para esta recepción"),
      `en ${donde} sigue ofreciendo adoptar una presentación`
    );
    assert.ok(
      !html.includes("Presentación actual del depósito"),
      `en ${donde} sigue mostrando la presentación del catálogo`
    );
  }
});

test("V25-2. y la línea se cuenta con la UNIDAD DEL REMITO, no con la de la ficha", () => {
  // La ficha dice PACK x12. Si mandara la ficha, el campo se rotularía
  // "PACK x12 completos" y las 5 unidades serían sueltas. Manda la línea.
  //
  // ── EL RÓTULO CAMBIÓ EL 2026-09-13, LA AFIRMACIÓN NO ──────────────────
  //
  // Decía "Cantidad recibida en UNIDAD". En la hoja, la escala unidad pasó a
  // rotularse "Unidades" —un solo nombre para los dos casos que terminan en la
  // misma escala: la línea que salió por unidad y la que salió sin ningún bulto
  // entero—. Lo que este candado defiende es de qué FUENTE sale la escala, y eso
  // es lo mismo: si mandara la ficha diría "PACK x12 completos".
  //
  // En escritorio el rótulo no se tocó, y lo afirma `V25-3` unas líneas abajo con
  // una línea que sí tiene snapshot.
  const html = pintarHoja(dtoPoett(), { enHoja: true });
  assert.ok(
    html.includes('aria-label="Unidades"'),
    "el campo no está rotulado en la unidad del remito"
  );
  assert.ok(!html.includes("PACK x12 completos"), "se coló la presentación de la ficha");
});

test("V25-3. una línea que SÍ tiene snapshot sigue contándose con el suyo", () => {
  // Lo que no cambia: si el despacho registró cómo salió, ese snapshot manda.
  // Sacar la pregunta no puede llevarse puesta la lectura de las que sí saben.
  const html = pintarHoja(dtoAdoptado(), { enHoja: true });
  assert.ok(
    html.includes('aria-label="Cantidad recibida en CAJÓN x8"'),
    "una línea con snapshot perdió su presentación registrada"
  );
});

test("V25-4. el prop de adoptar no queda colgando en ninguna pantalla", () => {
  // Un prop que nadie pasa y nadie usa se lee como capacidad disponible. Es la
  // familia del `conImporte`: doce candados montando algo que ya no existía.
  for (const f of [
    "components/transferencias/FichaProductoRecepcion.jsx",
    "components/transferencias/RecepcionMovil.jsx",
    "components/transferencias/WorkspaceRecepcion.jsx",
  ]) {
    assert.ok(
      !/onAdoptarPresentacion/.test(codigoDe(f)),
      `${f} sigue cableando la adopción`
    );
  }
});
