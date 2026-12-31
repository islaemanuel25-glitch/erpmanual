// CANDADOS DEL CHIP DE UBICACIÓN DEL ENCABEZADO.
//
// ── POR QUÉ IMPORTA QUE SE VEA ────────────────────────────────────────────
//
// **El precio depende de la ubicación**: la fila de `ProductoLocal` puede tener
// otro valor en cada local, así que el catálogo muestra un número que solo
// significa algo si se sabe dónde estás parado. El chip llevaba `hidden sm:flex`
// y desaparecía por debajo de 640 px: desde el celular el número no tenía
// contexto.
//
// ── Y POR QUÉ IMPORTA EL TECHO ────────────────────────────────────────────
//
// Sacar el `hidden` no alcanzaba. Medido a 390 px: con `min-w-0` y `truncate`
// solos, un nombre de local de 63 letras llevaba el chip a **450 px y sacaba
// trece elementos fuera de la barra**. Con el techo puesto quedan en 126 px,
// recortados con puntos y cero desbordes, y la barra sigue midiendo 56.
//
// Los tres van juntos: sin `max-w` el chip crece, sin `min-w-0` no puede
// achicarse dentro del flex, y sin `truncate` el texto se sale igual.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const RAIZ = path.resolve(import.meta.dirname, "..");
const SRC = fs
  .readFileSync(path.join(RAIZ, "components/Header.jsx"), "utf8")
  // Los comentarios se sacan antes de mirar: si no, la prosa que explica por qué
  // se sacó el `hidden` haría que el candado lo "encuentre" y dé rojo para
  // siempre. Es el falso positivo que este repo ya tuvo tres veces.
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

/** El bloque del botón del contexto activo, que es el que se defiende. */
function bloqueDelChip() {
  const i = SRC.indexOf("contexto.esDeposito");
  assert.ok(i > 0, "no encontré el chip de contexto en el encabezado");
  // Desde el `{esAdmin && contexto &&` que lo abre hasta un poco después.
  const desde = SRC.lastIndexOf("esAdmin && contexto", i);
  return SRC.slice(desde, i + 400);
}

test("el chip NO se oculta en angosto", () => {
  const bloque = bloqueDelChip();
  assert.doesNotMatch(
    bloque,
    /hidden\s+sm:flex/,
    "volvió el `hidden sm:flex`: desde el celular no se sabría en qué ubicación estás, " +
      "y el precio que muestra el catálogo depende de eso"
  );
});

test("y no rompe la barra con un nombre largo: techo, encogible y recortado", () => {
  const bloque = bloqueDelChip();
  assert.match(bloque, /max-w-36/, "sin techo el chip crece con el texto");
  assert.match(bloque, /sm:max-w-none/, "el techo tiene que soltarse donde sobra lugar");
  assert.match(bloque, /min-w-0/, "sin esto no puede achicarse dentro del flex");
  assert.match(bloque, /truncate/, "sin esto el texto se sale igual");
});

test("el ícono no se deforma cuando el texto se achica", () => {
  const bloque = bloqueDelChip();
  const iconos = bloque.match(/<(Warehouse|Store)[^>]*>/g) || [];
  assert.equal(iconos.length, 2, "tienen que estar los dos íconos, depósito y local");
  for (const i of iconos) {
    assert.match(i, /shrink-0/, `${i.slice(0, 20)}… se va a aplastar al truncar el texto`);
  }
});

// ── LA BARRA NO DESBORDA EN EL TELÉFONO ───────────────────────────────────
//
// Fuera del Panel la barra suma el botón Inicio, y a 390 px el avatar quedaba
// cortado afuera a la derecha. El `min-w-0` del chip no alcanzaba solo: su
// bloque padre tenía el mínimo automático —el ancho de todo su contenido—, así
// que el chip nunca llegaba a achicarse. Y el texto "Inicio" se ve solo de `sm`
// para arriba en los dos modos de menú.

test("el bloque derecho puede achicarse, así el chip cede en vez de empujar al avatar", () => {
  const i = SRC.indexOf("<CampanaNotificaciones");
  assert.ok(i > 0, "no encontré la campana en el encabezado");
  const apertura = SRC.slice(SRC.lastIndexOf("<div", i), i);
  assert.match(apertura, /min-w-0/, "sin `min-w-0` el bloque no se achica y saca al avatar de la barra");
});

test("operador y usuario no se achican: quedan siempre enteros", () => {
  for (const ref of ["operadorRef", "menuRef"]) {
    const div = SRC.match(new RegExp(`<div[^>]*ref=\\{${ref}\\}[^>]*>`));
    assert.ok(div, `no encontré el bloque de ${ref}`);
    assert.match(div[0], /shrink-0/, `el bloque de ${ref} se puede aplastar`);
  }
});

test("en el teléfono el botón Inicio es solo la casa", () => {
  const spans = SRC.match(/<span[^>]*>\s*Inicio\s*<\/span>/g) || [];
  assert.equal(spans.length, 1, "esperaba un solo texto Inicio en el encabezado");
  assert.match(spans[0], /className="hidden sm:inline"/, "el texto Inicio se ve en angosto");
});

// ── EL COLOR DE LO QUE VA EN LA BARRA (2026-12-31) ─────────────────────────
//
// El nombre de quien opera salía en el verde de «ok» sobre la barra amarilla y
// casi no se leía; el ícono del local, igual. Los colores de estado están
// elegidos contra el fondo de la app, y la barra tiene el suyo en cada tema.

/** Lo que se dibuja en la barra: hasta que se abre el menú de la cuenta. */
function laBarra() {
  const desde = SRC.indexOf("esAdmin && contexto &&");
  const hasta = SRC.indexOf("{open &&", desde);
  assert.ok(desde > 0 && hasta > desde, "no encontré la barra en el encabezado");
  return SRC.slice(desde, hasta);
}

test("la barra no usa los colores de estado: ni quien opera, ni el local, ni el depósito", () => {
  assert.doesNotMatch(laBarra(), /--(success|warning|info|danger)-/);
});

test("los tres estados de quien opera y los dos íconos llevan el color de texto de la barra", () => {
  const barra = laBarra();
  const estados = {
    "cuenta propia": barra.slice(barra.indexOf("esCuentaPropia && !operador"), barra.indexOf(") : operador ?")),
    "operador elegido": barra.slice(barra.indexOf(") : operador ?"), barra.indexOf("border-2")),
    "sin operador": barra.slice(barra.indexOf("border-2"), barra.indexOf("Sin operador")),
  };
  for (const [estado, trozo] of Object.entries(estados)) {
    assert.ok(trozo.length > 50, `no encontré «${estado}»`);
    assert.match(trozo, /\$\{theme\.header\.text\}/, estado);
  }
  assert.match(barra, /<Warehouse size=\{13\} className=\{`\$\{theme\.header\.text\} shrink-0`\}/);
  assert.match(barra, /<Store size=\{13\} className=\{`\$\{theme\.header\.text\} shrink-0`\}/);
});

test("Y ESE COLOR SE LEE SOBRE LA BARRA EN TODOS LOS TEMAS", async () => {
  const { SUNMI_THEMES } = await import("../lib/sunmiThemes.js");
  const { createRequire } = await import("node:module");
  const paleta = createRequire(import.meta.url)("tailwindcss/colors");
  const css = fs.readFileSync(path.join(RAIZ, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

  /** El fondo de la barra de un tema, resolviendo `var(--chrome-bg)`. */
  const fondoDe = (tema) => {
    const bloque = css.split("}").find((b) => b.includes(`html[data-theme="${tema}"]`) && b.includes("--header-bg")) ?? css.split("}").find((b) => b.includes("html:not([data-theme])") && b.includes("--header-bg"));
    const valor = (v) => bloque.match(new RegExp(`${v}:\\s*([^;]+);`))[1].trim();
    const fondo = valor("--header-bg");
    return fondo.startsWith("var(") ? valor(fondo.slice(4, -1)) : fondo;
  };
  const colorDe = (clase) => {
    const [, fijo] = clase.match(/^text-\[(#\w{6})\]$/) ?? [];
    if (fijo) return fijo;
    const [, nombre, tono] = clase.match(/^text-([a-z]+)(?:-(\d+))?$/);
    return tono ? paleta[nombre][tono] : paleta[nombre];
  };
  const luz = (hex) => {
    const h = hex.length === 4 ? [...hex.slice(1)].map((x) => x + x).join("") : hex.slice(1);
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contraste = (a, b) => {
    const [x, y] = [luz(a), luz(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };

  const temas = Object.keys(SUNMI_THEMES);
  assert.equal(temas.length, 14);
  const flojos = temas
    .map((t) => [t, contraste(colorDe(SUNMI_THEMES[t].header.text), fondoDe(t))])
    .filter(([, c]) => !(c >= 4.5))
    .map(([t, c]) => `${t}: ${c.toFixed(2)}`);
  assert.deepEqual(flojos, []);
});
