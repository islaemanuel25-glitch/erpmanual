// lib/proveedores/identidad/correccionDeCodigosServer.js
//
// LEER, CORREGIR Y DESHACER LOS CÓDIGOS DEL PROVEEDOR, CONTRA LA BASE
// (2026-12-07). Lo que se decide está en `correccionDeCodigos.js` (puro); acá
// se lee la foto, se escribe en UNA transacción por llamada y se anota en la
// Bitácora en esa misma transacción (`registrarEnBitacora`), con el estado
// completo de cada fila antes y después: eso es lo que lee el deshacer.
//
// ── EL ESTADO EXACTO ───────────────────────────────────────────────────────
//
// Previsualizar y aplicar corren el MISMO plan. Al aplicar, adentro de la
// transacción y con las filas del proveedor bloqueadas (`FOR UPDATE`), se
// vuelve a planificar sobre la foto de ese momento y se compara la huella con
// la que se previsualizó: si una sola fila cambió —otra corrección, el motor
// aprendió un código en una factura—, no se aplica nada.

import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { cargarSurtidosDelProveedor, cargarVinculosDelProveedor } from "@/lib/proveedores/listas/cargaErp";
import { indexarCodigosProveedor } from "@/lib/proveedores/listas/conciliarLista";
import { claveDelCodigo, nombresDelCodigoPorDocumento } from "./codigoCompartido.js";
import { ORIGEN_ALTA, esClaveDeAlias } from "./servicioIdentidad.js";
import {
  AL_DESHACER,
  CAMPOS_VINCULO,
  TABLA,
  cambiosParaLaBitacora,
  conInstante,
  formasEnElIndice,
  huellaDelDeshacer,
  planDeDeshacer,
  planificarCorreccion,
} from "./correccionDeCodigos.js";

export const ACCION_CORREGIR = "proveedor.codigos.corregir";
export const ACCION_DESHACER = "proveedor.codigos.deshacer";
export const ENTIDAD_BITACORA = "Códigos del proveedor";
/** Cómo se nombra una corrección para deshacerla: la fila de la Bitácora. */
export const PREFIJO_OPERACION = "codigos:";
export const operacionDe = (bitacoraId) => `${PREFIJO_OPERACION}${bitacoraId}`;

/** Cuántas operaciones entran en una llamada: lo leen la ruta y el esquema del MCP. */
export const MAX_OPERACIONES_CORRECCION = 100;

/** Cuántos vínculos devuelve la consulta, como mucho. */
export const MAX_VINCULOS_CONSULTA = 200;

export const MOTIVO_CAMBIO =
  "Los códigos cambiaron desde la previsualización (otra corrección, o el motor aprendió algo en una factura o una lista). No se aplicó nada: previsualizá de nuevo.";

/**
 * EL TOPE DE LA TRANSACCIÓN (2026-12-09). El de Prisma por defecto son 5 s y
 * con él vencían 16 operaciones de Arcor: el plan reconstruía el índice de
 * códigos una vez por vínculo y tardaba casi un segundo por operación. Eso se
 * arregló en el plan (`formasEnElIndice`); 100 operaciones —el máximo del
 * esquema— sobre 1.500 vínculos tardan ≈1,3 s. El tope queda escrito para
 * que no dependa del default, con margen para un proveedor varias veces más
 * grande: el candado `scripts/pruebas-db/topesDeTransaccion.mjs` falla si el
 * peor caso pasa de la mitad.
 */
export const OPCIONES_TX_CORRECCION = Object.freeze({ maxWait: 5_000, timeout: 15_000 });

/** Por qué no se aplicó: lo que distingue la respuesta. */
export const CAUSA_DEL_RECHAZO = Object.freeze({
  CONFLICTO: "CONFLICTO",
  TIEMPO: "TIEMPO",
  PERMISO: "PERMISO",
  CONFIRMACION: "CONFIRMACION",
  BASE: "BASE",
});

const operacionLegible = (p) => `la operación ${p.n} (${p.tipo ?? "?"}${p.producto ? ` de ${p.producto}` : ""}${p.codigo ? `, código ${p.codigo}` : ""})`;

/**
 * QUÉ CHOCÓ, para el 409 de aplicar: la operación y por qué. Compara el plan
 * de ahora con el que se previsualizó, que viaja entero en la huella.
 */
export function conflictoDeLaAplicacion(plan, esperado) {
  const bloqueada = plan.pasos.find((p) => p.resultado === "BLOQUEADA");
  if (bloqueada) return `${operacionLegible(bloqueada)} ya no se puede aplicar: ${bloqueada.texto}`;
  if (!plan.cambia) return "ya no hay nada que cambiar: lo pedido ya está así (¿se aplicó antes?).";
  let antes = null;
  try {
    antes = JSON.parse(esperado);
  } catch {
    antes = null;
  }
  if (!antes) return "la confirmación no corresponde a esta previsualización.";
  const distinta = plan.pasos.find((p, i) => {
    const a = antes.pasos?.[i];
    return !a || a.resultado !== p.resultado || a.texto !== p.texto || JSON.stringify(a.avisos ?? []) !== JSON.stringify(p.avisos ?? []);
  });
  if (distinta) {
    const a = antes.pasos?.[distinta.n - 1];
    return `${operacionLegible(distinta)} cambió desde la previsualización: antes "${a?.texto ?? "?"}", ahora "${distinta.texto}".`;
  }
  return "otro código de este proveedor cambió desde la previsualización (otra corrección, o el motor aprendió algo en una factura o una lista), aunque ninguna operación da distinto.";
}

/** Los nombres de los productos DE LA EMPRESA que se piden. */
async function nombresDeProductos(db, grupoId, ids) {
  const unicos = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!unicos.length) return new Map();
  const filas = await db.productoBase.findMany({ where: { grupoId, id: { in: unicos } }, select: { id: true, nombre: true } });
  return new Map(filas.map((p) => [p.id, p.nombre]));
}

/** La foto: todos los vínculos del proveedor, sus surtidos y los nombres que hacen falta. */
async function foto(db, { grupoId, proveedorId, idsExtra = [] }) {
  const [vinculos, surtidos] = await Promise.all([
    cargarVinculosDelProveedor(db, { grupoId, proveedorId, conBajas: true }),
    cargarSurtidosDelProveedor(db, { grupoId, proveedorId }),
  ]);
  const productos = await nombresDeProductos(db, grupoId, [
    ...idsExtra,
    ...vinculos.map((v) => v.productoBaseId),
    ...surtidos.flatMap((s) => s.candidatos ?? []),
  ]);
  return { vinculos, surtidos, productos };
}

/** Bloquea las filas del proveedor hasta el final de la transacción. */
async function bloquearDelProveedor(tx, { grupoId, proveedorId }) {
  await tx.$queryRaw`SELECT "id" FROM "ProductoCodigoProveedor" WHERE "grupoId" = ${grupoId} AND "proveedorId" = ${proveedorId} FOR UPDATE`;
  await tx.$queryRaw`SELECT "id" FROM "CodigoProveedorSurtido" WHERE "grupoId" = ${grupoId} AND "proveedorId" = ${proveedorId} FOR UPDATE`;
}

const QUIEN = {
  [ORIGEN_ALTA.VINCULACION_MANUAL]: "Una persona (vinculación manual o corrección)",
  [ORIGEN_ALTA.APLICACION_AUTOMATICA]: "El motor, al aplicar una lista o un papel del proveedor",
};

// ── CONSULTAR ──────────────────────────────────────────────────────────────

/**
 * Los vínculos del proveedor para un producto o para un código, también los
 * dados de baja, y los surtidos que nombran.
 */
export async function consultarCodigos(db, { grupoId, proveedorId, productoId = null, codigo = null }) {
  const { vinculos, surtidos, productos } = await foto(db, { grupoId, proveedorId, idsExtra: productoId ? [productoId] : [] });
  if (productoId && !productos.has(Number(productoId))) return { status: 404, error: `El producto #${productoId} no existe en tu empresa.` };
  const activos = vinculos.filter((v) => v.activo !== false);
  // El índice, UNA vez: por vínculo era cuadrático (ver `formasEnElIndice`).
  const indice = indexarCodigosProveedor(activos);
  const k = codigo ? claveDelCodigo(codigo) : null;
  const delCodigo = (v) =>
    !esClaveDeAlias(v.codigoInterno) &&
    (claveDelCodigo(v.codigoInterno) === k || formasEnElIndice(indice, v.codigoInterno, v.productoBaseId).some((f) => claveDelCodigo(f.codigo) === k));
  const coinciden = vinculos
    .filter((v) => (productoId ? Number(v.productoBaseId) === Number(productoId) : true))
    .filter((v) => (k ? delCodigo(v) : true));
  const elegidos = coinciden.slice(0, MAX_VINCULOS_CONSULTA);

  const nombre = (id) => productos.get(Number(id)) ?? null;
  const vistos = [];
  for (const v of elegidos) {
    const texto = esClaveDeAlias(v.codigoInterno);
    const documentos = texto ? [] : await nombresDelCodigoPorDocumento(db, { grupoId, proveedorId, codigo: v.codigoInterno });
    vistos.push({
      vinculoId: v.id,
      codigo: texto ? null : v.codigoInterno,
      texto: texto ? v.descripcionProveedor ?? v.codigoInterno.slice(4) : null,
      formasSinPrefijo: texto || v.activo === false ? [] : formasEnElIndice(indice, v.codigoInterno, v.productoBaseId),
      producto: { id: v.productoBaseId, nombre: nombre(v.productoBaseId) },
      activo: v.activo !== false,
      descripcionProveedor: v.descripcionProveedor ?? null,
      surtido: false,
      aprendido: {
        quien: QUIEN[v.origenAlta] ?? "No consta (vínculo anterior a la columna que lo registra)",
        como: v.metodoDeteccion ?? null,
        confirmadoEn: v.confirmadaEn ? v.confirmadaEn.toISOString() : null,
        apareceEnListas: documentos.filter((d) => d.importacionId != null).map((d) => d.importacionId),
        apareceEnFacturas: documentos.filter((d) => d.comprobanteId != null).map((d) => d.comprobanteId),
      },
    });
  }
  const suyos = surtidos.filter(
    (s) =>
      (productoId ? (s.candidatos ?? []).map(Number).includes(Number(productoId)) : true) &&
      (k ? !esClaveDeAlias(s.codigoInterno) && claveDelCodigo(s.codigoInterno) === k : true)
  );
  for (const s of suyos) {
    vistos.push({
      surtidoId: s.id,
      codigo: esClaveDeAlias(s.codigoInterno) ? null : s.codigoInterno,
      texto: esClaveDeAlias(s.codigoInterno) ? s.descripcionNormalizada : null,
      formasSinPrefijo: [],
      surtido: true,
      activo: true,
      variedades: (s.candidatos ?? []).map(Number).map((id) => ({ id, nombre: nombre(id) })),
    });
  }
  // `recortado` solo si de verdad quedó alguno afuera, y cuántos (2026-12-10):
  // antes era `=== 200`, verdadero también con exactamente 200 y sin el número.
  const quedaronAfuera = coinciden.length - elegidos.length;
  return {
    status: 200,
    vinculos: vistos,
    recortado: quedaronAfuera > 0,
    total: coinciden.length,
    ...(quedaronAfuera > 0 ? { quedaronAfuera, aviso: `Van ${elegidos.length} de ${coinciden.length} vínculos: quedaron afuera ${quedaronAfuera}. Filtrá por productoId o por código.` } : {}),
  };
}

// ── CORREGIR ───────────────────────────────────────────────────────────────

/** Lo que devuelve un plan para mostrar, sin el estado interno. */
function vistaDelPlan(plan, productos) {
  const nombre = (id) => productos?.get(Number(id)) ?? `producto #${id}`;
  return {
    pasos: plan.pasos,
    cambios: cambiosParaLaBitacora(plan.escrituras, { nombre }).map(({ nombre: que, campos }) => ({ que, campos })),
  };
}

/**
 * Previsualiza (`aplicar` false) o aplica una corrección.
 *
 * @returns `{ status, ok, ...}`: al previsualizar, `huella` y si se puede
 *          aplicar; al aplicar, la operación de la Bitácora.
 */
export async function corregirCodigos(db, { grupoId, proveedor, usuarioId, localId = null, operaciones = [], aplicar = false, esperado = null }) {
  const proveedorId = Number(proveedor.id);
  const idsExtra = operaciones.map((o) => o?.productoId);
  const planificar = (f) => planificarCorreccion({ grupoId, proveedorId, usuarioId, operaciones, ...f });

  if (!aplicar) {
    const f = await foto(db, { grupoId, proveedorId, idsExtra });
    const plan = planificar(f);
    return { status: 200, ok: true, plan, ...vistaDelPlan(plan, f.productos) };
  }

  return db.$transaction(async (tx) => {
    await bloquearDelProveedor(tx, { grupoId, proveedorId });
    const f = await foto(tx, { grupoId, proveedorId, idsExtra });
    const plan = planificar(f);
    if (plan.bloqueadas || !plan.cambia || plan.huella !== esperado) {
      // Con el plan: la ruta lee de él si quedó algo bloqueado. El mensaje
      // nombra la operación que chocó y por qué.
      const error = `No se cambió nada: ${conflictoDeLaAplicacion(plan, esperado)} Previsualizá de nuevo.`;
      return { status: 409, ok: false, causa: CAUSA_DEL_RECHAZO.CONFLICTO, error, plan, ...vistaDelPlan(plan, f.productos) };
    }
    const instante = new Date();
    const escritas = [];
    for (const e of plan.escrituras) {
      const despues = conInstante(e.despues, instante);
      const data = { ...despues, confirmadaEn: despues?.confirmadaEn ? new Date(despues.confirmadaEn) : null };
      if (e.tabla === TABLA.SURTIDO) {
        await tx.codigoProveedorSurtido.update({ where: { id: e.id }, data: { candidatos: despues.candidatos } });
        escritas.push({ ...e, despues });
      } else if (e.id == null) {
        const creada = await tx.productoCodigoProveedor.create({ data: { ...data, grupoId, proveedorId }, select: { id: true } });
        escritas.push({ ...e, id: creada.id, despues });
      } else {
        await tx.productoCodigoProveedor.update({ where: { id: e.id }, data });
        escritas.push({ ...e, despues });
      }
    }
    const fila = await registrarEnBitacora(tx, {
      accion: ACCION_CORREGIR,
      entidad: ENTIDAD_BITACORA,
      entidadId: proveedorId,
      entidadNombre: proveedor.nombre,
      localId,
      grupoId,
      cambios: cambiosParaLaBitacora(escritas, { nombre: (id) => f.productos.get(Number(id)) ?? `producto #${id}` }),
    });
    return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), plan, ...vistaDelPlan({ ...plan, escrituras: escritas }, f.productos) };
  }, OPCIONES_TX_CORRECCION);
}

// ── DESHACER ───────────────────────────────────────────────────────────────

/** El id de la fila de la Bitácora de una operación: "codigos:12" o 12. */
export function idDeOperacion(operacion) {
  const m = /^(?:codigos:)?(\d+)$/.exec(String(operacion ?? "").trim());
  return m ? Number(m[1]) : null;
}

async function leerParaDeshacer(db, { grupoId, operacion }) {
  const id = idDeOperacion(operacion);
  const fila = id ? await db.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CORREGIR } }) : null;
  if (!fila) return { error: `No hay ninguna corrección de códigos ${operacion} en tu empresa. La operación es la que devolvió corregir_codigo_proveedor (codigos:N).` };
  const cambios = (Array.isArray(fila.cambios) ? fila.cambios : []).map((c) => c?.vinculo).filter(Boolean);
  const ids = (t) => cambios.filter((c) => c.tabla === t && c.id != null).map((c) => Number(c.id));
  const [vinculos, surtidos] = await Promise.all([
    db.productoCodigoProveedor.findMany({ where: { grupoId, id: { in: ids(TABLA.VINCULO) } }, select: { id: true, ...Object.fromEntries(CAMPOS_VINCULO.map((c) => [c, true])) } }),
    db.codigoProveedorSurtido.findMany({ where: { grupoId, id: { in: ids(TABLA.SURTIDO) } }, select: { id: true, codigoInterno: true, candidatos: true } }),
  ]);
  const actuales = new Map([...vinculos.map((v) => [`${TABLA.VINCULO}:${v.id}`, v]), ...surtidos.map((s) => [`${TABLA.SURTIDO}:${s.id}`, s])]);
  const productos = await nombresDeProductos(db, grupoId, cambios.flatMap((c) => [c.antes?.productoBaseId, c.despues?.productoBaseId, ...(c.antes?.candidatos ?? []), ...(c.despues?.candidatos ?? [])]));
  const nombre = (pid) => productos.get(Number(pid)) ?? `producto #${pid}`;
  const items = planDeDeshacer({ cambios, actuales, nombre });
  return { fila, items, nombre };
}

const vistaDelDeshacer = (items) => ({
  vuelven: items.filter((i) => i.decision === AL_DESHACER.VUELVE).map((i) => i.texto),
  noSeTocan: items.filter((i) => i.decision === AL_DESHACER.CAMBIO).map((i) => i.texto),
  yaEstaban: items.filter((i) => i.decision === AL_DESHACER.YA_ESTA).map((i) => i.texto),
});

/** Previsualiza o aplica el deshacer de una corrección entera. */
export async function deshacerCorreccion(db, { grupoId, operacion, localId = null, aplicar = false, esperado = null }) {
  if (!aplicar) {
    const l = await leerParaDeshacer(db, { grupoId, operacion });
    if (l.error) return { status: 404, ok: false, error: l.error };
    const vuelve = l.items.some((i) => i.decision === AL_DESHACER.VUELVE);
    return { status: 200, ok: true, sePuede: vuelve, huella: huellaDelDeshacer(l.items), operacion: operacionDe(l.fila.id), ...vistaDelDeshacer(l.items) };
  }
  return db.$transaction(async (tx) => {
    const id = idDeOperacion(operacion);
    const original = id ? await tx.auditoriaBitacora.findFirst({ where: { id, grupoId, accion: ACCION_CORREGIR }, select: { entidadId: true } }) : null;
    if (original?.entidadId) await bloquearDelProveedor(tx, { grupoId, proveedorId: Number(original.entidadId) });
    const l = await leerParaDeshacer(tx, { grupoId, operacion });
    if (l.error) return { status: 404, ok: false, error: l.error };
    if (huellaDelDeshacer(l.items) !== esperado || !l.items.some((i) => i.decision === AL_DESHACER.VUELVE)) {
      return { status: 409, ok: false, error: MOTIVO_CAMBIO, ...vistaDelDeshacer(l.items) };
    }
    const hechos = [];
    for (const i of l.items.filter((x) => x.decision === AL_DESHACER.VUELVE)) {
      if (i.tabla === TABLA.SURTIDO) {
        await tx.codigoProveedorSurtido.update({ where: { id: i.id }, data: { candidatos: i.antes.candidatos } });
      } else if (i.antes == null) {
        await tx.productoCodigoProveedor.delete({ where: { id: i.id } });
      } else {
        await tx.productoCodigoProveedor.update({ where: { id: i.id }, data: { ...i.antes, confirmadaEn: i.antes.confirmadaEn ? new Date(i.antes.confirmadaEn) : null } });
      }
      hechos.push(i);
    }
    const cambios = cambiosParaLaBitacora(
      hechos.map((i) => ({ tabla: i.tabla, id: i.id, antes: i.despues, despues: i.antes ?? { ...i.despues, activo: false } })),
      { nombre: l.nombre }
    ).map((c, n) => ({ ...c, vinculo: { ...c.vinculo, despues: hechos[n].antes }, deshace: operacionDe(l.fila.id), borrado: hechos[n].antes == null }));
    const fila = await registrarEnBitacora(tx, {
      accion: ACCION_DESHACER,
      entidad: ENTIDAD_BITACORA,
      entidadId: l.fila.entidadId,
      entidadNombre: l.fila.entidadNombre,
      localId,
      grupoId,
      cambios,
    });
    return { status: 200, ok: true, aplicado: true, operacion: operacionDe(fila.id), deshace: operacionDe(l.fila.id), ...vistaDelDeshacer(l.items) };
  }, OPCIONES_TX_CORRECCION);
}

