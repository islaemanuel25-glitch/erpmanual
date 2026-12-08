// lib/diagnostico/sensible.js
//
// LO QUE NUNCA SE GUARDA EN UN REGISTRO DE DIAGNÓSTICO.
//
// El registro de errores y el de llamadas del MCP los lee un administrador
// desde el chat. Lo que quede escrito ahí sale de la base, así que no puede
// llevar contraseñas, tokens, cookies, el PIN de un operador ni la URL de la
// base con su clave. Se tapa en dos formas, y las dos se aplican siempre:
//
//   · por NOMBRE: un campo que se llama como un secreto (`password`, `token`,
//     `pin`, `cookie`, `confirmacionId`…) se guarda como "***" sin mirar qué
//     tiene. Es la única defensa que no depende de reconocer el valor.
//   · por FORMA: dentro de un texto libre (un mensaje de error, una pila) se
//     tapan los valores que tienen cara de secreto: el usuario y la clave de una
//     URL, un `Bearer …`, un JWT, un `clave=valor` con nombre de secreto.
//
// Es puro: no toca la base. Lo prueban sus candados.

export const TAPADO = "***";

/** Los nombres de campo que se tapan enteros. */
const NOMBRE_SENSIBLE = /pass|contrase|clave|secret|token|cookie|authori[sz]ation|bearer|^pin$|pin_|_pin|voucher|confirmacionid|apikey|api_key|credencial|firma/i;

export const esNombreSensible = (nombre) => NOMBRE_SENSIBLE.test(String(nombre ?? ""));

const FORMAS = [
  // postgresql://usuario:clave@host → postgresql://***@host
  [/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, `$1${TAPADO}@`],
  // Authorization: Bearer xxx / Bearer xxx
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${TAPADO}`],
  // Un JWT suelto: tres partes en base64url separadas por puntos.
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, TAPADO],
  // clave=valor o "clave": "valor" con nombre de secreto.
  [/((?:pass(?:word)?|contrase(?:ñ|n)a|clave|secret|token|cookie|pin|api[_-]?key|confirmacionId)["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi, `$1${TAPADO}`],
];

/** Un texto libre con los secretos que tienen forma reconocible tapados. */
export function taparTexto(texto) {
  if (texto === null || texto === undefined) return texto;
  let t = String(texto);
  for (const [forma, reemplazo] of FORMAS) t = t.replace(forma, reemplazo);
  return t;
}

/**
 * Un valor cualquiera (objeto, lista, texto) con los campos de nombre sensible
 * tapados y los textos pasados por `taparTexto`. No muta el original.
 */
export function taparValor(valor, profundidad = 0) {
  if (profundidad > 8) return TAPADO;
  if (typeof valor === "string") return taparTexto(valor);
  if (Array.isArray(valor)) return valor.map((v) => taparValor(v, profundidad + 1));
  if (valor && typeof valor === "object" && !(valor instanceof Date)) {
    const out = {};
    for (const [k, v] of Object.entries(valor)) out[k] = esNombreSensible(k) ? TAPADO : taparValor(v, profundidad + 1);
    return out;
  }
  return valor;
}
