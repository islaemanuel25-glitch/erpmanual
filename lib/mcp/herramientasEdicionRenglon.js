// lib/mcp/herramientasEdicionRenglon.js
//
// EDITAR LOS RENGLONES DE UNA RECEPCIÓN PREPARADA, DESDE EL CHAT, Y DESHACERLO
// (DAB #1104, 2026-12-16).
//
// Dos herramientas de dos pasos, publicadas como
// previsualizar_editar_renglon_recepcion / editar_renglon_recepcion y
// previsualizar_deshacer_edicion_renglon_recepcion /
// deshacer_edicion_renglon_recepcion (`dosPasos.js`), sobre
// /api/compras-proveedor/recepcion/editar-renglon. La regla está en
// `lib/compras-proveedor/recepcion/edicionDeRenglon.js`: escribe la misma
// elección de lectura que la hoja de Corregir, y el antes y el después salen
// de la misma conciliación que dibuja Recibir mercadería.

import { z } from "zod";

import { DELETE as rutaDeshacer, POST as rutaEditar } from "@/app/api/compras-proveedor/recepcion/editar-renglon/route";
import { numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";

const RUTA = "/api/compras-proveedor/recepcion/editar-renglon";

/** Cuántos renglones se editan como mucho en una operación. */
const MAX_RENGLONES = 200;

const numeroOTexto = z.union([z.number().positive(), z.string().min(1).max(30)]);

const recepcion = z.number().int().positive().describe("Número del pedido de la recepción (el que devolvió preparar_recepcion_factura).");
/**
 * EL MOTIVO NO ENTRA EN LA HUELLA (Emanuel, 2026-12-16): el chat suele decirlo
 * recién al confirmar. Vale el que viene al confirmar; si no viene, el de la
 * previsualización.
 */
const motivoQueVale = (a, deLaVista) => a.motivo ?? deLaVista?.motivo ?? undefined;

const motivo = z.string().min(1).max(300).optional().describe("Por qué se edita, si el usuario lo dice. Opcional: queda en la Bitácora.");

/** Un renglón por línea, como se dice: "5 cajas de 10 bultos", "50 bultos a $6.735,57". */
function decirRenglon(r) {
  const a = r.antes ?? {};
  const d = r.despues ?? {};
  return (
    `Renglón ${r.renglon} (${r.descripcion}): ${numeroEscrito(a.cantidadEnBultos)} → ${numeroEscrito(d.cantidadEnBultos)} bultos, ` +
    `${numeroEscrito(a.cantidadEnUnidades)} → ${numeroEscrito(d.cantidadEnUnidades)} unidades, ` +
    `$${a.costoDelPapelPorBulto ?? "—"} → $${d.costoDelPapelPorBulto ?? "—"} el bulto en el papel, subtotal $${d.subtotal ?? a.subtotal ?? "—"}` +
    (d.diferenciaContraElErpPct != null ? `, ${d.diferenciaContraElErpPct} % contra el ERP` : "")
  );
}

export const HERRAMIENTAS_EDICION_RENGLON = [
  {
    nombre: "editar_renglon_recepcion",
    titulo: "Editar en qué factura el proveedor renglones de una recepción preparada",
    permiso: "compras.recibir",
    // Reemplaza la lectura que tenía el renglón (se deshace con deshacer_edicion_renglon_recepcion).
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Corrige CÓMO SE LEE uno o varios renglones de una recepción PREPARADA (no confirmada): en qué factura el proveedor lo que dice el papel —por unidad, por bulto, o por una caja de varios bultos— y, si el usuario lo dice, la cantidad y el costo. " +
      "Ejemplo: el papel dice 'Café 7 g: 5' a $67.355,70 y son 5 cajas madre de 10 cajitas, y la cajita es el bulto de la ficha: factura 'caja' con bultosPorCaja 10 (o cantidad 50 y factura 'bulto'). Quedan 50 bultos a $6.735,57 y el subtotal del papel no cambia. " +
      "Lo que se guarda es la lectura del renglón, la misma que elige la hoja de Corregir de Recibir mercadería; los números impresos del papel (descripción, cantidad, precio, subtotal), el producto vinculado, el código del proveedor y la ficha del producto (bulto, presentación, unidad) NO se tocan. " +
      "La cuenta la hace el mismo motor que la pantalla. Si la edición no cierra contra el subtotal impreso (un centavo de tolerancia por renglón) o no da una cantidad entera por cada cosa del papel, la previsualización lo dice con el número y no da confirmacionId. " +
      "Los renglones del mismo producto en la recepción van juntos en la misma operación. Un producto que se cuenta por kilo va con factura 'kilo' y sus kilos son los del papel (acepta coma: '12,345'). " +
      "La previsualización devuelve por renglón el antes y el después: bultos, unidades, costo del bulto y de la unidad según el papel, costo que escribiría el motor, subtotal y % contra el costo del ERP. " +
      "No mueve stock, no cambia costos ni precios vigentes, no genera deuda con el proveedor y no confirma la recepción (eso es confirmar_recepcion). Queda en la Bitácora. Para volver atrás: deshacer_edicion_renglon_recepcion.",
    argumentos: {
      recepcion,
      renglones: z
        .array(
          z.object({
            lineaId: z.number().int().positive().describe("El 'lineaId' del renglón, como lo devuelve preparar_recepcion_factura o consultar_compras."),
            factura: z
              .enum(["unidad", "bulto", "caja", "kilo"])
              .describe("En qué factura el proveedor: 'unidad' (suelta), 'bulto' (el bulto de la ficha), 'caja' (una caja de varios bultos; con bultosPorCaja) o 'kilo' (producto por peso)."),
            bultosPorCaja: z.number().int().min(2).max(1000).optional().describe("Solo con factura 'caja': cuántos bultos de la ficha trae la caja."),
            cantidad: numeroOTexto
              .optional()
              .describe("Cuántos de lo que dice 'factura' vinieron, si el usuario lo dice (acepta coma: '12,345'). Sin ella, la cantidad del papel."),
            costo: numeroOTexto.optional().describe("El costo del papel que dice el usuario, para comprobar que cierra con el subtotal impreso (acepta '6.735,57')."),
            costoEs: z.enum(["bulto", "unidad", "kilo"]).optional().describe("Con costo: si es por bulto, por unidad o por kilo."),
          })
        )
        .min(1)
        .max(MAX_RENGLONES)
        .describe("Los renglones a editar, todos en una sola operación: se aplican todos o ninguno."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    maxElementos: MAX_RENGLONES,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "editó",
        fueraDeLaHuella: ["motivo"],
        leer: async () => {
          const r = await consultar(rutaEditar, RUTA, {}, { metodo: "POST", cuerpo: { pedidoId: a.recepcion, renglones: a.renglones } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { pedido, renglones, huella, sinCambio } = r.datos;
          const datos = { recepcion: pedido?.id ?? a.recepcion, proveedor: pedido?.proveedor ?? null, renglones };
          if (sinCambio) return { prohibido: `Los renglones de la recepción #${datos.recepcion} ya se leen así: no hay nada que editar.`, datos };
          return {
            huella,
            datos: { ...datos, noSeToca: "Ni los números impresos del papel, ni el producto vinculado, ni la ficha del producto, ni stock, costos, precios o deuda con el proveedor. No se confirma la recepción." },
            mensaje: `En la recepción #${datos.recepcion}: ${renglones.map(decirRenglon).join("; ")}.`,
          };
        },
        aplicar: async ({ huella }, { argumentosDeLaVista }) => {
          const r = await consultar(rutaEditar, RUTA, {}, {
            metodo: "POST",
            cuerpo: { pedidoId: a.recepcion, renglones: a.renglones, aplicar: true, esperado: huella },
            motivo: motivoQueVale(a, argumentosDeLaVista),
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              recepcion: r.datos.pedido?.id,
              renglones: r.datos.renglones,
              link: `${ctx.raizPublica}/modulos/compras-proveedor/${r.datos.pedido?.id}`,
              mensaje:
                `Recepción #${r.datos.pedido?.id}: ${r.datos.renglones.length} renglón(es) editado(s). ${r.datos.renglones.map(decirRenglon).join("; ")}. ` +
                "No se confirmó nada ni se movió stock, costos o deuda: falta confirmar_recepcion. Para volver atrás: deshacer_edicion_renglon_recepcion.",
            },
          };
        },
      }),
  },
  {
    nombre: "deshacer_edicion_renglon_recepcion",
    titulo: "Deshacer la edición de renglones de una recepción preparada",
    permiso: "compras.recibir",
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Deshace lo que hizo editar_renglon_recepcion: los renglones vuelven a leerse como antes de la primera edición. Sin lineaIds, todos los renglones editados de la recepción. " +
      "Solo mientras la recepción siga preparada (no confirmada ni anulada). La previsualización muestra por renglón el antes y el después. " +
      "No mueve stock, costos, precios ni deudas. Queda en la Bitácora.",
    argumentos: {
      recepcion,
      lineaIds: z.array(z.number().int().positive()).min(1).max(MAX_RENGLONES).optional().describe("Los renglones a deshacer. Sin esto, todos los editados."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    maxElementos: MAX_RENGLONES,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        fueraDeLaHuella: ["motivo"],
        leer: async () => {
          const r = await consultar(rutaDeshacer, RUTA, {}, { metodo: "DELETE", cuerpo: { pedidoId: a.recepcion, lineaIds: a.lineaIds } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { pedido, renglones, huella } = r.datos;
          return {
            huella,
            datos: { recepcion: pedido?.id ?? a.recepcion, proveedor: pedido?.proveedor ?? null, renglones },
            mensaje: `En la recepción #${pedido?.id ?? a.recepcion} se desharía la edición de: ${renglones.map(decirRenglon).join("; ")}.`,
          };
        },
        aplicar: async ({ huella }, { argumentosDeLaVista }) => {
          const r = await consultar(rutaDeshacer, RUTA, {}, {
            metodo: "DELETE",
            cuerpo: { pedidoId: a.recepcion, lineaIds: a.lineaIds, aplicar: true, esperado: huella },
            motivo: motivoQueVale(a, argumentosDeLaVista),
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              recepcion: r.datos.pedido?.id,
              renglones: r.datos.renglones,
              mensaje: `Recepción #${r.datos.pedido?.id}: ${r.datos.renglones.length} renglón(es) volvieron a leerse como antes de editarlos. No se movió stock, costos ni deuda.`,
            },
          };
        },
      }),
  },
];
