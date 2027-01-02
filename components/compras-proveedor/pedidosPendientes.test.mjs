// PEDIDOS PENDIENTES, LA PÁGINA ENTERA, EN LOS DOS ANCHOS.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/pedidosPendientes.test.mjs
//
// La lista contesta filtrando por lo que se le pide, como la ruta (`listarPedidos`).

import { asentar, boton, botones, desmontarPagina, montarPagina, textoDe, tocar, visto } from "../../scripts/test/montarPagina.mjs";
import { listarPedidos, pedidoListado } from "../../scripts/test/listarPedidos.mjs";
import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import React from "react";

const { default: Pendientes } = await import("../../app/modulos/compras-proveedor/pendientes/page.jsx");

// Un viernes: la semana va del domingo 27 de diciembre al sábado 2 de enero.
const AHORA = "2027-01-01T23:50:00-03:00";
mock.timers.enable({ apis: ["Date"], now: new Date(AHORA) });

const LISTAR = "/api/compras-proveedor/listar";
const montar = async (px, pedidos, { permisos = ["*"], rutas = {} } = {}) => {
  await montarPagina(Pendientes, {
    px,
    permisos,
    url: "/modulos/compras-proveedor/pendientes",
    rutas: { [LISTAR]: () => listarPedidos(pedidos, visto.pedidas.at(-1).consulta), ...rutas },
  });
  await asentar();
};
afterEach(async () => {
  await desmontarPagina();
  mock.timers.setTime(new Date(AHORA).getTime());
});

const pantalla = () => textoDe(document.querySelector("article"));
const buscar = async (t) => {
  const campo = document.querySelector("article input");
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set.call(campo, t);
    campo.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
  await asentar();
};

const BORRADOR_DE_HOY = pedidoListado(1345, { estado: "BORRADOR", creado: "2027-01-01T23:44:00-03:00", cantItems: 1, totalEstimado: 13950, proveedorNombre: "PRUEBA Proveedor" });
const CONFIRMADO_DE_HOY = pedidoListado(1338, { estado: "CONFIRMADO", creado: "2027-01-01T22:10:00-03:00", cantItems: 3, totalEstimado: 243500, proveedorNombre: "PRUEBA Proveedor" });
const DE_HACE_DIEZ = pedidoListado(1194, { estado: "BORRADOR", creado: "2026-12-22T09:22:00-03:00", cantItems: 40, totalEstimado: 5673740.24, proveedorNombre: "Mauro" });
const LOS_TRES = [DE_HACE_DIEZ, CONFIRMADO_DE_HOY, BORRADOR_DE_HOY];

const estan = () => [1345, 1338, 1194].filter((id) => pantalla().includes(`#${id}`));
const nunca = () => new Promise(() => {});
const sinRed = () => {
  throw new TypeError("Failed to fetch");
};
const COMPU = 1366;
const CELU = 360;

const titulos = () => [...document.querySelectorAll("thead th")].map(textoDe);
const filas = () => [...document.querySelectorAll("tbody tr")];
const celda = (fila, titulo) => filas()[fila].cells[titulos().indexOf(titulo)];
const resumen = () => textoDe(document.querySelector("[data-resumen]"));

// ── LOS DOS ANCHOS ────────────────────────────────────────────────────────

for (const px of [COMPU, CELU]) {
  test(`${px} px · "#1338", "1338" y "mauro" encuentran el suyo, y "#" solo no esconde nada`, async () => {
    await montar(px, LOS_TRES);
    for (const [t, ids] of [["#1338", [1338]], ["1338", [1338]], ["# 1338", [1338]], ["mauro", [1194]], ["#", [1345, 1338, 1194]]]) {
      await buscar(t);
      assert.deepEqual(estan(), ids, t);
    }
  });

  test(`${px} px · con 7 días de calendario es operación normal y con 8 es antiguo, a cualquier hora`, async () => {
    // Creado a las 23:30 y a las 00:10: de a 24 horas daban un día de menos o de más.
    for (const hora of ["00:10", "12:00", "23:30"]) {
      for (const ahora of ["2027-01-01T00:05:00-03:00", AHORA]) {
        mock.timers.setTime(new Date(ahora).getTime());
        for (const [dia, antiguo] of [["2026-12-25", false], ["2026-12-24", true]]) {
          await montar(px, [pedidoListado(70, { estado: "BORRADOR", creado: `${dia}T${hora}:00-03:00` })]);
          const caso = `creado ${dia} ${hora}, visto ${ahora}`;
          assert.equal(pantalla().includes("Antiguo · revisar"), antiguo, caso);
          assert.ok(pantalla().includes(antiguo ? "hace 8 días" : "hace 7 días"), caso);
          if (px === COMPU) {
            assert.equal(textoDe(celda(0, "Hace")), antiguo ? "8 días" : "7 días", caso);
            assert.equal(/sunmi-text-danger/.test(celda(0, "Hace").innerHTML), antiguo, caso);
          }
          await desmontarPagina();
        }
      }
    }
  });

  test(`${px} px · con compras.ver y sin compras.crear solo queda «Ver pedido»; con los dos, todo`, async () => {
    const suyos = () => botones(document.querySelector("article")).filter((t) => ["Continuar pedido", "Ver pedido", "Anular"].includes(t)).sort();
    await montar(px, LOS_TRES, { permisos: ["compras.ver"] });
    assert.deepEqual(estan(), [1345, 1338, 1194], "la lista se ve igual");
    assert.deepEqual(suyos(), ["Ver pedido"]);
    await desmontarPagina();
    await montar(px, LOS_TRES, { permisos: ["compras.ver", "compras.crear"] });
    assert.deepEqual(suyos(), ["Anular", "Anular", "Anular", "Continuar pedido", "Continuar pedido", "Ver pedido"]);
  });

  test(`${px} px · con más de 50 pedidos están todos, y el total los suma`, async () => {
    const muchos = Array.from({ length: 63 }, (_, i) => pedidoListado(2000 + i, { estado: "BORRADOR", creado: "2027-01-01T10:00:00-03:00", totalEstimado: 100 }));
    await montar(px, muchos);
    assert.ok(pantalla().includes("63 pedidos pendientes") && pantalla().includes("$6.300,00"), pantalla().slice(0, 300));
    assert.equal(botones().filter((t) => t === "Anular").length, 63);
  });

  test(`${px} px · si no se pudo anular, al cerrar la ventana se vuelve a pedir la lista; sin intentar, no`, async () => {
    const ANULAR = "/api/compras-proveedor/anular/1338";
    const listadas = () => visto.pedidas.filter((p) => p.ruta === LISTAR).length;
    const ventana = () => document.querySelector("[data-sunmi-modal]");
    /** El renglón de un botón: lo primero para arriba que dice un número de pedido. */
    const renglonDe = (b) => {
      let el = b;
      while (!textoDe(el).includes("#")) el = el.parentElement;
      return textoDe(el);
    };
    const abrir = async () => {
      await tocar([...document.querySelectorAll("article button")].find((b) => textoDe(b) === "Anular" && renglonDe(b).includes("#1338")));
      assert.ok(textoDe(ventana()).includes("anular el pedido #1338"), textoDe(ventana()));
    };
    for (const [motivo, contesta] of [
      ["rechazo", () => ({ ok: false, error: "El pedido ya está anulado." })],
      ["corte de conexión", sinRed],
    ]) {
      // Lo anuló otro, o salió y la respuesta se perdió: la base ya no lo tiene.
      const enLaBase = [...LOS_TRES];
      await montar(px, enLaBase, { rutas: { [ANULAR]: () => { enLaBase.splice(1, 1); return contesta(); } } });
      assert.equal(listadas(), 1);

      await abrir();
      await tocar(boton("No, dejarlo"));
      assert.ok(!ventana());
      assert.equal(listadas(), 1, "abrir y cerrar sin intentar no pide nada");

      await abrir();
      await tocar(boton("Sí, anularlo"));
      assert.ok(ventana(), `${motivo}: el motivo queda en la ventana`);
      assert.deepEqual(estan(), [1345, 1338, 1194]);
      await tocar(boton("No, dejarlo"));
      assert.ok(!ventana());
      assert.equal(listadas(), 2, motivo);
      assert.deepEqual(estan(), [1345, 1194], motivo);
      await desmontarPagina();
    }
  });

  test(`${px} px · con la red caída dice que no se pudieron traer, y no que no hay`, async () => {
    await montar(px, [], { rutas: { [LISTAR]: sinRed } });
    assert.ok(pantalla().includes("No se pudieron traer los pedidos. Probá de nuevo."), pantalla());
    assert.ok(!pantalla().includes("No hay pedidos"));
  });
}

// ── EL CELULAR ────────────────────────────────────────────────────────────

test("360 px · cargando y con la red caída la tarjeta dice «—», y no $0,00 ni «Sin pedidos pendientes»", async () => {
  for (const respuesta of [nunca, sinRed, () => ({ ok: false })]) {
    await montar(CELU, [], { rutas: { [LISTAR]: respuesta } });
    assert.ok(pantalla().includes("Pendientes—"), pantalla());
    assert.ok(!pantalla().includes("$0,00") && !pantalla().includes("Sin pedidos pendientes"), pantalla());
    await desmontarPagina();
  }
  await montar(CELU, []);
  assert.ok(pantalla().includes("$0,00") && pantalla().includes("Sin pedidos pendientes"), "vacía de verdad sí lo dice");
});

test("360 px · Anular va con contorno y texto rojos, sin relleno y con la medida del de al lado", async () => {
  await montar(CELU, [BORRADOR_DE_HOY]);
  const [abrir, anular] = [boton("Continuar pedido"), boton("Anular")];
  assert.match(anular.className, /\bsunmi-btn-ghost\b/);
  assert.match(anular.className, /\bborder sunmi-border-danger sunmi-text-danger\b/);
  for (const medida of ["min-h-botonRecibir", "rounded-control", "px-4", "text-sm3"]) {
    for (const b of [abrir, anular]) assert.ok(b.classList.contains(medida), medida);
  }
  assert.match(abrir.className, /\bsunmi-btn-primary\b/, "el de abrir queda como estaba");
});

// ── LA COMPUTADORA ────────────────────────────────────────────────────────

test("la tabla: el orden, el estado, los días y los botones de cada pedido", async () => {
  await montar(COMPU, LOS_TRES);
  assert.deepEqual(titulos(), ["Pedido", "Proveedor", "Creado", "Hace", "Estado", "Productos", "Estimado al pedir", ""]);
  assert.deepEqual(filas().map((f) => [...f.cells].slice(0, 7).map(textoDe)), [
    ["#1345", "PRUEBA Proveedor", "01/01/2027 23:44", "Hoy", "En curso", "1", "$13.950,00"],
    ["#1338", "PRUEBA Proveedor", "01/01/2027 22:10", "Hoy", "Listo para enviar", "3", "$243.500,00"],
    ["#1194", "Mauro", "22/12/2026 09:22", "10 días", "Antiguo · revisar", "40", "$5.673.740,24"],
  ]);
  assert.deepEqual(filas().map((f) => botones(f)), [["Continuar pedido", "Anular"], ["Ver pedido", "Anular"], ["Continuar pedido", "Anular"]]);
  assert.deepEqual(
    [...document.querySelectorAll("tbody button")].map((b) => b.getAttribute("aria-label")),
    ["Continuar pedido #1345", "Anular pedido #1345", "Ver pedido #1338", "Anular pedido #1338", "Continuar pedido #1194", "Anular pedido #1194"]
  );
  const rojo = (i) => /font-semibold sunmi-text-danger/.test(celda(i, "Hace").innerHTML);
  assert.deepEqual([0, 1, 2].map(rojo), [false, false, true]);
  assert.match(celda(0, "Estado").className, /sunmi-text-accent/);

  await tocar(boton("Continuar pedido"));
  await tocar(boton("Ver pedido"));
  assert.deepEqual(visto.empujadas, ["/modulos/compras-proveedor/nueva?pedidoId=1345", "/modulos/compras-proveedor/1338"]);
});

test("los dos botones van con contorno y sin relleno: el de abrir como «Recibir», Anular en rojo", async () => {
  await montar(COMPU, LOS_TRES);
  const [abrir, anular] = filas()[0].querySelectorAll("button");
  assert.match(abrir.className, /\bborder sunmi-border-accent sunmi-text-accent\b/);
  assert.match(anular.className, /\bborder sunmi-border-danger sunmi-text-danger\b/);
  for (const b of [abrir, anular]) {
    assert.match(b.className, /\bsunmi-btn-ghost\b/);
    assert.match(b.className, /\bwhitespace-nowrap\b/);
  }
  assert.doesNotMatch(abrir.parentElement.className, /flex-wrap/, "van en un renglón");
});

test("el resumen: con varios, con uno, con ninguno y buscando", async () => {
  for (const [pedidos, dice] of [
    [LOS_TRES, "3 pedidos pendientes · $5.931.190,24 estimado · el más viejo hace 10 días"],
    [[BORRADOR_DE_HOY, CONFIRMADO_DE_HOY], "2 pedidos pendientes · $257.450,00 estimado · el más viejo, de hoy"],
    [[CONFIRMADO_DE_HOY], "1 pedido pendiente · $243.500,00 estimado · creado hoy"],
    [[DE_HACE_DIEZ], "1 pedido pendiente · $5.673.740,24 estimado · creado hace 10 días"],
    [[], "Sin pedidos pendientes"],
  ]) {
    await montar(COMPU, pedidos);
    assert.equal(resumen(), dice);
    if (!pedidos.length) assert.ok(pantalla().includes("No hay pedidos pendientes en este período."));
    await desmontarPagina();
  }
  await montar(COMPU, LOS_TRES);
  await buscar("zzz");
  assert.equal(resumen(), "Sin coincidencias");
  assert.ok(pantalla().includes("No hay pedidos que coincidan con “zzz”."));
  await buscar("#1194");
  assert.equal(resumen(), "1 pedido pendiente · $5.673.740,24 estimado · creado hace 10 días");
});

test("cargando y con la red caída el resumen no dice nada, y cada cosa sigue en su lugar", async () => {
  const armado = () => [
    [...document.querySelectorAll("thead th")].map((th) => th.className),
    document.querySelector("table").className,
    document.querySelector("[data-resumen]").className,
    document.querySelector("article input").className,
  ];
  await montar(COMPU, LOS_TRES);
  const conPedidos = armado();
  for (const respuesta of [nunca, sinRed, () => ({ ok: false })]) {
    await desmontarPagina();
    await montar(COMPU, [], { rutas: { [LISTAR]: respuesta } });
    assert.equal(resumen(), "");
    assert.deepEqual(armado(), conPedidos);
  }
});

test("el título no se repite adentro, el Volver va una vez, y no quedó nada del diseño viejo", async () => {
  await montar(COMPU, LOS_TRES);
  assert.ok(!pantalla().includes("Pedidos pendientes"), "el título lo pone el shell");
  const volver = [...document.querySelectorAll("article a, article button")].filter((e) => textoDe(e) === "Volver");
  assert.equal(volver.length, 1);
  assert.equal(document.querySelector("article input").placeholder, "Buscar pedido por número o proveedor");
  assert.doesNotMatch(pantalla(), /Limpiar|Todos los proveedores|Página/);
  assert.equal(document.querySelectorAll("thead button").length, 0, "no se ordena tocando los títulos");
});

test("los anchos de las columnas suman 100 y salen del tema, y los botones quedan fijos a la derecha", async () => {
  await montar(COMPU, LOS_TRES);
  const { width, minWidth } = (await import("../../tailwind.config.js")).default.theme.extend;
  const anchos = [...document.querySelectorAll("thead th")].map((th) => width[/\bw-(\S+)/.exec(th.className)[1]]);
  assert.equal(anchos.reduce((a, w) => a + parseFloat(w), 0), 100, anchos.join(" "));
  const tabla = document.querySelector("table");
  assert.match(tabla.className, /\bmin-w-tablaPendientes\b.*\btable-fixed\b/);
  assert.ok(minWidth.tablaPendientes);
  assert.ok(tabla.closest(".sunmi-caja-de-pendientes"));
  assert.deepEqual([...document.querySelectorAll(".sunmi-columna-fija")].map((e) => e.cellIndex), [7, 7, 7, 7]);
});
