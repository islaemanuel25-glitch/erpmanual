// LÍMITES DE STOCK Y CONTROL DE STOCK DESDE EL MCP, CONTRA POSTGRES (2026-12-09).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpStockLimitesYControl.mjs
//
// configurar_limites_stock, deshacer_limites_stock, consultar_control_stock,
// consultar_historial_controles, finalizar_control_stock, contar_stock con
// límites y deshacer_conteo de una puesta en cero, corridas por
// `ejecutarHerramienta` —lo mismo que corre el servidor MCP— con sus dos pasos:
//
//   · 9 de Oro en el depósito por texto: 5 y 10 cajas de 12 → 60 y 120;
//   · un local en unidades; solo mínimo, solo máximo, los dos, mínimo 0;
//     máximo menor que el mínimo → no se aplica nada; por categoría; un
//     producto del depósito sin pack toma las sueltas; el stock no cambia;
//   · deshacer los límites respetando un cambio posterior;
//   · el control: resumen, contados, pendientes y diferencias iguales a lo que
//     contesta la pantalla; la diferencia contra el stock al contar con una
//     venta en el medio; el impacto al costo; paginación completa sin repetir;
//   · terminar con poner_en_cero y con dejar_como_estan; deshacer_conteo
//     revierte la puesta en cero, una sola vez; el historial;
//   · contar con límites en cualquier combinación, y un límite rechazado no
//     cuenta nada;
//   · permisos, otra ubicación y otra empresa; revertir_prueba_erp.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-limites-control-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const { ACCION_BITACORA_LIMITES, ACCION_BITACORA_DESHACER_LIMITES } = await import("../../lib/stock/limitesEnLote.js");
const { ACCION_BITACORA_TERMINAR_CONTROL, ACCION_AUDITORIA_CONTROL, FILTRO_CONTROL } = await import("../../lib/stock/control/controlStock.js");
const rutaLote = await import("../../app/api/stock_locales/limites/lote/route.js");
const rutaListar = await import("../../app/api/stock_locales/listar/route.js");
const rutaControl = await import("../../app/api/stock_locales/control/route.js");
const rutaDiferencias = await import("../../app/api/stock_locales/control/diferencias/route.js");
const rutaPuestosEnCero = await import("../../app/api/stock_locales/control/puestos-en-cero/route.js");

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
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8209;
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
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}
/** La ruta como la llama una pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto), "content-type": "application/json" };
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, ...(cuerpo ? { body: JSON.stringify(cuerpo) } : {}) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-limctl-${Date.now()}`;
const N = (v) => (v == null ? null : Number(v));
// El día de Argentina. Se toma al arrancar y otra vez al consultar: si la
// corrida cruza la medianoche, el control queda con fecha de un día o del
// otro, y el rango de los dos lo cubre sin depender de la hora en que corra.
const diaArgentino = () => new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
const alArrancar = diaArgentino();

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const local = await c.local.create({ data: { nombre: `${marca}-local` } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const grupoOtro = await c.grupo.create({ data: { nombre: `${marca}-grupo-otro` } });
  const depOtro = await c.local.create({ data: { nombre: `${marca}-deposito-otro`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupoOtro.id, localId: depOtro.id } });
  await c.configuracionLocal.create({ data: { localId: depOtro.id, exigirOperador: false } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-solo-ver`, permisos: ["productos.ver", "stock.ver"] } });
  const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: ["stock.ver", "stock.editar", "stock.control.contar", "stock.control.gestionar"] } });
  const usuario = (n, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uAdmin = await usuario("admin", rolAdmin.id, dep.id);
  const uVer = await usuario("solo-ver", rolVer.id, dep.id);
  const uOtro = await usuario("admin-otro", rolAdmin.id, depOtro.id);
  const uLocal = await usuario("encargado-local", rolEncargado.id, local.id);
  // Un administrador con su local: el del depósito queda atado al depósito.
  const uAdminLocal = await usuario("admin-local", rolAdmin.id, local.id);

  const cat = await c.categoria.create({ data: { nombre: `${marca} Galletitas` } });
  const catOtra = await c.categoria.create({ data: { nombre: `${marca} Yerbas` } });
  let nBarra = 0;
  const barra = () => `77${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
  /** Un producto con su fila de stock (si `stock` no es null) en esa ubicación. */
  async function producto(l, nombre, { stock = 0, factor = 12, unidad = "pack", categoriaId = cat.id, min = null, max = null, costo = 1200, grupoId = grupo.id } = {}) {
    const b = await c.productoBase.create({
      data: {
        grupoId, creadoEnLocalId: l.id, nombre: `${marca} ${nombre}`, codigo_barra: barra(), categoria_id: categoriaId,
        unidad_medida: unidad, factor_pack: factor, precio_costo: costo, precio_venta: costo * 1.5, margen: 50, redondeo_100: false, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo: true, precio_costo: costo } });
    const sl = stock === null ? null : await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: stock, stockMin: min, stockMax: max } });
    return { baseId: b.id, pl: pl.id, sl: sl?.id ?? null, nombre: b.nombre, localId: l.id };
  }
  const clasicas = await producto(dep, "9 de Oro Clásicas", { stock: 30 });
  const agridulce = await producto(dep, "9 de Oro Agridulce", { stock: null });
  const light = await producto(dep, "9 de Oro Light", { stock: 12, min: 24, max: 48 });
  const yerba = await producto(dep, "Yerba Suelta", { stock: 7, factor: 1, unidad: "unidad", categoriaId: catOtra.id, costo: 500 });
  const rellenos = [];
  // Treinta con el MISMO nombre: el orden entre páginas lo decide el desempate.
  for (let i = 0; i < 30; i++) rellenos.push(await producto(dep, "Relleno Igual", { stock: 1, categoriaId: catOtra.id, factor: 1, unidad: "unidad", costo: 100 }));
  const gaseosa = await producto(local, "Gaseosa Local", { stock: 9, factor: 6, categoriaId: catOtra.id, costo: 600 });
  const agua = await producto(local, "Agua Local", { stock: 4, factor: 6, categoriaId: catOtra.id, costo: 300 });
  const ajeno = await producto(depOtro, "9 de Oro Ajeno", { stock: 5, grupoId: grupoOtro.id });
  const delDeposito = [clasicas, agridulce, light, yerba, ...rellenos];

  const fila = async (p) => c.stockLocal.findFirst({ where: { localId: p.localId, productoId: p.pl } });
  const limitesDe = async (p) => { const f = await fila(p); return f ? [N(f.stockMin), N(f.stockMax)] : null; };
  const cantidades = async () => Promise.all([...delDeposito, gaseosa, agua].map(async (p) => N((await fila(p))?.cantidad ?? null)));
  const cantidadesAntes = await cantidades();
  const vender = (p, queda) =>
    c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.VENTA, referencia: "9109" });
      await tx.stockLocal.update({ where: { id: p.sl }, data: { cantidad: queda } });
    });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · 9 de Oro en el depósito, por texto: 5 y 10 cajas de 12");
  // ═════════════════════════════════════════════════════════════════════════
  let opNueveDeOro;
  {
    const args = { localId: dep.id, texto: `${marca} 9 de oro`, minimo: { bultos: 5 }, maximo: { bultos: 10 } };
    const vista = await herramienta("configurar_limites_stock", uAdmin, args);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("lista todas las variedades que encuentra el buscador de la caja", vista.datos.productos.map((p) => p.productoId).sort(), [clasicas.baseId, agridulce.baseId, light.baseId].sort());
    const vc = vista.datos.productos.find((p) => p.productoId === clasicas.baseId);
    igual("antes y después en bultos y en unidades", [vc.antes.minimo, vc.despues.minimo.unidades, vc.despues.minimo.bultos, vc.despues.maximo.unidades, vc.despues.maximo.bultos], [null, 60, 5, 120, 10]);
    igual("la previsualización no escribió", await limitesDe(light), [24, 48]);
    const r = { vista, hecho: await herramienta("configurar_limites_stock", uAdmin, { ...args, confirmacionId: vista.datos.confirmacionId }) };
    requerir("aplica", r.hecho && !r.hecho.error && r.hecho.datos?.aplicado, r.hecho?.texto);
    opNueveDeOro = r.hecho.datos.operacion;
    igual("las tres quedan en 60 y 120 unidades", await Promise.all([clasicas, agridulce, light].map(limitesDe)), [[60, 120], [60, 120], [60, 120]]);
    ok("la que no tenía fila de stock la tiene, en cero", N((await fila(agridulce))?.cantidad) === 0);
    ok("y quedan configuradas", (await fila(agridulce))?.limitesConfiguradosAt != null);
    const b = await c.auditoriaBitacora.findFirst({ where: { id: Number(opNueveDeOro.split(":")[1]) } });
    igual("la Bitácora: acción, origen MCP, usuario, tres productos con antes y después", [b.accion, b.origen, b.usuarioId, b.cambios.length, b.cambios.find((x) => Number(x.id) === light.pl)?.minimo], [ACCION_BITACORA_LIMITES, "MCP", uAdmin.id, 3, { antes: 24, despues: 60 }]);
    igual("y una fila de auditoría por producto, como el modal", await c.auditoriaStock.count({ where: { localId: dep.id, accion: "LIMITES", productoLocalId: { in: [clasicas.pl, agridulce.pl, light.pl] } } }), 3);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · un local en unidades, y solo mínimo, solo máximo, los dos, mínimo 0");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await enDos("configurar_limites_stock", uAdminLocal, { localId: local.id, productos: [{ productoId: gaseosa.baseId }], minimo: { cantidad: 6 }, maximo: { cantidad: 18 } });
    ok("en un local va en unidades", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    igual("la gaseosa: 6 y 18 unidades", await limitesDe(gaseosa), [6, 18]);
    const enBultos = await herramienta("configurar_limites_stock", uAdminLocal, { localId: local.id, productos: [{ productoId: agua.baseId }], minimo: { bultos: 2 } });
    ok("en un local, en bultos no: dice cómo se escribe", enBultos.error && /cantidad/.test(enBultos.texto), enBultos.texto);

    const soloMin = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: light.baseId }], minimo: { bultos: 2 } });
    ok("solo el mínimo", soloMin.hecho && !soloMin.hecho.error, soloMin.hecho?.texto ?? soloMin.vista.texto);
    igual("el máximo queda como estaba", await limitesDe(light), [24, 120]);
    const soloMax = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: light.baseId }], maximo: { bultos: 3, sueltas: 6 } });
    ok("solo el máximo", soloMax.hecho && !soloMax.hecho.error, soloMax.hecho?.texto ?? soloMax.vista.texto);
    igual("el mínimo queda como estaba; 3 bultos + 6 sueltas = 42", await limitesDe(light), [24, 42]);
    const losDos = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: light.baseId, minimo: { bultos: 1 }, maximo: { bultos: 4 } }] });
    ok("los dos, por producto", losDos.hecho && !losDos.hecho.error, losDos.hecho?.texto ?? losDos.vista.texto);
    igual("12 y 48", await limitesDe(light), [12, 48]);
    const cero = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: light.baseId }], minimo: { bultos: 0 } });
    ok("mínimo 0", cero.hecho && !cero.hecho.error, cero.hecho?.texto ?? cero.vista.texto);
    igual("queda en 0, que es un valor", await limitesDe(light), [0, 48]);
    // Bultos para un producto sin pack: no se asume nada (2026-12-09).
    const enBultosSinPack = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: yerba.baseId }], minimo: { sueltas: 3 }, maximo: { bultos: 5 } });
    ok("un producto del depósito sin pack en bultos: rechazado, sin confirmacionId", enBultosSinPack.error && !enBultosSinPack.datos?.confirmacionId && /no tiene pack/.test(enBultosSinPack.texto), enBultosSinPack.texto);
    igual("y no escribió", await limitesDe(yerba), [null, null]);
    const sinPack = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: yerba.baseId }], minimo: { sueltas: 3 }, maximo: { sueltas: 5 } });
    ok("un producto del depósito sin pack va en sueltas", sinPack.hecho && !sinPack.hecho.error, sinPack.hecho?.texto ?? sinPack.vista.texto);
    igual("3 y 5 sueltas", await limitesDe(yerba), [3, 5]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · máximo menor que el mínimo: no se aplica nada del lote");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await Promise.all([light, clasicas].map(limitesDe));
    const r = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: clasicas.baseId, minimo: { bultos: 1 } }, { productoId: light.baseId, minimo: { bultos: 5 }, maximo: { bultos: 2 } }] });
    ok("se rechaza con su motivo y sin confirmacionId", r.error && !r.datos?.confirmacionId && /máximo/.test(r.texto), r.texto);
    const contandoElQueTenia = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: clasicas.baseId }], maximo: { bultos: 2 } });
    ok("también contando el mínimo que ya tenía (60 > 24)", contandoElQueTenia.error && /ya tenía/.test(contandoElQueTenia.texto), contandoElQueTenia.texto);
    igual("nada cambió", await Promise.all([light, clasicas].map(limitesDe)), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("4 · por categoría, y el stock no cambió");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const r = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, categoriaId: cat.id, maximo: { bultos: 20 } });
    ok("previsualiza por categoría", !r.error && !!r.datos?.confirmacionId, r.texto);
    igual("los tres de la categoría, nada más", r.datos?.productos?.map((p) => p.productoId).sort(), [clasicas.baseId, agridulce.baseId, light.baseId].sort());
    const muchos = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, texto: `${marca} relleno`, maximo: { cantidad: 9 } });
    igual("por texto, los treinta del mismo nombre", muchos.datos?.total, 30);
    igual("las cantidades de stock, intactas", await cantidades(), cantidadesAntes.map((x, i) => (i === 1 ? 0 : x)));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("5 · deshacer los límites, respetando un cambio posterior");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Alguien cambia las Clásicas desde la pantalla después del lote.
    const contexto = { localId: dep.id, esDeposito: true };
    const previa = await comoPantalla(uAdmin, rutaLote, "POST", "/api/stock_locales/limites/lote", { cuerpo: { productos: [{ productoId: clasicas.baseId }], maximo: { bultos: 11 } }, contexto });
    requerir("la ruta previsualiza", previa.status === 200 && previa.sePuede, json(previa));
    const malo = await comoPantalla(uAdmin, rutaLote, "POST", "/api/stock_locales/limites/lote", { cuerpo: { productos: [{ productoId: clasicas.baseId }], maximo: { bultos: 11 }, aplicar: true, esperado: `${previa.huella}x` }, contexto });
    ok("con otra huella la ruta no escribe", malo.status === 409 && (await limitesDe(clasicas))[1] === 120, json(malo));
    const aplica = await comoPantalla(uAdmin, rutaLote, "POST", "/api/stock_locales/limites/lote", { cuerpo: { productos: [{ productoId: clasicas.baseId }], maximo: { bultos: 11 }, aplicar: true, esperado: previa.huella }, contexto });
    requerir("la ruta aplica", aplica.status === 200 && aplica.aplicado, json(aplica));
    const sinMcp = await c.auditoriaBitacora.findFirst({ where: { id: Number(aplica.operacion.split(":")[1]) } });
    igual("sin MCP la fila no dice MCP", sinMcp.origen, null);

    const d = await enDos("deshacer_limites_stock", uAdmin, { localId: dep.id, operacion: opNueveDeOro });
    requerir("previsualiza el deshacer", !d.vista.error && !!d.vista.datos?.confirmacionId, d.vista.texto);
    ok("dice que las Clásicas cambiaron después y no se tocan", d.vista.datos.noSeTocan.some((n) => n.productoLocalId === clasicas.pl), json(d.vista.datos));
    requerir("deshace", d.hecho && !d.hecho.error, d.hecho?.texto);
    igual("Agridulce vuelve a sin límites; Light no se toca porque cambió después; Clásicas queda con el cambio posterior", await Promise.all([agridulce, light, clasicas].map(limitesDe)), [[null, null], [0, 48], [60, 132]]);
    const b = await c.auditoriaBitacora.findFirst({ where: { id: Number(d.hecho.datos.operacion.split(":")[1]) } });
    igual("la Bitácora del deshacer", [b.accion, b.origen], [ACCION_BITACORA_DESHACER_LIMITES, "MCP"]);
    const otraVez = await herramienta("deshacer_limites_stock", uAdmin, { localId: dep.id, operacion: opNueveDeOro });
    ok("dos veces no: no hay nada que deshacer", otraVez.error && !otraVez.datos?.confirmacionId, otraVez.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("6 · permisos, otra ubicación y otra empresa");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const sinPermiso = await herramienta("configurar_limites_stock", uVer, { localId: dep.id, productos: [{ productoId: light.baseId }], minimo: { bultos: 1 } });
    ok("sin stock.editar no", sinPermiso.error && /stock\.editar/.test(sinPermiso.texto), sinPermiso.texto);
    const otraUbicacion = await herramienta("configurar_limites_stock", uLocal, { localId: dep.id, productos: [{ productoId: light.baseId }], minimo: { bultos: 1 } });
    ok("un encargado de un local no toca el depósito", otraUbicacion.error && !/no está en el stock/.test(otraUbicacion.texto), otraUbicacion.texto);
    const otraEmpresa = await herramienta("configurar_limites_stock", uOtro, { localId: dep.id, productos: [{ productoId: light.baseId }], minimo: { bultos: 1 } });
    ok("otra empresa no", otraEmpresa.error, otraEmpresa.texto);
    const productoAjeno = await herramienta("configurar_limites_stock", uAdmin, { localId: dep.id, productos: [{ productoId: ajeno.baseId }], minimo: { bultos: 1 } });
    ok("un producto de otra empresa no está en este stock", productoAjeno.error && /no está en el stock/.test(productoAjeno.texto), productoAjeno.texto);
    const propio = await enDos("configurar_limites_stock", uLocal, { localId: local.id, productos: [{ productoId: agua.baseId }], minimo: { cantidad: 2 } });
    ok("el encargado sí en su local", propio.hecho && !propio.hecho.error, propio.hecho?.texto ?? propio.vista.texto);
    igual("nada de lo rechazado escribió", await limitesDe(light), [0, 48]);
    const controlAjeno = await herramienta("consultar_control_stock", uOtro, { localId: dep.id });
    ok("el control de otra empresa no se lee", controlAjeno.error, controlAjeno.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("7 · contar con límites en cualquier combinación; una venta en el medio");
  // ═════════════════════════════════════════════════════════════════════════
  let controlId;
  {
    const rechazo = await herramienta("contar_stock", uAdmin, { localId: dep.id, renglones: [{ texto: light.nombre, bultos: 1, minimo: { bultos: 3 }, maximo: { bultos: 1 } }] });
    ok("un límite rechazado: no da confirmacionId", rechazo.error && !rechazo.datos?.confirmacionId, rechazo.texto);
    ok("y no abrió ningún control", (await c.controlStock.count({ where: { localId: dep.id } })) === 0);

    const soloLimite = await enDos("contar_stock", uAdmin, { localId: dep.id, renglones: [{ texto: yerba.nombre, maximo: { sueltas: 9 } }] });
    ok("solo límite: aplica", soloLimite.hecho && !soloLimite.hecho.error && !!soloLimite.hecho.datos.operacionLimites, soloLimite.hecho?.texto ?? soloLimite.vista.texto);
    igual("el máximo de la yerba, 9; el stock, el mismo", [await limitesDe(yerba), N((await fila(yerba)).cantidad)], [[3, 9], 7]);
    ok("y sin abrir control", (await c.controlStock.count({ where: { localId: dep.id } })) === 0);

    // Cantidad y límite juntos: abre el control.
    const juntos = await enDos("contar_stock", uAdmin, { localId: dep.id, renglones: [{ texto: light.nombre, bultos: 1, sueltas: 0, minimo: { bultos: 2 } }] });
    requerir("cantidad y límite juntos", juntos.hecho && !juntos.hecho.error, juntos.hecho?.texto ?? juntos.vista.texto);
    ok("la previsualización mostró los límites", juntos.vista.datos.limites?.productos?.[0]?.despues?.minimo?.unidades === 24, json(juntos.vista.datos.limites));
    igual("límite y conteo aplicados", [await limitesDe(light), N((await fila(light)).cantidad), juntos.hecho.datos.contados?.[0]?.aceptado], [[24, 48], 12, true]);
    controlId = juntos.hecho.datos.controlId;
    requerir("abrió el control", Number.isInteger(controlId), json(juntos.hecho.datos));

    // Una venta DESPUÉS de abrir y ANTES de contar: 30 → 28. Se cuentan 27.
    await vender(clasicas, 28);
    const soloCantidad = await enDos("contar_stock", uAdmin, { localId: dep.id, renglones: [{ texto: clasicas.nombre, bultos: 2, sueltas: 3 }] });
    requerir("solo cantidad", soloCantidad.hecho && !soloCantidad.hecho.error && !soloCantidad.hecho.datos.operacionLimites, soloCantidad.hecho?.texto ?? soloCantidad.vista.texto);
    igual("la diferencia es contra el stock al contar (28), no contra la apertura (30)", [soloCantidad.hecho.datos.contados[0].stockSistemaAntes, soloCantidad.hecho.datos.contados[0].diferencia], [28, -1]);

    // deshacer_conteo no toca los límites.
    const d = await enDos("deshacer_conteo", uAdmin, { localId: dep.id, productos: [{ texto: light.nombre }] });
    ok("deshacer el conteo de Light", d.hecho && !d.hecho.error, d.hecho?.texto ?? d.vista.texto);
    igual("los límites quedan", await limitesDe(light), [24, 48]);
    const otra = await enDos("contar_stock", uAdmin, { localId: dep.id, renglones: [{ texto: light.nombre, bultos: 1 }] });
    ok("se vuelve a contar Light", otra.hecho && !otra.hecho.error, otra.hecho?.texto ?? otra.vista.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("8 · consultar_control_stock: lo mismo que la pantalla");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const contexto = { localId: dep.id, esDeposito: true };
    const pantalla = await comoPantalla(uAdmin, rutaControl, "GET", "/api/stock_locales/control", { contexto });
    const res = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id });
    requerir("el resumen", !res.error, res.texto);
    igual("contados, pendientes y total, los de la pantalla", [res.datos.contados, res.datos.pendientes, res.datos.total, res.datos.control.id], [pantalla.control.contados, pantalla.control.sinContar, pantalla.control.total, pantalla.control.id]);
    igual("un faltante, ningún sobrante", [res.datos.sobrantes, res.datos.faltantes], [0, 1]);
    igual("el impacto al costo: una unidad de un pack de $1200 por 12 = −$100", res.datos.impacto, { sobrante: 0, faltante: 100, neto: -100, sinCosto: 0 });

    const listarTodo = async (chip) => {
      const items = [];
      for (let p = 1; ; p++) {
        const r = await comoPantalla(uAdmin, rutaListar, "GET", `/api/stock_locales/listar?control=${chip}&page=${p}`, { contexto });
        items.push(...r.items);
        if (p >= r.totalPages) break;
      }
      return items;
    };
    const contadosPantalla = await listarTodo(FILTRO_CONTROL.CONTADOS);
    const contados = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "contados" });
    igual("contados: los de la pantalla, en su orden", contados.datos.items.map((i) => i.productoId), contadosPantalla.map((i) => i.baseId));
    const cl = contados.datos.items.find((i) => i.productoId === clasicas.baseId);
    // Las unidades con su signo primero y el desglose sin signo (2026-12-10); las partes, en positivo.
    igual("en el depósito, en bultos y sueltas y en unidades", [cl.contado.bultos, cl.contado.sueltas, cl.contado.unidades, cl.sistemaAlContar.unidades, cl.diferencia.unidades, cl.diferencia.bultos, cl.diferencia.sueltas, cl.diferencia.texto, cl.importe], [2, 3, 27, 28, -1, 0, 1, "−1 un (1 suelta)", -100]);

    const pendientesPantalla = await listarTodo(FILTRO_CONTROL.SIN_CONTAR);
    const vistos = [];
    let total = null;
    for (let p = 1; p <= 20; p++) {
      const r = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "pendientes", pagina: p, tamanioPagina: 7 });
      requerir(`pendientes, página ${p}`, !r.error, r.texto);
      total = r.datos.total;
      vistos.push(...r.datos.items.map((i) => `${i.productoId}`));
      if (p >= r.datos.paginas) break;
    }
    igual("paginado de a 7: todos, sin repetir, en el orden de la pantalla", vistos, pendientesPantalla.map((i) => `${i.baseId}`));
    igual("y el total es el de la pantalla", total, pendientesPantalla.length);
    ok("sin repetidos", new Set(vistos).size === vistos.length);

    const dif = await comoPantalla(uAdmin, rutaDiferencias, "GET", "/api/stock_locales/control/diferencias", { contexto });
    const diferencias = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "diferencias" });
    igual("diferencias: las de la pantalla", diferencias.datos.items.map((i) => [i.nombre, i.diferencia.unidades, i.importe]), dif.filas.map((f) => [f.nombre, f.diferencia, f.importe]));
    const faltantes = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "contados", soloFaltantes: true });
    igual("solo faltantes", faltantes.datos.items.map((i) => i.productoId), [clasicas.baseId]);
    const sobrantes = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "contados", soloSobrantes: true });
    igual("solo sobrantes: ninguno", sobrantes.datos.total, 0);
    const porCategoria = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "pendientes", categoriaId: cat.id });
    igual("pendientes de una categoría", porCategoria.datos.items.map((i) => i.productoId), [agridulce.baseId]);
    const porTexto = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, vista: "contados", texto: "Clásicas" });
    igual("contados por texto", porTexto.datos.items.map((i) => i.productoId), [clasicas.baseId]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("9 · terminar con poner_en_cero, deshacer la puesta en cero, historial");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const v = await herramienta("finalizar_control_stock", uAdmin, { localId: dep.id, noContados: "poner_en_cero" });
    requerir("previsualiza", !v.error && !!v.datos?.confirmacionId, v.texto);
    // Treinta rellenos con 1 y la yerba con 7: los no contados con stock.
    igual("lista los no contados con stock, con su costo (un faltante: negativo)", [v.datos.aCero.length, v.datos.impacto.importe], [31, -(30 * 100 + 7 * 500)]);
    ok("la previsualización no terminó nada", (await c.controlStock.findUnique({ where: { id: controlId } })).estado === "ABIERTO");
    const h = await herramienta("finalizar_control_stock", uAdmin, { localId: dep.id, noContados: "poner_en_cero", confirmacionId: v.datos.confirmacionId });
    requerir("termina", !h.error && h.datos?.aplicado, h.texto);
    igual("los no contados en cero", [N((await fila(rellenos[0])).cantidad), N((await fila(yerba)).cantidad)], [0, 0]);
    const b = await c.auditoriaBitacora.findFirst({ where: { id: Number(h.datos.operacion.split(":")[1]) } });
    igual("la Bitácora de terminar: acción, origen y los 31 en cero", [b.accion, b.origen, b.cambios.filter((x) => x.entidad === "StockLocal").length], [ACCION_BITACORA_TERMINAR_CONTROL, "MCP", 31]);

    const hist = await herramienta("consultar_historial_controles", uAdmin, { localId: dep.id, desde: alArrancar, hasta: diaArgentino() });
    requerir("el historial", !hist.error, hist.texto);
    const fila0 = hist.datos.controles.find((x) => x.controlId === controlId);
    igual("contados, puestos en cero, faltantes y sobrantes", [fila0?.contados, fila0?.puestosEnCero, fila0?.faltantes, fila0?.sobrantes, fila0?.noContados], [2, 31, 32, 0, "EN_CERO"]);
    const resCerrado = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, controlId });
    igual("el resumen de un control terminado", [resCerrado.datos?.control?.estado, resCerrado.datos?.puestosEnCero, resCerrado.datos?.contados], ["TERMINADO", 31, 2]);
    const contadosCerrado = await herramienta("consultar_control_stock", uAdmin, { localId: dep.id, controlId, vista: "contados" });
    ok("contados de un terminado: lo dice, como la pantalla", contadosCerrado.error, contadosCerrado.texto);

    // Deshacer la puesta en cero: uno, después todos, y dos veces no.
    await vender(rellenos[1], -1);
    const uno = await enDos("deshacer_conteo", uAdmin, { localId: dep.id, controlId, productos: [{ texto: yerba.nombre }] });
    requerir("deshace la puesta en cero de la yerba", uno.hecho && !uno.hecho.error, uno.hecho?.texto ?? uno.vista.texto);
    igual("vuelve a 7", N((await fila(yerba)).cantidad), 7);
    const todos = await enDos("deshacer_conteo", uAdmin, { localId: dep.id, controlId, todosLosPuestosEnCero: true });
    requerir("deshace el resto", todos.hecho && !todos.hecho.error, todos.hecho?.texto ?? todos.vista.texto);
    igual("los rellenos vuelven a 1; el que se vendió después queda en 0 (−1 + 1)", [N((await fila(rellenos[0])).cantidad), N((await fila(rellenos[1])).cantidad), N((await fila(yerba)).cantidad)], [1, 0, 7]);
    igual("cada uno con su auditoría", await c.auditoriaStock.count({ where: { controlStockId: controlId, accion: ACCION_AUDITORIA_CONTROL.PUESTO_EN_CERO_DESHECHO } }), 31);
    const dosVeces = await herramienta("deshacer_conteo", uAdmin, { localId: dep.id, controlId, todosLosPuestosEnCero: true });
    ok("dos veces no", dosVeces.error && !dosVeces.datos?.confirmacionId, dosVeces.texto);
    // La ruta, sin el filtro del MCP y con una huella fresca: la defensa tiene
    // que estar del lado del servidor, que es el que escribe.
    const ctxDep = { contexto: { localId: dep.id, esDeposito: true } };
    const otraPrevia = await comoPantalla(uAdmin, rutaPuestosEnCero, "GET", `/api/stock_locales/control/puestos-en-cero?controlId=${controlId}`, ctxDep);
    const otraVez = await comoPantalla(uAdmin, rutaPuestosEnCero, "POST", "/api/stock_locales/control/puestos-en-cero", { ...ctxDep, cuerpo: { controlId, esperado: otraPrevia.huella } });
    ok("la ruta tampoco deshace dos veces: el stock no vuelve a sumar", otraVez.status === 409 && N((await fila(yerba)).cantidad) === 7 && N((await fila(rellenos[0])).cantidad) === 1, json({ status: otraVez.status, error: otraVez.error }));
    igual("el control sigue terminado", (await c.controlStock.findUnique({ where: { id: controlId } })).estado, "TERMINADO");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("10 · terminar con dejar_como_estan, en un local");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const conteo = await enDos("contar_stock", uAdminLocal, { localId: local.id, renglones: [{ texto: gaseosa.nombre, cantidad: 9 }] });
    requerir("cuenta en el local", conteo.hecho && !conteo.hecho.error, conteo.hecho?.texto ?? conteo.vista.texto);
    const r = await enDos("finalizar_control_stock", uAdminLocal, { localId: local.id, noContados: "dejar_como_estan" });
    requerir("termina dejando como están", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    igual("el agua sigue en 4 y nada se puso en cero", [N((await fila(agua)).cantidad), r.hecho.datos.puestosEnCero], [4, 0]);
    const sinNada = await herramienta("deshacer_conteo", uAdminLocal, { localId: local.id, controlId: r.hecho.datos.controlId, todosLosPuestosEnCero: true });
    ok("no hay puesta en cero que deshacer", sinNada.error && !sinNada.datos?.confirmacionId, sinNada.texto);
    const sinOpcion = await herramienta("finalizar_control_stock", uAdminLocal, { localId: local.id });
    ok("noContados es obligatorio", sinOpcion.error, sinOpcion.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("11 · revertir_prueba_erp deshace los límites de una prueba");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const antes = await limitesDe(clasicas);
    const ini = await herramienta("iniciar_prueba_erp", uAdmin, { motivo: "Prueba de límites", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const prueba = ini.datos.prueba;
    const r = await enDos("configurar_limites_stock", uAdmin, { localId: dep.id, sesionPrueba: prueba.id, productos: [{ productoId: clasicas.baseId }], minimo: { bultos: 1 } });
    requerir("cambia en la prueba", r.hecho && !r.hecho.error, r.hecho?.texto ?? r.vista.texto);
    const vista = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
    requerir("previsualiza la reversión", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    const item = vista.datos.items.find((i) => i.herramienta === "configurar_limites_stock");
    igual("se revierte con deshacer_limites_stock", [item?.decision, item?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["deshacer_limites_stock"]]);
    const hecho = await herramienta("revertir_prueba_erp", uAdmin, { sesionPrueba: prueba.id, confirmacionId: vista.datos.confirmacionId });
    requerir("revierte", !hecho.error && hecho.datos?.ok === true, hecho.texto);
    igual("los límites como antes de la prueba", await limitesDe(clasicas), antes);
    await herramienta("cerrar_prueba_erp", uAdmin, { sesionPrueba: prueba.id });
  }
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-limctl-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
