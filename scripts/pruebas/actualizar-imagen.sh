#!/usr/bin/env bash
# scripts/pruebas/actualizar-imagen.sh — pone el ERP de pruebas en la MISMA
# imagen que producción.
#
#   scripts/pruebas/actualizar-imagen.sh <SHA_COMPLETO>            # lo hace
#   scripts/pruebas/actualizar-imagen.sh <SHA_COMPLETO> --en-seco  # solo mira
#
# Es el último paso de /deploy. SI FALLA, EL DESPLIEGUE DE PRODUCCIÓN NO FALLA:
# se informa como aviso. Por eso este script no toca nada de producción —ni su
# contenedor, ni su base, ni su `.env`— y tampoco baja imágenes: usa la que el
# despliegue ya bajó. Si no está en el docker local, frena.
#
# Qué hace, en orden:
#   1. comprueba que la imagen exista localmente con ese SHA en su etiqueta y
#      en su APP_BUILD_ID;
#   2. guarda el `.env` del entorno de pruebas y escribe el APP_IMAGE nuevo;
#   3. migra la base de pruebas con la imagen nueva, comprobando el conteo;
#   4. recrea solo la app de pruebas y espera que conteste con ese SHA.
# Si 3 o 4 fallan, vuelve el APP_IMAGE al de antes y recrea con él.
#
# `--en-seco` hace solo las comprobaciones de 1 y dice qué haría: no escribe,
# no migra y no recrea.

set -euo pipefail
umask 077
# shellcheck source=comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"

SHA="${1:-}"
EN_SECO=0
[ "${2:-}" = "--en-seco" ] && EN_SECO=1
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || fallar "uso: actualizar-imagen.sh <SHA_COMPLETO> [--en-seco]"

IMG="ghcr.io/islaemanuel25-glitch/erpmanual:$SHA"
exigir_directorio

# ── 1. LA IMAGEN, LA QUE YA BAJÓ EL DESPLIEGUE ────────────────────────────
docker image inspect "$IMG" >/dev/null 2>&1 || fallar "la imagen $IMG no está en este docker (el despliegue la tendría que haber bajado)"
REV="$(docker image inspect "$IMG" --format '{{index .Config.Labels "org.opencontainers.image.revision"}}')"
BUILD="$(docker image inspect "$IMG" --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -m1 '^APP_BUILD_ID=' | cut -d= -f2-)"
[ "$REV" = "$SHA" ] || fallar "la etiqueta revision de $IMG dice '$REV'"
[ "$BUILD" = "$SHA" ] || fallar "el APP_BUILD_ID de $IMG dice '$BUILD'"

ANTES="$(imagen_actual)"
if [ "$EN_SECO" = "1" ]; then
  echo "EN SECO: el entorno de pruebas está en '${ANTES:-ninguna}'."
  echo "EN SECO: pasaría a $IMG (revision y APP_BUILD_ID coinciden), migraría $BASE y recrearía $CONT_APP en 127.0.0.1:$PUERTO_APP."
  docker ps --filter "name=^${CONT_DB}\$" --format 'EN SECO: {{.Names}} {{.Status}}' | grep . || echo "EN SECO: $CONT_DB no está corriendo; se levantaría."
  exit 0
fi

exec 9>"$PRUEBAS_DIR/.refresco.lock"
flock -w 600 9 || fallar "hay un refresco corriendo hace más de 10 minutos"

if [ "$ANTES" = "$IMG" ] && curl -s -m 2 "http://127.0.0.1:$PUERTO_APP/api/version" | grep -q "$SHA"; then
  anotar "ya estaba en $IMG; no se hizo nada"
  exit 0
fi

# ── 2. EL APP_IMAGE NUEVO, CON LA COPIA DEL ANTERIOR ──────────────────────
install -d -m 700 "$PRUEBAS_DIR/env-anteriores"
cp -a "$PRUEBAS_DIR/.env" "$PRUEBAS_DIR/env-anteriores/env-$(date -u +%Y%m%d_%H%M%S)"
poner_imagen() {
  sed -i "s#^APP_IMAGE=.*#APP_IMAGE=$1#" "$PRUEBAS_DIR/.env"
  grep -q "^APP_IMAGE=$1\$" "$PRUEBAS_DIR/.env" || echo "APP_IMAGE=$1" >>"$PRUEBAS_DIR/.env"
}
volver() {
  if [ -n "$ANTES" ]; then
    poner_imagen "$ANTES"
    compose_pruebas up -d --no-deps app >/dev/null 2>&1 || true
  fi
}
poner_imagen "$IMG"

asegurar_volumenes "$IMG"
asegurar_db

# ── 3. MIGRAR LA BASE DE PRUEBAS, SI YA EXISTE ────────────────────────────
#
# La primera vez todavía no hay base: la crea el refresco, que migra solo.
HAY_BASE="$(psql_valor -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '$BASE';")"
if [ "$HAY_BASE" = "1" ]; then
  migrar_base "$BASE" || { volver; fallar "las migraciones de $SHA no se aplicaron en la base de pruebas; quedó en $ANTES"; }
else
  anotar "todavía no hay base de pruebas: correr scripts/pruebas/refrescar.sh"
fi

# ── 4. RECREAR SOLO LA APP DE PRUEBAS ─────────────────────────────────────
compose_pruebas up -d --no-deps app >/dev/null 2>&1 || { volver; fallar "no se pudo recrear $CONT_APP; quedó en $ANTES"; }
if [ "$HAY_BASE" = "1" ]; then
  segundos="$(esperar_app "$SHA")" || { volver; fallar "$CONT_APP no contestó con $SHA en 90 s; quedó en $ANTES"; }
  anotar "OK: el entorno de pruebas quedó en $IMG (arriba a los ${segundos}s)"
else
  anotar "OK: APP_IMAGE en $IMG; falta el primer refresco"
fi
