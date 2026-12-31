// AL ENTRAR AL CATÁLOGO DE PEDIDOS SE VE CARGANDO, NO "NO SE ENCONTRARON" (2026-12-31).
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/pedidos/catalogoCargando.test.mjs
//
// En la computadora, al entrar, decía "No se encontraron productos." y "Todas ·
// 0" hasta que llegaba el catálogo: la lectura sale 300 ms después y en ese rato
// la pantalla no estaba "cargando". Vale para el celular también. Las respuestas
// son las reales del fixture; acá se las retiene para mirar el mientras tanto.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

const A = await import("./montarPantallaPedidos.mjs");
const { estadoDelCatalogo, claveDelCatalogo, textoDeTodas } = await import("@/lib/pedidos/estadoDelCatalogo.js");

afterEach(A.desmontarTodo);

const NADA = /No se encontraron productos/;
const VACIO = { ...A.real.catalogo, cuerpo: { ...A.real.catalogo.cuerpo, items: [], total: 0, totalPages: 1 } };

/** Entra a la página y abre el catálogo; lo que contesta el catálogo se retiene. */
async function entrar(ancho, respuesta) {
  let soltar;
  const cuerpo = new Promise((r) => { soltar = () => r(respuesta.cuerpo); });
  let pedidas = 0;
  const { raiz } = await A.montar({
    ancho,
    inicio: A.real.carritoVacio,
    enLaEntrada: true,
    otras: { "/api/pedidos/catalogo": () => { pedidas += 1; return { status: respuesta.status, cuerpo }; } },
  });
  const boton = A.botones().find((b) => b.textContent.trim() === "Hacer un pedido");
  assert.ok(boton, `la entrada no ofrece armar el pedido: ${raiz.textContent.slice(0, 300)}`);
  await A.act(async () => boton.click());
  return { soltar: async () => { soltar(); await A.asentar(50); }, pedidas: () => pedidas };
}

for (const ancho of ["telefono", "escritorio"]) {
  test(`${ancho}: ANTES DE QUE LLEGUE EL CATÁLOGO, cargando y sin contar`, async () => {
    const r = await entrar(ancho, VACIO);
    for (const momento of ["antes de pedirlo", "con el pedido en viaje"]) {
      if (momento !== "antes de pedirlo") {
        await A.asentar(400);
        assert.ok(r.pedidas() > 0, "el catálogo no se pidió");
      }
      assert.doesNotMatch(A.texto(), NADA, `${momento}: dijo que no hay`);
      assert.doesNotMatch(A.texto(), /Todas · 0|0 a 0 de 0/, `${momento}: contó cero`);
    }
    if (ancho === "telefono") assert.match(A.texto(), /Cargando productos/);
    await r.soltar();
    assert.match(A.texto(), NADA, "terminó y no trajo nada: ahí sí");
  });
}

test("una lectura que falló no dice que no hay productos", async () => {
  const r = await entrar("escritorio", { status: 500, cuerpo: { ok: false, error: "No se pudo leer el catálogo" } });
  await A.asentar(400);
  await r.soltar();
  assert.doesNotMatch(A.texto(), NADA);
  assert.match(A.texto(), /No se pudieron cargar los productos/);
});

test("cambió lo escrito: lo leído antes ya no vale, y los productos a la vista se quedan", () => {
  const de = (busqueda) => claveDelCatalogo({ busqueda, categoriaId: "", pageSize: 50 });
  const leido = { clave: de("yerba"), ok: true };
  assert.equal(estadoDelCatalogo({ leido, clave: de("yerba "), leyendo: false, cuantos: 0 }).cargando, false);
  assert.equal(estadoDelCatalogo({ leido, clave: de("yerbas"), leyendo: false, cuantos: 0 }).cargando, true);
  assert.equal(estadoDelCatalogo({ leido, clave: de("yerbas"), leyendo: false, cuantos: 3 }).cargando, false);
  assert.equal(textoDeTodas(null), "Todas");
  assert.equal(textoDeTodas(0), "Todas · 0");
});
