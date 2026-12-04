"use client";

// components/pos-ventas/useVentasEnEspera.js
//
// LAS VENTAS EN ESPERA DE LA UBICACIÓN, COMO LAS VE EL CHIP DEL POS.
//
// Las crea el chat, desde afuera de la caja, así que el POS tiene que ir a
// buscarlas: al abrir, cada 30 segundos mientras la pestaña está a la vista, en
// el momento en que vuelve a estarlo, y cuando la página lo pide (después de
// cerrar la hoja, retomar o descartar). Siempre la misma ruta
// (`GET /api/pos-ventas/en-espera`), nada nuevo del lado del servidor.
//
// Con la pestaña oculta no consulta: un POS minimizado no tiene a quién
// mostrarle el chip, y la vuelta a la vista ya dispara una consulta.
//
// Si la red falla —o el servidor contesta sin `ok`— el chip queda como estaba.
// No se avisa nada: el chip es un aviso, y el POS (con su cola sin internet)
// sigue andando igual. La siguiente consulta lo pone al día.
//
// Solo cuenta la respuesta de la ÚLTIMA consulta: una que salió antes de
// retomar y vuelve después traería la venta que la caja ya se llevó, y el chip
// volvería a aparecer.

import { useCallback, useEffect, useRef, useState } from "react";

/** Cada cuánto se vuelve a consultar con el POS a la vista. */
export const CADA_CUANTO_CONSULTA_MS = 30_000;

// Una sola lista vacía: una nueva en cada render cambiaría la dependencia del
// chip registrado en el shell y lo volvería a registrar sin motivo.
const SIN_VENTAS = Object.freeze([]);

const estaOculta = () => typeof document !== "undefined" && document.visibilityState === "hidden";

export function useVentasEnEspera(localId) {
  // Con el local al que pertenecen: si la caja cambia de ubicación, las de la
  // anterior no se muestran mientras llega la primera consulta de la nueva.
  const [leidas, setLeidas] = useState({ localId: null, items: [] });
  const ultima = useRef(0);

  const consultar = useCallback(async () => {
    if (!localId || estaOculta()) return;
    const esta = (ultima.current += 1);
    try {
      const res = await fetch(`/api/pos-ventas/en-espera?localId=${localId}`, { credentials: "include" });
      const data = await res.json();
      if (esta === ultima.current && data?.ok) setLeidas({ localId, items: data.items || [] });
    } catch {
      // Sin conexión: el chip queda como estaba.
    }
  }, [localId]);

  useEffect(() => {
    // La primera consulta al abrir: `consultar` deja el estado recién cuando
    // vuelve la red (después de un await), no en este render, así que no hay
    // cascada. El linter no ve el await a través del useCallback.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    consultar();
    const reloj = setInterval(consultar, CADA_CUANTO_CONSULTA_MS);
    const alVolverALaVista = () => {
      if (!estaOculta()) consultar();
    };
    document.addEventListener("visibilitychange", alVolverALaVista);
    return () => {
      clearInterval(reloj);
      document.removeEventListener("visibilitychange", alVolverALaVista);
    };
  }, [consultar]);

  const ventas = leidas.localId === localId ? leidas.items : SIN_VENTAS;
  return { ventas, consultar };
}
