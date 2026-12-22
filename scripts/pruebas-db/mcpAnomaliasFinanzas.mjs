// LAS ANOMALÍAS DE COMPRAS, TRANSFERENCIAS Y FINANZAS DESDE EL CHAT, CONTRA
// POSTGRES (2026-12-17, tanda 2).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpAnomaliasFinanzas
//
// Por `/api/mcp`, como el chat: consultar_anomalias_operativas y
// ejecutar_chequeos_salud. Un positivo y un negativo por detector, sembrados con
// la forma que escribe la app (la línea de transferencia con su presentación
// congelada, como `pagoADeposito.mjs`; el pago y el gasto como
// `mcpResumenFinanciero.mjs`; la entrega de efectivo como el cierre de caja, por
// `retiroCierreMovimientoId`; el stock con su origen declarado, como cada ruta).
//
// Los negativos que pidió Emanuel, uno por uno:
//   · dos compras legítimas del mismo importe al mismo proveedor el mismo día;
//   · tres transferencias el mismo día al mismo local;
//   · una transferencia "Enviada" de Mini el 7 hace días;
//   · un pago a proveedor que no resta del resultado.
//
// Y además: ids estables entre dos llamadas; un usuario de un local no ve otro;
// uno sin permiso de finanzas no ve esas familias; nada escribe; los 28
// chequeos de antes devuelven lo mismo; y el tiempo de ejecutar_chequeos_salud.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
// Antes de importar la app: cuántas veces corre la cuenta de los detectores se
// cuenta exacto (el contexto que arma al empezar, sincrónico y uno por cuenta).
const { contadorDeLlamadas } = await import("./lib/contadorDeLlamadas.mjs");
const llamadas = await contadorDeLlamadas();
const calculos = () => llamadas.contar("lib/anomalias/contexto.js", "contextoDeAnomalias");
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-anomalias-finanzas-0123456789abcdef";
process.env.MCP_HABILITADO = "1";

const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { AR } = await import("./lib/libroEnElTiempo.mjs");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const { hoyArgentinaISO } = await import("../../lib/fechas/rangoArgentina.js");
const { sumarDias } = await import("../../lib/transferencias/periodoDePago.js");
const { presentacionParaGuardar } = await import("../../lib/transferencias/costoTransferencia.js");
const { CHEQUEOS, ejecutarChequeos } = await import("../../lib/diagnostico/chequeosDeSalud.js");
const { TIPO_COMPRAS } = await import("../../lib/anomalias/detectoresCompras.js");
const { TIPO_FINANZAS } = await import("../../lib/anomalias/detectoresFinanzas.js");
const { CERTEZA, FAMILIA } = await import("../../lib/anomalias/anomalia.js");

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const marca = `ci-anfin-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca });
const HOY = hoyArgentinaISO();
const D = (n) => sumarDias(HOY, n);
/** Un instante de un día de Argentina. */
const en = (dia, hora = "12:00") => new Date(`${dia}T${hora}:00.000-03:00`);
const hace = (horas) => new Date(Date.now() - horas * 3_600_000);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

/** Las filas de TODAS las tablas por su contenido: una lectura no puede cambiar ninguna. */
async function huella() {
  const tablas = await c.$queryRaw`SELECT table_name AS "t" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name NOT IN ('McpLlamada', '_prisma_migrations') ORDER BY 1`;
  const r = {};
  for (const { t } of tablas) {
    const [{ h }] = await c.$queryRawUnsafe(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS "h" FROM "${t}" x`);
    r[t] = h;
  }
  return r;
}

try {
  seccion("Siembra");
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_|_contra_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `DEPOSITO ${marca}`, es_deposito: true } });
  const norte = await c.local.create({ data: { nombre: `Local norte ${marca}`, es_deposito: false } });
  const casiano = await c.local.create({ data: { nombre: `Casiano casas ${marca}`, es_deposito: false } });
  // La opción del local, como la deja la migración en producción: el nombre ya no cuenta.
  const mini = await c.local.create({ data: { nombre: `Mini el 7 ${marca}`, es_deposito: false, noConfirmaRecepcion: true } });
  // Y uno que se llama como el otro que no confirma, sin la opción: confirma.
  const ayala = await c.local.create({ data: { nombre: `Minimarket ayala ${marca}`, es_deposito: false } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: ayala.id } });
  await c.configuracionLocal.create({ data: { localId: ayala.id, exigirOperador: false } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [norte, casiano, mini]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  // Norte exige operador (como casi todos); Casiano y Mini no.
  for (const [l, exigirOperador] of [[dep, false], [norte, true], [casiano, false], [mini, false]]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-local`, permisos: ["stock.ver", "compras.ver", "transferencias.ver", "finanzas.ver"] } });
  const rolStock = await c.rol.create({ data: { nombre: `${marca}-stock`, permisos: ["stock.ver"] } });
  const usuario = (n, rol, localId) => c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId: rol.id, localId, activo: true } });
  const uAdmin = await usuario("adm", rolTodo, null);
  const uNorte = await usuario("norte", rolLocal, norte.id);
  const uStock = await usuario("stock", rolStock, norte.id);
  const prov = await c.proveedor.create({ data: { nombre: `DISTRIBUIDORA SUR ${marca}` } });

  // ── Productos: un cajón de 8 (el de pagoADeposito) y una yerba por unidad ──
  const CAJON = 23333.33;
  const base = (nombre, unidad, factor, costo) =>
    c.productoBase.create({ data: { grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${nombre} ${marca}`, unidad_medida: unidad, factor_pack: factor, precio_costo: costo, precio_venta: costo * 1.5, margen: null, redondeo_100: false, activo: true } });
  const gaseosa = await base("GASEOSA", "cajon", 8, CAJON);
  const yerba = await base("YERBA", "unidad", null, 5000);
  const presentacion = presentacionParaGuardar(gaseosa, "mcpAnomaliasFinanzas");
  const PL = {};
  for (const l of [dep, norte, casiano, mini, ayala]) {
    PL[l.id] = {
      gaseosa: await c.productoLocal.create({ data: { localId: l.id, baseId: gaseosa.id, activo: true } }),
      yerba: await c.productoLocal.create({ data: { localId: l.id, baseId: yerba.id, activo: true } }),
    };
  }
  const stYerba = await c.stockLocal.create({ data: { localId: norte.id, productoId: PL[norte.id].yerba.id, cantidad: 0 } });
  const stGaseosa = await c.stockLocal.create({ data: { localId: norte.id, productoId: PL[norte.id].gaseosa.id, cantidad: 0 } });
  // En producción los locales, sus productos y el libro de costos tienen meses
  // de historia; acá nacieron hace un segundo, y un período que el libro no
  // cubre no se valoriza (los detectores del libro no lo miran). Como
  // mcpAnomaliasOperativas.mjs, lo escrito hasta acá en los libros pasa a 41
  // días atrás —solo en esta copia, que se tira—; lo que sigue ocurre hoy.
  const cero = AR(`${D(-41)} 09:00:00`);
  for (const t of ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"]) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    await c.$executeRawUnsafe(`UPDATE "${t}" SET "instante" = (${cero})::timestamp(3), "dia" = "libro_stock_dia"((${cero})::timestamp(3))`);
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }

  // ── Transferencias del depósito, con la línea que deja el envío ───────────
  const T = {};
  async function transferencia(clave, { destino, cajones, estado, envio, recibido = null, recepcion = null, actualizada = undefined }) {
    const cancelada = estado === "Cancelada" ? { canceladaEn: envio, canceladaPorId: uAdmin.id, motivoCancelacion: "cargada dos veces" } : {};
    T[clave] = await c.transferencia.create({
      data: {
        origenId: dep.id,
        destinoId: destino.id,
        estado,
        fechaEnvio: envio,
        fechaRecepcion: recepcion,
        creadaPor: uAdmin.id,
        createdAt: envio,
        ...(actualizada ? { updatedAt: actualizada } : {}),
        ...cancelada,
        detalle: {
          create: [{ productoId: PL[destino.id].gaseosa.id, cantidad: cajones * 8, recibido, precioCosto: CAJON, unidadEnviada: "UNIDAD", presentacionEnvio: "CAJON", cantidadPresentada: cajones, factorPresentacion: 8, sueltasEnviadas: 0, ...presentacion, ...(recibido !== null ? { fechaRecepcion: actualizada ?? recepcion ?? envio } : {}) }],
        },
      },
    });
  }
  // La misma transferencia cargada dos veces, una hora y media después.
  await transferencia("dup1", { destino: norte, cajones: 4, estado: "Recibida", envio: en(D(-2), "10:00"), recibido: 4, recepcion: en(D(-2), "18:00") });
  await transferencia("dup2", { destino: norte, cajones: 4, estado: "Recibida", envio: en(D(-2), "11:30"), recibido: 4, recepcion: en(D(-2), "18:00") });
  // Tres transferencias el mismo día al mismo local: lo normal.
  await transferencia("dia1", { destino: casiano, cajones: 4, estado: "Recibida", envio: en(D(-1), "09:00"), recibido: 4, recepcion: en(D(-1), "19:00") });
  await transferencia("dia2", { destino: casiano, cajones: 2, estado: "Recibida", envio: en(D(-1), "13:00"), recibido: 2, recepcion: en(D(-1), "19:00") });
  await transferencia("dia3", { destino: casiano, cajones: 6, estado: "Recibida", envio: en(D(-1), "17:00"), recibido: 6, recepcion: en(D(-1), "19:00") });
  // Un duplicado que ya se canceló: el mismo incidente, resuelto.
  await transferencia("canc1", { destino: casiano, cajones: 3, estado: "Recibida", envio: en(D(-3), "10:00"), recibido: 3, recepcion: en(D(-3), "18:00") });
  await transferencia("canc2", { destino: casiano, cajones: 3, estado: "Cancelada", envio: en(D(-3), "10:30") });
  // Mini el 7 no confirma recepciones: "Enviada" hace cinco días es lo normal.
  await transferencia("mini", { destino: mini, cajones: 5, estado: "Enviada", envio: en(D(-5), "10:00") });
  // El que se llama "Minimarket ayala" sin la opción: la misma, ahí, es pendiente vieja.
  await transferencia("ayala", { destino: ayala, cajones: 5, estado: "Enviada", envio: en(D(-5), "10:00") });
  // Norte sí confirma: la misma, ahí, es pendiente vieja. Una de hoy, no.
  await transferencia("pendiente", { destino: norte, cajones: 5, estado: "Enviada", envio: en(D(-5), "10:00") });
  await transferencia("reciente", { destino: norte, cajones: 1, estado: "Enviada", envio: hace(5) });
  // Recepción empezada con un cajón de menos y sin tocar hace dos días.
  await transferencia("dif", { destino: norte, cajones: 7, estado: "Recibiendo", envio: en(D(-4), "10:00"), recibido: 6, actualizada: hace(48) });
  // La misma forma, pero se está contando ahora.
  await transferencia("difAhora", { destino: norte, cajones: 2, estado: "Recibiendo", envio: en(D(-4), "11:00"), recibido: 1, actualizada: new Date() });
  // Una diferencia ya cerrada en la recepción: el local paga lo recibido.
  await transferencia("difCerrada", { destino: norte, cajones: 6, estado: "Recibida", envio: en(D(-3), "09:00"), recibido: 5, recepcion: en(D(-3), "17:00") });
  ok("transferencias sembradas", Object.keys(T).length === 14);

  // ── Compras de Norte, cada una con su deuda (como la recepción) ───────────
  const P = {};
  async function compra(clave, { producto, cantidad, total, recibido, comprobante = null, deuda = total }) {
    const pl = PL[norte.id][producto];
    P[clave] = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: norte.id, creadoEnLocalId: norte.id, proveedorId: prov.id, estado: "RECIBIDO", fechaRecibido: recibido, totalReal: total, creadoPorId: uNorte.id, createdAt: recibido,
        nroFactura: comprobante ? `${comprobante.pv}-${comprobante.numero}` : null,
        detalles: { create: [{ productoLocalId: pl.id, cantidad, unidad: "UNIDAD", cantidadRecibida: cantidad, precioCosto: total / cantidad }] },
      },
    });
    if (comprobante) {
      await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: prov.id, pedidoId: P[clave].id, localOperativoId: norte.id, usuarioId: uNorte.id, tipo: "FA", puntoVenta: comprobante.pv, numero: comprobante.numero, estado: "CIERRA", totalLeido: total, createdAt: recibido } });
    }
    if (deuda !== null) {
      P[clave].cuenta = await c.cuentaPorPagarProveedor.create({ data: { grupoId: grupo.id, pedidoProveedorId: P[clave].id, proveedorId: prov.id, localGastoId: norte.id, total: deuda, creadoPorId: uNorte.id, createdAt: recibido } });
    }
  }
  // Dos compras legítimas del mismo importe, al mismo proveedor, el mismo día.
  await compra("legit1", { producto: "yerba", cantidad: 10, total: 50000, recibido: en(D(-2), "09:00"), comprobante: { pv: "0001", numero: "00000100" } });
  await compra("legit2", { producto: "gaseosa", cantidad: 2, total: 50000, recibido: en(D(-2), "15:00"), comprobante: { pv: "0001", numero: "00000101" } });
  // El mismo papel recibido dos veces (escrito distinto: la base lo deja pasar, la identidad no).
  await compra("papelA", { producto: "yerba", cantidad: 7, total: 35000, recibido: en(D(-1), "10:00"), comprobante: { pv: "0002", numero: "00000555" } });
  await compra("papelB", { producto: "gaseosa", cantidad: 1, total: 35000, recibido: en(D(-1), "12:00"), comprobante: { pv: "2", numero: "555" } });
  // Los mismos renglones recibidos dos veces en 40 minutos, sin papel.
  await compra("renglonA", { producto: "gaseosa", cantidad: 3, total: 70000, recibido: en(D(-4), "10:00") });
  await compra("renglonB", { producto: "gaseosa", cantidad: 3, total: 70000, recibido: en(D(-4), "10:40") });
  // Una sin deuda y una con la deuda distinta de lo recibido.
  await compra("sinDeuda", { producto: "yerba", cantidad: 1, total: 5000, recibido: en(D(-3), "11:00"), deuda: null });
  await compra("deudaMal", { producto: "yerba", cantidad: 2, total: 10000, recibido: en(D(-3), "12:00"), deuda: 12000 });
  // Papeles sueltos: uno que no cierra y uno sin número ni total impreso.
  const papelQueDifiere = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: prov.id, localOperativoId: norte.id, usuarioId: uNorte.id, tipo: "FA", puntoVenta: "0005", numero: "00000777", estado: "DIFIERE", totalLeido: 100000, diferenciaCentavos: 150000, createdAt: en(D(-2), "16:00") } });
  // Un remito sin total impreso, leído entero: su renglón con cantidad, precio e importe.
  const papelSinTotal = await c.comprobanteProveedor.create({
    data: {
      grupoId: grupo.id, proveedorId: prov.id, localOperativoId: norte.id, usuarioId: uNorte.id, estado: "SIN_TOTAL", lineasEnElPapel: 1, lineasTranscriptas: 1, createdAt: en(D(-2), "16:30"),
      lineas: { create: [{ orden: 1, textoCrudo: "YERBA 1KG", cantidad: 2, netoUnitario: 5000, subtotalImpreso: 10000, costoFinalRenglon: 5000 }] },
    },
  });

  // ── Pagos a proveedores ────────────────────────────────────────────────────
  let k = 0;
  const pagar = (cuenta, monto, cuando, localOrigenId = norte.id) =>
    c.pagoProveedor.create({ data: { cuentaId: cuenta.id, monto, fecha: cuando, medio: "TRANSFERENCIA", localOrigenId, usuarioId: uNorte.id, idempotencyKey: `${marca}-pp-${(k += 1)}`, createdAt: cuando } });
  // Las dos compras del mismo importe, pagadas en el mismo minuto: no es duplicado.
  const pagosLegitimos = [await pagar(P.legit1.cuenta, 50000, en(D(-2), "16:00")), await pagar(P.legit2.cuenta, 50000, en(D(-2), "16:00"))];
  // La misma compra pagada dos veces en cinco minutos: lo pagado pasa la deuda.
  const pagoDup1 = await pagar(P.papelA.cuenta, 35000, en(D(-1), "16:00"));
  const pagoDup2 = await pagar(P.papelA.cuenta, 35000, en(D(-1), "16:05"));
  // Pagada de más en dos días distintos: sobrepago sin duplicado.
  await pagar(P.renglonA.cuenta, 40000, en(D(-4), "12:00"));
  await pagar(P.renglonA.cuenta, 40000, en(D(-2), "12:00"));
  // Casiano paga una deuda de Norte.
  const pagoAjeno = await pagar(P.renglonB.cuenta, 10000, en(D(-1), "11:00"), casiano.id);

  // ── Gastos ────────────────────────────────────────────────────────────────
  const cat = await c.categoriaGasto.create({ data: { nombre: `${marca}-Servicios`, orden: 97 } });
  const gastar = (localId, concepto, total, cuando, extra = {}) =>
    c.gasto.create({ data: { grupoId: grupo.id, localId, categoriaId: cat.id, concepto, total, fecha: new Date(`${cuando.toISOString().slice(0, 10)}T12:00:00Z`), creadoPorId: uNorte.id, idempotencyKey: `${marca}-g-${(k += 1)}`, createdAt: cuando, ...extra } });
  // El mismo comprobante cargado dos veces, un día después.
  const gastoA = await gastar(norte.id, "Luz", 30000, en(D(-3), "10:00"), { comprobanteNumero: "0001-123", beneficiario: "EDENOR" });
  const gastoB = await gastar(norte.id, "Luz del mes", 30000, en(D(-2), "10:00"), { comprobanteNumero: "0001-123", beneficiario: "Edenor" });
  // El mismo importe, cosas distintas.
  await gastar(norte.id, "Limpieza", 30000, en(D(-1), "10:00"), { beneficiario: "Juan" });
  await gastar(norte.id, "Fletes", 30000, en(D(-1), "10:00"), { beneficiario: "Pedro" });
  // Un gasto pagado dos veces en media hora.
  const alquiler = await gastar(norte.id, "Alquiler", 100000, en(D(-1), "09:00"));
  const pagarGasto = (gasto, monto, cuando) =>
    c.pagoGasto.create({ data: { gastoId: gasto.id, monto, fecha: cuando, medio: "TRANSFERENCIA", localOrigenId: gasto.localId, usuarioId: uNorte.id, idempotencyKey: `${marca}-pg-${(k += 1)}`, createdAt: cuando } });
  await pagarGasto(alquiler, 100000, en(D(-1), "10:00"));
  await pagarGasto(alquiler, 100000, en(D(-1), "10:30"));
  // Pagos que se repiten, en Casiano, con la forma de producción: el sueldo
  // diario de Adriana (concepto de conceptoDeSueldo, con su empleado) y "Otros"
  // de $16.000 uno por día. Ninguno es duplicado. Sí lo son: dos sueldos de
  // Adriana el mismo día, y dos "Otros" de $20.000 con 20 minutos.
  const catSueldos = await c.categoriaGasto.create({ data: { nombre: `${marca}-Sueldos`, orden: 98 } });
  const catOtros = await c.categoriaGasto.create({ data: { nombre: `${marca}-Otros`, orden: 99 } });
  const adriana = await c.empleado.create({ data: { nombre: "Adriana", localId: casiano.id } });
  const sueldoAdriana = (dia, hora) =>
    gastar(casiano.id, "Sueldo · Adriana", 35000, en(dia, hora), { categoriaId: catSueldos.id, empleadoId: adriana.id, modalidadSueldo: "SUELDO" });
  const serieAdriana = [];
  for (const n of [-6, -5, -4, -3, -2, -1]) serieAdriana.push(await sueldoAdriana(D(n), "09:00"));
  const adrianaOtraVez = await sueldoAdriana(D(-3), "18:00");
  for (const n of [-5, -4, -3]) await gastar(casiano.id, "Otros", 16000, en(D(n), "12:00"), { categoriaId: catOtros.id });
  const otrosA = await gastar(casiano.id, "Otros", 20000, en(D(-2), "11:00"), { categoriaId: catOtros.id });
  const otrosB = await gastar(casiano.id, "Otros", 20000, en(D(-2), "11:20"), { categoriaId: catOtros.id });

  // ── Cajas ─────────────────────────────────────────────────────────────────
  /** Una caja cerrada como la deja el cierre: lo contado, la diferencia y el retiro que se llevó la plata. */
  async function cajaCerrada(local, dia, { fondo, contado }) {
    const t = await c.turno.create({ data: { localId: local.id, vendedorId: uAdmin.id, montoInicial: fondo, fondoRecibidoApertura: fondo, apertura: en(dia, "08:00"), createdAt: en(dia, "08:00") } });
    const retiro = await c.cajaMovimiento.create({ data: { turnoId: t.id, usuarioId: uAdmin.id, tipo: "RETIRO", monto: contado, motivo: "Retiro de cierre", createdAt: en(dia, "20:00") } });
    const cerrada = await c.turno.update({
      where: { id: t.id },
      data: { cierre: en(dia, "20:00"), cerradoPorId: uAdmin.id, montoEsperadoEfectivo: fondo, montoRealEfectivo: contado, diferenciaEfectivo: contado - fondo, totalVentasEfectivo: 0, totalVentasDigital: 0, cantidadVentas: 0, efectivoRetiradoCierre: contado, fondoDejadoCierre: 0, retiroCierreMovimientoId: retiro.id },
    });
    return { ...cerrada, retiro };
  }
  // La de Norte con faltante queda además con su entrega sin verificar (cinco días).
  const cajaFalta = await cajaCerrada(norte, D(-5), { fondo: 10000, contado: 5000 });
  const cajaVerificada = await cajaCerrada(norte, D(-2), { fondo: 20000, contado: 20000 });
  const cajaJusta = await cajaCerrada(casiano, D(-1), { fondo: 10000, contado: 10000 });
  const cajaChica = await cajaCerrada(casiano, D(-2), { fondo: 10000, contado: 9500 });
  // Una caja abierta hace tres días, sin operador, en Norte (que lo exige).
  const cajaVieja = await c.turno.create({ data: { localId: norte.id, vendedorId: uAdmin.id, montoInicial: 0, apertura: en(D(-3), "08:00"), createdAt: en(D(-3), "08:00") } });
  // Una abierta hace dos horas en Casiano, que no lo exige.
  const cajaNueva = await c.turno.create({ data: { localId: casiano.id, vendedorId: uAdmin.id, montoInicial: 0, apertura: hace(2), createdAt: hace(2) } });
  const mov = (turno, tipo, monto, motivo, cuando) => c.cajaMovimiento.create({ data: { turnoId: turno.id, usuarioId: uAdmin.id, tipo, monto, motivo, createdAt: cuando } });
  const ingresoGrande = await mov(cajaVieja, "INGRESO", 80000, "aporte", en(D(-2), "11:00"));
  await mov(cajaVieja, "RETIRO", 90000, "varios", en(D(-2), "12:00"));
  await mov(cajaVieja, "INGRESO", 1000, "cambio", en(D(-2), "13:00"));
  // Verificaciones de efectivo, como las escribe la acción: el padre y la
  // entrega que cubre, en una transacción. Una con faltante, una justa.
  const verificar = (caja, verificado, cuando) =>
    c.$transaction(async (tx) => {
      const declarado = Number(caja.retiro.monto);
      const v = await tx.verificacionEfectivo.create({ data: { localId: caja.localId, importeDeclarado: declarado, importeVerificado: verificado, diferencia: verificado - declarado, verificadaPorUsuarioId: uAdmin.id, verificadaEn: cuando, createdAt: cuando, idempotencyKey: `${marca}-v-${(k += 1)}` } });
      await tx.verificacionEfectivoEntrega.create({ data: { verificacionEfectivoId: v.id, cajaMovimientoId: caja.retiro.id, montoDeclaradoSnapshot: declarado, localIdSnapshot: caja.localId, turnoIdSnapshot: caja.id, claseSnapshot: "CIERRE", instanteEntregaSnapshot: caja.retiro.createdAt } });
      return v;
    });
  const verifFalta = await verificar(cajaVerificada, 17000, en(D(-1), "18:00"));
  const verifJusta = await verificar(cajaJusta, 10000, en(D(-1), "21:00"));

  // ── Ventas de Norte ───────────────────────────────────────────────────────
  const vender = (numero, total, pagos) =>
    c.venta.create({ data: { localId: norte.id, vendedorId: uAdmin.id, numero, fecha: en(D(-1), "15:00"), subtotal: total, total, netoRecibido: total, formaPago: pagos.length > 1 ? "MIXTO" : "EFECTIVO", ...(pagos.length ? { pagos: { create: pagos.map(([medio, monto]) => ({ medio, monto, neto: monto })) } } : {}) } });
  const ventaMal = await vender(900001, 10000, [["EFECTIVO", 6000], ["MERCADOPAGO", 3000]]);
  const ventaBien = await vender(900002, 5000, [["EFECTIVO", 2000], ["MERCADOPAGO", 3000]]);
  const ventaVieja = await vender(900003, 2000, []);

  // ── Stock de Norte, con su origen declarado como lo hace cada ruta ───────
  const mover = (st, delta, origen, referencia) =>
    c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen, referencia });
      await tx.stockLocal.update({ where: { id: st.id }, data: { cantidad: { increment: delta } } });
    });
  await mover(stYerba, 10, ORIGEN_STOCK.COMPRA_PROVEEDOR, String(P.legit1.id));
  // La recepción del papel A aplicada dos veces, en dos escrituras.
  await mover(stYerba, 7, ORIGEN_STOCK.COMPRA_PROVEEDOR, String(P.papelA.id));
  // El detector toma como la misma escritura dos movimientos a menos de un
  // segundo: la segunda se escribe cuando el reloj de Postgres, el mismo que
  // pone el instante del libro, ya pasó un segundo desde la primera. Antes
  // era una pausa fija de 1,5 s.
  const primera = await c.movimientoStock.findFirst({ where: { stockLocalId: stYerba.id }, orderBy: { id: "desc" }, select: { instante: true } });
  for (;;) {
    const [{ paso }] = await c.$queryRaw`SELECT (now() AT TIME ZONE 'UTC') >= ${primera.instante}::timestamp + interval '1 second' AS paso`;
    if (paso) break;
    await esperar(50);
  }
  await mover(stYerba, 7, ORIGEN_STOCK.COMPRA_PROVEEDOR, String(P.papelA.id));
  // Una recepción de transferencia que nombra una transferencia que no existe.
  const inexistente = (await c.transferencia.aggregate({ _max: { id: true } }))._max.id + 100000;
  await mover(stGaseosa, 8, ORIGEN_STOCK.TRANSFERENCIA_RECEPCION, String(inexistente));
  // Y una que sí existe.
  await mover(stGaseosa, 32, ORIGEN_STOCK.TRANSFERENCIA_RECEPCION, String(T.dup1.id));
  // AUD-01: correcciones de venta que nombran a la VENTA y no a un
  // VentaCorreccion, como las quince del 2210 del 2026-11-16. Una venta que
  // contiene la yerba, una que no (ventaBien no tiene líneas) y un id que no es
  // ni corrección ni venta.
  const ventaConYerba = await c.venta.create({
    data: {
      localId: norte.id, vendedorId: uAdmin.id, numero: 900004, fecha: en(D(-1), "16:00"), subtotal: 7500, total: 7500, netoRecibido: 7500, formaPago: "EFECTIVO",
      pagos: { create: [{ medio: "EFECTIVO", monto: 7500, neto: 7500 }] },
      detalles: { create: [{ productoBaseId: yerba.id, nombre: yerba.nombre, precio: 7500, precioCosto: 5000, cantidad: 1, subtotal: 7500, productoLocalId: PL[norte.id].yerba.id, cantidadStock: 1 }] },
    },
  });
  const ventaInexistente = (await c.venta.aggregate({ _max: { id: true } }))._max.id + 100000;
  await mover(stYerba, 2, ORIGEN_STOCK.CORRECCION_VENTA, String(ventaConYerba.id));
  await mover(stYerba, 3, ORIGEN_STOCK.CORRECCION_VENTA, String(ventaBien.id));
  await mover(stYerba, 4, ORIGEN_STOCK.CORRECCION_VENTA, String(ventaInexistente));
  ok("sembrado", true);

  // Los tokens del MCP de cada usuario se emiten en su primera llamada: antes de la huella.
  for (const u of [uAdmin, uNorte, uStock]) await mcp.porElMcp("listar_ubicaciones", u, {});
  const antes = await huella();
  const consultar = (args, u = uAdmin) => mcp.porElMcp("consultar_anomalias_operativas", u, args);
  const de = (r, tipo) => (r.datos?.anomalias ?? []).filter((a) => a.tipo === tipo);
  const conClave = (r, tipo, clave) => de(r, tipo).filter((a) => a.origen?.clave === clave);

  seccion("Las tres ubicaciones, por el MCP");
  const rN = await consultar({ localId: norte.id });
  requerir("Norte contesta", !rN.error && rN.datos?.ok, rN.texto.slice(0, 800));
  const rC = await consultar({ localId: casiano.id });
  requerir("Casiano contesta", !rC.error && rC.datos?.ok, rC.texto.slice(0, 800));
  const rM = await consultar({ localId: mini.id });
  requerir("Mini contesta", !rM.error && rM.datos?.ok, rM.texto.slice(0, 800));
  igual("los quince detectores nuevos corrieron y ninguno falló", Object.values({ ...TIPO_COMPRAS, ...TIPO_FINANZAS }).filter((t) => !rN.datos.detectores.some((d) => d.tipo === t && !d.error)), []);
  igual("el administrador ve las cinco familias", rN.datos.familiasVisibles, Object.values(FAMILIA));

  seccion("Transferencias posiblemente duplicadas");
  const tdup = conClave(rN, TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA, `transferencia:${T.dup1.id}+${T.dup2.id}`);
  igual("las dos iguales con hora y media: una, pendiente, a revisar, en Norte, con el importe del remito (4 cajones)", tdup.map((a) => [a.estado, a.certeza, a.ubicacion?.id, a.impactoEconomico]), [["pendiente", CERTEZA.REVISAR, norte.id, Math.round(4 * CAJON * 100) / 100]]);
  igual("en Norte no hay otra", de(rN, TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA).length, 1);
  const tcanc = de(rC, TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA);
  igual("NEGATIVO: tres transferencias el mismo día a Casiano no son duplicadas; el par cancelado sale una vez, resuelto, neto 0", tcanc.map((a) => [a.origen.clave, a.estado, a.impactoEconomico]), [[`transferencia:${T.canc1.id}+${T.canc2.id}`, "resuelta", 0]]);

  seccion("Transferencias pendientes de más");
  const pend = de(rN, TIPO_COMPRAS.TRANSFERENCIA_PENDIENTE);
  igual("Norte: la enviada hace cinco días, no la de hace cinco horas ni la que tiene su recepción con diferencias", pend.map((a) => a.origen.transferenciaId), [T.pendiente.id]);
  igual("con el importe enviado y los días", [pend[0]?.impactoEconomico, pend[0]?.valorRegistrado?.diasSinRecibir >= 4], [Math.round(5 * CAJON * 100) / 100, true]);
  igual("NEGATIVO: Mini el 7, 'Enviada' hace cinco días, no es anomalía", de(rM, TIPO_COMPRAS.TRANSFERENCIA_PENDIENTE), []);
  // Lo decide la opción del local, no el nombre: con el nombre de antes y sin
  // la opción, la pendiente sale. Si volviera a mirarse el nombre, esto da rojo.
  const rA = await consultar({ localId: ayala.id });
  requerir("Minimarket ayala contesta", !rA.error && rA.datos?.ok, rA.texto.slice(0, 800));
  igual("'Minimarket ayala' sin la opción: la enviada hace cinco días sí es pendiente vieja", de(rA, TIPO_COMPRAS.TRANSFERENCIA_PENDIENTE).map((a) => a.origen.transferenciaId), [T.ayala.id]);

  seccion("Diferencia entre enviado y recibido sin resolver");
  const dif = de(rN, TIPO_COMPRAS.DIFERENCIA_SIN_RESOLVER);
  igual("la recepción empezada y quieta hace dos días: un cajón de menos (−8 unidades), −1 cajón en pesos", dif.map((a) => [a.origen.transferenciaId, a.evidencia.lineas[0].diferencia, a.impactoEconomico]), [[T.dif.id, -8, -Math.round(CAJON * 100) / 100]]);
  ok("NEGATIVO: ni la que se está contando ahora ni la diferencia ya cerrada", !de(rN, TIPO_COMPRAS.DIFERENCIA_SIN_RESOLVER).some((a) => [T.difAhora.id, T.difCerrada.id].includes(a.origen.transferenciaId)));

  seccion("Recepciones posiblemente duplicadas");
  const rec = de(rN, TIPO_COMPRAS.RECEPCION_DUPLICADA);
  const papel = rec.find((a) => a.origen.clave === `recepcion:${P.papelA.id}+${P.papelB.id}`);
  igual("el mismo papel (0002-00000555 y 2-555) en dos compras: comprobado, $35.000", [papel?.certeza, papel?.valorRegistrado?.mismoComprobante, papel?.valorRegistrado?.mismosRenglones, papel?.impactoEconomico], ["error comprobado", true, false, 35000]);
  const reng = rec.find((a) => a.origen.clave === `recepcion:${P.renglonA.id}+${P.renglonB.id}`);
  igual("los mismos renglones en 40 minutos, sin papel: a revisar", [reng?.certeza, reng?.valorRegistrado?.mismosRenglones, reng?.impactoEconomico], [CERTEZA.REVISAR, true, 70000]);
  igual("NEGATIVO: las dos compras legítimas de $50.000 del mismo día no aparecen; solo esas dos", rec.map((a) => a.origen.clave).sort(), [`recepcion:${P.papelA.id}+${P.papelB.id}`, `recepcion:${P.renglonA.id}+${P.renglonB.id}`].sort());

  seccion("Comprobantes que no cierran");
  const comp = de(rN, TIPO_COMPRAS.COMPROBANTE_NO_CIERRA);
  igual("el DIFIERE, comprobado, con la diferencia guardada por la verificación", comp.map((a) => [a.origen.comprobanteId, a.certeza, a.impactoEconomico]), [[papelQueDifiere.id, "error comprobado", 1500]]);
  ok("NEGATIVO: ni el SIN_TOTAL sin número ni los que cierran", !comp.some((a) => a.origen.comprobanteId === papelSinTotal.id));

  seccion("Movimientos de stock duplicados y sin comprobante");
  igual("el libro de Norte cubre el período", rN.datos.historia?.filter((h) => h.sinHistorialSuficiente), []);
  const mdup = de(rN, TIPO_COMPRAS.MOVIMIENTO_DUPLICADO);
  igual("la recepción del papel A aplicada dos veces a la yerba: uno, pendiente", mdup.map((a) => [a.producto?.productoLocalId, a.evidencia.documento, a.estado]), [[PL[norte.id].yerba.id, `COMPRA_PROVEEDOR ${P.papelA.id}`, "pendiente"]]);
  const sinDocTodas = de(rN, TIPO_COMPRAS.MOVIMIENTO_SIN_COMPROBANTE);
  const sinDoc = sinDocTodas.filter((a) => a.evidencia.origen === ORIGEN_STOCK.TRANSFERENCIA_RECEPCION);
  igual("la recepción que nombra una transferencia que no existe: comprobada, un movimiento", sinDoc.map((a) => [a.evidencia.origen, a.evidencia.motivo, a.valorRegistrado.movimientos, a.certeza]), [["TRANSFERENCIA_RECEPCION", "el documento no existe", 1, "error comprobado"]]);
  ok("NEGATIVO: las que nombran su documento no", sinDoc.every((a) => a.evidencia.movimientos.every((m) => m.referencia === String(inexistente))));

  seccion("AUD-01 · correcciones de venta que nombran a la venta");
  const corr = sinDocTodas.filter((a) => a.evidencia.origen === ORIGEN_STOCK.CORRECCION_VENTA);
  const refs = (a) => a.evidencia.movimientos.map((m) => m.referencia).sort();
  const pendientes = corr.filter((a) => a.estado === "pendiente");
  const resueltas = corr.filter((a) => a.estado === "resuelta");
  igual("la que nombra una venta que contiene el producto NO es anomalía pendiente: resuelta, impacto 0, con el porqué en la evidencia",
    resueltas.map((a) => [refs(a), a.evidencia.motivo, a.impactoEconomico]),
    [[[String(ventaConYerba.id)], "la referencia es la venta, no la corrección", 0]]);
  igual("la que nombra una venta sin el producto y la que nombra un id inexistente SÍ: pendientes, el documento no existe",
    pendientes.map((a) => [refs(a), a.evidencia.motivo]),
    [[[String(ventaBien.id), String(ventaInexistente)].sort(), "el documento no existe"]]);
  seccion("Pagos duplicados");
  const pdup = de(rN, TIPO_FINANZAS.PAGO_DUPLICADO);
  const pProv = pdup.find((a) => a.origen.clave === `pago-proveedor:${pagoDup1.id}+${pagoDup2.id}`);
  igual("la compra del papel A pagada dos veces en 5 minutos: comprobado (lo pagado pasa la deuda)", [pProv?.certeza, pProv?.impactoEconomico, pProv?.valorRegistrado?.saldo], ["error comprobado", 35000, -35000]);
  const pGasto = pdup.find((a) => a.origen.tipo === "pago" && a.evidencia.de?.gastoId === alquiler.id);
  igual("el alquiler pagado dos veces en media hora: comprobado", [pGasto?.certeza, pGasto?.impactoEconomico], ["error comprobado", 100000]);
  igual("NEGATIVO: los dos pagos de $50.000 a compras distintas, en el mismo minuto, no", pdup.length, 2);

  seccion("Gastos duplicados");
  const gdup = de(rN, TIPO_FINANZAS.GASTO_DUPLICADO);
  igual("el mismo comprobante 0001-123 cargado dos veces: comprobado", gdup.map((a) => [a.origen.clave, a.certeza, a.impactoEconomico]), [[`gasto:${gastoA.id}+${gastoB.id}`, "error comprobado", 30000]]);
  // (los otros dos de $30.000 —Limpieza y Fletes— no aparecen: eso es la igualdad de arriba)
  const gdupC = de(rC, TIPO_FINANZAS.GASTO_DUPLICADO);
  igual(
    "Casiano: solo dos sueldos de Adriana el mismo día (media, a revisar, dentro de la serie) y los dos \"Otros\" de $20.000 con 20 minutos (a revisar)",
    gdupC.map((a) => [a.origen.clave, a.gravedad, a.certeza, a.impactoEconomico, Boolean(a.evidencia.serieRecurrente)]),
    [
      [`gasto:${serieAdriana[3].id}+${adrianaOtraVez.id}`, "media", CERTEZA.REVISAR, 35000, true],
      [`gasto:${otrosA.id}+${otrosB.id}`, "baja", CERTEZA.REVISAR, 20000, false],
    ]
  );
  ok("NEGATIVO: la serie diaria de Adriana y los \"Otros\" de $16.000 de cada día no dan alerta", !gdupC.some((a) => [a.origen.gastoOriginalId, a.origen.gastoId].some((id) => serieAdriana.slice(0, 3).concat(serieAdriana.slice(4)).some((g) => g.id === id))), json(gdupC.map((a) => a.origen.clave)));

  seccion("Dinero sin origen");
  const sinOrigen = de(rN, TIPO_FINANZAS.DINERO_SIN_ORIGEN);
  igual("el ingreso manual de $80.000; NEGATIVO: ni el retiro de texto libre ni el ingreso chico", sinOrigen.map((a) => [a.origen.cajaMovimientoId, a.impactoEconomico]), [[ingresoGrande.id, 80000]]);

  seccion("Cuenta corriente con proveedores");
  const cc = de(rN, TIPO_FINANZAS.CUENTA_CORRIENTE).map((a) => [a.origen.clave, a.impactoEconomico]).sort();
  igual(
    "la deuda distinta de lo recibido, la compra sin deuda y el sobrepago sin duplicado; NEGATIVO: el sobrepago del pago duplicado no sale dos veces, y las que cierran no",
    cc,
    [[`compra-sin-deuda:${P.sinDeuda.id}`, 5000], [`cuenta-sobrepago:${P.renglonA.cuenta.id}`, 10000], [`cuenta-total:${P.deudaMal.cuenta.id}`, 2000]].sort()
  );

  seccion("Ventas, cobros y medios de pago");
  const cob = de(rN, TIPO_FINANZAS.COBROS_NO_CIERRAN);
  igual("la venta de $10.000 cobrada $9.000; NEGATIVO: la mixta que cierra y la vieja sin cobros detallados", cob.map((a) => [a.origen.ventaId, a.impactoEconomico]), [[ventaMal.id, 1000]]);
  ok("(las otras dos existen)", ventaBien.id > 0 && ventaVieja.id > 0);

  seccion("Diferencias de caja");
  const caja = de(rN, TIPO_FINANZAS.CAJA_DIFERENCIA).map((a) => [a.origen.clave, a.impactoEconomico]).sort();
  igual("Norte: la caja que cerró con $5.000 de menos y la verificación con $3.000 de menos", caja, [[`caja:${cajaFalta.id}`, -5000], [`verificacion:${verifFalta.id}`, -3000]].sort());
  igual("NEGATIVO: Casiano, la caja justa, la de $500 (bajo el umbral) y la verificación justa, no", de(rC, TIPO_FINANZAS.CAJA_DIFERENCIA), []);
  ok("(existen)", cajaJusta.id && cajaChica.id && verifJusta.id);

  seccion("Tesorería");
  const tes = de(rN, TIPO_FINANZAS.TESORERIA).map((a) => a.origen.clave).sort();
  igual("Norte: la caja abierta hace tres días, sin operador, y la entrega del cierre sin verificar hace cinco", tes, [`caja-sin-operador:${cajaVieja.id}`, `turno-abierto:${cajaVieja.id}`, `verificacion-pendiente:${norte.id}`].sort());
  igual("NEGATIVO: Casiano —la caja de hace dos horas sin operador donde no se exige, y entregas recientes— nada", de(rC, TIPO_FINANZAS.TESORERIA), []);
  ok("(existe)", cajaNueva.id > 0);

  seccion("Independencia entre locales");
  const ind = de(rC, TIPO_FINANZAS.INDEPENDENCIA);
  igual("Casiano pagó una deuda de Norte: comprobado, en Casiano, $10.000", ind.map((a) => [a.origen.pagoId, a.certeza, a.ubicacion?.id, a.impactoEconomico]), [[pagoAjeno.id, "error comprobado", casiano.id, 10000]]);
  igual("NEGATIVO: Norte pagando lo suyo, nada", de(rN, TIPO_FINANZAS.INDEPENDENCIA), []);

  seccion("Un pago a proveedor no resta del resultado");
  const fin = await mcp.porElMcp("consultar_resumen_financiero", uAdmin, { localId: norte.id, fechaDesde: D(-6), fechaHasta: HOY, destinoLocalId: norte.id });
  requerir("el resumen contesta", !fin.error && fin.datos?.ok === true, fin.texto.slice(0, 600));
  const e = fin.datos.locales[0].resultadoEconomico;
  const cent = (x) => Math.round(Number(x) * 100);
  igual("los gastos del resultado son los gastos de Norte ($220.000), sin los pagos a proveedores", e.gastos.total, 220000);
  ok("y la cuenta cierra: ganancia bruta − comisiones − gastos = resultado", cent(e.gananciaBruta) - cent(e.comisionesDeCobro) - cent(e.gastos.total) === cent(e.resultado), json(e));
  ok("los pagos a proveedores están, pero en el flujo de dinero", fin.datos.locales[0].flujoDeDinero?.pagosAProveedores?.total > 0, json(fin.datos.locales[0].flujoDeDinero?.pagosAProveedores));
  const legitimos = new Set(pagosLegitimos.map((p) => p.id));
  igual("y ninguna anomalía nombra los dos pagos legítimos", rN.datos.anomalias.filter((a) => /^pago-proveedor:/.test(a.origen?.clave ?? "") && a.origen.clave.split(/[:+]/).slice(1).some((id) => legitimos.has(Number(id)))).map((a) => a.origen.clave), []);

  seccion("Ids estables");
  const rN2 = await consultar({ localId: norte.id });
  igual("dos llamadas, los mismos ids", rN2.datos.anomalias.map((a) => a.id), rN.datos.anomalias.map((a) => a.id));
  igual("sin repetidos", new Set(rN.datos.anomalias.map((a) => a.id)).size, rN.datos.anomalias.length);
  const otroPeriodo = await consultar({ localId: norte.id, fechaDesde: D(-3), fechaHasta: HOY });
  igual("otro período, el mismo id para la transferencia duplicada", conClave(otroPeriodo, TIPO_COMPRAS.TRANSFERENCIA_DUPLICADA, `transferencia:${T.dup1.id}+${T.dup2.id}`)[0]?.id, tdup[0]?.id);

  seccion("Alcance y permisos");
  const propio = await consultar({}, uNorte);
  igual("el usuario de Norte ve lo suyo, igual que el administrador", propio.datos?.anomalias?.map((a) => a.id), rN.datos.anomalias.map((a) => a.id));
  const ajeno = await consultar({ localId: casiano.id }, uNorte);
  ok("y no ve Casiano", ajeno.error && !ajeno.texto.includes(String(pagoAjeno.id)), ajeno.texto.slice(0, 300));
  const soloStock = await consultar({}, uStock);
  requerir("el de solo stock contesta", !soloStock.error && soloStock.datos?.ok, soloStock.texto.slice(0, 300));
  igual("y ve solo stock y costos", [soloStock.datos.familiasVisibles, [...new Set(soloStock.datos.anomalias.map((a) => a.familia))].filter((f) => ![FAMILIA.STOCK, FAMILIA.COSTOS].includes(f))], [[FAMILIA.STOCK, FAMILIA.COSTOS], []]);
  ok("sin los detectores de las otras familias", !soloStock.datos.detectores.some((d) => Object.values(TIPO_FINANZAS).includes(d.tipo)));
  const pide = await consultar({ tipo: TIPO_FINANZAS.PAGO_DUPLICADO }, uStock);
  ok("si pide un tipo de finanzas, se le dice que no tiene el permiso", pide.error && /finanzas\.ver/.test(pide.texto), pide.texto.slice(0, 300));

  seccion("ejecutar_chequeos_salud");
  await calculos();
  const ch = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: norte.id });
  const calculosEnFrio = await calculos();
  requerir("corre", !ch.error && ch.datos?.ok, ch.texto.slice(0, 500));
  // Antes: "en menos de 25 segundos", que medía también la carga de la
  // máquina. Lo que lo hacía caro era correr los detectores una vez por
  // chequeo: se cuenta que corren una sola vez para todos.
  igual("en frío, los detectores corren una sola vez para todos los chequeos de anomalías", calculosEnFrio, 1);
  const nuevos = new Set([...Object.values(TIPO_COMPRAS), ...Object.values(TIPO_FINANZAS)]);
  igual("un chequeo por detector nuevo, ninguno falló", [ch.datos.chequeos.filter((x) => nuevos.has(x.nombre)).length, ch.datos.chequeos.filter((x) => x.error).map((x) => x.nombre)], [nuevos.size, []]);
  const viejos = CHEQUEOS.filter((x) => !nuevos.has(x.nombre));
  // 28 hasta el 2026-12-22, que se sumó `vinculos_que_no_se_usan`.
  igual("los que no son de compras ni de finanzas son 29", viejos.length, 29);
  const soloViejos = await ejecutarChequeos(c, { grupoId: grupo.id, chequeos: viejos });
  const sinMs = (xs) => xs.map(({ duracionMs, ...x }) => x);
  igual("y devuelven lo mismo que sin los nuevos", sinMs(ch.datos.chequeos.filter((x) => !nuevos.has(x.nombre))), sinMs(soloViejos.chequeos));
  const chPago = await mcp.porElMcp("ejecutar_chequeos_salud", uAdmin, { localId: norte.id, chequeo: TIPO_FINANZAS.PAGO_DUPLICADO });
  ok("el detalle del de pagos duplicados trae el de la compra con el mismo id", (chPago.datos?.registros ?? []).some((x) => x.id === pProv?.id), chPago.texto.slice(0, 300));

  seccion("Solo lectura");
  igual("ninguna tabla cambió (salvo el registro de llamadas del MCP)", Object.entries(await huella()).filter(([t, h]) => antes[t] !== h).map(([t]) => t), []);
} catch (err) {
  fallas.push(`[${seccionActual}] excepción: ${err.stack ?? err}`);
  console.log(`  ✗ excepción: ${err.stack ?? err}`);
} finally {
  await c.$disconnect();
  await llamadas.cerrar();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
