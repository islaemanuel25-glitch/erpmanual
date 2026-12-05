// PRUEBAS DE BASE DE LA LIMPIEZA DEL RELEVAMIENTO DE REVERSIONES (tanda 2, 76987ee).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/limpiezaDeReversion.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
//   1. "Quitar preparado" (`detalle/quitar`) deja la línea EXACTAMENTE como
//      "Volver a pendiente" (`detalle/editar` con `pendiente: true`): nada
//      preparado, sin decidir, sin reemplazo y sin depósito que la resolvió.
//   2. Quitar se rechaza con el pedido Enviando, Enviado o Cancelado, sin tocar
//      la línea.
//   3. Lo que el chat dejó por aceptar (`cargar-lista` sobre un pedido enviado)
//      se borra al cancelar, al enviar y cuando el depósito empieza a
//      prepararlo, y la Bitácora dice qué se descartó y por qué. Quitar una
//      línea no empieza el pedido: lo por aceptar queda.
//   4. Descartar una venta en espera con la versión vieja (la editó el chat)
//      se rechaza sin borrar; con la versión actual se borra y la Bitácora dice
//      quién la descartó.
//
// Se ejercen los HANDLERS REALES con sesiones firmadas como las del login, y se
// mira la base después. La siembra —grupo, local, depósito, cuentas,
// productos, stock— va directo, como en `pedidosEnviarCancelar.mjs`; todo lo
// del pedido y de la venta en espera va por sus rutas. La única escritura
// directa de estado es el pedido puesto en "Enviando" (2b): ese estado existe
// solo adentro de la transacción de `enviar`, y no hay ruta que lo deje.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-limpieza-reversion-0123456789abcdef";

const { DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("../../lib/rbac/systemRoles.js");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { default: prismaApp } = await import("../../lib/prisma.js");
const { DATOS_LINEA_PENDIENTE } = await import("../../lib/pedidos/revisionDeLinea.js");
const { MOTIVO_DESCARTE_POR_ACEPTAR } = await import("../../lib/pedidos/loPorAceptar.js");
const { ERROR_EDITADA_AL_RETOMAR } = await import("../../lib/pos-ventas/ventaEnEspera.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");

const R = {
  setCantidad: await import("../../app/api/pedidos/set-cantidad/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  cancelar: await import("../../app/api/pos-transferencias/cancelar/route.js"),
  cargarLista: await import("../../app/api/pedidos/cargar-lista/route.js"),
  editar: await import("../../app/api/pos-transferencias/detalle/editar/route.js"),
  quitar: await import("../../app/api/pos-transferencias/detalle/quitar/route.js"),
  enviar: await import("../../app/api/pos-transferencias/enviar/route.js"),
  espera: await import("../../app/api/pos-ventas/en-espera/route.js"),
  unaEspera: await import("../../app/api/pos-ventas/en-espera/[id]/route.js"),
};

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const json = (x) => JSON.stringify(x);

const B = "http://ci/api";
async function pedir(ruta, metodo, url, cookie, body = undefined, params = undefined) {
  const req = new Request(url, {
    method: metodo,
    headers: { cookie, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  const r = await ruta[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
  return { status: r.status, cuerpo: await r.json().catch(() => ({})) };
}
/**
 * Corre la ruta adentro de un contexto de auditoría propio y escribe la
 * Bitácora a mano: en un script no hay `after()` que la dispare. Es el patrón
 * de `scripts/mcp/probarMcpContraBase.mjs`.
 */
async function auditado(fn, opciones) {
  let r;
  await conAuditoriaPropia(async () => {
    r = await fn();
    await flushAuditoria(c, getStore());
  }, opciones);
  return r;
}

const marca = Date.now();
const sesion = (u, localId, permisos, rolNombre = "ENCARGADO") =>
  `erpazul_sesion=${jwt.sign(
    { id: u.id, nombre: u.nombre, email: u.email, rolId: u.rolId, rolNombre, permisos, esDuenoLocal: false, localId, esDeposito: false },
    process.env.AUTH_SECRET,
    { expiresIn: "1h" }
  )}`;

try {
  // ── Siembra ───────────────────────────────────────────────────────────────
  const grupo = await c.grupo.create({ data: { nombre: `Grupo limpieza ${marca}` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id } });
  const local = await c.local.create({ data: { nombre: `Mini limpieza ${marca}` } });
  const deposito = await c.local.create({ data: { nombre: `Depósito limpieza ${marca}`, es_deposito: true } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
  for (const l of [local, deposito]) await c.configuracionLocal.create({ data: { localId: l.id } });

  const rolEnc =
    (await c.rol.findUnique({ where: { nombre: "ENCARGADO" } })) ??
    (await c.rol.create({ data: { nombre: "ENCARGADO", esSistema: true, permisos: DEFAULT_PERMISOS_SISTEMA[ENCARGADO] } }));
  const permisos = rolEnc.permisos;
  const cuentaLocal = await c.usuario.create({
    data: { nombre: "Cuenta Mini limpieza", email: `limpieza-local-${marca}@ci.local`, passwordHash: "x", rolId: rolEnc.id, localId: local.id },
  });
  const cuentaDepo = await c.usuario.create({
    data: { nombre: "Cuenta Depósito limpieza", email: `limpieza-depo-${marca}@ci.local`, passwordHash: "x", rolId: rolEnc.id, localId: deposito.id },
  });
  const operadora = await c.operadorLocal.create({ data: { nombre: "Caro", pinHash: "x", localId: local.id } });
  const sLocal = sesion(cuentaLocal, local.id, permisos);
  const sPin = `${sLocal}; erpazul_operador_activo=${jwt.sign(
    { operadorId: operadora.id, nombre: operadora.nombre, localId: local.id, _tipo: "operador", emitidoEn: Date.now() },
    process.env.AUTH_SECRET
  )}`;
  const sDepo = sesion(cuentaDepo, deposito.id, permisos);

  const NOMBRES = ["ACEITE", "ARROZ", "FIDEOS", "GALLETITAS", "LECHE", "YERBA", "AZUCAR", "SAL"];
  const ids = {};
  for (const [i, nombre] of NOMBRES.entries()) {
    const b = await c.productoBase.create({
      data: { grupoId: grupo.id, nombre: `${nombre} ${marca}`, codigo_barra: `78${marca}`.slice(0, 10) + String(i).padStart(3, "0"), unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, redondeo_100: false, activo: true },
    });
    const pl = await c.productoLocal.create({ data: { localId: deposito.id, baseId: b.id, activo: true, precio_costo: 600, precio_venta: 1000 } });
    await c.stockLocal.create({ data: { localId: deposito.id, productoId: pl.id, cantidad: 1000 } });
    ids[nombre] = pl.id;
  }

  // ── Lo que hace cada pantalla ─────────────────────────────────────────────
  const fijar = (id, cantidad) => pedir(R.setCantidad, "POST", `${B}/pedidos/set-cantidad`, sPin, { productoLocalId: id, cantidad, unidad: "UNIDAD" });
  const solicitar = (posId) => pedir(R.solicitar, "POST", `${B}/pos-transferencias/solicitar`, sPin, { posId });
  const cancelar = (posId) => pedir(R.cancelar, "POST", `${B}/pos-transferencias/cancelar`, sPin, { posId });
  const editar = (cuerpo) => pedir(R.editar, "POST", `${B}/pos-transferencias/detalle/editar`, sDepo, cuerpo);
  const quitar = (detalleId) => pedir(R.quitar, "POST", `${B}/pos-transferencias/detalle/quitar`, sDepo, { detalleId });
  const enviar = (posId) => pedir(R.enviar, "POST", `${B}/pos-transferencias/enviar`, sDepo, { posId });
  let nHuella = 0;
  const cargarLista = (renglones) =>
    pedir(R.cargarLista, "POST", `${B}/pedidos/cargar-lista`, sLocal, {
      renglones: renglones.map(([productoLocalId, cantidad]) => ({ productoLocalId, cantidad, huella: `ci-limpieza-${marca}-${(nHuella += 1)}` })),
    });

  /** Un pedido enviado con esas líneas: cada vuelta empieza de uno nuevo. */
  async function pedidoEnviado(lineas) {
    let posId = null;
    for (const [id, cantidad] of lineas) {
      const r = await fijar(id, cantidad);
      if (!r.cuerpo.ok) throw new Error(`set-cantidad: ${json(r)}`);
      posId = r.cuerpo.posId;
    }
    const s = await solicitar(posId);
    if (!s.cuerpo.ok) throw new Error(`solicitar: ${json(s)}`);
    return posId;
  }
  const lineaDe = (posId, productoId) => c.posTransferenciaDetalle.findFirst({ where: { posTransferenciaId: posId, productoId } });
  const LIMPIEZA = Object.keys(DATOS_LINEA_PENDIENTE);
  const lo = (l) => Object.fromEntries(LIMPIEZA.map((k) => [k, l?.[k] instanceof Date ? "fecha" : (l?.[k] == null ? null : Number(l[k]))]));
  /** Lo que el depósito suele dejar en una línea antes de deshacerla: preparada, cambiada por otro. */
  const prepararConReemplazo = (detalleId) => editar({ detalleId, preparado: 2, unidadPreparada: "UNIDAD", reemplazoProductoId: ids.SAL });

  seccion("1. Quitar preparado deja la línea igual que Volver a pendiente");
  const posA = await pedidoEnviado([[ids.ACEITE, 3], [ids.ARROZ, 3]]);
  {
    const aceite = await lineaDe(posA, ids.ACEITE);
    const arroz = await lineaDe(posA, ids.ARROZ);
    const pa = await prepararConReemplazo(aceite.id);
    const pb = await prepararConReemplazo(arroz.id);
    ok("el depósito prepara las dos, cambiadas por otro producto", pa.cuerpo.ok && pb.cuerpo.ok, json([pa, pb]));
    const antes = await lineaDe(posA, ids.ACEITE);
    ok("antes de deshacer: preparada, decidida, con reemplazo y con quién la resolvió",
      Number(antes.preparado) === 2 && antes.revisadoEn != null && antes.reemplazoProductoId === ids.SAL && antes.resueltoPorDepositoId === deposito.id,
      json(lo(antes)));

    const q = await quitar(aceite.id);
    ok("quitar contesta ok y la devuelve a sugeridos", q.status === 200 && q.cuerpo.accion === "devuelto_a_sugerido", json(q));
    const v = await editar({ detalleId: arroz.id, pendiente: true });
    ok("volver a pendiente contesta ok", v.status === 200 && v.cuerpo.ok === true, json(v));

    const quitada = await lineaDe(posA, ids.ACEITE);
    const pendiente = await lineaDe(posA, ids.ARROZ);
    ok("quitar y volver a pendiente dejan los mismos campos", json(lo(quitada)) === json(lo(pendiente)), `${json(lo(quitada))} vs ${json(lo(pendiente))}`);
    ok("y son exactamente DATOS_LINEA_PENDIENTE", json(lo(quitada)) === json(lo(DATOS_LINEA_PENDIENTE)), json(lo(quitada)));
    ok("lo pedido no se tocó", Number(quitada.sugerido) === 3 && Number(pendiente.sugerido) === 3);
    // Un pedido abierto por par: se cierra antes de armar el siguiente.
    const e = await enviar(posA);
    if (!e.cuerpo.ok) throw new Error(`enviar posA: ${json(e)}`);
  }

  seccion("2. Quitar con el pedido Enviando, Enviado o Cancelado se rechaza");
  {
    // 2a. Cancelado: el local lo cancela por su ruta, antes de que el depósito
    // lo empiece (después ya no puede).
    const posC2 = await pedidoEnviado([[ids.GALLETITAS, 2]]);
    const galletitas = await lineaDe(posC2, ids.GALLETITAS);
    const cc = await cancelar(posC2);
    ok("2a: el local cancela el pedido sin empezar", cc.cuerpo.ok === true, json(cc));
    const qc = await quitar(galletitas.id);
    ok("2a: quitar sobre el cancelado no pasa (404, como cuando cancelar borraba)", qc.status === 404 && qc.cuerpo.ok === false, json(qc));
    ok("2a: la línea del cancelado sigue ahí", Boolean(await lineaDe(posC2, ids.GALLETITAS)));

    // 2b. Enviando: puesto a mano (ver el encabezado).
    const posC = await pedidoEnviado([[ids.FIDEOS, 2]]);
    const fideos = await lineaDe(posC, ids.FIDEOS);
    await prepararConReemplazo(fideos.id);
    const antesC = lo(await lineaDe(posC, ids.FIDEOS));
    await c.posTransferencia.update({ where: { id: posC }, data: { estado: "Enviando" } });
    const qe = await quitar(fideos.id);
    ok("2b: quitar en Enviando → 400 con el motivo", qe.status === 400 && /se está enviando/.test(qe.cuerpo.error ?? ""), json(qe));
    ok("2b: la línea quedó como estaba", json(lo(await lineaDe(posC, ids.FIDEOS))) === json(antesC), json(lo(await lineaDe(posC, ids.FIDEOS))));
    await c.posTransferencia.update({ where: { id: posC }, data: { estado: "Solicitado" } });

    // 2c. Enviado: por la ruta de enviar.
    const env = await enviar(posC);
    ok("2c: el depósito lo envía", env.cuerpo.ok === true, json(env));
    const qv = await quitar(fideos.id);
    ok("2c: quitar en Enviado → 400", qv.status === 400 && qv.cuerpo.ok === false, json(qv));
    ok("2c: la línea quedó como estaba", json(lo(await lineaDe(posC, ids.FIDEOS))) === json(antesC));
  }

  seccion("3. Lo por aceptar se descarta al cancelar, al enviar y al empezar");
  const porAceptarDe = (posId) => c.posTransferenciaPorAceptar.count({ where: { posTransferenciaId: posId } });
  /** La fila de la Bitácora de ese pedido que nombra el descarte, con su motivo. */
  async function descarteEnLaBitacora(posId, desde) {
    const filas = await c.auditoriaBitacora.findMany({ where: { entidad: "Transferencia POS", entidadId: String(posId), createdAt: { gte: desde } } });
    for (const f of filas) {
      for (const cambio of f.cambios ?? []) {
        const motivo = cambio.campos?.find((x) => x.label === "Motivo");
        const producto = cambio.campos?.find((x) => x.label === "Producto");
        const cuanto = cambio.campos?.find((x) => x.label === "Por aceptar");
        if (motivo) return { fila: f, motivo: motivo.despues, producto: producto?.antes, cuanto: cuanto?.antes };
      }
    }
    return null;
  }
  async function conPorAceptar(lineas, extra) {
    const posId = await pedidoEnviado(lineas);
    const cl = await cargarLista(extra);
    if (!cl.cuerpo.ok) throw new Error(`cargar-lista: ${json(cl)}`);
    return posId;
  }
  {
    // 3a. Cancelar.
    const posId = await conPorAceptar([[ids.LECHE, 2]], [[ids.YERBA, 4]]);
    ok("3a: el chat dejó YERBA por aceptar", (await porAceptarDe(posId)) === 1);
    const desde = new Date();
    const r = await auditado(() => cancelar(posId));
    ok("3a: cancelar contesta ok", r.cuerpo.ok === true, json(r));
    ok("3a: lo por aceptar se borró", (await porAceptarDe(posId)) === 0);
    const b = await descarteEnLaBitacora(posId, desde);
    ok("3a: la Bitácora dice qué y por qué", b?.motivo === MOTIVO_DESCARTE_POR_ACEPTAR.CANCELADO && /YERBA/.test(b?.producto ?? "") && /^4/.test(b?.cuanto ?? ""), json(b));
    ok("3a: con el autor", b?.fila.usuarioId === cuentaLocal.id, json(b?.fila));
  }
  {
    // 3b. Enviar, sin preparar nada antes (viaja lo pedido).
    const posId = await conPorAceptar([[ids.LECHE, 2]], [[ids.AZUCAR, 5]]);
    ok("3b: el chat dejó AZUCAR por aceptar", (await porAceptarDe(posId)) === 1);
    const desde = new Date();
    const r = await auditado(() => enviar(posId));
    ok("3b: enviar contesta ok", r.cuerpo.ok === true, json(r));
    ok("3b: lo por aceptar se borró", (await porAceptarDe(posId)) === 0);
    const b = await descarteEnLaBitacora(posId, desde);
    ok("3b: la Bitácora dice qué y por qué", b?.motivo === MOTIVO_DESCARTE_POR_ACEPTAR.ENVIADO && /AZUCAR/.test(b?.producto ?? ""), json(b));
    ok("3b: con el autor", b?.fila.usuarioId === cuentaDepo.id, json(b?.fila));
  }
  {
    // 3c. Empezar: quitar NO empieza; preparar sí.
    const posId = await conPorAceptar([[ids.LECHE, 2], [ids.ACEITE, 1]], [[ids.YERBA, 3]]);
    ok("3c: el chat dejó YERBA por aceptar", (await porAceptarDe(posId)) === 1);
    const aceite = await lineaDe(posId, ids.ACEITE);
    const q = await auditado(() => quitar(aceite.id));
    ok("3c: quitar una línea contesta ok", q.cuerpo.ok === true, json(q));
    ok("3c: quitar no empieza el pedido: lo por aceptar queda", (await porAceptarDe(posId)) === 1);
    const leche = await lineaDe(posId, ids.LECHE);
    const desde = new Date();
    const r = await auditado(() => editar({ detalleId: leche.id, preparado: 2, unidadPreparada: "UNIDAD" }));
    ok("3c: el depósito prepara una línea", r.cuerpo.ok === true, json(r));
    ok("3c: lo por aceptar se borró", (await porAceptarDe(posId)) === 0);
    const b = await descarteEnLaBitacora(posId, desde);
    ok("3c: la Bitácora dice qué y por qué", b?.motivo === MOTIVO_DESCARTE_POR_ACEPTAR.EMPEZADO && /YERBA/.test(b?.producto ?? ""), json(b));
    ok("3c: con el autor", b?.fila.usuarioId === cuentaDepo.id, json(b?.fila));
    await enviar(posId);
  }

  seccion("4. Descartar una venta en espera compara la versión");
  {
    const rolCaja = await c.rol.create({ data: { nombre: `ci-limpieza-caja-${marca}`, permisos: ["pos.usar"] } });
    const cajero = await c.usuario.create({
      data: { nombre: "Caja limpieza", email: `limpieza-caja-${marca}@ci.local`, passwordHash: "x", rolId: rolCaja.id, localId: local.id },
    });
    const sCaja = sesion(cajero, local.id, ["pos.usar"], rolCaja.nombre);
    const galleta = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: `Galleta espera ${marca}`, precioVenta: 500 });
    const crear = await auditado(
      () => pedir(R.espera, "POST", `${B}/pos-ventas/en-espera`, sCaja, { localId: local.id, renglones: [{ productoLocalId: galleta.productoLocalId, cantidad: 1 }] }),
      { origen: "MCP" }
    );
    ok("4: el chat crea la venta en espera", crear.status === 200 && crear.cuerpo.ok === true, json(crear));
    const id = crear.cuerpo.venta?.id;
    const vista = crear.cuerpo.venta?.version;
    ok("4: la caja la ve en la versión 1", vista === 1, json(crear.cuerpo.venta));

    // El chat la edita mientras la caja la tiene abierta: sube a la 2.
    const edit = await auditado(
      () => pedir(R.unaEspera, "PATCH", `${B}/pos-ventas/en-espera/${id}`, sCaja, { localId: local.id, version: 1, renglones: [{ productoLocalId: galleta.productoLocalId, cantidad: 3 }] }, { id: String(id) }),
      { origen: "MCP" }
    );
    ok("4: el chat la edita (versión 2)", edit.status === 200 && edit.cuerpo.venta?.version === 2, json(edit));

    const descartar = (version) =>
      auditado(() => pedir(R.unaEspera, "DELETE", `${B}/pos-ventas/en-espera/${id}?localId=${local.id}&version=${version}`, sCaja, undefined, { id: String(id) }));
    const desde = new Date();
    const vieja = await descartar(vista);
    ok("4a: con la versión vieja → 409 'la venta cambió, volvé a abrirla'", vieja.status === 409 && vieja.cuerpo.error === ERROR_EDITADA_AL_RETOMAR, json(vieja));
    ok("4a: y no se borró", Boolean(await c.ventaEnEspera.findUnique({ where: { id } })));
    ok("4a: ni quedó un descarte en la Bitácora",
      (await c.auditoriaBitacora.count({ where: { accion: "venta_en_espera.descartar", entidadId: String(id), createdAt: { gte: desde } } })) === 0);
    const sinVersion = await pedir(R.unaEspera, "DELETE", `${B}/pos-ventas/en-espera/${id}?localId=${local.id}`, sCaja, undefined, { id: String(id) });
    ok("4b: sin versión → 400 y no se borra", sinVersion.status === 400 && Boolean(await c.ventaEnEspera.findUnique({ where: { id } })), json(sinVersion));

    const actual = await descartar(2);
    ok("4c: con la versión actual → ok", actual.status === 200 && actual.cuerpo.ok === true, json(actual));
    ok("4c: se borró", (await c.ventaEnEspera.findUnique({ where: { id } })) === null);
    const fila = await c.auditoriaBitacora.findFirst({ where: { accion: "venta_en_espera.descartar", entidadId: String(id), createdAt: { gte: desde } } });
    ok("4c: la Bitácora dice que se descartó y quién", fila?.usuarioId === cajero.id, json(fila));
    const otraVez = await descartar(2);
    ok("4d: descartarla otra vez: ya no está (404)", otraVez.status === 404, json(otraVez));
  }
} catch (e) {
  fallas.push(`excepción: ${e?.stack || e}`);
  console.error(e);
} finally {
  console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
  for (const f of fallas) console.log(`  ✗ ${f}`);
  await c.$disconnect();
  await prismaApp.$disconnect().catch(() => {});
  process.exit(fallas.length ? 1 : 0);
}
