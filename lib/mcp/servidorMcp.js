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
//
// ── LA ESCRITURA ───────────────────────────────────────────────────────────
//
// Las herramientas de escritura (`herramientasEscritura.js`) se registran solo
// si `puedeEscribir`: el interruptor MCP_ESCRITURA prendido Y un token con el
// alcance de escritura. Sin eso no se listan, que es más claro para el chat que
// listarlas y rechazarlas. Encima de eso, cada una pide el MISMO permiso del
// ERP que la pantalla equivalente: se revisa acá, antes de correrla, y la ruta
// lo vuelve a revisar.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { checkPerm } from "@/lib/authorize";
import { HERRAMIENTAS, ANOTACIONES_SOLO_LECTURA } from "@/lib/mcp/herramientas";
import { HERRAMIENTAS_ESCRITURA, ANOTACIONES_ESCRITURA, ANOTACIONES_ESCRITURA_DESTRUCTIVA } from "@/lib/mcp/herramientasEscritura";
import { elegirUbicacion, llamarRuta, pedidoComoElUsuario, sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { acotar, mensajeDeError, respuestaOk, resultadoDeHerramienta, resumirArgumentos } from "@/lib/mcp/resultado";

export const NOMBRE_SERVIDOR = "erp-azul";
export const VERSION_SERVIDOR = "1.1.0";

const INSTRUCCIONES_LECTURA =
  "Herramientas del ERP del usuario: productos, stock, ventas, compras, transferencias, finanzas y bitácora. " +
  "Cada consulta corre con los permisos del usuario conectado. Si una herramienta pide un local, los ids salen de listar_ubicaciones. " +
  "Las fechas van en AAAA-MM-DD y son de Argentina. Los importes están en pesos.";

const INSTRUCCIONES_ESCRITURA =
  " Hay también herramientas que ESCRIBEN en el ERP (crear y editar productos, costos, precios, pedidos a proveedor, el pedido de un local al depósito, prepararlo en el depósito, crear y editar una venta en espera en el POS, contar stock en el Control de stock, registrar gastos y pagos a proveedores en Finanzas, procesar una lista de precios de proveedor, y deshacer lo que no movió nada: descartar una venta en espera, anular un pedido a proveedor, cancelar un pedido al depósito y borrar el comprobante de una recepción preparada; y anular lo que ya movió stock o plata, con su compensación: anular una venta, cancelar una transferencia enviada, deshacer una lista de proveedor, deshacer conteos del Control de stock, anular un gasto o un pago de gasto y anular un pago a proveedor; y deshacer un cambio de costo y precio, suelto o masivo, con la operación que muestra consultar_historial_precios): " +
  "antes de usarlas, confirmá con el usuario qué se va a cambiar. Las masivas, contar stock, registrar gastos, registrar pagos a proveedores, procesar una lista de precios, las cuatro de deshacer, las seis de anular y deshacer un cambio de precio van en dos pasos: primero previsualizan y devuelven un confirmacionId; " +
  "aplicá solo después de mostrarle los cambios al usuario y de que esté de acuerdo.";

/** Las instrucciones del servidor, según pueda escribir o no. */
export const instruccionesDelServidor = (puedeEscribir) => INSTRUCCIONES_LECTURA + (puedeEscribir ? INSTRUCCIONES_ESCRITURA : "");

/** Las herramientas que se listan en esta conexión. */
export function herramientasDeLaConexion({ puedeEscribir = false } = {}) {
  return puedeEscribir ? [...HERRAMIENTAS, ...HERRAMIENTAS_ESCRITURA] : [...HERRAMIENTAS];
}

/** Lo que se declara de una herramienta para que el cliente sepa si pedir confirmación. */
export function anotacionesDe(herramienta) {
  if (!herramienta.permiso) return ANOTACIONES_SOLO_LECTURA;
  return herramienta.destructiva ? ANOTACIONES_ESCRITURA_DESTRUCTIVA : ANOTACIONES_ESCRITURA;
}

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
  const escribe = Boolean(herramienta.permiso);
  let respuesta;
  let contexto = null;
  try {
    if (escribe) {
      const perm = checkPerm(sesionDelUsuario(usuario), herramienta.permiso);
      if (!perm.ok) respuesta = { status: perm.status, datos: { ok: false, error: perm.error } };
    }
    if (!respuesta && herramienta.usaLocal && args?.localId) {
      const eleccion = await elegirUbicacion({ usuario, origen, localId: args.localId });
      if (!eleccion.ok) respuesta = { status: eleccion.status, datos: { ok: false, error: eleccion.error } };
      else contexto = eleccion.contexto;
    }
    if (!respuesta) {
      const consultarCon = (ctxLocal) => (handler, ruta, parametros = {}, opciones = {}) =>
        llamarRuta(
          handler,
          pedidoComoElUsuario({
            usuario,
            origen,
            ruta,
            parametros: ctxLocal ? { ...parametros, localId: ctxLocal.localId } : parametros,
            contexto: ctxLocal,
            metodo: opciones.metodo,
            cuerpo: opciones.cuerpo,
          }),
          opciones.params,
          { motivo: opciones.motivo, operacionDePrecio: opciones.operacionDePrecio }
        );
      respuesta = await herramienta.ejecutar(args ?? {}, consultarCon(contexto), {
        usuario,
        clienteId: clienteId ?? null,
        origen,
        db,
        localId: contexto?.localId ?? null,
        // ¿La ubicación donde corre es el depósito? Con localId, la elegida; sin
        // él, la del usuario, que es la que toman las rutas (`resolveScope`). Un
        // administrador sin localId no tiene ubicación: null, y la ruta rechaza.
        esDeposito: async () => {
          if (contexto) return contexto.esDeposito;
          if (!usuario.localId) return null;
          const propia = await elegirUbicacion({ usuario, origen, localId: usuario.localId });
          return propia.ok ? propia.contexto.esDeposito : null;
        },
        herramienta: herramienta.nombre,
        // Para las que recorren varias ubicaciones: el `consultar` de OTRO
        // local, elegido con la misma regla del ERP que el `localId` de arriba.
        enUbicacion: async (otroLocalId) => {
          const eleccion = await elegirUbicacion({ usuario, origen, localId: otroLocalId });
          return eleccion.ok ? { ok: true, consultar: consultarCon(eleccion.contexto), nombre: eleccion.nombre } : eleccion;
        },
      });
    }
  } catch (e) {
    console.error(`[mcp] ${herramienta.nombre} falló:`, e);
    respuesta = { status: 500, datos: { ok: false, error: "La operación falló dentro del ERP. Probá de nuevo en un momento." } };
  }

  const ok = respuestaOk(respuesta);
  await registrarLlamada(db, {
    usuarioId: usuario.id,
    clienteId: clienteId ?? null,
    herramienta: herramienta.nombre,
    // Una escritura deja los argumentos enteros (acotados) y lo que contestó:
    // es lo que hace falta para saber después qué se pidió y qué pasó.
    argumentos: escribe ? acotar(args ?? {}).datos : resumirArgumentos(args, Object.keys(herramienta.argumentos)),
    resultado: escribe ? acotar(respuesta?.datos ?? null).datos : undefined,
    ok,
    error: ok ? null : mensajeDeError(respuesta).slice(0, 500),
    duracionMs: Date.now() - inicio,
  });
  return resultadoDeHerramienta(respuesta);
}

/** El servidor MCP de este pedido, con las herramientas que esta conexión puede usar. */
export function crearServidorMcp(ctx) {
  const puedeEscribir = ctx.puedeEscribir === true;
  const servidor = new McpServer({ name: NOMBRE_SERVIDOR, version: VERSION_SERVIDOR }, { instructions: instruccionesDelServidor(puedeEscribir) });
  for (const h of herramientasDeLaConexion({ puedeEscribir })) {
    servidor.registerTool(
      h.nombre,
      { title: h.titulo, description: h.descripcion, inputSchema: h.argumentos, annotations: { title: h.titulo, ...anotacionesDe(h) } },
      (args) => ejecutarHerramienta(h, args, ctx)
    );
  }
  return servidor;
}
