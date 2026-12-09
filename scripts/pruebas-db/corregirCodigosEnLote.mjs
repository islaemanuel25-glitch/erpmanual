// CORREGIR CÓDIGOS EN LOTE, CONTRA POSTGRES (2026-12-09).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/corregirCodigosEnLote.mjs
//
// En producción, corregir_codigo_proveedor con 16 operaciones sobre Arcor
// venció la transacción (6966 ms contra el tope de 5000 de Prisma) tres veces.
// Lo lento era el plan: reconstruía el índice de códigos del proveedor una vez
// por vínculo, en cada operación (`formasEnElIndice`). Esta prueba lo corre
// por el MCP —`ejecutarHerramienta`, lo mismo que el servidor— sobre un
// proveedor armado como Arcor, con 1.500 vínculos guardados con el prefijo
// "10" que el papel no imprime:
//
//   · 1, 8, 16, 25, 50 y 100 operaciones: aplican todas, la respuesta trae
//     todos los pasos y cada aplicación, de punta a punta por el MCP, entra en
//     el tope (`OPCIONES_TX_CORRECCION`); la mitad del tope sobre la
//     transacción sola la vigila `topesDeTransaccion.mjs`;
//   · un conflicto en la operación 50 de 100 —al previsualizar y entre la
//     previsualización y la confirmación—: no aplica ninguna, la base queda
//     idéntica y el mensaje nombra la operación;
//   · previsualizar y aplicar dan el mismo plan con los mismos datos;
//   · una transacción que vence (simulada con un bloqueo de otra transacción
//     sobre una fila del proveedor): el mensaje dice cuántas operaciones y
//     cuánto tardó, no dice "probá de nuevo", no deja nada a medias, y el
//     error queda registrado con la empresa del localId que eligió un
//     administrador sin ubicación;
//   · sin permiso y con la confirmación ya usada: dicen que no se cambió nada.
//
// La siembra va directo, como en las demás pruebas del MCP: no hay operación de
// la aplicación que siembre un vínculo sin pasar por una factura. NO se corre
// contra producción: `clientePrisma.mjs` en ESCRITURA exige host local y
// NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-corregir-en-lote-0123456789abcdef";

const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { instalarCapturaDeConsola } = await import("../../lib/diagnostico/registroDeErrores.js");
const { OPCIONES_TX_CORRECCION } = await import("../../lib/proveedores/identidad/correccionDeCodigosServer.js");
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const rutaCorregir = await import("../../app/api/proveedores/codigos-vinculos/corregir/route.js");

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
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

const ORIGEN = "http://ci";
const CONEXION = 8209;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
const NOMBRE = "corregir_codigo_proveedor";

/** Corre la herramienta como el usuario; sin confirmacionId, la previsualización. */
async function herramienta(usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = args?.confirmacionId ? NOMBRE : `previsualizar_${NOMBRE}`;
  const t = performance.now();
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada], args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const ms = performance.now() - t;
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos, ms };
}

/** La ruta de corregir como la llama una pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function ruta(usuario, cuerpo, local) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, { localId: local.id, esDeposito: true }), "content-type": "application/json" };
  const req = new NextRequest(new URL("/api/proveedores/codigos-vinculos/corregir", ORIGEN), { method: "POST", headers, body: JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await rutaCorregir.POST(req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-corrlote-${Date.now()}`;
const VINCULOS = 1500;
const LIBRES = 700;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra: un proveedor como Arcor, con 1.500 vínculos");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-ver`, permisos: ["productos.ver"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  // El de producción: administrador SIN ubicación, que elige la empresa con localId.
  const uAdmin = await usuario("admin", rolAdmin.id, null);
  const uVer = await usuario("ver", rolVer.id, dep.id);

  const arcor = await c.proveedor.create({
    data: { nombre: `${marca} Arcor`, creadoEnLocalId: dep.id, listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true },
  });
  await c.productoBase.createMany({
    data: Array.from({ length: VINCULOS + LIBRES }, (_, i) => ({
      grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} Producto ${i}`, codigo_barra: `78${String(Date.now()).slice(-5)}${String(i).padStart(6, "0")}`,
      unidad_medida: "unidad", precio_costo: 1000, precio_venta: 1300, margen: 30, redondeo_100: false, activo: true, proveedor_id: arcor.id,
    })),
  });
  const productos = await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true } });
  const codigoDe = (i) => `10${String(1000 + i).padStart(5, "0")}`; // 1001000, 1001001…: como Arcor
  await c.productoCodigoProveedor.createMany({
    data: productos.slice(0, VINCULOS).map((p, i) => ({
      grupoId: grupo.id, proveedorId: arcor.id, productoBaseId: p.id, codigoInterno: codigoDe(i), descripcionProveedor: `ARTICULO ${i}`,
      activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO",
    })),
  });
  requerir("sembrado", (await c.productoCodigoProveedor.count({ where: { grupoId: grupo.id, proveedorId: arcor.id } })) === VINCULOS);

  const vinculados = productos.slice(0, VINCULOS);
  const libres = productos.slice(VINCULOS);
  const P = { proveedorId: arcor.id, localId: dep.id };
  /** El estado completo de lo que la corrección puede tocar, comparable. */
  const foto = async () =>
    json({
      vinculos: await c.productoCodigoProveedor.findMany({ where: { grupoId: grupo.id, proveedorId: arcor.id }, orderBy: { id: "asc" }, select: { id: true, productoBaseId: true, codigoInterno: true, activo: true, descripcionProveedor: true, confirmadaEn: true } }),
      bitacora: await c.auditoriaBitacora.count({ where: { grupoId: grupo.id } }),
    });

  // Cada tanda usa productos y códigos que ninguna otra tocó: la mitad agrega un
  // código nuevo a un producto sin vínculo, la otra mitad da de baja uno.
  let proximoLibre = 0;
  let proximoVinculado = 0;
  let codigoNuevo = 0;
  function tanda(n) {
    const ops = [];
    for (let i = 0; i < n; i++) {
      if (i % 2 === 0) ops.push({ tipo: "agregar", productoId: libres[proximoLibre++].id, codigo: `20${String((codigoNuevo += 1)).padStart(5, "0")}` });
      else { const j = proximoVinculado++; ops.push({ tipo: "quitar", productoId: vinculados[j].id, codigo: codigoDe(j) }); }
    }
    return ops;
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · 1, 8, 16, 25, 50 y 100 operaciones: aplican todas y a tiempo");
  // ═════════════════════════════════════════════════════════════════════════
  // La primera que no aplica corta la sección con un veredicto fijo: cuál
  // vence primero depende de la máquina, el veredicto no.
  const noAplicaron = [];
  for (const n of [1, 8, 16, 25, 50, 100]) {
    const args = { ...P, operaciones: tanda(n) };
    const vista = await herramienta(uAdmin, args);
    requerir(`${n}: previsualiza con confirmacionId`, !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 300));
    const hecho = await herramienta(uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok(`${n}: aplica`, !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 300));
    if (hecho.error || hecho.datos?.aplicado !== true) {
      noAplicaron.push(n);
      break;
    }
    console.log(`    ${n} operaciones: previsualizar ${Math.round(vista.ms)} ms, aplicar ${Math.round(hecho.ms)} ms`);
    igual(`${n}: la respuesta trae los ${n} pasos, sin recortar`, [vista.datos.pasos.length, hecho.datos.pasos.length], [n, n]);
    const noCambian = hecho.datos.pasos.filter((p) => p.resultado !== "CAMBIA");
    ok(`${n}: las ${n} operaciones cambian`, noCambian.length === 0, `${noCambian.length} no: ${noCambian.slice(0, 2).map((p) => `${p.n} ${p.texto}`).join(" | ")}`);
    igual(`${n}: previsualizar y aplicar dan el mismo plan`, hecho.datos.pasos.map((p) => [p.n, p.resultado, p.texto]), vista.datos.pasos.map((p) => [p.n, p.resultado, p.texto]));
    // De punta a punta por el MCP —que antes de aplicar vuelve a previsualizar
    // afuera de la transacción— tiene que entrar en el tope. La mitad del tope
    // la mide sobre la transacción sola `topesDeTransaccion.mjs`.
    ok(`${n}: aplicar por el MCP, de punta a punta, entra en el tope (${OPCIONES_TX_CORRECCION.timeout} ms)`, hecho.ms < OPCIONES_TX_CORRECCION.timeout, `${Math.round(hecho.ms)} ms`);
    const agregados = args.operaciones.filter((o) => o.tipo === "agregar");
    const quitados = args.operaciones.filter((o) => o.tipo === "quitar");
    const enBase = await c.productoCodigoProveedor.findMany({ where: { grupoId: grupo.id, proveedorId: arcor.id, codigoInterno: { in: args.operaciones.map((o) => o.codigo) } }, select: { codigoInterno: true, activo: true, productoBaseId: true } });
    const de = new Map(enBase.map((v) => [v.codigoInterno, v]));
    ok(`${n}: los agregados quedaron activos en su producto`, agregados.every((o) => de.get(o.codigo)?.activo === true && de.get(o.codigo)?.productoBaseId === o.productoId));
    ok(`${n}: los quitados quedaron dados de baja`, quitados.every((o) => de.get(o.codigo)?.activo === false));
  }
  requerir("las seis tandas, de 1 a 100 operaciones, aplicaron", noAplicaron.length === 0, `no aplicó la de ${noAplicaron.join(", ")}`);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · conflicto en la operación 50 de 100, al previsualizar");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ops = tanda(100);
    // La 50 agrega el código de otro producto sin decir qué hacer con él.
    const ajeno = vinculados[VINCULOS - 1];
    ops[49] = { tipo: "agregar", productoId: libres[proximoLibre++].id, codigo: codigoDe(VINCULOS - 1) };
    const antes = await foto();
    const vista = await herramienta(uAdmin, { ...P, operaciones: ops });
    ok("no da confirmacionId", !vista.datos?.confirmacionId, vista.texto.slice(0, 200));
    ok("el mensaje nombra la operación 50", /Operación 50\b/.test(vista.texto), vista.texto.slice(0, 300));
    igual("la base queda idéntica", await foto(), antes);
    void ajeno;
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · conflicto en la 50 entre la previsualización y la confirmación");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ops = tanda(100);
    ops[49] = { tipo: "agregar", productoId: libres[proximoLibre++].id, codigo: "3005050" };
    const args = { ...P, operaciones: ops };
    const vista = await herramienta(uAdmin, args);
    requerir("previsualiza las 100", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 300));
    // Entre los dos pasos, otra corrección —una acción de la aplicación— le da
    // a otro producto el código que la operación 50 va a agregar.
    const otro = libres[proximoLibre++];
    const intrusa = { ...P, operaciones: [{ tipo: "agregar", productoId: otro.id, codigo: "3005050" }] };
    const vi = await herramienta(uAdmin, intrusa);
    const hi = await herramienta(uAdmin, { ...intrusa, confirmacionId: vi.datos?.confirmacionId });
    requerir("la corrección del medio se aplica", !hi.error, hi.texto.slice(0, 300));
    const antes = await foto();
    const hecho = await herramienta(uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("no aplica", hecho.error, hecho.texto.slice(0, 200));
    ok("el mensaje nombra la operación 50 y por qué", /operación 50\b/i.test(hecho.texto) && /ya está vinculado/.test(hecho.texto), hecho.texto.slice(0, 400));
    ok("dice que no se cambió nada", /No se (cambió|aplicó) nada/.test(hecho.texto), hecho.texto.slice(0, 200));
    igual("la base queda idéntica (ninguna de las 100)", await foto(), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3b · el mismo conflicto, contra la ruta: el 409 nombra la operación");
  // ═════════════════════════════════════════════════════════════════════════
  // El MCP vuelve a previsualizar antes de aplicar y ataja el cambio él. La
  // ruta también lo ataja —con las filas bloqueadas, adentro de la
  // transacción— para lo que cambie entre esos dos momentos, y para la
  // pantalla. Acá se le manda la huella vieja directo.
  {
    const ops = tanda(100);
    ops[49] = { tipo: "agregar", productoId: libres[proximoLibre++].id, codigo: "3006060" };
    const cuerpo = { proveedorId: arcor.id, localId: dep.id, operaciones: ops };
    const vista = await ruta(uAdmin, cuerpo, dep);
    requerir("la ruta previsualiza las 100", vista.status === 200 && vista.sePuede === true, json(vista).slice(0, 300));
    const intrusa = { ...P, operaciones: [{ tipo: "agregar", productoId: libres[proximoLibre++].id, codigo: "3006060" }] };
    const vi = await herramienta(uAdmin, intrusa);
    const hi = await herramienta(uAdmin, { ...intrusa, confirmacionId: vi.datos?.confirmacionId });
    requerir("la corrección del medio se aplica", !hi.error, hi.texto.slice(0, 300));
    const antes = await foto();
    const r = await ruta(uAdmin, { ...cuerpo, aplicar: true, esperado: vista.huella }, dep);
    igual("409 de conflicto", [r.status, r.causa], [409, "CONFLICTO"]);
    ok("la ruta nombra la operación 50 que chocó", /operación 50 \(agregar/.test(r.error ?? "") && /ya está vinculado/.test(r.error ?? ""), r.error);
    ok("y dice que no se cambió nada", /^No se cambió nada/.test(r.error ?? ""), r.error);
    igual("la base queda idéntica", await foto(), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · la transacción que vence: mensaje, nada a medias, registro con empresa");
  // ═════════════════════════════════════════════════════════════════════════
  {
    instalarCapturaDeConsola({ db: async () => c });
    const ops = tanda(16);
    const args = { ...P, operaciones: ops };
    const vista = await herramienta(uAdmin, args);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 300));
    const antes = await foto();
    const erroresAntes = await c.errorDelSistema.count({ where: { herramienta: NOMBRE } });
    // Otra transacción toma una fila del proveedor y la suelta pasado el tope:
    // la corrección espera su bloqueo y la base le corta la transacción.
    const fila = await c.productoCodigoProveedor.findFirst({ where: { grupoId: grupo.id, proveedorId: arcor.id }, select: { id: true } });
    let tomada;
    const tomadaP = new Promise((r) => (tomada = r));
    const bloqueo = c.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT "id" FROM "ProductoCodigoProveedor" WHERE "id" = ${fila.id} FOR UPDATE`;
        tomada();
        await esperar(OPCIONES_TX_CORRECCION.timeout + 2_000);
      },
      { timeout: OPCIONES_TX_CORRECCION.timeout + 30_000, maxWait: 5_000 }
    );
    await tomadaP;
    const hecho = await herramienta(uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    await bloqueo;
    ok("no aplica", hecho.error, hecho.texto.slice(0, 200));
    ok("dice que no se cambió nada", /No se cambió nada/.test(hecho.texto), hecho.texto);
    ok("dice cuántas operaciones y cuánto tardó", /las 16 operaciones tardaron \d+,\d s/.test(hecho.texto), hecho.texto);
    ok("no manda a probar de nuevo", !/prob[aá] de nuevo/i.test(hecho.texto), hecho.texto);
    igual("la base queda idéntica", await foto(), antes);
    let registrado = null;
    for (let i = 0; i < 30 && !registrado; i++) {
      await esperar(200);
      if ((await c.errorDelSistema.count({ where: { herramienta: NOMBRE } })) > erroresAntes) {
        registrado = await c.errorDelSistema.findFirst({ where: { herramienta: NOMBRE }, orderBy: { id: "desc" } });
      }
    }
    requerir("el error quedó registrado", !!registrado);
    igual("con la empresa del localId que eligió el administrador sin ubicación", registrado.grupoId, grupo.id);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · permiso y confirmación: no se cambió nada");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { ...P, operaciones: tanda(2) };
    const sinPermiso = await herramienta(uVer, args);
    ok("sin permiso: lo dice y dice que no se cambió nada", sinPermiso.error && /No se cambió nada/.test(sinPermiso.texto), sinPermiso.texto);
    const vista = await herramienta(uAdmin, args);
    const hecho = await herramienta(uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    requerir("aplica una vez", !hecho.error, hecho.texto.slice(0, 200));
    const antes = await foto();
    const otraVez = await herramienta(uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("la confirmación usada: lo dice y dice que no se cambió nada", otraVez.error && /ya se usó/.test(otraVez.texto) && /No se cambió nada/.test(otraVez.texto), otraVez.texto);
    igual("y no cambió nada", await foto(), antes);
  }
} catch (e) {
  // Un requisito roto corta la prueba, pero el resumen sale igual: las
  // contrapruebas leen de él cuántas afirmaciones corrieron.
  fallas.push(`[${seccionActual}] abortó: ${e.message.slice(0, 300)}`);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-corrlote-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
