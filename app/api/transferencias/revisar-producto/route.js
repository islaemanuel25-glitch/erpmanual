// app/api/transferencias/revisar-producto/route.js
//
// CERRAR EL CONTROL FÍSICO DE UN PRODUCTO.
//
// ── POR QUÉ ES UNA RUTA Y NO UN FLAG DE `guardar-recepcion` ───────────────
//
// Se evaluó reusar `guardar-recepcion` con un `revisar: true` por ítem. Son dos
// actos distintos y meterlos en un contrato los vuelve ilegibles:
//
//   · `guardar-recepcion` es un BORRADOR POR LOTES. Persiste cantidades y
//     motivos de N líneas y no dice nada sobre el control físico. Un producto
//     puede tener cantidad guardada y seguir sin revisar — eso es exactamente
//     "empecé a contarlo y no terminé", y tiene que poder existir.
//
//   · esto cierra el control de UN producto. Escribe autoría y hora del
//     servidor, y es lo que habilita confirmar la transferencia.
//
// Distinta cardinalidad, distinta semántica y distinto efecto sobre la
// confirmación. Con las dos en una ruta, "guardé pero no revisé" pasaría a ser
// un flag adentro de un lote, y el día que alguien lo omita el checklist se
// cerraría solo.
//
// Lo que SÍ comparten es todo lo que importa: el mismo mutex sobre la fila de
// `Transferencia`, la misma relectura después del lock, el mismo
// `validarDetalleRecepcion`. No hay una segunda validación al lado.
//
// ── LA AUTORÍA NO VIENE DEL CLIENTE ───────────────────────────────────────
//
// Ni el usuario ni la fecha. El usuario sale de la sesión y la fecha del reloj
// del servidor. Un checklist cuyo autor lo elige quien lo manda no es un
// registro de quién controló la mercadería.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { campoDeRecepcionConDiferencia } from "@/lib/auditoria/camposDeBitacora";
import { checkPerm } from "@/lib/authorize";
import { motivoExigeDetalle } from "@/lib/stock/motivosDeDiferencia";
import {
  mensajeRecepcion,
  statusRecepcion,
  validarDetalleRecepcion,
} from "@/lib/transferencias/recepcion";
import {
  ErrorRecepcion,
  detalleParaValidar,
  estadoAdmiteRecepcion,
  puedeRecibir,
  reclamarOFallar,
} from "@/lib/transferencias/recepcionServidor";

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    }

    const perm = checkPerm(session, "transferencias.recibir");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    // El autor sale de la sesión y de ningún otro lado.
    const usuarioId = Number(session.id || 0);
    if (!Number.isInteger(usuarioId) || usuarioId <= 0) {
      return NextResponse.json(
        {
          ok: false,
          codigo: "USUARIO_SESION_INVALIDO",
          error: "Tu sesión no identifica un usuario válido. Volvé a iniciar sesión.",
        },
        { status: 401 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const transferenciaId = Number(body?.transferenciaId || 0);
    const detalleId = Number(body?.detalleId || 0);
    if (!transferenciaId || !detalleId) {
      return NextResponse.json(
        { ok: false, error: "transferenciaId y detalleId son obligatorios" },
        { status: 400 }
      );
    }
    // Permite deshacer una marca puesta por error mientras la recepción siga
    // abierta. Por defecto marca: es lo que hace el botón.
    const revisado = body?.revisado === false ? false : true;

    // Prechequeos baratos y NO autoritativos: contestan rápido y con un mensaje
    // bueno. El estado se vuelve a exigir adentro de la transacción, donde sí es
    // una garantía.
    const transferencia = await prisma.transferencia.findUnique({
      where: { id: transferenciaId },
      select: { id: true, destinoId: true, estado: true },
    });
    if (!transferencia) {
      return NextResponse.json({ ok: false, error: "Transferencia no encontrada" }, { status: 404 });
    }

    const alcance = puedeRecibir(session, transferencia);
    if (!alcance.ok) {
      return NextResponse.json({ ok: false, error: alcance.error }, { status: alcance.status });
    }

    const estado = estadoAdmiteRecepcion(transferencia.estado, { accion: "revisar productos" });
    if (!estado.ok) {
      return NextResponse.json({ ok: false, error: estado.error }, { status: estado.status });
    }

    const guardado = await prisma.$transaction(async (tx) => {
      // El mismo mutex que las otras escrituras de recepción, y como PRIMERA
      // escritura: si confirmar ya tomó la transferencia, esto no entra.
      await reclamarOFallar(tx, transferenciaId, "Recibiendo");

      // La línea se relee DESPUÉS del lock y acotada a esta transferencia: un id
      // de otra no aparece, así que no se puede revisar una línea ajena pasando
      // su número.
      const d = await tx.transferenciaDetalle.findFirst({
        where: { id: detalleId, transferenciaId },
        include: { producto: { include: { base: true } } },
      });
      if (!d) {
        throw new ErrorRecepcion(
          "DETALLE_INEXISTENTE",
          "Ese producto no pertenece a esta transferencia.",
          404
        );
      }

      const seleccion = {
        id: true,
        recibido: true,
        recibidoUnidadesSueltas: true,
        motivoPrincipal: true,
        motivoDetalle: true,
        revisadoEnRecepcion: true,
        revisadoEnRecepcionAt: true,
      };

      // ── DESMARCAR NO ES UNA CAPTURA: NO TOCA LAS CANTIDADES ───────────
      //
      // Tiene su propio camino, y es un arreglo de un defecto real.
      //
      // Antes desmarcar pasaba por la validación como cualquier guardado, con un
      // cuerpo que solo traía `{ detalleId, revisado: false }`. Sin `recibido` en
      // el request Y sin `recibido` en el objeto que se le pasaba al validador,
      // `resolverRecibido` caía a su fallback —"sin recepción cargada, se propone
      // lo enviado"— y la fila terminaba reescrita:
      //
      //     persistido: 5 packs + 5 sueltas = 35 físicas, motivo Faltante
      //     desmarcar  → 6 packs + 0 sueltas = 36 físicas, sin motivo
      //
      // Eso no es desmarcar: es borrar el conteo de alguien y dejar el remito
      // como si hubiera llegado completo. Y era silencioso.
      //
      // Desmarcar toca EXACTAMENTE los tres campos de la revisión. La cantidad,
      // las sueltas y el motivo quedan como estaban, porque nadie los volvió a
      // contar. Sigue adentro del mismo lock: quitar la marca mientras otro
      // confirma es la misma carrera que cualquier otra escritura.
      if (!revisado) {
        const desmarcado = await tx.transferenciaDetalle.update({
          where: { id: d.id },
          data: {
            revisadoEnRecepcion: false,
            revisadoEnRecepcionPorId: null,
            revisadoEnRecepcionAt: null,
          },
          select: seleccion,
        });
        const pendientesTrasDesmarcar = await tx.transferenciaDetalle.count({
          where: { transferenciaId, agregadoEnRecepcion: false, revisadoEnRecepcion: false },
        });
        return { detalle: desmarcado, pendientes: pendientesTrasDesmarcar };
      }

      // ── MARCAR SÍ ES UNA CAPTURA, Y VALIDA ────────────────────────────
      //
      // La MISMA validación que guardar y confirmar. La cantidad enviada, la
      // unidad y la procedencia salen de la BASE: si vinieran del request,
      // cualquiera podría marcar una línea del remito como agregada, o inflar lo
      // enviado para acreditarse stock que nunca salió.
      //
      // Y lo que el pedido NO trae sale de lo PERSISTIDO, no del fallback de "lo
      // enviado". Un cuerpo parcial —marcar sin volver a escribir la cantidad—
      // tiene que conservar lo que ya estaba contado, que es el mismo defecto que
      // el de desmarcar con otra puerta de entrada.
      const trae = (clave) => Object.prototype.hasOwnProperty.call(body || {}, clave);

      // ── LA ESCALA NO SE INTERPRETA ACÁ ──────────────────────────────
      //
      // Decía `cantidad: d.cantidad`, `unidadEnviada: d.unidadEnviada` y
      // `factorPack` del catálogo vivo. Para una línea con snapshot eso es
      // falso: un envío de 6 CAJÓN x8 queda persistido como 48 con unidad
      // UNIDAD, así que esta ruta pedía contar 48 unidades y rechazaba
      // —SUELTAS_SIN_BULTO— un conteo de 5 cajones y 7 sueltas.
      //
      // `detalleParaValidar` contesta las tres cosas por el mismo camino que la
      // pantalla, y lo persistido sigue siendo la base: el request solo pisa lo
      // que manda.
      const plan = validarDetalleRecepcion({
        ...detalleParaValidar(d, {
          detalle: {
            motivoPrincipal: trae("motivoPrincipal") ? body.motivoPrincipal : d.motivoPrincipal,
            motivoDetalle: trae("motivoDetalle") ? body.motivoDetalle : d.motivoDetalle,
          },
        }),
        recibidoPropuesto: trae("recibido") ? body.recibido : undefined,
        sueltasPropuestas: trae("recibidoUnidadesSueltas")
          ? body.recibidoUnidadesSueltas
          : undefined,
      });

      if (!plan.ok) {
        const nombre = d.producto?.base?.nombre || d.producto?.nombre || null;
        throw new ErrorRecepcion(
          plan.error,
          mensajeRecepcion(plan.error, { nombre }),
          statusRecepcion(plan.error)
        );
      }

      const motivoElegido = trae("motivoPrincipal") ? body.motivoPrincipal : d.motivoPrincipal;
      const detalleElegido = trae("motivoDetalle") ? body.motivoDetalle : d.motivoDetalle;

      const actualizado = await tx.transferenciaDetalle.update({
        where: { id: d.id },
        data: {
          recibido: plan.recibida,
          // Normalizado por el validador: 0 cuando no hay pack incompleto.
          recibidoUnidadesSueltas: plan.recibidaSueltas,
          motivoPrincipal: plan.hayDiferencia ? motivoElegido || null : null,
          motivoDetalle:
            plan.hayDiferencia && motivoExigeDetalle(motivoElegido) ? detalleElegido || null : null,
          revisadoEnRecepcion: true,
          // Autoría y hora del SERVIDOR.
          revisadoEnRecepcionPorId: usuarioId,
          revisadoEnRecepcionAt: new Date(),
        },
        select: seleccion,
      });

      // La Bitácora, en la misma transacción (2026-12-05): lo cargado como
      // recibido CON diferencia, con su motivo y lo que había antes. Sin
      // diferencia, o repitiendo lo mismo, no deja fila.
      const campo = campoDeRecepcionConDiferencia({
        nombre: d.producto?.base?.nombre || d.producto?.nombre || `#${d.productoId}`,
        antes: d,
        despues: actualizado,
        hayDiferencia: plan.hayDiferencia,
      });
      if (campo) {
        await registrarEnBitacora(tx, {
          accion: "transferencia.recibido_con_diferencia",
          entidad: "Transferencia",
          entidadId: transferenciaId,
          entidadNombre: `Transferencia #${transferenciaId}`,
          localId: transferencia.destinoId,
          cambios: [
            {
              entidad: "Transferencia",
              nombre: `Transferencia #${transferenciaId}`,
              id: String(transferenciaId),
              renglon: { id: d.id, productoId: d.productoId, enviado: String(d.cantidad) },
              campos: [campo],
            },
          ],
        });
      }

      // Cuánto falta, para que la pantalla no tenga que recargar la
      // transferencia entera después de cada producto.
      const pendientes = await tx.transferenciaDetalle.count({
        where: { transferenciaId, agregadoEnRecepcion: false, revisadoEnRecepcion: false },
      });

      return { detalle: actualizado, pendientes };
    });

    return NextResponse.json({ ok: true, ...guardado });
  } catch (err) {
    // Abortos deliberados desde adentro de la transacción: nada quedó escrito.
    if (err.name === "ErrorRecepcion") {
      return NextResponse.json(
        { ok: false, codigo: err.code, error: err.message, ...(err.datos || {}) },
        { status: err.status || 409 }
      );
    }
    console.error("ERROR revisar producto de recepcion:", err);
    return NextResponse.json(
      { ok: false, error: "No se pudo guardar la revisión del producto." },
      { status: 500 }
    );
  }
}
