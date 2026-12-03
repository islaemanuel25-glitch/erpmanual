// lib/mcp/servidorMcp.js
//
// EL SERVIDOR MCP DE UN PEDIDO.
//
// Sin estado: cada POST a /api/mcp arma un servidor nuevo, atado al usuario del
// token, contesta y se descarta. No hay sesiones en memoria, así que da igual
// cuántos procesos de Next atiendan ni si se reinician.
//
// Acá se resuelve lo que es igual para todas las herramientas: validar el local
// pedido con la regla del ERP, correr la ruta como el usuario, traducir la
// respuesta y dejar el registro de la llamada.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HERRAMIENTAS, ANOTACIONES_SOLO_LECTURA } from "@/lib/mcp/herramientas";
import { elegirUbicacion, llamarRuta, pedidoComoElUsuario } from "@/lib/mcp/rutaDelErp";
import { mensajeDeError, respuestaOk, resultadoDeHerramienta, resumirArgumentos } from "@/lib/mcp/resultado";

export const NOMBRE_SERVIDOR = "erp-azul";
export const VERSION_SERVIDOR = "1.0.0";

const INSTRUCCIONES =
  "Herramientas de solo lectura del ERP del usuario: productos, stock, ventas, compras, transferencias, finanzas y bitácora. " +
  "Cada consulta corre con los permisos del usuario conectado. Si una herramienta pide un local, los ids salen de listar_ubicaciones. " +
  "Las fechas van en AAAA-MM-DD y son de Argentina. Los importes están en pesos.";

/** Deja el registro de una llamada. Si no se puede escribir, no rompe la respuesta. */
async function registrarLlamada(db, fila) {
  try {
    await db.mcpLlamada.create({ data: fila });
  } catch (e) {
    console.error("[mcp] no se pudo registrar la llamada:", e?.message ?? e);
  }
}

/**
 * Corre una herramienta como el usuario.
 * @returns el resultado en formato MCP
 */
export async function ejecutarHerramienta(herramienta, args, { usuario, clienteId, origen, db }) {
  const inicio = Date.now();
  let respuesta;
  try {
    let contexto = null;
    if (herramienta.usaLocal && args?.localId) {
      const eleccion = await elegirUbicacion({ usuario, origen, localId: args.localId });
      if (!eleccion.ok) respuesta = { status: eleccion.status, datos: { ok: false, error: eleccion.error } };
      else contexto = eleccion.contexto;
    }
    if (!respuesta) {
      const consultar = (handler, ruta, parametros = {}, opciones = {}) =>
        llamarRuta(
          handler,
          pedidoComoElUsuario({
            usuario,
            origen,
            ruta,
            parametros: contexto ? { ...parametros, localId: contexto.localId } : parametros,
            contexto,
          }),
          opciones.params
        );
      respuesta = await herramienta.ejecutar(args ?? {}, consultar);
    }
  } catch (e) {
    console.error(`[mcp] ${herramienta.nombre} falló:`, e);
    respuesta = { status: 500, datos: { ok: false, error: "La consulta falló dentro del ERP. Probá de nuevo en un momento." } };
  }

  const ok = respuestaOk(respuesta);
  await registrarLlamada(db, {
    usuarioId: usuario.id,
    clienteId: clienteId ?? null,
    herramienta: herramienta.nombre,
    argumentos: resumirArgumentos(args, Object.keys(herramienta.argumentos)),
    ok,
    error: ok ? null : mensajeDeError(respuesta).slice(0, 500),
    duracionMs: Date.now() - inicio,
  });
  return resultadoDeHerramienta(respuesta);
}

/** El servidor MCP de este pedido, con todas las herramientas de la tanda. */
export function crearServidorMcp(ctx) {
  const servidor = new McpServer({ name: NOMBRE_SERVIDOR, version: VERSION_SERVIDOR }, { instructions: INSTRUCCIONES });
  for (const h of HERRAMIENTAS) {
    servidor.registerTool(
      h.nombre,
      { title: h.titulo, description: h.descripcion, inputSchema: h.argumentos, annotations: { title: h.titulo, ...ANOTACIONES_SOLO_LECTURA } },
      (args) => ejecutarHerramienta(h, args, ctx)
    );
  }
  return servidor;
}
