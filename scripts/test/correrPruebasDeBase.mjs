// scripts/test/correrPruebasDeBase.mjs
//
// CORRE TODAS LAS PRUEBAS CONTRA LA BASE, una detrás de otra, y sale con error
// si alguna no quedó verde, listando cuáles al final con el cierre de su salida.
//
//   DATABASE_URL=postgresql://…/erpazul_al npm run test:db
//   DATABASE_URL=… npm run test:db -- cierreCaja pedidosEnviarCancelar   (solo esas)
//
// Contra la base de desarrollo (`erpazul_al`), nunca contra producción: cada
// prueba pide su cliente a `scripts/lib/clientePrisma.mjs`, que exige host
// local para escribir. Por qué existe y qué cuenta como roja:
// `scripts/test/corridaDeBase.mjs`.
//
// Sin AUTH_SECRET pone uno al azar para la corrida: las pruebas firman sus
// sesiones con él y no tiene que ser el de nadie.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pruebasDeBase, resumenDeCorrida, sinSecretos, veredicto } from "./corridaDeBase.mjs";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TOPE_MS = Number(process.env.TOPE_PRUEBA_DB_MS || 20 * 60 * 1000);
const RENGLONES_DE_CIERRE = 25;

if (!process.env.DATABASE_URL) {
  console.error("ABORTADO: falta DATABASE_URL (la base de desarrollo, erpazul_al).");
  process.exit(2);
}
const env = { ...process.env, AUTH_SECRET: process.env.AUTH_SECRET || randomBytes(24).toString("hex") };

const archivos = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "scripts/pruebas-db"], {
  cwd: RAIZ,
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);
const pedidas = process.argv.slice(2);
const todas = pruebasDeBase(archivos);
const aCorrer = pedidas.length ? todas.filter((a) => pedidas.some((p) => path.basename(a, ".mjs") === p)) : todas;
if (pedidas.length && aCorrer.length !== pedidas.length) {
  console.error(`ABORTADO: no existen como prueba: ${pedidas.filter((p) => !todas.some((a) => path.basename(a, ".mjs") === p)).join(", ")}`);
  process.exit(2);
}

// Lo que ya estaba cambiado antes de correr, para avisar solo de lo que tocó
// una prueba (ticketTransferencia, por ejemplo, reescribe su fixture).
const cambiados = () =>
  execFileSync("git", ["status", "--porcelain"], { cwd: RAIZ, encoding: "utf8" }).split("\n").filter(Boolean);
const antesDeCorrer = new Set(cambiados());

const resultados = [];
for (const archivo of aCorrer) {
  const inicio = Date.now();
  const r = spawnSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", archivo], {
    cwd: RAIZ,
    env,
    encoding: "utf8",
    timeout: TOPE_MS,
    maxBuffer: 256 * 1024 * 1024,
  });
  const salida = sinSecretos(`${r.stdout ?? ""}${r.stderr ?? ""}`);
  const resultado = { archivo, status: r.status, signal: r.signal, error: r.error ?? null, salida };
  resultados.push(resultado);
  const v = veredicto(resultado);
  console.log(`${v === "verde" ? "✓" : "✗"} ${archivo} (${Math.round((Date.now() - inicio) / 1000)} s)`);
}

const { lineas, codigo, malas } = resumenDeCorrida(resultados);
for (const r of malas) {
  console.log(`\n── ${r.archivo} ${"─".repeat(Math.max(0, 66 - r.archivo.length))}`);
  console.log(r.salida.trimEnd().split("\n").slice(-RENGLONES_DE_CIERRE).join("\n"));
}
const tocados = cambiados().filter((l) => !antesDeCorrer.has(l));
if (tocados.length) {
  console.log("\nLa corrida dejó cambiados estos archivos del repo (revisarlos antes de commitear):");
  for (const l of tocados) console.log(`  ${l}`);
}
console.log(`\n${lineas.join("\n")}`);
process.exit(codigo);
