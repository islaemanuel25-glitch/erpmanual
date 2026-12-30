import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { validarIdempotencyKey } from "@/lib/caja/retiroDinero";
import { movimientoDeRespuesta, movimientoYaRegistrado } from "@/lib/clientes/idempotenciaCuentaCorriente";
import { ERROR_FALTA_MEDIO, esMedioDeCobroDeFiado } from "@/lib/clientes/cobroDeFiado";
import { ErrorDeCobro, registrarCobroDeFiado } from "@/lib/clientes/cobroDeFiadoServer";

// El pago ya registrado con esta clave (AUD-23). La decisión de qué es un
// reintento es la misma del ajuste: vive en `idempotenciaCuentaCorriente.js`.
const pagoYaRegistrado = (idempotencia) =>
  movimientoYaRegistrado(prisma, { ...idempotencia, tipo: "PAGO", direccion: "CREDITO", que: "pago" });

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
    // Con qué pagó: sin eso no se sabe si la plata entró a la caja.
    const medio = body.medio;
    if (!esMedioDeCobroDeFiado(medio)) {
      return NextResponse.json({ ok: false, error: ERROR_FALTA_MEDIO }, { status: 400 });
    }
    idempotencia = { clienteId, idempotencyKey: clave.clave, monto, medio };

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

    const movimiento = await registrarCobroDeFiado(prisma, {
      grupoId,
      localId,
      cliente,
      monto,
      medio,
      turnoId: body.turnoId,
      nota,
      usuarioId: session.id,
      idempotencyKey: clave.clave,
    });

    return NextResponse.json({ ok: true, movimiento: movimientoDeRespuesta(movimiento) });
  } catch (error) {
    if (error instanceof ErrorDeCobro) {
      return NextResponse.json({ ok: false, error: error.message }, { status: error.status });
    }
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
