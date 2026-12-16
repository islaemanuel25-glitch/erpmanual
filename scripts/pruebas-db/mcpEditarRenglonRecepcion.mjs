// EDITAR LOS RENGLONES DE UNA RECEPCIÓN PREPARADA DESDE EL CHAT, CONTRA
// POSTGRES (DAB #1104, 2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/mcpEditarRenglonRecepcion.mjs
//
// Todo por las herramientas del MCP, como un cliente: el esquema publicado y
// los dos pasos. La recepción se prepara con preparar_recepcion_factura; nada
// se escribe a mano para simular una operación.
//
//   A. El caso exacto de la #1104: café 7 g, 5 cajas madre de 10 cajitas a
//      $67.355,70, y café 5 g, 7 a $42.630,20. Los dos renglones juntos: 50 y
//      70 cajitas, a $6.735,57 y $4.263,02, con los subtotales del papel.
//      Previsualizar no escribe; aplicar escribe solo la lectura; la ficha, el
//      stock, los costos y precios vigentes y la cuenta del proveedor quedan
//      iguales; queda en la Bitácora (y consultar_bitacora la muestra);
//      deshacer vuelve; volver a editar.
//   B. Bulto y unidad suelta, sobre un pack de 12.
//   C. Producto por peso, con los kilos con coma.
//   D. Rechazos: no cierra con el papel, cantidad no entera, confirmacionId
//      ajeno, de otra edición o vencido, sin permiso, recepción confirmada.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-editar-renglon-0123456789abcdef";
// La ruta del MCP los lee al cargarse: la sección E va por `/api/mcp`.
process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";

const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { MOTIVO_CONFIRMACION } = await import("../../lib/mcp/confirmaciones.js");
const { clienteDelMcp } = await import("./lib/porLaRutaDelMcp.mjs");
const { NextRequest } = await import("next/server");
const rutaMcp = await import("../../app/api/mcp/route.js");
const { recursoMcp } = await import("../../lib/mcp/config.js");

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
const CONEXION = 8313;
const PUBLICADAS = herramientasDeLaConexion({ puedeEscribir: true });
const HERRAMIENTA = Object.fromEntries(PUBLICADAS.map((h) => [h.nombre, h]));

/** Como un cliente MCP: el esquema publicado y, sin confirmacionId, la previsualización. */
async function herramienta(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const publicada = !args?.confirmacionId && HERRAMIENTA[`previsualizar_${nombre}`] ? `previsualizar_${nombre}` : nombre;
  const h = HERRAMIENTA[publicada];
  if (!h) throw new Error(`no hay herramienta ${publicada}`);
  const esquema = (await import("zod")).z.object(argumentosDe(h)).strict();
  const valido = esquema.safeParse(args ?? {});
  if (!valido.success) return { error: true, esquema: true, texto: valido.error.message, datos: null };
  const r = await ejecutarHerramienta(h, args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

/** Previsualizar y aplicar con el mismo confirmacionId. */
async function enDosPasos(nombre, usuario, args) {
  const vista = await herramienta(nombre, usuario, args);
  if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
  const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
  return { vista, hecho };
}

const marca = `ci-editar-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-ver`, permisos: ["compras.ver", "productos.ver"] } });
  const usuario = (nombre, rolId) =>
    c.usuario.create({ data: { nombre: `${marca}-${nombre}`, email: `${marca}-${nombre}@ci.local`, passwordHash: "x", rolId, localId: dep.id, activo: true } });
  const uDep = await usuario("deposito", rolTodo.id);
  const uVer = await usuario("ver", rolVer.id);
  const dab = await c.proveedor.create({ data: { nombre: `${marca}-DAB`, creadoEnLocalId: dep.id } });

  async function producto(nombre, { costo, factor = 1, unidad = "unidad", codigo, descripcion, ...ficha }) {
    const base = await c.productoBase.create({
      data: {
        ...ficha,
        grupoId: grupo.id, creadoEnLocalId: dep.id, proveedor_id: dab.id, nombre: `${nombre} ${marca}`, factor_pack: factor,
        unidad_medida: unidad, precio_costo: costo, precio_venta: costo * 2, margen: 100, redondeo_100: false, activo: true,
      },
    });
    const pl = await c.productoLocal.create({ data: { localId: dep.id, baseId: base.id, activo: true, precio_costo: costo, precio_venta: costo * 2 } });
    await c.stockLocal.create({ data: { localId: dep.id, productoId: pl.id, cantidad: 10 } });
    await c.productoCodigoProveedor.create({
      data: { grupoId: grupo.id, proveedorId: dab.id, productoBaseId: base.id, codigoInterno: codigo, descripcionProveedor: descripcion, activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO" },
    });
    return { baseId: base.id, plId: pl.id, nombre: base.nombre };
  }
  // La cajita es el bulto de la ficha: 20 sobres. Dos juegos del mismo café:
  //
  //   · con el costo de la cajita AL DÍA ($6.700 y $4.250): el motor lee la
  //     caja de 10 cajitas solo, desde el arreglo de `deducirUnidad` (A0);
  //   · con el costo VIEJO ($6.000 y $3.800): el precio es 11,2 veces la
  //     cajita, la caja de 11 no cierra contra el subtotal impreso, y el motor
  //     sigue leyendo por cajita. Ahí se edita a mano (A).
  const cafe7AlDia = await producto("CAFE LA VIRGINIA 7G AL DIA", { costo: 6700, factor: 20, codigo: "CV7N", descripcion: "CAFE LA VIRGINIA 7G" });
  const cafe5AlDia = await producto("CAFE LA VIRGINIA 5G AL DIA", { costo: 4250, factor: 20, codigo: "CV5N", descripcion: "CAFE LA VIRGINIA 5G" });
  const cafe7 = await producto("CAFE LA VIRGINIA 7G", { costo: 6000, factor: 20, codigo: "CV7", descripcion: "CAFE LA VIRGINIA 7G" });
  const cafe5 = await producto("CAFE LA VIRGINIA 5G", { costo: 3800, factor: 20, codigo: "CV5", descripcion: "CAFE LA VIRGINIA 5G" });
  const galle = await producto("GALLETITAS X12", { costo: 12000, factor: 12, codigo: "GX12", descripcion: "GALLETITAS" });
  // Un fiambre que el depósito cuenta por kilo: la cantidad del papel son kilos.
  await producto("QUESO CREMOSO", { costo: 5000, unidad: "kg", codigo: "QC", descripcion: "QUESO CREMOSO", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 3, pesoEsFijo: false });
  ok("sembrado", true);

  let n = 0;
  const factura = (renglones) => {
    n += 1;
    return {
      proveedorId: dab.id, tipo: "A", puntoVenta: "0001", numero: `${String(Date.now()).slice(-6)}${n}`, fecha: "2026-12-16", localId: dep.id,
      total: Math.round(renglones.reduce((a, r) => a + r.subtotal, 0) * 100) / 100,
      renglones,
    };
  };
  /** Lo que la edición no puede tocar nunca. */
  const foto = async (pedidoId) => ({
    fichas: (await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true, factor_pack: true, unidad_medida: true, precio_costo: true, precio_venta: true, nombre: true } })).map((p) => json(p)),
    locales: (await c.productoLocal.findMany({ where: { localId: dep.id }, orderBy: { id: "asc" }, select: { id: true, precio_costo: true, precio_venta: true } })).map((p) => json(p)),
    stock: (await c.stockLocal.findMany({ where: { localId: dep.id }, orderBy: { productoId: "asc" }, select: { productoId: true, cantidad: true } })).map((s) => [s.productoId, String(s.cantidad)]),
    vinculos: (await c.productoCodigoProveedor.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true, productoBaseId: true, codigoInterno: true, activo: true, unidadesPorPresentacion: true } })).map((v) => json(v)),
    deudas: await c.cuentaPorPagarProveedor.count({ where: { pedidoProveedorId: pedidoId } }),
    movimientosStock: await c.movimientoStock.count({ where: { localId: dep.id } }).catch(() => null),
    estado: (await c.pedidoProveedor.findUnique({ where: { id: pedidoId }, select: { estado: true } })).estado,
  });
  /** Los números impresos del papel y el vínculo de cada renglón. */
  const papel = (pedidoId) =>
    c.comprobanteLinea.findMany({
      where: { comprobante: { pedidoId } },
      orderBy: { orden: "asc" },
      select: { id: true, orden: true, textoCrudo: true, codigoProveedor: true, cantidad: true, netoUnitario: true, subtotalImpreso: true, productoLocalId: true, pedidoDetalleId: true },
    }).then((ls) => ls.map((l) => json(l)));
  const lecturas = (pedidoId) =>
    c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" }, select: { unidadElegida: true, edicionDeLectura: true } });

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A0 · El motor lee solo la caja de 10 cajitas, con el costo al día");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([
      { codigoProveedor: "CV7N", descripcion: "CAFE LA VIRGINIA 7G", cantidad: 5, precioUnitario: 67355.7, subtotal: 336778.5 },
      { codigoProveedor: "CV5N", descripcion: "CAFE LA VIRGINIA 5G", cantidad: 7, precioUnitario: 42630.2, subtotal: 298411.4 },
    ]));
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 600));
    const pid = Number(prep.datos.recepcion.pedidoId);
    const ls = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId: pid } }, orderBy: { orden: "asc" }, select: { id: true, productoLocalId: true, unidadElegida: true } });
    igual("con su producto y sin lectura elegida a mano", ls.map((l) => [l.productoLocalId, l.unidadElegida]), [[cafe7AlDia.plId, null], [cafe5AlDia.plId, null]]);
    igual("al preparar ya son 50 y 70 cajitas, de a 200 sobres por caja",
      prep.datos.renglones?.map((r) => [r.cantidadEnBultos, r.factor?.unidadesPorCadaCosaDelPapel]), [[50, 200], [70, 200]]);
    const vista = await herramienta("editar_renglon_recepcion", uDep, {
      recepcion: pid, localId: dep.id, renglones: [{ lineaId: ls[0].id, factura: "bulto" }, { lineaId: ls[1].id, factura: "bulto" }],
    });
    requerir("la vista de edición da el antes", !vista.error && !!vista.datos?.renglones, vista.texto.slice(0, 600));
    igual("el antes: 50 y 70 bultos a $6.735,57 y $4.263,02, con los subtotales del papel",
      vista.datos.renglones.map((r) => [r.antes.cantidadEnBultos, r.antes.cantidadEnUnidades, r.antes.costoDelPapelPorBulto, r.antes.subtotal]),
      [[50, 1000, 6735.57, 336778.5], [70, 1400, 4263.02, 298411.4]]);
    const desdeLaPantalla = await c.comprobanteLinea.count({ where: { comprobante: { pedidoId: pid }, NOT: { unidadElegida: null } } });
    igual("la vista no escribió nada", desdeLaPantalla, 0);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("A · DAB #1104: café en cajas madre de 10 cajitas, dos renglones juntos");
  // ═════════════════════════════════════════════════════════════════════════
  let pedido1104;
  let lineas1104;
  {
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([
      { codigoProveedor: "CV7", descripcion: "CAFE LA VIRGINIA 7G", cantidad: 5, precioUnitario: 67355.7, subtotal: 336778.5 },
      { codigoProveedor: "CV5", descripcion: "CAFE LA VIRGINIA 5G", cantidad: 7, precioUnitario: 42630.2, subtotal: 298411.4 },
    ]));
    requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 600));
    pedido1104 = Number(prep.datos.recepcion.pedidoId);
    lineas1104 = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId: pedido1104 } }, orderBy: { orden: "asc" }, select: { id: true, productoLocalId: true } });
    igual("los dos renglones quedan con su producto", lineas1104.map((l) => l.productoLocalId), [cafe7.plId, cafe5.plId]);
    igual("con el costo viejo, el motor lo lee por cajita: 5 y 7 bultos",
      prep.datos.renglones?.map((r) => [r.cantidadEnBultos, r.factor?.unidadesPorCadaCosaDelPapel]), [[5, 20], [7, 20]]);

    const antes = await foto(pedido1104);
    const papelAntes = await papel(pedido1104);
    const lecturaAntes = await lecturas(pedido1104);
    const args = {
      recepcion: pedido1104,
      localId: dep.id,
      motivo: "Son cajas madre de 10 cajitas",
      renglones: [
        { lineaId: lineas1104[0].id, factura: "caja", bultosPorCaja: 10 },
        { lineaId: lineas1104[1].id, factura: "bulto", cantidad: 70, costo: "4.263,02", costoEs: "bulto" },
      ],
    };
    const sinPermiso = await herramienta("editar_renglon_recepcion", uVer, args);
    ok("sin el permiso de recibir, no corre", sinPermiso.error, sinPermiso.texto.slice(0, 200));

    const vista = await herramienta("editar_renglon_recepcion", uDep, args);
    requerir("la previsualización da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 800));
    const [r7, r5] = vista.datos.renglones;
    igual("7 g después: 50 bultos, 1.000 unidades, $6.735,57 el bulto, subtotal $336.778,50",
      [r7.despues.cantidadEnBultos, r7.despues.cantidadEnUnidades, r7.despues.costoDelPapelPorBulto, r7.despues.subtotal], [50, 1000, 6735.57, 336778.5]);
    igual("5 g después: 70 bultos, 1.400 unidades, $4.263,02 el bulto, subtotal $298.411,40",
      [r5.despues.cantidadEnBultos, r5.despues.cantidadEnUnidades, r5.despues.costoDelPapelPorBulto, r5.despues.subtotal], [70, 1400, 4263.02, 298411.4]);
    igual("y el antes de cada uno, con el mismo subtotal", [r7.antes.subtotal, r5.antes.subtotal], [336778.5, 298411.4]);
    ok("con el % contra el ERP antes y después", r7.antes.diferenciaContraElErpPct != null && r7.despues.diferenciaContraElErpPct != null && Math.abs(r7.despues.diferenciaContraElErpPct) < Math.abs(r7.antes.diferenciaContraElErpPct), json([r7.antes.diferenciaContraElErpPct, r7.despues.diferenciaContraElErpPct]));
    console.log("    7 g antes/después:", json(r7.antes), "→", json(r7.despues));
    igual("se guardaría la caja de 10 cajitas de 20: PACK_200", [r7.seGuarda.unidadElegida, r5.seGuarda.unidadElegida], ["PACK_200", "PACK_200"]);
    igual("la previsualización no escribió nada", [await lecturas(pedido1104), await papel(pedido1104), await foto(pedido1104)], [lecturaAntes, papelAntes, antes]);

    const ajena = await herramienta("editar_renglon_recepcion", uDep, { ...args, renglones: [args.renglones[0]], confirmacionId: vista.datos.confirmacionId });
    ok("con otros argumentos, ese confirmacionId no aplica", ajena.error && /cambió|argumentos|previsualiz/i.test(ajena.texto), ajena.texto.slice(0, 300));
    const vista2 = await herramienta("editar_renglon_recepcion", uDep, args);
    const hecho = await herramienta("editar_renglon_recepcion", uDep, { ...args, confirmacionId: vista2.datos?.confirmacionId });
    requerir("se aplica", !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 600));
    const otraVez = await herramienta("editar_renglon_recepcion", uDep, { ...args, confirmacionId: vista2.datos?.confirmacionId });
    ok("el mismo confirmacionId no sirve dos veces", otraVez.error, otraVez.texto.slice(0, 200));
    const despues = await lecturas(pedido1104);
    igual("queda la lectura PACK_200 en los dos renglones", despues.map((l) => l.unidadElegida), ["PACK_200", "PACK_200"]);
    ok("con lo que había antes, para deshacer", despues.every((l) => l.edicionDeLectura?.anterior && "unidadElegida" in l.edicionDeLectura.anterior), json(despues));
    igual("los números impresos y el vínculo no se tocaron", await papel(pedido1104), papelAntes);
    igual("ni la ficha, ni el stock, ni costos, precios, vínculos, deuda o estado", await foto(pedido1104), antes);

    const bit = await c.auditoriaBitacora.findMany({ where: { accion: "pedido.editar_renglon", entidadId: String(pedido1104) }, select: { cambios: true, origen: true, usuarioId: true } });
    igual("una fila en la Bitácora, con origen MCP y quién", bit.map((b) => [b.origen, b.usuarioId]), [["MCP", uDep.id]]);
    ok("que nombra los renglones con el antes y el después", json(bit[0]?.cambios).includes("Renglón 1 (CAFE LA VIRGINIA 7G)") && json(bit[0]?.cambios).includes("50 bultos") && json(bit[0]?.cambios).includes("cajas madre"), json(bit[0]?.cambios).slice(0, 500));
    const consulta = await herramienta("consultar_bitacora", uDep, { accion: "pedido.editar_renglon" });
    ok("y consultar_bitacora la muestra", !consulta.error && consulta.texto.includes("pedido.editar_renglon"), consulta.texto.slice(0, 300));

    const conf = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: pedido1104 });
    ok("la confirmación (solo vista previa) ya ve 50 y 70 bultos", !conf.error && /50/.test(conf.texto) && /70/.test(conf.texto), conf.texto.slice(0, 600));
    console.log("    vista previa de confirmar:", conf.texto.slice(0, 900));
    igual("y la recepción sigue preparada", (await foto(pedido1104)).estado, "ENVIADO");

    // ── Deshacer y volver a editar ─────────────────────────────────────
    const des = await enDosPasos("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedido1104, localId: dep.id });
    requerir("se previsualiza deshacer", !!des.vista.datos?.confirmacionId, des.vista.texto.slice(0, 400));
    igual("la vista dice que vuelven a 5 y 7 bultos", des.vista.datos.renglones.map((r) => r.despues.cantidadEnBultos), [5, 7]);
    requerir("se deshace", des.hecho && !des.hecho.error && des.hecho.datos?.aplicado === true, des.hecho?.texto.slice(0, 400));
    igual("los renglones vuelven a lo que tenían", await lecturas(pedido1104), lecturaAntes);
    igual("y nada más cambió", [await papel(pedido1104), await foto(pedido1104)], [papelAntes, antes]);
    igual("queda en la Bitácora", await c.auditoriaBitacora.count({ where: { accion: "pedido.deshacer_edicion_renglon", entidadId: String(pedido1104) } }), 1);
    const nada = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedido1104, localId: dep.id });
    ok("sin ediciones, deshacer no tiene nada que hacer", nada.error && /no tiene renglones editados/.test(nada.texto), nada.texto.slice(0, 200));

    const de2 = await enDosPasos("editar_renglon_recepcion", uDep, args);
    requerir("se vuelve a editar", de2.hecho && de2.hecho.datos?.aplicado === true, (de2.hecho ?? de2.vista).texto.slice(0, 400));
    igual("y queda editado", (await lecturas(pedido1104)).map((l) => l.unidadElegida), ["PACK_200", "PACK_200"]);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("B · Bulto y unidad suelta, sobre un pack de 12");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([{ codigoProveedor: "GX12", descripcion: "GALLETITAS", cantidad: 24, precioUnitario: 1000, subtotal: 24000 }]));
    requerir("se prepara", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const [l] = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, select: { id: true } });
    const antes = await foto(pedidoId);
    const porBulto = await enDosPasos("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "bulto" }] });
    requerir("por bulto se aplica", porBulto.hecho?.datos?.aplicado === true, (porBulto.hecho ?? porBulto.vista).texto.slice(0, 400));
    const d = porBulto.vista.datos.renglones[0].despues;
    igual("por bulto: 24 bultos, 288 unidades, $1.000 el bulto", [d.cantidadEnBultos, d.cantidadEnUnidades, d.costoDelPapelPorBulto, d.subtotal], [24, 288, 1000, 24000]);
    const porUnidad = await enDosPasos("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "unidad", costo: 1000, costoEs: "unidad" }] });
    requerir("por unidad se aplica", porUnidad.hecho?.datos?.aplicado === true, (porUnidad.hecho ?? porUnidad.vista).texto.slice(0, 400));
    const u = porUnidad.vista.datos.renglones[0].despues;
    igual("por unidad: 2 bultos, 24 unidades, $12.000 el bulto", [u.cantidadEnBultos, u.cantidadEnUnidades, u.costoDelPapelPorBulto, u.subtotal], [2, 24, 12000, 24000]);
    igual("queda POR_UNIDAD", (await lecturas(pedidoId)).map((x) => x.unidadElegida), ["POR_UNIDAD"]);
    igual("sin tocar ficha, stock, costos ni deuda", await foto(pedidoId), antes);
    const des = await enDosPasos("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, lineaIds: [l.id] });
    ok("deshacer vuelve a antes de la PRIMERA edición", des.hecho?.datos?.aplicado === true, (des.hecho ?? des.vista).texto.slice(0, 300));
    igual("sin lectura elegida, como al prepararla", (await lecturas(pedidoId)).map((x) => [x.unidadElegida, x.edicionDeLectura]), [[null, null]]);

    const mal = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "bulto", costo: 1100, costoEs: "bulto" }] });
    ok("si el costo no cierra con el subtotal, lo dice con el número y no da confirmacionId", mal.error && !mal.datos?.confirmacionId && /\$26\.400,00/.test(mal.texto) && /\$24\.000,00/.test(mal.texto), mal.texto.slice(0, 300));
    const noEntera = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "unidad", cantidad: 30 }] });
    ok("si no da una cantidad entera por cada cosa del papel, no se aplica", noEntera.error && /entera/.test(noEntera.texto), noEntera.texto.slice(0, 300));
    const sinCaja = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "caja" }] });
    ok("una caja sin cuántos bultos trae, se pide", sinCaja.error && /bultosPorCaja/.test(sinCaja.texto), sinCaja.texto.slice(0, 300));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("C · Producto por peso, con los kilos con coma");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([{ codigoProveedor: "QC", descripcion: "QUESO CREMOSO", cantidad: 12.345, precioUnitario: 5000, subtotal: 61725 }]));
    requerir("se prepara", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const [l] = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, select: { id: true } });
    const antes = await foto(pedidoId);
    const igualKilos = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "kilo", cantidad: "12,345", costo: "5.000", costoEs: "kilo" }] });
    ok("12,345 kg a $5.000 cierra con el papel: ya se lee así, no hay nada que editar", igualKilos.error && /ya se leen así/.test(igualKilos.texto), igualKilos.texto.slice(0, 300));
    const otrosKilos = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "kilo", cantidad: "12,5" }] });
    ok("otros kilos no se ponen desde acá: dice cuáles dice el papel", otrosKilos.error && /12,345 kg/.test(otrosKilos.texto), otrosKilos.texto.slice(0, 300));
    const costoMal = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "kilo", costo: "5.100,00", costoEs: "kilo" }] });
    ok("un costo por kilo que no cierra, lo dice", costoMal.error && /no cierra/.test(costoMal.texto), costoMal.texto.slice(0, 300));
    const porBulto = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "bulto" }] });
    ok("un producto por kilo no se pasa a bulto", porBulto.error && /por kilo/.test(porBulto.texto), porBulto.texto.slice(0, 300));
    igual("nada cambió", await foto(pedidoId), antes);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("D · Rechazos: confirmacionId de otra herramienta o vencido, recepción confirmada");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const args = { recepcion: pedido1104, localId: dep.id, renglones: [{ lineaId: lineas1104[0].id, factura: "bulto" }, { lineaId: lineas1104[1].id, factura: "bulto" }] };
    const delDeshacer = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedido1104, localId: dep.id });
    requerir("hay una vista de deshacer", !!delDeshacer.datos?.confirmacionId, delDeshacer.texto.slice(0, 300));
    const cruzada = await herramienta("editar_renglon_recepcion", uDep, { ...args, confirmacionId: delDeshacer.datos.confirmacionId });
    ok("el confirmacionId de deshacer no sirve para editar", cruzada.error, cruzada.texto.slice(0, 300));
    const v = await herramienta("editar_renglon_recepcion", uDep, args);
    requerir("vista de editar", !!v.datos?.confirmacionId, v.texto.slice(0, 300));
    // El vencimiento se adelanta en la confirmación del MCP: es lo que pasa a los 10 minutos.
    const u = await c.mcpConfirmacion.findFirst({ where: { herramienta: "editar_renglon_recepcion" }, orderBy: { id: "desc" }, select: { id: true } });
    await c.mcpConfirmacion.update({ where: { id: u.id }, data: { venceEn: new Date(Date.now() - 60_000) } });
    const vencida = await herramienta("editar_renglon_recepcion", uDep, { ...args, confirmacionId: v.datos.confirmacionId });
    ok("un confirmacionId vencido no aplica", vencida.error && vencida.texto === MOTIVO_CONFIRMACION.VENCIDA, vencida.texto);
    igual("la #1104 sigue editada", (await lecturas(pedido1104)).map((l) => l.unidadElegida), ["PACK_200", "PACK_200"]);

    // Una recepción confirmada: se confirma la de galletitas por el camino de siempre.
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([{ codigoProveedor: "GX12", descripcion: "GALLETITAS", cantidad: 2, precioUnitario: 12000, subtotal: 24000 }]));
    const pedidoId = Number(prep.datos?.recepcion?.pedidoId);
    const [l] = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, select: { id: true } });
    const conf = await enDosPasos("confirmar_recepcion", uDep, { localId: dep.id, recepcion: pedidoId });
    requerir("se confirma la recepción", conf.hecho && !conf.hecho.error, (conf.hecho ?? conf.vista).texto.slice(0, 400));
    const tarde = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: l.id, factura: "unidad" }] });
    ok("una recepción confirmada no se edita", tarde.error && /confirmada/.test(tarde.texto), tarde.texto.slice(0, 300));
    const tardeDes = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    ok("ni se deshace", tardeDes.error && /confirmada/.test(tardeDes.texto), tardeDes.texto.slice(0, 300));
    const noExiste = await herramienta("editar_renglon_recepcion", uDep, { recepcion: 99999999, localId: dep.id, renglones: [{ lineaId: l.id, factura: "unidad" }] });
    ok("una recepción que no existe, lo dice", noExiste.error && /No existe/.test(noExiste.texto), noExiste.texto.slice(0, 300));
    const ajeno = await herramienta("editar_renglon_recepcion", uDep, { recepcion: pedido1104, localId: dep.id, renglones: [{ lineaId: l.id, factura: "unidad" }] });
    ok("un renglón de otra recepción, lo dice", ajeno.error && /no es de la recepción/.test(ajeno.texto), ajeno.texto.slice(0, 300));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("F · El motivo no entra en la huella; un renglón cambiado sí");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // En pruebas, el chat mandó el motivo solo al confirmar y las dos
    // herramientas contestaban "Los datos cambiaron desde la previsualización".
    const prep = await herramienta("preparar_recepcion_factura", uDep, factura([
      { codigoProveedor: "GX12", descripcion: "GALLETITAS", cantidad: 24, precioUnitario: 1000, subtotal: 24000 },
      { codigoProveedor: "CV7", descripcion: "CAFE LA VIRGINIA 7G", cantidad: 5, precioUnitario: 67355.7, subtotal: 336778.5 },
    ]));
    requerir("se prepara", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const [lg, lc] = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { orden: "asc" }, select: { id: true } });
    const motivoDe = async (accion) =>
      (await c.auditoriaBitacora.findMany({ where: { accion, entidadId: String(pedidoId) }, orderBy: { id: "asc" }, select: { cambios: true } })).map((b) => json(b.cambios));
    const base = { recepcion: pedidoId, localId: dep.id, renglones: [{ lineaId: lg.id, factura: "unidad" }] };

    // Editar: sin motivo al previsualizar, con motivo al confirmar.
    const v1 = await herramienta("editar_renglon_recepcion", uDep, base);
    requerir("previsualiza sin motivo", !v1.error && !!v1.datos?.confirmacionId, v1.texto.slice(0, 300));
    const h1 = await herramienta("editar_renglon_recepcion", uDep, { ...base, motivo: "Lo dijo el chofer", confirmacionId: v1.datos.confirmacionId });
    ok("editar: con el motivo solo al confirmar, aplica", !h1.error && h1.datos?.aplicado === true, h1.texto.slice(0, 300));
    ok("y el motivo del segundo paso queda en la Bitácora", (await motivoDe("pedido.editar_renglon")).some((x) => x.includes("Lo dijo el chofer")));

    // Deshacer: igual.
    const d1 = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    const dh1 = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, motivo: "Me equivoqué", confirmacionId: d1.datos?.confirmacionId });
    ok("deshacer: con el motivo solo al confirmar, aplica", !dh1.error && dh1.datos?.aplicado === true, dh1.texto.slice(0, 300));
    ok("y queda en la Bitácora", (await motivoDe("pedido.deshacer_edicion_renglon")).some((x) => x.includes("Me equivoqué")));

    // Con motivo al previsualizar y sin él al confirmar: vale el de la vista.
    const v2 = await herramienta("editar_renglon_recepcion", uDep, { ...base, motivo: "Dicho al ver" });
    const h2 = await herramienta("editar_renglon_recepcion", uDep, { ...base, confirmacionId: v2.datos?.confirmacionId });
    ok("sin motivo al confirmar, aplica", !h2.error && h2.datos?.aplicado === true, h2.texto.slice(0, 300));
    ok("con el motivo de la previsualización", (await motivoDe("pedido.editar_renglon")).some((x) => x.includes("Dicho al ver")));
    const d2 = await enDosPasos("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    requerir("se deshace para seguir", d2.hecho?.datos?.aplicado === true, (d2.hecho ?? d2.vista).texto.slice(0, 300));

    // Un renglón cambiado entre previsualizar y confirmar: sigue rechazando.
    const v3 = await herramienta("editar_renglon_recepcion", uDep, base);
    const otroRenglon = { ...base, renglones: [{ lineaId: lc.id, factura: "caja", bultosPorCaja: 10 }] };
    const h3 = await herramienta("editar_renglon_recepcion", uDep, { ...otroRenglon, motivo: "x", confirmacionId: v3.datos?.confirmacionId });
    ok("con otro renglón al confirmar, rechaza", h3.error && /cambiaron desde la previsualización/.test(h3.texto), h3.texto.slice(0, 300));
    const v4 = await herramienta("editar_renglon_recepcion", uDep, base);
    const otraLectura = { ...base, renglones: [{ lineaId: lg.id, factura: "bulto" }] };
    const h4 = await herramienta("editar_renglon_recepcion", uDep, { ...otraLectura, confirmacionId: v4.datos?.confirmacionId });
    ok("con el mismo renglón leído de otra forma, rechaza", h4.error && /cambiaron desde la previsualización/.test(h4.texto), h4.texto.slice(0, 300));
    // Y el renglón cambiado en la base entre los dos pasos (otra edición
    // aplicada en el medio): la huella lo ve.
    const v5 = await herramienta("editar_renglon_recepcion", uDep, base);
    const enElMedio = await enDosPasos("editar_renglon_recepcion", uDep, { ...base, renglones: [{ lineaId: lg.id, factura: "unidad" }, { lineaId: lc.id, factura: "caja", bultosPorCaja: 10 }] });
    requerir("otra edición en el medio", enElMedio.hecho?.datos?.aplicado === true, (enElMedio.hecho ?? enElMedio.vista).texto.slice(0, 300));
    const h5 = await herramienta("editar_renglon_recepcion", uDep, { ...base, motivo: "tarde", confirmacionId: v5.datos?.confirmacionId });
    ok("con el renglón cambiado en la base, rechaza aunque el motivo sea nuevo", h5.error && /cambiaron desde la previsualización|ya se leen así/.test(h5.texto), h5.texto.slice(0, 300));
    const dv = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    await herramienta("editar_renglon_recepcion", uDep, { ...base, renglones: [{ lineaId: lc.id, factura: "bulto" }] }).then((v) =>
      herramienta("editar_renglon_recepcion", uDep, { ...base, renglones: [{ lineaId: lc.id, factura: "bulto" }], confirmacionId: v.datos?.confirmacionId }));
    const dh = await herramienta("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, motivo: "y", confirmacionId: dv.datos?.confirmacionId });
    ok("deshacer: con un renglón cambiado en el medio, rechaza", dh.error && /cambiaron desde la previsualización/.test(dh.texto), dh.texto.slice(0, 300));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("E · Por /api/mcp, como el chat: tools/list y tools/call");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // El camino de Claude y de ChatGPT: token del OAuth del ERP, `tools/list`,
    // la validación del cliente contra el esquema publicado, y `tools/call`.
    const mcp = clienteDelMcp(c, { prefijo: "ci-editar-renglon", dosPasos: new Set() });
    const res = await rutaMcp.POST(new NextRequest(recursoMcp(), {
      method: "POST",
      headers: { authorization: `Bearer ${await mcp.tokenDe(uDep)}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }));
    const lista = (await res.json())?.result?.tools ?? [];
    const porNombre = Object.fromEntries(lista.map((t) => [t.name, t]));
    const cuatro = ["previsualizar_editar_renglon_recepcion", "editar_renglon_recepcion", "previsualizar_deshacer_edicion_renglon_recepcion", "deshacer_edicion_renglon_recepcion"];
    igual("tools/list publica las cuatro", cuatro.filter((n) => porNombre[n]), cuatro);
    igual("las de previsualizar son de solo lectura (ChatGPT no pide permiso para verlas)",
      cuatro.map((n) => porNombre[n]?.annotations?.readOnlyHint === true), [true, false, true, false]);
    igual("las que aplican piden el confirmacionId", cuatro.map((n) => (porNombre[n]?.inputSchema?.required ?? []).includes("confirmacionId")), [false, true, false, true]);

    const prep = await mcp.porElMcp("preparar_recepcion_factura", uDep, factura([{ codigoProveedor: "GX12", descripcion: "GALLETITAS", cantidad: 24, precioUnitario: 1000, subtotal: 24000 }]));
    requerir("se prepara por la ruta", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 400));
    const pedidoId = Number(prep.datos.recepcion.pedidoId);
    const [l] = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, select: { id: true } });
    const antes = await foto(pedidoId);
    const args = { recepcion: pedidoId, localId: dep.id, motivo: "Por la ruta", renglones: [{ lineaId: l.id, factura: "unidad", costo: 1000, costoEs: "unidad" }] };
    const vista = await mcp.porElMcp("previsualizar_editar_renglon_recepcion", uDep, args);
    requerir("tools/call previsualizar_editar_renglon_recepcion da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 400));
    const hecho = await mcp.porElMcp("editar_renglon_recepcion", uDep, { ...args, confirmacionId: vista.datos.confirmacionId });
    ok("tools/call editar_renglon_recepcion aplica", !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 400));
    igual("queda POR_UNIDAD", (await lecturas(pedidoId)).map((x) => x.unidadElegida), ["POR_UNIDAD"]);
    const sinId = await mcp.porElMcp("editar_renglon_recepcion", uDep, args);
    ok("sin confirmacionId, la que aplica no corre", sinId.error, sinId.texto.slice(0, 200));
    const dv = await mcp.porElMcp("previsualizar_deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id });
    requerir("tools/call previsualizar_deshacer_edicion_renglon_recepcion da confirmacionId", !dv.error && !!dv.datos?.confirmacionId, dv.texto.slice(0, 400));
    const dh = await mcp.porElMcp("deshacer_edicion_renglon_recepcion", uDep, { recepcion: pedidoId, localId: dep.id, confirmacionId: dv.datos.confirmacionId });
    ok("tools/call deshacer_edicion_renglon_recepcion deshace", !dh.error && dh.datos?.aplicado === true, dh.texto.slice(0, 400));
    igual("vuelve a como se preparó", (await lecturas(pedidoId)).map((x) => [x.unidadElegida, x.edicionDeLectura]), [[null, null]]);
    igual("y nada más cambió", await foto(pedidoId), antes);
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.message ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const f of fallas) console.log(`  ✗ ${f}`);
  process.exit(1);
}
