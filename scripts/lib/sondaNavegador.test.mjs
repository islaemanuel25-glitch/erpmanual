// CANDADO: CÓMO SE LEVANTA EL NAVEGADOR DE LA SONDA DE CASCADA.
//
//   node --import ./scripts/alias-loader.mjs --test scripts/lib/sondaNavegador.test.mjs
//
// Lo que la sonda MIDE no está acá: necesita un navegador y no va en la suite.
// Acá está lo que cambia entre entornos —qué navegador, con qué argumentos, con
// qué WebSocket— y la promesa más importante del cambio: el comando de siempre,
// en Windows con Edge, arma EXACTAMENTE lo mismo que antes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import {
  EDGE_POR_DEFECTO,
  argumentosDelNavegador,
  esErrorPasajero,
  navegarConReintentos,
  opcionesDeLaSonda,
  resolverWebSocket,
  webSocketDeLaSalida,
  TOPE_ARRANQUE_MS,
} from "./sondaNavegador.mjs";

const argv = (...resto) => ["node", "scripts/sonda-cascada.mjs", ...resto];

/** Los argumentos que la sonda le pasaba al navegador antes del cambio, copiados del fuente de entonces. */
const ARGUMENTOS_DE_SIEMPRE = (puerto, perfil) => [
  "--headless=new",
  `--remote-debugging-port=${puerto}`,
  `--user-data-dir=${perfil}`,
  "--window-size=1366,900",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-gpu",
];

test("el comando de siempre: Edge de Windows, sin sandbox apagado, mismos argumentos", () => {
  const o = opcionesDeLaSonda(argv("--base", "https://operix.cloud"), { tmpdir: "/tmp" });
  assert.equal(o.base, "https://operix.cloud");
  assert.equal(o.ruta, "/login");
  assert.equal(o.puerto, 9226);
  assert.equal(o.perfil, "/tmp/sonda-cascada-edge-9226".replace(/\//g, require_sep()));
  assert.equal(o.navegador, EDGE_POR_DEFECTO);
  assert.equal(EDGE_POR_DEFECTO, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe");
  assert.equal(o.sinSandbox, false);
  assert.deepEqual(argumentosDelNavegador(o), ARGUMENTOS_DE_SIEMPRE(9226, o.perfil));
});

test("sin ningún flag, los defaults de siempre", () => {
  const o = opcionesDeLaSonda(argv(), { tmpdir: "/tmp" });
  assert.equal(o.base, "http://localhost:3000");
  assert.equal(o.ruta, "/login");
  assert.equal(o.navegador, EDGE_POR_DEFECTO);
});

test("navegador explícito con --edge, sin tocar nada más", () => {
  const o = opcionesDeLaSonda(argv("--base", "https://operix.cloud", "--edge", "/opt/pw-browsers/chromium"));
  assert.equal(o.navegador, "/opt/pw-browsers/chromium");
  assert.equal(o.sinSandbox, false, "elegir navegador no apaga el sandbox");
  assert.ok(!argumentosDelNavegador(o).includes("--no-sandbox"));
});

test("--no-sandbox se pide explícito y agrega ese argumento, y solo ése, al final", () => {
  const o = opcionesDeLaSonda(
    argv("--base", "https://operix.cloud", "--edge", "/opt/pw-browsers/chromium", "--no-sandbox"),
    { tmpdir: "/tmp" }
  );
  assert.equal(o.sinSandbox, true);
  assert.deepEqual(argumentosDelNavegador(o), [...ARGUMENTOS_DE_SIEMPRE(9226, o.perfil), "--no-sandbox"]);
});

test("--no-sandbox no se come el valor del flag que sigue", () => {
  const o = opcionesDeLaSonda(argv("--no-sandbox", "--base", "https://operix.cloud", "--url", "/otra"));
  assert.equal(o.sinSandbox, true);
  assert.equal(o.base, "https://operix.cloud");
  assert.equal(o.ruta, "/otra");
});

test("el perfil sigue atado al puerto", () => {
  const o = opcionesDeLaSonda(argv("--puerto-cdp", "9300"), { tmpdir: "/tmp" });
  assert.equal(o.puerto, 9300);
  assert.ok(o.perfil.endsWith("sonda-cascada-edge-9300"));
  assert.ok(argumentosDelNavegador(o).includes("--remote-debugging-port=9300"));
});

// ── WEBSOCKET ─────────────────────────────────────────────────────────────

test("con WebSocket global, usa el global", async () => {
  class Global {}
  const r = await resolverWebSocket({ global: Global, importar: () => assert.fail("no tenía que importar ws") });
  assert.equal(r.WebSocket, Global);
  assert.equal(r.origen, "global");
});

test("Node sin WebSocket global (Node 18): usa el paquete ws", async () => {
  class DeWs {}
  const r = await resolverWebSocket({ global: undefined, importar: async () => ({ WebSocket: DeWs }) });
  assert.equal(r.WebSocket, DeWs);
  assert.equal(r.origen, "ws");
});

test("el paquete ws que el repo ya tiene se puede usar de verdad", async () => {
  const r = await resolverWebSocket({ global: undefined });
  assert.equal(r.origen, "ws", r.error);
  assert.equal(typeof r.WebSocket, "function");
  // La sonda le pone onopen, onerror y onmessage, y usa send.
  assert.ok("onopen" in r.WebSocket.prototype && "onmessage" in r.WebSocket.prototype);
});

test("sin global y sin ws, no tira: devuelve el motivo para informarlo en ROJO", async () => {
  const r = await resolverWebSocket({
    global: undefined,
    importar: async () => {
      throw new Error("Cannot find package 'ws'");
    },
  });
  assert.equal(r.WebSocket, undefined);
  assert.match(r.error, /WebSocket global/);
});

// ── LA SONDA USA ESTO, Y NO MIDE DISTINTO ─────────────────────────────────

test("la sonda lanza el navegador con estos argumentos y habla con este WebSocket", () => {
  const src = fs
    .readFileSync(new URL("../sonda-cascada.mjs", import.meta.url), "utf8")
    .replace(/\/\/[^\n]*/g, "");
  assert.match(src, /argumentosDelNavegador\(\{ puerto: PUERTO, perfil: PERFIL, sinSandbox: OPCIONES\.sinSandbox \}\)/);
  assert.ok(src.includes("new conexion.WebSocket("), "la sonda volvió a depender del WebSocket global");
  assert.ok(!/new WebSocket\(/.test(src), "la sonda volvió a depender del WebSocket global");
  assert.ok(src.includes("ROJO · NO SE PUEDE MEDIR"), "sin WebSocket tiene que ser rojo");
});

// ── EL NAVEGADOR ESTÁ LISTO CUANDO LO DICE, NO A LOS 15 s ─────────────────
//
// Tres corridas (39800858242, 39837127411, 39973221585) murieron a los 15 s
// justos con "no respondió al puerto de depuración 9226": la espera era un
// número fijo de intentos, y un Chrome en frío en el runner tarda más.

test("la línea que Chrome escribe en stderr da el WebSocket; sin ella, null", () => {
  // Forma real de la línea de Chrome, con el ruido de stderr que la rodea.
  const stderr =
    "[1023/145140.123:ERROR:bus.cc(407)] Failed to connect to the bus\n" +
    "\nDevTools listening on ws://127.0.0.1:9226/devtools/browser/3f1c2b7e-8a1d-4c55-9b0e-0d6f1a2b3c4d\n";
  assert.equal(
    webSocketDeLaSalida(stderr),
    "ws://127.0.0.1:9226/devtools/browser/3f1c2b7e-8a1d-4c55-9b0e-0d6f1a2b3c4d"
  );
  // CONTRAPRUEBA: con el stderr de un Chrome que todavía arranca, no hay URL.
  assert.equal(webSocketDeLaSalida("[1023/145140.123:ERROR:bus.cc(407)] Failed to connect to the bus\n"), null);
  assert.equal(webSocketDeLaSalida("DevTools listening on "), null, "a medio escribir todavía no está");
  assert.equal(webSocketDeLaSalida(undefined), null);
});

test("la sonda espera la línea del navegador, con tope largo, y ya no cuenta intentos", () => {
  const src = fs
    .readFileSync(new URL("../sonda-cascada.mjs", import.meta.url), "utf8")
    .replace(/\/\/[^\n]*/g, "");
  assert.ok(src.includes("webSocketDeLaSalida(salida)"), "la sonda no lee la línea de Chrome");
  assert.ok(src.includes('stdio: ["ignore", "ignore", "pipe"]'), "sin stderr en caño no hay línea que leer");
  assert.ok(!/for \(let i = 0; i < 60; i\+\+\)/.test(src), "volvió la espera de 60 intentos fijos");
  assert.ok(!src.includes("/json/version"), "volvió el sondeo del puerto");
  assert.ok(src.includes('proceso.on("exit"'), "si el navegador se muere hay que decirlo, no esperar el tope");
  assert.ok(src.includes("ROJO · NO SE PUEDE MEDIR: el navegador del runner no arrancó"));
  assert.ok(src.includes("NO RESPONDE: ${navegacion.errorText}"), "un destino caído tiene que ser ROJO con su motivo");
  assert.ok(TOPE_ARRANQUE_MS >= 60_000, "el tope es para no colgar, no la espera");
});

// ── UN ERROR PASAJERO SE REINTENTA; UNO DE VERDAD, NO ─────────────────────
//
// Cuatro corridas dieron ROJO con producción sana porque el navegador tenía un
// solo intento (el detalle está en `sondaNavegador.mjs`).

const PASAJEROS = [
  "net::ERR_CERT_VERIFIER_CHANGED",
  "net::ERR_NETWORK_CHANGED",
  "net::ERR_CONNECTION_CLOSED",
  "net::ERR_CONNECTION_RESET",
  "net::ERR_TIMED_OUT",
  "net::ERR_CONNECTION_TIMED_OUT",
];
const DEFINITIVOS = [
  "net::ERR_CERT_DATE_INVALID",
  "net::ERR_CERT_AUTHORITY_INVALID",
  "net::ERR_CERT_COMMON_NAME_INVALID",
  "net::ERR_NAME_NOT_RESOLVED",
];

/** Navegación simulada: contesta un error por vez y, agotados, carga. */
async function navegarCon(errores) {
  const cola = [...errores];
  const esperas = [];
  const avisos = [];
  let navegaciones = 0;
  const r = await navegarConReintentos({
    navegar: async () => {
      navegaciones += 1;
      const errorText = cola.shift();
      return errorText ? { frameId: "f", errorText } : { frameId: "f" };
    },
    esperar: async (ms) => void esperas.push(ms),
    avisar: (l) => avisos.push(l),
  });
  return { ...r, navegaciones, esperas, avisos };
}

test("qué errores son pasajeros: esos seis, por igualdad, y ninguno más", () => {
  for (const e of PASAJEROS) assert.equal(esErrorPasajero(e), true, e);
  for (const e of [...DEFINITIVOS, "net::ERR_CONNECTION_REFUSED", "net::ERR_TIMED_OUT_X", "", undefined, null]) {
    assert.equal(esErrorPasajero(e), false, String(e));
  }
});

test("un error pasajero y después carga: sigue, y el intento fallido queda escrito", async () => {
  for (const e of PASAJEROS) {
    const r = await navegarCon([e]);
    assert.equal(r.errorText, null, e);
    assert.equal(r.navegaciones, 2);
    assert.deepEqual(r.esperas, [5000]);
    assert.equal(r.avisos.length, 1);
    assert.ok(r.avisos[0].includes(e));
  }
});

test("tres errores pasajeros: tres intentos y ni uno más, con el último error", async () => {
  const r = await navegarCon(["net::ERR_CONNECTION_CLOSED", "net::ERR_CONNECTION_RESET", "net::ERR_TIMED_OUT"]);
  assert.equal(r.errorText, "net::ERR_TIMED_OUT");
  assert.equal(r.intentos, 3);
  assert.equal(r.navegaciones, 3);
  assert.deepEqual(r.esperas, [5000, 5000]);
  assert.equal(r.avisos.length, 3);
});

test("certificado inválido o nombre que no resuelve: un solo intento, sin esperar", async () => {
  for (const e of DEFINITIVOS) {
    const r = await navegarCon([e]);
    assert.equal(r.errorText, e);
    assert.equal(r.navegaciones, 1, e);
    assert.deepEqual(r.esperas, []);
  }
});

// La sonda ENTERA, como la corre el workflow, con un navegador de mentira que
// habla CDP: lo que las pruebas de arriba no ven es si ella usa la respuesta.
const SIN_SIMULADO = process.platform === "win32" && "el simulado se lanza por su shebang";

function correrLaSonda(navegaciones) {
  const aqui = (ruta) => fileURLToPath(new URL(ruta, import.meta.url));
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [
        aqui("../sonda-cascada.mjs"),
        ...["--base", "https://operix.cloud", "--puerto-cdp", "0"],
        ...["--edge", aqui("./navegadorSimulado.mjs")],
      ],
      { env: { ...process.env, NAVEGACIONES: navegaciones.join(",") }, timeout: 60_000 },
      (error, stdout) =>
        error && typeof error.code !== "number" ? reject(error) : resolve({ codigo: error?.code ?? 0, stdout })
    );
  });
}

test("la sonda entera: falla una vez, carga, mide y da VERDE sin ninguna línea ROJO", { skip: SIN_SIMULADO }, async () => {
  const r = await correrLaSonda(["net::ERR_CERT_VERIFIER_CHANGED"]);
  assert.equal(r.codigo, 0, r.stdout);
  assert.match(r.stdout, /intento 1 de 3: .*net::ERR_CERT_VERIFIER_CHANGED/);
  assert.match(r.stdout, /^VERDE · /m);
  // El cliente de /deploy toma cualquier línea que empiece así como un rojo.
  assert.doesNotMatch(r.stdout, /^ROJO · /m);
});

test("la sonda entera: tres fallas es ROJO y no mide, aunque un cuarto intento cargaría", { skip: SIN_SIMULADO }, async () => {
  const r = await correrLaSonda(["net::ERR_CONNECTION_CLOSED", "net::ERR_CONNECTION_CLOSED", "net::ERR_CONNECTION_RESET"]);
  assert.equal(r.codigo, 1, r.stdout);
  assert.match(r.stdout, /^ROJO · https:\/\/operix\.cloud\/login NO RESPONDE: net::ERR_CONNECTION_RESET \(3 intentos\)$/m);
  assert.doesNotMatch(r.stdout, /^VERDE · /m);
});

test("la sonda entera: certificado vencido es ROJO en el primer intento", { skip: SIN_SIMULADO }, async () => {
  const r = await correrLaSonda(["net::ERR_CERT_DATE_INVALID"]);
  assert.equal(r.codigo, 1, r.stdout);
  assert.match(r.stdout, /^ROJO · .*net::ERR_CERT_DATE_INVALID \(1 intento\)$/m);
  assert.doesNotMatch(r.stdout, /intento 2/);
});

function require_sep() {
  // `path.join` usa el separador del sistema; el candado corre en Linux y en Windows.
  return process.platform === "win32" ? "\\" : "/";
}
