// lib/caja/origenDelMovimiento.js
//
// POR DÓNDE ENTRÓ UN MOVIMIENTO DE CAJA, decidido en un solo lugar (2026-12-07).
//
// Se guarda en el movimiento al crearlo (`CajaMovimiento.origen`). Antes se
// deducía de la Bitácora, que solo anota pagos y gastos: un ingreso, un retiro
// manual o el ingreso que compensa una anulación salían "sin dato" aunque los
// hubiera hecho el chat.
//
// La regla:
//
//   · MCP si corre desde el chat. Lo sabe el contexto de auditoría: el servidor
//     MCP corre cada ruta con `origen: "MCP"` (`conAuditoriaPropia`), que es lo
//     mismo que lee la Bitácora. Gana siempre: una ruta del POS llamada por el
//     chat es del chat.
//   · Si no, POS o PANTALLA, que lo declara la ruta: las del POS crean con
//     `CANAL.POS`; las de Finanzas con PANTALLA, que es el valor por defecto.
//     "Pagar" del POS llega a los pagos de Finanzas por adentro, así que no
//     declara en cada llamada: marca el pedido con `marcarCanalPos()`.
//   · Sin contexto de auditoría —un script, una semilla— no se sabe: null.
//
// Módulo puro salvo el contexto: sin Prisma.

import { getAuditoriaCtx, seedAuditoria } from "@/lib/auditoria/contexto";

/** Los valores de `CajaMovimiento.origen` (enum `OrigenMovimientoCaja`). */
export const ORIGEN_MOVIMIENTO_CAJA = Object.freeze({ PANTALLA: "PANTALLA", POS: "POS", MCP: "MCP" });

/** Por dónde puede entrar un pedido que no es del chat. */
export const CANAL = Object.freeze({ PANTALLA: ORIGEN_MOVIMIENTO_CAJA.PANTALLA, POS: ORIGEN_MOVIMIENTO_CAJA.POS });

/**
 * El origen del movimiento que se está por crear.
 * @param {string} canalPorDefecto `CANAL.POS` o `CANAL.PANTALLA` (por defecto)
 * @param {object} [ctx] el contexto de auditoría; por defecto, el del pedido
 */
export function origenDelMovimiento(canalPorDefecto = CANAL.PANTALLA, ctx = getAuditoriaCtx()) {
  if (!ctx) return null;
  if (ctx.origen === ORIGEN_MOVIMIENTO_CAJA.MCP) return ORIGEN_MOVIMIENTO_CAJA.MCP;
  return ctx.canal ?? canalPorDefecto;
}

/** Marca el pedido como del POS, para lo que crea por adentro de otro módulo. */
export function marcarCanalPos() {
  seedAuditoria({ canal: CANAL.POS });
}
