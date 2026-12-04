// lib/mcp/limpieza.js
//
// LA LIMPIEZA DE LO VENCIDO DEL OAUTH Y DEL MCP.
//
// Códigos de autorización (duran un minuto), tokens (una hora el de acceso,
// treinta días el de refresco) y confirmaciones de dos pasos (diez minutos)
// quedan en la base después de vencer. No sirven para nada, pero se acumulan.
//
// ── CUÁNDO SE BORRA ────────────────────────────────────────────────────────
//
// Solo lo que venció hace más de un día (`MARGEN_MS`). El margen no es por
// prudencia: un refresco ROTADO pero todavía vigente tiene que seguir en la
// base, porque presentarlo de nuevo es la señal de robo que revoca la familia
// (`refrescar` en oauthServidor.js). Borrar por "usado" en vez de por
// "vencido" apagaría esa defensa. Un token vencido, en cambio, ya no vale
// aunque se presente: borrarlo no cambia nada.
//
// ── QUIÉN LA DISPARA ───────────────────────────────────────────────────────
//
// No hay cron: la disparan las rutas de token y de registro, como mucho una
// vez cada `CADA_MS` por proceso, y sin esperarla ni dejar que un error suyo
// toque la respuesta. Así no hace falta ningún servicio nuevo en el VPS.

export const MARGEN_MS = 24 * 60 * 60 * 1000;
export const CADA_MS = 10 * 60 * 1000;

let ultima = 0;

/** Borra lo vencido hace más de `MARGEN_MS`. Devuelve cuántas filas de cada uno. */
export async function limpiarVencidos(db, ahora = new Date()) {
  const corte = new Date(ahora.getTime() - MARGEN_MS);
  const [codigos, tokens, confirmaciones] = await Promise.all([
    db.mcpCodigoOauth.deleteMany({ where: { venceEn: { lt: corte } } }),
    db.mcpTokenOauth.deleteMany({ where: { venceEn: { lt: corte } } }),
    db.mcpConfirmacion.deleteMany({ where: { venceEn: { lt: corte } } }),
  ]);
  return { codigos: codigos.count, tokens: tokens.count, confirmaciones: confirmaciones.count };
}

/**
 * La dispara si pasó `CADA_MS` desde la última vez en este proceso. No espera
 * ni falla: es mantenimiento, no parte del pedido.
 */
export function limpiarSiToca(db, ahora = Date.now()) {
  if (ahora - ultima < CADA_MS) return false;
  ultima = ahora;
  limpiarVencidos(db, new Date(ahora)).catch((e) => console.error("[oauth] la limpieza de vencidos falló:", e?.message ?? e));
  return true;
}

/** Para los candados: vuelve a habilitar la próxima limpieza. */
export function reiniciarLimpieza() {
  ultima = 0;
}
