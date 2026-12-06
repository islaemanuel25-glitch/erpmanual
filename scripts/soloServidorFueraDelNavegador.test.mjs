// scripts/soloServidorFueraDelNavegador.test.mjs
//
// NADA DE SOLO SERVIDOR LLEGA AL NAVEGADOR (2026-12-07).
//
// El 2026-12-06 la sesión de prueba del MCP (41606af7) hizo que
// `lib/stock/libro/libroStock.js` importara `origenDeTransaccion.js`, que
// importa `pruebaEnCurso.js`, que importa `lib/auditoria/contexto.js`, que usa
// `node:async_hooks`. La pantalla de Control de stock carga `libroStock.js` en
// el navegador (por `controlStock.js` y `useControlStock.js`), y `next build`
// se cortó ahí. Los 11.290 candados y las 74 pruebas de base estaban en verde:
// ninguno compila para el navegador. Este lo mira sin compilar.
//
// CÓMO: parte de cada archivo con la directiva "use client" —lo que Next manda
// al navegador— y recorre sus imports, recursivamente, hasta el fondo. Si llega
// a un módulo de Node (`node:*` o cualquier nombre de `builtinModules`), a un
// paquete de solo servidor o a `lib/auditoria/contexto.js`, falla con el camino
// completo. No hay una lista de archivos a mano: lo que se agregue mañana entra
// solo.
//
// Enumera con `git ls-files --cached --others --exclude-standard`: un archivo
// recién escrito y sin commitear también cuenta (regla 10 de CLAUDE.md).

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Paquetes que no tienen versión para el navegador, con su motivo. */
const PAQUETES_DE_SERVIDOR = Object.freeze({
  "@prisma/client": "Es el cliente de la base: abre conexiones y carga el .env.",
  "server-only": "Existe justamente para que esto no llegue al navegador.",
  pg: "Habla con PostgreSQL por TCP.",
});

/** Archivos del repo que son de servidor aunque no importen Node directo. */
const ARCHIVOS_DE_SERVIDOR = Object.freeze({
  "lib/auditoria/contexto.js": "Guarda el contexto de la auditoría con AsyncLocalStorage.",
});

const MODULOS_DE_NODE = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));

export function esDeServidor(especificador) {
  if (especificador.startsWith("node:")) return `módulo de Node (${especificador})`;
  if (MODULOS_DE_NODE.has(especificador) || MODULOS_DE_NODE.has(especificador.split("/")[0])) return `módulo de Node (${especificador})`;
  const paquete = especificador.startsWith("@") ? especificador.split("/").slice(0, 2).join("/") : especificador.split("/")[0];
  if (PAQUETES_DE_SERVIDOR[paquete]) return `paquete de servidor (${paquete}): ${PAQUETES_DE_SERVIDOR[paquete]}`;
  return null;
}

/** El código sin comentarios: un import nombrado en prosa no es un import. */
export const sinComentarios = (texto) => texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

/** Los especificadores que importa un archivo: estáticos, re-exportados y dinámicos. */
export function importsDe(texto) {
  const codigo = sinComentarios(texto);
  const out = new Set();
  for (const re of [
    /\bfrom\s*["']([^"'\n]+)["']/g,
    /(?:^|[;\s])import\s*["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ]) {
    for (const m of codigo.matchAll(re)) out.add(m[1]);
  }
  return [...out];
}

/** ¿Empieza con "use client"? Solo comentarios y espacios pueden ir antes. */
export const esDeCliente = (texto) => /^\s*["']use client["']/.test(sinComentarios(texto));

const EXTENSIONES = ["", ".js", ".jsx", ".mjs", ".ts", ".tsx", "/index.js", "/index.jsx", "/index.mjs"];
const NO_ES_CODIGO = /\.(css|scss|json|svg|png|jpe?g|gif|webp|ico|woff2?|txt|md)$/i;

/** De un especificador a un archivo del repo, o null si es un paquete. */
const existeEnDisco = (f) => existsSync(f) && statSync(f).isFile();

function resolver(desde, especificador, existe = existeEnDisco) {
  let base;
  if (especificador.startsWith("@/")) base = path.join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith(".")) base = path.resolve(path.dirname(desde), especificador);
  else return null;
  for (const ext of EXTENSIONES) {
    const f = base + ext;
    if (existe(f)) return f;
  }
  return undefined;
}

const rel = (f) => path.relative(RAIZ, f).split(path.sep).join("/");

/**
 * Recorre desde cada entrada y devuelve los caminos que llegan a algo de
 * servidor: [{ entrada, camino: [archivos…], motivo }].
 */
export function caminosAlServidor(entradas, { leer = (f) => readFileSync(f, "utf8"), existe = existeEnDisco } = {}) {
  const hallazgos = [];
  const visto = new Map(); // archivo → primer camino que llegó
  const pendientes = entradas.map((e) => [e, [e]]);
  while (pendientes.length) {
    const [archivo, camino] = pendientes.shift();
    if (visto.has(archivo)) continue;
    visto.set(archivo, camino);
    const propio = ARCHIVOS_DE_SERVIDOR[rel(archivo)];
    if (propio) {
      hallazgos.push({ camino: camino.map(rel), motivo: `${rel(archivo)}: ${propio}` });
      continue;
    }
    let texto;
    try {
      texto = leer(archivo);
    } catch {
      continue;
    }
    for (const esp of importsDe(texto)) {
      if (NO_ES_CODIGO.test(esp)) continue;
      const motivo = esDeServidor(esp);
      if (motivo) {
        hallazgos.push({ camino: camino.map(rel), motivo: `importa ${motivo}` });
        continue;
      }
      const destino = resolver(archivo, esp, existe);
      if (destino) pendientes.push([destino, [...camino, destino]]);
    }
  }
  return { hallazgos, recorridos: visto.size };
}

function archivosDeCliente() {
  const lista = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", "app", "components", "lib", "hooks", "context"], {
    cwd: RAIZ,
    encoding: "utf8",
  })
    .split("\n")
    .filter((f) => /\.(js|jsx|mjs|ts|tsx)$/.test(f) && !/\.test\.mjs$/.test(f))
    .map((f) => path.join(RAIZ, f))
    .filter((f) => existsSync(f));
  return lista.filter((f) => esDeCliente(readFileSync(f, "utf8")));
}

test("ningún archivo alcanzable desde un componente de cliente importa algo de solo servidor", () => {
  const entradas = archivosDeCliente();
  assert.ok(entradas.length > 100, `encontré solo ${entradas.length} archivos "use client": el censo está mal`);
  const { hallazgos, recorridos } = caminosAlServidor(entradas);
  assert.ok(recorridos > entradas.length, "no recorrió ningún import");
  const informe = hallazgos.map((h) => `  ${h.camino.join("\n    → ")}\n    ✗ ${h.motivo}`).join("\n\n");
  assert.deepEqual(hallazgos.length, 0, `Llegan al navegador cosas de solo servidor (next build se corta):\n\n${informe}`);
});

test("el recorrido detecta el caso del 2026-12-06: un import indirecto de contexto.js", () => {
  const archivos = {
    [path.join(RAIZ, "app/x/page.jsx")]: '"use client";\nimport { a } from "@/lib/x/puro";',
    [path.join(RAIZ, "lib/x/puro.js")]: 'import { b } from "./libro.js";',
    [path.join(RAIZ, "lib/x/libro.js")]: 'import { c } from "../auditoria/contexto.js";\nimport "./otro";',
    [path.join(RAIZ, "lib/x/otro.jsx")]: '// import fs from "node:fs";\nexport const d = await import("node:async_hooks");',
    [path.join(RAIZ, "lib/auditoria/contexto.js")]: 'import { AsyncLocalStorage } from "node:async_hooks";',
  };
  const fs = { leer: (f) => archivos[f], existe: (f) => f in archivos };
  const { hallazgos } = caminosAlServidor([path.join(RAIZ, "app/x/page.jsx")], fs);
  assert.deepEqual(hallazgos, [
    { camino: ["app/x/page.jsx", "lib/x/puro.js", "lib/x/libro.js", "lib/auditoria/contexto.js"], motivo: "lib/auditoria/contexto.js: Guarda el contexto de la auditoría con AsyncLocalStorage." },
    { camino: ["app/x/page.jsx", "lib/x/puro.js", "lib/x/libro.js", "lib/x/otro.jsx"], motivo: "importa módulo de Node (node:async_hooks)" },
  ]);
  // Sin el import, nada.
  archivos[path.join(RAIZ, "lib/x/puro.js")] = "export const b = 1;";
  assert.deepEqual(caminosAlServidor([path.join(RAIZ, "app/x/page.jsx")], fs).hallazgos, []);
  assert.match(esDeServidor("node:async_hooks"), /módulo de Node/);
  assert.match(esDeServidor("async_hooks"), /módulo de Node/);
  assert.match(esDeServidor("fs/promises"), /módulo de Node/);
  assert.match(esDeServidor("@prisma/client"), /paquete de servidor/);
  assert.equal(esDeServidor("react"), null);
  assert.equal(esDeServidor("@/lib/x"), null);
  // Un import en un comentario no cuenta; uno dinámico, sí.
  assert.deepEqual(importsDe('// import x from "node:fs"\nconst m = await import("node:fs");'), ["node:fs"]);
  assert.equal(esDeCliente('// cabecera\n"use client";\nexport default 1'), true);
  assert.equal(esDeCliente('import x from "y";\n"use client";'), false);
});
