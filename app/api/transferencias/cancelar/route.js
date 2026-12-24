// app/api/transferencias/cancelar/route.js
//
// CANCELAR UNA TRANSFERENCIA, con su venta si la tiene. Una transacción: o pasa
// todo o no pasa nada.
//
// ── QUÉ CAMBIÓ EL 2026-08-20, Y POR QUÉ ─────────────────────────────────────
//
// Antes esta ruta solo dejaba cancelar al ORIGEN y rechazaba de plano cualquier
// transferencia nacida de una venta. Las dos cosas eran problemas distintos:
//
// · El destino veía el botón en la pantalla y recibía un 403 acá. El local que
//   RECIBE el remito es justamente quien descubre que no le corresponde.
//
// · Una transferencia de venta no se podía cancelar por ningún lado. El bloqueo
//   era correcto para lo que la ruta hacía —devolver `cantidad` al origen habría
//   inventado mercadería que la venta sigue cobrando— pero tapaba el síntoma en
//   vez de revertir las dos cosas juntas.
//
// ── Y EL 2026-12-07 (tanda 8 del relevamiento) ──────────────────────────────
//
// Lo que esta ruta escribe se mudó a `cancelarRemito`
// (`lib/transferencias/cancelarRemito.js`), que corre también la recepción
// confirmada con todo en 0: un remito que no llegó termina igual por los dos
// caminos. Acá quedan la vista previa, el permiso, el alcance y el motivo. Y
// desde entonces se cancela también un remito en "Recibiendo" si lo que el
// destino guardó es todo 0, y el producto que no está en el origen se crea y
// vuelve —la vista previa lo dice renglón por renglón— en vez de saltearse.
//
// ── ERP AZUL NO BORRA LA HISTORIA ───────────────────────────────────────────
//
// Nada se elimina. La transferencia conserva su fila y sus líneas con las
// cantidades originales; queda en "Cancelada" con autor, fecha y motivo. La venta
// conserva su ticket y queda anulada, también con su rastro. Lo único que cambia
// es que dejan de contar como movimiento operativo.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requirePerm } from "@/lib/authorize";
import { getContextoActivo } from "@/lib/contexto";
// Qué renglón vuelve al origen, cuál se crea y cuál se saltea: una sola regla,
// que también lee la previsualización del MCP.
import { renglonesDeLaCancelacion, productosEnElOrigen, avisosDeLosRenglones } from "@/lib/transferencias/renglonesDeLaCancelacion";
import {
  puedeCancelarTransferencia,
  resumenDeLaCancelacion,
  CODIGOS_CANCELAR,
  ESTADOS_CANCELABLES,
} from "@/lib/transferencias/cancelarTransferencia";
import { OPCIONES_TX_RECEPCION } from "@/lib/transferencias/recepcionServidor";
import { cancelarRemito, SELECT_TRANSFERENCIA_A_CANCELAR, MENSAJE_YA_PROCESADA } from "@/lib/transferencias/cancelarRemito";

const j = (body, status = 200) => NextResponse.json(body, { status });

/**
 * El local desde el que se opera, con la regla de todas las rutas
 * (`getContextoActivo`): el de la sesión; solo un administrador sin local fijo
 * lo toma del contexto activo. Antes leía la cookie primero y para cualquiera,
 * así que un no administrador cancelaba remitos de otro local escribiéndola.
 */
function localDeLaSesion(req, session) {
  const c = getContextoActivo(req, session);
  return c.localId ? Number(c.localId) : null;
}

// ── ACÁ HABÍA UN `turnoAbiertoDe`. SE RETIRÓ EL 2026-08-20 ─────────────────
//
// Buscaba una caja abierta en el local vendedor y bloqueaba la cancelación si no
// había. Era una exigencia heredada del flujo de anular una venta común, donde
// la diferencia de efectivo tiene que caer en alguna caja.
//
// Una venta con remito nunca contó para el arqueo, así que revertirla no genera
// ninguna diferencia: `impactoEnArqueo` da `deltaEsperado: 0`. Pedir una caja
// abierta significaba que el depósito tuviera que abrir la suya para que el
// local destino pudiera deshacer un remito que le llegó por error.
//
// `turnoIdCorreccion` queda en null en este flujo: lo decide el motor, porque la
// venta tiene remito. Poner ahí un turno diría que la diferencia impactó en esa
// caja, y no impactó nada.

// ── GET: el PREVIEW ─────────────────────────────────────────────────────────
//
// La pantalla pregunta antes de mostrar el botón: si se puede y qué va a pasar.
// Cancelar un remito manual y cancelar uno que vino de una venta cobrada hacen
// cosas muy distintas, y desde el botón se ven iguales.
export async function GET(req) {
  try {
    const auth = requirePerm(req, "transferencias.cancelar");
    if (!auth.ok) return j({ ok: false, error: auth.error }, auth.status);

    const { searchParams } = new URL(req.url);
    const id = Number(searchParams.get("id") || 0);
    if (!id) return j({ ok: false, error: "id requerido" }, 400);

    const t = await prisma.transferencia.findUnique({
      where: { id },
      select: SELECT_TRANSFERENCIA_A_CANCELAR,
    });
    if (!t) return j({ ok: false, error: "Transferencia no encontrada" }, 404);

    const localId = localDeLaSesion(req, auth.session);

    // Se evalúa con un motivo válido de mentira: el preview contesta si el
    // remito es cancelable, no si el operador ya escribió el motivo.
    const veredicto = puedeCancelarTransferencia({
      transferencia: t,
      localId,
      esAdmin: !!auth.session.esAdmin,
      motivo: "preview de cancelacion",
    });

    // Los renglones, con la MISMA regla que va a escribir: el producto que no
    // está en el origen se lista como "se crea", y lo que no vuelve, como tal.
    const renglones = renglonesDeLaCancelacion(t, await productosEnElOrigen(prisma, t));

    return j({
      ok: true,
      cancelable: veredicto.puede,
      codigo: veredicto.codigo,
      motivoBloqueo: veredicto.puede ? null : veredicto.error,
      revierteVenta: veredicto.puede ? veredicto.revierteVenta : t.venta != null,
      venta: t.venta ? { id: t.venta.id, numero: t.venta.numero, total: t.venta.total } : null,
      renglonesQueSeCrean: renglones
        .filter((r) => r.creaEnElOrigen)
        .map((r) => ({ detalleId: r.detalleId, producto: r.nombre, unidades: r.unidades, crea: r.creaEnElOrigen })),
      ...resumenDeLaCancelacion(t, avisosDeLosRenglones(renglones)),
    });
  } catch (err) {
    console.error("Error en preview de cancelación:", err);
    return j({ ok: false, error: `No se pudo evaluar la cancelación: ${err.message}` }, 500);
  }
}

// ── POST: cancelar ──────────────────────────────────────────────────────────

export async function POST(req) {
  try {
    const auth = requirePerm(req, "transferencias.cancelar");
    if (!auth.ok) return j({ ok: false, error: auth.error }, auth.status);

    const body = await req.json().catch(() => ({}));
    const transferenciaId = Number(body?.transferenciaId || 0);
    const motivo = typeof body?.motivo === "string" ? body.motivo.trim() : "";
    if (!transferenciaId) return j({ ok: false, error: "transferenciaId requerido" }, 400);

    const t = await prisma.transferencia.findUnique({
      where: { id: transferenciaId },
      select: SELECT_TRANSFERENCIA_A_CANCELAR,
    });
    if (!t) return j({ ok: false, error: "Transferencia no encontrada" }, 404);

    const localId = localDeLaSesion(req, auth.session);

    const veredicto = puedeCancelarTransferencia({
      transferencia: t,
      localId,
      esAdmin: !!auth.session.esAdmin,
      motivo,
    });
    if (!veredicto.puede) {
      const status =
        veredicto.codigo === CODIGOS_CANCELAR.NO_ENCONTRADA
          ? 404
          : veredicto.codigo === CODIGOS_CANCELAR.FUERA_DE_ALCANCE
          ? 403
          : veredicto.codigo === CODIGOS_CANCELAR.MOTIVO_AUSENTE
          ? 400
          : 409;
      return j({ ok: false, error: veredicto.error, code: veredicto.codigo }, status);
    }

    // Todo lo que se escribe, en `cancelarRemito`: la barrera desde Enviada o
    // Recibiendo (con todo en 0, que vuelve a mirar adentro del lock), el stock
    // al origen, la venta anulada, el remito Cancelado y el pedido del local.
    // La versión de la venta es la que se evaluó acá: si otro la corrigió
    // mientras tanto, no se anula a ciegas.
    const resultado = await prisma.$transaction(
      (tx) =>
        cancelarRemito(tx, {
          transferenciaId: t.id,
          desde: ESTADOS_CANCELABLES,
          usuarioId: auth.session.id ?? null,
          motivo,
          versionVenta: t.venta?.version,
        }),
      OPCIONES_TX_RECEPCION
    );

    return j({ ok: true, ...resultado });
  } catch (err) {
    if (err.name === "ErrorCancelacion") {
      return j({ ok: false, error: err.code === "YA_PROCESADA" ? MENSAJE_YA_PROCESADA : err.message, code: err.code }, err.status || 409);
    }
    if (err.message === "VERSION_DESACTUALIZADA") {
      return j(
        {
          ok: false,
          error: "La venta vinculada fue modificada por otra persona mientras tanto. Volvé a cargar la pantalla.",
          code: "VERSION_DESACTUALIZADA",
        },
        409
      );
    }
    console.error("ERROR cancelando transferencia:", err);
    return j(
      { ok: false, error: `No se pudo cancelar la transferencia: ${err.message}`, code: "CANCELAR_FALLO" },
      500
    );
  }
}
