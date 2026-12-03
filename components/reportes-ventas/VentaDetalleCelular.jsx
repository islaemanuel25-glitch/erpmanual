"use client";

// components/reportes-ventas/VentaDetalleCelular.jsx
//
// "VER VENTA" EN EL CELULAR (2026-12-03). Figma uKqV9nKnR7pfzNfi6wTWbx, página
// "Reportes de ventas": 201:462 (la parte de arriba) y 205:471 (la de abajo).
//
// Solo debajo de md: la computadora sigue con `AccionesTicket` +
// `VentaDetalleAdmin`, sin un cambio. Las dos presentaciones comparten lo que
// HACE la pantalla —`useAccionesTicket` es el mismo reimprimir, el mismo PDF,
// el mismo compartir, los mismos paneles de corrección y de anular— y los
// mismos rótulos y formatos (`VentaDetalleAdmin` los exporta).
//
// De arriba a abajo:
//   · la cinta de anulada y la marca de corregida, las mismas de siempre;
//   · la cabecera: hora y día UNA sola vez (la fecha ya no se repite en la
//     información general), la etiqueta de estado, cliente · forma de pago y
//     el total;
//   · las acciones en dos filas, sin emojis; Anular va al FINAL de todo;
//   · información general en renglones;
//   · productos en renglones, con la ganancia real de cada línea;
//   · los totales como una cuenta que cierra.
//
// LOS NÚMEROS DE LA CUENTA Y LA GANANCIA DE CADA LÍNEA NO SE CALCULAN ACÁ. Los
// manda el servidor en `venta.cuenta` y `detalle.gananciaReal` / `margenReal`,
// sacados de las mismas funciones del resumen del reporte
// (`lib/reportes-ventas/cuentaDeUnaVenta.js`): lo que dice el detalle es lo que
// la venta aporta al resumen.

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiInsignia from "@/components/sunmi/SunmiInsignia";
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import CintaVentaAnulada from "@/components/reportes-ventas/CintaVentaAnulada";
import {
  AvisoVentanaVencida,
  MarcaCorregida,
  MensajeDeAccion,
  PanelDeAccion,
  motivoCorregirDeshabilitado,
  useAccionesTicket,
} from "@/components/reportes-ventas/AccionesTicket";
import {
  BadgeModo,
  BadgeServicio,
  BadgeTipoPrecio,
  FORMA_PAGO_LABEL,
  TextoFactor,
  escalaPrecio,
  fmtCantidad,
  fmtMoneda,
} from "@/components/reportes-ventas/VentaDetalleAdmin";
import { colorDelMargen } from "@/components/reportes-ventas/ReporteVentasCelular";
import { Renglon } from "@/components/finanzas/PiezasDelResumen";
import { fechaCortaAR, horaAR } from "@/lib/fechas/formatearFechaHora";
import { comisionEsExacta, TEXTO_PENDIENTE } from "@/lib/pos-ventas/comisionPendiente";

// Los renglones de una tarjeta: aire del frame y una raya entre uno y otro.
const RENGLON = "px-4 py-2.5";
const RAYA = "border-t sunmi-divider";

/** El margen escrito como en la lista de productos del reporte: "5,7 %". */
function textoMargen(margen) {
  return `${margen.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`;
}

function Cabecera({ venta }) {
  const esFiado = venta.estado === "fiado";
  const forma = FORMA_PAGO_LABEL[venta.formaPago] || venta.formaPago || "—";
  return (
    <SunmiCard className="px-4 py-3 flex flex-col gap-1" data-cabecera>
      <div className="flex items-center gap-2">
        <span className="text-lg3 font-bold sunmi-text-accent tabular-nums" data-hora>
          {horaAR(venta.fecha, { vacio: "" })}
        </span>
        <span className="flex-1 min-w-0 text-base2 font-semibold sunmi-text-accent truncate" data-fecha>
          {fechaCortaAR(venta.fecha, { vacio: "" })}
        </span>
        <SunmiInsignia tono={esFiado ? "warning" : "success"} className="text-sm3">
          {esFiado ? "Pendiente" : "Cobrado"}
        </SunmiInsignia>
      </div>
      {/* El cliente puede cortarse; la forma de pago NO: va en su propio
          renglón debajo del cliente, entera. Al lado del total no entraba
          ("Consumidor final · MercadoPago" quedaba con puntos suspensivos a
          360 px), y siempre abajo es un dibujo que no depende del largo. */}
      <div className="flex items-center gap-2">
        <div className="flex-1 min-w-0 text-sm3 sunmi-text-muted">
          <div className="truncate" data-cliente>{venta.cliente?.nombre || "Consumidor final"}</div>
          <div className="break-words" data-forma-pago>{forma}</div>
        </div>
        <span className="shrink-0 text-xl2 font-bold sunmi-text-strong tabular-nums" data-total>
          {fmtMoneda(venta.totales?.total)}
        </span>
      </div>
    </SunmiCard>
  );
}

function Acciones({ venta, acciones, onCorregido, onCorregirCompleta }) {
  const c = venta.correccion || {};
  const { msg, setMsg, panel, setPanel, reimprimir, generarPDF, compartir } = acciones;
  // Reparten el ancho y el texto va CENTRADO. `SunmiButton` no fija el
  // justificado a propósito (styles/sunmi.css: los que alinean a la izquierda
  // siguen igual), así que lo pide la pantalla, como `SunmiBotonAncho`.
  //
  // Las cuatro de arriba van en DOS FILAS DE DOS: en cuatro columnas, a 360 px
  // quedan ~74 px de texto por botón y "Reimprimir" a 13 px los ocupa casi
  // enteros. De a dos quedan ~140 px: entra con margen y el botón conserva su
  // aire de costado.
  const enFila = "flex-1 min-w-0 justify-center text-center";
  return (
    <section className="space-y-2" data-acciones>
      <div className="grid grid-cols-2 gap-2">
        <SunmiButton color="slate" onClick={reimprimir} className={enFila}>Reimprimir</SunmiButton>
        <SunmiButton color="slate" onClick={generarPDF} className={enFila}>PDF</SunmiButton>
        <SunmiButton color="slate" onClick={compartir} className={enFila}>Compartir</SunmiButton>
        <SunmiButton color="slate" onClick={() => setPanel(panel === "historial" ? null : "historial")} className={enFila}>
          Historial
        </SunmiButton>
      </div>
      <div className="flex gap-2">
        {c.puedeCorregirSimple && (
          <SunmiButton
            color="primary"
            onClick={() => { setPanel(panel === "simple" ? null : "simple"); setMsg(null); }}
            className={enFila}
          >
            Corrección simple
          </SunmiButton>
        )}
        {/* Las mismas reglas que la computadora: habilitado solo con el turno
            original abierto; si no, deshabilitado y el porqué en el título. */}
        {c.puedeCorregirCompleta ? (
          <SunmiButton
            color="primary"
            onClick={() => { setMsg(null); onCorregirCompleta && onCorregirCompleta(); }}
            className={enFila}
          >
            Corregir venta
          </SunmiButton>
        ) : (
          <SunmiButton color="slate" disabled title={motivoCorregirDeshabilitado(c)} className={`${enFila} cursor-not-allowed`}>
            Corregir venta
          </SunmiButton>
        )}
      </div>
      <AvisoVentanaVencida c={c} />
      <MensajeDeAccion msg={msg} />
      <PanelDeAccion acciones={acciones} venta={venta} onCorregido={onCorregido} cual="simple" />
      <PanelDeAccion acciones={acciones} venta={venta} onCorregido={onCorregido} cual="historial" />
    </section>
  );
}

function InformacionGeneral({ venta }) {
  const c = venta.correccion || {};
  const pagos = venta.pagos || [];
  const forma = FORMA_PAGO_LABEL[venta.formaPago] || venta.formaPago || "—";
  const filas = [
    { rotulo: "Ticket", valor: `#${venta.numero ?? venta.id}` },
    {
      rotulo: "Cliente",
      valor: `${venta.cliente?.nombre || "Consumidor final"}${venta.cliente?.documento ? ` (${venta.cliente.documento})` : ""}`,
      largo: true,
    },
    { rotulo: "Cajero", valor: venta.vendedor?.nombre || "—", largo: true },
    { rotulo: "Local", valor: venta.local?.nombre || "—", largo: true },
    { rotulo: "Forma de pago", valor: venta.pagoDividido ? `${forma} · dividido` : forma },
    // El desglose de un cobro dividido, debajo de la forma de pago.
    ...(venta.pagoDividido
      ? pagos.map((p) => ({ rotulo: p.label || p.medio, valor: fmtMoneda(p.monto), sangria: true }))
      : []),
    ...(c.turnoAbierto != null
      ? [{
          rotulo: "Turno",
          valor: c.turnoAbierto ? "Abierto" : "Cerrado",
          color: c.turnoAbierto ? "sunmi-text-success" : "sunmi-text-muted",
        }]
      : []),
    ...(c.observaciones ? [{ rotulo: "Observaciones", valor: c.observaciones, largo: true }] : []),
    ...(c.referenciaInterna ? [{ rotulo: "Referencia interna", valor: c.referenciaInterna, largo: true }] : []),
  ];
  return (
    <section className="space-y-2" data-seccion="informacion">
      <SunmiTituloSeccion title="Información general" />
      <SunmiCard className="p-0 flex flex-col">
        {filas.map((f, i) => (
          <div key={`${f.rotulo}-${i}`} className={`${RENGLON} ${i > 0 ? RAYA : ""}`}>
            <Renglon
              rotulo={f.sangria ? `· ${f.rotulo}` : f.rotulo}
              valor={f.valor}
              atenuado
              colorValor={f.color || "sunmi-text-strong"}
              valorLargo={!!f.largo}
            />
          </div>
        ))}
      </SunmiCard>
    </section>
  );
}

function Productos({ venta, verCostos }) {
  const detalles = venta.detalles || [];
  return (
    <section className="space-y-2" data-seccion="productos">
      <SunmiTituloSeccion
        title="Productos"
        subtitle={`${detalles.length} producto${detalles.length === 1 ? "" : "s"}`}
      />
      <SunmiCard className="p-0 flex flex-col">
        {detalles.map((d, i) => {
          const escala = escalaPrecio(d.deposito);
          const partes = [`${fmtCantidad(d.cantidad)} × ${fmtMoneda(d.precio)}${escala ? ` ${escala}` : ""}`];
          if (verCostos && d.precioCosto != null) {
            partes.push(`Costo ${fmtMoneda(d.precioCosto)} ${escala || "c/u"}`);
          }
          const conGanancia = verCostos && d.gananciaReal != null;
          const margen = d.margenReal != null ? Number(Number(d.margenReal).toFixed(1)) : null;
          return (
            <div key={d.id} className={`px-4 py-3 flex flex-col gap-1 ${i > 0 ? RAYA : ""}`} data-producto>
              <div className="flex items-start gap-2 text-base2">
                <span className="flex-1 min-w-0 font-semibold sunmi-text-strong">{d.nombre}</span>
                <span className="shrink-0 font-bold sunmi-text-strong tabular-nums">{fmtMoneda(d.subtotal)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
                <BadgeModo dep={d.deposito} />
                {d.esServicio && <BadgeServicio />}
                {verCostos && <BadgeTipoPrecio tipo={d.tipoPrecioAplicado} />}
                <TextoFactor dep={d.deposito} />
              </div>
              <div className="text-sm3 sunmi-text-muted">{partes.join(" · ")}</div>
              {conGanancia && (
                <div className="flex items-start gap-2 text-sm3 font-semibold">
                  {/* Una línea a pérdida no puede verse en verde. */}
                  <span className={`flex-1 min-w-0 ${d.gananciaReal < 0 ? "sunmi-text-danger" : "sunmi-text-success"}`}>
                    Ganancia {fmtMoneda(d.gananciaReal)}
                  </span>
                  {margen != null && (
                    <span className={`shrink-0 ${colorDelMargen(margen)}`}>Margen {textoMargen(margen)}</span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </SunmiCard>
    </section>
  );
}

/**
 * La cuenta en renglones, como el resumen del listado. Descuento y recargo
 * solo si hubo. Si la comisión no se configuró al cobrar, comisión, neto y
 * ganancia dicen "pendiente" en vez de un número, igual que la computadora.
 * Sin permiso de ver costos el servidor no manda costo ni ganancia y la
 * cuenta termina en el neto.
 */
function Totales({ venta }) {
  const cu = venta.cuenta || {};
  const t = venta.totales || {};
  const exacta = comisionEsExacta(t);
  const conCostos = cu.costo != null && cu.ganancia != null;
  const comision = !exacta
    ? TEXTO_PENDIENTE
    : Number(cu.comision) > 0
      ? fmtMoneda(cu.comision)
      : "sin comisión";
  return (
    <section className="space-y-2" data-seccion="totales">
      <SunmiTituloSeccion title="Totales" />
      <SunmiCard className="p-0 flex flex-col overflow-hidden">
        <div className={RENGLON} data-renglon="subtotal">
          <Renglon rotulo="Subtotal" valor={fmtMoneda(cu.subtotal)} atenuado colorValor="sunmi-text-strong" />
        </div>
        {Number(cu.descuento) > 0 && (
          <div className={`${RENGLON} ${RAYA}`} data-renglon="descuento">
            <Renglon rotulo="− Descuento" valor={fmtMoneda(cu.descuento)} atenuado />
          </div>
        )}
        {Number(cu.recargo) > 0 && (
          <div className={`${RENGLON} ${RAYA}`} data-renglon="recargo">
            <Renglon rotulo="+ Recargo" valor={fmtMoneda(cu.recargo)} atenuado />
          </div>
        )}
        <div className={`px-4 py-3 ${RAYA}`} data-renglon="total">
          <Renglon rotulo="= Total cobrado" valor={fmtMoneda(cu.total)} fuerte valorDestacado colorValor="sunmi-text-accent" />
        </div>
        <div className={`${RENGLON} ${RAYA}`} data-renglon="comision">
          <Renglon rotulo="− Comisión" valor={comision} atenuado />
        </div>
        <div className={`px-4 py-3 ${RAYA}`} data-renglon="neto">
          <Renglon
            rotulo="= Neto recibido"
            valor={exacta ? fmtMoneda(cu.neto) : TEXTO_PENDIENTE}
            fuerte
            valorDestacado
            colorValor="sunmi-text-success"
          />
        </div>
        {conCostos && (
          <>
            <div className={`${RENGLON} ${RAYA}`} data-renglon="costo">
              <Renglon rotulo="− Costo de la mercadería" valor={fmtMoneda(cu.costo)} atenuado colorValor="sunmi-text-warning" />
            </div>
            <div className={`px-4 py-3 ${RAYA} sunmi-state-success`} data-renglon="ganancia">
              <Renglon
                rotulo="= Ganancia"
                valor={exacta ? fmtMoneda(cu.ganancia) : TEXTO_PENDIENTE}
                fuerte
                valorDestacado
                colorValor={exacta && cu.ganancia < 0 ? "sunmi-text-danger" : "sunmi-text-success"}
              />
            </div>
          </>
        )}
      </SunmiCard>
    </section>
  );
}

export default function VentaDetalleCelular({ venta, permisos, onCorregido, onCorregirCompleta }) {
  const acciones = useAccionesTicket(venta);
  if (!venta) return null;
  const verCostos = !!permisos?.verCostos;
  const c = venta.correccion || {};
  return (
    <div className="space-y-3" data-venta-celular>
      {/* La cinta de anulada primero: cambia cómo se lee todo lo demás. */}
      <CintaVentaAnulada venta={venta} />
      <MarcaCorregida c={c} />
      <Cabecera venta={venta} />
      <Acciones venta={venta} acciones={acciones} onCorregido={onCorregido} onCorregirCompleta={onCorregirCompleta} />
      <InformacionGeneral venta={venta} />
      <Productos venta={venta} verCostos={verCostos} />
      <Totales venta={venta} />
      {/* ANULAR, al final de todo, solo y a todo el ancho: es lo único de la
          pantalla que no se deshace. La misma regla que la computadora: solo
          la venta común del mostrador (`puedeAnular`). */}
      {venta.anulacion?.puedeAnular && (
        <div className="pt-4 space-y-2" data-anular>
          <SunmiButton
            color="red"
            onClick={() => { acciones.setPanel(acciones.panel === "anular" ? null : "anular"); acciones.setMsg(null); }}
            className="w-full justify-center text-center"
          >
            Anular venta
          </SunmiButton>
          <PanelDeAccion acciones={acciones} venta={venta} onCorregido={onCorregido} cual="anular" />
        </div>
      )}
    </div>
  );
}
