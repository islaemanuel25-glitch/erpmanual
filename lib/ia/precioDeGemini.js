// lib/ia/precioDeGemini.js
//
// CUÁNTO CUESTA CADA LLAMADA A GEMINI, CON EL PRECIO OFICIAL.
//
// ── POR QUÉ EXISTE (Emanuel, 2026-12-03) ──────────────────────────────────
//
// Emanuel cargó saldo en Google tres veces sin poder saber cuánto le cobraba
// cada lectura: la bitácora guardaba tokens de salida y razonamiento pero no
// los de entrada, ni el precio. Desde ese día cada llamada guarda su costo
// (`LlamadaLector.costoMicroUsd`), calculado acá y en ningún otro lado.
//
// ── DE DÓNDE SALE CADA NÚMERO ─────────────────────────────────────────────
//
// La página oficial de precios de la API de Gemini, nivel pago, pestaña
// Standard, en dólares por millón de tokens, leída el 2026-12-03:
// https://aistudio.google.com/docs/pricing (antes ai.google.dev, redirige), y
// las páginas de cada modelo en https://aistudio.google.com/docs/models/. En
// todas, la salida dice "Output price (including thinking tokens)": el
// razonamiento se cobra como salida.
//
//   gemini-3.6-flash        entrada $0,75 · salida $3,75 hasta el 2026-12-31;
//                           desde el 2027-01-01, $1,50 y $7,50.
//   gemini-3.1-pro-preview  entrada $2,00 · salida $12,00 (prompts ≤ 200k).
//   gemini-3.1-flash-lite   entrada $0,25 · salida $1,50.
//   gemini-3.5-flash        dado de baja: Google lo atiende con gemini-3.6-flash
//                           y lo cobra a ese precio.
//   gemini-2.5-pro          dado de baja: lo atiende gemini-3.8-flash, a $0,75 y
//                           $3,75 hasta el 2026-12-31.
//
// Un modelo que no está acá no tiene costo: queda vacío, no en cero. Cuando
// Google cambie un precio —el de Flash se duplica el 2027-01-01—, se cambia
// acá con su fecha.
//
// ── LA CUENTA ─────────────────────────────────────────────────────────────
//
// Precio en dólares por millón de tokens × tokens = millonésimas de dólar. Por
// eso el costo se guarda en micro-dólares enteros, sin redondeos intermedios.

/** Desde cuándo vale el precio nuevo de Flash. */
const ENERO_2027 = Date.UTC(2027, 0, 1);

const FLASH_HASTA_2026 = Object.freeze({ entrada: 0.75, salida: 3.75 });
const FLASH_DESDE_2027 = Object.freeze({ entrada: 1.5, salida: 7.5 });

/** Precio por millón de tokens de cada modelo en una fecha, o null si no está. */
export function precioDelModelo(modelo, cuando = new Date()) {
  const m = String(modelo ?? "").trim();
  const flash = new Date(cuando).getTime() >= ENERO_2027 ? FLASH_DESDE_2027 : FLASH_HASTA_2026;
  if (m === "gemini-3.6-flash" || m === "gemini-3.5-flash" || m === "gemini-2.5-pro" || m === "gemini-3.8-flash") return flash;
  if (m === "gemini-3.1-pro-preview") return { entrada: 2, salida: 12 };
  if (m === "gemini-3.1-flash-lite") return { entrada: 0.25, salida: 1.5 };
  return null;
}

const entero = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Math.round(Number(v)) : null);

/**
 * LOS TOKENS DE UNA RESPUESTA, como los informa Google en `usageMetadata`.
 *
 * @returns `{ entrada, salida, razonamiento, total }`, cada uno entero o null
 */
export function tokensDeLaRespuesta(uso) {
  if (!uso || typeof uso !== "object") return { entrada: null, salida: null, razonamiento: null, total: null };
  return {
    entrada: entero(uso.promptTokenCount),
    salida: entero(uso.candidatesTokenCount),
    razonamiento: entero(uso.thoughtsTokenCount),
    total: entero(uso.totalTokenCount),
  };
}

/**
 * LO QUE COSTÓ UNA LLAMADA, EN MILLONÉSIMAS DE DÓLAR, o null si no se sabe.
 *
 * @param modelo  el que la atendió
 * @param tokens  `{ entrada, salida, razonamiento }` (`tokensDeLaRespuesta`)
 */
export function costoMicroUsd({ modelo, tokens, cuando = new Date() } = {}) {
  const precio = precioDelModelo(modelo, cuando);
  if (!precio || !tokens || tokens.entrada === null || tokens.entrada === undefined) return null;
  const salida = (Number(tokens.salida) || 0) + (Number(tokens.razonamiento) || 0);
  return Math.round(Number(tokens.entrada) * precio.entrada + salida * precio.salida);
}
