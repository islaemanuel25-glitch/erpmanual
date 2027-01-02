// EL PEDIDO CONFIRMADO Y EL ANULADO DICEN QUÉ SE PIDIÓ.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pedidoConfirmado.test.mjs
//
// La pantalla decía "Detalle (8 productos)" y no listaba ninguno. Monta la
// página real en los dos anchos con el pedido del dibujo (#64 de Dyssa). Los
// detalles tienen la forma de `app/api/compras-proveedor/obtener/route.js`: los
// decimales de Prisma viajan como texto.

import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

import { boton, botones, desmontarPagina, montarPagina, textoDe, tocar, visto } from "../../scripts/test/montarPagina.mjs";

const { default: Pedido } = await import("@/app/modulos/compras-proveedor/[id]/page.jsx");
const { estimadoAlPedir } = await import("@/lib/compras-proveedor/estimadoAlPedir.js");

const ANCHOS = [1366, 360];
const LISTAR = "/api/compras-proveedor/comprobantes/listar";

let proximo = 1;
function linea(nombre, cantidad, unidad, precioCosto, ficha = {}, extra = {}) {
  const id = proximo++;
  const base = {
    id, nombre, sku: null, codigo_barra: null, unidad_medida: "unidad", factor_pack: 1, modo_pedido: null,
    precio_costo: String(precioCosto), precio_venta: "0", modoCompraProveedor: null, pesoReferenciaKg: null,
    pesoEsFijo: false, modoVentaDeposito: null, pesoPromedioKg: null, ...ficha,
  };
  return { id, productoId: id, cantidad: String(cantidad), unidad, precioCosto: String(precioCosto), createdAt: "2026-06-05T12:00:00.000Z", producto: { id, base }, ...extra };
}
const FIAMBRE = { unidad_medida: "kg", modoCompraProveedor: "UNIDAD" };

const DEL_DIBUJO = [
  linea("PREFERIDO PAN RALLADO 500G", 20, "BULTO", 1600, { factor_pack: 20 }),
  linea("LUCCHETI PAN RALLADO 500G", 20, "BULTO", 1000, { factor_pack: 20 }),
  linea("FERNET 1882 LATA", 2, "BULTO", 39900, { factor_pack: 24 }),
  linea("DR LEMON MOJITO LATA", 3, "BULTO", 45600, { factor_pack: 24 }),
  linea("ELITE PAÑUELOS X6paq", 35, "BULTO", 1600, { factor_pack: 6 }),
  // Sin pack la línea dice BULTO igual, y son unidades.
  linea("GAONA RECREO 300G", 3, "BULTO", 15600),
  linea("PRONTO LATA ROJO", 2, "BULTO", 45200, { factor_pack: 24 }),
  linea("EXQUISITA BIZCOCHUELO VAINILLA", 12, "BULTO", 2450),
];

function pedido(detalles = DEL_DIBUJO, extra = {}) {
  const p = {
    id: 64, estado: "CONFIRMADO", notas: null, proveedorId: 5, nacidoDeFactura: false,
    proveedor: { id: 5, nombre: "Dyssa", telefono: null, email: null, direccion: null }, deposito: { id: 1, nombre: "depo" },
    createdAt: "2026-06-05T15:00:00.000Z", fechaConfirmado: "2026-06-08T15:00:00.000Z", fechaEnviado: null,
    fechaRecibido: null, fechaAnulado: null, recepcionAnuladaEn: null, detalles, ...extra,
  };
  return { ...p, totalEstimado: estimadoAlPedir(p) };
}
const DEPO = { id: 1, nombre: "depo", es_deposito: true };

async function montar(px, item, { ubicacionDuena = DEPO, rutas = {}, permisos } = {}) {
  await montarPagina(Pedido, {
    px,
    permisos,
    url: "/modulos/compras-proveedor/64",
    rutas: {
      "/api/compras-proveedor/obtener": { ok: true, item, ubicacionDuena, anulacionDeLaRecepcion: null, cuentaPorPagar: null, pagoParcial: false },
      [LISTAR]: { ok: true, items: [], cobertura: null, cuota: null },
      ...rutas,
    },
  });
}
afterEach(desmontarPagina);

const pantalla = () => document.querySelector("[data-pedido-confirmado]");
/** `[producto, pediste, costo, total]` de cada renglón, dicho igual en los dos anchos. */
function renglones() {
  const filas = [...document.querySelectorAll("tbody tr")];
  if (filas.length) return filas.map((f) => [...f.children].map(textoDe));
  return [...document.querySelectorAll("[data-renglon]")].map((r) => {
    const [nombre, cuenta] = [...r.children[0].children].map(textoDe);
    return [nombre, ...cuenta.split(" · "), textoDe(r.children[1])];
  });
}
const importe = (t) => Number(t.replace(/[$.\s]/g, "").replace(",", "."));
function totalEstimado() {
  const rotulo = [...pantalla().querySelectorAll("td, span")].find((e) => textoDe(e) === "Total estimado");
  return rotulo ? textoDe(rotulo.parentElement.lastElementChild) : null;
}
const pildora = (t) => [...pantalla().querySelectorAll("span")].find((s) => !s.children.length && textoDe(s) === t);
const datos = () => Object.fromEntries([...pantalla().querySelectorAll("dt")].map((dt) => [textoDe(dt), textoDe(dt.nextElementSibling)]));

for (const px of ANCHOS) {
  test(`${px} px · el pedido del dibujo: ocho renglones, cada uno con lo suyo, y la suma da el total`, async () => {
    const item = pedido();
    await montar(px, item);
    assert.deepEqual(renglones(), [
      ["PREFERIDO PAN RALLADO 500G", "20 bultos de 20", "$1.600,00 el bulto", "$32.000,00"],
      ["LUCCHETI PAN RALLADO 500G", "20 bultos de 20", "$1.000,00 el bulto", "$20.000,00"],
      ["FERNET 1882 LATA", "2 bultos de 24", "$39.900,00 el bulto", "$79.800,00"],
      ["DR LEMON MOJITO LATA", "3 bultos de 24", "$45.600,00 el bulto", "$136.800,00"],
      ["ELITE PAÑUELOS X6paq", "35 bultos de 6", "$1.600,00 el bulto", "$56.000,00"],
      ["GAONA RECREO 300G", "3 unidades", "$15.600,00 la unidad", "$46.800,00"],
      ["PRONTO LATA ROJO", "2 bultos de 24", "$45.200,00 el bulto", "$90.400,00"],
      ["EXQUISITA BIZCOCHUELO VAINILLA", "12 unidades", "$2.450,00 la unidad", "$29.400,00"],
    ]);
    assert.equal(totalEstimado(), "$491.200,00");
    assert.equal(renglones().reduce((a, r) => a + importe(r[3]), 0), item.totalEstimado);
    assert.ok(textoDe(pantalla()).includes("Detalle · 8 productos"));
  });

  test(`${px} px · los ocho datos, sin hora, y el estado en ámbar`, async () => {
    await montar(px, pedido());
    assert.deepEqual(datos(), {
      Proveedor: "Dyssa", Depósito: "depo", Creado: "05/06/2026", Confirmado: "08/06/2026",
      Enviado: "-", Recibido: "-", Anulado: "-", Notas: "-",
    });
    assert.match(pildora("Confirmado").className, /sunmi-badge-accent/);
  });

  test(`${px} px · los botones del confirmado, y Volver a Pedidos pendientes`, async () => {
    await montar(px, pedido());
    const esperados = px >= 768
      ? ["Anular pedido", "Volver", "Marcar como enviado", "PDF para el proveedor", "Copiar", "Descargar prefactura", "Copiar"]
      : ["Marcar como enviado", "PDF para el proveedor", "Copiar para el proveedor", "Descargar prefactura", "Copiar prefactura", "Anular pedido"];
    assert.deepEqual(botones(pantalla()), esperados);
    assert.equal(visto.titulo, px >= 768 ? "Pedido confirmado" : "Pedido #64");
    boton("Volver").click();
    assert.deepEqual(visto.empujadas, ["/modulos/compras-proveedor/pendientes"]);
  });

  test(`${px} px · los cuatro de los papeles van rellenos, del color de Volver`, async () => {
    await montar(px, pedido());
    const color = (b) => b.className.split(/\s+/).filter((c) => /^sunmi-btn-(?!parte|base)/.test(c));
    assert.deepEqual(color(boton("Volver")), ["sunmi-btn-slate"]);
    const papeles = [...pantalla().querySelectorAll("button")].filter((b) => /^(PDF|Copiar|Descargar)/.test(textoDe(b)));
    assert.equal(papeles.length, 4);
    for (const b of papeles) {
      assert.deepEqual(color(b), ["sunmi-btn-slate"], textoDe(b));
      assert.ok(!/(^|\s)border(\s|$)/.test(b.className), `${textoDe(b)} sigue con contorno`);
    }
  });

  test(`${px} px · cómo se dice cada naturaleza, y lo que no se sabe va en raya`, async () => {
    const detalles = [
      linea("SALAME", 3, "UNIDAD", 8000, { ...FIAMBRE, pesoReferenciaKg: "4" }),
      linea("BONDIOLA", 3, "UNIDAD", 9000, FIAMBRE),
      linea("QUESO POR KILO", 12.5, "UNIDAD", 100, { unidad_medida: "kg" }),
      linea("GASEOSA SUELTA", 6, "UNIDAD", 500, { factor_pack: 12 }),
      linea("SIN COSTO", 2, "BULTO", 0, { factor_pack: 12 }),
      linea("UN BULTO", 1, "BULTO", 10, { factor_pack: 12 }),
      linea("UNA UNIDAD", 1, "BULTO", 10),
      linea("UNA PIEZA", 1, "UNIDAD", 100, { ...FIAMBRE, pesoPromedioKg: "3.5" }),
    ];
    const item = pedido(detalles);
    await montar(px, item);
    assert.deepEqual(renglones(), [
      ["SALAME", "3 piezas (12 kg)", "$8.000,00 el kilo", "$96.000,00"],
      ["BONDIOLA", "3 piezas", "$9.000,00 el kilo", "—"],
      ["QUESO POR KILO", "12,5 kg", "$100,00 el kilo", "$1.250,00"],
      ["GASEOSA SUELTA", "6 unidades", "$500,00 la unidad", "$3.000,00"],
      ["SIN COSTO", "2 bultos de 12", "—", "—"],
      ["UN BULTO", "1 bulto de 12", "$10,00 el bulto", "$10,00"],
      ["UNA UNIDAD", "1 unidad", "$10,00 la unidad", "$10,00"],
      ["UNA PIEZA", "1 pieza (3,5 kg)", "$100,00 el kilo", "$350,00"],
    ]);
    assert.equal(totalEstimado(), "$100.620,00");
    assert.equal(item.totalEstimado, 100620);
  });

  test(`${px} px · ninguno con costo: el total es una raya y no $0,00`, async () => {
    await montar(px, pedido([linea("SIN COSTO", 2, "BULTO", 0)]));
    assert.equal(totalEstimado(), "—");
    assert.ok(!textoDe(pantalla()).includes("$0,00"));
    assert.ok(textoDe(pantalla()).includes("Detalle · 1 producto"));
  });

  test(`${px} px · sin productos lo dice, sin lista ni total`, async () => {
    await montar(px, pedido([]));
    assert.ok(textoDe(pantalla()).includes("Este pedido no tiene productos."));
    assert.equal(renglones().length, 0);
    assert.equal(totalEstimado(), null);
  });

  test(`${px} px · la compra de un local dice «Local» y su nombre`, async () => {
    await montar(px, pedido(), { ubicacionDuena: { id: 7, nombre: "Kiosco Norte", es_deposito: false } });
    assert.equal(datos().Local, "Kiosco Norte");
    assert.ok(!("Depósito" in datos()));
  });

  for (const nacidoDeFactura of [false, true]) {
    test(`${px} px · anulado${nacidoDeFactura ? ", nacido de una factura" : ""}: sus productos, la fecha en rojo y solo Volver, al Historial`, async () => {
      // En el nacido de factura la cantidad que puso el papel ya son kilos.
      const detalles = nacidoDeFactura
        ? [linea("QUESO", 41, "UNIDAD", 6000, { ...FIAMBRE, pesoReferenciaKg: "4" }, { cantidadEnKilos: true })]
        : DEL_DIBUJO;
      await montar(px, { ...pedido(detalles, { estado: "ANULADO", fechaAnulado: "2026-06-09T15:00:00.000Z", nacidoDeFactura }) });
      if (nacidoDeFactura) assert.deepEqual(renglones(), [["QUESO", "41 kg", "$6.000,00 el kilo", "$246.000,00"]]);
      else assert.equal(renglones().length, 8);
      assert.deepEqual(botones(pantalla()), px >= 768 ? ["Volver"] : []);
      const anulado = [...pantalla().querySelectorAll("dt")].find((dt) => textoDe(dt) === "Anulado").nextElementSibling;
      assert.equal(textoDe(anulado), "09/06/2026");
      assert.match(anulado.className, /sunmi-text-danger/);
      assert.match(pildora("Anulado").className, /sunmi-badge-danger/);
      assert.equal(visto.titulo, px >= 768 ? "Pedido anulado" : "Pedido #64");
      boton("Volver").click();
      assert.deepEqual(visto.empujadas, ["/modulos/compras-proveedor/historial"]);
    });
  }

  test(`${px} px · los comprobantes, debajo del detalle y solo si hay alguno`, async () => {
    await montar(px, pedido());
    assert.ok(!/Comprobantes|Factura 1|facturas/.test(textoDe(pantalla())), "dibujó el panel vacío");
    await desmontarPagina();
    const papel = {
      id: 155, estado: "ANULADO", tipo: "A", puntoVenta: 1, numero: 20, totalLeido: "188400", createdAt: "2026-06-05T13:05:09.000Z",
      leidoEn: "2026-06-05T13:06:00.000Z", imagenBorradaEn: null, proveedor: { id: 5, nombre: "Dyssa" }, fotos: 1,
      archivos: [{ id: 1, orden: 1 }], _count: { lineas: 2 }, leyendo: false, lineasVinculadas: 1, productosDelPapel: 2, conProducto: 1, renglonesDelPapel: 2,
    };
    await montar(px, pedido(), { rutas: { [LISTAR]: { ok: true, items: [papel], cobertura: null, cuota: null } } });
    const t = textoDe(pantalla());
    assert.ok(t.indexOf("Factura 1") > t.indexOf("Total estimado"), "no está, o no va debajo del detalle");
  });
}

// ── LOS BOTONES ───────────────────────────────────────────────────────────

const ENVIAR = "/api/compras-proveedor/marcar-enviado/64";
const ANULAR = "/api/compras-proveedor/anular/64";
const todo = () => textoDe(document.body);
const veces = (ruta) => visto.pedidas.filter((p) => p.ruta === ruta).length;
// Ninguno de estos caminos pasa por las ventanas del navegador.
globalThis.confirm = window.confirm = () => assert.fail("abrió el confirm() del navegador");
globalThis.alert = window.alert = () => assert.fail("abrió el alert() del navegador");

/** La ventana de confirmar tiene el mismo texto en el botón que la pantalla: es el último. */
const ultimo = (t) => [...document.querySelectorAll("button")].filter((b) => textoDe(b) === t).at(-1);

for (const px of ANCHOS) {
  test(`${px} px · sin compras.crear no están «Marcar como enviado» ni «Anular pedido», y el resto sí`, async () => {
    await montar(px, pedido(), { permisos: ["compras.ver"] });
    assert.ok(!boton("Marcar como enviado") && !boton("Anular pedido"));
    assert.ok(boton("PDF para el proveedor") && boton("Descargar prefactura"));
    await desmontarPagina();
    await montar(px, pedido(), { permisos: ["compras.ver", "compras.crear"] });
    assert.ok(boton("Marcar como enviado") && boton("Anular pedido"));
  });

  test(`${px} px · enviar: la ventana dice qué pasa, el rechazo se ve ahí, y al salir bien se va`, async () => {
    let respuesta = { ok: false, error: "No se puede marcar como enviado un pedido en estado ANULADO" };
    await montar(px, pedido(), { rutas: { [ENVIAR]: () => respuesta } });
    await tocar(boton("Marcar como enviado"));
    assert.ok(todo().includes("¿Marcar como enviado?"));
    assert.ok(todo().includes("El pedido #64 de Dyssa pasa a Recibir mercadería."));
    assert.ok(todo().includes("No le manda nada al proveedor: para eso están el PDF y Copiar."));
    assert.equal(veces(ENVIAR), 0, "mandó sin confirmar");
    await tocar(ultimo("Marcar como enviado"));
    assert.equal(document.querySelector("[role=alert]")?.textContent, respuesta.error);
    assert.ok(todo().includes("¿Marcar como enviado?"), "se cerró la ventana con el motivo");
    assert.deepEqual(visto.empujadas, []);

    respuesta = new Error("sin red");
    const conError = globalThis.fetch;
    globalThis.fetch = async (u, o) => (String(u).includes("marcar-enviado") ? Promise.reject(respuesta) : conError(u, o));
    await tocar(ultimo("Marcar como enviado"));
    assert.match(document.querySelector("[role=alert]")?.textContent ?? "", /Se cortó la conexión/);
    globalThis.fetch = conError;

    respuesta = { ok: true, item: {} };
    await tocar(ultimo("Marcar como enviado"));
    assert.deepEqual(visto.empujadas, ["/modulos/compras-proveedor"]);
    assert.equal(boton("Marcando…")?.disabled, true, "mientras se va se puede volver a apretar");
  });

  test(`${px} px · mientras trabaja no se aprieta dos veces`, async () => {
    for (const [abrir, ruta, si, haciendo] of [
      ["Marcar como enviado", ENVIAR, "Marcar como enviado", "Marcando…"],
      ["Anular pedido", ANULAR, "Sí, anularlo", "Anulando…"],
    ]) {
      await montar(px, pedido(), { rutas: { [ruta]: () => new Promise(() => {}) } });
      await tocar(boton(abrir));
      await tocar(ultimo(si));
      assert.equal(boton(haciendo)?.disabled, true);
      await tocar(boton(haciendo));
      assert.equal(veces(ruta), 1);
      await desmontarPagina();
    }
  });

  test(`${px} px · anular: no habla de Recibir mercadería, el rechazo se ve ahí, y se queda en «Anulado»`, async () => {
    let anulado = false;
    let respuesta = { ok: false, error: "Este pedido tiene un pago registrado al proveedor." };
    const obtener = () => ({
      ok: true, ubicacionDuena: DEPO, anulacionDeLaRecepcion: null, cuentaPorPagar: null, pagoParcial: false,
      item: pedido(DEL_DIBUJO, anulado ? { estado: "ANULADO", fechaAnulado: "2026-06-09T15:00:00.000Z" } : {}),
    });
    await montar(px, null, { rutas: { "/api/compras-proveedor/obtener": obtener, [ANULAR]: () => respuesta } });
    await tocar(boton("Anular pedido"));
    assert.ok(todo().includes("Vas a anular el pedido #64 de Dyssa. Tiene 8 productos. No se borra nada: queda anulado."));
    assert.ok(!todo().includes("Recibir mercadería"));
    await tocar(boton("Sí, anularlo"));
    assert.ok(todo().includes(respuesta.error) && boton("Sí, anularlo"), "el motivo no quedó a la vista en la ventana");
    respuesta = { ok: true, item: {} };
    anulado = true;
    await tocar(boton("Sí, anularlo"));
    assert.ok(!todo().includes("¿Anular este pedido?"));
    assert.match(pildora("Anulado").className, /sunmi-badge-danger/);
    assert.equal(datos().Anulado, "09/06/2026");
    assert.deepEqual(visto.empujadas, []);
  });

  test(`${px} px · copiar avisa, y si no se pudo lo dice`, async () => {
    const copiados = [];
    let anda = true;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (t) => { if (!anda) throw new Error("bloqueado"); copiados.push(t); } },
    });
    await montar(px, pedido());
    const deLos = (t) => [...document.querySelectorAll("button")].filter((b) => textoDe(b) === t);
    const [proveedor, prefactura] = px >= 768 ? deLos("Copiar") : [boton("Copiar para el proveedor"), boton("Copiar prefactura")];
    await tocar(proveedor);
    assert.ok(todo().includes("Pedido copiado, sin precios."));
    assert.ok(!copiados[0].includes("$"));
    await tocar(prefactura);
    assert.ok(todo().includes("Prefactura copiada, con tus costos."));
    assert.ok(copiados[1].includes("$491.200,00"));
    anda = false;
    await tocar(proveedor);
    assert.ok(todo().includes("No se pudo copiar."));
  });
}

test("los nombres largos bajan de renglón y los importes no se cortan", async () => {
  await montar(360, pedido([linea("X".repeat(60), 20, "BULTO", 9999999.99, { factor_pack: 20 })], { proveedor: { id: 5, nombre: "P".repeat(50) } }));
  const r = document.querySelector("[data-renglon]");
  assert.match(r.children[0].className, /min-w-0/);
  for (const e of r.children[0].children) assert.match(e.className, /break-words/);
  assert.match(pantalla().querySelector("h2").className, /min-w-0.*break-words/);
  assert.ok(!pantalla().innerHTML.includes("truncate"));
});
