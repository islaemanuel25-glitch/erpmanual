// lib/finanzas/nuevoGasto.js
//
// EL PEDIDO DE "NUEVO GASTO": el cuerpo del POST a `/api/finanzas/gastos` y
// qué le falta para mandarlo.
//
// Salió TAL CUAL de `components/finanzas/gastos/ModalNuevoGasto.jsx` el
// 2026-12-05, cuando el MCP (`registrar_gasto`) pasó a registrar gastos con la
// misma ruta: un módulo "use client" no se puede llamar desde el servidor, y
// armar el cuerpo de otra manera sería una segunda lógica. El modal lo importa
// de acá.

import { medioTocaLaCaja } from "@/lib/finanzas/pagosProveedores";

export const PAGO_AL_CREAR = Object.freeze({ PENDIENTE: "PENDIENTE", AHORA: "AHORA" });

/**
 * EL CUERPO DEL POST, con los campos que acepta la ruta y ninguno más. Sin
 * `localId` —lo pone el servidor— y sin clave del pago inicial.
 */
export function cuerpoDelNuevoGasto(form, clave) {
  const pagaAhora = form.pago === PAGO_AL_CREAR.AHORA;
  const efectivo = medioTocaLaCaja(form.medio);
  return {
    categoriaId: form.categoriaId ? Number(form.categoriaId) : null,
    concepto: form.concepto,
    total: form.total,
    fecha: form.fecha,
    beneficiario: form.beneficiario,
    comprobanteNumero: form.comprobante,
    vencimiento: form.vencimiento || null,
    idempotencyKey: clave,
    pagoInicial: pagaAhora
      ? {
          monto: form.monto,
          medio: form.medio,
          turnoId: efectivo && form.turnoId ? Number(form.turnoId) : null,
          fecha: efectivo ? null : form.fechaPago,
        }
      : null,
  };
}

/** ¿Falta algo para poder mandarlo? El servidor igual lo vuelve a mirar. */
export function faltaAlgoDelNuevoGasto(form) {
  if (!form.categoriaId || !String(form.concepto || "").trim() || !form.total || !form.fecha) return true;
  if (form.pago !== PAGO_AL_CREAR.AHORA) return false;
  return !form.monto || (medioTocaLaCaja(form.medio) && !form.turnoId);
}
