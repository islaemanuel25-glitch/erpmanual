// listar_productos_proveedor, CONTRA POSTGRES (2026-12-07).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpCatalogoProveedor.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// La herramienta corrida por `ejecutarHerramienta` —lo mismo que corre el
// servidor MCP— como usuarios con roles de verdad, sobre un proveedor armado
// como Arcor:
//
//   · aparecen todos sin repetir: principal, secundario (proveedor2 y 3), los
//     que solo tienen un vínculo aprendido, y las variedades de un surtido;
//   · el sku y los códigos del proveedor nunca se mezclan;
//   · el código guardado con el prefijo "10" que el papel no imprime viene con
//     su forma sin prefijo, y un alias de texto (`TXT:…`) no viene como código;
//   · el surtido, marcado con sus variedades;
//   · costo, venta y margen iguales a los de ver_producto en esa ubicación,
//     con la herencia de la ficha y el precio por unidad de un pack en un local;
//   · páginas de 200 con total y páginas, sin repetir ni saltear entre páginas,
//     también entre productos del mismo nombre;
//   · incluirSinStock e incluirInactivos;
//   · un local no ve lo exclusivo de otro, ni otra empresa lo suyo;
//   · el nombre del proveedor: único, exacto entre varios, y ambiguo con
//     candidatos;
//   · la consulta no escribe nada: se cuentan filas antes y después.
//
// La siembra va directo, como en las demás pruebas del MCP: no hay operación
// de la aplicación que siembre un vínculo aprendido sin pasar por una factura.
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-catalogo-proveedor-0123456789";

const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { preciosDeLaFicha } = await import("../../lib/mcp/herramientasEscritura.js");
const { DEFAULT_PERMISOS_SISTEMA, ENCARGADO } = await import("../../lib/rbac/systemRoles.js");
const { claveDeAlias } = await import("../../lib/proveedores/identidad/servicioIdentidad.js");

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
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: false }).map((h) => [h.nombre, h]));

/** Corre una herramienta como el usuario, igual que el servidor MCP. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: null, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos, recortado: (r.content ?? []).some((x) => /se recortaron/.test(x.text ?? "")) };
}
const catalogo = (usuario, args) => herramienta("listar_productos_proveedor", usuario, args);

/** Todas las páginas, juntas. */
async function todasLasPaginas(usuario, args) {
  const paginas = [];
  for (let pagina = 1; pagina <= 20; pagina += 1) {
    const r = await catalogo(usuario, { ...args, pagina });
    if (r.error) return { error: r.texto, paginas };
    paginas.push(r.datos);
    if (pagina >= r.datos.totalPaginas) break;
  }
  return { paginas, productos: paginas.flatMap((p) => p.productos) };
}

const marca = `ci-catprov-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  const localB = await c.local.create({ data: { nombre: `${marca}-localB`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [localA, localB]) await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: l.id } });
  for (const l of [dep, localA, localB]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  // La otra empresa, con su propio depósito y un producto propio del mismo proveedor.
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-grupo-otro` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otro`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolLocal = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: [...new Set([...DEFAULT_PERMISOS_SISTEMA[ENCARGADO], "productos.ver"])] } });
  const rolSinProductos = await c.rol.create({ data: { nombre: `${marca}-sin-productos`, permisos: ["pos.usar"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uA = await usuario("encargado-a", rolLocal.id, localA.id);
  const uSin = await usuario("sin-productos", rolSinProductos.id, localA.id);

  const datosProveedor = { listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true };
  const arcor = await c.proveedor.create({ data: { nombre: `${marca} Arcor`, creadoEnLocalId: dep.id, ...datosProveedor } });
  const otro = await c.proveedor.create({ data: { nombre: `${marca} Otro`, creadoEnLocalId: dep.id, ...datosProveedor } });
  const golosinas = await c.proveedor.create({ data: { nombre: `${marca} Golosinas`, creadoEnLocalId: dep.id, ...datosProveedor } });
  const golosinasNorte = await c.proveedor.create({ data: { nombre: `${marca} Golosinas Norte`, creadoEnLocalId: dep.id, ...datosProveedor } });
  const ajeno = await c.proveedor.create({ data: { nombre: `${marca} Ajeno`, creadoEnLocalId: depOtro.id, ...datosProveedor } });

  let nBarra = 0;
  const barra = () => `77${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
  /** Un producto del depósito con su fila y su stock en cada ubicación pedida. */
  async function producto(nombre, base = {}, { locales = [dep, localA, localB], stock = 10, filaLocal = {} } = {}) {
    const p = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} ${nombre}`, codigo_barra: barra(),
        unidad_medida: "unidad", precio_costo: 1000, precio_venta: 1300, margen: 30, redondeo_100: false, activo: true, ...base,
      },
    });
    for (const l of locales) {
      const fila = await c.productoLocal.create({ data: { localId: l.id, baseId: p.id, activo: true, ...(filaLocal[l.id] ?? {}) } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: fila.id, cantidad: typeof stock === "object" ? stock[l.id] ?? 10 : stock } });
    }
    return p;
  }
  const vincular = (p, codigoInterno, descripcionProveedor = null, proveedorId = arcor.id) =>
    c.productoCodigoProveedor.create({ data: { grupoId: grupo.id, productoBaseId: p.id, proveedorId, codigoInterno, descripcionProveedor, activo: true, origenAlta: "VINCULACION_MANUAL" } });

  // Principal, pack de 12, con SKU propio y código guardado con el prefijo "10".
  const alfajor = await producto("Alfajor Tofi", { proveedor_id: arcor.id, unidad_medida: "pack", factor_pack: 12, sku: "SKU-ALF-1", codigo_barra_secundario: barra(), precio_costo: 12000, precio_venta: 15600 });
  await vincular(alfajor, "1001999", "ALF. TOFI NEGRO 12U");
  // Como proveedor secundario.
  const bonobon = await producto("Bon o Bon", { proveedor_id: otro.id, proveedor2_id: arcor.id });
  await vincular(bonobon, "1012631");
  // Como tercero, sin stock en el local A.
  const gomitas = await producto("Gomitas", { proveedor3_id: arcor.id }, { stock: { [localA.id]: 0 } });
  // Solo por vínculo aprendido: la ficha dice otro proveedor. Más un alias de texto.
  const caramelos = await producto("Caramelos", { proveedor_id: otro.id });
  await vincular(caramelos, "1004266");
  await vincular(caramelos, claveDeAlias("CARAMELO MASTICABLE SURT"), "CARAMELO MASTICABLE SURT");
  // Inactivo, como lo deja `productos/editar`: la ficha y todas sus filas de ubicación.
  const inactivoEn = Object.fromEntries([dep, localA, localB].map((l) => [l.id, { activo: false }]));
  const chicle = await producto("Chicle", { proveedor_id: arcor.id, activo: false }, { filaLocal: inactivoEn });
  await vincular(chicle, "1015404");
  // Un surtido de dos variedades que no tienen al proveedor en la ficha.
  const mogulF = await producto("Mogul Frutilla", {});
  const mogulL = await producto("Mogul Limon", {});
  await c.codigoProveedorSurtido.create({ data: { grupoId: grupo.id, proveedorId: arcor.id, codigoInterno: "1020000", candidatos: [mogulF.id, mogulL.id] } });
  // Con precio propio en el local A: la herencia de la ficha.
  const turron = await producto("Turron", { proveedor_id: arcor.id }, { filaLocal: { [localA.id]: { precio_costo: 1100, precio_venta: 1700, margen: 54.55 } } });
  // Exclusivo del local B.
  const exclusivoB = await c.productoBase.create({
    data: { grupoId: grupo.id, creadoEnLocalId: localB.id, nombre: `${marca} Exclusivo B`, unidad_medida: "unidad", precio_costo: 500, precio_venta: 700, proveedor_id: arcor.id, activo: true },
  });
  await c.productoLocal.create({ data: { localId: localB.id, baseId: exclusivoB.id, activo: true } });
  // De la otra empresa, con el mismo proveedor y un vínculo suyo.
  const deOtraEmpresa = await c.productoBase.create({
    data: { grupoId: grupoOtro.id, creadoEnLocalId: depOtro.id, nombre: `${marca} De otra empresa`, unidad_medida: "unidad", precio_costo: 1, precio_venta: 2, proveedor_id: arcor.id, activo: true },
  });
  await c.productoCodigoProveedor.create({ data: { grupoId: grupoOtro.id, productoBaseId: deOtraEmpresa.id, proveedorId: arcor.id, codigoInterno: "1099999", activo: true } });
  await c.productoBase.create({ data: { grupoId: grupoOtro.id, creadoEnLocalId: depOtro.id, nombre: `${marca} Del ajeno`, unidad_medida: "unidad", precio_costo: 1, precio_venta: 2, proveedor_id: ajeno.id, activo: true } });
  // Los de nombre parecido, para buscar por nombre.
  await producto("Pastillas", { proveedor_id: golosinas.id });
  await producto("Chupetines", { proveedor_id: golosinasNorte.id });
  // Relleno para paginar: 210, del depósito, con diez de un mismo nombre.
  await c.productoBase.createMany({
    data: Array.from({ length: 210 }, (_, i) => ({
      grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: arcor.id, unidad_medida: "unidad", precio_costo: 100, precio_venta: 130, activo: true,
      nombre: i < 10 ? `${marca} Relleno repetido` : `${marca} Relleno ${String(i).padStart(3, "0")}`,
    })),
  });
  const rellenos = (await c.productoBase.findMany({ where: { grupoId: grupo.id, nombre: { startsWith: `${marca} Relleno` } }, select: { id: true } })).map((p) => p.id);
  requerir("siembra completa", rellenos.length === 210, String(rellenos.length));

  const ids = (lista) => lista.map((p) => p.id);
  const de = (lista, p) => lista.find((x) => x.id === p.id);
  const ordenados = (xs) => [...xs].sort((a, b) => a - b);

  /** Lo que una lectura no puede cambiar, contado. */
  async function foto() {
    const contar = (m, where = {}) => c[m].count({ where });
    const [pb, pl, st, vin, sur, bit, ast, imp, fil, conf, lec, prov, ped] = await Promise.all([
      contar("productoBase"), contar("productoLocal"), contar("stockLocal"), contar("productoCodigoProveedor"), contar("codigoProveedorSurtido"),
      contar("auditoriaBitacora"), contar("auditoriaStock"), contar("importacionListaProveedor"), contar("importacionListaFila"), contar("mcpConfirmacion"),
      contar("lecturaProductoProveedor"), contar("proveedor"), contar("pedidoProveedor"),
    ]);
    const precios = await c.productoLocal.findMany({ where: { base: { grupoId: grupo.id } }, select: { id: true, precio_costo: true, precio_venta: true, activo: true }, orderBy: { id: "asc" } });
    return { pb, pl, st, vin, sur, bit, ast, imp, fil, conf, lec, prov, ped, precios: json(precios) };
  }
  const antes = await foto();
  const llamadasAntes = await c.mcpLlamada.count();
  let llamadas = 0;
  const contada = async (p) => { llamadas += 1; return p; };

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · todos, sin repetir, en páginas de 200");
  // ═════════════════════════════════════════════════════════════════════════
  const esperadosDep = [alfajor, bonobon, gomitas, caramelos, mogulF, mogulL, turron].map((p) => p.id).concat(rellenos);
  const enDep = await todasLasPaginas(uAdmin, { proveedorId: arcor.id, localId: dep.id, tamanioPagina: 200 });
  llamadas += enDep.paginas.length;
  requerir("contesta", !enDep.error, enDep.error);
  igual("total y páginas", [enDep.paginas[0].total, enDep.paginas[0].totalPaginas, enDep.paginas.length], [esperadosDep.length, 2, 2]);
  igual("la primera página trae 200, completa y sin aviso de recorte", [enDep.paginas[0].productos.length, enDep.paginas[0].pagina], [200, 1]);
  igual("son exactamente los del proveedor: principal, secundario, tercero, por vínculo, del surtido", ordenados(ids(enDep.productos)), ordenados(esperadosDep));
  igual("ninguno se repite entre páginas", new Set(ids(enDep.productos)).size, enDep.productos.length);
  igual("el proveedor resuelto", enDep.paginas[0].proveedor, { id: arcor.id, nombre: arcor.nombre });
  const nombresEnOrden = enDep.productos.map((p) => `${p.nombre}#${String(p.id).padStart(10, "0")}`);
  igual("orden estable por nombre y id, también entre los del mismo nombre", nombresEnOrden, [...nombresEnOrden].sort());
  ok("no trae el inactivo, ni el exclusivo de B, ni el de otra empresa", ![chicle.id, exclusivoB.id, deOtraEmpresa.id].some((id) => esperadosDep.includes(id) || ids(enDep.productos).includes(id)));
  const deA100 = await contada(await catalogo(uAdmin, { proveedorId: arcor.id, localId: dep.id, tamanioPagina: 100, pagina: 3 }));
  igual("con 100 por página, la tercera trae los 17 restantes", [deA100.datos?.productos?.length, deA100.datos?.totalPaginas], [esperadosDep.length - 200, 3]);
  // El tope lo hace cumplir el SDK del MCP con el esquema, antes de correr la
  // herramienta; la ruta igual acota, por si la llaman con otro número.
  ok("el esquema rechaza más de 200 por página", HERRAMIENTA.listar_productos_proveedor.argumentos.tamanioPagina.safeParse(201).success === false);
  const tope = await contada(await catalogo(uAdmin, { proveedorId: arcor.id, localId: dep.id, tamanioPagina: 500 }));
  igual("la ruta acota a 200 lo que llegue de más", [tope.datos?.tamanioPagina, tope.datos?.productos?.length], [200, 200]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · sku, códigos del proveedor, prefijo y surtido");
  // ═════════════════════════════════════════════════════════════════════════
  const pAlf = de(enDep.productos, alfajor);
  igual("el sku viaja solo, en su campo", pAlf.sku, "SKU-ALF-1");
  igual("el código guardado, con la forma sin el prefijo 10", pAlf.codigosProveedor, [{ codigo: "1001999", formasSinPrefijo: [{ codigo: "1999", vinculaSolo: true }], surtido: false }]);
  igual("los dos códigos de barras", [pAlf.codigoBarra, pAlf.codigoBarraSecundario], [alfajor.codigo_barra, alfajor.codigo_barra_secundario]);
  igual("la descripción aprendida", pAlf.descripcionesProveedor, [{ descripcion: "ALF. TOFI NEGRO 12U" }]);
  const todosLosCodigos = enDep.productos.flatMap((p) => p.codigosProveedor.flatMap((x) => [x.codigo, ...x.formasSinPrefijo.map((f) => f.codigo)]));
  ok("ningún sku aparece como código del proveedor", !enDep.productos.some((p) => p.sku && todosLosCodigos.includes(p.sku)));
  ok("ningún alias de texto aparece como código", !todosLosCodigos.some((x) => String(x).startsWith("TXT:")), json(todosLosCodigos.filter((x) => String(x).startsWith("TXT:"))));
  const pCar = de(enDep.productos, caramelos);
  igual("por vínculo: su código con la forma corta, y el texto del alias como descripción", [pCar.codigosProveedor, pCar.descripcionesProveedor], [
    [{ codigo: "1004266", formasSinPrefijo: [{ codigo: "4266", vinculaSolo: true }], surtido: false }],
    [{ descripcion: "CARAMELO MASTICABLE SURT" }],
  ]);
  igual("el de proveedor secundario, con su código", de(enDep.productos, bonobon).codigosProveedor, [{ codigo: "1012631", formasSinPrefijo: [{ codigo: "12631", vinculaSolo: true }], surtido: false }]);
  igual("sin vínculo: sin códigos", de(enDep.productos, gomitas).codigosProveedor, []);
  const variedades = [{ id: mogulF.id, nombre: mogulF.nombre }, { id: mogulL.id, nombre: mogulL.nombre }];
  for (const v of [mogulF, mogulL]) {
    igual(`${v.nombre.slice(marca.length + 1)}: el surtido marcado, con sus dos variedades`, de(enDep.productos, v).codigosProveedor, [{ codigo: "1020000", formasSinPrefijo: [], surtido: true, variedades }]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · costo, venta y margen iguales a ver_producto");
  // ═════════════════════════════════════════════════════════════════════════
  const enA = await todasLasPaginas(uAdmin, { proveedorId: arcor.id, localId: localA.id, tamanioPagina: 200 });
  llamadas += enA.paginas.length;
  requerir("contesta en el local A", !enA.error, enA.error);
  for (const [donde, lista, localId] of [["depósito", enDep.productos, dep.id], ["local A", enA.productos, localA.id]]) {
    for (const p of [alfajor, turron, bonobon]) {
      const v = await contada(await herramienta("ver_producto", uAdmin, { productoId: p.id, localId }));
      const ficha = v.datos?.item;
      const precios = preciosDeLaFicha(ficha);
      const fila = de(lista, p);
      const campos = (x) => [x?.costoPorUnidad, x?.costoPorBulto, x?.ventaPorUnidad, x?.ventaPorBulto, x?.unidadesPorBulto, x?.margen, x?.activo, x?.unidadMedida];
      igual(`${donde} · ${p.nombre.slice(marca.length + 1)}: igual que ver_producto`, campos(fila), campos({ ...precios, margen: ficha.margen, activo: ficha.activo, unidadMedida: ficha.unidadMedida }));
    }
  }
  const alfA = de(enA.productos, alfajor);
  igual("en el local, el pack de 12 también por unidad", [alfA.ventaPorUnidad, alfA.ventaPorBulto, alfA.costoPorUnidad, alfA.unidadesPorBulto], [1300, 15600, 1000, 12]);
  igual("la herencia: el turrón con su precio del local A y el de la ficha en el depósito", [de(enA.productos, turron).ventaPorUnidad, de(enDep.productos, turron).ventaPorUnidad], [1700, 1300]);
  igual("el stock de esa ubicación", [de(enA.productos, gomitas).stock, de(enDep.productos, gomitas).stock, de(enDep.productos, { id: rellenos[0] }).stock], [0, 10, null]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · incluirSinStock e incluirInactivos");
  // ═════════════════════════════════════════════════════════════════════════
  ok("por defecto, el sin stock está", ids(enA.productos).includes(gomitas.id));
  const conStock = await todasLasPaginas(uAdmin, { proveedorId: arcor.id, localId: localA.id, incluirSinStock: false, tamanioPagina: 200 });
  llamadas += conStock.paginas.length;
  igual("sin los de stock cero: solo los que tienen stock en el local A", ordenados(ids(conStock.productos)), ordenados([alfajor, bonobon, caramelos, mogulF, mogulL, turron].map((p) => p.id)));
  const conInactivos = await todasLasPaginas(uAdmin, { proveedorId: arcor.id, localId: dep.id, incluirInactivos: true, tamanioPagina: 200 });
  llamadas += conInactivos.paginas.length;
  igual("con los inactivos: el chicle, marcado inactivo", [ids(conInactivos.productos).includes(chicle.id), de(conInactivos.productos, chicle)?.activo, conInactivos.productos.length], [true, false, esperadosDep.length + 1]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · un local no ve lo de otro, ni otra empresa");
  // ═════════════════════════════════════════════════════════════════════════
  ok("el local A no ve el exclusivo de B", !ids(enA.productos).includes(exclusivoB.id));
  const enB = await todasLasPaginas(uAdmin, { proveedorId: arcor.id, localId: localB.id, tamanioPagina: 200 });
  llamadas += enB.paginas.length;
  ok("el local B sí", ids(enB.productos).includes(exclusivoB.id));
  const propio = await contada(await catalogo(uA, { proveedorId: arcor.id, tamanioPagina: 200 }));
  igual("el encargado de A, sin localId: su local", [propio.datos?.localId, propio.datos?.total], [localA.id, enA.paginas[0].total]);
  const ajenoLocal = await contada(await catalogo(uA, { proveedorId: arcor.id, localId: localB.id }));
  ok("el encargado de A no puede pedir el local B", ajenoLocal.error, ajenoLocal.texto);
  const sinPermiso = await contada(await catalogo(uSin, { proveedorId: arcor.id }));
  ok("sin permiso de ver productos, no", sinPermiso.error && /permiso/i.test(sinPermiso.texto), sinPermiso.texto);
  const deOtra = await contada(await catalogo(uAdmin, { proveedorId: ajeno.id, localId: dep.id }));
  ok("un proveedor de otra empresa no se encuentra", deOtra.error && /No hay ningún proveedor/.test(deOtra.texto), deOtra.texto);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · el proveedor por nombre");
  // ═════════════════════════════════════════════════════════════════════════
  const porNombre = await contada(await catalogo(uAdmin, { proveedor: `${marca} arcor`, localId: dep.id, tamanioPagina: 1 }));
  igual("por nombre, sin mayúsculas", [porNombre.datos?.proveedor?.id, porNombre.datos?.total], [arcor.id, esperadosDep.length]);
  const exacto = await contada(await catalogo(uAdmin, { proveedor: `${marca} Golosinas`, localId: dep.id }));
  igual("el exacto gana entre los que lo contienen", exacto.datos?.proveedor?.id, golosinas.id);
  const ambiguo = await contada(await catalogo(uAdmin, { proveedor: `${marca} Golo`, localId: dep.id }));
  ok("ambiguo: error con los candidatos y sus ids", ambiguo.error && ambiguo.texto.includes(`proveedorId ${golosinas.id}`) && ambiguo.texto.includes(`proveedorId ${golosinasNorte.id}`), ambiguo.texto);
  const nada = await contada(await catalogo(uAdmin, { proveedor: `${marca} No existe`, localId: dep.id }));
  ok("un nombre que no existe lo dice", nada.error && /No hay ningún proveedor/.test(nada.texto), nada.texto);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · no escribe nada");
  // ═════════════════════════════════════════════════════════════════════════
  igual("las tablas del ERP, igual que antes", await foto(), antes);
  igual("solo el registro de llamadas del MCP, una por llamada", (await c.mcpLlamada.count()) - llamadasAntes, llamadas);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-catprov-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
