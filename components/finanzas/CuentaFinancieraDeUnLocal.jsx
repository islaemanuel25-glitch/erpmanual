"use client";

// components/finanzas/CuentaFinancieraDeUnLocal.jsx
//
// LA PANTALLA DE ADENTRO DE UN LOCAL. **UNA SOLA, PARA LOS DOS QUE LA MIRAN.**
//
// El depósito llega por la lista de locales; un local llega directo a la suya.
// Lo único que los separa es cómo se llega, y eso vive en el RUTEO —la página de
// `[localId]` para uno, `TableroFinanzas` para el otro—. Esta pieza recibe los
// datos ya resueltos y no sabe quién la está mirando.
//
// Es la misma decisión que tomó la cuenta de Transferencias, y está tomada de
// entrada por lo que allá costó descubrirla: había dos pantallas para la misma
// pregunta y una se quedó atrás mostrando el período equivocado.
//
// ── EL PERÍODO ES EL SELECTOR DE TESORERÍA ───────────────────────────────
//
// `SelectorDePeriodo`, con «Otro» funcionando desde el 2026-11-30: el calendario
// de rango acá y `desde`/`hasta` en el endpoint (`leerPeriodoDelPedido`).

import { useState } from "react";

import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import { recortarActividad } from "@/lib/finanzas/presentacionResumen";

import DiaDeActividad from "./DiaDeActividad";
import ResumenDelPeriodo from "./ResumenDelPeriodo";

/** Cuántos hechos muestra el Resumen de celular antes de "Ver toda la actividad". */
export const HECHOS_EN_EL_RESUMEN = 3;

/**
 * LA LISTA COMPLETA DE LA ACTIVIDAD, como siempre: es la de escritorio y la
 * misma que abre "Ver toda la actividad" en celular. Una sola, para que las dos
 * no puedan derivar.
 */
function ActividadCompleta({ actividad, onAbrirTurno }) {
  if (!actividad.length) {
    // EL PERÍODO VACÍO EXISTE. El rango es una cuenta de calendario, no de
    // datos: decir "no hay período" sería falso. Lo hay, y no pasó nada, que es
    // una respuesta distinta y es la verdadera.
    return (
      <div className="text-center py-12 sunmi-text-muted text-xs">
        No hubo turnos ni movimientos de caja en este período.
      </div>
    );
  }
  return actividad.map((dia) => <DiaDeActividad key={dia.clave} dia={dia} onAbrirTurno={onAbrirTurno} />);
}

/**
 * LA ACTIVIDAD EN EL RESUMEN DE CELULAR: los primeros hechos y una puerta al
 * resto.
 *
 * La actividad acompaña, no compite con el Resultado: se muestran los primeros
 * HECHOS del período —en el orden canónico que ya arma el servidor, día por
 * día— y "Ver toda la actividad" dibuja en el lugar `ActividadCompleta`, la
 * misma lista de escritorio. El recorte es SOLO de presentación: no cambia la
 * fuente, no reordena y no crea una segunda lógica —vive en
 * `recortarActividad`, con su candado—.
 */
function ActividadDelResumen({ actividad, onAbrirTurno }) {
  const [verTodo, setVerTodo] = useState(false);
  const { dias, hayMas } = recortarActividad(actividad, HECHOS_EN_EL_RESUMEN);

  if (verTodo || !hayMas) {
    return <ActividadCompleta actividad={actividad} onAbrirTurno={onAbrirTurno} />;
  }

  return (
    <>
      {dias.map((dia) => (
        <DiaDeActividad key={dia.clave} dia={dia} onAbrirTurno={onAbrirTurno} />
      ))}
      <div className="flex justify-end py-2">
        <SunmiLinkButton onClick={() => setVerTodo(true)}>Ver toda la actividad ›</SunmiLinkButton>
      </div>
    </>
  );
}

export default function CuentaFinancieraDeUnLocal({
  datos,
  cargando = false,
  error = "",
  contexto,
  onCambiarUnidad,
  onElegirRango,
  onAtras,
  onAdelante,
  onAbrirTurno,
}) {
  const periodo = datos?.periodo;
  const actividad = datos?.actividad || [];

  return (
    <>
      {/* El selector de Tesorería: con «Otro», el calendario de rango. */}
      <SelectorDePeriodo
        datos={datos}
        ctx={contexto}
        hoy={hoyArgentinaISO()}
        onCambiarUnidad={onCambiarUnidad}
        onElegirRango={onElegirRango}
        onAtras={onAtras}
        onAdelante={onAdelante}
      />

      {cargando && (
        <div className="py-12">
          <SunmiLoader />
        </div>
      )}

      {error && !cargando && (
        <div className="rounded-xl border sunmi-border-danger px-4 py-3 text-xs sunmi-text-danger">
          {error}
        </div>
      )}

      {!cargando && !error && datos?.resumen && (
        <>
          <ResumenDelPeriodo resumen={datos.resumen} descripcion={periodo?.descripcion} />

          <h2 className="text-xs2 font-semibold sunmi-text-muted tracking-wider">ACTIVIDAD</h2>

          {/* Celular recorta; escritorio conserva la lista completa de antes. El
              mismo patrón y la misma frontera `md` que el Resumen de arriba. */}
          <div data-actividad="celular" className="md:hidden space-y-3.5">
            <ActividadDelResumen actividad={actividad} onAbrirTurno={onAbrirTurno} />
          </div>
          <div data-actividad="escritorio" className="hidden md:block space-y-3.5">
            <ActividadCompleta actividad={actividad} onAbrirTurno={onAbrirTurno} />
          </div>
        </>
      )}
    </>
  );
}
