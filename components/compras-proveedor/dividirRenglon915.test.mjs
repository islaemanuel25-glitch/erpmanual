// LA PANTALLA "DIVIDIR RENGLÓN" DE RECIBIR MERCADERÍA, CON EL #915.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/dividirRenglon915.test.mjs
//
// Recepción #915 Colombres: 84 "SKYY SABORIZADOS" a $8.600 que eran 36
// Raspberry, 36 Cosmic y 12 Jungle, cajas de 12. La hoja reparte el renglón con
// el motor de `dividirRenglon.js` —la misma ruta que el MCP— y dibuja lo que
// contesta. Estos candados la montan con esas respuestas.
//
// ── DE DÓNDE SALE EL FIXTURE ──────────────────────────────────────────────
//
// `dividirSkyy915.fixture.json` NO se escribió a mano: lo escribió el probador
// viejo del MCP (`scripts/mcp/probarMcpContraBase.mjs`, borrado el 2026-12-10
// porque no corría en `test:db` ni en CI) con `REGENERAR_FIXTURE_915=1`, y es lo
// que contestaron la ruta de dividir (con `soloVer`) y la de la conciliación
// contra la base de desarrollo. Un fixture "razonable" escrito a mano es cómo
// un candado termina probando una combinación que el endpoint nunca manda.
//
// ── LA HOJA NO HACE CUENTAS: SE PRUEBA CAMBIANDO LO QUE DICE EL MOTOR ──────
//
// El último candado le pasa a la hoja una respuesta del motor CAMBIADA —otros
// importes, otro control, otra conversión, y "se puede guardar" contra un
// control que dice que no cierra— y exige que la hoja diga eso. Si la hoja
// calculara algo por su cuenta, diría su número y no el del motor.
//
// Se monta en un DOM (jsdom): la vista previa se pide en un efecto, y sin
// efectos la hoja no tiene nada que mostrar.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "FocusEvent", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { renderToStaticMarkup } = await import("react-dom/server");
const { default: HojaDividirRenglon, TEXTO_GUARDAR_DIVISION, TEXTO_AGREGAR_PRODUCTO, ROTULO_CANDIDATOS } = await import("./HojaDividirRenglon.jsx");
const { default: ListaDeLaFactura } = await import("./ListaDeLaFactura.jsx");
const { default: PedidoRecibido } = await import("./PedidoRecibido.jsx");
const { TEXTO_DIVIDIR_RENGLON } = await import("./TarjetaLineaFactura.jsx");
const { TEXTO_MODIFICAR, TEXTO_DESHACER, textoDividido } = await import("./TarjetaRenglonDividido.jsx");
const { renglonesDeLaTarjeta } = await import("@/lib/compras-proveedor/tarjetaDeRecepcion");
const { formatearMoneda } = await import("@/lib/moneda");
const { partesGuardadas, pedidoDeDeshacer, RUTA_DIVIDIR_RENGLON, textoDeSurtidoSinDividir } = await import(
  "@/lib/compras-proveedor/recepcion/renglonDividido"
);

const D = JSON.parse(readFileSync(new URL("./dividirSkyy915.fixture.json", import.meta.url), "utf8"));
const LINEA = D.vistaQueCierra.lineaId;

/** Las partes que cierran, como las pidió el arnés: 36 + 36 + 12. */
const QUE_CIERRAN = D.vistaQueCierra.partes.map((p) => ({ productoId: p.producto.productoId, cantidad: p.cantidadEnUnidades }));
const QUE_NO_CIERRAN = D.vistaQueNoCierra.partes.map((p) => ({ productoId: p.producto.productoId, cantidad: p.cantidadEnUnidades }));
const NOMBRES = Object.fromEntries(D.vistaQueCierra.filas.map((f) => [f.productoBaseId, f.producto]));
const JUNGLE = QUE_CIERRAN[2].productoId;
const conNombre = (partes) => partes.map((p) => ({ ...p, nombre: NOMBRES[p.productoId] }));

/**
 * El motor, con lo que contestó en la corrida del arnés. Guarda cada pedido
 * para poder decir con qué se lo llamó.
 */
function motor({ vistas = {} } = {}) {
  const llamadas = [];
  const fetch = async (url, init) => {
    const cuerpo = JSON.parse(init?.body ?? "{}");
    llamadas.push({ url, metodo: init?.method, cuerpo });
    const partes = JSON.stringify(cuerpo.partes);
    let datos;
    if (init?.method === "DELETE") datos = { ok: true, lineaId: cuerpo.lineaId, partesBorradas: 3 };
    else if (cuerpo.soloVer !== true) datos = { ...D.vistaQueCierra, simulacion: undefined };
    else if (partes === JSON.stringify(QUE_CIERRAN)) datos = vistas.cierra ?? D.vistaQueCierra;
    else if (partes === JSON.stringify(QUE_NO_CIERRAN)) datos = vistas.noCierra ?? D.vistaQueNoCierra;
    else datos = D.vistaAlAbrir;
    return { ok: true, status: 200, json: async () => datos };
  };
  return { fetch, llamadas };
}

const esperar = (ms = 400) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const clic = (el) => act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
const botonQueDice = (texto) => [...document.body.querySelectorAll("button")].find((b) => b.textContent.trim() === texto);
const parte = (id) => document.body.querySelector(`[data-parte="${id}"]`);

/** Monta la hoja con el motor de mentira y espera la vista previa. */
async function hojaMontada(props, m = motor()) {
  globalThis.fetch = m.fetch;
  const contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  const raiz = createRoot(contenedor);
  const guardadas = [];
  await act(async () => {
    raiz.render(
      React.createElement(HojaDividirRenglon, {
        abierta: true,
        lineaId: LINEA,
        contexto: "Recepción #915 · Colombres",
        onCerrar() {},
        onGuardada: (d) => guardadas.push(d),
        ...props,
      })
    );
  });
  await esperar();
  return {
    m,
    guardadas,
    async desmontar() {
      await act(async () => raiz.unmount());
      document.body.innerHTML = "";
    },
  };
}

test("la hoja muestra lo que devuelve el motor para el #915: 3, 3 y 1 caja, $309.600 + $309.600 + $103.200, y el control en positivo", async () => {
  const h = await hojaMontada({ partesIniciales: conNombre(QUE_CIERRAN) });
  try {
    const papel = document.body.querySelector("[data-renglon-de-la-factura]");
    assert.match(papel.textContent, /SKYY SABORIZADOS/);
    assert.match(papel.textContent, /84 unidades × \$8\.600,00/);
    assert.match(papel.textContent, /\$722\.400,00/);

    const conversiones = QUE_CIERRAN.map((p) => parte(p.productoId).querySelector("[data-conversion]").textContent);
    const delMotor = D.vistaQueCierra.filas.map((f) => `= ${renglonesDeLaTarjeta(f).cantidad}`);
    assert.deepEqual(conversiones, delMotor, "la conversión es la de la tarjeta, sobre la fila del motor");
    assert.deepEqual(conversiones.map((t) => Number(t.match(/= (\d+)/)[1])), [3, 3, 1]);
    assert.ok(conversiones.every((t) => /x12/.test(t)), conversiones.join(" | "));

    const importes = QUE_CIERRAN.map((p) => parte(p.productoId).querySelector("[data-importe]").textContent);
    assert.deepEqual(importes, ["$309.600,00", "$309.600,00", "$103.200,00"]);

    assert.equal(document.body.querySelector('[data-control="Unidades"]').textContent, "84 de 84 ✓");
    assert.equal(document.body.querySelector('[data-control="Importe"]').textContent, "$722.400,00 de $722.400,00 ✓");
    assert.match(document.body.querySelector('[data-control="Unidades"]').className, /sunmi-text-success/);
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, false, "cierra: se puede guardar");
    // El % contra el ERP de Cosmic, con el color de la tarjeta: el ERP más barato que el papel.
    const cosmic = parte(QUE_CIERRAN[1].productoId);
    const erp = renglonesDeLaTarjeta(D.vistaQueCierra.filas[1]).erp;
    assert.ok(cosmic.textContent.includes(erp.texto), cosmic.textContent);
    assert.match(cosmic.innerHTML, new RegExp(erp.tono));
    assert.equal(erp.tono, "sunmi-text-danger");
  } finally {
    await h.desmontar();
  }
});

test("Guardar se apaga cuando no cierra —con el texto del motor y la parte tocada en peligro— y se prende cuando cierra", async () => {
  const h = await hojaMontada({ partesIniciales: conNombre(QUE_CIERRAN) });
  try {
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, false);
    const restar = parte(JUNGLE).querySelector(`[aria-label="Restar uno a Unidades de ${NOMBRES[JUNGLE]}"]`);
    await clic(restar);
    await clic(restar);
    // Mientras la vista previa no volvió, Guardar no se puede tocar: la vista vieja ya no vale.
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, true);
    await esperar();
    assert.equal(document.body.querySelector('[data-control="Unidades"]').textContent, "Faltan 2 (82 de 84)");
    assert.equal(document.body.querySelector('[data-control="Importe"]').textContent, "Faltan $17.200,00");
    assert.match(document.body.querySelector('[data-control="Importe"]').className, /sunmi-text-danger/);
    assert.ok(document.body.textContent.includes(D.vistaQueNoCierra.porque), "dice por qué, con la frase del motor");
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, true, "no cierra: no se puede guardar");
    assert.match(parte(JUNGLE).className, /sunmi-state-danger/, "la parte que lo hace no cerrar, en peligro");
    assert.doesNotMatch(parte(QUE_CIERRAN[0].productoId).className, /sunmi-state-danger/);
    assert.equal(parte(JUNGLE).querySelector("[data-importe]").textContent, "$86.000,00", "el importe sin repartir, del motor");

    const sumar = parte(JUNGLE).querySelector(`[aria-label="Sumar uno a Unidades de ${NOMBRES[JUNGLE]}"]`);
    await clic(sumar);
    await clic(sumar);
    await esperar();
    assert.equal(document.body.querySelector('[data-control="Unidades"]').textContent, "84 de 84 ✓");
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, false, "vuelve a cerrar: se puede guardar");
  } finally {
    await h.desmontar();
  }
});

test("Guardar llama al motor con las partes —sin soloVer, por la ruta del MCP— y avisa a la recepción", async () => {
  const h = await hojaMontada({ partesIniciales: conNombre(QUE_CIERRAN) });
  try {
    const previas = h.m.llamadas.length;
    assert.ok(h.m.llamadas.every((l) => l.cuerpo.soloVer === true), "antes de guardar, solo vistas previas");
    await clic(botonQueDice(TEXTO_GUARDAR_DIVISION));
    const guardar = h.m.llamadas.slice(previas);
    assert.equal(guardar.length, 1);
    assert.deepEqual(guardar[0], { url: RUTA_DIVIDIR_RENGLON, metodo: "POST", cuerpo: { lineaId: LINEA, partes: QUE_CIERRAN } });
    assert.equal(h.guardadas.length, 1, "la recepción se entera para recargar");
  } finally {
    await h.desmontar();
  }
});

test("al abrir sobre un renglón con producto, ese producto se lleva las unidades que dice el motor", async () => {
  const fila = D.filaDelRenglon;
  const h = await hojaMontada({ fila });
  try {
    const raspberry = parte(fila.productoBaseId);
    assert.ok(raspberry, "la primera parte es el producto que ya tenía el renglón");
    await esperar();
    assert.equal(raspberry.querySelector("input").value, String(D.vistaAlAbrir.renglonDelPapel.cantidadEnUnidades));
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, true, "con una sola parte el motor no deja guardar");
  } finally {
    await h.desmontar();
  }
});

test("el renglón de surtido ofrece «Dividir renglón» destacado; uno común, sin destacar; y en la hoja las variedades van primero", async () => {
  const llamadas = [];
  const lista = (filas) =>
    renderToStaticMarkup(
      React.createElement(ListaDeLaFactura, { sinPedidoPrevio: true, filas, comprobante: { id: 1, estado: "CARGADO" }, onDividir: (f) => llamadas.push(f) })
    );
  const conSurtido = lista([D.filaSurtido]);
  assert.match(conSurtido, new RegExp(`data-dividir="destacado"[^>]*>${TEXTO_DIVIDIR_RENGLON}<`));
  const comun = lista([D.filaDelRenglon]);
  assert.match(comun, new RegExp(`data-dividir="normal"[^>]*>${TEXTO_DIVIDIR_RENGLON}<`));
  // Sin pedido nacido de factura el motor no divide: la acción no se ofrece.
  const otroPedido = renderToStaticMarkup(
    React.createElement(ListaDeLaFactura, { sinPedidoPrevio: false, filas: [D.filaSurtido], comprobante: { id: 1 }, onDividir() {} })
  );
  assert.doesNotMatch(otroPedido, new RegExp(TEXTO_DIVIDIR_RENGLON));
  // Y Recibir mercadería lo dice antes de que el servidor lo frene.
  assert.equal(textoDeSurtidoSinDividir([D.filaSurtido]), "Antes de recibir, dividí «SKYY SABORIZADOS»: trae varios productos juntos.");
  assert.equal(textoDeSurtidoSinDividir(D.filasDivididas), null);

  const h = await hojaMontada({ fila: D.filaSurtido });
  try {
    assert.equal(document.body.querySelectorAll("[data-parte]").length, 0, "un surtido no es de ninguna variedad: empieza vacío");
    await clic(botonQueDice(TEXTO_AGREGAR_PRODUCTO));
    const html = document.body.innerHTML;
    const candidatos = [...document.body.querySelectorAll("[data-candidato]")].map((b) => b.textContent);
    assert.deepEqual(candidatos, D.filaSurtido.candidatos.map((c) => c.nombre));
    assert.ok(html.indexOf(ROTULO_CANDIDATOS) < html.indexOf("Buscar producto por nombre"), "las variedades, antes que el buscador");
    await clic(document.body.querySelector("[data-candidato]"));
    assert.ok(parte(D.filaSurtido.candidatos[0].productoBaseId), "elegida, es una parte");
  } finally {
    await h.desmontar();
  }
});

test("la recepción con el renglón dividido: el papel con «Dividido en 3 productos», Modificar abre con las partes y Deshacer llama a deshacer", async () => {
  const modificar = [];
  const deshacer = [];
  globalThis.fetch = motor().fetch;
  const contenedor = document.createElement("div");
  document.body.appendChild(contenedor);
  const raiz = createRoot(contenedor);
  await act(async () => {
    raiz.render(
      React.createElement(ListaDeLaFactura, {
        sinPedidoPrevio: true,
        filas: D.filasDivididas,
        comprobante: { id: 1, estado: "CARGADO" },
        onDividir() {},
        onModificarDivision: (lineaId, partes) => modificar.push({ lineaId, partes }),
        onDeshacerDivision: (lineaId) => deshacer.push(lineaId),
      })
    );
  });
  let partesDeModificar;
  try {
    const papeles = document.body.querySelectorAll("[data-renglon-de-la-factura]");
    assert.equal(papeles.length, 1, "el renglón del papel, una sola vez");
    assert.match(papeles[0].textContent, new RegExp(textoDividido(3)));
    assert.match(papeles[0].textContent, /84 unidades × \$8\.600,00/);
    const deDonde = [...document.body.querySelectorAll("[data-de-donde-sale]")].map((p) => p.textContent);
    assert.deepEqual(deDonde, ["De: SKYY SABORIZADOS (factura)", "De: SKYY SABORIZADOS (factura)", "De: SKYY SABORIZADOS (factura)"]);
    // Una parte no se vuelve a dividir: se modifica la división.
    assert.equal(botonQueDice(TEXTO_DIVIDIR_RENGLON), undefined);

    await clic(botonQueDice(TEXTO_MODIFICAR));
    assert.equal(modificar.length, 1);
    assert.equal(modificar[0].lineaId, LINEA);
    partesDeModificar = partesGuardadas(modificar[0].partes);
    assert.deepEqual(
      partesDeModificar.map(({ productoId, cantidad }) => ({ productoId, cantidad })),
      QUE_CIERRAN,
      "las partes guardadas: los mismos productos y unidades"
    );

    await clic(botonQueDice(TEXTO_DESHACER));
    assert.deepEqual(deshacer, [LINEA]);
    assert.deepEqual(pedidoDeDeshacer(LINEA), {
      url: RUTA_DIVIDIR_RENGLON,
      init: { method: "DELETE", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lineaId: LINEA }) },
    });
  } finally {
    await act(async () => raiz.unmount());
    document.body.innerHTML = "";
  }

  // Modificar abre la hoja con esas partes cargadas.
  const h = await hojaMontada({ partesIniciales: partesDeModificar });
  try {
    const valores = QUE_CIERRAN.map((p) => parte(p.productoId)?.querySelector("input")?.value);
    assert.deepEqual(valores, ["36", "36", "12"]);
    assert.equal(document.body.querySelector('[data-control="Unidades"]').textContent, "84 de 84 ✓");
  } finally {
    await h.desmontar();
  }
});

test("la página: Deshacer va por la ruta del motor y la recepción confirmada no tiene ninguna acción de dividir", () => {
  const pagina = readFileSync(new URL("../../app/modulos/compras-proveedor/[id]/page.jsx", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
  const desde = pagina.indexOf("const deshacerDivisionDelRenglon");
  assert.ok(desde > 0, "la página deshace con su propia función");
  const deshacer = pagina.slice(desde, pagina.indexOf("}, []);", desde));
  assert.match(deshacer, /pedidoDeDeshacer\(lineaId\)[\s\S]*?fetch\(url, init\)/);
  // Y la lista recibe esa función: sin esto el botón llama a nada.
  assert.match(pagina, /onDeshacerDivision=\{sinPapel \? null : deshacerDivisionDelRenglon\}/);
  assert.match(pagina, /onModificarDivision=\{sinPapel \? null : modificarDivision\}/);
  assert.match(pagina, /<HojaDividirRenglon[\s\S]*?partesIniciales=\{dividiendo\?\.partesIniciales/);
  // La hoja de dividir y sus acciones viven adentro de la recepción (ENVIADO);
  // con el pedido RECIBIDO se dibuja `PedidoRecibido`, que no las tiene.
  const recibido = renderToStaticMarkup(
    React.createElement(PedidoRecibido, {
      pedido: { id: 915, estado: "RECIBIDO", nacidoDeFactura: true, detalles: [], proveedor: { nombre: "Colombres" } },
      sinPedidoPrevio: true,
      filas: D.filasConfirmadas,
      comprobante: { id: 1, estado: "CARGADO" },
    })
  );
  for (const accion of [TEXTO_DIVIDIR_RENGLON, TEXTO_MODIFICAR, TEXTO_DESHACER]) {
    assert.doesNotMatch(recibido, new RegExp(`>${accion}<`), accion);
  }
});

test("la hoja no recalcula nada: con una respuesta del motor cambiada, dice lo que dice el motor", async () => {
  // Otros importes, otra conversión, otro control, y "se puede guardar" aunque
  // el control diga que no cierra. Ninguno es una cuenta que la hoja pudiera
  // hacer bien por su cuenta: si los dice, es porque los lee.
  const cambiada = structuredClone(D.vistaQueCierra);
  cambiada.partes = cambiada.partes.map((p, i) => ({ ...p, importe: [111.11, 222.22, 333.33][i] }));
  // Un factor que no es el de la ficha: la conversión tiene que seguirlo.
  cambiada.filas = cambiada.filas.map((f) => ({ ...f, factorPack: 6 }));
  cambiada.suma.control = { unidades: { cierra: false, texto: "lo dice el motor" }, importe: { cierra: true, texto: "también" } };
  cambiada.sePuedeGuardar = true;
  const h = await hojaMontada({ partesIniciales: conNombre(QUE_CIERRAN) }, motor({ vistas: { cierra: cambiada } }));
  try {
    const importes = QUE_CIERRAN.map((p) => parte(p.productoId).querySelector("[data-importe]").textContent);
    assert.deepEqual(importes, [111.11, 222.22, 333.33].map(formatearMoneda));
    const conversiones = QUE_CIERRAN.map((p) => parte(p.productoId).querySelector("[data-conversion]").textContent);
    assert.deepEqual(conversiones, cambiada.filas.map((f) => `= ${renglonesDeLaTarjeta(f).cantidad}`));
    assert.notDeepEqual(conversiones, D.vistaQueCierra.filas.map((f) => `= ${renglonesDeLaTarjeta(f).cantidad}`));
    assert.equal(document.body.querySelector('[data-control="Unidades"]').textContent, "lo dice el motor");
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, false, "Guardar sigue a `sePuedeGuardar`, no a una cuenta propia");
  } finally {
    await h.desmontar();
  }

  // Y al revés: las unidades cierran (84 de 84) pero el motor dice que no se
  // puede guardar. Una cuenta propia prendería Guardar; la hoja lo deja apagado.
  const rechazada = structuredClone(D.vistaQueCierra);
  rechazada.sePuedeGuardar = false;
  const h2 = await hojaMontada({ partesIniciales: conNombre(QUE_CIERRAN) }, motor({ vistas: { cierra: rechazada } }));
  try {
    assert.equal(botonQueDice(TEXTO_GUARDAR_DIVISION).disabled, true, "con 84 de 84 y `sePuedeGuardar` en false, Guardar sigue al motor");
  } finally {
    await h2.desmontar();
  }
});
