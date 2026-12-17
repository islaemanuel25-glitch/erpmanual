// CONSULTAR UNA RECEPCIÓN PREPARADA DESDE EL CHAT, CONTRA POSTGRES (2026-12-16).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- mcpRecepcionPreparada
//
// Todo por `/api/mcp` (tools/list + tools/call), como el chat. La recepción se
// prepara con preparar_recepcion_factura: nada se escribe a mano para simular
// una operación.
//
//   A. El #1104 de DAB (café 7 g y 5 g en cajas madre de 10 cajitas), con un
//      renglón sin vincular y un queso por kilo: lineaId, lectura del motor en
//      unidad / bulto / kilo, resumen, y "qué lo impide" igual a
//      previsualizar_confirmar_recepcion.
//   B. Los números contra la pantalla SIN navegador: la conciliación que usa
//      Recibir mercadería, y el "antes" de editar_renglon_recepcion.
//   C. Editada a mano a caja de 10 bultos: la consulta lo dice.
//   D. Paginación con el resumen sobre todos.
//   E. Una recepción que se puede confirmar: coincide con la previsualización.
//   F. Solo lectura: nada cambia en la base, ni la Bitácora. Y otra empresa no la ve.
//   G. Los dos Granix del #1104, que el depósito cuenta por pieza: el subtotal
//      impreso está, así que el motivo no puede decir que falta.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-recepcion-preparada-0123456789abcdef";
process.env.MCP_HABILITADO = "1";
process.env.MCP_ESCRITURA = "1";

const { clienteDelMcp, DOS_PASOS_DE_STOCK } = await import("./lib/porLaRutaDelMcp.mjs");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { elegirUbicacion, llamarRuta, pedidoComoElUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { GET: rutaConciliacion } = await import("../../app/api/compras-proveedor/conciliacion/[pedidoId]/route.js");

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

const marca = `ci-consrec-${Date.now()}`;
const mcp = clienteDelMcp(c, { prefijo: marca, dosPasos: new Set([...DOS_PASOS_DE_STOCK, "editar_renglon_recepcion", "confirmar_recepcion"]) });
const ORIGEN = "http://ci";

/** La ruta que usa la pantalla, como el usuario, en la ubicación pedida. */
async function comoLaPantalla(usuario, localId, handler, ruta, parametros, params) {
  const u = await leerUsuario(c, usuario.id);
  const eleccion = await elegirUbicacion({ usuario: u, origen: ORIGEN, localId });
  return llamarRuta(handler, pedidoComoElUsuario({ usuario: u, origen: ORIGEN, ruta, parametros: { ...parametros, localId }, contexto: eleccion.contexto }), params);
}

try {
  seccion("Siembra");
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-dep`, email: `${marca}-dep@ci.local`, passwordHash: "x", rolId: rolTodo.id, localId: dep.id, activo: true } });
  // Otra empresa, con su depósito y un usuario de ahí.
  const grupo2 = await c.grupo.create({ data: { nombre: `${marca}-grupo2` } });
  const dep2 = await c.local.create({ data: { nombre: `${marca}-deposito2`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo2.id, localId: dep2.id } });
  const rolVer = await c.rol.create({ data: { nombre: `${marca}-ver`, permisos: ["compras.ver", "compras.recibir", "productos.ver"] } });
  const uAjeno = await c.usuario.create({ data: { nombre: `${marca}-ajeno`, email: `${marca}-ajeno@ci.local`, passwordHash: "x", rolId: rolVer.id, localId: dep2.id, activo: true } });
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
  const cafe7 = await producto("CAFE LA VIRGINIA 7G", { costo: 6000, factor: 20, codigo: "CV7", descripcion: "CAFE LA VIRGINIA 7G" });
  const cafe5 = await producto("CAFE LA VIRGINIA 5G", { costo: 3800, factor: 20, codigo: "CV5", descripcion: "CAFE LA VIRGINIA 5G" });
  await producto("GALLETITAS X12", { costo: 12000, factor: 12, codigo: "GX12", descripcion: "GALLETITAS" });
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
  const consultar = (args, u = uDep) => mcp.porElMcp("consultar_recepcion_preparada", u, args);
  /** Todo lo que una consulta no puede cambiar. */
  const foto = async (pedidoId) => ({
    lineas: (await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId } }, orderBy: { id: "asc" } })).map((l) => json(l)),
    comprobantes: (await c.comprobanteProveedor.findMany({ where: { pedidoId }, orderBy: { id: "asc" } })).map((x) => json(x)),
    pedido: json(await c.pedidoProveedor.findUnique({ where: { id: pedidoId } })),
    detalles: (await c.pedidoProveedorDetalle.findMany({ where: { pedidoId }, orderBy: { id: "asc" } })).map((x) => json(x)),
    fichas: (await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" } })).map((x) => json(x)),
    stock: (await c.stockLocal.findMany({ where: { localId: dep.id }, orderBy: { id: "asc" } })).map((x) => json(x)),
    deudas: await c.cuentaPorPagarProveedor.count({ where: { pedidoProveedorId: pedidoId } }),
    bitacora: await c.auditoriaBitacora.count(),
    confirmaciones: await c.mcpConfirmacion.count(),
  });

  seccion("A · #1104 de DAB, con un renglón sin vincular y un queso por kilo");
  const prep = await mcp.porElMcp("preparar_recepcion_factura", uDep, factura([
    { codigoProveedor: "CV7", descripcion: "CAFE LA VIRGINIA 7G", cantidad: 5, precioUnitario: 67355.7, subtotal: 336778.5 },
    { codigoProveedor: "CV5", descripcion: "CAFE LA VIRGINIA 5G", cantidad: 7, precioUnitario: 42630.2, subtotal: 298411.4 },
    { codigoProveedor: "ZZZ9", descripcion: "PRODUCTO QUE NO EXISTE", cantidad: 3, precioUnitario: 1000, subtotal: 3000 },
    { codigoProveedor: "QC", descripcion: "QUESO CREMOSO", cantidad: 2.5, precioUnitario: 5200, subtotal: 13000 },
  ]));
  requerir("se prepara la recepción", !prep.error && !!prep.datos?.recepcion?.pedidoId, prep.texto.slice(0, 600));
  const pid = Number(prep.datos.recepcion.pedidoId);
  const lineas = await c.comprobanteLinea.findMany({ where: { comprobante: { pedidoId: pid } }, orderBy: { orden: "asc" }, select: { id: true, productoLocalId: true } });

  const antes = await foto(pid);
  const r = await consultar({ recepcion: pid, localId: dep.id });
  requerir("la consulta contesta", !r.error && r.datos?.ok === true, r.texto.slice(0, 800));
  igual("los lineaId son los renglones del papel, en orden", r.datos.renglones.map((x) => x.lineaId), lineas.map((l) => l.id));
  const [c7, c5, sinV, queso] = r.datos.renglones;
  igual("café 7 g: código, cantidad y precio impresos", [c7.codigoProveedor, c7.impreso.cantidad, c7.impreso.subtotal], ["CV7", 5, 336778.5]);
  igual("café 7 g con costo viejo: el motor lo lee por bulto de 20 — 5 bultos, 100 unidades",
    [c7.lecturaDelMotor.factura, c7.lecturaDelMotor.bultos, c7.lecturaDelMotor.unidades], ["bulto", 5, 100]);
  igual("costo del ERP antes $6.000 el bulto, del papel $67.355,70", [c7.costo.escala, c7.costo.delErpAntes, c7.costo.delPapel], ["bulto", 6000, 67355.7]);
  ok("con % de diferencia y fuera de la variación normal", c7.costo.diferenciaPct > 1000 && !!c7.costo.fueraDeLaVariacion, json(c7.costo));
  ok("café 5 g vinculado", c5.producto?.productoId === cafe5.baseId, json(c5.producto));
  igual("el que no existe dice 'falta vincular', sin costo del ERP inventado", [sinV.producto, sinV.costo?.delErpAntes?.sinDato], ["falta vincular", true]);
  igual("el queso se lee por kilo, con los kilos del papel", [queso.lecturaDelMotor.factura, queso.lecturaDelMotor.kilos, queso.costo?.escala], ["kilo", 2.5, "kilo"]);
  igual("el papel: tipo A, 0001, total impreso y cierra", [r.datos.comprobantes[0].tipo, r.datos.comprobantes[0].puntoVenta, r.datos.comprobantes[0].totalImpreso], ["A", "0001", 651189.9]);
  igual("resumen: 4 renglones, 1 sin vincular", [r.datos.resumen.renglones, r.datos.resumen.sinVincular], [4, 1]);
  igual("nada editado a mano todavía", r.datos.renglones.map((x) => x.editadaAMano), [false, false, false, false]);
  ok("no se puede confirmar y dice qué lo impide", r.datos.resumen.confirmar.sePuede === false && /no tiene producto vinculado/.test(r.datos.resumen.confirmar.queLoImpide), json(r.datos.resumen.confirmar));
  const prev = await mcp.porElMcp("previsualizar_confirmar_recepcion", uDep, { recepcion: pid, localId: dep.id });
  ok("lo que lo impide es el texto de previsualizar_confirmar_recepcion", prev.error && prev.texto.includes(r.datos.resumen.confirmar.queLoImpide.replace("Para confirmar_recepcion: ", "").slice(0, 120)), prev.texto.slice(0, 300));

  seccion("B · Los números contra la pantalla, sin navegador");
  const pantalla = await comoLaPantalla(uDep, dep.id, rutaConciliacion, `/api/compras-proveedor/conciliacion/${pid}`, {}, { pedidoId: String(pid) });
  requerir("la ruta de Recibir mercadería contesta", pantalla.status === 200 && pantalla.datos?.ok, json(pantalla.datos).slice(0, 300));
  const filas = pantalla.datos.grupos.flatMap((g) => g.filas ?? []);
  igual("los mismos renglones que la pantalla", r.datos.renglones.map((x) => x.lineaId).sort(), filas.map((f) => f.lineaId).sort());
  igual("el mismo total impreso y a pagar", [r.datos.comprobantes[0].totalImpreso, r.datos.comprobantes[0].totalAPagar],
    [pantalla.datos.grupos[0].comprobante.totalDelPapel, pantalla.datos.grupos[0].comprobante.totalAPagar]);
  ok("la pantalla sin renglones=1 no recibe nada nuevo", pantalla.datos.renglones === undefined, Object.keys(pantalla.datos).join(","));
  igual("la misma variación normal del proveedor", r.datos.resumen.variacionNormalPct, pantalla.datos.proveedor.variacionNormalPct);
  const vista = await mcp.porElMcp("previsualizar_editar_renglon_recepcion", uDep, {
    recepcion: pid, localId: dep.id, renglones: [{ lineaId: lineas[0].id, factura: "caja", bultosPorCaja: 10 }, { lineaId: lineas[1].id, factura: "bulto" }],
  });
  requerir("la edición previsualiza", !vista.error && !!vista.datos?.renglones, vista.texto.slice(0, 400));
  igual("bultos, unidades y costos iguales al 'antes' de editar_renglon_recepcion",
    [c7, c5].map((x) => [x.lecturaDelMotor.bultos, x.lecturaDelMotor.unidades, x.costo.delPapel, x.costo.proponeElMotor, x.costo.delErpAntes, x.costo.diferenciaPct]),
    vista.datos.renglones.map((x) => [x.antes.cantidadEnBultos, x.antes.cantidadEnUnidades, x.antes.costoDelPapelPorBulto, x.antes.costoPorBulto, x.antes.costoDelErpPorBulto, x.antes.diferenciaContraElErpPct]));

  seccion("F · Solo lectura, y otra empresa no la ve");
  const despues = await foto(pid);
  // La previsualización de editar sí crea su confirmación: se descuenta.
  igual("ni el papel, ni el pedido, ni stock, ni costos, ni Bitácora cambiaron", { ...despues, confirmaciones: null }, { ...antes, confirmaciones: null });
  igual("las confirmaciones solo crecieron por la previsualización de editar", despues.confirmaciones - antes.confirmaciones, 1);
  const ajeno = await consultar({ recepcion: pid }, uAjeno);
  ok("un usuario de otra empresa no la ve", ajeno.error && !ajeno.texto.includes("CAFE"), ajeno.texto.slice(0, 200));

  seccion("C · Editada a mano a caja de 10 bultos");
  const ed = await mcp.enDos("editar_renglon_recepcion", uDep, {
    recepcion: pid, localId: dep.id, renglones: [{ lineaId: lineas[0].id, factura: "caja", bultosPorCaja: 10 }, { lineaId: lineas[1].id, factura: "caja", bultosPorCaja: 10 }],
  });
  requerir("se edita", ed.hecho && !ed.hecho.error, (ed.hecho ?? ed.vista).texto.slice(0, 400));
  const r2 = await consultar({ recepcion: pid, localId: dep.id });
  igual("ahora: caja de 10 bultos, 50 bultos, 1.000 unidades, $6.735,57 el bulto",
    [r2.datos.renglones[0].lecturaDelMotor.factura, r2.datos.renglones[0].lecturaDelMotor.bultosPorCaja, r2.datos.renglones[0].lecturaDelMotor.bultos, r2.datos.renglones[0].lecturaDelMotor.unidades, r2.datos.renglones[0].costo.delPapel],
    ["caja", 10, 50, 1000, 6735.57]);
  ok("y dice que lo editó una persona", !!r2.datos.renglones[0].editadaAMano?.lectura, json(r2.datos.renglones[0].editadaAMano));
  igual("resumen: 2 editados a mano", r2.datos.resumen.editadosAMano, 2);

  seccion("D · Paginación con el resumen sobre todos");
  const p1 = await consultar({ recepcion: pid, localId: dep.id, pagina: 2, tamanioPagina: 1 });
  igual("la página 2 de a 1 es el renglón 2", [p1.datos.renglones.length, p1.datos.renglones[0].lineaId, p1.datos.paginas, p1.datos.totalRenglones], [1, lineas[1].id, 4, 4]);
  igual("el resumen es el mismo que sin paginar", p1.datos.resumen, r2.datos.resumen);

  seccion("E · Una que se puede confirmar coincide con la previsualización");
  const prep2 = await mcp.porElMcp("preparar_recepcion_factura", uDep, factura([{ codigoProveedor: "GX12", descripcion: "GALLETITAS", cantidad: 2, precioUnitario: 12000, subtotal: 24000 }]));
  requerir("se prepara", !prep2.error, prep2.texto.slice(0, 300));
  const pid2 = Number(prep2.datos.recepcion.pedidoId);
  const r3 = await consultar({ recepcion: pid2, localId: dep.id });
  const prev2 = await mcp.porElMcp("previsualizar_confirmar_recepcion", uDep, { recepcion: pid2, localId: dep.id });
  ok("esta sí se puede confirmar", r3.datos.resumen.confirmar.sePuede === true, json(r3.datos.resumen.confirmar));
  igual("se puede confirmar ⇔ la previsualización da confirmacionId", r3.datos.resumen.confirmar.sePuede, !prev2.error && !!prev2.datos?.confirmacionId);
  if (prev2.datos?.deuda) igual("con la misma deuda", r3.datos.resumen.confirmar.deuda?.total, prev2.datos.deuda.total);
  igual("la consulta sigue sin dejar la recepción confirmada", (await c.pedidoProveedor.findUnique({ where: { id: pid2 }, select: { estado: true } })).estado, "ENVIADO");
  // EL ENSAYO NO DEJA NADA: una huella de CADA tabla de la base, antes y
  // después de consultar la recepción que se puede confirmar —ahí el ensayo
  // corre el cierre entero y lo deshace—. La única que puede cambiar es el
  // registro de llamadas del MCP. La consulta de arriba ya dejó hecho lo que
  // la primera llamada de un usuario prepara (cliente y token).
  const TABLA_DE_LLAMADAS = "McpLlamada";
  const huella = async () => {
    const tablas = await c.$queryRaw`SELECT table_name AS "t" FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
    const h = {};
    for (const { t } of tablas) {
      if (t === TABLA_DE_LLAMADAS) continue;
      const [{ m }] = await c.$queryRawUnsafe(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS "m" FROM "${t}" x`);
      h[t] = m;
    }
    return h;
  };
  const llamadas = () => c.$queryRawUnsafe(`SELECT count(*)::int AS "n" FROM "${TABLA_DE_LLAMADAS}"`).then((f) => f[0].n);
  const hAntes = await huella();
  const llamadasAntes = await llamadas();
  const r4 = await consultar({ recepcion: pid2, localId: dep.id });
  requerir("la consulta contesta y dice que se puede confirmar", r4.datos?.resumen?.confirmar?.sePuede === true, json(r4.datos?.resumen?.confirmar));
  const hDespues = await huella();
  const cambiaron = Object.keys(hAntes).filter((t) => hAntes[t] !== hDespues[t]);
  igual(`ninguna de las ${Object.keys(hAntes).length} tablas cambió, salvo el registro de llamadas`, cambiaron, []);
  ok("y el registro de llamadas sí anotó la consulta", (await llamadas()) > llamadasAntes);
  const { HERRAMIENTAS_RECEPCION_PREPARADA } = await import("../../lib/mcp/herramientasRecepcionPreparada.js");
  ok("la descripción dice que ensaya y no deja nada guardado", /ensaya la confirmación .* y la deshace.*no deja nada guardado/.test(HERRAMIENTAS_RECEPCION_PREPARADA[0].descripcion));

  const listadas = await mcp.porElMcp("consultar_recepcion_preparada", uDep, { recepcion: pid2, localId: dep.id, confirmacionId: "x" });
  ok("no acepta confirmacionId: es de solo lectura", listadas.error && listadas.esquema, listadas.texto.slice(0, 200));

  seccion("G · Los dos Granix del #1104: por pieza, con subtotal impreso");
  // Los dos subtotales son los del papel real del #1104. El depósito los cuenta
  // por pieza (fiambre: kilo, se compra por unidad, con peso de referencia y
  // modo PIEZA en el depósito), así que el renglón no tiene bultos —y no hay
  // "costo del papel por bulto"—, pero el subtotal SÍ está: el motivo no puede
  // decir que falta.
  await producto("GRANIX SALVADO", { costo: 7000, unidad: "kg", codigo: "GR1", descripcion: "GRANIX SALVADO", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.5, modoVentaDeposito: "PIEZA" });
  await producto("GRANIX AVENA", { costo: 6000, unidad: "kg", codigo: "GR2", descripcion: "GRANIX AVENA", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 0.5, modoVentaDeposito: "PIEZA" });
  const prepG = await mcp.porElMcp("preparar_recepcion_factura", uDep, factura([
    { codigoProveedor: "GR1", descripcion: "GRANIX SALVADO", cantidad: 12, precioUnitario: 7473.43, subtotal: 89681.16 },
    { codigoProveedor: "GR2", descripcion: "GRANIX AVENA", cantidad: 12, precioUnitario: 6202.597, subtotal: 74431.16 },
  ]));
  requerir("se prepara", !prepG.error, prepG.texto.slice(0, 300));
  const rG = await consultar({ recepcion: Number(prepG.datos.recepcion.pedidoId), localId: dep.id });
  requerir("la consulta contesta", !rG.error && rG.datos?.ok === true, rG.texto.slice(0, 500));
  igual("los dos traen su subtotal impreso", rG.datos.renglones.map((x) => x.impreso.subtotal), [89681.16, 74431.16]);
  for (const g of rG.datos.renglones) {
    const motivo = g.costo?.delPapel?.motivo ?? "";
    ok(`${g.descripcion}: el costo del papel no dice que falta el subtotal, dice que no se cuenta por bulto`, !/no trae subtotal/.test(motivo) && /no se cuenta por bulto/.test(motivo), json(g.costo?.delPapel));
    ok(`${g.descripcion}: y el costo que propone el motor está`, typeof g.costo?.proponeElMotor === "number", json(g.costo));
  }
  // El motivo "no trae subtotal" queda para cuando falta de verdad.
  const { motivoSinCostoDelPapel } = await import("../../lib/mcp/herramientasRecepcionPreparada.js");
  igual("sin subtotal impreso: el papel no lo trae", motivoSinCostoDelPapel({ subtotalDelPapel: null, producto: { productoId: 1 } }), "El papel no trae subtotal para repartir.");
  ok("con subtotal y sin producto: no dice que falta el subtotal", !/no trae subtotal/.test(motivoSinCostoDelPapel({ subtotalDelPapel: 3000, producto: null })));
  igual("el renglón sin vincular del #1104 tampoco lo dice", /no trae subtotal/.test(sinV.costo?.delPapel?.motivo ?? ""), false);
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
