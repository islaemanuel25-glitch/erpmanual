// Candado: /api/transferencias/listar hace el barrido del período solo cuando
// se piden los totales (2026-12-13).
//
// ── EL CASO ────────────────────────────────────────────────────────────────
//
// El barrido —el findMany de hasta MAX_TRANSFERENCIAS + 1 con detalle, de donde
// salen los totales valorizados— corría en CADA página. El 2026-12-10 el chat
// pidió muchas páginas a la vez y cada una tardó ~25 s con su barrido: se
// llevaron el pool de Prisma y el POS dio 500 al cobrar.
//
// ── LO QUE SE AFIRMA, CON LA RUTA REAL ─────────────────────────────────────
//
// `lib/prisma.js` usa `global.prisma` fuera de producción: acá una base de
// mentira que anota cada findMany de transferencias. Página 1 → barrido y
// totales. Páginas 2 en adelante → sin barrido y sin totales. Con `totales=1`
// (lo que pide la pantalla) → barrido en cualquier página.
//
// Correr con:
//   node --import ./scripts/alias-loader.mjs --test lib/transferencias/listarSinBarridoFueraDePagina1.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

process.env.AUTH_SECRET ||= "candado-listar-sin-barrido";

const LOCAL = 3;
const GRUPO = 1;
const consultas = [];

globalThis.prisma = {
  transferencia: {
    count: async () => 60,
    groupBy: async () => [{ estado: "Recibida", _count: { _all: 60 } }],
    findMany: async (args) => {
      consultas.push(args);
      return [];
    },
  },
  usuario: { findMany: async () => [] },
  grupoLocal: { findFirst: async () => ({ grupoId: GRUPO }), findMany: async () => [] },
  grupoDeposito: { findFirst: async () => null },
};

const { GET } = await import("../../app/api/transferencias/listar/route.js");
const { pedidoComoElUsuario } = await import("@/lib/mcp/rutaDelErp.js");
const { MAX_TRANSFERENCIAS } = await import("@/lib/transferencias/agregadosPeriodo.js");

const USUARIO = {
  id: 9,
  nombre: "Encargada",
  email: "encargada@local",
  rolId: 2,
  rol: { nombre: "Encargado", esSistema: false, permisos: ["transferencias.ver"] },
  localId: LOCAL,
  local: { es_deposito: false },
};

const esBarrido = (args) => args?.take === MAX_TRANSFERENCIAS + 1;

async function listar(parametros) {
  consultas.length = 0;
  const res = await GET(pedidoComoElUsuario({ usuario: USUARIO, origen: "http://localhost", ruta: "/api/transferencias/listar", parametros }));
  const datos = await res.json();
  assert.equal(res.status, 200, JSON.stringify(datos));
  assert.equal(datos.ok, true);
  return { datos, barridos: consultas.filter(esBarrido).length };
}

test("página 1: hace el barrido y devuelve los totales", async () => {
  const { datos, barridos } = await listar({ page: 1 });
  assert.equal(barridos, 1);
  assert.equal(datos.totalCostoGlobal, 0);
  assert.equal(datos.resumen.importeTotal, 0);
  assert.deepEqual(datos.productosMasTransferidos, []);
  assert.equal(datos.truncado, false);
});

test("de la página 2 en adelante: no hace el barrido ni devuelve totales", async () => {
  for (const page of [2, 3]) {
    const { datos, barridos } = await listar({ page });
    assert.equal(barridos, 0, `la página ${page} hizo el barrido`);
    // La página sí trae sus filas: la consulta paginada corrió.
    assert.ok(consultas.some((a) => a.take === 25 && a.skip === (page - 1) * 25), `la página ${page} no pidió sus filas`);
    assert.equal(datos.total, 60);
    assert.equal(datos.resumen.total, 60);
    for (const clave of ["totalCostoGlobal", "resumenPorEstado", "productosMasTransferidos", "productosDistintos", "truncado"]) {
      assert.ok(!(clave in datos), `la página ${page} devolvió ${clave} sin barrido`);
    }
    assert.ok(!("importeTotal" in datos.resumen));
  }
});

test("con totales=1 (lo que pide la pantalla): barrido en cualquier página", async () => {
  const { datos, barridos } = await listar({ page: 3, totales: 1 });
  assert.equal(barridos, 1);
  assert.equal(datos.resumen.importeTotal, 0);
  assert.deepEqual(datos.resumenPorEstado, []);
});
