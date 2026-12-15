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
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { aceptarPrecioDelRenglon } from "@/lib/compras-proveedor/comprobante/aceptarPrecioServer";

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
    // Todo lo que decide —el renglón aunque el papel se haya releído, el papel
    // que no cierra, la resolución de la pantalla, la conciliación que controla
    // y la escritura— está en `aceptarPrecioDelRenglon`, que también usa
    // "✓ Coincide" por `marcar-revisada`.
    const { status, cuerpo } = await aceptarPrecioDelRenglon(prisma, {
      grupoId,
      localId,
      usuarioId: session?.id ?? null,
      body,
    });
    return NextResponse.json(cuerpo, { status });
  } catch (err) {
    console.error("Error comprobantes/aceptar-precio:", err);
    return NextResponse.json({ ok: false, error: errorInesperado({
        operacion: "aceptar el precio",
        quedo: "Puede que el precio haya quedado escrito en el pedido: fijate en el pedido antes de aceptarlo de nuevo.",
      }) }, { status: 500 });
  }
}
