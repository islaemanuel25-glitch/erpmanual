// Candado: un corte sin resolver releva solo a la PRIMERA caja que abre
// después (2026-12-13).
//
// ── EL CASO ────────────────────────────────────────────────────────────────
//
// El corte de la caja #1451 de Minimarket ayala (Pri, 30/11 03:10 UTC) nunca se
// confirmó. La consulta del relevo tenía una rama para los cortes sin resolver
// sin fin ninguno, así que desde entonces CADA caja nueva de Ayala figuraba
// "relevando a Pri (caja #1451) que estaba cerrando".
//
// ── LO QUE SE AFIRMA ───────────────────────────────────────────────────────
//
// Con `leerCorteQueReleva` real —la que usa `leerAuditoriaDeCaja`— sobre una
// base en memoria que evalúa los `where` tal cual se los pasa (los operadores
// que usa: igualdad, null, not, lt, lte, gt, gte y OR):
//   - la primera caja que abre después de un corte sin resolver lo muestra;
//   - la segunda ya no;
//   - un corte confirmado releva igual que antes a las que abrieron durante él.
//
// Correr con:
//   node --import ./scripts/alias-loader.mjs --test lib/turnosYCierres/relevoDeCorteSinResolver.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { leerCorteQueReleva } from "./auditoriaDeCajaServer.js";

const valor = (v) => (v instanceof Date ? v.getTime() : v);

function cumple(fila, where) {
  return Object.entries(where).every(([campo, cond]) => {
    if (campo === "OR") return cond.some((w) => cumple(fila, w));
    const v = valor(fila[campo] ?? null);
    if (cond === null || cond instanceof Date || typeof cond !== "object") return v === valor(cond);
    return Object.entries(cond).every(([op, x]) => {
      const c = valor(x);
      if (op === "not") return v !== c;
      if (v === null) return false;
      if (op === "lt") return v < c;
      if (op === "lte") return v <= c;
      if (op === "gt") return v > c;
      if (op === "gte") return v >= c;
      throw new Error(`operador no previsto: ${op}`);
    });
  });
}

function ordenar(filas, orderBy) {
  const claves = (Array.isArray(orderBy) ? orderBy : [orderBy]).flatMap((o) => Object.entries(o));
  return [...filas].sort((a, b) => {
    for (const [k, dir] of claves) {
      const d = valor(a[k]) - valor(b[k]);
      if (d) return dir === "desc" ? -d : d;
    }
    return 0;
  });
}

const T = (hhmm) => new Date(`2026-11-30T${hhmm}:00.000Z`);
const LOCAL = 7;

/** Base en memoria. Las cajas son Turno; los cortes, CierrePreparacion. */
function base(turnos, cortes) {
  return {
    turno: {
      findFirst: async ({ where, orderBy }) => ordenar(turnos.filter((t) => cumple(t, where)), orderBy)[0] ?? null,
    },
    cierrePreparacion: {
      findFirst: async ({ where, orderBy }) => {
        const c = ordenar(cortes.filter((x) => cumple(x, where)), orderBy)[0];
        return c ? { turnoId: c.turnoId, turno: turnos.find((t) => t.id === c.turnoId) } : null;
      },
    },
  };
}

const caja = (id, apertura, extra = {}) => ({ id, localId: LOCAL, apertura, anuladoEn: null, ...extra });
const corte = (turnoId, corteEn, extra = {}) => ({
  turnoId,
  localId: LOCAL,
  corteEn,
  confirmadoEn: null,
  cerradoSinConteoEn: null,
  canceladoEn: null,
  ...extra,
});

test("un corte sin resolver: la primera caja que abre después lo muestra, la segunda ya no", async () => {
  const pri = caja(1451, T("01:00"));
  const primera = caja(1452, T("03:20"));
  const segunda = caja(1453, T("09:00"));
  const db = base([pri, primera, segunda], [corte(1451, T("03:10"))]);

  assert.equal((await leerCorteQueReleva(db, primera))?.turnoId, 1451, "la primera caja después del corte no lo releva");
  assert.equal(await leerCorteQueReleva(db, segunda), null, "la segunda caja después del corte sigue relevándolo");
});

test("una caja anulada en el medio no cuenta como otra apertura", async () => {
  const db = base(
    [caja(1451, T("01:00")), caja(1452, T("03:20"), { anuladoEn: T("03:25") }), caja(1453, T("03:30"))],
    [corte(1451, T("03:10"))]
  );
  assert.equal((await leerCorteQueReleva(db, caja(1453, T("03:30"))))?.turnoId, 1451);
});

test("un corte confirmado releva igual que hoy a todas las que abrieron durante el corte", async () => {
  const pri = caja(1451, T("01:00"));
  const primera = caja(1452, T("03:20"));
  const segunda = caja(1453, T("03:40"));
  const despues = caja(1454, T("05:00"));
  const db = base([pri, primera, segunda, despues], [corte(1451, T("03:10"), { confirmadoEn: T("04:00") })]);

  assert.equal((await leerCorteQueReleva(db, primera))?.turnoId, 1451);
  assert.equal((await leerCorteQueReleva(db, segunda))?.turnoId, 1451, "un corte resuelto releva a todas las de su ventana");
  assert.equal(await leerCorteQueReleva(db, despues), null, "abrió después de confirmado");
});
