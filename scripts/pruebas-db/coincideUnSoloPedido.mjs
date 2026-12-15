// "✓ COINCIDE" ES UN SOLO PEDIDO Y DEVUELVE SOLO SU RENGLÓN, CONTRA POSTGRES
// (2026-12-15).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/coincideUnSoloPedido.mjs
//
// Emanuel: "al tocar Coincide tarda y a veces la pantalla queda colgada". Sobre
// un renglón con el precio por decidir, el toque mandaba aceptar-precio,
// marcar-revisada y la conciliación entera. Ahora la decisión viaja con la
// marca. Lo que se ejerce, por las rutas que llama la pantalla y sobre una
// recepción de 65 renglones con los códigos y textos reales de la Arcor #1085
// preparada por preparar_recepcion_factura:
//
//   A. Un toque sin precio por decidir: la marca y nada más.
//   B. Un toque sobre una baja dentro de la variación: decide "dejar el mío" y
//      marca en el mismo pedido, y devuelve SOLO la fila de ese renglón —la
//      misma que mandaría la conciliación entera—. No escribe ningún costo.
//   C. Una decisión que el servidor rechaza no deja el renglón marcado.
//   D. La recepción sigue igual para confirmar: 64 renglones con producto y
//      solo el 12385 pendiente.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-coincide-un-solo-pedido-0123456789abcdef";
const fs = await import("node:fs");
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { decisionDelCoincide } = await import("../../lib/compras-proveedor/recepcion/tocarCoincide.js");
const { estadoDeLinea, ESTADO_LINEA } = await import("../../lib/compras-proveedor/estadoDeLineaFacturada.js");
const R = {
  marcar: await import("../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
};
const FX = JSON.parse(fs.readFileSync(new URL("../../lib/compras-proveedor/comprobante/arcor1085.fixture.json", import.meta.url), "utf8"));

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
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const h = HERRAMIENTA[publicada];
  const esquema = (await import("zod")).z.object(argumentosDe(h)).strict();
  const valido = esquema.safeParse(args ?? {});
  if (!valido.success) return { error: true, texto: valido.error.message, datos: null };
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: 8313, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto, params } = {}) {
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

const marca = `ci-coincide-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra: la #1085, 65 renglones");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-deposito`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: dep.id, activo: true } });
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Arcor`, creadoEnLocalId: dep.id } });

  // Cada renglón con el producto de su código y su vínculo como en producción.
  // El precio del papel es el del catálogo en los pares; en los impares el
  // catálogo está un 3 % arriba: una baja dentro de la variación, que es el
  // renglón sobre el que el tilde decide "dejar el mío".
  const papel = (k) => 1000 + (k + 1) * 37;
  for (const [k, r] of FX.renglones.entries()) {
    const dueno = FX.productos.find((p) => p[2].includes(r.codigoProveedor));
    if (!dueno) continue;
    const costo = k % 2 === 0 ? papel(k) : Math.round(papel(k) * 1.03 * 100) / 100;
    const base = await c.productoBase.create({ data: { grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: dueno[1], unidad_medida: "unidad", precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true } });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    await c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: base.id, codigoInterno: r.codigoProveedor, descripcionProveedor: dueno[3], activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO" } });
  }
  await c.importacionListaProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, usuarioId: uDep.id, localOperativoId: dep.id, archivoNombre: "lista.xlsx", archivoTamano: 1, archivoHash: marca, parser: "ci", parserVersion: "1", recargoPct: 0, umbralVariacionPct: 10 } });
  const renglones = FX.renglones.map((r, k) => ({ codigoProveedor: r.codigoProveedor, descripcion: r.textoCrudo, cantidad: 6, precioUnitario: papel(k), subtotal: 6 * papel(k) }));
  const prep = await herramienta("preparar_recepcion_factura", uDep, {
    proveedorId: proveedor.id, tipo: "A", puntoVenta: "0001", numero: String(Date.now()).slice(-8), fecha: "2026-12-16", localId: dep.id,
    total: renglones.reduce((a, r) => a + r.subtotal, 0), renglones,
  });
  requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
  const pedidoId = Number(prep.datos.recepcion.pedidoId);
  const lineas = () => c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" }, select: { id: true, codigoProveedor: true, productoLocalId: true, revisadoEnRecepcion: true } });
  igual("65 renglones, 64 con producto", [(await lineas()).length, (await lineas()).filter((l) => l.productoLocalId).length], [65, 64]);

  const conciliacion = async () => {
    const r = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${pedidoId}`, { contexto: enDep, params: { pedidoId: String(pedidoId) } });
    return (r.grupos ?? []).flatMap((g) => g.filas ?? []);
  };
  const filas = await conciliacion();
  requerir("la conciliación trae las 65 filas", filas.length === 65, String(filas.length));
  const igualAlPapel = filas.find((f) => estadoDeLinea(f) === ESTADO_LINEA.COINCIDE && decisionDelCoincide(f) === null);
  const baja = filas.find((f) => estadoDeLinea(f) === ESTADO_LINEA.COINCIDE && decisionDelCoincide(f) === "DEJA_EL_MIO");
  requerir("hay una fila igual al papel y otra con una baja, las dos con el tilde", !!igualAlPapel && !!baja);
  const marcar = (fila, extra = {}) =>
    comoPantalla(uDep, R.marcar, "POST", "/api/compras-proveedor/comprobantes/marcar-revisada", {
      contexto: enDep,
      cuerpo: { lineaId: fila.lineaId, revisada: true, pedidoId, textoCrudo: fila.textoCrudo ?? null, ...extra },
    });
  const costos = async () => (await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { precio_costo: true } })).map((p) => String(p.precio_costo));
  const detalles = async () => (await c.pedidoProveedorDetalle.findMany({ where: { pedidoId }, orderBy: { id: "asc" }, select: { precioCosto: true } })).map((d) => String(d.precioCosto));
  const costosAntes = await costos();
  const detallesAntes = await detalles();

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Un toque sin precio por decidir: la marca y nada más");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await marcar(igualAlPapel);
    igual("contesta bien", [r.status, r.ok], [200, true]);
    ok("y no devuelve filas: no había nada que recalcular", !("filas" in r), json(Object.keys(r)));
    ok("el renglón queda marcado", (await lineas()).find((l) => l.id === igualAlPapel.lineaId)?.revisadoEnRecepcion === true);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Una baja: decide y marca en el mismo pedido, y vuelve solo esa fila");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await marcar(baja, { decision: decisionDelCoincide(baja), unidad: baja.unidad?.elegida });
    igual("contesta bien, con la decisión", [r.status, r.ok, r.decision], [200, true, "DEJA_EL_MIO"]);
    igual("devuelve SOLO la fila de ese renglón", (r.filas ?? []).map((f) => f.lineaId), [baja.lineaId]);
    const fila = r.filas?.[0];
    ok("marcada, y sin precio por decidir", fila?.revisada === true && decisionDelCoincide(fila) === null, json({ revisada: fila?.revisada, decision: fila?.decisionPrecio }));
    const despues = (await conciliacion()).find((f) => f.lineaId === baja.lineaId);
    igual("es la MISMA fila que mandaría la conciliación entera", fila, despues);
    igual("dejar el mío no escribe ningún costo", [await costos(), await detalles()], [costosAntes, detallesAntes]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Si la decisión se rechaza, el renglón no queda marcado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const otraBaja = (await conciliacion()).find((f) => f.lineaId !== baja.lineaId && decisionDelCoincide(f) === "DEJA_EL_MIO");
    requerir("hay otra baja sin tocar", !!otraBaja);
    const r = await marcar(otraBaja, { decision: "CUALQUIERA" });
    igual("se rechaza", [r.status, r.ok], [400, false]);
    ok("y dice por qué", /decisión de precio/.test(r.error ?? ""), r.error);
    ok("y el renglón sigue sin marcar", (await lineas()).find((l) => l.id === otraBaja.lineaId)?.revisadoEnRecepcion === false);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · La recepción sigue igual para confirmar: solo el 12385 pendiente");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const l = await lineas();
    igual("64 con producto y el 12385 sin", [l.filter((x) => x.productoLocalId).length, l.filter((x) => !x.productoLocalId).map((x) => x.codigoProveedor)], [64, ["12385"]]);
    const vista = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: pedidoId });
    ok("la previsualización no confirma y nombra solo el 12385", !vista.datos?.confirmacionId && /^Un renglón no tiene producto vinculado: renglón \d+ «EVOLUTION EXTREME DUO X24u» \(código 12385\)/.test(vista.texto), vista.texto.slice(0, 400));
    igual("sigue preparada", (await c.pedidoProveedor.findUnique({ where: { id: pedidoId }, select: { estado: true } })).estado, "ENVIADO");
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
