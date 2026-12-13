// Candados del turno de las herramientas del chat (2026-12-13).
//
// ── EL CASO ────────────────────────────────────────────────────────────────
//
// El 2026-12-10 a las 18:06 UTC el chat lanzó unas 15 consultar_transferencias
// en paralelo, de ~25 s cada una. Se llevaron el pool de Prisma (17 conexiones,
// 10 s de espera) y /api/pos-ventas/crear dio 500: el POS no pudo cobrar.
//
// ── LO QUE SE AFIRMA ───────────────────────────────────────────────────────
//
// Por `ejecutarHerramienta` —lo que corre el servidor MCP en cada llamada del
// chat—, diez llamadas a la vez: nunca corren más de 2 juntas, las demás
// esperan y TODAS terminan bien, ninguna con error.
//
// Correr con:
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/turnoDeHerramientas.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.MCP_HERRAMIENTAS_SIMULTANEAS;

const { ejecutarHerramienta } = await import("@/lib/mcp/servidorMcp.js");
const { crearTurno } = await import("@/lib/mcp/turnoDeHerramientas.js");
const { HERRAMIENTAS_SIMULTANEAS_POR_DEFECTO, herramientasSimultaneasMcp } = await import("@/lib/mcp/config.js");

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Una herramienta de lectura de mentira que cuenta cuántas corren a la vez. */
function herramientaQueCuenta() {
  const medida = { ahora: 0, maximo: 0, corridas: 0 };
  const herramienta = {
    nombre: "consultar_de_prueba",
    titulo: "De prueba",
    descripcion: "",
    argumentos: {},
    ejecutar: async () => {
      medida.ahora++;
      medida.maximo = Math.max(medida.maximo, medida.ahora);
      await esperar(20);
      medida.ahora--;
      medida.corridas++;
      return { status: 200, datos: { ok: true } };
    },
  };
  return { herramienta, medida };
}

// La base del registro de llamadas: anota y no hace nada más.
const db = {
  mcpLlamada: { create: async () => ({ id: 1 }), deleteMany: async () => ({ count: 0 }) },
  local: { findUnique: async () => null, findFirst: async () => null },
  grupoLocal: { findFirst: async () => null, findMany: async () => [] },
  grupoDeposito: { findFirst: async () => null, findMany: async () => [] },
};
const ctx = { usuario: { id: 1, localId: 1, rol: { permisos: [] } }, clienteId: null, origen: "http://localhost", db };

test("el límite sale del ambiente, 2 por defecto, y un valor inválido cae al defecto", () => {
  assert.equal(HERRAMIENTAS_SIMULTANEAS_POR_DEFECTO, 2);
  assert.equal(herramientasSimultaneasMcp({}), 2);
  assert.equal(herramientasSimultaneasMcp({ MCP_HERRAMIENTAS_SIMULTANEAS: "4" }), 4);
  for (const malo of ["0", "-1", "2.5", "dos", ""]) {
    assert.equal(herramientasSimultaneasMcp({ MCP_HERRAMIENTAS_SIMULTANEAS: malo }), 2, `"${malo}"`);
  }
});

test("10 llamadas MCP simultáneas: nunca corren más de 2 a la vez, y todas terminan bien", async () => {
  const { herramienta, medida } = herramientaQueCuenta();
  const resultados = await Promise.all(Array.from({ length: 10 }, () => ejecutarHerramienta(herramienta, {}, ctx)));
  assert.equal(medida.corridas, 10, "no corrieron las diez");
  assert.equal(medida.maximo, 2, `corrieron ${medida.maximo} a la vez`);
  for (const r of resultados) assert.notEqual(r.isError, true, "una llamada en espera terminó en error");
});

test("contraprueba: sin el turno, las diez corren juntas (la medida sirve)", async () => {
  const { herramienta, medida } = herramientaQueCuenta();
  await Promise.all(Array.from({ length: 10 }, () => herramienta.ejecutar()));
  assert.equal(medida.maximo, 10);
});

test("el turno no deja colar un tercero cuando se libera un lugar", async () => {
  const turno = crearTurno(2);
  let ahora = 0;
  let maximo = 0;
  const tarea = async (ms) => {
    ahora++;
    maximo = Math.max(maximo, ahora);
    await esperar(ms);
    ahora--;
  };
  // Mientras unas terminan, otras llegan: tiempos distintos y llegadas escalonadas.
  const corridas = [];
  for (let i = 0; i < 12; i++) {
    corridas.push(turno.correr(() => tarea(5 + (i % 3) * 5)));
    if (i % 4 === 3) await esperar(3);
  }
  await Promise.all(corridas);
  assert.equal(maximo, 2);
});

test("si una herramienta lanza, el lugar se libera y la fila sigue", async () => {
  const turno = crearTurno(1);
  await assert.rejects(turno.correr(async () => { throw new Error("falla"); }));
  assert.equal(await turno.correr(async () => "siguió"), "siguió");
});
