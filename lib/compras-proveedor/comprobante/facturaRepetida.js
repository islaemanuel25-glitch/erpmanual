// LA MISMA FACTURA NO ENTRA DOS VECES, Y SE DICE CUÁL ES.
//
// ── POR QUÉ HACE FALTA AHORA ──────────────────────────────────────────────
//
// Con una factura por pedido, subir la misma dos veces era raro. Con cuatro o
// cinco por pedido y doce fotos seguidas deja de serlo: la hoja de la segunda
// factura se parece a la de la tercera, y nadie compara números en el mostrador.
//
// ── LO QUE YA EXISTÍA, Y POR QUÉ ESTO NO LO REESCRIBE ─────────────────────
//
// `evaluarAlta` en `identidad.js` YA decide si un comprobante choca con uno
// cargado, con el criterio correcto —normaliza el número, compara contra el
// proveedor de cada existente y no cuenta los ANULADO—. Lo único que le faltaba
// era quién se lo preguntara en el momento de LEER: hasta hoy se preguntaba al
// subir, cuando todavía no hay número impreso que comparar, así que en la
// práctica no se preguntaba nunca. La segunda factura llegaba hasta el índice
// único de la base y reventaba con un P2002 que la pantalla mostraba como
// "Error interno al leer".
//
// Así que acá no hay criterio nuevo: hay la consulta que faltaba y el texto que
// dice qué pasó.

import { comprobantesDeLaUbicacion } from "@/lib/compras/scope";
import { evaluarAlta, MOTIVO_RECHAZO, normalizarNumeroSinFormato } from "@/lib/compras-proveedor/comprobante/identidad";

/**
 * ¿HAY OTRO COMPROBANTE DE ESTE PROVEEDOR CON ESTE MISMO NÚMERO?
 *
 * @param db         Prisma o una transacción
 * @param identidad  lo que la puerta va a guardar: `{ tipo, puntoVenta, numero }`
 * @param exceptoId  el comprobante que se está leyendo, que obviamente no choca
 *                   consigo mismo
 * @returns la fila que choca, o `null`. Null también cuando la lectura no trajo
 *          número: sin número no se puede afirmar que sea la misma, y frenar
 *          una factura por no haberle leído el número sería el peor de los dos
 *          errores.
 */
export async function comprobanteConLaMismaIdentidad(
  db,
  { grupoId, proveedorId, identidad, exceptoId = null } = {}
) {
  // ── PRIMERO EL CAE ──────────────────────────────────────────────────────
  //
  // Es único por comprobante en toda la AFIP: si otro comprobante del grupo
  // tiene el mismo, es el mismo papel, sea del proveedor que sea y se vea o no
  // el número. CCU #257 no mostraba el número de comprobante en la foto; su
  // CAE sí estaba.
  const cae = identidad?.cae;
  if (cae) {
    const mismoCae = await db.comprobanteProveedor.findFirst({
      where: { grupoId, cae, estado: { not: "ANULADO" }, ...(exceptoId ? { id: { not: exceptoId } } : {}) },
      select: { id: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, estado: true, pedidoId: true, cae: true },
    });
    if (mismoCae) return mismoCae;
  }

  const numero = identidad?.numero;
  const puntoVenta = identidad?.puntoVenta;

  // ── UN NÚMERO SIN FORMA FISCAL ──────────────────────────────────────────
  //
  // Un presupuesto o un remito traen su propio número ("N° 456", "R-0012"),
  // sin punto de venta. Solo entra así por el MCP (`lecturaDesdeDatos`): la
  // lectura de una foto descarta lo que no tiene forma fiscal. Choca con otro
  // papel del mismo proveedor y el mismo TIPO, también sin punto de venta, con
  // el mismo número normalizado (`normalizarNumeroSinFormato`).
  if (numero && !puntoVenta) {
    const clave = normalizarNumeroSinFormato(numero);
    if (!clave) return null;
    const mismos = await db.comprobanteProveedor.findMany({
      where: {
        grupoId,
        proveedorId,
        tipo: identidad?.tipo ?? null,
        puntoVenta: null,
        numero: { not: null },
        estado: { not: "ANULADO" },
        ...(exceptoId ? { id: { not: exceptoId } } : {}),
      },
      select: { id: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, estado: true, pedidoId: true },
      orderBy: { id: "asc" },
    });
    return mismos.find((c) => normalizarNumeroSinFormato(c.numero) === clave) ?? null;
  }
  if (!numero || !puntoVenta) return null;

  const existentes = await db.comprobanteProveedor.findMany({
    where: {
      grupoId,
      proveedorId,
      estado: { not: "ANULADO" },
      ...(exceptoId ? { id: { not: exceptoId } } : {}),
    },
    select: { id: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, estado: true, pedidoId: true },
  });

  const r = evaluarAlta({
    candidato: { proveedorId, puntoVenta, numero },
    existentes,
  });
  if (r.ok || r.motivo !== MOTIVO_RECHAZO.DUPLICADO) return null;
  return existentes.find((e) => e.id === r.choca) ?? null;
}

/**
 * ¿LA REPETIDA ES DE ESTA UBICACIÓN, Y CÓMO SE LE DICE?
 *
 * El control mira toda la empresa y frena siempre; lo que cambia es qué se
 * nombra. Si es de otra ubicación, solo que ya está cargada: ni su número, ni
 * su pedido, ni su comprobante. Es el único lugar que lo decide: lo usan leer,
 * subir, desde-datos y confirmar_recepcion del MCP.
 *
 * @param choca  la fila que choca, con su `id`
 * @returns `{ propia, texto }`
 */
export async function avisoDeRepetida(db, { grupoId, localId }, choca) {
  const propia = (await comprobantesDeLaUbicacion(db, { grupoId, localId }, { id: choca.id })).id.in.length > 0;
  return { propia, texto: textoDeDuplicado(propia ? choca : null) };
}

/**
 * QUÉ SE LE DICE A QUIEN SUBE UNA FOTO QUE YA ESTÁ CARGADA (2027-01-01).
 *
 * Decía "ya está en la lista" aunque estuviera en otra compra, con la lista
 * vacía. Ahora dice en qué pedido está. Si es de otra ubicación, lo de siempre.
 *
 * @param pedidoId   el pedido en el que se está subiendo, o null
 * @param repetidas  los comprobantes que ya tienen esa foto, `[{ id, pedidoId }]`
 * @returns `{ comprobanteId, texto }`; sin comprobante si es de otra ubicación
 */
export async function avisoDeFotoRepetida(db, ubicacion, pedidoId, repetidas) {
  const esDeAca = (r) => pedidoId != null && r.pedidoId === pedidoId;
  let deOtra = null;
  // Si está en varias compras, primero la de este pedido.
  for (const r of [...repetidas].sort((a, b) => esDeAca(b) - esDeAca(a))) {
    const { propia, texto } = await avisoDeRepetida(db, ubicacion, { id: r.id });
    if (!propia) {
      deOtra = { comprobanteId: null, texto: `${texto} No se agregó dos veces.` };
      continue;
    }
    if (esDeAca(r)) return { comprobanteId: r.id, texto: "No hace falta subirlo de nuevo: ya está en la lista." };
    return { comprobanteId: r.id, texto: `Esta foto ya está cargada${r.pedidoId ? ` en el pedido #${r.pedidoId}` : ""}.` };
  }
  return deOtra;
}

/**
 * CÓMO SE DICE.
 *
 * Nombra la factura como está impresa y dice dónde está la que ya entró: sin el
 * número, quien lo lee no puede comprobar si se equivocó o si el proveedor
 * mandó dos veces el mismo papel.
 */
export function textoDeDuplicado(choca) {
  if (!choca) return "Esta factura ya está cargada.";
  // Sin número a la vista se nombra por su CAE, que es lo que chocó.
  // Un número sin punto de venta (remito, presupuesto) va tal cual, sin guion.
  const nombre = choca.puntoVenta
    ? `${choca.tipo ?? ""} ${choca.puntoVenta}-${choca.numero ?? ""}`.trim()
    : choca.numero
      ? `${choca.tipo ?? ""} ${choca.numero}`.trim()
      : `con CAE ${choca.cae ?? ""}`.trim();
  const donde = choca.pedidoId ? ` en el pedido #${choca.pedidoId}` : "";
  return `La factura ${nombre} de este proveedor ya está cargada${donde}.`;
}
