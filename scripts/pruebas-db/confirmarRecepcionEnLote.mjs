// CONFIRMAR UNA RECEPCIÓN GRANDE DESDE EL CHAT: EN LOTE Y TODO O NADA
// (2026-12-10).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/confirmarRecepcionEnLote.mjs
//
// ── POR QUÉ EXISTE ─────────────────────────────────────────────────────────
//
// confirmar_recepcion con 300 renglones y el costo elegido en cada uno tardaba
// 143 s: guardaba cada elección por la ruta `aceptar-precio` de la pantalla,
// una por una, y cada llamada volvía a cargar el universo del proveedor y la
// conciliación entera del pedido. Y como cada elección era su propia
// transacción, un corte a mitad dejaba la hoja medio marcada. Ahora las
// elecciones se guardan en lote, en la MISMA transacción que la confirmación
// (`recibir/[id]` con `decisionesDePrecio`), validadas con la misma función
// que la ruta de la pantalla (`aceptarPrecioServer.js`).
//
// ── QUÉ SE PRUEBA, POR EL ESQUEMA PUBLICADO ────────────────────────────────
//
//   A · Trabajo: 16, 100 y 300 renglones con costo masivo y por renglón. Lo
//       que costaban los 143 s era trabajo POR RENGLÓN: el universo del
//       proveedor y la conciliación recargados en cada uno. Se cuenta con el
//       contador de consultas (sentencias y filas que Postgres devuelve), y no
//       con el reloj, que en CI mide también la carga de la máquina: tenía un
//       tope de 10 s con 4,9 s medidos en una máquina quieta. Lo que se afirma,
//       entre 16 y 300 renglones, en la previsualización y en el aplicar:
//         · cada renglón de más trae menos filas que una carga del universo
//           del proveedor (los 2.000 productos sembrados);
//         · cada renglón de más corre menos sentencias que decidir un renglón
//           por la ruta de la pantalla —lo que hacía el MCP antes del lote—,
//           medido en la sección C con los mismos datos.
//   B · Todo o nada: un fallo provocado en el renglón 250 de 300 (un trigger
//       que rechaza la escritura de su línea del pedido) y un tiempo vencido
//       (el mismo trigger, que duerme más que el tope de la transacción) no
//       dejan ninguna elección guardada ni ningún cambio de stock, costo o
//       deuda, y la recepción sigue preparada; después se confirma bien.
//   C · Lo mismo que la pantalla: un gemelo confirmado por las rutas de la
//       pantalla (aceptar-precio renglón por renglón y recibir) con los mismos
//       datos deja el mismo stock, libro de costos, cuenta por pagar, pedido y
//       elecciones guardadas. Antes del arreglo el MCP hacía exactamente esas
//       llamadas, así que es también el resultado de antes.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import fs from "node:fs";
import { contadorDeConsultas } from "./lib/contadorDeConsultas.mjs";

// Los dos clientes —el de la prueba y el de la app— hablan con Postgres a
// través del contador, que cuenta las sentencias y las filas de cada paso. La
// URL se cambia ANTES de importar la app, que arma su cliente al cargarse.
const contador = await contadorDeConsultas(process.env.DATABASE_URL);
process.env.DATABASE_URL = contador.url;
const c = await crearClientePrisma({ nivel: ESCRITURA, url: contador.url });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-recepcion-en-lote-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const prismaDeLaApp = (await import("../../lib/prisma.js")).default;
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { DECISION_DE_PRECIO } = await import("../../lib/compras-proveedor/decisionDePrecio.js");
const { recibidosDelCierre, sueltasDelCierre, kilosDelCierre, costosQueNoSeTocan } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { OPCIONES_TX_CIERRE_CON_PRECIOS } = await import("../../lib/compras-proveedor/recepcion/cierreConPrecios.js");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  aceptar: await import("../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js"),
};
const { z } = await import("zod");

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
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e).slice(0, 600)}, obtenido ${json(o).slice(0, 600)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8312;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Como un cliente MCP: valida con el esquema publicado y previsualiza sin confirmacionId. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const h = HERRAMIENTA[publicada];
  const valido = z.object(argumentosDe(h)).strict().safeParse(args ?? {});
  if (!valido.success) return { error: true, texto: valido.error.message, datos: null };
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}
/** Lo que `paso` le hizo a Postgres: sentencias corridas y filas devueltas. */
async function contando(paso) {
  const antes = contador.contar();
  const resultado = await paso();
  const despues = contador.contar();
  return { resultado, trabajo: { sentencias: despues.sentencias - antes.sentencias, filas: despues.filas - antes.filas } };
}
/** Previsualiza y aplica, con el trabajo de cada paso. */
async function enDos(nombre, usuario, args) {
  const v = await contando(() => herramienta(nombre, usuario, args));
  const vista = v.resultado;
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null, trabajoVista: v.trabajo, trabajoHecho: null };
  const h = await contando(() => herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId }));
  return { vista, hecho: h.resultado, trabajoVista: v.trabajo, trabajoHecho: h.trabajo };
}
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  }, {});
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-lote-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const trabajo = (x) => (x == null ? "—" : `${x.sentencias} sentencias, ${x.filas} filas`);

// El trigger que provoca el fallo y el vencimiento en UNA línea del pedido.
// Se crea y se borra en esta prueba; su nombre lleva la marca de la corrida.
const TRIGGER = `ci_lote_${Date.now()}`;
async function trampa(detalleId, { dormir = null } = {}) {
  const cuerpo = dormir
    ? `PERFORM pg_sleep(${dormir}); RETURN NEW;`
    : `RAISE EXCEPTION 'fallo provocado por la prueba en la línea %', NEW.id;`;
  await c.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION ${TRIGGER}_fn() RETURNS trigger AS $$ BEGIN IF NEW.id = ${Number(detalleId)} THEN ${cuerpo} END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
  await c.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${TRIGGER} ON "PedidoProveedorDetalle"`);
  await c.$executeRawUnsafe(`CREATE TRIGGER ${TRIGGER} BEFORE UPDATE ON "PedidoProveedorDetalle" FOR EACH ROW EXECUTE FUNCTION ${TRIGGER}_fn()`);
}
async function sinTrampa() {
  await c.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${TRIGGER} ON "PedidoProveedorDetalle"`);
  await c.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${TRIGGER}_fn()`);
}

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  // Un proveedor del tamaño de Arcor: 2.000 productos con su vínculo de código,
  // así la carga del universo del proveedor pesa lo que pesa de verdad.
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-dep`, email: `${marca}-dep@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true } });
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca} Arcor`, creadoEnLocalId: dep.id, listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true } });

  const TOTAL_PRODUCTOS = 2000;
  const sello = String(Date.now()).slice(-5);
  await c.productoBase.createMany({
    data: Array.from({ length: TOTAL_PRODUCTOS }, (_, i) => ({
      grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} Producto ${String(i).padStart(4, "0")}`, codigo_barra: `75${sello}${String(i).padStart(6, "0")}`,
      unidad_medida: "unidad", precio_costo: 600, precio_venta: 1200, margen: 100, redondeo_100: false, activo: true, proveedor_id: proveedor.id,
    })),
  });
  const productos = await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true } });
  await c.productoLocal.createMany({ data: productos.map((p) => ({ localId: dep.id, baseId: p.id, activo: true, precio_costo: 600, precio_venta: 1200 })) });
  const pls = await c.productoLocal.findMany({ where: { localId: dep.id, baseId: { in: productos.map((p) => p.id) } }, select: { id: true, baseId: true } });
  const plDe = new Map(pls.map((p) => [p.baseId, p.id]));
  await c.stockLocal.createMany({ data: pls.map((p) => ({ localId: dep.id, productoId: p.id, cantidad: 100 })) });
  await c.productoCodigoProveedor.createMany({
    data: productos.map((p, i) => ({
      grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: p.id, codigoInterno: `10${String(1000 + i).padStart(5, "0")}`, descripcionProveedor: `ARTICULO ${i}`,
      activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO",
    })),
  });
  ok("sembrado", productos.length === TOTAL_PRODUCTOS);

  // Cada recepción usa productos propios: después de confirmar, su costo ya no
  // es el de antes y la comparación sería otra.
  let proximo = 0;
  const tomar = (cuantos) => {
    const out = productos.slice(proximo, proximo + cuantos);
    proximo += cuantos;
    if (out.length < cuantos) throw new Error("no alcanzan los productos sembrados");
    return out;
  };
  let nPapel = 0;
  /**
   * Un pedido Enviado de `cuantos` productos (3 unidades a $600) con su papel
   * preparado y cada renglón vinculado a su línea: el papel cobra $630, un 5 %
   * más (dentro de la variación normal del proveedor), sin IVA aparte.
   */
  async function recepcion(cuantos) {
    const prods = tomar(cuantos);
    const P = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado: "ENVIADO",
        detalles: { create: prods.map((p) => ({ productoLocalId: plDe.get(p.id), cantidad: 3, unidad: "UNIDAD", precioCosto: 600 })) },
      },
      include: { detalles: { select: { id: true, productoLocalId: true }, orderBy: { id: "asc" } } },
    });
    nPapel += 1;
    const comp = await c.comprobanteProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: P.id, localOperativoId: dep.id, estado: "CARGADO", totalLeido: null, tipo: "X", numero: `${marca}-${nPapel}` },
    });
    await c.comprobanteLinea.createMany({
      data: P.detalles.map((d, i) => ({
        comprobanteId: comp.id, orden: i + 1, textoCrudo: `ARTICULO ${i}`, cantidad: 3, netoUnitario: 630, subtotalImpreso: 1890, costoFinalRenglon: 1890,
        tipoRenglon: "MERCADERIA", productoLocalId: d.productoLocalId, pedidoDetalleId: d.id,
      })),
    });
    return { id: P.id, detalles: P.detalles, bases: prods.map((p) => p.id), comprobanteId: comp.id };
  }

  /** Todo lo que una confirmación y sus elecciones tocan, sin ids propios de la corrida. */
  async function estado(P) {
    const pedido = await c.pedidoProveedor.findUnique({
      where: { id: P.id },
      select: { estado: true, detalles: { select: { precioCosto: true, cantidadRecibida: true, stockIngresado: true }, orderBy: { id: "asc" } } },
    });
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.id }, select: { total: true, anuladaEn: true } });
    const bases = await c.productoBase.findMany({ where: { id: { in: P.bases } }, orderBy: { id: "asc" }, select: { precio_costo: true, precio_venta: true } });
    const stock = await c.stockLocal.findMany({ where: { localId: dep.id, productoId: { in: P.detalles.map((d) => d.productoLocalId) } }, orderBy: { productoId: "asc" }, select: { cantidad: true } });
    const libro = await c.costoBaseVersion.findMany({ where: { productoBaseId: { in: P.bases } }, orderBy: [{ productoBaseId: "asc" }, { version: "asc" }], select: { tipo: true, precioCosto: true } });
    const decisiones = await c.decisionDePrecioProveedor.findMany({ where: { productoBaseId: { in: P.bases } }, orderBy: { productoBaseId: "asc" }, select: { decision: true, precioFacturado: true, precioPropio: true, costoMaestroObservado: true } });
    const lineas = await c.comprobanteLinea.findMany({
      where: { comprobanteId: P.comprobanteId }, orderBy: { orden: "asc" },
      select: { unidadElegida: true, costoFinalUnitario: true, precioPedidoPrevio: true, claseDiferencia: true, diferenciaPct: true },
    });
    const papel = await c.comprobanteProveedor.findUnique({ where: { id: P.comprobanteId }, select: { estado: true, confirmadoEn: true } });
    return {
      pedido: { estado: pedido.estado, lineas: pedido.detalles.map((d) => [n(d.precioCosto), n(d.cantidadRecibida), n(d.stockIngresado)]) },
      cuenta: cuenta ? { total: n(cuenta.total), anulada: cuenta.anuladaEn != null } : null,
      costos: bases.map((b) => [n(b.precio_costo), n(b.precio_venta)]),
      stock: stock.map((s) => n(s.cantidad)),
      libro: libro.map((v) => [v.tipo, n(v.precioCosto)]),
      elecciones: decisiones.map((d) => [d.decision, n(d.precioFacturado), n(d.precioPropio), n(d.costoMaestroObservado)]),
      renglones: lineas.map((l) => [l.unidadElegida, n(l.costoFinalUnitario), n(l.precioPedidoPrevio), l.claseDiferencia, n(l.diferenciaPct)]),
      papel: { estado: papel.estado, confirmado: papel.confirmadoEn != null },
    };
  }
  const porRenglon = (P) => P.detalles.map((_, i) => ({ renglon: i + 1, costo: i % 2 === 0 ? "papel" : "erp" }));
  const confirmar = (P, extra) => enDos("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, ...extra });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Trabajo: 16, 100 y 300 renglones, masivo y por renglón");
  // ═════════════════════════════════════════════════════════════════════════
  const medidas = [];
  // Lo que cuesta decidir UN renglón por la ruta de la pantalla; sale de C.
  let sentenciasDeLaRuta = 0;
  let rutaPorRenglon = null;
  // Con VOLCAR=archivo, el estado de cada recepción queda escrito para
  // compararlo contra una corrida con otro código (antes y después del lote).
  const volcado = {};
  for (const cuantos of [16, 100, 300]) {
    for (const modo of ["masivo", "por renglón"]) {
      const P = await recepcion(cuantos);
      const args = modo === "masivo" ? { costoMasivo: "papel" } : { renglones: porRenglon(P) };
      const r = await confirmar(P, args);
      requerir(`${cuantos} ${modo}: previsualiza`, !r.vista.error && !!r.vista.datos?.confirmacionId, r.vista.texto.slice(0, 300));
      requerir(`${cuantos} ${modo}: confirma`, r.hecho && !r.hecho.error && r.hecho.datos?.aplicado === true, r.hecho?.texto?.slice(0, 300));
      medidas.push({ cuantos, modo, vista: r.trabajoVista, hecho: r.trabajoHecho });
      console.log(`    ${String(cuantos).padStart(3)} renglones, ${modo.padEnd(11)}: previsualizar ${trabajo(r.trabajoVista)}, aplicar ${trabajo(r.trabajoHecho)}`);
      const e = await estado(P);
      volcado[`${cuantos} ${modo}`] = e;
      igual(`${cuantos} ${modo}: recibido, con la deuda del papel`, [e.pedido.estado, e.cuenta?.total], ["RECIBIDO", cuantos * 1890]);
      const esperado = modo === "masivo" ? P.bases.map(() => 630) : P.bases.map((_, i) => (i % 2 === 0 ? 630 : 600));
      igual(`${cuantos} ${modo}: el costo elegido en cada producto`, e.costos.map((x) => x[0]), esperado);
      igual(`${cuantos} ${modo}: una elección guardada por renglón`, e.elecciones.map((x) => x[0]), modo === "masivo" ? P.bases.map(() => DECISION_DE_PRECIO.ACEPTA_FACTURA) : P.bases.map((_, i) => (i % 2 === 0 ? DECISION_DE_PRECIO.ACEPTA_FACTURA : DECISION_DE_PRECIO.DEJA_EL_MIO)));
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Todo o nada: fallo en el renglón 250 y tiempo vencido");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const P = await recepcion(300);
    const antes = await estado(P);
    const args = { renglones: porRenglon(P) };

    // El fallo: la línea del pedido del renglón 250 no se deja escribir.
    const vista = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, ...args });
    requerir("previsualiza los 300", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 300));
    await trampa(P.detalles[249].id);
    let hecho;
    try {
      hecho = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, ...args, confirmacionId: vista.datos.confirmacionId });
    } finally {
      await sinTrampa();
    }
    ok("con el fallo en el renglón 250, no se aplica", hecho.error === true || hecho.datos?.aplicado !== true, hecho.texto.slice(0, 300));
    igual("y no quedó ninguna elección, ni stock, ni costo, ni deuda: la recepción sigue preparada", await estado(P), antes);

    // El vencimiento: la misma línea tarda más que el tope de la transacción.
    const tope = OPCIONES_TX_CIERRE_CON_PRECIOS.timeout;
    const vista2 = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, ...args });
    requerir("previsualiza otra vez", !vista2.error && !!vista2.datos?.confirmacionId, vista2.texto.slice(0, 300));
    await trampa(P.detalles[249].id, { dormir: Math.ceil(tope / 1000) + 2 });
    let vencido;
    try {
      vencido = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, ...args, confirmacionId: vista2.datos.confirmacionId });
    } finally {
      await sinTrampa();
    }
    ok(`con la transacción vencida (tope de ${tope / 1000} s), no se aplica`, vencido.error === true || vencido.datos?.aplicado !== true, vencido.texto.slice(0, 300));
    // La sesión dormida termina sola y recién ahí se deshace: se espera a que
    // no quede ninguna otra sesión de esta base con una transacción abierta,
    // que es cuando Postgres soltó la fila. Antes eran 3 s fijos.
    for (;;) {
      const [{ abiertas }] = await c.$queryRaw`SELECT count(*)::int AS abiertas FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL`;
      if (abiertas === 0) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    igual("y tampoco quedó nada", await estado(P), antes);

    // Sin la trampa, la misma recepción se confirma entera.
    const bien = await confirmar(P, args);
    ok("después se confirma bien", bien.hecho && !bien.hecho.error && bien.hecho.datos?.aplicado === true, bien.hecho?.texto?.slice(0, 300) ?? bien.vista.texto.slice(0, 300));
    igual("con los 300 renglones", (await estado(P)).pedido.estado, "RECIBIDO");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Lo mismo que la pantalla con los mismos datos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const cuantos = 16;
    const PM = await recepcion(cuantos);
    const PP = await recepcion(cuantos);
    const r = await confirmar(PM, { renglones: porRenglon(PM) });
    requerir("el MCP confirma", r.hecho && !r.hecho.error && r.hecho.datos?.aplicado === true, r.hecho?.texto?.slice(0, 300));
    // La pantalla: la hoja de Corregir decide cada renglón, y el cierre arma
    // el cuerpo con las funciones de la pantalla.
    const conc = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${PP.id}`, { params: { pedidoId: String(PP.id) }, contexto: enDep });
    requerir("la pantalla lee la conciliación", conc.status === 200, json(conc).slice(0, 300));
    for (const [i, f] of conc.grupos.flatMap((g) => g.filas).entries()) {
      const decision = i % 2 === 0 ? DECISION_DE_PRECIO.ACEPTA_FACTURA : DECISION_DE_PRECIO.DEJA_EL_MIO;
      const { resultado: a, trabajo: t } = await contando(() => comoPantalla(uDep, R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
        contexto: enDep, cuerpo: { lineaId: f.lineaId, pedidoId: PP.id, textoCrudo: f.textoCrudo, unidad: f.unidad?.elegida, decision },
      }));
      requerir(`la pantalla decide el renglón ${i + 1}`, a.status === 200 && a.ok, json(a));
      sentenciasDeLaRuta += t.sentencias;
    }
    rutaPorRenglon = sentenciasDeLaRuta / cuantos;
    const conc2 = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${PP.id}`, { params: { pedidoId: String(PP.id) }, contexto: enDep });
    const filas2 = conc2.grupos.flatMap((g) => g.filas);
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: PP.id }, orderBy: { id: "asc" } });
    const contados = Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)]));
    const cuerpo = {
      recibidos: recibidosDelCierre({ filas: filas2, sinComprobante: conc2.sinComprobante ?? [], llegadas: {}, contados }),
      kgRecibidos: kilosDelCierre({ filas: filas2, kgRecibidos: {} }),
      sueltas: sueltasDelCierre({ filas: filas2, sinComprobante: conc2.sinComprobante ?? [], llegadas: {}, contados, sueltas: {} }),
      fisicas: {},
      motivos: {},
      costos: Object.fromEntries(detalles.map((d) => [d.id, Number(d.precioCosto).toFixed(2)])),
      costosExcluidos: costosQueNoSeTocan(filas2),
      pagoAlProveedor: { estado: "PENDIENTE", vencimientoProveedor: null, pago: null },
      nroFactura: null,
      fechaFactura: null,
    };
    const rp = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${PP.id}`, { params: { id: String(PP.id) }, contexto: enDep, cuerpo });
    requerir("la pantalla confirma su gemelo", rp.status === 200 && rp.ok, json(rp).slice(0, 400));
    const [em, ep] = [await estado(PM), await estado(PP)];
    volcado["gemelo del MCP"] = em;
    volcado["gemelo de la pantalla"] = ep;
    if (process.env.VOLCAR) fs.writeFileSync(process.env.VOLCAR, JSON.stringify(volcado, null, 1));
    igual("stock, costos y precios", [em.stock, em.costos], [ep.stock, ep.costos]);
    igual("el libro de costos", em.libro, ep.libro);
    igual("la cuenta por pagar y el pedido", [em.cuenta, em.pedido], [ep.cuenta, ep.pedido]);
    igual("las elecciones guardadas y lo que quedó en cada renglón del papel", [em.elecciones, em.renglones], [ep.elecciones, ep.renglones]);
    // El cierre no marca el papel (lo marca la pantalla de comprobantes): los dos quedan igual.
    igual("el papel queda igual en los dos", em.papel, ep.papel);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A' · El trabajo no crece con una recarga por renglón");
  // ═════════════════════════════════════════════════════════════════════════
  requerir("se midió la ruta de la pantalla", rutaPorRenglon > 0, String(rutaPorRenglon));
  console.log(`    la ruta de la pantalla: ${rutaPorRenglon.toFixed(1)} sentencias por renglón`);
  for (const modo of ["masivo", "por renglón"]) {
    const de = (cuantos) => medidas.find((m) => m.cuantos === cuantos && m.modo === modo);
    const [chico, grande] = [de(16), de(300)];
    for (const paso of ["vista", "hecho"]) {
      const nombre = paso === "vista" ? "previsualizar" : "aplicar";
      const porRenglon = (campo) => (grande[paso][campo] - chico[paso][campo]) / (300 - 16);
      const filas = porRenglon("filas");
      const sentencias = porRenglon("sentencias");
      ok(`${modo}, ${nombre}: cada renglón de más trae menos filas que el universo del proveedor (${TOTAL_PRODUCTOS})`,
        filas < TOTAL_PRODUCTOS, `${filas.toFixed(1)} filas por renglón`);
      ok(`${modo}, ${nombre}: cada renglón de más corre menos sentencias que la ruta de la pantalla`,
        sentencias < rutaPorRenglon, `${sentencias.toFixed(1)} contra ${rutaPorRenglon.toFixed(1)}`);
    }
  }

  console.log("\nTrabajo (previsualizar / aplicar):");
  for (const m of medidas) console.log(`  ${String(m.cuantos).padStart(3)} ${m.modo.padEnd(11)} ${trabajo(m.vista)} / ${trabajo(m.hecho)}`);
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await sinTrampa().catch(() => {});
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-lote-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
  await prismaDeLaApp.$disconnect().catch(() => {});
  await contador.cerrar();
}

// La forma que leen las contrapruebas: cuántas afirmaciones corrieron y cada
// rojo como «✗ [sección] título — …».
console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
process.exit(0);
