// scripts/test/sinComentarios.mjs
//
// SACAR LOS COMENTARIOS DE UN FUENTE ANTES DE QUE UN CANDADO LO LEA
// (2026-12-07, última tanda de la auditoría de reversiones).
//
// La regla 5 de CLAUDE.md pide que un candado que mira código saque los
// comentarios antes de mirar. La forma de una línea que circulaba —
// `.replace(/\/\/[^\n]*/g, "")`— se come TODO lo que sigue a cualquier `//`,
// también el de una URL adentro de un string: en
//   const link = `https://operix.cloud/x`; escribir(link);
// borraba `operix.cloud/x\`; escribir(link);`. Un candado que busca que algo
// NO esté pasaba en verde sin mirar ese código; uno que busca que esté, daba
// rojo falso. La versión con `(^|[^:])` adelante salva la URL pero no un
// `"a // b"` ni un `//` en un template.
//
// Ésta recorre el fuente sabiendo si está adentro de un string ('…', "…",
// `…`, con sus escapes) o de un comentario. Las expresiones regulares
// literales se tratan como código: un `//` adentro de una regex no aparece en
// los fuentes que leen los candados, y si apareciera se vería como rojo, no
// como un verde falso. Los saltos de línea de un comentario de bloque se
// conservan, así los números de línea no se corren.

/** El fuente sin comentarios `//` ni `/* … *\/`, sin tocar lo que está en strings. */
export function sinComentarios(fuente) {
  const s = String(fuente ?? "");
  let out = "";
  let i = 0;
  let enString = null; // la comilla que lo abrió
  while (i < s.length) {
    const c = s[i];
    const d = s[i + 1];
    if (enString) {
      out += c;
      if (c === "\\") {
        out += d ?? "";
        i += 2;
        continue;
      }
      if (c === enString) enString = null;
      i += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      enString = c;
      out += c;
      i += 1;
      continue;
    }
    if (c === "/" && d === "/") {
      while (i < s.length && s[i] !== "\n") i += 1;
      continue;
    }
    if (c === "/" && d === "*") {
      const fin = s.indexOf("*/", i + 2);
      const hasta = fin === -1 ? s.length : fin + 2;
      out += s.slice(i, hasta).replace(/[^\n]/g, "");
      i = hasta;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}
