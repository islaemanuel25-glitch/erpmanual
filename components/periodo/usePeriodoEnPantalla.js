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

const UNIDADES_CON_FLECHAS = new Set(Object.values(UNIDADES));

/**
 * El período con el que vuelve una pantalla que guardó el suyo en la URL. Es la
 * misma regla de `fijarRango`, extendida: si vino el chip, se vuelve al chip
 * —"la semana anterior" sigue siendo la semana anterior y no un «Otro» con dos
 * fechas—; si vinieron solo las fechas, «Otro» con ese rango, que es lo único
 * que se puede afirmar de dos fechas sueltas; si no vino nada, el período en
 * curso de la unidad inicial.
 *
 * @param {{ unidad?: string, desp?: number, fechaDesde?: string, fechaHasta?: string } | null} retorno
 *   lo que devuelve `parseReturnParams`, ya validado.
 */
export function periodoDeRetorno(retorno, unidadInicial = UNIDADES.SEMANA) {
  const rango = retorno?.fechaDesde && retorno?.fechaHasta ? { desde: retorno.fechaDesde, hasta: retorno.fechaHasta } : null;
  if (retorno?.unidad && UNIDADES_CON_FLECHAS.has(retorno.unidad)) {
    return { unidad: retorno.unidad, desplazamiento: Math.min(0, Number(retorno.desp) || 0), rangoElegido: null };
  }
  if (rango) return { unidad: CLAVE_OTRO, desplazamiento: 0, rangoElegido: rango };
  return { unidad: unidadInicial, desplazamiento: 0, rangoElegido: null };
}

/**
 * @param {object} [opciones]
 * @param {string} [opciones.unidadInicial] el chip con el que arranca (Semana).
 * @param {object} [opciones.retorno] el período guardado en la URL, para nacer
 *   ya en él (ver `periodoDeRetorno`). Se lee una sola vez, al montar: nacer en
 *   el período correcto evita dibujar y pedir primero la semana en curso.
 */
export default function usePeriodoEnPantalla({ unidadInicial = UNIDADES.SEMANA, retorno = null } = {}) {
  const [inicio] = useState(() => periodoDeRetorno(retorno, unidadInicial));
  const [unidad, setUnidad] = useState(inicio.unidad);
  const [desplazamiento, setDesplazamiento] = useState(inicio.desplazamiento);
  const [rangoElegido, setRangoElegido] = useState(inicio.rangoElegido);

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

  // `estado` es lo que una pantalla guarda en la URL para poder volver al mismo
  // período (Reportes de ventas, desde el 2026-12-02).
  return { periodo, selector, fijarRango, reiniciar, estado: { unidad, desplazamiento } };
}
