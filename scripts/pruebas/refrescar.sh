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
    -printf '%T@ %p\n' | sort -nr | awk 'NR == 1 { sub(/^[^ ]+ /, ""); print }')"
fi
[ -n "$DUMP" ] && [ -f "$DUMP" ] || fallar "no hay backup completo en $BACKUPS_DIR"
gzip -t "$DUMP" || fallar "el backup $DUMP no pasa gzip -t"
gunzip -c "$DUMP" | tail -20 | grep -c "PostgreSQL database dump complete" >/dev/null ||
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

# ── 4. EL OAUTH ES DE PRUEBAS, NO DE PRODUCCIÓN (desde el 2026-12-10) ─────
#
# El backup trae los clientes y tokens OAuth de PRODUCCIÓN, y la base de antes
# tiene los de PRUEBAS: los conectores que ChatGPT y Claude registraron contra
# pruebas.operix.cloud. Reemplazar la base entera tiraba los segundos —el chat
# insiste con su client_id y recibe "cliente no registrado"— y dejaba los
# primeros, que son credenciales de producción adentro de una copia.
#
# Ahora, con la app PARADA para que no cambie nada a mitad de camino:
#   1. se guardan de la base de antes los clientes, códigos y tokens de pruebas:
#      ningún cliente cuyo client_id venga en el backup de producción ni que
#      tenga un token para otro recurso, y solo códigos y tokens para el MCP de
#      pruebas;
#   2. en la base nueva se vacían las tres tablas (lo de producción no queda
#      nunca, pase lo que pase después) y se carga lo guardado.
# Si las columnas de esas tablas son las mismas en las dos bases y la carga
# falla, el refresco falla y el entorno queda como estaba. Si cambiaron entre
# versiones, se avisa en el log y se sigue con las tablas vacías: el resto del
# refresco no se rompe por esto.
TABLAS_OAUTH=(McpClienteOauth McpCodigoOauth McpTokenOauth)
HABIA_BASE="$(psql_valor -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = '$BASE';")"
compose_pruebas stop app >/dev/null 2>&1 || true
reponer_app() { compose_pruebas up -d --no-deps app >/dev/null 2>&1 || true; }

columnas_oauth() {
  psql_pruebas -d "$1" -At -c "SELECT table_name || '.' || column_name || ':' || data_type FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name IN ('McpClienteOauth','McpCodigoOauth','McpTokenOauth') ORDER BY 1;"
}

GUARDADO="$PRUEBAS_DIR/oauth-guardado"
rm -rf "$GUARDADO"
install -d -m 700 "$GUARDADO"
AVISO_OAUTH=""
CLIENTES_CONSERVADOS=0
if [ "$HABIA_BASE" = "1" ]; then
  # Los client_id que trae producción: ésos nunca se conservan. Se validan
  # antes de escribirlos en la consulta (son del ERP: mcp_ y base64url).
  ids_prod="$(psql_pruebas -d "$NUEVA" -At -c 'SELECT "clientId" FROM "McpClienteOauth";' | { grep -E '^mcp_[A-Za-z0-9_-]+$' || true; } | sed "s/.*/'&'/" | paste -sd, -)"
  lista="ARRAY[${ids_prod}]::text[]"
  propios="k.\"clientId\" <> ALL($lista) AND NOT EXISTS (SELECT 1 FROM \"McpTokenOauth\" x WHERE x.\"clienteId\" = k.id AND x.recurso <> '$RECURSO_MCP_PRUEBAS')"
  psql_pruebas -d "$BASE" -c "COPY (SELECT k.* FROM \"McpClienteOauth\" k WHERE $propios ORDER BY k.id) TO STDOUT WITH (FORMAT csv, HEADER)" >"$GUARDADO/McpClienteOauth.csv" &&
    psql_pruebas -d "$BASE" -c "COPY (SELECT c.* FROM \"McpCodigoOauth\" c JOIN \"McpClienteOauth\" k ON k.id = c.\"clienteId\" WHERE $propios AND c.recurso = '$RECURSO_MCP_PRUEBAS' ORDER BY c.id) TO STDOUT WITH (FORMAT csv, HEADER)" >"$GUARDADO/McpCodigoOauth.csv" &&
    psql_pruebas -d "$BASE" -c "COPY (SELECT t.* FROM \"McpTokenOauth\" t JOIN \"McpClienteOauth\" k ON k.id = t.\"clienteId\" WHERE $propios AND t.recurso = '$RECURSO_MCP_PRUEBAS' ORDER BY t.id) TO STDOUT WITH (FORMAT csv, HEADER)" >"$GUARDADO/McpTokenOauth.csv" ||
    { limpiar_nueva; reponer_app; rm -rf "$GUARDADO"; fallar "no se pudo guardar el OAuth de pruebas; el entorno sigue con la base de antes"; }
  CLIENTES_CONSERVADOS=$(($(wc -l <"$GUARDADO/McpClienteOauth.csv") - 1))
fi

# Lo de producción se va SIEMPRE, en su propia transacción, antes de cargar nada.
psql_pruebas -d "$NUEVA" -c 'TRUNCATE "McpTokenOauth", "McpCodigoOauth", "McpClienteOauth" RESTART IDENTITY;' >/dev/null ||
  { limpiar_nueva; reponer_app; rm -rf "$GUARDADO"; fallar "no se pudieron vaciar las tablas OAuth de la base nueva"; }

if [ "$HABIA_BASE" = "1" ]; then
  # Una sola transacción para las tres: o entran todas o ninguna.
  carga="$GUARDADO/carga.sql"
  {
    echo "BEGIN;"
    for t in "${TABLAS_OAUTH[@]}"; do
      cols="$(head -1 "$GUARDADO/$t.csv" | sed 's/[^,]*/"&"/g')"
      echo "COPY \"$t\" ($cols) FROM STDIN WITH (FORMAT csv);"
      tail -n +2 "$GUARDADO/$t.csv"
      echo '\.'
      echo "SELECT setval(pg_get_serial_sequence('\"$t\"', 'id'), COALESCE((SELECT max(id) FROM \"$t\"), 0) + 1, false);"
    done
    echo "COMMIT;"
  } >"$carga"
  if ! psql_pruebas -d "$NUEVA" -f - <"$carga" >/dev/null; then
    if [ "$(columnas_oauth "$BASE")" = "$(columnas_oauth "$NUEVA")" ]; then
      limpiar_nueva; reponer_app; rm -rf "$GUARDADO"
      fallar "el OAuth de pruebas no se pudo reponer en la base nueva; el entorno sigue con la base de antes"
    fi
    AVISO_OAUTH="AVISO: las tablas OAuth cambiaron entre versiones y lo guardado no encaja; el entorno quedó SIN clientes OAuth (los conectores tienen que volver a registrarse)"
    anotar "$AVISO_OAUTH"
    CLIENTES_CONSERVADOS=0
  fi
fi
rm -rf "$GUARDADO"

# ── 5. EL CAMBIO, CON LA APP PARADA ───────────────────────────────────────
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

# ── 6. CADA CONECTOR CONSERVADO SIGUE REGISTRADO ──────────────────────────
#
# Para cada cliente que quedó, /authorize con su client_id y su redirect_uri
# tiene que mandar al login del ERP de pruebas, no contestar "cliente no
# registrado". Es lo que ve el chat al reconectar.
while IFS='|' read -r cid uri; do
  [ -n "$cid" ] || continue
  destino="$(curl -s -m 10 -o /dev/null -w '%{http_code} %{redirect_url}' -G "http://127.0.0.1:$PUERTO_APP/api/oauth/authorize" \
    --data-urlencode response_type=code --data-urlencode "client_id=$cid" --data-urlencode "redirect_uri=$uri" \
    --data-urlencode "resource=$RECURSO_MCP_PRUEBAS" --data-urlencode state=refresco \
    --data-urlencode code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM --data-urlencode code_challenge_method=S256)"
  case "$destino" in
    "302 "*"/login?"*) ;;
    *) volver_atras; fallar "el cliente $cid no quedó registrado (authorize: $destino); se volvió a la base de antes" ;;
  esac
done < <(psql_pruebas -d "$BASE" -At -F'|' -c 'SELECT "clientId", "redirectUris"[1] FROM "McpClienteOauth" ORDER BY id;')

psql_pruebas -d postgres -c "DROP DATABASE IF EXISTS $VIEJA WITH (FORCE);" >/dev/null || true

resumen=""
for t in "${TABLAS[@]}"; do resumen="$resumen $t=${ESPERADO[$t]}"; done
ULTIMA="$(psql_valor -d "$BASE" -c "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name DESC LIMIT 1;")"
anotar "OK: $(basename "$DUMP") ->$resumen; última migración $ULTIMA; app arriba a los ${segundos}s; clientes OAuth de pruebas conservados: $CLIENTES_CONSERVADOS${AVISO_OAUTH:+ ($AVISO_OAUTH)}"
