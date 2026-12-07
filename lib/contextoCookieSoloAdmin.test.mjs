// UN NO ADMINISTRADOR NUNCA TOMA EL LOCAL DE LA COOKIE DEL CONTEXTO.
//
// La cookie `erpazul_contexto_activo` no está firmada: el navegador la escribe
// a gusto. La auditoría sobre 10530898 encontró que cancelar una transferencia
// la leía primero y para cualquiera, así que un usuario con permiso de cancelar
// podía cancelar remitos de otro local —devolviendo stock y anulando la venta—
// escribiendo `{"localId": <otro>}`. El detalle de una transferencia hacía lo
// mismo para leer.
//
// La regla vive en UNA función, `getContextoActivo` (lib/contexto.js): el local
// de la sesión; la cookie, solo para un administrador sin local fijo. Este
// candado afirma dos cosas:
//   1. La función cumple la regla (con la cookie de otro local adentro).
//   2. Ningún archivo de app/ ni de lib/ lee la cookie por su cuenta, salvo los
//      de la lista, cada uno con su motivo. Una ruta nueva que la lea a mano se
//      pone en rojo acá.
//
// Enumerado con `git ls-files --cached --others --exclude-standard`: lo recién
// escrito y sin commitear también cuenta (CLAUDE.md, regla 10).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { execSync } from "node:child_process";
import { getContextoActivo } from "./contexto.js";

const COOKIE = "erpazul_contexto_activo";
const reqConCookie = (valor) => ({
  headers: { get: (k) => (k.toLowerCase() === "cookie" ? `${COOKIE}=${encodeURIComponent(JSON.stringify(valor))}` : null) },
  cookies: { get: (k) => (k === COOKIE ? { value: JSON.stringify(valor) } : undefined) },
});

test("getContextoActivo: un no administrador sin local fijo NO toma el local de la cookie", () => {
  const req = reqConCookie({ localId: 99 });
  const r = getContextoActivo(req, { id: 1, esAdmin: false, localId: null });
  assert.equal(r.localId, undefined);
  assert.equal(r.needsContexto, true);
});

test("getContextoActivo: un no administrador con local fijo opera en el suyo, aunque la cookie diga otro", () => {
  const r = getContextoActivo(reqConCookie({ localId: 99 }), { id: 1, esAdmin: false, localId: 5 });
  assert.equal(Number(r.localId), 5);
});

test("getContextoActivo: un administrador sin local fijo sí toma el de la cookie", () => {
  const r = getContextoActivo(reqConCookie({ localId: 99 }), { id: 1, esAdmin: true, localId: null });
  assert.equal(Number(r.localId), 99);
});

// Los únicos que pueden nombrar la cookie, y por qué.
const PERMITIDOS = new Map([
  ["lib/contexto.js", "es la función que decide (`getContextoActivo`) y la definición de la cookie"],
  ["lib/auth.js", "siembra el local de la Bitácora, y solo para un administrador (`esAdmin` en la condición, afirmado abajo)"],
  ["lib/apariencia/temaServidor.js", "elige el TEMA de la pantalla, no un local para operar ni leer datos"],
]);

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

function archivos() {
  return execSync("git ls-files --cached --others --exclude-standard -- 'app/**/*.js' 'app/**/*.jsx' 'lib/**/*.js' 'lib/**/*.mjs'", { encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !/\.test\.m?js$/.test(f) && fs.existsSync(f));
}

test("ninguna ruta ni módulo lee la cookie del contexto por su cuenta", () => {
  const leen = archivos().filter((f) => {
    if (PERMITIDOS.has(f)) return false;
    const t = sinComentarios(fs.readFileSync(f, "utf8"));
    // El nombre literal, o la constante del módulo leída con getCookieValue / cookies.get.
    return t.includes(COOKIE) || /(getCookieValue|cookies\(\)\.get|\.cookies\.get)\([^)]*ContextoActivoCookie\.nombre/.test(t);
  });
  assert.deepEqual(leen, [], `Leen la cookie del contexto a mano (usá getContextoActivo o resolveLocalAndGrupo): ${leen.join(", ")}`);
});

test("lib/auth.js lee la cookie solo para un administrador", () => {
  const t = sinComentarios(fs.readFileSync("lib/auth.js", "utf8"));
  const i = t.indexOf(COOKIE);
  assert.ok(i > 0, "lib/auth.js ya no lee la cookie: sacala de PERMITIDOS");
  const antes = t.slice(Math.max(0, i - 300), i);
  assert.match(antes, /if\s*\(\s*!ctxLocalId\s*&&\s*esAdmin\s*\)/, "la lectura de la cookie en lib/auth.js tiene que estar bajo `esAdmin`");
});

test("los que la escriben o la borran la nombran por la constante, no la leen", () => {
  for (const f of ["app/api/contexto-activo/set/route.js", "app/api/logout/route.js", "lib/mcp/rutaDelErp.js"]) {
    const t = sinComentarios(fs.readFileSync(f, "utf8"));
    assert.ok(!/getCookieValue\([^)]*ContextoActivoCookie/.test(t), `${f} no debería leer la cookie`);
  }
});
