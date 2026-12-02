"use client";

// EL TÍTULO DE UNA SECCIÓN: un renglón en negrita alineado a la izquierda y,
// si hay, una línea chica debajo.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era `SectionHead`, escrito igual en CUATRO lugares: la página de Reportes de
// ventas, la de Transferencias, `VentaDetalleAdmin` y `detallePresentacion`
// (docs/roadmap/kit-celular-relevamiento.md). Se sacó TAL CUAL de Reportes de
// ventas —mismo marcado, mismas props— y las cuatro pasan a usar ésta. El HTML
// de las pantallas quedó idéntico, comparado antes y después.
//
// No es `SunmiCardHeader`: aquél dibuja el título en 15 px semibold con margen
// propio, y cambiarlo habría cambiado lo que se ve en las cuatro pantallas.
//
// ── EL TAMAÑO DEL TÍTULO: 15 PX EN EL CELULAR (2026-12-02) ────────────────
//
// Debajo de md el título mide 15 px (`text-base2`), como está dibujado en Figma
// (uKqV9nKnR7pfzNfi6wTWbx, 160:448 y 165:448). Medía 12,25 px —`text-sm` con la
// raíz de 14 px— y quedaba más chico que los importes de las tarjetas del
// celular de Reportes. Desde md sigue en `text-sm`, el de siempre: el
// `md:text-sm` va en una media query y gana sobre el de abajo. El subtítulo no
// cambia.
//
// Y lleva `md:leading-tight`, que NO sobra: `text-sm` trae su propio
// interlineado (1,25rem) y, adentro de la media query, `md:text-sm` sale
// DESPUÉS del `leading-tight` de afuera y lo pisaba. En la computadora el
// renglón del título habría pasado de 15,3 a 17,5 px. Antes no pasaba porque
// los dos estaban afuera y `leading-tight` salía último. Visto compilando la
// hoja con el config del proyecto, no leyendo.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La raíz pone `min-w-0`; si la pantalla declara un ancho mínimo, cede. Y si la
// pantalla declara un tamaño de letra, el título cede el suyo y toma ése (lo
// hereda de la raíz). Sin `className` la raíz es la de antes.

import { declaraTamanoDeLetra } from "@/lib/sunmi/claseNegociada";

/** El tamaño propio del título: 15 px en el celular, el de siempre desde md. */
export const TAMANO_DEL_TITULO = "text-base2 md:text-sm md:leading-tight";

/** @param {{ title: React.ReactNode, subtitle?: React.ReactNode, className?: string }} props */
export default function SunmiTituloSeccion({ title, subtitle, className = "" }) {
  const raiz = className ? `${/(^|\s)!?min-w-/.test(className) ? "" : "min-w-0 "}${className}`.trim() : "min-w-0";
  const tamano = declaraTamanoDeLetra(className) ? "" : `${TAMANO_DEL_TITULO} `;
  return (
    <div className={raiz}>
      <h2 className={`${tamano}font-bold sunmi-text-strong leading-tight`}>{title}</h2>
      {subtitle && <p className="text-[11px] sunmi-text-muted leading-tight">{subtitle}</p>}
    </div>
  );
}
