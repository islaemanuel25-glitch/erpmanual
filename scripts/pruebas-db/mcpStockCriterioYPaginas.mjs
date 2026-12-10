// UN SOLO CRITERIO DE SOBRANTES Y FALTANTES, DESHACER MASIVO SIN RECORTE Y
// NEGATIVOS SIN AMBIGÜEDAD, POR LA RUTA DEL MCP, CONTRA POSTGRES (2026-12-10).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpStockCriterioYPaginas.mjs
//
// Sale de las pruebas en el ERP de pruebas (controles #6, #7 y #8): en el
// control #6 consultar_control_stock decía 0 sobrantes y 0 faltantes y
// consultar_historial_controles 1265 y 389. Cubre:
//
//   1. un control con contados a mano (sobrante y faltante), puestos en cero
//      con stock positivo y negativo, y una parte revertida: el resumen de
//      consultar_control_stock, consultar_historial_controles y el informe de
//      la pantalla dan los mismos números y el mismo impacto, con el desglose
//      (contados a mano, puestos en cero, revertidos y total);
//   2. deshacer_conteo masivo con 1.700 puestos en cero: el resumen completo,
//      todas las páginas sin repetir ni faltar, la confirmación aplica a los
//      1.700 y un cambio en un producto de la última página la invalida;
//   3. el formato único: −27, 30, −24 (múltiplo exacto), sin pack y cero.
//      El −4 de un local está en mcpStockReversionYErrores.mjs.
//
// Va por `/api/mcp` con `tools/call` y la validación del cliente contra el
// esquema publicado (lib/porLaRutaDelMcp.mjs). La siembra va directo, como en
// las demás pruebas del MCP; los 1.700 con `createManyAndReturn`. NO se corre
// contra producción: `clientePrisma.mjs` en ESCRITURA exige host local y
// NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-criterio-paginas-0123456789abcdef";
process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";
const { NextRequest } = await import("next/server");
const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const rutaDiferencias = await import("../../app/api/stock_locales/control/diferencias/route.js");
const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");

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
const N = (v) => (v == null ? null : Number(v));

const { tokenDe, herramienta, enDos } = clienteDelMcp(c, { prefijo: "ci-criterio" });
const aplicado = (r) => !!r.hecho && !r.hecho.error;
const textoDe = (r) => r.hecho?.texto ?? r.vista?.texto;

/** La ruta como la llama la pantalla, con la Bitácora volcada a mano. */
async function comoPantalla(usuario, handler, ruta, contexto) {
  const u = await leerUsuario(c, usuario.id);
  const req = new NextRequest(new URL(ruta, "http://ci"), { method: "GET", headers: { cookie: cookiesDelUsuario(u, contexto) } });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler.GET(req);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-criterio-${Date.now()}`;
const MASIVOS = 1700;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const masivo = await c.local.create({ data: { nombre: `${marca}-masivo` } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: masivo.id } });
  for (const l of [dep, masivo]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false, allowNegativeStock: true } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (n, localId) => c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId: rolAdmin.id, localId, activo: true } });
  const uDep = await usuario("admin-dep", dep.id);
  const uMasivo = await usuario("admin-masivo", masivo.id);

  const cat = await c.categoria.create({ data: { nombre: `${marca} Varios` } });
  let nBarra = 0;
  const barra = () => `77${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(4, "0")}`;
  async function producto(l, nombre, { stock = 0, factor = 12, unidad = "pack", costo = 1200 } = {}) {
    const b = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: l.id, nombre: `${marca} ${nombre}`, codigo_barra: barra(), categoria_id: cat.id,
        unidad_medida: unidad, factor_pack: factor, precio_costo: costo, precio_venta: costo * 1.5, margen: 50, redondeo_100: false, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: l.id, baseId: b.id, activo: true, precio_costo: costo, precio_venta: costo * 1.5 } });
    const sl = await c.stockLocal.create({ data: { localId: l.id, productoId: pl.id, cantidad: stock } });
    return { baseId: b.id, pl: pl.id, sl: sl.id, nombre: b.nombre, localId: l.id };
  }
  // Depósito. Contados a mano: uno sobra (+2), otro falta (−3) y uno en cero que da cero.
  const sobra = await producto(dep, "Arroz Sobra", { stock: 10, factor: 1, unidad: "unidad", costo: 100 });
  const falta = await producto(dep, "Azucar Falta", { stock: 10, factor: 1, unidad: "unidad", costo: 200 });
  const cero = await producto(dep, "Cafe Cero", { stock: 0, factor: 1, unidad: "unidad", costo: 300 });
  // No contados que se ponen en cero: positivo (30), negativo (−27), múltiplo exacto
  // negativo (−24), sin pack (7), y uno (5) que después se revierte.
  const positivo = await producto(dep, "Galleta Positiva", { stock: 30 });
  const negativo = await producto(dep, "Galleta Negativa", { stock: -27 });
  const exacto = await producto(dep, "Galleta Exacta", { stock: -24 });
  const sinPack = await producto(dep, "Yerba Suelta", { stock: 7, factor: 1, unidad: "unidad", costo: 500 });
  const revertido = await producto(dep, "Harina Revertida", { stock: 5, factor: 1, unidad: "unidad", costo: 400 });
  for (const u of [uDep, uMasivo]) await tokenDe(u);
  const stock = async (p) => N((await c.stockLocal.findFirst({ where: { localId: p.localId, productoId: p.pl } })).cantidad);
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · el formato único, en lo que contesta el chat");
  // ═════════════════════════════════════════════════════════════════════════
  let controlId;
  {
    const r = await enDos("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: sobra.nombre, cantidad: 12 }, { texto: falta.nombre, cantidad: 7 }, { texto: cero.nombre, cantidad: 0 }] });
    requerir("cuenta los tres", aplicado(r), textoDe(r));
    const delCero = r.vista.datos.renglones.find((x) => x.producto?.productoId === cero.baseId);
    igual("cero: \"0 un\", sin desglose", [delCero.stockSistemaAhora, delCero.stockSistemaAhoraTexto, delCero.stockSistemaAhoraPartes], [0, "0 un", undefined]);

    const fin = await herramienta("finalizar_control_stock", uDep, { localId: dep.id, noContados: "poner_en_cero" });
    requerir("previsualiza terminar", !fin.error && !!fin.datos?.confirmacionId, fin.texto);
    controlId = fin.datos.controlId;
    const de = (p) => fin.datos.aCero.find((i) => i.productoLocalId === p.pl);
    igual("−27: las unidades con su signo primero y el desglose sin signo", [de(negativo).stock, de(negativo).stockTexto, de(negativo).stockPartes], [-27, "−27 un (2 bultos y 3 sueltas)", { bultos: 2, sueltas: 3 }]);
    igual("30", [de(positivo).stockTexto, de(positivo).stockPartes], ["30 un (2 bultos y 6 sueltas)", { bultos: 2, sueltas: 6 }]);
    igual("−24, múltiplo exacto: solo los bultos", [de(exacto).stockTexto, de(exacto).stockPartes], ["−24 un (2 bultos)", { bultos: 2, sueltas: 0 }]);
    igual("sin pack: solo las unidades, sin partes", [de(sinPack).stockTexto, de(sinPack).stockPartes], ["7 un", undefined]);
    ok("ningún texto deja un signo pegado al desglose", fin.datos.aCero.every((i) => !/\(−/.test(i.stockTexto ?? "")), json(fin.datos.aCero.map((i) => i.stockTexto)));

    const h = await herramienta("finalizar_control_stock", uDep, { localId: dep.id, noContados: "poner_en_cero", confirmacionId: fin.datos.confirmacionId });
    requerir("termina el control", !h.error && h.datos?.aplicado, h.texto);
    igual("los cinco no contados en cero", await Promise.all([positivo, negativo, exacto, sinPack, revertido].map(stock)), [0, 0, 0, 0, 0]);
    const d = await enDos("deshacer_conteo", uDep, { localId: dep.id, controlId, productos: [{ texto: revertido.nombre }] });
    requerir("revierte la harina", aplicado(d), textoDe(d));
    igual("la harina vuelve a 5", await stock(revertido), 5);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · las dos herramientas y la pantalla dan lo mismo");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const res = await herramienta("consultar_control_stock", uDep, { localId: dep.id, controlId, vista: "resumen" });
    requerir("consultar_control_stock", !res.error, res.texto);
    const hist = await herramienta("consultar_historial_controles", uDep, { localId: dep.id });
    requerir("consultar_historial_controles", !hist.error, hist.texto);
    const h = hist.datos.controles.find((x) => x.controlId === controlId);
    requerir("el control está en el historial", !!h, json(hist.datos.controles?.map((x) => x.controlId)));
    const pantalla = await comoPantalla(uDep, rutaDiferencias, `/api/stock_locales/control/diferencias?controlId=${controlId}`, { localId: dep.id, esDeposito: true });
    requerir("el informe de la pantalla", pantalla.status === 200 && pantalla.ok, json(pantalla));

    // Lo que tiene que dar, contado a mano: sobran el arroz (+2), la galleta
    // negativa (−27 → 0) y la exacta (−24 → 0); faltan el azúcar (−3), la
    // positiva (30 → 0) y la yerba (7 → 0). La harina se revirtió: no suma.
    igual("consultar_control_stock: 3 sobrantes y 3 faltantes", [res.datos.sobrantes, res.datos.faltantes], [3, 3]);
    igual("consultar_historial_controles: los mismos", [h.sobrantes, h.faltantes], [3, 3]);
    const t = pantalla.desglose?.total ?? {};
    igual("la pantalla: los mismos", [t.sobrantes, t.faltantes], [3, 3]);

    // Los signos: un puesto en cero con stock positivo es faltante y con negativo sobrante.
    const pec = res.datos.desglose.puestosEnCero;
    igual("puestos en cero: 2 sobrantes (los negativos) y 3 faltantes (positiva, yerba y harina)", [pec.productos, pec.sobrantes, pec.faltantes], [5, 2, 3]);
    igual("contados a mano: 1 sobrante y 1 faltante (el de cero no es diferencia)", [res.datos.desglose.contadosAMano.sobrantes, res.datos.desglose.contadosAMano.faltantes], [1, 1]);
    igual("revertidos: la harina, un faltante", [res.datos.desglose.revertidos.productos, res.datos.desglose.revertidos.faltantes], [1, 1]);
    igual("el desglose es el mismo en las tres", [json(res.datos.desglose), json(h.desglose)], [json(pantalla.desglose), json(pantalla.desglose)]);

    // El impacto: la misma cuenta. Al costo por unidad: sobra 2×100 + 27×100 + 24×100
    // = 5300; falta 3×200 + 30×100 + 7×500 = 7100; neto −1800. La harina (5×400) no.
    igual("impacto de consultar_control_stock", [res.datos.impacto.sobrante, res.datos.impacto.faltante, res.datos.impacto.neto], [5300, 7100, -1800]);
    igual("impacto del historial", [h.importeSobrante, h.importeFaltante, h.impactoNeto], [5300, 7100, -1800]);
    igual("impacto de la pantalla", [pantalla.totales.sobrante, pantalla.totales.faltante], [5300, 7100]);
    const fila = pantalla.filas.find((f) => f.productoLocalId === revertido.pl);
    ok("la pantalla sigue listando la harina, marcada revertida", fila?.revertido === true && fila?.puestoEnCero === true, json(fila));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion(`2 · deshacer_conteo masivo con ${MASIVOS} puestos en cero`);
  // ═════════════════════════════════════════════════════════════════════════
  {
    const nombres = Array.from({ length: MASIVOS }, (_, i) => `${marca} Masivo ${String(i).padStart(4, "0")}`);
    const bases = await c.productoBase.createManyAndReturn({
      data: nombres.map((nombre) => ({
        grupoId: grupo.id, creadoEnLocalId: masivo.id, nombre, codigo_barra: barra(), categoria_id: cat.id,
        unidad_medida: "unidad", factor_pack: 1, precio_costo: 10, precio_venta: 15, margen: 50, redondeo_100: false, activo: true,
      })),
      select: { id: true },
    });
    const pls = await c.productoLocal.createManyAndReturn({ data: bases.map((b) => ({ localId: masivo.id, baseId: b.id, activo: true, precio_costo: 10, precio_venta: 15 })), select: { id: true, baseId: true } });
    await c.stockLocal.createMany({ data: pls.map((p) => ({ localId: masivo.id, productoId: p.id, cantidad: 1 })) });
    const abrir = await producto(masivo, "Abre El Control", { stock: 3, factor: 1, unidad: "unidad", costo: 10 });
    const r = await enDos("contar_stock", uMasivo, { localId: masivo.id, renglones: [{ texto: abrir.nombre, cantidad: 3 }] });
    requerir("abre el control", aplicado(r), textoDe(r));
    const fin = await enDos("finalizar_control_stock", uMasivo, { localId: masivo.id, noContados: "poner_en_cero" });
    requerir(`termina poniendo en cero los ${MASIVOS}`, aplicado(fin) && fin.hecho.datos.puestosEnCero === MASIVOS, textoDe(fin));
    const ctrl = fin.hecho.datos.controlId;
    const args = { localId: masivo.id, controlId: ctrl, todosLosPuestosEnCero: true };

    // El buscador del Control pagina de a 25: un productoId de una búsqueda con
    // 1.000 resultados se encuentra en la página que esté, no solo en la primera.
    const buscado = bases[999].id;
    const uno = await herramienta("deshacer_conteo", uMasivo, { localId: masivo.id, controlId: ctrl, productos: [{ texto: `${marca} Masivo 0`, productoId: buscado }] });
    requerir("previsualiza uno por productoId", !uno.error, uno.texto);
    igual("lo encuentra entre 1.000 resultados: listo, y es ése", [uno.datos.pedidos?.[0]?.estado, uno.datos.pedidos?.[0]?.producto?.id, uno.datos.total], ["listo", buscado, 1]);
    const ambiguo = await herramienta("deshacer_conteo", uMasivo, { localId: masivo.id, controlId: ctrl, productos: [{ texto: `${marca} Masivo 0` }] });
    const motivo = ambiguo.datos?.pedidos?.[0]?.motivo ?? ambiguo.texto;
    ok("ambiguo: dice cuántos coinciden y cuántos quedaron afuera de los candidatos", /coincide con 1000 productos/.test(motivo) && /quedaron afuera 990/.test(motivo), motivo);

    const vista = await herramienta("deshacer_conteo", uMasivo, args);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto);
    igual("el resumen completo arriba: productos, unidades y costo", [vista.datos.resumen.productos, vista.datos.resumen.unidades, vista.datos.resumen.costo], [MASIVOS, MASIVOS, MASIVOS * 10]);
    igual("por defecto 50 por página, con el total y las páginas", [vista.datos.productos.length, vista.datos.tamanioPagina, vista.datos.total, vista.datos.paginas], [50, 50, MASIVOS, Math.ceil(MASIVOS / 50)]);
    ok("sin el aviso de recorte de la respuesta", !(vista.avisos ?? []).some((x) => /recort/.test(x)), json(vista.avisos));
    const grande = await herramienta("deshacer_conteo", uMasivo, { ...args, tamanioPagina: 201 });
    ok("tamanioPagina hasta 200: lo rechaza el esquema", grande.error && /<=200 at tamanioPagina/.test(grande.texto), grande.texto);

    const vistos = [];
    let paginas = 0;
    for (let p = 1; p <= 20; p++) {
      const pag = await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: p, tamanioPagina: 200 });
      requerir(`página ${p}`, !pag.error, pag.texto);
      vistos.push(...pag.datos.productos.map((i) => i.producto.id));
      paginas = pag.datos.paginas;
      if (p === 1) igual("página 1: el mismo resumen completo", pag.datos.resumen.productos, MASIVOS);
      if (p >= pag.datos.paginas) break;
    }
    igual(`de a 200: 9 páginas, los ${MASIVOS} sin repetir ni faltar`, [paginas, vistos.length, new Set(vistos).size], [9, MASIVOS, MASIVOS]);
    igual("son exactamente los sembrados", [...vistos].sort((x, y) => x - y), bases.map((b) => b.id).sort((x, y) => x - y));
    const otraVuelta = [];
    for (let p = 1; p <= 9; p++) otraVuelta.push(...(await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: p, tamanioPagina: 200 })).datos.productos.map((i) => i.producto.id));
    igual("orden estable entre dos recorridas", otraVuelta, vistos);

    // Un cambio en un producto de la ÚLTIMA página invalida la confirmación de la primera.
    const ultimo = pls.find((p) => p.baseId === vistos.at(-1));
    const p1 = await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: 1, tamanioPagina: 200 });
    await c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.COMPRA_PROVEEDOR, referencia: "ci-criterio-ultima" });
      await tx.stockLocal.updateMany({ where: { localId: masivo.id, productoId: ultimo.id }, data: { cantidad: { increment: 1 } } });
    });
    const tarde = await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: 1, tamanioPagina: 200, confirmacionId: p1.datos.confirmacionId });
    ok("cambió un producto de la última página: no aplica", tarde.error && /cambi/.test(tarde.texto), tarde.texto);
    igual("nada se revirtió", await c.stockLocal.count({ where: { localId: masivo.id, productoId: { in: pls.map((p) => p.id) }, cantidad: 0 } }), MASIVOS - 1);

    // Viendo solo la página 1, la confirmación revierte los 1.700.
    const v = await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: 1, tamanioPagina: 200 });
    const hecho = await herramienta("deshacer_conteo", uMasivo, { ...args, pagina: 1, tamanioPagina: 200, confirmacionId: v.datos.confirmacionId });
    requerir("aplica", !hecho.error && hecho.datos?.aplicado, hecho.texto);
    igual("la respuesta: el resumen de los 1.700 y la página pedida", [hecho.datos.resumen.productos, hecho.datos.total, hecho.datos.deshechos.length, hecho.datos.paginas], [MASIVOS, MASIVOS, 200, 9]);
    const filas = await c.stockLocal.findMany({ where: { localId: masivo.id, productoId: { in: pls.map((p) => p.id) } }, select: { productoId: true, cantidad: true } });
    igual("cada uno volvió a 1, y el que entró uno más quedó en 2", [filas.filter((f) => N(f.cantidad) === 1).length, N(filas.find((f) => f.productoId === ultimo.id).cantidad)], [MASIVOS - 1, 2]);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] la prueba se cortó — ${e.message}`);
  console.log(`  ✗ la prueba se cortó — ${e.stack}`);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-criterio-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
