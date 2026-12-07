import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { pedidoEnAlcance } from "@/lib/compras/scope";
import { sePuedeAnular, frenoPorPagos } from "@/lib/compras-proveedor/anularPedido";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { anularCuentaDelPedido } from "@/lib/compras-proveedor/anularCuentaDelPedido";

export async function POST(req, { params }) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) {
      return NextResponse.json(
        { ok: false, error: ctx.error },
        { status: ctx.status }
      );
    }

    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.crear");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { id } = await params;
    const pedidoId = Number(id);

    if (!pedidoId) {
      return NextResponse.json(
        { ok: false, error: "id requerido" },
        { status: 400 }
      );
    }

    const pedido = await prisma.pedidoProveedor.findUnique({
      where: { id: pedidoId },
    });

    if (!pedido || pedido.grupoId !== grupoId) {
      return NextResponse.json(
        { ok: false, error: "Pedido no encontrado" },
        { status: 404 }
      );
    }
    // Escritura sobre pedido de otra ubicación del mismo grupo → 403.
    if (!pedidoEnAlcance(pedido, { grupoId, localId })) {
      return NextResponse.json(
        { ok: false, error: "Pedido fuera de tu alcance" },
        { status: 403 }
      );
    }

    if (!sePuedeAnular(pedido.estado)) {
      return NextResponse.json(
        { ok: false, error: `No se puede anular un pedido en estado ${pedido.estado}` },
        { status: 400 }
      );
    }

    // ── LAS FACTURAS DEL PEDIDO SE ANULAN CON ÉL ─────────────────────────
    //
    // Desde 2026-10-22 se anula también desde la recepción, donde un pedido
    // puede tener facturas subidas. Quedarían vivas colgando de un pedido
    // anulado, y su archivo y su CAE chocarían como repetidos contra la misma
    // factura subida en otro pedido (`subir`, `facturaRepetida`), que ya no
    // miran las anuladas. En la misma transacción: un pedido anulado con sus
    // facturas vivas sería un estado a medias.
    //
    // ── Y CON PAGOS NO SE ANULA ──────────────────────────────────────────
    //
    // La pregunta va adentro, con el pedido bloqueado como lo bloquea
    // `recibir/[id]`, y el estado se vuelve a leer ahí: lo de arriba se leyó sin
    // candado. Ver `frenoPorPagos`.
    const resultado = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedidoId} FOR UPDATE`;
      const vigente = await tx.pedidoProveedor.findUnique({
        where: { id: pedidoId },
        // Solo los pagos VIGENTES frenan: con todos anulados (tanda 9), la
        // compra se puede anular.
        select: { estado: true, cuentaPorPagar: { select: { _count: { select: { pagos: { where: { anuladoEn: null } } } } } } },
      });
      if (!sePuedeAnular(vigente?.estado)) {
        return { rechazo: `No se puede anular un pedido en estado ${vigente?.estado}`, status: 400 };
      }
      const freno = frenoPorPagos(vigente.cuentaPorPagar?._count?.pagos ?? 0);
      if (freno) return { rechazo: freno, status: 409 };

      const ahora = new Date();
      const p = await tx.pedidoProveedor.update({
        where: { id: pedidoId },
        data: {
          estado: "ANULADO",
          fechaAnulado: ahora,
        },
      });
      // La deuda se va con el pedido (auditoría sobre 10530898): sin esto, la
      // cuenta de una compra hecha con "Pagar" del POS, con su pago ya anulado,
      // quedaba Pendiente con todo su saldo. La misma puerta que anular la
      // recepción. El freno de arriba ya dejó afuera los pedidos con pagos.
      const deuda = await anularCuentaDelPedido(tx, {
        pedidoId,
        usuarioId: session?.id ?? null,
        motivo: `Se anuló el pedido #${pedidoId}`,
        ahora,
      });
      if (deuda.pagosVigentes) throw new Error(`La cuenta del pedido #${pedidoId} tiene pagos vigentes.`);
      // Las facturas que pasan a Anulado, con el estado que tenían: es lo que
      // hace falta para deshacerlo.
      const facturas = await tx.comprobanteProveedor.findMany({
        where: { pedidoId, grupoId, estado: { not: "ANULADO" } },
        select: { id: true, estado: true, tipo: true, puntoVenta: true, numero: true },
        orderBy: { id: "asc" },
      });
      const c = await tx.comprobanteProveedor.updateMany({
        where: { pedidoId, grupoId, estado: { not: "ANULADO" } },
        data: { estado: "ANULADO" },
      });
      // La Bitácora, en la misma transacción (2026-12-05). El `update` del
      // pedido lo bufferea el interceptor ("pedido.anular"): esta fila lo
      // cuenta, con las facturas, y el flush no lo repite.
      await registrarEnBitacora(tx, {
        accion: "pedido.anular",
        entidad: "Pedido",
        entidadId: pedidoId,
        entidadNombre: `Pedido #${pedidoId}`,
        localId: localId ?? pedido.creadoEnLocalId ?? null,
        grupoId,
        absorbe: ["PedidoProveedor"],
        cambios: [
          {
            entidad: "Pedido",
            nombre: `Pedido #${pedidoId}`,
            id: String(pedidoId),
            campos: [
              { label: "Estado", antes: vigente.estado, despues: "ANULADO" },
              ...(deuda.cuenta ? [{ label: `Cuenta por pagar #${deuda.cuenta.id}`, antes: "Vigente", despues: "Anulada" }] : []),
              ...facturas.map((f) => ({
                label: `Factura #${f.id}${f.numero ? ` · ${[f.tipo, f.puntoVenta, f.numero].filter(Boolean).join(" ")}` : ""}`,
                antes: f.estado,
                despues: "ANULADO",
              })),
            ],
          },
        ],
      });
      return { pedido: p, comprobantes: c.count, cuentaAnulada: deuda.cuenta?.id ?? null };
    });

    if (resultado.rechazo) {
      return NextResponse.json({ ok: false, error: resultado.rechazo }, { status: resultado.status });
    }
    const { pedido: updated, comprobantes, cuentaAnulada } = resultado;
    return NextResponse.json({ ok: true, item: updated, comprobantesAnulados: comprobantes, cuentaAnulada });
  } catch (err) {
    console.error("Error compras-proveedor/anular:", err);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "anular el pedido",
          quedo: "El pedido quedó como estaba: no se anuló nada.",
        }),
      },
      { status: 500 }
    );
  }
}
