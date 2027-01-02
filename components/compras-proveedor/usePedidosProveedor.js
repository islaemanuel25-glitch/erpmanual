"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";

export const ESTADOS_ACTIVOS = ["BORRADOR", "CONFIRMADO", "ENVIADO"];
export const ESTADOS_PENDIENTES = ["BORRADOR", "CONFIRMADO"];
export const ESTADOS_HISTORIAL = ["RECIBIDO", "ANULADO"];

/** Lo que dice la lista vacía cuando `error`: no es lo mismo que no haya pedidos. */
export const NO_SE_PUDIERON_TRAER = "No se pudieron traer los pedidos. Probá de nuevo.";

// Umbral operativo: lo normal son los últimos 7 días.
export const DIAS_OPERATIVO = 7;

// Días de a 24 horas, solo para el orden de la lista. Los que se muestran, el
// rojo y el "Antiguo" salen de `diasEsperando`, que cuenta días de calendario.
function diasDesde(fecha) {
  if (!fecha) return 0;
  const ms = Date.now() - new Date(fecha).getTime();
  return Math.floor(ms / 86400000);
}

// Rango operativo por estado y antigüedad (>7 días = atrasado/antiguo):
//  1) ENVIADO atrasado · 2) ENVIADO reciente · 3) CONFIRMADO reciente
//  4) BORRADOR reciente · 5) CONFIRMADO/BORRADOR antiguos (y cualquier otro)
function rangoOperativo(item) {
  const atrasado = diasDesde(item.createdAt) > DIAS_OPERATIVO;
  if (item.estado === "ENVIADO") return atrasado ? 1 : 2;
  if (!atrasado && item.estado === "CONFIRMADO") return 3;
  if (!atrasado && item.estado === "BORRADOR") return 4;
  return 5;
}

function ordenarPorPrioridad(list) {
  return [...list].sort((a, b) => {
    const ra = rangoOperativo(a);
    const rb = rangoOperativo(b);
    if (ra !== rb) return ra - rb;
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    // En grupos atrasados (1 y 5) el más viejo primero; en recientes, el más nuevo primero.
    const viejoPrimero = ra === 1 || ra === 5;
    return viejoPrimero ? ta - tb : tb - ta;
  });
}

/**
 * Hook compartido de listado de pedidos a proveedor.
 * Encapsula el fetch a /api/compras-proveedor/listar (NO toca acciones).
 *
 * @param {Object} opts
 *  - estados: string[]  grupo de estados (in) cuando no hay estado puntual
 *  - estado:  string    estado puntual (tiene prioridad sobre estados)
 *  - proveedorId: string|number
 *  - fechaDesde, fechaHasta: string (YYYY-MM-DD); solo filtran si vienen ambos
 *  - porEnvio: boolean   la fecha que filtra es la de envío, o la de creación si
 *                        todavía no se envió (las bandejas)
 *  - conLosDeAntes: boolean  además del período, todos los anteriores
 *  - conFacturas: boolean    cada pedido trae cuántas `facturas` tiene
 *  - todos: boolean      el período entero, sin páginas. La ruta corta en 50 por
 *                        página: una bandeja que pedía 200 mostraba 50 y sumaba 50
 *  - pageSize: number
 *  - ordenar: boolean    aplica orden por prioridad (vistas operativas)
 *
 * `items` son siempre los de los filtros de ahora: mientras llega otro período
 * está vacío y `loading` es true, para no mostrar los de una semana con el
 * título de otra. `error` es que no se pudieron traer.
 */
export default function usePedidosProveedor({
  estados,
  estado = "",
  proveedorId = "",
  fechaDesde = "",
  fechaHasta = "",
  porEnvio = false,
  conLosDeAntes = false,
  conFacturas = false,
  todos = false,
  pageSize = 20,
  ordenar = false,
}) {
  const [trayendo, setTrayendo] = useState(true);
  // `consulta` es la que contestó: con ella se sabe si lo traído es lo de ahora.
  const [traido, setTraido] = useState({ consulta: null, items: [], total: 0, error: false });
  const [page, setPage] = useState(1);
  const ultimoPedido = useRef(0);

  // Reset de página al cambiar filtros.
  useEffect(() => {
    setPage(1);
  }, [estado, proveedorId, fechaDesde, fechaHasta]);

  const qs = new URLSearchParams(todos ? { todos: "1" } : { page: String(page), pageSize: String(pageSize) });
  if (proveedorId) qs.set("proveedorId", String(proveedorId));
  if (estado) {
    qs.set("estado", estado);
  } else if (estados && estados.length) {
    qs.set("estados", estados.join(","));
  }
  if (fechaDesde && fechaHasta) {
    qs.set("fechaDesde", fechaDesde);
    qs.set("fechaHasta", fechaHasta);
    if (porEnvio) qs.set("fechaPor", "envio");
    if (conLosDeAntes) qs.set("conLosDeAntes", "1");
  }
  if (conFacturas) qs.set("conFacturas", "1");
  const consulta = qs.toString();

  const cargar = useCallback(async () => {
    // Tocando la flecha dos veces seguidas puede contestar primero la segunda:
    // vale la última que se pidió.
    const pedido = ++ultimoPedido.current;
    setTrayendo(true);
    let data = null;
    try {
      const res = await fetch(`/api/compras-proveedor/listar?${consulta}`, {
        credentials: "include",
      });
      data = await res.json();
    } catch {
      data = null;
    }
    if (pedido !== ultimoPedido.current) return;
    setTraido((antes) =>
      data?.ok
        ? { consulta, items: data.items || [], total: data.total || 0, error: false }
        : { ...antes, consulta, items: antes.consulta === consulta ? antes.items : [], error: true }
    );
    setTrayendo(false);
  }, [consulta]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  const alDia = traido.consulta === consulta;
  const items = useMemo(
    () => (!alDia ? [] : ordenar ? ordenarPorPrioridad(traido.items) : traido.items),
    [alDia, ordenar, traido.items]
  );
  const totalPages = todos ? 1 : Math.max(1, Math.ceil(traido.total / pageSize));

  return {
    loading: trayendo || !alDia,
    error: alDia && traido.error,
    items,
    page,
    setPage,
    totalPages,
    recargar: cargar,
  };
}
