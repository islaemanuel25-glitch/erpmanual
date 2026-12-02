"use client";

// LA ETIQUETA CON BORDE Y PUNTO: contorno y texto del mismo color de estado,
// sin relleno, con un punto adelante. El texto dice el estado: no depende del
// color para entenderse.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era el dibujo de `InsigniaDeEstado` de `components/tesoreria/PiezasTesoreria.jsx`
// (Figma 14:29), sacado TAL CUAL. Tesorería sigue decidiendo QUÉ estado y QUÉ
// texto —eso es suyo— y le pasa a esta pieza el tono y el texto; el HTML quedó
// idéntico, comparado antes y después.
//
// `SunmiPill` es la rellena; ésta es la de contorno. La de "Turnos y cierres"
// (`Insignia`) es casi igual pero no idéntica, y por eso no se tocó.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// El radio y el aire ceden ante los que declare la pantalla. El resto de las
// props llega al `<span>` (por ejemplo `data-insignia`).

import { declaraRadio, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

/** Los tonos son los de estado del tema: el contorno es `border-current`. */
export const TONOS_DE_INSIGNIA = Object.freeze({
  warning: "sunmi-text-warning",
  success: "sunmi-text-success",
  danger: "sunmi-text-danger",
  muted: "sunmi-text-muted",
});

export default function SunmiInsignia({ tono, children, className = "", ...props }) {
  const color = TONOS_DE_INSIGNIA[tono];
  const clase = className
    ? [
        "inline-flex shrink-0 items-center gap-1.5",
        declaraRadio(className) ? "" : "rounded-lg",
        "border border-current",
        paddingQueSobrevive("px-2 py-0.5", className),
        "text-sm2 font-semibold whitespace-nowrap",
        color,
        className,
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : `inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-current px-2 py-0.5 text-sm2 font-semibold whitespace-nowrap ${color}`;
  return (
    <span {...props} className={clase}>
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {children}
    </span>
  );
}
