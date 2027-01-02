// LAS BANDEJAS DE PEDIDOS, CONTRA LA BASE (2027-01-02).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- bandejasDePedidos
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// La ruta `listar` con lo que le piden Recibir mercadería y Pedidos pendientes:
// el período entero, por la fecha de envío, sin el corte en cincuenta. Y que sin
// pedirlo —el Historial y el chat— contesta lo mismo que antes. Las pantallas se
// montan en `components/compras-proveedor/recibirTodosLosDelPeriodo.test.mjs`.
//
// Las fechas de los pedidos no se pueden elegir desde la app: los pedidos se
// crean acá, con la fecha de cada caso.

import { correr, igual, json, requerir, seccion } from "./lib/entregaPreparada.mjs";

const listar = await import("../../app/api/compras-proveedor/listar/route.js");

const SEMANA = ["2026-12-13", "2026-12-19"];
const ANTERIOR = ["2026-12-06", "2026-12-12"];
const delDia = (dia, hora = "10:00") => new Date(`${dia}T${hora}:00-03:00`);

await correr({ marca: "ci-bandejas", clienteId: 8153 }, async (E) => {
  const { c, comoPantalla, grupo, dep, proveedor } = E;
  const p = await E.producto({ costo: 1000, factor: 1, ficha: { modoCompraProveedor: "BULTO" } });

  const crear = async ({ estado = "ENVIADO", creado, enviado = null, cantidad = 1 }) =>
    (await c.pedidoProveedor.create({
      data: {
        grupoId: grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado, createdAt: creado, fechaEnviado: enviado,
        detalles: { create: { productoLocalId: p.plId, cantidad, precioCosto: 1000, createdAt: creado } },
      },
    })).id;
  const pedir = async ([fechaDesde, fechaHasta], extra = {}) => {
    const r = await comoPantalla(listar, "GET", `/api/compras-proveedor/listar?${new URLSearchParams({ estado: "ENVIADO", fechaDesde, fechaHasta, ...extra })}`);
    requerir("contesta", r.ok === true, json(r).slice(0, 300));
    return r;
  };
  const BANDEJA = { todos: "1", fechaPor: "envio" };
  const ids = (r) => r.items.map((x) => x.id).sort((a, b) => a - b);

  seccion("A · Más de cincuenta en una semana");
  const deLaSemana = [];
  for (let i = 0; i < 70; i++) deLaSemana.push(await crear({ creado: delDia("2026-12-15"), enviado: delDia("2026-12-15"), cantidad: i + 1 }));
  const anteriores = [];
  for (let i = 0; i < 50; i++) anteriores.push(await crear({ creado: delDia("2026-12-08"), enviado: delDia("2026-12-08") }));
  const semana = await pedir(SEMANA, BANDEJA);
  igual("vienen todos, y ninguno de otra semana", [ids(semana), semana.total], [deLaSemana, 70]);
  igual("la suma da justo", semana.items.reduce((a, x) => a + x.totalEstimado, 0), ((70 * 71) / 2) * 1000);
  igual("la anterior trae los suyos", ids(await pedir(ANTERIOR, BANDEJA)), anteriores);

  seccion("B · Manda la fecha de envío, o la de creación si no tiene");
  const cruzado = await crear({ creado: delDia("2026-12-11"), enviado: delDia("2026-12-16") });
  const alBorde = await crear({ creado: delDia("2026-12-12", "23:30"), enviado: delDia("2026-12-12", "23:30") });
  const sinFecha = await crear({ creado: delDia("2026-12-17") });
  igual("el creado antes y enviado en la semana va en la semana, y el sin fecha de envío por la de creación", ids(await pedir(SEMANA, BANDEJA)), [...deLaSemana, cruzado, sinFecha]);
  igual("el del sábado a las 23:30 de Argentina es del sábado", ids(await pedir(ANTERIOR, BANDEJA)), [...anteriores, alBorde]);

  seccion("C · Con los de antes: sin principio, hasta el fin del período");
  const viejo = await crear({ estado: "CONFIRMADO", creado: delDia("2026-10-01") });
  const deEsos = await crear({ estado: "BORRADOR", creado: delDia("2026-12-16") });
  const futuro = await crear({ estado: "BORRADOR", creado: delDia("2026-12-25") });
  const PENDIENTES = { estado: "", estados: "BORRADOR,CONFIRMADO", ...BANDEJA };
  igual("están el de octubre y el de la semana, y no el de después", ids(await pedir(SEMANA, { ...PENDIENTES, conLosDeAntes: "1" })), [viejo, deEsos]);
  igual("sin pedir los de antes, solo el de la semana", ids(await pedir(SEMANA, PENDIENTES)), [deEsos]);
  requerir("el de después existe", ids(await pedir(["2026-12-20", "2026-12-26"], PENDIENTES)).includes(futuro));

  seccion("D · Cuántas facturas tiene cada uno, sin las anuladas");
  for (const estado of ["PENDIENTE_LECTURA", "ANULADO"]) {
    await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: proveedor.id, pedidoId: deEsos, localOperativoId: dep.id, estado } });
  }
  const conFacturas = (await pedir(SEMANA, { ...PENDIENTES, conLosDeAntes: "1", conFacturas: "1" })).items;
  igual("una el que tiene una viva y una anulada, ninguna el otro", [viejo, deEsos].map((id) => conFacturas.find((x) => x.id === id).facturas), [0, 1]);
  igual("sin pedirlo no viene", "facturas" in (await pedir(SEMANA, PENDIENTES)).items[0], false);

  seccion("E · Sin pedirlo, como siempre: por creación y de a cincuenta");
  const comoAntes = await pedir(SEMANA, { pageSize: "200" });
  igual("cincuenta por página y el total de los creados en la semana", [comoAntes.items.length, comoAntes.total], [50, 71]);
  const segunda = await pedir(SEMANA, { pageSize: "200", page: "2" });
  igual("y el enviado en la semana pero creado antes no está", [...comoAntes.items, ...segunda.items].some((x) => x.id === cruzado), false);
  const chat = await E.herramienta("consultar_pedidos_proveedor", { localId: dep.id, estados: ["ENVIADO"], fechaDesde: ANTERIOR[0], fechaHasta: ANTERIOR[1], tamanioPagina: 50 });
  igual("el chat cuenta por creación: el cruzado es de la semana anterior", chat.datos?.total, 52);
});
