// lib/reportes-ventas/porOperario.js
//
// LOS TOTALES DE VENTAS POR OPERARIO Y POR TURNO DE CAJA.
//
// El operario es el `operadorId` de la venta: quien estaba con el PIN en el POS,
// que no es lo mismo que el usuario del local (`vendedorId`, la cuenta del
// dispositivo). El turno es el de caja (`turnoId`), de la apertura al cierre.
//
// Cada grupo se resume con `resumirVentas`, la MISMA función del resumen del
// período: así los totales de un operario se calculan igual que los del
// reporte, y la suma de los grupos da el total.
//
// Puro: recibe las ventas ya leídas y los nombres, no consulta nada.

import { resumirVentas } from "./resumenVentas.js";

const SIN_DATO = "sin";

function agrupar(ventas, clave) {
  const grupos = new Map();
  for (const v of ventas) {
    const k = v[clave] ?? SIN_DATO;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(v);
  }
  return grupos;
}

const importes = (r) => ({
  cantidadVentas: r.cantidadVentas,
  totalNeto: r.totalNeto.toFixed(2),
  totalCostos: r.totalCostos.toFixed(2),
  gananciaNeta: r.gananciaNeta.toFixed(2),
});

/**
 * @param ventas las del período, con `operadorId` y `turnoId`
 * @param operadores Map id → nombre
 * @param turnos Map id → { apertura, cierre, operadorId, turnoOperativo? }
 */
export function totalesPorOperarioYTurno(ventas = [], { operadores = new Map(), turnos = new Map() } = {}) {
  const porOperador = [...agrupar(ventas, "operadorId")].map(([id, grupo]) => ({
    operadorId: id === SIN_DATO ? null : id,
    operador: id === SIN_DATO ? "Sin operario" : operadores.get(id) ?? `Operario ${id}`,
    ...importes(resumirVentas(grupo)),
  }));
  const porTurno = [...agrupar(ventas, "turnoId")].map(([id, grupo]) => {
    const t = id === SIN_DATO ? null : turnos.get(id);
    return {
      turnoId: id === SIN_DATO ? null : id,
      apertura: t?.apertura ?? null,
      cierre: t?.cierre ?? null,
      operadorId: t?.operadorId ?? null,
      operador: t?.operadorId ? operadores.get(t.operadorId) ?? null : null,
      // El turno del catálogo del local (mañana, tarde…) que recibió la caja.
      turnoOperativo: t?.turnoOperativo?.nombre ?? null,
      ...importes(resumirVentas(grupo)),
    };
  });
  const porNeto = (a, b) => Number(b.totalNeto) - Number(a.totalNeto);
  return { porOperador: porOperador.sort(porNeto), porTurno: porTurno.sort((a, b) => String(a.apertura ?? "").localeCompare(String(b.apertura ?? ""))) };
}
