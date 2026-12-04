// lib/mcp/limites.js
//
// EL LÍMITE DE PEDIDOS DEL REGISTRO Y DEL ENDPOINT DE TOKENS DEL OAUTH.
//
// Las dos rutas son públicas: no piden sesión, porque las llama el cliente de
// Claude o de ChatGPT antes de tener nada. Sin límite, cualquiera puede llenar
// la tabla de clientes registrando miles, o probar códigos y refrescos sin
// freno. El registro no da acceso a nada y los secretos son de 256 bits, así
// que no es una puerta abierta, pero sí un costo gratis para quien quiera.
//
// Se reusa el limitador de ventana fija de Azul Chat (`crearLimitador`), con
// dos cupos: uno por IP y uno total por ruta. El total es el que frena a quien
// reparte los pedidos entre muchas IP.
//
// En memoria y por proceso, como el de Azul Chat: con un solo contenedor de la
// app alcanza, y un reinicio que vacía los contadores no abre nada que importe.

import { crearLimitador } from "@/lib/integraciones/azul-chat/limitador";
import { jsonAbierto } from "@/lib/mcp/http";

export const LIMITES_OAUTH = Object.freeze({
  // Una conexión registra un cliente una vez: diez por minuto por IP sobra.
  registro: Object.freeze({ ventanaMs: 60_000, maxPorUsuario: 10, maxPorAplicacion: 60 }),
  // Canje y refresco: un chat refresca una vez por hora.
  token: Object.freeze({ ventanaMs: 60_000, maxPorUsuario: 60, maxPorAplicacion: 600 }),
});

const limitadores = {
  registro: crearLimitador(LIMITES_OAUTH.registro),
  token: crearLimitador(LIMITES_OAUTH.token),
};

/** La IP de quien pide, como la ve el proxy de delante. */
export function ipDelPedido(req) {
  const reenviada = req.headers.get("x-forwarded-for");
  if (reenviada) return reenviada.split(",")[0].trim() || "desconocida";
  return req.headers.get("x-real-ip")?.trim() || "desconocida";
}

/**
 * `null` si el pedido puede seguir; si no, la respuesta 429 con `Retry-After`.
 * @param {"registro"|"token"} ruta
 */
export function frenarSiExcede(req, ruta, ahora = Date.now()) {
  const r = limitadores[ruta].consumir({ aplicacion: `oauth-${ruta}`, clave: ipDelPedido(req) }, ahora);
  if (r.ok) return null;
  return jsonAbierto(
    { error: "slow_down", error_description: `Demasiados pedidos. Probá de nuevo en ${r.reintentarEnSegundos} segundos.` },
    429,
    { "Retry-After": String(r.reintentarEnSegundos) }
  );
}
