// POR LA RUTA DEL MCP, COMO EL CHAT (2026-12-10).
//
// Lo que usan las pruebas de base que llaman herramientas por `/api/mcp` con
// `tools/call` y un token del OAuth del ERP, después de la validación del
// cliente contra el `inputSchema` PUBLICADO (`additionalProperties` incluido):
// es el camino que usa el chat, y `ejecutarHerramienta` se lo saltea. Salió de
// mcpStockReversionYErrores.mjs para no copiarlo en cada suite.
//
// Se importa DESPUÉS de pedir el cliente a `clientePrisma.mjs` (que tiene que
// ir primero) y con `MCP_HABILITADO`, y `MCP_ESCRITURA` si se escribe, ya
// puestos: la ruta los lee al cargarse.

const { NextRequest } = await import("next/server");
const rutaMcp = await import("../../../app/api/mcp/route.js");
const { registrarCliente, emitirTokens } = await import("../../../lib/mcp/oauthServidor.js");
const { recursoMcp, ALCANCE_LECTURA, ALCANCE_ESCRITURA } = await import("../../../lib/mcp/config.js");

/** Las de dos pasos sin confirmacionId van por su previsualizar_, como las llama el chat. */
export const DOS_PASOS_DE_STOCK = new Set(["configurar_limites_stock", "deshacer_limites_stock", "contar_stock", "deshacer_conteo", "finalizar_control_stock"]);

/**
 * La validación del cliente del chat contra el `inputSchema` publicado: una
 * clave que no está en `properties` no sale. Devuelve el motivo, o null.
 */
export function rechazoDelCliente(esquema, valor, donde = "arguments") {
  if (!esquema || valor === null || typeof valor !== "object") return null;
  if (Array.isArray(valor)) {
    for (const [i, v] of valor.entries()) {
      const r = rechazoDelCliente(esquema.items, v, `${donde}[${i}]`);
      if (r) return r;
    }
    return null;
  }
  if (esquema.type === "object" || esquema.properties) {
    for (const [k, v] of Object.entries(valor)) {
      if (!esquema.properties || !(k in esquema.properties)) return `${donde}: additionalProperties — "${k}" no está en el esquema`;
      const r = rechazoDelCliente(esquema.properties[k], v, `${donde}.${k}`);
      if (r) return r;
    }
  }
  return null;
}

/**
 * @param {import("@prisma/client").PrismaClient} c
 * @param {{ prefijo: string, dosPasos?: Set<string> }} opciones
 */
export function clienteDelMcp(c, { prefijo, dosPasos = DOS_PASOS_DE_STOCK }) {
  let clienteOauth = null;
  const tokens = new Map();
  const esquemas = new Map();

  async function tokenDe(usuario) {
    if (!clienteOauth) clienteOauth = (await registrarCliente(c, { nombre: `${prefijo}-${Date.now()}`, redirectUris: ["https://ci.invalid/cb"], metodoAutenticacion: "none" })).cliente;
    if (!tokens.has(usuario.id)) {
      const t = await emitirTokens(c, { clienteId: clienteOauth.id, usuarioId: usuario.id, recurso: recursoMcp(), alcance: `${ALCANCE_LECTURA} ${ALCANCE_ESCRITURA}` });
      tokens.set(usuario.id, t.access_token);
    }
    return tokens.get(usuario.id);
  }

  async function alMcp(usuario, method, params = {}) {
    const res = await rutaMcp.POST(
      new NextRequest(recursoMcp(), {
        method: "POST",
        headers: { authorization: `Bearer ${await tokenDe(usuario)}`, accept: "application/json, text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    );
    return { status: res.status, cuerpo: await res.json().catch(() => null) };
  }

  /** `tools/call` de verdad, después de la validación del cliente. `avisos`: los textos que siguen al JSON. */
  async function porElMcp(nombre, usuario, args) {
    if (!esquemas.has(nombre)) {
      const lista = await alMcp(usuario, "tools/list");
      for (const t of lista.cuerpo?.result?.tools ?? []) esquemas.set(t.name, t.inputSchema);
    }
    const publicado = esquemas.get(nombre);
    if (!publicado) return { error: true, esquema: true, texto: `${nombre} no está en tools/list`, datos: null, avisos: [] };
    const delCliente = rechazoDelCliente(publicado, args ?? {});
    if (delCliente) return { error: true, esquema: true, texto: delCliente, datos: null, avisos: [] };
    const { status, cuerpo } = await alMcp(usuario, "tools/call", { name: nombre, arguments: args ?? {} });
    if (status !== 200 || cuerpo?.error) return { error: true, esquema: true, texto: cuerpo?.error?.message ?? `HTTP ${status}`, datos: null, avisos: [] };
    const contenido = cuerpo.result?.content ?? [];
    const texto = contenido[0]?.text ?? "";
    let datos = null;
    try { datos = JSON.parse(texto); } catch { datos = null; }
    return { error: cuerpo.result?.isError === true, esquema: false, texto, datos, avisos: contenido.slice(1).map((x) => x.text) };
  }

  const herramienta = (nombre, usuario, args) => porElMcp(dosPasos.has(nombre) && !args?.confirmacionId ? `previsualizar_${nombre}` : nombre, usuario, args);

  async function enDos(nombre, usuario, args) {
    const vista = await herramienta(nombre, usuario, args);
    if (vista.error || !vista.datos?.confirmacionId) return { vista, hecho: null };
    const hecho = await herramienta(nombre, usuario, { ...args, confirmacionId: vista.datos.confirmacionId });
    return { vista, hecho };
  }

  return { tokenDe, porElMcp, herramienta, enDos };
}
