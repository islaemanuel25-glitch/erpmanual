"use client";

// components/finanzas/pagos/ListaCuentasPorPagar.jsx
//
// PAGOS A PROVEEDORES: las cuentas por pagar, EN EL CALENDARIO, como la cuenta
// de un local en Transferencias.
//
// ── LA MISMA ESTRUCTURA, PIEZA POR PIEZA ─────────────────────────────────
//
// De arriba hacia abajo, lo mismo que `CuentaDeUnLocal`:
//
//   1. Día / Semana / Mes / Otro       → `ChipsDePeriodo`, la de Transferencias.
//   2. el período, con sus flechas      → `NavegadorDePeriodo`, la de Transferencias.
//   3. Pendientes / Pagados / Todos     → `SunmiFiltroEstado`, el de Control de
//                                         stock, con cuántas lista cada uno.
//   4. el resumen                       → `ResumenConImporte`, sacado de Transferencias.
//   5. el buscador, si hay filas        → `SunmiInput`, igual que allá.
//   6. Vencidas, solo en Pendientes     → `DiaConBanda`.
//   7. los días del período             → `DiaConBanda`, con `FilaConImporte` adentro.
//   8. Sin fecha, solo en Pendientes    → `DiaConBanda`.
//
// El período y la pestaña son dos cosas distintas y se eligen por separado. Qué
// fecha ubica a cada cuenta según la pestaña, y por qué Vencidas y Sin fecha se
// ven en cualquier período, está en `lib/finanzas/calendarioDePagos.js`.
//
// ── EL PERÍODO ES EL SELECTOR DE TESORERÍA ───────────────────────────────
//
// `SelectorDePeriodo`, con «Otro» funcionando desde el 2026-11-30: el rango
// elegido viaja en la URL (`desde`/`hasta`) y ubica las cuentas igual que un
// período calculado. Las flechas se apagan con un rango elegido.
//
// ── TODO VIVE EN LA URL ──────────────────────────────────────────────────
//
// Pestaña y período: desde acá se entra a una cuenta y se vuelve, y con
// `useState` se volvería siempre a Pendientes y a la semana en curso.
//
// ── LA PANTALLA NO DECIDE QUÉ ES PENDIENTE ───────────────────────────────
//
// Desde el 2026-12-02 pide TODAS una sola vez —la ruta las manda sin paginar— y
// separa cada pestaña con `cuentasDelFiltro`, la misma función con la que la
// ruta contesta una pestaña sola. Así cada botón del filtro dice cuántas lista
// (`cantidadesPorFiltro`) y cambiar de botón no vuelve a pedir nada. Lo que se
// hace acá es ubicarlas en el calendario, sobre lo que ya llegó.

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiFiltroEstado from "@/components/sunmi/SunmiFiltroEstado";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import DiaConBanda from "@/components/periodo/DiaConBanda";
import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import { CLAVE_OTRO_FINANZAS } from "@/lib/finanzas/periodoFinanciero";
import { formatearMoneda } from "@/lib/moneda";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { FILTRO_CUENTAS, cuentaCoincideConBusqueda, cuentasDelFiltro } from "@/lib/finanzas/pagosProveedores";
import {
  calendarioDeCuentas,
  cantidadesPorFiltro,
  descripcionDePagos,
  puedeAvanzarPagos,
  puedeRetrocederPagos,
  rotuloDeCuentas,
} from "@/lib/finanzas/calendarioDePagos";
import {
  parseContextoPagos,
  urlDeCuentaPorPagar,
  urlDePagosProveedores,
} from "@/lib/finanzas/contextoFinanzas";

import FilaCuentaPorPagar from "./FilaCuentaPorPagar";
import ResumenDeCuentasPorPagar from "./ResumenDeCuentasPorPagar";

export const OPCIONES_FILTRO_CUENTAS = Object.freeze([
  { clave: FILTRO_CUENTAS.PENDIENTES, texto: "Pendientes" },
  { clave: FILTRO_CUENTAS.PAGADAS, texto: "Pagados" },
  { clave: FILTRO_CUENTAS.TODAS, texto: "Todos" },
]);

export default function ListaCuentasPorPagar() {
  const router = useRouter();
  const params = useSearchParams();
  const ctx = parseContextoPagos(params);
  const { estado: filtro, unidad, desp } = ctx;

  // Las de las tres pestañas: se separan abajo, sin volver a pedir.
  const [todas, setTodas] = useState([]);
  const [variasUbicaciones, setVariasUbicaciones] = useState(false);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [busqueda, setBusqueda] = useState("");

  const cargar = useCallback(async () => {
    setCargando(true);
    setError("");
    try {
      const url = new URL("/api/finanzas/pagos-proveedores", window.location.origin);
      url.searchParams.set("estado", FILTRO_CUENTAS.TODAS);
      const res = await fetch(url.toString(), { cache: "no-store", credentials: "include" });
      const j = await res.json().catch(() => ({}));
      // El caso malo tiene rama propia: un 500 que se viera como una lista
      // vacía diría "no hay deudas" cuando lo que pasa es que no se pudo leer.
      if (!res.ok || !j.ok) throw new Error(j?.error || "No se pudieron leer las cuentas por pagar.");
      setTodas(j.cuentas || []);
      setVariasUbicaciones(Boolean(j.variasUbicaciones));
    } catch (e) {
      setError(e.message);
      setTodas([]);
    } finally {
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  // `scroll: false`: lo que cambió es el período o la pestaña, no el lugar.
  const ir = (siguiente) => router.replace(urlDePagosProveedores({ ...ctx, ...siguiente }), { scroll: false });

  const hoy = hoyArgentinaISO();
  // «Otro» (2026-11-30): el rango elegido en el calendario, que viaja en la URL.
  const rangoElegido = unidad === CLAVE_OTRO_FINANZAS && ctx.desde && ctx.hasta ? { desde: ctx.desde, hasta: ctx.hasta } : null;
  const descripcion = descripcionDePagos({ unidad, desplazamiento: desp, filtro, hoy, rangoFijo: rangoElegido });
  // Lo que dibuja `SelectorDePeriodo`, el de Tesorería. Un rango elegido no
  // navega con flechas: se elige otro.
  const selector = {
    datos: {
      periodo: { descripcion },
      puedeAvanzar: !rangoElegido && puedeAvanzarPagos(desp, filtro),
      puedeRetroceder: !rangoElegido && puedeRetrocederPagos(desp, filtro),
    },
    ctx: { unidad, desde: ctx.desde, hasta: ctx.hasta },
    hoy,
    // «Otro» arranca con el período que se estaba mirando.
    onCambiarUnidad: (u) =>
      u === CLAVE_OTRO_FINANZAS
        ? ir({ unidad: u, desp: 0, desde: descripcion.rango.desde, hasta: descripcion.rango.hasta })
        : ir({ unidad: u, desp: 0, desde: null, hasta: null }),
    onElegirRango: (desde, hasta) => ir({ unidad: CLAVE_OTRO_FINANZAS, desde, hasta }),
    onAtras: () => ir({ desp: desp - 1 }),
    onAdelante: () => ir({ desp: desp + 1 }),
  };
  // Las de la pestaña elegida, y cuántas lista cada botón, de lo ya cargado.
  const cuentas = cuentasDelFiltro(todas, filtro);
  const cantidades = cantidadesPorFiltro({ cuentas: todas, unidad, desplazamiento: desp, hoy, rangoFijo: rangoElegido });
  const listas = !cargando && !error;
  // El resumen mira TODO lo del período; el buscador solo achica lo que se lista.
  // Es la misma regla que Transferencias: el número de arriba no cambia al buscar.
  const calendario = calendarioDeCuentas({ cuentas, filtro, rango: descripcion.rango, hoy });
  const visibles = calendarioDeCuentas({
    cuentas: cuentas.filter((c) => cuentaCoincideConBusqueda(c, busqueda)),
    filtro,
    rango: descripcion.rango,
    hoy,
  });
  const grupos = [visibles.vencidas, ...visibles.dias, visibles.sinFecha].filter(Boolean);
  const hayFilas = Boolean(calendario.vencidas || calendario.dias.length || calendario.sinFecha);

  return (
    <>
      <SelectorDePeriodo {...selector} />

      {/* El filtro de estado de todo el ERP, con cuántas lista cada botón
          (2026-12-02). Sin número mientras carga o si no se pudo leer. */}
      <SunmiFiltroEstado
        opciones={OPCIONES_FILTRO_CUENTAS.map((o) => ({ ...o, cantidad: listas ? cantidades[o.clave] : null }))}
        valor={filtro}
        onCambiar={(v) => ir({ estado: v })}
        ariaLabel="Estado de las cuentas"
      />

      {cargando && (
        <div className="py-12">
          <SunmiLoader />
        </div>
      )}

      {error && !cargando && (
        <SunmiAviso tono="danger" titulo="No se pudo cargar">
          {error}
        </SunmiAviso>
      )}

      {!cargando && !error && (
        <>
          <ResumenDeCuentasPorPagar filtro={filtro} descripcion={descripcion} calendario={calendario} />

          {/* El buscador no se dibuja si no hay filas: un campo para buscar en
              una lista vacía no puede encontrar nada, y el vacío ya lo dice el
              bloque de arriba. Es la regla de Transferencias. */}
          {hayFilas && (
            <SunmiInput
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Buscar proveedor, compra o factura"
              aria-label="Buscar proveedor, compra o factura"
              className="w-full rounded-xl text-sm3"
            />
          )}

          {grupos.length === 0
            ? busqueda.trim() && (
                <div className="text-center py-12 sunmi-text-muted text-xs">
                  Ninguna cuenta coincide con la búsqueda.
                </div>
              )
            : grupos.map((g) => (
                <DiaConBanda
                  key={g.clave}
                  titulo={g.titulo}
                  dato={rotuloDeCuentas(g.cantidad)}
                  importe={formatearMoneda(g.importe)}
                >
                  {g.cuentas.map((c) => (
                    <FilaCuentaPorPagar
                      key={c.id}
                      cuenta={c}
                      filtro={filtro}
                      hoy={hoy}
                      variasUbicaciones={variasUbicaciones}
                      onAbrir={() => router.push(urlDeCuentaPorPagar(c.id, ctx))}
                    />
                  ))}
                </DiaConBanda>
              ))}
        </>
      )}
    </>
  );
}
