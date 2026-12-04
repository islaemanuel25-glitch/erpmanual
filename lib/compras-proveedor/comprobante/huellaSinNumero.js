// lib/compras-proveedor/comprobante/huellaSinNumero.js
//
// UN COMPROBANTE SIN NÚMERO TAMBIÉN SE RECONOCE, POR SUS DATOS.
//
// ── POR QUÉ HACE FALTA (2026-12-04) ───────────────────────────────────────
//
// `preparar_recepcion_factura` exigía el número del comprobante: sin él no
// había con qué evitar cargarlo dos veces. Pero un remito o una compra sin
// factura fiscal no traen número, y la salida no puede ser inventarle uno —un
// número fiscal falso queda en el comprobante como si lo hubiera impreso el
// proveedor—. Sin número, el comprobante queda con `numero` vacío y se lo
// conoce por el id que le da el ERP.
//
// Lo que se pierde sin número es la defensa contra el duplicado, y la
// herramienta depende de ella más de lo que parece: después de preparar vuelve
// a preguntar por la misma factura para traer cómo quedaron los renglones, y la
// segunda llamada con `resoluciones` también. Sin reconocer el papel, cada
// llamada habría creado otra recepción.
//
// ── QUÉ ENTRA EN LA HUELLA ────────────────────────────────────────────────
//
// El tipo, la fecha, el total y cada renglón —texto, cantidad e importe, en
// orden—, tal como quedan GUARDADOS (`lineasQueSeGuardan`, `textoQueSeGuarda`,
// `subtotalQueSeGuarda`, las mismas que usa `guardarLaLectura` al escribir).
// Así la huella de lo que llega se compara con la de lo que ya está escrito y
// reconoce al papel recién preparado.
//
// Dos compras distintas del mismo proveedor el mismo día no chocan: difieren en
// los renglones o en el total. Lo que choca es el MISMO papel —mismos renglones,
// mismas cantidades, mismos importes, mismo total y misma fecha—.
//
// Solo la usa la ruta del MCP (`comprobantes/desde-datos`). El camino de la foto
// sigue como estaba: un papel sin número entra sin control de duplicado.

import { createHash } from "node:crypto";

import { lineasQueSeGuardan, subtotalQueSeGuarda, textoQueSeGuarda } from "@/lib/compras-proveedor/comprobante/guardarLaLectura";
import { fechaLeidaONull } from "@/lib/compras-proveedor/comprobante/lector/recetaDelProveedor";

const texto = (s) => String(s ?? "").normalize("NFC").trim().replace(/\s+/g, " ").toUpperCase();
const cifra = (v, decimales) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(decimales)));
const dia = (f) => {
  if (!f) return null;
  const d = f instanceof Date ? f : new Date(f);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/**
 * LA HUELLA DE UN COMPROBANTE, de sus datos ya en la forma en que se guardan.
 * Las cifras van con la precisión de sus columnas (cantidad 3 decimales,
 * importes 2), así el número que vuelve de la base da la misma huella.
 *
 * @param {{ tipo, fecha, total, renglones: Array<{ texto, cantidad, subtotal }> }}
 * @returns {string} sha256 en hex
 */
export function huellaDelComprobante({ tipo = null, fecha = null, total = null, renglones = [] } = {}) {
  const forma = {
    tipo: texto(tipo) || null,
    fecha: dia(fecha),
    total: cifra(total, 2),
    renglones: renglones.map((r) => [texto(r.texto), cifra(r.cantidad, 3), cifra(r.subtotal, 2)]),
  };
  return createHash("sha256").update(JSON.stringify(forma)).digest("hex");
}

/** La huella de una lectura que todavía no se guardó, con lo que va a escribir la puerta. */
export function huellaDeLaLectura({ lectura, aGuardar }) {
  return huellaDelComprobante({
    tipo: aGuardar?.tipo ?? null,
    fecha: fechaLeidaONull(aGuardar?.fecha),
    total: aGuardar?.totalLeido ?? null,
    renglones: lineasQueSeGuardan(lectura).map((l) => ({ texto: textoQueSeGuarda(l), cantidad: l.cantidad, subtotal: subtotalQueSeGuarda(l) })),
  });
}

/** La huella de un comprobante ya guardado, con sus renglones en orden. */
export function huellaDeLoGuardado(comprobante) {
  return huellaDelComprobante({
    tipo: comprobante.tipo,
    fecha: comprobante.fecha,
    total: comprobante.totalLeido,
    renglones: [...(comprobante.lineas ?? [])]
      .sort((a, b) => a.orden - b.orden)
      .map((l) => ({ texto: l.textoCrudo, cantidad: l.cantidad, subtotal: l.subtotalImpreso })),
  });
}

/**
 * ¿HAY OTRO COMPROBANTE SIN NÚMERO DE ESTE PROVEEDOR CON LOS MISMOS DATOS?
 *
 * Se buscan solo los candidatos posibles —mismo proveedor, sin número ni CAE,
 * no anulados y con el mismo total— y se compara la huella entera.
 *
 * @returns la fila que choca (con la forma de `comprobanteConLaMismaIdentidad`), o null.
 */
export async function comprobanteConLaMismaHuella(db, { grupoId, proveedorId, lectura, aGuardar, exceptoId = null } = {}) {
  const total = cifra(aGuardar?.totalLeido, 2);
  if (total === null) return null;
  const huella = huellaDeLaLectura({ lectura, aGuardar });
  const candidatos = await db.comprobanteProveedor.findMany({
    where: {
      grupoId,
      proveedorId,
      numero: null,
      cae: null,
      estado: { not: "ANULADO" },
      totalLeido: total,
      ...(exceptoId ? { id: { not: exceptoId } } : {}),
    },
    select: {
      id: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, estado: true, pedidoId: true, cae: true,
      fecha: true, totalLeido: true,
      lineas: { select: { orden: true, textoCrudo: true, cantidad: true, subtotalImpreso: true } },
    },
    orderBy: { id: "asc" },
  });
  const igual = candidatos.find((c) => huellaDeLoGuardado(c) === huella);
  if (!igual) return null;
  const { lineas, fecha, totalLeido, ...fila } = igual;
  return { ...fila, sinNumero: true };
}
