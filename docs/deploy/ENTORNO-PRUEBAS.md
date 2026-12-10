# El ERP de pruebas — pruebas.operix.cloud

Decidido por Emanuel el 2026-12-09. Un segundo ERP, con la **misma imagen que
producción** (mismo commit siempre) y una **copia de su base**, para probar el
MCP —herramientas nuevas, anulaciones, unificaciones— con datos reales y sin
consecuencias.

- **MCP:** `https://pruebas.operix.cloud/api/mcp` (OAuth emitido para ese dominio).
- **Usuarios y contraseñas:** los de producción; vienen en la copia.
- **Se refresca:** todas las noches a las 04:17 de Argentina, desde el último
  backup completo. Lo que se haya hecho en pruebas durante el día se pierde.

## Qué lo separa de producción

Verificado al instalarlo el 2026-12-09, con los comandos de la sección de abajo.

- **Otro PostgreSQL**, en otro contenedor (`erpazul-pruebas-db`) y otro volumen.
  El usuario `erpazul_pruebas` no existe en el de producción y `erpazul` no
  existe en éste. No hubo que tocar la configuración de la base de producción.
- **Otra red de Docker** (`erpazul-pruebas_default`). Desde ahí `erpazul_db` no
  resuelve, y la IP del contenedor de producción no contesta (timeout).
- **Tope de recursos:** 1 GB de memoria y 1 CPU para la app de pruebas, y lo
  mismo para su base. El refresco corre con prioridad baja de CPU y de disco.
- **Nada sale afuera.** `ENTORNO: pruebas` está escrito en el compose, no en un
  `.env`, y apaga toda integración externa (`lib/config/entorno.js`). Cada una
  contesta "Deshabilitado en el entorno de pruebas" sin llamar:
  - la lectura con Gemini: comprobantes, listas de precios, recetas, y el chequeo
    del modelo al arrancar;
  - el lector Groq y cualquier otro lector registrado (`elegirLector`);
  - las notificaciones push (`enviarPush`, `/api/push/probar`);
  - la integración con Azul Chat, que entra desde afuera: se rechaza aunque la
    firma sea buena.
  En el repo no existen facturación fiscal, mails, webhooks salientes ni
  impresión remota (la impresión es del navegador). Relevado el 2026-12-09
  sobre `app/`, `lib/`, `components/`, `instrumentation.js` y el Dockerfile.
  Además, el `.env.pruebas` no lleva ninguna clave externa.
- **El MCP se presenta como de pruebas.** Las instrucciones del servidor y todas
  sus respuestas —resultados, errores del SDK y de la ruta— empiezan con
  "ENTORNO DE PRUEBAS — nada de esto afecta al ERP real"
  (`lib/mcp/marcaPruebas.js`). El conector se llama "ERP Azul PRUEBAS".
- **Sin buscadores:** `X-Robots-Tag: noindex` y un `robots.txt` que niega todo.

## Las piezas

Todo en `scripts/pruebas/`:

- `docker-compose.pruebas.yml`: el proyecto `erpazul-pruebas`. Siempre con
  `--project-directory /srv/produccion/erpazul-pruebas`.
- `refrescar.sh`: carga el último backup en una base NUEVA, compara los conteos
  de `ProductoBase`, `Venta` y `StockLocal` contra los del backup, aplica las
  migraciones, y recién ahí cambia los nombres y reinicia la app. Si algo falla,
  el entorno queda como estaba. Cada corrida deja un renglón en
  `/srv/produccion/erpazul-pruebas/refrescos.log` y en
  `journalctl --user -u erpazul-pruebas-refresco`.
- **El refresco conserva el OAuth de pruebas** (desde el 2026-12-10). Antes
  reemplazaba la base entera, y con eso se perdían los conectores que ChatGPT y
  Claude registraron contra pruebas: el chat insistía con su client_id y recibía
  "cliente no registrado". Y quedaban los clientes y tokens de PRODUCCIÓN que
  trae el backup. Ahora, con la app parada, guarda de la base de antes
  `McpClienteOauth`, `McpCodigoOauth` y `McpTokenOauth` —sin ningún cliente cuyo
  client_id venga en el backup ni tokens o códigos para otro recurso que no sea
  el MCP de pruebas—, vacía esas tres tablas en la base nueva y carga lo
  guardado. El ERP no tiene una tabla de consentimientos aparte: la autorización
  vive en los códigos y los tokens. Si la carga falla con las mismas columnas en
  las dos bases, el refresco falla y el entorno queda como estaba; si las
  columnas cambiaron entre versiones, lo anota como AVISO y sigue con las tablas
  vacías. Al final, `/authorize` con cada cliente conservado tiene que mandar al
  login.
- **Reponer un cliente OAuth perdido:** `restaurar-cliente-oauth.mjs`, con el
  client_id y la redirect_uri que se ven en el log de nginx (`/api/oauth/authorize?…`).
  Corre en un contenedor de la imagen de pruebas que comparte la red de
  `erpazul-pruebas-db` (`--network container:erpazul-pruebas-db`), con
  `NODE_ENV=development` y la `DATABASE_URL` de pruebas hacia `127.0.0.1`. Solo
  clientes públicos (`none`): uno con secreto tiene que registrarse de nuevo.
- `actualizar-imagen.sh <SHA> [--en-seco]`: el último paso de `/deploy`. Usa la
  imagen que el despliegue ya bajó, migra la base de pruebas y recrea la app de
  pruebas. Si falla, vuelve a la imagen anterior y el despliegue de producción
  NO falla: se informa como aviso.
- `systemd/`: el timer de las 04:17, de usuario, igual que el backup diario.
- `nginx/pruebas.operix.cloud`: el sitio, con el certificado de origen
  `*.operix.cloud` que ya usan operix.cloud y chat.operix.cloud.

Un candado (`lib/config/entorno.test.mjs`) se pone rojo si algún archivo de
`scripts/pruebas/` nombra el contenedor, la base o los `.env` de producción.

Los secretos viven en `/srv/produccion/erpazul-pruebas/`, con el mismo mecanismo
que producción: `.env` (solo `APP_IMAGE`) y `.env.pruebas` (el `env_file`),
los dos en 600 y fuera de git. La contraseña de su base y su `AUTH_SECRET` son
propios; nada de pruebas va en el `.env` de producción.

## Sobre la guardia de migraciones

`refrescar.sh` y `actualizar-imagen.sh` corren `prisma migrate deploy` adentro
de un script, así que el hook de la guardia —que mira el texto del comando— no
los ve. Es a propósito y es seguro por construcción: apuntan a la base de
pruebas por una URL que solo resuelve en la red de pruebas, y aplican las
mismas migraciones que `/deploy` ya aplicó en producción con la guardia mirando.

## Instalación (hecha el 2026-12-09; para rehacerla)

1. `install -d -m 700 /srv/produccion/erpazul-pruebas` y escribir ahí `.env`
   (`APP_IMAGE=` la imagen de producción) y `.env.pruebas` (`ENTORNO`,
   `POSTGRES_USER=erpazul_pruebas`, `POSTGRES_PASSWORD`, `POSTGRES_DB=postgres`,
   `DATABASE_URL` hacia `db:5432/erpazul_pruebas`, `AUTH_SECRET` nuevo), en 600.
2. `/srv/produccion/erpazul/scripts/pruebas/refrescar.sh`.
3. El timer: copiar los dos archivos de `scripts/pruebas/systemd/` a
   `~/.config/systemd/user/`, `systemctl --user daemon-reload` y
   `systemctl --user enable --now erpazul-pruebas-refresco.timer`.
4. nginx (pide sudo):
   `sudo cp /srv/produccion/erpazul/scripts/pruebas/nginx/pruebas.operix.cloud /etc/nginx/sites-available/ && sudo ln -sf /etc/nginx/sites-available/pruebas.operix.cloud /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx`
5. DNS en Cloudflare (zona operix.cloud): registro `A`, nombre `pruebas`,
   contenido la IP del VPS, proxy activado (nube naranja), igual que `chat`.
