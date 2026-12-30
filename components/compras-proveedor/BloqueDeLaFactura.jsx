"use client";

// EL BLOQUE DE LA FACTURA: EL PROTAGONISTA DE RECIBIR UN PEDIDO.
//
// ── QUÉ REEMPLAZA, Y POR QUÉ ES UNO SOLO ──────────────────────────────────
//
// Antes esta parte de la pantalla eran tres cosas repartidas: un cartel naranja
// de tres renglones explicando cuándo marcar la recepción, un panel "Factura y
// ganancia" con cuatro campos para teclear a mano —total factura, total real,
// número y fecha—, y un botón "Subir fotos" escondido entre medio.
//
// Los cuatro campos los llena la foto. Pedirlos a mano al lado del botón que
// los completa solo es ofrecer dos caminos para lo mismo, y el manual es el
// que se equivoca. El cartel de tres renglones decía cuándo usar un botón que
// estaba veinte centímetros más abajo.
//
// ── POR QUÉ EL BORDE ES DE 2 Y EN ACENTO ──────────────────────────────────
//
// Es la única acción de la pantalla en este estado. Con el borde de 1 que tiene
// la tarjeta de contexto quedaba como un bloque más de información y había que
// leerlo para darse cuenta de que era lo que había que hacer.
//
// ── DOS PUERTAS Y NO UNA ──────────────────────────────────────────────────
//
// "Sacar foto" abre la cámara —`capture` en el campo de archivo— y es el camino
// normal: el papel está en la mano. "Subir desde el teléfono" abre la galería,
// para cuando la foto ya se sacó o llegó por mensaje. Son el mismo circuito de
// subida y la misma validación: lo único que cambia es de dónde sale el archivo.
//
// ── EN LA COMPUTADORA, UNA SOLA ───────────────────────────────────────────
//
// Desde 768 px no hay cámara ni teléfono: un botón, "Subir la factura", que
// abre el mismo selector de archivos de siempre —foto, PDF o Excel—.

import { Camera } from "lucide-react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import { useDesdeMd } from "@/lib/layout/useEsEscritorio";

export const TITULO_FACTURA = "Sacale una foto a la factura";
export const BAJADA_FACTURA =
  "Se acomodan los productos como vienen en el papel. Si es larga, una foto por hoja.";
export const TEXTO_SACAR_FOTO = "Sacar foto";
export const TEXTO_SUBIR = "Subir desde el teléfono";
export const TITULO_FACTURA_ESCRITORIO = "Subí la factura";
export const BAJADA_FACTURA_ESCRITORIO = "Una foto, un PDF o un Excel. Si es larga, una foto por hoja.";
export const TEXTO_SUBIR_ESCRITORIO = "Subir la factura";
/** La vuelta atrás de "Llegó sin factura" y de "Cargar a mano, sin papel". */
export const TEXTO_TENGO_LA_FACTURA = "Tengo la factura";
export const TEXTO_SIN_FACTURA = "Llegó sin factura";
export const BAJADA_SIN_FACTURA = "Vas a tener que contar los bultos a mano";

export const TEXTO_CARGAR_A_MANO = "Cargar a mano, sin papel";

export default function BloqueDeLaFactura({
  onSacarFoto,
  onSubir,
  onSinFactura,
  // Una compra que nació de "Pagar → Proveedor": no hubo pedido, y el papel
  // puede no estar. Abre la MISMA recepción sin papel que "Llegó sin factura",
  // con "Agregar producto" para cargar lo que vino.
  onCargarAMano = null,
  subiendo = false,
}) {
  const desdeMd = useDesdeMd();
  // ── LA COMPUTADORA: UN SOLO BOTÓN, DEL ANCHO DE SU TEXTO ──────────────
  //
  // No hay cámara, así que el recuadro mide lo que tiene adentro: el alto fijo
  // del celular es el de los dos botones.
  if (desdeMd) {
    return (
      <div className="mx-auto w-full max-w-2xl flex flex-col gap-3" data-recuadro-factura>
        <div className="rounded-xl border-2 sunmi-border-accent sunmi-bg-card px-bloque py-6 flex flex-col items-center text-center gap-renglon">
          <Camera size={32} className="sunmi-text-accent" aria-hidden="true" />
          <span className="text-lg2 font-bold sunmi-text-strong">{TITULO_FACTURA_ESCRITORIO}</span>
          <span className="text-sm3 sunmi-text-muted">{BAJADA_FACTURA_ESCRITORIO}</span>
          <SunmiButton color="primary" type="button" disabled={subiendo} onClick={onSubir} className="px-6 font-bold">
            {subiendo ? "Subiendo…" : TEXTO_SUBIR_ESCRITORIO}
          </SunmiButton>
        </div>
        {onCargarAMano && (
          <SunmiLinkButton
            onClick={onCargarAMano}
            disabled={subiendo}
            className="self-center text-sm3 font-medium sunmi-text-accent"
          >
            {TEXTO_CARGAR_A_MANO}
          </SunmiLinkButton>
        )}
        {onSinFactura && (
          <div className="flex flex-col items-center gap-dato">
            <SunmiButton color="slate" type="button" onClick={onSinFactura}>
              {TEXTO_SIN_FACTURA}
            </SunmiButton>
            <span className="text-sm3 sunmi-text-muted text-center">{BAJADA_SIN_FACTURA}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="min-h-bloqueFactura rounded-xl border-2 sunmi-border-accent sunmi-bg-card px-bloque py-4.5 flex flex-col items-center text-center gap-renglon">
        <Camera size={32} className="sunmi-text-accent" aria-hidden="true" />

        <span className="text-lg2 font-bold sunmi-text-strong">{TITULO_FACTURA}</span>

        <span className="text-sm3 sunmi-text-muted">{BAJADA_FACTURA}</span>

        <SunmiButton
          color="primary"
          type="button"
          disabled={subiendo}
          onClick={onSacarFoto}
          className="w-full min-h-botonFoto justify-center text-sm3 font-bold"
        >
          {subiendo ? "Subiendo…" : TEXTO_SACAR_FOTO}
        </SunmiButton>

        {/* Sin caja propia: la caja es este bloque. `SunmiLinkButton` da un
            botón de verdad —tocable con teclado y con foco— y sin fondo. */}
        <SunmiLinkButton
          onClick={onSubir}
          disabled={subiendo}
          className="text-sm3 font-medium sunmi-text-accent no-underline"
        >
          {TEXTO_SUBIR}
        </SunmiLinkButton>
      </div>

      {onCargarAMano && (
        <SunmiLinkButton
          onClick={onCargarAMano}
          disabled={subiendo}
          className="self-center text-sm3 font-medium sunmi-text-accent"
        >
          {TEXTO_CARGAR_A_MANO}
        </SunmiLinkButton>
      )}

      {/* ── LA SALIDA SECUNDARIA ────────────────────────────────────────────
          Existe porque el caso pasa: el camión llega y la factura viene después,
          o no viene. Va en slate y abajo, no compitiendo con la foto, y dice lo
          que cuesta —contar los bultos a mano— en vez de dejarlo descubrir.

          SIN MANEJADOR NO SE DIBUJA. Un pedido nacido de una factura no tiene
          esta salida: el pedido ES la factura, así que sin papel no hay nada
          que contar a mano. Dibujar el botón y no hacer nada es peor que no
          tenerlo. */}
      {onSinFactura && (
      <div className="flex flex-col gap-dato">
        <SunmiButton
          color="slate"
          type="button"
          onClick={onSinFactura}
          className="w-full min-h-toque justify-center text-sm3"
        >
          {TEXTO_SIN_FACTURA}
        </SunmiButton>
        <span className="text-sm3 sunmi-text-muted text-center">{BAJADA_SIN_FACTURA}</span>
      </div>
      )}
    </>
  );
}
