"use client";

// UNA SECCIÓN DE FORMULARIO, Y DESDE EL 2026-12-02 TAMBIÉN PLEGABLE.
//
// ── POR QUÉ SE EXTENDIÓ ÉSTA Y NO SE ESCRIBIÓ OTRA ───────────────────────
//
// La versión celular del formulario de producto (Figma uKqV9nKnR7pfzNfi6wTWbx,
// frames 130:448, 130:565 y 130:680) parte la ficha en cinco secciones, tres de
// ellas plegadas. La pieza no existía, y el diseño mismo proponía esta como base:
// no tenía consumidores, así que extenderla no mueve ninguna pantalla.
//
// Sin `plegable` dibuja exactamente lo de siempre, carácter por carácter.
//
// ── PLEGABLE: LA TARJETA, EL ENCABEZADO QUE SE TOCA Y EL RESUMEN ─────────
//
// Con `plegable` la sección es una tarjeta (superficie y borde de tarjeta del
// tema, radio `xl`, aire `p-4`) con un encabezado que es UN botón entero: título,
// flecha, y debajo una línea gris con lo que hay adentro (`resumen`), que solo se
// ve plegada — abierta, lo que hay adentro ya está a la vista.
//
// `abierta` lo maneja quien la usa, no la pieza. Es a propósito: el formulario
// tiene que poder abrirla solo cuando una validación falla en un campo que está
// adentro, y con el estado escondido acá no podría.
//
// Plegada, los hijos NO se montan. Así un campo plegado no recibe el foco del
// "Enter → siguiente" ni lo encuentra quien busca `[data-field]`, que es lo que
// pasaría con un `hidden`: el foco caería en un campo que no se ve.
//
// ── QUÉ NEGOCIA ──────────────────────────────────────────────────────────
//
// Plegable, cede la superficie y el borde (`sunmi-card-surface` va junto), el
// radio y el aire ante los que declare la pantalla. La disposición —columna con
// `gap-4`— es fija: es la que da el ritmo de 14 px del diseño entre campos.

import { ChevronDown, ChevronRight } from "lucide-react";

import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import { declaraBorde, declaraRadio, declaraSuperficie, paddingQueSobrevive } from "@/lib/sunmi/claseNegociada";

export default function SunmiSection({
  title,
  description,
  children,
  footer = null,
  noSeparator = false,
  className = "",
  /** Tarjeta con encabezado que abre y pliega. */
  plegable = false,
  /** Solo con `plegable`: si se ve el contenido. Lo maneja quien la usa. */
  abierta = true,
  /** Solo con `plegable`: se llama al tocar el encabezado. */
  onAlternar = null,
  /** Solo con `plegable`: la línea gris del encabezado, que se ve plegada. */
  resumen = null,
}) {
  if (plegable) {
    const superficie = declaraSuperficie(className) || declaraBorde(className) ? "" : "sunmi-card-surface";
    const radio = declaraRadio(className) ? "" : "rounded-xl";
    const aire = paddingQueSobrevive("p-4", className);
    return (
      <section
        data-sunmi-seccion={abierta ? "abierta" : "plegada"}
        className={`${superficie} ${radio} ${aire} flex flex-col gap-4 ${className}`.replace(/\s+/g, " ").trim()}
      >
        <button
          type="button"
          aria-expanded={abierta}
          onClick={() => onAlternar?.()}
          className="flex w-full flex-col gap-0.5 text-left"
        >
          <span className="flex w-full items-center gap-2">
            <span className="min-w-0 flex-1 text-base2 font-semibold sunmi-text-strong">{title}</span>
            {abierta ? (
              <ChevronDown className="size-4 shrink-0 sunmi-text-muted" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-4 shrink-0 sunmi-text-muted" aria-hidden="true" />
            )}
          </span>
          {!abierta && resumen && <span className="text-sm2 sunmi-text-muted">{resumen}</span>}
        </button>

        {abierta && <div className="flex flex-col gap-4">{children}</div>}
      </section>
    );
  }

  return (
    <section className={`flex flex-col gap-3 ${className}`}>
      {title && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] sunmi-section-title">
              {title}
            </h3>
          </div>
          {description && (
            <p className="text-[11px] sunmi-section-subtitle">{description}</p>
          )}
        </div>
      )}

      {!noSeparator && <SunmiSeparator />}

      <div className="flex flex-col gap-2">
        {children}
      </div>

      {footer && (
        <div className="mt-1">
          {footer}
        </div>
      )}
    </section>
  );
}
