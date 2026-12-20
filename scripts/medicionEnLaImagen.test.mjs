// LA MEDICIÓN DE DAÑOS VIAJA EN LA IMAGEN CON TODO LO QUE IMPORTA, Y NADA MÁS.
//
// `scripts/medir-danos-auditoria.mjs` se corre en producción dentro de un
// contenedor de la imagen, y la imagen no lleva `scripts/` ni `lib/`: el
// Dockerfile copia a `/app/medicion` una lista de archivos escrita a mano. Si
// mañana `costoPorUnidadFisica` importa un archivo más, la lista queda corta,
// la imagen compila igual y el script explota recién en el VPS, el único día
// que se corre. Este candado recorre los imports del script —recursivo, hasta
// el fondo— y exige que la lista del Dockerfile sea EXACTAMENTE ese conjunto,
// con las mismas rutas relativas, y que lo de afuera sea solo lo que la imagen
// ya tiene: `@prisma/client` y los módulos de Node. Un `@/` no resuelve fuera
// de Next: tampoco puede aparecer.

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importsDe } from "./lib/importsDeArchivo.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ENTRADA = "scripts/medir-danos-auditoria.mjs";
const DESTINO = "./medicion/";

/** Lo que importa la entrada, recursivo: { locales: [rutas del repo], externos: [especificadores] }. */
export function cierreDeImports(entrada, leer = (f) => readFileSync(path.join(RAIZ, f), "utf8")) {
  const locales = new Set();
  const externos = new Set();
  const pendientes = [entrada];
  while (pendientes.length) {
    const archivo = pendientes.shift();
    if (locales.has(archivo)) continue;
    locales.add(archivo);
    for (const esp of importsDe(leer(archivo))) {
      if (esp.startsWith(".")) pendientes.push(path.posix.normalize(path.posix.join(path.posix.dirname(archivo), esp)));
      else externos.add(esp);
    }
  }
  return { locales: [...locales].sort(), externos: [...externos].sort() };
}

/** Lo que el Dockerfile copia a /app/medicion: ruta del repo → ruta bajo medicion/. */
export function copiadoALaMedicion(dockerfile) {
  const copias = [];
  for (const linea of dockerfile.split("\n")) {
    const m = linea.match(/^COPY\s+--from=builder\s+(.+)$/);
    if (!m) continue;
    const partes = m[1].trim().split(/\s+/).filter((p) => !p.startsWith("--"));
    const destino = partes.pop();
    if (!destino.startsWith(DESTINO)) continue;
    for (const origen of partes) {
      const repo = origen.replace(/^\/app\//, "");
      copias.push({ repo, imagen: path.posix.join(destino.slice(2), path.posix.basename(repo)) });
    }
  }
  return copias;
}

const EXTERNOS_QUE_LA_IMAGEN_TIENE = (esp) => esp === "@prisma/client" || esp.startsWith("node:");

test("el Dockerfile copia a /app/medicion exactamente lo que el script importa, con las mismas rutas", () => {
  const { locales } = cierreDeImports(ENTRADA);
  for (const f of locales) assert.ok(existsSync(path.join(RAIZ, f)), `${f} existe`);
  const copias = copiadoALaMedicion(readFileSync(path.join(RAIZ, "Dockerfile"), "utf8"));
  assert.deepEqual(copias.map((c) => c.repo).sort(), locales);
  for (const c of copias) assert.equal(c.imagen, `medicion/${c.repo}`, `${c.repo} queda en la misma ruta relativa`);
});

test("lo que importa de afuera ya está en la imagen: @prisma/client y Node, ningún alias @/", () => {
  const { externos } = cierreDeImports(ENTRADA);
  assert.deepEqual(externos.filter((e) => !EXTERNOS_QUE_LA_IMAGEN_TIENE(e)), []);
  assert.ok(externos.includes("@prisma/client"), "llega a la base por la fábrica");
});

test("la medición se declara módulo ES dentro de la imagen", () => {
  const dockerfile = readFileSync(path.join(RAIZ, "Dockerfile"), "utf8");
  assert.match(dockerfile, /RUN echo '\{"type":"module"\}' > \.\/medicion\/package\.json/);
  assert.ok(dockerfile.indexOf("./medicion/package.json") < dockerfile.indexOf("USER node"), "se escribe antes de bajar a node");
});

test("contraprueba: un import nuevo en la cadena deja la lista corta y se ve", () => {
  const real = (f) => readFileSync(path.join(RAIZ, f), "utf8");
  const conUnoMas = (f) => (f === "lib/precios/redondeo.js" ? `${real(f)}\nimport "./nuevo.js";` : f === "lib/precios/nuevo.js" ? "" : real(f));
  const { locales } = cierreDeImports(ENTRADA, conUnoMas);
  const copiados = copiadoALaMedicion(readFileSync(path.join(RAIZ, "Dockerfile"), "utf8")).map((c) => c.repo).sort();
  assert.ok(locales.includes("lib/precios/nuevo.js"));
  assert.notDeepEqual(copiados, locales);
});

test("contraprueba: un alias @/ o un paquete que la imagen no tiene se ve", () => {
  const real = (f) => readFileSync(path.join(RAIZ, f), "utf8");
  const conAlias = (f) => (f === "lib/precios/redondeo.js" ? `${real(f)}\nimport x from "@/lib/algo";\nimport y from "zod";` : real(f));
  const { externos } = cierreDeImports(ENTRADA, conAlias);
  assert.deepEqual(externos.filter((e) => !EXTERNOS_QUE_LA_IMAGEN_TIENE(e)), ["@/lib/algo", "zod"]);
});
