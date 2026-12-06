// lib/mcp/pruebaErp.js
//
// LA SESIÓN DE PRUEBA DEL MCP (2026-12-06, primera tanda de revertir_prueba_erp).
//
// El circuito, que es el que leen las herramientas en su descripción:
//
//   iniciar_prueba_erp → operar (cada escritura con sesionPrueba) →
//   consultar_prueba_erp → (revertir, en la tanda siguiente) → cerrar_prueba_erp
//
// ── QUÉ SE ANOTA, Y DE DÓNDE SALE ──────────────────────────────────────────
//
// Por cada llamada a una herramienta que escribe, adentro de una prueba, UN
// registro (`PruebaErpRegistro`) que NO repite lo que ya está guardado:
//
//   · lo que se pidió y lo que contestó: la `McpLlamada` (`mcpLlamadaId`);
//   · qué cambió en criollo: las filas de la Bitácora que escribieron las
//     rutas, con su `operacionId` (`bitacoraIds`);
//   · qué movió stock, costos y precios: las filas de los libros que los
//     triggers escribieron en las transacciones de la llamada (`libro`);
//   · y lo que ninguno de ellos guarda y hace falta para revertir: cada fila que
//     la herramienta creó, editó o borró, con su estado anterior (`filas`), y
//     las transacciones donde escribió (`transacciones`).
//
// Cómo se llena la captura está en `lib/auditoria/pruebaEnCurso.js`.
//
// ── QUÉ NO SE ANOTA NUNCA ──────────────────────────────────────────────────
//
// Lo que hacen los locales u otros usuarios: la captura vive en el contexto de
// ESTA llamada, y las filas de los libros se buscan por los txid de SUS
// transacciones, no por ventana de tiempo.
//
// ── CUÁNDO UNA ESCRITURA CAE EN UNA PRUEBA ─────────────────────────────────
//
// Si la herramienta recibe `sesionPrueba`, o si el usuario tiene una prueba
// abierta EN ESTA CONEXIÓN del chat. Si `sesionPrueba` nombra una prueba
// cerrada o ajena, la escritura NO se hace: el chat cree que está probando, y
// hacerla de verdad sin anotarla sería lo peor que puede pasar.

import { z } from "zod";
import { conAuditoriaPropia, seedAuditoria } from "@/lib/auditoria/contexto";
import { filaParaPrueba, registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { LIBROS, nuevaCaptura } from "@/lib/auditoria/pruebaEnCurso";
import { ORIGEN_MCP } from "@/lib/mcp/rutaDelErp";

/**
 * Iniciar y cerrar una prueba pide el permiso más alto de administración que
 * existe en el ERP: el comodín "*" del Admin, el mismo nivel que pide el reset
 * operativo (`session.esAdmin`). `checkPerm(sesion, "*")` lo concede solo a
 * quien tiene "*".
 */
export const PERMISO_PRUEBA_ERP = "*";

export const ESTADO_PRUEBA = Object.freeze({ ABIERTA: "ABIERTA", CERRADA: "CERRADA" });
export const ESTADO_REGISTRO = Object.freeze({ EN_CURSO: "EN_CURSO", ANOTADO: "ANOTADO" });

/** El argumento que aceptan TODAS las herramientas que escriben. */
export const ARGUMENTO_SESION_PRUEBA = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(
    "Id de la sesión de prueba (de iniciar_prueba_erp). Con él, esta escritura queda anotada en la prueba para poder revertirla. Si el usuario tiene una prueba abierta en esta conexión, se anota aunque no lo mandes."
  );

const lcFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** La prueba abierta del usuario, o null. */
export const pruebaAbiertaDe = (db, usuarioId) =>
  db.pruebaErp.findFirst({ where: { usuarioId: Number(usuarioId), estado: ESTADO_PRUEBA.ABIERTA } });

/** Corre `fn` con la Bitácora a nombre del usuario y con origen MCP. */
export function comoElUsuario(usuario, localId, fn) {
  return conAuditoriaPropia(
    () => {
      seedAuditoria({ usuarioId: usuario.id, localId: localId ?? null });
      return fn();
    },
    { origen: ORIGEN_MCP }
  );
}

/** Abre una prueba. Una sola abierta por usuario. */
export async function abrirPrueba(db, { usuario, clienteId = null, localId = null, motivo }) {
  const texto = String(motivo ?? "").trim();
  if (!texto) return { status: 400, datos: { ok: false, error: "Falta el motivo de la prueba." } };
  const yaAbierta = await pruebaAbiertaDe(db, usuario.id);
  if (yaAbierta) return yaTieneUna(yaAbierta);
  const ubicacion = localId ?? usuario.localId ?? null;
  try {
    const prueba = await comoElUsuario(usuario, ubicacion, () =>
      db.$transaction(async (tx) => {
        const p = await tx.pruebaErp.create({
          data: { usuarioId: usuario.id, clienteId: clienteId ?? null, localId: ubicacion, motivo: texto.slice(0, 500) },
        });
        await registrarEnBitacora(tx, {
          accion: "prueba_erp.iniciar",
          entidad: "Prueba ERP",
          entidadId: p.id,
          entidadNombre: `Prueba #${p.id}`,
          localId: ubicacion,
          cambios: [{ entidad: "Prueba ERP", nombre: `Prueba #${p.id}`, id: String(p.id), campos: [{ label: "Motivo", antes: null, despues: p.motivo }] }],
        });
        return p;
      })
    );
    return { status: 200, datos: { ok: true, prueba: vistaDePrueba(prueba), mensaje: mensajeAlAbrir(prueba) } };
  } catch (e) {
    // Dos aperturas a la vez: el índice único parcial deja entrar una sola.
    if (e?.code === "P2002") {
      const otra = await pruebaAbiertaDe(db, usuario.id);
      if (otra) return yaTieneUna(otra);
    }
    throw e;
  }
}

const yaTieneUna = (p) => ({
  status: 409,
  datos: {
    ok: false,
    error: `Ya tenés abierta la prueba #${p.id} (${p.motivo}). Una sola por vez: seguí con esa o cerrala con cerrar_prueba_erp antes de abrir otra.`,
    prueba: vistaDePrueba(p),
  },
});

const mensajeAlAbrir = (p) =>
  `Prueba #${p.id} abierta. Desde ahora, cada herramienta que escribe, llamada con sesionPrueba: ${p.id} (o desde esta misma conexión), queda anotada en la prueba con lo necesario para revertirla. ` +
  "Revisá lo anotado con consultar_prueba_erp y cerrala con cerrar_prueba_erp. Cerrar no revierte nada.";

/** Cierra una prueba del usuario: no registra nada nuevo. No revierte. */
export async function cerrarPrueba(db, { usuario, sesionPrueba = null }) {
  const p = sesionPrueba != null ? await db.pruebaErp.findUnique({ where: { id: Number(sesionPrueba) } }) : await pruebaAbiertaDe(db, usuario.id);
  if (!p || p.usuarioId !== usuario.id) {
    return { status: 404, datos: { ok: false, error: sesionPrueba != null ? `No tenés una prueba #${sesionPrueba}.` : "No tenés ninguna prueba abierta." } };
  }
  if (p.estado === ESTADO_PRUEBA.CERRADA) {
    return { status: 409, datos: { ok: false, error: `La prueba #${p.id} ya estaba cerrada.`, prueba: vistaDePrueba(p) } };
  }
  const cerrada = await comoElUsuario(usuario, p.localId, () =>
    db.$transaction(async (tx) => {
      const r = await tx.pruebaErp.updateMany({ where: { id: p.id, estado: ESTADO_PRUEBA.ABIERTA }, data: { estado: ESTADO_PRUEBA.CERRADA, cerradaEn: new Date() } });
      if (r.count !== 1) return null;
      await registrarEnBitacora(tx, {
        accion: "prueba_erp.cerrar",
        entidad: "Prueba ERP",
        entidadId: p.id,
        entidadNombre: `Prueba #${p.id}`,
        localId: p.localId,
        cambios: [{ entidad: "Prueba ERP", nombre: `Prueba #${p.id}`, id: String(p.id), campos: [{ label: "Estado", antes: "Abierta", despues: "Cerrada" }] }],
      });
      return tx.pruebaErp.findUnique({ where: { id: p.id } });
    })
  );
  if (!cerrada) return { status: 409, datos: { ok: false, error: `La prueba #${p.id} ya estaba cerrada.` } };
  const registros = await db.pruebaErpRegistro.count({ where: { pruebaId: p.id } });
  return {
    status: 200,
    datos: {
      ok: true,
      prueba: vistaDePrueba(cerrada),
      registros,
      mensaje: `Prueba #${p.id} cerrada: no se anota nada más en ella. NO se revirtió nada: lo que se hizo sigue en el ERP (${registros} llamada(s) anotada(s)).`,
    },
  };
}

export const vistaDePrueba = (p) => ({
  id: p.id,
  usuarioId: p.usuarioId,
  conexion: p.clienteId,
  localId: p.localId,
  motivo: p.motivo,
  estado: p.estado,
  iniciadaEn: p.iniciadaEn?.toISOString?.() ?? p.iniciadaEn,
  cerradaEn: p.cerradaEn?.toISOString?.() ?? p.cerradaEn ?? null,
  reversion: p.reversion ?? null,
  revertidaEn: p.revertidaEn?.toISOString?.() ?? p.revertidaEn ?? null,
});

/** Lo anotado en una prueba del usuario: la nombrada, la abierta, o la última. */
export async function consultarPrueba(db, { usuario, sesionPrueba = null }) {
  const p =
    sesionPrueba != null
      ? await db.pruebaErp.findUnique({ where: { id: Number(sesionPrueba) } })
      : (await pruebaAbiertaDe(db, usuario.id)) ?? (await db.pruebaErp.findFirst({ where: { usuarioId: usuario.id }, orderBy: { id: "desc" } }));
  if (!p || p.usuarioId !== usuario.id) {
    return { status: 404, datos: { ok: false, error: sesionPrueba != null ? `No tenés una prueba #${sesionPrueba}.` : "No tenés ninguna prueba." } };
  }
  const registros = await db.pruebaErpRegistro.findMany({ where: { pruebaId: p.id }, orderBy: { id: "asc" } });
  const llamadas = new Map(
    (await db.mcpLlamada.findMany({ where: { id: { in: registros.map((r) => r.mcpLlamadaId).filter(Boolean) } } })).map((l) => [l.id, l])
  );
  const bitacora = new Map(
    (
      await db.auditoriaBitacora.findMany({
        where: { id: { in: registros.flatMap((r) => r.bitacoraIds ?? []) } },
        select: { id: true, accion: true, entidad: true, entidadId: true, entidadNombre: true, origen: true, operacionId: true, createdAt: true },
      })
    ).map((b) => [b.id, b])
  );
  return {
    status: 200,
    datos: {
      ok: true,
      prueba: vistaDePrueba(p),
      registros: registros.map((r) => {
        const l = llamadas.get(r.mcpLlamadaId) ?? null;
        const filas = Array.isArray(r.filas) ? r.filas : [];
        return {
          registroId: r.id,
          herramienta: r.herramienta,
          cuando: r.creadoEn.toISOString(),
          estado: r.estado,
          ok: r.ok,
          argumentos: l?.argumentos ?? null,
          resultado: l?.resultado ?? null,
          error: l?.error ?? null,
          bitacora: (r.bitacoraIds ?? []).map((id) => bitacora.get(id) ?? { id }),
          libro: r.libro ?? {},
          filas,
          sinCambios: filas.length === 0 && (r.bitacoraIds ?? []).length === 0 && Object.values(r.libro ?? {}).every((v) => !v?.length),
        };
      }),
    },
  };
}

/**
 * ¿En qué prueba cae esta escritura? `{ ok:true, prueba|null }`, o
 * `{ ok:false, status, error }` si `sesionPrueba` no sirve —y entonces la
 * escritura no se hace—.
 */
export async function pruebaDeLaLlamada(db, { usuario, clienteId = null, pedida = null }) {
  if (pedida !== null && pedida !== undefined) {
    const p = await db.pruebaErp.findUnique({ where: { id: Number(pedida) } });
    if (!p || p.usuarioId !== usuario.id) {
      return { ok: false, status: 404, error: `No tenés una prueba #${pedida}: no se hizo el cambio. Las pruebas se abren con iniciar_prueba_erp.` };
    }
    if (p.estado !== ESTADO_PRUEBA.ABIERTA) {
      return { ok: false, status: 409, error: `La prueba #${p.id} está cerrada: no se anota nada nuevo en ella y NO se hizo el cambio. Para seguir probando, abrí otra con iniciar_prueba_erp.` };
    }
    return { ok: true, prueba: p };
  }
  const p = await db.pruebaErp.findFirst({ where: { usuarioId: usuario.id, estado: ESTADO_PRUEBA.ABIERTA, clienteId: clienteId ?? null } });
  return { ok: true, prueba: p ?? null };
}

/** Abre el registro de una llamada y devuelve la captura que lo llena. */
export async function abrirRegistro(db, prueba, herramienta) {
  const registro = await db.pruebaErpRegistro.create({ data: { pruebaId: prueba.id, herramienta } });
  const captura = await capturaSuelta(db, registro.id);
  captura.pruebaId = prueba.id;
  return captura;
}

/**
 * Una captura sin registro: la de las anulaciones que corre
 * revertir_prueba_erp, para saber qué escribieron.
 */
export async function capturaSuelta(db, registroId = null) {
  const captura = nuevaCaptura(registroId);
  // Hasta dónde llegaba cada libro antes de la llamada: el txid se repite cada
  // cuatro mil millones de transacciones, la clave no.
  const columnas = Object.entries(LIBROS).map(([t, k]) => `(SELECT coalesce(max("${k}"), 0) FROM "${t}")::text AS "${t}"`);
  const [desde] = await db.$queryRawUnsafe(`SELECT ${columnas.join(", ")}`);
  captura.libroDesde = desde;
  return captura;
}

const igualA = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** ¿La fila sigue mostrando el efecto de la llamada? Descarta lo que una transacción caída no dejó. */
async function siguePuesta(db, f) {
  if (!f.donde) return true;
  const delegate = db[lcFirst(f.tabla)];
  if (!delegate) return true;
  try {
    const actual = await delegate.findUnique({ where: f.donde });
    if (f.tipo === "creado") return actual !== null;
    if (f.tipo === "eliminado") return actual === null;
    return !igualA(filaParaPrueba(actual), f.antes);
  } catch {
    return true;
  }
}

/** Las filas que los triggers de los libros escribieron en las transacciones de la llamada. */
export async function libroDeLaCaptura(db, captura) {
  const xids = [...captura.transacciones].map((t) => (BigInt(t) % 4294967296n).toString());
  const libro = {};
  if (!xids.length) return libro;
  for (const [tabla, clave] of Object.entries(LIBROS)) {
    const filas = await db.$queryRawUnsafe(
      `SELECT "${clave}"::text AS "id" FROM "${tabla}" WHERE "${clave}" > $1::bigint AND (xmin::text)::bigint = ANY($2::bigint[]) ORDER BY "${clave}"`,
      String(captura.libroDesde?.[tabla] ?? "0"),
      xids
    );
    if (filas.length) libro[tabla] = filas.map((f) => f.id);
  }
  return libro;
}

/** Cierra el registro con lo que la llamada dejó de verdad. */
export async function cerrarRegistro(db, captura, { mcpLlamadaId = null, ok = null } = {}) {
  const enLaBitacora = captura.bitacoraIds.length
    ? (await db.auditoriaBitacora.findMany({ where: { id: { in: captura.bitacoraIds } }, select: { id: true } })).map((b) => b.id)
    : [];
  const filas = [];
  for (const f of captura.filas.values()) if (await siguePuesta(db, f)) filas.push(f);
  const libro = await libroDeLaCaptura(db, captura);
  return db.pruebaErpRegistro.update({
    where: { id: captura.registroId },
    data: {
      estado: ESTADO_REGISTRO.ANOTADO,
      ok,
      mcpLlamadaId,
      bitacoraIds: { push: enLaBitacora },
      filas: [...filas, ...captura.enLote],
      libro,
      transacciones: [...captura.transacciones],
    },
  });
}
