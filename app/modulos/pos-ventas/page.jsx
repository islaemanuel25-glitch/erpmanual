"use client";

import { useEffect, useState, useCallback, useReducer, useRef, useMemo } from "react";
import { useRouter } from "next/navigation";
import { fechaHoraAR, horaAR } from "@/lib/fechas/formatearFechaHora";
import { useUser } from "@/app/context/UserContext";
import SinPermisos from "@/components/auth/SinPermisos";

import SunmiButton from "@/components/sunmi/SunmiButton";
import useContextoActivo from "@/hooks/useContextoActivo";
import { useOperadorContext } from "@/app/context/OperadorContext";
import { showError, showSuccess } from "@/components/sunmi/SunmiToast";
import { posVentaReducer, initialState, ActionTypes } from "./reducer/posVentaReducer";
import {
  encolar,
  quitarDeCola,
  conCandadoDeCola,
  ERROR_VENTA_OFFLINE_NO_GUARDADA,
  MENSAJE_SIN_CONTEXTO_OFFLINE,
  MENSAJE_SIN_CAJA_OFFLINE,
} from "./helpers/offlineQueue";
import useSincronizacionOffline from "./helpers/useSincronizacionOffline";
import { mensajeDeSincronizacion, ESTADO_LOCAL, RESULTADO_SINCRONIZACION } from "@/lib/pos-ventas/sincronizacionOffline";
import {
  carritoCobrable,
  claveBorrador,
  cargarCarritoDeIdentidad,
  guardarCarritoDeCaja,
  ERROR_CARRITO_DE_OTRA_CAJA,
} from "@/lib/pos-ventas/carritoPorCaja";
import {
  intentoParaCobro,
  huellaDeCobro,
  huellaDeCarrito,
  idParaGuardarOffline,
  guardarIntento,
  intentoDeEstaPestana,
  anotarConfirmado,
  idDePestana,
  ERROR_CONEXION_AL_COBRAR,
} from "@/lib/pos-ventas/intentoCobro";

import BuscadorProductos from "@/components/pos-ventas/BuscadorProductos";
import CarritoVenta from "@/components/pos-ventas/CarritoVenta";
import FormaPago from "@/components/pos-ventas/FormaPago";
import ModalPagoEfectivo from "@/components/pos-ventas/ModalPagoEfectivo";
import ModalImporteServicio from "@/components/pos-ventas/ModalImporteServicio";
import { sumarTotalServicios, componerCobroSimple, esTenderDeEfectivo } from "@/lib/pos-ventas/servicios";
import { aCentavos } from "@/lib/pos-ventas/pagos";
import { totalesPorMedio, totalesPorOpcionDeCobro, hayOfertaSoloEfectivoEnCarrito } from "@/lib/ofertas/previewPos";
import { normalizarRecargos } from "@/lib/recargos-pago/recargoPago";
import { itemsCrearPayload } from "@/lib/pos-ventas/payloadVenta";
import { sumarSubtotales } from "@/lib/pos-ventas/lineaPorImporte";
import ModalTicket from "@/components/pos-ventas/ModalTicket";
import ModalTicketOffline from "@/components/pos-ventas/ModalTicketOffline";
import ModalDescuento from "@/components/pos-ventas/ModalDescuento";
import ModalCanjePuntos from "@/components/pos-ventas/ModalCanjePuntos";
import ClientePickerFullscreen from "@/components/pos-ventas/ClientePickerFullscreen";
import ModalCajaMovimiento from "@/components/pos-ventas/ModalCajaMovimiento";
import ModalPagar from "@/components/pos-ventas/ModalPagar";
import AvisoArqueo from "@/components/pos-ventas/AvisoArqueo";
import useArqueoEstado from "@/hooks/useArqueoEstado";
import useEsEscritorio, { nombreVentanaRetiro, nombreVentanaCierre } from "@/hooks/useEsEscritorio";
import {
  escucharCorteIniciado,
  leerSenalVigente,
  limpiarSenal,
} from "@/lib/caja/senalCierre";
import ModalPesoKg from "@/components/pos-ventas/ModalPesoKg";
import ModalConfirmacion from "@/components/pos-ventas/ModalConfirmacion";
import ModalPendientesOffline from "@/components/pos-ventas/ModalPendientesOffline";
import StatsDelDia from "@/components/pos-ventas/StatsDelDia";
import HistorialDia from "@/components/pos-ventas/HistorialDia";
import AvisoVentaInterna from "@/components/pos-ventas/AvisoVentaInterna";
import HojaVentasEnEspera, { ChipVentasEnEspera, useChipVentasEnEsperaEnElTitulo } from "@/components/pos-ventas/HojaVentasEnEspera";
import { useVentasEnEspera } from "@/components/pos-ventas/useVentasEnEspera";
import {
  PREGUNTA_REEMPLAZAR_CARRITO,
  PREGUNTA_DESCARTAR_VENTA_EN_ESPERA,
  carritoDeLaVentaEnEspera,
  hayQuePreguntarAntesDeRetomar,
} from "@/lib/pos-ventas/ventaEnEspera";
import { ClipboardList, Printer, Undo2 } from "lucide-react";
import TurnoOperativoDeCaja from "@/components/caja/TurnoOperativoDeCaja";
import { useBajadaDePagina } from "@/app/context/AccionDePaginaContext";
import { descuentoPorPuntos } from "@/lib/pos-ventas/puntos";
import { esLaMismaLinea, topeDeLineaDelCarrito } from "@/lib/pos-ventas/lineaSuelta";
import { textoDeStockEnTresNiveles } from "@/lib/stock/presentacion";

const MENSAJE_CANTIDAD_NO_DISPONIBLE =
  "No se pudo completar la venta con la cantidad solicitada. Actualizá el carrito e intentá nuevamente.";

/**
 * EL TEXTO DEL RECHAZO, SEGÚN LO QUE ESTE LOCAL DEJA VER.
 *
 * Con el stock OCULTO, un rechazo por cantidad se traduce a un mensaje que no
 * revela existencias: decir "quedan 3" por el error sería contarlo por la puerta
 * de atrás, y entonces ocultarlo en el buscador no serviría de nada.
 *
 * Con el stock VISIBLE, gana la explicación del backend, que es más útil: dice
 * qué producto y cuánto hay.
 *
 * En los DOS casos la venta se rechaza igual. Esto elige palabras, no permisos.
 */
function mensajeErrorVenta(data, fallback, mostrarStock = false) {
  if (!mostrarStock && (data?.limitante || data?.error?.includes("Stock insuficiente"))) {
    return MENSAJE_CANTIDAD_NO_DISPONIBLE;
  }
  return data?.error || fallback;
}

export default function PosVentasPage() {
  const router = useRouter();
  const { perfil: perfilCtx, cargando: cargandoCtx } = useUser();

  // Contexto global (local activo)
  const { loading: cargandoContexto, contexto, needsContexto } = useContextoActivo();

  // Operador activo + su voucher firmado (adjuntados a las ventas encoladas
  // offline: el server no escribe una a nombre de otro operador) y requerirOperador
  // (levanta el modal de PIN encima de la venta ante un 428, sin navegar).
  // `logout` se usa al cortar el turno: el mostrador vuelve al ingreso de
  // operario para que el relevo entre con su PIN. No cambia la autoría de nada
  // ya registrado — eso vive en el servidor.
  const {
    operador: operadorActivo,
    voucher: operadorVoucherActivo,
    loading: cargandoOperador,
    requerirOperador,
    logout: logoutOperador,
  } = useOperadorContext();

  // LA CAJA SIGUE AL OPERADOR. El turno se pide por el operador del PIN, y el
  // carrito en pantalla es el de UNA identidad de caja (`cajaCarrito`): un
  // cambio de PIN no recarga la pantalla, y sin esto B cobraría en SU caja el
  // carrito de A. Es estado y no un ref a propósito: cambia en el MISMO render
  // que el carrito que se carga, así la persistencia nunca guarda el carrito de
  // una caja con la clave de otra. Ver lib/pos-ventas/carritoPorCaja.js.
  const operadorActivoId = operadorActivo?.operadorId ?? null;
  const [cajaCarrito, setCajaCarrito] = useState(null);

  // Estado del POS con reducer
  const [state, dispatch] = useReducer(posVentaReducer, initialState);

  // El cobro online en curso: su `clientTxnId` y la huella de lo que se cobra.
  // Se conserva entre reintentos del MISMO cobro y se libera cuando el servidor
  // confirma la venta o el carrito queda vacío. Ver lib/pos-ventas/intentoCobro.js.
  const intentoCobroRef = useRef(null);
  useEffect(() => {
    if (state.carrito.length === 0) intentoCobroRef.current = null;
  }, [state.carrito.length]);

  // UN COBRO A LA VEZ, DECIDIDO EN EL MISMO INSTANTE (2026-12-14). `cobrando`
  // es estado de React: entre el primer toque y el re-render que deshabilita el
  // botón, un segundo toque —doble clic, Enter repetido, el modal de efectivo
  // confirmado dos veces— volvía a entrar a `ejecutarCobro`. El ref se lee y se
  // escribe sin esperar a nadie.
  const cobroEnCursoRef = useRef(false);

  // El intento de cobro de este carrito en ESTA caja: el guardado al lado de su
  // borrador (recarga, otra pestaña con el cobro en curso), el de un cobro que
  // otra pestaña ya confirmó, o el de memoria (lib/pos-ventas/intentoCobro.js).
  const intentoDeLaCaja = (huellaCarrito) => {
    if (typeof window === "undefined" || !cajaCarrito?.clave) return intentoCobroRef.current;
    return intentoDeEstaPestana({
      storage: localStorage,
      claveCaja: cajaCarrito.clave,
      pestana: idDePestana(sessionStorage),
      memoria: intentoCobroRef.current,
      huellaCarrito,
    });
  };
  // El cobro terminó (confirmado o en la cola): queda anotado para que otra
  // pestaña con el mismo carrito no lo vuelva a cobrar con otro id.
  const cobroConfirmado = (clientTxnId, huellaCarrito) => {
    intentoCobroRef.current = null;
    if (typeof window === "undefined" || !cajaCarrito?.clave) return;
    anotarConfirmado(localStorage, cajaCarrito.clave, { clientTxnId, huellaCarrito }, idDePestana(sessionStorage));
  };

  // Estados que NO van al reducer (UI, loading, datos externos)
  const [me, setMe] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [mostrarPickerCliente, setMostrarPickerCliente] = useState(false);
  const [turnoActual, setTurnoActual] = useState(undefined); // undefined=cargando, null=sin turno, object=turno
  const [turnoVencido, setTurnoVencido] = useState(false);
  const [mensajeTurnoVencido, setMensajeTurnoVencido] = useState("");
  // Espejo del turno para el listener del corte. Sin la ref, el listener tendría
  // que resuscribirse en cada cambio de turno y podría perder un aviso que llega
  // justo entre la baja y el alta.
  const turnoActualRef = useRef(null);
  turnoActualRef.current = turnoActual;

  // EL TURNO OPERATIVO DE LA CAJA, debajo de "POS Ventas" y no en la barra de
  // acciones de la caja, que en el teléfono ya no tiene lugar. Tocarlo corrige
  // la clasificación de la caja; la caja sigue siendo la misma.
  useBajadaDePagina(
    () =>
      turnoActual ? (
        <TurnoOperativoDeCaja
          caja={turnoActual}
          onRequiereOperador={requerirOperador}
          onCorregido={(c) =>
            setTurnoActual((t) =>
              t && t.id === c.id
                ? { ...t, turnoOperativoId: c.turnoOperativo?.id ?? null, turnoOperativo: c.turnoOperativo, fechaOperativa: c.fechaOperativa }
                : t
            )
          }
        />
      ) : null,
    [turnoActual, requerirOperador]
  );
  const [mostrarCajaMovimiento, setMostrarCajaMovimiento] = useState(false);
  const [mostrarPagar, setMostrarPagar] = useState(false);
  const [productoKgPendiente, setProductoKgPendiente] = useState(null);
  // Servicio de importe variable pendiente de ingresar importe en el modal.
  const [servicioPendiente, setServicioPendiente] = useState(null);
  const [mostrarHistorial, setMostrarHistorial] = useState(false);
  const [comisiones, setComisiones] = useState(null);
  // Recargo comercial por medio de pago, del local activo. Arranca en el mapa
  // NEUTRO —todos en cero— y no en null: un carrito que se dibuja antes de que
  // llegue la respuesta muestra el precio SIN recargo, que es de menos y nunca
  // de más. Lo contrario le haría pedir plata de más al cliente durante un
  // instante. Y la ausencia de configuración significa cero de verdad, así que
  // el estado inicial y "el local no configuró nada" son el mismo valor.
  const [recargosPorMedio, setRecargosPorMedio] = useState(() => normalizarRecargos([]));
  // Los medios de cobro configurados del local. Arranca en `null` —no en una
  // lista vacía— porque `null` significa "todavía no llegó" y hace que el panel
  // use los defaults, que son los cuatro botones de siempre. Una lista vacía
  // significaría "este local no cobra con nada" y dejaría el POS sin botones
  // durante el instante que tarda la respuesta.
  const [mediosCobro, setMediosCobro] = useState(null);
  const [creditoInfo, setCreditoInfo] = useState(null); // { limiteCredito, saldoActual }
  const [ultimoBreakdown, setUltimoBreakdown] = useState(null);
  // Venta rechazada porque el total de la pantalla ya no era el que corresponde.
  // No es un error de red ni del cajero: es el aviso de que hay que mirar el
  // importe nuevo antes de volver a cobrar.
  const [refrescoDeTotal, setRefrescoDeTotal] = useState(null);
  const [datosPagoEfectivo, setDatosPagoEfectivo] = useState(null); // { pagaCon, vuelto }
  const [puntosActivo, setPuntosActivo] = useState(false);
  const [puntosConfig, setPuntosConfig] = useState(null);
  const [posVentasConfig, setPosVentasConfig] = useState({
    exigirClienteVentasDeposito: false,
    exigirClienteVentasLocal: false,
    // Oculto hasta que el servidor diga lo contrario. Arrancar en `true` haría
    // parpadear el stock en el instante previo a la respuesta, que es justo lo
    // que un local que lo apagó no quiere ver.
    mostrarStockPos: false,
  });

  // ── UNA SOLA DECISIÓN PARA TODA LA PANTALLA ─────────────────────────────
  //
  // Móvil, escritorio, buscador, avisos y el texto del rechazo salen de esta
  // misma variable. Si cada superficie leyera el estado por su cuenta, alcanzaría
  // con que una se olvidara para que el stock se filtrara por ahí.
  const mostrarStockPos = posVentasConfig.mostrarStockPos === true;
  
  // Estado offline
  const [offlineMode, setOfflineMode] = useState(false);
  const [ultimoTicketOffline, setUltimoTicketOffline] = useState(null);
  const [mostrarPendientesOffline, setMostrarPendientesOffline] = useState(false);
  const prevOfflineModeRef = useRef(false);
  // Un guardado offline en curso: el segundo toque no encola la misma venta dos veces.
  const guardandoOfflineRef = useRef(false);

  // Historial rápido
  const [historialRapido, setHistorialRapido] = useState([]);
  const [mostrarHistorialRapido, setMostrarHistorialRapido] = useState(false);
  const [busquedaMonto, setBusquedaMonto] = useState("");

  // Undo carrito (CTRL+Z)
  const [previousCarrito, setPreviousCarrito] = useState(null);

  // Ventas en espera de esta ubicación (hoy las crea solo el chat). El chip
  // "En espera · N" aparece solo si hay alguna. La lista la trae
  // `useVentasEnEspera`, más abajo, cuando ya se sabe el local.
  const [mostrarEnEspera, setMostrarEnEspera] = useState(false);
  const [trabajandoEnEspera, setTrabajandoEnEspera] = useState(false);

  // Desestructurar estado del reducer
  const {
    carrito,
    formaPago,
    clienteSeleccionado,
    descuento,
    descuentoInfo,
    puntosCanje,
    descuentoPorPuntos,
    saldoPuntos,
    modalDescuento,
    modalCanjePuntos,
    modalEfectivo,
    modalTicket,
    modalConfirmacion,
    cobrando,
  } = state;

  // Local activo efectivo (del contexto global)
  const localActual = contexto?.localId || null;
  const localNombre = contexto?.nombre || "";

  // Estado de la alerta de arqueo de ESTA caja. Se consulta solo con turno
  // abierto y siempre acotado a turnoId + localId: la alerta de un local nunca
  // llega a otro.
  const arqueo = useArqueoEstado({
    turnoId: turnoActual?.id || null,
    localId: localActual,
    habilitado: !!turnoActual?.id && !turnoVencido,
  });

  // RETIRO DE RECAUDACIÓN: dónde se abre.
  //
  // En escritorio, en una PESTAÑA APARTE. Contar un cajón lleva minutos y el POS
  // no puede quedar inaccesible mientras tanto: acá el cajero atiende en esta
  // pestaña y cuenta en la otra, sin perder carrito ni cliente. El nombre de
  // ventana por turno hace que tocar el botón de nuevo reutilice la pestaña ya
  // abierta en vez de acumular varias contando la misma caja.
  //
  // En móvil, en la misma pestaña: no hay lugar para dos, y el borrador local
  // cubre la ida y vuelta.
  const esEscritorio = useEsEscritorio();

  /** Abre una pantalla de caja: pestaña aparte en escritorio, misma en móvil. */
  const abrirPantallaCaja = (ruta, nombreVentana) => {
    if (esEscritorio && typeof window !== "undefined") {
      const ventana = window.open(`${ruta}?pestana=nueva`, nombreVentana);
      // Si el navegador bloquea la ventana emergente, no se pierde la acción.
      if (ventana) {
        ventana.focus();
        return;
      }
    }
    router.push(ruta);
  };

  const abrirRetiro = (turnoId) =>
    abrirPantallaCaja("/modulos/pos-ventas/retiros/nuevo", nombreVentanaRetiro(turnoId));

  // CIERRE DE CAJA: misma lógica de pestañas que el retiro, y por el mismo
  // motivo —contar lleva minutos— más uno propio: acá el POS se libera de
  // verdad. Apenas el corte se confirma, esta pestaña suelta el turno y vuelve
  // al ingreso de operario para que el relevo pueda empezar.
  //
  // Y antes de abrirlo, las ventas sin conexión de ESTA caja guardadas en este
  // equipo tienen que estar sincronizadas: con conexión se intenta en el acto;
  // si queda alguna, o no hay conexión, no se abre el cierre. Lo mismo vuelve a
  // mirar la pantalla del cierre, y el servidor rechaza el corte si tiene
  // cobros registrados de esta caja sin resolver.
  const abrirCierre = async (turnoId) => {
    const control = await verificarCierre(turnoId);
    if (!control.permitido) {
      showError(control.mensaje);
      return;
    }
    abrirPantallaCaja("/modulos/pos-ventas/cierres/iniciar", nombreVentanaCierre(turnoId));
  };

  // ── El aviso de que el turno acaba de cortarse ───────────────────────────
  //
  // Llega desde la pestaña del cierre. Esta pestaña reacciona soltando el turno
  // y cerrando la sesión de operario: el mostrador queda listo para el
  // siguiente. NO se toca la autoría del cierre —eso vive en el servidor, en la
  // fila del corte— así que el login del operador B no cambia quién cerró.
  const soltarTurnoCortado = useCallback(
    (senal) => {
      // Solo si es EL turno que esta pestaña está mostrando. Un corte de otra
      // caja del mismo local no tiene por qué desloguear a nadie acá.
      if (!senal?.turnoId || senal.turnoId !== turnoActualRef.current?.id) return;
      limpiarSenal();
      setTurnoActual(null);
      setTurnoVencido(false);
      setMensajeTurnoVencido("");
      // Cierra la sesión de operario: el OperadorProvider muestra solo el PIN.
      logoutOperador?.();
    },
    [logoutOperador]
  );

  useEffect(() => {
    const dejarDeEscuchar = escucharCorteIniciado(soltarTurnoCortado);
    // Una pestaña que estuvo dormida no recibe mensajes de canal —no se
    // encolan—, así que al recuperar el foco se lee la marca escrita.
    const alVolver = () => {
      if (document.visibilityState !== "visible") return;
      const pendiente = leerSenalVigente();
      if (pendiente) soltarTurnoCortado(pendiente);
    };
    window.addEventListener("focus", alVolver);
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      dejarDeEscuchar();
      window.removeEventListener("focus", alVolver);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [soltarTurnoCortado]);


  // El grupo del local activo, de la fuente canónica (`getGrupoIdDeLocal`, vía
  // /api/contexto-activo/get). Antes se pedía a /api/locales/[id], que no lo
  // devuelve: quedaba null y ninguna venta offline se podía guardar.
  const grupoId = contexto?.grupoId ?? null;

  // ---------------------------------------------------------------------------
  // Cargar config de comisiones
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!localActual) return;
    fetch(`/api/pos-ventas/config-comisiones?localId=${localActual}`, { credentials: "include" })
      .then((res) => res.json())
      .then((data) => {
        if (data.ok) setComisiones(data.comisiones);
      })
      .catch(() => {});
  }, [localActual]);

  // ---------------------------------------------------------------------------
  // Recargo comercial por medio de pago (del local activo)
  // ---------------------------------------------------------------------------
  //
  // El cajero necesita saber cuánto se le suma a cada medio ANTES de cobrar, así
  // que la ruta acepta `pos.usar` además del permiso de configurarlos.
  //
  // Con la misma guarda de carrera que el resto de la configuración del local:
  // al cambiar de ubicación la respuesta anterior puede llegar después, y sin
  // esto el POS mostraría el recargo de otra boca. Si la lectura falla se queda
  // en el mapa neutro: cobrar de menos es un problema; cobrarle de más a un
  // cliente por un recargo que su local no configuró es otro.
  useEffect(() => {
    if (!localActual) return;
    let vigente = true;
    fetch(`/api/recargos-pago?localId=${localActual}`, { credentials: "include" })
      .then((res) => res.json())
      .then((data) => {
        if (!vigente) return;
        if (data.ok && Number(data.localId) === Number(localActual)) {
          setRecargosPorMedio(normalizarRecargos(
            Object.entries(data.recargos || {}).map(([medio, porcentaje]) => ({ medio, porcentaje }))
          ));
        }
      })
      .catch(() => {});
    return () => { vigente = false; };
  }, [localActual]);

  // ---------------------------------------------------------------------------
  // Medios de cobro configurados del local
  // ---------------------------------------------------------------------------
  //
  // Con la misma guarda de carrera que el resto de la configuración: al cambiar
  // de ubicación la respuesta anterior puede llegar después, y sin esto el POS
  // mostraría los botones de otra boca. Si la lectura falla se queda en `null` y
  // el panel usa los defaults — que un local no pueda leer su configuración no
  // puede dejarlo sin poder cobrar.
  useEffect(() => {
    if (!localActual) return;
    let vigente = true;
    fetch(`/api/medios-cobro?localId=${localActual}`, { credentials: "include" })
      .then((res) => res.json())
      .then((data) => {
        if (!vigente) return;
        if (data.ok && Number(data.localId) === Number(localActual) && Array.isArray(data.medios)) {
          setMediosCobro(data.medios);
        }
      })
      .catch(() => {});
    return () => { vigente = false; };
  }, [localActual]);

  // ---------------------------------------------------------------------------
  // Cargar config "cliente obligatorio" del POS (feedback preventivo;
  // la autoridad final es el backend en /api/pos-ventas/crear).
  // ---------------------------------------------------------------------------
  // ── LA CONFIGURACIÓN DEL LOCAL, CON GUARDA DE CARRERA ────────────────────
  //
  // Al cambiar de ubicación este efecto vuelve a salir, y la respuesta ANTERIOR
  // puede llegar después: sin `vigente`, la configuración de un local pisaría la
  // del que está activo, y el cajero vería el stock de una decisión ajena.
  //
  // Y se compara el `localId` que devuelve el servidor contra el del contexto:
  // el `vigente` cubre el desmontaje, esto cubre una respuesta que llega para
  // otro local aunque el efecto siga vivo. Son dos fallas distintas.
  useEffect(() => {
    if (!localActual) return;
    let vigente = true;
    fetch("/api/config/pos-ventas-cliente", { credentials: "include" })
      .then((res) => res.json())
      .then((data) => {
        if (!vigente || !data.ok) return;
        if (data.localId != null && String(data.localId) !== String(localActual)) return;
        setPosVentasConfig({
          exigirClienteVentasDeposito: data.exigirClienteVentasDeposito ?? false,
          exigirClienteVentasLocal: data.exigirClienteVentasLocal ?? false,
          // `=== true`: un `null` del local que nunca lo configuró queda apagado.
          mostrarStockPos: data.mostrarStockPos === true,
        });
      })
      .catch(() => {});
    return () => {
      vigente = false;
    };
  }, [localActual]);

  // ---------------------------------------------------------------------------
  // Cargar historial rapido (ultimos 20 tickets)
  // ---------------------------------------------------------------------------
  const cargarHistorialRapido = useCallback(async () => {
    if (!localActual) return;
    try {
      const res = await fetch(
        `/api/pos-ventas/historial-dia?limit=20`,
        { credentials: "include" }
      );
      const data = await res.json();
      if (data.ok) setHistorialRapido(data.items || []);
    } catch {
      // silencioso
    }
  }, [localActual]);

  useEffect(() => {
    cargarHistorialRapido();
  }, [cargarHistorialRapido]);

  // ---------------------------------------------------------------------------
  // Detector de conectividad
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let heartbeatInterval = null;
    let isMounted = true;

    const checkConnectivity = async () => {
      // Primera verificación: navigator.onLine
      if (!navigator.onLine) {
        if (isMounted) setOfflineMode(true);
        return;
      }

      // Segunda verificación: heartbeat al servidor
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2000);
        
        const res = await fetch("/api/test", {
          method: "GET",
          credentials: "include",
          signal: controller.signal,
        });
        
        clearTimeout(timeoutId);
        
        if (isMounted) {
          setOfflineMode(!res.ok);
        }
      } catch (err) {
        // Error de red o timeout
        if (isMounted) setOfflineMode(true);
      }
    };

    // Verificación inicial
    checkConnectivity();

    // Heartbeat cada 10 segundos
    heartbeatInterval = setInterval(checkConnectivity, 10000);

    // Listeners de eventos de navegador
    const handleOnline = () => {
      checkConnectivity();
    };
    const handleOffline = () => {
      if (isMounted) setOfflineMode(true);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      isMounted = false;
      if (heartbeatInterval) clearInterval(heartbeatInterval);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  // ---------------------------------------------------------------------------
  // Cola offline: un solo motor, que corre solo (ver useSincronizacionOffline)
  // ---------------------------------------------------------------------------
  const avisarSincronizacion = useCallback((resumen) => {
    const aviso = mensajeDeSincronizacion(resumen);
    if (aviso?.tono === "exito") showSuccess(aviso.texto);
    else if (aviso) showError(aviso.texto);
    if (mostrarStockPos && resumen?.conStockNegativo > 0) {
      setSuccessMsg("Advertencia: venta sin conexión sincronizada con stock negativo (carga inicial).");
    }
  }, [mostrarStockPos]);
  // El texto de un rechazo queda guardado en Pendientes: pasa por la misma
  // decisión que el cobro online, para no mostrar existencias que el local oculta.
  const textoDeRechazoOffline = useCallback(
    (data) => mensajeErrorVenta(data, "No se pudo sincronizar la venta.", mostrarStockPos),
    [mostrarStockPos]
  );
  const {
    cola: colaOffline,
    ilegibles: colasIlegibles,
    sincronizando: procesandoCola,
    sincronizar: sincronizarCola,
    refrescar: refrescarCola,
    verificarCierre,
  } = useSincronizacionOffline({
    localId: localActual,
    operadorActivoId,
    cargandoOperador,
    offlineMode,
    requerirOperador,
    alTerminar: avisarSincronizacion,
    textoDeRechazo: textoDeRechazoOffline,
  });
  // Las ventas de ESTE local guardadas en este equipo. Las de otro local se ven
  // en Pendientes pero no se cuentan acá: no se sincronizan desde este local.
  const pendientesDelLocal = colaOffline.ok
    ? colaOffline.items.filter((item) => Number(item?.localId) === Number(localActual))
    : [];
  const queueLength = pendientesDelLocal.length;
  const hayProblemaDeCola = !colaOffline.ok || colasIlegibles.length > 0;

  // ---------------------------------------------------------------------------
  // Forzar efectivo cuando se detecta offline y cerrar modales peligrosos
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (offlineMode) {
      // Forzar forma de pago a efectivo
      if (state.formaPago !== "efectivo") {
        dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "efectivo" });
      }
      
      // Cerrar modales peligrosos
      if (state.modalCanjePuntos) {
        dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalCanjePuntos" } });
      }
      
      // Limpiar puntos canjeados si había
      if (state.puntosCanje > 0) {
        dispatch({ type: ActionTypes.REMOVE_PUNTOS });
      }
    }
  }, [offlineMode]);

  // ---------------------------------------------------------------------------
  // Toasts cuando cambia el estado de conectividad
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const prevOffline = prevOfflineModeRef.current;
    
    if (prevOffline !== offlineMode) {
      if (offlineMode) {
        // Cambió de online → offline
        showError("Sin conexión: las ventas en efectivo se guardan en este equipo y se sincronizan solas al volver la red.");
      } else {
        // Cambió de offline → online. La sincronización arranca sola.
        showSuccess("Conexión restaurada.");
      }
      prevOfflineModeRef.current = offlineMode;
    }
  }, [offlineMode]);

  // ---------------------------------------------------------------------------
  // Cargar datos del usuario
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const cargar = async () => {
      try {
        const res = await fetch("/api/me", { credentials: "include" });
        if (res.status === 401) {
          router.replace("/login");
          return;
        }
        const data = await res.json();
        if (data.ok && data.user) {
          setMe(data.user);
        } else {
          const msg = "No se pudo obtener el usuario actual.";
          setErrorMsg(msg);
          showError(msg);
        }
      } catch (err) {
        console.error("Error cargando usuario:", err);
        const msg = "Error de conexion.";
        setErrorMsg(msg);
        showError(msg);
      } finally {
        setLoading(false);
      }
    };
    cargar();
  }, [router]);

  // ---------------------------------------------------------------------------
  // El carrito de la identidad de caja activa
  // ---------------------------------------------------------------------------
  // Al entrar, al cambiar de PIN o de local, la pantalla carga el borrador de
  // ESA identidad —local, cuenta y operador— y deja el anterior en su propia
  // clave. A arma, B entra: B ve el suyo; A vuelve: A encuentra el suyo. Se
  // espera a saber quién es el operador: antes de eso no se carga ni se guarda
  // nada (ver la persistencia, abajo).
  useEffect(() => {
    if (!localActual || !me || cargandoOperador) return;
    const identidad = { localId: localActual, userId: me.id, operadorId: operadorActivoId };
    let caja;
    try {
      caja = cargarCarritoDeIdentidad(localStorage, identidad);
    } catch {
      // Sin almacenamiento disponible: la identidad igual queda fijada, sin borrador.
      caja = { clave: claveBorrador(identidad), operadorId: operadorActivoId, borrador: null };
    }
    if (cajaCarrito?.clave === caja.clave) return;
    if (caja.borrador) {
      dispatch({ type: ActionTypes.RESTORE_CART, payload: caja.borrador });
    } else {
      dispatch({ type: ActionTypes.CLEAR_CART });
    }
    setCajaCarrito({ clave: caja.clave, operadorId: caja.operadorId });
    // `cajaCarrito` no va en las dependencias: lo escribe este mismo efecto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localActual, me, cargandoOperador, operadorActivoId]);

  // ---------------------------------------------------------------------------
  // Persistir carrito en localStorage
  // ---------------------------------------------------------------------------
  // En la clave de SU caja y en ninguna otra. Hasta que `cajaCarrito` existe —la
  // pantalla todavía no sabe de quién es el carrito— no se escribe nada: era lo
  // que pisaba el borrador de A con un carrito vacío antes de restaurarlo.
  useEffect(() => {
    if (!localActual || !me || !cajaCarrito) return;
    try {
      guardarCarritoDeCaja(localStorage, cajaCarrito, {
        localId: localActual,
        userId: me.id,
        carrito: state.carrito,
        clienteSeleccionado: state.clienteSeleccionado,
        descuento: state.descuento,
        descuentoInfo: state.descuentoInfo,
        formaPago: state.formaPago,
        puntosCanje: state.puntosCanje,
        descuentoPorPuntos: state.descuentoPorPuntos,
      });
    } catch {
      // Sin almacenamiento disponible: el carrito vive solo en memoria.
    }
  }, [
    localActual, me, cajaCarrito,
    state.carrito, state.clienteSeleccionado, state.descuento,
    state.formaPago, state.puntosCanje, state.descuentoPorPuntos,
  ]);

  // ---------------------------------------------------------------------------
  // Verificar turno abierto
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!localActual || !me) return;
    const verificarTurno = async () => {
      try {
        const res = await fetch(
          `/api/pos-ventas/turnos/actual?localId=${localActual}`,
          { credentials: "include" }
        );
        const data = await res.json();
        // "Sin turno" porque falta el PIN NO es "no tenés caja": el
        // OperadorProvider ya lo está pidiendo encima de esta pantalla. Se queda
        // en "cargando" —sin caja, no se cobra— y al validarse el PIN este
        // efecto vuelve a correr con el operador. Antes se tomaba como "sin
        // caja" y redirigía a la apertura: el POS se desmontaba con la
        // sincronización offline que esperaba ese PIN, y al cajero se le ofrecía
        // abrir otra caja teniendo una abierta.
        //
        // A una cuenta que entra sin PIN (Admin, dueño, local sin operario
        // obligatorio) nadie se lo está pidiendo todavía: se le pide acá, porque
        // la caja exige operador a todos.
        if (data.ok && !data.turno && data.needsOperador) {
          setTurnoActual(undefined);
          setTurnoVencido(false);
          setMensajeTurnoVencido("");
          requerirOperador();
          return;
        }
        setTurnoActual(data.ok && data.turno ? data.turno : null);
        setTurnoVencido(!!(data.ok && data.requiereCierre));
        setMensajeTurnoVencido(data.ok && data.mensaje ? data.mensaje : "");
      } catch {
        setTurnoActual(null);
        setTurnoVencido(false);
        setMensajeTurnoVencido("");
      }
    };
    verificarTurno();
    // El operador va en las dependencias: la caja es suya, y cambiar de PIN es
    // cambiar de caja. Sin esto la pantalla seguía mostrando —y cobrando en— el
    // turno del operador anterior. `requerirOperador` es estable.
  }, [localActual, me, operadorActivoId, requerirOperador]);

  // ---------------------------------------------------------------------------
  // Cargar info crédito cuando hay cliente + fiado
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (state.formaPago !== "fiado" || !state.clienteSeleccionado || !localActual) {
      setCreditoInfo(null);
      return;
    }
    let cancelado = false;
    const cargar = async () => {
      try {
        const [resCliente, resCC] = await Promise.all([
          fetch(`/api/clientes/${state.clienteSeleccionado.id}?localId=${localActual}`, { credentials: "include" }),
          fetch(`/api/clientes/${state.clienteSeleccionado.id}/cuenta-corriente?localId=${localActual}`, { credentials: "include" }),
        ]);
        const dataCliente = await resCliente.json();
        const dataCC = await resCC.json();
        if (cancelado) return;
        setCreditoInfo({
          limiteCredito: dataCliente.ok ? dataCliente.cliente?.limiteCredito ?? null : null,
          saldoActual: dataCC.ok ? dataCC.saldo || 0 : 0,
        });
      } catch (err) {
        console.error("Error cargando info crédito:", err);
        if (!cancelado) setCreditoInfo(null);
      }
    };
    cargar();
    return () => { cancelado = true; };
  }, [state.formaPago, state.clienteSeleccionado, localActual]);

  // ---------------------------------------------------------------------------
  // Cargar puntos cuando hay cliente seleccionado
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!state.clienteSeleccionado || !localActual) {
      dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: 0 });
      setPuntosActivo(false);
      setPuntosConfig(null);
      return;
    }
    let cancelado = false;
    const cargar = async () => {
      try {
        const res = await fetch(
          `/api/clientes/${state.clienteSeleccionado.id}/puntos?localId=${localActual}`,
          { credentials: "include" }
        );
        const data = await res.json();
        if (cancelado) return;
        if (data.ok) {
          dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: data.saldo || 0 });
          setPuntosActivo(!!data.activo);
          setPuntosConfig(data.config || null);
        } else {
          dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: 0 });
          setPuntosActivo(false);
          setPuntosConfig(null);
        }
      } catch (err) {
        console.error("Error cargando puntos:", err);
        if (!cancelado) {
          dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: 0 });
          setPuntosActivo(false);
          setPuntosConfig(null);
        }
      }
    };
    cargar();
    return () => { cancelado = true; };
  }, [state.clienteSeleccionado, localActual]);

  // ---------------------------------------------------------------------------
  // Agregar producto al carrito
  // ---------------------------------------------------------------------------
  const handleAgregar = useCallback((producto) => {
    setErrorMsg("");
    setSuccessMsg("");
    // Servicio de importe variable: no se agrega con precio fijo; se abre el modal
    // para ingresar el importe. Una línea única por carga (no fusiona).
    if (producto.esServicioImporteVariable || producto.modalidad === "IMPORTE_VARIABLE") {
      setServicioPendiente(producto);
      return;
    }
    if (producto.unidadMedida === "kg") {
      setProductoKgPendiente(producto);
      return;
    }
    setPreviousCarrito([...state.carrito]);
    dispatch({ type: ActionTypes.ADD_ITEM, payload: { producto } });

    // Aviso de stock bajo: solo si el local muestra stock. El producto se agrega
    // igual en los dos casos — esto avisa, no bloquea.
    if (mostrarStockPos) {
      // Con la misma identidad de línea y el mismo tope que el carrito: el atado
      // y su suelto son líneas distintas, y el tope del atado son los atados que
      // caben, no los cigarrillos. El stock se dice como se escribe en Stock
      // (tres niveles con sueltos); sin sueltos, el número de siempre.
      const enCarrito = state.carrito.find((i) => esLaMismaLinea(i, producto));
      const cantidadResultante = enCarrito ? enCarrito.cantidad + 1 : 1;
      const stockDisponible = topeDeLineaDelCarrito(producto) ?? Infinity;
      if (stockDisponible !== Infinity && cantidadResultante >= stockDisponible) {
        const enStock = textoDeStockEnTresNiveles(producto, contexto?.esDeposito === true) ?? stockDisponible;
        showError(`Stock bajo: "${producto.nombre}" tiene ${enStock} en stock`);
      }
    }
  }, [state.carrito, mostrarStockPos, contexto?.esDeposito]);

  // ---------------------------------------------------------------------------
  // Editar cantidad
  // ---------------------------------------------------------------------------
  const handleCantidadChange = useCallback((idx, nuevaCantidad) => {
    setPreviousCarrito([...state.carrito]);
    dispatch({ type: ActionTypes.UPDATE_CANTIDAD, payload: { idx, nuevaCantidad } });
  }, [state.carrito]);

  // ---------------------------------------------------------------------------
  // Cambiar modo de venta de una línea (formato pack ↔ unidad suelta).
  // Solo aplica en depósito; el backend valida factorPack y stock contra DB.
  // ---------------------------------------------------------------------------
  const handleModoVentaChange = useCallback((idx, modo) => {
    setPreviousCarrito([...state.carrito]);
    dispatch({ type: ActionTypes.SET_MODO_VENTA_LINEA, payload: { idx, modo } });
  }, [state.carrito]);

  // ---------------------------------------------------------------------------
  // Eliminar item
  // ---------------------------------------------------------------------------
  const handleEliminar = useCallback((idx) => {
    setPreviousCarrito([...state.carrito]);
    dispatch({ type: ActionTypes.REMOVE_ITEM, payload: { idx } });
  }, [state.carrito]);

  // Después de agregar desde un modal —peso o importe de servicio— el foco
  // vuelve al buscador, como cuando se agrega desde él. Sin esto quedaba en la
  // nada al cerrarse el modal, y el próximo escaneo no entraba a ningún lado.
  const volverAlBuscador = () => document.getElementById("buscar-producto")?.focus();

  // Confirmar el importe de un servicio → agregar línea única al carrito.
  const handleConfirmarServicio = useCallback((servicio) => {
    setPreviousCarrito([...state.carrito]);
    dispatch({ type: ActionTypes.ADD_SERVICIO, payload: { servicio } });
    setServicioPendiente(null);
    volverAlBuscador();
  }, [state.carrito]);

  // ---------------------------------------------------------------------------
  // Limpiar carrito
  // ---------------------------------------------------------------------------
  const handleLimpiar = useCallback(() => {
    // El borrador de esta caja se borra solo: la persistencia quita la clave
    // cuando el carrito queda vacío. Las de otras cajas no se tocan.
    dispatch({ type: ActionTypes.CLEAR_CART });
    setCreditoInfo(null);
    setUltimoBreakdown(null);
    setPuntosActivo(false);
    setPuntosConfig(null);
    setErrorMsg("");
    setSuccessMsg("");
  }, []);

  // ---------------------------------------------------------------------------
  // Ventas en espera: el chip, retomar y descartar
  // ---------------------------------------------------------------------------
  // Al abrir el POS, cada 30 s con la pestaña a la vista y al volver a ella:
  // las crea el chat, desde afuera de la caja. Además, al cerrar la hoja,
  // retomar o descartar (`cargarVentasEnEspera`, abajo).
  const { ventas: ventasEnEspera, consultar: cargarVentasEnEspera } = useVentasEnEspera(localActual);
  const abrirVentasEnEspera = useCallback(() => setMostrarEnEspera(true), []);
  const cerrarVentasEnEspera = useCallback(() => {
    setMostrarEnEspera(false);
    cargarVentasEnEspera();
  }, [cargarVentasEnEspera]);
  // En el celular el chip va en la fila del título del shell; en la
  // computadora, en la barra de la caja (abajo, desde md).
  useChipVentasEnEsperaEnElTitulo(ventasEnEspera, abrirVentasEnEspera);

  const retomarVentaEnEspera = useCallback(async (venta) => {
    setTrabajandoEnEspera(true);
    try {
      const res = await fetch(`/api/pos-ventas/en-espera/${venta.id}/retomar`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ localId: localActual }),
      });
      const data = await res.json();
      if (!data.ok) {
        showError(data.error || "No se pudo retomar la venta en espera");
        return;
      }
      // El carrito de esta caja pasa a ser la venta en espera, armado con la
      // misma acción del buscador y con los precios de ahora. No se mezclan.
      dispatch({
        type: ActionTypes.RESTORE_CART,
        payload: { carrito: carritoDeLaVentaEnEspera(data.renglones), clienteSeleccionado: data.cliente || null },
      });
      setPreviousCarrito(null);
      setMostrarEnEspera(false);
      showSuccess("Venta en espera retomada en esta caja");
    } catch {
      showError("Sin conexión: no se pudo retomar la venta en espera");
    } finally {
      setTrabajandoEnEspera(false);
      cargarVentasEnEspera();
    }
  }, [localActual, cargarVentasEnEspera]);

  const handleRetomarVentaEnEspera = useCallback((venta) => {
    if (!hayQuePreguntarAntesDeRetomar(state.carrito)) {
      retomarVentaEnEspera(venta);
      return;
    }
    // El carrito tiene productos: se pregunta con la confirmación del POS.
    const cerrar = () => dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalConfirmacion" } });
    dispatch({
      type: ActionTypes.OPEN_MODAL,
      payload: {
        modal: "modalConfirmacion",
        data: {
          mensaje: PREGUNTA_REEMPLAZAR_CARRITO,
          onConfirmar: () => {
            cerrar();
            retomarVentaEnEspera(venta);
          },
          onCancelar: cerrar,
        },
      },
    });
  }, [state.carrito, retomarVentaEnEspera]);

  // Con la versión que la hoja muestra: si el chat la editó mientras tanto, el
  // servidor no la borra y su mensaje sale como cualquier otro error.
  const descartarVentaEnEspera = useCallback(async (venta) => {
    setTrabajandoEnEspera(true);
    try {
      const res = await fetch(`/api/pos-ventas/en-espera/${venta.id}?localId=${localActual}&version=${venta.version}`, {
        method: "DELETE",
        credentials: "include",
      });
      const data = await res.json();
      if (!data.ok) showError(data.error || "No se pudo descartar la venta en espera");
      else showSuccess("Venta en espera descartada");
    } catch {
      showError("Sin conexión: no se pudo descartar la venta en espera");
    } finally {
      setTrabajandoEnEspera(false);
      setMostrarEnEspera(false);
      cargarVentasEnEspera();
    }
  }, [localActual, cargarVentasEnEspera]);

  // Descartar no se deshace: se pregunta con la confirmación del POS, la misma
  // que antes de reemplazar el carrito.
  const handleDescartarVentaEnEspera = useCallback((venta) => {
    const cerrar = () => dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalConfirmacion" } });
    dispatch({
      type: ActionTypes.OPEN_MODAL,
      payload: {
        modal: "modalConfirmacion",
        data: {
          mensaje: PREGUNTA_DESCARTAR_VENTA_EN_ESPERA,
          onConfirmar: () => {
            cerrar();
            descartarVentaEnEspera(venta);
          },
          onCancelar: cerrar,
        },
      },
    });
  }, [descartarVentaEnEspera]);

  // ---------------------------------------------------------------------------
  // Reimprimir ultimo ticket
  // ---------------------------------------------------------------------------
  const reimprimirUltimoTicket = useCallback(async () => {
    const raw = localStorage.getItem("posUltimoTicket_v1");
    if (!raw) {
      showError("No hay ticket reciente para reimprimir");
      return;
    }
    const { default: imprimirTicketTermico } = await import(
      "@/lib/pos-ventas/imprimirTicketTermico"
    );
    imprimirTicketTermico(JSON.parse(raw));
  }, []);

  // ---------------------------------------------------------------------------
  // Deshacer ultima accion del carrito
  // ---------------------------------------------------------------------------
  const handleUndo = useCallback(() => {
    if (!previousCarrito) {
      showError("No hay accion para deshacer");
      return;
    }
    dispatch({ type: ActionTypes.RESTORE_CART, payload: { carrito: previousCarrito } });
    setPreviousCarrito(null);
    showSuccess("Accion deshecha");
  }, [previousCarrito]);

  // ---------------------------------------------------------------------------
  // Atajos: F9 reimprimir / CTRL+Z deshacer
  // ---------------------------------------------------------------------------
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === "F9") {
        e.preventDefault();
        reimprimirUltimoTicket();
      }
      if (e.key === "z" && (e.ctrlKey || e.metaKey) && !e.shiftKey) {
        // No interceptar si esta escribiendo en un input
        if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
        e.preventDefault();
        handleUndo();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [reimprimirUltimoTicket, handleUndo]);

  // ---------------------------------------------------------------------------
  // Subtotal y totales
  // ---------------------------------------------------------------------------
  // Suma en centavos enteros y respeta el importe fijado de las líneas de peso
  // cargadas por precio (no re-deriva su total desde el peso redondeado).
  const subtotal = sumarSubtotales(state.carrito);

  const total = subtotal - state.descuento - state.descuentoPorPuntos;

  // Mínimo a cubrir en efectivo por los servicios de importe variable del carrito.
  const minEfectivoServicios = sumarTotalServicios(state.carrito);

  // ─────────────────────────────────────────────────────────────────────────
  // CONDICIÓN COMERCIAL: UN TOTAL POR MEDIO DE PAGO
  // ─────────────────────────────────────────────────────────────────────────
  //
  // Con ofertas y recargos el mismo carrito vale distinto según cómo se cobre, y
  // el cajero tiene que poder decírselo al cliente ANTES de apretar un botón.
  // Los cuatro números salen de `totalesPorMedio`, que por dentro llama al MISMO
  // motor que corre en `pos-ventas/crear`. Acá no se calcula ningún importe.
  //
  // Sin ofertas en el carrito y sin recargos configurados los cuatro dan lo
  // mismo, y el panel se dibuja exactamente como se venía dibujando.
  const previewPorMedio = useMemo(
    () =>
      totalesPorMedio({
        carrito: state.carrito,
        recargosPorMedio,
        descuentos: {
          // El descuento automático del cliente ya viene resuelto a importe en
          // `state.descuento`: se pasa como manual para no aplicarlo dos veces.
          manual: state.descuento,
          porPuntos: state.descuentoPorPuntos,
        },
        subtotalServicios: minEfectivoServicios,
        // Solo los tipos contables que este local cobra: calcular el total de un
        // botón que no existe es trabajo tirado, y un número que nadie debería
        // llegar a ver. Sin configuración, `undefined` deja los cuatro de
        // siempre.
        medios: mediosCobro
          ? mediosCobro.filter((m) => m.activo).map((m) => m.tipoContable)
          : undefined,
      }),
    [state.carrito, state.descuento, state.descuentoPorPuntos, recargosPorMedio, minEfectivoServicios, mediosCobro]
  );

  // ── UN TOTAL POR OPCIÓN COBRABLE, NO POR TIPO CONTABLE ──────────────────
  //
  // El de arriba indexa por `MedioPago`, y eso alcanza mientras un tipo contable
  // sea una condición. Con modalidades deja de alcanzar: "Crédito 1 pago" al 4 %
  // y "Crédito cuotas" al 8 % son las dos CREDITO, así que la segunda pisaría a
  // la primera y el cajero vería un solo número —el equivocado para una de las
  // dos— sin ningún síntoma.
  //
  // Éste indexa por la identidad de cada opción: la modalidad si hay, el medio si
  // no. Es la MISMA clave que usa el panel para pedir el total de lo que está
  // dibujando, así que el número que se muestra no puede ser el de otra opción.
  //
  // Sale del MISMO motor: `totalesPorOpcionDeCobro` llama a
  // `calcularVentaComercial` una vez por opción. Acá no se calcula ningún importe.
  //
  // Sin configuración —modo offline, o antes de que llegue el GET— queda en
  // `null` y el panel se comporta exactamente como antes.
  const previewPorOpcion = useMemo(
    () =>
      mediosCobro
        ? totalesPorOpcionDeCobro({
            carrito: state.carrito,
            medios: mediosCobro,
            descuentos: {
              manual: state.descuento,
              porPuntos: state.descuentoPorPuntos,
            },
            subtotalServicios: minEfectivoServicios,
          })
        : null,
    [state.carrito, state.descuento, state.descuentoPorPuntos, minEfectivoServicios, mediosCobro]
  );

  const hayOfertaSoloEfectivo = hayOfertaSoloEfectivoEnCarrito(state.carrito);

  // ---------------------------------------------------------------------------
  // Descuento
  // ---------------------------------------------------------------------------
  const handleAplicarDescuento = (montoDescuento, tipo, valor) => {
    dispatch({ type: ActionTypes.SET_DESCUENTO, payload: { montoDescuento, tipo, valor } });
  };

  const handleQuitarDescuento = () => {
    dispatch({ type: ActionTypes.REMOVE_DESCUENTO });
  };

  const handleAbrirDescuento = useCallback(() => {
    dispatch({ type: ActionTypes.OPEN_MODAL, payload: { modal: "modalDescuento" } });
  }, []);

  const handleAbrirPickerCliente = useCallback(() => {
    if (!localActual) {
      const msg = "No hay contexto operativo activo.";
      setErrorMsg(msg);
      showError(msg);
      return;
    }
    setErrorMsg("");
    setMostrarPickerCliente(true);
  }, [localActual]);

  const handleSeleccionarCliente = useCallback((cliente) => {
    dispatch({ type: ActionTypes.SET_CLIENTE, payload: cliente });
    setMostrarPickerCliente(false);
  }, []);

  const handleFormaPagoChange = useCallback((fp) => {
    // Bloquear cambio a formas de pago no efectivo cuando offline
    if (offlineMode && fp !== "efectivo") {
      showError("Sin internet: solo efectivo disponible");
      return;
    }
    dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: fp });
  }, [offlineMode]);

  // ---------------------------------------------------------------------------
  // Guardar venta en cola offline
  // ---------------------------------------------------------------------------
  const guardarVentaPendiente = useCallback(async (datos, pagoEfectivo = null) => {
    // Validación crítica: solo efectivo en modo offline
    if (datos.formaPago !== "efectivo") {
      const msg = "Sin internet: solo se puede guardar ventas en efectivo";
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    if (!localActual || !grupoId || !me?.id) {
      const msg = MENSAJE_SIN_CONTEXTO_OFFLINE;
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    // Sin la caja donde se cobra, la venta no tendría a qué turno ir: el
    // servidor la mandaría a revisión. No se guarda; se dice por qué.
    if (!turnoActual?.id) {
      setErrorMsg(MENSAJE_SIN_CAJA_OFFLINE);
      showError(MENSAJE_SIN_CAJA_OFFLINE);
      return;
    }

    if (guardandoOfflineRef.current) return;

    // Gate "cliente obligatorio" también en offline (consistente con online).
    const exigirCliente = contexto?.esDeposito
      ? posVentasConfig.exigirClienteVentasDeposito
      : posVentasConfig.exigirClienteVentasLocal;
    if (exigirCliente && !state.clienteSeleccionado?.id) {
      const msg = contexto?.esDeposito
        ? "Este depósito exige cliente para cerrar la venta."
        : "Este local exige cliente para cerrar la venta.";
      setErrorMsg(msg);
      showError(msg);
      setMostrarPickerCliente(true);
      return;
    }

    if (state.carrito.length === 0) {
      const msg = "El carrito esta vacio.";
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    // El carrito de otra caja no se encola a nombre de ésta. Al cambiar de PIN
    // la pantalla ya carga el carrito del operador nuevo; esto ataja el
    // instante intermedio, y el carrito cuya caja todavía no se sabe.
    if (!cajaCarrito || !carritoCobrable({ carritoVacio: false, duenoOperadorId: cajaCarrito.operadorId }, operadorActivoId)) {
      setErrorMsg(ERROR_CARRITO_DE_OTRA_CAJA);
      showError(ERROR_CARRITO_DE_OTRA_CAJA);
      return;
    }

    // Validar cantidades antes de guardar
    const itemInvalidoOffline = state.carrito.find(
      (item) => item.cantidad === "" || item.cantidad === null || isNaN(Number(item.cantidad)) || Number(item.cantidad) <= 0
    );
    if (itemInvalidoOffline) {
      const msg = `Cantidad invalida en "${itemInvalidoOffline.nombre}". Revisa el carrito.`;
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    // El id de la venta en la cola. Si este mismo carrito tiene un cobro online
    // sin resolver —salió el pedido y no llegó la respuesta—, guardarlo offline
    // es reintentar ese cobro y hereda su id: si el servidor ya lo había creado,
    // la cola recibe esa venta al sincronizar en vez de crear otra.
    const huellaCarritoOffline = huellaDeCarrito(
      {
        localId: localActual,
        turnoId: turnoActual?.id || null,
        clienteId: state.clienteSeleccionado?.id || null,
        items: itemsCrearPayload(state.carrito),
      },
      operadorActivoId
    );
    const clientVentaId = idParaGuardarOffline(intentoDeLaCaja(huellaCarritoOffline), huellaCarritoOffline);

    const ventaPendiente = {
      clientVentaId,
      createdAt: Date.now(),
      localId: localActual,
      grupoId,
      userId: me.id,
      formaPago: datos.formaPago,
      subtotal: subtotal,
      descuento: state.descuento,
      descuentoPorPuntos: state.descuentoPorPuntos,
      total: datos.total,
      clienteId: state.clienteSeleccionado?.id || null,
      // Operador identificado al cobrar + su voucher firmado. El voucher no
      // autoriza nada al sincronizar —manda el PIN activo—: solo le permite al
      // server negarse a escribirla a nombre de otro operador (ver crear). El
      // operadorId queda para referencia/legibilidad de la cola.
      operadorId: operadorActivo?.operadorId ?? null,
      operadorVoucher: operadorVoucherActivo ?? null,
      // Para pedir el PIN por su nombre al sincronizar. No viaja al servidor.
      operadorNombre: operadorActivo?.nombre ?? null,
      // LA CAJA DONDE SE COBRÓ. Se sincroniza contra ESTE turno y no contra el de
      // quien sincronice: offline solo significa que llega tarde, no que cambie
      // de caja. Puede ser null si la pantalla nunca supo su turno (se abrió sin
      // conexión): ver lib/pos-ventas/replayOffline.js.
      turnoId: turnoActual?.id ?? null,
      // Payload canónico (mismo helper que el path online).
      items: itemsCrearPayload(state.carrito),
    };

    // NADA IRREVERSIBLE ANTES DE ESTO. El efectivo ya está en el cajón, pero la
    // venta solo existe si quedó en la cola: hasta confirmarlo no hay ticket, no
    // hay "guardada" y el carrito no se toca. Si no se pudo guardar, el carrito
    // queda como estaba para reintentar, y el aviso dice que NO está registrada.
    guardandoOfflineRef.current = true;
    let encolada;
    try {
      encolada = await encolar(ventaPendiente);
    } catch (err) {
      console.error("No se pudo encolar la venta offline:", err);
      encolada = { ok: false };
    } finally {
      guardandoOfflineRef.current = false;
    }
    if (!encolada.ok) {
      refrescarCola();
      setErrorMsg(ERROR_VENTA_OFFLINE_NO_GUARDADA);
      showError(ERROR_VENTA_OFFLINE_NO_GUARDADA);
      return;
    }
    const nuevaLongitud = encolada.length;
    refrescarCola();
    // El cobro quedó en la cola con su id: deja de ser un cobro online en curso.
    cobroConfirmado(clientVentaId, huellaCarritoOffline);

    // Preparar datos del ticket offline
    const ticketOffline = {
      clientVentaId: clientVentaId,
      clientVentaIdCorto: clientVentaId.slice(-8).toUpperCase(),
      createdAt: Date.now(),
      localId: localActual,
      localNombre: localNombre || `Local ${localActual}`,
      vendedor: me?.nombre || me?.email || "-",
      formaPago: datos.formaPago,
      cliente: state.clienteSeleccionado
        ? {
            nombre: state.clienteSeleccionado.nombre,
            documento: state.clienteSeleccionado.documento || null,
            telefono: state.clienteSeleccionado.telefono || null,
            direccion: state.clienteSeleccionado.direccion || null,
          }
        : null,
      items: state.carrito.map((item) => ({
        nombre: item.nombre,
        precio: item.precio,
        cantidad: item.cantidad,
        // El ticket muestra el importe tecleado, no peso × precio.
        subtotalFijado: item.subtotalFijado ?? null,
        // Desglose del servicio para el ticket (importe/recargo/total).
        esServicio: item.esServicio ?? false,
        importeBaseServicio: item.esServicio ? item.importeBaseServicio : null,
        recargoServicioPct: item.esServicio ? item.recargoServicioPct : null,
        recargoServicioImporte: item.esServicio ? item.recargoServicioImporte : null,
      })),
      subtotal: subtotal,
      descuento: state.descuento,
      descuentoPorPuntos: state.descuentoPorPuntos,
      total: datos.total,
      pagaCon: pagoEfectivo?.pagaCon || null,
      vuelto: pagoEfectivo?.vuelto || null,
    };

    // Guardar ticket offline y mostrarlo. La venta YA está en la cola: si
    // guardar la copia para reimprimir falla, se sigue igual. Cortar acá dejaría
    // el carrito a la vista de una venta guardada, y cobrarlo otra vez la
    // duplicaría con otro id.
    try {
      localStorage.setItem("posUltimoTicket_v1", JSON.stringify(ticketOffline));
    } catch (err) {
      console.error("No se pudo guardar la copia del ticket offline:", err);
    }
    setUltimoTicketOffline(ticketOffline);

    // Limpiar carrito (su borrador lo borra la persistencia, en la clave de su caja)
    dispatch({ type: ActionTypes.CLEAR_CART });
    dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "efectivo" });
    setDatosPagoEfectivo(null);
    dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: 0 });

    showSuccess("Venta guardada offline. Ticket generado.");
    setSuccessMsg(`Venta guardada pendiente. Total en cola: ${nuevaLongitud}`);
  }, [localActual, grupoId, me, state.carrito, state.descuento, state.descuentoPorPuntos, state.clienteSeleccionado, subtotal, localNombre, operadorActivo, operadorActivoId, operadorVoucherActivo, turnoActual, cajaCarrito, refrescarCola]);

  // ---------------------------------------------------------------------------
  // Procesar cola offline
  // ---------------------------------------------------------------------------
  //
  // Cada venta va a la caja donde se cobró (`turnoDeReplay`), no a la de quien
  // sincroniza, y el servidor la escribe solo si esa caja sigue operativa, es
  // del día y la sincroniza su dueño con su PIN. Si no, la rechaza y la venta
  // queda en pendientes tal como estaba: mismo turno, mismo voucher. La que no
  // se puede atribuir ni se manda.
  //
  // El botón llama al MISMO motor que corre solo al volver la red
  // (useSincronizacionOffline → lib/pos-ventas/sincronizacionOffline.js): cada
  // venta se registra primero, va a la caja donde se cobró y sale de la cola
  // solo cuando el servidor dice que está resuelta.
  const procesarCola = useCallback(async () => {
    if (offlineMode) {
      showError("Sin conexión: las ventas siguen guardadas y se sincronizan solas al volver la red.");
      return;
    }
    if (queueLength === 0) {
      showSuccess("No hay ventas pendientes para procesar");
      return;
    }
    const resumen = await sincronizarCola();
    if (resumen.resultado === RESULTADO_SINCRONIZACION.OCUPADA) showSuccess("Ya se están sincronizando las ventas pendientes.");
  }, [offlineMode, queueLength, sincronizarCola]);

  // ---------------------------------------------------------------------------
  // Gestión de pendientes offline (modal)
  // ---------------------------------------------------------------------------
  const handleAbrirPendientes = useCallback(() => {
    refrescarCola();
    setMostrarPendientesOffline(true);
  }, [refrescarCola]);

  // Solo una venta que el servidor YA tiene en revisión se puede sacar de este
  // equipo: su evidencia queda allá y la resuelve el encargado. Una que no
  // llegó al servidor no se borra nunca desde acá: es plata cobrada.
  const handleEliminarPendiente = useCallback(async (clientVentaId) => {
    const item = colaOffline.ok ? colaOffline.items.find((i) => i?.clientVentaId === clientVentaId) : null;
    if (item?.sync?.estado !== ESTADO_LOCAL.REVISION) {
      showError("Solo se puede quitar de este equipo una venta que el sistema ya tiene en revisión.");
      return;
    }
    const r = await conCandadoDeCola(() => quitarDeCola(clientVentaId));
    refrescarCola();
    if (!r.ok) showError("No se pudo quitar la venta de este equipo. Sigue guardada.");
  }, [colaOffline, refrescarCola]);

  const handleImprimirPendiente = useCallback((item) => {
    const ticket = {
      clientVentaId: item.clientVentaId,
      clientVentaIdCorto: (item.clientVentaId || "").slice(-8).toUpperCase(),
      createdAt: item.createdAt,
      localId: item.localId,
      localNombre: item.localNombre || `Local ${item.localId}`,
      vendedor: item.vendedor || item.userNombre || item.userEmail || me?.nombre || me?.email || "-",
      formaPago: item.formaPago,
      cliente: item.clienteNombre ? { nombre: item.clienteNombre } : null,
      items: (item.items || []).map((it) => ({
        nombre: it.nombre ?? it.productoNombre ?? it.descripcion ?? "-",
        cantidad: Number(it.cantidad ?? it.qty ?? 0),
        precio: Number(it.precio ?? it.precioUnitario ?? it.unitPrice ?? 0),
      })),
      subtotal: item.subtotal,
      descuento: item.descuento,
      descuentoPorPuntos: item.descuentoPorPuntos,
      total: item.total,
      pagaCon: item.pagaCon ?? null,
      vuelto: item.vuelto ?? null,
    };
    setUltimoTicketOffline(ticket);
  }, [me]);

  // ---------------------------------------------------------------------------
  // Verificar límite de crédito para fiado
  // ---------------------------------------------------------------------------
  const verificarLimiteCredito = async (fp, tot) => {
    if (fp !== "fiado" || !state.clienteSeleccionado) return true;

    try {
      const [resCliente, resCC, resLocal] = await Promise.all([
        fetch(`/api/clientes/${state.clienteSeleccionado.id}?localId=${localActual}`, { credentials: "include" }),
        fetch(`/api/clientes/${state.clienteSeleccionado.id}/cuenta-corriente?localId=${localActual}`, { credentials: "include" }),
        fetch(`/api/locales/${localActual}`, { credentials: "include" }),
      ]);

      const dataCliente = await resCliente.json();
      const dataCC = await resCC.json();
      const dataLocal = await resLocal.json();

      const limiteCredito = dataCliente.ok ? dataCliente.cliente?.limiteCredito : null;
      if (limiteCredito == null) return true;

      const saldo = dataCC.ok ? dataCC.saldo || 0 : 0;
      const nuevoTotal = saldo + tot;
      const limite = Number(limiteCredito);

      if (nuevoTotal > limite) {
        const politica = dataLocal.ok ? dataLocal.item?.politicaLimiteCredito : "ADVERTIR";

        if (politica === "BLOQUEAR") {
          const msg = `Límite de crédito excedido. Saldo actual: $${saldo.toFixed(2)}, límite: $${limite.toFixed(2)}`;
          setErrorMsg(msg);
          showError(msg);
          return false;
        }

        // ADVERTIR - usar modal de confirmación
        return new Promise((resolve) => {
          dispatch({
            type: ActionTypes.OPEN_MODAL,
            payload: {
              modal: "modalConfirmacion",
              data: {
                mensaje: `El cliente excede su límite de crédito ($${limite.toFixed(2)}). Saldo actual: $${saldo.toFixed(2)}. ¿Confirmar igual?`,
                onConfirmar: () => {
                  dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalConfirmacion" } });
                  resolve(true);
                },
                onCancelar: () => {
                  dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalConfirmacion" } });
                  resolve(false);
                },
              },
            },
          });
        });
      }
    } catch (err) {
      console.error("Error verificando límite de crédito:", err);
    }

    return true;
  };

  // ---------------------------------------------------------------------------
  // Iniciar cobro: si es efectivo → mostrar modal, sino → cobrar directo
  // ---------------------------------------------------------------------------
  const iniciarCobro = async () => {
    // Bloquear cobro con formas de pago no efectivo cuando offline
    if (offlineMode && state.formaPago !== "efectivo") {
      showError("Sin internet: solo se puede guardar ventas en efectivo");
      return;
    }
    // Fiado incompatible con servicios (atajo de teclado; la UI ya lo evita).
    if (minEfectivoServicios > 0 && state.formaPago === "fiado") {
      showError("No se puede fiar una venta que contiene servicios");
      return;
    }
    // Compone el payload igual que el cobro simple (incluye el mínimo de efectivo
    // por servicios cuando corresponde) y delega en handleCobrar (turno/fiado/modal).
    handleCobrar(
      componerCobroSimple({ medio: state.formaPago, total, minEfectivoServicios })
    );
  };

  // ---------------------------------------------------------------------------
  // Shortcuts de teclado
  // ---------------------------------------------------------------------------
  const CICLO_FORMAS_PAGO = ["efectivo", "debito", "credito", "mercadopago", "fiado"];

  useEffect(() => {
    const handleShortcut = (e) => {
      // ── ENTER YA NO COBRA (Emanuel, 2026-11-17) ──────────────────────────
      //
      // Acá había un "Enter: cobrar" para cuando el foco no estaba en un campo.
      // El lector de códigos teclea los dígitos y después Enter, así que un
      // escaneo con el foco en cualquier otro lugar de la pantalla abría "Pago
      // en Efectivo" con el total del carrito. Para cobrar quedan F10 y los
      // botones; la ráfaga del lector la toma el buscador como un escaneo
      // (`crearManejadorDeRafaga`), esté donde esté el foco.

      // No interceptar si esta escribiendo en un input
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
      // No interceptar si hay modal abierto
      if (modalEfectivo || modalTicket || modalDescuento || mostrarPickerCliente || mostrarHistorial) return;

      switch (e.key) {
        case "F1":
          e.preventDefault();
          dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "efectivo" });
          break;
        case "F2":
          e.preventDefault();
          document.getElementById("pos-buscador-producto")?.focus()
            || document.getElementById("buscar-producto")?.focus();
          break;
        case "F3":
          e.preventDefault();
          dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "mercadopago" });
          break;
        case "F4":
          e.preventDefault();
          handleAbrirPickerCliente();
          break;
        case "F5":
          e.preventDefault();
          dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "credito" });
          break;
        case "F6": {
          e.preventDefault();
          const idxActual = CICLO_FORMAS_PAGO.indexOf(state.formaPago);
          const siguiente = CICLO_FORMAS_PAGO[(idxActual + 1) % CICLO_FORMAS_PAGO.length];
          dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: siguiente });
          break;
        }
        case "F8":
          e.preventDefault();
          handleLimpiar();
          break;
        case "F10":
          e.preventDefault();
          if (state.carrito.length > 0 && !state.cobrando) {
            iniciarCobro();
          }
          break;
      }
    };

    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [state.carrito, state.cobrando, state.formaPago, state.modalEfectivo, state.modalTicket, state.modalDescuento, mostrarPickerCliente, mostrarHistorial, handleLimpiar, handleAbrirPickerCliente]);

  // ---------------------------------------------------------------------------
  // Cobrar desde FormaPago (redirige a iniciarCobro)
  // ---------------------------------------------------------------------------
  // `totalPantalla` viaja intacto hasta el body de la venta: es el importe que el
  // cajero vio en el botón. Pasa por el modal de efectivo sin que nadie lo
  // recalcule — si se recalculara acá dejaría de ser "lo que se mostró" y el
  // control del servidor se estaría comparando contra sí mismo.
  const handleCobrar = async ({ formaPago: fp, total: tot, pagos, totalPantalla }) => {
    // Bloquear cobro sin turno abierto. Offline también: una venta guardada sin
    // su caja no tendría a qué turno ir al sincronizar.
    if (!turnoActual?.id) {
      showError(offlineMode ? MENSAJE_SIN_CAJA_OFFLINE : "Abrí turno para registrar ventas");
      return;
    }

    // Bloquear cobro si la caja está vencida (turno de un día anterior).
    // El backend igual rechaza con 403, pero atajamos antes para mejor UX.
    if (turnoVencido) {
      showError(
        mensajeTurnoVencido ||
          "Caja vencida: cerrá la caja anterior antes de seguir vendiendo"
      );
      return;
    }

    // Bloquear cobro con formas de pago no efectivo cuando offline
    if (offlineMode && fp !== "efectivo") {
      showError("Sin internet: solo se puede guardar ventas en efectivo");
      return;
    }

    if (fp === "fiado" && !state.clienteSeleccionado) {
      const msg = "Para venta fiado debés seleccionar un cliente.";
      setErrorMsg(msg);
      showError(msg);
      return;
    }
    if (fp === "fiado") {
      const ok = await verificarLimiteCredito(fp, tot);
      if (!ok) return;
    }
    // Pago dividido: si hay tender efectivo, se abre el modal de efectivo para
    // "paga con"/vuelto SOBRE EL MONTO EFECTIVO APLICADO (no el total). Los otros
    // tenders y el restante ya están fijados; el vuelto es solo display.
    if (Array.isArray(pagos) && pagos.length > 0) {
      // ── EL TENDER DE EFECTIVO SE RECONOCE POR SU TIPO, NO POR UN TEXTO ────
      //
      // Esto preguntaba `p.medio === "efectivo"`. Desde `868c04d7` un tender con
      // identidad NO trae `medio` —lleva `medioCobroLocalId` y `modalidadId`, que
      // es lo que el servidor quiere— así que la búsqueda no encontraba nada y el
      // efectivo cobraba de largo, sin abrir el modal de "Cliente paga con" y sin
      // vuelto. Tres meses así.
      //
      // `esTenderDeEfectivo` resuelve la identidad contra los medios del local
      // que esta pantalla ya tiene cargados, y delega el criterio en la misma
      // función que usa el panel para sus filas.
      const efectivoTender = pagos.find((p) => esTenderDeEfectivo(p, mediosCobro));
      if (efectivoTender) {
        // ── CUÁNTO SE COBRA EN EFECTIVO, Y CÓMO SE ROTULA ──────────────────
        //
        // Si el tender cubre la venta entera es el cobro simple de siempre, y el
        // modal dice "Total a cobrar". Si cubre una parte —Dividir pago, o el
        // mínimo de efectivo por servicios— el vuelto se calcula SOBRE ESA PARTE
        // y el modal lo dice: "Efectivo a cubrir".
        //
        // Antes esto se distinguía por si había `pagos`. Ya no alcanza: el
        // efectivo simple también los trae desde que hay identidad.
        const cubreTodo = aCentavos(efectivoTender.monto) === aCentavos(tot);
        dispatch({
          type: ActionTypes.OPEN_MODAL,
          payload: {
            modal: "modalEfectivo",
            data: {
              total: tot,
              ...(cubreTodo ? {} : { montoEfectivo: Number(efectivoTender.monto) }),
              formaPago: fp,
              pagos,
              totalPantalla,
            },
          },
        });
      } else {
        ejecutarCobro({ formaPago: fp, total: tot, pagos, totalPantalla });
      }
    } else if (fp === "efectivo") {
      dispatch({ type: ActionTypes.OPEN_MODAL, payload: { modal: "modalEfectivo", data: { total: tot, formaPago: fp, totalPantalla } } });
    } else {
      ejecutarCobro({ formaPago: fp, total: tot, totalPantalla });
    }
  };

  // Ref estable para handleCobrar (evita re-render de FormaPago por closure)
  const handleCobrarRef = useRef(handleCobrar);
  handleCobrarRef.current = handleCobrar;
  const stableHandleCobrar = useCallback((args) => handleCobrarRef.current(args), []);

  // ---------------------------------------------------------------------------
  // Confirmar pago efectivo desde modal
  // ---------------------------------------------------------------------------
  const handleConfirmarEfectivo = ({ pagaCon, vuelto }) => {
    const datos = { ...(state.modalEfectivo || {}) };

    // Pago dividido: preservar formaPago/pagos (el backend deriva y recalcula). Solo
    // el efectivo simple (sin tenders) fuerza formaPago="efectivo".
    if (!Array.isArray(datos.pagos) && datos.formaPago !== "efectivo") datos.formaPago = "efectivo";

    setDatosPagoEfectivo({ pagaCon, vuelto });
    dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalEfectivo" } });
    
    const estaOffline =
      offlineMode || (typeof navigator !== "undefined" && !navigator.onLine);

    if (estaOffline) {
      guardarVentaPendiente(datos, { pagaCon, vuelto });
    } else {
      ejecutarCobro(datos, { pagaCon, vuelto });
    }
  };

  // ---------------------------------------------------------------------------
  // Ejecutar cobro real (API)
  // ---------------------------------------------------------------------------
  const ejecutarCobro = async (datos, pagoEfectivo = null) => {
    if (!localActual) {
      const msg = "No se detecto un local para operar.";
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    if (state.carrito.length === 0) {
      const msg = "El carrito esta vacio.";
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    // UN CARRITO NO CRUZA DE CAJA. Al cambiar de PIN la pantalla deja el
    // carrito de A en la clave de A y carga el de B; esto ataja el instante
    // intermedio —B ya hizo PIN y el carrito en pantalla sigue siendo el de A— y
    // el carrito cuya caja todavía no se sabe. El de A no se pierde: lo
    // encuentra A cuando vuelve.
    if (!cajaCarrito || !carritoCobrable({ carritoVacio: false, duenoOperadorId: cajaCarrito.operadorId }, operadorActivoId)) {
      setErrorMsg(ERROR_CARRITO_DE_OTRA_CAJA);
      showError(ERROR_CARRITO_DE_OTRA_CAJA);
      return;
    }

    // Validar cantidades antes de enviar
    const itemInvalido = state.carrito.find(
      (item) => item.cantidad === "" || item.cantidad === null || isNaN(Number(item.cantidad)) || Number(item.cantidad) <= 0
    );
    if (itemInvalido) {
      const msg = `Cantidad invalida en "${itemInvalido.nombre}". Revisa el carrito.`;
      setErrorMsg(msg);
      showError(msg);
      return;
    }

    // Gate "cliente obligatorio" (preventivo; el backend valida igual).
    const exigirCliente = contexto?.esDeposito
      ? posVentasConfig.exigirClienteVentasDeposito
      : posVentasConfig.exigirClienteVentasLocal;
    if (exigirCliente && !state.clienteSeleccionado?.id) {
      const msg = contexto?.esDeposito
        ? "Este depósito exige cliente para cerrar la venta."
        : "Este local exige cliente para cerrar la venta.";
      setErrorMsg(msg);
      showError(msg);
      setMostrarPickerCliente(true);
      return;
    }

    // Un segundo toque mientras el primero sigue en camino no sale: el primero
    // decide. Se toma antes de cualquier `await` —justo antes del `try`, para
    // que nada que lance antes lo deje tomado— y se suelta en el `finally`.
    if (cobroEnCursoRef.current) return;

    setErrorMsg("");
    setSuccessMsg("");
    setUltimoBreakdown(null);
    setRefrescoDeTotal(null);
    dispatch({ type: ActionTypes.SET_COBRANDO, payload: true });

    // El cuerpo del cobro, sin el id. Su huella decide si esto es reintentar el
    // MISMO cobro —y conservar el id— o un cobro distinto.
    const cuerpoCobro = {
      localId: localActual,
      clienteId: state.clienteSeleccionado?.id || null,
      turnoId: turnoActual?.id || null,
      formaPago: datos.formaPago,
      // EL NÚMERO QUE VIO EL CAJERO. El backend recalcula el suyo contra la
      // base y, si no coinciden, RECHAZA la venta en vez de registrar otro
      // total en silencio. Nunca se usa para cobrar: solo para comparar.
      totalPantalla: datos.totalPantalla,
      // Pago dividido: si el panel entrega tenders, el backend los usa y
      // recalcula todo. Sin `pagos`, cae al compat legacy (1 tender por formaPago).
      pagos: Array.isArray(datos.pagos) && datos.pagos.length > 0 ? datos.pagos : undefined,
      esFiado: datos.formaPago === "fiado",
      descuento: state.descuento,
      descuentoPorPuntos: state.descuentoPorPuntos,
      puntosCanje: state.puntosCanje,
      // Payload canónico (mismo helper que el path offline): incluye
      // esServicio + importeBaseServicio para los servicios de importe variable.
      items: itemsCrearPayload(state.carrito),
    };

    // UN MISMO COBRO, UN MISMO clientTxnId (lib/pos-ventas/intentoCobro.js).
    // Si el servidor ya creó la venta y la respuesta se perdió, el reintento del
    // mismo carrito trae el mismo id y recibe esa venta en vez de crear otra.
    //
    // Y queda guardado al lado del borrador de la caja ANTES de mandar el
    // pedido: si la pantalla se recarga mientras tanto, o la misma caja está
    // abierta en otra pestaña, el próximo "Cobrar" de este carrito manda el
    // mismo id (tickets #1880 y #1881, 2026-12-14).
    const huellaCarrito = huellaDeCarrito(cuerpoCobro, operadorActivoId);
    const intento = intentoParaCobro(intentoDeLaCaja(huellaCarrito), {
      huella: huellaDeCobro(cuerpoCobro, operadorActivoId),
      huellaCarrito,
    });
    intentoCobroRef.current = intento;
    guardarIntento(localStorage, cajaCarrito.clave, intento);
    const { clientTxnId } = intento;

    cobroEnCursoRef.current = true;
    try {
      const res = await fetch("/api/pos-ventas/crear", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientTxnId, ...cuerpoCobro }),
      });

      if (res.status === 401) {
        router.replace("/login");
        return;
      }

      // Sin operario activo (token vencido o "cambiar operador" sin elegir):
      // pedimos el PIN en un modal ENCIMA de la venta. El carrito queda intacto;
      // al identificarse el usuario vuelve a apretar Cobrar (sin auto-reintento).
      if (res.status === 428) {
        requerirOperador();
        return;
      }

      const data = await res.json();
      if (data.ok) {
        // Manejar respuesta de idempotencia
        if (data.isDuplicate) {
          const msg = `Venta #${data.numero} ya estaba registrada.`;
          setSuccessMsg(msg);
          showSuccess(msg);
        }
        
        // ── EL RECUADRO SE LIMPIA CUANDO LA VENTA ENTRA ────────────────────
        //
        // EL DEFECTO, CON SU NÚMERO: cerrada la "Venta #67" con una modalidad al
        // 7 %, el carrito quedaba vacío y este recuadro seguía diciendo
        // Subtotal $200.000 / Total $214.000. Con el carrito en cero, un total
        // más alto que el subtotal se lee como plata que alguien todavía debe.
        //
        // Antes de que existieran las modalidades el problema no se veía: sin
        // recargo los dos números eran iguales y el recuadro repetía el
        // subtotal. El recargo lo destapó, no lo causó — el recuadro siempre
        // sobrevivía a la venta que lo había llenado.
        //
        // `bd` se sigue usando abajo para armar el ticket: lo que se limpia es
        // lo que queda EN PANTALLA después, no el dato de la venta.
        const bd = data.breakdown || null;
        setUltimoBreakdown(null);

        // Una venta cambia el efectivo esperado y puede haber cruzado el
        // vencimiento del intervalo: se refresca el estado del arqueo.
        arqueo.refrescar();

        // ── EL TICKET SE ARMA CON LO QUE DEVOLVIÓ EL BACKEND ────────────────
        //
        // `state.carrito` NO puede ser la fuente: tiene el precio NORMAL, y con
        // una oferta el papel saldría "9 × $1.000" con un total de $8.100. Las
        // líneas de `bd.lineas` son las que se acaban de escribir en
        // VentaDetalle, con el precio realmente cobrado, así que cantidad ×
        // precio suma el subtotal impreso.
        //
        // El carrito queda de respaldo para una venta sin breakdown —la cola
        // offline, o un backend viejo durante un despliegue—, donde no hay
        // ofertas ni recargos y las dos fuentes dicen lo mismo.
        const lineasTicket = Array.isArray(bd?.lineas) && bd.lineas.length > 0
          ? bd.lineas.map((l) => ({
              nombre: l.nombre,
              precio: l.precio,
              cantidad: l.cantidad,
              // Lo que habría costado sin oferta. El ticket lo usa para decir
              // cuánto se ahorró; si no hubo oferta viene igual al precio.
              precioNormal: l.precioNormal,
              ofertaNombre: l.ofertaNombre,
              descuentoPromocional: l.descuentoPromocional,
              esServicio: l.esServicio,
              importeBaseServicio: l.importeBaseServicio,
              recargoServicioPct: l.recargoServicioPct,
              recargoServicioImporte: l.recargoServicioImporte,
            }))
          : state.carrito.map((item) => ({
              nombre: item.nombre,
              precio: item.precio,
              cantidad: item.cantidad,
            }));

        // Preparar datos del ticket
        const ventaTicket = {
          numero: data.numero,
          fecha: new Date().toISOString(),
          items: lineasTicket,
          // Condición comercial, para que el papel pueda explicar por qué el
          // subtotal y el total no coinciden.
          descuentoPromocional: bd?.descuentoPromocional ?? 0,
          recargoPagoPct: bd?.recargoPagoPct ?? 0,
          recargoPagoImporte: bd?.recargoPagoImporte ?? 0,
          recargoPagoMedio: bd?.recargoPagoMedio ?? null,
          subtotal: bd ? bd.subtotal : subtotal,
          descuento: bd ? bd.descuentoTotal : state.descuento,
          descuentoAutomatico: bd ? bd.descuentoAutomatico : 0,
          descuentoManual: bd ? bd.descuentoManual : state.descuento,
          total: bd ? bd.total : datos.total,
          formaPago: data.formaPago ?? datos.formaPago,
          // Snapshot de pagos para el ticket (del backend; congelado).
          pagos: Array.isArray(data.pagos) ? data.pagos : (Array.isArray(datos.pagos) ? datos.pagos : null),
          comisionBancaria: data.comisionBancaria ?? 0,
          netoRecibido: data.netoRecibido ?? (bd ? bd.total : datos.total),
          vendedor: me?.nombre || "-",
          cliente: state.clienteSeleccionado
            ? {
                nombre: state.clienteSeleccionado.nombre,
                documento: state.clienteSeleccionado.documento || null,
                telefono: state.clienteSeleccionado.telefono || null,
                direccion: state.clienteSeleccionado.direccion || null,
              }
            : null,
          localNombre,
          pagaCon: pagoEfectivo?.pagaCon || null,
          vuelto: pagoEfectivo?.vuelto || null,
        };

        // Guardar último ticket para reimpresión. La venta YA está registrada:
        // si guardar la copia falla, se sigue. Antes esto caía en "Error de
        // conexión al cobrar" con el carrito a la vista de una venta hecha.
        try {
          localStorage.setItem("posUltimoTicket_v1", JSON.stringify(ventaTicket));
        } catch (err) {
          console.error("No se pudo guardar la copia del ticket:", err);
        }

        // Mostrar modal de ticket
        dispatch({ type: ActionTypes.OPEN_MODAL, payload: { modal: "modalTicket", data: ventaTicket } });

        if (mostrarStockPos && data.allowNegativeStockUsed) {
          setSuccessMsg("Advertencia: esta venta se registró con stock negativo (carga inicial).");
        }

        // Limpiar carrito (su borrador lo borra la persistencia, en la clave de su caja)
        dispatch({ type: ActionTypes.CLEAR_CART });
        dispatch({ type: ActionTypes.SET_FORMA_PAGO, payload: "efectivo" });
        setDatosPagoEfectivo(null);
        dispatch({ type: ActionTypes.SET_SALDO_PUNTOS, payload: 0 });

        // El servidor confirmó la venta (creada o ya existente): este cobro
        // terminó y su id no se usa más en esta pestaña. El próximo carrito
        // nace con otro; otra pestaña con este mismo carrito recibe esta venta.
        cobroConfirmado(clientTxnId, huellaCarrito);
      } else if (data.code === "TOTAL_DESACTUALIZADO") {
        // ── LA PANTALLA ESTABA VIEJA ────────────────────────────────────────
        //
        // El backend no registró nada: entre que se armó el carrito y se apretó
        // cobrar cambió una oferta, un precio o un recargo. NO se reintenta solo
        // —eso cobraría un importe que nadie miró—: se muestra el total nuevo, se
        // refresca el breakdown y el cajero vuelve a confirmar sabiendo cuánto
        // pedir. El carrito queda intacto.
        setUltimoBreakdown(data.breakdown || null);
        setRefrescoDeTotal({
          totalPantalla: data.totalPantalla,
          totalEsperado: data.totalEsperado,
          breakdown: data.breakdown || null,
        });
        const msg = data.error || "El total cambió. Revisá el importe antes de cobrar.";
        setErrorMsg(msg);
        showError(msg);
      } else {
        // Manejar errores específicos
        if (res.status === 409) {
          const msg = mensajeErrorVenta(data, "Error de concurrencia. Intenta nuevamente.", mostrarStockPos);
          setErrorMsg(msg);
          showError(msg);
        } else {
          const msg = data.error || "Error al registrar la venta.";
          setErrorMsg(msg);
          showError(msg);
        }
      }
    } catch (err) {
      console.error("Error cobrando:", err);
      // La venta PUEDE haberse registrado: el pedido salió y la respuesta no
      // llegó. Reintentar el mismo carrito lo confirma sin duplicarla, porque
      // conserva el id; cambiarlo lo convierte en otro cobro.
      const msg = ERROR_CONEXION_AL_COBRAR;
      setErrorMsg(msg);
      showError(msg);
    } finally {
      cobroEnCursoRef.current = false;
      dispatch({ type: ActionTypes.SET_COBRANDO, payload: false });
    }
  };

  // ---------------------------------------------------------------------------
  // Manejar opcion de ticket post-venta
  // ---------------------------------------------------------------------------
  const handleOpcionTicket = async (opcion) => {
    if (!state.modalTicket) return;

    if (opcion === "termica") {
      const { default: imprimirTicketTermico } = await import(
        "@/lib/pos-ventas/imprimirTicketTermico"
      );
      imprimirTicketTermico(state.modalTicket);
    } else if (opcion === "pdf") {
      const { default: generarTicketPDF } = await import(
        "@/lib/pos-ventas/generarTicketPDF"
      );
      generarTicketPDF(state.modalTicket);
    }

    const numero = state.modalTicket.numero;
    dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalTicket" } });
    const msg = `Venta #${numero} registrada correctamente.`;
    setSuccessMsg(msg);
    showSuccess(msg);
    cargarHistorialRapido();
  };

  const handleCerrarTicket = () => {
    const numero = state.modalTicket?.numero;
    dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalTicket" } });
    const msg = `Venta #${numero} registrada correctamente.`;
    setSuccessMsg(msg);
    showSuccess(msg);
    cargarHistorialRapido();
  };

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------
  // Guard de permisos
  if (cargandoCtx || loading || cargandoContexto) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{ background: 'var(--app-bg)' }}>
        <span className="text-sm sunmi-pos-muted">Cargando...</span>
      </div>
    );
  }

  const permisosPos = perfilCtx?.permisos || [];
  const esAdminPos = Array.isArray(permisosPos) && permisosPos.includes("*");
  if (!esAdminPos && !permisosPos.includes("pos.usar")) return <SinPermisos />;

  // Sin contexto → redirigir a /inicio
  if (needsContexto) {
    router.push("/inicio");
    return null;
  }

  // ---------------------------------------------------------------------------
  // Caja vencida (turno abierto de un día anterior): pantalla bloqueante
  // ---------------------------------------------------------------------------
  if (localActual && me && turnoActual && turnoVencido) {
    // Ya declaraba la zona; le faltaba `hour12: false`. Del helper único.
    const fechaAperturaTxt = fechaHoraAR(turnoActual.apertura);
    return (
      <div className="sunmi-bg w-full min-h-full flex items-center justify-center p-4">
        <div className="max-w-md w-full sunmi-surface rounded-xl p-5 space-y-4">
          <h1 className="text-lg font-bold text-center">Caja vencida</h1>
          <div className="sunmi-state-warning sunmi-text-accent rounded-lg p-3 text-sm text-center">
            {mensajeTurnoVencido ||
              "Tenés una caja abierta de un día anterior. Cerrala antes de seguir vendiendo."}
          </div>
          <div className="text-xs sunmi-text-muted text-center">
            Caja abierta el {fechaAperturaTxt}
          </div>
          {/* Una caja de ayer también se cierra por el flujo nuevo. Es más:
              es donde más falta hace, porque el local ya está queriendo abrir
              y con el corte puede hacerlo sin esperar el conteo. */}
          <SunmiButton
            color="amber"
            onClick={() => abrirCierre(turnoActual.id)}
            className="w-full"
          >
            Cerrar caja
          </SunmiButton>
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Sin turno abierto: apertura por CAMBIOS PENDIENTES.
  //
  // Ya no es un modal con un importe escrito a mano. El operador elige de qué
  // cierre recibe el cambio, lo cuenta por denominación y abre con lo que contó
  // de verdad. Es una pantalla propia porque contar lleva su tiempo y porque la
  // elección del sobre es un acto con consecuencias contables.
  //
  // `ModalAperturaTurno` y /api/pos-ventas/turnos/abrir siguen en el repositorio
  // como vía administrativa acotada. El clásico NO puede consumir un
  // CambioPendiente: ni lo lee ni lo marca, así que no hay forma de que un sobre
  // se pierda por ahí.
  // ---------------------------------------------------------------------------
  if (localActual && me && turnoActual === null) {
    return <RedirigirAApertura router={router} />;
  }

  // ---------------------------------------------------------------------------
  // Render principal
  // ---------------------------------------------------------------------------
  return (
    <div className="sunmi-bg w-full min-h-full lg:h-full flex flex-col p-2 lg:p-3 pb-24 lg:pb-3 lg:overflow-hidden">
      <div className="w-full flex flex-col flex-1 min-h-0 gap-2 lg:gap-3">
        {/* Header compacto con stats inline */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm sunmi-pos-text-accent font-medium truncate">
              {localNombre || "Sin local"}
            </span>
            <ChipVentasEnEspera ventas={ventasEnEspera} onAbrir={abrirVentasEnEspera} className="hidden md:inline-flex" />
            <div className="hidden sm:block border-l pl-3 ml-1" style={{ borderColor: 'var(--pos-panel-border)' }}>
              <StatsDelDia localId={localActual} />
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {me && (
              <span className="text-xs sunmi-pos-muted hidden lg:inline">{me.nombre}</span>
            )}
            {/* Badge de estado de conectividad */}
            <div className={`text-[10px] px-2 py-1 rounded font-semibold ${
              offlineMode
                ? "sunmi-pos-panel sunmi-pos-text-accent"
                : "sunmi-pos-panel sunmi-pos-text-success"
            }`}>
              {offlineMode ? "OFFLINE" : "ONLINE"}
            </div>
            {queueLength > 0 && (
              <div className="text-[10px] sunmi-pos-muted px-2 py-1">
                Pendientes: {queueLength}
              </div>
            )}
            <button
              onClick={reimprimirUltimoTicket}
              className="text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors flex items-center gap-1"
              title="Reimprimir ultimo ticket"
            >
              <Printer size={14} />
              <span className="hidden sm:inline">Reimprimir</span>
            </button>
            <button
              onClick={() => {
                setMostrarHistorialRapido((v) => !v);
                if (!mostrarHistorialRapido) cargarHistorialRapido();
              }}
              className={`text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors flex items-center gap-1 ${
                mostrarHistorialRapido ? "sunmi-pos-text-accent font-medium" : ""
              }`}
              title="Ultimos 20 tickets"
            >
              <ClipboardList size={14} />
              <span className="hidden sm:inline">Rapido</span>
            </button>
            <button
              onClick={() => setMostrarHistorial(true)}
              className="text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors flex items-center gap-1"
              title="Historial de ventas"
            >
              <ClipboardList size={14} />
              <span className="hidden sm:inline">Historial</span>
            </button>
            {(queueLength > 0 || hayProblemaDeCola) && (
              <button
                onClick={handleAbrirPendientes}
                className="text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors sunmi-pos-text-accent"
              >
                {hayProblemaDeCola ? `Pendientes (${queueLength}) ⚠` : `Pendientes (${queueLength})`}
              </button>
            )}
            <button
              onClick={handleAbrirPickerCliente}
              className="text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors sunmi-pos-text-accent"
            >
              {state.clienteSeleccionado ? `Cliente: ${state.clienteSeleccionado.nombre}` : "Elegir cliente"}
            </button>
            {state.clienteSeleccionado && puntosActivo && state.saldoPuntos > 0 && !offlineMode && (
              <button
                onClick={() => {
                  if (offlineMode) {
                    showError("Sin internet: canje de puntos no disponible");
                    return;
                  }
                  dispatch({ type: ActionTypes.OPEN_MODAL, payload: { modal: "modalCanjePuntos" } });
                }}
                className={`text-[11px] px-2 py-1 rounded transition-colors sunmi-pos-muted ${
                  state.puntosCanje > 0
                    ? "sunmi-pos-panel font-medium"
                    : "sunmi-pos-panel"
                }`}
              >
                {state.puntosCanje > 0 ? `Puntos: -${state.puntosCanje}` : `Puntos: ${state.saldoPuntos}`}
              </button>
            )}
            {/* Movimientos manuales de efectivo: cambio, adelantos. La
                recaudación NO se retira por acá — para eso está "Retirar
                recaudación", que además crea el movimiento solo — y los pagos
                a proveedores y de gastos tienen su propia puerta en Finanzas,
                que deja el retiro vinculado a su pago. */}
            {/* PAGAR: proveedor, sueldo, gasto, al depósito o retiro del dueño,
                con el efectivo de esta caja. Cada pago queda en su módulo. */}
            {turnoActual && (
              <SunmiButton
                type="button"
                color="ghost"
                onClick={() => setMostrarPagar(true)}
                className="text-sm2 font-normal min-h-0 sunmi-pos-btn-secondary px-2 py-1 rounded sunmi-pos-text-accent"
                title="Pagar con el efectivo de la caja"
              >
                Pagar
              </SunmiButton>
            )}
            {turnoActual && (
              <button
                onClick={() => setMostrarCajaMovimiento(true)}
                className="text-[11px] sunmi-pos-btn-secondary px-2 py-1 rounded transition-colors sunmi-pos-text-accent"
                title="Cambio: entra o sale efectivo que no es un pago"
              >
                Cambio +/-
              </button>
            )}
            {/* RETIRAR RECAUDACIÓN. Reemplaza al botón "Arqueo": el arqueo solo
                fotografiaba y el descuento dependía de que el cajero se acordara
                de crear el movimiento aparte. Acá es una sola operación y el
                movimiento lo crea el backend en la misma transacción.
                Está SIEMPRE que haya caja abierta: retirar no depende de la
                configuración. Con el aviso de Configuración → Arqueo de caja
                apagado el botón no aparecía y nadie podía retirar (Mini unidas y
                el depósito). La configuración prende o apaga solo el aviso y el
                punto rojo, que siguen gateados por `arqueo.visible`. */}
            {turnoActual && (
              <button
                onClick={() => abrirRetiro(turnoActual.id)}
                className={`text-[11px] px-2 py-1 rounded transition-colors inline-flex items-center gap-1 ${
                  arqueo.visible && arqueo.estado.vencido
                    ? "sunmi-pos-btn-danger font-bold"
                    : "sunmi-pos-btn-secondary sunmi-pos-text-accent"
                }`}
                title={
                  arqueo.visible && arqueo.estado.vencido
                    ? `Retiro pendiente hace ${arqueo.estado.minutosDemora} min`
                    : "Contar la caja y retirar la recaudación"
                }
              >
                {arqueo.visible && arqueo.estado.vencido && (
                  <span className="inline-block w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                )}
                {/* Etiqueta corta en pantallas chicas: medido en navegador, con
                    el texto completo la barra de botones del POS se pasa del
                    ancho a 360px y "Salir" queda fuera de la pantalla. El título
                    entero está en el `title` y dentro del modal. */}
                <span className="sm:hidden">Retirar</span>
                <span className="hidden sm:inline">Retirar recaudación</span>
              </button>
            )}
            {turnoActual && (
              <button
                onClick={() => abrirCierre(turnoActual.id)}
                className="text-[11px] sunmi-pos-btn-danger px-2 py-1 rounded transition-colors"
              >
                Cerrar Turno
              </button>
            )}
            <SunmiButton
              color="slate"
              onClick={() => router.push("/modulos")}
              className="text-xs py-1"
            >
              Salir
            </SunmiButton>
          </div>
        </div>

        {/* Arqueo vencido: franja persistente, sin botón de cerrar. Recargar no
            la hace desaparecer porque el estado vive en el servidor. Solo se va
            registrando el arqueo o consiguiendo una postergación válida. */}
        {turnoActual && arqueo.visible && (
          <AvisoArqueo
            estado={arqueo.estado}
            ultimoArqueoEn={arqueo.ultimoArqueoEn}
            turnoId={turnoActual.id}
            localId={localActual}
            onArquear={() => abrirRetiro(turnoActual.id)}
            onPostergado={() => {
              showSuccess("Retiro postergado");
              arqueo.refrescar();
            }}
          />
        )}

        {/* Venta interna: el cliente representa a un local propio y la venta va a
            generar una transferencia. Depende del MISMO state.clienteSeleccionado,
            así que desaparece solo al cambiar o limpiar el cliente. Va acá —fuera
            del split lg: de abajo— para que se vea igual en móvil y en escritorio,
            antes de cobrar. */}
        <AvisoVentaInterna cliente={state.clienteSeleccionado} />

        {/* Info crédito cliente (fiado) */}
        {state.formaPago === "fiado" && state.clienteSeleccionado && creditoInfo && (
          <div className="rounded-md sunmi-pos-panel px-3 py-2 text-xs sunmi-pos-text-accent">
            {creditoInfo.limiteCredito == null ? (
              <span>Cliente sin límite de crédito</span>
            ) : (
              (() => {
                const disp = Number(creditoInfo.limiteCredito) - Number(creditoInfo.saldoActual);
                const fmt = (v) => v.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                return (
                  <span className="flex flex-wrap gap-x-4 gap-y-1">
                    <span>Saldo: <strong>${fmt(Number(creditoInfo.saldoActual))}</strong></span>
                    <span>Límite: <strong>${fmt(Number(creditoInfo.limiteCredito))}</strong></span>
                    <span>Disponible: <strong>${fmt(Math.max(0, disp))}</strong></span>
                    {disp < 0 && <span className="sunmi-pos-text-danger">Excedido por: <strong>${fmt(Math.abs(disp))}</strong></span>}
                  </span>
                );
              })()
            )}
          </div>
        )}

        {/* Stats mobile - solo visible en pantalla chica */}
        <div className="sm:hidden">
          <StatsDelDia localId={localActual} />
        </div>

        {/* Mensajes */}
        {errorMsg && (
          <div className="rounded-md px-3 py-2 text-xs sunmi-pos-text-danger" style={{ background: 'color-mix(in srgb, var(--pos-danger) 12%, transparent)', border: '1px solid var(--pos-danger)' }}>
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="rounded-md px-3 py-2 text-xs sunmi-pos-text-success sunmi-pos-panel">
            {successMsg}
          </div>
        )}
        {ultimoBreakdown && (
          <div className="rounded-md sunmi-pos-panel px-3 py-2 text-xs sunmi-pos-muted space-y-1">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="font-mono">${Number(ultimoBreakdown.subtotal).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>
            {ultimoBreakdown.descuentoAutomatico > 0 && (
              <div className="flex justify-between sunmi-pos-text-success">
                <span>Descuento automatico</span>
                <span className="font-mono">-${Number(ultimoBreakdown.descuentoAutomatico).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            )}
            {ultimoBreakdown.descuentoManual > 0 && (
              <div className="flex justify-between sunmi-pos-text-success">
                <span>Descuento manual</span>
                <span className="font-mono">-${Number(ultimoBreakdown.descuentoManual).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
              </div>
            )}
            <div className="flex justify-between font-bold sunmi-pos-text-accent border-t pt-1" style={{ borderColor: 'var(--pos-panel-border)' }}>
              <span>Total</span>
              <span className="font-mono">${Number(ultimoBreakdown.total).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            </div>
          </div>
        )}

        {/* Panel historial rapido */}
        {mostrarHistorialRapido && (
          <div className="rounded-md sunmi-pos-panel px-3 py-2 text-xs space-y-2">
            <div className="flex justify-between items-center">
              <span className="font-bold sunmi-pos-text-accent">Ultimos tickets</span>
              <button
                onClick={() => { setMostrarHistorialRapido(false); setBusquedaMonto(""); }}
                className="sunmi-pos-muted text-[10px]"
              >
                Cerrar
              </button>
            </div>
            <input
              type="number"
              placeholder="Buscar por monto..."
              autoComplete="off"
              value={busquedaMonto}
              onChange={(e) => setBusquedaMonto(e.target.value)}
              className="w-full px-2 py-1 rounded text-xs sunmi-pos-panel border"
              style={{ borderColor: 'var(--pos-panel-border)' }}
            />
            <div className="max-h-48 overflow-y-auto space-y-1">
              {(() => {
                const montoFiltro = busquedaMonto ? Number(busquedaMonto) : null;
                const filtrados = montoFiltro
                  ? historialRapido.filter((v) => Math.abs(Number(v.total) - montoFiltro) < 50)
                  : historialRapido;
                if (filtrados.length === 0) {
                  return <div className="text-center sunmi-pos-muted py-2">No hay resultados</div>;
                }
                return filtrados.map((v) => (
                  <div key={v.id} className="flex items-center justify-between gap-2 sunmi-surface-soft px-2 py-1 rounded">
                    <span className="sunmi-pos-muted">
                      {horaAR(v.fecha)}
                    </span>
                    <span className="font-medium sunmi-pos-text-accent">
                      ${Number(v.total).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    </span>
                    <span className="sunmi-pos-muted">#{v.numero}</span>
                    <button
                      onClick={async () => {
                        const { default: imprimirTicketTermico } = await import(
                          "@/lib/pos-ventas/imprimirTicketTermico"
                        );
                        imprimirTicketTermico({
                          numero: v.numero,
                          fecha: v.fecha,
                          items: (v.detalles || []).map((d) => ({
                            nombre: d.nombre,
                            precio: Number(d.precio),
                            cantidad: d.cantidad,
                          })),
                          subtotal: Number(v.subtotal),
                          descuento: Number(v.descuento),
                          total: Number(v.total),
                          formaPago: v.formaPago,
                          vendedor: v.vendedor?.nombre || "-",
                          localNombre,
                        });
                      }}
                      className="text-[10px] sunmi-pos-btn-secondary px-2 py-0.5 rounded"
                    >
                      Reimprimir
                    </button>
                  </div>
                ));
              })()}
            </div>
          </div>
        )}

        {/* Layout POS: izquierda ~60% (buscador+carrito) | derecha ~40% (pago) */}
        <div className="flex-1 flex flex-col lg:flex-row gap-2 lg:gap-3 min-h-0">
          {/* Izquierda: Buscador + Carrito */}
          <div className="flex flex-col gap-2 lg:gap-3 lg:flex-[3] min-h-0">
            <BuscadorProductos
              localId={localActual}
              clienteId={state.clienteSeleccionado?.id ?? null}
              onAgregar={handleAgregar}
              esDeposito={contexto?.esDeposito === true}
              mostrarStock={mostrarStockPos}
              avisarNoEncontrado
              conSueltos
              escaneoBloqueado={Boolean(state.modalEfectivo)}
            />
            <div className="flex-1 min-h-0 lg:overflow-auto">
              <CarritoVenta
                items={state.carrito}
                onCantidadChange={handleCantidadChange}
                onEliminar={handleEliminar}
                onLimpiar={handleLimpiar}
                subtotal={subtotal}
                descuento={state.descuento}
                descuentoInfo={state.descuentoInfo}
                onAbrirDescuento={handleAbrirDescuento}
                clienteSeleccionado={state.clienteSeleccionado}
                onAbrirCliente={handleAbrirPickerCliente}
                esDeposito={contexto?.esDeposito === true}
                onModoVentaChange={handleModoVentaChange}
                mostrarStock={mostrarStockPos}
              />
            </div>
          </div>

          {/* Derecha: Panel de pago */}
          <div className="lg:flex-[2] lg:min-w-[360px] lg:max-w-[520px] shrink-0">
            {/* ── EL TOTAL CAMBIÓ ENTRE QUE SE MOSTRÓ Y SE QUISO COBRAR ──────
                No se registró ninguna venta. El cajero ve los dos números y
                vuelve a apretar el medio: no hay reintento automático, porque
                cobrar un importe que nadie miró es justo lo que esto evita. */}
            {refrescoDeTotal && (
              <div className="mb-2 px-3 py-2 rounded-lg text-xs text-center sunmi-pos-text-danger"
                style={{ background: "color-mix(in srgb, var(--pos-danger) 12%, transparent)" }}>
                <div className="font-bold">La venta NO se registró: el total cambió.</div>
                <div className="mt-1">
                  La pantalla mostraba <b className="tabular-nums">${Number(refrescoDeTotal.totalPantalla).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>
                  {" y ahora corresponde "}
                  <b className="tabular-nums">${Number(refrescoDeTotal.totalEsperado).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>.
                </div>
                <div className="mt-1">Confirmá el importe con el cliente y volvé a elegir el medio.</div>
              </div>
            )}

            <FormaPago
              subtotal={subtotal}
              descuento={state.descuento}
              descuentoPorPuntos={state.descuentoPorPuntos}
              formaPago={state.formaPago}
              onFormaPagoChange={handleFormaPagoChange}
              onCobrar={stableHandleCobrar}
              cobrando={state.cobrando}
              disabled={state.carrito.length === 0}
              offlineMode={offlineMode}
              queueLength={queueLength}
              onProcesarCola={procesarCola}
              procesandoCola={procesandoCola}
              comisiones={comisiones}
              clienteSeleccionado={state.clienteSeleccionado}
              minEfectivoServicios={minEfectivoServicios}
              previewPorMedio={previewPorMedio}
              previewPorOpcion={previewPorOpcion}
              recargosPorMedio={recargosPorMedio}
              hayOfertaSoloEfectivo={hayOfertaSoloEfectivo}
              mediosCobro={mediosCobro}
            />
            {/* Mensaje offline */}
            {offlineMode && (
              <div className="mt-2 text-[10px] sunmi-pos-text-accent text-center px-2 py-1 sunmi-pos-panel rounded">
                Sin conexión: las ventas en efectivo se guardan en este equipo y se sincronizan solas cuando vuelve internet.
              </div>
            )}
          </div>
        </div>

        {/* Shortcuts ayuda - solo desktop */}
        <div className="hidden lg:block text-[10px] sunmi-pos-muted text-center shrink-0">
          F1: Buscar | F2: Efectivo | F3: MP | F4: Debito | F5: Credito | F6: Fiado | F10: Cobrar
        </div>
      </div>

      {/* Picker cliente full-screen */}
      {mostrarPickerCliente && (
        <ClientePickerFullscreen
          localId={localActual}
          onSeleccionar={handleSeleccionarCliente}
          onCerrar={() => setMostrarPickerCliente(false)}
        />
      )}

      {/* Modal descuento */}
      {state.modalDescuento && (
        <ModalDescuento
          subtotal={subtotal}
          descuentoActual={state.descuentoInfo}
          onAplicar={handleAplicarDescuento}
          onQuitar={handleQuitarDescuento}
          onCancelar={() => dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalDescuento" } })}
        />
      )}

      {/* Modal canje puntos */}
      {state.modalCanjePuntos && state.clienteSeleccionado && (
        <ModalCanjePuntos
          saldo={state.saldoPuntos}
          pesoPorPunto={puntosConfig?.redencionJson?.pesoPorPunto || 0}
          canjeActual={state.puntosCanje}
          onCanjear={(pts) => {
            // Solo actualizar estado local, el canje se hará dentro de la transacción de venta.
            // La fórmula es la MISMA que usa el servidor para verificar: si acá se
            // calculara distinto, el cobro se rechazaría. Ver lib/pos-ventas/puntos.js.
            const pesoPorPunto = puntosConfig?.redencionJson?.pesoPorPunto || 0;
            const descuentoCalc = descuentoPorPuntos(pts, pesoPorPunto);
            // Estimar saldo nuevo (sin confirmar, se validará en backend)
            const nuevoSaldo = Math.max(0, state.saldoPuntos - pts);
            dispatch({
              type: ActionTypes.SET_PUNTOS,
              payload: {
                puntosCanje: pts,
                descuentoPorPuntos: descuentoCalc,
                saldoPuntos: nuevoSaldo,
              },
            });
          }}
          onQuitar={() => {
            dispatch({ type: ActionTypes.REMOVE_PUNTOS });
          }}
          onCancelar={() => dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalCanjePuntos" } })}
        />
      )}

      {/* Modal pago efectivo */}
      {state.modalEfectivo && (
        <ModalPagoEfectivo
          total={state.modalEfectivo.montoEfectivo ?? state.modalEfectivo.total}
          etiquetaMonto={state.modalEfectivo.montoEfectivo != null ? "Efectivo a cubrir" : "Total a cobrar"}
          onConfirmar={handleConfirmarEfectivo}
          onCancelar={() => dispatch({ type: ActionTypes.CLOSE_MODAL, payload: { modal: "modalEfectivo" } })}
        />
      )}

      {/* Modal ticket post-venta */}
      {state.modalTicket && (
        <ModalTicket
          venta={state.modalTicket}
          onOpcion={handleOpcionTicket}
          onCerrar={handleCerrarTicket}
        />
      )}

      {/* Modal ticket offline */}
      {ultimoTicketOffline && (
        <ModalTicketOffline
          ticket={ultimoTicketOffline}
          onCerrar={() => setUltimoTicketOffline(null)}
        />
      )}

      {/* Modal pendientes offline */}
      <ModalPendientesOffline
        open={mostrarPendientesOffline}
        onClose={() => setMostrarPendientesOffline(false)}
        queue={colaOffline.ok ? colaOffline.items : []}
        localId={localActual}
        colaIlegible={!colaOffline.ok}
        colasApartadas={colasIlegibles.length}
        onImprimir={handleImprimirPendiente}
        onEliminar={handleEliminarPendiente}
        onProcesarCola={procesarCola}
        puedeProcesar={!offlineMode && queueLength > 0}
        procesandoCola={procesandoCola}
      />

      {/* Modal historial */}
      {mostrarHistorial && (
        <HistorialDia
          localId={localActual}
          puedeVerTodosCajeros={esAdminPos || permisosPos.includes("turnos.ver_todos")}
          onCerrar={() => setMostrarHistorial(false)}
          onReimprimir={async (venta) => {
            const { default: imprimirTicketTermico } = await import(
              "@/lib/pos-ventas/imprimirTicketTermico"
            );
            imprimirTicketTermico({
              ...venta,
              vendedor: me?.nombre || "-",
              localNombre,
            });
          }}
        />
      )}

      {/* Modal movimiento de caja */}
      {/* Modal peso kg */}
      {productoKgPendiente && (
        <ModalPesoKg
          producto={productoKgPendiente}
          onConfirmar={({ cantidad: cantidadKg, subtotalFijado }) => {
            setPreviousCarrito([...state.carrito]);
            dispatch({
              type: ActionTypes.ADD_ITEM,
              payload: {
                producto: productoKgPendiente,
                cantidadInicial: cantidadKg,
                // Cargado POR PRECIO: el importe tecleado manda sobre el peso.
                subtotalFijado,
              },
            });
            // Aviso de stock bajo (kg), con la misma condición que el de unidades.
            if (mostrarStockPos) {
              const enCarrito = state.carrito.find((i) => i.productoBaseId === productoKgPendiente.productoBaseId);
              const cantResultante = (enCarrito ? enCarrito.cantidad : 0) + cantidadKg;
              const stockKg = productoKgPendiente.stock ?? Infinity;
              if (stockKg !== Infinity && cantResultante >= stockKg) {
                showError(`Stock bajo: "${productoKgPendiente.nombre}" tiene ${stockKg} kg en stock`);
              }
            }
            setProductoKgPendiente(null);
            volverAlBuscador();
          }}
          onCancelar={() => setProductoKgPendiente(null)}
        />
      )}

      {/* Modal importe de servicio (carga de colectivo / carga virtual) */}
      {servicioPendiente && (
        <ModalImporteServicio
          producto={servicioPendiente}
          onConfirmar={handleConfirmarServicio}
          onCancelar={() => setServicioPendiente(null)}
        />
      )}

      {mostrarPagar && turnoActual && (
        <ModalPagar
          turnoId={turnoActual.id}
          // El consumo del personal busca productos con el buscador del POS.
          localId={localActual}
          esDeposito={contexto?.esDeposito === true}
          onClose={() => setMostrarPagar(false)}
          onPagado={({ errorFoto, consumo }) => {
            if (consumo) showSuccess("Consumo registrado");
            else if (errorFoto) showError(`Pago registrado. La foto no se subió: ${errorFoto}`);
            else showSuccess("Pago registrado");
            // Un pago cambia el esperado: se refresca el estado.
            arqueo.refrescar();
          }}
        />
      )}

      {mostrarCajaMovimiento && turnoActual && (
        <ModalCajaMovimiento
          turnoId={turnoActual.id}
          onClose={() => setMostrarCajaMovimiento(false)}
          onSuccess={(item) => {
            showSuccess(`${item.tipo === "INGRESO" ? "Ingreso" : "Retiro"} de $${Number(item.monto).toLocaleString("es-AR", { minimumFractionDigits: 2 })} registrado`);
            // Un movimiento cambia el esperado: se refresca el estado.
            arqueo.refrescar();
          }}
        />
      )}

      {/* Ni el arqueo, ni el retiro, ni el cierre se abren ya como modal desde
          el POS.

          El retiro vive en /modulos/pos-ventas/retiros/nuevo y el cierre en
          /modulos/pos-ventas/cierres: contar un cajón lleva minutos y en un
          modal el cajero no podía salir a cobrar sin perder el conteo. El
          carrito persiste por local y usuario, así que ir y volver es seguro.

          El cierre agrega algo que el modal no podía dar: al cortar, ESTA
          pestaña suelta el turno y vuelve al ingreso de operario, así que el
          relevo empieza a vender mientras el saliente cuenta. Ver
          `soltarTurnoCortado` y lib/caja/senalCierre.js.

          ModalCierreTurno.jsx y /api/pos-ventas/turnos/cerrar siguen en el
          repositorio como vía administrativa acotada. El endpoint rechaza
          cualquier turno con corte tomado, así que no puede competir con este
          flujo ni cerrar por atrás una caja congelada. */}

      {/* Modal confirmación (reemplazo de confirm()) */}
      {mostrarEnEspera && (
        <HojaVentasEnEspera
          local={localNombre}
          ventas={ventasEnEspera}
          trabajando={trabajandoEnEspera}
          onCerrar={cerrarVentasEnEspera}
          onRetomar={handleRetomarVentaEnEspera}
          onDescartar={handleDescartarVentaEnEspera}
        />
      )}

      {state.modalConfirmacion && (
        <ModalConfirmacion
          open={true}
          mensaje={state.modalConfirmacion.mensaje}
          onConfirmar={state.modalConfirmacion.onConfirmar}
          onCancelar={state.modalConfirmacion.onCancelar}
        />
      )}
    </div>
  );
}

/**
 * Manda a la apertura nueva.
 *
 * Se navega en vez de renderizar la pantalla acá adentro porque el POS ya tiene
 * mucho estado propio —carrito, cola offline, arqueo— y montar la apertura
 * dentro de este componente la ataría a todo eso. Con una ruta propia, la
 * apertura se puede abrir directo, recargar y volver, y el POS no tiene que
 * saber nada de cambios pendientes.
 *
 * El `replace` es deliberado: si fuera `push`, el botón Atrás devolvería a un POS
 * sin turno que volvería a redirigir, y el usuario quedaría preso del rebote.
 */
function RedirigirAApertura({ router }) {
  useEffect(() => {
    router.replace("/modulos/pos-ventas/aperturas");
  }, [router]);

  return (
    <div className="sunmi-bg w-full min-h-full flex items-center justify-center p-4">
      <p className="text-sm sunmi-text-muted">Abriendo caja…</p>
    </div>
  );
}
