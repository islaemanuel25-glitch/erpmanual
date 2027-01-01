"use client";

// "NO ESTÁN EN NINGUNA BOLETA", EN LA COMPUTADORA: una tarjeta, una fila por
// producto. Los textos, el total y qué queda elegido son los del celular
// (`ProductosSinBoleta`); acá solo cambia el dibujo.

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCampoCantidad from "@/components/sunmi/SunmiCampoCantidad";
import SunmiCard from "@/components/sunmi/SunmiCard";
import {
  BAJADA_SIN_BOLETA,
  TEXTO_LLEGO_SIN_PAPEL,
  TEXTO_NO_LLEGO,
  TITULO_SIN_BOLETA,
  campoDeLoQueLlego,
  textoDeLoPedidoSinBoleta,
  textoDelTotalSinPapel,
} from "@/components/compras-proveedor/ProductosSinBoleta";
import { LLEGADA, llegada } from "@/lib/compras-proveedor/cierreDeRecepcion";

/** Las mismas props que `ProductosSinBoleta`. */
export default function ProductosSinBoletaEscritorio({
  productos = [],
  cuenta = null,
  llegadas = {},
  contados = {},
  onElegir,
  onCantidad,
  deshabilitado = false,
  fallo = null,
}) {
  if (!productos.length) return null;
  return (
    <SunmiCard className="px-6 py-4 flex flex-col gap-3" data-sin-boleta="">
      <div>
        <h2 className="text-md2 font-semibold sunmi-text-strong">{TITULO_SIN_BOLETA}</h2>
        <p className="text-sm2 sunmi-text-muted">{BAJADA_SIN_BOLETA}</p>
        {fallo && (
          <p className="text-sm2 sunmi-text-danger break-words" role="alert">
            {fallo}
          </p>
        )}
      </div>
      {productos.map((d) => {
        const llego = llegada(d, llegadas) === LLEGADA.LLEGO;
        const opcion = (elegida, texto, valor) => (
          <SunmiButton
            color={elegida ? "slate" : "ghost"}
            type="button"
            aria-pressed={elegida}
            disabled={deshabilitado}
            onClick={() => onElegir?.(d, valor)}
            className="px-3 text-sm3 whitespace-nowrap"
          >
            {elegida ? `✓ ${texto}` : texto}
          </SunmiButton>
        );
        return (
          <div
            key={d.pedidoDetalleId}
            className="border-t sunmi-divider pt-3 flex flex-wrap items-center gap-x-6 gap-y-2"
            data-suelto={d.pedidoDetalleId}
          >
            <div className="min-w-0 flex-1 basis-1/3">
              <p className="text-sm3 font-medium sunmi-text-strong break-words">{d.producto || "Sin nombre"}</p>
              <p className="text-sm2 sunmi-text-muted tabular-nums">{textoDeLoPedidoSinBoleta(d, cuenta)}</p>
            </div>
            <div className="ml-auto flex items-center gap-2">
              <SunmiCampoCantidad
                valor={contados?.[d.pedidoDetalleId] ?? d.cantidadPedida}
                onCambiar={(n) => onCantidad?.(d, n)}
                etiqueta={`Cuánto llegó de ${d.producto || "este producto"}`}
                minimo={0}
                {...campoDeLoQueLlego(d)}
                deshabilitado={deshabilitado || !llego}
              />
              {opcion(llego, TEXTO_LLEGO_SIN_PAPEL, LLEGADA.LLEGO)}
              {opcion(!llego, TEXTO_NO_LLEGO, LLEGADA.NO_LLEGO)}
            </div>
          </div>
        );
      })}
      <p className="border-t sunmi-divider pt-3 text-sm3 font-semibold tabular-nums sunmi-text-strong">
        {textoDelTotalSinPapel(cuenta)}
      </p>
    </SunmiCard>
  );
}
