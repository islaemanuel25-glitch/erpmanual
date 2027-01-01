// lib/compras-proveedor/comprobante/filasDeConciliacion.js
//
// UNA SOLA LISTA, agrupada por comprobante.
//
// ── POR QUÉ SE REHIZO ──────────────────────────────────────────────────────
//
// La pantalla tenía DOS listas separadas: arriba las líneas de la factura
// buscando su producto, abajo el detalle del pedido con sus 34 líneas. Para
// saber si lo que vino era lo que se había pedido, había que ir de una a la otra
// y cruzarlas de memoria.
//
// Ahora cada fila es la línea de la factura CON lo que le corresponde del pedido
// al lado: lo pedido contra lo recibido, el costo del catálogo contra el de la
// factura, el subtotal y el aviso. Y las líneas del pedido que ningún
// comprobante trajo van aparte, al final.
//
// ── LA CANTIDAD PEDIDA SE REPITE, Y ES A PROPÓSITO ─────────────────────────
//
// Un pedido se cubre con VARIAS facturas, así que la misma línea del pedido
// puede venir partida en dos comprobantes. En cada fila se muestra la cantidad
// pedida completa —las dos dicen "pediste 10"— y aparte el acumulado entre
// todos los comprobantes: "entre los dos vinieron 8".
//
// Mostrarla solo en la primera obligaría a recordar, mirando la segunda, cuánto
// se había pedido. Y el acumulado existe para no tener que sumar de memoria, que
// es exactamente lo que esta pantalla vino a sacar.
//
// ── LO QUE FALTA NO ES UN ERROR MIENTRAS FALTEN COMPROBANTES ───────────────
//
// El grupo final se muestra SOLO si tiene algo, con el conteo en el título. Y no
// se pinta como problema mientras haya comprobantes sin subir o sin leer: la
// línea puede estar en una factura que todavía no llegó. Eso ya estaba decidido
// y el texto sale de `textoDeCobertura`, que es donde vive esa regla.

import { numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { precioEnLaLinea } from "@/lib/compras-proveedor/precioDeCompra";
import { costoDelCatalogoEnLaUnidadDelDeposito } from "@/lib/conversiones/stock";

/** Suma segura: lo que no es número no suma, y no rompe el total. */
const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Arma los grupos que dibuja la pantalla.
 *
 * @param comprobantes  [{ id, estado, tipo, puntoVenta, numero, fecha, lineas: [...] }]
 *                      cada línea ya viene con su `pedidoDetalle`, su análisis de
 *                      precio y su vínculo — este módulo NO decide nada de eso,
 *                      solo ordena y aparea.
 * @param detalles      las líneas del pedido: [{ id, productoBaseId, nombre,
 *                      cantidad, precioCosto, cantidadRecibida, unidad }]
 */
/**
 * LO QUE FACTURARON TODAS LAS FACTURAS DEL PEDIDO, JUNTAS.
 *
 * ── POR QUÉ ES UNA FUNCIÓN Y NO UNA SUMA ESCRITA EN LA PANTALLA ───────────
 *
 * Porque tiene dos decisiones adentro y las dos se pueden equivocar en
 * silencio. Escrita como un `reduce` en un JSX, ninguna se puede ejercer.
 *
 * 1. SE SUMAN SOLO LAS QUE TRAEN TOTAL IMPRESO. Un remito no trae, y sumarle un
 *    cero lo haría desaparecer de la cuenta como si hubiera facturado nada.
 *    Que la suma quede corta es correcto: es lo que hay impreso. Mezclar un
 *    total leído con una suma calculada en el mismo número sería inventar.
 *
 * 2. SI NINGUNA TRAE TOTAL, ES NULL Y NO CERO. Null significa "el papel no lo
 *    dice", y las dos pantallas lo leen así para caer a la suma de lo
 *    comparable. Cero sería una afirmación falsa sobre plata — es exactamente
 *    el defecto que mostró "Te facturó Mauro $0,00" en el pedido 232.
 *
 * @param grupos los que devuelve `filasDeConciliacion`
 */
export function totalImpresoDeLasFacturas(grupos) {
  const totales = (Array.isArray(grupos) ? grupos : [])
    .map((g) => g?.comprobante?.totalDelPapel)
    .filter((v) => v != null && Number.isFinite(Number(v)))
    .map(Number);
  if (!totales.length) return null;
  return totales.reduce((a, b) => a + b, 0);
}

export function filasDeConciliacion({ comprobantes = [], detalles = [], nacidoDeFactura = false } = {}) {
  const porDetalle = new Map(); // id del detalle → cuánto trajeron TODOS los comprobantes

  const listaComprobantes = Array.isArray(comprobantes) ? comprobantes : [];
  const listaDetalles = Array.isArray(detalles) ? detalles : [];

  // Primera pasada: el acumulado por línea del pedido. Va ANTES de armar las
  // filas porque cada fila necesita el total de todas, no solo el de la suya.
  for (const c of listaComprobantes) {
    for (const l of c?.lineas ?? []) {
      const id = l?.pedidoDetalleId ?? l?.pedidoDetalle?.id ?? null;
      // Lo que una persona dijo que no vino no trae nada: si el pedido lo
      // tenía, pasa a "No están en ninguna boleta".
      if (id == null || l?.noVino === true) continue;
      porDetalle.set(id, num(porDetalle.get(id)) + num(l.cantidad));
    }
  }

  const grupos = listaComprobantes.map((c) => ({
    tipo: "COMPROBANTE",
    comprobante: {
      id: c.id,
      estado: c.estado,
      identidad: identidadDe(c),
      // La letra impresa —A, B…—, o null en un remito. Con ella la recepción
      // sabe qué tipo de papel llegó y qué receta propuesta le corresponde
      // (`propuestasParaLaRecepcion`).
      letra: c.tipo ?? null,
      fecha: c.fecha ?? null,
      lineasVinculadas: (c.lineas ?? []).filter((l) => l.productoLocalId != null).length,
      // Sin total impreso: cuántos renglones dijo ver el lector y en qué hoja
      // dice estar el papel (`textoDelPapelSinTotal`, Mauro #590).
      lineasEnElPapel: c.lineasEnElPapel == null ? null : num(c.lineasEnElPapel),
      hojaImpresa: c.hojaImpresa ?? null,
      // ── EL TOTAL IMPRESO DEL PAPEL ───────────────────────────────────
      //
      // La tarjeta de la recepción decía "Factura $294.249,80" sobre un papel
      // que dice $348.711,61, y ese número no estaba en ninguna parte del
      // papel: era la suma de los renglones COMPARABLES —7 de 9— valuados al
      // precio final. Un rótulo que dice "Factura" tiene que mostrar lo que
      // factura el papel.
      //
      // NULL Y CERO NO SON LO MISMO, y `num()` los confunde: devuelve 0 para
      // los dos. El pedido 232 —el remito de Mauro, estado SIN_TOTAL— mostró
      // "Te facturó Mauro $0,00" por eso, y ese cero es una afirmación falsa
      // sobre plata. Son 2 de los 5 comprobantes de producción los que no
      // traen total impreso: el caso es frecuente, no una excepción.
      //
      // Null significa "el papel no lo dice", y las dos pantallas lo leen así
      // para caer a la suma de lo comparable. Por eso la conversión se saltea
      // cuando la columna viene vacía, igual que hace `pruebaDeExplicacion`
      // con su `hayTotal`.
      totalDelPapel: c.totalLeido == null ? null : num(c.totalLeido),
    },
    filas: (c.lineas ?? []).map((l) => ({
      ...armarFila(l, porDetalle),
      // ── SI EL PEDIDO NACIÓ DE ESTA FACTURA ──────────────────────────────
      //
      // No hubo un pedido de una persona: lo esperado es lo que dice el papel.
      // Viaja en la fila porque `unidadesFisicasEsperadas` —la tarjeta y la
      // hoja— la necesita para no comparar contra la cantidad cruda con que se
      // sembró la línea del pedido.
      nacidoDeFactura: nacidoDeFactura === true,
      // ── Y SI EL PAPEL NO CIERRA ─────────────────────────────────────────
      //
      // Se recibe igual, sin tocar costos: la fila no ofrece aceptar el precio,
      // y la hoja deja poner a mano lo que dice el papel. Ver
      // `papelQueNoCierra` en `cierreDeRecepcion.js`.
      papelNoCierra: c.estado === "MAL_LEIDO",
      // ── "NO VINO": UNA PERSONA LO SACÓ DEL PAPEL ─────────────────────────
      //
      // La fila sigue en la lista —para poder deshacerlo antes de recibir—,
      // pero no entra stock ni costo (`recibidosDelCierre`) ni suma a la cuenta.
      noVino: l.noVino === true,
      // Lo que la hoja necesita para corregir a mano este producto del papel:
      // a qué comprobante y fila va, y lo que quedó leído. En CUALQUIER papel
      // no confirmado desde el 2026-10-26 (Emanuel): el lector puede fallar con
      // cualquiera, y la salida tiene que estar siempre. Se corrigen la cantidad
      // y el importe; el precio de la unidad sale de los dos.
      correccionDelPapel:
        c.confirmadoEn == null
          ? {
              comprobanteId: c.id,
              orden: l.orden ?? null,
              cantidad: l.cantidad == null ? null : num(l.cantidad),
              importe:
                (l.subtotalCorregido ?? l.subtotalImpreso) == null
                  ? null
                  : num(l.subtotalCorregido ?? l.subtotalImpreso),
              corregidoAMano: l.corregidoAManoEn != null,
            }
          : null,
    })),
  }));

  // Las del pedido que NADIE trajo. Se comparan por id del detalle, no por
  // producto: dos líneas del mismo producto en el pedido son dos líneas.
  const traidos = new Set(porDetalle.keys());
  const sinComprobante = listaDetalles
    .filter((d) => !traidos.has(d.id))
    .map((d) => ({
      pedidoDetalleId: d.id,
      producto: d.nombre ?? null,
      cantidadPedida: num(d.cantidad),
      unidad: d.unidad ?? null,
      // A qué precio se compra, que es con el que se paga lo que entra sin
      // papel, y el mismo número en la unidad que muestra la fila. En un pedido
      // recibido no hay `compra` y queda el de la línea.
      compra: d.compra ?? null,
      costoCatalogo: d.compra
        ? costoDelCatalogoEnLaUnidadDelDeposito({ base: d.compra.base, costo: precioEnLaLinea(d.compra) ?? undefined })
        : d.precioCosto ?? null,
      // La recepción se carga acá también: es lo que llegó sin papel, o lo que
      // no llegó y hay que dejar en cero.
      cantidadRecibida: d.cantidadRecibida ?? null,
      kgRecibidos: d.kgRecibidos ?? null,
      // De esto depende que aparezca la columna de kilos. El fiambre entra por
      // pieza en el depósito y se mide en kilos en el local.
      esFiambre: d.esFiambre === true,
      // Lo que solo se recibe en kilos (`seRecibeEnKilos`): "kg", con decimales.
      recibeEnKilos: d.recibeEnKilos === true,
      // Y lo que se compra por pieza y entra por kilo, con lo que pesa cada una
      // para lo que nadie pesó. No viajaba y la hoja decía "Entra al stock 0 kg"
      // y el total multiplicaba piezas por el precio del kilo (2026-12-31).
      porKilo: d.porKilo === true,
      pesoParaEstimar: d.pesoParaEstimar ?? null,
      // ── LO QUE LA HOJA DE CORREGIR NECESITA PARA CONTAR SIN PAPEL ─────
      //
      // `aplanarDetalles` ya los trae y este `.map` los tiraba. Sin ellos, un
      // pedido que llegó sin factura no puede contarse en bultos y sueltas ni
      // conservar el motivo que alguien ya anotó: `filaSinPapel` los lee de acá.
      productoBaseId: d.productoBaseId ?? null,
      factorPack: d.factorPack ?? null,
      unidadesSueltas: d.unidadesSueltas ?? null,
      unidadesFisicas: d.unidadesFisicas ?? null,
      motivoPrincipal: d.motivoPrincipal ?? null,
      motivoDetalle: d.motivoDetalle ?? null,
      // ── LLEGÓ SIN PAPEL, NO LLEGÓ, O NADIE CONTESTÓ ───────────────────
      //
      // Lo que se eligió en el grupo "No están en ninguna boleta" (Mauro,
      // 2026-10-26). Null cuenta como no llegó. Y el costo en la escala del
      // PEDIDO, que es con el que se suma al total a pagar: el de arriba está
      // en la del depósito, y en un fiambre son números distintos.
      llegoSinPapel: d.llegoSinPapel ?? null,
      precioCostoDelPedido: d.precioCostoDelPedido ?? null,
    }));

  return {
    grupos,
    sinComprobante,
    // El grupo final se dibuja SOLO si tiene algo.
    hayFaltantes: sinComprobante.length > 0,
    totales: {
      lineasDeComprobantes: grupos.reduce((a, g) => a + g.filas.length, 0),
      lineasDelPedido: listaDetalles.length,
      sinComprobante: sinComprobante.length,
    },
  };
}

function identidadDe(c) {
  if (!c?.numero) return "Sin número todavía";
  // Un remito o presupuesto trae su número sin punto de venta: va tal cual.
  return `${c.tipo ?? ""} ${c.puntoVenta ? `${c.puntoVenta}-` : ""}${c.numero}`.trim();
}

/**
 * Una fila: la línea de la factura con lo del pedido al lado.
 *
 * Lo que NO hace: decidir el vínculo, deducir la unidad o clasificar el precio.
 * Todo eso ya viene resuelto en la línea. Acá solo se aparea y se calcula el
 * acumulado, que es lo único que ninguna de las dos partes puede saber sola.
 */
function armarFila(l, porDetalle) {
  const det = l?.pedidoDetalle ?? null;
  const idDet = l?.pedidoDetalleId ?? det?.id ?? null;
  const recibidoEntreTodos = idDet != null ? num(porDetalle.get(idDet)) : null;
  const pedida = det ? num(det.cantidad) : null;

  return {
    lineaId: l.id,
    // Lo que dice el papel.
    textoCrudo: l.textoCrudo ?? null,
    codigoProveedor: l.codigoProveedor ?? null,
    cantidad: num(l.cantidad),
    // LOS KILOS DEL PAPEL, cuando los trae. Con kilos, "8" no son ocho unidades
    // sino ocho piezas de un peso que el papel dice, y el precio es por kilo.
    //
    // Y cuando el papel no trae columna de kilos pero la cantidad MISMA lo son
    // —el fiambre de peso variable de Das: "10,94 × 9.375,87"—, son esos: lo
    // decidió el producto en `kilosQueFacturaElRenglon`. Sale del análisis y no
    // de la base, así que una recepción ya leída se ve bien sin releer.
    peso: l.pesoKg ?? l.peso ?? l.precio?.kilos ?? null,
    cantidadEnKilos: l.precio?.cantidadEnKilos === true,
    // Cuánto pesa una pieza: el puente entre lo pedido en piezas y lo
    // facturado en kilos. Solo en esas líneas.
    pesoPorPiezaKg: l.precio?.pesoPorPiezaKg ?? null,
    bonificacion: l.bonificacionPct ?? l.bonificacion ?? null,
    costoFactura: l.precio?.precioAEscribir ?? l.precio?.precioFinal ?? null,
    // El costo dividido con lo que vino gratis del mismo producto, si vino: es
    // el que se compara, se propone y se escribe (`costoQueProponeElPapel`). El
    // de arriba sigue siendo el del papel. Y en el renglón de regalo, el costo
    // con que queda el producto por su pago.
    costoConRegalo: l.precio?.costoConRegalo ?? null,
    delPago: l.delPago ?? null,
    // ── LO QUE DICE EL PAPEL QUE CUESTA ESTA FILA ───────────────────────
    //
    // El total de la tarjeta, siempre (Emanuel, 2026-10-26, Pablo #337): el
    // costo final que el papel le da a la fila. No el subtotal impreso, que en
    // un papel con impuestos es el neto: sin costo final no hay importe que
    // mostrar ni contra qué cuadrar. Y la parte de los cargos del proveedor que
    // se le sumó al precio, para comprobar que la cuenta de la tarjeta da el papel.
    importeDelPapel: l.costoFinalRenglon ?? null,
    cargoDelRenglon: l.cargoDelRenglon ?? 0,
    // ── BONIFICADO: SIN COSTO DEL PAPEL, A PROPÓSITO ─────────────────────
    //
    // Descuento del 100 %. `costoFactura` queda en null —no en cero— y con eso
    // no hay comparación, ni decisión, ni costo que escribir: el producto
    // conserva el suyo. La tarjeta lo dice con esta marca.
    bonificado: l.precio?.bonificado === true,
    // Botella de cambio a precio simbólico, o un cargo del proveedor: suma al
    // papel y no es producto. Ver `envase.js` y `cargos.js`.
    envase: l.envase === true,
    // El cargo —flete, servicio logístico— además está repartido en el costo
    // de la mercadería: la pantalla lo dice.
    cargo: l.cargo === true,
    // Un cargo que entra aparte, por su importe, sin repartirse (2026-12-10, el
    // exhibidor de Pritty). Sin esta marca la pantalla lo listaba como envase.
    cargoAparte: l.cargoAparte === true,
    // Un descuento del papel: no es producto, y su importe ya bajó el costo de
    // los productos que nombra (`descuentosDelPapel`).
    descuento: l.descuento === true,
    // Un cambio de mercadería: neto cero, no suma y no pide nada
    // (`marcarRenglonesDeCambio`). La lista lo dice "Cambio · no suma".
    cambio: l.cambio === true,
    // Lo que el descuento le bajó a ESTE producto, en pesos (negativo), y de qué
    // renglón del papel salió: la hoja lo dice con el número.
    descuentoDelRenglon: l.descuentoDelRenglon ?? 0,
    descuentosQueLleva: l.descuentosQueLleva ?? [],
    // Leída antes de la lectura interpretada: hay que volver a leerla para que
    // proponga costo.
    lecturaAnterior: l.precio?.lecturaAnterior === true,
    // ── LO CORREGIDO MANDA SOBRE LO LEÍDO ────────────────────────────────
    //
    // Si alguien —o la cuenta del papel— corrigió un dígito mal leído, ese es
    // el importe del renglón: de él sale el costo del papel y con él suma la
    // tarjeta. Sin esto, el comprobante cerraba y la conciliación seguía
    // mostrando el número viejo, que es peor que no corregir: dos pantallas
    // diciendo cosas distintas del mismo renglón.
    subtotal: l.subtotalCorregido ?? l.subtotalImpreso ?? null,
    // ── EL UNITARIO IMPRESO DEL RENGLÓN ─────────────────────────────────
    //
    // Es el único precio del papel que no sale de dividir el importe por la
    // cantidad, y por eso puede decir cuál de las cantidades posibles cierra
    // con el importe (`laCantidadQueCierraConElPapel`): dividir y volver a
    // multiplicar cierra siempre con la cantidad del papel, sea la que sea.
    netoUnitario: l.netoUnitario == null ? null : num(l.netoUnitario),
    /** Lo que el lector creyó leer, cuando se corrigió. Para poder decirlo. */
    subtotalLeido: l.subtotalCorregido != null ? (l.subtotalImpreso ?? null) : null,
    // ── SI ESTE PRODUCTO SE MIDE EN KILOS, Y SI LOS KILOS ESTÁN ──────────
    //
    // Los dos salen del PRODUCTO del catálogo, no del papel: la unidad la
    // decide el producto. Viajan con la fila porque de ellos depende cómo se
    // valoriza el renglón —por kilo o por unidad— y si entra en la cuenta.
    //
    // `faltanKilos` es el ÚNICO motivo por el que un renglón queda afuera por
    // peso: producto que va por kilo y papel que no los trae. Los kilos se
    // pesan al recibir. Antes quedaban afuera TODOS los de fiambre, incluidos
    // los tres del papel de Paty que SÍ traen los kilos impresos.
    porKilo: l.precio?.porKilo ?? null,
    faltanKilos: l.precio?.faltanKilos === true,
    // Lo que el renglón dice que trae —el UxB del lector, "bulto de 40"—. Lo
    // lee el alta desde la recepción para saber cuántas trae la caja, con la
    // misma función que la ruta de vincular (`bultoDelAltaDesdeElPapel`).
    enQueViene: l.enQueViene ?? null,
    // Lo que propuso la IA, si cerró con los números al consultarse. La hoja la
    // vuelve a verificar con los de hoy antes de ofrecerla (`propuestaIa.js`).
    propuestaIa: l.propuestaIa ?? null,

    // El vínculo, tal como lo resolvió la cascada.
    productoLocalId: l.productoLocalId ?? null,
    productoBaseId: l.productoBaseId ?? det?.productoBaseId ?? null,
    // Lo que ya se decidió sobre el precio de este producto con este proveedor.
    // Si sigue valiendo lo dice `decisionVigente`, comparándola contra
    // `costoFactura` y `costoCatalogo`, que están las dos en esta misma fila.
    decisionPrecio: l.decisionPrecio ?? null,
    // Lo que se aceptó para este renglón en ESTA recepción. Sin aceptar, null:
    // `num` da cero, y un cero es un costo aceptado.
    costoAceptado: l.costoFinalUnitario == null ? null : num(l.costoFinalUnitario),
    // Y el costo maestro crudo de hoy de ese producto, contra el que se compara
    // el que se observó al decidir.
    costoMaestroCatalogo: l.costoMaestroCatalogo ?? null,
    // ── SI ALGUIEN YA CONTROLÓ ESTE RENGLÓN ───────────────────────────────
    //
    // Viaja con la fila porque es un hecho de la LÍNEA DEL PAPEL, no de la
    // línea del pedido: dos renglones pueden apuntar a la misma del pedido y
    // marcar uno no marca el otro.
    revisada: l.revisadoEnRecepcion === true,
    revisadaEn: l.revisadoEnRecepcionAt ?? null,
    // "Sin producto" solo si de verdad no hay ninguno: vinculado y fuera del
    // pedido, el nombre es el del producto vinculado (2026-11-15).
    producto: l.sugerido?.nombre ?? det?.nombre ?? l.nombreDelProducto ?? null,
    vinculadaSola: l.vinculadaSola === true,
    requiereDecision: l.requiereDecision === true,
    origen: l.origen ?? null,
    textoOrigen: l.textoOrigen ?? null,
    candidatos: l.candidatos ?? [],
    // ── DIVIDIR UN RENGLÓN (2026-12-04) ──────────────────────────────────
    //
    // Un surtido se divide, no se vincula; una parte dice de qué renglón del
    // papel salió (`dividirRenglon.js`). El original dividido no llega: la
    // pantalla lo dibuja con el `renglonOriginal` de sus partes.
    surtido: l.surtido === true,
    divididaDeId: l.divididaDeId ?? null,
    renglonOriginal: l.renglonOriginal ?? null,
    // El renglón de la lista guardada del proveedor que conoce este código sin
    // producto: la hoja de Corregir ofrece crearlo (`listaGuardada.js`).
    filaDeLaLista: l.filaDeLaLista ?? null,

    // Lo que le corresponde del pedido.
    pedidoDetalleId: idDet,
    cantidadPedida: pedida,
    // OJO CON EL NOMBRE: `unidadPedido` es la unidad de compra de la línea del
    // pedido —bulto, unidad, kilo—. Más abajo está `unidad`, que es OTRA cosa:
    // el veredicto de si la FACTURA cobra por unidad o por bulto. Se llamaban
    // igual y la segunda pisaba a la primera, así que la unidad del pedido
    // desaparecía sin que nada lo dijera.
    unidadPedido: det?.unidad ?? null,
    costoCatalogo: det?.precioCosto ?? null,
    // A qué precio se compra, para el papel que no trae total (`cuentaDelCierre`).
    compra: det?.compra ?? null,
    // Solo la fila sin papel dice cuánto entra: la del papel vale su importe.
    entra: null,
    // El costo maestro de HOY, en la misma unidad que `costoCatalogo`. Es con
    // lo que compara el cierre; la hoja lo necesita cuando el catálogo se movió
    // después del pedido. Ver `elCatalogoSeMovio`.
    costoMaestroHoy: det?.costoMaestroHoy ?? null,
    esFiambre: det?.esFiambre === true,
    recibeEnKilos: det?.recibeEnKilos === true,
    pesoParaEstimar: det?.pesoParaEstimar ?? null,
    cantidadRecibida: det?.cantidadRecibida ?? null,
    kgRecibidos: det?.kgRecibidos ?? null,
    // Para la hoja de corregir: el tamaño del bulto y lo que ya se anotó.
    factorPack: det?.factorPack ?? null,
    unidadesSueltas: det?.unidadesSueltas ?? null,
    // Lo que entró en unidades físicas: la hoja rearma lo contado con esto si
    // la escala en que se muestra cambió (`contadoEnLaEscala`, Pablo #337).
    unidadesFisicas: det?.unidadesFisicas ?? null,
    motivoPrincipal: det?.motivoPrincipal ?? null,
    motivoDetalle: det?.motivoDetalle ?? null,
    // El acumulado ENTRE TODOS los comprobantes, para no sumar de memoria.
    recibidoEntreTodos,
    // Se dice en criollo solo cuando hay algo que aclarar: si esta fila trae
    // todo lo pedido, repetirlo es ruido.
    textoAcumulado:
      pedida != null && recibidoEntreTodos != null && recibidoEntreTodos !== num(l.cantidad)
        ? `Pediste ${numeroEscrito(pedida)}, entre los comprobantes vinieron ${numeroEscrito(recibidoEntreTodos)}.`
        : null,

    // Lo que la fila tiene que preguntar o avisar, ya resuelto río arriba.
    unidad: l.unidad ?? null,
    precio: l.precio ?? null,
    problema: l.problema ?? null,
    textoMotivoPedido: l.textoMotivoPedido ?? null,
  };
}

/**
 * LA CLAVE DE UNA FILA EN LA PANTALLA.
 *
 * Un renglón del papel se identifica por su `lineaId`. Una fila sin papel no
 * tiene renglón, así que se identifica por la línea del pedido. Son espacios
 * distintos a propósito —`pedido-12` no puede chocar con el renglón 12— y la
 * marca de revisado, la clave de React y el eco de la pantalla usan ésta.
 */
export function claveDeFila(f) {
  if (f?.lineaId != null) return f.lineaId;
  return f?.pedidoDetalleId != null ? `pedido-${f.pedidoDetalleId}` : null;
}

/**
 * UNA LÍNEA DEL PEDIDO QUE LLEGÓ SIN PAPEL, CON LA FORMA DE UNA FILA.
 *
 * Cuando el pedido llega sin factura, la recepción es LA MISMA lista, la misma
 * tarjeta y las mismas hojas que con papel. Para eso cada línea del pedido tiene
 * que tener la forma exacta de la fila que arma `armarFila`: mismas claves, y
 * lo que viene del papel en null.
 *
 * Sale de un elemento de `sinComprobante` —lo que devuelve el endpoint de
 * conciliación, no una forma escrita de memoria— más lo que se contó en la
 * pantalla:
 *
 *   · `cantidad` es LO CONTADO, que arranca en lo pedido. Es el número que la
 *     tarjeta muestra y el que compara contra `cantidadPedida` para decir si
 *     falta o sobra. No hay "lo que dice el papel" porque no hay papel.
 *   · `costoFactura` va en null: sin papel no hay precio con qué comparar, así
 *     que ninguna pieza ofrece aceptar un aumento.
 *   · `porKilo` sigue al fiambre, que es el criterio con el que la recepción
 *     vieja mostraba el campo de kilos.
 *
 * @param d  un elemento de `sinComprobante`.
 * @param opciones.contada  lo contado en la pantalla; si falta, lo pedido.
 * @param opciones.kilos    los kilos cargados en la pantalla, si hay.
 * @param opciones.sueltas  las unidades sueltas que se llevan contadas, si hay.
 * @param opciones.fisicas  lo contado en unidades, si Corregir lo dijo.
 */
export function filaSinPapel(d, { contada = null, kilos = null, sueltas = null, fisicas = null } = {}) {
  const pedida = num(d?.cantidadPedida);
  const nadieConto = contada === null || contada === undefined || contada === "";
  const cuenta = nadieConto ? pedida : num(contada);
  const esFiambre = d?.esFiambre === true;
  const kgRecibidos = kilos === null || kilos === undefined || kilos === "" ? d?.kgRecibidos ?? null : num(kilos);
  return {
    lineaId: null,
    sinPapel: true,
    textoCrudo: null,
    codigoProveedor: null,
    cantidad: cuenta,
    peso: null,
    bonificacion: null,
    costoFactura: null,
    costoConRegalo: null,
    delPago: null,
    // Sin papel no hay importe del papel ni cargos: el total lo da lo contado.
    importeDelPapel: null,
    cargoDelRenglon: 0,
    // Sin papel no hay renglón regalado: el costo es el del pedido.
    bonificado: false,
    // Sin papel no hay renglones de envase ni de cargo: son líneas del pedido.
    envase: false,
    cargo: false,
    cargoAparte: false,
    // Ni descuentos del papel que le bajen el costo.
    descuento: false,
    // Ni cambios de mercadería: también son renglones del papel.
    cambio: false,
    descuentoDelRenglon: 0,
    descuentosQueLleva: [],
    lecturaAnterior: false,
    // Un pedido sin papel lo armó una persona: lo esperado es lo pedido.
    nacidoDeFactura: false,
    // Sin papel no hay cuenta que pueda no cerrar, ni producto leído que no viniera.
    papelNoCierra: false,
    noVino: false,
    correccionDelPapel: null,
    subtotal: null,
    netoUnitario: null,
    subtotalLeido: null,
    // Comprado por pieza sin ser por kilo, o de peso fijo, no hay nada que pesar.
    porKilo: d?.porKilo === true,
    faltanKilos: false,
    enQueViene: null,
    propuestaIa: null,
    // Sin papel no hay una cantidad que sean kilos: lo contado son piezas.
    cantidadEnKilos: false,
    // Salvo lo que solo se recibe en kilos: ahí lo contado son kilos, con o
    // sin papel (`seRecibeEnKilos`).
    recibeEnKilos: d?.recibeEnKilos === true,
    pesoParaEstimar: d?.pesoParaEstimar ?? null,
    pesoPorPiezaKg: null,
    productoLocalId: null,
    productoBaseId: d?.productoBaseId ?? null,
    decisionPrecio: null,
    costoAceptado: null,
    costoMaestroCatalogo: null,
    revisada: false,
    revisadaEn: null,
    producto: d?.producto ?? null,
    vinculadaSola: false,
    requiereDecision: false,
    origen: null,
    textoOrigen: null,
    candidatos: [],
    surtido: false,
    divididaDeId: null,
    renglonOriginal: null,
    filaDeLaLista: null,
    pedidoDetalleId: d?.pedidoDetalleId ?? null,
    cantidadPedida: pedida,
    unidadPedido: d?.unidad ?? null,
    costoCatalogo: d?.costoCatalogo ?? null,
    compra: d?.compra ?? null,
    // Lo que va a entrar, como lo manda el cierre: con esto y el precio de
    // compra sale el total de la fila (`totalDeLaLinea`).
    entra: {
      cantidad: cuenta,
      sueltas: sueltas ?? d?.unidadesSueltas ?? null,
      fisicas: fisicas ?? (nadieConto ? d?.unidadesFisicas ?? null : null),
      kilos: kgRecibidos,
    },
    // Sin papel no hay precio que comparar contra el catálogo de hoy: la línea
    // no toca el costo (`costosQueNoSeTocan`) y nunca pregunta.
    costoMaestroHoy: null,
    esFiambre,
    // Lo contado es lo que se recibe: la hoja de corregir abre con esto.
    cantidadRecibida: cuenta,
    kgRecibidos,
    factorPack: d?.factorPack ?? null,
    unidadesSueltas: d?.unidadesSueltas ?? null,
    // Lo guardado en unidades físicas, solo si no se está contando ahora: lo
    // recién contado manda y no puede quedar tapado por lo de antes.
    unidadesFisicas: nadieConto ? d?.unidadesFisicas ?? null : null,
    motivoPrincipal: d?.motivoPrincipal ?? null,
    motivoDetalle: d?.motivoDetalle ?? null,
    recibidoEntreTodos: null,
    textoAcumulado: null,
    unidad: null,
    precio: null,
    problema: null,
    textoMotivoPedido: null,
  };
}
