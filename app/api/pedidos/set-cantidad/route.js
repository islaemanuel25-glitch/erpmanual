// app/api/pedidos/set-cantidad/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { sinCancelados } from "@/lib/pedidos/estados";
import { bloquearParDelPedido } from "@/lib/pedidos/bloqueoDelPedido";
import { validarCambio, fijarCantidadEnPedido } from "@/lib/pedidos/cantidadEnPedido";
import { pedidoQueSeArma } from "@/lib/pedidos/pedidoQueSeArma";

export async function POST(req) {
  try {
    // Auth + localId + grupoId (soporta admin con contexto activo)
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto || false },
        { status: scope.status }
      );
    }

    const { localId, grupoId, session } = scope;

    // Permisos
    const permisos = Array.isArray(session.permisos) ? session.permisos : [];
    if (!permisos.includes("*") && !permisos.includes("pedidos.editar")) {
      return NextResponse.json(
        { ok: false, error: "Sin permiso para editar pedidos" },
        { status: 403 }
      );
    }

    // Verificar que no es depósito
    const localUser = await prisma.local.findUnique({
      where: { id: localId },
      select: { es_deposito: true },
    });

    if (localUser?.es_deposito) {
      return NextResponse.json(
        { ok: false, error: "El depósito no usa esta función. Usá POS Transferencias." },
        { status: 403 }
      );
    }

    const body = await req.json();

    // Resolver depósito del grupo
    const grupoDeposito = await prisma.grupoDeposito.findFirst({
      where: { grupoId },
      select: { localId: true },
    });

    if (!grupoDeposito) {
      return NextResponse.json(
        { ok: false, error: "No se encontró un depósito para el grupo" },
        { status: 400 }
      );
    }

    const depositoId = grupoDeposito.localId;

    // El producto, el combo y el bulto: `lib/pedidos/cantidadEnPedido.js`,
    // compartido con `sumar-al-enviado`.
    const validado = await validarCambio(prisma, depositoId, body);
    if (!validado.ok) {
      return NextResponse.json({ ok: false, error: validado.error }, { status: validado.status });
    }
    const { productoLocalId, cantidad, unidad } = validado.cambio;

    // ── TODO LO QUE ESCRIBE, EN UNA TRANSACCIÓN Y DE A UNO POR PAR ──────────
    //
    // Antes buscar el borrador, buscar la línea y crearla iban por separado.
    // Dos toques rápidos al + sobre un producto en 0 viajaban juntos, ninguno
    // encontraba la línea y los dos la creaban: dos líneas del mismo producto
    // (reproducido 8 de 11 contra erpazul_al, pedido #31). Y una cantidad que
    // llegaba justo detrás del envío no encontraba borrador y abría uno nuevo
    // al lado del pedido enviado.
    //
    // Los dos bloqueos —el del par depósito→local y la fila del pedido FOR
    // UPDATE— y por qué son dos están en `lib/pedidos/bloqueoDelPedido.js`. Los
    // toman también las rutas del depósito que empiezan el pedido, así que o la
    // cantidad entra antes de que el depósito lo tome, o se contesta 409.
    //
    // Sin migración a propósito: un índice único fallaría al aplicarse sobre
    // los pedidos que ya tienen líneas repetidas. Esos se arreglan solos acá
    // cuando se toca el producto (ver más abajo).
    const resultado = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, depositoId, localId);

      // ── EL PEDIDO ENVIADO, SI LO HAY, SE SIGUE ARMANDO ──────────────────
      // Qué pedido —el enviado sin empezar, el borrador o uno nuevo— y por qué
      // se pregunta dos veces: `lib/pedidos/pedidoQueSeArma.js`, compartido
      // con `cargar-lista` (la lista del chat).
      const pos = await pedidoQueSeArma(tx, { depositoId, localId, usuarioId: session.id });
      if (pos?.conflicto) return pos;

      // Una línea por producto; 0 lo saca. `lib/pedidos/cantidadEnPedido.js`.
      const item = await fijarCantidadEnPedido(tx, pos.id, { productoLocalId, cantidad, unidad });

      // Contar items en el carrito
      const itemCount = await tx.posTransferenciaDetalle.count({
        where: { posTransferenciaId: pos.id, pos: sinCancelados() },
      });

      return { pos, item, itemCount };
    });

    if (resultado.conflicto) {
      return NextResponse.json(
        { ok: false, error: "El depósito ya está preparando tu pedido. Ya no se puede cambiar." },
        { status: 409 }
      );
    }

    const { pos, item, itemCount } = resultado;

    return NextResponse.json({
      ok: true,
      posId: pos.id,
      item: item
        ? {
            detalleId: item.id,
            productoLocalId: item.productoId,
            sugerido: Number(item.sugerido || 0),
            preparado: Number(item.preparado || 0),
            unidadSugerida: item.unidadSugerida,
          }
        : null,
      itemCount,
      cantidad,
    });
  } catch (err) {
    console.error("Error pedidos/set-cantidad:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
