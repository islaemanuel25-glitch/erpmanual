// JUNTAR LAS HOJAS DE UNA FACTURA EN UN SOLO COMPROBANTE.
//
// ── POR QUÉ EL RESULTADO ES UN COMPROBANTE Y NO UN GRUPO DE COMPROBANTES ───
//
// Porque "una factura = un comprobante con varias fotos" es lo que este sistema
// ya sabe hacer, en todos lados: la verificación del total, la conciliación
// contra el pedido, la cobertura, la ganancia y las dos pantallas están
// escritas sobre esa forma y funcionan.
//
// La alternativa —dejar cada hoja como su propio comprobante y enseñarle a todo
// lo demás a sumarlas— habría tocado nueve módulos para conseguir lo mismo. Lo
// único que cambia en esta tanda es QUIÉN decide que dos fotos son la misma
// factura: antes lo contestaba una persona al subir, ahora lo dice el papel.
//
// ── LOS RENGLONES SE MUEVEN, NO SE REHACEN ────────────────────────────────
//
// `ComprobanteLinea` se actualiza de comprobante y de orden. Borrarlos y
// crearlos de nuevo perdería todo lo que una persona ya decidió sobre ellos —a
// qué producto se vinculó, la unidad elegida, el subtotal corregido, que estaba
// revisado—, que es exactamente el defecto que la herencia de renglones tuvo
// que arreglar cuando releer los borraba.
//
// ── Y NO SE VUELVE A LLAMAR A LA IA ───────────────────────────────────────
//
// La verificación se rehace con `pasarPorLaPuerta` sobre la lectura unida, que
// se arma con lo que ya está guardado. Es la MISMA puerta que usó cada hoja: un
// segundo criterio para "cierra" es lo que este módulo no puede tener.
//
// Recibe `tx` por parámetro, como `vincularConUnaFila` en listas: así corre
// dentro de la transacción de quien llama y no abre la suya.

import { pasarPorLaPuerta } from "@/lib/compras-proveedor/comprobante/lector/puerta";
import {
  lecturaDesdeLoGuardado,
  conLosRenglonesCorregidos,
  papelGuardadoSinImpuestos,
  ESTADOS_QUE_SE_RECALCULAN,
  veredictoDeLoGuardado,
} from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import {
  costoQueFaltaDelImporte,
  repartirLoDelPieQueFalta,
  costosDesdeLosImportesImpresos,
  hayMasHojasProbables,
} from "@/lib/compras-proveedor/comprobante/lector/lecturaInterpretada";
import { proponerRecetaConLoDelPie } from "@/lib/compras-proveedor/comprobante/percepcionEnLaReceta";
import {
  lecturaUnida,
  fusionesPendientes,
  hojasQueCierranJuntas,
} from "@/lib/compras-proveedor/comprobante/agruparHojas";
import { papelConDivision, RENGLON_VIGENTE, TEXTO_PAPEL_DIVIDIDO } from "@/lib/compras-proveedor/recepcion/renglonDividido";

/** Estados de pedido donde NO se toca nada: ya se aplicaron costos y stock. */
const PEDIDOS_INTOCABLES = new Set(["RECIBIDO", "ANULADO"]);

/**
 * CÓMO SE LE PREGUNTA A UNA FILA SI ES UNA HOJA INTERMEDIA.
 *
 * Dos traducciones, y las dos tienen su motivo:
 *
 * · `leido` exige además que NO esté MAL_LEIDO. Una lectura fallada no sabe si
 *   el papel traía total: pegarla a la siguiente sería decidir sobre un dato
 *   que no se tiene. Queda como un agujero, la agrupación se corta ahí, y en
 *   cuanto alguien la relee y sale bien, la corrida se completa sola.
 *
 * · `tieneTotal` mira el total guardado. El booleano del lector
 *   —`hayTotalImpreso`— no tiene columna propia, y acá alcanza: un papel que
 *   dice tener total y no lo trajo termina en MAL_LEIDO, que ya quedó afuera
 *   por la regla de arriba.
 */
export function hojaDesdeLaFila(c) {
  return {
    id: c.id,
    leido: c.leidoEn != null && c.estado !== "MAL_LEIDO",
    tieneTotal: c.totalLeido != null,
    anulado: c.estado === "ANULADO",
    // Sin total y con «Hoja 1» —o «1 de 2»— al pie: el papel dice que sigue, y
    // la hoja leída que viene después se le junta (`encadenadas`, Mauro #759).
    // Es la misma pregunta que decide el aviso de "puede haber más hojas".
    anunciaMas: c.totalLeido == null && hayMasHojasProbables(c.hojaImpresa),
  };
}

/**
 * AGRUPAR LAS HOJAS DE UN PEDIDO —O DE UN PROVEEDOR SIN PEDIDO— Y FUSIONARLAS.
 *
 * Se mira el CONJUNTO y no solo la foto recién leída: si las hojas se leyeron
 * en desorden, cada lectura vuelve a preguntar por todas y la agrupación se
 * completa sola en cuanto no queda ningún agujero en el medio.
 *
 * @returns `{ fusiones: [...], facturas: n }` o `{ fusiones: [], porque }`
 */
export async function agruparLasHojasDelPapel(db, { grupoId, localId, pedidoId = null, proveedorId } = {}) {
  // Un pedido ya recibido no se toca: recibir movió stock y escribió costos, y
  // reacomodar sus comprobantes cambiaría los papeles de abajo de números que
  // ya se aplicaron.
  if (pedidoId) {
    const pedido = await db.pedidoProveedor.findFirst({
      where: { id: pedidoId, grupoId },
      select: { estado: true },
    });
    if (pedido && PEDIDOS_INTOCABLES.has(pedido.estado)) {
      return { fusiones: [], porque: "El pedido ya está cerrado." };
    }
  }

  // Sin pedido, solo las hojas de la misma ubicación: las de otra son otra compra.
  const deEstaCompra = pedidoId ? { grupoId, pedidoId } : { grupoId, proveedorId, pedidoId: null, localOperativoId: localId };
  // Antes de agrupar: una hoja sin sus costos no se puede sumar con ninguna.
  await completarLosCostosDelImporte(db, deEstaCompra);

  const hermanos = await db.comprobanteProveedor.findMany({
    where: deEstaCompra,
    // El orden de subida es el orden de las hojas. Es lo único que se le pide a
    // quien saca las fotos, y es por `createdAt` y no por `id` porque el id es
    // un detalle de la base; con empate, el id desempata.
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, estado: true, leidoEn: true, totalLeido: true, hojaImpresa: true },
  });

  const fusiones = [];
  for (const f of fusionesPendientes(hermanos.map(hojaDesdeLaFila))) {
    const r = await db.$transaction((tx) => fusionarHojas(tx, f.hojaIds));
    fusiones.push(r);
  }

  // ── Y LOS QUE CIERRAN JUNTOS AUNQUE ESTÉN SALTEADOS ───────────────────
  //
  // Mauro #298: la hoja con el total, leída sola, no cierra y queda MAL_LEIDO,
  // que corta la corrida de arriba. Se prueba sumarla con los papeles sin
  // total del mismo pedido (`hojasQueCierranJuntas`). Solo con pedido: sin él,
  // los papeles sueltos de un proveedor son de compras distintas.
  if (pedidoId) {
    for (;;) {
      const r = await unirLosQueCierranJuntos(db, { grupoId, pedidoId });
      if (!r) break;
      fusiones.push(r);
    }
  }
  return { fusiones, facturas: hermanos.length - fusiones.reduce((s, f) => s + (f.absorbidos?.length || 0), 0) };
}

/**
 * LOS PAPELES SIN IMPUESTOS YA LEÍDOS, CON EL COSTO QUE LES FALTABA.
 *
 * Mauro #298 (2026-10-26): las dos hojas se leyeron con el lector que no
 * completaba el costo de un papel sin impuestos, y quedaron con los 19 costos
 * vacíos. Lo mismo vale para una factura B o C sin impuestos impresos. Se completan con la MISMA regla que hoy aplica la lectura
 * (`costoQueFaltaDelImporte`), sin llamar a la IA, y el papel se vuelve a pasar
 * por la misma puerta: la hoja de Philips deja de estar "mal leída" y pasa a
 * "sin total", que es lo que la unión de hojas sabe sumar.
 *
 * Se escribe el costo que faltaba y el veredicto, nada más, igual que la
 * corrección de un renglón: el modelo, el consumo y el pie leído son de la
 * lectura que ya pasó. Idempotente: un renglón con costo no se toca, así que la
 * segunda vez no hay nada que escribir. Un papel confirmado tampoco.
 *
 * @param where  los papeles de esta compra: los del pedido, o los sueltos del proveedor
 * @returns los ids de los papeles que se completaron
 */
export async function completarLosCostosDelImporte(db, where) {
  const papeles = await db.comprobanteProveedor.findMany({
    where: { ...where, estado: { in: ESTADOS_QUE_SE_RECALCULAN }, leidoEn: { not: null }, confirmadoEn: null },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      ...QUE_TRAER_DE_CADA_HOJA,
      grupoId: true,
      proveedorId: true,
      explicacionLeida: true,
      // Sin el original de un renglón dividido: cuentan sus partes.
      lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" } },
    },
  });
  const completados = [];
  for (const p of papeles) {
    const r = costosQueFaltanDelPapel(p);
    // ── SIN NADA QUE COMPLETAR, EL VEREDICTO SE RECALCULA IGUAL ──────────
    //
    // Factura P 0100-00189744 (2026-11-25): quedó guardada "no cierra" y sus
    // renglones, con las reglas de hoy —el cambio de mercadería afuera, el
    // importe que manda, las tolerancias—, cierran. Como no le faltaba ningún
    // costo, esto la salteaba y el "no cierra" viejo seguía mandando en la
    // ganancia, la propuesta de costos y el cierre. Ahora el veredicto guardado
    // se pisa con el de hoy (`veredictoDeLoGuardado`). Solo si sigue siendo el
    // que se leyó: una relectura en el medio gana.
    if (!r) {
      const puerta = veredictoDeLoGuardado(p);
      if (puerta && puerta.estado !== p.estado) {
        const { count } = await db.comprobanteProveedor.updateMany({
          where: { id: p.id, estado: p.estado, leidoEn: p.leidoEn },
          data: { estado: puerta.estado, diferenciaCentavos: puerta.diferenciaCentavos ?? null },
        });
        if (count === 1) completados.push(p.id);
      }
      continue;
    }
    const { faltan, repartidos = [], puerta } = r;
    // Con el reparto, un costo que faltaba se escribe ya con su parte del pie.
    const final = new Map(repartidos.map((x) => [Number(x.orden), x.costoFinal]));
    const faltaban = new Set(faltan.map((x) => Number(x.orden)));
    try {
      await escribirLoCompletado(db, { p, faltan, repartidos, final, faltaban, puerta });
    } catch (e) {
      // Un reparto que se cruzó con otra escritura se saltea: el papel queda
      // como estaba y se vuelve a intentar la próxima vez que se abra.
      if (String(e?.message ?? "").startsWith("REPARTO_CAMBIO_EN_EL_MEDIO")) continue;
      throw e;
    }
    completados.push(p.id);
    // La receta que no nombra lo que el sistema repartió queda propuesta
    // (`percepcionEnLaReceta.js`). Best-effort: los costos ya están.
    if (r.repartidoDelPie) {
      try {
        await proponerRecetaConLoDelPie(db, {
          papel: p,
          tipo: p.recetaUsada?.tipoComprobante ?? null,
          conceptos: r.repartidoDelPie.conceptos,
          lectura: lecturaDesdeLoGuardado(p),
        });
      } catch (e) {
        console.error("No se pudo dejar la receta propuesta con lo del pie:", e?.message);
      }
    }
  }
  return completados;
}

/** La escritura de `completarLosCostosDelImporte`, en una transacción. */
async function escribirLoCompletado(db, { p, faltan, repartidos, final, faltaban, puerta }) {
  await db.$transaction(async (tx) => {
    for (const x of faltan) {
      await tx.comprobanteLinea.updateMany({
        where: { comprobanteId: p.id, orden: x.orden, costoFinalRenglon: null, corregidoAManoEn: null },
        data: { costoFinalRenglon: final.get(Number(x.orden)) ?? x.costoFinal },
      });
    }
    // Los que ya tenían costo: solo si sigue siendo el que se leyó, para no
    // pisar lo que alguien haya escrito entre la lectura de arriba y ésta.
    for (const x of repartidos.filter((x) => !faltaban.has(Number(x.orden)))) {
      const { count } = await tx.comprobanteLinea.updateMany({
        where: { comprobanteId: p.id, orden: x.orden, costoFinalRenglon: x.antes, corregidoAManoEn: null },
        data: { costoFinalRenglon: x.costoFinal },
      });
      // Si un renglón cambió en el medio, el reparto entero queda sin
      // efecto: medio repartido no cierra y el veredicto de abajo mentiría.
      if (count !== 1) throw new Error(`REPARTO_CAMBIO_EN_EL_MEDIO:${p.id}:${x.orden}`);
    }
    await tx.comprobanteProveedor.update({
      where: { id: p.id },
      data: { estado: puerta.estado, diferenciaCentavos: puerta.diferenciaCentavos ?? null },
    });
  });
}

/**
 * Qué costos le faltan a un papel guardado y cómo queda con ellos. Puro: lo que
 * `completarLosCostosDelImporte` escribe sale de acá.
 *
 * @param p  fila de `ComprobanteProveedor` con `recetaUsada` y sus `lineas`
 * @returns `{ faltan: [{ orden, costoFinal }], puerta }`, o null si no le falta ninguno
 */
export function costosQueFaltanDelPapel(p) {
  const leida = lecturaDesdeLoGuardado(p);
  // Si el papel trae impuestos impresos, no su letra (`papelGuardadoSinImpuestos`).
  const sinImpuestos = papelGuardadoSinImpuestos(p);
  // Lo que corrigió una persona en la hoja de Corregir no se completa solo: lo
  // que tocó manda, aunque haya dejado el costo vacío (2026-10-26).
  const tocadas = new Set((p?.lineas ?? []).filter((l) => l?.corregidoAManoEn != null).map((l) => Number(l.orden)));
  const faltan = leida.lineas
    .filter((l) => !tocadas.has(Number(l.orden)))
    .map((l) => ({ orden: l.orden, costoFinal: costoQueFaltaDelImporte(l, sinImpuestos) }))
    .filter((x) => x.costoFinal !== null);
  const conLosQueFaltaban = conLosRenglonesCorregidos(leida, Object.fromEntries(faltan.map((x) => [x.orden, x])));

  // ── Y LO QUE EL PIE COBRA Y EL LECTOR NO REPARTIÓ (OLIMAR 2026-11-02) ──
  //
  // La misma regla que la lectura nueva (`repartirLoDelPieQueFalta`, que
  // `normalizarLectura` aplica), sobre lo guardado y sin llamar a la IA: el
  // remito que no cerraba por su percepción pasa a cerrar al abrir el pedido,
  // sin volver a subirlo. Si a un producto tocado a mano le tocaría una parte,
  // no se reparte nada: lo que puso una persona manda, y repartir sin él
  // dejaría la cuenta corta. Idempotente: repartido, cierra, y la segunda vez
  // `repartirLoDelPieQueFalta` no encuentra nada que falte.
  const reparto = repartirLoDelPieQueFalta(conLosQueFaltaban);
  // ── Y EL COSTO QUE SALE DEL IMPORTE IMPRESO (Ayala Gauna 2026-11-05) ──
  //
  // La misma regla que la lectura nueva (`costosDesdeLosImportesImpresos`),
  // después del reparto, igual que allá. Va por el mismo camino que el
  // reparto: si toca un renglón corregido a mano no se aplica, y escribe solo
  // si el costo sigue siendo el leído. Idempotente: corregido, cierra.
  const conElReparto = reparto.repartidoCentavos ? { ...conLosQueFaltaban, lineas: reparto.lineas } : conLosQueFaltaban;
  const desdeElImporte = costosDesdeLosImportesImpresos(conElReparto);
  const lineasFinales = desdeElImporte.corregidos ? desdeElImporte.lineas : conElReparto.lineas;
  const antes = new Map(conLosQueFaltaban.lineas.map((l) => [Number(l.orden), l.costoFinal]));
  const repartidos =
    reparto.repartidoCentavos || desdeElImporte.corregidos
      ? lineasFinales
          .filter((l) => l.costoFinal !== antes.get(Number(l.orden)))
          .map((l) => ({ orden: l.orden, antes: antes.get(Number(l.orden)), costoFinal: l.costoFinal }))
      : [];
  const repartir = repartidos.length > 0 && !repartidos.some((x) => tocadas.has(Number(x.orden)));

  if (!faltan.length && !repartir) return null;
  const lectura = repartir ? { ...conLosQueFaltaban, lineas: lineasFinales } : conLosQueFaltaban;
  return {
    faltan,
    repartidos: repartir ? repartidos : [],
    repartidoDelPie:
      repartir && reparto.repartidoCentavos ? { centavos: reparto.repartidoCentavos, conceptos: reparto.conceptos } : null,
    puerta: pasarPorLaPuerta({ lectura, receta: p.recetaUsada ?? null }),
  };
}

/**
 * ¿ESTOS PAPELES, LEÍDOS COMO HOJAS DE UNO SOLO, CIERRAN? Sin llamar a la IA.
 *
 * La lectura unida se arma con lo guardado (`lecturaUnida` sobre
 * `lecturaDesdeLoGuardado`) y pasa por la MISMA puerta que cualquier lectura:
 * cierra si queda CARGADO, o sea con un total impreso que da al centavo.
 *
 * @param hojas filas de `ComprobanteProveedor` con sus `lineas`, en orden de subida
 */
export function cierranJuntas(hojas) {
  const lista = (Array.isArray(hojas) ? hojas : []).filter(Boolean);
  const conTotal = lista.find((h) => h.totalLeido != null);
  return (
    pasarPorLaPuerta({
      lectura: lecturaUnida(lista.map((h) => lecturaDesdeLoGuardado(h))),
      receta: conTotal?.recetaUsada,
    }).estado === "CARGADO"
  );
}

/**
 * UNA unión de papeles que cierran juntos, o null si no hay ninguna.
 *
 * Se arma la lectura unida con lo guardado —sin llamar a la IA— y se la pasa
 * por la MISMA puerta que juzga cualquier lectura. Si cierra, `fusionarHojas`
 * hace la unión de siempre, que vuelve a pasarla por la puerta.
 */
async function unirLosQueCierranJuntos(db, { grupoId, pedidoId }) {
  const papeles = await db.comprobanteProveedor.findMany({
    where: { grupoId, pedidoId, estado: { not: "ANULADO" }, leidoEn: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { ...QUE_TRAER_DE_CADA_HOJA, explicacionLeida: true, lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" } } },
  });
  const porId = new Map(papeles.map((p) => [p.id, p]));
  const orden = papeles.map((p) => p.id);
  const sinTotal = papeles.filter((p) => p.estado === "SIN_TOTAL" && p.totalLeido == null).map((p) => p.id);
  if (!sinTotal.length) return null;
  const cierran = (ids) => cierranJuntas(ids.map((id) => porId.get(id)));
  for (const p of papeles) {
    if (p.estado !== "MAL_LEIDO" || p.totalLeido == null) continue;
    const ids = hojasQueCierranJuntas({ conTotal: p.id, sinTotal, cierran, orden });
    if (ids) return db.$transaction((tx) => fusionarHojas(tx, ids));
  }
  return null;
}

/** Lo que hace falta traer de cada hoja para poder unirla. */
export const QUE_TRAER_DE_CADA_HOJA = Object.freeze({
  id: true,
  estado: true,
  tipo: true,
  puntoVenta: true,
  numero: true,
  fecha: true,
  cuitLeido: true,
  cae: true,
  netoLeido: true,
  ivaLeido: true,
  internoLeido: true,
  percepcionesLeido: true,
  conceptosDelPieLeidos: true,
  totalLeido: true,
  lineasEnElPapel: true,
  lineasTranscriptas: true,
  modeloLectura: true,
  recetaUsada: true,
  recetaVersion: true,
  leidoEn: true,
  intentosLectura: true,
  cerroEnIntento: true,
});

const aFecha = (v) => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * FUSIONAR UNA CORRIDA DE HOJAS EN LA PRIMERA.
 *
 * @param tx       el cliente de Prisma de la transacción de quien llama
 * @param hojaIds  los ids EN ORDEN DE PÁGINA. El primero es el que sobrevive.
 * @returns `{ ok, destinoId, estado, fotos, renglones }` o `{ ok: false, porque }`
 */
export async function fusionarHojas(tx, hojaIds) {
  const ids = (Array.isArray(hojaIds) ? hojaIds : []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (ids.length < 2) return { ok: false, porque: "Hacen falta al menos dos hojas." };

  const filas = await tx.comprobanteProveedor.findMany({
    where: { id: { in: ids } },
    select: {
      ...QUE_TRAER_DE_CADA_HOJA,
      lineas: { orderBy: { orden: "asc" } },
      archivos: { orderBy: { orden: "asc" }, select: { id: true, orden: true } },
    },
  });
  if (filas.length !== ids.length) return { ok: false, porque: "Falta alguna de las hojas." };
  // ── UNA HOJA CON UN RENGLÓN DIVIDIDO NO SE FUSIONA ────────────────────
  //
  // La unión arma la lectura con los renglones de cada hoja y los muda
  // renumerándolos: con una división adentro, la lectura contaría el original
  // y sus partes, y la mudanza dejaría las partes entre los renglones del
  // papel. Primero se deshace la división (`renglonDividido.js`).
  if (filas.some((f) => papelConDivision(f.lineas))) return { ok: false, porque: TEXTO_PAPEL_DIVIDIDO };

  // El orden de `findMany` no es el de `ids`, y acá el orden ES el dato: es el
  // orden de las páginas. Se reordena por la lista pedida, no por la base.
  const porId = new Map(filas.map((f) => [f.id, f]));
  const hojas = ids.map((id) => porId.get(id));
  const destino = hojas[0];
  const restantes = hojas.slice(1);

  // ── 1. La lectura unida, y su veredicto por la misma puerta ───────────
  const unida = lecturaUnida(hojas.map((h) => lecturaDesdeLoGuardado(h)));
  // La receta de la hoja que trae el total: es con la que se leyó el pie que se
  // va a verificar. Guardar una y verificar con otra explicaría mal el
  // resultado dentro de seis meses.
  const conTotal = [...hojas].reverse().find((h) => h.totalLeido != null) || hojas[hojas.length - 1];
  const puerta = pasarPorLaPuerta({
    lectura: unida,
    receta: conTotal.recetaUsada,
    recetaVersion: conTotal.recetaVersion ?? null,
  });

  // ── 2. Las fotos se mudan, después de las que el destino ya tiene ─────
  //
  // El orden nuevo es estrictamente mayor que el mayor del destino, así que no
  // puede chocar con el índice único `(comprobanteId, orden)`.
  let siguienteFoto = Math.max(0, ...destino.archivos.map((a) => a.orden)) + 1;
  for (const h of restantes) {
    for (const a of h.archivos) {
      await tx.comprobanteArchivo.update({
        where: { id: a.id },
        data: { comprobanteId: destino.id, orden: siguienteFoto++ },
      });
    }
  }

  // ── 3. Los renglones también se mudan, con lo que se decidió sobre ellos ──
  let siguienteRenglon = Math.max(0, ...destino.lineas.map((l) => l.orden)) + 1;
  for (const h of restantes) {
    for (const l of h.lineas) {
      await tx.comprobanteLinea.update({
        where: { id: l.id },
        data: { comprobanteId: destino.id, orden: siguienteRenglon++ },
      });
    }
  }

  // ── 4. Las hojas vacías se van ────────────────────────────────────────
  //
  // Ya no tienen ni fotos ni renglones: dejarlas sería mostrar comprobantes
  // fantasma en la lista y contarlos como facturas. El borrado es de filas
  // vacías, no de datos: todo lo que tenían está en el destino.
  //
  // ANTES de escribir el destino, y no después: el CAE es único por grupo, y
  // suele venir en la última hoja. Escribirlo en el destino con esa hoja
  // todavía viva chocaría contra el índice.
  await tx.comprobanteProveedor.deleteMany({ where: { id: { in: restantes.map((h) => h.id) } } });

  // ── 5. El destino pasa a ser la factura entera ────────────────────────
  const transcriptas = hojas
    .map((h) => Number(h.lineasTranscriptas))
    .filter((n) => Number.isFinite(n));

  const actualizado = await tx.comprobanteProveedor.update({
    where: { id: destino.id },
    data: {
      ...puerta.aGuardar,
      fecha: aFecha(puerta.aGuardar?.fecha ?? destino.fecha),
      lineasTranscriptas: transcriptas.length ? transcriptas.reduce((a, b) => a + b, 0) : null,
      // Cuándo terminó de leerse la factura: cuando se leyó su última hoja.
      leidoEn: new Date(),
      // ── EL INTENTO EN QUE CERRÓ, QUE MIDE AL LECTOR ────────────────────
      //
      // Solo se escribe si no estaba escrito, igual que al releer: una factura
      // que cerró recién al juntarse cerró en el intento de su hoja, no en uno
      // nuevo. Sin esta guarda, el número de "cerró a la primera" contaría la
      // fusión como un intento más y bajaría solo.
      ...(puerta.cierra && destino.cerroEnIntento == null
        ? { cerroEnIntento: Math.max(1, destino.intentosLectura || 1) }
        : {}),
    },
    select: { id: true, estado: true, diferenciaCentavos: true },
  });

  return {
    ok: true,
    destinoId: destino.id,
    estado: actualizado.estado,
    fotos: siguienteFoto - 1,
    renglones: siguienteRenglon - 1,
    absorbidos: restantes.map((h) => h.id),
  };
}
