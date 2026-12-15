// lib/mcp/herramientasReprocesoMacheo.js
//
// VOLVER A CORRER EL MACHEO DE UNA RECEPCIÓN PREPARADA, DESDE EL CHAT
// (Arcor #1085, 2026-12-16).
//
// Una herramienta de dos pasos, publicada como
// previsualizar_reprocesar_macheo_recepcion y reprocesar_macheo_recepcion
// (`dosPasos.js`), sobre POST /api/compras-proveedor/recepcion/reprocesar-macheo.
// La regla está en `lib/compras-proveedor/recepcion/reprocesarMacheo.js`: el
// mismo motor de la pantalla, solo para los renglones sin producto.

import { z } from "zod";

import { POST as rutaReprocesar } from "@/app/api/compras-proveedor/recepcion/reprocesar-macheo/route";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";

const RUTA = "/api/compras-proveedor/recepcion/reprocesar-macheo";

/** Cuántos renglones devuelve como mucho: los de una factura larga. */
const MAX_RENGLONES = 400;

export const HERRAMIENTAS_REPROCESO_MACHEO = [
  {
    nombre: "reprocesar_macheo_recepcion",
    titulo: "Volver a correr el macheo de una recepción preparada",
    permiso: "compras.recibir",
    destructiva: false,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Vuelve a correr el motor de macheo (el mismo de la pantalla, las facturas, las boletas y las listas) sobre una recepción PREPARADA, sin crearla de nuevo ni duplicar el papel. " +
      "Solo completa los renglones que NO tienen producto: lo que alguien resolvió a mano, o marcó que no vino, no se toca. " +
      "La previsualización dice, por renglón sin producto, el producto que se asignaría y por qué (código exacto del proveedor, terminación del código, nombre ya asociado) o que queda pendiente y el motivo (sin vínculo, código de más de un producto, surtido que se divide con dividir_renglon_recepcion, posible lectura corrida, producto inactivo en la ubicación). " +
      "Un renglón vinculado por el código cuya descripción no coincide con la aprendida viene con 'revisar'. " +
      "No toca stock, costos, precios ni deudas, y no confirma la recepción (eso es confirmar_recepcion). Queda en la Bitácora. Si entre la previsualización y la confirmación alguien vinculó o quitó un producto, no aplica nada.",
    argumentos: {
      recepcion: z.number().int().positive().describe("Número del pedido de la recepción (el que devolvió preparar_recepcion_factura)."),
      localId: localIdOpcional,
      motivo: z.string().min(1).max(300).optional().describe("Por qué se reprocesa, si el usuario lo dice. Opcional: queda en la Bitácora."),
      confirmacionId,
    },
    maxElementos: MAX_RENGLONES,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "reprocesó",
        leer: async () => {
          const r = await consultar(rutaReprocesar, RUTA, {}, { metodo: "POST", cuerpo: { pedidoId: a.recepcion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { pedido, renglones, seAsignan, quedanPendientes, sePuede, huella } = r.datos;
          const datos = { recepcion: pedido?.id ?? a.recepcion, proveedor: pedido?.proveedor ?? null, seAsignan, quedanPendientes, renglones };
          if (!sePuede) {
            return {
              prohibido: renglones.length
                ? `No hay nada que completar en la recepción #${datos.recepcion}: los ${quedanPendientes} renglón(es) sin producto siguen pendientes, cada uno con su motivo.`
                : `No hay nada que completar en la recepción #${datos.recepcion}: todos sus renglones ya tienen producto.`,
              datos,
            };
          }
          return {
            huella,
            datos,
            mensaje: `En la recepción #${datos.recepcion} se asignarían ${seAsignan} renglón(es)${quedanPendientes ? ` y ${quedanPendientes} quedarían pendientes` : ""}. No se toca stock, costo, precio ni deuda.`,
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaReprocesar, RUTA, {}, {
            metodo: "POST",
            cuerpo: { pedidoId: a.recepcion, aplicar: true, esperado: huella },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ...r.datos,
              mensaje: `Recepción #${r.datos.pedido?.id}: ${r.datos.atadas} renglón(es) quedaron con su producto${r.datos.quedanPendientes ? ` y ${r.datos.quedanPendientes} siguen pendientes` : ""}. No se confirmó nada: falta confirmar_recepcion.`,
            },
          };
        },
      }),
  },
];
