#!/usr/bin/env node
// scripts/lib/navegadorSimulado.mjs
//
// UN NAVEGADOR DE MENTIRA PARA PROBAR LA SONDA ENTERA SIN NAVEGADOR.
//
// La sonda lo lanza con `--edge` como lanzaría a Chrome. Escribe en stderr la
// línea que ella espera, atiende por WebSocket los pocos pedidos que hace y
// contesta cada `Page.navigate` con el siguiente error de `NAVEGACIONES` —una
// lista separada por comas; vacío es "cargó"; agotada, también—. No abre
// ninguna página ni sale a la red. Lo usa `sondaNavegador.test.mjs`.

import { WebSocketServer } from "ws";

const puerto = Number(process.argv.find((a) => a.startsWith("--remote-debugging-port=")).split("=")[1]);
const navegaciones = (process.env.NAVEGACIONES || "").split(",");

/** Lo que la hoja sana contesta a las tres preguntas de la sonda. */
function evaluar(expresion) {
  if (expresion.includes("getComputedStyle")) {
    return {
      casos: [
        { nombre: "SunmiButton", kitSolo: 3.5, conUtilidad: 10.5 },
        { nombre: "SunmiInput", kitSolo: 7, conUtilidad: 10.5 },
      ],
      remRaiz: 14,
    };
  }
  if (expresion.includes("posiciones")) {
    return {
      posiciones: { ".sunmi-btn-base": [1], ".sunmi-input": [2], ".py-3": [3], ".px-3": [4] },
      reglasTotales: 4,
      hojasIlegibles: 0,
    };
  }
  return true;
}

function responder({ method, params }) {
  if (method === "Target.createTarget") return { targetId: "t" };
  if (method === "Target.attachToTarget") return { sessionId: "s" };
  if (method === "Runtime.evaluate") return { result: { value: evaluar(params.expression) } };
  if (method === "Page.navigate") {
    const errorText = navegaciones.shift();
    return errorText ? { frameId: "f", errorText } : { frameId: "f" };
  }
  return {};
}

const servidor = new WebSocketServer({ host: "127.0.0.1", port: puerto }, () => {
  process.stderr.write(`\nDevTools listening on ws://127.0.0.1:${servidor.address().port}/devtools/browser/simulado\n`);
});
servidor.on("connection", (ws) => {
  ws.on("message", (dato) => {
    const pedido = JSON.parse(dato);
    ws.send(JSON.stringify({ id: pedido.id, result: responder(pedido) }));
  });
});
