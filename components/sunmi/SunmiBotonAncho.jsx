"use client";

// EL BOTÓN ANCHO: 44 px de alto (`min-h-toque`), a ancho completo, en seis
// tipos — primario (relleno), secundario (contorno), secundarioRelleno (relleno
// como «Volver»), peligro (contorno rojo del tema), peligroRelleno (fondo rojo
// del tema) y fantasma (solo texto de acción).
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era `BotonTesoreria` de `components/tesoreria/PiezasTesoreria.jsx` (Figma
// 14:67), que ya usaban Tesorería, Sueldos y el Control de stock. Se sacó TAL
// CUAL —mismas props, mismo marcado— y esas pantallas pasan a usar ésta; el
// HTML quedó idéntico, comparado antes y después. Es `SunmiButton`: el tipo
// elige color y contorno del kit.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// Ancho, alto mínimo, alineación, radio, tamaño y peso de letra ceden ante los
// que declare la pantalla; el resto de la negociación la hace `SunmiButton`.
// Si la pantalla no declara ninguno de esos ejes —como los dos `flex-1` de
// hoy—, la cadena es carácter por carácter la de antes.

import SunmiButton from "@/components/sunmi/SunmiButton";
import {
  declaraAltoMinimo,
  declaraPesoDeLetra,
  declaraRadio,
  declaraTamanoDeLetra,
} from "@/lib/sunmi/claseNegociada";
import { declaraAncho } from "@/lib/sunmi/claseAncho";

/**
 * Los tipos: el color del kit y el contorno, en tokens del tema.
 *
 * `peligroRelleno` (2026-12-06) es el de confirmar una anulación en Finanzas:
 * fondo de peligro y texto de superficie, que es exactamente el color `red` de
 * `SunmiButton` (`--pos-danger` sobre `--app-bg`). `peligro` es el contorno que
 * abre la hoja; éste es el que escribe.
 *
 * `secundarioRelleno` (2027-01-02) es el de los papeles del pedido: relleno con
 * el color de «Volver», `slate`. `secundario` sigue siendo el contorno.
 */
export const TIPOS_DE_BOTON_ANCHO = Object.freeze({
  primario: { color: "primary", clase: "" },
  secundario: { color: "ghost", clase: "border sunmi-divider sunmi-text-strong" },
  secundarioRelleno: { color: "slate", clase: "" },
  peligro: { color: "ghost", clase: "border sunmi-border-danger sunmi-text-danger" },
  peligroRelleno: { color: "red", clase: "" },
  fantasma: { color: "ghost", clase: "sunmi-text-accent" },
});

/** `justify-*` sin variante: no hay un `declara` para ese eje en el kit. */
const declaraJustificado = (className) => className.split(/\s+/).some((t) => /^!?justify-/.test(t));

const PROPIAS = [
  ["w-full", declaraAncho],
  ["min-h-toque", declaraAltoMinimo],
  ["justify-center", declaraJustificado],
  ["rounded-xl", declaraRadio],
  ["text-base", declaraTamanoDeLetra],
  ["font-semibold", declaraPesoDeLetra],
];

export default function SunmiBotonAncho({ tipo = "primario", children, className = "", ...props }) {
  const b = TIPOS_DE_BOTON_ANCHO[tipo] || TIPOS_DE_BOTON_ANCHO.primario;
  const cede = PROPIAS.map(([, declara]) => Boolean(className) && declara(className));
  const clase = cede.some(Boolean)
    ? [...PROPIAS.filter((_, i) => !cede[i]).map(([c]) => c), b.clase, className].join(" ").replace(/\s+/g, " ").trim()
    : `w-full min-h-toque justify-center rounded-xl text-base font-semibold ${b.clase} ${className}`;
  return (
    <SunmiButton color={b.color} type="button" className={clase} {...props}>
      {children}
    </SunmiButton>
  );
}
