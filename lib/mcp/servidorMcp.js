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
import { HERRAMIENTAS_PRUEBA } from "@/lib/mcp/herramientasPrueba";
import { ARGUMENTO_SESION_PRUEBA, abrirRegistro, cerrarRegistro, pruebaDeLaLlamada } from "@/lib/mcp/pruebaErp";
import { confirmacionDeOtra, esEjecucionDeDosPasos, faltaConfirmacion, separarDosPasos } from "@/lib/mcp/dosPasos";
import { herramientaDeLaConfirmacion } from "@/lib/mcp/confirmaciones";
import { herramientasSimultaneasMcp, raizPublicaDelErp } from "@/lib/mcp/config";
import { crearTurno } from "@/lib/mcp/turnoDeHerramientas";
import { ORIGEN_ERROR, conContextoDeDiagnostico, registrarError } from "@/lib/diagnostico/registroDeErrores";
import { ESTADO_LLAMADA, borrarLlamadasViejasSiToca, estadoDeLaLlamada } from "@/lib/diagnostico/llamadasMcp";
import { taparValor } from "@/lib/diagnostico/sensible";
import { empresaDeLaLlamada } from "@/lib/diagnostico/empresa";

/** Quién llama y qué local eligió: lo que decide la empresa de sus registros. */
const quienLlama = (usuario, args) => ({
  localId: usuario?.localId ?? null,
  esAdmin: sesionDelUsuario(usuario).esAdmin,
  localIdPedido: Number.isInteger(args?.localId) && args.localId > 0 ? args.localId : null,
});

export const NOMBRE_SERVIDOR = "erp-azul";
export const VERSION_SERVIDOR = "1.1.0";

const INSTRUCCIONES_LECTURA =
  "Herramientas del ERP del usuario: productos, stock, ventas, compras, transferencias, finanzas y bitácora. " +
  "Cada consulta corre con los permisos del usuario conectado. Si una herramienta pide un local, los ids salen de listar_ubicaciones. " +
  "Las fechas van en AAAA-MM-DD y son de Argentina. Los importes están en pesos. " +
  "Para diagnosticar el sistema hay tres herramientas de solo lectura y solo para administrador: consultar_errores_sistema " +
  "(los errores del servidor agrupados por huella), consultar_llamadas_mcp (las llamadas del chat con su duración y resultado) " +
  "y ejecutar_chequeos_salud (una lista fija de chequeos de los datos; cada uno dice cuántos casos hay y con qué herramienta se arregla).";

const INSTRUCCIONES_ESCRITURA =
  " Hay también herramientas que ESCRIBEN en el ERP (crear y editar productos, costos, precios, pedidos a proveedor, el pedido de un local al depósito, prepararlo en el depósito, crear y editar una venta en espera en el POS, contar stock en el Control de stock, registrar gastos y pagos a proveedores en Finanzas, procesar una lista de precios de proveedor, y deshacer lo que no movió nada: descartar una venta en espera, anular un pedido a proveedor, cancelar un pedido al depósito y borrar el comprobante de una recepción preparada; y anular lo que ya movió stock o plata, con su compensación: anular una venta, cancelar una transferencia enviada, deshacer una lista de proveedor, deshacer conteos del Control de stock, anular un gasto o un pago de gasto, anular un pago a proveedor y anular una recepción de mercadería ya confirmada; y deshacer un cambio de costo y precio, suelto o masivo, con la operación que muestra consultar_historial_precios): " +
  "antes de usarlas, confirmá con el usuario qué se va a cambiar. Las masivas, contar stock, registrar gastos, registrar pagos a proveedores, procesar una lista de precios, las cuatro de deshacer, las siete de anular, deshacer un cambio de precio y revertir una prueba van en dos herramientas: primero previsualizar_<nombre>, que es de solo lectura, no escribe nada y devuelve un confirmacionId; " +
  "después <nombre> con los mismos argumentos y ese confirmacionId, que es obligatorio y solo sirve para esa herramienta, una vez y por 10 minutos. Aplicá solo después de mostrarle los cambios al usuario y de que esté de acuerdo. " +
  "Para probar el ERP sin dejar cambios sueltos hay sesiones de prueba (solo administrador): iniciar_prueba_erp → operar pasando sesionPrueba a cada herramienta que escribe → consultar_prueba_erp → (revertir, cuando exista) → cerrar_prueba_erp. " +
  "Lo hecho en una prueba es real: no la uses para pagos reales, comprobantes fiscales ni operaciones con efectos fuera del ERP.";

/** Las instrucciones del servidor, según pueda escribir o no. */
export const instruccionesDelServidor = (puedeEscribir) => INSTRUCCIONES_LECTURA + (puedeEscribir ? INSTRUCCIONES_ESCRITURA : "");

/**
 * Las herramientas que se listan en esta conexión. Las de dos pasos salen
 * separadas en `previsualizar_<nombre>` (solo lectura) y `<nombre>` (aplica):
 * `lib/mcp/dosPasos.js`.
 */
export function herramientasDeLaConexion({ puedeEscribir = false } = {}) {
  return separarDosPasos(puedeEscribir ? [...HERRAMIENTAS, ...HERRAMIENTAS_ESCRITURA, ...HERRAMIENTAS_PRUEBA] : [...HERRAMIENTAS]);
}

/**
 * ¿Esta herramienta escribe en el negocio y por eso puede caer en una sesión
 * de prueba? Las que escriben (`permiso`) salvo las que gestionan la prueba.
 */
export const anotaEnPrueba = (herramienta) => Boolean(herramienta.permiso) && !herramienta.gestionaPrueba;

/**
 * Los argumentos que se declaran al cliente: los de la herramienta, más
 * `sesionPrueba` en TODAS las que escriben (`lib/mcp/pruebaErp.js`). Se agrega
 * acá, en un solo lugar, para que ninguna herramienta nueva pueda olvidarlo.
 */
export function argumentosDe(herramienta) {
  return anotaEnPrueba(herramienta) ? { ...herramienta.argumentos, sesionPrueba: ARGUMENTO_SESION_PRUEBA } : herramienta.argumentos;
}

/** Lo que se declara de una herramienta para que el cliente sepa si pedir confirmación. */
export function anotacionesDe(herramienta) {
  // La previsualización de una escritura pide el permiso de la escritura,
  // pero no escribe: se anuncia de solo lectura, y el cliente no frena antes.
  if (!herramienta.permiso || herramienta.previsualizaPara) return ANOTACIONES_SOLO_LECTURA;
  return herramienta.destructiva ? ANOTACIONES_ESCRITURA_DESTRUCTIVA : ANOTACIONES_ESCRITURA;
}

/** Deja el registro de una llamada y devuelve su id. Si no se puede escribir, no rompe la respuesta. */
async function registrarLlamada(db, fila, usuario, args) {
  try {
    // La empresa del usuario, para que consultar_llamadas_mcp no muestre las de
    // otra. Con la misma regla que el diagnóstico (`resolverEmpresa`): la de su
    // ubicación, la del `localId` que pasó si es una de las suyas, o la única a
    // la que llega. Un administrador sin ubicación en un ERP de UNA empresa
    // antes quedaba sin empresa, y sus propias llamadas no se veían nunca.
    // Si el local pedido no sirve para elegir, la del usuario como antes. La
    // misma regla que el error de esta llamada (`empresaDeLaLlamada`).
    const grupoId = await empresaDeLaLlamada(db, quienLlama(usuario, args));
    const l = await db.mcpLlamada.create({ data: { ...fila, grupoId }, select: { id: true } });
    // Lo de más de 30 días se va solo (`lib/diagnostico/llamadasMcp.js`).
    borrarLlamadasViejasSiToca(db);
    return l?.id ?? null;
  } catch (e) {
    console.error("[mcp] no se pudo registrar la llamada:", e?.message ?? e);
    return null;
  }
}

/**
 * El turno de TODO el proceso: como mucho `herramientasSimultaneasMcp()`
 * herramientas del chat a la vez, las demás esperan (`lib/mcp/config.js` dice
 * por qué). Va acá, en la entrada del chat, y no en `correrHerramienta`: las
 * que corre otra herramienta por dentro (`correrInterna`) ya están adentro de
 * un turno, y pedir otro podría dejarlas esperándose a sí mismas.
 */
const turno = crearTurno(herramientasSimultaneasMcp());

/**
 * Corre una herramienta como el usuario, cuando le toca el turno.
 * @returns el resultado en formato MCP
 */
export async function ejecutarHerramienta(herramienta, args, ctx) {
  return turno.correr(async () => resultadoDeHerramienta(await correrHerramienta(herramienta, args, ctx), opcionesDeResultado(herramienta)));
}

/**
 * Cómo se dice la respuesta de ESTA herramienta: su tope de listas, y si el
 * error puede pedir el local —solo si su esquema publicado tiene `localId`—.
 */
export function opcionesDeResultado(herramienta) {
  return { maxElementos: herramienta.maxElementos, aceptaLocal: Object.hasOwn(argumentosDe(herramienta), "localId") };
}

/** Las herramientas por nombre, para las que llaman a otras (revertir_prueba_erp). */
const POR_NOMBRE = new Map(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/**
 * Corre una herramienta como el usuario y devuelve su `{ status, datos }`.
 *
 * `capturaExterna`: la llama otra herramienta (revertir_prueba_erp corre las
 * anulaciones de cada módulo). Lo que escriba queda en ESA captura y no cae en
 * ninguna prueba abierta: una reversión no se anota como una operación más.
 * `envolverInterna(nombre, args, correr)`: solo para las pruebas, que simulan
 * así una anulación que falla a mitad de una reversión.
 */
export function correrHerramienta(herramienta, args, ctx) {
  // Lo que reviente adentro —también en una ruta que la herramienta llamó y que
  // atrapó su error— queda en el registro de errores con esta herramienta.
  return conContextoDeDiagnostico(
    {
      origen: ORIGEN_ERROR.MCP,
      herramienta: herramienta.nombre,
      usuarioId: ctx.usuario?.id ?? null,
      operacionId: operacionDeLosArgumentos(args),
      // La empresa del error, con la regla de la llamada: la del localId elegido.
      empresa: ctx.usuario ? quienLlama(ctx.usuario, args) : null,
    },
    () => correrHerramientaEnContexto(herramienta, args, ctx)
  );
}

/** La operación que nombran los argumentos (deshacer, anular), para el registro de errores. */
const operacionDeLosArgumentos = (args) => (typeof args?.operacion === "string" ? args.operacion : null);

async function correrHerramientaEnContexto(herramienta, args, { usuario, clienteId, origen, db, capturaExterna = null, envolverInterna = null }) {
  const inicio = Date.now();
  // Si la frena este mismo servidor, por qué: queda en `McpLlamada.estado`.
  let rechazo = null;
  const escribe = Boolean(herramienta.permiso);
  const anota = anotaEnPrueba(herramienta) && !capturaExterna;
  // `sesionPrueba` no es de la herramienta: se saca antes de correrla, así una
  // confirmación de dos pasos compara los mismos argumentos con prueba o sin.
  const { sesionPrueba: pruebaPedida = null, ...propios } = anota ? args ?? {} : {};
  const argsDeLaHerramienta = anota ? propios : args ?? {};
  let respuesta;
  let contexto = null;
  let captura = capturaExterna;
  try {
    if (escribe) {
      const perm = checkPerm(sesionDelUsuario(usuario), herramienta.permiso);
      if (!perm.ok) {
        // Una herramienta que escribe, frenada antes de correr: no cambió nada.
        respuesta = { status: perm.status, datos: { ok: false, error: `${perm.error} No se cambió nada.` } };
        rechazo = ESTADO_LLAMADA.RECHAZADA_PERMISO;
      }
    }
    if (!respuesta && esEjecucionDeDosPasos(herramienta)) {
      // Aplicar exige el id de SU previsualización. Sin id, o con el de otra
      // herramienta, no se corre nada: ni la herramienta ni su relectura.
      const id = argsDeLaHerramienta.confirmacionId;
      if (!id) {
        respuesta = { status: 400, datos: { ok: false, error: faltaConfirmacion(herramienta.nombre) } };
        rechazo = ESTADO_LLAMADA.RECHAZADA_CONFIRMACION;
      } else {
        const de = await herramientaDeLaConfirmacion(db, { id, usuarioId: usuario.id, clienteId: clienteId ?? null });
        if (de && de !== herramienta.nombre) {
          respuesta = { status: 409, datos: { ok: false, error: confirmacionDeOtra(herramienta.nombre, de) } };
          rechazo = ESTADO_LLAMADA.RECHAZADA_CONFIRMACION;
        }
      }
    }
    if (!respuesta && anota) {
      // ¿Cae en una prueba? Si `sesionPrueba` no sirve (ajena, cerrada o
      // inexistente), la escritura NO se hace.
      const enPrueba = await pruebaDeLaLlamada(db, { usuario, clienteId, pedida: pruebaPedida });
      if (!enPrueba.ok) respuesta = { status: enPrueba.status, datos: { ok: false, error: enPrueba.error } };
      else if (enPrueba.prueba) captura = await abrirRegistro(db, enPrueba.prueba, herramienta.nombre);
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
          {
            motivo: opciones.motivo,
            operacionDePrecio: opciones.operacionDePrecio,
            // Un ensayo (`sinPrueba`) vuelve atrás entero: no es algo que la
            // llamada haya hecho, y no se anota en la sesión de prueba.
            prueba: opciones.sinPrueba ? null : captura,
            operacionId: opciones.operacionId,
            operacionPendiente: opciones.operacionPendiente,
          }
        );
      respuesta = await herramienta.ejecutar(argsDeLaHerramienta, consultarCon(contexto), {
        usuario,
        clienteId: clienteId ?? null,
        // La raíz de los ENLACES que la herramienta devuelve: la pública del
        // ERP, nunca el host del pedido (adentro del contenedor es su nombre
        // interno: https://49de2beb6774:3000). `origen` —el host del pedido—
        // sirve solo para correr las rutas adentro, y no llega a la herramienta.
        raizPublica: raizPublicaDelErp(),
        db,
        // La captura de la prueba en curso, si la hay: la fila de la Bitácora
        // que escribe la propia herramienta (`bitacoraDeLaOperacion`) queda
        // anotada en ella como las de las rutas.
        captura,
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
        // A nombre de quién quedan las confirmaciones: la previsualización las
        // crea para la herramienta que aplica, que es la única que las acepta.
        herramienta: herramienta.previsualizaPara ?? herramienta.nombre,
        // Para las que recorren varias ubicaciones: el `consultar` de OTRO
        // local, elegido con la misma regla del ERP que el `localId` de arriba.
        enUbicacion: async (otroLocalId) => {
          const eleccion = await elegirUbicacion({ usuario, origen, localId: otroLocalId });
          return eleccion.ok ? { ok: true, consultar: consultarCon(eleccion.contexto), nombre: eleccion.nombre } : eleccion;
        },
        // Para revertir_prueba_erp: otra herramienta, como este mismo usuario y
        // desde esta misma conexión, con su propio chequeo de permiso y sus dos
        // pasos. Lo que escribe va a `captura`, no a una prueba.
        correrInterna: (nombre, otrosArgs, { captura: suya }) => {
          const otra = POR_NOMBRE.get(nombre);
          if (!otra) throw new Error(`No existe la herramienta ${nombre}`);
          const correr = () => correrHerramienta(otra, otrosArgs, { usuario, clienteId, origen, db, capturaExterna: suya, envolverInterna });
          return envolverInterna ? envolverInterna(nombre, otrosArgs, correr) : correr();
        },
      });
    }
  } catch (e) {
    // Primero al registro de errores (no tira nunca), después a la consola: el
    // error ya queda marcado y la consola escuchada no lo anota dos veces.
    await registrarError(db, e, { origen: ORIGEN_ERROR.MCP, herramienta: herramienta.nombre, usuarioId: usuario?.id ?? null, operacionId: operacionDeLosArgumentos(args), empresa: quienLlama(usuario, args) });
    console.error(`[mcp] ${herramienta.nombre} falló:`, e);
    respuesta = { status: 500, datos: { ok: false, error: "La operación falló dentro del ERP. Probá de nuevo en un momento." } };
  }

  const ok = respuestaOk(respuesta);
  const error = ok ? null : mensajeDeError(respuesta, opcionesDeResultado(herramienta)).slice(0, 500);
  const mcpLlamadaId = await registrarLlamada(db, {
    usuarioId: usuario.id,
    clienteId: clienteId ?? null,
    herramienta: herramienta.nombre,
    // Una escritura deja los argumentos enteros (acotados) y lo que contestó:
    // es lo que hace falta para saber después qué se pidió y qué pasó. Lo
    // sensible —un PIN, un token, el confirmacionId— sale tapado.
    argumentos: taparValor(escribe ? acotar(args ?? {}).datos : resumirArgumentos(args, Object.keys(herramienta.argumentos))),
    resultado: escribe ? taparValor(acotar(respuesta?.datos ?? null).datos) : undefined,
    ok,
    estado: estadoDeLaLlamada({ ok, status: respuesta?.status ?? null, error, rechazo }),
    error,
    duracionMs: Date.now() - inicio,
  }, usuario, args);
  if (captura?.registroId && !capturaExterna) {
    try {
      await cerrarRegistro(db, captura, { mcpLlamadaId, ok });
    } catch (e) {
      // El registro queda EN_CURSO: se ve en consultar_prueba_erp como incompleto.
      console.error(`[mcp] no se pudo cerrar el registro de prueba de ${herramienta.nombre}:`, e?.message ?? e);
    }
  }
  if (capturaExterna) capturaExterna.llamadas = [...(capturaExterna.llamadas ?? []), mcpLlamadaId].filter(Boolean);
  return respuesta;
}

/** El servidor MCP de este pedido, con las herramientas que esta conexión puede usar. */
export function crearServidorMcp(ctx) {
  const puedeEscribir = ctx.puedeEscribir === true;
  const servidor = new McpServer({ name: NOMBRE_SERVIDOR, version: VERSION_SERVIDOR }, { instructions: instruccionesDelServidor(puedeEscribir) });
  for (const h of herramientasDeLaConexion({ puedeEscribir })) {
    servidor.registerTool(
      h.nombre,
      { title: h.titulo, description: h.descripcion, inputSchema: argumentosDe(h), annotations: { title: h.titulo, ...anotacionesDe(h) } },
      (args) => ejecutarHerramienta(h, args, ctx)
    );
  }
  return servidor;
}
