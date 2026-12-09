// lib/diagnostico/transaccionVencida.js
//
// ¿LA BASE CORTÓ LA TRANSACCIÓN POR TIEMPO? (2026-12-09)
//
// Prisma avisa con el mismo código, P2028, dos cosas que para quien lee el
// error son opuestas:
//
//   · VENCIDA: la transacción arrancó y tardó más que su `timeout`. Se deshizo
//     entera. Volver a mandar lo mismo tarda lo mismo y vence igual: decirle
//     "probá de nuevo" es mandarlo a fallar otra vez. Así falló
//     corregir_codigo_proveedor con 16 operaciones de Arcor: 6966 ms contra el
//     tope de 5000.
//   · SIN EMPEZAR: esperó una conexión más que su `maxWait` y no llegó a
//     empezar. Eso sí es la base ocupada en ese momento.
//
// Se distinguen por el texto, que es lo único que los separa.
//
// La vencida trae DOS textos según cuándo se entera Prisma: "Transaction
// already closed … expired transaction" si la consulta siguiente llega
// mientras el motor todavía la recuerda, y "Transaction not found … old closed
// transaction" si ya la olvidó. El segundo apareció en CI, con la máquina más
// lenta, y se informaba como una falla cualquiera de la base.

const CODIGO_TRANSACCION = "P2028";

const textoDe = (e) => String(e?.message ?? "");

/** La transacción arrancó y venció: se deshizo entera. */
export function esTransaccionVencida(e) {
  const t = textoDe(e);
  if (/Unable to start a transaction/i.test(t)) return false;
  return (e?.code === CODIGO_TRANSACCION || /Transaction API error/i.test(t)) && /expired transaction|Transaction already closed|timeout for this transaction|Transaction not found\. Transaction ID is invalid, refers to an old closed transaction/i.test(t);
}

/** Esperó una conexión y no llegó a empezar. */
export function esTransaccionSinEmpezar(e) {
  return /Unable to start a transaction in the given time/i.test(textoDe(e));
}

/** Los milisegundos que dice Prisma que pasaron, si los dice. */
export function msQuePasaron(e) {
  const m = /however (\d+) ?ms passed/i.exec(textoDe(e));
  return m ? Number(m[1]) : null;
}
