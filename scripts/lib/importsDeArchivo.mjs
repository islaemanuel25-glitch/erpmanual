// LOS IMPORTS DE UN ARCHIVO, LEÍDOS DEL FUENTE.
//
// Salió de `scripts/soloServidorFueraDelNavegador.test.mjs` tal cual estaba,
// cuando un segundo candado —el de lo que viaja en la imagen para
// `scripts/medir-danos-auditoria.mjs`— necesitó lo mismo. Dos lectores de
// imports se rompen el día que uno aprende un caso y el otro no (CLAUDE.md,
// regla 1).

/** El código sin comentarios: un import nombrado en prosa no es un import. */
export const sinComentarios = (texto) => texto.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");

/** Los especificadores que importa un archivo: estáticos, re-exportados y dinámicos. */
export function importsDe(texto) {
  const codigo = sinComentarios(texto);
  const out = new Set();
  for (const re of [
    /\bfrom\s*["']([^"'\n]+)["']/g,
    /(?:^|[;\s])import\s*["']([^"'\n]+)["']/g,
    /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/g,
  ]) {
    for (const m of codigo.matchAll(re)) out.add(m[1]);
  }
  return [...out];
}
