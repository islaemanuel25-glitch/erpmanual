import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { validarIdempotencyKey } from "@/lib/caja/retiroDinero";
import { movimientoDeRespuesta, movimientoYaRegistrado } from "@/lib/clientes/idempotenciaCuentaCorriente";

// El ajuste ya registrado con esta clave: la misma decisión que el pago (AUD-23).
const ajusteYaRegistrado = (idempotencia) =>
  movimientoYaRegistrado(prisma, { ...idempotencia, tipo: "AJUSTE", que: "ajuste" });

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

    const perm = checkPerm(scope.session, "clientes.cc.ajustar");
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
    const direccion = body.direccion;
    const nota = body.nota || null;

    if (!Number.isFinite(monto) || monto <= 0) {
      return NextResponse.json(
        { ok: false, error: "El monto debe ser mayor a 0" },
        { status: 400 }
      );
    }

    if (!["DEBITO", "CREDITO"].includes(direccion)) {
      return NextResponse.json(
        { ok: false, error: "Dirección inválida (DEBITO o CREDITO)" },
        { status: 400 }
      );
    }

    // ── IDEMPOTENCIA (AUD-23, ajustes) ────────────────────────────────────
    // El mismo agujero que tenía el pago: una respuesta perdida y el segundo
    // toque ajustaban la deuda dos veces. La pantalla manda una clave por
    // formulario abierto y la reusa en el reintento; acá es obligatoria.
    const clave = validarIdempotencyKey(body.idempotencyKey, { de: "del ajuste" });
    if (!clave.valido) {
      return NextResponse.json(
        { ok: false, error: clave.error, code: "idempotency_requerida" },
        { status: 400 }
      );
    }
    idempotencia = { clienteId, idempotencyKey: clave.clave, direccion, monto };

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

    // El reintento de un ajuste ya registrado devuelve ése, sin escribir nada.
    const previo = await ajusteYaRegistrado(idempotencia);
    if (previo) return previo;

    const movimiento = await prisma.movimientoCuenta.create({
      data: {
        grupoId,
        localId,
        clienteId,
        tipo: "AJUSTE",
        direccion,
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
      const previo = await ajusteYaRegistrado(idempotencia).catch(() => null);
      if (previo) return previo;
      return NextResponse.json(
        { ok: false, error: "Conflicto de idempotencia." },
        { status: 409 }
      );
    }
    console.error("Error registrando ajuste:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
