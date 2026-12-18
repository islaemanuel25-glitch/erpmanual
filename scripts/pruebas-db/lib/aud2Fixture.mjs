// AYUDANTE DE LAS PRUEBAS DE LA AUDITORÍA 2 (concurrencia e idempotencia).
//
// No es una prueba: vive en `lib/` y el corredor no lo levanta solo
// (`pruebasDeBase` descarta las subcarpetas). Lo importan los `aud2*.mjs`.
//
// Lo que arma sale de lo que ya arman las pruebas de la carpeta, sin inventar
// formas: el local con su configuración y el operador como en
// `cobroIdempotente.mjs`, el producto con `crearProductoVendible`, el turno
// operativo con `turnoOperativoDeSesion`, la sesión firmada como la firma el
// login y el pedido armado como lo arma `cobroIdempotente.mjs` para llamar al
// handler real de la ruta.
//
// Cada prueba corre en su propia copia de la plantilla (el corredor la tira al
// terminar), así que no hace falta desmontar.

import jwt from "jsonwebtoken";
import { firmarTokenOperador, OperadorCookie } from "../../../lib/operador.js";
import { crearProductoVendible } from "../fixturePos.mjs";
import { turnoOperativoDeSesion } from "../fixtureTurnoOperativo.mjs";

export const SECRETO = () => process.env.AUTH_SECRET;

export const sesionDe = (usuario, localId, permisos) =>
  jwt.sign({ id: usuario.id, nombre: usuario.nombre, email: usuario.email, localId, permisos }, SECRETO(), { expiresIn: "1h" });

const cookies = ({ sesion, operador = null }) =>
  [`erpazul_sesion=${sesion}`, operador ? `${OperadorCookie.nombre}=${operador}` : null].filter(Boolean).join("; ");

/** Un Request como el que arma Next, con `nextUrl`. */
export function pedido(url, quien, cuerpo, metodo = "POST") {
  const req = new Request(url, {
    method: metodo,
    headers: { cookie: cookies(quien), "content-type": "application/json" },
    ...(metodo === "GET" ? {} : { body: JSON.stringify(cuerpo ?? {}) }),
  });
  Object.defineProperty(req, "nextUrl", { value: new URL(url), configurable: true });
  return req;
}

export const leer = async (r) => ({ status: r.status, ...(await r.json().catch(() => ({}))) });

/**
 * Un local que vende: grupo, local, configuración, rol, cuenta, operador con
 * PIN y un producto con stock. `permisos` van en el rol y en la sesión.
 */
export async function montarLocalPos(prisma, { marca, permisos, stock = 100, precioVenta = 1000 }) {
  const rol = await prisma.rol.create({ data: { nombre: `${marca}-rol`, permisos } });
  const grupo = await prisma.grupo.create({ data: { nombre: `${marca}-grupo` } });
  const local = await prisma.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  await prisma.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await prisma.configuracionLocal.create({ data: { localId: local.id, exigirOperador: true, allowNegativeStock: true } });
  const cuenta = await prisma.usuario.create({
    data: { nombre: `${marca}-cuenta`, email: `${marca}@ci.local`, passwordHash: "x", rolId: rol.id, localId: local.id },
  });
  const op = await prisma.operadorLocal.create({ data: { nombre: `${marca}-op`, pinHash: "x", localId: local.id } });
  const producto = await crearProductoVendible(prisma, {
    grupoId: grupo.id, localId: local.id, nombre: `${marca}-producto`, precioVenta, precioCosto: 600, stock,
  });
  const sesion = sesionDe(cuenta, local.id, permisos);
  const quien = { sesion, operador: firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: local.id }) };
  return { rol, grupo, local, cuenta, op, producto, quien };
}

/** Abre la caja del operador por la ruta real. */
export async function abrirCaja(prisma, f, quien = f.quien) {
  const rutaAbrir = await import("../../../app/api/pos-ventas/turnos/abrir/route.js");
  const r = await leer(await rutaAbrir.POST(pedido("http://ci/api/pos-ventas/turnos/abrir", quien, {
    montoInicial: 1000,
    turnoOperativoId: await turnoOperativoDeSesion(prisma, quien),
  })));
  if (r.ok !== true) throw new Error(`no abrió la caja: ${r.status} ${r.error ?? ""}`);
  return r.turno.id;
}

/** El cobro que manda la pantalla, por la ruta real. */
export async function vender(f, turnoId, {
  clientTxnId, cantidad = 1, precio = 1000, clienteId = null, formaPago = "EFECTIVO",
  quien = f.quien, producto = f.producto, puntosCanje = 0, descuentoPorPuntos = 0,
}) {
  const rutaCrear = await import("../../../app/api/pos-ventas/crear/route.js");
  const pagos = formaPago === "FIADO" ? [] : [{ medio: "EFECTIVO", monto: precio * cantidad - descuentoPorPuntos }];
  return leer(await rutaCrear.POST(pedido("http://ci/api/pos-ventas/crear", quien, {
    clientTxnId,
    localId: f.local.id,
    turnoId,
    clienteId,
    formaPago,
    ...(puntosCanje ? { puntosCanje, descuentoPorPuntos } : {}),
    items: [{
      productoBaseId: producto.baseId, nombre: "Producto de prueba", precio, cantidad,
      precioCosto: 600, esServicio: false, importeBaseServicio: null, subtotalFijado: null,
    }],
    pagos,
  })));
}

/** Otro operador con PIN en el mismo local, con su cookie. */
export async function otroOperador(prisma, f, sufijo) {
  const op = await prisma.operadorLocal.create({ data: { nombre: `${f.local.nombre}-${sufijo}`, pinHash: "x", localId: f.local.id } });
  return { sesion: f.quien.sesion, operador: firmarTokenOperador({ operadorId: op.id, nombre: op.nombre, localId: f.local.id }) };
}

/**
 * Retiene una fila con el modo de bloqueo pedido, en una transacción propia,
 * hasta `soltar()`. Misma forma que `carreraForzada.mjs`, para filas que ese
 * archivo no cubre.
 */
export async function retenerFila(prisma, sql) {
  let liberar;
  const liberado = new Promise((r) => { liberar = r; });
  let avisarTomado;
  const tomado = new Promise((r) => { avisarTomado = r; });
  const retencion = prisma.$transaction(async (tx) => {
    await sql(tx);
    avisarTomado();
    await liberado;
  }, { maxWait: 10_000, timeout: 60_000 });
  await Promise.race([tomado, retencion]);
  return {
    soltar: async () => {
      liberar();
      await retencion;
    },
  };
}

export const stockDe = async (prisma, localId, productoLocalId) =>
  Number((await prisma.stockLocal.findFirst({ where: { localId, productoId: productoLocalId }, select: { cantidad: true } }))?.cantidad ?? NaN);
