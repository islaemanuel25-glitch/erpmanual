// lib/mcp/turnoDeHerramientas.js
//
// EL TURNO DE LAS HERRAMIENTAS DEL CHAT (2026-12-13).
//
// Cada POST a /api/mcp arma su servidor, pero el pool de conexiones a la base
// es uno solo para todo el proceso, y lo comparte con el POS. Por eso el límite
// vive acá, a nivel de módulo: como mucho `maximo` herramientas corriendo a la
// vez; las demás esperan en fila, en orden de llegada, sin error. El número sale
// de `herramientasSimultaneasMcp()` (lib/mcp/config.js).
//
// Puro, sin imports de servidor: el candado lo ejerce con funciones de mentira.

/** Una fila con `maximo` lugares. `correr(fn)` espera su turno y devuelve lo que devuelva `fn`. */
export function crearTurno(maximo) {
  let corriendo = 0;
  const esperando = [];

  // Al liberar, el lugar pasa DIRECTO al primero que espera, sin bajar el
  // contador: si se bajara, entre el aviso y su continuación un pedido nuevo
  // vería un lugar libre y correrían maximo + 1.
  const liberar = () => {
    const siguiente = esperando.shift();
    if (siguiente) siguiente();
    else corriendo--;
  };

  return {
    async correr(fn) {
      if (corriendo < maximo) corriendo++;
      else await new Promise((r) => esperando.push(r));
      try {
        return await fn();
      } finally {
        liberar();
      }
    },
  };
}
