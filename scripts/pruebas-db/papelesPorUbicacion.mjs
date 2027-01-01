// LOS PAPELES DE UN PEDIDO SON DE LA UBICACIÓN DEL PEDIDO, CONTRA POSTGRES
// (2026-12-26).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- papelesPorUbicacion
//
// Un grupo con dos locales y el depósito. Por cada puerta de comprobantes y de
// recepción: el dueño puede, y cualquier otra ubicación recibe EXACTAMENTE lo
// mismo que con un número que no existe, sin que cambie una sola fila. El dueño
// se prueba de tres formas: un pedido del local A, un pedido viejo sin
// `creadoEnLocalId` (es del depósito) y un papel sin pedido del local A.
//
// Las facturas entran por `comprobantes/desde-datos` y las fotos por `subir`:
// los papeles tienen la forma que les da la app. Se siembra directo lo que esas
// rutas necesitan (ubicaciones, usuarios, productos y el pedido vacío).
//
// Sin clave de Gemini a propósito: `leer` del dueño llega hasta "no hay lector"
// (503) y no gasta nada; el ajeno no llega ni ahí. En la sección 5 `leer` corre
// entero, con el `fetch` del proceso reemplazado por una respuesta fija: tampoco
// sale a la red.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-papeles-por-ubicacion-0123456789";
process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";
for (const k of Object.keys(process.env)) if (/GEMINI|GOOGLE_API|COMPROBANTE_LECTOR/.test(k)) delete process.env[k];

const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { NOMBRE_CENTINELA } = await import("../../lib/compras-proveedor/comprobante/almacenImagenes.js");
const { VARIABLE_RUTA } = await import("../../lib/compras-proveedor/comprobante/almacenDisco.js");
const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");

const API = "../../app/api/compras-proveedor";
const R = {
  listar: await import(`${API}/comprobantes/listar/route.js`),
  foto: await import(`${API}/comprobantes/foto/[id]/route.js`),
  leer: await import(`${API}/comprobantes/leer/[id]/route.js`),
  corregir: await import(`${API}/comprobantes/corregir/[id]/route.js`),
  borrar: await import(`${API}/comprobantes/borrar/[id]/route.js`),
  unir: await import(`${API}/comprobantes/unir/route.js`),
  vincular: await import(`${API}/comprobantes/vincular/route.js`),
  marcar: await import(`${API}/comprobantes/marcar-revisada/route.js`),
  aceptar: await import(`${API}/comprobantes/aceptar-precio/route.js`),
  subir: await import(`${API}/comprobantes/subir/route.js`),
  desdeDatos: await import(`${API}/comprobantes/desde-datos/route.js`),
  conciliacion: await import(`${API}/conciliacion/[pedidoId]/route.js`),
  recalcular: await import(`${API}/recepcion/recalcular/route.js`),
  correccion: await import(`${API}/recepcion/correccion/route.js`),
  editar: await import(`${API}/recepcion/editar-renglon/route.js`),
  reprocesar: await import(`${API}/recepcion/reprocesar-macheo/route.js`),
  recibir: await import(`${API}/recibir/[id]/route.js`),
  explicacion: await import(`${API}/recetas/explicacion/route.js`),
  recetas: await import(`${API}/recetas/listar/route.js`),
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
function requerir(t, cond, d = "") {
  if (!cond) { ok(t, false, d); throw new Error(`requisito: ${t} — ${d}`); }
}

const NO_EXISTE = 99999999;

/** Una ruta como la llama la pantalla. Una foto servida vuelve con su tipo y su largo. */
async function llamar(quien, handler, metodo, { params, parametros = {}, cuerpo, form } = {}) {
  const u = await leerUsuario(c, quien.usuario.id);
  const url = new URL("http://ci/api/x");
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, String(v));
  const headers = { cookie: cookiesDelUsuario(u, quien.contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(url, { method: metodo, headers, body: form ?? (cuerpo === undefined ? undefined : json(cuerpo)) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  const tipo = res.headers.get("content-type") ?? "";
  const datos = tipo.includes("json") ? await res.json() : { tipo, bytes: (await res.arrayBuffer()).byteLength };
  return { status: res.status, datos };
}

/** Una huella de cada tabla de la base. */
async function huella() {
  const tablas = await c.$queryRaw`SELECT table_name AS "t" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
  const h = {};
  for (const { t } of tablas) {
    const [{ m }] = await c.$queryRawUnsafe(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS "m" FROM "${t}" x`);
    h[t] = m;
  }
  return h;
}
const queCambio = (a, b) => Object.keys(a).filter((t) => a[t] !== b[t]);

const marca = `ci-ubicacion-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca, dosPasos: new Set(["anular_pedido_proveedor", "borrar_recepcion_preparada", "confirmar_recepcion"]) });
let almacen = null;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  almacen = await mkdtemp(join(tmpdir(), "ci-ubicacion-"));
  await writeFile(join(almacen, NOMBRE_CENTINELA), "");
  process.env[VARIABLE_RUTA] = almacen;

  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-A`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-B`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-dep`, es_deposito: true } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB, dep]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rol = await c.rol.create({ data: { nombre: `${marca}-compras`, permisos: ["compras.ver", "compras.crear", "compras.recibir", "productos.ver"] } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const en = (local) => ({ localId: local.id, esDeposito: local.id === dep.id });
  const A = { nombre: "el local A", local: localA, contexto: null, usuario: await usuario("a", rol.id, localA.id) };
  const B = { nombre: "el local B", local: localB, contexto: null, usuario: await usuario("b", rol.id, localB.id) };
  const D = { nombre: "el depósito", local: dep, contexto: en(dep), usuario: await usuario("dep", rol.id, dep.id) };
  // Sin local fijo, como el dueño: trabaja en la ubicación que eligió.
  const admin = await usuario("admin", rolAdmin.id, null);
  const adminEn = (local) => ({ nombre: `el administrador en ${local.nombre}`, local, contexto: en(local), usuario: admin });

  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Arcor`, creadoEnLocalId: dep.id } });
  let n = 0;
  /** Un producto en las tres ubicaciones, con el código con que lo factura el proveedor. */
  async function producto() {
    n += 1;
    const codigo = `ALF${n}`;
    const b = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `ALFAJOR ${n} ${marca}`,
        unidad_medida: "pack", factor_pack: 6, precio_costo: 1000, precio_venta: 2000, margen: 100, redondeo_100: false, activo: true,
      },
    });
    for (const l of [localA, localB, dep]) {
      const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo: true, precio_costo: 1000, precio_venta: 2000 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: 10 } });
    }
    await c.productoCodigoProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, productoBaseId: b.id, codigoInterno: codigo, descripcionProveedor: `ALFAJOR ${n}`, activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO" },
    });
    return { id: b.id, codigo };
  }
  const base = await producto();

  const datosDeFactura = (codigo = base.codigo) => {
    n += 1;
    return {
      tipo: "A", puntoVenta: "0001", numero: `${String(Date.now()).slice(-5)}${String(n).padStart(3, "0")}`, fecha: "2026-12-20", total: 13000,
      renglones: [
        { codigoProveedor: codigo, descripcion: `ALFAJOR ${codigo}`, cantidad: 10, precioUnitario: 1100, subtotal: 11000 },
        { codigoProveedor: "ZZ9", descripcion: "PRODUCTO SIN VINCULAR", cantidad: 2, precioUnitario: 1000, subtotal: 2000 },
      ],
    };
  };
  const pedidoVacio = (quien) =>
    c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: quien.local.id, proveedorId: proveedor.id, estado: "ENVIADO", nacidoDeFactura: true },
      select: { id: true },
    });
  /** Un archivo distinto cada vez: el control de repetidos mira el contenido. */
  const archivo = () => {
    n += 1;
    return new File([Buffer.from([0xff, 0xd8, 0xff, 0xe0, n % 256, n >> 8, Date.now() % 251])], `foto-${n}.jpg`, { type: "image/jpeg" });
  };
  const subir = (quien, campos, foto = archivo()) => {
    const form = new FormData();
    form.append("proveedorId", String(proveedor.id));
    for (const [k, v] of Object.entries(campos)) form.append(k, String(v));
    form.append("archivos", foto);
    return llamar(quien, R.subir, "POST", { form });
  };

  /** Una factura preparada, y los números que mandan las pantallas. */
  async function papelLeido(quien, { viejo = false, suelto = false } = {}) {
    const pedido = await pedidoVacio(quien);
    // Un producto por papel: quitarle el producto a uno borra el vínculo.
    const datos = datosDeFactura((await producto()).codigo);
    const r = await llamar(quien, R.desdeDatos, "POST", { cuerpo: { proveedorId: proveedor.id, datos, pedidoId: pedido.id } });
    requerir("se prepara la factura", r.status === 200 && r.datos.ok, json(r));
    if (viejo) await c.pedidoProveedor.update({ where: { id: pedido.id }, data: { creadoEnLocalId: null } });
    const comprobante = await c.comprobanteProveedor.findFirst({ where: { pedidoId: pedido.id }, include: { lineas: { orderBy: { orden: "asc" } } } });
    if (suelto) await c.comprobanteProveedor.update({ where: { id: comprobante.id }, data: { pedidoId: null } });
    const detalle = await c.pedidoProveedorDetalle.findFirst({ where: { pedidoId: pedido.id } });
    const [linea, sinProducto] = comprobante.lineas;
    return { pedidoId: suelto ? null : pedido.id, comprobanteId: comprobante.id, lineaId: linea.id, texto: linea.textoCrudo, lineaSuelta: sinProducto.id, textoSuelto: sinProducto.textoCrudo, detalleId: detalle?.id ?? null, datos };
  }
  /** Un papel con foto, todavía sin leer. */
  async function papelConFoto(quien, { viejo = false, suelto = false } = {}) {
    const pedido = suelto ? null : await pedidoVacio(quien);
    const r = await subir(quien, pedido ? { pedidoId: pedido.id } : {});
    requerir("sube la foto", r.datos.ok === true, json(r));
    if (viejo) await c.pedidoProveedor.update({ where: { id: pedido.id }, data: { creadoEnLocalId: null } });
    const comprobante = await c.comprobanteProveedor.findFirst({ where: { grupoId: grupo.id }, orderBy: { id: "desc" }, select: { id: true } });
    return { pedidoId: pedido?.id ?? null, comprobanteId: comprobante.id };
  }

  const DUENOS = [
    { rotulo: "pedido del local A", dueno: A, ajenos: [B, D], forma: {} },
    { rotulo: "pedido viejo, del depósito", dueno: D, ajenos: [A, B], forma: { viejo: true } },
    { rotulo: "papel sin pedido, del local A", dueno: A, ajenos: [B, D], forma: { suelto: true } },
  ];

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · Cada puerta: el dueño puede, el otro como si no existiera");
  // ═════════════════════════════════════════════════════════════════════════
  const todosInexistentes = (t) => ({ ...t, pedidoId: t.pedidoId && NO_EXISTE, comprobanteId: NO_EXISTE, lineaId: NO_EXISTE, lineaSuelta: NO_EXISTE, detalleId: t.detalleId && NO_EXISTE });
  /** Editar un renglón en sus dos pasos: ver qué cambiaría y aplicarlo. */
  async function editar(quien, t) {
    const cuerpo = { pedidoId: t.pedidoId, renglones: [{ lineaId: t.lineaId, factura: "bulto" }] };
    const visto = await llamar(quien, R.editar, "POST", { cuerpo });
    return visto.datos.huella ? llamar(quien, R.editar, "POST", { cuerpo: { ...cuerpo, aplicar: true, esperado: visto.datos.huella } }) : visto;
  }
  async function papelEditado(quien, forma) {
    const t = await papelLeido(quien, forma);
    const r = await editar(quien, t);
    requerir("se edita el renglón", r.datos.ok === true, json(r));
    return t;
  }
  const PUERTAS = [
    // Con la foto adentro.
    { nombre: "GET foto", con: papelConFoto, sin: 410, r: (q, t) => llamar(q, R.foto, "GET", { params: { id: String(t.comprobanteId) } }), puede: (r) => r.status === 200 && r.datos.bytes > 0 },
    { nombre: "GET foto?meta=1", con: papelConFoto, sin: 410, r: (q, t) => llamar(q, R.foto, "GET", { params: { id: String(t.comprobanteId) }, parametros: { meta: 1 } }) },
    { nombre: "POST foto (girar)", con: papelConFoto, sin: 404, r: (q, t) => llamar(q, R.foto, "POST", { params: { id: String(t.comprobanteId) }, cuerpo: { orden: 1, giro: 90 } }) },
    { nombre: "POST leer", con: papelConFoto, sin: 404, r: (q, t) => llamar(q, R.leer, "POST", { params: { id: String(t.comprobanteId) }, cuerpo: {} }), puede: (r) => r.status === 503 },
    { nombre: "GET leer", con: papelConFoto, sin: 404, r: (q, t) => llamar(q, R.leer, "GET", { params: { id: String(t.comprobanteId) }, parametros: { turno: t.comprobanteId } }), puede: (r) => r.datos.turnoPerdido === true },
    { nombre: "subir una foto más a ese comprobante", con: papelConFoto, sin: 404, r: (q, t) => subir(q, { comprobanteId: t.comprobanteId }) },
    { nombre: "subir a ese pedido", con: papelConFoto, sin: 404, conPedido: true, r: (q, t) => subir(q, { pedidoId: t.pedidoId }) },
    // Con la factura leída.
    { nombre: "GET corregir", con: papelLeido, sin: 404, r: (q, t) => llamar(q, R.corregir, "GET", { params: { id: String(t.comprobanteId) } }) },
    { nombre: "POST corregir", con: papelLeido, sin: 404, r: (q, t) => llamar(q, R.corregir, "POST", { params: { id: String(t.comprobanteId) }, cuerpo: { renglones: { 2: { noVino: true } } } }) },
    { nombre: "vincular", con: papelLeido, sin: 409, r: (q, t) => llamar(q, R.vincular, "POST", { cuerpo: { lineaId: t.lineaSuelta, pedidoId: t.pedidoId, textoCrudo: t.textoSuelto, productoBaseId: base.id } }) },
    { nombre: "vincular sin decir el pedido", con: papelLeido, sin: 409, r: (q, t) => llamar(q, R.vincular, "POST", { cuerpo: { lineaId: t.lineaSuelta, textoCrudo: t.textoSuelto, productoBaseId: base.id } }) },
    { nombre: "quitar el producto", con: papelLeido, sin: 409, r: (q, t) => llamar(q, R.vincular, "DELETE", { cuerpo: { lineaId: t.lineaId, pedidoId: t.pedidoId, textoCrudo: t.texto } }) },
    { nombre: "marcar revisada", con: papelLeido, sin: 409, r: (q, t) => llamar(q, R.marcar, "POST", { cuerpo: { lineaId: t.lineaId, pedidoId: t.pedidoId, textoCrudo: t.texto } }) },
    // El precio se compara contra el del pedido: sin pedido no hay qué aceptar.
    { nombre: "marcar revisada con precio", con: papelLeido, sin: 409, conPedido: true, r: (q, t) => llamar(q, R.marcar, "POST", { cuerpo: { lineaId: t.lineaId, pedidoId: t.pedidoId, textoCrudo: t.texto, decision: "DEJA_EL_MIO" } }) },
    { nombre: "aceptar precio", con: papelLeido, sin: 409, conPedido: true, r: (q, t) => llamar(q, R.aceptar, "POST", { cuerpo: { lineaId: t.lineaId, pedidoId: t.pedidoId, textoCrudo: t.texto } }) },
    { nombre: "conciliación", con: papelLeido, sin: 404, conPedido: true, r: (q, t) => llamar(q, R.conciliacion, "GET", { params: { pedidoId: String(t.pedidoId) } }) },
    { nombre: "recalcular", con: papelLeido, sin: 404, conPedido: true, r: (q, t) => llamar(q, R.recalcular, "POST", { cuerpo: { pedidoId: t.pedidoId } }) },
    { nombre: "corrección de lo contado", con: papelLeido, sin: 409, conPedido: true, r: (q, t) => llamar(q, R.correccion, "POST", { cuerpo: { pedidoId: t.pedidoId, pedidoDetalleId: t.detalleId, cantidadRecibida: 9 } }) },
    { nombre: "corrección de la unidad del renglón", con: papelLeido, sin: 200, conPedido: true, r: (q, t) => llamar(q, R.correccion, "POST", { cuerpo: { pedidoId: t.pedidoId, lineaId: t.lineaId, textoCrudo: t.texto, unidadElegida: "UNIDAD", unidadesPorFacturada: 6 } }) },
    { nombre: "editar un renglón", con: papelLeido, sin: 404, conPedido: true, r: (q, t) => editar(q, t), puede: (r) => r.datos.aplicado > 0 || r.datos.aplicado === true },
    { nombre: "deshacer la edición", con: papelEditado, sin: 404, conPedido: true, r: (q, t) => llamar(q, R.editar, "DELETE", { cuerpo: { pedidoId: t.pedidoId } }) },
    { nombre: "reprocesar el macheo", con: papelLeido, sin: 404, conPedido: true, r: (q, t) => llamar(q, R.reprocesar, "POST", { cuerpo: { pedidoId: t.pedidoId } }) },
    { nombre: "borrar", con: papelLeido, sin: 404, r: (q, t) => llamar(q, R.borrar, "DELETE", { params: { id: String(t.comprobanteId) } }) },
    { nombre: "listar por pedido", con: papelLeido, sin: 200, conPedido: true, r: (q, t) => llamar(q, R.listar, "GET", { parametros: { pedidoId: t.pedidoId } }), puede: (r) => r.datos.items?.length === 1 && r.datos.cobertura?.totalPedido > 0 },
  ];
  /** La respuesta con el número preguntado cambiado por N: "la recepción #12" y "la #99999999" son la misma. */
  const sinNumeros = (r, t) => ({ ...r, datos: json(r.datos).replaceAll(`#${t.pedidoId}`, "#N") });

  for (const p of PUERTAS) {
    for (const { rotulo, dueno, ajenos, forma } of DUENOS) {
      if (p.conPedido && forma.suelto) continue;
      const t = await p.con(dueno, forma);
      const nada = todosInexistentes(t);
      const antes = await huella();
      for (const ajeno of ajenos) {
        const real = await p.r(ajeno, t);
        const inventado = await p.r(ajeno, nada);
        igual(`${p.nombre} · ${rotulo}: ${ajeno.nombre} recibe lo de un número inexistente`, sinNumeros(real, t), sinNumeros(inventado, nada));
        igual(`${p.nombre} · ${rotulo}: ${ajeno.nombre}, con el código de siempre`, real.status, p.sin);
      }
      igual(`${p.nombre} · ${rotulo}: no cambió nada en la base`, queCambio(antes, await huella()), []);
      const propio = await p.r(dueno, t);
      ok(`${p.nombre} · ${rotulo}: el dueño puede`, p.puede ? p.puede(propio) : propio.status === 200 && propio.datos.ok === true, json(propio).slice(0, 400));
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · unir y la línea del pedido al vincular");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const [a1, a2, b1] = [await papelConFoto(A), await papelConFoto(A), await papelConFoto(B)];
    const antes = await huella();
    const mezcla = await llamar(A, R.unir, "POST", { cuerpo: { ids: [a1.comprobanteId, a2.comprobanteId, b1.comprobanteId] } });
    const inventado = await llamar(A, R.unir, "POST", { cuerpo: { ids: [a1.comprobanteId, a2.comprobanteId, NO_EXISTE] } });
    igual("unir dos propios y uno ajeno contesta lo de uno inexistente", mezcla, inventado);
    igual("con 404 y sin unir ninguno", [mezcla.status, queCambio(antes, await huella())], [404, []]);
    const bien = await llamar(A, R.unir, "POST", { cuerpo: { ids: [a1.comprobanteId, a2.comprobanteId] } });
    ok("los dos propios sí se unen", bien.datos.ok === true, json(bien));

    const [pa, pb] = [await papelLeido(A), await papelLeido(B)];
    const conDetalle = (pedidoDetalleId) =>
      llamar(A, R.vincular, "POST", { cuerpo: { lineaId: pa.lineaSuelta, pedidoId: pa.pedidoId, textoCrudo: pa.textoSuelto, productoBaseId: base.id, pedidoDetalleId } });
    const antes2 = await huella();
    const ajeno = await conDetalle(pb.detalleId);
    igual("vincular contra la línea de un pedido ajeno: lo de una inexistente", ajeno, await conDetalle(NO_EXISTE));
    igual("409 y sin escribir", [ajeno.status, queCambio(antes2, await huella())], [409, []]);
    ok("con la propia, sí", (await conDetalle(pa.detalleId)).datos.ok === true);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · listar por proveedor, y el administrador de ubicación en ubicación");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const otro = await c.proveedor.create({ data: { nombre: `${marca}-Otro`, creadoEnLocalId: dep.id } });
    const suelto = (local) =>
      c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: otro.id, localOperativoId: local.id }, select: { id: true } });
    const conPedido = async (local, { viejo = false } = {}) => {
      const p = await c.pedidoProveedor.create({ data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: viejo ? null : local.id, proveedorId: otro.id, estado: "ENVIADO" } });
      // Lo subió otra ubicación: manda el pedido.
      return c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: otro.id, localOperativoId: localB.id, pedidoId: p.id }, select: { id: true } });
    };
    const suyos = new Map([
      [A, [await suelto(localA), await conPedido(localA)]],
      [B, [await suelto(localB)]],
      [D, [await suelto(dep), await conPedido(dep, { viejo: true })]],
    ]);
    const listar = async (quien) => {
      const r = await llamar(quien, R.listar, "GET", { parametros: { proveedorId: otro.id } });
      return r.datos.items?.map((x) => x.id).sort((a, b) => a - b);
    };
    for (const [quien, papeles] of suyos) {
      const esperados = papeles.map((p) => p.id);
      igual(`${quien.nombre} ve los suyos`, await listar(quien), esperados);
      igual(`el administrador, parado en ${quien.nombre}, ve los de ahí`, await listar(adminEn(quien.local)), esperados);
    }
    const t = await papelLeido(B);
    const abrir = (quien) => llamar(quien, R.corregir, "GET", { params: { id: String(t.comprobanteId) } });
    igual("el administrador abre un papel de B parado en B, y en A no existe", [(await abrir(adminEn(localB))).status, (await abrir(adminEn(localA))).status], [200, 404]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · recetas: la receta es de la empresa, el papel de prueba no");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const otro = await c.proveedor.create({ data: { nombre: `${marca}-Recetas`, creadoEnLocalId: dep.id } });
    const form = new FormData();
    form.append("proveedorId", String(otro.id));
    form.append("archivos", archivo());
    requerir("A sube un papel del proveedor", (await llamar(A, R.subir, "POST", { form })).datos.ok === true);
    const { id } = await c.comprobanteProveedor.findFirst({ where: { proveedorId: otro.id }, select: { id: true } });
    const propuesta = { grupoId: grupo.id, proveedorId: otro.id, respuestas: { explicacion: "El precio es por bulto." }, lectura: { lineas: [{ descripcion: "X", costoFinal: 777 }] }, comprobanteId: id, modelo: "ci" };
    await c.recetaPropuestaProveedor.create({ data: propuesta });

    const abrir = async (quien, extra = {}) => (await llamar(quien, R.explicacion, "GET", { parametros: { proveedorId: otro.id, ...extra } })).datos;
    const [enA, enB] = [await abrir(A), await abrir(B)];
    igual("A prueba con su papel; B no tiene con cuál", [enA.papel?.comprobanteId, enB.papel, (await abrir(B, { comprobanteId: id })).papel], [id, null, null]);
    igual("la explicación propuesta la ven los dos", [enA.propuestas[0].explicacion, enB.propuestas[0].explicacion], ["El precio es por bulto.", "El precio es por bulto."]);
    igual("la lectura con sus costos, solo A", [enA.propuestas[0].lectura?.lineas.length, enB.propuestas[0].lectura, enB.propuestas[0].comprobanteId], [1, null, null]);

    const probar = (quien, comprobanteId) => llamar(quien, R.explicacion, "POST", { cuerpo: { proveedorId: otro.id, explicacion: "x", probar: true, comprobanteId } });
    igual("probar con el papel de A desde B: como sin papeles", await probar(B, id), await probar(B, NO_EXISTE));
    igual("con el 409 de siempre", (await probar(B, id)).status, 409);

    const guardar = await llamar(B, R.explicacion, "POST", { cuerpo: { proveedorId: otro.id, explicacion: "El precio es por bulto.", confirmarPropuesta: true } });
    igual("B confirma la receta de la empresa y no se le ofrece releer lo de A", [guardar.datos.ok, guardar.datos.relectura?.ids ?? []], [true, []]);
    igual("y A la ve confirmada", (await abrir(A)).explicaciones.map((e) => e.explicacion), ["El precio es por bulto."]);
    const sinConfirmar = async (quien) => (await llamar(quien, R.recetas, "GET")).datos.items.find((p) => json(p).includes(`${marca}-Recetas`))?.comprobantesSinConfirmar;
    igual("la lista de recetas cuenta los papeles de cada uno", [await sinConfirmar(A), await sinConfirmar(B)], [1, 0]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · La misma factura cargada en otra ubicación");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const t = await papelLeido(A);
    for (const confirmada of [false, true]) {
      if (confirmada) await c.comprobanteProveedor.update({ where: { id: t.comprobanteId }, data: { confirmadoEn: new Date() } });
      const antes = await huella();
      for (const quien of [B, D]) {
        const r = await llamar(quien, R.desdeDatos, "POST", { cuerpo: { proveedorId: proveedor.id, datos: t.datos, soloVerificar: true } });
        igual(`${quien.nombre} (${confirmada ? "confirmada" : "preparada"}): frena y solo dice que ya está`, r, { status: 409, datos: { ok: false, error: "Esta factura ya está cargada.", motivo: "DUPLICADO" } });
      }
      igual("sin escribir nada", queCambio(antes, await huella()), []);
    }
    await c.comprobanteProveedor.update({ where: { id: t.comprobanteId }, data: { confirmadoEn: null } });
    const propia = await llamar(A, R.desdeDatos, "POST", { cuerpo: { proveedorId: proveedor.id, datos: t.datos, soloVerificar: true } });
    igual("A recibe la suya, con sus renglones", [propia.datos.yaEstaba, propia.datos.pedidoId, propia.datos.renglones?.length], [true, t.pedidoId, 2]);

    // ── AL LEER UNA FOTO ──────────────────────────────────────────────────
    //
    // Google contesta esta factura, siempre la misma: la ruta corre entera.
    const { datos } = t;
    const google = {
      identidad: { tipo: datos.tipo, puntoVenta: datos.puntoVenta, numero: datos.numero, fecha: datos.fecha },
      lineasEnElPapel: 2, hayTotalImpreso: true, discriminaImpuestos: false, pie: { total: datos.total }, explicacion: "El importe ya es lo que se paga.",
      lineas: datos.renglones.map((r) => ({ codigoProveedor: r.codigoProveedor, descripcion: r.descripcion, cantidad: r.cantidad, precioImpreso: r.precioUnitario, importeImpreso: r.subtotal, costoFinal: r.subtotal, tipo: "MERCADERIA" })),
    };
    async function leerLaFoto(quien) {
      const p = await papelConFoto(quien, { suelto: true });
      const deAntes = { fetch: globalThis.fetch, prohibida: process.env.IA_PROHIBIR_RED };
      globalThis.fetch = async () =>
        Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: json(google) }] } }], usageMetadata: {} });
      Object.assign(process.env, { COMPROBANTE_LECTOR: "gemini", GEMINI_API_KEY: "de-mentira", IA_PROHIBIR_RED: "0" });
      try {
        const params = { id: String(p.comprobanteId) };
        const r = await llamar(quien, R.leer, "POST", { params, cuerpo: {} });
        requerir("arranca la lectura", r.datos.leyendo === true, json(r));
        for (let i = 0; i < 200; i += 1) {
          const como = await llamar(quien, R.leer, "GET", { params });
          if (!como.datos.leyendo) return { ...como, comprobanteId: p.comprobanteId };
          await new Promise((listo) => setTimeout(listo, 50));
        }
        throw new Error("la lectura no terminó");
      } finally {
        globalThis.fetch = deAntes.fetch;
        delete process.env.GEMINI_API_KEY;
        delete process.env.COMPROBANTE_LECTOR;
        if (deAntes.prohibida === undefined) delete process.env.IA_PROHIBIR_RED;
        else process.env.IA_PROHIBIR_RED = deAntes.prohibida;
      }
    }
    const NO_DOS_VECES = " No se agregó dos veces. Si era la misma, borrá esta foto; si es otra factura, revisá el número impreso.";
    const delAviso = ({ datos: d }) => [d.motivo, d.error, d.queHacer, "duplicadoDe" in d];
    for (const quien of [B, D]) {
      igual(`leer: ${quien.nombre} solo sabe que ya está`, delAviso(await leerLaFoto(quien)), ["YA_ESTA_CARGADA", "Esta factura ya está cargada.", `Esta factura ya está cargada.${NO_DOS_VECES}`, false]);
    }
    const enA = await leerLaFoto(A);
    ok("leer: a A se le nombra su pedido", enA.datos.motivo === "YA_ESTA_CARGADA" && enA.datos.error.includes(`#${t.pedidoId}`) && enA.datos.queHacer === enA.datos.error + NO_DOS_VECES, json(enA));
    igual("leer: y cuál es", enA.datos.duplicadoDe, t.comprobanteId);

    // ── AL SUBIR EL MISMO ARCHIVO ─────────────────────────────────────────
    const foto = archivo();
    requerir("A sube la foto", (await subir(A, {}, foto)).datos.ok === true);
    const { id: deA } = await c.comprobanteProveedor.findFirst({ where: { grupoId: grupo.id }, orderBy: { id: "desc" }, select: { id: true } });
    const repetir = async (quien, campos = {}) => {
      const r = await subir(quien, campos, foto);
      const uno = [...(r.datos.resultados ?? []), ...(r.datos.items ?? [])].find((x) => x.codigo === "YA_SUBIDO");
      return [uno?.queHacer, uno?.comprobanteId, r.datos.subidos];
    };
    const antesDeRepetir = await c.comprobanteProveedor.count();
    const AJENA = ["Esta factura ya está cargada. No se agregó dos veces.", null, 0];
    const [este, otro] = [await pedidoVacio(A), await pedidoVacio(A)];
    igual("subir: A, sin pedido", [await repetir(A), await repetir(A, { pedidoId: este.id })], [["Esta foto ya está cargada.", deA, 0], ["Esta foto ya está cargada.", deA, 0]]);
    await c.comprobanteProveedor.update({ where: { id: deA }, data: { pedidoId: otro.id } });
    igual("subir: A, en otro pedido suyo", await repetir(A, { pedidoId: este.id }), [`Esta foto ya está cargada en el pedido #${otro.id}.`, deA, 0]);
    igual("subir: A, en el mismo pedido", await repetir(A, { pedidoId: otro.id }), ["No hace falta subirlo de nuevo: ya está en la lista.", deA, 0]);
    for (const quien of [B, D]) {
      const suyo = await pedidoVacio(quien);
      igual(`subir: ${quien.nombre}, sin decir cuál`, [await repetir(quien), await repetir(quien, { pedidoId: suyo.id })], [AJENA, AJENA]);
    }
    igual("subir: no se agregó ninguno", await c.comprobanteProveedor.count(), antesDeRepetir);

    // La repetida junto con una nueva: entra la nueva, y de la otra se dice dónde está.
    const form = new FormData();
    form.append("proveedorId", String(proveedor.id));
    form.append("pedidoId", String(este.id));
    form.append("archivos", foto);
    form.append("archivos", archivo());
    const juntas = (await llamar(A, R.subir, "POST", { form })).datos;
    igual("subir: la repetida con una nueva", [juntas.subidos, juntas.resultados.map((x) => [x.ok, x.queHacer ?? null])], [1, [[false, `Esta foto ya está cargada en el pedido #${otro.id}.`], [true, null]]]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · El chat, en la ubicación que corresponde");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const preparar = (quien, datos, extra = {}) => mcp.herramienta("preparar_recepcion_factura", quien.usuario, { proveedorId: proveedor.id, ...datos, localId: quien.local.id, ...extra });
    const datos = datosDeFactura();
    const p = await preparar(A, datos);
    requerir("A prepara una recepción por el chat", !p.error && p.datos?.recepcion?.pedidoId > 0, p.texto.slice(0, 500));
    const { pedidoId, comprobanteId } = p.datos.recepcion;
    const v = await preparar(A, datos, { resoluciones: [{ renglon: 2, productoId: base.id }] });
    const linea = await c.comprobanteLinea.findFirst({ where: { comprobanteId, orden: 2 }, select: { productoLocalId: true } });
    ok("y vincula el renglón que faltaba", !v.error && linea?.productoLocalId != null, v.texto.slice(0, 500));
    const ajena = await preparar(B, datos);
    ok("B recibe que ya está cargada, sin números", ajena.error && /ya está cargada/.test(ajena.texto) && !ajena.texto.includes(String(pedidoId)), ajena.texto);

    const deB = await mcp.herramienta("borrar_recepcion_preparada", B.usuario, { recepcion: pedidoId, localId: localB.id });
    ok("B no borra la recepción de A", deB.error && (await c.comprobanteProveedor.count({ where: { id: comprobanteId } })) === 1, deB.texto);
    const borrada = await mcp.enDos("borrar_recepcion_preparada", A.usuario, { recepcion: pedidoId, localId: localA.id });
    igual("A la borra", [borrada.hecho?.error, await c.comprobanteProveedor.count({ where: { id: comprobanteId } })], [false, 0]);

    const t = await papelLeido(A);
    const anulaB = await mcp.herramienta("anular_pedido_proveedor", B.usuario, { pedido: t.pedidoId, localId: localB.id });
    ok("B no anula el pedido de A", anulaB.error, anulaB.texto);
    const anulado = await mcp.enDos("anular_pedido_proveedor", A.usuario, { pedido: t.pedidoId, localId: localA.id });
    igual("A lo anula", [anulado.hecho?.error, (await c.pedidoProveedor.findUnique({ where: { id: t.pedidoId } })).estado], [false, "ANULADO"]);

    // Confirmar con la misma factura cargada en otro lado. Preparar ya la
    // frena, así que la repetida entra como quedaron las viejas: el mismo
    // número con el punto de venta escrito sin ceros.
    const cargada = await papelLeido(A);
    const confirmarRepetida = async (quien) => {
      const suya = await papelLeido(quien);
      await c.comprobanteProveedor.update({ where: { id: suya.comprobanteId }, data: { puntoVenta: "1", numero: cargada.datos.numero } });
      const antes = await huella();
      const r = await mcp.herramienta("confirmar_recepcion", quien.usuario, { recepcion: suya.pedidoId, localId: quien.local.id });
      const cambiadas = queCambio(antes, await huella()).filter((x) => /Pedido|Comprobante|Stock|Producto/.test(x));
      await c.comprobanteProveedor.update({ where: { id: suya.comprobanteId }, data: { puntoVenta: null, numero: null } });
      return { texto: r.texto, cambiadas };
    };
    const enB = await confirmarRepetida(B);
    ok("confirmar por chat: B solo sabe que ya está", /está duplicada\. Esta factura ya está cargada\./.test(enB.texto) && !enB.texto.includes(`#${cargada.pedidoId}`) && !enB.texto.includes(cargada.datos.numero), enB.texto);
    const enA = await confirmarRepetida(A);
    ok("confirmar por chat: a A se le nombra su pedido", /está duplicada/.test(enA.texto) && enA.texto.includes(`#${cargada.pedidoId}`), enA.texto);
    igual("confirmar por chat: no se movió nada", [enB.cambiadas, enA.cambiadas], [[], []]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · Sin costo propio contra el cual comparar, no se decide el precio");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const SIN_PEDIDO = "Este papel no está en ningún pedido, así que no hay costo tuyo contra el cual compararlo.";
    const NO_ESTA = "Este producto no está en el pedido, así que no hay costo tuyo contra el cual compararlo.";
    const decidir = (handler, t, decision, extra = {}) =>
      llamar(A, handler, "POST", { cuerpo: { lineaId: t.lineaId, pedidoId: t.pedidoId, textoCrudo: t.texto, decision, ...extra } });
    async function rechaza(rotulo, texto, pedir) {
      const antes = await huella();
      const r = await pedir();
      igual(`${rotulo}: 409 con su motivo`, [r.status, r.datos.ok, r.datos.queHacer], [409, false, texto]);
      igual(`${rotulo}: nada escrito`, queCambio(antes, await huella()), []);
    }
    const suelto = await papelLeido(A, { suelto: true });
    const fuera = await papelLeido(A);
    await c.pedidoProveedorDetalle.delete({ where: { id: fuera.detalleId } });
    for (const decision of ["ACEPTA_FACTURA", "DEJA_EL_MIO"]) {
      for (const [ruta, handler] of [["aceptar", R.aceptar], ["marcar revisada", R.marcar]]) {
        await rechaza(`papel sin pedido · ${ruta} · ${decision}`, SIN_PEDIDO, () => decidir(handler, suelto, decision, { unidad: "UNIDAD" }));
        await rechaza(`producto que no está en el pedido · ${ruta} · ${decision}`, NO_ESTA, () => decidir(handler, fuera, decision));
      }
      await rechaza(`producto que no está en el pedido · al cerrar · ${decision}`, `La elección 1: ${NO_ESTA}`, () =>
        llamar(A, R.recibir, "POST", {
          params: { id: String(fuera.pedidoId) },
          cuerpo: { recibidos: {}, decisionesDePrecio: [{ lineaId: fuera.lineaId, textoCrudo: fuera.texto, decision }] },
        }));

      const bueno = await papelLeido(A);
      const costo = async () => Number((await c.pedidoProveedorDetalle.findUnique({ where: { id: bueno.detalleId } })).precioCosto);
      const antes = await costo();
      const r = await decidir(R.aceptar, bueno, decision);
      igual(`en un papel con pedido, ${decision} como siempre`, [r.status, r.datos.ok, (await costo()) !== antes], [200, true, decision === "ACEPTA_FACTURA"]);
    }
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  if (almacen) await rm(almacen, { recursive: true, force: true });
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
