// UN PRODUCTO POR PESO PEDIDO AL DEPÓSITO: LAS DOS PANTALLAS DICEN LO MISMO (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/pedidoAGranel.mjs
//
// Un queso en kg, sin pieza: el local pedía "1 UNIDAD" y el depósito leía
// "Pidió 1,000 KG". Con las rutas de Pedidos, la del depósito, el PDF y el chat:
//
//   A. El catálogo, el pedido y el historial del local dicen "KG" del queso, y
//      "UNIDAD" de lo que se cuenta por pieza o tiene peso de referencia.
//   B. El depósito lee lo pedido en kilos solo donde el local dice "KG".
//   C. El PDF y el chat, igual que el depósito.
//   D. Lo que se guarda es lo de siempre: enteros, en "UNIDAD".
//   E. 3,5 kilos llegan como 3,500 KG al depósito —pedidos, sumados a un pedido
//      enviado y por el chat—; en lo demás el servidor no acepta decimales.
//   F. Una carga de importe variable no aparece en el catálogo ni se puede pedir.
//   G. Al cancelar por el chat, lo que el depósito ya preparó se dice como en el
//      PDF: "2,500 KG", "2 PACK x10", "No hay" (decía "2.5 UNIDAD").
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-pedido-a-granel-0123456789";
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { montarLocalPos, pedido, leer, sesionDe } = await import("./lib/aud2Fixture.mjs");
const { textoDeUnidad } = await import("../../components/pedidos/TarjetaPedido.jsx");
const { rotuloDeLoPedido } = await import("../../lib/pedidos/preparacionDelPedido.js");
const { gruposDelPdf, lineaDelPdf } = await import("../../lib/pedidos/pdfDelPedido.js");
const R = {
  catalogo: await import("../../app/api/pedidos/catalogo/route.js"),
  carrito: await import("../../app/api/pedidos/carrito/route.js"),
  fijar: await import("../../app/api/pedidos/set-cantidad/route.js"),
  historial: await import("../../app/api/pedidos/historial/[id]/route.js"),
  sumar: await import("../../app/api/pedidos/sumar-al-enviado/route.js"),
  cargar: await import("../../app/api/pedidos/cargar-lista/route.js"),
  solicitar: await import("../../app/api/pos-transferencias/solicitar/route.js"),
  detalle: await import("../../app/api/pos-transferencias/detalle/route.js"),
  editar: await import("../../app/api/pos-transferencias/detalle/editar/route.js"),
};

let pasadas = 0;
const fallas = [];
const json = (x) => JSON.stringify(x);
function igual(t, o, e) {
  if (json(o) === json(e)) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t} — esperado ${json(e)}, obtenido ${json(o)}`); console.log(`  ✗ ${t} — esperado ${json(e)}, obtenido ${json(o)}`); }
}
function requerir(t, cond, d = "") {
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
const marca = `ci-granel-${Date.now()}`;
const PERMISOS = ["pedidos.editar", "pedidos.solicitar", "pedidos.ver", "pos_transferencias.enviar", "pos_transferencias.ver"];

// nombre, ficha, lo que dice el local, lo que lee el depósito
const FICHAS = [
  ["queso", { unidad_medida: "kg" }, "KG", "1,000 KG"],
  ["salametro", { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.9, modoVentaDeposito: "PESO" }, "UNIDAD", "1 u"],
  ["horma", { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4, modoVentaDeposito: "PIEZA" }, "UNIDAD", "1 pieza"],
  ["yerba", {}, "UNIDAD", "1 UNIDAD"],
].map(([n, ...r]) => [`${n} ${marca}`, ...r]);

try {
  const f = await montarLocalPos(c, { marca, permisos: PERMISOS });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: f.grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id } });
  const cuentaDep = await c.usuario.create({ data: { nombre: `${marca}-dep`, email: `${marca}-dep@ci.local`, passwordHash: "x", rolId: f.rol.id, localId: dep.id } });
  const enDep = { sesion: sesionDe(cuentaDep, dep.id, PERMISOS) };
  const ids = {};
  for (const [nombre, ficha] of FICHAS) {
    const p = await crearProductoVendible(c, { grupoId: f.grupo.id, localId: dep.id, nombre, precioVenta: 1000, precioCosto: 600, stock: 1000 });
    ids[nombre] = p.productoLocalId;
    const { baseId } = await c.productoLocal.findUnique({ where: { id: p.productoLocalId }, select: { baseId: true } });
    await c.productoBase.update({ where: { id: baseId }, data: ficha });
  }
  const get = async (r, url, quien, params) => leer(await r.GET(pedido(`http://ci${url}`, quien), params));
  const post = async (r, url, quien, cuerpo) => {
    const x = await leer(await r.POST(pedido(`http://ci${url}`, quien, cuerpo)));
    requerir(url, x.ok === true, json(x).slice(0, 300));
    return x;
  };
  const enOrden = (items, que) => FICHAS.map(([nombre]) => que(items.find((i) => (i.nombre ?? i.productoNombre ?? i.producto) === nombre)));
  const DICE_EL_LOCAL = FICHAS.map((x) => x[2]);
  const LEE_EL_DEPOSITO = FICHAS.map((x) => x[3]);

  console.log("\n── A · Lo que dice el local");
  const cat = await get(R.catalogo, `/api/pedidos/catalogo?q=${marca}`, f.quien);
  igual("el catálogo", enOrden(cat.items, textoDeUnidad), DICE_EL_LOCAL);
  for (const [nombre] of FICHAS) await post(R.fijar, "/api/pedidos/set-cantidad", f.quien, { productoLocalId: ids[nombre], cantidad: 1, unidad: "UNIDAD" });
  const borrador = await get(R.carrito, "/api/pedidos/carrito", f.quien);
  igual("el pedido que se arma", enOrden(borrador.items, textoDeUnidad), DICE_EL_LOCAL);
  const posId = borrador.posId;
  await post(R.solicitar, "/api/pos-transferencias/solicitar", f.quien, { posId });
  const enviado = await get(R.historial, `/api/pedidos/historial/${posId}`, f.quien, { params: Promise.resolve({ id: String(posId) }) });
  igual("el pedido anterior", enOrden(enviado.pedido.items, textoDeUnidad), DICE_EL_LOCAL);

  console.log("\n── B · Lo que lee el depósito");
  const det = await get(R.detalle, `/api/pos-transferencias/detalle?posId=${posId}`, enDep);
  igual("preparar el pedido", enOrden(det.item.detalles, rotuloDeLoPedido), LEE_EL_DEPOSITO);

  console.log("\n── C · El PDF y el chat");
  const lineas = await c.posTransferenciaDetalle.findMany({ where: { posTransferenciaId: posId }, include: { producto: { include: { base: { include: { categoria: true } } } } } });
  igual("el PDF", enOrden(gruposDelPdf(lineas.map(lineaDelPdf)).flatMap((g) => g.filas), (x) => x.pedido), LEE_EL_DEPOSITO);
  // Cancelar pide el PIN del operario, que el chat no tiene: va con un administrador.
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const admin = await c.usuario.create({ data: { nombre: `${marca}-admin`, email: `${marca}-admin@ci.local`, passwordHash: "x", rolId: rolAdmin.id } });
  const chat = async (nombre, argumentos) => {
    const usuario = await leerUsuario(c, admin.id);
    const r = await ejecutarHerramienta(HERRAMIENTA[nombre], { localId: f.local.id, ...argumentos }, { usuario, clienteId: 8106, origen: "http://ci", db: c });
    requerir(nombre, r.isError !== true, r.content?.[0]?.text?.slice(0, 400));
    return JSON.parse(r.content[0].text);
  };
  const consulta = await chat("consultar_pedidos_deposito", { pedido: posId });
  igual("consultar el pedido", enOrden(consulta.detalle.renglones, (x) => x.pidio), LEE_EL_DEPOSITO);
  const armado = await chat("armar_pedido_deposito", { renglones: FICHAS.map(([texto]) => ({ texto, cantidad: 1 })) });
  igual("pedirlo por el chat", armado.renglones.map((r) => r.comoSeTomo), LEE_EL_DEPOSITO);
  const cancelar = await chat("previsualizar_cancelar_pedido_deposito", { pedido: posId });
  igual("cancelarlo por el chat", enOrden(cancelar.pedido.productos, (x) => x.pedido), LEE_EL_DEPOSITO);
  igual("y lo que quedó por aceptar", enOrden(cancelar.porAceptarQueSeDescarta, (x) => x.agregar), LEE_EL_DEPOSITO);

  console.log("\n── D · Lo que se guarda");
  igual("enteros en UNIDAD, como siempre", lineas.map((l) => [Number(l.sugerido), l.unidadSugerida]), FICHAS.map(() => [1, "UNIDAD"]));

  console.log("\n── E · Kilos con coma");
  await c.posTransferencia.update({ where: { id: posId }, data: { estado: "Cancelada" } });
  const [QUESO, , , YERBA] = FICHAS.map(([n]) => n);
  const intento = async (r, url, cuerpo) => {
    const x = await leer(await r.POST(pedido(`http://ci${url}`, f.quien, cuerpo)));
    return x.ok === true ? "ok" : x.error;
  };
  const ENTEROS = "Este producto se pide en cantidades enteras, mayores que cero.";
  const KILOS = "Los kilos van con hasta 2 decimales y mayores que cero.";
  const fijar = (nombre, cantidad) => intento(R.fijar, "/api/pedidos/set-cantidad", { productoLocalId: ids[nombre], cantidad, unidad: "UNIDAD" });
  igual("fijar 3,5 y 3,555 kilos", [await fijar(QUESO, 3.5), await fijar(QUESO, 3.555)], ["ok", KILOS]);
  for (const [nombre] of FICHAS.slice(1)) igual(`3,5 de ${nombre.split(" ")[0]} no`, await fijar(nombre, 3.5), ENTEROS);
  const conKilos = await get(R.carrito, "/api/pedidos/carrito", f.quien);
  const leeElDeposito = async (id) => (await get(R.detalle, `/api/pos-transferencias/detalle?posId=${id}`, enDep)).item.detalles.map(rotuloDeLoPedido);
  await post(R.solicitar, "/api/pos-transferencias/solicitar", f.quien, { posId: conKilos.posId });
  igual("el depósito lee 3,500 KG", await leeElDeposito(conKilos.posId), ["3,500 KG"]);
  const sumar = (nombre, cantidad) => intento(R.sumar, "/api/pedidos/sumar-al-enviado", { posId: conKilos.posId, cambios: [{ productoLocalId: ids[nombre], cantidad, unidad: "UNIDAD" }] });
  igual("sumar al enviado: 4,75 kilos sí, 3,5 yerbas no", [await sumar(QUESO, 4.75), await sumar(YERBA, 3.5)], ["ok", ENTEROS]);
  igual("y el depósito lee 4,750 KG", await leeElDeposito(conKilos.posId), ["4,750 KG"]);
  const cargar = (nombre) => intento(R.cargar, "/api/pedidos/cargar-lista", { renglones: [{ productoLocalId: ids[nombre], cantidad: 3.5, huella: `${marca}-${nombre}` }] });
  igual("cargar la lista: la yerba no", await cargar(YERBA), ENTEROS);
  const porChat = await chat("armar_pedido_deposito", { renglones: [{ texto: QUESO, cantidad: 3.5 }, { texto: YERBA, cantidad: 3.5 }] });
  igual("por el chat, el queso se carga y la yerba se pregunta", porChat.renglones.map((r) => [r.estado, r.comoSeTomo ?? r.motivo]), [["cargado", "3,500 KG"], ["pendiente", `${ENTEROS} Preguntale al usuario cuánto.`]]);

  console.log("\n── F · Las cargas de importe variable");
  const { baseId: baseYerba } = await c.productoLocal.findUnique({ where: { id: ids[YERBA] }, select: { baseId: true } });
  await c.productoBase.update({ where: { id: baseYerba }, data: { modalidad: "IMPORTE_VARIABLE" } });
  const sinCargas = await get(R.catalogo, `/api/pedidos/catalogo?q=${marca}`, f.quien);
  igual("no aparece en el catálogo", [sinCargas.total, sinCargas.items.some((i) => i.nombre === YERBA)], [FICHAS.length - 1, false]);
  igual("ni se puede pedir, y sacarla sí", [await sumar(YERBA, 1), await sumar(YERBA, 0)], ["Las cargas y los servicios de importe variable no se piden al depósito.", "ok"]);

  console.log("\n── G · Lo que el depósito ya preparó, al cancelar por el chat");
  await c.posTransferencia.update({ where: { id: conKilos.posId }, data: { estado: "Cancelada" } });
  const SALAMETRO = FICHAS[1][0];
  const PACK = `gaseosa ${marca}`;
  const pack = await crearProductoVendible(c, { grupoId: f.grupo.id, localId: dep.id, nombre: PACK, precioVenta: 1000, precioCosto: 600, stock: 1000 });
  const { baseId: basePack } = await c.productoLocal.findUnique({ where: { id: pack.productoLocalId }, select: { baseId: true } });
  await c.productoBase.update({ where: { id: basePack }, data: { unidad_medida: "pack", factor_pack: 10 } });
  const HORMA = FICHAS[2][0];
  await post(R.fijar, "/api/pedidos/set-cantidad", f.quien, { productoLocalId: pack.productoLocalId, cantidad: 3, unidad: "BULTO" });
  for (const nombre of [QUESO, SALAMETRO, HORMA]) await post(R.fijar, "/api/pedidos/set-cantidad", f.quien, { productoLocalId: ids[nombre], cantidad: 3, unidad: "UNIDAD" });
  const { posId: paraPreparar } = await get(R.carrito, "/api/pedidos/carrito", f.quien);
  await post(R.solicitar, "/api/pos-transferencias/solicitar", f.quien, { posId: paraPreparar });
  const suLinea = new Map((await get(R.detalle, `/api/pos-transferencias/detalle?posId=${paraPreparar}`, enDep)).item.detalles.map((x) => [x.productoNombre, x.detalleId]));
  // La horma queda sin decidir.
  for (const [nombre, preparado, unidadPreparada] of [[QUESO, 2.5, "UNIDAD"], [PACK, 2, "BULTO"], [SALAMETRO, 0, "UNIDAD"]]) {
    await post(R.editar, "/api/pos-transferencias/detalle/editar", enDep, { detalleId: suLinea.get(nombre), preparado, unidadPreparada });
  }
  const conPreparado = await chat("previsualizar_cancelar_pedido_deposito", { pedido: paraPreparar, localId: dep.id });
  const loPreparado = new Map(conPreparado.pedido.productos.map((x) => [x.producto, x.preparado ?? null]));
  igual("por kilo, por pack, en cero y sin decidir", [QUESO, PACK, SALAMETRO, HORMA].map((n) => loPreparado.get(n)), ["2,500 KG", "2 PACK x10", "No hay", null]);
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
