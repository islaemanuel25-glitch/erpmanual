// scripts/pruebas/restaurar-cliente-oauth.mjs — vuelve a dar de alta, en la base
// del ERP DE PRUEBAS, un cliente OAuth con el MISMO client_id que ya tiene
// guardado el chat (ChatGPT o Claude).
//
// Para cuando el cliente se perdió —por ejemplo, el refresco de antes del
// 2026-12-10, que reemplazaba la base entera— y el conector dice "cliente no
// registrado". El chat no se vuelve a registrar solo: insiste con su client_id.
//
// Los datos se validan con `validarRegistro` (lib/mcp/oauth.js), la misma
// función que usa el registro dinámico, y la fila se crea con el modelo
// `McpClienteOauth` igual que `registrarCliente`, con una sola diferencia: el
// client_id no se genera, se repone. Solo clientes públicos (`none`): un
// secreto guardado como hash no se puede reponer, y un cliente con secreto
// perdido tiene que registrarse de nuevo.
//
// Corre en un contenedor que comparte la red de erpazul-pruebas-db, así que el
// único PostgreSQL que alcanza es el de pruebas (docs/deploy/ENTORNO-PRUEBAS.md,
// "Reponer un cliente OAuth perdido"):
//
//   node --import ./scripts/alias-loader.mjs scripts/pruebas/restaurar-cliente-oauth.mjs \
//     --client-id mcp_… --redirect-uri https://… --nombre "…"

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pares, v, i, todos) => (v.startsWith("--") ? [...pares, [v.slice(2), todos[i + 1]]] : pares), [])
);
const clientId = String(args["client-id"] ?? "");
if (!/^mcp_[A-Za-z0-9_-]{20,}$/.test(clientId)) {
  console.error("FRENO: --client-id tiene que ser un client_id del ERP (mcp_…).");
  process.exit(2);
}

const db = await crearClientePrisma({ nivel: ESCRITURA });
const { validarRegistro } = await import("../../lib/mcp/oauth.js");

const v = validarRegistro({
  client_name: args.nombre,
  redirect_uris: [args["redirect-uri"]],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
});
if (!v.ok) {
  console.error(`FRENO: ${v.descripcion}`);
  process.exit(2);
}

const ya = await db.mcpClienteOauth.findUnique({ where: { clientId }, select: { id: true } });
if (ya) {
  console.log(`ya estaba: ${clientId} (id ${ya.id}); no se tocó`);
} else {
  const fila = await db.mcpClienteOauth.create({
    data: { clientId, nombre: v.datos.nombre, redirectUris: v.datos.redirectUris, metodoAutenticacion: v.datos.metodoAutenticacion, secretoHash: null },
    select: { id: true, clientId: true, redirectUris: true, metodoAutenticacion: true },
  });
  console.log(`restaurado: ${fila.clientId} (id ${fila.id}) ${fila.metodoAutenticacion} ${fila.redirectUris.join(" ")}`);
}
await db.$disconnect();
