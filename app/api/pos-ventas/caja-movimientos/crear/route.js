import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { esMotivoReservado, validarIdempotencyKey, veredictoDeReintento, REINTENTO } from "@/lib/caja/retiroDinero";
import { identidadParaOperar } from "@/lib/caja/identidadCajaServer";
import { bloquearTurno } from "@/lib/caja/cierreRelevoServer";
import { LIMITES_TRANSACCION_DEL_LOCAL } from "@/lib/pos-ventas/candadoDelLocal";
// Por qué un turno no admite un movimiento: la misma regla que "Pagar".
import { SELECT_TURNO, rechazoDelTurno } from "@/lib/caja/turnoParaMover";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { CANAL, origenDelMovimiento } from "@/lib/caja/origenDelMovimiento";

/** El movimiento como lo contesta la ruta, nuevo o ya registrado. */
function itemDeRespuesta(m) {
  return {
    id: m.id,
    tipo: m.tipo,
    monto: Number(m.monto),
    motivo: m.motivo,
    createdAt: m.createdAt,
  };
}

/**
 * El movimiento ya registrado con esta clave en este turno, como respuesta, o
 * null si no hay. La decisión de qué es un reintento es la misma del pago de
 * cuenta corriente (`veredictoDeReintento`): la misma clave con otro tipo u
 * otro monto es otro movimiento con la clave repetida, y contesta 409 sin
 * escribir.
 */
async function movimientoYaRegistrado(db, { turnoId, idempotencyKey, tipo, monto, usuarioId }) {
  const previo = await db.cajaMovimiento.findUnique({
    where: { turnoId_idempotencyKey: { turnoId, idempotencyKey } },
  });
  const veredicto = veredictoDeReintento(previo, { tipo, monto, usuarioId });
  if (veredicto === REINTENTO.NUEVO) return null;
  if (veredicto === REINTENTO.CONFLICTO) {
    return NextResponse.json(
      { ok: false, error: "Ese movimiento de caja ya se registró con otros datos. Cerrá y volvé a abrir el cambio de caja.", code: "idempotency_conflicto" },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true, yaRegistrado: true, item: itemDeRespuesta(previo) });
}

export async function POST(req) {
  try {
    const perm = requirePerm(req, "pos.usar");
    if (!perm.ok)
      return NextResponse.json(
        { ok: false, error: perm.error },
        { status: perm.status }
      );

    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error },
        { status: scope.status }
      );
    }

    const { localId, session } = scope;

    // Quién mueve: el operador del PIN validado en este local, siempre. El
    // movimiento no guarda operador —se deriva de su turno—, así
    // que lo único que hay que garantizar es que el turno sea el de quien mueve.
    const id = await identidadParaOperar(req, session, { localId });
    if (!id.ok) {
      return NextResponse.json(
        { ok: false, error: id.error, needsOperador: true },
        { status: id.status }
      );
    }

    const body = await req.json();
    const { turnoId, tipo, monto, motivo } = body;

    if (!turnoId) {
      return NextResponse.json(
        { ok: false, error: "turnoId requerido" },
        { status: 400 }
      );
    }

    if (!tipo || !["INGRESO", "RETIRO"].includes(tipo)) {
      return NextResponse.json(
        { ok: false, error: "tipo debe ser INGRESO o RETIRO" },
        { status: 400 }
      );
    }

    if (!motivo || !motivo.trim()) {
      return NextResponse.json(
        { ok: false, error: "motivo es obligatorio" },
        { status: 400 }
      );
    }

    // El motivo del retiro automático está RESERVADO. Un egreso manual que lo
    // imite haría que el historial muestre dos "retiros de recaudación" cuando
    // solo uno tiene registro de conteo detrás — y descontaría dos veces la
    // misma plata. La recaudación se retira desde "Retirar recaudación", que
    // crea su movimiento solo.
    if (esMotivoReservado(motivo)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Ese motivo está reservado. Para sacar la recaudación usá "Retirar recaudación", que descuenta y deja el registro del conteo.',
          motivoReservado: true,
        },
        { status: 400 }
      );
    }

    const montoNum = Number(monto);
    if (!montoNum || montoNum <= 0) {
      return NextResponse.json(
        { ok: false, error: "monto debe ser mayor a 0" },
        { status: 400 }
      );
    }

    // ── IDEMPOTENCIA (AUD-24) ─────────────────────────────────────────────
    // El modal manda una clave por intento y la reusa si reintenta después de
    // un "Error de conexión". Sin clave, una respuesta perdida y el segundo
    // toque movían la caja dos veces: el esperado bajaba (o subía) de más y el
    // cierre mostraba un sobrante o faltante falso. Es obligatoria, como en el
    // retiro, el pago a proveedor y el pago de cuenta corriente.
    const clave = validarIdempotencyKey(body.idempotencyKey, { de: "del movimiento de caja" });
    if (!clave.valido) {
      return NextResponse.json(
        { ok: false, error: clave.error, code: "idempotency_requerida" },
        { status: 400 }
      );
    }
    // `usuarioId` entra en la comparación: la clave solo devuelve lo registrado
    // a quien lo registró. Otra sesión con la misma clave es un conflicto.
    const idempotencia = { turnoId, idempotencyKey: clave.clave, tipo, monto: montoNum, usuarioId: session.id };

    // Validar turno: existe, mismo local, es la caja de quien mueve, abierto.
    //
    // Antes se validaba solo el local: cualquier sesión del local con `pos.usar`
    // podía cargar un Caja +/− en el turno de otro mandando su id. Ahora un
    // cajero común solo alcanza su caja; Admin y el Dueño en su local, la de
    // cualquiera —es la intervención que ya tenían—, con su `usuarioId` en el
    // movimiento.
    //
    // Esta lectura es solo la respuesta rápida: no toma nada y no decide. La
    // que decide es la de adentro de la transacción, con el turno tomado.
    const turno = await prisma.turno.findUnique({ where: { id: turnoId }, select: SELECT_TURNO });
    const rechazo = rechazoDelTurno(turno, localId, id.identidad);
    if (rechazo) {
      // Un reintento puede llegar después de que la caja se cortó: lo que ya
      // quedó registrado con esta clave se devuelve, no se rechaza como nuevo.
      const yaRegistrado = turno ? await movimientoYaRegistrado(prisma, idempotencia) : null;
      if (yaRegistrado) return yaRegistrado;
      return NextResponse.json(rechazo.cuerpo, { status: rechazo.status });
    }

    // LA VALIDACIÓN Y LA ESCRITURA SON UNA SOLA FRONTERA.
    //
    // Antes el turno se validaba arriba y el movimiento se insertaba aparte, sin
    // transacción. Un corte (`cierres/iniciar`) o un cierre (`turnos/cerrar`) que
    // confirmaba en el medio dejaba el movimiento adentro de un turno ya cortado
    // o cerrado y FUERA de su efectivo esperado. Forzado contra PostgreSQL.
    //
    // Ahora es el patrón de `salidaDelPago`: el turno se toma con `bloquearTurno`
    // —el mismo FOR UPDATE del corte, el retiro y los pagos en efectivo—, se
    // vuelve a leer y recién entonces se escribe. Si el movimiento tiene el
    // turno, el corte espera y lo cuenta; si el corte lo tiene, el movimiento
    // espera, lo encuentra cortado o cerrado y se rechaza con la misma respuesta
    // de siempre. Orden: Turno, después CajaMovimiento; no toma el candado del
    // local ni filas de venta o de stock, así que no hay ciclo con `crear`.
    //
    // Los límites son los de `crear` y no `OPCIONES_TX`: puede esperar a un
    // cierre que a su vez está esperando a una venta.
    const resultado = await prisma.$transaction(async (tx) => {
      await bloquearTurno(tx, turnoId);
      // Con el turno tomado, dos envíos del mismo intento quedan en fila: el
      // segundo encuentra el movimiento del primero y lo devuelve, sin mover la
      // caja otra vez ni dejar otro renglón en la Bitácora. Va antes del
      // rechazo: si el corte llegó entre los dos envíos, el primero ya contó.
      const yaRegistrado = await movimientoYaRegistrado(tx, idempotencia);
      if (yaRegistrado) return { respuesta: yaRegistrado };

      const vigente = await tx.turno.findUnique({ where: { id: turnoId }, select: SELECT_TURNO });
      const rechazoVigente = rechazoDelTurno(vigente, localId, id.identidad);
      if (rechazoVigente) return { rechazo: rechazoVigente };

      const creado = await tx.cajaMovimiento.create({
        data: {
          turnoId,
          usuarioId: session.id,
          tipo,
          monto: montoNum,
          motivo: motivo || null,
          origen: origenDelMovimiento(CANAL.POS),
          idempotencyKey: idempotencia.idempotencyKey,
        },
      });
      // La Bitácora, en la misma transacción (2026-12-05): el Caja +/− a mano,
      // con su importe, la caja y el turno donde pegó y el motivo. El id del
      // movimiento es lo que hace falta para encontrarlo y deshacerlo.
      await registrarEnBitacora(tx, {
        accion: tipo === "INGRESO" ? "caja.ingreso_manual" : "caja.retiro_manual",
        entidad: "Caja",
        entidadId: turnoId,
        entidadNombre: `Caja #${turnoId}`,
        localId,
        grupoId: scope.grupoId ?? null,
        cambios: [
          {
            entidad: "Movimiento de caja",
            nombre: `Movimiento #${creado.id}`,
            id: String(creado.id),
            campos: [
              { label: "Tipo", antes: null, despues: tipo === "INGRESO" ? "Ingreso (Caja +)" : "Retiro (Caja −)" },
              { label: "Importe", antes: null, despues: String(montoNum) },
              { label: "Turno", antes: null, despues: `Caja #${turnoId}` },
              { label: "Motivo", antes: null, despues: motivo.trim() },
            ],
          },
        ],
      });
      return { movimiento: creado };
    }, LIMITES_TRANSACCION_DEL_LOCAL);

    if (resultado.respuesta) return resultado.respuesta;
    if (resultado.rechazo) {
      return NextResponse.json(resultado.rechazo.cuerpo, { status: resultado.rechazo.status });
    }

    return NextResponse.json({ ok: true, item: itemDeRespuesta(resultado.movimiento) });
  } catch (error) {
    // Sin rama de P2002, a propósito: dos envíos de la misma clave van al mismo
    // turno y `bloquearTurno` los pone en fila, así que el segundo siempre
    // encuentra al primero. El índice único (turnoId, idempotencyKey) queda de
    // red: si algún día se saca la búsqueda, el duplicado es un 500, no plata.
    console.error("Error crear movimiento caja:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
