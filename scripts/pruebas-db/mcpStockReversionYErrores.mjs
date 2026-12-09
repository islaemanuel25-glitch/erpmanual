// REVERSIÓN DE LA PUESTA EN CERO Y LOS CINCO ERRORES DE LAS PRUEBAS REALES,
// POR LA RUTA DEL MCP, CONTRA POSTGRES (2026-12-09).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpStockReversionYErrores.mjs
//
// Todo va por `/api/mcp` con `tools/call` y un token de escritura del OAuth del
// ERP, después de la validación del cliente contra el esquema PUBLICADO
// (`additionalProperties` incluido), como en 9bf23eca: es el camino que usa el
// chat en producción. Cubre:
//
//   a. terminar con poner_en_cero, con no contados en positivo y en negativo,
//      en el depósito y en un local;
//   b. revertir la puesta en cero de un producto, y de todo el control;
//   c. movimientos después del cierre —una venta REAL por la caja del local; la
//      transferencia y la recepción, simuladas con su origen declarado en el
//      libro, porque armar una transferencia o una recepción real no cambia lo
//      que se prueba (el deshacer suma sobre el stock de hoy)— y recién ahí se
//      revierte: vuelve exactamente lo que se puso en cero y el libro cierra;
//   d. una segunda reversión no suma nada y lo dice; uno y después todos no
//      duplica el primero;
//   e. los cinco errores: limitesConfigurados al deshacer, el producto en
//      deshacer_conteo, el formato de los negativos, cajas sin pack, y la lista
//      paginada de terminar con el confirmacionId atado a TODOS.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-reversion-errores-0123456789abcdef";
process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";
const jwt = (await import("jsonwebtoken")).default;
const { randomUUID } = await import("node:crypto");
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const rutaMcp = await import("../../app/api/mcp/route.js");
const { registrarCliente, emitirTokens } = await import("../../lib/mcp/oauthServidor.js");
const { recursoMcp, ALCANCE_LECTURA, ALCANCE_ESCRITURA } = await import("../../lib/mcp/config.js");
const { declararOrigenDeStock, ORIGEN_STOCK } = await import("../../lib/stock/libro/libroStock.js");
const { ACCION_AUDITORIA_CONTROL } = await import("../../lib/stock/control/controlStock.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { itemCrearPayload } = await import("../../lib/pos-ventas/payloadVenta.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja } = await import("./fixturePos.mjs");
const rutaVender = await import("../../app/api/pos-ventas/crear/route.js");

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

// ── POR LA RUTA DEL MCP ────────────────────────────────────────────────────
let clienteOauth = null;
const tokens = new Map();
async function tokenDe(usuario) {
  if (!clienteOauth) clienteOauth = (await registrarCliente(c, { nombre: `ci-reversion-${Date.now()}`, redirectUris: ["https://ci.invalid/cb"], metodoAutenticacion: "none" })).cliente;
  if (!tokens.has(usuario.id)) {
    const t = await emitirTokens(c, { clienteId: clienteOauth.id, usuarioId: usuario.id, recurso: recursoMcp(), alcance: `${ALCANCE_LECTURA} ${ALCANCE_ESCRITURA}` });
    tokens.set(usuario.id, t.access_token);
  }
  return tokens.get(usuario.id);
}
async function alMcp(usuario, method, params = {}) {
  const res = await rutaMcp.POST(
    new NextRequest(recursoMcp(), {
      method: "POST",
      headers: { authorization: `Bearer ${await tokenDe(usuario)}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    })
  );
  return { status: res.status, cuerpo: await res.json().catch(() => null) };
}
/** La validación del cliente del chat contra el `inputSchema` publicado (ver diagnosticoDelSistema.mjs). */
function rechazoDelCliente(esquema, valor, donde = "arguments") {
  if (!esquema || valor === null || typeof valor !== "object") return null;
  if (Array.isArray(valor)) {
    for (const [i, v] of valor.entries()) {
      const r = rechazoDelCliente(esquema.items, v, `${donde}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (esquema.type === "object" || esquema.properties) {
    for (const [k, v] of Object.entries(valor)) {
      if (!esquema.properties || !(k in esquema.properties)) return `${donde}: additionalProperties — "${k}" no está en el esquema`;
      const r = rechazoDelCliente(esquema.properties[k], v, `${donde}.${k}`);
      if (r) return r;
    }
  }
  return null;
}
const esquemas = new Map();
async function porElMcp(nombre, usuario, args) {
  if (!esquemas.has(nombre)) {
    const lista = await alMcp(usuario, "tools/list");
    for (const t of lista.cuerpo?.result?.tools ?? []) esquemas.set(t.name, t.inputSchema);
  }
  const publicado = esquemas.get(nombre);
  if (!publicado) return { error: true, esquema: true, texto: `${nombre} no está en tools/list`, datos: null };
  const delCliente = rechazoDelCliente(publicado, args ?? {});
  if (delCliente) return { error: true, esquema: true, texto: delCliente, datos: null };
  const { status, cuerpo } = await alMcp(usuario, "tools/call", { name: nombre, arguments: args ?? {} });
  if (status !== 200 || cuerpo?.error) return { error: true, esquema: true, texto: cuerpo?.error?.message ?? `HTTP ${status}`, datos: null };
  const texto = cuerpo.result?.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: cuerpo.result?.isError === true, esquema: false, texto, datos };
}
const DOS_PASOS = new Set(["configurar_limites_stock", "deshacer_limites_stock", "contar_stock", "deshacer_conteo", "finalizar_control_stock"]);
/** Una de dos pasos sin confirmacionId va por su previsualizar_, como la llama el chat. */
const herramienta = (nombre, usuario, args) =>
  porElMcp(DOS_PASOS.has(nombre) && !args?.confirmacionId ? `previsualizar_${nombre}` : nombre, usuario, args);
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}
const aplicado = (r) => !!r.hecho && !r.hecho.error;
const textoDe = (r) => r.hecho?.texto ?? r.vista?.texto;

const marca = `ci-revers-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  // Vender sin stock: con él, deshacer una puesta en cero de un negativo vuelve exacto.
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  const local = await c.local.create({ data: { nombre: `${marca}-local` } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false, allowNegativeStock: true } });

  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (n, localId) => c.usuario.create({ data: { nombre: `${marca}-${n}`, email: `${marca}-${n}@ci.local`, passwordHash: "x", rolId: rolAdmin.id, localId, activo: true } });
  const uDep = await usuario("admin-dep", dep.id);
  const uLocal = await usuario("admin-local", local.id);

  const cat = await c.categoria.create({ data: { nombre: `${marca} Alfajores` } });
  let nBarra = 0;
  const barra = () => `78${String(Date.now()).slice(-8)}${String((nBarra += 1)).padStart(3, "0")}`;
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
  // Depósito: positivos, un negativo, uno sin pack, uno que se cuenta y 55 iguales para paginar.
  const positivo = await producto(dep, "Alfajor Positivo", { stock: 30 });
  const recibido = await producto(dep, "Alfajor Recibido", { stock: 12 });
  const negativo = await producto(dep, "Alfajor Negativo", { stock: -27 });
  const contado = await producto(dep, "Alfajor Contado", { stock: 5 });
  const configurado = await producto(dep, "Alfajor Configurado", { stock: 0 });
  const yerba = await producto(dep, "Yerba Suelta", { stock: 7, factor: 1, unidad: "unidad", costo: 500 });
  const rellenos = [];
  for (let i = 0; i < 55; i++) rellenos.push(await producto(dep, "Relleno Paginado", { stock: 1, factor: 1, unidad: "unidad", costo: 100 }));
  // Local: un positivo que después se vende por la caja, un negativo y uno que se cuenta.
  const gaseosa = await producto(local, "Gaseosa", { stock: 9, factor: 6, costo: 600 });
  const agua = await producto(local, "Agua", { stock: -4, factor: 6, costo: 300 });
  const jugo = await producto(local, "Jugo", { stock: 3, factor: 6, costo: 400 });
  for (const u of [uDep, uLocal]) await tokenDe(u);

  const fila = (p) => c.stockLocal.findFirst({ where: { localId: p.localId, productoId: p.pl } });
  const stock = async (p) => N((await fila(p)).cantidad);
  /** El libro de un producto: cada movimiento parte de donde quedó el anterior y el último es el stock de hoy. */
  async function libroCierra(p) {
    const movs = await c.movimientoStock.findMany({ where: { localId: p.localId, productoLocalId: p.pl }, orderBy: { id: "asc" } });
    for (let i = 1; i < movs.length; i++) if (N(movs[i].cantidadAnterior) !== N(movs[i - 1].cantidadPosterior)) return false;
    return movs.length > 0 && N(movs.at(-1).cantidadPosterior) === (await stock(p));
  }
  /** Un movimiento que no es del control, con su origen declarado en el libro. */
  const mover = (p, delta, origen, referencia) =>
    c.$transaction(async (tx) => {
      await declararOrigenDeStock(tx, { origen, referencia });
      await tx.stockLocal.update({ where: { id: p.sl }, data: { cantidad: { increment: delta } } });
    });
  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("e4 · cajas o bultos para un producto sin pack: no se asume nada");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const lote = await herramienta("configurar_limites_stock", uDep, { localId: dep.id, productos: [{ productoId: positivo.baseId, minimo: { bultos: 1 } }, { productoId: yerba.baseId, minimo: { sueltas: 2 }, maximo: { bultos: 5 } }] });
    ok("configurar: el lote se rechaza entero, sin confirmacionId", lote.error && !lote.datos?.confirmacionId, lote.texto);
    ok("con el motivo nombrando al producto", lote.texto.includes(`«${yerba.nombre}» no tiene pack: mandalo en sueltas.`), lote.texto);
    // Un error del MCP viaja como texto: el motivo de cada rechazado va en él.
    ok("marca solo a la yerba: un rechazado", /No se puede aplicar: 1 producto\(s\) rechazado\(s\)/.test(lote.texto) && !lote.texto.includes(`«${positivo.nombre}»`), lote.texto);
    igual("nada escrito", [N((await fila(positivo)).stockMin), N((await fila(yerba)).stockMax)], [null, null]);

    const conteo = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: contado.nombre, bultos: 0, sueltas: 5 }, { texto: yerba.nombre, bultos: 2 }] });
    ok("contar_stock: rechazado, sin confirmacionId", conteo.error && !conteo.datos?.confirmacionId, conteo.texto);
    ok("el renglón de la yerba, con su motivo", /1 renglón\(es\) rechazado/.test(conteo.texto) && conteo.texto.includes(`«${yerba.nombre}» no tiene pack`), conteo.texto);
    igual("ni abrió el control ni contó el otro renglón", await c.controlStock.count({ where: { localId: dep.id } }), 0);
    const corregido = await herramienta("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: yerba.nombre, cantidad: 7 }] });
    ok("corregido en sueltas, sí previsualiza", !corregido.error && !!corregido.datos?.confirmacionId, corregido.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("e1 · deshacer_limites_stock devuelve limitesConfigurados exacto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Uno ya configurado de antes (con su marca) y uno que nunca lo estuvo.
    const previa = await enDos("configurar_limites_stock", uDep, { localId: dep.id, productos: [{ productoId: configurado.baseId }], minimo: { bultos: 1 } });
    requerir("configura el primero", aplicado(previa), textoDe(previa));
    const marcaPrevia = (await fila(configurado)).limitesConfiguradosAt;
    requerir("con su marca", marcaPrevia != null);
    igual("el otro nunca se configuró", (await fila(recibido)).limitesConfiguradosAt, null);
    await new Promise((r) => setTimeout(r, 20));

    const lote = await enDos("configurar_limites_stock", uDep, { localId: dep.id, productos: [{ productoId: configurado.baseId }, { productoId: recibido.baseId }], minimo: { bultos: 2 }, maximo: { bultos: 4 } });
    requerir("el lote", aplicado(lote), textoDe(lote));
    const [fc, fr] = [await fila(configurado), await fila(recibido)];
    ok("los dos quedan con la marca del lote", fc.limitesConfiguradosAt > marcaPrevia && fr.limitesConfiguradosAt != null);

    const d = await enDos("deshacer_limites_stock", uDep, { localId: dep.id, operacion: lote.hecho.datos.operacion });
    requerir("deshace", aplicado(d), textoDe(d));
    const [dc, dr] = [await fila(configurado), await fila(recibido)];
    igual("el ya configurado: 12 / sin máximo y la MISMA marca de antes", [N(dc.stockMin), N(dc.stockMax), dc.limitesConfiguradosAt?.toISOString()], [12, null, marcaPrevia.toISOString()]);
    igual("el que nunca lo estuvo: sin límites y sin marca", [N(dr.stockMin), N(dr.stockMax), dr.limitesConfiguradosAt], [null, null, null]);
    const otra = await herramienta("deshacer_limites_stock", uDep, { localId: dep.id, operacion: lote.hecho.datos.operacion });
    ok("dos veces no", otra.error && !otra.datos?.confirmacionId, otra.texto);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("e2 · deshacer_conteo de un conteo trae el producto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    for (const [u, l, renglon] of [[uDep, dep, { texto: contado.nombre, bultos: 0, sueltas: 5 }], [uLocal, local, { texto: jugo.nombre, cantidad: 3 }]]) {
      const r = await enDos("contar_stock", u, { localId: l.id, renglones: [renglon] });
      requerir(`cuenta en ${l.nombre}`, aplicado(r), textoDe(r));
    }
    const d = await enDos("deshacer_conteo", uLocal, { localId: local.id, productos: [{ texto: jugo.nombre }] });
    requerir("deshace el conteo del jugo", aplicado(d), textoDe(d));
    const esperado = { id: jugo.baseId, nombre: jugo.nombre, ubicacion: local.nombre };
    igual("la previsualización: el producto con id, nombre y ubicación", d.vista.datos.productos?.[0]?.producto, esperado);
    igual("el resultado también", d.hecho.datos.deshechos?.[0]?.producto, esperado);
    const otra = await enDos("contar_stock", uLocal, { localId: local.id, renglones: [{ texto: jugo.nombre, cantidad: 3 }] });
    requerir("se vuelve a contar", aplicado(otra), textoDe(otra));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("e5 · terminar: la lista paginada, el resumen completo y un confirmacionId para TODOS");
  // ═════════════════════════════════════════════════════════════════════════
  const noContadosDep = [positivo, recibido, negativo, yerba, ...rellenos];
  let controlDep;
  {
    const args = { localId: dep.id, noContados: "poner_en_cero" };
    const def = await herramienta("finalizar_control_stock", uDep, args);
    requerir("previsualiza", !def.error && !!def.datos?.confirmacionId, def.texto);
    controlDep = def.datos.controlId;
    // 30 + 12 − 27 + 7 + 55 = 77 unidades; al costo: −(3000 + 1200 − 2700 + 3500 + 5500).
    igual("por defecto 50 por página, con el total y las páginas", [def.datos.aCero.length, def.datos.tamanioPagina, def.datos.total, def.datos.paginas], [50, 50, 59, 2]);
    igual("el resumen completo arriba: productos, unidades y costo", [def.datos.resumen.productos, def.datos.resumen.unidades, def.datos.resumen.costo], [59, 77, -10500]);
    const grande = await herramienta("finalizar_control_stock", uDep, { ...args, tamanioPagina: 201 });
    ok("tamanioPagina hasta 200: lo rechaza el esquema", grande.error && /<=200 at tamanioPagina/.test(grande.texto), grande.texto);

    const vistos = [];
    let paginas = 0;
    for (let p = 1; p <= 10; p++) {
      const r = await herramienta("finalizar_control_stock", uDep, { ...args, pagina: p, tamanioPagina: 10 });
      requerir(`página ${p}`, !r.error, r.texto);
      vistos.push(...r.datos.aCero.map((i) => i.productoLocalId));
      paginas = r.datos.paginas;
      igual(`página ${p}: el mismo resumen completo`, r.datos.resumen.productos, 59);
      if (p >= r.datos.paginas) break;
    }
    igual("de a 10: 6 páginas, los 59 sin repetir", [paginas, vistos.length, new Set(vistos).size], [6, 59, 59]);
    const otraVuelta = [];
    for (let p = 1; p <= 6; p++) otraVuelta.push(...(await herramienta("finalizar_control_stock", uDep, { ...args, pagina: p, tamanioPagina: 10 })).datos.aCero.map((i) => i.productoLocalId));
    igual("orden estable entre dos recorridas", otraVuelta, vistos);
    // Por nombre la yerba va última; el relleno de más atrás cae en la página 6.
    igual("la yerba última (orden por nombre)", vistos.at(-1), yerba.pl);
    const ultimaPagina = rellenos.find((r) => r.pl === vistos.at(-2));
    requerir("el anteúltimo es un relleno de la página 6", !!ultimaPagina && vistos.indexOf(ultimaPagina.pl) >= 50);

    // e3 en terminar: el negativo del depósito y un positivo, con el único formato.
    const todos = [];
    for (let p = 1; p <= 2; p++) todos.push(...(await herramienta("finalizar_control_stock", uDep, { ...args, pagina: p })).datos.aCero);
    const n = todos.find((i) => i.productoLocalId === negativo.pl);
    const pos = todos.find((i) => i.productoLocalId === positivo.pl);
    igual("e3 · −27 con factor 12 en el depósito", [n.stock, n.stockTexto], [-27, "−2 bultos + 3 sueltas (−27 un)"]);
    igual("e3 · el positivo como siempre", [pos.stock, pos.stockTexto], [30, "2 bultos + 6 sueltas (30 un)"]);

    // El confirmacionId de la página 1 queda atado al estado COMPLETO: un cambio
    // en un producto de la última página lo invalida. El cambio es de costo: una
    // venta lo pasaría a "vendido durante el control", que no se pone en cero.
    const p1 = await herramienta("finalizar_control_stock", uDep, { ...args, pagina: 1, tamanioPagina: 10 });
    const costoDe = (precio) => Promise.all([c.productoBase.update({ where: { id: ultimaPagina.baseId }, data: { precio_costo: precio } }), c.productoLocal.update({ where: { id: ultimaPagina.pl }, data: { precio_costo: precio } })]);
    await costoDe(150);
    const tarde = await herramienta("finalizar_control_stock", uDep, { ...args, pagina: 1, tamanioPagina: 10, confirmacionId: p1.datos.confirmacionId });
    ok("cambió un producto fuera de la página vista: no termina", tarde.error && /cambiaron desde la previsualización/.test(tarde.texto), tarde.texto);
    igual("el control sigue abierto", (await c.controlStock.findUnique({ where: { id: controlDep } })).estado, "ABIERTO");
    await costoDe(100);

    // a: viendo solo la página 1, la confirmación pone en cero los 59.
    const v = await herramienta("finalizar_control_stock", uDep, { ...args, pagina: 1, tamanioPagina: 10 });
    const h = await herramienta("finalizar_control_stock", uDep, { ...args, pagina: 1, tamanioPagina: 10, confirmacionId: v.datos.confirmacionId });
    requerir("a · termina el depósito", !h.error && h.datos?.aplicado, h.texto);
    igual("a · los 59 en cero, no los 10 de la página vista", [h.datos.puestosEnCero, h.datos.productosPuestosEnCero.length], [59, 59]);
    igual("a · el positivo, el negativo, la yerba y el último relleno en 0", await Promise.all([positivo, negativo, yerba, ultimaPagina].map(stock)), [0, 0, 0, 0]);
    igual("a · el contado no se tocó", await stock(contado), 5);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("a · terminar el local con poner_en_cero");
  // ═════════════════════════════════════════════════════════════════════════
  let controlLocal;
  {
    const r = await enDos("finalizar_control_stock", uLocal, { localId: local.id, noContados: "poner_en_cero" });
    requerir("termina el local", aplicado(r), textoDe(r));
    controlLocal = r.hecho.datos.controlId;
    const agu = r.vista.datos.aCero.find((i) => i.productoLocalId === agua.pl);
    igual("e3 · −4 en un local", [agu.stock, agu.stockTexto], [-4, "−4 un"]);
    igual("la gaseosa (9) y el agua (−4) en 0; el jugo contado sigue en 3", await Promise.all([gaseosa, agua, jugo].map(stock)), [0, 0, 3]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("c · movimientos después del cierre");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Una venta REAL por la caja del local: 2 gaseosas, con el stock en 0.
    const op = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-op` });
    const turno = await abrirTurnoDePrueba(c, { localId: local.id, vendedorId: uLocal.id, operadorId: op.id, montoInicial: 0 });
    const tokenCaja = jwt.sign({ id: uLocal.id, nombre: uLocal.nombre, email: uLocal.email, rolId: uLocal.rolId, rolNombre: null, permisos: ["*"], esDuenoLocal: false, localId: local.id, esDeposito: false }, process.env.AUTH_SECRET, { expiresIn: "1h" });
    const cookie = `erpazul_sesion=${tokenCaja}; ${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id })}`;
    const req = new NextRequest(new URL("/api/pos-ventas/crear", "http://ci"), {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        clientTxnId: randomUUID(), localId: local.id, clienteId: null, turnoId: turno.id, formaPago: "efectivo", esFiado: false, descuento: 0, descuentoPorPuntos: 0, puntosCanje: 0,
        items: [itemCrearPayload({ productoBaseId: gaseosa.baseId, nombre: gaseosa.nombre, precio: 900, cantidad: 2, precioCosto: 600 })],
      }),
    });
    let res;
    await conAuditoriaPropia(async () => { res = await rutaVender.POST(req); await flushAuditoria(c, getStore()); });
    const venta = await res.json().catch(() => ({}));
    requerir("vende 2 gaseosas por la caja", res.status === 200 || res.status === 201, json(venta));
    igual("la gaseosa en −2", await stock(gaseosa), -2);
    // En el depósito: sale una transferencia de 5 y entra una recepción de 24 (simuladas, con su origen).
    await mover(positivo, -5, ORIGEN_STOCK.TRANSFERENCIA_ENVIO, "ci-rev-transf");
    await mover(recibido, 24, ORIGEN_STOCK.COMPRA_PROVEEDOR, "ci-rev-recep");
    igual("el positivo en −5 y el recibido en 24", [await stock(positivo), await stock(recibido)], [-5, 24]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("b · revertir la puesta en cero de un solo producto");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const uno = await enDos("deshacer_conteo", uDep, { localId: dep.id, controlId: controlDep, productos: [{ texto: positivo.nombre }] });
    requerir("revierte el positivo", aplicado(uno), textoDe(uno));
    const d = uno.hecho.datos.deshechos;
    igual("e2 · el deshacer individual trae el producto", d.map((x) => x.producto), [{ id: positivo.baseId, nombre: positivo.nombre, ubicacion: dep.nombre }]);
    igual("c · devuelve exactamente lo que se puso en cero (30) sobre el de hoy (−5) → 25", [d[0].devuelto, d[0].stockAntes, d[0].stockAhora, await stock(positivo)], [30, -5, 25, 25]);
    ok("c · el libro del positivo cierra", await libroCierra(positivo));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("d · una segunda reversión individual no suma nada y lo dice");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const otra = await herramienta("deshacer_conteo", uDep, { localId: dep.id, controlId: controlDep, productos: [{ texto: positivo.nombre }] });
    ok("rechazada, sin confirmacionId, diciendo que ya se deshizo", otra.error && !otra.datos?.confirmacionId && /ya se deshicieron/.test(otra.texto), otra.texto);
    igual("el positivo sigue en 25", await stock(positivo), 25);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("b · revertir todo el control de una vez, sin duplicar el primero");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const todos = await enDos("deshacer_conteo", uDep, { localId: dep.id, controlId: controlDep, todosLosPuestosEnCero: true });
    requerir("revierte el resto", aplicado(todos), textoDe(todos));
    const d = todos.hecho.datos.deshechos;
    igual("d · 58: el positivo ya revertido no vuelve a entrar", [d.length, d.some((x) => x.producto.id === positivo.baseId)], [58, false]);
    ok("e2 · el deshacer masivo trae cada producto con id, nombre y ubicación", d.every((x) => Number.isInteger(x.producto.id) && x.producto.nombre && x.producto.ubicacion === dep.nombre), json(d.slice(0, 2)));
    const rec = d.find((x) => x.producto.id === recibido.baseId);
    igual("c · el recibido: 12 puestos en cero + 24 que entraron → 36", [rec.devuelto, rec.stockAntes, rec.stockAhora, await stock(recibido)], [12, 24, 36, 36]);
    igual("el negativo vuelve a −27, la yerba a 7, los rellenos a 1; el positivo sigue en 25", await Promise.all([negativo, yerba, rellenos[0], ultimaDe(rellenos), positivo].map(stock)), [-27, 7, 1, 1, 25]);
    igual("una auditoría de deshacer por producto, 59 en total", await c.auditoriaStock.count({ where: { controlStockId: controlDep, accion: ACCION_AUDITORIA_CONTROL.PUESTO_EN_CERO_DESHECHO } }), 59);
    for (const p of [recibido, negativo, yerba, positivo]) ok(`c · el libro de ${p.nombre.replace(`${marca} `, "")} cierra`, await libroCierra(p));
    const otra = await herramienta("deshacer_conteo", uDep, { localId: dep.id, controlId: controlDep, todosLosPuestosEnCero: true });
    ok("d · una segunda masiva: no hay nada que deshacer, y lo dice", otra.error && !otra.datos?.confirmacionId && /No hay nada que deshacer/.test(otra.texto), otra.texto);
    igual("d · nada se sumó dos veces", await Promise.all([positivo, recibido, negativo].map(stock)), [25, 36, -27]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("b · revertir todo el control del local, después de la venta");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const todos = await enDos("deshacer_conteo", uLocal, { localId: local.id, controlId: controlLocal, todosLosPuestosEnCero: true });
    requerir("revierte el local", aplicado(todos), textoDe(todos));
    const gas = todos.hecho.datos.deshechos.find((x) => x.producto.id === gaseosa.baseId);
    igual("c · la gaseosa: puso en cero 9, vendió 2 después → 7", [gas.devuelto, gas.stockAntes, gas.stockAhora, await stock(gaseosa)], [9, -2, 7, 7]);
    igual("e2 · con la ubicación del local", gas.producto, { id: gaseosa.baseId, nombre: gaseosa.nombre, ubicacion: local.nombre });
    igual("el agua vuelve a −4", await stock(agua), -4);
    for (const p of [gaseosa, agua]) ok(`c · el libro de ${p.nombre.replace(`${marca} `, "")} cierra`, await libroCierra(p));
    const otra = await herramienta("deshacer_conteo", uLocal, { localId: local.id, controlId: controlLocal, productos: [{ texto: gaseosa.nombre }] });
    ok("d · y uno solo después de todos tampoco", otra.error && !otra.datos?.confirmacionId, otra.texto);
    igual("la gaseosa sigue en 7", await stock(gaseosa), 7);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("e3 · el mismo formato en el deshacer");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Otro control que pone en cero el negativo: la vista previa del deshacer lo muestra igual.
    const abrir = await enDos("contar_stock", uDep, { localId: dep.id, renglones: [{ texto: contado.nombre, bultos: 0, sueltas: 5 }] });
    requerir("abre otro control", aplicado(abrir), textoDe(abrir));
    const fin = await enDos("finalizar_control_stock", uDep, { localId: dep.id, noContados: "poner_en_cero" });
    requerir("lo termina", aplicado(fin), textoDe(fin));
    const vista = await herramienta("deshacer_conteo", uDep, { localId: dep.id, controlId: fin.hecho.datos.controlId, productos: [{ texto: negativo.nombre }] });
    requerir("previsualiza", !vista.error, vista.texto);
    const n = vista.datos.productos.find((x) => x.producto.id === negativo.baseId);
    igual("teníaAlTerminar −27: el signo una vez y las partes en positivo", [n.teniaAlTerminar, n.teniaAlTerminarTexto, n.stockQueda, n.stockQuedaTexto], [-27, "−2 bultos + 3 sueltas (−27 un)", -27, "−2 bultos + 3 sueltas (−27 un)"]);
  }
} catch (e) {
  // Un requisito que no se cumplió corta la prueba, pero el conteo se imprime
  // igual: las contrapruebas necesitan ver que la suite corrió y dónde se cortó.
  fallas.push(`[${seccionActual}] la prueba se cortó — ${e.message}`);
  console.log(`  ✗ la prueba se cortó — ${e.stack}`);
} finally {
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-revers-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
}

function ultimaDe(lista) { return lista.at(-1); }

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
