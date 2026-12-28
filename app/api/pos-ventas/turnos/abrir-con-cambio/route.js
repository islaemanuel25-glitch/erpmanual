// POST /api/pos-ventas/turnos/abrir-con-cambio
//
// El operador entrante cuenta el sobre que le dejó el turno anterior y abre el
// suyo con lo que realmente contó.
//
// EL MONTO INICIAL SALE DEL CONTEO, NO DE LO ESPERADO
//
// Si el sistema impusiera el total que dejó el cierre anterior, una diferencia de
// recepción quedaría escondida y reaparecería como faltante al cerrar, culpando
// al cajero equivocado. Por eso `montoInicial` toma siempre `totalRecibido`, y
// una diferencia obliga a explicarla ANTES de abrir, cuando todavía está fresca.
//
// Todo en UNA transacción: sin ella, el sobre podría quedar consumido sin turno,
// o el turno abierto sin haber tomado el sobre.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { requireOperadorDeCaja } from "@/lib/operador";
import { cajaDeCuentaViejaAbierta, ERROR_CAJA_DE_CUENTA_VIEJA } from "@/lib/caja/identidadCajaServer";
import {
  validarDesgloseServidor,
  evaluarDesproporcionDesglose,
  respuestaDesproporcion,
} from "@/lib/caja/desgloseServidor";
import {
  ESTADO_CAMBIO,
  WHERE_TURNO_OPERATIVO,
  evaluarRecepcionCambio,
  avisoApertura,
  esReservaPropia,
  whereCajaPropia,
} from "@/lib/caja/cierreRelevo";
import { contextoRelevo, serializarCambio, OPCIONES_TX } from "@/lib/caja/cierreRelevoServer";
import { turnoOperativoDeApertura } from "@/lib/caja/turnoOperativoServer";

export async function POST(req) {
  try {
    const ctx = await contextoRelevo(req);
    if (ctx.error) {
      return NextResponse.json(
        { ok: false, error: ctx.error, needsContexto: ctx.needsContexto },
        { status: ctx.status }
      );
    }
    const { session, localId } = ctx;

    const body = await req.json().catch(() => ({}));
    const cambioId = Number(body?.cambioPendienteId);
    if (!Number.isInteger(cambioId) || cambioId <= 0) {
      return NextResponse.json(
        { ok: false, error: "cambioPendienteId requerido" },
        { status: 400 }
      );
    }

    // Toda caja tiene operador: el del PIN, o —solo para el dueño o el Admin
    // sin PIN— su cuenta. Cualquier otra cuenta sin PIN no abre.
    const gateOp = await requireOperadorDeCaja(req, session, { localId });
    if (!gateOp.ok) {
      return NextResponse.json(
        { ok: false, error: gateOp.error, needsOperador: true },
        { status: gateOp.status }
      );
    }

    // El conteo se valida en el servidor. `tieneQueVenir` porque recibir un sobre
    // sin contarlo es exactamente lo que este flujo viene a evitar: si el operador
    // entrante no cuenta, la diferencia aparece recién al cerrar y ya no hay forma
    // de saber de qué turno vino. Un conteo vacío, en cambio, vale $0: si el sobre
    // era de $0 coincide, y si traía plata es una falta y abajo se pide el motivo.
    const recibido = validarDesgloseServidor(body?.desgloseRecibido, {
      etiqueta: "conteo de lo recibido",
      tieneQueVenir: true,
    });
    if (!recibido.valido) {
      return NextResponse.json({ ok: false, error: recibido.error }, { status: 400 });
    }

    // EL TURNO OPERATIVO: lo elige quien abre, y el servidor lo valida contra
    // el catálogo de ESTE local. La fecha operativa la fija el servidor. Va
    // antes de tomar el sobre: un pedido sin turno no reserva nada.
    const to = await turnoOperativoDeApertura(prisma, { localId, body });
    if (!to.ok) {
      return NextResponse.json({ ok: false, error: to.error, codigo: to.codigo }, { status: to.status });
    }

    const resultado = await prisma.$transaction(async (tx) => {
      const sobre = await tx.cambioPendiente.findFirst({
        where: { id: cambioId, localId },
      });
      if (!sobre) {
        const e = new Error("Cambio no encontrado");
        e.codigo = "no_encontrado";
        throw e;
      }
      // Tiene que estar RESERVADO POR ESTE USUARIO. Abrir directo sobre un sobre
      // DISPONIBLE parecería más cómodo, pero saltearse la reserva es lo que
      // permite que dos operadores cuenten el mismo sobre en paralelo y los dos
      // crean que es suyo.
      if (sobre.estado !== ESTADO_CAMBIO.RESERVADO || sobre.turnoDestinoId) {
        const e = new Error(
          sobre.estado === ESTADO_CAMBIO.RECIBIDO
            ? "Este cambio ya lo recibió otro turno."
            : "Reservá el cambio antes de abrir el turno."
        );
        e.codigo = "conflicto";
        throw e;
      }
      // La reserva tiene que ser de ESTA persona, no solo de este dispositivo.
      //
      // En una computadora del mostrador todos los operarios comparten
      // `erpazul_sesion`: comparar solo el usuario dejaba que María abriera
      // turno con el sobre que Juan estaba contando. Reproducido en una sola PC.
      if (!esReservaPropia(sobre, { usuarioId: session.id, operadorId: gateOp.operadorId ?? null })) {
        const e = new Error("Este cambio está reservado por otro operador.");
        e.codigo = "conflicto";
        throw e;
      }

      // El error ×1000: la cantidad de billetes escrita como monto. Va ANTES de
      // la comparación, porque la comparación lo tomaba como un sobrante más y
      // lo dejaba pasar con cualquier motivo. Ver `evaluarDesproporcionDesglose`.
      const proporcion = evaluarDesproporcionDesglose({
        desglose: recibido.desglose,
        referencia: Number(sobre.total),
        etiquetaReferencia: "lo que dice el sobre",
        totalConfirmado: body?.totalConfirmado,
      });
      if (!proporcion.valido) {
        const e = new Error(proporcion.error);
        e.codigo = "desproporcionado";
        e.proporcion = proporcion;
        throw e;
      }

      // La comparación es DOBLE: por total y por denominación.
      //
      // Diez billetes de $1.000 y cinco de $2.000 suman lo mismo, pero con los
      // de $2.000 no se puede dar vuelto de $1.000. Comparar solo totales diría
      // "todo bien" sobre un cajón que no sirve para trabajar.
      const recepcion = evaluarRecepcionCambio({
        totalEsperado: Number(sobre.total),
        totalRecibido: recibido.total,
        motivo: body?.motivoDiferencia,
        desgloseEsperado: sobre.desglose ?? {},
        desgloseRecibido: recibido.desglose,
        confirmaComposicion: body?.confirmaComposicion === true,
      });
      if (!recepcion.valido) {
        const e = new Error(recepcion.error);
        e.codigo = "recepcion_invalida";
        e.clase = recepcion.clase;
        e.diferencia = recepcion.diferencia;
        e.composicion = recepcion.composicion ?? null;
        e.necesitaConfirmarComposicion = recepcion.necesitaConfirmarComposicion === true;
        e.totalEsperado = Number(sobre.total);
        e.totalRecibido = recibido.total;
        throw e;
      }

      // "Una caja operativa por operador —o por cuenta sin operador— y local".
      // Un turno propio que ya tomó su corte NO bloquea: ese es justamente el
      // caso del relevo, y si bloqueara, nadie podría abrir mientras el
      // saliente cuenta.
      const propio = await tx.turno.findFirst({
        where: {
          localId,
          ...whereCajaPropia({ usuarioId: session.id, operadorId: gateOp.operadorId, cuentaOpera: gateOp.cuentaOpera }),
          ...WHERE_TURNO_OPERATIVO,
          anuladoEn: null,
        },
        select: { id: true, apertura: true },
      });
      if (propio) {
        const e = new Error("Ya tenés un turno abierto en este local. Cerralo antes de abrir otro.");
        e.codigo = "conflicto";
        throw e;
      }
      const vieja = gateOp.cuentaOpera ? await cajaDeCuentaViejaAbierta(tx, { localId, usuarioId: session.id }) : null;
      if (vieja) {
        const e = new Error(ERROR_CAJA_DE_CUENTA_VIEJA(vieja.id));
        e.codigo = "conflicto";
        throw e;
      }

      const ahora = new Date();

      const turno = await tx.turno.create({
        data: {
          localId,
          ...to.datos,
          vendedorId: session.id,
          operadorId: gateOp.operadorId,
          ...(gateOp.cuentaOpera ? { operaLaCuenta: true } : {}),
          // LO QUE SE CONTÓ DE VERDAD.
          montoInicial: recepcion.montoInicial,
          // Los campos viejos de fondo (`fondoRecibidoApertura`,
          // `fondoOrigenTurnoId` y compañía) NO se escriben. Aquella cadena era
          // automática —adivinaba qué cierre correspondía a qué cajón— y por eso
          // se desactivó. La fuente de verdad de este traspaso es CambioPendiente,
          // donde el operador ELIGE qué sobre está tomando. Escribir las dos
          // dejaría dos versiones de la misma historia.
          observaciones: null,
        },
      });

      // El vínculo. `turnoDestinoId` es UNIQUE en la base: aunque todas las
      // validaciones de arriba fallaran, dos turnos no pueden consumir el mismo
      // sobre. Es la garantía dura, no la de la aplicación.
      const consumido = await tx.cambioPendiente.update({
        where: { id: sobre.id },
        data: {
          estado: ESTADO_CAMBIO.RECIBIDO,
          turnoDestinoId: turno.id,
          recibidoPorUsuarioId: session.id,
          recibidoPorOperadorId: gateOp.operadorId ?? null,
          recibidoEn: ahora,
          totalRecibido: recepcion.montoInicial,
          desgloseRecibido: recibido.desglose,
          diferencia: recepcion.diferencia,
          motivoDiferencia: recepcion.motivo,
        },
      });

      // Quién dejó este cambio, para el aviso que ve el operador al entrar al
      // POS. Se resuelve acá, con el sobre ya consumido, y no en la pantalla:
      // los ids de operario son Int planos y la pantalla no tiene cómo
      // traducirlos sola.
      const origen = sobre.operadorOrigenId
        ? await tx.operadorLocal.findUnique({
            where: { id: sobre.operadorOrigenId },
            select: { nombre: true },
          })
        : null;
      const turnoOrigen = await tx.turno.findUnique({
        where: { id: sobre.turnoOrigenId },
        select: { vendedor: { select: { nombre: true } } },
      });
      const quien = origen?.nombre || turnoOrigen?.vendedor?.nombre || "el turno anterior";

      return {
        turno,
        consumido,
        recepcion,
        aviso: avisoApertura({
          clase: recepcion.clase,
          montoInicial: recepcion.montoInicial,
          diferencia: recepcion.diferencia,
          quien,
        }),
      };
    }, OPCIONES_TX);

    return NextResponse.json({
      ok: true,
      turno: resultado.turno,
      cambio: serializarCambio(resultado.consumido),
      recepcion: {
        clase: resultado.recepcion.clase,
        diferencia: resultado.recepcion.diferencia,
        montoInicial: resultado.recepcion.montoInicial,
        // La composición queda REGISTRADA sin columna nueva: el desglose que
        // declaró el cierre y el que contó quien abre están los dos guardados en
        // la fila, así que la comparación se deriva y no puede quedar
        // desincronizada de los datos. `compararComposicion` es la única fuente.
        composicionCoincide: resultado.recepcion.composicion?.coincide ?? null,
        diferenciasComposicion: resultado.recepcion.composicion?.filas ?? [],
      },
      aviso: resultado.aviso,
    });
  } catch (error) {
    if (error?.codigo === "no_encontrado") {
      return NextResponse.json({ ok: false, error: error.message }, { status: 404 });
    }
    if (error?.codigo === "conflicto") {
      return NextResponse.json({ ok: false, error: error.message }, { status: 409 });
    }
    if (error?.codigo === "desproporcionado") {
      return NextResponse.json(respuestaDesproporcion(error.proporcion), { status: 400 });
    }
    if (error?.codigo === "recepcion_invalida") {
      return NextResponse.json(
        {
          ok: false,
          error: error.message,
          // Se distinguen los dos motivos por los que se frena: falta explicar
          // una diferencia de plata, o falta aceptar que los billetes son otros.
          // La pantalla muestra cosas distintas en cada caso.
          necesitaMotivo: !error.necesitaConfirmarComposicion,
          necesitaConfirmarComposicion: error.necesitaConfirmarComposicion === true,
          clase: error.clase,
          diferencia: error.diferencia,
          composicion: error.composicion,
          totalEsperado: error.totalEsperado,
          totalRecibido: error.totalRecibido,
        },
        { status: 400 }
      );
    }
    // Choque contra el UNIQUE de turnoDestinoId o el índice parcial de "un turno
    // abierto por usuario": otro pedido ganó la carrera.
    if (error?.code === "P2002") {
      return NextResponse.json(
        { ok: false, error: "Este cambio ya fue tomado. Actualizá y volvé a intentar.", duplicado: true },
        { status: 409 }
      );
    }
    console.error("Error abriendo turno con cambio:", error);
    return NextResponse.json({ ok: false, error: "Error interno" }, { status: 500 });
  }
}
