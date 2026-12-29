// CANDADOS DEL ORIGEN DE LAS ESCRITURAS DE COSTO.
//
//   node --import ./scripts/alias-loader.mjs --test lib/precios/origenDeCosto.test.mjs
//
// Dos cosas:
//
//   1. el helper: declara con set_config LOCAL, por el mecanismo compartido con
//      el libro físico, y una declaración mal hecha NO lanza —no puede frenar
//      una escritura de costo—;
//   2. el CENSO de escritores de todo lo que el Libro de Costos va a versionar
//      —altas, cambios y bajas de ProductoBase y ProductoLocal, el cambio de
//      `Local.es_deposito` y la baja de un Grupo, que arrastra sus bases—: cada
//      archivo que escribe está clasificado —declara, hereda de su llamador,
//      queda SIN_ORIGEN con su motivo, o escribe sin cambio para el Libro—, y
//      con la CANTIDAD exacta de escrituras de cada tipo. Un escritor nuevo, o
//      una escritura nueva en un archivo ya clasificado, lo pone rojo, y con él
//      la pregunta de qué origen le toca.
//
// Que la declaración LLEGUE a la base en los caminos reales lo prueba
// `scripts/pruebas-db/origenDeCosto.mjs`, con un trigger de captura.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

import {
  CONFIG_COSTO_ORIGEN,
  CONFIG_COSTO_ORIGEN_REF,
  ORIGEN_COSTO,
  SIN_ORIGEN_COSTO,
  declararOrigenDeCosto,
  motivoDeOrigenDeCostoInvalido,
} from "./origenDeCosto.js";
import { FORMA_DEL_ORIGEN } from "../libros/origenDeTransaccion.js";
import { CONFIG_ORIGEN, CONFIG_ORIGEN_REF } from "../stock/libro/libroStock.js";

const sinComentariosJs = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
const fuente = (ruta) => sinComentariosJs(readFileSync(ruta, "utf8"));

// ── EL HELPER ──────────────────────────────────────────────────────────────

test("declara origen y referencia en SUS configuraciones, distintas de las del stock", async () => {
  const llamadas = [];
  const tx = { $queryRaw: async (partes, ...valores) => llamadas.push(valores) };
  assert.equal(await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.COMPRA_PROVEEDOR, referencia: 17 }), true);
  assert.equal(await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.ALTA_PRODUCTO }), true);
  assert.deepEqual(llamadas, [
    [CONFIG_COSTO_ORIGEN, "COMPRA_PROVEEDOR", CONFIG_COSTO_ORIGEN_REF, "17"],
    [CONFIG_COSTO_ORIGEN, "ALTA_PRODUCTO", CONFIG_COSTO_ORIGEN_REF, ""],
  ]);
  assert.notEqual(CONFIG_COSTO_ORIGEN, CONFIG_ORIGEN);
  assert.notEqual(CONFIG_COSTO_ORIGEN_REF, CONFIG_ORIGEN_REF);
});

test("una declaración mal hecha NO lanza: no declara, avisa y devuelve false", async (t) => {
  const avisos = [];
  t.mock.method(console, "warn", (...a) => avisos.push(a.join(" ")));
  const llamadas = [];
  const tx = { $queryRaw: async (...a) => llamadas.push(a) };
  const raiz = { $queryRaw: async (...a) => llamadas.push(a), $transaction: async () => {} };
  for (const [cliente, origen] of [
    [raiz, ORIGEN_COSTO.COMPRA_PROVEEDOR],
    [null, ORIGEN_COSTO.COMPRA_PROVEEDOR],
    [tx, "INVENTADO"],
    [tx, SIN_ORIGEN_COSTO],
    [tx, undefined],
  ]) {
    assert.equal(await declararOrigenDeCosto(cliente, { origen }), false, `declaró con ${JSON.stringify(origen)}`);
  }
  assert.equal(llamadas.length, 0, "no tiene que tocar la base si no declara");
  assert.equal(avisos.length, 5);
  assert.ok(avisos.every((a) => a.includes(SIN_ORIGEN_COSTO)));
});

test("los orígenes son identificadores estables: clave igual al valor, con la forma del libro", () => {
  for (const [clave, valor] of Object.entries(ORIGEN_COSTO)) {
    assert.equal(clave, valor);
    assert.match(valor, FORMA_DEL_ORIGEN);
    assert.equal(motivoDeOrigenDeCostoInvalido(valor), null);
  }
  assert.notEqual(motivoDeOrigenDeCostoInvalido(SIN_ORIGEN_COSTO), null, "SIN_ORIGEN lo escribe el libro, no se declara");
});

test("el mecanismo compartido fija las dos configuraciones LOCALES a la transacción", () => {
  const compartido = fuente("lib/libros/origenDeTransaccion.js");
  const llamadas = [...compartido.matchAll(/set_config\(([^)]*)\)/g)].map((m) => m[1]);
  assert.equal(llamadas.length, 2);
  for (const args of llamadas) assert.match(args, /,\s*true\s*$/, `set_config(${args}) no es local a la transacción`);
  const propio = fuente("lib/precios/origenDeCosto.js");
  assert.doesNotMatch(propio, /set_config|\$queryRaw/, "el de costo no escribe por su cuenta: delega");
  assert.match(propio, /escribirOrigenEnTransaccion\(/);
});

// ── EL CENSO DE LO QUE EL LIBRO DE COSTOS VA A VERSIONAR ───────────────────
//
// Enumerado con `git ls-files --cached --others --exclude-standard`, que ve lo
// que todavía no se commiteó, sobre `app/`, `lib/` y `components/`. Los
// `scripts/` quedan afuera a propósito: son siembras y pruebas, no escritores
// de la aplicación, y los que corren contra una base real piden el cliente a la
// fábrica.
//
// Qué cuenta como escritura del Libro:
//
//   - toda alta, cambio o baja de ProductoBase y de ProductoLocal —costo,
//     escala, a qué local o base pertenece la fila—;
//   - un alta o cambio de Local que escriba `es_deposito`: cambia la escala del
//     fiambre fijo de todas las filas de ese local;
//   - la baja de un Grupo: la clave de ProductoBase es ON DELETE CASCADE.
//
// No cuenta la baja de un Local: la clave de ProductoLocal es ON DELETE
// RESTRICT, así que un local con filas no se puede borrar y uno sin filas no
// tiene nada que el Libro registre.
//
// Cada archivo lleva la CANTIDAD exacta de escrituras de cada tipo. Así una
// escritura nueva en un archivo ya clasificado también se pone roja: el origen
// se decide por transacción, y la clasificación vieja puede no alcanzarla.

const LLAMADA =
  /\b(productoBase|productoLocal|local|grupo)\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(/g;

/** El argumento completo de una llamada, paréntesis balanceados, desde su `(`. */
function argumentoDesde(texto, abre) {
  let prof = 0;
  for (let i = abre; i < texto.length; i++) {
    if (texto[i] === "(") prof++;
    else if (texto[i] === ")" && --prof === 0) return texto.slice(abre, i + 1);
  }
  return texto.slice(abre);
}

/** Las escrituras que le importan al Libro, con el texto de su argumento. */
function escriturasDelLibro(texto) {
  const salida = [];
  for (const m of texto.matchAll(LLAMADA)) {
    const [, modelo, op] = m;
    const arg = argumentoDesde(texto, m.index + m[0].length - 1);
    const esBaja = op === "delete" || op === "deleteMany";
    if (modelo === "local" && (esBaja || !/\bes_deposito\b/.test(arg))) continue;
    if (modelo === "grupo" && !esBaja) continue;
    salida.push({ clave: `${modelo}.${op}`, arg });
  }
  // ── LAS ESCRITURAS EN LOTE (2026-11-25) ──────────────────────────────────
  //
  // Aplicar una lista escribe con `escribirEnLote(tx, "<Modelo>", …)`: un
  // UPDATE crudo por ronda (`lib/proveedores/listas/escrituraEnLote.js`). Para
  // el Libro es un `update` como cualquier otro —los triggers versionan fila
  // por fila— y se cuenta en el archivo que lo LLAMA, que es el que declara el
  // origen. Un modelo que no sea un literal se cuenta igual, con `?`: así no se
  // puede esconder detrás de una variable.
  for (const m of texto.matchAll(/(?<!function\s+)\bescribirEnLote\s*\(/g)) {
    const arg = argumentoDesde(texto, m.index + m[0].length - 1);
    const modelo = arg.match(/^\(\s*\w+\s*,\s*"(\w+)"/)?.[1] ?? "?";
    if (modelo === "ImportacionListaFila") continue;
    const nombre = { ProductoBase: "productoBase", ProductoLocal: "productoLocal" }[modelo] ?? `?${modelo}`;
    salida.push({ clave: `${nombre}.update(en lote)`, arg });
  }
  return salida;
}

const cuentas = (escrituras) =>
  escrituras.reduce((acc, e) => ({ ...acc, [e.clave]: (acc[e.clave] ?? 0) + 1 }), {});
const ordenado = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

// Los campos que el Libro versiona, más los que dicen a qué fila pertenece un
// costo. Una escritura "sin cambio para el Libro" no puede tocar ninguno.
const CAMPOS_DEL_LIBRO =
  /\b(precio_costo|factor_pack|unidad_medida|pesoReferenciaKg|pesoEsFijo|modoCompraProveedor|modoVentaDeposito|es_combo|baseId|localId|es_deposito)\s*:/;

// Cada entrada:
//
//   escrituras: cuántas hay de cada tipo, medido.
//   declara: los orígenes que declara, uno por transacción que escribe.
//   hereda: escribe con el `db`/`tx` que le pasan; el origen es el del llamador,
//     y se listan los llamadores para que uno nuevo no pase sin verse.
//   sinOrigen: lo que escribe sin poder declarar sin cambiar su estructura
//     transaccional. Queda SIN_ORIGEN, que es válido. El motivo es parte del dato.
//   sinCambio: lo que escribe esas tablas sin nada que el Libro registre.
//     Con `verificable: true`, el candado comprueba que ninguna escritura del
//     archivo toca un campo del Libro.
//   declaraSinEscribir: no escribe esas tablas directo, pero declara el origen
//     de lo que escribe un auxiliar que hereda (lo mismo que en el censo del
//     Libro de Stock). Entró el 2026-12-07, cuando el alta de la recepción se
//     mudó a `asegurarProductoEnElLocal` y la usa también cancelar un remito.
const CENSO = {
  // ── Declaran ─────────────────────────────────────────────────────────────
  "app/api/compras-proveedor/recibir/[id]/route.js": {
    escrituras: { "productoBase.update": 1, "productoLocal.create": 1 },
    declara: ["COMPRA_PROVEEDOR"],
  },
  "app/api/productos/crear/route.js": {
    escrituras: { "productoBase.create": 2, "productoLocal.createMany": 2 },
    declara: ["ALTA_PRODUCTO"],
  },
  "app/api/productos/import/apply/route.js": {
    escrituras: {
      "productoBase.create": 1,
      "productoBase.update": 1,
      "productoLocal.create": 2,
      "productoLocal.update": 1,
    },
    declara: ["IMPORTACION_PRODUCTOS", "IMPORTACION_PRODUCTOS"],
  },
  // Los sueltos por unidad (tercer nivel de empaque): la ficha cambia de escala
  // en la misma transacción que reinterpreta el stock.
  "lib/productos/cambioDeEscala.js": {
    escrituras: { "productoBase.update": 1 },
    declara: ["CAMBIO_DE_ESCALA"],
  },
  "app/api/productos/precios/apply/route.js": {
    // Las demás ubicaciones las escribe `propagarCostoALocales`.
    escrituras: { "productoBase.updateMany": 1, "productoLocal.update": 1 },
    declara: ["ACTUALIZACION_MASIVA_PRECIOS"],
  },
  "app/api/productos/promover-a-deposito/route.js": {
    // El `updateMany` anota el % en la fila del local que lo creó; no toca el costo.
    escrituras: { "productoBase.update": 1, "productoLocal.createMany": 1, "productoLocal.updateMany": 1 },
    declara: ["PROMOCION_A_DEPOSITO"],
  },
  // Desde el 2026-11-25 escribe en lote (`escribirEnLote`), en la misma
  // transacción que declara: el `update` de a uno eran 1.882 idas y vueltas
  // para una lista de Arcor.
  "app/api/proveedores/listas/[id]/aplicar/route.js": {
    escrituras: { "productoBase.update(en lote)": 1, "productoLocal.update(en lote)": 1 },
    declara: ["LISTA_PROVEEDOR_APLICAR"],
  },
  // Revertir una lista. Desde el 2026-10-24 escribe acá, y no en
  // `revertir/route.js`: lo llaman «Deshacer» y cancelar una lista aplicada
  // (`cancelar/route.js`), y las dos quedan con el mismo origen porque la
  // función declara adentro, con el tx de quien llama, antes de escribir.
  // Desde el 2026-12-27 escribe en lote, como aplicar.
  "lib/proveedores/listas/revertirEnLaBase.js": {
    escrituras: { "productoBase.update(en lote)": 1, "productoLocal.update(en lote)": 1 },
    declara: ["LISTA_PROVEEDOR_REVERTIR"],
  },
  "app/api/transferencias/confirmar-recepcion/route.js": {
    escrituras: {},
    declara: ["ALTA_POR_TRANSFERENCIA_RECEPCION"],
    declaraSinEscribir: true,
  },
  // El alta del producto que falta en el origen al cancelar un remito (tanda
  // 8, 2026-12-07): la escribe `asegurarProductoEnElLocal`.
  "lib/transferencias/cancelarRemito.js": {
    escrituras: {},
    declara: ["ALTA_POR_TRANSFERENCIA_CANCELACION"],
    declaraSinEscribir: true,
  },
  "app/api/productos/eliminar/[id]/route.js": {
    escrituras: { "productoBase.delete": 1, "productoLocal.deleteMany": 1 },
    declara: ["ELIMINACION_PRODUCTO"],
  },
  "app/api/admin/reset-operativo/route.js": {
    escrituras: { "productoBase.deleteMany": 1, "productoLocal.deleteMany": 1 },
    declara: ["RESET_OPERATIVO"],
  },
  "lib/combos/service.js": {
    escrituras: {
      "productoBase.create": 1,
      "productoBase.update": 2,
      "productoLocal.create": 1,
      "productoLocal.update": 3,
    },
    declara: ["COMBO_ALTA", "COMBO_EDICION"],
    sinCambio:
      "Desactivar un combo reescribe `es_combo: true` como defensa —un combo ya lo es, así que no cambia— y el `activo` de su ProductoLocal; `cambiarEstadoCombo` solo toca `activo`.",
  },
  "lib/grupos.js": {
    escrituras: { "productoLocal.createMany": 1 },
    declara: ["HERENCIA_DEL_DEPOSITO"],
  },
  "lib/transferencias/crearTransferencia.js": {
    escrituras: { "productoLocal.createMany": 1 },
    declara: ["ALTA_POR_TRANSFERENCIA_ENVIO"],
  },

  // ── Heredan ──────────────────────────────────────────────────────────────
  "lib/transferencias/recepcionServidor.js": {
    escrituras: { "productoLocal.create": 1 },
    hereda: {
      funcion: "asegurarProductoEnElLocal",
      llamadores: ["app/api/transferencias/confirmar-recepcion/route.js", "lib/transferencias/cancelarRemito.js"],
    },
  },
  "lib/compras-proveedor/costoMaestro.js": {
    escrituras: { "productoBase.update": 1 },
    hereda: { funcion: "actualizarCostoRealProducto", llamadores: ["app/api/compras-proveedor/recibir/[id]/route.js"] },
  },
  "lib/precios/propagarCostoALocales.js": {
    escrituras: { "productoLocal.update": 1 },
    hereda: {
      funcion: "propagarCostoALocales",
      llamadores: [
        "app/api/productos/editar/[id]/route.js",
        "app/api/productos/import/apply/route.js",
        "app/api/productos/precios/apply/route.js",
        "lib/compras-proveedor/costoMaestro.js",
      ],
    },
  },

  // El editor quedaba SIN_ORIGEN hasta el 2026-12-06: escribía con el cliente
  // raíz. Desde la tanda 10 cada escritura de precio va en su propia
  // transacción (`escritorDePrecio`) y declara uno de los dos, según sea una
  // edición o un `deshacer_cambio_precio`. Las demás (activo, revisión, regla,
  // suelto, código propio) siguen sueltas: no tocan nada del Libro.
  "app/api/productos/editar/[id]/route.js": {
    escrituras: {
      "productoBase.update": 2,
      "productoLocal.create": 1,
      // El precio del suelto (tanda 9), el código propio, el override y la regla
      // del dueño, que va junto con la alineación.
      "productoLocal.update": 4,
      "productoLocal.updateMany": 3,
    },
    declara: ["DESHACER_CAMBIO_PRECIO", "EDICION_PRODUCTO"],
  },
  // El deshacer de un cambio de precio (desde la auditoría sobre 10530898):
  // escribe directo la ficha y cada ubicación con lo que guardó la historia,
  // NULL incluido, sin pasar por el editor (que propagaba el costo y pisaba
  // los precios propios de los locales). El Libro lo registra con el origen
  // del deshacer.
  "app/api/productos/precios/deshacer/route.js": {
    escrituras: { "productoBase.update": 1, "productoLocal.update": 1 },
    declara: ["DESHACER_CAMBIO_PRECIO"],
  },
  // Anular una recepción confirmada (2026-12-07): vuelve la ficha y cada
  // ubicación a los valores de antes del cierre, NULL incluido. Escribe la
  // ficha y las ubicaciones, en la transacción de la anulación.
  "lib/compras-proveedor/anularRecepcionServer.js": {
    escrituras: { "productoBase.update": 1, "productoLocal.update": 1 },
    declara: ["ANULACION_RECEPCION"],
  },
  // Cambiar la presentación de un producto y su deshacer (2026-12-08): la
  // ficha (factor, unidad, costo y precio) y las ubicaciones, por una sola
  // escritura compartida.
  "lib/productos/presentacion/cambioDePresentacionServer.js": {
    escrituras: { "productoBase.update": 1, "productoLocal.update": 1 },
    declara: ["CAMBIO_PRESENTACION"],
  },
  // Unificar productos duplicados y deshacerlo (2026-12-08): la ficha del
  // principal y las ubicaciones, por una sola escritura compartida.
  "lib/productos/unificacion/unificacionServer.js": {
    escrituras: { "productoBase.update": 1, "productoLocal.update": 1, "productoLocal.create": 1 },
    declara: ["UNIFICACION"],
  },
  // Cambiar la configuración operativa y su deshacer (2026-12-15): solo las
  // columnas operativas de la ficha que cambian —nunca el costo ni el precio—,
  // por una sola escritura compartida. Declara porque el Libro versiona
  // unidad, factor, peso y modos, que son justamente lo que cambia.
  "lib/productos/cambioDeConfiguracionServer.js": {
    escrituras: { "productoBase.update": 1 },
    declara: ["CAMBIO_CONFIGURACION"],
  },

  // ── Quedan SIN_ORIGEN ────────────────────────────────────────────────────
  "app/api/stock_locales/listar/route.js": {
    escrituras: { "productoLocal.createMany": 1 },
    sinOrigen: "El autocompletado de ProductoLocal faltantes al listar es un createMany suelto con el cliente raíz.",
  },
  "app/api/locales/[id]/route.js": {
    escrituras: { "local.update": 1 },
    sinOrigen:
      "Cambiar un local a depósito o al revés es un `local.update` suelto con el cliente raíz. Declarar exige envolverlo en una transacción.",
  },
  "app/api/grupos/[id]/route.js": {
    escrituras: { "grupo.delete": 1 },
    sinOrigen:
      "Borrar un grupo es un `grupo.delete` suelto con el cliente raíz; la cascada de la base borra sus ProductoBase sin ProductoLocal. Declarar exige envolverlo en una transacción.",
  },

  // ── Sin cambio para el Libro ─────────────────────────────────────────────
  "app/api/productos/precio-revisado/route.js": {
    escrituras: { "productoLocal.updateMany": 1 },
    sinCambio: "Solo marca precioRevisadoAt.",
    verificable: true,
  },
  "app/api/proveedores/listas/[id]/productos/[productoBaseId]/en-la-lista/route.js": {
    escrituras: { "productoBase.updateMany": 1 },
    sinCambio:
      "«✓ Sí» de «Pueden ser de…» (2026-10-24): suma el proveedor de la lista en un lugar libre del producto —la clave es una de `LUGARES_DE_PROVEEDOR`, proveedor_id/2/3— y nada más. El costo lo escribe después la aplicación de la lista, que declara el suyo.",
    verificable: true,
  },
  "app/api/proveedores/listas/[id]/filas/[filaId]/vincular/route.js": {
    escrituras: { "productoBase.updateMany": 1 },
    sinCambio:
      "Vincular un renglón sin producto (paquete 3, 2026-11-04) a uno de «todo el catálogo» que no tiene a este proveedor: lo suma en un lugar libre —la clave es una de `LUGARES_DE_PROVEEDOR`, proveedor_id/2/3, lo mismo que el «✓ Sí» de en-la-lista— y nada más. El costo lo escribe después la aplicación de la lista, que declara el suyo.",
    verificable: true,
  },
  "app/api/proveedores/listas/[id]/posibles/route.js": {
    escrituras: { "productoBase.updateMany": 1 },
    sinCambio:
      "«Deshacer» de un aceptado en «Pueden ser de…» (2026-10-24): vacía el lugar de proveedor que llenó el «✓ Sí» —uno de `LUGARES_DE_PROVEEDOR`, proveedor_id/2/3— y nada más. No toca costos.",
    verificable: true,
  },
  "app/api/locales/route.js": {
    escrituras: { "local.create": 1 },
    sinCambio:
      "El alta de un local fija `es_deposito`, pero un local nuevo no tiene ProductoLocal: el Libro versiona el CAMBIO de tipo sobre sus filas, no el alta. Las filas que hereda llegan con HERENCIA_DEL_DEPOSITO.",
  },
};

function archivosDeLaApp() {
  return execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib", "components"],
    { encoding: "utf8" }
  )
    .split("\n")
    .filter((f) => /\.(js|jsx|mjs)$/.test(f) && !/\.test\.mjs$/.test(f));
}

test("el censo de escritores del Libro está completo y no tiene sobrantes", () => {
  const encontrados = archivosDeLaApp().filter((f) => escriturasDelLibro(fuente(f)).length > 0);
  const sinClasificar = encontrados.filter((f) => !(f in CENSO));
  assert.deepEqual(sinClasificar, [], "escritor nuevo: decidí qué origen declara, o por qué queda SIN_ORIGEN");
  const sobrantes = Object.entries(CENSO)
    .filter(([f, c]) => !c.declaraSinEscribir && !encontrados.includes(f))
    .map(([f]) => f);
  assert.deepEqual(sobrantes, [], "el censo nombra un archivo que ya no escribe nada del Libro");
  // Y el que declara sin escribir tiene que seguir llamando a un auxiliar que
  // hereda: si no, declara para nadie.
  const auxiliares = Object.values(CENSO).filter((c) => c.hereda);
  for (const [f, c] of Object.entries(CENSO)) {
    if (!c.declaraSinEscribir) continue;
    assert.ok(
      auxiliares.some((a) => a.hereda.llamadores.includes(f)),
      `${f} declara sin escribir y no llama a ningún auxiliar que herede`
    );
  }
});

test("cada archivo del censo tiene exactamente las escrituras clasificadas, y al menos una clasificación", () => {
  for (const [archivo, c] of Object.entries(CENSO)) {
    assert.deepEqual(
      ordenado(cuentas(escriturasDelLibro(fuente(archivo)))),
      ordenado(c.escrituras),
      `${archivo}: cambiaron sus escrituras. Revisá si la clasificación todavía las alcanza y actualizá las cantidades.`
    );
    assert.ok(c.declara || c.hereda || c.sinOrigen || c.sinCambio, `${archivo}: sin clasificación`);
    for (const motivo of [c.sinOrigen, c.sinCambio]) {
      if (motivo !== undefined) assert.ok(typeof motivo === "string" && motivo.length > 20, `${archivo}: el motivo es parte del dato`);
    }
  }
});

test("lo que se declara 'sin cambio' y verificable no toca ningún campo del Libro", () => {
  for (const [archivo, c] of Object.entries(CENSO)) {
    if (!c.verificable) continue;
    for (const { clave, arg } of escriturasDelLibro(fuente(archivo))) {
      const desdeData = arg.slice(arg.search(/\bdata\s*:/));
      assert.match(desdeData, /^data\s*:\s*\{/, `${archivo} ${clave}: el data no es literal, no se puede verificar`);
      assert.doesNotMatch(desdeData, CAMPOS_DEL_LIBRO, `${archivo} ${clave}: toca un campo del Libro`);
    }
  }
});

test("ningún ProductoLocal cambia de local ni de base: si aparece, se clasifica aparte", () => {
  const revinculan = [];
  for (const f of archivosDeLaApp()) {
    for (const { clave, arg } of escriturasDelLibro(fuente(f))) {
      if (!/^productoLocal\.update/.test(clave)) continue;
      const desdeData = arg.slice(Math.max(0, arg.search(/\bdata\s*:/)));
      if (/\b(baseId|localId)\s*:/.test(desdeData)) revinculan.push(`${f} ${clave}`);
    }
  }
  assert.deepEqual(revinculan, [], "re-vincular una fila es una BAJA y un ALTA para el Libro: decidí su origen");
});

// ── EL ÚNICO ESCRITOR EN CRUDO, Y POR QUÉ EL CENSO LO VE IGUAL ─────────────
//
// `escrituraEnLote.js` (2026-11-25) escribe ProductoBase y ProductoLocal con
// un UPDATE crudo por ronda, para aplicar una lista sin 1.882 idas y vueltas.
// No declara: hereda el origen de quien lo llama, en la misma transacción, y
// cada llamada se cuenta en el censo del llamador (`escriturasDelLibro`). Por
// eso puede ser crudo: lo que el censo necesita ver —quién escribe y con qué
// origen— está en el llamador, con el modelo como literal.
const ESCRITORES_EN_CRUDO = {
  "lib/proveedores/listas/escrituraEnLote.js": { funcion: "escribirEnLote" },
};

test("nadie escribe esas tablas por SQL crudo: el futuro trigger lo vería sin origen y el censo no", () => {
  // También el nombre de tabla armado en el momento (`UPDATE ${tabla}`): así
  // está escrito el escritor en lote, y el patrón literal no lo veía. En
  // mayúsculas, como se escribe el SQL en el repo: en minúscula, `truncate ${`
  // es la clase de Tailwind en tres pantallas.
  const crudos = archivosDeLaApp().filter(
    (f) =>
      /(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+"?(Producto(Base|Local)|Local|Grupo)"?\b/i.test(fuente(f)) ||
      /\b(UPDATE|INSERT\s+INTO|DELETE\s+FROM|TRUNCATE(\s+TABLE)?)\s+\$\{/.test(fuente(f))
  );
  assert.deepEqual(crudos, Object.keys(ESCRITORES_EN_CRUDO));
});

test("el escritor en crudo hereda: no declara, y todos sus llamadores están en el censo con su origen", () => {
  for (const [archivo, { funcion }] of Object.entries(ESCRITORES_EN_CRUDO)) {
    assert.doesNotMatch(fuente(archivo), /declararOrigenDeCosto\(/, `${archivo} hereda: no declara`);
    const llamada = new RegExp(`(?<!function\\s+)\\b${funcion}\\s*\\(`);
    const llamadores = archivosDeLaApp().filter((f) => f !== archivo && llamada.test(fuente(f)));
    assert.ok(llamadores.length > 0, `${funcion}: sin llamadores, el escritor sobra`);
    for (const l of llamadores) {
      assert.ok(l in CENSO, `${l} llama a ${funcion} y no está en el censo`);
      assert.ok((CENSO[l].declara ?? []).length > 0, `${l} escribe en lote sin declarar un origen`);
      const enLote = escriturasDelLibro(fuente(l)).filter((e) => e.clave.endsWith("(en lote)"));
      assert.ok(enLote.length > 0, `${l}: el censo no ve sus escrituras en lote`);
      assert.ok(enLote.every((e) => !e.clave.startsWith("?")), `${l}: un modelo en lote que no es literal`);
    }
  }
});

test("en lote no se puede cambiar a qué local o base pertenece un costo: las columnas son una lista cerrada", async () => {
  const { COLUMNAS_EN_LOTE } = await import("../proveedores/listas/escrituraEnLote.js");
  for (const modelo of ["ProductoBase", "ProductoLocal"]) {
    const columnas = Object.keys(COLUMNAS_EN_LOTE[modelo]);
    assert.deepEqual(columnas.filter((c) => /^(id|grupoId|baseId|localId)$/.test(c)), [], `${modelo}: ${columnas}`);
  }
});

test("cada escritor que declara lo hace con el tx y con los orígenes del censo, ni más ni menos", () => {
  for (const [archivo, c] of Object.entries(CENSO)) {
    const texto = fuente(archivo);
    const declaraciones = [...texto.matchAll(/declararOrigenDeCosto\(\s*([A-Za-z_$][\w$]*)\s*,\s*\{\s*origen:\s*ORIGEN_COSTO\.(\w+)/g)];
    const todas = (texto.match(/declararOrigenDeCosto\(/g) || []).length;
    assert.equal(todas, declaraciones.length, `${archivo}: una declaración que no usa ORIGEN_COSTO literal`);
    assert.deepEqual(
      declaraciones.map((m) => m[2]),
      c.declara ?? [],
      `${archivo}: los orígenes declarados no son los del censo`
    );
    for (const m of declaraciones) assert.equal(m[1], "tx", `${archivo}: declara con \`${m[1]}\`, no con el tx`);
  }
});

test("los que heredan tienen exactamente los llamadores del censo", () => {
  for (const [archivo, c] of Object.entries(CENSO)) {
    if (!c.hereda) continue;
    assert.doesNotMatch(fuente(archivo), /declararOrigenDeCosto\(/, `${archivo} hereda: no declara`);
    const llamada = new RegExp(`\\b${c.hereda.funcion}\\(`);
    const llamadores = archivosDeLaApp().filter((f) => f !== archivo && llamada.test(fuente(f)));
    assert.deepEqual(llamadores.sort(), [...c.hereda.llamadores].sort(), `${c.hereda.funcion}: llamador nuevo sin clasificar`);
    for (const l of c.hereda.llamadores) {
      assert.ok(l in CENSO, `${l} llama a ${c.hereda.funcion} y no está en el censo`);
    }
  }
});

/**
 * Los que no declara nadie de la aplicación y el historial lee: las dos altas
 * desde stock, borradas el 2026-12-27, y el de la migración `regla_del_deposito`
 * (2026-12-29), que lo declara en su propio SQL.
 */
const SOLO_DEL_HISTORIAL = ["ALTA_PRODUCTO_DESDE_STOCK", "IMPORTACION_STOCK", "REGLA_DEL_DEPOSITO"];

test("cada origen del contrato sale de un escritor del censo o es solo del historial: no hay nombres adivinados", () => {
  const usados = new Set(Object.values(CENSO).flatMap((c) => c.declara ?? []));
  for (const o of SOLO_DEL_HISTORIAL) assert.equal(usados.has(o), false, `${o} volvió a tener escritor: sacalo de SOLO_DEL_HISTORIAL`);
  assert.deepEqual([...usados, ...SOLO_DEL_HISTORIAL].sort(), Object.values(ORIGEN_COSTO).sort());
});
