// scripts/test/corridaDeBase.mjs
//
// QUÉ PRUEBAS CONTRA LA BASE SE CORREN Y CUÁNDO LA CORRIDA ES ROJA. Puro: lo
// usa `scripts/test/correrPruebasDeBase.mjs` (`npm run test:db`) y lo afirma
// `scripts/test/corridaDeBase.test.mjs`.
//
// ── POR QUÉ EXISTE ─────────────────────────────────────────────────────────
//
// Cada prueba de `scripts/pruebas-db/` ya imprime sus fallas y sale con error.
// Pero nadie las corría todas juntas: cada una se corría a mano cuando alguien
// tocaba su módulo. Así cuatro quedaron en rojo semanas —una desde el
// 2026-10-14— sin que nadie lo notara, porque la que se rompía no era la que
// se estaba mirando. Un rojo que no se ve es un verde para todos.
//
// La lista sale de `git ls-files --cached --others --exclude-standard`: una
// prueba recién escrita entra sola (regla 10 del CLAUDE.md). Lo que vive en
// `scripts/pruebas-db/` y NO es una prueba está en una lista con su motivo, no
// en un `if`.

export const CARPETA = "scripts/pruebas-db/";

/** Lo que vive en la carpeta y no es una prueba: no afirma nada solo. */
export const NO_SON_PRUEBAS = Object.freeze({
  "scripts/pruebas-db/carreraForzada.mjs":
    "Ayudante: retiene el candado del local para forzar una carrera. Lo importan cobroIdempotente y cobrosOffline.",
  "scripts/pruebas-db/fixturePos.mjs":
    "Ayudante: el producto vendible y el operador de caja que piden las pruebas del POS.",
  "scripts/pruebas-db/fixtureTurnoOperativo.mjs":
    "Ayudante: el turno operativo del catálogo que piden las pruebas que abren caja.",
  "scripts/pruebas-db/sembrar-visual-medios-cobro.mjs":
    "Siembra escenarios para mirar Cobros; no afirma nada y pide un archivo de pantallas por argumento.",
  "scripts/pruebas-db/revisar-deriva.mjs":
    "Herramienta: lee por argumento la salida de `prisma migrate diff --script`; sin ella sale con 2 sin afirmar nada.",
  "scripts/pruebas-db/listasRendimiento.mjs":
    "Medición de rendimiento (--guardar / --comparar una huella): necesita pg_stat_statements y se corre a propósito.",
  "scripts/pruebas-db/simular-historial-produccion.mjs":
    "Medición del despliegue sobre una base efímera: contesta una pregunta, no afirma un comportamiento.",
});

/** Cuánto puede tardar una prueba antes de que el corredor la corte. */
export const TOPE_POR_PRUEBA_MS = 20 * 60 * 1000;

/**
 * Las que corren SOLAS, después del resto y sin nada al lado, con su motivo y,
 * si el tope de todas no le sirve, el suyo (`topeMs`).
 * Las demás van de a varias a la vez, cada una en su base (ver el corredor).
 */
export const CORREN_SOLAS = Object.freeze({
  "scripts/pruebas-db/contrapruebasRevision.mjs": {
    motivo:
      "Reparte sus casos entre todos los núcleos por su cuenta, cada uno en su base: junto a otras pruebas se pisarían por la CPU y tardaría más, no menos.",
    // Entera solo corre fuera de GitHub: allá va en partes, una máquina cada
    // una (el job `contrapruebas_de_base`). En una sola máquina ya llegó a los
    // veinte minutos con 273 casos, y cada arreglo agrega alguno.
    topeMs: 60 * 60 * 1000,
  },
  "scripts/pruebas-db/topesDeTransaccion.mjs": {
    motivo:
      "Mide cuánto tarda cada transacción contra su tope: con otras pruebas peleando la CPU mediría la carga de la máquina, no la herramienta.",
  },
  "scripts/pruebas-db/aud5RendimientoAnomalias.mjs": {
    motivo:
      "Siembra ~185.000 movimientos y ~90.000 ventas (unos 30 s) y cronometra consultar_anomalias_operativas a 90 días contra el tope del conector: junto a otras pruebas mediría la CPU de la máquina, no la consulta.",
  },
});

/** El tope de una prueba: el propio si lo tiene, si no el de todas. */
export function topeDe(archivo) {
  return CORREN_SOLAS[archivo]?.topeMs ?? TOPE_POR_PRUEBA_MS;
}

/**
 * Qué pruebas pidió quien llama: todas, solo las nombradas, o todas menos las
 * de `--sin=nombre`. Un nombre que no existe LANZA: sacar de menos o correr de
 * menos en silencio se leería como cubierto.
 */
export function elegirPruebas(todas, argumentos) {
  const nombre = (a) => a.split("/").pop().replace(/\.mjs$/, "");
  const sin = argumentos.filter((a) => a.startsWith("--sin=")).map((a) => a.slice("--sin=".length));
  const pedidas = argumentos.filter((a) => !a.startsWith("--sin="));
  const inexistentes = [...pedidas, ...sin].filter((p) => !todas.some((a) => nombre(a) === p));
  if (inexistentes.length) throw new Error(`no existen como prueba: ${inexistentes.join(", ")}`);
  return {
    aCorrer: todas.filter((a) => (pedidas.length === 0 || pedidas.includes(nombre(a))) && !sin.includes(nombre(a))),
    afuera: todas.filter((a) => sin.includes(nombre(a))),
  };
}

/**
 * Las que tardan mucho más que el resto, medidas el 2026-12-06 corriendo de a
 * cuatro: arrancan primero para que no queden solas al final con los demás
 * núcleos parados. Solo cambia el ORDEN: una que falte acá o sobre corre igual.
 */
export const LENTAS_PRIMERO = Object.freeze([
  "scripts/pruebas-db/recuperacionLibroStock.mjs", // 130 s: retiene candados con pg_sleep a propósito
  "scripts/pruebas-db/recuperacionLibroCostos.mjs", // 98 s: ídem
  "scripts/pruebas-db/libroStock.mjs", // 79 s
  "scripts/pruebas-db/stockDiario.mjs", // 45 s
  "scripts/pruebas-db/migracionCajaPorOperador.mjs", // 43 s
  "scripts/pruebas-db/libroCostos.mjs", // 37 s
  "scripts/pruebas-db/pedidosEnviarCancelar.mjs", // 27 s
]);

/** Qué va en paralelo (las lentas primero) y qué solo, sin perder ninguna. */
export function planDeCorrida(lista) {
  const todas = Array.isArray(lista) ? lista : [];
  const enParalelo = todas.filter((a) => !Object.hasOwn(CORREN_SOLAS, a));
  const lentas = LENTAS_PRIMERO.filter((a) => enParalelo.includes(a));
  return {
    enParalelo: [...lentas, ...enParalelo.filter((a) => !lentas.includes(a))],
    solas: todas.filter((a) => Object.hasOwn(CORREN_SOLAS, a)),
  };
}

/**
 * El nombre de la base propia de una prueba: el de la base de la corrida, una
 * marca y el nombre del archivo. Dos pruebas nunca comparten nombre, y cabe en
 * los 63 caracteres de Postgres (si no cabe, se corta y se le agrega una
 * huella del nombre completo, para que dos cortes no choquen).
 */
export function nombreDeBaseDePrueba(base, archivo) {
  const nombre = String(archivo).split("/").pop().replace(/\.mjs$/, "");
  const limpio = nombre.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const entero = `${base}_t_${limpio}`;
  if (entero.length <= 63) return entero;
  let h = 0;
  for (const ch of nombre) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const huella = h.toString(36);
  return `${entero.slice(0, 62 - huella.length)}_${huella}`;
}

/** Las pruebas a correr, de la lista de archivos del repo, en orden. */
export function pruebasDeBase(archivos) {
  return [...new Set(archivos)]
    .filter((a) => a.startsWith(CARPETA) && a.endsWith(".mjs"))
    .filter((a) => !a.slice(CARPETA.length).includes("/"))
    .filter((a) => !Object.hasOwn(NO_SON_PRUEBAS, a))
    .sort();
}

/**
 * El veredicto de una prueba, de cómo terminó su proceso: verde SOLO si salió
 * con 0 por sí misma. Una que se colgó (la cortó el tope), que murió por una
 * señal o que no llegó a arrancar es roja: no probó nada.
 */
export function veredicto({ status, signal = null, error = null } = {}) {
  if (error?.code === "ETIMEDOUT") return "colgada";
  if (error) return "no_corrio";
  if (signal) return "colgada";
  return status === 0 ? "verde" : "roja";
}

/**
 * El resumen de la corrida: una línea por prueba que no quedó verde, con su
 * motivo, y el código de salida. Una corrida sin pruebas también es roja: no
 * vale como verde.
 */
export function resumenDeCorrida(resultados) {
  const lista = Array.isArray(resultados) ? resultados : [];
  const malas = lista.filter((r) => veredicto(r) !== "verde");
  const lineas = [];
  if (lista.length === 0) {
    lineas.push("No se corrió ninguna prueba contra la base. La corrida no vale.");
    return { lineas, codigo: 1, malas };
  }
  lineas.push(`${lista.length - malas.length} de ${lista.length} pruebas contra la base en verde.`);
  for (const r of malas) {
    const v = veredicto(r);
    const motivo = v === "colgada" ? "se colgó o la cortó el tope" : v === "no_corrio" ? "no arrancó" : `salió con ${r.status}`;
    lineas.push(`  ✗ ${r.archivo} — ${motivo}`);
  }
  return { lineas, codigo: malas.length ? 1 : 0, malas };
}

/**
 * Las afirmaciones que fallaron, sacadas de la salida de una prueba: el bloque
 * entero de cada `not ok` de `node:test` (hasta el `...` que cierra su
 * detalle) y cada renglón `✗` de las que llevan su propia cuenta. La corrida
 * mostraba solo el final de la salida, y el detalle de una afirmación que no
 * fuera la última quedaba cortado: en CI hubo un rojo que nadie pudo
 * identificar. Con tope de renglones, para que una salida enorme no tape todo.
 */
export function afirmacionesQueFallaron(salida, tope = 200) {
  const renglones = String(salida ?? "").split("\n");
  const out = [];
  let adentro = false;
  for (const r of renglones) {
    if (/^\s*not ok \d+/.test(r)) {
      adentro = true;
      out.push(r);
      continue;
    }
    if (adentro) {
      out.push(r);
      if (/^\s*\.\.\.\s*$/.test(r)) adentro = false;
      continue;
    }
    if (/^\s*✗ /.test(r)) out.push(r);
  }
  return out.length > tope ? [...out.slice(0, tope), `… y ${out.length - tope} renglones más`] : out;
}

/** Saca las URLs de base de una salida antes de mostrarla: llevan la clave. */
export function sinSecretos(texto) {
  return String(texto ?? "").replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://…");
}
