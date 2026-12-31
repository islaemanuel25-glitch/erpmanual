// ACEPTAR (O DEJAR) EL PRECIO DE UN RENGLÓN DEL PAPEL: LAS PIEZAS (2026-12-10).
//
// Lo que decide `POST /api/compras-proveedor/comprobantes/aceptar-precio`,
// partido en tres: CARGAR lo que hace falta, PLANEAR con los controles de la
// hoja (sin tocar la base) y ESCRIBIR. La ruta de la pantalla las usa para un
// renglón, en el mismo orden de siempre; `aceptarPreciosEnLote` las usa para
// muchos renglones adentro de UNA transacción, que es la del cierre
// (`recibir/[id]` con `decisionesDePrecio`, que manda confirmar_recepcion del
// MCP).
//
// ── POR QUÉ ────────────────────────────────────────────────────────────────
//
// confirmar_recepcion llamaba a la ruta una vez por renglón: 300 renglones con
// el costo elegido tardaban 143 s, porque cada llamada volvía a cargar el
// universo del proveedor (`cargarContexto`) y la conciliación entera del pedido
// (`cargarConciliacion`) para decidir UN renglón. Y como cada llamada era su
// propia transacción, un corte a mitad dejaba la hoja medio marcada. Es el
// patrón de corregir_codigo_proveedor (7482b36c): trabajo repetido por renglón.
//
// Los controles NO se copian: `planDeAceptacion` es el cuerpo de la ruta, y la
// ruta lo llama. Regla 1 de CLAUDE.md.
//
// ── EL LOTE SE VALIDA CONTRA LO QUE SE MOSTRÓ ──────────────────────────────
//
// Renglón por renglón, cada aceptación se validaba contra la conciliación que
// dejaba la anterior; en lote, todas contra la misma, que es la que vio quien
// eligió (la previsualización). Con renglones de productos distintos da lo
// mismo —lo prueba `scripts/pruebas-db/confirmarRecepcionEnLote.mjs` contra un
// gemelo hecho por la pantalla—, y dos elecciones sobre el mismo producto del
// pedido se rechazan en vez de adivinar en qué orden irían.

import { cargarConciliacion, DETALLE_SELECT, lineasSospechadasDeCorrimiento } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { hermanosDeLosRenglones, hermanosDelRenglon } from "@/lib/compras-proveedor/comprobante/hermanosDelRenglon";
import { productosDeLasFilas } from "@/lib/compras-proveedor/comprobante/productoDeLaFila";
import { aplanarDetalles, analizarLineas, cargarContexto } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { guardarDecisionDePrecio } from "@/lib/compras-proveedor/comprobante/guardarDecisionDePrecio";
import { conElVeredictoDeHoy } from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import { QUE_TRAER_DE_CADA_HOJA } from "@/lib/compras-proveedor/comprobante/fusionarHojas";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { puedeAceptarse } from "@/lib/compras-proveedor/comprobante/aceptarPrecio";
import { costoQueProponeElPrecio } from "@/lib/compras-proveedor/costoConRegalo";
import { DECISION_DE_PRECIO, esDecisionConocida, mismoPrecio } from "@/lib/compras-proveedor/decisionDePrecio";
import {
  AVISO_NO_ESTA_EN_EL_PEDIDO,
  AVISO_PAPEL_CORRIDO,
  elCatalogoSeMovio,
  escalaSinDeducir,
  motivoSinComparacion,
  saltoDePrecioAceptable,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { VARIACION_POR_DEFECTO } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { costoParaUnidad } from "@/lib/compras-proveedor/importacion/merge";
import { costoDelCatalogoEnLaUnidadDelDeposito, costoDelDepositoEnLaUnidadDelCatalogo } from "@/lib/conversiones/stock";
import { resolverLineaDelPapel, resolverLineasDelPapel } from "@/lib/compras-proveedor/comprobante/resolverLineaDelPapel";
import { formatearMoneda } from "@/lib/moneda";
import { MAX_DECISIONES_EN_EL_CIERRE } from "@/lib/compras-proveedor/recepcion/cierreConPrecios";

// El tope de la transacción del cierre con las elecciones adentro, y por qué.
export { OPCIONES_TX_CIERRE_CON_PRECIOS, MAX_DECISIONES_EN_EL_CIERRE } from "@/lib/compras-proveedor/recepcion/cierreConPrecios";

/** Lo que contesta un papel que no cuelga de ningún pedido. */
const AVISO_PAPEL_SIN_PEDIDO =
  "Este papel no está en ningún pedido, así que no hay costo tuyo contra el cual compararlo.";

// ── LO QUE SE LEE DEL RENGLÓN ────────────────────────────────────────────────

/** Los campos del renglón mismo. El papel al que pertenece va aparte (`SELECT_DEL_PAPEL`). */
export const SELECT_DEL_RENGLON = Object.freeze({
  id: true, cantidad: true, netoUnitario: true, internoUnitario: true,
  // ── EL ORDEN, LA ALÍCUOTA Y EL DESCUENTO DEL RENGLÓN ──────────────
  //
  // `orden` es la llave con la que se busca lo que le toca del pie de su
  // factura; `ivaPct`, la alícuota que el papel imprime en ESTE renglón
  // —la harina va al 10,5—; `bonificacionPct`, si vino regalado. Sin
  // ellos esta ruta escribía un costo distinto del que muestra la hoja.
  orden: true, ivaPct: true, bonificacionPct: true,
  // El costo que interpretó el modelo: es el que se acepta.
  costoFinalRenglon: true, enQueViene: true, tipoRenglon: true, descuentoAplicaA: true,
  // EL TEXTO DEL PAPEL Y EL CÓDIGO DEL PROVEEDOR son lo que la cascada de
  // vínculo machea. Sin ellos, una línea que la pantalla resuelve por
  // alias acá quedaría sin producto, que es exactamente el defecto que
  // esta tanda arregla.
  textoCrudo: true, codigoProveedor: true,
  // `subtotalImpreso` es lo que permite comprobar que la cuenta de ESTA
  // línea cierra. Con un papel sin total impreso es lo único que queda
  // para verificar el precio, así que sin él la guarda no puede decidir.
  subtotalImpreso: true,
  // ── LOS KILOS DEL PAPEL, QUE FALTABAN Y NADIE ECHABA DE MENOS ────
  //
  // En un producto que el depósito cuenta por peso, `netoQueFacturaElProveedor`
  // divide por los kilos y, si no los tiene, contesta `faltanKilos` — que
  // acá se convierte en un 409 con el cartel "Pesá la mercadería y cargá
  // los kilos al recibir". Sin este campo en el select llegaba
  // `undefined`, así que el cartel salía en TODOS los fiambres, incluso
  // en los que el papel trae el peso impreso: el salamín picado del 242
  // tiene 2,100 kg guardados desde la lectura.
  //
  // El nombre del campo es el del esquema. La conciliación ya lo pedía
  // así; era esta ruta la que se había quedado corta.
  pesoKg: true,
  // El escalar, no una relación: `productoLocal` no existe en el esquema y
  // pedirla acá rompía la ruta contra Postgres. El producto se trae aparte.
  productoLocalId: true, pedidoDetalleId: true, unidadElegida: true,
});

/** El papel del renglón, con lo que el reparto de cargos y el proveedor necesitan. */
export const SELECT_DEL_PAPEL = Object.freeze({
  // `pedidoId` para poder resolver a qué línea del pedido pertenece
  // esta línea, con el mismo criterio que usa la pantalla.
  id: true, pedidoId: true, estado: true, confirmadoEn: true,
  // ── TODAS SUS LÍNEAS, AUNQUE SE ANALICE UNA ────────────────
  //
  // El costo que esta ruta ESCRIBE lleva adentro su parte de los
  // cargos del proveedor, que se reparten en proporción al costo
  // final de cada renglón sobre el de la factura (`cargos.js`): con
  // una sola línea, el flete entero le caería a ella. Se piden los
  // campos que el reparto necesita y nada más.
  lineas: {
    // El original de un renglón dividido no reparte: reparten sus partes.
    where: RENGLON_VIGENTE,
    orderBy: { orden: "asc" },
    select: {
      orden: true, cantidad: true, textoCrudo: true, codigoProveedor: true,
      costoFinalRenglon: true, tipoRenglon: true,
      // El descuento se reparte por importe entre los que nombra; a
      // una parte, por el renglón del papel de donde salió.
      subtotalImpreso: true, descuentoAplicaA: true, renglonOriginal: true,
    },
  },
  proveedor: { select: { id: true, umbralRevisarPct: true, umbralSospechaBajaPct: true } },
});

/** El select de la ruta: el renglón con su papel adentro. */
export const SELECT_RENGLON_CON_PAPEL = Object.freeze({ ...SELECT_DEL_RENGLON, comprobante: { select: SELECT_DEL_PAPEL } });

// ── LO QUE SE CARGA ─────────────────────────────────────────────────────────

/**
 * "No cierra" es el veredicto de hoy, no el guardado (2026-11-25): el papel
 * guardado juzgado con la misma puerta que la lectura (`veredictoDeLoGuardado`).
 */
export async function papelDeHoyDe(db, { grupoId, comprobanteId }) {
  const papelDeHoy = conElVeredictoDeHoy(
    await db.comprobanteProveedor.findFirst({
      where: { id: comprobanteId, grupoId },
      select: { ...QUE_TRAER_DE_CADA_HOJA, explicacionLeida: true, lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" } } },
    })
  );
  return papelDeHoy;
}

/**
 * ── UN PAPEL QUE NO CIERRA NO PROPONE NINGÚN COSTO ──────────────────
 *
 * Se recibe igual —regla de Emanuel, Secco #256— pero sus precios salen de
 * una lectura que no se pudo verificar: ninguno se acepta. Corregido a mano
 * hasta que cierre, vuelve a proponer costos como siempre.
 *
 * @returns el rechazo, o null
 */
export function rechazoDelPapelQueNoCierra(papelDeHoy, linea) {
  if ((papelDeHoy?.estado ?? linea.comprobante.estado) === "MAL_LEIDO") {
    const noCierra = "Este papel no cierra: no se acepta ningún precio de él. Podés recibir igual y los costos quedan como estaban.";
    return { status: 409, error: noCierra, queHacer: noCierra };
  }
  return null;
}

/**
 * Lo que no depende del renglón: las líneas del pedido con el MISMO select de
 * la pantalla (importado y no copiado, 2026-11-06) y el universo del
 * proveedor. Se carga una vez por pedido.
 */
export async function cargarElPedidoYElProveedor(db, { grupoId, localId, pedidoId, proveedorId }) {
  const detallesDelPedido = aplanarDetalles(await db.pedidoProveedorDetalle.findMany({ where: { pedidoId }, select: DETALLE_SELECT }));
  const contexto = await cargarContexto(db, { grupoId, localId, proveedorId });
  return { detallesDelPedido, contexto };
}

/**
 * ── LA RESOLUCIÓN ES LA DE LA PANTALLA, NO UNA PARECIDA ──────────────
 *
 * Acá había una versión corta: el producto salía de `productoLocalId` y la
 * línea del pedido de `resolverLineaDelPedido`. La pantalla usa otra cosa
 * —la cascada de vínculo entera, que además resuelve por ALIAS del
 * proveedor— y por eso las dos podían contestar distinto sobre la misma
 * línea. Ahora las dos salen de `analizarLineas`, la misma función, con los
 * mismos datos, para la línea sola. Se analiza UNA línea pero los cargos se
 * reparten entre TODAS: es proporcional al costo de cada renglón sobre el de
 * la factura.
 */
export function analizarElRenglon({ linea, contexto, detallesDelPedido, porProductoLocal }) {
  const [analizada] = analizarLineas({
    comprobante: { ...linea.comprobante, lineas: [linea] },
    contexto,
    detallesPlanos: detallesDelPedido,
    porProductoLocal,
    todasLasLineas: linea.comprobante.lineas,
  });
  return analizada ?? null;
}

// ── EL PLAN: LOS CONTROLES DE LA HOJA, SIN TOCAR LA BASE ────────────────────

/**
 * Decide si el renglón se puede aceptar (o dejar) y qué se escribiría.
 *
 * @param linea           el renglón con su papel
 * @param decisionPedida  ACEPTA_FACTURA o DEJA_EL_MIO
 * @param analizada       `analizarElRenglon`
 * @param contexto        el universo del proveedor
 * @param conciliacion    la conciliación del pedido, cargada DESPUÉS de guardar
 *                        la unidad elegida
 * @param papelDeHoy      `papelDeHoyDe`
 *
 * @returns `{ rechazo }` —status, error, queHacer y a veces decision— o `{ plan }`
 */
export function planDeAceptacion({ linea, decisionPedida, analizada, contexto, conciliacion, papelDeHoy }) {
  const rechazo = (texto, extra = {}) => ({ rechazo: { status: 409, error: texto, queHacer: texto, ...extra } });

  // El producto es el que resolvió esa cascada, tomado del MISMO catálogo que
  // usó la pantalla para comparar.
  const base = analizada?.productoBaseId ? contexto.datosPorBase.get(analizada.productoBaseId) ?? null : null;
  const delPedido = { detalle: analizada?.pedidoDetalle ?? null };

  // ── LA LECTURA DEL RENGLÓN ES LA DE LA HOJA, NO UNA SEGUNDA ─────────
  //
  // Una recepción lee cada renglón UNA sola vez (Emanuel, 2026-11-07). El
  // análisis es el de la MISMA conciliación que dibuja la pantalla, cargada
  // después de guardar la unidad elegida, con la variación del proveedor
  // adentro.
  const analizadaDeLaHoja = (conciliacion?.analizados ?? []).flatMap((c) => c.lineas ?? []).find((l) => l.id === linea.id);
  // ── EL PRECIO Y EN QUÉ VIENE, DEL MISMO RENGLÓN (2026-11-09) ─────────
  //
  // `precio` es el resumen que viaja a la pantalla: no trae `unidad` —que el
  // renglón lleva aparte— y hasta hoy tampoco `clasificacion`. Se arma con las
  // dos partes del mismo renglón.
  const renglonDeLaHoja = analizadaDeLaHoja ?? analizada ?? null;
  const analisis = renglonDeLaHoja?.precio ? { ...renglonDeLaHoja.precio, unidad: renglonDeLaHoja.unidad ?? null } : null;
  const variacionDelProveedor = conciliacion?.variacionNormalPct ?? VARIACION_POR_DEFECTO;

  // ── UN RENGLÓN BONIFICADO NO TIENE PRECIO QUE ACEPTAR ────────────────
  //
  // Descuento del 100 %: entra al stock y el producto conserva su costo. Un
  // cero escrito acá le rompería el margen.
  if (analisis?.bonificado) return rechazo("Este producto vino bonificado: entra al stock y el producto conserva su costo.");

  // ── SIN LOS KILOS NO HAY PRECIO QUE ACEPTAR, Y SE DICE CUÁL FALTA ────
  if (analisis?.faltanKilos) {
    return {
      rechazo: {
        status: 409,
        error: "Este producto se maneja por kilo y el papel no trae los kilos.",
        queHacer: "Pesá la mercadería y cargá los kilos al recibir. Con los kilos, el precio sale solo.",
      },
    };
  }

  // ── SIN LÍNEA DEL PEDIDO NO HAY PRECIO PROPIO QUE ACEPTAR NI QUE DEJAR ──
  //
  // Va antes del freno de escala, que "dejo mi precio" se saltea: por ahí se
  // llegaba a leer el costo de una línea que no existe. Un renglón sin producto
  // reconocido sigue de largo y se rechaza más abajo, con su propio motivo.
  if (base && !delPedido.detalle) return rechazo(AVISO_NO_ESTA_EN_EL_PEDIDO);

  // ── LA GUARDA MIRA LOS DOS NÚMEROS DE LA COMPARACIÓN, Y NADA MÁS ─────
  //
  // Si la hoja pudo comparar, la decisión se puede guardar. Si no pudo, no
  // hay opciones que ofrecer y se dice CUÁL de los dos falta — la misma
  // función que usa la hoja para decidir si muestra las opciones o el aviso.
  const comparacion = {
    costoFactura: analisis?.precioAEscribir ?? null,
    costoConRegalo: analisis?.costoConRegalo ?? null,
    costoCatalogo: delPedido.detalle?.precioCosto ?? null,
    pedidoDetalleId: delPedido.detalle?.id ?? null,
    // En qué viene lo facturado: sin escala sabida no hay costo que aceptar,
    // igual que en la tarjeta (`escalaSinDeducir`, Pablo #337).
    unidad: analisis?.unidad ?? null,
  };
  const sinComparacion = motivoSinComparacion(comparacion);
  // "Dejo mi precio" no escribe ningún costo, así que un freno de escala o de
  // precio no lo bloquea: es justamente lo que el freno deja hacer (Emanuel,
  // 2026-10-26, Pablo #337).
  const dejaElMioBajoFreno = decisionPedida === DECISION_DE_PRECIO.DEJA_EL_MIO && escalaSinDeducir(comparacion);

  // ── LA MISMA CONCILIACIÓN QUE DIBUJA LA PANTALLA ─────────────────────
  //
  // Sirve para dos preguntas: si este renglón puede estar corrido, más abajo,
  // y si lo que frena es un salto de PRECIO, acá. Esa segunda no se puede
  // contestar con `comparacion`, que no trae ni la cantidad ni el importe del
  // papel. "Dejo el mío" no escribe nada y no se le hacen esas dos preguntas.
  const filaDeLaHoja =
    decisionPedida !== DECISION_DE_PRECIO.DEJA_EL_MIO
      ? (conciliacion?.grupos ?? []).flatMap((g) => g.filas ?? []).find((f) => f.lineaId === linea.id)
      : undefined;
  const sospechadas = conciliacion ? lineasSospechadasDeCorrimiento(conciliacion) : new Set();

  // ── UN SALTO DE PRECIO GRANDE SE ACEPTA (Emanuel, 2026-10-29) ─────────
  //
  // PICNIC 38g: $375,35 contra $246,00, y era un aumento real. Pasa si es lo
  // ÚNICO que frena, preguntado como lo pregunta la hoja; una escala sin
  // saber, un papel corrido o uno que no cierra siguen rechazados.
  const filaComoLaVeLaHoja =
    filaDeLaHoja != null
      ? { ...filaDeLaHoja, corridaSospechada: sospechadas.has(linea.id), variacionNormalPct: conciliacion.variacionNormalPct }
      : null;
  const aceptaUnSalto = filaComoLaVeLaHoja != null && saltoDePrecioAceptable(filaComoLaVeLaHoja);
  // ── CON LA FILA DE LA HOJA, SE PREGUNTA SOBRE ELLA (2026-11-06) ───────
  const motivoQueFrena = filaComoLaVeLaHoja != null ? motivoSinComparacion(filaComoLaVeLaHoja) : sinComparacion;
  if (motivoQueFrena && !dejaElMioBajoFreno && !aceptaUnSalto) {
    return rechazo(motivoQueFrena);
  }

  // ── EL CATÁLOGO QUE SE MIRÓ AL DECIDIR ──────────────────────────────
  //
  // Es `precio_costo` de `base`: el producto que resolvió la cascada, leído
  // del catálogo en ESTE pedido al servidor —no del cliente—. Se guarda crudo,
  // en la escala de la columna del catálogo. Sin ese número no hay contra qué
  // fechar la decisión, y no se inventa.
  const costoMaestroObservado = base?.precio_costo != null && Number.isFinite(Number(base.precio_costo)) ? Number(base.precio_costo) : null;
  if (costoMaestroObservado == null) return rechazo("El producto no tiene costo en el catálogo, así que no hay contra qué decidir.");

  const comun = { linea, base, detalle: delPedido.detalle, costoMaestroObservado, analisis };

  // ── DEJAR EL PROPIO NO ESCRIBE NINGÚN COSTO ─────────────────────────
  //
  // Solo registra que sobre estos dos precios ya se contestó, y por eso no
  // pasa por `puedeAceptarse`: acá no entra ningún precio de la factura.
  if (decisionPedida === DECISION_DE_PRECIO.DEJA_EL_MIO) return { plan: { ...comun, decision: DECISION_DE_PRECIO.DEJA_EL_MIO } };

  // ── UN PRODUCTO DE UN BLOQUE QUE PUEDE ESTAR CORRIDO NO ACEPTA COSTO ──
  //
  // Sus números pueden ser los de la fila vecina (`filasCorridas.js`, Mauro
  // #298). Si la tarjeta dice que no se propone, acá no se acepta.
  if (conciliacion && sospechadas.has(linea.id)) return rechazo(AVISO_PAPEL_CORRIDO);

  const puede = puedeAceptarse({
    linea,
    // El producto que resolvió la cascada, no la columna.
    productoBaseId: analizada?.productoBaseId ?? null,
    lineaDePedidoId: delPedido.detalle?.id ?? null,
    // Con el veredicto de hoy, no el guardado.
    comprobante: { ...linea.comprobante, estado: papelDeHoy?.estado ?? linea.comprobante.estado },
    unidad: analisis.unidad,
  });
  if (!puede.ok) return rechazo(puede.motivo, { decision: analisis?.decision ?? null });

  // Con regalo del mismo producto, el dividido: es el que mostró la hoja.
  const precioAEscribir = costoQueProponeElPrecio(analisis);
  const clasificacion = analisis.clasificacion;
  // Sin la comparación no se escribe nada, y se dice con los dos números en
  // vez de caerse con "falla del sistema".
  if (!clasificacion) {
    return rechazo(
      `No se pudo comparar el precio de la factura (${formatearMoneda(precioAEscribir)}) contra tu costo ` +
        `(${formatearMoneda(delPedido.detalle?.precioCosto)}). No se escribió nada: volvé a abrir el producto.`
    );
  }

  // ── LA PREGUNTA TAMBIÉN EXISTE CUANDO SE MOVIÓ EL CATÁLOGO ──────────
  //
  // El papel puede coincidir con la línea y la hoja igual preguntar, porque el
  // costo maestro se movió después del pedido. Es la misma regla que usa la
  // conciliación —`elCatalogoSeMovio`, con la variación vigente del
  // proveedor—, así que se guarda la decisión exactamente cuando la hoja la pidió.
  const catalogoMovido = elCatalogoSeMovio(
    {
      costoFactura: precioAEscribir,
      costoCatalogo: delPedido.detalle?.precioCosto ?? null,
      costoMaestroHoy: costoDelCatalogoEnLaUnidadDelDeposito({ base, costo: base?.precio_costo }),
      factorPack: delPedido.detalle?.factorPack ?? null,
      // Con esto, volver a aceptar después de que se movió el catálogo se guarda.
      costoAceptado: renglonDeLaHoja?.costoFinalUnitario ?? null,
      decisionPrecio: renglonDeLaHoja?.decisionPrecio ?? null,
      costoMaestroCatalogo: costoMaestroObservado,
    },
    { variacionPct: variacionDelProveedor }
  );
  return { plan: { ...comun, decision: DECISION_DE_PRECIO.ACEPTA_FACTURA, precioAEscribir, clasificacion, catalogoMovido } };
}

// ── LA ESCRITURA ────────────────────────────────────────────────────────────

/**
 * Escribe lo que el plan decidió. Para aceptar, `db` tiene que ser una
 * transacción: el precio, la línea del pedido y la decisión entran juntos.
 *
 * @param hermanos  los renglones del mismo producto en la entrega (`hermanosDelRenglon`)
 * @returns `{ anterior, nuevo }` al aceptar; nada al dejar el propio
 */
export async function escribirAceptacion(db, plan, { grupoId, hermanos, usuarioId = null, detalleLeido = null }) {
  const { linea, base, costoMaestroObservado } = plan;
  if (plan.decision === DECISION_DE_PRECIO.DEJA_EL_MIO) {
    await guardarDecisionDePrecio(db, {
      grupoId,
      proveedorId: linea.comprobante.proveedor.id,
      productoBaseId: base.id,
      decision: DECISION_DE_PRECIO.DEJA_EL_MIO,
      precioFacturado: costoQueProponeElPrecio(plan.analisis),
      precioPropio: Number(plan.detalle.precioCosto),
      costoMaestroObservado,
      comprobanteLineaId: linea.id,
      usuarioId,
    });
    return null;
  }

  const { precioAEscribir, clasificacion, catalogoMovido } = plan;
  // El lote la trae leída de una vez con `detallesParaEscribir`, el mismo
  // select, antes de la primera escritura: ninguna otra elección del lote
  // escribe esta línea.
  const detalle = detalleLeido ?? await db.pedidoProveedorDetalle.findUnique({
    where: { id: plan.detalle.id },
    select: SELECT_DETALLE_A_ESCRIBIR,
  });
  if (!detalle) throw new Error("El producto ya no está en el pedido.");
  // ── EN LA UNIDAD DE LA LÍNEA DEL PEDIDO (2026-11-07) ────────────────
  //
  // `precioAEscribir` es el costo del BULTO de la ficha. Una línea pedida por
  // UNIDAD guarda el de la unidad: el Colon tinto dulce, pedido por unidad a
  // $ 6.666,67, habría quedado a $ 44.543,90 cada botella. La misma
  // conversión que la siembra (`costoParaUnidad`); una línea por BULTO queda igual.
  //
  // ── Y EN LA UNIDAD DEL CATÁLOGO, QUE ES LA DE LA LÍNEA (2026-11-07) ──
  //
  // `precioAEscribir` está en la unidad en que el depósito cuenta: la pieza
  // de un fiambre por pieza. La línea del pedido guarda el kilo, como el
  // catálogo. La Mortadela Paladini del pedido 530 quedó con la pieza,
  // $41.330,09, escrita como kilo.
  const enElCatalogo = costoDelDepositoEnLaUnidadDelCatalogo({ base, costo: precioAEscribir }) ?? precioAEscribir;
  const precioEnLaLinea = costoParaUnidad({ costoMaestro: enElCatalogo, unidad: detalle.unidad, producto: base }) ?? enElCatalogo;

  // EL PRECIO ANTERIOR SE GUARDA ANTES DE PISARLO, en su columna propia. Sin
  // esto no se puede ver a qué se pidió y a qué terminó facturando. En todos
  // los renglones del producto de la entrega: el precio aceptado es el
  // promediado, y el cierre lo busca en cualquiera de ellos.
  //
  // UNA SOLA VEZ (2026-12-31): al aceptar de nuevo —cambió lo contado y el
  // costo con regalo es otro— se conserva el del pedido. Pisado con el que se
  // había aceptado, el estimado al pedir cambiaba (`estimadoAlPedir`).
  await db.comprobanteLinea.updateMany({
    where: { id: { in: hermanos }, precioPedidoPrevio: null },
    data: { precioPedidoPrevio: detalle.precioCosto },
  });
  await db.comprobanteLinea.updateMany({
    where: { id: { in: hermanos } },
    data: {
      costoFinalUnitario: precioAEscribir,
      claseDiferencia: clasificacion.clase,
      diferenciaPct: clasificacion.diferenciaPct,
    },
  });

  await db.pedidoProveedorDetalle.update({ where: { id: detalle.id }, data: { precioCosto: precioEnLaLinea } });

  // LA DECISIÓN, CON LOS DOS PRECIOS QUE SE COMPARARON. El propio es el de
  // ANTES de esta escritura: es contra ése que se decidió. Va adentro de la
  // transacción: una decisión guardada sobre un costo que no llegó a
  // escribirse haría que la próxima factura no pregunte por algo que no pasó.
  // Y no se guarda nada si los dos números ya eran el mismo —ahí no hubo
  // pregunta— salvo que la pregunta haya sido por el catálogo movido, o que la
  // ficha esté en otro número: el cierre escribe lo aceptado solo con esta
  // decisión (aceptar, dejar y volver a aceptar una suba chica, 2026-12-31).
  const yaEsElDeLaFicha = mismoPrecio(base.precio_costo, enElCatalogo);
  if (!mismoPrecio(detalle.precioCosto, precioEnLaLinea) || catalogoMovido || !yaEsElDeLaFicha) {
    await guardarDecisionDePrecio(db, {
      grupoId,
      proveedorId: linea.comprobante.proveedor.id,
      productoBaseId: base.id,
      decision: DECISION_DE_PRECIO.ACEPTA_FACTURA,
      precioFacturado: precioAEscribir,
      // En la MISMA unidad que el facturado, que es la de la hoja: la línea
      // guarda el kilo de un fiambre por pieza y la decisión compara piezas.
      precioPropio: costoDelCatalogoEnLaUnidadDelDeposito({ base, costo: detalle.precioCosto }) ?? Number(detalle.precioCosto),
      costoMaestroObservado,
      comprobanteLineaId: linea.id,
      usuarioId,
    });
  }
  return { anterior: detalle.precioCosto, nuevo: precioEnLaLinea };
}

const SELECT_DETALLE_A_ESCRIBIR = Object.freeze({ id: true, precioCosto: true, unidad: true });

/**
 * Las líneas del pedido que va a escribir el lote, leídas de una vez. Solo las
 * que escribe UNA elección: si dos planes cayeran en la misma línea, la segunda
 * tiene que ver lo que dejó la primera, y ésa se sigue leyendo en su turno.
 */
async function detallesParaEscribir(db, planes) {
  const cuantas = new Map();
  for (const p of planes) if (p.decision !== DECISION_DE_PRECIO.DEJA_EL_MIO) cuantas.set(p.detalle.id, (cuantas.get(p.detalle.id) ?? 0) + 1);
  const unicas = [...cuantas].filter(([, k]) => k === 1).map(([id]) => id);
  if (!unicas.length) return new Map();
  const filas = await db.pedidoProveedorDetalle.findMany({ where: { id: { in: unicas } }, select: SELECT_DETALLE_A_ESCRIBIR });
  return new Map(filas.map((f) => [f.id, f]));
}

/**
 * La elección de unidad se guarda, no se usa y se tira: es una decisión de una
 * persona sobre ESTE renglón y sobre los del mismo producto de los otros
 * papeles de la entrega (`hermanosDelRenglon`, vinos 2026-11-11).
 */
export async function guardarLaUnidadElegida(db, { linea, unidad, hermanos }) {
  if (unidad && linea.unidadElegida !== unidad) {
    await db.comprobanteLinea.updateMany({ where: { id: { in: hermanos } }, data: { unidadElegida: String(unidad) } });
  }
}

/**
 * ── DECIDIR EL PRECIO DE UN RENGLÓN, COMO LO HACE LA PANTALLA ─────────────
 *
 * Es el cuerpo que tenía `comprobantes/aceptar-precio`, tal cual, mudado acá
 * (2026-12-15) para que "✓ Coincide" —`marcar-revisada` con `decision`— decida
 * el precio y marque el renglón en UN SOLO pedido, con la MISMA función y no
 * con una copia. Antes eran tres pedidos seguidos desde el teléfono: aceptar,
 * marcar y volver a traer la conciliación entera.
 *
 * Devuelve `{ status, cuerpo, linea, hermanos }`: la ruta contesta `cuerpo`
 * con `status`; quien marca después usa `linea` y `hermanos`.
 */
export async function aceptarPrecioDelRenglon(prisma, { grupoId, localId, usuarioId = null, body }) {
  const lineaId = Number(body?.lineaId);
  if (!Number.isFinite(lineaId)) return { status: 400, cuerpo: { ok: false, error: "Falta el producto." } };

  // Sin `decision` es aceptar, que es lo que la ruta hacía siempre.
  const decisionPedida = body?.decision ?? DECISION_DE_PRECIO.ACEPTA_FACTURA;
  if (!esDecisionConocida(decisionPedida)) {
    return { status: 400, cuerpo: { ok: false, error: "Esa no es una decisión de precio conocida." } };
  }

  // ── EL RENGLÓN, AUNQUE EL PAPEL SE HAYA VUELTO A LEER ─────────────────
  //
  // Una relectura borra los renglones del comprobante y los vuelve a crear con
  // ids nuevos, así que un teléfono con la pantalla abierta desde antes manda
  // un id muerto. Qué campos se leen, y por qué cada uno, está en
  // `SELECT_RENGLON_CON_PAPEL`.
  const { linea, motivo: motivoDeLaLinea } = await resolverLineaDelPapel(prisma, {
    grupoId,
    localId,
    lineaId,
    pedidoId: body?.pedidoId,
    textoCrudo: body?.textoCrudo,
    select: SELECT_RENGLON_CON_PAPEL,
  });
  if (!linea) return { status: 409, cuerpo: { ok: false, error: motivoDeLaLinea, queHacer: motivoDeLaLinea } };

  // Sin pedido no hay costo propio: ni se acepta ni se deja, y no se toca nada.
  if (!linea.comprobante.pedidoId) {
    return { status: 409, cuerpo: { ok: false, error: AVISO_PAPEL_SIN_PEDIDO, queHacer: AVISO_PAPEL_SIN_PEDIDO } };
  }

  // Un papel que no cierra no propone ningún costo, con el veredicto de hoy y
  // no el guardado (2026-11-25).
  const papelDeHoy = await papelDeHoyDe(prisma, { grupoId, comprobanteId: linea.comprobante.id });
  const noCierra = rechazoDelPapelQueNoCierra(papelDeHoy, linea);
  if (noCierra) return { status: noCierra.status, cuerpo: { ok: false, error: noCierra.error, queHacer: noCierra.queHacer } };

  // La resolución es la de la pantalla, no una parecida: la línea sola, con
  // `analizarLineas`, la misma función y los mismos datos.
  const { detallesDelPedido, contexto } = await cargarElPedidoYElProveedor(prisma, {
    grupoId,
    localId,
    pedidoId: linea.comprobante.pedidoId,
    proveedorId: linea.comprobante.proveedor.id,
  });
  const porProductoLocal = await productosDeLasFilas(prisma, [linea]);
  const analizada = analizarElRenglon({ linea, contexto, detallesDelPedido, porProductoLocal });

  // El precio se recalcula acá y no se acepta lo que llegó en el pedido: el
  // número que se escribe no puede venir del cliente. Lo único que agrega es la
  // unidad que una persona haya elegido mirando la factura.
  const hermanos = await hermanosDelRenglon(prisma, linea);
  await guardarLaUnidadElegida(prisma, { linea, unidad: body?.unidad, hermanos });

  // La MISMA conciliación que dibuja la pantalla, cargada después de guardar la
  // unidad elegida. Es el control de la escritura de un costo, y por eso sigue
  // acá aunque el toque ya no la vuelva a pedir entera.
  //
  // Con lo que la hoja tiene contado, que todavía no se guardó: el costo con
  // regalo depende de eso, y el que se escribe es el que la hoja mostró.
  const entran = body?.entra && linea.pedidoDetalleId != null ? { [linea.pedidoDetalleId]: body.entra } : null;
  const conciliacion = await cargarConciliacion(prisma, { grupoId, localId, pedidoId: linea.comprobante.pedidoId, entran });

  const { rechazo, plan } = planDeAceptacion({ linea, decisionPedida, analizada, contexto, conciliacion, papelDeHoy });
  if (rechazo) {
    const { status, ...resto } = rechazo;
    return { status, cuerpo: { ok: false, ...resto } };
  }

  // Dejar el propio no escribe ningún costo.
  if (plan.decision === DECISION_DE_PRECIO.DEJA_EL_MIO) {
    await escribirAceptacion(prisma, plan, { grupoId, hermanos, usuarioId });
    return {
      status: 200,
      linea,
      hermanos,
      cuerpo: {
        ok: true,
        lineaId: linea.id,
        decision: DECISION_DE_PRECIO.DEJA_EL_MIO,
        producto: plan.base?.nombre ?? null,
        queHacer:
          "Queda tu costo. No se vuelve a preguntar mientras la factura traiga el mismo precio " +
          "contra el mismo costo tuyo.",
      },
    };
  }

  // El precio, la línea del pedido y la decisión entran juntos.
  const resultado = await prisma.$transaction((tx) => escribirAceptacion(tx, plan, { grupoId, hermanos, usuarioId }));
  return {
    status: 200,
    linea,
    hermanos,
    cuerpo: {
      ok: true,
      lineaId: linea.id,
      producto: plan.base?.nombre ?? null,
      precioAnterior: resultado.anterior,
      precioNuevo: resultado.nuevo,
      queHacer:
        "Precio aceptado y escrito en el pedido. El costo del producto se actualiza " +
        "cuando recibas la mercadería, con la regla de siempre.",
    },
  };
}

/**
 * El costo de una línea del pedido como lo manda la pantalla al cerrar: con
 * dos decimales, y vacío si no hay. Es lo que el cierre del MCP le pasa a
 * `recibir` después de guardar las elecciones.
 */
export function costoComoLoMandaLaPantalla(precioCosto) {
  const c = precioCosto != null ? Number(precioCosto) : 0;
  return c > 0 ? c.toFixed(2) : "";
}

// ── EN LOTE, ADENTRO DE LA TRANSACCIÓN DEL CIERRE ───────────────────────────

/** Un rechazo de una elección del lote: frena el cierre entero, sin escribir nada. */
export class EleccionRechazada extends Error {
  constructor(texto, { status = 409, indice = null } = {}) {
    super(texto);
    this.name = "EleccionRechazada";
    this.status = status;
    this.indice = indice;
  }
}

/**
 * Lee las elecciones que vienen en el cuerpo de `recibir`. Lo que no se
 * entiende se rechaza nombrando cuál, no se descarta callado.
 *
 * @returns `{ decisiones, error }`; sin el campo, `decisiones` es null
 */
export function leerDecisionesDePrecio(crudo) {
  if (crudo === undefined || crudo === null) return { decisiones: null, error: null };
  if (!Array.isArray(crudo)) return { decisiones: null, error: "Las elecciones de precio tienen que venir en una lista." };
  if (crudo.length > MAX_DECISIONES_EN_EL_CIERRE) {
    return { decisiones: null, error: `Son ${crudo.length} elecciones de precio y entran ${MAX_DECISIONES_EN_EL_CIERRE} por cierre.` };
  }
  const decisiones = [];
  for (const [i, d] of crudo.entries()) {
    const lineaId = Number(d?.lineaId);
    const decision = d?.decision ?? DECISION_DE_PRECIO.ACEPTA_FACTURA;
    if (!Number.isFinite(lineaId) || lineaId <= 0) return { decisiones: null, error: `A la elección ${i + 1} le falta el producto.` };
    if (!esDecisionConocida(decision)) return { decisiones: null, error: `La elección ${i + 1} no es una decisión de precio conocida.` };
    decisiones.push({ lineaId, decision, textoCrudo: d?.textoCrudo ?? null, unidad: d?.unidad ?? null });
  }
  return { decisiones, error: null };
}

/**
 * Guarda muchas elecciones de precio de UN pedido con los mismos controles que
 * la ruta de la pantalla, leyendo una sola vez lo que no depende del renglón.
 * Corre adentro de la transacción que le pasan: si una elección no se puede
 * guardar, tira `EleccionRechazada` y la transacción entera vuelve atrás.
 *
 * @param tx      la transacción del cierre
 * @param entran  lo que el cierre está por recibir (`loQueEntraEnElCierre`)
 * @returns cuántas se guardaron
 */
export async function aceptarPreciosEnLote(tx, { grupoId, localId, pedidoId, proveedorId, decisiones, entran = null, usuarioId = null, nombre = (i) => `la elección ${i + 1}` }) {
  if (!decisiones?.length) return 0;

  // 1. Los renglones, con la MISMA resolución de la ruta (`resolverLineaDelPapel`),
  //    sin el papel adentro: el papel se lee una vez por comprobante, no una
  //    por renglón.
  //    Todos en una consulta (`resolverLineasDelPapel`, 2026-12-11): uno por
  //    uno eran 300 idas a la base adentro de la transacción.
  const lineas = [];
  const resueltas = await resolverLineasDelPapel(tx, { grupoId, localId, pedidoId, pedidos: decisiones, select: { ...SELECT_DEL_RENGLON, comprobanteId: true } });
  for (const [i, { linea, motivo }] of resueltas.entries()) {
    if (!linea) throw new EleccionRechazada(`${nombre(i)}: ${motivo}`, { indice: i });
    lineas.push(linea);
  }
  const comprobanteIds = [...new Set(lineas.map((l) => l.comprobanteId))];
  const papeles = new Map(
    (await tx.comprobanteProveedor.findMany({ where: { id: { in: comprobanteIds } }, select: SELECT_DEL_PAPEL })).map((p) => [p.id, p])
  );
  const papelesDeHoy = new Map();
  for (const id of comprobanteIds) papelesDeHoy.set(id, await papelDeHoyDe(tx, { grupoId, comprobanteId: id }));
  for (const l of lineas) l.comprobante = papeles.get(l.comprobanteId);

  // Dos elecciones sobre la misma línea del pedido no tienen un orden que se
  // pueda adivinar: renglón por renglón, la segunda se validaba contra lo que
  // dejaba la primera.
  const porDetalle = new Map();
  for (const [i, l] of lineas.entries()) {
    if (l.pedidoDetalleId == null) continue;
    if (porDetalle.has(l.pedidoDetalleId)) {
      throw new EleccionRechazada(`${nombre(porDetalle.get(l.pedidoDetalleId))} y ${nombre(i)} son del mismo producto del pedido: elegí el precio en uno solo.`, { status: 400, indice: i });
    }
    porDetalle.set(l.pedidoDetalleId, i);
  }

  // 2. En el orden de la ruta: el papel que no cierra frena antes de cargar nada.
  for (const [i, l] of lineas.entries()) {
    const r = rechazoDelPapelQueNoCierra(papelesDeHoy.get(l.comprobante.id), l);
    if (r) throw new EleccionRechazada(`${nombre(i)}: ${r.error}`, { status: r.status, indice: i });
  }

  // 3. Lo que no depende del renglón, una vez.
  const { detallesDelPedido, contexto } = await cargarElPedidoYElProveedor(tx, { grupoId, localId, pedidoId, proveedorId });
  const porProductoLocal = await productosDeLasFilas(tx, lineas);
  const analizadas = lineas.map((linea) => analizarElRenglon({ linea, contexto, detallesDelPedido, porProductoLocal }));

  // 4. La unidad elegida de cada renglón, ANTES de la conciliación: la ruta la
  //    guarda primero y la conciliación ya la ve.
  //    Los hermanos de todos, en una consulta (`hermanosDeLosRenglones`).
  const hermanosDe = await hermanosDeLosRenglones(tx, lineas);
  for (const [i, linea] of lineas.entries()) {
    await guardarLaUnidadElegida(tx, { linea, unidad: decisiones[i].unidad, hermanos: hermanosDe[i] });
  }
  const conciliacion = pedidoId ? await cargarConciliacion(tx, { grupoId, localId, pedidoId, entran }) : null;

  // 5. Todos los planes antes de escribir el primero: si uno no pasa, no se
  //    escribe ninguno.
  const planes = lineas.map((linea, i) => {
    const r = planDeAceptacion({ linea, decisionPedida: decisiones[i].decision, analizada: analizadas[i], contexto, conciliacion, papelDeHoy: papelesDeHoy.get(linea.comprobante.id) });
    if (r.rechazo) throw new EleccionRechazada(`${nombre(i)}: ${r.rechazo.error}`, { status: r.rechazo.status, indice: i });
    return r.plan;
  });

  // 6. La escritura, en la transacción del cierre.
  const detalles = await detallesParaEscribir(tx, planes);
  for (const [i, plan] of planes.entries()) {
    await escribirAceptacion(tx, plan, { grupoId, hermanos: hermanosDe[i], usuarioId, detalleLeido: detalles.get(plan.detalle?.id) ?? null });
  }
  return planes.length;
}
