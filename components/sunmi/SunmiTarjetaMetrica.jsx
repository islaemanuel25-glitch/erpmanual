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
// ── EL TAMAÑO COMPACTO, CON EXPLICACIÓN Y SIGNO (2026-12-02) ──────────────
//
// `tamano="compacto"` es la forma del resumen financiero del celular de
// Reportes de ventas (Figma uKqV9nKnR7pfzNfi6wTWbx, nodo 160:448, ya
// corregido): cuadro de ícono chico (31,5 px con el ícono de 18), rótulo de
// 13 px, cifra de 17 px en un solo renglón y, debajo, `explicacion` en 11 px
// ("lo que te entró de verdad"). `signo` —"−" o "="— va PEGADO al rótulo, en el
// mismo texto ("− Comisiones"), para que seis tarjetas de a dos se lean como una
// cuenta: bruto − comisiones = neto, − costo = ganancia.
//
// La primera versión (la misma tarde) ponía el signo al lado del ícono y usaba
// 15 y 19 px: Emanuel la probó en el celular y el signo quedaba lejos del
// rótulo y todo era más grande que el título de la sección. Esa forma se
// reemplazó por ésta, que es la única con explicación y signo.
//
// Sin `tamano="compacto"` la tarjeta es la de siempre, carácter por carácter, y
// así la usan la computadora de Reportes y Transferencias.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La superficie (fondo y borde), el radio y el aire ceden ante los que declare
// la pantalla, en las dos formas. Sin `className` la cadena es carácter por
// carácter la de antes.

import { useLayoutEffect, useRef } from "react";

import { declaraBorde, declaraRadio, declaraSuperficie, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

/**
 * Los escalones de letra del importe compacto, del más grande al más chico,
 * todos del tema. El importe arranca en 17 px y, si no entra en su renglón,
 * baja de a uno: el más largo del resumen —"$ 9.999.999,99"— mide 128 px a
 * 17 px y la tarjeta deja 127,3 px en un teléfono de 360 (medido el
 * 2026-12-02 en la página real), así que ahí baja a 15 px. Nunca se parte: el
 * "$" no puede quedar solo arriba.
 */
export const ESCALONES_DEL_IMPORTE = Object.freeze(["text-lg2", "text-base2", "text-base", "text-sm3"]);

/**
 * El importe de la tarjeta compacta: en un renglón, y si no entra, un escalón
 * más chico. Vuelve a medir cuando cambia el importe o el ancho de la ventana
 * (girar el teléfono). Es un componente aparte para que la tarjeta normal no
 * cargue ni un hook de más.
 *
 * El tamaño lo pone el efecto sobre el elemento, antes de pintar, probando del
 * más grande al más chico y quedándose con el primero que entra. No va en el
 * `className` de React a propósito: con estado, cada escalón era un dibujo más
 * y un `setState` dentro del efecto. React no toca esa clase porque no está en
 * lo que dibuja, y la tarjeta aparece recién cuando llegó el reporte, así que
 * no hay un primer dibujo del servidor sin tamaño.
 */
function ImporteQueEntra({ children, toneColor }) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ajustar = () => {
      for (const clase of ESCALONES_DEL_IMPORTE) {
        el.classList.remove(...ESCALONES_DEL_IMPORTE);
        el.classList.add(clase);
        if (el.scrollWidth <= el.clientWidth) return;
      }
    };
    ajustar();
    window.addEventListener("resize", ajustar);
    return () => window.removeEventListener("resize", ajustar);
  }, [children]);

  return (
    <div ref={ref} className={`font-bold tabular-nums leading-tight whitespace-nowrap ${toneColor}`} data-importe>
      {children}
    </div>
  );
}

/** Los signos que puede llevar la tarjeta: los de la cuenta del resumen. */
export const SIGNOS_DE_TARJETA = Object.freeze({ MENOS: "−", IGUAL: "=" });

/** Los tamaños de la tarjeta. `normal` es la de siempre. */
export const TAMANOS_DE_TARJETA = Object.freeze({ NORMAL: "normal", COMPACTO: "compacto" });

/**
 * El rótulo con el signo pegado, en UN solo texto ("− Comisiones"): dos nodos
 * de texto pegados no se moldean igual que uno (CLAUDE.md, regla 1).
 */
function rotuloConSigno(signo, label) {
  if (!signo) return label;
  return typeof label === "string" ? `${signo} ${label}` : (
    <>
      {signo} {label}
    </>
  );
}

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

export default function SunmiTarjetaMetrica({ icon, label, value, tone = "neutral", highlight = false, tamano = TAMANOS_DE_TARJETA.NORMAL, explicacion = null, signo = null, className = "" }) {
  // Se renombra acá y no en la firma para que `icon` aparezca en el cuerpo: el
  // candado del kit que busca props declarados y no usados lo lee así
  // (lib/sunmi/propsDelKit.test.mjs). Mismo patrón que SunmiAviso y SunmiNavCard.
  const Icon = icon;
  const toneColor = COLOR_DEL_TONO[tone] || "sunmi-text-strong";
  const box = highlight ? "sunmi-state-success" : "sunmi-surface sunmi-border";

  if (tamano === TAMANOS_DE_TARJETA.COMPACTO) {
    const caja = highlight ? box : `${box} border`;
    const disposicion = "min-w-0 flex flex-col gap-0.5";
    const raizCompacta = claseDeRaiz({ box: caja, padding: "p-3.5", disposicion }, className) ?? `${caja} rounded-xl p-3.5 ${disposicion}`;
    return (
      <div className={raizCompacta}>
        <div className={`shrink-0 grid place-items-center size-9 rounded-md sunmi-surface-soft ${toneColor}`}>
          <Icon size={18} strokeWidth={2} />
        </div>
        <div className="text-sm3 font-medium sunmi-text-muted leading-tight" data-rotulo>
          {rotuloConSigno(signo, label)}
        </div>
        {/* Un solo renglón SIEMPRE: el "$" no puede quedar solo arriba. */}
        <ImporteQueEntra toneColor={toneColor}>{value}</ImporteQueEntra>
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
