"use client";

// LA HOJA QUE SE ABRE ANTES DE CERRAR LA RECEPCIÓN.
//
// ── QUÉ REEMPLAZA ─────────────────────────────────────────────────────────
//
// Un `confirm()` del navegador que decía "Solo continuar si la mercadería llegó
// físicamente" y se aceptaba sin leer. Detrás de ese OK, el servidor daba por
// recibido TODO lo pedido, incluidas las líneas que ningún comprobante trajo:
// medido sobre el pedido 232, nueve líneas que nadie vio metieron 620 unidades
// por $1.263.705,60.
//
// ── DOS BLOQUES, Y SOLO UNO PIDE RESPUESTA ────────────────────────────────
//
// Arriba, LAS QUE NADIE VIO. Se preguntaban acá, una por una; desde el
// 2026-10-26 se contestan en la pantalla, en el grupo "No están en ninguna
// boleta", con la cantidad que llegó, y la hoja dice qué entra y cuánto suma.
// Sin respuesta sigue valiendo "no llegó", que es la que no inventa mercadería.
//
// Abajo, LO QUE QUEDA A MEDIAS: cuántos renglones van sin mirar, cuántos
// precios sin contestar, cuántas líneas sin vincular. Se DICE y no bloquea. Un
// bloqueo sobre "faltan tres precios" no hace que alguien los conteste: hace
// que alguien invente una respuesta para poder cerrar, y esa respuesta escribe
// un costo. La decisión es de Emanuel; lo que no puede pasar es que cierre sin
// que la pantalla se lo haya dicho.
//
// El armado es el de `HojaCorregirLinea`: mismos bloques con línea fina, mismo
// pie de un botón ancho. No se eligió ninguna medida acá.

import { useMemo, useState } from "react";

import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import { formatearMoneda } from "@/lib/moneda";
import {
  resumenDelCierre,
  loQueNoDejaCerrar,
  quePasaConLoQueQueda,
  textoDeLoQueQueda,
} from "@/lib/compras-proveedor/cierreDeRecepcion";
import {
  ESTADO_PAGO_CIERRE,
  estadoSacaPlata,
  pagoDelCierreEnPantalla,
} from "@/lib/compras-proveedor/pagoDelCierre";
import { cuentaDelCierre, textoDeLoQueEntraSinPapel } from "@/lib/compras-proveedor/cuentaDelCierre";
import {
  MEDIO_PAGO_PROVEEDOR,
  MEDIOS_PAGO_PROVEEDOR,
  ROTULO_MEDIO_PAGO,
} from "@/lib/finanzas/pagosProveedores";

import BloquePagoAlProveedor from "./BloquePagoAlProveedor";
import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { saldoAlRecibir, textoDelAviso, textoDelBoton } from "@/lib/compras-proveedor/saldoAlRecibir";

/** Los medios con que se le paga a un proveedor, como los ofrece Finanzas. */
const MEDIOS = MEDIOS_PAGO_PROVEEDOR.map((m) => ({ valor: m, texto: ROTULO_MEDIO_PAGO[m] }));

/** El pago arranca sin decidir: nadie elige "pendiente" por no haber mirado. */
const PAGO_INICIAL = Object.freeze({
  estado: null,
  totalEscrito: "",
  // El importe que se confirmó, en centavos: vale para ése y no para otro.
  totalConfirmado: null,
  montoAhora: "",
  medio: MEDIO_PAGO_PROVEEDOR.TRANSFERENCIA,
  turnoId: "",
  vencimiento: "",
});

/** Sin boletas y sin nada que entre: el total se escribe. */
const CUENTA_VACIA = cuentaDelCierre();

/** Un bloque: línea fina arriba, título, contenido. El mismo de la otra hoja. */
function Bloque({ titulo, children }) {
  return (
    <section className="border-t sunmi-divider pt-renglon flex flex-col gap-renglon">
      <span className="text-sm3 font-medium sunmi-text-strong">{titulo}</span>
      {children}
    </section>
  );
}

export default function HojaCerrarRecepcion({
  abierta,
  onCerrar,
  onConfirmar,
  filas = [],
  sinComprobante = [],
  // Lo elegido en el grupo "No están en ninguna boleta" que todavía no volvió
  // de la base. Lo guardado viaja en cada elemento de `sinComprobante`.
  llegadas = {},
  // Nació de la factura: no hubo pedido del que decir que está respaldado.
  sinPedidoPrevio = false,
  guardando = false,
  // ── EL MOTIVO POR EL QUE EL CIERRE NO ENTRÓ ──────────────────────────
  //
  // Va acá, donde se tocó el botón, y no en un cartel del navegador: el
  // `alert` sale de la pantalla, no se puede copiar, y en un teléfono tapa
  // justo lo que hay que mirar. El 2026-09-22 la regla que frenaba el cierre
  // del 242 llegó como "Error interno al recibir pedido" y el motivo —que
  // nombraba el producto y decía qué tocar— se quedó en el log del servidor.
  motivoDelFallo = null,
  // ── EL PAGO AL PROVEEDOR ─────────────────────────────────────────────
  //
  // `cuenta` es la de `cuentaDelCierre`: el total de cada comprobante —null donde
  // el papel no lo trae— y, para ésos, el calculado con lo que entra. Con ella
  // se decide si el total se conoce o viene puesto el calculado.
  proveedor = "el proveedor",
  cuenta = CUENTA_VACIA,
  puedeRegistrarPago = false,
  // La ubicación dueña del pedido, `{ id, nombre }`: la que debe y la única de
  // la que puede salir el pago inicial. Se muestra fija.
  ubicacionDuena = null,
  // Lo que ya se pagó desde la caja del POS (una compra por cargar). Cuenta
  // como pagado: lo de ahora es lo que falta.
  yaPagado = 0,
}) {
  // El pago NO se reinicia al reabrir la hoja: la pantalla la cierra al
  // confirmar y la vuelve a abrir si el servidor frena, y ahí lo cargado —el
  // total escrito, el monto, el turno— tiene que seguir estando. Después de un
  // cierre que entró, el pedido pasa a RECIBIDO y esta hoja deja de existir.
  const [pago, setPago] = useState(PAGO_INICIAL);

  // ── LLEGÓ SIN FACTURA, O CON UNA FOTO QUE NADIE LEYÓ ─────────────────────
  //
  // Sale de la misma cuenta que decide la deuda: ningún comprobante con
  // renglones. No es una prop aparte porque serían dos formas de saber lo mismo,
  // y el día que no coincidan la hoja diría "sin factura" mientras pide el total
  // de una. Solo cambia lo que se dice (2027-01-01): hablaba de "los productos
  // del papel" sobre una foto sin leer y cargada a mano.
  const sinPapel = cuenta.nadaLeido;
  const enPantalla = pagoDelCierreEnPantalla({
    ...cuenta,
    totalEscrito: pago.totalEscrito,
    totalConfirmado: pago.totalConfirmado,
    estado: pago.estado,
    pago: {
      monto: pago.estado === ESTADO_PAGO_CIERRE.PARCIAL ? pago.montoAhora : undefined,
      medio: pago.medio,
      // El origen no se elige: es la ubicación dueña del pedido.
      localOrigenId: ubicacionDuena?.id ?? null,
      turnoId: pago.turnoId,
    },
    yaPagadoCentavos: aCentavos(yaPagado || 0),
  });

  // ── RECIBIR CON DEUDA SE CONFIRMA A SABIENDAS ──────────────────────────
  //
  // Si algo ya se pagó y aun así queda saldo, el primer toque del botón no
  // cierra: muestra el aviso, y recibir es otro botón que nombra el saldo. Lo
  // pagado es lo que el total deja de deber, con la misma regla del servidor
  // (`saldoAlRecibir`). El aviso vale para ESE saldo: si el pago cambia, vuelve
  // a preguntar.
  const saldo = enPantalla.listo
    ? saldoAlRecibir({
        totalCentavos: enPantalla.totalCentavos,
        yaPagadoCentavos: enPantalla.totalCentavos - aCentavos(enPantalla.saldo || 0),
      })
    : null;
  const [avisoDelSaldo, setAvisoDelSaldo] = useState(null);
  const avisando = Boolean(saldo?.pideConfirmacion) && avisoDelSaldo === saldo.saldoCentavos;

  const resumen = useMemo(
    () => resumenDelCierre({ filas, sinComprobante, llegadas }),
    [filas, sinComprobante, llegadas]
  );
  const loQueEntraSinPapel = textoDeLoQueEntraSinPapel(cuenta.sinPapel);
  const loQueQueda = textoDeLoQueQueda(resumen, { sinPapel });
  // Una suba de más del 35 % sin elegir no deja cerrar (Emanuel, 2026-11-05).
  const noDejaCerrar = loQueNoDejaCerrar(resumen);
  const quePasa = quePasaConLoQueQueda(resumen, { sinPapel, sinPedidoPrevio });
  // Sin factura y con alguno sin mirar, "lo que contaste" sería falso.
  const faltaMirarSinPapel = sinPapel && resumen.sinRevisar > 0;

  if (!abierta) return null;

  const confirmar = ({ dejandoSaldo = false } = {}) => {
    if (!enPantalla.listo || noDejaCerrar) return;
    if (saldo?.pideConfirmacion && !dejandoSaldo) {
      setAvisoDelSaldo(saldo.saldoCentavos);
      return;
    }
    const sacaPlata = estadoSacaPlata(pago.estado);
    // Lo que viaja es lo que la persona decidió, sin convertir: el total y el
    // monto tal cual se escribieron los interpreta el servidor con la misma
    // regla que usó esta hoja para dejar confirmar. El calculado viaja dicho:
    // el servidor lo vuelve a sacar y recibe solo si da lo mismo.
    const pagoAlProveedor = {
      estado: pago.estado,
      totalAPagar: !enPantalla.pideTotal ? undefined : enPantalla.calculado ? enPantalla.total : pago.totalEscrito,
      totalCalculado: enPantalla.calculado || undefined,
      totalConfirmado: enPantalla.pideTotal ? enPantalla.confirmado : undefined,
      vencimientoProveedor: pago.estado === ESTADO_PAGO_CIERRE.PAGADA ? null : pago.vencimiento || null,
      pago: sacaPlata
        ? {
            monto: pago.estado === ESTADO_PAGO_CIERRE.PARCIAL ? pago.montoAhora : undefined,
            medio: pago.medio,
            localOrigenId: ubicacionDuena?.id ?? null,
            turnoId: pago.turnoId ? Number(pago.turnoId) : null,
          }
        : null,
      // El saldo que se vio en el aviso: el servidor recibe solo si coincide.
      saldoConfirmado: dejandoSaldo ? desdeCentavos(saldo.saldoCentavos) : undefined,
    };
    onConfirmar?.(pagoAlProveedor);
  };

  return (
    <SunmiModalLayout
      open={!!abierta}
      title="Cerrar la recepción"
      onClose={onCerrar}
      z={NIVEL_MODAL_GLOBAL}
      forma="hoja-o-centrado"
      destructivo
      espacioCuerpo="gap-renglon sunmi-cuerpo-de-hoja"
      footer={
        <div className="w-full flex flex-col gap-renglon">
          {/* Lo que falta para poder confirmar, dicho: un botón apagado sin
              motivo se lee como que la aplicación se trabó. */}
          {!enPantalla.listo && enPantalla.error && (
            <p className="text-sm3 sunmi-text-muted break-words">{enPantalla.error}</p>
          )}
          {noDejaCerrar && (
            <p className="text-sm3 sunmi-text-danger break-words" role="alert">
              {noDejaCerrar}
            </p>
          )}
          {avisando ? (
            <>
              <p className="text-sm3 font-semibold sunmi-text-danger break-words" role="alert">
                {textoDelAviso({ proveedor, ...saldo })}
              </p>
              <SunmiButton
                color="red"
                type="button"
                disabled={guardando}
                onClick={() => confirmar({ dejandoSaldo: true })}
                className="w-full min-h-botonFoto justify-center text-sm3 font-bold"
              >
                {guardando ? "Cerrando…" : textoDelBoton(saldo.saldoCentavos)}
              </SunmiButton>
              <SunmiButton
                color="slate"
                type="button"
                disabled={guardando}
                onClick={() => setAvisoDelSaldo(null)}
                className="w-full min-h-toque justify-center text-sm3"
              >
                Volver a corregir
              </SunmiButton>
            </>
          ) : (
            <SunmiButton
              color="primary"
              type="button"
              disabled={guardando || !enPantalla.listo || Boolean(noDejaCerrar)}
              onClick={() => confirmar()}
              className="w-full min-h-botonFoto justify-center text-sm3 font-bold"
            >
              {guardando ? "Cerrando…" : "Confirmar cierre de compra"}
            </SunmiButton>
          )}
        </div>
      }
    >
      {/* ── 1 · LO QUE NINGÚN COMPROBANTE TRAJO ─────────────────────────── */}
      {/* Ya no se pregunta acá: se contestó en el grupo "No están en ninguna
          boleta" de la pantalla (Mauro, 2026-10-26). La hoja dice qué entra. */}
      {sinComprobante.length > 0 ? (
        <div className="flex flex-col gap-renglon">
          <span className="text-sm3 font-medium sunmi-text-strong">
            {sinComprobante.length === 1
              ? "Un producto del pedido no está en ninguna boleta"
              : `${sinComprobante.length} productos del pedido no están en ninguna boleta`}
          </span>
          <span className="text-sm3 sunmi-text-muted break-words">
            Entran sin papel {resumen.llegaron} de {resumen.sinComprobante}
            {loQueEntraSinPapel ? `: ${loQueEntraSinPapel}, por ${formatearMoneda(cuenta.sinPapelCentavos / 100)} a tu precio de compra` : ""}.
            Los que no llegaron no entran al stock.
          </span>
        </div>
      ) : sinPapel ? (
        <span className="text-sm3 sunmi-text-muted break-words">
          {/* Con alguno sin mirar, "lo que contaste" sería falso. */}
          {`${cuenta.sinBoletas ? "Llegó sin factura" : "La foto quedó guardada y no se leyó"}${faltaMirarSinPapel ? "." : ": entra lo que contaste en cada producto."}`}
        </span>
      ) : sinPedidoPrevio ? null : (
        <span className="text-sm3 sunmi-text-muted break-words">
          Todos los productos del pedido tienen un comprobante que los respalda.
        </span>
      )}

      {/* ── 2 · LO QUE QUEDA A MEDIAS, QUE SE DICE Y NO BLOQUEA ─────────── */}
      {loQueQueda && (
        <Bloque titulo="Lo que queda a medias">
          <span className="text-sm3 sunmi-text-muted break-words">{loQueQueda}</span>
          {/* Con algo que no deja cerrar, el motivo está abajo en rojo: decir
              "se puede cerrar igual" lo contradiría. */}
          {!noDejaCerrar && (
            <span className="text-sm3 sunmi-text-muted break-words">
              {faltaMirarSinPapel
                ? "Se puede cerrar igual."
                : sinPapel
                  ? "Se puede cerrar igual: lo que entra es lo que contaste."
                  : "Se puede cerrar igual: lo que entra es lo que dice el papel y lo que contaste."}
            </span>
          )}
          {quePasa.map((frase) => (
            <span key={frase} className="text-sm3 sunmi-text-muted break-words">
              {frase}
            </span>
          ))}
        </Bloque>
      )}

      {/* ── 3 · EL PAGO AL PROVEEDOR ─────────────────────────────────────
          Antes del botón final, a propósito: cerrar la compra es también
          decidir cómo queda la deuda, y se confirman juntas. */}
      <Bloque titulo="Pago al proveedor">
        <BloquePagoAlProveedor
          proveedor={proveedor}
          estadoEnPantalla={enPantalla}
          cuenta={cuenta}
          valor={pago}
          onCambiar={setPago}
          puedeRegistrarPago={puedeRegistrarPago}
          medios={MEDIOS}
          ubicacionDuena={ubicacionDuena}
          deshabilitado={guardando}
          yaPagado={yaPagado}
        />
      </Bloque>

      {/* ── 4 · QUÉ VA A PASAR, EN UNA LÍNEA ────────────────────────────── */}
      <Bloque titulo="Al confirmar">
        <span className="text-sm3 sunmi-text-muted break-words">
          {/* Una sola cadena por rama y no el pedazo que cambia pegado al
              resto: dos nodos de texto no se moldean igual que uno, y la hoja
              con papel tiene que quedar idéntica. */}
          {sinPapel
            ? "Entra al stock lo contado, el pedido queda RECIBIDO y no se puede seguir controlando, y nace la deuda con el proveedor con el pago que elegiste. Todo junto: si algo falla, no queda nada a medias."
            : "Entra al stock lo contado y lo que declara el papel, el pedido queda RECIBIDO y no se puede seguir controlando, y nace la deuda con el proveedor con el pago que elegiste. Todo junto: si algo falla, no queda nada a medias."}
        </span>
      </Bloque>

      {/* ── POR QUÉ NO ENTRÓ EL CIERRE, ADENTRO DE LO QUE SE DESPLAZA ──────
          Iba en el pie fijo, arriba del botón, y un motivo largo tapaba la
          mitad del "Medio de pago" (Mauro, 2026-11-06: "Transferencia" quedaba
          cortado). Acá, al final del contenido, queda justo arriba del botón
          al bajar y no se monta sobre ningún campo. */}
      {motivoDelFallo && (
        <div aria-live="polite">
          <SunmiAviso tono="danger">{motivoDelFallo}</SunmiAviso>
        </div>
      )}
    </SunmiModalLayout>
  );
}
