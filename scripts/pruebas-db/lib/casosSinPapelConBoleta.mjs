// LO QUE LLEGA SIN PAPEL JUNTO CON UNA FACTURA (2027-01-01).
//
// Lo corren `sinPapelConBoletaDeposito.mjs` y `sinPapelConBoletaLocal.mjs`.
//
// Un pedido armado antes, con una factura de $100.000 que cierra, y productos de
// ese pedido que no están en ella y se marcan «Llegó sin papel»: suman a la deuda
// lo que entra al stock por su precio de compra. Diez salames de 4 kg a $6.000
// el kilo entraban 40 kg y sumaban $60.000, y confirmando por el chat entraban y
// no sumaban nada. Cada caso se cierra por los dos lados.

import { igual, json, n, ok, requerir, seccion } from "./entregaPreparada.mjs";

const KILO = { costo: 6000, enKilos: true, factor: 1 };
const PIEZA = { costo: 6000, factor: 1, ficha: { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" } };
const BULTO = { costo: 12000, factor: 12 };
const UNIDAD = { costo: 1500, factor: 1 };

/** `[caso, lo que llegó sin papel, la deuda]`. `entran` es el stock: en el depósito y, si cambia, en el local. */
const CASOS = [
  ["10 piezas de 4 kg a $6.000", [{ p: KILO, pide: 10, entran: 40 }], 340000],
  ["llegaron 8 de las 10", [{ p: KILO, pide: 10, contado: { cantidadRecibida: 8 }, entran: 32 }], 292000],
  ["10 piezas pesadas, 41 kg", [{ p: KILO, pide: 10, contado: { cantidadRecibida: 10, kgRecibidos: 41 }, entran: 41 }], 346000],
  // Sin decir la deuda: se compara con los kilos que entraron al stock.
  ["sin peso de referencia, con peso promedio", [{ p: { ...KILO, ficha: { pesoReferenciaKg: null, pesoPromedioKg: 3.5 } }, pide: 10 }]],
  ["sin ninguno de los dos", [{ p: { ...KILO, ficha: { pesoReferenciaKg: null } }, pide: 10 }]],
  ["el que solo se recibe en kilos, 12,5 kg", [{ p: { ...KILO, ficha: { pesoReferenciaKg: null } }, pide: 12, contado: { cantidadRecibida: 12.5 }, entran: 12.5 }], 175000],
  ["8 piezas de peso fijo, 4,5 kg", [{ p: PIEZA, pide: 8, entran: 8, enElLocal: 36 }], 316000],
  ["3 bultos", [{ p: BULTO, pide: 3, entran: 36 }], 136000],
  ["2 bultos y 6 sueltas", [{ p: BULTO, pide: 3, contado: { cantidadRecibida: 2, unidadesSueltas: 6, unidadesFisicas: 30 }, entran: 30 }], 130000],
  ["10 unidades", [{ p: UNIDAD, pide: 10, entran: 10 }], 115000],
  ["36 unidades de un pack de 12", [{ p: BULTO, pide: 36, unidad: "UNIDAD", precio: 1000, entran: 36 }], 136000],
  ["«No llegó»", [{ p: KILO, pide: 10, llego: false, entran: 0 }], 100000],
  [
    "«No llegó» después de haber contado y pesado",
    [
      { p: KILO, pide: 10, llego: false, contado: { cantidadRecibida: 10, kgRecibidos: 41 }, entran: 0 },
      { p: BULTO, pide: 3, llego: false, contado: { cantidadRecibida: 2, unidadesSueltas: 6, unidadesFisicas: 30 }, entran: 0 },
    ],
    100000,
  ],
  ["cantidad 0", [{ p: KILO, pide: 10, contado: { cantidadRecibida: 0 }, entran: 0 }], 100000],
  ["uno por kilo y uno por bulto", [{ p: KILO, pide: 10, entran: 40 }, { p: BULTO, pide: 3, entran: 36 }], 376000],
];

const redondo = (x) => Math.round(x * 1000) / 1000;

async function laCompra({ c }, P) {
  const pedido = await c.pedidoProveedor.findUnique({ where: { id: P.pedidoId }, select: { estado: true, totalFactura: true } });
  const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId }, select: { total: true, pagos: { select: { monto: true } } } });
  const pagado = (cuenta?.pagos ?? []).reduce((a, p) => a + n(p.monto), 0);
  return { estado: pedido.estado, totalFactura: n(pedido.totalFactura), deuda: n(cuenta?.total), saldo: cuenta ? n(cuenta.total) - pagado : null };
}

/** El pedido armado antes, con su factura de $100.000, y lo que llegó sin papel marcado. */
async function armar({ producto, pedir, renglon, sumarPapel, vincular, sinPapel }, lineas) {
  const delPapel = await producto({ costo: 10000, factor: 1 });
  const ps = [];
  for (const l of lineas) ps.push(await producto(l.p));
  const P = await sumarPapel(
    await pedir([{ p: delPapel, cantidad: 10 }, ...lineas.map((l, i) => ({ p: ps[i], cantidad: l.pide, unidad: l.unidad, precio: l.precio }))]),
    [renglon(delPapel, 10, 10000)]
  );
  requerir("se dice de qué producto es la boleta", (await vincular(P, P.lineas[0], delPapel)).ok === true);
  for (const [i, l] of lineas.entries()) await sinPapel(P, P.dets[i + 1], { llego: l.llego !== false, cantidadRecibida: l.pide, ...l.contado });
  return { P, ps, delPapel };
}

/** Por dónde se cierra, y el total que mostró antes. */
const VIAS = {
  "por la pantalla": [(E, P) => E.cerrarPorPantalla(P, { confirmado: false }), (r) => r.hoja.total],
  "por el chat": [(E, P) => E.cerrarPorChat(P), (r) => r.vista.datos.deuda.total],
};

export async function losCasos(E, { enElLocal = false } = {}) {
  seccion(`${enElLocal ? "En un local" : "En el depósito"}: lo que entra por su precio`);
  for (const [t, lineas, deuda] of CASOS) {
    for (const [via, [cerrar, loQueMostro]] of Object.entries(VIAS)) {
      const nombre = `${t}, ${via}`;
      const { P, ps, delPapel } = await armar(E, lineas);
      const { cuenta } = await E.abrirElCierre(P);
      const r = await cerrar(E, P);
      if (!r.ok) {
        ok(nombre, false, json(r).slice(0, 600));
        continue;
      }
      const entraron = [];
      const costos = [];
      for (const p of ps) {
        entraron.push(redondo(await E.stockDe(p)));
        costos.push(await E.costoDe(p));
      }
      const debe = deuda ?? 100000 + redondo(entraron[0] * 6000);
      const q = await laCompra(E, P);
      igual(
        nombre,
        { sinPapel: cuenta.sinPapelCentavos / 100, mostro: loQueMostro(r), deuda: q.deuda, totalFactura: q.totalFactura, entraron, costos, delPapel: await E.stockDe(delPapel) },
        { sinPapel: debe - 100000, mostro: debe, deuda: debe, totalFactura: debe, entraron: lineas.map((l, i) => (enElLocal ? l.enElLocal : null) ?? l.entran ?? entraron[i]), costos: ps.map((p) => p.costo), delPapel: 10 }
      );
      if (deuda === undefined) ok(`${nombre}: algo entra`, entraron[0] > 0, json(entraron));
    }
  }
}

export async function elPagoYAnular(E) {
  const { c, sinPapel, cerrarPorPantalla, cerrarPorChat, abrirElCierre, herramienta, stockDe, dep } = E;
  const SALAMES = [{ p: KILO, pide: 10 }];

  seccion("El pago y el saldo salen de ese total, y anular");
  const a = await armar(E, SALAMES);
  const pagada = await cerrarPorPantalla(a.P, { confirmado: false, estado: "PAGADA" });
  igual("pagada en el momento", [pagada.ok, await laCompra(E, a.P)], [true, { estado: "RECIBIDO", totalFactura: 340000, deuda: 340000, saldo: 0 }]);

  const b = await armar(E, SALAMES);
  const parcial = { confirmado: false, estado: "PARCIAL", pago: { monto: "100000" } };
  const sinAviso = await cerrarPorPantalla(b.P, parcial);
  igual("parcial: el aviso dice el saldo de ese total", [sinAviso.ok, sinAviso.hoja.saldo], [false, 240000]);
  const conAviso = await cerrarPorPantalla(b.P, { ...parcial, saldoConfirmado: 240000 });
  igual("parcial, confirmado el saldo", [conAviso.ok, (await laCompra(E, b.P)).saldo], [true, 240000]);

  const d = await armar(E, SALAMES);
  requerir("se cierra", (await cerrarPorPantalla(d.P, { confirmado: false })).ok === true);
  const args = { localId: dep.id, recepcion: d.P.pedidoId, motivo: "Se cargó dos veces" };
  const vista = await herramienta("previsualizar_anular_recepcion", args);
  requerir("se previsualiza anular", !vista.error, vista.texto);
  const anulada = await herramienta("anular_recepcion", { ...args, confirmacionId: vista.datos.confirmacionId });
  igual("anular deja el stock como estaba", [anulada.error ?? false, await stockDe(d.ps[0]), await stockDe(d.delPapel)], [false, 0, 0]);
  const queda = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: d.P.pedidoId }, select: { anuladaEn: true } });
  ok("y la deuda queda anulada", queda === null || queda.anuladaEn !== null, json(queda));

  seccion("Uno sin costo");
  const e = await armar(E, SIN_COSTO);
  const { cuenta } = await abrirElCierre(e.P);
  igual("propone la factura y dice cuál falta", [cuenta.propuesto, cuenta.faltan.length], [10000000, 1]);
  igual("no se cierra sin confirmar el total", (await cerrarPorPantalla(e.P, { confirmado: false })).error, "Confirmá el total a pagar al proveedor antes de cerrar.");
  const colada = await cerrarPorPantalla(e.P, { confirmado: false, mandar: {} });
  igual("y el servidor tampoco lo recibe", [colada.status, await stockDe(e.ps[0]), (await laCompra(E, e.P)).deuda], [400, 0, null]);
  const puesto = await cerrarPorPantalla(e.P, { total: 107500 });
  igual("con el total puesto, entra y se debe eso", [puesto.ok, await stockDe(e.ps[0]), (await laCompra(E, e.P)).deuda], [true, 5, 107500]);

  const f = await armar(E, SIN_COSTO);
  const r = await cerrarPorChat(f.P, { totalAPagar: 107500 });
  igual("por el chat igual", [r.ok, r.vista.datos?.deuda?.sinPrecio?.length, r.vista.datos?.deuda?.calculadoPorElErp, (await laCompra(E, f.P)).deuda], [true, 1, 100000, 107500]);

  seccion("Lo que muestra el chat");
  const g = await armar(E, [...SALAMES, { p: BULTO, pide: 3 }, { p: KILO, pide: 2, llego: false }]);
  const pedido = { recepcion: g.P.pedidoId, localId: dep.id };
  const previa = await herramienta("previsualizar_confirmar_recepcion", pedido);
  requerir("se previsualiza", !previa.error, previa.texto);
  igual(
    "los que llegaron, lo que entra y lo que suman",
    [previa.datos.llegaronSinPapel?.map((d) => [d.productoId, d.entra, d.sumaALaDeuda]), previa.datos.deuda.deLoQueLlegoSinPapel, previa.datos.deuda.total],
    [[[g.ps[0].baseId, "40 kg estimados", 240000], [g.ps[1].baseId, "3 bultos", 36000]], 276000, 376000]
  );
  // Si después se marca distinto en la pantalla, lo mostrado ya no vale.
  await sinPapel(g.P, g.P.dets[2], { llego: false });
  const tarde = await herramienta("confirmar_recepcion", { ...pedido, confirmacionId: previa.datos.confirmacionId });
  igual("no se confirma si cambió lo marcado", [Boolean(tarde.error), (await laCompra(E, g.P)).deuda], [true, null]);
}

const SIN_COSTO = [{ p: { ...UNIDAD, costo: 0 }, pide: 5, precio: null }];
