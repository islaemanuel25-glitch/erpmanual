// scripts/test/correrPruebasDeBase.mjs
//
// CORRE TODAS LAS PRUEBAS CONTRA LA BASE y sale con error si alguna no quedó
// verde, listando cuáles al final con el cierre de su salida.
//
//   DATABASE_URL=postgresql://…/erpazul_al npm run test:db
//   DATABASE_URL=… npm run test:db -- cierreCaja pedidosEnviarCancelar   (solo esas)
//   DATABASE_URL=… npm run test:db -- --sin=contrapruebasRevision           (todas menos ésa)
//
// Contra el servidor de desarrollo, nunca contra producción: cada prueba pide
// su cliente a `scripts/lib/clientePrisma.mjs`, que exige host local para
// escribir, y este corredor también. Por qué existe y qué cuenta como roja:
// `scripts/test/corridaDeBase.mjs`.
//
// Sin AUTH_SECRET pone uno al azar para la corrida: las pruebas firman sus
// sesiones con él y no tiene que ser el de nadie.
//
// ── CADA PRUEBA EN SU BASE, VARIAS A LA VEZ ────────────────────────────────
//
// Hasta el 2026-12-06 corrían de a una, todas contra la base de DATABASE_URL:
// pasaban los veinte minutos y había que partir la corrida en tandas. De a
// una no era una decisión, era la consecuencia de compartir la base: dos
// pruebas encimadas sobre los mismos datos se estorban.
//
// Ahora el corredor arma UNA plantilla —las migraciones del repo y
// `prisma/seed.js` sobre una base vacía, lo mismo que pide el CLAUDE.md para
// armar `erpazul_al`— y a cada prueba le da una base propia copiada de ella
// (CREATE DATABASE … TEMPLATE, que copia archivos), que tira al terminar. Así
// corren tantas a la vez como núcleos hay (`PRUEBAS_DB_EN_PARALELO` lo pisa).
// La base de DATABASE_URL no se toca: de ella solo se toman el servidor y las
// credenciales.
//
// Las de `CORREN_SOLAS` van de a una, contra la base de DATABASE_URL como
// antes, cada una con su motivo escrito en la lista; arrancan cuando ya no
// queda ninguna otra en cola.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const { execFileSync, spawn } = await import("node:child_process");
const { randomBytes } = await import("node:crypto");
const os = await import("node:os");
const path = await import("node:path");
const { fileURLToPath } = await import("node:url");
const { TOPE_POR_PRUEBA_MS, afirmacionesQueFallaron, elegirPruebas, nombreDeBaseDePrueba, planDeCorrida, pruebasDeBase, resumenDeCorrida, sinSecretos, topeDe, veredicto } = await import("./corridaDeBase.mjs");
const { resumenDeTiempos, topeDelJobMs } = await import("./avisoDeTope.mjs");
const { aplicarMigraciones } = await import("../pruebas-db/lib/libroEnElTiempo.mjs");

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
// TOPE_PRUEBA_DB_MS pisa el tope de todas, también el de la que tiene uno propio.
const TOPE_PEDIDO_MS = Number(process.env.TOPE_PRUEBA_DB_MS) || null;
const topeMsDe = (archivo) => TOPE_PEDIDO_MS ?? topeDe(archivo);
const RENGLONES_DE_CIERRE = 25;
const EN_PARALELO = Math.max(1, Number(process.env.PRUEBAS_DB_EN_PARALELO) || os.availableParallelism());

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
let elegidas;
try {
  elegidas = elegirPruebas(pruebasDeBase(archivos), process.argv.slice(2));
} catch (e) {
  console.error(`ABORTADO: ${e.message}`);
  process.exit(2);
}
const { aCorrer, afuera } = elegidas;
const { enParalelo, solas } = planDeCorrida(aCorrer);

// Lo que ya estaba cambiado antes de correr, para avisar solo de lo que tocó
// una prueba (ticketTransferencia, por ejemplo, reescribe su fixture).
const cambiados = () =>
  execFileSync("git", ["status", "--porcelain"], { cwd: RAIZ, encoding: "utf8" }).split("\n").filter(Boolean);
const antesDeCorrer = new Set(cambiados());

const URL_CORRIDA = new URL(process.env.DATABASE_URL);
const BASE_CORRIDA = URL_CORRIDA.pathname.slice(1);
const PLANTILLA = `${BASE_CORRIDA}_t_plantilla`;
const urlDe = (nombre) => {
  const u = new URL(URL_CORRIDA);
  u.pathname = `/${nombre}`;
  return u.toString();
};

/** Corre un proceso y junta su salida; con el tope vencido lo mata (queda "colgada"). */
function correr(args, entorno, topeMs = TOPE_PEDIDO_MS ?? TOPE_POR_PRUEBA_MS) {
  return new Promise((resolve) => {
    const hijo = spawn(process.execPath, args, { cwd: RAIZ, env: entorno, stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    hijo.stdout.on("data", (d) => { salida += d; });
    hijo.stderr.on("data", (d) => { salida += d; });
    const tope = setTimeout(() => hijo.kill("SIGKILL"), topeMs);
    hijo.on("error", (error) => { clearTimeout(tope); resolve({ status: null, signal: null, error, salida }); });
    hijo.on("close", (status, signal) => { clearTimeout(tope); resolve({ status, signal, error: null, salida }); });
  });
}

const resultados = [];
const tiempos = [];
const anotar = (archivo, r, inicio) => {
  const resultado = { archivo, status: r.status, signal: r.signal, error: r.error, salida: sinSecretos(r.salida) };
  resultados.push(resultado);
  const ms = Date.now() - inicio;
  tiempos.push({ que: path.basename(archivo), ms, topeMs: topeMsDe(archivo) });
  const v = veredicto(resultado);
  console.log(`${v === "verde" ? "✓" : "✗"} ${archivo} (${Math.round(ms / 1000)} s)`);
};

// Las solas arrancan apenas no queda ninguna en cola, sin esperar a que
// terminen las que están corriendo: si no, los núcleos que se liberan quedan
// parados mientras la última lenta termina.
//
// Cada sola corre, como las demás, en su copia de la plantilla: en CI la base
// de la corrida está vacía —sin migrar— y topesDeTransaccion explotó ahí con
// "The table `public.Grupo` does not exist" mientras localmente pasaba, porque
// erpazul_al sí tiene tablas. Sin plantilla (cuando se pidieron solo solas) no
// hay de dónde copiar, y corren contra la base de la corrida, como antes.
let paraSolas = null;
let solasEnMarcha = null;
const arrancarSolas = () =>
  (solasEnMarcha ??= (async () => {
    for (const archivo of solas) {
      const inicio = Date.now();
      if (!paraSolas) {
        anotar(archivo, await correr(["--import", "./scripts/alias-loader.mjs", archivo], env, topeMsDe(archivo)), inicio);
        continue;
      }
      const nombre = nombreDeBaseDePrueba(BASE_CORRIDA, archivo);
      try {
        await paraSolas.copiar(nombre);
        anotar(archivo, await correr(["--import", "./scripts/alias-loader.mjs", archivo], { ...env, DATABASE_URL: urlDe(nombre) }, topeMsDe(archivo)), inicio);
      } catch (error) {
        anotar(archivo, { status: null, signal: null, error, salida: `no se pudo armar su base: ${error?.message || error}` }, inicio);
      } finally {
        await paraSolas.tirar(nombre).catch(() => {});
      }
    }
  })());

const inicioCorrida = Date.now();
if (enParalelo.length > 0) {
  // ESCRITURA: la fábrica exige servidor local y NODE_ENV distinto de production.
  const admin = await crearClientePrisma({ nivel: ESCRITURA, url: urlDe("postgres") });
  const tirar = (nombre) => admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${nombre}" WITH (FORCE)`);
  try {
    await tirar(PLANTILLA);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${PLANTILLA}" TEMPLATE template0`);
    aplicarMigraciones(urlDe(PLANTILLA));
    const semilla = await correr(["prisma/seed.js"], { ...env, DATABASE_URL: urlDe(PLANTILLA) });
    if (semilla.status !== 0) {
      console.error(`ABORTADO: el seed de la plantilla falló:\n${sinSecretos(semilla.salida).slice(-1500)}`);
      process.exitCode = 2;
    } else {
      // Las copias de la plantilla, de a una: Postgres no deja copiar una base
      // que otra sesión está copiando a la vez.
      let colaDeCopias = Promise.resolve();
      const copiar = (nombre) => {
        const r = colaDeCopias.then(async () => {
          await tirar(nombre);
          await admin.$executeRawUnsafe(`CREATE DATABASE "${nombre}" TEMPLATE "${PLANTILLA}"`);
        });
        colaDeCopias = r.catch(() => {});
        return r;
      };
      paraSolas = { copiar, tirar };
      const pendientes = [...enParalelo];
      const trabajador = async () => {
        while (pendientes.length > 0) {
          const archivo = pendientes.shift();
          const nombre = nombreDeBaseDePrueba(BASE_CORRIDA, archivo);
          const inicio = Date.now();
          try {
            await copiar(nombre);
            anotar(archivo, await correr(["--import", "./scripts/alias-loader.mjs", archivo], { ...env, DATABASE_URL: urlDe(nombre) }, topeMsDe(archivo)), inicio);
          } catch (error) {
            anotar(archivo, { status: null, signal: null, error, salida: `no se pudo armar su base: ${error?.message || error}` }, inicio);
          } finally {
            await tirar(nombre).catch(() => {});
          }
        }
        arrancarSolas();
      };
      await Promise.all(Array.from({ length: EN_PARALELO }, trabajador));
      await arrancarSolas();
    }
  } finally {
    await tirar(PLANTILLA).catch(() => {});
    await admin.$disconnect();
  }
}
if (process.exitCode === 2) process.exit(2);
await arrancarSolas();

const { lineas, codigo, malas } = resumenDeCorrida(resultados);
for (const r of malas) {
  console.log(`\n── ${r.archivo} ${"─".repeat(Math.max(0, 66 - r.archivo.length))}`);
  const fallaron = afirmacionesQueFallaron(r.salida);
  if (fallaron.length) console.log(`Lo que falló:\n${fallaron.join("\n")}\n── el final de la salida:`);
  console.log(r.salida.trimEnd().split("\n").slice(-RENGLONES_DE_CIERRE).join("\n"));
}
const tocados = cambiados().filter((l) => !antesDeCorrer.has(l));
if (tocados.length) {
  console.log("\nLa corrida dejó cambiados estos archivos del repo (revisarlos antes de commitear):");
  for (const l of tocados) console.log(`  ${l}`);
}
console.log(`\n${lineas.join("\n")}`);
if (afuera.length) console.log(`Afuera de esta corrida, a pedido: ${afuera.join(", ")}`);
console.log(`(${resultados.length} pruebas, ${EN_PARALELO} a la vez, ${Math.round((Date.now() - inicioCorrida) / 1000)} s)`);
for (const l of resumenDeTiempos(tiempos, { que: "la corrida de pruebas de base", ms: Date.now() - inicioCorrida, topeMs: topeDelJobMs(process.env) })) console.log(l);
process.exit(codigo);
