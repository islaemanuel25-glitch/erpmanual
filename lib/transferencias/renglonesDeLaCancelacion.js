// lib/transferencias/renglonesDeLaCancelacion.js
//
// QUÉ RENGLONES DEVUELVE AL ORIGEN CANCELAR UNA TRANSFERENCIA, Y CUÁLES SALTEA.
//
// Lo usan las dos puntas: la ruta de cancelar (`app/api/transferencias/
// cancelar`), que con esto decide qué escribe, y la previsualización de la
// herramienta cancelar_transferencia del MCP, que lo dice antes. Una sola
// regla: si se escribiera aparte, lo que el chat avisa y lo que la ruta hace se
// separarían el día que una de las dos cambie.
//
// Se saltea —hoy en silencio, en la ruta— un renglón:
//   · sin cantidad enviada (nada que devolver);
//   · cuya cantidad física no se puede leer del snapshot (`fisicasEnviadasDe`
//     devuelve null): la ruta devuelve stock y no puede inventar cuánto;
//   · cuyo producto NO EXISTE en el origen (no hay ProductoLocal de esa base en
//     el local que mandó): no hay fila donde devolverlo.
//
// Avisar al operador desde la pantalla no es de esta tanda (tanda 7 del
// relevamiento, 2026-12-05): la herramienta lo muestra, la ruta sigue igual.

import { fisicasEnviadasDe } from "@/lib/transferencias/recepcionUI";

/** Lo que cada renglón necesita para decidir. Lo usa el select de la ruta. */
export const SELECT_DETALLE_DE_LA_CANCELACION = {
  id: true,
  cantidad: true,
  recibido: true,
  unidadEnviada: true,
  sueltosPorUnidadCongelado: true,
  producto: {
    select: { base: { select: { id: true, nombre: true, factor_pack: true } } },
  },
};

export const MOTIVO_SALTEO = Object.freeze({
  SIN_CANTIDAD: "SIN_CANTIDAD",
  CANTIDAD_ILEGIBLE: "CANTIDAD_ILEGIBLE",
  FALTA_EN_EL_ORIGEN: "FALTA_EN_EL_ORIGEN",
});

export const TEXTO_SALTEO = Object.freeze({
  [MOTIVO_SALTEO.SIN_CANTIDAD]: "no se envió cantidad: no hay nada que devolver",
  [MOTIVO_SALTEO.CANTIDAD_ILEGIBLE]: "no se puede saber cuántas unidades salieron, así que no se devuelve nada al origen",
  [MOTIVO_SALTEO.FALTA_EN_EL_ORIGEN]: "el producto no existe en el origen, así que no hay dónde devolverlo: su stock en tránsito no se libera",
});

/**
 * @param db  el cliente o la transacción
 * @param t   `{ origenId, detalle: [SELECT_DETALLE_DE_LA_CANCELACION] }`
 * @returns `[{ detalleId, baseId, nombre, unidades, productoOrigenId, saltea: MOTIVO_SALTEO|null }]`
 */
export async function renglonesDeLaCancelacion(db, t) {
  const salida = [];
  for (const d of t.detalle ?? []) {
    const base = d.producto?.base ?? {};
    const renglon = { detalleId: d.id, baseId: base.id ?? null, nombre: base.nombre ?? null, unidades: null, productoOrigenId: null, saltea: null };
    salida.push(renglon);
    if (Number(d.cantidad || 0) <= 0) {
      renglon.saltea = MOTIVO_SALTEO.SIN_CANTIDAD;
      continue;
    }
    // Con el N CONGELADO al despachar (tercer nivel de empaque): el origen
    // descontó factor × N por bulto, y es eso lo que vuelve. Null = 1.
    const unidades = fisicasEnviadasDe(d, { sueltosPorUnidad: d.sueltosPorUnidadCongelado });
    if (unidades == null || unidades <= 0) {
      renglon.saltea = MOTIVO_SALTEO.CANTIDAD_ILEGIBLE;
      continue;
    }
    renglon.unidades = unidades;
    // El detalle apunta al ProductoLocal del DESTINO; el del origen se
    // resuelve por baseId.
    const productoOrigen = await db.productoLocal.findUnique({
      where: { localId_baseId: { localId: t.origenId, baseId: base.id } },
      select: { id: true },
    });
    if (!productoOrigen) {
      renglon.saltea = MOTIVO_SALTEO.FALTA_EN_EL_ORIGEN;
      continue;
    }
    renglon.productoOrigenId = productoOrigen.id;
  }
  return salida;
}
