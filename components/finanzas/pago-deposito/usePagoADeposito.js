"use client";

// components/finanzas/pago-deposito/usePagoADeposito.js
//
// LA CONSULTA DE PAGO A DEPÓSITO, COMPARTIDA POR LAS DOS ENTRADAS.
//
// Es la hermana de `useFinanzasDelLocal`: el mismo contexto de período en la URL
// —unidad y desplazamiento de `contextoFinanzas`— y las mismas flechas con
// `replace`, pero contra `/api/finanzas/pago-a-deposito`, que es liviano. El
// depósito pregunta sin `destino` y ve la lista; un local, la suya; el depósito
// entrando a un local manda `destino`.
//
// El porqué de "el estado vive en la URL" y "las flechas usan replace" está en
// `lib/finanzas/contextoFinanzas.js` y en `useFinanzasDelLocal`: acá no se repite.

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import {
  parseContextoFinanzas,
  serializarContextoFinanzas,
  periodoParaLaApi,
} from "@/lib/finanzas/contextoFinanzas";
import { CLAVE_OTRO_FINANZAS, DESPLAZAMIENTO_POR_DEFECTO } from "@/lib/finanzas/periodoFinanciero";

export function usePagoADeposito({ destino = null } = {}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  const ctx = useMemo(() => parseContextoFinanzas(params), [params]);
  const { unidad, desp: desplazamiento } = ctx;
  // Lo que se le pide a la API. `null` = «Otro» sin las dos fechas todavía.
  const consultaPeriodo = useMemo(() => periodoParaLaApi(ctx)?.toString() ?? null, [ctx]);

  const escribirUrl = useCallback(
    (siguiente) => {
      const qs = serializarContextoFinanzas({ ...ctx, ...siguiente });
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [ctx, pathname, router]
  );

  const [datos, setDatos] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");

  const cargar = useCallback(async () => {
    if (destino && !consultaPeriodo) {
      setDatos(null);
      setCargando(false);
      return;
    }
    setCargando(true);
    setError("");
    try {
      const url = new URL("/api/finanzas/pago-a-deposito", window.location.origin);
      // `destino` y no `localId`: `localId` está reservado en esta API para el
      // alcance. Sin destino, el servidor decide lista o cuenta según quién es.
      if (destino) {
        url.searchParams.set("destino", String(destino));
      } else {
        url.searchParams.set("entrada", "1");
      }
      for (const [k, v] of new URLSearchParams(consultaPeriodo || "")) url.searchParams.set(k, v);
      const res = await fetch(url.toString(), { cache: "no-store", credentials: "include" });
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j?.error || "No se pudo cargar Pago a depósito.");
      setDatos(j);
    } catch (e) {
      setError(e.message);
      setDatos(null);
    } finally {
      setCargando(false);
    }
  }, [destino, consultaPeriodo]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  // «Otro» arranca con el rango que se estaba mirando, así no queda vacío
  // mientras se eligen las fechas; las demás unidades vuelven al período en curso.
  const rangoActual = datos?.periodo?.rango;
  const onCambiarUnidad = useCallback(
    (u) =>
      u === CLAVE_OTRO_FINANZAS
        ? escribirUrl({ unidad: u, desp: DESPLAZAMIENTO_POR_DEFECTO, desde: rangoActual?.desde ?? null, hasta: rangoActual?.hasta ?? null })
        : escribirUrl({ unidad: u, desp: DESPLAZAMIENTO_POR_DEFECTO, desde: null, hasta: null }),
    [escribirUrl, rangoActual]
  );
  const onElegirRango = useCallback(
    (desde, hasta) => escribirUrl({ unidad: CLAVE_OTRO_FINANZAS, desde, hasta }),
    [escribirUrl]
  );
  // Los topes los decide el servidor (`puedeAvanzar`/`puedeRetroceder`): acá solo
  // se respeta lo que contestó.
  const onAtras = useCallback(
    () => escribirUrl({ desp: desplazamiento - 1 }),
    [escribirUrl, desplazamiento]
  );
  const onAdelante = useCallback(
    () => escribirUrl({ desp: Math.min(0, desplazamiento + 1) }),
    [escribirUrl, desplazamiento]
  );

  return {
    datos,
    cargando,
    error,
    unidad,
    onCambiarUnidad,
    onElegirRango,
    onAtras,
    onAdelante,
    recargar: cargar,
    contexto: ctx,
  };
}
