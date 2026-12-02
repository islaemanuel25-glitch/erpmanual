// CANDADO: UNA PANTALLA QUE NO ES ESPECIAL NO PUEDE SUMAR DEUDA VISUAL.
//
//   node --import ./scripts/alias-loader.mjs --test scripts/paginasEspeciales.test.mjs
//
// Plan "un único sistema de componentes en el celular" (2026-12-02). Las
// páginas que se apartan del kit a propósito están en
// `lib/layout/paginasEspeciales.js`, cada una con su motivo. Cualquier otra
// pantalla de `app/modulos` —su página y `components/<módulo>/`— no puede
// tener deuda visual NUEVA contra la línea de base del trinquete.
//
// ── NO ES UN SEGUNDO TRINQUETE ─────────────────────────────────────────────
//
// Las altas las calcula `altasContraLineaBase()`, la misma función que decide el
// veredicto de `node scripts/hardcodeo.mjs --trinquete`: mismo contador, misma
// enumeración (con lo no commiteado) y misma línea de base. Lo único que este
// candado agrega es la lista: el trinquete AVISA en cada edición y no frena la
// suite; esto sí la frena, y solo para lo que no está declarado especial.
//
// La deuda que ya existe no pone rojo —está en la base—. Si una pantalla suma a
// propósito, las salidas son las del trinquete: usar la pieza del kit, o sellar
// la base diciendo por qué en el commit; y si la pantalla se aparta del kit a
// propósito, entra a la lista con su motivo.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

import { contarArchivo, inventarioDeHallazgos, altasContraBase } from "../lib/hardcodeo/contador.mjs";
import { altasContraLineaBase } from "./hardcodeo.mjs";
import { PAGINAS_ESPECIALES, altasQueFrenan, esDePantallaDeModulos } from "../lib/layout/paginasEspeciales.js";

const require_ = createRequire(import.meta.url);
const { FORBIDDEN, WHITELIST, estaExento } = require_("./check-theme-tokens.js");
const OPCIONES = { patronesColor: FORBIDDEN, excepcionesColor: WHITELIST, exentaColor: estaExento };

// Con lo no commiteado: una página recién escrita también existe (CLAUDE.md, regla 10).
const ARCHIVOS = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
  .split("\n")
  .filter(Boolean);
const MODULOS = new Set(ARCHIVOS.map((r) => r.match(/^app\/modulos\/([^/]+)\//)?.[1]).filter(Boolean));

test("la lista está bien escrita: cada página existe, dice en qué se aparta y por qué", () => {
  for (const p of PAGINAS_ESPECIALES) {
    assert.ok(ARCHIVOS.includes(p.pagina), `${p.pagina}: no existe`);
    assert.ok(typeof p.seAparta === "string" && p.seAparta.trim().length >= 15, `${p.pagina}: falta en qué se aparta`);
    assert.ok(typeof p.motivo === "string" && p.motivo.trim().length >= 25, `${p.pagina}: falta el motivo`);
    assert.ok(Array.isArray(p.archivos) && p.archivos.every((re) => re instanceof RegExp), `${p.pagina}: archivos no son RegExp`);
    // Una excepción que ya no alcanza ningún archivo no exceptúa nada y engaña.
    for (const re of p.archivos) assert.ok(ARCHIVOS.some((r) => re.test(r)), `${p.pagina}: ${re} no alcanza ningún archivo`);
  }
});

test("están las decididas el 2026-12-02, con sus motivos", () => {
  const motivo = (pagina) => PAGINAS_ESPECIALES.find((p) => p.pagina === pagina)?.motivo;
  assert.equal(motivo("app/modulos/pos-ventas/page.jsx"), "se usa todo el día en la caja; tocarlo arriesga las ventas; se migra aparte, más adelante");
  assert.equal(motivo("app/modulos/configuracion/ticket/page.jsx"), "es papel: se imprime en blanco, no sigue el tema");
  assert.equal(motivo("app/login/page.jsx"), "se ven antes de entrar al ERP: no tienen el menú");
  assert.equal(motivo("app/bloqueo-operador/page.jsx"), "se ven antes de entrar al ERP: no tienen el menú");
  assert.ok(motivo("app/inicio/page.jsx"));
  assert.ok(motivo("app/modulos/compras-proveedor/pendientes/page.jsx"));
});

test("el árbol de hoy: ninguna pantalla no especial suma deuda visual", () => {
  const { base, altas } = altasContraLineaBase();
  assert.ok(base?.inventario, "la línea de base no tiene inventario: no se puede distinguir lo nuevo");
  const frenan = altasQueFrenan({ altas, modulos: MODULOS });
  assert.deepEqual(
    frenan.map((a) => `${a.archivo}: ${a.que} (${a.antes} → ${a.ahora})`),
    [],
    "entró deuda visual en una pantalla que no está en lib/layout/paginasEspeciales.js"
  );
});

// ── LA CONTRAPRUEBA ─────────────────────────────────────────────────────────
//
// Una pantalla NUEVA con un color fijo, contada con el contador de verdad contra
// una base que no la conoce, tiene que frenar; la misma pantalla en la lista
// tiene que pasar.

const NUEVA = "app/modulos/pantalla-de-prueba/page.jsx";
const CONTENIDO = `export default function Pantalla() {\n  return <div className="bg-red-500 p-2">hola</div>;\n}\n`;
const altasDeLaNueva = () =>
  altasContraBase({}, inventarioDeHallazgos(contarArchivo(NUEVA, CONTENIDO, OPCIONES).hallazgos));

test("contraprueba: una pantalla nueva con un color fijo frena", () => {
  const altas = altasDeLaNueva();
  assert.ok(altas.some((a) => a.categoria === "color"), "el contador no vio el color fijo: la contraprueba no prueba nada");
  const frenan = altasQueFrenan({ altas, modulos: new Set([...MODULOS, "pantalla-de-prueba"]) });
  assert.ok(frenan.length > 0);
  assert.ok(frenan.every((a) => a.archivo === NUEVA));
});

test("contraprueba: la misma pantalla en la lista pasa", () => {
  const especiales = [
    ...PAGINAS_ESPECIALES,
    { pagina: NUEVA, seAparta: "de prueba", motivo: "solo para la contraprueba", archivos: [/^app\/modulos\/pantalla-de-prueba\//] },
  ];
  const frenan = altasQueFrenan({ altas: altasDeLaNueva(), modulos: new Set([...MODULOS, "pantalla-de-prueba"]), especiales });
  assert.deepEqual(frenan, []);
});

test("el alcance: la página, sus componentes del mismo módulo, y nada más", () => {
  assert.equal(esDePantallaDeModulos("app/modulos/productos/page.jsx", MODULOS), true);
  assert.equal(esDePantallaDeModulos("components/productos/FormProducto.jsx", MODULOS), true);
  // El shell y el kit no son pantallas de un módulo: los sigue mirando el trinquete.
  assert.equal(esDePantallaDeModulos("components/layout/MobileNav.jsx", MODULOS), false);
  assert.equal(esDePantallaDeModulos("components/sunmi/SunmiButton.jsx", MODULOS), false);
  assert.equal(esDePantallaDeModulos("app/login/page.jsx", MODULOS), false);
});
