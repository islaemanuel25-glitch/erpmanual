// preparar_recepcion_factura CON UN PAPEL SIN NÚMERO: lo que la herramienta le
// dice a la IA del cliente y lo que le manda a la ruta.
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/recepcionSinNumero.test.mjs
//
// Lo que pasa en la base —la huella, el reintento, el duplicado confirmado y
// esOtraCompra— lo probaba scripts/mcp/probarMcpContraBase.mjs contra Postgres
// (borrado el 2026-12-10); el duplicado lo ejerce hoy
// scripts/pruebas-db/mcpComprasYRecepcion.mjs.
// Acá: el esquema, la descripción y el cuerpo que viaja, con la ruta doblada.

import { test } from "node:test";
import assert from "node:assert/strict";

const { HERRAMIENTAS_ESCRITURA } = await import("@/lib/mcp/herramientasEscritura");
const h = HERRAMIENTAS_ESCRITURA.find((x) => x.nombre === "preparar_recepcion_factura");

test("el número es opcional y la descripción dice que no se inventa", () => {
  assert.equal(h.argumentos.numero.safeParse(undefined).success, true, "sin número tiene que pasar");
  assert.equal(h.argumentos.numero.safeParse("0003-00012345").success, true);
  assert.match(h.argumentos.numero.description, /OPCIONAL/);
  assert.match(h.argumentos.numero.description, /NUNCA lo inventes/);
  assert.match(h.descripcion, /EL NÚMERO ES OPCIONAL/);
  assert.match(h.descripcion, /NO lo inventes/);
});

test("esOtraCompra: opcional, y solo si el usuario confirma que es otra compra", () => {
  assert.equal(h.argumentos.esOtraCompra.safeParse(undefined).success, true);
  assert.equal(h.argumentos.esOtraCompra.safeParse(true).success, true);
  assert.match(h.argumentos.esOtraCompra.description, /SOLO si el usuario confirmó/);
  assert.match(h.argumentos.esOtraCompra.description, /nunca por tu cuenta/);
  assert.match(h.descripcion, /NUNCA lo uses por tu cuenta/);
});

/** La ruta doblada: anota cada cuerpo que le llega a desde-datos. */
function rutaDoblada({ numeroDelPapel = null } = {}) {
  const cuerpos = [];
  const consultar = async (_handler, ruta, _p, opciones = {}) => {
    if (ruta === "/api/compras-proveedor/comprobantes/desde-datos") {
      cuerpos.push(opciones.cuerpo);
      const c = opciones.cuerpo;
      if (c.soloVerificar) return { status: 200, datos: { ok: true, verificado: true, yaEstaba: false, numeroDelPapel, totales: {} } };
      return { status: 200, datos: { ok: true, yaEstaba: false, comprobanteId: 5, pedidoId: 41, numeroDelPapel, totales: {}, renglones: [] } };
    }
    if (ruta === "/api/compras-proveedor/crear") return { status: 200, datos: { ok: true, item: { id: 41 } } };
    throw new Error(`ruta inesperada ${ruta}`);
  };
  return { cuerpos, consultar };
}
const PAPEL = { proveedorId: 3, tipo: "X", fecha: "2026-12-05", total: 100, renglones: [{ descripcion: "Algo", cantidad: 1, precioUnitario: 100, subtotal: 100 }] };

test("sin número: viaja vacío, la respuesta no inventa uno y nombra el pedido", async () => {
  const { cuerpos, consultar } = rutaDoblada();
  const r = await h.ejecutar(PAPEL, consultar, { origen: "https://operix.cloud" });
  assert.equal(r.status, 200);
  for (const c of cuerpos) assert.equal(c.datos.numero, null);
  assert.equal(r.datos.numero, null);
  assert.equal(r.datos.usoNumeroDelPapel, false);
  assert.equal(r.datos.identificadorInterno, "Pedido #41");
  assert.equal(r.datos.recepcionNueva, true);
  assert.match(r.datos.mensaje, /^Recepción nueva\. Sin número en el papel: queda sin número y se identifica como Pedido #41\./);
});

test("con número: la respuesta dice que se usó el del papel", async () => {
  const { consultar } = rutaDoblada({ numeroDelPapel: "0003-00012345" });
  const r = await h.ejecutar({ ...PAPEL, numero: "0003-00012345" }, consultar, { origen: "https://operix.cloud" });
  assert.equal(r.datos.numero, "0003-00012345");
  assert.equal(r.datos.usoNumeroDelPapel, true);
  assert.match(r.datos.mensaje, /Con el número del papel 0003-00012345\./);
});

test("esOtraCompra viaja en la primera llamada y no con 'resoluciones'", async () => {
  const primera = rutaDoblada();
  await h.ejecutar({ ...PAPEL, esOtraCompra: true }, primera.consultar, { origen: "https://operix.cloud" });
  assert.deepEqual(primera.cuerpos.map((c) => c.esOtraCompra), [true, true]);

  const segunda = rutaDoblada();
  await h.ejecutar({ ...PAPEL, esOtraCompra: true, resoluciones: [{ renglon: 1, productoId: 9 }] }, segunda.consultar, { origen: "https://operix.cloud" });
  assert.ok(segunda.cuerpos.every((c) => c.esOtraCompra === false), "con resoluciones se trabaja sobre la ya preparada");
});
