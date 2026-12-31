// AL STOCK ENTRA LO QUE SE CONTÓ (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loContadoEntra
//
// En lo que se compra por pieza, al abrir el pedido se estimaban kilos con lo
// PEDIDO, y el cierre tomaba esa estimación antes que lo contado: papel 10,
// contadas 8, entraban 10. En cada caso: stock, deuda, costo, lo guardado como
// recibido y la diferencia anotada, por la pantalla y por el chat. Cada cierre
// relee la recepción de la base, así que todos son «contar, salir, volver a
// entrar y cerrar».
//
//  A. Las cuatro formas de recibir con papel, contando de menos, de más y cero.
//  B. Lo mismo con el regalo en renglón aparte.
//  C. Los kilos: los que se pesaron mandan, y sin piezas no entra ninguno.
//  D. Bulto con unidades sueltas.
//  E. Un pedido sin factura (solo por la pantalla: el chat exige el papel).

import { correr, igual, json, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

const num = (v) => (v == null ? null : Number(v));

await correr({ marca: "ci-lo-contado", clienteId: 8137, conLocal: true }, async (E) => {
  const { c, renglon, marcar, contar, noVino, MOTIVO_DIFERENCIA } = E;
  const motivoDe = (contadas, papel) => (contadas === papel ? null : contadas < papel ? MOTIVO_DIFERENCIA.FALTANTE : MOTIVO_DIFERENCIA.SOBRANTE);

  /** Cómo se recibe cada uno: lo que suma al stock cada pieza o bulto contado. */
  const FORMAS = {
    "por unidad": { ficha: { factor: 1, ficha: { modoCompraProveedor: "BULTO" } }, suma: 1 },
    // Una ficha de antes de que el formulario lo prohibiera: compra "por pieza"
    // sin ser por kilo. Es donde contar 8 de 10 entraba 10.
    "por unidad, con la compra por pieza": { ficha: { factor: 1, ficha: { unidad_medida: "unidad", modoCompraProveedor: "UNIDAD" } }, suma: 1 },
    "por bulto": { ficha: { factor: 12 }, suma: 12 },
    "por pieza": { ficha: { factor: 1, ficha: { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" } }, suma: 1, precio: 27000, kilos: 4.5 },
    // 10 piezas y sus kilos en la columna: 41, que no son los 40 de la estimación.
    "por kilo": { ficha: { factor: 1, enKilos: true, ficha: { pesoReferenciaKg: 4 } }, suma: 4, precio: 24600, columna: 4.1, kilos: 4 },
  };

  const COSTO = 6000;
  /** @param papel  `[cantidad, precio]` por renglón */
  async function entrega(f, papel) {
    const p = await E.producto({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...f.ficha });
    const viene = f.ficha.factor > 1 ? { enQueViene: "bulto", unidadesPorBulto: f.ficha.factor } : undefined;
    const P = await E.preparar(papel.map(([cuantos, precio]) => renglon(p, cuantos, precio ?? f.precio ?? COSTO, viene)));
    if (f.columna) for (const [i, [cuantos]] of papel.entries()) await c.comprobanteLinea.update({ where: { id: P.lineas[i].id }, data: { pesoKg: Math.round(cuantos * f.columna * 100) / 100 } });
    return { p, P };
  }

  /** Lo que tiene que entrar: con las piezas del papel, sus kilos; con otras que nadie pesó, la estimación. */
  const entranDe = (f, contadas, papel) => Math.round(contadas * (f.columna && contadas === papel ? f.columna : f.suma) * 100) / 100;
  /** Lo dicho por el chat: con otras piezas que las del papel, pide cuánto pesaron. */
  const PESADO = 4.2;
  const dicho = (f, contadas, papel) => {
    const motivo = motivoDe(contadas, papel);
    const kilos = f.columna && contadas > 0 && contadas !== papel ? Math.round(contadas * PESADO * 100) / 100 : null;
    return {
      renglones: [{ renglon: 1, cantidad: contadas, ...(motivo ? { motivo } : {}), ...(kilos ? { kilos } : {}) }],
      entran: kilos ?? entranDe(f, contadas, papel),
    };
  };

  /** Contar en Corregir: los bultos o las piezas, con las unidades que entran. */
  async function contarEnCorregir(P, f, contadas, papel, { i = 0, kilos } = {}) {
    const motivo = motivoDe(contadas, papel);
    const r = f.kilos && kilos !== undefined
      ? await contar(P, null, { piezas: contadas, kilos, motivo })
      : await contar(P, contadas * f.ficha.factor, { factor: f.ficha.factor, motivo });
    requerir("se guarda Corregir", r.ok === true, json(r));
    requerir("se marca", (await marcar(P, i, true)).ok === true);
  }

  async function comprobar(t, { p, P }, r, { entran, recibida, motivo, costo = COSTO, deuda = P.total }) {
    if (!r.ok) return ok(t, false, (r.texto ?? json(r)).slice(0, 600));
    const d = await E.detalleDe(P);
    const q = await E.loQueQuedo(p, P);
    igual(t, { entran: q.entran, recibida: recibida === undefined ? undefined : num(d.cantidadRecibida), motivo: d.motivoPrincipal, costo: q.costo, deuda: q.deuda }, { entran, recibida, motivo, costo, deuda });
  }

  seccion("A · Papel 10");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [8, 0, 10, 12]) {
      const queda = { entran: entranDe(f, contadas, 10), recibida: contadas, motivo: motivoDe(contadas, 10) };
      {
        const e = await entrega(f, [[10]]);
        await contarEnCorregir(e.P, f, contadas, 10);
        await comprobar(`${forma}: contadas ${contadas}, por la pantalla`, e, await E.cerrarPorPantalla(e.P), queda);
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
      await contarEnCorregir(e.P, f, 8, 10);
      await comprobar(`${forma}: contadas 8 en la pantalla, cerrado por el chat`, e, await E.cerrarPorChat(e.P), { entran: 8 * f.suma, recibida: 8, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    }
    // Contar dos veces: vale la última.
    {
      const e = await entrega(f, [[10]]);
      await contarEnCorregir(e.P, f, 12, 10);
      await contarEnCorregir(e.P, f, 8, 10);
      await comprobar(`${forma}: contadas 12 y después 8`, e, await E.cerrarPorPantalla(e.P), { entran: 8 * f.suma, recibida: 8, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    }
    const delPapel = { entran: entranDe(f, 10, 10), recibida: 10, motivo: null };
    const PASOS = {
      "sin tocar nada": [null, delPapel],
      "con Coincide": [(P) => marcar(P, 0, true, { comoElPapel: true }), delPapel],
      "contadas 8, desmarcado y Coincide": [async (P) => { await contarEnCorregir(P, f, 8, 10); await marcar(P, 0, false); return marcar(P, 0, true, { comoElPapel: true }); }, delPapel],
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

  seccion("B · Con regalo en renglón aparte: 10 que se pagan y 2 de regalo");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [10, 0, 12, 13]) {
      const motivo = motivoDe(contadas, 12);
      const queda = { entran: entranDe(f, contadas, 12), recibida: contadas, motivo };
      const porPantalla = await entrega(f, [[10], [2, 0]]);
      await contarEnCorregir(porPantalla.P, f, contadas, 12);
      await comprobar(`${forma}: contadas ${contadas} de 12, por la pantalla`, porPantalla, await E.cerrarPorPantalla(porPantalla.P), queda);
      const porChat = await entrega(f, [[10], [2, 0]]);
      await comprobar(`${forma}: contadas ${contadas} de 12, por el chat`, porChat, await E.cerrarPorChat(porChat.P, { renglones: dicho(f, contadas, 12).renglones }), { ...queda, entran: dicho(f, contadas, 12).entran });
    }
    const e = await entrega(f, [[10], [2, 0]]);
    await comprobar(`${forma}: sin tocar nada, los dos renglones`, e, await E.cerrarPorPantalla(e.P), { entran: entranDe(f, 12, 12), recibida: 12, motivo: null });
  }

  seccion("B · Y el costo aceptado se divide con el regalo que se contó");
  for (const forma of ["por unidad", "por unidad, con la compra por pieza", "por bulto"]) {
    const f = FORMAS[forma];
    // 10 a $7.200 y 2 de regalo: con las 12, $6.000; con 11, 72.000 / 11.
    for (const [contadas, costo] of [[12, 6000], [11, 6545.45], [10, 7200]]) {
      const e = await entrega(f, [[10, 7200], [2, 0]]);
      await E.moverLaFicha(e.p, 5000);
      await contarEnCorregir(e.P, f, contadas, 12);
      await E.elegir(e.P, "ACEPTA_FACTURA", { entra: { unidades: contadas * f.ficha.factor, kilos: null } });
      await comprobar(`${forma}: contadas ${contadas} de 12`, e, await E.cerrarPorPantalla(e.P), { entran: contadas * f.suma, recibida: contadas, motivo: motivoDe(contadas, 12), costo });
    }
  }

  seccion("C · Los kilos");
  const f0 = { ...FORMAS["por kilo"], precio: COSTO };
  {
    const f = FORMAS["por kilo"];
    const pesado = await entrega(f, [[10]]);
    await contarEnCorregir(pesado.P, f, 8, 10, { kilos: 31.7 });
    await comprobar("8 piezas que se pesaron: 31,7 kg", pesado, await E.cerrarPorPantalla(pesado.P), { entran: 31.7, recibida: 8, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    for (const [quien, cerrar] of [["la pantalla", E.cerrarPorPantalla], ["el chat", E.cerrarPorChat]]) {
      // El casillero de los kilos abre con los del papel: contar 0 no los deja entrar.
      const cero = await entrega(f, [[10]]);
      await contarEnCorregir(cero.P, f, 0, 10, { kilos: 41 });
      await comprobar(`0 piezas con los kilos del papel puestos, por ${quien}`, cero, await cerrar(cero.P), { entran: 0, recibida: 0, motivo: MOTIVO_DIFERENCIA.FALTANTE });
    }
  }

  {
    // Lo que se cuenta por pieza guarda además sus kilos: los de las 8, no los de las 10.
    const e = await entrega(FORMAS["por pieza"], [[10]]);
    await contarEnCorregir(e.P, FORMAS["por pieza"], 8, 10);
    requerir("se cierra", (await E.cerrarPorPantalla(e.P)).ok === true);
    const { pesoPromedioKg } = await c.productoBase.findUnique({ where: { id: e.p.baseId }, select: { pesoPromedioKg: true } });
    igual("por pieza, contadas 8: los kilos y el peso promedio", [num((await E.detalleDe(e.P)).kgRecibidos), num(pesoPromedioKg)], [36, 4.5]);
  }
  {
    // El papel factura los kilos en la cantidad: 0 piezas contadas, no entra nada.
    const e = await entrega({ ...f0, columna: null }, [[10.94]]);
    await contarEnCorregir(e.P, f0, 0, 10, { kilos: 10.94 });
    await comprobar("la cantidad son los kilos, y no llegó ninguna pieza", e, await E.cerrarPorPantalla(e.P), { entran: 0, recibida: 0, motivo: MOTIVO_DIFERENCIA.FALTANTE });
  }

  seccion("D · Bultos con unidades sueltas: papel 10 bultos de 12");
  for (const [quien, cerrar] of [["la pantalla", E.cerrarPorPantalla], ["el chat", E.cerrarPorChat]]) {
    for (const [unidades, recibida, sueltas] of [[101, 8, 5], [5, 0, 5], [125, 10, 5]]) {
      const e = await entrega(FORMAS["por bulto"], [[10]]);
      const motivo = motivoDe(unidades, 120);
      requerir("se cuenta", (await contar(e.P, unidades, { motivo })).ok === true);
      requerir("se marca", (await marcar(e.P, 0, true)).ok === true);
      await comprobar(`${unidades} unidades, por ${quien}`, e, await cerrar(e.P), { entran: unidades, recibida, motivo });
      igual(`${unidades} unidades: las sueltas guardadas`, num((await E.detalleDe(e.P)).unidadesSueltas), sueltas);
    }
  }

  seccion("E · Un pedido sin factura: se pidieron 10");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [8, 0, 12, null]) {
      const e = await E.pedirSinFactura({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...f.ficha }, 10);
      if (contadas !== null) requerir("se cuenta", (await contar(e.P, contadas * f.ficha.factor, { factor: f.ficha.factor, motivo: motivoDe(contadas, 10) })).ok === true);
      const queda = contadas ?? 10;
      await comprobar(`${forma}: ${contadas === null ? "sin tocar nada" : `contadas ${contadas}`}`, e, await E.cerrarPorPantalla(e.P), { entran: queda * f.suma, recibida: queda, motivo: motivoDe(queda, 10) });
    }
  }
});
