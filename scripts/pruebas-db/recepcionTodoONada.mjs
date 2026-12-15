// LA RECEPCIÓN ES TODO O NADA, Y LA PREVISUALIZACIÓN ES LA CONFIRMACIÓN,
// CONTRA POSTGRES (2026-12-15).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/recepcionTodoONada.mjs
//
// Nació de la prueba #1 de Emanuel en ERP Azul PRUEBAS: el producto 3748,
// creado con crear_producto por kilo, recibió 14,13 kg en la #1074. La
// previsualización la dejó pasar y la confirmación la rechazó ("se recibe en
// bultos o unidades enteras"), y la auditoría de la prueba mostró el intento
// fallido como una operación que dejó cambios: las dos filas de la Bitácora
// que la herramienta escribía por su cuenta, una antes de llamar a la ruta y
// otra ("_incompleta") después de que la ruta rechazara.
//
//   1 · La #1074 tal cual, en una sesión de prueba: un producto por kilo sin
//       peso por pieza se recibe EN KILOS (14,13, con decimales), la
//       previsualización y la confirmación dicen lo mismo, y entra 14,13 kg.
//   2 · Lo que la confirmación rechaza, la previsualización lo rechaza con el
//       MISMO mensaje y sin confirmacionId. Y el intento no deja nada en la
//       prueba: ni filas, ni Bitácora, ni libro.
//   3 · Una falla forzada a mitad del cierre (la cuenta por pagar no se puede
//       escribir) no deja nada: ni stock, ni costo, ni Libro de Costos, ni
//       precio, ni deuda, ni estado, ni Bitácora, ni notificación. Por el MCP y
//       por la ruta de la pantalla. Y quitada la falla, la misma recepción
//       entra entera.
//
// La siembra va directo, como en las demás pruebas del MCP; cada operación va
// por su herramienta o por la ruta de la pantalla. La falla forzada es un
// trigger de Postgres creado y borrado por esta prueba, en su propia base. NO
// se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-recepcion-todo-o-nada-0123456789abcdef";
const { NextRequest } = await import("next/server");

const { flushAuditoria } = await import("../../lib/auditoria/interceptor.js");
const { getStore, conAuditoriaPropia } = await import("../../lib/auditoria/contexto.js");
const { ejecutarHerramienta, herramientasDeLaConexion, argumentosDe } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { cookiesDelUsuario } = await import("../../lib/mcp/rutaDelErp.js");
const { MOTIVO_DIFERENCIA } = await import("../../lib/stock/motivosDeDiferencia.js");
const R = {
  recibir: await import("../../app/api/compras-proveedor/recibir/[id]/route.js"),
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

const ORIGEN = "http://ci";
const CONEXION = 8415;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));

/** Como un cliente MCP: valida con el esquema publicado; una de dos pasos sin confirmacionId va por su previsualizar_. */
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
/** Una ruta como la llama la pantalla, con la Bitácora volcada a mano (en un script no hay `after()`). */
async function comoPantalla(usuario, handler, metodo, ruta, { cuerpo, params, contexto } = {}) {
  const u = await leerUsuario(c, usuario.id);
  const headers = { cookie: cookiesDelUsuario(u, contexto), "content-type": "application/json" };
  const req = new NextRequest(new URL(ruta, ORIGEN), { method: metodo, headers, body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  let res;
  await conAuditoriaPropia(async () => {
    res = await handler[metodo](req, params ? { params: Promise.resolve(params) } : undefined);
    await flushAuditoria(c, getStore());
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
}

const marca = `ci-todonada-${Date.now()}`;
const n = (x) => (x === null || x === undefined ? null : Number(x));
const kg = (x) => Math.round(Number(x ?? 0) * 1000) / 1000;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  await c.configuracionLocal.create({ data: { localId: dep.id, exigirOperador: false } });
  const rolTodo = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-deposito`, email: `${marca}-deposito@ci.local`, passwordHash: "x", rolId: rolTodo.id, localId: dep.id, activo: true } });
  const enDep = { localId: dep.id, esDeposito: true };
  const proveedor = await c.proveedor.create({ data: { nombre: `${marca}-Progreso`, creadoEnLocalId: dep.id } });
  const alta = async (nombre, args) => {
    const r = await herramienta("crear_producto", uDep, { localId: dep.id, proveedorId: proveedor.id, precioCosto: 8600, margen: 40, nombre: `${nombre} ${marca}`, ...args });
    requerir(`${nombre} se crea por crear_producto`, !r.error, r.texto);
    const b = await c.productoBase.findFirst({ where: { grupoId: grupo.id, nombre: `${nombre} ${marca}` } });
    const cod = `78${String(Date.now()).slice(-8)}${b.id % 1000}`;
    await c.productoBase.update({ where: { id: b.id }, data: { codigo_barra: cod } });
    return { id: b.id, codigo: cod };
  };
  /** Prepara la recepción de un papel como el de Progreso. */
  const preparar = async (renglones, numero) => {
    const r = await herramienta("preparar_recepcion_factura", uDep, {
      // El número del papel tiene 30 caracteres como mucho: la marca no entra.
      proveedorId: proveedor.id, tipo: "X", numero: `${String(Date.now()).slice(-8)}-${numero}`, fecha: "2026-12-15", localId: dep.id,
      total: renglones.reduce((s, x) => s + x.subtotal, 0),
      renglones: renglones.map((x) => ({ descripcion: x.descripcion, codigoBarra: x.codigo, cantidad: x.cantidad, precioUnitario: x.precio, subtotal: x.subtotal })),
    });
    requerir(`se prepara la recepción ${numero}`, !r.error && !!r.datos?.recepcion?.pedidoId, r.texto);
    return Number(r.datos.recepcion.pedidoId);
  };
  const ini = await herramienta("iniciar_prueba_erp", uDep, { motivo: "Repetir la #1074", localId: dep.id });
  requerir("se abre la sesión de prueba", !ini.error && ini.datos?.ok, ini.texto);
  const sesionPrueba = Number(ini.datos.prueba?.id ?? ini.datos.sesionPrueba ?? ini.datos.id);
  requerir("con su id", Number.isInteger(sesionPrueba) && sesionPrueba > 0, json(ini.datos));
  /** Todo lo que confirmar una recepción puede tocar, para comparar antes y después. */
  const foto = async (pedidoId, baseId) => {
    const pl = await c.productoLocal.findFirst({ where: { baseId, localId: dep.id } });
    const b = await c.productoBase.findUnique({ where: { id: baseId } });
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: pedidoId } });
    return {
      stock: kg((await c.stockLocal.findFirst({ where: { localId: dep.id, productoId: pl?.id ?? -1 } }))?.cantidad),
      costo: n(b.precio_costo),
      precio: n(b.precio_venta),
      costoLocal: n(pl?.precio_costo),
      precioLocal: n(pl?.precio_venta),
      libroCosto: await c.costoBaseVersion.count({ where: { productoBaseId: baseId } }),
      libroPrecio: await c.precioVentaVersion.count({ where: { productoBaseId: baseId } }),
      movimientos: await c.movimientoStock.count({ where: { productoBaseId: baseId } }),
      deuda: cuenta ? n(cuenta.total) : null,
      estado: (await c.pedidoProveedor.findUnique({ where: { id: pedidoId } })).estado,
      bitacora: await c.auditoriaBitacora.count({ where: { entidadId: String(pedidoId) } }),
      notificaciones: await c.notificacion.count({ where: { grupoId: grupo.id } }),
    };
  };
  const registroDe = async (nombreHerramienta) =>
    (await herramienta("consultar_prueba_erp", uDep, { sesionPrueba })).datos?.registros?.filter((r) => r.herramienta === nombreHerramienta).at(-1) ?? null;

  // ═════════════════════════════════════════════════════════════════════════
  seccion("1 · La #1074: por kilo, sin peso por pieza, se recibe en kilos");
  // ═════════════════════════════════════════════════════════════════════════
  const mozz = await alta("Mozzarella", { unidadMedida: "kg" });
  const fichaMozz = await c.productoBase.findUnique({ where: { id: mozz.id } });
  igual("la ficha es la del formulario por kilo, sin tocar: compra por bulto, sin peso ni factor",
    [fichaMozz.unidad_medida, fichaMozz.modoCompraProveedor, n(fichaMozz.pesoReferenciaKg), fichaMozz.factor_pack],
    ["kg", "BULTO", null, null]);
  {
    const p1074 = await preparar([{ descripcion: "MOZZARELLA", codigo: mozz.codigo, cantidad: 14.13, precio: 8600, subtotal: 121518 }], "1074");
    const antes = await foto(p1074, mozz.id);
    const vista = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: p1074, sesionPrueba });
    requerir("la previsualización la deja pasar y da confirmacionId", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 600));
    const r0 = vista.datos.renglones?.[0];
    igual("en kilos: 14,13, con decimales, y el costo por kilo", [r0?.cantidad?.escala, r0?.cantidad?.aIngresar, r0?.costo?.escala], ["kilos", 14.13, "kilo"]);
    const regVista = await registroDe("previsualizar_confirmar_recepcion");
    igual("la previsualización (que ensaya el cierre) no dejó nada en la prueba", [regVista?.filas?.length, regVista?.bitacora?.length, Object.keys(regVista?.libro ?? {}).length, regVista?.sinCambios], [0, 0, 0, true]);
    igual("ni en la base", await foto(p1074, mozz.id), antes);
    const hecho = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: p1074, sesionPrueba, confirmacionId: vista.datos.confirmacionId });
    requerir("y la confirmación la acepta", !hecho.error && hecho.datos?.aplicado === true, hecho.texto.slice(0, 600));
    const despues = await foto(p1074, mozz.id);
    igual("entran 14,13 kg al depósito", kg(despues.stock - antes.stock), 14.13);
    igual("y nace la deuda exacta del papel: $121.518", despues.deuda, 121518);
    igual("el pedido queda Recibido", despues.estado, "RECIBIDO");
    const reg = await registroDe("confirmar_recepcion");
    igual("la prueba anota UNA fila de la Bitácora: la operación, escrita en el cierre",
      reg?.bitacora?.map((b) => [b.accion, b.origen, b.operacionId]), [["compra.confirmar_recepcion", "MCP", null]]);
    igual("y es la que devuelve la herramienta", reg?.bitacora?.[0]?.id, hecho.datos.operacion);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("2 · Lo que la confirmación rechaza, la previsualización lo rechaza igual");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // La #1074 con un producto que SÍ se cuenta en enteros: por unidad.
    const fideos = await alta("Fideos", { unidadMedida: "unidad" });
    const p = await preparar([{ descripcion: "FIDEOS", codigo: fideos.codigo, cantidad: 14.13, precio: 8600, subtotal: 121518 }], "entero");
    const antes = await foto(p, fideos.id);
    const vista = await herramienta("confirmar_recepcion", uDep, { localId: dep.id, recepcion: p, sesionPrueba });
    ok("la previsualización rechaza", vista.error && !vista.datos?.confirmacionId, vista.texto.slice(0, 400));
    // La confirmación por la ruta de la pantalla, con lo mismo: 14,13 en la línea.
    const det = (await c.pedidoProveedorDetalle.findFirst({ where: { pedidoId: p } })).id;
    const pantalla = await comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${p}`, { params: { id: String(p) }, contexto: enDep, cuerpo: { recibidos: { [det]: 14.13 } } });
    ok("la ruta de la pantalla lo rechaza", pantalla.status === 400 && /con decimales/.test(pantalla.error ?? ""), json(pantalla).slice(0, 300));
    ok("con el MISMO mensaje que la previsualización", !!pantalla.error && vista.texto.includes(pantalla.error), `${vista.texto.slice(0, 300)} ≠ ${pantalla.error}`);
    igual("no cambió nada", await foto(p, fideos.id), antes);
    const reg = await registroDe("previsualizar_confirmar_recepcion");
    igual("y en la prueba no quedó nada", [reg?.ok, reg?.filas?.length, reg?.bitacora?.length, reg?.sinCambios], [false, 0, 0, true]);
  }
  {
    // Kilos con tres decimales: la línea guarda dos. Se dice antes, igual.
    const ricota = await alta("Ricota", { unidadMedida: "kg" });
    const p = await preparar([{ descripcion: "RICOTA", codigo: ricota.codigo, cantidad: 3.37, precio: 5000, subtotal: 16850 }], "gramos");
    const args = { localId: dep.id, recepcion: p, sesionPrueba, renglones: [{ renglon: 1, cantidad: 3.375, motivo: MOTIVO_DIFERENCIA.SOBRANTE }] };
    const vista = await herramienta("confirmar_recepcion", uDep, args);
    ok("3,375 kg: la previsualización lo rechaza con el texto del cierre", vista.error && !vista.datos?.confirmacionId && /hasta dos decimales/.test(vista.texto), vista.texto.slice(0, 400));
    const vista2 = await herramienta("confirmar_recepcion", uDep, { ...args, renglones: [{ renglon: 1, cantidad: 3.38, motivo: MOTIVO_DIFERENCIA.SOBRANTE }] });
    ok("3,38 kg pasa", !vista2.error && !!vista2.datos?.confirmacionId, vista2.texto.slice(0, 400));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("3 · Una falla a mitad del cierre no deja nada");
  // ═════════════════════════════════════════════════════════════════════════
  // La cuenta por pagar es de lo último que escribe el cierre: antes ya
  // escribió stock, costo, precios, Libro de Costos y estado. Un trigger de
  // esta prueba la hace fallar.
  const FALLA = `ci_falla_cuenta_${Date.now()}`;
  const conFalla = async (fn) => {
    await c.$executeRawUnsafe(`CREATE FUNCTION ${FALLA}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falla forzada por la prueba'; END $$`);
    await c.$executeRawUnsafe(`CREATE TRIGGER ${FALLA} BEFORE INSERT ON "CuentaPorPagarProveedor" FOR EACH ROW EXECUTE FUNCTION ${FALLA}()`);
    try {
      return await fn();
    } finally {
      await c.$executeRawUnsafe(`DROP TRIGGER ${FALLA} ON "CuentaPorPagarProveedor"`);
      await c.$executeRawUnsafe(`DROP FUNCTION ${FALLA}()`);
    }
  };
  {
    const queso = await alta("Queso", { unidadMedida: "kg" });
    // A 9.000 el kilo, contra 8.600 del ERP: el cierre escribe costo y precio.
    const p = await preparar([{ descripcion: "QUESO", codigo: queso.codigo, cantidad: 14.13, precio: 9000, subtotal: 127170 }], "falla");
    const antes = await foto(p, queso.id);
    // El costo, a mano en 9.000 el kilo: el cierre lo escribe y recalcula el precio.
    const args = { localId: dep.id, recepcion: p, sesionPrueba, renglones: [{ renglon: 1, costo: 9000 }] };
    const vista = await herramienta("confirmar_recepcion", uDep, args);
    requerir("previsualiza", !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 400));
    const hecho = await conFalla(() => herramienta("confirmar_recepcion", uDep, { ...args, confirmacionId: vista.datos.confirmacionId }));
    ok("por el chat: la confirmación falla", hecho.error && hecho.datos?.aplicado !== true, hecho.texto.slice(0, 300));
    igual("y no cambió nada: stock, costo, precio, Libro de Costos, movimientos, deuda, estado, Bitácora, notificación", await foto(p, queso.id), antes);
    const reg = await registroDe("confirmar_recepcion");
    igual("la prueba no la muestra con cambios", [reg?.ok, reg?.filas?.length, reg?.bitacora?.length, Object.keys(reg?.libro ?? {}).length, reg?.sinCambios], [false, 0, 0, 0, true]);

    const pantalla = await conFalla(() => comoPantalla(uDep, R.recibir, "POST", `/api/compras-proveedor/recibir/${p}`, { params: { id: String(p) }, contexto: enDep, cuerpo: {} }));
    ok("por la pantalla: la ruta falla", pantalla.status >= 400 && pantalla.ok === false, json(pantalla).slice(0, 300));
    igual("y tampoco cambió nada", await foto(p, queso.id), antes);

    // Sin la falla, la misma recepción entra entera.
    const v2 = await herramienta("confirmar_recepcion", uDep, args);
    const h2 = v2.datos?.confirmacionId ? await herramienta("confirmar_recepcion", uDep, { ...args, confirmacionId: v2.datos.confirmacionId }) : v2;
    requerir("quitada la falla, se confirma", !h2.error && h2.datos?.aplicado === true, h2.texto.slice(0, 400));
    const despues = await foto(p, queso.id);
    igual("entran 14,13 kg, el costo pasa a 9.000 y nace la deuda de $127.170",
      [kg(despues.stock - antes.stock), despues.costo, despues.deuda, despues.estado], [14.13, 9000, 127170, "RECIBIDO"]);
    ok("con su Libro de Costos, su precio recalculado y su movimiento de stock",
      despues.libroCosto > antes.libroCosto && despues.precio > antes.precio && despues.movimientos > antes.movimientos, json([antes, despues]));
  }
} catch (e) {
  fallas.push(`[${seccionActual}] excepción: ${e?.stack ?? e}`);
  console.log(`  ✗ excepción: ${e?.stack ?? e}`);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} pasadas, ${fallas.length} fallas`);
for (const f of fallas) console.log(`  ✗ ${f}`);
process.exit(fallas.length ? 1 : 0);
