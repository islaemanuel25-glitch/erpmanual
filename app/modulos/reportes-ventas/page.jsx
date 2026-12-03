"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fechaHoraAR } from "@/lib/fechas/formatearFechaHora";
import {
  buildDetalleUrl,
  parseReturnParams,
  serializeReturnParams,
} from "@/lib/reportes-ventas/returnParams";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import usePeriodoEnPantalla from "@/components/periodo/usePeriodoEnPantalla";
import { useDesdeMd } from "@/lib/layout/useEsEscritorio";
import SunmiSelectAdv from "@/components/sunmi/SunmiSelectAdv";
import SunmiTable from "@/components/sunmi/SunmiTable";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import ReporteVentasPorCliente from "@/components/reportes-ventas/ReporteVentasPorCliente";
import { ShoppingCart, Banknote, Scissors, Wallet, TrendingUp } from "lucide-react";
import { useUser } from "@/app/context/UserContext";
import useContextoActivo from "@/hooks/useContextoActivo";
import SinPermisos from "@/components/auth/SinPermisos";
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import SunmiTarjetaMetrica from "@/components/sunmi/SunmiTarjetaMetrica";
import SunmiChipsFiltro from "@/components/sunmi/SunmiChipsFiltro";
import SunmiPaginador from "@/components/sunmi/SunmiPaginador";
import SunmiSelectorDeOpciones from "@/components/sunmi/SunmiSelectorDeOpciones";
import SunmiVacio from "@/components/sunmi/SunmiVacio";
import { ORDEN_PRODUCTOS } from "@/lib/reportes-ventas/rentabilidadProductos";
import {
  filtrosDeLaMemoria,
  mismosFiltros,
  guardarMemoria,
  leerMemoria,
  olvidarMemoria,
  guardarVisitada,
  leerVisitada,
  olvidarVisitada,
  leerVentaModificada,
  olvidarVentaModificada,
} from "@/lib/reportes-ventas/memoriaDelReporte";
import {
  ResumenCelular,
  DesgloseCelular,
  TarjetaVentaCelular,
  ProductosCelular,
} from "@/components/reportes-ventas/ReporteVentasCelular";

// Las dos vistas de la lista, para el segmentado del celular. En la
// computadora siguen siendo los dos botones de siempre.
const VISTAS = Object.freeze([
  { clave: "venta", texto: "Por venta" },
  { clave: "cliente", texto: "Por cliente" },
]);


// "efectivo" → "Efectivo": el nombre de una forma de pago como lo escribe la
// tabla de computadora (que usa `capitalize` sobre la misma clave).
const nombreDeForma = (clave) => (clave ? clave.charAt(0).toUpperCase() + clave.slice(1) : "");

function formatPrecio(n) {
  return Number(n).toLocaleString("es-AR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}
const money = (n) => `$ ${formatPrecio(n)}`;

// Cantidad en es-AR: enteros sin decimales, fraccionarios con máx 3 útiles.
function formatCantidad(n) {
  const num = Number(n);
  if (!isFinite(num)) return "0";
  if (Number.isInteger(num)) return num.toLocaleString("es-AR");
  return num.toLocaleString("es-AR", { maximumFractionDigits: 3 });
}

// Formatea una fecha ISO (o Date) en hora argentina, ej: 13/05/2026 21:35
function formatFechaHoraAR(iso) {
  if (!iso) return "";
  const d = iso instanceof Date ? iso : new Date(iso);
  return fechaHoraAR(d, { vacio: "" });
}

// Restauración de scroll acotada al módulo (por tab). El contenedor scrolleable del
// layout es <main> (mismo criterio que Productos).
const SCROLL_KEY = "reportes-ventas:scroll";
function getVentasScrollEl() {
  if (typeof document === "undefined") return null;
  return document.querySelector("main");
}

export default function ReportesVentasPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { perfil } = useUser();
  const { loading: loadingCtx, contexto, needsContexto } = useContextoActivo();

  // ── EL ESTADO DE LA PANTALLA VIVE EN SU URL (2026-12-02) ─────────────────
  //
  // Período, forma de pago, pestaña y página. Antes vivían solo en memoria: al
  // volver de "Ver venta" con el atrás del celular, la URL de acá no tenía nada
  // y la pantalla arrancaba vacía. Ahora se escriben en la URL a medida que
  // cambian (ver el efecto de más abajo) y se leen UNA vez, al montar: el atrás
  // vuelve a esa URL y el botón «Volver a ventas» arma la misma desde el
  // detalle, así que los dos llegan al mismo lugar. El mecanismo es el de
  // siempre —`returnParams`—, con el chip del período agregado.
  const [retorno] = useState(() => parseReturnParams(searchParams));

  // ── AL VOLVER DE UNA VENTA, LO QUE YA HABÍA (2026-12-03) ─────────────────
  //
  // Si la URL trae los mismos filtros con que se guardó la memoria al tocar
  // «Ver venta», y no pasaron `VIGENCIA_MEMORIA_MS`, la pantalla arranca con
  // esos datos y no pide nada (`lib/reportes-ventas/memoriaDelReporte.js`).
  // Se leen acá, en el inicializador, para que el primer dibujo ya los tenga:
  // ni un cuadro con el indicador de carga. El local de la URL es el que
  // decidió los datos: el botón y el atrás lo llevan siempre.
  const paginaDeLaUrl = retorno.tab === "cliente" ? 1 : (retorno.page ?? 1);
  const filtrosDeLaUrl = { ...retorno, pagina: paginaDeLaUrl };
  const [memoria] = useState(() => leerMemoria(filtrosDeLaMemoria(filtrosDeLaUrl)));
  // Una corrección o una anulación hecha mientras la venta estaba abierta.
  const [ventaModificada] = useState(() => leerVentaModificada());
  // La venta que se abrió, para marcarla en la lista hasta que se abra otra o
  // se cambie de período o de forma de pago.
  const [visitada, setVisitada] = useState(() => leerVisitada(filtrosDeLaUrl));
  // La memoria y el aviso de modificada se usan UNA vez: leídos, se borran.
  useEffect(() => {
    olvidarMemoria();
    olvidarVentaModificada();
  }, []);

  // Filtros
  // El período: el selector de fechas de Tesorería, arrancando en la semana en
  // curso (Emanuel, 2026-11-30), o en el que traiga la URL. El reporte se carga
  // solo al entrar y cada vez que cambia el período o la forma de pago.
  const desdeMd = useDesdeMd();
  const { periodo, selector, estado: estadoPeriodo } = usePeriodoEnPantalla({ retorno });
  const { desde: fechaDesde, hasta: fechaHasta } = periodo.rango;
  const [formaPago, setFormaPago] = useState(retorno.formaPago ?? "");
  const localId = retorno.localId ?? contexto?.localId ?? null;

  // ── EL CELULAR (debajo de md) TIENE SU PROPIO DIBUJO (2026-12-02) ─────────
  //
  // El rediseño aprobado en Figma (ver `components/reportes-ventas/
  // ReporteVentasCelular.jsx`). La computadora dibuja exactamente lo de antes:
  // se elige en el código y no con clases `md:hidden`, para que su HTML no
  // cambie ni en un nodo escondido. `desdeMd` arranca sin saber (null) y se
  // resuelve antes de que la página tenga usuario para dibujar.
  const celular = desdeMd === false;
  // En el celular el reporte es SIEMPRE de todas las formas de pago: el
  // desplegable no está y lo reemplazan los chips, que filtran solo la lista.
  const formaDelReporte = celular ? "" : formaPago;
  // El chip de forma de pago de la lista del celular. `null` = todas.
  const [formaLista, setFormaLista] = useState(retorno.formaLista ?? null);
  // El chip de la sección de productos del celular. Se conserva al volver de
  // una venta, como el resto del estado.
  const [ordenProductos, setOrdenProductos] = useState(retorno.productos ?? ORDEN_PRODUCTOS.VENDIDOS);
  // Cuántas ventas tiene la lista sin chip: el número del chip "Todas".
  const [totalDeTodas, setTotalDeTodas] = useState(memoria?.totalDeTodas ?? null);

  // Datos
  const [reporte, setReporte] = useState(memoria?.reporte ?? null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  // Vista del período: "venta" (venta por venta) | "cliente" (agrupada por cliente)
  const [vista, setVista] = useState(retorno.tab ?? "venta");

  // Listado venta por venta
  const LIMIT_VENTAS = 50;
  const [listado, setListado] = useState(memoria?.listado ?? null);
  const [paginacion, setPaginacion] = useState(memoria?.paginacion ?? null);
  const [pageVentas, setPageVentas] = useState(memoria?.pageVentas ?? retorno.page ?? 1);
  const [loadingListado, setLoadingListado] = useState(false);
  // Filtros de la última carga. La paginación los usa para no desincronizarse
  // del resumen.
  const [filtrosVigentes, setFiltrosVigentes] = useState(memoria?.filtrosVigentes ?? null);

  // Cada carga lleva un número. Una respuesta que llega cuando ya se pidió otra
  // se descarta: si alguien toca dos períodos seguidos, se ve el último que
  // pidió, nunca uno viejo que llegó tarde.
  const pedidoRef = useRef(0);
  // La página con la que se vuelve: la de la URL, solo en la primera carga. Un
  // período o una forma de pago nuevos arrancan en la página 1.
  const paginaDeRetornoRef = useRef(retorno.tab === "cliente" ? 1 : (retorno.page ?? 1));
  // El chip de la URL vale solo para la primera carga, como la página: un
  // período nuevo vuelve a "Todas", porque sus formas de pago pueden ser otras.
  const primeraCargaRef = useRef(true);
  // La vista por cliente: lo que muestra ahora (para guardarlo al abrir una
  // venta) y lo que tiene que mostrar al volver (solo la primera vez).
  const porClienteRef = useRef(null);
  const porClienteInicialRef = useRef(memoria?.porCliente ?? null);
  const alCargarPorCliente = (datos) => {
    porClienteRef.current = datos;
    porClienteInicialRef.current = null;
  };

  // ── ACÁ HUBO UN INTERRUPTOR "VER TAMBIÉN LAS INTERNAS". SE SACÓ ───────────
  //
  // Existió unas horas el 2026-08-20 y se retiró el mismo día por decisión de
  // producto. Lo había puesto para llegar al botón de anular una venta interna,
  // pero eso partía de una premisa equivocada: **una transferencia mal enviada
  // se corrige desde Transferencias**, que es el documento que el local destino
  // recibe y revisa. Ventas no tiene por qué ser el camino.
  //
  // Se anota para que no vuelva: si alguien necesita ver una operación interna,
  // la pregunta correcta no es "cómo la muestro en el listado comercial" sino
  // "qué le falta al módulo de Transferencias".

  // ── EL REPORTE SE CARGA SOLO (2026-12-02) ────────────────────────────────
  //
  // Al entrar, y cada vez que cambia el período (chips, ‹ ›, Otro) o la forma
  // de pago. Antes había que tocar «Generar reporte» y, hasta tocarlo, la
  // pantalla mostraba "Seleccioná las fechas y generá el reporte". Espera al
  // contexto activo porque de ahí sale el local cuando la URL no lo trae.
  useEffect(() => {
    if (loadingCtx || desdeMd === null || !fechaDesde || !fechaHasta) return;
    const primera = primeraCargaRef.current;
    const page = paginaDeRetornoRef.current;
    paginaDeRetornoRef.current = 1;
    const chip = primera ? formaLista : null;
    if (!primera && formaLista) setFormaLista(null);
    primeraCargaRef.current = false;
    // Otro período u otra forma de pago: la venta que se había abierto deja de
    // estar marcada.
    if (!primera) {
      setVisitada(null);
      olvidarVisitada();
    }
    // Al volver de una venta con la memoria de estos mismos filtros, no se pide
    // nada. Se compara contra lo que la pantalla pediría AHORA (el local del
    // contexto, la forma del reporte en este ancho), no solo contra la URL. Si
    // la venta se corrigió o se anuló, se pide igual, pero en segundo plano.
    const filtrosAhora = { fechaDesde, fechaHasta, formaPago: formaDelReporte, localId };
    if (primera && memoria && memoria.celular === celular && mismosFiltros(memoria.filtrosVigentes, filtrosAhora)) {
      if (ventaModificada != null) cargarReporte(page, chip, { enSegundoPlano: true });
      return;
    }
    cargarReporte(page, chip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingCtx, desdeMd, fechaDesde, fechaHasta, formaDelReporte, localId]);

  // Escribe el estado en la URL, sin navegar: `replaceState` no agrega una
  // entrada al historial (el atrás sigue yendo a donde iba) y Next lo sincroniza
  // con `useSearchParams`. Es lo que lee la pantalla al volver.
  useEffect(() => {
    const qs = serializeReturnParams({
      tab: vista,
      page: pageVentas,
      fechaDesde,
      fechaHasta,
      localId,
      formaPago,
      unidad: estadoPeriodo.unidad,
      desp: estadoPeriodo.desplazamiento,
      formaLista,
      productos: ordenProductos,
    });
    const url = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
    if (url !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, "", url);
    }
  }, [vista, pageVentas, fechaDesde, fechaHasta, localId, formaPago, estadoPeriodo.unidad, estadoPeriodo.desplazamiento, formaLista, ordenProductos]);

  // En un período sin ventas a clientes con nombre no hay "Por cliente": si se
  // estaba ahí, se vuelve solo a "Por venta" (y la URL con él). Se mira recién
  // con el reporte cargado: mientras carga no se sabe.
  useEffect(() => {
    if (reporte && reporte.hayClientes !== true && vista === "cliente") setVista("venta");
  }, [reporte, vista]);

  // Restauración de scroll ACOTADA: solo si venimos de "Ver venta" (hay marca) y
  // la pestaña coincide. Se espera a que haya QUÉ mostrar —el listado en "Por
  // venta", el reporte en "Por cliente"— y recién ahí se consume la marca. Antes
  // se consumía al montar, con la lista todavía vacía: el scroll no tenía a
  // dónde ir y la marca se tiraba (2026-12-02). Como la lista puede terminar de
  // dibujarse un poco después, se reintenta cuadro a cuadro hasta que alcance el
  // alto, con un tope de unos dos segundos.
  useEffect(() => {
    const hayQueMostrar = vista === "venta" ? listado !== null && !loadingListado : reporte !== null && !loading;
    if (!hayQueMostrar) return;
    let raw = null;
    try { raw = sessionStorage.getItem(SCROLL_KEY); } catch {}
    if (!raw) return;
    let saved = null;
    try { saved = JSON.parse(raw); } catch {}
    try { sessionStorage.removeItem(SCROLL_KEY); } catch {}
    if (!saved || saved.tab !== vista) return;
    const y = Number(saved.y) || 0;
    let intentos = 0;
    const llevar = () => {
      const el = getVentasScrollEl();
      if (!el) return;
      if (el.scrollHeight - el.clientHeight >= y || intentos >= 120) {
        el.scrollTop = y;
        return;
      }
      intentos += 1;
      requestAnimationFrame(llevar);
    };
    requestAnimationFrame(llevar);
  }, [vista, listado, loadingListado, reporte, loading]);

  // Navega a la página "Ver venta" con el contexto actual del listado, guardando
  // scroll + venta seleccionada para restaurar al volver. `tab` permite marcar el
  // origen ("venta" o "cliente").
  const irADetalle = (ventaId, tab = vista) => {
    try {
      const el = getVentasScrollEl();
      sessionStorage.setItem(
        SCROLL_KEY,
        JSON.stringify({ y: el ? el.scrollTop : 0, ventaId, tab })
      );
    } catch {}
    // Lo que hay en pantalla, para mostrarlo tal cual al volver. Solo si hay
    // una carga terminada: una a medio llegar no es algo que valga recordar.
    const filtrosAlSalir = { fechaDesde, fechaHasta, localId, formaPago, formaLista, pagina: tab === "cliente" ? 1 : pageVentas };
    if (reporte && listado && !loading && !loadingListado) {
      guardarMemoria({
        filtros: filtrosAlSalir,
        datos: {
          reporte, listado, paginacion, pageVentas, totalDeTodas, filtrosVigentes, celular,
          // La de otro período no sirve: se guarda solo si es de estos filtros.
          porCliente: mismosFiltros(porClienteRef.current?.filtros, filtrosVigentes) ? porClienteRef.current : null,
        },
      });
    }
    guardarVisitada({ ventaId, filtros: filtrosAlSalir });
    const ctx = {
      tab,
      page: pageVentas,
      fechaDesde,
      fechaHasta,
      localId,
      formaPago,
      unidad: estadoPeriodo.unidad,
      desp: estadoPeriodo.desplazamiento,
      formaLista,
      productos: ordenProductos,
    };
    router.push(buildDetalleUrl(ventaId, ctx));
  };

  // Los filtros de la LISTA: en el celular, los del reporte con el chip como
  // forma de pago; en la computadora, los del reporte tal cual.
  const filtrosDeLaLista = (base, chip) => (celular && base ? { ...base, formaPago: chip || "" } : base);

  // Tocar un chip filtra solo la lista, desde la página 1, por el servidor.
  const elegirFormaLista = (clave) => {
    setFormaLista(clave);
    setVisitada(null);
    olvidarVisitada();
    cargarListado(1, filtrosDeLaLista(filtrosVigentes, clave));
  };

  // `n` es el número de la carga a la que pertenece este pedido: el del reporte
  // cuando lo llama `cargarReporte`, uno nuevo cuando lo llama la paginación.
  // `enSegundoPlano`: la recarga tras una corrección o anulación, que deja la
  // lista que había hasta que llega la nueva (sin el indicador de carga).
  const cargarListado = async (page, filtrosOverride, n = ++pedidoRef.current, { enSegundoPlano = false } = {}) => {
    const filtros = filtrosOverride || filtrosVigentes;
    if (!filtros) return;

    if (!enSegundoPlano) setLoadingListado(true);
    try {
      const params = new URLSearchParams({
        fechaDesde: filtros.fechaDesde,
        fechaHasta: filtros.fechaHasta,
        page: String(page),
        limit: String(LIMIT_VENTAS),
      });
      if (filtros.localId) params.set("localId", String(filtros.localId));
      if (filtros.formaPago) params.set("formaPago", filtros.formaPago);

      const res = await fetch(`/api/reportes-ventas/listado?${params}`, {
        credentials: "include",
      });
      const data = await res.json();
      if (n !== pedidoRef.current) return; // llegó tarde: ya se pidió otra cosa
      if (data.ok) {
        setListado(data.ventas || []);
        setPaginacion(data.paginacion || null);
        setPageVentas(page);
        if (!filtros.formaPago) setTotalDeTodas(data.paginacion?.total ?? null);
      }
    } catch (error) {
      console.error("Error listado ventas:", error);
    } finally {
      if (n === pedidoRef.current) setLoadingListado(false);
    }
  };

  // Carga el reporte con el período y la forma de pago de la pantalla, y la
  // página `pg` del listado (la de la URL al volver del detalle, si no la 1).
  // `chip` es la forma de pago de la lista en el celular.
  //
  // `enSegundoPlano` es la recarga al volver de una venta que se corrigió o se
  // anuló: no vacía la pantalla, no muestra el indicador de carga y no toca la
  // página ni los filtros vigentes (son los mismos; un objeto nuevo haría que
  // la vista por cliente se recargue con su indicador). Lo nuevo reemplaza a
  // lo viejo a medida que llega, y la posición queda donde estaba.
  const cargarReporte = async (pg = 1, chip = null, { enSegundoPlano = false } = {}) => {
    const n = ++pedidoRef.current;
    const fd = fechaDesde;
    const fh = fechaHasta;
    const fp = formaDelReporte;
    const lid = localId;

    setErrorMsg("");
    if (!enSegundoPlano) {
      setLoading(true);
      setReporte(null);
      setListado(null);
      setPaginacion(null);
      setPageVentas(pg);
    }

    // Snapshot de filtros para que la paginación use estos valores aunque el
    // usuario cambie los inputs después.
    const filtros = { fechaDesde: fd, fechaHasta: fh, formaPago: fp, localId: lid };
    if (!enSegundoPlano) setFiltrosVigentes(filtros);

    try {
      const params = new URLSearchParams({
        fechaDesde: filtros.fechaDesde,
        fechaHasta: filtros.fechaHasta,
      });
      if (filtros.localId) params.set("localId", String(filtros.localId));
      if (filtros.formaPago) params.set("formaPago", filtros.formaPago);

      const res = await fetch(`/api/reportes-ventas/general?${params}`, {
        credentials: "include",
      });

      const data = await res.json();
      if (n !== pedidoRef.current) return; // llegó tarde: ya se pidió otra cosa

      if (!data.ok) {
        setErrorMsg(data.error || "Error generando reporte");
        return;
      }

      setReporte(data);
      // Carga la PÁGINA solicitada (pg) del listado venta-por-venta, como parte
      // de esta misma carga.
      cargarListado(pg, filtrosDeLaLista(filtros, chip), n, { enSegundoPlano });
    } catch (error) {
      if (n !== pedidoRef.current) return;
      console.error("Error:", error);
      setErrorMsg("Error de conexion al generar reporte");
    } finally {
      if (n === pedidoRef.current) setLoading(false);
    }
  };

  if (!perfil || loadingCtx) return null;
  // Con memoria, los datos están desde el primer dibujo: hasta saber el ancho
  // no se dibuja nada, para no mostrar un cuadro de computadora en el celular.
  if (memoria && desdeMd === null) return null;
  if (needsContexto) { router.push("/inicio"); return null; }

  const permisosR = perfil?.permisos || [];
  const esAdminR = Array.isArray(permisosR) && permisosR.includes("*");
  if (!esAdminR && !permisosR.includes("reportes.ver")) return <SinPermisos />;

  const r = reporte?.resumen;
  // "Por cliente" se ofrece solo si en el período hay ventas a clientes con
  // nombre (lo dice el reporte). Si no, la lista es por venta aunque la URL
  // diga otra cosa; el efecto de arriba deja también el estado en "venta".
  const conClientes = reporte?.hayClientes === true;
  const verPorCliente = vista === "cliente" && conClientes;

  return (
    // Mismo patrón de contenedor que POS Ventas: ancho completo del área útil y
    // padding p-2 / lg:p-3. Antes tenía `max-w-7xl mx-auto`, que recortaba la
    // página a 1120 px (80rem con raíz de 14px) y la centraba, mientras el POS
    // usaba todo el ancho disponible.
    <div className="w-full min-h-full p-2 lg:p-3 space-y-3">
      {/* Filtros en una franja compacta (una sola fila en desktop). Sin título
          propio desde el 2026-12-02: el shell ya dice "Ventas" arriba. */}
      <SunmiCard className="p-3 overflow-visible backdrop-blur-0">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2 sm:gap-3 items-end">
          {/* El período ocupa el lugar que tenían Desde y Hasta. */}
          <div className="col-span-2">
            <SelectorDePeriodo {...selector} tamano={desdeMd ? "compacto" : "normal"} />
          </div>

          {/* En el celular no va: lo reemplazan los chips de la lista. */}
          {!celular && (
          <div className="col-span-2 lg:col-span-1 relative">
            <label className="text-[11px] sunmi-text-muted mb-1 block">Forma de pago</label>
            <SunmiSelectAdv
              value={formaPago}
              onChange={(val) => setFormaPago(val)}
              className="[&_.sunmi-select-trigger]:!border-[var(--pos-link)]"
            >
              <option value="">Todas</option>
              <option value="efectivo">Efectivo</option>
              <option value="mercadopago">MercadoPago</option>
              <option value="debito">Debito</option>
              <option value="credito">Credito</option>
            </SunmiSelectAdv>
          </div>
          )}
        </div>

        {errorMsg && (
          <div className="mt-2 text-xs sunmi-text-danger text-center sunmi-state-danger rounded px-2 py-1.5">
            {errorMsg}
          </div>
        )}
      </SunmiCard>

      {/* Loader */}
      {loading && (
        <div className="text-center py-8">
          <SunmiLoader />
        </div>
      )}

      {/* Reporte, en el celular: el rediseño de Figma (2026-12-02). */}
      {reporte && !loading && celular && (
        <>
          <ResumenCelular resumen={r} subtitulo={periodo.titulo} />

          {reporte.desglosePago && reporte.desglosePago.length > 0 && (
            <DesgloseCelular desglose={reporte.desglosePago} totalBruto={r.totalBruto} />
          )}

          <section className="space-y-2" data-seccion="ventas">
            <div className="flex items-center justify-between gap-2">
              <SunmiTituloSeccion
                title="Ventas del período"
                subtitle={paginacion ? `${paginacion.total} venta${paginacion.total === 1 ? "" : "s"}` : null}
              />
              {conClientes && (
                <SunmiSelectorDeOpciones
                  opciones={VISTAS}
                  valor={vista}
                  onCambiar={setVista}
                  etiqueta="Ver las ventas"
                  tamano="compacto"
                />
              )}
            </div>

            {verPorCliente && (
              <SunmiCard>
                <ReporteVentasPorCliente
                  filtros={filtrosVigentes}
                  onVerTicket={(id) => irADetalle(id, "cliente")}
                  memoria={porClienteInicialRef.current}
                  refrescar={ventaModificada != null}
                  onDatos={alCargarPorCliente}
                />
              </SunmiCard>
            )}

            {!verPorCliente && (
              <>
                {/* Los chips filtran SOLO la lista: el resumen y el desglose de
                    arriba son siempre de todas las formas de pago. */}
                <SunmiChipsFiltro
                  opciones={(reporte.desglosePago || []).map((item) => ({
                    clave: item.formaPago,
                    texto: `${nombreDeForma(item.formaPago)} · ${item.cantidad}`,
                  }))}
                  valor={formaLista}
                  onCambiar={elegirFormaLista}
                  textoTodas={`Todas · ${totalDeTodas ?? r.cantidadVentas}`}
                />

                {loadingListado && (
                  <div className="text-center py-8"><SunmiLoader /></div>
                )}

                {!loadingListado && listado && listado.length === 0 && (
                  <SunmiVacio titulo={formaLista ? "No hay ventas con esa forma de pago en el período" : "No hay ventas en el período seleccionado"} />
                )}

                {!loadingListado && listado && listado.length > 0 && (
                  <div className="space-y-2">
                    {listado.map((v) => (
                      <TarjetaVentaCelular key={v.id} venta={v} onVer={irADetalle} visitada={visitada != null && String(v.id) === String(visitada)} />
                    ))}
                  </div>
                )}

                {paginacion && paginacion.totalPaginas > 1 && (
                  <SunmiPaginador
                    page={pageVentas}
                    pageSize={LIMIT_VENTAS}
                    totalPages={paginacion.totalPaginas}
                    totalItems={paginacion.total}
                    onPrev={() => cargarListado(pageVentas - 1, filtrosDeLaLista(filtrosVigentes, formaLista))}
                    onNext={() => cargarListado(pageVentas + 1, filtrosDeLaLista(filtrosVigentes, formaLista))}
                    onGoToPage={(n) => cargarListado(n, filtrosDeLaLista(filtrosVigentes, formaLista))}
                  />
                )}
              </>
            )}
          </section>

          {reporte.topProductos && reporte.topProductos.length > 0 && (
            <ProductosCelular
              listas={reporte.productosPorOrden || { [ORDEN_PRODUCTOS.VENDIDOS]: reporte.topProductos }}
              orden={ordenProductos}
              onCambiarOrden={setOrdenProductos}
            />
          )}
        </>
      )}

      {/* Reporte, en la computadora: el de siempre. */}
      {reporte && !loading && !celular && (
        <>
          {/* 2 · Resumen financiero — grilla de cards */}
          <section className="space-y-2">
            <SunmiTituloSeccion title="Resumen financiero" />
            <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2 sm:gap-3">
              <SunmiTarjetaMetrica icon={ShoppingCart} tone="link" label="Ventas" value={r.cantidadVentas} />
              <SunmiTarjetaMetrica icon={Banknote} tone="accent" label="Total bruto" value={money(r.totalBruto)} />
              <SunmiTarjetaMetrica icon={Scissors} tone="warning" label="Comisiones" value={`- ${money(r.totalComisiones)}`} />
              <SunmiTarjetaMetrica icon={Wallet} tone="success" label="Neto recibido" value={money(r.totalNeto)} />
              <SunmiTarjetaMetrica
                icon={TrendingUp}
                tone="success"
                highlight
                label="Ganancia neta"
                value={money(r.gananciaNeta)}
                className="col-span-2 md:col-span-1"
              />
            </div>
          </section>

          {/* 3 · Desglose por forma de pago — bloque secundario */}
          {reporte.desglosePago && reporte.desglosePago.length > 0 && (
            <section className="space-y-2">
              <SunmiTituloSeccion title="Desglose por forma de pago" />
              <SunmiCard>
                <div className="overflow-x-auto">
                  <SunmiTable
                    headers={[
                      "Forma de pago",
                      { label: "Ventas", className: "text-center" },
                      { label: "Total bruto", className: "text-right" },
                      { label: "Comisión", className: "text-right" },
                      { label: "Neto recibido", className: "text-right" },
                    ]}
                  >
                    {reporte.desglosePago.map((item) => (
                      <tr key={item.formaPago} className="sunmi-row-hover transition-colors border-t sunmi-divider">
                        <td className="px-3 py-2.5 font-medium capitalize">{item.formaPago}</td>
                        <td className="px-3 py-2.5 text-center tabular-nums">{item.cantidad}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums">{money(item.total)}</td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums sunmi-text-warning">
                          {item.comision > 0 ? `- ${money(item.comision)}` : "—"}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono tabular-nums sunmi-text-success font-semibold">
                          {money(item.neto)}
                        </td>
                      </tr>
                    ))}
                  </SunmiTable>
                </div>
              </SunmiCard>
            </section>
          )}

          {/* 4 · Ventas del período — sección protagonista */}
          <section className="space-y-2">
            <div className="flex items-end justify-between gap-3 flex-wrap">
              <SunmiTituloSeccion
                title="Ventas del período"
                subtitle={paginacion ? `${paginacion.total} venta${paginacion.total === 1 ? "" : "s"}` : null}
              />
              {/* Tabs segmentadas con estado activo claro. Solo si hay clientes. */}
              {conClientes && (
              <div className="inline-flex p-0.5 rounded-lg sunmi-surface-soft sunmi-border shrink-0">
                <button
                  type="button"
                  onClick={() => setVista("venta")}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${vista === "venta" ? "sunmi-pill-link shadow-sm" : "sunmi-text-muted hover:sunmi-text-strong"}`}
                >
                  Por venta
                </button>
                <button
                  type="button"
                  onClick={() => setVista("cliente")}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${vista === "cliente" ? "sunmi-pill-link shadow-sm" : "sunmi-text-muted hover:sunmi-text-strong"}`}
                >
                  Por cliente
                </button>
              </div>
              )}
            </div>

            <SunmiCard>
              {verPorCliente && (
                <ReporteVentasPorCliente
                  filtros={filtrosVigentes}
                  onVerTicket={(id) => irADetalle(id, "cliente")}
                  memoria={porClienteInicialRef.current}
                  refrescar={ventaModificada != null}
                  onDatos={alCargarPorCliente}
                />
              )}

              {!verPorCliente && (<>
                {loadingListado && (
                  <div className="text-center py-8"><SunmiLoader /></div>
                )}

                {!loadingListado && listado && listado.length === 0 && (
                  <div className="text-center py-10 sunmi-text-muted text-sm">
                    No hay ventas en el período seleccionado
                  </div>
                )}

                {!loadingListado && listado && listado.length > 0 && (
                  <>
                    {/* La tarjeta de venta del celular que vivía acá, escondida
                        con `md:hidden`, se fue el 2026-12-02: el celular ya no
                        pasa por esta rama (ver `TarjetaVentaCelular`). */}

                    {/* Desktop: tabla */}
                    <div className="hidden md:block overflow-x-auto">
                      <SunmiTable
                        headers={[
                          "Fecha / hora",
                          "Cliente",
                          "Local",
                          { label: "Ítems", className: "text-center" },
                          "Forma de pago",
                          "Estado",
                          { label: "Total", className: "text-right" },
                          { label: "", className: "text-right" },
                        ]}
                      >
                        {listado.map((v) => {
                          const esFiado = v.estado === "fiado";
                          // La venta que se abrió, con el tono de selección del kit.
                          const esVisitada = visitada != null && String(v.id) === String(visitada);
                          return (
                            <tr
                              key={v.id}
                              className={`align-middle sunmi-row-hover transition-colors border-t sunmi-divider${esVisitada ? " sunmi-fila-seleccionada" : ""}`}
                              data-visitada={esVisitada ? "" : undefined}
                            >
                              <td className="px-2.5 py-3 font-mono text-[11px] whitespace-nowrap sunmi-text-muted">
                                {formatFechaHoraAR(v.fecha)}
                              </td>
                              {/* Cliente protagonista + ticket secundario debajo */}
                              <td className="px-2.5 py-3 max-w-[200px]">
                                <div className="font-semibold sunmi-text-strong truncate text-[13px]">
                                  {v.cliente?.nombre || "Consumidor final"}
                                </div>
                                <div className="font-mono text-[11px] sunmi-text-muted">
                                  Ticket #{v.numero ?? v.id}
                                </div>
                              </td>
                              {/* Local + cajero (subtítulo muted) */}
                              <td className="px-2.5 py-3 max-w-[150px]">
                                <div className="truncate sunmi-text-strong">{v.local?.nombre || "—"}</div>
                                <div className="text-[11px] sunmi-text-muted truncate">{v.vendedor?.nombre || "—"}</div>
                              </td>
                              <td className="px-2.5 py-3 text-center tabular-nums">{v.items}</td>
                              <td className="px-2.5 py-3 capitalize">{v.formaPago}</td>
                              <td className="px-2.5 py-3">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <EstadoBadge fiado={esFiado} />
                                  {v.anulada && <AnuladaBadge />}
                              {v.corregida && <CorregidaBadge version={v.version} />}
                                </div>
                              </td>
                              <td className="px-2.5 py-3 text-right font-mono font-bold text-[14px] sunmi-text-strong whitespace-nowrap tabular-nums">
                                {money(v.total)}
                              </td>
                              <td className="px-2.5 py-3 text-right">
                                <SunmiButton color="amber" size="sm" onClick={() => irADetalle(v.id)} className="whitespace-nowrap">
                                  Ver venta
                                </SunmiButton>
                              </td>
                            </tr>
                          );
                        })}
                      </SunmiTable>
                    </div>

                    {paginacion && paginacion.totalPaginas > 1 && (
                      <div className="flex items-center justify-between gap-2 flex-wrap mt-3 pt-3 border-t sunmi-divider text-xs sunmi-text-muted">
                        <div>
                          Página {paginacion.page} de {paginacion.totalPaginas} · {paginacion.total} venta{paginacion.total === 1 ? "" : "s"}
                        </div>
                        <div className="flex gap-2">
                          <SunmiButton onClick={() => cargarListado(pageVentas - 1)} disabled={pageVentas <= 1 || loadingListado}>
                            Anterior
                          </SunmiButton>
                          <SunmiButton
                            onClick={() => cargarListado(pageVentas + 1)}
                            disabled={pageVentas >= paginacion.totalPaginas || loadingListado}
                          >
                            Siguiente
                          </SunmiButton>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </>)}
            </SunmiCard>
          </section>

          {/* Top productos */}
          {reporte.topProductos && reporte.topProductos.length > 0 && (
            <section className="space-y-2">
              <SunmiTituloSeccion title="Productos más vendidos" />
              <SunmiCard>
                <div className="overflow-x-auto">
                  <SunmiTable
                    headers={[
                      "Producto",
                      { label: "Cant", className: "text-center" },
                      { label: "Total venta", className: "text-right" },
                      { label: "Costo", className: "text-right" },
                      { label: "Ganancia", className: "text-right" },
                      { label: "Margen %", className: "text-right" },
                    ]}
                  >
                    {reporte.topProductos.map((item, idx) => {
                      // El margen real lo calcula el servidor (ganancia sobre lo
                      // cobrado, con descuento, recargo y comisión): el mismo
                      // número que el celular. Ver rentabilidadProductos.js.
                      const margen = item.margen != null ? item.margen.toFixed(1) : "0.0";
                      return (
                        <tr key={idx} className="sunmi-row-hover transition-colors border-t sunmi-divider">
                          <td className="px-3 py-2.5 font-medium truncate max-w-[220px]">{item.nombre}</td>
                          <td className="px-3 py-2.5 text-center tabular-nums">{formatCantidad(item.cantidad)}</td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">{money(item.totalVenta)}</td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums sunmi-text-muted">{money(item.totalCosto)}</td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums sunmi-text-success">{money(item.ganancia)}</td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            <span className={margen > 30 ? "sunmi-text-success" : margen > 15 ? "sunmi-text-accent" : "sunmi-text-danger"}>
                              {margen}%
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </SunmiTable>
                </div>
              </SunmiCard>
            </section>
          )}
        </>
      )}
    </div>
  );
}

// ── Subcomponentes de presentación (solo UI) ─────────────────────────────────

// El título de sección y la tarjeta de métrica del resumen son, desde el
// 2026-12-02, `SunmiTituloSeccion` y `SunmiTarjetaMetrica` del kit: se sacaron
// de acá tal cual.

// Badge de estado de la venta (Cobrado / Pendiente).
function EstadoBadge({ fiado }) {
  return (
    <span
      className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap ${fiado ? "sunmi-state-warning sunmi-text-accent" : "sunmi-state-success sunmi-text-success"}`}
    >
      {fiado ? "Pendiente" : "Cobrado"}
    </span>
  );
}

// Badge de venta corregida (limpio, sin duplicar).
function CorregidaBadge({ version }) {
  return (
    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium sunmi-state-warning sunmi-text-accent whitespace-nowrap">
      ✎ Corregida{version ? ` · v${version}` : ""}
    </span>
  );
}

// Badge de venta ANULADA. Misma forma que el de corregida, en tono de peligro:
// una anulada sigue apareciendo en el listado —si desapareciera, quien la anuló
// por error no tendría dónde encontrarla— pero no suma en ningún total.
function AnuladaBadge() {
  return (
    <span className="px-2 py-0.5 rounded-full text-xs2 font-semibold sunmi-state-danger sunmi-text-danger whitespace-nowrap">
      ⛔ Anulada
    </span>
  );
}

