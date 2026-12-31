"use client";

import { useState, useEffect, useMemo, useRef, useCallback, use } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { fechaHoraAR } from "@/lib/fechas/formatearFechaHora";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiHeader from "@/components/sunmi/SunmiHeader";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiPanel from "@/components/sunmi/SunmiPanel";
import SunmiTable from "@/components/sunmi/SunmiTable";
import SunmiTableRow from "@/components/sunmi/SunmiTableRow";
import { showError } from "@/components/sunmi/SunmiToast";
import PanelComprobantes from "@/components/comprobantes/PanelComprobantes";
import ListaDeLaFactura from "@/components/compras-proveedor/ListaDeLaFactura";
import CorregirComprobante from "@/components/compras-proveedor/CorregirComprobante";
import PropuestaEnLaRecepcion from "@/components/compras-proveedor/PropuestaEnLaRecepcion";
import ConfirmarConNumeros from "@/components/compras-proveedor/ConfirmarConNumeros";
import { sePuedeAnular, textoDeAnular } from "@/lib/compras-proveedor/anularPedido";
import HojaCorregirLinea from "@/components/compras-proveedor/HojaCorregirLinea";
import HojaCerrarRecepcion from "@/components/compras-proveedor/HojaCerrarRecepcion";
import HojaDividirRenglon from "@/components/compras-proveedor/HojaDividirRenglon";
import {
  partesGuardadas,
  pedidoDeDeshacer,
  textoDeSinProductoDelChat,
  textoDeSurtidoSinDividir,
} from "@/lib/compras-proveedor/recepcion/renglonDividido";
import PedidoRecibido from "@/components/compras-proveedor/PedidoRecibido";
import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";
import { reemplazarFilas, tocarCoincide } from "@/lib/compras-proveedor/recepcion/tocarCoincide";
import { hayQuePedirLaConciliacion } from "@/lib/compras-proveedor/papelDelPedido";
import {
  totalImpresoDeLasFacturas,
  filaSinPapel,
  claveDeFila,
} from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import {
  LLEGADA,
  cantidadSinPapel,
  costosQueNoSeTocan,
  kilosAlAbrirElPedido,
  kilosDelCierre,
  laContoAlguien,
  laLineaEntera,
  llegaronSinPapel,
  loContadoDelCierre,
  renglonesDeLaLinea,
  sueltasDelCierre,
} from "@/lib/compras-proveedor/cierreDeRecepcion";
import { filasConLoContado } from "@/lib/compras-proveedor/recepcion/loContadoALaVista";
import ProductosSinBoleta from "@/components/compras-proveedor/ProductosSinBoleta";
import TarjetaContextoDelPedido from "@/components/compras-proveedor/TarjetaContextoDelPedido";
import BloqueDeLaFactura, { TEXTO_TENGO_LA_FACTURA } from "@/components/compras-proveedor/BloqueDeLaFactura";
import RecepcionDeEscritorio from "@/components/compras-proveedor/RecepcionDeEscritorio";
import { filaRevisada, sumaDeLosTotales } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import {
  anotarEnLaBase,
  loGuardado,
  loQueCambioEnLaBase,
  relojDeGuardados,
  sinLoViejo,
} from "@/lib/compras-proveedor/recepcion/loQueCambioEnLaBase";
import { formatearMoneda } from "@/lib/moneda";

import { useUser } from "@/app/context/UserContext";
import { PERMISO_REGISTRAR_PAGOS } from "@/lib/finanzas/pagosProveedores";
import { urlDeCuentaPorPagar } from "@/lib/finanzas/contextoFinanzas";
import { useAccionDePagina, useTituloDePagina } from "@/app/context/AccionDePaginaContext";
import { useDesdeMd, useEntraElPanel } from "@/lib/layout/useEsEscritorio";
import { consultaDelPedido, rutaDeVueltaARecibir } from "@/lib/compras-proveedor/volverARecibir";
import useContextoActivo from "@/hooks/useContextoActivo";
// Esta pantalla ya no importa `avisoCostoLinea`: el contador que lo usaba
// comparaba lo pedido contra el catálogo, que es la pregunta de cuando se arma el
// pedido y no la de cuando llega. El módulo sigue igual y lo usa `/nueva`.
import SinPermisos from "@/components/auth/SinPermisos";
import useAccionesEnvioPedido from "@/hooks/useAccionesEnvioPedido";
// Sólo `subtotalLinea`: `permiteToggleUnidad` y `unidadDisplay` los usaba el
// editor de borrador que se borró. Los dos siguen vivos en el módulo y los usan
// `/nueva` y `CarritoPedido`, así que no se tocaron ahí.
import { subtotalLinea } from "@/lib/compras-proveedor/calculoPedido";
import {
  CLAVE_RECEPCION_EN_CURSO,
  serializarRecepcionEnCurso,
  deserializarRecepcionEnCurso,
  linkEditarProducto,
  ORIGENES,
} from "@/lib/compras-proveedor/retornoPedido";

const ESTADO_BADGE = {
  BORRADOR: "sunmi-badge-muted",
  CONFIRMADO: "sunmi-badge-accent",
  ENVIADO: "sunmi-badge-link",
  RECIBIDO: "sunmi-badge-success",
  ANULADO: "sunmi-badge-danger",
};

function formatFecha(f) {
  // Zona de Argentina y 24 horas: ver `lib/fechas/formatearFechaHora.js`. El año
  // pasa de dos dígitos a cuatro, que es el formato del resto del sistema.
  return fechaHoraAR(f, { vacio: "-" });
}

export default function DetallePedidoProveedorPage({ params }) {
  const { id } = use(params);
  const router = useRouter();

  const { perfil } = useUser();
  // `contexto` vuelve: el lápiz a editar producto de la recepción sin factura
  // necesita la ubicación para armar el link que sabe volver. Los otros dos son
  // para el corte de "elegí una ubicación" de más abajo.
  const { contexto, loading: loadingCtx, needsContexto } = useContextoActivo();

  const [pedido, setPedido] = useState(null);
  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);

  // ── "LLEGÓ SIN FACTURA": LA SALIDA SECUNDARIA DEL ESTADO 1 ──────────────
  //
  // Mientras no hay ningún comprobante, la pantalla ofrece sacarle una foto a
  // la factura. Si no hay factura, esto abre LA MISMA recepción que con papel
  // —la lista, la tarjeta y las dos hojas— con las líneas del pedido como
  // filas. La recepción es una sola para todo caso: sin factura es la misma
  // pantalla sin papel, no otra.
  //
  // Antes destapaba una pantalla vieja y aparte —"Detalle (N productos)" con
  // tarjetas escritas a mano y un botón con `confirm()`— que NO PODÍA RECIBIR:
  // ese botón mandaba el cierre sin el total a pagar, la ruta contestaba 400
  // pidiéndolo, y el motivo iba a parar a una hoja que en esa rama no estaba
  // montada. El botón parecía no hacer nada.
  const [sinFactura, setSinFactura] = useState(false);
  // Cuántos comprobantes tiene el pedido. Lo avisa `PanelComprobantes`, que es
  // el que los carga: la pantalla no pide la misma lista por su cuenta.
  const [hayComprobantes, setHayComprobantes] = useState(0);
  // ── LOS QUE NO CERRARON, PARA PODER ARREGLARLOS ANTES DE CONCILIAR ────
  //
  // Un comprobante MAL_LEIDO no propone ningún costo, así que la conciliación
  // de abajo queda trabada hasta que cierre. La lista la avisa
  // `PanelComprobantes`, que ya la tiene cargada.
  const [malLeidos, setMalLeidos] = useState([]);
  // Cómo están los papeles —id, estado y hora de lectura de cada uno—. Leer
  // una factura no cambia CUÁNTAS hay, y la conciliación se pedía solo por la
  // cantidad: quedaba la de antes de leer, con cero renglones (#298).
  const [firmaDeLosPapeles, setFirmaDeLosPapeles] = useState("");

  // ── LA FACTURA LEÍDA, CON SUS LÍNEAS EN EL ORDEN DEL PAPEL ─────────────
  //
  // Sale del endpoint de conciliación, que es el que ya cruza cada línea contra
  // la del pedido, decide el vínculo y analiza el precio. La pantalla no
  // recalcula nada: pide y muestra.
  //
  // Vale para el estado del pedido con el que se pidió (2026-12-31): al recibir,
  // la de antes de recibir se veía un instante en el pedido recibido, con "no se
  // contó" y $0,00. Hasta tener la nueva no hay ninguna, y se ve cargando.
  const [conciliacionLeida, setConciliacion] = useState(null);
  const conciliacion = conciliacionLeida?.delEstado === pedido?.estado ? conciliacionLeida : null;
  // Se pidió la conciliación y no se pudo. Es un estado propio y no la ausencia
  // de datos: sin él, "no se pudo saber" y "no hay papel" son el mismo null.
  const [falloLaConciliacion, setFalloLaConciliacion] = useState(false);
  // ── ESTE PEDIDO NACIÓ DE UNA FACTURA ───────────────────────────────────
  //
  // Nadie pidió nada: llegó mercadería y el pedido se armó con lo que el papel
  // dice. Tres cosas de la pantalla cambian por eso, y están decididas: no se
  // muestra "Pediste", no existe el bloque de lo que el papel no trajo, y la
  // hoja de cierre no pregunta por él.
  //
  // Es una columna del pedido y no algo que se deduzca acá: "no tiene líneas
  // pedidas" también es cierto en un pedido normal recién creado.
  const sinPedidoPrevio = pedido?.nacidoDeFactura === true;
  // ── VA ACÁ ARRIBA, Y NO AL LADO DE LO QUE LA USA ───────────────────────
  //
  // Se incrementa cuando algo cambió del lado del servidor —vincular, aceptar
  // un precio— y hay que volver a pedir la conciliación.
  //
  // Estaba declarada 19 líneas DESPUÉS del `useEffect` que la nombra en su
  // arreglo de dependencias. Un `const` no existe antes de su declaración: el
  // arreglo se evalúa en cada render y tiraba `Cannot access ... before
  // initialization`, o sea que la pantalla reventaba al abrirse. El build
  // compila igual —es un error de ejecución, no de sintaxis— y ningún candado
  // lo ve, porque ninguno monta esta pantalla.
  const [recargarConciliacion, setRecargarConciliacion] = useState(0);
  // Cuántos productos traen los papeles, avisado por el panel de comprobantes.
  const [productosDelPapel, setProductosDelPapel] = useState(null);
  // Los ids de las facturas en el orden en que el panel las numera: la tabla de
  // la computadora las nombra igual.
  const [ordenDeFacturas, setOrdenDeFacturas] = useState([]);
  // La lista de comprobantes del panel, cuando una corrección le cambia el
  // estado a un papel ("no cierra" → "cierra") sin pasar por el panel.
  const [recargarPapeles, setRecargarPapeles] = useState(0);
  const [lineaACorregir, setLineaACorregir] = useState(null);
  // La hoja "Dividir renglón": `{ lineaId, fila, partesIniciales }`, o null.
  const [dividiendo, setDividiendo] = useState(null);
  const [deshaciendoDivision, setDeshaciendoDivision] = useState(false);
  // Lo que contestó el motor si no se pudo deshacer: a la vista, sobre la lista.
  const [falloDeLaDivision, setFalloDeLaDivision] = useState(null);
  // La línea en la que la hoja sigue abierta después de crear desde la lista.
  const [seguirEnLaLinea, setSeguirEnLaLinea] = useState(null);
  // La línea abierta que cambió en la base sin cerrarse —se guardó lo que dice
  // el papel, se deshizo «No vino», se le quitó el producto—: `{ clave, desde }`,
  // con la conciliación de antes. La próxima la vuelve a abrir como quedó.
  const [refrescarLinea, setRefrescarLinea] = useState(null);
  const noEsperarLaLinea = () => {
    setSeguirEnLaLinea(null);
    setRefrescarLinea(null);
  };
  // La hoja que se abre antes de cerrar: pregunta por las líneas que ningún
  // comprobante trajo y dice qué queda a medias.
  const [cerrandoRecepcion, setCerrandoRecepcion] = useState(false);
  // Por qué no entró el cierre, en castellano y a la vista. Se limpia al volver
  // a intentar: un motivo viejo al lado de un botón que acaba de andar miente.
  const [motivoDelFallo, setMotivoDelFallo] = useState(null);
  // La confirmación de «Anular pedido» desde la recepción, y lo que contestó el
  // servidor si no se pudo: se dice adentro de la hoja, donde se tocó.
  const [anulando, setAnulando] = useState(false);
  const [errorAlAnular, setErrorAlAnular] = useState(null);

  // El primer comprobante con líneas leídas. Con varios, se muestra el primero:
  // el caso de dos facturas en un mismo pedido existe y se resuelve en la tanda
  // del cierre, no acá — mostrar dos listas encadenadas sin decir cuál es cuál
  // sería peor que mostrar una.
  // ── LA FORMA SALE DEL ENDPOINT, NO DE LA MEMORIA ───────────────────────
  //
  // Acá se leía `g.lineas` y el comprobante como si el grupo fuera plano. El
  // endpoint devuelve otra cosa: `{ tipo, comprobante: {...}, filas: [...] }`.
  // O sea que la lista NUNCA se dibujaba, ni con un comprobante perfecto —y el
  // síntoma se leía como "SIN_TOTAL no deja conciliar", que era una causa
  // equivocada para un defecto real. Medido sobre el pedido 232: el endpoint ya
  // devolvía sus 15 filas.
  // ── Y CON VARIAS FACTURAS SE MUESTRAN TODAS, QUE ERA LA DEUDA ──────────
  //
  // Acá se tomaba el PRIMER grupo con líneas y se ignoraban los demás, con el
  // caso de las varias facturas anotado como pendiente. Un pedido de Arcor de
  // 50 productos llega con cuatro o cinco facturas, así que esa pantalla
  // mostraba los renglones de una sola y comparaba el pedido entero contra
  // ella: todo lo que venía en las otras aparecía como no llegado.
  //
  // La conciliación es del PEDIDO contra TODAS las facturas juntas —un producto
  // puede venir en una sola o repartido entre varias—, así que los renglones se
  // concatenan en orden de factura. El endpoint ya devolvía todos los grupos.
  const gruposConFilas = useMemo(
    () => (conciliacion?.grupos || []).filter((g) => (g.filas || []).length > 0),
    [conciliacion]
  );
  const grupoActivo = gruposConFilas[0] || null;
  const comprobanteActivo = grupoActivo?.comprobante || null;
  const filasDeFactura = useMemo(
    () => gruposConFilas.flatMap((g) => g.filas || []),
    [gruposConFilas]
  );

  // ── EL TOTAL IMPRESO, SUMADO SOBRE TODAS LAS FACTURAS ──────────────────
  //
  // "Te facturó Arcor" tiene que decir lo que facturó Arcor por este pedido, y
  // eso son las cuatro facturas sumadas. Se suman SOLO las que traen total
  // impreso; si ninguna lo trae —remitos— queda en null y las dos pantallas
  // caen a la suma de lo comparable, que es lo que ya hacían.
  //
  // Una factura sin total impreso entre otras que sí lo tienen deja la suma
  // corta, y eso es correcto: es lo que hay impreso. Decir lo contrario sería
  // mezclar un total leído con una suma calculada en el mismo número.
  const totalDeLasFacturas = useMemo(
    () => totalImpresoDeLasFacturas(conciliacion?.grupos),
    [conciliacion]
  );

  // ── RECIBIENDO, EL TÍTULO Y EL VOLVER LOS PONE EL SHELL ────────────────
  //
  // La pantalla decía "Compras" arriba y abajo "PEDIDO #237" en una cinta
  // naranja del tamaño de un botón que no es un botón. Dos encabezados, y el
  // segundo gritando. Ahora el shell dice "Recibir pedido" y lleva el Volver a
  // su derecha, que es donde está en las otras 33 pantallas.
  //
  // Solo en ENVIADO: los otros estados de esta ruta son de consulta y siguen
  // con su encabezado propio, que esta tanda no toca.
  const enRecepcion = pedido?.estado === "ENVIADO";
  // En la computadora (desde 768 px) la composición es otra: ver
  // `RecepcionDeEscritorio` y, ya recibido, la de `PedidoRecibido`.
  const desdeMd = useDesdeMd() === true;
  const conPanel = useEntraElPanel() === true;
  // ── Y UN PEDIDO CERRADO TAMBIÉN LLEVA EL VOLVER EN EL SHELL ───────────
  //
  // Su pantalla ya no dibuja el encabezado viejo —el que traía su propio
  // Volver— así que sin esto quedaba sin salida. Va al listado de compras y no
  // a la bandeja de recepción: de un pedido ya recibido no se vuelve a recibir.
  // Una recepción anulada se sigue viendo con esa pantalla (2026-12-07), y
  // lleva el mismo Volver.
  const yaRecibido = pedido?.estado === "RECIBIDO" || Boolean(pedido?.recepcionAnuladaEn);
  const tituloDeEscritorio = enRecepcion ? "Recibir mercadería" : yaRecibido ? "Pedido recibido" : null;
  useTituloDePagina(desdeMd ? tituloDeEscritorio : enRecepcion ? "Recibir pedido" : null);
  // La vuelta a la lista lleva el período y la búsqueda que trajo la URL. En el
  // celular la URL no trae nada y es la ruta pelada.
  //
  // Ya recibido, si se entró desde Recibir mercadería se vuelve ahí —la URL lo
  // dice—; si no, al listado de compras.
  const rutaDeRecibir = rutaDeVueltaARecibir(useSearchParams());
  const consultaDeEstePedido = consultaDelPedido(useSearchParams());
  const destinoDelVolver =
    enRecepcion || (yaRecibido && consultaDeEstePedido)
      ? rutaDeRecibir
      : yaRecibido
        ? "/modulos/compras-proveedor"
        : null;
  useAccionDePagina(
    () => (destinoDelVolver ? <SunmiBackButton href={destinoDelVolver} /> : null),
    [destinoDelVolver]
  );
  // La fila del shell que dibuja ese Volver es solo del celular: desde 768 px
  // va el mismo botón adentro de la tarjeta de arriba.
  const volverDeEscritorio = destinoDelVolver ? <SunmiBackButton href={destinoDelVolver} /> : null;

  // Para recepción: cantidades recibidas editables
  const [recibidos, setRecibidos] = useState({});
  const [kgRecibidos, setKgRecibidos] = useState({});

  // ── LA RECEPCIÓN A MEDIO CARGAR SOBREVIVE A SALIR DE LA PANTALLA ────────
  //
  // Las cantidades contadas vivían SOLO en el estado de React y se escribían
  // recién al tocar "Recibir mercadería". Cargar cuarenta líneas y que se
  // recargue la página eran cuarenta líneas de vuelta a contar.
  //
  // Es el mismo defecto que tenía el pedido en armado y se arregla con el mismo
  // mecanismo: el serializador vive en `retornoPedido.js`, al lado del otro, y
  // acá hay un solo par guardar/limpiar que usan todos los caminos.
  const guardarRecepcion = useCallback((pid, rec, kg, sinFac = false, contado = {}) => {
    try {
      const enCurso = serializarRecepcionEnCurso({
        pedidoId: pid,
        recibidos: rec,
        kgRecibidos: kg,
        sinFactura: sinFac,
        ...contado,
      });
      if (enCurso) sessionStorage.setItem(CLAVE_RECEPCION_EN_CURSO, JSON.stringify(enCurso));
      else sessionStorage.removeItem(CLAVE_RECEPCION_EN_CURSO);
    } catch {
      // Sin almacenamiento la carga no sobrevive, pero la pantalla sigue
      // andando: es preferible a romper la recepción.
    }
  }, []);

  const limpiarRecepcion = useCallback(() => {
    try {
      sessionStorage.removeItem(CLAVE_RECEPCION_EN_CURSO);
    } catch {}
  }, []);

  // ── SE LEE UNA SOLA VEZ, EN EL PRIMER RENDER, Y VIVE EN MEMORIA ─────────
  //
  // Es la carrera que apareció en la pantalla del pedido y que acá pasaría
  // igual: el efecto que guarda dispara con los mapas vacíos, escribe "nada" y
  // BORRA la clave, y lo hace antes de que `cargar()` termine de traer el
  // pedido, que es cuando recién se puede restaurar. Leyendo el
  // `sessionStorage` ahí, lo guardado ya no está.
  const recepcionAlAbrir = useRef(null);
  // Los kilos que se pusieron solos al abrir (estimación por pieza): no pisan
  // los kilos del papel al cerrar. Ver `kilosDelCierre` (#1079).
  const kilosPorDefecto = useRef({});
  if (recepcionAlAbrir.current === null) {
    try {
      recepcionAlAbrir.current =
        typeof window === "undefined"
          ? false
          : deserializarRecepcionEnCurso(sessionStorage.getItem(CLAVE_RECEPCION_EN_CURSO)) || false;
    } catch {
      recepcionAlAbrir.current = false;
    }
  }

  // Costos editables por ítem (en recepción Y en borrador)
  const [costos, setCostos] = useState({});

  // Edición en BORRADOR: cantidad pedida y unidad por línea
  const [cantidadesEdit, setCantidadesEdit] = useState({});
  const [unidadesEdit, setUnidadesEdit] = useState({});

  // Buscar producto extra (recepción)
  const [extraSearch, setExtraSearch] = useState("");
  const [extraResults, setExtraResults] = useState([]);
  const [extraLoading, setExtraLoading] = useState(false);
  const [extraAdding, setExtraAdding] = useState(null);
  // En la computadora el buscador va en una ventana.
  const [agregandoExtra, setAgregandoExtra] = useState(false);

  // Factura (totalFactura es computed, no editable). El total real ya no se
  // guarda acá: es la deuda con el proveedor y la resuelve el cierre.
  const [nroFactura, setNroFactura] = useState("");
  // La cuenta por pagar que nació al cerrar, ya resuelta por el servidor.
  const [cuentaPorPagar, setCuentaPorPagar] = useState(null);
  const [pagoParcial, setPagoParcial] = useState(false);
  // La ubicación dueña del pedido: la que debe la compra y de la que sale el
  // pago inicial. La resuelve el servidor con `ownerLocalIdDePedido`.
  const [ubicacionDuena, setUbicacionDuena] = useState(null);
  // La recepción anulada, con quién, cuándo y por qué (del servidor), o null.
  const [anulacionDeLaRecepcion, setAnulacionDeLaRecepcion] = useState(null);
  const [fechaFactura, setFechaFactura] = useState("");

  // ── `porDetras`: RELEER EL PEDIDO SIN TIRAR LA PANTALLA (2026-11-15) ────
  //
  // Con `loading` la página entera devuelve "Cargando...": la lista se
  // desmonta y el operario pierde el lugar. Y lo de abajo vuelve a arrancar las
  // cantidades de la pantalla desde el servidor, encima de lo que se está
  // contando y todavía no se guardó. Después de agregar al pedido lo que vino
  // en el papel (Globo Rojo, BICARBONATO) solo hace falta el pedido nuevo —la
  // cantidad de ítems y el total del encabezado—, así que se relee por detrás
  // y no se toca nada más: lo del renglón ya lo dejó la hoja en la pantalla.
  //
  // ── `completar`: Y TOMAR LO QUE EN LA BASE CAMBIÓ (2026-12-30) ──────────
  //
  // Corregir el papel o agregar un producto sí cambia cantidades en la base. Se
  // compara contra lo último que ella dijo: lo nuevo o distinto entra a la
  // pantalla, y lo demás —lo contado que todavía no se guardó— queda como está.
  const delaBase = useRef({});
  // Una relectura no pisa lo que se guardó después de que salió, ni lo que ya
  // trajo una más nueva. Ver `loQueCambioEnLaBase.js`.
  const [guardados] = useState(relojDeGuardados);
  const ultimaRelectura = useRef(0);
  // Lo que se pone solo en una línea que nadie contó: lo pedido. No es un
  // conteo, salvo que alguien lo cargue. Ver `loContadoDelCierre`.
  const pedidasPorDefecto = useRef({});
  const contadasAca = useRef(new Set());
  const cargar = async ({ porDetras = false, completar = false } = {}) => {
    if (!porDetras) setLoading(true);
    const salida = guardados.salir();
    try {
      const res = await fetch(`/api/compras-proveedor/obtener?id=${id}`, {
        credentials: "include",
      });
      const data = await res.json();
      if (data.ok) {
        if (porDetras && salida < ultimaRelectura.current) return;
        setPedido(data.item);
        setCuentaPorPagar(data.cuentaPorPagar || null);
        setPagoParcial(Boolean(data.pagoParcial));
        setUbicacionDuena(data.ubicacionDuena || null);
        setAnulacionDeLaRecepcion(data.anulacionDeLaRecepcion || null);
        if (porDetras && !completar) return;
        ultimaRelectura.current = salida;
        // Inicializar recibidos con la cantidad pedida
        const rec = {};
        pedidasPorDefecto.current = {};
        for (const d of data.item.detalles || []) {
          rec[d.id] = Number(d.cantidadRecibida ?? d.cantidad);
          if (d.cantidadRecibida == null && !contadasAca.current.has(d.id)) pedidasPorDefecto.current[d.id] = rec[d.id];
        }
        // Para fiambres: los kg, con la misma función que el MCP.
        const alAbrir = kilosAlAbrirElPedido(data.item.detalles || []);
        const kgRec = alAbrir.kgRecibidos;
        kilosPorDefecto.current = alAbrir.porDefecto;

        // ── LO CORREGIDO VUELVE DE LA BASE ──────────────────────────────
        //
        // Las sueltas, las unidades que entran al stock y el motivo se
        // escriben al guardar la hoja, así que existen antes de recibir. Sin
        // leerlos acá, la pantalla vuelve vacía después de un refresco y el
        // trabajo hecho parece no haber ocurrido — y peor: el cierre vuelve a
        // DEDUCIR la escala, que es el defecto de la hamburguesa del 242.
        const sue = {};
        const fis = {};
        const mot = {};
        const costosInit = {};
        for (const d of data.item.detalles || []) {
          if (d.unidadesSueltas != null) sue[d.id] = Number(d.unidadesSueltas);
          if (d.unidadesFisicas != null) fis[d.id] = Number(d.unidadesFisicas);
          if (d.motivoPrincipal) mot[d.id] = { principal: d.motivoPrincipal, detalle: d.motivoDetalle ?? "" };
          // Costos editables (recepción Y borrador)
          const c = d.precioCosto != null ? Number(d.precioCosto) : 0;
          costosInit[d.id] = c > 0 ? c.toFixed(2) : "";
        }

        const antes = delaBase.current;
        // Copias: a estos mapas se les pone encima lo guardado en la pestaña.
        delaBase.current = {
          recibidos: { ...rec }, kgRecibidos: { ...kgRec }, sueltas: { ...sue }, fisicas: { ...fis }, motivos: { ...mot }, costos: costosInit,
        };
        if (completar) {
          const poner = {
            recibidos: setRecibidos, kgRecibidos: setKgRecibidos, sueltas: setSueltas, fisicas: setFisicas, motivos: setMotivos, costos: setCostos,
          };
          for (const [mapa, ponerlo] of Object.entries(poner)) {
            const deAntes = antes[mapa];
            const nuevo = sinLoViejo({ antes: deAntes, ahora: delaBase.current[mapa], guardadas: guardados.despuesDe(mapa, salida) });
            delaBase.current[mapa] = nuevo;
            ponerlo((prev) => loQueCambioEnLaBase({ enPantalla: prev, antes: deAntes, ahora: nuevo }));
          }
          return;
        }

        // ── LO GUARDADO PISA A LOS VALORES POR DEFECTO ──────────────────
        //
        // Los defaults de arriba son "lo pedido", que es de dónde se arranca a
        // contar. Si hay una carga a medio hacer para ESTE pedido, manda ella:
        // es trabajo que alguien hizo y que no existe en ningún otro lado.
        //
        // Se compara el `pedidoId` guardado: abrir otro pedido no restaura
        // encima las cantidades del anterior.
        const guardadaEnCurso = recepcionAlAbrir.current || null;
        recepcionAlAbrir.current = false;
        if (guardadaEnCurso && Number(guardadaEnCurso.pedidoId) === Number(data.item.id)) {
          for (const [detId, valor] of Object.entries(guardadaEnCurso.recibidos || {})) {
            if (detId in rec) rec[detId] = valor;
          }
          for (const [detId, valor] of Object.entries(guardadaEnCurso.kgRecibidos || {})) {
            if (detId in kgRec) kgRec[detId] = valor;
          }
          // Se había elegido "Llegó sin factura": se vuelve ahí y no a la foto.
          // Es la vuelta del lápiz a editar producto.
          if (guardadaEnCurso.sinFactura === true) setSinFactura(true);
          // Lo contado sin papel, que en la base no tiene dónde vivir entero:
          // las marcas, y lo que un "✓ Coincide" dejó solo en la pantalla.
          for (const [mapa, guardado] of [[sue, guardadaEnCurso.sueltas], [fis, guardadaEnCurso.fisicas], [mot, guardadaEnCurso.motivos]]) {
            for (const [detId, valor] of Object.entries(guardado || {})) {
              if (detId in rec) mapa[detId] = valor;
            }
          }
          if (guardadaEnCurso.comoElPapel) setComoElPapel(guardadaEnCurso.comoElPapel);
          if (guardadaEnCurso.revisadas) setRevisadas((prev) => ({ ...prev, ...guardadaEnCurso.revisadas }));
        }

        setRecibidos(rec);
        setKgRecibidos(kgRec);
        setSueltas(sue);
        setFisicas(fis);
        setMotivos(mot);
        setCostos(costosInit);

        // Edición en BORRADOR: cantidad pedida y unidad iniciales por línea
        const cantInit = {};
        const uniInit = {};
        for (const d of data.item.detalles || []) {
          cantInit[d.id] = String(Number(d.cantidad) || 1);
          uniInit[d.id] = d.unidad || "BULTO";
        }
        setCantidadesEdit(cantInit);
        setUnidadesEdit(uniInit);

        // Factura
        setNroFactura(data.item.nroFactura || "");
        setFechaFactura(data.item.fechaFactura ? data.item.fechaFactura.slice(0, 10) : "");
      }
    } finally {
      if (!porDetras) setLoading(false);
    }
  };

  useEffect(() => {
    if (id) cargar();
  }, [id]);

  // ── TRAER LA FACTURA LEÍDA ──────────────────────────────────────────────
  //
  // Solo si hay algún comprobante: sin papel no hay nada que conciliar y
  // pedirlo sería un viaje por nada. Se vuelve a pedir cuando cambia la
  // cantidad de comprobantes —o sea después de subir o de leer—.
  //
  // ── Y TAMBIÉN CON EL PEDIDO YA RECIBIDO ────────────────────────────────
  //
  // Antes esto era solo ENVIADO, así que un pedido cerrado no tenía de dónde
  // sacar las filas y caía en la tabla densa de escritorio: columnas apretadas,
  // el nombre cortado, y las cantidades SIN CONVERTIR —"Factura 80" donde son 8
  // bultos—, que es justo lo que la recepción arregló. Es la misma información:
  // se lee con las mismas tarjetas.
  //
  // ── Y EN RECIBIDO NO SE PREGUNTA POR EL CONTADOR DEL PANEL ─────────────
  //
  // Acá decía `hayComprobantes === 0`. Ese contador lo llena `PanelComprobantes`
  // por su callback, y en RECIBIDO ese panel NO SE MONTA: la pantalla cerrada
  // devuelve otro árbol varias decenas de líneas más abajo. O sea que el
  // contador se quedaba en 0 para siempre, la conciliación no se pedía NUNCA, y
  // la pantalla concluía "este pedido se cerró sin ningún papel" sobre el 232,
  // que tiene un comprobante leído con 15 renglones.
  //
  // La condición vive en `hayQuePedirLaConciliacion` para que sea una sola y se
  // pueda ejercer: el candado la corre con un RECIBIDO y cero avisos, que es
  // exactamente el caso que fallaba.
  // Sin factura también se pide: las filas de la recepción sin papel son las
  // líneas del pedido, y las trae este mismo endpoint en `sinComprobante`.
  // Una compra nacida de "Pagar → Proveedor" también puede cargarse a mano:
  // sus filas sin papel son lo que se agregue con "Agregar producto".
  const pidioSinFactura = sinFactura;
  useEffect(() => {
    if (
      !pedido?.id ||
      !hayQuePedirLaConciliacion({ estado: pedido.estado, hayComprobantes, sinFactura: pidioSinFactura })
    ) {
      setConciliacion(null);
      setFalloLaConciliacion(false);
      return;
    }
    let vigente = true;
    (async () => {
      try {
        const r = await fetch(`/api/compras-proveedor/conciliacion/${pedido.id}`, {
          credentials: "include",
          cache: "no-store",
        });
        const d = await r.json();
        if (!vigente) return;
        if (d?.ok) {
          setConciliacion({ ...d, delEstado: pedido.estado });
          setFalloLaConciliacion(false);
        } else {
          // ── UN ERROR QUE LA PANTALLA NO PUEDE DESCARTAR ───────────────
          //
          // Tragarlo dejaba la conciliación en null, y null se leía igual que
          // "no hay papel". Preferimos decir que no se pudo saber antes que
          // afirmar algo falso sobre lo que entró.
          setFalloLaConciliacion(true);
          noEsperarLaLinea();
        }
      } catch {
        if (!vigente) return;
        setFalloLaConciliacion(true);
        noEsperarLaLinea();
      }
    })();
    return () => {
      vigente = false;
    };
  }, [pedido?.id, pedido?.estado, hayComprobantes, firmaDeLosPapeles, pidioSinFactura, recargarConciliacion]);

  // ── LOS KILOS DEL PAPEL REEMPLAZAN A LA ESTIMACIÓN, TAMBIÉN A LA VISTA ──
  //
  // Al abrir, una línea por pieza arranca con `cantidad × peso por pieza`. Si
  // el papel la factura en kilos, esa cantidad YA eran kilos (#1079: 35,63 kg
  // mostraban 156,772). `kilosDelCierre` decide con la misma regla al cerrar;
  // esto la aplica a lo que se ve, para que nadie acepte la hoja con la
  // estimación a la vista. Lo tecleado no se toca.
  useEffect(() => {
    const filas = (conciliacion?.grupos || []).flatMap((g) => g?.filas || []);
    const porDefecto = kilosPorDefecto.current || {};
    if (!filas.length || !Object.keys(porDefecto).length) return;
    setKgRecibidos((prev) => {
      const delPapel = kilosDelCierre({ filas, kgRecibidos: prev, porDefecto });
      let cambio = false;
      const siguiente = { ...prev };
      for (const id of Object.keys(porDefecto)) {
        if (Number(prev[id]) !== Number(porDefecto[id]) || delPapel[id] == null) continue;
        if (Number(delPapel[id]) === Number(prev[id])) continue;
        siguiente[id] = delPapel[id];
        cambio = true;
      }
      return cambio ? siguiente : prev;
    });
  }, [conciliacion]);

  // ── LO QUE LA HOJA GUARDA ───────────────────────────────────────────────
  //
  // Cantidad, sueltas y motivo van al estado de la pantalla, que ya los
  // persiste en el navegador y los escribe todos juntos al recibir. No hay una
  // ruta por línea a propósito: recibir es una sola transacción que mueve
  // stock, y guardar cada línea aparte dejaría media recepción escrita si algo
  // fallara en el medio.
  const [sueltas, setSueltas] = useState({});
  // ── LAS UNIDADES QUE LA HOJA DIJO QUE ENTRAN, POR LÍNEA ─────────────────
  //
  // Es lo que la franja "Entra al stock" mostró antes de guardar. Viaja al
  // servidor para que no tenga que deducir la escala por su cuenta: la deducía
  // de `det.unidad`, un TERCER lugar además de la tarjeta y de la hoja, y sobre
  // la Hamburguesa del pedido 242 los tres no coincidían.
  const [fisicas, setFisicas] = useState({});
  // Las líneas en las que lo último fue "✓ Coincide": entra lo del papel.
  const [comoElPapel, setComoElPapel] = useState({});
  const [motivos, setMotivos] = useState({});
  // ── UN MOTIVO VIEJO NO QUEDA A LA VISTA (Mauro, 2026-11-06) ─────────────
  //
  // El cierre frenó por la cantidad de un renglón, Emanuel lo corrigió, y el
  // aviso seguía diciendo lo mismo hasta volver a tocar "Confirmar". Era el
  // motivo de un intento sobre datos que ya no existen. Cualquier cambio de un
  // renglón —lo contado, las sueltas, lo que entra, los kilos, el motivo o la
  // conciliación que vuelve de la base— lo borra; el próximo intento dirá el
  // que corresponda.
  useEffect(() => {
    setMotivoDelFallo(null);
  }, [conciliacion, recibidos, sueltas, fisicas, kgRecibidos, motivos]);
  // ── QUÉ LÍNEAS CONTROLÓ LA PERSONA ──────────────────────────────────────
  //
  // No se deduce de que la cantidad coincida: eso es lo que el sistema calcula,
  // y darlo por controlado es poner el tilde verde sobre un renglón que nadie
  // miró. Se llena con el toque —"✓ Coincide"— o guardando la hoja.
  //
  // ── ESTO YA NO ES LA VERDAD: ES UN ECO OPTIMISTA ───────────────────────
  //
  // La marca vive en la base, en `ComprobanteLinea.revisadoEnRecepcion`, y
  // llega en cada fila. Este mapa solo adelanta lo que el servidor va a
  // contestar, para que el tilde no tarde un viaje de red en aparecer; si la
  // escritura falla, se saca de acá y la fila vuelve a mostrar lo que dice la
  // base. La clave es el RENGLÓN DEL PAPEL —`lineaId`— y no la línea del
  // pedido: dos renglones pueden apuntar a la misma línea del pedido y marcar
  // uno marcaba el otro.
  const [revisadas, setRevisadas] = useState({});

  // ── Y EN CADA CAMBIO: GUARDAR ───────────────────────────────────────────
  //
  // Solo con el pedido en ENVIADO, que es el único estado en el que se cuenta
  // mercadería. En los demás los campos no se editan y guardar dejaría una
  // clave que nadie va a restaurar.
  //
  // Va acá abajo porque también guarda lo contado sin papel —marcas, sueltas,
  // lo que entra, motivos— y un `const` no existe antes de su declaración.
  useEffect(() => {
    if (!pedido?.id || pedido.estado !== "ENVIADO") return;
    guardarRecepcion(pedido.id, recibidos, kgRecibidos, sinFactura, { sueltas, fisicas, motivos, revisadas, comoElPapel });
  }, [pedido?.id, pedido?.estado, recibidos, kgRecibidos, sinFactura, sueltas, fisicas, motivos, revisadas, comoElPapel, guardarRecepcion]);

  // ── MARCAR ES ESCRIBIR, Y SE ESCRIBE APENAS OCURRE ─────────────────────
  //
  // La cantidad, las sueltas y el motivo se juntan y se escriben todos al
  // recibir, porque recibir es una sola transacción que mueve stock. La marca
  // no mueve stock: su riesgo es perderse, y por eso va sola y en el momento.
  //
  // ── Y VIAJA EL RENGLÓN, NO SOLO SU ID ──────────────────────────────────
  //
  // El id de un renglón del papel MUERE cuando el papel se vuelve a leer: la
  // lectura borra los renglones del comprobante y los crea de nuevo. Un
  // teléfono con la pantalla abierta desde antes manda un id que ya no existe
  // y el servidor contestaba "No existe esa línea.". Con el texto impreso y el
  // pedido, el servidor lo vuelve a encontrar solo.
  //
  // `comoElPapel`: el toque dejó lo del papel, y lo contado antes se borra
  // también en la base, con la marca (2026-12-30).
  const marcarRevisada = useCallback(async (renglon, revisada = true, { decision = null, unidad, comoElPapel = false } = {}) => {
    // ── SIN PAPEL, LA MARCA VIVE SOLO EN LA PANTALLA ──────────────────────
    //
    // La marca guardada es de un RENGLÓN DEL PAPEL —`ComprobanteLinea`— y un
    // pedido que llegó sin factura no tiene ninguno. Lo que sí se guarda es lo
    // contado: la hoja lo escribe en la línea del pedido. El tilde queda como
    // eco, con la clave de la línea del pedido.
    if (typeof renglon === "object" && renglon?.sinPapel === true) {
      const clave = claveDeFila(renglon);
      if (clave != null) setRevisadas((prev) => ({ ...prev, [clave]: revisada }));
      return { ok: true };
    }
    const lineaId = typeof renglon === "object" ? renglon?.lineaId : renglon;
    const textoCrudo = typeof renglon === "object" ? renglon?.textoCrudo ?? null : null;
    if (!lineaId) return { ok: false, error: "Falta el producto." };
    setRevisadas((prev) => ({ ...prev, [lineaId]: revisada }));
    try {
      const r = await fetch("/api/compras-proveedor/comprobantes/marcar-revisada", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lineaId, revisada, pedidoId: Number(id), textoCrudo, ...(decision ? { decision, unidad } : {}), ...(comoElPapel ? { comoElPapel } : {}),
        }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) {
        // El eco se retira: si no se guardó, el tilde no puede quedar puesto.
        setRevisadas((prev) => {
          const n = { ...prev };
          delete n[lineaId];
          return n;
        });
        return { ok: false, error: d?.queHacer || d?.error || "No se pudo guardar la marca." };
      }
      return { ok: true, precioNuevo: d.precioNuevo ?? null, filas: d.filas ?? null, borroLoContado: d.borroLoContado === true };
    } catch (e) {
      setRevisadas((prev) => {
        const n = { ...prev };
        delete n[lineaId];
        return n;
      });
      return { ok: false, error: e?.message || "No se pudo guardar la marca." };
    }
  }, [id]);

  // ── LAS DOS DECISIONES DE PRECIO VAN ACÁ ARRIBA ────────────────────────
  //
  // Las usa la hoja de Corregir. "✓ Coincide" ya no las llama: decide el
  // precio con la marca, en un solo pedido (ver `aceptarLoQueDiceLaFactura`).
  // Un `const` declarado después de quien lo nombra no existe cuando el arreglo
  // de dependencias se evalúa, y eso es exactamente lo que tiró la pantalla en
  // producción con `recargarConciliacion`.
  // `entra`: lo que la hoja tiene contado, con lo que se dividió el costo.
  const aceptarPrecioDeLinea = useCallback(async (fila, entra = null) => {
    try {
      const r = await fetch("/api/compras-proveedor/comprobantes/aceptar-precio", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lineaId: fila?.lineaId,
          // Con qué volver a encontrar el renglón si el papel se releyó.
          pedidoId: Number(id),
          textoCrudo: fila?.textoCrudo ?? null,
          unidad: fila?.unidad?.elegida,
          decision: DECISION_DE_PRECIO.ACEPTA_FACTURA,
          entra,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo aceptar." };
      // ── EL COSTO QUE VIAJA AL CIERRE ES EL QUE SE ACEPTÓ ───────────────
      //
      // El cierre manda `costos`, que se carga una vez al abrir el pedido. La
      // ruta ya escribió el precio aceptado en la línea, pero sin esto el
      // cierre mandaba el de antes y lo volvía a escribir: Arcor #362, los
      // MOGUL 7,3 % más baratos nunca bajaban. Mismo formato que al cargar.
      const nuevo = Number(d.precioNuevo);
      if (fila?.pedidoDetalleId != null && Number.isFinite(nuevo) && nuevo > 0) {
        setCostos((prev) => ({ ...prev, [fila.pedidoDetalleId]: nuevo.toFixed(2) }));
      }
      // Se vuelve a pedir la conciliación: el precio cambió y la comparación de
      // todas las filas de ese producto ya no es la misma.
      setRecargarConciliacion((n) => n + 1);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo aceptar." };
    }
  }, [id]);

  // ── DEJAR EL PROPIO TAMBIÉN SE GUARDA ──────────────────────────────────
  //
  // Es la MISMA ruta con la otra respuesta, no una segunda: no escribe ningún
  // costo, solo registra que sobre estos dos precios ya se contestó. Sin esto,
  // "dejo el mío" era la única decisión que la próxima factura volvía a
  // preguntar, porque no dejaba rastro en ningún lado.
  const dejarMiPrecioDeLinea = useCallback(async (fila, entra = null) => {
    try {
      const r = await fetch("/api/compras-proveedor/comprobantes/aceptar-precio", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lineaId: fila?.lineaId,
          pedidoId: Number(id),
          textoCrudo: fila?.textoCrudo ?? null,
          unidad: fila?.unidad?.elegida,
          decision: DECISION_DE_PRECIO.DEJA_EL_MIO,
          entra,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo guardar." };
      // La fila cambia de estado —deja de estar para revisar— así que se vuelve
      // a pedir la conciliación, igual que al aceptar.
      setRecargarConciliacion((n) => n + 1);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo guardar." };
    }
  }, [id]);

  // El caso feliz en un toque: lo que la factura dice es lo que llegó. Mismo
  // gesto que "✓ Coincide" en la recepción de una transferencia.
  //
  // ── UN TOQUE, UN PEDIDO, Y SOLO ESE RENGLÓN (2026-12-15) ───────────────
  //
  // Con el precio por decidir eran tres pedidos seguidos —aceptar, marcar y la
  // conciliación entera— y la tarjeta no respondía hasta el primero. Ahora la
  // decisión viaja con la marca en `marcar-revisada`, y lo que vuelve son las
  // filas de ESTE renglón, que reemplazan solo a esas. El recálculo completo
  // queda para abrir, recalcular y confirmar.
  //
  // Mientras el pedido está en curso, el botón de ese renglón queda ocupado y
  // un segundo toque no sale (`coincidiendo`). Si falla, lo que el toque puso
  // en la pantalla vuelve a como estaba y se dice por qué. La coordinación, y
  // qué decide y qué pone cada toque, están en `tocarCoincide.js`.
  const coincidiendo = useRef(new Set());
  const [ocupadas, setOcupadas] = useState({});
  // Lo que hay en pantalla AHORA, para saber a qué volver si el pedido falla.
  const enPantalla = useRef({});
  enPantalla.current = {
    recibidos, kgRecibidos, sueltas, fisicas, motivos, comoElPapel, filasDeFactura, revisadas, detalles: pedido?.detalles,
  };
  const aceptarLoQueDiceLaFactura = useCallback(async (fila) => {
    const SETTERS = {
      recibidos: setRecibidos, kgRecibidos: setKgRecibidos, sueltas: setSueltas, fisicas: setFisicas, motivos: setMotivos, comoElPapel: setComoElPapel,
    };
    let termino = null;
    // Lo que la base va a decir de esa línea si el toque borra lo contado.
    let sinContar = null;
    const r = await tocarCoincide(fila, {
      renglones: fila.sinPapel ? undefined : enPantalla.current.filasDeFactura,
      enCurso: coincidiendo.current,
      ocupar: (clave, ocupado) =>
        setOcupadas((prev) => {
          const n = { ...prev };
          if (ocupado) n[clave] = true;
          else delete n[clave];
          return n;
        }),
      poner: (det, puesto) => {
        const habia = {};
        // Lo contado vale para la línea: si se contó desde el otro renglón de
        // este producto, el toque solo marca (2026-12-30).
        const { filasDeFactura: filas, revisadas: marcas, recibidos: contados, comoElPapel: papel } = enPantalla.current;
        const renglones = renglonesDeLaLinea(fila, filas).map((f) => ({ ...f, revisada: filaRevisada(f, marcas) }));
        if (laContoAlguien({ id: det, renglones, recibidos: contados, comoElPapel: papel, porDefecto: pedidasPorDefecto.current })) return habia;
        // Del papel no quedan ni las sueltas ni el motivo de lo contado antes, y
        // los kilos vuelven a los de una línea que nadie pesó.
        let loPuesto = puesto;
        if (!fila.sinPapel) {
          const detalle = enPantalla.current.detalles?.find((d) => d.id === det);
          const kilos = kilosAlAbrirElPedido([{ ...detalle, kgRecibidos: null }]).kgRecibidos[det] ?? null;
          loPuesto = { sueltas: null, motivos: null, kgRecibidos: kilos, ...puesto, comoElPapel: true };
          sinContar = { recibidos: Number(detalle?.cantidad), sueltas: null, fisicas: null, motivos: null, kgRecibidos: kilos };
          if (kilos !== null) kilosPorDefecto.current = { ...kilosPorDefecto.current, [det]: kilos };
        }
        // Lo que pone el toque no lo pisa una relectura que ya venía en camino.
        termino = guardados.guardar(det, Object.keys(loPuesto));
        for (const [mapa, valor] of Object.entries(loPuesto)) {
          const actual = enPantalla.current[mapa] ?? {};
          habia[mapa] = { tenia: det in actual, valor: actual[det] };
          SETTERS[mapa]((prev) => {
            const n = { ...prev, [det]: valor };
            if (valor === null) delete n[det];
            return n;
          });
        }
        return habia;
      },
      devolver: (det, habia) => {
        for (const [mapa, { tenia, valor }] of Object.entries(habia)) {
          SETTERS[mapa]((prev) => {
            const n = { ...prev };
            if (tenia) n[det] = valor;
            else delete n[det];
            return n;
          });
        }
      },
      marcar: (f, decision) => marcarRevisada(f, true, { decision, unidad: f?.unidad?.elegida, comoElPapel: sinContar !== null }),
      avisar: showError,
    });
    termino?.(r.ok);
    if (!r.ok) return;
    if (r.respuesta.borroLoContado) {
      delaBase.current = anotarEnLaBase(delaBase.current, fila.pedidoDetalleId, sinContar);
      contadasAca.current.delete(fila.pedidoDetalleId);
    }
    // ── EL COSTO QUE VIAJA AL CIERRE ES EL QUE SE ACEPTÓ ─────────────────
    //
    // El mismo formato que al cargar (Arcor #362, ver `aceptarPrecioDeLinea`).
    const det = fila.pedidoDetalleId;
    const nuevo = Number(r.respuesta.precioNuevo);
    if (r.decision === DECISION_DE_PRECIO.ACEPTA_FACTURA && Number.isFinite(nuevo) && nuevo > 0) {
      setCostos((prev) => ({ ...prev, [det]: nuevo.toFixed(2) }));
    }
    // Las filas de este renglón, como las manda la conciliación, en su lugar.
    if (r.respuesta.filas?.length) setConciliacion((prev) => reemplazarFilas(prev, r.respuesta.filas));
  }, [marcarRevisada, guardados]);

  /** Guarda algo de una línea del pedido y, si salió, lo anota como lo último que dijo la base. */
  const guardarLaLinea = useCallback(async (detId, datos, mandar) => {
    const guardado = loGuardado(datos);
    const termino = guardados.guardar(detId, Object.keys(guardado));
    let quedo = false;
    try {
      const d = await mandar();
      quedo = d?.ok === true;
      if (quedo) delaBase.current = anotarEnLaBase(delaBase.current, detId, guardado);
      return d;
    } finally {
      termino(quedo);
    }
  }, [guardados]);

  // ── CORREGIR ES ESCRIBIR, Y SE ESCRIBE APENAS OCURRE ───────────────────
  //
  // El mismo criterio que la marca de revisado, y por el mismo motivo: lo que
  // alguien contó no mueve stock hasta recibir, pero se puede PERDER. Vivía en
  // la memoria del navegador y un refresco lo borraba; la cantidad y los kilos
  // tenían medio remedio en el `sessionStorage`, que se muere al cerrar la
  // pestaña, y las sueltas, las unidades que entran y el motivo no tenían nada.
  const guardarEnLaBase = useCallback(async (datos) => {
    const mandar = async () => {
      const r = await fetch("/api/compras-proveedor/recepcion/correccion", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pedidoId: Number(id),
          pedidoDetalleId: datos?.pedidoDetalleId ?? null,
          lineaId: datos?.lineaId ?? null,
          textoCrudo: datos?.textoCrudo ?? null,
          cantidadRecibida: datos?.cantidadRecibida ?? null,
          unidadesSueltas: datos?.unidadesSueltas ?? null,
          unidadesFisicas: datos?.unidadesFisicas ?? null,
          kgRecibidos: datos?.kgRecibidos ?? null,
          motivoPrincipal: datos?.motivoPrincipal ?? null,
          motivoDetalle: datos?.motivoDetalle ?? null,
          // El pack que la hoja mostró —"lo trae por pack de 6"— y quien
          // recibe confirmó al guardar. Va al vínculo del proveedor.
          unidadesPorFacturada: datos?.unidadesPorFacturada ?? null,
        }),
      });
      return r.json().catch(() => null);
    };
    try {
      const d = await guardarLaLinea(datos.pedidoDetalleId, datos, mandar);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo guardar." };
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo guardar." };
    }
  }, [id, guardarLaLinea]);

  // ── LO QUE DICE EL PAPEL, CORREGIDO A MANO ──────────────────────────────
  //
  // Secco #256: con un papel que no cierra, la hoja deja poner a mano lo que
  // dice un renglón. Va por la MISMA ruta que el bloque "Este papel no
  // cierra" —que guarda, registra y vuelve a hacer la cuenta— y después se
  // relee el pedido: si cerró, el papel vuelve a proponer costos. Por detrás
  // (2026-12-30): la lista y la hoja se quedan donde están.
  const corregirPapel = useCallback(async ({ comprobanteId, orden, ...puesto }) => {
    try {
      const r = await fetch(`/api/compras-proveedor/comprobantes/corregir/${comprobanteId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ renglones: { [orden]: puesto } }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo guardar lo que dice el papel." };
      setRecargarConciliacion((n) => n + 1);
      // Corregir —o «No vino», que pasa por acá— puede cambiar si el papel
      // cierra: el aviso de la lista de comprobantes también se vuelve a pedir.
      setRecargarPapeles((n) => n + 1);
      cargar({ porDetras: true, completar: true });
      return { ok: true, cierra: d.cierra === true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo guardar lo que dice el papel." };
    }
  }, [cargar]);

  // ── "¿EN QUÉ VIENE?": LO ELEGIDO VA AL RENGLÓN Y SE RECUERDA (2026-11-07) ─
  //
  // Cuando ninguna lectura gana clara, Corregir pregunta. La elección va al
  // renglón (`unidadElegida`) y, si es un pack, al vínculo del proveedor
  // (`unidadesPorFacturada`); la ruta la recuerda también para el producto con
  // el proveedor. Al volver se recarga la conciliación: la fila ya sabe en qué
  // viene y "Cuánto entró" arranca con esa lectura.
  const elegirLecturaDeLinea = useCallback(async (fila, opcion) => {
    try {
      const r = await fetch("/api/compras-proveedor/recepcion/correccion", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          pedidoId: Number(id),
          lineaId: fila?.lineaId ?? null,
          textoCrudo: fila?.textoCrudo ?? null,
          unidadElegida: opcion?.valor ?? null,
          unidadesPorFacturada: Number(opcion?.k) > 1 ? Number(opcion.k) : null,
        }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo guardar en qué viene." };
      setRecargarConciliacion((n) => n + 1);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo guardar en qué viene." };
    }
  }, [id]);

  const guardarCorreccion = useCallback((datos) => {
    const id = datos?.pedidoDetalleId;
    if (!id) return;
    // Se escribe sin esperar: el eco de abajo ya dejó la pantalla como quedó, y
    // frenar la hoja por un viaje de red en un depósito con mala señal es peor
    // que guardar un instante después.
    //
    // Con la línea recién agregada al pedido (lo que vino en el papel sin estar
    // pedido, 2026-11-15), después de guardar se vuelven a pedir el pedido y la
    // conciliación: así el renglón queda atado a su línea nueva y el cierre la
    // ve. Después y no antes, para que lo que se relea ya traiga lo contado.
    // Las dos por detrás: la lista se queda donde está (ver `cargar`).
    guardarEnLaBase(datos).then(() => {
      if (!datos.lineaAgregada) return;
      cargar({ porDetras: true });
      setRecargarConciliacion((n) => n + 1);
    });
    ponerLoContado(datos);
    // Guardar la hoja también es controlar el renglón: alguien lo miró, contó y
    // decidió. Es el otro camino por el que una línea queda revisada — y se
    // guarda por el mismo lugar, no por uno parecido.
    marcarRevisada(datos, true);
    setLineaACorregir(null);
    // `cargar` se rearma en cada dibujo y lee solo el id del pedido, que no cambia.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marcarRevisada, guardarEnLaBase]);

  // ── EN LA COMPUTADORA SE ESPERA A LA BASE (Emanuel, 2026-12-30) ─────────
  //
  // "Revisado y seguir" pasa al producto siguiente, así que un guardado que
  // falla después quedaría sin que nadie lo vea. Primero se guarda y recién
  // entonces la pantalla lo da por hecho; si no, se dice cuál fue.
  const guardarYEsperar = useCallback(async (datos, fila) => {
    const noSePudo = (motivo) => ({
      ok: false,
      error: `No se pudo guardar ${fila?.producto || fila?.textoCrudo || "este producto"}: ${motivo}`,
    });
    if (!datos?.pedidoDetalleId) return noSePudo("todavía no está en el pedido.");
    const guardado = await guardarEnLaBase(datos);
    if (!guardado.ok) return noSePudo(guardado.error);
    ponerLoContado(datos);
    const marca = await marcarRevisada(datos, true);
    if (datos.lineaAgregada) {
      cargar({ porDetras: true });
      setRecargarConciliacion((n) => n + 1);
    }
    return marca.ok ? { ok: true } : noSePudo(marca.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marcarRevisada, guardarEnLaBase]);

  // «No vino»: lo saca del papel por la misma corrección, que lo registra. Es
  // una decisión sobre el producto, así que queda revisado; deshecho en un
  // renglón que no tiene producto, vuelve a estar sin revisar.
  const guardarNoVino = async (fila, noVino) => {
    const delPapel = fila?.correccionDelPapel;
    if (!delPapel) return { ok: false, error: "Este producto no se puede corregir." };
    const r = await corregirPapel({ comprobanteId: delPapel.comprobanteId, orden: delPapel.orden, noVino });
    if (!r?.ok) return r;
    return marcarRevisada(fila, noVino || fila.productoBaseId != null);
  };
  const refrescarLaLinea = (fila) => setRefrescarLinea({ clave: claveDeFila(fila), desde: conciliacion });

  function ponerLoContado(datos) {
    const id = datos.pedidoDetalleId;
    if (datos.cantidadRecibida != null) {
      setRecibidos((prev) => ({ ...prev, [id]: datos.cantidadRecibida }));
      contadasAca.current.add(id);
      delete pedidasPorDefecto.current[id];
      setComoElPapel((prev) => ({ ...prev, [id]: false }));
    }
    setSueltas((prev) => ({ ...prev, [id]: datos.unidadesSueltas }));
    // Las unidades que la hoja dijo que entran, tal cual. El servidor las usa
    // en vez de deducir la escala, que es donde los tres lugares se separaban.
    setFisicas((prev) => ({ ...prev, [id]: datos.unidadesFisicas ?? null }));
    // Los kilos que la hoja mostró, para los productos que el depósito cuenta
    // por peso. Van al mismo estado que ya usa la columna de kilos de la lista:
    // dos lugares que escriben el mismo dato tienen que escribir en uno solo.
    if (datos.kgRecibidos != null) {
      setKgRecibidos((prev) => ({ ...prev, [id]: datos.kgRecibidos }));
    }
    setMotivos((prev) => ({
      ...prev,
      [id]: datos.motivoPrincipal
        ? { principal: datos.motivoPrincipal, detalle: datos.motivoDetalle }
        : undefined,
    }));
  }

  // Volver una línea a pendiente. El mismo gesto que "Desmarcar" en la ficha
  // de recepción de una transferencia: devuelve la línea y nada más. Borra
  // también quién y cuándo — si nadie la controló, un autor colgado diría
  // que sí.
  //
  // El servidor desmarca todos los renglones de esa línea del pedido, así que
  // el tilde se saca de todos: con uno puesto, lo contado parecía valer.
  const desmarcarLinea = useCallback(async (fila) => {
    setLineaACorregir(null);
    const otras = renglonesDeLaLinea(fila, enPantalla.current.filasDeFactura).map(claveDeFila).filter((k) => k !== claveDeFila(fila));
    const ponerlas = (valor) =>
      otras.length && setRevisadas((prev) => ({ ...prev, ...Object.fromEntries(otras.map((k) => [k, valor(k)])) }));
    const antes = enPantalla.current.revisadas;
    ponerlas(() => false);
    const r = await marcarRevisada(fila, false);
    if (!r.ok) ponerlas((k) => antes[k]);
  }, [marcarRevisada]);

  // ── LO QUE NO ESTÁ EN NINGUNA BOLETA: LLEGÓ SIN PAPEL O NO LLEGÓ ───────
  //
  // Mauro, 2026-10-26. Se escribe apenas se toca, por la misma ruta que lo
  // corregido —`recepcion/correccion`, que no mueve stock ni escribe costos—,
  // y solo con los campos de este grupo: mandar el resto en null borraría lo
  // que la hoja de corregir hubiera guardado en esa línea. Después se vuelve a
  // pedir la conciliación, que es la que cuenta «N de M llegaron».
  //
  // Lo elegido acá manda mientras la conciliación no vuelva con lo guardado. Y
  // si no se pudo guardar se dice en el grupo, donde se tocó: un botón que no
  // guarda y no avisa se ve igual que uno que anduvo.
  const [llegadasSinPapel, setLlegadasSinPapel] = useState({});
  const [falloSinPapel, setFalloSinPapel] = useState(null);
  const guardarSinPapel = useCallback(async (pedidoDetalleId, datos, { recargar = true } = {}) => {
    const mandar = async () => {
      const r = await fetch("/api/compras-proveedor/recepcion/correccion", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pedidoId: Number(id), pedidoDetalleId, ...datos }),
      });
      return r.json().catch(() => null);
    };
    try {
      const d = await guardarLaLinea(pedidoDetalleId, datos, mandar);
      setFalloSinPapel(d?.ok ? null : d?.queHacer || d?.error || "No se pudo guardar lo que llegó sin papel.");
      if (recargar) setRecargarConciliacion((n) => n + 1);
    } catch {
      setFalloSinPapel("No se pudo guardar lo que llegó sin papel. Revisá la conexión y volvé a tocarlo.");
    }
  }, [id, guardarLaLinea]);
  const elegirSinPapel = useCallback((d, valor) => {
    const detId = d.pedidoDetalleId;
    setLlegadasSinPapel((p) => ({ ...p, [detId]: valor }));
    guardarSinPapel(detId, {
      llegoSinPapel: valor === LLEGADA.LLEGO,
      cantidadRecibida: cantidadSinPapel(d, recibidos),
    });
  }, [guardarSinPapel, recibidos]);
  const cantidadDeSinPapel = useCallback((d, valor) => {
    const detId = d.pedidoDetalleId;
    setRecibidos((p) => ({ ...p, [detId]: valor }));
    // Vacío mientras se escribe no se guarda: no es un número.
    if (valor !== "" && Number.isFinite(Number(valor))) {
      // La cuenta de llegados no cambia con la cantidad: no hace falta recargar.
      guardarSinPapel(detId, { cantidadRecibida: Number(valor) }, { recargar: false });
    }
  }, [guardarSinPapel]);

  // ── VINCULAR: LA LÍNEA PASA A SABER QUÉ PRODUCTO ES ────────────────────
  //
  // La ruta resuelve sola a qué línea del pedido corresponde, así que después
  // de esto la línea queda con su `pedidoDetalleId` y recién ahí se le puede
  // aceptar el precio. Se vuelve a pedir la conciliación porque cambian el
  // vínculo, la comparación y el análisis de precio de esa fila.
  // `extra.precioEs`: lo que preguntó el alta desde la recepción —por la caja o
  // por unidad—, que el vínculo recuerda para el producto con el proveedor.
  // `extra.filaListaId`: si el alta salió del renglón de la lista guardada.
  const vincularLinea = useCallback(async (fila, productoBaseId, extra) => {
    try {
      const r = await fetch("/api/compras-proveedor/comprobantes/vincular", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lineaId: fila?.lineaId,
          pedidoId: Number(id),
          textoCrudo: fila?.textoCrudo ?? null,
          productoBaseId,
          codigoProveedor: fila?.codigoProveedor ?? null,
          ...(extra?.precioEs ? { precioEs: extra.precioEs } : {}),
          // El pack que quedó en el formulario del alta: con él se recuerda la lectura.
          ...(extra?.bulto ? { bulto: extra.bulto } : {}),
          // Creado desde el renglón de la lista guardada: la pregunta fue sobre ese renglón.
          ...(extra?.filaListaId ? { filaListaId: extra.filaListaId } : {}),
        }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo vincular." };
      setRecargarConciliacion((n) => n + 1);
      // Creado desde la lista: la hoja sigue en esta línea (ver `seguirEnLaLinea`).
      // Al costado de la lista, siempre: el panel sigue en el mismo producto.
      if (extra?.filaListaId || conPanel) setSeguirEnLaLinea(claveDeFila(fila));
      else setLineaACorregir(null);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo vincular." };
    }
  }, [id, conPanel]);

  // ── CREADO DESDE LA LISTA, LA HOJA NO SE CIERRA (Emanuel, 2026-11-18) ──
  //
  // Una sola pasada por línea: después de crear el producto con los datos de
  // la lista, la hoja queda en ESA línea, ya vinculada, lista para "Revisado y
  // seguir" con lo que entró y el precio del papel. Se espera a la conciliación
  // nueva y se abre con su fila —la vieja todavía dice "sin vincular"—; la
  // hoja se rearma sola al cambiar la fila. Solo cuando la fila ya tiene
  // producto: antes de eso la que hay es la de antes de vincular.
  useEffect(() => {
    if (seguirEnLaLinea == null) return;
    const nueva = filasDeFactura.find((f) => claveDeFila(f) === seguirEnLaLinea);
    if (nueva?.productoBaseId != null) {
      setLineaACorregir(nueva);
      setSeguirEnLaLinea(null);
    }
  }, [filasDeFactura, seguirEnLaLinea]);

  // La que cambió sin cerrarse: con la conciliación siguiente, como quedó. Si
  // mientras tanto se pasó a otra o se cerró, no se la vuelve a abrir.
  useEffect(() => {
    if (!refrescarLinea || conciliacion === refrescarLinea.desde) return;
    setRefrescarLinea(null);
    setLineaACorregir((prev) =>
      prev && claveDeFila(prev) === refrescarLinea.clave
        ? filasDeFactura.find((f) => claveDeFila(f) === refrescarLinea.clave) ?? null
        : prev
    );
  }, [conciliacion, filasDeFactura, refrescarLinea]);

  // Quitar el producto: la misma ruta que vincular, con DELETE. Al volver, la
  // línea queda sin producto y la hoja se cierra, igual que al vincular.
  // Al costado de la lista queda abierta, para elegirle otro.
  const quitarProductoDeLinea = async (fila) => {
    try {
      const r = await fetch("/api/compras-proveedor/comprobantes/vincular", {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lineaId: fila?.lineaId, pedidoId: Number(id), textoCrudo: fila?.textoCrudo ?? null }),
      });
      const d = await r.json().catch(() => null);
      if (!d?.ok) return { ok: false, error: d?.queHacer || d?.error || "No se pudo quitar el producto." };
      setRecargarConciliacion((n) => n + 1);
      if (conPanel) refrescarLaLinea(fila);
      else setLineaACorregir(null);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e?.message || "No se pudo quitar el producto." };
    }
  };

  // ── DIVIDIR UN RENGLÓN (#915) ─────────────────────────────────────────
  //
  // La hoja habla con el motor por su cuenta (vista previa y guardar); acá se
  // abre, se recarga al guardar, y se deshace. Todo por la misma ruta que el MCP.
  const abrirDivision = useCallback((fila) => {
    setFalloDeLaDivision(null);
    setDividiendo({ lineaId: fila?.lineaId, fila, partesIniciales: null });
  }, []);
  const modificarDivision = useCallback((lineaId, filas) => {
    setFalloDeLaDivision(null);
    setDividiendo({ lineaId, fila: null, partesIniciales: partesGuardadas(filas) });
  }, []);
  const deshacerDivisionDelRenglon = useCallback(async (lineaId) => {
    setFalloDeLaDivision(null);
    setDeshaciendoDivision(true);
    try {
      const { url, init } = pedidoDeDeshacer(lineaId);
      const r = await fetch(url, init);
      const d = await r.json().catch(() => null);
      if (d?.ok) {
        // Si una de sus partes estaba abierta al costado, ya no existe.
        setLineaACorregir((prev) => (prev?.divididaDeId === lineaId ? null : prev));
        setRecargarConciliacion((n) => n + 1);
      } else setFalloDeLaDivision(d?.queHacer || d?.error || "No se pudo deshacer la división.");
    } catch {
      setFalloDeLaDivision("No se pudo deshacer la división: se cortó la conexión. Fijate si sigue dividido.");
    } finally {
      setDeshaciendoDivision(false);
    }
  }, []);

  // BORRADOR (PENDIENTE) se edita SOLO en /nueva. Si el pedido está en borrador,
  // redirigir al editor único en vez de mantener un editor duplicado acá.
  useEffect(() => {
    if (pedido?.estado === "BORRADOR") {
      router.replace(`/modulos/compras-proveedor/nueva?pedidoId=${pedido.id}`);
    }
  }, [pedido, router]);

  // `extra` lo manda la hoja de cierre con lo que entra por CADA línea, ya
  // resuelto: lo contado, lo que dice el papel, y la respuesta por línea de las
  // que ningún comprobante trajo. El servidor dejó de completar lo que falta,
  // así que este mapa es lo único que decide qué entra al stock.
  const ejecutarAccion = async (accion, extra = null) => {
    setActing(true);
    try {
      let url = "";
      let bodyData = {};

      if (accion === "confirmar") {
        url = `/api/compras-proveedor/confirmar/${id}`;
      } else if (accion === "enviar") {
        url = `/api/compras-proveedor/marcar-enviado/${id}`;
      } else if (accion === "anular") {
        url = `/api/compras-proveedor/anular/${id}`;
      } else if (accion === "recibir") {
        url = `/api/compras-proveedor/recibir/${id}`;
        bodyData = {
          recibidos: extra?.recibidos ?? recibidos,
          kgRecibidos: extra?.kgRecibidos ?? kgRecibidos,
          sueltas: extra?.sueltas ?? sueltas,
          fisicas: extra?.fisicas ?? fisicas,
          motivos,
          costos,
          // La deuda y el pago inicial, como los decidió la hoja. `totalReal`
          // ya no viaja suelto: es el total de esa deuda y lo resuelve el
          // servidor con las facturas del pedido.
          pagoAlProveedor: extra?.pagoAlProveedor ?? null,
          nroFactura: nroFactura || null,
          fechaFactura: fechaFactura || null,
        };
        // Sin papel, el cierre no toca el costo del catálogo: ver
        // `costosQueNoSeTocan`. Con papel no viaja, y el cuerpo queda igual
        // que siempre.
        if (extra?.costosExcluidos?.length) bodyData.costosExcluidos = extra.costosExcluidos;
        if (extra?.llegaronSinPapel?.length) bodyData.llegaronSinPapel = extra.llegaronSinPapel;
      }

      setMotivoDelFallo(null);
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyData),
      });

      const data = await res.json();
      if (data.ok) {
        // ── LA CARGA A MEDIO HACER SE TIRA CUANDO YA NO SIRVE ─────────────
        //
        // Al recibir, porque las cantidades ya quedaron escritas en la base y
        // dejarlas en el navegador haría reaparecer una copia sin guardar sobre
        // un pedido que ya está RECIBIDO. Al anular, porque ese pedido no se va
        // a recibir nunca.
        if (accion === "recibir" || accion === "anular") limpiarRecepcion();

        // Marcar como enviado → salir del detalle para evitar que el usuario
        // siga "tocando botones" hasta recibir por error.
        if (accion === "enviar") {
          router.push("/modulos/compras-proveedor");
          return;
        }
        cargar();
      } else {
        // ── EL MOTIVO SE DICE EN LA PANTALLA, NO EN UN CARTEL DEL NAVEGADOR ─
        //
        // Un `alert` sale de la aplicación, no se puede copiar, y en un
        // teléfono tapa justo lo que hay que mirar. Cuando el cierre frena por
        // una regla, el servidor manda el motivo en castellano diciendo qué
        // producto y qué hacer: eso va donde se tocó el botón.
        setMotivoDelFallo(data.queHacer || data.error || "No se pudo completar la acción.");
        if (accion === "recibir") setCerrandoRecepcion(true);
      }
      // Lo que contestó el servidor, para quien tiene que saber si salió: la
      // confirmación de anular lo dice adentro de su hoja.
      return data;
    } finally {
      setActing(false);
    }
  };

  /**
   * ANULAR DESDE LA RECEPCIÓN: el mismo `ejecutarAccion("anular")` —la misma
   * ruta, con sus reglas— y, si salió, de vuelta a Recibir mercadería, de
   * donde el pedido ya no aparece.
   */
  async function anularDesdeLaRecepcion() {
    setErrorAlAnular(null);
    try {
      const data = await ejecutarAccion("anular");
      if (data?.ok) {
        setAnulando(false);
        router.push(rutaDeRecibir);
        return;
      }
      setErrorAlAnular(data?.queHacer || data?.error || "No se pudo anular el pedido.");
    } catch {
      setErrorAlAnular("Se cortó la conexión: el pedido quedó como estaba.");
    }
  }

  // --- Buscar producto extra (debounced) ---
  const debounceRef = useRef(null);

  const buscarExtra = useCallback(
    (text) => {
      setExtraSearch(text);
      setExtraResults([]);

      if (debounceRef.current) clearTimeout(debounceRef.current);

      if (!text.trim() || !pedido?.proveedorId) {
        setExtraLoading(false);
        return;
      }

      setExtraLoading(true);
      debounceRef.current = setTimeout(async () => {
        try {
          const res = await fetch(
            `/api/compras-proveedor/productos?proveedorId=${pedido.proveedorId}&search=${encodeURIComponent(text.trim())}`,
            { credentials: "include" }
          );
          const data = await res.json();
          if (data.ok) {
            // Filtrar productos ya en el pedido
            const idsEnPedido = new Set(
              (pedido.detalles || []).map((d) => d.productoLocalId)
            );
            const filtrados = (data.items || []).filter(
              (p) => !idsEnPedido.has(p.productoLocalId)
            );
            setExtraResults(filtrados.slice(0, 10));
          }
        } catch {
          // silenciar
        } finally {
          setExtraLoading(false);
        }
      }, 350);
    },
    [pedido]
  );

  // ── AGREGAR UNA LÍNEA AL PEDIDO: UNA SOLA LLAMADA ─────────────────────
  //
  // La usan "Agregar producto extra" y, desde el 2026-11-15, la hoja de
  // Corregir con lo que vino en el papel sin estar pedido (Globo Rojo,
  // BICARBONATO). La misma ruta para los dos.
  const agregarLineaAlPedido = useCallback(async (linea) => {
    const res = await fetch(`/api/compras-proveedor/agregar-item/${id}`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(linea),
    });
    return res.json();
  }, [id]);

  // Desde la hoja: en unidades, con lo que dice "Entra al stock" y el precio
  // del papel por unidad. Lo que no se pudo agregar se dice en la hoja.
  //
  // Agregada y sin poder guardar lo contado, el segundo intento usa la misma
  // línea: volver a agregarla da "ya está en el pedido".
  const yaAgregadas = useRef(new Map());
  const agregarAlPedidoDesdeElPapel = useCallback(async (fila, { unidades, precioPorUnidad }) => {
    const agregada = `${fila?.lineaId}:${fila?.productoLocalId}`;
    if (yaAgregadas.current.has(agregada)) {
      return { ok: true, pedidoDetalleId: yaAgregadas.current.get(agregada) };
    }
    try {
      const d = await agregarLineaAlPedido({
        productoLocalId: fila?.productoLocalId,
        cantidad: unidades,
        cantidadRecibida: unidades,
        precioCosto: precioPorUnidad,
        unidad: "UNIDAD",
      });
      if (!d?.ok || d?.detalle?.id == null) {
        return { ok: false, error: d?.error || "No se pudo agregar este producto al pedido." };
      }
      yaAgregadas.current.set(agregada, d.detalle.id);
      return { ok: true, pedidoDetalleId: d.detalle.id };
    } catch {
      return { ok: false, error: "No se pudo agregar este producto al pedido. Revisá la conexión y volvé a tocarlo." };
    }
  }, [agregarLineaAlPedido]);

  const agregarExtra = async (producto) => {
    setExtraAdding(producto.productoLocalId);
    try {
      const data = await agregarLineaAlPedido({
        productoLocalId: producto.productoLocalId,
        cantidad: 1,
        cantidadRecibida: 1,
        precioCosto: producto.precio_costo || null,
        unidad: producto.modoCompra || "BULTO",
      });
      if (data.ok) {
        setExtraSearch("");
        setExtraResults([]);
        setAgregandoExtra(false);
        // Por detrás: lo contado hasta acá se queda en la pantalla.
        await cargar({ porDetras: true, completar: true });
        // Sin factura, las filas salen de la conciliación: sin volver a
        // pedirla, lo agregado no aparecería en la lista.
        setRecargarConciliacion((n) => n + 1);
      } else {
        alert(data.error || "Error al agregar producto");
      }
    } catch {
      alert("Error de conexión");
    } finally {
      setExtraAdding(null);
    }
  };

  // Compartir el pedido — hook compartido con el modal de /nueva.
  //
  // LAS ACCIONES ESTÁN PARTIDAS POR DESTINATARIO Y NO POR FORMATO. Hasta el
  // 2026-09-19 esta pantalla tenía "Descargar PDF" y "Copiar pedido", y las dos
  // mandaban el documento CON los costos y el total — o sea que el botón que se
  // usa para mandarle el pedido al proveedor le decía con qué número esperábamos
  // que facture. Ahora las del proveedor no llevan dinero y la prefactura es una
  // cuarta acción, con su nombre puesto.
  const {
    copiarTextoDelProveedor,
    descargarPdfDelProveedor,
    descargarPrefactura,
    copiarTextoDeLaPrefactura,
  } = useAccionesEnvioPedido(pedido);

  // ── EDITAR Y QUITAR UNA LÍNEA SE FUERON CON EL EDITOR DE BORRADOR ─────────
  //
  // Acá vivían `editarItemAPI` y `eliminarDetalle`. Sólo se llamaban desde el
  // bloque de `esBorrador`, que no se dibujaba nunca, así que desde esta pantalla
  // no se pudo editar ni quitar una línea en ningún momento.
  //
  // Y NO SE RECONECTARON A PROPÓSITO. Un pedido ENVIADO ya se armó: lo que cambia
  // de ahí en más lo hace el proveedor, y esa diferencia se captura contra la
  // boleta al recibir. Editar la línea del pedido acá haría coincidir lo pedido
  // con lo que llegó y borraría el dato que la recepción existe para registrar.
  //
  // LAS RUTAS NO SE TOCARON: `editar-item` y `eliminar-item` siguen en la API,
  // y las usa `/nueva`, que es donde el borrador sí se edita.

  if (!perfil || loadingCtx) return null;
  if (needsContexto) {
    router.push("/inicio");
    return null;
  }

  const permisosP = perfil?.permisos || [];
  const esAdminP = Array.isArray(permisosP) && permisosP.includes("*");
  if (!esAdminP && !permisosP.includes("compras.ver")) return <SinPermisos />;
  // Pagar al cerrar —pagada o parcial— saca plata y pide el permiso de
  // Finanzas. El que manda es el servidor; esto es para no ofrecer un botón que
  // va a rechazar.
  const puedeRegistrarPago = esAdminP || permisosP.includes(PERMISO_REGISTRAR_PAGOS);

  // ── EL LÁPIZ DE EDITAR PRODUCTO VOLVIÓ, EN LA RECEPCIÓN SIN FACTURA ───────
  //
  // Acá vivían `puedeEditarProductoP` y `irAEditarProducto` para una tabla que
  // nunca se dibujó, y se borraron con ella el 2026-08-17. Vuelven con un
  // consumidor que sí se dibuja: la hoja de corregir de un pedido que llegó sin
  // factura. Sin papel no hay precio con qué comparar, así que un costo que
  // está mal se corrige en el PRODUCTO —la única puerta que escribe un costo
  // del catálogo fuera de recibir, desde `ed52991`— y se vuelve acá.
  //
  // El link lo arma `linkEditarProducto` con `ORIGENES.PEDIDO_DETALLE`, que
  // vuelve a este pedido. Lo contado y la elección de "sin factura" ya están
  // guardados en la pestaña por el efecto de la recepción en curso.
  //
  // Solo con permiso de editar productos: son dos permisos distintos, y un
  // botón incondicional rebotaría en la cara de quien no lo tiene.
  const puedeEditarProductoP = esAdminP || permisosP.includes("productos.editar");
  // "Crear producto" en la hoja, para un renglón que no existe en el catálogo.
  // Es el permiso que exige `/api/productos/crear`, que lo revalida igual.
  const puedeCrearProductoP = esAdminP || permisosP.includes("productos.crear");
  // Anular pide el permiso que exige la ruta: sin él el botón no se ofrece, y
  // si igual llegara el pedido, el servidor lo rechaza.
  const puedeAnularP = esAdminP || permisosP.includes("compras.crear");
  const irAEditarProducto = (fila) => {
    const url = linkEditarProducto({
      baseId: fila?.productoBaseId,
      localId: contexto?.localId,
      origen: ORIGENES.PEDIDO_DETALLE,
      pedidoId: pedido?.id,
      consulta: consultaDeEstePedido,
    });
    if (url) router.push(url);
  };

  if (loading) {
    return (
      <div className="sunmi-bg w-full min-h-full p-4">
        <SunmiCard>
          <p className="sunmi-text-muted">Cargando...</p>
        </SunmiCard>
      </div>
    );
  }

  if (!pedido) {
    return (
      <div className="sunmi-bg w-full min-h-full p-4">
        <SunmiCard>
          <p className="sunmi-text-danger">Pedido no encontrado</p>
          <div className="mt-3 flex justify-end">
            <SunmiBackButton href="/modulos/compras-proveedor" />
          </div>
        </SunmiCard>
      </div>
    );
  }

  // BORRADOR redirige a /nueva (efecto de arriba); no renderizar el detalle mientras tanto.
  if (pedido.estado === "BORRADOR") return null;

  const esRecepcion = pedido.estado === "ENVIADO";
  const esBorrador = pedido.estado === "BORRADOR";

  // ── RECIBIENDO SIN PAPEL ──────────────────────────────────────────────────
  //
  // Se eligió "Llegó sin factura" y el pedido sigue sin ningún comprobante. Si
  // después aparece uno, esto se apaga solo y la pantalla vuelve a la recepción
  // con papel: no hay dos pantallas para el mismo pedido según el orden en que
  // se tocaron los botones.
  //
  // Vale también para una compra nacida de "Pagar → Proveedor" que se carga a
  // mano: es el mismo camino, y sus filas salen de "Agregar producto".
  const sinPapel = esRecepcion && sinFactura && hayComprobantes === 0;
  // Las filas son las líneas del pedido, con la forma de una fila de la
  // conciliación, y con lo que se lleva contado: la tarjeta compara eso contra
  // lo pedido para decir si falta o sobra.
  const filasSinPapel = sinPapel
    ? (conciliacion?.sinComprobante || []).map((d) =>
        filaSinPapel(d, {
          contada: recibidos[d.pedidoDetalleId],
          kilos: kgRecibidos[d.pedidoDetalleId],
        })
      )
    : [];
  const filasDeLaRecepcion = sinPapel ? filasSinPapel : filasDeFactura;
  // Un renglón de surtido sin dividir: la recepción no se confirma hasta dividirlo.
  const avisoDeSurtido = sinPapel ? null : textoDeSurtidoSinDividir(filasDeLaRecepcion);
  // Y una factura preparada desde el chat, hasta que no quede ningún renglón
  // sin producto: los dice el servidor con la misma regla con la que la
  // rechaza. En su orden: primero se divide, después se elige.
  const loQueNoDejaRecibir =
    avisoDeSurtido ?? (sinPapel ? null : textoDeSinProductoDelChat(conciliacion?.sinProductoDelChat, { filas: filasDeLaRecepcion, sinPedidoPrevio }));
  // La vuelta atrás de "Llegó sin factura": el recuadro para subirla. Lo
  // contado queda en la pantalla y en la pestaña, y la elección se guarda sola.
  const tengoLaFactura = () => setSinFactura(false);
  // El cierre mira las que faltan revisar, y si lo contado vale, con la marca
  // que se ve en la lista: la de la fila es la de la última conciliación, y
  // guardar Corregir no la vuelve a pedir (2026-12-30). En uno que no vino la
  // marca no dice que alguien contó.
  const filasDelCierre = filasDeLaRecepcion.map((f) => ({ ...f, revisada: f.noVino !== true && filaRevisada(f, revisadas) }));
  const loQueLleva = {
    filas: filasDelCierre, recibidos, sueltas, fisicas, kgRecibidos, motivos, comoElPapel, porDefecto: pedidasPorDefecto.current,
  };
  const delCierre = loContadoDelCierre(loQueLleva);
  // Lo que se dibuja, con lo contado a la vista. La marca de revisada queda la
  // de la fila: un «No vino» se ve revisado aunque nadie lo haya contado.
  const filasALaVista = filasConLoContado(filasDeLaRecepcion, { ...loQueLleva, kilosPorDefecto: kilosPorDefecto.current });
  // ── LOS QUE NO ESTÁN EN NINGUNA BOLETA ───────────────────────────────────
  //
  // Los mismos para el grupo de la pantalla y para la hoja de cierre. Sin
  // pedido previo NO HAY: todo sale del papel. Sin papel tampoco: esas líneas
  // YA son las filas, contadas una por una, y su "No llegó" las pondría en cero.
  const huerfanas = sinPedidoPrevio || sinPapel ? [] : conciliacion?.sinComprobante || [];

  // ── LO QUE VINO SIN PEDIRSE: EL "AGREGAR PRODUCTO" QUE YA EXISTÍA ─────────
  //
  // Se mudó TAL CUAL desde la rama vieja —la búsqueda en el universo del
  // proveedor, la tabla de resultados y `agregar-item`—, sin rediseñar nada: lo
  // único que cambió es dónde se dibuja. El título ya no pregunta por
  // `esBorrador`, que acá no puede ser cierto.
  const buscadorDeExtra = (
    <>
      <SunmiInput
        type="text"
        placeholder="Buscar producto extra (nombre / SKU / código de barra)"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        value={extraSearch}
        onChange={(e) => buscarExtra(e.target.value)}
        className="mb-3"
      />

      {extraLoading && (
        <p className="text-xs sunmi-text-muted">Buscando...</p>
      )}

      {!extraLoading && extraSearch.trim() && extraResults.length === 0 && (
        <p className="text-xs sunmi-text-muted">Sin resultados</p>
      )}

      {extraResults.length > 0 && (
        <div className="overflow-x-auto rounded border sunmi-border">
          <SunmiTable headers={["Producto", "SKU", "Cód. barra", "Modo", "Costo", ""]}>
            {extraResults.map((p) => (
              <SunmiTableRow key={p.productoLocalId}>
                <td className="px-3 py-1.5 text-sm">{p.nombre}</td>
                <td className="px-3 py-1.5 text-xs sunmi-text-muted">{p.sku || "-"}</td>
                <td className="px-3 py-1.5 text-xs sunmi-text-muted">{p.codigo_barra || "-"}</td>
                <td className="px-3 py-1.5 text-xs">
                  {p.modoCompra === "UNIDAD" ? (
                    <span className="sunmi-text-link">FIAMBRE</span>
                  ) : (
                    "BULTO"
                  )}
                </td>
                <td className="px-3 py-1.5 text-xs">
                  {p.precio_costo ? formatearMoneda(p.precio_costo) : "-"}
                </td>
                <td className="px-3 py-1.5">
                  <SunmiButton
                    color="cyan"
                    size="xs"
                    disabled={extraAdding === p.productoLocalId}
                    onClick={() => agregarExtra(p)}
                  >
                    {extraAdding === p.productoLocalId ? "..." : "Agregar"}
                  </SunmiButton>
                </td>
              </SunmiTableRow>
            ))}
          </SunmiTable>
        </div>
      )}
    </>
  );
  const panelAgregarProducto = (
    <SunmiPanel className="ring-2 ring-inset sunmi-ring shadow-sm">
      <div className="flex items-center pb-2 mb-3 border-b sunmi-divider">
        <h3 className="text-[13px] font-semibold sunmi-text-strong">Agregar producto extra</h3>
      </div>
      {buscadorDeExtra}
    </SunmiPanel>
  );
  const tieneFiambre = (pedido?.detalles || []).some(
    (d) => d.producto?.base?.modoCompraProveedor === "UNIDAD"
  );

  // Subtotal económico de una línea según el estado (fuente única: calculoPedido).
  // Fiambre → kg × costo (kg reales en recepción/recibido, piezas×pesoRef en borrador).
  const calcLineaDetalle = (d) => {
    const base = d.producto?.base;
    let cant, costo, kg;
    if (esBorrador) {
      cant = Number(cantidadesEdit[d.id] ?? d.cantidad) || 0;
      costo = Number(costos[d.id] ?? d.precioCosto ?? 0) || 0;
      kg = null; // se deriva piezas × pesoRef dentro de subtotalLinea
    } else if (esRecepcion) {
      cant = Number(recibidos[d.id]) || 0;
      costo = Number(costos[d.id] ?? d.precioCosto ?? 0) || 0;
      kg =
        kgRecibidos[d.id] != null && kgRecibidos[d.id] !== ""
          ? Number(kgRecibidos[d.id])
          : null;
    } else {
      cant = Number(d.cantidadRecibida ?? d.cantidad) || 0;
      costo = Number(d.precioCosto) || 0;
      kg = d.kgRecibidos != null ? Number(d.kgRecibidos) : null;
    }
    return subtotalLinea({ base, cantidad: cant, costo, kg });
  };

  // ── ACÁ SE CONTABA "N líneas tienen un costo distinto del catálogo" ────────
  //
  // SE SACÓ EL 2026-08-17 porque hacía la comparación de la pantalla equivocada.
  // Cruzaba LO PEDIDO contra el catálogo, que es la pregunta de cuando se ARMA el
  // pedido —y ahí sigue viva, en el contador de `/nueva`, que no se tocó—. En el
  // detalle de un pedido ya enviado la pregunta es otra: qué trajo el proveedor,
  // y eso se compara contra LA BOLETA. Esa comparación ya existe abajo, en la
  // lista de conciliación.
  //
  // ESE MOTIVO SE SOSTIENE SOLO: el contador sobra acá se encienda o no.
  //
  // Se midió además que no se encendía —los 13 pedidos ENVIADO de `erpazul_dev`,
  // uno por uno, sin `[data-contador-avisos]` en el DOM—, pero el PORQUÉ que se
  // escribió acá primero era falso y conviene no repetirlo: decía que el módulo
  // reescribe el costo maestro. NO lo hace. Desde `ed52991` ninguna ruta de pedido
  // escribe el costo maestro; solo `recibir` propaga.
  //
  // Coinciden por otra razón: LA LÍNEA NACE CLONANDO el costo del catálogo cuando
  // se agrega el producto. Es una fotocopia, no un vínculo — tanto que la pantalla
  // de armado guarda el valor del catálogo APARTE, para poder compararlos cuando
  // se separen.
  //
  // Así que el contador SÍ PUEDE ENCENDERSE: al editar el costo de la línea, al
  // editar el producto, o al aplicar una lista de proveedor. El cero de 13 es un
  // hecho de esos datos, no una ley.
  //
  // `contarLineasConAviso` y `textoContadorAvisos` NO SE BORRARON: siguen en
  // `lib/compras-proveedor/avisoCostoLinea` y los usa `/nueva`, que es donde el
  // aviso sirve. Lo que se fue es este consumidor, no el módulo.

  // Total estimado/factura reactivo = suma de subtotales económicos.
  const computedTotalFactura = (pedido?.detalles || []).reduce(
    (acc, d) => acc + (calcLineaDetalle(d).subtotal || 0),
    0
  );

  // ── UN PEDIDO RECIBIDO ES OTRA PANTALLA, Y SALE ACÁ ────────────────────
  //
  // No se esconden bloques uno por uno: se devuelve otra cosa. Mientras las dos
  // pantallas compartan el árbol, cada cosa que se agregue a la recepción
  // aparece también en la cerrada y hay que acordarse de taparla — que es
  // exactamente como llegaron ahí el contador de revisadas, los cuatro filtros,
  // la tabla de comprobantes con su cuadradito y un "Detalle (24 items)" vacío.
  //
  // El título y el Volver los pone el shell, igual que en la recepción.
  // Y la recepción anulada sigue a la vista en la misma pantalla, marcada
  // "Anulada" con quién, cuándo y por qué (2026-12-07).
  if (pedido.estado === "RECIBIDO" || pedido.recepcionAnuladaEn) {
    return (
      <div className={desdeMd ? "sunmi-bg w-full" : "sunmi-bg w-full min-h-full p-2 lg:p-3"}>
        <PedidoRecibido
          pedido={pedido}
          enEscritorio={desdeMd}
          volver={volverDeEscritorio}
          sinPedidoPrevio={sinPedidoPrevio}
          comprobante={comprobanteActivo}
          // Lo mismo que se le pasa a la recepción, desde el mismo lugar: el
          // total impreso del papel. Dos pantallas que dicen "te facturó" no
          // pueden sacar ese número de dos lados distintos.
          totalDelPapel={totalDeLasFacturas}
          filas={filasDeFactura}
          sinComprobante={conciliacion?.sinComprobante || []}
          // La respuesta entera, y no solo lo que se dibuja: es de donde sale
          // cuántos comprobantes tiene el pedido, que es la pregunta que la
          // pantalla estaba contestando por su cuenta y mal.
          conciliacion={conciliacion}
          falloElPapel={falloLaConciliacion}
          // La deuda que nació al cerrar, con total, pagado y saldo resueltos
          // por el servidor. Null en las compras cerradas antes de que el
          // cierre la creara.
          cuentaPorPagar={cuentaPorPagar}
          pagoParcial={pagoParcial}
          onVerEnFinanzas={(cuentaId) => router.push(urlDeCuentaPorPagar(cuentaId))}
          // Anular la recepción: los permisos deciden el botón, la anulación
          // la muestra y, después de anular, se relee el pedido.
          permisos={permisosP}
          anulacion={anulacionDeLaRecepcion}
          onAnulado={() => cargar({ porDetras: true })}
        />
      </div>
    );
  }

  // ── LO QUE COMPARTEN EL CELULAR Y LA COMPUTADORA ────────────────────────
  //
  // Cada bloque se arma una vez y cada composición lo pone en su lugar.
  const proveedorId = pedido.proveedor?.id ?? pedido.proveedorId ?? null;
  const contextoDelPedido = {
    // Nacido de la factura, los del PAPEL —el número del panel de abajo—: sus
    // líneas son solo las que ya tienen producto.
    cantItems: (sinPedidoPrevio && productosDelPapel) || pedido.detalles?.length || 0,
    totalEstimado: computedTotalFactura,
  };

  // Los comprobantes del pedido: subir, ver, agrupar y leer.
  const losComprobantes = proveedorId && (
          <PanelComprobantes
            pedidoId={pedido.id}
            // Nacido de una factura: foto → se lee → se arma el pedido, sin un
            // toque en el medio. Es el camino que se acordó y el único que deja
            // el pedido con algo adentro.
            leerAlSubir={sinPedidoPrevio}
            proveedorId={proveedorId}
            puedeRecibir={esRecepcion}
            onCantidad={setHayComprobantes}
            onMalLeidos={setMalLeidos}
            onPapeles={setFirmaDeLosPapeles}
            onOrden={setOrdenDeFacturas}
            recargarLista={recargarPapeles}
            sinPapel={esRecepcion && sinFactura}
            onProductosDelPapel={setProductosDelPapel}
            // Cuánto del pedido llegó, con la cuenta de la lista de abajo.
            coberturaDelPedido={conciliacion?.cobertura ?? null}
            avisosDeImpuestos={Object.fromEntries(
              (conciliacion?.grupos || []).map((g) => [g?.comprobante?.id, g?.comprobante?.avisoDeImpuestos])
            )}
            // ── SIN COMPROBANTES Y RECIBIENDO: EL BLOQUE DE LA FACTURA ─────
            //
            // El panel sigue siendo el dueño de la subida —el endpoint, la
            // validación de tamaño, los duplicados y el modal de "¿factura
            // nueva u otra hoja?"—. Lo único que cambia es la cara del estado
            // vacío, y los dos disparadores salen de él.
            //
            // "Llegó sin factura" abre la misma recepción de abajo, sin papel:
            // las líneas del pedido como filas.
            // ── UN SOLO BLOQUE DE COMPROBANTES, NO DOS QUE SE TURNAN ──────
            //
            // Antes en una pantalla se veía "Sacar foto" y en otra "Subir
            // fotos", según hubiera o no un papel cargado. Eran las dos caras
            // del mismo panel alternándose, y eso es lo que se veía desprolijo.
            //
            // La ranura solo dibuja el bloque grande cuando no hay ninguno: con
            // uno cargado, lo que hace falta arriba es la lista, no volver a
            // ofrecer la foto en tamaño protagonista. Debajo de la lista —o
            // del bloque— el panel deja siempre «+ Agregar comprobante», con
            // la misma subida: un pedido puede venir con varias boletas.
            vacio={
              esRecepcion && !sinFactura
                ? ({ sacarFoto, subir, subiendo }) => (
                    <BloqueDeLaFactura
                      onSacarFoto={sacarFoto}
                      onSubir={subir}
                      // Sin pedido previo NO se ofrece "Llegó sin factura":
                      // el pedido ES la factura, y sin papel no hay nada que
                      // recibir —cero líneas—. Ofrecerlo mandaba a la rama
                      // vieja, que es donde terminó el 240.
                      onSinFactura={sinPedidoPrevio ? null : () => setSinFactura(true)}
                      // Sí se ofrece cargarla a mano: la compra ya está pagada
                      // y la mercadería llegó, aunque el papel no.
                      onCargarAMano={sinPedidoPrevio ? () => setSinFactura(true) : null}
                      subiendo={subiendo}
                    />
                  )
                : null
            }
          />
  );

  // ── EL PAPEL QUE NO CIERRA SE ARREGLA ACÁ, ARRIBA DE TODO ───────────────
  //
  // Es el mismo bloque que la receta —`AsiLoEntendio`— y la diferencia es qué
  // pasa con lo que se elige: allá solo recalcula en pantalla, acá se guarda en
  // la línea del comprobante y el papel se vuelve a verificar con la misma
  // puerta que usa la lectura.
  //
  // Va afuera de la lista a propósito: el papel que no cierra hay que poder
  // arreglarlo se dibuje la lista que se dibuje. En el #242 estaba metido en la
  // rama del pedido SIN papel y no aparecía nunca.
  //
  // Debajo, la receta que armó el sistema, para confirmar acá mismo: si el
  // proveedor no tiene ninguna propuesta para el tipo de papel que llegó, no
  // dibuja nada.
  const losArreglosDelPapel = (
    <>
        {esRecepcion &&
          malLeidos.map((id) => (
            <CorregirComprobante key={id} comprobanteId={id} onCorregido={cargar} />
          ))}
        {esRecepcion && !sinPapel && (
          <PropuestaEnLaRecepcion
            proveedorId={proveedorId}
            comprobantes={(conciliacion?.grupos || [])
              .map((g) => g?.comprobante)
              .filter(Boolean)}
          />
        )}
    </>
  );

  // Sin papel, mientras llegan las líneas del pedido: las trae el endpoint de
  // conciliación. Si no se pudo, se dice: una lista vacía se leería como un
  // pedido sin nada que recibir.
  const esperandoLasLineas = sinPapel && !conciliacion && (
          <p
            className={`text-sm2 text-center py-6 ${
              falloLaConciliacion ? "sunmi-text-danger" : "sunmi-text-muted"
            }`}
          >
            {falloLaConciliacion
              ? "No se pudieron cargar los productos del pedido. Volvé a abrir la pantalla."
              : "Cargando los productos del pedido…"}
          </p>
  );

  // Con papel, las filas son los renglones leídos. Sin factura, las líneas del
  // pedido con la misma forma —`filaSinPapel`—.
  const hayLista = esRecepcion && (sinPapel ? conciliacion != null : filasDeFactura.length > 0);

  // Los productos del pedido que no están en ninguna boleta. Sin pedido previo
  // no hay ninguno: todo sale del papel.
  const losSinBoleta = {
    productos: huerfanas,
    llegadas: llegadasSinPapel,
    contados: recibidos,
    onElegir: elegirSinPapel,
    onCantidad: cantidadDeSinPapel,
    deshabilitado: acting,
    fallo: falloSinPapel,
  };

  // La hoja de corregir, lo que es igual en los dos. Cómo guarda y qué pasa
  // después lo pone cada composición.
  const hojaDeCorregir = {
    sinPedidoPrevio,
    // A quién se le compra. De acá sale en qué universo busca el buscador de la
    // hoja: lo que se le compra a este proveedor, y no el catálogo entero.
    proveedorId,
    proveedorNombre: pedido.proveedor?.nombre ?? null,
    // Mientras llega la conciliación con la línea vinculada, los botones quedan
    // quietos: un segundo toque crearía otro producto.
    guardando: seguirEnLaLinea != null || refrescarLinea != null,
    onAceptarPrecio: aceptarPrecioDeLinea,
    onDejarMiPrecio: dejarMiPrecioDeLinea,
    onElegirLectura: elegirLecturaDeLinea,
    onCorregirPapel: corregirPapel,
    onVincular: vincularLinea,
    onAgregarAlPedido: agregarAlPedidoDesdeElPapel,
    onQuitarProducto: quitarProductoDeLinea,
    onDesmarcar: desmarcarLinea,
    // El pago y el regalo del mismo producto se cuentan juntos.
    lineaEntera: (fila) => laLineaEntera(fila, loQueLleva),
    onEditarProducto: sinPapel && puedeEditarProductoP ? irAEditarProducto : null,
    puedeCrearProducto: puedeCrearProductoP,
    // Cuánto se le mueve el precio a ESTE proveedor sin que sea raro. Decide
    // qué viene marcado y cuándo la hoja frena.
    variacionNormalPct: conciliacion?.proveedor?.variacionNormalPct,
    // Cerrarla a propósito mientras se espera no la vuelve a abrir.
    onCerrar: noEsperarLaLinea,
  };

  const lasVentanas = (
    <>
            <HojaDividirRenglon
              abierta={dividiendo != null}
              lineaId={dividiendo?.lineaId ?? null}
              fila={dividiendo?.fila ?? null}
              partesIniciales={dividiendo?.partesIniciales ?? null}
              contexto={`Recepción #${pedido.id} · ${pedido.proveedor?.nombre || "Proveedor"}`}
              proveedorId={proveedorId}
              proveedorNombre={pedido.proveedor?.nombre ?? null}
              onCerrar={() => setDividiendo(null)}
              onGuardada={() => {
                setDividiendo(null);
                // El renglón que estaba abierto al costado ya no es uno.
                setLineaACorregir(null);
                setRecargarConciliacion((n) => n + 1);
              }}
            />
            <HojaCerrarRecepcion
              abierta={cerrandoRecepcion}
              onCerrar={() => setCerrandoRecepcion(false)}
              filas={filasDelCierre}
              // Los mismos del grupo "No están en ninguna boleta", con lo que
              // se eligió ahí: la hoja ya no pregunta, dice qué entra.
              sinComprobante={huerfanas}
              llegadas={llegadasSinPapel}
              contados={delCierre.contados}
              sinPedidoPrevio={sinPedidoPrevio}
              guardando={acting}
              motivoDelFallo={motivoDelFallo}
              // ── EL PAGO AL PROVEEDOR ──────────────────────────────────────
              // El total impreso de CADA comprobante —null donde el papel no
              // lo trae—, de la misma conciliación: la hoja decide con eso si
              // el total se conoce o hay que escribirlo, igual que el servidor.
              proveedor={pedido?.proveedor?.nombre || "el proveedor"}
              // Lo que se le paga por cada papel: el total impreso o, en uno
              // sin total, la suma de sus productos (`totalAPagarDelComprobante`).
              totalesDeFacturas={(conciliacion?.grupos || []).map(
                (g) => g?.comprobante?.totalAPagar ?? null
              )}
              puedeRegistrarPago={puedeRegistrarPago}
              ubicacionDuena={ubicacionDuena}
              // Una compra por cargar llega con su cuenta ya pagada desde la
              // caja del POS: lo pagado cuenta y no se vuelve a pagar.
              yaPagado={cuentaPorPagar?.pagado || 0}
              loQueEntra={desdeMd && sinPapel ? sumaDeLosTotales(filasDeLaRecepcion) : null}
              onConfirmar={(recibidosDelCierre, pagoAlProveedor) => {
                setCerrandoRecepcion(false);
                ejecutarAccion("recibir", {
                  recibidos: recibidosDelCierre,
                  // Lo que el papel dice del fiambre que viene en kilos son
                  // kilos, y viajan en su mapa: ver `kilosDelCierre`.
                  kgRecibidos: kilosDelCierre({ filas: filasDelCierre, kgRecibidos, porDefecto: kilosPorDefecto.current }),
                  // Lo que no completa un bulto viaja como sueltas, nunca
                  // como bultos con decimales: ver `sueltasDelCierre`.
                  sueltas: sueltasDelCierre({
                    filas: filasDelCierre,
                    sinComprobante: huerfanas,
                    llegadas: llegadasSinPapel,
                    contados: delCierre.contados,
                    sueltas: delCierre.sueltas,
                  }),
                  fisicas: delCierre.fisicas,
                  pagoAlProveedor,
                  costosExcluidos: costosQueNoSeTocan(filasDelCierre),
                  // Las que entraron sin papel: el servidor les excluye el
                  // costo y las suma al total a pagar, si las tiene guardadas así.
                  llegaronSinPapel: llegaronSinPapel({
                    sinComprobante: huerfanas,
                    llegadas: llegadasSinPapel,
                    contados: recibidos,
                  }).map((d) => d.pedidoDetalleId),
                });
              }}
            />
    </>
  );

  // ── UN PEDIDO QUE NO VA A LLEGAR SE ANULA DESDE ACÁ ─────────────────────
  //
  // Golosimax #261 y Secco #256 esperaban con cero productos y sin factura, y
  // desde el celular no había cómo sacarlos: anular solo se ofrecía antes de
  // enviar (2026-10-22). Va al pie, afuera de la lista, porque esos pedidos no
  // tienen lista. La confirmación es la del borrado de factura: con números, el
  // rojo debajo del que cancela.
  const ofreceAnular = esRecepcion && puedeAnularP && sePuedeAnular(pedido.estado);
  const abrirAnular = () => {
    setErrorAlAnular(null);
    setAnulando(true);
  };
  const confirmacionDeAnular = anulando && (() => {
          const d = textoDeAnular({
            pedidoId: pedido.id,
            proveedor: pedido.proveedor?.nombre ?? null,
            productos: pedido.detalles?.length ?? 0,
            // Las facturas vivas del pedido: las de la conciliación, que ya
            // deja afuera las anuladas. Sin conciliación cargada, las del panel.
            facturas: conciliacion?.grupos?.length ?? hayComprobantes ?? 0,
          });
          return (
            <ConfirmarConNumeros
              titulo="¿Anular este pedido?"
              subtitulo={`Pedido #${pedido.id}`}
              texto={d.texto}
              aviso={d.aviso}
              error={errorAlAnular}
              textoNo="No, dejarlo"
              textoSi="Sí, anularlo"
              textoHaciendo="Anulando…"
              trabajando={acting}
              onNo={() => setAnulando(false)}
              onSi={anularDesdeLaRecepcion}
            />
          );
  })();

  if (desdeMd && esRecepcion) {
    return (
      <>
        <RecepcionDeEscritorio
          contexto={{ ...contextoDelPedido, id: pedido.id, proveedor: pedido.proveedor?.nombre || "—" }}
          sinPedidoPrevio={sinPedidoPrevio}
          sinPapel={sinPapel}
          volver={volverDeEscritorio}
          comprobantes={losComprobantes}
          arreglos={losArreglosDelPapel}
          cargando={esperandoLasLineas}
          hayLista={hayLista}
          filas={filasALaVista}
          grupos={conciliacion?.grupos || []}
          ordenDeFacturas={ordenDeFacturas}
          totalDelPapel={totalDeLasFacturas}
          noDejaRecibir={loQueNoDejaRecibir}
          ocupado={acting}
          onRecibir={() => setCerrandoRecepcion(true)}
          onTengoLaFactura={tengoLaFactura}
          revisadas={revisadas}
          corregidas={motivos}
          ocupadas={ocupadas}
          onCoincide={aceptarLoQueDiceLaFactura}
          abierta={lineaACorregir}
          onAbrir={setLineaACorregir}
          hoja={hojaDeCorregir}
          onGuardar={guardarYEsperar}
          onNoVino={guardarNoVino}
          onRefrescar={refrescarLaLinea}
          onDividir={abrirDivision}
          onModificarDivision={modificarDivision}
          onDeshacerDivision={deshacerDivisionDelRenglon}
          deshaciendo={deshaciendoDivision}
          falloDeLaDivision={falloDeLaDivision}
          sinBoleta={losSinBoleta}
          extra={
            sinPapel
              ? {
                  abierto: agregandoExtra,
                  onAbrir: () => setAgregandoExtra(true),
                  onCerrar: () => setAgregandoExtra(false),
                  contenido: buscadorDeExtra,
                }
              : null
          }
          onAnular={ofreceAnular ? abrirAnular : null}
        />
        {hayLista && lasVentanas}
        {confirmacionDeAnular}
      </>
    );
  }

  return (
    // ── EL MISMO ENVOLTORIO QUE LA RECEPCIÓN DE UNA TRANSFERENCIA ────────
    //
    // `p-2 lg:p-3` y no `p-4`. Medido a 360: con `p-4` el contenido arrancaba
    // en x=14 y medía 324; transferencias arranca en x=21 y mide 310, porque su
    // raíz agrega `p-2` sobre el `p-4` del `<main>`. Eran siete píxeles por
    // lado, y es la diferencia que hacía que las dos pantallas no midieran
    // igual por más que las piezas de adentro fueran las mismas.
    <div className="sunmi-bg w-full min-h-full p-2 lg:p-3">
      {/* ── Y SIN LA TARJETA QUE ENVOLVÍA TODO ──────────────────────────
          Acá había un `<SunmiCard>` alrededor de la pantalla entera. Ése es el
          origen de las cajas anidadas: la tarjeta de afuera, el panel adentro y
          la tabla adentro del panel, tres bordes y tres fondos uno dentro de
          otro, que es lo que se veía como rayas a los costados.
          La recepción de una transferencia no envuelve nada: sus bloques se
          apoyan directo sobre el fondo de la página, y cada uno pone su propia
          tarjeta cuando le corresponde. */}
      <>
        {/* ── EL ENCABEZADO Y LA FICHA SON DE LOS OTROS ESTADOS ───────────
            Recibiendo, el título y el Volver los pone el shell —abajo, con
            `useTituloDePagina` y `useAccionDePagina`— y la identidad del pedido
            la dice la tarjeta de contexto. Acá quedan para CONFIRMADO,
            RECIBIDO y ANULADO, que esta tanda no toca: son pantallas de
            consulta y la ficha con sus fechas es lo que se va a mirar. */}
        {!esRecepcion && (
          <>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <SunmiHeader title={`Pedido #${pedido.id}`} />
              <span
                className={`px-2 py-0.5 rounded text-xs font-medium ${
                  ESTADO_BADGE[pedido.estado] || ""
                }`}
              >
                {pedido.estado === "BORRADOR" ? "EN CURSO" : pedido.estado}
              </span>
            </div>

            <SunmiBackButton href="/modulos/compras-proveedor" />
          </div>

          {/* Info del pedido */}
          <SunmiPanel className="ring-2 ring-inset sunmi-ring shadow-sm mb-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
              <div>
                <span className="sunmi-text-muted text-xs">Proveedor</span>
                <p className="sunmi-text-strong">{pedido.proveedor?.nombre}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Depósito</span>
                <p className="sunmi-text-strong">{pedido.deposito?.nombre}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Creado</span>
                <p className="sunmi-text-strong">{formatFecha(pedido.createdAt)}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Notas</span>
                <p className="sunmi-text-strong">{pedido.notas || "-"}</p>
              </div>
            </div>

            {/* Fechas de flujo */}
            <div className="grid grid-cols-4 gap-4 text-sm mt-3 pt-3 border-t sunmi-divider">
              <div>
                <span className="sunmi-text-muted text-xs">Confirmado</span>
                <p className="sunmi-text-strong">{formatFecha(pedido.fechaConfirmado)}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Enviado</span>
                <p className="sunmi-text-strong">{formatFecha(pedido.fechaEnviado)}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Recibido</span>
                <p className="sunmi-text-strong">{formatFecha(pedido.fechaRecibido)}</p>
              </div>
              <div>
                <span className="sunmi-text-muted text-xs">Anulado</span>
                <p className={pedido.fechaAnulado ? "sunmi-text-danger" : "sunmi-text-strong"}>
                  {formatFecha(pedido.fechaAnulado)}
                </p>
              </div>
            </div>
          </SunmiPanel>
          </>
        )}

        {/* ── RECIBIENDO: DÓNDE ESTOY, EN DOS RENGLONES ───────────────────
            Reemplaza media pantalla de ficha —proveedor, depósito, creado,
            notas y cuatro fechas de las cuales dos están siempre vacías— por
            lo único que hace falta para saber dónde se está parado. */}
        {esRecepcion && (
          <TarjetaContextoDelPedido
            proveedorNombre={pedido.proveedor?.nombre || "—"}
            pedidoId={pedido.id}
            {...contextoDelPedido}
            // No hubo pedido: "0 ítems · $0,00 estimado al pedir" habla de algo
            // que nunca se encargó, y el $0,00 se lee como un error.
            nacidoDeFactura={sinPedidoPrevio}
            estado={sinPedidoPrevio ? "Llegó sin pedido" : "Esperando mercadería"}
          />
        )}

        {/* ── ACÁ ESTABA EL CARTEL NARANJA DE TRES RENGLONES ──────────────
            Decía "Pedido enviado al proveedor. Esperando mercadería." y después
            explicaba que no se marcara la recepción hasta que la mercadería
            llegara, usando "el botón Recibir mercadería al final del detalle"
            — un botón que estaba veinte centímetros más abajo.
            Lo que decía ahora lo dice el chip de la tarjeta de contexto, en una
            palabra, y el detalle de cuándo tocar qué lo resuelve que la pantalla
            ofrezca UNA sola acción por estado. */}

        {/* Los comprobantes del pedido: subir, ver, agrupar y leer. La
            conciliación línea por línea contra el pedido viene después. */}
        {losComprobantes}

        {/* ── TODO LO DE ABAJO ES EL CONTEO CONTRA EL PEDIDO ──────────────
            Recibiendo y sin ningún comprobante todavía, no se dibuja: en ese
            estado lo único que hay para hacer es sacarle una foto a la factura,
            y 197 tarjetas debajo del bloque que lo pide son exactamente lo que
            hacía falta scrollear para encontrarlo.

            Aparece cuando hay un comprobante —porque entonces hay algo que
            conciliar— o cuando se eligió "Llegó sin factura", que es la misma
            lista con las líneas del pedido.

            El rediseño de estas líneas y de la hoja de corregir es la tanda
            siguiente: necesita dos columnas que hoy no existen —el motivo de la
            diferencia y las unidades sueltas— y eso es una migración. */}
        {/* ── RECIBIENDO: LA LISTA NUEVA, CON PAPEL O SIN ÉL ─────────────
            En el orden del papel, con los cuatro filtros y la hoja de corregir.
            Reemplaza al detalle viejo, que dibujaba una tarjeta por línea del
            PEDIDO con una oración adentro —"Pediste 1 bulto a $30780.00. Ningún
            comprobante la trajo."— y los tres marcos anidados que desbordaban.
            Si se eligió "Llegó sin factura" es esta misma lista, sin papel. */}
        {/* ── ACÁ ESTABA LA LISTA DEL PEDIDO YA RECIBIDO ────────────────
            Se fue entera: un pedido RECIBIDO devuelve otra pantalla mucho más
            arriba, y esto quedaba inalcanzable. Una rama muerta que se lee como
            viva es peor que no tenerla — la próxima persona la toca creyendo
            que dibuja algo. */}
        {/* ── EL PAPEL QUE NO CIERRA SE ARREGLA ACÁ, ARRIBA DE TODO ──────
            Es el mismo bloque que la receta —`AsiLoEntendio`— y la diferencia
            es qué pasa con lo que se elige: allá solo recalcula en pantalla,
            acá se guarda en la línea del comprobante y el papel se vuelve a
            verificar con la misma puerta que usa la lectura.

            ── Y ACÁ ESTUVO SIN DIBUJARSE NUNCA ───────────────────────────
            Nació metido adentro de `(!esRecepcion || sinFactura)`, que es la
            rama del pedido SIN papel. O sea que el bloque que existe para
            arreglar un papel solo se dibujaba cuando no había ninguno: en el
            #242, con su comprobante leído y sin cerrar, la condición daba falso
            y no aparecía nada.

            Su candado estaba en VERDE, porque afirmaba que el bloque va antes
            de la conciliación EN EL ARCHIVO — y los dos estaban adentro de la
            misma rama muerta. Es el defecto que CLAUDE.md llama "un candado
            montado sobre algo que nunca ocurre": no falla, no avisa, y cierra
            la pregunta. Ahora el candado exige además que NO esté anidado ahí.

            Va afuera de las dos ramas a propósito: el papel que no cierra hay
            que poder arreglarlo se dibuje la lista que se dibuje. */}
        {losArreglosDelPapel}
        {esperandoLasLineas}
        {/* Sin la lista no está la tarjeta que lo ofrece, y la salida tiene que
            estar igual. */}
        {sinPapel && falloLaConciliacion && !conciliacion && (
          <SunmiButton
            color="slate"
            type="button"
            onClick={tengoLaFactura}
            className="w-full min-h-toque justify-center text-sm3"
          >
            {TEXTO_TENGO_LA_FACTURA}
          </SunmiButton>
        )}

        {/* ── LA RECEPCIÓN, UNA SOLA ──────────────────────────────────────
            Con papel o sin él (`hayLista`): la lista, la tarjeta, las dos hojas
            y el botón son los mismos. */}
        {hayLista && (
          <>
            {falloDeLaDivision && <p className="text-sm2 sunmi-text-danger break-words">{falloDeLaDivision}</p>}
            <ListaDeLaFactura
              sinPapel={sinPapel}
              onTengoLaFactura={sinPapel ? tengoLaFactura : null}
              // Dividir un renglón: solo con papel, y la lista decide en cuáles.
              onDividir={sinPapel ? null : abrirDivision}
              onModificarDivision={sinPapel ? null : modificarDivision}
              onDeshacerDivision={sinPapel ? null : deshacerDivisionDelRenglon}
              ocupado={deshaciendoDivision}
              // NACIÓ DE UNA FACTURA: no hubo pedido, así que la tarjeta no
              // puede decir "Pediste". Viaja desde acá porque es un hecho del
              // PEDIDO, y deducirlo en la tarjeta —"no tiene cantidad pedida"—
              // sería el segundo criterio de siempre: una línea no pedida de un
              // pedido normal se ve igual.
              sinPedidoPrevio={sinPedidoPrevio}
              comprobante={comprobanteActivo}
              // Lo que factura el papel, para el rótulo "Factura". Sale del
              // comprobante activo y no de sumar renglones: sumar solo puede
              // dar el total de los que se pudieron comparar.
              totalDelPapel={totalDeLasFacturas}
              // De cualquiera de los papeles del pedido: el primero que lo tenga.
              avisoDeImpuestos={
                (conciliacion?.grupos || []).map((g) => g?.comprobante?.avisoDeImpuestos).find(Boolean) ?? null
              }
              filas={filasALaVista}
              onCorregir={setLineaACorregir}
              onCoincide={aceptarLoQueDiceLaFactura}
              ocupadas={ocupadas}
              revisadas={revisadas}
              // Lo que vino sin pedirse, sin papel: el "Agregar producto" de la
              // recepción, que ya existía y se muda acá con su búsqueda y su
              // ruta. Con papel lo que no se pidió lo trae el papel.
              // Con papel: los productos del pedido que no están en ninguna
              // boleta, en su grupo, debajo de los de los comprobantes. Sin
              // pedido previo no hay ninguno: todo sale del papel.
              despuesDeLista={
                sinPapel ? (
                  panelAgregarProducto
                ) : (
                  <ProductosSinBoleta {...losSinBoleta} />
                )
              }
              accionDelPie={
                <>
                {/* Un surtido sin dividir no se recibe, ni una factura del chat
                    con renglones sin producto: los frena el servidor
                    (`renglonesDeSurtidoSinDividir`, `renglonesSinProductoDelMcp`)
                    y la pantalla lo dice antes. */}
                {loQueNoDejaRecibir && <p className="text-sm2 sunmi-text-warning break-words">{loQueNoDejaRecibir}</p>}
                <SunmiButton
                  color="amber"
                  type="button"
                  disabled={acting || loQueNoDejaRecibir != null}
                  // ── ACÁ HABÍA UN `confirm()` DEL NAVEGADOR ──────────────
                  //
                  // "Solo continuar si la mercadería llegó físicamente", que se
                  // acepta sin leer — y detrás el servidor daba por recibido
                  // todo lo pedido, incluidas las líneas que ningún comprobante
                  // trajo. Ahora abre la hoja de cierre, que pregunta por esas
                  // líneas una por una y dice qué queda a medias.
                  onClick={() => setCerrandoRecepcion(true)}
                  // El alto de la barra de acción del módulo, el mismo que usa
                  // el bloque de la factura: `w-full min-h-botonFoto`. Antes
                  // era un botón encogido al lado de cuatro renglones de
                  // números, y por eso se montaba encima del porcentaje.
                  className="w-full min-h-botonFoto justify-center text-sm3 font-bold"
                >
                  {acting ? "Procesando..." : "Recibir mercadería"}
                </SunmiButton>
                </>
              }
            />
            <HojaCorregirLinea
              {...hojaDeCorregir}
              fila={lineaACorregir}
              abierta={!!lineaACorregir}
              onCerrar={() => {
                hojaDeCorregir.onCerrar();
                setLineaACorregir(null);
              }}
              onGuardar={guardarCorreccion}
              onPapelGuardado={refrescarLaLinea}
              onNoVino={async (fila, noVino) => {
                const r = await guardarNoVino(fila, noVino);
                if (r?.ok) setLineaACorregir(null);
                return r;
              }}
              // El eco optimista manda mientras exista; si no, lo que dice la
              // base. La misma regla que usa la lista, y por eso el botón
              // "Desmarcar" aparece justo cuando el tilde está puesto.
              revisada={
                revisadas[claveDeFila(lineaACorregir)] ?? lineaACorregir?.revisada === true
              }
            />
            {lasVentanas}
          </>
        )}

        {/* Un pedido que no va a llegar se anula desde acá (`ofreceAnular`). */}
        {ofreceAnular && (
          <div className="mt-6 flex flex-col">
            <SunmiButton
              color="red"
              type="button"
              disabled={acting}
              onClick={abrirAnular}
              className="w-full min-h-toque justify-center text-sm3"
            >
              Anular pedido
            </SunmiButton>
          </div>
        )}
        {confirmacionDeAnular}

        {/* ── LA RAMA VIEJA YA NO EXISTE RECIBIENDO ───────────────────────
            Acá caía "Llegó sin factura": "Detalle (N productos)" con las
            líneas del pedido en tarjetas escritas a mano, "Agregar producto
            extra" y un "Recibir mercadería" con `confirm()` que no podía
            cerrar —mandaba el cierre sin total a pagar y el rechazo iba a una
            hoja que acá no estaba montada—. Se borró: sin factura es la misma
            recepción de arriba, sin papel.

            Queda para los estados de consulta —CONFIRMADO y ANULADO—, que
            esta tanda no toca. Nunca para un pedido nacido de factura: el
            pedido 240 de Paty mostró acá "Detalle (0 productos)" con un
            comprobante subido dos centímetros más arriba. */}
        {!esRecepcion && !sinPedidoPrevio && (
          <>
          {/* ── ACÁ ESTABA "FACTURA Y GANANCIA" ────────────────────────────
              Cuatro campos para teclear a mano: total factura (calculado),
              total real, número y fecha. Los tres que se cargaban a mano los
              trae la factura leída —`numero`, `fecha` y `totalLeido` de
              `ComprobanteProveedor`— y ahora `recibir/[id]` los toma de ahí
              cuando la pantalla no los manda.

              Pedirlos al lado del botón que los completa solo era ofrecer dos
              caminos para lo mismo, y el manual es el que se equivoca.

              LO QUE LA FOTO NO PUEDE LLENAR: el total cuando el papel no trae
              total impreso. Ese caso tiene su propio estado —SIN_TOTAL— y la
              lectura devuelve `totalLeido` en null a propósito, sin inventar la
              suma de las líneas. Queda anotado para la tanda del cierre, que es
              donde se decide qué se exige antes de pasar a RECIBIDO. */}

          {/* Detalle de productos */}
          <SunmiPanel className="ring-2 ring-inset sunmi-ring shadow-sm mb-4">
            <div className="flex items-center gap-2 flex-wrap pb-2 mb-3 border-b sunmi-divider">
              <h3 className="text-[13px] font-semibold sunmi-text-strong">
                Detalle ({pedido.detalles?.length || 0}{" "}
                {pedido.detalles?.length === 1 ? "producto" : "productos"})
              </h3>
            </div>

            {/* ── ACÁ VIVÍA EL EDITOR DE BORRADOR, Y SE BORRÓ ENTERO ──────────
                La tabla de escritorio, las tarjetas de mobile y el banner "Estás
                editando un borrador" colgaban todos de `esBorrador`, que es siempre
                falso por el `return null` de más arriba: no se dibujaron nunca.

                NO SE CONECTARON, SE BORRARON, y es una decisión de negocio y no de
                plomería: BORRADOR es "todavía se está armando" y se edita en
                `/nueva`; ENVIADO es "ya se armó". Lo que cambia después no lo hace
                uno —lo hace el proveedor, que manda de menos o cobra distinto— y eso
                se captura CONTRA LA BOLETA al recibir, que es a lo que vino el
                módulo de comprobantes. Editar el pedido acá sería reescribir lo que
                se pidió para que coincida con lo que llegó, y así la diferencia
                —que es el dato— desaparece.

                La recepción, con papel o sin él, es la lista de más arriba. */}
          </SunmiPanel>

          {/* Acciones */}
          <div className="flex justify-end gap-3">
            {["BORRADOR", "CONFIRMADO"].includes(pedido.estado) && (
              <SunmiButton
                color="red"
                disabled={acting}
                onClick={() => {
                  if (!confirm("¿Anular este pedido? Esta acción no se puede deshacer.")) return;
                  ejecutarAccion("anular");
                }}
              >
                {acting ? "Procesando..." : "Anular pedido"}
              </SunmiButton>
            )}

            {pedido.estado === "BORRADOR" && (
              <SunmiButton
                color="amber"
                disabled={acting}
                onClick={() => ejecutarAccion("confirmar")}
              >
                {acting ? "Procesando..." : "Confirmar pedido"}
              </SunmiButton>
            )}

            {pedido.estado === "CONFIRMADO" && (
              <>
                {/* Los dos del proveedor: sin precios. */}
                <SunmiButton color="slate" onClick={descargarPdfDelProveedor}>
                  PDF para el proveedor
                </SunmiButton>
                <SunmiButton color="slate" onClick={copiarTextoDelProveedor}>
                  Copiar para el proveedor
                </SunmiButton>
                {/* Y los dos de adentro. Van con la palabra "prefactura" porque es
                    lo que distingue un documento del otro: el que lleva los costos
                    no se le manda a nadie. */}
                <SunmiButton color="slate" onClick={descargarPrefactura}>
                  Descargar prefactura
                </SunmiButton>
                <SunmiButton color="slate" onClick={copiarTextoDeLaPrefactura}>
                  Copiar prefactura
                </SunmiButton>
                <SunmiButton
                  color="cyan"
                  disabled={acting}
                  onClick={() => {
                    if (!confirm("¿Confirmás que este pedido ya fue enviado al proveedor?")) return;
                    ejecutarAccion("enviar");
                  }}
                >
                  {acting ? "Procesando..." : "Marcar como enviado"}
                </SunmiButton>
              </>
            )}

            {/* ── ACÁ ESTABA EL "RECIBIR MERCADERÍA" DE LA RAMA VIEJA ─────────
                Con un `confirm()` del navegador y sin pasar por la hoja de
                cierre, así que el cierre viajaba sin el total a pagar y la ruta
                lo rechazaba. Recibir es siempre el botón de la lista de arriba,
                que abre la hoja. */}
          </div>
          </>
        )}
      </>
    </div>
  );
}
