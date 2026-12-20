import { PrismaClient } from "@prisma/client";
import { auditoriaExtension, conTransaccionALaVista } from "@/lib/auditoria/interceptor";

// Cliente BASE (sin extender) — el interceptor lo usa para su before-read y su
// INSERT de auditoría, así esas queries NO se re-interceptan (anti-recursión).
// Cliente EXTENDIDO (el que exportamos) — todas las escrituras de la app pasan
// por acá, incluidas las de dentro de `$transaction` (el tx hereda la extensión).
// `conTransaccionALaVista` (AUD-54): adentro de una transacción interactiva, el
// interceptor lee con su `tx` y no con el base, para no pedir una segunda
// conexión al pool mientras la transacción retiene la suya.
function crearCliente() {
  const base = new PrismaClient();
  return conTransaccionALaVista(base.$extends(auditoriaExtension(base)));
}

let prisma;

if (process.env.NODE_ENV === "production") {
  prisma = crearCliente();
} else {
  if (!global.prisma) {
    global.prisma = crearCliente();
  }
  prisma = global.prisma;
}

export default prisma;
