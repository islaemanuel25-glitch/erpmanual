// lib/pos-ventas/formaDePagoCorreccion.js
//
// LA FORMA DE PAGO EN "CORREGIR VENTA", con las mismas piezas que la caja.
//
// La pantalla de corrección elegía un TIPO contable (Efectivo, Débito…) y lo
// mandaba por el camino legacy. Desde que el servidor resuelve la corrección
// con `resolverTenders` —la cuenta de la caja—, un tipo cuyo botón tiene
// modalidades en el local es ambiguo y el servidor contesta 409: corregir una
// venta en ese local quedaba trabado.
//
// Ahora la pantalla elige lo mismo que el cajero: el BOTÓN de la caja
// (`botonesDeCobro`) y, si ese botón tiene modalidades, cuál
// (`opcionesDeModalidad`, que es lo que dibuja `SelectorModalidad`). La regla
// decidida (2026-12-03):
//
//   · misma forma de pago que la venta original → la modalidad original, sin
//     preguntar;
//   · otra forma CON modalidades → se pregunta, y no se guarda hasta elegir;
//   · otra forma SIN modalidades → como siempre.
//
// Nada de esto calcula plata: el recargo de lo elegido lo resuelve
// `resolverTenders`, en el servidor al guardar y acá para mostrar el total.

// Los botones salen de `botonesDeCobro(medios)`, la misma función que la caja:
// esta pantalla no arma su propia lista.

import { MEDIO_LABEL } from "./pagos.js";
import { resolverTenders } from "./modalidadesDeMedio.js";
import { FIADO, crearPago, normalizarAjustador, pagoParaServidor, aCent } from "./pagosAjuste.js";

/**
 * El botón de un tender: por su identidad si la tiene, y si no por el tipo
 * contable, que es como la caja resuelve un cobro legacy (`cobroLegacyAmbiguo`
 * busca el primer medio activo de ese tipo).
 */
export function botonDePago(pago, botones) {
  if (!pago || pago.medio === FIADO) return null;
  const lista = Array.isArray(botones) ? botones : [];
  if (pago.medioCobroLocalId != null) {
    const porId = lista.find((b) => b.medioCobroLocalId != null && Number(b.medioCobroLocalId) === Number(pago.medioCobroLocalId));
    if (porId) return porId;
  }
  return lista.find((b) => b.tipoContable === pago.medio) ?? null;
}

/** El valor del selector de forma de pago para un tender. */
export function claveDeFormaDePago(pago, botones) {
  if (pago?.medio === FIADO) return FIADO;
  return botonDePago(pago, botones)?.clave ?? `tipo:${pago?.medio}`;
}

/**
 * Las formas de pago que ofrece la pantalla: los botones de la caja y Fiado.
 * Un tender de la venta cuyo tipo ya no tiene botón (el local lo sacó) sigue
 * apareciendo con su nombre de tipo, para que la venta se pueda abrir y dejar
 * como estaba.
 */
export function opcionesDeFormaDePago(botones, pagos = []) {
  const salida = (Array.isArray(botones) ? botones : []).map((b) => ({ clave: b.clave, texto: b.nombre }));
  for (const p of pagos || []) {
    const clave = claveDeFormaDePago(p, botones);
    if (clave === FIADO || salida.some((o) => o.clave === clave)) continue;
    salida.push({ clave, texto: MEDIO_LABEL[p.medio] || p.medio });
  }
  salida.push({ clave: FIADO, texto: MEDIO_LABEL[FIADO] || "Fiado" });
  return salida;
}

/** La modalidad elegida de un tender, si sigue activa en su botón. */
export function modalidadDePago(pago, botones) {
  const boton = botonDePago(pago, botones);
  if (!boton || pago.modalidadId == null) return null;
  return (boton.modalidades || []).find((m) => Number(m.id) === Number(pago.modalidadId)) ?? null;
}

/**
 * ¿A este tender le falta elegir modalidad? Sí cuando su botón tiene
 * modalidades (`abreSelector`, la misma regla visual que la caja) y no hay una
 * elegida que siga activa. Una modalidad original que el local desactivó no se
 * puede volver a cobrar —el servidor la rechaza—, así que también se pregunta.
 */
export function pagoPideModalidad(pago, botones) {
  const boton = botonDePago(pago, botones);
  if (!boton?.abreSelector) return false;
  return modalidadDePago(pago, botones) == null;
}

/**
 * Un tender de la venta original, listo para editar. Conserva su identidad
 * solo si su botón sigue en la caja: mandar el id de un medio desactivado haría
 * que el servidor rechace una venta que nadie tocó.
 */
export function pagoInicialDeCorreccion(p, botones) {
  const medio = String(p?.medio || "EFECTIVO").toUpperCase();
  const vigente = p?.medioCobroLocalId != null && (botones || []).some(
    (b) => b.medioCobroLocalId != null && Number(b.medioCobroLocalId) === Number(p.medioCobroLocalId)
  );
  const identidad = vigente ? { medioCobroLocalId: Number(p.medioCobroLocalId), modalidadId: p.modalidadId ?? null } : null;
  return crearPago(medio, aCent(p?.monto), false, identidad);
}

/**
 * Lo que queda en el tender al elegir otra forma de pago.
 *
 * Si la venta original se cobró con ESE botón, vuelve su modalidad: es la
 * regla "misma forma de pago, misma modalidad", y vale también cuando la
 * persona cambia y después vuelve. Si no, la modalidad queda vacía y, si el
 * botón tiene modalidades, la pantalla pregunta.
 *
 * @returns {{medio:string, identidad:object|null}}
 */
export function cambioDeFormaDePago(clave, botones, pagosOriginales = []) {
  if (clave === FIADO) return { medio: FIADO, identidad: null };
  const boton = (botones || []).find((b) => b.clave === clave);
  if (!boton) {
    const tipo = String(clave || "").replace(/^tipo:/, "");
    return { medio: tipo, identidad: null };
  }
  if (boton.medioCobroLocalId == null) return { medio: boton.tipoContable, identidad: null };

  const original = (pagosOriginales || []).find(
    (p) => p?.medioCobroLocalId != null && Number(p.medioCobroLocalId) === Number(boton.medioCobroLocalId)
  );
  const modalidad = original?.modalidadId != null
    ? (boton.modalidades || []).find((m) => Number(m.id) === Number(original.modalidadId))
    : null;
  return {
    medio: modalidad?.tipoContable ?? boton.tipoContable,
    identidad: { medioCobroLocalId: boton.medioCobroLocalId, modalidadId: modalidad?.id ?? null },
  };
}

/**
 * Lo que queda en el tender al elegir una opción del `SelectorModalidad`. La
 * identidad del botón se completa acá: un tender viejo, sin identidad, que cae
 * en un botón con modalidades, sale con las dos.
 */
export function eleccionDeModalidad(pago, opcion, botones) {
  const boton = botonDePago(pago, botones);
  return {
    ...pago,
    medio: String(opcion.tipoContable || pago.medio).toUpperCase(),
    medioCobroLocalId: boton?.medioCobroLocalId ?? pago.medioCobroLocalId ?? null,
    modalidadId: opcion.modalidadId,
  };
}

/**
 * LAS CONDICIONES DE COBRO DE LA CORRECCIÓN, resueltas como en el servidor.
 *
 * Cuentan los tenders que se van a cobrar —con importe, o el que ajusta el
 * saldo—, y pasan por `resolverTenders` con la misma conversión que el cuerpo
 * que se manda (`pagoParaServidor`). Un tender al que le falta la modalidad no
 * aporta condición todavía: la pantalla no deja guardar hasta elegirla.
 */
export function condicionesDeLaCorreccion(pagos, { medios = [], botones = [], recargosPorMedio = {} } = {}) {
  const cobrables = normalizarAjustador(pagos || [])
    .filter((p) => p.ajusta || p.montoCent > 0)
    .filter((p) => !pagoPideModalidad(p, botones));
  const r = resolverTenders({ medios, pagos: cobrables.map(pagoParaServidor), recargosPorMedio });
  return r.ok ? r.tenders : [];
}
