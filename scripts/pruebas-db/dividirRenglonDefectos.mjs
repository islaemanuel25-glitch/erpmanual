// DIVIDIR UN RENGLÓN: LOS CUATRO DEFECTOS DE LA AUDITORÍA SOBRE aac1cd3c.
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/dividirRenglonDefectos.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Cada recepción se prepara desde la factura con la herramienta del MCP
// (`preparar_recepcion_factura`), se divide por la RUTA REAL
// (`comprobantes/dividir-renglon`) y se confirma por `recibir/[id]`, como en
// `anularRecepcion.mjs`.
//
//  A. Apagar vínculos: el renglón de código 100 apaga el vínculo del 100 y
//     NO el del código 200, aunque los dos tengan la misma descripción. La
//     vista previa dice cuál se apaga. Sin código, se apaga solo el del texto
//     exacto.
//  B. Control de local: alguien de otro local, aunque su cookie diga el
//     depósito, no divide la recepción del depósito.
//  C. Doble toque: dos divisiones iguales a la vez dejan UNA sola división,
//     y una tercera igual devuelve la que ya está, sin escribir.
//  D. Renglón por caja: "7 cajas x12" son 84 unidades; repartido 3/3/1 cajas
//     (36/36/12 unidades) entra al stock como 36, 36 y 12.
//
// El caso real #915 (Skyy, 84 unidades) se probaba de punta a punta en
// `scripts/mcp/probarMcpContraBase.mjs`, borrado el 2026-12-10 porque no
// corría en `test:db` ni en CI; queda su respuesta en
// `components/compras-proveedor/dividirSkyy915.fixture.json`.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-dividir-renglon-defectos-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");

const R = {
  dividir: await import("../../app/api/compras-proveedor/comprobantes/dividir-renglon/route.js"),
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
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
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: 8102, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-dividir-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  for (const l of [dep, localA]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  // Un encargado de local: NO es administrador, así que su local sale de la sesión.
  const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: ["compras.ver", "compras.crear", "compras.recibir", "productos.ver"] } });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id, dep.id);
  const uA = await usuario("encargado-a", rolEncargado.id, localA.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  /** Un producto del proveedor en el depósito, con 10 de stock. `factor` > 1: se compra por caja. */
  async function producto(nombre, { factor = 1, costo = 1000 } = {}) {
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        unidad_medida: factor > 1 ? "pack" : "unidad", factor_pack: factor, modoCompraProveedor: "BULTO",
        precio_costo: costo, precio_venta: costo * 2, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    return { baseId: base.id, plId: pl.id };
  }
  const vinculo = (p, codigoInterno, descripcionProveedor) =>
    c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: p.baseId, proveedorId: proveedor.id, codigoInterno, descripcionProveedor } });

  let nFactura = 0;
  /** Prepara la recepción desde la factura y devuelve el pedido y el renglón del papel. */
  async function preparar(renglon, total = renglon.subtotal) {
    nFactura += 1;
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "B", numero: `0001-${String(Date.now() % 1e7).padStart(7, "0")}${nFactura}`, fecha: "2026-12-07",
      total, localId: dep.id, renglones: [renglon],
    });
    requerir(`se prepara la recepción ${nFactura}`, !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const linea = await c.comprobanteLinea.findFirst({ where: { comprobante: { pedidoId }, divididaDeId: null }, orderBy: { id: "asc" } });
    return { pedidoId, linea };
  }
  const dividir = (quien, lineaId, partes, { soloVer = false, contexto = enDep } = {}) =>
    comoPantalla(quien, R.dividir, "POST", "/api/compras-proveedor/comprobantes/dividir-renglon", { cuerpo: { lineaId, partes, soloVer }, contexto });
  const partesDe = (lineaId) => c.comprobanteLinea.findMany({ where: { divididaDeId: lineaId }, orderBy: { id: "asc" }, select: { id: true, productoLocalId: true, cantidad: true } });
  const activo = async (v) => (await c.productoCodigoProveedor.findUnique({ where: { id: v.id }, select: { activo: true } })).activo;

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · El renglón de código 100 no apaga el vínculo del código 200");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const rojo = await producto("VODKA ROJO");
    const azul = await producto("VODKA AZUL");
    const v100 = await vinculo(rojo, `100${marca}`, "VODKA SURTIDO");
    const v200 = await vinculo(azul, `200${marca}`, "VODKA SURTIDO");
    const { linea } = await preparar({ codigoProveedor: `100${marca}`, descripcion: "VODKA SURTIDO", cantidad: 12, enQueViene: "unidad", precioUnitario: 1000, subtotal: 12000 });
    const partes = [{ productoId: rojo.baseId, cantidad: 6 }, { productoId: azul.baseId, cantidad: 6 }];
    const vista = await dividir(uDep, linea.id, partes, { soloVer: true });
    requerir("la vista previa contesta", vista.status === 200 && vista.ok === true, json(vista));
    igual("la vista previa dice que se apaga el vínculo del 100, y solo ése", (vista.vinculosQueSeApagan ?? []).map((v) => v.id), [v100.id]);
    ok("y lo dice en palabras", /código 100/.test(vista.vinculosQueSeApagan?.[0]?.texto ?? ""), json(vista.vinculosQueSeApagan));
    const r = await dividir(uDep, linea.id, partes);
    requerir("se divide", r.status === 200 && r.ok === true, json(r));
    igual("el vínculo del código 100 queda de baja", await activo(v100), false);
    igual("el del código 200, con la misma descripción, sigue activo", await activo(v200), true);
  }
  {
    // Sin código: solo el del texto exacto, dentro de ese proveedor.
    const tinto = await producto("GIN TINTO");
    const rosa = await producto("GIN ROSA");
    const exacto = await vinculo(tinto, `G1${marca}`, "GIN SURTIDO");
    const parecido = await vinculo(rosa, `G2${marca}`, "GIN SURTIDO ROSA");
    const { linea } = await preparar({ descripcion: "GIN SURTIDO", cantidad: 10, enQueViene: "unidad", precioUnitario: 1000, subtotal: 10000 });
    const partes = [{ productoId: tinto.baseId, cantidad: 5 }, { productoId: rosa.baseId, cantidad: 5 }];
    const vista = await dividir(uDep, linea.id, partes, { soloVer: true });
    igual("sin código, la vista previa nombra solo el del texto exacto", (vista.vinculosQueSeApagan ?? []).map((v) => v.id), [exacto.id]);
    const r = await dividir(uDep, linea.id, partes);
    requerir("se divide", r.ok === true, json(r));
    igual("se apaga el del texto exacto y no el parecido", [await activo(exacto), await activo(parecido)], [false, true]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Alguien de otro local no divide la recepción del depósito");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const a = await producto("FERNET A");
    const b = await producto("FERNET B");
    const { linea } = await preparar({ codigoProveedor: `F${marca}`, descripcion: "FERNET SURTIDO", cantidad: 8, enQueViene: "unidad", precioUnitario: 1000, subtotal: 8000 });
    const partes = [{ productoId: a.baseId, cantidad: 4 }, { productoId: b.baseId, cantidad: 4 }];
    // Su cookie dice el depósito; su sesión, el local A. Manda la sesión.
    const r = await dividir(uA, linea.id, partes, { contexto: enDep });
    igual("se rechaza con 403", [r.status, r.ok], [403, false]);
    ok("diciendo que es de otra ubicación", /otra ubicación/.test(r.error ?? ""), json(r));
    const vista = await dividir(uA, linea.id, partes, { soloVer: true, contexto: enDep });
    igual("tampoco ve la vista previa", vista.status, 403);
    igual("y el renglón no se dividió", [(await c.comprobanteLinea.findUnique({ where: { id: linea.id } })).divididoEn, (await partesDe(linea.id)).length], [null, 0]);
    const delDeposito = await dividir(uDep, linea.id, partes);
    ok("desde el depósito sí se divide", delDeposito.ok === true, json(delDeposito));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Dos toques iguales dejan una sola división");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const a = await producto("WHISKY A");
    const b = await producto("WHISKY B");
    const { pedidoId, linea } = await preparar({ codigoProveedor: `W${marca}`, descripcion: "WHISKY SURTIDO", cantidad: 10, enQueViene: "unidad", precioUnitario: 1000, subtotal: 10000 });
    const partes = [{ productoId: a.baseId, cantidad: 7 }, { productoId: b.baseId, cantidad: 3 }];
    const [r1, r2] = await Promise.all([dividir(uDep, linea.id, partes), dividir(uDep, linea.id, partes)]);
    ok("las dos contestan bien", r1.ok === true && r2.ok === true, json([r1.status, r1.error, r2.status, r2.error]));
    const hechas = await partesDe(linea.id);
    igual("quedan DOS partes, no cuatro", hechas.length, 2);
    igual("con sus cantidades", hechas.map((p) => n(p.cantidad)), [7, 3]);
    ok("una de las dos dice que ya estaba", [r1, r2].filter((r) => r.yaEstabaDividido === true).length === 1, json([r1.yaEstabaDividido, r2.yaEstabaDividido]));
    const vigentes = await c.comprobanteLinea.count({ where: { comprobante: { pedidoId }, divididoEn: null, divididaDeId: { not: null } } });
    igual("y no hay partes sueltas de una división pisada", vigentes, 2);
    const r3 = await dividir(uDep, linea.id, partes);
    ok("una tercera igual devuelve la que está", r3.ok === true && r3.yaEstabaDividido === true, json(r3));
    igual("con las mismas partes, sin escribir otras", (await partesDe(linea.id)).map((p) => p.id), hechas.map((p) => p.id));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · \"7 cajas x12\" repartido 3/3/1 cajas entra como 36, 36 y 12");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ps = [await producto("GANCIA A", { factor: 12, costo: 12000 }), await producto("GANCIA B", { factor: 12, costo: 12000 }), await producto("GANCIA C", { factor: 12, costo: 12000 })];
    const { pedidoId, linea } = await preparar({
      codigoProveedor: `GA${marca}`, descripcion: "GANCIA SURTIDO", cantidad: 7, enQueViene: "bulto", unidadesPorBulto: 12, precioUnitario: 12000, subtotal: 84000,
    });
    igual("el renglón del papel trae 7 cajas de 12", [n(linea.cantidad), linea.enQueViene], [7, "bulto de 12"]);
    const partes = [{ productoId: ps[0].baseId, cantidad: 36 }, { productoId: ps[1].baseId, cantidad: 36 }, { productoId: ps[2].baseId, cantidad: 12 }];
    const vista = await dividir(uDep, linea.id, partes, { soloVer: true });
    requerir("la vista previa contesta", vista.status === 200 && vista.ok === true, json(vista));
    igual("el total del renglón son 84 unidades", vista.renglonDelPapel?.cantidadEnUnidades, 84);
    igual("y lo dice: 84 unidades (7 cajas x12)", vista.renglonDelPapel?.textoDeLaCantidad, "84 unidades (7 cajas x12)");
    igual("la vista previa cierra", vista.sePuedeGuardar, true);
    const r = await dividir(uDep, linea.id, partes);
    requerir("se divide 36/36/12", r.status === 200 && r.ok === true, json(r));
    igual("las partes van en unidades", (await partesDe(linea.id)).map((p) => n(p.cantidad)), [36, 36, 12]);
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId }, select: { id: true, cantidad: true, productoLocalId: true } });
    igual("cada parte, en la presentación de su producto: 3, 3 y 1 cajas", ps.map((p) => n(detalles.find((d) => d.productoLocalId === p.plId)?.cantidad)), [3, 3, 1]);

    // Confirmar, como `HojaCerrarRecepcion`.
    const g = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${pedidoId}`, { params: { pedidoId: String(pedidoId) }, contexto: enDep });
    const pideTotal = !totalDeLasFacturasDelCierre((g.grupos || []).map((x) => x?.comprobante?.totalAPagar ?? null)).completo;
    const conf = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${pedidoId}`, {
      params: { id: String(pedidoId) },
      contexto: enDep,
      cuerpo: {
        recibidos: Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)])),
        pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: pideTotal ? "84000" : undefined, totalConfirmado: pideTotal ? true : undefined },
      },
    });
    requerir("se confirma la recepción", conf.status === 200 && conf.ok, `${conf.status} ${conf.error ?? json(conf)}`);
    const stock = [];
    for (const p of ps) stock.push(n((await c.stockLocal.findFirst({ where: { localId: dep.id, productoId: p.plId } })).cantidad));
    igual("el stock sube 36, 36 y 12 (de 10 a 46, 46 y 22)", stock, [46, 46, 22]);
  }
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
