"use client";

// RECIBIR MERCADERÍA EN LA COMPUTADORA (desde 768 px).
//
// Entre f0238d9b (2026-09-20) y el 2026-12-29 no existió: el rediseño del
// celular se llevó la tabla y la pantalla quedaba vacía desde `md`.
//
// ── NO CALCULA NI PIDE NADA ───────────────────────────────────────────────
//
// Los pedidos ya filtrados, el total, el más viejo y el alta sin pedido llegan
// de `recepcion/page.jsx`, que es quien los calcula para el celular. Acá solo
// se dibujan. Los días de espera de un renglón salen de `diasEsperando`, la
// misma función que usa la tarjeta del celular.
//
// ── NADA CAMBIA DE LUGAR ──────────────────────────────────────────────────
//
// El período, el buscador, el resumen y cada columna tienen su lugar fijo
// (2026-12-30): lo que hay adentro —cargando, vacío, uno u ocho pedidos— no
// mueve a nadie.
//
// El título lo pone el shell. El Volver va acá porque la fila del shell que lo
// dibuja es solo del celular.

import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiTable from "@/components/sunmi/SunmiTable";

import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import ElegirProveedor from "@/components/compras-proveedor/ElegirProveedor";
import { TITULO_SIN_PEDIDO } from "@/components/compras-proveedor/EntradaSinPedido";
import { DIAS_OPERATIVO } from "@/components/compras-proveedor/usePedidosProveedor";
import { diasEsperando } from "@/lib/compras-proveedor/diasDePedidos";
import { fechaHoraAR } from "@/lib/fechas/formatearFechaHora";
import { formatearMoneda } from "@/lib/moneda";

const enDias = (n) => `${n} ${n === 1 ? "día" : "días"}`;
const fechaDeEnvio = (p) => p.fechaEnviado || p.createdAt;

/**
 * "8 pedidos esperando · $28.920.931,76 estimado al pedir · el más viejo hace
 * 28 días". Con un solo pedido no hay un más viejo: se dice cuándo se envió.
 */
function resumenDe({ cantidad, total, dias, buscando }) {
  if (cantidad === 0) return buscando ? "Sin coincidencias" : "Sin pedidos esperando";
  const estimado = `${formatearMoneda(total)} estimado al pedir`;
  if (cantidad === 1) {
    return `1 pedido esperando · ${estimado} · enviado ${dias === 0 ? "hoy" : `hace ${enDias(dias)}`}`;
  }
  return `${cantidad} pedidos esperando · ${estimado} · el más viejo${dias === 0 ? ", de hoy" : ` hace ${enDias(dias)}`}`;
}

function Espera({ pedido }) {
  const dias = diasEsperando([pedido]);
  return (
    <span className={dias > DIAS_OPERATIVO ? "font-semibold sunmi-text-danger" : ""}>
      {dias === 0 ? "Hoy" : enDias(dias)}
    </span>
  );
}

const NUMERO = "tabular-nums whitespace-nowrap";

// Los anchos van en el encabezado: con `table-fixed` manda la primera fila, que
// es la misma cargando, vacía y con pedidos. Suman 100.
const columnas = (onRecibir) => [
  {
    clave: "id",
    titulo: "Pedido",
    thClassName: "w-8p",
    tdClassName: "font-bold sunmi-text-strong",
    render: (p) => `#${p.id}`,
  },
  { clave: "proveedorNombre", titulo: "Proveedor", thClassName: "w-18p", tdClassName: "break-words" },
  {
    clave: "enviado",
    titulo: "Enviado",
    thClassName: "w-15p",
    tdClassName: "whitespace-nowrap sunmi-text-muted",
    render: (p) => fechaHoraAR(fechaDeEnvio(p)),
  },
  {
    clave: "espera",
    titulo: "Espera",
    thClassName: "w-9p",
    tdClassName: "whitespace-nowrap",
    render: (p) => <Espera pedido={p} />,
  },
  { clave: "cantItems", titulo: "Productos", align: "der", thClassName: "w-10p", tdClassName: NUMERO },
  {
    clave: "totalEstimado",
    titulo: "Estimado al pedir",
    align: "der",
    thClassName: "w-15p",
    tdClassName: NUMERO,
    render: (p) => formatearMoneda(p.totalEstimado ?? 0),
  },
  {
    clave: "totalFacturado",
    titulo: "Te facturó",
    align: "der",
    thClassName: "w-14p",
    tdClassName: NUMERO,
    render: (p) => (p.totalFacturado != null ? formatearMoneda(p.totalFacturado) : "—"),
  },
  {
    clave: "accion",
    titulo: "",
    align: "der",
    // Entre 768 y 980 px la tabla no entra y se desplaza: ahí esta columna queda
    // fija a la derecha, y donde entra entera es una más (`sunmi-columna-fija`).
    thClassName: "w-11p sunmi-columna-fija",
    tdClassName: "sunmi-columna-fija",
    // El fondo de tarjeta es lo que lo separa de la fila cuando el mouse la
    // pinta: sin él, el botón toma el color de la fila y se pierde.
    render: (p) => (
      <SunmiButton
        type="button"
        color="ghost"
        className="border sunmi-border-accent sunmi-text-accent sunmi-bg-card-opaca"
        aria-label={`Recibir el pedido #${p.id}`}
        onClick={() => onRecibir(p)}
      >
        Recibir
      </SunmiButton>
    ),
  },
];

/**
 * La fila de arriba, la misma en los dos pasos y en el pedido abierto: así el
 * Volver no cambia de lugar. Si no entra todo en un renglón, los botones pasan ARRIBA
 * (`wrap-reverse`) y el Volver sigue en la misma esquina.
 */
export function FilaDeArriba({ children, botones }) {
  return (
    <div className="flex flex-wrap-reverse items-center gap-3">
      {children}
      <div className="ml-auto h-12 flex items-center gap-2">{botones}</div>
    </div>
  );
}

/**
 * @param {object[]} pedidos       los `visibles` de la página
 * @param {string} mensajeVacio    el mismo texto que dice el celular
 * @param {object} sinPedido       el paso de elegir proveedor: `{ eligiendo,
 *   onAbrir, onVolver, error, proveedores, filtro, onFiltro, onElegir }`
 */
export default function RecibirMercaderiaEscritorio({
  selector,
  busqueda,
  onBusqueda,
  placeholder,
  pedidos,
  total,
  diasDelMasViejo,
  cargando,
  mensajeVacio,
  onRecibir,
  sinPedido,
}) {
  if (sinPedido.eligiendo) {
    return (
      <div className="w-full flex flex-col gap-3">
        <FilaDeArriba botones={<SunmiBackButton onVolver={sinPedido.onVolver} />} />
        <div className="mx-auto w-full max-w-xl flex flex-col gap-renglon">
          {sinPedido.error && (
            <p className="text-sm3 sunmi-text-danger break-words" role="alert">
              {sinPedido.error}
            </p>
          )}
          <ElegirProveedor
            proveedores={sinPedido.proveedores}
            filtro={sinPedido.filtro}
            onFiltro={sinPedido.onFiltro}
            onElegir={sinPedido.onElegir}
          />
        </div>
      </div>
    );
  }

  // `visibles` llega en el orden de prioridad de la lista compartida.
  const filas = [...pedidos].sort((a, b) => new Date(fechaDeEnvio(b)) - new Date(fechaDeEnvio(a)));

  return (
    <div className="w-full flex flex-col gap-3">
      <FilaDeArriba
        botones={
          <>
            <SunmiButton type="button" color="slate" onClick={sinPedido.onAbrir}>
              {TITULO_SIN_PEDIDO}
            </SunmiButton>
            <SunmiBackButton href="/modulos/compras" />
          </>
        }
      >
        <SelectorDePeriodo {...selector} tamano="compacto" lugarFijo />
      </FilaDeArriba>

      {/* Por debajo de 1024 el resumen no entra al lado y va siempre abajo. */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <SunmiInput
          type="text"
          value={busqueda}
          onChange={(e) => onBusqueda(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="lg:flex-1 min-w-0 min-h-boton text-sm3"
        />
        {/* Mientras carga no se sabe cuántos hay: el lugar queda reservado. */}
        <p
          className="w-full lg:w-resumenRecibir shrink-0 text-sm3 font-semibold sunmi-text-muted tabular-nums"
          data-resumen
        >
          {cargando
            ? "\u00a0"
            : resumenDe({
                cantidad: pedidos.length,
                total,
                dias: diasDelMasViejo,
                buscando: Boolean(busqueda.trim()),
              })}
        </p>
      </div>

      {/* La caja va afuera de la `<table>`: con `border-collapse` una tabla no
          redondea sus esquinas. Es la misma de `TablaGastos`. */}
      <div className="overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card sunmi-caja-de-tabla">
        <SunmiTable
          columnas={columnas(onRecibir)}
          filas={filas}
          densidad="comoda"
          vacio={cargando ? <SunmiLoader /> : mensajeVacio}
          claseFila={() => "text-sm3"}
          className="w-full min-w-tablaRecibir table-fixed text-sm3"
        />
      </div>
    </div>
  );
}
