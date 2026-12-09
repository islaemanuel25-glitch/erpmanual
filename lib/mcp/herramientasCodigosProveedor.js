// lib/mcp/herramientasCodigosProveedor.js
//
// CORREGIR LOS CÓDIGOS DEL PROVEEDOR DESDE EL CHAT (2026-12-07).
//
// Dos herramientas de dos pasos, publicadas cada una como previsualizar_<x> y
// <x> (`dosPasos.js`):
//
//   · corregir_codigo_proveedor   → POST /api/proveedores/codigos-vinculos/corregir
//   · deshacer_correccion_codigo  → POST /api/proveedores/codigos-vinculos/deshacer
//
// Solo tocan las asociaciones del motor de macheo (código o texto del
// proveedor → producto, y las variedades de un surtido). Las reglas están en
// `lib/proveedores/identidad/correccionDeCodigos.js`; los dos pasos son los
// de las herramientas de deshacer (`enDosPasos`): la confirmación queda atada
// a la huella del estado que se mostró, y la ruta vuelve a compararla adentro
// de su transacción antes de escribir.

import { z } from "zod";

import { POST as rutaCorregir } from "@/app/api/proveedores/codigos-vinculos/corregir/route";
import { POST as rutaDeshacer } from "@/app/api/proveedores/codigos-vinculos/deshacer/route";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import { SI_ES_DE_OTRO, TIPO_OPERACION } from "@/lib/proveedores/identidad/correccionDeCodigos";
import { MAX_OPERACIONES_CORRECCION } from "@/lib/proveedores/identidad/correccionDeCodigosServer";

const motivo = z.string().min(1).max(300).optional().describe("Por qué se corrige, si el usuario lo dice. Opcional: queda en la Bitácora.");

const operacion = z.object({
  tipo: z
    .enum(Object.values(TIPO_OPERACION))
    .describe(
      "agregar: suma el código al producto. quitar: lo da de baja (no se borra). reemplazar: da de baja codigoAnterior y suma codigo. " +
        "agregarVariedad / quitarVariedad: suma o saca el producto de las variedades del surtido con ese código."
    ),
  productoId: z.number().int().positive().describe("Id del producto (el baseId de las demás herramientas)."),
  codigo: z.string().min(1).max(60).describe("El código del proveedor (en reemplazar, el nuevo). Para quitar sirve también la forma que imprime el papel, sin el prefijo."),
  codigoAnterior: z.string().min(1).max(60).optional().describe("Solo en reemplazar: el código que se saca."),
  siYaEsDeOtro: z
    .enum(Object.values(SI_ES_DE_OTRO))
    .optional()
    .describe(
      "Si el código ya está vinculado a OTRO producto del mismo proveedor: mover (pasa a este y el otro lo pierde) o dejarEnLosDos (queda en el otro y este se reconoce por código + texto; pide descripcionProveedor). Sin esto, la previsualización lo marca y no da confirmacionId."
    ),
  descripcionProveedor: z.string().min(1).max(200).optional().describe("El texto con que el proveedor nombra al producto en sus papeles. Obligatorio con dejarEnLosDos."),
});

const proveedorArgs = {
  proveedorId: z.number().int().positive().optional().describe("Id del proveedor. Si no lo sabés, pasá proveedor con su nombre."),
  proveedor: z.string().min(1).max(120).optional().describe("Nombre del proveedor, o parte. Si coincide con varios, vuelve con los candidatos."),
};

/** Lo que contesta una ruta cuando el nombre del proveedor es ambiguo, con los candidatos en el texto. */
function conCandidatos(r) {
  if (!r.datos?.candidatos?.length) return r;
  const lista = r.datos.candidatos.map((p) => `${p.nombre} (proveedorId ${p.id})`).join("; ");
  return { status: r.status, datos: { ...r.datos, error: `${r.datos.error} Candidatos: ${lista}.` } };
}

const REVERSIBLE =
  "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. Se puede volver atrás con deshacer_correccion_codigo y la operación que devuelve. ";

export const HERRAMIENTAS_CODIGOS_PROVEEDOR = [
  {
    nombre: "corregir_codigo_proveedor",
    titulo: "Corregir los códigos de un proveedor vinculados a productos",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      REVERSIBLE +
      "Corrige las asociaciones del motor de macheo entre los códigos de un proveedor y los productos del ERP: agregar un código a un producto, quitar uno mal asociado (se da de baja, no se borra) o reemplazarlo por otro; una o varias operaciones por llamada, todas juntas o ninguna. " +
      "Solo toca esas asociaciones: NUNCA el sku, los códigos de barras, costos, precios, stock ni la ficha del producto. El código se guarda como lo guardaría el motor al aprenderlo de una factura. " +
      "La previsualización dice, operación por operación, qué pasa y qué choca: si el código ya es de OTRO producto del proveedor y la operación no dice qué hacer (siYaEsDeOtro: mover o dejarEnLosDos), si es un surtido (no se ata a una variedad: solo agregarVariedad o quitarVariedad), si ya estaba (no hace nada) o si su forma sin prefijo también machea con otro producto. " +
      "Con alguna operación marcada, no da confirmacionId. Si entre la previsualización y la confirmación cambió algún código del proveedor, no aplica nada. La respuesta trae la operación de la Bitácora (codigos:N) para deshacerla.",
    argumentos: {
      ...proveedorArgs,
      operaciones: z.array(operacion).min(1).max(MAX_OPERACIONES_CORRECCION).describe("Las correcciones, en orden. Todas se aplican juntas o ninguna."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    // La respuesta trae un paso por operación y hasta dos cambios por paso (un
    // reemplazar da de baja uno y agrega otro). Con el recorte por defecto, 50,
    // una corrección de 100 devolvía la mitad de los pasos: la otra mitad se
    // aplicaba sin que nadie la viera.
    maxElementos: 2 * MAX_OPERACIONES_CORRECCION,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      const cuerpo = { proveedorId: a.proveedorId, proveedor: a.proveedorId ? undefined : a.proveedor, operaciones: a.operaciones };
      return enDosPasos(a, ctx, {
        verbo: "corrigió",
        leer: async () => {
          const r = await consultar(rutaCorregir, "/api/proveedores/codigos-vinculos/corregir", {}, { metodo: "POST", cuerpo });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: conCandidatos(r) };
          const { pasos, cambios, proveedor, bloqueadas, sePuede, huella } = r.datos;
          const datos = { proveedor, pasos, cambios };
          if (bloqueadas) {
            const marcadas = pasos.filter((p) => p.resultado === "BLOQUEADA").map((p) => `Operación ${p.n}: ${p.texto}`);
            return { prohibido: `No se puede aplicar así: ${marcadas.join(" ")} Corregí esas operaciones y previsualizá de nuevo.`, datos };
          }
          if (!sePuede) return { prohibido: `No hay nada que cambiar: ${pasos.map((p) => p.texto).join(" ")}`, datos };
          const avisos = pasos.flatMap((p) => p.avisos ?? []);
          return {
            huella,
            datos,
            mensaje: `Se aplicarían ${pasos.filter((p) => p.resultado === "CAMBIA").length} operación(es) sobre los códigos de ${proveedor.nombre}.${avisos.length ? ` Avisos: ${avisos.join(" ")}` : ""}`,
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaCorregir, "/api/proveedores/codigos-vinculos/corregir", {}, {
            metodo: "POST",
            cuerpo: { ...cuerpo, aplicar: true, esperado: huella },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ...r.datos,
              mensaje: `Códigos de ${r.datos.proveedor?.nombre} corregidos. Quedó en la Bitácora como ${r.datos.operacion}; para volver atrás, deshacer_correccion_codigo con esa operación.`,
            },
          };
        },
      });
    },
  },
  {
    nombre: "deshacer_correccion_codigo",
    titulo: "Deshacer una corrección de códigos de un proveedor",
    permiso: "productos.editar",
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Deshace una corrección de códigos del proveedor entera (corregir_codigo_proveedor), por su operación de la Bitácora (codigos:N): cada vínculo vuelve a como estaba, y el que la corrección había creado se borra. " +
      "Si después alguien tocó un vínculo —otra corrección, o el motor aprendió algo en una factura o una lista—, ese vínculo no se toca y se informa. Si entre la previsualización y la confirmación algo cambió, no aplica nada.",
    argumentos: {
      operacion: z.string().min(1).max(40).describe("La operación de la corrección, como la devolvió corregir_codigo_proveedor (codigos:N)."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const r = await consultar(rutaDeshacer, "/api/proveedores/codigos-vinculos/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { vuelven, noSeTocan, yaEstaban, sePuede, huella, operacion: op } = r.datos;
          const datos = { operacion: op, vuelven, noSeTocan, yaEstaban };
          if (!sePuede) return { prohibido: `No hay nada que deshacer de ${op}: ${[...noSeTocan, ...yaEstaban].join(" ")}`, datos };
          return {
            huella,
            datos,
            mensaje: `Volverían ${vuelven.length} vínculo(s) a como estaban${noSeTocan.length ? `; ${noSeTocan.length} cambiaron después y no se tocan` : ""}.`,
          };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaDeshacer, "/api/proveedores/codigos-vinculos/deshacer", {}, {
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
