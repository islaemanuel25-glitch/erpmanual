// AL STOCK ENTRA LO QUE SE CONTÓ (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loContadoEntra
//
// En lo que se compra por pieza, al abrir el pedido se estimaban kilos con lo
// PEDIDO, y el cierre tomaba esa estimación antes que lo contado: papel 10,
// contadas 8, entraban 10. En cada caso: stock, deuda, costo, lo guardado como
// recibido y la diferencia anotada, por la pantalla y por el chat. Por la
// pantalla se usa la hoja de Corregir de verdad (`enLaHoja`): lo que se guarda es
// lo que ella manda, con los kilos del papel ya puestos. Cada cierre relee la
// recepción de la base, así que todos son «contar, salir, volver a entrar y
// cerrar».
//
//  A. Las cinco formas de recibir con papel, contando de menos, de más y cero.
//  B. Bulto con unidades sueltas.
//
// Con regalo, pesando y sin factura: `loContadoConRegaloYKilos.mjs`.

import { correr, igual, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { formasDeRecibir, num } from "./lib/formasDeRecibir.mjs";

await correr({ marca: "ci-lo-contado", clienteId: 8137, conLocal: true }, async (E) => {
  const { renglon, marcar, noVino, MOTIVO_DIFERENCIA } = E;
  const { COSTO, FORMAS, motivoDe, motivoEnLaHoja, entrega, entranDe, dicho, contarEnCorregir, comprobar } = formasDeRecibir(E);

  seccion("A · Papel 10");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [8, 0, 10, 12]) {
      const queda = { entran: entranDe(f, contadas), recibida: contadas, motivo: motivoDe(contadas, 10) };
      const enLaHoja = { ...queda, motivo: motivoEnLaHoja(contadas, 10) };
      {
        const e = await entrega(f, [[10]]);
        await contarEnCorregir(e.P, contadas, 10);
        await comprobar(`${forma}: contadas ${contadas}, por la pantalla`, e, await E.cerrarPorPantalla(e.P), enLaHoja);
      }
      {
        const e = await entrega(f, [[10]]);
        const { renglones, entran } = dicho(f, contadas, 10);
        await comprobar(`${forma}: contadas ${contadas}, dicho por el chat`, e, await E.cerrarPorChat(e.P, { renglones }), { ...queda, entran });
      }
    }
    // Contado en la pantalla, y se cierra por el chat.
    {
      const e = await entrega(f, [[10]]);
      await contarEnCorregir(e.P, 8, 10);
      await comprobar(`${forma}: contadas 8 en la pantalla, cerrado por el chat`, e, await E.cerrarPorChat(e.P), { entran: entranDe(f, 8), recibida: 8, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    }
    // Contar dos veces: vale la última.
    {
      const e = await entrega(f, [[10]]);
      await contarEnCorregir(e.P, 12, 10);
      await contarEnCorregir(e.P, 8, 10);
      await comprobar(`${forma}: contadas 12 y después 8`, e, await E.cerrarPorPantalla(e.P), { entran: entranDe(f, 8), recibida: 8, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    }
    const delPapel = { entran: entranDe(f, 10), recibida: 10, motivo: null };
    const PASOS = {
      "sin tocar nada": [null, delPapel],
      "con Coincide": [(P) => marcar(P, 0, true, { comoElPapel: true }), delPapel],
      "contadas 8, desmarcado y Coincide": [async (P) => { await contarEnCorregir(P, 8, 10); await marcar(P, 0, false); return marcar(P, 0, true, { comoElPapel: true }); }, delPapel],
      "No vino": [(P) => noVino(P, 0), { entran: 0, motivo: null }],
    };
    for (const [paso, [hacer, queda]] of Object.entries(PASOS)) {
      for (const [quien, cerrar] of [["la pantalla", E.cerrarPorPantalla], ["el chat", E.cerrarPorChat]]) {
        const e = await entrega(f, [[10]]);
        if (hacer) requerir(`${paso}: se hace`, (await hacer(e.P)).ok === true);
        await comprobar(`${forma}: ${paso}, por ${quien}`, e, await cerrar(e.P), queda);
      }
    }
  }

  {
    // Se pidieron 5 y llegaron dos papeles de 5: entran los 10 que se deben.
    const f = FORMAS["por unidad, con la compra por pieza"];
    const { p, P } = await entrega(f, [[5]]);
    const e = { p, P: await E.sumarPapel(P, [renglon(p, 5, COSTO)]) };
    await comprobar("dos papeles de 5 sobre un pedido de 5", e, await E.cerrarPorPantalla(e.P), { entran: 10, recibida: 10, motivo: null });
  }

  seccion("B · Bultos con unidades sueltas: papel 10 bultos de 12");
  for (const [quien, cerrar] of [["la pantalla", E.cerrarPorPantalla], ["el chat", E.cerrarPorChat]]) {
    for (const [unidades, recibida, sueltas] of [[101, 8, 5], [5, 0, 5], [125, 10, 5]]) {
      const e = await entrega(FORMAS["por bulto"], [[10]]);
      const motivo = motivoEnLaHoja(unidades, 120);
      await contarEnCorregir(e.P, recibida, 10, { sueltas });
      await comprobar(`${unidades} unidades, por ${quien}`, e, await cerrar(e.P), { entran: unidades, recibida, motivo });
      igual(`${unidades} unidades: las sueltas guardadas`, num((await E.detalleDe(e.P)).unidadesSueltas), sueltas);
    }
  }
});
