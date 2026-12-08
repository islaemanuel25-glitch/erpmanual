// lib/mcp/herramientasPresentacion.js
//
// CAMBIAR LA PRESENTACIÓN DE PRODUCTOS EXISTENTES DESDE EL CHAT (2026-12-08).
//
// Dos herramientas de dos pasos, publicadas cada una como previsualizar_<x> y
// <x> (`dosPasos.js`):
//
//   · cambiar_presentacion          → POST /api/productos/presentacion
//   · deshacer_cambio_presentacion  → POST /api/productos/presentacion/deshacer
//
// Las reglas —qué pasa con el stock, el costo y el precio en cada ubicación—
// están en `lib/productos/presentacion/cambioDePresentacion.js`; los dos pasos
// son los de las herramientas de deshacer (`enDosPasos`): la confirmación queda
// atada a la huella del estado que se mostró, y la ruta vuelve a compararla
// adentro de su transacción antes de escribir.

import { z } from "zod";

import { POST as rutaCambiar } from "@/app/api/productos/presentacion/route";
import { POST as rutaDeshacer } from "@/app/api/productos/presentacion/deshacer/route";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import {
  CONSERVAR_COSTO,
  CONSERVAR_STOCK,
  FACTOR_MAXIMO,
  FACTOR_MINIMO,
  MOTIVO_PRESENTACION,
  RESULTADO,
  UNIDADES_CON_FACTOR,
} from "@/lib/productos/presentacion/cambioDePresentacion";

const nota = z.string().min(1).max(300).optional().describe("Por qué se cambia, en palabras del usuario. Opcional: queda en la Bitácora junto al motivo.");

const producto = z.object({
  productoId: z.number().int().positive().describe("Id del producto (el baseId de las demás herramientas)."),
  factorPack: z.number().int().min(FACTOR_MINIMO).max(FACTOR_MAXIMO).describe("El factor nuevo: cuántas unidades trae el bulto."),
  unidadMedida: z
    .enum(UNIDADES_CON_FACTOR)
    .optional()
    .describe("La unidad de medida nueva, solo si cambia (pack, cajon o unidad). El kilo no tiene factor: para eso, editar_producto."),
  motivo: z
    .enum(Object.values(MOTIVO_PRESENTACION))
    .describe(
      "cambio_proveedor: el proveedor cambió la presentación (ej. de 38 a 40); el stock que hay es real y sus unidades no cambian en ninguna ubicación. " +
        "correccion: el factor estaba mal cargado; hay que decir con conservarStock qué era verdad del stock."
    ),
  conservarCosto: z
    .enum(Object.values(CONSERVAR_COSTO))
    .optional()
    .describe("unidad (por defecto): el costo por unidad queda igual y el del bulto pasa a ser unidad × factor nuevo. bulto: el costo por bulto queda igual."),
  conservarStock: z
    .enum(Object.values(CONSERVAR_STOCK))
    .optional()
    .describe(
      "Solo en correccion, y obligatorio ahí: unidades (las unidades de stock no cambian) o bultos (cada ubicación conserva sus bultos enteros y sus sueltas; las unidades se ajustan). La previsualización muestra las dos opciones por ubicación."
    ),
});

/** Los renglones que dicen qué pasa en cada ubicación, para el mensaje. */
function resumenDelPaso(p) {
  const monto = (m) => (m?.unidad == null ? "—" : `${m.unidad}/u, ${m.bulto}/bulto`);
  const stock = (s) => (s ? `${s.unidades} u (${s.bultos} bultos + ${s.sueltas})` : "sin fila");
  const ubic = (p.ubicaciones ?? []).map((u) => {
    const st = u.stock
      ? u.stock.despues
        ? `stock ${stock(u.stock.antes)} → ${stock(u.stock.despues)}`
        : `stock ${stock(u.stock.antes)} → conservando unidades ${stock(u.stock.opciones?.unidades)} o bultos ${stock(u.stock.opciones?.bultos)}`
      : "sin stock";
    return `${u.local}: ${st}; costo ${monto(u.costo.antes)} → ${monto(u.costo.despues)}; precio ${monto(u.precio.antes)} → ${monto(u.precio.despues)}${u.precio.hereda ? " (hereda)" : ""}.`;
  });
  return [p.texto, ...ubic].join(" ");
}

const DOS_PASOS = "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. ";

export const HERRAMIENTAS_PRESENTACION = [
  {
    nombre: "cambiar_presentacion",
    titulo: "Cambiar la presentación (factor del pack y unidad) de productos existentes",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Cambia el factor del pack (y la unidad de medida, si corresponde) de uno o varios productos existentes, todos juntos o ninguno. Lo hace quien administra la ficha (el depósito, o el local que creó el producto). " +
      "El stock del ERP está en UNIDADES en todas las ubicaciones, y el costo y el precio de un pack o cajón están POR BULTO. Por eso: con motivo cambio_proveedor las unidades de stock no cambian; con motivo correccion hay que elegir conservarStock (unidades o bultos), y sin eso no da confirmacionId. " +
      "El costo conserva por defecto el valor por unidad (conservarCosto: bulto, lo contrario). En los locales el precio por unidad no cambia y el del bulto se recalcula; en el depósito el precio sigue la regla del producto (margen o precio fijo). Lo heredado sigue heredado si su precio por unidad no cambia. " +
      "La previsualización muestra, por producto y por cada ubicación, stock, costo y precio antes y después (por unidad y por bulto), y avisos de transferencias sin recibir, pedidos abiertos, recepciones preparadas y ventas en espera con el producto. " +
      "Nunca toca ventas, compras, transferencias, pedidos ni movimientos. Si entre la previsualización y la confirmación cambió algo de esos productos, no aplica nada. La respuesta trae la operación de la Bitácora (presentacion:N) para deshacerlo con deshacer_cambio_presentacion.",
    argumentos: {
      productos: z.array(producto).min(1).max(100).describe("Los productos a cambiar, uno por producto. Todos se aplican juntos o ninguno."),
      localId: localIdOpcional,
      nota,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      const cuerpo = { productos: a.productos };
      return enDosPasos(a, ctx, {
        verbo: "cambió",
        leer: async () => {
          const r = await consultar(rutaCambiar, "/api/productos/presentacion", {}, { metodo: "POST", cuerpo });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { pasos, bloqueadas, sePuede, huella } = r.datos;
          const datos = { pasos };
          if (bloqueadas) {
            // Una corrección sin elegir trae las dos opciones por ubicación: van
            // en el texto, que es lo único que el chat ve de un error.
            const marcadas = pasos
              .filter((p) => p.resultado === RESULTADO.BLOQUEADA)
              .map((p) => `Producto ${p.nombre ?? `#${p.productoId}`}: ${p.texto}${p.ubicaciones ? ` ${resumenDelPaso({ ...p, texto: "Cómo queda:" })}` : ""}`);
            return { prohibido: `No se puede aplicar así: ${marcadas.join(" ")} Corregí esos productos y previsualizá de nuevo.`, datos };
          }
          if (!sePuede) return { prohibido: `No hay nada que cambiar: ${pasos.map((p) => p.texto).join(" ")}`, datos };
          const avisos = pasos.flatMap((p) => p.avisos ?? []);
          return {
            huella,
            datos,
            mensaje: `${pasos
              .filter((p) => p.resultado === RESULTADO.CAMBIA)
              .map(resumenDelPaso)
              .join(" ")}${avisos.length ? ` Avisos: ${avisos.join(" ")}` : ""}`,
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaCambiar, "/api/productos/presentacion", {}, {
            metodo: "POST",
            cuerpo: { ...cuerpo, aplicar: true, esperado: huella },
            motivo: a.nota,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ...r.datos,
              mensaje: `Presentación cambiada. Quedó en la Bitácora como ${r.datos.operacion}; para volver atrás, deshacer_cambio_presentacion con esa operación.`,
            },
          };
        },
      });
    },
  },
  {
    nombre: "deshacer_cambio_presentacion",
    titulo: "Deshacer un cambio de presentación de productos",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Deshace un cambio de presentación entero (cambiar_presentacion), por su operación de la Bitácora (presentacion:N): vuelven el factor, la unidad, los costos y los precios a como estaban, y el stock que el cambio ajustó vuelve restando exactamente ese ajuste. " +
      "Si después alguien cambió la ficha de un producto, ese producto no se toca; si cambió el costo o el precio de una ubicación, esa ubicación no se toca; los movimientos de stock posteriores se conservan. La previsualización dice todo eso. Si entre la previsualización y la confirmación algo cambió, no aplica nada.",
    argumentos: {
      operacion: z.string().min(1).max(40).describe("La operación del cambio, como la devolvió cambiar_presentacion (presentacion:N)."),
      localId: localIdOpcional,
      // Se llama `motivo` como en las demás de deshacer: la reversión de una
      // prueba lo manda con ese nombre (`conMotivo` de `reversionDePrueba.js`).
      motivo: z.string().min(1).max(300).optional().describe("Por qué se deshace, si el usuario lo dice. Opcional: queda en la Bitácora."),
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const r = await consultar(rutaDeshacer, "/api/productos/presentacion/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { vuelven, noSeTocan, yaEstaban, movimientosDespues, productos, sePuede, huella, operacion: op } = r.datos;
          const datos = { operacion: op, vuelven, noSeTocan, yaEstaban, movimientosDespues, productos };
          if (!sePuede) return { prohibido: `No hay nada que deshacer de ${op}: ${[...noSeTocan, ...yaEstaban].join(" ")}`, datos };
          return {
            huella,
            datos,
            mensaje: [...vuelven, ...noSeTocan, ...movimientosDespues].join(" "),
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaDeshacer, "/api/productos/presentacion/deshacer", {}, {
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
