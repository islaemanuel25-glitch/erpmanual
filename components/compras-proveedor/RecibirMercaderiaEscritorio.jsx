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
// se dibujan, con el molde que comparte con Pedidos pendientes
// (`BandejaDePedidosEscritorio`).

import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import SunmiButton from "@/components/sunmi/SunmiButton";

import BandejaDePedidosEscritorio, {
  CLASE_BOTON_DE_FILA,
  COLUMNA,
  FilaDeArriba,
  NUMERO,
  resumenDeLaBandeja,
} from "@/components/compras-proveedor/BandejaDePedidosEscritorio";
import ElegirProveedor from "@/components/compras-proveedor/ElegirProveedor";
import { TITULO_SIN_PEDIDO } from "@/components/compras-proveedor/EntradaSinPedido";
import { formatearMoneda } from "@/lib/moneda";

const PALABRAS = Object.freeze({
  uno: "pedido esperando",
  varios: "pedidos esperando",
  aclaracion: "estimado al pedir",
  verbo: "enviado",
});

const columnas = (onRecibir) => [
  COLUMNA.pedido("w-8p"),
  COLUMNA.proveedor("w-18p"),
  COLUMNA.fecha("Enviado", "w-15p"),
  COLUMNA.dias("Espera", "w-9p"),
  COLUMNA.productos("w-10p"),
  COLUMNA.estimado("w-15p"),
  {
    clave: "totalFacturado",
    titulo: "Te facturó",
    align: "der",
    thClassName: "w-14p",
    tdClassName: NUMERO,
    render: (p) => (p.totalFacturado != null ? formatearMoneda(p.totalFacturado) : "—"),
  },
  COLUMNA.accion("w-11p", (p) => (
    <SunmiButton
      type="button"
      color="ghost"
      className={CLASE_BOTON_DE_FILA}
      aria-label={`Recibir el pedido #${p.id}`}
      onClick={() => onRecibir(p)}
    >
      Recibir
    </SunmiButton>
  )),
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

  return (
    <BandejaDePedidosEscritorio
      selector={selector}
      botones={
        <>
          <SunmiButton type="button" color="slate" onClick={sinPedido.onAbrir}>
            {TITULO_SIN_PEDIDO}
          </SunmiButton>
          <SunmiBackButton href="/modulos/compras" />
        </>
      }
      busqueda={busqueda}
      onBusqueda={onBusqueda}
      // Mientras carga no se sabe cuántos hay.
      resumen={
        cargando
          ? null
          : resumenDeLaBandeja(
              { cantidad: pedidos.length, total, dias: diasDelMasViejo, buscando: Boolean(busqueda.trim()) },
              PALABRAS
            )
      }
      columnas={columnas(onRecibir)}
      pedidos={pedidos}
      cargando={cargando}
      mensajeVacio={mensajeVacio}
      caja="sunmi-caja-de-tabla"
      anchoMinimo="min-w-tablaRecibir"
    />
  );
}
