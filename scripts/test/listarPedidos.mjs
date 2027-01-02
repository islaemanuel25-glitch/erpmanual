// LO QUE CONTESTA `/api/compras-proveedor/listar`, PARA MONTAR SUS PANTALLAS.
//
// Filtra por lo que la pantalla le pide, igual que la ruta —incluido el corte en
// cincuenta por página—. Que la ruta de verdad haga lo mismo lo afirma contra la
// base `scripts/pruebas-db/bandejasDePedidos.mjs`.

import { fechaArgentinaISO } from "../../lib/fechas/rangoArgentina.js";

const TOPE_POR_PAGINA = 50;

/** Un pedido con la forma de `mapped` en la ruta. */
export const pedidoListado = (id, { estado = "ENVIADO", creado, enviado = null, ...extra }) => ({
  id, estado, notas: null, proveedorNombre: `Proveedor ${id}`, proveedorId: id,
  depositoNombre: "Depósito", depositoId: 1, cantItems: 8, totalEstimado: 1000, totalFacturado: null,
  pagoParcial: false, fechaConfirmado: enviado, fechaEnviado: enviado, fechaRecibido: null, createdAt: creado, ...extra,
});

/** @param consulta  lo que va después del `?` */
export function listarPedidos(pedidos, consulta) {
  const q = new URLSearchParams(consulta);
  const estados = q.get("estados")?.split(",") ?? (q.get("estado") ? [q.get("estado")] : null);
  const [desde, hasta] = [q.get("fechaDesde"), q.get("fechaHasta")];
  const dia = (p) => fechaArgentinaISO((q.get("fechaPor") === "envio" && p.fechaEnviado) || p.createdAt);
  const suyos = pedidos
    .filter((p) => !estados || estados.includes(p.estado))
    .filter((p) => !(desde && hasta) || ((q.get("conLosDeAntes") === "1" || dia(p) >= desde) && dia(p) <= hasta))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const porPagina = Math.min(TOPE_POR_PAGINA, Number(q.get("pageSize") || 20));
  const desdeCual = (Number(q.get("page") || 1) - 1) * porPagina;
  return { ok: true, items: q.get("todos") === "1" ? suyos : suyos.slice(desdeCual, desdeCual + porPagina), total: suyos.length };
}
