// LOS TEXTOS QUE DIBUJA UN PDF DE `pdf-lib`: cada `drawText` es un `<HEX> Tj`.

import zlib from "node:zlib";

export function textosDelPdf(bytes) {
  const crudo = Buffer.from(bytes);
  const textos = [];
  let desde = 0;
  for (;;) {
    const i = crudo.indexOf("stream", desde, "latin1");
    if (i === -1) break;
    const inicio = crudo[i + 6] === 0x0d ? i + 8 : i + 7;
    const fin = crudo.indexOf("endstream", inicio, "latin1");
    let plano = null;
    try {
      plano = zlib.inflateSync(crudo.subarray(inicio, fin)).toString("latin1");
    } catch {
      plano = crudo.subarray(inicio, fin).toString("latin1");
    }
    for (const m of plano.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)) textos.push(Buffer.from(m[1], "hex").toString("latin1"));
    desde = fin + 9;
  }
  return textos;
}
