// NADIE LE PASA `options` A SunmiSelectAdv.
//
//   node --import ./scripts/alias-loader.mjs --test components/sunmi/selectSinOptions.test.mjs
//
// La pieza arma sus opciones con los hijos. `options` no la lee: el selector
// compila, se dibuja y se abre VACÍO. Pasó con el medio de pago y los cajeros
// del historial del POS y con el estado de Categorías (2026-12-27).
//
// Mira el árbol del código y no el texto, así que un comentario no lo confunde.
// Lo que no ve: `options` adentro de un objeto desparramado (`{...props}`).

import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const eslint = new ESLint({
  cwd: RAIZ,
  overrideConfigFile: true,
  allowInlineConfig: false,
  overrideConfig: {
    files: ["**/*.{js,jsx}"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      "no-restricted-syntax": ["error", {
        selector: 'JSXOpeningElement[name.name="SunmiSelectAdv"] > JSXAttribute[name.name="options"]',
        message: "SunmiSelectAdv no lee `options` y se abre vacío: las opciones van como hijos, con SunmiSelectOption.",
      }],
    },
  },
});
const lineas = (informe) => informe.flatMap((f) => f.messages.map((m) => `${path.relative(RAIZ, f.filePath)}:${m.line} ${m.message}`));

test("el candado ve un `options` y no se confunde con los hijos ni con un comentario", async () => {
  const revisar = async (jsx) => lineas(await eslint.lintText(`export const X = () => ${jsx};`, { filePath: path.join(RAIZ, "app/x.jsx") }));
  const mal = await revisar("<SunmiSelectAdv\n  value={1}\n  options={[{ value: 1 }]}\n/>");
  assert.equal(mal.length, 1, mal.join("\n"));
  assert.match(mal[0], /app\/x\.jsx:3 SunmiSelectAdv no lee/);
  assert.deepEqual(await revisar("<SunmiSelectAdv value={1}>{/* options={[]} */}<i /></SunmiSelectAdv>"), []);
});

test("ninguna pantalla le pasa `options`", async () => {
  const informe = await eslint.lintFiles(["app/**/*.{js,jsx}", "components/**/*.{js,jsx}"]);
  assert.ok(informe.length > 500, `solo miró ${informe.length} archivos`);
  assert.deepEqual(lineas(informe), []);
});
