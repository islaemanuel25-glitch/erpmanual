// PRUEBAS DE BASE DEL FRENO DE COSTO AL RECIBIR UNA COMPRA.
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas-db/frenoDeCosto.mjs
//
// ── EL DEFECTO QUE ESTO HABRÍA ATRAPADO ───────────────────────────────────
//
// El cierre de `recibir/[id]` tiene tres defensas sobre el costo —la escala de
// `costoLineaAMaestro`, el freno por la variación del proveedor y la
// frontera— y las tres leen `base.precio_costo`. El `select` de la base nunca
// lo trajo: comparaban contra cero y no frenaban nunca. Los candados eran
// funciones puras con los números pasados a mano, más uno que leía el fuente y
// encontraba el texto `base?.precio_costo`: afirmaban la lectura, no que el
// campo llegara. Y la prueba de Finanzas cerraba con el costo de la línea
// igual al del catálogo, así que nunca hubo una diferencia que frenar.
//
// Acá cada caso tiene un costo maestro REAL distinto de cero, cierra por el
// handler de verdad y mira qué quedó escrito: el catálogo, el stock, el estado
// del pedido, la cuenta por pagar y el pago.
//
// La aceptación se ejerce por `aceptar-precio`, el mismo camino que usa la hoja
// de Corregir, con un comprobante de la forma que esa ruta exige.
//
// NO se corre contra producción: `clientePrisma.mjs` en nivel ESCRITURA exige
// host local y NODE_ENV distinto de production, y aborta con código 2 si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const prisma = await crearClientePrisma({ nivel: ESCRITURA });
const jwt = (await import("jsonwebtoken")).default;

const rutaRecibir = await import("../../app/api/compras-proveedor/recibir/[id]/route.js");
const rutaAceptar = await import("../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js");
const rutaConciliacion = await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js");
const { costosQueNoSeTocan } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { ESTADO_LINEA, costoPropioParaDecidir, estadoDeLinea, hayQueDecidirElPrecio } = await import(
  "../../lib/compras-proveedor/estadoDeLineaFacturada.js"
);
const { PERMISO_REGISTRAR_PAGOS } = await import("../../lib/finanzas/pagosProveedores.js");
const { totalDeLasFacturasDelCierre } = await import("../../lib/compras-proveedor/pagoDelCierre.js");
const { DECISION_DE_PRECIO, decisionVigente } = await import("../../lib/compras-proveedor/decisionDePrecio.js");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS — el formato que lee `contrapruebasRevision.mjs`.
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };

function ok(t, c, d = "falló") {
  if (c) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
const igual = (t, o, e) =>
  ok(t, JSON.stringify(o) === JSON.stringify(e), `esperado ${JSON.stringify(e)}, obtenido ${JSON.stringify(o)}`);

const SECRETO = process.env.AUTH_SECRET;
const PERMISOS = ["compras.ver", "compras.crear", "compras.recibir", PERMISO_REGISTRAR_PAGOS];

const conCuerpo = (url, sesion, cuerpo) =>
  new Request(url, {
    method: "POST",
    headers: { cookie: `erpazul_sesion=${sesion}`, "content-type": "application/json" },
    body: JSON.stringify(cuerpo),
  });
const leer = async (respuesta) => {
  const r = await respuesta;
  return { status: r.status, ...(await r.json().catch(() => ({}))) };
};

// ═══════════════════════════════════════════════════════════════════════════
// FIXTURES
// ═══════════════════════════════════════════════════════════════════════════

const marca = `ci-freno-${Date.now()}`;
const creado = { rolId: null, grupoId: null, locales: [], usuarios: [], proveedorId: null, bases: [], pedidoIds: [] };

async function montar() {
  const rol = await prisma.rol.create({ data: { nombre: `${marca}-rol`, permisos: PERMISOS } });
  creado.rolId = rol.id;
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo` } });
  creado.grupoId = grupo.id;
  const deposito = await prisma.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  creado.locales.push(deposito.id);
  await prisma.grupoDeposito.create({ data: { grupoId: grupo.id, localId: deposito.id } });
  const usuario = await prisma.usuario.create({
    data: { nombre: "CI Freno", email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: deposito.id },
  });
  creado.usuarios.push(usuario.id);
  const proveedor = await prisma.proveedor.create({ data: { nombre: `${marca}-proveedor` } });
  creado.proveedorId = proveedor.id;
  const sesion = jwt.sign(
    { id: usuario.id, nombre: "CI Freno", email: `${marca}@ci.local`, localId: deposito.id, permisos: PERMISOS },
    SECRETO,
    { expiresIn: "1h" }
  );
  return { grupo, deposito, proveedor, sesion };
}

async function desmontar() {
  if (creado.pedidoIds.length) {
    await prisma.pagoProveedor.deleteMany({ where: { cuenta: { pedidoProveedorId: { in: creado.pedidoIds } } } });
    await prisma.cuentaPorPagarProveedor.deleteMany({ where: { pedidoProveedorId: { in: creado.pedidoIds } } });
    await prisma.comprobanteLinea.deleteMany({ where: { comprobante: { pedidoId: { in: creado.pedidoIds } } } });
    await prisma.comprobanteProveedor.deleteMany({ where: { pedidoId: { in: creado.pedidoIds } } });
    await prisma.pedidoProveedor.deleteMany({ where: { id: { in: creado.pedidoIds } } });
  }
  if (creado.bases.length) {
    await prisma.decisionDePrecioProveedor.deleteMany({ where: { productoBaseId: { in: creado.bases } } });
    const pls = await prisma.productoLocal.findMany({ where: { baseId: { in: creado.bases } }, select: { id: true } });
    const ids = pls.map((p) => p.id);
    if (ids.length) await prisma.stockLocal.deleteMany({ where: { productoId: { in: ids } } });
    await prisma.productoLocal.deleteMany({ where: { baseId: { in: creado.bases } } });
    await prisma.productoBase.deleteMany({ where: { id: { in: creado.bases } } });
  }
  if (creado.proveedorId) await prisma.proveedor.deleteMany({ where: { id: creado.proveedorId } });
  if (creado.usuarios.length) await prisma.usuario.deleteMany({ where: { id: { in: creado.usuarios } } });
  if (creado.grupoId) await prisma.grupoDeposito.deleteMany({ where: { grupoId: creado.grupoId } });
  if (creado.locales.length) await prisma.local.deleteMany({ where: { id: { in: creado.locales } } });
  if (creado.grupoId) await prisma.grupo.deleteMany({ where: { id: creado.grupoId } });
  if (creado.rolId) await prisma.rol.deleteMany({ where: { id: creado.rolId } });
}

// ═══════════════════════════════════════════════════════════════════════════
// AYUDAS
// ═══════════════════════════════════════════════════════════════════════════

const UNIDAD = { unidad_medida: "unidad", modoCompraProveedor: "BULTO" };
const PACK12 = { unidad_medida: "pack", factor_pack: 12, modoCompraProveedor: "BULTO" };
const PACK30 = { unidad_medida: "pack", factor_pack: 30, modoCompraProveedor: "BULTO" };
const PESO = { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.5, modoVentaDeposito: "PESO" };
const PIEZA = { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.7, modoVentaDeposito: "PIEZA" };

/**
 * Un producto con su costo maestro, y un pedido ENVIADO con una línea.
 * El producto es del proveedor —`proveedor_id`— como lo exige el motor de la
 * hoja de Corregir para vincular el renglón.
 */
async function pedidoCon(f, { nombre, base, catalogo, linea }) {
  const b = await prisma.productoBase.create({
    data: {
      grupoId: f.grupo.id,
      nombre: `${marca}-${nombre}`,
      precio_costo: catalogo,
      precio_venta: catalogo * 2,
      proveedor_id: f.proveedor.id,
      ...base,
    },
  });
  creado.bases.push(b.id);
  const pl = await prisma.productoLocal.create({
    data: { localId: f.deposito.id, baseId: b.id, precio_costo: catalogo, precio_venta: catalogo * 2 },
  });
  const p = await prisma.pedidoProveedor.create({
    data: {
      grupoId: f.grupo.id,
      depositoId: f.deposito.id,
      creadoEnLocalId: f.deposito.id,
      proveedorId: f.proveedor.id,
      estado: "ENVIADO",
      detalles: {
        create: [{ productoLocalId: pl.id, cantidad: linea.cantidad, unidad: linea.unidad, precioCosto: linea.precioCosto }],
      },
    },
    include: { detalles: { select: { id: true } } },
  });
  creado.pedidoIds.push(p.id);
  return { pedidoId: p.id, detId: p.detalles[0].id, baseId: b.id, plId: pl.id, cantidad: linea.cantidad };
}

/**
 * Cierra por el handler real. Por defecto como la pantalla: sin
 * `costosAceptados`, sin `fronteraCostoActiva`, con la deuda confirmada a mano
 * y un pago por transferencia, para que un rollback tenga también un pago que
 * no debe quedar.
 */
async function cerrar(f, p, extra = {}) {
  // ── EL TOTAL ESCRITO, SOLO CUANDO LA PANTALLA LO PIDE ─────────────────
  //
  // Como `HojaCerrarRecepcion`: con los totales de cada papel que da la
  // conciliación real, el total escrito viaja solo si las facturas no lo traen
  // (`pideTotal`). Antes viajaba siempre "1000", y desde que un papel sin total
  // paga la suma de sus productos (2026-10-26) y el cierre recalcula el
  // veredicto del papel (2026-11-25), cada caso con papel frenaba con "el total
  // a pagar no coincide": la prueba mandaba un número que la pantalla nunca
  // habría mandado.
  const totales = (await gruposDeLaConciliacion(f, p)).map((g) => g?.comprobante?.totalAPagar ?? null);
  const pideTotal = !totalDeLasFacturasDelCierre(totales).completo;
  return leer(
    rutaRecibir.POST(
      conCuerpo(`http://ci/api/compras-proveedor/recibir/${p.pedidoId}`, f.sesion, {
        recibidos: { [p.detId]: p.cantidad },
        pagoAlProveedor: {
          estado: "PAGADA",
          totalAPagar: pideTotal ? "1000" : undefined,
          totalConfirmado: pideTotal ? true : undefined,
          pago: { medio: "TRANSFERENCIA", localOrigenId: f.deposito.id },
        },
        ...(typeof extra === "function" ? extra(p.detId) : extra),
      }),
      { params: Promise.resolve({ id: String(p.pedidoId) }) }
    )
  );
}

/** Todo lo que un cierre escribe, para comparar antes y después. */
async function foto(f, p) {
  const [base, pedido, cuentas, pagos, stock] = await Promise.all([
    prisma.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true } }),
    prisma.pedidoProveedor.findUnique({ where: { id: p.pedidoId }, select: { estado: true } }),
    prisma.cuentaPorPagarProveedor.count({ where: { pedidoProveedorId: p.pedidoId } }),
    prisma.pagoProveedor.count({ where: { cuenta: { pedidoProveedorId: p.pedidoId } } }),
    prisma.stockLocal.findUnique({
      where: { localId_productoId: { localId: f.deposito.id, productoId: p.plId } },
      select: { cantidad: true },
    }),
  ]);
  return {
    costo: Number(base.precio_costo),
    estado: pedido.estado,
    cuentas,
    pagos,
    stock: Number(stock?.cantidad ?? 0),
  };
}

/** K. Un 409 del freno no deja NADA: la misma foto de antes. */
async function frenaSinDejarNada(f, p, titulo, extra) {
  const antes = await foto(f, p);
  const r = await cerrar(f, p, extra);
  ok(`${titulo}: frena con 409`, r.status === 409, `${r.status} ${r.error || ""}`);
  ok(`${titulo}: el mensaje nombra el producto y dice qué hacer`, /Abrí Corregir/.test(r.error || ""), r.error);
  const despues = await foto(f, p);
  igual(`${titulo}: nada persiste (costo, ENVIADO, stock, sin cuenta, sin pago)`, despues, {
    ...antes,
    estado: "ENVIADO",
    cuentas: 0,
    pagos: 0,
  });
  return r;
}

/**
 * CON PAPEL Y SIN UNA ACEPTACIÓN VIGENTE, EL CIERRE CIERRA Y NO TOCA EL COSTO.
 *
 * Desde 2026-11-07 (`298011f8`) el costo que escribe un cierre con factura es
 * el que alguien aceptó para ESE precio y ESE catálogo
 * (`costoMaestroDeLaLectura`: "sin aceptación no se escribe nada"), y desde
 * 2026-11-27 (`d25a277a`) subir o bajar al recibir nunca queda bloqueado. Una
 * aceptación vieja ya no frena con 409: la mercadería entra, se debe y se paga,
 * y el costo maestro queda exactamente donde estaba. Es lo que el freno
 * defendía —que no se escriba un costo que nadie aceptó—, afirmado sobre el
 * contrato de hoy.
 */
async function cierraSinTocarElCosto(f, p, titulo, extra) {
  const antes = await foto(f, p);
  const r = await cerrar(f, p, extra);
  ok(`${titulo}: cierra`, r.status === 200 && r.ok, `${r.status} ${r.error || ""}`);
  const despues = await foto(f, p);
  igual(`${titulo}: el costo maestro NO se toca (${antes.costo})`, despues.costo, antes.costo);
  igual(`${titulo}: RECIBIDO, una cuenta y un pago`, [despues.estado, despues.cuentas, despues.pagos], ["RECIBIDO", 1, 1]);
  ok(`${titulo}: el stock se movió`, despues.stock > antes.stock, `${antes.stock} → ${despues.stock}`);
  return { r, antes, despues };
}

/** Cierra bien, y devuelve lo que quedó. */
async function cierraYEscribe(f, p, titulo, costoEsperado, extra) {
  const antes = await foto(f, p);
  const r = await cerrar(f, p, extra);
  ok(`${titulo}: cierra`, r.status === 200 && r.ok, `${r.status} ${r.error || ""}`);
  const despues = await foto(f, p);
  igual(`${titulo}: el costo maestro queda en ${costoEsperado}`, despues.costo, costoEsperado);
  igual(`${titulo}: RECIBIDO, una cuenta y un pago`, [despues.estado, despues.cuentas, despues.pagos], ["RECIBIDO", 1, 1]);
  ok(`${titulo}: el stock se movió`, despues.stock > antes.stock, `${antes.stock} → ${despues.stock}`);
  return { r, antes, despues };
}

/**
 * El comprobante de un pedido, con un renglón vinculado a su línea, en la forma
 * que `aceptar-precio` exige: CARGADO, renglón con neto y subtotal impresos,
 * producto y línea del pedido resueltos. Sin total impreso, así la deuda del
 * cierre sigue siendo la que se confirma a mano.
 */
/**
 * El neto que da EXACTAMENTE $1.000 final por unidad en un renglón de 2.
 *
 * Era 826,45, elegido cuando el IVA se calculaba por unidad. Desde #153
 * (`7aa2eb82`) el costo se arma por renglón y recién después se divide —es lo
 * que da los nueve costos de DYSSA—: 2 × 826,45 = 1.652,90 + IVA 347,11 =
 * 2.000,01, o sea 1.000,005 por unidad y $1.000,01 escrito. Los casos que
 * afirman "papel = línea = 1.000" estaban probando un papel que ya no costaba
 * 1.000. Con 826,445: 1.652,89 + 347,11 = 2.000,00.
 */
const NETO_DE_MIL = 826.445;

async function papelCon(f, p, { cantidad, netoUnitario }) {
  // ── EL RENGLÓN, COMO LO GUARDA LA LECTURA INTERPRETADA (#165) ──────────
  //
  // Desde la segunda parte de #165 un renglón sin costo final no se costea:
  // es una lectura de antes y se pide volver a leerla. El costo final es el
  // que antes armaba la receta genérica —neto + 21 % de IVA, en centavos—,
  // así los números de cada caso quedan exactamente donde estaban.
  const subtotalCentavos = Math.round(cantidad * netoUnitario * 100);
  const costoFinalRenglon = (subtotalCentavos + Math.round(subtotalCentavos * 0.21)) / 100;
  const c = await prisma.comprobanteProveedor.create({
    data: {
      grupoId: f.grupo.id,
      proveedorId: f.proveedor.id,
      pedidoId: p.pedidoId,
      localOperativoId: f.deposito.id,
      estado: "CARGADO",
      totalLeido: null,
    },
  });
  const l = await prisma.comprobanteLinea.create({
    data: {
      comprobanteId: c.id,
      orden: 1,
      textoCrudo: `${marca} renglón`,
      cantidad,
      netoUnitario,
      subtotalImpreso: subtotalCentavos / 100,
      costoFinalRenglon,
      tipoRenglon: "MERCADERIA",
      productoLocalId: p.plId,
      pedidoDetalleId: p.detId,
    },
  });
  return l.id;
}

async function aceptarPrecio(f, p, lineaId, decision = DECISION_DE_PRECIO.ACEPTA_FACTURA) {
  return leer(
    rutaAceptar.POST(
      conCuerpo("http://ci/api/compras-proveedor/comprobantes/aceptar-precio", f.sesion, {
        lineaId,
        pedidoId: p.pedidoId,
        decision,
      })
    )
  );
}

/**
 * LO QUE LA PANTALLA MANDA EN `costosExcluidos`, armado igual que ella: pide la
 * conciliación a la ruta real, junta las filas de todos los papeles
 * (`grupos[].filas`) y las pasa por `costosQueNoSeTocan`. Así la fila que llega
 * a `decisionVigente` es la del endpoint, no una escrita a mano.
 */
async function excluidosDeLaPantalla(f, p) {
  return costosQueNoSeTocan(await filasDeLaPantalla(f, p));
}

/** Las filas del papel tal como las recibe la pantalla: `grupos[].filas`. */
async function filasDeLaPantalla(f, p) {
  return (await gruposDeLaConciliacion(f, p)).filter((g) => (g.filas || []).length > 0).flatMap((g) => g.filas);
}

/** Los grupos de la conciliación real, uno por papel, como los recibe la pantalla. */
async function gruposDeLaConciliacion(f, p) {
  const c = await leer(
    rutaConciliacion.GET(
      new Request(`http://ci/api/compras-proveedor/conciliacion/${p.pedidoId}`, {
        headers: { cookie: `erpazul_sesion=${f.sesion}` },
      }),
      { params: Promise.resolve({ pedidoId: String(p.pedidoId) }) }
    )
  );
  if (c.status !== 200) throw new Error(`la conciliación contestó ${c.status}: ${c.error}`);
  return c.grupos || [];
}

/** El catálogo se mueve DESPUÉS de armar el pedido, como lo haría una lista. */
async function moverCatalogo(p, costo) {
  await prisma.productoBase.update({ where: { id: p.baseId }, data: { precio_costo: costo } });
  await prisma.productoLocal.update({ where: { id: p.plId }, data: { precio_costo: costo } });
}

// ═══════════════════════════════════════════════════════════════════════════
// CASOS
// ═══════════════════════════════════════════════════════════════════════════

async function correr(f) {
  seccion("A. UNIDAD 1.000 → 30.000 sin aceptar");
  const a = await pedidoCon(f, { nombre: "A", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 30000 } });
  await frenaSinDejarNada(f, a, "A");

  seccion("B. UNIDAD 1.000 → 1.150 sin aceptar (fuera del 10 % por defecto)");
  const b = await pedidoCon(f, { nombre: "B", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1150 } });
  await frenaSinDejarNada(f, b, "B");

  seccion("C. 1.000 → 1.150 aceptado por la hoja de Corregir (aceptar-precio real)");
  const c = await pedidoCon(f, { nombre: "C", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  // Neto que, con el IVA 21 % al pie de la receta por defecto, da 1.150 final:
  // 950,41 × 1,21 = 1.149,9961, que a centavo es 1.150,00.
  const renglonC = await papelCon(f, c, { cantidad: 2, netoUnitario: 950.41 });
  const aceptado = await aceptarPrecio(f, c, renglonC);
  ok("C: aceptar-precio contesta 200", aceptado.status === 200 && aceptado.ok, `${aceptado.status} ${aceptado.error || ""}`);
  const persistido = await prisma.comprobanteLinea.findUnique({ where: { id: renglonC }, select: { costoFinalUnitario: true } });
  const lineaC = await prisma.pedidoProveedorDetalle.findUnique({ where: { id: c.detId }, select: { precioCosto: true } });
  igual(
    "C: quedó persistida la aceptación de 1.150, en el renglón y en la línea",
    [Number(persistido.costoFinalUnitario), Number(lineaC.precioCosto)],
    [1150, 1150]
  );
  const cierreC = await cierraYEscribe(f, c, "C", 1150);
  igualStock("C: el stock sumó 2 una sola vez", cierreC.despues.stock - cierreC.antes.stock, 2);

  seccion("C2. La aceptación es de ESE costo, no de cualquiera");
  const c2 = await pedidoCon(f, { nombre: "C2", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  const renglonC2 = await papelCon(f, c2, { cantidad: 2, netoUnitario: 950.41 });
  const aceptadoC2 = await aceptarPrecio(f, c2, renglonC2);
  ok("C2: aceptar-precio contesta 200", aceptadoC2.status === 200 && aceptadoC2.ok, `${aceptadoC2.status} ${aceptadoC2.error || ""}`);
  // Con papel, el costo que se escribe es el aceptado en el papel: un 30.000
  // que llegue en el cuerpo no se escribe nunca. Antes frenaba; desde
  // 2026-11-07 el papel manda y escribe lo aceptado.
  await cierraYEscribe(f, c2, "C2 aceptado 1.150 pero el cierre trae 30.000: escribe 1.150", 1150, (id) => ({ costos: { [id]: 30000 } }));

  seccion("D. UNIDAD 1.000 → 1.050, dentro de la variación");
  const d = await pedidoCon(f, { nombre: "D", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1050 } });
  await cierraYEscribe(f, d, "D", 1050);

  seccion("E. PACK x12: las dos puntas por bulto");
  const e1 = await pedidoCon(f, { nombre: "E1", base: PACK12, catalogo: 12000, linea: { cantidad: 2, unidad: "BULTO", precioCosto: 12600 } });
  await cierraYEscribe(f, e1, "E bulto 12.000 → 12.600", 12600);
  const e2 = await pedidoCon(f, { nombre: "E2", base: PACK12, catalogo: 12000, linea: { cantidad: 2, unidad: "BULTO", precioCosto: 120000 } });
  await frenaSinDejarNada(f, e2, "E bulto 12.000 → 120.000");
  const e3 = await pedidoCon(f, { nombre: "E3", base: PACK12, catalogo: 12000, linea: { cantidad: 2, unidad: "BULTO", precioCosto: 1000 } });
  const r3 = await frenaSinDejarNada(f, e3, "E precio de UNIDAD puesto en la línea de BULTO");
  ok("E: y lo llama error de escala", /veces, justo lo que trae el bulto/.test(r3.error || ""), r3.error);

  seccion("F. Hamburguesa x30: línea por UNIDAD con el costo del bulto");
  // El 242: la línea está en escala UNIDAD y su costo ya es el del bulto de
  // 30. Con el costo maestro a la vista, la conversión no lo multiplica.
  const f1 = await pedidoCon(f, { nombre: "F1", base: PACK30, catalogo: 61703, linea: { cantidad: 90, unidad: "UNIDAD", precioCosto: 61703 } });
  await cierraYEscribe(f, f1, "F costo del bulto en línea UNIDAD", 61703, (id) => ({ fisicas: { [id]: 90 } }));
  // Y la línea por UNIDAD con el costo unitario de verdad sí se multiplica.
  const f2 = await pedidoCon(f, { nombre: "F2", base: PACK30, catalogo: 61703, linea: { cantidad: 90, unidad: "UNIDAD", precioCosto: 2100 } });
  await cierraYEscribe(f, f2, "F costo unitario en línea UNIDAD", 63000, (id) => ({ fisicas: { [id]: 90 } }));

  seccion("F3. Regla única de unidades: $21.000 por UNIDAD contra el pack de 12 a $38.400");
  // Ni la unidad (+556 %) ni el bulto (−45 %). Desde 2026-11-07 (`555185a3`)
  // gana la menor diferencia: se lee como el bulto, −45 %, y eso pasa la
  // variación. Sin aceptar, frena; aceptado, escribe el bulto a 21.000.
  const f3 = await pedidoCon(f, { nombre: "F3", base: PACK12, catalogo: 38400, linea: { cantidad: 12, unidad: "UNIDAD", precioCosto: 21000 } });
  await frenaSinDejarNada(f, f3, "F3 baja de 45 % sin aceptar");
  // Y si alguien decide no tocar el costo, la mercadería entra igual.
  await cierraYEscribe(f, f3, "F3 dejado sin tocar", 38400, (id) => ({ costosExcluidos: [id] }));
  const f3b = await pedidoCon(f, { nombre: "F3b", base: PACK12, catalogo: 38400, linea: { cantidad: 12, unidad: "UNIDAD", precioCosto: 21000 } });
  await cierraYEscribe(f, f3b, "F3 aceptado: escribe el bulto a 21.000", 21000, (id) => ({ costosAceptados: [id] }));

  seccion("G. Fiambre por PESO: las dos puntas por kilo");
  const g1 = await pedidoCon(f, { nombre: "G1", base: PESO, catalogo: 5000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 5200 } });
  await cierraYEscribe(f, g1, "G 5.000/kg → 5.200/kg", 5200, (id) => ({ kgRecibidos: { [id]: 1.5 } }));
  const g2 = await pedidoCon(f, { nombre: "G2", base: PESO, catalogo: 5000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 150000 } });
  await frenaSinDejarNada(f, g2, "G 5.000/kg → 150.000/kg", (id) => ({ kgRecibidos: { [id]: 1.5 } }));

  seccion("H. Fiambre de PIEZA en el depósito: el costo sigue por kilo");
  const h1 = await pedidoCon(f, { nombre: "H1", base: PIEZA, catalogo: 5000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 5100 } });
  await cierraYEscribe(f, h1, "H 5.000/kg → 5.100/kg", 5100, (id) => ({ kgRecibidos: { [id]: 2.1 } }));
  const h2 = await pedidoCon(f, { nombre: "H2", base: PIEZA, catalogo: 5000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 50000 } });
  await frenaSinDejarNada(f, h2, "H 5.000/kg → 50.000/kg", (id) => ({ kgRecibidos: { [id]: 2.1 } }));

  seccion("I. Línea excluida: un salto grande no la frena y no se escribe");
  const i = await pedidoCon(f, { nombre: "I", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 30000 } });
  await cierraYEscribe(f, i, "I", 1000, (id) => ({ costosExcluidos: [id] }));

  seccion("J. Reintento después del cierre aceptado");
  const antesJ = await foto(f, c);
  const j = await cerrar(f, c, (id) => ({ costos: { [id]: 30000 } }));
  ok("J: contesta 200 y repetido", j.status === 200 && j.repetido === true, `${j.status} ${j.error || ""}`);
  igual("J: ni stock, ni cuenta, ni pago, ni costo cambian", await foto(f, c), antesJ);

  // ── "DEJAR EL QUE TENÍA", CON EL CATÁLOGO MOVIDO DESPUÉS DEL PEDIDO ─────
  //
  // La línea del pedido copió el catálogo a 1.000; después una lista lo subió
  // a 1.300. El papel trae otro precio y la hoja pregunta. Todo lo que el
  // cierre recibe en `costosExcluidos` sale de la conciliación real pasada por
  // `costosQueNoSeTocan`, como en la pantalla.

  seccion("L1. Dejar el que tenía: cierra sin tocar el catálogo");
  const l1 = await pedidoCon(f, { nombre: "L1", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(l1, 1300);
  const renglonL1 = await papelCon(f, l1, { cantidad: 2, netoUnitario: 950.41 }); // 1.150 final
  const dejaL1 = await aceptarPrecio(f, l1, renglonL1, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("L1: dejar el que tenía contesta 200", dejaL1.status === 200 && dejaL1.ok, `${dejaL1.status} ${dejaL1.error || ""}`);
  const excluidosL1 = await excluidosDeLaPantalla(f, l1);
  igual("L1: la pantalla excluye ESA línea del costo", excluidosL1, [l1.detId]);
  const cierreL1 = await cierraYEscribe(f, l1, "L1", 1300, { costosExcluidos: excluidosL1 });
  igualStock("L1: el stock sumó 2", cierreL1.despues.stock - cierreL1.antes.stock, 2);

  seccion("L2. Aceptar el precio nuevo: no se excluye y escribe lo aceptado");
  const l2 = await pedidoCon(f, { nombre: "L2", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(l2, 1300);
  // Un papel por encima del catálogo nuevo: una baja no se acepta de un clic.
  const renglonL2 = await papelCon(f, l2, { cantidad: 2, netoUnitario: 1157.02 });
  const aceptaL2 = await aceptarPrecio(f, l2, renglonL2, DECISION_DE_PRECIO.ACEPTA_FACTURA);
  ok("L2: aceptar contesta 200", aceptaL2.status === 200 && aceptaL2.ok, `${aceptaL2.status} ${aceptaL2.error || ""}`);
  const aceptadoL2 = Number(
    (await prisma.comprobanteLinea.findUnique({ where: { id: renglonL2 }, select: { costoFinalUnitario: true } }))
      .costoFinalUnitario
  );
  const excluidosL2 = await excluidosDeLaPantalla(f, l2);
  igual("L2: la pantalla NO la excluye", excluidosL2, []);
  await cierraYEscribe(f, l2, "L2", aceptadoL2, { costosExcluidos: excluidosL2 });

  seccion("L3. Un 'dejar el que tenía' viejo, sobre otros números, no excluye");
  // La decisión es una por producto y proveedor. Se toma sobre un papel de
  // 1.150; la compra nueva del MISMO producto trae 1.200. Con otros números la
  // decisión no está vigente y la línea vuelve a pasar por el freno.
  const l3a = await pedidoCon(f, { nombre: "L3", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(l3a, 1300);
  const renglonL3a = await papelCon(f, l3a, { cantidad: 2, netoUnitario: 950.41 });
  const dejaL3 = await aceptarPrecio(f, l3a, renglonL3a, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("L3: la decisión vieja quedó guardada", dejaL3.status === 200 && dejaL3.ok, `${dejaL3.status} ${dejaL3.error || ""}`);
  const l3 = {
    ...l3a,
    ...(await (async () => {
      const p = await prisma.pedidoProveedor.create({
        data: {
          grupoId: f.grupo.id,
          depositoId: f.deposito.id,
          creadoEnLocalId: f.deposito.id,
          proveedorId: f.proveedor.id,
          estado: "ENVIADO",
          detalles: { create: [{ productoLocalId: l3a.plId, cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 }] },
        },
        include: { detalles: { select: { id: true } } },
      });
      creado.pedidoIds.push(p.id);
      return { pedidoId: p.id, detId: p.detalles[0].id };
    })()),
  };
  await papelCon(f, l3, { cantidad: 2, netoUnitario: 991.74 }); // 1.200 final
  const decisionL3 = await prisma.decisionDePrecioProveedor.findFirst({
    where: { productoBaseId: l3.baseId },
    select: { decision: true },
  });
  igual("L3: la decisión del producto sigue siendo DEJA_EL_MIO", decisionL3?.decision, DECISION_DE_PRECIO.DEJA_EL_MIO);
  const excluidosL3 = await excluidosDeLaPantalla(f, l3);
  igual("L3: con otros números no está vigente y no se excluye", excluidosL3, []);
  await cierraSinTocarElCosto(f, l3, "L3", { costosExcluidos: excluidosL3 });

  seccion("L4. Dos líneas: una dejada, otra fuera de rango sin decidir");
  const l4a = await pedidoCon(f, { nombre: "L4a", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  const l4b = await pedidoCon(f, { nombre: "L4b", base: UNIDAD, catalogo: 1000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 1000 } });
  // Las dos líneas en UN pedido: se mueve la de B al pedido de A.
  await prisma.pedidoProveedorDetalle.update({ where: { id: l4b.detId }, data: { pedidoId: l4a.pedidoId } });
  const l4 = { ...l4a };
  await moverCatalogo(l4a, 1300);
  await moverCatalogo(l4b, 1300);
  const renglonL4a = await papelCon(f, l4a, { cantidad: 2, netoUnitario: 950.41 });
  await papelCon(f, { ...l4b, pedidoId: l4a.pedidoId }, { cantidad: 3, netoUnitario: 950.41 });
  const dejaL4 = await aceptarPrecio(f, l4a, renglonL4a, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("L4: A dejó el que tenía", dejaL4.status === 200 && dejaL4.ok, `${dejaL4.status} ${dejaL4.error || ""}`);
  const excluidosL4 = await excluidosDeLaPantalla(f, l4);
  igual("L4: se excluye A y solo A", excluidosL4, [l4a.detId]);
  const antesL4 = [await foto(f, l4a), await foto(f, { ...l4b, pedidoId: l4a.pedidoId })];
  const r4 = await cerrar(f, l4, {
    recibidos: { [l4a.detId]: 2, [l4b.detId]: 3 },
    costosExcluidos: excluidosL4,
  });
  // B sin decidir ya no frena (2026-11-27): entra sin escribir su costo.
  ok("L4: cierra", r4.status === 200 && r4.ok, `${r4.status} ${r4.error || ""}`);
  const despuesL4 = [await foto(f, l4a), await foto(f, { ...l4b, pedidoId: l4a.pedidoId })];
  igual("L4: ni A (dejada) ni B (sin decidir) tocan el catálogo", despuesL4.map((x) => x.costo), antesL4.map((x) => x.costo));
  igual("L4: RECIBIDO", despuesL4[0].estado, "RECIBIDO");
  igualStock("L4: A sumó 2", despuesL4[0].stock - antesL4[0].stock, 2);
  igualStock("L4: B sumó 3", despuesL4[1].stock - antesL4[1].stock, 3);

  // ── EL PAPEL COINCIDE CON LA LÍNEA, PERO EL CATÁLOGO SE MOVIÓ ──────────
  //
  // Pedido a 1.000, papel a 1.000, y después del pedido una lista subió el
  // catálogo a 1.300. El cierre compara la línea contra el catálogo y frena;
  // antes la hoja decía "sin diferencia" y no había dónde contestar. Todo lo
  // que se afirma de la hoja sale de las filas de la conciliación real.

  seccion("M-A. Papel = línea, catálogo movido: la hoja pregunta");
  const ma = await pedidoCon(f, { nombre: "MA", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(ma, 1300);
  await papelCon(f, ma, { cantidad: 2, netoUnitario: NETO_DE_MIL }); // 1.000 final
  const [filaMA] = await filasDeLaPantalla(f, ma);
  igual("M-A: el papel y la línea coinciden", [filaMA?.costoFactura, filaMA?.costoCatalogo], [1000, 1000]);
  ok("M-A: la fila viene marcada con el catálogo movido", filaMA?.catalogoMovido === true, JSON.stringify(filaMA?.catalogoMovido));
  ok("M-A: hay que decidir el precio", hayQueDecidirElPrecio(filaMA) === true);
  igual("M-A: no dice 'sin diferencia': queda con precio distinto", estadoDeLinea(filaMA), ESTADO_LINEA.PRECIO_DISTINTO);
  igual("M-A: el precio propio que muestra es el catálogo de hoy", costoPropioParaDecidir(filaMA), 1300);
  const excluidosMA = await excluidosDeLaPantalla(f, ma);
  igual("M-A: sin decidir no se excluye", excluidosMA, []);
  await cierraSinTocarElCosto(f, ma, "M-A", { costosExcluidos: excluidosMA });

  seccion("M-B. Dejar el que tenía: cierra sin escribir 1.000");
  const mb = await pedidoCon(f, { nombre: "MB", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(mb, 1300);
  const renglonMB = await papelCon(f, mb, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const aceptaMB = await aceptarPrecio(f, mb, renglonMB, DECISION_DE_PRECIO.ACEPTA_FACTURA);
  // Desde 2026-11-27 (`d25a277a`) una baja grande se puede aceptar; acá la
  // persona después cambia de idea y deja el suyo: manda la última decisión.
  ok("M-B: aceptar una baja de 23 % contesta 200", aceptaMB.status === 200 && aceptaMB.ok, `${aceptaMB.status} ${aceptaMB.error || ""}`);
  const dejaMB = await aceptarPrecio(f, mb, renglonMB, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("M-B: dejar el que tenía contesta 200", dejaMB.status === 200 && dejaMB.ok, `${dejaMB.status} ${dejaMB.error || ""}`);
  const [filaMB] = await filasDeLaPantalla(f, mb);
  ok("M-B: ya no hay que decidir", hayQueDecidirElPrecio(filaMB) === false);
  const excluidosMB = await excluidosDeLaPantalla(f, mb);
  igual("M-B: la pantalla excluye ESA línea", excluidosMB, [mb.detId]);
  const cierreMB = await cierraYEscribe(f, mb, "M-B", 1300, { costosExcluidos: excluidosMB });
  igualStock("M-B: el stock sumó 2", cierreMB.despues.stock - cierreMB.antes.stock, 2);
  const lineaMB = await prisma.pedidoProveedorDetalle.findUnique({ where: { id: mb.detId }, select: { precioCosto: true } });
  igual("M-B: la línea sigue en 1.000 y el catálogo no la tomó", [Number(lineaMB.precioCosto), cierreMB.despues.costo], [1000, 1300]);

  seccion("M-B2. Una baja grande aceptada se escribe");
  // La regla de 2026-11-27: la baja grande se avisa y se puede aceptar; el
  // cierre la escribe solo si alguien la aceptó (M-A es la misma sin aceptar).
  const mb2 = await pedidoCon(f, { nombre: "MB2", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(mb2, 1300);
  const renglonMB2 = await papelCon(f, mb2, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const aceptaMB2 = await aceptarPrecio(f, mb2, renglonMB2, DECISION_DE_PRECIO.ACEPTA_FACTURA);
  ok("M-B2: aceptar contesta 200", aceptaMB2.status === 200 && aceptaMB2.ok, `${aceptaMB2.status} ${aceptaMB2.error || ""}`);
  const [filaMB2] = await filasDeLaPantalla(f, mb2);
  ok("M-B2: la hoja ya no pregunta", hayQueDecidirElPrecio(filaMB2) === false);
  await cierraYEscribe(f, mb2, "M-B2", 1000, { costosExcluidos: await excluidosDeLaPantalla(f, mb2) });

  seccion("M-C. Aceptar la factura: escribe lo aceptado");
  // Catálogo movido hacia ABAJO: la factura sube 25 % sobre él y se puede
  // aceptar de un clic. Hacia arriba (M-B) la regla de siempre no deja.
  const mc = await pedidoCon(f, { nombre: "MC", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(mc, 800);
  const renglonMC = await papelCon(f, mc, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const [filaMC0] = await filasDeLaPantalla(f, mc);
  ok("M-C: antes de decidir, hay que decidir", hayQueDecidirElPrecio(filaMC0) === true);
  const aceptaMC = await aceptarPrecio(f, mc, renglonMC, DECISION_DE_PRECIO.ACEPTA_FACTURA);
  ok("M-C: aceptar contesta 200", aceptaMC.status === 200 && aceptaMC.ok, `${aceptaMC.status} ${aceptaMC.error || ""}`);
  const decisionMC = await prisma.decisionDePrecioProveedor.findFirst({
    where: { productoBaseId: mc.baseId },
    select: { decision: true, precioFacturado: true, precioPropio: true },
  });
  igual(
    "M-C: queda la decisión ACEPTA_FACTURA sobre 1.000 contra 1.000",
    [decisionMC?.decision, Number(decisionMC?.precioFacturado), Number(decisionMC?.precioPropio)],
    [DECISION_DE_PRECIO.ACEPTA_FACTURA, 1000, 1000]
  );
  const [filaMC] = await filasDeLaPantalla(f, mc);
  ok("M-C: la hoja ya no vuelve a preguntar", hayQueDecidirElPrecio(filaMC) === false);
  const excluidosMC = await excluidosDeLaPantalla(f, mc);
  igual("M-C: la pantalla NO la excluye", excluidosMC, []);
  const cierreMC = await cierraYEscribe(f, mc, "M-C", 1000, { costosExcluidos: excluidosMC });
  igualStock("M-C: el stock sumó 2", cierreMC.despues.stock - cierreMC.antes.stock, 2);

  seccion("M-D. Catálogo movido dentro de la variación: no se pregunta");
  const md = await pedidoCon(f, { nombre: "MD", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(md, 1050);
  await papelCon(f, md, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const [filaMD] = await filasDeLaPantalla(f, md);
  ok("M-D: la fila no viene marcada", filaMD?.catalogoMovido === false, JSON.stringify(filaMD?.catalogoMovido));
  ok("M-D: no hay que decidir", hayQueDecidirElPrecio(filaMD) === false);
  const decisionesMD = await prisma.decisionDePrecioProveedor.count({ where: { productoBaseId: md.baseId } });
  igual("M-D: no se creó ninguna decisión", decisionesMD, 0);
  // Una baja dentro de la variación es "dejar el tuyo" (2026-11-07,
  // `bajaQueDejaElTuyo`): entra sin pisar el 1.050.
  await cierraYEscribe(f, md, "M-D baja dentro de la variación: queda el tuyo", 1050, { costosExcluidos: await excluidosDeLaPantalla(f, md) });

  seccion("M-E. Una decisión vieja con otros precios no vale");
  // El mismo producto: primero se dejó el propio sobre un papel de 1.150.
  // La compra nueva trae papel 1.000 igual a la línea, con el catálogo en
  // 1.300. La decisión vieja no es de estos números.
  const mea = await pedidoCon(f, { nombre: "ME", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  const renglonMEa = await papelCon(f, mea, { cantidad: 2, netoUnitario: 950.41 }); // 1.150 final
  const dejaME = await aceptarPrecio(f, mea, renglonMEa, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("M-E: la decisión vieja quedó guardada", dejaME.status === 200 && dejaME.ok, `${dejaME.status} ${dejaME.error || ""}`);
  await moverCatalogo(mea, 1300);
  const pME = await prisma.pedidoProveedor.create({
    data: {
      grupoId: f.grupo.id,
      depositoId: f.deposito.id,
      creadoEnLocalId: f.deposito.id,
      proveedorId: f.proveedor.id,
      estado: "ENVIADO",
      detalles: { create: [{ productoLocalId: mea.plId, cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 }] },
    },
    include: { detalles: { select: { id: true } } },
  });
  creado.pedidoIds.push(pME.id);
  const me = { ...mea, pedidoId: pME.id, detId: pME.detalles[0].id };
  await papelCon(f, me, { cantidad: 2, netoUnitario: NETO_DE_MIL }); // 1.000 final
  const decisionME = await prisma.decisionDePrecioProveedor.findFirst({
    where: { productoBaseId: me.baseId },
    select: { decision: true, precioFacturado: true },
  });
  igual(
    "M-E: la decisión del producto es DEJA_EL_MIO sobre 1.150",
    [decisionME?.decision, Number(decisionME?.precioFacturado)],
    [DECISION_DE_PRECIO.DEJA_EL_MIO, 1150]
  );
  const [filaME] = await filasDeLaPantalla(f, me);
  ok("M-E: no está vigente: hay que decidir de nuevo", hayQueDecidirElPrecio(filaME) === true);
  const excluidosME = await excluidosDeLaPantalla(f, me);
  igual("M-E: no se excluye", excluidosME, []);
  await cierraSinTocarElCosto(f, me, "M-E", { costosExcluidos: excluidosME });

  // ── LA CARRERA: EL CATÁLOGO SE MUEVE ENTRE DECIDIR Y CERRAR ────────────
  //
  // La decisión guarda el catálogo que el servidor vio al tomarla. Si al
  // cerrar el catálogo ya es otro, la decisión no autoriza nada y la hoja
  // vuelve a preguntar contra el número de hoy.
  //
  // Los casos de aceptar parten del catálogo en 800: era porque una baja grande
  // no se aceptaba de un clic, cosa que cambió el 2026-11-27 (ver M-B2). Se
  // dejaron así porque lo que prueban es la carrera, no el signo.

  seccion("N1. Aceptar sin carrera: la decisión guarda el catálogo y vale");
  const n1 = await pedidoCon(f, { nombre: "N1", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n1, 800);
  const renglonN1 = await papelCon(f, n1, { cantidad: 2, netoUnitario: NETO_DE_MIL }); // 1.000 final
  const aceptaN1 = await aceptarPrecio(f, n1, renglonN1);
  ok("N1: aceptar contesta 200", aceptaN1.status === 200 && aceptaN1.ok, `${aceptaN1.status} ${aceptaN1.error || ""}`);
  igual("N1: la decisión guarda el catálogo observado, 800", (await decisionDe(n1))?.observado, 800);
  const [filaN1] = await filasDeLaPantalla(f, n1);
  ok("N1: vigente, la hoja no pregunta", hayQueDecidirElPrecio(filaN1) === false);
  await cierraYEscribe(f, n1, "N1", 1000, { costosExcluidos: await excluidosDeLaPantalla(f, n1) });

  seccion("N2. Aceptar con carrera: el catálogo pasa a 1.500 antes de cerrar");
  const n2 = await pedidoCon(f, { nombre: "N2", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n2, 800);
  const renglonN2 = await papelCon(f, n2, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const aceptaN2 = await aceptarPrecio(f, n2, renglonN2);
  ok("N2: aceptar contra 800 contesta 200", aceptaN2.status === 200 && aceptaN2.ok, `${aceptaN2.status} ${aceptaN2.error || ""}`);
  await moverCatalogo(n2, 1500);
  const [filaN2] = await filasDeLaPantalla(f, n2);
  ok("N2: la decisión ya no está vigente", decisionVigente(filaN2) === null);
  ok("N2: la hoja vuelve a preguntar", hayQueDecidirElPrecio(filaN2) === true);
  igual("N2: y muestra el catálogo de hoy", costoPropioParaDecidir(filaN2), 1500);
  const excluidosN2 = await excluidosDeLaPantalla(f, n2);
  igual("N2: no se excluye", excluidosN2, []);
  // Cerrar con la aceptación vieja frena y pide elegir de nuevo (2026-12-31):
  // hasta ese día entraba sin escribir el costo aceptado, y nadie se enteraba. En
  // un gemelo, así N2 sigue abierto para volver a decidir en N3.
  const n2x = await pedidoCon(f, { nombre: "N2x", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n2x, 800);
  const renglonN2x = await papelCon(f, n2x, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n2x, renglonN2x);
  await moverCatalogo(n2x, 1500);
  const frenoN2x = await frenaSinDejarNada(f, n2x, "N2 aceptación vieja", { costosExcluidos: await excluidosDeLaPantalla(f, n2x) });
  ok("N2: dice que se movió el costo y que hay que volver a elegir", /cambió después.*volvé a elegir/.test(frenoN2x.error || ""), frenoN2x.error);
  await aceptarPrecio(f, n2x, renglonN2x, DECISION_DE_PRECIO.DEJA_EL_MIO);
  await cierraYEscribe(f, n2x, "N2 elegido de nuevo", 1500, { costosExcluidos: await excluidosDeLaPantalla(f, n2x) });
  const antesN2x = await foto(f, n2x);
  const rN2x = await cerrar(f, n2x);
  ok("N2: el reintento contesta repetido", rN2x.status === 200 && rN2x.repetido === true, `${rN2x.status} ${rN2x.error || ""}`);
  igual("N2: y no cambia nada (el catálogo sigue en 1.500)", await foto(f, n2x), antesN2x);

  seccion("N3. Volver a decidir contra el catálogo nuevo");
  // Contra 1.500 aceptar 1.000 es una baja de 33 %: desde 2026-11-27 se puede
  // aceptar. La persona después deja el suyo y manda la última decisión.
  const reAceptaN2 = await aceptarPrecio(f, n2, renglonN2);
  ok("N3: aceptar contra 1.500 contesta 200", reAceptaN2.status === 200 && reAceptaN2.ok, `${reAceptaN2.status} ${reAceptaN2.error || ""}`);
  const dejaN2 = await aceptarPrecio(f, n2, renglonN2, DECISION_DE_PRECIO.DEJA_EL_MIO);
  ok("N3: dejar el que tenía contesta 200", dejaN2.status === 200 && dejaN2.ok, `${dejaN2.status} ${dejaN2.error || ""}`);
  igual("N3: la decisión nueva guarda 1.500", (await decisionDe(n2))?.observado, 1500);
  const [filaN3] = await filasDeLaPantalla(f, n2);
  ok("N3: ya no pregunta", hayQueDecidirElPrecio(filaN3) === false);
  const excluidosN3 = await excluidosDeLaPantalla(f, n2);
  igual("N3: se excluye esa línea", excluidosN3, [n2.detId]);
  const cierreN3 = await cierraYEscribe(f, n2, "N3", 1500, { costosExcluidos: excluidosN3 });
  igualStock("N3: el stock sumó 2", cierreN3.despues.stock - cierreN3.antes.stock, 2);

  // Y la otra salida: el catálogo se mueve poco, se vuelve a aceptar y se
  // escribe lo aceptado con la decisión nueva.
  const n3b = await pedidoCon(f, { nombre: "N3b", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n3b, 800);
  const renglonN3b = await papelCon(f, n3b, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n3b, renglonN3b);
  await moverCatalogo(n3b, 850);
  const [filaN3b] = await filasDeLaPantalla(f, n3b);
  ok("N3b: la hoja vuelve a preguntar", hayQueDecidirElPrecio(filaN3b) === true);
  const reAceptaN3b = await aceptarPrecio(f, n3b, renglonN3b);
  ok("N3b: volver a aceptar contesta 200", reAceptaN3b.status === 200 && reAceptaN3b.ok, `${reAceptaN3b.status} ${reAceptaN3b.error || ""}`);
  igual("N3b: la decisión nueva guarda 850", (await decisionDe(n3b))?.observado, 850);
  await cierraYEscribe(f, n3b, "N3b", 1000, { costosExcluidos: await excluidosDeLaPantalla(f, n3b) });

  seccion("N4. Dejar sin carrera: igual que siempre");
  const n4 = await pedidoCon(f, { nombre: "N4", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n4, 1300);
  const renglonN4 = await papelCon(f, n4, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n4, renglonN4, DECISION_DE_PRECIO.DEJA_EL_MIO);
  igual("N4: la decisión guarda 1.300", (await decisionDe(n4))?.observado, 1300);
  const excluidosN4 = await excluidosDeLaPantalla(f, n4);
  igual("N4: se excluye", excluidosN4, [n4.detId]);
  await cierraYEscribe(f, n4, "N4", 1300, { costosExcluidos: excluidosN4 });

  seccion("N5. Dejar con carrera: 1.300 → 1.500 vuelve a preguntar");
  const n5 = await pedidoCon(f, { nombre: "N5", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n5, 1300);
  const renglonN5 = await papelCon(f, n5, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n5, renglonN5, DECISION_DE_PRECIO.DEJA_EL_MIO);
  const excluidosViejosN5 = await excluidosDeLaPantalla(f, n5); // pantalla abierta antes del cambio
  await moverCatalogo(n5, 1500);
  const [filaN5] = await filasDeLaPantalla(f, n5);
  ok("N5: la decisión ya no está vigente", decisionVigente(filaN5) === null);
  ok("N5: la hoja vuelve a preguntar", hayQueDecidirElPrecio(filaN5) === true);
  igual("N5: mostrando 1.500", costoPropioParaDecidir(filaN5), 1500);
  const excluidosN5 = await excluidosDeLaPantalla(f, n5);
  igual("N5: recargada, la pantalla ya no la excluye", excluidosN5, []);
  await cierraSinTocarElCosto(f, n5, "N5", { costosExcluidos: excluidosN5 });
  // Una pantalla abierta ANTES del cambio todavía manda la exclusión vieja. El
  // servidor no puede distinguirla de una exclusión a mano, pero excluir no
  // escribe: el 1.500 queda intacto. En un gemelo, porque N5 ya cerró.
  igual("N5: la pantalla vieja mandaba la exclusión", excluidosViejosN5, [n5.detId]);
  const n5v = await pedidoCon(f, { nombre: "N5v", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n5v, 1300);
  const renglonN5v = await papelCon(f, n5v, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n5v, renglonN5v, DECISION_DE_PRECIO.DEJA_EL_MIO);
  const excluidosViejosN5v = await excluidosDeLaPantalla(f, n5v);
  await moverCatalogo(n5v, 1500);
  await cierraYEscribe(f, n5v, "N5 pantalla vieja: no pisa el catálogo", 1500, { costosExcluidos: excluidosViejosN5v });

  seccion("N6. Dos líneas: una decisión vigente, otra vieja");
  const n6a = await pedidoCon(f, { nombre: "N6a", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  const n6b = await pedidoCon(f, { nombre: "N6b", base: UNIDAD, catalogo: 1000, linea: { cantidad: 3, unidad: "UNIDAD", precioCosto: 1000 } });
  await prisma.pedidoProveedorDetalle.update({ where: { id: n6b.detId }, data: { pedidoId: n6a.pedidoId } });
  const n6bEnA = { ...n6b, pedidoId: n6a.pedidoId };
  await moverCatalogo(n6a, 1300);
  await moverCatalogo(n6b, 800);
  const renglonN6a = await papelCon(f, n6a, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  const renglonN6b = await papelCon(f, n6bEnA, { cantidad: 3, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n6a, renglonN6a, DECISION_DE_PRECIO.DEJA_EL_MIO);
  const aceptaN6b = await aceptarPrecio(f, n6bEnA, renglonN6b);
  ok("N6: B aceptada contra 800", aceptaN6b.status === 200 && aceptaN6b.ok, `${aceptaN6b.status} ${aceptaN6b.error || ""}`);
  await moverCatalogo(n6b, 1500);
  const excluidosN6 = await excluidosDeLaPantalla(f, n6a);
  igual("N6: se excluye A y solo A", excluidosN6, [n6a.detId]);
  const antesN6 = [await foto(f, n6a), await foto(f, n6bEnA)];
  const recibidosN6 = { [n6a.detId]: 2, [n6b.detId]: 3 };
  // La aceptación vieja de B frena la entrega entera (2026-12-31).
  const frenoN6 = await cerrar(f, n6a, { recibidos: recibidosN6, costosExcluidos: excluidosN6 });
  ok("N6: frena y nombra a B, no a A", frenoN6.status === 409 && /N6b/.test(frenoN6.error || "") && !/N6a/.test(frenoN6.error || ""), `${frenoN6.status} ${frenoN6.error || ""}`);
  igual("N6: y no entró nada", [await foto(f, n6a), await foto(f, n6bEnA)], antesN6);
  await aceptarPrecio(f, n6bEnA, renglonN6b, DECISION_DE_PRECIO.DEJA_EL_MIO);
  const r6 = await cerrar(f, n6a, { recibidos: recibidosN6, costosExcluidos: await excluidosDeLaPantalla(f, n6a) });
  ok("N6: elegido de nuevo, cierra", r6.status === 200 && r6.ok, `${r6.status} ${r6.error || ""}`);
  const despuesN6 = [await foto(f, n6a), await foto(f, n6bEnA)];
  igual("N6: catálogos intactos: A en 1.300 y B en 1.500, los dos dejados", despuesN6.map((x) => x.costo), [1300, 1500]);
  igual("N6: RECIBIDO", despuesN6[0].estado, "RECIBIDO");
  igualStock("N6: A sumó 2", despuesN6[0].stock - antesN6[0].stock, 2);
  igualStock("N6: B sumó 3", despuesN6[1].stock - antesN6[1].stock, 3);

  seccion("N7. Decisiones históricas con lo observado en NULL");
  // Son las anteriores a la columna: la migración no las rellena. La única
  // forma de tener una en esta base es la de producción —una fila vieja—, así
  // que se toma una decisión real y se le borra lo observado, como quedó toda
  // decisión previa a la migración.
  const n7 = await pedidoCon(f, { nombre: "N7", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n7, 800);
  const renglonN7 = await papelCon(f, n7, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n7, renglonN7);
  await prisma.decisionDePrecioProveedor.updateMany({ where: { productoBaseId: n7.baseId }, data: { costoMaestroObservado: null } });
  const [filaN7] = await filasDeLaPantalla(f, n7);
  ok("N7: una ACEPTA histórica no vale", decisionVigente(filaN7) === null);
  ok("N7: la hoja pregunta", hayQueDecidirElPrecio(filaN7) === true);
  igual("N7: la conciliación no la rellenó", (await decisionDe(n7))?.observado, null);
  // Cerrar con la histórica, en un gemelo: frena, porque lo aceptado no
  // entraría (2026-12-31), y tampoco la rellena. N7 sigue abierto para volver a aceptar.
  const n7h = await pedidoCon(f, { nombre: "N7h", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n7h, 800);
  const renglonN7h = await papelCon(f, n7h, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n7h, renglonN7h);
  await prisma.decisionDePrecioProveedor.updateMany({ where: { productoBaseId: n7h.baseId }, data: { costoMaestroObservado: null } });
  await frenaSinDejarNada(f, n7h, "N7 ACEPTA histórica");
  igual("N7: el cierre tampoco la rellenó", (await decisionDe(n7h))?.observado, null);
  const reAceptaN7 = await aceptarPrecio(f, n7, renglonN7);
  ok("N7: se vuelve a aceptar", reAceptaN7.status === 200 && reAceptaN7.ok, `${reAceptaN7.status} ${reAceptaN7.error || ""}`);
  igual("N7: ahora con lo observado", (await decisionDe(n7))?.observado, 800);
  await cierraYEscribe(f, n7, "N7 después de volver a aceptar", 1000, { costosExcluidos: await excluidosDeLaPantalla(f, n7) });

  const n7d = await pedidoCon(f, { nombre: "N7d", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n7d, 1300);
  const renglonN7d = await papelCon(f, n7d, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n7d, renglonN7d, DECISION_DE_PRECIO.DEJA_EL_MIO);
  await prisma.decisionDePrecioProveedor.updateMany({ where: { productoBaseId: n7d.baseId }, data: { costoMaestroObservado: null } });
  const excluidosN7d = await excluidosDeLaPantalla(f, n7d);
  igual("N7: una DEJA histórica no excluye", excluidosN7d, []);
  // Sin excluir, una DEJA histórica no autoriza escribir el 1.000 del papel:
  // en un gemelo, cierra y el 1.300 queda.
  const n7dh = await pedidoCon(f, { nombre: "N7dh", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n7dh, 1300);
  const renglonN7dh = await papelCon(f, n7dh, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n7dh, renglonN7dh, DECISION_DE_PRECIO.DEJA_EL_MIO);
  await prisma.decisionDePrecioProveedor.updateMany({ where: { productoBaseId: n7dh.baseId }, data: { costoMaestroObservado: null } });
  await cierraSinTocarElCosto(f, n7dh, "N7 DEJA histórica", { costosExcluidos: await excluidosDeLaPantalla(f, n7dh) });
  await aceptarPrecio(f, n7d, renglonN7d, DECISION_DE_PRECIO.DEJA_EL_MIO);
  igual("N7: confirmada de nuevo, se excluye", await excluidosDeLaPantalla(f, n7d), [n7d.detId]);
  await cierraYEscribe(f, n7d, "N7 DEJA confirmada de nuevo", 1300, { costosExcluidos: await excluidosDeLaPantalla(f, n7d) });

  seccion("N8. Reintento y dos cierres a la vez");
  const antesN8 = await foto(f, n1);
  const r8 = await cerrar(f, n1);
  ok("N8: el reintento de N1 contesta repetido", r8.status === 200 && r8.repetido === true, `${r8.status} ${r8.error || ""}`);
  igual("N8: sin cambios", await foto(f, n1), antesN8);
  const n8 = await pedidoCon(f, { nombre: "N8", base: UNIDAD, catalogo: 1000, linea: { cantidad: 2, unidad: "UNIDAD", precioCosto: 1000 } });
  await moverCatalogo(n8, 800);
  const renglonN8 = await papelCon(f, n8, { cantidad: 2, netoUnitario: NETO_DE_MIL });
  await aceptarPrecio(f, n8, renglonN8);
  const antesN8b = await foto(f, n8);
  const dos = await Promise.all([cerrar(f, n8), cerrar(f, n8)]);
  ok("N8: de dos cierres simultáneos, uno solo cierra de verdad", dos.filter((r) => r.status === 200 && !r.repetido).length === 1, JSON.stringify(dos.map((r) => [r.status, r.repetido ?? null, r.error ?? null])));
  const despuesN8 = await foto(f, n8);
  igualStock("N8: el stock sumó 2 una sola vez", despuesN8.stock - antesN8b.stock, 2);
  igual("N8: una cuenta y un pago", [despuesN8.cuentas, despuesN8.pagos, despuesN8.costo], [1, 1, 1000]);
}

/** Lo que quedó guardado de la decisión del producto, con lo observado en número o null. */
async function decisionDe(p) {
  const d = await prisma.decisionDePrecioProveedor.findFirst({
    where: { productoBaseId: p.baseId },
    select: { decision: true, costoMaestroObservado: true },
  });
  if (!d) return null;
  return { decision: d.decision, observado: d.costoMaestroObservado == null ? null : Number(d.costoMaestroObservado) };
}

/** El stock en milésimas, como el resto del repo. */
function igualStock(t, o, e) {
  const a = Math.round(Number(o) * 1000);
  const b = Math.round(Number(e) * 1000);
  ok(t, a === b, `esperado ${e}, obtenido ${o}`);
}

// ═══════════════════════════════════════════════════════════════════════════

let codigo = 0;
try {
  if (!SECRETO) { console.error("ABORTADO: falta AUTH_SECRET."); process.exit(2); }
  console.log("Montando fixtures…");
  await correr(await montar());
} catch (err) {
  fallas.push(`EXCEPCIÓN: ${err?.stack || err?.message || err}`);
  console.error(err);
} finally {
  await desmontar().catch((e) => console.error("Limpieza incompleta:", e.message));
  await prisma.$disconnect();
}

console.log(`\n${"═".repeat(72)}`);
console.log(`Afirmaciones que pasaron: ${pasadas}`);
console.log(`Afirmaciones que fallaron: ${fallas.length}`);
if (fallas.length > 0) {
  console.log("");
  for (const f of fallas) console.log(`  ✗ ${f}`);
  codigo = 1;
}
process.exit(codigo);
