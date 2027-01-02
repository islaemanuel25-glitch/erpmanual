"use client";

// UN PEDIDO CONFIRMADO QUE TODAVÍA NO SE ENVIÓ, O UNO ANULADO, PARA LEER.
//
// Diseño: Figma EVJ2KvVCrY0oVSowfboymQ, celular 543:802 y computadora 542:777.
//
// Es una pantalla propia, como `PedidoRecibido`: la página la devuelve para
// CONFIRMADO y para ANULADO sin recepción anulada. Antes caían en lo que sobraba
// de la pantalla de recibir: "Detalle (8 productos)" sin listar ninguno, y en el
// celular seis botones en una fila.
//
// Cada bloque se arma una vez y cada ancho lo acomoda. Cómo se dice cada renglón
// y cuánto vale lo resuelve `renglonDelPedido`, el mismo para los dos.
//
// Anulado es la misma pantalla sin los botones: ya no hay nada que mandarle al
// proveedor.

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import SunmiPill from "@/components/sunmi/SunmiPill";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiTable from "@/components/sunmi/SunmiTable";
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import { fechaAR } from "@/lib/fechas/formatearFechaHora";
import { formatearMoneda } from "@/lib/moneda";
import { conNombre } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { renglonDelPedido, totalDeLosRenglones } from "@/lib/compras-proveedor/renglonDelPedido";

const SIN_PRODUCTOS = "Este pedido no tiene productos.";
const TOTAL_ESTIMADO = "Total estimado";
const NUMERO = "tabular-nums whitespace-nowrap";
// Dos botones por fila en 360 px: el texto baja de renglón, no se corta.
const BOTON_DE_A_DOS = "text-sm3 px-2 py-1 text-center leading-tight";

const costoEnTexto = (r) => (r.costo == null ? "—" : `${formatearMoneda(r.costo)} ${r.por}`);

const COLUMNAS = [
  { clave: "producto", titulo: "Producto", render: (r) => <span className="break-words font-semibold sunmi-text-strong">{r.producto}</span> },
  { clave: "pediste", titulo: "Pediste", render: (r) => r.pediste },
  { clave: "costo", titulo: "Costo", tdClassName: NUMERO, render: costoEnTexto },
  {
    clave: "total",
    titulo: "Total",
    align: "der",
    tdClassName: `${NUMERO} font-semibold sunmi-text-strong`,
    render: (r) => formatearMoneda(r.total),
  },
];

/** Los ocho datos del pedido, en el orden en que se leen. */
function datosDelPedido(pedido, ubicacionDuena) {
  const fecha = (f) => fechaAR(f, { vacio: "-" });
  return [
    { rotulo: "Proveedor", valor: pedido.proveedor?.nombre || "-" },
    {
      // Una compra de un local entra en el local: el depósito es solo del grupo.
      rotulo: ubicacionDuena?.es_deposito === false ? "Local" : "Depósito",
      valor: ubicacionDuena?.nombre || pedido.deposito?.nombre || "-",
    },
    { rotulo: "Creado", valor: fecha(pedido.createdAt) },
    { rotulo: "Confirmado", valor: fecha(pedido.fechaConfirmado) },
    { rotulo: "Enviado", valor: fecha(pedido.fechaEnviado) },
    { rotulo: "Recibido", valor: fecha(pedido.fechaRecibido) },
    { rotulo: "Anulado", valor: fecha(pedido.fechaAnulado), peligro: Boolean(pedido.fechaAnulado) },
    { rotulo: "Notas", valor: pedido.notas || "-" },
  ];
}

const colorDelDato = (d) => (d.peligro ? "sunmi-text-danger" : "sunmi-text-strong");

/** Un renglón del celular: nombre arriba, cuánto y a cuánto abajo, total a la derecha. */
function RenglonDelCelular({ r }) {
  return (
    <div className="flex items-start justify-between gap-renglon" data-renglon>
      <span className="min-w-0 flex flex-col">
        <span className="text-base font-semibold sunmi-text-strong break-words">{r.producto}</span>
        <span className="text-sm2 sunmi-text-muted tabular-nums break-words">{`${r.pediste} · ${costoEnTexto(r)}`}</span>
      </span>
      <span className={`shrink-0 text-base font-semibold sunmi-text-strong ${NUMERO}`}>{formatearMoneda(r.total)}</span>
    </div>
  );
}

/** Una tarjeta de la derecha con dos botones: el PDF y copiar. */
function TarjetaDePapel({ titulo, bajada, textoPdf, onPdf, onCopiar }) {
  return (
    <SunmiCard className="p-4 space-y-3">
      <SunmiTituloSeccion title={titulo} subtitle={bajada} />
      <div className="flex gap-2">
        <SunmiBotonAncho tipo="secundarioRelleno" className={`flex-1 ${BOTON_DE_A_DOS}`} onClick={onPdf}>
          {textoPdf}
        </SunmiBotonAncho>
        <SunmiBotonAncho tipo="secundarioRelleno" className="w-auto shrink-0 text-sm3" onClick={onCopiar}>
          Copiar
        </SunmiBotonAncho>
      </div>
    </SunmiCard>
  );
}

export default function PedidoConfirmado({
  /** El pedido de `/api/compras-proveedor/obtener`, con sus detalles. */
  pedido,
  /** La ubicación que compró, de la misma respuesta. */
  ubicacionDuena = null,
  /** Desde 768 px: la tarjeta con los botones arriba y los productos en una tabla. */
  enEscritorio = false,
  /** El botón de volver, que en la computadora va en la tarjeta de arriba. */
  volver = null,
  /** El panel de comprobantes, que no dibuja nada si el pedido no tiene ninguno. */
  comprobantes = null,
  /** Mientras una acción está en curso. */
  ocupado = false,
  /** El permiso de marcar como enviado y de anular, el que piden sus rutas. */
  puedeCambiarlo = false,
  onEnviar,
  onAnular,
  onPdfDelProveedor,
  onCopiarParaElProveedor,
  onDescargarPrefactura,
  onCopiarPrefactura,
}) {
  const anulado = pedido.estado === "ANULADO";
  const ofreceCambiarlo = !anulado && puedeCambiarlo;
  const proveedor = pedido.proveedor?.nombre || "—";
  const renglones = (pedido.detalles ?? []).map(renglonDelPedido);
  const total = totalDeLosRenglones(renglones);
  const hayProductos = renglones.length > 0;
  const cuantos = conNombre(renglones.length, ["producto", "productos"]);
  const datos = datosDelPedido(pedido, ubicacionDuena);

  const estado = anulado ? <SunmiPill color="red">Anulado</SunmiPill> : <SunmiPill color="amber">Confirmado</SunmiPill>;
  const tituloDelDetalle = (
    <SunmiTituloSeccion className="text-md2" title={hayProductos ? `Detalle · ${cuantos}` : "Detalle"} />
  );
  const sinProductos = (
    <SunmiCard className="p-4">
      <p className="text-base sunmi-text-muted">{SIN_PRODUCTOS}</p>
    </SunmiCard>
  );

  if (enEscritorio) {
    return (
      <section className="flex flex-col gap-4" data-pedido-confirmado>
        <SunmiCard className="px-6 py-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg3 font-bold sunmi-text-strong whitespace-nowrap">{`Pedido #${pedido.id}`}</h2>
              {estado}
            </div>
            <p className="text-sm3 sunmi-text-muted break-words">
              {[proveedor, cuantos, total == null ? null : formatearMoneda(total)].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div className="shrink-0 flex items-center gap-3">
            {ofreceCambiarlo && (
              <SunmiButton
                color="ghost"
                type="button"
                disabled={ocupado}
                onClick={onAnular}
                className="border sunmi-border-danger sunmi-text-danger"
              >
                Anular pedido
              </SunmiButton>
            )}
            {volver}
            {ofreceCambiarlo && (
              <SunmiButton color="primary" type="button" disabled={ocupado} onClick={onEnviar} className="font-semibold">
                Marcar como enviado
              </SunmiButton>
            )}
          </div>
        </SunmiCard>

        {/* Desde 1024 los datos van al costado de los productos; antes, debajo. */}
        <div className="grid grid-cols-1 lg:grid-cols-3 items-start gap-4">
          <div className="min-w-0 lg:col-span-2 space-y-2">
            {tituloDelDetalle}
            {hayProductos ? (
              <div className="overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card">
                <SunmiTable
                  className="text-sm3"
                  densidad="comoda"
                  columnas={COLUMNAS}
                  filas={renglones}
                  claveFila={(r, i) => r.id ?? i}
                  claseFila={() => "text-sm3"}
                  pie={{
                    etiqueta: TOTAL_ESTIMADO,
                    valores: { total: formatearMoneda(total) },
                    alineacion: "izq",
                    className: "text-base2 font-bold tabular-nums whitespace-nowrap sunmi-text-strong",
                  }}
                />
              </div>
            ) : (
              sinProductos
            )}
            {comprobantes}
          </div>
          <div className="min-w-0 space-y-4">
            <SunmiCard className="p-4 space-y-3">
              <SunmiTituloSeccion title="Datos del pedido" />
              <dl className="space-y-2">
                {datos.map((d) => (
                  <div key={d.rotulo} className="flex items-start justify-between gap-renglon">
                    <dt className="shrink-0 text-sm3 sunmi-text-muted">{d.rotulo}</dt>
                    <dd className={`min-w-0 text-right text-sm3 font-semibold break-words ${colorDelDato(d)}`}>{d.valor}</dd>
                  </div>
                ))}
              </dl>
            </SunmiCard>
            {!anulado && (
              <>
                <TarjetaDePapel
                  titulo="Para el proveedor"
                  bajada="Sin precios"
                  textoPdf="PDF para el proveedor"
                  onPdf={onPdfDelProveedor}
                  onCopiar={onCopiarParaElProveedor}
                />
                <TarjetaDePapel
                  titulo="Prefactura"
                  bajada="Con tus costos, para uso tuyo"
                  textoPdf="Descargar prefactura"
                  onPdf={onDescargarPrefactura}
                  onCopiar={onCopiarPrefactura}
                />
              </>
            )}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-4" data-pedido-confirmado>
      <SunmiCard className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-renglon">
          <h2 className="min-w-0 text-lg2 font-bold sunmi-text-strong break-words">{proveedor}</h2>
          <span className="shrink-0">{estado}</span>
        </div>
        <SunmiSeparator className="my-0" />
        <dl className="grid grid-cols-2 gap-3">
          {datos.map((d) => (
            <div key={d.rotulo} className="min-w-0">
              <dt className="text-sm2 sunmi-text-muted">{d.rotulo}</dt>
              <dd className={`text-base font-semibold break-words ${colorDelDato(d)}`}>{d.valor}</dd>
            </div>
          ))}
        </dl>
      </SunmiCard>

      <div className="space-y-2">
        {tituloDelDetalle}
        {hayProductos ? (
          <SunmiCard className="p-4 space-y-3">
            {renglones.map((r, i) => (
              <div key={r.id ?? i} className="space-y-3">
                <RenglonDelCelular r={r} />
                <SunmiSeparator className="my-0" />
              </div>
            ))}
            <div className="flex items-baseline justify-between gap-renglon">
              <span className="text-base sunmi-text-muted">{TOTAL_ESTIMADO}</span>
              <span className={`shrink-0 text-lg3 font-bold sunmi-text-strong ${NUMERO}`}>{formatearMoneda(total)}</span>
            </div>
          </SunmiCard>
        ) : (
          sinProductos
        )}
      </div>

      {comprobantes}

      {!anulado && (
        <div className="space-y-2">
          {ofreceCambiarlo && (
            <SunmiBotonAncho className="min-h-principal" disabled={ocupado} onClick={onEnviar}>
              Marcar como enviado
            </SunmiBotonAncho>
          )}
          <div className="grid grid-cols-2 gap-2">
            <SunmiBotonAncho tipo="secundarioRelleno" className={BOTON_DE_A_DOS} onClick={onPdfDelProveedor}>
              PDF para el proveedor
            </SunmiBotonAncho>
            <SunmiBotonAncho tipo="secundarioRelleno" className={BOTON_DE_A_DOS} onClick={onCopiarParaElProveedor}>
              Copiar para el proveedor
            </SunmiBotonAncho>
            <SunmiBotonAncho tipo="secundarioRelleno" className={BOTON_DE_A_DOS} onClick={onDescargarPrefactura}>
              Descargar prefactura
            </SunmiBotonAncho>
            <SunmiBotonAncho tipo="secundarioRelleno" className={BOTON_DE_A_DOS} onClick={onCopiarPrefactura}>
              Copiar prefactura
            </SunmiBotonAncho>
          </div>
          {ofreceCambiarlo && (
            <SunmiBotonAncho tipo="peligro" disabled={ocupado} onClick={onAnular}>
              Anular pedido
            </SunmiBotonAncho>
          )}
        </div>
      )}
    </section>
  );
}
