// lib/mcp/herramientasUnificacion.js
//
// UNIFICAR PRODUCTOS DUPLICADOS DESDE EL CHAT, Y DESHACERLO (2026-12-08).
//
// Dos herramientas de dos pasos, publicadas cada una como previsualizar_<x> y
// <x> (`dosPasos.js`):
//
//   · unificar_productos    → POST /api/productos/unificar
//   · deshacer_unificacion  → POST /api/productos/unificar/deshacer
//
// Las reglas —qué pasa con el stock de cada ubicación, los códigos, el macheo y
// los precios— están en `lib/productos/unificacion/unificacion.js`; los dos
// pasos son los de las herramientas de deshacer (`enDosPasos`): la confirmación
// queda atada a la huella del estado que se mostró, y la ruta vuelve a
// compararla adentro de su transacción, con los productos bloqueados.

import { z } from "zod";

import { POST as rutaUnificar } from "@/app/api/productos/unificar/route";
import { POST as rutaDeshacer } from "@/app/api/productos/unificar/deshacer/route";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import { CAMPOS_A_CONSERVAR, MAX_DUPLICADOS } from "@/lib/productos/unificacion/unificacion";

const id = z.number().int().positive();

/** Los renglones de cada ubicación, para el mensaje. */
function resumenDeUbicaciones(ubicaciones = []) {
  const monto = (m) => (m ? `${m.unidad}/u, ${m.bulto}/bulto` : "—");
  return ubicaciones.map((u) => {
    const dups = u.stock.duplicados.map((d) => `#${d.productoId} ${d.unidades} u`).join(" + ");
    return `${u.local}: stock ${u.stock.principal.unidades} u${dups ? ` + ${dups}` : ""} → ${u.stock.despues.unidades} u (${u.stock.despues.bultos} bultos + ${u.stock.despues.sueltas}); costo ${monto(u.costo.antes)} → ${monto(u.costo.despues)}${u.costo.hereda ? " (hereda)" : ""}; precio ${monto(u.precio.antes)} → ${monto(u.precio.despues)}${u.precio.hereda ? " (hereda)" : ""}${u.seCreaEnElPrincipal ? "; el principal se crea en esta ubicación" : ""}.`;
  });
}

const DOS_PASOS = "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. ";

export const HERRAMIENTAS_UNIFICACION = [
  {
    nombre: "unificar_productos",
    titulo: "Unificar productos duplicados en uno principal",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Unifica uno o varios productos duplicados en un producto principal, todo junto o nada. Lo hace quien administra las fichas (el depósito, o el local que las creó). " +
      "STOCK: el ERP guarda el stock en unidades; en cada ubicación el principal queda con la suma de sus unidades y las de los duplicados (positivas y negativas: +40 y −40 dan 0), y los duplicados en 0. Queda en el libro de stock como unificación (sale del duplicado y entra al principal en la misma ubicación), nunca como compra, venta ni diferencia de conteo. Si el factor del pack difiere se suman unidades, no bultos, y la previsualización lo marca. Kilo contra unidad (o fiambre por pieza, o sueltos distintos) no se unifica. " +
      "PENDIENTES: si un duplicado tiene pedidos a proveedor abiertos, pedidos al depósito abiertos, transferencias sin recibir, recepciones preparadas, ventas en espera o es componente de un combo, no se unifica y la previsualización lista cada uno. Tampoco con un Control de stock abierto donde se mueve stock. " +
      "CÓDIGOS DE BARRAS: la ficha guarda dos (principal y secundario) y cada ubicación un código propio; el ERP no tiene códigos alternativos. Se conservan todos los de los productos si entran, sin repetir; si no entran, la previsualización los lista y hay que elegir con codigosDeBarras (o codigosPropios por ubicación). Los duplicados se quedan sin códigos para que el escáner no los encuentre. " +
      "MACHEO: los vínculos con códigos y descripciones del proveedor y las variedades de los surtidos pasan al principal, sin duplicar. " +
      "PRECIOS: por defecto quedan los del principal (con su herencia de la ficha); con conservar se toma un campo de un duplicado (el costo y el precio se convierten por unidad al factor del principal). La previsualización muestra por ubicación stock, costo y precio antes y después. " +
      "HISTORIA: ventas, compras, transferencias, recepciones y movimientos no se tocan; siguen en el producto con que se hicieron, y consultar_historial_producto del principal muestra también lo de los productos que absorbió. Los duplicados se desactivan, no se borran, y quedan marcados en la Bitácora como unificados en el principal, con fecha, usuario y motivo. " +
      "Si entre la previsualización y la confirmación cambió algo de esos productos, no aplica nada. La respuesta trae la operación (unificacion:N) para deshacerla con deshacer_unificacion.",
    argumentos: {
      principalId: id.describe("Id del producto que queda (el baseId de las demás herramientas)."),
      duplicadoIds: z.array(id).min(1).max(MAX_DUPLICADOS).describe("Ids de los productos duplicados que se absorben en el principal."),
      conservar: z
        .object(Object.fromEntries(CAMPOS_A_CONSERVAR.map((c) => [c, id.optional()])))
        .optional()
        .describe(
          "De qué producto se toma cada cosa, por id (el principal o uno de los duplicados); lo que no se dice queda del principal. costo, precio y margen (margen o regla de precio) se aplican en la ficha y en cada ubicación; categoria; proveedores (los tres proveedores de la ficha); limites (mínimos y máximos de cada ubicación); nombre."
        ),
      codigosDeBarras: z
        .array(z.string().min(1).max(64))
        .min(1)
        .max(2)
        .optional()
        .describe("Solo si la previsualización dice que no entran: los dos códigos que quedan en la ficha, el primero como principal. Los demás se pierden."),
      codigosPropios: z
        .record(z.string(), z.string().min(1).max(64))
        .optional()
        .describe("Solo si la previsualización lo pide: por id de ubicación, el código propio que queda ahí."),
      motivo: z.string().min(1).max(300).describe("Por qué se unifican, en palabras del usuario. OBLIGATORIO: queda en la Bitácora como la marca de los duplicados."),
      localId: localIdOpcional,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      const cuerpo = {
        principalId: a.principalId,
        duplicadoIds: a.duplicadoIds,
        conservar: a.conservar ?? {},
        codigosDeBarras: a.codigosDeBarras ?? null,
        codigosPropios: a.codigosPropios ?? null,
        motivo: a.motivo,
      };
      return enDosPasos(a, ctx, {
        verbo: "unificó",
        leer: async () => {
          const r = await consultar(rutaUnificar, "/api/productos/unificar", {}, { metodo: "POST", cuerpo });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { sePuede, huella, bloqueos, pendientes, avisos, principal, duplicados, ubicaciones, codigos, macheo, conservar } = r.datos;
          const datos = { principal, duplicados, conservar, ubicaciones, codigos, macheo, bloqueos, pendientes, avisos };
          if (!sePuede) {
            const motivos = [...bloqueos, ...pendientes.map((p) => p.texto)];
            return { prohibido: `No se puede unificar así: ${motivos.join(" ")}${pendientes.length ? " Resolvé esos pendientes y previsualizá de nuevo." : ""}`, datos };
          }
          const codigosTexto = `Códigos de barras del principal: ${[codigos.principal, codigos.secundario].filter(Boolean).join(" y ") || "ninguno"}${codigos.noEntran.length ? `; se pierden ${codigos.noEntran.join(", ")}` : ""}.`;
          return {
            huella,
            datos,
            mensaje: [
              `Se unifican en «${principal.nombre}» (#${principal.productoId}): ${duplicados.map((d) => `«${d.nombre}» (#${d.productoId})`).join(", ")}.`,
              ...resumenDeUbicaciones(ubicaciones),
              codigosTexto,
              `Macheo: ${macheo.vinculos} vínculo(s) y ${macheo.surtidos} surtido(s) pasan al principal.`,
              ...(avisos.length ? [`Avisos: ${avisos.join(" ")}`] : []),
            ].join(" "),
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaUnificar, "/api/productos/unificar", {}, { metodo: "POST", cuerpo: { ...cuerpo, aplicar: true, esperado: huella }, motivo: a.motivo });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return { status: 200, datos: { ...r.datos, mensaje: `Productos unificados. Quedó en la Bitácora como ${r.datos.operacion}; para volver atrás, deshacer_unificacion con esa operación.` } };
        },
      });
    },
  },
  {
    nombre: "deshacer_unificacion",
    titulo: "Deshacer una unificación de productos",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      DOS_PASOS +
      "Deshace una unificación entera (unificar_productos), por su operación de la Bitácora (unificacion:N): los duplicados vuelven a estar activos, con sus códigos de barras y sus vínculos del macheo, y cada ubicación le devuelve a cada duplicado exactamente las unidades que se le pasaron al principal (movimiento de deshacer unificación). " +
      "Si después de unificar el principal vendió o movió stock, se devuelve igual lo transferido y la previsualización muestra cómo queda cada stock (puede quedar negativo). Lo que alguien cambió después —códigos, vínculos, precios, mínimos— no se toca y se informa. Si entre la previsualización y la confirmación algo cambió, no aplica nada.",
    argumentos: {
      operacion: z.string().min(1).max(40).describe("La operación de la unificación, como la devolvió unificar_productos (unificacion:N)."),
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
          const r = await consultar(rutaDeshacer, "/api/productos/unificar/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { huella, ok: _ok, sePuede: _s, ...datos } = r.datos;
          const stock = [
            ...datos.stockDelPrincipal.map((s) => `principal en ${s.local}: ${s.antes} → ${s.despues} u`),
            ...datos.stockDeLosDuplicados.map((s) => `«${s.nombre}» (#${s.productoId}) en ${s.local}: ${s.antes} → ${s.despues} u`),
          ];
          return {
            huella,
            datos,
            mensaje: [`Se deshace ${datos.operacion}.`, ...(stock.length ? [`Stock: ${stock.join("; ")}.`] : []), ...datos.noSeTocan, ...datos.avisos].join(" "),
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaDeshacer, "/api/productos/unificar/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion, aplicar: true, esperado: huella }, motivo: a.motivo });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return { status: 200, datos: { ...r.datos, mensaje: `Se deshizo ${r.datos.deshace}: quedó en la Bitácora como ${r.datos.operacion}.` } };
        },
      }),
  },
];
