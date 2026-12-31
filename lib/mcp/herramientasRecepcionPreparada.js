// lib/mcp/herramientasRecepcionPreparada.js
//
// CONSULTAR UNA RECEPCIÓN PREPARADA, RENGLÓN POR RENGLÓN, SIN TOCAR NADA
// (2026-12-16).
//
// De solo lectura: no escribe en la base ni en la Bitácora, y no lleva
// previsualizar ni confirmacionId. Lo que dice sale de tres lugares que ya
// existen, y de ningún cálculo nuevo:
//
//   · la conciliación de Recibir mercadería (`/api/compras-proveedor/
//     conciliacion/[pedidoId]`), con el mismo permiso y la misma ubicación que
//     la pantalla; con `renglones=1` trae además cómo lee el motor cada
//     renglón, con las cuentas de editar_renglon_recepcion
//     (`lecturaDeLosRenglones`);
//   · `fueraDeLaVariacion`, la marca de la previsualización de confirmar;
//   · `validarConfirmacion`: "qué impide confirmar" es la MISMA validación de
//     previsualizar_confirmar_recepcion —el cierre en ensayo incluido, que
//     vuelve atrás siempre—, no una lista aparte.

import { z } from "zod";

import { GET as rutaConciliacion } from "@/app/api/compras-proveedor/conciliacion/[pedidoId]/route";
import { GET as rutaPedidoObtener } from "@/app/api/compras-proveedor/obtener/route";
import { fueraDeLaVariacion, precioContestadoEnLaRecepcion, validarConfirmacion } from "@/lib/mcp/herramientasCompras";
import { paginaDeLista, TAMANIO_PAGINA_CONTROL_MAXIMO } from "@/lib/mcp/herramientasStock";
import { localIdOpcional } from "@/lib/mcp/herramientasDeshacer";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { resumenDelCierre } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { cierreDelPapel } from "@/lib/compras-proveedor/comprobante/cierreDelPapel";

/** Por página, por defecto. */
export const RENGLONES_POR_PAGINA = 50;

const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));

/** Lo que no se sabe no es cero: va como "sin dato" con su motivo. */
const sinDato = (motivo) => ({ sinDato: true, motivo });

// ¿El papel cierra contra su total impreso? Una sola definición, en
// lib/compras-proveedor/comprobante/cierreDelPapel.js (la lee también el
// detector de anomalías de compras).
export { cierreDelPapel };

/**
 * EN QUÉ LEE EL MOTOR LO QUE DICE EL PAPEL: unidad, bulto, caja de N bultos o
 * kilo. Sale de las mismas dos cifras con que `lecturaDicha` arma su texto: las
 * unidades por cada cosa del papel y el bulto de la ficha.
 */
export function facturaDeLaLectura({ enKilos, unidadesPorCadaCosaDelPapel: k, unidadesPorBultoDeLaFicha: f }) {
  if (enKilos) return { factura: "kilo" };
  if (!(k > 0)) return { factura: null };
  if (k === 1) return { factura: "unidad" };
  if (f > 1 && k === f) return { factura: "bulto" };
  if (f > 1 && k > f && k % f === 0) return { factura: "caja", bultosPorCaja: k / f };
  return { factura: "pack", unidadesPorPack: k };
}

/**
 * POR QUÉ NO HAY COSTO DEL PAPEL POR BULTO. El costo del papel es el subtotal
 * impreso repartido en los bultos (`comoSeVe`), así que falta por una de dos
 * causas, y son distintas: que el papel no traiga subtotal, o que el renglón no
 * tenga bultos en qué repartirlo (los Granix del #1104: el depósito los cuenta
 * por pieza, el subtotal está y el costo que propone el motor también).
 */
export function motivoSinCostoDelPapel(r) {
  if (r.subtotalDelPapel == null) return "El papel no trae subtotal para repartir.";
  if (!r.producto) return "Sin producto vinculado no se sabe en cuántos bultos repartir el subtotal impreso.";
  return "El subtotal impreso está, pero este producto no se cuenta por bulto (el depósito lo cuenta por pieza o por kilo): no hay costo del papel por bulto. El costo del renglón es el de proponeElMotor.";
}

/** Un renglón para el chat. `fila` es la fila de la pantalla del mismo renglón. */
function renglonDelChat(r, fila, variacionNormalPct) {
  const v = r.vista ?? {};
  const noEsMercaderia = r.noEsMercaderia ?? null;
  const sinVincular = !noEsMercaderia && !r.surtido && r.producto == null;
  const fuera = fila ? fueraDeLaVariacion({ ...fila, variacionNormalPct: fila.variacionNormalPct ?? variacionNormalPct }, costoQueProponeElPapel(fila)) : null;
  const escala = r.enKilos ? "kilo" : Number(r.factor?.unidadesPorBultoDeLaFicha) > 1 ? "bulto" : "unidad";
  return {
    lineaId: r.lineaId,
    renglon: r.renglon,
    comprobanteId: r.comprobanteId,
    descripcion: r.descripcion,
    codigoProveedor: r.codigoProveedor ?? null,
    producto: r.producto ?? (noEsMercaderia ? null : r.surtido ? "surtido: hay que dividirlo (dividir_renglon_recepcion)" : "falta vincular"),
    ...(noEsMercaderia ? { noEsMercaderia } : {}),
    ...(fila?.noVino === true ? { noVino: true } : {}),
    impreso: {
      cantidad: r.cantidadDelPapel,
      precio: r.precioImpreso ?? sinDato("El papel no trae precio por renglón, o no se leyó."),
      subtotal: r.subtotalDelPapel ?? sinDato("El papel no trae subtotal en este renglón."),
    },
    lecturaDelMotor: {
      comoLaLee: v.lectura ?? (r.enKilos ? "por kilo" : null),
      ...facturaDeLaLectura({ enKilos: r.enKilos, ...r.factor }),
      bultos: r.enKilos ? null : v.cantidadEnBultos ?? null,
      unidades: r.enKilos ? null : v.cantidadEnUnidades ?? null,
      kilos: r.enKilos ? r.kilos ?? sinDato("El papel no trae los kilos: se cargan en la hoja de Corregir.") : null,
      unidadesPorBultoDeLaFicha: r.factor?.unidadesPorBultoDeLaFicha ?? null,
    },
    editadaAMano: r.edicionDeLectura || r.corregidoAManoEn
      ? {
          ...(r.edicionDeLectura ? { lectura: { puesto: r.edicionDeLectura.puesto ?? null, en: r.edicionDeLectura.en ?? null } } : {}),
          ...(r.corregidoAManoEn ? { papelCorregidoEnLaHoja: r.corregidoAManoEn } : {}),
        }
      : false,
    costo: noEsMercaderia || fila?.noVino === true
      ? null
      : {
          escala,
          delErpAntes: v.costoDelErpPorBulto ?? sinDato(r.producto ? "El producto no tiene costo en el ERP." : "Sin producto vinculado no hay costo del ERP."),
          delPapel: v.costoDelPapelPorBulto ?? sinDato(motivoSinCostoDelPapel(r)),
          proponeElMotor: v.costoPorBulto ?? sinDato("El motor no propone costo para este renglón (papel que no cierra o sin producto)."),
          // Con regalo del mismo producto, de dónde sale lo que propone.
          ...(v.costoConRegalo ? { conRegalo: v.costoConRegalo } : {}),
          diferenciaPct: v.diferenciaContraElErpPct ?? null,
          yaContestado: fila ? precioContestadoEnLaRecepcion(fila) : null,
          ...(fuera ? { fueraDeLaVariacion: fuera } : {}),
        },
    dudoso: v.dudoso === true,
    pendiente: r.pendiente ?? [],
  };
}

export const HERRAMIENTAS_RECEPCION_PREPARADA = [
  {
    nombre: "consultar_recepcion_preparada",
    titulo: "Ver una recepción preparada renglón por renglón",
    descripcion:
      "SOLO LECTURA: no cambia nada. Una recepción de mercadería preparada (la de preparar_recepcion_factura o la factura subida en Recibir mercadería), por su número de pedido. " +
      "Devuelve el papel original (proveedor, tipo y número si tiene, fecha, total y pie impresos, y si cierra contra su total) y, por renglón: lineaId (el que usa editar_renglon_recepcion), descripción y código del proveedor del papel, " +
      "producto vinculado o 'falta vincular', cantidad, precio y subtotal impresos, cómo lo lee el motor (unidad, bulto, caja de N bultos o kilo) con bultos, unidades y kilos, si una persona lo editó, " +
      "el costo del ERP de antes, el del papel y el que propone el motor (en la escala que dice 'escala'), el % de diferencia, si el precio ya se contestó en la recepción ('papel', 'erp' o 'sin contestar') y si es dudoso. " +
      "Arriba un resumen: renglones sin vincular, dudosos, con diferencia mayor a la variación normal del proveedor, si el papel cierra, y si se puede confirmar o qué lo impide (la misma validación que previsualizar_confirmar_recepcion). " +
      "Para saber si se puede confirmar, ensaya la confirmación dentro de una transacción y la deshace, igual que previsualizar_confirmar_recepcion: no deja nada guardado. " +
      "Lo que no se sabe va como 'sin dato' con el motivo, nunca como cero. Renglones paginados; el resumen cuenta todos.",
    argumentos: {
      recepcion: z.number().int().positive().describe("Número del pedido de la recepción (el que devolvió preparar_recepcion_factura)."),
      pagina: z.number().int().positive().optional().describe("Página de renglones, desde 1."),
      tamanioPagina: z.number().int().positive().max(TAMANIO_PAGINA_CONTROL_MAXIMO).optional().describe(`Renglones por página (por defecto ${RENGLONES_POR_PAGINA}).`),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO + 50,
    ejecutar: async (a, consultar, ctx) => {
      const o = await consultar(rutaPedidoObtener, "/api/compras-proveedor/obtener", { id: a.recepcion });
      if (o.status !== 200 || !o.datos?.ok) return { status: o.status, datos: { ok: false, error: `Recepción #${a.recepcion}: ${o.datos?.error ?? "no se pudo leer."}` } };
      const pedido = o.datos.item;
      const conc = await consultar(rutaConciliacion, `/api/compras-proveedor/conciliacion/${pedido.id}`, { renglones: 1 }, { params: { pedidoId: String(pedido.id) } });
      if (conc.status !== 200 || !conc.datos?.ok) return conc;
      const grupos = (conc.datos.grupos ?? []).filter((g) => g.comprobante);
      const variacionNormalPct = conc.datos.proveedor?.variacionNormalPct ?? null;

      // El papel, con lo que la conciliación no trae del pie. De los mismos
      // comprobantes que devolvió la ruta, que ya decidió el alcance.
      const ids = grupos.map((g) => g.comprobante.id);
      const papeles = ids.length
        ? await ctx.db.comprobanteProveedor.findMany({
            where: { id: { in: ids } },
            select: { id: true, tipo: true, puntoVenta: true, numero: true, fecha: true, estado: true, totalLeido: true, netoLeido: true, ivaLeido: true, internoLeido: true, conceptosDelPieLeidos: true },
          })
        : [];
      const papelDe = new Map(papeles.map((p) => [p.id, p]));
      const comprobantes = grupos.map((g) => {
        const p = papelDe.get(g.comprobante.id) ?? {};
        const cierre = cierreDelPapel(p.estado ?? g.comprobante.estado);
        return {
          id: g.comprobante.id,
          tipo: p.tipo ?? null,
          puntoVenta: p.puntoVenta ?? null,
          numero: p.numero ?? sinDato("El papel no tiene número (remito o planilla)."),
          fecha: p.fecha ? String(p.fecha instanceof Date ? p.fecha.toISOString() : p.fecha).slice(0, 10) : null,
          totalImpreso: p.totalLeido != null ? Number(p.totalLeido) : sinDato("El papel no trae total impreso."),
          totalAPagar: g.comprobante.totalAPagar ?? null,
          pieImpreso: {
            neto: n(p.netoLeido),
            iva: n(p.ivaLeido),
            internos: n(p.internoLeido),
            otrosConceptos: p.conceptosDelPieLeidos ?? null,
          },
          estado: p.estado ?? g.comprobante.estado ?? null,
          cierraContraSuTotal: cierre.cierra,
          ...(cierre.motivo ? { porQue: cierre.motivo } : {}),
        };
      });

      const filaDe = new Map(grupos.flatMap((g) => (g.filas ?? []).map((f) => [f.lineaId, f])));
      const todos = (conc.datos.renglones ?? []).map((r) => renglonDelChat(r, filaDe.get(r.lineaId), variacionNormalPct));

      // ¿Se puede confirmar? La validación de previsualizar_confirmar_recepcion.
      const v = await validarConfirmacion({ recepcion: pedido.id }, consultar, ctx);
      // El texto es el de esa herramienta y habla de SUS argumentos: se dice.
      const deConfirmar = (t) => `Para confirmar_recepcion: ${t}`;
      const confirmar = v.respuesta
        ? { sePuede: false, queLoImpide: deConfirmar(v.respuesta.datos?.error ?? `la validación contestó ${v.respuesta.status}`), conHerramienta: "previsualizar_confirmar_recepcion" }
        : v.prohibido
        ? { sePuede: false, queLoImpide: deConfirmar(v.prohibido), conHerramienta: "previsualizar_confirmar_recepcion" }
        : { sePuede: true, deuda: v.datos?.deuda ?? null, conHerramienta: "previsualizar_confirmar_recepcion" };

      const cierres = comprobantes.map((c) => c.cierraContraSuTotal);
      const p = paginaDeLista(todos, { pagina: a.pagina, tamanioPagina: a.tamanioPagina ?? RENGLONES_POR_PAGINA });
      return {
        status: 200,
        datos: {
          ok: true,
          soloLectura: true,
          recepcion: { numero: pedido.id, estado: pedido.estado, proveedor: pedido.proveedor?.nombre ?? conc.datos.proveedor?.nombre ?? null, ubicacion: o.datos.ubicacionDuena?.nombre ?? null },
          comprobantes,
          resumen: {
            renglones: todos.length,
            sinVincular: todos.filter((r) => r.producto === "falta vincular").length,
            dudosos: todos.filter((r) => r.dudoso).length,
            conDiferenciaMayorALaVariacion: todos.filter((r) => r.costo?.fueraDeLaVariacion).length,
            variacionNormalPct,
            // El mismo número que dice "Cerrar la recepción" en la pantalla.
            preciosSinContestar: resumenDelCierre({ filas: grupos.flatMap((g) => g.filas ?? []) }).preciosSinContestar,
            editadosAMano: todos.filter((r) => r.editadaAMano).length,
            elPapelCierra: !comprobantes.length ? null : cierres.every((c) => c === true) ? true : cierres.some((c) => c === false) ? false : null,
            confirmar,
          },
          renglones: p.items,
          pagina: p.pagina,
          paginas: p.paginas,
          tamanioPagina: p.tamanioPagina,
          totalRenglones: p.total,
        },
      };
    },
  },
];
