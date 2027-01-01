// EL MOTIVO DE LO DESMARCADO (2027-01-01).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loDesmarcadoYLoDichoPorChat
//
// Con la hoja y las rutas de verdad. Las cantidades y los kilos de lo desmarcado
// están en `loContadoConRegaloYKilos.mjs`.
//
//  A. Contado de menos por «Faltante» y desmarcado: entra lo del papel y la línea
//     no queda con el motivo, así que la ruta controla la escala.

import { correr, igual, json, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { formasDeRecibir } from "./lib/formasDeRecibir.mjs";

await correr({ marca: "ci-desmarcado", clienteId: 8151, conLocal: true }, async (E) => {
  const { FALTANTE } = E.MOTIVO_DIFERENCIA;
  const { FORMAS, entrega, contarEnCorregir, comprobar } = formasDeRecibir(E);
  const desmarcar = async (e) => requerir("se desmarca", (await E.marcar(e.P, 0, false)).ok === true);
  const CIERRES = { "por la pantalla": (e) => E.cerrarPorPantalla(e.P), "por el chat": (e) => E.cerrarPorChat(e.P) };

  seccion("A · El motivo se va con lo desmarcado");
  /** 10 bultos de 12 en el papel, y 8 contados por «Faltante». */
  const contada = async () => {
    const e = await entrega(FORMAS["por bulto"], [[10]]);
    await contarEnCorregir(e.P, 8, 10);
    return e;
  };
  for (const [como, cerrar] of Object.entries(CIERRES)) {
    const e = await contada();
    await desmarcar(e);
    await comprobar(`8 de 10 y desmarcado, ${como}: entra lo del papel, sin motivo`, e, await cerrar(e), { entran: 120, recibida: 10, motivo: null });
    const s = await contada();
    await comprobar(`8 de 10 y revisado, ${como}: el motivo viaja`, s, await cerrar(s), { entran: 96, recibida: 8, motivo: FALTANTE });
  }
  {
    const e = await contada();
    await desmarcar(e);
    await comprobar("desmarcado y dichas las 10 por el chat: sin el motivo de antes", e, await E.cerrarPorChat(e.P, { renglones: [{ renglon: 1, cantidad: 10 }] }), { entran: 120, recibida: 10, motivo: null });
  }
  {
    // Una pantalla que mandara otra cantidad: con el motivo, pasaba sin mirarse.
    const e = await contada();
    await desmarcar(e);
    const r = await E.cerrarPorPantalla(e.P, { conLineas: { fisicas: { [e.P.det]: 17 } } });
    igual("desmarcado: la ruta vuelve a controlar la escala", [r.ok, /entrarían 17 unidades al stock y el papel factura 120/.test(json(r))], [false, true]);
  }
});
