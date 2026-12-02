"use client";

// EL ENCABEZADO DE UN DETALLE: "‹" para volver, el título y un dato a la
// derecha (el local), con una línea de contexto debajo y, si hace falta, un
// rótulo chico en el color de acción arriba del título.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era `EncabezadoDeDetalle` de `components/tesoreria/PiezasTesoreria.jsx`, que
// ya usaban Tesorería, Sueldos y el Control de stock. Se sacó TAL CUAL —mismas
// props, mismo marcado— y esas pantallas pasan a usar ésta; el HTML quedó
// idéntico, comparado antes y después.
//
// `etiqueta` es el rótulo de arriba ("STOCK · CONTROL") y sin `onVolver` no hay
// "‹": los dos los pidió el Control de stock. Sin ellos, el encabezado de
// siempre.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La raíz es un `<header>` con `space-y-1`: el espaciado vertical cede si la
// pantalla declara otro. Sin `className` la cadena es la de antes.

import SunmiButton from "@/components/sunmi/SunmiButton";

export default function SunmiEncabezadoDetalle({ titulo, local, contexto, onVolver, etiqueta = null, className = "" }) {
  const raiz = className
    ? `${/(^|\s)!?space-y-/.test(className) ? "" : "space-y-1 "}${className}`.trim()
    : "space-y-1";
  return (
    <header className={raiz}>
      {etiqueta ? <div className="text-xs2 font-semibold tracking-wider sunmi-text-accent">{etiqueta}</div> : null}
      <div className="flex items-center gap-2.5">
        {onVolver ? (
          <SunmiButton
            color="ghost"
            type="button"
            onClick={onVolver}
            aria-label="Volver"
            className="min-h-toque min-w-toque justify-center px-0 text-xl2 sunmi-text-muted"
          >
            ‹
          </SunmiButton>
        ) : null}
        <h1 className="flex-1 min-w-0 text-lg2 font-semibold sunmi-text-strong">{titulo}</h1>
        {local ? <span className="shrink-0 text-sm2 font-medium sunmi-text-muted">{local}</span> : null}
      </div>
      {contexto ? <p className="text-sm2 sunmi-text-muted">{contexto}</p> : null}
    </header>
  );
}
