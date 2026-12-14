// lib/pos-ventas/intentoCobro.js
//
// UN MISMO COBRO, UN MISMO clientTxnId.
//
// El POS manda cada venta con un `clientTxnId` y el servidor no crea dos ventas
// con el mismo (idempotencia de `/api/pos-ventas/crear`). Pero la pantalla
// generaba un id NUEVO en cada intento. Si el servidor creaba la venta y la
// respuesta se perdía —timeout, corte de red—, el cajero veía "Error de
// conexión", volvía a cobrar el mismo carrito con otro id y quedaban DOS ventas
// por un solo cobro.
//
// Ahora el id es del INTENTO de cobro, no del pedido HTTP:
//
//   · nace la primera vez que se cobra un carrito;
//   · se conserva mientras se reintente el mismo CARRITO —misma caja, mismo
//     operador, mismo cliente, mismos ítems—, pase lo que pase en el medio:
//     error de red, rechazo, PIN pedido, otro medio de pago, una recarga de la
//     pantalla u otra pestaña de la misma caja (ver abajo, 2026-12-14);
//   · se libera cuando el servidor confirma la venta (creada o duplicada).
//
// Si cambia el carrito, es otra venta y recibe otro id. Una venta distinta
// nunca hereda el id de la anterior.
//
// La comparación es por la HUELLA DEL CARRITO (`huellaDeCarrito`).

/** Lo que ve el cajero cuando el pedido salió y la respuesta no llegó. */
export const ERROR_CONEXION_AL_COBRAR =
  "Error de conexión al cobrar. La venta pudo haberse registrado: reintentá con el MISMO carrito para confirmarlo, sin cambiarlo.";

/** Un id nuevo, como los generaba la pantalla. */
export function generarClientTxnId() {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * JSON con las claves ordenadas: el mismo contenido da siempre el mismo texto,
 * sin importar en qué orden se armó el objeto. Las claves con `undefined` no
 * cuentan. Lo usa también el hash del cobro offline (lib/pos-ventas/cobroOffline.js).
 */
export function jsonCanonico(valor) {
  if (Array.isArray(valor)) return `[${valor.map(jsonCanonico).join(",")}]`;
  if (valor && typeof valor === "object") {
    const claves = Object.keys(valor).filter((k) => valor[k] !== undefined).sort();
    return `{${claves.map((k) => `${JSON.stringify(k)}:${jsonCanonico(valor[k])}`).join(",")}}`;
  }
  return JSON.stringify(valor ?? null);
}
const estable = jsonCanonico;

/**
 * La huella de un cobro: el cuerpo que se manda, sin el id, más el operador
 * que cobra (no viaja en el cuerpo: el servidor lo lee del PIN).
 */
export function huellaDeCobro(cuerpo, operadorId) {
  return estable({ cuerpo, operadorId: operadorId ?? null });
}

/**
 * La huella del CARRITO de un cobro: lo que es igual cuando el mismo carrito se
 * cobra online o se guarda offline —caja, operador, cliente e ítems—. Los dos
 * cuerpos difieren en el resto (el offline no lleva total en pantalla ni pagos
 * divididos), así que no se puede comparar el cuerpo entero entre los dos.
 */
export function huellaDeCarrito({ localId, turnoId, clienteId, items }, operadorId) {
  return estable({
    localId: localId ?? null,
    turnoId: turnoId ?? null,
    clienteId: clienteId ?? null,
    items: items ?? [],
    operadorId: operadorId ?? null,
  });
}

/**
 * El intento de este cobro online: el anterior si es el mismo cobro, uno nuevo
 * si no.
 *
 * @param {{ clientTxnId: string, huella: string, huellaCarrito?: string } | null} previo
 * @param {{ huella: string, huellaCarrito: string }} huellas
 * @param {() => string} [generar]
 */
export function intentoParaCobro(previo, { huella, huellaCarrito }, generar = generarClientTxnId) {
  // ── EL ID ES DEL CARRITO, NO DEL MEDIO DE PAGO (2026-12-14) ───────────────
  //
  // Se conservaba solo si TODO el cuerpo era igual. Pero si la primera venta ya
  // se había escrito y la respuesta se perdió, cambiar el medio de pago, el
  // total en pantalla o el pago dividido antes de reintentar no hace que sea
  // otra venta: es la misma mercadería al mismo cliente, y con un id nuevo el
  // servidor la escribía dos veces. Ahora el id se conserva mientras el CARRITO
  // —caja, operador, cliente e ítems— sea el mismo. Si la primera se escribió,
  // el reintento recibe esa venta ("ya estaba registrada"); si no, el id no se
  // usó nunca y reusarlo no cuesta nada.
  if (previo && previo.clientTxnId && previo.huellaCarrito && previo.huellaCarrito === huellaCarrito) {
    return { ...previo, huella };
  }
  return { clientTxnId: generar(), huella, huellaCarrito };
}

// ── EL INTENTO SOBREVIVE A LA RECARGA Y SE VE DESDE OTRA PESTAÑA ─────────────
//
// Tickets #1880 y #1881 (2026-12-14): el mismo carrito cobrado dos veces con
// dos ids. El id vivía solo en la memoria de la pestaña; el carrito, en el
// almacenamiento del navegador (lib/pos-ventas/carritoPorCaja.js). Una recarga
// mientras el cobro tardaba —o la misma caja abierta en otra pestaña— devolvía
// el carrito SIN su id, el siguiente "Cobrar" nacía con uno nuevo y el servidor
// no tenía cómo saber que era la misma venta.
//
// Ahora el intento se guarda al lado del borrador de la caja, con la clave de
// esa caja: la recarga y la otra pestaña lo leen y mandan el MISMO id, y el
// servidor responde con la venta que ya existe. Vence a los 15 minutos: un
// intento viejo sin resolver no tiene por qué atar el próximo carrito igual.

/** Cuánto vale un intento guardado. */
export const VIGENCIA_INTENTO_MS = 15 * 60 * 1000;

/** La clave del intento de una caja, al lado de la de su borrador. */
export function claveIntento(claveCaja) {
  return `${claveCaja}:intentoCobro`;
}

/** El intento guardado de esa caja, si existe y no venció. Nunca lanza. */
export function leerIntentoGuardado(storage, claveCaja, ahora = Date.now()) {
  if (!storage || !claveCaja) return null;
  try {
    const raw = storage.getItem(claveIntento(claveCaja));
    const intento = raw ? JSON.parse(raw) : null;
    if (!intento || typeof intento.clientTxnId !== "string" || typeof intento.huellaCarrito !== "string") return null;
    if (!Number.isFinite(intento.guardadoEn) || ahora - intento.guardadoEn > VIGENCIA_INTENTO_MS) return null;
    return intento;
  } catch {
    return null;
  }
}

/** Guarda el intento de esa caja. Sin almacenamiento, vive solo en memoria. */
export function guardarIntento(storage, claveCaja, intento, ahora = Date.now()) {
  if (!storage || !claveCaja || !intento?.clientTxnId) return;
  try {
    storage.setItem(claveIntento(claveCaja), JSON.stringify({ ...intento, guardadoEn: ahora }));
  } catch {
    // Sin almacenamiento disponible: queda el de memoria.
  }
}

/** Borra el intento de esa caja: la venta se confirmó o pasó a la cola. */
export function borrarIntento(storage, claveCaja) {
  if (!storage || !claveCaja) return;
  try {
    storage.removeItem(claveIntento(claveCaja));
  } catch {
    // Nada que hacer.
  }
}

// ── LA PESTAÑA QUE QUEDÓ VIEJA ───────────────────────────────────────────────
//
// Borrar el intento al confirmar dejaba un hueco: la pestaña A cobra, la B
// sigue mostrando el mismo carrito —la pantalla no se entera de lo que hizo la
// otra— y un "Cobrar" en B nacía con id nuevo. Con cliente lo frena el servidor
// (lib/pos-ventas/ventaDuplicadaReciente.js); sin cliente, era otra venta.
//
// Ahora el cobro confirmado queda ANOTADO con su id y las pestañas que ya lo
// usaron. Otra pestaña con ese mismo carrito manda ese id y recibe "ya estaba
// registrada". Las que ya lo usaron no lo heredan: su próxima venta igual —el
// cliente siguiente que lleva lo mismo— es otra venta. La pestaña se reconoce
// por un id en `sessionStorage`, que sobrevive a la recarga y no se comparte
// entre pestañas.

const CLAVE_PESTANA = "posVentasPestana_v1";
const MAXIMO_CONFIRMADOS = 20;
let pestanaSinAlmacenamiento = null;

/** El id de ESTA pestaña. Sin almacenamiento, uno por carga de la pantalla. */
export function idDePestana(sesion, generar = generarClientTxnId) {
  try {
    const guardado = sesion?.getItem(CLAVE_PESTANA);
    if (guardado) return guardado;
    const nuevo = generar();
    sesion.setItem(CLAVE_PESTANA, nuevo);
    return nuevo;
  } catch {
    pestanaSinAlmacenamiento ??= generar();
    return pestanaSinAlmacenamiento;
  }
}

/** La clave de los cobros confirmados de una caja. */
export function claveConfirmados(claveCaja) {
  return `${claveCaja}:cobrosConfirmados`;
}

/** Los cobros confirmados vigentes de esa caja. Nunca lanza. */
export function leerConfirmados(storage, claveCaja, ahora = Date.now()) {
  if (!storage || !claveCaja) return [];
  try {
    const lista = JSON.parse(storage.getItem(claveConfirmados(claveCaja)) || "[]");
    if (!Array.isArray(lista)) return [];
    return lista.filter(
      (c) =>
        c &&
        typeof c.clientTxnId === "string" &&
        typeof c.huellaCarrito === "string" &&
        Array.isArray(c.pestanas) &&
        Number.isFinite(c.en) &&
        ahora - c.en <= VIGENCIA_INTENTO_MS
    );
  } catch {
    return [];
  }
}

/**
 * El servidor confirmó el cobro (o la cola offline lo guardó): deja de ser un
 * intento en curso y queda anotado como YA USADO por esta pestaña.
 *
 * Se anotan TODAS las pestañas que lo recibieron, no solo la que vendió: la
 * pestaña vieja que recibió "ya registrada" también terminó con ese carrito, y
 * su próxima venta igual es otra venta. Con una sola pestaña anotada, la vieja
 * se adueñaba del cobro y la que había vendido no podía venderle lo mismo al
 * cliente siguiente (medido en scripts/pruebas-db/ventaDuplicada.mjs, caso 12).
 */
export function anotarConfirmado(storage, claveCaja, { clientTxnId, huellaCarrito }, pestana, ahora = Date.now()) {
  borrarIntento(storage, claveCaja);
  if (!storage || !claveCaja || !clientTxnId || !huellaCarrito || !pestana) return;
  try {
    const lista = leerConfirmados(storage, claveCaja, ahora);
    const previo = lista.find((c) => c.clientTxnId === clientTxnId);
    if (previo) {
      if (!previo.pestanas.includes(pestana)) previo.pestanas.push(pestana);
    } else {
      lista.push({ clientTxnId, huellaCarrito, pestanas: [pestana], en: ahora });
    }
    storage.setItem(claveConfirmados(claveCaja), JSON.stringify(lista.slice(-MAXIMO_CONFIRMADOS)));
  } catch {
    // Sin almacenamiento: queda la barrera del servidor.
  }
}

/**
 * El intento del que parte un cobro de este carrito en esta pestaña:
 *
 *   · el guardado de la caja, si es de este carrito (recarga, otra pestaña con
 *     el cobro en curso);
 *   · si no, el de un cobro de este carrito que OTRA pestaña ya confirmó;
 *   · si no, el de memoria.
 */
export function intentoDeEstaPestana({ storage, claveCaja, pestana, memoria, huellaCarrito, ahora = Date.now() }) {
  const pendiente = leerIntentoGuardado(storage, claveCaja, ahora);
  if (pendiente && pendiente.huellaCarrito === huellaCarrito) return pendiente;
  const deOtra = leerConfirmados(storage, claveCaja, ahora)
    .reverse()
    .find((c) => c.huellaCarrito === huellaCarrito && !c.pestanas.includes(pestana));
  if (deOtra) return { clientTxnId: deOtra.clientTxnId, huellaCarrito };
  return memoria;
}

/**
 * El id con que se GUARDA OFFLINE un carrito.
 *
 * Si ese mismo carrito tiene un cobro online sin resolver —el pedido salió, la
 * respuesta no llegó y la pantalla pasó a offline—, guardarlo es reintentar ese
 * cobro: hereda su id. Si el servidor ya había creado la venta, al sincronizar
 * la cola recibe esa venta en vez de crear otra. Si no, uno nuevo.
 */
export function idParaGuardarOffline(previo, huellaCarrito, generar = generarClientTxnId) {
  if (previo && previo.clientTxnId && previo.huellaCarrito === huellaCarrito) {
    return previo.clientTxnId;
  }
  return generar();
}
