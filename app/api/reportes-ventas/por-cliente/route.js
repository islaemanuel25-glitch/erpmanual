// app/api/reportes-ventas/por-cliente/route.js
//
// Vista de reportes AGRUPADA POR CLIENTE. Mismo scope que `listado` y las
// MISMAS ventas que el resumen: el `where` es `whereVentasDelPeriodo`, así que
// el total de la vista es el total bruto del resumen. Agrupa por clienteId
// (null → "Consumidor final"). NO fusiona tickets ni modifica ventas.
//
// ── HASTA EL 2026-12-03 CORTABA EN 5000 VENTAS SIN AVISAR ───────────────────
//
// Traía las ventas del período con `take: 5000` y las agrupaba en JS: con
// 11.396 ventas mostraba "5000 tickets" y un total que no era el de todas.
// Devolvía `truncado`, pero la pantalla no lo leía. Ahora los totales por
// cliente se calculan EN LA BASE (`groupBy` por cliente), sin tope, y los
// tickets de un cliente se piden recién cuando se abre su tarjeta.
//
// Dos formas:
//
//   Sin `cliente` → la lista:
//     { ok, orden, clientes: [{ clienteId, nombre, documento, tickets,
//         totalAcumulado, ultimaCompra }], totales: { clientes, tickets, total } }
//
//   Con `cliente` (el id, o `cf` para consumidor final) → una tarjeta abierta:
//     { ok, cliente: { clienteId, tickets, unidadesTotales,
//         pagos: [{ medio, label, monto }], ventas: [...los más recientes],
//         ticketsMostrados } }
//   Unidades y pagos son de TODAS sus ventas del período; los tickets que viajan
//   son los `LIMITE_TICKETS` más recientes, y `ticketsMostrados` dice cuántos.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveVistaOperativa, getGrupoIdDeLocal } from "@/lib/grupos";
import { getContextoActivo } from "@/lib/contexto";
import { tendersParaAgregar, MEDIO_LABEL } from "@/lib/pos-ventas/pagos";
import { whereVentasDelPeriodo } from "@/lib/reportes-ventas/resumenVentas";

const ORDENES = new Set(["total_desc", "total_asc", "tickets_desc", "reciente", "nombre_asc"]);
// Cuántos tickets viajan al abrir la tarjeta de un cliente. La tarjeta dice
// cuántos son en total: no es un corte silencioso.
const LIMITE_TICKETS = 100;

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });

    const perm = checkPerm(session, "reportes.ver");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { searchParams } = req.nextUrl;
    const fechaDesde = searchParams.get("fechaDesde");
    const fechaHasta = searchParams.get("fechaHasta");
    const localIdParam = searchParams.get("localId");
    const formaPagoParam = searchParams.get("formaPago");
    const ordenParam = searchParams.get("orden");
    const clienteParam = searchParams.get("cliente");
    const orden = ORDENES.has(ordenParam) ? ordenParam : "total_desc";

    if (!fechaDesde || !fechaHasta) {
      return NextResponse.json({ ok: false, error: "Fechas requeridas" }, { status: 400 });
    }

    // Scope estricto por ubicación (idéntico a `listado`).
    let localId;
    const qLocal = Number(localIdParam) || 0;
    if (!session.esAdmin) {
      const propio = Number(session.localId) || 0;
      if (!propio) return NextResponse.json({ ok: false, error: "Sin alcance autorizado." }, { status: 403 });
      if (qLocal && qLocal !== propio) return NextResponse.json({ ok: false, error: "Local fuera de tu alcance." }, { status: 403 });
      localId = propio;
    } else if (qLocal) {
      const gLocal = await getGrupoIdDeLocal(qLocal);
      let grupoEfectivo = Number(session.grupoId) || 0;
      if (!grupoEfectivo) {
        const ctx = getContextoActivo(req, session);
        if (ctx?.localId) grupoEfectivo = (await getGrupoIdDeLocal(ctx.localId)) || 0;
      }
      if (!grupoEfectivo || !gLocal || gLocal !== grupoEfectivo) {
        return NextResponse.json({ ok: false, error: "Local fuera de tu grupo activo." }, { status: 403 });
      }
      localId = qLocal;
    } else {
      const vista = await resolveVistaOperativa(req);
      if (vista.error) return NextResponse.json({ ok: false, error: vista.error, needsContexto: vista.needsContexto }, { status: vista.status });
      localId = vista.modo === "GLOBAL" ? { in: vista.localIds } : vista.localId;
    }

    // Las mismas ventas que el resumen: período en hora Argentina, solo
    // comerciales, y la forma de pago con el mismo criterio (una mixta entra en
    // cada uno de sus medios). Antes filtraba por la columna `formaPago`.
    const periodo = { fechaDesde, fechaHasta, localId, formaPago: formaPagoParam };

    if (clienteParam != null) return tarjetaDeCliente(periodo, clienteParam);

    const grupos = await prisma.venta.groupBy({
      by: ["clienteId"],
      where: whereVentasDelPeriodo(periodo),
      _count: { _all: true },
      _sum: { total: true },
      _max: { fecha: true },
    });
    const ids = grupos.map((g) => g.clienteId).filter((id) => id != null);
    const fichas = ids.length
      ? await prisma.cliente.findMany({ where: { id: { in: ids } }, select: { id: true, nombre: true, documento: true } })
      : [];
    const fichaDe = new Map(fichas.map((f) => [f.id, f]));

    // Mismo nombre + distinto id = grupos SEPARADOS (la clave es el id).
    const clientes = grupos.map((g) => ({
      clienteId: g.clienteId ?? null,
      nombre: g.clienteId == null ? "Consumidor final" : fichaDe.get(g.clienteId)?.nombre ?? "Consumidor final",
      documento: g.clienteId == null ? null : fichaDe.get(g.clienteId)?.documento ?? null,
      tickets: g._count._all,
      totalAcumulado: Number(g._sum.total || 0).toFixed(2),
      ultimaCompra: g._max.fecha,
    }));

    const cmp = {
      total_desc: (a, b) => Number(b.totalAcumulado) - Number(a.totalAcumulado),
      total_asc: (a, b) => Number(a.totalAcumulado) - Number(b.totalAcumulado),
      tickets_desc: (a, b) => b.tickets - a.tickets,
      reciente: (a, b) => new Date(b.ultimaCompra) - new Date(a.ultimaCompra),
      nombre_asc: (a, b) => String(a.nombre).localeCompare(String(b.nombre), "es", { sensitivity: "base" }),
    }[orden];
    clientes.sort(cmp);

    // El total se suma como lo suma el resumen (`resumirVentas`), así los dos
    // dicen el mismo número para el mismo período.
    const totales = {
      clientes: clientes.length,
      tickets: clientes.reduce((s, c) => s + c.tickets, 0),
      total: grupos.reduce((s, g) => s + Number(g._sum.total || 0), 0).toFixed(2),
    };

    return NextResponse.json({ ok: true, orden, clientes, totales });
  } catch (error) {
    console.error("Error en reportes por-cliente:", error);
    return NextResponse.json({ ok: false, error: "No se pudo armar la vista por cliente." }, { status: 500 });
  }
}

// La tarjeta abierta de un cliente: unidades y pagos de todas sus ventas del
// período, y sus tickets más recientes.
async function tarjetaDeCliente(periodo, clienteParam) {
  const clienteId = clienteParam === "cf" ? null : Number(clienteParam);
  if (clienteParam !== "cf" && !(Number.isInteger(clienteId) && clienteId > 0)) {
    return NextResponse.json({ ok: false, error: "Cliente inválido." }, { status: 400 });
  }

  const [ventas, unidades] = await Promise.all([
    prisma.venta.findMany({
      where: { AND: [whereVentasDelPeriodo(periodo), { clienteId }] },
      orderBy: { fecha: "desc" },
      select: {
        id: true, numero: true, fecha: true, total: true, formaPago: true, esFiado: true,
        comisionBancaria: true, netoRecibido: true,
        pagos: { select: { medio: true, monto: true, comision: true, neto: true } },
      },
    }),
    prisma.ventaDetalle.aggregate({ where: { venta: { AND: [whereVentasDelPeriodo(periodo), { clienteId }] } }, _sum: { cantidad: true } }),
  ]);

  // Los pagos, con el mismo reparto que el resto de los reportes: una venta
  // vieja sin filas de pago cuenta por su forma de pago.
  const pagosMap = new Map();
  for (const v of ventas) {
    for (const t of tendersParaAgregar(v)) pagosMap.set(t.medio, (pagosMap.get(t.medio) || 0) + (Number(t.monto) || 0));
  }
  const mostrados = ventas.slice(0, LIMITE_TICKETS);

  return NextResponse.json({
    ok: true,
    cliente: {
      clienteId,
      tickets: ventas.length,
      unidadesTotales: Math.round((Number(unidades._sum.cantidad || 0) + Number.EPSILON) * 1000) / 1000,
      pagos: [...pagosMap.entries()].map(([medio, monto]) => ({ medio, label: MEDIO_LABEL[medio] || medio, monto: monto.toFixed(2) })),
      ventas: mostrados.map((v) => ({
        id: v.id, numero: v.numero, fecha: v.fecha,
        total: Number(v.total).toFixed(2), estado: v.esFiado ? "fiado" : "cobrado", formaPago: v.formaPago,
      })),
      ticketsMostrados: mostrados.length,
    },
  });
}
