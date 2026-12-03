"use client";

// components/reportes-ventas/ReporteVentasCelular.jsx
//
// LAS SECCIONES DE REPORTES DE VENTAS EN EL CELULAR (debajo de md).
//
// ── DE DÓNDE SALEN ────────────────────────────────────────────────────────
//
// Del rediseño aprobado por Emanuel en Figma parte por parte (archivo
// uKqV9nKnR7pfzNfi6wTWbx, página "Reportes de ventas"): el resumen financiero
// (160:448), el desglose por forma de pago (165:448), las ventas del período
// (170:448) y el paginado con los productos más vendidos (183:454), 2026-12-02.
//
// La computadora NO pasa por acá: la página dibuja lo de siempre cuando el
// ancho es de md para arriba, y estas secciones cuando es menor. Por eso nada
// de esto puede mover un píxel de la computadora.
//
// ── QUÉ NO DECIDE ESTE ARCHIVO ────────────────────────────────────────────
//
// Ningún número. Todo lo que se muestra llega del servidor tal cual —el resumen
// y el desglose de `/api/reportes-ventas/general`, la lista de
// `/api/reportes-ventas/listado`—, y lo único que se calcula acá es la parte de
// lo vendido de cada forma de pago (su total sobre el total bruto). El margen
// de cada producto también llega hecho (2026-12-02).

import { Banknote, CreditCard, Package, Scissors, ShoppingCart, Smartphone, TrendingUp, Wallet } from "lucide-react";

import SunmiTarjetaMetrica, { SIGNOS_DE_TARJETA, TAMANOS_DE_TARJETA } from "@/components/sunmi/SunmiTarjetaMetrica";

// El tamaño compacto de la tarjeta de números: el del frame 160:448 corregido.
// Lo usa SOLO este resumen; la computadora y Transferencias siguen con el normal.
const COMPACTO = TAMANOS_DE_TARJETA.COMPACTO;
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import SunmiBarraDeProgreso from "@/components/sunmi/SunmiBarraDeProgreso";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiInsignia from "@/components/sunmi/SunmiInsignia";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiChipsFiltro from "@/components/sunmi/SunmiChipsFiltro";
import SunmiVacio from "@/components/sunmi/SunmiVacio";
import { fechaCortaAR, horaAR } from "@/lib/fechas/formatearFechaHora";
import { ORDEN_PRODUCTOS } from "@/lib/reportes-ventas/rentabilidadProductos";

const money = (n) =>
  `$ ${Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function formatCantidad(n) {
  const num = Number(n);
  if (!isFinite(num)) return "0";
  if (Number.isInteger(num)) return num.toLocaleString("es-AR");
  return num.toLocaleString("es-AR", { maximumFractionDigits: 3 });
}

// La caja de las tarjetas del celular: la misma superficie que ya tenían las
// tarjetas de venta, con el radio de tarjeta del frame (10,5 px = rounded-xl).
const CAJA = "sunmi-surface-soft sunmi-border border rounded-xl";

// ── 2 · RESUMEN FINANCIERO ──────────────────────────────────────────────────

/**
 * Seis tarjetas de a dos, que se leen como una cuenta: total bruto − comisiones
 * = neto recibido; neto − costo de mercadería = ganancia neta. Los textos son
 * los del frame 160:448.
 */
export function ResumenCelular({ resumen, subtitulo }) {
  const r = resumen || {};
  return (
    <section className="space-y-2" data-seccion="resumen">
      <SunmiTituloSeccion title="Resumen financiero" subtitle={subtitulo} />
      <div className="grid grid-cols-2 gap-3">
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={ShoppingCart} tone="accent" label="Ventas" value={r.cantidadVentas} explicacion="tickets cobrados en el período" />
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={Banknote} tone="accent" label="Total bruto" value={money(r.totalBruto)} explicacion="lo que vendiste, antes de descontar nada" />
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={Scissors} tone="warning" label="Comisiones" value={money(r.totalComisiones)} signo={SIGNOS_DE_TARJETA.MENOS} explicacion="lo que se quedan Mercado Pago y las tarjetas" />
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={Wallet} tone="success" label="Neto recibido" value={money(r.totalNeto)} signo={SIGNOS_DE_TARJETA.IGUAL} explicacion="lo que te entró de verdad" />
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={Package} tone="warning" label="Costo de mercadería" value={money(r.totalCostos)} signo={SIGNOS_DE_TARJETA.MENOS} explicacion="lo que te costó lo que vendiste" />
        <SunmiTarjetaMetrica tamano={COMPACTO} icon={TrendingUp} tone="success" highlight label="Ganancia neta" value={money(r.gananciaNeta)} signo={SIGNOS_DE_TARJETA.IGUAL} explicacion="lo que te queda limpio" />
      </div>
    </section>
  );
}

// ── 3 · DESGLOSE POR FORMA DE PAGO ──────────────────────────────────────────

// El ícono de cada medio, de la misma librería que el resto de la pantalla. El
// frame dibuja efectivo y Mercado Pago; las tarjetas usan la de tarjeta y lo
// demás (fiado, valores viejos) la billetera.
const ICONO_DEL_MEDIO = Object.freeze({
  efectivo: Banknote,
  mercadopago: Smartphone,
  debito: CreditCard,
  credito: CreditCard,
});

/** La parte de lo vendido, en entero. Sin total bruto no hay parte que decir. */
export function parteDeLoVendido(total, totalBruto) {
  const bruto = Number(totalBruto);
  if (!(bruto > 0)) return 0;
  return Math.round((Number(total) / bruto) * 100);
}

export function DesgloseCelular({ desglose = [], totalBruto }) {
  return (
    <section className="space-y-2" data-seccion="desglose">
      <SunmiTituloSeccion title="Desglose por forma de pago" subtitle="Cómo te pagaron" />
      {desglose.map((item) => {
        const Icono = ICONO_DEL_MEDIO[item.formaPago] || Wallet;
        const parte = parteDeLoVendido(item.total, totalBruto);
        const conComision = Number(item.comision) > 0;
        return (
          // Tamaños del frame 165:448 corregido: nada más grande que el título de
          // la sección —el nombre va en su misma letra, `text-sm`—, el total en
          // 15 px y en un renglón, y los renglones de comisión y neto en 13 px.
          <div key={item.formaPago} className={`${CAJA} p-3.5 flex flex-col gap-1.5`} data-forma-pago={item.formaPago}>
            <div className="flex items-center gap-3">
              <div className="shrink-0 grid place-items-center size-9 rounded-md sunmi-surface sunmi-text-accent">
                <Icono size={18} strokeWidth={2} />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-sm font-semibold sunmi-text-strong capitalize leading-tight truncate" data-nombre>{item.formaPago}</div>
                <div className="text-sm2 sunmi-text-muted">
                  {item.cantidad} venta{item.cantidad === 1 ? "" : "s"}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-base2 font-bold tabular-nums sunmi-text-accent leading-tight whitespace-nowrap" data-importe>{money(item.total)}</div>
                <div className="text-sm2 sunmi-text-muted whitespace-nowrap">{parte} % de lo vendido</div>
              </div>
            </div>
            <SunmiBarraDeProgreso hechos={Number(item.total)} total={Number(totalBruto)} etiqueta={`${parte} % de lo vendido`} />
            <SunmiSeparator className="my-0" />
            <div className="flex items-center gap-2 text-sm3">
              <span className="flex-1 sunmi-text-muted">− Comisión</span>
              <span className={`font-semibold tabular-nums whitespace-nowrap ${conComision ? "sunmi-text-warning" : "sunmi-text-muted"}`}>
                {conComision ? money(item.comision) : "sin comisión"}
              </span>
            </div>
            <div className="flex items-center gap-2 text-sm3">
              <span className="flex-1 sunmi-text-muted">= Neto recibido</span>
              <span className="font-semibold tabular-nums whitespace-nowrap sunmi-text-success">{money(item.neto)}</span>
            </div>
          </div>
        );
      })}
    </section>
  );
}

// ── 4 · UNA VENTA ───────────────────────────────────────────────────────────

/**
 * La tarjeta de una venta: arriba la hora en grande y el día, en el color de
 * acento y en hora argentina; después cliente y total, local · cajero · ítems,
 * y abajo los estados, la forma de pago y "Ver venta". Frame 170:448.
 *
 * `visitada` es la venta que se abrió y desde la que se volvió (2026-12-03):
 * el tono de selección del kit —el de `sunmi-fila-seleccionada`— de fondo y
 * de borde, en vez del borde del tema. Ningún color nuevo.
 */
const CAJA_VISITADA = "sunmi-surface-soft sunmi-fila-seleccionada border border-[var(--table-row-hover)] rounded-xl";

export function TarjetaVentaCelular({ venta: v, onVer, visitada = false }) {
  const esFiado = v.estado === "fiado";
  return (
    <div
      className={`${visitada ? CAJA_VISITADA : CAJA} px-4 py-3.5 flex flex-col gap-1`}
      data-venta={v.id}
      data-visitada={visitada ? "" : undefined}
    >
      <div className="flex items-center gap-1.5">
        <span className="text-base2 font-bold sunmi-text-accent tabular-nums" data-hora>
          {horaAR(v.fecha, { vacio: "" })}
        </span>
        <span className="text-sm3 font-semibold sunmi-text-accent">{fechaCortaAR(v.fecha, { vacio: "" })}</span>
        <span className="flex-1 min-w-0 text-right text-sm3 sunmi-text-muted truncate">Ticket #{v.numero ?? v.id}</span>
      </div>
      <div className="flex items-center gap-2">
        <span className="flex-1 min-w-0 text-base2 font-semibold sunmi-text-strong truncate">
          {v.cliente?.nombre || "Consumidor final"}
        </span>
        <span className="shrink-0 text-lg3 font-bold sunmi-text-strong tabular-nums">{money(v.total)}</span>
      </div>
      <div className="text-sm3 sunmi-text-muted truncate">
        {v.local?.nombre || "—"} · {v.vendedor?.nombre || "—"} · {v.items} ítem{v.items === 1 ? "" : "s"}
      </div>
      <div className="flex items-center gap-2 flex-wrap pt-1.5">
        <SunmiInsignia tono={esFiado ? "warning" : "success"} className="text-sm3">{esFiado ? "Pendiente" : "Cobrado"}</SunmiInsignia>
        {v.anulada && <SunmiInsignia tono="danger" className="text-sm3">⛔ Anulada</SunmiInsignia>}
        {v.corregida && <SunmiInsignia tono="warning" className="text-sm3">✎ Corregida{v.version ? ` · v${v.version}` : ""}</SunmiInsignia>}
        <span className="flex-1 min-w-0 text-sm3 sunmi-text-muted capitalize truncate">{v.formaPago}</span>
        <SunmiButton color="primary" onClick={() => onVer(v.id)} className="shrink-0">
          Ver venta
        </SunmiButton>
      </div>
    </div>
  );
}

// ── 6 · PRODUCTOS ───────────────────────────────────────────────────────────

/**
 * El margen de un producto: el que manda el servidor, ganancia sobre lo cobrado
 * (`lib/reportes-ventas/rentabilidadProductos.js`). Es el mismo número que la
 * tabla de computadora. Sin nada cobrado, cero.
 */
export function margenDeProducto(item) {
  return item.margen != null ? item.margen : 0;
}

/** Los tres chips del selector, con el texto del frame 183:454. */
export const CHIPS_DE_PRODUCTOS = Object.freeze([
  { clave: ORDEN_PRODUCTOS.VENDIDOS, texto: "Más vendidos" },
  { clave: ORDEN_PRODUCTOS.MENOS_MARGEN, texto: "Menos margen" },
  { clave: ORDEN_PRODUCTOS.MAS_MARGEN, texto: "Más margen" },
]);

/**
 * Qué se está viendo y cómo está ordenado. El de más vendidos es el del frame;
 * los de margen dicen además a quiénes dejan afuera.
 */
export const SUBTITULOS_DE_PRODUCTOS = Object.freeze({
  [ORDEN_PRODUCTOS.VENDIDOS]: "los 20 que más vendiste en plata, de mayor a menor",
  [ORDEN_PRODUCTOS.MENOS_MARGEN]:
    "los 20 con menos margen, de menor a mayor: primero los que dejan pérdida. No cuenta los vendidos en una sola venta",
  [ORDEN_PRODUCTOS.MAS_MARGEN]:
    "los 20 con más margen, de mayor a menor. No cuenta los vendidos en una sola venta",
});

/**
 * El renglón de abajo del nombre: cantidad y costo como siempre, y lo que la
 * venta guarda entera y le tocó a este producto, solo cuando no es cero.
 */
export function detalleDeProducto(item) {
  const partes = [`Cant. ${formatCantidad(item.cantidad)}`, `Costo ${money(item.totalCosto)}`];
  if (Number(item.descuento) > 0) partes.push(`Descuento ${money(item.descuento)}`);
  if (Number(item.recargo) > 0) partes.push(`Recargo ${money(item.recargo)}`);
  if (Number(item.comision) > 0) partes.push(`Comisión ${money(item.comision)}`);
  return partes.join(" · ");
}

/** El color del margen: los mismos cortes que la tabla de computadora (30 y 15). */
export function colorDelMargen(margenUnDecimal) {
  if (margenUnDecimal > 30) return "sunmi-text-success";
  if (margenUnDecimal > 15) return "sunmi-text-warning";
  return "sunmi-text-danger";
}

/**
 * Renglones en vez de tabla: puesto, nombre y total vendido; debajo cantidad y
 * costo (y descuento, recargo y comisión si los hubo); y la ganancia con el
 * margen. Frame 183:454. Las tres listas las arma el servidor
 * (`productosPorOrden`); acá solo se elige cuál mostrar.
 */
export function ProductosCelular({ listas = {}, orden = ORDEN_PRODUCTOS.VENDIDOS, onCambiarOrden }) {
  const productos = listas[orden] || [];
  return (
    <section className="space-y-2" data-seccion="productos">
      <SunmiTituloSeccion title="Productos" subtitle={SUBTITULOS_DE_PRODUCTOS[orden]} />
      <SunmiChipsFiltro opciones={CHIPS_DE_PRODUCTOS} valor={orden} onCambiar={onCambiarOrden} textoTodas={null} />
      {productos.length === 0 ? (
        <SunmiVacio titulo="No hay productos vendidos en más de una venta en el período" />
      ) : (
      <div className={`${CAJA} flex flex-col`}>
        {productos.map((item, idx) => {
          // El corte se aplica al margen redondeado a un decimal, como la tabla
          // de computadora (que compara el `toFixed(1)`): 30,0 % no pasa de 30.
          const margen = Number(margenDeProducto(item).toFixed(1));
          return (
            <div key={idx} className={`px-4 py-3 flex flex-col gap-1 ${idx > 0 ? "border-t sunmi-divider" : ""}`} data-producto>
              <div className="flex items-center gap-2 text-base2">
                <span className="shrink-0 font-bold sunmi-text-muted">{idx + 1}.</span>
                <span className="flex-1 min-w-0 font-semibold sunmi-text-strong">{item.nombre}</span>
                <span className="shrink-0 font-bold sunmi-text-strong tabular-nums">{money(item.totalVenta)}</span>
              </div>
              <div className="pl-6 text-sm2 sunmi-text-muted">{detalleDeProducto(item)}</div>
              <div className="pl-6 flex items-start gap-2 text-sm3 font-semibold">
                {/* Una venta a pérdida no puede verse en verde. */}
                <span className={`flex-1 min-w-0 ${Number(item.ganancia) < 0 ? "sunmi-text-danger" : "sunmi-text-success"}`}>
                  Ganancia {money(item.ganancia)}
                </span>
                <span className={`shrink-0 ${colorDelMargen(margen)}`}>
                  Margen {margen.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %
                </span>
              </div>
              {/* Qué pasó y por qué, en los que dejaron pérdida. El texto lo arma
                  el servidor (lib/reportes-ventas/porQuePerdio.js); acá solo se
                  muestra. Figma uKqV9nKnR7pfzNfi6wTWbx, 191:456. */}
              {item.perdida?.texto && (
                <div className="rounded-lg px-2 py-1.5 text-sm2 leading-tight sunmi-state-danger-soft sunmi-text-danger" data-perdida>
                  {item.perdida.texto}
                </div>
              )}
            </div>
          );
        })}
      </div>
      )}
    </section>
  );
}
