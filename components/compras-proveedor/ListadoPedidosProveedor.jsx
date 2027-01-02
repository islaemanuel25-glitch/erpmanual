"use client";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiTable from "@/components/sunmi/SunmiTable";
import { fechaHoraAR } from "@/lib/fechas/formatearFechaHora";
import SunmiTableRow from "@/components/sunmi/SunmiTableRow";
import SunmiTableEmpty from "@/components/sunmi/SunmiTableEmpty";

const TABLE_HEADERS = ["#", "Proveedor", "Depósito", "Items", "Estado", "Creado", "Acciones"];

function formatFecha(f) {
  if (!f) return "-";
  // Zona de Argentina y 24 horas: ver `lib/fechas/formatearFechaHora.js`. El año
  // pasa de dos dígitos a cuatro, que es el formato del resto del sistema.
  return fechaHoraAR(f);
}

function estadoBadgeClass(estado) {
  return [
    estado === "BORRADOR" ? "sunmi-badge-accent" : "",
    estado === "CONFIRMADO" ? "sunmi-badge-accent" : "",
    estado === "ENVIADO" ? "sunmi-badge-link" : "",
    estado === "RECIBIDO" ? "sunmi-badge-success" : "",
    estado === "ANULADO" ? "sunmi-badge-danger" : "",
  ].join(" ");
}

/**
 * Recibida con deuda confirmada y todavía con saldo: en rojo, hasta que el
 * saldo llegue a cero. La usan la lista y el detalle de la compra.
 */
export function PagoParcial() {
  return <span className="px-2 py-0.5 rounded text-xs font-medium sunmi-badge-danger">Pago parcial</span>;
}

function estadoLabel(estado) {
  return estado === "BORRADOR" ? "EN CURSO" : estado;
}

/**
 * El listado de Historial (tabla en la computadora, tarjetas en el celular).
 * Presentacional: la página define la acción de fila con renderAccion(item).
 *
 * Props: items, loading, renderAccion, page, totalPages, onPrev, onNext.
 */
export default function ListadoPedidosProveedor({
  items = [],
  loading = false,
  renderAccion,
  page = 1,
  totalPages = 1,
  onPrev,
  onNext,
}) {
  // Fila de tabla (desktop).
  const filaDesktop = (item) => (
    <SunmiTableRow key={item.id}>
      <td className="px-3 py-2 font-mono text-xs">#{item.id}</td>
      <td className="px-3 py-2">{item.proveedorNombre}</td>
      <td className="px-3 py-2">{item.depositoNombre}</td>
      <td className="px-3 py-2 text-center">{item.cantItems}</td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <span className={`px-2 py-0.5 rounded text-xs font-medium ${estadoBadgeClass(item.estado)}`}>
            {estadoLabel(item.estado)}
          </span>
          {item.pagoParcial && <PagoParcial />}
        </div>
      </td>
      <td className="px-3 py-2 text-xs">{formatFecha(item.createdAt)}</td>
      <td className="px-3 py-2">{renderAccion ? renderAccion(item) : null}</td>
    </SunmiTableRow>
  );

  // Card de pedido (mobile).
  const cardMobile = (item) => (
    <div
      key={item.id}
      className="rounded-xl border sunmi-border p-3 sunmi-surface flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium sunmi-text-strong truncate">
          {item.proveedorNombre}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {item.pagoParcial && <PagoParcial />}
          <span className={`px-2 py-0.5 rounded text-[11px] font-medium ${estadoBadgeClass(item.estado)}`}>
            {estadoLabel(item.estado)}
          </span>
        </div>
      </div>
      <div className="text-[12px] sunmi-text-muted flex flex-wrap gap-x-3 gap-y-0.5">
        <span className="font-mono">#{item.id}</span>
        <span>{item.depositoNombre}</span>
        <span>{item.cantItems} ítems</span>
        <span>{formatFecha(item.createdAt)}</span>
      </div>
      <div className="flex justify-end">{renderAccion ? renderAccion(item) : null}</div>
    </div>
  );

  const sinFilas = loading ? "Cargando..." : items.length === 0 ? "Sin pedidos" : null;

  return (
    <>
      <div className="hidden md:block overflow-x-auto rounded-2xl border sunmi-border">
        <SunmiTable headers={TABLE_HEADERS}>
          {sinFilas ? <SunmiTableEmpty message={sinFilas} /> : items.map(filaDesktop)}
        </SunmiTable>
      </div>
      {sinFilas ? (
        <p className="md:hidden text-xs sunmi-text-muted italic px-1">{sinFilas}</p>
      ) : (
        <div className="md:hidden flex flex-col gap-2">{items.map(cardMobile)}</div>
      )}

      <div className="flex justify-between pt-4 px-2">
        <SunmiButton color="slate" disabled={page <= 1} onClick={onPrev}>
          « Anterior
        </SunmiButton>
        <span className="sunmi-text-muted text-sm self-center">
          Página {page} de {totalPages || 1}
        </span>
        <SunmiButton color="slate" disabled={page >= totalPages} onClick={onNext}>
          Siguiente »
        </SunmiButton>
      </div>
    </>
  );
}
