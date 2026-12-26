// COMPRAS Y RECEPCIÓN DESDE EL CHAT, CONTRA POSTGRES (2026-12-10).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpComprasYRecepcion.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Las seis herramientas de `lib/mcp/herramientasCompras.js`, corridas por
// `ejecutarHerramienta` como el servidor MCP, con su esquema publicado:
//
//   A · editar_pedido_proveedor: agregar (bultos, kilos y piezas de fiambre),
//       quitar, cantidad y costo; antes y después con el total; previsualizar
//       no escribe; la Bitácora con la fila madre y las de las rutas colgando;
//       el confirmacionId es de un uso y atado al estado; no edita lo que la
//       pantalla no edita; permisos, otra ubicación y otra empresa.
//   B · cambiar_estado_pedido_proveedor y consultar_pedidos_proveedor:
//       confirmar, enviar (y enviar un borrador de una), lo que no se puede, la
//       lista paginada y filtrada y el detalle con lo recibido.
//   C · confirmar_recepcion: el costo por defecto (el mayor), masivo "papel"
//       (con una baja elegida) y "erp", por renglón pisando al masivo, un monto
//       a mano; la cantidad distinta del papel y del pedido; la diferencia
//       mayor a la variación normal marcada sin bloquear; el salto de 30 veces
//       frenado; stock, libro de costos, cuenta por pagar y pedido IGUALES a los
//       que deja la pantalla con los mismos datos (un gemelo confirmado por las
//       rutas de la pantalla); doble confirmación, duplicado y renglón sin
//       vínculo bloqueados; anular_recepcion la deshace entera; permisos, otra
//       ubicación y otra empresa; sesionPrueba y revertir_prueba_erp.
//   D · consultar_faltantes_proveedor: pendiente de recibir descontado,
//       redondeo a bulto, kilos y piezas, sin máximo, y sus renglones aceptados
//       por crear_pedido_proveedor tal cual.
//   E · consultar_cuenta_corriente_proveedor: los mismos números que Finanzas,
//       separada por local, sin las anuladas, con los pagos aplicados.
//
// La siembra va directo, como en `anularRecepcion.mjs`; cada OPERACIÓN va por
// su herramienta o por la ruta de la pantalla. NO se corre contra producción:
// `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV distinto de
// production.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-mcp-compras-recepcion-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia, seedAuditoria } = await import("../../lib/auditoria/contexto.js");
const prismaDeLaApp = (await import("../../lib/prisma.js")).default;
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario, ORIGEN_MCP } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { DECISION } = await import("../../lib/mcp/reversionDePrueba.js");
const { DECISION_DE_PRECIO } = await import("../../lib/compras-proveedor/decisionDePrecio.js");
const { recibidosDelCierre, sueltasDelCierre, kilosDelCierre, costosQueNoSeTocan } = await import("../../lib/compras-proveedor/cierreDeRecepcion.js");
const { registrarPagoProveedor } = await import("../../lib/finanzas/pagosProveedoresServer.js");
const { PERMISO_REGISTRAR_PAGOS, PERMISO_VER_FINANZAS } = await import("../../lib/finanzas/pagosProveedores.js");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
  conciliacion: await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js"),
  aceptar: await import("../../app/api/compras-proveedor/comprobantes/aceptar-precio/route.js"),
  editarItem: await import("../../app/api/compras-proveedor/editar-item/[id]/route.js"),
  cuentas: await import("../../app/api/finanzas/pagos-proveedores/route.js"),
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
const json = (x) => JSON.stringify(x);
const igual = (t, o, e) => ok(t, json(o) === json(e), `esperado ${json(e)}, obtenido ${json(o)}`);
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8110;
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));

/**
 * Como un cliente MCP: los argumentos se validan con el ESQUEMA PUBLICADO de la
 * herramienta (lo que un cliente ve en tools/list) antes de mandarlos, y una de
 * dos pasos sin confirmacionId se previsualiza con su previsualizar_<nombre>.
 */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const h = HERRAMIENTA[publicada];
  if (!h) throw new Error(`no hay herramienta ${publicada}`);
  // El de tools/list: `argumentosDe` le suma sesionPrueba a las que escriben.
  const esquema = (await import("zod")).z.object(argumentosDe(h)).strict();
  const valido = esquema.safeParse(args ?? {});
  if (!valido.success) return { error: true, esquema: true, texto: valido.error.message, datos: null };
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}
/** Previsualiza y aplica con el confirmacionId de la previsualización. */
async function enDos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}

/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto, auditoria = {} } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto) };
  if (cuerpo !== undefined) headers["content-type"] = "application/json";
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  }, auditoria);
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-mcp-compras-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  const localA = await c.local.create({ data: { nombre: `${marca}-localA`, tipo: "local" } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: localA.id } });
  // Otra empresa, con su propio depósito y su administrador.
  const grupo2 = await c.grupo.create({ data: { nombre: `${marca}-grupo2` } });
  const dep2 = await c.local.create({ data: { nombre: `${marca}-deposito2`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo2.id, localId: dep2.id } });
  for (const l of [dep, localA, dep2]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });

  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolSoloVer = await c.rol.create({ data: { nombre: `${marca}-ver`, permisos: ["compras.ver", "productos.ver", "finanzas.ver"] } });
  const rolRecibeSinCrear = await c.rol.create({ data: { nombre: `${marca}-recibe`, permisos: ["compras.ver", "compras.recibir", "productos.ver"] } });
  const rolEncargado = await c.rol.create({ data: { nombre: `${marca}-encargado`, permisos: ["compras.ver", "compras.crear", "compras.recibir", "productos.ver", PERMISO_REGISTRAR_PAGOS, PERMISO_VER_FINANZAS] } });
  const usuario = (nombre, rolId, localId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id, dep.id);
  const uA = await usuario("encargado-a", rolEncargado.id, localA.id);
  const uVer = await usuario("ver", rolSoloVer.id, dep.id);
  const uSinCrear = await usuario("sin-crear", rolRecibeSinCrear.id, dep.id);
  const uOtra = await usuario("otra-empresa", rolTodo.id, dep2.id);
  const enDep = { localId: dep.id, esDeposito: true };
  const enA = { localId: localA.id, esDeposito: false };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Distribuidora`, creadoEnLocalId: dep.id } });

  let nCodigo = 0;
  /**
   * Un producto del proveedor. `tipo`: "unidad", "pack" (bulto de 12),
   * "kg" (se compra por kilo) o "fiambre" (piezas de 3 kg, costo por kilo). El
   * costo de la ficha es el de UNA unidad (o un kilo). En cada ubicación, con
   * su stock y sus límites.
   */
  async function producto(nombre, { tipo = "unidad", costo = 1000, stock = 10, min = null, max = null, ubicaciones = [dep], codigo = true } = {}) {
    nCodigo += 1;
    const base = await c.productoBase.create({
      data: {
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: proveedor.id, nombre: `${nombre} ${marca}`,
        codigo_barra: codigo ? `79${String(Date.now()).slice(-8)}${String(nCodigo).padStart(3, "0")}` : null,
        unidad_medida: tipo === "pack" ? "pack" : tipo === "kg" || tipo === "fiambre" ? "kg" : "unidad",
        factor_pack: tipo === "pack" ? 12 : null,
        modoCompraProveedor: tipo === "fiambre" ? "UNIDAD" : "BULTO",
        pesoReferenciaKg: tipo === "fiambre" ? 3 : null,
        precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true,
      },
    });
    const pl = {};
    for (const l of ubicaciones) {
      const p = await c.productoLocal.create({ data: { localId: l.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
      await c.stockLocal.create({ data: { localId: l.id, productoId: p.id, cantidad: stock, stockMin: min, stockMax: max } });
      pl[l.id] = p.id;
    }
    return { baseId: base.id, codigo: base.codigo_barra, pl, tipo };
  }

  /** Un pedido de la ubicación dada, una línea por producto. */
  async function pedido(lineas, { estado = "ENVIADO", ubicacion = dep } = {}) {
    const p = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: ubicacion.id, proveedorId: proveedor.id, estado,
        detalles: { create: lineas.map((l) => ({ productoLocalId: l.p.pl[ubicacion.id], cantidad: l.cantidad, unidad: l.unidad ?? "UNIDAD", precioCosto: l.costo ?? null })) },
      },
      include: { detalles: { select: { id: true, cantidad: true }, orderBy: { id: "asc" } } },
    });
    return { id: p.id, ubicacion, detalles: p.detalles, productos: lineas.map((l) => l.p) };
  }

  let nPapel = 0;
  /**
   * El papel de una recepción, con cada renglón vinculado a su línea del
   * pedido (lo que deja preparar_recepcion_factura cuando todo machea): sin IVA
   * aparte, así el costo del papel es el precio del renglón.
   */
  async function papel(P, renglones) {
    nPapel += 1;
    const comp = await c.comprobanteProveedor.create({
      data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: P.id, localOperativoId: P.ubicacion.id, estado: "CARGADO", totalLeido: null, tipo: "X", numero: `${marca}-${nPapel}` },
    });
    for (const [i, r] of renglones.entries()) {
      const det = P.detalles[r.linea];
      await c.comprobanteLinea.create({
        data: {
          comprobanteId: comp.id, orden: i + 1, textoCrudo: `${marca} renglón ${i + 1}`, cantidad: r.cantidad, netoUnitario: r.precio,
          subtotalImpreso: r.cantidad * r.precio, costoFinalRenglon: r.cantidad * r.precio, tipoRenglon: "MERCADERIA",
          productoLocalId: P.productos[r.linea].pl[P.ubicacion.id], pedidoDetalleId: det.id,
        },
      });
    }
    return comp;
  }

  /** Lo que una recepción toca: stock, costo de la ficha y de la ubicación, y precio de venta. */
  async function foto(P) {
    const out = [];
    for (const p of P.productos) {
      const base = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true, precio_venta: true } });
      const pl = await c.productoLocal.findUnique({ where: { id: p.pl[P.ubicacion.id] }, select: { precio_costo: true, precio_venta: true } });
      const st = await c.stockLocal.findFirst({ where: { productoId: p.pl[P.ubicacion.id] }, select: { cantidad: true } });
      out.push({ costo: n(base.precio_costo), venta: n(base.precio_venta), costoUbicacion: n(pl.precio_costo), ventaUbicacion: n(pl.precio_venta), stock: n(st.cantidad) });
    }
    return out;
  }
  /** El pedido, sus líneas, la cuenta por pagar y el libro de costos de sus productos. */
  async function estado(P) {
    const p = await c.pedidoProveedor.findUnique({
      where: { id: P.id },
      select: { estado: true, detalles: { select: { cantidadRecibida: true, unidadesSueltas: true, stockIngresado: true, motivoPrincipal: true }, orderBy: { id: "asc" } } },
    });
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.id }, select: { total: true, anuladaEn: true, localGastoId: true } });
    const libro = [];
    for (const pr of P.productos) {
      const v = await c.costoBaseVersion.findMany({ where: { productoBaseId: pr.baseId }, select: { tipo: true, precioCosto: true }, orderBy: { version: "asc" } });
      libro.push(v.map((x) => [x.tipo, n(x.precioCosto)]));
    }
    return {
      estado: p.estado,
      lineas: p.detalles.map((d) => [n(d.cantidadRecibida), n(d.unidadesSueltas), n(d.stockIngresado), d.motivoPrincipal]),
      cuenta: cuenta ? { total: n(cuenta.total), anulada: cuenta.anuladaEn != null, local: cuenta.localGastoId } : null,
      libro,
    };
  }

  const editar = (quien, args) => enDos("editar_pedido_proveedor", quien, { localId: dep.id, ...args });
  const lineasDe = async (id) =>
    (await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: id }, select: { cantidad: true, unidad: true, precioCosto: true, producto: { select: { baseId: true } } }, orderBy: { id: "asc" } }))
      .map((d) => [d.producto.baseId, n(d.cantidad), d.unidad, n(d.precioCosto)])
      .sort((x, y) => x[0] - y[0]);

  ok("siembra lista", true);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · Editar un pedido en borrador");
  // ═════════════════════════════════════════════════════════════════════════
  const gaseosa = await producto("GASEOSA x12", { tipo: "pack", costo: 100 });
  const galletita = await producto("GALLETITA", { tipo: "unidad", costo: 500 });
  const papa = await producto("PAPA", { tipo: "kg", costo: 800 });
  const jamon = await producto("JAMON", { tipo: "fiambre", costo: 9000 });
  const PE = await pedido([{ p: gaseosa, cantidad: 2, unidad: "BULTO", costo: 1200 }, { p: galletita, cantidad: 5, unidad: "BULTO", costo: 500 }], { estado: "BORRADOR" });
  const antesE = await lineasDe(PE.id);
  const argsE = {
    pedido: PE.id,
    agregar: [{ productoId: papa.baseId, cantidad: 7 }, { productoId: jamon.baseId, cantidad: 2, precio: 9500 }],
    quitar: [galletita.baseId],
    cambiar: [{ productoId: gaseosa.baseId, cantidad: 3, precio: 1300 }],
    motivo: "Ajuste del pedido",
  };
  const bitacoraAntes = await c.auditoriaBitacora.count();
  const vistaE = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, ...argsE });
  requerir("previsualiza con confirmacionId", !vistaE.error && typeof vistaE.datos?.confirmacionId === "string", vistaE.texto);
  {
    const d = vistaE.datos;
    const por = Object.fromEntries(d.renglones.map((r) => [r.productoId, r]));
    igual("cada renglón dice qué le pasa", [por[gaseosa.baseId].cambio, por[galletita.baseId].cambio, por[papa.baseId].cambio, por[jamon.baseId].cambio], ["cambia", "quita", "agrega", "agrega"]);
    igual("la gaseosa en bultos: antes 2 a $1200, después 3 a $1300", [por[gaseosa.baseId].antes.texto, por[gaseosa.baseId].antes.subtotal, por[gaseosa.baseId].despues.texto, por[gaseosa.baseId].despues.subtotal], ["2 bulto(s) de 12", 2400, "3 bulto(s) de 12", 3900]);
    igual("la papa en kilos, con el costo del ERP", [por[papa.baseId].despues.texto, por[papa.baseId].despues.costo, por[papa.baseId].despues.costoPor, por[papa.baseId].despues.subtotal], ["7 kg", 800, "kilo", 5600]);
    igual("el jamón en piezas de 3 kg, a $9500 el kilo", [por[jamon.baseId].despues.texto, por[jamon.baseId].despues.costoPor, por[jamon.baseId].despues.subtotal], ["2 pieza(s), por kilo", "kilo", 57000]);
    igual("el total antes y después", d.total, { antes: 4900, despues: 66500 });
    igual("previsualizar no escribe", [await lineasDe(PE.id), await c.auditoriaBitacora.count()], [antesE, bitacoraAntes]);
  }
  const hechoE = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, ...argsE, confirmacionId: vistaE.datos.confirmacionId });
  requerir("aplica", !hechoE.error && hechoE.datos?.aplicado === true, hechoE.texto);
  igual(
    "el pedido quedó como se previsualizó",
    await lineasDe(PE.id),
    [[gaseosa.baseId, 3, "BULTO", 1300], [papa.baseId, 7, "BULTO", 800], [jamon.baseId, 2, "UNIDAD", 9500]].sort((x, y) => x[0] - y[0])
  );
  igual("y el total de la respuesta es el de la previsualización", hechoE.datos.total, 66500);
  {
    const madre = await c.auditoriaBitacora.findUnique({ where: { id: hechoE.datos.operacion } });
    const campos = json(madre?.cambios);
    igual("la fila madre: pedido.editar, origen MCP, a nombre del usuario", [madre?.accion, madre?.origen, madre?.usuarioId], ["pedido.editar", ORIGEN_MCP, uDep.id]);
    ok("con el motivo", campos.includes("Ajuste del pedido"), campos.slice(0, 400));
    ok("y el antes y el después de cada renglón", campos.includes("2 bulto(s) de 12 a $1200") && campos.includes("3 bulto(s) de 12 a $1300"), campos.slice(0, 400));
    // Las filas que la ruta escribe en su transacción cuelgan de la madre. Las
    // del flush salen en `after()`, que en un script no corre: ese camino se
    // ejerce abajo con una ruta de la pantalla y el mismo store.
    const hijas = await c.auditoriaBitacora.findMany({ where: { operacionId: madre.id }, select: { accion: true, origen: true } });
    ok("las filas que escribe la ruta cuelgan de ella, con origen MCP", hijas.length >= 1 && hijas.every((h) => h.origen === ORIGEN_MCP), json(hijas));
    // El flush: una escritura auditada con el cliente de la app, adentro del
    // store que siembra el MCP para cada ruta (`llamarRuta`), volcada a mano.
    const antesNombre = (await c.productoBase.findUnique({ where: { id: papa.baseId } })).nombre;
    await conAuditoriaPropia(async () => {
      seedAuditoria({ usuarioId: uDep.id, localId: dep.id });
      await prismaDeLaApp.productoBase.update({ where: { id: papa.baseId }, data: { nombre: `${antesNombre} (flush)` } });
      await flushAuditoria(c, getStore());
    }, { origen: ORIGEN_MCP, operacionId: madre.id });
    const delFlush = await c.auditoriaBitacora.findFirst({ where: { operacionId: madre.id, accion: { not: "pedido.quitar_renglon" } }, orderBy: { id: "desc" }, select: { origen: true, entidad: true } });
    ok("y lo que escribe el flush también cuelga de la operación", delFlush?.origen === ORIGEN_MCP, json(delFlush));
    await c.productoBase.update({ where: { id: papa.baseId }, data: { nombre: antesNombre } });
  }
  {
    const otra = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, ...argsE, confirmacionId: vistaE.datos.confirmacionId });
    ok("el confirmacionId es de un solo uso", otra.error && otra.texto.includes(MOTIVO_CONFIRMACION.USADA), otra.texto);
  }
  {
    // El estado cambió entre la vista y el botón: alguien cambió la cantidad en la pantalla.
    const vista = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 9 }] });
    requerir("previsualiza un cambio de la papa", !!vista.datos?.confirmacionId, vista.texto);
    const det = await c.pedidoProveedorDetalle.findFirst({ where: { pedidoId: PE.id, producto: { baseId: gaseosa.baseId } } });
    const pantalla = await comoPantalla(uDep, R.editarItem, "POST", `/api/compras-proveedor/editar-item/${PE.id}`, { params: { id: String(PE.id) }, contexto: enDep, cuerpo: { detalleId: det.id, cantidad: 4, precioCosto: 1300 } });
    requerir("en el medio, la pantalla cambia la gaseosa", pantalla.status === 200, json(pantalla));
    const tarde = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 9 }], confirmacionId: vista.datos.confirmacionId });
    ok("la confirmación atada al estado viejo no aplica", tarde.error && tarde.datos?.aplicado !== true, tarde.texto);
    igual("y la papa sigue en 7", (await lineasDe(PE.id)).find((l) => l[0] === papa.baseId)[1], 7);
  }
  {
    // Cantidad 0 es quitar; un precio 0 deja la línea sin costo.
    const { hecho } = await editar(uDep, { pedido: PE.id, cambiar: [{ productoId: jamon.baseId, cantidad: 0 }, { productoId: papa.baseId, precio: 0 }] });
    requerir("cantidad 0 quita y precio 0 borra el costo", hecho && !hecho.error, hecho?.texto);
    igual("el jamón salió y la papa quedó sin costo", (await lineasDe(PE.id)).map((l) => [l[0], l[3]]), [[gaseosa.baseId, 1300], [papa.baseId, null]].sort((x, y) => x[0] - y[0]));
  }
  {
    const r = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, agregar: [{ productoId: gaseosa.baseId, cantidad: 1 }] });
    ok("agregar lo que ya está se rechaza y dice que se usa 'cambiar'", r.error && /cambiar/.test(r.texto) && !r.datos?.confirmacionId, r.texto);
    const fr = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 2.5 }] });
    ok("una cantidad con decimales no pasa el esquema publicado", fr.error && fr.esquema === true, fr.texto);
  }
  {
    const PC = await pedido([{ p: galletita, cantidad: 3, unidad: "BULTO", costo: 500 }], { estado: "CONFIRMADO" });
    const r = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PC.id, cambiar: [{ productoId: galletita.baseId, cantidad: 4 }] });
    ok("un pedido CONFIRMADO no se edita, como en la pantalla", r.error && /Borrador/.test(r.texto) && !r.datos?.confirmacionId, r.texto);
    const PEnv = await pedido([{ p: galletita, cantidad: 3, unidad: "BULTO", costo: 500 }], { estado: "ENVIADO" });
    const r2 = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PEnv.id, quitar: [galletita.baseId] });
    ok("ni uno ENVIADO, aunque la ruta de quitar lo acepte", r2.error && /Borrador/.test(r2.texto) && !r2.datos?.confirmacionId, r2.texto);
  }
  {
    const antes = await lineasDe(PE.id);
    const sinPermiso = await herramienta("editar_pedido_proveedor", uVer, { localId: dep.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 9 }] });
    ok("sin compras.crear no se edita", sinPermiso.error && /permiso/i.test(sinPermiso.texto) && !sinPermiso.datos?.confirmacionId, sinPermiso.texto);
    const deOtroLocal = await herramienta("editar_pedido_proveedor", uA, { localId: localA.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 9 }] });
    ok("el local A no edita un pedido del depósito", deOtroLocal.error && !deOtroLocal.datos?.confirmacionId, deOtroLocal.texto);
    const deOtraEmpresa = await herramienta("editar_pedido_proveedor", uOtra, { localId: dep2.id, pedido: PE.id, cambiar: [{ productoId: papa.baseId, cantidad: 9 }] });
    ok("otra empresa tampoco", deOtraEmpresa.error && !deOtraEmpresa.datos?.confirmacionId, deOtraEmpresa.texto);
    igual("y el pedido no se movió", await lineasDe(PE.id), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Confirmar, enviar y consultar pedidos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const conf = await enDos("cambiar_estado_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, estado: "confirmado" });
    requerir("previsualiza confirmar", !!conf.vista.datos?.confirmacionId && conf.vista.datos.pasaA === "CONFIRMADO", conf.vista.texto);
    requerir("confirma", conf.hecho && !conf.hecho.error, conf.hecho?.texto);
    igual("queda CONFIRMADO", (await c.pedidoProveedor.findUnique({ where: { id: PE.id } })).estado, "CONFIRMADO");
    const otraVez = await herramienta("cambiar_estado_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, estado: "confirmado" });
    ok("un confirmado no se vuelve a confirmar", otraVez.error && !otraVez.datos?.confirmacionId, otraVez.texto);
    const env = await enDos("cambiar_estado_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, estado: "enviado" });
    requerir("lo marca enviado", env.hecho && !env.hecho.error, env.hecho?.texto ?? env.vista.texto);
    const p = await c.pedidoProveedor.findUnique({ where: { id: PE.id } });
    igual("queda ENVIADO con su fecha", [p.estado, p.fechaEnviado != null], ["ENVIADO", true]);
    const madre = await c.auditoriaBitacora.findUnique({ where: { id: env.hecho.datos.operacion } });
    igual("con su fila madre en la Bitácora", [madre?.accion, madre?.origen], ["pedido.cambiar_estado", ORIGEN_MCP]);
    const editarEnviado = await herramienta("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: PE.id, quitar: [papa.baseId] });
    ok("ya enviado no se edita", editarEnviado.error && !editarEnviado.datos?.confirmacionId, editarEnviado.texto);
  }
  {
    const PB = await pedido([{ p: galletita, cantidad: 3, unidad: "BULTO", costo: 500 }], { estado: "BORRADOR" });
    const env = await enDos("cambiar_estado_pedido_proveedor", uDep, { localId: dep.id, pedido: PB.id, estado: "enviado" });
    requerir("un borrador se envía de una, como el botón Enviar", env.hecho && !env.hecho.error, env.hecho?.texto ?? env.vista.texto);
    const p = await c.pedidoProveedor.findUnique({ where: { id: PB.id } });
    igual("confirmado y enviado", [p.estado, p.fechaConfirmado != null, p.fechaEnviado != null], ["ENVIADO", true, true]);
    const sinPermiso = await herramienta("cambiar_estado_pedido_proveedor", uVer, { localId: dep.id, pedido: PB.id, estado: "enviado" });
    ok("sin compras.crear no se cambia el estado", sinPermiso.error && /permiso/i.test(sinPermiso.texto), sinPermiso.texto);
    const bad = await herramienta("cambiar_estado_pedido_proveedor", uDep, { localId: dep.id, pedido: PB.id, estado: "recibido" });
    ok("un estado que no es de este paso no pasa el esquema", bad.error && bad.esquema === true, bad.texto);
  }
  {
    const lista = await herramienta("consultar_pedidos_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, tamanioPagina: 2 });
    requerir("lista los pedidos", !lista.error && Array.isArray(lista.datos?.pedidos), lista.texto);
    const total = await c.pedidoProveedor.count({ where: { creadoEnLocalId: dep.id, proveedorId: proveedor.id } });
    igual("de a 2, con el total y las páginas sin recortar en silencio", [lista.datos.pedidos.length, lista.datos.total, lista.datos.paginas], [2, total, Math.ceil(total / 2)]);
    const todas = [];
    for (let pag = 1; pag <= lista.datos.paginas; pag += 1) {
      const r = await herramienta("consultar_pedidos_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, tamanioPagina: 2, pagina: pag });
      todas.push(...r.datos.pedidos.map((x) => x.numero));
    }
    igual("recorriendo las páginas salen todos, sin repetir", [new Set(todas).size, todas.length], [total, total]);
    const enviados = await herramienta("consultar_pedidos_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, estados: ["ENVIADO"], tamanioPagina: 50 });
    ok("el filtro por estado", enviados.datos.pedidos.length > 0 && enviados.datos.pedidos.every((x) => x.estado === "ENVIADO"), json(enviados.datos.pedidos.map((x) => x.estado)));
    const detalle = await herramienta("consultar_pedidos_proveedor", uDep, { localId: dep.id, pedido: PE.id });
    igual("el detalle trae los renglones", [detalle.datos?.pedido?.estado, detalle.datos?.totalRenglones], ["ENVIADO", 2]);
    const delLocal = await herramienta("consultar_pedidos_proveedor", uA, { localId: localA.id, proveedorId: proveedor.id });
    igual("el local A no ve los pedidos del depósito", delLocal.datos?.pedidos?.length ?? 0, 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Confirmar una recepción");
  // ═════════════════════════════════════════════════════════════════════════
  //
  // Cuatro productos a $1000 en el ERP. El papel cobra 1050 (sube 5 %), 950
  // (baja), 1200 (sube 20 %, más que la variación normal de 10 %) y 1000.
  // El pedido pidió 12 del primero; el papel dice 10; entran 8 (faltante).
  const cuatro = async (sufijo) => [
    await producto(`ARROZ ${sufijo}`),
    await producto(`FIDEOS ${sufijo}`),
    await producto(`ACEITE ${sufijo}`),
    await producto(`HARINA ${sufijo}`),
  ];
  const conPapel = async (prods, { ubicacion = dep } = {}) => {
    const P = await pedido(prods.map((p, i) => ({ p, cantidad: i === 0 ? 12 : 10, unidad: "UNIDAD", costo: 1000 })), { ubicacion });
    await papel(P, [{ linea: 0, cantidad: 10, precio: 1050 }, { linea: 1, cantidad: 10, precio: 950 }, { linea: 2, cantidad: 10, precio: 1200 }, { linea: 3, cantidad: 10, precio: 1000 }]);
    return P;
  };
  const TOTAL = 10 * 1050 + 10 * 950 + 10 * 1200 + 10 * 1000;
  const confirmar = (quien, P, extra = {}) => enDos("confirmar_recepcion", quien, { localId: P.ubicacion.id, recepcion: P.id, totalAPagar: TOTAL, ...extra });
  const costos = (vista) => vista.datos.renglones.map((r) => r.costo?.queda);

  const prodsA = await cuatro("A");
  const PA = await conPapel(prodsA);
  {
    const v = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL });
    requerir("previsualiza", !v.error && !!v.datos?.confirmacionId, v.texto);
    const r = v.datos.renglones;
    igual("del ERP y del papel, por renglón", r.map((x) => [x.costo.delErp, x.costo.delPapel]), [[1000, 1050], [1000, 950], [1000, 1200], [1000, 1000]]);
    igual("por defecto queda el más alto", [costos(v), r.map((x) => x.costo.elegido)], [[1050, 1000, 1200, 1000], ["papel", "erp", "papel", "igual"]]);
    igual("la diferencia mayor a la variación normal se marca, sin bloquear", r.map((x) => x.costo.fueraDeLaVariacion?.diferenciaPct ?? null), [null, null, 20, null]);
    igual("cantidades: pedida, del papel y a ingresar (la del papel)", r.map((x) => [x.cantidad.pedida, x.cantidad.delPapel, x.cantidad.aIngresar, x.cantidad.diferenciaContraElPedido]), [[12, 10, 10, -2], [10, 10, 10, 0], [10, 10, 10, 0], [10, 10, 10, 0]]);
    igual("la deuda", v.datos.deuda.total, TOTAL);
    const papelV = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL, costoMasivo: "papel" });
    igual("masivo 'papel': baja también el que el papel cobra menos", costos(papelV), [1050, 950, 1200, 1000]);
    const erpV = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL, costoMasivo: "erp" });
    igual("masivo 'erp': queda el del ERP en todos", costos(erpV), [1000, 1000, 1000, 1000]);
    const mezcla = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL, costoMasivo: "erp", renglones: [{ renglon: 1, costo: "papel" }, { renglon: 2, costo: 1100 }] });
    igual("por renglón pisa al masivo, también con un monto", [costos(mezcla), mezcla.datos.renglones.map((x) => x.costo.elegido)], [[1050, 1100, 1000, 1000], ["papel", "monto", "erp", "erp"]]);
    const sinMotivo = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL, renglones: [{ renglon: 1, cantidad: 8 }] });
    ok("una cantidad distinta del papel pide el motivo", sinMotivo.error && /motivo/.test(sinMotivo.texto), sinMotivo.texto);
    const conMotivo = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL, renglones: [{ renglon: 1, cantidad: 8, motivo: "Faltante" }] });
    igual("con el motivo: entran 8, dos menos que el papel y cuatro menos que el pedido", [conMotivo.datos?.renglones?.[0]?.cantidad?.aIngresar, conMotivo.datos?.renglones?.[0]?.cantidad?.diferenciaContraElPedido], [8, -4]);
    // Un papel sin total impreso cuyos renglones están todos: la deuda es la
    // suma de sus productos, la misma cuenta del cierre (`totalAPagarDelComprobante`).
    const sinTotal = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id });
    igual("sin total impreso, la deuda es la suma del papel", [sinTotal.error, sinTotal.datos?.deuda?.total], [false, TOTAL]);
  }

  // C1 · El MCP y la pantalla, con los mismos datos, dejan lo mismo.
  const prodsB = await cuatro("B");
  const PB = await conPapel(prodsB);
  const antesA = await foto(PA);
  const argsA = { renglones: [{ renglon: 1, cantidad: 8, motivo: "Faltante" }] };
  const confA = await confirmar(uDep, PA, argsA);
  requerir("confirma por el MCP", confA.hecho && !confA.hecho.error && confA.hecho.datos?.aplicado === true, confA.hecho?.texto ?? confA.vista.texto);
  {
    // La pantalla: la hoja de Corregir decide el precio de cada renglón que
    // difiere (el mayor), y el cierre arma el cuerpo con las funciones de la
    // pantalla, con el renglón 1 revisado en 8 por faltante.
    const conc = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${PB.id}`, { params: { pedidoId: String(PB.id) }, contexto: enDep });
    requerir("la pantalla lee la conciliación", conc.status === 200, json(conc).slice(0, 300));
    const filas = conc.grupos.flatMap((g) => g.filas);
    const decisiones = [DECISION_DE_PRECIO.ACEPTA_FACTURA, DECISION_DE_PRECIO.DEJA_EL_MIO, DECISION_DE_PRECIO.ACEPTA_FACTURA, null];
    for (const [i, f] of filas.entries()) {
      if (!decisiones[i]) continue;
      const r = await comoPantalla(uDep, R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
        contexto: enDep, cuerpo: { lineaId: f.lineaId, pedidoId: PB.id, textoCrudo: f.textoCrudo, unidad: f.unidad?.elegida, decision: decisiones[i] },
      });
      requerir(`la pantalla decide el precio del renglón ${i + 1}`, r.status === 200 && r.ok, json(r));
    }
    const conc2 = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${PB.id}`, { params: { pedidoId: String(PB.id) }, contexto: enDep });
    const filas2 = conc2.grupos.flatMap((g) => g.filas).map((f, i) => (i === 0 ? { ...f, revisada: true } : f));
    const detalles = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: PB.id }, orderBy: { id: "asc" } });
    const contados = Object.fromEntries(detalles.map((d) => [d.id, Number(d.cantidad)]));
    contados[detalles[0].id] = 8;
    const cuerpo = {
      recibidos: recibidosDelCierre({ filas: filas2, sinComprobante: conc2.sinComprobante ?? [], llegadas: {}, contados }),
      kgRecibidos: kilosDelCierre({ filas: filas2, kgRecibidos: {} }),
      sueltas: sueltasDelCierre({ filas: filas2, sinComprobante: conc2.sinComprobante ?? [], llegadas: {}, contados, sueltas: {} }),
      fisicas: {},
      motivos: { [detalles[0].id]: { principal: "Faltante", detalle: "" } },
      costos: Object.fromEntries(detalles.map((d) => [d.id, Number(d.precioCosto).toFixed(2)])),
      costosExcluidos: costosQueNoSeTocan(filas2),
      pagoAlProveedor: { estado: "PENDIENTE", totalAPagar: String(TOTAL), totalConfirmado: true, vencimientoProveedor: null, pago: null },
      nroFactura: null,
      fechaFactura: null,
    };
    const r = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${PB.id}`, { params: { id: String(PB.id) }, contexto: enDep, cuerpo });
    requerir("la pantalla confirma su gemelo", r.status === 200 && r.ok, json(r).slice(0, 400));
  }
  {
    const [fa, fb, ea, eb] = [await foto(PA), await foto(PB), await estado(PA), await estado(PB)];
    igual("stock, costos y precios: el MCP deja lo mismo que la pantalla", fa, fb);
    igual("el pedido, sus líneas, la cuenta y el libro de costos, también", ea, eb);
    igual("entraron 8 del primero y 10 de los demás", fa.map((x, i) => x.stock - antesA[i].stock), [8, 10, 10, 10]);
    igual("y quedó el costo más alto de cada renglón", fa.map((x) => x.costo), [1050, 1000, 1200, 1000]);
    igual("el precio de venta acompañó al costo (margen 100 %)", fa.map((x) => x.venta), [2100, 2000, 2400, 2000]);
    igual("la cuenta por pagar, del depósito, por el total", ea.cuenta, { total: TOTAL, anulada: false, local: dep.id });
    igual("el pedido, RECIBIDO", ea.estado, "RECIBIDO");
    const madre = await c.auditoriaBitacora.findUnique({ where: { id: confA.hecho.datos.operacion } });
    igual("la fila madre en la Bitácora", [madre?.accion, madre?.origen, madre?.usuarioId], ["compra.confirmar_recepcion", ORIGEN_MCP, uDep.id]);
    ok("con lo que quedó en cada costo", json(madre?.cambios).includes("1050 (papel)"), json(madre?.cambios).slice(0, 400));
  }
  {
    const otra = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: PA.id, totalAPagar: TOTAL });
    ok("la doble confirmación se bloquea y dice cómo deshacerla", otra.error && /ya está confirmada/.test(otra.texto) && /anular_recepcion/.test(otra.texto) && !otra.datos?.confirmacionId, otra.texto);
  }

  // C2 · Masivo "papel": la baja elegida se escribe.
  {
    const prods = await cuatro("C");
    const P = await conPapel(prods);
    const { hecho } = await confirmar(uDep, P, { costoMasivo: "papel" });
    requerir("confirma con el costo del papel", hecho && !hecho.error, hecho?.texto);
    igual("el costo bajó a 950 donde el papel cobraba menos", (await foto(P)).map((x) => x.costo), [1050, 950, 1200, 1000]);
  }
  // C3 · Masivo "erp" con un renglón por el papel y otro a mano.
  {
    const prods = await cuatro("D");
    const P = await conPapel(prods);
    const { hecho } = await confirmar(uDep, P, { costoMasivo: "erp", renglones: [{ renglon: 1, costo: "papel" }, { renglon: 2, costo: 980 }] });
    requerir("confirma con el masivo del ERP y dos renglones pisados", hecho && !hecho.error, hecho?.texto);
    igual("papel en el primero, 980 a mano (una baja elegida) en el segundo, el del ERP en los demás", (await foto(P)).map((x) => x.costo), [1050, 980, 1000, 1000]);
  }
  // C4 · Lo que la pantalla impide: un costo que salta 30 veces.
  {
    const [mani] = [await producto("MANI")];
    const P = await pedido([{ p: mani, cantidad: 10, unidad: "UNIDAD", costo: 1000 }]);
    await papel(P, [{ linea: 0, cantidad: 10, precio: 30000 }]);
    const porDefecto = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, totalAPagar: 300000 });
    ok("el más alto no se toma solo: hay que elegir", porDefecto.error && /costoPorRenglon|elegí/.test(porDefecto.texto) && !porDefecto.datos?.confirmacionId, porDefecto.texto);
    const aMano = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, totalAPagar: 300000, renglones: [{ renglon: 1, costo: 29000 }] });
    ok("ni escrito a mano: se mueve más del 35 %", aMano.error && !aMano.datos?.confirmacionId, aMano.texto);
    // En la pantalla, "Aceptar" ese precio termina en "falla del sistema": la
    // diferencia (2900 %) no entra en la columna. Se comprueba con la ruta real.
    const conc = await comoPantalla(uDep, R.conciliacion, "GET", `/api/compras-proveedor/conciliacion/${P.id}`, { params: { pedidoId: String(P.id) }, contexto: enDep });
    const fila = conc.grupos[0].filas[0];
    const pantalla = await comoPantalla(uDep, R.aceptar, "POST", "/api/compras-proveedor/comprobantes/aceptar-precio", {
      contexto: enDep, cuerpo: { lineaId: fila.lineaId, pedidoId: P.id, textoCrudo: fila.textoCrudo, unidad: fila.unidad?.elegida, decision: DECISION_DE_PRECIO.ACEPTA_FACTURA },
    });
    ok("la pantalla no puede aceptar el precio del papel", pantalla.status >= 400 && pantalla.ok !== true, json(pantalla).slice(0, 300));
    const papelExplicito = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, totalAPagar: 300000, renglones: [{ renglon: 1, costo: "papel" }] });
    ok("acá tampoco, y se dice antes de escribir nada", papelExplicito.error && /pantalla tampoco/.test(papelExplicito.texto) && !papelExplicito.datos?.confirmacionId, papelExplicito.texto);
    igual("y el costo no se movió", (await foto(P))[0].costo, 1000);
    const delErp = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: P.id, totalAPagar: 300000, renglones: [{ renglon: 1, costo: "erp" }] });
    ok("dejando el del ERP, sí", !delErp.error && !!delErp.datos?.confirmacionId, delErp.texto);
  }
  // C5 · Un renglón sin producto vinculado.
  {
    const prep = await herramienta("preparar_recepcion_factura", uDep, {
      proveedorId: proveedor.id, tipo: "B", numero: `SV-${Date.now() % 1e9}`, fecha: "2026-12-10", total: 5000, localId: dep.id,
      renglones: [{ codigoProveedor: `NADA-${marca}`, descripcion: `PRODUCTO DESCONOCIDO ${marca}`, cantidad: 5, enQueViene: "unidad", precioUnitario: 1000, subtotal: 5000 }],
    });
    requerir("se prepara la recepción con un pendiente", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto);
    const id = Number(prep.datos.recepcion.pedidoId);
    const r = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id });
    ok("se bloquea, dice cuál y con qué se resuelve", r.error && /crear_producto/.test(r.texto) && /corregir_codigo_proveedor/.test(r.texto) && !r.datos?.confirmacionId, r.texto);
    ok("nombra el renglón, su descripción y su código", r.texto.includes(`renglón 1 «PRODUCTO DESCONOCIDO ${marca}» (código NADA-${marca})`), r.texto);
  }
  // C6 · Duplicada: el mismo papel sin número que una ya confirmada.
  {
    const yerba = await producto("YERBA");
    const renglon = { codigoBarra: yerba.codigo, descripcion: "YERBA", cantidad: 3, enQueViene: "unidad", precioUnitario: 1000, subtotal: 3000 };
    const datosPapel = { proveedorId: proveedor.id, tipo: "X", fecha: "2026-12-10", total: 3000, localId: dep.id, renglones: [renglon] };
    const prep1 = await herramienta("preparar_recepcion_factura", uDep, datosPapel);
    requerir("se prepara el papel sin número", !prep1.error && !!prep1.datos?.recepcion?.pedidoId, prep1.texto);
    const id1 = Number(prep1.datos.recepcion.pedidoId);
    const c1 = await enDos("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id1 });
    requerir("se confirma la primera", c1.hecho && !c1.hecho.error, c1.hecho?.texto ?? c1.vista.texto);
    const prep2 = await herramienta("preparar_recepcion_factura", uDep, { ...datosPapel, esOtraCompra: true });
    requerir("el mismo papel se vuelve a preparar como otra compra", !prep2.error && !!prep2.datos?.recepcion?.pedidoId, prep2.texto);
    const id2 = Number(prep2.datos.recepcion.pedidoId);
    const dup = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id2 });
    ok("confirmarla se bloquea por duplicada", dup.error && /duplicada/.test(dup.texto) && /esOtraCompra/.test(dup.texto) && !dup.datos?.confirmacionId, dup.texto);
    const otraCompra = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: id2, esOtraCompra: true });
    ok("si el usuario dice que es otra compra, se puede", !otraCompra.error && !!otraCompra.datos?.confirmacionId, otraCompra.texto);
  }
  // C6b · AUD-57: la misma factura mandada dos veces A LA VEZ por el chat deja
  // UN pedido nacido de factura vivo, no dos listos para recibir. Contraprueba
  // (2026-12-21): sin la clave en preparar_recepcion_factura, las dos
  // llamadas crean su pedido ENVIADO.
  {
    const fideo = await producto("FIDEO AUD57");
    const renglon = { codigoBarra: fideo.codigo, descripcion: "FIDEO AUD57", cantidad: 4, enQueViene: "unidad", precioUnitario: 1000, subtotal: 4000 };
    const datosPapel = { proveedorId: proveedor.id, tipo: "B", numero: `AUD57-${Date.now() % 1e9}`, fecha: "2026-12-10", total: 4000, localId: dep.id, renglones: [renglon] };
    const desde = (await c.pedidoProveedor.aggregate({ _max: { id: true } }))._max.id ?? 0;
    const juntas = await Promise.all([herramienta("preparar_recepcion_factura", uDep, datosPapel), herramienta("preparar_recepcion_factura", uDep, datosPapel)]);
    const vivos = await c.pedidoProveedor.findMany({ where: { id: { gt: desde }, proveedorId: proveedor.id, nacidoDeFactura: true, estado: { not: "ANULADO" } }, select: { id: true, estado: true } });
    igual("AUD-57: dos llamadas a la vez dejan un solo pedido ENVIADO", vivos.map((p) => p.estado), ["ENVIADO"]);
    const creados = await c.pedidoProveedor.count({ where: { id: { gt: desde }, proveedorId: proveedor.id } });
    igual("y no se creó (ni anuló) un segundo pedido", creados, 1);
    for (const j of juntas) {
      ok(
        "cada una contesta ese pedido, o que la otra lo está preparando",
        (!j.error && Number(j.datos?.recepcion?.pedidoId) === vivos[0].id) || (j.error && /se está preparando en otra llamada/.test(j.texto)),
        j.texto
      );
    }
    const despues = await herramienta("preparar_recepcion_factura", uDep, datosPapel);
    igual("una tercera, ya terminadas, devuelve la misma recepción", [despues.error, Number(despues.datos?.recepcion?.pedidoId)], [false, vivos[0].id]);
  }
  // C7 · Permisos, otra ubicación y otra empresa.
  {
    const prods = await cuatro("E");
    const P = await conPapel(prods);
    const antes = [await foto(P), await estado(P)];
    const sinCrear = await herramienta("confirmar_recepcion", uSinCrear, { localId: dep.id, recepcion: P.id, totalAPagar: TOTAL });
    ok("sin compras.crear, frena antes de escribir nada", sinCrear.error && /crear pedidos/.test(sinCrear.texto) && !sinCrear.datos?.confirmacionId, sinCrear.texto);
    const ver = await herramienta("confirmar_recepcion", uVer, { localId: dep.id, recepcion: P.id, totalAPagar: TOTAL });
    ok("sin compras.recibir, tampoco", ver.error && /permiso/i.test(ver.texto), ver.texto);
    const local = await herramienta("confirmar_recepcion", uA, { localId: localA.id, recepcion: P.id, totalAPagar: TOTAL });
    ok("el local A no confirma una recepción del depósito", local.error && !local.datos?.confirmacionId, local.texto);
    const otra = await herramienta("confirmar_recepcion", uOtra, { localId: dep2.id, recepcion: P.id, totalAPagar: TOTAL });
    ok("otra empresa tampoco", otra.error && !otra.datos?.confirmacionId, otra.texto);
    igual("y nada cambió", [await foto(P), await estado(P)], antes);
  }
  // C8 · anular_recepcion deshace entera la que confirmó el MCP.
  {
    const { vista, hecho } = await enDos("anular_recepcion", uDep, { localId: dep.id, recepcion: PA.id, motivo: "Prueba de la herramienta nueva" });
    requerir("anula la recepción confirmada por el MCP", hecho && !hecho.error && hecho.datos?.aplicado === true, hecho?.texto ?? vista.texto);
    igual("stock, costos y precios vuelven a los de antes", await foto(PA), antesA);
    const e = await estado(PA);
    igual("el pedido ANULADO y la cuenta anulada", [e.estado, e.cuenta?.anulada], ["ANULADO", true]);
  }
  // C9 · En una sesión de prueba: revertir la deshace con anular_recepcion.
  {
    const prods = await cuatro("F");
    const P = await conPapel(prods);
    const antes = await foto(P);
    const ini = await herramienta("iniciar_prueba_erp", uDep, { motivo: "Prueba de confirmar recepción", localId: dep.id });
    requerir("abre la prueba", !ini.error, ini.texto);
    const prueba = ini.datos.prueba;
    const { vista: vistaP, hecho } = await confirmar(uDep, P, { sesionPrueba: prueba.id });
    requerir("confirma dentro de la prueba", hecho && !hecho.error, hecho?.texto ?? vistaP.texto);
    const ed = await enDos("editar_pedido_proveedor", uDep, { localId: dep.id, pedido: (await pedido([{ p: galletita, cantidad: 2, unidad: "BULTO", costo: 500 }], { estado: "BORRADOR" })).id, cambiar: [{ productoId: galletita.baseId, cantidad: 3 }], sesionPrueba: prueba.id });
    requerir("y edita un borrador de antes de la prueba", ed.hecho && !ed.hecho.error, ed.hecho?.texto ?? ed.vista.texto);
    const v = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: prueba.id });
    requerir("previsualiza la reversión", !v.error && !!v.datos?.confirmacionId, v.texto);
    const itemConf = v.datos.items.find((i) => i.herramienta === "confirmar_recepcion");
    igual("la recepción se revierte por anular_recepcion", [itemConf?.decision, itemConf?.comoSeRevierte?.map((x) => x.herramienta)], [DECISION.REVERTIR, ["anular_recepcion"]]);
    const itemEd = v.datos.items.find((i) => i.herramienta === "editar_pedido_proveedor");
    ok("la edición no tiene anulación y lo dice, con el antes", itemEd && itemEd.decision !== DECISION.REVERTIR && /2 BULTO/.test(json(itemEd)), json(itemEd));
    const h = await herramienta("revertir_prueba_erp", uDep, { sesionPrueba: prueba.id, confirmacionId: v.datos.confirmacionId });
    requerir("revierte", !h.error, h.texto);
    igual("stock y costos como antes de la prueba", await foto(P), antes);
    igual("el pedido, ANULADO", (await estado(P)).estado, "ANULADO");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Faltantes contra mínimos y máximos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Un proveedor aparte, para que el catálogo tenga solo estos.
    const prov2 = await c.proveedor.create({ data: { nombre: `${marca}-Mayorista`, creadoEnLocalId: dep.id } });
    const delProv2 = async (nombre, opciones) => {
      const p = await producto(nombre, opciones);
      await c.productoBase.update({ where: { id: p.baseId }, data: { proveedor_id: prov2.id } });
      return p;
    };
    // Bulto de 12 a $1200 el bulto (en un pack el costo de la ficha es el del
    // bulto): stock 5, mín 20, máx 50, con 1 bulto pedido y no recibido.
    const agua = await delProv2("AGUA x12", { tipo: "pack", costo: 1200, stock: 5, min: 20, max: 50 });
    // Unidad sin máximo: stock 2, mín 10.
    const vela = await delProv2("VELA", { tipo: "unidad", costo: 300, stock: 2, min: 10 });
    // Por kilo: 1,5 kg, mín 5, máx 10.
    const tomate = await delProv2("TOMATE", { tipo: "kg", costo: 700, stock: 1.5, min: 5, max: 10 });
    // Fiambre en piezas de 3 kg: 2 kg, mín 6, máx 12.
    const queso = await delProv2("QUESO", { tipo: "fiambre", costo: 8000, stock: 2, min: 6, max: 12 });
    // Por encima del mínimo, y uno con lo pendiente que ya lo cubre.
    const sobra = await delProv2("SOBRA", { tipo: "unidad", costo: 100, stock: 30, min: 10, max: 40 });
    const cubierto = await delProv2("CUBIERTO", { tipo: "unidad", costo: 100, stock: 1, min: 10, max: 12 });
    const pend = await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: prov2.id, estado: "ENVIADO",
        detalles: { create: [{ productoLocalId: agua.pl[dep.id], cantidad: 1, unidad: "BULTO" }, { productoLocalId: cubierto.pl[dep.id], cantidad: 11, unidad: "UNIDAD" }] },
      },
    });
    // Un pedido ya RECIBIDO no cuenta como pendiente.
    await c.pedidoProveedor.create({
      data: { grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: prov2.id, estado: "RECIBIDO", detalles: { create: [{ productoLocalId: vela.pl[dep.id], cantidad: 5, unidad: "UNIDAD" }] } },
    });
    const r = await herramienta("consultar_faltantes_proveedor", uDep, { localId: dep.id, proveedorId: prov2.id });
    requerir("lista los faltantes", !r.error && Array.isArray(r.datos?.productos), r.texto);
    const por = Object.fromEntries(r.datos.productos.map((x) => [x.productoId, x]));
    ok("no lista lo que está por encima del mínimo", !por[sobra.baseId], json(Object.keys(por)));
    igual("el agua: 50 − 5 − 12 pendientes = 33, redondeado a 3 bultos (36)", [por[agua.baseId]?.pendienteDeRecibir, por[agua.baseId]?.propuesta, por[agua.baseId]?.pedidosAbiertos], [12, { cantidad: 3, escala: "bultos de 12", enUnidades: 36 }, [pend.id]]);
    igual("la vela sin máximo completa hasta el mínimo y lo marca (lo recibido no cuenta)", [por[vela.baseId]?.sinMaximo, por[vela.baseId]?.pendienteDeRecibir, por[vela.baseId]?.propuesta?.cantidad], [true, 0, 8]);
    igual("el tomate en kilos: 8,5 kg pasan a 9", [por[tomate.baseId]?.escalaDelStock, por[tomate.baseId]?.propuesta], ["kilos", { cantidad: 9, escala: "kilos", enUnidades: 9 }]);
    igual("el queso en piezas de 3 kg: faltan 10 kg, son 4 piezas", por[queso.baseId]?.propuesta, { cantidad: 4, escala: "piezas", enUnidades: 12 });
    igual("lo que ya cubre lo pendiente no propone nada", [por[cubierto.baseId]?.propuesta, por[cubierto.baseId]?.pendienteDeRecibir], [null, 11]);
    igual("el costo y el total del agua, por bulto", [por[agua.baseId]?.costo, por[agua.baseId]?.costoPor, por[agua.baseId]?.total], [1200, "bulto", 3600]);
    igual("los renglones para el pedido: uno por cada propuesta", r.datos.renglonesParaPedido.map((x) => x.productoId).sort((x, y) => x - y), [agua.baseId, vela.baseId, tomate.baseId, queso.baseId].sort((x, y) => x - y));
    const creado = await herramienta("crear_pedido_proveedor", uDep, { localId: dep.id, proveedorId: prov2.id, renglones: r.datos.renglonesParaPedido });
    requerir("crear_pedido_proveedor los acepta tal cual", !creado.error && creado.datos?.creado === true, creado.texto);
    // AUD-57: el chat que vuelve a llamar con lo mismo (la respuesta se
    // perdió) cae en el pedido ya creado. Contraprueba (2026-12-21): sin la
    // clave en la herramienta, el segundo crea otro pedido.
    const pedidosDe = () => c.pedidoProveedor.count({ where: { proveedorId: prov2.id, creadoEnLocalId: dep.id, estado: { not: "RECIBIDO" } } });
    const antesDelReintento = await pedidosDe();
    const otraVez = await herramienta("crear_pedido_proveedor", uDep, { localId: dep.id, proveedorId: prov2.id, renglones: r.datos.renglonesParaPedido });
    igual(
      "AUD-57: la misma llamada otra vez devuelve el mismo pedido y no crea otro",
      [otraVez.error, otraVez.datos?.pedidoId, otraVez.datos?.creado, otraVez.datos?.yaCreado, await pedidosDe()],
      [false, creado.datos.pedidoId, false, true, antesDelReintento]
    );
    igual(
      "y el pedido sale con las cantidades propuestas, en su formato de compra",
      await lineasDe(creado.datos.pedidoId).then((ls) => ls.map((l) => [l[0], l[1], l[2]])),
      [[agua.baseId, 3, "BULTO"], [vela.baseId, 8, "UNIDAD"], [tomate.baseId, 9, "BULTO"], [queso.baseId, 4, "UNIDAD"]].sort((x, y) => x[0] - y[0])
    );
    igual(
      "con el costo del ERP en la escala de cada línea: el bulto, la unidad, el kilo y el kilo del fiambre",
      await lineasDe(creado.datos.pedidoId).then((ls) => ls.map((l) => [l[0], l[3]])),
      [[agua.baseId, 1200], [vela.baseId, 300], [tomate.baseId, 700], [queso.baseId, 8000]].sort((x, y) => x[0] - y[0])
    );
    const pagina = await herramienta("consultar_faltantes_proveedor", uDep, { localId: dep.id, proveedorId: prov2.id, tamanioPagina: 2 });
    igual("paginado sin recorte silencioso", [pagina.datos.productos.length, pagina.datos.total, pagina.datos.paginas], [2, r.datos.total, Math.ceil(r.datos.total / 2)]);
    const otra = await herramienta("consultar_faltantes_proveedor", uOtra, { localId: dep2.id, proveedorId: prov2.id });
    igual("otra empresa no ve nada de este proveedor", otra.datos?.productos?.length ?? 0, 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D.2 · La pantalla y el chat sugieren lo mismo, en la unidad en que se compra");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // 2026-12-26: con sueltos se dividía solo por el pack (200 donde faltaban
    // 10 cartones) y el fiambre fijo del depósito tomaba piezas como kilos.
    const prov3 = await c.proveedor.create({ data: { nombre: `${marca}-Cigarrera`, creadoEnLocalId: dep.id } });
    const delProv3 = async (nombre, opciones, ficha = {}) => {
      const p = await producto(nombre, { ...opciones, ubicaciones: [dep, localA] });
      await c.productoBase.update({ where: { id: p.baseId }, data: { proveedor_id: prov3.id, ...ficha } });
      return p.baseId;
    };
    const cartones = { tipo: "pack", costo: 10000 };
    const conSueltos = await delProv3("CIGARRILLO CON SUELTOS", { ...cartones, stock: 400, min: 1000, max: 2400 }, { factor_pack: 10, sueltos_por_unidad: 20 });
    const sinSueltos = await delProv3("CIGARRILLO SIN SUELTOS", { ...cartones, stock: 20, min: 50, max: 120 }, { factor_pack: 10 });
    const fijo = await delProv3("PALETA FIJA", { tipo: "fiambre", costo: 8000, stock: 2, min: 5, max: 20 }, { pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" });
    const pack = await delProv3("AGUA x12", { tipo: "pack", stock: 24, min: 36, max: 120 });
    const unidad = await delProv3("VELA", { tipo: "unidad", stock: 3, min: 5, max: 10 });
    const ids = [conSueltos, sinSueltos, fijo, pack, unidad];

    const { GET } = await import("../../app/api/compras-proveedor/productos/route.js");
    for (const [donde, quien, contexto, esperado] of [
      ["el depósito", uDep, enDep, [10, 10, 18, 8, 7]],
      ["un local", uA, enA, [10, 10, 4, 8, 7]],
    ]) {
      const p = await comoPantalla(quien, { GET }, "GET", `/api/compras-proveedor/productos?proveedorId=${prov3.id}`, { contexto });
      requerir(`el catálogo responde en ${donde}`, p.status === 200 && p.ok, json(p));
      const chat = await herramienta("consultar_faltantes_proveedor", quien, { localId: contexto.localId, proveedorId: prov3.id });
      requerir(`el chat responde en ${donde}`, !chat.error, chat.texto);
      const enPantalla = ids.map((id) => p.items.find((x) => x.baseId === id)?.sugerido);
      const enChat = ids.map((id) => chat.datos.productos.find((x) => x.productoId === id));
      igual(`la pantalla en ${donde}`, enPantalla, esperado);
      igual(`y el chat, lo mismo`, enChat.map((x) => x?.propuesta?.cantidad), esperado);
      igual("cada stock dice en qué está contado", enChat.map((x) => x?.escalaDelStock), ["sueltos", "unidades", contexto.esDeposito ? "piezas" : "kilos", "unidades", "unidades"]);
      const cig = p.items.find((x) => x.baseId === conSueltos);
      igual("el stock, el mínimo y el máximo del cigarrillo, en cartones", [cig.stockActual, cig.stockMin, cig.stockMax, cig.bajoMin], [2, 5, 12, true]);
    }
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("E · Cuenta corriente con el proveedor");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Una compra del local A, confirmada por la herramienta del encargado.
    const prodsL = [await producto("ARROZ L", { ubicaciones: [dep, localA] }), await producto("FIDEOS L", { ubicaciones: [dep, localA] }), await producto("ACEITE L", { ubicaciones: [dep, localA] }), await producto("HARINA L", { ubicaciones: [dep, localA] })];
    const PL = await conPapel(prodsL, { ubicacion: localA });
    const confL = await confirmar(uA, PL, { vencimiento: "2020-01-01" });
    requerir("el local A confirma la suya", confL.hecho && !confL.hecho.error, confL.hecho?.texto ?? confL.vista.texto);
    // Un pago parcial sobre una del depósito.
    const cuentaB = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: PB.id } });
    await c.$transaction((tx) => registrarPagoProveedor(tx, { cuentaId: cuentaB.id, idempotencyKey: `${marca}-pago`, localOperativoId: dep.id, localOrigenId: dep.id, medio: "TRANSFERENCIA", monto: 1000, usuarioId: uDep.id }));

    const finanzas = await comoPantalla(uDep, R.cuentas, "GET", "/api/finanzas/pagos-proveedores?estado=TODAS", { contexto: enDep });
    requerir("Finanzas contesta", finanzas.status === 200, json(finanzas).slice(0, 300));
    const delProv = (finanzas.cuentas ?? []).filter((x) => x.proveedor?.id === proveedor.id && x.anulacion == null);
    const saldo = (lista) => Math.round(lista.reduce((acc, x) => acc + Number(x.saldo), 0) * 100) / 100;
    const deDep = delProv.filter((x) => x.localGasto?.id === dep.id);
    const deA = delProv.filter((x) => x.localGasto?.id === localA.id);

    const rDep = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id });
    requerir("la cuenta del depósito", !rDep.error, rDep.texto);
    igual("la deuda del depósito es la de Finanzas", [rDep.datos.deuda, rDep.datos.comprobantesPendientes], [saldo(deDep), deDep.filter((x) => Number(x.saldo) > 0).length]);
    ok("sin la compra anulada", !(finanzas.cuentas ?? []).some((x) => x.pedidoProveedorId === PA.id && x.anulacion == null), "la anulada aparece vigente");
    const rA = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { localId: localA.id, proveedorId: proveedor.id });
    igual("la del local A, aparte, y vencida", [rA.datos.deuda, rA.datos.vencido], [saldo(deA), saldo(deA)]);
    const rTodas = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, todasLasUbicaciones: true });
    igual("el total de la empresa, con el desglose por local", [rTodas.datos.deuda, rTodas.datos.porLocal?.map((x) => [x.localId, x.deuda]).sort((x, y) => x[0] - y[0])], [saldo(delProv), [[dep.id, saldo(deDep)], [localA.id, saldo(deA)]].sort((x, y) => x[0] - y[0])]);
    const pend = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, vista: "pendientes", tamanioPagina: 1 });
    igual("los comprobantes pendientes, paginados", [pend.datos.comprobantes.length, pend.datos.total], [1, deDep.filter((x) => Number(x.saldo) > 0).length]);
    const pagos = await herramienta("consultar_cuenta_corriente_proveedor", uDep, { localId: dep.id, proveedorId: proveedor.id, vista: "pagos" });
    igual("el pago, con su monto y a qué compra se aplicó", pagos.datos.pagos.map((p) => [p.monto, p.aplicadoA.compra]), [[1000, PB.id]]);
    const delLocal = await herramienta("consultar_cuenta_corriente_proveedor", uA, { localId: localA.id, proveedorId: proveedor.id, todasLasUbicaciones: true });
    igual("el encargado del local A ve solo lo suyo, aunque pida todas", delLocal.datos?.porLocal?.map((x) => x.localId), [localA.id]);
    const otra = await herramienta("consultar_cuenta_corriente_proveedor", uOtra, { localId: dep2.id, proveedorId: proveedor.id });
    igual("otra empresa no ve la deuda", otra.datos?.deuda ?? 0, 0);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

// La forma que leen las contrapruebas (`contrapruebasRevision.mjs`, casos MC-):
// cuántas afirmaciones corrieron y cada rojo como «✗ [sección] título — …».
console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
