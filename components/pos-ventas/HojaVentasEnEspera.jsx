"use client";

// components/pos-ventas/HojaVentasEnEspera.jsx
//
// LAS VENTAS EN ESPERA DE ESTA UBICACIÓN, en la hoja inferior del POS.
//
// Se abre desde el chip "En espera · N" de la barra de arriba. Dos pasos, el
// diseño aprobado (2026-12-04):
//
//   1. La lista: "Ventas en espera" con "Cerrar", "De esta ubicación · <local>"
//      y una tarjeta por venta —cliente y total arriba; la etiqueta del origen
//      ("Desde el chat") con la hora y cuántos productos abajo—.
//   2. Una venta: el cliente con "Volver", origen · hora · autor, los renglones
//      (nombre y subtotal; abajo la cantidad como la cuenta el POS), el total
//      grande, el aviso de que los precios se vuelven a tomar al retomarla, y
//      los dos botones: "Retomar en esta caja" y "Descartar".
//
// Los totales los calcula el servidor con los precios de ahora
// (`/api/pos-ventas/en-espera`). Esta pieza no decide nada: retomar y
// descartar los hace la página, que es la dueña del carrito.
//
// La hoja es la de `ModalPagar` (`SunmiModalLayout`, forma "hoja-o-centrado")
// y el encabezado se arma con las mismas piezas del kit que el suyo
// (`SunmiCardHeader` y el botón slate de 44), porque el botón de la derecha
// cambia: "Cerrar" en la lista, "Volver" en una venta.
//
// Acá viven también el chip que la abre y su lugar en el celular (abajo).

import { useState } from "react";

import SunmiActionCard from "@/components/sunmi/SunmiActionCard";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiCardHeader from "@/components/sunmi/SunmiCardHeader";
import SunmiCifraGrande from "@/components/sunmi/SunmiCifraGrande";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import SunmiPill from "@/components/sunmi/SunmiPill";
import { useAccionDePagina } from "@/app/context/AccionDePaginaContext";
import { horaAR } from "@/lib/fechas/formatearFechaHora";
import { formatearMoneda } from "@/lib/moneda";
import { TEXTO_PRECIOS_AL_RETOMAR, textoDelChip } from "@/lib/pos-ventas/ventaEnEspera";

/** El título de la lista. */
export const TITULO_VENTAS_EN_ESPERA = "Ventas en espera";

/**
 * EL CHIP "En espera · N", el que abre esta hoja. Sin ventas en espera no se
 * dibuja. Es uno solo para los dos lugares donde va —la barra de la caja en la
 * computadora y la fila del título del shell en el celular— para que no
 * difieran nunca.
 */
export function ChipVentasEnEspera({ ventas, onAbrir, className = "" }) {
  const texto = textoDelChip(ventas);
  if (!texto) return null;
  return (
    <SunmiButton
      type="button"
      color="primary"
      data-chip-en-espera
      onClick={onAbrir}
      className={`text-sm2 min-h-0 px-2 py-1 rounded shrink-0 ${className}`}
    >
      {texto}
    </SunmiButton>
  );
}

/**
 * EN EL CELULAR, EL CHIP VA A LA DERECHA DEL TÍTULO "POS Ventas", en la fila
 * del shell (`LayoutBase`, que la dibuja solo debajo de md).
 *
 * Adentro de la barra de la caja no se ve en el teléfono: esa barra es una
 * sola fila con los botones de la caja a la derecha, que no se encogen y miden
 * más que la pantalla, así que el grupo de la izquierda —el local y el chip—
 * queda en ancho cero, tapado por los botones. La fila del título está siempre
 * a la vista y no se desplaza.
 *
 * Sin ventas en espera no registra nada: la fila del título queda como en
 * cualquier otra pantalla.
 */
export function useChipVentasEnEsperaEnElTitulo(ventas, onAbrir) {
  return useAccionDePagina(
    () => (textoDelChip(ventas) ? <ChipVentasEnEspera ventas={ventas} onAbrir={onAbrir} /> : null),
    [ventas, onAbrir]
  );
}

/** Cómo se nombra una venta sin cliente: la cobra el cliente que pone el POS por defecto. */
export const SIN_CLIENTE = "Sin cliente";

const nombreDelCliente = (venta) => venta?.cliente?.nombre ?? SIN_CLIENTE;
const cuantosProductos = (n) => `${n} ${n === 1 ? "producto" : "productos"}`;

export default function HojaVentasEnEspera({ local, ventas = [], trabajando = false, onCerrar, onRetomar, onDescartar }) {
  const [elegidaId, setElegidaId] = useState(null);
  const elegida = ventas.find((v) => v.id === elegidaId) ?? null;

  return (
    <SunmiModalLayout
      open
      encabezado="ninguno"
      title={elegida ? nombreDelCliente(elegida) : TITULO_VENTAS_EN_ESPERA}
      onClose={onCerrar}
      forma="hoja-o-centrado"
      espacioCuerpo="gap-3"
      z={NIVEL_MODAL_GLOBAL}
    >
      <div data-ventas-en-espera-encabezado className="flex shrink-0 items-start justify-between gap-2">
        <SunmiCardHeader title={elegida ? nombreDelCliente(elegida) : TITULO_VENTAS_EN_ESPERA} />
        <SunmiButton
          color="slate"
          onClick={elegida ? () => setElegidaId(null) : onCerrar}
          disabled={trabajando}
          className="min-h-toque min-w-toque"
        >
          {elegida ? "Volver" : "Cerrar"}
        </SunmiButton>
      </div>

      {!elegida ? (
        <>
          <p className="text-sm2 sunmi-text-muted">De esta ubicación · {local}</p>
          {ventas.map((v) => (
            <SunmiActionCard key={v.id} data-venta-en-espera={v.id} onClick={() => setElegidaId(v.id)}>
              <span className="flex w-full items-start justify-between gap-3">
                <span className="min-w-0 truncate text-base2 font-semibold sunmi-text-strong">{nombreDelCliente(v)}</span>
                <span className="shrink-0 text-base2 font-semibold tabular-nums sunmi-text-strong">{formatearMoneda(v.total)}</span>
              </span>
              <span className="mt-1 flex items-center gap-2 text-sm2 sunmi-text-muted">
                <SunmiPill color="amber">{v.etiqueta}</SunmiPill>
                <span>
                  {horaAR(v.creadoEn)} · {cuantosProductos(v.productos)}
                </span>
              </span>
            </SunmiActionCard>
          ))}
        </>
      ) : (
        <>
          <p className="text-sm2 sunmi-text-muted">
            {elegida.etiqueta} · {horaAR(elegida.creadoEn)}
            {elegida.autor ? ` · ${elegida.autor}` : ""}
          </p>
          <SunmiCard className="p-3">
            <ul className="grid gap-2">
              {elegida.renglones.map((r) => (
                <li key={r.productoLocalId} data-renglon-en-espera={r.productoLocalId}>
                  <span className="flex items-start justify-between gap-3">
                    <span className="min-w-0 text-sm3 sunmi-text-strong">{r.producto ?? "Producto que ya no está en esta ubicación"}</span>
                    <span className="shrink-0 text-sm3 tabular-nums sunmi-text-strong">{r.subtotal == null ? "—" : formatearMoneda(r.subtotal)}</span>
                  </span>
                  {r.comoSeTomo ? <span className="block text-sm2 sunmi-text-muted">{r.comoSeTomo}</span> : null}
                </li>
              ))}
            </ul>
          </SunmiCard>
          <SunmiCifraGrande rotulo="Total" valor={formatearMoneda(elegida.total)} />
          <p className="text-sm2 sunmi-text-muted">{TEXTO_PRECIOS_AL_RETOMAR}</p>
          <SunmiBotonAncho tipo="primario" disabled={trabajando} onClick={() => onRetomar(elegida)}>
            Retomar en esta caja
          </SunmiBotonAncho>
          <SunmiBotonAncho tipo="peligro" disabled={trabajando} onClick={() => onDescartar(elegida)}>
            Descartar
          </SunmiBotonAncho>
        </>
      )}
    </SunmiModalLayout>
  );
}
