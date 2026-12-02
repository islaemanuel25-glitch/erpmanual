"use client";

// components/finanzas/gastos/ListaGastos.jsx
//
// GASTOS: los de la ubicación, EN EL CALENDARIO, como Pagos a proveedores.
//
// ── LA MISMA ESTRUCTURA, PIEZA POR PIEZA ─────────────────────────────────
//
// De arriba hacia abajo, lo mismo que `ListaCuentasPorPagar`:
//
//   1-2. el período                    → `SelectorDePeriodo`, el de Tesorería
//                                         (con «Otro» desde el 2026-11-30).
//   3. Pendientes / Pagados / Todos     → `SunmiFiltroEstado`, el de Control de
//                                         stock, con cuántos lista cada uno.
//   4. la categoría                     → `SunmiChipsFiltro`, desde la API.
//   5. el resumen                       → `ResumenConImporte`, por `ResumenDeGastos`.
//   6. Nuevo gasto, si se puede crear   → `SunmiButton`, según `puedeCrear`.
//   7. el buscador, si hay filas        → `SunmiInput`.
//   8. Anteriores con saldo, Pendientes → `DiaConBanda`.
//   9. los días del período             → `DiaConBanda`, con `FilaGasto` adentro.
//
// ── EL PERÍODO FILTRA POR LA FECHA DEL GASTO ─────────────────────────────
//
// Y lo filtra la API, no la pantalla: se le pide el rango del período, y lo
// pendiente de ANTES del período, que si no desaparecería de Pendientes. Está en
// `lib/finanzas/calendarioDeGastos.js`.
//
// ── LAS TRES PESTAÑAS DE UN SOLO PEDIDO (2026-12-02) ─────────────────────
//
// El filtro de estado dice cuántos lista cada botón, así que el período se pide
// con `estado=TODAS` y los anteriores siempre, y cada pestaña se separa de lo
// cargado con `respuestasDelFiltro`. Cambiar de botón no vuelve a pedir nada;
// solo vuelve a pedir si cambia el período (en Pendientes se puede mirar una
// semana futura, y las otras dos no).
//
// ── TODO VIVE EN LA URL ──────────────────────────────────────────────────
//
// Pestaña, período y categoría: desde acá se entra a un gasto y se vuelve, y
// con `useState` se volvería siempre a Pendientes, a la semana en curso y a
// Todas. La búsqueda no viaja: es de este vistazo, como en Pagos.
//
// ── LA BÚSQUEDA, SOBRE EL CONJUNTO Y NO SOBRE LO CARGADO ─────────────────
//
// Si lo cargado es todo, se filtra acá, como en Pagos. Si la API dijo que hay
// más de los 200 que manda, buscar acá podría decir "ninguno coincide" sobre un
// gasto que existe, así que se le pregunta a la misma ruta con `q`, período y
// anteriores juntos, un momento después de la última tecla. El porqué está en
// `lib/finanzas/calendarioDeGastos.js`.
//
// ── LOS DOS VACÍOS ───────────────────────────────────────────────────────
//
// Un período sin gastos lo dice el resumen, con su nota —"No hay gastos con
// saldo en este período."—: es el estado "Período sin gastos" del diseño y el
// patrón de Pagos, y por eso el buscador ni se dibuja. Una búsqueda sin
// coincidencias sobre un período que SÍ tiene gastos lo dice la lista.
//
// ── QUIÉN PUEDE CREAR LO DICE EL SERVIDOR ────────────────────────────────
//
// El botón "Nuevo gasto" aparece con `puedeCrear` de la respuesta, que exige el
// permiso Y operar una ubicación. Y la ubicación del gasto nuevo es la que el
// servidor dice que se opera (`ubicacionOperada`): no se elige.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiFiltroEstado from "@/components/sunmi/SunmiFiltroEstado";
import SunmiChipsFiltro from "@/components/sunmi/SunmiChipsFiltro";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import DiaConBanda from "@/components/periodo/DiaConBanda";
import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import { CLAVE_OTRO_FINANZAS } from "@/lib/finanzas/periodoFinanciero";
import { OPCIONES_FILTRO_CUENTAS } from "@/components/finanzas/pagos/ListaCuentasPorPagar";
import { formatearMoneda } from "@/lib/moneda";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { descripcionDePagos, puedeAvanzarPagos, puedeRetrocederPagos } from "@/lib/finanzas/calendarioDePagos";
import { FILTRO_CUENTAS } from "@/lib/finanzas/pagosProveedores";
import {
  ESPERA_BUSQUEDA_MS,
  VACIO_DE_LA_LISTA,
  busquedaEnElServidor,
  calendarioDeGastos,
  cantidadesDeGastosPorFiltro,
  claveDeBusqueda,
  consultaDeAnteriores,
  consultaDelPeriodo,
  gastosDeLaLista,
  respuestasDelFiltro,
  rotuloDeGastos,
  textoDeBusqueda,
  vacioDeLaLista,
} from "@/lib/finanzas/calendarioDeGastos";
import { parseContextoGastos, urlDeGasto, urlDeGastos } from "@/lib/finanzas/contextoFinanzas";

import FilaGasto from "./FilaGasto";
import ModalNuevoGasto from "./ModalNuevoGasto";
import ResumenDeGastos, { totalesDeGastos } from "./ResumenDeGastos";
import TablaGastos from "./TablaGastos";
import LayoutFinanzasEscritorio from "@/components/finanzas/LayoutFinanzasEscritorio";
import SunmiSelectAdv, { SunmiSelectOption } from "@/components/sunmi/SunmiSelectAdv";

async function pedirGastos(consulta) {
  const res = await fetch(`/api/finanzas/gastos?${consulta}`, { cache: "no-store", credentials: "include" });
  const j = await res.json().catch(() => ({}));
  // El caso malo tiene rama propia: un error que se viera como una lista vacía
  // diría "no hay gastos" cuando lo que pasa es que no se pudieron leer.
  if (!res.ok || !j.ok) throw new Error(j?.error || "No se pudieron leer los gastos.");
  return j;
}

/**
 * @param {object} props
 * @param {React.ReactNode} [props.volver]  el Volver de la página: en escritorio
 *   va en la barra del molde en vez de ocupar su propia fila
 */
export default function ListaGastos({ volver = null }) {
  const router = useRouter();
  const params = useSearchParams();
  const ctx = parseContextoGastos(params);
  const { estado: filtro, unidad, desp, cat, destino } = ctx;

  const hoy = hoyArgentinaISO();
  // «Otro» (2026-11-30): el rango elegido en el calendario, que viaja en la URL.
  const rangoElegido = unidad === CLAVE_OTRO_FINANZAS && ctx.desde && ctx.hasta ? { desde: ctx.desde, hasta: ctx.hasta } : null;
  const descripcion = descripcionDePagos({ unidad, desplazamiento: desp, filtro, hoy, rangoFijo: rangoElegido });
  const { desde, hasta } = descripcion.rango || {};

  // Lo pedido, de las tres pestañas: `{ rango, periodo, anteriores }`.
  const [cargado, setCargado] = useState(null);
  const [categorias, setCategorias] = useState([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [busqueda, setBusqueda] = useState("");
  const [resultado, setResultado] = useState(null);
  const [nuevoAbierto, setNuevoAbierto] = useState(false);

  // Las categorías, una vez: salen de la tabla y no de una lista escrita acá.
  useEffect(() => {
    let vigente = true;
    (async () => {
      try {
        const res = await fetch("/api/finanzas/gastos/categorias", { cache: "no-store", credentials: "include" });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) throw new Error(j?.error || "No se pudieron leer las categorías.");
        if (vigente) setCategorias(j.categorias || []);
      } catch (e) {
        if (vigente) setError(e.message);
      }
    })();
    return () => {
      vigente = false;
    };
  }, []);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError("");
    try {
      const rango = { desde, hasta };
      // Las tres pestañas: el período en Todas y lo pendiente de antes siempre,
      // que es de Pendientes. Se separan abajo, sin volver a pedir.
      const deAntes = consultaDeAnteriores({ filtro: FILTRO_CUENTAS.PENDIENTES, rango, categoriaId: cat, destino });
      // Dos consultas a la MISMA ruta, en paralelo: el período, y lo pendiente
      // de antes. Ninguna por fila.
      const [periodo, previos] = await Promise.all([
        pedirGastos(consultaDelPeriodo({ filtro: FILTRO_CUENTAS.TODAS, rango, categoriaId: cat, destino })),
        deAntes ? pedirGastos(deAntes) : Promise.resolve(null),
      ]);
      setCargado({ rango, periodo, anteriores: previos });
    } catch (e) {
      setError(e.message);
      setCargado(null);
    } finally {
      setCargando(false);
    }
  }, [desde, hasta, cat, destino]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  // La pestaña elegida, con la forma de siempre: todo lo de abajo la lee como
  // si se hubiera pedido sola. Memorizada porque `datos` es dependencia del
  // efecto de la búsqueda: un objeto nuevo en cada render lo relanzaría siempre.
  const { periodo: datos, anteriores } = useMemo(
    () => respuestasDelFiltro({ periodo: cargado?.periodo, anteriores: cargado?.anteriores, filtro }),
    [cargado, filtro]
  );
  // Cuántos lista cada botón; sin número mientras carga o si no se pudo leer.
  const cantidades =
    !cargando && !error
      ? cantidadesDeGastosPorFiltro({ cargado, unidad, desplazamiento: desp, hoy, rangoFijo: rangoElegido })
      : {};
  const opcionesDeEstado = OPCIONES_FILTRO_CUENTAS.map((o) => ({ ...o, cantidad: cantidades[o.clave] ?? null }));

  const termino = textoDeBusqueda(busqueda);
  const contexto = { filtro, rango: { desde, hasta }, categoriaId: cat };
  const clave = claveDeBusqueda(contexto, termino);
  const alServidor = Boolean(termino) && busquedaEnElServidor({ periodo: datos, anteriores });

  // La búsqueda en el servidor: solo cuando lo cargado no alcanza, un momento
  // después de la última tecla, y la respuesta queda marcada con su consulta
  // para que una vieja no se muestre como la de ahora. Depende de `datos`
  // para volver a buscar después de un alta.
  useEffect(() => {
    if (!alServidor) return undefined;
    let vigente = true;
    const espera = setTimeout(async () => {
      try {
        const rango = { desde, hasta };
        const deAntes = consultaDeAnteriores({ filtro, rango, categoriaId: cat, q: termino, destino });
        const [periodo, previos] = await Promise.all([
          pedirGastos(consultaDelPeriodo({ filtro, rango, categoriaId: cat, q: termino, destino })),
          deAntes ? pedirGastos(deAntes) : Promise.resolve(null),
        ]);
        if (vigente) setResultado({ clave, periodo, anteriores: previos });
      } catch (e) {
        if (vigente) setResultado({ clave, error: e.message });
      }
    }, ESPERA_BUSQUEDA_MS);
    return () => {
      vigente = false;
      clearTimeout(espera);
    };
  }, [alServidor, clave, termino, filtro, desde, hasta, cat, datos, destino]);

  // `scroll: false`: lo que cambió es el período, la pestaña o la categoría.
  const ir = (siguiente) => router.replace(urlDeGastos({ ...ctx, ...siguiente }), { scroll: false });

  // Lo que dibuja `SelectorDePeriodo`, el de Tesorería, en celular y en la
  // barra de escritorio. Un rango elegido no navega con flechas.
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
    onElegirRango: (d, h) => ir({ unidad: CLAVE_OTRO_FINANZAS, desde: d, hasta: h }),
    onAtras: () => ir({ desp: desp - 1 }),
    onAdelante: () => ir({ desp: desp + 1 }),
  };

  // El resumen mira TODO lo del período; el buscador solo achica lo que se lista.
  const calendario = calendarioDeGastos({ gastos: datos?.gastos || [], anteriores: anteriores?.gastos || [], filtro });
  const lista = gastosDeLaLista({ periodo: datos, anteriores, busqueda, contexto, resultado });
  const visibles = calendarioDeGastos({ gastos: lista.gastos, anteriores: lista.anteriores, filtro });
  const grupos = [visibles.anteriores, ...visibles.dias].filter(Boolean);
  const hayFilas = Boolean(calendario.anteriores || calendario.dias.length);
  const errorDeBusqueda = lista.enElServidor && resultado?.clave === clave ? resultado.error : "";
  const vacio = vacioDeLaLista({ busqueda, hayFilas, grupos, esperando: lista.esperando, error: errorDeBusqueda });

  const listo = !cargando && !error && datos;

  // Debajo de `md`, `celular` es la pantalla de siempre, pieza por pieza. Desde
  // `md`, el molde de Finanzas: barra, totales, filtros y la tabla. Las dos
  // leen y escriben la misma URL y el mismo estado, así que no pueden decir
  // cosas distintas; el ancho elige cuál se ve.
  return (
    <>
      <LayoutFinanzasEscritorio
        periodo={<SelectorDePeriodo {...selector} tamano="compacto" />}
        acciones={
          <>
            {volver}
            {datos?.puedeCrear && (
              <SunmiButton color="primary" onClick={() => setNuevoAbierto(true)}>
                + Nuevo gasto
              </SunmiButton>
            )}
          </>
        }
        totales={listo ? totalesDeGastos({ filtro, calendario }) : null}
        filtros={
          <>
            {/* El filtro de estado de todo el ERP, con su número (2026-12-02).
                `shrink-0`: en la franja no se aplasta contra el buscador. */}
            <SunmiFiltroEstado
              opciones={opcionesDeEstado}
              valor={filtro}
              onCambiar={(v) => ir({ estado: v })}
              ariaLabel="Estado de los gastos"
              className="shrink-0"
            />
            <SunmiSelectAdv
              value={cat == null ? "" : String(cat)}
              onChange={(c) => ir({ cat: c ? Number(c) : null })}
              aria-label="Categoría"
              className="w-48 shrink-0"
            >
              <SunmiSelectOption value="">Categoría: Todas</SunmiSelectOption>
              {categorias.map((c) => (
                <SunmiSelectOption key={c.id} value={String(c.id)}>
                  {c.nombre}
                </SunmiSelectOption>
              ))}
            </SunmiSelectAdv>
            {listo && hayFilas && (
              <div className="min-w-0 flex-1">
                <SunmiInput
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  placeholder="Buscar concepto, beneficiario o comprobante"
                  aria-label="Buscar concepto, beneficiario o comprobante"
                  className="w-full rounded-lg text-sm3"
                />
              </div>
            )}
          </>
        }
        contenido={
          <>
            {error && !cargando && (
              <SunmiAviso tono="danger" titulo="No se pudo cargar">
                {error}
              </SunmiAviso>
            )}
            {listo && lista.incompleta && (
              <SunmiAviso tono="warning" titulo="Lista incompleta">
                Hay más gastos de los que se pueden mostrar juntos. Elegí un período más corto o una categoría
                para ver todos.
              </SunmiAviso>
            )}
            {listo && errorDeBusqueda && (
              <SunmiAviso tono="danger" titulo="No se pudo buscar">
                {errorDeBusqueda}
              </SunmiAviso>
            )}
            {!error && !errorDeBusqueda && (
              <TablaGastos
                grupos={listo ? grupos : []}
                filtro={filtro}
                hoy={hoy}
                cargando={cargando || Boolean(listo && lista.esperando)}
                vacio={vacio}
                variasUbicaciones={Boolean(datos?.variasUbicaciones)}
                onAbrir={(gasto) => router.push(urlDeGasto(gasto.id, ctx))}
              />
            )}
          </>
        }
        celular={
    <>
      <SelectorDePeriodo {...selector} />

      <SunmiFiltroEstado
        opciones={opcionesDeEstado}
        valor={filtro}
        onCambiar={(v) => ir({ estado: v })}
        ariaLabel="Estado de los gastos"
      />

      <SunmiChipsFiltro
        opciones={categorias.map((c) => ({ clave: String(c.id), texto: c.nombre }))}
        valor={cat}
        onCambiar={(c) => ir({ cat: c ? Number(c) : null })}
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

      {!cargando && !error && datos && (
        <>
          <ResumenDeGastos filtro={filtro} descripcion={descripcion} calendario={calendario} />

          {lista.incompleta && (
            <SunmiAviso tono="warning" titulo="Lista incompleta">
              Hay más gastos de los que se pueden mostrar juntos. Elegí un período más corto o una categoría
              para ver todos.
            </SunmiAviso>
          )}

          {datos.puedeCrear && (
            <SunmiButton color="primary" className="w-full" onClick={() => setNuevoAbierto(true)}>
              Nuevo gasto
            </SunmiButton>
          )}

          {hayFilas && (
            <SunmiInput
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder="Buscar concepto, beneficiario o comprobante"
              aria-label="Buscar concepto, beneficiario o comprobante"
              className="w-full rounded-xl text-sm3"
            />
          )}

          {lista.esperando && (
            <div className="py-12">
              <SunmiLoader />
            </div>
          )}

          {errorDeBusqueda && (
            <SunmiAviso tono="danger" titulo="No se pudo buscar">
              {errorDeBusqueda}
            </SunmiAviso>
          )}

          {vacio === VACIO_DE_LA_LISTA.BUSQUEDA && (
            <div className="text-center py-12 sunmi-text-muted text-xs">Ningún gasto coincide con la búsqueda.</div>
          )}

          {!lista.esperando &&
            !errorDeBusqueda &&
            grupos.map((g) => (
              <DiaConBanda key={g.clave} titulo={g.titulo} dato={rotuloDeGastos(g.cantidad)} importe={formatearMoneda(g.importe)}>
                {g.gastos.map((gasto) => (
                  <FilaGasto
                    key={gasto.id}
                    gasto={gasto}
                    filtro={filtro}
                    hoy={hoy}
                    variasUbicaciones={Boolean(datos.variasUbicaciones)}
                    onAbrir={() => router.push(urlDeGasto(gasto.id, ctx))}
                  />
                ))}
              </DiaConBanda>
            ))}
        </>
      )}
    </>
        }
      />

      {datos?.puedeCrear && (
        <ModalNuevoGasto
          abierto={nuevoAbierto}
          categorias={categorias}
          ubicacion={datos.ubicacionOperada}
          onCerrar={() => setNuevoAbierto(false)}
          onCreado={() => {
            setNuevoAbierto(false);
            cargar();
          }}
        />
      )}
    </>
  );
}
