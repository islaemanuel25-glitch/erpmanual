// lib/compras-proveedor/comprobante/lector/medicionDeLaLlamada.js
//
// DE UNA LLAMADA AL LECTOR A LAS COLUMNAS QUE LA MIDEN EN `LlamadaLector`.
//
// Son dos rutas las que escriben la bitácora —leer y probar la receta—, y la
// medición tiene que salir igual de las dos: si una guardara los tokens y la
// otra no, los números de "cuánto razona Flash" saldrían de la mitad de las
// llamadas sin que nadie se entere. Por eso la traducción vive acá una vez.

const entero = (v) => (Number.isFinite(Number(v)) && v !== null && v !== undefined ? Math.round(Number(v)) : null);

/**
 * @param i  un intento de la cadena o una llamada de la escalada:
 *           `{ duracionMs, tokens: { salida, razonamiento, total } }`
 * @returns las columnas de medición, vacías cuando no hay dato —una llamada
 *          cortada por la espera no trae tokens, y vacío no es cero—.
 */
/**
 * LAS LLAMADAS DE UNA LECTURA, A LA BITÁCORA. Lo único que escriben las dos
 * rutas —leer y probar la receta—.
 *
 * Desde el 2026-12-03 cada llamada real deja su fila al salir
 * (`consultarGemini`, con el contador del tope), con sus tokens y su costo: la
 * ruta la COMPLETA con lo que sabe —el comprobante, quién la pidió, por qué se
 * escaló, lo que contestó— y no escribe otra, que sería contarla dos veces. Una
 * llamada sin fila —ningún camino real la produce hoy— se crea como antes,
 * para no perderla.
 *
 * @param intentos  los de la cadena, la escalada y la orientación
 * @param origen    quién pidió la lectura
 */
export async function guardarEnLaBitacora(db, intentos, { origen = null, comprobanteId = null } = {}) {
  const lista = Array.isArray(intentos) ? intentos : [];
  const contexto = (i) => ({
    origen,
    comprobanteId,
    escalada: i.escalada ?? null,
    detalle: i.ok ? null : i.detalle ?? null,
    respuestaCruda: medicionDeLaLlamada(i).respuestaCruda,
  });
  for (const i of lista.filter((x) => x?.llamadaId)) {
    await db.llamadaLector.update({ where: { id: i.llamadaId }, data: contexto(i) });
  }
  const sinFila = lista.filter((x) => !x?.llamadaId);
  if (sinFila.length) {
    await db.llamadaLector.createMany({
      data: sinFila.map((i) => ({
        modelo: i.lector,
        ok: i.ok === true,
        motivo: i.ok ? null : i.motivo ?? null,
        ...contexto(i),
        ...medicionDeLaLlamada(i),
      })),
    });
  }
}

export function medicionDeLaLlamada(i) {
  return {
    duracionMs: entero(i?.duracionMs),
    tokensSalida: entero(i?.tokens?.salida),
    tokensRazonamiento: entero(i?.tokens?.razonamiento),
    tokensTotal: entero(i?.tokens?.total),
    // Lo que contestó el modelo, tal cual. Vacío si no hubo respuesta.
    respuestaCruda: typeof i?.respuestaCruda === "string" && i.respuestaCruda ? i.respuestaCruda : null,
  };
}
