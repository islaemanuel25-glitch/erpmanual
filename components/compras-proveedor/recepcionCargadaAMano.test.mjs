// UNA RECEPCIÓN CARGADA A MANO MUESTRA LO QUE ENTRÓ (2027-01-01).
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/recepcionCargadaAMano.test.mjs
//
// «Llegó algo sin pedido», se sube la foto, el lector no la puede leer y se
// carga a mano. Entraba bien y Pedido recibido decía "abajo está lo que entró,
// a tus precios" sin nada abajo: suponía que todo lo de una compra nacida de la
// factura salió del papel.
//
// La conciliación sale de la cadena real: `aplanarDetalles` → `filasDeConciliacion`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { formatearMoneda } from "@/lib/moneda";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/", pretendToBeVisual: true });
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
for (const clave of ["window", "document", "HTMLElement", "Node", "Event", "MouseEvent", "navigator", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const pedidas = [];
globalThis.fetch = async (url) => {
  pedidas.push(String(url));
  return { ok: true, json: async () => ({ ok: true, giroElegido: 0 }) };
};
const React = (await import("react")).default;
const { act } = React;
const { createRoot } = await import("react-dom/client");
const { default: PedidoRecibido } = await import("./PedidoRecibido.jsx");

const QUESO = { id: 901, nombre: "QUESO CREMOSO", factor_pack: null, precio_costo: 5000, unidad_medida: "kg", modoVentaDeposito: "PESO", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: null, pesoEsFijo: false, pesoPromedioKg: null };
const GASEOSA = { id: 902, nombre: "GASEOSA COLA", factor_pack: 6, precio_costo: 13950, unidad_medida: "pack", modoVentaDeposito: null, modoCompraProveedor: "BULTO", pesoReferenciaKg: null, pesoEsFijo: false, pesoPromedioKg: null };
/** Las dos líneas de una compra cargada a mano, como quedan al recibirla. */
const linea = (id, base, unidad, resto) => ({
  id, cantidad: resto.cantidadRecibida, unidad, precioCosto: base.precio_costo, unidadesSueltas: null, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null,
  llegoSinPapel: null, productoLocalId: id + 1000, producto: { id: id + 1000, baseId: base.id, base }, ...resto,
});
const AMANO = [
  linea(1, QUESO, "UNIDAD", { cantidadRecibida: 2.5, unidadesFisicas: 2.5 }),
  linea(2, GASEOSA, "BULTO", { cantidadRecibida: 4, unidadesFisicas: 24 }),
];
const papel = (id, resto = {}) => ({ id, estado: "PENDIENTE_LECTURA", tipo: null, puntoVenta: null, numero: null, imagenBorradaEn: null, archivos: [{ orden: 1 }], lineas: [], ...resto });
const renglonLeido = (id, det) => ({
  id, textoCrudo: "GASEOSA", cantidad: 4, subtotalImpreso: 55800, productoLocalId: det.productoLocalId, pedidoDetalleId: det.id, pedidoDetalle: aplanarDetalles([det], { recibido: true })[0],
  precio: { precioAEscribir: 13950 }, unidad: { escala: "PEDIDO" },
});
const conciliar = (comprobantes, lineas = AMANO) =>
  filasDeConciliacion({ comprobantes, detalles: aplanarDetalles(lineas, { recibido: true }), nacidoDeFactura: true });

const PEDIDO = { id: 77, estado: "RECIBIDO", nacidoDeFactura: true, fechaRecibido: "2026-12-31T13:40:00.000Z", proveedor: { nombre: "Mauro" }, detalles: [] };

/** La pantalla montada como la monta la página, en los dos tamaños. */
async function enLosDos(conciliacion, mirar, props = {}) {
  for (const enEscritorio of [false, true]) {
    const lugar = document.createElement("div");
    document.body.replaceChildren(lugar);
    const raiz = createRoot(lugar);
    const filas = conciliacion.grupos.flatMap((g) => g.filas);
    await act(async () =>
      raiz.render(
        React.createElement(PedidoRecibido, {
          // `sinPedidoPrevio` la pasaba la página: con ella se escondía lo que entró.
          pedido: PEDIDO, conciliacion, filas, sinComprobante: conciliacion.sinComprobante, enEscritorio, sinPedidoPrevio: true,
          comprobante: conciliacion.grupos.find((g) => g.filas.length)?.comprobante ?? null, ...props,
        })
      )
    );
    const texto = () => document.body.textContent.replace(/\s+/g, " ");
    const enlaces = () => [...lugar.querySelectorAll("button")].map((b) => b.textContent.trim()).filter((t) => t.startsWith("Ver la foto"));
    const tocar = (t) => act(async () => [...lugar.querySelectorAll("button")].find((b) => b.textContent.trim() === t).click());
    try {
      await mirar({ texto, enlaces, tocar, donde: enEscritorio ? "compu" : "celular" });
    } finally {
      await act(async () => raiz.unmount());
    }
  }
}

const seVenLosDos = ({ texto, donde }) => {
  const t = texto();
  for (const esperado of ["Entró esto", "QUESO CREMOSO", "2,5 kg", formatearMoneda(12500), "GASEOSA COLA", "4 bultos de 6", formatearMoneda(55800), "abajo está lo que entró, a tus precios."]) {
    assert.ok(t.includes(esperado), `${donde}: falta «${esperado}» en ${t}`);
  }
};

test("con la foto sin leer, se ven los dos productos con cantidad e importe", () =>
  enLosDos(conciliar([papel(5)]), (p) => {
    seVenLosDos(p);
    assert.ok(p.texto().includes("todavía no se leyó"));
  }));

test("y sin ningún comprobante, lo mismo", () =>
  enLosDos(conciliar([]), (p) => {
    seVenLosDos(p);
    assert.ok(p.texto().includes("sin ningún papel del proveedor"));
    assert.deepEqual(p.enlaces(), []);
  }));

test("el precio al lado: «el bulto» con sueltas, «cada uno» con bultos justos, «el kilo» en lo que se pesa", async () => {
  for (const [contado, cantidad, precio, total] of [
    [{ cantidadRecibida: 0, unidadesSueltas: 5, unidadesFisicas: 5 }, "5 unidades", "$13.950,00 el bulto", 11625],
    [{ cantidadRecibida: 2, unidadesSueltas: 3, unidadesFisicas: 15 }, "2 bultos de 6 y 3 unidades", "$13.950,00 el bulto", 34875],
    [{ cantidadRecibida: 2, unidadesSueltas: null, unidadesFisicas: 12 }, "2 bultos de 6", "$13.950,00 cada uno", 27900],
  ]) {
    await enLosDos(conciliar([], [AMANO[0], { ...AMANO[1], ...contado }]), ({ texto, donde }) => {
      const t = texto().replace(/\$ /g, "$");
      for (const esperado of [cantidad, precio, formatearMoneda(total).replace(/\s/g, ""), "$5.000,00 el kilo"]) assert.ok(t.includes(esperado), `${donde}: falta «${esperado}» en ${t}`);
    });
  }
});

test("el total de la deuda es «Total factura» solo con un papel leído", async () => {
  const cuentaPorPagar = { id: 3, total: 68300, pagado: 0, saldo: 68300, rotuloEstado: "Pendiente" };
  const leido = papel(5, { estado: "LEIDO", lineas: [renglonLeido(50, AMANO[1])] });
  for (const [papeles, rotulo] of [[[], "Total"], [[papel(5)], "Total"], [[leido], "Total factura"], [[leido, papel(6)], "Total factura"]]) {
    await enLosDos(conciliar(papeles), ({ texto, donde }) =>
      assert.equal(/Pendiente(Total(?: factura)?)\s*\$/.exec(texto())?.[1], rotulo, `${donde}: ${texto()}`), { cuentaPorPagar });
  }
});

test("si no entró nada, el cartel no promete lo de abajo", async () => {
  for (const papeles of [[papel(5)], []]) {
    await enLosDos(conciliar(papeles, []), (p) => assert.ok(!p.texto().includes("abajo está"), p.texto()));
  }
});

test("«Ver la foto» abre el visor con ese papel", () =>
  enLosDos(conciliar([papel(5)]), async ({ enlaces, tocar, texto }) => {
    assert.deepEqual(enlaces(), ["Ver la foto"]);
    assert.ok(!texto().includes("El papelAbriendo") && !texto().includes("Girar"));
    pedidas.length = 0;
    await tocar("Ver la foto");
    assert.ok(texto().includes("Girar"), texto());
    assert.ok(pedidas.some((u) => u.includes("/comprobantes/foto/5?orden=1")), pedidas.join(" "));
  }));

test("con varias fotos, una por foto y con el nombre de Comprobantes: la última subida es la Factura 1", () =>
  enLosDos(conciliar([papel(5, { archivos: [{ orden: 1 }, { orden: 2 }] }), papel(6)]), async ({ enlaces, tocar }) => {
    assert.deepEqual(enlaces(), ["Ver la foto · Factura 1", "Ver la foto · Factura 2, hoja 1", "Ver la foto · Factura 2, hoja 2"]);
    pedidas.length = 0;
    await tocar("Ver la foto · Factura 2, hoja 2");
    assert.ok(pedidas.some((u) => u.includes("/comprobantes/foto/5?orden=2")), pedidas.join(" "));
  }));

test("una foto vencida no se ofrece", () =>
  enLosDos(conciliar([papel(5, { imagenBorradaEn: new Date() })]), ({ enlaces }) => assert.deepEqual(enlaces(), [])));

test("CON EL PAPEL LEÍDO: sin enlace, y lo agregado a mano se ve aparte solo si entró", async () => {
  const leido = [papel(5, { estado: "LEIDO", lineas: [renglonLeido(50, AMANO[1])] })];
  // Lo que no entró queda en cero: no se muestra.
  await enLosDos(conciliar(leido, [{ ...AMANO[0], cantidadRecibida: 0, unidadesFisicas: 0 }, AMANO[1]]), ({ texto, enlaces }) => {
    assert.ok(texto().includes("GASEOSA COLA") && !texto().includes("QUESO CREMOSO"), texto());
    assert.ok(!texto().includes("sin papel"), texto());
    assert.deepEqual(enlaces(), []);
  });
  // El que se marcó «Llegó sin papel» y se recibió, sí.
  await enLosDos(conciliar(leido, [{ ...AMANO[0], llegoSinPapel: true }, AMANO[1]]), ({ texto }) => {
    for (const esperado of ["Este entró sin papel", "QUESO CREMOSO", "2,5 kg", formatearMoneda(12500)]) assert.ok(texto().includes(esperado), texto());
  });
});

test("ANULADA: nada de esto", () =>
  enLosDos(
    conciliar([papel(5)]),
    ({ texto, enlaces }) => {
      assert.ok(!texto().includes("QUESO CREMOSO") && !texto().includes("todavía no se leyó"), texto());
      assert.deepEqual(enlaces(), []);
    },
    { anulacion: { en: "2026-12-31T20:00:00.000Z", porNombre: "Pablo", motivo: "error" } }
  ));
