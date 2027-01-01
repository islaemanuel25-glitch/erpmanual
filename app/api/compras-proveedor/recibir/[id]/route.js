// app/api/compras-proveedor/recibir/[id]/route.js
import { NextRequest, NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { kilosEstimados } from "@/lib/compras-proveedor/calculoPedido";
import { costoLineaAMaestro, actualizarCostoRealProducto, precargarCostoReal, conSuUbicacion } from "@/lib/compras-proveedor/costoMaestro";
import { localPropietarioDelCosto, puedeEditarCosto } from "@/lib/productos/propiedadCosto";
import { filaNuevaDeUbicacion } from "@/lib/precios/reglaDeLaUbicacion";
import { comoViene, escalaDelCosto } from "@/lib/unidades/reglaDeUnidades";
import { esFiambreFijoEnUbicacion, elDepositoCuentaPorKilo, seMideEnKilos, seRecibeEnKilos, sueltosParaCongelar, toUnidades } from "@/lib/conversiones/stock";
import { kilosQueFacturaElRenglon } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import { esRenglonDeCambio } from "@/lib/compras-proveedor/comprobante/lector/lecturaInterpretada";
import { QUE_TRAER_DE_CADA_HOJA } from "@/lib/compras-proveedor/comprobante/fusionarHojas";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { costoElegidoPuedeEntrar, leerCostosElegidos } from "@/lib/compras-proveedor/recepcion/costoElegido";
import { renglonesSinProductoDelMcp } from "@/lib/compras-proveedor/comprobante/lecturaDesdeDatos";
import { renglonesDeSurtidoSinDividir } from "@/lib/compras-proveedor/comprobante/surtido";
import { conElVeredictoDeHoy } from "@/lib/compras-proveedor/comprobante/lecturaGuardada";
import {
  detallesQueSoloTraenCambios,
  fiambreAlCerrar,
  papelQueNoCierra,
  sinMovimientoDeLosCambios,
} from "@/lib/compras-proveedor/cierreDeRecepcion";
import {
  clasificarDiferenciaCosto,
  decidirEscrituraDeCosto,
  cantidadesNegativas,
} from "@/lib/compras-proveedor/fronteraCosto";
import { esComboBase } from "@/lib/combos/guards";
import { tomarFichas } from "@/lib/productos/tomarProductos";
import { unidadFisicaDelIngreso } from "@/lib/compras-proveedor/stockIngresado";
import { unidadesFisicasDe } from "@/lib/transferencias/recepcion";
import { laCantidadCuadraDeLaFila } from "@/lib/compras-proveedor/laCantidadCuadraConElPrecio";
import { cargarConciliacion } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { aceptadoQueNoEntraria, costoMaestroDeLaLectura, filasDelPapelPorDetalle, loQueEntraEnElCierre } from "@/lib/compras-proveedor/lecturaDelCierre";
import { pedidoEnAlcance, ownerLocalIdDePedido } from "@/lib/compras/scope";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { ErrorParaLaPersona, esParaLaPersona } from "@/lib/compras-proveedor/errorParaLaPersona";
import { formatearMoneda } from "@/lib/moneda";
import { textoNumero } from "@/lib/stock/control/controlStock";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { aCentavos } from "@/lib/compras-proveedor/comprobante/impuestos";
import {
  DECISION_DE_PRECIO,
  mismoCatalogoQueAlDecidir,
  mismoPrecio,
} from "@/lib/compras-proveedor/decisionDePrecio";
import {
  decisionDeCostoSugerida,
  textoDeLaDiferencia,
  VARIACION_POR_DEFECTO,
} from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import {
  planDelPagoInicial,
  resolverTotalDelCierre,
  estadoSacaPlata,
  importeSinPapelCentavos,
} from "@/lib/compras-proveedor/pagoDelCierre";
import { cuentaDelCierre } from "@/lib/compras-proveedor/cuentaDelCierre";
import { importeDeLoQueEntra, precioDeCompraDeLaLinea, precioEnLaLinea } from "@/lib/compras-proveedor/precioDeCompra";
import { errorPagadoDeMas, loYaPagadoAlRecibir } from "@/lib/compras-proveedor/compraPorCargar";
import { PERMISO_REGISTRAR_PAGOS, PERMISO_VER_FINANZAS, leerFechaOpcional } from "@/lib/finanzas/pagosProveedores";
import { urlDeCuentaPorPagar } from "@/lib/finanzas/contextoFinanzas";
import { crearNotificacion } from "@/lib/notificaciones/crearNotificacion";
import { getStore } from "@/lib/auditoria/contexto";
import { escribirOperacionPendiente, precargarAntes } from "@/lib/auditoria/interceptor";
import {
  EleccionRechazada,
  aceptarPreciosEnLote,
  costoComoLoMandaLaPantalla,
  leerDecisionesDePrecio,
} from "@/lib/compras-proveedor/comprobante/aceptarPrecioServer";
import { OPCIONES_TX_CIERRE_CON_PRECIOS } from "@/lib/compras-proveedor/recepcion/cierreConPrecios";
import { ensayarElCierre } from "@/lib/compras-proveedor/recepcion/ensayoDelCierre";
import {
  CODIGO_SALDO_SIN_CONFIRMAR,
  TIPO_NOTIFICACION_SALDO,
  confirmaElSaldo,
  esPagoParcial,
  saldoAlRecibir,
  textoDeLaNotificacion,
  textoDelAviso,
} from "@/lib/compras-proveedor/saldoAlRecibir";
import {
  ERROR_OPERAR_EN_LA_UBICACION_DE_LA_DEUDA,
  ERROR_ORIGEN_DE_OTRA_UBICACION,
  ErrorPagoProveedor,
  SELECT_CUENTA,
  crearCuentaPorPagarDesdeCompra,
  serializarCuenta,
} from "@/lib/finanzas/pagosProveedoresServer";

/** Otro envío ya cerró este pedido mientras éste esperaba el lock. */
class CierreYaHecho extends Error {}

/**
 * LO QUE CONTESTA EL CIERRE, haya escrito o no.
 *
 * Es la misma forma para el cierre nuevo y para el reintento: el pedido como
 * quedó y su cuenta por pagar con total, pagado, saldo y estado —de
 * `serializarCuenta`, la misma de Finanzas—. Si el pedido no terminó RECIBIDO
 * —lo anularon mientras tanto—, no es un reintento y se dice.
 */
async function respuestaDelCierre(pedidoId, { repetido = false, decisionesDeCosto = [] } = {}, db = prisma) {
  const updated = await db.pedidoProveedor.findUnique({
    where: { id: pedidoId },
    include: {
      proveedor: { select: { id: true, nombre: true } },
      deposito: { select: { id: true, nombre: true } },
      cuentaPorPagar: { select: SELECT_CUENTA },
      compraConSaldo: { select: { id: true } },
      detalles: {
        include: {
          producto: {
            include: {
              base: { select: { id: true, nombre: true, sku: true, modoCompraProveedor: true } },
            },
          },
        },
      },
    },
  });
  if (updated?.estado !== "RECIBIDO") {
    return NextResponse.json(
      { ok: false, error: `El pedido no se pudo cerrar: está ${updated?.estado || "sin estado"}.` },
      { status: 409 }
    );
  }
  const { cuentaPorPagar, compraConSaldo, ...item } = updated;
  const cuenta = cuentaPorPagar ? serializarCuenta(cuentaPorPagar) : null;
  // La fila de la operación del chat que este cierre escribió, para que la
  // herramienta la devuelva (`escribirOperacionPendiente`).
  const operacion = getStore()?.operacionPendiente ? getStore()?.bitacoraOperacionId ?? null : null;
  return NextResponse.json({
    ok: true,
    repetido,
    item,
    cuentaPorPagar: cuenta,
    pagoParcial: esPagoParcial({ compraConSaldo, cuenta }),
    decisionesDeCosto,
    ...(operacion ? { operacion } : {}),
  });
}

// Resuelve el ProductoLocal DESTINO (de la ubicación dueña del pedido) para una
// línea. Para el depósito es el mismo que ya trae la línea. Para un local, busca
// —o crea, siguiendo al depósito (`filaNuevaDeUbicacion`)— el ProductoLocal de ese
// local para la misma base, de modo que el stock entre en el local y no en el
// depósito. No lee la base: las ubicaciones de cada producto ya están en `precarga`,
// y la que crea se anota ahí, para que otra línea del mismo producto la encuentre.
async function resolverProductoLocalDestino(tx, ownerLocalId, depositoId, det, precarga) {
  if (Number(ownerLocalId) === Number(depositoId)) return det.productoLocalId;
  const { base: ficha, ubicaciones } = precarga.get(det.productoLocalId);
  const existing = ubicaciones.find((u) => u.localId === Number(ownerLocalId));
  if (existing) return conSuUbicacion(precarga, det.productoLocalId, existing);
  const duenoLocalId = localPropietarioDelCosto(ficha.creadoEnLocalId, depositoId);
  const data = filaNuevaDeUbicacion({
    ficha,
    localId: ownerLocalId,
    duenoLocalId,
    duena: ubicaciones.find((u) => u.localId === duenoLocalId) ?? null,
  });
  const created = await tx.productoLocal.create({ data, select: { id: true } });
  return conSuUbicacion(precarga, det.productoLocalId, { ...data, id: created.id });
}

// ── LAS ELECCIONES DE PRECIO, EN LA MISMA TRANSACCIÓN QUE EL CIERRE ────────
// (2026-12-10)
//
// `decisionesDePrecio` lo manda solo confirmar_recepcion del MCP: las
// elecciones de costo de cada renglón —aceptar el del papel o dejar el del
// ERP— que la pantalla guarda una por una con `aceptar-precio` antes de
// cerrar. Llamar a esa ruta 300 veces tardaba 143 s y, como cada una era su
// propia transacción, un corte a mitad dejaba la hoja medio marcada. Con el
// campo, las elecciones se guardan en lote (`aceptarPreciosEnLote`, con los
// controles de esa misma ruta) y el cierre corre después, todo adentro de UNA
// transacción con su tope (`OPCIONES_TX_CIERRE_CON_PRECIOS`): o entra todo o
// no entra nada. Sin el campo —la pantalla— el cierre es el de siempre, con
// su propia transacción y el mismo tope.
export async function POST(req, contexto) {
  const crudo = await req.clone().json().catch(() => ({}));
  const conElecciones = crudo?.decisionesDePrecio !== undefined && crudo?.decisionesDePrecio !== null;
  const cerrar = (db) => (conElecciones ? cerrarConLasElecciones(req, contexto, crudo, db) : cerrarLaRecepcion(db, req, contexto));
  // `ensayo: true` (2026-12-15): el mismo cierre, que vuelve atrás. Es lo que
  // corre la previsualización del chat. Ver `ensayoDelCierre.js`.
  if (crudo?.ensayo === true) return ensayarElCierre(prisma, cerrar, conLaTransaccion);
  return cerrar(prisma);
}

/**
 * El cierre de la recepción. `prisma` es el cliente con el que lee y escribe:
 * el de siempre para la pantalla, o la transacción de las elecciones de
 * precio envuelta por `conLaTransaccion` (sus `$transaction` corren adentro).
 */
async function cerrarLaRecepcion(prisma, req, { params }) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) {
      return NextResponse.json(
        { ok: false, error: ctx.error },
        { status: ctx.status }
      );
    }

    const { grupoId, localId, session } = ctx;

    const perm = checkPerm(session, "compras.crear");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { id } = await params;
    const pedidoId = Number(id);

    if (!pedidoId) {
      return NextResponse.json(
        { ok: false, error: "id requerido" },
        { status: 400 }
      );
    }

    const pedido = await prisma.pedidoProveedor.findUnique({
      where: { id: pedidoId },
      include: {
        // Para poder nombrarlo cuando el cierre frena por una diferencia de
        // precio: "Paty cobra X y tu precio es Y" dice más que "el proveedor".
        proveedor: { select: { id: true, nombre: true } },
        detalles: {
          // En el orden en que se cargaron: con un producto en dos renglones,
          // el costo que queda es el del último. Sin orden, el que Postgres
          // devolviera último.
          orderBy: { id: "asc" },
          include: {
            producto: {
              include: {
                base: {
                  select: {
                    id: true,
                    // El NOMBRE no es decoración: sin él, el mensaje que frena
                    // el cierre dice "Un producto" y no hay forma de saber cuál
                    // abrir. Fue exactamente lo que pasó el 2026-09-22.
                    nombre: true,
                    es_combo: true,
                    factor_pack: true,
                    modoCompraProveedor: true,
                    modoVentaDeposito: true,
                    unidad_medida: true,
                    pesoReferenciaKg: true,
                    pesoEsFijo: true,
                    pesoPromedioKg: true,
                    actualizaPromedioPorRecepcion: true,
                    // Tercer nivel de empaque: cuántos sueltos entran por unidad.
                    sueltos_por_unidad: true,
                    // EL COSTO MAESTRO DE HOY. Lo leen tres defensas del cierre
                    // —la escala de la regla única (`escalaDelCosto`), el freno por la
                    // variación del proveedor y la frontera— y faltaba acá:
                    // las tres recibían `undefined`, comparaban contra cero y
                    // no frenaban nunca. Medido contra Postgres el 2026-09-25:
                    // 1.000 → 30.000 cerraba y se escribía, y la Hamburguesa
                    // x30 volvía a pasar de $61.703 a $1.851.090.
                    precio_costo: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!pedido || pedido.grupoId !== grupoId) {
      return NextResponse.json(
        { ok: false, error: "Pedido no encontrado" },
        { status: 404 }
      );
    }
    // Escritura sobre pedido de otra ubicación del mismo grupo → 403.
    if (!pedidoEnAlcance(pedido, { grupoId, localId })) {
      return NextResponse.json(
        { ok: false, error: "Pedido fuera de tu alcance" },
        { status: 403 }
      );
    }

    // ── EL MISMO CIERRE, OTRA VEZ ─────────────────────────────────────────
    //
    // Doble toque, reintento o respuesta perdida: el pedido ya está RECIBIDO
    // porque el primer envío terminó. No se vuelve a cerrar nada —ni stock, ni
    // cuenta, ni pago—: se devuelve lo que quedó, marcado `repetido`. Quien
    // reintenta necesita saber cómo terminó, no un "estado inválido".
    if (pedido.estado === "RECIBIDO") {
      return respuestaDelCierre(pedidoId, { repetido: true }, prisma);
    }

    // Solo ENVIADO → RECIBIDO
    if (pedido.estado !== "ENVIADO") {
      return NextResponse.json(
        {
          ok: false,
          error: `Solo se puede recibir un pedido en estado ENVIADO. Estado actual: ${pedido.estado}`,
        },
        { status: 400 }
      );
    }

    // Leer cantidades recibidas del body (opcional — si no vienen, usa cantidad pedida)
    const body = await req.json().catch(() => ({}));
    const recibidos = body.recibidos || {}; // { detalleId: cantidadRecibida }
    const kgRecibidosMap = body.kgRecibidos || {}; // { detalleId: kgReales }
    // ── LO QUE LA HOJA DE CORREGIR AGREGA AL CONTEO ─────────────────────
    //
    // `sueltas` son unidades sueltas además de los bultos enteros, y `motivos`
    // es por qué la cantidad no coincide. Los dos llegan como mapas por
    // detalle, igual que las cantidades, y se escriben en la misma pasada: son
    // parte del mismo conteo y separarlos dejaría una recepción guardada a
    // medias si una de las dos escrituras fallara.
    const sueltasMap = body.sueltas || {}; // { detalleId: unidadesSueltas }
    // Las unidades que la hoja mostró en "Entra al stock", por línea. Gana
    // sobre deducir la escala acá: ver el comentario en el cálculo del
    // incremento.
    const fisicasMap = body.fisicas || {}; // { detalleId: unidadesFisicas }
    const motivosMap = body.motivos || {}; // { detalleId: { principal, detalle } }

    // ── LA FRONTERA ENTRE RECIBIR Y ESCRIBIR EL COSTO ────────────────────
    //
    // Hasta el 2026-08-11 recibir escribía el costo maestro de TODAS las
    // líneas, sin excepción. Estas dos listas permiten separar las decisiones:
    // la mercadería entra igual, el costo se toca o no.
    //
    // AMBAS SON OPCIONALES Y VACÍAS POR DEFECTO, así que un cliente que no las
    // mande —la pantalla de compras de hoy— se comporta exactamente como antes.
    // Es a propósito: este cambio no puede alterar lo que ya funciona.
    const costosExcluidos = new Set(
      (Array.isArray(body.costosExcluidos) ? body.costosExcluidos : []).map(Number).filter(Number.isFinite)
    );
    const costosAceptados = new Set(
      (Array.isArray(body.costosAceptados) ? body.costosAceptados : []).map(Number).filter(Number.isFinite)
    );
    // ── UN COSTO ESCRITO A MANO (2026-12-10) ─────────────────────────────
    //
    // `{ pedidoDetalleId: costoMaestro }`. Lo manda `confirmar_recepcion` del
    // MCP cuando la persona dice un monto que no es ni el del papel ni el del
    // ERP; la pantalla no lo manda, así que sin él todo sigue igual. Ver
    // `lib/compras-proveedor/recepcion/costoElegido.js`.
    const { elegidos: costosElegidos, malos: costosElegidosMalos } = leerCostosElegidos(body.costosElegidos);
    if (costosElegidosMalos.length) {
      return NextResponse.json(
        { ok: false, error: `Hay costos elegidos que no son un número mayor que cero (detalle del pedido ${costosElegidosMalos.join(", ")}). No entró nada.` },
        { status: 400 }
      );
    }

    // ── LO QUE LLEGÓ SIN NINGÚN PAPEL ────────────────────────────────────
    //
    // Mauro, 2026-10-26. La pantalla dice cuáles de las que no están en ninguna
    // boleta llegaron igual, y vale SOLO si la línea lo tiene guardado: la
    // elección se escribe en `llegoSinPapel` al tocar el botón, así que un id
    // que viaje sin eso no cuenta. Entran al costo del ERP: ningún costo
    // maestro se escribe desde ellas, y suman al total a pagar.
    const pedidosSinPapel = new Set(
      (Array.isArray(body.llegaronSinPapel) ? body.llegaronSinPapel : []).map(Number).filter(Number.isFinite)
    );
    const llegaronSinPapel = pedido.detalles.filter(
      (d) => d.llegoSinPapel === true && pedidosSinPapel.has(d.id)
    );
    for (const d of llegaronSinPapel) {
      costosExcluidos.add(d.id);
      costosAceptados.delete(d.id);
      costosElegidos.delete(d.id);
    }

    // ── UN CAMBIO DE MERCADERÍA NO MUEVE STOCK NI COSTO (2026-11-25) ──────
    //
    // Las líneas del pedido que solo traen renglones de cambio —CUNNINGTON
    // 0,001 de la factura P 0100-00189744— quedan en cero y sin costo, digan
    // lo que digan los mapas del cuerpo. Antes de cualquier control de
    // cantidades: un −0,001 contado no puede frenar el cierre por negativo.
    const renglonesVinculados = await prisma.comprobanteLinea.findMany({
      where: {
        comprobante: { pedidoId, grupoId, estado: { not: "ANULADO" } },
        pedidoDetalleId: { not: null },
        noVino: false,
        // El original de un renglón dividido no trae nada: lo traen sus partes.
        ...RENGLON_VIGENTE,
      },
      select: {
        pedidoDetalleId: true,
        cantidad: true,
        netoUnitario: true,
        subtotalImpreso: true,
        subtotalCorregido: true,
        costoFinalRenglon: true,
        tipoRenglon: true,
      },
    });
    sinMovimientoDeLosCambios({
      detalles: detallesQueSoloTraenCambios(renglonesVinculados),
      recibidos,
      kgRecibidos: kgRecibidosMap,
      sueltas: sueltasMap,
      fisicas: fisicasMap,
      costosExcluidos,
      costosAceptados,
      llegaronSinPapel: new Set(llegaronSinPapel.map((d) => d.id)),
    });
    const decisionesDeCosto = []; // para informar qué se escribió y qué no

    // ── LOS UMBRALES, Y QUIÉN GOBIERNA A QUIÉN ───────────────────────────
    //
    // Los dos números entran por el cuerpo del pedido y tienen su default en
    // UNA sola constante (lib/compras-proveedor/fronteraCosto.js). Dónde se
    // guardan —por proveedor, global o por comprobante— todavía no está
    // decidido; cuando se decida, el que los lea se los pasa acá.
    const umbralesDeCosto = {
      revisarPct: body.umbralRevisarPct,
      sospechaBajaPct: body.umbralSospechaBajaPct,
    };

    // La regla de umbrales SOLO gobierna si el cliente la pide. Es deliberado:
    // la pantalla de compras de hoy no tiene forma de aceptar una línea marcada,
    // así que si los umbrales rigieran de entrada, esa pantalla dejaría de
    // escribir costos por encima del 5 % y nadie tendría cómo autorizarlos.
    //
    // La exclusión explícita, en cambio, SIEMPRE se respeta: si alguien se tomó
    // el trabajo de listar una línea, es una intención, no un default.
    const fronteraCostoActiva = body.fronteraCostoActiva === true;

    // ── NEGATIVOS: se frena, no se convierte en cero ─────────────────────
    //
    // `toUnidades` devuelve 0 ante una cantidad negativa, sin error y sin aviso
    // (lib/conversiones/stock.js:23). Con un remito interno eso no pasaba; con
    // una factura sí, en cuanto aparezca una nota de crédito o una devolución.
    // NO se toca `toUnidades` en esta tanda: todavía no está decidido si las
    // notas de crédito entran por acá, y cambiarla toca transferencias y stock.
    // Hasta que se decida, frenar es la respuesta honesta.
    const negativos = cantidadesNegativas(
      Object.entries(recibidos).map(([id, cantidad]) => ({ id: Number(id), cantidad }))
    );
    if (negativos.hay) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Hay productos con cantidad negativa. Este módulo todavía no acepta notas de crédito ni devoluciones: " +
            "convertirlas en cero perdería el dato sin avisar, así que se frena.",
          detallesConNegativo: negativos.ids,
        },
        { status: 400 }
      );
    }

    // --- Factura (opcionales) ---
    // totalFactura se computa en la transacción desde cantRecibida * precioCosto,
    // y es un CONTROL interno. `totalReal` ya no viene suelto del cliente: es la
    // deuda con el proveedor y se resuelve abajo, con el pago.
    let nroFactura = null;
    let fechaFactura = null;

    if (body.nroFactura !== undefined && body.nroFactura !== null) {
      const nf = String(body.nroFactura).trim();
      nroFactura = nf || null;
    }

    if (body.fechaFactura !== undefined && body.fechaFactura !== "" && body.fechaFactura !== null) {
      const ff = new Date(body.fechaFactura);
      if (isNaN(ff.getTime())) {
        return NextResponse.json(
          { ok: false, error: "fechaFactura inválida" },
          { status: 400 }
        );
      }
      fechaFactura = ff;
    }

    // ── LO QUE NO SIRVE SE DICE CON EL NOMBRE DEL PRODUCTO ────────────────
    //
    // Arcor, 2026-10-27: el cierre frenó con "cantidad debe ser un entero >= 0
    // (detalleId: 3270)". Un número de línea no le dice a nadie qué abrir: el
    // texto nombra el producto como se ve en la pantalla y dice qué tiene mal.
    const nombreDeLinea = (detId) =>
      pedido.detalles.find((d) => String(d.id) === String(detId))?.producto?.base?.nombre || "Un producto";
    const frenar = (texto) => NextResponse.json({ ok: false, error: texto }, { status: 400 });

    // --- Costos editados por ítem (opcionales) ---
    const costosMap = body.costos || {}; // { detalleId: precioCosto }

    for (const [detId, costo] of Object.entries(costosMap)) {
      if (costo === "" || costo === null) continue;
      const c = Number(costo);
      if (!Number.isFinite(c) || c < 0) {
        return frenar(`${nombreDeLinea(detId)}: el costo tiene que ser un número, cero o más.`);
      }
    }

    // Cantidades recibidas: enteras, porque son bultos o unidades. Lo que no
    // completa un bulto viaja aparte, como sueltas (`sueltasDelCierre`). No se
    // redondea acá: redondear sería entrar al stock algo que nadie dijo.
    for (const [detId, cant] of Object.entries(recibidos)) {
      const c = Number(cant);
      if (!Number.isFinite(c) || c < 0) {
        return frenar(`${nombreDeLinea(detId)}: la cantidad recibida no es un número válido.`);
      }
      // Lo que solo se puede recibir en kilos —por kilo, sin peso por pieza ni
      // factor— trae kilos: con decimales (`seRecibeEnKilos`, la #1074).
      const baseDeLinea = pedido.detalles.find((d) => String(d.id) === String(detId))?.producto?.base;
      if (!Number.isInteger(c) && !seRecibeEnKilos(baseDeLinea)) {
        return frenar(
          `${nombreDeLinea(detId)}: la cantidad recibida es ${textoNumero(c)}, con decimales, y se ` +
            `recibe en bultos o unidades enteras. Abrí Corregir y cargá los bultos enteros y, aparte, ` +
            `las unidades sueltas.`
        );
      }
      // La línea del pedido guarda lo recibido con dos decimales: un tercero
      // entraría al stock y no a la línea. Se dice en vez de redondear.
      if (!Number.isInteger(Math.round(c * 1000) / 10)) {
        return frenar(
          `${nombreDeLinea(detId)}: la cantidad recibida es ${textoNumero(c)} kg, y los kilos se reciben ` +
            `con hasta dos decimales (de a 10 gramos).`
        );
      }
    }

    for (const [detId, sueltas] of Object.entries(sueltasMap)) {
      if (sueltas === "" || sueltas === null || sueltas === undefined) continue;
      const sv = Number(sueltas);
      if (!Number.isInteger(sv) || sv < 0) {
        return frenar(`${nombreDeLinea(detId)}: las unidades sueltas tienen que ser un número entero, cero o más.`);
      }
    }

    for (const [detId, kg] of Object.entries(kgRecibidosMap)) {
      const k = Number(kg);
      if (!Number.isFinite(k) || k < 0) {
        return frenar(`${nombreDeLinea(detId)}: los kilos recibidos tienen que ser un número, cero o más.`);
      }
    }

    // El stock entra en la UBICACIÓN DUEÑA del pedido (creadoEnLocalId), fijada
    // desde el contexto al crear — NO se toma del body ni cambia en la recepción.
    // Para el depósito coincide con depositoId (caso normal).
    //
    // Y ES TAMBIÉN DE QUIÉN ES EL GASTO: la deuda con el proveedor nace a nombre
    // de esta misma ubicación, sin que el cliente la mande.
    const ownerLocalId = ownerLocalIdDePedido(pedido);

    // ── EL PAGO AL PROVEEDOR: TODO SE DECIDE ANTES DE ESCRIBIR NADA ─────────
    //
    // La deuda, el pago inicial, el permiso y el origen del dinero se validan
    // acá, antes de abrir la transacción. Lo que solo se puede comprobar
    // escribiendo —que el turno siga abierto al tomar su lock— lo comprueba
    // `registrarPagoProveedor` adentro, y si falla la transacción entera vuelve
    // atrás: no queda stock, ni compra cerrada, ni cuenta, ni retiro.
    const pagoAlProveedor = body.pagoAlProveedor || {};
    const estadoDelPago = pagoAlProveedor.estado;

    // ── UNA COMPRA POR CARGAR YA VIENE PAGADA DESDE LA CAJA ────────────────
    //
    // "Pagar" del POS dejó la cuenta con su pago en efectivo antes de que la
    // mercadería se recibiera. Lo pagado cuenta: lo que se paga ahora es lo que
    // falta, y si ya está todo, "Pagada" no saca plata otra vez.
    const cuentaPrevia = await prisma.cuentaPorPagarProveedor.findUnique({
      where: { pedidoProveedorId: pedidoId },
      select: { id: true, pagos: { where: { anuladoEn: null }, select: { monto: true } } },
    });
    const yaPagadoCentavos = cuentaPrevia
      ? loYaPagadoAlRecibir({ totalCentavos: 0, pagos: cuentaPrevia.pagos }).yaPagadoCentavos
      : 0;

    // Sacar plata es escritura financiera y pide su permiso; dejarla PENDIENTE
    // no saca nada —solo nace la obligación que la compra ya generó— y alcanza
    // con el de Compras. Se chequea antes que todo lo demás del pago: sin
    // permiso no hace falta ni leer las facturas. Una compra ya pagada desde la
    // caja que se deja "Pagada" tampoco saca nada: eso lo decide el plan, abajo.
    if (estadoSacaPlata(estadoDelPago) && !cuentaPrevia) {
      const permPago = checkPerm(session, PERMISO_REGISTRAR_PAGOS);
      if (!permPago.ok) {
        return NextResponse.json({ ok: false, error: permPago.error }, { status: permPago.status });
      }
    }

    // LA DEUDA ES LO QUE FACTURA EL PROVEEDOR. Los comprobantes son los mismos
    // que muestra la conciliación: los de este pedido y este grupo, sin los
    // anulados.
    const facturasGuardadas = await prisma.comprobanteProveedor.findMany({
      where: { grupoId, pedidoId, estado: { not: "ANULADO" } },
      select: {
        // Lo que la puerta necesita para decidir HOY si el papel cierra
        // (`veredictoDeLoGuardado`), con los renglones enteros. De ellos sale
        // también lo que se le paga a un papel sin total: la suma de sus
        // productos (`totalAPagarDelComprobante`).
        ...QUE_TRAER_DE_CADA_HOJA,
        explicacionLeida: true,
        diferenciaCentavos: true,
        // Sin el original de un renglón dividido: sus partes ya suman lo mismo,
        // y con él el papel daría "no cierra" y pagaría de más.
        lineas: { where: RENGLON_VIGENTE, orderBy: { orden: "asc" } },
      },
    });
    // ── EL VEREDICTO ES EL DE HOY, NO EL GUARDADO (2026-11-25) ─────────────
    //
    // Factura P 0100-00189744: guardada "no cierra" con renglones que cierran
    // con las reglas de hoy. El cierre leía el estado guardado y no escribía
    // ningún costo. Se recalcula con la misma puerta que la lectura.
    const facturasDelPedido = facturasGuardadas.map(conElVeredictoDeHoy);

    // ── UNA FACTURA DEL MCP NO SE CIERRA CON RENGLONES SIN PRODUCTO ───────
    //
    // La preparó la IA del cliente y nadie la recorrió en la hoja: un renglón
    // sin producto acá sería mercadería pagada que no entra al stock
    // (`renglonesSinProductoDelMcp`). Se vincula o se crea en la recepción, o
    // se marca que no vino.
    // ── NI CON UN SURTIDO SIN DIVIDIR, VENGA DE DONDE VENGA EL PAPEL ───────
    //
    // "Skyy saborizados" no es ninguna variedad: hasta que se divide no tiene
    // a qué producto entrar (`renglonesDeSurtidoSinDividir`). Va antes que el
    // de arriba porque dice qué hacer con ese renglón: dividirlo, no vincularlo.
    const surtidosDelProveedor = pedido.proveedorId
      ? await prisma.codigoProveedorSurtido.findMany({
          where: { grupoId, proveedorId: pedido.proveedorId },
          select: { id: true, codigoInterno: true, descripcionNormalizada: true },
        })
      : [];
    const surtidosSinDividir = renglonesDeSurtidoSinDividir({ facturas: facturasGuardadas, surtidos: surtidosDelProveedor });
    if (surtidosSinDividir.length) {
      const nombres = surtidosSinDividir.map((r) => `«${r.descripcion ?? "sin descripción"}»`).join(", ");
      const texto =
        `En la factura, ${nombres} ${surtidosSinDividir.length === 1 ? "trae" : "traen"} varios productos juntos. ` +
        "Tocá «Dividir renglón» y repartilo entre los productos que llegaron antes de confirmar.";
      return NextResponse.json(
        { ok: false, error: texto, queHacer: texto, surtidosSinDividir },
        { status: 409 }
      );
    }

    const sinProductoDelMcp = renglonesSinProductoDelMcp(facturasGuardadas);
    if (sinProductoDelMcp.length) {
      const nombres = sinProductoDelMcp.map((r) => `${r.orden}. ${r.descripcion ?? "sin descripción"}`).join("; ");
      const texto =
        `La factura que se preparó desde el chat tiene ${sinProductoDelMcp.length === 1 ? "un renglón" : `${sinProductoDelMcp.length} renglones`} ` +
        `sin producto: ${nombres}. Vinculalos o crealos desde la recepción, o marcá que no vinieron, antes de confirmar.`;
      return NextResponse.json(
        { ok: false, error: texto, queHacer: texto, renglonesSinProducto: sinProductoDelMcp },
        { status: 409 }
      );
    }

    // ── CON UN PAPEL QUE NO CIERRA SE RECIBE IGUAL, SIN TOCAR COSTOS ──────
    //
    // Regla de Emanuel (Secco #256): siempre se tiene que poder recibir. Los
    // precios salen de una lectura que no se pudo verificar, así que ninguno
    // llega al catálogo —"dejar el que tenía" en cada renglón, gane lo que
    // gane lo que mande la pantalla— y el pedido queda marcado para la segunda
    // revisión. Ver `papelQueNoCierra`.
    const sinCerrar = papelQueNoCierra(facturasDelPedido);
    if (sinCerrar.noCierra) {
      for (const det of pedido.detalles) {
        costosExcluidos.add(det.id);
        costosAceptados.delete(det.id);
      }
    }
    // ── LA LECTURA DE CADA RENGLÓN: LA DE CORREGIR ───────────────────────
    //
    // La misma conciliación que dibuja la pantalla, con la lectura que
    // decidió `analizarPrecioDeLinea` en cada fila. El aviso de escala y el
    // costo maestro salen de acá; el cierre no vuelve a calcular la escala de
    // un renglón por su cuenta (Emanuel, 2026-11-07). Ver `lecturaDelCierre.js`.
    //
    // Con lo que se está recibiendo AHORA: el regalo que divide el costo es el
    // que entra, no el que estaba contado de antes (`costoConRegalo.js`).
    const entran = loQueEntraEnElCierre({ detalles: pedido.detalles, recibidos, sueltas: sueltasMap, fisicas: fisicasMap, kgRecibidos: kgRecibidosMap });
    const conciliacion = await cargarConciliacion(prisma, { grupoId, localId, pedidoId, entran });
    const filasDelPapel = filasDelPapelPorDetalle(conciliacion);
    // ── EL TOTAL, CALCULADO ACÁ DE NUEVO ─────────────────────────────────
    //
    // La misma cuenta que mostró la pantalla (`cuentaDelCierre`), con lo que se
    // está recibiendo. Si el calculado que vino no es éste, no se recibe.
    const loQueSePaga = cuentaDelCierre({
      grupos: conciliacion.grupos,
      sinComprobante: conciliacion.sinComprobante,
      entra: { recibidos, sueltas: sueltasMap, fisicas: fisicasMap, kgRecibidos: kgRecibidosMap },
      marcadas: llegaronSinPapel.map((d) => d.id),
      // Lo que llegó sin papel, con lo que entra y al costo de su línea.
      sinPapelCentavos: importeSinPapelCentavos(
        llegaronSinPapel.map((d) => ({ cantidad: recibidos[d.id], costo: d.precioCosto }))
      ),
    });
    const comprasSinPapel = new Map(conciliacion.sinComprobante.map((d) => [d.pedidoDetalleId, d.compra]));
    const deuda = resolverTotalDelCierre({
      ...loQueSePaga,
      totalConfirmado: pagoAlProveedor.totalAPagar,
      calculado: pagoAlProveedor.totalCalculado === true,
      confirmado: pagoAlProveedor.totalConfirmado === true,
    });
    if (deuda.error) {
      return NextResponse.json(
        { ok: false, error: deuda.error, queHacer: deuda.error, pideTotal: deuda.pideTotal },
        { status: 400 }
      );
    }
    const totalDeLaDeuda = deuda.centavos / 100;

    if (yaPagadoCentavos > deuda.centavos) {
      const texto = errorPagadoDeMas({ yaPagadoCentavos, totalCentavos: deuda.centavos });
      return NextResponse.json({ ok: false, error: texto, queHacer: texto }, { status: 409 });
    }
    const plan = planDelPagoInicial({
      estado: estadoDelPago,
      totalCentavos: deuda.centavos,
      pago: pagoAlProveedor.pago,
      yaPagadoCentavos,
    });
    if (plan.error) {
      return NextResponse.json({ ok: false, error: plan.error, queHacer: plan.error }, { status: 400 });
    }
    // Con lo pagado desde la caja contado, el permiso financiero se pide solo si
    // AHORA sale plata.
    if (cuentaPrevia && plan.pagoInicial) {
      const permPago = checkPerm(session, PERMISO_REGISTRAR_PAGOS);
      if (!permPago.ok) {
        return NextResponse.json({ ok: false, error: permPago.error }, { status: permPago.status });
      }
    }

    const vencimiento = leerFechaOpcional(pagoAlProveedor.vencimientoProveedor);
    if (vencimiento.error) {
      return NextResponse.json({ ok: false, error: vencimiento.error }, { status: 400 });
    }

    // ── DE DÓNDE SALE LA PLATA: DE LA UBICACIÓN QUE COMPRA ───────────────
    //
    // No se elige. La deuda es de la ubicación dueña del pedido y la paga esa
    // ubicación, con su plata, registrada por quien la opera. Acá solo se
    // deriva y se rechaza temprano; la regla y la última defensa viven en
    // `registrarPagoProveedor`, que vuelve a exigir las dos igualdades.
    //
    // Un origen distinto en el cuerpo es 403 y no se corrige en silencio: el
    // depósito cerrando su compra "con la plata de Casiano" es un cruce y se
    // tiene que ver. Pendiente no pasa por acá: no hay pago.
    let pagoInicial = null;
    if (plan.pagoInicial) {
      if (Number(localId) !== Number(ownerLocalId)) {
        return NextResponse.json(
          { ok: false, error: ERROR_OPERAR_EN_LA_UBICACION_DE_LA_DEUDA },
          { status: 403 }
        );
      }
      const pedidoOrigen = pagoAlProveedor.pago?.localOrigenId;
      if (
        pedidoOrigen !== undefined &&
        pedidoOrigen !== null &&
        pedidoOrigen !== "" &&
        Number(pedidoOrigen) !== Number(ownerLocalId)
      ) {
        return NextResponse.json({ ok: false, error: ERROR_ORIGEN_DE_OTRA_UBICACION }, { status: 403 });
      }
      pagoInicial = { ...plan.pagoInicial, localOrigenId: ownerLocalId };
    }

    // La ubicación decide la UNIDAD en la que entra el fiambre de pieza fija:
    // piezas en el depósito, kilos en un local. El pedido no trae este dato —su
    // include no tiene ninguna relación a Local, solo ids— así que se consulta
    // acá, antes de abrir la transacción.
    //
    // Sin esto, la recepción sumaba PIEZAS a la fila de un local mientras el POS
    // de ese local descontaba KILOS del mismo número. Es la forma canónica de
    // preguntarlo, la misma que ya usan el POS y stock_locales.
    const ubicacionDestino = await prisma.local.findUnique({
      where: { id: ownerLocalId },
      select: { es_deposito: true },
    });
    const destinoEsDeposito = ubicacionDestino?.es_deposito === true;

    // ── LO QUE EL PAPEL FACTURÓ DE CADA LÍNEA, PARA COMPROBAR LA ESCALA ──
    //
    // El precio delata la escala: lo que entra al stock, valuado al precio que
    // el papel cobra por unidad, tiene que dar su subtotal. Para preguntarlo
    // hacen falta los dos números del renglón, y viven en el comprobante.
    //
    // Una consulta sola para todo el pedido, antes de abrir la transacción: lo
    // que se lee no tiene por qué estar adentro, y tener el bloqueo abierto
    // mientras se consulta alarga la transacción que escribe stock.
    //
    // Si una línea del pedido tiene DOS renglones del papel, no se mira: ahí lo
    // que entra es la suma de los dos y la igualdad no aplica renglón a renglón.
    // Sin los cambios de mercadería: no traen nada, ni piezas ni kilos.
    const lineasDelPapel = (await prisma.comprobanteLinea.findMany({
      where: {
        comprobante: { pedidoId, grupoId, estado: { not: "ANULADO" } },
        pedidoDetalleId: { not: null },
        // Lo que una persona dijo que no vino no es del papel.
        noVino: false,
        // Ni el original de un renglón dividido: cuentan sus partes.
        ...RENGLON_VIGENTE,
      },
      select: {
        id: true,
        pedidoDetalleId: true,
        cantidad: true,
        // Para saber si la cantidad del papel SON kilos —el fiambre de peso
        // variable de Das— hace falta saber si el papel trajo su columna de
        // kilos aparte: `kilosQueFacturaElRenglon`.
        pesoKg: true,
        subtotalImpreso: true,
        subtotalCorregido: true,
        // Lo que el renglón imprime de cuántas trae lo facturado —el UxB de
        // Super Mario se guarda como "bulto de 40"— y su descripción: el
        // control de escala no acusa una proporción que el papel mismo dice.
        enQueViene: true,
        textoCrudo: true,
        // El precio que alguien ACEPTÓ para este renglón. Lo escribe
        // `aceptar-precio` y solo cuando la respuesta es "aceptar el precio
        // nuevo" —"dejar el que tenía" no lo toca—, y `vincular` lo borra si el
        // renglón cambia de producto. Ver `aceptadoEnElPapel`, abajo.
        costoFinalUnitario: true,
        // Con qué se reconoce un cambio de mercadería (`esRenglonDeCambio`).
        costoFinalRenglon: true,
        tipoRenglon: true,
      },
    })).filter((l) => !esRenglonDeCambio(l));
    // ── LO QUE YA SE ACEPTÓ EN ESTA RECEPCIÓN, POR LÍNEA DEL PEDIDO ──────
    //
    // El freno de abajo deja pasar un costo fuera de la variación si "la
    // persona aceptó ese costo en esta misma recepción". Esa aceptación ya
    // está guardada: "Aceptar el precio nuevo" en la hoja de Corregir escribe
    // el mismo número en la línea del pedido y en `costoFinalUnitario` de su
    // renglón. La pantalla no la manda en `costosAceptados`, así que sin leerla
    // acá un aumento aceptado volvía a frenar el cierre cada vez, sin salida.
    //
    // Se guardan en centavos —la escala del costo de la línea que manda la
    // pantalla— y se compara contra el costo que va a escribir el cierre:
    // aceptar 1.150 no autoriza a escribir 30.000.
    const aceptadosEnElPapel = new Map();
    for (const l of lineasDelPapel) {
      if (l.costoFinalUnitario == null) continue;
      const aceptados = aceptadosEnElPapel.get(l.pedidoDetalleId) ?? new Set();
      aceptados.add(aCentavos(l.costoFinalUnitario));
      aceptadosEnElPapel.set(l.pedidoDetalleId, aceptados);
    }
    // ── Y ESA ACEPTACIÓN VALE SOLO CONTRA EL CATÁLOGO QUE SE MIRÓ ────────
    //
    // Aceptar 1.000 mirando el catálogo en 1.300 no autoriza escribir 1.000
    // si al cerrar el catálogo está en 1.500: es otra comparación, que nadie
    // vio. La decisión ACEPTA_FACTURA de ese producto guarda el catálogo que
    // se observó; la aceptación del papel autoriza solo si esa decisión es de
    // este mismo precio y el catálogo sigue en ese número, con la misma regla
    // que usa la hoja —`mismoCatalogoQueAlDecidir`—. Una decisión sin lo
    // observado —anterior a la columna— no autoriza: el freno pide decidir de
    // nuevo y la hoja lo vuelve a preguntar.
    const decisionesDelProveedor = pedido.proveedorId
      ? await prisma.decisionDePrecioProveedor.findMany({
          where: { grupoId, proveedorId: pedido.proveedorId },
          select: { productoBaseId: true, decision: true, precioFacturado: true, costoMaestroObservado: true, comprobanteLineaId: true },
        })
      : [];
    const decisionPorBase = new Map(decisionesDelProveedor.map((d) => [d.productoBaseId, d]));
    const aceptadoEnElPapel = (detalleId, costo, base) => {
      if (aceptadosEnElPapel.get(detalleId)?.has(aCentavos(costo)) !== true) return false;
      const d = base?.id != null ? decisionPorBase.get(base.id) : null;
      return (
        d?.decision === DECISION_DE_PRECIO.ACEPTA_FACTURA &&
        mismoPrecio(d.precioFacturado, costo) &&
        mismoCatalogoQueAlDecidir(d, base?.precio_costo)
      );
    };
    // La decisión es una por producto y proveedor: "dejar el que tenía" vale acá
    // si se eligió sobre un renglón de esta recepción, no en otra. Sin renglón
    // —se volvió a leer el papel— no se sabe de cuál fue y se respeta.
    const renglonesDeAca = new Set(lineasDelPapel.map((l) => l.id));
    const seDejoElQueTenia = (base) => {
      const d = base?.id != null ? decisionPorBase.get(base.id) : null;
      return d?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO && (d.comprobanteLineaId == null || renglonesDeAca.has(d.comprobanteLineaId));
    };
    // ── CUÁNTO SE LE MUEVE EL PRECIO A ESTE PROVEEDOR ───────────────────
    //
    // La misma pregunta que hace la hoja de Corregir, contestada con la misma
    // receta: un costo que cae fuera de esa variación no se escribe si la
    // persona no lo eligió en esta recepción. Reemplaza al freno de "más de
    // tres veces", que era un número del sistema y no del proveedor.
    const recetaDelProveedor = pedido.proveedorId
      ? await prisma.recetaProveedor.findFirst({
          where: { grupoId, proveedorId: pedido.proveedorId },
          select: { variacionNormalPct: true },
        })
      : null;
    const variacionNormalPct =
      recetaDelProveedor?.variacionNormalPct != null
        ? Number(recetaDelProveedor.variacionNormalPct)
        : VARIACION_POR_DEFECTO;
    const nombreDelProveedor = pedido.proveedor?.nombre || "Este proveedor";

    const lineaDelPapelPorDetalle = new Map();
    const repetidos = new Set();
    for (const l of lineasDelPapel) {
      if (lineaDelPapelPorDetalle.has(l.pedidoDetalleId)) repetidos.add(l.pedidoDetalleId);
      lineaDelPapelPorDetalle.set(l.pedidoDetalleId, l);
    }
    for (const d of repetidos) lineaDelPapelPorDetalle.delete(d);

    // Las líneas del pedido que algún renglón trae, aunque sean dos.
    const detallesConPapel = new Set(lineasDelPapel.map((l) => l.pedidoDetalleId).filter((d) => d != null));

    // ── CON PLATA PAGADA Y DEUDA, NO SE RECIBE SIN CONFIRMARLO ──────────────
    //
    // Lo pagado —desde la caja antes, o ahora en el cierre— no cubre lo que se
    // carga: queda saldo con el proveedor. Eso no entra en silencio. La hoja
    // muestra el aviso y manda `saldoConfirmado` con el saldo que vio; si no
    // viene, o es otro, se frena sin escribir nada y se devuelve el aviso.
    //
    // Es la ÚLTIMA pregunta antes de escribir, a propósito: lo que hay que
    // corregir —un origen ajeno, un vencimiento mal escrito— se dice primero.
    // Confirmar una deuda que después no se puede registrar no sirve de nada.
    const saldo = saldoAlRecibir({
      totalCentavos: deuda.centavos,
      yaPagadoCentavos,
      pagoAhoraCentavos: plan.pagoInicial ? Math.round(Number(plan.pagoInicial.monto) * 100) : 0,
    });
    if (saldo.pideConfirmacion && !confirmaElSaldo(pagoAlProveedor.saldoConfirmado, saldo.saldoCentavos)) {
      const proveedor = pedido.proveedor?.nombre || "el proveedor";
      const texto = textoDelAviso({ proveedor, ...saldo });
      return NextResponse.json(
        {
          ok: false,
          codigo: CODIGO_SALDO_SIN_CONFIRMAR,
          error: texto,
          queHacer: texto,
          aviso: {
            proveedor,
            total: saldo.totalCentavos / 100,
            pagado: saldo.pagadoCentavos / 100,
            saldo: saldo.saldoCentavos / 100,
          },
        },
        { status: 409 }
      );
    }

    // Transacción: incrementar stock + marcar recibido
    let compraConSaldo = null;
    await prisma.$transaction(async (tx) => {
      // La fila de la operación del chat, si la hay, nace adentro: si el
      // cierre vuelve atrás, no queda una operación "hecha" que no hizo nada.
      await escribirOperacionPendiente(tx);
      // Metadata para el Libro de Costos: no cambia qué costo se escribe.
      await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.COMPRA_PROVEEDOR, referencia: pedidoId });
      // Y para el Libro de Stock: lo que entra al stock es de este pedido.
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.COMPRA_PROVEEDOR, referencia: String(pedidoId) });

      // ── UN SOLO CIERRE POR PEDIDO, AUNQUE LLEGUEN DOS A LA VEZ ───────────
      //
      // El chequeo de ENVIADO de arriba se hizo sin lock: dos envíos
      // simultáneos lo pasan los dos. Acá se toma el lock de la fila y se
      // vuelve a preguntar; el segundo espera al primero, lo encuentra
      // RECIBIDO y sale sin escribir nada —ni stock, ni cuenta, ni pago—.
      // Detrás quedan dos redes en la base: el UNIQUE de la cuenta por pedido
      // y el de la clave del pago inicial.
      await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedidoId} FOR UPDATE`;
      const vigente = await tx.pedidoProveedor.findUnique({
        where: { id: pedidoId },
        select: { estado: true },
      });
      if (vigente?.estado !== "ENVIADO") throw new CierreYaHecho();

      // ── LAS FICHAS, TOMADAS, Y LOS SUELTOS DE AHORA (2026-12-27) ────────
      //
      // El pedido se leyó antes de abrir la transacción: si en el medio alguien
      // cargaba los sueltos de un producto, lo que entraba se convertía con los
      // viejos y el stock quedaba mal. Tomadas las fichas, ese cambio espera a
      // que se termine de recibir, o ya entró y acá se lee.
      //
      // Después el stock de esos productos, en el orden en que lo toma una
      // venta (`lib/combos/ventaConsumo.js`): de a uno, en el orden de los
      // renglones, se podía cruzar con ella.
      const baseIds = [...new Set(pedido.detalles.map((d) => d.producto?.base?.id).filter(Boolean))];
      await tomarFichas(tx, baseIds);
      await tx.$queryRaw`SELECT s."id" FROM "StockLocal" s JOIN "ProductoLocal" p ON p."id" = s."productoId" WHERE s."localId" = ${ownerLocalId} AND p."baseId" = ANY(${baseIds}::int[]) ORDER BY s."productoId" FOR UPDATE OF s`;
      const sueltosDeAhora = new Map(
        (await tx.productoBase.findMany({ where: { id: { in: baseIds } }, select: { id: true, sueltos_por_unidad: true } }))
          .map((b) => [b.id, b.sueltos_por_unidad])
      );

      // ── EL REGISTRO DE LO QUE ENTRÓ SIN PAPEL QUEDA EXACTO ──────────────
      //
      // `llegoSinPapel` en true queda SOLO en las que entraron así: una línea
      // que alguien marcó y después apareció en una boleta leída ya no entró sin
      // papel, y la segunda revisión no tiene que verla como si lo hubiera hecho.
      await tx.pedidoProveedorDetalle.updateMany({
        where: { pedidoId, llegoSinPapel: true, id: { notIn: llegaronSinPapel.map((d) => d.id) } },
        data: { llegoSinPapel: null },
      });

      let totalCentavos = 0;

      // ── LO QUE EL COSTO NUEVO LEE, DE UNA VEZ (2026-12-11) ─────────────
      //
      // `actualizarCostoRealProducto` leía cuatro veces por producto: con 300
      // renglones que cambian el costo eran 1.200 idas a la base adentro de
      // esta transacción, ~1,9 s. También cuando recibe un local (2026-12-24):
      // de acá sale su ubicación de cada producto. La que no existe se crea al
      // llegar a su línea —no antes: lo que no vino no se da de alta— y se
      // anota en la precarga (`resolverProductoLocalDestino`).
      const precargaDelCosto = await precargarCostoReal(tx, pedido.detalles.map((d) => d.productoLocalId));
      // Y lo que la Bitácora lee de cada producto antes de cada cambio.
      const leidos = [...precargaDelCosto.values()];
      await precargarAntes({
        ProductoBase: [...new Set(leidos.map((l) => l.pl.baseId))],
        ProductoLocal: [...new Set(leidos.flatMap((l) => l.ubicaciones.map((u) => u.id)))],
      });

      for (const det of pedido.detalles) {
        // ── LO QUE NADIE CONTÓ NO ENTRA AL STOCK ──────────────────────────
        //
        // Acá decía: sin cantidad declarada, `Number(det.cantidad)` — o sea, se
        // daba por recibido TODO lo pedido. Medido sobre el pedido 232: nueve
        // líneas que ningún comprobante trajo entraron igual, con la cantidad
        // pedida, y metieron 620 unidades por $1.263.705,60 que nadie vio
        // llegar. El stock queda más alto que la realidad y la diferencia
        // recién aparece cuando alguien cuenta el depósito.
        //
        // Ahora lo que no se declaró vale CERO. La pantalla declara línea por
        // línea, incluida la respuesta "no llegó", y el servidor no completa
        // por su cuenta: completar es inventar.
        const declarada = recibidos[det.id];
        const seDeclaro = declarada !== undefined && declarada !== null && declarada !== "";
        const cantRecibida = seDeclaro ? Number(declarada) : 0;

        const base = det.producto?.base;
        const modoCompra = base?.modoCompraProveedor || "BULTO";

        // ── LO CONTADO, EN UNIDADES FÍSICAS: BULTOS Y SUELTAS ───────────────
        //
        // "¿Llegó algo?" se preguntaba con `cantRecibida`, que es SOLO el campo
        // de bultos. Un renglón con 0 bultos y 3 sueltas —la hoja de Corregir lo
        // deja cargar y manda las 3 en `fisicas`— se salteaba entero: no entraba
        // stock, `stockIngresado` quedaba en 0 y las sueltas ni se guardaban. Es
        // el defecto de la transferencia #373, del lado de compras.
        //
        // La cuenta es `unidadesFisicasDe`, la misma que mueve el stock de una
        // transferencia. Las sueltas solo existen cuando la hoja contó en bultos
        // (`vaPorPack`), así que con sueltas el renglón está en bultos del
        // `factor_pack` sea cual sea `det.unidad`; sin sueltas, la cantidad sigue
        // en la escala de la línea del pedido, como siempre.
        const factorPack = Math.max(1, Number(base?.factor_pack || 1));
        const sueltasRecibidas = Number(sueltasMap[det.id]) || 0;
        const contadas = unidadesFisicasDe({
          cantidad: cantRecibida,
          sueltas: sueltasRecibidas,
          unidad: sueltasRecibidas > 0 || det.unidad !== "UNIDAD" ? "BULTO" : "UNIDAD",
          factorPack,
        });
        if (contadas === null) {
          throw new ErrorParaLaPersona(
            `${base?.nombre || "Un producto"}: tiene unidades sueltas pero no viene en bultos. ` +
              `Abrí Corregir y cargá todo en la cantidad.`
          );
        }

        // ── LOS KILOS QUE LA HOJA MOSTRÓ ENTRAN COMO KILOS ─────────────────
        //
        // La hoja de Corregir pide kilos cuando `elDepositoCuentaPorKilo` dice
        // que el depósito guarda ese producto por peso, y ése NO es el mismo
        // conjunto que `modoCompraProveedor === "UNIDAD"`. Medido contra
        // producción: de los 60 productos activos que el depósito cuenta por
        // kilo, **36 se compran por bulto** —Trozado, Pechuga, pan, Cebolla—.
        // En esos, la hoja mostraba "Entra al stock 12,5 kg" y esta cuenta
        // escribía 12 unidades: el mismo renglón en dos unidades distintas.
        //
        // Se agrega la condición en vez de cambiarla para no tocar lo que pasa
        // cuando NADIE pesó: ahí los 36 siguen entrando como hasta hoy. Lo que
        // cambia es solo que unos kilos cargados a mano dejan de perderse.
        //
        // Y sin ser por kilo no hay nada que pesar, aunque la ficha diga que se
        // compra por pieza: entra lo contado (2026-12-31).
        const kilosDeLaHoja = kgRecibidosMap[det.id];
        const hayKilosDeLaHoja =
          kilosDeLaHoja !== undefined &&
          kilosDeLaHoja !== null &&
          kilosDeLaHoja !== "" &&
          Number.isFinite(Number(kilosDeLaHoja)) &&
          Number(kilosDeLaHoja) > 0;
        const vaPorPeso = (modoCompra === "UNIDAD" && seMideEnKilos(base)) || (elDepositoCuentaPorKilo(base) && hayKilosDeLaHoja);

        // ── EL FIAMBRE DE PESO VARIABLE QUE EL PAPEL FACTURA EN KILOS ──────
        //
        // Das #255: los 10,94 del Salame son kilos, no piezas. Qué entra y qué
        // se cuenta lo decide `fiambreAlCerrar`, que tiene el porqué.
        const { vieneEnKilos, piezasContadas, kilosQueEntran, cantidadRecibidaAGuardar } = fiambreAlCerrar({
          kilosDelPapel: kilosQueFacturaElRenglon({
            linea: lineaDelPapelPorDetalle.get(det.id) ?? null,
            producto: base,
          }),
          cantRecibida,
          seDeclaro,
          kilosDeLaHoja: hayKilosDeLaHoja ? kilosDeLaHoja : null,
        });

        // ── EN QUÉ QUEDA CONTADO LO QUE ENTRA ──────────────────────────────
        //
        // Sale de `vaPorPeso` —la misma variable que elige la rama de abajo— y
        // de `esFiambreFijoEnUbicacion`, que es con lo que la rama de peso
        // elige piezas o kilos. Se congela junto con el número: es lo que
        // permite leer "3" como tres piezas y no como tres kilos cuando el
        // producto ya cambió de modo.
        const unidadIngreso = unidadFisicaDelIngreso({ vaPorPeso, base, destinoEsDeposito });

        // Lo que viene en kilos llega aunque nadie haya contado piezas: lo que
        // se declaró son los kilos. Con un cero contado no llegó nada, traiga
        // los kilos que traiga.
        const llegoPorPeso = !(seDeclaro && contadas === 0) && vaPorPeso && kilosQueEntran !== null && kilosQueEntran > 0;
        if (!(contadas > 0) && !llegoPorPeso) {
          // UN CERO DECLARADO ES UN DATO: "se contó y no llegó". Se guarda,
          // porque es distinto de `null` —nunca se contó— y esa diferencia es
          // la que deja saber después si alguien miró la línea.
          const detCero = seDeclaro ? { cantidadRecibida: 0 } : {};
          // Con su motivo: dicho por el chat, este cierre es donde se guarda.
          if (seDeclaro && motivosMap[det.id]?.principal) {
            detCero.motivoPrincipal = motivosMap[det.id].principal;
            detCero.motivoDetalle = motivosMap[det.id].detalle || null;
          }
          // Y lo que este cierre sumó a `StockLocal` por la línea también es un
          // dato, declarada o no: sumó 0, y eso se sabe con certeza. OJO: es el
          // movimiento que registró el ERP, NO que se haya comprobado que
          // físicamente llegaron cero —una línea ausente del cuerpo no la contó
          // nadie—. El NULL queda para lo que no tiene un hecho de stock: el
          // combo —no mueve stock— y la compra recibida antes de que esto se
          // guardara.
          if (!esComboBase(base)) {
            detCero.stockIngresado = 0;
            detCero.stockIngresadoUnidad = unidadIngreso;
          }
          if (Object.keys(detCero).length) {
            await tx.pedidoProveedorDetalle.update({
              where: { id: det.id },
              data: detCero,
            });
          }
          continue;
        }

        // Los combos no reciben StockLocal ni actualizan costo físico.
        if (esComboBase(base)) continue;

        let incremento;
        let kgReales = null;

        if (vaPorPeso) {
          // FIAMBRE: stock incrementa por kg reales, no por unidades
          kgReales = kilosQueEntran;

          // Estimar por piezas solo cuando hay piezas: en lo que viene en
          // kilos, multiplicar "piezas" por el peso de referencia daría 10,94
          // × 1,8 = 19,7 kg sobre un salame que pesó 10,94.
          if ((kgReales === null || kgReales <= 0) && !vieneEnKilos) {
            kgReales = kilosEstimados(base, cantRecibida);
          }

          // La unidad depende de DÓNDE entra el stock, no solo del producto:
          // - Fiambre fijo EN EL DEPÓSITO: se cuenta en PIEZAS. Recibir 10
          //   piezas suma +10 (NO +60). Los kg son solo equivalencia.
          // - Fiambre fijo EN UN LOCAL: se cuenta en KILOS, igual que lo lee el
          //   POS de ese local y que lo escribe una transferencia.
          // - Fiambre variable, en cualquier lado: se cuenta en kg (kgReales).
          incremento = esFiambreFijoEnUbicacion(base, destinoEsDeposito)
            ? cantRecibida
            : kgReales;

          // Actualizar pesoPromedioKg si está habilitado
          // Solo con piezas CONTADAS: ver `piezasContadas`, arriba.
          if (base.actualizaPromedioPorRecepcion && piezasContadas > 0 && kgReales > 0) {
            const nuevoPesoPromedio = kgReales / piezasContadas;
            await tx.productoBase.update({
              where: { id: base.id },
              data: { pesoPromedioKg: nuevoPesoPromedio },
            });
          }
        } else {
          // No-fiambre: el StockLocal del depósito SIEMPRE se guarda en UNIDADES.
          //
          // ── LO QUE LA HOJA DIJO QUE ENTRA, GANA ─────────────────────────
          //
          // La pantalla manda `fisicas`: el número que la franja "Entra al
          // stock" mostró antes de guardar. Acá se deducía con `det.unidad`, y
          // ése es un TERCER lugar donde se decide la escala —los otros dos son
          // la tarjeta y la hoja—. Sobre la Hamburguesa Paty del pedido 242 los
          // tres no coincidían: la hoja mostraba 3 bultos de 30 y esta cuenta
          // los entraba como 3 unidades sueltas.
          //
          // Lo que se ve es lo que entra. Sin ese dato —una pantalla vieja, o
          // una línea que nadie abrió— se sigue deduciendo como antes.
          const declaradasFisicas = fisicasMap[det.id];
          const hayFisicas =
            declaradasFisicas !== undefined &&
            declaradasFisicas !== null &&
            declaradasFisicas !== "" &&
            Number.isFinite(Number(declaradasFisicas)) &&
            Number(declaradasFisicas) > 0;
          incremento = hayFisicas ? Number(declaradasFisicas) : contadas;

          // ── EL PRECIO DELATA LA ESCALA ─────────────────────────────────
          //
          // Antes de escribir stock: lo que va a entrar, valuado al precio que
          // el papel cobra por unidad, tiene que dar el subtotal del papel. Si
          // no da, la cantidad está en otra unidad y entraría mal.
          //
          // NO se mira cuando la persona declaró una diferencia: ahí está
          // diciendo a propósito que llegó otra cosa que la facturada, y eso es
          // exactamente lo que la recepción existe para registrar.
          //
          // ── CON LA LECTURA DE CORREGIR, NO CON UNA PROPIA ───────────────
          //
          // La fila del renglón en la conciliación trae la lectura que decidió
          // `analizarPrecioDeLinea` —la ganadora de la menor diferencia, o la
          // que eligió la persona—, y el control es la MISMA función que usa
          // la hoja (`laCantidadCuadraDeLaFila`). Acá se armaba con su propia
          // deducción y la hoja y el aviso contaban distinto (Marlboro Fuxi,
          // 2026-11-07). Un producto que dos renglones traen no se controla:
          // no hay un renglón solo con el que comparar.
          const filasDeLaLinea = filasDelPapel.get(det.id) ?? [];
          const filaDelPapel = filasDeLaLinea.length === 1 ? filasDeLaLinea[0] : null;
          const motivoDeclarado = motivosMap[det.id]?.principal;
          if (filaDelPapel && !motivoDeclarado) {
            const r = laCantidadCuadraDeLaFila({ fila: filaDelPapel, fisicas: incremento });
            if (r.aplica && !r.cuadra) {
              throw new ErrorParaLaPersona(
                `${base?.nombre || "Un producto"}: entrarían ${incremento} unidades al stock y el ` +
                  `papel factura ${r.esperado}. La cantidad está en otra unidad — abrí Corregir y ` +
                  `revisá si son bultos o unidades sueltas.`
              );
            }
          }
        }

        // ── EL TERCER NIVEL DE EMPAQUE (tanda 5) ───────────────────────────
        //
        // Todo lo de arriba cuenta UNIDADES (atados): la hoja, el papel y el
        // control de escala hablan en unidades, y así se compararon. La fila de
        // stock, con sueltos, cuenta sueltos: cada unidad que entra son N. Se
        // convierte acá, recién después del control, por el embudo de entrada
        // (`toUnidades` con los sueltos de la ficha). El kilo no tiene sueltos.
        // Sin sueltos —hoy, todo producto— no cambia el número.
        if (!vaPorPeso) {
          const sueltosPorUnidad = sueltosParaCongelar({ ...base, sueltos_por_unidad: sueltosDeAhora.get(base?.id) });
          if (sueltosPorUnidad) {
            incremento = Math.round(
              toUnidades({ cantidad: incremento, unidad: "UNIDAD", factorPack: 1, sueltosPorUnidad }) * 1000
            ) / 1000;
          }
        }

        // ProductoLocal de la ubicación DESTINO (dueña del pedido).
        const plDestino = await resolverProductoLocalDestino(
          tx, ownerLocalId, pedido.depositoId, det, precargaDelCosto
        );

        await tx.stockLocal.upsert({
          where: {
            localId_productoId: {
              localId: ownerLocalId,
              productoId: plDestino,
            },
          },
          update: {
            cantidad: { increment: incremento },
          },
          create: {
            localId: ownerLocalId,
            productoId: plDestino,
            cantidad: incremento,
          },
        });

        // Actualizar cantidadRecibida y kgRecibidos en detalle
        // Actualizar detalle: cantRecibida, kg, y costo si fue editado
        const detData = {
          // En lo que viene en kilos, las piezas son las contadas o nada: el
          // número viejo —los kilos leídos como unidades— no se guarda como
          // si alguien hubiera contado.
          cantidadRecibida: cantidadRecibidaAGuardar,
          kgRecibidos: kgReales,
          // ── EL HECHO, CONGELADO ─────────────────────────────────────────
          //
          // `stockIngresado` es el delta que ESTA línea aplicó a `StockLocal`
          // en esta recepción: lo que el ERP registró, no una comprobación
          // física de lo que mandó el proveedor. Es la MISMA variable que acaba
          // de ir al `increment` de arriba, en la misma transacción: si una de
          // las dos escrituras falla, no queda ninguna. No se recalcula acá con
          // `cantRecibida × factor_pack` ni con nada del producto — eso es
          // exactamente lo que cambia después.
          stockIngresado: incremento,
          stockIngresadoUnidad: unidadIngreso,
        };

        // Las sueltas y el motivo solo se escriben si vinieron: un `undefined`
        // no puede borrar lo que alguien anotó en una pasada anterior, y un 0
        // escrito por omisión diría "se contó y no había", que es un dato que
        // nadie cargó.
        const sueltas = sueltasMap[det.id];
        if (sueltas !== undefined && sueltas !== "" && sueltas !== null) {
          detData.unidadesSueltas = Number(sueltas);
        }
        const motivo = motivosMap[det.id];
        if (motivo !== undefined) {
          detData.motivoPrincipal = motivo?.principal || null;
          detData.motivoDetalle = motivo?.detalle || null;
        }

        const costoEditado = costosMap[det.id];
        if (costoEditado !== undefined && costoEditado !== "" && costoEditado !== null) {
          const cv = Number(costoEditado);
          if (Number.isFinite(cv) && cv >= 0) {
            detData.precioCosto = cv;
          }
        }

        // ── A QUÉ PRECIO SE PAGÓ LO QUE NO TIENE PAPEL (2027-01-01) ─────────
        //
        // El total a pagar se sacó con el precio de compra de hoy, que puede no
        // ser el que quedó en el pedido al armarlo. La línea guarda el que se
        // usó: la compra recibida muestra lo mismo que se está pagando. El costo
        // del producto no se toca: eso es `costosExcluidos`.
        const costoFinal = detData.precioCosto !== undefined
          ? Number(detData.precioCosto)
          : Number(det.precioCosto || 0);
        if (loQueSePaga.importes[det.id] !== undefined && costosExcluidos.has(det.id) && comprasSinPapel.has(det.id)) {
          detData.precioCosto = precioEnLaLinea(comprasSinPapel.get(det.id));
        }

        await tx.pedidoProveedorDetalle.update({
          where: { id: det.id },
          data: detData,
        });

        // ── LO QUE SUMA LA LÍNEA: LA MISMA CUENTA QUE EL TOTAL A PAGAR ──────
        //
        // Lo que entra por su precio de compra (`importeDeLoQueEntra`), con la
        // escala que contesta `escalaDelCosto`: 72 botellas en una línea por
        // unidad con el precio del pack de 6 sumaban $6.480.000 y son $1.080.000.
        totalCentavos +=
          loQueSePaga.importes[det.id] ??
          importeDeLoQueEntra(
            precioDeCompraDeLaLinea({ precio: costoFinal, unidad: det.unidad, base, variacionPct: variacionNormalPct, manda: true }),
            {
              cantidad: seDeclaro ? cantRecibida : null,
              sueltas: sueltasRecibidas,
              fisicas: fisicasMap[det.id],
              kilos: vaPorPeso ? kgReales : null,
            }
          ).centavos ??
          0;

        // ── EN QUÉ ESCALA ESTÁ EL COSTO DE LA LÍNEA: LA REGLA ÚNICA ─────────
        //
        // Una línea "por unidad" puede traer el costo de la unidad o el del
        // bulto escrito donde iba el de la unidad (la Hamburguesa Paty del #242).
        // Lo contesta `escalaDelCosto` contra el costo de hoy, con el mismo
        // decisor y el mismo 35 % que la recepción —antes era un 50 % propio de
        // esta ruta—. Un costo aceptado en Corregir no se pregunta: es el
        // `precioAEscribir` de la recepción, que siempre está por bulto.
        //
        // ── CON PAPEL, EL COSTO ES EL DE LA LECTURA DEL RENGLÓN ─────────────
        //
        // Una línea que trajo papel escribe el precio de la lectura que vio
        // Corregir —la ganadora de la menor diferencia, o la elegida—, ya en
        // la unidad de la ficha, y solo si la persona lo aceptó. No se vuelve
        // a preguntar en qué escala está el costo de la línea: desde e8749fc9
        // "Aceptar" deja ese costo en la unidad de la línea (7.423,98 la
        // unidad del Colon en una línea por unidad), y leerlo de nuevo con
        // `escalaDelCosto` no lo reconocía como aceptado y frenaba el cierre.
        // Sin aceptación no se escribe nada: el costo maestro no se mueve solo.
        //
        // Sin papel —una recepción sin factura— no hay renglón que leer: la
        // escala del costo anotado en la línea la contesta la regla única.
        const filasConPapel = filasDelPapel.get(det.id) ?? [];
        const tienePapel = filasConPapel.length > 0 || detallesConPapel.has(det.id);
        // Un costo escrito a mano manda sobre la lectura y sobre la escala: ya
        // está en la escala del costo maestro y alguien lo dijo.
        const costoElegido = costosElegidos.get(det.id) ?? null;
        if (costoElegido !== null && !costosExcluidos.has(det.id)) {
          const puede = costoElegidoPuedeEntrar({ costo: costoElegido, anterior: base?.precio_costo ?? null });
          if (!puede.puede) throw new ErrorParaLaPersona(`${base?.nombre || "Un producto"}: ${puede.porque} No entró nada.`);
        }
        const deLaLectura = tienePapel && costoElegido === null
          ? costoMaestroDeLaLectura({
              filas: filasConPapel,
              base,
              aceptado: (precio) => aceptadoEnElPapel(det.id, precio, base),
            })
          : null;
        const aceptadoDelPapel = deLaLectura !== null;
        // ── SE ACEPTÓ UN COSTO CON OTRO REGALO: SE VUELVE A PREGUNTAR ───────
        //
        // El costo con regalo depende de cuánto entró. Si después de aceptarlo
        // cambió lo contado, el que se eligió ya no es el que da la cuenta: ni se
        // escribe uno que nadie vio, ni se deja pasar callado.
        const conRegalo = filasConPapel.find((f) => f.costoConRegalo != null && f.noVino !== true) ?? null;
        const costoDeAhora = conRegalo ? costoQueProponeElPapel(conRegalo) : null;
        if (
          costoDeAhora !== null && costoElegido === null && !costosExcluidos.has(det.id) &&
          aceptadosEnElPapel.get(det.id)?.has(aCentavos(costoDeAhora)) === false
        ) {
          throw new ErrorParaLaPersona(
            `${base?.nombre || "Un producto"}: con lo que entra, el costo que sale del papel es ` +
              `${formatearMoneda(costoDeAhora)} y no es el que elegiste. Abrí Corregir, elegí qué ` +
              `precio queda y volvé a cerrar. No entró nada.`
          );
        }
        const escala = tienePapel || costoElegido !== null
          ? { unidad: "BULTO", requiereDecision: false }
          : escalaDelCosto({
              costo: costoFinal,
              unidad: det.unidad,
              base,
              costoActual: base?.precio_costo ?? null,
              variacionPct: variacionNormalPct,
            });

        // ── Y SI NO SE SABE, SE PREGUNTA: NUNCA SE ESCRIBE UN COSTO SOLO ────
        //
        // $21.000 por unidad de un pack de 12 a $38.400 no es la unidad (+556 %)
        // ni el bulto (−45 %). Hasta el 2026-11-04 se tomaba por el bulto y, con
        // una aceptación, se escribía. Frena como el freno de variación de abajo
        // y con la misma salida: una línea que alguien decidió no tocar —dejar
        // el que tenía, o que llegó sin papel— pasa, porque no escribe nada.
        if (escala.requiereDecision && !costosExcluidos.has(det.id)) {
          const { factor } = comoViene(base);
          throw new ErrorParaLaPersona(
            `${base?.nombre || "Un producto"}: no se sabe si ${formatearMoneda(costoFinal)} es el costo de la ` +
              `unidad o del pack de ${factor} — ninguna de las dos se parece a tu costo de ` +
              `${formatearMoneda(Number(base?.precio_costo ?? 0))}. Abrí Corregir, poné el costo que corresponde ` +
              `o elegí dejar el tuyo, y volvé a cerrar. No entró nada.`
          );
        }

        // Reconfirmar el costo real/maestro del producto con el costo recibido (solo costo).
        const costoMaestro = costoElegido !== null
          ? costoElegido
          : tienePapel
          ? deLaLectura?.costoMaestro ?? null
          : escala.requiereDecision
          ? null
          : costoLineaAMaestro({
              precioCosto: costoFinal,
              unidad: escala.unidad,
              factorPack: base?.factor_pack,
              modoCompraProveedor: base?.modoCompraProveedor,
              unidadMedida: base?.unidad_medida,
            });

        // ── LA FRONTERA ─────────────────────────────────────────────────
        //
        // Todo lo de arriba —el stock, el detalle del pedido, el total de la
        // factura— ya ocurrió y NO depende de esta decisión. Lo único que
        // cuelga de acá es la propagación del costo al producto y a sus
        // ubicaciones. Si no se escribe, la mercadería entró igual.
        //
        // El costo del catálogo se compara contra el maestro, que es la misma
        // escala en la que se escribiría: comparar contra el precio de línea
        // daría porcentajes falsos en cuanto haya un pack de por medio.
        const clasificacion = clasificarDiferenciaCosto({
          costoAnterior: Number(base?.precio_costo ?? 0),
          costoNuevo: costoMaestro,
          umbrales: umbralesDeCosto,
        });
        // Aceptado en esta recepción: lo que mandó quien llama, o lo que la
        // hoja de Corregir ya dejó guardado para ESTE costo.
        // Y un costo escrito a mano es, por definición, uno que alguien eligió.
        const aceptada = costosAceptados.has(det.id) || aceptadoDelPapel || costoElegido !== null;
        const decision = decidirEscrituraDeCosto({
          clasificacion,
          excluidaAMano: costosExcluidos.has(det.id),
          aceptada,
          hayCosto: Number.isFinite(costoMaestro) && costoMaestro > 0,
        });
        // Con la frontera apagada se conserva el comportamiento de siempre
        // —escribir— salvo que la línea esté excluida a mano. La clasificación
        // se calcula igual y viaja en la respuesta: es información gratis y sin
        // efecto, útil para ver qué pasaría antes de encender la regla.
        // Sin costo que escribir —un renglón cuyo precio nadie aceptó— no se
        // escribe con ninguna de las dos.
        const escribeCosto = fronteraCostoActiva
          ? decision.escribe
          : !costosExcluidos.has(det.id) && Number.isFinite(costoMaestro) && costoMaestro > 0;

        // ── LO QUE SE ACEPTÓ Y NO VA A ENTRAR, SE DICE (2026-12-31) ─────────
        //
        // Aceptar un costo y que el producto quede como estaba no puede pasar
        // callado: ver `aceptadoQueNoEntraria`. Un local que compra un producto
        // del depósito nunca le mueve el costo: ahí no hay nada que reclamar.
        const { pl } = precargaDelCosto.get(det.productoLocalId) ?? {};
        const sinEntrar =
          !escribeCosto && costoElegido === null && !costosExcluidos.has(det.id) &&
          puedeEditarCosto(ownerLocalId, pl?.base?.creadoEnLocalId ?? null, pedido.depositoId)
            ? aceptadoQueNoEntraria({ filas: filasConPapel, base, dejado: seDejoElQueTenia(base) })
            : null;
        if (sinEntrar) {
          throw new ErrorParaLaPersona(
            `${base?.nombre || "Un producto"}: aceptaste ${formatearMoneda(sinEntrar.aceptado)} y ese costo no entraría` +
              `${sinEntrar.seMovioLaFicha ? `, porque el del producto cambió después (hoy es ${formatearMoneda(Number(base?.precio_costo ?? 0))})` : ", porque cambió lo que dice el papel"}. ` +
              `Abrí Corregir, volvé a elegir qué precio queda y cerrá de nuevo. No entró nada.`
          );
        }

        // ── LO QUE SE ESCRIBE SE MUEVE LO MISMO QUE LO QUE SE VIO (2026-11-07) ──
        //
        // El cierre del pedido 530 escribió la pieza de la Mortadela Paladini
        // como precio del kilo: la hoja mostró +3,3 % (pieza contra pieza) y el
        // catálogo saltó +365 %. Un costo aceptado en Corregir tiene que moverse,
        // en el catálogo, el mismo porcentaje que se aceptó mirando la hoja —se
        // haya comparado en piezas, en bultos o en kilos—. Si no, la unidad se
        // perdió en el camino y el número que entraría no lo vio nadie: frena y
        // no entra nada.
        if (escribeCosto && aceptadoDelPapel) {
          const visto = Number(deLaLectura.fila?.costoMaestroHoy);
          const precioVisto = Number(costoQueProponeElPapel(deLaLectura.fila));
          const razonVista = visto > 0 && precioVisto > 0 ? precioVisto / visto : null;
          const anteriorDelCatalogo = Number(base?.precio_costo ?? 0);
          const razonEscrita = anteriorDelCatalogo > 0 ? costoMaestro / anteriorDelCatalogo : null;
          if (razonVista !== null && razonEscrita !== null && Math.abs(razonEscrita / razonVista - 1) > 0.01) {
            throw new ErrorParaLaPersona(
              `${base?.nombre || "Un producto"}: el costo que quedaría (${formatearMoneda(costoMaestro)}) no ` +
                `es el que se aceptó en Corregir (${formatearMoneda(precioVisto)}, ` +
                `${((razonVista - 1) * 100).toFixed(1).replace(".", ",")} %). Abrí Corregir y volvé a elegir el ` +
                `precio. No entró nada.`
            );
          }
        }

        // ── UN COSTO NO SE MULTIPLICA NI SE DIVIDE POR TRES SIN QUE ALGUIEN LO DIGA ──
        //
        // El 2026-09-22 el cierre del pedido 242 escribió el costo de la
        // Hamburguesa Paty en $1.851.090 contra los $61.703 que tenía —treinta
        // veces— y arrastró el precio de venta de $80.300 a $2.406.500 en las
        // cinco ubicaciones. Nadie lo decidió: Emanuel había elegido justamente
        // "dejo el mío" sobre ese renglón.
        //
        // Un salto así no es un aumento: es una escala equivocada. Así que el
        // cierre FRENA, y solo pasa si la persona aceptó ese costo en esta
        // misma recepción. La mercadería no entra a medias — el cierre es una
        // transacción, así que no entra nada y se vuelve a intentar.
        //
        // ── Y SOLO FRENA LO QUE SE VA A ESCRIBIR ─────────────────────────
        //
        // Va DESPUÉS de `escribeCosto` y pregunta por él: el freno existe para
        // que un costo que nadie decidió no llegue al catálogo, y una línea
        // excluida —la que llegó sin papel— no escribe ninguno. Frenarla dejaba
        // la recepción trabada por una diferencia que después no se iba a
        // persistir, sin nada que la persona pudiera elegir para destrabarla.
        const anterior = Number(base?.precio_costo ?? 0);
        const sugerida = decisionDeCostoSugerida({
          papel: costoMaestro,
          tuyo: anterior,
          variacionPct: variacionNormalPct,
          factorPack: base?.factor_pack,
        });
        if (escribeCosto && sugerida.exigeElegir && !aceptada) {
          const aviso = textoDeLaDiferencia(sugerida, {
            proveedor: nombreDelProveedor,
            moneda: formatearMoneda,
            papel: costoMaestro,
            tuyo: anterior,
          });
          throw new ErrorParaLaPersona(
            `${base?.nombre || "Un producto"}: ${aviso} Abrí Corregir, elegí qué precio queda y ` +
              `volvé a cerrar. No entró nada.`
          );
        }

        decisionesDeCosto.push({
          detalleId: det.id,
          escribio: escribeCosto,
          motivo: escribeCosto ? null : decision.motivo,
          clase: clasificacion.clase,
          diferenciaPct: clasificacion.diferenciaPct,
          gobernadaPorUmbrales: fronteraCostoActiva,
        });

        if (escribeCosto) {
          await actualizarCostoRealProducto(tx, {
            productoLocalId: plDestino,
            costoMaestro,
            // Propiedad del costo: solo el dueño del producto mueve el costo. Un local
            // que recibe una compra de un producto del depósito NO toca el costo.
            operadoDesdeLocalId: ownerLocalId,
            depositoLocalId: pedido.depositoId,
            precarga: precargaDelCosto,
          });
        }
      }

      // ── LO QUE LA FOTO YA SABE, NO SE VUELVE A PEDIR ───────────────────
      //
      // El número, la fecha y el total de la factura salen del comprobante
      // leído cuando la pantalla no los manda. Antes eran tres campos para
      // teclear a mano al lado del botón que los completa solo, y el manual es
      // el que se equivoca.
      //
      // Se toma el PRIMER comprobante del pedido que tenga número: con varios
      // —una factura de dos hojas subidas por separado— todos traen el mismo, y
      // si difieren es otro problema que esta ruta no resuelve.
      //
      // `totalLeido` puede venir en null y se respeta: es el papel que no trae
      // total impreso, que tiene su propio estado. Inventar ahí la suma de las
      // líneas es exactamente el agujero que el lector ya tiene documentado.
      let nroFinal = nroFactura;
      let fechaFinal = fechaFactura;
      if (nroFinal == null || fechaFinal == null) {
        const delPapel = await tx.comprobanteProveedor.findFirst({
          where: { pedidoId, grupoId },
          orderBy: { id: "asc" },
          select: { numero: true, fecha: true },
        });
        if (delPapel) {
          if (nroFinal == null && delPapel.numero) nroFinal = delPapel.numero;
          if (fechaFinal == null && delPapel.fecha) fechaFinal = delPapel.fecha;
        }
      }

      // Marcar pedido como RECIBIDO + guardar factura.
      //
      // `totalReal` es LA DEUDA: el total de las facturas, o el que la persona
      // confirmó cuando alguna no lo trae. Es el mismo número con el que nace
      // la cuenta por pagar, así que la compra y Finanzas no pueden discrepar.
      await tx.pedidoProveedor.update({
        where: { id: pedidoId },
        data: {
          estado: "RECIBIDO",
          fechaRecibido: new Date(),
          totalFactura: totalCentavos / 100,
          totalReal: totalDeLaDeuda,
          nroFactura: nroFinal,
          fechaFactura: fechaFinal,
          // Recibida con un papel que no cerraba: para la segunda revisión.
          recibidoSinCerrar: sinCerrar.noCierra,
          motivoSinCerrar: sinCerrar.motivo,
        },
      });

      // ── Y EN LA MISMA TRANSACCIÓN, LA DEUDA Y EL PRIMER PAGO ─────────────
      //
      // Por la puerta canónica de Finanzas, sin una línea de lógica de pagos
      // acá: la cuenta nace a nombre de la ubicación dueña del pedido, y el
      // pago inicial —si hay— pasa por `registrarPagoProveedor`, con su clave
      // `compra-<pedido>-pago-inicial`, su turno operativo y su RETIRO si es
      // efectivo. Si algo de eso falla, vuelve atrás también el stock.
      const { cuenta } = await crearCuentaPorPagarDesdeCompra(tx, {
        pedidoProveedorId: pedidoId,
        localGastoId: ownerLocalId,
        total: totalDeLaDeuda,
        vencimientoProveedor: vencimiento.valor,
        // La fecha prevista es planificación interna: se decide en Finanzas.
        fechaPrevistaPago: null,
        usuarioId: session.id,
        pagoInicial,
        // La ubicación que opera quien cierra. Con pago inicial, Finanzas
        // exige que sea la del gasto.
        localOperativoId: localId,
        // La compra por cargar: su cuenta ya existe con el pago del POS. Se
        // completa —total real— y no se vuelve a pagar lo pagado.
        completarCuentaPrevia: Boolean(cuentaPrevia),
      });

      // La deuda confirmada, en la misma transacción que la cuenta: quién la
      // confirmó, cuándo, y los tres números que vio. Una por pedido (UNIQUE).
      if (saldo.pideConfirmacion) {
        compraConSaldo = await tx.compraConSaldo.create({
          data: {
            grupoId,
            localId: ownerLocalId,
            pedidoProveedorId: pedidoId,
            proveedorId: pedido.proveedorId,
            cuentaId: cuenta.id,
            total: saldo.totalCentavos / 100,
            pagado: saldo.pagadoCentavos / 100,
            saldo: saldo.saldoCentavos / 100,
            confirmadoPorId: session.id,
          },
          select: { id: true, cuentaId: true },
        });
      }
    }, OPCIONES_TX_CIERRE_CON_PRECIOS);

    // ── LA CAMPANITA, UNA POR RECEPCIÓN ──────────────────────────────────
    //
    // Después de confirmar, y solo en el cierre que escribió: un reintento
    // vuelve por `respuestaDelCierre` y no llega acá. Para Finanzas de la
    // ubicación dueña de la compra. `crearNotificacion` no tira: si falla, la
    // recepción ya está hecha y la deuda sigue a la vista en Finanzas. Un
    // ensayo no avisa nada: su transacción vuelve atrás.
    if (compraConSaldo && body.ensayo !== true) {
      await crearNotificacion({
        grupoId,
        alcance: ownerLocalId === pedido.depositoId ? "DEPOSITO" : "LOCAL",
        localId: ownerLocalId,
        permisoRequerido: PERMISO_VER_FINANZAS,
        tipo: TIPO_NOTIFICACION_SALDO,
        titulo: textoDeLaNotificacion({ proveedor: pedido.proveedor?.nombre || "Proveedor", saldoCentavos: saldo.saldoCentavos }),
        href: urlDeCuentaPorPagar(compraConSaldo.cuentaId),
        entidadTipo: "COMPRA_PROVEEDOR",
        entidadId: pedidoId,
      });
    }

    // `decisionesDeCosto` viaja siempre, esté la frontera encendida o no: quien
    // recibe tiene derecho a saber qué costos se escribieron y cuáles no, y con
    // qué diferencia porcentual. Sin esto, no escribir un costo sería tan
    // silencioso como escribirlo mal.
    return respuestaDelCierre(pedidoId, { repetido: false, decisionesDeCosto }, prisma);
  } catch (err) {
    // Otro envío del mismo cierre terminó primero: se devuelve cómo quedó. El
    // P2002 es la red de abajo del lock —el UNIQUE de la cuenta por pedido o
    // el de la clave del pago inicial—, y dice lo mismo.
    if (err instanceof CierreYaHecho || err?.code === "P2002") {
      const id = Number((await params)?.id);
      if (id) return respuestaDelCierre(id, { repetido: true });
    }
    // Una regla de Finanzas que frena —el turno ya no está abierto, el origen
    // no es del grupo— vuelve con su status y su texto: no entró nada.
    if (err instanceof ErrorPagoProveedor) {
      const texto = `${err.message} No entró nada: ni la mercadería, ni la deuda, ni el pago.`;
      return NextResponse.json({ ok: false, error: texto, queHacer: texto }, { status: err.status });
    }
    // ── UNA REGLA QUE FRENA NO ES UNA FALLA DEL SISTEMA ─────────────────
    //
    // El cierre frena a propósito cuando algo no cuadra, y ese motivo está
    // escrito en castellano para quien está recibiendo. Caía en este catch y
    // salía como "Error interno al recibir pedido": el motivo quedaba solo en
    // el log del servidor y la persona veía un cartel que no dice nada y que
    // encima es falso —la aplicación contestó perfecto—.
    //
    // Pasó el 2026-09-22 a las 10:22 y a las 10:23 cerrando el pedido 242.
    if (esParaLaPersona(err)) {
      return NextResponse.json(
        { ok: false, error: err.message, queHacer: err.message },
        { status: 409 }
      );
    }
    console.error("Error compras-proveedor/recibir:", err);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "recibir la mercadería de este pedido",
          quedo:
            "No entró nada: el cierre corre entero en una transacción, así que o entra todo o no entra nada.",
        }),
      },
      { status: 500 }
    );
  }
}

/** La respuesta de un cierre que no terminó bien: viaja afuera para que la transacción vuelva atrás. */
class CierreQueNoTermino extends Error {
  constructor(respuesta) {
    super("el cierre no terminó");
    this.respuesta = respuesta;
  }
}

/**
 * La transacción, con la forma del cliente que espera `cerrarLaRecepcion`: su
 * `$transaction` corre la función adentro de la misma transacción en vez de
 * abrir otra.
 */
function conLaTransaccion(tx) {
  return new Proxy(tx, {
    get: (t, clave) => (clave === "$transaction" ? (fn) => fn(t) : Reflect.get(t, clave)),
  });
}

/**
 * Guarda las elecciones de precio y cierra la recepción en UNA transacción.
 * Si una elección no pasa los controles de la hoja, si el cierre frena o si
 * la transacción vence, no queda nada: ni una elección, ni stock, ni costo,
 * ni deuda, y la recepción sigue preparada.
 */
async function cerrarConLasElecciones(req, contexto, crudo, prisma) {
  const noEntro = "No entró nada: ni las elecciones de precio, ni la mercadería, ni la deuda.";
  let pedidoId = null;
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, localId, session } = ctx;
    // Las dos de la pantalla: elegir el precio pide recibir y cerrar pide crear.
    for (const permiso of ["compras.recibir", "compras.crear"]) {
      const perm = checkPerm(session, permiso);
      if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }
    const { decisiones, error } = leerDecisionesDePrecio(crudo.decisionesDePrecio);
    if (error) return NextResponse.json({ ok: false, error: `${error} ${noEntro}`, queHacer: error }, { status: 400 });

    pedidoId = Number((await contexto.params)?.id);
    const pedido = pedidoId
      ? await prisma.pedidoProveedor.findUnique({
          where: { id: pedidoId },
          select: {
            id: true, grupoId: true, estado: true, proveedorId: true, depositoId: true, creadoEnLocalId: true,
            // Para saber cuánto entra de cada línea: el costo con regalo sale de ahí.
            detalles: { select: { id: true, unidad: true, producto: { select: { base: true } } } },
          },
        })
      : null;
    // Lo que no es un pedido Enviado de esta ubicación lo contesta el cierre
    // de siempre —no encontrado, fuera de alcance, ya recibido— sin guardar
    // ninguna elección.
    if (!pedido || !pedidoEnAlcance(pedido, { grupoId, localId }) || pedido.estado !== "ENVIADO") {
      return cerrarLaRecepcion(prisma, req, contexto);
    }

    return await prisma.$transaction(async (tx) => {
      // Antes de las elecciones, para que sus filas cuelguen de la operación.
      await escribirOperacionPendiente(tx);
      await aceptarPreciosEnLote(tx, {
        grupoId,
        localId,
        pedidoId,
        proveedorId: pedido.proveedorId,
        decisiones,
        entran: loQueEntraEnElCierre({ ...crudo, detalles: pedido.detalles }),
        usuarioId: session?.id ?? null,
        nombre: (i) => `La elección ${i + 1}`,
      });
      // Los costos que la pantalla manda al cerrar, releídos con las
      // elecciones ya escritas: la pantalla los toma de la respuesta de cada
      // aceptación.
      const costos = { ...(crudo.costos ?? {}) };
      for (const d of await tx.pedidoProveedorDetalle.findMany({ where: { pedidoId }, select: { id: true, precioCosto: true } })) {
        costos[d.id] = costoComoLoMandaLaPantalla(d.precioCosto);
      }
      const { decisionesDePrecio: _elecciones, ...cuerpo } = crudo;
      const delCierre = new NextRequest(req.url, { method: "POST", headers: req.headers, body: JSON.stringify({ ...cuerpo, costos }) });
      const respuesta = await cerrarLaRecepcion(conLaTransaccion(tx), delCierre, contexto);
      if (respuesta.status !== 200) throw new CierreQueNoTermino(respuesta);
      return respuesta;
    }, OPCIONES_TX_CIERRE_CON_PRECIOS);
  } catch (err) {
    if (err instanceof CierreQueNoTermino) return err.respuesta;
    if (err instanceof EleccionRechazada) {
      return NextResponse.json({ ok: false, error: `${err.message} ${noEntro}`, queHacer: err.message }, { status: err.status });
    }
    // Otro envío del mismo cierre terminó primero.
    if (err instanceof CierreYaHecho || err?.code === "P2002") {
      if (pedidoId) return respuestaDelCierre(pedidoId, { repetido: true });
    }
    if (esParaLaPersona(err)) {
      return NextResponse.json({ ok: false, error: `${err.message} ${noEntro}`, queHacer: err.message }, { status: 409 });
    }
    console.error("Error compras-proveedor/recibir (con elecciones de precio):", err);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "recibir la mercadería de este pedido",
          quedo: `${noEntro} Las elecciones y el cierre corren en una sola transacción.`,
        }),
      },
      { status: 500 }
    );
  }
}
