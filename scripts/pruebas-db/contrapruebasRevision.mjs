// CONTRAPRUEBAS CONTRA POSTGRES DE LOS DOS DEFECTOS QUE VIVEN EN LA BASE.
//
// Las contrapruebas de `scripts/contrapruebas-revision.mjs` rompen y miran
// candados de texto. Estas dos rompen y miran DATOS: se reintroduce el defecto,
// se corre la suite de recepción de verdad contra Postgres, y se exige que las
// afirmaciones que lo cubren se pongan rojas.
//
// Se corre con la misma DATABASE_URL que la suite:
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/contrapruebasRevision.mjs
// Con prefijos corre solo esos casos (`FC- TC-1`), con `--parte=K/N` una de N
// partes —es como corre en CI, una máquina por parte— y con `--listar` dice
// cuáles correría y no corre nada.
//
// Cada caso arranca de un esquema limpio, porque la suite monta y desmonta sus
// propios datos y dos corridas encimadas se estorban.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { aplicarMigraciones } from "./lib/libroEnElTiempo.mjs";
import { resumenDeTiempos, topeDelJobMs } from "../test/avisoDeTope.mjs";
import { casosDeLaParte, leerParte } from "../test/repartoDeCasos.mjs";

const ORIGEN = process.cwd();
const execFileAsync = promisify(execFile);

// ── LAS DEFENSAS QUE VIVEN EN UNA MIGRACIÓN ─────────────────────────────────
//
// Romper un .js en la copia alcanza porque la suite lo importa de la copia. Una
// migración no: la base de la prueba ya la tiene aplicada, y editar el archivo
// no la cambia. Para esos casos (`migracion`), en la base propia del caso (ver
// `baseDelCaso`, más abajo) se deshacen los objetos de esa migración y se
// vuelve a correr el archivo YA ROTO. Así lo que se prueba es el texto de la
// migración, el mismo que va a producción. La base del caso se tira al final.
//
// El SQL se aplica con psql y los datos de conexión por variables PG*: la URL
// lleva la contraseña y un error de execFileSync imprime los argumentos.
const VERIFICACION_EFECTIVO = "prisma/migrations/20261004120000_verificacion_efectivo/migration.sql";
const DESHACER_VERIFICACION_EFECTIVO = `
  DROP TABLE "VerificacionEfectivoEntrega", "VerificacionEfectivo" CASCADE;
  DROP TYPE "EstadoVerificacionEfectivo", "ClaseEntregaEfectivo";
  DROP FUNCTION "verificacion_entrega_foto_fiel"(), "verificacion_declarado_es_la_suma"(),
    "verificacion_solo_se_anula"(), "verificacion_entrega_inmutable"(), "verificacion_efectivo_no_se_borra"();`;

// La del turno operativo deshace solo lo suyo. `verificacion_solo_se_anula` la
// reemplaza con CREATE OR REPLACE y se vuelve a reemplazar al reaplicar.
const TURNO_OPERATIVO = "prisma/migrations/20261004200000_turno_operativo/migration.sql";
const DESHACER_TURNO_OPERATIVO = `
  DROP TRIGGER "VerificacionEfectivoEntrega_turno_operativo" ON "VerificacionEfectivoEntrega";
  DROP TRIGGER "Turno_turno_operativo_inmutable" ON "Turno";
  DROP FUNCTION "verificacion_entrega_del_turno_operativo"(), "turno_operativo_de_caja_inmutable"();
  ALTER TABLE "VerificacionEfectivo" DROP COLUMN "turnoOperativoId", DROP COLUMN "fechaOperativa";
  ALTER TABLE "Turno" DROP COLUMN "turnoOperativoId", DROP COLUMN "fechaOperativa";
  DROP TABLE "TurnoOperativo";`;

// La corrección del turno de una caja abierta solo reemplaza el cuerpo de la
// función del trigger. Romperla no necesita deshacer nada: la versión rota la
// vuelve a reemplazar. Y como pisa a la del turno operativo, se reaplica sana
// después de cualquier caso que rompa aquélla.
const CORRECCION_TURNO_OPERATIVO = "prisma/migrations/20261005100000_correccion_turno_operativo_de_caja/migration.sql";
const MIGRACION_CORRECCION_TURNO_OPERATIVO = { deshacer: "SELECT 1;" };
const MIGRACION_TURNO_OPERATIVO = { deshacer: DESHACER_TURNO_OPERATIVO, despues: [CORRECCION_TURNO_OPERATIVO] };

// Para romper la de verificación hay que sacar antes la del turno operativo,
// que le agrega columnas y triggers, y reaplicarla sana después.
const MIGRACION_VERIFICACION_EFECTIVO = {
  deshacer: DESHACER_TURNO_OPERATIVO + DESHACER_VERIFICACION_EFECTIVO,
  despues: [TURNO_OPERATIVO, CORRECCION_TURNO_OPERATIVO],
};

const entornoPg = (url) => ({
  ...process.env,
  PGHOST: url.hostname,
  PGPORT: url.port || "5432",
  PGUSER: decodeURIComponent(url.username),
  PGPASSWORD: decodeURIComponent(url.password),
  PGDATABASE: url.pathname.slice(1),
});
const psql = (url, args) =>
  execFileAsync("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", ...args], { env: entornoPg(url), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// ── CADA CASO CORRE EN SU PROPIA BASE, Y POR ESO PUEDEN IR EN PARALELO ─────
//
// Hasta el 2026-12-06 los casos corrían de a uno contra la base de la prueba
// (y los de migración contra una aislada). Eran 125, cada uno con una suite
// entera: pasaba los diez minutos y colgaba `npm run test:db`. De a uno no era
// una decisión, era una consecuencia de compartir la base: dos suites
// encimadas sobre los mismos datos se estorban.
//
// Ahora, al arrancar, se arma UNA plantilla desde cero con las migraciones del
// repo —lo mismo que hace CI con `migrate deploy` antes de las suites— y cada
// caso recibe una base propia copiada de ella (CREATE DATABASE … TEMPLATE, que
// copia archivos); la de migración, además, con su migración deshecha y vuelta
// a aplicar rota. Ningún caso ve los datos de otro, así que corren varios a la
// vez. La base de la prueba (la de DATABASE_URL) no se toca ni se lee, y al
// terminar se tiran la plantilla y todas las del caso.
//
// Desde cero y no copiando la base de la prueba, por dos motivos medidos: esa
// base junta los restos de todas las corridas (114 MB en diciembre, contra
// unos pocos de una recién migrada) y copiarla 125 veces era la mitad del
// tiempo; y Postgres no deja copiar una base con sesiones abiertas, así que
// ninguna otra prueba podía estar usándola mientras tanto.
const ORIGEN_URL = new URL(process.env.DATABASE_URL);
const BASE_ORIGEN = ORIGEN_URL.pathname.slice(1);
const PLANTILLA = `${BASE_ORIGEN}_contra_plantilla`;
const urlDeBase = (nombre) => {
  const u = new URL(ORIGEN_URL);
  u.pathname = `/${nombre}`;
  return u;
};
let admin = null;

/**
 * Las copias de una misma plantilla se hacen de a una: Postgres rechaza copiar
 * una base que otra sesión está copiando a la vez. Tarda poco y no vale la
 * pena pelearlo.
 */
let colaDeCopias = Promise.resolve();
const enCola = (fn) => {
  const r = colaDeCopias.then(fn);
  colaDeCopias = r.catch(() => {});
  return r;
};

/** Crea la base del caso (con la migración rota si la hay). Devuelve su URL y cómo tirarla. */
async function baseDelCaso(c, archivoRoto) {
  const nombre = `${BASE_ORIGEN}_contra_${String(c.n).toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
  const tirar = () => admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${nombre}" WITH (FORCE)`);
  const url = urlDeBase(nombre);
  try {
    await enCola(async () => {
      await tirar();
      await admin.$executeRawUnsafe(`CREATE DATABASE "${nombre}" TEMPLATE "${PLANTILLA}"`);
    });
    if (c.migracion) {
      await psql(url, ["-c", c.migracion.deshacer]);
      await psql(url, ["-f", archivoRoto]);
      // Las migraciones POSTERIORES que tocan lo mismo se reaplican, sanas,
      // encima de la rota: la suite corre con el código de hoy y necesita el
      // esquema de hoy. `deshacer` ya las quitó antes.
      for (const posterior of c.migracion.despues ?? []) await psql(url, ["-f", path.join(ORIGEN, posterior)]);
    }
  } catch (e) {
    await tirar().catch(() => {});
    throw e;
  }
  return { url: url.toString(), tirar };
}

const CASOS = [
  {
    n: 1,
    defecto: "desmarcar vuelve a pasar por el validador y usa el fallback de lo enviado",
    archivo: "app/api/transferencias/revisar-producto/route.js",
    // ── HAY QUE ROMPER LAS DOS MITADES, Y ESO SE APRENDIÓ ACÁ ──────────────
    //
    // El arreglo del defecto 1 tiene dos partes: el camino propio de desmarcar,
    // y que la validación parta de lo PERSISTIDO. La primera versión de esta
    // contraprueba rompía solo la primera y la suite se quedaba verde — porque
    // la segunda alcanza sola para que el conteo sobreviva.
    //
    // Eso no era un candado flojo: es que las dos mitades se tapan entre sí, y
    // cualquiera de las dos sostiene el dato. Para volver al defecto de verdad
    // —"desmarcar usa el fallback de lo enviado"— hay que sacar las dos.
    //
    // Lo persistido ya no se arma a mano en la ruta: sale de
    // `detalleParaValidar(d, …)` (lib/transferencias/recepcionServidor.js), que
    // comparten las tres rutas de recepción. La segunda mitad se rompe SOLO en
    // esta ruta, pisando en su `extra` lo que el helper trajo de la base —que es
    // exactamente lo que hacía el objeto armado a mano antes del arreglo—, y no
    // en el helper, que rompería también guardar y confirmar.
    inyecciones: [
      { de: "      if (!revisado) {", a: "      if (false) {" },
      {
        de: `            motivoPrincipal: trae("motivoPrincipal") ? body.motivoPrincipal : d.motivoPrincipal,`,
        a: `            recibido: undefined,\n            recibidoUnidadesSueltas: undefined,\n            motivoPrincipal: trae("motivoPrincipal") ? body.motivoPrincipal : d.motivoPrincipal,`,
      },
    ],
    // Lo que tiene que gritar: el conteo de 5 bultos y 5 sueltas volviendo a
    // 6 y 0 por tocar "desmarcar".
    esperadas: [
      "H · el recibido SIGUE en 5",
      "H · las sueltas SIGUEN en 5",
    ],
  },
  {
    n: 6,
    defecto: "el ajuste informativo del origen vuelve a ignorar las sueltas",
    archivo: "app/api/transferencias/detalle/route.js",
    inyecciones: [
      {
        de: "              recibidaSueltas: d.recibidoUnidadesSueltas,",
        a: "              recibidaSueltas: null,",
      },
    ],
    esperadas: [
      "I.2 · al origen se le devuelve 1, no 6",
    ],
  },
  // ── LOS TRES DE LA SEGUNDA REVISIÓN (2026-09-09) ────────────────────────
  //
  // El del dirty fantasma NO se puede probar con un helper suelto: la sección J
  // recorre el camino real —abrir, revisar contra el endpoint, recargar por el
  // endpoint de detalle, reconciliar, confirmar— y es esa juntura la que lo
  // producía. Acá se reintroduce la preservación legacy y esa sección tiene que
  // gritar.
  {
    n: "I-1",
    defecto: "vuelve la preservación legacy después de una revisión con diferencia",
    archivo: "lib/transferencias/recepcionUI.js",
    inyecciones: [
      {
        de: "  const conservar = modo === MODO_RECEPCION.EDITOR_LOTES && preservar === true;",
        a: "  const conservar = preservar === true;",
      },
    ],
    esperadas: [
      "J · NO queda dirty fantasma",
      "J · y editItems refleja lo guardado, no la propuesta vieja",
    ],
  },
  {
    n: "I-2",
    defecto: "el chip de categoría del remito vuelve a filtrar los no declarados",
    archivo: "lib/transferencias/controlFisico.js",
    inyecciones: [
      { de: "  if (categoriaId && !filtraNoDeclarados) {", a: "  if (categoriaId) {" },
    ],
    esperadas: [
      "K · y con el chip del remito activo la lista muestra 1, no 0",
    ],
  },
  {
    n: "I-3",
    defecto: "Enter vuelve a ser siempre un escaneo",
    archivo: "lib/transferencias/controlFisico.js",
    inyecciones: [
      { de: "  if (porTexto.length === 1) {", a: "  if (false) {" },
    ],
    esperadas: [
      "L · una sola coincidencia por nombre abre",
    ],
  },
  // ── LO QUE UNA COMPRA SUMÓ AL STOCK, CONGELADO (Finanzas 1.b) ─────────────
  //
  // Corren contra `recepcionCompras.mjs`, que compara en cada caso el delta
  // real de `StockLocal` contra lo congelado. Por eso rompen DATOS y no texto:
  // la contraprueba de texto del mismo defecto está en
  // `scripts/contrapruebas-revision.mjs` (SI-1 a SI-3).
  {
    n: "SI-1",
    defecto: "el cierre vuelve a congelar `cantidadRecibida × factor_pack` en vez de lo que sumó",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/recepcionCompras.mjs",
    minimo: 60,
    inyecciones: [
      {
        de: "          stockIngresado: incremento,",
        a: "          stockIngresado: cantRecibida * Math.max(1, Number(base?.factor_pack || 1)),",
      },
    ],
    // Donde esa cuenta no es lo que entró: el pack con sueltas (72 contra 77),
    // los kilos y el fiambre del local. Donde coincide —10 bultos de 12— no
    // grita, y está bien: ahí la cuenta vieja todavía no miente.
    esperadas: [
      "PACK con sueltas: stockIngresado es lo que sumó el stock",
      "KG pesado: stockIngresado es lo que sumó el stock",
      "PIEZA en local: stockIngresado es lo que sumó el stock",
    ],
  },
  {
    n: "SI-2",
    defecto: "la unidad deja de salir del destino real y se toma como si todo fuera el depósito",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/recepcionCompras.mjs",
    minimo: 60,
    inyecciones: [
      {
        de: "unidadFisicaDelIngreso({ vaPorPeso, base, destinoEsDeposito });",
        a: "unidadFisicaDelIngreso({ vaPorPeso, base, destinoEsDeposito: true });",
      },
    ],
    esperadas: [
      "PIEZA en local: la unidad es KG",
      "el mismo producto congeló dos unidades distintas, porque entró distinto",
    ],
  },
  {
    n: "SI-3",
    defecto: "una línea que no sumó nada queda en NULL en vez de 0 con su unidad",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/recepcionCompras.mjs",
    minimo: 60,
    inyecciones: [
      { de: "            detCero.stockIngresado = 0;\n", a: "" },
      { de: "            detCero.stockIngresadoUnidad = unidadIngreso;\n", a: "" },
    ],
    esperadas: [
      "cero declarado: 0 UNIDAD y cantidadRecibida 0",
      "sin declarar: 0 UNIDAD, y cantidadRecibida sigue en null (nadie contó)",
    ],
  },
  // ── EL FRENO DE COSTO DE LA RECEPCIÓN ──────────────────────────────────
  //
  // Corren contra `frenoDeCosto.mjs`, que cierra por la ruta real con un costo
  // maestro distinto de cero y mira qué quedó escrito. El defecto que las trajo
  // no lo veía ningún candado de texto: el cierre LEÍA `base?.precio_costo`,
  // pero el `select` no lo traía.
  //
  // El piso es 20 y no más: la suite tiene 60 afirmaciones y sacar el costo
  // maestro apaga el freno entero, así que en FC-1 caen 23 a la vez y quedan
  // 37 en verde. El piso está para distinguir "abortó al montar" —cero— de
  // "corrió y gritó", no para contar cuánto grita.
  {
    n: "FC-1",
    defecto: "el select de la base vuelve a no traer precio_costo",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "                    precio_costo: true,\n", a: "" }],
    esperadas: [
      "A: frena con 409",
      "F costo del bulto en línea UNIDAD: el costo maestro queda en 61703",
    ],
  },
  {
    n: "FC-2",
    defecto: "el cierre ignora la aceptación que la hoja de Corregir dejó guardada",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      // Lo que la hoja dejó guardado se lee hoy renglón por renglón del papel
      // (`costoMaestroDeLaLectura` con `aceptadoEnElPapel`). Ignorarlo es
      // contestarle "no aceptado" a toda fila.
      {
        de: "aceptado: (precio) => aceptadoEnElPapel(det.id, precio, base),",
        a: "aceptado: () => false,",
      },
    ],
    // "C: cierra" ya no distingue: desde el 2026-11-27 un costo sin aceptar no
    // frena el cierre, solo no se escribe (`decidirEscrituraDeCosto`,
    // lib/compras-proveedor/fronteraCosto.js). El defecto se ve en el costo.
    esperadas: ["C: el costo maestro queda en 1150"],
  },
  {
    n: "FC-3",
    defecto: "el freno vuelve a correr sobre una línea excluida del costo",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "if (escribeCosto && sugerida.exigeElegir && !aceptada) {",
        a: "if (sugerida.exigeElegir && !aceptada) {",
      },
    ],
    esperadas: ["I: cierra"],
  },
  {
    n: "FC-4",
    defecto: "la conversión vuelve a multiplicar por 30 el costo del bulto de la hamburguesa",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "costoActual: base?.precio_costo ?? null,", a: "costoActual: null," }],
    // Sin el costo actual, la línea UNIDAD se multiplica por 30 y el freno la
    // para como error de escala: el cierre legítimo deja de cerrar.
    esperadas: ["F costo del bulto en línea UNIDAD: cierra"],
  },
  {
    n: "FC-5",
    defecto: "\"Dejar el que tenía\" vuelve a pasar por el freno como candidata a escribir costo",
    archivo: "lib/compras-proveedor/cierreDeRecepcion.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "(f) => f?.sinPapel === true || decisionVigente(f)?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO",
        a: "(f) => f?.sinPapel === true",
      },
    ],
    // "L1: cierra" ya no distingue: sin la exclusión la línea queda sin
    // aceptar, y desde el 2026-11-27 eso no frena el cierre (ver FC-2).
    esperadas: ["L1: la pantalla excluye ESA línea del costo", "L4: se excluye A y solo A"],
  },
  {
    n: "FC-6",
    defecto: "se excluye por la última decisión del producto aunque sus precios no sean los de la fila",
    archivo: "lib/compras-proveedor/cierreDeRecepcion.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "decisionVigente(f)?.decision", a: "f?.decisionPrecio?.decision" }],
    // "L3: frena con 409" ya no distingue: medido el 2026-12-06, con este
    // destrozo puesto el 409 de L3 sale igual. El defecto —excluir con una
    // decisión que no es de estos números— se ve en la exclusión.
    esperadas: ["L3: con otros números no está vigente y no se excluye", "M-E: no se excluye"],
  },
  {
    n: "FC-7",
    defecto: "la hoja ignora el catálogo movido y dice 'sin diferencia' con papel igual a la línea",
    archivo: "lib/compras-proveedor/estadoDeLineaFacturada.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "precioCambio(fila) || fila?.catalogoMovido === true", a: "precioCambio(fila)" }],
    esperadas: ["M-A: hay que decidir el precio", "M-A: no dice 'sin diferencia': queda con precio distinto"],
  },
  {
    n: "FC-8",
    defecto: "aceptar con el catálogo movido no guarda la decisión y la hoja vuelve a preguntar",
    // La escritura de la ruta vive en sus piezas desde el 2026-12-10.
    archivo: "lib/compras-proveedor/comprobante/aceptarPrecioServer.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "precioEnLaLinea) || catalogoMovido || !yaEsElDeLaFicha) {", a: "precioEnLaLinea)) {" }],
    esperadas: ["M-C: la hoja ya no vuelve a preguntar"],
  },
  {
    n: "FC-9",
    defecto: "una decisión nueva deja de guardar el catálogo que se miró al tomarla",
    archivo: "lib/compras-proveedor/comprobante/guardarDecisionDePrecio.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "      costoMaestroObservado,\n      comprobanteLineaId,\n      decididaPorUsuarioId: usuarioId,\n      decididaEn: cuando,\n    },\n    // LA DE AHORA",
        a: "      costoMaestroObservado: null,\n      comprobanteLineaId,\n      decididaPorUsuarioId: usuarioId,\n      decididaEn: cuando,\n    },\n    // LA DE AHORA",
      },
    ],
    esperadas: ["N1: la decisión guarda el catálogo observado, 800", "N1: vigente, la hoja no pregunta"],
  },
  {
    n: "FC-10",
    defecto: "una aceptación sigue autorizando el costo después de que el catálogo cambió",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "        mismoPrecio(d.precioFacturado, costo) &&\n        mismoCatalogoQueAlDecidir(d, base?.precio_costo)",
        a: "        mismoPrecio(d.precioFacturado, costo)",
      },
    ],
    // Con la aceptación vieja el cierre frena y pide elegir de nuevo (2026-12-31).
    esperadas: ["N2 aceptación vieja: nada persiste (costo, ENVIADO, stock, sin cuenta, sin pago)", "N7 ACEPTA histórica: nada persiste (costo, ENVIADO, stock, sin cuenta, sin pago)"],
  },
  {
    n: "FC-11",
    defecto: "'dejar el que tenía' sigue vigente después de que el catálogo cambió",
    archivo: "lib/compras-proveedor/decisionDePrecio.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [{ de: "  if (!mismoCatalogoQueAlDecidir(d, fila?.costoMaestroCatalogo)) return null;\n", a: "" }],
    esperadas: ["N5: la hoja vuelve a preguntar", "N5: recargada, la pantalla ya no la excluye"],
  },
  {
    n: "FC-12",
    defecto: "una decisión histórica sin lo observado se rellena con el catálogo de hoy",
    archivo: "lib/compras-proveedor/comprobante/analisisDeComprobante.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "d.costoMaestroObservado == null ? null : Number(d.costoMaestroObservado)",
        a: "Number(d.costoMaestroObservado ?? catalogo.find((p) => p.id === d.productoBaseId)?.precio_costo)",
      },
    ],
    esperadas: ["N7: una ACEPTA histórica no vale", "N7: una DEJA histórica no excluye"],
  },
  {
    n: "FC-13",
    defecto: "volver a decidir no actualiza lo observado y la decisión vencida no tiene salida",
    archivo: "lib/compras-proveedor/comprobante/guardarDecisionDePrecio.js",
    suite: "scripts/pruebas-db/frenoDeCosto.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "    update: {\n      decision,\n      precioFacturado,\n      precioPropio,\n      costoMaestroObservado,\n",
        a: "    update: {\n      decision,\n      precioFacturado,\n      precioPropio,\n",
      },
    ],
    // "N3: cierra" ya no distingue (la decisión vencida no frena desde el
    // 2026-11-27, ver FC-2): la falta de salida se ve en que vuelve a preguntar.
    esperadas: ["N3: la decisión nueva guarda 1.500", "N3: ya no pregunta"],
  },
  // ── LOS CANDADOS DEL CICLO DE CIERRE DE CAJA ────────────────────────────
  //
  // Corren contra `cierreCaja.mjs`, que ejerce las rutas reales. La carrera se
  // fuerza con una transacción que retiene la fila del turno, así que el rojo
  // de CC-1 no depende del azar: con el WHERE viejo, el cierre clásico escribe
  // siempre después del corte.
  {
    n: "CC-1",
    defecto: "el cierre clásico vuelve a cerrar un turno con el corte tomado en el medio",
    archivo: "app/api/pos-ventas/turnos/cerrar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    // Desde #132 el cierre clásico tiene DOS defensas contra el corte que entra en
    // el medio: relee el turno con el lock tomado, y el UPDATE sigue con el WHERE
    // operativo. Cualquiera de las dos sola lo frena, así que el defecto se
    // inyecta sacando las dos; con una sola, esta contraprueba quedaría en verde
    // sin decir nada.
    inyecciones: [
      { de: "where: { id: turnoId, ...WHERE_TURNO_OPERATIVO },", a: "where: { id: turnoId, cierre: null }," },
      {
        de: "      if (estadoDelTurno(vigente) === ESTADO_TURNO.CIERRE_EN_PREPARACION) {\n",
        a: "      if (false) {\n",
      },
    ],
    esperadas: [
      "A1: el cierre clásico pierde con 409",
      "A1: nunca queda un turno CERRADO con un corte vivo",
    ],
  },
  {
    n: "CC-2",
    defecto: "la corrección completa vuelve a decidir 'abierto' mirando solo `cierre`",
    archivo: "lib/pos-ventas/correccionCompletaServer.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "  const estado = estadoDelTurno(venta.turno);\n",
        a: "  const estado = venta.turno.cierre == null ? ESTADO_TURNO.ABIERTO : ESTADO_TURNO.CERRADO;\n",
      },
    ],
    esperadas: ["B EN CIERRE: rechaza con 409", "B EN CIERRE: los pagos no se reescriben"],
  },
  {
    // La regla puede estar bien y ser inalcanzable: si la consulta no trae la
    // columna, `cierreEnPreparacionEn` llega `undefined` y el turno con el corte
    // tomado se lee ABIERTO.
    n: "CC-3",
    defecto: "la venta a corregir se vuelve a cargar sin `cierreEnPreparacionEn`",
    archivo: "lib/pos-ventas/correccionCompletaServer.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "turno: { select: { id: true, cierre: true, cierreEnPreparacionEn: true, anuladoEn: true } },",
        a: "turno: { select: { id: true, cierre: true, anuladoEn: true } },",
      },
    ],
    esperadas: ["B EN CIERRE: rechaza con 409"],
  },
  {
    n: "CC-4",
    defecto: "cancelar vuelve a confiar en la etiqueta y deshace un corte con el plazo vencido",
    archivo: "app/api/pos-ventas/cierres/[token]/cancelar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      { de: "if (!cierreCancelable(fila, ahora)) {", a: "if (fila.estado !== ESTADO_CIERRE.PREPARANDO) {" },
    ],
    esperadas: [
      "C vencido sin marcar: cancelar rechaza con 409",
      "C vencido sin marcar: el turno no vuelve a operar",
    ],
  },
  // ── CERRAR SIN CONTEO ────────────────────────────────────────────────────
  //
  // Cada una rompe una de las reglas que hacen honesta la resolución: que solo
  // aplique a un corte vencido por tiempo, que lo desconocido quede en NULL, que
  // haya permiso y evidencia, que no se resuelva dos veces, y que las pantallas
  // lo lean.
  {
    n: "CC-5",
    defecto: "cerrar sin conteo deja de exigir que el corte haya vencido por tiempo",
    archivo: "lib/caja/cierreRelevo.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "  return cierreConfirmable(cierre) && cierreAtrasado(cierre, ahora);",
        a: "  return cierreConfirmable(cierre);",
      },
    ],
    esperadas: ["D1 vigente: rechaza con 409", "D1: el turno sigue en preparación"],
  },
  {
    n: "CC-6",
    defecto: "el contado se vuelve a inventar con el esperado",
    archivo: "app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [{ de: "          montoRealEfectivo: null,", a: "          montoRealEfectivo: fila.efectivoEsperadoCorte," }],
    esperadas: ["D10 el contado queda NULL, no 0 ni el esperado"],
  },
  {
    n: "CC-7",
    defecto: "la diferencia desconocida se vuelve a escribir como cero",
    archivo: "app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [{ de: "          diferenciaEfectivo: null,", a: "          diferenciaEfectivo: 0," }],
    esperadas: ["D11 la diferencia queda NULL, no 0"],
  },
  {
    n: "CC-8",
    defecto: "la segunda llamada deja de reconocer que ya estaba resuelto",
    archivo: "app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: "      if (fila.estado === ESTADO_CIERRE.CERRADO_SIN_CONTEO) return { yaEstaba: fila, repetido: true };\n",
        a: "",
      },
    ],
    esperadas: ["D16 la segunda llamada no vuelve a resolver", "D16b las dos contestan bien"],
  },
  {
    n: "CC-9",
    defecto: "cerrar sin conteo deja de pedir el permiso excepcional",
    archivo: "app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      { de: "    const perm = checkPerm(session, PERMISO_CERRAR_SIN_CONTEO);", a: "    const perm = { ok: true };" },
    ],
    esperadas: ["D7 sin permiso: rechaza con 403", "D7: sin bitácora"],
  },
  {
    n: "CC-10",
    defecto: "la resolución deja de escribir su evidencia en la bitácora",
    archivo: "app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [{ de: "      await tx.auditoriaBitacora.create({", a: "      await (async () => ({}))({" }],
    esperadas: ["D15 hay UNA fila de bitácora"],
  },
  {
    n: "CC-11",
    defecto: "el resumen del turno vuelve a no traer el corte resuelto sin conteo",
    archivo: "app/api/pos-ventas/turnos/resumen/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 20,
    inyecciones: [
      {
        de: 'estado: { in: ["PREPARANDO", "CONFIRMADO", "VENCIDO", "CERRADO_SIN_CONTEO"] }',
        a: 'estado: { in: ["PREPARANDO", "CONFIRMADO", "VENCIDO"] }',
      },
    ],
    esperadas: ["D19 el resumen trae el corte resuelto sin conteo"],
  },
  // CC-12 se fue el 2026-11-01 con la ficha del turno en Finanzas
  // (`app/api/finanzas/turno/[turnoId]`), que era lo que contraprobaba.
  // ── El error ×1000: la cantidad de billetes escrita como monto ────────────
  // Una por cada camino donde ya ocurrió en producción, más la confirmación.
  {
    n: "CC-13",
    defecto: "la recepción de sobre vuelve a aceptar {1000: 23000} contra un sobre de $23.000",
    archivo: "app/api/pos-ventas/turnos/abrir-con-cambio/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [{ de: "      if (!proporcion.valido) {", a: "      if (false) {" }],
    esperadas: [
      "E1 A: {1000: 23000} contra un sobre de $23.000 NO pasa, aunque traiga motivo",
      "E1 A: el sobre sigue reservado y sin destino",
    ],
  },
  {
    n: "CC-14",
    defecto: "el corte de cierre vuelve a aceptar {1000: 23000} de cambio con $45.000 esperados",
    archivo: "app/api/pos-ventas/cierres/iniciar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [{ de: "      if (!proporcion.valido) {", a: "      if (false) {" }],
    esperadas: [
      "E4 C: dejar {1000: 23000} de cambio con $45.000 esperados NO pasa",
      "E4 C: no se tomó el corte",
    ],
  },
  {
    n: "CC-15",
    defecto: "el conteo del cierre pierde su referencia y acepta {1000: 8000} contra $8.000",
    archivo: "app/api/pos-ventas/cierres/[token]/confirmar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [
      { de: "        referencia: Number(cierre.efectivoRetiradoEsperado),", a: "        referencia: 0," },
    ],
    esperadas: [
      "E5 C: contar {1000: 8000} de retiro con $8.000 esperados NO cierra",
      "E5 C: no hay arqueo final",
    ],
  },
  {
    n: "CC-16",
    defecto: "el retiro parcial vuelve a aceptar el ×1000 en el cambio y en el conteo",
    archivo: "app/api/pos-ventas/retiros/iniciar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [{ de: "      if (!proporcion.valido) {", a: "      if (false) {" }],
    esperadas: ["E8 C: el retiro con {1000: 23000} de cambio y $45.000 esperados NO arranca"],
  },
  {
    n: "CC-17",
    defecto: "la confirmación del retiro pierde su referencia",
    archivo: "app/api/pos-ventas/retiros/[token]/confirmar/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [
      { de: "      referencia: Number(retiro.efectivoRetiradoEsperado),", a: "      referencia: 0," },
    ],
    esperadas: ["E9 C: contar {1000: 43000} con $43.000 de retiro esperado NO confirma", "E9 C: no hay movimiento"],
  },
  {
    n: "CC-18",
    defecto: "cualquier total escrito en pesos destraba, coincida o no con lo cargado",
    archivo: "lib/caja/desgloseServidor.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [
      { de: "  if (escrito !== null && aCentavos(escrito) === aCentavos(total)) {", a: "  if (escrito !== null) {" },
    ],
    esperadas: ["E2 A: escribir $23.000 —lo que se creía contar— no lo destraba"],
  },
  {
    n: "CC-19",
    defecto: "la apertura sin sobre vuelve a aceptar {1000: 23000} sin pedir nada",
    archivo: "app/api/pos-ventas/turnos/abrir-sin-cambio/route.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [{ de: "    if (!proporcion.valido) {", a: "    if (false) {" }],
    esperadas: ["F1 A: {1000: 23000} sin total confirmado NO abre", "F1 H: no se creó ningún turno"],
  },
  {
    // El borde medido: 500 billetes es un conteo posible, 501 ya no.
    n: "CC-20",
    defecto: "el umbral por fila se corre uno y 500 billetes pasa a pedir confirmación",
    archivo: "lib/caja/desgloseServidor.js",
    suite: "scripts/pruebas-db/cierreCaja.mjs",
    minimo: 100,
    inyecciones: [
      {
        de: "    if (!Number.isFinite(cantidad) || cantidad <= tope) continue;",
        a: "    if (!Number.isFinite(cantidad) || cantidad < tope) continue;",
      },
    ],
    esperadas: ["F5 E: {1000: 500} no activa por cantidad"],
  },
  // ── La corrección histórica de caja ────────────────────────────────────────
  {
    n: "CH-1",
    // El defecto peligroso no es "el ensayo sigue hasta aplicar" —eso explota sin
    // autorización y se deshace igual; fue la primera versión de esta
    // contraprueba y no probó nada—. Es que el ensayo DEVUELVA en vez de tirar:
    // devolver confirma la transacción con los UPDATE adentro.
    defecto: "el ensayo en seco devuelve en vez de deshacer y deja escritos los UPDATE",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      if (!aplicar) throw new Deshacer(", a: "      if (!aplicar) return (" }],
    esperadas: ["2: después del ensayo, NADA cambió en la base (ni registro, ni bitácora)"],
  },
  {
    n: "CH-2",
    defecto: "la aplicación deja de exigir la huella autorizada",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      if (aplicar && hash !== manifiesto.autorizacion.hash) {", a: "      if (false) {" }],
    esperadas: [
      "3: huella distinta a la del plan de hoy: no se aplica",
      "5: la huella autorizada ya no es la de hoy: no se aplica",
    ],
  },
  {
    n: "CH-3",
    defecto: "un PROPUESTO se puede aplicar",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (aplicar && manifiesto.estado !== ESTADO_MANIFIESTO.AUTORIZADO) {", a: "  if (false) {" }],
    esperadas: ["3: un PROPUESTO no se aplica"],
  },
  {
    n: "CH-4",
    defecto: "la segunda aplicación del mismo código deja de reconocer la primera",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      if (previa) {", a: "      if (false) {" }],
    esperadas: ["9: YA_APLICADA"],
  },
  {
    n: "CH-5",
    defecto: "el plan deja de comparar el valor anterior que declara el manifiesto",
    archivo: "lib/caja/correcciones/plan.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      if (!mismoValor(corte[campo], c.antes[campo])) {", a: "      if (false) {" }],
    esperadas: ["4: el ensayo lo rechaza nombrando el campo"],
  },
  // ── El corte vencido sin conteo (I5) ──
  {
    n: "CH-6",
    defecto: "el corte vencido deja de proteger el fondo del turno receptor",
    archivo: "lib/caja/correcciones/plan.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      else if (!mismoValor(receptor.montoInicial, sobre.totalRecibido)) {", a: "      else if (false) {" }],
    esperadas: ["12: si el fondo del receptor cambió, no se aplica"],
  },
  {
    n: "CH-7",
    defecto: "el corte vencido se corrige aunque ya tenga conteo del cajón",
    archivo: "lib/caja/correcciones/plan.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (corte.desgloseContado != null || corte.totalContado != null) errores.push(", a: "  if (false) errores.push(" }],
    esperadas: ["12: si el corte tiene conteo, no se aplica"],
  },
  {
    n: "CH-8",
    defecto: "el motor deja de leer el turno que recibió el sobre del corte vencido",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/correccionCaja.mjs",
    minimo: 30,
    inyecciones: [{ de: "      if (s?.turnoDestinoId) protegidos.add(s.turnoDestinoId);", a: "" }],
    esperadas: ["12: ensayo sin errores"],
  },
  // ── CAJA +/− CONTRA EL CORTE Y EL CIERRE (#133) ─────────────────────────
  //
  // Cada una saca UNA defensa de `caja-movimientos/crear` y la carrera forzada
  // tiene que mostrar el movimiento entrando después del corte o del cierre.
  // Insertar con el cliente de afuera no va acá: se traba contra el lock de su
  // propia transacción hasta el timeout, y lo ataja el candado de texto
  // lib/caja/cajaMovimientoAtomico.test.mjs.
  {
    n: "CM-1",
    defecto: "Caja +/− vuelve a escribir sin tomar el turno",
    archivo: "app/api/pos-ventas/caja-movimientos/crear/route.js",
    suite: "scripts/pruebas-db/cajaMovimientoAtomico.mjs",
    minimo: 60,
    inyecciones: [{ de: "      await bloquearTurno(tx, turnoId);\n", a: "" }],
    esperadas: [
      "Caja +/− se rechaza: turno en preparación de cierre",
      "no existe ningún CajaMovimiento",
      "Caja +/− se rechaza: turno cerrado",
    ],
  },
  {
    n: "CM-2",
    defecto: "Caja +/− vuelve a validar el turno solo afuera de la transacción",
    archivo: "app/api/pos-ventas/caja-movimientos/crear/route.js",
    suite: "scripts/pruebas-db/cajaMovimientoAtomico.mjs",
    minimo: 60,
    inyecciones: [{ de: "      if (rechazoVigente) return { rechazo: rechazoVigente };", a: "      if (false) return { rechazo: rechazoVigente };" }],
    esperadas: [
      "Caja +/− se rechaza: turno en preparación de cierre",
      "Caja +/− se rechaza: turno cerrado",
      "A 200, corte 200, B 409",
    ],
  },
  {
    n: "CM-3",
    defecto: "Caja +/− vuelve a admitir un movimiento después del corte",
    // La regla se mudó de la ruta a `lib/caja/turnoParaMover.js` el
    // 2026-10-15, cuando "Pagar" del POS la necesitó también.
    archivo: "lib/caja/turnoParaMover.js",
    suite: "scripts/pruebas-db/cajaMovimientoAtomico.mjs",
    minimo: 60,
    inyecciones: [{ de: "  if (turno.cierreEnPreparacionEn !== null) {", a: "  if (false) {" }],
    esperadas: ["Caja +/− se rechaza: turno en preparación de cierre", "existe A y no existe B, sin duplicados"],
  },
  {
    n: "CM-4",
    defecto: "Caja +/− vuelve a admitir un movimiento después del cierre",
    archivo: "lib/caja/turnoParaMover.js",
    suite: "scripts/pruebas-db/cajaMovimientoAtomico.mjs",
    minimo: 60,
    inyecciones: [{ de: "  if (turno.cierre !== null) {", a: "  if (false) {" }],
    esperadas: ["Caja +/− se rechaza: turno cerrado", "no existe ningún CajaMovimiento manual"],
  },
  // ── EL CONSUMO DEL PERSONAL ─────────────────────────────────────────────
  //
  // Las dos mitades de la regla que no se ven en la pantalla del POS: que no
  // es una venta, y que el gasto vale lo que costó y no lo que se vende.
  {
    n: "CP-1",
    defecto: "el consumo del personal vuelve a crear una Venta",
    archivo: "lib/pos-ventas/consumoPersonalServer.js",
    suite: "scripts/pruebas-db/consumoPersonal.mjs",
    // La suite tiene 32 afirmaciones; con el defecto, las de la sección 2 caen.
    minimo: 25,
    inyecciones: [
      {
        de: "    await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.CONSUMO_PERSONAL",
        a:
          "    await tx.venta.create({ data: { localId, vendedorId: session.id, turnoId, numero: 900000 + consumo.id, subtotal: 0, total: 0, formaPago: \"CONSUMO\" } });\n" +
          "    await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.CONSUMO_PERSONAL",
      },
    ],
    esperadas: ["no hay Venta nueva"],
  },
  {
    n: "CP-2",
    defecto: "el gasto del consumo sale al precio de venta y no al costo",
    archivo: "lib/pos-ventas/consumoPersonalServer.js",
    suite: "scripts/pruebas-db/consumoPersonal.mjs",
    minimo: 25,
    inyecciones: [{ de: "        total: totalCosto,", a: "        total: totalPrecio," }],
    esperadas: ["gasto por el COSTO, no por el precio"],
  },
  // ── EMPLEADOS Y LA CARGA A MANO ────────────────────────────────────────
  //
  // El relleno de la migración se corre otra vez sobre su base aislada: sin
  // la condición que lo hace idempotente, la segunda vuelta duplica. Y una
  // compra pagada desde la caja que no cuenta lo pagado al recibirla, descuenta
  // la caja dos veces.
  {
    n: "EM-1",
    defecto: "el relleno de Empleados deja de ser idempotente",
    archivo: "prisma/migrations/20261015154425_empleados/migration.sql",
    suite: "scripts/pruebas-db/empleados.mjs",
    minimo: 15,
    inyecciones: [
      {
        de: '\nWHERE NOT EXISTS (SELECT 1 FROM "Empleado" e WHERE e."operadorId" = o."id");',
        a: ";",
      },
    ],
    esperadas: ["el relleno corrido dos veces más no duplica nada"],
  },
  {
    n: "EM-2",
    defecto: "cargar una compra pagada desde la caja vuelve a descontar la caja",
    // Está frenado en tres capas: la ruta cuenta lo pagado, la cuenta previa
    // se niega a quedar pagada de más, y el pago no supera el saldo. Se rompen
    // la primera y la última —la del medio no frena un total igual a lo
    // pagado—, que es cuando la caja sale dos veces.
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    inyecciones: [{ de: "    const yaPagadoCentavos = cuentaPrevia\n", a: "    const yaPagadoCentavos = false\n" }],
    masArchivos: [
      {
        archivo: "lib/finanzas/pagosProveedoresServer.js",
        inyecciones: [
          {
            de: "  const importe = validarMontoDePago({ monto: args.monto, saldo });\n  if (importe.error) throw new ErrorPagoProveedor(importe.error);",
            a: "  const importe = validarMontoDePago({ monto: args.monto, saldo: Number(cuenta.total) });\n  if (importe.error) throw new ErrorPagoProveedor(importe.error);",
          },
        ],
      },
    ],
    suite: "scripts/pruebas-db/empleados.mjs",
    minimo: 15,
    esperadas: ["la caja NO se descuenta otra vez"],
  },
  // ── LA LECTURA DE TESORERÍA ──────────────────────────────────────────────
  //
  // Cada una saca UNA defensa de la lectura y la prueba de base, que arma las
  // filas con las rutas reales, tiene que verla.
  {
    n: "TE-1",
    defecto: "Tesorería vuelve a restar el pago hecho desde la caja",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/tesoreriaLectura.mjs",
    minimo: 40,
    inyecciones: [{
      de: "const baseConocidaCentavos = entregaCentavos + t.digital - egresosExterioresCentavos;",
      a: "const baseConocidaCentavos = entregaCentavos + t.digital - egresosExterioresCentavos - pagosDesdeCajaCentavos;",
    }],
    esperadas: ["la base sube exactamente $130.000 (no $110.000)"],
  },
  {
    n: "TE-2",
    defecto: "el movimiento de un pago vuelve a contarse como manual",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/tesoreriaLectura.mjs",
    minimo: 40,
    inyecciones: [{ de: "    } else if (esPagoClase(m) || ", a: "    } else if (" }],
    esperadas: ["su movimiento no es manual ni entrega"],
  },
  {
    n: "TE-3",
    defecto: "la lectura deja de clasificar por vínculo y pierde las entregas",
    archivo: "lib/tesoreria/lecturaTesoreriaServer.js",
    suite: "scripts/pruebas-db/tesoreriaLectura.mjs",
    minimo: 30,
    // Desde la PR 4 los vínculos se leen junto con las verificaciones y llegan
    // en `vinculos`: el defecto es el mismo, clasificar sin ellos.
    inyecciones: [{ de: "clasificarMovimientos(movimientos, vinculos);", a: "clasificarMovimientos(movimientos, {});" }],
    esperadas: ["efectivo entregado consolidado $110.000", "caja 1: una RECAUDACION y un CIERRE, cada uno una vez"],
  },
  {
    n: "TE-4",
    defecto: "un cierre sin conteo vuelve a leerse como $0 entregado",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/tesoreriaLectura.mjs",
    minimo: 40,
    inyecciones: [{ de: "c.sinImporteDeclarado && c.entregas.length === 0 ? null :", a: "false ? null :" }],
    esperadas: ["sin importe declarado: null, no 0"],
  },
  {
    n: "TE-5",
    defecto: "un pago en efectivo desde la caja vuelve a tomarse como egreso exterior",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/tesoreriaLectura.mjs",
    minimo: 40,
    inyecciones: [{ de: "    if (p.cajaMovimientoId != null && p.turnoId != null) {", a: "    if (false) {" }],
    esperadas: ["el pago no es egreso exterior", "el pago figura desde la caja, una vez"],
  },
  // ── LA PUERTA DE TESORERÍA: GET /api/finanzas/tesoreria ─────────────────
  {
    n: "TA-1",
    defecto: "la API de Tesorería vuelve a abrirse con finanzas.ver",
    archivo: "app/api/finanzas/tesoreria/route.js",
    suite: "scripts/pruebas-db/tesoreriaApi.mjs",
    // El montaje solo ya son ~33 afirmaciones (cajas, ventas, cierres): con eso
    // se sabe que la suite corrió aunque la sección D se corte por el defecto.
    minimo: 30,
    inyecciones: [{ de: "checkPerm(session, PERMISO_VER_TESORERIA)", a: "checkPerm(session, \"finanzas.ver\")" }],
    esperadas: ["con finanzas.ver y sin tesoreria.ver: 403"],
  },
  {
    n: "TA-2",
    defecto: "la API de Tesorería deja de mirar el local pedido",
    archivo: "app/api/finanzas/tesoreria/route.js",
    suite: "scripts/pruebas-db/tesoreriaApi.mjs",
    // El montaje solo ya son ~33 afirmaciones (cajas, ventas, cierres): con eso
    // se sabe que la suite corrió aunque la sección D se corte por el defecto.
    minimo: 30,
    inyecciones: [{ de: "      esDeposito,\n      localDeLaSesion: vista.localId,", a: "      esDeposito: true,\n      localDeLaSesion: vista.localId," }],
    esperadas: ["A pidiendo B por destino: 403", "B pidiendo A por destino: 403"],
  },
  // ── LA VERIFICACIÓN DE EFECTIVO: LAS DEFENSAS ESTÁN EN LA MIGRACIÓN ─────
  //
  // Se rompe el TEXTO de la migración y se corre la suite contra una base
  // propia donde se aplicó así (ver `baseDelCaso`). El montaje solo —cajas,
  // ventas, retiros y cierres por las rutas— ya son ~40 afirmaciones.
  {
    n: "TV-1",
    defecto: "una entrega puede quedar en dos verificaciones vigentes",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    inyecciones: [{
      de: "CREATE UNIQUE INDEX \"VerificacionEfectivoEntrega_una_vigente_por_movimiento\"",
      a: "CREATE INDEX \"VerificacionEfectivoEntrega_una_vigente_por_movimiento\"",
    }],
    esperadas: [
      "otra verificación vigente sobre la misma entrega: rechazada",
      "la segunda queda esperando en el índice, no adivina",
      "la segunda se rechaza al ver confirmada la primera",
    ],
  },
  {
    n: "TV-2",
    defecto: "la foto de una entrega verificada se puede editar",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    inyecciones: [{
      de: "CREATE TRIGGER \"VerificacionEfectivoEntrega_inmutable\" BEFORE UPDATE ON \"VerificacionEfectivoEntrega\"\n  FOR EACH ROW EXECUTE FUNCTION \"verificacion_entrega_inmutable\"();",
      a: "",
    }],
    esperadas: ["editar la foto de una entrega: rechazado"],
  },
  {
    n: "TV-3",
    defecto: "la foto deja de compararse con el importe real del movimiento",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    inyecciones: [{ de: "  IF NEW.\"montoDeclaradoSnapshot\" <> mov.\"monto\"\n     OR ", a: "  IF " }],
    esperadas: ["foto con monto falso: rechazada", "verificar de nuevo con la foto vieja: rechazado"],
  },
  {
    n: "TV-4",
    defecto: "el declarado puede no ser la suma de las entregas",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    inyecciones: [{ de: "  IF suma <> declarado THEN", a: "  IF false THEN" }],
    esperadas: ["declarado distinto de la suma: rechazado al confirmar"],
  },
  {
    n: "TV-5",
    defecto: "una verificación mezcla entregas de dos locales",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    // Las DOS mitades: el trigger compara la foto con el local real del turno y
    // la FK compuesta ata la foto al local del padre. Cualquiera de las dos
    // frena uno de los dos caminos; para que el defecto vuelva hay que sacar ambas.
    inyecciones: [
      { de: "     OR NEW.\"localIdSnapshot\" <> tur.\"localId\"\n", a: "" },
      {
        de: "ALTER TABLE \"VerificacionEfectivoEntrega\" ADD CONSTRAINT \"VerificacionEfectivoEntrega_verificacionEfectivoId_localId_fkey\" FOREIGN KEY (\"verificacionEfectivoId\", \"localIdSnapshot\") REFERENCES \"VerificacionEfectivo\"(\"id\", \"localId\") ON DELETE RESTRICT ON UPDATE RESTRICT;",
        a: "",
      },
    ],
    esperadas: [
      "una entrega del local B en una verificación del A: rechazada",
      "la foto con el local real B bajo un padre del A: rechazada",
    ],
  },
  {
    n: "TV-6",
    defecto: "la clave de idempotencia deja de ser única en el local",
    archivo: VERIFICACION_EFECTIVO,
    migracion: MIGRACION_VERIFICACION_EFECTIVO,
    suite: "scripts/pruebas-db/verificacionEfectivo.mjs",
    minimo: 40,
    inyecciones: [{
      de: "CREATE UNIQUE INDEX \"VerificacionEfectivo_localId_idempotencyKey_key\"",
      a: "CREATE INDEX \"VerificacionEfectivo_localId_idempotencyKey_key\"",
    }],
    esperadas: ["misma clave en el mismo local: rechazada"],
  },
  // ── VERIFICAR Y ANULAR: LAS REGLAS DE LAS ACCIONES (PR #137) ────────────
  //
  // Rompen el código de las acciones, la lectura y la corrección, y corren
  // verificacionEfectivoAcciones.mjs, que va siempre por las rutas. El montaje
  // solo —cajas, ventas, cierres, incidentes— ya pasa las 40 afirmaciones.
  {
    n: "VA-1",
    defecto: "verificar deja de tomar el turno y se cruza con la corrección",
    archivo: "lib/tesoreria/verificacionEfectivoServer.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "  for (const turnoId of turnoIds) await bloquearTurno(tx, turnoId);\n\n  // La clave", a: "\n  // La clave" }],
    esperadas: ["las dos quedaron esperando el turno", "[31] orden 2: la corrección se aplica"],
  },
  {
    n: "VA-2",
    defecto: "la corrección histórica vuelve a reescribir una entrega verificada",
    archivo: "lib/caja/correcciones/motor.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "      if (verificadas.length) {", a: "      if (false) {" }],
    esperadas: [
      "[28] el ensayo se rechaza con ENTREGA_VERIFICADA_EN_TESORERIA",
      "[30] Admin por la ruta de aplicar: 409 ENTREGA_VERIFICADA_EN_TESORERIA",
      "[31] orden 1: la corrección se rechaza por Tesorería",
    ],
  },
  {
    n: "VA-3",
    defecto: "la misma clave con otro contenido devuelve la verificación de antes",
    archivo: "lib/tesoreria/verificacionEfectivoServer.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (!mismoContenido(contenidoGuardado(previa), pedido)) {", a: "  if (false) {" }],
    esperadas: ["[18] misma clave, otro importe: 409"],
  },
  {
    n: "VA-4",
    defecto: "un local verifica entregas de otro",
    archivo: "lib/tesoreria/verificacionEfectivoServer.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (filas.some((f) => !visibles.includes(f.turno.localId))) {", a: "  if (false) {" }],
    esperadas: ["[5] A no verifica una entrega de B: 403"],
  },
  {
    n: "VA-5",
    defecto: "el cliente vuelve a poder mandar el declarado",
    archivo: "lib/tesoreria/verificacionEfectivo.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (ajenos.length) {", a: "  if (false) {" }],
    esperadas: ["[13] mandar importeDeclarado: 400"],
  },
  {
    n: "VA-6",
    defecto: "la lectura deja de avisar una verificación desactualizada",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "    if (!motivos.length) continue;", a: "    continue;" }],
    esperadas: ["[35] VERIFICACION_DESACTUALIZADA, con la verificación y el motivo"],
  },
  {
    n: "VA-7",
    defecto: "verificar vuelve a abrirse con tesoreria.ver",
    archivo: "app/api/finanzas/tesoreria/verificaciones/route.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "checkPerm(session, PERMISO_VERIFICAR_EFECTIVO)", a: "checkPerm(session, \"tesoreria.ver\")" }],
    esperadas: ["[2] tesoreria.ver solo no verifica: 403"],
  },
  {
    n: "VA-8",
    defecto: "anular dos veces deja de ser seguro",
    archivo: "lib/tesoreria/verificacionEfectivoServer.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (actual.estado === ESTADO_VERIFICACION.ANULADA) {", a: "  if (false) {" }],
    esperadas: ["[24] anular otra vez: 200, ya estaba, sin pisar el motivo", "[26] las dos contestan 200"],
  },
  // ── EL TURNO OPERATIVO ───────────────────────────────────────────────────
  //
  // Rompen una defensa a la vez —en el código o en el texto de la migración— y
  // corren turnoOperativo.mjs, que abre las cajas por las rutas. El montaje
  // solo —catálogo, aperturas, ventas y cierres— ya pasa las 30 afirmaciones.
  {
    n: "TO-1",
    defecto: "abrir caja deja de exigir un turno de este local y activo",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 5,
    inyecciones: [{ de: "  if (!valido.valido) return { ok: false, status: valido.status", a: "  if (false) return { ok: false, status: valido.status" }],
    esperadas: ["con un turno de otro local: 400 y su código", "con un turno inactivo: 400 y su código"],
  },
  {
    n: "TO-2",
    defecto: "Tesorería vuelve a agrupar por el día y no por el turno de la caja",
    archivo: "lib/tesoreria/turnoComercial.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (caja.turnoOperativoId != null && fecha) {", a: "  if (false) {" }],
    esperadas: ["Mañana y Tarde del mismo día: grupos distintos", "y se llama por el turno, con su criterio"],
  },
  {
    n: "TO-3",
    defecto: "una verificación vuelve a poder mezclar turnos o fechas",
    archivo: "lib/tesoreria/verificacionEfectivoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (claves.length > 1) {\n    const turnos", a: "  if (false) {\n    const turnos" }],
    esperadas: ["Mañana + Tarde: 400 TURNOS_OPERATIVOS_MEZCLADOS", "Mañana de hoy + Mañana de ayer: 400 FECHAS_OPERATIVAS_MEZCLADAS"],
  },
  {
    n: "TO-4",
    // Desde 20261005100000 el turno de una caja ABIERTA se corrige de un
    // turno a otro. Lo que sigue prohibido es todo lo demás, y sin el trigger
    // pasa todo: el backfill, perder el turno y cambiar el de una caja cerrada.
    defecto: "el turno y la fecha de una caja se pueden cambiar sin ninguna condición",
    archivo: TURNO_OPERATIVO,
    migracion: MIGRACION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 5,
    inyecciones: [{
      de: "CREATE TRIGGER \"Turno_turno_operativo_inmutable\" BEFORE UPDATE OF \"turnoOperativoId\", \"fechaOperativa\" ON \"Turno\"\n  FOR EACH ROW EXECUTE FUNCTION \"turno_operativo_de_caja_inmutable\"();",
      a: "",
    }],
    esperadas: [
      "[TO-4] una caja vieja no recibe turno después: no hay backfill posible",
      "[TO-4] una caja cerrada no cambia su turno",
      "[TO-4] la base tampoco cambia el turno de una caja con efectivo verificado",
    ],
  },
  // ── LA CORRECCIÓN DEL TURNO DE UNA CAJA ABIERTA ─────────────────────────
  {
    n: "TO-4b",
    defecto: "la base deja corregir el turno de una caja cerrada, en cierre o anulada",
    archivo: CORRECCION_TURNO_OPERATIVO,
    migracion: MIGRACION_CORRECCION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    // La condición entera, el antes y el después: la primera versión apagaba
    // solo el antes y el después la seguía frenando —con la caja ya cerrada,
    // NEW trae el mismo `cierre`—, así que la contraprueba no probaba nada.
    inyecciones: [{
      de: "  IF OLD.\"cierre\" IS NOT NULL OR OLD.\"cierreEnPreparacionEn\" IS NOT NULL OR OLD.\"anuladoEn\" IS NOT NULL\n     OR NEW.\"cierre\" IS NOT NULL OR NEW.\"cierreEnPreparacionEn\" IS NOT NULL OR NEW.\"anuladoEn\" IS NOT NULL THEN",
      a: "  IF false THEN",
    }],
    esperadas: ["[TO-4] una caja cerrada no cambia su turno", "[TO-4] una caja anulada no cambia su turno"],
  },
  {
    n: "TO-4c",
    defecto: "la base deja corregir el turno de una caja con efectivo en una verificación vigente",
    archivo: CORRECCION_TURNO_OPERATIVO,
    migracion: MIGRACION_CORRECCION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "     WHERE m.\"turnoId\" = OLD.\"id\" AND e.\"vigente\"", a: "     WHERE false" }],
    esperadas: ["[TO-4] la base tampoco cambia el turno de una caja con efectivo verificado"],
  },
  {
    n: "TO-4d",
    defecto: "la base deja asignarle turno a una caja que se abrió sin turno",
    archivo: CORRECCION_TURNO_OPERATIVO,
    migracion: MIGRACION_CORRECCION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  IF OLD.\"turnoOperativoId\" IS NULL OR OLD.\"fechaOperativa\" IS NULL\n     OR NEW", a: "  IF false\n     AND NEW" }],
    esperadas: ["[TO-4] una caja vieja no recibe turno después: no hay backfill posible"],
  },
  {
    n: "TO-CC1",
    defecto: "las opciones de la corrección se calculan con la hora de ahora y no con la apertura de la caja",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [
      { de: "localId: caja.localId, ahora: caja.apertura });", a: "localId: caja.localId, ahora: new Date() });" },
      { de: "    ahora: caja.apertura,\n  });", a: "    ahora: new Date(),\n  });" },
    ],
    esperadas: [
      "[TO-CC1] las opciones son las de la APERTURA de la caja: domingo 23:30",
      "[TO-CC1] y las de otra caja, abierta el lunes 22:00, son otras: la hora de ahora no las cambia",
    ],
  },
  {
    n: "TO-CC2",
    defecto: "la corrección acepta cualquier turno activo del local",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "  if (!ocurrencia.valido) return { ok: false, status: ocurrencia.status, codigo: ocurrencia.codigo, error: ocurrencia.error };",
      a: "  if (false) return null;",
    }],
    esperadas: ["[TO-CC3] un turno activo que en la apertura no era posible: 409 y su código"],
  },
  {
    n: "TO-CC3",
    defecto: "la corrección guarda la fecha operativa que manda el cliente",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "  await tx.turno.update({ where: { id: caja.id }, data: elegido.datos, select: { id: true } });",
      a: "  await tx.turno.update({ where: { id: caja.id }, data: { ...elegido.datos, ...(body?.fechaOperativa ? { fechaOperativa: new Date(body.fechaOperativa) } : {}) }, select: { id: true } });",
    }],
    esperadas: ["[TO-CC2] la fecha que mandó el cliente se ignora: la base tiene la del servidor"],
  },
  {
    n: "TO-CC4",
    defecto: "la corrección no mira si la caja sigue abierta",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (estadoDelTurno(caja) !== ESTADO_TURNO.ABIERTO) {", a: "  if (false) {" }],
    esperadas: ["[TO-CC8] una caja cerrada: 409 y su código, sin cambios", "[TO-CC8] una caja anulada: 409 y su código, sin cambios"],
  },
  {
    n: "TO-5",
    defecto: "la base acepta una entrega de otro turno en una verificación",
    archivo: TURNO_OPERATIVO,
    migracion: MIGRACION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "CREATE TRIGGER \"VerificacionEfectivoEntrega_turno_operativo\" BEFORE INSERT ON \"VerificacionEfectivoEntrega\"\n  FOR EACH ROW EXECUTE FUNCTION \"verificacion_entrega_del_turno_operativo\"();",
      a: "",
    }],
    esperadas: ["la base no acepta una entrega de Tarde en una verificación de Mañana"],
  },
  // ── LA VENTANA DE RECONOCIMIENTO DEL TURNO ──────────────────────────────
  {
    n: "TO-H3",
    defecto: "con dos coincidencias la apertura elige la primera en vez de preguntar",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (candidatosIds.length === 1) return {", a: "  if (candidatosIds.length >= 1) return {" }],
    esperadas: ["[TO-H3] dos coincidencias: pregunta y no propone ninguno"],
  },
  {
    n: "TO-H8",
    defecto: "una ventana que cruza la medianoche deja la jornada en el día en que empieza",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  return v.inicio > v.fin ? sumarDias(dia, 1) : dia;", a: "  return dia;" }],
    esperadas: ["[TO-C1] domingo 23:30 + turno 23→01: jornada del LUNES", "[TO-C4] lunes 22:00: el siguiente del ciclo es el que cruza, del MARTES"],
  },
  {
    n: "TO-H10",
    defecto: "la apertura guarda el día de hoy sin validar el turno final contra el ciclo",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "  const ocurrencia = ocurrenciaDeApertura(activos, turno.id, momentoArgentina(ahora));",
      a: "  const ocurrencia = { valido: true, fechaOperativa: momentoArgentina(ahora).fecha };",
    }],
    esperadas: ["[TO-C4] lunes 22:00: el siguiente del ciclo es el que cruza, del MARTES", "[TO-C5][TO-C8] lunes 22:00: el de la mañana, ya pasado y a dos pasos, se rechaza"],
  },
  // ── EL CICLO DE TURNOS ──────────────────────────────────────────────────
  {
    n: "TO-C5",
    defecto: "la apertura deja saltar a un turno lejano del ciclo",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "    if (d.inicio === masReciente || d.enVentana) {", a: "    if (true) {" }],
    esperadas: [
      "[TO-C5][TO-C8] lunes 22:00: el de la mañana, ya pasado y a dos pasos, se rechaza",
      "[TO-C9] la pantalla recibe el actual y el próximo, y no el pasado",
      "[TO-C8] abrir por la ruta con el turno pasado: 409, aunque esté activo y sea del local",
    ],
  },
  {
    n: "TO-C11",
    defecto: "vuelve la fecha por el extremo horario más cercano para un turno fuera del ciclo",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    // Las dos mitades del defecto viejo: el turno fuera del ciclo se acepta, y
    // su fecha sale de qué extremo de la ventana está más cerca.
    inyecciones: [
      {
        de: "const enElDia = (x) => ((x % MINUTOS_DEL_DIA) + MINUTOS_DEL_DIA) % MINUTOS_DEL_DIA;",
        a: "const enElDia = (x) => ((x % MINUTOS_DEL_DIA) + MINUTOS_DEL_DIA) % MINUTOS_DEL_DIA;\nconst cercano = (ts, id, { fecha, minuto }) => { const t = (ts || []).find((x) => x.id === id); const v = t && ventanaDe(t); if (!v) return null; const mitad = (v.fin + v.inicio) / 2; return { id, nombre: t.nombre, fechaOperativa: v.inicio > v.fin && minuto >= mitad ? sumarDias(fecha, 1) : fecha }; };",
      },
      {
        de: "  const opcion = ciclo.opciones.find((o) => o.id === turnoId);",
        a: "  const opcion = ciclo.opciones.find((o) => o.id === turnoId) ?? cercano(turnos, turnoId, momento);",
      },
    ],
    esperadas: [
      "[TO-C5][TO-C8] lunes 22:00: el de la mañana, ya pasado y a dos pasos, se rechaza",
      "[TO-C8] abrir por la ruta con el turno pasado: 409, aunque esté activo y sea del local",
    ],
  },
  {
    n: "TO-C13",
    defecto: "el ciclo ignora el orden configurado y sigue el horario",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "    .sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0) || a.id - b.id);",
      a: "    .sort((a, b) => (minutosDeHora(a.horaInicioReconocimiento) ?? 0) - (minutosDeHora(b.horaInicioReconocimiento) ?? 0) || a.id - b.id);",
    }],
    esperadas: ["[TO-C13] con otro orden, a las 22:00 el siguiente es el de la mañana del martes"],
  },
  // ── LA TRANSICIÓN POR LOCAL ─────────────────────────────────────────────
  {
    n: "TO-T4",
    defecto: "un local que ya usa turnos vuelve a abrir cajas sin turno",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{
      de: "    if (legado) return { ok: true, datos: SIN_TURNO, turno: null, legado: true };",
      a: "    return { ok: true, datos: SIN_TURNO, turno: null, legado: true };",
    }],
    esperadas: ["[TO-T4][TO-T8] una apertura sin turno ya no abre: 400 y su código", "[TO-T4] y no se escribió ninguna caja sin turno"],
  },
  {
    n: "TO-T9",
    defecto: "desactivar todos los turnos devuelve el local al modo legado",
    archivo: "lib/caja/turnoOperativoServer.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  return { activos, legado: filas === 0 };", a: "  return { activos, legado: activos.length === 0 };" }],
    esperadas: ["[TO-T9] sin turnos activos el local NO vuelve al legado: se dice qué falta", "[TO-T9] y una apertura sin turno no abre: 409"],
  },
  // ── UN TURNO ACTIVO TIENE HORARIO ───────────────────────────────────────
  {
    n: "TO-HR1",
    defecto: "la regla deja guardar un turno activo sin horario",
    archivo: "lib/caja/turnoOperativo.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (horaInicioReconocimiento != null && horaFinReconocimiento != null) return null;", a: "  return null;" }],
    esperadas: ["[TO-HR1] dar de alta sin horario: 400 y su código"],
  },
  {
    n: "TO-HR2",
    defecto: "la edición mira el activo que había y deja activar un turno sin horario",
    archivo: "app/api/config/turnos-operativos/[id]/route.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "rechazoPorFaltaDeHorario({ ...actual, ...data });", a: "rechazoPorFaltaDeHorario({ ...actual, ...data, activo: actual.activo });" }],
    esperadas: ["[TO-HR2] activarlo sin horario: 400 y su código"],
  },
  {
    n: "TO-HR3",
    defecto: "la edición mira el horario que había y deja sacárselo a un turno activo",
    archivo: "app/api/config/turnos-operativos/[id]/route.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "rechazoPorFaltaDeHorario({ ...actual, ...data });", a: "rechazoPorFaltaDeHorario({ ...data, ...actual });" }],
    esperadas: ["[TO-HR3] sacarle el horario a un turno activo: 400 y su código"],
  },
  {
    n: "TO-HR5",
    defecto: "la base guarda un turno activo sin horario",
    archivo: TURNO_OPERATIVO,
    migracion: MIGRACION_TURNO_OPERATIVO,
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "CHECK (\n      NOT \"activo\" OR (", a: "CHECK (\n      true OR (" }],
    esperadas: ["[TO-HR5] la base no guarda un turno activo sin horario", "[TO-HR5] ni le saca el horario a uno activo"],
  },
  {
    n: "TO-HR7",
    defecto: "el primer turno de un local se crea sin horario y lo saca del legado",
    archivo: "app/api/config/turnos-operativos/route.js",
    suite: "scripts/pruebas-db/turnoOperativo.mjs",
    minimo: 30,
    inyecciones: [{ de: "  const sinHorario = rechazoPorFaltaDeHorario({ activo: true, ...rango.rango });", a: "  const sinHorario = null;" }],
    esperadas: ["[TO-HR7] un primer turno sin horario no se crea: 400 y su código"],
  },
  // ── EL CONTRATO DE LA PANTALLA MÓVIL (PR #138) ───────────────────────────
  //
  // Lo que la pantalla no puede comprobar sola: que un período mal pedido no se
  // convierta en otro, que el botón que se ofrece sea el que el servidor
  // acepta, que los nombres salgan de la base y que un acto que cruza no se
  // reparta.
  {
    n: "TC-1",
    defecto: "un rango «Otro» mal armado cae en silencio a otro período",
    archivo: "app/api/finanzas/tesoreria/route.js",
    suite: "scripts/pruebas-db/tesoreriaApi.mjs",
    minimo: 30,
    // El rango se lee hoy de una vez con `leerPeriodoDelPedido`; el defecto es
    // que la ruta siga de largo con lo que haya cuando la lectura dio error.
    inyecciones: [{
      de: "if (periodo.error) return NextResponse.json({ ok: false, error: periodo.error }, { status: 400 });",
      a: "// (contraprueba: el error de la lectura se ignora)",
    }],
    esperadas: ["desde inválido: 400 con mensaje, sin lectura", "desde después de hasta: 400 con mensaje, sin lectura"],
  },
  {
    n: "TC-2",
    defecto: "un gasto sin beneficiario se nombra con otro dato",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/tesoreriaApi.mjs",
    minimo: 30,
    inyecciones: [{ de: "beneficiario: p.gasto?.beneficiario ?? null,", a: "beneficiario: p.gasto?.beneficiario ?? p.gasto?.concepto ?? null," }],
    esperadas: ["egreso exterior de un gasto: concepto y categoría reales, sin beneficiario cargado → null"],
  },
  {
    n: "TC-3",
    defecto: "la pantalla ofrece verificar sin el permiso de verificar",
    archivo: "app/api/finanzas/tesoreria/route.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "puedeVerificarEfectivo: checkPerm(session, PERMISO_VERIFICAR_EFECTIVO).ok,", a: "puedeVerificarEfectivo: true," }],
    esperadas: ["solo ver: no ofrece ni verificar ni anular", "ver + anular"],
  },
  {
    n: "TC-4",
    defecto: "sin operador, el verificador se completa con la cuenta",
    archivo: "lib/tesoreria/verificacionEfectivoLectura.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{
      de: "verificadaPorOperador: v.verificadaPorOperadorId == null ? null : { id: v.verificadaPorOperadorId, nombre: null },",
      a: "verificadaPorOperador: persona(v.verificadaPor),",
    }],
    esperadas: ["sin PIN, el operador es null y no se completa con la cuenta"],
  },
  {
    n: "TC-5",
    defecto: "un acto que cruza el período se da por completo",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/verificacionEfectivoAcciones.mjs",
    minimo: 40,
    inyecciones: [{ de: "actosQueCruzanIds: actosDe.filter((a) => !a.completo).map((a) => a.id),", a: "actosQueCruzanIds: []," }],
    esperadas: ["y se nombra entre los que cruzan", "en el día anterior también cruza"],
  },
  // ── AVISO DE PAGO PARCIAL AL PROVEEDOR (2026-10-15) ─────────────────────
  {
    n: "PP-1",
    defecto: "se recibe con deuda sin confirmarla",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/compraConSaldo.mjs",
    minimo: 20,
    inyecciones: [{ de: "if (saldo.pideConfirmacion && !confirmaElSaldo(", a: "if (false && !confirmaElSaldo(" }],
    esperadas: ["409 con el código del aviso", "nada escrito: el pedido sigue por cargar", "ni la fila, ni la campanita"],
  },
  {
    n: "PP-2",
    defecto: "la deuda confirmada no deja registro de quién ni campanita",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/compraConSaldo.mjs",
    minimo: 20,
    inyecciones: [{ de: "if (saldo.pideConfirmacion) {\n        compraConSaldo = await", a: "if (false) {\n        compraConSaldo = await" }],
    esperadas: ["UNA fila de la deuda confirmada", "UNA campanita", "'Pago parcial' en el detalle y en la lista"],
  },
  {
    n: "PP-3",
    defecto: "'Pago parcial' no se apaga con el saldo en cero",
    archivo: "lib/compras-proveedor/saldoAlRecibir.js",
    suite: "scripts/pruebas-db/compraConSaldo.mjs",
    minimo: 20,
    inyecciones: [{ de: "return aCentavos(cuenta.saldo) > 0;", a: "return true;" }],
    esperadas: ["ya no es 'Pago parcial'"],
  },
  {
    n: "PP-4",
    defecto: "Azul Chat ve las compras con saldo de otro local",
    archivo: "lib/integraciones/azul-chat/comprasSaldoEventos.js",
    suite: "scripts/pruebas-db/compraConSaldo.mjs",
    minimo: 20,
    inyecciones: [{ de: "const where = { localId, confirmadoEn: { lte: hasta } };", a: "const where = { confirmadoEn: { lte: hasta } };" }],
    esperadas: ["otro local no lo ve"],
  },
  // ── OPERADORES Y EMPLEADOS POR LOCAL (2026-10-15) ───────────────────────
  {
    n: "OL-1",
    defecto: "el backend acepta un empleado de otro local en Sueldo y en Consumo",
    archivo: "lib/empleados/empleadosServer.js",
    suite: "scripts/pruebas-db/operadoresPorLocal.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (!esDelLocal(e, localId)) return { empleado: null, deOtroLocal: true };", a: "" }],
    // El sueldo es 400 desde el 2026-10-19 (la regla única de `crearGasto`).
    esperadas: ["Sueldo de un empleado de otro local: 400", "ni como adelanto", "Consumo de un empleado de otro local: 403"],
  },
  {
    n: "OL-2",
    defecto: "el relleno no frena a quien tiene dos locales",
    archivo: "prisma/migrations/20261015232632_operadores_y_empleados_por_local/migration.sql",
    suite: "scripts/pruebas-db/operadoresPorLocal.mjs",
    minimo: 40,
    inyecciones: [{ de: "IF operadores IS NOT NULL OR empleados IS NOT NULL THEN", a: "IF false THEN" }],
    esperadas: ["con un operador en dos locales, la migración se frena", "con un empleado en dos locales, la migración se frena", "y no aplicó nada (un operador)"],
  },
  {
    n: "OL-3",
    defecto: "la lista de operadores no se filtra por el local activo",
    archivo: "app/api/operador/listar-todos/route.js",
    suite: "scripts/pruebas-db/operadoresPorLocal.mjs",
    minimo: 40,
    inyecciones: [{ de: "where: { localId: scope.localId },", a: "where: {}," }],
    esperadas: ["la lista de operadores es la del local activo", "un admin ve la del local que eligió arriba, no todas"],
  },
  {
    n: "OL-4",
    defecto: "crear operador vuelve a aceptar locales",
    archivo: "app/api/operador/crear/route.js",
    suite: "scripts/pruebas-db/operadoresPorLocal.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (pideOtroLocal(body)) {", a: "if (false) {" }],
    esperadas: ["crear operador ya no acepta locales", "ni uno solo"],
  },
  {
    n: "OL-5",
    defecto: "el login del POS deja entrar a un operador de otro local",
    archivo: "app/api/operador/login/route.js",
    suite: "scripts/pruebas-db/operadoresPorLocal.mjs",
    minimo: 40,
    inyecciones: [{ de: "where: { id: Number(operadorId) || 0, localId: scope.localId },", a: "where: { id: Number(operadorId) || 0 }," }],
    esperadas: ["y uno de otro local no entra"],
  },
  // ── GASTOS ABRE EN TODAS (2026-10-19) ───────────────────────────────────
  {
    n: "GT-1",
    defecto: "la lista de Gastos vuelve a abrir en Pendientes y esconde lo pagado desde el POS",
    archivo: "lib/finanzas/gastos.js",
    suite: "scripts/pruebas-db/pagarDesdeElPos.mjs",
    minimo: 40,
    inyecciones: [{ de: "export const FILTRO_GASTOS_POR_DEFECTO = FILTRO_CUENTAS.TODAS;", a: "export const FILTRO_GASTOS_POR_DEFECTO = FILTRO_CUENTAS.PENDIENTES;" }],
    esperadas: ["sin filtro, la lista abre en Todas", "y trae el gasto pagado desde el POS"],
  },
  {
    n: "GT-2",
    defecto: "la lista de Gastos no dice de qué caja salió el pago",
    archivo: "lib/finanzas/gastosServer.js",
    suite: "scripts/pruebas-db/pagarDesdeElPos.mjs",
    minimo: 40,
    inyecciones: [{ de: "fecha: true, medio: true, turnoId: true }, orderBy", a: "fecha: true, medio: true }, orderBy" }],
    esperadas: ["diciendo de qué caja salió"],
  },
  // ── FINANZAS → SUELDOS (2026-10-19) ─────────────────────────────────────
  {
    n: "SU-1",
    defecto: "un sueldo entra sin empleado o con uno de otro local",
    archivo: "lib/finanzas/gastosServer.js",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 3,
    inyecciones: [{ de: "const sueldo = categoria.nombre === CATEGORIA_SUELDOS", a: "const sueldo = categoria.nombre === \"NO\"" }],
    esperadas: ["Finanzas, sin empleado: 400", "POS, empleado de otro local: 400", "Gastos, un sueldo con el nombre a mano: 400"],
  },
  {
    n: "SU-2",
    defecto: "la lista de Gastos vuelve a mostrar los sueldos",
    archivo: "lib/finanzas/gastosServer.js",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 40,
    inyecciones: [{ de: "filtros: { ...filtros, sinSueldos: true } });", a: "filtros });" }],
    esperadas: ["la lista de Gastos trae el gasto común y ningún sueldo", "y su cuenta tampoco los cuenta"],
  },
  {
    n: "SU-3",
    defecto: "el Resumen financiero deja de sumar los sueldos",
    archivo: "lib/finanzas/gastosServer.js",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 40,
    inyecciones: [{ de: "fechaHasta: rango?.hasta },", a: "fechaHasta: rango?.hasta, sinSueldos: true }," }],
    esperadas: ["lo que sumó: los tres sueldos y el gasto común", "el total del Resumen es la suma de TODOS los gastos del período, sueldos incluidos"],
  },
  {
    n: "SU-4",
    defecto: "el relleno marca un 'Sueldo ·' como adelanto",
    archivo: "prisma/migrations/20261019200000_gasto_modalidad_sueldo/migration.sql",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 40,
    inyecciones: [{ de: "LIKE 'Sueldo · %' THEN 'SUELDO'", a: "LIKE 'Sueldo · %' THEN 'ADELANTO'" }],
    esperadas: ["'Sueldo ·' → SUELDO, 'Adelanto ·' → ADELANTO, el libre y el de otra categoría quedan vacíos"],
  },
  {
    n: "SU-5",
    defecto: "asignar empleado a un sueldo viejo le cambia otro dato",
    archivo: "lib/finanzas/gastosServer.js",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 40,
    inyecciones: [{ de: "data: { empleadoId: sueldo.empleadoId, modalidadSueldo: sueldo.modalidad },", a: "data: { empleadoId: sueldo.empleadoId, modalidadSueldo: sueldo.modalidad, beneficiario: sueldo.nombre }," }],
    esperadas: ["el total, el concepto, el beneficiario, los pagos y la caja quedaron EXACTAMENTE igual"],
  },
  {
    n: "SU-6",
    defecto: "un pago desde la caja se cuenta como desde Finanzas",
    // Sueldos no decide el origen de un pago: reusa `origenDelPago` de Gastos
    // (lib/finanzas/sueldos.js lo importa y lo reexporta). El destrozo va
    // donde vive la decisión; en sueldos.js ya no hay nada que romper.
    archivo: "lib/finanzas/gastos.js",
    suite: "scripts/pruebas-db/sueldos.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (turnoId) return { desdeLaCaja: true,", a: "if (false) return { desdeLaCaja: true," }],
    esperadas: ["PAGADO EN EL PERÍODO: el total, desde la caja y desde Finanzas", "el del POS dice de qué caja salió"],
  },
  // ── NO SE PAGA MÁS DE LO QUE HAY EN LA CAJA (2026-10-16) ────────────────
  {
    n: "TP-1",
    defecto: "Pagar deja sacar más efectivo del que hay en la caja",
    archivo: "lib/finanzas/salidaDelPago.js",
    suite: "scripts/pruebas-db/pagarDesdeElPos.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (args.hastaElEfectivoDelTurno === true) {", a: "if (false) {" }],
    esperadas: [
      "PROVEEDOR: un centavo más de lo que hay → 409",
      "SUELDO: un centavo más de lo que hay → 409",
      "GASTO: un centavo más de lo que hay → 409",
      "AL_DEPOSITO: un centavo más de lo que hay → 409",
      "RETIRO_DUENO: un centavo más de lo que hay → 409",
      "y no salió nada de la caja",
    ],
  },
  {
    n: "TP-2",
    defecto: "Al depósito y Retiro del dueño: el reintento saca la plata otra vez",
    archivo: "lib/caja/pagarDesdeElPosServer.js",
    suite: "scripts/pruebas-db/pagarDesdeElPos.mjs",
    minimo: 40,
    // Como estaba: ni se busca la clave ni se guarda (con la clave guardada, el
    // índice único frena el duplicado con un 500).
    inyecciones: [
      { de: "if (!SOLO_MOVIMIENTO.includes(tipo)) return null;", a: "return null;" },
      { de: "    hastaElEfectivoDelTurno: true,\n    idempotencyKey: clave,\n", a: "    hastaElEfectivoDelTurno: true,\n" },
    ],
    esperadas: [
      "AL_DEPOSITO: el reintento deja un solo movimiento",
      "AL_DEPOSITO: el esperado baja una sola vez",
      "AL_DEPOSITO: a la vez, un solo movimiento",
      "RETIRO_DUENO: el reintento deja un solo movimiento",
      "RETIRO_DUENO: el esperado baja una sola vez",
      "RETIRO_DUENO: a la vez, un solo movimiento",
    ],
  },
  {
    n: "TP-3",
    defecto: "Pagar rechaza por caja cerrada el reintento de un pago que ya entró",
    archivo: "app/api/pos-ventas/pagar/route.js",
    suite: "scripts/pruebas-db/pagarDesdeElPos.mjs",
    minimo: 40,
    inyecciones: [{ de: "turno ? await pagoYaRegistrado(prisma, intento) : null", a: "null" }],
    esperadas: [
      "AL_DEPOSITO: con la caja cerrada, el reintento contesta que ya entró",
      "RETIRO_DUENO: con la caja cerrada, el reintento contesta que ya entró",
    ],
  },
  // ── EL POS NO VENDE INACTIVOS (2026-12-08) ──────────────────────────────
  {
    n: "DG-1",
    defecto: "la venta deja de releer el producto después de bloquear su stock: una unificación cruzada se cuela",
    // Desde AUD-22 (2026-12-19) la venta toma el stock ANTES de armar sus
    // líneas, así que `construirLineasComerciales` ya lee el producto con el
    // stock tomado: sacar solo la relectura de `aplicarConsumoStock` no dejaba
    // colar nada y esta contraprueba "no probaba nada". El defecto ahora es
    // que las dos lecturas vuelvan a quedar antes del bloqueo.
    archivo: "lib/combos/ventaConsumo.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    if (!aceptarInactivos) {", a: "    if (false) {" }],
    masArchivos: [{
      archivo: "app/api/pos-ventas/crear/route.js",
      inyecciones: [{ de: "      await bloquearStockDeLosProductos(tx, { localId, productoBaseIds });", a: "" }],
    }],
    esperadas: ["la venta del duplicado NO pasó: 409 producto inactivo", "quedó una sola venta en el local (la vieja)"],
  },
  {
    n: "DG-2",
    defecto: "la venta del servidor deja de mirar si el producto está activo",
    archivo: "lib/combos/ventaConsumo.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [
      { de: "if (!pb.es_combo && !aceptarInactivos && estaInactivo(pl)) {", a: "if (false) {" },
      { de: "    if (!aceptarInactivos) {", a: "    if (false) {" },
    ],
    esperadas: ["la venta del servidor lo rechaza: 409", "…con «El producto #X está inactivo»"],
  },
  {
    n: "DG-3",
    defecto: "el buscador del POS deja de marcar el inactivo que se pide por id",
    archivo: "app/api/pos-ventas/buscar-producto/route.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "if (item && estaInactivo(pl)) item.inactivo = true;", a: "if (false) item.inactivo = true;" }],
    esperadas: ["por id (la venta en espera) viene marcado inactivo", "retomarla en la caja: 409 nombrándolo", "la ruta de la venta en espera lo rechaza: 400"],
  },
  {
    n: "DG-4",
    defecto: "la venta en espera vuelve a guardar un producto inactivo",
    archivo: "lib/pos-ventas/ventaEnEsperaServidor.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    if (producto.inactivo) return", a: "    if (false) return" }],
    esperadas: ["la ruta de la venta en espera lo rechaza: 400", "editar_venta_en_espera la rechaza nombrándolo"],
  },
  {
    n: "DG-5",
    defecto: "retomar una venta en espera carga a la caja un producto inactivo",
    archivo: "app/api/pos-ventas/en-espera/[id]/retomar/route.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    if (inactivos.length) {", a: "    if (false) {" }],
    esperadas: ["retomarla en la caja: 409 nombrándolo", "…y la venta sigue en espera"],
  },
  {
    n: "DG-6",
    defecto: "armar_carrito_pos con el productoId de un inactivo dice solo «no encontré»",
    archivo: "lib/mcp/herramientasEscritura.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "motivo: inactivo ?? p.pendiente,", a: "motivo: p.pendiente," }],
    esperadas: ["armar_carrito_pos con su productoId: dice que está inactivo"],
  },
  // ── EL DIAGNÓSTICO DEL SISTEMA (2026-12-08) ─────────────────────────────
  {
    n: "DG-7",
    defecto: "el mensaje del error se guarda sin tapar",
    archivo: "lib/diagnostico/registroDeErrores.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "const mensaje = taparTexto(mensajeCrudo).slice(0, MAX_MENSAJE);", a: "const mensaje = mensajeCrudo.slice(0, MAX_MENSAJE);" }],
    esperadas: ["el mensaje sale tapado"],
  },
  {
    n: "DG-8",
    defecto: "la huella deja de ignorar los números: el mismo error se parte en grupos",
    archivo: "lib/diagnostico/registroDeErrores.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "|${mensajeGenerico(mensaje)}`", a: "|${mensaje}`" }],
    esperadas: ["con la misma huella (otro número, el mismo error)", "un solo grupo con cantidad 2"],
  },
  {
    n: "DG-9",
    defecto: "si guardar el error falla, la herramienta revienta",
    archivo: "lib/diagnostico/registroDeErrores.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: '    consolaOriginal("[diagnostico] no se pudo registrar el error:", e?.message ?? e);\n    return null;', a: "    throw e;" }],
    esperadas: ["con el registro caído, la respuesta es la misma"],
  },
  {
    n: "DG-10",
    defecto: "los errores se conservan más de 90 días",
    archivo: "lib/diagnostico/registroDeErrores.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "export const DIAS_ERRORES = 90;", a: "export const DIAS_ERRORES = 95;" }],
    esperadas: ["el error de 91 días se borró solo"],
  },
  {
    n: "DG-11",
    defecto: "las llamadas del MCP se conservan más de 30 días",
    archivo: "lib/diagnostico/llamadasMcp.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "export const DIAS_LLAMADAS = 30;", a: "export const DIAS_LLAMADAS = 35;" }],
    esperadas: ["la llamada de 31 días se borró sola"],
  },
  {
    n: "DG-12",
    defecto: "un 403 deja de contarse como rechazado por permiso",
    archivo: "lib/diagnostico/llamadasMcp.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (status === 401 || status === 403) return ESTADO_LLAMADA.RECHAZADA_PERMISO;", a: "" }],
    esperadas: ["sin permiso: RECHAZADA_PERMISO"],
  },
  {
    n: "DG-13",
    defecto: "los argumentos de la llamada se guardan sin tapar",
    archivo: "lib/mcp/servidorMcp.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    argumentos: taparValor(escribe ?", a: "    argumentos: (escribe ?" }],
    esperadas: ["los argumentos salen tapados"],
  },
  {
    n: "DG-14",
    defecto: "las llamadas de otra empresa se ven",
    archivo: "lib/diagnostico/llamadasMcp.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  const where = {\n    grupoId,\n", a: "  const where = {\n" }],
    esperadas: ["no ve las llamadas de ésta"],
  },
  {
    n: "DG-15",
    defecto: "los errores de otra empresa se ven",
    archivo: "lib/diagnostico/consultaDeErrores.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    OR: [{ grupoId }, { grupoId: null }],", a: "    OR: [{ grupoId: { not: -1 } }, { grupoId: null }]," }],
    esperadas: ["no ve los errores de ésta"],
  },
  {
    n: "DG-16",
    defecto: "un chequeo mira el stock de todas las empresas",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: 'WHERE s."localId" = ANY(${localIds}::int[]) AND s."cantidad" < 0', a: 'WHERE s."cantidad" < 0' }],
    esperadas: ["stock_negativo: la otra empresa da 0"],
  },
  {
    n: "DG-17",
    defecto: "los chequeos corren en una transacción que puede escribir",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: '"SET TRANSACTION READ ONLY"', a: '"SET TRANSACTION READ WRITE"' }],
    esperadas: ["el que intenta escribir falla por la transacción de solo lectura", "…y no escribió"],
  },
  {
    n: "DG-18",
    defecto: "un chequeo lento no se corta en su tope",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "`SET LOCAL statement_timeout = ${topeMs}`", a: "`SET LOCAL statement_timeout = 0`" }],
    esperadas: ["el lento se cortó: CORTADO, y lo dice", "…sin esperar sus 3 segundos"],
  },
  {
    n: "DG-19",
    defecto: "las herramientas de diagnóstico dejan entrar a un no administrador",
    archivo: "lib/mcp/herramientasDiagnostico.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  const rechazo = rechazoSiNoEsAdmin(ctx.usuario);", a: "  const rechazo = null;" }],
    esperadas: [
      "consultar_errores_sistema: un no administrador queda afuera",
      "consultar_llamadas_mcp: un no administrador queda afuera",
      "ejecutar_chequeos_salud: un no administrador queda afuera",
    ],
  },
  // ── LA EMPRESA DEL DIAGNÓSTICO (2026-12-09) ──────────────────────────────
  // En producción, un administrador sin ubicación no podía usar ninguna de las
  // tres: "no se sabe de qué empresa" y un "pasá localId" que el esquema no
  // aceptaba. Cada defecto de la resolución nueva tiene que dar rojo, por la
  // ruta del MCP de verdad.
  {
    n: "DG-20",
    defecto: "la resolución de la empresa ignora el localId pedido",
    archivo: "lib/diagnostico/empresa.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (localIdPedido !== null && localIdPedido !== undefined) {", a: "  if (false) {" }],
    esperadas: [
      "ejecutar_chequeos_salud: con el localId que pide el error → anda",
      "consultar_llamadas_mcp: con un localId de otra empresa → rechazado",
    ],
  },
  {
    n: "DG-21",
    defecto: "el localId pedido no se valida contra las empresas del usuario: uno ajeno pasa",
    archivo: "lib/diagnostico/empresa.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: ".filter((g) => alcance.includes(g));", a: ".filter(() => true);" }],
    esperadas: [
      "consultar_errores_sistema: con un localId de otra empresa → rechazado",
      "ejecutar_chequeos_salud: con un localId de otra empresa → rechazado",
      "el administrador de la otra empresa no corre los chequeos de ésta con un local de ella",
    ],
  },
  {
    n: "DG-22",
    defecto: "el administrador sin ubicación vuelve a no tener empresa (el defecto de producción)",
    archivo: "lib/diagnostico/empresa.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (!esAdmin) return [];", a: "  return [];" }],
    esperadas: [
      "consultar_errores_sistema: administrador sin ubicación y sin localId, con una empresa → anda",
      "ejecutar_chequeos_salud: administrador sin ubicación y sin localId, con una empresa → anda",
    ],
  },
  {
    n: "DG-23",
    defecto: "las de diagnóstico dejan de publicar localId: el error lo pide y el cliente lo rechaza",
    archivo: "lib/mcp/herramientasDiagnostico.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "vigente o histórico.\"),\n      [ARGUMENTO_EMPRESA]: localIdDeLaEmpresa,", a: "vigente o histórico.\")," }],
    esperadas: [
      "ejecutar_chequeos_salud: el esquema publicado tiene localId",
      "ejecutar_chequeos_salud: con el localId que pide el error → anda",
    ],
  },
  {
    n: "DG-24",
    defecto: "el registro de llamadas deja de mirar el localId: la del administrador sin ubicación queda sin empresa",
    archivo: "lib/mcp/servidorMcp.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    // La línea vive desde el 2026-12-09 en quienLlama, que comparten el
    // registro de llamadas y el de errores.
    inyecciones: [{ de: "  localIdPedido: Number.isInteger(args?.localId) && args.localId > 0 ? args.localId : null,", a: "  localIdPedido: null," }],
    esperadas: ["la llamada con localId queda registrada con esa empresa"],
  },
  // ── RESUMEN, DETALLE PAGINADO, FILTROS Y VIGENTE/HISTÓRICO (2026-12-09) ───
  // En producción costos_fuera_de_rango dio 162 y mostraba 50, sin forma de ver
  // el resto. Recorrer las páginas tiene que dar todo sin repetir ni saltear, y
  // el estado de un costo lo decide el costo de hoy, no que haya cambiado.
  {
    n: "DG-25",
    defecto: "una página trae un registro de más: el primero de la siguiente se repite",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    registros: filtrados.slice(desde, desde + tam),", a: "    registros: filtrados.slice(desde, desde + tam + 1)," }],
    esperadas: ["recorrer las páginas de a 50 da 237 sin repetir ni saltear", "de a 50: cada página trae sus totales (237 registros, 120 productos) y su largo"],
  },
  {
    n: "DG-26",
    defecto: "las páginas empiezan una más adelante: la primera se saltea",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  const desde = (pag - 1) * tam;", a: "  const desde = pag * tam;" }],
    esperadas: ["recorrer las páginas de a 1 da 237 sin repetir ni saltear", "recorrer las páginas de a 50 da 237 sin repetir ni saltear"],
  },
  {
    n: "DG-27",
    defecto: "el orden del chequeo no es estable: cada página sale de un orden distinto",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: 'ORDER BY l."nombre", s."cantidad", s."id"`;', a: "ORDER BY random()`;" }],
    esperadas: ["recorrer las páginas de a 1 da 237 sin repetir ni saltear", "recorrer las páginas de a 50 da 237 sin repetir ni saltear"],
  },
  {
    n: "DG-28",
    defecto: "todo costo fuera de rango queda vigente, aunque se haya corregido",
    archivo: "lib/auditoria/costosFueraDeRango.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    estado: fueraDelRango(diferenciaPct, min, max) ? ESTADO_COSTO.VIGENTE : ESTADO_COSTO.HISTORICO,", a: "    estado: ESTADO_COSTO.VIGENTE," }],
    esperadas: ["el corregido después queda histórico", "filtrado por estado histórico: el corregido y el que volvió"],
  },
  {
    n: "DG-29",
    defecto: "el estado se juzga con el costo que escribió la lista y no con el de hoy",
    archivo: "lib/auditoria/costosFueraDeRango.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    const hoy = estadoDelCostoDeHoy({ costoAnterior, costoActual, min, max });", a: "    const hoy = estadoDelCostoDeHoy({ costoAnterior, costoActual: numero(f.costoAplicado), min, max });" }],
    esperadas: ["el corregido después queda histórico"],
  },
  {
    n: "DG-30",
    defecto: "que el costo haya cambiado alcanza para darlo por histórico, aunque siga fuera del rango",
    archivo: "lib/auditoria/costosFueraDeRango.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "      estado: hoy.estado,", a: "      estado: costoActual === (numero(f.costoAplicado) ?? numero(f.costoMaestroPropuesto)) ? ESTADO_COSTO.VIGENTE : ESTADO_COSTO.HISTORICO," }],
    esperadas: ["el que cambió pero sigue fuera del rango queda vigente"],
  },
  {
    n: "DG-31",
    defecto: "el filtro de ubicación acepta una de otra empresa",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (filtros[UBICACION] !== undefined && !localIds.includes(filtros[UBICACION])) {", a: "  if (false) {" }],
    esperadas: ["con una ubicacionId de otra empresa → rechazado"],
  },
  {
    n: "DG-32",
    defecto: "un filtro que el chequeo no admite pasa en silencio",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (noAdmitidos.length) {", a: "  if (false) {" }],
    esperadas: ["stock_negativo: proveedorId, que no admite, se rechaza diciendo cuáles sí"],
  },
  {
    n: "DG-33",
    defecto: "productosUnicos cuenta registros y no productos",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "    productosUnicos: c.conProductos ? new Set(registros.flatMap(productosDe)).size : null,", a: "    productosUnicos: c.conProductos ? registros.length : null," }],
    esperadas: ["de a 50: cada página trae sus totales (237 registros, 120 productos) y su largo", "filtrado por un producto: sus 2 registros, 1 producto único"],
  },
  {
    n: "DG-34",
    defecto: "el filtro de producto se ignora",
    archivo: "lib/diagnostico/chequeosDeSalud.js",
    suite: "scripts/pruebas-db/diagnosticoDelSistema.mjs",
    minimo: 100,
    inyecciones: [{ de: "  if (filtros[PRODUCTO] !== undefined) p.push(", a: "  if (false) p.push(" }],
    esperadas: ["filtrado por un producto: sus 2 registros, 1 producto único"],
  },
  // ── Los topes de las transacciones en lote (2026-12-09) ──────────────────
  {
    n: "TT-1",
    defecto: "el tope de corregir códigos queda tan corto que 100 operaciones pasan de la mitad",
    archivo: "lib/proveedores/identidad/correccionDeCodigosServer.js",
    suite: "scripts/pruebas-db/topesDeTransaccion.mjs",
    // 2 y no 3: en una máquina lenta las 100 operaciones VENCEN a los 2 s, y
    // ahí solo pasan la siembra y la vista previa antes del rojo esperado.
    minimo: 2,
    inyecciones: [{ de: "export const OPCIONES_TX_CORRECCION = Object.freeze({ maxWait: 5_000, timeout: 15_000 });", a: "export const OPCIONES_TX_CORRECCION = Object.freeze({ maxWait: 5_000, timeout: 2_000 });" }],
    esperadas: ["corregir_codigo_proveedor: ninguna transacción pasa de la mitad de su tope"],
  },
  {
    n: "TT-2",
    defecto: "el medidor deja de anotar las transacciones interactivas",
    archivo: "scripts/pruebas-db/lib/medirTransacciones.mjs",
    suite: "scripts/pruebas-db/topesDeTransaccion.mjs",
    minimo: 3,
    inyecciones: [{ de: '      if (typeof arg !== "function") return original.call(this, arg, opciones);', a: "      return original.call(this, arg, opciones);" }],
    esperadas: ["corregir_codigo_proveedor: abre al menos una transacción"],
  },
  {
    n: "TT-4",
    defecto: "el tope del cierre con las elecciones de precio queda tan corto que 300 renglones pasan de la mitad",
    archivo: "lib/compras-proveedor/recepcion/cierreConPrecios.js",
    suite: "scripts/pruebas-db/topesDeTransaccion.mjs",
    // Todo lo de antes de confirmar_recepcion pasa: siembra, corregir códigos,
    // los masivos y el pedido de 300.
    minimo: 20,
    inyecciones: [{ de: "export const OPCIONES_TX_CIERRE_CON_PRECIOS = Object.freeze({ maxWait: 5_000, timeout: 30_000 });", a: "export const OPCIONES_TX_CIERRE_CON_PRECIOS = Object.freeze({ maxWait: 5_000, timeout: 2_000 });" }],
    // Desde la #1074 la previsualización ensaya el cierre con el mismo tope,
    // así que es ahí donde vence primero.
    esperadas: ["confirmar_recepcion (previsualización): ninguna transacción pasa de la mitad de su tope"],
  },
  {
    n: "TT-3",
    defecto: "el plan de la corrección vuelve a armar el índice de códigos por cada vínculo",
    archivo: "lib/proveedores/identidad/correccionDeCodigos.js",
    suite: "scripts/pruebas-db/corregirCodigosEnLote.mjs",
    // Antes del rojo pasan siempre dos: la siembra y la previsualización de 1.
    // Hasta el 2026-12-21 el piso era 3 y se esperaba "las seis tandas
    // aplicaron": cuántas aplicaban con el defecto lo decidía la máquina, y en
    // CI la de 1 ya vencía su tope y la suite se cortaba con 2.
    minimo: 2,
    // El defecto de producción tal cual: el índice de `antes` armado de nuevo
    // por cada código de otro producto, en cada operación que agrega.
    inyecciones: [
      {
        de: "      const formas = formasEnElIndice(indiceAntes, otro.codigoInterno, otro.productoBaseId);",
        a: "      const formas = formasDelCodigo(antes, otro.codigoInterno, otro.productoBaseId);",
      },
    ],
    esperadas: ["1: previsualizar arma el índice a lo sumo dos veces por operación"],
  },
  {
    n: "CL-1",
    defecto: "la transacción vencida se informa como una falla cualquiera de la base",
    archivo: "app/api/proveedores/codigos-vinculos/corregir/route.js",
    suite: "scripts/pruebas-db/corregirCodigosEnLote.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (esTransaccionVencida(err)) {", a: "  if (false) {" }],
    esperadas: ["dice cuántas operaciones y cuánto tardó"],
  },
  {
    n: "CL-2",
    defecto: "el error de una llamada del MCP vuelve a sacar la empresa de la ubicación del usuario",
    archivo: "lib/diagnostico/registroDeErrores.js",
    suite: "scripts/pruebas-db/corregirCodigosEnLote.mjs",
    minimo: 40,
    inyecciones: [{ de: "        : ctx.empresa\n", a: "        : false\n" }],
    esperadas: ["con la empresa del localId que eligió el administrador sin ubicación"],
  },
  {
    n: "CL-3",
    defecto: "la respuesta de corregir vuelve a recortarse a 50 pasos",
    archivo: "lib/mcp/herramientasCodigosProveedor.js",
    suite: "scripts/pruebas-db/corregirCodigosEnLote.mjs",
    minimo: 3,
    inyecciones: [{ de: "    maxElementos: 2 * MAX_OPERACIONES_CORRECCION,", a: "" }],
    esperadas: ["100: la respuesta trae los 100 pasos, sin recortar"],
  },
  {
    n: "CL-4",
    defecto: "el conflicto al aplicar ya no dice qué operación chocó",
    archivo: "lib/proveedores/identidad/correccionDeCodigosServer.js",
    suite: "scripts/pruebas-db/corregirCodigosEnLote.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (bloqueada) return `${operacionLegible(bloqueada)} ya no se puede aplicar: ${bloqueada.texto}`;", a: "  if (bloqueada) return MOTIVO_CAMBIO;" }],
    esperadas: ["la ruta nombra la operación 50 que chocó"],
  },
  // ── Límites en lote y control de stock completo del MCP (2026-12-09) ──────
  {
    n: "MS-1",
    defecto: "aplicar los límites deja de comparar la huella de la vista previa",
    archivo: "lib/stock/limitesEnLoteServer.js",
    suite: "scripts/pruebas-db/mcpStockLimitesYControl.mjs",
    minimo: 30,
    inyecciones: [{ de: "    if (plan.rechazados || plan.huella !== esperado) {", a: "    if (plan.rechazados) {" }],
    esperadas: ["con otra huella la ruta no escribe"],
  },
  {
    n: "MS-2",
    defecto: "deshacer la puesta en cero vuelve a sumar lo que ya se había deshecho",
    archivo: "lib/stock/control/controlStockServer.js",
    suite: "scripts/pruebas-db/mcpStockLimitesYControl.mjs",
    minimo: 30,
    inyecciones: [{ de: "    const vuelven = elegidos.filter((i) => !i.yaDeshecho && i.stockQueda !== i.stockAhora);", a: "    const vuelven = elegidos.filter((i) => i.stockQueda !== i.stockAhora);" }],
    esperadas: ["la ruta tampoco deshace dos veces: el stock no vuelve a sumar"],
  },
  // ── Los cinco errores de las pruebas reales, por la ruta del MCP (2026-12-09) ──
  {
    n: "MS-3",
    defecto: "el confirmacionId de terminar queda atado solo a la página vista",
    archivo: "lib/mcp/herramientasStock.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "huella: JSON.stringify([control.id, a.noContados, aCero.map(", a: "huella: JSON.stringify([control.id, a.noContados, enLaPagina.map(" }],
    esperadas: ["cambió un producto fuera de la página vista: no termina"],
  },
  {
    n: "MS-4",
    defecto: "terminar pone en cero solo los no contados de la página vista",
    archivo: "lib/mcp/herramientasStock.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "            ids: aCero.map((p) => p.productoLocalId),", a: "            ids: enLaPagina.map((p) => p.productoLocalId)," }],
    // La ruta compara la lista contra la suya y no termina: rojo en el aplicar.
    esperadas: ["a · termina el depósito"],
  },
  {
    n: "MS-5",
    defecto: "deshacer los límites no devuelve limitesConfigurados",
    archivo: "lib/stock/limitesEnLoteServer.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: '      const marca = "configurado" in v.a ? { limitesConfiguradosAt: v.a.configurado ? new Date(v.a.configurado) : null } : {};', a: "      const marca = {};" }],
    esperadas: ["el ya configurado: 12 / sin máximo y la MISMA marca de antes", "el que nunca lo estuvo: sin límites y sin marca"],
  },
  {
    n: "MS-6",
    defecto: "el deshacer de la puesta en cero vuelve a perder el producto",
    archivo: "lib/mcp/herramientasAnulacion.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "            producto: { id: i.productoId ?? null, nombre: i.nombre, ubicacion: ubicacionNombre },", a: "            producto: { id: i.productoId ?? null, nombre: i.nombre, ubicacion: null }," }],
    esperadas: ["e2 · el deshacer masivo trae cada producto con id, nombre y ubicación", "e2 · con la ubicación del local"],
  },
  {
    n: "MS-7",
    defecto: "deshacer un conteo vuelve a contestar sin el producto",
    archivo: "lib/mcp/herramientasAnulacion.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "            const producto = productoDeLaRespuesta(p.producto, ubicacion);", a: "            const producto = { id: null, nombre: p.producto?.nombre ?? null, ubicacion: null };" }],
    esperadas: ["la previsualización: el producto con id, nombre y ubicación", "el resultado también"],
  },
  {
    n: "MS-8",
    defecto: "configurar límites vuelve a tomar los bultos de un producto sin pack",
    archivo: "lib/stock/limitesEnLote.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (hay(limite.bultos) && !esPackDeposito(item, true)) return { ok: false, motivo: motivoSinPack(item, esDeposito) };", a: "" }],
    // Sin la regla, los bultos se pierden en silencio (máximo 0) y el lote cae
    // por otro motivo: lo que se pone rojo es el motivo.
    esperadas: ["con el motivo nombrando al producto"],
  },
  {
    n: "MS-9",
    defecto: "contar stock vuelve a tomar los bultos de un producto sin pack",
    archivo: "lib/mcp/conteoDelChat.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "    if (hay(renglon.bultos) && !esPackDeposito(item, true)) return { ...falta(motivoSinPack(item, esDeposito, { enCantidad: true })), sinPack: true };", a: "" }],
    esperadas: ["contar_stock: rechazado, sin confirmacionId"],
  },
  {
    n: "MS-10",
    defecto: "el formateador vuelve a repartir el signo en las partes",
    archivo: "lib/stock/control/controlStock.js",
    suite: "scripts/pruebas-db/mcpStockReversionYErrores.mjs",
    minimo: 30,
    inyecciones: [{ de: "  const abs = Math.abs(n);", a: "  const abs = n;" }],
    esperadas: ["e3 · −27 con factor 12 en el depósito", "e3 · −4 en un local"],
  },
  // ── Un solo criterio, deshacer masivo sin recorte y el formato (2026-12-10) ──
  {
    n: "MS-11",
    defecto: "el resumen de consultar_control_stock vuelve a contar solo los contados a mano",
    archivo: "lib/mcp/herramientasStock.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [
      { de: "          sobrantes: desglose.total.sobrantes,", a: "          sobrantes: desglose.contadosAMano.sobrantes," },
      { de: "          faltantes: desglose.total.faltantes,", a: "          faltantes: desglose.contadosAMano.faltantes," },
    ],
    esperadas: ["consultar_control_stock: 3 sobrantes y 3 faltantes"],
  },
  {
    n: "MS-12",
    defecto: "lo revertido vuelve a sumar en el total y en el impacto",
    archivo: "lib/stock/control/controlStock.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [{ de: "  const vigentes = [...aMano, ...enCero.filter((f) => !revertidos.has(f.productoLocalId))];", a: "  const vigentes = [...aMano, ...enCero];" }],
    esperadas: ["consultar_control_stock: 3 sobrantes y 3 faltantes", "consultar_historial_controles: los mismos", "la pantalla: los mismos", "impacto de la pantalla"],
  },
  {
    n: "MS-13",
    defecto: "el deshacer masivo aplica solo los productos de la página vista",
    archivo: "lib/mcp/herramientasAnulacion.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [{ de: "        productos,\n        plata,\n        ubicacionNombre,", a: "        productos: productos ?? pagina.items.map((i) => i.productoLocalId),\n        plata,\n        ubicacionNombre," }],
    // La ruta compara la huella de los elegidos contra la de todos y no aplica.
    esperadas: ["aplica"],
  },
  {
    n: "MS-14",
    defecto: "el formateador vuelve a poner el desglose antes de las unidades",
    archivo: "lib/stock/control/controlStock.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [{ de: '  return trozos.length ? `${cuanto} (${trozos.join(" y ")})` : cuanto;', a: '  return trozos.length ? `${trozos.join(" + ")} (${cuanto})` : cuanto;' }],
    esperadas: ["−27: las unidades con su signo primero y el desglose sin signo", "−24, múltiplo exacto: solo los bultos"],
  },
  {
    n: "MS-15",
    defecto: "el buscador del Control vuelve a mirar solo la primera página",
    archivo: "lib/mcp/conteoDelChat.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [{ de: "  for (let page = 1; page <= PAGINAS_DEL_BUSCADOR_MAXIMAS; page += 1) {", a: "  for (let page = 1; page <= 1; page += 1) {" }],
    esperadas: ["lo encuentra entre 1.000 resultados: listo, y es ése"],
  },
  {
    n: "MS-16",
    defecto: "los candidatos vuelven a cortarse sin decir cuántos quedaron afuera",
    archivo: "lib/mcp/recorte.js",
    suite: "scripts/pruebas-db/mcpStockCriterioYPaginas.mjs",
    minimo: 30,
    inyecciones: [{ de: '  if (!(total > van)) return "";', a: '  if (total >= 0) return "";' }],
    esperadas: ["ambiguo: dice cuántos coinciden y cuántos quedaron afuera de los candidatos"],
  },
  // ── Compras y recepción desde el chat (2026-12-10) ───────────────────────
  {
    n: "MC-1",
    defecto: "editar_pedido_proveedor deja de exigir que el pedido esté en borrador",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: '          if (pedido.estado !== "BORRADOR") {', a: "          if (false) {" }],
    esperadas: ["un pedido CONFIRMADO no se edita, como en la pantalla"],
  },
  {
    n: "MC-2",
    defecto: "sin costo elegido, la recepción toma el del papel en vez del más alto",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "  const elegido = pedido ?? masivo ?? COSTO_MASIVO.MAYOR;", a: "  const elegido = pedido ?? (masivo === COSTO_MASIVO.MAYOR ? COSTO_MASIVO.PAPEL : masivo);" }],
    esperadas: ["por defecto queda el más alto"],
  },
  {
    n: "MC-3",
    defecto: "la diferencia mayor a la variación normal del proveedor deja de marcarse",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "  return Math.abs(pct) > limite + 1e-9 ?", a: "  return Math.abs(pct) > 1e9 ?" }],
    esperadas: ["la diferencia mayor a la variación normal se marca, sin bloquear"],
  },
  {
    n: "MC-4",
    defecto: "un papel sin número igual a una recepción ya confirmada deja de bloquearse",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "    if (c.huella && a.esOtraCompra !== true) {", a: "    if (false) {" }],
    esperadas: ["confirmarla se bloquea por duplicada"],
  },
  {
    n: "MC-5",
    defecto: "un renglón sin producto vinculado deja de bloquear la confirmación",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (sinVinculo.length || surtidos.length) {", a: "  if (surtidos.length) {" }],
    esperadas: ["se bloquea, dice cuál y con qué se resuelve"],
  },
  {
    n: "MC-6",
    defecto: "confirmar sin el permiso de crear pedidos escribe las decisiones de precio antes de fallar",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    // Desde 2026-12-16 vive en `validarConfirmacion`, que comparten
    // previsualizar_confirmar_recepcion y consultar_recepcion_preparada.
    inyecciones: [{ de: "  if (!crear.ok) {", a: "  if (false) {" }],
    esperadas: ["sin compras.crear, frena antes de escribir nada"],
  },
  {
    n: "MC-7",
    defecto: "se deja tomar el costo del papel con una diferencia que el ERP no puede guardar",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "      : enorme != null\n", a: "      : false\n" }],
    esperadas: ["acá tampoco, y se dice antes de escribir nada"],
  },
  {
    n: "MC-8",
    defecto: "un costo escrito a mano entra aunque se mueva más del 35 %",
    archivo: "lib/compras-proveedor/recepcion/costoElegido.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "  if (Math.abs(cambioPct) > CAMBIO_PLAUSIBLE_PCT) {", a: "  if (false) {" }],
    esperadas: ["ni escrito a mano: se mueve más del 35 %"],
  },
  {
    n: "MC-9",
    defecto: "los faltantes dejan de descontar lo pedido y no recibido",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "        const falta = redondear((maximo ?? minimo) - stock - pendiente);", a: "        const falta = redondear((maximo ?? minimo) - stock);" }],
    esperadas: ["el agua: 50 − 5 − 12 pendientes = 33, redondeado a 3 bultos (36)"],
  },
  {
    n: "MC-10",
    defecto: "la propuesta en bultos se redondea para abajo",
    archivo: "lib/compras-proveedor/sugeridoDeCompra.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "cantidad: Math.ceil(exacta - 1e-9)", a: "cantidad: Math.floor(exacta)" }],
    esperadas: ["el agua: 50 − 5 − 12 pendientes = 33, redondeado a 3 bultos (36)"],
  },
  {
    n: "MC-11",
    defecto: "la cuenta corriente de una ubicación mezcla la deuda de los otros locales",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/mcpComprasYRecepcion.mjs",
    minimo: 30,
    inyecciones: [{ de: "(todas || c.localGasto?.id === Number(ubicacion))", a: "(true)" }],
    esperadas: ["la deuda del depósito es la de Finanzas"],
  },
  // ── CONFIRMAR UNA RECEPCIÓN GRANDE EN LOTE (2026-12-10) ─────────────────
  {
    n: "MC-12",
    defecto: "las elecciones de precio se guardan fuera de la transacción del cierre y quedan si el cierre falla",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/confirmarRecepcionEnLote.mjs",
    minimo: 40,
    inyecciones: [{ de: "      await aceptarPreciosEnLote(tx, {", a: "      await aceptarPreciosEnLote(prisma, {" }],
    esperadas: ["y no quedó ninguna elección, ni stock, ni costo, ni deuda: la recepción sigue preparada"],
  },
  // ── LAS ANOMALÍAS OPERATIVAS (2026-12-17) ───────────────────────────────
  //
  // Las dos reglas del negocio que deciden qué NO es anomalía: vender sin
  // stock en un local está permitido (el negativo chico no se marca), y una
  // venta bajo costo cuyo precio ya se corrigió queda resuelta, no pendiente.
  {
    n: "AN-1",
    defecto: "el negativo chico de un local se marca como anomalía",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      if (!grande && !largo) continue;", a: "      if (false) continue;" }],
    esperadas: ["el negativo chico del local: nada"],
  },
  {
    n: "AN-2",
    defecto: "las ventas bajo costo siguen pendientes después de corregir el precio",
    archivo: "lib/anomalias/detectoresCostos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      const sigue = m ? m.precio < m.costo : true;", a: "      const sigue = true;" }],
    esperadas: ["las ventas bajo costo de PEHUAMAR cuentan como resueltas, no pendientes"],
  },
  {
    n: "AN-3",
    defecto: "los negativos heredados se pierden en vez de ir resumidos",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    if (heredados.length) out.push(resumenDeHeredados(ctx, u, heredados));", a: "" }],
    esperadas: ["va en UNA anomalía de la ubicación, gravedad baja: 1 producto, $5.000, pendiente"],
  },
  {
    n: "AN-4",
    defecto: "el crecimiento de un negativo heredado se mide desde cero y no desde donde estaba",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "        const crecio = deMilesimas(e.minimo - e.inicio);", a: "        const crecio = deMilesimas(e.minimo);" }],
    esperadas: ["el heredado que crece 30 a $10.000 sí: por lo que creció, con la venta que lo agrandó"],
  },
  {
    n: "AN-5",
    defecto: "el ajuste que revierte a otro sale como una anomalía más",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "return i ? i.errores[0].id === m.id && partesDe(i).some(adentro) :", a: "return i ? partesDe(i).some(adentro) :" }],
    esperadas: ["sale una sola vez"],
  },
  {
    n: "AN-6",
    defecto: "la corrección de un salto de costo sale como otro salto",
    archivo: "lib/anomalias/detectoresCostos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    marcarCorrecciones(hallados, U);", a: "" }],
    esperadas: ["costo ×10 y su corrección tres días después: un salto, resuelto, neto $0 (bruto $90.000), con la corrección en la evidencia"],
  },
  {
    n: "AN-7",
    defecto: "un ajuste cargado sin coma no lo dice",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      const coma = cargaSinComa({ posterior: deMilesimas(m.posterior), delta }, hist.get(m.id));", a: "      const coma = null;" }],
    esperadas: ["posible carga sin coma: el saldo de 9.900 kg serían 9,9 kg"],
  },
  {
    n: "AN-8",
    defecto: "la fecha de una anomalía queda en UTC y una venta de la noche cae al día siguiente",
    archivo: "lib/anomalias/anomalia.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    fecha: enHoraArgentina(a.fecha ?? null),", a: "    fecha: a.fecha ?? null," }],
    esperadas: ["la venta de las 22:30 tiene la fecha de su día en hora de Argentina, como el texto"],
  },
  {
    n: "AN-9",
    defecto: "cada página vuelve a correr todos los detectores",
    archivo: "lib/anomalias/consultar.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "  const guardado = calculoGuardado(clave);", a: "  const guardado = null;" }],
    esperadas: ["la primera página calcula, la segunda reusa ese cálculo"],
  },
  {
    n: "AN-19",
    defecto: "cada chequeo de anomalías arma su propia cuenta, con otra clave que la consulta: 13 cálculos y ninguno compartido",
    archivo: "lib/anomalias/chequeos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "desde, hasta, hoy, umbrales: UMBRALES });", a: "desde, hasta, hoy, umbrales: UMBRALES, tipo: d.tipo });" }],
    // La de los tiempos («el primer chequeo calcula y los otros reusan») no se
    // pone roja acá: con los datos del guion un detector solo tarda lo mismo
    // que leer la memoria. La que lo atrapa es la de la clave compartida.
    esperadas: [
      "consultar_anomalias_operativas, con las mismas ubicaciones y el mismo período, reusa la cuenta de los chequeos",
    ],
  },
  {
    n: "AN-20",
    defecto: "un conteo del Control de stock sale como ajuste excesivo",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "tipo: conteo ? TIPO_STOCK.DIFERENCIA_INVENTARIO : TIPO_STOCK.AJUSTE_EXCESIVO,", a: "tipo: TIPO_STOCK.AJUSTE_EXCESIVO," }],
    esperadas: ["y ningún conteo sale como ajuste excesivo"],
  },
  {
    n: "AN-21",
    defecto: "un conteo con forma de carga sin coma sale resuelto, sin pedir que se revise",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "const aRevisar = conteo && coma !== null;", a: "const aRevisar = false;" }],
    esperadas: ["COLGATE DENTRIFICO (8 → 528, nunca pasó de 144): posible carga sin coma, media, a revisar, y recién ahí deshacer_conteo"],
  },
  {
    n: "AN-22",
    defecto: "a un conteo que dejó el stock bien se le sugiere deshacer_conteo",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: '            herramienta: null,\n            texto: "Nada que corregir: el conteo es la verdad', a: '            herramienta: "deshacer_conteo",\n            texto: "Nada que corregir: el conteo es la verdad' }],
    esperadas: ["deshacer_conteo solo para el conteo con forma de carga sin coma"],
  },
  // ── Tanda 2: compras, transferencias y finanzas (2026-12-17) ──────────────
  {
    n: "AN-23",
    defecto: "dos transferencias al mismo local con el mismo producto pero distinta cantidad salen como duplicadas",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: '.map((d) => `${d.productoId}:${Number(d.cantidad)}:${d.unidadEnviada ?? ""}`)', a: '.map((d) => `${d.productoId}:${d.unidadEnviada ?? ""}`)' }],
    esperadas: ["NEGATIVO: tres transferencias el mismo día a Casiano no son duplicadas; el par cancelado sale una vez, resuelto, neto 0"],
  },
  {
    n: "AN-24",
    defecto: "una transferencia 'Enviada' a Mini el 7, que no confirma recepciones, sale como pendiente vieja",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "const destinos = ids.filter((id) => !sinConfirmar.has(id));", a: "const destinos = ids;" }],
    esperadas: ["NEGATIVO: Mini el 7, 'Enviada' hace cinco días, no es anomalía"],
  },
  {
    n: "AN-25",
    defecto: "una recepción que se está contando ahora sale como diferencia sin resolver",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (horasEntre(ahora(), ultimo) < U.diferenciaSinResolverHoras) continue;", a: "" }],
    esperadas: ["NEGATIVO: ni la que se está contando ahora ni la diferencia ya cerrada"],
  },
  {
    n: "AN-26",
    defecto: "dos compras legítimas del mismo importe al mismo proveedor salen como recepción duplicada",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "return firma ? `${ownerLocalIdDePedido(p)}|${p.proveedorId}|${firma}` : null;", a: "return `${ownerLocalIdDePedido(p)}|${p.proveedorId}|${Number(p.totalReal)}`;" }],
    esperadas: ["NEGATIVO: las dos compras legítimas de $50.000 del mismo día no aparecen; solo esas dos"],
  },
  {
    n: "AN-27",
    defecto: "un comprobante SIN_TOTAL sale como que no cierra",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "const noCierran = juzgados.filter((c) => cierreDelPapel(c.estado).cierra === false);", a: "const noCierran = juzgados.filter((c) => cierreDelPapel(c.estado).cierra !== true);" }],
    esperadas: ["NEGATIVO: ni el SIN_TOTAL sin número ni los que cierran"],
  },
  {
    n: "AN-28",
    defecto: "una recepción aplicada dos veces al libro de stock no se ve",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (segundos < 1 || segundos > U.movimientoDuplicadoSegundos) continue;", a: "if (segundos < 1 || segundos > 1) continue;" }],
    esperadas: ["la recepción del papel A aplicada dos veces a la yerba: uno, pendiente"],
  },
  {
    n: "AN-29",
    defecto: "un movimiento de stock que nombra un documento que no existe pasa como si lo tuviera",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    // La línea cambió de forma con AUD-01 (2026-12-18): el defecto inyectado es
    // el mismo, todo documento se da por existente.
    inyecciones: [{ de: "if (existen.get(tabla)?.has(id)) return null;", a: "return null;" }],
    esperadas: ["la recepción que nombra una transferencia que no existe: comprobada, un movimiento"],
  },
  {
    n: "AUD-01",
    defecto: "una corrección de venta que nombra a la venta (que contiene el producto) sale como movimiento sin comprobante",
    archivo: "lib/anomalias/detectoresCompras.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "return REFERENCIA_ES_LA_VENTA;\n", a: 'return "el documento no existe";\n' }],
    esperadas: ["la que nombra una venta que contiene el producto NO es anomalía pendiente: resuelta, impacto 0, con el porqué en la evidencia"],
  },
  {
    n: "AN-30",
    defecto: "dos pagos del mismo importe a compras distintas salen como pago duplicado",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "clave: (p) => `${p[campo]}|${aCentavos(p.monto)}`", a: "clave: (p) => `${aCentavos(p.monto)}`" }],
    esperadas: ["NEGATIVO: los dos pagos de $50.000 a compras distintas, en el mismo minuto, no"],
  },
  {
    n: "AN-31",
    defecto: "dos gastos del mismo importe por cosas distintas salen como duplicados",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "const claveDeConcepto = (g) => `${base(g)}|b|${normalizarTexto(g.beneficiario)}|${normalizarTexto(g.concepto)}`;", a: "const claveDeConcepto = (g) => base(g);" }],
    esperadas: ["el mismo comprobante 0001-123 cargado dos veces: comprobado"],
  },
  {
    n: "AN-39",
    defecto: "un pago que se repite en días distintos (el sueldo diario) sale como gasto duplicado",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "      if (mismoDia) pares.set(", a: "      if (mismoDia || true) pares.set(" }],
    esperadas: ["NEGATIVO: la serie diaria de Adriana y los \"Otros\" de $16.000 de cada día no dan alerta"],
  },
  {
    n: "AN-40",
    defecto: "dos sueldos del mismo día dentro de una serie no se reconocen como de la serie (ni van en gravedad media)",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "  if (dias.length < U.gastoSerieMinima) return null;", a: "  return null;" }],
    esperadas: ["Casiano: solo dos sueldos de Adriana el mismo día (media, a revisar, dentro de la serie) y los dos \"Otros\" de $20.000 con 20 minutos (a revisar)"],
  },
  {
    n: "AN-41",
    defecto: "dos gastos iguales del mismo día, sin serie alrededor, no salen",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "      if (mismoDia) pares.set(", a: "      if (false) pares.set(" }],
    esperadas: ["Casiano: solo dos sueldos de Adriana el mismo día (media, a revisar, dentro de la serie) y los dos \"Otros\" de $20.000 con 20 minutos (a revisar)"],
  },
  {
    n: "AN-32",
    defecto: "un retiro de caja de texto libre (sin clasificar) sale como dinero sin origen",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: 'where: { tipo: "INGRESO", monto:', a: "where: { monto:" }],
    esperadas: ["el ingreso manual de $80.000; NEGATIVO: ni el retiro de texto libre ni el ingreso chico"],
  },
  {
    n: "AN-33",
    defecto: "el sobrepago que causa un pago duplicado sale también como cuenta corriente que no cierra",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (e.saldo < 0 && !explicadas.has(c.id)) {", a: "if (e.saldo < 0) {" }],
    esperadas: ["la deuda distinta de lo recibido, la compra sin deuda y el sobrepago sin duplicado; NEGATIVO: el sobrepago del pago duplicado no sale dos veces, y las que cierran no"],
  },
  {
    n: "AN-34",
    defecto: "una venta con cobros mixtos que no suman su total no se ve",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "if (Math.abs(difC) < Math.max(1, minimo)) continue;", a: "if (Math.abs(difC) < Math.max(1, minimo) || v.pagos.length > 1) continue;" }],
    esperadas: ["la venta de $10.000 cobrada $9.000; NEGATIVO: la mixta que cierra y la vieja sin cobros detallados"],
  },
  {
    n: "AN-35",
    defecto: "una caja con $500 de diferencia (bajo el umbral) sale como diferencia de caja",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "Math.abs(aCentavos(r.diferencia)) < minimo) continue;", a: "false) continue;" }],
    esperadas: ["NEGATIVO: Casiano, la caja justa, la de $500 (bajo el umbral) y la verificación justa, no"],
  },
  {
    n: "AN-36",
    defecto: "una caja sin operador en un local que no lo exige sale como inconsistencia de Tesorería",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: " && operarioObligatorio(configs.get(t.localId)?.exigirOperador)", a: "" }],
    esperadas: ["NEGATIVO: Casiano —la caja de hace dos horas sin operador donde no se exige, y entregas recientes— nada"],
  },
  {
    n: "AN-37",
    defecto: "un local que paga la deuda de otro no se ve",
    archivo: "lib/anomalias/detectoresFinanzas.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: "const ajeno = dueno !== p.localOrigenId;", a: "const ajeno = false;" }],
    esperadas: ["Casiano pagó una deuda de Norte: comprobado, en Casiano, $10.000"],
  },
  {
    n: "AN-38",
    defecto: "un usuario sin permiso de finanzas ve las anomalías de finanzas",
    archivo: "lib/mcp/herramientasAnomalias.js",
    suite: "scripts/pruebas-db/mcpAnomaliasFinanzas.mjs",
    minimo: 40,
    inyecciones: [{ de: 'const familias = familiasConPermiso(sesion.esAdmin ? ["*"] : sesion.permisos);', a: 'const familias = familiasConPermiso(["*"]);' }],
    esperadas: ["y ve solo stock y costos"],
  },
  {
    n: "AN-10",
    defecto: "un conteo que cancela un negativo y deja un saldo normal se marca como carga sin coma por lo que movió",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [
      { de: "export function cargaSinComa({ posterior }, h) {", a: "export function cargaSinComa({ posterior, delta }, h) {" },
      { de: "  const valor = Math.abs(posterior);", a: "  const valor = Math.max(Math.abs(posterior), Math.abs(delta ?? 0));" },
    ],
    esperadas: ["DERNA PETACA (−1.116 → 300) y Fernet Branca (−60 → 24): el conteo sale, sin posible carga sin coma"],
  },
  {
    n: "AN-11",
    defecto: "una venta que difiere del libro justo por el factor del pack sale también como costo histórico",
    archivo: "lib/anomalias/detectoresCostos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "(await ventasContraElLibro(ctx, u)).filter((x) => !x.pack)) {", a: "(await ventasContraElLibro(ctx, u))) {" }],
    esperadas: ["COCA COLA 1.5L ($625 contra $3.750) y ACEITE COCINERO x15 ($251,11 contra $3.766,67): una vez como costo por pack y ninguna como costo histórico"],
  },
  {
    n: "AN-12",
    defecto: "el detector de costo por pack solo mira los cambios del libro y no ve el costo por pack de las ventas",
    archivo: "lib/anomalias/detectoresCostos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "...(await packEnVentas(ctx))]", a: "]" }],
    esperadas: ["COCA COLA 1.5L ($625 contra $3.750) y ACEITE COCINERO x15 ($251,11 contra $3.766,67): una vez como costo por pack y ninguna como costo histórico"],
  },
  {
    n: "AN-13",
    defecto: "un máximo cargado en bultos donde la pantalla lo guarda tal cual se lee en unidades y el stock sale sobre el máximo",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    const enBultos = ambiguo && q <= max * ficha.factorPack * (1 + U.sobreMaximoMargen);", a: "    const enBultos = false;" }],
    esperadas: ["LA VIRGINIA CAFE 7G (1.000 contra máximo 50, pack de 20, en un local): no sobra nada, máximo posiblemente cargado en bultos, gravedad baja"],
  },
  {
    n: "AN-13b",
    defecto: "un máximo con factor se lee siempre en bultos y lo que sobra de verdad deja de salir",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    const enBultos = ambiguo && q <= max * ficha.factorPack * (1 + U.sobreMaximoMargen);", a: "    const enBultos = ambiguo;" }],
    esperadas: ["5.000 contra máximo 50 sobra aun en bultos (1.000): sobre el máximo, como siempre"],
  },
  {
    n: "AN-14",
    defecto: "lo que descontó la venta de un combo mal cargado sale aparte como movimiento desproporcionado",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "desproporcionados.filter(({ m }) => !delCombo.has(m.id))) {", a: "desproporcionados) {" }],
    esperadas: ["y la barra de Ayala no sale aparte: ni como gramos en la venta ni por el negativo que dejaron"],
  },
  {
    n: "AN-15",
    defecto: "el negativo que abrió la venta de un combo mal cargado sale aparte",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      if (e.cruce && delCombo.has(e.cruce.id)) continue;", a: "" }],
    esperadas: ["y la barra de Ayala no sale aparte: ni como gramos en la venta ni por el negativo que dejaron"],
  },
  {
    n: "AN-16",
    defecto: "la anomalía del combo no suma lo que descontaron sus ventas",
    archivo: "lib/anomalias/detectoresCostos.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    const ventas = desproporcionados.filter(", a: "    const ventas = [].filter(" }],
    esperadas: ["sus ventas (150, 150 y 300 kg de Barra Tremblay) van adentro, con su impacto sumado: −$6.540.000 de las ventas y −$1.866.236 de la receta"],
  },
  {
    n: "AN-17",
    defecto: "el conteo que baja un stock inflado sale como ajuste crítico en vez de en la entrada que lo infló",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [
      { de: "    if (!e) continue;\n", a: "    continue;\n" },
      { de: " && !inflados.parteDe.has(m.id));", a: ");" },
    ],
    // PEHUAMAR ya no lo prueba: su conteo hace par con la entrada por la regla
    // de los incidentes. Éste no llega al 80 % y depende de la de inflados.
    esperadas: ["el mismo con un conteo, D-6 a D-6: resuelto"],
  },
  {
    n: "AN-42",
    defecto: "los pares se arman solo con los anómalos del período: la corrección de un error de antes sale como ajuste excesivo",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [
      { de: "    const libro = await movimientosDelLibro(ctx, u, delPeriodo);", a: "    const libro = await ctx.movimientos(u);" },
    ],
    esperadas: ["A · lomito de atún, solo el día de la corrección: una sola, la del error, resuelta, neto −$47.000", "E · y el lomito no suma pendientes"],
  },
  {
    n: "AN-43",
    defecto: "un ajuste manual que se pasó de la corrección sale resuelto y esconde un ajuste malo",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "  if (k.origen !== ORIGEN_STOCK.AJUSTE_MANUAL ||", a: "  if (true || k.origen !== ORIGEN_STOCK.AJUSTE_MANUAL ||" }],
    esperadas: [`C · +200 y "corrección" manual de −2.000, solo el día de la corrección: un incidente, pendiente por −$3.600.000`, `C · +200 y "corrección" manual de −2.000, los dos días: un incidente, pendiente por −$3.600.000`],
  },
  {
    n: "AN-44",
    defecto: "la corrección de un error vuelve a contar como error y se come al que viene después",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      if (tomado(m.id)) continue;", a: "      if (false) continue;" }],
    esperadas: ["D · la cadena de D-6 a D-4"],
  },
  {
    n: "AN-45",
    defecto: "un corrector cierra un solo error: los demás del grupo quedan pendientes para siempre",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "        if (Math.abs(resto + e.delta) >= Math.abs(resto)) continue;", a: "        if (true) continue;" }],
    esperadas: ["F · papas, completo: una sola, resuelta", "F · chisitos265, solo la corrección: una sola, resuelta"],
  },
  {
    n: "AN-46",
    defecto: "el corrector se lleva cualquier error del mismo signo, aunque no lo haya corregido",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "        if (Math.abs(resto + e.delta) >= Math.abs(resto)) continue;", a: "" }],
    esperadas: ["G · +400, +300 y −400, completo: el +300 sigue pendiente"],
  },
  {
    n: "AN-47",
    defecto: "bajar a cero un stock que ya venía inflado sale como una corrección que se pasó",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    if (sacoUnInflado(U, m, (await historialDeMovimientos(ctx, u, [m])).get(m.id), m.anterior - debia)) return fin(false, true);", a: "" }],
    esperadas: ["F · aceitunas, completo: una sola, resuelta"],
  },
  {
    n: "AN-48",
    defecto: "lo que sobró de una corrección y otro ajuste ya devolvió sigue saliendo pendiente",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "    if (!siguiente || tomado(siguiente.id)) return fin(true);", a: "    if (true) return fin(true);" }],
    esperadas: ["F · chisitos400, completo: una sola, resuelta"],
  },
  {
    n: "AN-49",
    defecto: "vaciar un stock normal pasa por sacar uno inflado: se mira el saldo con los errores adentro",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: ".get(m.id), m.anterior - debia)) return", a: ".get(m.id))) return" }],
    esperadas: ["G · la corrección que vació un stock normal, completo: pendiente"],
  },
  {
    n: "AN-18",
    defecto: "la corrección de un stock inflado de origen desconocido sale como ajuste crítico pendiente",
    archivo: "lib/anomalias/detectoresStock.js",
    suite: "scripts/pruebas-db/mcpAnomaliasOperativas.mjs",
    minimo: 60,
    inyecciones: [{ de: "      const inflado = inflados.porAjuste.get(m.id) ?? null;", a: "      const inflado = null;" }],
    esperadas: ["KIMBIES (1.170 → 0, inflado desde antes de la historia valorizable): corrección de stock inflado de origen desconocido, media, resuelta, sin inventar la causa"],
  },
  // ── RETIRO CONTRA CORTE Y CIERRE (2026-12-19) ───────────────────────────
  // La sección 7 de carreraVentaCorte exigía que el corte ganara siempre y daba
  // rojo cuando el retiro llegaba primero, con la caja bien. Ahora acepta los
  // dos órdenes y mira la caja: estos casos prueban que sigue dando rojo cuando
  // la caja queda mal.
  {
    n: "RC-1",
    defecto: "el corte deja de mirar el retiro en preparación: los dos congelan el mismo esperado",
    archivo: "app/api/pos-ventas/cierres/iniciar/route.js",
    suite: "scripts/pruebas-db/carreraVentaCorte.mjs",
    minimo: 80,
    inyecciones: [{ de: "      if (retiroEnCurso) {", a: "      if (false) {" }],
    esperadas: ["el corte que llega segundo se rechaza con 409", "ningún problema en la caja"],
  },
  {
    n: "RC-2",
    defecto: "AUD-55: el cierre directo deja de mirar el retiro en preparación y cierra la caja con el retiro a medio contar",
    archivo: "app/api/pos-ventas/turnos/cerrar/route.js",
    suite: "scripts/pruebas-db/carreraVentaCorte.mjs",
    minimo: 80,
    inyecciones: [{ de: "      if (retiroBloqueante) {", a: "      if (false) {" }],
    esperadas: ["el cierre que llega segundo se rechaza con 409", "ningún problema en la caja"],
  },
  {
    n: "RC-3",
    defecto: "el retiro congela un esperado que no es el fondo más las ventas de su lado de la frontera",
    archivo: "app/api/pos-ventas/retiros/iniciar/route.js",
    suite: "scripts/pruebas-db/carreraVentaCorte.mjs",
    minimo: 80,
    inyecciones: [{
      de: "          efectivoEsperadoCorte: corte.efectivoEsperadoCorte,",
      a: "          efectivoEsperadoCorte: Number(corte.efectivoEsperadoCorte) + 1,",
    }],
    esperadas: ["ningún problema en la caja"],
  },
  // ── El día se corta con la hora de Argentina (2026-12-26) ────────────────
  {
    n: "DA-1",
    defecto: "el Panel corta el día con la hora del servidor",
    archivo: "app/api/dashboard/resumen/route.js",
    suite: "scripts/pruebas-db/cortesDelDiaArgentino.mjs",
    minimo: 10,
    inyecciones: [{ de: "const hoy = inicioDiaArgentina(hoyArgentinaISO());", a: "const hoy = new Date(); hoy.setHours(0, 0, 0, 0);" }],
    esperadas: ["Panel 21:30: la de las 10 y la de las 21:15, items y comisión pendiente del mismo día"],
  },
  {
    n: "DA-2",
    defecto: "Ganancia de compras corta el día con la hora del servidor",
    archivo: "app/api/compras-proveedor/ganancia/route.js",
    suite: "scripts/pruebas-db/cortesDelDiaArgentino.mjs",
    minimo: 10,
    inyecciones: [
      { de: "= inicioDiaArgentina(desde);", a: '= new Date(desde + "T00:00:00");' },
      { de: "= finDiaArgentina(hasta);", a: '= new Date(hasta + "T23:59:59.999");' },
    ],
    esperadas: ["Ganancia: entra la compra de las 22 y no la de las 22 del día anterior"],
  },
  {
    n: "DA-3",
    defecto: "el ranking de clientes corta el día con la hora del servidor",
    archivo: "app/api/clientes/analytics/ranking/route.js",
    suite: "scripts/pruebas-db/cortesDelDiaArgentino.mjs",
    minimo: 10,
    inyecciones: [
      { de: "inicioDiaArgentina(fromStr)", a: 'new Date(fromStr + "T00:00:00")' },
      { de: "finDiaArgentina(toStr)", a: 'new Date(toStr + "T23:59:59.999")' },
    ],
    esperadas: ["Ranking: entra la venta de las 22 y no la de las 22 del día anterior"],
  },
  {
    n: "DA-4",
    defecto: "la Bitácora corta el día con la hora del servidor",
    archivo: "app/api/auditoria/listar/route.js",
    suite: "scripts/pruebas-db/cortesDelDiaArgentino.mjs",
    minimo: 10,
    inyecciones: [
      { de: "inicioDiaArgentina(desde)", a: "new Date(desde)" },
      { de: "finDiaArgentina(hasta)", a: "new Date(new Date(hasta).setHours(23, 59, 59, 999))" },
    ],
    esperadas: ["Bitácora: entra lo de las 22 y no lo de las 22 del día anterior"],
  },
  {
    n: "PR-1.4",
    defecto: "«Coincide» deja en la base lo contado antes de desmarcar",
    archivo: "app/api/compras-proveedor/comprobantes/marcar-revisada/route.js",
    suite: "scripts/pruebas-db/pagoYRegaloEnDosRenglones.mjs",
    minimo: 80,
    inyecciones: [{ de: "body?.comoElPapel === true &&", a: "false &&" }],
    esperadas: ["en la base no queda nada contado"],
  },
  {
    n: "PR-1.5",
    defecto: "la confirmación por chat toma lo pedido como contado, sin pasar por la regla del cierre",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/pagoYRegaloEnDosRenglones.mjs",
    minimo: 40,
    inyecciones: [
      { de: "const contado = loContadoDelCierre({ filas: contadas, recibidos: contados, sueltas, fisicas, kgRecibidos, motivos, porDefecto: pedidas });", a: "const contado = { contados, sueltas, fisicas: inicial.fisicas, kgRecibidos, motivos };" },
    ],
    esperadas: ["18 + 6 en unidades, pago primero, sin tocar nada, por chat", "pedidas 36 y marcado, entran las 24 del papel, por chat"],
  },
  {
    n: "CV-2.2",
    defecto: "por el chat entran los kilos pesados y desmarcados, con las piezas del papel",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/loContadoConRegaloYKilos.mjs",
    minimo: 90,
    inyecciones: [{ de: "  const kgRecibidos = valia.kgRecibidos;", a: "  const kgRecibidos = { ...inicial.kgRecibidos };" }],
    esperadas: ["los kilos en su columna · desmarcado, por el chat: lo que entra, las piezas y lo que se debe"],
  },
  {
    n: "MD-1.2",
    defecto: "por el chat, lo desmarcado se recibe con el motivo de lo contado antes",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/loDesmarcadoYLoDichoPorChat.mjs",
    minimo: 8,
    inyecciones: [{ de: "      ...loRecibido,\n      costos: inicial.costos,", a: "      ...loRecibido,\n      motivos,\n      costos: inicial.costos," }],
    esperadas: ["8 de 10 y desmarcado, por el chat: entra lo del papel, sin motivo"],
  },
  {
    n: "CK-2.1",
    defecto: "dichos 0 kilos por el chat sobre algo desmarcado, entran los del papel",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/loDesmarcadoYLoDichoPorChat.mjs",
    minimo: 8,
    inyecciones: [{ de: "          contados[det] = 0;\n          delete pedidas[det];\n", a: "          contados[det] = 0;\n" }],
    esperadas: ["los kilos en la cantidad · contado 0, desmarcado y dichos 0 kilos"],
  },
  {
    n: "VP-CERO",
    defecto: "con 0 kilos cargados en la pantalla, la vista previa del chat no dice cuánto entra",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/loContadoEnCero.mjs",
    minimo: 60,
    inyecciones: [{ de: "cuerpo.kgRecibidos[det] ?? (enCero ? 0 : null)", a: "cuerpo.kgRecibidos[det] ?? (cuerpo.recibidos[det] === 0 ? 0 : null)" }],
    esperadas: ["los kilos en la cantidad · con 0 kilos en la pantalla: entran 0, y cuánto falta"],
  },
  {
    n: "RM-2.7-aceptado",
    defecto: "aceptar el precio del papel cambia el estimado al pedir",
    archivo: "lib/compras-proveedor/estimadoAlPedir.js",
    suite: "scripts/pruebas-db/estimadoAlPedir.mjs",
    minimo: 3,
    inyecciones: [{ de: "costo: deAntes.get(d.id) ?? d.precioCosto", a: "costo: d.precioCosto" }],
    esperadas: ["aceptar el precio del papel tampoco"],
  },
  {
    n: "RM-2.7-dosveces",
    defecto: "aceptar por segunda vez pisa el precio con el que se pidió",
    archivo: "lib/compras-proveedor/comprobante/aceptarPrecioServer.js",
    suite: "scripts/pruebas-db/estimadoAlPedir.mjs",
    minimo: 3,
    inyecciones: [{ de: "where: { id: { in: hermanos }, precioPedidoPrevio: null },", a: "where: { id: { in: hermanos } }," }],
    esperadas: ["ni aceptarlo por segunda vez"],
  },
  {
    n: "CR-1.2-entra",
    defecto: "la hoja no manda lo que contó, y se escribe un costo distinto del que mostró",
    archivo: "lib/compras-proveedor/comprobante/aceptarPrecioServer.js",
    suite: "scripts/pruebas-db/costoConRegalo.mjs",
    minimo: 20,
    inyecciones: [{ de: "body?.entra && linea.pedidoDetalleId != null", a: "false" }],
    esperadas: ["10 kilos y 2 de regalo, llegaron 11: se cierra por pantalla"],
  },
  {
    n: "CR-1.2-cierre",
    defecto: "cambió lo contado después de aceptar y el cierre no vuelve a preguntar",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/costoConRegalo.mjs",
    minimo: 60,
    inyecciones: [{ de: "aceptadosEnElPapel.get(det.id)?.has(aCentavos(costoDeAhora)) === false", a: "false" }],
    esperadas: ["sin elegir de nuevo no se cierra, y dice qué hacer"],
  },
  {
    n: "CR-1.4-escalas",
    defecto: "con dos pagos en escalas distintas, el chat guarda dos elecciones que chocan y no deja cerrar",
    archivo: "lib/mcp/herramientasCompras.js",
    suite: "scripts/pruebas-db/costoConRegalo.mjs",
    minimo: 60,
    inyecciones: [{ de: "hayDiferencia && f.sinJuntar !== true ?", a: "hayDiferencia ?" }],
    esperadas: ["escalas distintas: se cierra por chat"],
  },
  {
    n: "LP-2.1-caja",
    defecto: "un fiado cobrado en efectivo no entra a la caja, y al cierre parece que sobra",
    archivo: "lib/clientes/cobroDeFiadoServer.js",
    suite: "scripts/pruebas-db/cobroDeFiado.mjs",
    minimo: 2,
    inyecciones: [{ de: "if (medio === MEDIO_EFECTIVO) {", a: "if (medio === null) {" }],
    esperadas: ["en efectivo entra al turno, suma una vez y el cierre da diferencia 0", "sin caja abierta en el local no se cobra nada en efectivo, y dice por qué"],
  },
  {
    n: "LP-2.1-manual",
    defecto: "el fiado cobrado figura como Ingreso manual en el resumen del turno",
    archivo: "lib/caja/movimientosDelTurno.js",
    suite: "scripts/pruebas-db/cobroDeFiado.mjs",
    minimo: 4,
    inyecciones: [{ de: "visibles.filter((m) => !idsDeCobro.has(m.id))", a: "visibles" }],
    esperadas: ["en efectivo entra al turno, suma una vez y el cierre da diferencia 0"],
  },
  {
    n: "LP-2.1-medio",
    defecto: "Tesorería no suma el fiado cobrado por Mercado Pago a su medio",
    archivo: "lib/tesoreria/lecturaTesoreria.js",
    suite: "scripts/pruebas-db/cobroDeFiado.mjs",
    minimo: 4,
    inyecciones: [{ de: "if (c.medio == null || esEfectivo(c.medio)) continue;", a: "continue;" }],
    esperadas: ["con otro medio no toca la caja y Tesorería lo suma a ese medio, sin comisión"],
  },
  {
    n: "LP-2.2",
    defecto: "«No vino» en un producto facturado saca el renglón de la cuenta y la factura deja de cerrar",
    archivo: "lib/compras-proveedor/comprobante/lecturaGuardada.js",
    suite: "scripts/pruebas-db/noVinoFacturado.mjs",
    minimo: 0,
    inyecciones: [{ de: "  const contados = new Set(elegida ?? []);", a: "  const contados = new Set();" }],
    esperadas: ["«No vino», por la pantalla: queda igual que contar 0 y Faltante", "«No vino»: se recibe"],
  },
  {
    n: "LP-2.4",
    defecto: "un renglón igual a uno de un pedido que ya salió no se carga",
    archivo: "app/api/pedidos/cargar-lista/route.js",
    suite: "scripts/pruebas-db/listaDelChatConPedidoPreparado.mjs",
    minimo: 0,
    inyecciones: [{ de: "yaCargados.filter((c) => abiertos.has(c.posTransferenciaId))", a: "yaCargados" }],
    esperadas: ["se piden 3 y se cargan 3"],
  },
  {
    n: "LC-1",
    defecto: "lo comprado por pieza sin ser por kilo entra por kilos estimados y no por lo contado",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/loContadoEntra.mjs",
    minimo: 0,
    inyecciones: [
      { de: '(modoCompra === "UNIDAD" && seMideEnKilos(base))', a: '(modoCompra === "UNIDAD")' },
      { de: "kgReales = kilosEstimados(base, cantRecibida);", a: "kgReales = Number(det.cantidad) * Number(base.pesoReferenciaKg || 1);" },
    ],
    esperadas: ["por unidad, con la compra por pieza: contadas 8, por la pantalla", "por unidad, con la compra por pieza: contadas 12, por la pantalla"],
  },
  {
    n: "LC-2",
    defecto: "sin factura, lo que nadie pesó se estima con lo pedido y no con lo contado",
    archivo: "app/api/compras-proveedor/recibir/[id]/route.js",
    suite: "scripts/pruebas-db/loContadoConRegaloYKilos.mjs",
    minimo: 0,
    inyecciones: [{ de: "kgReales = kilosEstimados(base, cantRecibida);", a: "kgReales = Number(det.cantidad) * Number(base.pesoReferenciaKg || 1);" }],
    esperadas: ["por kilo: contadas 8"],
  },
  {
    n: "LC-3",
    defecto: "se cuentan otras piezas y quedan los kilos del papel",
    archivo: "lib/compras-proveedor/cierreDeRecepcion.js",
    suite: "scripts/pruebas-db/loContadoConRegaloYKilos.mjs",
    minimo: 0,
    inyecciones: [{ de: "if (piezas === null || piezas === piezasDelPapel) return", a: "if (piezas !== 0) return" }],
    esperadas: ["los kilos en su columna · 8 sin tocar los kilos: stock, motivo, costo y deuda", "los kilos en su columna · 12 sin tocar los kilos: el peso promedio"],
  },
  // El desempate por id del listado (`stock_locales/listar`) NO tiene caso acá,
  // y no por olvido: sacado, la suite sigue verde, porque con treinta filas del
  // mismo nombre Postgres devuelve igual un orden estable entre páginas. El
  // defecto es real con tablas grandes y planes paralelos, pero no se puede
  // provocar en una base de prueba; un caso que no se pone rojo no prueba nada.
];

// Sin argumento corren todos. Con un prefijo —`SI-`— solo los casos cuyo número
// empieza así: es para trabajar sobre un módulo sin pagar los minutos de todos.
// Se aceptan varios prefijos a la vez (`FC- TC-1`): un caso entra si empieza
// con cualquiera. `--parte=K/N` reparte lo elegido (scripts/test/repartoDeCasos.mjs).
const { PARTE, ARGUMENTOS } = (() => {
  try {
    const { parte, resto } = leerParte(process.argv.slice(2));
    return { PARTE: parte, ARGUMENTOS: resto };
  } catch (e) {
    console.error(`ABORTADO: ${e.message}`);
    process.exit(2);
  }
})();
const SOLO_LISTAR = ARGUMENTOS.includes("--listar");
const pedidos = ARGUMENTOS.filter((a) => a !== "--listar");
const PREFIJOS = pedidos.length ? pedidos : [""];
const ELEGIDOS = casosDeLaParte(CASOS.filter((c) => PREFIJOS.some((p) => String(c.n).startsWith(p))), PARTE);
if (ELEGIDOS.length === 0) {
  console.log(`✗ ningún caso ${PARTE ? `en la parte ${PARTE.k} de ${PARTE.n} de los que empiezan` : "empieza"} con «${PREFIJOS.join("», «")}»: no se probó nada`);
  process.exit(1);
}
if (SOLO_LISTAR) {
  console.log(ELEGIDOS.map((c) => c.n).join("\n"));
  process.exit(0);
}

// `node_modules` se ENLAZA, no se copia. Copiarlo entero daba un árbol a medias
// —`next/server` dejaba de resolver, con un mensaje que apuntaba a otro lado— y
// además tarda. Enlazado, la resolución sube desde la copia, encuentra el enlace
// y entra al mismo árbol de siempre. Nada de lo que se rompe a propósito vive
// ahí adentro.
//
// Es copia de verdad y no enlace duro: hay suites que escriben archivos del
// árbol (la de sueldos regenera su fixture), y con un enlace duro esa escritura
// caería en el repo.
const copiar = async () => {
  const destino = fs.mkdtempSync(path.join(os.tmpdir(), "contra-db-"));
  const entradas = fs.readdirSync(ORIGEN).filter((e) => e !== "node_modules" && e !== ".git");
  await execFileAsync("cp", ["-a", ...entradas.map((e) => path.join(ORIGEN, e)), destino]);
  fs.symlinkSync(path.join(ORIGEN, "node_modules"), path.join(destino, "node_modules"));
  return destino;
};

/**
 * El entorno del hijo, SIN la marca de registro del cargador de alias.
 *
 * `scripts/alias-loader.mjs` se protege de registrarse en cadena con
 * `__ERPAZUL_ALIAS_LOADER__` en el entorno. Este script corre con el cargador
 * puesto, así que la marca ya está — y heredarla hacía que el hijo importara el
 * cargador y NO lo registrara. El síntoma no se parecía en nada a la causa:
 * `next/server` dejaba de resolver y el mensaje culpaba a `node_modules`, que
 * estaba perfecto.
 */
const entornoHijo = () => {
  const env = { ...process.env };
  delete env.__ERPAZUL_ALIAS_LOADER__;
  return env;
};

// La salida de una suite que se cae puede traer la URL de la base (un error de
// psql imprime sus argumentos). Antes de mostrar nada, la contraseña se tapa.
const CLAVE = decodeURIComponent(ORIGEN_URL.password || "");
const sinSecreto = (t) => {
  let r = String(t).replace(/(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s]+@/g, "$1***@");
  if (CLAVE) r = r.split(CLAVE).join("***");
  return r;
};

// ── LAS ANCLAS SE MIRAN TODAS ANTES DE CORRER NADA ─────────────────────────
//
// Cada inyección tiene que aplicar, y una sola vez. Un ancla que no engancha
// deja el archivo sano y la suite verde, y eso se lee como "el candado no
// sirve" cuando lo que no sirvió fue el destrozo. Se comprueban todas contra
// el árbol de una vez, al principio: un código que cambió y dejó una
// contraprueba apuntando a nada se ve entero en el primer segundo, y no
// desparramado a lo largo de la corrida.
//
// `masArchivos` es para el defecto que está defendido en más de una capa:
// romper una sola no lo produce, y la contraprueba diría "verde" sobre una
// afirmación que sí mira. Se rompen todas las que lo frenan, y recién ahí
// se exige el rojo.
const partesDe = (c) => [{ archivo: c.archivo, inyecciones: c.inyecciones }, ...(c.masArchivos || [])];
function anclasQueNoAplican(c) {
  const problemas = [];
  for (const parte of partesDe(c)) {
    const ruta = path.join(ORIGEN, parte.archivo);
    if (!fs.existsSync(ruta)) {
      problemas.push(`${parte.archivo} no existe`);
      continue;
    }
    let texto = fs.readFileSync(ruta, "utf8");
    for (const iny of parte.inyecciones) {
      const apariciones = texto.split(iny.de).length - 1;
      if (apariciones !== 1) {
        problemas.push(`${parte.archivo}: ${apariciones} coincidencias de «${iny.de.trim()}»`);
        break;
      }
      texto = texto.replace(iny.de, iny.a);
    }
  }
  return problemas;
}

let fallas = 0;
// Cuáles, para el renglón final: el que corre las pruebas de base muestra solo
// las últimas líneas de cada una, y en CI el caso que no probó nada quedaba
// afuera de esa cola —se sabía cuántos, no cuáles—.
const queFallaron = [];
const sueltas = [];
for (const c of ELEGIDOS) {
  const problemas = anclasQueNoAplican(c);
  if (problemas.length > 0) {
    for (const p of problemas) console.log(`✗ ${c.n}  una inyección no aplica en ${p}`);
    fallas++;
    queFallaron.push(c.n);
  } else sueltas.push(c);
}

// Las suites que arman bases con NOMBRE FIJO (no derivado de su DATABASE_URL)
// chocan consigo mismas si corren dos a la vez. Sus casos van de a uno entre
// sí; con los demás, en paralelo.
const SUITES_DE_A_UNA = new Set(["scripts/pruebas-db/empleados.mjs", "scripts/pruebas-db/operadoresPorLocal.mjs"]);
const candados = new Map();
const conCandado = (clave, fn) => {
  if (!clave) return fn();
  const previo = candados.get(clave) || Promise.resolve();
  const r = previo.then(fn);
  candados.set(clave, r.catch(() => {}));
  return r;
};

// ── LA SALIDA DE LA SUITE VA A UN ARCHIVO, NO A UNA TUBERÍA (2026-12-07) ─────
//
// Las suites terminan con `process.exit(1)` cuando algo queda rojo, y acá lo
// rojo es justamente lo que se busca. Con la salida en una tubería, Node la
// escribe en diferido y `process.exit` corta lo pendiente: se perdía el final
// —el "Afirmaciones que pasaron" y la lista `✗ [`—, y el caso salía "la suite
// no llegó a correr" o "NO se pusieron rojas" sobre una suite que había hecho
// exactamente lo esperado. Más casos a la vez = tubería más lenta = más cortes:
// por eso parecía que los casos se pisaban. Medido con un hijo que imprime
// 200.000 renglones y sale con `process.exit(1)`: 0 de 8 conservaron el último
// renglón por tubería. A un archivo, Node escribe en forma sincrónica y no se
// pierde nada.
function correrSuiteAArchivo(raiz, suite, env) {
  const destino = path.join(raiz, ".salida-de-la-suite.log");
  const fd = fs.openSync(destino, "w");
  return new Promise((resolve) => {
    const hijo = spawn("node", ["--import", "./scripts/alias-loader.mjs", suite], { cwd: raiz, env, stdio: ["ignore", fd, fd] });
    let leida = false;
    const leer = (extra = "") => {
      if (leida) return;
      leida = true;
      fs.closeSync(fd);
      resolve(`${fs.readFileSync(destino, "utf8")}${extra}`);
    };
    hijo.on("error", (e) => leer(`\n(no se pudo lanzar la suite: ${e.message})`));
    hijo.on("close", () => leer());
  });
}

async function correrCaso(c) {
  const lineas = [];
  const log = (t) => lineas.push(t);
  const raiz = await copiar();
  let base = null;
  try {
    for (const parte of partesDe(c)) {
      const ruta = path.join(raiz, parte.archivo);
      let texto = fs.readFileSync(ruta, "utf8");
      for (const iny of parte.inyecciones) texto = texto.replace(iny.de, iny.a);
      fs.writeFileSync(ruta, texto);
    }

    try {
      base = await baseDelCaso(c, path.join(raiz, c.archivo));
    } catch (e) {
      // Una migración rota que ni siquiera aplica no prueba nada de la suite.
      log(`✗ ${c.n}  no se pudo armar la base del caso: ${sinSecreto(`${e.stderr || ""}${e.message}`).split("\n")[0]}`);
      return { ok: false, lineas };
    }

    const suite = c.suite || "scripts/pruebas-db/recepcionTransferencias.mjs";
    const salida = await correrSuiteAArchivo(raiz, suite, { ...entornoHijo(), DATABASE_URL: base.url });

    // Que la suite haya CORRIDO: si abortó al montar, el rojo no prueba nada.
    // Las suites cuentan con una de dos formas: la de la mayoría ("Afirmaciones
    // que pasaron: N") y la de las de carrera ("N afirmaciones en verde").
    const corrio = /Afirmaciones que pasaron: (\d+)/.exec(salida) ?? /(\d+) afirmaciones en verde/.exec(salida);
    const pasadas = corrio ? Number(corrio[1]) : 0;
    // El piso es de cada suite: la de compras tiene menos afirmaciones que la de
    // transferencias, y un piso de 100 la daría siempre por no corrida.
    if (pasadas < (c.minimo ?? 100)) {
      log(`✗ ${c.n}  la suite no llegó a correr (${pasadas} afirmaciones): el rojo no vale`);
      // El principio dice si montó; el final, dónde se cayó. Con solo el
      // principio, una suite que se cortó a mitad se veía igual que una sana.
      const renglones = sinSecreto(salida).split("\n");
      log([...renglones.slice(0, 6), ...(renglones.length > 18 ? ["…"] : []), ...renglones.slice(Math.max(6, renglones.length - 12))].map((l) => `     | ${l}`).join("\n"));
      return { ok: false, lineas };
    }

    const faltantes = c.esperadas.filter((t) => !salida.includes(`✗ [`) || !salida.includes(t + " —"));
    if (faltantes.length === 0) {
      log(`✓ ${c.n}  ${c.defecto} → ROJO en: ${c.esperadas.join(" · ")}`);
      return { ok: true, lineas };
    }
    log(`✗ ${c.n}  ${c.defecto} → NO se pusieron rojas: ${faltantes.join(" · ")}`);
    // Lo que SÍ se puso rojo dice si el destrozo pegó en otro lado o en nada.
    const rojas = sinSecreto(salida).split("\n").filter((l) => l.includes("✗")).slice(0, 8);
    log(rojas.length ? rojas.map((l) => `     | ${l.trim()}`).join("\n") : "     | (la suite quedó entera en verde)");
    return { ok: false, lineas };
  } finally {
    if (base) await base.tirar().catch((e) => log(`  (no se pudo tirar la base del caso: ${e.message})`));
    fs.rmSync(raiz, { recursive: true, force: true });
  }
}

// Cuántos a la vez: uno por núcleo. Cada caso pasa la mayor parte del tiempo
// esperando a Postgres, pero Postgres corre en la misma máquina, así que más
// hilos que núcleos solo se pisan. Se puede pisar con CONTRAPRUEBAS_EN_PARALELO.
const EN_PARALELO = Math.max(1, Number(process.env.CONTRAPRUEBAS_EN_PARALELO) || os.availableParallelism());
const inicio = Date.now();
const tiempos = [];
// Se mide el caso corriendo, sin lo que esperó a otro de su misma suite.
const medirCaso = async (c) => {
  const desde = Date.now();
  try {
    return await correrCaso(c);
  } finally {
    tiempos.push({ que: `el caso ${c.n}`, ms: Date.now() - desde });
  }
};
if (sueltas.length > 0) {
  // ESCRITURA: la fábrica exige servidor local y NODE_ENV distinto de production.
  admin = await crearClientePrisma({ nivel: ESCRITURA, url: urlDeBase("postgres").toString() });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${PLANTILLA}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${PLANTILLA}" TEMPLATE template0`);
    aplicarMigraciones(urlDeBase(PLANTILLA).toString());
    const pendientes = [...sueltas];
    const trabajador = async () => {
      while (pendientes.length > 0) {
        const c = pendientes.shift();
        const clave = SUITES_DE_A_UNA.has(c.suite) ? c.suite : null;
        const r = await conCandado(clave, () => medirCaso(c)).catch((e) => ({
          ok: false,
          lineas: [`✗ ${c.n}  la contraprueba se cayó: ${sinSecreto(e?.message || e)}`],
        }));
        for (const l of r.lineas) console.log(l);
        if (!r.ok) {
          fallas++;
          queFallaron.push(c.n);
        }
      }
    };
    await Promise.all(Array.from({ length: EN_PARALELO }, trabajador));
  } finally {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${PLANTILLA}" WITH (FORCE)`).catch(() => {});
    await admin.$disconnect();
  }
}

console.log(`\n(${ELEGIDOS.length} casos, ${EN_PARALELO} a la vez, ${Math.round((Date.now() - inicio) / 1000)} s)`);
const entera = PARTE ? `la parte ${PARTE.k} de ${PARTE.n} de las contrapruebas de base` : "las contrapruebas de base";
for (const l of resumenDeTiempos(tiempos, { que: entera, ms: Date.now() - inicio, topeMs: topeDelJobMs(process.env) })) console.log(l);
console.log(fallas === 0
  ? `${ELEGIDOS.length}/${ELEGIDOS.length} contrapruebas de base en rojo, como corresponde`
  : `${fallas} contrapruebas de base NO probaron nada: ${queFallaron.join(", ")}`);
process.exit(fallas === 0 ? 0 : 1);
