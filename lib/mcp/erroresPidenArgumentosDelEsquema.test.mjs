// CANDADO GENERAL: NINGÚN MENSAJE DE UNA HERRAMIENTA DEL MCP PIDE UN ARGUMENTO
// QUE SU ESQUEMA NO ACEPTA (2026-12-09).
//
// Por qué existe: en producción, ejecutar_chequeos_salud le contestó a un
// administrador sin ubicación que no sabía de qué empresa era, y el chat lo
// volvió a llamar con `localId: 1`. El esquema —`additionalProperties: false`—
// lo rechazó: la herramienta pedía algo que su propia puerta no deja pasar. Ni
// el build ni los candados lo veían, porque el mensaje y el esquema son dos
// lugares distintos que nadie comparaba. Éste los compara, en TODAS.
//
// Cómo mira, porque un candado que busca texto tiene que decir qué texto:
//
//   · El universo son las herramientas que publica el servidor
//     (`herramientasDeLaConexion({ puedeEscribir: true })`), y cada una tiene
//     que encontrarse en el fuente por su `nombre: "…"`: si alguna no aparece,
//     rojo, así ninguna queda afuera sin que se vea.
//   · De cada herramienta se juntan los MENSAJES que puede devolver: las
//     cadenas con prosa (con un espacio) de su objeto y de todo lo que su
//     código nombra, siguiendo las declaraciones de su archivo y las que importa
//     de `lib/` —recursivo—. Se sacan los comentarios antes de mirar (regla 5:
//     un candado que mira código encuentra la prosa), y no cuentan la
//     `descripcion`, el `titulo`, los `.describe(…)` del esquema ni lo que va a
//     la consola: eso no lo recibe nadie como respuesta.
//   · Un mensaje PIDE un argumento cuando nombra un identificador con forma de
//     argumento: camelCase y que sea argumento de alguna herramienta, o que
//     termine en `Id`. Ese nombre tiene que estar en el esquema que se publica
//     (`argumentosDe`). Las dos mitades de un par de dos pasos comparten la
//     función, así que valen los argumentos del par.
//   · Los mensajes del ARMAZÓN —los que pone el servidor antes de correr la
//     herramienta— se miran aparte y con su regla: el confirmacionId solo lo
//     pide a las que aplican, `sesionPrueba` a las que caen en una prueba y el
//     local a las que `usaLocal`.
//
// Qué NO mira, dicho para que no se lea como cubierto: los mensajes de las
// rutas de `app/api` que una herramienta llama por adentro (hablan de SUS
// parámetros, que la herramienta llena sola) y los que se arman en tiempo de
// ejecución con un nombre que no está escrito en el fuente.
//
// La contraprueba está abajo, sobre el fuente REAL con un defecto inyectado en
// memoria: volver a sacar el `localId` del esquema de las de diagnóstico, y
// hacer que un error pida un argumento que nadie tiene.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const { herramientasDeLaConexion, argumentosDe, anotaEnPrueba, opcionesDeResultado } = await import("./servidorMcp.js");
const { resultadoDeHerramienta } = await import("./resultado.js");
const { esEjecucionDeDosPasos, PREFIJO_PREVISUALIZAR } = await import("./dosPasos.js");

const RAIZ = process.cwd();

// ── EL LECTOR DE FUENTE ────────────────────────────────────────────────────

/**
 * Separa un fuente en código y cadenas. En `codigo` los comentarios y el
 * contenido de las cadenas quedan en blanco (mismas posiciones), así que
 * contar llaves o buscar nombres no tropieza con prosa. `sinComentarios`
 * conserva las cadenas, para leer los `import`.
 */
export function tokenizar(src) {
  const codigo = src.split("");
  const sinComentarios = src.split("");
  const cadenas = [];
  const blanquear = (arr, a, b) => {
    for (let k = a; k < b; k++) if (arr[k] !== "\n") arr[k] = " ";
  };
  // Pila de modos: "c" código; { t: profundidad } código dentro de `${}`.
  const pila = [];
  let i = 0;
  let ultimo = ""; // último carácter significativo del código, para distinguir una regex
  const PREVIOS_DE_REGEX = "(,=:[!&|?{};+-*%<>~^";
  const leerPlantilla = () => {
    // i está sobre el backtick de apertura (o tras el `}` de un `${}`)
    const ini = i;
    let texto = "";
    i++;
    while (i < src.length) {
      const ch = src[i];
      if (ch === "\\") { texto += src[i + 1] ?? ""; i += 2; continue; }
      if (ch === "`") { i++; return { ini, fin: i, texto, abierta: false }; }
      if (ch === "$" && src[i + 1] === "{") {
        i += 2;
        // `${NOMBRE}` suelto queda marcado: si es una constante de texto, el
        // análisis lo reemplaza por su valor (así ve "pasando localId" en
        // `pasando ${ARGUMENTO_EMPRESA}`). Cualquier otra expresión, " … ".
        const suelto = /^\s*([A-Za-z_$][\w$]*)\s*\}/.exec(src.slice(i, i + 80));
        return { ini, fin: i, texto: texto + (suelto ? `\u0001${suelto[1]}\u0001` : " … "), abierta: true };
      }
      texto += ch;
      i++;
    }
    return { ini, fin: i, texto, abierta: false };
  };
  let plantillaEnCurso = null; // { ini, texto } de la plantilla cuyo `${}` se está leyendo
  const plantillas = [];
  while (i < src.length) {
    const ch = src[i];
    const sig = src[i + 1];
    if (ch === "/" && sig === "/") {
      const fin = src.indexOf("\n", i) === -1 ? src.length : src.indexOf("\n", i);
      blanquear(codigo, i, fin);
      blanquear(sinComentarios, i, fin);
      i = fin;
      continue;
    }
    if (ch === "/" && sig === "*") {
      const f = src.indexOf("*/", i + 2);
      const fin = f === -1 ? src.length : f + 2;
      blanquear(codigo, i, fin);
      blanquear(sinComentarios, i, fin);
      i = fin;
      continue;
    }
    if (ch === "/" && (ultimo === "" || PREVIOS_DE_REGEX.includes(ultimo) || /\b(return|typeof|case)\s*$/.test(src.slice(Math.max(0, i - 8), i)))) {
      // Una regex: se saltea entera, con sus clases [...].
      let k = i + 1;
      let enClase = false;
      while (k < src.length && src[k] !== "\n") {
        if (src[k] === "\\") { k += 2; continue; }
        if (src[k] === "[") enClase = true;
        else if (src[k] === "]") enClase = false;
        else if (src[k] === "/" && !enClase) break;
        k++;
      }
      k++;
      while (/[a-z]/i.test(src[k] ?? "")) k++;
      blanquear(codigo, i, k);
      i = k;
      ultimo = "a";
      continue;
    }
    if (ch === "'" || ch === '"') {
      let k = i + 1;
      let texto = "";
      while (k < src.length && src[k] !== ch && src[k] !== "\n") {
        if (src[k] === "\\") { texto += src[k + 1] ?? ""; k += 2; continue; }
        texto += src[k];
        k++;
      }
      cadenas.push({ ini: i, fin: k + 1, texto });
      blanquear(codigo, i + 1, k);
      i = k + 1;
      ultimo = "a";
      continue;
    }
    if (ch === "`") {
      const p = leerPlantilla();
      blanquear(codigo, p.ini + 1, p.abierta ? p.fin - 2 : p.fin - 1);
      if (p.abierta) {
        plantillaEnCurso = { ini: p.ini, texto: p.texto };
        plantillas.push(plantillaEnCurso);
        pila.push({ t: 0, plantilla: plantillaEnCurso });
      } else {
        cadenas.push({ ini: p.ini, fin: p.fin, texto: p.texto });
      }
      ultimo = "a";
      continue;
    }
    const tope = pila[pila.length - 1];
    if (tope && ch === "{") tope.t++;
    if (tope && ch === "}") {
      if (tope.t === 0) {
        // Vuelve a la plantilla: sigue leyendo su texto.
        pila.pop();
        const p = leerPlantilla();
        blanquear(codigo, p.ini + 1, p.abierta ? p.fin - 2 : p.fin - 1);
        tope.plantilla.texto += p.texto;
        if (p.abierta) pila.push({ t: 0, plantilla: tope.plantilla });
        else cadenas.push({ ini: tope.plantilla.ini, fin: p.fin, texto: tope.plantilla.texto });
        ultimo = "a";
        continue;
      }
      tope.t--;
    }
    if (!/\s/.test(ch)) ultimo = /[\w$)\]]/.test(ch) ? "a" : ch;
    i++;
  }
  return { codigo: codigo.join(""), sinComentarios: sinComentarios.join(""), cadenas };
}

/** Desde `i` (justo después de un `:` o un `(`), dónde termina ese valor. */
function finDeValor(codigo, i, cierre = ",") {
  let d = 0;
  for (let k = i; k < codigo.length; k++) {
    const ch = codigo[k];
    if ("([{".includes(ch)) d++;
    else if (")]}".includes(ch)) {
      if (d === 0) return k;
      d--;
    } else if (ch === cierre && d === 0) return k;
  }
  return codigo.length;
}

/** Los tramos que NO son respuesta: descripciones, títulos, `.describe(…)` y la consola. */
function tramosExcluidos(codigo) {
  const tramos = [];
  for (const m of codigo.matchAll(/\b(descripcion|titulo)\s*:/g)) {
    const ini = m.index + m[0].length;
    tramos.push([m.index, finDeValor(codigo, ini)]);
  }
  for (const m of codigo.matchAll(/(\.describe|\bconsole\.\w+)\s*\(/g)) {
    const ini = m.index + m[0].length;
    tramos.push([m.index, finDeValor(codigo, ini, ")")]);
  }
  return tramos;
}

const dentro = (tramos, a, b) => tramos.some(([x, y]) => a >= x && b <= y);

/** Las declaraciones de nivel superior de un archivo: nombre → [ini, fin). */
function declaraciones(codigo) {
  const marcas = [];
  for (const m of codigo.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    marcas.push({ nombre: m[1], ini: m.index });
  }
  const mapa = new Map();
  marcas.forEach((m, k) => mapa.set(m.nombre, [m.ini, marcas[k + 1]?.ini ?? codigo.length]));
  return mapa;
}

/** Los nombres importados de otros archivos de `lib/`: nombre local → { archivo, nombre }. */
function importaciones(sinComentarios, archivo) {
  const mapa = new Map();
  for (const m of sinComentarios.matchAll(/import\s+([^;]*?)\s+from\s+["']([^"']+)["']/g)) {
    const destino = resolver(m[2], archivo);
    if (!destino) continue;
    const llaves = m[1].match(/\{([^}]*)\}/);
    if (!llaves) continue;
    for (const parte of llaves[1].split(",")) {
      const [origen, local] = parte.trim().split(/\s+as\s+/);
      if (origen) mapa.set((local ?? origen).trim(), { archivo: destino, nombre: origen.trim() });
    }
  }
  return mapa;
}

function resolver(especificador, desde) {
  let base;
  if (especificador.startsWith("@/")) base = especificador.slice(2);
  else if (especificador.startsWith(".")) base = path.posix.join(path.posix.dirname(desde), especificador);
  else return null;
  if (!base.startsWith("lib/")) return null; // las rutas de app/api no se miran: ver el encabezado
  for (const c of [base, `${base}.js`, `${base}.mjs`, `${base}/index.js`]) {
    if (/\.m?js$/.test(c) && existsSync(path.join(RAIZ, c))) return c;
  }
  return null;
}

/**
 * Un identificador con forma de argumento, dentro de un mensaje. No cuenta el
 * que va entre comillas dobles (una columna de SQL: `b."id" AS "productoId"`)
 * ni el parámetro de un enlace (`?posId=`): no le piden nada a nadie.
 */
const FORMA_DE_ARGUMENTO = /(?<!["?&\w])[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+(?![\w"=])/g;

/** ¿Es una consulta y no un mensaje? Las consultas crudas de los chequeos y del libro de stock. */
const esConsulta = (texto) => /\b(SELECT|FROM|WHERE|JOIN|UPDATE|INSERT)\b/.test(texto);

/**
 * TODAS las claves de un esquema, a cualquier profundidad: un renglón de
 * `renglones` tiene su `productoId`, y "pasá productoId" se le puede pedir.
 * Recorre lo que zod guarda adentro (objetos, listas, opcionales, uniones).
 */
export function clavesDelEsquema(argumentos) {
  const claves = new Set();
  const vistos = new Set();
  const visitar = (s) => {
    if (!s || typeof s !== "object" || vistos.has(s)) return;
    vistos.add(s);
    const def = s._zod?.def ?? s._def ?? s.def;
    if (s.shape && typeof s.shape === "object") {
      for (const [k, v] of Object.entries(s.shape)) {
        claves.add(k);
        visitar(v);
      }
    }
    if (!def) return;
    for (const v of Object.values(def)) {
      if (Array.isArray(v)) v.forEach(visitar);
      else if (v && typeof v === "object" && (v._zod || v._def)) visitar(v);
    }
  };
  for (const [k, v] of Object.entries(argumentos)) {
    claves.add(k);
    visitar(v);
  }
  return claves;
}

/**
 * Declaraciones del ARMAZÓN que una herramienta importa pero cuyos mensajes no
 * son suyos: los pone el servidor según el esquema de cada una, y se prueban
 * por comportamiento más abajo (todas las herramientas contra respuestas de
 * error armadas). Seguirlas acá las acusaría de un texto que no devuelven.
 */
const ARMAZON = new Set(["lib/mcp/resultado.js:mensajeDeError", "lib/mcp/resultado.js:resultadoDeHerramienta"]);

/**
 * Las excepciones, cada una con su motivo. Un mensaje que nombra el argumento
 * de OTRA herramienta y la nombra no necesita estar acá: eso ya se acepta solo.
 */
const EXCEPCIONES = [
  {
    herramienta: "iniciar_prueba_erp",
    argumento: "sesionPrueba",
    motivo: "Le explica al chat cómo anotar en la prueba que acaba de abrir: sesionPrueba es de TODAS las que escriben (`argumentosDe`), no de ésta.",
  },
  // consultar_recepcion_preparada contesta "qué impide confirmar" con la MISMA
  // validación de confirmar_recepcion (`validarConfirmacion`), y la respuesta lo
  // dice: el texto va en `resumen.confirmar.queLoImpide`, precedido de "Para
  // confirmar_recepcion:", con `conHerramienta: "previsualizar_confirmar_recepcion"`.
  // Los argumentos que nombra son de esa herramienta, no de ésta.
  ...["esOtraCompra", "totalAPagar", "detalleMotivo"].map((argumento) => ({
    herramienta: "consultar_recepcion_preparada",
    argumento,
    motivo: "Repite la validación de confirmar_recepcion y lo dice: el argumento es de confirmar_recepcion, no de esta consulta.",
  })),
  // consultar_stock_valorizado corre `valorDelPeriodo` por adentro, y la
  // valorización del tránsito (`lib/transferencias/costoTransferencia.js`)
  // TIRA ese texto sobre una línea con costo roto. Un throw no llega al chat:
  // `correrHerramienta` lo atrapa y contesta "La operación falló dentro del
  // ERP" (servidorMcp.js). Es un invariante del motor, no un pedido.
  {
    herramienta: "consultar_stock_valorizado",
    argumento: "precioCosto",
    motivo: "Lo tira el motor del Valor del Stock sobre un dato roto; el servidor lo cambia por su error genérico y el chat nunca lo lee.",
  },
  // consultar_auditoria_stock corre el mismo motor: el mismo throw, el mismo
  // destino.
  {
    herramienta: "consultar_auditoria_stock",
    argumento: "precioCosto",
    motivo: "Lo tira el motor del Valor del Stock sobre un dato roto; el servidor lo cambia por su error genérico y el chat nunca lo lee.",
  },
  // consultar_anomalias_operativas corre el mismo motor, pero cada detector va
  // en su SAVEPOINT y su falla SÍ se informa, en `detectores[].fallo`, para que
  // los demás sigan. El texto va precedido de que no es un problema de los
  // argumentos de la herramienta (`lib/anomalias/consultar.js`).
  {
    herramienta: "consultar_anomalias_operativas",
    argumento: "precioCosto",
    motivo: "Lo tira el motor del Valor del Stock sobre un dato roto; la falla del detector lo repite diciendo que no es un argumento de esta herramienta.",
  },
];

/**
 * El análisis entero. `leer(archivo)` da el fuente (la contraprueba lo cambia
 * en memoria); `herramientas` son las que se publican.
 * @returns {{ faltantes: string[], hallazgos: object[], sinEncontrar: string[] }}
 */
export function analizar({ leer, archivos, herramientas }) {
  const cache = new Map();
  const archivo = (a) => {
    if (!cache.has(a)) {
      const src = leer(a);
      const t = tokenizar(src);
      cache.set(a, { ...t, decl: declaraciones(t.codigo), imp: importaciones(t.sinComentarios, a), excl: tramosExcluidos(t.codigo) });
    }
    return cache.get(a);
  };

  // Los argumentos que cuenta como "de alguna herramienta", a cualquier profundidad.
  const clavesDe = new Map(herramientas.map((h) => [h.nombre, clavesDelEsquema(argumentosDe(h))]));
  const universo = new Set([...clavesDe.values()].flatMap((s) => [...s]));
  const pideArgumento = (palabra) => universo.has(palabra) || /Id$/.test(palabra);

  // El valor de `const NOMBRE = "…"`, de este archivo o importado; null si no es eso.
  const valorConstante = (a, n, profundidad = 0) => {
    if (profundidad > 3) return null;
    const f = archivo(a);
    const d = f.decl.get(n);
    if (d) {
      const c = f.cadenas.find((x) => x.ini >= d[0] && x.ini < d[1]);
      if (!c || !new RegExp(`const\\s+${n.replace(/\$/g, "\\$")}\\s*=\\s*$`).test(f.codigo.slice(d[0], c.ini))) return null;
      return c.texto.replace(/\u0001([\w$]+)\u0001/g, (_, m) => valorConstante(a, m, profundidad + 1) ?? " … ");
    }
    const ajeno = f.imp.get(n);
    return ajeno ? valorConstante(ajeno.archivo, ajeno.nombre, profundidad + 1) : null;
  };

  // Lo que un tramo de código puede contestar: sus mensajes y lo que nombra.
  const mensajesDe = (a, ini, fin, vistos = new Set()) => {
    const clave = `${a}:${ini}`;
    if (vistos.has(clave)) return [];
    vistos.add(clave);
    const f = archivo(a);
    const salida = [];
    for (const c of f.cadenas) {
      if (c.ini < ini || c.fin > fin || dentro(f.excl, c.ini, c.fin) || !/\s/.test(c.texto.trim()) || esConsulta(c.texto)) continue;
      salida.push({ archivo: a, texto: c.texto.replace(/\u0001([\w$]+)\u0001/g, (_, n) => valorConstante(a, n) ?? " … ") });
    }
    const tramo = f.codigo.slice(ini, fin);
    const nombres = new Set();
    for (const m of tramo.matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)) {
      const pos = ini + m.index;
      if (!dentro(f.excl, pos, pos + m[0].length)) nombres.add(m[0]);
    }
    for (const n of nombres) {
      const propio = f.decl.get(n);
      if (propio && !(propio[0] <= ini && fin <= propio[1])) salida.push(...mensajesDe(a, propio[0], propio[1], vistos));
      const ajeno = f.imp.get(n);
      if (ajeno && !ARMAZON.has(`${ajeno.archivo}:${ajeno.nombre}`)) {
        const g = archivo(ajeno.archivo);
        const d = g.decl.get(ajeno.nombre);
        if (d) salida.push(...mensajesDe(ajeno.archivo, d[0], d[1], vistos));
      }
    }
    return salida;
  };

  // Dónde está escrita cada herramienta: su objeto, desde `nombre: "x"` hasta
  // la siguiente herramienta o el fin de su declaración.
  const nombresBase = new Set(herramientas.map((h) => (h.previsualizaPara ? h.previsualizaPara : h.nombre)));
  const objetos = new Map();
  for (const a of archivos) {
    const f = archivo(a);
    const sitios = [];
    for (const c of f.cadenas) {
      if (!nombresBase.has(c.texto)) continue;
      const antes = f.codigo.slice(Math.max(0, c.ini - 40), c.ini);
      if (/\bnombre\s*:\s*$/.test(antes)) sitios.push({ nombre: c.texto, ini: c.ini });
    }
    sitios.forEach((s, k) => {
      const decl = [...f.decl.values()].find(([x, y]) => x <= s.ini && s.ini < y) ?? [0, f.codigo.length];
      const fin = Math.min(decl[1], sitios[k + 1]?.ini ?? Infinity);
      if (objetos.has(s.nombre)) objetos.get(s.nombre).repetida = true;
      else objetos.set(s.nombre, { archivo: a, ini: s.ini, fin });
    });
  }

  const sinEncontrar = [...nombresBase].filter((n) => !objetos.has(n) || objetos.get(n).repetida);

  // Los argumentos que valen para cada herramienta: los suyos, y en un par de
  // dos pasos los de las dos mitades (comparten la función).
  const argsDelPar = new Map();
  for (const h of herramientas) {
    const base = h.previsualizaPara ?? h.nombre;
    const s = argsDelPar.get(base) ?? new Set();
    for (const k of clavesDe.get(h.nombre)) s.add(k);
    argsDelPar.set(base, s);
  }
  // Un mensaje que nombra OTRA herramienta puede nombrar sus argumentos:
  // "dividilo con dividir_renglon_recepcion (lineaId…)" no se lo pide a ésta.
  const nombradas = (texto) => herramientas.filter((x) => new RegExp(`(?<![\\w])${x.nombre}(?![\\w])`).test(texto));
  const exento = (h, palabra) => EXCEPCIONES.some((e) => e.herramienta === h.nombre && e.argumento === palabra);

  const hallazgos = [];
  for (const h of herramientas) {
    const base = h.previsualizaPara ?? h.nombre;
    const o = objetos.get(base);
    if (!o) continue;
    const permitidos = argsDelPar.get(base);
    for (const m of mensajesDe(o.archivo, o.ini, o.fin)) {
      for (const [palabra] of m.texto.matchAll(FORMA_DE_ARGUMENTO)) {
        if (!pideArgumento(palabra)) continue;
        if (permitidos.has(palabra) || exento(h, palabra)) continue;
        if (nombradas(m.texto).some((x) => x.nombre !== h.nombre && clavesDe.get(x.nombre).has(palabra))) continue;
        hallazgos.push({ herramienta: h.nombre, argumento: palabra, archivo: m.archivo, mensaje: m.texto.slice(0, 160) });
      }
    }
  }
  // Una herramienta, un argumento: lo demás es el mismo hallazgo repetido.
  const unicos = [...new Map(hallazgos.map((x) => [`${x.herramienta}|${x.argumento}|${x.mensaje}`, x])).values()];
  return { hallazgos: unicos, sinEncontrar, universo };
}

/**
 * Los mensajes del armazón: lo que contesta el servidor mismo, antes de correr
 * la herramienta. Cada argumento que nombran, con a qué herramientas se lo
 * puede pedir.
 */
export function analizarArmazon({ leer, herramientas, universo }) {
  const A = "lib/mcp/servidorMcp.js";
  const t = tokenizar(leer(A));
  const excl = tramosExcluidos(t.codigo);
  const imp = importaciones(t.sinComentarios, A);
  const decl = declaraciones(t.codigo);
  const fuentes = [{ archivo: A, t, excl }];
  // Lo que el armazón importa de lib/mcp y usa al correr: dosPasos (el
  // confirmacionId), pruebaErp (la sesión de prueba), rutaDelErp (el local).
  const inicio = decl.get("correrHerramientaEnContexto");
  const usados = new Set([...t.codigo.slice(inicio[0], inicio[1]).matchAll(/(?<![.\w$])[A-Za-z_$][\w$]*/g)].map((m) => m[0]));
  for (const n of usados) {
    const ajeno = imp.get(n);
    if (!ajeno) continue;
    const g = tokenizar(leer(ajeno.archivo));
    const d = declaraciones(g.codigo).get(ajeno.nombre);
    if (!d) continue;
    fuentes.push({ archivo: ajeno.archivo, t: { ...g, cadenas: g.cadenas.filter((c) => c.ini >= d[0] && c.fin <= d[1]) }, excl: tramosExcluidos(g.codigo) });
  }
  // A quién le puede llegar cada texto del armazón. El del local lo agrega
  // `mensajeDeError` solo con `aceptaLocal` —lo prueba el test de
  // comportamiento de abajo—, y elegir el local antes de correr es de las que
  // `usaLocal`.
  const REGLA = {
    confirmacionId: (h) => esEjecucionDeDosPasos(h),
    sesionPrueba: (h) => anotaEnPrueba(h),
    localId: (h) => Boolean(h.usaLocal) || opcionesDeResultado(h).aceptaLocal,
  };
  const hallazgos = [];
  for (const { archivo, t: tk, excl: ex } of fuentes) {
    for (const c of tk.cadenas) {
      if (dentro(ex, c.ini, c.fin) || !/\s/.test(c.texto.trim()) || esConsulta(c.texto)) continue;
      for (const [palabra] of c.texto.matchAll(FORMA_DE_ARGUMENTO)) {
        if (!(universo.has(palabra) || /Id$/.test(palabra))) continue;
        const regla = REGLA[palabra];
        if (!regla) {
          hallazgos.push({ herramienta: "(armazón)", argumento: palabra, archivo, mensaje: c.texto.slice(0, 160) });
          continue;
        }
        for (const h of herramientas.filter(regla)) {
          if (!Object.keys(argumentosDe(h)).includes(palabra)) hallazgos.push({ herramienta: h.nombre, argumento: palabra, archivo, mensaje: c.texto.slice(0, 160) });
        }
      }
    }
  }
  return hallazgos;
}

// ── EL REPO DE VERDAD ──────────────────────────────────────────────────────

const ARCHIVOS_MCP = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "lib/mcp/*.js"], { cwd: RAIZ, encoding: "utf8" })
  .split("\n")
  .filter((a) => a && !a.endsWith(".test.mjs"));
const leerDelDisco = (a) => readFileSync(path.join(RAIZ, a), "utf8");
const HERRAMIENTAS = herramientasDeLaConexion({ puedeEscribir: true });

const describir = (hs) => hs.map((x) => `${x.herramienta} pide ${x.argumento} (${x.archivo}): «${x.mensaje}»`).join("\n");

test("el lector separa código, comentarios y cadenas (también las plantillas y las regex con comillas)", () => {
  const t = tokenizar('const a = "uno dos"; // pasá grupoId\nconst r = /["\']/g; const b = `tres ${x ? "cuatro cinco" : y} seis`;');
  const textos = t.cadenas.map((c) => c.texto);
  assert.ok(textos.includes("uno dos"));
  assert.ok(textos.includes("cuatro cinco"));
  assert.ok(textos.some((s) => s.startsWith("tres ") && s.endsWith(" seis")));
  assert.ok(!textos.some((s) => s.includes("grupoId")), "un comentario no es un mensaje");
  assert.ok(!t.codigo.includes("uno dos"));
});

test("todas las herramientas que publica el servidor están escritas en lib/mcp, una vez cada una", () => {
  const { sinEncontrar } = analizar({ leer: leerDelDisco, archivos: ARCHIVOS_MCP, herramientas: HERRAMIENTAS });
  assert.deepEqual(sinEncontrar, [], `sin objeto en el fuente (o en dos lugares): ${sinEncontrar.join(", ")}`);
  assert.ok(HERRAMIENTAS.length >= 86, `se esperaban al menos 86 herramientas publicadas, hay ${HERRAMIENTAS.length}`);
});

test("ningún mensaje de ninguna herramienta pide un argumento que su esquema no acepta", () => {
  const { hallazgos } = analizar({ leer: leerDelDisco, archivos: ARCHIVOS_MCP, herramientas: HERRAMIENTAS });
  assert.deepEqual(hallazgos, [], `\n${describir(hallazgos)}`);
});

test("los mensajes del armazón piden cada argumento solo a las herramientas que lo tienen", () => {
  const { universo } = analizar({ leer: leerDelDisco, archivos: ARCHIVOS_MCP, herramientas: HERRAMIENTAS });
  const hallazgos = analizarArmazon({ leer: leerDelDisco, herramientas: HERRAMIENTAS, universo });
  assert.deepEqual(hallazgos, [], `\n${describir(hallazgos)}`);
});

/**
 * Las respuestas de error que el armazón convierte en texto, una de cada clase
 * que `mensajeDeError` distingue. El 409 de "falta el local" va con las dos
 * formas que usan las rutas (`needsContexto` y solo el texto), y el de
 * producción tal cual.
 */
const RESPUESTAS_DE_ERROR = [
  { status: 401, datos: null },
  { status: 403, datos: { ok: false, error: "Sin permiso: stock.ver" } },
  { status: 404, datos: { ok: false, error: "No encontrado." } },
  { status: 409, datos: { ok: false, needsContexto: true, error: "Seleccioná un contexto operativo." } },
  { status: 409, datos: { ok: false, error: "No hay contexto operativo activo en este local." } },
  { status: 409, datos: { ok: false, error: "No se sabe de qué empresa es el usuario (su ubicación no está en ninguna): el diagnóstico no muestra nada." } },
  { status: 400, datos: { ok: false, error: "Datos inválidos." } },
  { status: 500, datos: null },
];

test("por comportamiento: ningún error que dice el armazón le pide a una herramienta un argumento que no tiene", () => {
  const universo = new Set(HERRAMIENTAS.flatMap((h) => [...clavesDelEsquema(argumentosDe(h))]));
  const hallazgos = [];
  for (const h of HERRAMIENTAS) {
    const suyas = clavesDelEsquema(argumentosDe(h));
    for (const r of RESPUESTAS_DE_ERROR) {
      const texto = resultadoDeHerramienta(r, opcionesDeResultado(h)).content.map((c) => c.text).join(" ");
      for (const [palabra] of texto.matchAll(FORMA_DE_ARGUMENTO)) {
        if ((universo.has(palabra) || /Id$/.test(palabra)) && !suyas.has(palabra)) hallazgos.push({ herramienta: h.nombre, argumento: palabra, archivo: "lib/mcp/resultado.js", mensaje: texto.slice(0, 160) });
      }
    }
  }
  assert.deepEqual(hallazgos, [], `\n${describir(hallazgos)}`);
  // Y no se apagó: a las que sí tienen localId, el 409 de contexto se lo sigue pidiendo.
  const conLocal = HERRAMIENTAS.filter((h) => opcionesDeResultado(h).aceptaLocal);
  assert.ok(conLocal.length > 40, `se esperaban más de 40 con localId, hay ${conLocal.length}`);
  for (const h of conLocal) assert.match(resultadoDeHerramienta(RESPUESTAS_DE_ERROR[3], opcionesDeResultado(h)).content[0].text, /pasá localId/, h.nombre);
});

test("contraprueba: si el armazón vuelve a pedir el local a todas, el test de comportamiento lo ve", () => {
  // La versión de producción de `opcionesDeResultado`: aceptaLocal para todas.
  const universo = new Set(HERRAMIENTAS.flatMap((h) => [...clavesDelEsquema(argumentosDe(h))]));
  const rotas = HERRAMIENTAS.filter((h) => {
    const texto = resultadoDeHerramienta(RESPUESTAS_DE_ERROR[5], { ...opcionesDeResultado(h), aceptaLocal: true }).content[0].text;
    return [...texto.matchAll(FORMA_DE_ARGUMENTO)].some(([p]) => universo.has(p) && !clavesDelEsquema(argumentosDe(h)).has(p));
  });
  assert.ok(rotas.some((h) => h.nombre === "listar_ubicaciones" || h.nombre === "iniciar_prueba_erp"), `no vio ninguna: ${rotas.map((h) => h.nombre).join(", ")}`);
});

test("las tres de diagnóstico aceptan el argumento que su error pide para elegir la empresa", async () => {
  const { ARGUMENTO_EMPRESA, ERROR_ELEGIR_EMPRESA, ERROR_EMPRESA_AJENA } = await import("./herramientasDiagnostico.js");
  assert.ok(ERROR_ELEGIR_EMPRESA.includes(ARGUMENTO_EMPRESA));
  assert.ok(ERROR_EMPRESA_AJENA.includes(ARGUMENTO_EMPRESA));
  for (const n of ["consultar_errores_sistema", "consultar_llamadas_mcp", "ejecutar_chequeos_salud"]) {
    const h = HERRAMIENTAS.find((x) => x.nombre === n);
    assert.ok(Object.keys(argumentosDe(h)).includes(ARGUMENTO_EMPRESA), `${n} no acepta ${ARGUMENTO_EMPRESA}`);
  }
});

// ── LA CONTRAPRUEBA, SOBRE EL FUENTE REAL ──────────────────────────────────

/** El análisis con un archivo cambiado en memoria, y las herramientas re-armadas a mano si hace falta. */
function conDefecto(archivoRoto, de, a, herramientas = HERRAMIENTAS) {
  const original = leerDelDisco(archivoRoto);
  assert.ok(original.includes(de), `la inyección no encuentra su texto en ${archivoRoto}: ${de}`);
  const leer = (x) => (x === archivoRoto ? original.replace(de, a) : leerDelDisco(x));
  return analizar({ leer, archivos: ARCHIVOS_MCP, herramientas });
}

test("contraprueba: si una de diagnóstico pierde el localId del esquema, el candado la nombra", () => {
  // El defecto de producción tal cual: el error pide localId y el esquema no
  // lo tiene. Se le saca a ejecutar_chequeos_salud el argumento publicado.
  const rotas = HERRAMIENTAS.map((h) => {
    if (h.nombre !== "ejecutar_chequeos_salud") return h;
    const { localId: _fuera, ...resto } = h.argumentos;
    return { ...h, argumentos: resto };
  });
  const { hallazgos } = analizar({ leer: leerDelDisco, archivos: ARCHIVOS_MCP, herramientas: rotas });
  assert.ok(
    hallazgos.some((x) => x.herramienta === "ejecutar_chequeos_salud" && x.argumento === "localId"),
    `no lo vio:\n${describir(hallazgos)}`
  );
  assert.ok(!hallazgos.some((x) => x.herramienta !== "ejecutar_chequeos_salud"), "nombró herramientas que no se rompieron");
});

test("contraprueba: un error que pide un argumento que nadie tiene (grupoId) se ve en las tres que lo pueden devolver", () => {
  const { hallazgos } = conDefecto(
    "lib/mcp/herramientasDiagnostico.js",
    "Ese ${ARGUMENTO_EMPRESA} no es de una ubicación",
    "Pasá grupoId: ese ${ARGUMENTO_EMPRESA} no es de una ubicación"
  );
  const nombradas = new Set(hallazgos.filter((x) => x.argumento === "grupoId").map((x) => x.herramienta));
  assert.deepEqual([...nombradas].sort(), ["consultar_errores_sistema", "consultar_llamadas_mcp", "ejecutar_chequeos_salud"]);
});

test("contraprueba: un error escrito en un archivo importado (no en el de la herramienta) también se sigue", () => {
  // empresa.js es de lib/diagnostico: el candado tiene que llegar por el import.
  const { hallazgos } = conDefecto(
    "lib/diagnostico/empresa.js",
    'AJENA: "AJENA"',
    'AJENA: "Pasá turnoOperativoId para elegir"'
  );
  assert.ok(hallazgos.some((x) => x.argumento === "turnoOperativoId" && x.herramienta === "ejecutar_chequeos_salud"), `no lo vio:\n${describir(hallazgos)}`);
});

test("contraprueba: el candado no se calla con un mensaje en un comentario ni lo confunde con uno real", () => {
  const { hallazgos } = conDefecto(
    "lib/mcp/herramientasDiagnostico.js",
    'export const ERROR_SOLO_ADMIN = "',
    '// "pasá grupoId para seguir"\nexport const ERROR_SOLO_ADMIN = "'
  );
  assert.deepEqual(hallazgos, []);
});

test("contraprueba: el armazón pidiendo un argumento fuera de su regla se ve", () => {
  const original = leerDelDisco("lib/mcp/dosPasos.js");
  const leer = (x) => (x === "lib/mcp/dosPasos.js" ? original.replace("Falta el confirmacionId:", "Falta el confirmacionId y el operadorId:") : leerDelDisco(x));
  const { universo } = analizar({ leer: leerDelDisco, archivos: ARCHIVOS_MCP, herramientas: HERRAMIENTAS });
  const hallazgos = analizarArmazon({ leer, herramientas: HERRAMIENTAS, universo });
  assert.ok(hallazgos.some((x) => x.argumento === "operadorId"), `no lo vio:\n${describir(hallazgos)}`);
});
