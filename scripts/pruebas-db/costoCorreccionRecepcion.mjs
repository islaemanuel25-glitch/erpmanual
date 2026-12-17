// EL COSTO QUE QUEDA EN LA VENTA INTERNA DESPUÉS DE RECIBIR CON DIFERENCIAS,
// CONTRA POSTGRES (2026-12-17).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/costoCorreccionRecepcion.mjs
//
// ── EL DEFECTO ─────────────────────────────────────────────────────────────
//
// La venta interna 102166 (COCA COLA 1,5 L, pack de 6 a $22.500, 16 unidades
// sueltas a $3.750) quedó con el costo en $625 y una ganancia de $50.000 que no
// existe; la 105262 (ACEITE COCINERO X15, 9 unidades a $3.766,67) con $251,11 y
// $31.640,03. Las dos a COSTO_PURO, las dos con la recepción del local hecha con
// alguna diferencia.
//
// La venta se grababa bien. Lo que la rompía era la corrección económica de la
// recepción (`lineasCorregidasDeProducto`): para repartir lo recibido en bultos y
// sueltas suponía que el renglón original estaba en la escala del pack y dividía
// su costo por el factor. Un renglón vendido en MODO UNIDAD ya trae el costo de
// la unidad, así que quedaba dividido dos veces.
//
// ── QUÉ HACE ESTO QUE LOS CANDADOS PUROS NO ────────────────────────────────
//
// `lib/transferencias/correccionEconomica.test.mjs` prueba la cuenta con
// renglones escritos a mano. Acá los renglones los escribe `pos-ventas/crear`,
// el remito lo arma esa misma venta, y la corrección la aplica
// `confirmar-recepcion` en su transacción: lo que se mira son las filas de
// `VentaDetalle` que quedan. Es la regla 2 del CLAUDE.md —los defectos viven
// entre las piezas— y la forma del dato sale del sistema, no de un fixture.
//
// Los casos: bulto completo, unidades sueltas (los dos reales, con sus números),
// renglón mixto (el mismo producto en bultos y en unidades), kilo, pieza, todo en
// una venta interna a COSTO_PURO; y una venta comercial con margen, que no pasa
// por la recepción y tiene que grabar el costo de la unidad.
//
// Contraprueba hecha al escribirlo: con la división vieja (`precioCosto / f`)
// los renglones en unidades de la Coca y del Aceite quedan en 625 y 251,11 y
// esta prueba da rojo, con la ganancia falsa exacta de producción (50.000 y
// 31.640,03); kilo, pieza y la comercial siguen en verde. La auditoría de solo
// lectura, corrida al final sobre esta misma base, encuentra entonces 4
// renglones de 1 venta interna (Coca, Aceite y las sueltas del Agua) con
// $ 84.140 de impacto, y con el arreglo, ninguno.
//
// Base propia (la da `npm run test:db`); NO se corre contra producción:
// `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV distinto de
// production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-costo-correccion-0123456789abcdef";
const { NextRequest } = await import("next/server");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js");
const { abrirTurnoDePrueba, crearOperadorDeCaja, crearProductoVendible } = await import("./fixturePos.mjs");
const { TIPO_CORRECCION_RECEPCION } = await import("../../lib/transferencias/correccionEconomica.js");
const R = {
  venta: await import("../../app/api/pos-ventas/crear/route.js"),
  guardar: await import("../../app/api/transferencias/guardar-recepcion/route.js"),
  revisar: await import("../../app/api/transferencias/revisar-producto/route.js"),
  confirmar: await import("../../app/api/transferencias/confirmar-recepcion/route.js"),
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
const json = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? String(v) : v));
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}
const n = (x) => (x === null || x === undefined ? null : Number(x));
const r2 = (x) => Math.round(Number(x ?? 0) * 100) / 100;

const ORIGEN = "http://ci";
/** Una ruta como la llama la pantalla. */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, contexto, extraCookie } = {}) {
  const u = await leerUsuario(c, usuario.id);
  let cookie = cookiesDelUsuario(u, contexto);
  if (extraCookie) cookie = `${cookie}; ${extraCookie}`;
  const headers = { cookie };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  const res = await handler[metodo](req);
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

/**
 * El costo de un renglón por UNIDAD DE STOCK, con la misma cuenta que el
 * detector `costo_multiplicado_por_pack` y la auditoría: así lo que se afirma
 * acá es exactamente lo que el chequeo marca en producción.
 */
const costoPorUnidadDeStock = (d) => r2((n(d.precioCosto) * n(d.cantidad)) / n(d.cantidadStock));
/**
 * Los costos por unidad de stock de los renglones que movieron algo. El
 * renglón de bultos en cero que la corrección deja cuando todo fue suelto
 * (como el 267072 de la venta 105262) no entra: el detector tampoco lo mira
 * (`cantidad > 0 AND cantidadStock > 0`) y no aporta costo ni ganancia.
 */
const costosPorUnidad = (filas) => [...new Set(filas.filter((d) => n(d.cantidadStock) > 0).map(costoPorUnidadDeStock))];

const marca = `ci-costo-corr-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-mini` } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  for (const l of [dep, local]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false, allowNegativeStock: true } });
  const rol = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const usuario = (nombre, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId: rol.id, localId, activo: true } });
  const uDep = await usuario("deposito", dep.id);
  const uLocal = await usuario("local", local.id);
  const opDep = await crearOperadorDeCaja(c, { localId: dep.id, nombre: `${marca}-cajero-dep` });
  const opLocal = await crearOperadorDeCaja(c, { localId: local.id, nombre: `${marca}-cajera-mini` });
  const pinDe = (op, localId) => `${OperadorCookie.nombre}=${firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId })}`;
  const pinDep = pinDe(opDep, dep.id);
  const pinLocal = pinDe(opLocal, local.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const enLocal = { localId: local.id, esDeposito: false };
  const turno = await abrirTurnoDePrueba(c, { localId: dep.id, vendedorId: uDep.id, operadorId: opDep.id });

  // La lista "a costo" del cliente interno: tipoBase COSTO con margen 0 es lo
  // que `pos-ventas/crear` graba como COSTO_PURO.
  const lista = await c.listaPrecio.create({ data: { grupoId: grupo.id, nombre: `${marca}-costo`, tipoBase: "COSTO", margenPorcentaje: 0 } });
  const cliente = await c.cliente.create({
    data: { grupoId: grupo.id, localId: dep.id, nombre: `${marca}-mini (interno)`, localVinculadoId: local.id, listaPrecioId: lista.id },
  });

  // Las fichas como están en la base: el costo de la ficha es el del PACK.
  const producto = async (nombre, precioVenta, precioCosto, ficha) => {
    const p = await crearProductoVendible(c, { grupoId: grupo.id, localId: dep.id, nombre, precioVenta, precioCosto, stock: 1000 });
    if (ficha) await c.productoBase.update({ where: { id: p.baseId }, data: ficha });
    return p;
  };
  const coca = await producto("COCA COLA 1,5 L", 27000, 22500, { unidad_medida: "pack", factor_pack: 6 });
  const aceite = await producto("ACEITE COCINERO 900 ML X15", 67800, 56500, { unidad_medida: "pack", factor_pack: 15 });
  const agua = await producto("AGUA 2 L X6", 7200, 6000, { unidad_medida: "pack", factor_pack: 6 });
  const queso = await producto("QUESO CREMOSO", 9800, 6500, { unidad_medida: "kg" });
  const salame = await producto("SALAME MILAN PIEZA", 12000, 8000, {
    unidad_medida: "kg", modoVentaDeposito: "PIEZA", pesoReferenciaKg: 1.5, modoCompraProveedor: "UNIDAD",
  });
  const cif = await producto("CIF LIMA 300ml", 2500, 1832.67);
  ok("grupo, depósito, mini, cliente interno con lista a costo, seis fichas y turno", true);

  // ── El libro arranca dos días antes ──────────────────────────────────────
  //
  // El detector (y la auditoría, que lo reusa) solo compara contra días
  // VALORIZADOS, y el primero es el día siguiente al punto cero del libro y a
  // la activación del de costos. En una base recién armada los dos son hoy, y
  // la auditoría no tendría contra qué comparar: daría cero con o sin el
  // defecto —medido: con la división vieja daba cero—. Por eso lo escrito
  // hasta acá (la activación de la plantilla, las fichas, sus costos y su
  // stock inicial) se corre dos días atrás, como hace `reubicar` en
  // `mcpAnomaliasOperativas.mjs`. Las ventas y la recepción quedan hoy.
  // Se apagan los triggers de inmutabilidad: solo en la copia que se tira.
  const [{ base: nombreBase }] = await c.$queryRaw`SELECT current_database() AS "base"`;
  requerir("corre sobre una copia descartable del runner", /_t_|_contra_/.test(nombreBase), `la base es ${nombreBase}: correrla con npm run test:db`);
  const [{ corte }] = await c.$queryRaw`SELECT (clock_timestamp() AT TIME ZONE 'UTC')::timestamp(3)::text AS "corte"`;
  for (const t of ["MovimientoStock", "ReinterpretacionDeStock", "CostoBaseVersion", "CostoUbicacionVersion", "LibroCostoActivacion", "PrecioVentaVersion"]) {
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER "${t}_inmutable"`);
    await c.$executeRawUnsafe(
      `UPDATE "${t}" SET "instante" = "instante" - interval '2 days', "dia" = "libro_stock_dia"("instante" - interval '2 days') WHERE "instante" <= '${corte}'`
    );
    await c.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER "${t}_inmutable"`);
  }

  // El carrito como lo manda el POS del depósito (`itemCrearPayload`): en
  // NORMAL cuenta bultos al precio del bulto; en UNIDAD_REMANENTE cuenta
  // unidades al precio y al costo de la unidad.
  const linea = (p, nombre, precio, cantidad, precioCosto, modoVentaLinea = "NORMAL", listaPrecioId = lista.id) => ({
    productoBaseId: p.baseId, nombre, precio, cantidad, precioCosto, modoVentaLinea,
    listaPrecioId, tipoPrecioAplicado: listaPrecioId ? "COSTO_PURO" : "PRECIO_VENTA", margenAplicado: listaPrecioId ? 0 : null,
    esServicio: false, importeBaseServicio: null, subtotalFijado: null,
  });
  const vender = async (txn, items, clienteId) => {
    const total = items.reduce((a, i) => a + Math.round(i.precio * i.cantidad * 100), 0) / 100;
    return comoPantalla(uDep, R.venta, "POST", "/api/pos-ventas/crear", {
      cuerpo: {
        clientTxnId: `${marca}-${txn}`, localId: dep.id, turnoId: turno.id, ...(clienteId ? { clienteId } : {}),
        formaPago: "EFECTIVO", totalPantalla: total, items, pagos: [{ medio: "EFECTIVO", monto: total }],
      },
      contexto: enDep, extraCookie: pinDep,
    });
  };
  const detallesDe = (ventaId) =>
    c.ventaDetalle.findMany({
      where: { ventaId },
      orderBy: { id: "asc" },
      select: { productoBaseId: true, cantidad: true, cantidadStock: true, precio: true, precioCosto: true, subtotal: true, ganancia: true, tipoPrecioAplicado: true },
    });
  const deProducto = (detalles, p) => detalles.filter((d) => d.productoBaseId === p.baseId);
  const suma = (filas, campo) => r2(filas.reduce((a, d) => a + n(d[campo]), 0));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La venta interna, como la graba pos-ventas/crear");
  // ═════════════════════════════════════════════════════════════════════════
  const interna = await vender("interna", [
    // Caso 1 de producción: 16 unidades sueltas de un pack de 6 a $22.500.
    linea(coca, "COCA COLA 1,5 L", 3750, 16, 3750, "UNIDAD_REMANENTE"),
    // Caso 2: 9 unidades de un pack de 15 a $56.500.
    linea(aceite, "ACEITE COCINERO 900 ML X15", 3766.67, 9, 3766.67, "UNIDAD_REMANENTE"),
    // Mixto: el mismo producto en bultos completos y en unidades sueltas.
    linea(agua, "AGUA 2 L X6", 6000, 2, 6000),
    linea(agua, "AGUA 2 L X6", 1000, 3, 1000, "UNIDAD_REMANENTE"),
    linea(queso, "QUESO CREMOSO", 6500, 0.235, 6500),
    linea(salame, "SALAME MILAN PIEZA", 12000, 2, 12000),
    // El que llega con faltante y dispara la corrección económica.
    linea(cif, "CIF LIMA 300ml", 1832.67, 5, 1832.67),
  ], cliente.id);
  requerir("la venta interna se registra", interna.status === 200 && interna.ok === true, json(interna).slice(0, 400));
  const ventaInterna = await c.venta.findFirst({ where: { localId: dep.id, clienteId: cliente.id }, orderBy: { id: "desc" }, select: { id: true } });
  const transf = await c.transferencia.findFirst({
    where: { ventaId: ventaInterna.id },
    include: { detalle: { orderBy: { id: "asc" }, include: { producto: { select: { baseId: true } } } } },
  });
  requerir("y crea su transferencia al mini", !!transf && transf.destinoId === local.id, json(transf).slice(0, 300));

  const antes = await detallesDe(ventaInterna.id);
  igual("crear graba COSTO_PURO en todos los renglones", [...new Set(antes.map((d) => d.tipoPrecioAplicado))], ["COSTO_PURO"]);
  igual("crear graba el costo de la unidad en la Coca (3750 por unidad de stock)", deProducto(antes, coca).map(costoPorUnidadDeStock), [3750]);
  igual("y en el Aceite (3766,67)", deProducto(antes, aceite).map(costoPorUnidadDeStock), [3766.67]);
  igual("ganancia cero en toda la venta antes de recibir", suma(antes, "ganancia"), 0);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("El mini recibe con un faltante de CIF y confirma");
  // ═════════════════════════════════════════════════════════════════════════
  // Lo contado va como lo manda la pantalla: los bultos (o kilos, piezas,
  // unidades) en `recibido` y las sueltas del pack en `recibidoUnidadesSueltas`,
  // tal como el remito los dejó en `cantidadPresentada` y `sueltasEnviadas`.
  const esCif = (d) => d.producto.baseId === cif.baseId;
  const contado = (d) => ({
    recibido: n(d.cantidadPresentada) - (esCif(d) ? 1 : 0),
    recibidoUnidadesSueltas: n(d.sueltasEnviadas),
    motivoPrincipal: esCif(d) ? "Producto dañado" : null,
  });
  const g = await comoPantalla(uLocal, R.guardar, "POST", "/api/transferencias/guardar-recepcion", {
    cuerpo: { transferenciaId: transf.id, items: transf.detalle.map((d) => ({ id: d.id, ...contado(d) })) },
    contexto: enLocal, extraCookie: pinLocal,
  });
  requerir("guarda lo contado", g.status === 200, json(g).slice(0, 300));
  for (const d of transf.detalle) {
    const rv = await comoPantalla(uLocal, R.revisar, "POST", "/api/transferencias/revisar-producto", {
      cuerpo: { transferenciaId: transf.id, detalleId: d.id, ...contado(d) },
      contexto: enLocal, extraCookie: pinLocal,
    });
    requerir(`revisa ${d.nombre ?? d.id}`, rv.status === 200, json(rv).slice(0, 300));
  }
  const cf = await comoPantalla(uLocal, R.confirmar, "POST", "/api/transferencias/confirmar-recepcion", {
    cuerpo: { transferenciaId: transf.id }, contexto: enLocal, extraCookie: pinLocal,
  });
  requerir("confirma la recepción", cf.status === 200 && cf.ok === true, json(cf).slice(0, 400));
  const correccion = await c.ventaCorreccion.findFirst({ where: { ventaId: ventaInterna.id, tipo: TIPO_CORRECCION_RECEPCION } });
  requerir("y la venta pasa por la corrección económica de la recepción", !!correccion, "sin VentaCorreccion de la recepción");

  const despues = await detallesDe(ventaInterna.id);
  console.log(`  · renglones después: ${json(despues.map((d) => [d.productoBaseId, n(d.cantidad), n(d.cantidadStock), n(d.precio), n(d.precioCosto), n(d.ganancia)]))}`);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Unidades sueltas: los dos casos de producción");
  // ═════════════════════════════════════════════════════════════════════════
  const cocaD = deProducto(despues, coca);
  igual("Coca: cada renglón cuesta 3750 por unidad (antes del arreglo, 625 en las sueltas)", costosPorUnidad(cocaD), [3750]);
  igual("Coca: las 16 unidades siguen siendo 16", suma(cocaD, "cantidadStock"), 16);
  igual("Coca: subtotal 60.000, el mismo que se vendió", suma(cocaD, "subtotal"), 60000);
  igual("Coca: ganancia cero (antes del arreglo, 50.000 en toda la venta)", suma(cocaD, "ganancia"), 0);
  const aceiteD = deProducto(despues, aceite);
  igual("Aceite: 3766,67 por unidad (antes, 251,11)", costosPorUnidad(aceiteD), [3766.67]);
  igual("Aceite: subtotal 33.900,03", suma(aceiteD, "subtotal"), 33900.03);
  // El renglón de bultos en cero (el 267072 de producción) queda con el precio
  // y el costo del BULTO, en la escala de su cantidad: antes del arreglo
  // llevaba los de la unidad con cantidad en bultos.
  const bultosVacio = aceiteD.filter((d) => n(d.cantidad) === 0);
  igual("Aceite: el renglón de bultos vacío lleva precio y costo del bulto de 15", bultosVacio.map((d) => [n(d.precio), n(d.precioCosto)]), [[56500.05, 56500.05]]);
  igual("Aceite: ganancia cero (antes, 31.640,03)", suma(aceiteD, "ganancia"), 0);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Bulto completo y renglón mixto");
  // ═════════════════════════════════════════════════════════════════════════
  const aguaD = deProducto(despues, agua);
  igual("Agua: bultos y sueltas a 1000 por unidad", costosPorUnidad(aguaD), [1000]);
  igual("Agua: 2 bultos de 6 más 3 sueltas son 15 unidades", suma(aguaD, "cantidadStock"), 15);
  igual("Agua: ganancia cero", suma(aguaD, "ganancia"), 0);
  igual("Agua: costo total 15.000", r2(aguaD.reduce((a, d) => a + n(d.precioCosto) * n(d.cantidad), 0)), 15000);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Kilo y pieza");
  // ═════════════════════════════════════════════════════════════════════════
  const quesoD = deProducto(despues, queso);
  igual("Queso: 6500 el kilo, ganancia cero", [quesoD.map((d) => n(d.precioCosto)), suma(quesoD, "ganancia")], [[6500], 0]);
  const salameD = deProducto(despues, salame);
  igual("Salame: 12000 la pieza, ganancia cero", [salameD.map((d) => n(d.precioCosto)), suma(salameD, "ganancia")], [[12000], 0]);
  const cifD = deProducto(despues, cif);
  igual("CIF (el del faltante): 4 recibidas a 1832,67, ganancia cero", [suma(cifD, "cantidadStock"), cifD.map((d) => n(d.precioCosto)), suma(cifD, "ganancia")], [4, [1832.67], 0]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La cabecera de la venta interna");
  // ═════════════════════════════════════════════════════════════════════════
  const cab = await c.venta.findUnique({ where: { id: ventaInterna.id }, select: { costoTotal: true, gananciaBruta: true, total: true } });
  igual("ganancia bruta cero", n(cab.gananciaBruta), 0);
  igual("costo total igual al total cobrado", n(cab.costoTotal), n(cab.total));
  igual("y la suma de los renglones da cero de ganancia", suma(despues, "ganancia"), 0);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("Venta comercial con margen: no pasa por la recepción");
  // ═════════════════════════════════════════════════════════════════════════
  const comercial = await vender("comercial", [
    linea(coca, "COCA COLA 1,5 L", 4500, 4, 3750, "UNIDAD_REMANENTE", null),
    linea(aceite, "ACEITE COCINERO 900 ML X15", 67800, 1, 56500, "NORMAL", null),
  ], null);
  requerir("la venta comercial se registra", comercial.status === 200 && comercial.ok === true, json(comercial).slice(0, 400));
  const ventaComercial = await c.venta.findFirst({ where: { localId: dep.id, clienteId: null }, orderBy: { id: "desc" }, select: { id: true } });
  igual("no tiene transferencia", await c.transferencia.count({ where: { ventaId: ventaComercial.id } }), 0);
  const com = await detallesDe(ventaComercial.id);
  igual("Coca suelta: costo 3750 por unidad, ganancia 750 × 4", [deProducto(com, coca).map(costoPorUnidadDeStock), suma(deProducto(com, coca), "ganancia")], [[3750], 3000]);
  igual("Aceite en bulto: costo 3766,67 por unidad, ganancia 11.300", [deProducto(com, aceite).map(costoPorUnidadDeStock), suma(deProducto(com, aceite), "ganancia")], [[3766.67], 11300]);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("consultar_ventas pagina y filtra el detalle de la venta");
  // ═════════════════════════════════════════════════════════════════════════
  // La consulta de la ruta de detalle cambió (pide productoBaseId): se ejerce
  // acá contra Postgres, por la herramienta del chat como la llama un cliente.
  const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
  const consultarVentas = herramientasDeLaConexion({ puedeEscribir: false }).find((h) => h.nombre === "consultar_ventas");
  const comoChat = async (args) => {
    const r = await ejecutarHerramienta(consultarVentas, args, { usuario: await leerUsuario(c, uDep.id), clienteId: 1, origen: ORIGEN, db: c });
    return { error: r.isError === true, datos: JSON.parse(r.content?.[0]?.text ?? "null") };
  };
  const sinPaginar = await comoChat({ ventaId: ventaInterna.id, localId: dep.id });
  requerir("el detalle de siempre llega", !sinPaginar.error && Array.isArray(sinPaginar.datos?.venta?.detalles), json(sinPaginar).slice(0, 300));
  igual("sin paginar: todos los renglones, sin paginaDelDetalle", [sinPaginar.datos.venta.detalles.length, sinPaginar.datos.venta.paginaDelDetalle], [despues.length, undefined]);
  const delAceite = await comoChat({ ventaId: ventaInterna.id, localId: dep.id, productoId: aceite.baseId });
  igual("con productoId: solo los renglones del Aceite, con sus totales",
    [delAceite.datos.venta.detalles.map((d) => d.productoBaseId), delAceite.datos.venta.paginaDelDetalle?.totalRenglones, delAceite.datos.venta.paginaDelDetalle?.totalRenglonesDeLaVenta],
    [aceiteD.map(() => aceite.baseId), aceiteD.length, despues.length]);
  const pagina2 = await comoChat({ ventaId: ventaInterna.id, localId: dep.id, pagina: 2, tamanioPagina: 3 });
  igual("pagina 2 de a 3: los renglones 4 a 6", pagina2.datos.venta.detalles.map((d) => d.nombre), sinPaginar.datos.venta.detalles.slice(3, 6).map((d) => d.nombre));

  // ═════════════════════════════════════════════════════════════════════════
  seccion("La auditoría de solo lectura corre sobre esta base");
  // ═════════════════════════════════════════════════════════════════════════
  // Sus consultas se ejercen contra Postgres acá (regla 2: una consulta no se
  // prueba con candados). Con el arreglo no tiene que encontrar ningún renglón
  // con la firma de la causa; con la división vieja encuentra los de la Coca,
  // el Aceite y el Agua suelta, y esta sección se pone en rojo.
  const { execFileSync } = await import("node:child_process");
  const salida = execFileSync(process.execPath, ["--import", "./scripts/alias-loader.mjs", "scripts/auditoria/costo-doble-conversion.mjs", "--json"], {
    // Sin la marca del cargador de alias: la heredaría y no se registraría en
    // el hijo (`scripts/alias-loader.mjs`, al final), y los "@/…" no resolverían.
    env: { ...process.env, __ERPAZUL_ALIAS_LOADER__: "" }, encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const informe = JSON.parse(salida.slice(salida.indexOf("{")));
  console.log(`  · auditoría: ${json({ total: informe.total, interna: informe.interna, comercial: informe.comercial, firma: informe.conLaFirmaDeLaCausa, porUbicacion: informe.porUbicacion })}`);
  ok("recorre el depósito y cuadra con el detector", informe.porUbicacion.some((u) => u.ubicacion === dep.nombre) && informe.porUbicacion.every((u) => u.coincide), json(informe.porUbicacion));
  // Contra el cero vacío: sin días valorizados el detector no compara nada y
  // el cero de abajo no diría nada.
  igual("el día de la venta está valorizado en el depósito", informe.porUbicacion.find((u) => u.ubicacion === dep.nombre)?.alcance?.hasta != null, true);
  igual("ningún renglón con la firma de la doble conversión", informe.conLaFirmaDeLaCausa.renglones, 0);
  igual("ninguna venta interna marcada", informe.interna.renglones, 0);
} catch (e) {
  fallas.push(`[${seccionActual}] ${e?.stack || e}`);
  console.error(e);
} finally {
  await c.$disconnect().catch(() => {});
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
