// lib/compras-proveedor/recepcion/dividirRenglon.js
//
// DIVIDIR UN RENGLÓN DE UNA RECEPCIÓN EN VARIAS VARIEDADES.
//
// ── EL CASO ───────────────────────────────────────────────────────────────
//
// Recepción #915 Colombres: el papel dice un renglón, 84 "Skyy saborizados" a
// $8.600 —$722.400—, y llegaron 36 Skyy Raspberry, 36 Skyy Cosmic y 12 Skyy
// Jungle. Atar el renglón a un sabor cargaría las 84 botellas a ese sabor; no
// atarlo deja la recepción sin poder confirmarse. Dividirlo lo deja como llegó.
//
// ── UN SOLO MOTOR ─────────────────────────────────────────────────────────
//
// Esto es lo único que divide. Lo llama la ruta `comprobantes/dividir-renglon`,
// que es por donde pasa la herramienta `dividir_renglon_recepcion` del MCP, y
// por donde va a pasar la pantalla cuando se diseñe. No hay una segunda cuenta
// de cantidades ni de importes en ningún otro lado.
//
// ── QUÉ HACE ──────────────────────────────────────────────────────────────
//
//   · Cada parte es una fila más de `ComprobanteLinea`, con su producto, su
//     cantidad EN UNIDADES (`unidadElegida: POR_UNIDAD`) y su importe. De ahí en
//     adelante es un renglón como cualquiera: la conversión a bultos con el
//     factor de SU producto, la decisión de precio contra el costo del ERP y la
//     línea del pedido las hacen el análisis y la siembra de siempre
//     (`analizarLineas`, `sembrarPedidoDesdeFactura`). Acá no se convierte nada.
//   · El original NO se borra: queda con `divididoEn`, el comprobante sigue
//     diciendo lo que dice el papel, y para todo lo operativo deja de contar
//     (`renglonDividido.js`). Cada parte guarda el renglón del papel del que
//     salió (`renglonOriginal`).
//   · El código —o el texto, si el papel no trae código— queda anotado como
//     SURTIDO del proveedor (`CodigoProveedorSurtido`), con las variedades como
//     candidatas: la próxima factura no lo ata a ninguna. Un vínculo exclusivo
//     que lo contradecía se da de baja, y deshacer lo vuelve a dar de alta.
//
// ── QUÉ NO HACE ───────────────────────────────────────────────────────────
//
// No mueve stock, ni costos, ni deudas, ni movimientos: la recepción sigue
// PREPARADA. Todo eso pasa al confirmar, por `recibir/[id]`, una entrada por
// parte, como cualquier renglón.

import { claveDelSurtido } from "@/lib/compras-proveedor/comprobante/surtido";
import { paresQueReconocenLaLinea } from "@/lib/compras-proveedor/comprobante/paresDeLaLinea";
import { toleranciaDelRenglon } from "@/lib/compras-proveedor/comprobante/lector/renglonesQueNoCierran";
import { esRenglonDeCargo, esRenglonDeDescuento } from "@/lib/compras-proveedor/comprobante/cargos";
import { esRenglonDeEnvase } from "@/lib/compras-proveedor/comprobante/envase";
import { esRenglonDeCambio } from "@/lib/compras-proveedor/comprobante/lector/lecturaInterpretada";
import { UNIDAD } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { cargarConciliacion } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { sembrarPedidoDesdeFactura } from "@/lib/compras-proveedor/sembrarPedidoDesdeFactura";
import { redondear, resumenDeLaRecepcion } from "@/lib/compras-proveedor/recepcion/resumenDeLaRecepcion";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";

/** Por qué no se dividió. Cada uno es una frase que se le puede leer a quien lo pidió. */
export const MOTIVO_DIVISION = Object.freeze({
  NO_EXISTE: "NO_EXISTE",
  YA_CONFIRMADA: "YA_CONFIRMADA",
  NO_SE_PUEDE: "NO_SE_PUEDE",
  ES_PARTE: "ES_PARTE",
  NO_ESTA_DIVIDIDO: "NO_ESTA_DIVIDIDO",
  PARTES_INVALIDAS: "PARTES_INVALIDAS",
  CANTIDAD_NO_CIERRA: "CANTIDAD_NO_CIERRA",
  IMPORTE_NO_CIERRA: "IMPORTE_NO_CIERRA",
  YA_DECIDIDO: "YA_DECIDIDO",
});

const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const centavos = (v) => Math.round(Number(v) * 100);
const pesos = (c) => c / 100;
const formato = (v) =>
  `$${Number(v).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Un rechazo: el motivo, la frase y el estado HTTP con que lo contesta la ruta. */
function rechazo(motivo, porque, status = 409, extra = {}) {
  return { ok: false, motivo, porque, status, ...extra };
}

/** Lo que el motor necesita del renglón y de su papel. */
const SELECT_RENGLON = {
  id: true, comprobanteId: true, orden: true, textoCrudo: true, codigoProveedor: true,
  cantidad: true, netoUnitario: true, subtotalImpreso: true, subtotalCorregido: true,
  pesoKg: true, internoUnitario: true, ivaPct: true, costoFinalRenglon: true, tipoRenglon: true,
  productoLocalId: true, pedidoDetalleId: true, precioPedidoPrevio: true, costoEscrito: true,
  noVino: true, divididoEn: true, divididaDeId: true, renglonOriginal: true,
  comprobante: {
    select: { id: true, grupoId: true, pedidoId: true, proveedorId: true, estado: true, confirmadoEn: true },
  },
};

/**
 * El renglón ORIGINAL al que se refiere `lineaId` —el mismo, o el del que salió
 * si es una parte— y si su recepción todavía se puede tocar.
 *
 * @returns `{ original, pedido }` o un rechazo.
 */
async function renglonQueSePuedeTocar(db, { grupoId, lineaId }) {
  const id = Number(lineaId);
  if (!(id > 0)) return rechazo(MOTIVO_DIVISION.NO_EXISTE, "Falta el renglón.", 400);
  const linea = await db.comprobanteLinea.findFirst({ where: { id, comprobante: { grupoId } }, select: SELECT_RENGLON });
  if (!linea) return rechazo(MOTIVO_DIVISION.NO_EXISTE, "Ese renglón no existe en este grupo.", 404);
  const original =
    linea.divididaDeId != null
      ? await db.comprobanteLinea.findFirst({ where: { id: linea.divididaDeId, comprobante: { grupoId } }, select: SELECT_RENGLON })
      : linea;
  if (!original) return rechazo(MOTIVO_DIVISION.NO_EXISTE, "No se encontró el renglón del papel de esa parte.", 404);
  const c = original.comprobante;
  if (c.estado === "ANULADO") return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "El comprobante está anulado.");
  const pedido = c.pedidoId
    ? await db.pedidoProveedor.findFirst({ where: { id: c.pedidoId, grupoId }, select: { id: true, estado: true, nacidoDeFactura: true } })
    : null;
  if (c.confirmadoEn != null || pedido?.estado === "RECIBIDO") {
    return rechazo(MOTIVO_DIVISION.YA_CONFIRMADA, "Esa recepción ya se confirmó: sus renglones no se dividen ni se vuelven a juntar.");
  }
  // Las partes necesitan su línea de pedido para poder recibirse, y solo un
  // pedido nacido de factura la arma sola (`sembrarPedidoDesdeFactura`). En un
  // pedido normal las líneas las eligió una persona.
  if (!pedido || pedido.nacidoDeFactura !== true || pedido.estado !== "ENVIADO") {
    return rechazo(
      MOTIVO_DIVISION.NO_SE_PUEDE,
      "Solo se divide un renglón de una recepción preparada desde la factura (un pedido nacido de factura, sin recibir)."
    );
  }
  return { ok: true, original, pedido, eraParte: linea.divididaDeId != null };
}

/** Las partes vigentes de un original. */
function partesDe(db, original) {
  return db.comprobanteLinea.findMany({
    where: { divididaDeId: original.id },
    orderBy: { orden: "asc" },
    select: { id: true, orden: true, pedidoDetalleId: true, precioPedidoPrevio: true, costoEscrito: true, renglonOriginal: true },
  });
}

/**
 * ¿Alguien ya decidió algo sobre estos renglones que deshacer la división
 * perdería? Un precio aceptado, un costo escrito o cantidades contadas en su
 * línea del pedido. Entonces no se toca: primero se deshace eso.
 */
async function yaDecidido(db, renglones) {
  if (renglones.some((r) => r.precioPedidoPrevio != null || r.costoEscrito === true)) return true;
  const ids = [...new Set(renglones.map((r) => r.pedidoDetalleId).filter((v) => v != null))];
  if (!ids.length) return false;
  const contadas = await db.pedidoProveedorDetalle.count({
    where: {
      id: { in: ids },
      OR: [{ cantidadRecibida: { not: null } }, { unidadesFisicas: { not: null } }, { kgRecibidos: { not: null } }],
    },
  });
  return contadas > 0;
}

/**
 * Borra las líneas del pedido que SOLO usaban estos renglones. Una que también
 * usa otro renglón vigente del pedido (el mismo producto en otro papel) queda:
 * la siembra la vuelve a medir.
 */
async function soltarLineasDelPedido(tx, { pedidoId, renglonIds, detalleIds }) {
  const ids = [...new Set(detalleIds.filter((v) => v != null))];
  for (const detalleId of ids) {
    const otros = await tx.comprobanteLinea.count({
      where: { pedidoDetalleId: detalleId, id: { notIn: renglonIds }, ...RENGLON_VIGENTE, comprobante: { pedidoId, estado: { not: "ANULADO" } } },
    });
    if (otros === 0) await tx.pedidoProveedorDetalle.deleteMany({ where: { id: detalleId, pedidoId } });
  }
}

/**
 * Deshace, dentro de la transacción, lo que dejó una división: sus partes, sus
 * líneas del pedido y el surtido que creó (con los vínculos que había dado de
 * baja). No toca el `divididoEn` del original: lo decide quien llama.
 */
async function deshacerEnLaTransaccion(tx, { original, pedidoId, partes }) {
  await soltarLineasDelPedido(tx, {
    pedidoId,
    renglonIds: partes.map((p) => p.id),
    detalleIds: partes.map((p) => p.pedidoDetalleId),
  });
  if (partes.length) await tx.comprobanteLinea.deleteMany({ where: { id: { in: partes.map((p) => p.id) }, divididaDeId: original.id } });
  const surtido = await tx.codigoProveedorSurtido.findFirst({ where: { creadoPorLineaId: original.id } });
  if (surtido) {
    if (surtido.vinculosDesactivados?.length) {
      await tx.productoCodigoProveedor.updateMany({ where: { id: { in: surtido.vinculosDesactivados } }, data: { activo: true } });
    }
    await tx.codigoProveedorSurtido.delete({ where: { id: surtido.id } });
  }
}

/**
 * Las cuentas, sin base: cantidades, importes y costo final de cada parte.
 *
 * @param original   `{ unidades, subtotal, costoFinal }` del renglón del papel
 * @param partes     `[{ productoId, cantidad, importe?, precioUnitario? }]`
 * @returns `{ ok, partes: [{ productoId, cantidad, importe, costoFinal }] }` o un rechazo
 */
export function cuentasDeLaDivision({ original, partes }) {
  const lista = Array.isArray(partes) ? partes : [];
  if (lista.length < 2) {
    return rechazo(MOTIVO_DIVISION.PARTES_INVALIDAS, "Para dividir un renglón hacen falta al menos dos partes.", 400);
  }
  const normalizadas = lista.map((p) => ({
    productoId: Number(p?.productoId),
    cantidad: num(p?.cantidad),
    importe: num(p?.importe),
    precioUnitario: num(p?.precioUnitario),
  }));
  const mal = normalizadas.find((p) => !(p.productoId > 0) || !(p.cantidad > 0));
  if (mal) {
    return rechazo(MOTIVO_DIVISION.PARTES_INVALIDAS, "Cada parte necesita un producto y una cantidad en unidades mayor que cero.", 400);
  }
  if (new Set(normalizadas.map((p) => p.productoId)).size !== normalizadas.length) {
    return rechazo(MOTIVO_DIVISION.PARTES_INVALIDAS, "Hay dos partes con el mismo producto: juntalas en una.", 400);
  }
  if (normalizadas.some((p) => (p.importe != null && !(p.importe > 0)) || (p.precioUnitario != null && !(p.precioUnitario > 0)))) {
    return rechazo(MOTIVO_DIVISION.PARTES_INVALIDAS, "El importe o el precio de una parte tiene que ser mayor que cero.", 400);
  }

  // ── LAS CANTIDADES SUMAN EXACTO ────────────────────────────────────────
  //
  // Son unidades contadas, no plata: no hay redondeo que perdonar. Con tres
  // decimales, que es la escala de la columna.
  const unidades = num(original?.unidades);
  const sumaMil = normalizadas.reduce((s, p) => s + Math.round(p.cantidad * 1000), 0);
  if (!(unidades > 0) || sumaMil !== Math.round(unidades * 1000)) {
    const diferencia = redondear(sumaMil / 1000 - (unidades ?? 0), 3);
    return rechazo(
      MOTIVO_DIVISION.CANTIDAD_NO_CIERRA,
      `Las partes suman ${redondear(sumaMil / 1000, 3)} unidades y el renglón del papel trae ${unidades ?? "?"}: ${diferencia > 0 ? "sobran" : "faltan"} ${Math.abs(diferencia)}. No se cambió nada.`,
      422,
      { diferenciaUnidades: diferencia }
    );
  }

  // ── LOS IMPORTES SUMAN EL SUBTOTAL DEL PAPEL ───────────────────────────
  //
  // Sin importe ni precio, una parte va al precio por unidad del papel. La que
  // absorbe el redondeo es la última sin importe propio —o la última, si todas
  // lo traen—, y solo dentro de la tolerancia que ya usa la recepción para un
  // renglón (`toleranciaDelRenglon`). Fuera de eso no cierra y se dice por cuánto.
  const subtotal = num(original?.subtotal);
  if (!(subtotal > 0)) {
    return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "El renglón del papel no tiene importe: no hay qué repartir.");
  }
  const precioDelPapel = subtotal / unidades;
  const cents = normalizadas.map((p) =>
    p.importe != null
      ? centavos(p.importe)
      : centavos((p.precioUnitario != null ? p.precioUnitario : precioDelPapel) * p.cantidad)
  );
  const totalCents = centavos(subtotal);
  const diferenciaCents = cents.reduce((s, c) => s + c, 0) - totalCents;
  if (Math.abs(diferenciaCents) > Math.round(toleranciaDelRenglon(unidades) * 100)) {
    return rechazo(
      MOTIVO_DIVISION.IMPORTE_NO_CIERRA,
      `Las partes suman ${formato(pesos(totalCents + diferenciaCents))} y el renglón del papel ${formato(subtotal)}: ${diferenciaCents > 0 ? "sobran" : "faltan"} ${formato(pesos(Math.abs(diferenciaCents)))}. No se cambió nada.`,
      422,
      { diferenciaImporte: pesos(diferenciaCents) }
    );
  }
  const sinImporte = normalizadas.map((p, i) => (p.importe == null && p.precioUnitario == null ? i : -1)).filter((i) => i >= 0);
  const absorbe = sinImporte.length ? sinImporte[sinImporte.length - 1] : cents.length - 1;
  cents[absorbe] -= diferenciaCents;
  if (cents.some((c) => !(c > 0))) {
    return rechazo(MOTIVO_DIVISION.IMPORTE_NO_CIERRA, "Con esos importes, a alguna parte no le queda nada. No se cambió nada.", 422);
  }

  // ── EL COSTO FINAL DEL RENGLÓN, REPARTIDO IGUAL ────────────────────────
  //
  // El que dio el lector, con las percepciones adentro: se reparte en
  // proporción al importe de cada parte y la última absorbe el redondeo, así
  // la suma es exactamente la del original y el papel sigue cerrando.
  const costoFinal = num(original?.costoFinal);
  let costos = cents.map(() => null);
  if (costoFinal != null) {
    const totalCosto = centavos(costoFinal);
    costos = cents.map((c) => Math.round((totalCosto * c) / totalCents));
    costos[costos.length - 1] += totalCosto - costos.reduce((s, c) => s + c, 0);
    costos = costos.map(pesos);
  }

  return {
    ok: true,
    precioDelPapelPorUnidad: redondear(precioDelPapel, 6),
    tolerancia: redondear(toleranciaDelRenglon(unidades)),
    partes: normalizadas.map((p, i) => ({
      productoId: p.productoId,
      cantidad: p.cantidad,
      importe: pesos(cents[i]),
      costoFinal: costos[i],
    })),
  };
}

/**
 * Cuántas UNIDADES trae el renglón del papel. Las partes se dicen en unidades,
 * así que la suma se compara contra esto.
 *
 * Si el renglón ya tenía producto y el análisis sabe en qué escala viene
 * (`unidadesPorFacturada`, la misma lectura que muestra Recibir mercadería),
 * es la cantidad del papel por esa escala. Sin producto —el caso de un surtido,
 * que no es de ningún sabor— o con la escala dudosa, la cantidad del papel es
 * de unidades: no hay de dónde sacar otra.
 */
function unidadesDelRenglon(analizado, cantidad) {
  const u = analizado?.unidad ?? null;
  const porFacturada = Number(u?.unidadesPorFacturada);
  const dudosa = u?.requiereDecision === true || u?.unidad === "NO_SE_PUEDE_DECIDIR";
  if (analizado?.productoBaseId != null && porFacturada > 0 && !dudosa) {
    return { unidades: redondear(cantidad * porFacturada, 3), unidadesPorCosaDelPapel: porFacturada };
  }
  return { unidades: cantidad, unidadesPorCosaDelPapel: 1 };
}

/** Cómo quedó cada parte, con las mismas cuentas que `preparar_recepcion_factura`. */
async function respuestaDeLaDivision(db, { grupoId, localId, original, pedidoId, renglon }) {
  const conciliacion = await cargarConciliacion(db, { grupoId, localId, pedidoId });
  const filas = resumenDeLaRecepcion({ conciliacion, comprobanteId: original.comprobanteId });
  const partes = filas
    .filter((f) => Number(f.parteDe?.lineaId) === Number(original.id))
    .map((f) => {
      const importe = f.subtotalDelPapel;
      const costoErpPorUnidad =
        f.costoDelErpPorBulto != null && f.factor.unidadesPorBultoDeLaFicha
          ? redondear(f.costoDelErpPorBulto / f.factor.unidadesPorBultoDeLaFicha)
          : null;
      return {
        lineaId: f.lineaId,
        renglon: f.renglon,
        producto: f.producto,
        cantidadEnUnidades: f.cantidadEnUnidades,
        cantidadEnBultos: f.cantidadEnBultos,
        factor: f.factor.unidadesPorBultoDeLaFicha,
        costoPorUnidad: f.costoPorUnidad,
        costoPorBulto: f.costoPorBulto,
        importe,
        costoDelErpPorUnidad: costoErpPorUnidad,
        costoDelErpPorBulto: f.costoDelErpPorBulto,
        diferenciaContraElErpPct: f.diferenciaContraElErpPct,
        precioPropuesto: f.precioPropuesto,
        pendiente: f.pendiente,
      };
    });
  const sumaUnidades = redondear(partes.reduce((s, p) => s + (p.cantidadEnUnidades ?? 0), 0), 3);
  const sumaImporte = redondear(partes.reduce((s, p) => s + (p.importe ?? 0), 0));
  return {
    renglonDelPapel: renglon,
    partes,
    suma: {
      unidades: sumaUnidades,
      importe: sumaImporte,
      contraElRenglon: {
        unidades: redondear(sumaUnidades - renglon.cantidadEnUnidades, 3),
        importe: redondear(sumaImporte - renglon.subtotal),
      },
      cierra: sumaUnidades === renglon.cantidadEnUnidades && sumaImporte === renglon.subtotal,
    },
  };
}

/**
 * DIVIDE un renglón de una recepción no confirmada. Si ya estaba dividido, la
 * división nueva REEMPLAZA a la anterior entera.
 *
 * @param db       el cliente de Prisma (el de la app, para que quede en la Bitácora)
 * @param partes   `[{ productoId, cantidad (unidades), importe?, precioUnitario? }]`
 * @returns `{ ok: true, ... }` con cada parte, o un rechazo `{ ok: false, motivo, porque, status }`.
 *          Un rechazo no cambió nada.
 */
export async function dividirRenglon(db, { grupoId, localId, lineaId, partes }) {
  const r = await renglonQueSePuedeTocar(db, { grupoId, lineaId });
  if (!r.ok) return r;
  const { original, pedido } = r;
  if (r.eraParte) {
    return rechazo(
      MOTIVO_DIVISION.ES_PARTE,
      `Ese renglón es una parte de una división. Para cambiarla, dividí de nuevo el renglón del papel (lineaId ${original.id}).`
    );
  }
  if (original.noVino === true) return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "Ese renglón está marcado como que no vino.");
  if (esRenglonDeCargo(original) || esRenglonDeDescuento(original) || esRenglonDeCambio(original) || esRenglonDeEnvase(original)) {
    return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "Ese renglón no es mercadería (es un cargo, un descuento, un envase o un cambio): no se divide.");
  }

  const anteriores = original.divididoEn != null ? await partesDe(db, original) : [];
  if (await yaDecidido(db, [original, ...anteriores])) {
    return rechazo(
      MOTIVO_DIVISION.YA_DECIDIDO,
      "Ese renglón ya tiene un precio aceptado o cantidades contadas: dividirlo las perdería. Deshacé eso primero."
    );
  }

  // ── EL RENGLÓN DEL PAPEL, COMO ESTABA ─────────────────────────────────
  //
  // En la primera división, del renglón y de su análisis. Al volver a dividir,
  // el original ya no está en la conciliación: se lee lo que guardó la primera.
  let renglon = anteriores.find((p) => p.renglonOriginal)?.renglonOriginal ?? null;
  if (!renglon) {
    const conciliacion = await cargarConciliacion(db, { grupoId, localId, pedidoId: pedido.id });
    const analizado = (conciliacion?.analizados ?? []).flatMap((c) => c.lineas ?? []).find((l) => l.id === original.id);
    const cantidad = Number(original.cantidad);
    const { unidades, unidadesPorCosaDelPapel } = unidadesDelRenglon(analizado, cantidad);
    renglon = {
      lineaId: original.id,
      renglon: original.orden,
      descripcion: original.textoCrudo,
      codigoProveedor: original.codigoProveedor ?? null,
      cantidad,
      cantidadEnUnidades: unidades,
      unidadesPorCosaDelPapel,
      subtotal: num(original.subtotalCorregido ?? original.subtotalImpreso),
      costoFinal: num(original.costoFinalRenglon),
    };
  }

  const cuentas = cuentasDeLaDivision({
    original: { unidades: renglon.cantidadEnUnidades, subtotal: renglon.subtotal, costoFinal: renglon.costoFinal },
    partes,
  });
  if (!cuentas.ok) return cuentas;

  // ── LOS PRODUCTOS, EN ESTA UBICACIÓN ──────────────────────────────────
  const ids = cuentas.partes.map((p) => p.productoId);
  const locales = await db.productoLocal.findMany({
    where: { baseId: { in: ids }, localId: Number(localId), activo: true, base: { grupoId, activo: true } },
    select: { id: true, baseId: true, base: { select: { nombre: true, es_combo: true } } },
  });
  const porBase = new Map(locales.filter((pl) => pl.base?.es_combo !== true).map((pl) => [pl.baseId, pl]));
  const faltan = ids.filter((id) => !porBase.has(id));
  if (faltan.length) {
    return rechazo(
      MOTIVO_DIVISION.PARTES_INVALIDAS,
      `Estos productos no existen, no están activos en esta ubicación o son combos: ${faltan.join(", ")}. No se cambió nada.`,
      422,
      { productosQueFaltan: faltan }
    );
  }

  const clave = claveDelSurtido({ codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo });
  const proveedorId = original.comprobante.proveedorId;
  const unidadesOriginal = renglon.cantidadEnUnidades;

  await db.$transaction(async (tx) => {
    // Volver a dividir reemplaza la división anterior por completo.
    if (anteriores.length) await deshacerEnLaTransaccion(tx, { original, pedidoId: pedido.id, partes: anteriores });
    // La línea del pedido del original se va si era solo suya: la reemplazan
    // las de las partes, que arma la siembra.
    await soltarLineasDelPedido(tx, { pedidoId: pedido.id, renglonIds: [original.id], detalleIds: [original.pedidoDetalleId] });

    // El número de renglón de cada parte, después del último del papel —con el
    // original y todo, para no repetir ninguno—.
    const ultimo = await tx.comprobanteLinea.aggregate({ where: { comprobanteId: original.comprobanteId }, _max: { orden: true } });
    let orden = Number(ultimo._max.orden ?? 0);
    const interno = num(original.internoUnitario);
    const peso = num(original.pesoKg);
    for (const p of cuentas.partes) {
      const pl = porBase.get(p.productoId);
      await tx.comprobanteLinea.create({
        data: {
          comprobanteId: original.comprobanteId,
          orden: ++orden,
          textoCrudo: `${original.textoCrudo} · ${pl.base.nombre}`,
          codigoProveedor: null,
          cantidad: p.cantidad,
          netoUnitario: Math.round((p.importe / p.cantidad) * 1e6) / 1e6,
          subtotalImpreso: p.importe,
          pesoKg: peso != null ? redondear((peso * p.cantidad) / unidadesOriginal, 3) : null,
          // Los internos del papel son por cosa del papel; la parte va por unidad.
          internoUnitario: interno != null ? Math.round((interno / renglon.unidadesPorCosaDelPapel) * 1e6) / 1e6 : null,
          ivaPct: original.ivaPct,
          costoFinalRenglon: p.costoFinal,
          tipoRenglon: original.tipoRenglon,
          unidadElegida: UNIDAD.POR_UNIDAD,
          productoLocalId: pl.id,
          divididaDeId: original.id,
          renglonOriginal: renglon,
        },
      });
    }

    await tx.comprobanteLinea.update({
      where: { id: original.id },
      data: { divididoEn: new Date(), pedidoDetalleId: null },
    });

    // ── EL SURTIDO ──────────────────────────────────────────────────────
    if (clave) {
      const existente = await tx.codigoProveedorSurtido.findUnique({
        where: { codigo_surtido_unico_por_proveedor: { grupoId, proveedorId, codigoInterno: clave.codigoInterno } },
      });
      const vinculos = await tx.productoCodigoProveedor.findMany({
        where: { grupoId, proveedorId, activo: true },
        select: { id: true, productoBaseId: true, codigoInterno: true, descripcionProveedor: true, activo: true },
      });
      const contradicen = paresQueReconocenLaLinea({
        linea: { codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo },
        vinculos,
      }).map((v) => v.id);
      if (contradicen.length) {
        await tx.productoCodigoProveedor.updateMany({ where: { id: { in: contradicen } }, data: { activo: false } });
      }
      if (existente) {
        await tx.codigoProveedorSurtido.update({
          where: { id: existente.id },
          data: {
            candidatos: [...new Set([...(existente.candidatos ?? []), ...ids])],
            ...(existente.creadoPorLineaId === original.id
              ? { vinculosDesactivados: [...new Set([...(existente.vinculosDesactivados ?? []), ...contradicen])] }
              : {}),
          },
        });
      } else {
        await tx.codigoProveedorSurtido.create({
          data: {
            grupoId,
            proveedorId,
            codigoInterno: clave.codigoInterno,
            descripcionNormalizada: clave.descripcionNormalizada,
            candidatos: ids,
            creadoPorLineaId: original.id,
            vinculosDesactivados: contradicen,
          },
        });
      }
    }
  });

  // ── LAS LÍNEAS DEL PEDIDO DE LAS PARTES ────────────────────────────────
  //
  // La misma siembra que corre al leer: cada parte entra con su producto y en
  // la escala que dicta su factor. Si no se pudo, la división se deshace: una
  // parte sin línea de pedido no se puede recibir.
  const siembra = await sembrarPedidoDesdeFactura(db, { pedidoId: pedido.id, grupoId, localId });
  if (siembra?.ok === false) {
    await deshacerDivision(db, { grupoId, localId, lineaId: original.id });
    return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "No se pudieron armar las líneas del pedido de las partes: la división se deshizo.", 500);
  }

  return {
    ok: true,
    lineaId: original.id,
    pedidoId: pedido.id,
    comprobanteId: original.comprobanteId,
    reemplazoUnaDivision: anteriores.length > 0,
    precioDelPapelPorUnidad: cuentas.precioDelPapelPorUnidad,
    surtido: clave ? { codigo: clave.codigoInterno, candidatos: ids } : null,
    ...(await respuestaDeLaDivision(db, { grupoId, localId, original, pedidoId: pedido.id, renglon })),
  };
}

/**
 * DESHACE la división de un renglón: borra sus partes y el renglón del papel
 * vuelve a ser el que cuenta, como estaba. `lineaId` puede ser el original o
 * cualquiera de sus partes.
 */
export async function deshacerDivision(db, { grupoId, localId, lineaId }) {
  const r = await renglonQueSePuedeTocar(db, { grupoId, lineaId });
  if (!r.ok) return r;
  const { original, pedido } = r;
  if (original.divididoEn == null) return rechazo(MOTIVO_DIVISION.NO_ESTA_DIVIDIDO, "Ese renglón no está dividido.");
  const partes = await partesDe(db, original);
  if (await yaDecidido(db, partes)) {
    return rechazo(
      MOTIVO_DIVISION.YA_DECIDIDO,
      "Alguna parte ya tiene un precio aceptado o cantidades contadas: deshacer la división las perdería. Deshacé eso primero."
    );
  }
  await db.$transaction(async (tx) => {
    await deshacerEnLaTransaccion(tx, { original, pedidoId: pedido.id, partes });
    await tx.comprobanteLinea.update({ where: { id: original.id }, data: { divididoEn: null } });
  });
  // El original vuelve a la siembra: si tenía producto, recupera su línea del pedido.
  await sembrarPedidoDesdeFactura(db, { pedidoId: pedido.id, grupoId, localId });
  return { ok: true, lineaId: original.id, partesBorradas: partes.length };
}
