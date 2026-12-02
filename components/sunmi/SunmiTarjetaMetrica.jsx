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
// ── CON EXPLICACIÓN Y SIGNO (2026-12-02) ──────────────────────────────────
//
// `explicacion` es una línea chica debajo de la cifra que dice qué es ("lo que
// te entró de verdad"), y `signo` es "−" o "=" al lado del ícono, para que seis
// tarjetas de a dos se lean como una cuenta: bruto − comisiones = neto,
// − costo = ganancia. El contrato es el frame del resumen financiero del
// celular de Reportes de ventas (Figma uKqV9nKnR7pfzNfi6wTWbx, nodo 160:448):
// ícono arriba con el signo al lado, rótulo de 15 px, cifra de 19 px en el tono
// y la explicación de 11 px. Esa forma se dibuja SOLO si se pasa `explicacion`
// o `signo`: sin ninguna de las dos, la tarjeta es la de siempre, carácter por
// carácter, y la usan igual la computadora de Reportes y Transferencias.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La superficie (fondo y borde), el radio y el aire ceden ante los que declare
// la pantalla, en las dos formas. Sin `className` la cadena es carácter por
// carácter la de antes.

import { declaraBorde, declaraRadio, declaraSuperficie, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

/** Los signos que puede llevar la tarjeta: los de la cuenta del resumen. */
export const SIGNOS_DE_TARJETA = Object.freeze({ MENOS: "−", IGUAL: "=" });

/** La raíz: lo propio que la pantalla no declaró, y después lo que pidió. */
function claseDeRaiz({ box, padding, disposicion }, className) {
  if (!className) return null;
  return [
    declaraSuperficie(className) || declaraBorde(className) ? "" : box,
    declaraRadio(className) ? "" : "rounded-xl",
    paddingQueSobrevive(padding, className),
    disposicion,
    className,
  ]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

const COLOR_DEL_TONO = Object.freeze({
  neutral: "sunmi-text-strong",
  link: "sunmi-text-link",
  accent: "sunmi-text-accent",
  warning: "sunmi-text-warning",
  success: "sunmi-text-success",
});

export default function SunmiTarjetaMetrica({ icon, label, value, tone = "neutral", highlight = false, explicacion = null, signo = null, className = "" }) {
  // Se renombra acá y no en la firma para que `icon` aparezca en el cuerpo: el
  // candado del kit que busca props declarados y no usados lo lee así
  // (lib/sunmi/propsDelKit.test.mjs). Mismo patrón que SunmiAviso y SunmiNavCard.
  const Icon = icon;
  const toneColor = COLOR_DEL_TONO[tone] || "sunmi-text-strong";
  const box = highlight ? "sunmi-state-success" : "sunmi-surface sunmi-border";

  if (explicacion != null || signo != null) {
    const caja = highlight ? box : `${box} border`;
    const disposicion = "flex flex-col gap-1";
    const raizExplicada = claseDeRaiz({ box: caja, padding: "p-4", disposicion }, className) ?? `${caja} rounded-xl p-4 ${disposicion}`;
    return (
      <div className={raizExplicada}>
        <div className="flex items-center gap-2">
          <div className={`shrink-0 grid place-items-center size-11 rounded-md sunmi-surface-soft ${toneColor}`}>
            <Icon size={22} strokeWidth={2} />
          </div>
          {signo ? (
            <span className="text-lg3 font-bold sunmi-text-muted" aria-hidden="true">
              {signo}
            </span>
          ) : null}
        </div>
        <div className="text-base2 font-medium sunmi-text-muted leading-tight">{label}</div>
        <div className={`text-lg3 font-bold tabular-nums leading-tight ${toneColor}`}>{value}</div>
        {explicacion ? <div className="text-sm2 sunmi-text-muted leading-snug">{explicacion}</div> : null}
      </div>
    );
  }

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
