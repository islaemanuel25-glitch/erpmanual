// lib/compras-proveedor/comprobante/conciliacionDelPedido.js
//
// LA CONCILIACIÓN DE UN PEDIDO CONTRA SUS PAPELES, CARGADA EN UN SOLO LUGAR.
//
// Vivía adentro de `conciliacion/[pedidoId]/route.js`. Desde Mauro #298
// (2026-10-26) la necesitan tres: la pantalla, el acomodo de un papel leído
// corrido y `aceptar-precio`, que no puede aceptar el costo de un producto que
// la pantalla marca como sospechoso. Tres copias de las consultas son tres
// conciliaciones que un día contestan distinto (regla 1 de CLAUDE.md), así que
// se cargan acá y las tres preguntan lo mismo.

import { cargarContexto, aplanarDetalles, analizarLineas, vinculadasDeTodos } from "./analisisDeComprobante.js";
import { filasDeConciliacion } from "./filasDeConciliacion.js";
import { juntarElMismoProducto } from "./juntarElMismoProducto.js";
import { dividirConElRegalo } from "./dividirConElRegalo.js";
import { leerElRegaloComoElPago } from "./leerElRegaloComoElPago.js";
import { revisarCorrimiento, DECISIONES_SOBRE_LOS_NUMEROS, NUMEROS_DE_LA_FILA } from "./filasCorridas.js";
import { conElRegaloDelProductoNuevo } from "@/lib/compras-proveedor/altaDesdeElPapel";
import { VARIACION_POR_DEFECTO } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { elCatalogoSeMovio } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { conElVeredictoDeHoy, losDosTotalesDelPapel } from "./lecturaGuardada.js";
import { pedidoDeLaUbicacion } from "@/lib/compras/scope";
import { totalAPagarDelComprobante } from "@/lib/compras-proveedor/pagoDelCierre";
import { papelConDivision, RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";

/**
 * Lo que se trae de cada línea del pedido: lo que la fila muestra al lado del
 * papel. Exportado (2026-11-06) para que `aceptar-precio` lo use tal cual: tenía
 * uno propio sin `unidad_medida` ni `pesoReferenciaKg`, y con eso el costo de un
 * fiambre quedaba POR KILO —la Mortadela Paladini, $8.888,89— contra un papel
 * por pieza de $41.330,09. La ruta veía un salto de 365 % y frenaba con "No se
 * puede saber en qué viene" sobre un aumento de 3,3 % que la hoja mostraba bien.
 */
export const DETALLE_SELECT = {
  id: true, cantidad: true, precioCosto: true, cantidadRecibida: true, unidad: true,
  kgRecibidos: true,
  // Lo que la hoja de corregir necesita para contar: cuántas sueltas se
  // anotaron y por qué la cantidad no coincide.
  unidadesSueltas: true, motivoPrincipal: true, motivoDetalle: true,
  // Lo que entró en unidades físicas, que no depende de la escala en que se
  // muestre: con esto la hoja rearma lo contado si la escala cambió (Pablo #337).
  unidadesFisicas: true,
  // Lo que el cierre sumó al stock: separa "se recibió 0" de "no se sabe".
  stockIngresado: true,
  // "Llegó sin papel" o "No llegó", para las que no están en ninguna boleta.
  llegoSinPapel: true,
  // Cuándo se cargó: con esto se sabe si el precio de la línea era el costo de
  // ese día o lo escribió alguien (`precioDeCompraDeLaLinea`).
  createdAt: true,
  // El producto del local: es lo que se escribe en la fila del papel cuando se
  // la ata a esta línea.
  productoLocalId: true,
  producto: {
    select: {
      id: true, baseId: true,
      base: {
        select: {
          id: true,
          nombre: true,
          // Decide si la línea es fiambre, y con eso la columna de kilos.
          modoCompraProveedor: true,
          // Cuántas unidades trae un bulto.
          factor_pack: true,
          // Para poner los dos precios en la misma unidad: el costo de un
          // producto en kilos está por kilo y el depósito puede contar piezas.
          unidad_medida: true,
          modoVentaDeposito: true,
          pesoEsFijo: true,
          pesoReferenciaKg: true,
          // Sin peso de referencia, con éste se estiman los kilos.
          pesoPromedioKg: true,
          // El costo maestro de HOY, contra el que compara el cierre.
          precio_costo: true,
        },
      },
    },
  },
};

/** Lo que se trae de cada papel del pedido. */
const COMPROBANTE_SELECT = {
  id: true, estado: true, tipo: true, puntoVenta: true, numero: true, fecha: true,
  confirmadoEn: true, imagenBorradaEn: true, leidoEn: true, recetaUsada: true,
  // Qué hojas tiene, para poder verlas en un pedido recibido sin leer.
  archivos: { orderBy: { orden: "asc" }, select: { orden: true } },
  // El total IMPRESO del papel, para el rótulo "Factura".
  totalLeido: true,
  // Sin total impreso, lo que queda para decir si se leyó todo: cuántos
  // renglones dijo ver el lector y en qué hoja dice estar (Mauro #590).
  lineasEnElPapel: true,
  hojaImpresa: true,
  // El resto del pie, que es parte del costo de cada producto.
  netoLeido: true,
  ivaLeido: true,
  internoLeido: true,
  conceptosDelPieLeidos: true,
  // Cómo se leyó: con esto `lecturaDesdeLoGuardado` sabe que es una lectura
  // interpretada aunque ningún renglón tenga costo, y el veredicto de hoy
  // (`conElVeredictoDeHoy`) la juzga como tal.
  explicacionLeida: true,
  // Con qué se leyó: una preparada desde el chat no se confirma con renglones
  // sin producto (`renglonesSinProductoDelMcp`), y la pantalla lo dice antes.
  modeloLectura: true,
  proveedor: { select: { id: true, nombre: true, umbralRevisarPct: true, umbralSospechaBajaPct: true } },
  lineas: {
    orderBy: { orden: "asc" },
    select: {
      id: true, orden: true, textoCrudo: true, codigoProveedor: true, cantidad: true,
      netoUnitario: true, subtotalImpreso: true, internoUnitario: true,
      // El subtotal corregido, que manda sobre el leído.
      subtotalCorregido: true,
      // Los kilos y el descuento del papel.
      pesoKg: true, bonificacionPct: true, descuento: true,
      // Lo que interpretó el modelo: de acá sale el costo del producto.
      costoFinalRenglon: true, enQueViene: true, tipoRenglon: true,
      // A qué productos aplica un descuento del papel (`descuentosDelPapel`).
      descuentoAplicaA: true,
      // La alícuota de IVA de cada producto, si el papel la imprime.
      ivaPct: true,
      productoLocalId: true, pedidoDetalleId: true, precioPedidoPrevio: true,
      // El costo que se aceptó en esta recepción (`aceptadoEnEstaRecepcion`).
      costoFinalUnitario: true,
      // La marca de controlado, que es un hecho guardado.
      revisadoEnRecepcion: true, revisadoEnRecepcionAt: true,
      // Por unidad o por bulto, cuando alguien ya lo eligió.
      unidadElegida: true,
      // Lo que propuso la IA para este renglón dudoso, si se consultó
      // (`razonarRenglones.js`). La pantalla la vuelve a verificar.
      propuestaIa: { select: { productoBaseId: true, unidadesPorPack: true, motivo: true, valida: true } },
      // Si alguien ya escribió el costo de esta fila, no se acomoda nada.
      costoEscrito: true,
      // "No vino" y lo tocado a mano en la hoja de Corregir: lo que una persona
      // decidió no lo pisa el recálculo, y lo que no vino no entra.
      noVino: true,
      corregidoAManoEn: true,
      // Una PARTE de un renglón dividido, y el renglón del papel de donde salió
      // (`dividirRenglon.js`): la recepción la dice como parte de aquél.
      divididaDeId: true,
      renglonOriginal: true,
    },
    // El original de un renglón dividido no cuenta: cuentan sus partes
    // (`renglonDividido.js`). Contado con ellas, el importe entraría dos veces.
    where: RENGLON_VIGENTE,
  },
};

/**
 * TODO LO QUE HACE FALTA PARA CONCILIAR UN PEDIDO, o null si no existe o es
 * de otra ubicación.
 *
 * `comoQuedaria({ pedido, comprobantes, detalles })`, si viene, devuelve los
 * papeles y las líneas del pedido cambiados en memoria (la vista previa de una
 * división, `simularDivision`): no escribe.
 *
 * `entran`, si viene, es lo que se está por recibir de cada línea: divide el
 * costo con el regalo que entra ahora y no con lo guardado (`dividirConElRegalo`).
 *
 * @returns `{ pedido, detallesPlanos, comprobantes, analizados, grupos,
 *          sinComprobante, hayFaltantes, totales, contexto, variacionNormalPct,
 *          corrimientos }`. `corrimientos` es un Map por id de comprobante con
 *          lo que contestó `revisarCorrimiento`.
 */
export async function cargarConciliacion(prisma, { grupoId, localId, pedidoId, comoQuedaria = null, entran = null }) {
  // `nacidoDeFactura`: en ese pedido lo esperado es lo que dice el papel.
  const pedido = await pedidoDeLaUbicacion(prisma, pedidoId, { grupoId, localId }, { estado: true, proveedorId: true, nacidoDeFactura: true });
  if (!pedido) return null;

  const detallesGuardados = await prisma.pedidoProveedorDetalle.findMany({
    where: { pedidoId },
    orderBy: { id: "asc" },
    select: DETALLE_SELECT,
  });
  // El alcance va en el WHERE: un comprobante de otro grupo no existe.
  const guardados = await prisma.comprobanteProveedor.findMany({
    where: { grupoId, pedidoId, estado: { not: "ANULADO" } },
    orderBy: { createdAt: "asc" },
    select: COMPROBANTE_SELECT,
  });
  // ── CÓMO QUEDARÍA, SIN ESCRIBIR ────────────────────────────────────────
  //
  // La vista previa de dividir un renglón (`simularDivision`) cambia los
  // renglones y las líneas del pedido EN MEMORIA —con las mismas decisiones que
  // dividir y sembrar— y pide la misma conciliación: así la hoja muestra lo
  // que va a quedar con las mismas cuentas, no con unas parecidas.
  const { comprobantes, detalles } = comoQuedaria
    ? await comoQuedaria({ pedido, comprobantes: guardados, detalles: detallesGuardados })
    : { comprobantes: guardados, detalles: detallesGuardados };
  const contexto = await cargarContexto(prisma, { grupoId, localId, proveedorId: pedido.proveedorId });
  const porProductoLocal = await vinculadasDeTodos(prisma, comprobantes);

  // ── CUÁNTO SE LE MUEVE EL PRECIO A ESTE PROVEEDOR ────────────────────
  //
  // Sale de la receta VIGENTE del proveedor. Sin receta cargada, el 10 % por
  // defecto.
  const proveedorId = comprobantes[0]?.proveedor?.id ?? pedido.proveedorId ?? null;
  const recetaVigente = proveedorId
    ? await prisma.recetaProveedor.findFirst({ where: { grupoId, proveedorId }, select: { variacionNormalPct: true } })
    : null;
  const variacionNormalPct =
    recetaVigente?.variacionNormalPct != null ? Number(recetaVigente.variacionNormalPct) : VARIACION_POR_DEFECTO;

  const recibido = pedido.estado === "RECIBIDO";
  const detallesPlanos = aplanarDetalles(detalles, {
    costos: recibido ? undefined : await costosQueTuvieron(prisma, detalles),
    variacionPct: variacionNormalPct,
    recibido,
    // En un pedido nacido de la factura el precio de la línea lo puso el papel.
    delPapel: new Set(
      pedido.nacidoDeFactura === true ? comprobantes.flatMap((p) => p.lineas.map((l) => l.pedidoDetalleId)).filter((id) => id != null) : []
    ),
  });

  return conciliar({ pedido, detallesPlanos, comprobantes, contexto, porProductoLocal, variacionNormalPct, entran });
}

/**
 * LOS COSTOS QUE TUVO CADA PRODUCTO, del Libro de Costos: para saber si el
 * precio de una línea lo copió el ERP o lo escribió alguien.
 *
 * @returns Map de producto base → `[{ costo, factorPack, desde }]`, del más viejo
 */
async function costosQueTuvieron(prisma, detalles) {
  const ids = [...new Set((detalles ?? []).map((d) => d.producto?.baseId ?? d.producto?.base?.id).filter((id) => id != null))];
  const porBase = new Map();
  if (!ids.length) return porBase;
  const versiones = await prisma.costoBaseVersion.findMany({
    where: { productoBaseId: { in: ids } },
    orderBy: { version: "asc" },
    select: { productoBaseId: true, precioCosto: true, factorPack: true, instante: true },
  });
  for (const v of versiones) {
    const lista = porBase.get(v.productoBaseId) ?? [];
    lista.push({ costo: Number(v.precioCosto), factorPack: v.factorPack, desde: v.instante });
    porBase.set(v.productoBaseId, lista);
  }
  return porBase;
}

/**
 * La parte pura: analiza cada papel, arma las filas y revisa si alguno se leyó
 * corrido. Separada para poder ejercerla con las filas reales sin base.
 */
export function conciliar({ pedido, detallesPlanos, comprobantes: guardados, contexto, porProductoLocal, variacionNormalPct, entran = null }) {
  // ── SI EL PAPEL CIERRA LO DECIDE HOY LA PUERTA, NO LO GUARDADO ─────────
  //
  // Factura P 0100-00189744 (2026-11-25): guardada "no cierra" por la lectura
  // vieja, con renglones que cierran con las reglas de hoy. Cada fila tomaba
  // `papelNoCierra` del estado guardado, y con eso la ganancia decía "El papel
  // no cierra" y no se proponía ningún costo. La pantalla, aceptar el precio y
  // el cierre leen estos mismos `analizados`: los tres ven el veredicto de hoy.
  const comprobantes = (guardados ?? []).map(conElVeredictoDeHoy);
  // Las filas que se acomodan pueden quedar atadas a un producto del pedido
  // que todavía no estaba atado a ninguna: su `baseId` sale de la línea.
  const productos = new Map(porProductoLocal);
  for (const d of detallesPlanos) {
    if (d.productoLocalId != null && !productos.has(d.productoLocalId)) {
      productos.set(d.productoLocalId, { id: d.productoLocalId, baseId: d.productoBaseId });
    }
  }
  // Con la variación del proveedor: la regla de la menor diferencia la usa para
  // elegir en qué viene cada renglón (Emanuel, 2026-11-07).
  const contextoConVariacion = { ...contexto, variacionNormalPct };
  const analizarTodas = (c, lineas) =>
    analizarLineas({ comprobante: { ...c, lineas }, contexto: contextoConVariacion, detallesPlanos, porProductoLocal: productos, todasLasLineas: c.lineas });

  // El regalo no tiene precio con qué leerse: se lee como el pago de su producto.
  const porPapel = leerElRegaloComoElPago(
    comprobantes.map((c) => ({ ...c, lineas: analizarTodas(c, c.lineas) })),
    { factorDe: (baseId) => contexto.datosPorBase?.get?.(baseId)?.factor_pack ?? null }
  );
  // ── EL MISMO PRODUCTO EN VARIOS PAPELES: UN RENGLÓN, COSTO PROMEDIADO ──
  //
  // Vinos, 2026-11-11: factura y presupuesto de la misma entrega. Cada papel
  // se analiza con SUS cargos (arriba); después los renglones del mismo
  // producto se juntan y pasan otra vez por el mismo análisis con la plata
  // sumada (`juntarElMismoProducto`). La pantalla, aceptar el precio y el
  // cierre ven los mismos `analizados`, así que los tres ven el promedio.
  const juntos = juntarElMismoProducto({
    analizados: porPapel,
    analizarJuntas: (c, linea) =>
      analizarLineas({ comprobante: { ...c, lineas: [linea] }, contexto: contextoConVariacion, detallesPlanos, porProductoLocal: productos, todasLasLineas: [linea] })[0],
  });
  const { juntados } = juntos;
  // ── Y SI ADEMÁS VINO DE REGALO, EL COSTO SE DIVIDE (2026-12-31) ─────────
  //
  // En qué viene ya se decidió con el precio del pago. Los tres ven también
  // este costo: la pantalla lo muestra, aceptar lo escribe y el cierre lo pide.
  const { analizados, sinJuntar } = dividirConElRegalo({ analizados: juntos.analizados, sinJuntar: juntos.sinJuntar, detalles: detallesPlanos, entran });
  const nacidoDeFactura = pedido.nacidoDeFactura === true;
  const crudas = filasDeConciliacion({ comprobantes: analizados, detalles: detallesPlanos, nacidoDeFactura });
  // ── MIENTRAS FALTE LEER UN PAPEL DE LA ENTREGA, NINGÚN COSTO DE UNO SOLO ─
  //
  // Un producto puede estar también en el papel que falta: el costo de los
  // que ya se leyeron no es el de la entrega. Regla de Emanuel (2026-11-11).
  const faltaLeerUnPapel = comprobantes.some((c) => c.estado === "PENDIENTE_LECTURA");
  // El producto que todavía no existe se crea con el costo ya dividido.
  const paraElAlta = new Map(conElRegaloDelProductoNuevo(crudas.grupos.flatMap((g) => g.filas)).map((f) => [f.lineaId, f]));
  const porId = new Map(comprobantes.map((c) => [c.id, c]));
  const conciliacion = {
    ...crudas,
    grupos: crudas.grupos.map((g) => ({
      ...g,
      // Lo que se le paga por este papel: el total impreso, o en un papel sin
      // total la suma de sus productos. De acá lo toman la hoja, el servidor y
      // el chat (`cuentaDelCierre`).
      comprobante: {
        ...g.comprobante,
        totalAPagar: totalAPagarDelComprobante(porId.get(g.comprobante.id)),
        // No cierra contra su total: los dos números, para elegir mirándolos.
        noCierra: losDosTotalesDelPapel(porId.get(g.comprobante.id)),
      },
      filas: g.filas.map(({ lineaId }) => {
        const f = paraElAlta.get(lineaId);
        const junto = juntados.get(f.lineaId);
        return {
          ...f,
          // De qué papeles sale el costo, para que la hoja lo diga.
          ...(junto ? { lineaIds: junto.lineaIds, papeles: junto.papeles, unidadesJuntas: junto.unidades, porUnidadJunto: junto.porUnidad } : {}),
          // Junta, no se corrige el número de UN papel desde acá: cada papel se
          // corrige desde su propia lectura.
          ...(junto ? { correccionDelPapel: null } : {}),
          sinJuntar: sinJuntar.has(f.lineaId),
          faltaLeerUnPapel,
        };
      }),
    })),
  };

  // ── ¿ALGÚN PAPEL SE LEYÓ CORRIDO? ────────────────────────────────────
  //
  // Solo con pedido de verdad: en uno nacido de la factura, lo esperado es lo
  // que dice el mismo papel, y no hay contra qué probar.
  const corrimientos = new Map();
  if (!nacidoDeFactura) {
    for (const c of comprobantes) {
      const cache = new Map();
      const analizarUna = (l) => {
        const clave = JSON.stringify([l.id, l.textoCrudo, l.productoLocalId, l.pedidoDetalleId, NUMEROS_DE_LA_FILA.map((k) => l[k] ?? null)]);
        if (!cache.has(clave)) cache.set(clave, analizarTodas(c, [l])[0]);
        return cache.get(clave);
      };
      const filasDe = (lineas) => {
        const otros = analizados.filter((x) => x.id !== c.id);
        const { grupos } = filasDeConciliacion({
          comprobantes: [...otros, { ...c, lineas: lineas.map(analizarUna) }],
          detalles: detallesPlanos,
          nacidoDeFactura,
        });
        return grupos.find((g) => g.comprobante?.id === c.id)?.filas ?? [];
      };
      corrimientos.set(c.id, revisarCorrimiento({ lineas: c.lineas, filasDe, lineasDelPedido: detallesPlanos, variacionPct: variacionNormalPct }));
    }
  }

  return { pedido, detallesPlanos, comprobantes, analizados, contexto, variacionNormalPct, corrimientos, ...conciliacion };
}

/** Los ids de las líneas que pueden estar corridas, de todos los papeles. */
export function lineasSospechadasDeCorrimiento(conciliacion) {
  return new Set([...(conciliacion?.corrimientos?.values() ?? [])].flatMap((r) => r.sospechosas ?? []));
}

/**
 * Las filas como las recibe la pantalla: con la sospecha de corrimiento, el
 * catálogo movido y la variación del proveedor. Lo usan la ruta de la
 * conciliación, que manda todas, y "✓ Coincide" (`marcar-revisada`), que
 * devuelve solo las del renglón que decidió (2026-12-15): una sola forma.
 */
export function filasParaLaPantalla(conciliacion, filas) {
  const sospechadas = lineasSospechadasDeCorrimiento(conciliacion);
  const variacionNormalPct = conciliacion?.variacionNormalPct;
  return (filas ?? []).map((f) => ({
    ...f,
    corridaSospechada: sospechadas.has(f.lineaId),
    catalogoMovido: elCatalogoSeMovio(f, { variacionPct: variacionNormalPct }),
    // Con la fila, para que la tarjeta y la hoja midan con la misma regla
    // cuánto puede alejarse una estimación de piezas —la del fiambre que viene
    // en kilos— sin pedir motivo.
    variacionNormalPct,
  }));
}

/** Estados del pedido en que se puede acomodar: el que se está recibiendo. */
const SE_ACOMODA_EN = new Set(["ENVIADO"]);

/**
 * ACOMODAR LOS PAPELES LEÍDOS CORRIDOS DE UN PEDIDO, SIN VOLVER A LEERLOS.
 *
 * Lo llaman `recepcion/recalcular` al abrir el pedido y la lectura de un papel
 * al terminar. Escribe solo si `revisarCorrimiento` encontró UN acomodo con el
 * que todo el bloque coincide con el pedido; si no, no toca nada y la pantalla
 * avisa. No se toca un papel confirmado ni uno con algún costo ya escrito.
 *
 * Los números se mueven de fila y el nombre y el vínculo de cada fila se
 * quedan, que es lo que la persona y los alias ya decidieron. La fila que no se
 * mandó pasa a llevar los números que el lector dejó sin nombre, atada al
 * producto del pedido con el que coinciden. Cada fila tocada guarda en
 * `acomodo` qué tenía antes: el hecho de que se acomodó no se pierde.
 *
 * @returns `[{ comprobanteId, desde, hasta, sentido }]`, lo que se acomodó
 */
export async function acomodarFilasCorridas(prisma, { grupoId, localId, pedidoId }) {
  const conciliacion = await cargarConciliacion(prisma, { grupoId, localId, pedidoId });
  if (!conciliacion || !SE_ACOMODA_EN.has(conciliacion.pedido.estado)) return [];
  const hechos = [];
  for (const c of conciliacion.comprobantes) {
    const r = conciliacion.corrimientos.get(c.id);
    // Ni un papel donde una persona ya corrigió algo a mano: lo que tocó manda,
    // y acomodar las filas encima movería sus números a otra fila.
    if (
      !r?.acomodo ||
      c.confirmadoEn != null ||
      c.lineas.some((l) => l.costoEscrito || l.corregidoAManoEn != null || l.noVino === true) ||
      // Ni uno con un renglón dividido: el acomodo mueve números entre filas
      // VECINAS por posición, y las partes van al final, fuera del orden del
      // papel. Movería números de una fila del papel a una parte.
      papelConDivision(c.lineas)
    ) continue;
    const { desde, hasta, sentido, lineas, sinNumeros, textoQueSeFue } = r.acomodo;
    const en = new Date().toISOString();
    await prisma.$transaction(async (tx) => {
      for (let k = desde; k <= hasta; k++) {
        const antes = c.lineas[k];
        const despues = lineas[k];
        const numeros = Object.fromEntries(NUMEROS_DE_LA_FILA.map((campo) => [campo, despues[campo]]));
        await tx.comprobanteLinea.update({
          where: { id: antes.id },
          data: {
            ...numeros,
            ...DECISIONES_SOBRE_LOS_NUMEROS,
            ...(k === sinNumeros
              ? {
                  textoCrudo: despues.textoCrudo,
                  codigoProveedor: null,
                  productoLocalId: despues.productoLocalId,
                  pedidoDetalleId: despues.pedidoDetalleId,
                }
              : {}),
            acomodo: {
              en,
              motivo: "PAPEL_LEIDO_CORRIDO",
              sentido,
              // Lo que el lector había dejado en esta fila.
              textoLeido: antes.textoCrudo,
              numerosLeidos: Object.fromEntries(NUMEROS_DE_LA_FILA.map((campo) => [campo, antes[campo] == null ? null : String(antes[campo])])),
              ...(k === sinNumeros ? { nombreDelPedido: true, textoQueSeFue } : {}),
            },
          },
        });
      }
    });
    hechos.push({ comprobanteId: c.id, desde: c.lineas[desde].orden, hasta: c.lineas[hasta].orden, sentido });
  }
  return hechos;
}
