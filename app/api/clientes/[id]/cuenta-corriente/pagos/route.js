import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { validarIdempotencyKey } from "@/lib/caja/retiroDinero";

function movimientoDeRespuesta(m) {
  return {
    id: m.id,
    tipo: m.tipo,
    direccion: m.direccion,
    monto: Number(m.monto),
    nota: m.nota,
    createdAt: m.createdAt.toISOString(),
  };
}

/**
 * El pago ya registrado con esta clave, como respuesta, o null si no hay.
 * Si la clave ya se usó con OTRO monto no es un reintento sino otro pago con
 * una clave repetida: 409, sin escribir, para que la pantalla recargue la
 * cuenta en vez de acreditar dos veces.
 */
async function pagoYaRegistrado({ clienteId, idempotencyKey, monto }) {
  const previo = await prisma.movimientoCuenta.findUnique({
    where: { clienteId_idempotencyKey: { clienteId, idempotencyKey } },
  });
  if (!previo) return null;
  // La columna guarda centavos (Decimal(12, 2)): se compara en centavos.
  if (previo.tipo !== "PAGO" || Math.round(Number(previo.monto) * 100) !== Math.round(monto * 100)) {
    return NextResponse.json(
      { ok: false, error: "Ese pago ya se registró con otros datos. Recargá la cuenta corriente.", code: "idempotency_conflicto" },
      { status: 409 }
    );
  }
  return NextResponse.json({ ok: true, yaRegistrado: true, movimiento: movimientoDeRespuesta(previo) });
}

export async function POST(req, context) {
  let idempotencia = null;
  try {
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error },
        { status: scope.status }
      );
    }

    const perm = checkPerm(scope.session, "clientes.cc.pagar");
    if (!perm.ok) {
      return NextResponse.json(
        { ok: false, error: perm.error },
        { status: perm.status }
      );
    }

    const { grupoId, localId, session } = scope;
    const { id } = await context.params;
    const clienteId = Number(id);

    if (!clienteId || Number.isNaN(clienteId)) {
      return NextResponse.json(
        { ok: false, error: "ID de cliente inválido" },
        { status: 400 }
      );
    }

    const body = await req.json();
    const monto = Number(body.monto);
    const nota = body.nota || null;

    if (!Number.isFinite(monto) || monto <= 0) {
      return NextResponse.json(
        { ok: false, error: "El monto debe ser mayor a 0" },
        { status: 400 }
      );
    }

    // ── IDEMPOTENCIA (AUD-23) ─────────────────────────────────────────────
    // La pantalla manda una clave por intento de pago y la reusa si reintenta
    // después de un "Error de conexión". Sin clave, una respuesta perdida y el
    // segundo toque acreditaban el pago dos veces. Es obligatoria, como en el
    // pago a proveedor y el retiro (misma regla, `validarIdempotencyKey`).
    const clave = validarIdempotencyKey(body.idempotencyKey, { de: "del pago" });
    if (!clave.valido) {
      return NextResponse.json(
        { ok: false, error: clave.error, code: "idempotency_requerida" },
        { status: 400 }
      );
    }
    idempotencia = { clienteId, idempotencyKey: clave.clave, monto };

    // Verificar que el cliente pertenece al scope
    const cliente = await prisma.cliente.findFirst({
      where: { id: clienteId, grupoId, localId },
    });

    if (!cliente) {
      return NextResponse.json(
        { ok: false, error: "Cliente no encontrado" },
        { status: 404 }
      );
    }

    // El reintento de un pago ya registrado devuelve ése, sin escribir nada.
    const previo = await pagoYaRegistrado(idempotencia);
    if (previo) return previo;

    const movimiento = await prisma.movimientoCuenta.create({
      data: {
        grupoId,
        localId,
        clienteId,
        tipo: "PAGO",
        direccion: "CREDITO",
        monto,
        nota,
        userId: session?.id || null,
        idempotencyKey: clave.clave,
      },
    });

    return NextResponse.json({ ok: true, movimiento: movimientoDeRespuesta(movimiento) });
  } catch (error) {
    // Dos envíos simultáneos con la misma clave: el índice único
    // (clienteId, idempotencyKey) deja entrar uno; el otro devuelve ése.
    if (error?.code === "P2002" && idempotencia) {
      const previo = await pagoYaRegistrado(idempotencia).catch(() => null);
      if (previo) return previo;
      return NextResponse.json(
        { ok: false, error: "Conflicto de idempotencia." },
        { status: 409 }
      );
    }
    console.error("Error registrando pago:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
