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

/** Saca las URLs de base de una salida antes de mostrarla: llevan la clave. */
export function sinSecretos(texto) {
  return String(texto ?? "").replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://…");
}
