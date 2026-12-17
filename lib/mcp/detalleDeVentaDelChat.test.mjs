// CANDADO: EL DETALLE DE UNA VENTA EN EL CHAT SE PAGINA Y SE FILTRA POR
// PRODUCTO, Y SIN PEDIRLO QUEDA COMO ESTABA (2026-12-17).
//
//   node --import ./scripts/alias-loader.mjs --test lib/mcp/detalleDeVentaDelChat.test.mjs
//
// Por qué: `consultar_ventas` con ventaId devolvía el detalle y el armazón lo
// recortaba a 50 renglones sin forma de pedir el resto. Al investigar la venta
// 105262 el renglón del Aceite quedaba afuera.
//
// La forma del renglón: el filtro lee `productoBaseId`, y un fixture con un
// campo que la ruta NUNCA manda dejaría este candado verde para siempre (el
// defecto que más se repite, CLAUDE.md regla 2). Por eso el último candado lee
// la ruta y exige que lo mande.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const { HERRAMIENTAS } = await import("./herramientas.js");
const { resultadoDeHerramienta } = await import("./resultado.js");
const { RENGLONES_POR_PAGINA_MAXIMO, detalleDeVentaPaginado } = await import("./detalleDeVentaDelChat.js");

const sinComentarios = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

/** La respuesta de la ruta de detalle, con la forma de `app/api/reportes-ventas/detalle/[id]`. */
const respuestaDeLaRuta = (renglones) => ({
  status: 200,
  datos: {
    ok: true,
    permisos: { verCostos: true },
    venta: {
      id: 105262,
      numero: 1900,
      totales: { total: "1000.00" },
      detalles: Array.from({ length: renglones }, (_, i) => ({
        id: 267000 + i + 1,
        productoBaseId: i % 3 === 0 ? 38 : 100 + i,
        nombre: i % 3 === 0 ? "ACEITE COCINERO 900 ML X15" : `PRODUCTO ${i + 1}`,
        cantidad: 1,
        precio: "10.00",
        subtotal: "10.00",
      })),
      pagos: [{ medio: "EFECTIVO", label: "Efectivo", monto: "1000.00" }],
    },
  },
});

const herramienta = HERRAMIENTAS.find((h) => h.nombre === "consultar_ventas");
const correr = (args, renglones = 120) => {
  const r = respuestaDeLaRuta(renglones);
  let llamadas = 0;
  const consultar = async () => { llamadas += 1; return structuredClone(r); };
  return herramienta.ejecutar(args, consultar).then((x) => ({ x, r, llamadas }));
};

test("SIN pagina, tamanioPagina ni productoId, la respuesta es la de la ruta, tal cual", async () => {
  const { x, r, llamadas } = await correr({ ventaId: 105262 });
  assert.equal(llamadas, 1);
  assert.deepEqual(x, r);
  assert.equal(x.datos.venta.paginaDelDetalle, undefined);
});

test("con pagina 2 de 50 trae los renglones 51 a 100 y los totales", async () => {
  const { x } = await correr({ ventaId: 105262, pagina: 2, tamanioPagina: 50 });
  const d = x.datos.venta.detalles;
  assert.deepEqual([d.length, d[0].id, d.at(-1).id], [50, 267051, 267100]);
  assert.deepEqual(x.datos.venta.paginaDelDetalle, {
    pagina: 2, tamanioPagina: 50, totalPaginas: 3, totalRenglones: 120, totalRenglonesDeLaVenta: 120, productoId: null,
  });
  // El resto de la venta no se toca.
  assert.deepEqual(x.datos.venta.pagos, [{ medio: "EFECTIVO", label: "Efectivo", monto: "1000.00" }]);
});

test("solo pagina: tamaño por defecto, el tope del armazón", async () => {
  const { x } = await correr({ ventaId: 105262, pagina: 3 });
  assert.equal(x.datos.venta.paginaDelDetalle.tamanioPagina, RENGLONES_POR_PAGINA_MAXIMO);
  assert.deepEqual(x.datos.venta.detalles.map((d) => d.id), Array.from({ length: 20 }, (_, i) => 267101 + i));
});

test("productoId deja solo los renglones de esa ficha y cuenta sobre el filtro", async () => {
  const { x } = await correr({ ventaId: 105262, productoId: 38 });
  const d = x.datos.venta.detalles;
  assert.equal(d.length, 40);
  assert.ok(d.every((r) => r.productoBaseId === 38));
  assert.deepEqual(
    [x.datos.venta.paginaDelDetalle.totalRenglones, x.datos.venta.paginaDelDetalle.totalRenglonesDeLaVenta, x.datos.venta.paginaDelDetalle.productoId],
    [40, 120, 38]
  );
});

test("una página fuera de rango vuelve vacía, con los totales", async () => {
  const { x } = await correr({ ventaId: 105262, pagina: 9, tamanioPagina: 50 });
  assert.deepEqual([x.datos.venta.detalles.length, x.datos.venta.paginaDelDetalle.totalRenglones, x.datos.venta.paginaDelDetalle.totalPaginas], [0, 120, 3]);
});

test("una página entera pasa el armazón sin recorte; sin paginar, el armazón recorta como antes", async () => {
  const paginada = await correr({ ventaId: 105262, pagina: 1, tamanioPagina: RENGLONES_POR_PAGINA_MAXIMO });
  const conPagina = resultadoDeHerramienta(paginada.x);
  assert.equal(conPagina.content.length, 1, "no hay aviso de recorte");
  assert.equal(JSON.parse(conPagina.content[0].text).venta.detalles.length, RENGLONES_POR_PAGINA_MAXIMO);
  const sinPaginar = resultadoDeHerramienta((await correr({ ventaId: 105262 })).x);
  assert.equal(sinPaginar.content.length, 2, "el aviso de recorte de siempre");
});

test("un error de la ruta pasa tal cual, aun pidiendo página", async () => {
  const consultar = async () => ({ status: 404, datos: { ok: false, error: "Venta no encontrada" } });
  assert.deepEqual(await herramienta.ejecutar({ ventaId: 1, pagina: 2 }, consultar), { status: 404, datos: { ok: false, error: "Venta no encontrada" } });
});

test("el esquema publica tamanioPagina con el tope y productoId", () => {
  const forma = herramienta.argumentos;
  assert.ok(forma.tamanioPagina.safeParse(RENGLONES_POR_PAGINA_MAXIMO).success);
  assert.equal(forma.tamanioPagina.safeParse(RENGLONES_POR_PAGINA_MAXIMO + 1).success, false);
  assert.ok(forma.productoId.safeParse(38).success);
});

test("LA RUTA MANDA productoBaseId EN CADA RENGLÓN: sin eso el filtro no encuentra nada", () => {
  const ruta = sinComentarios(fs.readFileSync(new URL("../../app/api/reportes-ventas/detalle/[id]/route.js", import.meta.url), "utf8"));
  assert.match(ruta, /detalles:\s*\{\s*select:\s*\{[^}]*productoBaseId:\s*true/, "el select de detalles no pide productoBaseId");
  assert.match(ruta, /const base = \{[^}]*productoBaseId:\s*d\.productoBaseId/, "el renglón no lleva productoBaseId");
});

test("CONTRAPRUEBA: sin productoBaseId en los renglones el filtro devuelve cero", () => {
  const r = respuestaDeLaRuta(10).datos;
  for (const d of r.venta.detalles) delete d.productoBaseId;
  assert.equal(detalleDeVentaPaginado(r, { productoId: 38 }).venta.detalles.length, 0);
});
