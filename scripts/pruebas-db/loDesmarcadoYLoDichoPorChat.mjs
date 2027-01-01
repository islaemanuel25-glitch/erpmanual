// EL MOTIVO DE LO DESMARCADO, Y LOS KILOS DICHOS POR EL CHAT (2027-01-01).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loDesmarcadoYLoDichoPorChat
//
// Con la hoja y las rutas de verdad. Las cantidades y los kilos de lo desmarcado
// están en `loContadoConRegaloYKilos.mjs`.
//
//  A. Contado de menos por «Faltante» y desmarcado: entra lo del papel y la línea
//     no queda con el motivo, así que la ruta controla la escala.
//  B. Lo que se dice al confirmar por el chat es un conteo, también 0 kilos.

import { correr, igual, json, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { formasDeRecibir, num } from "./lib/formasDeRecibir.mjs";

await correr({ marca: "ci-desmarcado", clienteId: 8151, conLocal: true }, async (E) => {
  const { FALTANTE } = E.MOTIVO_DIFERENCIA;
  const { COSTO, FORMAS, entrega, contarEnCorregir, comprobar } = formasDeRecibir(E);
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

  seccion("B · Los kilos dichos por el chat");
  // 10 piezas que pesan 41: en la cantidad sin decir piezas, o en su columna.
  const PAPELES = {
    "los kilos en la cantidad": [{ ...FORMAS["por kilo"], precio: COSTO, columna: null }, [[41]], 10.25],
    "los kilos en su columna": [FORMAS["por kilo"], [[10]], 10],
  };
  for (const [cual, [f, papel, piezas]] of Object.entries(PAPELES)) {
    /** Contado 0 por «Faltante». */
    const enCero = async (sigueRevisado) => {
      const e = await entrega(f, papel);
      await contarEnCorregir(e.P, 0, piezas);
      if (!sigueRevisado) await desmarcar(e);
      return e;
    };
    for (const [t, dicho, entran, motivo, sigueRevisado] of [
      ["desmarcado, sin decir nada", null, 41, null],
      ["desmarcado y dichos 0 kilos", { kilos: 0, motivo: FALTANTE }, 0, FALTANTE],
      ["desmarcado y dichos 0 en la cantidad", { cantidad: 0, motivo: FALTANTE }, 0, FALTANTE],
      ["desmarcado y dichos los del papel", { kilos: 41 }, 41, null],
      ["revisado y dichos los del papel", { kilos: 41 }, 41, null, true],
    ]) {
      const e = await enCero(sigueRevisado);
      const r = await E.cerrarPorChat(e.P, dicho ? { renglones: [{ renglon: 1, ...dicho }] } : {});
      igual(`${cual} · contado 0, ${t}`, [r.ok, (await E.loQueQuedo(e.p, e.P)).entran, (await E.detalleDe(e.P)).motivoPrincipal], [true, entran, motivo]);
    }
  }
  {
    // Las piezas que se dicen junto con los kilos también quedan contadas.
    const [f, papel] = PAPELES["los kilos en la cantidad"];
    const e = await entrega(f, papel);
    const r = await E.cerrarPorChat(e.P, { renglones: [{ renglon: 1, cantidad: 8, kilos: 33.5, motivo: FALTANTE }] });
    const d = await E.detalleDe(e.P);
    igual("dichas 8 piezas con 33,5 kg: quedan las dos", [r.ok, num(d.cantidadRecibida), num(d.kgRecibidos)], [true, 8, 33.5]);
  }
});
