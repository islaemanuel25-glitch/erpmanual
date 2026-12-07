// LA BITÁCORA ANOTA LO QUE QUEDÓ EN LA BASE, Y SOLO ESO (2026-12-07).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/bitacoraSoloLoQueQuedo.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Dos hallazgos de la auditoría sobre 63a62c5, con el interceptor REAL
// (`lib/prisma.js`, el cliente extendido que usan las rutas):
//
//  1. Las rutas que guardan pidiendo de vuelta pocos campos (`select`):
//     marcar revisada una línea del papel, corregir un comprobante, fusionar
//     sus hojas, guardar la lectura y editar un operador. Antes la fila de la
//     línea salía como "Comprobante #NaN" —el comprobante se leía del
//     "después", que no lo trae— y cada campo que la escritura no devolvió se
//     mostraba como "valor → vacío". La fila tiene que nombrar el comprobante
//     correcto y mostrar SOLO campos que de verdad cambiaron en la base.
//
//     Cada caso corre con la forma real de su escritura: marcar revisada y
//     editar operador por su RUTA; fusionar las hojas con `fusionarHojas`, la
//     función que usan las dos rutas que fusionan; corregir y guardar la
//     lectura con la escritura exacta que hacen (mismo `data`, mismo
//     `select`, adentro de una transacción), porque sus rutas piden antes una
//     lectura del papel por IA que acá no hay.
//
//  2. Una escritura adentro de una transacción que después se cae no deja
//     fila: un costo, un alta, un borrado. Una que queda deja UNA sola, igual
//     que antes. Y las operaciones que registran su propia fila adentro de la
//     transacción (`registrarEnBitacora` con `absorbe`) siguen dejando una
//     sola, y ninguna si se caen.
//
// "Que cambió de verdad" se mide contra la base: la fila de la base antes y
// después de la operación, leída con un cliente sin interceptor. Un campo de
// la Bitácora que no está entre los que difieren es un campo falso.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-bitacora-solo-lo-que-quedo-0123456789";

const prisma = (await import("../../lib/prisma.js")).default;
const { flushAuditoria, registrarEnBitacora } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { labelDe } = await import("../../lib/auditoria/formato.js");
const { fusionarHojas } = await import("../../lib/compras-proveedor/comprobante/fusionarHojas.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");

const R = {
  marcarRevisada: await import("../../app/api/compras-proveedor/comprobantes/marcar-revisada/route.js"),
  editarOperador: await import("../../app/api/operador/editar/route.js"),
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

const B = "http://ci/api";
async function pedir(ruta, url, cookie, cuerpo) {
  const req = new Request(url, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(cuerpo ?? {}) });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  const r = await ruta.POST(req);
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
}

/**
 * Corre `fn` como un pedido —con su contexto de auditoría— y vuelca el buffer
 * al final, como lo hace `after()` en la app. Devuelve lo que dio `fn` (o el
 * error, si se cayó) y las filas que ese pedido dejó en la Bitácora.
 */
async function comoUnPedido(fn) {
  const desde = (await c.auditoriaBitacora.aggregate({ _max: { id: true } }))._max.id ?? 0;
  let resultado;
  let error = null;
  await conAuditoriaPropia(async () => {
    try { resultado = await fn(); } catch (e) { error = e; }
    await flushAuditoria(c, getStore());
  });
  const filas = await c.auditoriaBitacora.findMany({ where: { id: { gt: desde } }, orderBy: { id: "asc" } });
  return { resultado, error, filas };
}

const campos = (fila) => (fila?.cambios ?? []).flatMap((x) => x.campos ?? []);

const IGNORADOS = new Set(["id", "updatedAt", "createdAt"]);
const comparable = (v) => (v instanceof Date ? v.toISOString() : v != null && typeof v === "object" && typeof v.toFixed === "function" ? v.toString() : v);
/** Los rótulos de los campos que de verdad difieren entre dos lecturas de una fila. */
function rotulosQueCambiaron(antes, despues) {
  const out = new Set();
  for (const k of new Set([...Object.keys(antes ?? {}), ...Object.keys(despues ?? {})])) {
    if (IGNORADOS.has(k)) continue;
    if (json(comparable(antes?.[k] ?? null)) !== json(comparable(despues?.[k] ?? null))) out.add(labelDe(k));
  }
  return out;
}
/** Cada campo de la fila es un cambio real; y los que se esperan, están. */
function soloCambiosReales(t, fila, reales, esperados = []) {
  const mostrados = campos(fila).map((x) => x.label);
  const falsos = mostrados.filter((l) => !reales.has(l));
  ok(`${t}: no muestra campos que no cambiaron`, falsos.length === 0, `falsos: ${json(falsos)} · mostrados: ${json(mostrados)}`);
  const faltan = esperados.map(labelDe).filter((l) => !mostrados.includes(l));
  ok(`${t}: muestra lo que cambió`, mostrados.length > 0 && faltan.length === 0, `faltan: ${json(faltan)} · mostrados: ${json(mostrados)}`);
}

const marca = `ci-solo-quedo-${Date.now()}`;
const firmar = (u, localId) =>
  jwt.sign(
    { id: u.id, nombre: u.nombre, email: u.email, rolId: u.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId, esDeposito: false },
    process.env.AUTH_SECRET,
    { expiresIn: "1h" }
  );

try {
  // ── Siembra (directa, sin interceptor) ─────────────────────────────────────
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-mini`, tipo: "local" } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await c.configuracionLocal.create({ data: { localId: local.id } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const cuenta = await c.usuario.create({
    data: { nombre: `${marca}-cuenta`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
  });
  const sesion = `erpazul_sesion=${firmar(cuenta, local.id)}`;
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-proveedor` } });
  const prod = await crearProductoVendible(c, { grupoId: grupo.id, localId: local.id, nombre: `${marca}-yerba`, precioVenta: 1000, precioCosto: 600, stock: 10 });

  let nPapel = 0;
  const papel = async (extra = {}) => {
    nPapel += 1;
    return c.comprobanteProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, localOperativoId: local.id, estado: "CIERRA", lineasTranscriptas: 1, ...extra },
    });
  };
  const renglon = (comprobanteId, orden = 1) =>
    c.comprobanteLinea.create({
      data: { comprobanteId, orden, textoCrudo: `${marca} renglon ${nPapel}-${orden}`, cantidad: 2, netoUnitario: 500, subtotalImpreso: 1000 },
    });
  const filaComprobante = (id) => c.comprobanteProveedor.findUnique({ where: { id } });
  const filaRenglon = (id) => c.comprobanteLinea.findUnique({ where: { id } });
  const sinNaN = (filas) => filas.every((f) => f.entidadId !== "NaN" && !(f.cambios ?? []).some((x) => x.id === "NaN"));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Marcar revisada una línea del papel (por su ruta)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const comp = await papel();
    const linea = await renglon(comp.id);
    const antes = await filaRenglon(linea.id);
    const { resultado: r, filas } = await comoUnPedido(() =>
      pedir(R.marcarRevisada, `${B}/compras-proveedor/comprobantes/marcar-revisada`, sesion, { lineaId: linea.id, revisada: true })
    );
    requerir("marcar revisada contesta ok", r?.ok === true, json(r));
    const despues = await filaRenglon(linea.id);
    igual("deja UNA fila", filas.length, 1);
    igual("la fila nombra el comprobante de la línea, no NaN", [filas[0]?.entidad, filas[0]?.entidadId, filas[0]?.entidadNombre], ["Comprobante", String(comp.id), `Comprobante #${comp.id}`]);
    soloCambiosReales("marcar revisada", filas[0], rotulosQueCambiaron(antes, despues), ["revisadoEnRecepcion"]);
    ok("ningún campo 'pasa a vacío'", campos(filas[0]).every((x) => x.despues != null && x.despues !== ""), json(campos(filas[0])));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · Corregir un comprobante (su escritura exacta)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const comp = await papel({ diferenciaCentavos: 150, estado: "DIFIERE" });
    const antes = await filaComprobante(comp.id);
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction((tx) =>
        tx.comprobanteProveedor.update({
          where: { id: comp.id },
          data: { estado: "CIERRA", diferenciaCentavos: null },
          select: { id: true, estado: true, diferenciaCentavos: true },
        })
      )
    );
    requerir("la corrección se guarda", !error, error?.message);
    const despues = await filaComprobante(comp.id);
    igual("deja UNA fila, del comprobante", [filas.length, filas[0]?.entidadId], [1, String(comp.id)]);
    soloCambiosReales("corregir", filas[0], rotulosQueCambiaron(antes, despues), ["estado"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Guardar la lectura (su escritura exacta)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const comp = await papel({ estado: "PENDIENTE_LECTURA", lineasTranscriptas: null });
    const antes = await filaComprobante(comp.id);
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction((tx) =>
        tx.comprobanteProveedor.update({
          where: { id: comp.id },
          data: { estado: "CIERRA", diferenciaCentavos: 0, lineasTranscriptas: 3, leidoEn: new Date(), intentosLectura: { increment: 1 }, usoRespaldo: false, motivoPaseRespaldo: null },
          select: { id: true, estado: true, diferenciaCentavos: true, intentosLectura: true },
        })
      )
    );
    requerir("la lectura se guarda", !error, error?.message);
    const despues = await filaComprobante(comp.id);
    igual("deja UNA fila, del comprobante", [filas.length, filas[0]?.entidadId], [1, String(comp.id)]);
    // `lineasTranscriptas` y `leidoEn` cambiaron y la escritura no los
    // devolvió: la fila tiene que mostrarlos igual, leídos de la base.
    soloCambiosReales("guardar la lectura", filas[0], rotulosQueCambiaron(antes, despues), ["estado", "intentosLectura", "lineasTranscriptas"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · Fusionar las hojas de un papel (fusionarHojas)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const destino = await papel({ estado: "CARGADO" });
    const l1 = await renglon(destino.id, 1);
    const otra = await papel({ estado: "CARGADO" });
    const l2 = await renglon(otra.id, 1);
    const antesDestino = await filaComprobante(destino.id);
    const antesL2 = await filaRenglon(l2.id);
    const { resultado: r, filas, error } = await comoUnPedido(() => prisma.$transaction((tx) => fusionarHojas(tx, [destino.id, otra.id])));
    requerir("la fusión sale", !error && r?.ok === true, error?.message ?? json(r));
    const reales = new Set([...rotulosQueCambiaron(antesDestino, await filaComprobante(destino.id)), ...rotulosQueCambiaron(antesL2, await filaRenglon(l2.id))]);
    ok("ninguna fila es de 'Comprobante #NaN'", sinNaN(filas), json(filas.map((f) => [f.entidadId, f.entidadNombre])));
    igual("deja UNA fila, del comprobante que queda", [filas.length, filas[0]?.entidadId], [1, String(destino.id)]);
    soloCambiosReales("fusionar", filas[0], reales, ["comprobanteId"]);
    igual("el renglón del destino sigue en su papel", (await filaRenglon(l1.id)).comprobanteId, destino.id);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · Editar un operador (por su ruta)");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const op = await c.operadorLocal.create({ data: { nombre: `${marca}-Caro`, pinHash: "x".repeat(20), localId: local.id } });
    const antes = await c.operadorLocal.findUnique({ where: { id: op.id } });
    const { resultado: r, filas } = await comoUnPedido(() =>
      pedir(R.editarOperador, `${B}/operador/editar`, sesion, { id: op.id, nombre: `${marca}-Carolina` })
    );
    requerir("editar contesta ok", r?.ok === true, json(r));
    const despues = await c.operadorLocal.findUnique({ where: { id: op.id } });
    igual("deja UNA fila operador.editar", [filas.length, filas[0]?.accion, filas[0]?.entidadId], [1, "operador.editar", String(op.id)]);
    soloCambiosReales("editar operador", filas[0], rotulosQueCambiaron(antes, despues), ["nombre"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · Lo que se deshizo con su transacción no queda");
  // ═════════════════════════════════════════════════════════════════════════
  const costoDe = async () => Number((await c.productoBase.findUnique({ where: { id: prod.baseId }, select: { precio_costo: true } })).precio_costo);
  {
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.productoBase.update({ where: { id: prod.baseId }, data: { precio_costo: 777 } });
        throw new Error("se cae después de escribir el costo");
      })
    );
    ok("la transacción se cayó", error?.message === "se cae después de escribir el costo", error?.message);
    igual("el costo quedó como estaba", await costoDe(), 600);
    igual("y no queda ninguna fila", filas.map((f) => f.accion), []);
  }
  {
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.operadorLocal.create({ data: { nombre: `${marca}-fantasma`, pinHash: "x".repeat(20), localId: local.id } });
        throw new Error("se cae después de crear");
      })
    );
    ok("la transacción se cayó", Boolean(error));
    igual("un alta deshecha no deja fila", filas.map((f) => f.accion), []);
  }
  {
    const rolABorrar = await c.rol.create({ data: { nombre: `${marca}-rol-a-borrar`, permisos: [] } });
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.rol.delete({ where: { id: rolABorrar.id } });
        throw new Error("se cae después de borrar");
      })
    );
    ok("la transacción se cayó", Boolean(error));
    ok("el rol sigue", Boolean(await c.rol.findUnique({ where: { id: rolABorrar.id } })));
    igual("un borrado deshecho no deja fila", filas.map((f) => f.accion), []);
  }
  {
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.productoBase.update({ where: { id: prod.baseId }, data: { precio_costo: 777 } });
        await registrarEnBitacora(tx, { accion: "prueba.operacion", entidad: "Producto", entidadId: prod.baseId, entidadNombre: "x", cambios: [], absorbe: ["ProductoBase"] });
        throw new Error("se cae después de registrar");
      })
    );
    ok("la transacción se cayó", Boolean(error));
    igual("ni la fila de la operación ni la del interceptor", filas.map((f) => f.accion), []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · Lo que quedó deja UNA fila, como antes");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.productoBase.update({ where: { id: prod.baseId }, data: { precio_costo: 650 } });
      })
    );
    requerir("el cambio de costo sale", !error, error?.message);
    igual("el costo quedó en 650", await costoDe(), 650);
    igual("deja UNA fila producto.editar del producto", filas.map((f) => [f.accion, f.entidadId]), [["producto.editar", String(prod.baseId)]]);
    const costo = campos(filas[0]).find((x) => x.label === labelDe("precio_costo"));
    ok("con el costo de 600 a 650", costo && Number(String(costo.antes).replace(/[^\d,]/g, "").replace(",", ".")) === 600 && Number(String(costo.despues).replace(/[^\d,]/g, "").replace(",", ".")) === 650, json(costo));
  }
  {
    const { filas, error } = await comoUnPedido(() =>
      prisma.$transaction(async (tx) => {
        await tx.productoBase.update({ where: { id: prod.baseId }, data: { precio_costo: 700 } });
        await registrarEnBitacora(tx, { accion: "prueba.operacion", entidad: "Producto", entidadId: prod.baseId, entidadNombre: "x", cambios: [], absorbe: ["ProductoBase"] });
      })
    );
    requerir("la operación sale", !error, error?.message);
    igual("deja UNA fila, la de la operación, sin la del interceptor", filas.map((f) => f.accion), ["prueba.operacion"]);
  }
} catch (e) {
  fallas.push(`[excepción] ${e.stack || e.message}`);
  console.error(e);
} finally {
  await prisma.$disconnect().catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
