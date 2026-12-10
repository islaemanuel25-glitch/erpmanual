# scripts/pruebas/comun.sh — lo que comparten refrescar.sh y actualizar-imagen.sh.
#
# Se carga con `source`, no se corre. Todo lo de acá apunta al entorno de
# pruebas y a nada más: su directorio, su proyecto de Compose, sus contenedores
# y sus volúmenes. Un candado (lib/config/entorno.test.mjs) se pone rojo si
# algún archivo de esta carpeta nombra el contenedor, la base o los .env de
# producción.

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PRUEBAS_DIR="${PRUEBAS_DIR:-/srv/produccion/erpazul-pruebas}"
BACKUPS_DIR="${BACKUPS_DIR:-/srv/produccion/backups}"
COMPOSE_PRUEBAS="$AQUI/docker-compose.pruebas.yml"
BITACORA="$PRUEBAS_DIR/refrescos.log"

CONT_DB="erpazul-pruebas-db"
CONT_APP="erpazul-pruebas"
PUERTO_APP="3010"
USUARIO_DB="erpazul_pruebas"
BASE="erpazul_pruebas"
# El recurso OAuth del MCP de pruebas: la audiencia de sus tokens.
RECURSO_MCP_PRUEBAS="https://pruebas.operix.cloud/api/mcp"

VOL_PGDATA="erpazul-pruebas-pgdata"
VOL_COMPROBANTES="erpazul-pruebas-comprobantes"
VOL_FOTOS="erpazul-pruebas-fotos-productos"

compose_pruebas() {
  docker compose --project-directory "$PRUEBAS_DIR" -f "$COMPOSE_PRUEBAS" "$@"
}

anotar() {
  local linea
  linea="$(date -u +%Y-%m-%dT%H:%M:%SZ) [$(basename "$0")] $*"
  echo "$linea"
  echo "$linea" >>"$BITACORA" 2>/dev/null || true
}

fallar() {
  anotar "FALLÓ: $*"
  trap - EXIT
  exit 1
}

# Si algo corta el script sin pasar por `fallar` —un `set -e` sobre un comando
# que no se esperaba que fallara—, igual queda anotado. Sin esto, el 2026-12-10
# un refresco murió en silencio: sin renglón en el log y sin decir dónde.
# El ERR guarda la línea donde se cortó; el EXIT la anota si salió mal.
set -E
LINEA_DEL_CORTE="?"
trap 'LINEA_DEL_CORTE="$LINENO: $BASH_COMMAND"' ERR
trap 'cod=$?; if [ "$cod" -ne 0 ]; then anotar "FALLÓ: se cortó con código $cod en la línea $LINEA_DEL_CORTE"; fi' EXIT

# El SHA de la imagen que el entorno de pruebas tiene puesta, o vacío.
imagen_actual() {
  grep -m1 '^APP_IMAGE=' "$PRUEBAS_DIR/.env" 2>/dev/null | cut -d= -f2-
}

# psql adentro del PostgreSQL de pruebas, como su usuario.
psql_pruebas() {
  docker exec -i -e PGOPTIONS="-c client_min_messages=warning" "$CONT_DB" psql -U "$USUARIO_DB" -X -q -v ON_ERROR_STOP=1 "$@"
}

# Un número de psql, sin encabezados ni espacios.
psql_valor() {
  psql_pruebas -At "$@" | tr -d '[:space:]'
}

# Los secretos y el directorio: sin esto no se hace nada.
exigir_directorio() {
  [ -d "$PRUEBAS_DIR" ] || fallar "no existe $PRUEBAS_DIR (ver docs/deploy/ENTORNO-PRUEBAS.md, instalación)"
  [ -f "$PRUEBAS_DIR/.env.pruebas" ] || fallar "falta $PRUEBAS_DIR/.env.pruebas"
  [ -f "$PRUEBAS_DIR/.env" ] || fallar "falta $PRUEBAS_DIR/.env (APP_IMAGE)"
  local modo
  modo="$(stat -c '%a' "$PRUEBAS_DIR/.env.pruebas")"
  [ "$modo" = "600" ] || fallar "$PRUEBAS_DIR/.env.pruebas tiene permisos $modo; tienen que ser 600"
  grep -q "^POSTGRES_USER=$USUARIO_DB\$" "$PRUEBAS_DIR/.env.pruebas" || fallar ".env.pruebas no declara POSTGRES_USER=$USUARIO_DB"
}

# Los volúmenes, con el centinela y el dueño que la aplicación exige
# (docs/RUNBOOK-VOLUMEN-COMPROBANTES.md). Idempotente.
asegurar_volumenes() {
  local img="$1"
  docker volume create "$VOL_PGDATA" >/dev/null
  docker volume create "$VOL_COMPROBANTES" >/dev/null
  docker volume create "$VOL_FOTOS" >/dev/null
  docker run --rm --user 0 --entrypoint sh -v "$VOL_COMPROBANTES:/vol" "$img" \
    -c 'touch /vol/.volumen-comprobantes && chown -R 1000:1000 /vol && chmod 775 /vol' >/dev/null
  docker run --rm --user 0 --entrypoint sh -v "$VOL_FOTOS:/vol" "$img" \
    -c 'touch /vol/.volumen-fotos-productos && chown -R 1000:1000 /vol && chmod 775 /vol' >/dev/null
}

# Levanta el PostgreSQL de pruebas si no está y espera que conteste.
asegurar_db() {
  compose_pruebas up -d db >/dev/null 2>&1 || fallar "no levantó $CONT_DB"
  local i
  for i in $(seq 1 60); do
    docker exec "$CONT_DB" pg_isready -U "$USUARIO_DB" -d postgres >/dev/null 2>&1 && return 0
    sleep 1
  done
  fallar "$CONT_DB no contestó en 60 s"
}

# Cuántas migraciones trae una imagen.
migraciones_de_la_imagen() {
  docker run --rm --entrypoint sh "$1" -c 'ls -1 /app/prisma/migrations | grep -c "^[0-9]"'
}

# Corre `prisma migrate deploy` contra una base de pruebas, en un contenedor
# descartable de la imagen de pruebas, y comprueba el CONTEO (como /deploy).
# La URL viaja por el ambiente, no por la línea de comandos.
migrar_base() {
  local base="$1" esperadas salida
  local url_base url
  url_base="$(grep -m1 '^DATABASE_URL=' "$PRUEBAS_DIR/.env.pruebas" | cut -d= -f2-)"
  [ -n "$url_base" ] || fallar ".env.pruebas no tiene DATABASE_URL"
  # Cambia el nombre de la base y conserva lo que venga después del `?`.
  url="$(printf '%s' "$url_base" | sed -E "s#/[^/?]+(\\?|\$)#/$base\\1#")"
  esperadas="$(migraciones_de_la_imagen "$(imagen_actual)")"
  salida="$(DATABASE_URL="$url" compose_pruebas run --rm -T --no-deps -e DATABASE_URL app prisma migrate deploy 2>&1)" ||
    { echo "$salida" | tail -20; return 1; }
  echo "$salida" | grep -q "^$esperadas migrations found in prisma/migrations" ||
    { echo "$salida" | tail -20; echo "esperaba $esperadas migraciones"; return 1; }
  return 0
}

# Espera que la app de pruebas conteste /api/version con el SHA pedido.
esperar_app() {
  local sha="$1" i
  for i in $(seq 1 90); do
    if curl -s -m 2 "http://127.0.0.1:$PUERTO_APP/api/version" | grep -q "$sha"; then
      echo "$i"
      return 0
    fi
    sleep 1
  done
  return 1
}
