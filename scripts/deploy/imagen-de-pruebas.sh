#!/usr/bin/env bash
# LA IMAGEN DE PRUEBAS, ANTES DE CORRER LA SUITE EN /deploy.
#
#   git show origin/main:scripts/deploy/imagen-de-pruebas.sh | bash -s -- origin/main
#
# Si `erpazul-test:estable` existe, no hace nada y no dice nada. Si no existe, la
# reconstruye con su receta —`docker/erpazul-test.Dockerfile`, leída de la MISMA
# referencia de git— y lo informa en una línea. Si no puede, FRENA con código 1.
#
# ── POR QUÉ ──────────────────────────────────────────────────────────────────
#
# La imagen ya desapareció del VPS el 2026-09-12 y el 2026-09-16, y volvió a
# faltar en varios despliegues de diciembre: cada vez hubo que reconstruirla a
# mano. La receta está en el repo desde el 2026-09-16; lo que faltaba era que el
# despliegue la usara solo, en vez de depender de que alguien notara la falta.
#
# ── POR QUÉ SE LEE CON `git show` Y NO DEL ÁRBOL ─────────────────────────────
#
# En "Antes de empezar" el árbol del VPS sigue en el SHA viejo: se mueve recién
# en el paso 4, a propósito. Leyendo el script y la receta de `origin/main` no se
# toca el árbol de producción ni se crea ningún archivo. La receta no copia nada
# del contexto (no tiene COPY ni ADD), así que se construye desde stdin, sin
# contexto, igual que con `docker build -f docker/erpazul-test.Dockerfile docker/`.

set -uo pipefail

REF="${1:-origin/main}"
IMAGEN="${IMAGEN_PRUEBAS:-erpazul-test:estable}"
RECETA="docker/erpazul-test.Dockerfile"

if docker image inspect "$IMAGEN" >/dev/null 2>&1; then
  exit 0
fi

if ! receta="$(git show "$REF:$RECETA" 2>&1)"; then
  echo "FRENO: la imagen de pruebas $IMAGEN no está y no se pudo leer su receta $RECETA de $REF: $receta"
  exit 1
fi

if ! salida="$(printf '%s\n' "$receta" | docker build -q -t "$IMAGEN" - 2>&1)"; then
  echo "FRENO: la imagen de pruebas $IMAGEN no está y reconstruirla con $RECETA ($REF) falló:"
  printf '%s\n' "$salida" | tail -n 20
  exit 1
fi

if ! docker image inspect "$IMAGEN" >/dev/null 2>&1; then
  echo "FRENO: se reconstruyó $IMAGEN con $RECETA ($REF) pero docker sigue sin encontrarla."
  exit 1
fi

echo "Imagen de pruebas $IMAGEN no estaba: reconstruida con $RECETA de $REF."
