// CANDADOS DE LA LIMPIEZA DEL RELEVAMIENTO DE REVERSIONES (tanda 2, 76987ee).
//
//   node --import ./scripts/alias-loader.mjs --test lib/pedidos/limpiezaDeReversion.test.mjs
//
// Lo que se ve en la base lo prueba `scripts/pruebas-db/limpiezaDeReversion.mjs`
// contra erpazul_al (handlers reales, Bitácora incluida). Estos son los que
// corren en la suite, sin base:
//
//   1. `eliminarItem` ya no existe y nada lo llama.
//   2. "Quitar preparado" toma el bloqueo del pedido, frena Enviado y Enviando
//      adentro del bloqueo, y escribe `DATOS_LINEA_PENDIENTE`.
//   3. Lo por aceptar se descarta con UNA función (`lib/pedidos/loPorAceptar.js`)
//      desde cancelar, enviar y las tres rutas con que el depósito empieza; y
//      solo siembra el motivo de la Bitácora si borró algo.
//
// Los que leen fuente sacan los comentarios antes de mirar (regla 5).

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const { descartarLoPorAceptar, descartarSiElDepositoEmpezo, MOTIVO_DESCARTE_POR_ACEPTAR } = await import("./loPorAceptar.js");
const { conAuditoriaPropia, getStore } = await import("../auditoria/contexto.js");

const sinComentarios = (ruta) =>
  readFileSync(ruta, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

test("1: eliminarItem ya no existe y nada la llama", () => {
  assert.equal(existsSync("app/api/pos-transferencias/eliminarItem/route.js"), false);
  // Con --untracked: un llamador recién escrito también cuenta (regla 10).
  let salida = "";
  try {
    salida = execFileSync(
      "git",
      ["grep", "-n", "--untracked", "eliminarItem", "--", "app", "components", "lib", "scripts", ":!lib/pedidos/limpiezaDeReversion.test.mjs", ":!scripts/reports"],
      { encoding: "utf8" }
    );
  } catch (e) {
    // git grep sale con 1 cuando no encuentra nada: es el caso bueno.
    if (e.status !== 1) throw e;
  }
  assert.equal(salida.trim(), "", `todavía se nombra eliminarItem:\n${salida}`);
});

test("2: quitar preparado frena Enviado y Enviando adentro del bloqueo y deja la línea como Volver a pendiente", () => {
  const quitar = sinComentarios("app/api/pos-transferencias/detalle/quitar/route.js");
  assert.match(quitar, /const YA_SALIO = \["Enviado", "Enviando"\];/);
  const tx = quitar.slice(quitar.indexOf("prisma.$transaction("));
  assert.ok(quitar.includes("prisma.$transaction("), "quitar tiene que escribir en una transacción");
  const parIdx = tx.indexOf("await bloquearParDelPedido(tx, detalle.pos.origenId, detalle.pos.destinoId);");
  const filaIdx = tx.indexOf("const fila = await bloquearFilaDelPedido(tx, detalle.posTransferenciaId);");
  const frenoIdx = tx.indexOf("if (!fila || YA_SALIO.includes(fila.estado)) return null;");
  const canceladoIdx = tx.indexOf("if (fila?.estado === ESTADO_PEDIDO.CANCELADO) return CANCELADO_EN_EL_MEDIO;");
  const escribeIdx = tx.search(/tx\.posTransferenciaDetalle\.(update|delete)\(/);
  assert.ok(parIdx >= 0 && filaIdx > parIdx, "primero el par, después la fila");
  assert.ok(canceladoIdx > filaIdx && frenoIdx > filaIdx, "el estado se vuelve a mirar con la fila bloqueada");
  assert.ok(escribeIdx > frenoIdx && escribeIdx > canceladoIdx, "y recién después se escribe");
  assert.match(tx, /data: DATOS_LINEA_PENDIENTE \}/);
  // Fuera de la transacción no escribe nada.
  assert.doesNotMatch(quitar, /prisma\.posTransferenciaDetalle\.(update|delete)\(/);
});

test("3a: descartar lo por aceptar borra las filas del pedido y siembra el motivo solo si borró algo", async () => {
  const llamadas = [];
  const txCon = (count) => ({
    posTransferenciaPorAceptar: { deleteMany: async (args) => { llamadas.push(args); return { count }; } },
  });

  await conAuditoriaPropia(async () => {
    const n = await descartarLoPorAceptar(txCon(2), "7", MOTIVO_DESCARTE_POR_ACEPTAR.CANCELADO);
    assert.equal(n, 2);
    assert.deepEqual(llamadas.at(-1), { where: { posTransferenciaId: 7 } });
    assert.equal(getStore().motivoPorAceptar, MOTIVO_DESCARTE_POR_ACEPTAR.CANCELADO);
  });
  await conAuditoriaPropia(async () => {
    const n = await descartarLoPorAceptar(txCon(0), 7, MOTIVO_DESCARTE_POR_ACEPTAR.ENVIADO);
    assert.equal(n, 0);
    assert.equal(getStore().motivoPorAceptar, undefined, "sin nada borrado no hay motivo que contar");
  });
});

test("3b: si el depósito no empezó, lo por aceptar queda", async () => {
  let borro = false;
  const tx = {
    posTransferenciaDetalle: { count: async () => 0 },
    posTransferenciaPorAceptar: { deleteMany: async () => { borro = true; return { count: 1 }; } },
  };
  assert.equal(await descartarSiElDepositoEmpezo(tx, { id: 7, estado: "Solicitado" }), 0);
  assert.equal(borro, false);
  assert.equal(await descartarSiElDepositoEmpezo(tx, null), 0);
  assert.equal(borro, false);
  // Con el estado fuera de Solicitado, empezó: se borra con el motivo de empezar.
  await conAuditoriaPropia(async () => {
    assert.equal(await descartarSiElDepositoEmpezo(tx, { id: 7, estado: "Preparando" }), 1);
    assert.equal(getStore().motivoPorAceptar, MOTIVO_DESCARTE_POR_ACEPTAR.EMPEZADO);
  });
  assert.equal(borro, true);
});

test("3c: cancelar, enviar y las rutas con que el depósito empieza usan la misma función, adentro de su transacción", () => {
  const casos = {
    "app/api/pos-transferencias/cancelar/route.js": "await descartarLoPorAceptar(tx, posId, MOTIVO_DESCARTE_POR_ACEPTAR.CANCELADO);",
    "app/api/pos-transferencias/enviar/route.js": "await descartarLoPorAceptar(tx, pos.id, MOTIVO_DESCARTE_POR_ACEPTAR.ENVIADO);",
    "app/api/pos-transferencias/detalle/editar/route.js": "await descartarSiElDepositoEmpezo(tx, fila);",
    "app/api/pos-transferencias/detalle/agregar/route.js": "await descartarSiElDepositoEmpezo(tx, fila);",
    "app/api/pos-transferencias/agregarItem/route.js": "await descartarSiElDepositoEmpezo(tx, fila);",
  };
  for (const [ruta, llamada] of Object.entries(casos)) {
    const src = sinComentarios(ruta);
    const i = src.indexOf(llamada);
    assert.ok(i > 0, `${ruta} no descarta lo por aceptar`);
    const tx = src.lastIndexOf("$transaction(", i);
    assert.ok(tx > 0, `${ruta}: el descarte tiene que ir adentro de la transacción`);
    // Ninguna ruta borra lo por aceptar por su cuenta: va por la función.
    assert.doesNotMatch(src, /posTransferenciaPorAceptar\.deleteMany/, `${ruta} borra lo por aceptar por su cuenta`);
  }
});
