// lib/mcp/herramientasDeshacer.js
//
// DESHACER LO QUE TODAVÍA NO MOVIÓ NADA, DESDE EL CHAT (tanda 5 del
// relevamiento, 2026-12-05).
//
// Cuatro operaciones que ya existen en la pantalla, por LA MISMA RUTA del botón
// y con sus mismas reglas:
//
//   · descartar_venta_en_espera   → DELETE /api/pos-ventas/en-espera/[id]   ("Descartar" en la hoja En espera del POS)
//   · anular_pedido_proveedor     → POST   /api/compras-proveedor/anular/[id] ("Anular pedido")
//   · cancelar_pedido_deposito    → POST   /api/pos-transferencias/cancelar  ("Cancelar pedido", del local o del depósito)
//   · borrar_recepcion_preparada  → DELETE /api/compras-proveedor/comprobantes/borrar/[id] (el tacho del comprobante)
//
// Acá no se decide nada de negocio: la ruta rechaza lo que no se puede (con
// pagos, recibido, empezado, cambiado). Lo que se agrega es lo de las
// escrituras de dos pasos del MCP (`confirmaciones.js`):
//
//   · SIN confirmacionId solo se lee —por las rutas de lectura de la misma
//     pantalla— y se muestra qué se va a deshacer y qué no se toca. Lo que la
//     pantalla no dejaría hacer vuelve sin confirmacionId, dicho con las mismas
//     funciones que usa la ruta (`sePuedeAnular`, `frenoPorPagos`,
//     `sePuedeBorrar`) o con lo que contesta la ruta de lectura.
//   · El confirmacionId queda atado a la HUELLA del estado que se mostró
//     (`deshacerDelChat.js`). Al confirmar se vuelve a leer: si cambió algo
//     —lo editaron, el depósito lo empezó, se recibió, apareció un pago—, no
//     se aplica y hay que previsualizar de nuevo.
//
// La Bitácora es la de la ruta, con origen MCP (`llamarRuta`). El motivo, que
// ninguna de las cuatro rutas pide, viaja en el contexto y se suma a esa misma
// fila (`conMotivo` del interceptor): no se escribe una segunda.

import { z } from "zod";

import { GET as rutaVentasEnEsperaLeer } from "@/app/api/pos-ventas/en-espera/route";
import { DELETE as rutaVentaEnEsperaDescartar } from "@/app/api/pos-ventas/en-espera/[id]/route";
import { GET as rutaPedidoObtener } from "@/app/api/compras-proveedor/obtener/route";
import { POST as rutaComprasAnular } from "@/app/api/compras-proveedor/anular/[id]/route";
import { GET as rutaComprobantesListar } from "@/app/api/compras-proveedor/comprobantes/listar/route";
import { DELETE as rutaComprobanteBorrar } from "@/app/api/compras-proveedor/comprobantes/borrar/[id]/route";
import { GET as rutaPosSolicitados } from "@/app/api/pos-transferencias/solicitados/route";
import { GET as rutaPosDetalle } from "@/app/api/pos-transferencias/detalle/route";
import { POST as rutaPosCancelar } from "@/app/api/pos-transferencias/cancelar/route";
import { GET as rutaPedidosCarrito } from "@/app/api/pedidos/carrito/route";

import { ventaEnDetalle, ventaPedida } from "@/lib/mcp/ventaEnEsperaDelChat";
import { sePuedeAnular, frenoPorPagos, textoDeAnular } from "@/lib/compras-proveedor/anularPedido";
import { identidadDelComprobante, sePuedeBorrar, textoDeBorrado } from "@/lib/compras-proveedor/comprobante/borrado";
import { ESTADO_PEDIDO } from "@/lib/pedidos/estados";
import { comoSeTomo } from "@/lib/pedidos/listaDelChat";
import { rotuloDeLoPedido } from "@/lib/pedidos/preparacionDelPedido";
import { textoDeLoPreparado } from "@/lib/pedidos/pdfDelPedido";
import { estaRevisada } from "@/lib/pedidos/revisionDeLinea";
import { operadorExigidoSegunConfig } from "@/lib/operador";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { divisionesQueDeshaceBorrar } from "@/lib/compras-proveedor/recepcion/dividirRenglon";
import { MOTIVO_CONFIRMACION, consumirConfirmacion, crearConfirmacion, jsonEstable, mismosArgumentos } from "@/lib/mcp/confirmaciones";
import {
  avisoDeLaDivision,
  huellaDeLaVentaEnEspera,
  huellaDelComprobante,
  huellaDelPedidoAlDeposito,
  huellaDelPedidoProveedor,
  mismaHuella,
} from "@/lib/mcp/deshacerDelChat";

// ── ARGUMENTOS QUE SE REPITEN ──────────────────────────────────────────────

// Exportados: las herramientas de anular con compensación
// (`herramientasAnulacion.js`) usan estos mismos argumentos y los mismos dos
// pasos, no una copia.
export const confirmacionId = z
  .string()
  .min(10)
  .max(200)
  .optional()
  .describe(
    "Sin este campo la herramienta SOLO PREVISUALIZA y no toca nada: devuelve qué se va a deshacer, qué no se toca y un confirmacionId. " +
      "Para aplicar, MOSTRÁSELO AL USUARIO Y PREGUNTALE SI ESTÁ DE ACUERDO; solo si dice que sí, llamá otra vez con los MISMOS argumentos y ese confirmacionId (vence a los 10 minutos y sirve una sola vez)."
  );
const motivo = z
  .string()
  .min(1)
  .max(300)
  .optional()
  .describe("Por qué se deshace, si el usuario lo dice. Opcional: queda en la Bitácora del ERP junto a la operación.");
export const localIdOpcional = z
  .number()
  .int()
  .positive()
  .optional()
  .describe("Id de la ubicación (sale de listar_ubicaciones). Opcional: sin él, la del usuario. Un usuario que no es administrador solo actúa en su propio local.");

/**
 * Lo que dice una herramienta cuando la ruta va a pedir el PIN del operario,
 * que el chat no tiene. Lo mismo que contar_stock: desde el chat solo puede la
 * cuenta que trabaja sin PIN.
 */
export const TEXTO_PIN_DEL_OPERARIO =
  "En este local hace falta el PIN del operario para hacer esto, y el chat no tiene PIN: desde el chat solo pueden un administrador o el dueño en su propio local. Hacelo desde la pantalla, identificándote con tu PIN.";

export const DESTRUCTIVA =
  "DESTRUCTIVA: no se puede volver atrás desde el chat. DOS PASOS: sin confirmacionId solo previsualiza; confirmá con el usuario antes del segundo paso. ";

// ── LOS DOS PASOS ──────────────────────────────────────────────────────────

/**
 * Previsualiza o aplica, según venga el confirmacionId.
 *
 * `leer()` devuelve una de tres:
 *   · `{ respuesta }`  algo que contestar tal cual (no encontrado, candidatos);
 *   · `{ prohibido, datos }`  la pantalla no lo dejaría: 422, sin confirmacionId;
 *   · `{ huella, datos, mensaje }`  lo que se mostraría y su huella.
 * `aplicar(leido, { argumentosDeLaVista })` corre la ruta del botón.
 *
 * `fueraDeLaHuella`: argumentos que pueden venir distintos —o recién— al
 * confirmar sin que eso sea un cambio. El motivo de editar renglones (DAB
 * #1104, 2026-12-16): el chat lo mandaba solo en el segundo paso y la
 * confirmación se rechazaba con "Los datos cambiaron". La herramienta decide
 * cuál usa con `argumentosDeLaVista`, lo que se guardó al previsualizar.
 */
export async function enDosPasos(a, ctx, { leer, aplicar, verbo, fueraDeLaHuella = [] }) {
  if (a.confirmacionId) return confirmar(a, ctx, { leer, aplicar, fueraDeLaHuella });

  const leido = await leer();
  if (leido.respuesta) return leido.respuesta;
  // 422 y no 409: el MCP lee un 409 que nombra un local como "falta elegir el
  // local" (`mensajeDeError`), y "desde el local ya no se puede" no es eso.
  if (leido.prohibido) {
    return { status: 422, datos: { ok: false, aplicado: false, error: leido.prohibido, ...leido.datos } };
  }
  const { id, venceEn } = await crearConfirmacion(ctx.db, {
    usuarioId: ctx.usuario.id,
    clienteId: ctx.clienteId,
    herramienta: ctx.herramienta,
    localId: ctx.localId,
    argumentos: JSON.parse(jsonEstable({ ...a, confirmacionId: undefined })),
    previsualizacion: leido.huella,
  });
  return {
    status: 200,
    datos: {
      ok: true,
      aplicado: false,
      previsualizacion: true,
      ...leido.datos,
      confirmacionId: id,
      venceEn: venceEn.toISOString(),
      mensaje:
        `Todavía NO se ${verbo} nada. ${leido.mensaje} ` +
        "Mostrale al usuario qué se va a deshacer y qué no se toca, y preguntale si está de acuerdo. Solo si dice que sí, llamá de nuevo con los mismos argumentos y este confirmacionId.",
    },
  };
}

/**
 * El segundo paso. La confirmación se consume ANTES de leer: un id usado,
 * vencido o ajeno se rechaza por lo que es, aunque lo que mostraba ya no
 * esté (reenviar el id de un pedido cancelado dice "ya se usó", no "no se
 * encontró"). Y lo que ya no se encuentra, o se volvió ambiguo, es un cambio.
 */
async function confirmar(a, ctx, { leer, aplicar, fueraDeLaHuella = [] }) {
  const sinLosDeAfuera = (x) => ({ ...x, ...Object.fromEntries(fueraDeLaHuella.map((k) => [k, undefined])) });
  const consumo = await consumirConfirmacion(ctx.db, {
    id: a.confirmacionId,
    usuarioId: ctx.usuario.id,
    clienteId: ctx.clienteId,
    herramienta: ctx.herramienta,
  });
  if (!consumo.ok) return { status: 409, datos: { ok: false, aplicado: false, error: consumo.error } };
  if ((consumo.confirmacion.localId ?? null) !== (ctx.localId ?? null) || !mismosArgumentos(sinLosDeAfuera(consumo.confirmacion.argumentos ?? {}), sinLosDeAfuera(a))) {
    return { status: 409, datos: { ok: false, aplicado: false, error: MOTIVO_CONFIRMACION.CAMBIO } };
  }
  const leido = await leer();
  if (leido.respuesta) {
    const deLaLectura = leido.respuesta.datos?.error ?? leido.respuesta.datos?.comprobantePendiente?.motivo ?? leido.respuesta.datos?.pedidoPendiente?.motivo ?? leido.respuesta.datos?.ventaPendiente?.motivo;
    return { status: 422, datos: { ok: false, aplicado: false, error: `${MOTIVO_CONFIRMACION.CAMBIO}${deLaLectura ? ` ${deLaLectura}` : ""}` } };
  }
  if (leido.prohibido) return { status: 422, datos: { ok: false, aplicado: false, error: `${MOTIVO_CONFIRMACION.CAMBIO} ${leido.prohibido}`, ...leido.datos } };
  if (!mismaHuella(consumo.confirmacion.previsualizacion, leido.huella)) {
    return { status: 409, datos: { ok: false, aplicado: false, error: MOTIVO_CONFIRMACION.CAMBIO, ahora: leido.datos } };
  }
  return aplicar(leido, { argumentosDeLaVista: consumo.confirmacion.argumentos ?? {} });
}

/** Un rechazo de la ruta, tal cual, marcado como no aplicado. */
export const noAplicado = (r) => ({ status: r.status, datos: { ...(r.datos ?? {}), ok: false, aplicado: false } });

// ── LAS CUATRO ─────────────────────────────────────────────────────────────

export const HERRAMIENTAS_DESHACER = [
  // ── DESCARTAR UNA VENTA EN ESPERA ─────────────────────────────────────
  {
    nombre: "descartar_venta_en_espera",
    titulo: "Descartar una venta en espera del POS",
    // El de vender en esa caja: es el mismo de crearla y editarla desde el chat.
    permiso: "pos.usar",
    destructiva: true,
    descripcion:
      DESTRUCTIVA +
      "Descarta una venta en espera del POS de una ubicación, identificada por su número, como el botón 'Descartar' de la hoja En espera: la venta se borra de la hoja. " +
      "Una venta en espera no cobró ni movió nada (ni stock, ni caja, ni cuenta corriente), así que descartarla tampoco mueve nada. " +
      "La previsualización muestra la venta (cliente, productos, total) y su versión. Si entre la previsualización y la confirmación alguien la editó o una caja la retomó, no se descarta y hay que previsualizar de nuevo. " +
      "Sin número vuelve con las ventas en espera de esa ubicación para preguntar cuál; no elijas por tu cuenta.",
    argumentos: {
      localId: z.number().int().positive().describe("Id de la ubicación de la venta en espera (sale de listar_ubicaciones)."),
      venta: z.number().int().positive().optional().describe("Número de la venta en espera. Sin él, vuelve con las de la ubicación."),
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "descartó",
        leer: async () => {
          const lista = await consultar(rutaVentasEnEsperaLeer, "/api/pos-ventas/en-espera");
          if (lista.status !== 200 || !lista.datos?.ok) return { respuesta: lista };
          const p = ventaPedida(lista.datos.items, a.venta, { local: lista.datos.local });
          if (!p.venta) return { respuesta: p };
          const venta = ventaEnDetalle(p.venta);
          return {
            huella: huellaDeLaVentaEnEspera(p.venta),
            datos: {
              seDescarta: venta,
              noSeToca:
                "No cobra, no vende y no mueve stock, caja ni cuenta corriente: la venta en espera no había movido nada. Las otras ventas en espera de la ubicación quedan como están.",
            },
            mensaje: `Se descartaría la venta en espera #${venta.numero} de ${venta.ubicacion} (${venta.productos} producto(s), $${venta.total}).`,
            venta: p.venta,
          };
        },
        aplicar: async ({ venta }) => {
          const r = await consultar(rutaVentaEnEsperaDescartar, `/api/pos-ventas/en-espera/${venta.id}`, { version: venta.version }, {
            metodo: "DELETE",
            params: { id: String(venta.id) },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              descartada: venta.id,
              mensaje: `Venta en espera #${venta.id} descartada: ya no está en la hoja En espera del POS. No se movió stock, caja ni cuenta corriente.`,
            },
          };
        },
      }),
  },

  // ── ANULAR UN PEDIDO A PROVEEDOR ──────────────────────────────────────
  {
    nombre: "anular_pedido_proveedor",
    titulo: "Anular un pedido a proveedor que no se recibió",
    // El de la ruta de anular, el mismo de crearlo.
    permiso: "compras.crear",
    destructiva: true,
    descripcion:
      DESTRUCTIVA +
      "Anula un pedido a proveedor que todavía NO SE RECIBIÓ (borrador, confirmado o enviado), por su número, como el botón 'Anular pedido'. No se borra: queda anulado y, si estaba enviado, sale de Recibir mercadería; las facturas subidas a ese pedido se anulan con él. " +
      "No mueve stock, costos ni deudas, porque el pedido no se recibió. " +
      "NO se puede: un pedido ya recibido o ya anulado, ni uno con pagos registrados al proveedor (primero se anula el pago). Si es así, la previsualización lo dice y no da confirmacionId. " +
      "Si entre la previsualización y la confirmación el pedido cambió (lo editaron, se recibió, apareció un pago o una factura), no se anula y hay que previsualizar de nuevo.",
    argumentos: {
      pedido: z.number().int().positive().describe("Número del pedido a proveedor (el #)."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "anuló",
        leer: async () => {
          const o = await consultar(rutaPedidoObtener, "/api/compras-proveedor/obtener", { id: a.pedido });
          if (o.status !== 200 || !o.datos?.ok) return { respuesta: { status: o.status, datos: { ok: false, error: `Pedido #${a.pedido}: ${o.datos?.error ?? "no se pudo leer."}` } } };
          const pedido = o.datos.item;
          const lc = await consultar(rutaComprobantesListar, "/api/compras-proveedor/comprobantes/listar", { pedidoId: a.pedido });
          if (lc.status !== 200 || !lc.datos?.ok) return { respuesta: lc };
          const facturas = (lc.datos.items ?? []).filter((c) => c.estado !== "ANULADO");
          const pagos = o.datos.cuentaPorPagar?.cantidadPagos ?? 0;
          const t = textoDeAnular({ pedidoId: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, productos: pedido.detalles?.length ?? 0, facturas: facturas.length, estado: pedido.estado });
          const datos = {
            pedido: {
              numero: pedido.id,
              proveedor: pedido.proveedor?.nombre ?? null,
              estado: pedido.estado,
              ubicacion: o.datos.ubicacionDuena?.nombre ?? null,
              productos: (pedido.detalles ?? []).map((d) => ({
                producto: d.producto?.nombre || d.producto?.base?.nombre || `Producto #${d.productoLocalId}`,
                cantidad: Number(d.cantidad),
                unidad: d.unidad,
                precio: d.precioCosto == null ? null : Number(d.precioCosto),
              })),
              pagosRegistrados: pagos,
            },
            facturasQueSeAnulan: facturas.map((c) => ({ comprobante: c.id, numero: identidadDelComprobante(c) })),
            queSeHace: t.texto,
            ...(t.aviso ? { aviso: t.aviso } : {}),
            noSeToca: "No mueve stock, costos ni deudas: el pedido no se recibió. No se borra nada: el pedido y sus facturas quedan anulados.",
          };
          const prohibido = !sePuedeAnular(pedido.estado) ? `No se puede anular un pedido en estado ${pedido.estado}.` : frenoPorPagos(pagos);
          if (prohibido) return { prohibido, datos };
          return {
            huella: huellaDelPedidoProveedor(pedido, { facturas, pagos }),
            datos,
            mensaje: t.texto,
            pedido,
          };
        },
        aplicar: async ({ pedido }) => {
          const r = await consultar(rutaComprasAnular, `/api/compras-proveedor/anular/${pedido.id}`, {}, {
            metodo: "POST",
            params: { id: String(pedido.id) },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          const facturas = r.datos.comprobantesAnulados ?? 0;
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              pedido: pedido.id,
              estado: r.datos.item?.estado ?? "ANULADO",
              facturasAnuladas: facturas,
              link: `${ctx.raizPublica}/modulos/compras-proveedor/${pedido.id}`,
              mensaje: `Pedido #${pedido.id} anulado${facturas ? `, con ${facturas} factura(s)` : ""}. No se movió stock, costos ni deudas.`,
            },
          };
        },
      }),
  },

  // ── CANCELAR UN PEDIDO AL DEPÓSITO ────────────────────────────────────
  {
    nombre: "cancelar_pedido_deposito",
    titulo: "Cancelar un pedido de un local al depósito",
    // La ruta deja al local con pedidos.editar y al depósito con el permiso de despachar.
    permiso: ["pedidos.editar", "pos_transferencias.enviar"],
    destructiva: true,
    descripcion:
      DESTRUCTIVA +
      "Cancela un pedido de un local al depósito que está SOLICITADO (el local ya lo pidió y el depósito no lo despachó), por su número, como 'Cancelar pedido' de la pantalla. " +
      "Desde el LOCAL solo se puede mientras el depósito no lo empezó a preparar; desde el DEPÓSITO de ese pedido, aunque lo haya empezado. Un pedido ya enviado no se cancela: se maneja desde la transferencia. " +
      "No mueve stock: lo preparado todavía no movió nada. El pedido queda cancelado con sus renglones (no se borran), y lo que el chat había sumado y el local no aceptó se descarta. " +
      "Si entre la previsualización y la confirmación el pedido cambió (el depósito empezó a prepararlo o lo envió, el local le sumó productos), no se cancela y hay que previsualizar de nuevo. " +
      "Sin número vuelve con los pedidos solicitados que se ven desde esa ubicación para preguntar cuál; no elijas por tu cuenta.",
    argumentos: {
      pedido: z.number().int().positive().optional().describe("Número del pedido al depósito. Sin él, vuelve con los solicitados para preguntar."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "canceló",
        leer: async () => {
          // Los solicitados que ve esta ubicación, con `depositoEmpezo`: la
          // lista de la pantalla, del local o del depósito.
          const s = await consultar(rutaPosSolicitados, "/api/pos-transferencias/solicitados");
          if (s.status !== 200 || !s.datos?.ok) return { respuesta: s };
          const solicitados = s.datos.items ?? [];
          const candidato = (x) => ({ pedido: x.id, de: x.origenNombre, para: x.destinoNombre, productos: x.itemCount, solicitado: x.solicitadoAt, empezado: x.depositoEmpezo });
          if (!a.pedido) {
            return {
              respuesta: {
                status: 200,
                datos: {
                  ok: true,
                  aplicado: false,
                  pedidoPendiente: {
                    motivo: solicitados.length ? `Falta el número del pedido. Hay ${solicitados.length} solicitado(s): preguntale al usuario cuál.` : "No hay pedidos solicitados para cancelar desde esta ubicación.",
                    candidatos: solicitados.map(candidato),
                  },
                },
              },
            };
          }
          const d = await consultar(rutaPosDetalle, "/api/pos-transferencias/detalle", { posId: a.pedido });
          if (d.status !== 200 || !d.datos?.ok) {
            return { respuesta: { status: d.status, datos: { ok: false, error: `Pedido #${a.pedido}: no se encontró desde esta ubicación (o ya se canceló).`, candidatos: solicitados.map(candidato) } } };
          }
          const { encabezado, detalles = [] } = d.datos.item;
          const enLista = solicitados.find((x) => x.id === encabezado.id);
          const empezado = enLista?.depositoEmpezo === true;
          const desdeElDeposito = (await ctx.esDeposito()) === true;
          // Lo que el chat sumó y el local no aceptó: lo trae el carrito del
          // local para su pedido pendiente. El depósito no lo ve.
          let porAceptar = [];
          if (!desdeElDeposito) {
            const c = await consultar(rutaPedidosCarrito, "/api/pedidos/carrito");
            if (c.status === 200 && c.datos?.pendiente?.posId === encabezado.id) porAceptar = c.datos.pendiente.porAceptar ?? [];
          }
          const datos = {
            pedido: {
              numero: encabezado.id,
              estado: encabezado.estado,
              de: encabezado.origen?.nombre ?? null,
              para: encabezado.destino?.nombre ?? null,
              empezadoPorElDeposito: empezado,
              productos: detalles.map((x) => ({
                producto: x.productoNombre,
                pedido: rotuloDeLoPedido(x),
                ...(estaRevisada(x) ? { preparado: textoDeLoPreparado(x) } : {}),
              })),
            },
            porAceptarQueSeDescarta: porAceptar.map((p) => ({ producto: p.nombre, agregar: comoSeTomo(p, p.agregar) })),
            noSeToca:
              "No mueve stock: lo preparado todavía no movió nada. Los renglones quedan en el pedido cancelado, no se borran. " +
              (desdeElDeposito ? "" : "Lo que el chat hubiera dejado por aceptar se descarta. "),
          };
          let prohibido = null;
          // El PIN de operario: la ruta lo pide con la config del local de la
          // sesión (`requireOperadorSegunConfig`), y el chat nunca tiene PIN.
          // Se dice acá, como contar_stock, en vez de ofrecer una confirmación
          // que la ruta va a rechazar.
          const sesion = sesionDelUsuario(ctx.usuario);
          if (await operadorExigidoSegunConfig(sesion, { localId: sesion.localId })) prohibido = TEXTO_PIN_DEL_OPERARIO;
          else if ([ESTADO_PEDIDO.ENVIANDO, ESTADO_PEDIDO.ENVIADO].includes(encabezado.estado)) prohibido = "El pedido ya se envió. Se maneja desde la transferencia.";
          else if (encabezado.estado !== ESTADO_PEDIDO.SOLICITADO) prohibido = `El pedido está en "${encabezado.estado}": solo se cancelan pedidos solicitados.`;
          else if (empezado && !desdeElDeposito) prohibido = "El depósito ya está preparando el pedido: desde el local ya no se puede cancelar.";
          if (prohibido) return { prohibido, datos };
          return {
            huella: huellaDelPedidoAlDeposito(encabezado, detalles, { empezado, porAceptar }),
            datos,
            mensaje:
              `Se cancelaría el pedido #${encabezado.id} de ${datos.pedido.de} para ${datos.pedido.para} (${detalles.length} producto(s))` +
              (porAceptar.length ? `, y se descartaría lo que quedó por aceptar (${porAceptar.length}).` : "."),
            posId: encabezado.id,
          };
        },
        aplicar: async ({ posId }) => {
          const r = await consultar(rutaPosCancelar, "/api/pos-transferencias/cancelar", {}, { metodo: "POST", cuerpo: { posId }, motivo: a.motivo });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              pedido: posId,
              estado: ESTADO_PEDIDO.CANCELADO,
              mensaje: `Pedido #${posId} cancelado. No se movió stock; los renglones quedan en el pedido cancelado.`,
            },
          };
        },
      }),
  },

  // ── BORRAR EL COMPROBANTE DE UNA RECEPCIÓN PREPARADA ──────────────────
  {
    nombre: "borrar_recepcion_preparada",
    titulo: "Borrar el comprobante de una recepción que no se confirmó",
    // El de la ruta de borrar: es parte de recibir mercadería.
    permiso: "compras.recibir",
    destructiva: true,
    descripcion:
      DESTRUCTIVA +
      "Borra el comprobante (la factura o remito cargado, con sus renglones leídos y sus fotos) de una recepción que todavía NO SE CONFIRMÓ, como el tacho del comprobante en Recibir mercadería. " +
      "Se identifica por el número de la recepción (el pedido que devolvió preparar_recepcion_factura) y, si tiene más de un comprobante, por el comprobante: sin él vuelve con los candidatos. " +
      "No se puede borrar el comprobante de una compra ya RECIBIDA: la previsualización lo dice y no da confirmacionId. " +
      "No toca stock, costos ni deudas. Lo vinculado a mano se pierde. " +
      "Si la recepción tiene renglones DIVIDIDOS, antes de borrar se deshacen sus divisiones como con el botón de deshacer (el surtido se borra si nació con la división y nadie más lo usa, y los vínculos de código que la división dio de baja vuelven): la previsualización dice cuáles, decíselo al usuario antes de confirmar. " +
      "Si entre la previsualización y la confirmación el comprobante o el pedido cambió, no se borra y hay que previsualizar de nuevo.",
    argumentos: {
      recepcion: z.number().int().positive().describe("Número de la recepción: el pedido (el # que devolvió preparar_recepcion_factura)."),
      comprobante: z.number().int().positive().optional().describe("Solo si la recepción tiene más de un comprobante: el número de comprobante que eligió el usuario entre los candidatos."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "borró",
        leer: async () => {
          // El pedido por la ruta de la pantalla: uno de otra ubicación no se ve.
          const o = await consultar(rutaPedidoObtener, "/api/compras-proveedor/obtener", { id: a.recepcion });
          if (o.status !== 200 || !o.datos?.ok) return { respuesta: { status: o.status, datos: { ok: false, error: `Recepción #${a.recepcion}: ${o.datos?.error ?? "no se pudo leer."}` } } };
          const pedido = o.datos.item;
          const lc = await consultar(rutaComprobantesListar, "/api/compras-proveedor/comprobantes/listar", { pedidoId: pedido.id });
          if (lc.status !== 200 || !lc.datos?.ok) return { respuesta: lc };
          const comprobantes = lc.datos.items ?? [];
          const candidato = (c) => ({ comprobante: c.id, numero: identidadDelComprobante(c), estado: c.estado, productos: c._count?.lineas ?? 0, fotos: c.fotos ?? 0 });
          let c = null;
          if (a.comprobante) c = comprobantes.find((x) => x.id === a.comprobante) ?? null;
          else if (comprobantes.length === 1) c = comprobantes[0];
          if (!c) {
            const motivoPendiente = !comprobantes.length
              ? `La recepción #${pedido.id} no tiene comprobantes.`
              : a.comprobante
                ? `El comprobante ${a.comprobante} no es de la recepción #${pedido.id}. Los suyos son los candidatos.`
                : `La recepción #${pedido.id} tiene ${comprobantes.length} comprobantes: preguntale al usuario cuál.`;
            return { respuesta: { status: 200, datos: { ok: true, aplicado: false, comprobantePendiente: { motivo: motivoPendiente, candidatos: comprobantes.map(candidato) } } } };
          }

          // Las divisiones que la ruta va a deshacer antes de borrar, y qué le
          // pasa a cada surtido: lo calcula la misma regla del motor
          // (`divisionesQueDeshaceBorrar`). No hay ruta de lectura que lo
          // traiga, y es solo para decirlo.
          const { divisiones, surtidos } = await divisionesQueDeshaceBorrar(ctx.db, { comprobanteId: c.id });
          const aviso = avisoDeLaDivision({ divisiones, surtidos });
          const t = textoDeBorrado({
            lineas: c._count?.lineas ?? 0,
            vinculadas: c.lineasVinculadas ?? 0,
            fotos: c.fotos ?? 0,
            identidad: c.numero ? identidadDelComprobante(c) : null,
          });
          const datos = {
            recepcion: { numero: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, estado: pedido.estado, ubicacion: o.datos.ubicacionDuena?.nombre ?? null },
            seBorra: { ...candidato(c), total: c.totalLeido == null ? null : Number(c.totalLeido) },
            queSeHace: t.texto,
            ...(t.aviso ? { aviso: t.aviso } : {}),
            ...(aviso ? { divisionesQueSeDeshacen: aviso } : {}),
            noSeToca:
              "No toca stock, costos ni deudas: la recepción no se confirmó. Los otros comprobantes de la recepción quedan como están." +
              (divisiones.length ? " Deshacer las divisiones suelta las líneas del pedido de sus partes, como el botón de deshacer; los vínculos de código que la división no tocó quedan como están." : " No toca el pedido ni sus líneas."),
          };
          const puede = sePuedeBorrar(c, pedido.estado);
          if (!puede.ok) return { prohibido: puede.motivo, datos };
          return {
            huella: huellaDelComprobante(c, { estadoDelPedido: pedido.estado, divisiones, surtidos }),
            datos,
            mensaje: `${t.texto}${aviso ? ` ${aviso}` : ""}`,
            comprobante: c,
          };
        },
        aplicar: async ({ comprobante }) => {
          const r = await consultar(rutaComprobanteBorrar, `/api/compras-proveedor/comprobantes/borrar/${comprobante.id}`, {}, {
            metodo: "DELETE",
            params: { id: String(comprobante.id) },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              comprobante: comprobante.id,
              recepcion: comprobante.pedidoId,
              divisionesDeshechas: r.datos.divisionesDeshechas ?? 0,
              link: `${ctx.raizPublica}/modulos/compras-proveedor/${comprobante.pedidoId}`,
              mensaje: r.datos.queHacer ?? "Comprobante borrado.",
            },
          };
        },
      }),
  },
];
