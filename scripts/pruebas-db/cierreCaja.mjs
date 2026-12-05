// PRUEBA DE BASE DEL CICLO DE CIERRE DE CAJA: LOS TRES CANDADOS.
//
// Ejerce contra PostgreSQL, con los handlers reales de las rutas, lo que un
// candado de texto no puede ver:
//
//   1. LA CARRERA entre el cierre clásico (`turnos/cerrar`) y el corte de cierre
//      (`cierres/iniciar`). El clásico rechaza el corte en una lectura hecha FUERA
//      de su transacción; si el corte entraba entre esa lectura y la escritura, el
//      turno terminaba CERRADO con un corte vivo y su sobre ofrecido. Se fuerza el
//      orden exacto, sin depender del azar: una transacción de la prueba toma la
//      fila del turno, las dos rutas se encolan detrás en un orden conocido, y
//      recién entonces se suelta.
//   2. LA CORRECCIÓN COMPLETA de una venta según el estado de su turno: abierto
//      corrige; con el corte tomado, cerrado o anulado, rechaza sin tocar nada.
//   3. EL VENCIMIENTO POR TIEMPO: un corte con el plazo pasado que todavía dice
//      PREPARANDO —nadie abrió la bandeja— no se puede cancelar; uno vigente sí.
//      Y un vencido se sigue confirmando con un conteo real.
//
// Siembra sus propios datos con una marca única y los borra al terminar.
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/cierreCaja.mjs

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;

const { crearProductoVendible, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const { turnoOperativoDeSesion } = await import("./fixtureTurnoOperativo.mjs");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");

const rutaCerrar = await import("../../app/api/pos-ventas/turnos/cerrar/route.js");
const rutaIniciar = await import("../../app/api/pos-ventas/cierres/iniciar/route.js");
const rutaConfirmar = await import("../../app/api/pos-ventas/cierres/[token]/confirmar/route.js");
const rutaCancelar = await import("../../app/api/pos-ventas/cierres/[token]/cancelar/route.js");
const rutaCrearVenta = await import("../../app/api/pos-ventas/crear/route.js");
const rutaCorregir = await import("../../app/api/pos-ventas/venta/[id]/corregir/route.js");
const rutaSinConteo = await import("../../app/api/pos-ventas/cierres/[token]/cerrar-sin-conteo/route.js");
const rutaPendientes = await import("../../app/api/pos-ventas/cierres/pendientes/route.js");
const rutaResumen = await import("../../app/api/pos-ventas/turnos/resumen/route.js");
const rutaReservar = await import("../../app/api/pos-ventas/cambios-pendientes/reservar/route.js");
const rutaAbrirConCambio = await import("../../app/api/pos-ventas/turnos/abrir-con-cambio/route.js");
const rutaAbrirSinCambio = await import("../../app/api/pos-ventas/turnos/abrir-sin-cambio/route.js");
const rutaRetiroIniciar = await import("../../app/api/pos-ventas/retiros/iniciar/route.js");
const rutaRetiroConfirmar = await import("../../app/api/pos-ventas/retiros/[token]/confirmar/route.js");

const { ESTADO_TURNO, ESTADO_CIERRE, estadoDelTurno, PERMISO_CERRAR_SIN_CONTEO, ACCION_CERRAR_SIN_CONTEO } =
  await import("../../lib/caja/cierreRelevo.js");
const { COD_TURNO_CERRADO, COD_TURNO_EN_CIERRE } = await import(
  "../../lib/pos-ventas/correccionCompletaServer.js"
);

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 64 - t.length))}`); };

function ok(t, c, d = "") {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d || "falló"}`); console.log(`  ✗ ${t} — ${d || "falló"}`); }
}
const igual = (t, o, e) =>
  ok(t, JSON.stringify(o) === JSON.stringify(e), `esperado ${JSON.stringify(e)}, obtenido ${JSON.stringify(o)}`);

const SECRETO = process.env.AUTH_SECRET;
const PERMISOS = ["pos.usar", "pos.turnos", "ventas.corregir_completa"];
const token = (usuario, localId, grupoId, permisos = PERMISOS) =>
  jwt.sign(
    { id: usuario.id, nombre: usuario.nombre, email: usuario.email, localId, grupoId, permisos },
    SECRETO,
    { expiresIn: "1h" }
  );
// TODA CAJA ES DE UN OPERADOR CON PIN (2026-10-14): ningún local ni ninguna
// cuenta abre, vende, retira o cierra sin uno. Esta prueba es de una sola
// persona, así que cada pedido lleva el PIN de su operador; se fija en `montar`.
let cookieOperador = "";
const cookies = (sesion) => [`erpazul_sesion=${sesion}`, cookieOperador].filter(Boolean).join("; ");

const pedidoGet = (url, sesion) => {
  const req = new Request(url, { headers: { cookie: cookies(sesion) } });
  // Los handlers leen `req.nextUrl.searchParams`, que el Request nativo no tiene.
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
};

const pedido = (url, sesion, cuerpo) =>
  new Request(url, {
    method: "POST",
    headers: { cookie: cookies(sesion), "content-type": "application/json" },
    body: JSON.stringify(cuerpo ?? {}),
  });
const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });
const conToken = (t) => ({ params: Promise.resolve({ token: t }) });
const conId = (id) => ({ params: Promise.resolve({ id: String(id) }) });

const BASE = "http://ci/api/pos-ventas";

// ═══════════════════════════════════════════════════════════════════════════
// FIXTURES
// ═══════════════════════════════════════════════════════════════════════════

const marca = `ci-cierre-caja-${Date.now()}`;
const creado = { grupoId: null, localId: null, usuarioId: null, rolId: null, operadorId: null };

async function montar() {
  const rol = await prisma.rol.create({ data: { nombre: `${marca}-rol`, permisos: PERMISOS } });
  creado.rolId = rol.id;
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo` } });
  creado.grupoId = grupo.id;
  const local = await prisma.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  creado.localId = local.id;
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  // `exigirOperador: false` ya no libera la caja: desde el 2026-10-14 toda
  // caja exige operador con PIN. Se deja apagado a propósito, para que esta
  // prueba ejerza también que la configuración del local no es una exención.
  await prisma.configuracionLocal.create({
    data: { localId: local.id, exigirOperador: false, allowNegativeStock: true },
  });
  const usuario = await prisma.usuario.create({
    data: { nombre: `${marca}-cajero`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
  });
  creado.usuarioId = usuario.id;
  const operador = await crearOperadorDeCaja(prisma, { localId: local.id, nombre: `${marca}-operador` });
  creado.operadorId = operador.id;
  cookieOperador = `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: operador.id, nombre: operador.nombre, localId: local.id })}`;

  const producto = await crearProductoVendible(prisma, {
    grupoId: grupo.id,
    localId: local.id,
    nombre: `${marca}-producto`,
    precioVenta: 1000,
    precioCosto: 600,
    stock: 100,
  });

  // La corrección completa es beta: se habilita SOLO para este usuario, en este
  // proceso. `enBetaCorreccionCompleta` lee la variable en cada pedido.
  process.env.CORRECCION_VENTAS_BETA_USER_IDS = String(usuario.id);

  return {
    grupo,
    local,
    usuario,
    operador,
    producto,
    sesion: token(usuario, local.id, grupo.id),
    // La misma persona CON el permiso excepcional. La sesión de arriba no lo tiene,
    // y eso es lo que prueba el rechazo por permiso.
    sesionSinConteo: token(usuario, local.id, grupo.id, [...PERMISOS, PERMISO_CERRAR_SIN_CONTEO, "finanzas.ver"]),
  };
}

async function desmontar() {
  if (!creado.grupoId) return;
  const localId = creado.localId;
  const turnos = (await prisma.turno.findMany({ where: { localId }, select: { id: true } })).map((t) => t.id);
  await prisma.auditoriaBitacora.deleteMany({ where: { localId } });
  const ventas = (await prisma.venta.findMany({ where: { localId }, select: { id: true } })).map((v) => v.id);
  await prisma.ventaCorreccion.deleteMany({ where: { ventaId: { in: ventas } } });
  await prisma.ventaDetalleComponente.deleteMany({ where: { ventaDetalle: { venta: { localId } } } });
  await prisma.ventaDetalle.deleteMany({ where: { venta: { localId } } });
  await prisma.ventaPago.deleteMany({ where: { venta: { localId } } });
  await prisma.venta.deleteMany({ where: { localId } });
  await prisma.cambioPendiente.deleteMany({ where: { localId } });
  await prisma.cierrePreparacion.deleteMany({ where: { localId } });
  await prisma.retiroPreparacion.deleteMany({ where: { localId } });
  await prisma.arqueoCaja.deleteMany({ where: { turnoId: { in: turnos } } });
  await prisma.cajaMovimiento.deleteMany({ where: { turnoId: { in: turnos } } });
  await prisma.turno.deleteMany({ where: { localId } });
  await prisma.stockLocal.deleteMany({ where: { localId } });
  await prisma.productoLocal.deleteMany({ where: { localId } });
  await prisma.productoBase.deleteMany({ where: { grupoId: creado.grupoId } });
  await prisma.posVentaCounter.deleteMany({ where: { grupoId: creado.grupoId } });
  await prisma.configuracionLocal.deleteMany({ where: { localId } });
  await prisma.usuario.deleteMany({ where: { id: creado.usuarioId } });
  if (creado.operadorId) {
    await prisma.operadorEnLocal.deleteMany({ where: { operadorId: creado.operadorId } });
    await prisma.operadorLocal.deleteMany({ where: { id: creado.operadorId } });
  }
  await prisma.grupoLocal.deleteMany({ where: { grupoId: creado.grupoId } });
  await prisma.local.deleteMany({ where: { id: localId } });
  await prisma.grupo.deleteMany({ where: { id: creado.grupoId } });
  await prisma.rol.deleteMany({ where: { id: creado.rolId } });
}

/**
 * Un turno ABIERTO del cajero. Se crea directo porque el candado de "un turno
 * operativo por cajero" es de la apertura, no de lo que se prueba acá; antes de
 * crear uno se cierran a mano los que la prueba dejó vivos.
 */
/**
 * El operador vuelve a poner su PIN. Desde el 2026-10-19 cerrar una caja —con
 * conteo, clásico o sin conteo— cierra la sesión de PIN del operador en todos
 * los dispositivos (`invalidarSesionDeOperador`, lib/operador.js): el PIN de
 * antes del cierre ya no vale. Sin esto la sección B se caía al sembrar su
 * primera venta ("Para usar una caja tenés que identificarte con tu PIN") y la
 * D leía y confirmaba como si fuera otro.
 */
function ponerPin(f) {
  cookieOperador = `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: f.operador.id, nombre: f.operador.nombre, localId: f.local.id })}`;
}

async function turnoNuevo(f, montoInicial = 10000) {
  await prisma.turno.updateMany({
    where: { localId: f.local.id, vendedorId: f.usuario.id, cierre: null, cierreEnPreparacionEn: null },
    data: { cierre: new Date() },
  });
  ponerPin(f);
  return prisma.turno.create({
    data: { localId: f.local.id, vendedorId: f.usuario.id, operadorId: f.operador.id, montoInicial },
  });
}

const estadoDe = async (turnoId) =>
  estadoDelTurno(
    await prisma.turno.findUnique({
      where: { id: turnoId },
      select: { cierre: true, cierreEnPreparacionEn: true, anuladoEn: true },
    })
  );

const cortesVivos = (turnoId) =>
  prisma.cierrePreparacion.count({
    where: { turnoId, estado: { in: [ESTADO_CIERRE.PREPARANDO, ESTADO_CIERRE.VENCIDO] } },
  });

// ── LA CARRERA, FORZADA ────────────────────────────────────────────────────

/** Cuántas conexiones de esta base están esperando un lock ahora mismo. */
async function esperandoLock() {
  const [{ n }] = await prisma.$queryRaw`
    SELECT count(*)::int AS n FROM pg_stat_activity
    WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return n;
}

async function hastaQueEsperen(n, ms = 15000) {
  const limite = Date.now() + ms;
  while (Date.now() < limite) {
    if ((await esperandoLock()) >= n) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

/**
 * Toma la fila del turno en una transacción propia, arranca las dos rutas en el
 * orden pedido —cada una recién cuando la anterior ya está esperando el lock— y
 * suelta. Postgres entrega la fila en orden de llegada, así que el orden de la
 * cola es el orden en que escriben.
 *
 * Lo que importa del orden "iniciar primero": el cierre clásico hace su lectura
 * —la que rechaza el corte— ANTES de encolarse, cuando el corte todavía no
 * existe. Es exactamente la ventana de la carrera.
 */
async function carrera(turnoId, primero, segundo) {
  let soltar;
  const suelta = new Promise((r) => { soltar = r; });
  let tomada;
  const lista = new Promise((r) => { tomada = r; });

  const retencion = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Turno" WHERE id = ${turnoId} FOR UPDATE`;
      tomada();
      await suelta;
    },
    { maxWait: 10000, timeout: 60000 }
  );
  await lista;

  const base = await esperandoLock();
  const p1 = primero();
  const encolado1 = await hastaQueEsperen(base + 1);
  const p2 = segundo();
  const encolado2 = await hastaQueEsperen(base + 2);
  soltar();
  await retencion;
  const [r1, r2] = await Promise.all([p1, p2]);
  return { r1, r2, encolados: encolado1 && encolado2 };
}

// ═══════════════════════════════════════════════════════════════════════════

async function correr(f) {
  const { local, sesion, producto } = f;

  const cerrar = (turnoId, contado) =>
    rutaCerrar.POST(pedido(`${BASE}/turnos/cerrar`, sesion, { turnoId, montoRealEfectivo: contado }))
      .then(leer);
  const iniciar = (turnoId) =>
    rutaIniciar.POST(pedido(`${BASE}/cierres/iniciar`, sesion, { turnoId, desgloseCambio: { 2000: 1 } }))
      .then(leer);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A1. Carrera: el corte entra entre la lectura y la escritura del cierre clásico");
  {
    const t = await turnoNuevo(f);
    const { r1: rIniciar, r2: rCerrar, encolados } = await carrera(
      t.id,
      () => iniciar(t.id),
      () => cerrar(t.id, 10000)
    );
    ok("A1: las dos rutas llegaron a la cola del lock en el orden pedido", encolados);
    ok("A1: gana el corte", rIniciar.ok === true, rIniciar.error);
    ok("A1: el cierre clásico pierde con 409", rCerrar.ok !== true && rCerrar.status === 409,
      `status ${rCerrar.status}, ok ${rCerrar.ok}`);
    ok("A1: y dice que la caja tiene un cierre en preparación", rCerrar.turnoEnPreparacionDeCierre === true,
      rCerrar.error);

    const estado = await estadoDe(t.id);
    const vivos = await cortesVivos(t.id);
    ok("A1: nunca queda un turno CERRADO con un corte vivo",
      !(estado === ESTADO_TURNO.CERRADO && vivos > 0), `estado ${estado}, cortes vivos ${vivos}`);
    igual("A1: el turno queda en preparación de cierre", estado, ESTADO_TURNO.CIERRE_EN_PREPARACION);
    igual("A1: con un solo corte vivo", vivos, 1);
    igual("A1: el cierre clásico no dejó arqueo FINAL",
      await prisma.arqueoCaja.count({ where: { turnoId: t.id, tipo: "FINAL" } }), 0);
    igual("A1: ni movimiento de retiro",
      await prisma.cajaMovimiento.count({ where: { turnoId: t.id, tipo: "RETIRO" } }), 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A2. Carrera al revés: el cierre clásico escribe primero");
  {
    const t = await turnoNuevo(f);
    const { r1: rCerrar, r2: rIniciar, encolados } = await carrera(
      t.id,
      () => cerrar(t.id, 10000),
      () => iniciar(t.id)
    );
    ok("A2: las dos rutas llegaron a la cola del lock en el orden pedido", encolados);
    ok("A2: gana el cierre clásico", rCerrar.ok === true, rCerrar.error);
    ok("A2: el corte pierde con 409", rIniciar.ok !== true && rIniciar.status === 409,
      `status ${rIniciar.status}, ok ${rIniciar.ok}`);
    igual("A2: el turno queda CERRADO", await estadoDe(t.id), ESTADO_TURNO.CERRADO);
    igual("A2: sin ningún corte", await prisma.cierrePreparacion.count({ where: { turnoId: t.id } }), 0);
    igual("A2: ni sobre de cambio", await prisma.cambioPendiente.count({ where: { turnoOrigenId: t.id } }), 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B. Corrección completa según el estado del turno");

  const item = {
    productoBaseId: producto.baseId,
    nombre: "Producto de prueba",
    precio: 1000,
    cantidad: 1,
    precioCosto: 600,
    esServicio: false,
    importeBaseServicio: null,
    subtotalFijado: null,
  };
  let nVenta = 0;
  const vender = async (turnoId) => {
    const r = await leer(
      await rutaCrearVenta.POST(
        pedido(`${BASE}/crear`, sesion, {
          clientTxnId: `${marca}-${(nVenta += 1)}`,
          localId: local.id,
          turnoId,
          items: [item],
          formaPago: "EFECTIVO",
          pagos: [{ medio: "EFECTIVO", monto: 1000 }],
        })
      )
    );
    if (!r.ok) throw new Error(`no se pudo sembrar la venta: ${r.error}`);
    const venta = await prisma.venta.findFirst({ where: { localId: local.id, turnoId }, orderBy: { id: "desc" } });
    return venta;
  };
  // Corregir de 1 a 2 unidades, cobrando $2.000 en efectivo: un cambio que mueve
  // stock y reescribe los pagos, que es justo lo que el corte no puede ver.
  const corregir = async (venta) =>
    leer(
      await rutaCorregir.POST(
        pedido(`${BASE}/venta/${venta.id}/corregir`, sesion, {
          motivo: "Prueba de base del estado del turno",
          idempotencyKey: `${marca}-corr-${venta.id}`,
          version: venta.version ?? 0,
          lineas: [{ productoBaseId: producto.baseId, cantidad: 2, precio: 1000, precioCosto: 600 }],
          pagos: [{ medio: "EFECTIVO", monto: 2000 }],
        }),
        conId(venta.id)
      )
    );
  const stock = async () =>
    Number((await prisma.stockLocal.findFirst({ where: { localId: local.id, productoId: producto.productoLocalId } })).cantidad);
  const pagosDe = async (ventaId) =>
    (await prisma.ventaPago.findMany({ where: { ventaId } })).map((p) => Number(p.monto));

  // ── ABIERTO ──
  {
    const t = await turnoNuevo(f);
    const v = await vender(t.id);
    const antes = await stock();
    const r = await corregir(v);
    ok("B ABIERTO: corrige", r.ok === true, `${r.status} ${r.code ?? ""} ${r.error ?? ""}`);
    igual("B ABIERTO: el stock baja una unidad más", Math.round((antes - (await stock())) * 1000), 1000);
    igual("B ABIERTO: los pagos quedan en $2.000", await pagosDe(v.id), [2000]);
  }

  // ── CIERRE_EN_PREPARACION ──
  let turnoConCorte;
  let tokenCorte;
  {
    const t = await turnoNuevo(f);
    const v = await vender(t.id);
    const rCorte = await iniciar(t.id);
    ok("B EN CIERRE: el corte se toma", rCorte.ok === true, rCorte.error);
    turnoConCorte = t;
    tokenCorte = rCorte.cierre?.token;
    const antes = await stock();
    const r = await corregir(v);
    ok("B EN CIERRE: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    igual("B EN CIERRE: con el código del corte tomado", r.code, COD_TURNO_EN_CIERRE);
    igual("B EN CIERRE: el stock no se mueve", Math.round((antes - (await stock())) * 1000), 0);
    igual("B EN CIERRE: los pagos no se reescriben", await pagosDe(v.id), [1000]);
    igual("B EN CIERRE: no queda registro de corrección",
      await prisma.ventaCorreccion.count({ where: { ventaId: v.id } }), 0);
  }

  // ── CERRADO: el mismo turno, con el corte confirmado ──
  {
    const rConf = await leer(
      await rutaConfirmar.POST(
        pedido(`${BASE}/cierres/${tokenCorte}/confirmar`, sesion, { desgloseRetiroContado: { 10000: 1 } }),
        conToken(tokenCorte)
      )
    );
    ok("B CERRADO: el corte se confirma", rConf.ok === true, rConf.error);
    const v = await prisma.venta.findFirst({ where: { turnoId: turnoConCorte.id } });
    const r = await corregir(v);
    ok("B CERRADO: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    igual("B CERRADO: con el código de turno cerrado", r.code, COD_TURNO_CERRADO);
    igual("B CERRADO: los pagos no se reescriben", await pagosDe(v.id), [1000]);
  }

  // ── ANULADO ──
  {
    const t = await turnoNuevo(f);
    const v = await vender(t.id);
    // La anulación técnica no tiene ruta: la escribe el SQL de
    // `scripts/limpieza-turnos-abandonados.sql`, con `cierre` y `anuladoEn`.
    const ahora = new Date();
    await prisma.turno.update({
      where: { id: t.id },
      data: { cierre: ahora, anuladoEn: ahora, anuladoPorId: f.usuario.id, motivoAnulacion: "prueba" },
    });
    const r = await corregir(v);
    ok("B ANULADO: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    igual("B ANULADO: con el código de turno cerrado", r.code, COD_TURNO_CERRADO);
    igual("B ANULADO: los pagos no se reescriben", await pagosDe(v.id), [1000]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C. Vencimiento por tiempo, no por la etiqueta");

  const cancelar = (tok) =>
    rutaCancelar.POST(pedido(`${BASE}/cierres/${tok}/cancelar`, sesion, { motivo: "Prueba de vencimiento" }), conToken(tok))
      .then(leer);
  const vencer = (tok) =>
    // El plazo es de doce horas: acá se corre hacia atrás, sin tocar la etiqueta.
    prisma.cierrePreparacion.update({ where: { token: tok }, data: { venceEn: new Date(Date.now() - 60 * 1000) } });

  // ── Vigente: se cancela, como hasta hoy ──
  {
    const t = await turnoNuevo(f);
    const rCorte = await iniciar(t.id);
    const r = await cancelar(rCorte.cierre.token);
    ok("C vigente: se cancela", r.ok === true, r.error);
    igual("C vigente: el turno vuelve a operar", await estadoDe(t.id), ESTADO_TURNO.ABIERTO);
  }

  // ── Vencido sin marcar: la etiqueta dice PREPARANDO ──
  {
    const t = await turnoNuevo(f);
    const rCorte = await iniciar(t.id);
    const tok = rCorte.cierre.token;
    await vencer(tok);
    const fila = await prisma.cierrePreparacion.findUnique({ where: { token: tok } });
    igual("C vencido sin marcar: la etiqueta sigue diciendo PREPARANDO", fila.estado, ESTADO_CIERRE.PREPARANDO);

    const r = await cancelar(tok);
    ok("C vencido sin marcar: cancelar rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    ok("C vencido sin marcar: y dice que está vencido", /vencido/i.test(r.error ?? ""), r.error);
    const despues = await prisma.cierrePreparacion.findUnique({ where: { token: tok } });
    igual("C vencido sin marcar: el corte no se cancela", despues.estado, ESTADO_CIERRE.PREPARANDO);
    igual("C vencido sin marcar: el turno no vuelve a operar", await estadoDe(t.id), ESTADO_TURNO.CIERRE_EN_PREPARACION);
    igual("C vencido sin marcar: el sobre sigue DISPONIBLE",
      (await prisma.cambioPendiente.findFirst({ where: { cierrePreparacionId: fila.id } }))?.estado, "DISPONIBLE");

    // ── Y se sigue confirmando con un conteo real ──
    const rConf = await leer(
      await rutaConfirmar.POST(
        pedido(`${BASE}/cierres/${tok}/confirmar`, sesion, { desgloseRetiroContado: { 2000: 4 } }),
        conToken(tok)
      )
    );
    ok("C vencido sin marcar: se confirma con un conteo real", rConf.ok === true, rConf.error);
    igual("C vencido sin marcar: el turno queda CERRADO", await estadoDe(t.id), ESTADO_TURNO.CERRADO);
    igual("C vencido sin marcar: con su arqueo FINAL",
      await prisma.arqueoCaja.count({ where: { turnoId: t.id, tipo: "FINAL" } }), 1);
  }

  // ── Vencido y marcado: VENCIDO, como lo deja la bandeja ──
  {
    const t = await turnoNuevo(f);
    const rCorte = await iniciar(t.id);
    const tok = rCorte.cierre.token;
    await vencer(tok);
    await prisma.cierrePreparacion.update({ where: { token: tok }, data: { estado: ESTADO_CIERRE.VENCIDO } });
    const r = await cancelar(tok);
    ok("C VENCIDO: cancelar sigue rechazando", r.status === 409, `${r.status} ${r.error ?? ""}`);
    const rConf = await leer(
      await rutaConfirmar.POST(
        pedido(`${BASE}/cierres/${tok}/confirmar`, sesion, { desgloseRetiroContado: { 2000: 4 } }),
        conToken(tok)
      )
    );
    ok("C VENCIDO: se sigue confirmando con un conteo real", rConf.ok === true, rConf.error);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D. Cerrar sin conteo");

  const { sesionSinConteo } = f;
  const sinConteo = (tok, motivo = "El cajero se fue sin contar", ses = sesionSinConteo) =>
    rutaSinConteo.POST(pedido(`${BASE}/cierres/${tok}/cerrar-sin-conteo`, ses, { motivo }), conToken(tok))
      .then(leer);
  const confirmar = (tok) =>
    rutaConfirmar.POST(
      pedido(`${BASE}/cierres/${tok}/confirmar`, sesion, { desgloseRetiroContado: { 2000: 4 } }),
      conToken(tok)
    ).then(leer);
  const bitacoraDe = (turnoId) =>
    prisma.auditoriaBitacora.findMany({ where: { accion: ACCION_CERRAR_SIN_CONTEO, entidadId: String(turnoId) } });

  /** Un turno con una venta y su corte tomado, y opcionalmente ya vencido. */
  const conCorte = async ({ vencido = true } = {}) => {
    const t = await turnoNuevo(f);
    await vender(t.id);
    const rCorte = await iniciar(t.id);
    if (!rCorte.ok) throw new Error(`no se pudo tomar el corte: ${rCorte.error}`);
    const tok = rCorte.cierre.token;
    if (vencido) await vencer(tok);
    const corte = await prisma.cierrePreparacion.findUnique({ where: { token: tok } });
    return { t, tok, corte };
  };

  /** Todo lo que un rechazo NO puede haber tocado. */
  const intacto = async (etiqueta, { t, tok, corte }) => {
    igual(`${etiqueta}: el turno sigue en preparación`, await estadoDe(t.id), ESTADO_TURNO.CIERRE_EN_PREPARACION);
    const despues = await prisma.cierrePreparacion.findUnique({ where: { token: tok } });
    igual(`${etiqueta}: el corte no cambió de estado`, despues.estado, corte.estado);
    igual(`${etiqueta}: sin bitácora`, (await bitacoraDe(t.id)).length, 0);
  };

  // ── 1. Vigente: rechaza ──
  {
    const x = await conCorte({ vencido: false });
    const r = await sinConteo(x.tok);
    ok("D1 vigente: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    ok("D1 vigente: y dice que todavía no venció", /no venció/.test(r.error ?? ""), r.error);
    await intacto("D1", x);
  }

  // ── 6. Motivo vacío: rechaza ──
  {
    const x = await conCorte();
    const r = await sinConteo(x.tok, "   ");
    igual("D6 motivo vacío: rechaza con 400", r.status, 400);
    await intacto("D6", x);
  }

  // ── 7. Sin permiso: rechaza ──
  {
    const x = await conCorte();
    const r = await sinConteo(x.tok, "sin permiso", sesion);
    igual("D7 sin permiso: rechaza con 403", r.status, 403);
    await intacto("D7", x);
  }

  // ── 2 y 8 a 15. PREPARANDO con el plazo vencido: se cierra, y así ──
  let resuelto;
  {
    const x = await conCorte();
    igual("D2 la etiqueta todavía dice PREPARANDO", x.corte.estado, ESTADO_CIERRE.PREPARANDO);
    const sobreAntes = await prisma.cambioPendiente.findFirst({ where: { cierrePreparacionId: x.corte.id } });
    const movAntes = await prisma.cajaMovimiento.count({ where: { turnoId: x.t.id } });

    const r = await sinConteo(x.tok, "  El cajero se fue sin contar  ");
    ok("D2 PREPARANDO vencido: se cierra sin conteo", r.ok === true && r.repetido === false, `${r.status} ${r.error ?? ""}`);

    const turno = await prisma.turno.findUnique({ where: { id: x.t.id } });
    igual("D8 el turno queda CERRADO", estadoDelTurno(turno), ESTADO_TURNO.CERRADO);
    igual("D9 el esperado es EXACTAMENTE el congelado",
      String(turno.montoEsperadoEfectivo), String(x.corte.efectivoEsperadoCorte));
    igual("D9 la cantidad de ventas es la congelada", turno.cantidadVentas, x.corte.cantidadVentasCorte);
    igual("D10 el contado queda NULL, no 0 ni el esperado", turno.montoRealEfectivo, null);
    igual("D11 la diferencia queda NULL, no 0", turno.diferenciaEfectivo, null);
    igual("D10 el retiro no observado queda NULL", turno.efectivoRetiradoCierre, null);
    igual("D10 sin movimiento de retiro enlazado", turno.retiroCierreMovimientoId, null);
    igual("D9 el cambio separado antes del corte se conserva", String(turno.fondoDejadoCierre), String(x.corte.totalCambio));

    igual("D12 no se creó arqueo FINAL",
      await prisma.arqueoCaja.count({ where: { turnoId: x.t.id, tipo: "FINAL" } }), 0);
    igual("D13 no se creó ningún movimiento de caja",
      await prisma.cajaMovimiento.count({ where: { turnoId: x.t.id } }), movAntes);
    igual("D13 ni de retiro",
      await prisma.cajaMovimiento.count({ where: { turnoId: x.t.id, tipo: "RETIRO" } }), 0);

    const sobreDespues = await prisma.cambioPendiente.findFirst({ where: { cierrePreparacionId: x.corte.id } });
    igual("D14 el sobre de cambio queda intacto",
      JSON.stringify({ ...sobreDespues, updatedAt: null }), JSON.stringify({ ...sobreAntes, updatedAt: null }));

    const corte = await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } });
    igual("D2 el corte queda CERRADO_SIN_CONTEO", corte.estado, ESTADO_CIERRE.CERRADO_SIN_CONTEO);
    ok("D2 con fecha de resolución", corte.cerradoSinConteoEn instanceof Date);
    igual("D2 con quién resolvió", corte.cerradoSinConteoPorUsuarioId, f.usuario.id);
    igual("D2 con el motivo, recortado", corte.motivoCierreSinConteo, "El cajero se fue sin contar");
    igual("D2 sin conteo ni diferencia en el corte", [corte.totalContado, corte.diferencia, corte.arqueoFinalId], [null, null, null]);
    igual("D2 la evidencia del corte no se pisa",
      [String(corte.efectivoEsperadoCorte), corte.ultimaVentaId, String(corte.corteEn)],
      [String(x.corte.efectivoEsperadoCorte), x.corte.ultimaVentaId, String(x.corte.corteEn)]);

    const bit = await bitacoraDe(x.t.id);
    igual("D15 hay UNA fila de bitácora", bit.length, 1);
    const res = bit[0]?.cambios?.[0]?.resolucion ?? {};
    igual("D15 la bitácora dice turno, cierre, local y usuario",
      [res.turnoId, res.cierrePreparacionId, res.localId, bit[0]?.usuarioId],
      [x.t.id, x.corte.id, local.id, f.usuario.id]);
    igual("D15 y el motivo y el esperado congelado",
      [res.motivo, res.esperadoCongelado], ["El cajero se fue sin contar", Number(x.corte.efectivoEsperadoCorte)]);
    igual("D15 y que NO hubo conteo, arqueo ni retiro",
      [res.huboConteo, res.contado, res.diferencia, res.arqueoFinalCreado, res.movimientoRetiroCreado],
      [false, null, null, false, false]);

    // ── 16. Doble llamada: una sola resolución ──
    const r2 = await sinConteo(x.tok, "otro motivo");
    ok("D16 la segunda llamada no vuelve a resolver", r2.ok === true && r2.repetido === true, `${r2.status} ${r2.error ?? ""}`);
    igual("D16 sigue habiendo UNA fila de bitácora", (await bitacoraDe(x.t.id)).length, 1);
    igual("D16 el motivo es el primero",
      (await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } })).motivoCierreSinConteo,
      "El cajero se fue sin contar");

    // Y ya no se confirma ni se cancela: ni siquiera el operador, con su PIN
    // puesto de nuevo después del cierre.
    ponerPin(f);
    const rConf = await confirmar(x.tok);
    ok("D16 ya no se confirma", rConf.status === 409 && /sin conteo/.test(rConf.error ?? ""), `${rConf.status} ${rConf.error ?? ""}`);
    resuelto = x;
  }

  // ── 3. VENCIDO marcado: se cierra ──
  {
    const x = await conCorte();
    await prisma.cierrePreparacion.update({ where: { token: x.tok }, data: { estado: ESTADO_CIERRE.VENCIDO } });
    const r = await sinConteo(x.tok);
    ok("D3 VENCIDO: se cierra sin conteo", r.ok === true, `${r.status} ${r.error ?? ""}`);
    igual("D3 el turno queda CERRADO", await estadoDe(x.t.id), ESTADO_TURNO.CERRADO);
  }

  // ── 4. CONFIRMADO: rechaza ──
  {
    const x = await conCorte({ vencido: false });
    const rConf = await confirmar(x.tok);
    ok("D4 el corte se confirma con su conteo", rConf.ok === true, rConf.error);
    await vencer(x.tok);
    const r = await sinConteo(x.tok);
    ok("D4 CONFIRMADO: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    igual("D4 el corte sigue CONFIRMADO",
      (await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } })).estado, ESTADO_CIERRE.CONFIRMADO);
    igual("D4 sin bitácora", (await bitacoraDe(x.t.id)).length, 0);
  }

  // ── 5. CANCELADO: rechaza ──
  {
    const x = await conCorte({ vencido: false });
    const rCan = await cancelar(x.tok);
    ok("D5 el corte se cancela", rCan.ok === true, rCan.error);
    await vencer(x.tok);
    const r = await sinConteo(x.tok);
    ok("D5 CANCELADO: rechaza con 409", r.status === 409, `${r.status} ${r.error ?? ""}`);
    igual("D5 el turno sigue ABIERTO", await estadoDe(x.t.id), ESTADO_TURNO.ABIERTO);
    igual("D5 sin bitácora", (await bitacoraDe(x.t.id)).length, 0);
  }

  // ── 17. Carrera contra confirmar, en los dos órdenes ──
  {
    const x = await conCorte();
    const { r1: rSin, r2: rConf, encolados } = await carrera(x.t.id, () => sinConteo(x.tok), () => confirmar(x.tok));
    ok("D17a las dos llegaron a la cola en el orden pedido", encolados);
    ok("D17a gana cerrar sin conteo", rSin.ok === true && rSin.repetido === false, rSin.error);
    ok("D17a confirmar pierde con 409", rConf.status === 409, `${rConf.status} ${rConf.error ?? ""}`);
    igual("D17a queda CERRADO_SIN_CONTEO",
      (await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } })).estado, ESTADO_CIERRE.CERRADO_SIN_CONTEO);
    igual("D17a sin arqueo FINAL", await prisma.arqueoCaja.count({ where: { turnoId: x.t.id, tipo: "FINAL" } }), 0);
    igual("D17a el contado sigue NULL", (await prisma.turno.findUnique({ where: { id: x.t.id } })).montoRealEfectivo, null);
  }
  {
    const x = await conCorte();
    const { r1: rConf, r2: rSin, encolados } = await carrera(x.t.id, () => confirmar(x.tok), () => sinConteo(x.tok));
    ok("D17b las dos llegaron a la cola en el orden pedido", encolados);
    ok("D17b gana confirmar", rConf.ok === true, rConf.error);
    ok("D17b cerrar sin conteo pierde con 409", rSin.status === 409, `${rSin.status} ${rSin.error ?? ""}`);
    igual("D17b queda CONFIRMADO",
      (await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } })).estado, ESTADO_CIERRE.CONFIRMADO);
    igual("D17b con su arqueo FINAL", await prisma.arqueoCaja.count({ where: { turnoId: x.t.id, tipo: "FINAL" } }), 1);
    igual("D17b sin bitácora de sin conteo", (await bitacoraDe(x.t.id)).length, 0);
  }

  // ── 16b. Dos "cerrar sin conteo" a la vez: una sola resolución ──
  {
    const x = await conCorte();
    const { r1, r2, encolados } = await carrera(x.t.id, () => sinConteo(x.tok, "primero"), () => sinConteo(x.tok, "segundo"));
    ok("D16b las dos llegaron a la cola", encolados);
    igual("D16b las dos contestan bien", [r1.ok, r2.ok], [true, true]);
    igual("D16b solo UNA resolvió; la otra lo reconoce", [r1.repetido, r2.repetido].sort(), [false, true]);
    igual("D16b UNA fila de bitácora", (await bitacoraDe(x.t.id)).length, 1);
    igual("D16b el motivo es el de la que ganó",
      (await prisma.cierrePreparacion.findUnique({ where: { token: x.tok } })).motivoCierreSinConteo, "primero");
  }

  // ── 18. El cierre normal con conteo sigue igual ──
  {
    const x = await conCorte({ vencido: false });
    const r = await confirmar(x.tok);
    ok("D18 el cierre con conteo confirma", r.ok === true, r.error);
    const turno = await prisma.turno.findUnique({ where: { id: x.t.id } });
    ok("D18 con contado y diferencia", turno.montoRealEfectivo != null && turno.diferenciaEfectivo != null);
    igual("D18 con su arqueo FINAL", await prisma.arqueoCaja.count({ where: { turnoId: x.t.id, tipo: "FINAL" } }), 1);
  }

  // ── 19. Los lectores: "sin contar", no un cero ──
  {
    const tid = resuelto.t.id;
    ponerPin(f);
    const rRes =await leer(await rutaResumen.GET(pedidoGet(`${BASE}/turnos/resumen?turnoId=${tid}`, sesion)));
    ok("D19 el resumen responde", rRes.ok === true, rRes.error);
    igual("D19 el resumen trae el corte resuelto sin conteo", rRes.relevo?.corte?.estado, ESTADO_CIERRE.CERRADO_SIN_CONTEO);

    // La ficha del turno en Finanzas, que también se leía acá, se borró el
    // 2026-11-01 con las pantallas viejas de turnos.

    const rPend = await leer(await rutaPendientes.GET(pedidoGet(`${BASE}/cierres/pendientes`, sesion)));
    ok("D19 el resuelto ya no aparece entre los pendientes",
      rPend.ok === true && !(rPend.items || []).some((i) => i.token === resuelto.tok), rPend.error);
  }

  // ── 20. Resolver uno no toca los demás ──
  {
    const otro = await conCorte();
    const tercero = await conCorte();
    const r = await sinConteo(tercero.tok);
    ok("D20 se resuelve uno", r.ok === true, r.error);
    await intacto("D20 el otro vencido", otro);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("E. El error ×1000: una cantidad de billetes escrita como monto");
  // Todo por los handlers reales y sin pantalla: es lo que manda un cliente que
  // se saltea la UI (caso F). Los datos sembrados son los de un circuito real:
  // el sobre sale de un corte de verdad, no de una fila escrita a mano.
  const DESPROPORCION = "DESGLOSE_DESPROPORCIONADO";

  const abiertosDelCajero = () =>
    prisma.turno.count({
      where: { localId: local.id, vendedorId: f.usuario.id, cierre: null, cierreEnPreparacionEn: null, anuladoEn: null },
    });

  /** Un sobre de $23.000 en 23 billetes de $1.000, dejado por un corte y reservado. */
  async function sobreDe23000() {
    const t = await turnoNuevo(f, 50000);
    const r = await leer(
      await rutaIniciar.POST(pedido(`${BASE}/cierres/iniciar`, sesion, { turnoId: t.id, desgloseCambio: { 1000: 23 } }))
    );
    const sobre = await prisma.cambioPendiente.findFirst({
      where: { turnoOrigenId: t.id, estado: { not: "CANCELADO" } },
    });
    const reserva = await leer(
      await rutaReservar.POST(pedido(`${BASE}/cambios-pendientes/reservar`, sesion, { cambioPendienteId: sobre?.id }))
    );
    return { t, corte: r, sobre, reserva };
  }
  const recibir = async (cambioPendienteId, desgloseRecibido, extra = {}) =>
    leer(
      await rutaAbrirConCambio.POST(
        pedido(`${BASE}/turnos/abrir-con-cambio`, sesion, {
          cambioPendienteId,
          desgloseRecibido,
          turnoOperativoId: await turnoOperativoDeSesion(prisma, sesion),
          ...extra,
        })
      )
    );

  // ── A. Recepción de sobre: $23.000 declarados, {1000: 23000} recibidos ──
  const s = await sobreDe23000();
  ok("E0 el sobre sale de un corte real, con $23.000", s.corte.ok === true && Number(s.sobre?.total) === 23000,
    `${s.corte.error ?? ""} total ${s.sobre?.total}`);
  ok("E0 y queda reservado por el cajero", s.reserva.ok === true, s.reserva.error);
  {
    // Con motivo: la defensa vieja —explicar el sobrante— es justo la que dejó
    // pasar los casos de producción.
    const r = await recibir(s.sobre.id, { 1000: 23000 }, { motivoDiferencia: "sobra plata" });
    ok("E1 A: {1000: 23000} contra un sobre de $23.000 NO pasa, aunque traiga motivo",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.codigo ?? ""} ${r.error ?? ""}`);
    ok("E1 A: el mensaje nombra la fila y el ×1000",
      /23\.000 billetes/.test(r.error ?? "") && /1\.000 veces lo que dice el sobre/.test(r.error ?? ""), r.error);
    const fila = await prisma.cambioPendiente.findUnique({ where: { id: s.sobre.id } });
    ok("E1 A: el sobre sigue reservado y sin destino", fila.estado === "RESERVADO" && fila.turnoDestinoId === null,
      `${fila.estado} ${fila.turnoDestinoId}`);
    igual("E1 A: no se abrió ningún turno", await abiertosDelCajero(), 0);
  }
  {
    const r = await recibir(s.sobre.id, { 1000: 23000 }, { motivoDiferencia: "sobra", totalConfirmado: 23000 });
    ok("E2 A: escribir $23.000 —lo que se creía contar— no lo destraba",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("E2 A: sigue sin abrirse ningún turno", await abiertosDelCajero(), 0);
  }
  // ── B. El mismo sobre, contado bien ──
  {
    const r = await recibir(s.sobre.id, { 1000: 23 });
    ok("E3 B: {1000: 23} contra el sobre de $23.000 abre el turno", r.ok === true, `${r.status} ${r.error ?? ""}`);
    const fila = await prisma.cambioPendiente.findUnique({ where: { id: s.sobre.id } });
    igual("E3 B: el sobre queda recibido", fila.estado, "RECIBIDO");
    const turno = fila.turnoDestinoId ? await prisma.turno.findUnique({ where: { id: fila.turnoDestinoId } }) : null;
    igual("E3 B: el turno abre con $23.000", Number(turno?.montoInicial), 23000);
    igual("E3 B: sin diferencia", Number(fila.diferencia), 0);
  }

  // ── C. El cambio que queda, con el esperado en decenas de miles ──
  {
    const t = await turnoNuevo(f, 45000);
    const r = await leer(
      await rutaIniciar.POST(pedido(`${BASE}/cierres/iniciar`, sesion, { turnoId: t.id, desgloseCambio: { 1000: 23000 } }))
    );
    ok("E4 C: dejar {1000: 23000} de cambio con $45.000 esperados NO pasa",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("E4 C: no se tomó el corte", await prisma.cierrePreparacion.count({ where: { turnoId: t.id } }), 0);
    igual("E4 C: no se publicó ningún sobre", await prisma.cambioPendiente.count({ where: { turnoOrigenId: t.id } }), 0);
    igual("E4 C: el turno sigue abierto", await estadoDe(t.id), ESTADO_TURNO.ABIERTO);

    const bien = await leer(
      await rutaIniciar.POST(pedido(`${BASE}/cierres/iniciar`, sesion, { turnoId: t.id, desgloseCambio: { 1000: 23 } }))
    );
    ok("E4 D: el mismo turno deja {1000: 23} sin problema", bien.ok === true, bien.error);
  }

  // ── C. El conteo del cierre: retiro esperado de $8.000 ──
  const conCorteDe8000 = async () => {
    const t = await turnoNuevo(f, 10000);
    const r = await iniciar(t.id);
    return { t, tok: r.cierre?.token };
  };
  const confirmarCon = async (tok, desgloseRetiroContado, extra = {}) =>
    leer(
      await rutaConfirmar.POST(
        pedido(`${BASE}/cierres/${tok}/confirmar`, sesion, { desgloseRetiroContado, ...extra }),
        conToken(tok)
      )
    );
  {
    const c = await conCorteDe8000();
    const r = await confirmarCon(c.tok, { 1000: 8000 });
    ok("E5 C: contar {1000: 8000} de retiro con $8.000 esperados NO cierra",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("E5 C: el turno sigue en preparación de cierre", await estadoDe(c.t.id), ESTADO_TURNO.CIERRE_EN_PREPARACION);
    igual("E5 C: no hay arqueo final", await prisma.arqueoCaja.count({ where: { turnoId: c.t.id } }), 0);
    igual("E5 C: no hay movimiento de retiro", await prisma.cajaMovimiento.count({ where: { turnoId: c.t.id } }), 0);

    // D. El mismo corte, contado bien.
    const bien = await confirmarCon(c.tok, { 1000: 8 });
    ok("E5 D: el mismo corte con {1000: 8} cierra", bien.ok === true, bien.error);
    const turno = await prisma.turno.findUnique({ where: { id: c.t.id } });
    igual("E5 D: el cajón es $10.000", Number(turno.montoRealEfectivo), 10000);
    igual("E5 D: sin diferencia", Number(turno.diferenciaEfectivo), 0);
  }
  {
    // E. Una diferencia real: sobran $1.000 sobre $8.000. No es este error.
    const c = await conCorteDe8000();
    const r = await confirmarCon(c.tok, { 1000: 9 });
    ok("E6 E: un sobrante real de $1.000 sigue cerrando", r.ok === true, r.error);
    igual("E6 E: la diferencia es la real",
      Number((await prisma.turno.findUnique({ where: { id: c.t.id } })).diferenciaEfectivo), 1000);
  }
  {
    // Un conteo grande de verdad pasa si se confirma en pesos, y queda TAL CUAL:
    // nada se divide ni se corrige.
    const c = await conCorteDe8000();
    const r = await confirmarCon(c.tok, { 1000: 8000 }, { totalConfirmado: "8000000" });
    ok("E7 confirmado en pesos, el conteo grande cierra", r.ok === true, r.error);
    const turno = await prisma.turno.findUnique({ where: { id: c.t.id } });
    igual("E7 y queda escrito tal cual se contó, sin corregir", Number(turno.montoRealEfectivo), 8002000);
  }

  // ── C. El retiro parcial: el cambio y el conteo, por las mismas reglas ──
  {
    const t = await turnoNuevo(f, 45000);
    const iniciarRetiro = async (desgloseCambio) =>
      leer(await rutaRetiroIniciar.POST(pedido(`${BASE}/retiros/iniciar`, sesion, { turnoId: t.id, desgloseCambio })));
    const r = await iniciarRetiro({ 1000: 23000 });
    ok("E8 C: el retiro con {1000: 23000} de cambio y $45.000 esperados NO arranca",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("E8 C: no se tomó el corte del retiro", await prisma.retiroPreparacion.count({ where: { turnoId: t.id } }), 0);

    const bien = await iniciarRetiro({ 2000: 1 });
    ok("E8 D: con {2000: 1} el retiro arranca", bien.ok === true, bien.error);
    const tokR = bien.retiro?.token;
    const confirmarRetiro = async (desgloseRetiroContado) =>
      leer(
        await rutaRetiroConfirmar.POST(
          pedido(`${BASE}/retiros/${tokR}/confirmar`, sesion, { desgloseRetiroContado }),
          conToken(tokR)
        )
      );
    const mal = await confirmarRetiro({ 1000: 43000 });
    ok("E9 C: contar {1000: 43000} con $43.000 de retiro esperado NO confirma",
      mal.status === 400 && mal.codigo === DESPROPORCION, `status ${mal.status} ${mal.error ?? ""}`);
    igual("E9 C: no hay movimiento", await prisma.cajaMovimiento.count({ where: { turnoId: t.id } }), 0);
    const ok2 = await confirmarRetiro({ 1000: 43 });
    ok("E9 D: con {1000: 43} el retiro confirma", ok2.ok === true, ok2.error);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("F. Apertura sin sobre: sin referencia, la señal es la cantidad por fila");
  // Llamadas directas al endpoint, sin pantalla (caso G). Antes de cada una se
  // cierran los abiertos que dejó la prueba: la ruta no deja abrir dos.
  const cerrarAbiertos = () =>
    prisma.turno.updateMany({
      where: { localId: local.id, vendedorId: f.usuario.id, cierre: null, cierreEnPreparacionEn: null },
      data: { cierre: new Date() },
    });
  const turnosDelLocal = () => prisma.turno.count({ where: { localId: local.id } });
  const abrirSinSobre = async (desgloseContado, extra = {}) => {
    await cerrarAbiertos();
    return leer(
      await rutaAbrirSinCambio.POST(
        pedido(`${BASE}/turnos/abrir-sin-cambio`, sesion, {
          desgloseContado,
          motivo: "fondo propio",
          turnoOperativoId: await turnoOperativoDeSesion(prisma, sesion),
          ...extra,
        })
      )
    );
  };
  const abrioCon = async (r) =>
    r.ok === true ? Number((await prisma.turno.findUnique({ where: { id: r.turno?.id } }))?.montoInicial) : null;

  {
    const antes = await turnosDelLocal();
    const r = await abrirSinSobre({ 1000: 23000 });
    ok("F1 A: {1000: 23000} sin total confirmado NO abre",
      r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.codigo ?? ""} ${r.error ?? ""}`);
    ok("F1 A: el mensaje dice fila, cantidad, subtotal y total",
      /23\.000 × \$1\.000 = \$23\.000\.000,00/.test(r.error ?? "") && /con más de 500 billetes/.test(r.error ?? ""), r.error);
    igual("F1 H: no se creó ningún turno", await turnosDelLocal(), antes);
  }
  {
    const antes = await turnosDelLocal();
    const r = await abrirSinSobre({ 1000: 23000 }, { totalConfirmado: "23000" });
    ok("F2 B: confirmar $23.000 NO abre", r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("F2 H: no se creó ningún turno", await turnosDelLocal(), antes);
  }
  {
    const r = await abrirSinSobre({ 1000: 23000 }, { totalConfirmado: "23000000" });
    ok("F3 C: confirmar $23.000.000 abre", r.ok === true, `${r.status} ${r.error ?? ""}`);
    igual("F3 C: abre con lo confirmado, sin corregir", await abrioCon(r), 23000000);
  }
  {
    const r = await abrirSinSobre({ 1000: 23 });
    ok("F4 D: {1000: 23} abre sin pedir nada", r.ok === true, `${r.status} ${r.error ?? ""}`);
    igual("F4 D: con $23.000", await abrioCon(r), 23000);
  }
  {
    const r = await abrirSinSobre({ 1000: 500 });
    ok("F5 E: {1000: 500} no activa por cantidad", r.ok === true, `${r.status} ${r.error ?? ""}`);
  }
  {
    const antes = await turnosDelLocal();
    const r = await abrirSinSobre({ 1000: 501 });
    ok("F6 F: {1000: 501} exige confirmación", r.status === 400 && r.codigo === DESPROPORCION, `status ${r.status} ${r.error ?? ""}`);
    igual("F6 H: no se creó ningún turno", await turnosDelLocal(), antes);
  }
  {
    const antes = await turnosDelLocal();
    const r = await abrirSinSobre({ 1000: 100001 }, { totalConfirmado: "100001000" });
    ok("F7 I: el tope duro de 100.000 sigue rechazando, aunque se confirme",
      r.status === 400 && r.codigo !== DESPROPORCION && /demasiado grande/.test(r.error ?? ""), `status ${r.status} ${r.error ?? ""}`);
    igual("F7 H: no se creó ningún turno", await turnosDelLocal(), antes);
  }
  await cerrarAbiertos();
}

// ═══════════════════════════════════════════════════════════════════════════

let codigo = 0;
try {
  if (!SECRETO) { console.error("ABORTADO: falta AUTH_SECRET."); process.exit(2); }
  console.log("Montando fixtures…");
  await correr(await montar());
} catch (err) {
  fallas.push(`EXCEPCIÓN: ${err?.stack || err?.message || err}`);
  console.error(err);
} finally {
  await desmontar().catch((e) => console.error("Limpieza incompleta:", e.message));
  await prisma.$disconnect();
}

console.log(`\n${"═".repeat(72)}`);
console.log(`Afirmaciones que pasaron: ${pasadas}`);
console.log(`Afirmaciones que fallaron: ${fallas.length}`);
if (fallas.length > 0) {
  console.log("");
  for (const f of fallas) console.log(`  ✗ ${f}`);
  codigo = 1;
}
process.exit(codigo);
