// lib/finanzas/desgloseDelResumenServer.js
//
// EL DESGLOSE DEL RESUMEN FINANCIERO DE UN LOCAL EN UN PERÍODO (2026-12-16).
//
// Lo pide `/api/finanzas/tablero` solo con `desglose=1` —lo usa el MCP; la
// pantalla no lo pide y no cambia—. No recalcula el Resultado: ése sigue siendo
// `resumenDelPeriodo`. Esto agrega tres cosas que el Resumen no abría:
//
//   1. Los GASTOS por tipo (sueldos, consumo del personal, otros), con las
//      mismas condiciones que su total: `gastosEconomicosPorTipo`.
//   2. El FLUJO DE DINERO, informativo y separado del Resultado: pagos a
//      proveedores, compras del local, deuda con proveedores y la caja por clase.
//      Pagar a un proveedor no resta del Resultado: la mercadería ya entra como
//      costo de lo vendido (`resumenDelPeriodo`, `tipoEgreso.js`).
//   3. Lo que FALTA para confiar en el Resultado: ventas sin costo (cuántas,
//      importe y qué productos) y los días del período sin ventas.
//
// ── NADA DOS VECES ─────────────────────────────────────────────────────────
//
// La caja se lee con la clase que ya le puso `clasificarMovimientos` por su
// VÍNCULO (nunca por el texto del motivo), y cada movimiento cae en una sola:
//   · PAGO_PROVEEDOR: ya está en `pagosAProveedores` (es su salida de efectivo);
//     en la caja solo se cuenta como "ya contado".
//   · PAGO_GASTO: ya está en los gastos del Resultado; ídem.
//   · RECAUDACION y CIERRE: la recaudación que se llevan; el cierre no se suma.
//   · MANUAL: ingresos y retiros de "Caja +/−". Un retiro con su tipo de egreso
//     (`CajaMovimiento.tipoEgreso`) se informa con su tipo; sin tipo, "sin
//     clasificar": no se adivina qué fue por el texto.

import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";
import { CLASE_MOVIMIENTO } from "@/lib/finanzas/movimientosDeCaja";
import { estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";
import { gastosEconomicosPorTipo } from "@/lib/finanzas/gastosServer";
import { ETIQUETA_SIN_CLASIFICAR, ETIQUETA_TIPO_EGRESO } from "@/lib/caja/tipoEgreso";
import { fechaArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { sumarDias } from "@/lib/transferencias/periodoDePago";

const sumaDe = (filas, campo) => filas.reduce((acc, f) => acc + aCentavos(f[campo]), 0);

/** La caja del período por clase. Cada movimiento en una sola. */
export function cajaPorClase(clasificados = []) {
  const de = (clase) => clasificados.filter((m) => m.clase === clase);
  const manuales = de(CLASE_MOVIMIENTO.MANUAL);
  const retiros = manuales.filter((m) => m.tipo === "RETIRO");
  const porTipo = new Map();
  for (const m of retiros) {
    const k = m.tipoEgreso ? ETIQUETA_TIPO_EGRESO[m.tipoEgreso] ?? m.tipoEgreso : ETIQUETA_SIN_CLASIFICAR;
    const p = porTipo.get(k) ?? { centavos: 0, cantidad: 0 };
    p.centavos += aCentavos(m.monto);
    p.cantidad += 1;
    porTipo.set(k, p);
  }
  const resumen = (lista) => ({ total: desdeCentavos(sumaDe(lista, "monto")), cantidad: lista.length });
  return {
    ingresosManuales: resumen(manuales.filter((m) => m.tipo === "INGRESO")),
    retirosManuales: {
      ...resumen(retiros),
      porTipo: [...porTipo.entries()].map(([tipo, p]) => ({ tipo, total: desdeCentavos(p.centavos), cantidad: p.cantidad })),
    },
    retirosDeRecaudacion: resumen(de(CLASE_MOVIMIENTO.RECAUDACION)),
    yaContados: {
      fiadosCobradosEnEfectivo: { ...resumen(de(CLASE_MOVIMIENTO.COBRO_FIADO)), estaEn: "las ventas del día en que se fiaron" },
      pagosAProveedoresEnEfectivo: { ...resumen(de(CLASE_MOVIMIENTO.PAGO_PROVEEDOR)), estaEn: "pagosAProveedores" },
      pagosDeGastosEnEfectivo: { ...resumen(de(CLASE_MOVIMIENTO.PAGO_GASTO)), estaEn: "los gastos del Resultado" },
      pagosAnuladosYSuCompensacion: { ...resumen(de(CLASE_MOVIMIENTO.PAGO_ANULADO)), nota: "Se anulan entre sí: no son plata que salió." },
    },
    retirosDeCierre: { cantidad: de(CLASE_MOVIMIENTO.CIERRE).length, nota: "La plata del turno al cerrarlo: no se suma aparte." },
  };
}

/** Los días del rango sin ninguna venta comercial. */
export function diasSinVentas(rango, ventas = []) {
  const conVentas = new Set(ventas.map((v) => fechaArgentinaISO(v.fecha)));
  const sin = [];
  for (let d = rango.desde; d <= rango.hasta; d = sumarDias(d, 1)) if (!conVentas.has(d)) sin.push(d);
  return sin;
}

/**
 * EL DESGLOSE. `ventas` son las mismas del Resumen (comerciales, con `id`,
 * `total` y `costoTotal`); `clasificados`, los movimientos de caja
 * con su clase.
 */
export async function desgloseDelResumen(db, { grupoId, localId, rango, fechaInicio, fechaFin, ventas = [], clasificados = [] }) {
  const [gastosPorTipo, fechas, pagos, cuentasDelPeriodo, cuentasConSaldo] = await Promise.all([
    gastosEconomicosPorTipo(db, { grupoId, localIds: [localId], rango }),
    // La fecha de las MISMAS ventas, por id: el select del Resumen no la trae.
    ventas.length ? db.venta.findMany({ where: { id: { in: ventas.map((v) => v.id) } }, select: { fecha: true } }) : [],
    // Los pagos VIGENTES del período a cuentas de este local, por su fecha.
    db.pagoProveedor.findMany({
      where: { anuladoEn: null, fecha: { gte: fechaInicio, lte: fechaFin }, cuenta: { grupoId, localGastoId: localId } },
      select: { monto: true, medio: true, cajaMovimientoId: true },
    }),
    // Las compras del local: la cuenta nace al confirmar la recepción o al
    // pagar del POS como compra. Las anuladas no son compras.
    db.cuentaPorPagarProveedor.findMany({
      where: { grupoId, localGastoId: localId, anuladaEn: null, createdAt: { gte: fechaInicio, lte: fechaFin } },
      select: { total: true, pedido: { select: { nacidoDeFactura: true } } },
    }),
    // La deuda de HOY con proveedores: no es del período.
    db.cuentaPorPagarProveedor.findMany({
      where: { grupoId, localGastoId: localId, anuladaEn: null },
      select: { total: true, anuladaEn: true, pagos: { where: { anuladoEn: null }, select: { monto: true } } },
    }),
  ]);

  const porMedio = new Map();
  for (const p of pagos) porMedio.set(p.medio, (porMedio.get(p.medio) ?? 0) + aCentavos(p.monto));
  let deudaC = 0;
  let conSaldo = 0;
  for (const c of cuentasConSaldo) {
    const s = aCentavos(estadoDeCuenta(c).saldo);
    if (s > 0) {
      deudaC += s;
      conSaldo += 1;
    }
  }

  // Ventas sin costo: total con costo cero. Qué productos, de sus renglones con costo cero.
  const sinCosto = ventas.filter((v) => aCentavos(v.total) > 0 && aCentavos(v.costoTotal) === 0);
  const renglones = sinCosto.length
    ? await db.ventaDetalle.findMany({
        where: { ventaId: { in: sinCosto.map((v) => v.id) }, precioCosto: 0, esServicio: false },
        select: { productoBaseId: true, nombre: true, subtotal: true },
      })
    : [];
  const productos = new Map();
  for (const r of renglones) {
    const p = productos.get(r.productoBaseId) ?? { productoBaseId: r.productoBaseId, nombre: r.nombre, importe: 0, renglones: 0 };
    p.importe += aCentavos(r.subtotal);
    p.renglones += 1;
    productos.set(r.productoBaseId, p);
  }

  return {
    gastosPorTipo,
    flujoDeDinero: {
      pagosAProveedores: {
        total: desdeCentavos(sumaDe(pagos, "monto")),
        cantidad: pagos.length,
        porMedio: [...porMedio.entries()].map(([medio, c]) => ({ medio, total: desdeCentavos(c) })),
        desdeLaCaja: pagos.filter((p) => p.cajaMovimientoId != null).length,
      },
      comprasDelLocal: {
        total: desdeCentavos(sumaDe(cuentasDelPeriodo, "total")),
        cantidad: cuentasDelPeriodo.length,
        nacidasDeFacturaODelPos: cuentasDelPeriodo.filter((c) => c.pedido?.nacidoDeFactura === true).length,
      },
      deudaConProveedoresHoy: { total: desdeCentavos(deudaC), cuentasConSaldo: conSaldo },
      caja: cajaPorClase(clasificados),
    },
    faltantes: {
      ventasSinCosto: {
        cantidad: sinCosto.length,
        importe: desdeCentavos(sumaDe(sinCosto, "total")),
        productos: [...productos.values()].sort((a, b) => b.importe - a.importe).map((p) => ({ ...p, importe: desdeCentavos(p.importe) })),
      },
      diasSinVentas: diasSinVentas(rango, fechas),
    },
  };
}
