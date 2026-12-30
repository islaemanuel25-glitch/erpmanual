// lib/compras-proveedor/recepcion/renglonDividido.js
//
// UN RENGLÓN DIVIDIDO NO CUENTA: CUENTAN SUS PARTES.
//
// Dividir un renglón (`dividirRenglon.js`) deja el original en la base, con
// `divididoEn` puesto, para que el comprobante siga diciendo lo que dice el
// papel. Pero para todo lo operativo —la conciliación, el veredicto de si el
// papel cierra, la siembra del pedido, la confirmación— el original ya no
// existe: si se lo contara junto con sus partes, el importe entraría dos veces
// y el papel pasaría a "no cierra".
//
// Por eso cada consulta operativa de renglones lleva este filtro, y no uno
// escrito a mano en cada lugar: es el mismo criterio, y tiene que poder
// encontrarse con un solo `git grep`. Las que NO lo llevan, a propósito, son las
// que miran el papel tal cual (la lectura corrida, el código compartido): ahí el
// original es el renglón del papel y las partes no estaban impresas.
//
// Módulo puro: sin Prisma.

/** El `where` de los renglones que cuentan: todos menos los originales divididos. */
export const RENGLON_VIGENTE = Object.freeze({ divididoEn: null });

/** ¿Es el original de una división? */
function esRenglonDividido(linea) {
  return linea?.divididoEn != null;
}

/** ¿Es una parte de una división? */
export function esParteDeUnaDivision(linea) {
  return linea?.divididaDeId != null;
}

/** ¿Este papel tiene alguna división? Mira original y partes. */
export function papelConDivision(lineas = []) {
  return (Array.isArray(lineas) ? lineas : []).some((l) => esRenglonDividido(l) || esParteDeUnaDivision(l));
}

/** Lo que se le contesta a quien quiere tocar un papel dividido por un camino que la rompería. */
export const TEXTO_PAPEL_DIVIDIDO =
  "Este papel tiene un renglón dividido en partes. Para volver a leerlo, corregirlo o unirlo, primero deshacé la división.";

// ── LO QUE LA PANTALLA NECESITA PARA DIVIDIR ───────────────────────────────
//
// Recibir mercadería divide un renglón con la hoja "Dividir renglón", por la
// MISMA ruta que la herramienta del MCP. Acá no hay ninguna cuenta: qué
// cierra, cuánto vale cada parte y en qué se convierte lo dice el motor
// (`dividirRenglon.js`). Esto solo arma el pedido y lee lo que ya vino.

/** La ruta del motor: POST divide (o, con `soloVer`, dice cómo quedaría), DELETE deshace. */
export const RUTA_DIVIDIR_RENGLON = "/api/compras-proveedor/comprobantes/dividir-renglon";

/**
 * Las partes como las pide el motor: producto y unidades, nada más. La
 * cantidad llega como la escribe el campo (texto); vacía viaja como 0 y el
 * motor contesta que falta.
 */
export function partesParaElMotor(partes = []) {
  return (Array.isArray(partes) ? partes : []).map((p) => ({ productoId: p.productoId, cantidad: Number(p.cantidad) || 0 }));
}

/** El `fetch` de dividir: `soloVer` para la vista previa de la hoja. */
export function pedidoDeDividir({ lineaId, partes, soloVer = false }) {
  return {
    url: RUTA_DIVIDIR_RENGLON,
    init: {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lineaId, partes: partesParaElMotor(partes), ...(soloVer ? { soloVer: true } : {}) }),
    },
  };
}

/** El `fetch` de deshacer una división. */
export function pedidoDeDeshacer(lineaId) {
  return {
    url: RUTA_DIVIDIR_RENGLON,
    init: {
      method: "DELETE",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lineaId }),
    },
  };
}

/**
 * ¿La tarjeta ofrece "Dividir renglón"? Solo en un pedido nacido de factura
 * (el motor no divide otros), sobre un papel sin confirmar
 * (`correccionDelPapel` es null una vez confirmado), y sobre mercadería que no
 * es ya una parte. Lo demás —un precio ya aceptado, cantidades contadas— lo
 * contesta el motor en la hoja, con su frase.
 */
export function sePuedeDividir(fila, { sinPedidoPrevio = false } = {}) {
  return (
    sinPedidoPrevio === true &&
    fila?.correccionDelPapel != null &&
    fila?.sinPapel !== true &&
    fila?.noVino !== true &&
    !fila?.envase && !fila?.cargo && !fila?.descuento && !fila?.cambio &&
    !esParteDeUnaDivision(fila)
  );
}

/**
 * Las partes de una división tal como están guardadas, para volver a abrir la
 * hoja con ellas ("Modificar"). La cantidad de una parte es de unidades: así la
 * guarda el motor.
 */
export function partesGuardadas(filasDeLaDivision = []) {
  return (filasDeLaDivision ?? []).map((f) => ({
    productoId: f.productoBaseId,
    nombre: f.producto ?? f.textoCrudo ?? null,
    cantidad: f.cantidad,
  }));
}

/**
 * Lo que dice Recibir mercadería al lado del botón cuando queda un surtido
 * sin dividir. El freno es del servidor (`renglonesDeSurtidoSinDividir`); la
 * pantalla lo refleja con la marca `surtido` que la conciliación puso en la fila.
 */
export function textoDeSurtidoSinDividir(filas = []) {
  const surtidos = (filas ?? []).filter((f) => f?.surtido === true);
  if (!surtidos.length) return null;
  const nombres = surtidos.map((f) => `«${f.textoCrudo || "sin descripción"}»`).join(", ");
  return surtidos.length === 1
    ? `Antes de recibir, dividí ${nombres}: trae varios productos juntos.`
    : `Antes de recibir, dividí ${nombres}: cada uno trae varios productos juntos.`;
}

/**
 * Lo mismo para una factura preparada desde el chat con renglones sin producto:
 * el servidor no la confirma (`renglonesSinProductoDelMcp`) y la hoja de cierre
 * decía "Se puede cerrar igual" (#1227). `renglones` es lo que esa función
 * devolvió, tal cual viene en la conciliación.
 */
export function textoDeSinProductoDelChat(renglones = [], { filas = [], sinPedidoPrevio = false } = {}) {
  const lista = Array.isArray(renglones) ? renglones : [];
  if (!lista.length) return null;
  const nombres = lista.map((r) => `«${r.descripcion || "sin descripción"}»`).join(", ");
  // Un combo que trae varios productos (#1227) no tiene uno que elegir: si se
  // puede dividir, el aviso nombra también esa salida.
  const seDivide = lista.some((r) =>
    (filas ?? []).some(
      (f) =>
        f?.correccionDelPapel?.comprobanteId === r.comprobanteId &&
        f.correccionDelPapel.orden === r.orden &&
        sePuedeDividir(f, { sinPedidoPrevio })
    )
  );
  const dividir = seDivide ? " tocá «Dividir renglón» si trae varios productos," : "";
  return lista.length === 1
    ? `Antes de recibir, elegí el producto de ${nombres} en Corregir,${dividir} o marcá que no vino.`
    : `Antes de recibir, elegí el producto de cada uno en Corregir,${dividir} o marcá que no vino: ${nombres}.`;
}

/** Lo que se le contesta a quien quiere vincular una parte o el original suelto. */
export const TEXTO_PARTE_DE_DIVISION =
  "Es una parte de un renglón dividido: su producto lo decide la división. Para cambiarlo, volvé a dividir el renglón o deshacé la división.";
