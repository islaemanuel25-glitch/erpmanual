// lib/config/entorno.js
//
// ¿ESTE ERP ES EL DE PRUEBAS? Una sola pregunta, definida una vez.
//
// El entorno de pruebas (pruebas.operix.cloud) corre la MISMA imagen que
// producción, contra una copia de su base. Lo único que lo distingue es
// `ENTORNO=pruebas`, puesto en su `env_file` y en ningún otro lado.
//
// Con eso prendido, toda integración que sale del servidor —leer comprobantes
// con Gemini o Groq, mandar notificaciones push— contesta "deshabilitado en el
// entorno de pruebas" SIN llamar afuera, y la que entra desde afuera —Azul
// Chat— se rechaza. El motivo no es el gasto solamente: una copia con datos
// reales que avisa a teléfonos reales o gasta saldo real deja de ser una
// prueba.
//
// ── POR QUÉ SE MIRA EL `env` INYECTADO Y TAMBIÉN EL DEL PROCESO ───────────
//
// Es la regla de `lib/ia/redDeIa.js`, por el mismo motivo: ser el entorno de
// pruebas es una propiedad del PROCESO, no de la configuración que alguien le
// pasó a una llamada. Si solo se mirara el `env` inyectado, una función que
// recibe un `env` armado a mano saldría a la red adentro del contenedor de
// pruebas. Alcanza con que UNO de los dos lo diga.
//
// Puro y sin imports: lo leen el servidor, el lector, el MCP y los candados.

export const VALOR_ENTORNO_PRUEBAS = "pruebas";

/** Lo que contesta toda integración apagada. Empieza igual en todas. */
export const TEXTO_DESHABILITADO_EN_PRUEBAS = "Deshabilitado en el entorno de pruebas";

/**
 * La marca con la que empiezan las instrucciones del MCP de pruebas y cada una
 * de sus respuestas, para que el chat nunca lo confunda con producción.
 */
export const MARCA_ENTORNO_PRUEBAS = "ENTORNO DE PRUEBAS — nada de esto afecta al ERP real";

const dice = (e) => String(e?.ENTORNO ?? "").trim().toLowerCase() === VALOR_ENTORNO_PRUEBAS;

/** ¿Corre como entorno de pruebas? Con el `env` inyectado o con el del proceso. */
export function esEntornoPruebas(env = process.env) {
  return dice(env) || dice(process.env);
}

/** El texto de una integración apagada, con qué es lo que no se hizo. */
export function deshabilitadoEnPruebas(que) {
  return `${TEXTO_DESHABILITADO_EN_PRUEBAS}: ${que} no sale del servidor en esta copia del ERP.`;
}
