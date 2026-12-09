#!/usr/bin/env bash
# scripts/pruebas/refrescar.sh — vuelve a cargar la base del ERP de pruebas
# desde el último backup completo de producción.
#
#   scripts/pruebas/refrescar.sh                 # el último backup
#   scripts/pruebas/refrescar.sh --backup <ruta> # uno elegido
#
# Corre solo todas las noches a las 04:17 de Argentina
# (erpazul-pruebas-refresco.timer) y se puede correr a mano.
#
# ── NUNCA TOCA PRODUCCIÓN ─────────────────────────────────────────────────
#
# Lo único de producción que lee es un ARCHIVO de backup, que ya está en disco.
# No se conecta a su base, no le saca un dump, no mira su contenedor. Todo lo
# demás es del entorno de pruebas: su PostgreSQL, su contenedor, sus volúmenes.
#
# ── SI FALLA, EL ENTORNO QUEDA COMO ESTABA ────────────────────────────────
#
# La copia se carga en una base NUEVA (erpazul_pruebas_nueva), se migra y se
# cuenta ahí. Recién con todo bien se para la app, se cambian los nombres y se
# vuelve a levantar. Si algo falla antes, se borra la nueva y la app sigue con
# la de antes. Si la app no levanta con la nueva, se vuelven los nombres atrás.
# Cada corrida deja su renglón en refrescos.log y en journald.

set -euo pipefail
umask 077
# shellcheck source=comun.sh
source "$(dirname "${BASH_SOURCE[0]}")/comun.sh"

NUEVA="${BASE}_nueva"
VIEJA="${BASE}_vieja"

DUMP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --backup) DUMP="${2:-}"; shift 2 ;;
    *) fallar "argumento desconocido: $1" ;;
  esac
done

exigir_directorio
exec 9>"$PRUEBAS_DIR/.refresco.lock"
flock -n 9 || fallar "ya hay un refresco o una actualización corriendo"

IMG="$(imagen_actual)"
[[ "$IMG" =~ :[0-9a-f]{40}$ ]] || fallar "APP_IMAGE del entorno de pruebas no es un SHA completo: '$IMG'"
docker image inspect "$IMG" >/dev/null 2>&1 || fallar "la imagen $IMG no está en este docker"

# ── 1. EL BACKUP ──────────────────────────────────────────────────────────
#
# El más nuevo de los completos: el diario, el semanal, el mensual o el que
# saca /deploy antes de cada despliegue. Nunca los de fotos.
if [ -z "$DUMP" ]; then
  DUMP="$(find "$BACKUPS_DIR" -maxdepth 1 -type f -regextype posix-extended \
    -regex '.*/(diario-|semanal-|mensual-|pre-[0-9a-f]{8}_)[0-9]{8}_[0-9]{6}\.sql\.gz' \
    -printf '%T@ %p\n' | sort -nr | head -1 | cut -d' ' -f2-)"
fi
[ -n "$DUMP" ] && [ -f "$DUMP" ] || fallar "no hay backup completo en $BACKUPS_DIR"
gzip -t "$DUMP" || fallar "el backup $DUMP no pasa gzip -t"
gunzip -c "$DUMP" | tail -20 | grep -q "PostgreSQL database dump complete" ||
  fallar "el backup $DUMP no tiene la marca de fin del dump"
anotar "refresco desde $(basename "$DUMP") con $IMG"

# ── 2. LO QUE TIENE QUE QUEDAR: LOS CONTEOS DEL BACKUP ────────────────────
contar_en_dump() {
  gunzip -c "$DUMP" | awk -v t="COPY public.\"$1\" " '
    index($0, t) == 1 { dentro = 1; next }
    dentro && $0 == "\\." { dentro = 0; next }
    dentro { n++ }
    END { print n + 0 }'
}
TABLAS=(ProductoBase Venta StockLocal)
declare -A ESPERADO
for t in "${TABLAS[@]}"; do ESPERADO[$t]="$(contar_en_dump "$t")"; done

# ── 3. LA BASE NUEVA ──────────────────────────────────────────────────────
asegurar_volumenes "$IMG"
asegurar_db

limpiar_nueva() {
  psql_pruebas -d postgres -c "DROP DATABASE IF EXISTS $NUEVA WITH (FORCE);" >/dev/null 2>&1 || true
}
limpiar_nueva
psql_pruebas -d postgres -c "CREATE DATABASE $NUEVA;" >/dev/null || fallar "no se pudo crear $NUEVA"

if ! nice -n 10 ionice -c3 gunzip -c "$DUMP" | psql_pruebas -d "$NUEVA" >/dev/null; then
  limpiar_nueva
  fallar "la carga del backup en $NUEVA falló; el entorno sigue con la base de antes"
fi

for t in "${TABLAS[@]}"; do
  hay="$(psql_valor -d "$NUEVA" -c "SELECT count(*) FROM \"$t\";")"
  if [ "$hay" != "${ESPERADO[$t]}" ]; then
    limpiar_nueva
    fallar "$t: el backup trae ${ESPERADO[$t]} filas y la base nueva $hay"
  fi
done

if ! migrar_base "$NUEVA"; then
  limpiar_nueva
  fallar "las migraciones no se aplicaron sobre $NUEVA; el entorno sigue con la base de antes"
fi

# ── 4. EL CAMBIO, CON LA APP PARADA ───────────────────────────────────────
HABIA_BASE="$(psql_valor -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '$BASE';")"
compose_pruebas stop app >/dev/null 2>&1 || true
psql_pruebas -d postgres -c "DROP DATABASE IF EXISTS $VIEJA WITH (FORCE);" >/dev/null
if [ "$HABIA_BASE" = "1" ]; then
  psql_pruebas -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$BASE';" >/dev/null
  psql_pruebas -d postgres -c "ALTER DATABASE $BASE RENAME TO $VIEJA;" >/dev/null
fi
psql_pruebas -d postgres -c "ALTER DATABASE $NUEVA RENAME TO $BASE;" >/dev/null

volver_atras() {
  compose_pruebas stop app >/dev/null 2>&1 || true
  psql_pruebas -d postgres -c "DROP DATABASE IF EXISTS $BASE WITH (FORCE);" >/dev/null 2>&1 || true
  if [ "$HABIA_BASE" = "1" ]; then
    psql_pruebas -d postgres -c "ALTER DATABASE $VIEJA RENAME TO $BASE;" >/dev/null 2>&1 || true
  fi
  compose_pruebas up -d --no-deps app >/dev/null 2>&1 || true
}

SHA="${IMG##*:}"
compose_pruebas up -d --no-deps app >/dev/null 2>&1 || { volver_atras; fallar "la app de pruebas no se pudo levantar; se volvió a la base de antes"; }
if ! segundos="$(esperar_app "$SHA")"; then
  volver_atras
  fallar "la app de pruebas no contestó en 90 s con la base nueva; se volvió a la base de antes"
fi

psql_pruebas -d postgres -c "DROP DATABASE IF EXISTS $VIEJA WITH (FORCE);" >/dev/null || true

resumen=""
for t in "${TABLAS[@]}"; do resumen="$resumen $t=${ESPERADO[$t]}"; done
ULTIMA="$(psql_valor -d "$BASE" -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1;")"
anotar "OK: $(basename "$DUMP") ->$resumen; última migración $ULTIMA; app arriba a los ${segundos}s"
