// lib/compras-proveedor/recepcion/reprocesarMacheo.js
//
// VOLVER A CORRER EL MOTOR DE MACHEO SOBRE UNA RECEPCIÓN YA PREPARADA.
//
// ── EL CASO (Arcor #1085, 2026-12-16) ──────────────────────────────────────
//
// La protección de lectura corrida congeló los 65 renglones de la #1085 —64
// con su vínculo único por código—. Arreglado el motor (`lecturaCorrida.js`),
// la recepción seguía igual: la siembra que ata cada renglón a su producto y a
// su línea del pedido corre una vez, al prepararla. Hacía falta volver a
// correrla sin crear la recepción de nuevo ni duplicar el papel.
//
// ── QUÉ HACE, Y QUÉ NO ─────────────────────────────────────────────────────
//
// Es el MISMO motor de siempre, no uno al lado:
//   · en una recepción nacida de la factura, la siembra
//     (`loQueDecideLaSiembra` + `escribirLaSiembra`), recortada a los
//     renglones que no tienen producto;
//   · en un pedido hecho a mano, `vincularContraElPedido`, lo que ya corría al
//     abrir el pedido.
// Solo completa renglones sin producto: lo que una persona resolvió —el
// producto puesto a mano, lo que dijo que no vino— no se toca. No toca stock,
// costos, precios ni deudas, y no confirma nada: escribe el producto del
// renglón y, si hace falta, la línea del pedido que lo recibe.
//
// Lo usan la pantalla de Recibir mercadería (`recepcion/recalcular`, al abrir
// el pedido) y el MCP en dos pasos (`reprocesar_macheo_recepcion`), con la
// misma ruta: `recepcion/reprocesar-macheo`.

import { escribirLaSiembra, loQueDecideLaSiembra, loQueLeeLaSiembra } from "@/lib/compras-proveedor/sembrarPedidoDesdeFactura";
import { vincularContraElPedido } from "@/lib/compras-proveedor/comprobante/vincularContraElPedido";
import { ORIGEN_VINCULO, TEXTO_ORIGEN } from "@/lib/compras-proveedor/comprobante/vinculo";
import { pedidoDeLaUbicacion } from "@/lib/compras/scope";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";

/** Lo que pasa con cada renglón sin producto. */
export const QUEDA = Object.freeze({ SE_ASIGNA: "SE_ASIGNA", PENDIENTE: "PENDIENTE" });

/** Por qué se asigna, por cómo lo encontró el motor. */
export const POR_QUE_SE_ASIGNA = Object.freeze({
  [ORIGEN_VINCULO.CODIGO_PROVEEDOR]: "Código exacto del proveedor: es el producto del vínculo guardado para este código.",
  [ORIGEN_VINCULO.CODIGO_APROXIMADO]:
    "Terminación del código del proveedor: el código guardado lleva un prefijo que el papel no imprime; mismo proveedor y una sola coincidencia.",
  [ORIGEN_VINCULO.ALIAS_DESCRIPCION]: "Por un nombre del proveedor que ya se había asociado a este producto.",
  [ORIGEN_VINCULO.LINEA_DEL_PEDIDO]: "Está en el pedido, con el mismo nombre y un precio que cuadra.",
});

/** Lo que tarda como mucho: el motor relee el catálogo del proveedor adentro. */
export const OPCIONES_TX_REPROCESO = Object.freeze({ maxWait: 10_000, timeout: 60_000 });

/** El renglón, para la vista previa y la respuesta. */
function renglonDeLaVista(f, atada, localPorBase) {
  const base = { renglon: f.orden, lineaId: f.id, codigo: f.codigoProveedor ?? null, descripcion: f.textoCrudo ?? null };
  if (atada) {
    return {
      ...base,
      queda: QUEDA.SE_ASIGNA,
      producto: { productoId: f.productoBaseId, nombre: f.nombreDelProducto ?? null },
      porque: POR_QUE_SE_ASIGNA[f.origen] ?? f.textoOrigen ?? null,
      // Vinculado por el código, pero el papel no dice lo que se aprendió.
      revisar: f.difiereDeLoAprendido?.texto ?? null,
    };
  }
  return {
    ...base,
    queda: QUEDA.PENDIENTE,
    producto: null,
    porque: porQueQuedaPendiente(f, localPorBase),
    candidatos: (f.candidatos ?? [])
      .filter((c) => c.productoBaseId != null)
      .slice(0, 5)
      .map((c) => ({ productoId: c.productoBaseId, nombre: c.nombre ?? null })),
  };
}

/** Por qué el motor no lo asigna solo, en palabras. */
export function porQueQuedaPendiente(f, localPorBase = new Map()) {
  if (f.surtido) return `${TEXTO_ORIGEN[ORIGEN_VINCULO.SURTIDO]} Se reparte con Dividir renglón; no se ata solo.`;
  if (f.posibleLecturaCorrida) return f.problema;
  if (f.productoBaseId != null && !localPorBase.has(f.productoBaseId)) {
    return `El producto ${f.nombreDelProducto ? `«${f.nombreDelProducto}» ` : ""}no está activo en esta ubicación: no se puede atar acá.`;
  }
  if (f.problema) return f.problema;
  const hayCandidatos = (f.candidatos ?? []).length > 0;
  const texto = TEXTO_ORIGEN[f.origen] ?? f.textoOrigen;
  const porCodigo = f.origen === ORIGEN_VINCULO.CODIGO_PROVEEDOR || f.origen === ORIGEN_VINCULO.CODIGO_APROXIMADO;
  if (f.codigoProveedor && !porCodigo) {
    const sinVinculo = `El código ${f.codigoProveedor} no está vinculado a ningún producto de este proveedor`;
    return hayCandidatos && texto ? `${sinVinculo}. No se vincula solo por el nombre: ${texto}` : `${sinVinculo}, y no hay uno parecido.`;
  }
  return texto ? `No se vincula solo. ${texto}` : "No se vincula solo: ningún vínculo por código ni nombre lo resuelve.";
}

/** La huella de lo que se mostró: qué renglón, a qué producto de la ubicación. */
function huellaDe(asignaciones) {
  return JSON.stringify([...asignaciones].map((a) => [a.lineaId, a.productoLocalId]).sort((x, y) => x[0] - y[0]));
}

/** Una recepción nacida de la factura: la siembra, solo para los renglones sin producto. */
async function planDeLaFactura(db, { pedido, grupoId, localId }) {
  const { comprobantes, detalles } = await loQueLeeLaSiembra(db, { pedidoId: pedido.id, grupoId });
  if (!comprobantes.length) return { renglones: [], cambios: null, huella: huellaDe([]) };
  // Lo que una persona dijo que no vino no se ata a nada.
  const noVinieron = new Set(
    (
      await db.comprobanteLinea.findMany({
        where: { noVino: true, comprobante: { grupoId, pedidoId: pedido.id } },
        select: { id: true },
      })
    ).map((x) => x.id)
  );
  const { cambios, analizadas, localPorBase } = await loQueDecideLaSiembra(db, { pedido, grupoId, localId, comprobantes, detalles });
  const sinProducto = analizadas.filter((f) => f.productoLocalId == null && f.envase !== true && !noVinieron.has(f.id));
  const ids = new Set(sinProducto.map((f) => f.id));
  const atar = (cambios?.atar ?? []).filter((a) => ids.has(a.lineaId));
  const bases = new Set(atar.map((a) => a.productoBaseId));
  const detalleDeBase = new Map(cambios?.enlazar ?? []);
  const atadaPor = new Map(atar.map((a) => [a.lineaId, a]));
  return {
    renglones: sinProducto.map((f) => renglonDeLaVista(f, atadaPor.get(f.id), localPorBase)),
    cambios: atar.length
      ? {
          enlazar: cambios.enlazar,
          // La línea del pedido de cada producto que se asigna, y nada más: lo
          // que la siembra corregiría de otras líneas no es de este reproceso.
          crear: cambios.crear.filter((c) => bases.has(c.productoBaseId)),
          rehacer: cambios.rehacer.filter((r) => [...bases].some((b) => detalleDeBase.get(b) === r.detalleId)),
          atar,
        }
      : null,
    huella: huellaDe(atar),
  };
}

/** Un pedido hecho a mano: lo que `vincularContraElPedido` ataría a sus líneas. */
async function planDelPedido(db, { pedido, grupoId, localId }) {
  const { vinculadas } = await vincularContraElPedido(db, { grupoId, localId, pedidoId: pedido.id, soloVer: true });
  const lineas = vinculadas.length
    ? await db.comprobanteLinea.findMany({
        where: { id: { in: vinculadas.map((v) => v.lineaId) } },
        select: { id: true, orden: true, codigoProveedor: true, textoCrudo: true },
      })
    : [];
  const porId = new Map(lineas.map((l) => [l.id, l]));
  const bases = vinculadas.length
    ? await db.productoBase.findMany({ where: { id: { in: [...new Set(vinculadas.map((v) => v.productoBaseId))] } }, select: { id: true, nombre: true } })
    : [];
  const nombreDe = new Map(bases.map((b) => [b.id, b.nombre]));
  const renglones = vinculadas.map((v) => {
    const l = porId.get(v.lineaId);
    return {
      renglon: l?.orden ?? null,
      lineaId: v.lineaId,
      codigo: l?.codigoProveedor ?? null,
      descripcion: l?.textoCrudo ?? null,
      queda: QUEDA.SE_ASIGNA,
      producto: { productoId: v.productoBaseId, nombre: nombreDe.get(v.productoBaseId) ?? null },
      porque: POR_QUE_SE_ASIGNA[ORIGEN_VINCULO.LINEA_DEL_PEDIDO],
      revisar: null,
    };
  });
  return { renglones, cambios: vinculadas.length ? { vinculadas } : null, huella: huellaDe(vinculadas) };
}

const plan = (db, args) => (args.pedido.nacidoDeFactura ? planDeLaFactura(db, args) : planDelPedido(db, args));

function contar(renglones) {
  return {
    seAsignan: renglones.filter((r) => r.queda === QUEDA.SE_ASIGNA).length,
    quedanPendientes: renglones.filter((r) => r.queda === QUEDA.PENDIENTE).length,
  };
}

/**
 * VER O APLICAR EL REPROCESO DE UNA RECEPCIÓN.
 *
 * Sin `aplicar` no escribe nada y devuelve la huella de lo que mostró. Con
 * `aplicar` y esa huella (`esperado`), vuelve a decidir adentro de la
 * transacción, con el pedido tomado, y escribe solo si da lo mismo.
 *
 * @param prisma  el cliente (abre su propia transacción)
 * @returns `{ status, ok, error?, pedido, renglones, seAsignan, quedanPendientes, sePuede, huella?, atadas? }`
 */
export async function reprocesarMacheo(prisma, { grupoId, localId, pedidoId, aplicar = false, esperado = null } = {}) {
  const pedido = await pedidoDeLaUbicacion(prisma, pedidoId, { grupoId, localId }, {
    estado: true, proveedorId: true, nacidoDeFactura: true, proveedor: { select: { nombre: true } },
  });
  if (!pedido) return { status: 404, ok: false, error: `No existe la recepción #${pedidoId}.` };
  const cabecera = { id: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, nacidoDeFactura: pedido.nacidoDeFactura === true };
  if (pedido.estado !== "ENVIADO") {
    return {
      status: 409,
      ok: false,
      pedido: cabecera,
      error: `La recepción #${pedido.id} está ${String(pedido.estado).toLowerCase()}: solo se reprocesa una preparada, antes de confirmarla.`,
    };
  }

  if (!aplicar) {
    const p = await plan(prisma, { pedido, grupoId, localId });
    return { status: 200, ok: true, pedido: cabecera, renglones: p.renglones, ...contar(p.renglones), sePuede: p.cambios != null, huella: p.huella };
  }

  const conflicto = (p) => ({
    status: 409,
    ok: false,
    pedido: cabecera,
    renglones: p.renglones,
    ...contar(p.renglones),
    error: "No se cambió nada: la recepción cambió desde la previsualización (alguien vinculó o quitó un producto). Previsualizá de nuevo.",
  });

  if (!pedido.nacidoDeFactura) {
    // `vincularContraElPedido` abre una transacción por renglón y se cuida
    // solo de no pisar lo que alguien vinculó mientras tanto.
    const p = await planDelPedido(prisma, { pedido, grupoId, localId });
    if (p.huella !== esperado || !p.cambios) return conflicto(p);
    const { vinculadas } = await vincularContraElPedido(prisma, { grupoId, localId, pedidoId: pedido.id });
    await prisma.$transaction((tx) => anotar(tx, { pedido, grupoId, localId, renglones: p.renglones.filter((r) => vinculadas.some((v) => v.lineaId === r.lineaId)) }));
    return { status: 200, ok: true, aplicado: true, pedido: cabecera, renglones: p.renglones, ...contar(p.renglones), atadas: vinculadas.length };
  }

  return prisma.$transaction(async (tx) => {
    // El mismo candado que confirmar, borrar el papel y dividir un renglón.
    await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedido.id} FOR UPDATE`;
    const ahora = await tx.pedidoProveedor.findFirst({ where: { id: pedido.id, grupoId }, select: { estado: true } });
    const p = await planDeLaFactura(tx, { pedido, grupoId, localId });
    if (ahora?.estado !== "ENVIADO" || p.huella !== esperado || !p.cambios) return conflicto(p);
    const atadas = await escribirLaSiembra(tx, p.cambios);
    await anotar(tx, { pedido, grupoId, localId, renglones: p.renglones.filter((r) => r.queda === QUEDA.SE_ASIGNA) });
    return { status: 200, ok: true, aplicado: true, pedido: cabecera, renglones: p.renglones, ...contar(p.renglones), atadas };
  }, OPCIONES_TX_REPROCESO);
}

/**
 * LO QUE CORRE LA PANTALLA AL ABRIR EL PEDIDO (`recepcion/recalcular`): ver y,
 * si hay algo que completar, aplicar lo que se vio. Sin preguntar, como siempre
 * vinculó al abrir; queda en la Bitácora igual que desde el MCP.
 *
 * @returns lo de `reprocesarMacheo`, el de aplicar si se aplicó
 */
export async function completarElMacheo(prisma, { grupoId, localId, pedidoId }) {
  const visto = await reprocesarMacheo(prisma, { grupoId, localId, pedidoId });
  if (!visto.ok || !visto.sePuede) return visto;
  return reprocesarMacheo(prisma, { grupoId, localId, pedidoId, aplicar: true, esperado: visto.huella });
}

/** La fila de la Bitácora: qué renglón quedó con qué producto, y por qué. */
function anotar(tx, { pedido, grupoId, localId, renglones }) {
  const nombre = `Recepción #${pedido.id}${pedido.proveedor?.nombre ? ` · ${pedido.proveedor.nombre}` : ""}`;
  return registrarEnBitacora(tx, {
    accion: "pedido.reprocesar_macheo",
    entidad: "Pedido",
    entidadId: pedido.id,
    entidadNombre: nombre,
    localId: localId ?? null,
    grupoId,
    cambios: [
      {
        entidad: "Pedido",
        nombre,
        id: String(pedido.id),
        campos: renglones.map((r) => ({
          label: `Renglón ${r.renglon}${r.codigo ? ` (${r.codigo})` : ""}`,
          antes: "Sin producto",
          despues: `${r.producto?.nombre ?? `Producto #${r.producto?.productoId}`} — ${r.porque ?? ""}`.trim(),
        })),
      },
    ],
  });
}
