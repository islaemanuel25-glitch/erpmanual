// Aislamiento por ubicación de PEDIDOS A PROVEEDOR (compras) y de sus papeles.
//
// Un pedido "pertenece" a la ubicación que lo creó (`creadoEnLocalId`). Para
// pedidos viejos sin ese dato, se cae a `depositoId` (backfill = depositoId), que
// era su ubicación efectiva. `depositoId` sigue siendo "dónde entra el stock".
export function ownerLocalIdDePedido(pedido) {
  if (!pedido) return null;
  return pedido.creadoEnLocalId != null ? pedido.creadoEnLocalId : pedido.depositoId ?? null;
}

// ¿El pedido está dentro del alcance (grupo + ubicación activa) del usuario?
// Combina GRUPO + UBICACIÓN: mismo grupo Y misma ubicación dueña.
export function pedidoEnAlcance(pedido, { grupoId, localId }) {
  if (!pedido) return false;
  if (Number(pedido.grupoId) !== Number(grupoId)) return false;
  return Number(ownerLocalIdDePedido(pedido)) === Number(localId);
}

// ── LOS PAPELES DEL PEDIDO (2026-12-26) ──────────────────────────────────
//
// Un comprobante es de la ubicación dueña de su pedido; sin pedido, de la que
// lo cargó (`localOperativoId`). `ComprobanteProveedor` guarda el número del
// pedido y no una relación, así que el pedido se lee aparte y llega como
// `pedido` (null si no tiene o si ya no existe).
export function comprobanteEnAlcance(comprobante, pedido, { grupoId, localId }) {
  if (!comprobante || !(Number(localId) > 0)) return false;
  if (Number(comprobante.grupoId) !== Number(grupoId)) return false;
  if (pedido) return pedidoEnAlcance(pedido, { grupoId, localId });
  return Number(comprobante.localOperativoId) === Number(localId);
}

const CAMPOS_DEL_DUENO = { grupoId: true, creadoEnLocalId: true, depositoId: true };

// El pedido, si es de esta ubicación. El ajeno da null, igual que el que no
// existe: quien llama contesta lo mismo en los dos casos.
export async function pedidoDeLaUbicacion(db, pedidoId, { grupoId, localId }, select = {}) {
  const pedido = await db.pedidoProveedor.findFirst({
    where: { id: Number(pedidoId), grupoId },
    select: { id: true, ...select, ...CAMPOS_DEL_DUENO },
  });
  return pedidoEnAlcance(pedido, { grupoId, localId }) ? pedido : null;
}

// El `where` de los comprobantes de esta ubicación, entre los que cumplen
// `filtro` ({ id }, { pedidoId }, { proveedorId }…). Se le puede sumar el resto
// de la consulta: lo ajeno no llega a leerse.
export async function comprobantesDeLaUbicacion(db, { grupoId, localId }, filtro) {
  const candidatos = await db.comprobanteProveedor.findMany({
    where: { ...filtro, grupoId },
    select: { id: true, grupoId: true, pedidoId: true, localOperativoId: true },
  });
  const pedidoIds = [...new Set(candidatos.map((c) => c.pedidoId).filter((id) => id != null))];
  const pedidos = pedidoIds.length
    ? await db.pedidoProveedor.findMany({ where: { id: { in: pedidoIds } }, select: { id: true, ...CAMPOS_DEL_DUENO } })
    : [];
  const pedidoDe = new Map(pedidos.map((p) => [p.id, p]));
  const propios = candidatos.filter((c) => comprobanteEnAlcance(c, pedidoDe.get(c.pedidoId) ?? null, { grupoId, localId }));
  return { grupoId, id: { in: propios.map((c) => c.id) } };
}
