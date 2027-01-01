// LO QUE SE DEBE CUANDO HAY UNA BOLETA (2027-01-01).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- deudaConBoleta
//
//  A. La que no cierra contra su total. La compra 759 quedó debiendo los
//     $913.000 de una boleta cuyos productos sumaban $5.679.200, sin decirlo y
//     sin dejar cambiarlo.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

await correr({ marca: "ci-boleta", clienteId: 8142, conLocal: true }, async (E) => {
  const { c, producto, renglon, preparar, corregirPapel, cerrarPorPantalla, cerrarPorChat, abrirElCierre, stockDe, costoDe, herramienta, dep } = E;

  const laDeuda = async (P) => n((await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId }, select: { total: true } }))?.total);

  seccion("A · La boleta que no cierra: $913.000 contra $5.679.200");
  {
    const DICE = "La boleta dice $913.000,00 y sus productos suman $5.679.200,00.";
    /** La boleta con total $913.000 y su producto corregido a lo que dice la foto. */
    const laQueNoCierra = async () => {
      const p = await producto({ costo: 567920, factor: 1 });
      const P = await preparar([renglon(p, 10, 91300)]);
      const r = await corregirPapel(P, { 0: { cantidad: 10, importe: 5679200 } });
      requerir("no cierra", r.ok === true && r.cierra === false, json(r).slice(0, 400));
      return { p, P };
    };

    const a = await laQueNoCierra();
    const { cuenta } = await abrirElCierre(a.P);
    igual("propone el que está más cerca de lo recibido", [cuenta.propuesto, cuenta.noCierran], [567920000, [{ dice: 913000, suman: 5679200, propone: 5679200 }]]);
    const sin = await cerrarPorPantalla(a.P, { confirmado: false });
    igual("el botón no se toca sin confirmar", [sin.sinMandar, sin.hoja.pideTotal, sin.hoja.total], [true, true, 5679200]);
    const colada = await cerrarPorPantalla(a.P, { confirmado: false, mandar: {} });
    igual("y el servidor tampoco lo recibe", [colada.status, colada.pideTotal, await stockDe(a.p), await laDeuda(a.P)], [400, true, 0, null]);
    const vieja = await cerrarPorPantalla(a.P, { mandar: { totalAPagar: undefined, totalCalculado: undefined, totalConfirmado: undefined } });
    igual("ni una pantalla vieja que no manda total", [vieja.status, await laDeuda(a.P)], [400, null]);
    const bien = await cerrarPorPantalla(a.P);
    igual("confirmado, se deben los $5.679.200 y el costo no se toca", [bien.ok, await laDeuda(a.P), await stockDe(a.p), await costoDe(a.p)], [true, 5679200, 10, 567920]);

    const b = await laQueNoCierra();
    const otro = await cerrarPorPantalla(b.P, { total: 5000000 });
    igual("deja poner otro", [otro.ok, await laDeuda(b.P)], [true, 5000000]);

    const porChat = await laQueNoCierra();
    const r = await cerrarPorChat(porChat.P);
    requerir("el chat previsualiza", !r.vista.error, r.texto);
    const deuda = r.vista.datos?.deuda;
    igual("el chat muestra los dos y propone", [deuda?.total, deuda?.boletasQueNoCierran, deuda?.deDondeSale?.startsWith(DICE)], [5679200, [{ dice: 913000, suman: 5679200, propone: 5679200 }], true]);
    igual("y queda lo que mostró", [r.ok, await laDeuda(porChat.P)], [true, 5679200]);
    const otraPorChat = await laQueNoCierra();
    const s = await cerrarPorChat(otraPorChat.P, { totalAPagar: 913000 });
    igual("o el que dice la persona", [s.ok, s.vista.datos?.deuda?.total, await laDeuda(otraPorChat.P)], [true, 913000, 913000]);

    // El que está cerca es el impreso: un renglón mal leído por diez veces más.
    const q = await producto({ costo: 91300, factor: 1 });
    const Q = await preparar([renglon(q, 10, 91300)]);
    requerir("no cierra", (await corregirPapel(Q, { 0: { cantidad: 10, importe: 9130000 } })).cierra === false);
    igual("propone el impreso si es el que está cerca", (await abrirElCierre(Q)).cuenta.propuesto, 91300000);

    const z = await producto({ costo: 91300, factor: 1 });
    const Z = await preparar([renglon(z, 10, 91300)]);
    const cierra = await cerrarPorPantalla(Z, { confirmado: false });
    igual("la que cierra: su total, sin confirmar y sin editar", [cierra.ok, cierra.hoja.pideTotal, await laDeuda(Z)], [true, false, 913000]);
    const vista = await herramienta("previsualizar_confirmar_recepcion", { recepcion: (await preparar([renglon(z, 10, 91300)])).pedidoId, localId: dep.id });
    igual("y por el chat igual", [vista.datos?.deuda?.total, vista.datos?.deuda?.calculado], [913000, undefined]);
    ok("sin hablar de boletas que no cierran", vista.datos?.deuda?.boletasQueNoCierran === undefined);
  }
});
