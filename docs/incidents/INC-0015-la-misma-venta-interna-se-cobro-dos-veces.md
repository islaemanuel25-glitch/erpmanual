# INC-0015 — La misma venta interna se cobró dos veces y salieron dos transferencias

**Estado:** arreglado y desplegado en producción (`c5ccad6`, 2026-12-14 14:50).
La #833 y el ticket #1881 los anuló Emanuel el mismo día.
**Cuándo:** 2026-12-14 10:10 (hora argentina).
**Alcance:** toda venta del POS; el daño grande es en la venta interna del
depósito a un local vinculado, porque además mueve mercadería.

## Lo que pasó

El depósito le cobró al cliente vinculado "Minimarket unidas" una venta de 43
productos por $1.839.206,87. Se escribieron dos ventas —#1880 a las 10:10:04,9
y #1881 a las 10:10:11,8— y con cada una una transferencia, #832 y #833, a Mini
unidas. **Verificado en la base de producción**, por las herramientas de
lectura del ERP: mismas líneas, mismo importe, mismo vendedor. No hubo ningún
error del servidor registrado esa mañana en `/api/pos-ventas`.

## La causa

La idempotencia del servidor —`Venta.clientTxnId` único— funcionaba. Las dos
ventas llegaron con **ids distintos**, así que para el servidor eran dos ventas.
**Verificado en código:** el id vivía solo en la memoria de la pestaña
(`intentoCobroRef`), mientras el carrito se guarda en el navegador por caja.
Una recarga durante el cobro —lento, 43 líneas con transferencia— o la misma
caja abierta en otra pestaña recuperaba el carrito sin su id, generaba uno nuevo
y volvía a cobrar. **Inferido:** cuál de los dos caminos fue esa mañana; la base
no guarda el id del navegador que mandó cada pedido.

Agravantes que también se arreglaron:

- el id dependía del cuerpo entero: cambiar el medio de pago después de una
  respuesta perdida generaba otro id;
- el botón de cobrar se frenaba con estado de React, que tarda un repintado;
- el servidor aceptaba pedidos sin id, y con eso no había idempotencia;
- el débito del fiado estaba en un `try/catch` dentro de la transacción.

## El arreglo

Pantalla: el intento se guarda al lado del borrador de la caja antes de mandar
el pedido (vence a los 15 minutos), y el id es del carrito, no de cómo se paga.
Con la venta confirmada no se borra: queda anotado con las pestañas que ya lo
usaron, así otra pestaña que quedó mostrando el mismo carrito manda ese id y
recibe "ya registrada", y las que lo usaron venden lo mismo al cliente
siguiente como otra venta. Freno síncrono del doble toque, en el cobro y en el
envío de transferencia.

Transferencias armadas a mano: el envío ya era a prueba de dos envíos del
mismo pedido. Lo que faltaba era el borrador: abrir "Transferencia nueva" en
varias pestañas a la vez creaba dos; ahora se busca o crea bajo candado.

Servidor, que no depende de la pantalla: sin id no se escribe; y con la venta ya
escrita, dentro de la transacción y con el candado del local, si la misma caja
le cobró al mismo cliente la misma venta hace menos de dos minutos, se revierte
entera y se contesta 409 nombrando la anterior. Solo con cliente: sin cliente
dos ventas iguales seguidas son normales.

**Probado contra Postgres** con `scripts/pruebas-db/ventaDuplicada.mjs`: 62/0,
con 10 pedidos a la vez por caso juntados contra el candado real del local
—doble clic, dos pestañas, red lenta, recarga a mitad del cobro y pestaña
vieja, con cliente vinculado y sin cliente; y en transferencias, 10 pestañas
abriendo la pantalla y 10 "Enviar" del mismo pedido—. Con el control del
servidor apagado reproduce producción (dos ventas, dos transferencias, stock y
cuenta corriente dobles); con la pantalla recordando el id solo en memoria,
como antes, los casos sin cliente de dos pestañas, recarga y pestaña vieja dan
dos ventas.

## El despliegue

`c5ccad6` en producción el 2026-12-14 a las 14:50: corte de 2 segundos, sin
migraciones, con vuelta atrás disponible en la imagen de `92b304b`. **Según
Emanuel:** el primer cobro real después del despliegue en Mini unidas fue a las
14:53, sin errores.

**Pendiente:** todavía no hubo un fiado ni una venta interna real con el
control nuevo. Son los dos caminos que el arreglo tocó por dentro de la
transacción —el débito de la cuenta corriente y la transferencia que nace de la
venta— y hasta que pase uno de cada uno están probados solo contra la base de
prueba.

## Otro caso en la historia

Recorridas las 837 transferencias (todas salen del depósito): además de
#832/#833 hay **uno más, #216 y #217**, 2026-09-14 18:35, a mini el 7, 20 Leche
Cotar por $25.400 cada una, con 26 segundos de diferencia. Las dos siguen
Enviadas. **No se canceló desde acá**: la cancelación la hace Emanuel por otro
lado.
