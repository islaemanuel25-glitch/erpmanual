"use client";

// LA VENTANA DE ANULAR UN PEDIDO: LA MISMA EN SU PANTALLA Y EN PEDIDOS PENDIENTES.
//
// Pedidos pendientes preguntaba con las ventanas del navegador, sin decir qué se
// anula. Qué se dice lo arma `textoDeAnular`; el rechazo queda acá adentro.

import ConfirmarConNumeros from "@/components/compras-proveedor/ConfirmarConNumeros";
import { textoDeAnular } from "@/lib/compras-proveedor/anularPedido";

/**
 * @param pedido      `{ pedidoId, proveedor, productos, facturas, estado }`, lo
 *                    que pide `textoDeAnular`
 * @param error       por qué no se pudo, o null
 * @param trabajando  mientras el servidor trabaja
 */
export default function VentanaDeAnular({ pedido, error = null, trabajando = false, onNo, onSi }) {
  const { texto, aviso } = textoDeAnular(pedido);
  return (
    <ConfirmarConNumeros
      titulo="¿Anular este pedido?"
      subtitulo={`Pedido #${pedido.pedidoId}`}
      texto={texto}
      aviso={aviso}
      error={error}
      textoNo="No, dejarlo"
      textoSi="Sí, anularlo"
      textoHaciendo="Anulando…"
      trabajando={trabajando}
      onNo={onNo}
      onSi={onSi}
    />
  );
}
