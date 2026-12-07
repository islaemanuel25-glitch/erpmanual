// CORREGIR LOS CÓDIGOS DEL PROVEEDOR DESDE EL MCP, CONTRA POSTGRES (2026-12-07).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpCorregirCodigos.mjs
//
// consultar_codigos_proveedor, corregir_codigo_proveedor y
// deshacer_correccion_codigo, corridas por `ejecutarHerramienta` —lo mismo que
// corre el servidor MCP— con sus dos pasos, sobre un proveedor armado como
// Arcor (códigos guardados con el prefijo "10" que el papel no imprime):
//
//   · consultar: el código guardado y su forma sin prefijo, quién lo dio de
//     alta, el surtido marcado; un código de barras nunca por terminación;
//   · agregar, quitar (se da de baja) y reemplazar; varias en una llamada;
//   · código de otro producto sin decir qué hacer → sin confirmacionId; con
//     mover y con dejarEnLosDos → hace eso;
//   · surtido → no se ata a una variedad; agregar y quitar variedades;
//   · duplicado → no hace nada; la forma corta que choca → se informa;
//   · la previsualización no escribe; confirmación vencida, reenviada o con el
//     estado cambiado → no aplica;
//   · deshacer deja todo como estaba y respeta lo que se tocó después, también
//     lo que aprendió el motor (`persistirIdentidad`, su escritura única);
//   · la siguiente factura machea según lo corregido (`buscarProductoDeLaLinea`,
//     la cascada de la recepción);
//   · no se tocan sku, códigos de barras, costos, precios ni stock;
//   · otra empresa no ve ni toca; sin permiso no corrige;
//   · la Bitácora: una fila por llamada, con su origen (MCP o pantalla);
//   · revertir_prueba_erp deshace una corrección hecha en una prueba.
//
// La siembra va directo, como en las demás pruebas del MCP: no hay operación de
// la aplicación que siembre un vínculo sin pasar por una factura. NO se corre
// contra producción: `clientePrisma.mjs` en ESCRITURA exige host local y
// NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-corregir-codigos-0123456789";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario, ORIGEN_MCP } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { claveDeAlias, filasDeIdentidad, METODO_DETECCION } = await import("../../lib/proveedores/identidad/servicioIdentidad.js");
const { persistirIdentidad } = await import("../../lib/proveedores/identidad/persistirIdentidad.js");
const { ACCION_CORREGIR, ACCION_DESHACER } = await import("../../lib/proveedores/identidad/correccionDeCodigosServer.js");
const { cargarContexto, buscarProductoDeLaLinea } = await import("../../lib/compras-proveedor/comprobante/analisisDeComprobante.js");
const rutaCorregir = await import("../../app/api/proveedores/codigos-vinculos/corregir/route.js");
const rutaDeshacer = await import("../../app/api/proveedores/codigos-vinculos/deshacer/route.js");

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
const CONEXION = 8207;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Corre una herramienta como el usuario; una de dos pasos sin confirmacionId, por su previsualizar_. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const r = await ejecutarHerramienta(HERRAMIENTA[publicada], args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Previsualiza y, si da confirmacionId, aplica con los mismos argumentos. */
async function corregir(usuario, args) {
  const vista = await herramienta("corregir_codigo_proveedor", usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta("corregir_codigo_proveedor", usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}
async function deshacer(usuario, args) {
  const vista = await herramienta("deshacer_correccion_codigo", usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta("deshacer_correccion_codigo", usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}

/** La ruta como la llama una pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto), "content-type": "application/json" };
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-corrcod-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-grupo-otro` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otro`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-solo-ver`, permisos: ["productos.ver"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uVer = await usuario("solo-ver", rolVer.id, dep.id);
  const uOtro = await usuario("admin-otro", rolAdmin.id, depOtro.id);

  const datosProveedor = { listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true };
  const arcor = await c.proveedor.create({ data: { nombre: `${marca} Arcor`, creadoEnLocalId: dep.id, ...datosProveedor } });

  let nBarra = 0;
  const barra = () => `77${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
  async function producto(nombre, base = {}, g = grupo, ubic = dep) {
    const p = await c.productoBase.create({
      data: {
        grupoId: g.id, creadoEnLocalId: ubic.id, nombre: `${marca} ${nombre}`, codigo_barra: barra(), sku: `SKU-${nombre.slice(0, 6).toUpperCase()}`,
        unidad_medida: "unidad", precio_costo: 1000, precio_venta: 1300, margen: 30, redondeo_100: false, activo: true, proveedor_id: arcor.id, ...base,
      },
    });
    const fila = await c.productoLocal.create({ data: { localId: ubic.id, baseId: p.id, activo: true } });
    await c.stockLocal.create({ data: { localId: ubic.id, productoId: fila.id, cantidad: 10 } });
    return p;
  }
  const vincular = (p, codigoInterno, descripcionProveedor = null, g = grupo) =>
    c.productoCodigoProveedor.create({ data: { grupoId: g.id, productoBaseId: p.id, proveedorId: arcor.id, codigoInterno, descripcionProveedor, activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO" } });

  const alfajor = await producto("Alfajor Tofi", { codigo_barra_secundario: barra() });
  await vincular(alfajor, "1001999", "ALF. TOFI NEGRO 12U");
  const bonobon = await producto("Bon o Bon");
  await vincular(bonobon, "1012631");
  const caramelo = await producto("Caramelo");
  await vincular(caramelo, "1004266");
  const turron = await producto("Turron");
  const chicle = await producto("Chicle");
  const palito = await producto("Palito");
  await vincular(palito, "1007777");
  const rocklets = await producto("Rocklets");
  await vincular(rocklets, "1008888");
  const mani = await producto("Mani");
  const barraCereal = await producto("Barra Cereal");
  const mogulF = await producto("Mogul Frutilla");
  const mogulL = await producto("Mogul Limon");
  const mogulN = await producto("Mogul Naranja");
  await c.codigoProveedorSurtido.create({ data: { grupoId: grupo.id, proveedorId: arcor.id, codigoInterno: "1020000", candidatos: [mogulF.id, mogulL.id] } });
  // La otra empresa: su producto, del mismo proveedor, con un vínculo suyo.
  const deOtra = await producto("De otra empresa", {}, grupoOtro, depOtro);
  await vincular(deOtra, "1099999", null, grupoOtro);
  const fichas = [alfajor, bonobon, caramelo, turron, chicle, palito, rocklets, mani, barraCereal, mogulF, mogulL, mogulN];
  ok("sembrado", true);

  /** Lo que nunca se toca: ficha, códigos propios, costos, precios y stock. */
  async function loQueNoSeToca() {
    const ids = fichas.map((p) => p.id);
    const bases = await c.productoBase.findMany({
      where: { id: { in: ids } }, orderBy: { id: "asc" },
      select: { id: true, nombre: true, sku: true, codigo_barra: true, codigo_barra_secundario: true, precio_costo: true, precio_venta: true, margen: true, activo: true, proveedor_id: true, proveedor2_id: true, proveedor3_id: true },
    });
    const filas = await c.productoLocal.findMany({ where: { baseId: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, precio_costo: true, precio_venta: true, margen: true, activo: true } });
    const stock = await c.stockLocal.findMany({ where: { producto: { baseId: { in: ids } } }, orderBy: { id: "asc" }, select: { id: true, cantidad: true } });
    return json({ bases, filas, stock });
  }
  const intactoAntes = await loQueNoSeToca();
  /** Los vínculos del proveedor en la empresa, comparables. */
  const vinculos = async () =>
    json(await c.productoCodigoProveedor.findMany({ where: { grupoId: grupo.id, proveedorId: arcor.id }, orderBy: { id: "asc" }, select: { id: true, productoBaseId: true, codigoInterno: true, activo: true, descripcionProveedor: true, origenAlta: true, metodoDeteccion: true, confirmadaEn: true } }));
  const surtido = async () => (await c.codigoProveedorSurtido.findFirst({ where: { grupoId: grupo.id, proveedorId: arcor.id, codigoInterno: "1020000" } })).candidatos;
  const vinculoDe = (p, codigoInterno) => c.productoCodigoProveedor.findFirst({ where: { grupoId: grupo.id, proveedorId: arcor.id, codigoInterno } });
  const P = { proveedorId: arcor.id, localId: dep.id };

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · consultar: guardado, forma sin prefijo, procedencia, surtido");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, productoId: alfajor.id });
    requerir("contesta", !r.error, r.texto);
    const v = r.datos.vinculos[0];
    igual("el código como está guardado y su forma sin prefijo según el motor", [v.codigo, v.formasSinPrefijo], ["1001999", [{ codigo: "1999", vinculaSolo: true }]]);
    igual("el producto y si está activo", [v.producto.id, v.activo, v.surtido], [alfajor.id, true, false]);
    ok("dice que lo dio de alta el motor", /motor/.test(v.aprendido.quien), v.aprendido.quien);
    ok("no trae el sku ni los códigos de barras del producto", !r.texto.includes(alfajor.sku) && !r.texto.includes(alfajor.codigo_barra), r.texto);
    const porCorto = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, codigo: "1999" });
    igual("por el código que imprime el papel encuentra el guardado con prefijo", porCorto.datos.vinculos.map((x) => x.codigo), ["1001999"]);
    const s = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, codigo: "1020000" });
    igual("el surtido viene marcado con sus variedades", s.datos.vinculos.map((x) => [x.surtido, x.variedades.map((y) => y.id)]), [[true, [mogulF.id, mogulL.id]]]);
    const ajeno = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, codigo: "1099999" });
    igual("el vínculo de otra empresa no se ve", ajeno.datos?.vinculos, []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · agregar, y la previsualización no escribe");
  // ═════════════════════════════════════════════════════════════════════════
  let opAgregar;
  {
    const antesV = await vinculos();
    const bitAntes = await c.auditoriaBitacora.count();
    const args = { ...P, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1003750", descripcionProveedor: "TURRON ARCOR 25G" }] };
    const vista = await herramienta("corregir_codigo_proveedor", uAdmin, args);
    requerir("previsualiza con confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("la previsualización no escribe vínculos ni Bitácora", [await vinculos(), await c.auditoriaBitacora.count()], [antesV, bitAntes]);
    const hecho = await herramienta("corregir_codigo_proveedor", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    requerir("aplica", !hecho.error && hecho.datos?.aplicado === true, hecho.texto);
    opAgregar = hecho.datos.operacion;
    const v = await vinculoDe(turron, "1003750");
    igual("queda como lo guarda el motor, confirmado por una persona", [v?.productoBaseId, v?.activo, v?.origenAlta, v?.metodoDeteccion, v?.confirmadaPorUsuarioId, !!v?.confirmadaEn], [turron.id, true, "VINCULACION_MANUAL", METODO_DETECCION.MANUAL, uAdmin.id, true]);
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(opAgregar.split(":")[1]) } });
    igual("una fila en la Bitácora, de origen MCP, con quién", [fila.accion, fila.origen, fila.usuarioId, (await c.auditoriaBitacora.count()) - bitAntes], [ACCION_CORREGIR, ORIGEN_MCP, uAdmin.id, 1]);
    ok("la fila guarda antes y después", fila.cambios[0].vinculo.antes === null && fila.cambios[0].vinculo.despues.productoBaseId === turron.id, json(fila.cambios));
    const reenviada = await herramienta("corregir_codigo_proveedor", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("la confirmación reenviada no aplica", reenviada.error && reenviada.texto.includes(MOTIVO_CONFIRMACION.USADA), reenviada.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · quitar por la forma corta, y reemplazar");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const { hecho } = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "quitar", productoId: alfajor.id, codigo: "1999" }] });
    requerir("quita", hecho && !hecho.error, hecho?.texto);
    const v = await vinculoDe(alfajor, "1001999");
    igual("se da de baja, no se borra", [!!v, v?.activo], [true, false]);
    const r = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "reemplazar", productoId: bonobon.id, codigoAnterior: "1012631", codigo: "1012632" }] });
    requerir("reemplaza", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    igual("el anterior de baja y el nuevo activo", [(await vinculoDe(bonobon, "1012631")).activo, (await vinculoDe(bonobon, "1012632"))?.activo], [false, true]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · masiva: varios productos en una llamada, una fila de Bitácora");
  // ═════════════════════════════════════════════════════════════════════════
  let opMasiva;
  let antesDeLaMasiva;
  {
    antesDeLaMasiva = await vinculos();
    const bitAntes = await c.auditoriaBitacora.count();
    const { hecho } = await corregir(uAdmin, {
      ...P,
      operaciones: [
        { tipo: "agregar", productoId: chicle.id, codigo: "1005555" },
        { tipo: "agregar", productoId: mani.id, codigo: "1006666" },
        { tipo: "quitar", productoId: caramelo.id, codigo: "1004266" },
      ],
    });
    requerir("aplica las tres", hecho && !hecho.error, hecho?.texto);
    opMasiva = hecho.datos.operacion;
    igual("las tres quedaron", [(await vinculoDe(chicle, "1005555"))?.activo, (await vinculoDe(mani, "1006666"))?.activo, (await vinculoDe(caramelo, "1004266")).activo], [true, true, false]);
    igual("una sola fila de Bitácora para las tres", (await c.auditoriaBitacora.count()) - bitAntes, 1);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · el código ya es de otro producto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sinDecir = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: chicle.id, codigo: "3750" === "x" ? "" : "1003750" }] });
    ok("sin decir qué hacer: sin confirmacionId, y ofrece mover o dejarEnLosDos", sinDecir.error && /mover/.test(sinDecir.texto) && /dejarEnLosDos/.test(sinDecir.texto), sinDecir.texto);
    const sinTexto = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: chicle.id, codigo: "1003750", siYaEsDeOtro: "dejarEnLosDos" }] });
    ok("dejarEnLosDos sin el texto del proveedor: sin confirmacionId", sinTexto.error && /descripcionProveedor/.test(sinTexto.texto), sinTexto.texto);
    const dos = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: chicle.id, codigo: "1003750", siYaEsDeOtro: "dejarEnLosDos", descripcionProveedor: "CHICLE BAZOOKA" }] });
    requerir("dejarEnLosDos con el texto aplica", dos.hecho && !dos.hecho.error, dos.hecho?.texto ?? dos.vista.texto);
    const alias = await vinculoDe(chicle, claveDeAlias("CHICLE BAZOOKA"));
    igual("el código queda en el turrón y el chicle se reconoce por código + texto", [(await vinculoDe(turron, "1003750")).productoBaseId, alias?.productoBaseId, alias?.activo], [turron.id, chicle.id, true]);
    const mover = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: chicle.id, codigo: "1003750", siYaEsDeOtro: "mover" }] });
    requerir("mover aplica", mover.hecho && !mover.hecho.error, mover.hecho?.texto ?? mover.vista.texto);
    igual("mover: el código pasa al chicle y el turrón lo pierde", (await vinculoDe(chicle, "1003750")).productoBaseId, chicle.id);
    // La siguiente factura con ese código machea según lo corregido: la cascada de la recepción.
    const contexto = await cargarContexto(c, { grupoId: grupo.id, localId: dep.id, proveedorId: arcor.id });
    const papel = buscarProductoDeLaLinea({ linea: { codigoProveedor: "3750", descripcion: "TURRON ARCOR 25G" }, contexto });
    igual("la próxima factura con 3750 machea con el chicle", papel.candidatos?.[0]?.productoBaseId, chicle.id);
    const quitado = buscarProductoDeLaLinea({ linea: { codigoProveedor: "1999", descripcion: "XX" }, contexto });
    ok("y la que trae 1999 (quitado del alfajor) ya no machea con el alfajor por código", !(quitado.candidatos ?? []).some((x) => x.productoBaseId === alfajor.id && x.vinculoId), json(quitado));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · surtido, duplicado y forma corta");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const atar = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: mogulF.id, codigo: "1020000" }] });
    ok("un surtido no se ata a una variedad, y ofrece las variedades", atar.error && /SURTIDO/.test(atar.texto) && /agregarVariedad/.test(atar.texto), atar.texto);
    const sumar = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregarVariedad", productoId: mogulN.id, codigo: "1020000" }] });
    requerir("agrega una variedad", sumar.hecho && !sumar.hecho.error, sumar.hecho?.texto ?? sumar.vista.texto);
    igual("el surtido tiene las tres", await surtido(), [mogulF.id, mogulL.id, mogulN.id]);
    const sacar = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "quitarVariedad", productoId: mogulN.id, codigo: "1020000" }] });
    requerir("saca una variedad", sacar.hecho && !sacar.hecho.error, sacar.hecho?.texto ?? sacar.vista.texto);
    const sola = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "quitarVariedad", productoId: mogulL.id, codigo: "1020000" }] });
    ok("no deja un surtido de una sola variedad", sola.error && /menos de 2/.test(sola.texto), sola.texto);
    igual("el surtido quedó con dos", await surtido(), [mogulF.id, mogulL.id]);
    const dup = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: palito.id, codigo: "1007777" }] });
    ok("duplicado: no hace nada, lo dice, y no da confirmacionId", dup.error && /ya tiene el código 1007777/.test(dup.texto), dup.texto);
    // El código nuevo es la forma corta de uno de otro producto: se informa.
    const corto = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: barraCereal.id, codigo: "7777" }] });
    ok("informa que el papel con 7777 hoy machea con el Palito por terminación", !corto.error && corto.datos?.confirmacionId && /7777.*1007777/.test(corto.texto), corto.texto);
    // La forma corta del código nuevo machea también con otro producto: se informa.
    const choque = await herramienta("corregir_codigo_proveedor", uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: barraCereal.id, codigo: "108888" }] });
    const pasos = choque.datos?.pasos ?? [];
    ok("informa que la forma sin prefijo 8888 también machea con Rocklets", !choque.error && pasos[0]?.avisos?.some((a) => /8888/.test(a) && /Rocklets/.test(a)), choque.texto);
    // Un código de barras nunca por terminación.
    const barras = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: barraCereal.id, codigo: "7790580123456" }] });
    requerir("agrega un código con forma de código de barras", barras.hecho && !barras.hecho.error, barras.hecho?.texto ?? barras.vista.texto);
    const cons = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, codigo: "7790580123456" });
    igual("sin forma corta", cons.datos.vinculos.map((v) => v.formasSinPrefijo), [[]]);
    const porCola = await herramienta("consultar_codigos_proveedor", uAdmin, { ...P, codigo: "123456" });
    igual("y su cola no lo encuentra", porCola.datos.vinculos, []);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · confirmación vencida o con el estado cambiado");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { ...P, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1009999" }] };
    const vista = await herramienta("corregir_codigo_proveedor", uAdmin, args);
    requerir("previsualiza", !!vista.datos?.confirmacionId, vista.texto);
    const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: "corregir_codigo_proveedor", usuarioId: uAdmin.id }, orderBy: { id: "desc" } });
    await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
    const vencida = await herramienta("corregir_codigo_proveedor", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("vencida: no aplica", vencida.error && vencida.texto.includes(MOTIVO_CONFIRMACION.VENCIDA), vencida.texto);
    const otra = await herramienta("corregir_codigo_proveedor", uAdmin, args);
    // En el medio, otra corrección le da ese código a otro producto.
    const medio = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: mani.id, codigo: "1009999" }] });
    requerir("la corrección del medio aplica", medio.hecho && !medio.hecho.error, medio.hecho?.texto);
    const cambiada = await herramienta("corregir_codigo_proveedor", uAdmin, { ...args, confirmacionId: otra.datos.confirmacionId });
    ok("con el estado cambiado: no aplica", cambiada.error, cambiada.texto);
    igual("el código sigue en el maní", (await vinculoDe(mani, "1009999")).productoBaseId, mani.id);
    // Un cambio en OTRO código del proveedor también la invalida: la
    // confirmación está atada al estado exacto, no solo a las filas que escribe.
    const args2 = { ...P, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1009191" }] };
    const vista2 = await herramienta("corregir_codigo_proveedor", uAdmin, args2);
    requerir("previsualiza otra", !!vista2.datos?.confirmacionId, vista2.texto);
    const otroCodigo = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: chicle.id, codigo: "1009292" }] });
    requerir("en el medio, una corrección de otro código", otroCodigo.hecho && !otroCodigo.hecho.error, otroCodigo.hecho?.texto);
    const conOtro = await herramienta("corregir_codigo_proveedor", uAdmin, { ...args2, confirmacionId: vista2.datos.confirmacionId });
    ok("con otro código cambiado en el medio: no aplica", conOtro.error && !(await vinculoDe(turron, "1009191")), conOtro.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · deshacer: todo como estaba, y respeta lo posterior");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // La masiva (sección 4) entera, con lo de después intacto en otros códigos.
    const d = await deshacer(uAdmin, { operacion: opMasiva, localId: dep.id });
    requerir("deshace la masiva", d.hecho && !d.hecho.error, d.hecho?.texto ?? d.vista.texto);
    igual("los creados se borran y el dado de baja vuelve", [await vinculoDe(chicle, "1005555"), await vinculoDe(mani, "1006666"), (await vinculoDe(caramelo, "1004266")).activo], [null, null, true]);
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(d.hecho.datos.operacion.split(":")[1]) } });
    igual("el deshacer queda en la Bitácora, de origen MCP", [fila.accion, fila.origen], [ACCION_DESHACER, ORIGEN_MCP]);
    const otraVez = await herramienta("deshacer_correccion_codigo", uAdmin, { operacion: opMasiva, localId: dep.id });
    ok("deshacerla otra vez: no hay nada que deshacer", otraVez.error && /ya está como antes/.test(otraVez.texto), otraVez.texto);

    // El agregado del turrón (sección 2) lo movió después otra corrección:
    // ese vínculo no se toca y se informa.
    const conPosterior = await herramienta("deshacer_correccion_codigo", uAdmin, { operacion: opAgregar, localId: dep.id });
    ok("lo que se tocó después no se deshace, y se dice", conPosterior.error && /cambió después/.test(conPosterior.texto), conPosterior.texto);

    // Lo que aprende el motor después también se respeta.
    const x = await corregir(uAdmin, { ...P, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1004444" }, { tipo: "agregar", productoId: palito.id, codigo: "1004445" }] });
    requerir("una corrección de dos códigos", x.hecho && !x.hecho.error, x.hecho?.texto ?? x.vista.texto);
    const filas = filasDeIdentidad({ grupoId: grupo.id, proveedorId: arcor.id, productoBaseId: turron.id, codigoProveedor: "1004444", descripcionProveedor: "TURRON EN FACTURA", metodoDeteccion: METODO_DETECCION.CODIGO_EXACTO }).filter((f) => f.codigoInterno === "1004444");
    await c.$transaction((tx) => persistirIdentidad(tx, filas));
    const d2 = await deshacer(uAdmin, { operacion: x.hecho.datos.operacion, localId: dep.id });
    requerir("deshace lo que no cambió", d2.hecho && !d2.hecho.error, d2.hecho?.texto ?? d2.vista.texto);
    igual("lo que aprendió el motor queda; el otro se deshace", [(await vinculoDe(turron, "1004444"))?.descripcionProveedor, await vinculoDe(palito, "1004445")], ["TURRON EN FACTURA", null]);
    ok("y lo informa", d2.hecho.datos.noSeTocan?.length === 1, json(d2.hecho.datos));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · otra empresa, permisos y la pantalla");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const ver = await herramienta("consultar_codigos_proveedor", uOtro, { proveedorId: arcor.id, productoId: alfajor.id, localId: depOtro.id });
    ok("otra empresa no ve el producto de ésta", ver.error && /no existe en tu empresa/.test(ver.texto), ver.texto);
    const tocar = await herramienta("corregir_codigo_proveedor", uOtro, { proveedorId: arcor.id, localId: depOtro.id, operaciones: [{ tipo: "quitar", productoId: alfajor.id, codigo: "1001999" }] });
    ok("ni lo toca", tocar.error && /no existe en tu empresa/.test(tocar.texto), tocar.texto);
    const desh = await herramienta("deshacer_correccion_codigo", uOtro, { operacion: opAgregar, localId: depOtro.id });
    ok("ni deshace una corrección de ésta", desh.error && /No hay ninguna corrección/.test(desh.texto), desh.texto);
    const sinPermiso = await herramienta("corregir_codigo_proveedor", uVer, { ...P, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1001111" }] });
    ok("sin productos.editar no corrige", sinPermiso.error && /productos\.editar/.test(sinPermiso.texto), sinPermiso.texto);
    const verSi = await herramienta("consultar_codigos_proveedor", uVer, { ...P, productoId: alfajor.id });
    ok("con productos.ver sí consulta", !verSi.error, verSi.texto);

    // Desde la pantalla (la ruta sin el MCP), la fila dice que no vino del chat.
    const contexto = { localId: dep.id, esDeposito: true };
    const cuerpo = { proveedorId: arcor.id, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1002222" }] };
    const previa = await comoPantalla(uAdmin, rutaCorregir, "POST", "/api/proveedores/codigos-vinculos/corregir", { cuerpo, contexto });
    requerir("la pantalla previsualiza", previa.status === 200 && previa.sePuede === true, json(previa));
    ok("y nombra el producto, no su id", previa.cambios?.[0]?.que?.includes("Turron"), json(previa.cambios));
    const aplica = await comoPantalla(uAdmin, rutaCorregir, "POST", "/api/proveedores/codigos-vinculos/corregir", { cuerpo: { ...cuerpo, aplicar: true, esperado: previa.huella }, contexto });
    requerir("la pantalla aplica", aplica.status === 200 && aplica.aplicado === true, json(aplica));
    const fila = await c.auditoriaBitacora.findFirst({ where: { id: Number(aplica.operacion.split(":")[1]) } });
    igual("la fila de la pantalla, sin origen MCP", [fila.accion, fila.origen], [ACCION_CORREGIR, null]);
    const malo = await comoPantalla(uAdmin, rutaCorregir, "POST", "/api/proveedores/codigos-vinculos/corregir", { cuerpo: { ...cuerpo, operaciones: [{ tipo: "agregar", productoId: turron.id, codigo: "1003333" }], aplicar: true, esperado: previa.huella }, contexto });
    ok("aplicar con una huella que no es la de lo pedido no escribe", malo.status === 409 && malo.sePuede === false && !(await vinculoDe(turron, "1003333")), json(malo));
    const desMalo = await comoPantalla(uAdmin, rutaDeshacer, "POST", "/api/proveedores/codigos-vinculos/deshacer", { cuerpo: { operacion: aplica.operacion, aplicar: true, esperado: "otra" }, contexto });
    ok("deshacer con una huella que no es la mostrada no escribe", desMalo.status === 409 && (await vinculoDe(turron, "1002222"))?.activo === true, json(desMalo));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("10 · revertir_prueba_erp deshace una corrección de la prueba");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antesV = await vinculos();
    const antesS = await surtido();
    const ini = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "Prueba de códigos", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const prueba = ini.datos.prueba;
    const r = await corregir(uAdmin, {
      ...P,
      sesionPrueba: prueba.id,
      operaciones: [
        { tipo: "agregar", productoId: turron.id, codigo: "1008080" },
        { tipo: "quitar", productoId: palito.id, codigo: "1007777" },
        { tipo: "agregarVariedad", productoId: mogulN.id, codigo: "1020000" },
      ],
    });
    requerir("corrige en la prueba", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    const vista = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const item = vista.datos.items.find((i) => i.herramienta === "corregir_codigo_proveedor");
    igual("se revierte con deshacer_correccion_codigo", [item?.decision, item?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["deshacer_correccion_codigo"]]);
    const hecho = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id, confirmacionId: vista.datos.confirmacionId });
    requerir("revierte", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("los vínculos y el surtido, como antes de la prueba", [await vinculos(), await surtido()], [antesV, antesS]);
    const rev = hecho.datos.revertidas?.find((x) => x.herramienta === "corregir_codigo_proveedor");
    igual("la comprobación no encuentra diferencias", rev?.comprobacion?.diferencias, []);
    igual("la prueba, revertida en total", (await c.pruebaErp.findUnique({ where: { id: prueba.id } })).reversion, "TOTAL");
    await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("11 · lo que nunca se toca");
  // ═════════════════════════════════════════════════════════════════════════
  igual("sku, códigos de barras, costos, precios, ficha y stock: iguales que al empezar", await loQueNoSeToca(), intactoAntes);
  void antesDeLaMasiva;
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-corrcod-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
