// app/api/productos/precios/deshacer/route.js
//
// QUÉ PASARÍA SI SE DESHACE UN CAMBIO DE COSTO O PRECIO (tanda 10 del
// relevamiento, 2026-12-06). Solo lee.
//
// El cambio es una operación del historial (`editor:…` para uno suelto,
// `masivo:<id>` para una Actualización de precios entera, `lista:<id>`,
// `deshacer:…`). El plan es de la ubicación que opera: producto por producto,
// el costo y el precio actuales, a los que vuelven, y los que no se deshacen
// porque alguien los tocó después (`planDelDeshacer`).
//
// La escritura de los VALORES no está acá. La hace `deshacer_cambio_precio`
// del MCP por la ruta de editar producto, producto por producto, como la
// pantalla: con el margen, el redondeo a 100, la regla de la ubicación y la
// propiedad del costo de esa ruta. Por eso esta ruta pide el permiso de editar
// productos: es el que va a exigir esa escritura.
//
// ── EL POST: VOLVER A HEREDAR DE LA FICHA ─────────────────────────────────
//
// Lo único que el editor no puede volver es el NULL de una ubicación que
// heredaba de la ficha (para el editor NULL es "no cambiar"). El POST lo hace,
// DESPUÉS del editor y para un producto: recalcula acá, con la historia, qué
// campos heredaban antes de la operación y siguen sin cambio posterior
// (`herenciaParaRestaurar`) y los vuelve a NULL. No recibe valores: solo la
// operación y el producto. Y solo lo acepta dentro del deshacer del chat —el
// pedido trae el origen MCP y una operación `deshacer:…` en su contexto, como
// el editor (`contextoDelEditor`)—: la pantalla no tiene un "volver a heredar"
// y no se le abre uno por acá.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { getStore } from "@/lib/auditoria/contexto";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ORIGEN_PRECIO, declararContextoDePrecio, esOperacionDeshacer } from "@/lib/precios/contextoDePrecio";
import { FORMA_OPERACION_PEDIDA, herenciaParaRestaurar, planDelDeshacer } from "@/lib/precios/historialDePrecios";

export const ERROR_HERENCIA_SOLO_DESDE_EL_DESHACER =
  "Volver a heredar de la ficha solo lo hace el deshacer de un cambio de precio (deshacer_cambio_precio).";

export const ERROR_OPERACION_INVALIDA =
  "Falta el cambio a deshacer: la operación que muestra el historial de precios (por ejemplo masivo:12 o editor:…).";
export const ERROR_OPERACION_NO_ENCONTRADA = "No hay ningún cambio de costo o precio con esa operación en tu empresa.";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const url = new URL(req.url);
    const operacion = String(url.searchParams.get("operacion") || "").trim();
    if (!FORMA_OPERACION_PEDIDA.test(operacion)) {
      return NextResponse.json({ ok: false, error: ERROR_OPERACION_INVALIDA }, { status: 400 });
    }
    const scope = await resolveScope(req, { explicitLocalId: url.searchParams.get("localId") });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, needsContexto: scope.needsContexto }, { status: scope.status });
    }
    const localId = Number(scope.localId);
    if (!Number.isInteger(localId) || localId <= 0) {
      return NextResponse.json({ ok: false, error: "Elegí la ubicación donde se deshace el cambio.", needsContexto: true }, { status: 409 });
    }

    const depositoLocalId = await getDepositoIdDeGrupo(scope.grupoId);
    const plan = await planDelDeshacer(prisma, { operacion, grupoId: scope.grupoId, localId, depositoLocalId });
    if (!plan.encontrada) return NextResponse.json({ ok: false, error: ERROR_OPERACION_NO_ENCONTRADA }, { status: 404 });
    return NextResponse.json({ ok: true, operacion, localId, ...plan });
  } catch (e) {
    console.error("[productos/precios/deshacer]", e);
    return NextResponse.json({ ok: false, error: `No se pudo armar el deshacer: ${e.message}` }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const store = getStore();
    const deshacer = store?.origen === ORIGEN_PRECIO.MCP && esOperacionDeshacer(store?.operacionDePrecio) ? store.operacionDePrecio : null;
    if (!deshacer) return NextResponse.json({ ok: false, error: ERROR_HERENCIA_SOLO_DESDE_EL_DESHACER }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const operacion = String(body?.operacion || "").trim();
    const productoBaseId = Number(body?.productoId);
    if (!FORMA_OPERACION_PEDIDA.test(operacion)) {
      return NextResponse.json({ ok: false, error: ERROR_OPERACION_INVALIDA }, { status: 400 });
    }
    if (!Number.isInteger(productoBaseId) || productoBaseId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta el producto." }, { status: 400 });
    }
    const scope = await resolveScope(req, { explicitLocalId: new URL(req.url).searchParams.get("localId") });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, needsContexto: scope.needsContexto }, { status: scope.status });
    }
    const localId = Number(scope.localId);
    if (!Number.isInteger(localId) || localId <= 0) {
      return NextResponse.json({ ok: false, error: "Elegí la ubicación donde se deshace el cambio.", needsContexto: true }, { status: 409 });
    }
    const depositoLocalId = await getDepositoIdDeGrupo(scope.grupoId);

    // Leer y escribir en la misma transacción: lo que se vuelve a NULL es lo
    // que la historia dice en ese momento.
    const restauradas = await prisma.$transaction(
      async (tx) => {
        const aRestaurar = await herenciaParaRestaurar(tx, { operacion, excluir: deshacer, productoBaseId, grupoId: scope.grupoId, localId, depositoLocalId });
        if (aRestaurar === null) return null;
        if (!aRestaurar.length) return [];
        await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.DESHACER_CAMBIO_PRECIO });
        await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.DESHACER, operacion: deshacer, usuarioId: session.id });
        for (const r of aRestaurar) await tx.productoLocal.update({ where: { id: r.productoLocalId }, data: r.data });
        return aRestaurar.map((r) => ({ localId: r.localId, vuelvenAHeredar: Object.keys(r.data) }));
      },
      { timeout: 30000 }
    );
    if (restauradas === null) return NextResponse.json({ ok: false, error: "El producto no existe en tu empresa." }, { status: 404 });
    return NextResponse.json({ ok: true, restauradas });
  } catch (e) {
    console.error("[productos/precios/deshacer POST]", e);
    return NextResponse.json({ ok: false, error: `No se pudo volver a heredar de la ficha: ${e.message}` }, { status: 500 });
  }
}
