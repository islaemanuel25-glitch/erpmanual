// lib/clientes/clienteDelPos.js
//
// EL CLIENTE COMO LO RECIBE EL POS.
//
// El POS elige el cliente con `/api/clientes/buscar` y guarda en el carrito la
// fila tal cual: con su lista de precios (la que aplica `buscar-producto`) y
// con el local interno que representa (el aviso "Venta interna" y la
// transferencia al cobrar). La venta en espera, al retomarse, le pasa a la caja
// el cliente con ESTA misma forma, así el carrito no distingue uno elegido a
// mano de uno que llegó desde el chat.

/** Lo que trae cada cliente además de sus columnas. */
export const INCLUDE_CLIENTE_DEL_POS = Object.freeze({
  listaPrecio: {
    select: {
      id: true,
      nombre: true,
      esDefault: true,
      activo: true,
      tipoBase: true,
      margenPorcentaje: true,
      redondeo_100: true,
    },
  },
  // Local interno que el cliente representa (Cliente.localVinculadoId, que ya
  // viaja como escalar del modelo). Alimenta el aviso "Venta interna" del POS,
  // que necesita el NOMBRE para no mostrar un id pelado.
  //
  // Solo id, nombre y activo: la UI no necesita —ni debe recibir— dirección,
  // teléfono ni el resto de la ficha del local. `activo` viene porque un
  // vínculo histórico con un local dado de baja hace que el backend rechace la
  // venta, y conviene avisarlo antes de cobrar.
  //
  // Es aditivo: null en todo cliente externo.
  localVinculado: {
    select: { id: true, nombre: true, activo: true },
  },
});

/**
 * El texto de "Elegir cliente": nombre, documento, teléfono o email, y para un
 * cliente que representa a un local propio, también el NOMBRE DE ESE LOCAL. El
 * local "mini el 7" es en Clientes "Minimarket7": sin esto, buscar el local
 * por su nombre no lo encuentra, ni en la caja ni desde el chat.
 */
export function textoDeClientesDelPos(q) {
  return [
    { nombre: { contains: q, mode: "insensitive" } },
    { documento: { contains: q } },
    { telefono: { contains: q } },
    { email: { contains: q, mode: "insensitive" } },
    { localVinculado: { nombre: { contains: q, mode: "insensitive" } } },
  ];
}

/**
 * Qué clientes ve el POS de una ubicación: los activos del grupo y, si hay
 * local, los de ese local. Es el `where` de `/api/clientes/buscar` sin el texto.
 */
export function alcanceDeClientesDelPos({ grupoId, localId = null }) {
  return { grupoId, activo: true, ...(localId ? { localId } : {}) };
}
