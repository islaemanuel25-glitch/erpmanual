# DEC-0013 — Azul Chat entra al ERP por una frontera propia, cerrada y de solo lectura

**Fecha:** 2026-10-06
**Estado:** VIGENTE. Tandas 1 a 3 desplegadas en producción (`06cc951`, con la
migración `20261006120000_vinculo_integracion`), la integración apagada por no
tener `AZUL_CHAT_INTEGRACION_SECRET` configurado. La tanda 4 —el canje del
código por un token de delegación, `mi_alcance` y el botón del ERP, con la
migración `20261006150000_delegacion_integracion`— está en código y SIN
desplegar (ver "El canje y la delegación", abajo). **La tanda 4 reemplaza el
contrato de delegación de las tandas 2 y 3**: el código del vínculo ya no viaja
en las consultas.
**Alcance:** cómo una aplicación externa (Azul Chat) le pide datos al ERP en
nombre de una persona.

## Contexto

Azul Chat va a ser una aplicación independiente. El ERP sigue siendo la fuente
de verdad de usuarios, roles, locales y ventas, y Azul Chat no tiene acceso a
su base. La primera capacidad es `ventas_resumen`, sin IA.

Lo que el ERP tenía para autenticar es todo de PERSONAS en un navegador: el JWT
de `erpazul_sesion` firmado con `AUTH_SECRET` (`lib/auth.js`), con los permisos
congelados por ocho horas; la cookie de contexto operativo
(`lib/contexto.js`); el grupo activo del admin, que `grupo-activo/set` deja
elegir sin restricción; y los vouchers del POS offline, que también firman con
`AUTH_SECRET` (`verificarTokenIgnorandoVencimiento`, `lib/auth.js:35`). Darle cualquiera de esas cosas a una
aplicación le daba el ERP entero, y filtrarlas filtraba todas las sesiones.

## Decisión

Seis pasos separados, cada uno en su pieza de `lib/integraciones/azul-chat/`:

1. **La aplicación** se autentica con un secreto propio,
   `AZUL_CHAT_INTEGRACION_SECRET`, firmando cada solicitud con HMAC-SHA256 sobre
   aplicación, marca de tiempo y cuerpo crudo, con ventana de 300 s
   (`autenticacionAplicacion.js`). Sin secreto, con uno de menos de 32
   caracteres o con uno igual a `AUTH_SECRET`, la integración se apaga.
2. **El cuerpo** tiene forma cerrada —`capacidad`, `delegacion.token`,
   `alcance.grupoId`/`localId` (solo en capacidades sobre un local),
   `parametros`— y una clave de más lo rechaza (`atender.js`). No hay dónde
   poner un endpoint, SQL, una consulta ni un `usuarioId`.
3. **La capacidad** está en un catálogo congelado (`capacidades.js`). Hoy:
   `ventas_resumen`, que pide `reportes.ver`, el mismo permiso que el reporte
   del ERP del que sale; `mi_alcance` (tanda 4), sin permiso propio;
   `transferencias_eventos`, que pide `transferencias.ver` (ver "Eventos de
   transferencias", abajo); y, desde la Tanda 4A, `pedidos_eventos`
   (`pedidos.ver`), `envios_eventos` y `cancelaciones_eventos`
   (`transferencias.ver`) (ver "Eventos de pedidos, envíos y cancelaciones");
   y, desde la Tanda 7A, `cajas_resumen` (`tesoreria.ver`) (ver "Las cajas de
   un día", abajo); y, desde la Tanda 8A, `stock_consulta` (`stock.ver`) (ver
   "El stock de un local", abajo); y, desde la Tanda 9A, `pedidos_pendientes`
   (`pedidos.ver`) (ver "Los pedidos pendientes de un local", abajo).
4. **La delegación** (desde la tanda 4): la persona en cuyo nombre se pregunta
   SALE del token de delegación —es el dueño del vínculo que se canjeó—. Hasta
   la tanda 3 viajaba un `usuarioId` que Azul Chat afirmaba y la puerta
   comparaba con el código del vínculo.
5. **La autorización** se decide contra la base EN ESE MOMENTO
   (`autorizacion.js`): usuario existente y activo, rol actual con el permiso
   (vía `checkPerm`), local con grupo real igual al pedido, y local dentro del
   alcance actual —su local fijo si no es admin; el grupo de su local fijo si
   es admin con local; cualquiera si es admin sin local, como en el ERP—.
6. **La capacidad se ejecuta** con el alcance AUTORIZADO, no con el pedido.

`ventas_resumen` no tiene fórmula propia: el `where` comercial del período, el
`select`, el total y el desglose salieron de
`app/api/reportes-ventas/general/route.js` a `lib/reportes-ventas/resumenVentas.js`
y el reporte pasó a consumirlos.

## Motivo

El de cada paso está escrito en la cabecera de su archivo. El de fondo: la
aplicación no debe poder más que la persona en su propio ERP, y lo que la
persona puede se mira hoy, no en el login.

## Consecuencias

- Un permiso quitado o un usuario desactivado dejan de valer en la próxima
  solicitud, sin esperar a que venza ningún token.
- **Riesgo aceptado de V1** (decidido por Emanuel el 2026-10-06): no se
  guardan las firmas vistas, así que una solicitud capturada se puede repetir
  dentro de los 300 s. Con capacidades de solo lectura eso repite una
  consulta y nada más, y el cupo acota cuántas veces. Confirmado de nuevo al
  abrir la ruta HTTP (tanda 3): sigue sin persistencia anti-repetición. **Cuando exista una capacidad que escriba, esto NO
  alcanza**: hará falta idempotencia y protección contra repetición antes de
  habilitarla.
- **Cerrado en la tanda 2: el vínculo.** Ni el secreto de la aplicación ni un
  `usuarioId` alcanzan: la persona tiene que haber autorizado a Azul Chat desde
  su sesión del ERP (`POST /api/integraciones/azul-chat/vinculo/autorizar`), que
  le muestra una vez un código al azar; el ERP guarda solo su SHA-256 en
  `VinculoIntegracion`. El vínculo es una condición MÁS: no reemplaza permiso,
  actividad ni alcance, que se siguen releyendo en cada consulta.
  **Superado en la tanda 4:** en las tandas 2 y 3 ese código viajaba en CADA
  consulta, junto al `usuarioId` — era una contraseña permanente que Azul Chat
  tenía que guardar recuperable. Ver "El canje y la delegación".
- **Quién autoriza y quién revoca.** Autoriza solo la persona, para sí misma:
  el código se le muestra a quien autoriza, así que autorizar por otro sería
  quedarse con su identidad. Revoca la persona misma, o quien hoy puede darla
  de baja (`autorizarGestionUsuarios` + `dentroDeAlcance`, la regla de
  `/api/usuarios/eliminar/[id]`): revocar corta menos que dar de baja.
  Revocar es el rollback: el vínculo no se borra ni se edita, lo garantiza un
  trigger.
- **Admin global:** sin local fijo consulta cualquier grupo y local que el ERP
  le deja elegir; con local fijo, el grupo de ese local. Confirmado por
  Emanuel el 2026-10-06: Azul Chat no tiene un modelo territorial propio.

## La ruta HTTP (tanda 3)

`POST /api/integraciones/azul-chat/consultar`, la única. Server-to-server: no
lee cookies ni `Authorization`, no contesta CORS, toda respuesta va con
`Cache-Control: no-store` y `X-Content-Type-Options: nosniff`. Solo exporta
POST; el resto lo contesta Next con 405.

- **Cabeceras:** `Content-Type: application/json` (a lo sumo
  `; charset=utf-8`), `x-erp-integracion-aplicacion: azul-chat`,
  `x-erp-integracion-marca: <segundos Unix>`, `x-erp-integracion-firma: <hex>`.
- **Firma:** HMAC-SHA256 con `AZUL_CHAT_INTEGRACION_SECRET` sobre los bytes
  `"v1\n" + aplicacion + "\n" + marca + "\n"` seguidos de los BYTES del cuerpo
  tal como viajan. La ruta lee el cuerpo como bytes (`cuerpoHttp.js`), sin
  `req.json()` ni `req.text()`, y la firma se verifica sobre esos bytes antes
  de decodificarlos.
- **Cuerpo:** máximo 4096 bytes (por `Content-Length` y por lo que llega), UTF-8
  estricto, y JSON CANÓNICO: `JSON.stringify(JSON.parse(cuerpo)) === cuerpo`.
  Es lo que produce `JSON.stringify` del lado de Azul Chat, y cierra las claves
  repetidas y cualquier diferencia entre parsers: no se puede firmar una cosa
  y ejecutar otra.
- **Respuesta pública** (`respuestaPublica.js`): 200 `{ ok, datos }`; 400
  SOLICITUD_INVALIDA, PERIODO_INVALIDO o PERIODO_DEMASIADO_LARGO; 401
  SOLICITUD_NO_AUTENTICADA (firma, marca o aplicación, sin distinguir); 403
  CAPACIDAD_NO_DISPONIBLE, VINCULO_NO_VALIDO (sin delegación, revocado o
  usuario inexistente: idénticos, para no enumerar), CODIGO_NO_VALIDO (solo en
  el canje, tanda 4) o NO_AUTORIZADO
  (inactivo, sin permiso, fuera de alcance, grupo o local manipulado); 413;
  415; 429 LIMITE_EXCEDIDO con `Retry-After`; 500 ERROR_AL_CALCULAR con una
  `referencia` que también queda en el log; 503 INTEGRACION_NO_DISPONIBLE (sin
  secreto, corto o igual a `AUTH_SECRET`, sin decir cuál). El código interno
  detallado queda en el log, nunca en la respuesta.
- **Cupo V1** (`limitador.js`): en memoria del proceso, ventana fija de un
  minuto, 120 por aplicación y delegación (desde la tanda 4; antes, por
  `usuarioId`) y 240 por aplicación. Eran 30 y 120 hasta el 2026-10-11: Azul
  Chat sincroniza en segundo plano cada 2 minutos (hasta 18 consultas por
  persona y corrida) y cada pantalla de la app gasta 1 (Ventas, 2); con 30, a
  la app le quedaban 12 por minuto y una navegación rápida real (24 pedidos en
  51 s) dio 429. El motivo y la cuenta están en `limitador.js`. Cuenta después de
  la firma y antes de la base. No es el limitador del login, que decide otra
  cosa (perdona aciertos) y vive adentro de su ruta.
- **Solo lectura:** la prueba de base saca una huella de TODAS las tablas antes
  y después de 41 respuestas —válidas, rechazadas y diez concurrentes— y tiene
  que ser idéntica.
- **Sin timeout propio:** el repo no tiene una convención para cortar
  consultas Prisma; el costo lo acota el período de hasta 31 días de un solo
  local.

## El canje y la delegación (tanda 4)

**Por qué.** Con el contrato de las tandas 2 y 3, Azul Chat no podía armar una
sesión propia sin inventar identidad: el código no decía de quién era (la
persona tenía que escribir su `usuarioId`), comprobarlo exigía correr una
consulta de ventas sobre un local que Azul Chat no conocía, y había que
guardarlo recuperable porque viajaba en cada consulta. Aprobado por Emanuel el
2026-10-06: código humano temporal, canje por un token propio, tabla separada,
y `mi_alcance` en la misma tanda.

**Tres cosas distintas:**

- **La autorización humana** — `VinculoIntegracion`, sin cambios de esquema:
  la persona, desde su sesión del ERP, autoriza a Azul Chat. Volver a autorizar
  revoca la anterior.
- **El código de canje** — credencial HUMANA. Es el código que `autorizar`
  devuelve una vez (`codigoCanje`, con `venceEn`), `vin1_` + 32 bytes al azar.
  El ERP guarda solo su SHA-256, en `VinculoIntegracion.codigoHash` como antes.
  Vale **10 minutos** desde `autorizadoEn` (`VIDA_CODIGO_CANJE_MS`) y **un
  solo canje**. No sirve para consultar.
- **El token de delegación** — credencial de MÁQUINA. `del1_` + 32 bytes al
  azar, generado solo al canjear y entregado solo al backend de Azul Chat. El
  ERP guarda solo su SHA-256 en `DelegacionIntegracion.tokenHash`. Delega
  IDENTIDAD y nada más: no congela rol, permisos, local ni grupo.

**`POST /api/integraciones/azul-chat/vinculo/canjear`** — de servidor a
servidor, con los mismos bordes que `consultar` (misma firma HMAC, JSON
canónico, 4096 bytes, `application/json`, sin cookies ni CORS, `no-store`,
`nosniff`). Cuerpo: exactamente `{ "codigo": "vin1_…" }` — sin `usuarioId`: la
identidad sale del vínculo que el código encuentra. Éxito:
`{ ok: true, datos: { usuarioId, vinculoId, tokenDelegacion, autorizadoEn,
canjeadoEn } }`, sin rol ni permisos. Código inexistente, mal escrito,
vencido, usado, de un vínculo revocado o de una persona inactiva: **403
CODIGO_NO_VALIDO**, idénticos byte a byte. Cupo: 20 canjes por minuto y por
aplicación, en memoria.

**Lo que garantiza la base** (migración `20261006150000_delegacion_integracion`):
`vinculoId` único —un código se canjea UNA vez, también con canjes
simultáneos; la contraprueba sin el índice dejó ganar a los cinco canjes
concurrentes—; un trigger BEFORE INSERT que bloquea el vínculo `FOR SHARE` y
rechaza un vínculo revocado o autorizado hace más de 10 minutos (reloj de la
base, en UTC) y pone `canjeadoEn`; un trigger que impide editar o borrar una
delegación; `tokenHash` único con CHECK de SHA-256 en hex. El trigger de
`VinculoIntegracion` no se tocó.

**Repetición del canje.** La misma solicitud firmada, repetida dentro de los
300 s del HMAC, NO produce un segundo token: el segundo intento choca contra
el índice único y sale CODIGO_NO_VALIDO. Por eso para el canje —que crea una
credencial— el riesgo aceptado de V1 (sin registro de firmas vistas) sigue
acotado: repetir el canje no repite su efecto.

**`consultar` desde la tanda 4:** `delegacion: { token }`. La puerta busca la
delegación por el hash del token con su vínculo, exige que sea de esta
aplicación y que el vínculo esté vigente, y lee AL DUEÑO DEL VÍNCULO. Un
`usuarioId` en el cuerpo es una clave de más (400). Después relee, como
siempre, usuario, actividad, rol, permisos, local, grupo y alcance. El cupo
cuenta por delegación (el hash del token). Token inexistente, de otra
aplicación, mal escrito o de un vínculo revocado: 403 VINCULO_NO_VALIDO.

**Revocación.** La delegación no tiene estado propio: vale mientras su vínculo
esté vigente. Revocar —la persona o quien la puede dar de baja— o volver a
autorizar invalida el token en la próxima consulta, sin depender de que Azul
Chat lo borre. Canje y revocación a la vez: gane quien gane, el token que
resulte no autentica (ejercido en la prueba de base, con los dos órdenes).

**`mi_alcance`** — capacidad de solo lectura, SIN permiso propio (lo mismo que
el ERP le muestra a cualquiera con sesión en `contexto-activo/get` y
`grupos/opciones`) y SIN `alcance` en el cuerpo: lo decide el ERP. Devuelve
`{ capacidad, version: 1, usuario: { id, nombre }, alcance: { modo
(LOCAL | GRUPO + grupoId | GLOBAL | NINGUNO) }, locales: [{ id, nombre,
grupoId, esDeposito, activo }] }`. Sale de la MISMA regla que la puerta
(`alcanceTerritorial` + `localEnAlcance` en `autorizacion.js`), con el grupo
de `getGrupoIdDeLocal`: lo que lista es exactamente lo que `ventas_resumen`
acepta, incluido un depósito en dos grupos (se informa con su grupo real, el
que acepta la puerta). Sirve para armar la interfaz; NO reemplaza la
autorización de cada capacidad. Desde la Tanda 1B cada local trae además
`capacidades` (ver "Las capacidades de cada local", abajo).

**El botón del ERP.** "Vincular Azul Chat" en el menú de la persona
(`components/Header.jsx`), sin permiso: abre `ModalVincularAzulChat`, que llama
a `autorizar` con la sesión, muestra el código una vez con su hora de
vencimiento y un botón para copiarlo, y permite desvincular (`revocar`). El
código vive solo en la memoria del componente: ni URL, ni almacenamiento del
navegador, ni consola; cerrar lo olvida y recargar no lo recupera. `autorizar`
y `revocar` usan la cookie de sesión, que es SameSite=Lax.

**Lo que no hace, y queda anotado:** si la respuesta del canje se pierde, el
código ya está usado y el token también: la persona genera otro código. El
cupo del canje es uno solo por aplicación —quien mande muchos canjes malos
puede demorar los buenos un minuto—; el límite por persona/IP le toca al
backend de Azul Chat.

## Eventos de transferencias (`transferencias_eventos`)

**Estado:** en código, SIN desplegar. Sin migración: lee columnas que ya
existen.

**Qué es el evento.** `TRANSFERENCIA_RECIBIDA` es una transferencia que
`confirmar-recepcion` cerró: en una sola transacción escribe `estado =
"Recibida"`, `fechaRecepcion` y `tieneDiferencias`, y ese estado es terminal.
El evento es del local que RECIBIÓ (`destinoId`); el origen no recibe el mismo
evento. Enviada, Recibiendo, Confirmando y Cancelada no se publican, y una
Recibida sin `fechaRecepcion` tampoco. No hay `TRANSFERENCIA_CORREGIDA`.

**Pedido.** La misma ruta, `POST /api/integraciones/azul-chat/consultar`, con
`capacidad: "transferencias_eventos"`, `delegacion.token`, `alcance: { grupoId,
localId }` y `parametros` con dos claves opcionales y ninguna más: `limite`
(entero de 1 a 100, 50 si falta) y `desde` (exactamente `{ fechaRecepcion,
transferenciaId }`, con la fecha como instante ISO con milisegundos en UTC y el
id entero positivo). Cualquier otra forma es `SOLICITUD_INVALIDA` y no llega a
la base. Permiso `transferencias.ver`, el mismo de `listar`, `detalle`,
`tablero` y `por-destino`; la autorización es la de siempre
(`autorizarIntegracion`), sin cambios: un local fuera del alcance se RECHAZA
(`NO_AUTORIZADO`), nunca se filtra a una lista vacía.

**Respuesta.** `{ capacidad, version: 1, local: { id, nombre }, grupoId, hasta,
eventos, siguiente, hayMas }`. Cada evento: `{ tipo, eventoId,
transferenciaId, fechaRecepcion, origen: { id, nombre, esDeposito }, destino:
{ id, nombre }, tieneDiferencias, lineasConDiferencia }`. Sin importes, sin
líneas, sin personas.

**El cursor.** Orden total `fechaRecepcion` ascendente y, a igual fecha, `id`
ascendente. `desde` es la posición del último evento leído y la consulta trae
lo estrictamente posterior —fecha mayor, o fecha igual e id mayor—, así que dos
recepciones del mismo milisegundo no se pierden ni se repiten. Se leen `limite
+ 1` filas: la de más solo dice `hayMas`. `siguiente` es la posición del
último evento devuelto; si no vino ninguno, es el mismo `desde` (o `null`): el
cursor nunca avanza sobre algo no devuelto. Sin `desde`, la historia arranca
desde el evento más viejo. El ERP no guarda qué leyó Azul Chat: el cursor es
de Azul Chat.

**El margen de 60 s.** `fechaRecepcion` se escribe con el reloj del proceso
ANTES del commit, así que dos confirmaciones concurrentes pueden hacerse
visibles al revés de sus fechas; un cursor que pasara la más vieja antes de su
commit la perdería para siempre. La transacción tiene un tope de 30 s
(`OPCIONES_TX_RECEPCION`, desde el 2026-12-24), así que la capacidad devuelve solo `fechaRecepcion <= ahora − 60
s` y lo informa en `hasta`. Supone una sola instancia del ERP (o relojes
alineados) y que nadie suba ese tope: lo vigilan `frontera.test.mjs` (el
margen, el filtro, una sola transacción con esa constante en
`confirmar-recepcion`, ningún otro escritor de `fechaRecepcion`) y
`transferenciasEventos.test.mjs` (C: a los 30 s no sale; D: a los 60 s sale
una sola vez).

**La clave del evento.** `TRANSFERENCIA_RECIBIDA:<transferenciaId>:<fechaRecepcion
ISO>`. El id solo no alcanza: `admin/reset-operativo` borra transferencias y
reinicia la secuencia, y un id vuelve a existir con otra recepción.

**Las diferencias.** `tieneDiferencias` es la columna de la confirmación;
`lineasConDiferencia` es el conteo canónico del tablero, que salió de
`app/api/transferencias/tablero/route.js` a
`lib/transferencias/lineasConDiferencia.js` sin cambios y el tablero lo
consume. Son dos datos y no se fuerzan a coincidir en filas históricas.

## Eventos de pedidos, envíos y cancelaciones (Tanda 4A)

**Estado:** en código, SIN desplegar. Sin migración y sin columnas nuevas: las
tres leen columnas que ya existen.

**Tres capacidades, no una.** Cada una ordena por OTRA columna de fecha, y un
cursor sobre dos columnas en una sola consulta complicaría justamente lo que
el cursor resuelve. Cada una tiene el mismo pedido, la misma respuesta y el
mismo cursor que `transferencias_eventos`, cambiando solo los nombres:

| Capacidad | Evento | Tabla y columna del hecho | `desde` | Permiso |
|---|---|---|---|---|
| `pedidos_eventos` | `PEDIDO_SOLICITADO` | `PosTransferencia.solicitadoAt` | `{ fechaSolicitud, pedidoId }` | `pedidos.ver` |
| `envios_eventos` | `TRANSFERENCIA_ENVIADA` | `Transferencia.fechaEnvio` | `{ fechaEnvio, transferenciaId }` | `transferencias.ver` |
| `cancelaciones_eventos` | `TRANSFERENCIA_CANCELADA` | `Transferencia.canceladaEn` | `{ fechaCancelacion, transferenciaId }` | `transferencias.ver` |

Las tres: solo lectura, `pideLocal`, el local sale de la autorización y nunca
del cuerpo, el evento es del local DESTINO (el que pidió, o el que recibe) y
nunca del origen, `limite` de 1 a 100 (50 por defecto), `hayMas`, `hasta`,
versión 1 y clave `TIPO:<id>:<fecha ISO>` porque `admin/reset-operativo`
reinicia las secuencias. `mi_alcance` las anuncia solas, por estar en el
catálogo con `pideLocal`.

**El cursor, escrito una vez.** Validar `desde` y `limite`, la condición
"estrictamente después" con desempate por id, `siguiente` y `hayMas` salieron
de `transferenciasEventos.js` a `cursorDeEventos.js`, junto con la lectura del
local de la autorización. `transferencias_eventos` contesta byte a byte lo
mismo que antes: lo fija una huella sha256 de toda su salida para una batería
de casos, tomada sobre `origin/main` 3f439c06 antes de extraer
(`cursorDeEventos.test.mjs`).

**`PEDIDO_SOLICITADO`.** `pos-transferencias/solicitar` pasa el pedido a
"Solicitado" y escribe `solicitadoAt` en el mismo `update`; es el único
escritor y nada la vuelve a tocar (un pedido solicitado pasa a Enviado o a
Cancelado, no vuelve a Borrador). El hecho es `solicitadoAt` no nulo, en
cualquier estado. Permiso `pedidos.ver`: el de `pedidos/historial` y `pedidos/carrito`,
las pantallas donde el local ve sus pedidos (`pos_transferencias.ver` es la
vista del depósito, y `pedidos.solicitar` es para pedir). Datos: `pedidoId`,
`fechaSolicitud`, `origen: { id, nombre }` y `lineas`. Dos avisos para Azul
Chat: hasta la Tanda 9A cancelar un pedido lo BORRABA y el evento dejaba de
existir en el ERP; desde la 9A cancelar lo MARCA (ver "Los pedidos pendientes
de un local") y el PEDIDO_SOLICITADO de un pedido cancelado **sigue saliendo**,
porque se solicitó. Es un cambio esperado: la cancelación no se publica como
evento, y lo que sigue pendiente lo dice `pedidos_pendientes`. Y `lineas` es la
cantidad AL LEER, porque el depósito puede ajustar las líneas mientras el
pedido está Solicitado.

**`TRANSFERENCIA_ENVIADA`.** `crearTransferencia` crea el remito con `estado =
"Enviada"` y `fechaEnvio = new Date()`; es el único escritor. Se eligió
`fechaEnvio` y no `createdAt` —las dos se escriben en el mismo `create`—
porque es la que nombra el hecho y la que usan las pantallas de
Transferencias. Un remito histórico con `fechaEnvio` nula no se publica. El
hecho es `fechaEnvio` no nula, en cualquier estado: un remito recibido o
cancelado igual se envió. Datos: `transferenciaId`, `fechaEnvio`, `origen`,
`lineas` y `pedidoId` (el `posTransferenciaId`, o `null` si vino de una venta;
la venta no sale).

**`TRANSFERENCIA_CANCELADA`.** Entró porque el ERP guarda cuándo se canceló un
remito de forma confiable: `transferencias/cancelar` escribe `estado =
"Cancelada"` y `canceladaEn = new Date()` en el MISMO `update`, al final de su
única transacción, y es terminal. Una cancelación anterior al 2026-08-20 —sin
la columna— queda nula y no se publica. Datos: `transferenciaId`,
`fechaCancelacion`, `origen` y `pedidoId`. Ni el motivo (texto libre) ni quién
canceló.

**Los márgenes.** Las tres usan 60 s, justificados por quién escribe cada fecha:

- `solicitadoAt`: un `update` suelto, sin transacción interactiva; visible en
  milisegundos.
- `fechaEnvio`: la escriben dos transacciones, `pos-transferencias/enviar`
  (`OPCIONES_TX_RECEPCION`, 30 s) y la venta interna de
  `pos-ventas/crear` (`LIMITES_TRANSACCION_DEL_LOCAL`, 30 s). 60 s es el doble
  del timeout más largo.
- `canceladaEn`: la transacción de `transferencias/cancelar`, 30 s con la misma
  constante.

`frontera.test.mjs` fija cada supuesto: un solo escritor por columna, los dos
llamadores de `crearTransferencia`, una transacción con esa constante en
`enviar` y en `cancelar`, ninguna en `solicitar`, y `2 ×
LIMITES_TRANSACCION_DEL_LOCAL.timeout <= margen`. Con su contraprueba.

**Fixture para Azul Chat.** `docs/integraciones/azul-chat/erp-eventos-tanda-4a.json`:
pedidos y respuestas reales de la puerta para las tres capacidades (páginas,
vacía, sin permiso, límite fuera de rango, recorrido completo) y `mi_alcance`,
generados por `scripts/pruebas-db/azulChatEventosTanda4a.mjs` con
`AZUL_CHAT_FIXTURE_SALIDA`. No se edita a mano: se regenera.

## Las cajas de un día (`cajas_resumen`, Tanda 7A)

**Estado:** en código, SIN desplegar. Sin migración: lee columnas que ya
existen.

**Qué contesta.** El pedido del dueño: lo que se vendió en efectivo y en
débito, los retiros con su motivo y a quién, si cada caja está correcta o no
y con cuánto, y las ventas por turno ("turno tarde", "turno mañana"). Por
local y por UN día argentino, agrupado por turno operativo y, dentro de cada
uno, sus cajas. Las cajas anteriores a los turnos operativos van a "Sin turno
asignado", al final.

**Pedido.** `pideLocal`, solo lectura, el local sale de la autorización.
`parametros`: `periodo` —`{tipo:"hoy"}`, `{tipo:"ayer"}` o
`{tipo:"fecha", fecha:"AAAA-MM-DD"}`, no futura— y `turnoOperativo` opcional,
por nombre (sin mayúsculas ni acentos) o por id, entre los del local. Uno que
el local no tiene contesta 400 `TURNO_OPERATIVO_INVALIDO` nombrando los que
tiene: es el único código público nuevo, y el texto sale tal cual porque la
persona ya fue autorizada para ese local. Con turno pedido, el turno aparece
aunque no haya tenido cajas.

**Permiso: `tesoreria.ver`.** Las pantallas que muestran cajas piden
permisos distintos: Tesorería `tesoreria.ver`
(`app/api/finanzas/tesoreria/route.js`, `checkPerm(session,
PERMISO_VER_TESORERIA)`), Auditoría POS `reportes.ver`
(`lib/auditoria-pos-ventas/scope.js`) y la ficha del turno en Finanzas
`finanzas.ver`. Se tomó el más restrictivo, que además es la pantalla de la
que salen estas cajas. Hoy ningún rol del sistema lo trae: lo usa Admin, o un
rol al que se le asigne. `frontera.test.mjs` lo fija.

**Respuesta (versión 1).** `{ capacidad, version, local, grupoId, periodo:
{tipo, fecha, zonaHoraria}, turnoOperativoPedido, turnosOperativos: [...],
advertencias }`. Cada turno: `turnoOperativo: {id|null, nombre}`,
`sinTurnoAsignado`, `totales: {cantidadVentas, totalVendido, ventasEfectivo,
ventasPorMedio, ventasNoCobradas}` y `cajas`. Cada caja: `id`, `etiqueta`,
`operador`, `apertura`, `cierre`, `estado`, `montoInicial`, `cantidadVentas`,
`totalVendido`, `ventasEfectivo`, `ventasPorMedio` (cobrados, con las
etiquetas del ERP), `ventasNoCobradas` (FIADO, `cobrado: false`), `retiros`
(`{tipo, monto, motivo, aQuien, recibidoPor, hora, registradoPor}`),
`ingresos`, `efectivoEsperado`, `efectivoContado`, `diferencia: {monto, tipo:
FALTA|SOBRA|NINGUNA}`, `efectivoRetiradoCierre`, `fondoDejadoCierre` y
`verificacionTesoreria: VERIFICADA|FALTA_VERIFICAR|NO_APLICA`. Montos como
texto decimal. Nada de costos, ganancias, comisiones, productos ni clientes.

**Sin fórmula propia.** De dónde sale cada número:

- Qué cajas entran al día, su turno operativo, las entregas y su verificación,
  los pagos desde la caja y los Caja +/−: `leerTesoreria` con `rangoDeTesoreria`
  (`lib/tesoreria/lecturaTesoreriaServer.js`), la lectura de la pantalla de
  Tesorería. Una caja con turno entra entera por su fecha operativa; una sin
  turno, por el instante de sus hechos.
- El grupo y el orden: `grupoDeTesoreria` y `compararGrupos`
  (`lib/tesoreria/turnoComercial.js`).
- Lo vendido, por caja y por turno: `resumirVentas` y `desglosarPorMedio`
  (`lib/reportes-ventas/resumenVentas.js`, por `mediosDePagoDe` de
  `ventasResumen.js`) sobre las MISMAS ventas que toma Tesorería:
  `whereVentasDeTesoreria`, que salió de `leerTesoreria` sin cambiar su
  `where` (comercial: sin anuladas ni internas). Los totales del turno son las
  ventas de sus cajas, contadas con la misma pieza.
- El estado: `estadoDelTurno` (`lib/caja/cierreRelevo.js`). Correcta, sobra o
  falta: `resultadoCierre` (`lib/caja/vistaTurno.js`) con el esperado guardado
  al cerrar o, en una caja abierta, el de `calcularEsperadoDeTurno`
  (`lib/caja/arqueoServer.js`): la misma elección que la ficha del turno en
  Finanzas.
- Inicial, esperado, contado, retiro y fondo del cierre: las columnas del
  `Turno`. El "a quién": `Turno.destinoRetiroCierre`/`recibidoPorCierre` y
  `ArqueoCaja.destino`/`recibidoPor`; el proveedor de un pago y el
  beneficiario (o, si no se cargó, el concepto) de un gasto, como los presenta
  Tesorería. Motivo, hora y autor: el `CajaMovimiento` y su `usuario`.

**Lo que queda en null, y por qué.** El ERP no lo registra: el "a quién" de
un retiro de recaudación y del cierre por el circuito de corte (las rutas
`retiros/*` y `cierres/*` no lo piden; solo el cierre directo `turnos/cerrar`
guarda destino y quien recibe) y de un Caja −; el esperado, contado y
diferencia de una caja abierta (el esperado sí, el de ahora); lo contado y la
diferencia de una caja cerrada sin conteo. `registradoPor` es el usuario de
la sesión del POS —la cuenta del mostrador—, no el operario del PIN.

**Dos estados más de los tres pedidos.** `SIN_CONTEO` (cerrada sin contar: no
se sabe si estaba correcta) y `ANULADA` (turno anulado con hechos en el día).
Ninguna de las dos se puede decir como CORRECTA ni CON_DIFERENCIA sin inventar.

**Diferencias.** Son de cada caja: el turno no lleva una, porque sumar un
faltante con un sobrante de otra caja escondería los dos. La verificación de
Tesorería va en su propio campo. Si la diferencia guardada al cerrar no es
contado − esperado, se avisa (`DIFERENCIA_NO_CUADRA`) sin elegir; también
`DESGLOSE_NO_CUADRA`, `VERIFICACION_DESACTUALIZADA`, `DIA_EN_CURSO` y
`LOCAL_INACTIVO`.

**Una caja abierta sin ventas, movimientos ni pagos en el día no aparece**,
igual que en Tesorería: el universo es el de su lectura.

**Fixture para Azul Chat.** `docs/integraciones/azul-chat/erp-cajas-resumen.json`:
pedidos y respuestas reales de la puerta —un día con Mañana (tres cajas:
correcta y verificada, falta, sobra), Tarde (una cerrada con destino y una
abierta) y una caja sin turno; el filtro por turno; ayer sin cajas; los
rechazos y `mi_alcance`—, generados por
`scripts/pruebas-db/azulChatCajasResumen.mjs` con `AZUL_CHAT_FIXTURE_SALIDA`.
No se edita a mano: se regenera.

## El stock de un local (`stock_consulta`, Tanda 8A)

**Estado:** en código, SIN desplegar. Sin migración: lee columnas que ya
existen.

**Qué contesta.** El pedido del dueño: "¿cuánto hay de tal producto en tal
local?" y "¿qué productos están por debajo del mínimo?".

**Pedido.** `pideLocal`, solo lectura, el local sale de la autorización.
`parametros`: `modo` —`producto` o `bajo_minimo`— y `texto` (solo con
`producto`, de 2 a 60 caracteres). Otra forma es `SOLICITUD_INVALIDA`.

**Permiso: `stock.ver`.** El de la pantalla Stock Locales: su listado
(`app/api/stock_locales/listar/route.js`, `checkPerm(session, "stock.ver")`),
de donde salen la existencia y el mínimo de cada fila, y su resumen
(`app/api/stock_locales/resumen/route.js`), de donde sale la card "Bajo
mínimo". Lo traen ENCARGADO y DUEÑO_LOCAL; CAJERO no. `stock.editar` es para
ajustar y no habilita la capacidad. `frontera.test.mjs` lo fija, con
contraprueba.

**Respuesta (versión 1).** `{ capacidad, version, local: {id, nombre,
esDeposito}, grupoId, modo, texto, productos, hayMas }` y, en `bajo_minimo`,
`total`. Cada producto: `productoId` (el `ProductoLocal`), `nombre`, `codigo`
(el código de barras de la ficha, o null), `cantidad` (la existencia, texto
decimal con tres decimales), `unidad` (la etiqueta de la columna Unidad de la
pantalla: "Unidad", "Kg", "Pack x12", "Cajón x8", "Pieza"), `equivalencia` (el
texto de la celda Stock de la pantalla: "30 uds", "2.350 kg", "2 bultos + 6
uds"), `stockMinimo` (texto con dos decimales, o null) y `bajoMinimo` (o null).
Nada de costos, precios, márgenes ni valorizaciones: no se leen.

**Sin número nuevo.** De dónde sale cada dato:

- Qué productos coinciden y en qué orden: `buscarCatalogoLocal`
  (`lib/productos/buscarCatalogoLocal.js`), el buscador de productos del ERP
  —lo usan el buscador de pos-transferencias y el de recepción—: código de
  barras exacto (los dos de la ficha y el propio del local), después nombre
  igual, que empieza, palabra que empieza y que contiene (`rankearLiteral`),
  los 10 primeros. Se le sumaron dos cosas sin cambiar lo que ya hacía: la
  opción `soloActivos` (el universo de Stock Locales: producto del local y
  ficha activos) y `coincidencias`, cuántas rankeó antes del corte, que es lo
  que da `hayMas`.
- La fila: `mapStockItemLocal` / `mapStockItemDeposito` (`lib/stock/mapItem.js`),
  con el mismo `select` que el listado menos los precios.
- La cantidad y la unidad: `presentacionCantidadStock`, `getUnidadLocal` y
  `getUnidadDeposito` (`lib/stock/presentacion.js`), los de la tabla y la
  tarjeta móvil. En un local la existencia va en unidades (o kg), que es como
  vende el POS del local (`modoSalidaDeVenta` da UNIDAD fuera del depósito); en
  el depósito, un pack o cajón con factor se lee en bultos + unidades.
- El mínimo y "bajo mínimo": solo con límites AJUSTADOS
  (`limitesConfiguradosAt`); `bajoMinimo` es el `faltante` de `mapItem`, la
  misma condición que la card (`estadosDeStock.js`, comparadas en
  `estadosDeStock.test.mjs`).

**Bajo mínimo.** Los productos del local con el mínimo ajustado, y de ésos los
faltantes —el camino "Faltantes" del listado—, por mayor faltante relativo
(`(mínimo − cantidad) / mínimo`; un negativo con mínimo cero, primero), hasta
50, con `total` y `hayMas`. El orden es lo único propio y no se devuelve como
número. Si el local no tiene NINGÚN producto con el mínimo ajustado, contesta
409 `STOCK_MINIMO_NO_DISPONIBLE` —"Ningún producto de este local tiene el stock
mínimo ajustado."—: el local no usa stock mínimo y "no hay productos bajo
mínimo" sería inventar. Es el único código público nuevo.

**Stock mínimo: existe y se usa.** `StockLocal.stockMin` (Decimal(12,2)), con
`stockMax` y `limitesConfiguradosAt`, por producto y local; lo edita el modal
de límites de Stock Locales (`/api/stock_locales/ajustar`, modo `limites`, el
único que sella la marca) y lo leen la card "Bajo mínimo · reponer", el filtro
Faltantes, compras a proveedor y los sugeridos de pos-transferencias. Cuántos
productos lo tienen cargado en producción NO se midió (desde desarrollo no se
consulta producción); la última medición escrita es la de `erpazul_dev` en
`lib/stock/estadosDeStock.js`: 63 de 4.008 con límites ajustados.

**Lo que no hace.** No busca por SKU ni por el código interno de proveedor: el
buscador del ERP tampoco (el listado de Stock Locales busca el código de
proveedor solo con un proveedor elegido). No crea filas: la rama depósito del
listado materializa al abrirse los productos del grupo que le faltan, y esto
es solo lectura, así que un producto que el depósito todavía no materializó no
aparece hasta que alguien abra la pantalla. Y hereda una diferencia que ya
tiene la pantalla: en el depósito el desglose en bultos mira `unidad_medida`
pack/cajón y no `modo_envio`, así que un producto "unidad" con factor, o uno
que el depósito vende SOLO_UNIDAD, se muestra distinto de como se vende. Se
dejó igual que la pantalla a propósito: corregirlo es cambiar la pantalla.

**Fixture para Azul Chat.** `docs/integraciones/azul-chat/erp-stock-consulta.json`:
pedidos y respuestas reales de la puerta —varias coincidencias, una por
código, ninguna, `hayMas`, kg, unidades en el local y bultos en el depósito,
bajo mínimo con faltantes y `STOCK_MINIMO_NO_DISPONIBLE`, los rechazos y
`mi_alcance`—, generados por `scripts/pruebas-db/azulChatStockConsulta.mjs` con
`AZUL_CHAT_FIXTURE_SALIDA`. No se edita a mano: se regenera.

## Los pedidos pendientes de un local (`pedidos_pendientes`, Tanda 9A)

**Estado:** en código, SIN desplegar. **Con migración**
(`20261012120000_pedido_cancelado`: dos columnas nulas en `PosTransferencia`,
sin tocar filas).

**Antes, en el ERP: cancelar un pedido lo marca en vez de borrarlo.** Decidido
por el dueño el 2026-10-11, para que quede rastro y se pueda saber qué está
pendiente. `pos-transferencias/cancelar` hacía `deleteMany` de las líneas y
`delete` del pedido; ahora, en una transacción, pone `estado = "Cancelado"`,
`canceladoAt` y `canceladoPorUserId`, con la condición `estado = "Solicitado"`
en el mismo update (si el depósito empezó a enviarlo, no marca y contesta 409).
Las validaciones son las de siempre: solo un pedido Solicitado, `pedidos.editar`
o admin, el local destino y su grupo. Un Borrador nunca se pudo cancelar por
esta ruta (contesta 409) y sigue igual: no hay otra ruta que borre un pedido
entero; un borrador nunca se pidió.

Para el resto del ERP un pedido cancelado sigue sin existir, como cuando se
borraba. Toda lectura de `PosTransferencia` —y toda lectura de sus líneas que
parte de un pedido— pasa su `where` por `sinCancelados`
(`lib/pedidos/estados.js`), el filtro único, al lado de las constantes de
estado (`ESTADO_PEDIDO`), que no existían: el estado era un String escrito a
mano en cada ruta. Por eso un id de un pedido cancelado da 404 donde antes daba
404, y ningún listado ni conteo lo ve. Excepciones, con su motivo en
`lib/pedidos/sinCancelados.test.mjs`: `pedidos_eventos` (arriba), el conteo de
`admin/reset-operativo` (cuenta lo que va a borrar), el freno de
`productos/eliminar` (una línea de un pedido cancelado es historial; antes de
la 9A ese producto se podía borrar, ahora no) y `pos-transferencias/eliminarItem`
(huérfana, no se tocó). Ese candado recorre `app/` y `lib/` y se pone rojo con
una lectura nueva sin el filtro ni motivo.

Rehacer funciona como antes: el carrito busca Borrador o Preparando, así que
arma uno nuevo; y `solicitar` solo frena otro Solicitado del mismo par, que
pasa por `sinCancelados`.

**La capacidad.** Los pedidos del local (`destinoId`, el que pidió) en estado
Solicitado: ya pedidos y sin despachar. Ni Borrador ni Preparando (no se
pidieron), ni Enviando ni Enviado (despachados), ni Cancelado. Es la pregunta
del aviso "pedido pendiente" de `pedidos/carrito`, para todos los orígenes del
local. Solo lectura, `pideLocal: true`, sin parámetros, versión 1. Permiso
`pedidos.ver`, el de `pedidos_eventos`: las mismas pantallas.

Cada pedido trae `id`, `solicitadoAt`, `origen: { id, nombre }`, `lineas` (al
leer) y `antiguedadHoras`: horas COMPLETAS desde `solicitadoAt` hasta la
consulta, nunca negativa. Del más viejo al más nuevo, con el id de desempate.
Sin productos, cantidades ni quién pidió o canceló. Sin tope: `solicitar` no
deja dos Solicitado del mismo origen al mismo local, así que son a lo sumo uno
por origen. Ningún código público nuevo.

**Fixture para Azul Chat.** `docs/integraciones/azul-chat/erp-pedidos-pendientes.json`:
pedidos y respuestas reales de la puerta —varios pendientes de dos orígenes,
ninguno, un cancelado que no aparece, sin permiso y con un parámetro—,
generados por `scripts/pruebas-db/azulChatPedidosPendientes.mjs` con
`AZUL_CHAT_FIXTURE_SALIDA`, con un reloj de consulta 26 h 30 min después para
que la antigüedad no salga en cero. No se edita a mano: se regenera.

## Las capacidades de cada local en `mi_alcance` (Tanda 1B)

**Estado:** en código, SIN desplegar. Sin migración. Conviene desplegarla
junto con `transferencias_eventos`, que tampoco está en producción.

**Por qué.** `mi_alcance` decía QUÉ locales ve la persona, no QUÉ puede hacer
en ellos: un CAJERO ve su local y no tiene `transferencias.ver`. Para saberlo,
Azul Chat tenía que adivinar el permiso —copiar una regla del ERP— o probar
cada capacidad en cada local, que cuesta 1 + N llamadas por pantalla contra un
cupo de 30 por minuto por delegación (el de entonces; 120 desde el 2026-10-11).

**Forma.** Aditiva. Cada local de `locales` agrega un campo al final:
`{ id, nombre, grupoId, esDeposito, activo, capacidades: [...] }`. Los campos
de antes no cambian de nombre, tipo, orden ni significado, y la versión del
contrato sigue siendo 1. `capacidades` es la lista de nombres de capacidades
del catálogo, en el orden del catálogo; hoy puede traer `ventas_resumen`,
`transferencias_eventos` y, desde la Tanda 4A, `pedidos_eventos`,
`envios_eventos` y `cancelaciones_eventos`, desde la Tanda 7A
`cajas_resumen`, desde la Tanda 8A `stock_consulta` y desde la Tanda 9A
`pedidos_pendientes`, o ninguna.

**Cómo se calcula.** En la autorización, no en `mi_alcance`:

- `capacidadPermitida(capacidad, sesionActual)` es LA regla de permiso de la
  integración —`checkPerm` contra el rol leído ahora— y la usan la puerta (para
  dejar pasar una consulta) y el anuncio. Hay un solo `checkPerm` en el módulo.
- `capacidadesSobreUnLocal(sesionActual)` recorre el catálogo cerrado y se
  queda con las capacidades que tienen `pideLocal` y que `capacidadPermitida`
  deja pasar. Una capacidad nueva con `pideLocal` se anuncia sola; una que no
  pide local (como `mi_alcance`) no se anuncia nunca.
- La capacidad que lo pide lo declara en el catálogo (`anunciaCapacidades`,
  solo `mi_alcance`), y la autorización se lo entrega decidido y congelado,
  igual que el alcance. `mi_alcance` no mira permisos ni roles.
- Los locales que lista ya pasaron por `localEnAlcance` con su grupo real, que
  es lo que la puerta mira en cada consulta. Ninguna capacidad de hoy agrega
  una condición por local, así que la lista es la misma para todos los locales
  del alcance; si alguna la agrega, se resuelve en `capacidadesSobreUnLocal`.

Todo se recalcula en cada `mi_alcance` con el usuario, su estado, su rol, sus
permisos y su alcance de ese momento: quitar o devolver un permiso, o mover a
la persona de local, se ve en la llamada siguiente, con la misma delegación.
Nada del anuncio se puede pedir desde el cuerpo: `mi_alcance` no acepta
parámetros ni alcance, y cualquier clave de más se rechaza.

**Lo que NO es.** Un anuncio para armar la interfaz, no una autorización. Cada
consulta vuelve a pasar por `autorizarIntegracion`, que decide todo en el
momento; la autorización de una consulta ni siquiera lleva el anuncio.

## Política para Azul Chat con el ERP no disponible (decidida, sin código en el ERP)

Decidido el 2026-10-07 al diseñar la Tanda 2 de Azul Chat. La autorización
para leer historia guardada en Azul Chat sale de `mi_alcance` vivo, con sus
`capacidades`. Si el ERP no responde y no se puede verificar la autorización
actual, **fallo cerrado**: Azul Chat no muestra historial operacional. No usa
una autorización guardada, no tiene ventana de gracia y no cae a nada en
silencio. Vale para ERP inalcanzable, tiempo agotado, integración no
disponible y cupo excedido; NO_AUTORIZADO y VINCULO_NO_VALIDO ya cerraban.

El estado de la interfaz es "ERP Azul no responde", con un texto equivalente
a "Para ver el historial hace falta verificar tu acceso". El texto del diseño
de Figma "Podés leer historial" contradice esta política y no se usa.

## Evidencia

- `lib/integraciones/azul-chat/` y `lib/integraciones/vinculos/`, con sus
  candados `*.test.mjs`; `components/integraciones/vincularAzulChat.test.mjs`.
- `prisma/migrations/20261006120000_vinculo_integracion/migration.sql` y
  `prisma/migrations/20261006150000_delegacion_integracion/migration.sql`.
- `scripts/pruebas-db/azulChatVentasResumen.mjs`: la integración contra el
  handler real del reporte en PostgreSQL, con ventas creadas por
  `/api/pos-ventas/crear`, una corrección por su ruta y una anulación por
  `revertirVenta`.
- `lib/ventas/filtroVentaComercial.test.mjs`, candado 5-13.bis: el envoltorio
  del filtro tiene que devolver `whereVentaComercial(...)`.
- `scripts/pruebas-db/azulChatTransferenciasEventos.mjs`: `transferencias_eventos`
  contra PostgreSQL, con recepciones hechas por `revisar-producto` y
  `confirmar-recepcion`, el mismo conteo que devuelve el tablero, el cursor con
  fechas iguales, el margen, un id reutilizado, la autorización en vivo y la
  base intacta después de consultar. Desde la Tanda 1B, también las
  `capacidades` de `mi_alcance` siguiendo en vivo al permiso y al local.
- `lib/integraciones/azul-chat/autorizacion.test.mjs`, sección "Las
  capacidades que anuncia mi_alcance": anunciada si y solo si la puerta la deja
  pasar, para cada rol real del sistema.
- Tanda 4A: `lib/integraciones/azul-chat/eventosTanda4a.test.mjs` (las tres
  capacidades, sobre una base en memoria y por la puerta),
  `cursorDeEventos.test.mjs` (la huella de `transferencias_eventos`) y
  `scripts/pruebas-db/azulChatEventosTanda4a.mjs`: las tres contra PostgreSQL,
  con la solicitud por `pos-transferencias/solicitar`, el envío por
  `crearTransferencia`, la cancelación del remito por `transferencias/cancelar`
  y la del pedido por `pos-transferencias/cancelar`; el cursor con fechas
  iguales y su contraprueba, el margen, los permisos en vivo y la base intacta.
- Tanda 7A: `lib/integraciones/azul-chat/cajasResumen.test.mjs` (el pedido,
  la agrupación, las diferencias por caja, los retiros, y que cada número salga
  de su pieza, con contraprueba) y `scripts/pruebas-db/azulChatCajasResumen.mjs`:
  cajas abiertas, vendidas, retiradas y cerradas por las rutas del POS, la
  caja sin turno abierta por la ruta en el modo legado, pagos por
  `registrarPagoProveedor` y `crearGasto`, la anulación por `revertirVenta`,
  la verificación por su ruta; los números contra la lectura de Tesorería,
  la diferencia guardada, `calcularEsperadoDeTurno` y `ventas_resumen`; la
  puerta, el anuncio y la base intacta.
- Tanda 9A: `lib/pedidos/sinCancelados.test.mjs` (cada lectura de pedidos con
  el filtro único, y su contraprueba), `lib/integraciones/azul-chat/pedidosPendientes.test.mjs`
  y `scripts/pruebas-db/azulChatPedidosPendientes.mjs`: el carrito por
  `pedidos/set-cantidad`, la solicitud, la cancelación y el envío por sus
  rutas; cancelar marca y deja las líneas, las validaciones de siempre, cada
  ruta que lee pedidos sin el cancelado (con el filtro anulado, siete de esas
  comprobaciones dan rojo: editar y quitar llegaban a tocar las líneas del
  cancelado), rehacer, `pedidos_eventos` con el solicitado del cancelado, la
  capacidad, la puerta, el anuncio y la base intacta.
