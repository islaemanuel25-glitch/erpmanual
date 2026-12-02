"use client";

// LA TARJETA DE NÚMEROS: un ícono, un rótulo chico y la cifra fuerte, con un
// tono de color. `highlight` la pinta con el fondo de éxito.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era `MetricCard`, escrita igual en la página de Reportes de ventas y en la
// de Transferencias (la de Transferencias se había copiado "a propósito" para
// no tocar Ventas). Se sacó TAL CUAL de Reportes de ventas —mismo marcado,
// mismas props— y las dos pasan a usar ésta. El HTML quedó idéntico, comparado
// antes y después.
//
// En el celular el ícono va arriba y la cifra a ancho completo, para no
// cortar importes grandes; desde `sm`, el ícono a la izquierda.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La superficie (fondo y borde), el radio y el aire ceden ante los que declare
// la pantalla. Sin `className` la cadena es carácter por carácter la de antes.

import { declaraBorde, declaraRadio, declaraSuperficie, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

const COLOR_DEL_TONO = Object.freeze({
  neutral: "sunmi-text-strong",
  link: "sunmi-text-link",
  accent: "sunmi-text-accent",
  warning: "sunmi-text-warning",
  success: "sunmi-text-success",
});

export default function SunmiTarjetaMetrica({ icon, label, value, tone = "neutral", highlight = false, className = "" }) {
  // Se renombra acá y no en la firma para que `icon` aparezca en el cuerpo: el
  // candado del kit que busca props declarados y no usados lo lee así
  // (lib/sunmi/propsDelKit.test.mjs). Mismo patrón que SunmiAviso y SunmiNavCard.
  const Icon = icon;
  const toneColor = COLOR_DEL_TONO[tone] || "sunmi-text-strong";
  const box = highlight ? "sunmi-state-success" : "sunmi-surface sunmi-border";
  const raiz = className
    ? [
        declaraSuperficie(className) || declaraBorde(className) ? "" : box,
        declaraRadio(className) ? "" : "rounded-xl",
        paddingQueSobrevive("p-3", className),
        "flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3",
        className,
      ]
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : `${box} rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 `;
  return (
    <div className={raiz}>
      <div className={`shrink-0 grid place-items-center w-9 h-9 rounded-lg sunmi-surface-soft ${toneColor}`}>
        <Icon size={18} strokeWidth={2} />
      </div>
      <div className="min-w-0">
        <div className="text-[11px] sunmi-text-muted leading-tight">{label}</div>
        <div className={`text-base sm:text-lg font-bold tabular-nums leading-tight ${toneColor}`}>{value}</div>
      </div>
    </div>
  );
}
