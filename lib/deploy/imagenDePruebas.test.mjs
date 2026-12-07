// LA IMAGEN DE PRUEBAS SE RECONSTRUYE SOLA EN /deploy, Y SOLO SI FALTA.
//
// `scripts/deploy/imagen-de-pruebas.sh` corre de verdad, con un `docker` falso
// adelante en el PATH que anota lo que le piden y recuerda si la imagen existe.
// Así se ejercen las dos ramas sin tocar ningún docker real:
//
//   · la imagen está → no construye nada y no dice nada;
//   · la imagen falta → construye con la receta del repo, la MISMA que está en
//     `docker/erpazul-test.Dockerfile`, y lo dice en UNA línea;
//   · no se puede construir → FRENO y código 1, nunca un verde.
//
// Y el último candado mira que el paso de /deploy lo llame antes de la suite: sin
// ese puntero el script existe y nadie lo corre, que es como no tenerlo.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const RAIZ = path.resolve(import.meta.dirname, "../..");
const SCRIPT = path.join(RAIZ, "scripts/deploy/imagen-de-pruebas.sh");
const RECETA = path.join(RAIZ, "docker/erpazul-test.Dockerfile");

const DOCKER_FALSO = `#!/usr/bin/env bash
dir="$(dirname "$0")"
echo "$*" >> "$dir/llamadas"
case "$1 $2" in
  "image inspect") [ -f "$dir/existe" ] && exit 0 || exit 1 ;;
esac
if [ "$1" = "build" ]; then
  cat > "$dir/receta-recibida"
  [ -f "$dir/build-falla" ] && { echo "error de build simulado" >&2; exit 1; }
  touch "$dir/existe"
  echo "sha256:abc"
  exit 0
fi
exit 2
`;

function correr({ existe = false, buildFalla = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docker-falso-"));
  fs.writeFileSync(path.join(dir, "docker"), DOCKER_FALSO, { mode: 0o755 });
  if (existe) fs.writeFileSync(path.join(dir, "existe"), "");
  if (buildFalla) fs.writeFileSync(path.join(dir, "build-falla"), "");
  // HEAD y no origin/main: la receta tiene que salir de git, y en el clon de
  // prueba origin/main puede no estar. El script recibe la referencia igual.
  const r = spawnSync("bash", [SCRIPT, "HEAD"], {
    cwd: RAIZ,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, IMAGEN_PRUEBAS: "" },
  });
  const leer = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null);
  const res = {
    status: r.status,
    salida: (r.stdout + r.stderr).trim(),
    llamadas: (leer("llamadas") ?? "").trim().split("\n").filter(Boolean),
    receta: leer("receta-recibida"),
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return res;
}

test("con la imagen presente: no construye nada y no dice nada", () => {
  const r = correr({ existe: true });
  assert.equal(r.status, 0);
  assert.equal(r.salida, "");
  assert.deepEqual(r.llamadas, ["image inspect erpazul-test:estable"]);
});

test("sin la imagen: la reconstruye con la receta del repo y lo dice en una línea", () => {
  const r = correr();
  assert.equal(r.status, 0, r.salida);
  assert.ok(
    r.llamadas.some((l) => l === "build -q -t erpazul-test:estable -"),
    `no construyó erpazul-test:estable: ${r.llamadas.join(" | ")}`
  );
  assert.equal(
    r.receta?.trim(),
    fs.readFileSync(RECETA, "utf8").trim(),
    "lo que le pasó a docker build no es docker/erpazul-test.Dockerfile"
  );
  assert.equal(r.salida.split("\n").length, 1, `informa en más de una línea:\n${r.salida}`);
  assert.match(r.salida, /no estaba: reconstruida con docker\/erpazul-test\.Dockerfile/);
  assert.equal(r.llamadas.at(-1), "image inspect erpazul-test:estable", "no comprobó que quedó");
});

test("si no puede reconstruirla, FRENA con código 1", () => {
  const r = correr({ buildFalla: true });
  assert.equal(r.status, 1);
  assert.match(r.salida, /^FRENO: /);
  assert.match(r.salida, /error de build simulado/);
});

test("la receta no copia nada del contexto, así que se puede construir desde stdin", () => {
  const sinComentarios = fs.readFileSync(RECETA, "utf8").replace(/^\s*#[^\n]*/gm, "");
  assert.doesNotMatch(sinComentarios, /^\s*(COPY|ADD)\b/m);
});

test("/deploy corre el script antes de la suite, leyéndolo de origin/main", () => {
  const skill = fs.readFileSync(path.join(RAIZ, ".claude/skills/deploy/SKILL.md"), "utf8");
  const antes = skill.slice(skill.indexOf("## Antes de empezar"));
  const llamada = antes.indexOf(
    "git show origin/main:scripts/deploy/imagen-de-pruebas.sh | bash -s -- origin/main"
  );
  const suite = antes.indexOf("- Suite en verde.");
  assert.ok(llamada > 0, "el paso 'Antes de empezar' de /deploy no llama a imagen-de-pruebas.sh");
  assert.ok(suite > llamada, "la llamada tiene que ir ANTES de la suite");
});
