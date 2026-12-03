// lib/ia/redDeIa.js
//
// LA RED HACIA LA IA SE PUEDE PROHIBIR, Y LAS PRUEBAS LA PROHÍBEN.
//
// Vivía en `salidaEstructurada.js`, que la sigue reexportando. Se mudó acá el
// 2026-12-03 para que el lector de comprobantes (`gemini.js`) la use sin
// arrastrar la base: `salidaEstructurada` importa el contador, y el contador la
// base. Una sola definición, dos que la usan.
//
// ── POR QUÉ ES UNA EXCEPCIÓN Y NO UN "no hagas eso" ───────────────────────
//
// Con veinte consultas por día, una suite que por descuido llame de verdad se
// come la cuota de la jornada de trabajo. Ya pasó: el 2026-08-27 unas
// mediciones gastaron dieciséis de veinte.
//
// Un comentario que pida no hacerlo no lo impide. Esto sí: cuando
// `IA_PROHIBIR_RED` está en "1" y nadie inyectó un `fetch` de mentira, la puerta
// LANZA en vez de salir a la red. El cargador de las pruebas —
// `scripts/alias-loader.mjs`— la pone, así que toda la suite queda cubierta sin
// que cada archivo tenga que acordarse.
//
// Lanzar y no devolver un error tranquilo es a propósito: un `{ok:false}` se
// podría confundir con "el servicio no contestó" y pasar desapercibido. Una
// excepción rompe la prueba y nombra el problema.

export class RedDeIaProhibida extends Error {
  constructor() {
    super(
      "PRUEBA INTENTÓ LLAMAR A LA IA DE VERDAD. Las pruebas usan respuestas sintéticas: " +
        "pasá `fetchImpl` con un doble. Si de verdad hace falta una llamada real, es un " +
        "comando aparte y con autorización explícita."
    );
    this.name = "RedDeIaProhibida";
  }
}

/**
 * Se mira el entorno inyectado Y el del proceso, y alcanza con que UNO lo diga.
 *
 * La prohibición es una propiedad de la CORRIDA —"esto es una prueba"— y no de
 * la configuración que se le pasó a esta llamada. Los candados inyectan un `env`
 * de mentira con la clave adentro; si solo se mirara ése, la prohibición que
 * pone el cargador de pruebas no llegaría nunca y el control sería decorativo.
 */
export function redDeIaProhibida(env = process.env) {
  const dice = (e) => String(e?.IA_PROHIBIR_RED ?? "") === "1";
  return dice(env) || dice(process.env);
}
