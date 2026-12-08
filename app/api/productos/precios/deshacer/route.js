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
// ── EL POST: ESCRIBIR LO QUE VUELVE, UN PRODUCTO POR VEZ ──────────────────
//
// Hasta la auditoría sobre 10530898 los valores los escribía el editor de
// producto y este POST solo volvía a NULL lo que heredaba. El editor, usado
// por la dueña de la ficha, reenvía el costo y `propagarCostoALocales`
// reescribe TODAS las ubicaciones: un local que después del cambio se había
// puesto su propio precio lo perdía, y uno creado después que heredaba quedaba
// con valores fijos. Ahora el POST escribe cada fila —la ficha y cada
// ubicación— con el valor que guardó la historia, NULL incluido, y nada más
// (la regla, en `restauracionDeVersiones`).
//
// No recibe valores: la operación, el producto y la huella de lo que se vio en
// la vista previa (`esperado`). En su transacción bloquea la ficha, recalcula
// el plan de ese producto y, si no es el que se vio, no escribe (409). Y solo
// lo acepta dentro del deshacer del chat —el pedido trae el origen MCP y una
// operación `deshacer:…` en su contexto—: la pantalla no tiene un deshacer y
// no se le abre uno por acá.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { getStore } from "@/lib/auditoria/contexto";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ORIGEN_PRECIO, declararContextoDePrecio, esOperacionDeshacer } from "@/lib/precios/contextoDePrecio";
import { FORMA_OPERACION_PEDIDA, huellaDeUnItem, planDelDeshacer } from "@/lib/precios/historialDePrecios";

export const ERROR_HERENCIA_SOLO_DESDE_EL_DESHACER =
  "Volver atrás un cambio de precio por acá solo lo hace el deshacer del chat (deshacer_cambio_precio).";

export const ERROR_PLAN_CAMBIO = "El producto cambió desde la previsualización: no se deshizo. Previsualizá de nuevo.";

export const ERROR_OPERACION_INVALIDA =
  "Falta el cambio a deshacer: la operación que muestra el historial de precios (por ejemplo masivo:12 o editor:…).";
export const ERROR_OPERACION_NO_ENCONTRADA = "No hay ningún cambio de costo o precio con esa operación en tu empresa.";

// Un cambio de presentación (`presentacion:…`) reescribe costos y precios
// JUNTO con el factor: volver solo los precios dejaría el unitario mal. Se
// deshace entero con su herramienta (2026-12-08).
export const ERROR_ES_CAMBIO_DE_PRESENTACION =
  "Ese cambio es un cambio de presentación (factor del pack): los precios volvieron junto con el factor y se deshacen juntos, con deshacer_cambio_presentacion y la operación presentacion:N de la Bitácora.";
const esDePresentacion = (operacion) => operacion.startsWith("presentacion:");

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
    if (esDePresentacion(operacion)) return NextResponse.json({ ok: false, error: ERROR_ES_CAMBIO_DE_PRESENTACION }, { status: 400 });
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
    if (esDePresentacion(operacion)) return NextResponse.json({ ok: false, error: ERROR_ES_CAMBIO_DE_PRESENTACION }, { status: 400 });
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

    const esperado = body?.esperado === undefined ? undefined : JSON.stringify(body.esperado);

    // Leer y escribir en la misma transacción, con la ficha bloqueada: lo que
    // se escribe es lo que la historia dice en ese momento.
    const r = await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "ProductoBase" WHERE id = ${productoBaseId} FOR UPDATE`;
        const plan = await planDelDeshacer(tx, { operacion, grupoId: scope.grupoId, localId, depositoLocalId, productoBaseIds: [productoBaseId] });
        if (!plan.encontrada) return { status: 404, error: ERROR_OPERACION_NO_ENCONTRADA };
        const item = plan.items.find((i) => i.productoId === productoBaseId);
        if (!item) {
          const s = plan.salteados.find((x) => x.productoId === productoBaseId);
          return { status: 409, error: s?.texto ?? ERROR_PLAN_CAMBIO };
        }
        if (esperado !== undefined && JSON.stringify(huellaDeUnItem(item)) !== esperado) return { status: 409, error: ERROR_PLAN_CAMBIO };

        await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.DESHACER_CAMBIO_PRECIO });
        await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.DESHACER, operacion: deshacer, usuarioId: session.id });
        if (Object.keys(item.base.data).length) await tx.productoBase.update({ where: { id: productoBaseId }, data: item.base.data });
        for (const u of item.ubicaciones) {
          if (Object.keys(u.data).length) await tx.productoLocal.update({ where: { id: u.productoLocalId }, data: u.data });
        }
        return {
          status: 200,
          item,
          restauradas: item.ubicaciones
            .filter((u) => u.vuelveAHeredar.length)
            .map((u) => ({ localId: u.localId, vuelvenAHeredar: u.vuelveAHeredar })),
        };
      },
      { timeout: 30000 }
    );
    if (r.status !== 200) return NextResponse.json({ ok: false, error: r.error }, { status: r.status });
    return NextResponse.json({
      ok: true,
      productoId: productoBaseId,
      antes: r.item.actual,
      ahora: r.item.vuelveA,
      ubicaciones: r.item.ubicaciones.map((u) => ({ localId: u.localId, local: u.local, antes: u.ahora, ahora: u.vuelveA })),
      conservan: r.item.conservan,
      restauradas: r.restauradas,
    });
  } catch (e) {
    console.error("[productos/precios/deshacer POST]", e);
    return NextResponse.json({ ok: false, error: `No se pudo deshacer el cambio de precio: ${e.message}` }, { status: 500 });
  }
}
