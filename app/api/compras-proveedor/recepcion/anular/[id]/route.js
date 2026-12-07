// app/api/compras-proveedor/recepcion/anular/[id]/route.js
//
// ANULAR UNA RECEPCIÓN DE MERCADERÍA YA CONFIRMADA (2026-12-07).
//
//   GET   la vista previa: qué stock sale (y cuánto queda, negativo incluido),
//         qué costos vuelven y cuáles no, la deuda que se anula o el rechazo
//         por pagos, las facturas, las divisiones que se deshacen, el estado en
//         que queda el pedido y lo que pasó después con esa mercadería y queda
//         como está. No escribe.
//   POST  la anulación, con `{ motivo }`, en una sola transacción.
//
// Las reglas están en `lib/compras-proveedor/anularRecepcion.js`; el plan y la
// escritura, en `anularRecepcionServer.js`. La usan el botón "Anular
// recepción" del pedido recibido (`HojaDeAnular`, con `puntos` y `avisos`) y
// `anular_recepcion` del MCP, por `llamarRuta`, que deja la Bitácora con
// origen MCP.
//
// ── LOS PERMISOS: RECIBIR Y REVISAR ───────────────────────────────────────
//
// Hacen falta los DOS: el de recibir mercadería (es deshacer una recepción) y
// el de la segunda revisión, `compras.revisar`, que es el de corregir lo
// recibido. `checkPerm` con una lista pide CUALQUIERA, así que se preguntan por
// separado. Y la ubicación es la que opera: un local no anula en otro.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import {
  ERROR_FALTA_MOTIVO_RECEPCION,
  PERMISOS_ANULAR_RECEPCION,
  motivoDeLaAnulacion,
  vistaDeLaAnulacionParaLaPantalla,
} from "@/lib/compras-proveedor/anularRecepcion";
import {
  ErrorAnularRecepcion,
  anularRecepcion,
  huellaComoViaja,
  planDeAnulacionDeRecepcion,
  renglonesDeLaAnulacion,
} from "@/lib/compras-proveedor/anularRecepcionServer";

async function contexto(req, params) {
  const ctx = await resolveLocalAndGrupo(req);
  if (ctx.error) return { respuesta: NextResponse.json({ ok: false, error: ctx.error, needsContexto: ctx.needsContexto }, { status: ctx.status }) };
  for (const p of PERMISOS_ANULAR_RECEPCION) {
    const perm = checkPerm(ctx.session, p);
    if (!perm.ok) return { respuesta: NextResponse.json({ ok: false, error: perm.error }, { status: perm.status }) };
  }
  if (!ctx.localId) {
    return { respuesta: NextResponse.json({ ok: false, error: "Elegí la ubicación que recibió la mercadería.", needsContexto: true }, { status: 409 }) };
  }
  const { id } = await params;
  const pedidoId = Number(id);
  if (!Number.isInteger(pedidoId) || pedidoId <= 0) {
    return { respuesta: NextResponse.json({ ok: false, error: "Falta el número de la recepción (el # del pedido a proveedor)." }, { status: 400 }) };
  }
  return { ...ctx, pedidoId };
}

const rechazo = (e) => NextResponse.json({ ok: false, error: e.message, ...(e.codigo ? { codigo: e.codigo } : {}) }, { status: e.status });

export async function GET(req, { params }) {
  try {
    const c = await contexto(req, params);
    if (c.respuesta) return c.respuesta;
    const plan = await planDeAnulacionDeRecepcion(prisma, { pedidoId: c.pedidoId, grupoId: c.grupoId, localId: c.localId });
    return NextResponse.json({
      ok: true,
      anulable: plan.bloqueo === null,
      ...(plan.bloqueo ? { codigo: plan.bloqueo.codigo, motivoBloqueo: plan.bloqueo.texto } : {}),
      ...plan,
      renglones: renglonesDeLaAnulacion(plan),
      // Lo que se mostró, en la forma que el POST compara: la hoja y el MCP
      // la mandan de vuelta al confirmar (`huellaAprobada`).
      huella: huellaComoViaja(plan),
      // Lo que dibuja la hoja de la pantalla, ya redactado: la pantalla no
      // calcula nada (`HojaDeAnular`).
      ...vistaDeLaAnulacionParaLaPantalla(plan),
    });
  } catch (e) {
    if (e instanceof ErrorAnularRecepcion) return rechazo(e);
    console.error("[compras-proveedor/recepcion/anular GET]", e);
    return NextResponse.json({ ok: false, error: `No se pudo armar la anulación de la recepción: ${e.message}` }, { status: 500 });
  }
}

export async function POST(req, { params }) {
  try {
    const c = await contexto(req, params);
    if (c.respuesta) return c.respuesta;
    const body = await req.json().catch(() => ({}));
    const motivo = motivoDeLaAnulacion(body?.motivo);
    if (!motivo) return NextResponse.json({ ok: false, error: ERROR_FALTA_MOTIVO_RECEPCION }, { status: 400 });

    const plan = await prisma.$transaction(
      (tx) =>
        anularRecepcion(tx, {
          pedidoId: c.pedidoId,
          grupoId: c.grupoId,
          localId: c.localId,
          usuarioId: c.session.id,
          motivo,
          huellaAprobada: body?.huella,
        }),
      { timeout: 60000 }
    );
    return NextResponse.json({
      ok: true,
      pedido: { ...plan.pedido, estado: plan.pedido.quedaEn },
      stock: plan.stock,
      costos: plan.costos,
      deuda: plan.deuda,
      facturasAnuladas: plan.facturas.map((f) => f.id),
      divisionesDeshechas: plan.divisiones,
      efectos: plan.efectos,
    });
  } catch (e) {
    if (e instanceof ErrorAnularRecepcion) return rechazo(e);
    console.error("[compras-proveedor/recepcion/anular POST]", e);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({ operacion: "anular la recepción", quedo: "La recepción quedó como estaba: no se cambió stock, costos, deuda ni facturas." }),
      },
      { status: 500 }
    );
  }
}
