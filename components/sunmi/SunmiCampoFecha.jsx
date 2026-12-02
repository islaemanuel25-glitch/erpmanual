"use client";

// UN CAMPO DE FECHA SUELTO: un día, con el calendario del navegador.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Es el campo de fecha de `ModalNuevoGasto` —Fecha, Vencimiento y Fecha del
// pago—, que era `SunmiInput` con `type="date"` escrito en cada lugar
// (docs/roadmap/kit-celular-relevamiento.md: el kit no tenía un campo de fecha
// suelto y nueve archivos usaban `<input type="date">` crudo). Se sacó TAL CUAL:
// el `type` va primero y el resto de los atributos en el orden en que los pasa
// la pantalla, así que el HTML del modal quedó idéntico, comparado antes y
// después.
//
// ── PARA QUÉ NO ES ────────────────────────────────────────────────────────
//
// Para elegir un PERÍODO. Eso es `SelectorDePeriodo` con `usePeriodoEnPantalla`,
// y las pantallas que se pasaron del calendario viejo tienen un candado que les
// prohíbe volver a esto (`components/periodo/usePeriodoEnPantalla.test.mjs`).
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// Lo mismo que `SunmiInput`, en el que delega: `w-full` solo si la pantalla no
// declaró un ancho. La pieza no agrega ninguna clase propia.

import { forwardRef } from "react";

import SunmiInput from "@/components/sunmi/SunmiInput";

const SunmiCampoFecha = forwardRef(function SunmiCampoFecha(props, ref) {
  return <SunmiInput ref={ref} type="date" {...props} />;
});

export default SunmiCampoFecha;
