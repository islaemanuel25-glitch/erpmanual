// lib/mcp/herramientasConfiguracion.js
//
// CAMBIAR LA CONFIGURACIÓN OPERATIVA DE UN PRODUCTO DESDE EL CHAT (2026-12-15).
//
// Dos herramientas de dos pasos, publicadas cada una como previsualizar_<x> y
// <x> (`dosPasos.js`):
//
//   · cambiar_configuracion_operativa          → POST /api/productos/configuracion-operativa
//   · deshacer_cambio_configuracion_operativa  → POST /api/productos/configuracion-operativa/deshacer
//
// Nacieron de la Mozzarella Paladini (3749): creada por kilo con compra por
// bulto, la recepción #1079 no le aceptaba los 14,13 kg del papel, y no había
// herramienta para corregirla sin tocar costos ni stock. Las reglas de qué
// combinación es compatible son `validarConfiguracionOperativa`; las que
// dependen del estado (stock, pendientes, dueño) están en
// `lib/productos/cambioDeConfiguracion.js`. Los dos pasos son los de las
// herramientas de deshacer (`enDosPasos`), con la huella del estado mostrado.

import { z } from "zod";

import { POST as rutaCambiar } from "@/app/api/productos/configuracion-operativa/route";
import { POST as rutaDeshacer } from "@/app/api/productos/configuracion-operativa/deshacer/route";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import { MODOS, UNIDADES } from "@/lib/productos/configuracionOperativa";

const DOS_PASOS = "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. ";

const peso = (que) => z.number().positive().max(1000).nullable().optional().describe(`${que}, en kilos. null lo borra.`);

/** Las ubicaciones y su stock, para el mensaje. */
function textoDeUbicaciones(ubicaciones = []) {
  if (!ubicaciones.length) return "Sin ubicaciones.";
  return `Stock por ubicación (no cambia): ${ubicaciones
    .map((u) => `${u.local}: ${u.stock === null ? "sin fila" : String(u.stock).replace(".", ",")}${u.enTransito ? ` (+${String(u.enTransito).replace(".", ",")} en tránsito)` : ""}`)
    .join("; ")}.`;
}

export const HERRAMIENTAS_CONFIGURACION = [
  {
    nombre: "cambiar_configuracion_operativa",
    titulo: "Cambiar cómo se compra, guarda, pide, envía y vende un producto",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Cambia la configuración operativa de un producto existente: por peso o no (unidadMedida kg o unidad), cómo se compra al proveedor (modoCompraProveedor: UNIDAD es por pieza o barra, la que lee los kilos del papel en un producto por kilo; BULTO es por bulto entero), " +
      "cómo lo vende el depósito (modoVentaDeposito PESO o PIEZA), el stock, el pedido y el envío (modoStock, modoPedido, modoEnvio), y los pesos (pesoReferenciaKg, pesoEsFijo, pesoPromedioKg). Lo hace quien administra la ficha (el depósito, o el local que creó el producto). " +
      "La configuración la decide quien la pide (por ejemplo, comprar y enviar por bulto y vender por kilo en el local es válido) y se valida con las mismas reglas que el formulario de edición del ERP, ni una más: pack o cajón con factor, compra por pieza solo en kg y venta por pieza del depósito solo en kg. " +
      "Pasar de kilo a unidad o al revés cambia qué significa el stock: se rechaza si hay stock distinto de cero en alguna ubicación o algo pendiente con el producto, y dice qué hacer. Dentro de por peso, o dentro de por unidad, se permite y avisa de lo pendiente. " +
      "El factor del pack y pasar entre unidad, pack y cajón no van por acá: eso es cambiar_presentacion. " +
      "Nunca toca stock, costos, precios, márgenes ni documentos: solo la ficha. La previsualización muestra cada campo antes y después, el stock por ubicación y los avisos de transferencias sin recibir, recepciones preparadas, pedidos abiertos y ventas en espera. " +
      "Si entre la previsualización y la confirmación cambió algo del producto, no aplica nada. La respuesta trae la operación de la Bitácora (configuracion:N) para deshacerlo con deshacer_cambio_configuracion_operativa.",
    argumentos: {
      productoId: z.number().int().positive().describe("Id del producto (el baseId de las demás herramientas)."),
      unidadMedida: z
        .enum(UNIDADES)
        .optional()
        .describe("Solo para pasar de kilo a otra cosa o al revés. Entre unidad, pack y cajón es cambiar_presentacion."),
      factorPack: z
        .number()
        .int()
        .min(2)
        .optional()
        .describe("Solo al pasar de kilo a pack o cajón: cuántas unidades trae el bulto. Cualquier otro cambio de factor es cambiar_presentacion."),
      modoCompraProveedor: z.enum(MODOS.modoCompraProveedor).optional().describe("UNIDAD: por pieza o barra (solo con kg). BULTO: por bulto."),
      modoVentaDeposito: z.enum(MODOS.modoVentaDeposito).optional().describe("PESO o PIEZA (PIEZA solo en productos por kilo)."),
      modoStock: z.enum(MODOS.modoStock).optional(),
      modoPedido: z.enum(MODOS.modoPedido).optional(),
      modoEnvio: z.enum(MODOS.modoEnvio).optional(),
      pesoEsFijo: z.boolean().optional().describe("true si cada pieza pesa siempre lo mismo (bolsa de peso)."),
      pesoReferenciaKg: peso("Cuánto pesa más o menos una pieza o barra"),
      pesoPromedioKg: peso("El peso promedio de una pieza"),
      localId: localIdOpcional,
      nota: z.string().min(1).max(300).optional().describe("Por qué se cambia, en palabras del usuario. Opcional: queda en la Bitácora."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      const { productoId, localId: _l, nota: _n, confirmacionId: _c, ...cambios } = a;
      const cuerpo = { productoId, cambios };
      return enDosPasos(a, ctx, {
        verbo: "cambió",
        leer: async () => {
          const r = await consultar(rutaCambiar, "/api/productos/configuracion-operativa", {}, { metodo: "POST", cuerpo });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { huella, sePuede, ok: _ok, ...datos } = r.datos;
          if (!sePuede) return { prohibido: `No se puede aplicar así: ${datos.texto} ${textoDeUbicaciones(datos.ubicaciones)}`, datos };
          return {
            huella,
            datos,
            mensaje: `${datos.texto} ${textoDeUbicaciones(datos.ubicaciones)}${datos.avisos?.length ? ` Avisos: ${datos.avisos.join(" ")}` : ""}`,
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaCambiar, "/api/productos/configuracion-operativa", {}, {
            metodo: "POST",
            cuerpo: { ...cuerpo, aplicar: true, esperado: huella },
            motivo: a.nota,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ...r.datos,
              mensaje: `Configuración cambiada: ${r.datos.texto} Quedó en la Bitácora como ${r.datos.operacion}; para volver atrás, deshacer_cambio_configuracion_operativa con esa operación.`,
            },
          };
        },
      });
    },
  },
  {
    nombre: "deshacer_cambio_configuracion_operativa",
    titulo: "Deshacer un cambio de configuración operativa de un producto",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Deshace un cambio de configuración operativa (cambiar_configuracion_operativa), por su operación de la Bitácora (configuracion:N): cada campo vuelve a su valor de antes. " +
      "Si después alguien volvió a cambiar alguno de esos campos, no se deshace y se dice cuál. Volver tiene que pasar lo mismo que un cambio: las reglas del formulario, y pasar entre kilo y unidad con stock o pendientes se rechaza con el motivo. " +
      "Nunca toca stock, costos ni precios. Si entre la previsualización y la confirmación algo cambió, no aplica nada.",
    argumentos: {
      operacion: z.string().min(1).max(40).describe("La operación del cambio, como la devolvió cambiar_configuracion_operativa (configuracion:N)."),
      localId: localIdOpcional,
      motivo: z.string().min(1).max(300).optional().describe("Por qué se deshace, si el usuario lo dice. Opcional: queda en la Bitácora."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const r = await consultar(rutaDeshacer, "/api/productos/configuracion-operativa/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { huella, sePuede, ok: _ok, ...datos } = r.datos;
          if (!sePuede) return { prohibido: `No hay nada que deshacer de ${datos.operacion}: ${datos.texto}`, datos };
          return { huella, datos, mensaje: `${datos.texto} ${textoDeUbicaciones(datos.ubicaciones)}${datos.avisos?.length ? ` Avisos: ${datos.avisos.join(" ")}` : ""}` };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaDeshacer, "/api/productos/configuracion-operativa/deshacer", {}, {
            metodo: "POST",
            cuerpo: { operacion: a.operacion, aplicar: true, esperado: huella },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return { status: 200, datos: { ...r.datos, mensaje: `Se deshizo ${r.datos.deshace}: quedó en la Bitácora como ${r.datos.operacion}.` } };
        },
      }),
  },
];
