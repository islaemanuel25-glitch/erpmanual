// Candados del rediseño del celular de Reportes de ventas (Figma
// uKqV9nKnR7pfzNfi6wTWbx, frames 160:448, 165:448, 170:448 y 183:454;
// 2026-12-02).
//
// Monta la página REAL en jsdom, en ancho de celular (360) y en computadora
// (1366). El servidor es simulado y las respuestas tienen la forma que arman
// las rutas: `general` con el resumen en texto de dos decimales y el desglose y
// los productos en números (`resumirVentas`, `desglosarPorMedio`, el mapa de
// productos), `listado` con `estado` "cobrado" | "fiado" y `paginacion`.
//
// Afirma, en el celular:
//   - las seis tarjetas del resumen, con su signo y su explicación;
//   - el desglose como una tarjeta por forma de pago, sin tabla;
//   - la hora destacada en cada venta, en hora argentina;
//   - los chips de forma de pago, que filtran SOLO la lista y se conservan al
//     volver de una venta;
//   - el paginado del kit en vez de los dos botones;
//   - los productos en renglones, sin tabla, con los cortes de margen de hoy;
//   - el selector de productos (más vendidos, menos margen, más margen), con
//     la regla de una sola venta, el recargo y la comisión en el renglón, y el
//     chip conservado al volver de una venta.
// Y en la computadora, que todo eso NO aparece y sigue lo de siempre.
//
//   node --import ./scripts/alias-loader.mjs --test components/reportes-ventas/celularRediseno.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/modulos/reportes-ventas", pretendToBeVisual: true });
for (const clave of ["window", "document", "HTMLElement", "HTMLInputElement", "Node", "Event", "MouseEvent", "KeyboardEvent", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "localStorage", "sessionStorage", "MutationObserver"]) {
  Object.defineProperty(globalThis, clave, { value: clave === "window" ? dom.window : dom.window[clave], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true, writable: true });
let ancho = 360;
dom.window.matchMedia = (q) => {
  const px = /min-width:\s*(\d+)px/.exec(String(q));
  return { get matches() { return px ? ancho >= Number(px[1]) : false; }, media: q, addEventListener() {}, removeEventListener() {} };
};
globalThis.matchMedia = dom.window.matchMedia;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const React = (await import("react")).default;
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { default: Pagina } = await import("@/app/modulos/reportes-ventas/page.jsx");
const { UserProvider } = await import("@/app/context/UserContext.jsx");
const { SearchParamsContext, PathParamsContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime.js");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime.js");
const { buildVolverUrl } = await import("@/lib/reportes-ventas/returnParams.js");
const { horaAR, fechaCortaAR } = await import("@/lib/fechas/formatearFechaHora.js");
const { rentabilidadPorProducto, listasDeProductos, ORDEN_PRODUCTOS } = await import("@/lib/reportes-ventas/rentabilidadProductos.js");
const { explicarPerdidas } = await import("@/lib/reportes-ventas/porQuePerdio.js");

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const asentar = async (veces = 20) => {
  for (let i = 0; i < veces; i++) await act(async () => { await esperar(15); });
};

const ME = { ok: true, user: { id: 1, nombre: "Admin", email: "a@a", rolId: 1, rolNombre: "ADMIN", permisos: ["*"] } };
const CONTEXTO = { ok: true, localId: 2, nombre: "Local 1", esDeposito: false, grupoId: 1 };
const venta = (id, extra = {}) => ({
  id, numero: 46880 + id, fecha: "2026-12-02T20:05:00.000Z", total: "9200.00", formaPago: "mercadopago", estado: "cobrado",
  cliente: null, vendedor: { id: 1, nombre: "Casiano casas" }, local: { id: 2, nombre: "Minimarket casiano" },
  items: 4, corregida: false, version: 0, anulada: false, ...extra,
});
const GENERAL = {
  ok: true,
  resumen: { cantidadVentas: 1374, totalBruto: "7341200.00", totalDescuentos: "0.00", totalComisiones: "176862.00", totalNeto: "7164338.00", totalCostos: "6782535.09", gananciaNeta: "381802.91", estadoFinanciero: null },
  desglosePago: [
    { formaPago: "efectivo", cantidad: 1009, total: 4902700, comision: 0, neto: 4902700 },
    { formaPago: "mercadopago", cantidad: 394, total: 2596200, comision: 181734, neto: 2414466 },
  ],
  // Los productos NO se escriben a mano: salen de la función real de la ruta
  // sobre ventas con la forma del `select` de Prisma (decimales en texto).
  // Hasta el 2026-12-02 iban a mano y en un orden que el servidor nunca manda
  // (Carga primero con $108.000 por encima de pollo con $254.000).
  ...productosDeLaRuta(),
};

function productosDeLaRuta() {
  const v = (id, lineas, extra = {}) => ({
    id, descuento: "0.00", comisionBancaria: "0.00", recargoPagoImporte: null, corregida: false, ...extra,
    detalles: lineas.map(([nombre, cantidad, precio, costo, oferta = null]) => ({
      nombre, cantidad: String(cantidad), precio: precio.toFixed(2), subtotal: (cantidad * precio).toFixed(2), precioCosto: costo.toFixed(2), esServicio: false,
      // Como la guarda la caja: `precio` es lo cobrado y `precioNormal` el de
      // lista; sin oferta, los dos iguales.
      precioNormal: (oferta?.lista ?? precio).toFixed(2), ofertaId: oferta ? 7 : null, ofertaNombre: oferta ? "Oferta efectivo" : null,
    })),
  });
  const ventas = [
    v(1, [["Carga de colectivo", 18, 3000, 2900], ["pollo trozado", 25.4, 5000, 3500]]),
    v(2, [["Carga de colectivo", 18, 3000, 2900], ["COCA COLA 2L", 19, 3300, 2500]]),
    v(3, [["pollo trozado", 25.4, 5000, 3500], ["COCA COLA 2L", 19, 3300, 2500]]),
    // Vendido en UNA sola venta, con el mejor margen: no puede entrar en las
    // listas de margen.
    v(4, [["Queso de una sola venta", 1, 90000, 50000]]),
    // A pérdida, en dos ventas: crédito con recargo y comisión, y otra con
    // comisión sola; la segunda, en oferta (de lista $ 1.300).
    v(5, [["Pan a pérdida", 10, 1000, 1100]], { recargoPagoImporte: "500.00", comisionBancaria: "300.00" }),
    v(6, [["Pan a pérdida", 10, 1000, 1100, { lista: 1300 }]], { comisionBancaria: "200.00" }),
  ];
  // Como la ruta: sin Libro de Costos que consultar (ninguna línea trae
  // ubicación), las cadenas van vacías.
  const productos = rentabilidadPorProducto(ventas);
  const perdidas = explicarPerdidas(ventas, productos, new Map());
  const productosPorOrden = listasDeProductos(productos.map((p) => (perdidas.has(p.nombre) ? { ...p, perdida: perdidas.get(p.nombre) } : p)));
  return { productosPorOrden, topProductos: productosPorOrden[ORDEN_PRODUCTOS.VENDIDOS] };
}

let pedidos = [];
function servidor() {
  globalThis.fetch = async (url) => {
    const u = new URL(url, "http://localhost");
    const params = Object.fromEntries(u.searchParams);
    let cuerpo;
    if (u.pathname === "/api/me") cuerpo = ME;
    else if (u.pathname === "/api/contexto-activo/get") cuerpo = CONTEXTO;
    else {
      if (u.pathname.startsWith("/api/reportes-ventas")) pedidos.push({ ruta: u.pathname.replace("/api/reportes-ventas/", ""), ...params });
      await esperar(20);
      if (u.pathname.endsWith("/general")) cuerpo = GENERAL;
      else if (u.pathname.endsWith("/listado")) {
        const filtradas = params.formaPago === "efectivo";
        cuerpo = {
          ok: true,
          ventas: filtradas ? [venta(9, { formaPago: "efectivo" })] : [venta(3), venta(2, { estado: "fiado", corregida: true, version: 2 }), venta(1, { anulada: true })],
          paginacion: { page: Number(params.page), limit: 50, total: filtradas ? 1009 : 1403, totalPaginas: filtradas ? 21 : 29 },
        };
      } else cuerpo = { ok: true, clientes: [], totales: null };
    }
    return { ok: true, status: 200, json: async () => cuerpo };
  };
}

let raiz = null;
let empujadas = [];
async function montar({ px = 360, busqueda = "" } = {}) {
  ancho = px;
  pedidos = [];
  dom.reconfigure({ url: `http://localhost/modulos/reportes-ventas${busqueda}` });
  document.body.innerHTML = "<main></main>";
  empujadas = [];
  const router = { push: (u) => empujadas.push(u), replace() {}, back() {}, prefetch() {}, refresh() {} };
  raiz = createRoot(document.querySelector("main"));
  await act(async () => {
    raiz.render(
      React.createElement(AppRouterContext.Provider, { value: router },
        React.createElement(SearchParamsContext.Provider, { value: new URLSearchParams(busqueda) },
          React.createElement(PathParamsContext.Provider, { value: {} },
            React.createElement(UserProvider, null, React.createElement(Pagina))))),
    );
  });
  await asentar();
}
afterEach(async () => {
  if (raiz) await act(async () => raiz.unmount());
  raiz = null;
  try { sessionStorage.clear(); } catch {}
});

const texto = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();
const seccion = (nombre) => document.querySelector(`[data-seccion="${nombre}"]`);
const botones = () => [...document.querySelectorAll("button")];
const boton = (t) => botones().find((b) => texto(b) === t);
const tocar = async (el) => {
  await act(async () => el.dispatchEvent(new window.MouseEvent("click", { bubbles: true })));
  await asentar();
};
const money = (n) => `$ ${Number(n).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
servidor();

// ── RESUMEN ─────────────────────────────────────────────────────────────────

test("resumen: seis tarjetas de a dos, con signo y explicación, y el costo de la ruta", async () => {
  await montar();
  const s = seccion("resumen");
  assert.ok(s, "no está la sección del resumen");
  const tarjetas = [...s.querySelectorAll(".grid > div")];
  assert.equal(tarjetas.length, 6, "tienen que ser seis tarjetas");
  const esperado = [
    ["Ventas", null, "tickets cobrados en el período", "1374"],
    ["Total bruto", null, "lo que vendiste, antes de descontar nada", money(7341200)],
    ["Comisiones", "−", "lo que se quedan Mercado Pago y las tarjetas", money(176862)],
    ["Neto recibido", "=", "lo que te entró de verdad", money(7164338)],
    ["Costo de mercadería", "−", "lo que te costó lo que vendiste", money(6782535.09)],
    ["Ganancia neta", "=", "lo que te queda limpio", money(381802.91)],
  ];
  esperado.forEach(([rotulo, signo, explicacion, valor], i) => {
    const t = texto(tarjetas[i]);
    assert.ok(t.includes(explicacion), `${rotulo}: falta la explicación`);
    assert.ok(t.includes(valor), `${rotulo}: el importe no es el de la ruta (${t})`);
    // EL SIGNO VA PEGADO AL RÓTULO, en el mismo texto (corrección del
    // 2026-12-02: al lado del ícono quedaba lejos). Un solo nodo de texto.
    const elRotulo = tarjetas[i].querySelector("[data-rotulo]");
    assert.equal(elRotulo?.textContent, signo ? `${signo} ${rotulo}` : rotulo, `${rotulo}: el signo no está pegado al rótulo`);
    assert.equal(elRotulo.childNodes.length, 1, `${rotulo}: el signo y el rótulo tienen que ser UN texto`);
    // Y al lado del ícono no queda nada: su cuadro va solo, como hijo directo
    // de la tarjeta, sin un renglón que comparta con el signo.
    const cuadroDelIcono = tarjetas[i].querySelector("svg").parentElement;
    assert.ok(cuadroDelIcono.parentElement === tarjetas[i], `${rotulo}: el ícono volvió a ir en un renglón compartido`);
    assert.equal(texto(cuadroDelIcono), "", `${rotulo}: quedó texto al lado del ícono`);
  });
  assert.ok(tarjetas[5].className.includes("sunmi-state-success"), "la ganancia va resaltada");
  assert.ok(texto(s).includes("Semana en curso"), "el subtítulo es el período");
});

test("resumen: los tamaños del frame corregido, en tokens del tema", async () => {
  await montar();
  for (const tarjeta of seccion("resumen").querySelectorAll(".grid > div")) {
    const clases = (sel) => tarjeta.querySelector(sel).className.split(/\s+/);
    assert.ok(clases("[data-rotulo]").includes("text-sm3"), "el rótulo va en 13 px (text-sm3)");
    const importe = clases("[data-importe]");
    // jsdom no mide: el importe queda en su escalón más grande, 17 px.
    assert.ok(importe.includes("text-lg2") && importe.includes("font-bold") && importe.includes("whitespace-nowrap"), "el importe: 17 px, negrita, un renglón");
    assert.ok(tarjeta.querySelector("svg").parentElement.className.includes("size-9"), "el cuadro del ícono chico (31,5 px)");
    assert.equal(tarjeta.querySelector("svg").getAttribute("width"), "18", "el ícono de 18");
    // Nada de los tamaños de la primera versión, ni medidas escritas a mano.
    for (const viejo of ["text-lg3", "text-base2", "size-11", "p-4"]) {
      assert.ok(!tarjeta.outerHTML.includes(`"${viejo} `) && !tarjeta.outerHTML.includes(` ${viejo} `) && !tarjeta.outerHTML.includes(` ${viejo}"`), `volvió ${viejo}`);
    }
    assert.ok(!/text-\[\d/.test(tarjeta.outerHTML), "un tamaño de letra escrito a mano");
  }
});

// ── DESGLOSE ────────────────────────────────────────────────────────────────

test("desglose: una tarjeta por forma de pago, sin tabla, con su parte de lo vendido", async () => {
  await montar();
  const s = seccion("desglose");
  assert.ok(s, "no está la sección del desglose");
  assert.equal(s.querySelectorAll("table").length, 0, "volvió la tabla");
  const efectivo = texto(s.querySelector('[data-forma-pago="efectivo"]'));
  const mp = texto(s.querySelector('[data-forma-pago="mercadopago"]'));
  // 4.902.700 / 7.341.200 = 66,8 % → 67; 2.596.200 / 7.341.200 = 35,4 % → 35.
  for (const [t, ventas, bruto, parte, comision, neto] of [
    [efectivo, "1009 ventas", money(4902700), "67 % de lo vendido", "sin comisión", money(4902700)],
    [mp, "394 ventas", money(2596200), "35 % de lo vendido", money(181734), money(2414466)],
  ]) {
    for (const parteDelTexto of [ventas, bruto, parte, "− Comisión", comision, "= Neto recibido", neto]) {
      assert.ok(t.includes(parteDelTexto), `falta «${parteDelTexto}» en «${t}»`);
    }
  }
  assert.equal(s.querySelectorAll('[role="progressbar"]').length, 2, "cada tarjeta lleva su barra");
});

test("desglose: los tamaños del frame corregido, nada más grande que lo pedido", async () => {
  await montar();
  for (const tarjeta of seccion("desglose").querySelectorAll("[data-forma-pago]")) {
    const clases = (el) => el.className.split(/\s+/);
    // El nombre nunca más grande que el título de la sección. Hasta 70eb464 iban
    // con la misma letra; desde 2026-12-02 el título del celular mide 15 px
    // (SunmiTituloSeccion) y el nombre se quedó en `text-sm`, 12,25 px.
    // Se comparan los tamaños sin prefijo, que son los del celular.
    const PX = { "text-sm2": 11, "text-sm": 12.25, "text-sm3": 13, "text-base": 14, "text-base2": 15, "text-md2": 16, "text-lg2": 17 };
    const tamanoCelular = (el) => clases(el).find((c) => c in PX);
    const delTitulo = tamanoCelular(seccion("desglose").querySelector("h2"));
    const delNombre = tamanoCelular(tarjeta.querySelector("[data-nombre]"));
    assert.ok(delTitulo && delNombre, `sin tamaño reconocible: título ${delTitulo}, nombre ${delNombre}`);
    assert.ok(PX[delNombre] <= PX[delTitulo], `el nombre (${delNombre}) quedó más grande que el título (${delTitulo})`);
    const total = clases(tarjeta.querySelector("[data-importe]"));
    assert.ok(total.includes("text-base2") && total.includes("font-bold") && total.includes("whitespace-nowrap"), "el total: 15 px, negrita, un renglón");
    const parte = [...tarjeta.querySelectorAll("div")].find((e) => texto(e).endsWith("% de lo vendido") && e.children.length === 0);
    assert.ok(clases(parte).includes("text-sm2"), "«% de lo vendido» en 11 px");
    for (const renglon of [...tarjeta.querySelectorAll("div")].filter((e) => /^[−=] (Comisión|Neto recibido)/.test(texto(e)))) {
      assert.ok(clases(renglon).includes("text-sm3"), `«${texto(renglon)}» en 13 px`);
    }
    assert.ok(tarjeta.querySelector("svg").parentElement.className.includes("size-9"), "el cuadro del ícono chico");
    assert.equal(tarjeta.querySelector("svg").getAttribute("width"), "18");
    for (const viejo of ["text-lg3", "size-11", "text-base2 font-semibold"]) {
      assert.ok(!tarjeta.outerHTML.includes(viejo), `volvió ${viejo}`);
    }
  }
});

// ── VENTAS ──────────────────────────────────────────────────────────────────

test("ventas: la hora en grande y el día, en hora argentina, y el ticket a la derecha", async () => {
  await montar();
  const tarjeta = document.querySelector("[data-venta]");
  assert.ok(tarjeta, "no hay tarjetas de venta");
  const hora = tarjeta.querySelector("[data-hora]");
  // 20:05 UTC son las 17:05 en Argentina.
  assert.equal(texto(hora), "17:05");
  assert.equal(texto(hora), horaAR("2026-12-02T20:05:00.000Z"));
  assert.ok(hora.className.includes("sunmi-text-accent") && hora.className.includes("text-base2"), "la hora va destacada en el color de acento");
  assert.ok(texto(tarjeta).includes(fechaCortaAR("2026-12-02T20:05:00.000Z")), "falta el día abreviado");
  assert.equal(fechaCortaAR("2026-12-02T20:05:00.000Z"), "mié 2 de dic");
  assert.ok(texto(tarjeta).includes("Ticket #46883"));
  // El total en la letra normal, no la monoespaciada.
  assert.ok(![...tarjeta.querySelectorAll("*")].some((e) => (e.className || "").includes("font-mono")), "el total volvió a la monoespaciada");
  // Corregida y Anulada siguen apareciendo.
  assert.ok(texto(document.querySelector('[data-venta="2"]')).includes("Corregida · v2"));
  assert.ok(texto(document.querySelector('[data-venta="1"]')).includes("Anulada"));
  // Sin la tarjeta que envolvía la lista: las ventas no están adentro de una tarjeta del kit.
  assert.ok(!tarjeta.closest(".backdrop-blur-sm"), "la lista volvió a ir adentro de una tarjeta");
});

test("ventas: sin el desplegable de forma de pago, el reporte es siempre de todas", async () => {
  // Aunque la URL traiga la forma de pago de la computadora.
  await montar({ busqueda: "?formaPago=efectivo" });
  assert.ok(!texto(document.body).includes("Forma de pago"), "volvió el desplegable");
  assert.equal(pedidos.find((p) => p.ruta === "general").formaPago, undefined, "el resumen del celular se filtró");
});

test("chips: «Todas · N» y una por forma, filtran SOLO la lista por el servidor", async () => {
  await montar();
  assert.ok(boton("Todas · 1403"), "falta «Todas · N» con el total de la lista");
  assert.ok(boton("Efectivo · 1009") && boton("Mercadopago · 394"), "faltan los chips con las cantidades del desglose");
  pedidos = [];
  await tocar(boton("Efectivo · 1009"));
  assert.deepEqual(pedidos.map((p) => p.ruta), ["listado"], "el chip no tiene que volver a pedir el resumen");
  assert.equal(pedidos[0].formaPago, "efectivo");
  assert.equal(pedidos[0].page, "1");
  assert.equal(document.querySelectorAll("[data-venta]").length, 1, "la lista no se filtró");
  assert.equal(boton("Efectivo · 1009").getAttribute("aria-pressed"), "true");
  assert.ok(texto(seccion("resumen")).includes(money(7341200)), "el resumen tiene que seguir siendo de todas");
});

test("chips: el elegido se conserva al volver de una venta, por los dos caminos", async () => {
  await montar();
  await tocar(boton("Efectivo · 1009"));
  await tocar(boton("Ver venta"));
  const urlDelListado = window.location.search;
  const urlDelDetalle = empujadas.at(-1);
  assert.equal(new URLSearchParams(urlDelListado).get("formaLista"), "efectivo", "el chip no quedó en la URL del listado");
  assert.match(urlDelDetalle, /formaLista=efectivo/, "el chip no viajó al detalle");
  for (const [camino, busqueda] of [
    ["atrás del celular", urlDelListado],
    ["Volver a ventas", buildVolverUrl(new URL(urlDelDetalle, "http://localhost").searchParams).replace("/modulos/reportes-ventas", "")],
  ]) {
    await act(async () => raiz.unmount());
    await montar({ busqueda });
    assert.equal(pedidos.find((p) => p.ruta === "listado").formaPago, "efectivo", `${camino}: la lista volvió sin el chip`);
    assert.equal(pedidos.find((p) => p.ruta === "general").formaPago, undefined, `${camino}: el resumen se filtró`);
    assert.equal(boton("Efectivo · 1009").getAttribute("aria-pressed"), "true", `${camino}: el chip no quedó elegido`);
  }
});

test("chips: un período nuevo vuelve a «Todas»", async () => {
  await montar({ busqueda: "?formaLista=efectivo" });
  await tocar(boton("Mes"));
  assert.equal(pedidos.at(-1).ruta, "listado");
  assert.equal(pedidos.at(-1).formaPago, undefined, "el chip de otro período quedó filtrando");
  assert.equal(boton("Todas · 1403").getAttribute("aria-pressed"), "true");
});

// ── PAGINADO ────────────────────────────────────────────────────────────────

test("paginado: el del kit, que pide la página siguiente con el chip puesto", async () => {
  await montar();
  assert.ok(document.querySelector("[data-paginador]"), "no está el paginador del kit");
  assert.ok(!boton("Anterior") && !boton("Siguiente"), "volvieron los dos botones");
  assert.ok(texto(document.querySelector("[data-paginador]")).includes("Página 1 de 29"));
  await tocar(boton("Efectivo · 1009"));
  pedidos = [];
  await tocar(botones().find((b) => b.getAttribute("aria-label") === "Página siguiente"));
  assert.equal(pedidos[0].ruta, "listado");
  assert.equal(pedidos[0].page, "2");
  assert.equal(pedidos[0].formaPago, "efectivo", "al pasar de página se perdió el chip");
});

// ── PRODUCTOS ───────────────────────────────────────────────────────────────

const renglonesDeProductos = () => [...seccion("productos").querySelectorAll("[data-producto]")];
const nombresDeProductos = () => renglonesDeProductos().map((r) => texto(r.querySelector("div").children[1]));
const margenDe = (r) => [...r.querySelectorAll("span")].find((e) => texto(e).startsWith("Margen"));
const gananciaDe = (r) => [...r.querySelectorAll("span")].find((e) => texto(e).startsWith("Ganancia"));

test("productos: renglones sin tabla, ordenados por total vendido, con los cortes de margen de hoy", async () => {
  await montar();
  const s = seccion("productos");
  assert.ok(s, "no está la sección de productos");
  assert.equal(s.querySelectorAll("table").length, 0, "volvió la tabla");
  assert.equal(texto(s.querySelector("h2")), "Productos");
  assert.ok(texto(s).includes("los 20 que más vendiste en plata, de mayor a menor"), "falta el subtítulo de más vendidos");
  const renglones = renglonesDeProductos();
  assert.equal(renglones.length, 5);
  const partesDelPrimero = [...renglones[0].querySelector("div").children].map(texto);
  assert.deepEqual(partesDelPrimero, ["1.", "pollo trozado", money(254000)], "puesto, nombre y total vendido");
  assert.deepEqual(nombresDeProductos(), ["pollo trozado", "COCA COLA 2L", "Carga de colectivo", "Queso de una sola venta", "Pan a pérdida"]);
  assert.ok(texto(renglones[0]).includes("Cant. 50,8 · Costo $ 177.800,00"));
  // 30,0 % NO pasa de 30 (mismo corte que la tabla): ámbar; 24,2 % ámbar; 3,3 % rojo.
  assert.equal(texto(margenDe(renglones[0])), "Margen 30,0 %");
  assert.ok(margenDe(renglones[0]).className.includes("sunmi-text-warning"));
  assert.ok(margenDe(renglones[1]).className.includes("sunmi-text-warning"));
  assert.equal(texto(margenDe(renglones[2])), "Margen 3,3 %");
  assert.ok(margenDe(renglones[2]).className.includes("sunmi-text-danger"));
  assert.ok(gananciaDe(renglones[0]).className.includes("sunmi-text-success"), "la ganancia va en verde");
});

test("productos: recargo y comisión en el renglón solo cuando no son cero, y la pérdida en rojo", async () => {
  await montar();
  const [pollo, , , , pan] = renglonesDeProductos();
  assert.ok(!/Recargo|Comisión|Descuento/.test(texto(pollo)), `un cero apareció en el renglón: ${texto(pollo)}`);
  // Pan: venta 20.000, recargo 500, comisión 300 + 200, costo 22.000.
  assert.ok(texto(pan).includes("Cant. 20 · Costo $ 22.000,00 · Recargo $ 500,00 · Comisión $ 500,00"), texto(pan));
  assert.equal(texto(gananciaDe(pan)), `Ganancia ${money(-2000)}`);
  assert.ok(gananciaDe(pan).className.includes("sunmi-text-danger"), "una pérdida en verde");
  assert.equal(texto(margenDe(pan)), "Margen -9,8 %");
});

test("productos: tres chips, y cada uno muestra su lista con su orden y su subtítulo", async () => {
  await montar();
  assert.ok(boton("Más vendidos") && boton("Menos margen") && boton("Más margen"), "faltan los chips");
  assert.ok(!boton("Todas"), "el selector no lleva «Todas»");
  assert.equal(boton("Más vendidos").getAttribute("aria-pressed"), "true", "entra en más vendidos");
  pedidos = [];
  await tocar(boton("Menos margen"));
  assert.deepEqual(pedidos, [], "elegir un chip no tiene que volver a pedir nada");
  assert.equal(boton("Menos margen").getAttribute("aria-pressed"), "true");
  // La pérdida primero, después de menor a mayor. Sin el de una sola venta.
  assert.deepEqual(nombresDeProductos(), ["Pan a pérdida", "Carga de colectivo", "COCA COLA 2L", "pollo trozado"]);
  assert.ok(texto(seccion("productos")).includes("primero los que dejan pérdida. No cuenta los vendidos en una sola venta"));
  await tocar(boton("Más margen"));
  assert.deepEqual(nombresDeProductos(), ["pollo trozado", "COCA COLA 2L", "Carga de colectivo", "Pan a pérdida"]);
  assert.ok(texto(seccion("productos")).includes("los 20 con más margen, de mayor a menor. No cuenta los vendidos en una sola venta"));
});

test("productos: qué pasó y por qué, debajo del renglón con pérdida y en ningún otro, en las tres listas", async () => {
  await montar();
  const TEXTO = "Vendido debajo del costo (precio $ 1.000,00, costo $ 1.100,00): se vendió en oferta.";
  for (const chip of ["Más vendidos", "Menos margen", "Más margen"]) {
    await tocar(boton(chip));
    const renglones = renglonesDeProductos();
    const nombres = nombresDeProductos();
    renglones.forEach((r, i) => {
      const lineas = r.querySelectorAll("[data-perdida]");
      if (nombres[i] !== "Pan a pérdida") {
        assert.equal(lineas.length, 0, `${chip}: ${nombres[i]} no dejó pérdida y tiene línea`);
        return;
      }
      assert.equal(lineas.length, 1, `${chip}: falta la línea de la pérdida`);
      const [linea] = lineas;
      assert.equal(texto(linea), TEXTO);
      // Debajo del renglón: lo último que tiene.
      assert.equal(r.lastElementChild, linea, `${chip}: la línea no va debajo de la ganancia`);
      // Fondo rojo suave y texto rojo, con tokens del tema.
      for (const clase of ["sunmi-state-danger-soft", "sunmi-text-danger", "text-sm2"]) {
        assert.ok(linea.className.split(/\s+/).includes(clase), `${chip}: falta ${clase}`);
      }
    });
  }
});

test("productos: el chip elegido se conserva al volver de una venta, por los dos caminos", async () => {
  await montar();
  await tocar(boton("Menos margen"));
  await tocar(boton("Ver venta"));
  const urlDelListado = window.location.search;
  const urlDelDetalle = empujadas.at(-1);
  assert.equal(new URLSearchParams(urlDelListado).get("productos"), "menos-margen", "el chip no quedó en la URL del listado");
  assert.match(urlDelDetalle, /productos=menos-margen/, "el chip no viajó al detalle");
  for (const [camino, busqueda] of [
    ["atrás del celular", urlDelListado],
    ["Volver a ventas", buildVolverUrl(new URL(urlDelDetalle, "http://localhost").searchParams).replace("/modulos/reportes-ventas", "")],
  ]) {
    await act(async () => raiz.unmount());
    await montar({ busqueda });
    assert.equal(boton("Menos margen").getAttribute("aria-pressed"), "true", `${camino}: el chip no quedó elegido`);
    assert.equal(nombresDeProductos()[0], "Pan a pérdida", `${camino}: volvió con otra lista`);
  }
});

// ── COMPUTADORA ─────────────────────────────────────────────────────────────

test("computadora: nada del celular, y siguen las tablas, el desplegable y los dos botones", async () => {
  await montar({ px: 1366 });
  for (const s of ["resumen", "desglose", "ventas", "productos"]) {
    assert.ok(!seccion(s), `la sección del celular «${s}» apareció en la computadora`);
  }
  assert.ok(!document.querySelector("[data-paginador]"), "el paginador del kit apareció en la computadora");
  assert.ok(document.querySelectorAll("table").length >= 3, "faltan las tablas de la computadora");
  assert.ok(texto(document.body).includes("Forma de pago"), "falta el desplegable");
  assert.ok(boton("Anterior") && boton("Siguiente"), "faltan los dos botones del paginado");
  assert.ok(!texto(document.body).includes("Costo de mercadería"), "la sexta tarjeta apareció en la computadora");
  // La explicación de la pérdida es solo del celular (2026-12-03).
  assert.ok(!document.querySelector("[data-perdida]"), "la línea de la pérdida apareció en la computadora");
  assert.ok(!texto(document.body).includes("Vendido debajo del costo"), "el texto de la pérdida apareció en la computadora");
});
