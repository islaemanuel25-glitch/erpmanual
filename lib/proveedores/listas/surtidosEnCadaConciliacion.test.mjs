// TODO LLAMADO AL MOTOR DE CONCILIACIÓN DE LISTAS LE PASA LOS SURTIDOS DEL
// PROVEEDOR. LA PRÓXIMA RUTA QUE VUELVA A CONCILIAR NO PUEDE OLVIDARSE.
//
//   node --import ./scripts/alias-loader.mjs --test lib/proveedores/listas/surtidosEnCadaConciliacion.test.mjs
//
// ── EL CASO (Emanuel, 2026-12-05) ─────────────────────────────────────────
//
// b1c607f0 hizo que "Importar lista" y `procesar_lista_precios` no ataran un
// código surtido a una variedad. Las acciones que VUELVEN A CONCILIAR una lista
// ya cargada —pasar a actualizar o a controlar, cambiar la columna de precio,
// releer propuestas, los vínculos por fila— llamaban al motor sin los surtidos y
// lo podían atar igual. El motor (`conciliarFila`) solo sabe que un renglón es
// de surtido si se los pasan en `contexto.surtidos`: el que no los pasa, ata.
//
// ── QUÉ SE AFIRMA ──────────────────────────────────────────────────────────
//
// Se recorre TODO el repo (app, lib, scripts; trackeado y sin commitear) y cada
// llamado a las entradas del motor tiene que llevar los surtidos:
//
//   · `conciliarLista({…})` y `motorParaEstaLista({…})`: `surtidos` en el
//     argumento;
//   · `conciliarFila({…})` y `reconciliarLaFila({…})`: su `contexto` tiene que
//     salir de un `motorParaEstaLista` del mismo archivo que pasa los surtidos,
//     o llevar `surtidos` escrito. Las únicas que reciben el contexto hecho de
//     quien las llama están en una lista, con su motivo, y su llamador se
//     controla igual.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

/** Las entradas del motor. */
const ENTRADAS = ["conciliarLista", "motorParaEstaLista", "conciliarFila", "reconciliarLaFila"];

/**
 * Los que reciben el contexto ya armado y no lo construyen: los controla el
 * llamado de quien los usa, que también pasa por este candado.
 */
const RECIBEN_EL_CONTEXTO = new Map([
  ["lib/proveedores/listas/conciliarLista.js", "es el motor: `conciliarLista` le pasa a `conciliarFila` el contexto que recibió"],
  ["lib/proveedores/listas/vincularFilaSinProducto.js", "`reconciliarLaFila` recibe el contexto de la ruta `vincular`"],
]);

function archivos() {
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib", "scripts"], { cwd: RAIZ, encoding: "utf8" })
    .split("\n")
    .filter((f) => /\.(m?js|jsx)$/.test(f) && !/\.test\.mjs$/.test(f) && fs.existsSync(path.join(RAIZ, f)));
}

/** Los argumentos de cada llamado `nombre({…})`, sin las definiciones. */
function llamados(fuente, nombre) {
  const out = [];
  const re = new RegExp(`(^|[^\\w.])${nombre}\\(\\{`, "g");
  let m;
  while ((m = re.exec(fuente))) {
    const desde = m.index + m[0].length - 1;
    if (/function\s*$/.test(fuente.slice(Math.max(0, m.index - 12), m.index + m[1].length))) continue;
    let prof = 0;
    let i = desde;
    for (; i < fuente.length; i++) {
      if (fuente[i] === "{") prof++;
      else if (fuente[i] === "}" && --prof === 0) break;
    }
    out.push(fuente.slice(desde, i + 1));
  }
  return out;
}

/** El valor de `contexto` en el argumento: `contexto: X` o la abreviada `contexto`. */
function contextoDe(arg) {
  const m = arg.match(/\bcontexto\s*:\s*([^,\n]+(?:\{[^}]*\})?[^,\n]*)/);
  if (m) return m[1].trim();
  return /[{,]\s*contexto\s*[,}]/.test(arg) ? "contexto" : null;
}

function revisar(ruta, fuente) {
  const faltas = [];
  for (const arg of [...llamados(fuente, "conciliarLista"), ...llamados(fuente, "motorParaEstaLista")]) {
    if (!/\bsurtidos\b/.test(arg)) faltas.push(`${ruta}: llama al motor sin los surtidos → ${arg.slice(0, 80).replace(/\s+/g, " ")}`);
  }
  if (RECIBEN_EL_CONTEXTO.has(ruta)) return faltas;
  const motorConSurtidos = llamados(fuente, "motorParaEstaLista").some((a) => /\bsurtidos\b/.test(a));
  for (const arg of [...llamados(fuente, "conciliarFila"), ...llamados(fuente, "reconciliarLaFila")]) {
    const ctx = contextoDe(arg);
    const deMotor = ctx !== null && /^(\{\s*\.\.\.)?\s*(contexto|contextoMotor|motor\.contexto)\b/.test(ctx) || /\?\s*\{\s*\.\.\.contexto\b/.test(ctx ?? "");
    const ok = (deMotor && motorConSurtidos) || /\bsurtidos\b/.test(ctx ?? "");
    if (!ok) faltas.push(`${ruta}: concilia una fila con un contexto que no trae los surtidos → contexto: ${ctx}`);
  }
  return faltas;
}

test("CADA LLAMADO AL MOTOR DE CONCILIACIÓN, EN TODO EL REPO, LE PASA LOS SURTIDOS DEL PROVEEDOR", () => {
  const vistos = [];
  const faltas = [];
  for (const ruta of archivos()) {
    const fuente = sinComentarios(fs.readFileSync(path.join(RAIZ, ruta), "utf8"));
    if (!ENTRADAS.some((n) => llamados(fuente, n).length)) continue;
    vistos.push(ruta);
    faltas.push(...revisar(ruta, fuente));
  }
  assert.deepEqual(faltas, []);
  // Que el recorrido vea lo que tiene que ver: si un cambio de forma lo dejara
  // ciego, el verde no diría nada.
  for (const r of [
    "lib/proveedores/listas/procesarListaLeida.js",
    "lib/proveedores/listas/reconciliarImportacion.js",
    "lib/proveedores/listas/loYaVinculadoPorNombre.js",
    "app/api/proveedores/listas/[id]/releer-propuestas/route.js",
    "app/api/proveedores/listas/[id]/filas/[filaId]/vincular/route.js",
    "app/api/proveedores/listas/[id]/filas/[filaId]/otra-fila/route.js",
    "app/api/proveedores/listas/[id]/productos/[productoBaseId]/en-la-lista/route.js",
    "scripts/reconciliar-importacion-lista.mjs",
  ]) {
    assert.ok(vistos.includes(r), `el recorrido no vio ${r}`);
  }
});

test("EL CANDADO DISTINGUE: UN LLAMADO SIN LOS SURTIDOS ES UNA FALTA", () => {
  // Las formas reales de este repo, con y sin los surtidos.
  assert.equal(revisar("x.js", "conciliarLista({ filas, contexto: { grupoId, surtidos }, config })").length, 0);
  assert.equal(revisar("x.js", "conciliarLista({ filas, contexto: { grupoId }, config })").length, 1);
  const motor = "const { config, contexto } = motorParaEstaLista({ cab, reg, surtidos });\n";
  assert.equal(revisar("x.js", `${motor}conciliarFila({ fila, indice, contexto, config });`).length, 0);
  assert.equal(revisar("x.js", "const { config, contexto } = motorParaEstaLista({ cab, reg });\nconciliarFila({ fila, contexto, config });").length, 2);
  assert.equal(revisar("x.js", `${motor}conciliarFila({ fila, contexto: { grupoId, cabecera }, config });`).length, 1);
  assert.equal(revisar("x.js", `${motor}conciliarFila({ fila, contexto: { ...contexto, lecturasRecordadas }, config });`).length, 0);
});

test("UN VÍNCULO A MANO SOBRE UN RENGLÓN: LAS TRES RUTAS LO PREGUNTAN ANTES DE GUARDAR EL CÓDIGO", () => {
  for (const [ruta, antesDe] of [
    ["app/api/proveedores/listas/[id]/filas/[filaId]/otra-fila/route.js", "guardarCodigoDeLaFila(tx"],
    ["app/api/proveedores/listas/[id]/productos/[productoBaseId]/en-la-lista/route.js", "guardarCodigoDeLaFila(tx"],
  ]) {
    const f = sinComentarios(fs.readFileSync(path.join(RAIZ, ruta), "utf8"));
    const i = f.indexOf("rechazoPorSurtido(filaNueva, surtidos)");
    assert.ok(i > 0 && i < f.indexOf(antesDe), `${ruta} no rechaza el surtido antes de guardar el código`);
  }
  const vincular = sinComentarios(fs.readFileSync(path.join(RAIZ, "app/api/proveedores/listas/[id]/filas/[filaId]/vincular/route.js"), "utf8"));
  assert.match(vincular, /decidirVinculoDeLaFila\(\{ fila, productoBaseId, surtidos \}\)/);
});
