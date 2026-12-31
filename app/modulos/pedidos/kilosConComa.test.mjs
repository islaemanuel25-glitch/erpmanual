// PEDIR 3,5 KILOS PIDE 3,5 KILOS, NO 35.
//
//   node --import ./scripts/alias-loader.mjs --test app/modulos/pedidos/kilosConComa.test.mjs
//
// En Pedidos el campo de un producto a granel era de enteros: la coma se iba, el
// 5 se le pegaba al 3 y al depósito le llegaban 35. Se escribe tecla por tecla en
// la pantalla entera, en el teléfono y en la computadora, pidiendo y sumando a un
// pedido enviado. Las respuestas son las reales del fixture; el queso es la Yerba
// con los campos del peso que manda la ruta (`camposDelPeso`).

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

const m = await import("./montarPantallaPedidos.mjs");
const { real, montar, desmontarTodo, tocar, teclear, asentar, act, esperar, abrirCatalogoEscritorio, llamadas } = m;
afterEach(desmontarTodo);

const EN_KILOS = { unidadMedida: "kg", esFiambre: false, modoVentaDeposito: "PESO", pesoReferenciaKg: null, seCargaEnKilos: true };
const aGranel = (x) => {
  if (Array.isArray(x)) return x.map(aGranel);
  if (!x || typeof x !== "object") return x;
  const y = Object.fromEntries(Object.entries(x).map(([k, v]) => [k, aGranel(v)]));
  return y.nombre === "Yerba 1kg" && "factorPack" in y ? { ...y, ...EN_KILOS } : y;
};
const LOCAL = { me: real.me, operadorMe: real.operadorMeConPin, opciones: real.opciones, catalogo: () => aGranel(real.catalogo) };
const YERBA = real.catalogo.cuerpo.items.find((i) => i.nombre === "Yerba 1kg").productoLocalId;

const boton = (t) => m.botones().filter((b) => b.textContent.trim().startsWith(t)).at(-1);
const campoDe = (nombre) => document.querySelector(`input[aria-label^="Cantidad de ${nombre}"]`);

/** Tecla por tecla, atrás de lo que el campo muestra, como el teclado. */
async function porTeclas(nombre, teclas) {
  const campo = campoDe(nombre);
  await act(async () => {
    campo.focus();
    await esperar(5);
  });
  // Al enfocar queda todo seleccionado: la primera tecla reemplaza.
  let primera = true;
  for (const t of teclas) {
    await teclear(campo, primera ? t : campo.value + t);
    primera = false;
  }
  const escrito = campo.value;
  await act(async () => campo.blur());
  await asentar();
  return escrito;
}

const PANTALLAS = [
  ["en el teléfono", { ancho: "telefono" }, async () => {}],
  ["en la computadora", { ancho: "escritorio" }, abrirCatalogoEscritorio],
];

for (const [donde, ancho, entrar] of PANTALLAS) {
  test(`${donde}: 3 , 5 en kilos pide 3,5 —con coma o con punto—, y en unidad 3`, async () => {
    const { pedidos } = await montar({ ...ancho, inicio: real.carritoVacio, local: LOCAL });
    await entrar();
    const mandado = () => {
      const { cantidad, unidad } = llamadas(pedidos, "/api/pedidos/set-cantidad").at(-1).cuerpo;
      return [cantidad, unidad];
    };
    assert.equal(await porTeclas("Yerba 1kg", ["3", ",", "5"]), "3,5");
    assert.deepEqual(mandado(), [3.5, "UNIDAD"]);
    assert.equal(campoDe("Yerba 1kg").value, "3,5", "después de guardar no dice lo pedido");
    // Hasta dos decimales, que es lo que se guarda: la tercera cifra no entra.
    assert.equal(await porTeclas("Yerba 1kg", ["1", ".", "2", "5", "9"]), "1.25");
    assert.deepEqual(mandado(), [1.25, "UNIDAD"]);

    // El − y el + van de a uno, también desde un número con coma.
    const de = (signo) => document.querySelector(`button[aria-label^="${signo} uno a Cantidad de Yerba 1kg"]`);
    await tocar(de("Sumar"));
    assert.deepEqual(mandado(), [2.25, "UNIDAD"]);
    await tocar(de("Restar"));
    assert.deepEqual(mandado(), [1.25, "UNIDAD"]);

    assert.equal(await porTeclas("Coca 2L", ["3", ",", "5"]), "3");
    assert.deepEqual(mandado(), [3, "UNIDAD"]);
    assert.equal(await porTeclas("Agua x6", ["2", ".", "5"]), "2");
    assert.deepEqual(mandado(), [2, "BULTO"]);
  });

  test(`${donde}: sumar 3,5 kilos a un pedido enviado confirma 3,5`, async () => {
    const { pedidos } = await montar({ ...ancho, inicio: aGranel(real.carritoPendiente), local: LOCAL, sumar: [real.mainSumado] });
    await entrar();
    assert.equal(await porTeclas("Yerba 1kg", ["3", ",", "5"]), "3,5");
    await tocar(boton("Agregar al pedido"));
    const enviados = llamadas(pedidos, "/api/pedidos/sumar-al-enviado");
    assert.equal(enviados.length, 1, "no se confirmó");
    assert.deepEqual(enviados[0].cuerpo.cambios, [{ productoLocalId: YERBA, cantidad: 3.5, unidad: "UNIDAD" }]);
  });
}

test("lo pedido en kilos se lee con coma donde solo se mira", async () => {
  const pendiente = structuredClone(aGranel(real.mainTrasSumar));
  const yerba = pendiente.cuerpo.pendiente.items.find((i) => i.nombre === "Yerba 1kg");
  yerba.sugerido = 3.5;
  pendiente.cuerpo.pendiente.depositoEmpezo = true;
  await montar({ inicio: pendiente, local: LOCAL });
  assert.equal(m.tarjeta("Yerba 1kg").cantidad, "3,5");
});
