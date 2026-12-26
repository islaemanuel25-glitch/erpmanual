// DELETE /api/compras-proveedor/comprobantes/borrar/[id]
//
// Borra un comprobante que todavía no se confirmó: la fila, sus líneas y su foto
// del volumen.
//
// ── LA REGLA ───────────────────────────────────────────────────────────────
//
// El comprobante de una compra RECIBIDA no se borra. Recibir ya sumó el stock,
// escribió costos y abrió la deuda; borrarlo dejaría esos números sin de dónde
// salieron. La regla vive en `borrado.js` con sus candados y se comprueba ACÁ,
// del lado del servidor: la pantalla esconde el botón, pero quien llama a esta
// ruta puede ser cualquiera.
//
// ── EL ORDEN: PRIMERO LA BASE, DESPUÉS EL DISCO ────────────────────────────
//
// Las filas se borran en una transacción y recién después se borran los
// archivos. Al revés —disco primero— una transacción que falla dejaría un
// comprobante en la base apuntando a una foto que ya no existe, o sea uno que no
// se puede leer y que tampoco se puede explicar.
//
// En este orden el peor caso es un archivo huérfano en el volumen: ocupa lugar y
// no rompe nada. Se avisa en el log para poder limpiarlo, y no se hace fallar la
// operación por eso — la fila ya no está y contestar un error haría que alguien
// intentara borrar de nuevo algo que ya se borró.
//
// Las líneas y los archivos se van solos: las dos relaciones son `onDelete:
// Cascade` en el esquema. No se borran a mano acá para no tener dos criterios.
//
// ── LOS RENGLONES DIVIDIDOS (tanda 6 del relevamiento, 2026-12-05) ────────
//
// Antes de borrar, en la MISMA transacción, se deshacen las divisiones del
// comprobante con la misma función que el botón de deshacer
// (`deshacerDivisionesDelComprobante`). Sin eso, el surtido que anotó una
// división quedaba huérfano y los vínculos de código que dio de baja, de baja.

import { NextResponse } from "next/server";
import { unlink } from "node:fs/promises";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { comprobantesDeLaUbicacion } from "@/lib/compras/scope";
import { sePuedeBorrar, MOTIVO_NO_BORRAR } from "@/lib/compras-proveedor/comprobante/borrado";
import { deshacerDivisionesDelComprobante } from "@/lib/compras-proveedor/recepcion/dividirRenglon";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";

export async function DELETE(req, { params }) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, session, localId } = ctx;

    // Borrar un comprobante es parte de recibir mercadería, no de mirarla.
    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { id } = await params;
    const comprobanteId = Number(id);
    if (!Number.isFinite(comprobanteId) || comprobanteId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta decir qué comprobante." }, { status: 400 });
    }

    // ── LA PREGUNTA Y EL BORRADO, CON EL PEDIDO BLOQUEADO ────────────────
    //
    // `recibir/[id]` toma `FOR UPDATE` sobre el pedido antes de pasarlo a
    // RECIBIDO. Acá se toma el mismo candado antes de leer el estado: una
    // recepción que se confirma en este instante espera al borrado o lo
    // encuentra hecho, y un borrado que llega después la encuentra RECIBIDO.
    const resultado = await prisma.$transaction(async (tx) => {
      // El alcance va en el WHERE: uno de otra ubicación no existe.
      const comprobante = await tx.comprobanteProveedor.findFirst({
        where: await comprobantesDeLaUbicacion(tx, { grupoId, localId }, { id: comprobanteId }),
        select: {
          id: true, pedidoId: true,
          _count: { select: { lineas: true } },
          archivos: { select: { id: true, ubicacion: true } },
        },
      });

      let estadoDelPedido = null;
      if (comprobante?.pedidoId != null) {
        await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${comprobante.pedidoId} FOR UPDATE`;
        const pedido = await tx.pedidoProveedor.findUnique({
          where: { id: comprobante.pedidoId },
          select: { estado: true },
        });
        estadoDelPedido = pedido?.estado ?? null;
      }

      const puede = sePuedeBorrar(comprobante, estadoDelPedido);
      if (!puede.ok) return { puede };

      // Primero la base. Las líneas y los archivos caen por cascada.
      // La Bitácora, en la misma transacción (2026-12-05): qué comprobante era,
      // de qué proveedor y pedido, el total y cada renglón, porque el borrado
      // se los lleva. Es lo que hace falta para saber qué se tocó.
      const papel = await tx.comprobanteProveedor.findUnique({
        where: { id: comprobante.id },
        select: {
          tipo: true, puntoVenta: true, numero: true, totalLeido: true, localOperativoId: true, proveedorId: true,
          proveedor: { select: { nombre: true } },
          // Los renglones del papel: las partes de una división se van al
          // deshacerla, y su renglón del papel vuelve a ser el que cuenta.
          lineas: { where: { divididaDeId: null }, select: { id: true, orden: true, textoCrudo: true, codigoProveedor: true, cantidad: true, netoUnitario: true, subtotalImpreso: true }, orderBy: { orden: "asc" } },
        },
      });
      const nombre = `Comprobante #${comprobante.id}${papel?.numero ? ` · ${[papel.tipo, papel.puntoVenta, papel.numero].filter(Boolean).join(" ")}` : ""}`;
      await registrarEnBitacora(tx, {
        accion: "comprobante.borrar",
        entidad: "Comprobante",
        entidadId: comprobante.id,
        entidadNombre: nombre,
        localId: papel?.localOperativoId ?? null,
        grupoId,
        cambios: [
          {
            entidad: "Comprobante",
            nombre,
            id: String(comprobante.id),
            campos: [
              { label: "Proveedor", antes: papel?.proveedor?.nombre ?? `Proveedor #${papel?.proveedorId}`, despues: null },
              { label: "Pedido", antes: comprobante.pedidoId != null ? `#${comprobante.pedidoId}` : "Sin pedido", despues: null },
              { label: "Total", antes: papel?.totalLeido != null ? String(papel.totalLeido) : "Sin total impreso", despues: null },
              ...(papel?.lineas ?? []).map((l) => ({
                label: `Producto ${l.orden}${l.codigoProveedor ? ` (${l.codigoProveedor})` : ""}`,
                antes: `${l.textoCrudo} · ${String(l.cantidad)} × ${String(l.netoUnitario)} = ${String(l.subtotalImpreso)}`,
                despues: null,
              })),
            ],
          },
        ],
      });
      // Después de la fila del borrado —que es la operación que se pidió, y la
      // que lleva el motivo si lo hay— cada división deshecha deja la suya.
      const divisionesDeshechas = await deshacerDivisionesDelComprobante(tx, { comprobanteId: comprobante.id, pedidoId: comprobante.pedidoId, localId, grupoId });
      await tx.comprobanteProveedor.delete({ where: { id: comprobante.id } });
      return { puede, comprobante, divisionesDeshechas };
    });

    if (!resultado.puede.ok) {
      return NextResponse.json(
        { ok: false, error: resultado.puede.motivo },
        { status: resultado.puede.motivo === MOTIVO_NO_BORRAR.NO_EXISTE ? 404 : 409 }
      );
    }

    const { comprobante, divisionesDeshechas } = resultado;
    const rutas = comprobante.archivos.map((a) => a.ubicacion).filter(Boolean);
    // Los productos del papel: las partes de una división no cuentan aparte.
    const lineas = comprobante._count.lineas - divisionesDeshechas.reduce((s, d) => s + d.partes, 0);

    // Y ahora el disco. Un archivo que no se pudo borrar NO hace fallar esto: la
    // fila ya no está, y contestar un error haría que alguien lo intentara de
    // nuevo sobre algo que ya se borró.
    let huerfanos = 0;
    for (const ruta of rutas) {
      try {
        await unlink(ruta);
      } catch (e) {
        // ENOENT no es un problema: el archivo ya no estaba.
        if (e?.code !== "ENOENT") {
          huerfanos++;
          console.error(`No se pudo borrar el archivo ${ruta}:`, e?.message);
        }
      }
    }

    return NextResponse.json({
      ok: true,
      queHacer:
        `Comprobante borrado, con sus ${lineas === 1 ? "1 producto" : `${lineas} productos`} y ` +
        `${rutas.length === 1 ? "su foto" : `sus ${rutas.length} fotos`}.` +
        (divisionesDeshechas.length
          ? ` Antes se ${divisionesDeshechas.length === 1 ? "deshizo la división de 1 renglón" : `deshicieron las divisiones de ${divisionesDeshechas.length} renglones`}.`
          : "") +
        (huerfanos ? " Quedó un archivo sin borrar en el servidor; avisá para que lo limpien." : ""),
      lineas,
      fotos: rutas.length,
      divisionesDeshechas: divisionesDeshechas.length,
    });
  } catch (err) {
    console.error("Error comprobantes/borrar:", err);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "borrar el comprobante",
          quedo: "Puede que se haya borrado igual: mirá la lista antes de intentarlo de nuevo.",
        }),
      },
      { status: 500 }
    );
  }
}
