"use client";

// components/stock_locales/control/ControlStockEscritorio.jsx
//
// EL CONTROL DE STOCK ABIERTO, EN LA COMPUTADORA. Desde `lg` (1024 px), el
// mismo corte con que Recibir transferencia pasa a `RecepcionEscritorio`.
//
// ── LA REGLA: EL CELULAR NO SE TOCA ────────────────────────────────────────
//
// `PantallaControlStock`, `TarjetaConteo` y `useControlStock` NO se modifican
// para servir a esta vista (candado: `controlStockEscritorio.test.mjs`). Esto
// recibe el MISMO `c` de `useControlStock` —la misma lista, los mismos
// contadores, los mismos guardados contra los mismos endpoints— y lo acomoda
// para un mouse. Lo que vive adentro de un archivo del celular y no está
// exportado se COPIA acá, marcado con el archivo de donde salió.
//
// Terminar, el informe y los máximos son las vistas del celular tal cual: al
// tocarlos, `c.vista` cambia y la página dibuja `PantallaControlStock`.
//
// ── LA COMPOSICIÓN ES LA DE `RecepcionEscritorio` ──────────────────────────
//
//   1. La barra: título y chip, el local y desde cuándo, el avance, el faltante
//      hasta ahora y las acciones —⋯, Volver y Terminar control—.
//   2. Las herramientas: el buscador, los seis filtros en fila
//      (`FiltroEstadoCompacto`, importado tal cual) y la categoría.
//   3. La tabla a la izquierda y el panel del producto elegido a la derecha,
//      pegado arriba.
//
// ── NADA SE GUARDA SOLO ───────────────────────────────────────────────────
//
// Solo "Aceptar" (o Enter en la cantidad) y "Está bien" guardan, con
// `c.guardarTotal`, igual que la tarjeta del celular. Lo escrito sin aceptar se
// le cuenta a `c.anotarBorrador`: vuelve al panel si se elige de nuevo el
// producto, y salir con algo pendiente pide confirmación.

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MoreHorizontal } from "lucide-react";

import SunmiAccionRapida from "@/components/sunmi/SunmiAccionRapida";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiBarraDeAvance from "@/components/sunmi/SunmiBarraDeAvance";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCampoBusquedaVoz from "@/components/sunmi/SunmiCampoBusquedaVoz";
import SunmiCampoCantidad from "@/components/sunmi/SunmiCampoCantidad";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiHojaDeConfirmacion from "@/components/sunmi/SunmiHojaDeConfirmacion";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import SunmiPaginador from "@/components/sunmi/SunmiPaginador";
import SunmiSelectAdv, { SunmiSelectOption } from "@/components/sunmi/SunmiSelectAdv";
import SunmiTable from "@/components/sunmi/SunmiTable";
import { StockQueNoCoincide, textoSinAceptar } from "@/components/stock_locales/control/PantallaControlStock";
import { CLASE_TONO } from "@/components/stock_locales/control/TarjetaConteo";
import { InsigniaEnCurso } from "@/components/transferencias/EstadoTransferenciaBadge";
import FiltroEstadoCompacto from "@/components/transferencias/FiltroEstadoCompacto";
import { PLACEHOLDER_BUSCADOR, TITULO_MAS_ACCIONES } from "@/components/transferencias/RecepcionMovil";
import { useAvisoAlSalir } from "@/hooks/useAvisoAlSalir";
import { formatearMoneda } from "@/lib/moneda";
import { MS_MAX_ENTRE_TECLAS_ESCANER, esLecturaDeEscaner } from "@/lib/pos-ventas/lecturaEscaner";
import {
  FILTRO_CONTROL,
  MODO_CASILLEROS,
  casillerosDe,
  casillerosDesdeTotal,
  horaDelConteo,
  momentoDelControl,
  porcentajeDeAvance,
  textoCantidad,
  textoDeLaDiferencia,
  textoDeUnidad,
  textoDelMaximo,
  totalDeCasilleros,
} from "@/lib/stock/control/controlStock";
import {
  TEXTO_TERMINAR_CONTROL,
  faltanteDelInforme,
  importeDeLaDiferencia,
  previaDelConteo,
  textoDeLaPrevia,
  vecinoEnLaLista,
} from "@/lib/stock/control/controlStockEscritorio";

const API = "/api/stock_locales/control";

const igualesValores = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** GET de solo lectura a un endpoint del control. Null si falla: el dato no se muestra. */
async function leer(url) {
  try {
    const r = await fetch(url, { credentials: "include" });
    const d = await r.json().catch(() => null);
    return r.ok && d?.ok !== false ? d : null;
  } catch {
    return null;
  }
}

/** Una marca chica de la tabla. COPIA de `Marca` de `RecepcionEscritorio`. */
function Marca({ tono, children }) {
  return (
    <span className={`inline-flex whitespace-nowrap rounded-md px-2 py-0.5 text-xs2 font-semibold ${tono}`}>
      {children}
    </span>
  );
}

// ── LAS CELDAS ────────────────────────────────────────────────────────────
//
// Todas de dos renglones, sin partir: las filas miden siempre lo mismo, estén
// contadas o no.

function CeldaProducto({ item, categoria }) {
  const debajo = [categoria, item.codigoBarra].filter(Boolean).join(" · ");
  return (
    <>
      <span className="block truncate font-semibold sunmi-text-strong">{item.nombre}</span>
      <span className="block truncate text-xs2 sunmi-text-muted">{debajo || " "}</span>
    </>
  );
}

function CeldaStock({ item, unidadFisica }) {
  const stock = Number(item.stock ?? 0);
  const tono = stock < 0 ? "sunmi-text-danger" : item.stockAlto ? "sunmi-text-warning" : "sunmi-text-strong";
  return (
    <>
      <span className={`block whitespace-nowrap tabular-nums font-medium ${tono}`}>{textoCantidad(stock, unidadFisica)}</span>
      <span data-maximo-stock={item.stockAlto ? "" : undefined} className="block whitespace-nowrap text-xs2 tabular-nums sunmi-text-warning">
        {item.stockAlto ? textoDelMaximo(item.stockAlto) : " "}
      </span>
    </>
  );
}

function CeldaContado({ item, unidadFisica }) {
  const conteo = item.conteo;
  if (!conteo) return <SinDato />;
  const d = textoDeLaDiferencia(conteo.diferencia, unidadFisica);
  return (
    <>
      <span className={`block whitespace-nowrap tabular-nums font-medium ${CLASE_TONO[d.tono]}`}>{textoCantidad(conteo.total, unidadFisica)}</span>
      <span className="block truncate text-xs2 sunmi-text-muted">{`${conteo.contadoPor ?? ""} · ${horaDelConteo(conteo.en)}`}</span>
    </>
  );
}

function CeldaDiferencia({ item, unidadFisica }) {
  const conteo = item.conteo;
  if (!conteo) return <SinDato />;
  const d = textoDeLaDiferencia(conteo.diferencia, unidadFisica);
  return (
    <>
      <span className={`block whitespace-nowrap tabular-nums font-medium ${CLASE_TONO[d.tono]}`}>
        {textoCantidad(conteo.diferencia, unidadFisica)}
      </span>
      <span className="block text-xs2">{" "}</span>
    </>
  );
}

function SinDato() {
  return (
    <>
      <span className="block sunmi-text-muted">—</span>
      <span className="block text-xs2">{" "}</span>
    </>
  );
}

function CeldaAcciones({ item, ocupado, onContar, onEstaBien }) {
  const contar = (texto) => (
    <SunmiLinkButton
      onClick={(e) => {
        e.stopPropagation();
        onContar(item);
      }}
      aria-label={`${texto} ${item.nombre}`}
      className="text-sm2"
    >
      {texto}
    </SunmiLinkButton>
  );
  if (item.conteo) {
    return (
      <span className="inline-flex items-center gap-2">
        <Marca tono="sunmi-state-success sunmi-text-success">✓ Contado</Marca>
        {contar("Corregir")}
      </span>
    );
  }
  // Con el sistema en negativo no hay "Está bien", como en la tarjeta: hay que
  // poner lo que hay.
  return (
    <span className="inline-flex items-center gap-2">
      {contar("Contar")}
      {Number(item.stock ?? 0) >= 0 ? (
        <SunmiAccionRapida
          onClick={(e) => {
            e.stopPropagation();
            onEstaBien(item);
          }}
          disabled={ocupado}
          className="min-h-0 px-3 py-1.5 text-sm2"
        >
          ✓ Está bien
        </SunmiAccionRapida>
      ) : null}
    </span>
  );
}

// ── EL PANEL ──────────────────────────────────────────────────────────────

function PanelDelConteo({ c, item, esDeposito, categoria, costoUnitario, foco, onGuardado, anterior, siguiente, onElegir }) {
  const casilleros = casillerosDe(item, esDeposito);
  const desglose = casilleros.modo === MODO_CASILLEROS.DESGLOSE;
  const conteo = item.conteo ?? null;
  const total = conteo?.total ?? null;
  const guardados = casillerosDesdeTotal(total, casilleros);

  // Lo escrito sin aceptar vuelve al panel, salvo que ya sea lo guardado: justo
  // después de aceptar, el borrador puede seguir anotado un instante.
  const [valores, setValores] = useState(() => {
    const borrador = c.borradores?.[item.id]?.valores;
    if (!borrador) return guardados;
    const t = totalDeCasilleros(borrador, casilleros);
    return (t.vacio ? null : t.total) === total ? guardados : borrador;
  });
  const [fallo, setFallo] = useState(false);
  const [tocado, setTocado] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const primero = useRef(null);
  const rafaga = useRef({ ultima: 0, texto: "", antes: guardados });

  const pendiente = !igualesValores(valores, guardados);
  useEffect(() => {
    c.anotarBorrador(item.id, pendiente ? valores : null, item);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(valores), pendiente]);

  // "Contar", "Corregir" o un código leído: el foco va a la cantidad.
  useEffect(() => {
    if (foco && primero.current) primero.current.focus();
  }, [foco]);

  const escrito = totalDeCasilleros(valores, casilleros);
  const previa = previaDelConteo({ item, escrito: escrito.total ?? null });
  const textoPrevia = textoDeLaPrevia(previa, casilleros.unidadFisica);
  const importe = importeDeLaDiferencia(previa.diferencia, costoUnitario);
  const unidad = textoDeUnidad(casilleros.unidadFisica);

  // Las mismas puertas que la tarjeta: "Aceptar" con algo escrito sin guardar,
  // o un contado tocado y con un número (volver a contarlo).
  const conAceptar = pendiente || (tocado && total != null && escrito.total != null);

  async function guardar(cuerpo) {
    if (guardando) return;
    setGuardando(true);
    const r = await c.guardarTotal(item.id, cuerpo);
    setGuardando(false);
    setFallo(!r);
    if (r) {
      setTocado(false);
      onGuardado();
    }
  }

  function aceptar() {
    if (escrito.invalido) {
      setFallo(true);
      return;
    }
    if (!conAceptar) return;
    guardar({ total: escrito.vacio ? null : escrito.total });
  }

  const cambiar = (clave) => (texto) => {
    setTocado(true);
    setValores((v) => ({ ...v, [clave]: texto }));
  };

  // COPIA de `alTeclear` de `TarjetaConteo`: Enter es "Aceptar", y una ráfaga
  // del lector no es una cantidad —el campo vuelve a lo que tenía y el código va
  // al buscador—.
  const alTeclear = (e) => {
    const ahora = Date.now();
    const r = rafaga.current;
    const ms = ahora - r.ultima;
    r.ultima = ahora;
    if (e.key === "Enter") {
      e.preventDefault();
      if (esLecturaDeEscaner(ms, r.texto)) {
        const codigo = r.texto;
        r.texto = "";
        setValores(r.antes);
        c.escanearDesdeLaCantidad(codigo);
        return;
      }
      r.texto = "";
      aceptar();
      return;
    }
    if (e.key.length === 1) {
      if (ms > MS_MAX_ENTRE_TECLAS_ESCANER) {
        r.texto = "";
        r.antes = valores;
      }
      r.texto += e.key;
    }
  };

  const campo = (clave, etiqueta, ref) => (
    <SunmiCampoCantidad
      valor={valores[clave] ?? ""}
      onCambiar={cambiar(clave)}
      etiqueta={etiqueta}
      minimo={0}
      decimales={!desglose && casilleros.decimales ? 3 : 0}
      conservaLoEscrito={!desglose && casilleros.decimales}
      tipo="text"
      tamano="grande"
      ocupaElAncho
      claseInput="font-semibold tabular-nums"
      difiere={fallo}
      inputRef={ref}
      onKeyDown={alTeclear}
    />
  );

  const textoAceptar = escrito.total != null ? `✓ Aceptar ${textoCantidad(escrito.total, casilleros.unidadFisica)}` : "✓ Aceptar";
  const stockDelSistema = Number(item.stock ?? 0);

  return (
    <SunmiCard className="p-5 space-y-3" data-panel-conteo={item.nombre}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg2 font-semibold sunmi-text-strong break-words">{item.nombre}</h2>
          <p className="text-sm2 sunmi-text-muted truncate">{[categoria, item.codigoBarra].filter(Boolean).join(" · ") || " "}</p>
        </div>
        {conteo ? (
          <Marca tono="sunmi-state-success sunmi-text-success">Contado</Marca>
        ) : (
          <Marca tono="sunmi-state-warning sunmi-text-warning">Sin contar</Marca>
        )}
      </div>

      <div>
        <div className="text-sm2 sunmi-text-muted">Stock del sistema</div>
        <div className={`text-xl3 font-bold tabular-nums ${stockDelSistema < 0 ? "sunmi-text-danger" : "sunmi-text-strong"}`}>
          {textoCantidad(stockDelSistema, casilleros.unidadFisica)}
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-sm2 sunmi-text-muted">Contado</div>
        {desglose ? (
          <div className="grid grid-cols-2 gap-2">
            <div className="flex min-w-0 flex-col items-center gap-0.5">
              {campo("bultos", "Bultos contados", primero)}
              <span className="text-xs2 sunmi-text-muted">bultos</span>
            </div>
            <div className="flex min-w-0 flex-col items-center gap-0.5">
              {campo("sueltas", "Sueltas contadas")}
              <span className="text-xs2 sunmi-text-muted">sueltas</span>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            {campo("valor", "Contado", primero)}
            <span className="shrink-0 text-sm2 sunmi-text-muted">{casilleros.unidad}</span>
          </div>
        )}
      </div>

      {/* La diferencia: siempre ocupa su lugar, haya algo escrito o no. */}
      <div className="rounded-lg sunmi-surface-soft px-3 py-2">
        <div className="text-xs2 sunmi-text-muted">Diferencia</div>
        <div className={`text-sm3 font-semibold tabular-nums ${textoPrevia ? CLASE_TONO[textoPrevia.tono] : "sunmi-text-muted"}`}>
          {textoPrevia ? textoPrevia.texto : "—"}
        </div>
      </div>

      {costoUnitario != null ? (
        <div className="flex items-baseline justify-between gap-3 text-sm2 tabular-nums">
          <span className="sunmi-text-muted">{`${formatearMoneda(costoUnitario)} por ${unidad}`}</span>
          <span className={importe != null && importe < 0 ? "font-semibold sunmi-text-danger" : "sunmi-text-muted"}>
            {`Diferencia ${importe == null ? "—" : formatearMoneda(importe)}`}
          </span>
        </div>
      ) : null}

      <SunmiButton color="primary" type="button" onClick={aceptar} disabled={!conAceptar || guardando} className="w-full justify-center min-h-toque">
        {textoAceptar}
      </SunmiButton>
      <p className="text-xs2 sunmi-text-danger">{fallo ? "No se guardó" : " "}</p>

      <div className="flex items-center justify-between gap-3 text-sm2">
        {anterior ? (
          <SunmiLinkButton onClick={() => onElegir(anterior)} className="text-sm2 no-underline">
            ‹ Anterior
          </SunmiLinkButton>
        ) : (
          <span />
        )}
        {siguiente ? (
          <SunmiLinkButton onClick={() => onElegir(siguiente)} className="min-w-0 truncate text-sm2 no-underline">
            Siguiente: {siguiente.nombre} ›
          </SunmiLinkButton>
        ) : null}
      </div>
    </SunmiCard>
  );
}

// ── EL BUSCADOR ───────────────────────────────────────────────────────────

/** COPIA de `BuscadorDelControl` de `PantallaControlStock`: el lector va como lectura. */
function BuscadorDelControl({ c }) {
  const ultima = useRef(0);
  const rafaga = useRef("");
  const alTeclear = (e) => {
    const ahora = Date.now();
    const ms = ahora - ultima.current;
    ultima.current = ahora;
    if (e.key === "Enter") {
      e.preventDefault();
      if (esLecturaDeEscaner(ms, rafaga.current)) c.escanear(rafaga.current);
      rafaga.current = "";
      return;
    }
    if (e.key.length === 1) {
      if (ms > MS_MAX_ENTRE_TECLAS_ESCANER) rafaga.current = "";
      rafaga.current += e.key;
    }
  };
  return (
    <SunmiCampoBusquedaVoz
      value={c.texto}
      onChange={c.setTexto}
      onVoz={c.setTexto}
      onKeyDown={alTeclear}
      placeholder={PLACEHOLDER_BUSCADOR}
      ariaLabel="Buscar producto del control"
    />
  );
}

// ── LA COMPOSICIÓN ────────────────────────────────────────────────────────

export default function ControlStockEscritorio({ c, puedeGestionar }) {
  const router = useRouter();
  const n = c.contadores ?? { total: 0, contados: 0, sinContar: 0, conDiferencia: 0, enNegativo: 0, stockAlto: 0, categorias: [] };
  const control = c.estado?.control;
  const local = c.estado?.local?.nombre || "";
  const esDeposito = c.estado?.local?.es_deposito === true;
  const [masAcciones, setMasAcciones] = useState(false);

  const nombreCategoria = useMemo(() => new Map((n.categorias ?? []).map((cat) => [cat.id, cat.nombre])), [n.categorias]);

  // ── EL PRODUCTO DEL PANEL ──────────────────────────────────────────────
  //
  // El elegido; si no, el que trajo el "Contar" de terminar (`c.fijado`) o el
  // código leído (`c.focoId`); si no, el primero de la lista.
  const [elegido, setElegido] = useState(null);
  const [foco, setFoco] = useState(0);
  const elegir = (item, conFoco = false) => {
    setElegido(item);
    if (conFoco) setFoco((f) => f + 1);
  };
  useEffect(() => {
    if (!c.focoId) return;
    const leido = c.items.find((i) => i.id === c.focoId) ?? (c.fijado?.id === c.focoId ? c.fijado : null);
    if (leido) {
      setElegido(leido);
      setFoco((f) => f + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.foco]);
  const idElegido = elegido?.id ?? null;
  const producto =
    c.items.find((i) => i.id === idElegido) ?? (c.fijado?.id === idElegido ? c.fijado : null) ?? c.items[0] ?? null;
  const anterior = vecinoEnLaLista(c.items, producto, -1);
  const siguiente = vecinoEnLaLista(c.items, producto, 1);

  // ── LO QUE CONTESTA EL SERVIDOR APARTE DE LA LISTA ─────────────────────
  //
  // El costo por unidad del elegido (`control/productos`) y el faltante hasta
  // ahora (`control/diferencias`): los dos, de los endpoints del control y solo
  // para quien ve costos. Se vuelven a pedir con cada guardado.
  const [guardadosAca, setGuardadosAca] = useState(0);
  const [costo, setCosto] = useState({ id: null, valor: null });
  useEffect(() => {
    if (!producto?.id) return;
    let vigente = true;
    leer(`${API}/productos?${new URLSearchParams({ productoLocalId: String(producto.id) })}`).then((d) => {
      if (vigente) setCosto({ id: producto.id, valor: d?.costoUnitario ?? null });
    });
    return () => {
      vigente = false;
    };
  }, [producto?.id]);

  const [informe, setInforme] = useState(null);
  const llaveInforme = `${control?.id}:${n.contados}:${n.conDiferencia}:${guardadosAca}`;
  useEffect(() => {
    let vigente = true;
    leer(`${API}/diferencias`).then((d) => {
      if (vigente && d) setInforme(d);
    });
    return () => {
      vigente = false;
    };
  }, [llaveInforme]);
  const faltante = faltanteDelInforme(informe);

  // ── SALIR CON CANTIDADES SIN ACEPTAR: lo mismo que el celular ──────────
  const [avisoSalida, setAvisoSalida] = useState(false);
  const { salir } = useAvisoAlSalir({
    activo: c.sinAceptar > 0,
    interceptarEnlaces: true,
    onIntento: () => setAvisoSalida(true),
  });

  const alGuardar = () => {
    setGuardadosAca((g) => g + 1);
    if (siguiente) elegir(siguiente);
  };
  const estaBien = async (item) => {
    const r = await c.guardarTotal(item.id, { estaBien: true });
    if (r) setGuardadosAca((g) => g + 1);
  };

  const opcionesEstado = [
    { clave: FILTRO_CONTROL.SIN_CONTAR, texto: "Sin contar", cantidad: n.sinContar },
    { clave: FILTRO_CONTROL.CON_DIFERENCIA, texto: "Con diferencia", cantidad: n.conDiferencia },
    { clave: FILTRO_CONTROL.CONTADOS, texto: "Contados", cantidad: n.contados },
    { clave: FILTRO_CONTROL.TODOS, texto: "Todos", cantidad: n.total },
    { clave: FILTRO_CONTROL.EN_NEGATIVO, texto: "En negativo", cantidad: n.enNegativo },
    { clave: FILTRO_CONTROL.STOCK_ALTO, texto: "Stock alto", cantidad: n.stockAlto },
  ];

  const unidadDe = (item) => casillerosDe(item, esDeposito).unidadFisica;
  const columnas = [
    {
      clave: "producto",
      titulo: "Producto",
      tdClassName: "max-w-0 w-full",
      render: (i) => <CeldaProducto item={i} categoria={nombreCategoria.get(i.categoriaId)} />,
    },
    { clave: "stock", titulo: "Stock sistema", align: "der", render: (i) => <CeldaStock item={i} unidadFisica={unidadDe(i)} /> },
    { clave: "contado", titulo: "Contado", align: "der", render: (i) => <CeldaContado item={i} unidadFisica={unidadDe(i)} /> },
    { clave: "diferencia", titulo: "Diferencia", align: "der", render: (i) => <CeldaDiferencia item={i} unidadFisica={unidadDe(i)} /> },
    {
      clave: "acciones",
      titulo: "",
      align: "der",
      render: (i) => <CeldaAcciones item={i} ocupado={c.ocupado} onContar={(x) => elegir(x, true)} onEstaBien={estaBien} />,
    },
  ].map((col) => ({ ...col, thClassName: "text-xs2 uppercase tracking-wider sunmi-text-muted" }));

  return (
    <div className="space-y-3" data-control-escritorio>
      {/* ── 1 · EL CONTROL ───────────────────────────────────────────────── */}
      <SunmiCard className="px-6 py-4 flex items-center gap-x-6">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="text-lg2 font-bold sunmi-text-strong">Control de stock</h1>
            <InsigniaEnCurso>Abierto</InsigniaEnCurso>
          </div>
          <p className="text-sm2 sunmi-text-muted truncate">
            {`${local} · abierto desde ${momentoDelControl(control?.abiertoEn)}`}
          </p>
        </div>

        <div className="w-72 shrink-0 space-y-1.5" data-avance-control>
          <div className="flex items-baseline gap-3">
            <span className="text-sm2 sunmi-text-muted">
              <span className="tabular-nums font-semibold sunmi-text-strong">
                {n.contados.toLocaleString("es-AR")} / {n.total.toLocaleString("es-AR")}
              </span>{" "}
              contados
            </span>
            <span className={`text-sm2 tabular-nums ${n.sinContar > 0 ? "sunmi-text-accent" : "sunmi-text-success"}`}>
              {n.sinContar > 0 ? `${n.sinContar.toLocaleString("es-AR")} sin contar` : "Nada sin contar"}
            </span>
          </div>
          <SunmiBarraDeAvance pct={porcentajeDeAvance(n.contados, n.sinContar)} />
        </div>

        {informe?.conPlata ? (
          <div className="shrink-0" data-faltante-control>
            <div className="text-sm2 sunmi-text-muted">Faltante hasta ahora</div>
            <div className="text-xl2 font-bold tabular-nums sunmi-text-danger">{faltante == null ? "—" : formatearMoneda(faltante)}</div>
          </div>
        ) : null}

        <div className="ml-auto flex shrink-0 items-center gap-3">
          {puedeGestionar ? (
            <SunmiButton
              color="slate"
              onClick={() => setMasAcciones(true)}
              aria-label={TITULO_MAS_ACCIONES}
              aria-haspopup="dialog"
              className="shrink-0"
            >
              <MoreHorizontal size={18} aria-hidden="true" />
            </SunmiButton>
          ) : null}
          <SunmiButton color="slate" onClick={() => router.back()} className="shrink-0">
            ← Volver
          </SunmiButton>
          {/* El rótulo no cambia nunca, ni ocupado: el botón no se mueve. */}
          {puedeGestionar ? (
            <SunmiButton color="primary" onClick={c.irATerminar} disabled={c.ocupado} className="shrink-0 justify-center">
              {TEXTO_TERMINAR_CONTROL}
            </SunmiButton>
          ) : null}
        </div>
      </SunmiCard>

      {/* ── 2 · LAS HERRAMIENTAS ─────────────────────────────────────────── */}
      <div className="flex items-center gap-3">
        <div ref={c.buscadorRef} className="min-w-0 flex-1" data-buscador-control="">
          <BuscadorDelControl c={c} />
        </div>
        <FiltroEstadoCompacto opciones={opcionesEstado} valor={c.chip} onCambiar={c.setChip} ariaLabel="Filtrar productos por estado" />
        <SunmiSelectAdv
          value={c.categoria == null ? "" : String(c.categoria)}
          onChange={(v) => c.setCategoria(v === "" ? null : v)}
          aria-label="Categoría"
          className="w-56 shrink-0"
        >
          <SunmiSelectOption value="">{`Todas · ${n.total}`}</SunmiSelectOption>
          {(n.categorias ?? []).map((cat) => (
            <SunmiSelectOption key={cat.id} value={String(cat.id)}>
              {`${cat.nombre} · ${cat.cantidad}`}
            </SunmiSelectOption>
          ))}
        </SunmiSelectAdv>
      </div>

      {c.aviso ? <SunmiAviso tono="danger">{c.aviso}</SunmiAviso> : null}
      {c.errorLista ? <SunmiAviso tono="danger">{c.errorLista}</SunmiAviso> : null}
      {puedeGestionar ? <StockQueNoCoincide c={c} /> : null}

      {/* ── 3 · LA LISTA Y EL PRODUCTO ───────────────────────────────────── */}
      <div className="grid grid-cols-3 items-start gap-4">
        <div className="col-span-2 min-w-0 space-y-3">
          <div className="overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card">
            {c.cargandoLista && c.items.length === 0 ? (
              <div className="py-6">
                <SunmiLoader />
              </div>
            ) : (
              <SunmiTable
                columnas={columnas}
                filas={c.items}
                claveFila={(i) => i.id}
                densidad="comoda"
                vacio="No hay productos con este filtro."
                onClickFila={(i) => elegir(i)}
                filaSeleccionada={(i) => i.id === producto?.id}
                // La elegida como en Recibir transferencia: fondo suave y el
                // borde izquierdo en el color de acción; las demás, el mismo
                // ancho de borde en el color de siempre.
                claseFila={(i) =>
                  i.id === producto?.id ? "text-sm3 border-l-2 sunmi-border-accent" : "text-sm3 border-l-2 sunmi-border"
                }
                className="text-sm3"
              />
            )}
          </div>
          <SunmiPaginador
            page={c.page}
            totalPages={c.totalPages}
            totalItems={c.totalItems}
            onPrev={() => c.setPage((p) => Math.max(1, p - 1))}
            onNext={() => c.setPage((p) => Math.min(c.totalPages, p + 1))}
            onGoToPage={(p) => c.setPage(Math.min(Math.max(1, Number(p) || 1), c.totalPages))}
          />
        </div>
        <div className="sticky top-3 min-w-0">
          {producto ? (
            <PanelDelConteo
              key={`${producto.id}:${producto.conteo?.en ?? ""}`}
              c={c}
              item={producto}
              esDeposito={esDeposito}
              categoria={nombreCategoria.get(producto.categoriaId)}
              costoUnitario={costo.id === producto.id ? costo.valor : null}
              foco={foco}
              onGuardado={alGuardar}
              anterior={anterior}
              siguiente={siguiente}
              onElegir={(x) => elegir(x, true)}
            />
          ) : (
            <SunmiCard className="p-4">
              <p className="text-sm2 sunmi-text-muted">Escaneá, buscá o elegí un producto de la lista.</p>
            </SunmiCard>
          )}
        </div>
      </div>

      {/* El "⋯": lo mismo que el del celular. COPIA de su hoja en `PantallaControlStock`. */}
      <SunmiModalLayout
        open={masAcciones}
        title={TITULO_MAS_ACCIONES}
        subtitle={`Control de stock · ${local}`}
        onClose={() => setMasAcciones(false)}
        z={NIVEL_MODAL_GLOBAL}
        forma="centrado"
        espacioCuerpo="gap-2"
      >
        <SunmiButton
          color="slate"
          className="w-full justify-center"
          onClick={() => {
            setMasAcciones(false);
            c.verDiferencias();
          }}
        >
          Ver diferencias
        </SunmiButton>
        <SunmiButton
          color="slate"
          className="w-full justify-center"
          onClick={() => {
            setMasAcciones(false);
            c.irAMaximos();
          }}
        >
          Stock alto · máximos
        </SunmiButton>
      </SunmiModalLayout>
      {avisoSalida ? (
        <SunmiHojaDeConfirmacion
          titulo="Cantidades sin aceptar"
          puntos={[textoSinAceptar(c.sinAceptar)]}
          textoConfirmar="Salir igual"
          textoTrabajando="Salir igual"
          colorConfirmar="red"
          textoVolver="Quedarme"
          trabajando={false}
          onConfirmar={() => {
            setAvisoSalida(false);
            salir();
          }}
          onVolver={() => setAvisoSalida(false)}
        />
      ) : null}
    </div>
  );
}
