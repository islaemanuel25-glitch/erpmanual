// lib/mcp/reversionDePrueba.js
//
// REVERTIR UNA SESIÓN DE PRUEBA DEL MCP (2026-12-06, segunda tanda de
// revertir_prueba_erp).
//
// ── LA REGLA ───────────────────────────────────────────────────────────────
//
// Nada se revierte "a mano". Cada operación anotada se vuelve atrás con la
// anulación o el deshacer que YA existe en su módulo —las mismas herramientas
// del MCP que usa el chat (descartar_venta_en_espera, anular_gasto,
// deshacer_conteo, deshacer_cambio_precio…)—, corridas como el mismo usuario,
// con su chequeo de permiso, sus dos pasos y su compensación. Ni un borrado
// directo ni una restauración paralela de las filas guardadas: el estado
// anterior que guardó la prueba sirve para COMPROBAR, no para escribir.
//
// ── EL ORDEN Y LOS BLOQUEOS ────────────────────────────────────────────────
//
// Del último registro al primero. Una operación queda BLOQUEADA, con su
// motivo, si:
//   · no tiene una anulación en el ERP (`COMO_SE_REVIERTE` lo dice, una por
//     herramienta, y un candado exige que estén todas);
//   · después de la prueba alguien de afuera tocó lo mismo: un movimiento del
//     libro de stock, de costos o de precios sobre el mismo producto, o una
//     operación de la Bitácora sobre la misma entidad, que no son de la prueba
//     (volverla pisaría lo que hizo otro);
//   · depende de una operación posterior de la prueba que quedó bloqueada;
//   · la previsualización de su anulación la rechaza (la regla del módulo).
//
// ── LO QUE QUEDA ───────────────────────────────────────────────────────────
//
// Revertir no es borrar la historia: un gasto anulado queda anulado, la caja
// conserva el retiro y su contramovimiento, el libro conserva el movimiento y
// su vuelta. Cada entrada dice qué queda, y la comprobación lo separa de una
// diferencia de verdad.

import { jsonEstable } from "@/lib/mcp/confirmaciones";
import { enDosPasos } from "@/lib/mcp/herramientasDeshacer";
import { mensajeDeError, respuestaOk } from "@/lib/mcp/resultado";
import { nombreDePrevisualizacion } from "@/lib/mcp/dosPasos";
import { filaParaPrueba, registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { ESTADO_PRUEBA, ESTADO_REGISTRO, capturaSuelta, comoElUsuario, libroDeLaCaptura, vistaDePrueba } from "@/lib/mcp/pruebaErp";

export const motivoDeReversion = (pruebaId) => `Reversión de prueba ${pruebaId}`;

/** Qué se decide con cada registro. */
export const DECISION = Object.freeze({
  REVERTIR: "REVERTIR",
  BLOQUEADA: "BLOQUEADA",
  // No hay nada que ejecutar: no cambió nada, o ya se revirtió, o la vuelve
  // atrás la reversión de otra operación de la prueba, o lo que dejó queda.
  SIN_CAMBIOS: "SIN_CAMBIOS",
  YA_REVERTIDA: "YA_REVERTIDA",
  CUBIERTA: "CUBIERTA",
  QUEDA: "QUEDA",
});

const ES_UNA_ANULACION =
  "Es una anulación o un deshacer: el ERP no tiene cómo volver atrás una anulación, y lo que anuló queda anulado.";

const creadas = (r, tabla) => (r.filas ?? []).filter((f) => f.tabla === tabla && f.tipo === "creado" && f.id != null).map((f) => Number(f.id));
const localDe = (r, prueba) => r.argumentos?.localId ?? prueba.localId ?? undefined;
const conMotivo = (prueba, args) => ({ ...args, motivo: motivoDeReversion(prueba.id) });

/** Las operaciones de costo y precio que escribió el registro, de sus libros. */
async function operacionesDePrecio(db, r) {
  const versiones = (t) => (r.libro?.[t] ?? []).map((v) => BigInt(v));
  const filas = [
    ...(await db.precioVentaVersion.findMany({ where: { version: { in: versiones("PrecioVentaVersion") } }, select: { operacion: true } })),
    ...(await db.costoBaseVersion.findMany({ where: { version: { in: versiones("CostoBaseVersion") } }, select: { operacion: true } })),
    ...(await db.costoUbicacionVersion.findMany({ where: { version: { in: versiones("CostoUbicacionVersion") } }, select: { operacion: true } })),
  ];
  const ops = [...new Set(filas.map((f) => f.operacion).filter(Boolean))];
  if (!ops.length && r.resultado?.updateId) ops.push(`masivo:${r.resultado.updateId}`);
  return ops;
}

/**
 * Lo que el editor de productos (`app/api/productos/editar/[id]`) escribe en la
 * fila del local además del precio, y `deshacer_cambio_precio` no vuelve: es
 * del editor, no de la prueba. Cada campo dice por qué la diferencia no cambia
 * lo que se ve, y solo cuando lo comprueba; si no, queda como diferencia.
 */
const LO_QUE_DEJA_EL_EDITOR = {
  ProductoLocal: {
    precioRevisadoAt: async () => "cambiar el precio cuenta como revisarlo, y el deshacer no borra esa marca.",
    nombre: async ({ db, fila, antes }) => {
      const base = await db.productoBase.findUnique({ where: { id: fila.baseId }, select: { nombre: true } });
      return base?.nombre === antes ? "el editor deja vacío el nombre propio del local; se sigue viendo el mismo, el de la base." : null;
    },
    descripcion: async ({ db, fila, antes }) => {
      const base = await db.productoBase.findUnique({ where: { id: fila.baseId }, select: { descripcion: true } });
      return (base?.descripcion ?? null) === (antes ?? null) ? "el editor deja vacía la descripción propia del local; se sigue viendo la de la base." : null;
    },
    recargoServicioPct: async ({ db, fila }) => {
      const base = await db.productoBase.findUnique({ where: { id: fila.baseId }, select: { modalidad: true } });
      return base?.modalidad !== "IMPORTE_VARIABLE" ? "el recargo solo lo leen los servicios, y este producto no es uno." : null;
    },
  },
};

const deshacerPrecio = (permanentes) => ({
  inversas: async (r, { db, prueba }) => {
    const ops = await operacionesDePrecio(db, r);
    if (!ops.length) return { bloqueo: "No cambió costo ni precio, y el ERP no tiene un deshacer de los demás datos de la ficha." };
    return ops.map((operacion) => ({ herramienta: "deshacer_cambio_precio", args: conMotivo(prueba, { operacion, localId: localDe(r, prueba) }) }));
  },
  explicar: LO_QUE_DEJA_EL_EDITOR,
  permanentes: ["La historia de precios conserva el cambio y su deshacer.", "La fila del local queda marcada como precio revisado.", ...permanentes],
});

/**
 * CÓMO SE REVIERTE CADA HERRAMIENTA QUE ESCRIBE. Una entrada por cada una:
 * `inversas(registro, ayuda)` devuelve las anulaciones del módulo que la
 * vuelven atrás (o `{ bloqueo }`, `{ queda }`, `{ cubierta }`), `bloqueo` dice
 * por qué no se puede, `quedan` las tablas cuyas filas creadas siguen ahí
 * después de anular (y por qué), y `permanentes` lo que no vuelve.
 */
export const COMO_SE_REVIERTE = Object.freeze({
  armar_carrito_pos: {
    inversas: (r, { prueba }) =>
      r.resultado?.ventaEnEspera && !r.resultado?.nota
        ? [{ herramienta: "descartar_venta_en_espera", args: conMotivo(prueba, { localId: localDe(r, prueba), venta: Number(r.resultado.ventaEnEspera) }) }]
        : [],
    permanentes: ["El número de la venta en espera queda usado."],
  },
  editar_venta_en_espera: {
    inversas: (r, { creadoEnLaPrueba }) => {
      const venta = Number(r.argumentos?.venta);
      if (creadoEnLaPrueba("VentaEnEspera", venta)) return { cubierta: `La vuelve atrás el descarte de la venta en espera #${venta}, creada en esta misma prueba.` };
      return { bloqueo: "El ERP no tiene un deshacer de la edición de una venta en espera: descartarla no la devuelve a como estaba." };
    },
    permanentes: [],
  },
  registrar_gasto: {
    inversas: (r, { prueba }) =>
      creadas(r, "Gasto").map((gasto) => ({ herramienta: "anular_gasto", args: conMotivo(prueba, { localId: localDe(r, prueba), gasto }) })),
    quedan: {
      Gasto: "El gasto queda en Finanzas, marcado como anulado.",
      PagoGasto: "El pago queda, anulado y con su contramovimiento.",
      CajaMovimiento: "La caja conserva el retiro y su contramovimiento de anulación.",
    },
    permanentes: ["El gasto y su pago quedan en Finanzas marcados como anulados.", "Si fue en efectivo, la caja conserva el retiro y su contramovimiento: el efectivo esperado vuelve, la lista de movimientos no."],
  },
  registrar_pago_proveedor: {
    inversas: (r, { prueba }) =>
      creadas(r, "PagoProveedor").map((pago) => ({ herramienta: "anular_pago_proveedor", args: conMotivo(prueba, { localId: localDe(r, prueba), pago }) })),
    quedan: {
      PagoProveedor: "El pago queda, marcado como anulado.",
      CajaMovimiento: "La caja conserva el retiro y su contramovimiento de anulación.",
    },
    permanentes: ["El pago queda marcado como anulado; si fue en efectivo, la caja conserva el retiro y su contramovimiento."],
  },
  contar_stock: {
    // Los conteos con deshacer_conteo; los límites que trajo (2026-12-09), con
    // deshacer_limites_stock y la operación que devolvió: deshacer_conteo no
    // los toca. Un renglón de solo límites no se contó.
    inversas: (r, { prueba }) => {
      const renglones = (r.argumentos?.renglones ?? []).filter((x) => x?.texto && !x.excluir && [x.cantidad, x.bultos, x.sueltas, x.kg].some((v) => v !== undefined && v !== null));
      const inversas = [];
      if (r.resultado?.operacionLimites) {
        inversas.push({ herramienta: "deshacer_limites_stock", args: conMotivo(prueba, { localId: localDe(r, prueba), operacion: r.resultado.operacionLimites }) });
      }
      if (renglones.length) {
        inversas.push({
          herramienta: "deshacer_conteo",
          args: conMotivo(prueba, { localId: localDe(r, prueba), productos: renglones.map((x) => ({ texto: x.texto, ...(x.productoId ? { productoId: x.productoId } : {}) })) }),
        });
      }
      return inversas;
    },
    quedan: {
      ConteoControlStock: "El conteo queda en el control, marcado como borrado.",
      AuditoriaStock: "El registro de auditoría del ajuste queda: es la historia del Control de stock.",
      ControlStock: "El control de stock que abrió la prueba queda abierto: lo termina el usuario en la pantalla.",
    },
    permanentes: ["El libro de stock conserva el conteo y su vuelta.", "El control de stock que abrió el conteo, si lo abrió, queda abierto."],
  },
  cambiar_precio_venta: deshacerPrecio([]),
  cambiar_costo: deshacerPrecio([]),
  editar_producto: deshacerPrecio(["Lo que la edición cambió además del costo y el precio (nombre, códigos, categoría…) queda: el ERP no tiene un deshacer de la ficha."]),
  actualizar_costos_masivo: deshacerPrecio(["La actualización masiva queda en su historial."]),
  actualizar_precios_masivo: deshacerPrecio(["La actualización masiva queda en su historial."]),
  procesar_lista_precios: {
    inversas: (r, { prueba }) => {
      const lista = Number(/\/listas\/(\d+)/.exec(String(r.resultado?.link ?? ""))?.[1]);
      if (r.resultado?.previsualizacion || !r.resultado?.aplicados?.some?.((a) => a.aplicado)) {
        return lista ? { queda: `La previsualización dejó importada la lista #${lista} sin aplicar: queda en Listas de proveedor.` } : [];
      }
      if (!lista) return { bloqueo: "No encontré el número de la lista aplicada en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_lista_proveedor", args: conMotivo(prueba, { lista, localId: localDe(r, prueba) }) }];
    },
    quedan: { ImportacionListaProveedor: "La lista importada queda en Listas de proveedor, revertida." },
    permanentes: ["La lista importada queda en Listas de proveedor, revertida; los vínculos de código que aprendió quedan."],
  },
  crear_pedido_proveedor: {
    inversas: (r, { prueba }) =>
      r.resultado?.pedidoId ? [{ herramienta: "anular_pedido_proveedor", args: conMotivo(prueba, { pedido: Number(r.resultado.pedidoId), localId: localDe(r, prueba) }) }] : [],
    quedan: { PedidoProveedor: "El pedido queda, anulado." },
    permanentes: ["El pedido a proveedor queda anulado, con su número."],
  },
  // ── COMPRAS DESDE EL CHAT (2026-12-10) ─────────────────────────────────
  //
  // Revertir solo usa anulaciones del ERP, y una edición no tiene anulación:
  // si el pedido nació en la prueba lo vuelve atrás anularlo; si no, la
  // edición queda y se dice qué cambió, con el antes que guarda el resultado.
  editar_pedido_proveedor: {
    inversas: (r, { creadoEnLaPrueba }) => {
      const pedido = Number(r.resultado?.pedido ?? r.argumentos?.pedido);
      if (!r.resultado?.aplicado || !pedido) return [];
      if (creadoEnLaPrueba("PedidoProveedor", pedido)) return { cubierta: `La vuelve atrás la anulación del pedido #${pedido}, creado en esta misma prueba.` };
      const antes = (r.resultado.antes ?? []).map((l) => `producto ${l.productoId}: ${l.cantidad} ${l.unidad}${l.precio == null ? "" : ` a $${l.precio}`}`).join("; ");
      return {
        bloqueo:
          `El ERP no tiene una anulación para una edición de pedido: el #${pedido} queda como lo dejó la prueba. ` +
          `Antes de editarlo tenía ${antes || "ningún producto"}; se vuelve a eso con editar_pedido_proveedor, o se anula con anular_pedido_proveedor si no va.`,
      };
    },
    permanentes: [],
  },
  cambiar_estado_pedido_proveedor: {
    inversas: (r, { creadoEnLaPrueba }) => {
      const pedido = Number(r.resultado?.pedido ?? r.argumentos?.pedido);
      if (!r.resultado?.aplicado || !pedido) return [];
      if (creadoEnLaPrueba("PedidoProveedor", pedido)) return { cubierta: `La vuelve atrás la anulación del pedido #${pedido}, creado en esta misma prueba.` };
      return { bloqueo: `El ERP no vuelve un pedido a borrador ni lo desconfirma: el #${pedido} queda ${r.resultado.estado}. Si no va a llegar, se anula con anular_pedido_proveedor.` };
    },
    permanentes: [],
  },
  // Confirmar una recepción se vuelve atrás con su anulación, con todo lo
  // suyo. Si la recepción se preparó en esta misma prueba, la anula la
  // reversión de esa preparación (que ve que se confirmó).
  confirmar_recepcion: {
    inversas: (r, { prueba, creadoEnLaPrueba }) => {
      const recepcion = Number(r.resultado?.recepcion ?? r.argumentos?.recepcion);
      if (!r.resultado?.aplicado || !recepcion) return [];
      if (creadoEnLaPrueba("PedidoProveedor", recepcion)) {
        return { cubierta: `La vuelve atrás la reversión de la recepción #${recepcion}, preparada en esta misma prueba: como está confirmada, la anula.` };
      }
      return [{ herramienta: "anular_recepcion", args: conMotivo(prueba, { recepcion, localId: localDe(r, prueba) }) }];
    },
    quedan: {
      CuentaPorPagarProveedor: "La cuenta por pagar queda, anulada con la recepción.",
      PedidoProveedor: "El pedido queda, anulado con su recepción.",
    },
    permanentes: ["La recepción queda anulada con su factura y su cuenta por pagar; el libro de stock y el de costos conservan la recepción y su anulación.", "Las decisiones de precio de cada renglón quedan guardadas en la factura anulada."],
  },
  armar_pedido_deposito: {
    inversas: (r, { prueba, creadoEnLaPrueba }) => {
      const pedido = Number(r.resultado?.pedido);
      if (!pedido) return [];
      if (!creadoEnLaPrueba("PosTransferencia", pedido)) {
        return { bloqueo: `El pedido al depósito #${pedido} ya existía antes de la prueba: cancelarlo se llevaría también lo que no es de la prueba.` };
      }
      return [{ herramienta: "cancelar_pedido_deposito", args: conMotivo(prueba, { pedido, localId: localDe(r, prueba) }) }];
    },
    quedan: { PosTransferencia: "El pedido queda, cancelado." },
    permanentes: ["El pedido al depósito queda cancelado, con su número."],
  },
  preparar_pedido_deposito: {
    bloqueo: "El ERP no tiene un deshacer de lo preparado en el depósito: los renglones quedan como los dejó la prueba. Si ya se envió, se cancela la transferencia aparte.",
  },
  preparar_recepcion_factura: {
    inversas: async (r, { db, prueba, creadoEnLaPrueba }) => {
      const rec = r.resultado?.recepcion;
      if (!rec?.pedidoId) return [];
      // ── LA SEGUNDA LLAMADA ES LA MISMA RECEPCIÓN (2026-12-07) ─────────────
      //
      // Elegir el producto de un renglón pendiente vuelve a llamar a preparar
      // sobre la factura ya preparada (`yaEstaba`): completa la misma
      // recepción, no crea otra. Si esa recepción nació en esta prueba, la
      // revierte la reversión de la primera llamada —borrar si sigue
      // preparada, anular_recepcion si se confirmó—, que se lleva también los
      // renglones que esta completó. Si nació antes de la prueba, revertirla
      // se llevaría lo que no es de la prueba.
      if (r.resultado?.yaEstaba) {
        if (creadoEnLaPrueba("PedidoProveedor", rec.pedidoId)) {
          return {
            cubierta: `Completa la recepción #${rec.pedidoId}, preparada en esta misma prueba: la vuelve atrás la reversión de esa recepción, como una sola.`,
            // Elegir el producto enseña el código del proveedor (y puede dar
            // de baja el par viejo que lo reconocía): ninguna de las dos
            // anulaciones lo desaprende.
            permanentes: ["El código del proveedor queda vinculado al producto elegido, y el par que lo reconocía antes, si lo había, queda dado de baja."],
          };
        }
        return { bloqueo: `La recepción #${rec.pedidoId} ya estaba preparada antes de la prueba: revertirla se llevaría también lo que no es de la prueba.` };
      }
      // ── SI LA RECEPCIÓN SE CONFIRMÓ, SE ANULA (2026-12-07) ────────────────
      //
      // Confirmada (desde la pantalla, dentro de la prueba), ya movió stock,
      // costos y deuda: borrar el comprobante no se puede y no alcanzaría. La
      // vuelve atrás la anulación de la recepción, con todo lo suyo.
      const pedido = await db.pedidoProveedor.findUnique({ where: { id: Number(rec.pedidoId) }, select: { estado: true, recepcionAnuladaEn: true } });
      // Ya anulada y sin marcar (una reversión que se cortó después de
      // anularla): el paso es el mismo, y el plan lo reconoce como hecho.
      if (recepcionConfirmada(pedido) || pedido?.recepcionAnuladaEn) {
        return [{ herramienta: "anular_recepcion", args: conMotivo(prueba, { recepcion: Number(rec.pedidoId), localId: localDe(r, prueba) }) }];
      }
      return [
        {
          herramienta: "borrar_recepcion_preparada",
          args: conMotivo(prueba, { recepcion: Number(rec.pedidoId), ...(rec.comprobanteId ? { comprobante: Number(rec.comprobanteId) } : {}), localId: localDe(r, prueba) }),
        },
      ];
    },
    // La confirmación de la pantalla escribe stock, costos y una fila
    // "compra.recibir" sobre el pedido, y nada de eso bloquea la reversión:
    // preparar no deja filas en los libros ni en la Bitácora (medido contra
    // Postgres, `scripts/pruebas-db/anularRecepcion.mjs` sección F), así que no
    // hay nada propio con qué compararlas como "posteriores de afuera".
    quedan: {
      PedidoProveedor: "El pedido que nació con la factura queda: borrar la recepción solo borra el comprobante; si se había confirmado, queda anulado con su recepción.",
      // Solo si la recepción se había confirmado: anularla no borra nada.
      ComprobanteProveedor: "La factura queda, anulada con la recepción.",
      ComprobanteLinea: "El renglón queda en la factura anulada.",
      PedidoProveedorDetalle: "La línea queda en el pedido anulado, con lo que se había recibido.",
    },
    permanentes: [
      "El pedido a proveedor que nació con la factura queda.",
      "Si la recepción se confirmó: queda anulada con su factura y su cuenta por pagar, y el libro de stock y el de costos conservan la recepción y su anulación.",
    ],
  },
  reprocesar_macheo_recepcion: {
    // Completa los renglones sin producto de una recepción ya preparada (Arcor
    // #1085, 2026-12-16): la misma idea que la segunda llamada a preparar.
    inversas: (r, { creadoEnLaPrueba }) => {
      if (!r.resultado?.aplicado) return [];
      const rec = Number(r.argumentos?.recepcion);
      if (creadoEnLaPrueba("PedidoProveedor", rec)) {
        return { cubierta: `Completa la recepción #${rec}, preparada en esta misma prueba: la vuelve atrás la reversión de esa recepción, como una sola.` };
      }
      return { bloqueo: `La recepción #${rec} ya estaba preparada antes de la prueba, y el ERP no tiene un deshacer del reproceso: los renglones quedan con el producto asignado (se quita a mano desde Recibir mercadería).` };
    },
    permanentes: ["La Bitácora conserva el reproceso."],
  },
  editar_renglon_recepcion: {
    // La lectura de renglones de una recepción preparada (DAB #1104,
    // 2026-12-16): su deshacer devuelve cada renglón a lo que tenía antes de
    // la primera edición.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      const rec = Number(r.argumentos?.recepcion);
      const lineaIds = (r.argumentos?.renglones ?? []).map((x) => Number(x.lineaId)).filter((x) => x > 0);
      return [{ herramienta: "deshacer_edicion_renglon_recepcion", args: conMotivo(prueba, { recepcion: rec, lineaIds, localId: localDe(r, prueba) }) }];
    },
    permanentes: ["La Bitácora conserva la edición y su deshacer."],
  },
  deshacer_edicion_renglon_recepcion: { bloqueo: ES_UNA_ANULACION },
  dividir_renglon_recepcion: {
    // De un solo paso: se corre directo al confirmar, nunca al previsualizar.
    unPaso: true,
    inversas: (r, { prueba }) =>
      r.argumentos?.lineaId ? [{ herramienta: "deshacer_division_renglon", args: { lineaId: Number(r.argumentos.lineaId), localId: localDe(r, prueba) } }] : [],
    sinMotivo: "Deshacer la división no recibe motivo (la ruta solo toma el renglón): la Bitácora la muestra con origen MCP y la prueba la guarda en su registro.",
    permanentes: [],
  },
  crear_producto: {
    bloqueo: "El ERP no tiene cómo borrar o deshacer el alta de un producto: queda creado (se puede desactivar a mano desde Productos).",
  },
  corregir_codigo_proveedor: {
    // La operación de la Bitácora que devolvió la corrección: el deshacer la
    // vuelve atrás entera, y respeta lo que alguien de afuera tocó después.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.operacion) return { bloqueo: "No encontré la operación de la corrección en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_correccion_codigo", args: conMotivo(prueba, { operacion: r.resultado.operacion, localId: localDe(r, prueba) }) }];
    },
    permanentes: ["La Bitácora conserva la corrección y su deshacer."],
  },
  cambiar_presentacion: {
    // La operación de la Bitácora: el deshacer vuelve factor, unidad, costos,
    // precios y el ajuste de stock, y respeta lo que alguien tocó después.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.operacion) return { bloqueo: "No encontré la operación del cambio de presentación en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_cambio_presentacion", args: conMotivo(prueba, { operacion: r.resultado.operacion, localId: localDe(r, prueba) }) }];
    },
    permanentes: ["La Bitácora conserva el cambio de presentación y su deshacer; el Libro de Costos, la historia de precios y el libro de stock, sus dos versiones."],
  },
  deshacer_cambio_presentacion: { bloqueo: ES_UNA_ANULACION },
  cambiar_configuracion_operativa: {
    // La operación de la Bitácora: el deshacer vuelve cada campo, y respeta lo
    // que alguien cambió después (2026-12-15).
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.operacion) return { bloqueo: "No encontré la operación del cambio de configuración en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_cambio_configuracion_operativa", args: conMotivo(prueba, { operacion: r.resultado.operacion, localId: localDe(r, prueba) }) }];
    },
    permanentes: ["La Bitácora conserva el cambio de configuración y su deshacer."],
  },
  deshacer_cambio_configuracion_operativa: { bloqueo: ES_UNA_ANULACION },
  unificar_productos: {
    // La operación de la Bitácora: el deshacer reactiva los duplicados, les
    // devuelve códigos, vínculos y las unidades que pasaron al principal.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.operacion) return { bloqueo: "No encontré la operación de la unificación en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_unificacion", args: conMotivo(prueba, { operacion: r.resultado.operacion, localId: localDe(r, prueba) }) }];
    },
    permanentes: ["La Bitácora conserva la unificación y su deshacer; el libro de stock, los dos movimientos de cada ubicación (unificación y deshacer)."],
  },
  deshacer_unificacion: { bloqueo: ES_UNA_ANULACION },
  deshacer_cambio_precio: { bloqueo: ES_UNA_ANULACION },
  deshacer_division_renglon: { bloqueo: ES_UNA_ANULACION },
  descartar_venta_en_espera: { bloqueo: ES_UNA_ANULACION },
  anular_pedido_proveedor: { bloqueo: ES_UNA_ANULACION },
  cancelar_pedido_deposito: { bloqueo: ES_UNA_ANULACION },
  borrar_recepcion_preparada: { bloqueo: ES_UNA_ANULACION },
  anular_venta: { bloqueo: ES_UNA_ANULACION },
  cancelar_transferencia: { bloqueo: ES_UNA_ANULACION },
  deshacer_lista_proveedor: { bloqueo: ES_UNA_ANULACION },
  deshacer_conteo: { bloqueo: ES_UNA_ANULACION },
  anular_gasto: { bloqueo: ES_UNA_ANULACION },
  anular_pago_proveedor: { bloqueo: ES_UNA_ANULACION },
  anular_recepcion: { bloqueo: ES_UNA_ANULACION },
  deshacer_correccion_codigo: { bloqueo: ES_UNA_ANULACION },
  configurar_limites_stock: {
    // La operación de la Bitácora (limites:N): el deshacer vuelve cada
    // producto a sus límites y respeta lo que alguien cambió después.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.operacion) return { bloqueo: "No encontré la operación del cambio de límites en lo que contestó la herramienta." };
      return [{ herramienta: "deshacer_limites_stock", args: conMotivo(prueba, { operacion: r.resultado.operacion, localId: localDe(r, prueba) }) }];
    },
    quedan: {
      StockLocal: "La fila de stock que se creó en cero para guardar el límite queda, en cero y sin límites.",
      AuditoriaStock: "El registro de auditoría de cada cambio de límites queda: es la historia del producto.",
    },
    permanentes: ["La Bitácora conserva el cambio de límites y su deshacer.", "Un producto sin límites que pasó a tenerlos queda marcado como configurado."],
  },
  deshacer_limites_stock: { bloqueo: ES_UNA_ANULACION },
  finalizar_control_stock: {
    // Terminar no tiene vuelta: el control queda terminado. Lo que sí se
    // deshace es la puesta en cero, con deshacer_conteo y el controlId.
    inversas: (r, { prueba }) => {
      if (!r.resultado?.aplicado) return [];
      if (!r.resultado?.puestosEnCero) return { queda: `El control #${r.resultado.controlId} queda terminado: no puso nada en cero, y el ERP no reabre un control.` };
      return [{ herramienta: "deshacer_conteo", args: conMotivo(prueba, { localId: localDe(r, prueba), controlId: Number(r.resultado.controlId), todosLosPuestosEnCero: true }) }];
    },
    quedan: {
      DiferenciaControlStock: "El informe congelado del control queda: es la foto del cierre.",
      AuditoriaStock: "El registro de auditoría de cada puesta en cero y de su deshacer queda.",
    },
    permanentes: ["El control queda terminado: el ERP no reabre un control.", "La Bitácora conserva el cierre y el deshacer de la puesta en cero; el libro de stock, los dos movimientos."],
  },
});

/** ¿El pedido es una recepción confirmada y vigente? */
function recepcionConfirmada(pedido) {
  return pedido?.estado === "RECIBIDO" && !pedido.recepcionAnuladaEn;
}

// ── ¿LA ANULACIÓN YA ESTÁ HECHA? (2026-12-07) ──────────────────────────────
//
// Cada paso se anota apenas termina, pero la anulación corre en la
// transacción de su módulo y la marca en otra: si el proceso se corta entre
// las dos, al volver la anulación está hecha y el registro no lo dice. Antes
// de cada paso se deja el paso como `pendiente`; al volver, si el pendiente
// ya se ve hecho EN EL ERP —por su estado, que escribió la misma transacción
// que la anulación—, se da por hecho y no se corre de nuevo (correrlo
// rechazaría "ya anulado" y la prueba quedaba bloqueada para siempre).
//
// Una por anulación que se puede leer del estado sin interpretar nada. La que
// no está acá (deshacer un conteo, un precio, una lista, una división, borrar
// una recepción preparada, cancelar un pedido al depósito) no se adivina: su
// pendiente se vuelve a previsualizar y, si el módulo la rechaza, queda
// bloqueada con el motivo del módulo.
export const YA_HECHA = Object.freeze({
  anular_gasto: async (a, db) =>
    a.pago
      ? (await db.pagoGasto.findUnique({ where: { id: Number(a.pago) }, select: { anuladoEn: true } }))?.anuladoEn != null
      : (await db.gasto.findUnique({ where: { id: Number(a.gasto) }, select: { anuladoEn: true } }))?.anuladoEn != null,
  anular_pago_proveedor: async (a, db) =>
    a.pago != null && (await db.pagoProveedor.findUnique({ where: { id: Number(a.pago) }, select: { anuladoEn: true } }))?.anuladoEn != null,
  anular_pedido_proveedor: async (a, db) =>
    (await db.pedidoProveedor.findUnique({ where: { id: Number(a.pedido) }, select: { estado: true } }))?.estado === "ANULADO",
  anular_recepcion: async (a, db) =>
    (await db.pedidoProveedor.findUnique({ where: { id: Number(a.recepcion) }, select: { recepcionAnuladaEn: true } }))?.recepcionAnuladaEn != null,
  // Descartar BORRA la venta en espera: que no exista es que se descartó.
  descartar_venta_en_espera: async (a, db) => a.venta != null && (await db.ventaEnEspera.findUnique({ where: { id: Number(a.venta) }, select: { id: true } })) === null,
});

/** La identidad de un paso: su anulación y sus argumentos. */
export const clavePaso = (paso) => jsonEstable([paso.herramienta, paso.args ?? {}]);

/** ¿El pendiente que dejó una reversión cortada ya se ve hecho en el ERP? */
async function pendienteYaHecho(db, pendiente) {
  const ya = pendiente ? YA_HECHA[pendiente.herramienta] : null;
  return ya ? await ya(pendiente.args ?? {}, db) : false;
}

// ── LO QUE TOCÓ CADA REGISTRO ──────────────────────────────────────────────

/** Las filas de los libros que escribió un registro (o una reversión). */
async function filasDelLibro(db, libro = {}) {
  const ids = (t) => (libro?.[t] ?? []).map(Number);
  const vers = (t) => (libro?.[t] ?? []).map((v) => BigInt(v));
  return {
    stock: await db.movimientoStock.findMany({ where: { id: { in: ids("MovimientoStock") } }, orderBy: { id: "asc" } }),
    precio: await db.precioVentaVersion.findMany({ where: { version: { in: vers("PrecioVentaVersion") } }, orderBy: { version: "asc" } }),
    costoBase: await db.costoBaseVersion.findMany({ where: { version: { in: vers("CostoBaseVersion") } }, orderBy: { version: "asc" } }),
    costoUbicacion: await db.costoUbicacionVersion.findMany({ where: { version: { in: vers("CostoUbicacionVersion") } }, orderBy: { version: "asc" } }),
  };
}

/** Las claves de lo que tocó: para encadenar bloqueos entre registros de la prueba. */
function clavesDe(r, libro) {
  const claves = new Set((r.filas ?? []).filter((f) => f.id != null).map((f) => `${f.tabla}:${f.id}`));
  for (const m of libro.stock) claves.add(`stock:${m.stockLocalId}`);
  for (const p of libro.precio) claves.add(`precio:${p.productoBaseId}:${p.localId ?? ""}`);
  for (const c of libro.costoBase) claves.add(`costo:${c.productoBaseId}`);
  for (const c of libro.costoUbicacion) claves.add(`costoUbicacion:${c.productoLocalId}`);
  return claves;
}

const fecha = (d) => (d ? new Date(d).toISOString().slice(0, 16).replace("T", " ") : "");
const deQuien = (origen, ref) => `${origen}${ref ? ` ${ref}` : ""}`;

/**
 * Lo que alguien de afuera hizo DESPUÉS sobre lo mismo. `propios` son las
 * filas de los libros y de la Bitácora que escribió la prueba (sus
 * operaciones y sus reversiones): esas no bloquean.
 */
async function posterioresDeAfuera(db, r, libro, propios) {
  const motivos = [];
  const porClave = (filas, clave, id) => {
    const m = new Map();
    for (const f of filas) m.set(clave(f), (m.get(clave(f)) ?? 0n) < BigInt(id(f)) ? BigInt(id(f)) : m.get(clave(f)));
    return m;
  };
  for (const [stockLocalId, hasta] of porClave(libro.stock, (m) => m.stockLocalId, (m) => m.id)) {
    const otro = await db.movimientoStock.findFirst({
      where: { stockLocalId, id: { gt: Number(hasta), notIn: propios.MovimientoStock } },
      orderBy: { id: "asc" },
    });
    if (otro) {
      const prod = await db.productoLocal.findUnique({ where: { id: otro.productoLocalId }, select: { nombre: true } });
      motivos.push(
        `El stock de ${prod?.nombre ?? `#${otro.productoLocalId}`} se movió después, fuera de la prueba (${deQuien(otro.origen, otro.origenRef)}, ${fecha(otro.instante)}): volverlo pisaría ese movimiento.`
      );
    }
  }
  for (const [clave, hasta] of porClave(libro.precio, (p) => `${p.productoBaseId}:${p.localId ?? ""}`, (p) => p.version)) {
    const [productoBaseId, localId] = clave.split(":");
    const otro = await db.precioVentaVersion.findFirst({
      where: { productoBaseId: Number(productoBaseId), localId: localId ? Number(localId) : null, version: { gt: hasta, notIn: propios.PrecioVentaVersion } },
      orderBy: { version: "asc" },
    });
    if (otro) motivos.push(`El precio de venta del producto #${productoBaseId} cambió después, fuera de la prueba (${deQuien(otro.origen, otro.operacion)}, ${fecha(otro.instante)}).`);
  }
  for (const [productoBaseId, hasta] of porClave(libro.costoBase, (c) => c.productoBaseId, (c) => c.version)) {
    const otro = await db.costoBaseVersion.findFirst({
      where: { productoBaseId, version: { gt: hasta, notIn: propios.CostoBaseVersion } },
      orderBy: { version: "asc" },
    });
    if (otro) motivos.push(`El costo del producto #${productoBaseId} cambió después, fuera de la prueba (${deQuien(otro.origen, otro.operacion)}, ${fecha(otro.instante)}).`);
  }
  for (const [productoLocalId, hasta] of porClave(libro.costoUbicacion, (c) => c.productoLocalId, (c) => c.version)) {
    const otro = await db.costoUbicacionVersion.findFirst({
      where: { productoLocalId, version: { gt: hasta, notIn: propios.CostoUbicacionVersion } },
      orderBy: { version: "asc" },
    });
    if (otro) motivos.push(`El costo del producto en la ubicación #${otro.localId} cambió después, fuera de la prueba (${deQuien(otro.origen, otro.operacion)}, ${fecha(otro.instante)}).`);
  }
  const suyas = (r.bitacoraIds ?? []).length
    ? await db.auditoriaBitacora.findMany({ where: { id: { in: r.bitacoraIds } }, select: { id: true, entidad: true, entidadId: true } })
    : [];
  const vistas = new Set();
  for (const b of suyas) {
    if (!b.entidadId || vistas.has(`${b.entidad}:${b.entidadId}`)) continue;
    vistas.add(`${b.entidad}:${b.entidadId}`);
    const otra = await db.auditoriaBitacora.findFirst({
      where: { entidad: b.entidad, entidadId: b.entidadId, id: { gt: b.id, notIn: propios.bitacora } },
      orderBy: { id: "asc" },
    });
    if (otra) motivos.push(`Después hubo otra operación sobre ${otra.entidadNombre ?? `${b.entidad} ${b.entidadId}`}, fuera de la prueba: ${otra.accion} (${otra.origen ?? "pantalla"}, ${fecha(otra.createdAt)}).`);
  }
  return motivos;
}

/** Todo lo que escribió la prueba, sus operaciones y sus reversiones. */
function propiosDeLaPrueba(registros) {
  const p = { MovimientoStock: [], PrecioVentaVersion: [], CostoBaseVersion: [], CostoUbicacionVersion: [], bitacora: [] };
  const sumar = (libro, bitacora) => {
    p.MovimientoStock.push(...(libro?.MovimientoStock ?? []).map(Number));
    for (const t of ["PrecioVentaVersion", "CostoBaseVersion", "CostoUbicacionVersion"]) p[t].push(...(libro?.[t] ?? []).map((v) => BigInt(v)));
    p.bitacora.push(...(bitacora ?? []).map(Number));
  };
  for (const r of registros) {
    sumar(r.libro, r.bitacoraIds);
    sumar(r.reversion?.libro, r.reversion?.bitacoraIds);
  }
  return p;
}

const sinCambios = (r) => !(r.filas ?? []).length && !(r.bitacoraIds ?? []).length && Object.values(r.libro ?? {}).every((v) => !v?.length);

/** Lo que mostró una previsualización, sin lo que cambia en cada llamada. */
const sinVolatiles = (datos) => {
  if (!datos || typeof datos !== "object") return datos ?? null;
  const { confirmacionId, venceEn, mensaje, ...resto } = datos;
  return JSON.parse(jsonEstable(resto));
};

// ── EL PLAN ────────────────────────────────────────────────────────────────

/**
 * Qué se haría con cada registro de la prueba, del último al primero. Corre la
 * PREVISUALIZACIÓN de cada anulación (que no escribe en el ERP), salvo las de
 * un solo paso y las que dependen de revertir antes otra de la prueba.
 */
export async function planDeReversion(ctx, prueba) {
  const { db } = ctx;
  const registros = await db.pruebaErpRegistro.findMany({ where: { pruebaId: prueba.id }, orderBy: { id: "desc" } });
  const llamadas = new Map(
    (await db.mcpLlamada.findMany({ where: { id: { in: registros.map((r) => r.mcpLlamadaId).filter(Boolean) } } })).map((l) => [l.id, l])
  );
  for (const r of registros) {
    const l = llamadas.get(r.mcpLlamadaId);
    r.argumentos = l?.argumentos ?? {};
    r.resultado = l?.resultado ?? {};
  }
  const propios = propiosDeLaPrueba(registros);
  const creadoEnLaPrueba = (tabla, id) => registros.some((r) => creadas(r, tabla).includes(Number(id)));
  const bloqueadas = new Map(); // clave → registro que la bloquea
  const aRevertir = new Map(); // clave → registro posterior que se revierte antes
  const items = [];

  for (const r of registros) {
    const item = { registroId: r.id, herramienta: r.herramienta, cuando: r.creadoEn.toISOString(), decision: null, motivos: [], comoSeRevierte: [], permanentes: [] };
    items.push(item);
    if (r.revertidoEn) {
      item.decision = DECISION.YA_REVERTIDA;
      continue;
    }
    if (r.estado !== ESTADO_REGISTRO.ANOTADO) {
      item.decision = DECISION.BLOQUEADA;
      item.motivos.push("La llamada no terminó de anotarse (el proceso se cortó mientras corría): no se sabe qué dejó.");
      continue;
    }
    if (sinCambios(r)) {
      item.decision = DECISION.SIN_CAMBIOS;
      continue;
    }
    const entrada = COMO_SE_REVIERTE[r.herramienta];
    const libro = await filasDelLibro(db, r.libro);
    const claves = clavesDe(r, libro);
    item.permanentes = entrada?.permanentes ?? [];
    const bloquear = (motivo) => item.motivos.push(motivo);

    // Lo que una reversión anterior ya hizo de este registro (anotado paso por
    // paso) y el paso que dejó pendiente si se cortó en el medio.
    const yaHechos = new Set((r.reversion?.anulaciones ?? []).map(clavePaso));
    const pendiente = r.reversion?.pendiente ?? null;
    const pendienteHecho = await pendienteYaHecho(db, pendiente);

    if (!entrada) bloquear(`No hay una forma segura de revertir ${r.herramienta}.`);
    else if (entrada.bloqueo) bloquear(entrada.bloqueo);
    if (r.ok === false) bloquear("La llamada falló a mitad y dejó cambios: ninguna anulación sabe qué deshacer de eso.");
    for (const k of claves) {
      const otro = bloqueadas.get(k);
      if (otro) {
        bloquear(`Depende de lo que hizo después ${otro.herramienta} (registro #${otro.id}) en esta misma prueba, que quedó bloqueado.`);
        break;
      }
    }
    // Con un pendiente que ya se ve hecho, lo que escribió esa anulación no
    // quedó anotado como de la prueba y se leería como "de afuera": el control
    // ya corrió cuando esa reversión empezó, y los pasos que faltan los vuelve
    // a mirar la previsualización de su módulo.
    if (!item.motivos.length && !pendienteHecho) item.motivos.push(...(await posterioresDeAfuera(db, r, libro, propios)));

    let inversas = [];
    if (!item.motivos.length) {
      const res = await entrada.inversas(r, { db, prueba, creadoEnLaPrueba });
      if (res?.bloqueo) bloquear(res.bloqueo);
      else if (res?.cubierta) {
        item.decision = DECISION.CUBIERTA;
        item.motivos.push(res.cubierta);
        if (res.permanentes) item.permanentes = res.permanentes;
        continue;
      } else if (res?.queda) {
        item.decision = DECISION.QUEDA;
        item.permanentes = [res.queda];
        continue;
      } else if (!res?.length) bloquear("No encontré en lo anotado qué anular (la herramienta no dijo qué creó).");
      else inversas = res;
    }

    // ¿Una operación posterior de la prueba toca lo mismo y se revierte antes?
    // Entonces la previsualización de ahora vería ese estado intermedio: se
    // previsualiza al ejecutar, después de revertir aquella.
    const despuesDe = [...claves].map((k) => aRevertir.get(k)).find(Boolean);
    for (const inv of inversas) {
      const paso = { herramienta: inv.herramienta, args: inv.args, previsualizacion: null };
      item.comoSeRevierte.push(paso);
      // Ya hecho en una reversión anterior: no se repite ni se previsualiza
      // (la previsualización diría "ya anulado" y bloquearía el registro).
      if (yaHechos.has(clavePaso(inv))) {
        paso.hecha = true;
        paso.nota = "Ya se hizo en una reversión anterior de esta prueba: no se repite.";
        continue;
      }
      if (pendienteHecho && clavePaso(pendiente) === clavePaso(inv)) {
        paso.hecha = true;
        paso.detectada = true;
        paso.nota = "Una reversión anterior se cortó después de hacerla y antes de anotarla: el ERP ya la muestra hecha, no se repite.";
        continue;
      }
      if (entrada.unPaso) {
        paso.nota = "Es de un solo paso: corre directo al confirmar.";
        continue;
      }
      if (despuesDe) {
        paso.nota = `Se previsualiza al confirmar, después de revertir ${despuesDe.herramienta} (registro #${despuesDe.id}), que toca lo mismo.`;
        continue;
      }
      const vista = await ctx.correrInterna(nombreDePrevisualizacion(inv.herramienta), inv.args, { captura: await capturaSuelta(db) });
      if (!respuestaOk(vista)) {
        bloquear(`${inv.herramienta}: ${mensajeDeError(vista)}`);
        continue;
      }
      const d = vista.datos ?? {};
      for (const s of d.seSaltean ?? []) bloquear(`${inv.herramienta} saltea ${s.nombre ?? `#${s.productoId}`}: ${s.texto ?? s.motivo ?? "no se puede deshacer"}.`);
      if (Number(d.pendientes) > 0) bloquear(`${inv.herramienta} pide elegir algo que la prueba no puede decidir sola.`);
      paso.previsualizacion = sinVolatiles(d);
    }

    item.decision = item.motivos.length ? DECISION.BLOQUEADA : DECISION.REVERTIR;
    for (const k of claves) (item.decision === DECISION.BLOQUEADA ? bloqueadas : aRevertir).set(k, r);
    if (item.decision === DECISION.BLOQUEADA) item.comoSeRevierte = item.comoSeRevierte.map(({ previsualizacion, ...x }) => x);
  }

  const cuenta = (d) => items.filter((i) => i.decision === d).length;
  return {
    // Lo que el plan dio por sabido de la prueba: con la prueba bloqueada se
    // vuelve a leer, y si otra reversión lo cambió en el medio no se ejecuta.
    estado: estadoDeLaPrueba(prueba, registros),
    items,
    resumen: {
      seRevierten: cuenta(DECISION.REVERTIR),
      bloqueadas: cuenta(DECISION.BLOQUEADA),
      sinCambios: cuenta(DECISION.SIN_CAMBIOS),
      yaRevertidas: cuenta(DECISION.YA_REVERTIDA),
      cubiertas: cuenta(DECISION.CUBIERTA),
      quedan: cuenta(DECISION.QUEDA),
      queQueda: [...new Set(items.filter((i) => i.decision === DECISION.REVERTIR || i.decision === DECISION.QUEDA).flatMap((i) => i.permanentes))],
    },
  };
}

/** La huella de un plan: lo que tiene que seguir igual para que confirmar sea ejecutar lo que se vio. */
export const huellaDelPlan = (plan) => [
  plan.estado ?? null,
  plan.items.map((i) => [
    i.registroId,
    i.decision,
    i.motivos,
    i.comoSeRevierte.map((x) => [x.herramienta, JSON.parse(jsonEstable(x.args)), x.previsualizacion ?? null, x.hecha === true]),
  ]),
];

/**
 * Lo que una reversión cambia de la prueba y de sus registros: la reversión
 * de la prueba y, por registro, si quedó revertido, los pasos anotados y el
 * pendiente. Dos lecturas iguales = nadie revirtió nada en el medio.
 */
export function estadoDeLaPrueba(prueba, registros) {
  return {
    reversion: prueba.reversion ?? null,
    registros: [...registros]
      .sort((a, b) => a.id - b.id)
      .map((r) => [
        r.id,
        r.revertidoEn ? new Date(r.revertidoEn).toISOString() : null,
        (r.reversion?.anulaciones ?? []).map(clavePaso),
        r.reversion?.pendiente ? clavePaso(r.reversion.pendiente) : null,
      ]),
  };
}

// ── LA COMPROBACIÓN ────────────────────────────────────────────────────────

const IGNORAR_AL_COMPARAR = /^(updatedAt|updated_at|actualizadoEn|modificadoEn|version)$/;
const lcFirst = (s) => s[0].toLowerCase() + s.slice(1);
const marcadaComoAnulada = (row) =>
  row.anuladoEn != null || row.anuladaEn != null || row.borradoEn != null || row.descartadaEn != null || /anulad|cancelad|descartad|revertid/i.test(String(row.estado ?? ""));

/**
 * ¿Lo que tocó el registro quedó como antes de la prueba? Contra el estado
 * anterior que guardó la prueba y contra el primer movimiento del libro.
 */
export async function comprobarRegistro(db, r) {
  const quedan = COMO_SE_REVIERTE[r.herramienta]?.quedan ?? {};
  const explicar = COMO_SE_REVIERTE[r.herramienta]?.explicar ?? {};
  const out = { comoAntes: [], quedan: [], explicadas: [], diferencias: [] };
  for (const f of r.filas ?? []) {
    if (!f.donde) continue;
    const delegate = db[lcFirst(f.tabla)];
    if (!delegate) continue;
    const ahora = await delegate.findUnique({ where: f.donde }).catch(() => undefined);
    const que = `${f.tabla} #${f.id}`;
    if (ahora === undefined) continue;
    if (f.tipo === "creado") {
      if (ahora === null) out.comoAntes.push(`${que}: ya no existe, como antes de la prueba.`);
      else if (quedan[f.tabla]) out.quedan.push(`${que}: ${quedan[f.tabla]}`);
      else if (marcadaComoAnulada(ahora)) out.quedan.push(`${que}: queda, marcada como anulada.`);
      else out.diferencias.push(`${que}: la creó la prueba y sigue existiendo.`);
    } else if (f.tipo === "eliminado") {
      if (ahora !== null) out.comoAntes.push(`${que}: volvió a existir.`);
      else out.diferencias.push(`${que}: la borró la prueba y sigue borrada.`);
    } else {
      if (ahora === null) {
        out.diferencias.push(`${que}: existía antes de la prueba y ya no existe.`);
        continue;
      }
      const actual = filaParaPrueba(ahora);
      const campos = Object.keys({ ...f.antes, ...actual }).filter(
        (k) => !IGNORAR_AL_COMPARAR.test(k) && jsonEstable(f.antes?.[k] ?? null) !== jsonEstable(actual?.[k] ?? null)
      );
      const cambio = (k) => `${k} era ${JSON.stringify(f.antes?.[k] ?? null)} y es ${JSON.stringify(actual?.[k] ?? null)}`;
      const sinExplicar = [];
      for (const k of campos) {
        const porque = await explicar[f.tabla]?.[k]?.({ db, fila: ahora, antes: f.antes?.[k] ?? null, ahora: actual?.[k] ?? null });
        if (porque) out.explicadas.push(`${que}: ${cambio(k)} — ${porque}`);
        else sinExplicar.push(k);
      }
      if (!campos.length) out.comoAntes.push(`${que}: como antes de la prueba.`);
      else if (sinExplicar.length) out.diferencias.push(`${que}: ${sinExplicar.map(cambio).join("; ")}.`);
      else out.comoAntes.push(`${que}: como antes de la prueba, salvo lo explicado.`);
    }
  }
  // El stock, contra el primer movimiento de la prueba en cada fila: muchas
  // escrituras de stock son SQL crudo y no pasan por las filas anotadas.
  const libro = await filasDelLibro(db, r.libro);
  const primero = new Map();
  for (const m of libro.stock) if (!primero.has(m.stockLocalId)) primero.set(m.stockLocalId, m);
  for (const [stockLocalId, m] of primero) {
    const s = await db.stockLocal.findUnique({ where: { id: stockLocalId } });
    const antes = Number(m.cantidadAnterior ?? 0);
    const ahora = Number(s?.cantidad ?? 0);
    if (antes === ahora) out.comoAntes.push(`Stock #${stockLocalId}: ${ahora}, como antes de la prueba.`);
    else out.diferencias.push(`Stock #${stockLocalId}: era ${antes} y es ${ahora}.`);
  }
  return out;
}

// ── EJECUTAR ───────────────────────────────────────────────────────────────

/** Junta dos rastros de reversión de un mismo registro: el anterior y el de ahora. */
function unirRastros(antes = {}, ahora = {}) {
  const libro = {};
  for (const t of new Set([...Object.keys(antes.libro ?? {}), ...Object.keys(ahora.libro ?? {})])) {
    libro[t] = [...new Set([...(antes.libro?.[t] ?? []), ...(ahora.libro?.[t] ?? [])].map(String))];
  }
  return {
    anulaciones: [...(antes.anulaciones ?? []), ...(ahora.anulaciones ?? [])],
    llamadas: [...(antes.llamadas ?? []), ...(ahora.llamadas ?? [])],
    bitacoraIds: [...new Set([...(antes.bitacoraIds ?? []), ...(ahora.bitacoraIds ?? [])])],
    libro,
  };
}

/**
 * Corre las anulaciones del plan, en orden. Frena en la primera que falla.
 *
 * CADA PASO SE ANOTA APENAS TERMINA (2026-12-07), no al final del registro:
 * antes de correrlo queda como `pendiente` y, hecho, pasa a `anulaciones`. Un
 * reintento sigue desde el paso que falta —los anotados no se repiten ni se
 * previsualizan— y, si el corte fue entre la anulación y su marca, el plan ve
 * el pendiente hecho en el ERP (`YA_HECHA`) y lo da por hecho.
 */
async function ejecutarPlan(ctx, prueba, plan) {
  const { db } = ctx;
  const revertidas = [];
  let fallo = null;
  for (const item of plan.items.filter((i) => i.decision === DECISION.REVERTIR)) {
    const captura = await capturaSuelta(db);
    const hechas = [];
    let enCurso = null;
    const previo = (await db.pruebaErpRegistro.findUnique({ where: { id: item.registroId }, select: { reversion: true } }))?.reversion ?? {};
    const anotar = async (extra) => {
      const rastro = unirRastros(previo, { anulaciones: hechas, llamadas: captura.llamadas ?? [], bitacoraIds: captura.bitacoraIds, libro: await libroDeLaCaptura(db, captura) });
      await db.pruebaErpRegistro.update({ where: { id: item.registroId }, data: { reversion: { ...rastro, incompleta: true, pendiente: null, ...extra } } });
      return rastro;
    };
    for (const paso of item.comoSeRevierte) {
      const entrada = COMO_SE_REVIERTE[item.herramienta];
      if (paso.hecha) {
        // Hecho antes. El detectado no estaba anotado: se anota ahora.
        if (paso.detectada) {
          hechas.push({ herramienta: paso.herramienta, args: paso.args, detectadaAlVolver: true });
          await anotar();
        }
        continue;
      }
      enCurso = paso;
      await anotar({ pendiente: { herramienta: paso.herramienta, args: paso.args } });
      // Las de dos pasos, como desde afuera: previsualizar_<nombre> y después
      // <nombre> con su confirmacionId (`lib/mcp/dosPasos.js`).
      let r = await ctx.correrInterna(entrada.unPaso ? paso.herramienta : nombreDePrevisualizacion(paso.herramienta), paso.args, { captura });
      if (respuestaOk(r) && !entrada.unPaso && r.datos?.confirmacionId) {
        r = await ctx.correrInterna(paso.herramienta, { ...paso.args, confirmacionId: r.datos.confirmacionId }, { captura });
      } else if (respuestaOk(r) && !entrada.unPaso) {
        r = { status: 409, datos: { ok: false, error: "La anulación no devolvió un confirmacionId." } };
      }
      if (!respuestaOk(r) || r.datos?.aplicado === false) {
        fallo = { registroId: item.registroId, herramienta: item.herramienta, anulacion: paso.herramienta, error: mensajeDeError(r) };
        break;
      }
      hechas.push({ herramienta: paso.herramienta, args: paso.args });
      await anotar();
    }
    if (fallo) {
      // Lo que alcanzó a correr de este registro queda dicho, sin marcarlo. El
      // paso que falló SIGUE pendiente: un 500 puede llegar después de que la
      // transacción del módulo ya escribió, y el reintento lo mira en el ERP.
      await anotar({ error: fallo.error, pendiente: { herramienta: enCurso.herramienta, args: enCurso.args } });
      fallo.anulacionesQueCorrieron = hechas;
      break;
    }
    const rastro = unirRastros(previo, { anulaciones: hechas, llamadas: captura.llamadas ?? [], bitacoraIds: captura.bitacoraIds, libro: await libroDeLaCaptura(db, captura) });
    const r = await db.pruebaErpRegistro.findUnique({ where: { id: item.registroId } });
    const comprobacion = await comprobarRegistro(db, r);
    await db.pruebaErpRegistro.update({ where: { id: item.registroId }, data: { revertidoEn: new Date(), reversion: { ...rastro, comprobacion } } });
    revertidas.push({ registroId: item.registroId, herramienta: item.herramienta, anulaciones: hechas, comprobacion });
  }
  return { revertidas, fallo };
}

/**
 * Marca la prueba revertida y cerrada, con su fila en la Bitácora. Corre en la
 * transacción que tiene la prueba bloqueada (`conLaPruebaBloqueada`): con otra
 * conexión esperaría su propio bloqueo.
 */
async function marcarPrueba(ctx, tx, prueba, plan, { revertidas, fallo }) {
  const { usuario } = ctx;
  const total = !fallo && plan.items.every((i) => i.decision !== DECISION.BLOQUEADA);
  const reversion = total ? "TOTAL" : "PARCIAL";
  return comoElUsuario(usuario, prueba.localId, () =>
    (async () => {
      const p = await tx.pruebaErp.update({
        where: { id: prueba.id },
        data: { estado: ESTADO_PRUEBA.CERRADA, cerradaEn: prueba.cerradaEn ?? new Date(), reversion, revertidaEn: new Date() },
      });
      await registrarEnBitacora(tx, {
        accion: "prueba_erp.revertir",
        entidad: "Prueba ERP",
        entidadId: prueba.id,
        entidadNombre: `Prueba #${prueba.id}`,
        localId: prueba.localId,
        cambios: [
          {
            entidad: "Prueba ERP",
            nombre: `Prueba #${prueba.id}`,
            id: String(prueba.id),
            campos: [
              { label: "Reversión", antes: null, despues: reversion === "TOTAL" ? "Total" : "Parcial" },
              { label: "Revertidas", antes: null, despues: String(revertidas.length) },
              { label: "Bloqueadas", antes: null, despues: String(plan.resumen.bloqueadas) },
              ...(fallo ? [{ label: "Frenó en", antes: null, despues: `${fallo.herramienta} (registro #${fallo.registroId}): ${fallo.error}`.slice(0, 300) }] : []),
              { label: "Estado", antes: prueba.estado === ESTADO_PRUEBA.ABIERTA ? "Abierta" : "Cerrada", despues: "Cerrada" },
            ],
          },
        ],
      });
      return p;
    })()
  );
}

// ── UNA REVERSIÓN POR PRUEBA A LA VEZ (2026-12-07) ─────────────────────────
//
// Las anulaciones corren cada una en su transacción, así que la reversión no
// puede ser UNA transacción. Lo que sí se puede: tener la fila de la prueba
// bloqueada (`FOR NO KEY UPDATE`, que no choca con las claves foráneas de sus
// registros) en una transacción abierta mientras dura todo. Una segunda
// reversión de la misma prueba no espera: se rechaza al toque (`NOWAIT`), y
// nunca llega a marcar PARCIAL encima de un TOTAL. Si el proceso se muere, la
// conexión se cae y Postgres suelta el bloqueo solo.
//
// Con la prueba bloqueada se vuelve a leer su estado: si otra reversión
// terminó entre la previsualización y el bloqueo, el plan ya no es el que se
// aprobó y no se ejecuta.

export const ERROR_REVERSION_EN_CURSO =
  "Ya hay una reversión de esta prueba corriendo. No se hizo nada: esperá que termine y previsualizá de nuevo.";
export const ERROR_PRUEBA_CAMBIO =
  "Otra reversión de esta prueba corrió desde la previsualización. No se hizo nada: previsualizá de nuevo.";

/** La duración máxima de una reversión con la prueba bloqueada. */
export const TOPE_DE_LA_REVERSION_MS = 30 * 60 * 1000;

const esBloqueoOcupado = (e) =>
  e?.meta?.code === "55P03" || /55P03|could not obtain lock|lock_not_available/i.test(String(e?.message ?? "") + JSON.stringify(e?.meta ?? {}));

/**
 * Corre `trabajo(tx)` con la prueba bloqueada. Devuelve `{ ocupada: true }` si
 * otra reversión la tiene, `{ cambio: true }` si su estado ya no es el del
 * plan, o `{ hecho }`.
 */
export async function conLaPruebaBloqueada(db, prueba, estadoDelPlan, trabajo) {
  try {
    return await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "PruebaErp" WHERE id = ${prueba.id} FOR NO KEY UPDATE NOWAIT`;
        const actual = await tx.pruebaErp.findUnique({ where: { id: prueba.id } });
        const registros = await tx.pruebaErpRegistro.findMany({ where: { pruebaId: prueba.id }, select: { id: true, revertidoEn: true, reversion: true } });
        if (jsonEstable(estadoDeLaPrueba(actual, registros)) !== jsonEstable(estadoDelPlan)) return { cambio: true };
        return { hecho: await trabajo(tx, actual) };
      },
      { timeout: TOPE_DE_LA_REVERSION_MS, maxWait: 10_000 }
    );
  } catch (e) {
    if (esBloqueoOcupado(e)) return { ocupada: true };
    throw e;
  }
}

/** La herramienta: previsualizar o confirmar la reversión de una prueba. */
export async function revertirPrueba(a, ctx) {
  const { db, usuario } = ctx;
  const p =
    a.sesionPrueba != null
      ? await db.pruebaErp.findUnique({ where: { id: Number(a.sesionPrueba) } })
      : (await db.pruebaErp.findFirst({ where: { usuarioId: usuario.id, estado: ESTADO_PRUEBA.ABIERTA } })) ??
        (await db.pruebaErp.findFirst({ where: { usuarioId: usuario.id }, orderBy: { id: "desc" } }));
  if (!p || p.usuarioId !== usuario.id) {
    return { status: 404, datos: { ok: false, error: a.sesionPrueba != null ? `No tenés una prueba #${a.sesionPrueba}.` : "No tenés ninguna prueba." } };
  }
  return enDosPasos({ sesionPrueba: p.id, confirmacionId: a.confirmacionId }, ctx, {
    verbo: "revirtió",
    leer: async () => {
      const plan = await planDeReversion(ctx, p);
      const datos = { prueba: vistaDePrueba(p), ...plan };
      if (!plan.resumen.seRevierten) {
        // Un error del MCP llega como texto solo, sin `datos`: los motivos van
        // en el texto, o el cliente no se entera de por qué se bloqueó.
        const motivos = plan.items
          .filter((i) => i.decision === DECISION.BLOQUEADA)
          .map((i) => `${i.herramienta} (registro #${i.registroId}): ${i.motivos.join(" ")}`);
        return {
          prohibido: `En la prueba #${p.id} no hay nada que se pueda revertir ahora.${motivos.length ? ` Bloqueadas: ${motivos.join(" · ")}` : ""}`,
          datos,
        };
      }
      return {
        huella: huellaDelPlan(plan),
        datos,
        plan,
        mensaje: `Se revertirían ${plan.resumen.seRevierten} operación(es) de la prueba #${p.id}, de la última a la primera, cada una con la anulación de su módulo; ${plan.resumen.bloqueadas} quedan bloqueadas. Lo que no vuelve está en resumen.queQueda.`,
      };
    },
    aplicar: async ({ plan }) => {
      const bloqueada = await conLaPruebaBloqueada(db, p, plan.estado, async (tx, actual) => {
        const hecho = await ejecutarPlan(ctx, actual, plan);
        return { hecho, marcada: await marcarPrueba(ctx, tx, actual, plan, hecho) };
      });
      if (bloqueada.ocupada) return { status: 409, datos: { ok: false, aplicado: false, error: ERROR_REVERSION_EN_CURSO } };
      if (bloqueada.cambio) return { status: 409, datos: { ok: false, aplicado: false, error: ERROR_PRUEBA_CAMBIO } };
      const { hecho, marcada } = bloqueada.hecho;
      const conDiferencias = hecho.revertidas.filter((x) => x.comprobacion.diferencias.length);
      return {
        status: 200,
        datos: {
          ok: !hecho.fallo,
          aplicado: hecho.revertidas.length > 0,
          prueba: vistaDePrueba(marcada),
          revertidas: hecho.revertidas,
          ...(hecho.fallo
            ? {
                frenoEn: hecho.fallo,
                sinRevertir: plan.items.filter((i) => i.decision === DECISION.REVERTIR && !hecho.revertidas.some((x) => x.registroId === i.registroId)).map((i) => ({ registroId: i.registroId, herramienta: i.herramienta })),
              }
            : {}),
          bloqueadas: plan.items.filter((i) => i.decision === DECISION.BLOQUEADA).map((i) => ({ registroId: i.registroId, herramienta: i.herramienta, motivos: i.motivos })),
          queQueda: plan.resumen.queQueda,
          // Con un error el MCP manda solo este texto: tiene que decir todo.
          error: hecho.fallo
            ? `La reversión frenó en ${hecho.fallo.herramienta} (registro #${hecho.fallo.registroId}), al correr ${hecho.fallo.anulacion}: ${hecho.fallo.error}. ` +
              `Se revirtieron ${hecho.revertidas.length}: ${hecho.revertidas.map((x) => `${x.herramienta} (#${x.registroId})`).join(", ") || "ninguna"}. ` +
              `Sin revertir, y no se intentó seguir: ${plan.items.filter((i) => i.decision === DECISION.REVERTIR && !hecho.revertidas.some((x) => x.registroId === i.registroId)).map((i) => `${i.herramienta} (#${i.registroId})`).join(", ")}. ` +
              `La prueba quedó cerrada y marcada como revertida en parte; revertir_prueba_erp de nuevo retoma desde ahí.`
            : undefined,
          mensaje:
            `Prueba #${p.id}: ${hecho.revertidas.length} operación(es) revertida(s)${hecho.fallo ? `, y la reversión FRENÓ en ${hecho.fallo.herramienta}: ${hecho.fallo.error}` : ""}. ` +
            `${conDiferencias.length ? `${conDiferencias.length} no quedaron exactamente como antes: está en revertidas[].comprobacion.diferencias. ` : "La comprobación contra el estado anterior dio igual en todas, salvo lo explicado en revertidas[].comprobacion.explicadas. "}` +
            `La prueba quedó cerrada y marcada como revertida ${marcada.reversion === "TOTAL" ? "en total" : "en parte"}.`,
        },
      };
    },
  });
}
