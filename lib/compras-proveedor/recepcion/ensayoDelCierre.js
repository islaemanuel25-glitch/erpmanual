// lib/compras-proveedor/recepcion/ensayoDelCierre.js
//
// EL ENSAYO DEL CIERRE: EL MISMO CIERRE, QUE VUELVE ATRÁS (2026-12-15).
//
// La #1074 de la prueba de Emanuel: la previsualización del chat dejó pasar
// 14,13 kg y la confirmación los rechazó, porque la previsualización tenía sus
// propios controles y no eran todos los del cierre. Hay controles que solo
// existen escribiendo —la escala que delata el precio, el lock del pedido, la
// cuenta por pagar—, y copiarlos sería un segundo lugar donde se decide lo
// mismo (regla 1).
//
// Así que el ensayo corre el cierre ENTERO, con el mismo código y el mismo
// cuerpo, adentro de una transacción que siempre vuelve atrás, y contesta lo
// que el cierre habría contestado: si la confirmación va a rechazar, el ensayo
// rechaza con el mismo status y el mismo texto. No queda nada: ni stock, ni
// costo, ni deuda, ni Bitácora (lo que el interceptor juntó se descarta), y la
// campanita —que sale después de la transacción— el cierre no la manda en un
// ensayo.
//
// Vive aparte de la ruta para que la ruta siga teniendo una transacción por
// camino, que es lo que cuidan los candados de la frontera con Azul Chat. La
// transacción de acá nunca confirma, así que no hay fila que alguien pueda ver
// tarde.

import { NextResponse } from "next/server";
import { getStore } from "@/lib/auditoria/contexto";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { OPCIONES_TX_CIERRE_CON_PRECIOS } from "@/lib/compras-proveedor/recepcion/cierreConPrecios";

class EnsayoTerminado extends Error {
  constructor(respuesta) {
    super("ensayo terminado");
    this.respuesta = respuesta;
  }
}

/**
 * @param db       el cliente de Prisma
 * @param cerrar   `(cliente) => Promise<Response>`: el cierre, con el cliente que tiene que usar
 * @param envolver `(tx) => cliente`: la transacción con la forma del cliente que espera el cierre
 * @returns la respuesta del cierre, con `ensayo: true`
 */
export async function ensayarElCierre(db, cerrar, envolver) {
  try {
    await db.$transaction(async (tx) => {
      throw new EnsayoTerminado(await cerrar(envolver(tx)));
    }, OPCIONES_TX_CIERRE_CON_PRECIOS);
    throw new Error("el ensayo confirmó su transacción");
  } catch (err) {
    getStore()?.__auditBuffer?.clear?.();
    if (err instanceof EnsayoTerminado) {
      const datos = await err.respuesta.json().catch(() => ({}));
      return NextResponse.json({ ...datos, ensayo: true }, { status: err.respuesta.status });
    }
    console.error("Error compras-proveedor/recibir (ensayo):", err);
    return NextResponse.json(
      {
        ok: false,
        ensayo: true,
        error: errorInesperado({ operacion: "ensayar el cierre de esta recepción", quedo: "No se escribió nada: el ensayo vuelve atrás siempre." }),
      },
      { status: 500 }
    );
  }
}
