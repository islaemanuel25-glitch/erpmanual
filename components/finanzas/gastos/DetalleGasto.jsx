"use client";

// components/finanzas/gastos/DetalleGasto.jsx
//
// UN GASTO ABIERTO: importes, sus datos y el historial de pagos.
//
// La forma es la de `DetalleCuentaPorPagar`, con sus mismas piezas: los tres
// importes son `ImporteConRotulo`, cada dato es un `Renglon` y cada pago es un
// `RenglonDePago`. Registrar un pago es `ModalRegistrarPago`, apuntado al gasto.
//
// ── NO SE EDITA NI SE BORRA; SE ANULA ────────────────────────────────────
//
// No hay editar ni eliminar: la API no los tiene. La fecha prevista de pago se
// muestra y no se cambia —en una cuenta por pagar hay un PATCH; en un gasto,
// no—.
//
// Anular sí (2026-12-06): "Anular gasto" debajo de los datos y "Anular este
// pago" debajo de cada pago vigente, con la condición de "Registrar pago"
// (`puedePagar`: el permiso de Gastos y operar la ubicación; un gasto anulado
// no lo tiene). Los dos abren `HojaDeAnular`, que muestra la vista previa del
// servidor. Lo anulado no se borra: sigue en la lista, marcado, con quién,
// cuándo y por qué.
//
// ── VER NO ES PAGAR, Y SE DICE ───────────────────────────────────────────
//
// "Registrar pago" aparece con `puedePagar`, que decide el servidor: el
// permiso Y operar la ubicación del gasto. Con el permiso pero mirando desde
// otra ubicación, se explica por qué no está el botón, en gris y sin tono de
// error, con la frase de Pagos.

import { useState } from "react";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiPill from "@/components/sunmi/SunmiPill";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import ModalRegistrarPago from "@/components/finanzas/pagos/ModalRegistrarPago";
import HojaDeAnular from "@/components/finanzas/pagos/HojaDeAnular";
import { LineaDeAnulacion, Renglon, RenglonDePago, resumenDelPago } from "@/components/finanzas/pagos/DetalleCuentaPorPagar";
import { ImporteConRotulo, colorDelEstado } from "@/components/finanzas/pagos/TarjetaCuentaPorPagar";
import { formatearMoneda } from "@/lib/moneda";
import { ESTADO_CUENTA, diaLegible } from "@/lib/finanzas/pagosProveedores";
import { rotuloEstadoDelGasto } from "@/lib/finanzas/calendarioDeGastos";

export default function DetalleGasto({ datos, onCambio }) {
  const [modalAbierto, setModalAbierto] = useState(false);
  // Lo que se está por anular —el gasto o un pago—, o null.
  const [anulando, setAnulando] = useState(null);
  const { gasto, pagos = [], pagosAnulados = [], puedeEscribir, puedePagar = false, medios = [] } = datos;
  const pagado = gasto.estado === ESTADO_CUENTA.PAGADA;
  const local = gasto.local?.nombre || "la ubicación del gasto";
  // Un gasto anulado también es `sinPago`, pero sus pagos (anulados) se siguen
  // mostrando: lo que no tiene lista es el consumo del personal.
  const sinLista = gasto.sinPago && !gasto.anulacion;
  const urlGasto = `/api/finanzas/gastos/${gasto.id}/anular`;

  return (
    <>
      <SunmiCard className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-lg2 font-semibold sunmi-text-strong break-words">{gasto.concepto}</div>
            <div className="text-xs2 sunmi-text-muted">{gasto.categoria?.nombre || "Sin categoría"}</div>
            <div className="text-xs2 sunmi-text-muted">
              Gasto de <span className="sunmi-text-strong">{gasto.local?.nombre || "—"}</span>
            </div>
          </div>
          {/* Anulado, en el tono de peligro: en saldo cero queda "Pagada" y se pintaba de verde. */}
          <SunmiPill color={colorDelEstado(gasto)}>
            {/* El consumo del personal no se paga: dice eso y no "Pagado". */}
            {rotuloEstadoDelGasto(gasto)}
          </SunmiPill>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <ImporteConRotulo rotulo="Total" valor={gasto.total} />
          <ImporteConRotulo rotulo="Pagado" valor={gasto.pagado} />
          <ImporteConRotulo rotulo="Saldo" valor={gasto.saldo} fuerte />
        </div>

        <SunmiSeparator />

        <Renglon rotulo="Fecha">{diaLegible(gasto.fecha)}</Renglon>
        {gasto.beneficiario && <Renglon rotulo="Beneficiario">{gasto.beneficiario}</Renglon>}
        {gasto.comprobanteNumero && <Renglon rotulo="Comprobante">{gasto.comprobanteNumero}</Renglon>}
        {gasto.vencimiento && <Renglon rotulo="Vencimiento">{diaLegible(gasto.vencimiento)}</Renglon>}
        {gasto.fechaPrevistaPago && <Renglon rotulo="Fecha prevista de pago">{diaLegible(gasto.fechaPrevistaPago)}</Renglon>}
        {(gasto.archivos || []).map((a) => (
          <Renglon key={a.orden} rotulo={gasto.archivos.length > 1 ? `Ticket ${a.orden}` : "Ticket"}>
            <SunmiLinkButton
              type="button"
              onClick={() => window.open(`/api/finanzas/gastos/${gasto.id}/archivo?orden=${a.orden}`, "_blank", "noopener")}
              className="break-all"
            >
              {a.nombre || "Ver"}
            </SunmiLinkButton>
          </Renglon>
        ))}

        {puedePagar && !pagado && (
          <SunmiButton color="primary" className="w-full" onClick={() => setModalAbierto(true)}>
            Registrar pago
          </SunmiButton>
        )}
        {puedeEscribir && !puedePagar && !pagado && (
          <p className="text-xs sunmi-text-muted break-words">
            Este gasto lo paga {local}: para registrar un pago hay que estar operando en esa ubicación.
          </p>
        )}
        {gasto.anulacion ? <LineaDeAnulacion anulacion={gasto.anulacion} /> : null}
        {puedePagar && !gasto.anulacion && (
          <SunmiBotonAncho
            tipo="peligro"
            onClick={() =>
              setAnulando({
                titulo: "Anular gasto",
                resumen: `${gasto.concepto} · ${formatearMoneda(gasto.total)} · ${diaLegible(gasto.fecha)}`,
                url: urlGasto,
              })
            }
          >
            Anular gasto
          </SunmiBotonAncho>
        )}
      </SunmiCard>

      {sinLista ? null : (
        <h2 className="text-xs2 font-semibold sunmi-text-muted tracking-wider">PAGOS</h2>
      )}

      {sinLista ? null : pagos.length === 0 && pagosAnulados.length === 0 ? (
        <SunmiAviso tono="neutral" titulo="Sin pagos">
          Todavía no se registró ningún pago de este gasto.
        </SunmiAviso>
      ) : (
        <SunmiCard className="p-4 divide-y sunmi-divide">
          {pagos.map((p) => (
            <RenglonDePago
              key={p.id}
              pago={p}
              accion={
                puedePagar ? (
                  <SunmiBotonAncho
                    tipo="peligro"
                    className="mt-2"
                    onClick={() =>
                      setAnulando({
                        titulo: "Anular pago",
                        resumen: resumenDelPago(p),
                        url: `/api/finanzas/gastos/${gasto.id}/pagos/${p.id}/anular`,
                      })
                    }
                  >
                    Anular este pago
                  </SunmiBotonAncho>
                ) : null
              }
            />
          ))}
          {pagosAnulados.map((p) => (
            <RenglonDePago key={p.id} pago={p} />
          ))}
        </SunmiCard>
      )}

      {anulando && (
        <HojaDeAnular
          titulo={anulando.titulo}
          resumen={anulando.resumen}
          url={anulando.url}
          onCerrar={() => setAnulando(null)}
          onAnulado={() => {
            setAnulando(null);
            onCambio?.();
          }}
        />
      )}

      {puedePagar && (
        <ModalRegistrarPago
          abierto={modalAbierto}
          cuenta={gasto}
          medios={medios}
          urlPago={`/api/finanzas/gastos/${gasto.id}/pagos`}
          subtitulo={`${gasto.concepto} · saldo ${formatearMoneda(gasto.saldo)}`}
          origen={gasto.local}
          onCerrar={() => setModalAbierto(false)}
          onRegistrado={() => {
            setModalAbierto(false);
            onCambio?.();
          }}
        />
      )}
    </>
  );
}
