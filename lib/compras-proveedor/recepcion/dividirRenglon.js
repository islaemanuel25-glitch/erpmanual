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
import { paresQueApagaUnaDivision } from "@/lib/compras-proveedor/comprobante/paresDeLaLinea";
import { unidadesQueDiceElRenglon } from "@/lib/compras-proveedor/contenidoDelBulto";
import { pedidoEnAlcance } from "@/lib/compras/scope";
import { toleranciaDelRenglon } from "@/lib/compras-proveedor/comprobante/lector/renglonesQueNoCierran";
import { esRenglonDeCargo, esRenglonDeDescuento } from "@/lib/compras-proveedor/comprobante/cargos";
import { esRenglonDeEnvase } from "@/lib/compras-proveedor/comprobante/envase";
import { esRenglonDeCambio } from "@/lib/compras-proveedor/comprobante/lector/lecturaInterpretada";
import { UNIDAD } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import { cargarConciliacion, DETALLE_SELECT } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { loQueDecideLaSiembra, sembrarPedidoDesdeFactura } from "@/lib/compras-proveedor/sembrarPedidoDesdeFactura";
import { redondear, resumenDeLaRecepcion } from "@/lib/compras-proveedor/recepcion/resumenDeLaRecepcion";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { formatearMoneda } from "@/lib/moneda";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";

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
  OTRA_UBICACION: "OTRA_UBICACION",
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
  noVino: true, divididoEn: true, divididaDeId: true, renglonOriginal: true, enQueViene: true,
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
async function renglonQueSePuedeTocar(db, { grupoId, localId, lineaId }) {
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
    ? await db.pedidoProveedor.findFirst({
        where: { id: c.pedidoId, grupoId },
        select: { id: true, estado: true, nacidoDeFactura: true, grupoId: true, creadoEnLocalId: true, depositoId: true },
      })
    : null;
  // ── LA RECEPCIÓN ES DE ESTA UBICACIÓN (2026-12-07) ──────────────────────
  //
  // El mismo control que recibir y anular la recepción (`pedidoEnAlcance`):
  // el grupo solo no alcanza, y se podía dividir la recepción preparada de
  // otro local del mismo grupo. `localId` es el de `resolveLocalAndGrupo`,
  // que para un no administrador sale de la sesión.
  if (pedido && !pedidoEnAlcance(pedido, { grupoId, localId })) {
    return rechazo(MOTIVO_DIVISION.OTRA_UBICACION, "Esa recepción es de otra ubicación: se divide desde la ubicación que la está recibiendo.", 403);
  }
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
    select: {
      id: true, orden: true, pedidoDetalleId: true, precioPedidoPrevio: true, costoEscrito: true, renglonOriginal: true,
      productoLocalId: true, cantidad: true, subtotalImpreso: true,
    },
  });
}

/**
 * ¿Las partes que tiene el renglón son exactamente las pedidas? Mismo producto,
 * mismas unidades y mismo importe, en el mismo orden. Es lo que distingue un
 * segundo toque —o un reintento— de una división nueva.
 */
function mismasPartes(vigentes, pedidas) {
  if (!vigentes.length || vigentes.length !== pedidas.length) return false;
  return vigentes.every(
    (v, i) =>
      Number(v.productoLocalId) === Number(pedidas[i].productoLocalId) &&
      Math.round(Number(v.cantidad) * 1000) === Math.round(Number(pedidas[i].cantidad) * 1000) &&
      centavos(v.subtotalImpreso) === centavos(pedidas[i].importe)
  );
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

// ── EL CICLO DE VIDA DEL SURTIDO (tanda 6 del relevamiento, 2026-12-05) ──
//
// Un surtido (`CodigoProveedorSurtido`) es UNO por proveedor y código, y lo
// pueden usar varios renglones divididos, de la misma recepción o de otras.
// Las reglas, que valen para deshacer, para volver a dividir y para borrar el
// comprobante (todas pasan por `deshacerEnLaTransaccion`):
//
//   · USAN el surtido los renglones del papel que siguen DIVIDIDOS, de ese
//     proveedor, con esa clave (`claveDelSurtido`), en un comprobante no
//     anulado. No se guarda una lista: se mira lo que hay.
//   · Cada división suma a `vinculosDesactivados` los vínculos que apagó,
//     haya creado el surtido o no. Antes solo los anotaba la que lo creaba, y
//     los que apagaba una división sobre un surtido existente no volvían nunca.
//   · Al deshacer, mientras otro renglón dividido lo use, el surtido y esos
//     vínculos quedan como están. Cuando ya no lo usa ninguno, los vínculos
//     anotados vuelven a estar activos —exactamente esos: los que la división
//     no tocó quedan como estén— y el surtido se borra si NACIÓ con una
//     división (`creadoPorLineaId`); si existía antes, queda como surtido.

/**
 * LOS VÍNCULOS DE CÓDIGO QUE DIVIDIR ESTE RENGLÓN DA DE BAJA, sin escribir
 * nada: los activos del proveedor que reconocen el renglón con la regla de
 * `paresQueApagaUnaDivision` —con código, solo los de ese código; sin código,
 * solo por el texto exacto—. Lo usan dividir, para apagarlos, y la vista
 * previa, para decir cuáles van a quedar de baja.
 */
async function vinculosQueApagaLaDivision(db, { grupoId, original }) {
  const vinculos = await db.productoCodigoProveedor.findMany({
    where: { grupoId, proveedorId: original.comprobante.proveedorId, activo: true },
    select: { id: true, productoBaseId: true, codigoInterno: true, descripcionProveedor: true, activo: true, productoBase: { select: { nombre: true } } },
    orderBy: { id: "asc" },
  });
  return paresQueApagaUnaDivision({
    linea: { codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo },
    vinculos,
  });
}

/** Un vínculo que se va a dar de baja, dicho para quien mira la vista previa. */
function vinculoQueSeApaga(v) {
  const producto = v.productoBase?.nombre ?? `producto #${v.productoBaseId}`;
  return {
    id: v.id,
    codigo: v.codigoInterno,
    descripcion: v.descripcionProveedor ?? null,
    productoId: v.productoBaseId,
    texto: `Se da de baja el vínculo del código ${v.codigoInterno}${v.descripcionProveedor ? ` (${v.descripcionProveedor})` : ""} con ${producto}`,
  };
}

/** Los renglones del papel, fuera de `excepto`, que siguen divididos y usan el surtido de esta clave. */
async function renglonesQueUsanElSurtido(db, { grupoId, proveedorId, codigoInterno, excepto = [] }) {
  const divididos = await db.comprobanteLinea.findMany({
    where: {
      divididoEn: { not: null },
      ...(excepto.length ? { id: { notIn: excepto } } : {}),
      comprobante: { grupoId, proveedorId, estado: { not: "ANULADO" } },
    },
    select: { id: true, codigoProveedor: true, textoCrudo: true },
    orderBy: { id: "asc" },
  });
  return divididos.filter((l) => claveDelSurtido(l)?.codigoInterno === codigoInterno).map((l) => l.id);
}

/**
 * QUÉ LE PASA AL SURTIDO DE UN RENGLÓN DIVIDIDO SI SE DESHACE SU DIVISIÓN, sin
 * escribir nada. Lo usa deshacer para hacerlo y la previsualización de borrar
 * una recepción para decirlo.
 *
 * @param original  el renglón del papel, con `comprobante.{grupoId, proveedorId}`
 * @param excepto   otros renglones que se deshacen en la misma operación
 * @returns null si el renglón no nombra un surtido, o
 *   `{ surtido, sigueUsandolo: [lineaId], reactivar: [vinculoId], borrar }`
 */
export async function surtidoAlDeshacer(db, { original, excepto = [] }) {
  const clave = claveDelSurtido({ codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo });
  if (!clave) return null;
  const grupoId = original.comprobante.grupoId;
  const proveedorId = original.comprobante.proveedorId;
  const surtido = await db.codigoProveedorSurtido.findUnique({
    where: { codigo_surtido_unico_por_proveedor: { grupoId, proveedorId, codigoInterno: clave.codigoInterno } },
  });
  if (!surtido) return null;
  const sigueUsandolo = await renglonesQueUsanElSurtido(db, { grupoId, proveedorId, codigoInterno: clave.codigoInterno, excepto: [original.id, ...excepto] });
  const libre = sigueUsandolo.length === 0;
  return {
    surtido,
    sigueUsandolo,
    reactivar: libre ? [...(surtido.vinculosDesactivados ?? [])] : [],
    borrar: libre && surtido.creadoPorLineaId != null,
  };
}

/**
 * Deshace, dentro de la transacción, lo que dejó una división: sus partes, sus
 * líneas del pedido y, con las reglas de arriba, el surtido y los vínculos que
 * dio de baja. No toca el `divididoEn` del original: lo decide quien llama
 * (volver a dividir lo deja puesto).
 */
async function deshacerEnLaTransaccion(tx, { original, pedidoId, partes }) {
  await soltarLineasDelPedido(tx, {
    pedidoId,
    renglonIds: partes.map((p) => p.id),
    detalleIds: partes.map((p) => p.pedidoDetalleId),
  });
  if (partes.length) await tx.comprobanteLinea.deleteMany({ where: { id: { in: partes.map((p) => p.id) }, divididaDeId: original.id } });
  const destino = await surtidoAlDeshacer(tx, { original });
  if (!destino) return { surtido: null };
  const { surtido, reactivar, borrar, sigueUsandolo } = destino;
  const reactivados = reactivar.length
    ? (await tx.productoCodigoProveedor.findMany({ where: { id: { in: reactivar }, activo: false }, select: { id: true } })).map((v) => v.id)
    : [];
  if (reactivados.length) await tx.productoCodigoProveedor.updateMany({ where: { id: { in: reactivados } }, data: { activo: true } });
  if (borrar) await tx.codigoProveedorSurtido.delete({ where: { id: surtido.id } });
  // Lo que pasó, para la Bitácora de quien llama. `limpiar`: el surtido queda
  // (existía antes de dividir) y sus vínculos anotados ya volvieron, así que
  // su lista se vacía. La vacía quien llama, en la transacción que escribe la
  // fila de la Bitácora: deshacer con un `update` al lado de la fila, volver a
  // dividir en el `update` del surtido que ya hace.
  return { surtido: { fila: surtido, borrado: borrar, sigueUsandolo, reactivados, limpiar: !borrar && reactivar.length > 0 } };
}

/** El surtido al deshacer, como lo cuenta la Bitácora. */
function surtidoParaLaBitacora(s) {
  if (!s) return null;
  const { fila, borrado, sigueUsandolo, reactivados } = s;
  const candidatos = `Candidatos ${(fila.candidatos ?? []).join(", ")}`;
  return {
    codigo: fila.codigoInterno,
    antes: candidatos,
    despues: borrado ? null : sigueUsandolo.length ? `${candidatos} (lo sigue usando el renglón ${sigueUsandolo.join(", ")})` : `${candidatos} (existía antes de dividir)`,
    vinculos: reactivados.map((id) => ({ id, antes: "De baja", despues: "Activo" })),
    datos: {
      [borrado ? "baja" : "sigue"]: { id: fila.id, candidatos: fila.candidatos ?? [], vinculosReactivados: reactivados, sigueUsandolo },
    },
  };
}

/**
 * DESHACE UNA DIVISIÓN DENTRO DE UNA TRANSACCIÓN: lo único que deshace. Lo
 * usan `deshacerDivision` (la ruta DELETE dividir-renglon y la herramienta
 * deshacer_division_renglon) y el borrado de un comprobante
 * (`deshacerDivisionesDelComprobante`). Escribe su fila en la Bitácora.
 */
async function deshacerLaDivision(tx, { original, pedidoId, localId, grupoId }) {
  const partes = await partesDe(tx, original);
  const partesAntes = await partesParaLaBitacora(tx, partes.map((p) => p.id));
  const { surtido } = await deshacerEnLaTransaccion(tx, { original, pedidoId, partes });
  if (surtido?.limpiar) await tx.codigoProveedorSurtido.update({ where: { id: surtido.fila.id }, data: { vinculosDesactivados: [] } });
  await tx.comprobanteLinea.update({ where: { id: original.id }, data: { divididoEn: null } });
  await anotarLaDivision(tx, {
    accion: "comprobante.deshacer_division",
    original,
    localId,
    grupoId,
    partesAntes,
    partesDespues: [],
    surtido: surtidoParaLaBitacora(surtido),
  });
  return { partes: partes.length, surtido };
}

/** Los renglones del papel divididos de un comprobante, con lo que el motor necesita. */
function divididosDelComprobante(db, comprobanteId) {
  return db.comprobanteLinea.findMany({
    where: { comprobanteId, divididoEn: { not: null }, divididaDeId: null },
    select: SELECT_RENGLON,
    orderBy: { orden: "asc" },
  });
}

/**
 * ANTES DE BORRAR UN COMPROBANTE, DESHACE SUS DIVISIONES, en la transacción
 * del borrado y con la misma función que el botón de deshacer. Así no quedan
 * surtidos huérfanos ni vínculos de baja. Sin el chequeo de "ya decidido":
 * borrar el comprobante ya descarta lo decidido sobre sus renglones.
 *
 * @returns `[{ lineaId, partes, surtido }]` una por división deshecha
 */
export async function deshacerDivisionesDelComprobante(tx, { comprobanteId, pedidoId, localId, grupoId }) {
  const hechas = [];
  for (const original of await divididosDelComprobante(tx, comprobanteId)) {
    const r = await deshacerLaDivision(tx, { original, pedidoId, localId, grupoId });
    hechas.push({ lineaId: original.id, ...r });
  }
  return hechas;
}

/**
 * Lo que borrar un comprobante va a deshacer, sin escribir nada: cada renglón
 * dividido con sus partes y qué le pasa a cada surtido. Lo muestra la
 * previsualización de borrar_recepcion_preparada.
 */
export async function divisionesQueDeshaceBorrar(db, { comprobanteId }) {
  const originales = await divididosDelComprobante(db, comprobanteId);
  const ids = originales.map((o) => o.id);
  const divisiones = [];
  const surtidos = new Map();
  for (const original of originales) {
    const partes = await partesDe(db, original);
    divisiones.push({ lineaId: original.id, texto: original.textoCrudo, partes: partes.map((p) => p.id) });
    const destino = await surtidoAlDeshacer(db, { original, excepto: ids });
    if (destino && !surtidos.has(destino.surtido.id)) {
      surtidos.set(destino.surtido.id, {
        id: destino.surtido.id,
        codigoInterno: destino.surtido.codigoInterno,
        candidatos: destino.surtido.candidatos ?? [],
        borrar: destino.borrar,
        reactivar: destino.reactivar,
        sigueUsandolo: destino.sigueUsandolo,
      });
    }
  }
  return { divisiones, surtidos: [...surtidos.values()] };
}

// ── LA BITÁCORA DE LA DIVISIÓN (2026-12-05) ─────────────────────────────
//
// Dividir, modificar (volver a dividir) y deshacer escriben su fila en la
// MISMA transacción, con `registrarEnBitacora`. El `update` del original lo
// bufferea el interceptor (ComprobanteLinea está en su lista); esta fila lo
// cuenta, con las partes y el surtido, y el flush no lo repite (`absorbe`).

/** Las partes como se leen en la Bitácora: producto, unidades, importe. */
async function partesParaLaBitacora(tx, ids) {
  if (!ids.length) return [];
  const filas = await tx.comprobanteLinea.findMany({
    where: { id: { in: ids } },
    orderBy: { orden: "asc" },
    select: { id: true, orden: true, textoCrudo: true, cantidad: true, subtotalCorregido: true, subtotalImpreso: true },
  });
  return filas.map((f) => ({
    id: f.id,
    texto: `${f.textoCrudo} · ${String(f.cantidad)} u.${f.subtotalCorregido != null || f.subtotalImpreso != null ? ` = ${String(f.subtotalCorregido ?? f.subtotalImpreso)}` : ""}`,
  }));
}

async function anotarLaDivision(tx, { accion, original, localId, grupoId, partesAntes, partesDespues, surtido }) {
  const nombre = `Comprobante #${original.comprobanteId}`;
  const renglon = `Producto ${original.orden}${original.codigoProveedor ? ` (${original.codigoProveedor})` : ""}`;
  const campos = [
    {
      label: renglon,
      antes: partesAntes.length ? `Dividido en ${partesAntes.length}` : `${original.textoCrudo} · ${String(original.cantidad)}`,
      despues: partesDespues.length ? `Dividido en ${partesDespues.length}` : `${original.textoCrudo} · ${String(original.cantidad)}`,
    },
    ...partesAntes.map((p) => ({ label: `Parte #${p.id}`, antes: p.texto, despues: null })),
    ...partesDespues.map((p) => ({ label: `Parte #${p.id}`, antes: null, despues: p.texto })),
  ];
  if (surtido) campos.push({ label: `Surtido ${surtido.codigo}`, antes: surtido.antes, despues: surtido.despues });
  // Los vínculos de código que la división apagó o que deshacerla reactivó.
  for (const v of surtido?.vinculos ?? []) campos.push({ label: `Vínculo de código #${v.id}`, antes: v.antes, despues: v.despues });
  await registrarEnBitacora(tx, {
    accion,
    entidad: "Comprobante",
    entidadId: original.comprobanteId,
    entidadNombre: nombre,
    localId: localId ?? null,
    grupoId: grupoId ?? null,
    absorbe: ["ComprobanteLinea"],
    cambios: [
      {
        entidad: "Comprobante",
        nombre,
        id: String(original.comprobanteId),
        renglonId: original.id,
        partesBorradas: partesAntes.map((p) => p.id),
        partesCreadas: partesDespues.map((p) => p.id),
        ...(surtido ? { surtido: surtido.datos } : {}),
        campos,
      },
    ],
  });
}

/**
 * Lo que vale una parte antes de repartir el redondeo, en centavos: su importe,
 * o su precio por unidad, o el del papel, por sus unidades. Lo usan las cuentas
 * y la vista previa de una división que todavía no cierra.
 */
function centavosDeLaParte(p, precioDelPapel) {
  if (p.importe != null) return centavos(p.importe);
  return centavos((p.precioUnitario != null ? p.precioUnitario : precioDelPapel) * p.cantidad);
}

/** Una parte como llega del pedido: números o null. */
const parteNormalizada = (p) => ({
  productoId: Number(p?.productoId),
  cantidad: num(p?.cantidad),
  importe: num(p?.importe),
  precioUnitario: num(p?.precioUnitario),
});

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
  const normalizadas = lista.map(parteNormalizada);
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
  const cents = normalizadas.map((p) => centavosDeLaParte(p, precioDelPapel));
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
 * es la cantidad del papel por esa escala.
 *
 * Sin producto —el caso de un surtido, que no es de ningún sabor— o con la
 * escala dudosa, lo que el renglón dice por su cuenta en qué viene
 * (`unidadesQueDiceElRenglon`, la misma lectura que usa la recepción para
 * deducir la escala): "7 CJ x12" son 7 cajas de 12, 84 unidades. Antes se
 * tomaban 7, y repartir 3/3/1 cajas entraba como 3 unidades en vez de 36
 * (2026-12-07). Si el renglón no lo dice, la cantidad del papel es de
 * unidades: no hay de dónde sacar otra.
 */
export function unidadesDelRenglon(analizado, cantidad, enQueViene = null) {
  const u = analizado?.unidad ?? null;
  const porFacturada = Number(u?.unidadesPorFacturada);
  const dudosa = u?.requiereDecision === true || u?.unidad === "NO_SE_PUEDE_DECIDIR";
  if (analizado?.productoBaseId != null && porFacturada > 0 && !dudosa) {
    return { unidades: redondear(cantidad * porFacturada, 3), unidadesPorCosaDelPapel: porFacturada };
  }
  const porCaja = unidadesQueDiceElRenglon(enQueViene);
  if (Number.isInteger(porCaja) && porCaja > 1) {
    return { unidades: redondear(cantidad * porCaja, 3), unidadesPorCosaDelPapel: porCaja };
  }
  return { unidades: cantidad, unidadesPorCosaDelPapel: 1 };
}

/**
 * ¿La cantidad del papel ya se pasó a unidades, a mano? #1227: el papel dice 4
 * combos "bulto de 12" y alguien puso 48. Volver a multiplicar por la caja daría
 * 576. Se sabe porque lo puesto es lo leído por lo que trae cada bulto; una
 * corrección de bultos (7 por 8) sigue siendo de bultos.
 */
async function yaSeCorrigioAUnidades(db, original) {
  const porCaja = unidadesQueDiceElRenglon(original.enQueViene);
  if (!(porCaja > 1)) return false;
  const primera = await db.correccionManualRenglon.findFirst({
    where: { comprobanteId: original.comprobanteId, orden: original.orden },
    orderBy: { id: "asc" },
    select: { leido: true },
  });
  const leida = num(primera?.leido?.cantidad);
  return leida > 0 && centavos(leida * porCaja) === centavos(original.cantidad);
}

/** "84 unidades (7 cajas x12)", o "84 unidades" si el papel ya cuenta unidades. */
export function textoDeLaCantidad({ cantidad, cantidadEnUnidades, unidadesPorCosaDelPapel }) {
  const u = `${unidadesEnTexto(cantidadEnUnidades)} ${Number(cantidadEnUnidades) === 1 ? "unidad" : "unidades"}`;
  if (!(Number(unidadesPorCosaDelPapel) > 1)) return u;
  return `${u} (${unidadesEnTexto(cantidad)} ${Number(cantidad) === 1 ? "caja" : "cajas"} x${unidadesPorCosaDelPapel})`;
}

/** Cómo quedó cada parte, con las mismas cuentas que `preparar_recepcion_factura`. */
async function respuestaDeLaDivision(db, { grupoId, localId, original, pedidoId, renglon }) {
  const conciliacion = await cargarConciliacion(db, { grupoId, localId, pedidoId });
  return partesDeLaConciliacion({ conciliacion, original, renglon });
}

/**
 * Las partes de un renglón, leídas de una conciliación —la guardada o la de la
 * vista previa—, y su suma contra el renglón del papel.
 */
function partesDeLaConciliacion({ conciliacion, original, renglon }) {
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
  const contraElRenglon = {
    unidades: redondear(sumaUnidades - renglon.cantidadEnUnidades, 3),
    importe: redondear(sumaImporte - renglon.subtotal),
  };
  return {
    renglonDelPapel: renglon,
    partes,
    suma: {
      unidades: sumaUnidades,
      importe: sumaImporte,
      contraElRenglon,
      cierra: sumaUnidades === renglon.cantidadEnUnidades && sumaImporte === renglon.subtotal,
      control: controlContraElPapel({ renglon, sumaUnidades, sumaImporte, contraElRenglon }),
    },
  };
}

const unidadesEnTexto = (v) => Number(v).toLocaleString("es-AR", { maximumFractionDigits: 3 });

/**
 * EL CONTROL CONTRA LA FACTURA, DICHO: lo que muestra el pie de la hoja de
 * dividir ("84 de 84", "Faltan 2 (82 de 84)", "Faltan $17.200,00"). Lo dice el
 * motor para que la pantalla no haga ninguna cuenta.
 */
function controlContraElPapel({ renglon, sumaUnidades, sumaImporte, contraElRenglon }) {
  const de = (suma, papel) => `${suma} de ${papel}`;
  const faltanOSobran = (d) => (d > 0 ? "Sobran" : "Faltan");
  const unidadesCierran = contraElRenglon.unidades === 0;
  const importeCierra = contraElRenglon.importe === 0;
  const uSuma = unidadesEnTexto(sumaUnidades);
  const uPapel = unidadesEnTexto(renglon.cantidadEnUnidades);
  return {
    unidades: {
      cierra: unidadesCierran,
      texto: unidadesCierran
        ? de(uSuma, uPapel)
        : `${faltanOSobran(contraElRenglon.unidades)} ${unidadesEnTexto(Math.abs(contraElRenglon.unidades))} (${de(uSuma, uPapel)})`,
    },
    importe: {
      cierra: importeCierra,
      texto: importeCierra
        ? de(formatearMoneda(sumaImporte), formatearMoneda(renglon.subtotal))
        : `${faltanOSobran(contraElRenglon.importe)} ${formatearMoneda(Math.abs(contraElRenglon.importe))}`,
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
  const prep = await prepararLaDivision(db, { grupoId, localId, lineaId });
  if (!prep.ok) return prep;
  const { original, pedido, anteriores, renglon } = prep;

  const cuentas = cuentasDeLaDivision({
    original: { unidades: renglon.cantidadEnUnidades, subtotal: renglon.subtotal, costoFinal: renglon.costoFinal },
    partes,
  });
  if (!cuentas.ok) return cuentas;

  // ── LOS PRODUCTOS, EN ESTA UBICACIÓN ──────────────────────────────────
  const ids = cuentas.partes.map((p) => p.productoId);
  const productos = await productosDeLasPartes(db, { grupoId, localId, ids });
  if (!productos.ok) return productos;
  const { porBase } = productos;

  const clave = claveDelSurtido({ codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo });
  const proveedorId = original.comprobante.proveedorId;
  const pedidas = cuentas.partes.map((p) => ({ ...p, productoLocalId: porBase.get(p.productoId).id }));

  const escrita = await db.$transaction(async (tx) => {
    // ── LOS CHEQUEOS, ADENTRO Y CON LA FILA DEL PEDIDO TOMADA (2026-12-07) ──
    //
    // Lo de `prepararLaDivision` se leyó afuera: dos toques seguidos —o un
    // reintento— lo leían los dos igual y los dos creaban las partes. Acá se
    // toma `FOR UPDATE` sobre el pedido, el mismo candado que toman confirmar
    // la recepción (`recibir/[id]`) y borrar el comprobante, y se vuelve a
    // mirar lo que importa: que no se haya confirmado, qué partes tiene hoy el
    // renglón y si alguien ya decidió algo sobre ellas.
    await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedido.id} FOR UPDATE`;
    const ahora = await tx.comprobanteLinea.findUnique({
      where: { id: original.id },
      select: {
        divididoEn: true,
        comprobante: { select: { estado: true, confirmadoEn: true } },
      },
    });
    const pedidoAhora = await tx.pedidoProveedor.findUnique({ where: { id: pedido.id }, select: { estado: true } });
    if (!ahora || ahora.comprobante.estado === "ANULADO" || ahora.comprobante.confirmadoEn != null || pedidoAhora?.estado !== "ENVIADO") {
      return rechazo(MOTIVO_DIVISION.YA_CONFIRMADA, "Esa recepción ya se confirmó o cambió mientras se dividía: no se tocó nada.");
    }
    const vigentes = ahora.divididoEn != null ? await partesDe(tx, original) : [];
    // La misma división que ya está —el segundo toque, el reintento—: se
    // devuelve lo hecho, sin volver a escribir.
    if (mismasPartes(vigentes, pedidas)) return { yaEstaba: true };
    if (await yaDecidido(tx, vigentes)) {
      return rechazo(
        MOTIVO_DIVISION.YA_DECIDIDO,
        "Ese renglón ya tiene un precio aceptado o cantidades contadas: dividirlo las perdería. Deshacé eso primero."
      );
    }
    // Volver a dividir reemplaza la división que hay AHORA, no la que se leyó
    // antes de tomar el candado.
    const anteriores = vigentes;
    const partesAntes = await partesParaLaBitacora(tx, anteriores.map((p) => p.id));
    // Con las reglas del surtido de siempre (`deshacerEnLaTransaccion`): si
    // ningún otro renglón lo usa, sus vínculos vuelven y, si nació con una
    // división, se borra; lo de abajo lo vuelve a anotar.
    let surtidoAnterior = null;
    let deshecho = null;
    if (anteriores.length) {
      const { surtido: s } = await deshacerEnLaTransaccion(tx, { original, pedidoId: pedido.id, partes: anteriores });
      deshecho = s;
      if (s?.borrado) surtidoAnterior = { ...s.fila, vinculosReactivados: s.reactivados };
    }
    const reactivados = deshecho?.reactivados ?? [];
    // La línea del pedido del original se va si era solo suya: la reemplazan
    // las de las partes, que arma la siembra.
    await soltarLineasDelPedido(tx, { pedidoId: pedido.id, renglonIds: [original.id], detalleIds: [original.pedidoDetalleId] });

    // El número de renglón de cada parte, después del último del papel —con el
    // original y todo, para no repetir ninguno—.
    const ultimo = await tx.comprobanteLinea.aggregate({ where: { comprobanteId: original.comprobanteId }, _max: { orden: true } });
    let orden = Number(ultimo._max.orden ?? 0);
    const creadas = [];
    for (const p of cuentas.partes) {
      const c = await tx.comprobanteLinea.create({
        data: datosDeLaParte({ original, renglon, parte: p, pl: porBase.get(p.productoId), orden: ++orden }),
        select: { id: true },
      });
      creadas.push(c.id);
    }

    await tx.comprobanteLinea.update({
      where: { id: original.id },
      data: { divididoEn: new Date(), pedidoDetalleId: null },
    });

    // ── EL SURTIDO ──────────────────────────────────────────────────────
    let surtido = surtidoAnterior
      ? {
          codigo: surtidoAnterior.codigoInterno,
          antes: `Candidatos ${(surtidoAnterior.candidatos ?? []).join(", ")}`,
          despues: null,
          datos: { baja: { id: surtidoAnterior.id, candidatos: surtidoAnterior.candidatos ?? [], vinculosReactivados: surtidoAnterior.vinculosReactivados } },
        }
      : null;
    if (clave) {
      const existente = await tx.codigoProveedorSurtido.findUnique({
        where: { codigo_surtido_unico_por_proveedor: { grupoId, proveedorId, codigoInterno: clave.codigoInterno } },
      });
      const contradicen = (await vinculosQueApagaLaDivision(tx, { grupoId, original })).map((v) => v.id);
      if (contradicen.length) {
        await tx.productoCodigoProveedor.updateMany({ where: { id: { in: contradicen } }, data: { activo: false } });
      }
      const candidatosAntes = existente ? existente.candidatos ?? [] : null;
      const candidatosDespues = existente ? [...new Set([...(existente.candidatos ?? []), ...ids])] : ids;
      surtido = {
        codigo: clave.codigoInterno,
        // Si la división anterior lo había creado y recién se borró, el
        // "antes" es el que tenía: el alta de ahora lo repone.
        antes: candidatosAntes ? `Candidatos ${candidatosAntes.join(", ")}` : surtido?.antes ?? null,
        despues: `Candidatos ${candidatosDespues.join(", ")}`,
        // Lo que cambió de verdad: un vínculo que deshacer reactivó y esta
        // división volvió a apagar quedó como estaba.
        vinculos: [
          ...reactivados.filter((id) => !contradicen.includes(id)).map((id) => ({ id, antes: "De baja", despues: "Activo" })),
          ...contradicen.filter((id) => !reactivados.includes(id)).map((id) => ({ id, antes: "Activo", despues: "De baja" })),
        ],
        datos: {
          ...(surtido?.datos ?? {}),
          ...(deshecho && !deshecho.borrado && reactivados.length ? { sigue: { id: deshecho.fila.id, vinculosReactivados: reactivados } } : {}),
          [existente ? "amplia" : "alta"]: { codigo: clave.codigoInterno, candidatosAntes, candidatos: candidatosDespues, vinculosDesactivados: contradicen },
        },
      };
      if (existente) {
        // Los vínculos que apagó ESTA división se anotan siempre, aunque el
        // surtido no lo haya creado ella: deshacer los tiene que reactivar. Si
        // la división anterior se acaba de deshacer y sus vínculos volvieron
        // (`limpiar`), la lista vieja ya se consumió y no se arrastra.
        const anotados = deshecho?.limpiar ? [] : existente.vinculosDesactivados ?? [];
        await tx.codigoProveedorSurtido.update({
          where: { id: existente.id },
          data: {
            candidatos: [...new Set([...(existente.candidatos ?? []), ...ids])],
            vinculosDesactivados: [...new Set([...anotados, ...contradicen])],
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

    await anotarLaDivision(tx, {
      accion: anteriores.length ? "comprobante.modificar_division" : "comprobante.dividir_renglon",
      original,
      localId,
      grupoId,
      partesAntes,
      partesDespues: await partesParaLaBitacora(tx, creadas),
      surtido,
    });
    return { reemplazo: anteriores.length > 0 };
  });
  if (escrita.ok === false) return escrita;

  // ── LAS LÍNEAS DEL PEDIDO DE LAS PARTES ────────────────────────────────
  //
  // La misma siembra que corre al leer: cada parte entra con su producto y en
  // la escala que dicta su factor. Si no se pudo, la división se deshace: una
  // parte sin línea de pedido no se puede recibir. Si la división ya estaba,
  // la siembra ya corrió con ella.
  if (!escrita.yaEstaba) {
    const siembra = await sembrarPedidoDesdeFactura(db, { pedidoId: pedido.id, grupoId, localId });
    if (siembra?.ok === false) {
      await deshacerDivision(db, { grupoId, localId, lineaId: original.id });
      return rechazo(MOTIVO_DIVISION.NO_SE_PUEDE, "No se pudieron armar las líneas del pedido de las partes: la división se deshizo.", 500);
    }
  }

  return {
    ok: true,
    lineaId: original.id,
    pedidoId: pedido.id,
    comprobanteId: original.comprobanteId,
    yaEstabaDividido: escrita.yaEstaba === true,
    reemplazoUnaDivision: escrita.reemplazo === true,
    precioDelPapelPorUnidad: cuentas.precioDelPapelPorUnidad,
    surtido: clave ? { codigo: clave.codigoInterno, candidatos: ids } : null,
    ...(await respuestaDeLaDivision(db, { grupoId, localId, original, pedidoId: pedido.id, renglon })),
  };
}

/**
 * CÓMO QUEDARÍA LA DIVISIÓN, SIN ESCRIBIR NADA: la vista previa de la hoja
 * "Dividir renglón". Las partes se arman en memoria con lo mismo que usa
 * `dividirRenglon` (`datosDeLaParte`) y pasan por la misma conciliación, así la
 * conversión, el precio y el porcentaje contra el ERP son los que van a quedar.
 *
 * A diferencia de dividir, NO rechaza lo que no cierra: devuelve cada parte a
 * su importe sin repartir el redondeo, `cierra: false` y el porqué, que es lo
 * que la hoja muestra mientras se cargan las cantidades. Sí rechaza lo que no
 * se puede dividir (confirmada, una parte, no es mercadería...).
 */
export async function simularDivision(db, { grupoId, localId, lineaId, partes }) {
  const prep = await prepararLaDivision(db, { grupoId, localId, lineaId });
  if (!prep.ok) return prep;
  const { original, pedido, anteriores, renglon } = prep;

  const cuentas = cuentasDeLaDivision({
    original: { unidades: renglon.cantidadEnUnidades, subtotal: renglon.subtotal, costoFinal: renglon.costoFinal },
    partes,
  });
  const lista = (Array.isArray(partes) ? partes : []).map(parteNormalizada).filter((p) => p.productoId > 0 && p.cantidad > 0);
  const conImporte = cuentas.ok ? cuentas.partes : sinRepartir({ renglon, partes: lista });

  const productos = await productosDeLasPartes(db, { grupoId, localId, ids: conImporte.map((p) => p.productoId) });
  if (!productos.ok) return productos;
  const sinteticas = conImporte.map((p, i) => ({
    ...COLUMNAS_DE_UNA_LINEA_NUEVA,
    ...datosDeLaParte({ original, renglon, parte: p, pl: productos.porBase.get(p.productoId), orden: 1e6 + i }),
    // Un id que no existe en la base: la parte todavía no se guardó.
    id: -(i + 1),
  }));
  const conciliacion = await cargarConciliacion(db, {
    grupoId,
    localId,
    pedidoId: pedido.id,
    comoQuedaria: (guardado) => comoQuedariaDividido(db, { grupoId, localId, original, anteriores, sinteticas, ...guardado }),
  });
  return {
    ok: true,
    simulacion: true,
    lineaId: original.id,
    pedidoId: pedido.id,
    comprobanteId: original.comprobanteId,
    precioDelPapelPorUnidad: redondear(renglon.subtotal / renglon.cantidadEnUnidades, 6),
    // Qué vínculos de código va a dar de baja guardar, dichos (2026-12-07):
    // con código, solo los de ese código; sin código, solo los del texto exacto.
    vinculosQueSeApagan: claveDelSurtido({ codigoProveedor: original.codigoProveedor, textoCrudo: original.textoCrudo })
      ? (await vinculosQueApagaLaDivision(db, { grupoId, original })).map(vinculoQueSeApaga)
      : [],
    // Si guardar se rechazaría, por qué: la hoja apaga el botón y lo dice.
    sePuedeGuardar: cuentas.ok,
    motivo: cuentas.ok ? null : cuentas.motivo,
    porque: cuentas.ok ? null : cuentas.porque,
    ...partesDeLaConciliacion({ conciliacion, original, renglon }),
    // Cada parte como una fila de Recibir mercadería, en el orden en que se
    // pidieron: la hoja la dibuja con las mismas funciones que la tarjeta
    // (`renglonesDeLaTarjeta`), así la hoja y la tarjeta dicen lo mismo.
    filas: (conciliacion?.grupos ?? [])
      .flatMap((g) => g.filas ?? [])
      .filter((f) => f.divididaDeId === original.id && f.lineaId < 0)
      .sort((a, b) => b.lineaId - a.lineaId)
      .map((f) => ({ ...f, variacionNormalPct: conciliacion.variacionNormalPct })),
  };
}

/**
 * LOS PAPELES Y LAS LÍNEAS DEL PEDIDO COMO QUEDARÍAN DESPUÉS DE DIVIDIR, en
 * memoria y con los mismos pasos que `dividirRenglon`:
 *
 * 1. el renglón original y sus partes anteriores salen; entran las partes nuevas;
 * 2. se sueltan las líneas del pedido que solo usaban esos renglones
 *    (`soltarLineasDelPedido`, con la misma regla);
 * 3. la siembra decide qué líneas crea o rehace y qué renglón ata
 *    (`loQueDecideLaSiembra`, la misma que escribe al guardar), y se aplica acá.
 *
 * Sin el paso 3, una parte nueva no tenía su línea del pedido y la hoja la
 * mostraba "3 u" y sin precio del ERP, mientras la recepción guardada decía
 * "3 PACK x12" y "−14,7 %" (#915, Cosmic y Jungle).
 */
async function comoQuedariaDividido(db, { grupoId, localId, original, anteriores, sinteticas, pedido, comprobantes, detalles }) {
  const fuera = new Set([original.id, ...anteriores.map((p) => p.id)]);
  const papeles = comprobantes.map((c) =>
    c.id !== original.comprobanteId
      ? c
      : { ...c, lineas: [...c.lineas.filter((l) => !fuera.has(l.id) && l.divididaDeId !== original.id), ...sinteticas] }
  );

  const vigentes = comprobantes.flatMap((c) => c.lineas ?? []);
  const sueltas = new Set(
    [original.pedidoDetalleId, ...anteriores.map((p) => p.pedidoDetalleId)]
      .filter((id) => id != null)
      .filter((id) => !vigentes.some((l) => l.pedidoDetalleId === id && !fuera.has(l.id)))
  );
  const quedan = detalles.filter((d) => !sueltas.has(d.id));

  const { cambios } = await loQueDecideLaSiembra(db, { pedido, grupoId, localId, comprobantes: papeles, detalles: quedan });
  if (!cambios) return { comprobantes: papeles, detalles: quedan };

  // Las líneas nuevas, con la forma de las guardadas: el producto se lee con
  // el mismo `select` que usa la conciliación. Un id que no existe en la base.
  const productos = await db.productoLocal.findMany({
    where: { id: { in: cambios.crear.map((c) => c.data.productoLocalId) } },
    select: DETALLE_SELECT.producto.select,
  });
  const productoPorId = new Map(productos.map((p) => [p.id, p]));
  const idDeLaNueva = new Map(cambios.crear.map((c, i) => [c.productoBaseId, -(i + 1)]));
  const nuevas = cambios.crear.map((c) => ({
    id: idDeLaNueva.get(c.productoBaseId),
    cantidad: c.data.cantidad, precioCosto: c.data.precioCosto, unidad: c.data.unidad,
    cantidadRecibida: null, kgRecibidos: null, unidadesSueltas: null, motivoPrincipal: null, motivoDetalle: null,
    unidadesFisicas: null, llegoSinPapel: null,
    productoLocalId: c.data.productoLocalId,
    producto: productoPorId.get(c.data.productoLocalId) ?? null,
  }));
  const rehecha = new Map(cambios.rehacer.map((r) => [r.detalleId, r.data]));
  const lineasDelPedido = [...quedan.map((d) => (rehecha.has(d.id) ? { ...d, ...rehecha.get(d.id) } : d)), ...nuevas];

  const detalleDe = new Map([...cambios.enlazar, ...idDeLaNueva]);
  const atada = new Map(cambios.atar.map((a) => [a.lineaId, a]));
  return {
    comprobantes: papeles.map((c) => ({
      ...c,
      lineas: c.lineas.map((l) =>
        atada.has(l.id)
          ? { ...l, productoLocalId: atada.get(l.id).productoLocalId, pedidoDetalleId: detalleDe.get(atada.get(l.id).productoBaseId) }
          : l
      ),
    })),
    detalles: lineasDelPedido,
  };
}

/** Las columnas que una línea recién creada tiene por defecto en la base. */
const COLUMNAS_DE_UNA_LINEA_NUEVA = Object.freeze({
  subtotalCorregido: null, bonificacionPct: null, descuento: null, enQueViene: null, descuentoAplicaA: [],
  pedidoDetalleId: null, precioPedidoPrevio: null, revisadoEnRecepcion: false, revisadoEnRecepcionAt: null,
  propuestaIa: null, costoEscrito: false, noVino: false, corregidoAManoEn: null,
});

/**
 * Las partes de una división que todavía no cierra: cada una a su importe
 * —el propio, su precio por unidad o el del papel— sin repartir el redondeo, y
 * el costo final del lector en la misma proporción del subtotal.
 */
function sinRepartir({ renglon, partes }) {
  const precioDelPapel = renglon.subtotal / renglon.cantidadEnUnidades;
  const totalCents = centavos(renglon.subtotal);
  const costoFinal = num(renglon.costoFinal);
  return partes.map((p) => {
    const cents = centavosDeLaParte(p, precioDelPapel);
    return {
      productoId: p.productoId,
      cantidad: p.cantidad,
      importe: pesos(cents),
      costoFinal: costoFinal != null ? pesos(Math.round((centavos(costoFinal) * cents) / totalCents)) : null,
    };
  });
}

/**
 * Lo que comparten dividir y simular: el renglón original, si se puede tocar,
 * sus partes anteriores y el renglón del papel como estaba.
 */
async function prepararLaDivision(db, { grupoId, localId, lineaId }) {
  const r = await renglonQueSePuedeTocar(db, { grupoId, localId, lineaId });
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
  // Uno guardado antes de que existiera el texto de la cantidad, lo dice igual.
  if (renglon && !renglon.textoDeLaCantidad) renglon = { ...renglon, textoDeLaCantidad: textoDeLaCantidad(renglon) };
  if (!renglon) {
    const conciliacion = await cargarConciliacion(db, { grupoId, localId, pedidoId: pedido.id });
    const analizado = (conciliacion?.analizados ?? []).flatMap((c) => c.lineas ?? []).find((l) => l.id === original.id);
    const cantidad = Number(original.cantidad);
    const { unidades, unidadesPorCosaDelPapel } = (await yaSeCorrigioAUnidades(db, original))
      ? { unidades: cantidad, unidadesPorCosaDelPapel: 1 }
      : unidadesDelRenglon(analizado, cantidad, original.enQueViene);
    const subtotal = num(original.subtotalCorregido ?? original.subtotalImpreso);
    renglon = {
      lineaId: original.id,
      renglon: original.orden,
      descripcion: original.textoCrudo,
      codigoProveedor: original.codigoProveedor ?? null,
      cantidad,
      cantidadEnUnidades: unidades,
      unidadesPorCosaDelPapel,
      textoDeLaCantidad: textoDeLaCantidad({ cantidad, cantidadEnUnidades: unidades, unidadesPorCosaDelPapel }),
      subtotal,
      // "84 unidades × $8.600": lo dice el motor, así la pantalla no divide.
      // Queda guardado con el renglón, y con eso la recepción lo puede decir
      // después de dividir.
      precioPorUnidad: subtotal != null && unidades > 0 ? redondear(subtotal / unidades, 6) : null,
      costoFinal: num(original.costoFinalRenglon),
    };
  }
  return { ok: true, original, pedido, anteriores, renglon };
}

/** Los productos de las partes en esta ubicación, por id de producto; o un rechazo. */
async function productosDeLasPartes(db, { grupoId, localId, ids }) {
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
  return { ok: true, porBase };
}

/**
 * Una parte como fila de `ComprobanteLinea`. Lo mismo para guardarla
 * (`dividirRenglon`) que para mostrar cómo quedaría (`simularDivision`).
 */
function datosDeLaParte({ original, renglon, parte: p, pl, orden }) {
  const interno = num(original.internoUnitario);
  const peso = num(original.pesoKg);
  return {
    comprobanteId: original.comprobanteId,
    orden,
    textoCrudo: `${original.textoCrudo} · ${pl.base.nombre}`,
    codigoProveedor: null,
    cantidad: p.cantidad,
    netoUnitario: Math.round((p.importe / p.cantidad) * 1e6) / 1e6,
    subtotalImpreso: p.importe,
    pesoKg: peso != null ? redondear((peso * p.cantidad) / renglon.cantidadEnUnidades, 3) : null,
    // Los internos del papel son por cosa del papel; la parte va por unidad.
    internoUnitario: interno != null ? Math.round((interno / renglon.unidadesPorCosaDelPapel) * 1e6) / 1e6 : null,
    ivaPct: original.ivaPct,
    costoFinalRenglon: p.costoFinal,
    tipoRenglon: original.tipoRenglon,
    unidadElegida: UNIDAD.POR_UNIDAD,
    productoLocalId: pl.id,
    divididaDeId: original.id,
    renglonOriginal: renglon,
  };
}

/**
 * DESHACE la división de un renglón: borra sus partes y el renglón del papel
 * vuelve a ser el que cuenta, como estaba. `lineaId` puede ser el original o
 * cualquiera de sus partes.
 */
export async function deshacerDivision(db, { grupoId, localId, lineaId }) {
  const r = await renglonQueSePuedeTocar(db, { grupoId, localId, lineaId });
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
  const { surtido } = await db.$transaction((tx) => deshacerLaDivision(tx, { original, pedidoId: pedido.id, localId, grupoId }));
  // El original vuelve a la siembra: si tenía producto, recupera su línea del pedido.
  await sembrarPedidoDesdeFactura(db, { pedidoId: pedido.id, grupoId, localId });
  return {
    ok: true,
    lineaId: original.id,
    partesBorradas: partes.length,
    surtido: surtido
      ? { codigo: surtido.fila.codigoInterno, borrado: surtido.borrado, sigueUsandolo: surtido.sigueUsandolo, vinculosReactivados: surtido.reactivados }
      : null,
  };
}
