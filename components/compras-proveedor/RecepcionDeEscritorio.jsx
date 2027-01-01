"use client";

// RECIBIR UN PEDIDO EN LA COMPUTADORA (desde 768 px).
//
// Es la composición: la tarjeta de arriba, las facturas, los filtros, la tabla
// de productos con el panel de Corregir al costado y lo que va abajo. Los datos,
// las cuentas y lo que se guarda son los de la página, los mismos que usa el
// celular; acá se decide dónde va cada cosa y qué producto está abierto.
//
// `HojaCorregirLinea` se dibuja SIEMPRE en el mismo lugar del árbol: desde
// 1280 px es un panel (`alCostado`) y más abajo la ventana de siempre, así que
// agrandar la ventana del navegador no pierde lo que se estaba escribiendo.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiBarraDeAvance from "@/components/sunmi/SunmiBarraDeAvance";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiInsignia from "@/components/sunmi/SunmiInsignia";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import FiltroEstadoCompacto from "@/components/transferencias/FiltroEstadoCompacto";
import { TEXTO_TENGO_LA_FACTURA } from "@/components/compras-proveedor/BloqueDeLaFactura";
import HojaCorregirLinea from "@/components/compras-proveedor/HojaCorregirLinea";
import PanelAlCostado, { TEXTO_PANEL_VACIO, TEXTO_TODO_REVISADO } from "@/components/compras-proveedor/PanelAlCostado";
import ProductosSinBoletaEscritorio from "@/components/compras-proveedor/ProductosSinBoletaEscritorio";
import TablaDeLaRecepcion from "@/components/compras-proveedor/TablaDeLaRecepcion";
import { textoDelContexto } from "@/components/compras-proveedor/TarjetaContextoDelPedido";
import { nombreDeFactura } from "@/components/comprobantes/PanelComprobantes";
import { claveDeFila } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { FILTRO, esFilaDeEnvase, opcionesDeFiltro, pasaFiltro } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { gananciaDelDeposito, textoDeLaGanancia } from "@/lib/compras-proveedor/gananciaDelDeposito";
import {
  BAJADA_CONTAR_SIN_FACTURA,
  TITULO_SIN_FACTURA,
  filaRevisada,
  filasDeLaTabla,
  ofreceDividir,
  porcentajeEntreParentesis,
  sumaDeLosTotales,
} from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import { siguienteSinRevisar } from "@/lib/compras-proveedor/recepcion/siguienteSinRevisar";
import { useEntraElPanel } from "@/lib/layout/useEsEscritorio";
import { formatearMoneda } from "@/lib/moneda";

export const ROTULO_LO_QUE_ENTRA = "Lo que entra, a tu precio de compra";
export const TEXTO_RECIBIR = "Recibir mercadería";
export const TEXTO_AGREGAR_EXTRA = "+ Agregar producto extra";
export const TITULO_SIN_GUARDAR = "Hay cambios sin guardar";
export const TEXTO_SEGUIR_ACA = "Seguir acá";
export const TEXTO_DESCARTAR = "Descartar y pasar al otro";
export const TEXTO_DESCARTAR_Y_RECIBIR = "Descartar y recibir";
export const TEXTO_DESCARTAR_Y_SEGUIR = "Descartar y seguir";

/**
 * Las dos medidas que usa `.sunmi-panel-al-costado`: cuánto ocupa arriba lo que
 * queda fijo y cuánto se ve de la página. Se miden porque la tarjeta es más alta
 * con el motivo que no deja recibir, o en dos líneas.
 */
function useMedidasDelPanel(raiz, tarjeta) {
  useLayoutEffect(() => {
    const pagina = raiz.current?.closest("main");
    if (!pagina || typeof ResizeObserver === "undefined") return undefined;
    const medir = () => {
      const fija = getComputedStyle(tarjeta.current).position === "sticky";
      raiz.current.style.setProperty("--alto-arriba", `${fija ? tarjeta.current.offsetHeight : 0}px`);
      raiz.current.style.setProperty("--alto-visible", `${pagina.clientHeight}px`);
    };
    const observador = new ResizeObserver(medir);
    observador.observe(tarjeta.current);
    observador.observe(pagina);
    return () => observador.disconnect();
  }, [raiz, tarjeta]);
}

/** Un importe de la tarjeta de arriba, con su rótulo. */
function Importe({ rotulo, valor, debajo = null, tono = "sunmi-text-strong" }) {
  return (
    <div>
      <p className="text-sm2 sunmi-text-muted">{rotulo}</p>
      <p className={`text-xl2 font-bold tabular-nums whitespace-nowrap ${tono}`}>{valor}</p>
      {debajo && <p className="text-sm2 sunmi-text-muted tabular-nums">{debajo}</p>}
    </div>
  );
}

function Avance({ revisadas, total, sinPapel }) {
  const faltan = total - revisadas;
  return (
    <div className="w-52 space-y-1">
      <p className="flex items-baseline justify-between gap-2 text-sm2">
        <span className="sunmi-text-muted">
          <span className="font-semibold tabular-nums sunmi-text-strong">{`${revisadas} / ${total}`}</span>
          {sinPapel ? " revisados" : " revisadas"}
        </span>
        <span className={faltan > 0 ? "sunmi-text-accent" : "sunmi-text-success"}>
          {faltan > 0 ? `${faltan} sin revisar` : "Todo revisado"}
        </span>
      </p>
      <SunmiBarraDeAvance pct={total > 0 ? Math.round((revisadas / total) * 100) : null} />
    </div>
  );
}

/**
 * @param {object} contexto    `{ proveedor, id, cantItems, totalEstimado }`
 * @param {boolean} hayLista   ya se sabe qué productos son
 * @param {object[]} grupos    los de la conciliación: de qué factura es cada fila
 * @param {number[]} ordenDeFacturas  los ids, como los numera el panel de facturas
 * @param {object|null} abierta       la fila que se está corrigiendo
 * @param {object} hoja        las props de `HojaCorregirLinea` que ya arma la página
 * @param {Function} onGuardar (datos, fila) => `{ ok, error }`: espera a la base
 * @param {Function} onNoVino  (fila, noVino) => `{ ok, error }`
 * @param {Function} onRefrescar (fila): dejarla abierta con lo que vuelva de la base
 * @param {object} sinBoleta   las props de `ProductosSinBoletaEscritorio`
 * @param {object} extra       `{ abierto, onAbrir, onCerrar, contenido }`
 */
export default function RecepcionDeEscritorio({
  contexto,
  sinPedidoPrevio = false,
  sinPapel = false,
  volver,
  comprobantes = null,
  arreglos = null,
  cargando = null,
  hayLista = false,
  filas: todas = [],
  grupos = [],
  ordenDeFacturas = [],
  totalDelPapel = null,
  noDejaRecibir = null,
  ocupado = false,
  onRecibir,
  onTengoLaFactura,
  revisadas = {},
  corregidas = {},
  ocupadas = {},
  onCoincide,
  abierta = null,
  onAbrir,
  hoja = {},
  onGuardar,
  onNoVino,
  onRefrescar,
  onDividir,
  onModificarDivision,
  onDeshacerDivision,
  deshaciendo = false,
  falloDeLaDivision = null,
  sinBoleta = {},
  extra = null,
  onAnular = null,
}) {
  const raiz = useRef(null);
  const tarjeta = useRef(null);
  useMedidasDelPanel(raiz, tarjeta);
  const conPanel = useEntraElPanel() === true;

  const [filtro, setFiltro] = useState(FILTRO.TODOS);
  const noSonProductos = useMemo(() => todas.filter(esFilaDeEnvase), [todas]);
  const filas = useMemo(() => todas.filter((f) => !esFilaDeEnvase(f)), [todas]);
  const visibles = useMemo(() => filas.filter((f) => pasaFiltro(f, filtro)), [filas, filtro]);
  const cuenta = useMemo(() => gananciaDelDeposito(filas, { totalDelPapel }), [filas, totalDelPapel]);
  const yaRevisada = (f) => filaRevisada(f, revisadas);
  const cuantasRevisadas = filas.filter(yaRevisada).length;

  const facturaDe = useMemo(() => {
    const deQuien = new Map();
    grupos.forEach((g, i) => {
      const id = g?.comprobante?.id ?? null;
      if (id == null) return;
      const lugar = ordenDeFacturas.indexOf(id);
      const factura = { clave: id, nombre: nombreDeFactura(lugar >= 0 ? lugar : i) };
      for (const f of g.filas || []) deQuien.set(claveDeFila(f), factura);
    });
    return (f) => deQuien.get(claveDeFila(f)) ?? null;
  }, [grupos, ordenDeFacturas]);

  // ── QUÉ PRODUCTO ESTÁ ABIERTO ───────────────────────────────────────────
  const claveAbierta = abierta ? claveDeFila(abierta) : null;
  const sinGuardar = useRef(false);
  // Lo que se tocó con cambios sin guardar en el abierto: `{ texto, hacer }`,
  // el botón que los descarta y lo que sigue. Espera la respuesta.
  const [pendiente, setPendiente] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const guardandoAlgo = guardando || hoja.guardando === true;
  // Lo que hay AHORA, para lo que sigue después de esperar a la base.
  const ahora = useRef({});
  ahora.current = { filas, visibles, claveAbierta, conPanel, yaRevisada };

  const hayCambios = () => Boolean(abierta) && conPanel && sinGuardar.current;
  const abrir = (f) => {
    if (abierta && claveDeFila(f) === claveAbierta) return setPendiente(null);
    if (hayCambios()) return setPendiente({ texto: TEXTO_DESCARTAR, hacer: () => onAbrir(f) });
    setPendiente(null);
    return onAbrir(f);
  };
  const cerrar = () => {
    setPendiente(null);
    onAbrir(null);
  };
  // Con el panel, estos dos quedan a mano con un producto a medio corregir: sin
  // preguntar, entraba lo que decía antes (2026-12-30).
  const cerrarYTengoLaFactura = () => {
    cerrar();
    onTengoLaFactura();
  };
  const tengoLaFactura = () => {
    if (hayCambios()) setPendiente({ texto: TEXTO_DESCARTAR_Y_SEGUIR, hacer: cerrarYTengoLaFactura });
    else cerrarYTengoLaFactura();
  };
  const recibir = () => {
    if (!hayCambios()) {
      setPendiente(null);
      onRecibir();
      return;
    }
    setPendiente({
      texto: TEXTO_DESCARTAR_Y_RECIBIR,
      hacer: () => {
        onAbrir(null);
        onRecibir();
      },
    });
  };
  /** Al siguiente sin revisar; en la ventana, se cierra. Si mientras se guardaba
   *  se pasó a otro producto, no se lo saca de ahí. */
  const seguir = (clave) => {
    const a = ahora.current;
    if (a.claveAbierta !== clave) return;
    setPendiente(null);
    onAbrir(
      a.conPanel
        ? siguienteSinRevisar({
            filas: a.filas,
            visibles: a.visibles,
            actual: clave,
            clave: claveDeFila,
            estaRevisada: a.yaRevisada,
          })
        : null
    );
  };

  const guardar = async (datos) => {
    const clave = claveAbierta;
    setGuardando(true);
    try {
      const r = await onGuardar(datos, abierta);
      if (r?.ok) seguir(clave);
      return r;
    } finally {
      setGuardando(false);
    }
  };
  const noVino = async (f, valor) => {
    setGuardando(true);
    try {
      const r = await onNoVino(f, valor);
      if (!r?.ok) return r;
      if (!valor && conPanel) onRefrescar(f);
      else seguir(claveDeFila(f));
      return r;
    } finally {
      setGuardando(false);
    }
  };
  const coincide = async (f) => {
    await onCoincide(f);
    // Revisado desde la tabla, ya no hay qué corregir en el panel.
    if (ahora.current.claveAbierta === claveDeFila(f) && ahora.current.yaRevisada(f)) cerrar();
  };
  const dividir = (f) => {
    // Una ventana arriba de otra no: en la ventana, Corregir se cierra.
    if (!conPanel) cerrar();
    onDividir(f);
  };

  // El renglón abierto puede dejar de existir: se borró o se volvió a leer la
  // factura, o se lo dividió.
  const sigueEnLaLista = claveAbierta == null || filas.some((f) => claveDeFila(f) === claveAbierta);
  useEffect(() => {
    if (hayLista && !sigueEnLaLista) onAbrir(null);
  }, [hayLista, sigueEnLaLista, onAbrir]);

  // Llegó una conciliación nueva: el panel muestra la fila nueva del producto
  // abierto, y si tiene cambios escritos no se le toca nada. El que la página
  // está esperando (`hoja.guardando`) lo pone ella.
  const conservar = useRef(null);
  const ponerAlDia = useRef(null);
  ponerAlDia.current = () => {
    if (!abierta || !conPanel || sinGuardar.current || hoja.guardando) return;
    const nueva = todas.find((f) => claveDeFila(f) === claveAbierta);
    if (!nueva || nueva === abierta) return;
    conservar.current = nueva;
    onAbrir(nueva);
  };
  useEffect(() => ponerAlDia.current(), [grupos]);

  const lugar = filas.findIndex((f) => claveDeFila(f) === claveAbierta);
  const avisoSinGuardar = pendiente && (
    <SunmiAviso tono="warning" titulo={TITULO_SIN_GUARDAR}>
      <span className="mt-2 flex flex-wrap gap-2">
        <SunmiButton color="slate" type="button" onClick={() => setPendiente(null)}>
          {TEXTO_SEGUIR_ACA}
        </SunmiButton>
        <SunmiButton
          color="slate"
          type="button"
          onClick={() => {
            setPendiente(null);
            pendiente.hacer();
          }}
        >
          {pendiente.texto}
        </SunmiButton>
      </span>
    </SunmiAviso>
  );

  const despuesDeLaLista = (
    <>
      {hayLista &&
        (sinPapel
          ? extra && (
              <SunmiButton color="slate" type="button" onClick={extra.onAbrir} className="self-start">
                {TEXTO_AGREGAR_EXTRA}
              </SunmiButton>
            )
          : <ProductosSinBoletaEscritorio {...sinBoleta} />)}
      {onAnular && (
        <SunmiButton
          color="ghost"
          type="button"
          disabled={ocupado}
          onClick={onAnular}
          className="self-start border sunmi-border-danger sunmi-text-danger text-sm2"
        >
          Anular pedido
        </SunmiButton>
      )}
    </>
  );

  return (
    <div ref={raiz} className="sunmi-bg w-full flex flex-col gap-bloque" data-recepcion-escritorio="">
      <div ref={tarjeta} className="sunmi-fija-arriba">
        <SunmiCard className="px-6 py-4 flex flex-col gap-3">
          <div className="flex flex-wrap xl:flex-nowrap items-center gap-x-6 gap-y-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h2 className="min-w-0 text-lg3 font-bold sunmi-text-strong break-words">
                  {contexto.proveedor} <span className="sunmi-text-muted">{`#${contexto.id}`}</span>
                </h2>
                <SunmiInsignia tono="muted">{sinPedidoPrevio ? "Llegó sin pedido" : "Esperando mercadería"}</SunmiInsignia>
              </div>
              <p className="text-sm2 sunmi-text-muted tabular-nums">
                {textoDelContexto({ ...contexto, nacidoDeFactura: sinPedidoPrevio })}
              </p>
            </div>
            {hayLista && (
              <div className="order-3 xl:order-none basis-full xl:basis-auto flex items-start gap-x-6">
                <Avance revisadas={cuantasRevisadas} total={filas.length} sinPapel={sinPapel} />
                {sinPapel ? (
                  <Importe rotulo={ROTULO_LO_QUE_ENTRA} valor={formatearMoneda(sumaDeLosTotales(filas))} />
                ) : (
                  <>
                    <Importe rotulo="Factura" valor={formatearMoneda(cuenta.factura)} />
                    <Importe
                      rotulo={`Ganancia sobre ${cuenta.productosEnLaCuenta} de ${cuenta.productos} productos`}
                      valor={`${formatearMoneda(cuenta.ganancia)} ${porcentajeEntreParentesis(cuenta.porcentaje)}`.trim()}
                      debajo={`A tus precios: ${formatearMoneda(cuenta.interno)}`}
                      tono={cuenta.ganancia < 0 ? "sunmi-text-danger" : "sunmi-text-strong"}
                    />
                  </>
                )}
              </div>
            )}
            <div className="shrink-0 ml-auto flex items-center gap-3">
              {volver}
              {hayLista && (
                <SunmiButton color="primary" type="button" disabled={ocupado || guardandoAlgo || noDejaRecibir != null} onClick={recibir}>
                  {ocupado ? "Procesando..." : TEXTO_RECIBIR}
                </SunmiButton>
              )}
            </div>
          </div>
          {hayLista && !sinPapel && !cuenta.esLaResta && (
            <p className="text-sm2 sunmi-text-muted tabular-nums break-words">{textoDeLaGanancia(cuenta)}</p>
          )}
          {hayLista && noDejaRecibir && (
            <p className="text-sm3 sunmi-text-warning break-words" data-no-deja-recibir="">
              {noDejaRecibir}
            </p>
          )}
        </SunmiCard>
      </div>

      {comprobantes}
      {sinPapel && (
        <SunmiCard className="px-6 py-3 flex items-center gap-4" data-llego-sin-factura="">
          <p className="min-w-0 flex-1 text-sm3 sunmi-text-muted">
            <span className="font-semibold sunmi-text-strong">{TITULO_SIN_FACTURA}</span>
            {` · ${BAJADA_CONTAR_SIN_FACTURA}`}
          </p>
          <SunmiButton
            color="slate"
            type="button"
            onClick={tengoLaFactura}
          >
            {TEXTO_TENGO_LA_FACTURA}
          </SunmiButton>
        </SunmiCard>
      )}
      {arreglos}
      {cargando}

      {hayLista && (
          <div className="flex flex-col gap-3">
            <div>
              <FiltroEstadoCompacto
                opciones={opcionesDeFiltro(filas)}
                valor={filtro}
                onCambiar={setFiltro}
                ariaLabel={sinPapel ? "Filtrar productos del pedido" : "Filtrar productos de la factura"}
              />
            </div>
            {falloDeLaDivision && <p className="text-sm2 sunmi-text-danger break-words">{falloDeLaDivision}</p>}
            <div className={conPanel ? "grid grid-cols-3 gap-4" : ""}>
              <div className={conPanel ? "min-w-0 col-span-2 flex flex-col gap-bloque" : ""}>
                <TablaDeLaRecepcion
                  items={filasDeLaTabla({ visibles, filas, noSonProductos, sinPedidoPrevio, facturaDe })}
                  sinPapel={sinPapel}
                  sinPedidoPrevio={sinPedidoPrevio}
                  yaRevisada={yaRevisada}
                  corregida={(f) => Boolean(corregidas[f.pedidoDetalleId]?.principal)}
                  ocupadas={ocupadas}
                  ocupado={deshaciendo}
                  elegida={conPanel ? claveAbierta : null}
                  onCoincide={coincide}
                  onCorregir={abrir}
                  onDividir={sinPapel ? null : dividir}
                  onModificarDivision={onModificarDivision}
                  onDeshacerDivision={onDeshacerDivision}
                />
                {conPanel && despuesDeLaLista}
              </div>
              {/* La celda mide lo que mide la de al lado: el panel se queda
                  fijo adentro de ella mientras la lista se desplaza. Lo que va
                  después de la lista está en esa columna: debajo de las dos, al
                  llegar al final empujaba el panel abajo de la tarjeta fija. */}
              <div className="min-w-0">
                {conPanel && !abierta && (
                  <PanelAlCostado>
                    <p className="py-6 text-center text-sm3 sunmi-text-muted">
                      {filas.length > 0 && cuantasRevisadas === filas.length ? TEXTO_TODO_REVISADO : TEXTO_PANEL_VACIO}
                    </p>
                  </PanelAlCostado>
                )}
                <HojaCorregirLinea
                  {...hoja}
                  fila={abierta}
                  abierta={!!abierta}
                  revisada={abierta ? yaRevisada(abierta) : false}
                  guardando={guardandoAlgo}
                  alGuardar={setGuardando}
                  conservar={conservar}
                  onCerrar={() => {
                    hoja.onCerrar?.();
                    cerrar();
                  }}
                  onGuardar={guardar}
                  onNoVino={noVino}
                  onPapelGuardado={onRefrescar}
                  onDividir={!sinPapel && abierta && ofreceDividir(abierta, { sinPedidoPrevio }) ? dividir : null}
                  sinGuardar={sinGuardar}
                  alCostado={
                    conPanel
                      ? {
                          contexto: lugar >= 0 ? `Producto ${lugar + 1} de ${filas.length}` : null,
                          aviso: avisoSinGuardar,
                        }
                      : null
                  }
                />
              </div>
            </div>
          </div>
      )}
      {!(hayLista && conPanel) && despuesDeLaLista}

      {extra && (
        <SunmiModalLayout
          open={extra.abierto}
          title="Agregar producto extra"
          onClose={extra.onCerrar}
          maxWidth="max-w-3xl"
          forma="centrado"
          z={NIVEL_MODAL_GLOBAL}
          espacioCuerpo="mt-3 gap-renglon"
        >
          {extra.contenido}
        </SunmiModalLayout>
      )}
    </div>
  );
}
