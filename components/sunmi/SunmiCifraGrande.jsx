"use client";

// LA CIFRA GRANDE: el número protagonista de una tarjeta, con su rótulo chico en
// mayúsculas arriba y, opcionalmente, algo a la derecha del rótulo. Y la
// tarjeta que la contiene, `SunmiTarjetaCifra`, con la franja de acento arriba.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Eran `CifraHero` y `TarjetaHero` de `components/tesoreria/PiezasTesoreria.jsx`,
// que ya usaban Tesorería, Sueldos y el Control de stock. Se sacaron TAL CUAL
// —mismas props, mismo marcado— y esas pantallas pasan a usar éstas; el HTML
// quedó idéntico, comparado antes y después.
//
// ── QUÉ NEGOCIAN ──────────────────────────────────────────────────────────
//
// La cifra: el espaciado vertical. La tarjeta: superficie y borde, radio y
// aire, como `SunmiCard`. Sin `className` las cadenas son las de antes.

import { declaraBorde, declaraRadio, declaraSuperficie, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

/** El número grande de una tarjeta, con su rótulo en mayúsculas arriba. */
export default function SunmiCifraGrande({ rotulo, valor, color = "sunmi-text-strong", accesorio = null, className = "" }) {
  const raiz = className
    ? `${/(^|\s)!?space-y-/.test(className) ? "" : "space-y-1 "}${className}`.trim()
    : "space-y-1";
  return (
    <div className={raiz}>
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0 text-xs2 font-semibold sunmi-text-muted tracking-wider">{rotulo}</div>
        {accesorio}
      </div>
      <div className={`text-xl3 font-semibold tabular-nums ${color}`}>{valor}</div>
    </div>
  );
}

/**
 * La tarjeta protagonista. La franja de acento la lleva por defecto; sin ella
 * (`franja={false}`), la de los detalles.
 */
export function SunmiTarjetaCifra({ children, franja = true, className = "" }) {
  const raiz = className
    ? [
        declaraSuperficie(className) ? "" : "sunmi-bg-card",
        declaraRadio(className) ? "" : "rounded-xl2",
        declaraBorde(className) ? "" : "border sunmi-border",
        paddingQueSobrevive("p-4", className),
        /(^|\s)!?space-y-/.test(className) ? "" : "space-y-2",
        className,
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : "sunmi-bg-card rounded-xl2 border sunmi-border p-4 space-y-2";
  return (
    <section className={raiz}>
      {franja ? <span className="block h-1 w-9 rounded-full sunmi-bg-accent" aria-hidden="true" /> : null}
      {children}
    </section>
  );
}
