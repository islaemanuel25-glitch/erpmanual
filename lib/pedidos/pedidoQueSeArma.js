// lib/pedidos/pedidoQueSeArma.js
//
// EN QUÉ PEDIDO ESCRIBE EL LOCAL: EL ENVIADO SIN EMPEZAR, EL BORRADOR, O UNO
// NUEVO.
//
// Sacado tal cual de `app/api/pedidos/set-cantidad/route.js` el 2026-12-04,
// cuando apareció la segunda ruta que carga productos en el pedido del local:
// `app/api/pedidos/cargar-lista/route.js`, la de la lista dictada en el chat
// (herramienta MCP `armar_pedido_deposito`). Las dos eligen el pedido con esta
// función, así que la regla —y las dos carreras que la obligaron a ser como
// es— es UNA (CLAUDE.md, regla 1).
//
// Va adentro de la transacción de la ruta, DESPUÉS de `bloquearParDelPedido`.

import { sinCancelados } from "@/lib/pedidos/estados";
import { bloquearFilaDelPedido, depositoEmpezo } from "@/lib/pedidos/bloqueoDelPedido";

/** Los estados de un pedido que el local todavía no envió. */
const EN_ARMADO = ["Borrador", "Preparando"];

/**
 * De estos pedidos, los que el local todavía puede tocar: los que se están
 * armando y el enviado que el depósito no empezó. La huella de un renglón del
 * chat vale mientras el pedido donde entró sea uno de éstos (2026-12-30): un
 * renglón igual, con aquel pedido ya preparado, es uno nuevo.
 *
 * Va DESPUÉS de `bloquearParDelPedido`, como `pedidoQueSeArma`.
 *
 * @returns {Promise<Set<number>>}
 */
export async function losQueTodaviaSeArman(tx, ids) {
  const pedidos = await tx.posTransferencia.findMany({
    where: sinCancelados({ id: { in: [...new Set(ids)] }, estado: { in: [...EN_ARMADO, "Solicitado"] } }),
    select: { id: true, estado: true },
  });
  const abiertos = new Set();
  for (const p of pedidos) if (EN_ARMADO.includes(p.estado) || !(await depositoEmpezo(tx, p))) abiertos.add(p.id);
  return abiertos;
}

/**
 * El pedido donde se escribe.
 *
 * Regla de Emanuel (reemplaza la de 9e2f438, que lo trababa): mientras el
 * pedido enviado espera al depósito, el local le suma productos y le cambia
 * cantidades, sin cancelarlo y sin abrir otro. Hasta que el depósito lo EMPIEZA
 * (`depositoEmpezo`): desde ahí, `{ conflicto: true }` y la ruta contesta 409.
 *
 * El criterio de "Solicitado sin cancelar" es el mismo de `solicitar`:
 * `sinCancelados` sobre el par.
 *
 * Se pregunta DOS veces, antes y después de buscar el borrador. Cuando se
 * escribió, `solicitar` no tomaba el bloqueo del par, y si confirmaba entre las
 * dos lecturas el borrador ya no aparecía como borrador y el enviado no aparecía
 * todavía. Con una sola pregunta se abría un borrador nuevo al lado del enviado
 * (13 de 20 vueltas de la carrera 8b contra erpazul_al). Desde AUD-58
 * `solicitar` toma el bloqueo del par, así que esa carrera ya no ocurre por ahí;
 * la segunda pregunta queda porque cuesta una consulta y cubre a cualquier
 * escritor futuro que se olvide del bloqueo.
 *
 * @returns {Promise<{ conflicto: true } | { id: number, estado: string }>} sin
 *   pedido, crea el borrador.
 */
export async function pedidoQueSeArma(tx, { depositoId, localId, usuarioId }) {
  const tomarEnviado = async () => {
    const enviado = await tx.posTransferencia.findFirst({
      where: sinCancelados({ estado: "Solicitado", origenId: depositoId, destinoId: localId }),
      orderBy: { solicitadoAt: "desc" },
      select: { id: true },
    });
    if (!enviado) return null;
    const fila = await bloquearFilaDelPedido(tx, enviado.id);
    if (await depositoEmpezo(tx, fila)) return { conflicto: true };
    return { id: fila.id, estado: fila.estado };
  };
  let pos = await tomarEnviado();
  if (pos?.conflicto) return pos;

  if (!pos) {
    pos = await tx.posTransferencia.findFirst({
      where: sinCancelados({
        origenId: depositoId,
        destinoId: localId,
        estado: { in: EN_ARMADO },
      }),
      orderBy: { createdAt: "desc" },
    });
    if (pos) {
      // La fila, bloqueada y releída: si ya es el pedido enviado, que
      // todavía nadie empezó, se escribe ahí.
      const fila = await bloquearFilaDelPedido(tx, pos.id);
      if (!fila) pos = null;
      else if (fila.estado === "Solicitado") {
        if (await depositoEmpezo(tx, fila)) return { conflicto: true };
        pos = { id: fila.id, estado: fila.estado };
      } else if (!EN_ARMADO.includes(fila.estado)) pos = null;
    }
  }

  if (!pos) {
    pos = await tomarEnviado();
    if (pos?.conflicto) return pos;
  }

  if (!pos) {
    pos = await tx.posTransferencia.create({
      data: {
        origenId: depositoId,
        destinoId: localId,
        usuarioId,
        estado: "Borrador",
      },
    });
  }

  return pos;
}
