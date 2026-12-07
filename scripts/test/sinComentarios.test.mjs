// scripts/test/sinComentarios.test.mjs
//
//   node --test scripts/test/sinComentarios.test.mjs
//
// El sacador de comentarios de los candados: saca los comentarios y NO se come
// código. La contraprueba es la forma vieja de una línea, que pasa estos
// mismos casos de largo.

import { test } from "node:test";
import assert from "node:assert/strict";

import { sinComentarios } from "./sinComentarios.mjs";

const VIEJA = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

test("saca el comentario de línea y el de bloque, conservando los saltos", () => {
  assert.equal(sinComentarios("a(); // nota\nb();"), "a(); \nb();");
  assert.equal(sinComentarios("a(); /* uno\ndos */ b();"), "a(); \n b();");
});

test("una URL adentro de un string no es un comentario: lo que sigue en la línea queda", () => {
  const fuente = "const link = `${raiz}https://operix.cloud/x`; escribir(link);\nconst b = 'http://a/b'; borrar(b);";
  const limpio = sinComentarios(fuente);
  assert.match(limpio, /escribir\(link\)/);
  assert.match(limpio, /borrar\(b\)/);
  // La contraprueba: la forma vieja se los comía.
  assert.doesNotMatch(VIEJA(fuente), /escribir\(link\)/);
  assert.doesNotMatch(VIEJA(fuente), /borrar\(b\)/);
});

test("un // en medio de un string con espacios tampoco", () => {
  const fuente = 'const t = "a // b"; ejecutar(t); // éste sí';
  assert.equal(sinComentarios(fuente), 'const t = "a // b"; ejecutar(t); ');
});

test("las comillas escapadas no cierran el string", () => {
  const fuente = 'const t = "dice \\"// no\\""; ok(); // fuera';
  assert.equal(sinComentarios(fuente), 'const t = "dice \\"// no\\""; ok(); ');
});

test("lo que nombra un comentario no aparece en el resultado", () => {
  const fuente = "// destructivo\nif (x) cerrar();\n/* destructivo */";
  assert.doesNotMatch(sinComentarios(fuente), /destructivo/);
});
