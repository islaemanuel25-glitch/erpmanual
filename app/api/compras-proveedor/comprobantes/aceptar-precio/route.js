// POST /api/compras-proveedor/comprobantes/aceptar-precio
//
// Acepta el precio de una línea leída y lo escribe EN LA LÍNEA DEL PEDIDO.
//
// ── Y TAMBIÉN GUARDA LA OTRA RESPUESTA, QUE ES LA MISMA DECISIÓN ───────────
//
// `decision: "DEJA_EL_MIO"` no escribe ningún costo: solo registra que sobre
// estos dos precios ya se contestó. Está en ESTA ruta y no en una al lado
// porque es el mismo hecho con el otro valor —un `ProductoQueNoSeCambia` del
// precio— y porque las dos necesitan exactamente lo mismo para poder guardarse:
// a qué producto es, a qué línea del pedido corresponde y cuáles son los dos
// números que se compararon. Con dos rutas, cualquiera de esas tres se
// resolvería distinto de un lado que del otro, que es el defecto que este
// módulo ya tuvo dos veces.
//
// El default es aceptar, así que quien ya la llamaba —la conciliación de
// escritorio— sigue llamándola igual.
//
// ── UN SOLO ESCRITOR DE COSTO ──────────────────────────────────────────────
//
// Esta ruta NO toca el costo del producto. Escribe el precio en
// `PedidoProveedorDetalle.precioCosto`, y el costo lo sigue escribiendo la
// recepción —`recibir/[id]`— con la frontera que ya está, cuando alguien recibe
// la mercadería de verdad.
//
// Así hay un solo lugar que mueve costos y una sola regla que los gobierna. Si
// esta ruta escribiera el costo directo, habría dos caminos con dos criterios, y
// el día que uno cambie el otro queda viejo sin que nada lo diga.
//
// ── LAS TRES REGLAS SE COMPRUEBAN ACÁ TAMBIÉN ──────────────────────────────
//
// La pantalla esconde el botón cuando no corresponde, pero quien llama a esta
// ruta puede ser cualquiera. `puedeAceptarse` las vuelve a comprobar del lado
// del servidor, y por eso frena una baja o un salto brusco aunque el pedido
// llegue igual.
//
// ── LOS CONTROLES VIVEN EN `aceptarPrecioServer.js` (2026-12-10) ───────────
//
// Cargar, planear con los controles de la hoja y escribir se mudaron, tal
// cual, a `lib/compras-proveedor/comprobante/aceptarPrecioServer.js`, para que
// confirmar_recepcion del MCP guarde muchas elecciones en lote con la MISMA
// función y no con una copia. Esta ruta las usa en el orden de siempre, para
// un renglón, y contesta lo mismo que antes.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { cargarConciliacion } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { hermanosDelRenglon } from "@/lib/compras-proveedor/comprobante/hermanosDelRenglon";
import { productosDeLasFilas } from "@/lib/compras-proveedor/comprobante/productoDeLaFila";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { DECISION_DE_PRECIO, esDecisionConocida } from "@/lib/compras-proveedor/decisionDePrecio";
import { resolverLineaDelPapel } from "@/lib/compras-proveedor/comprobante/resolverLineaDelPapel";
import {
  SELECT_RENGLON_CON_PAPEL,
  analizarElRenglon,
  cargarElPedidoYElProveedor,
  escribirAceptacion,
  guardarLaUnidadElegida,
  papelDeHoyDe,
  planDeAceptacion,
  rechazoDelPapelQueNoCierra,
} from "@/lib/compras-proveedor/comprobante/aceptarPrecioServer";

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    // `localId` hace falta para cargar el universo del proveedor con el mismo
    // alcance que la pantalla: el vínculo de un producto se mira desde un local.
    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const lineaId = Number(body?.lineaId);
    if (!Number.isFinite(lineaId)) {
      return NextResponse.json({ ok: false, error: "Falta el producto." }, { status: 400 });
    }

    // Sin `decision` es aceptar, que es lo que esta ruta hacía siempre.
    const decisionPedida = body?.decision ?? DECISION_DE_PRECIO.ACEPTA_FACTURA;
    if (!esDecisionConocida(decisionPedida)) {
      return NextResponse.json(
        { ok: false, error: "Esa no es una decisión de precio conocida." },
        { status: 400 }
      );
    }

    // ── EL RENGLÓN, AUNQUE EL PAPEL SE HAYA VUELTO A LEER ───────────────
    //
    // Una relectura borra los renglones del comprobante y los vuelve a crear
    // con ids nuevos, así que un teléfono con la pantalla abierta desde antes
    // manda un id muerto. Acá se resolvía con un `findFirst` por ese id y se
    // contestaba "No existe esa línea." — un 404 con un número que la persona
    // no eligió ni ve. Qué campos se leen, y por qué cada uno, está en
    // `SELECT_RENGLON_CON_PAPEL`.
    const { linea, motivo: motivoDeLaLinea } = await resolverLineaDelPapel(prisma, {
      grupoId,
      lineaId,
      pedidoId: body?.pedidoId,
      textoCrudo: body?.textoCrudo,
      select: SELECT_RENGLON_CON_PAPEL,
    });
    if (!linea) {
      return NextResponse.json(
        { ok: false, error: motivoDeLaLinea, queHacer: motivoDeLaLinea },
        { status: 409 }
      );
    }

    // ── UN PAPEL QUE NO CIERRA NO PROPONE NINGÚN COSTO ──────────────────
    //
    // Con el veredicto de hoy, no el guardado (2026-11-25).
    const papelDeHoy = await papelDeHoyDe(prisma, { grupoId, comprobanteId: linea.comprobante.id });
    const noCierra = rechazoDelPapelQueNoCierra(papelDeHoy, linea);
    if (noCierra) {
      return NextResponse.json({ ok: false, error: noCierra.error, queHacer: noCierra.queHacer }, { status: noCierra.status });
    }

    // ── LA RESOLUCIÓN ES LA DE LA PANTALLA, NO UNA PARECIDA ──────────────
    //
    // La línea sola, con `analizarLineas`: la misma función y los mismos datos
    // que la pantalla (ver `analizarElRenglon`).
    const { detallesDelPedido, contexto } = await cargarElPedidoYElProveedor(prisma, {
      grupoId,
      localId,
      pedidoId: linea.comprobante.pedidoId,
      proveedorId: linea.comprobante.proveedor.id,
    });
    const porProductoLocal = await productosDeLasFilas(prisma, [linea]);
    const analizada = analizarElRenglon({ linea, contexto, detallesDelPedido, porProductoLocal });

    // El precio se recalcula acá y no se acepta lo que llegó en el pedido: el
    // número que se escribe no puede venir del cliente. Lo único que agrega
    // es la unidad que una persona haya elegido mirando la factura, que se
    // guarda en el renglón y en los del mismo producto de la entrega.
    const hermanos = await hermanosDelRenglon(prisma, linea);
    await guardarLaUnidadElegida(prisma, { linea, unidad: body?.unidad, hermanos });

    // La MISMA conciliación que dibuja la pantalla, cargada después de guardar
    // la unidad elegida.
    const conciliacion = linea.comprobante.pedidoId
      ? await cargarConciliacion(prisma, { grupoId, localId, pedidoId: linea.comprobante.pedidoId })
      : null;

    const { rechazo, plan } = planDeAceptacion({ linea, decisionPedida, analizada, contexto, conciliacion, papelDeHoy });
    if (rechazo) {
      const { status, ...resto } = rechazo;
      return NextResponse.json({ ok: false, ...resto }, { status });
    }

    // ── DEJAR EL PROPIO NO ESCRIBE NINGÚN COSTO ─────────────────────────
    if (plan.decision === DECISION_DE_PRECIO.DEJA_EL_MIO) {
      await escribirAceptacion(prisma, plan, { grupoId, hermanos, usuarioId: session?.id ?? null });
      return NextResponse.json({
        ok: true,
        lineaId: linea.id,
        decision: DECISION_DE_PRECIO.DEJA_EL_MIO,
        producto: plan.base?.nombre ?? null,
        queHacer:
          "Queda tu costo. No se vuelve a preguntar mientras la factura traiga el mismo precio " +
          "contra el mismo costo tuyo.",
      });
    }

    // El precio, la línea del pedido y la decisión entran juntos.
    const resultado = await prisma.$transaction((tx) =>
      escribirAceptacion(tx, plan, { grupoId, hermanos, usuarioId: session?.id ?? null })
    );

    return NextResponse.json({
      ok: true,
      lineaId: linea.id,
      producto: plan.base?.nombre ?? null,
      precioAnterior: resultado.anterior,
      precioNuevo: resultado.nuevo,
      queHacer:
        "Precio aceptado y escrito en el pedido. El costo del producto se actualiza " +
        "cuando recibas la mercadería, con la regla de siempre.",
    });
  } catch (err) {
    console.error("Error comprobantes/aceptar-precio:", err);
    return NextResponse.json({ ok: false, error: errorInesperado({
        operacion: "aceptar el precio",
        quedo: "Puede que el precio haya quedado escrito en el pedido: fijate en el pedido antes de aceptarlo de nuevo.",
      }) }, { status: 500 });
  }
}
