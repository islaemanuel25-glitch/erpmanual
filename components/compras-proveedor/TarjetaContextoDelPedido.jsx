"use client";

// DÓNDE ESTOY, RECIBIENDO UN PEDIDO.
//
// ── QUÉ REEMPLAZA ─────────────────────────────────────────────────────────
//
// Media pantalla de ficha: Proveedor, Depósito, Creado, Notas y cuatro fechas
// de flujo —confirmado, enviado, recibido, anulado— de las cuales dos están
// siempre vacías, porque un pedido que se está recibiendo todavía no tiene
// fecha de recibido ni de anulado. Eso es un formulario de consulta arriba de
// una pantalla de trabajo.
//
// Lo que hace falta para saber dónde se está parado es a quién se le compró, qué
// número es, cuántos ítems tiene y cuánta plata representa. Nada más.
//
// ── EL MONTO DICE "ESTIMADO AL PEDIR" Y NO ES UN ADORNO ───────────────────
//
// Sale de la suma de cantidad × costo de las líneas, que es lo que se calculó al
// armar el pedido. No es lo que el proveedor va a facturar: entre que se mandó y
// llegó la mercadería puede haber un aumento. Sin esa palabra, alguien compara
// este número contra la factura y la diferencia se lee como un error del
// sistema en vez de como un precio que cambió. Es el mismo criterio que la
// tarjeta del listado de recepción.

import { formatearMoneda } from "@/lib/moneda";

/**
 * De qué es el pedido, en un renglón: el del celular y el de la computadora.
 * Con `cantItems: null` todavía no se sabe cuántos trae el papel, y no se dice:
 * mostraba los del pedido y un instante después cambiaba de número.
 */
export function textoDelContexto({ nacidoDeFactura = false, cantItems = 0, totalEstimado = 0 }) {
  if (nacidoDeFactura && cantItems === null) return "Nació de una factura";
  // "productos" y no "ítems": es la palabra de quien recibe.
  const productos = `${cantItems} ${cantItems === 1 ? "producto" : "productos"}`;
  if (!nacidoDeFactura) return `${productos} · ${formatearMoneda(totalEstimado)} estimado al pedir`;
  return cantItems > 0
    ? `Nació de una factura · ${productos} del papel`
    : "Nació de una factura · los productos los pone el papel";
}

export default function TarjetaContextoDelPedido({
  proveedorNombre = "—",
  pedidoId,
  cantItems = 0,
  totalEstimado = 0,
  estado = "",
  /**
   * ── UN PEDIDO QUE NACIÓ DE UNA FACTURA NO TIENE "ESTIMADO AL PEDIR" ─────
   *
   * Nadie encargó nada, así que no hubo estimación: el renglón de abajo decía
   * "0 ítems · $0,00 estimado al pedir", y las tres cosas —los ítems, la plata
   * y el "al pedir"— hablan de un pedido que no existió. El $0,00 además se lee
   * como un error del sistema.
   *
   * Se dice de dónde vino, que es el dato que sí existe y el que explica por
   * qué la pantalla se ve distinta.
   */
  nacidoDeFactura = false,
}) {
  return (
    <div className="min-h-contextoPedido rounded-xl border sunmi-divider sunmi-bg-card px-4 py-filtro flex flex-col gap-dato">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-lg2 font-bold sunmi-text-strong truncate">
          {proveedorNombre} <span className="sunmi-text-muted">#{pedidoId}</span>
        </span>
        {/* El chip de estado, con el radio completo que pide el diseño. No usa
            `SunmiPill` porque aquélla trae su propio tamaño de letra y su propio
            radio, y acá el diseño pide 13 y redondo entero. */}
        {estado && (
          <span className="shrink-0 rounded-full border sunmi-divider px-renglon py-chip text-sm3 sunmi-text-muted whitespace-nowrap">
            {estado}
          </span>
        )}
      </div>

      <span className="text-sm3 sunmi-text-muted">
        {textoDelContexto({ nacidoDeFactura, cantItems, totalEstimado })}
      </span>
    </div>
  );
}
