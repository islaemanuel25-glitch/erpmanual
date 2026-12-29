import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { precioDesdeMargen } from "@/lib/precios/precioDesdeMargen";
import { ventaConCostoNuevo } from "@/lib/precios/renglonesDeActualizacion";
import { SELECT_REGLA } from "@/lib/precios/reglaDeLaUbicacion";
import { recargosDelDeposito } from "@/lib/precios/filaDelDeposito";
import { redondear100 } from "@/lib/precios/redondeo";
import { antesEnLaUbicacion, operaEnUnLocal } from "@/lib/precios/antesEnLaUbicacion";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";

function toNumber(value) {
  const n = Number(value);
  return Number.isNaN(n) ? null : n;
}

function normalizedText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function parsePastedRows(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  return lines.map((line) => {
    const [codigo, nombre, costo, venta] = line
      .split(/[|;\t]/)
      .map((t) => t?.trim() || "");
    return {
      codigo_barra: codigo || null,
      nombre: nombre || null,
      costoNuevo: toNumber(costo),
      ventaNueva: toNumber(venta),
    };
  });
}

function applyIncrease(base, increase) {
  let next = base;
  if (increase?.kind === "PCT") next = base * (1 + Number(increase.value || 0) / 100);
  if (increase?.kind === "ABS") next = base + Number(increase.value || 0);
  return next;
}

function ruleMatches(producto, rule) {
  const match = rule?.match || {};
  if (match?.categoriaId && Number(match.categoriaId) !== Number(producto.categoria_id)) return false;
  if (match?.nombreIncludes) {
    const n = normalizedText(producto.nombre);
    if (!n.includes(normalizedText(match.nombreIncludes))) return false;
  }
  return true;
}

function buildAlerts({ costoAnterior, costoNuevo, ventaAnterior, ventaNueva }) {
  const alertas = [];
  if (costoNuevo <= 0 || ventaNueva <= 0) alertas.push("precio_en_0");
  if (costoNuevo < costoAnterior || ventaNueva < ventaAnterior) alertas.push("baja");

  const costoDelta = costoAnterior ? Math.abs((costoNuevo - costoAnterior) / costoAnterior) : 0;
  const ventaDelta = ventaAnterior ? Math.abs((ventaNueva - ventaAnterior) / ventaAnterior) : 0;

  if (costoDelta >= 0.4 || ventaDelta >= 0.4) alertas.push("cambio_raro");
  return alertas;
}

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    }

    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json();
    
    // Alcance seguro. Admin: usa su grupo activo (cookie). No-admin: se deriva de la
    // sesión y un body.localId ajeno se rechaza (→403), NO se ejecuta sobre otro grupo.
    //
    // La ubicación que opera se resuelve igual que en `apply` (`resolveScope`):
    // en un local, el "antes" es el precio de ESE local (`antesEnLaUbicacion`).
    // Un admin sin ubicación elegida previsualiza sobre la ficha, como siempre.
    const scope = await resolveScope(req, { explicitLocalId: body?.localId });
    let grupoId = Number(session.grupoId) || 0;
    if (scope.error && (!grupoId || body?.localId)) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto },
        { status: scope.status }
      );
    }
    if (!grupoId) grupoId = scope.grupoId;

    if (!grupoId) {
      return NextResponse.json(
        { ok: false, error: "Seleccioná un grupo activo para trabajar." },
        { status: 400 }
      );
    }
    const localId = scope.error ? null : scope.localId;
    const enLocal = localId ? operaEnUnLocal(localId, await getDepositoIdDeGrupo(grupoId)) : false;
    // La fila del local, solo en un local: es lo que lee `antesEnLaUbicacion`.
    const filaDelLocal = enLocal
      ? { locales: { where: { localId }, take: 1, select: { precio_costo: true, precio_venta: true, ...SELECT_REGLA } } }
      : {};
    const proveedorId = toNumber(body?.proveedorId);
    const pricingMode = body?.pricingMode;
    const metodo = body?.metodo || "AUMENTO";

    // ══════════════════════════════════════════════════════
    // MARGEN_MASIVO: rama separada (proveedorId opcional via filtros)
    // ══════════════════════════════════════════════════════
    if (metodo === "MARGEN_MASIVO") {
      return await handleMargenMasivoPreview({ body, grupoId, enLocal, filaDelLocal });
    }

    // Validación dura (evita proveedorId 0 / null)
    if (proveedorId == null || proveedorId <= 0) {
      return NextResponse.json(
        { ok: false, error: "Seleccioná un proveedor válido." },
        { status: 400 }
      );
    }

    if (!["KEEP_VENTA", "RECALC_BY_MARGIN", "SET_VENTA"].includes(pricingMode)) {
      return NextResponse.json({ ok: false, error: "pricingMode inválido" }, { status: 400 });
    }

    if (!["AUMENTO", "REGLAS", "PEGADO", "MANUAL"].includes(metodo)) {
      return NextResponse.json({ ok: false, error: "metodo inválido" }, { status: 400 });
    }

    const productos = await prisma.productoBase.findMany({
      where: {
        grupoId,
        proveedor_id: proveedorId,
      },
      select: {
        id: true,
        nombre: true,
        codigo_barra: true,
        categoria_id: true,
        precio_costo: true,
        precio_venta: true,
        margen: true,
        es_combo: true,
        modalidad: true,
        redondeo_100: true,
        unidad_medida: true,
        factor_pack: true,
        ...filaDelLocal,
      },
      orderBy: { id: "asc" },
    });

    // ✅ UX: mensaje útil si no hay productos (normalmente es data)
    if (!productos.length) {
      const proveedor = await prisma.proveedor.findFirst({
        where: { id: proveedorId },
        select: { id: true, nombre: true },
      });

      // Chequeos rápidos de diagnóstico (sin romper performance: son 2 count)
      const totalProveedorEnDB = await prisma.productoBase.count({
        where: { proveedor_id: proveedorId },
      });

      const totalGrupoEnDB = await prisma.productoBase.count({
        where: { grupoId },
      });

      const proveedorLabel = proveedor?.nombre ? `${proveedor.nombre} (#${proveedorId})` : `#${proveedorId}`;

      let hint = `No se encontraron productos para el proveedor ${proveedorLabel} en este grupo.`;

      // Si hay productos con ese proveedor en DB, pero no en tu grupo => problema grupoId
      if (totalProveedorEnDB > 0) {
        hint += ` Hay ${totalProveedorEnDB} productos en la DB con proveedor_id=${proveedorId}, pero ninguno coincide con tu grupoId=${grupoId}.`;
      } else {
        // Si no hay ninguno en DB con ese proveedor => proveedor_id no asignado a productos
        hint += ` No hay productos en la DB con proveedor_id=${proveedorId}. Probablemente falta asignar proveedor a los productos.`;
      }

      // Contexto extra: si tu grupo tiene productos en general
      hint += ` (Productos en tu grupoId=${grupoId}: ${totalGrupoEnDB}).`;

      return NextResponse.json({
        ok: true,
        items: [],
        summary: { total: 0, metodo, pricingMode },
        alertas: { criticas: 0, advertencias: 0 },
        hint, // <- esto lo podés mostrar en UI si querés
      });
    }

    const manualMap = new Map(
      (Array.isArray(body?.manualEdits) ? body.manualEdits : []).map((it) => [
        Number(it.productoBaseId),
        it,
      ])
    );
    const rules = Array.isArray(body?.rules) ? body.rules : [];
    const pastedRows = metodo === "PEGADO" ? parsePastedRows(body?.pastedText) : [];

    const pastedByBarcode = new Map();
    const pastedByName = new Map();
    for (const row of pastedRows) {
      if (row.codigo_barra) pastedByBarcode.set(row.codigo_barra, row);
      if (row.nombre) pastedByName.set(normalizedText(row.nombre), row);
    }

    const recargos = await recargosDelDeposito(prisma, { grupoId, baseIds: productos.map((p) => p.id) });

    const items = productos.map((p) => {
      // En un local, el costo, la venta y la regla que vale en ESE local.
      const antes = antesEnLaUbicacion(p, { enLocal, delDeposito: recargos.get(p.id) ?? null });
      const regla = {
        margen: antes.margen !== null ? Number(antes.margen) : null,
        reglaPrecio: antes.reglaPrecio,
        recargoFijoUnidad: antes.recargoFijoUnidad !== null ? Number(antes.recargoFijoUnidad) : null,
        redondeo100: p.redondeo_100 === true,
        unidadMedida: p.unidad_medida,
        factorPack: p.factor_pack,
      };
      const costoAnterior = antes.costo;
      const ventaAnterior = antes.venta;
      let costoNuevo = costoAnterior;
      let ventaNueva = ventaAnterior;

      if (metodo === "AUMENTO") {
        costoNuevo = applyIncrease(costoAnterior, body?.increase);
      }

      if (metodo === "REGLAS") {
        for (const rule of rules) {
          if (ruleMatches(p, rule)) {
            costoNuevo = applyIncrease(costoNuevo, rule?.increase);
            if (pricingMode === "SET_VENTA" && toNumber(rule?.setVenta) !== null) {
              ventaNueva = Number(rule.setVenta);
            }
          }
        }
      }

      if (metodo === "PEGADO") {
        const byBarcode = p.codigo_barra ? pastedByBarcode.get(p.codigo_barra) : null;
        const byName = pastedByName.get(normalizedText(p.nombre));
        const match = byBarcode || byName;
        if (match) {
          if (match.costoNuevo !== null) costoNuevo = Number(match.costoNuevo);
          if (pricingMode === "SET_VENTA" && match.ventaNueva !== null) {
            ventaNueva = Number(match.ventaNueva);
          }
        }
      }

      if (metodo === "MANUAL") {
        const row = manualMap.get(Number(p.id));
        if (row) {
          if (toNumber(row.costoNuevo) !== null) costoNuevo = Number(row.costoNuevo);
          if (pricingMode === "SET_VENTA" && toNumber(row.ventaNueva) !== null) {
            ventaNueva = Number(row.ventaNueva);
          }
        }
      }

      if (pricingMode === "RECALC_BY_MARGIN") {
        // Única fórmula del ERP, desde la regla CONFIGURADA. Antes un margen
        // ausente se leía como 0 y proponía venta = costo, borrando el precio.
        // Sin margen no hay regla automática: la venta anterior se respeta.
        ventaNueva = ventaConCostoNuevo(regla, { costo: costoNuevo, ventaActual: ventaAnterior });
      } else if (pricingMode === "SET_VENTA" && p.redondeo_100) {
        // El precio puesto a mano se redondea; RECALC ya salió redondeado de la
        // regla y KEEP_VENTA no mueve ningún precio.
        ventaNueva = redondear100(ventaNueva);
      }

      const alertas = buildAlerts({ costoAnterior, costoNuevo, ventaAnterior, ventaNueva });

      return {
        productoBaseId: p.id,
        nombre: p.nombre,
        codigoBarra: p.codigo_barra || null,
        // La regla, el redondeo y la escala de estos importes (por bulto en un pack
        // o un cajón): con eso la pantalla calcula la venta, y el MCP los muestra
        // también por unidad.
        ...regla,
        costoAnterior,
        costoNuevo,
        ventaAnterior,
        ventaNueva,
        alertas,
      };
    });

    const criticas = items.filter((it) => it.alertas.includes("precio_en_0")).length;
    const advertencias = items.filter((it) => it.alertas.length > 0).length;

    return NextResponse.json({
      ok: true,
      items,
      summary: { total: items.length, metodo, pricingMode },
      alertas: { criticas, advertencias },
    });
  } catch (e) {
    console.error("ERROR productos/precios/preview:", e);
    return NextResponse.json({ ok: false, error: "Error interno" }, { status: 500 });
  }
}

// ══════════════════════════════════════════════════════
// Preview para MARGEN_MASIVO
// ══════════════════════════════════════════════════════
async function handleMargenMasivoPreview({ body, grupoId, enLocal, filaDelLocal }) {
  const margenPorcentaje = toNumber(body?.margenPorcentaje);
  if (margenPorcentaje === null || margenPorcentaje <= -100) {
    return NextResponse.json(
      { ok: false, error: "margenPorcentaje inválido" },
      { status: 400 }
    );
  }

  const redondeo = body?.redondeo === "CIEN_ARRIBA" ? "CIEN_ARRIBA" : "NINGUNO";
  const soloDondeVentaIgualCosto = body?.soloDondeVentaIgualCosto !== false;
  const forzar = body?.forzar === true;
  const filtros = body?.filtros || {};

  const where = { grupoId, activo: true };
  const filtroCategoriaId = toNumber(filtros.categoriaId);
  if (filtroCategoriaId && filtroCategoriaId > 0) where.categoria_id = filtroCategoriaId;
  const filtroProveedorId = toNumber(filtros.proveedorId);
  if (filtroProveedorId && filtroProveedorId > 0) where.proveedor_id = filtroProveedorId;
  if (filtros.creadosDesde) {
    const desde = new Date(filtros.creadosDesde);
    if (!Number.isNaN(desde.getTime())) where.createdAt = { gte: desde };
  }

  const productos = await prisma.productoBase.findMany({
    where,
    select: {
      id: true,
      nombre: true,
      codigo_barra: true,
      precio_costo: true,
      precio_venta: true,
      unidad_medida: true,
      factor_pack: true,
      ...filaDelLocal,
    },
    orderBy: { id: "asc" },
  });

  let ignoradosCostoCero = 0;
  let ignoradosPrecioModificado = 0;
  const items = [];

  for (const p of productos) {
    // En un local, el costo y la venta de ESE local.
    const antes = antesEnLaUbicacion(p, { enLocal });
    const precioCosto = antes.costo;
    const ventaActual = antes.venta;

    if (!Number.isFinite(precioCosto) || precioCosto <= 0) {
      ignoradosCostoCero += 1;
      continue;
    }

    const ventaIgualCosto = Math.abs(ventaActual - precioCosto) < 0.01;
    if (soloDondeVentaIgualCosto && !forzar && !ventaIgualCosto) {
      ignoradosPrecioModificado += 1;
      continue;
    }

    // Margen masivo: el margen lo tipea el usuario en esta corrida (no sale de
    // la ficha), pero el precio se arma con la misma fórmula que todo el resto.
    const calculo = precioDesdeMargen({
      costo: precioCosto,
      margenConfigurado: margenPorcentaje,
      redondeo100: redondeo === "CIEN_ARRIBA",
    });
    let ventaNueva = calculo.precioFinal;
    ventaNueva = Math.round(ventaNueva * 100) / 100;

    items.push({
      productoBaseId: p.id,
      nombre: p.nombre,
      codigoBarra: p.codigo_barra || null,
      precioCosto,
      ventaAnterior: ventaActual,
      ventaNueva,
      diferencia: Math.round((ventaNueva - ventaActual) * 100) / 100,
      estado: ventaIgualCosto ? "inicial" : forzar ? "forzado" : "aplicar",
      unidadMedida: p.unidad_medida,
      factorPack: p.factor_pack,
    });
  }

  return NextResponse.json({
    ok: true,
    items,
    summary: {
      encontrados: productos.length,
      aActualizar: items.length,
      ignoradosPrecioModificado,
      ignoradosCostoCero,
      metodo: "MARGEN_MASIVO",
      margenPorcentaje,
      redondeo,
      soloDondeVentaIgualCosto,
      forzar,
    },
    alertas: { criticas: 0, advertencias: 0 },
  });
}
