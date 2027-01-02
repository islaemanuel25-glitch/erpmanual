"use client";

// PEDIDOS PENDIENTES EN LA COMPUTADORA (desde 768 px).
//
// Diseño: Figma EVJ2KvVCrY0oVSowfboymQ, 545:483. El molde es el de Recibir
// mercadería (`BandejaDePedidosEscritorio`). No calcula ni pide nada: todo
// llega de `pendientes/page.jsx`, que lo calcula una vez para los dos anchos.

import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import SunmiButton from "@/components/sunmi/SunmiButton";

import BandejaDePedidosEscritorio, {
  CLASE_BOTON_DE_ANULAR,
  CLASE_BOTON_DE_FILA,
  COLUMNA,
  resumenDeLaBandeja,
} from "@/components/compras-proveedor/BandejaDePedidosEscritorio";

const PALABRAS = Object.freeze({
  uno: "pedido pendiente",
  varios: "pedidos pendientes",
  aclaracion: "estimado",
  verbo: "creado",
});

const columnas = ({ estadoDe, accionesDe }) => [
  COLUMNA.pedido("w-7p"),
  COLUMNA.proveedor("w-15p"),
  COLUMNA.fecha("Creado", "w-13p"),
  COLUMNA.dias("Hace", "w-8p"),
  {
    clave: "estado",
    titulo: "Estado",
    thClassName: "w-12p",
    tdClassName: "whitespace-nowrap sunmi-text-accent",
    render: estadoDe,
  },
  COLUMNA.productos("w-9p"),
  COLUMNA.estimado("w-13p"),
  COLUMNA.accion("w-23p", (p) => (
    <div className="flex items-center justify-end gap-2">
      {accionesDe(p).map(({ texto, peligro, onClick }) => (
        <SunmiButton
          key={texto}
          type="button"
          color="ghost"
          className={`whitespace-nowrap ${peligro ? CLASE_BOTON_DE_ANULAR : CLASE_BOTON_DE_FILA}`}
          aria-label={`${peligro ? `${texto} pedido` : texto} #${p.id}`}
          onClick={onClick}
        >
          {texto}
        </SunmiButton>
      ))}
    </div>
  )),
];

/**
 * @param {object[]} pedidos      los `visibles` de la página
 * @param {boolean} sinDatos      cargando, o no se pudieron traer: no se sabe
 *                                cuántos hay y el resumen no dice nada
 * @param {string} mensajeVacio   el mismo texto que dice el celular
 * @param {(p) => string} estadoDe
 * @param {(p) => Array<{ texto, peligro, onClick }>} accionesDe  los botones que
 *                                lleva cada pedido, los mismos del celular
 */
export default function PedidosPendientesEscritorio({
  selector,
  busqueda,
  onBusqueda,
  pedidos,
  total,
  diasDelMasViejo,
  cargando,
  sinDatos,
  mensajeVacio,
  estadoDe,
  accionesDe,
}) {
  return (
    <BandejaDePedidosEscritorio
      selector={selector}
      botones={<SunmiBackButton href="/modulos/compras" />}
      busqueda={busqueda}
      onBusqueda={onBusqueda}
      resumen={
        sinDatos
          ? null
          : resumenDeLaBandeja(
              { cantidad: pedidos.length, total, dias: diasDelMasViejo, buscando: Boolean(busqueda.trim()) },
              PALABRAS
            )
      }
      columnas={columnas({ estadoDe, accionesDe })}
      pedidos={pedidos}
      cargando={cargando}
      mensajeVacio={mensajeVacio}
      caja="sunmi-caja-de-pendientes"
      anchoMinimo="min-w-tablaPendientes"
    />
  );
}
