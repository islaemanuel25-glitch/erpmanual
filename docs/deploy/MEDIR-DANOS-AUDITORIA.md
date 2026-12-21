# Medir los daños de la auditoría del 2026-12-18 en producción

Una sola corrida, de **solo lectura**: `scripts/medir-danos-auditoria.mjs`
cuenta lo que dejaron en la base los defectos ya arreglados (AUD-31, 41, 23
pago, 23 ajuste, 24, 26, 21, 22, 22b, 55 y 42) y los valoriza. Desde el
2026-12-20 mide también lo que hace falta para cerrar tres sospechas: `AUD-56`
(renglones de venta congelados con costo 0; desde el 2026-12-21, solo los que
debían tener costo —la ficha de esa ubicación lo tenía cuando se vendió, según
el libro de costos— y por ubicación, con la ganancia que quedó inflada en pesos
al costo y la escala del momento de la venta; una venta anterior a todo el libro
de su producto va al costo de hoy y se cuenta aparte, en `alCostoDeHoy`),
`S-01 remitos del 2210` y `S-01 tránsito del 2210 sin documento` (lo que pudo
dejar la corrección a mano del 2210, en unidades), y `S-03` (lo que está en
tránsito hacia los locales que no confirman la recepción, en unidades). Desde el
2026-12-21 mide además `AUD-60`: los clientes con saldo de puntos negativo hoy,
con el saldo (en puntos, con su signo) y su último débito; y `AUD-57`: los
pares de pedidos a proveedor que parecen duplicados (mismo proveedor, misma
ubicación, mismos renglones, creados a menos de 2 minutos; dos nacidos de
factura cuentan como parecidos aunque uno ya tenga los renglones del papel),
con el estado de cada uno y si se recibieron o pagaron los dos; los pesos son
el total real del segundo solo cuando se recibieron los dos. Y `AUD-58`: los
pares de pedidos al depósito que parecen duplicados (mismo local, mismo
depósito, mismos renglones de hoy, creados a menos de 2 minutos; dos borradores
vacíos cuentan como parecidos, y los cancelados entran con su estado), con el
estado de cada uno, si el depósito preparó los dos (alguna línea revisada) y si
envió los dos (Enviando o Enviado); sin pesos. Las dos son listas para mirar:
desde la base no se distingue un doble toque de dos pedidos iguales hechos a
propósito en el mismo minuto. Corre en una
transacción `READ ONLY` con tope de 60 s por consulta: no escribe ni puede
escribir (lo prueba `scripts/pruebas-db/medirDanosAuditoria.mjs`).

**Requisito:** que producción esté en una imagen que ya traiga el script, o sea
desplegada desde el commit que agregó este archivo o uno posterior. El script
viaja en la imagen en `/app/medicion`; el repo del VPS no se usa.

## El comando

En el VPS, desde `/srv/produccion/erpazul`:

    docker compose -f docker-compose.prod.yml run --rm --no-deps -v /tmp:/salida app node medicion/scripts/medir-danos-auditoria.mjs --json /salida/danos-auditoria-2026-12-18.json

Corre con la imagen que está atendiendo (`APP_IMAGE` del `.env`), con su misma
`DATABASE_URL`, pero en un contenedor **descartable** al lado, no adentro del
`erpazul_app`: es la regla de `/deploy` ("ninguna medición corre dentro del
contenedor que atiende"). `--rm` lo borra al terminar y `--no-deps` no levanta
nada más.

## Qué deja

- **En pantalla:** cada defecto con casos, pesos, unidades o puntos, por
  ubicación, los primeros 50 casos y sus límites; al final, el resumen
  ordenado por pesos.
- **El JSON completo**, con todos los casos: `/tmp/danos-auditoria-2026-12-18.json`
  en el VPS (el `/salida` del contenedor es el `/tmp` del host).
- **Código de salida:** 0 si midió todo; 1 si alguna consulta se cortó por el
  tope de tiempo (sale como NO MEDIDO y las demás siguen).
