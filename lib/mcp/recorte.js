// lib/mcp/recorte.js
//
// LO QUE QUEDÓ AFUERA DE UNA LISTA, DICHO (2026-12-10). Una herramienta del
// chat o pagina, o dice que recortó y cuántos quedaron afuera: una lista de
// candidatos cortada en los N más parecidos que no lo dice se lee como si
// fuera todo lo que hay. Todas las herramientas lo dicen con este texto.

/**
 * La frase que va al final de un pendiente con candidatos, o "" si no se
 * recortó nada. `hay` es cuántos coincidían de verdad; `mostrados`, cuántos van.
 */
export function textoDeRecorte(hay, mostrados, { que = "resultados", cuales = "más parecidos", consejo = "con un texto más preciso o el código se achica la lista" } = {}) {
  const total = Number(hay) || 0;
  const van = Number(mostrados) || 0;
  if (!(total > van)) return "";
  return ` Hay ${total} ${que}: van los ${van} ${cuales} y quedaron afuera ${total - van}${consejo ? `; ${consejo}` : ""}.`;
}

/**
 * Lo mismo como dato, para poner al lado de la lista en la respuesta; null si
 * no se recortó nada.
 */
export function datosDeRecorte(hay, mostrados, opciones) {
  const aviso = textoDeRecorte(hay, mostrados, opciones).trim();
  return aviso ? { coincidencias: Number(hay), mostrados: Number(mostrados), quedaronAfuera: Number(hay) - Number(mostrados), aviso } : null;
}
