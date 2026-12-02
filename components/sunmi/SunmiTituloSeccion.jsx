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
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La raíz pone `min-w-0`; si la pantalla declara un ancho mínimo, cede. Sin
// `className` la cadena es carácter por carácter la de antes.

/** @param {{ title: React.ReactNode, subtitle?: React.ReactNode, className?: string }} props */
export default function SunmiTituloSeccion({ title, subtitle, className = "" }) {
  const raiz = className ? `${/(^|\s)!?min-w-/.test(className) ? "" : "min-w-0 "}${className}`.trim() : "min-w-0";
  return (
    <div className={raiz}>
      <h2 className="text-sm font-bold sunmi-text-strong leading-tight">{title}</h2>
      {subtitle && <p className="text-[11px] sunmi-text-muted leading-tight">{subtitle}</p>}
    </div>
  );
}
