// NINGUNA RUTA QUE ESCRIBE TOMA EL LOCAL NI EL GRUPO QUE LE MANDAN SIN CONTROL
// (2026-12-27).
//
// Importar productos leía `body.localId` antes que la sesión: con el número de
// otro local se le creaban productos y se le cambiaban precios y stock, y con el
// del depósito, se cambiaba lo que baja a todos.
//
// Se mira cada POST, PUT, PATCH y DELETE por separado, con las funciones del
// mismo archivo que usa: un resolutor en el GET no cuida lo que escribe el POST.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { sinComentarios } from "./test/sinComentarios.mjs";

const RAIZ = path.resolve(import.meta.dirname, "..");
const METODOS = ["POST", "PUT", "PATCH", "DELETE"];
const RESOLUTOR = /\b(resolveScope|resolveLocalAndGrupo|resolveGrupo)\s*\(/;

/** Las que leen el local o el grupo del pedido y lo controlan de otra forma. */
const SOLO_ADMIN = "requireAdmin: solo el administrador arma los grupos y sus ubicaciones.";
const EN_ESPERA = "contextoDelPos: quien no es administrador, solo en el local de su sesión; otro da 403.";
const ALTA_DE_USUARIO = "autorizarGestionUsuarios: quien gestiona un solo local recibe 403 si manda otro.";
const STOCK_DE_LA_SESION = "El local del pedido lo usa solo el administrador sin local fijo; los demás, el de su sesión.";
const CONTROLAN_DE_OTRA_FORMA = {
  "POST app/api/clientes/import/excel/route.js": "El local del formulario lo usa solo el administrador; los demás, el de su sesión.",
  "POST app/api/contexto-activo/set/route.js": "Es donde se elige la ubicación: quien no es administrador solo puede elegir la suya.",
  "POST app/api/finanzas/gastos/route.js": "alcanceDeGastos decide la ubicación; la del pedido solo se compara, y si es otra da 403.",
  "POST app/api/grupo-activo/set/route.js": "Es donde se elige el grupo, y es solo del administrador.",
  "POST app/api/grupos/[id]/asignar-grupo/route.js": SOLO_ADMIN,
  "POST app/api/grupos/[id]/depositos/route.js": SOLO_ADMIN,
  "DELETE app/api/grupos/[id]/depositos/route.js": SOLO_ADMIN,
  "POST app/api/grupos/[id]/locales/route.js": SOLO_ADMIN,
  "DELETE app/api/grupos/[id]/locales/route.js": SOLO_ADMIN,
  "POST app/api/locales/[id]/grupo/route.js": SOLO_ADMIN,
  "PUT app/api/locales/[id]/grupo/route.js": SOLO_ADMIN,
  "POST app/api/locales/route.js": SOLO_ADMIN,
  "POST app/api/pos-ventas/en-espera/[id]/retomar/route.js": EN_ESPERA,
  "PATCH app/api/pos-ventas/en-espera/[id]/route.js": EN_ESPERA,
  "DELETE app/api/pos-ventas/en-espera/[id]/route.js": EN_ESPERA,
  "POST app/api/pos-ventas/en-espera/route.js": EN_ESPERA,
  "POST app/api/stock_locales/ajustar/route.js": STOCK_DE_LA_SESION,
  "POST app/api/stock_locales/limites/route.js": STOCK_DE_LA_SESION,
  "POST app/api/usuarios/crear/route.js": ALTA_DE_USUARIO,
  "PUT app/api/usuarios/editar/[id]/route.js": ALTA_DE_USUARIO,
};

/** Las piezas de primer nivel del archivo, por nombre. */
function piezas(codigo) {
  const cortes = [...codigo.matchAll(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|var)\s+([A-Za-z_$][\w$]*)/gm)];
  return new Map(cortes.map((m, i) => [m[1], codigo.slice(m.index, cortes[i + 1]?.index)]));
}

/** Un handler con todo lo que usa de su mismo archivo. */
function conLoQueUsa(nombre, todas, vistas = new Set()) {
  if (vistas.has(nombre)) return "";
  vistas.add(nombre);
  const cuerpo = todas.get(nombre);
  const usadas = [...todas.keys()].filter((n) => !METODOS.includes(n) && new RegExp(`(?<![\\w$.])${n.replace(/\$/g, "\\$")}(?![\\w$])`).test(cuerpo));
  return [cuerpo, ...usadas.map((n) => conLoQueUsa(n, todas, vistas))].join("\n");
}

/** ¿Saca `localId` o `grupoId` del cuerpo, del formulario o de la dirección? */
function leeDelPedido(codigo) {
  if (/\.get(All)?\(\s*["'`](localId|grupoId)["'`]\s*\)/.test(codigo)) return true;
  const origen = String.raw`(?:\.json\(\)|\.formData\(\)|\bsearchParams\b|\bparams\b)`;
  // Los nombres que guardan el pedido, y los que salen de ellos (`const d = body.datos`).
  const nombres = new Set(["body", "params", "searchParams"]);
  for (const m of codigo.matchAll(new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*=[^;]*?${origen}`, "g"))) nombres.add(m[1]);
  for (const m of codigo.matchAll(/(?:^|[;{}\n])\s*([\w$]+)\s*=\s*await\s+[\w$.()]+\.(?:json|formData)\(\)/g)) nombres.add(m[1]);
  const alguno = [...nombres].map((n) => n.replace(/\$/g, "\\$")).join("|");
  const fuente = String.raw`(?:(?<![\w$.])(?:${alguno})(?![\w$])|[^;]*?${origen})`;
  return [
    new RegExp(String.raw`(?<![\w$])(?:${alguno})\s*(?:\?\.|\.)\s*(?:localId|grupoId)\b`),
    new RegExp(String.raw`(?<![\w$])(?:${alguno})\s*(?:\?\.)?\[\s*["'\x60](?:localId|grupoId)["'\x60]\s*\]`),
    new RegExp(String.raw`\{[^{};]*\b(?:localId|grupoId)\b[^{};]*\}\s*=\s*(?:\(?\s*await\s+)?${fuente}`),
    new RegExp(String.raw`\(\s*await\s+[^;]*?\.json\(\)[^;]*?\)\s*(?:\?\.|\.)\s*(?:localId|grupoId)\b`),
  ].some((r) => r.test(codigo));
}

/** Los métodos de esta ruta que leen el local o el grupo del pedido sin resolutor. */
function sinControl(fuente) {
  const todas = piezas(sinComentarios(fuente));
  return METODOS.filter((m) => todas.has(m)).filter((m) => {
    const codigo = conLoQueUsa(m, todas);
    return leeDelPedido(codigo) && !RESOLUTOR.test(codigo);
  });
}

const rutas = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app/api"], { cwd: RAIZ, encoding: "utf8" })
  .split("\n")
  .filter((r) => /\/route\.jsx?$/.test(r) && fs.existsSync(path.join(RAIZ, r)));
const leer = (r) => fs.readFileSync(path.join(RAIZ, r), "utf8");

test("cada ruta que escribe resuelve la ubicación, o está en la lista con su motivo", () => {
  assert.ok(rutas.length > 300, `solo ${rutas.length} rutas: la enumeración no vio el repo`);
  const encontradas = rutas.flatMap((r) => sinControl(leer(r)).map((m) => `${m} ${r}`));
  const lista = Object.keys(CONTROLAN_DE_OTRA_FORMA);
  assert.deepEqual(
    encontradas.filter((e) => !lista.includes(e)),
    [],
    "Leen localId o grupoId del pedido sin pasar por resolveScope, resolveLocalAndGrupo o resolveGrupo (lib/grupos.js)"
  );
  assert.deepEqual(lista.filter((e) => !encontradas.includes(e)), [], "Ya no hacen falta en la lista: sacarlas");
  for (const [ruta, motivo] of Object.entries(CONTROLAN_DE_OTRA_FORMA)) assert.ok(motivo.length > 20, `${ruta} sin motivo`);
});

test("ninguna ruta exporta un método que escribe de una forma que este candado no lee", () => {
  const raras = rutas.filter((r) => {
    const codigo = sinComentarios(leer(r));
    const todas = piezas(codigo);
    return [...codigo.matchAll(/export\s*\{([^}]*)\}/g)].some((m) => /\b(POST|PUT|PATCH|DELETE)\b/.test(m[1])) || /export\s*\*/.test(codigo)
      || METODOS.some((m) => new RegExp(`export\\s[^\\n=(]*\\b${m}\\b`).test(codigo) && !todas.has(m));
  });
  assert.deepEqual(raras, []);
});

test("contraprueba: ve las formas de leerlo, y no se confunde con las que controlan", () => {
  const post = (dentro) => `export async function POST(req, context) {\n${dentro.replace(/^/gm, "  ")}\n}\n`;
  const malas = {
    "la resolución vieja de import/apply": `const body = await req.json();\nlet localId = Number(body.localId) || 0;\nif (!localId) localId = Number(session.localId);`,
    "con ?.": `const datos = await req.json().catch(() => ({}));\nusar(datos?.grupoId);`,
    "desarmando el cuerpo": `const { nombre, localId } = await req.json();`,
    "desarmando la variable": `const body = await req.json();\nconst { productos, localId: destino } = body;`,
    "del formulario": `const form = await req.formData();\nconst l = form.get("localId");`,
    "de la dirección": `const l = new URL(req.url).searchParams.get("localId");`,
    "de los parámetros de la ruta": `const { grupoId } = await context.params;`,
    "entre corchetes": `const body = await req.json();\nusar(body["localId"]);`,
    "con el resolutor en un comentario": `const body = await req.json();\n// resolveScope(req)\nusar(body.localId);`,
  };
  for (const [caso, dentro] of Object.entries(malas)) assert.deepEqual(sinControl(post(dentro)), ["POST"], caso);

  const enElGet = `export async function GET(req) {\n  return resolveScope(req);\n}\n${post(`const body = await req.json();\nusar(body.localId);`)}`;
  assert.deepEqual(sinControl(enElGet), ["POST"], "el resolutor del GET no cuenta para el POST");
  const enAyudante = `async function cual(req) {\n  const body = await req.json();\n  return body.localId;\n}\n${post("await cual(req);")}`;
  assert.deepEqual(sinControl(enAyudante), ["POST"], "leído en una función del mismo archivo");

  const buenas = {
    "con resolveScope": `const body = await req.json();\nconst scope = await resolveScope(req, { explicitLocalId: body.localId });`,
    "de la sesión": `const body = await req.json();\nconst { localId, grupoId } = session;\nusar(session.localId, body.productoLocalId);`,
    "en un comentario": `const body = await req.json();\n// nunca body.localId`,
  };
  for (const [caso, dentro] of Object.entries(buenas)) assert.deepEqual(sinControl(post(dentro)), [], caso);
});
