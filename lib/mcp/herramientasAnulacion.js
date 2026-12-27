// lib/mcp/herramientasAnulacion.js
//
// ANULAR LO QUE YA MOVIÓ STOCK O PLATA, CON SU COMPENSACIÓN, DESDE EL CHAT
// (tanda 7 del relevamiento, 2026-12-05).
//
// Cuatro operaciones que ya existen en la pantalla, por LA MISMA RUTA del botón
// y con sus mismas reglas:
//
//   · anular_venta              → POST /api/pos-ventas/venta/[id]/anular        ("⛔ Anular venta" del detalle)
//   · cancelar_transferencia    → POST /api/transferencias/cancelar             (PanelCancelarTransferencia)
//   · deshacer_lista_proveedor  → POST /api/proveedores/listas/[id]/revertir    ("Deshacer" de la lista)
//   · deshacer_conteo           → PUT  /api/stock_locales/control/conteos       (vaciar el campo y Aceptar, con total null)
//
// Y desde la tanda 9 (2026-12-06), dos que la pantalla todavía NO tiene —el
// botón se diseña primero en Figma—, por las rutas nuevas de Finanzas:
//
//   · anular_pago_proveedor     → POST /api/finanzas/pagos-proveedores/[cuentaId]/pagos/[pagoId]/anular
//   · anular_gasto              → POST /api/finanzas/gastos/[gastoId]/anular  (o .../pagos/[pagoId]/anular)
//
// Y desde el 2026-12-07, la última del relevamiento, también sin botón todavía:
//
//   · anular_recepcion          → POST /api/compras-proveedor/recepcion/anular/[id]
//
// Acá no se decide nada de negocio. La previsualización lee la vista previa
// de la MISMA ruta —el GET que abre el panel— y lo que la ruta no dejaría hacer
// vuelve sin confirmacionId, con el motivo que da la ruta. Los dos pasos, la
// confirmación atada a la huella y su vencimiento son los de
// `herramientasDeshacer.js` (`enDosPasos`), no una copia.
//
// La Bitácora es la de la ruta, con origen MCP (`llamarRuta`, desde df235d4).
// Anular y cancelar ya guardan el motivo en su propia fila —es un campo de la
// operación—, así que no se pasa además en el contexto: quedaría dos veces.
// Deshacer una lista y un conteo no lo piden: viaja en el contexto y se suma a
// la fila de la ruta (`conMotivo`).

import { z } from "zod";

import { GET as rutaAnularVentaPrevia, POST as rutaAnularVenta } from "@/app/api/pos-ventas/venta/[id]/anular/route";
import { GET as rutaCancelarPrevia, POST as rutaCancelar } from "@/app/api/transferencias/cancelar/route";
import { GET as rutaRevertirListaPrevia, POST as rutaRevertirLista } from "@/app/api/proveedores/listas/[id]/revertir/route";
import { GET as rutaControlEstado } from "@/app/api/stock_locales/control/route";
import { GET as rutaStockListar } from "@/app/api/stock_locales/listar/route";
import { PUT as rutaControlConteos } from "@/app/api/stock_locales/control/conteos/route";
import { GET as rutaPuestosEnCeroLeer, POST as rutaPuestosEnCero } from "@/app/api/stock_locales/control/puestos-en-cero/route";
import { GET as rutaAnularPagoPrevia, POST as rutaAnularPago } from "@/app/api/finanzas/pagos-proveedores/[cuentaId]/pagos/[pagoId]/anular/route";
import { GET as rutaAnularGastoPrevia, POST as rutaAnularGasto } from "@/app/api/finanzas/gastos/[gastoId]/anular/route";
import { GET as rutaAnularPagoGastoPrevia, POST as rutaAnularPagoGasto } from "@/app/api/finanzas/gastos/[gastoId]/pagos/[pagoId]/anular/route";
import { GET as rutaAnularRecepcionPrevia, POST as rutaAnularRecepcion } from "@/app/api/compras-proveedor/recepcion/anular/[id]/route";
import { huellaDeLaAnulacionDeRecepcion } from "@/lib/compras-proveedor/anularRecepcion";
import { PERMISO_REGISTRAR_PAGOS } from "@/lib/finanzas/pagosProveedores";
import { PERMISO_REGISTRAR_GASTOS } from "@/lib/finanzas/gastos";
import { huellaDelPlan } from "@/lib/finanzas/anulacionDePagosServer";

import { CODIGOS_ANULAR } from "@/lib/pos-ventas/reversionVenta";
import { CODIGOS_CANCELAR, participaDeLaTransferencia } from "@/lib/transferencias/cancelarTransferencia";
import {
  SELECT_DETALLE_DE_LA_CANCELACION,
  MOTIVO_SALTEO,
  TEXTO_SALTEO,
  TEXTO_CREA_EN_EL_ORIGEN,
  productosEnElOrigen,
  renglonesDeLaCancelacion,
} from "@/lib/transferencias/renglonesDeLaCancelacion";
import { FILTRO_CONTROL, PERMISO_CONTAR_CONTROL, RUTA_CONTROL_STOCK, casillerosDe } from "@/lib/stock/control/controlStock";
import { previaDeBorrarConteo } from "@/lib/stock/control/controlStockServer";
import { puedeOperarSinOperador } from "@/lib/operador-exencion";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { buscarEnElControl, camposDeStock, productoDelControl } from "@/lib/mcp/conteoDelChat";
import { TAMANIO_PAGINA_CONTROL_MAXIMO, TAMANIO_PAGINA_CONTROL_POR_DEFECTO, paginaDeLista } from "@/lib/mcp/herramientasStock";
import { itemsDelStock } from "@/lib/stock/limitesEnLoteServer";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { money } from "@/lib/proveedores/listas/presentacion";
import { DESTRUCTIVA, confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import {
  cuentaCorrienteDeLaAnulacion,
  huellaDeLaAnulacion,
  huellaDeLaCancelacion,
  huellaDeLaReversionDeLista,
  huellaDelBorradoDeConteo,
  puntosDeLaAnulacion,
  renglonesDelPanelDeAnular,
} from "@/lib/mcp/anulacionDelChat";

const REVIERTE =
  "REVIERTE STOCK O PLATA: deshace una operación que ya movió cosas, con su compensación. ";

const motivoObligatorio = z
  .string()
  .max(300)
  .optional()
  .describe("Por qué se hace, con las palabras del usuario. OBLIGATORIO, como en la pantalla: sin motivo la previsualización lo dice y no da confirmacionId. Preguntáselo al usuario; no lo inventes.");
const motivoOpcional = z
  .string()
  .min(1)
  .max(300)
  .optional()
  .describe("Por qué se deshace, si el usuario lo dice. Opcional: queda en la Bitácora del ERP junto a la operación.");

const sinMotivo = (m) => typeof m !== "string" || m.trim() === "";

/**
 * El producto en una respuesta de deshacer_conteo: id (el productoId de las
 * demás herramientas), nombre y ubicación. Antes iba `producto: null` cuando el
 * producto no tenía nombre propio en el local (2026-12-09).
 */
const productoDeLaRespuesta = (item, ubicacion) => ({ id: item?.baseId ?? null, nombre: item?.nombre ?? null, ubicacion: ubicacion?.nombre ?? null });

/**
 * DESHACER LA PUESTA EN CERO DE UN CONTROL TERMINADO (2026-12-09), la otra
 * mitad de deshacer_conteo. Antes no había cómo: deshacer un conteo exige el
 * control abierto. Los productos se buscan con el buscador de la pantalla,
 * como los conteos; la vista previa y el deshacer son de
 * `/api/stock_locales/control/puestos-en-cero`, que vuelve a comparar la
 * huella adentro de su transacción.
 */
function deshacerPuestaEnCero(a, consultar, ctx) {
  return enDosPasos(a, ctx, {
    verbo: "deshizo",
    leer: async () => {
      const estado = await consultar(rutaControlEstado, "/api/stock_locales/control");
      if (estado.status !== 200 || !estado.datos?.ok) return { respuesta: estado };
      const ubicacion = estado.datos.local;
      const esDeposito = ubicacion?.es_deposito === true;
      let productos = null;
      const salida = [];
      if (!a.todosLosPuestosEnCero) {
        if (!a.productos?.length) return { respuesta: { status: 400, datos: { ok: false, error: "Con controlId, mandá productos o todosLosPuestosEnCero: true." } } };
        productos = [];
        for (const r of a.productos) {
          if (r.excluir) {
            salida.push({ texto: r.texto, estado: "excluido" });
            continue;
          }
          const b = await buscarEnElControl((page) => consultar(rutaStockListar, "/api/stock_locales/listar", { q: r.texto, control: FILTRO_CONTROL.TODOS, page }), r);
          if (b.respuesta) return { respuesta: b.respuesta };
          const p = productoDelControl(r, b.items, { esDeposito, local: ubicacion?.nombre, total: b.total });
          if (p.pendiente) {
            salida.push({ texto: r.texto, estado: "pendiente", motivo: p.pendiente, candidatos: p.candidatos });
            continue;
          }
          productos.push(p.producto.id);
          salida.push({ texto: r.texto, estado: "listo", productoLocalId: p.producto.id, producto: productoDeLaRespuesta(p.producto, ubicacion) });
        }
        if (!productos.length) {
          return { respuesta: { status: 200, datos: { ok: true, aplicado: false, productos: salida, mensaje: "No quedó ningún producto resuelto: resolvé los pendientes (productoId o excluir) y previsualizá de nuevo. No se escribió nada." } } };
        }
      }
      const r = await consultar(rutaPuestosEnCeroLeer, "/api/stock_locales/control/puestos-en-cero", { controlId: a.controlId, productos: productos?.join(",") });
      if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
      const { items, noPuestosEnCero, huella, control } = r.datos;
      for (const s of salida) {
        if (s.estado === "listo" && noPuestosEnCero.includes(s.productoLocalId)) {
          s.estado = "pendiente";
          s.motivo = `«${s.producto.nombre}» no se puso en cero en el control ${a.controlId}: no hay nada que deshacer.`;
        }
      }
      // SIN RECORTE (2026-12-10): con 1.654 puestos en cero la respuesta se
      // cortaba en 1000. Ahora va el resumen de TODOS arriba y el detalle
      // paginado, en orden estable; la huella de la ruta cubre a todos.
      const ordenados = [...items].sort(enOrdenEstable);
      const vuelven = ordenados.filter((i) => !i.yaDeshecho && i.stockQueda !== i.stockAhora);
      const noSePuede = ordenados.filter((i) => !i.yaDeshecho && i.noSePuede);
      const plata = await plataDeLosPuestosEnCero(ctx.db, control.id);
      const ubicacionNombre = ubicacion?.nombre ?? null;
      const pagina = paginaDeLista(ordenados, a);
      const enLaPagina = await conCasilleros(ctx, esDeposito, pagina.items);
      const datos = {
        ubicacion: ubicacionNombre,
        controlId: control.id,
        terminadoEn: control.terminadoEn,
        resumen: { ...resumenDeLoQueVuelve(vuelven, plata), yaDeshechos: ordenados.filter((i) => i.yaDeshecho).length },
        // Con este nombre lo lee revertir_prueba_erp: lo que no vuelve, bloquea.
        ...(noSePuede.length ? { seSaltean: noSePuede.map((i) => ({ productoId: i.productoId, nombre: i.nombre, texto: i.noSePuede })) } : {}),
        productos: pagina.items.map((i) => {
          const c = enLaPagina.get(i.productoLocalId);
          const queda = i.yaDeshecho ? i.stockAhora : i.stockQueda;
          return {
            producto: { id: i.productoId, nombre: i.nombre, ubicacion: ubicacionNombre },
            ...campos("teniaAlTerminar", i.teniaAlTerminar, c),
            ...campos("stockAhora", i.stockAhora, c),
            ...campos("stockQueda", queda, c),
            yaDeshecho: i.yaDeshecho,
          };
        }),
        pagina: pagina.pagina,
        tamanioPagina: pagina.tamanioPagina,
        total: pagina.total,
        paginas: pagina.paginas,
        ...(salida.length ? { pedidos: salida.map(({ productoLocalId, ...resto }) => resto) } : {}),
        link: `${ctx.raizPublica}${RUTA_CONTROL_STOCK}`,
      };
      if (!vuelven.length && noSePuede.length) return { prohibido: `No se puede deshacer. ${noSePuede.map((i) => `${i.nombre}: ${i.noSePuede}`).join(" ")}`, datos };
      if (!vuelven.length) return { prohibido: `No hay nada que deshacer en el control ${control.id}: esos productos ya se deshicieron o no se pusieron en cero.`, datos };
      return {
        huella,
        datos,
        productos,
        plata,
        ubicacionNombre,
        esDeposito,
        mensaje: `Se desharía la puesta en cero de ${vuelven.length} producto(s) del control #${control.id}: su stock vuelve a sumar lo que tenía al terminar, sobre el de ahora.${noSePuede.length ? ` Quedan como están ${noSePuede.length} producto(s), con el motivo en seSaltean.` : ""}`,
      };
    },
    aplicar: async ({ huella, productos, datos, plata, ubicacionNombre, esDeposito }) => {
      const r = await consultar(rutaPuestosEnCero, "/api/stock_locales/control/puestos-en-cero", {}, {
        metodo: "POST",
        cuerpo: { controlId: a.controlId, productos: productos ?? [], esperado: huella },
        motivo: a.motivo,
      });
      if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
      // Lo deshecho también: el resumen de todos y la misma página que se pidió.
      const deshechos = [...r.datos.deshechos].sort(enOrdenEstable);
      const pagina = paginaDeLista(deshechos, a);
      const enLaPagina = await conCasilleros(ctx, esDeposito, pagina.items);
      return {
        status: 200,
        datos: {
          ok: true,
          aplicado: true,
          ubicacion: datos.ubicacion,
          controlId: r.datos.controlId,
          resumen: resumenDeLoQueVuelve(deshechos, plata),
          deshechos: pagina.items.map((i) => {
            const c = enLaPagina.get(i.productoLocalId);
            return {
              producto: { id: i.productoId ?? null, nombre: i.nombre, ubicacion: ubicacionNombre },
              ...campos("devuelto", i.teniaAlTerminar, c),
              ...campos("stockAntes", i.stockAhora, c),
              ...campos("stockAhora", i.stockQueda, c),
            };
          }),
          ...(datos.seSaltean ? { seSaltean: datos.seSaltean } : {}),
          pagina: pagina.pagina,
          tamanioPagina: pagina.tamanioPagina,
          total: pagina.total,
          paginas: pagina.paginas,
          operacion: r.datos.operacion,
          mensaje: `Se deshizo la puesta en cero de ${deshechos.length} producto(s) del control #${r.datos.controlId}. Quedó en la Bitácora como ${r.datos.operacion}. El control sigue terminado.${datos.seSaltean ? ` Sin deshacer: ${datos.seSaltean.length} producto(s), con el motivo en seSaltean.` : ""}`,
        },
      };
    },
  });
}

/** Por nombre, con el id de desempate: el orden de las páginas no cambia entre pedidos. */
const enOrdenEstable = (x, y) => String(x.nombre).localeCompare(String(y.nombre), "es") || x.productoLocalId - y.productoLocalId;

/** El costo con que cada producto se puso en cero, del informe congelado del control. */
async function plataDeLosPuestosEnCero(db, controlId) {
  const filas = await db.diferenciaControlStock.findMany({ where: { controlId, puestoEnCero: true }, select: { productoLocalId: true, importe: true, unidadFisica: true } });
  return new Map(filas.map((f) => [f.productoLocalId, { importe: f.importe == null ? null : Number(f.importe), unidadFisica: f.unidadFisica }]));
}

/**
 * EL RESUMEN DE LO QUE VUELVE: productos, unidades (por unidad física: no se
 * suman kilos con unidades) y el costo que vuelve al stock, que es el faltante
 * o el sobrante con que se puso en cero, al revés.
 */
function resumenDeLoQueVuelve(lista, plata) {
  const r3 = (n) => Math.round(n * 1000) / 1000;
  const porUnidad = {};
  let unidades = 0;
  let costo = 0;
  let sinCosto = 0;
  for (const i of lista) {
    const p = plata.get(i.productoLocalId);
    const unidad = p?.unidadFisica ?? "UNIDAD";
    porUnidad[unidad] = r3((porUnidad[unidad] ?? 0) + i.teniaAlTerminar);
    unidades = r3(unidades + i.teniaAlTerminar);
    if (p?.importe == null) sinCosto += 1;
    else costo -= p.importe;
  }
  return { productos: lista.length, unidades, porUnidad, costo: Math.round(costo * 100) / 100, sinCosto };
}

/** La escala de la tarjeta de los productos de una página (para el texto y las partes). */
async function conCasilleros(ctx, esDeposito, items) {
  const delStock = items.length ? await itemsDelStock(ctx.db, { localId: ctx.localId, esDeposito, ids: items.map((i) => i.productoLocalId) }) : [];
  return new Map(delStock.map((it) => [it.id, casillerosDe(it, esDeposito)]));
}

const campos = (nombre, n, casilleros) => (casilleros ? camposDeStock(nombre, n, casilleros) : { [nombre]: n, [`${nombre}Texto`]: null });

export const HERRAMIENTAS_ANULACION = [
  // ── ANULAR UNA VENTA ──────────────────────────────────────────────────
  {
    nombre: "anular_venta",
    titulo: "Anular una venta del mostrador",
    // El de la ruta. Con el turno cerrado la ruta pide además
    // ventas.corregir_turno_cerrado, y lo pregunta ella.
    permiso: "ventas.corregir_completa",
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Anula una venta común del mostrador, identificada por su número de ticket y su ubicación, como '⛔ Anular venta' del detalle de la venta: el stock vuelve al local, la venta deja de contar para reportes, se revierte la cuenta corriente si era fiada, y el efectivo esperado de su turno baja. El ticket conserva su número y queda marcado como anulado. " +
      "La previsualización muestra lo mismo que el panel de la pantalla: cómo cambia el esperado del turno (y, si el turno ya está cerrado, cómo quedan el esperado y la diferencia de ESE cierre, que es donde va el ajuste), qué stock vuelve, la cuenta corriente, los puntos (se descuentan los que la venta le sumó al cliente y se le devuelven los que usó para pagarla) y, si Tesorería ya verificó esa caja, el aviso con cómo cambian el esperado y la diferencia (no impide anular). " +
      "NO se puede: una venta que generó un remito (se anula cancelando la transferencia, con cancelar_transferencia), una venta sin turno, una con el cierre de su turno en preparación, una ya anulada, ni una de turno cerrado si el usuario no tiene el permiso de corregir turnos cerrados. Si el cliente ya usó los puntos que la venta le sumó, se anula igual: se descuenta lo que se puede y su saldo queda en 0, y la previsualización lo dice. El MOTIVO es obligatorio. Si no se puede, la previsualización lo dice y no da confirmacionId. " +
      "Si entre la previsualización y la confirmación la venta o su turno cambiaron, no se anula y hay que previsualizar de nuevo.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación de la venta (sale de listar_ubicaciones). Un usuario que no es administrador solo actúa en su propio local."),
      venta: z.number().int().positive().describe("Número del ticket (el # impreso), no el id interno."),
      motivo: motivoObligatorio,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "anuló",
        leer: async () => {
          // El número de ticket es único por local (`@@unique([localId, numero])`):
          // se busca en ESTA ubicación y nada más. Una venta de otro local no existe acá.
          const v = await ctx.db.venta.findUnique({
            where: { localId_numero: { localId: ctx.localId, numero: a.venta } },
            select: {
              id: true,
              numero: true,
              total: true,
              esFiado: true,
              version: true,
              cliente: { select: { id: true, nombre: true } },
              detalles: { select: { nombre: true, cantidad: true, esServicio: true } },
            },
          });
          if (!v) return { respuesta: { status: 404, datos: { ok: false, error: `No hay una venta con el ticket #${a.venta} en esa ubicación.` } } };
          const previa = await consultar(rutaAnularVentaPrevia, `/api/pos-ventas/venta/${v.id}/anular`, {}, { params: { id: String(v.id) } });
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;

          const datos = {
            venta: { ticket: v.numero, total: Number(v.total), cliente: v.cliente?.nombre ?? null, fiada: v.esFiado === true },
            alAnular: renglonesDelPanelDeAnular(p),
            stockQueVuelve: v.detalles.filter((d) => !d.esServicio).map((d) => ({ producto: d.nombre, cantidad: Number(d.cantidad) })),
            cuentaCorriente: cuentaCorrienteDeLaAnulacion(v),
            puntos: puntosDeLaAnulacion(p),
            // El aviso de la ruta, tal cual lo muestra el panel; null si
            // Tesorería no verificó esa caja.
            verificadaPorTesoreria: p.tesoreria?.aviso ?? null,
            turnoCerrado: p.turnoOriginalCerrado === true,
            arqueo: p.arqueo,
            cierreDelTurnoOriginal: p.cierreDelTurnoOriginal,
          };
          if (!p.anulable) {
            const extra = p.codigo === CODIGOS_ANULAR.CON_REMITO ? " Desde el chat: cancelar_transferencia con ese remito." : "";
            return { prohibido: `${p.motivoBloqueo}${extra}`, datos: { codigo: p.codigo, ...datos } };
          }
          if (sinMotivo(a.motivo)) {
            return { prohibido: "Falta el motivo: anular una venta pide por qué, igual que en la pantalla. Preguntale al usuario y previsualizá de nuevo con su motivo.", datos };
          }
          return {
            huella: huellaDeLaAnulacion(v.id, v.version, p),
            datos,
            mensaje: `Se anularía el ticket #${v.numero} (${money(v.total)}).`,
            ventaId: v.id,
            version: v.version,
          };
        },
        aplicar: async ({ ventaId, version }) => {
          // Sin `motivo` en el contexto: la ruta lo escribe en su propia fila
          // de Bitácora ("venta.anular", campo Motivo).
          const r = await consultar(rutaAnularVenta, `/api/pos-ventas/venta/${ventaId}/anular`, {}, {
            metodo: "POST",
            params: { id: String(ventaId) },
            cuerpo: { motivo: a.motivo.trim(), version },
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              ticket: r.datos.numero,
              productosDevueltos: r.datos.productosDevueltos,
              movimientosCuenta: r.datos.movimientosCuenta,
              movimientosPuntos: r.datos.movimientosPuntos,
              puntos: (r.datos.puntos ?? []).map((c) => ({ cliente: c.nombre, saldoAntes: c.saldoAntes, saldoDespues: c.saldoDespues })),
              cajaVerificadaPorTesoreria: r.datos.verificadaPorTesoreria != null,
              cierreDelTurnoOriginal: r.datos.cierreDelTurnoOriginal ?? null,
              mensaje: `Ticket #${r.datos.numero} anulado: el stock volvió al local y la venta dejó de contar.${r.datos.cierreDelTurnoOriginal ? " El ajuste quedó en el cierre de su turno." : ""}`,
            },
          };
        },
      }),
  },

  // ── CANCELAR UNA TRANSFERENCIA ────────────────────────────────────────
  {
    nombre: "cancelar_transferencia",
    titulo: "Cancelar una transferencia enviada",
    permiso: "transferencias.cancelar",
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Cancela una transferencia (remito) ENVIADA en la que el destino no recibió nada, por su número, como 'Cancelar' de Transferencias: el remito queda Cancelado, la mercadería vuelve al stock del origen y el pedido del local que lo originó, si lo hay, queda Cancelado. Si el remito vino de una VENTA, además se anula esa venta (el stock vuelve al local que vendió y se revierte su cuenta corriente), como hace la pantalla. " +
      "La previsualización muestra qué pasa, renglón por renglón: los productos que no existen en el origen se crean ahí y vuelven (como al recibir), y dice cuáles renglones NO vuelven. " +
      "NO se puede: un remito que no está Enviada ni Recibiendo (recibido o ya cancelado), uno en el que el destino ya cargó cantidades recibidas mayores que cero (si todo lo cargado es 0, se cancela igual), ni uno que no sale ni llega a la ubicación del usuario. El MOTIVO es obligatorio. Si no se puede, la previsualización lo dice y no da confirmacionId. " +
      "Si entre la previsualización y la confirmación el remito cambió (el destino cargó algo, cambió de estado), no se cancela y hay que previsualizar de nuevo.",
    argumentos: {
      transferencia: z.number().int().positive().describe("Número del remito (el # de la transferencia)."),
      localId: localIdOpcional,
      motivo: motivoObligatorio,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "canceló",
        leer: async () => {
          const noEsta = { respuesta: { status: 404, datos: { ok: false, error: `No encontré el remito #${a.transferencia} desde esa ubicación.` } } };
          const t = await ctx.db.transferencia.findUnique({
            where: { id: a.transferencia },
            select: { id: true, estado: true, origenId: true, destinoId: true, origen: { select: { nombre: true } }, destino: { select: { nombre: true } }, detalle: { select: SELECT_DETALLE_DE_LA_CANCELACION } },
          });
          // El alcance de la ruta, ANTES de decir nada: la ruta evalúa primero el
          // estado y le contaría a otro local cómo está un remito ajeno. El
          // local es el de la ruta (`localDeLaSesion`): el elegido, o sin
          // localId el de la sesión.
          const sesion = sesionDelUsuario(ctx.usuario);
          const desde = ctx.localId ?? sesion.localId ?? null;
          if (!t || (!sesion.esAdmin && !participaDeLaTransferencia(t, desde))) return noEsta;

          const previa = await consultar(rutaCancelarPrevia, "/api/transferencias/cancelar", { id: t.id });
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;
          if (p.codigo === CODIGOS_CANCELAR.FUERA_DE_ALCANCE) return noEsta;

          const renglones = renglonesDeLaCancelacion(t, await productosEnElOrigen(ctx.db, t));
          const vuelven = renglones.filter((r) => !r.saltea).map((r) => ({ producto: r.nombre, unidades: r.unidades }));
          // El producto que no está en el origen ya no se saltea: se crea con el
          // alta de la recepción y vuelve (tanda 8, 2026-12-07). Se dice aparte.
          const seCrean = renglones
            .filter((r) => r.creaEnElOrigen)
            .map((r) => ({ producto: r.nombre, unidades: r.unidades, motivo: TEXTO_CREA_EN_EL_ORIGEN[r.creaEnElOrigen] }));
          const saltea = renglones
            .filter((r) => r.saltea && r.saltea !== MOTIVO_SALTEO.SIN_CANTIDAD)
            .map((r) => ({ producto: r.nombre, motivo: TEXTO_SALTEO[r.saltea] }));
          const datos = {
            remito: { numero: t.id, estado: t.estado, de: t.origen?.nombre ?? null, para: t.destino?.nombre ?? null },
            efectos: p.efectos,
            revierteVenta: p.revierteVenta === true,
            venta: p.venta ? { ticket: p.venta.numero, total: Number(p.venta.total) } : null,
            vuelvenAlOrigen: vuelven,
            seCreanEnElOrigen: seCrean,
            renglonesQueSeSaltean: saltea,
            ...(seCrean.length
              ? { avisoCreados: `${seCrean.length} producto(s) no existen en el origen: al cancelar se crean ahí, como al recibir, y la mercadería vuelve. Decíselo al usuario antes de confirmar.` }
              : {}),
            ...(saltea.length
              ? { avisoSalteados: `${saltea.length} renglón(es) NO vuelven al origen al cancelar. Decíselo al usuario antes de confirmar.` }
              : {}),
          };
          if (!p.cancelable) return { prohibido: p.motivoBloqueo, datos: { codigo: p.codigo, ...datos } };
          if (sinMotivo(a.motivo)) {
            return { prohibido: "Falta el motivo: cancelar una transferencia pide por qué, igual que en la pantalla. Preguntale al usuario y previsualizá de nuevo con su motivo.", datos };
          }
          return {
            huella: huellaDeLaCancelacion(p, t, renglones),
            datos,
            mensaje: `Se cancelaría el remito #${t.id} (${t.origen?.nombre ?? "?"} → ${t.destino?.nombre ?? "?"})${p.venta ? ` y se anularía el ticket #${p.venta.numero}` : ""}.`,
          };
        },
        aplicar: async () => {
          // Sin `motivo` en el contexto: es `motivoCancelacion`, un campo de la
          // transferencia que su fila de Bitácora ya lleva.
          const r = await consultar(rutaCancelar, "/api/transferencias/cancelar", {}, {
            metodo: "POST",
            cuerpo: { transferenciaId: a.transferencia, motivo: a.motivo.trim() },
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              remito: a.transferencia,
              ventaAnulada: r.datos.venta ? { ticket: r.datos.venta.numero } : null,
              mensaje: r.datos.venta
                ? `Remito #${a.transferencia} cancelado y ticket #${r.datos.venta.numero} anulado: el stock volvió al local que vendió y se liberó el tránsito del origen.`
                : `Remito #${a.transferencia} cancelado: la mercadería volvió al stock del origen.`,
            },
          };
        },
      }),
  },

  // ── DESHACER UNA LISTA DE PROVEEDOR ───────────────────────────────────
  {
    nombre: "deshacer_lista_proveedor",
    titulo: "Deshacer lo aplicado de una lista de precios de proveedor",
    permiso: "proveedores.listas",
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Deshace los costos (y precios de venta) que aplicó una lista de precios de proveedor, por el número de la lista, como el botón 'Deshacer' de la pantalla de la lista: cada producto vuelve al costo y al precio que tenía antes de aplicarla. " +
      "Solo mientras la lista NO esté cerrada (terminada o cancelada). Lo que alguien cambió después de aplicar la lista NO se toca: la previsualización lo muestra aparte, con el motivo. " +
      "La previsualización muestra cuántos productos vuelven, cuántos precios de venta se tocan, y producto por producto el costo de ahora y al que vuelve. Si entre la previsualización y la confirmación alguien tocó uno de esos productos, no se deshace y hay que previsualizar de nuevo.",
    argumentos: {
      lista: z.number().int().positive().describe("Número de la lista (la importación) que se deshace."),
      localId: localIdOpcional,
      motivo: motivoOpcional,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const ruta = `/api/proveedores/listas/${a.lista}/revertir`;
          const previa = await consultar(rutaRevertirListaPrevia, ruta, {}, { params: { id: String(a.lista) } });
          // La lista cerrada: la ruta contesta 409 con su motivo.
          if (previa.status === 409) return { prohibido: previa.datos?.error ?? "Esta lista ya está cerrada.", datos: { lista: a.lista } };
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;
          const datos = {
            lista: { numero: p.importacionId, archivo: p.archivo },
            resumen: p.resumen,
            vuelven: (p.items ?? []).map((x) => ({
              producto: x.nombre,
              costoAhora: x.costoActual,
              costoVuelveA: x.costoDestino,
              ventaAhora: x.ventaActual,
              ventaVuelveA: x.ventaDestino,
              ubicacionesConPrecioPropio: x.ubicaciones,
            })),
            noSeTocan: (p.omitidos ?? []).map((o) => ({ producto: o.nombre, motivo: o.texto ?? o.motivo })),
          };
          if (!Number(p.resumen?.revierten)) {
            return { prohibido: "No hay nada que deshacer en esta lista: ningún producto tiene un costo aplicado por ella que siga vigente.", datos };
          }
          return {
            huella: huellaDeLaReversionDeLista(p),
            datos,
            mensaje: `Se deshará la lista #${p.importacionId}: ${p.resumen.revierten} producto(s) vuelven a su costo anterior${p.resumen.omitidos ? ` y ${p.resumen.omitidos} no se tocan porque alguien los cambió después` : ""}.`,
            resumen: p.resumen,
          };
        },
        aplicar: async ({ resumen }) => {
          const r = await consultar(rutaRevertirLista, `/api/proveedores/listas/${a.lista}/revertir`, {}, {
            metodo: "POST",
            params: { id: String(a.lista) },
            cuerpo: { confirmacion: { revierten: resumen.revierten, ventasQueSeTocan: resumen.ventasQueSeTocan, omitidos: resumen.omitidos } },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              lista: a.lista,
              escrito: r.datos.escrito ?? null,
              noSePudoReabrir: r.datos.noSePudoReabrir ?? null,
              mensaje:
                `Lista #${a.lista} deshecha: ${r.datos.escrito?.productos ?? resumen.revierten} producto(s) volvieron a su costo anterior.` +
                (r.datos.noSePudoReabrir ? ` La lista no se pudo reabrir: hay otra importación abierta del mismo archivo (#${r.datos.noSePudoReabrir.id}).` : ""),
            },
          };
        },
      }),
  },

  // ── DESHACER UN CONTEO DEL CONTROL DE STOCK ───────────────────────────
  {
    nombre: "deshacer_conteo",
    titulo: "Deshacer conteos del Control de stock",
    permiso: PERMISO_CONTAR_CONTROL,
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Deshace el conteo de uno o varios productos dentro del CONTROL DE STOCK ABIERTO de una ubicación, como vaciar el campo y 'Aceptar' en la pantalla: se deshace lo que el control le ajustó a ese producto (la suma de sus ajustes de conteo) sobre el stock de ESE MOMENTO, y el producto vuelve a 'Sin contar'. Lo vendido mientras tanto sigue descontado. " +
      "Con el control abierto se deshacen conteos. Con un control TERMINADO (controlId) se deshace la PUESTA EN CERO de lo que nadie contó: el stock vuelve a sumar lo que el terminar le sacó, sobre el stock de ahora (lo vendido después sigue descontado), una sola vez por producto; los productos se piden igual por texto, o todos con todosLosPuestosEnCero. El control queda terminado y su informe no cambia. Los límites (mínimo y máximo) no se tocan: van con deshacer_limites_stock. La previsualización muestra, por producto, lo contado o lo que tenía, el stock ahora y cómo queda. " +
      "Cada producto se busca con el buscador de la pantalla, con el TEXTO tal cual lo dijo el usuario. Si un texto no da UNO claro, o el producto no está contado en este control, vuelve PENDIENTE: NUNCA elijas por tu cuenta; preguntale al usuario y llamá de nuevo con su productoId, o con excluir: true. Se confirma solo lo resuelto. " +
      "Como contar, exige saber quién cuenta: desde el chat solo pueden un administrador o el dueño en su propio local. " +
      "Si entre la previsualización y la confirmación alguien volvió a contar o deshizo uno de esos productos, no se aplica y hay que previsualizar de nuevo. " +
      `La puesta en cero, aunque sean miles: arriba el resumen de TODOS (productos, unidades y costo que vuelve) y el detalle PAGINADO como finalizar_control_stock —pagina (desde 1) y tamanioPagina (por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}, hasta ${TAMANIO_PAGINA_CONTROL_MAXIMO}), por nombre y en orden estable—, en la previsualización y en el resultado. El confirmacionId cubre a todos, no solo a la página vista, y un cambio en cualquiera lo invalida.`,
    argumentos: {
      localId: z.number().int().positive().describe("Id del local o depósito del control (sale de listar_ubicaciones)."),
      pagina: z.number().int().min(1).optional().describe("Con controlId: la página del detalle, desde 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_PAGINA_CONTROL_MAXIMO).optional().describe(`Con controlId: productos por página, de 1 a ${TAMANIO_PAGINA_CONTROL_MAXIMO}. Por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}.`),
      productos: z
        .array(
          z.object({
            texto: z.string().min(1).max(200).describe("El producto tal cual lo dijo el usuario: nombre o código de barras."),
            productoId: z.number().int().positive().optional().describe("Solo para resolver uno que volvió pendiente: el productoId que ELIGIÓ EL USUARIO."),
            excluir: z.boolean().optional().describe("true para dejar afuera un renglón que volvió pendiente."),
          })
        )
        .min(1)
        .max(100)
        .optional()
        .describe("Los productos cuyo conteo (o cuya puesta en cero, con controlId) se deshace."),
      controlId: z.number().int().positive().optional().describe("Un control TERMINADO: deshace la puesta en cero de sus productos no contados, en vez de un conteo."),
      todosLosPuestosEnCero: z.boolean().optional().describe("Con controlId: todos los que ese control puso en cero, sin listarlos."),
      motivo: motivoOpcional,
      confirmacionId,
    },
    // El detalle de la puesta en cero va paginado de a hasta 200 (y los
    // conteos, de a hasta 100 productos): el tope de 1000 cortaba 1.654.
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      if (a.controlId) return deshacerPuestaEnCero(a, consultar, ctx);
      if (!a.productos?.length) return { status: 400, datos: { ok: false, error: "Faltan los productos: mandá productos (o, con un control terminado, controlId y todosLosPuestosEnCero)." } };
      return enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          // ── QUIÉN: la misma regla que contar_stock ──────────────────────
          const sesion = sesionDelUsuario(ctx.usuario);
          if (!puedeOperarSinOperador(sesion, { localId: ctx.localId })) {
            return {
              respuesta: {
                status: 403,
                datos: { ok: false, error: "Deshacer un conteo en el Control de stock exige saber quién lo hace: en la pantalla se hace con el PIN del operario, y desde el chat solo pueden un administrador o el dueño en su propio local." },
              },
            };
          }
          const estado = await consultar(rutaControlEstado, "/api/stock_locales/control");
          if (estado.status !== 200 || !estado.datos?.ok) return { respuesta: estado };
          const ubicacion = estado.datos.local;
          if (!estado.datos.control) {
            return { prohibido: `En ${ubicacion?.nombre ?? "esa ubicación"} no hay un control abierto: un control terminado ya no se deshace, y lo contado quedó en el stock.`, datos: { ubicacion: ubicacion?.nombre ?? null } };
          }
          const esDeposito = ubicacion?.es_deposito === true;
          const grupoId = await getGrupoIdDeLocal(ctx.localId);

          const salida = [];
          const listos = [];
          for (const r of a.productos) {
            if (r.excluir) {
              salida.push({ texto: r.texto, estado: "excluido" });
              continue;
            }
            const b = await buscarEnElControl((page) => consultar(rutaStockListar, "/api/stock_locales/listar", { q: r.texto, control: FILTRO_CONTROL.TODOS, page }), r);
            if (b.respuesta) return { respuesta: b.respuesta };
            const p = productoDelControl(r, b.items, { esDeposito, local: ubicacion?.nombre, total: b.total });
            if (p.pendiente) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: p.pendiente, candidatos: p.candidatos });
              continue;
            }
            const previa = await previaDeBorrarConteo({ localId: ctx.localId, grupoId, productoLocalId: p.producto.id });
            if (!previa) {
              return { prohibido: `En ${ubicacion?.nombre ?? "esa ubicación"} ya no hay un control abierto.`, datos: { ubicacion: ubicacion?.nombre ?? null } };
            }
            // El producto con id, nombre y ubicación (2026-12-09): `previa.nombre`
            // es el nombre propio del local y suele ser null; el del listado de
            // la pantalla cae al de la ficha.
            const producto = productoDeLaRespuesta(p.producto, ubicacion);
            if (!previa.contado) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: `«${producto.nombre}» no está contado en este control: no hay conteo que deshacer.`, candidatos: [] });
              continue;
            }
            if (listos.some((x) => x.productoLocalId === previa.productoLocalId)) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: `«${producto.nombre}» está dos veces en el pedido.`, candidatos: [] });
              continue;
            }
            const casilleros = casillerosDe(p.producto, esDeposito);
            listos.push({ ...previa, producto, casilleros });
            salida.push({
              texto: r.texto,
              estado: "listo",
              producto,
              ...camposDeStock("contado", previa.contadoTotal, casilleros),
              contadoPor: previa.contadoPor,
              ajusteDelControl: previa.ajusteNeto,
              ...camposDeStock("stockAhora", previa.stockActual, casilleros),
              ...camposDeStock("stockQueda", previa.stockDespues, casilleros),
            });
          }
          const datos = { ubicacion: ubicacion?.nombre ?? null, controlId: estado.datos.control.id, productos: salida, link: `${ctx.raizPublica}${RUTA_CONTROL_STOCK}` };
          if (!listos.length) {
            return { respuesta: { status: 200, datos: { ok: true, aplicado: false, ...datos, mensaje: "No quedó ningún producto resuelto para deshacer: resolvé los pendientes (productoId o excluir) y previsualizá de nuevo. No se escribió nada." } } };
          }
          return {
            huella: huellaDelBorradoDeConteo(listos),
            datos,
            mensaje: `Se deshará el conteo de ${listos.length} producto(s) en el control de ${ubicacion?.nombre ?? "la ubicación"}: vuelven a 'Sin contar' y su stock se mueve al revés de lo que lo ajustó el control.`,
            listos,
          };
        },
        aplicar: async ({ listos, datos }) => {
          const deshechos = [];
          for (const p of listos) {
            const g = await consultar(rutaControlConteos, "/api/stock_locales/control/conteos", {}, {
              metodo: "PUT",
              cuerpo: { productoLocalId: p.productoLocalId, total: null },
              motivo: a.motivo,
            });
            if (g.status !== 200 || !g.datos?.ok) {
              deshechos.push({ producto: p.producto, deshecho: false, error: g.datos?.error ?? `El ERP contestó ${g.status}.` });
              continue;
            }
            const stockAhora = g.datos.item ? Number(g.datos.item.stock) : null;
            deshechos.push({ producto: p.producto, deshecho: true, ...camposDeStock("stockAhora", stockAhora, p.casilleros) });
          }
          const ok = deshechos.filter((x) => x.deshecho).length;
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: ok > 0,
              ubicacion: datos.ubicacion,
              deshechos,
              link: datos.link,
              mensaje:
                `Se deshizo el conteo de ${ok} de ${listos.length} producto(s): volvieron a 'Sin contar'.` +
                (ok < listos.length ? " Los que dicen 'deshecho: false' no se tocaron: decile al usuario por qué." : "") +
                " El control sigue abierto.",
            },
          };
        },
      });
    },
  },

  // ── ANULAR UN PAGO A PROVEEDOR (tanda 9, 2026-12-06) ──────────────────
  {
    nombre: "anular_pago_proveedor",
    titulo: "Anular un pago a proveedor",
    permiso: PERMISO_REGISTRAR_PAGOS,
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Anula un pago a proveedor de Finanzas → Pagos a proveedores. El pago NO se borra: queda marcado como anulado con quién, cuándo y el motivo, y deja de contar: la deuda con el proveedor vuelve a subir. Si el pago salió en efectivo de una caja, se registra un INGRESO por el mismo importe que compensa el retiro, en el turno donde pasó el pago: si esa caja está abierta, su efectivo esperado sube; si ya está cerrada, el ajuste va en ESE cierre (su esperado y su diferencia; lo contado no cambia), y para eso hace falta además el permiso de corregir con turno cerrado. La compra NO se anula; con el pago anulado, se puede anular aparte (anular_pedido_proveedor). " +
      "IDENTIFICACIÓN, en la ubicación que paga: el número del pago ('pago', el # que muestran el historial y la Bitácora) o el número de la compra ('compra'). Si la compra tiene más de un pago vigente, vuelve con los candidatos y NO da confirmacionId: preguntale al usuario cuál y llamá de nuevo con 'pago'. Nunca elijas por tu cuenta. " +
      "DOS PASOS: sin confirmacionId solo PREVISUALIZA y no escribe nada: qué pago se anula, cómo queda la deuda, qué ingreso de caja se registra y en qué turno, y si Tesorería ya verificó esa caja, el aviso con los números (no impide anular). El confirmacionId vence a los 10 minutos y sirve una sola vez; si entre la previsualización y la confirmación el pago, la cuenta o la caja cambiaron, no se anula. " +
      "NO se puede: un pago ya anulado, uno de otra ubicación (un local no anula en otro), uno cuya caja está con el cierre en preparación o anulada, ni uno de una caja cerrada sin el permiso de turno cerrado. El MOTIVO es obligatorio.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación que debe y pagó (sale de listar_ubicaciones)."),
      pago: z.number().int().positive().optional().describe("Número del pago (#). Si no lo sabés, mandá 'compra'."),
      compra: z.number().int().positive().optional().describe("Número de la compra (pedido a proveedor) del pago."),
      motivo: motivoObligatorio,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "anuló",
        leer: async () => {
          const pagoIds = await pagosACandidatear(ctx, a);
          if (pagoIds.respuesta) return pagoIds;
          // Ambiguo: los candidatos van en una respuesta que NO es de error —la
          // de error viaja solo con su texto (`resultado.js`) y se perderían—,
          // y sin confirmacionId: no hay nada que confirmar todavía.
          if (pagoIds.candidatos) {
            return {
              respuesta: {
                status: 200,
                datos: {
                  ok: true,
                  aplicado: false,
                  ambiguo: true,
                  candidatos: pagoIds.candidatos,
                  mensaje: `La compra #${a.compra} tiene ${pagoIds.candidatos.length} pagos vigentes. Preguntale al usuario cuál anular y llamá de nuevo con 'pago'. Nunca elijas por tu cuenta.`,
                },
              },
            };
          }
          const { pagoId, cuentaId } = pagoIds;
          const ruta = `/api/finanzas/pagos-proveedores/${cuentaId}/pagos/${pagoId}/anular`;
          const previa = await consultar(rutaAnularPagoPrevia, ruta, {}, { params: { cuentaId: String(cuentaId), pagoId: String(pagoId) } });
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;
          const datos = datosDeLaAnulacionDePago(p);
          if (!p.anulable) return { prohibido: p.motivoBloqueo, datos: { codigo: p.codigo, ...datos } };
          if (sinMotivo(a.motivo)) {
            return { prohibido: "Falta el motivo: anular un pago pide por qué. Preguntale al usuario y previsualizá de nuevo con su motivo.", datos };
          }
          return {
            huella: huellaDelPlan({ anulable: p.anulable, plan: p }),
            datos,
            mensaje: `Se anularía el pago #${pagoId} de ${money(p.pago?.monto)} a ${p.cuenta?.proveedor ?? "el proveedor"}.`,
            ruta,
            params: { cuentaId: String(cuentaId), pagoId: String(pagoId) },
          };
        },
        aplicar: async ({ ruta, params }) => {
          // Sin `motivo` en el contexto: la ruta lo escribe en su propia fila
          // de Bitácora (campo Motivo), como anular_venta.
          const r = await consultar(rutaAnularPago, ruta, {}, { metodo: "POST", params, cuerpo: { motivo: a.motivo.trim() } });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return { status: 200, datos: { ok: true, aplicado: true, ...resultadoDeLaAnulacionDePago(r.datos), mensaje: `Pago #${r.datos.pago?.id} anulado: la deuda volvió.${r.datos.ingresos?.length ? " El ingreso que compensa el retiro quedó en su caja." : ""}` } };
        },
      }),
  },

  // ── ANULAR UN GASTO (tanda 9, 2026-12-06) ─────────────────────────────
  {
    nombre: "anular_gasto",
    titulo: "Anular un gasto",
    permiso: PERMISO_REGISTRAR_GASTOS,
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Anula un gasto de Finanzas → Gastos, por su número y su ubicación. El gasto NO se borra: queda marcado como anulado con quién, cuándo y el motivo, deja de sumar en el resumen financiero y deja de figurar en Pendientes. Anula también TODOS sus pagos: por cada uno que salió en efectivo de una caja se registra un INGRESO que compensa el retiro, en el turno donde pasó ese pago (caja abierta: su esperado sube; caja cerrada: el ajuste va en ESE cierre, esperado y diferencia, y hace falta además el permiso de corregir con turno cerrado). Con 'pago' anula SOLO ese pago del gasto y el gasto vuelve a deber. " +
      "DOS PASOS: sin confirmacionId solo PREVISUALIZA y no escribe nada: qué se anula, cómo queda el saldo, qué ingresos de caja se registran y en qué turnos, y si Tesorería ya verificó alguna de esas cajas, el aviso con los números (no impide anular). El confirmacionId vence a los 10 minutos y sirve una sola vez; si algo cambió entre la previsualización y la confirmación, no se anula. " +
      "NO se puede: un gasto ya anulado, uno del consumo del personal, uno de otra ubicación (un local no anula en otro), ni si alguna caja de sus pagos está con el cierre en preparación, anulada, o cerrada sin el permiso de turno cerrado. El MOTIVO es obligatorio.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación del gasto (sale de listar_ubicaciones)."),
      gasto: z.number().int().positive().describe("Número del gasto (el # de Finanzas → Gastos)."),
      pago: z.number().int().positive().optional().describe("Solo para anular UN pago del gasto y no el gasto entero: el número de ese pago."),
      motivo: motivoObligatorio,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "anuló",
        leer: async () => {
          const g = await ctx.db.gasto.findUnique({ where: { id: a.gasto }, select: { id: true, localId: true } });
          // Un gasto de otra ubicación no existe desde acá.
          if (!g || g.localId !== ctx.localId) {
            return { respuesta: { status: 404, datos: { ok: false, error: `No hay un gasto #${a.gasto} en esa ubicación.` } } };
          }
          const ruta = a.pago ? `/api/finanzas/gastos/${g.id}/pagos/${a.pago}/anular` : `/api/finanzas/gastos/${g.id}/anular`;
          const params = a.pago ? { gastoId: String(g.id), pagoId: String(a.pago) } : { gastoId: String(g.id) };
          const previa = await consultar(a.pago ? rutaAnularPagoGastoPrevia : rutaAnularGastoPrevia, ruta, {}, { params });
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;
          const datos = { gasto: p.gasto, ...datosDeLaAnulacionDePago(p) };
          if (!p.anulable) return { prohibido: p.motivoBloqueo, datos: { codigo: p.codigo, ...datos } };
          if (sinMotivo(a.motivo)) {
            return { prohibido: "Falta el motivo: anular un gasto pide por qué. Preguntale al usuario y previsualizá de nuevo con su motivo.", datos };
          }
          return {
            huella: huellaDelPlan({ anulable: p.anulable, plan: p }),
            datos,
            mensaje: a.pago ? `Se anularía el pago #${a.pago} del gasto #${g.id}.` : `Se anularía el gasto #${g.id} (${money(p.gasto?.total)}) y sus pagos.`,
            ruta,
            params,
          };
        },
        aplicar: async ({ ruta, params }) => {
          const r = await consultar(a.pago ? rutaAnularPagoGasto : rutaAnularGasto, ruta, {}, { metodo: "POST", params, cuerpo: { motivo: a.motivo.trim() } });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              gasto: r.datos.gasto?.id ?? a.gasto,
              ...resultadoDeLaAnulacionDePago(r.datos),
              mensaje: a.pago
                ? `Pago #${a.pago} del gasto #${a.gasto} anulado: el gasto vuelve a deber ese importe.`
                : `Gasto #${a.gasto} anulado con sus pagos: dejó de sumar y de figurar en Pendientes.`,
            },
          };
        },
      }),
  },

  // ── ANULAR UNA RECEPCIÓN CONFIRMADA (2026-12-07) ──────────────────────
  {
    nombre: "anular_recepcion",
    titulo: "Anular una recepción de mercadería ya confirmada",
    // El de recibir mercadería. La ruta exige además el de la segunda
    // revisión (compras.revisar), el de corregir lo recibido, y lo pregunta ella.
    permiso: "compras.recibir",
    destructiva: true,
    descripcion:
      REVIERTE +
      DESTRUCTIVA +
      "Anula una recepción de mercadería YA CONFIRMADA (un pedido a proveedor Recibido), por su número y la ubicación que la recibió. No se borra nada: la recepción, su factura y su cuenta por pagar quedan marcadas como anuladas, con quién, cuándo y el motivo, y el pedido queda ANULADO. " +
      "Sale del stock exactamente lo que esa recepción ingresó, por producto y presentación, aunque el stock quede en NEGATIVO (si esa mercadería ya se vendió o se transfirió): no se frena, se avisa. Los costos y precios que cambió la recepción vuelven al valor de antes, en la ficha y en cada ubicación, y la ubicación que heredaba de la ficha vuelve a heredar; un producto al que alguien le cambió el costo o el precio DESPUÉS de la recepción no se toca, y se dice. La cuenta por pagar se anula. Las divisiones de renglón de su factura se deshacen. " +
      "Lo que ya pasó con esa mercadería NO se toca: las ventas, las transferencias que salieron y las valorizaciones hechas con el costo nuevo; la previsualización las lista. " +
      "DOS PASOS: sin confirmacionId solo PREVISUALIZA y no escribe nada: por producto lo que sale de stock y el que queda, los costos que vuelven y los que se saltean, la deuda que se anula (o el rechazo), el estado en que queda el pedido y lo que queda como está. El confirmacionId vence a los 10 minutos y sirve una sola vez; si algo cambió entre la previsualización y la confirmación (el stock, un costo, un pago), no se anula. " +
      "NO se puede: un pedido que no está Recibido (si no se recibió, anular_pedido_proveedor), una recepción ya anulada, una cuya cuenta tiene pagos vigentes (primero anular_pago_proveedor), una donde lo que entró no da un número entero con los sueltos por unidad de hoy, ni una de otra ubicación (un local no anula en otro). Hacen falta el permiso de recibir mercadería y el de revisar lo recibido. El MOTIVO es obligatorio.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación que recibió la mercadería (sale de listar_ubicaciones)."),
      recepcion: z.number().int().positive().describe("Número del pedido a proveedor recibido (el #)."),
      motivo: motivoObligatorio,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "anuló",
        leer: async () => {
          const ruta = `/api/compras-proveedor/recepcion/anular/${a.recepcion}`;
          const params = { id: String(a.recepcion) };
          const previa = await consultar(rutaAnularRecepcionPrevia, ruta, {}, { params });
          if (previa.status !== 200 || !previa.datos?.ok) return { respuesta: previa };
          const p = previa.datos;
          const datos = datosDeLaAnulacionDeRecepcion(p);
          if (!p.anulable) return { prohibido: p.motivoBloqueo, datos: { codigo: p.codigo, ...datos } };
          if (sinMotivo(a.motivo)) {
            return { prohibido: "Falta el motivo: anular una recepción pide por qué. Preguntale al usuario y previsualizá de nuevo con su motivo.", datos };
          }
          return {
            huella: huellaDeLaAnulacionDeRecepcion(p),
            datos,
            mensaje: `Se anularía la recepción del pedido #${p.pedido.id}${p.pedido.proveedor ? ` de ${p.pedido.proveedor}` : ""}: el pedido queda ${p.pedido.quedaEn}.`,
            ruta,
            params,
          };
        },
        aplicar: async ({ ruta, params, huella }) => {
          // Sin `motivo` en el contexto: la ruta lo escribe en su propia fila
          // de Bitácora ("compra.anular_recepcion", campo Motivo). La huella
          // aprobada va con el POST: la ruta la compara con el plan que relee
          // con el pedido bloqueado, no solo antes del bloqueo.
          const r = await consultar(rutaAnularRecepcion, ruta, {}, { metodo: "POST", params, cuerpo: { motivo: a.motivo.trim(), huella } });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          const negativos = (r.datos.stock ?? []).filter((s) => s.negativo);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              pedido: r.datos.pedido?.id ?? a.recepcion,
              estado: r.datos.pedido?.estado ?? null,
              stock: (r.datos.stock ?? []).map(stockEnTexto),
              costosQueVolvieron: (r.datos.costos?.items ?? []).map(costoEnTexto),
              seSaltean: (r.datos.costos?.salteados ?? []).map(salteadoEnTexto),
              cuentaAnulada: r.datos.deuda && !r.datos.deuda.anulada ? r.datos.deuda.cuentaId : null,
              facturasAnuladas: r.datos.facturasAnuladas ?? [],
              divisionesDeshechas: (r.datos.divisionesDeshechas ?? []).map((d) => d.lineaId),
              link: `${ctx.raizPublica}/modulos/compras-proveedor/${r.datos.pedido?.id ?? a.recepcion}`,
              mensaje:
                `Recepción del pedido #${r.datos.pedido?.id ?? a.recepcion} anulada: el stock salió, los costos volvieron y la deuda quedó anulada.` +
                (negativos.length ? ` ${negativos.length} producto(s) quedaron con stock negativo.` : "") +
                ((r.datos.costos?.salteados ?? []).length ? ` ${(r.datos.costos?.salteados ?? []).length} producto(s) no volvieron de costo por un cambio posterior.` : ""),
            },
          };
        },
      }),
  },
];

const stockEnTexto = (s) => ({ producto: s.producto, sale: s.sale, stockQueQueda: s.queda, ...(s.negativo ? { negativo: true } : {}) });
const costoEnTexto = (i) => ({
  producto: i.nombre,
  productoId: i.productoId,
  ahora: i.base.ahora,
  vuelveA: i.base.vuelveA,
  ubicaciones: i.ubicaciones.map((u) => ({ ubicacion: u.local ?? u.localId, ahora: u.ahora, vuelveA: u.vuelveA, ...(u.vuelveAHeredar.length ? { vuelveAHeredar: u.vuelveAHeredar } : {}) })),
});
const salteadoEnTexto = (s) => ({ productoId: s.productoId, nombre: s.nombre, motivo: s.motivo, texto: s.texto, ...(s.posterior ? { cambioPosterior: s.posterior } : {}) });

/** Lo que muestra la previsualización de anular una recepción, de la ruta tal cual. */
function datosDeLaAnulacionDeRecepcion(p) {
  return {
    recepcion: { pedido: p.pedido.id, proveedor: p.pedido.proveedor, factura: p.pedido.factura, recibida: p.pedido.recibido, quedaEn: p.pedido.quedaEn },
    stockQueSale: (p.stock ?? []).map(stockEnTexto),
    stockNegativo: (p.stock ?? []).filter((s) => s.negativo).map((s) => s.producto),
    costosQueVuelven: (p.costos?.items ?? []).map(costoEnTexto),
    // Con este nombre lo lee revertir_prueba_erp: lo que no vuelve, bloquea.
    seSaltean: (p.costos?.salteados ?? []).map(salteadoEnTexto),
    deuda: p.deuda ? { cuenta: p.deuda.cuentaId, total: p.deuda.total, pagosVigentes: p.deuda.pagosVigentes, seAnula: !p.deuda.anulada && p.deuda.pagosVigentes === 0 } : null,
    facturasQueSeAnulan: (p.facturas ?? []).map((f) => f.id),
    divisionesQueSeDeshacen: (p.divisiones ?? []).map((d) => ({ comprobante: d.comprobanteId, renglon: d.lineaId, partes: d.partes.length })),
    quedanComoEstan: p.efectos,
    alAnular: p.renglones ?? [],
  };
}

/**
 * Qué pago anular: el número dado (de una cuenta de ESTA ubicación), o el
 * único vigente de la compra. Varios vigentes → candidatos; nunca se elige.
 */
async function pagosACandidatear(ctx, a) {
  const noEsta = (error) => ({ respuesta: { status: 404, datos: { ok: false, error } } });
  if (a.pago) {
    const p = await ctx.db.pagoProveedor.findUnique({ where: { id: a.pago }, select: { id: true, cuentaId: true, cuenta: { select: { localGastoId: true } } } });
    if (!p || p.cuenta.localGastoId !== ctx.localId) return noEsta(`No hay un pago a proveedor #${a.pago} en esa ubicación.`);
    return { pagoId: p.id, cuentaId: p.cuentaId };
  }
  if (!a.compra) return { respuesta: { status: 400, datos: { ok: false, error: "Decime qué pago: su número ('pago') o el número de la compra ('compra')." } } };
  const cuenta = await ctx.db.cuentaPorPagarProveedor.findUnique({
    where: { pedidoProveedorId: a.compra },
    select: {
      id: true,
      localGastoId: true,
      proveedor: { select: { nombre: true } },
      pagos: { where: { anuladoEn: null }, select: { id: true, monto: true, fecha: true, medio: true, turnoId: true }, orderBy: { id: "asc" } },
    },
  });
  if (!cuenta || cuenta.localGastoId !== ctx.localId) return noEsta(`La compra #${a.compra} no tiene una cuenta por pagar en esa ubicación.`);
  if (cuenta.pagos.length === 0) return noEsta(`La compra #${a.compra} no tiene pagos vigentes.`);
  if (cuenta.pagos.length > 1) {
    return {
      candidatos: cuenta.pagos.map((p) => ({ pago: p.id, importe: Number(p.monto), fecha: p.fecha, medio: p.medio, caja: p.turnoId ?? null, proveedor: cuenta.proveedor?.nombre ?? null })),
    };
  }
  return { pagoId: cuenta.pagos[0].id, cuentaId: cuenta.id };
}

/** Lo que muestra la previsualización: los renglones de la ruta, tal cual. */
function datosDeLaAnulacionDePago(p) {
  return {
    pago: p.pago ?? null,
    cuenta: p.cuenta ?? null,
    alAnular: p.renglones ?? [],
    pagos: p.pagos ?? [],
    saldoAntes: p.saldoAntes ?? null,
    saldoDespues: p.saldoDespues ?? null,
    caja: (p.cajas ?? []).map((c) => ({ turnoId: c.turnoId, cerrada: c.turnoCerrado, ingreso: c.monto, cierre: c.cierre ?? null })),
    verificadaPorTesoreria: (p.cajas ?? []).map((c) => c.tesoreria?.aviso).filter(Boolean),
  };
}

function resultadoDeLaAnulacionDePago(r) {
  return {
    pagosAnulados: (r.pagos ?? []).map((p) => p.id),
    saldoAntes: r.saldoAntes,
    saldoDespues: r.saldoDespues,
    ingresosDeCaja: (r.ingresos ?? []).map((i) => ({ turnoId: i.turnoId, importe: i.monto, movimiento: i.cajaMovimientoId, pago: i.pagoId })),
    cierresAjustados: (r.cajas ?? []).filter((c) => c.cierre).map((c) => ({ turnoId: c.turnoId, ...c.cierre })),
    cajaVerificadaPorTesoreria: (r.cajas ?? []).some((c) => c.tesoreria),
  };
}
