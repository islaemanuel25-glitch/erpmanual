// "✓ COINCIDE": UN TOQUE, UN PEDIDO, Y SOLO ESE RENGLÓN (2026-12-15).
//
//   node --import ./scripts/alias-loader.mjs --test lib/compras-proveedor/recepcion/tocarCoincide.test.mjs
//
// Emanuel: "al tocar Coincide tarda y a veces la pantalla queda colgada".
// Medido sobre 65 renglones con los códigos de la Arcor #1085: con el precio
// por decidir, un toque mandaba aceptar-precio, marcar-revisada y la
// conciliación ENTERA, uno detrás del otro; el botón no quedaba ocupado y un
// error se perdía. Estos candados EJERCEN la coordinación (`tocarCoincide`)
// con las filas tal como las manda el endpoint, no la leen.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  NO_SE_PUDO_GUARDAR,
  decisionDelCoincide,
  loQuePoneElCoincide,
  reemplazarFilas,
  tocarCoincide,
} from "./tocarCoincide.js";
import { DECISION_DE_PRECIO } from "../decisionDePrecio.js";
import { ESTADO_LINEA, estadoDeLinea } from "../estadoDeLineaFacturada.js";
import { claveDeFila } from "../comprobante/filasDeConciliacion.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { igual: IGUAL, baja: BAJA } = JSON.parse(fs.readFileSync(new URL("./coincide1085.fixture.json", import.meta.url), "utf8"));
const sinComentarios = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");

/** Lo que la pantalla le pasa a `tocarCoincide`, con un `marcar` que cuenta. */
function pantalla({ responder = async () => ({ ok: true }) } = {}) {
  const p = { pedidos: [], ocupado: [], puesto: [], devuelto: [], avisos: [], enCurso: new Set() };
  p.deps = {
    enCurso: p.enCurso,
    ocupar: (clave, ocupado) => p.ocupado.push([clave, ocupado]),
    poner: (det, puesto) => {
      p.puesto.push([det, puesto]);
      return { habia: det };
    },
    devolver: (det, habia) => p.devuelto.push([det, habia]),
    marcar: (fila, decision) => {
      p.pedidos.push([fila.lineaId, decision]);
      return responder(fila, decision);
    },
    avisar: (t) => p.avisos.push(t),
  };
  return p;
}

test("las dos filas son las que ofrecen el tilde: coinciden, una sin precio por decidir y otra con una baja", () => {
  assert.equal(estadoDeLinea(IGUAL), ESTADO_LINEA.COINCIDE);
  assert.equal(estadoDeLinea(BAJA), ESTADO_LINEA.COINCIDE);
  assert.equal(decisionDelCoincide(IGUAL), null);
  assert.equal(decisionDelCoincide(BAJA), DECISION_DE_PRECIO.DEJA_EL_MIO);
});

test("UN TOQUE ES UN SOLO PEDIDO, también cuando decide el precio", async () => {
  for (const [fila, decision] of [[IGUAL, null], [BAJA, DECISION_DE_PRECIO.DEJA_EL_MIO]]) {
    const p = pantalla();
    const r = await tocarCoincide(fila, p.deps);
    assert.equal(r.ok, true);
    assert.deepEqual(p.pedidos, [[fila.lineaId, decision]], "un toque manda un pedido, con la decisión adentro");
    assert.deepEqual(p.puesto, [[fila.pedidoDetalleId, loQuePoneElCoincide(fila)]]);
    assert.deepEqual(p.devuelto, []);
    assert.deepEqual(p.avisos, []);
  }
});

test("Y NO RECALCULA LA RECEPCIÓN: el toque de la pantalla no pide la conciliación, ni el macheo, ni el ensayo del cierre", () => {
  const pagina = sinComentarios("app/modulos/compras-proveedor/[id]/page.jsx");
  const desde = pagina.indexOf("const aceptarLoQueDiceLaFactura");
  const toque = pagina.slice(desde, pagina.indexOf("}, [marcarRevisada, guardados]);", desde));
  assert.ok(toque.length > 200, "no se encontró el toque");
  for (const prohibido of [
    "setRecargarConciliacion",
    "aceptarPrecioDeLinea(",
    "dejarMiPrecioDeLinea(",
    "cargar(",
    "fetch(",
    "recalcular",
    "reprocesar",
    "ensayo",
  ]) {
    assert.ok(!toque.includes(prohibido), `el toque volvió a usar ${prohibido}`);
  }
  // El único pedido es el de la marca, y es a esa ruta.
  // Con la marca viaja si el toque dejó lo del papel, para borrar lo contado
  // antes también en la base (2026-12-30).
  assert.match(toque, /marcar: \(f, decision\) => marcarRevisada\(f, true, \{ decision, unidad: f\?\.unidad\?\.elegida, comoElPapel: sinContar !== null \}\)/);
  const marcar = pagina.slice(pagina.indexOf("const marcarRevisada"), pagina.indexOf("const aceptarPrecioDeLinea"));
  assert.equal((marcar.match(/fetch\(/g) || []).length, 1);
  assert.match(marcar, /fetch\("\/api\/compras-proveedor\/comprobantes\/marcar-revisada"/);
  // Lo que vuelve reemplaza SOLO las filas de ese renglón.
  assert.match(toque, /setConciliacion\(\(prev\) => reemplazarFilas\(prev, r\.respuesta\.filas\)\)/);
});

test("DOBLE TOQUE: mientras el primero está en curso, el segundo no sale y el botón queda ocupado", async () => {
  let soltar;
  const p = pantalla({ responder: () => new Promise((r) => { soltar = r; }) });
  const primero = tocarCoincide(BAJA, p.deps);
  const segundo = await tocarCoincide(BAJA, p.deps);
  assert.deepEqual(segundo, { salio: false });
  assert.equal(p.pedidos.length, 1, "el doble toque mandó dos pedidos");
  const clave = claveDeFila(BAJA);
  assert.deepEqual(p.ocupado, [[clave, true]], "el botón no quedó ocupado");
  soltar({ ok: true });
  assert.equal((await primero).ok, true);
  assert.deepEqual(p.ocupado, [[clave, true], [clave, false]], "el botón no se liberó al volver");
  assert.equal(p.enCurso.size, 0);
  // Otro renglón no espera al primero: el freno es por renglón.
  const sueltas = [];
  const q = pantalla({ responder: () => new Promise((r) => sueltas.push(r)) });
  const dos = [tocarCoincide(BAJA, q.deps), tocarCoincide(IGUAL, q.deps)];
  assert.equal(q.pedidos.length, 2);
  for (const s of sueltas) s({ ok: true });
  await Promise.all(dos);
  // Y vuelto el primero, se puede tocar de nuevo.
  const otra = tocarCoincide(BAJA, p.deps);
  assert.equal(p.pedidos.length, 2);
  soltar({ ok: true });
  await otra;
});

test("SI EL PEDIDO FALLA, el renglón vuelve a como estaba, se dice por qué y el botón se libera", async () => {
  const p = pantalla({ responder: async () => ({ ok: false, error: "El comprobante ya fue confirmado en una recepción." }) });
  const r = await tocarCoincide(IGUAL, p.deps);
  assert.equal(r.ok, false);
  assert.deepEqual(p.devuelto, [[IGUAL.pedidoDetalleId, { habia: IGUAL.pedidoDetalleId }]], "lo puesto no volvió");
  assert.deepEqual(p.avisos, ["El comprobante ya fue confirmado en una recepción."]);
  assert.equal(p.enCurso.size, 0);
  assert.deepEqual(p.ocupado.at(-1), [claveDeFila(IGUAL), false]);
  // Sin red: el fetch tira. Igual vuelve y avisa, sin dejar el botón trabado.
  const q = pantalla({ responder: async () => { throw new Error("Failed to fetch"); } });
  const s = await tocarCoincide(IGUAL, q.deps);
  assert.equal(s.ok, false);
  assert.equal(q.devuelto.length, 1);
  assert.deepEqual(q.avisos, ["Failed to fetch"]);
  assert.equal(q.enCurso.size, 0);
  // Y una respuesta sin texto dice algo igual.
  const t = pantalla({ responder: async () => null });
  await tocarCoincide(IGUAL, t.deps);
  assert.deepEqual(t.avisos, [NO_SE_PUDO_GUARDAR]);
});

test("LAS FILAS QUE VUELVEN REEMPLAZAN SOLO A LAS SUYAS; las demás quedan las mismas", () => {
  const otra = { ...IGUAL };
  const conciliacion = { ok: true, grupos: [{ comprobante: { id: 1 }, filas: [otra, BAJA] }], cobertura: { x: 1 } };
  const nueva = { ...BAJA, revisada: true };
  const r = reemplazarFilas(conciliacion, [nueva]);
  assert.equal(r.grupos[0].filas[0], otra, "una fila que no cambió se volvió a armar");
  assert.equal(r.grupos[0].filas[1], nueva);
  assert.equal(r.cobertura, conciliacion.cobertura);
  assert.equal(reemplazarFilas(conciliacion, []), conciliacion);
  assert.equal(reemplazarFilas(null, [nueva]), null);
});

test("EL BOTÓN DE LA TARJETA SE APAGA CON LO QUE LA PANTALLA MARCA OCUPADO", () => {
  const pagina = sinComentarios("app/modulos/compras-proveedor/[id]/page.jsx");
  assert.match(pagina, /ocupar: \(clave, ocupado\) =>\s*setOcupadas\(/);
  assert.match(pagina, /onCoincide=\{aceptarLoQueDiceLaFactura\}\s*ocupadas=\{ocupadas\}/);
  const lista = sinComentarios("components/compras-proveedor/ListaDeLaFactura.jsx");
  assert.match(lista, /onCoincide=\{onCoincide\}\s*guardando=\{ocupadas\[claveDeFila\(f\)\] === true\}/);
  const tarjeta = sinComentarios("components/compras-proveedor/TarjetaLineaFactura.jsx");
  assert.match(tarjeta, /onClick=\{\(\) => onCoincide\?\.\(fila\)\}\s*disabled=\{guardando\}/);
});
