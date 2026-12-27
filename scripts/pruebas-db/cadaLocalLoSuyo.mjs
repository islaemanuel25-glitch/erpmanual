// CADA LOCAL VE Y TOCA SOLO LO SUYO, CONTRA POSTGRES (2026-12-27).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- cadaLocalLoSuyo
//
// Dos locales y el depósito, cada uno con un producto propio. El Excel de
// productos y su vuelta (import/apply), subir al depósito, e importar clientes
// sin permiso de editar. Los papeles de compras están en
// `papelesPorUbicacion.mjs`.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-cada-local-lo-suyo-0123456789";

const XLSX = await import("xlsx");
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { mensajeProductoAjeno } = await import("../../lib/productos/propiedadCosto.js");

const API = "../../app/api";
const R = {
  excel: await import(`${API}/productos/export/route.js`),
  importar: await import(`${API}/productos/import/apply/route.js`),
  promover: await import(`${API}/productos/promover-a-deposito/route.js`),
  clientes: await import(`${API}/clientes/import/apply/route.js`),
};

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

/** Una ruta como la llama la pantalla. El Excel vuelve con sus filas. */
async function llamar(quien, handler, cuerpo) {
  const u = await leerUsuario(c, quien.usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, quien.contexto), "content-type": "application/json" };
  const req = new NextRequest("http://ci/api/x", { method: "POST", headers, body: json(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler.POST(req);
    await flushAuditoria(c, getStore());
  });
  if ((res.headers.get("content-type") ?? "").includes("json")) return { status: res.status, datos: await res.json() };
  const libro = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: "buffer" });
  return { status: res.status, filas: XLSX.utils.sheet_to_json(libro.Sheets[libro.SheetNames[0]], { defval: "" }) };
}

/** Lo guardado de esos productos: ficha, fichas por local y stock. */
const fichas = (ids) =>
  c.productoBase.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, include: { locales: { orderBy: { id: "asc" }, include: { stock: true } } } });

const marca = `ci-lo-suyo-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const localA = await c.local.create({ data: { nombre: `${marca}-A`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-B`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-dep`, es_deposito: true } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });

  const rol = (n, permisos) => c.rol.create({ data: { nombre: `${marca}-${n}`, permisos } });
  const encargado = await rol("encargado", ["productos.ver", "productos.editar", "productos.importar", "costos.ver", "clientes.crear", "clientes.editar"]);
  const soloCrea = await rol("solo-crea", ["clientes.crear"]);
  const rolAdmin = await rol("admin", ["*"]);
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const en = (local) => ({ localId: local.id, esDeposito: local.id === dep.id });
  const A = { nombre: "el local A", contexto: null, usuario: await usuario("a", encargado.id, localA.id) };
  const B = { nombre: "el local B", contexto: null, usuario: await usuario("b", encargado.id, localB.id) };
  const D = { nombre: "el depósito", contexto: en(dep), usuario: await usuario("dep", encargado.id, dep.id) };
  const admin = await usuario("admin", rolAdmin.id, null);
  const adminEn = (local) => ({ nombre: `el administrador en ${local.nombre}`, contexto: en(local), usuario: admin });

  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-prov`, creadoEnLocalId: dep.id } });
  const categoria = await c.categoria.create({ data: { nombre: `${marca}-cat` } });
  /** Un producto con la ficha en su local; el del depósito, en los tres. */
  async function producto(nombre, dueno, { activo = true, filtros = {} } = {}) {
    const b = await c.productoBase.create({
      data: { grupoId: grupo.id, creadoEnLocalId: dueno?.id ?? null, nombre: `${nombre} ${marca}`, unidad_medida: "unidad", precio_costo: 100, precio_venta: 200, margen: 100, activo, ...filtros },
    });
    for (const l of !dueno || dueno.id === dep.id ? [localA, localB, dep] : [dueno]) {
      const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo, precio_costo: 100, precio_venta: 200, margen: 100 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: 5 } });
    }
    return b;
  }
  const filtrado = { proveedor_id: proveedor.id, categoria_id: categoria.id };
  const deA = await producto("DE A", localA, { filtros: filtrado });
  const deAInactivo = await producto("DE A INACTIVO", localA, { activo: false });
  const deB = await producto("DE B", localB, { filtros: filtrado });
  const delDep = await producto("DEL DEPOSITO", dep, { filtros: filtrado });
  const sinDueno = await producto("VIEJO SIN DUEÑO", null);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · El Excel trae lo de la ubicación y lo del depósito");
  // ═════════════════════════════════════════════════════════════════════════
  const ids = async (quien, cuerpo = {}) => {
    const r = await llamar(quien, R.excel, cuerpo);
    return r.filas?.map((f) => f.id).sort((x, y) => x - y) ?? r;
  };
  const enTodos = [delDep.id, sinDueno.id];
  igual("A: lo suyo, activo o no, y lo del depósito", await ids(A), [deA.id, deAInactivo.id, ...enTodos]);
  igual("B: lo suyo y lo del depósito", await ids(B), [deB.id, ...enTodos]);
  igual("el depósito: solo lo del depósito", await ids(D), enTodos);
  igual("el administrador, según dónde está parado", [await ids(adminEn(localA)), await ids(adminEn(dep))], [[deA.id, deAInactivo.id, ...enTodos], enTodos]);
  igual("con proveedor y categoría sigue filtrando", await ids(A, { proveedorId: proveedor.id, categoriaId: categoria.id }), [deA.id, delDep.id]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · La vuelta: import/apply no toca lo exclusivo de otro local");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const fila = (fila, productoBaseId, nombre) => ({ fila, accion: productoBaseId ? "actualizar" : "crear", productoBaseId, nombre, unidad_medida: "unidad", precio_costo: 111, precio_venta: 333, margen: 200, activo: true, stock_inicial: productoBaseId ? null : 4 });
    for (const quien of [B, D, adminEn(localB)]) {
      const antes = await fichas([deA.id]);
      const nuevo = `NUEVO DE ${quien.nombre} ${marca}`;
      const r = await llamar(quien, R.importar, { productos: [fila(2, deA.id, "PISADO"), fila(3, delDep.id, delDep.nombre), fila(4, undefined, nuevo)] });
      igual(`${quien.nombre}: el de A da error y los otros dos entran`, [r.status, r.datos.creados, r.datos.actualizados, r.datos.detalles?.map((d) => [d.fila, d.error])], [200, 1, 1, [[2, "Producto fuera de tu alcance"]]]);
      igual(`${quien.nombre}: el de A quedó igual, sin ficha nueva`, await fichas([deA.id]), antes);
      igual(`${quien.nombre}: el nuevo está`, await c.productoBase.count({ where: { nombre: nuevo } }), 1);
    }
    const enB = await c.productoLocal.findFirst({ where: { baseId: delDep.id, localId: localB.id } });
    igual("el del depósito tomó el precio en B", Number(enB.precio_venta), 333);
    const propio = await llamar(A, R.importar, { productos: [fila(2, deA.id, `DE A NUEVO ${marca}`)] });
    igual("A actualiza el suyo", [propio.datos.actualizados, (await fichas([deA.id]))[0].nombre], [1, `DE A NUEVO ${marca}`]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Al depósito lo sube su dueño");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await fichas([deA.id]);
    for (const quien of [B, D, adminEn(localB), adminEn(dep)]) {
      const r = await llamar(quien, R.promover, { baseId: deA.id });
      igual(`${quien.nombre} recibe 403`, r, { status: 403, datos: { ok: false, error: mensajeProductoAjeno() } });
    }
    igual("y el producto quedó igual", await fichas([deA.id]), antes);
    igual("A sube el suyo", await llamar(A, R.promover, { baseId: deA.id }), { status: 200, datos: { ok: true, yaEraDeposito: false } });
    const [subido] = await fichas([deA.id]);
    igual("quedó del depósito y en las tres ubicaciones", [subido.creadoEnLocalId, subido.locales.map((l) => l.localId).sort((x, y) => x - y)], [dep.id, [localA.id, localB.id, dep.id].sort((x, y) => x - y)]);
    igual("el administrador parado en B sube el de B", (await llamar(adminEn(localB), R.promover, { baseId: deB.id })).datos, { ok: true, yaEraDeposito: false });
    for (const quien of [A, D]) igual(`el que ya es del depósito, desde ${quien.nombre}, como siempre`, await llamar(quien, R.promover, { baseId: delDep.id }), { status: 200, datos: { ok: true, yaEraDeposito: true } });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Importar clientes: pisar uno que existe es editarlo");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const cajero = { nombre: "sin editar", contexto: null, usuario: await usuario("caja", soloCrea.id, localA.id) };
    const [vip, moroso] = [await c.tagCliente.create({ data: { localId: localA.id, nombre: "vip" } }), await c.tagCliente.create({ data: { localId: localA.id, nombre: "moroso" } })];
    const existente = await c.cliente.create({ data: { grupoId: grupo.id, localId: localA.id, nombre: "Existente", telefono: "111", limiteCredito: 1000, tags: { create: [{ tagId: vip.id }] } } });
    const leer = () => c.cliente.findUnique({ where: { id: existente.id }, include: { tags: true } });
    const archivo = (telefono) => ({
      decisions: [{ row: 2, action: "update", targetClienteId: existente.id }, { row: 3, action: "create" }],
      filasData: [
        { row: 2, data: { nombre: "Pisado", telefono: "111", limiteCredito: 999999, tags: "moroso" } },
        { row: 3, data: { nombre: `Nuevo ${telefono}`, telefono, tags: "vip" } },
      ],
    });
    const antes = await leer();
    const sin = await llamar(cajero, R.clientes, archivo("222"));
    igual("sin editar: el nuevo entra y el existente da error", [sin.status, sin.datos.resumen], [200, { creados: 1, actualizados: 0, skipped: 0, errores: 1, total: 2 }]);
    igual("con su motivo", sin.datos.detalle?.find((d) => d.row === 2)?.error, "Este cliente ya existe y no tenés permiso para editarlo.");
    igual("el existente quedó igual, con sus etiquetas", await leer(), antes);
    igual("el nuevo tiene la suya", (await c.cliente.findFirst({ where: { localId: localA.id, telefono: "222" }, include: { tags: true } }))?.tags.map((t) => t.tagId), [vip.id]);

    const con = await llamar(A, R.clientes, archivo("333"));
    const despues = await leer();
    igual("con los dos permisos, como siempre", [con.datos.resumen, despues.nombre, Number(despues.limiteCredito), despues.tags.map((t) => t.tagId)], [{ creados: 1, actualizados: 1, skipped: 0, errores: 0, total: 2 }, "Pisado", 999999, [moroso.id]]);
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
