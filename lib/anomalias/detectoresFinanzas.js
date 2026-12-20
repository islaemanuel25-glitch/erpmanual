// lib/anomalias/detectoresFinanzas.js
//
// LOS DETECTORES DE ANOMALÍAS DE FINANZAS (2026-12-17, tanda 2). Solo lectura.
//
// Ninguno recalcula por otro camino lo que ya calcula una pantalla:
//   · la diferencia de una caja es la de Turnos y cierres (`resumenDeCaja` sobre
//     `filasDeTurnosYCierres`), y la de una verificación de efectivo la que
//     guardó Tesorería;
//   · lo pagado y el saldo de una compra o de un gasto son `estadoDeCuenta` y
//     `estadoDelGasto`, los de Finanzas;
//   · qué es un movimiento de caja (manual, recaudación, pago) lo dice
//     `clasificarMovimientos` con `vinculosDeMovimientos`;
//   · los cobros de una venta son `tendersParaAgregar`, sobre las ventas
//     comerciales (`whereVentaComercial`);
//   · las entregas sin verificar son las de `leerTesoreria`.
//
// REGLAS DEL NEGOCIO QUE DECIDEN QUÉ NO ES ANOMALÍA (Emanuel, 2026-12-17):
//   · Dos pagos o dos gastos del mismo importe NO son duplicados por eso solo:
//     tienen que ser a la misma compra o al mismo gasto (o el mismo comprobante,
//     o el mismo beneficiario y concepto), en una ventana corta, y ninguno
//     anulado. Si después se anuló uno, queda resuelta.
//   · Un mismo gasto que se repite en días distintos (el sueldo de cada día, un
//     gasto fijo diario) es un pago recurrente, no un duplicado.
//   · Pagar a un proveedor o al depósito no es gasto ni resta del resultado.
//     Un retiro de caja de texto libre no es gasto: es "sin clasificar", y es
//     informativo. Solo un INGRESO manual grande es dinero sin origen.
//   · Cada local paga solo sus compras, gastos, sueldos y deudas; el depósito no
//     paga las de los locales. Un pago hecho desde una ubicación a la deuda de
//     otra ES anomalía, comprobada.

import { anomalia, CLASE, ESTADO_ANOMALIA, FAMILIA, GRAVEDAD } from "./anomalia.js";
import { pesos } from "./formato.js";
import { enElPeriodo, horasEntre, instantesDelPeriodo, ubicacionDe, ubicacionesDelContexto } from "./alcanceDelPeriodo.js";
import { filasDeTurnosYCierres } from "@/lib/turnosYCierres/lecturaTurnosYCierresServer";
import { RESULTADO_CAJA, resumenDeCaja } from "@/lib/turnosYCierres/lecturaTurnosYCierres";
import { ALCANCE } from "@/lib/turnosYCierres/alcance";
import { estadoDeCuenta } from "@/lib/finanzas/pagosProveedores";
import { estadoDelGasto } from "@/lib/finanzas/gastosServer";
import { CLASE_MOVIMIENTO, clasificarMovimientos } from "@/lib/finanzas/movimientosDeCaja";
import { vinculosDeMovimientos } from "@/lib/finanzas/movimientosDeCajaServer";
import { aCentavos, desdeCentavos } from "@/lib/transferencias/agregadosPeriodo";
import { tendersParaAgregar } from "@/lib/pos-ventas/pagos";
import { whereVentaComercial } from "@/lib/ventas/filtroVentaComercial";
import { estadoDelTurno, ESTADO_TURNO } from "@/lib/caja/cierreRelevo";
import { operarioObligatorio } from "@/lib/config/acceso";
import { leerTesoreria } from "@/lib/tesoreria/lecturaTesoreriaServer";
import { ESTADO_ENTREGA } from "@/lib/tesoreria/lecturaTesoreria";
import { ownerLocalIdDePedido } from "@/lib/compras/scope";
import { normalizarTexto } from "@/lib/productos/busquedaFuzzyProducto";

export const TIPO_FINANZAS = Object.freeze({
  CAJA_DIFERENCIA: "caja_diferencia",
  PAGO_DUPLICADO: "pago_duplicado",
  GASTO_DUPLICADO: "gasto_duplicado",
  DINERO_SIN_ORIGEN: "dinero_sin_origen",
  CUENTA_CORRIENTE: "cuenta_corriente_no_cierra",
  COBROS_NO_CIERRAN: "ventas_cobros_no_cierran",
  TESORERIA: "tesoreria_inconsistente",
  INDEPENDENCIA: "independencia_entre_locales",
});

const ahora = () => new Date();
const usuarioId = (id, rol) => (id ? { id, rol } : { sinDato: true, motivo: "El registro no guarda quién lo hizo." });
const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Por clave, en orden; cada uno contra el anterior si cayó dentro de la ventana. */
function paresEnVentana(filas, { clave, instante, ventanaHoras }) {
  const grupos = new Map();
  for (const f of filas) {
    const k = clave(f);
    if (!k) continue;
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(f);
  }
  const pares = [];
  for (const g of grupos.values()) {
    g.sort((a, b) => new Date(instante(a)) - new Date(instante(b)) || a.id - b.id);
    for (let i = 1; i < g.length; i += 1) if (horasEntre(instante(g[i]), instante(g[i - 1])) <= ventanaHoras) pares.push([g[i - 1], g[i]]);
  }
  return pares;
}

// ── CAJA ────────────────────────────────────────────────────────────────────

async function detectarDiferenciasDeCaja(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx);
  const minimo = aCentavos(U.cajaDiferenciaMinima);
  const out = [];
  for (const u of ctx.ubicaciones) {
    // Las cajas del período con TODOS sus hechos, como Turnos y cierres.
    const filas = await filasDeTurnosYCierres(ctx.db, { localId: u.id, fechaInicio: periodo.fechaInicio, fechaFin: periodo.fechaFin, alcance: ALCANCE.LOCAL, identidad: null, conVentasSinCaja: false });
    const porCaja = (xs) => xs.reduce((m, f) => m.set(f.turnoId, [...(m.get(f.turnoId) || []), f]), new Map());
    const [ventas, movs, consumos, arqueos] = [porCaja(filas.ventas), porCaja(filas.movimientos), porCaja(filas.consumos), porCaja(filas.arqueos)];
    for (const caja of filas.cajas) {
      const r = resumenDeCaja({ caja, ventas: ventas.get(caja.id) || [], movimientos: movs.get(caja.id) || [], consumos: consumos.get(caja.id) || [], arqueos: arqueos.get(caja.id) || [] });
      if (![RESULTADO_CAJA.FALTA, RESULTADO_CAJA.SOBRA].includes(r.resultado) || r.diferencia === null || Math.abs(aCentavos(r.diferencia)) < minimo) continue;
      const quien = caja.operadorNombre ?? caja.vendedorNombre ?? null;
      out.push(
        anomalia(
          {
            tipo: TIPO_FINANZAS.CAJA_DIFERENCIA,
            familia: FAMILIA.FINANZAS,
            clase: CLASE.EVENTO,
            estado: ESTADO_ANOMALIA.PENDIENTE,
            comprobada: true,
            ubicacion: ubicacionDe(u),
            fecha: caja.cierre,
            usuario: { id: caja.operadorId ?? caja.vendedorId ?? null, nombre: quien, rol: caja.operadorId ? "operador de la caja" : "cuenta de la caja" },
            esperado: { efectivo: r.efectivo?.teniaQueHaber ?? null },
            registrado: { contado: num(caja.montoRealEfectivo), resultado: r.resultado },
            impacto: r.diferencia,
            evidencia: { cajaId: caja.id, apertura: caja.apertura, cierre: caja.cierre, diferenciaGuardada: r.diferenciaGuardada ?? null, coincideConGuardada: r.coincideConGuardada ?? null },
            origen: { clave: `caja:${caja.id}`, tipo: "cierre de caja", turnoId: caja.id },
            explicacion: `La caja ${caja.id}${quien ? ` de ${quien}` : ""} cerró con ${r.resultado === RESULTADO_CAJA.FALTA ? "faltante" : "sobrante"} de ${pesos(Math.abs(r.diferencia))}: lo contado contra lo que tenía que haber, el mismo número de Turnos y cierres.`,
            correccion: { herramienta: null, texto: "Revisar la caja con consultar_auditoria_caja (correcciones, retiros y arqueos) y hablarlo con quien la cerró. La diferencia es real: no se corrige en el sistema." },
          },
          U
        )
      );
    }
    const verificaciones = await ctx.db.verificacionEfectivo.findMany({
      where: { localId: u.id, estado: "VIGENTE", verificadaEn: { gte: periodo.fechaInicio, lte: periodo.fechaFin } },
      select: { id: true, importeDeclarado: true, importeVerificado: true, diferencia: true, verificadaEn: true, verificadaPorUsuarioId: true, observacion: true },
      orderBy: { id: "asc" },
    });
    for (const v of verificaciones) {
      if (Math.abs(aCentavos(v.diferencia)) < minimo) continue;
      const dif = Number(v.diferencia);
      out.push(
        anomalia(
          {
            tipo: TIPO_FINANZAS.CAJA_DIFERENCIA,
            familia: FAMILIA.FINANZAS,
            clase: CLASE.EVENTO,
            estado: ESTADO_ANOMALIA.PENDIENTE,
            comprobada: true,
            ubicacion: ubicacionDe(u),
            fecha: v.verificadaEn,
            usuario: usuarioId(v.verificadaPorUsuarioId, "verificó el efectivo"),
            esperado: { declarado: Number(v.importeDeclarado) },
            registrado: { verificado: Number(v.importeVerificado) },
            impacto: dif,
            evidencia: { verificacionId: v.id, observacion: v.observacion ?? null },
            origen: { clave: `verificacion:${v.id}`, tipo: "verificación de efectivo", verificacionId: v.id },
            explicacion: `La verificación de efectivo ${v.id} contó ${pesos(Number(v.importeVerificado))} contra ${pesos(Number(v.importeDeclarado))} declarados: ${dif < 0 ? "faltan" : "sobran"} ${pesos(Math.abs(dif))}.`,
            correccion: { herramienta: null, texto: "Revisar las entregas que cubre la verificación en Tesorería. Si la verificación se cargó mal, anularla y verificar de nuevo." },
          },
          U
        )
      );
    }
  }
  return out;
}

// ── PAGOS Y GASTOS DUPLICADOS ───────────────────────────────────────────────

const SELECT_PAGO_PROVEEDOR = Object.freeze({
  id: true,
  cuentaId: true,
  monto: true,
  fecha: true,
  medio: true,
  localOrigenId: true,
  usuarioId: true,
  turnoId: true,
  anuladoEn: true,
  createdAt: true,
  turno: { select: { localId: true } },
  cuenta: { select: { id: true, total: true, anuladaEn: true, localGastoId: true, pedidoProveedorId: true, proveedor: { select: { nombre: true } }, localGasto: { select: { nombre: true } }, pagos: { where: { anuladoEn: null }, select: { id: true, monto: true, anuladoEn: true } } } },
});

const SELECT_PAGO_GASTO = Object.freeze({
  id: true,
  gastoId: true,
  monto: true,
  fecha: true,
  medio: true,
  localOrigenId: true,
  usuarioId: true,
  turnoId: true,
  anuladoEn: true,
  createdAt: true,
  turno: { select: { localId: true } },
  gasto: { select: { id: true, total: true, concepto: true, localId: true, anuladoEn: true, consumoPersonal: { select: { id: true } }, local: { select: { nombre: true } }, pagos: { where: { anuladoEn: null }, select: { id: true, monto: true, anuladoEn: true } } } },
});

/** Los pagos (a proveedor y de gastos) hechos desde las ubicaciones del contexto, en el período y un margen. */
const pagosDelPeriodo = (ctx, margenHoras) =>
  ctx.una(`pagos|${margenHoras}`, async () => {
    const periodo = instantesDelPeriodo(ctx, { margenHoras });
    const where = { localOrigenId: { in: ctx.ubicaciones.map((u) => u.id) }, createdAt: { gte: periodo.piso, lte: periodo.fechaFin } };
    const [proveedor, gasto] = await Promise.all([
      ctx.db.pagoProveedor.findMany({ where, select: SELECT_PAGO_PROVEEDOR, orderBy: { id: "asc" } }),
      ctx.db.pagoGasto.findMany({ where, select: SELECT_PAGO_GASTO, orderBy: { id: "asc" } }),
    ]);
    return { periodo, proveedor, gasto };
  });

/** Las cuentas con un par de pagos duplicados: su sobrepago es de ese incidente, no otro. */
const cuentasConPagoDuplicado = (ctx) =>
  ctx.una("cuentas|pagoDuplicado", async () => {
    const { proveedor } = await pagosDelPeriodo(ctx, ctx.umbrales.pagoDuplicadoHoras);
    return new Set(paresDePagos(proveedor, "cuentaId", ctx.umbrales).map(([, b]) => b.cuentaId));
  });

function paresDePagos(pagos, campo, U) {
  return paresEnVentana(pagos, { clave: (p) => `${p[campo]}|${aCentavos(p.monto)}`, instante: (p) => p.createdAt, ventanaHoras: U.pagoDuplicadoHoras });
}

async function detectarPagosDuplicados(ctx) {
  const U = ctx.umbrales;
  const { periodo, proveedor, gasto } = await pagosDelPeriodo(ctx, U.pagoDuplicadoHoras);
  const ubic = ubicacionesDelContexto(ctx);
  const out = [];
  const armar = ({ original, duplicado, deQue, estadoDeuda, nombre, herramienta, claveDeuda }) => {
    const vivos = [original, duplicado].filter((p) => !p.anuladoEn);
    if (!vivos.length || !enElPeriodo(duplicado.createdAt, periodo)) return;
    const resuelta = vivos.length < 2;
    const monto = Number(duplicado.monto);
    const minutos = Math.round(horasEntre(duplicado.createdAt, original.createdAt) * 60);
    const pagoDeMas = estadoDeuda.saldo < 0;
    out.push(
      anomalia(
        {
          tipo: TIPO_FINANZAS.PAGO_DUPLICADO,
          familia: FAMILIA.FINANZAS,
          clase: CLASE.EVENTO,
          estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          // Comprobado cuando lo pagado ya pasa la deuda: no puede ser una cuota.
          comprobada: !resuelta && pagoDeMas,
          ubicacion: ubicacionDe(ubic.get(duplicado.localOrigenId)),
          fecha: duplicado.createdAt,
          usuario: usuarioId(duplicado.usuarioId, "registró el pago"),
          esperado: { pagos: 1, deuda: estadoDeuda.total },
          registrado: { pagos: 2, pagado: estadoDeuda.pagado, saldo: estadoDeuda.saldo },
          impacto: resuelta ? 0 : monto,
          evidencia: {
            de: deQue,
            pagos: [original, duplicado].map((p) => ({ pagoId: p.id, monto: Number(p.monto), medio: p.medio, registradoEn: p.createdAt, anuladoEn: p.anuladoEn ?? null })),
            minutosEntreLosDos: minutos,
            ...(resuelta ? { impactoBruto: monto, corregidoCon: "la anulación de uno de los dos pagos" } : {}),
          },
          origen: { clave: `${claveDeuda}:${original.id}+${duplicado.id}`, tipo: "pago", pagoId: duplicado.id, pagoOriginalId: original.id },
          explicacion: resuelta
            ? `Dos pagos de ${pesos(monto)} a ${nombre} con ${minutos} min de diferencia; uno ya se anuló.`
            : `Dos pagos de ${pesos(monto)} a ${nombre}, registrados con ${minutos} min de diferencia.${pagoDeMas ? ` Lo pagado (${pesos(estadoDeuda.pagado)}) ya pasa la deuda (${pesos(estadoDeuda.total)}): uno sobra.` : " Pueden ser dos cuotas: si no, uno sobra."}`,
          correccion: resuelta
            ? { herramienta: null, texto: "Nada: uno de los dos pagos ya se anuló." }
            : { herramienta, texto: `Si es el mismo pago cargado dos veces, previsualizar_${herramienta} y ${herramienta} sobre el pago ${duplicado.id}.` },
        },
        U
      )
    );
  };
  for (const [original, duplicado] of paresDePagos(proveedor, "cuentaId", U)) {
    armar({
      original,
      duplicado,
      deQue: { compra: duplicado.cuenta.pedidoProveedorId, cuentaId: duplicado.cuentaId, proveedor: duplicado.cuenta.proveedor?.nombre ?? null },
      estadoDeuda: estadoDeCuenta(duplicado.cuenta),
      nombre: `la compra ${duplicado.cuenta.pedidoProveedorId} de ${duplicado.cuenta.proveedor?.nombre ?? "su proveedor"}`,
      herramienta: "anular_pago_proveedor",
      claveDeuda: "pago-proveedor",
    });
  }
  for (const [original, duplicado] of paresDePagos(gasto, "gastoId", U)) {
    armar({
      original,
      duplicado,
      deQue: { gastoId: duplicado.gastoId, concepto: duplicado.gasto.concepto },
      estadoDeuda: estadoDelGasto(duplicado.gasto),
      nombre: `el gasto ${duplicado.gastoId} (${duplicado.gasto.concepto})`,
      herramienta: "anular_gasto",
      claveDeuda: "pago-gasto",
    });
  }
  return out;
}

/** El día del gasto (`fecha` es `@db.Date`: medianoche UTC del día que se cargó). */
const diaDelGasto = (g) => new Date(g.fecha).toISOString().slice(0, 10);
const diasEntre = (a, b) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/**
 * La serie recurrente alrededor de un día, o null: los días distintos en que
 * está el mismo gasto (sin anulados), a `gastoSerieDiasAlrededor` de ese día,
 * si son al menos `gastoSerieMinima` y el intervalo entre ellos es regular.
 */
function serieAlrededor(grupo, dia, U) {
  const dias = [...new Set(grupo.filter((g) => !g.anuladoEn).map(diaDelGasto))]
    .filter((d) => Math.abs(diasEntre(d, dia)) <= U.gastoSerieDiasAlrededor)
    .sort();
  if (dias.length < U.gastoSerieMinima) return null;
  const saltos = dias.slice(1).map((d, i) => diasEntre(d, dias[i]));
  if (Math.max(...saltos) > U.gastoSerieIntervaloTolerancia * Math.min(...saltos)) return null;
  return { dias, intervaloDias: Math.min(...saltos) };
}

/**
 * LOS PARES DE GASTOS QUE PARECEN EL MISMO GASTO CARGADO DOS VECES (puro).
 *
 * Mismo local, categoría, importe y empleado, y además:
 *   · el mismo comprobante, dentro de `gastoDuplicadoDias`; o
 *   · el mismo beneficiario y concepto, el MISMO DÍA o a menos de
 *     `gastoDuplicadoHoras`. En días distintos es un pago que se repite —el
 *     sueldo de cada día, un gasto fijo diario— y no es anomalía (Emanuel,
 *     2026-12-17: veinte casos así en producción, todos legítimos).
 * Si el par del mismo día cae dentro de una serie recurrente, va con la serie
 * (`serie`): dos sueldos de Adriana el mismo día sí son anomalía, media.
 */
export function paresDeGastosDuplicados(gastos, U) {
  const base = (g) => `${g.localId}|${g.categoriaId}|${aCentavos(g.total)}|${g.empleadoId ?? ""}`;
  const porComprobante = paresEnVentana(gastos, { clave: (g) => (normalizarTexto(g.comprobanteNumero) ? `${base(g)}|c|${normalizarTexto(g.comprobanteNumero)}` : null), instante: (g) => g.createdAt, ventanaHoras: U.gastoDuplicadoDias * 24 });
  const claveDeConcepto = (g) => `${base(g)}|b|${normalizarTexto(g.beneficiario)}|${normalizarTexto(g.concepto)}`;
  const grupos = new Map();
  for (const g of gastos) {
    const k = claveDeConcepto(g);
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(g);
  }
  const pares = new Map();
  for (const grupo of grupos.values()) {
    grupo.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt) || a.id - b.id);
    for (let i = 1; i < grupo.length; i += 1) {
      const [a, b] = [grupo[i - 1], grupo[i]];
      const mismoDia = diaDelGasto(a) === diaDelGasto(b) || horasEntre(b.createdAt, a.createdAt) < U.gastoDuplicadoHoras;
      if (mismoDia) pares.set(`${a.id}+${b.id}`, { a, b, mismoComprobante: false, serie: serieAlrededor(grupo, diaDelGasto(b), U) });
    }
  }
  for (const [a, b] of porComprobante) pares.set(`${a.id}+${b.id}`, { a, b, mismoComprobante: true, serie: null });
  return [...pares.values()];
}

async function detectarGastosDuplicados(ctx) {
  const U = ctx.umbrales;
  // Para ver la serie alrededor del primer día del período hay que leer antes.
  const margenHoras = Math.max(U.gastoDuplicadoDias, U.gastoSerieDiasAlrededor) * 24;
  const periodo = instantesDelPeriodo(ctx, { margenHoras });
  const ubic = ubicacionesDelContexto(ctx);
  const gastos = await ctx.db.gasto.findMany({
    where: { localId: { in: [...ubic.keys()] }, createdAt: { gte: periodo.piso, lte: periodo.fechaFin } },
    select: { id: true, localId: true, categoriaId: true, concepto: true, total: true, fecha: true, beneficiario: true, comprobanteNumero: true, empleadoId: true, creadoPorId: true, anuladoEn: true, createdAt: true, categoria: { select: { nombre: true } } },
    orderBy: { id: "asc" },
  });
  const out = [];
  for (const { a: original, b: duplicado, mismoComprobante, serie } of paresDeGastosDuplicados(gastos, U)) {
    const vivos = [original, duplicado].filter((g) => !g.anuladoEn);
    if (!vivos.length || !enElPeriodo(duplicado.createdAt, periodo)) continue;
    const resuelta = vivos.length < 2;
    const total = Number(duplicado.total);
    const dias = Math.round(horasEntre(duplicado.createdAt, original.createdAt) / 24 * 10) / 10;
    const minutos = Math.round(horasEntre(duplicado.createdAt, original.createdAt) * 60);
    const cuando = mismoComprobante ? `se cargaron con ${dias} días de diferencia` : diaDelGasto(original) === diaDelGasto(duplicado) ? `son del mismo día (${diaDelGasto(duplicado)}), cargados con ${minutos} min de diferencia` : `se cargaron con ${minutos} min de diferencia`;
    const ver = (g) => ({ gastoId: g.id, concepto: g.concepto, beneficiario: g.beneficiario ?? null, comprobante: g.comprobanteNumero ?? null, total: Number(g.total), fecha: g.fecha, cargadoEn: g.createdAt, anuladoEn: g.anuladoEn ?? null });
    out.push(
      anomalia(
        {
          tipo: TIPO_FINANZAS.GASTO_DUPLICADO,
          familia: FAMILIA.FINANZAS,
          clase: CLASE.EVENTO,
          estado: resuelta ? ESTADO_ANOMALIA.RESUELTA : ESTADO_ANOMALIA.PENDIENTE,
          comprobada: !resuelta && mismoComprobante,
          // Dos del mismo día dentro de un pago recurrente: media, a revisar.
          ...(serie ? { gravedad: GRAVEDAD.MEDIA } : {}),
          ubicacion: ubicacionDe(ubic.get(duplicado.localId)),
          fecha: duplicado.createdAt,
          usuario: usuarioId(duplicado.creadoPorId, "cargó el gasto"),
          esperado: { gastos: 1 },
          registrado: { gastos: 2, mismoComprobante, diasEntreLosDos: dias },
          impacto: resuelta ? 0 : total,
          evidencia: { categoria: duplicado.categoria?.nombre ?? null, original: ver(original), duplicado: ver(duplicado), serieRecurrente: serie, ...(resuelta ? { impactoBruto: total, corregidoCon: "la anulación de uno de los dos" } : {}) },
          origen: { clave: `gasto:${original.id}+${duplicado.id}`, tipo: "gasto", gastoId: duplicado.id, gastoOriginalId: original.id },
          explicacion: resuelta
            ? `Los gastos ${original.id} y ${duplicado.id} (${duplicado.concepto}, ${pesos(total)}) eran iguales; uno ya se anuló.`
            : `Los gastos ${original.id} y ${duplicado.id} son iguales —${duplicado.categoria?.nombre ?? "misma categoría"}, ${pesos(total)}, ${mismoComprobante ? `el mismo comprobante ${duplicado.comprobanteNumero}` : `"${duplicado.concepto}"${duplicado.beneficiario ? ` a ${duplicado.beneficiario}` : ""}`}— y ${cuando}.${serie ? ` Es un pago que se repite (${serie.dias.length} días en ${U.gastoSerieDiasAlrededor * 2 + 1}), y ese día está dos veces.` : " El mismo importe solo no alcanza para decir que es duplicado; esto sí lo parece."}`,
          correccion: resuelta
            ? { herramienta: null, texto: "Nada: uno de los dos ya se anuló." }
            : { herramienta: "anular_gasto", texto: `Si es el mismo gasto cargado dos veces, previsualizar_anular_gasto y anular_gasto sobre el ${duplicado.id}.` },
        },
        U
      )
    );
  }
  return out;
}

// ── DINERO SIN ORIGEN ───────────────────────────────────────────────────────

async function detectarDineroSinOrigen(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx);
  const ubic = ubicacionesDelContexto(ctx);
  const movs = await ctx.db.cajaMovimiento.findMany({
    where: { tipo: "INGRESO", monto: { gte: U.dineroSinOrigenMinimo }, createdAt: { gte: periodo.fechaInicio, lte: periodo.fechaFin }, turno: { localId: { in: [...ubic.keys()] } } },
    select: { id: true, turnoId: true, usuarioId: true, tipo: true, monto: true, motivo: true, origen: true, createdAt: true, turno: { select: { localId: true } } },
    orderBy: { id: "asc" },
  });
  if (!movs.length) return [];
  // Solo los manuales: un ingreso que compensa un pago anulado tiene su origen.
  const clasificados = clasificarMovimientos(movs, await vinculosDeMovimientos(ctx.db, movs.map((m) => m.id)));
  return clasificados
    .filter((m) => m.clase === CLASE_MOVIMIENTO.MANUAL)
    .map((m) =>
      anomalia(
        {
          tipo: TIPO_FINANZAS.DINERO_SIN_ORIGEN,
          familia: FAMILIA.FINANZAS,
          clase: CLASE.EVENTO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          ubicacion: ubicacionDe(ubic.get(m.turno.localId)),
          fecha: m.createdAt,
          usuario: usuarioId(m.usuarioId, "cargó el ingreso"),
          esperado: { origenIdentificado: true },
          registrado: { ingresoManual: Number(m.monto), motivo: m.motivo ?? null },
          impacto: Number(m.monto),
          evidencia: { cajaMovimientoId: m.id, turnoId: m.turnoId, motivo: m.motivo ?? null, cargadoDesde: m.origen ?? null },
          origen: { clave: `caja-mov:${m.id}`, tipo: "movimiento de caja", cajaMovimientoId: m.id },
          explicacion: `Entraron ${pesos(Number(m.monto))} a la caja ${m.turnoId} como ingreso manual${m.motivo ? ` ("${m.motivo}")` : " sin motivo"}: no es una venta, ni un cobro, ni la devolución de un pago. El sistema no sabe de dónde salió esa plata.`,
          correccion: { herramienta: null, texto: "Preguntar a quien lo cargó de dónde vino (cambio traído por el dueño, un cobro que no pasó por el POS) y dejarlo anotado. Si fue un error de carga, compensarlo con un retiro." },
        },
        U
      )
    );
}

// ── CUENTA CORRIENTE CON PROVEEDORES ────────────────────────────────────────

async function detectarCuentaCorriente(ctx) {
  const U = ctx.umbrales;
  const ubic = ubicacionesDelContexto(ctx);
  const ids = [...ubic.keys()];
  const cuentas = await ctx.db.cuentaPorPagarProveedor.findMany({
    where: { localGastoId: { in: ids }, anuladaEn: null },
    select: { id: true, total: true, anuladaEn: true, localGastoId: true, createdAt: true, creadoPorId: true, proveedor: { select: { nombre: true } }, pedido: { select: { id: true, estado: true, totalReal: true, fechaRecibido: true } }, pagos: { where: { anuladoEn: null }, select: { id: true, monto: true, anuladoEn: true } } },
    orderBy: { id: "asc" },
  });
  const explicadas = await cuentasConPagoDuplicado(ctx);
  const out = [];
  const armar = ({ clave, ubicacionId, fecha, usuario, esperado, registrado, impacto, evidencia, explicacion, correccion }) =>
    out.push(
      anomalia(
        { tipo: TIPO_FINANZAS.CUENTA_CORRIENTE, familia: FAMILIA.FINANZAS, clase: CLASE.ESTADO, estado: ESTADO_ANOMALIA.PENDIENTE, comprobada: true, ubicacion: ubicacionDe(ubic.get(ubicacionId)), fecha, usuario, esperado, registrado, impacto, evidencia, origen: { clave, tipo: "cuenta por pagar", ...evidencia.ids }, explicacion, correccion },
        U
      )
    );
  for (const c of cuentas) {
    const e = estadoDeCuenta(c);
    const nombre = `la compra ${c.pedido.id} de ${c.proveedor?.nombre ?? "su proveedor"}`;
    // La compra anulada con deuda viva ya es el chequeo compras_anuladas_con_deuda.
    if (c.pedido.estado === "RECIBIDO" && c.pedido.totalReal !== null && aCentavos(c.pedido.totalReal) !== aCentavos(c.total)) {
      const dif = desdeCentavos(aCentavos(c.total) - aCentavos(c.pedido.totalReal));
      armar({
        clave: `cuenta-total:${c.id}`,
        ubicacionId: c.localGastoId,
        fecha: c.pedido.fechaRecibido ?? c.createdAt,
        usuario: usuarioId(c.creadoPorId, "creó la cuenta"),
        esperado: { deuda: Number(c.pedido.totalReal) },
        registrado: { deuda: Number(c.total) },
        impacto: dif,
        evidencia: { ids: { cuentaId: c.id, pedidoId: c.pedido.id }, proveedor: c.proveedor?.nombre ?? null, ...e },
        explicacion: `La deuda de ${nombre} es ${pesos(Number(c.total))}, pero la compra se recibió por ${pesos(Number(c.pedido.totalReal))}: no cierra por ${pesos(dif)}. La cuenta nace con el total recibido; algo la cambió después.`,
        correccion: { herramienta: null, texto: "Revisar la compra y la cuenta en Finanzas → Pagos a proveedores; la deuda tiene que ser lo recibido." },
      });
    }
    // Pagado de más. Si la causa es un pago cargado dos veces, es ese incidente.
    if (e.saldo < 0 && !explicadas.has(c.id)) {
      armar({
        clave: `cuenta-sobrepago:${c.id}`,
        ubicacionId: c.localGastoId,
        fecha: c.createdAt,
        usuario: usuarioId(c.creadoPorId, "creó la cuenta"),
        esperado: { pagadoComoMucho: e.total },
        registrado: { pagado: e.pagado, saldo: e.saldo },
        impacto: -e.saldo,
        evidencia: { ids: { cuentaId: c.id, pedidoId: c.pedido.id }, proveedor: c.proveedor?.nombre ?? null, pagos: c.pagos.filter((p) => !p.anuladoEn).map((p) => ({ pagoId: p.id, monto: Number(p.monto) })) },
        explicacion: `A ${nombre} se le pagó ${pesos(e.pagado)} contra una deuda de ${pesos(e.total)}: ${pesos(-e.saldo)} de más.`,
        correccion: { herramienta: "anular_pago_proveedor", texto: "Ver qué pago sobra y anularlo con previsualizar_anular_pago_proveedor y anular_pago_proveedor, o pedir la nota de crédito al proveedor." },
      });
    }
  }
  // Una compra recibida en el período sin su deuda.
  const periodo = instantesDelPeriodo(ctx);
  const sinCuenta = (
    await ctx.db.pedidoProveedor.findMany({
      where: { estado: "RECIBIDO", fechaRecibido: { gte: periodo.fechaInicio, lte: periodo.fechaFin }, cuentaPorPagar: null, OR: [{ creadoEnLocalId: { in: ids } }, { creadoEnLocalId: null, depositoId: { in: ids } }] },
      select: { id: true, depositoId: true, creadoEnLocalId: true, totalReal: true, fechaRecibido: true, creadoPorId: true, proveedor: { select: { nombre: true } } },
      orderBy: { id: "asc" },
    })
  ).filter((p) => ubic.has(ownerLocalIdDePedido(p)));
  for (const p of sinCuenta) {
    armar({
      clave: `compra-sin-deuda:${p.id}`,
      ubicacionId: ownerLocalIdDePedido(p),
      fecha: p.fechaRecibido,
      usuario: usuarioId(p.creadoPorId, "creó el pedido"),
      esperado: { deuda: num(p.totalReal) },
      registrado: { deuda: null },
      impacto: num(p.totalReal),
      evidencia: { ids: { pedidoId: p.id }, proveedor: p.proveedor?.nombre ?? null },
      explicacion: `La compra ${p.id} de ${p.proveedor?.nombre ?? "su proveedor"} se recibió${p.totalReal === null ? "" : ` por ${pesos(Number(p.totalReal))}`} y no tiene cuenta por pagar: la deuda con el proveedor no la incluye.`,
      correccion: { herramienta: null, texto: "Revisar la compra: al recibirla, la cuenta por pagar nace en la misma transacción. Sin ella, Finanzas no la ve como deuda." },
    });
  }
  return out;
}

// ── VENTAS Y COBROS ─────────────────────────────────────────────────────────

async function detectarCobrosQueNoCierran(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx);
  const ubic = ubicacionesDelContexto(ctx);
  const minimo = aCentavos(U.cobroDiferenciaMinima);
  const ventas = await ctx.db.venta.findMany({
    where: whereVentaComercial({ localId: { in: [...ubic.keys()] }, fecha: { gte: periodo.fechaInicio, lte: periodo.fechaFin } }),
    select: { id: true, numero: true, localId: true, fecha: true, total: true, formaPago: true, esFiado: true, comisionBancaria: true, netoRecibido: true, vendedorId: true, pagos: { select: { medio: true, monto: true, comision: true, neto: true } } },
    orderBy: { id: "asc" },
  });
  const out = [];
  for (const v of ventas) {
    const tenders = tendersParaAgregar(v);
    const cobradoC = tenders.reduce((s, t) => s + aCentavos(t.monto), 0);
    const difC = aCentavos(v.total) - cobradoC;
    if (Math.abs(difC) < Math.max(1, minimo)) continue;
    const dif = desdeCentavos(difC);
    out.push(
      anomalia(
        {
          tipo: TIPO_FINANZAS.COBROS_NO_CIERRAN,
          familia: FAMILIA.FINANZAS,
          clase: CLASE.EVENTO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          comprobada: true,
          ubicacion: ubicacionDe(ubic.get(v.localId)),
          fecha: v.fecha,
          usuario: usuarioId(v.vendedorId, "hizo la venta"),
          esperado: { cobrado: Number(v.total) },
          registrado: { cobrado: desdeCentavos(cobradoC), porMedio: tenders.map((t) => ({ medio: t.medio, monto: t.monto })) },
          impacto: dif,
          evidencia: { ventaId: v.id, numero: v.numero, formaPago: v.formaPago },
          origen: { clave: `venta:${v.id}`, tipo: "venta", ventaId: v.id },
          explicacion: `La venta ${v.numero} es de ${pesos(Number(v.total))} y sus cobros por medio de pago suman ${pesos(desdeCentavos(cobradoC))}: ${pesos(Math.abs(dif))} ${dif > 0 ? "sin cobrar en ningún medio" : "cobrados de más"}. Los reportes por medio de pago y la caja no van a cerrar con las ventas.`,
          correccion: { herramienta: "anular_venta", texto: "Si la venta quedó mal cobrada, previsualizar_anular_venta y anular_venta, y volver a hacerla con los cobros bien." },
        },
        U
      )
    );
  }
  return out;
}

// ── TESORERÍA ───────────────────────────────────────────────────────────────

async function detectarTesoreria(ctx) {
  const U = ctx.umbrales;
  const periodo = instantesDelPeriodo(ctx);
  const ubic = ubicacionesDelContexto(ctx);
  const ids = [...ubic.keys()];
  const out = [];
  const armar = (a) => out.push(anomalia({ tipo: TIPO_FINANZAS.TESORERIA, familia: FAMILIA.FINANZAS, clase: CLASE.ESTADO, estado: ESTADO_ANOMALIA.PENDIENTE, ...a }, U));

  // Cajas abiertas de más, y cajas sin operador donde el local lo exige.
  const abiertas = await ctx.db.turno.findMany({
    where: { localId: { in: ids }, cierre: null, anuladoEn: null },
    select: { id: true, localId: true, apertura: true, cierre: true, cierreEnPreparacionEn: true, anuladoEn: true, operadorId: true, operaLaCuenta: true, vendedorId: true, vendedor: { select: { nombre: true } } },
    orderBy: { id: "asc" },
  });
  const configs = new Map((await ctx.db.configuracionLocal.findMany({ where: { localId: { in: ids } }, select: { localId: true, exigirOperador: true } })).map((c) => [c.localId, c]));
  for (const t of abiertas) {
    const estado = estadoDelTurno(t);
    const horas = Math.round(horasEntre(ahora(), t.apertura));
    if (horas >= U.turnoAbiertoHoras) {
      armar({
        ubicacion: ubicacionDe(ubic.get(t.localId)),
        fecha: t.apertura,
        usuario: usuarioId(t.vendedorId, "abrió la caja"),
        esperado: { abiertaComoMuchoHoras: U.turnoAbiertoHoras },
        registrado: { estado, horasAbierta: horas },
        impacto: null,
        impactoSinDato: "Una caja abierta no tiene diferencia todavía: se conoce al cerrarla.",
        evidencia: { turnoId: t.id, apertura: t.apertura, enCierreDesde: t.cierreEnPreparacionEn ?? null },
        origen: { clave: `turno-abierto:${t.id}`, tipo: "caja", turnoId: t.id },
        explicacion: `La caja ${t.id} está ${estado === ESTADO_TURNO.CIERRE_EN_PREPARACION ? "con el cierre empezado y sin terminar" : "abierta"} hace ${horas} h. Mientras no cierre, su efectivo no se puede verificar ni entra completo a Tesorería.`,
        correccion: { herramienta: null, texto: "Cerrarla desde el POS (o forzar el cierre quien tenga el permiso) y contar el efectivo." },
      });
    }
    if (t.operadorId === null && t.operaLaCuenta !== true && operarioObligatorio(configs.get(t.localId)?.exigirOperador)) {
      armar({
        ubicacion: ubicacionDe(ubic.get(t.localId)),
        fecha: t.apertura,
        usuario: usuarioId(t.vendedorId, "abrió la caja"),
        esperado: { operador: "obligatorio en este local" },
        registrado: { operador: null },
        impacto: null,
        impactoSinDato: "No es plata: es quién responde por ella.",
        evidencia: { turnoId: t.id, cuenta: t.vendedor?.nombre ?? null },
        origen: { clave: `caja-sin-operador:${t.id}`, tipo: "caja", turnoId: t.id },
        explicacion: `La caja ${t.id} está abierta sin operador en un local que lo exige: no se sabe qué persona responde por su efectivo.`,
        correccion: { herramienta: null, texto: "Cerrarla y volver a abrir con el PIN del operador." },
      });
    }
  }

  // Entregas de efectivo sin verificar hace más del umbral: una por local, con todas.
  const limite = ahora().getTime() - U.verificacionPendienteDias * 86_400_000;
  for (const u of ctx.ubicaciones) {
    // Solo las entregas: sin las ventas, que acá no se miran (AUD-53).
    const t = await leerTesoreria(ctx.db, { localId: u.id, fechaInicio: periodo.fechaInicio, fechaFin: periodo.fechaFin, conVentas: false });
    const viejas = (t.entregas || []).filter((e) => e.estadoVerificacion === ESTADO_ENTREGA.PENDIENTE && new Date(e.instante).getTime() < limite);
    if (!viejas.length) continue;
    const totalC = viejas.reduce((s, e) => s + aCentavos(e.montoDeclarado), 0);
    const masVieja = viejas.reduce((a, b) => (new Date(b.instante) < new Date(a.instante) ? b : a));
    const dias = Math.floor(horasEntre(ahora(), masVieja.instante) / 24);
    armar({
      ubicacion: ubicacionDe(u),
      fecha: masVieja.instante,
      esperado: { verificadaAntesDeDias: U.verificacionPendienteDias },
      registrado: { entregasSinVerificar: viejas.length, diasLaMasVieja: dias },
      impacto: desdeCentavos(totalC),
      notaImpacto: "Lo declarado de esas entregas: plata que nadie contó todavía.",
      evidencia: { entregas: viejas.map((e) => ({ cajaMovimientoId: e.cajaMovimientoId, turnoId: e.turnoId, monto: e.montoDeclarado, instante: e.instante })) },
      origen: { clave: `verificacion-pendiente:${u.id}`, tipo: "entregas de efectivo", localId: u.id },
      explicacion: `${viejas.length} entrega(s) de efectivo de ${u.nombre} (${pesos(desdeCentavos(totalC))}) siguen sin verificar en Tesorería; la más vieja, hace ${dias} días.`,
      correccion: { herramienta: null, texto: "Contar ese efectivo y registrar la verificación en Tesorería." },
    });
  }
  return out;
}

// ── INDEPENDENCIA ENTRE LOCALES ─────────────────────────────────────────────

async function detectarIndependencia(ctx) {
  const U = ctx.umbrales;
  const { periodo, proveedor, gasto } = await pagosDelPeriodo(ctx, U.pagoDuplicadoHoras);
  const ubic = ubicacionesDelContexto(ctx);
  const nombres = new Map((await ctx.db.local.findMany({ select: { id: true, nombre: true }, where: { id: { in: [...new Set([...proveedor.map((p) => p.cuenta.localGastoId), ...gasto.map((p) => p.gasto.localId), ...proveedor.map((p) => p.turno?.localId), ...gasto.map((p) => p.turno?.localId)].filter(Boolean))] } } })).map((l) => [l.id, l.nombre]));
  const out = [];
  const revisar = (p, { dueno, deQue, herramienta, clave }) => {
    if (p.anuladoEn || !enElPeriodo(p.createdAt, periodo)) return;
    const cajaDe = p.turno?.localId ?? null;
    const ajeno = dueno !== p.localOrigenId;
    const cajaAjena = cajaDe !== null && cajaDe !== p.localOrigenId;
    if (!ajeno && !cajaAjena) return;
    const desde = nombres.get(p.localOrigenId) ?? ubic.get(p.localOrigenId)?.nombre ?? p.localOrigenId;
    out.push(
      anomalia(
        {
          tipo: TIPO_FINANZAS.INDEPENDENCIA,
          familia: FAMILIA.FINANZAS,
          clase: CLASE.EVENTO,
          estado: ESTADO_ANOMALIA.PENDIENTE,
          comprobada: true,
          ubicacion: ubicacionDe(ubic.get(p.localOrigenId)),
          fecha: p.createdAt,
          usuario: usuarioId(p.usuarioId, "registró el pago"),
          esperado: { pagaLaUbicacion: dueno, desdeSuCaja: true },
          registrado: { pagoDesde: p.localOrigenId, cajaDeLaUbicacion: cajaDe },
          impacto: Number(p.monto),
          evidencia: { pagoId: p.id, de: deQue, dueno: nombres.get(dueno) ?? dueno, pagoDesde: desde, cajaDe: cajaDe === null ? null : nombres.get(cajaDe) ?? cajaDe, medio: p.medio },
          origen: { clave: `${clave}:${p.id}`, tipo: "pago", pagoId: p.id },
          explicacion: ajeno
            ? `${desde} pagó ${pesos(Number(p.monto))} de ${deQue}, que es de ${nombres.get(dueno) ?? `la ubicación ${dueno}`}. Cada local paga solo sus compras, gastos, sueldos y deudas; el depósito no paga las de los locales.`
            : `El pago de ${pesos(Number(p.monto))} de ${deQue} figura hecho por ${desde} pero salió de la caja de ${nombres.get(cajaDe) ?? cajaDe}.`,
          correccion: { herramienta, texto: `Anular el pago con previsualizar_${herramienta} y ${herramienta}, y que lo pague la ubicación que debe, desde su propia caja o cuenta.` },
        },
        U
      )
    );
  };
  for (const p of proveedor) revisar(p, { dueno: p.cuenta.localGastoId, deQue: `la compra ${p.cuenta.pedidoProveedorId} de ${p.cuenta.proveedor?.nombre ?? "su proveedor"}`, herramienta: "anular_pago_proveedor", clave: "pago-proveedor" });
  for (const p of gasto) revisar(p, { dueno: p.gasto.localId, deQue: `el gasto ${p.gastoId} (${p.gasto.concepto})`, herramienta: "anular_gasto", clave: "pago-gasto" });
  return out;
}

const detector = (tipo, descripcion, reutiliza, resuelve, detectar) => ({ tipo, familia: FAMILIA.FINANZAS, descripcion, reutiliza, resuelve, conProductos: false, detectar });

export const DETECTORES_FINANZAS = Object.freeze([
  detector(TIPO_FINANZAS.CAJA_DIFERENCIA, "Diferencias de caja: cajas que cerraron con faltante o sobrante (Turnos y cierres) y verificaciones de efectivo con diferencia (Tesorería), desde el umbral.", "resumenDeCaja sobre filasDeTurnosYCierres, y la diferencia guardada de cada verificación de efectivo.", "consultar_auditoria_caja para ver qué pasó.", detectarDiferenciasDeCaja),
  detector(TIPO_FINANZAS.PAGO_DUPLICADO, "Pagos duplicados: dos pagos del mismo importe a la misma compra o al mismo gasto en una ventana corta, ninguno anulado. El mismo importe a cosas distintas no es duplicado.", "estadoDeCuenta y estadoDelGasto (lo pagado y el saldo de Finanzas).", "anular_pago_proveedor o anular_gasto sobre el que sobra.", detectarPagosDuplicados),
  detector(TIPO_FINANZAS.GASTO_DUPLICADO, "Gastos duplicados: mismo local, categoría e importe, con el mismo comprobante en pocos días, o el mismo beneficiario y concepto el mismo día. En días distintos es un pago que se repite y no cuenta; dos el mismo día dentro de esa serie sí.", "Los gastos de Finanzas.", "anular_gasto sobre el que sobra.", detectarGastosDuplicados),
  detector(TIPO_FINANZAS.DINERO_SIN_ORIGEN, "Dinero sin origen identificable: ingresos manuales a la caja desde el umbral, que no son venta, cobro ni devolución de un pago. Los retiros de texto libre son 'sin clasificar' (informativos), no anomalía.", "clasificarMovimientos con vinculosDeMovimientos (la misma clasificación de Tesorería).", "Preguntar el origen y anotarlo.", detectarDineroSinOrigen),
  detector(TIPO_FINANZAS.CUENTA_CORRIENTE, "Cuenta corriente con proveedores que no cierra: deuda distinta de la compra recibida, pagado más que la deuda (si no lo explica un pago duplicado), o compra recibida sin deuda.", "estadoDeCuenta (Finanzas → Pagos a proveedores) y el total real de la compra.", "Revisar la cuenta; anular_pago_proveedor si sobra un pago.", detectarCuentaCorriente),
  detector(TIPO_FINANZAS.COBROS_NO_CIERRAN, "Ventas cuyos cobros por medio de pago no suman su total: ventas, cobros y medios de pago que no cierran.", "tendersParaAgregar sobre las ventas comerciales (whereVentaComercial), lo mismo que los reportes por medio de pago.", "anular_venta y volver a hacerla.", detectarCobrosQueNoCierran),
  detector(TIPO_FINANZAS.TESORERIA, "Inconsistencias de Tesorería: cajas abiertas más del umbral, cajas sin operador en locales que lo exigen, y entregas de efectivo sin verificar hace más del umbral.", "estadoDelTurno, operarioObligatorio y las entregas de leerTesoreria.", "Cerrar la caja o verificar el efectivo en Tesorería.", detectarTesoreria),
  detector(TIPO_FINANZAS.INDEPENDENCIA, "Incumplimiento de la independencia entre locales: un pago hecho desde una ubicación a la deuda (compra o gasto) de otra, o desde la caja de otra. Error comprobado.", "Los pagos a proveedores y de gastos de Finanzas.", "Anular el pago y que lo pague quien debe.", detectarIndependencia),
]);
