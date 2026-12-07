// scripts/auditoria/bitacora-comprobante-nan.mjs
//
// DE QUÉ COMPROBANTE ERA CADA FILA "Comprobante #NaN" DE LA BITÁCORA.
//
//   DATABASE_URL=… node --import ./scripts/alias-loader.mjs scripts/auditoria/bitacora-comprobante-nan.mjs
//
// ── DE DÓNDE SALEN ──────────────────────────────────────────────────────────
//
// Desde el 2026-08-12, marcar revisada una línea del papel guardaba la línea
// pidiendo de vuelta solo id, revisada y cuándo, y el interceptor de la
// Bitácora tomaba el comprobante de ese "después", que no lo trae. La fila
// quedaba como "Comprobante #NaN", con `entidadId` "NaN": imposible de
// encontrar desde el comprobante. Arreglado el 2026-12-07 en
// `lib/auditoria/interceptor.js`. Las filas viejas NO se tocan: este script
// dice de qué comprobante era cada una, para poder consultarla.
//
// ── CÓMO LO AVERIGUA, EN ORDEN ──────────────────────────────────────────────
//
//  1. "directo": la fila misma lo dice. El mismo defecto mostraba cada campo
//     que la escritura no devolvió como "valor → vacío", y uno de ellos es
//     "Comprobante Id": su valor de antes ES el comprobante.
//  2. "por la línea y la fecha": las líneas del papel que quedaron revisadas
//     en el minuto anterior a la fila (la fila se escribe apenas termina el
//     pedido), por la misma persona y del mismo grupo; si la fila trae el
//     texto del renglón, también por ese texto. Si los candidatos son de
//     varios comprobantes se listan todos y se marca "dudoso": marcar una
//     línea marca también sus hermanas de los otros papeles de la entrega.
//  3. "sin rastro": la línea se volvió a marcar después y su fecha ya no es
//     la de esa fila, o el papel se borró.
//
// ── SOLO LECTURA ────────────────────────────────────────────────────────────
//
// Pide el cliente en nivel LECTURA y no tiene una sola escritura: lo afirma
// `scripts/auditoria/soloLectura.test.mjs`. En esta tanda no se corre en
// producción.

import { crearClientePrisma, LECTURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: LECTURA });
const { labelDe } = await import("../../lib/auditoria/formato.js");

const ROTULO_COMPROBANTE = labelDe("comprobanteId");
const ROTULO_TEXTO = labelDe("textoCrudo");
const ANTES_MS = 60_000;
const DESPUES_MS = 5_000;

/** "1.234" (es-AR) o 1234 → 1234; lo que no sea un número entero, null. */
function entero(v) {
  const t = String(v ?? "").replace(/\./g, "").trim();
  return /^\d+$/.test(t) ? Number(t) : null;
}

const campos = (fila) => (Array.isArray(fila.cambios) ? fila.cambios : []).flatMap((x) => x?.campos ?? []);

async function deQueComprobante(fila) {
  const directo = entero(campos(fila).find((x) => x.label === ROTULO_COMPROBANTE)?.antes);
  if (directo) return { comprobantes: [directo], como: "directo" };

  const texto = campos(fila).find((x) => x.label === ROTULO_TEXTO)?.antes ?? null;
  const t = fila.createdAt.getTime();
  const lineas = await c.comprobanteLinea.findMany({
    where: {
      revisadoEnRecepcionAt: { gte: new Date(t - ANTES_MS), lte: new Date(t + DESPUES_MS) },
      ...(fila.usuarioId != null ? { revisadoEnRecepcionPorId: fila.usuarioId } : {}),
      ...(fila.grupoId != null ? { comprobante: { grupoId: fila.grupoId } } : {}),
      ...(texto ? { textoCrudo: String(texto) } : {}),
    },
    select: { comprobanteId: true },
  });
  const comprobantes = [...new Set(lineas.map((l) => l.comprobanteId))].sort((a, b) => a - b);
  if (comprobantes.length === 0) return { comprobantes, como: "sin rastro" };
  return { comprobantes, como: comprobantes.length === 1 ? "por la línea y la fecha" : "dudoso" };
}

try {
  const filas = await c.auditoriaBitacora.findMany({
    where: { entidad: "Comprobante", entidadId: "NaN" },
    orderBy: { id: "asc" },
    select: { id: true, createdAt: true, usuarioId: true, grupoId: true, accion: true, cambios: true },
  });
  const cuenta = { directo: 0, "por la línea y la fecha": 0, dudoso: 0, "sin rastro": 0 };
  for (const fila of filas) {
    const { comprobantes, como } = await deQueComprobante(fila);
    cuenta[como] += 1;
    const cuales = comprobantes.length ? comprobantes.map((id) => `#${id}`).join(", ") : "—";
    console.log(`fila ${fila.id} · ${fila.createdAt.toISOString()} · ${fila.accion} · usuario ${fila.usuarioId ?? "—"} · comprobante ${cuales} · ${como}`);
  }
  console.log(`\n${filas.length} filas "Comprobante #NaN": ${Object.entries(cuenta).map(([k, n]) => `${n} ${k}`).join(", ")}.`);
} finally {
  await c.$disconnect();
}
