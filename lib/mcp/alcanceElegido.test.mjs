// EL ALCANCE DEL MCP LO ELIGE EL USUARIO EN LA PANTALLA, NO EL CHAT.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/alcanceElegido.test.mjs
//
// ── EL CASO (Emanuel, 2026-12-04) ─────────────────────────────────────────
//
// El alcance de escritura dependía de que el chat lo pidiera. Un chat que no lo
// pide dejaba al usuario sin poder escribir nunca, por más permisos que tuviera.
// Decisión: la pantalla de consentimiento muestra siempre "Solo consultar" y,
// a quien tiene algún permiso de escritura del ERP (o "*"), también "Consultar y
// editar", ya marcada. Se concede lo que elige el usuario, pida lo que pida el
// cliente.
//
// Las tres pruebas que pidió Emanuel, con la cadena entera —lo que eligió el
// usuario → el código de autorización → el canje → el token— sobre una base en
// memoria con la forma de las tablas del OAuth:
//   · cliente que no pide alcance + usuario elige editar → token con escritura;
//   · usuario elige solo consultar → token sin escritura;
//   · usuario sin permisos de escritura → no ve la opción de editar.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";

import { ALCANCE_ESCRITURA, ALCANCE_LECTURA, ELECCION_DE_ALCANCE, alcancesSoportados, tieneAlcance } from "./config.js";
import { alcanceOtorgado, alcancePedido, opcionesDeAlcance } from "./oauth.js";
import { canjearCodigo, crearCodigo, emitirTokens } from "./oauthServidor.js";
import { PERMISOS_DE_ESCRITURA, usuarioPuedeEscribir } from "./herramientasEscritura.js";
import { metadatosDelRecurso, metadatosDelServidor } from "./metadatos.js";

const CON_ESCRITURA = { MCP_HABILITADO: "1", MCP_ESCRITURA: "1" };
const SIN_ESCRITURA = { MCP_HABILITADO: "1" };

/** Un usuario con la forma que trae `leerUsuario` (SELECT_USUARIO_DE_SESION). */
const usuario = (permisos) => ({
  id: 7,
  nombre: "Emanuel",
  email: "e@x",
  rolId: 1,
  localId: null,
  activo: true,
  sesionInvalidadaEn: null,
  rol: { nombre: "Rol", esSistema: false, permisos },
  local: null,
});

/** Las tablas del OAuth, en memoria, con los métodos que usan crear, canjear y emitir. */
function baseEnMemoria() {
  const codigos = [];
  const tokens = [];
  return {
    tokens,
    mcpCodigoOauth: {
      create: async ({ data }) => codigos.push({ ...data, usadoEn: null }),
      updateMany: async ({ where, data }) => {
        const f = codigos.find((c) => c.codigoHash === where.codigoHash && c.usadoEn === null);
        if (!f) return { count: 0 };
        Object.assign(f, data);
        return { count: 1 };
      },
      findUnique: async ({ where }) => codigos.find((c) => c.codigoHash === where.codigoHash) ?? null,
    },
    mcpTokenOauth: { createMany: async ({ data }) => tokens.push(...data) },
  };
}

const VERIFICADOR = "un-verificador-pkce-largo-de-prueba-0123456789-abcdefghij";
const DESAFIO = createHash("sha256").update(VERIFICADOR).digest("base64url");
const CLIENTE = { id: 3, nombre: "Claude" };
const VUELTA = "https://claude.ai/api/mcp/auth_callback";
const RECURSO = "https://operix.cloud/api/mcp";

/** Lo que hace la ruta al autorizar, y después el canje del token, de punta a punta. */
async function tokenDeLaEleccion({ eleccion, permisos, scopeDelCliente = "", env = CON_ESCRITURA }) {
  // El cliente pide lo que pide: se valida, pero no decide.
  assert.equal(alcancePedido(scopeDelCliente, env).ok, true);
  const puedeEscribir = usuarioPuedeEscribir(usuario(permisos));
  const db = baseEnMemoria();
  const codigo = await crearCodigo(db, {
    cliente: CLIENTE,
    usuarioId: 7,
    redirectUri: VUELTA,
    desafio: DESAFIO,
    recurso: RECURSO,
    alcance: alcanceOtorgado({ eleccion, puedeEscribir, env }),
  });
  const canje = await canjearCodigo(db, { codigo, cliente: CLIENTE, redirectUri: VUELTA, verificador: VERIFICADOR, recurso: RECURSO });
  assert.equal(canje.ok, true, canje.descripcion);
  const tokens = await emitirTokens(db, { clienteId: CLIENTE.id, usuarioId: canje.usuarioId, recurso: canje.recurso, alcance: canje.alcance });
  return { scope: tokens.scope, guardado: db.tokens.map((t) => t.alcance) };
}

test("CLIENTE QUE NO PIDE ALCANCE + USUARIO ELIGE EDITAR → TOKEN CON ESCRITURA", async () => {
  // El chat no pide nada: antes eso era lectura sí o sí.
  assert.equal(alcancePedido("", CON_ESCRITURA).alcance, ALCANCE_LECTURA, "lo que pidió el chat es lectura");
  const t = await tokenDeLaEleccion({ eleccion: ELECCION_DE_ALCANCE.EDITAR, permisos: ["productos.editar"] });
  assert.ok(tieneAlcance(t.scope, ALCANCE_ESCRITURA), `el token dice ${t.scope}`);
  assert.ok(tieneAlcance(t.scope, ALCANCE_LECTURA), "la escritura incluye la lectura");
  assert.ok(t.guardado.every((a) => tieneAlcance(a, ALCANCE_ESCRITURA)), "y es lo que queda guardado en el acceso y el refresco");
});

test("USUARIO ELIGE SOLO CONSULTAR → TOKEN SIN ESCRITURA, aunque el chat la pida y el usuario pueda", async () => {
  const t = await tokenDeLaEleccion({ eleccion: ELECCION_DE_ALCANCE.CONSULTAR, permisos: ["*"], scopeDelCliente: "erp:escritura" });
  assert.equal(t.scope, ALCANCE_LECTURA);
  assert.ok(t.guardado.every((a) => !tieneAlcance(a, ALCANCE_ESCRITURA)));
});

test("USUARIO SIN PERMISOS DE ESCRITURA → NO VE LA OPCIÓN DE EDITAR, y forzarla da lectura", async () => {
  const soloVer = usuario(["ventas.ver", "productos.ver"]);
  assert.equal(usuarioPuedeEscribir(soloVer), false);
  assert.deepEqual(opcionesDeAlcance({ puedeEscribir: false, env: CON_ESCRITURA }), {
    opciones: [ELECCION_DE_ALCANCE.CONSULTAR],
    marcada: ELECCION_DE_ALCANCE.CONSULTAR,
  });
  // La pantalla no es de fiar: si alguien manda "editar" igual, se concede lectura.
  const t = await tokenDeLaEleccion({ eleccion: ELECCION_DE_ALCANCE.EDITAR, permisos: ["ventas.ver"] });
  assert.equal(t.scope, ALCANCE_LECTURA);
});

test("QUIEN PUEDE ESCRIBIR VE LAS DOS, CON EDITAR MARCADA; con la escritura apagada, solo consultar", () => {
  assert.deepEqual(opcionesDeAlcance({ puedeEscribir: true, env: CON_ESCRITURA }), {
    opciones: [ELECCION_DE_ALCANCE.CONSULTAR, ELECCION_DE_ALCANCE.EDITAR],
    marcada: ELECCION_DE_ALCANCE.EDITAR,
  });
  assert.deepEqual(opcionesDeAlcance({ puedeEscribir: true, env: SIN_ESCRITURA }).opciones, [ELECCION_DE_ALCANCE.CONSULTAR]);
  assert.equal(alcanceOtorgado({ eleccion: ELECCION_DE_ALCANCE.EDITAR, puedeEscribir: true, env: SIN_ESCRITURA }), ALCANCE_LECTURA);
  // Sin elección, lectura: nunca se concede de más por omisión.
  assert.equal(alcanceOtorgado({ puedeEscribir: true, env: CON_ESCRITURA }), ALCANCE_LECTURA);
});

test("PUEDE ESCRIBIR QUIEN TIENE ALGUNO DE LOS PERMISOS DE LAS HERRAMIENTAS DE ESCRITURA, O \"*\"", () => {
  // `stock.control.contar` (contar_stock) y `finanzas.gastos.registrar`
  // (registrar_gasto) entraron el 2026-12-05: quien solo puede contar o solo
  // registrar gastos ya puede elegir "Consultar y editar". Lo mismo
  // `finanzas.pagos_proveedores.registrar` (registrar_pago_proveedor), y
  // `proveedores.listas` (procesar_lista_precios). Y con las de anular con
  // compensación (tanda 7): `ventas.corregir_completa` (anular_venta) y
  // `transferencias.cancelar` (cancelar_transferencia). El 2026-12-09:
  // `stock.editar` (configurar_limites_stock) y `stock.control.gestionar`
  // (finalizar_control_stock).
  assert.deepEqual([...PERMISOS_DE_ESCRITURA].sort(), [
    "compras.crear", "compras.recibir", "finanzas.gastos.registrar", "finanzas.pagos_proveedores.registrar", "pedidos.editar", "pos.usar", "pos_transferencias.enviar", "productos.crear", "productos.editar", "proveedores.listas", "stock.control.contar", "stock.control.gestionar", "stock.editar", "transferencias.cancelar", "ventas.corregir_completa",
  ]);
  for (const p of PERMISOS_DE_ESCRITURA) assert.equal(usuarioPuedeEscribir(usuario([p])), true, p);
  assert.equal(usuarioPuedeEscribir(usuario(["*"])), true, "el administrador");
  assert.equal(usuarioPuedeEscribir(usuario([])), false);
  assert.equal(usuarioPuedeEscribir(null), false);
});

test("LOS DOS .well-known PUBLICAN LECTURA Y ESCRITURA", () => {
  const recurso = metadatosDelRecurso(CON_ESCRITURA);
  const servidor = metadatosDelServidor(CON_ESCRITURA);
  for (const m of [recurso, servidor]) assert.deepEqual(m.scopes_supported, [ALCANCE_LECTURA, ALCANCE_ESCRITURA]);
  assert.deepEqual(alcancesSoportados(CON_ESCRITURA), [ALCANCE_LECTURA, ALCANCE_ESCRITURA]);
});

test("LA RUTA CONCEDE LO QUE ELIGIÓ EL USUARIO, NO LO QUE PIDIÓ EL CHAT; LA PANTALLA MANDA LA ELECCIÓN", () => {
  const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
  const ruta = sinComentarios(fs.readFileSync(new URL("../../app/api/oauth/authorize/route.js", import.meta.url), "utf8"));
  assert.match(ruta, /alcance: alcanceOtorgado\(\{ eleccion: cuerpo\?\.alcance, puedeEscribir \}\)/);
  assert.doesNotMatch(ruta, /alcance: v\.alcance/, "volvió a conceder lo que pidió el chat");
  assert.match(ruta, /const puedeEscribir = usuarioPuedeEscribir\(usuario\);/);
  assert.match(ruta, /opcionesDeAlcance\(\{ puedeEscribir \}\)/);
  const pantalla = sinComentarios(fs.readFileSync(new URL("../../components/mcp/ConsentimientoMcp.jsx", import.meta.url), "utf8"));
  assert.match(pantalla, /setElegida\(r\.marcada\)/, "la marcada viene de la ruta");
  assert.match(pantalla, /decision === "autorizar" \? elegida : null/, "al autorizar manda la elección");
  assert.match(pantalla, /<SunmiOpcionElegible/, "con la pieza del kit");
});
