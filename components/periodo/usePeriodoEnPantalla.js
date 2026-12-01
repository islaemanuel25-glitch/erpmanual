"use client";
// components/periodo/usePeriodoEnPantalla.js
//
// EL SELECTOR DE FECHA ESTÁNDAR PARA LAS PANTALLAS QUE FILTRAN EN EL CELULAR.
//
// `SelectorDePeriodo` (el de Tesorería) recibe lo que le manda una API: el
// título del período y si las flechas avanzan. Recibir mercadería y Pedidos
// pendientes no le preguntan el período al servidor: traen la lista y la
// filtran acá. Este hook arma, con el MISMO cálculo que ya usaban
// (`descripcionDelPeriodo`), lo que el selector espera recibir. Así las dos
// dibujan el selector de Tesorería tal cual, sin una copia al lado.
//
// ── "OTRO" DEJA DE MENTIR ─────────────────────────────────────────────────
//
// Antes, tocar "Otro" marcaba el chip y seguía mostrando la semana: el chip
// decía una cosa y la lista otra. Ahora, como en Tesorería, aparece el
// calendario de rango del kit y el navegador dice "Período elegido" con las
// flechas apagadas. Al tocar "Otro" el rango arranca en el período que se
// estaba mirando, así la lista no queda vacía mientras se eligen las fechas.

import { useMemo, useState } from "react";
import { CLAVE_OTRO } from "@/components/transferencias/ChipsDePeriodo";
import { UNIDADES } from "@/lib/transferencias/periodoDePago";
import { descripcionDelPeriodo } from "@/lib/transferencias/descripcionDelPeriodo";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";

export default function usePeriodoEnPantalla({ unidadInicial = UNIDADES.SEMANA } = {}) {
  const [unidad, setUnidad] = useState(unidadInicial);
  const [desplazamiento, setDesplazamiento] = useState(0);
  const [rangoElegido, setRangoElegido] = useState(null);

  const hoy = hoyArgentinaISO();
  const esOtro = unidad === CLAVE_OTRO && Boolean(rangoElegido);

  const periodo = useMemo(
    () =>
      esOtro
        ? descripcionDelPeriodo({ rangoFijo: rangoElegido, hoy })
        : descripcionDelPeriodo({ unidad, desplazamiento, hoy }),
    [esOtro, rangoElegido, unidad, desplazamiento, hoy]
  );

  const selector = {
    datos: {
      periodo: { descripcion: { titulo: periodo.titulo, subtitulo: periodo.subtitulo } },
      puedeAvanzar: !esOtro && desplazamiento < 0,
      puedeRetroceder: !esOtro,
    },
    ctx: { unidad, desde: rangoElegido?.desde || "", hasta: rangoElegido?.hasta || "" },
    hoy,
    // Cambiar de unidad vuelve al período en curso: quedarse en el
    // desplazamiento anterior mostraría "hace tres meses" sin que nadie lo pida.
    onCambiarUnidad: (u) => {
      if (u === CLAVE_OTRO) setRangoElegido(periodo.rango);
      setUnidad(u);
      setDesplazamiento(0);
    },
    onElegirRango: (desde, hasta) => setRangoElegido({ desde, hasta }),
    onAtras: () => setDesplazamiento((d) => d - 1),
    onAdelante: () => setDesplazamiento((d) => Math.min(0, d + 1)),
  };

  /**
   * Volver a un rango exacto que viene de afuera —el regreso desde el detalle
   * de una venta trae desde y hasta en la URL—: queda como «Otro» con ese
   * rango, que es lo único que se puede afirmar de dos fechas sueltas.
   */
  const fijarRango = (desde, hasta) => {
    if (!desde || !hasta) return;
    setRangoElegido({ desde, hasta });
    setUnidad(CLAVE_OTRO);
    setDesplazamiento(0);
  };

  /** Volver a como arrancó la pantalla: el período en curso de la unidad inicial. */
  const reiniciar = () => {
    setUnidad(unidadInicial);
    setDesplazamiento(0);
    setRangoElegido(null);
  };

  return { periodo, selector, fijarRango, reiniciar };
}
