// lib/mcp/oauthServidor.js
//
// EL OAUTH DEL MCP CONTRA LA BASE: registrar, emitir, canjear, rotar, revocar
// y validar.
//
// Cada función recibe el cliente de Prisma (`db`) en vez de importarlo: las
// rutas le pasan el de la app y la prueba contra Postgres el de la fábrica de
// `scripts/lib/clientePrisma.mjs`. Las reglas sin base están en `oauth.js`.
//
// ── QUIÉN ES EL USUARIO, EN CADA LLAMADA ───────────────────────────────────
//
// Un token vale mientras el usuario exista, esté activo y la autorización sea
// posterior a su `sesionInvalidadaEn`. Es la MISMA regla que corta la sesión
// del navegador (`sesionDeCuentaVigente`), reusada y no copiada: desactivar un
// usuario o cambiarle la contraseña le corta también el chat.

import { randomUUID } from "node:crypto";
import { VIGENCIA } from "@/lib/mcp/config";
import { generarSecreto, hashear, verificarPkce, audienciaCorrecta, venceA } from "@/lib/mcp/oauth";
import { SELECT_USUARIO_DE_SESION, sesionDeCuentaVigente } from "@/lib/sesionCuenta";

export const TIPO_TOKEN = Object.freeze({ ACCESO: "ACCESO", REFRESCO: "REFRESCO" });

const invalido = (descripcion) => ({ ok: false, error: "invalid_grant", descripcion });

/** Registra un cliente. El secreto, si lo hay, se devuelve UNA vez y se guarda hasheado. */
export async function registrarCliente(db, { nombre, redirectUris, metodoAutenticacion }) {
  const clientId = `mcp_${generarSecreto()}`;
  const secreto = metodoAutenticacion === "none" ? null : generarSecreto();
  const fila = await db.mcpClienteOauth.create({
    data: { clientId, nombre, redirectUris, metodoAutenticacion, secretoHash: secreto ? hashear(secreto) : null },
  });
  return { cliente: fila, secreto };
}

export function buscarCliente(db, clientId) {
  if (!clientId) return null;
  return db.mcpClienteOauth.findUnique({ where: { clientId: String(clientId) } });
}

/** El usuario dueño de una autorización, con lo que hace falta para su sesión. */
export function leerUsuario(db, usuarioId) {
  return db.usuario.findUnique({ where: { id: Number(usuarioId) }, select: SELECT_USUARIO_DE_SESION });
}

/** ¿El usuario sigue pudiendo usar una autorización concedida en `concedidoEn`? */
export function usuarioVigente(usuario, concedidoEn) {
  return sesionDeCuentaVigente(usuario, { emitidoEn: new Date(concedidoEn).getTime() });
}

/** Crea un código de autorización y devuelve el valor en claro (solo esta vez). */
export async function crearCodigo(db, { cliente, usuarioId, redirectUri, desafio, recurso, alcance, ahora = new Date() }) {
  const codigo = generarSecreto();
  await db.mcpCodigoOauth.create({
    data: {
      codigoHash: hashear(codigo),
      clienteId: cliente.id,
      usuarioId: Number(usuarioId),
      redirectUri,
      desafioPkce: desafio,
      recurso,
      alcance,
      venceEn: venceA(ahora, VIGENCIA.CODIGO),
    },
  });
  return codigo;
}

/**
 * Canjea un código. SE QUEMA ANTES DE VERIFICAR: el primer intento lo marca
 * usado aunque después falle el PKCE, así nadie puede probar verificadores
 * contra el mismo código. La marca es un `updateMany` condicionado a que no
 * esté usado, que Postgres resuelve atómico: dos canjes simultáneos no pueden
 * ganar los dos.
 */
export async function canjearCodigo(db, { codigo, cliente, redirectUri, verificador, recurso, ahora = new Date() }) {
  if (!codigo) return invalido("Falta el código.");
  const codigoHash = hashear(codigo);
  const quemado = await db.mcpCodigoOauth.updateMany({ where: { codigoHash, usadoEn: null }, data: { usadoEn: ahora } });
  if (quemado.count !== 1) return invalido("El código no existe o ya se usó.");

  const fila = await db.mcpCodigoOauth.findUnique({ where: { codigoHash } });
  if (fila.clienteId !== cliente.id) return invalido("El código es de otro cliente.");
  if (fila.venceEn.getTime() <= ahora.getTime()) return invalido("El código venció.");
  if (fila.redirectUri !== redirectUri) return invalido("La redirect_uri no es la del pedido de autorización.");
  if (!verificarPkce(verificador, fila.desafioPkce)) return invalido("El code_verifier no corresponde (PKCE).");
  if (recurso && recurso !== fila.recurso) return invalido("El recurso no es el autorizado.");

  return { ok: true, usuarioId: fila.usuarioId, alcance: fila.alcance, recurso: fila.recurso };
}

/** Emite un par acceso + refresco dentro de una familia (nueva o la del refresco). */
export async function emitirTokens(db, { clienteId, usuarioId, recurso, alcance, familia = randomUUID(), concedidoEn, ahora = new Date() }) {
  const acceso = generarSecreto();
  const refresco = generarSecreto();
  const comun = { clienteId, usuarioId: Number(usuarioId), familia, recurso, alcance, concedidoEn: concedidoEn ?? ahora };
  await db.mcpTokenOauth.createMany({
    data: [
      { ...comun, tipo: TIPO_TOKEN.ACCESO, tokenHash: hashear(acceso), venceEn: venceA(ahora, VIGENCIA.ACCESO) },
      { ...comun, tipo: TIPO_TOKEN.REFRESCO, tokenHash: hashear(refresco), venceEn: venceA(ahora, VIGENCIA.REFRESCO) },
    ],
  });
  return {
    access_token: acceso,
    token_type: "Bearer",
    expires_in: VIGENCIA.ACCESO,
    refresh_token: refresco,
    scope: alcance,
  };
}

/** Revoca todos los tokens vivos de una familia. */
export function revocarFamilia(db, familia, ahora = new Date()) {
  return db.mcpTokenOauth.updateMany({ where: { familia, revocadoEn: null }, data: { revocadoEn: ahora } });
}

/**
 * Rota un refresco: el viejo queda usado y nace un par nuevo en la misma
 * familia. Presentar uno ya rotado o revocado es la señal de un robo —el
 * legítimo y el ladrón no pueden tener los dos el vigente—, y revoca la familia
 * entera.
 */
export async function refrescar(db, { refresco, cliente, recurso, ahora = new Date() }) {
  if (!refresco) return invalido("Falta el refresh_token.");
  const fila = await db.mcpTokenOauth.findUnique({ where: { tokenHash: hashear(refresco) } });
  if (!fila || fila.tipo !== TIPO_TOKEN.REFRESCO || fila.clienteId !== cliente.id) return invalido("El refresh_token no es válido.");
  if (fila.revocadoEn || fila.usadoEn) {
    await revocarFamilia(db, fila.familia, ahora);
    return invalido("El refresh_token ya se usó o fue revocado.");
  }
  if (fila.venceEn.getTime() <= ahora.getTime()) return invalido("El refresh_token venció.");
  if (recurso && recurso !== fila.recurso) return invalido("El recurso no es el autorizado.");

  const rotado = await db.mcpTokenOauth.updateMany({ where: { id: fila.id, usadoEn: null, revocadoEn: null }, data: { usadoEn: ahora } });
  if (rotado.count !== 1) {
    await revocarFamilia(db, fila.familia, ahora);
    return invalido("El refresh_token ya se usó o fue revocado.");
  }

  const usuario = await leerUsuario(db, fila.usuarioId);
  if (!usuarioVigente(usuario, fila.concedidoEn)) {
    await revocarFamilia(db, fila.familia, ahora);
    return invalido("El usuario ya no tiene acceso.");
  }

  const tokens = await emitirTokens(db, {
    clienteId: fila.clienteId,
    usuarioId: fila.usuarioId,
    recurso: fila.recurso,
    alcance: fila.alcance,
    familia: fila.familia,
    concedidoEn: fila.concedidoEn,
    ahora,
  });
  return { ok: true, tokens };
}

/**
 * Revoca un token (RFC 7009) y con él su familia: revocar el refresco tiene que
 * cortar también el acceso que nació con él. Un token desconocido o de otro
 * cliente no es un error para quien pregunta: el RFC pide contestar 200 igual.
 */
export async function revocarToken(db, { token, cliente, ahora = new Date() }) {
  if (!token) return { revocados: 0 };
  const fila = await db.mcpTokenOauth.findUnique({ where: { tokenHash: hashear(token) } });
  if (!fila || fila.clienteId !== cliente.id) return { revocados: 0 };
  const r = await revocarFamilia(db, fila.familia, ahora);
  return { revocados: r.count };
}

/**
 * Valida un token de acceso para el recurso del MCP.
 * @returns {{ ok:true, usuario, token } | { ok:false, motivo:string }}
 */
export async function validarAcceso(db, { token, recurso, ahora = new Date() }) {
  if (!token) return { ok: false, motivo: "Falta el token." };
  const fila = await db.mcpTokenOauth.findUnique({ where: { tokenHash: hashear(token) } });
  if (!fila || fila.tipo !== TIPO_TOKEN.ACCESO) return { ok: false, motivo: "El token no es válido." };
  if (fila.revocadoEn) return { ok: false, motivo: "El token fue revocado." };
  if (fila.venceEn.getTime() <= ahora.getTime()) return { ok: false, motivo: "El token venció." };
  if (!audienciaCorrecta(fila, recurso)) return { ok: false, motivo: "El token es de otro recurso." };

  const usuario = await leerUsuario(db, fila.usuarioId);
  if (!usuarioVigente(usuario, fila.concedidoEn)) return { ok: false, motivo: "El usuario ya no tiene acceso." };
  return { ok: true, usuario, token: fila };
}
