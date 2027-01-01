// SIN FACTURA, EL TOTAL A PAGAR LO CALCULA EL ERP (2027-01-01).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- totalCalculado
//
// El campo venía vacío y Emanuel ponía cualquier número: una compra de
// $4.585.412 quedó debiendo $1. Cada caso arma el pedido, lo cierra con lo que
// manda la hoja sin escribir nada en el total, y mira la deuda, el stock,
// `totalFactura` y el costo del producto.
//
//  A. Cada forma de comprar y contar: la deuda es lo que entró por su costo.
//  B. Cambiar lo contado, y escribir otro total.
//  C. El costo que cambió, el precio escrito en el pedido y lo que no tiene costo.
//  D. Un calculado que no es el del servidor no recibe nada.
//  E. Cómo queda el pago (lo ya pagado desde la caja, en `compraConSaldo.mjs`).
//  F. Con papeles: uno con total y otro sin; y por el chat, uno sin total.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

const { sumaDeLosTotales } = await import("../../lib/compras-proveedor/recepcion/listaDeLaRecepcion.js");

await correr({ marca: "ci-calculado", clienteId: 8141, conLocal: true }, async (E) => {
  const { c, producto, pedir, contar, cerrarPorPantalla, cerrarPorChat, abrirElCierre, stockDe, costoDe, moverLaFicha, renglon } = E;

  const redondo = (x) => Math.round(x * 1000) / 1000;
  /** La deuda, lo que guardó la compra y cómo quedó el pago. */
  const laCompra = async (P) => {
    const pedido = await c.pedidoProveedor.findUnique({ where: { id: P.pedidoId }, select: { estado: true, totalFactura: true } });
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId }, select: { total: true, pagos: { select: { monto: true } } } });
    const pagado = (cuenta?.pagos ?? []).reduce((a, p) => a + n(p.monto), 0);
    return { estado: pedido.estado, totalFactura: n(pedido.totalFactura), deuda: n(cuenta?.total), saldo: cuenta ? n(cuenta.total) - pagado : null };
  };
  const propuesto = async (P) => (await abrirElCierre(P)).cuenta.propuesto / 100;
  /** Cierra sin escribir nada y compara la deuda, `totalFactura`, el stock y el costo. */
  async function caso(t, P, p, { deuda, entran, costo = p.costo }) {
    const { filas } = await abrirElCierre(P);
    const propone = await propuesto(P);
    igual(`${t}: lo que suman las filas es el total`, sumaDeLosTotales(filas), propone);
    const r = await cerrarPorPantalla(P, { confirmado: false });
    if (!r.ok) return ok(t, false, json(r).slice(0, 500));
    const q = await laCompra(P);
    igual(t, { propone, deuda: q.deuda, totalFactura: q.totalFactura, entran: redondo(await stockDe(p)), costo: await costoDe(p) }, { propone: deuda, deuda, totalFactura: deuda, entran, costo });
  }

  const PIEZA = { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" };

  seccion("A · La deuda es lo que entró por su costo");
  {
    const bulto = await producto({ costo: 12000, factor: 12 });
    await caso("3 bultos de 12 a $12.000", await pedir([{ p: bulto, cantidad: 3 }]), bulto, { deuda: 36000, entran: 36 });

    const unidad = await producto({ costo: 1500, factor: 1 });
    await caso("10 unidades a $1.500", await pedir([{ p: unidad, cantidad: 10 }]), unidad, { deuda: 15000, entran: 10 });

    const sueltas = await producto({ costo: 12000, factor: 12 });
    const PS = await pedir([{ p: sueltas, cantidad: 3 }]);
    requerir("se cuenta", (await contar(PS, 30)).ok === true);
    await caso("2 bultos y 6 sueltas: las sueltas se pagan", PS, sueltas, { deuda: 30000, entran: 30 });

    const kilo = { costo: 6000, enKilos: true, factor: 1 };
    const pesado = await producto(kilo);
    const PK = await pedir([{ p: pesado, cantidad: 10 }]);
    requerir("se pesa", (await contar(PK, null, { kilos: 41, piezas: 10 })).ok === true);
    await caso("10 piezas que pesaron 41 kg, a $6.000 el kilo", PK, pesado, { deuda: 246000, entran: 41 });
    const sinPesar = await producto(kilo);
    await caso("10 piezas sin pesar, de 4 kg", await pedir([{ p: sinPesar, cantidad: 10 }]), sinPesar, { deuda: 240000, entran: 40 });

    const fija = await producto({ costo: 6000, factor: 1, ficha: PIEZA });
    await caso("8 piezas de peso fijo, 4,5 kg a $6.000 el kilo", await pedir([{ p: fija, cantidad: 8 }]), fija, { deuda: 216000, entran: 8 });

    for (const [t, precio] of [["con el precio del pack", 90000], ["con el precio de la unidad", 15000]]) {
      const vino = await producto({ costo: 90000, factor: 6 });
      await caso(`72 unidades de un pack de 6, ${t}`, await pedir([{ p: vino, cantidad: 72, unidad: "UNIDAD", precio }]), vino, { deuda: 1080000, entran: 72 });
    }
  }

  seccion("B · Cambiar lo contado, y escribir otro total");
  {
    const p = await producto({ costo: 12000, factor: 12 });
    const P = await pedir([{ p, cantidad: 3 }]);
    const antes = await propuesto(P);
    requerir("se cuenta de menos", (await contar(P, 24)).ok === true);
    igual("contar de menos baja el total", [antes, await propuesto(P)], [36000, 24000]);
    await caso("y se debe lo contado", P, p, { deuda: 24000, entran: 24 });

    const q = await producto({ costo: 12000, factor: 12 });
    const Q = await pedir([{ p: q, cantidad: 3 }]);
    requerir("se cuenta de menos", (await contar(Q, 24)).ok === true);
    const sinConfirmar = await cerrarPorPantalla(Q, { total: 35000, confirmado: false });
    igual("el escrito pide confirmarlo", [sinConfirmar.sinMandar, sinConfirmar.error], [true, "Confirmá el total a pagar al proveedor antes de cerrar."]);
    const r = await cerrarPorPantalla(Q, { total: 35000 });
    igual("escrito y confirmado, queda el escrito", [r.ok, (await laCompra(Q)).deuda, await stockDe(q)], [true, 35000, 24]);
  }

  seccion("C · A qué precio: el costo de hoy, el escrito en el pedido, y sin costo");
  {
    const p = await producto({ costo: 12000, factor: 12 });
    const P = await pedir([{ p, cantidad: 3 }]);
    await moverLaFicha(p, 13000);
    const [{ compra }] = (await abrirElCierre(P)).filas;
    igual("la fila usa el mismo precio que el total", compra.costo, 13000);
    await caso("el costo corregido después del pedido: el de hoy", P, p, { deuda: 39000, entran: 36, costo: 13000 });
    igual("y la compra guarda el precio que se pagó", n((await c.pedidoProveedorDetalle.findUnique({ where: { id: P.det } })).precioCosto), 13000);

    const porUnidad = await producto({ costo: 12000, factor: 12 });
    const PU = await pedir([{ p: porUnidad, cantidad: 36, unidad: "UNIDAD", precio: 1000 }]);
    await moverLaFicha(porUnidad, 13200);
    await caso("lo mismo en una línea por unidad", PU, porUnidad, { deuda: 39600, entran: 36, costo: 13200 });
    igual("que queda en su unidad", n((await c.pedidoProveedorDetalle.findUnique({ where: { id: PU.det } })).precioCosto), 1100);

    const escrito = await producto({ costo: 12000, factor: 12 });
    const PE = await pedir([{ p: escrito, cantidad: 3, precio: 11000 }]);
    await moverLaFicha(escrito, 13000);
    await caso("un precio escrito en el pedido: vale ése", PE, escrito, { deuda: 33000, entran: 36, costo: 13000 });

    const conCosto = await producto({ costo: 12000, factor: 12 });
    const sinCosto = await producto({ costo: 0, factor: 1 });
    const M = await pedir([{ p: conCosto, cantidad: 3 }, { p: sinCosto, cantidad: 5, precio: null }]);
    const { cuenta } = await abrirElCierre(M);
    igual("uno sin costo: la suma del resto, y cuál falta", [cuenta.propuesto, cuenta.faltan.length, cuenta.faltan[0]?.startsWith(sinCosto.nombre)], [3600000, 1, true]);
    igual("y hay que confirmarlo", (await cerrarPorPantalla(M, { confirmado: false })).error, "Confirmá el total a pagar al proveedor antes de cerrar.");
    const r = await cerrarPorPantalla(M, { total: 50000 });
    igual("con el total puesto, entra todo", [r.ok, (await laCompra(M)).deuda, await stockDe(sinCosto)], [true, 50000, 5]);

    const nada = await producto({ costo: 0, factor: 1 });
    const N = await pedir([{ p: nada, cantidad: 5, precio: null }]);
    igual("ninguno con costo: viene vacío, no $0", (await abrirElCierre(N)).cuenta.propuesto, null);
    const falta = await cerrarPorPantalla(N, { mandar: { totalAPagar: undefined, totalConfirmado: undefined } });
    igual("y el servidor lo pide", [falta.status, falta.pideTotal], [400, true]);
  }

  seccion("D · Un calculado que no es el del servidor");
  {
    const p = await producto({ costo: 12000, factor: 12 });
    const P = await pedir([{ p, cantidad: 3 }]);
    const r = await cerrarPorPantalla(P, { mandar: { totalAPagar: 35999, totalConfirmado: true } });
    igual("frena con el texto de recargar y no entra nada", [r.ok, r.error, await stockDe(p), (await laCompra(P)).estado, (await laCompra(P)).deuda],
      [false, "El total a pagar no coincide con lo que facturó el proveedor. Recargá la pantalla y volvé a cerrar.", 0, "ENVIADO", null]);
  }

  seccion("E · Cómo queda el pago");
  {
    const nuevo = async () => { const p = await producto({ costo: 12000, factor: 12 }); return pedir([{ p, cantidad: 3 }]); };
    const queda = async (P) => { const q = await laCompra(P); return [q.deuda, q.saldo]; };
    const paga = await nuevo();
    const rp = await cerrarPorPantalla(paga, { estado: "PAGADA" });
    igual("pagada", [rp.ok, ...(await queda(paga))], [true, 36000, 0]);
    const parcial = await nuevo();
    const sinAviso = await cerrarPorPantalla(parcial, { estado: "PARCIAL", pago: { monto: "10000" } });
    igual("parcial: el aviso dice el saldo de ese total", [sinAviso.ok, sinAviso.hoja.saldo], [false, 26000]);
    const ra = await cerrarPorPantalla(parcial, { estado: "PARCIAL", pago: { monto: "10000" }, saldoConfirmado: 26000 });
    igual("parcial, confirmado el saldo", [ra.ok, ...(await queda(parcial))], [true, 36000, 26000]);
    const pendiente = await nuevo();
    igual("pendiente", [(await cerrarPorPantalla(pendiente)).ok, ...(await queda(pendiente))], [true, 36000, 36000]);
  }

  seccion("F · Con papeles");
  {
    const p = await producto({ costo: 12000, factor: 12 });
    const q = await producto({ costo: 6000, factor: 1 });
    const P = await E.sumarPapel(await E.preparar([renglon(p, 2, 12000, { enQueViene: "bulto", unidadesPorBulto: 12 })]), [renglon(q, 10, 6500)]);
    // El segundo papel no trae ni total ni importes: como lo deja la lectura.
    const segundo = P.lineas[1].comprobanteId;
    await c.comprobanteProveedor.update({ where: { id: segundo }, data: { totalLeido: null, estado: "SIN_TOTAL" } });
    await c.comprobanteLinea.update({ where: { id: P.lineas[1].id }, data: { costoFinalRenglon: null } });
    for (const i of [0, 1]) requerir("se marca", (await E.marcar(P, i, true, { comoElPapel: true })).ok === true);
    const { cuenta } = await abrirElCierre(P);
    igual("el que trae total, más lo recibido del otro a precio de compra", [cuenta.propuesto, cuenta.faltan], [8400000, []]);

    const r = await cerrarPorPantalla(P, { confirmado: false });
    igual("y eso se debe", [r.ok, (await laCompra(P)).deuda, await stockDe(q)], [true, 84000, 10]);
  }
  {
    const nueva = async () => {
      const p = await producto({ costo: 12000, factor: 12 });
      const P = await E.preparar([renglon(p, 2, 12000, { enQueViene: "bulto", unidadesPorBulto: 12 })]);
      await c.comprobanteProveedor.update({ where: { id: P.lineas[0].comprobanteId }, data: { totalLeido: null, estado: "SIN_TOTAL" } });
      await c.comprobanteLinea.update({ where: { id: P.lineas[0].id }, data: { costoFinalRenglon: null } });
      return P;
    };
    const P = await nueva();
    const r = await cerrarPorChat(P);
    igual("por el chat, un papel sin total: lo propone calculado", [r.ok, r.vista.datos?.deuda?.total, r.vista.datos?.deuda?.calculado, (await laCompra(P)).deuda], [true, 24000, true, 24000]);
    const Q = await nueva();
    const otro = await cerrarPorChat(Q, { totalAPagar: 23500 });
    igual("y acepta otro", [otro.ok, otro.vista.datos?.deuda?.total, (await laCompra(Q)).deuda], [true, 23500, 23500]);
  }
});
