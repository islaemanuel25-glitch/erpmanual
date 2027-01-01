// lib/compras-proveedor/comprobante/analisisDeComprobante.js
//
// EL ANÁLISIS DE LAS LÍNEAS DE UN COMPROBANTE, EN UN SOLO LUGAR.
//
// ── POR QUÉ SE EXTRAJO ─────────────────────────────────────────────────────
//
// Estaba escrito adentro de la ruta `lineas/[id]`, que analiza UN comprobante.
// La pantalla nueva es una sola lista con TODOS los comprobantes del pedido, así
// que necesitaba lo mismo para cada uno.
//
// Copiarlo al lado habría dado dos versiones del cruce que decide qué producto
// es cada línea y qué costo se le va a proponer — la regla 1 de CLAUDE.md, y con
// el peor candidato posible para duplicar.
//
// ── EL CONTEXTO SE CARGA UNA VEZ, NO POR COMPROBANTE ───────────────────────
//
// El universo del proveedor y el catálogo son los mismos para todos los
// comprobantes del pedido: se cargan una vez y se pasan. Cargarlos por
// comprobante multiplicaría por N unas consultas que traen miles de filas.

import { pesoParaEstimar } from "@/lib/compras-proveedor/calculoPedido";
import { seRecibioEnCero } from "@/lib/compras-proveedor/costoConRegalo";
import { precioDeCompraDeLaLinea } from "@/lib/compras-proveedor/precioDeCompra";
import { cargarDatosDeConciliacion } from "@/lib/proveedores/listas/cargaErp";
import { buscarCandidatos, ORIGEN_VINCULO, resolverLineaDelPedido, TEXTO_MOTIVO_PEDIDO } from "./vinculo";
import { analizarPrecioDeLinea, productoBaseDeLaLinea } from "./precioDeLinea";
import { cargosDelPapel, descuentosDelPapel, esRenglonDeCargo, esRenglonDeDescuento } from "./cargos";
import { esRenglonDeEnvase } from "./envase";
import { esRenglonDeCambio } from "./lector/lecturaInterpretada";
import { productosDeLasFilas } from "./productoDeLaFila";
import { costoDelCatalogoEnLaUnidadDelDeposito, elDepositoCuentaPorKilo, seRecibeEnKilos } from "@/lib/conversiones/stock";
import { normalizarCodigo } from "@/lib/proveedores/listas/normalizarCodigo";
import { claveDeAlias } from "@/lib/proveedores/identidad/servicioIdentidad";
import { unidadesDeLaLecturaRecordada } from "@/lib/compras-proveedor/comprobante/preguntaDeLectura";
import {
  armarListaGuardada,
  cargarListaGuardada,
  filaDeLaListaSinProducto,
  vinculosDeLaListaGuardada,
  preciosDeLaListaGuardada,
} from "./listaGuardada";
import { lecturaCorrida, TEXTO_DIFIERE_DE_LO_APRENDIDO, TEXTO_LECTURA_CORRIDA } from "./lecturaCorrida";

/**
 * Lo que hace falta para analizar CUALQUIER comprobante de este proveedor.
 *
 * Se pide una sola vez por pantalla.
 */
export async function cargarContexto(prisma, { grupoId, localId, proveedorId }) {
  // El universo sale de la MISMA función que usa la conciliación de listas. No
  // se arma un `where` parecido al lado: qué productos son del proveedor lo
  // decide `alcanceDeLaListaWhere`, y duplicarlo garantiza que algún día diverjan.
  const datos = await cargarDatosDeConciliacion({ grupoId, proveedorId, localId }, prisma);

  // `factor_pack` y `precio_costo` van porque la deducción de unidad los
  // necesita: sin cuántas trae el bulto y cuánto costaba antes no hay dos
  // hipótesis que comparar.
  //
  // ── Y `unidad_medida`, QUE ES QUIEN DECIDE LA UNIDAD DEL COSTO ──────────
  //
  // Por kilo o por pieza lo dice el PRODUCTO, no el papel. Sin este campo, el
  // neto salía de los kilos impresos siempre que el renglón los trajera, y eso
  // le pone un costo por kilo a los 2.611 productos del catálogo que NO se
  // miden en kilos —medido contra producción: 100 en kg, 1.281 por unidad,
  // 1.312 en pack y 18 en cajón—.
  //
  // Va acá, sobre `ProductoBase`, y no en el select de `ComprobanteLinea`:
  // `productoLocalId` es un escalar pelado y NO tiene relación de Prisma, así
  // que pedir `productoLocal: { select: ... }` compila y se cae en producción.
  // Ya pasó el 2026-08-12 con tres rutas.
  const catalogo = await prisma.productoBase.findMany({
    where: { grupoId, activo: true },
    select: {
      id: true,
      nombre: true,
      factor_pack: true,
      precio_costo: true,
      unidad_medida: true,
      // ── LOS TRES QUE NECESITA `elDepositoCuentaPorKilo` ─────────────────
      //
      // `unidad_medida` solo no alcanza: dice cómo se VENDE. Para saber cómo lo
      // guarda el DEPÓSITO hace falta `modoVentaDeposito` —PIEZA o PESO—, más
      // `modoCompraProveedor` y `pesoReferenciaKg`, que son las otras dos
      // condiciones de `esProductoFiambre`.
      //
      // Sin ellos el predicado no falla: contesta que NO es de pieza, porque
      // los campos llegan en `undefined`. Papas Congeladas salió a producción
      // costeada por kilo con el criterio nuevo ya puesto, y se vio midiendo la
      // conciliación del #242 contra el servidor — no en ningún candado, que
      // los tenía todos en el fixture.
      modoVentaDeposito: true,
      modoCompraProveedor: true,
      pesoReferenciaKg: true,
      pesoEsFijo: true,
      // El respaldo de `pesoPorPieza` cuando no hay peso de referencia: es el
      // puente entre los kilos que factura el fiambre variable y las piezas que
      // se pidieron.
      pesoPromedioKg: true,
    },
    take: 5000,
  });

  // ── LO QUE YA SE DECIDIÓ SOBRE EL PRECIO DE CADA PRODUCTO ────────────────
  //
  // Va acá y no por línea: una consulta por el proveedor entero en vez de una
  // por renglón, y las decisiones son las mismas para todos los comprobantes
  // del pedido. Es el mismo criterio que el universo y el catálogo.
  const decisiones = await prisma.decisionDePrecioProveedor.findMany({
    where: { grupoId, proveedorId },
    select: {
      productoBaseId: true,
      decision: true,
      precioFacturado: true,
      precioPropio: true,
      costoMaestroObservado: true,
      comprobanteLineaId: true,
      decididaEn: true,
    },
  });

  // ── LA LISTA DE PRECIOS GUARDADA, COMO CATÁLOGO DEL PROVEEDOR ───────────
  //
  // Lo que se vinculó en la lista sirve para el papel, y lo que la lista conoce
  // sin producto se ofrece crear desde la hoja de Corregir (`listaGuardada.js`).
  // Con el universo de la conciliación: un renglón vinculado a un producto que
  // quedó afuera —ni en la ficha ni con vínculo activo, de baja o de otro
  // local— no vincula.
  const listaGuardada = armarListaGuardada(await cargarListaGuardada(prisma, { grupoId, proveedorId }) ?? {}, {
    universo: new Set(datos.productos.map((p) => Number(p.productoBaseId))),
  });

  // ── LOS SURTIDOS DEL PROVEEDOR (2026-12-04) ─────────────────────────────
  //
  // Los códigos o textos que ya se dividieron entre varias variedades: la
  // cascada no los ata a ninguna (`surtido.js`).
  const surtidos = await prisma.codigoProveedorSurtido.findMany({
    where: { grupoId, proveedorId },
    select: { id: true, codigoInterno: true, descripcionNormalizada: true, candidatos: true },
  });

  return {
    datos,
    listaGuardada,
    surtidos,
    catalogo,
    catalogoNormalizado: catalogo.map((p) => ({ productoBaseId: p.id, nombre: p.nombre })),
    nombrePorBase: new Map(catalogo.map((p) => [p.id, p.nombre])),
    datosPorBase: new Map(catalogo.map((p) => [p.id, p])),
    // Los precios salen como número y no como Decimal: la fila viaja al
    // navegador y del otro lado se compara contra `costoFactura`, que ya es un
    // número. Dos tipos para la misma comparación es cómo una tolerancia
    // empieza a dar distinto de cada lado.
    decisionPorBase: new Map(
      decisiones.map((d) => [
        d.productoBaseId,
        {
          decision: d.decision,
          precioFacturado: Number(d.precioFacturado),
          precioPropio: Number(d.precioPropio),
          // NULL se queda NULL: `Number(null)` daría 0, que es un catálogo
          // inventado y no la ausencia del dato.
          costoMaestroObservado:
            d.costoMaestroObservado == null ? null : Number(d.costoMaestroObservado),
          comprobanteLineaId: d.comprobanteLineaId,
          decididaEn: d.decididaEn,
        },
      ])
    ),
  };
}

/** Las líneas del pedido, en la forma que espera la cascada. */
export function aplanarDetalles(detalles, { costos = new Map(), variacionPct = null, recibido = false, delPapel = new Set() } = {}) {
  return (detalles ?? []).map((d) => ({
    // A qué precio se compra, para lo que entra sin un papel que lo diga
    // (`precioDeCompraDeLaLinea`). En un pedido recibido no hay nada que
    // proponer: queda el precio con el que entró. El que puso un papel no lo
    // escribió una persona, y de un papel que no cierra no se puede usar.
    compra: recibido
      ? null
      : precioDeCompraDeLaLinea({
          precio: delPapel.has(d.id) ? null : d.precioCosto,
          unidad: d.unidad,
          base: d.producto?.base,
          costos: costos.get(d.producto?.baseId ?? d.producto?.base?.id) ?? [],
          creada: d.createdAt ?? null,
          variacionPct,
        }),
    id: d.id,
    cantidad: d.cantidad,
    // ── EL COSTO DEL ERP, EN LA UNIDAD EN QUE EL DEPÓSITO CUENTA ─────────
    //
    // Es el número contra el que se compara lo que factura el papel, y los dos
    // tienen que estar en la misma unidad o la comparación no significa nada.
    // `costoDelCatalogoEnLaUnidadDelDeposito` solo toca el caso que hace falta:
    // costo por kilo y depósito que cuenta piezas.
    precioCosto: costoDelCatalogoEnLaUnidadDelDeposito({
      base: d.producto?.base,
      costo: d.precioCosto,
    }),
    // El crudo viaja igual, porque la hoja de corregir edita el costo del
    // PEDIDO y ése está en la escala del pedido: mostrarle el convertido sería
    // ofrecerle guardar otro número del que escribió.
    precioCostoDelPedido: d.precioCosto,
    // ── Y EL COSTO MAESTRO DE HOY, CON LA MISMA CONVERSIÓN ───────────────
    //
    // El de arriba es el que copió la línea al armar el pedido; éste es el que
    // el catálogo tiene AHORA, que es contra el que compara el cierre. Pasan por
    // la misma función para quedar en la misma unidad. Solo lo trae quien pide
    // `precio_costo` de la base —la conciliación—; sin él queda en null.
    costoMaestroHoy: costoDelCatalogoEnLaUnidadDelDeposito({
      base: d.producto?.base,
      costo: d.producto?.base?.precio_costo,
    }),
    cantidadRecibida: d.cantidadRecibida ?? null,
    unidad: d.unidad ?? null,
    productoBaseId: d.producto?.baseId ?? d.producto?.base?.id ?? null,
    nombre: d.producto?.base?.nombre ?? null,
    // Fiambre: entra por pieza en el depósito y se mide en kilos en el local.
    // La fila necesita saberlo para mostrar la columna de kilos.
    esFiambre: d.producto?.base?.modoCompraProveedor === "UNIDAD",
    // Por kilo, sin peso por pieza ni factor: la cantidad que se recibe son
    // kilos, con decimales (`seRecibeEnKilos`, la #1074).
    recibeEnKilos: seRecibeEnKilos(d.producto?.base),
    // Se compra por pieza y el depósito lo cuenta por kilo: lo que entra y lo
    // que vale son kilos. El de peso fijo se cuenta por pieza.
    porKilo: d.producto?.base?.modoCompraProveedor === "UNIDAD" && elDepositoCuentaPorKilo(d.producto.base),
    // Con qué se estiman los kilos de lo contado que nadie pesó.
    pesoParaEstimar: pesoParaEstimar(d.producto?.base),
    kgRecibidos: d.kgRecibidos ?? null,
    // Lo que hace falta para contar bultos y sueltas en la hoja de corregir.
    factorPack: Number(d.producto?.base?.factor_pack) || null,
    unidadesSueltas: d.unidadesSueltas ?? null,
    // Lo que entró en unidades físicas: no depende de la escala (`contadoEnLaEscala`).
    unidadesFisicas: d.unidadesFisicas ?? null,
    recibidoEnCero: seRecibioEnCero(d),
    motivoPrincipal: d.motivoPrincipal ?? null,
    motivoDetalle: d.motivoDetalle ?? null,
    llegoSinPapel: d.llegoSinPapel ?? null,
    // El producto del local de la línea: es lo que se escribe en el renglón del
    // papel cuando se lo vincula contra el pedido (`vincularContraElPedido`).
    productoLocalId: d.productoLocalId ?? null,
  }));
}

/**
 * Analiza las líneas de UN comprobante.
 *
 * @param comprobante        con `lineas` y `proveedor`
 * @param contexto           lo que devolvió `cargarContexto`
 * @param detallesPlanos     lo que devolvió `aplanarDetalles`
 * @param porProductoLocal   Map productoLocalId → { baseId } de las ya vinculadas
 */
/**
 * LA CASCADA DE VÍNCULO, ARMADA UNA SOLA VEZ.
 *
 * Los cinco argumentos de `buscarCandidatos` —los alias del proveedor, el
 * pedido, el universo del proveedor y el catálogo— se arman siempre igual, y
 * ahora los necesitan DOS lugares: la conciliación y la prueba de una
 * explicación, que quiere saber si un renglón se puede asociar a un producto
 * para decir "el kilo" o "cada una".
 *
 * Se extrajo en vez de copiarse. Una segunda lista de argumentos parecida es
 * cómo dos pantallas terminan sugiriendo productos distintos para el mismo
 * renglón — la regla 1, con su caso ya pagado en este mismo módulo.
 *
 * @param linea           `{ codigoProveedor, descripcion }`
 * @param contexto        lo que devolvió `cargarContexto`
 * @param detallesPlanos  las líneas del pedido, si se está conciliando uno
 */
export function buscarProductoDeLaLinea({
  linea,
  contexto,
  detallesPlanos = [],
  // Solo `vincularContraElPedido`, que guarda lo que encuentra: ver el escalón
  // 3 de `buscarCandidatos`.
  pedidoVinculaSolo = false,
  precio = null,
  variacionPct = null,
}) {
  const { datos, catalogoNormalizado, nombrePorBase } = contexto;
  return buscarCandidatos({
    linea,
    pedidoVinculaSolo,
    precio,
    variacionPct,
    // Un surtido no se ata a ninguna variedad: se devuelve para dividir.
    surtidos: contexto.surtidos ?? [],
    // El desempate entre el código y el texto (`codigoCompartido.js`): lo que
    // dice la lista guardada del proveedor y el último costo del producto.
    referenciasDe: (productoBaseId) => {
      const p = contexto.datosPorBase?.get?.(Number(productoBaseId));
      return [
        ...preciosDeLaListaGuardada(contexto.listaGuardada, productoBaseId),
        ...(p?.precio_costo != null ? [{ precioCosto: Number(p.precio_costo), factorPack: Number(p.factor_pack) || null }] : []),
      ];
    },
    // Los vínculos de código del proveedor y, detrás, los renglones de su lista
    // guardada que tienen producto y cuyo código no tiene vínculo: el mismo
    // índice y la misma escalera para los dos (`listaGuardada.js`).
    //
    // Se vincula por código (Emanuel, 2026-11-19). Acá se descartaba el renglón
    // de la lista que decía otra variante que el papel —"el Limón de la lista
    // no es el Citronela"—, y era la lectura corrida de Dab: en el papel cada
    // aroma tenía su código. Ese caso ahora lo frena `lecturaCorrida.js`, que
    // mira el papel entero para encontrar la evidencia y frena solo el
    // renglón corrido (2026-12-16).
    vinculos: [
      ...datos.codigosProveedor,
      ...vinculosDeLaListaGuardada(contexto.listaGuardada),
    ].map((v) => ({
      ...v,
      nombre: nombrePorBase.get(v.productoBaseId) ?? null,
    })),
    // EL PEDIDO PRIMERO: es el universo chico y el que casi siempre tiene
    // la respuesta, porque se está recibiendo lo que se encargó.
    lineasDelPedido: detallesPlanos,
    // `productoBaseId`, que es como lo devuelve `cargarDatosDeConciliacion`.
    // Decía `p.id`, que ahí no existe: todo el universo llegaba sin id, la
    // cascada lo descartaba entero y la línea caía siempre al catálogo — la hoja
    // decía "no hay ninguno parecido entre lo que se le compra" con PRITTY 1L
    // en el universo de Pritty (A 0016-00030115, 2026-10-29).
    universoProveedor: datos.productos.map((p) => ({ productoBaseId: p.productoBaseId, nombre: p.nombre })),
    catalogo: catalogoNormalizado,
    // ── LA ESCALERA POR TERMINACIÓN, ENCENDIDA EN LA RECEPCIÓN ──────────
    //
    // Decisión de Emanuel del 2026-09-22, tomada sobre una medición: Arcor
    // guarda sus códigos con un prefijo "10" que la factura NO imprime —la
    // lista dice 1001999 y el papel dice 1999, y pasa en 232 de sus 359
    // códigos—. Sobre el pedido 245, con macheo exacto vinculaban 5 de 20; con
    // la terminación, 15.
    //
    // La escalera ya existía y estaba apagada acá a propósito: la usaba solo el
    // importador de borradores. Lo que la hace aceptable en la recepción son
    // los límites que YA tiene `macheePorSufijo` y que son los que se pidieron:
    // solo códigos numéricos, **mínimo 4 dígitos**, corta en la primera
    // longitud que encuentra algo, y si encuentra más de uno NO vincula —
    // devuelve ambigua y la hoja pregunta—. Y el índice se arma solo con los
    // vínculos de ESTE proveedor, así que nunca puede cruzar de proveedor.
    permitirCodigoAproximado: true,
  });
}

/** El precio del renglón del papel como lo lee `precioCuadra`: su costo final, o lo impreso. */
export function precioDelRenglon(l) {
  return { importe: l?.costoFinalRenglon ?? l?.subtotalImpreso ?? null, cantidad: l?.cantidad ?? null };
}

/**
 * LA CONVERSIÓN YA CONFIRMADA PARA ESTE RENGLÓN, o null.
 *
 * Es `unidadesPorPresentacion` del vínculo del proveedor con ESE producto: lo
 * que alguien confirmó al recibir —"DYSSA lo trae por pack de 6"— o lo que
 * Listas aprendió del mismo proveedor. Se busca por las dos claves con que se
 * escribe el vínculo, el código del proveedor y el alias del texto
 * (`filasDeIdentidad`), y solo si apunta al mismo producto: el pack de otro
 * producto no dice nada de éste.
 */
export function unidadesGuardadasDeLaLinea({ linea, productoBaseId, contexto } = {}) {
  if (!productoBaseId) return null;
  const claves = [normalizarCodigo(linea?.codigoProveedor), claveDeAlias(linea?.textoCrudo ?? linea?.descripcion)].filter(Boolean);
  for (const clave of claves) {
    const v = (contexto?.datos?.codigosProveedor ?? []).find(
      (c) => c.codigoInterno === clave && Number(c.productoBaseId) === Number(productoBaseId)
    );
    const n = Number(v?.unidadesPorPresentacion);
    if (Number.isInteger(n) && n > 0) return n;
  }
  // ── Y SI NO, LO ELEGIDO PARA EL PRODUCTO CON EL PROVEEDOR (2026-11-07) ──
  //
  // La pregunta "¿En qué viene?" de Corregir lo recuerda con el mismo
  // mecanismo que el alta (`LecturaProductoProveedor`): por la caja es el
  // bulto, por unidad es 1. Igual que el vínculo, decide solo si el precio lo
  // sigue explicando (`deducirUnidad`).
  const recordada = contexto?.datos?.lecturasRecordadas?.get?.(Number(productoBaseId));
  return unidadesDeLaLecturaRecordada(recordada, contexto?.datosPorBase?.get?.(Number(productoBaseId))?.factor_pack);
}

export function analizarLineas({
  comprobante,
  contexto,
  detallesPlanos = [],
  porProductoLocal = new Map(),
  /**
   * ── TODAS LAS LÍNEAS DE LA FACTURA, AUNQUE SE ANALICE UNA SOLA ──────────
   *
   * El reparto de los cargos del proveedor es proporcional al costo final de
   * cada renglón SOBRE EL DE SU FACTURA, así que necesita el de todos.
   *
   * Hace falta declararlo aparte porque hay un llamador que analiza UNA línea:
   * `aceptar-precio` arma `{ ...comprobante, lineas: [linea] }` a propósito,
   * para no recalcular veinte. Con eso solo, el flete entero le caería a ese
   * único renglón.
   *
   * Por omisión son las del comprobante, que es el caso de la pantalla.
   */
  todasLasLineas = null,
}) {
  const { datosPorBase, decisionPorBase, nombrePorBase } = contexto;
  const baseDelLocal = new Map([...porProductoLocal].map(([id, p]) => [id, p.baseId]));

  // ── EL REPARTO SE HACE POR FACTURA, UNA VEZ ───────────────────────────
  //
  // Acá, y no río abajo: la pantalla de un pedido concatena los renglones de
  // varias facturas, y para entonces ya no se sabe cuál venía con qué cargo.
  // Cada factura reparte los suyos entre SU mercadería (`cargos.js`).
  const todas = todasLasLineas ?? comprobante.lineas ?? [];
  const cargos = cargosDelPapel(todas);
  // Y los descuentos, entre los productos que nombran (SL22-5181, 2026-11-10).
  const descuentos = descuentosDelPapel(todas);
  /** Lo que se le suma (o resta) al costo de un renglón: su cargo y su descuento, en centavos. */
  const ajusteDe = (orden) => (cargos.get(orden) ?? 0) + (descuentos.get(orden)?.centavos ?? 0);
  // ── UNA LECTURA DE ANTES DE LA INTERPRETADA ───────────────────────────
  //
  // Ningún renglón guardó su costo final: se leyó antes del 2026-10-10. No se
  // costea con la receta de formato —ese código ya no existe—; la pantalla
  // pide volver a leerla, y al releerse pasa por la interpretada.
  const lecturaAnterior =
    todas.length > 0 && todas.every((x) => x?.costoFinalRenglon === null || x?.costoFinalRenglon === undefined);
  // ¿El papel entero se leyó corrido? Una vez por factura, contra la lista del
  // proveedor (`lecturaCorrida.js`).
  const corrida = lecturaCorrida({ lineas: todas, listaGuardada: contexto?.listaGuardada ?? null });

  return (comprobante.lineas ?? []).map((l) => {
    // ── UN ENVASE O UN CARGO NO SON UN PRODUCTO ─────────────────────────
    //
    // Las botellas de cambio de Secco a $0,025 y el servicio logístico de CCU:
    // cuentan para el total y no son mercadería. No se busca producto, no se
    // ata a una línea del pedido, no entran al stock y no tienen precio que
    // comparar. El envase no toca ningún costo (`envase.js`); el cargo se
    // repartió arriba entre la mercadería (`cargos.js`).
    // Un descuento tampoco: no se vincula, no entra al stock ni pide costo, y
    // su importe se repartió arriba entre los productos que nombra.
    // Y un cambio de mercadería (2026-11-24): neto cero, no suma, no entra al
    // stock ni pide costo. La lista lo dice "Cambio · no suma".
    const cargo = esRenglonDeCargo(l);
    const descuento = esRenglonDeDescuento(l);
    const cambio = esRenglonDeCambio(l);
    if (cargo || descuento || cambio || esRenglonDeEnvase(l)) {
      return {
        ...l,
        envase: true,
        cargo,
        descuento,
        cambio,
        // Un cargo que entra aparte, sin repartirse (2026-12-10): pasa por la
        // rama del envase y se rotula distinto (`ListaDeLaFactura`).
        cargoAparte: (l?.tipoRenglon ?? l?.tipo) === "CARGO_APARTE",
        // ── LO QUE NO ES PRODUCTO NO TRAE NADA A NINGUNA LÍNEA DEL PEDIDO ──
        //
        // El vínculo guardado se conserva en la base —el macheo no se toca—,
        // pero la fila no se cuelga de esa línea: si se colgara, su cantidad
        // sumaría a lo que trajo el papel (`filasDeConciliacion`) y viajaría
        // al cierre como stock (`recibidosDelCierre`). Era solo para el cambio
        // (2026-11-25, el 0,001 de CUNNINGTON). Desde el 2026-11-27 vale para
        // los cuatro: Hellmanns 250G tenía un renglón "· 20 · $0,00" fuera de
        // la mercadería, atado a la línea de la mayonesa, que le sumaba 20
        // unidades a costo cero a los 4 packs de 24 de la factura.
        pedidoDetalleId: null,
        productoBaseId: null,
        decisionPrecio: null,
        costoMaestroCatalogo: null,
        vinculoDesdeLaFila: false,
        vinculadaSola: false,
        requiereDecision: false,
        origen: null,
        textoOrigen: null,
        problema: null,
        candidatos: [],
        sugerido: null,
        filaDeLaLista: null,
        unidad: null,
        precio: null,
        pedidoDetalle: null,
        motivoPedido: null,
        textoMotivoPedido: null,
      };
    }
    const yaVinculada = l.productoLocalId != null;
    const encontrada = yaVinculada
      ? null
      : buscarProductoDeLaLinea({
          linea: { codigoProveedor: l.codigoProveedor, descripcion: l.textoCrudo },
          contexto,
          detallesPlanos,
          // Para el desempate entre código y texto; sin `pedidoVinculaSolo`, el
          // pedido no vincula solo por precio.
          precio: precioDelRenglon(l),
          variacionPct: contexto?.variacionNormalPct ?? null,
        });
    // ── UN RENGLÓN CORRIDO NO SE VINCULA SOLO; LOS DEMÁS SÍ ─────────────
    //
    // Era el papel entero (Emanuel, 2026-11-19) y congeló los 65 de la #1085
    // de Arcor por seis TOP LINE que solo escribían distinto. Desde el
    // 2026-12-16 es POR RENGLÓN y con evidencia (`lecturaCorrida.js`): lo que
    // la cascada encontró para un renglón corrido queda como sugerencia, para
    // revisar. El que contradice a su código sin evidencia se vincula igual y
    // queda marcado. Lo ya vinculado por una persona no se toca.
    const contradice = corrida.renglones.find((r) => r.orden === l.orden);
    const corridoEsteRenglon = contradice?.corrido === true;
    const difiereDeLoAprendido =
      contradice && !corridoEsteRenglon && encontrada?.vinculoAutomatico
        ? { codigo: contradice.codigo, deLaLista: contradice.deLaLista, texto: `${TEXTO_DIFIERE_DE_LO_APRENDIDO} Para el ${contradice.codigo} se aprendió «${contradice.deLaLista}».` }
        : null;
    const busqueda =
      encontrada && corridoEsteRenglon
        ? {
            ...encontrada,
            vinculoAutomatico: null,
            requiereDecision: true,
            problema: contradice
              ? `${TEXTO_LECTURA_CORRIDA} En la lista, el ${contradice.codigo} es «${contradice.deLaLista}».`
              : TEXTO_LECTURA_CORRIDA,
          }
        : encontrada;

    // El vínculo ya hecho gana sobre la sugerencia: alguien ya decidió.
    const { productoBaseId, desdeVinculo } = productoBaseDeLaLinea({
      linea: l,
      baseDelLocal,
      sugeridoBaseId: busqueda?.vinculoAutomatico?.productoBaseId ?? null,
    });

    // El criterio vive en `resolverLineaDelPedido` y no acá: la ruta que acepta
    // un precio necesita EXACTAMENTE el mismo, y mientras estuvo escrito adentro
    // de esta función aquélla usaba otro.
    const delPedido = resolverLineaDelPedido({
      linea: l,
      productoBaseId,
      detalles: detallesPlanos,
    });

    // ── LA PROPUESTA DE LA IA, SI SE CONSULTÓ (2026-11-07) ──────────────
    //
    // Su pack entra a la deducción solo si cerró con los números y apunta al
    // producto de este renglón; aun así decide solo si el precio lo explica.
    const propuestaGuardada = l.propuestaIa ?? null;
    const packPropuesto =
      propuestaGuardada?.valida === true &&
      productoBaseId != null &&
      Number(propuestaGuardada.productoBaseId) === Number(productoBaseId)
        ? propuestaGuardada.unidadesPorPack
        : null;

    const analisis = analizarPrecioDeLinea({
      linea: { ...l, lecturaAnterior },
      producto: productoBaseId ? datosPorBase.get(productoBaseId) : null,
      // Lo que le toca a ESTE renglón de los cargos y descuentos de SU factura.
      cargoDeLaLinea: ajusteDe(l.orden),
      // Lo que ya se confirmó de cómo factura este proveedor este producto.
      unidadesGuardadas: unidadesGuardadasDeLaLinea({ linea: l, productoBaseId, contexto }),
      packPropuesto,
      // La variación del proveedor, para elegir en qué viene (la regla de la
      // menor diferencia). Sin ella, la de siempre.
      variacionPct: contexto?.variacionNormalPct ?? null,
      proveedor: comprobante.proveedor,
      // ── POR UNIDAD O POR BULTO, SI ALGUIEN YA LO ELIGIÓ ──────────────
      //
      // La elección vivía solo en la memoria del navegador que la hizo:
      // refrescar la pantalla la borraba y el renglón volvía a preguntar lo
      // mismo. Ahora está en el renglón y se lee de ahí, así que sobrevive al
      // refresco y la ve cualquiera que abra el pedido.
      unidadElegida: l.unidadElegida ?? undefined,
    });

    return {
      ...l,
      // A QUÉ PRODUCTO DEL CATÁLOGO corresponde, ya resuelto. Viaja con la línea
      // porque es la clave con la que se lee lo que se decidió sobre su precio,
      // y deducirlo de nuevo río abajo sería el segundo criterio de siempre.
      productoBaseId,
      // Y su nombre, del mismo catálogo. La fila lo mostraba solo desde la
      // sugerencia o la línea del pedido, así que un renglón vinculado a un
      // producto que no estaba en el pedido decía "Sin producto" (Globo Rojo,
      // BICARBONATO, 2026-11-15).
      nombreDelProducto: productoBaseId ? nombrePorBase.get(productoBaseId) ?? null : null,
      // Lo que ya se decidió sobre el precio de ESTE producto de ESTE proveedor,
      // tal como quedó guardado. Si sigue valiendo o no lo decide
      // `decisionVigente` comparando contra los precios de hoy: acá no se
      // interpreta nada, se adjunta.
      decisionPrecio: productoBaseId ? decisionPorBase?.get?.(productoBaseId) ?? null : null,
      // El costo maestro CRUDO de hoy del producto al que se refiere esa
      // decisión, del mismo catálogo: `decisionVigente` lo compara contra el
      // que se observó al decidir.
      costoMaestroCatalogo:
        productoBaseId && datosPorBase.get(productoBaseId)?.precio_costo != null
          ? Number(datosPorBase.get(productoBaseId).precio_costo)
          : null,
      vinculoDesdeLaFila: desdeVinculo,
      // ESTE renglón (2026-12-16): con esto la pantalla y el MCP saben por qué
      // no se vinculó solo.
      posibleLecturaCorrida: corridoEsteRenglon,
      // Se vinculó por el código, pero el papel no dice lo que se aprendió
      // para ese código: para revisar la presentación, sin frenar nada.
      difiereDeLoAprendido,
      vinculadaSola: !!busqueda?.vinculoAutomatico,
      requiereDecision: busqueda?.requiereDecision ?? false,
      origen: busqueda?.origen ?? null,
      // Un surtido se divide, no se vincula (`surtido.js`): la pantalla ofrece
      // "Dividir renglón" con esto, sin tener que conocer los orígenes.
      surtido: busqueda?.origen === ORIGEN_VINCULO.SURTIDO,
      textoOrigen: busqueda?.texto ?? null,
      problema: busqueda?.problema ?? null,
      candidatos: (busqueda?.candidatos ?? []).map((c) => ({
        ...c,
        nombre: c.nombre ?? nombrePorBase.get(c.productoBaseId) ?? null,
      })),
      sugerido: busqueda?.vinculoAutomatico ?? null,
      // El renglón de la lista guardada que tiene este código y no tiene
      // producto: la hoja de Corregir ofrece crearlo con sus datos. Solo si la
      // línea no tiene producto, ni vinculado ni encontrado.
      filaDeLaLista:
        productoBaseId == null
          ? filaDeLaListaSinProducto({ linea: l, listaGuardada: contexto.listaGuardada })
          : null,
      unidad: analisis?.unidad ?? null,
      // Lo que se le sumó al precio de esta fila de los cargos del proveedor,
      // en pesos. La tarjeta lo necesita para comprobar que su cuenta da el
      // importe del papel (`cuadraConElPapel`).
      // Con los descuentos adentro: es lo que separa su importe de su costo.
      cargoDelRenglon: ajusteDe(l.orden) / 100,
      // El descuento solo, para que la hoja diga cuánto le bajó y de cuál
      // renglón del papel salió. Cero y sin nombres si no lleva ninguno.
      descuentoDelRenglon: (descuentos.get(l.orden)?.centavos ?? 0) / 100,
      descuentosQueLleva: descuentos.get(l.orden)?.nombres ?? [],
      // La decisión de precio viaja con la línea: es lo que dibuja el aviso y lo
      // que habilita el botón. El servidor la recalcula al aceptar, así que esto
      // es para mostrar, no para confiar.
      precio: analisis
        ? {
            precioFinal: analisis.precioFinal,
            costoAnterior: analisis.costoAnterior,
            precioAEscribir: analisis.precioAEscribir,
            decision: analisis.decision,
            // Cómo clasifica la diferencia: la ruta de aceptar la guarda en el
            // renglón. Faltaba, y desde que esa ruta lee el precio de acá
            // (298011f8) cada "Aceptar" se caía con "falla del sistema".
            clasificacion: analisis.clasificacion ?? null,
            // POR KILO O POR PIEZA, y si los kilos todavía no están. Los dos
            // salen del producto: la pantalla no vuelve a mirar el papel.
            porKilo: analisis.porKilo ?? null,
            faltanKilos: analisis.faltanKilos === true,
            // Fiambre de peso variable: la cantidad del papel SON kilos. Con
            // el peso por pieza se estiman las piezas contra lo pedido.
            cantidadEnKilos: analisis.cantidadEnKilos === true,
            kilos: analisis.kilos ?? null,
            pesoPorPiezaKg: analisis.pesoPorPiezaKg ?? null,
            // Descuento del 100 %: entra al stock y no propone costo.
            bonificado: analisis.bonificado === true,
            // Leído antes de la lectura interpretada: no propone costo hasta
            // que se vuelva a leer.
            lecturaAnterior: analisis.lecturaAnterior === true,
          }
        : null,
      pedidoDetalle: delPedido.detalle,
      motivoPedido: delPedido.motivo,
      textoMotivoPedido: delPedido.motivo ? TEXTO_MOTIVO_PEDIDO[delPedido.motivo] : null,
      // La propuesta guardada y la ficha de su producto: la pantalla la vuelve
      // a verificar con los números de la fila (`propuestaParaLaPantalla`).
      propuestaIa:
        propuestaGuardada?.valida === true && propuestaGuardada.productoBaseId != null
          ? { ...propuestaGuardada, ficha: fichaParaLaPropuesta(datosPorBase.get(propuestaGuardada.productoBaseId)) }
          : null,
    };
  });
}

/** Lo que la pantalla necesita del producto propuesto para verificarlo. */
function fichaParaLaPropuesta(base) {
  if (!base) return null;
  const n = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    id: base.id,
    nombre: base.nombre,
    precio_costo: n(base.precio_costo),
    factor_pack: n(base.factor_pack),
    unidad_medida: base.unidad_medida ?? null,
    modoCompraProveedor: base.modoCompraProveedor ?? null,
    modoVentaDeposito: base.modoVentaDeposito ?? null,
    pesoReferenciaKg: n(base.pesoReferenciaKg),
    pesoEsFijo: base.pesoEsFijo ?? null,
  };
}

/** El Map de las líneas ya vinculadas, para todos los comprobantes de una. */
export async function vinculadasDeTodos(prisma, comprobantes) {
  const todas = (comprobantes ?? []).flatMap((c) => c.lineas ?? []);
  return productosDeLasFilas(prisma, todas);
}
