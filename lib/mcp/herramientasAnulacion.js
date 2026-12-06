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

import { CODIGOS_ANULAR } from "@/lib/pos-ventas/reversionVenta";
import { CODIGOS_CANCELAR, participaDeLaTransferencia } from "@/lib/transferencias/cancelarTransferencia";
import { SELECT_DETALLE_DE_LA_CANCELACION, TEXTO_SALTEO, renglonesDeLaCancelacion } from "@/lib/transferencias/renglonesDeLaCancelacion";
import { FILTRO_CONTROL, PERMISO_CONTAR_CONTROL, RUTA_CONTROL_STOCK } from "@/lib/stock/control/controlStock";
import { previaDeBorrarConteo } from "@/lib/stock/control/controlStockServer";
import { puedeOperarSinOperador } from "@/lib/operador-exencion";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { productoDelControl } from "@/lib/mcp/conteoDelChat";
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
      "Cancela una transferencia (remito) ENVIADA que el destino todavía no empezó a recibir, por su número, como 'Cancelar' de Transferencias: el remito queda Cancelado y la mercadería vuelve al stock del origen. Si el remito vino de una VENTA, además se anula esa venta (el stock vuelve al local que vendió y se revierte su cuenta corriente), como hace la pantalla. " +
      "La previsualización muestra qué pasa, renglón por renglón, y dice cuáles renglones NO vuelven al origen (por ejemplo, porque el producto no existe en el origen): la pantalla hoy no lo avisa. " +
      "NO se puede: un remito que no está Enviada (recibido o ya cancelado), uno con cantidades recibidas cargadas, ni uno que no sale ni llega a la ubicación del usuario. El MOTIVO es obligatorio. Si no se puede, la previsualización lo dice y no da confirmacionId. " +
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

          const renglones = await renglonesDeLaCancelacion(ctx.db, t);
          const vuelven = renglones.filter((r) => !r.saltea).map((r) => ({ producto: r.nombre, unidades: r.unidades }));
          const saltea = renglones.filter((r) => r.saltea).map((r) => ({ producto: r.nombre, motivo: TEXTO_SALTEO[r.saltea] }));
          const datos = {
            remito: { numero: t.id, estado: t.estado, de: t.origen?.nombre ?? null, para: t.destino?.nombre ?? null },
            efectos: p.efectos,
            revierteVenta: p.revierteVenta === true,
            venta: p.venta ? { ticket: p.venta.numero, total: Number(p.venta.total) } : null,
            vuelvenAlOrigen: vuelven,
            renglonesQueSeSaltean: saltea,
            ...(saltea.length
              ? { avisoSalteados: `${saltea.length} renglón(es) NO vuelven al origen al cancelar: la ruta los saltea sin avisar en la pantalla. Decíselo al usuario antes de confirmar.` }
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
      "Solo mientras el control esté abierto: un control terminado ya no se deshace. La previsualización muestra, por producto, lo contado, el stock ahora y cómo queda. " +
      "Cada producto se busca con el buscador de la pantalla, con el TEXTO tal cual lo dijo el usuario. Si un texto no da UNO claro, o el producto no está contado en este control, vuelve PENDIENTE: NUNCA elijas por tu cuenta; preguntale al usuario y llamá de nuevo con su productoId, o con excluir: true. Se confirma solo lo resuelto. " +
      "Como contar, exige saber quién cuenta: desde el chat solo pueden un administrador o el dueño en su propio local. " +
      "Si entre la previsualización y la confirmación alguien volvió a contar o deshizo uno de esos productos, no se aplica y hay que previsualizar de nuevo.",
    argumentos: {
      localId: z.number().int().positive().describe("Id del local o depósito del control (sale de listar_ubicaciones)."),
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
        .describe("Los productos cuyo conteo se deshace."),
      motivo: motivoOpcional,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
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
            const b = await consultar(rutaStockListar, "/api/stock_locales/listar", { q: r.texto, control: FILTRO_CONTROL.TODOS, page: 1 });
            if (b.status !== 200 || !b.datos?.ok) return { respuesta: b };
            const p = productoDelControl(r, b.datos.items ?? [], { esDeposito, local: ubicacion?.nombre });
            if (p.pendiente) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: p.pendiente, candidatos: p.candidatos });
              continue;
            }
            const previa = await previaDeBorrarConteo({ localId: ctx.localId, grupoId, productoLocalId: p.producto.id });
            if (!previa) {
              return { prohibido: `En ${ubicacion?.nombre ?? "esa ubicación"} ya no hay un control abierto.`, datos: { ubicacion: ubicacion?.nombre ?? null } };
            }
            if (!previa.contado) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: `«${previa.nombre}» no está contado en este control: no hay conteo que deshacer.`, candidatos: [] });
              continue;
            }
            if (listos.some((x) => x.productoLocalId === previa.productoLocalId)) {
              salida.push({ texto: r.texto, estado: "pendiente", motivo: `«${previa.nombre}» está dos veces en el pedido.`, candidatos: [] });
              continue;
            }
            listos.push(previa);
            salida.push({
              texto: r.texto,
              estado: "listo",
              producto: previa.nombre,
              contado: previa.contadoTotal,
              contadoPor: previa.contadoPor,
              ajusteDelControl: previa.ajusteNeto,
              stockAhora: previa.stockActual,
              stockQueda: previa.stockDespues,
            });
          }
          const datos = { ubicacion: ubicacion?.nombre ?? null, controlId: estado.datos.control.id, productos: salida, link: `${ctx.origen}${RUTA_CONTROL_STOCK}` };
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
              deshechos.push({ producto: p.nombre, deshecho: false, error: g.datos?.error ?? `El ERP contestó ${g.status}.` });
              continue;
            }
            deshechos.push({ producto: p.nombre, deshecho: true, stockAhora: g.datos.item ? Number(g.datos.item.stock) : null });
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
      }),
  },
];
