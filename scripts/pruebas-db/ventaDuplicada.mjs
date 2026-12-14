// LA MISMA VENTA DOS VECES — contra PostgreSQL, por el handler real.
//
//   DATABASE_URL=postgresql://…/erpazul_al node --import ./scripts/alias-loader.mjs scripts/pruebas-db/ventaDuplicada.mjs
//
// El 2026-12-14 el depósito cobró dos veces el mismo carrito a Minimarket
// Unidas: tickets #1880 y #1881, transferencias #832 y #833, $1.839.206,87 cada
// una, 6,8 segundos de diferencia. El id del cobro se había perdido en el
// navegador y cada pedido llegó con uno distinto, así que la idempotencia por
// `clientTxnId` no podía reconocerlos.
//
// Acá se ejerce la barrera del servidor (lib/pos-ventas/ventaDuplicadaReciente.js)
// y lo que no tiene que tocar:
//
//   1. venta interna, dos ids distintos, en carrera FORZADA contra el candado
//      real del local → una venta y una transferencia, el otro 409;
//   2. lo mismo, uno después del otro, como pasó en producción;
//   3. el mismo id cinco veces a la vez → una venta, los demás "duplicada";
//   4. sin id → 400 y nada escrito;
//   5. fiado al mismo cliente dos veces → un solo débito en la cuenta corriente;
//   6. sin cliente, dos ventas iguales → las DOS se escriben (dos personas que
//      compran lo mismo);
//   7. al mismo cliente pero con otro carrito → se escribe.
//
// Cada caso se mide por la huella completa del depósito y del local destino:
// ventas, líneas, pagos, stock, transferencias y sus líneas, cuenta corriente.
//
// Base descartable, creada y borrada acá. Nivel ESCRITURA: host local y
// NODE_ENV distinto de production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const principal = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;
const { aplicarMigraciones } = await import("./lib/libroEnElTiempo.mjs");
const { crearProductoVendible } = await import("./fixturePos.mjs");
const { turnoOperativoDeSesion } = await import("./fixtureTurnoOperativo.mjs");
const { retenerCandadoDelLocal, esperarEnCandadoDelLocal } = await import("./carreraForzada.mjs");

const NOMBRE = "erpazul_venta_duplicada_prueba";
const urlPrueba = (() => {
  const u = new URL(process.env.DATABASE_URL);
  u.pathname = `/${NOMBRE}`;
  // Diez pedidos a la vez más el que retiene el candado no entran en el pool
  // por defecto de Prisma (núcleos × 2 + 1): vencían esperando una conexión
  // libre (P2028) sin llegar a la ruta, y la prueba medía el pool, no la ruta.
  u.searchParams.set("connection_limit", "40");
  u.searchParams.set("pool_timeout", "30");
  return u.toString();
})();

if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-venta-duplicada-0123456789abcdef";
const SECRETO = process.env.AUTH_SECRET;
const PERMISOS = ["pos.usar", "transferencias.crear", "transferencias.ver", "pos_transferencias.ver", "pos_transferencias.enviar"];

let firmarTokenOperador;
let OperadorCookie;
const sesionDe = (usuario, localId) =>
  jwt.sign({ id: usuario.id, nombre: usuario.nombre, email: usuario.email, localId, permisos: PERMISOS }, SECRETO, { expiresIn: "1h" });
const cookies = ({ sesion, operador = null }) =>
  [`erpazul_sesion=${sesion}`, operador ? `${OperadorCookie.nombre}=${operador}` : null].filter(Boolean).join("; ");
const pedido = (url, quien, cuerpo) => {
  const req = new Request(url, {
    method: "POST",
    headers: { cookie: cookies(quien), "content-type": "application/json" },
    body: JSON.stringify(cuerpo ?? {}),
  });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
};
const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 64 - t.length))}`); };
function ok(t, c, d = "") {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d || "falló"}`); console.log(`  ✗ ${t} — ${d || "falló"}`); }
}
const igual = (t, o, e) =>
  ok(t, JSON.stringify(o) === JSON.stringify(e), `esperado ${JSON.stringify(e)}, obtenido ${JSON.stringify(o)}`);

let c = null;
let codigo = 0;
try {
  await principal.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${NOMBRE}" WITH (FORCE)`);
  await principal.$executeRawUnsafe(`CREATE DATABASE "${NOMBRE}"`);
  const urlPsql = (() => {
    const u = new URL(urlPrueba);
    u.search = "";
    return u.toString();
  })();
  aplicarMigraciones(urlPsql);
  c = await crearClientePrisma({ nivel: ESCRITURA, url: urlPrueba });

  // ── Siembra: el depósito, Mini Unidas, y los clientes ─────────────────────
  const rol = await c.rol.create({ data: { nombre: "Depósito", permisos: PERMISOS } });
  const grupo = await c.grupo.create({ data: { nombre: "Venta duplicada" } });
  const depo = await c.local.create({ data: { nombre: "depo", es_deposito: true } });
  const mini = await c.local.create({ data: { nombre: "Mini unidas" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: depo.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: mini.id } });
  for (const l of [depo, mini]) {
    await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: true, allowNegativeStock: true } });
  }
  const cuenta = await c.usuario.create({
    data: { nombre: "Administrador", email: "admin@ci.local", passwordHash: "x", rolId: rol.id, localId: depo.id },
  });
  const op = await c.operadorLocal.create({ data: { nombre: "Ana", pinHash: "x", localId: depo.id } });

  // Un carrito de varias líneas, como el de producción (43), más chico.
  const productos = [];
  for (let i = 0; i < 6; i++) {
    productos.push(await crearProductoVendible(c, {
      grupoId: grupo.id, localId: depo.id, nombre: `Producto ${i + 1}`, precioVenta: 1000 + i * 250, precioCosto: 700 + i * 100, stock: 1000,
    }));
  }
  const miniUnidas = await c.cliente.create({
    data: { grupoId: grupo.id, localId: depo.id, nombre: "Minimarket unidas", localVinculadoId: mini.id },
  });
  const clienteFiado = await c.cliente.create({
    data: { grupoId: grupo.id, localId: depo.id, nombre: "Cliente con cuenta corriente" },
  });

  process.env.DATABASE_URL = urlPrueba;
  ({ firmarTokenOperador, OperadorCookie } = await import("../../lib/operador.js"));
  const quien = {
    sesion: sesionDe(cuenta, depo.id),
    operador: firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: depo.id }),
  };
  const rutaAbrir = await import("../../app/api/pos-ventas/turnos/abrir/route.js");
  const rutaCrearVenta = await import("../../app/api/pos-ventas/crear/route.js");
  const BASE = "http://ci/api";

  const turno = await leer(await rutaAbrir.POST(pedido(`${BASE}/pos-ventas/turnos/abrir`, quien, {
    montoInicial: 0, turnoOperativoId: await turnoOperativoDeSesion(c, quien),
  })));
  if (!turno.ok) throw new Error(`no abrió el turno: ${JSON.stringify(turno)}`);
  const turnoId = turno.turno?.id ?? turno.id;

  const linea = (p, i, cantidad) => ({
    productoBaseId: p.baseId, nombre: `Producto ${i + 1}`, precio: 1000 + i * 250, cantidad, precioCosto: 700 + i * 100,
    modoVentaLinea: "NORMAL", listaPrecioId: null, tipoPrecioAplicado: "PRECIO_VENTA", margenAplicado: null,
    esServicio: false, importeBaseServicio: null, subtotalFijado: null,
  });
  const carrito = (cantidades) => productos.map((p, i) => linea(p, i, cantidades[i] ?? 1)).filter((l) => l.cantidad > 0);
  const totalDe = (items) => items.reduce((a, i) => a + Math.round(i.precio * i.cantidad * 100), 0) / 100;

  let secuencia = 0;
  const idNuevo = () => `prueba-dup-${Date.now()}-${(secuencia += 1)}`;
  const cobrar = async ({ clientTxnId = idNuevo(), clienteId = null, items, medio = "EFECTIVO", sinId = false }) => {
    const total = totalDe(items);
    const cuerpo = {
      localId: depo.id, turnoId, clienteId, formaPago: medio, items, pagos: [{ medio, monto: total }],
      ...(sinId ? {} : { clientTxnId }),
    };
    return leer(await rutaCrearVenta.POST(pedido(`${BASE}/pos-ventas/crear`, quien, cuerpo)));
  };

  const huella = async () => ({
    ventas: await c.venta.count({ where: { localId: depo.id } }),
    detalles: await c.ventaDetalle.count({ where: { venta: { localId: depo.id } } }),
    pagos: await c.ventaPago.count({ where: { venta: { localId: depo.id } } }),
    stock: (await c.stockLocal.findMany({ where: { localId: depo.id }, orderBy: { productoId: "asc" }, select: { cantidad: true } }))
      .map((s) => Number(s.cantidad)),
    transferencias: await c.transferencia.count({ where: { origenId: depo.id } }),
    lineasTransferidas: await c.transferenciaDetalle.count({ where: { transferencia: { origenId: depo.id } } }),
    movimientosCuenta: await c.movimientoCuenta.count({ where: { localId: depo.id } }),
  });
  const delta = (antes, despues) => Object.fromEntries(Object.keys(antes).map((k) => [
    k,
    Array.isArray(antes[k]) ? antes[k].map((v, i) => Math.round((despues[k][i] - v) * 1000) / 1000) : despues[k] - antes[k],
  ]));
  const N = productos.length;
  const consumo = (cantidades) => productos.map((_, i) => -(cantidades[i] ?? 1));

  // ── 1. El caso de producción, en carrera forzada ───────────────────────────
  seccion("1. venta interna, dos ids distintos, a la vez");
  {
    const items = carrito([1, 2, 3, 1, 2, 1]);
    const antes = await huella();
    const candado = await retenerCandadoDelLocal(c, depo.id);
    let pedidos = [];
    let esperando = 0;
    try {
      pedidos = [cobrar({ clienteId: miniUnidas.id, items }), cobrar({ clienteId: miniUnidas.id, items })];
      esperando = await esperarEnCandadoDelLocal(c, depo.id, 2);
    } finally {
      await candado.soltar();
    }
    ok("los dos pedidos llegaron a esperar el candado del local (la carrera ocurrió)", esperando >= 2, `esperando=${esperando}`);
    const r = await Promise.all(pedidos);
    const escritas = r.filter((x) => x.ok && !x.isDuplicate);
    const frenadas = r.filter((x) => x.status === 409 && x.code === "VENTA_DUPLICADA_RECIENTE");
    igual("una sola se escribe", escritas.length, 1);
    igual("la otra se frena con VENTA_DUPLICADA_RECIENTE", frenadas.length, 1);
    ok("el rechazo nombra la venta que ya estaba", frenadas[0]?.ventaExistente?.numero === escritas[0]?.numero,
      JSON.stringify(frenadas[0]?.ventaExistente));
    igual("huella: UNA venta, UNA transferencia, el stock movido una vez", delta(antes, await huella()), {
      ventas: 1, detalles: N, pagos: 1, stock: consumo([1, 2, 3, 1, 2, 1]), transferencias: 1, lineasTransferidas: N, movimientosCuenta: 0,
    });
  }

  // ── 2. Como pasó: uno después del otro, segundos más tarde ─────────────────
  seccion("2. venta interna, dos ids distintos, uno detrás del otro");
  {
    const items = carrito([2, 2, 2, 2, 2, 2]);
    const antes = await huella();
    const primera = await cobrar({ clienteId: miniUnidas.id, items });
    const segunda = await cobrar({ clienteId: miniUnidas.id, items });
    ok("la primera se escribe", primera.ok && !primera.isDuplicate, JSON.stringify(primera));
    igual("la segunda: 409 VENTA_DUPLICADA_RECIENTE", [segunda.status, segunda.code], [409, "VENTA_DUPLICADA_RECIENTE"]);
    igual("huella: una venta y una transferencia", delta(antes, await huella()), {
      ventas: 1, detalles: N, pagos: 1, stock: consumo([2, 2, 2, 2, 2, 2]), transferencias: 1, lineasTransferidas: N, movimientosCuenta: 0,
    });
  }

  // ── 3. El mismo id, cinco veces a la vez ───────────────────────────────────
  seccion("3. el mismo id cinco veces a la vez");
  {
    const items = carrito([3, 0, 0, 0, 0, 1]);
    const id = idNuevo();
    const antes = await huella();
    const candado = await retenerCandadoDelLocal(c, depo.id);
    let pedidos = [];
    try {
      pedidos = Array.from({ length: 5 }, () => cobrar({ clientTxnId: id, clienteId: miniUnidas.id, items }));
      await esperarEnCandadoDelLocal(c, depo.id, 5);
    } finally {
      await candado.soltar();
    }
    const r = await Promise.all(pedidos);
    igual("los cinco responden ok", r.map((x) => x.ok), [true, true, true, true, true]);
    igual("uno la crea, cuatro reciben la misma como duplicada", r.filter((x) => x.isDuplicate).length, 4);
    igual("todos dicen el mismo número", new Set(r.map((x) => x.numero)).size, 1);
    igual("huella: una venta y una transferencia", delta(antes, await huella()), {
      ventas: 1, detalles: 2, pagos: 1, stock: consumo([3, 0, 0, 0, 0, 1]), transferencias: 1, lineasTransferidas: 2, movimientosCuenta: 0,
    });
  }

  // ── 4. Sin id ──────────────────────────────────────────────────────────────
  seccion("4. sin id del cobro");
  {
    const antes = await huella();
    const r = await cobrar({ items: carrito([1, 1, 1, 1, 1, 1]), sinId: true });
    igual("400 ID_REQUERIDO", [r.status, r.code], [400, "ID_REQUERIDO"]);
    igual("no escribe nada", delta(antes, await huella()), {
      ventas: 0, detalles: 0, pagos: 0, stock: consumo([0, 0, 0, 0, 0, 0]), transferencias: 0, lineasTransferidas: 0, movimientosCuenta: 0,
    });
  }

  // ── 5. Fiado: la cuenta corriente se carga una vez ─────────────────────────
  seccion("5. fiado al mismo cliente, dos ids");
  {
    const items = carrito([1, 0, 1, 0, 1, 0]);
    const antes = await huella();
    const primera = await cobrar({ clienteId: clienteFiado.id, items, medio: "FIADO" });
    const segunda = await cobrar({ clienteId: clienteFiado.id, items, medio: "FIADO" });
    ok("la primera se escribe", primera.ok && !primera.isDuplicate, JSON.stringify(primera));
    igual("la segunda: 409 VENTA_DUPLICADA_RECIENTE", [segunda.status, segunda.code], [409, "VENTA_DUPLICADA_RECIENTE"]);
    igual("huella: una venta y UN débito en la cuenta corriente", delta(antes, await huella()), {
      ventas: 1, detalles: 3, pagos: 1, stock: consumo([1, 0, 1, 0, 1, 0]), transferencias: 0, lineasTransferidas: 0, movimientosCuenta: 1,
    });
  }

  // ── 6. Sin cliente: dos ventas iguales son dos ventas ──────────────────────
  seccion("6. sin cliente, dos ventas idénticas seguidas");
  {
    const items = carrito([0, 1, 0, 0, 0, 0]);
    const antes = await huella();
    const r1 = await cobrar({ items });
    const r2 = await cobrar({ items });
    igual("las dos se escriben", [r1.ok && !r1.isDuplicate, r2.ok && !r2.isDuplicate], [true, true]);
    igual("huella: dos ventas", delta(antes, await huella()).ventas, 2);
  }

  // ── 7. Mismo cliente, otro carrito ─────────────────────────────────────────
  seccion("7. mismo cliente, otro carrito");
  {
    const antes = await huella();
    const r = await cobrar({ clienteId: miniUnidas.id, items: carrito([1, 2, 3, 1, 2, 2]) });
    ok("se escribe (no es la gemela de la #1)", r.ok && !r.isDuplicate, JSON.stringify(r));
    igual("huella: una venta y una transferencia", [delta(antes, await huella()).ventas, delta(antes, await huella()).transferencias], [1, 1]);
  }

  // ── 8 a 12. COMO LO HACE EL NAVEGADOR ──────────────────────────────────────
  //
  // Hasta acá los ids los ponía la prueba. Desde acá salen del MISMO código que
  // usa la pantalla (lib/pos-ventas/intentoCobro.js): cada "pestaña" tiene su
  // memoria y su id de pestaña, y comparte con las otras el almacenamiento de
  // la caja, como localStorage. Se simula el peor caso de la pantalla: que el
  // freno síncrono del doble toque no alcance y TODOS los toques salgan.
  //
  // Cada escenario corre dos veces: con el cliente vinculado (venta interna,
  // con transferencia; además la frena el control de gemelas del servidor) y
  // SIN cliente, donde lo único que evita la segunda venta es el id.
  const IC = await import("../../lib/pos-ventas/intentoCobro.js");
  const SIMULTANEOS = 10;
  const CAJA = `posVentasCarritoEnCurso_v1:${depo.id}:${cuenta.id}:${op.id}`;
  const almacen = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
  };
  const pestana = (storage, id) => ({ storage, id, ref: null });
  // Lo que hace `ejecutarCobro` con el toque: todo lo síncrono antes del pedido.
  const tocarCobrar = (p, { clienteId, items, pierdeRespuesta = false }) => {
    const total = totalDe(items);
    const cuerpo = { localId: depo.id, turnoId, clienteId, formaPago: "EFECTIVO", items, pagos: [{ medio: "EFECTIVO", monto: total }] };
    const huellaCarrito = IC.huellaDeCarrito(cuerpo, op.id);
    const base = IC.intentoDeEstaPestana({ storage: p.storage, claveCaja: CAJA, pestana: p.id, memoria: p.ref, huellaCarrito });
    const intento = IC.intentoParaCobro(base, { huella: IC.huellaDeCobro(cuerpo, op.id), huellaCarrito });
    p.ref = intento;
    IC.guardarIntento(p.storage, CAJA, intento);
    return cobrar({ clientTxnId: intento.clientTxnId, clienteId, items }).then((r) => {
      // La respuesta se cortó en el camino: la pantalla no se enteró de nada.
      if (pierdeRespuesta) return r;
      if (r.ok) IC.anotarConfirmado(p.storage, CAJA, intento, p.id);
      if (r.ok) p.ref = null;
      return r;
    });
  };
  // Los toques salen mientras el candado del local está tomado: llegan todos
  // al servidor antes de que el primero termine (red lenta).
  const aLaVez = async (toques) => {
    const candado = await retenerCandadoDelLocal(c, depo.id);
    let pedidos = [];
    let esperando = 0;
    try {
      pedidos = toques.map((t) => t());
      esperando = await esperarEnCandadoDelLocal(c, depo.id, toques.length);
    } finally {
      await candado.soltar();
    }
    return { r: await Promise.all(pedidos), esperando };
  };
  const contar = async (antes) => {
    const d = delta(antes, await huella());
    return { ventas: d.ventas, transferencias: d.transferencias };
  };
  let carritoUnico = 0;
  // Un carrito distinto por escenario: con cliente, dos escenarios no son gemelos.
  const otroCarrito = () => {
    carritoUnico += 1;
    return carrito([carritoUnico + 3, 1, 0, 0, carritoUnico % 2, 2]);
  };
  const variantes = [
    { nombre: "con cliente vinculado", clienteId: () => miniUnidas.id, transferencia: 1 },
    { nombre: "sin cliente", clienteId: () => null, transferencia: 0 },
  ];

  for (const v of variantes) {
    seccion(`8. doble clic: ${SIMULTANEOS} toques en la misma pestaña, ${v.nombre}`);
    {
      const items = otroCarrito();
      const antes = await huella();
      const a = pestana(almacen(), "A");
      const { r, esperando } = await aLaVez(Array.from({ length: SIMULTANEOS }, () => () => tocarCobrar(a, { clienteId: v.clienteId(), items })));
      ok(`los ${SIMULTANEOS} llegaron juntos al servidor`, esperando >= SIMULTANEOS, `esperando=${esperando}`);
      igual("todos responden ok con el mismo número", [r.every((x) => x.ok), new Set(r.map((x) => x.numero)).size], [true, 1]);
      igual("una venta", await contar(antes), { ventas: 1, transferencias: v.transferencia });
    }

    seccion(`9. dos pestañas a la vez, ${SIMULTANEOS / 2} toques cada una, ${v.nombre}`);
    {
      const items = otroCarrito();
      const antes = await huella();
      const caja = almacen();
      const a = pestana(caja, "A");
      const b = pestana(caja, "B");
      // A toca primero; B toca mientras el pedido de A sigue en camino.
      const toques = Array.from({ length: SIMULTANEOS }, (_, i) => () => tocarCobrar(i % 2 ? b : a, { clienteId: v.clienteId(), items }));
      const { r, esperando } = await aLaVez(toques);
      ok(`los ${SIMULTANEOS} llegaron juntos al servidor`, esperando >= SIMULTANEOS, `esperando=${esperando}`);
      igual("todos responden ok con el mismo número", [r.every((x) => x.ok), new Set(r.map((x) => x.numero)).size], [true, 1]);
      igual("una venta", await contar(antes), { ventas: 1, transferencias: v.transferencia });
    }

    seccion(`10. red lenta: el primer toque no responde y se reintenta ${SIMULTANEOS - 1} veces, ${v.nombre}`);
    {
      const items = otroCarrito();
      const antes = await huella();
      const a = pestana(almacen(), "A");
      // Todos salen con el primero todavía sin respuesta, y a ninguno le llega
      // la suya. Después, ya con la red de vuelta, el cajero toca una vez más.
      const { r, esperando } = await aLaVez(Array.from({ length: SIMULTANEOS }, () => () =>
        tocarCobrar(a, { clienteId: v.clienteId(), items, pierdeRespuesta: true })));
      ok(`los ${SIMULTANEOS} llegaron juntos al servidor`, esperando >= SIMULTANEOS, `esperando=${esperando}`);
      const tarde = await tocarCobrar(a, { clienteId: v.clienteId(), items });
      igual("el reintento con la red de vuelta recibe la misma venta, como ya registrada",
        [tarde.ok, tarde.isDuplicate, tarde.numero], [true, true, r.find((x) => !x.isDuplicate)?.numero]);
      igual("una venta", await contar(antes), { ventas: 1, transferencias: v.transferencia });
    }

    seccion(`11. recarga a mitad del cobro: ${SIMULTANEOS - 1} toques desde la pantalla recargada, ${v.nombre}`);
    {
      const items = otroCarrito();
      const antes = await huella();
      const caja = almacen();
      const a = pestana(caja, "A");
      // La recarga pierde la memoria; conserva el almacenamiento de la caja y
      // el id de la pestaña (sessionStorage).
      const recargada = pestana(caja, "A");
      const toques = [() => tocarCobrar(a, { clienteId: v.clienteId(), items })];
      for (let i = 1; i < SIMULTANEOS; i++) toques.push(() => tocarCobrar(recargada, { clienteId: v.clienteId(), items }));
      const { r, esperando } = await aLaVez(toques);
      ok(`los ${SIMULTANEOS} llegaron juntos al servidor`, esperando >= SIMULTANEOS, `esperando=${esperando}`);
      igual("todos responden ok con el mismo número", [r.every((x) => x.ok), new Set(r.map((x) => x.numero)).size], [true, 1]);
      igual("una venta", await contar(antes), { ventas: 1, transferencias: v.transferencia });
    }

    seccion(`12. pestaña vieja: A ya cobró, la B toca ${SIMULTANEOS} veces el mismo carrito, ${v.nombre}`);
    {
      const items = otroCarrito();
      const antes = await huella();
      const caja = almacen();
      const a = pestana(caja, "A");
      const b = pestana(caja, "B");
      const primera = await tocarCobrar(a, { clienteId: v.clienteId(), items });
      ok("A cobra", primera.ok && !primera.isDuplicate, JSON.stringify(primera));
      const { r } = await aLaVez(Array.from({ length: SIMULTANEOS }, () => () => tocarCobrar(b, { clienteId: v.clienteId(), items })));
      igual("B recibe la venta de A, como ya registrada", [r.every((x) => x.ok && x.isDuplicate), new Set(r.map((x) => x.numero)).size, r[0].numero], [true, 1, primera.numero]);
      igual("una venta", await contar(antes), { ventas: 1, transferencias: v.transferencia });
      // Y A, con el cliente siguiente que lleva lo mismo, vende otra vez.
      if (v.clienteId() === null) {
        const siguiente = await tocarCobrar(a, { clienteId: null, items });
        ok("A: la venta siguiente con el mismo carrito es otra venta", siguiente.ok && !siguiente.isDuplicate, JSON.stringify(siguiente));
      }
    }
  }

  // ── 13 a 15. TRANSFERENCIAS ARMADAS A MANO ─────────────────────────────────
  //
  // El envío no tiene id de cobro: la llave es el pedido (`posId`), y la ruta
  // lo pasa de Borrador a Enviando con un update condicionado, bajo candado de
  // fila. Doble clic, dos pestañas, reintento y recarga son el mismo pedido
  // mandado otra vez.
  const rutaNueva = await import("../../app/api/pos-transferencias/nueva/route.js");
  const rutaAgregar = await import("../../app/api/pos-transferencias/agregarItem/route.js");
  const rutaEnviar = await import("../../app/api/pos-transferencias/enviar/route.js");
  const pedirGet = (url) => {
    const req = new Request(url, { method: "GET", headers: { cookie: cookies(quien) } });
    Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
    return req;
  };
  const abrirPantalla = async () => leer(await rutaNueva.GET(pedirGet(`${BASE}/pos-transferencias/nueva?destinoId=${mini.id}`)));
  const borradores = () => c.posTransferencia.count({ where: { origenId: depo.id, destinoId: mini.id, estado: { in: ["Borrador", "Preparando"] } } });

  seccion(`13. ${SIMULTANEOS} pestañas abren "Transferencia nueva" a la vez`);
  let posId = null;
  {
    const antes = await borradores();
    const r = await Promise.all(Array.from({ length: SIMULTANEOS }, () => abrirPantalla()));
    ok("todas abren", r.every((x) => x.ok), JSON.stringify(r.find((x) => !x.ok)));
    const ids = new Set(r.map((x) => x.item?.id));
    igual("todas trabajan sobre el MISMO borrador", ids.size, 1);
    igual("y hay un solo borrador", (await borradores()) - antes, 1);
    posId = [...ids][0];
  }

  seccion(`14. doble clic y dos pestañas: ${SIMULTANEOS} "Enviar" del mismo pedido a la vez`);
  {
    const agregado = await leer(await rutaAgregar.POST(pedido(`${BASE}/pos-transferencias/agregarItem`, quien, {
      posId, productoLocalId: productos[0].productoLocalId, cantidad: 4, tipo: "manual",
    })));
    ok("se arma el pedido", agregado.ok, JSON.stringify(agregado));
    const antes = await huella();
    const r = await Promise.all(Array.from({ length: SIMULTANEOS }, () =>
      rutaEnviar.POST(pedido(`${BASE}/pos-transferencias/enviar`, quien, { posId })).then(leer)));
    const salieron = r.filter((x) => x.ok);
    const yaEnviado = r.filter((x) => x.status === 409);
    igual(`sale uno, los otros ${SIMULTANEOS - 1} leen que ya se envió`, [salieron.length, yaEnviado.length], [1, SIMULTANEOS - 1]);
    const d = delta(antes, await huella());
    igual("una transferencia, el stock movido una vez", [d.transferencias, d.stock[0]], [1, -4]);
  }

  seccion("15. reintento con la respuesta perdida, y recarga después de enviar");
  {
    const antes = await huella();
    const reintento = await leer(await rutaEnviar.POST(pedido(`${BASE}/pos-transferencias/enviar`, quien, { posId })));
    igual("el reintento: 409, no sale otra", [reintento.status, reintento.ok], [409, false]);
    const recarga = await abrirPantalla();
    ok("la recarga abre un borrador NUEVO y vacío, no el enviado", recarga.ok && recarga.item?.id !== posId, JSON.stringify(recarga.item));
    const enviarVacio = await leer(await rutaEnviar.POST(pedido(`${BASE}/pos-transferencias/enviar`, quien, { posId: recarga.item?.id })));
    ok("y ese borrador vacío no se puede enviar", !enviarVacio.ok, JSON.stringify(enviarVacio));
    igual("ninguna transferencia más", delta(antes, await huella()).transferencias, 0);
  }
} catch (e) {
  codigo = 1;
  console.error(e);
} finally {
  await c?.$disconnect().catch(() => {});
  await principal.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${NOMBRE}" WITH (FORCE)`).catch(() => {});
  await principal.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
for (const f of fallas) console.log(`  ✗ ${f}`);
process.exit(codigo || (fallas.length ? 1 : 0));
