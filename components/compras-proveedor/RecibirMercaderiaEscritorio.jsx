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
// El título lo pone el shell. El Volver va acá porque la fila del shell que lo
// dibuja es solo del celular.

import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import { TIPOS_DE_BOTON_ANCHO } from "@/components/sunmi/SunmiBotonAncho";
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

/** "8 pedidos esperando · $28.920.931,76 estimado al pedir · el más viejo hace 28 días" */
function resumenDe({ cantidad, total, diasDelMasViejo }) {
  if (cantidad === 0) return "Sin pedidos esperando";
  return [
    `${cantidad} ${cantidad === 1 ? "pedido esperando" : "pedidos esperando"}`,
    `${formatearMoneda(total)} estimado al pedir`,
    `el más viejo hace ${enDias(diasDelMasViejo)}`,
  ].join(" · ");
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
const CONTORNO = TIPOS_DE_BOTON_ANCHO.secundario;

const columnas = (onRecibir) => [
  { clave: "id", titulo: "Pedido", tdClassName: "font-bold sunmi-text-strong", render: (p) => `#${p.id}` },
  { clave: "proveedorNombre", titulo: "Proveedor" },
  {
    clave: "enviado",
    titulo: "Enviado",
    tdClassName: "whitespace-nowrap sunmi-text-muted",
    render: (p) => fechaHoraAR(fechaDeEnvio(p)),
  },
  { clave: "espera", titulo: "Espera", tdClassName: "whitespace-nowrap", render: (p) => <Espera pedido={p} /> },
  { clave: "cantItems", titulo: "Productos", align: "der", tdClassName: NUMERO },
  {
    clave: "totalEstimado",
    titulo: "Estimado al pedir",
    align: "der",
    tdClassName: NUMERO,
    render: (p) => formatearMoneda(p.totalEstimado ?? 0),
  },
  {
    clave: "totalFacturado",
    titulo: "Te facturó",
    align: "der",
    tdClassName: NUMERO,
    render: (p) => (p.totalFacturado != null ? formatearMoneda(p.totalFacturado) : "—"),
  },
  {
    clave: "accion",
    titulo: "",
    align: "der",
    render: (p) => (
      <SunmiButton
        type="button"
        color={CONTORNO.color}
        className={CONTORNO.clase}
        aria-label={`Recibir el pedido #${p.id}`}
        onClick={() => onRecibir(p)}
      >
        Recibir
      </SunmiButton>
    ),
  },
];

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
      <div className="mx-auto w-full max-w-xl flex flex-col gap-renglon">
        <div>
          <SunmiBackButton onVolver={sinPedido.onVolver} />
        </div>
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
    );
  }

  // `visibles` llega en el orden de prioridad de la lista compartida.
  const filas = [...pedidos].sort((a, b) => new Date(fechaDeEnvio(b)) - new Date(fechaDeEnvio(a)));

  return (
    <div className="w-full flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SelectorDePeriodo {...selector} tamano="compacto" />
        <div className="flex items-center gap-2">
          <SunmiButton type="button" color="slate" onClick={sinPedido.onAbrir}>
            {TITULO_SIN_PEDIDO}
          </SunmiButton>
          <SunmiBackButton href="/modulos/compras" />
        </div>
      </div>

      {/* El buscador se queda con lo que sobra; si el resumen no entra al lado,
          baja a otro renglón en vez de aplastarlo. */}
      <div className="flex flex-wrap items-center gap-3">
        <SunmiInput
          type="text"
          value={busqueda}
          onChange={(e) => onBusqueda(e.target.value)}
          placeholder={placeholder}
          aria-label={placeholder}
          className="flex-1 min-w-64 text-sm3"
        />
        {!cargando && (
          <span className="text-sm3 font-semibold sunmi-text-muted tabular-nums">
            {resumenDe({ cantidad: pedidos.length, total, diasDelMasViejo })}
          </span>
        )}
      </div>

      {/* La caja va afuera de la `<table>`: con `border-collapse` una tabla no
          redondea sus esquinas. Es la misma de `TablaGastos`. */}
      <div className="overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card">
        <SunmiTable
          columnas={columnas(onRecibir)}
          filas={filas}
          densidad="comoda"
          vacio={cargando ? <SunmiLoader /> : mensajeVacio}
          claseFila={() => "text-sm3"}
          className="text-sm3"
        />
      </div>
    </div>
  );
}
