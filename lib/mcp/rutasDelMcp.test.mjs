// Candados de las rutas nuevas sin base: el interruptor apagado da 404 en todas,
// el proxy no se mete con ellas, y las herramientas son todas de solo lectura y
// sin el grupo como argumento.
//
// Importar las rutas construye el cliente de Prisma pero no lo conecta: con el
// interruptor apagado ninguna llega a consultar.

import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

delete process.env.MCP_HABILITADO;

const RUTAS = {
  "app/api/mcp/route.js": ["POST", "GET", "DELETE", "OPTIONS"],
  "app/api/oauth/register/route.js": ["POST", "OPTIONS"],
  "app/api/oauth/authorize/route.js": ["GET", "POST"],
  "app/api/oauth/token/route.js": ["POST", "OPTIONS"],
  "app/api/oauth/revoke/route.js": ["POST", "OPTIONS"],
  "app/.well-known/oauth-protected-resource/[[...ruta]]/route.js": ["GET", "OPTIONS"],
  "app/.well-known/oauth-authorization-server/[[...ruta]]/route.js": ["GET", "OPTIONS"],
};

test("con MCP_HABILITADO sin poner, cada método de cada ruta nueva contesta 404", async () => {
  const no404 = [];
  for (const [archivo, metodos] of Object.entries(RUTAS)) {
    const mod = await import(`@/${archivo}`);
    for (const m of metodos) {
      assert.equal(typeof mod[m], "function", `${archivo} exporta ${m}`);
      const req = new NextRequest("https://operix.cloud/x", {
        method: m,
        headers: { "content-type": "application/json", authorization: "Bearer abc" },
        body: m === "GET" || m === "OPTIONS" ? undefined : "{}",
      });
      const res = await mod[m](req);
      if (res.status !== 404) no404.push(`${m} ${archivo} → ${res.status}`);
    }
  }
  assert.deepEqual(no404, []);
});

test("la pantalla de consentimiento tampoco existe con el interruptor apagado", async () => {
  const { default: Pagina } = await import("@/app/oauth/autorizar/page.jsx");
  await assert.rejects(() => Pagina({ searchParams: Promise.resolve({}) }), (e) => String(e?.digest ?? e?.message).includes("NEXT_HTTP_ERROR_FALLBACK;404"));
});

test("el proxy deja pasar sin tocar los pedidos del MCP, del OAuth y de los .well-known (no traen cookie)", async () => {
  const { proxy } = await import("@/proxy.js");
  for (const ruta of ["/api/mcp", "/api/oauth/token", "/api/oauth/authorize?x=1", "/.well-known/oauth-protected-resource/api/mcp"]) {
    const res = await proxy(new NextRequest(`https://operix.cloud${ruta}`, { headers: { authorization: "Bearer abc" } }));
    assert.equal(res.headers.get("x-middleware-next"), "1", ruta);
    assert.equal(res.headers.get("location"), null, ruta);
  }
});

test("las herramientas: todas de solo lectura, con descripción, y ninguna recibe el grupo o la empresa", async () => {
  const { HERRAMIENTAS, ANOTACIONES_SOLO_LECTURA } = await import("./herramientas.js");
  assert.deepEqual({ ...ANOTACIONES_SOLO_LECTURA }, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  // Catorce: listar y consultar las ventas en espera entraron el 2026-12-05; consultar_caja, el 2026-12-05;
  // consultar_auditoria_caja, el 2026-12-05. Quince: consultar_historial_precios, el 2026-12-06.
  // Dieciséis: listar_productos_proveedor, el 2026-12-07. Diecisiete: consultar_codigos_proveedor, el mismo día.
  // Dieciocho: consultar_historial_producto, el 2026-12-08.
  // Veintiuna: las tres de diagnóstico, el mismo día (solo administrador).
  // Veintitrés: consultar_control_stock y consultar_historial_controles, el 2026-12-09.
  // Veintiséis: consultar_pedidos_proveedor, consultar_faltantes_proveedor y
  // consultar_cuenta_corriente_proveedor, el 2026-12-10.
  // Veintisiete: analizar_ventas_por_medio_pago, el 2026-12-12.
  // Veintiocho: consultar_recepcion_preparada, el 2026-12-16.
  // Veintinueve: consultar_stock_valorizado, el mismo día. Treinta:
  // consultar_auditoria_stock, también. Treinta y una:
  // consultar_anomalias_operativas, el 2026-12-17.
  assert.equal(HERRAMIENTAS.length, 31);
  for (const h of HERRAMIENTAS) {
    assert.match(h.nombre, /^[a-z_]+$/, h.nombre);
    assert.ok(h.descripcion.length > 40, `${h.nombre} tiene descripción`);
    assert.equal(typeof h.ejecutar, "function");
    for (const arg of Object.keys(h.argumentos)) {
      assert.doesNotMatch(arg, /grupo|empresa/i, `${h.nombre}.${arg}: el grupo sale del usuario del token, nunca de un argumento`);
    }
  }
});
