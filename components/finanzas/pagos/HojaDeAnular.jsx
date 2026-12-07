"use client";

// components/finanzas/pagos/HojaDeAnular.jsx
//
// LA HOJA DE ANULAR UN PAGO O UN GASTO (2026-12-06). La usan el detalle de un
// gasto —el gasto entero o un pago suyo— y el de una cuenta por pagar —un pago
// a proveedor—.
//
// ── LA PANTALLA NO CALCULA NADA ──────────────────────────────────────────
//
// Al abrir, pide la vista previa a la ruta de anular (GET, no escribe) y
// muestra lo que el servidor redactó: los renglones de "qué va a pasar" —cuánto
// vuelve y a qué caja y turno, cómo queda el saldo o la deuda, qué pagos se
// anulan con el gasto— y el aviso de Tesorería si lo manda. Si dice que no se
// puede, muestra su motivo y no ofrece el botón. Confirmar es el POST a la
// MISMA ruta con el motivo. Ningún importe, saldo ni turno se arma acá: la
// regla vive en `lib/finanzas/anulacionDePagosServer.js`, y es la misma que usa
// la herramienta MCP.
//
// El aviso de Tesorería viene también entre los renglones (así lo lee el MCP);
// acá se saca de la lista para mostrarlo debajo, con la pieza de aviso. Se
// reconoce por ser el texto exacto que el servidor mandó en `cajas[].tesoreria`,
// no por cómo empieza.
//
// ── `destructivo` ─────────────────────────────────────────────────────────
//
// Lo que se pierde al cerrar sin querer es el motivo escrito: tocar el velo no
// cierra. Para salir está "Cerrar".

import { useEffect, useState } from "react";

import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import { Campo } from "./CamposDeOrigenDelPago";

export const ROTULO_QUE_VA_A_PASAR = "QUÉ VA A PASAR";
export const ROTULO_MOTIVO = "Motivo (obligatorio)";

/** Los avisos de Tesorería de la vista previa, tal cual los redactó el servidor. */
export function avisosDeTesoreria(previa) {
  return (previa?.cajas || []).map((c) => c?.tesoreria?.aviso).filter(Boolean);
}

/**
 * Los renglones del servidor, en su orden, sin los avisos de Tesorería (van
 * aparte). Si la ruta manda `puntos` —el resumen redactado para esta hoja, como
 * la de anular una recepción, cuyos `renglones` son el detalle para el MCP—,
 * van ésos tal cual.
 */
export function puntosDeLaPrevia(previa) {
  if (Array.isArray(previa?.puntos)) return previa.puntos;
  const avisos = new Set(avisosDeTesoreria(previa));
  return (previa?.renglones || []).filter((r) => !avisos.has(r));
}

/**
 * Los avisos que la ruta redactó para esta hoja (2026-12-07, anular una
 * recepción): `[{ tono, titulo, items }]`, cada uno con el tono de
 * `SunmiAviso`. Sin `avisos` en la respuesta, ninguno: las de pagos y gastos no
 * los mandan.
 */
export function avisosDeLaPrevia(previa) {
  return Array.isArray(previa?.avisos) ? previa.avisos : [];
}

/** Sin motivo no se confirma. El servidor lo vuelve a exigir. */
export const hayMotivo = (motivo) => String(motivo || "").trim().length > 0;

async function pedir(url, opciones, f, error) {
  const res = await f(url, { credentials: "include", ...opciones });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.ok) throw new Error(j?.error || error);
  return j;
}

/** La vista previa: GET a la ruta de anular. No escribe. */
export function leerVistaPrevia(url, f = fetch) {
  return pedir(url, {}, f, "No se pudo saber qué pasaría al anular.");
}

/**
 * Anular: POST a la MISMA ruta, con el motivo tal cual se escribió. Si la vista
 * previa trajo `huella` —lo que se mostró, en la forma que el servidor compara
 * (anular una recepción, 2026-12-07)—, va de vuelta: si algo cambió entre la
 * vista previa y el botón, el servidor no anula y pide mirarla de nuevo.
 */
export function confirmarAnulacion(url, motivo, f = fetch, { huella } = {}) {
  const cuerpo = huella === undefined || huella === null ? { motivo } : { motivo, huella };
  return pedir(
    url,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) },
    f,
    "No se pudo anular."
  );
}

/**
 * La hoja dibujada, sin estado: todo llega por props. Es lo que prueban los
 * candados; `HojaDeAnular` le pone el pedido al servidor.
 */
export function VistaHojaDeAnular({
  titulo,
  textoConfirmar,
  resumen,
  previa = null,
  cargando = false,
  error = "",
  motivo = "",
  onMotivo,
  enviando = false,
  onConfirmar,
  onCerrar,
}) {
  const puede = previa?.anulable === true;
  const puntos = puede ? puntosDeLaPrevia(previa) : [];
  const avisos = puede ? avisosDeTesoreria(previa) : [];
  const delServidor = puede ? avisosDeLaPrevia(previa) : [];

  return (
    <SunmiModalLayout
      open
      title={titulo}
      onClose={enviando ? undefined : onCerrar}
      z={NIVEL_MODAL_GLOBAL}
      destructivo
      forma="hoja-o-centrado"
      espacioCuerpo="mt-2 gap-3"
      footer={
        puede ? (
          <SunmiBotonAncho
            tipo="peligroRelleno"
            onClick={onConfirmar}
            disabled={enviando || !hayMotivo(motivo)}
          >
            {enviando ? "Anulando…" : textoConfirmar}
          </SunmiBotonAncho>
        ) : null
      }
    >
      {resumen ? <p className="text-xs2 sunmi-text-muted break-words">{resumen}</p> : null}

      {cargando ? <SunmiLoader /> : null}

      {previa && !puede ? (
        <SunmiAviso tono="danger" titulo="No se puede anular">
          {previa.motivoBloqueo}
        </SunmiAviso>
      ) : null}

      {puede ? (
        <div className="sunmi-btn-accent-soft rounded-2xl p-4 space-y-2">
          <div className="text-xs2 font-semibold sunmi-text-muted tracking-wider">{ROTULO_QUE_VA_A_PASAR}</div>
          <ul className="space-y-2">
            {puntos.map((p, i) => (
              <li key={i} className="flex gap-2 text-sm3 sunmi-text-strong leading-snug">
                <span aria-hidden="true" className="sunmi-text-muted">•</span>
                <span>{p}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {avisos.map((a, i) => (
        <SunmiAviso key={i} tono="warning" titulo="Tesorería ya verificó esta caja">
          {a}
        </SunmiAviso>
      ))}

      {delServidor.map((a, i) => (
        <SunmiAviso key={`aviso-${i}`} tono={a.tono} titulo={a.titulo}>
          {/* El cuerpo de `SunmiAviso` es un <p>: un renglón por producto va
              en <span> de bloque, porque una lista adentro de un <p> no es HTML. */}
          {(a.items || []).map((t, j) => (
            <span key={j} className="block break-words">
              {t}
            </span>
          ))}
        </SunmiAviso>
      ))}

      {puede ? (
        <Campo rotulo={ROTULO_MOTIVO}>
          <SunmiInput
            value={motivo}
            onChange={(e) => onMotivo?.(e.target.value)}
            placeholder="Por qué se anula"
            aria-label={ROTULO_MOTIVO}
            disabled={enviando}
          />
        </Campo>
      ) : null}

      {error ? (
        <SunmiAviso tono="danger" titulo="No se anuló">
          {error}
        </SunmiAviso>
      ) : null}
    </SunmiModalLayout>
  );
}

/**
 * @param {object} props
 * @param {string} props.titulo          "Anular pago" o "Anular gasto"
 * @param {string} props.resumen         el renglón secundario: qué se anula
 * @param {string} props.url             la ruta de anular (GET previa, POST anula)
 * @param {() => void} props.onCerrar
 * @param {(respuesta) => void} props.onAnulado
 */
export default function HojaDeAnular({ titulo, resumen, url, onCerrar, onAnulado }) {
  const [previa, setPrevia] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState("");
  const [motivo, setMotivo] = useState("");
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let vigente = true;
    setPrevia(null);
    setCargando(true);
    setError("");
    setMotivo("");
    leerVistaPrevia(url)
      .then((j) => vigente && setPrevia(j))
      .catch((e) => vigente && setError(e.message))
      .finally(() => vigente && setCargando(false));
    return () => {
      vigente = false;
    };
  }, [url]);

  const confirmar = async () => {
    setEnviando(true);
    setError("");
    try {
      const j = await confirmarAnulacion(url, motivo, fetch, { huella: previa?.huella });
      onAnulado?.(j);
    } catch (e) {
      setError(e.message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <VistaHojaDeAnular
      titulo={titulo}
      textoConfirmar={titulo}
      resumen={resumen}
      previa={previa}
      cargando={cargando}
      error={error}
      motivo={motivo}
      onMotivo={setMotivo}
      enviando={enviando}
      onConfirmar={confirmar}
      onCerrar={onCerrar}
    />
  );
}
