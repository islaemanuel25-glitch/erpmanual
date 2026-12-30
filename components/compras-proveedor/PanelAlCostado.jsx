"use client";

// EL MARCO DE CORREGIR CUANDO VA AL COSTADO DE LA LISTA (desde 1280 px).
//
// Es a `HojaCorregirLinea` lo que la ventana es más abajo de ese ancho: título,
// cuerpo que se desplaza y pie siempre a la vista. No sabe qué se corrige.
//
// Queda fijo mientras la lista se desplaza, debajo de la tarjeta de arriba; el
// alto sale de lo que se ve de la pantalla (`sunmi-panel-al-costado`, con las
// medidas que deja `RecepcionDeEscritorio`).

import { useEffect, useRef } from "react";

import SunmiCard from "@/components/sunmi/SunmiCard";

export const TEXTO_PANEL_VACIO = "Tocá Corregir en un producto";
export const TEXTO_TODO_REVISADO = "Está todo revisado";

export default function PanelAlCostado({
  titulo = null,
  /** "Producto 5 de 20", o null. */
  contexto = null,
  /** Lo que va arriba de todo, afuera del desplazamiento. */
  aviso = null,
  pie = null,
  children,
}) {
  const cuerpo = useRef(null);
  // Al pasar al siguiente se empieza de arriba: la tarjeta es la misma y su
  // desplazamiento se quedaba donde estaba el producto anterior.
  useEffect(() => {
    if (cuerpo.current) cuerpo.current.scrollTop = 0;
  }, [titulo, contexto]);

  return (
    <SunmiCard className="p-4 flex flex-col gap-renglon sunmi-panel-al-costado" data-panel-corregir="">
      {titulo && (
        <div>
          {contexto && <p className="text-sm2 sunmi-text-muted tabular-nums">{contexto}</p>}
          <h2 className="text-md2 font-semibold sunmi-text-strong break-words">{titulo}</h2>
        </div>
      )}
      {aviso}
      <div ref={cuerpo} className="flex flex-col flex-1 min-h-0 overflow-y-auto gap-renglon sunmi-cuerpo-de-hoja">
        {children}
      </div>
      {pie}
    </SunmiCard>
  );
}
