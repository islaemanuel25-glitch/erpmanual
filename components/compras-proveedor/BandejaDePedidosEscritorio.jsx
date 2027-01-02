"use client";

// UNA BANDEJA DE PEDIDOS EN LA COMPUTADORA: RECIBIR MERCADERÍA Y PEDIDOS PENDIENTES.
//
// Salió de `RecibirMercaderiaEscritorio` cuando Pedidos pendientes pidió el
// mismo molde (2027-01-02). Acá vive lo que las dos tienen en común: la fila de
// arriba, el buscador con el resumen, la caja de la tabla y las columnas que se
// repiten. Cada pantalla pone sus palabras, sus anchos y sus botones.
//
// ── NADA CAMBIA DE LUGAR ──────────────────────────────────────────────────
//
// El período, el buscador, el resumen y cada columna tienen su lugar fijo
// (2026-12-30): lo que hay adentro —cargando, vacío, uno u ocho pedidos— no
// mueve a nadie.
//
// El título lo pone el shell. El Volver va acá porque la fila del shell que lo
// dibuja es solo del celular.

import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiTable from "@/components/sunmi/SunmiTable";

import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import { DIAS_OPERATIVO } from "@/components/compras-proveedor/usePedidosProveedor";
import { PLACEHOLDER_BUSCADOR } from "@/lib/compras-proveedor/buscarPedidos";
import { diasEsperando } from "@/lib/compras-proveedor/diasDePedidos";
import { fechaHoraAR } from "@/lib/fechas/formatearFechaHora";
import { formatearMoneda } from "@/lib/moneda";

const enDias = (n) => `${n} ${n === 1 ? "día" : "días"}`;
const fechaDelPedido = (p) => p.fechaEnviado || p.createdAt;

/**
 * "8 pedidos esperando · $28.920.931,76 estimado al pedir · el más viejo hace
 * 28 días". Con un solo pedido no hay un más viejo: se dice cuándo se envió.
 *
 * @param palabras  `{ uno, varios, aclaracion, verbo }`: "pedido esperando",
 *                  "pedidos esperando", "estimado al pedir", "enviado"
 */
export function resumenDeLaBandeja({ cantidad, total, dias, buscando }, { uno, varios, aclaracion, verbo }) {
  if (cantidad === 0) return buscando ? "Sin coincidencias" : `Sin ${varios}`;
  const estimado = `${formatearMoneda(total)} ${aclaracion}`;
  if (cantidad === 1) return `1 ${uno} · ${estimado} · ${verbo} ${dias === 0 ? "hoy" : `hace ${enDias(dias)}`}`;
  return `${cantidad} ${varios} · ${estimado} · el más viejo${dias === 0 ? ", de hoy" : ` hace ${enDias(dias)}`}`;
}

function Dias({ pedido }) {
  const dias = diasEsperando([pedido]);
  return (
    <span className={dias > DIAS_OPERATIVO ? "font-semibold sunmi-text-danger" : ""}>
      {dias === 0 ? "Hoy" : enDias(dias)}
    </span>
  );
}

// El fondo de tarjeta es lo que separa al botón de la fila cuando el mouse la
// pinta: sin él toma el color de la fila y se pierde.
export const CLASE_BOTON_DE_FILA = "border sunmi-border-accent sunmi-text-accent sunmi-bg-card-opaca";
export const CLASE_BOTON_DE_ANULAR = "border sunmi-border-danger sunmi-text-danger sunmi-bg-card-opaca";

export const NUMERO = "tabular-nums whitespace-nowrap";

// Las columnas de las dos bandejas. Los anchos van en el encabezado: con
// `table-fixed` manda la primera fila, que es la misma cargando, vacía y con
// pedidos. Los de cada pantalla suman 100.
export const COLUMNA = Object.freeze({
  pedido: (ancho) => ({
    clave: "id",
    titulo: "Pedido",
    thClassName: ancho,
    tdClassName: "font-bold sunmi-text-strong",
    render: (p) => `#${p.id}`,
  }),
  proveedor: (ancho) => ({
    clave: "proveedorNombre",
    titulo: "Proveedor",
    thClassName: ancho,
    tdClassName: "break-words",
  }),
  fecha: (titulo, ancho) => ({
    clave: "fecha",
    titulo,
    thClassName: ancho,
    tdClassName: "whitespace-nowrap sunmi-text-muted",
    render: (p) => fechaHoraAR(fechaDelPedido(p)),
  }),
  dias: (titulo, ancho) => ({
    clave: "dias",
    titulo,
    thClassName: ancho,
    tdClassName: "whitespace-nowrap",
    render: (p) => <Dias pedido={p} />,
  }),
  productos: (ancho) => ({
    clave: "cantItems",
    titulo: "Productos",
    align: "der",
    thClassName: ancho,
    tdClassName: NUMERO,
  }),
  estimado: (ancho) => ({
    clave: "totalEstimado",
    titulo: "Estimado al pedir",
    align: "der",
    thClassName: ancho,
    tdClassName: NUMERO,
    render: (p) => formatearMoneda(p.totalEstimado ?? 0),
  }),
  // Cuando la tabla no entra se desplaza, y esta queda fija a la derecha; donde
  // entra entera es una más (`sunmi-columna-fija`).
  accion: (ancho, render) => ({
    clave: "accion",
    titulo: "",
    align: "der",
    thClassName: `${ancho} sunmi-columna-fija`,
    tdClassName: "sunmi-columna-fija",
    render,
  }),
});

/**
 * La fila de arriba, la misma en la lista y en "sin pedido": así el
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
 * @param {object} selector       lo que devuelve `usePeriodoEnPantalla`
 * @param botones                 los de la derecha de la fila de arriba
 * @param {string|null} resumen   sin él su lugar queda reservado
 * @param {object[]} pedidos      ya filtrados; acá va el más nuevo arriba
 * @param {string} mensajeVacio   el mismo texto que dice el celular
 * @param {string} caja           la clase de la caja: desde qué ancho se
 *                                desplaza la tabla (`styles/sunmi.css`)
 * @param {string} anchoMinimo    el de la tabla, el mismo de su caja
 */
export default function BandejaDePedidosEscritorio({
  selector,
  botones,
  busqueda,
  onBusqueda,
  resumen,
  columnas,
  pedidos,
  cargando,
  mensajeVacio,
  caja,
  anchoMinimo,
}) {
  // Llegan en el orden de prioridad de la lista compartida.
  const filas = [...pedidos].sort((a, b) => new Date(fechaDelPedido(b)) - new Date(fechaDelPedido(a)));

  return (
    <div className="w-full flex flex-col gap-3">
      <FilaDeArriba botones={botones}>
        <SelectorDePeriodo {...selector} tamano="compacto" lugarFijo />
      </FilaDeArriba>

      {/* Por debajo de 1024 el resumen no entra al lado y va siempre abajo. */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <SunmiInput
          type="text"
          value={busqueda}
          onChange={(e) => onBusqueda(e.target.value)}
          placeholder={PLACEHOLDER_BUSCADOR}
          aria-label={PLACEHOLDER_BUSCADOR}
          className="lg:flex-1 min-w-0 min-h-boton text-sm3"
        />
        <p
          className="w-full lg:w-resumenRecibir shrink-0 text-sm3 font-semibold sunmi-text-muted tabular-nums"
          data-resumen
        >
          {resumen ?? "\u00a0"}
        </p>
      </div>

      {/* La caja va afuera de la `<table>`: con `border-collapse` una tabla no
          redondea sus esquinas. Es la misma de `TablaGastos`. */}
      <div className={`overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card ${caja}`}>
        <SunmiTable
          columnas={columnas}
          filas={filas}
          densidad="comoda"
          vacio={cargando ? <SunmiLoader /> : mensajeVacio}
          claseFila={() => "text-sm3"}
          className={`w-full ${anchoMinimo} table-fixed text-sm3`}
        />
      </div>
    </div>
  );
}
