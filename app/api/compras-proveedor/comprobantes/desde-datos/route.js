// app/api/compras-proveedor/comprobantes/desde-datos/route.js
//
// UNA FACTURA QUE LLEGA YA LEÍDA ENTRA AL MISMO CAMINO QUE UNA FOTO LEÍDA.
//
// La usa la herramienta `preparar_recepcion_factura` del MCP: la IA del cliente
// lee el papel y manda los renglones estructurados. Desde acá es la recepción
// por comprobante de siempre, DESPUÉS de la lectura con Gemini:
//
//   · `lecturaDesdeDatos` arma la lectura con la forma de la del lector;
//   · la puerta (`pasarPorLaPuerta`) la verifica;
//   · `guardarLaLectura` la guarda en el comprobante, con el control de
//     duplicado de la lectura;
//   · `procesarLoGuardado` la vincula con el motor de macheo y siembra el
//     pedido nacido de factura ("Llegó algo sin pedido"), SIN la consulta a la
//     IA (`conIa: false`): en este camino no se llama a Gemini nunca;
//   · `cargarConciliacion` dice cómo quedó cada renglón: el mismo análisis de
//     presentación, factor y precio que muestra Recibir mercadería.
//
// No mueve stock, ni costos, ni deudas, ni plata: deja la recepción PREPARADA.
// Todo eso pasa al confirmar, por `recibir/[id]`, como siempre.
//
// Dos modos. `soloVerificar: true` valida todo —proveedor, que la factura
// cierre, que la puerta la acepte, que no esté cargada— sin escribir nada: la
// herramienta lo usa antes de crear el pedido. Con `pedidoId` —un pedido nacido
// de factura, vacío, de este proveedor— guarda la factura en él.
//
// ── UN PAPEL SIN NÚMERO ─────────────────────────────────────────────────
//
// El número es opcional: hay presupuestos, remitos internos y compras
// informales sin numeración. Con número, la identidad es la de siempre
// (proveedor, tipo y número). Sin número, el campo queda VACÍO —nunca se
// inventa ni se completa uno— y lo que evita preparar dos veces el mismo papel
// es su huella (`huellaDelComprobante`), guardada en el comprobante. Misma
// huella todavía preparada: se devuelve esa. Ya confirmada: se rechaza como
// duplicado. `esOtraCompra: true` —solo si el usuario confirmó que es otra
// compra con el mismo contenido— la deja entrar como nueva.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { pasarPorLaPuerta, ESTADO } from "@/lib/compras-proveedor/comprobante/lector/puerta";
import { comprobanteConLaMismaIdentidad, textoDeDuplicado } from "@/lib/compras-proveedor/comprobante/facturaRepetida";
import { guardarLaLectura, procesarLoGuardado } from "@/lib/compras-proveedor/comprobante/guardarLaLectura";
import { cierreDeLosDatos, lecturaDesdeDatos } from "@/lib/compras-proveedor/comprobante/lecturaDesdeDatos";
import { huellaDelComprobante } from "@/lib/compras-proveedor/comprobante/huellaDelComprobante";
import { calcularVencimiento } from "@/lib/compras-proveedor/comprobante/retencionImagen";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { cargarConciliacion } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { decisionDeCostoSugerida } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { buscarProductoLocalPorCodigo } from "@/lib/productos/busquedaCodigoBarra";

/** Más de esto de diferencia contra el costo del ERP, el renglón queda marcado. */
export const DIFERENCIA_QUE_SE_MARCA_PCT = 10;

const no = (status, error, extra = {}) => NextResponse.json({ ok: false, error, ...extra }, { status });
const redondear = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10 ** d) / 10 ** d);

/** ¿La recepción de esta factura ya se confirmó? Entonces no se vuelve a preparar. */
const yaConfirmada = (comprobante, pedido) => comprobante?.confirmadoEn != null || pedido?.estado === "RECIBIDO";

/**
 * CÓMO QUEDÓ CADA RENGLÓN, para quien preparó la recepción: el producto, el
 * factor, las cantidades en unidades y en bultos, el costo por unidad y por
 * bulto, y la diferencia contra el costo del ERP. Sale de la conciliación, que
 * es lo que muestra Recibir mercadería: no hay un segundo cálculo.
 */
export function resumenDeLaRecepcion({ conciliacion, comprobanteId, porBarra = new Map() }) {
  // `analizados` son los papeles del pedido, cada uno con sus renglones ya analizados.
  const papel = (conciliacion?.analizados ?? []).find((c) => Number(c.id) === Number(comprobanteId));
  const lineas = [...(papel?.lineas ?? [])].sort((a, b) => a.orden - b.orden);
  return lineas.map((l) => {
    const unidad = l.unidad ?? null;
    const factorPack = Number(unidad?.factorPack) > 0 ? Number(unidad.factorPack) : null;
    const unidadesPorFacturada = Number(unidad?.unidadesPorFacturada) > 0 ? Number(unidad.unidadesPorFacturada) : null;
    const cantidad = l.cantidad != null ? Number(l.cantidad) : null;
    const unidades = cantidad != null && unidadesPorFacturada ? cantidad * unidadesPorFacturada : null;
    const costoPorBulto = l.precio?.precioAEscribir != null ? Number(l.precio.precioAEscribir) : null;
    const costoErp = l.precio?.costoAnterior != null ? Number(l.precio.costoAnterior) : null;
    const decision = decisionDeCostoSugerida({ papel: costoPorBulto, tuyo: costoErp, factorPack });
    const diferenciaPct = decision.diferenciaPct != null ? redondear(decision.diferenciaPct, 1) : null;
    const factorDudoso = l.productoBaseId != null && (unidad?.requiereDecision === true || unidad?.unidad === "NO_SE_PUEDE_DECIDIR");
    const barra = porBarra.get(l.orden) ?? null;

    const pendiente = [];
    if (l.productoBaseId == null) pendiente.push("SIN_PRODUCTO");
    if (factorDudoso) pendiente.push("FACTOR_DUDOSO");
    if (diferenciaPct != null && Math.abs(diferenciaPct) > DIFERENCIA_QUE_SE_MARCA_PCT) pendiente.push("DIFERENCIA_DE_COSTO");

    const candidatos = [
      ...(barra ? [{ productoId: barra.productoBaseId, nombre: barra.nombre, porque: "mismo código de barras" }] : []),
      ...(l.candidatos ?? []).map((c) => ({ productoId: c.productoBaseId, nombre: c.nombre ?? null })),
    ]
      .filter((c, i, todos) => c.productoId != null && todos.findIndex((o) => o.productoId === c.productoId) === i)
      .slice(0, 5);

    return {
      renglon: l.orden,
      lineaId: l.id,
      descripcion: l.textoCrudo ?? null,
      producto: l.productoBaseId != null ? { productoId: l.productoBaseId, nombre: l.nombreDelProducto ?? null } : null,
      vinculadoPor: l.origen ?? null,
      factor: {
        unidadesPorBultoDeLaFicha: factorPack,
        unidadesPorCadaCosaDelPapel: unidadesPorFacturada,
        lectura: unidad?.unidad ?? null,
        dudoso: factorDudoso,
        porque: unidad?.motivo ?? unidad?.porque ?? null,
      },
      cantidadDelPapel: cantidad,
      cantidadEnUnidades: redondear(unidades, 3),
      cantidadEnBultos: unidades != null && factorPack ? redondear(unidades / factorPack, 3) : null,
      costoPorUnidad: costoPorBulto != null && factorPack ? redondear(costoPorBulto / factorPack) : null,
      costoPorBulto: redondear(costoPorBulto),
      subtotalDelPapel: l.subtotalImpreso != null ? Number(l.subtotalImpreso) : null,
      costoFinalDelRenglon: l.costoFinalRenglon != null ? Number(l.costoFinalRenglon) : null,
      costoDelErpPorBulto: redondear(costoErp),
      diferenciaContraElErpPct: diferenciaPct,
      // El precio del papel no pisa el costo solo: se propone y viene marcado
      // el más alto. Decide Emanuel al confirmar.
      precioPropuesto: decision.elMasAlto ? { marcado: decision.elMasAlto === "papel" ? "papel" : "erp", hayQueElegir: decision.exigeElegir === true } : null,
      pendiente,
      candidatos,
    };
  });
}

export async function POST(req) {
  let creadoId = null;
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return no(ctx.status, ctx.error);
    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return no(perm.status, perm.error);

    const body = await req.json().catch(() => ({}));
    const proveedorId = Number(body?.proveedorId);
    const datos = body?.datos ?? {};
    if (!(proveedorId > 0)) return no(400, "Falta el proveedor.");

    // El proveedor es del catálogo común, como en la subida de un papel.
    const proveedor = await prisma.proveedor.findUnique({ where: { id: proveedorId }, select: { id: true, nombre: true } });
    if (!proveedor) return no(404, "Ese proveedor no existe.");

    // ── QUE CIERRE, ANTES DE NADA ──────────────────────────────────────
    const cierre = cierreDeLosDatos(datos);
    if (!cierre.cierra) return no(422, cierre.porque, { motivo: "NO_CIERRA", cierre });

    const lectura = lecturaDesdeDatos(datos);
    // Un número que vino y no se entiende NO se toma por "sin número": se
    // perdería la identidad que el papel sí tiene.
    const trajoNumero = String(datos.numero ?? "").trim() !== "";
    if (trajoNumero && (!lectura.identidad.puntoVenta || !lectura.identidad.numero)) {
      return no(
        422,
        "El número del comprobante no tiene la forma de punto de venta y número (como \"0003-00012345\"). Mandalo así; si el papel no trae número, dejá el campo vacío.",
        { motivo: "NUMERO_ILEGIBLE" }
      );
    }
    const huella = trajoNumero ? null : huellaDelComprobante({ proveedorId, localId, datos });
    const numeroDelPapel = trajoNumero ? `${lectura.identidad.puntoVenta}-${lectura.identidad.numero}` : null;
    const puerta = pasarPorLaPuerta({ lectura, receta: null });
    if (puerta.estado !== ESTADO.CARGADO) {
      return no(422, puerta.porque ?? "La factura no pasó la verificación de la recepción.", { motivo: "NO_PASA_LA_PUERTA", cierre });
    }

    // ── SIN DUPLICADOS ─────────────────────────────────────────────────
    const suPedido = (c) =>
      c?.pedidoId ? prisma.pedidoProveedor.findFirst({ where: { id: c.pedidoId, grupoId }, select: { estado: true } }) : null;
    let existente = null;
    let confirmada = false;
    let comoSeDice = null;
    if (huella) {
      if (body?.esOtraCompra !== true) {
        // Puede haber más de uno con la misma huella (entraron con
        // esOtraCompra): manda el último todavía preparado.
        const mismos = await prisma.comprobanteProveedor.findMany({
          where: { grupoId, proveedorId, huella, estado: { not: "ANULADO" } },
          select: { id: true, pedidoId: true, confirmadoEn: true },
          orderBy: { id: "desc" },
        });
        for (const c of mismos) {
          const esConfirmada = yaConfirmada(c, await suPedido(c));
          if (!esConfirmada || !existente) [existente, confirmada] = [c, esConfirmada];
          if (!esConfirmada) break;
        }
        if (existente) comoSeDice = `Este papel sin número de este proveedor ya está cargado${existente.pedidoId ? ` en el pedido #${existente.pedidoId}` : ""}.`;
      }
    } else {
      const yaEsta = await comprobanteConLaMismaIdentidad(prisma, { grupoId, proveedorId, identidad: puerta.aGuardar });
      if (yaEsta) {
        existente =
          (await prisma.comprobanteProveedor.findFirst({ where: { id: yaEsta.id, grupoId }, select: { id: true, pedidoId: true, confirmadoEn: true } })) ??
          { id: yaEsta.id, pedidoId: null, confirmadoEn: null };
        confirmada = yaConfirmada(existente, await suPedido(existente));
        comoSeDice = textoDeDuplicado(yaEsta);
      }
    }
    const totales = { papel: cierre.totalPapel, calculado: cierre.calculado, diferencia: cierre.diferencia, renglones: cierre.sumaRenglones, impuestos: cierre.impuestos };
    if (existente) {
      if (confirmada) {
        return no(409, `${comoSeDice} Esa recepción ya se confirmó: no se vuelve a preparar.`, {
          motivo: "YA_CONFIRMADA",
          comprobanteId: existente.id,
          pedidoId: existente.pedidoId ?? null,
        });
      }
      return NextResponse.json({
        ok: true,
        yaEstaba: true,
        comprobanteId: existente.id,
        pedidoId: existente.pedidoId ?? null,
        numeroDelPapel,
        totales,
        renglones: existente?.pedidoId
          ? resumenDeLaRecepcion({
              conciliacion: await cargarConciliacion(prisma, { grupoId, localId, pedidoId: existente.pedidoId }),
              comprobanteId: existente.id,
            })
          : [],
      });
    }

    if (body?.soloVerificar === true) {
      return NextResponse.json({ ok: true, verificado: true, yaEstaba: false, proveedor, numeroDelPapel, totales });
    }

    // ── EL PEDIDO NACIDO DE FACTURA, VACÍO, DE ESTE PROVEEDOR ──────────
    const pedidoId = Number(body?.pedidoId);
    if (!(pedidoId > 0)) return no(400, "Falta el pedido donde preparar la recepción.");
    const pedido = await prisma.pedidoProveedor.findFirst({
      where: { id: pedidoId, grupoId, creadoEnLocalId: localId },
      select: { id: true, estado: true, proveedorId: true, nacidoDeFactura: true, _count: { select: { detalles: true } } },
    });
    if (!pedido) return no(404, "Ese pedido no existe en esta ubicación.");
    if (pedido.proveedorId !== proveedorId || pedido.nacidoDeFactura !== true || pedido.estado !== "ENVIADO") {
      return no(409, "El pedido tiene que ser uno nacido de factura de este proveedor, sin recibir.");
    }
    const papelesDelPedido = await prisma.comprobanteProveedor.count({ where: { grupoId, pedidoId, estado: { not: "ANULADO" } } });
    if (pedido._count.detalles > 0 || papelesDelPedido > 0) {
      return no(409, "Ese pedido ya tiene renglones o papeles: la factura se prepara en un pedido nuevo.");
    }

    const comprobante = await prisma.comprobanteProveedor.create({
      data: {
        grupoId,
        proveedorId,
        pedidoId,
        localOperativoId: localId,
        usuarioId: session?.id ?? session?.usuarioId ?? null,
        estado: "PENDIENTE_LECTURA",
        venceEn: calcularVencimiento(new Date()),
        huella,
      },
      select: { id: true, proveedorId: true, pedidoId: true, intentosLectura: true, cerroEnIntento: true },
    });
    creadoId = comprobante.id;

    const { duplicado } = await guardarLaLectura(prisma, { comprobante, grupoId, lectura, receta: null, recetaVersion: null });
    if (duplicado) {
      await prisma.comprobanteProveedor.delete({ where: { id: comprobante.id } });
      creadoId = null;
      return no(409, textoDeDuplicado(duplicado), { motivo: "DUPLICADO", comprobanteId: duplicado.id, pedidoId: duplicado.pedidoId ?? null });
    }
    // Sin la consulta a la IA: en este camino no se llama a Gemini.
    const { siembra } = await procesarLoGuardado(prisma, { comprobante, grupoId, localId, conIa: false });
    creadoId = null;

    // ── EL CÓDIGO DE BARRAS, ENTERO O NADA ─────────────────────────────
    //
    // El motor de macheo busca los códigos del proveedor también por
    // terminación, y eso es solo para códigos internos: un código de barras
    // coincide entero o no coincide. Se busca acá, exacto, con el buscador
    // del POS, y lo que encuentra se ofrece como candidato.
    const porBarra = new Map();
    const renglones = Array.isArray(datos.renglones) ? datos.renglones : [];
    for (const [i, r] of renglones.entries()) {
      const codigo = String(r?.codigoBarra ?? "").trim();
      if (!codigo) continue;
      const pl = await buscarProductoLocalPorCodigo(prisma, { localId, codigo, consulta: { select: { baseId: true, base: { select: { nombre: true } } } } });
      if (pl) porBarra.set(i + 1, { productoBaseId: pl.baseId, nombre: pl.base?.nombre ?? null });
    }

    const conciliacion = await cargarConciliacion(prisma, { grupoId, localId, pedidoId });
    return NextResponse.json({
      ok: true,
      yaEstaba: false,
      comprobanteId: comprobante.id,
      pedidoId,
      numeroDelPapel,
      sembrado: siembra?.ok !== false,
      totales,
      renglones: resumenDeLaRecepcion({ conciliacion, comprobanteId: comprobante.id, porBarra }),
    });
  } catch (e) {
    console.error("comprobantes/desde-datos:", e);
    if (creadoId) await prisma.comprobanteProveedor.delete({ where: { id: creadoId } }).catch(() => {});
    return no(500, errorInesperado({ operacion: "preparar la recepción de la factura", quedo: "No quedó nada preparado." }));
  }
}
