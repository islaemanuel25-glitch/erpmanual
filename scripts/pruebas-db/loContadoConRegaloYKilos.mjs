// LO CONTADO: CON REGALO, PESANDO Y SIN FACTURA (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loContadoConRegaloYKilos
//
// La otra mitad de `loContadoEntra.mjs`, con la misma hoja de verdad.
//
//  A. Con el regalo en renglón aparte, y el costo aceptado que se divide con él.
//  B. Los kilos: los que se pesaron mandan, y de lo que nadie pesó, los del papel
//     en proporción a lo contado, sin guardarse como pesados.
//  C. Por kilo sin peso de referencia: si el papel cobra el kilo, son kilos.
//     Y dicho por el chat, el cero es un cero: con su motivo.
//  D. Un pedido sin factura (solo por la pantalla: el chat exige el papel), y
//     con una foto que no se pudo leer.
//  E. Y lo que dice de él cada lugar: la hoja, la fila, el total y Pedido recibido.

import { correr, igual, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { formasDeRecibir, num } from "./lib/formasDeRecibir.mjs";

const { loQueDiceLaLinea } = await import("../../lib/compras-proveedor/loQueDiceLaLinea.js");
const { loQueEntro, textoDeCantidad, textoDelPrecioPorUnidad } = await import("../../lib/compras-proveedor/loQueEntro.js");
const { sumaDeLosTotales } = await import("../../lib/compras-proveedor/recepcion/listaDeLaRecepcion.js");

await correr({ marca: "ci-contado-kilos", clienteId: 8138, conLocal: true }, async (E) => {
  const { c, noVino, MOTIVO_DIFERENCIA } = E;
  const { COSTO, FORMAS, motivoDe, entrega, entranDe, dicho, contarEnCorregir, comprobar } = formasDeRecibir(E);

  seccion("A · Con regalo en renglón aparte: 10 que se pagan y 2 de regalo");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [10, 0, 12, 13]) {
      const queda = { entran: entranDe(f, contadas), recibida: contadas, motivo: motivoDe(contadas, 12) };
      const porPantalla = await entrega(f, [[10], [2, 0]]);
      await contarEnCorregir(porPantalla.P, contadas, 12);
      await comprobar(`${forma}: contadas ${contadas} de 12, por la pantalla`, porPantalla, await E.cerrarPorPantalla(porPantalla.P), queda);
      const porChat = await entrega(f, [[10], [2, 0]]);
      await comprobar(`${forma}: contadas ${contadas} de 12, por el chat`, porChat, await E.cerrarPorChat(porChat.P, { renglones: dicho(f, contadas, 12).renglones }), { ...queda, entran: dicho(f, contadas, 12).entran });
    }
    const e = await entrega(f, [[10], [2, 0]]);
    await comprobar(`${forma}: sin tocar nada, los dos renglones`, e, await E.cerrarPorPantalla(e.P), { entran: entranDe(f, 12), recibida: 12, motivo: null });
  }

  seccion("A · Y el costo aceptado se divide con el regalo que se contó");
  for (const forma of ["por unidad", "por unidad, con la compra por pieza", "por bulto"]) {
    const f = FORMAS[forma];
    // 10 a $7.200 y 2 de regalo: con las 12, $6.000; con 11, 72.000 / 11.
    for (const [contadas, costo] of [[12, 6000], [11, 6545.45], [10, 7200]]) {
      const e = await entrega(f, [[10, 7200], [2, 0]]);
      await E.moverLaFicha(e.p, 5000);
      await contarEnCorregir(e.P, contadas, 12);
      await E.elegir(e.P, "ACEPTA_FACTURA", { entra: { unidades: contadas * f.ficha.factor, kilos: null } });
      await comprobar(`${forma}: contadas ${contadas} de 12`, e, await E.cerrarPorPantalla(e.P), { entran: contadas * f.suma, recibida: contadas, motivo: motivoDe(contadas, 12), costo });
    }
  }

  seccion("B · Los kilos");
  /** Lo que quedó de los kilos: los cargados antes de cerrar, los de la línea y el peso promedio de la ficha. */
  const promedioDe = async (p) => num((await c.productoBase.findUnique({ where: { id: p.baseId }, select: { pesoPromedioKg: true } })).pesoPromedioKg);
  const { FALTANTE, SOBRANTE } = MOTIVO_DIFERENCIA;
  // 10 piezas que pesan 41: en su columna, o en la cantidad sin decir piezas (Das).
  const PAPELES = {
    "los kilos en su columna": { f: FORMAS["por kilo"], papel: [[10]], deuda: 246000 },
    "los kilos en la cantidad": { f: { ...FORMAS["por kilo"], precio: COSTO, columna: null }, papel: [[41]], deuda: 246000 },
  };
  for (const [cual, { f, papel, deuda }] of Object.entries(PAPELES)) {
    const enLaCantidad = f.columna === null;
    /** `[lo que se hace en la hoja, lo que tiene que quedar]`; `kilos` son los que se escriben. */
    const CASOS = [
      ...(enLaCantidad ? [] : [
        ["8 sin tocar los kilos", [[8]], { entran: 32.8, recibida: 8, motivo: FALTANTE, pesados: null, promedio: 4.1 }],
        ["12 sin tocar los kilos", [[12]], { entran: 49.2, recibida: 12, motivo: SOBRANTE, pesados: null, promedio: 4.1 }],
        ["8, y después 10", [[8], [10]], { entran: 41, recibida: 10, motivo: null, pesados: null, promedio: 4.1 }],
        ["8 pesando 31,7, y después 9 sin pesar de nuevo", [[8, 31.7], [9]], { entran: 31.7, recibida: 9, motivo: FALTANTE, pesados: 31.7, promedio: 3.522 }],
      ]),
      ["8 pesando 31,7", [[8, 31.7]], { entran: 31.7, recibida: 8, motivo: FALTANTE, pesados: 31.7, promedio: 3.963 }],
      ["12 pesando 48,5", [[12, 48.5]], { entran: 48.5, recibida: 12, motivo: SOBRANTE, pesados: 48.5, promedio: 4.042 }],
      ["0", [[0]], { entran: 0, recibida: 0, motivo: FALTANTE, pesados: null, promedio: null }],
    ];
    for (const [paso, conteos, queda] of CASOS) {
      const e = await entrega(f, papel);
      await c.productoBase.update({ where: { id: e.p.baseId }, data: { pesoPromedioKg: null, actualizaPromedioPorRecepcion: true } });
      let hoja = null;
      // Sin piezas en el papel, lo esperado es lo que esos kilos hacen de piezas: 41 ÷ 4.
      for (const [piezas, kilos] of conteos) hoja = await contarEnCorregir(e.P, piezas, enLaCantidad ? 10.25 : 10, { kilos });
      igual(`${cual} · ${paso}: lo que dice la hoja y los kilos cargados por alguien`, [hoja.entra, num((await E.detalleDe(e.P)).kgRecibidos)], [`${String(queda.entran).replace(".", ",")} kg`, queda.pesados]);
      await comprobar(`${cual} · ${paso}: stock, motivo, costo y deuda`, { ...e, P: { ...e.P, total: deuda } }, await E.cerrarPorPantalla(e.P), queda);
      igual(`${cual} · ${paso}: el peso promedio`, await promedioDe(e.p), queda.promedio);
    }
  }
  {
    const e = await entrega(PAPELES["los kilos en la cantidad"].f, [[41]]);
    const { guardado, visto } = await E.enLaHoja(e.P, async (h) => { await h.contar(8); await h.tocar(FALTANTE); await h.tocar("✓ Revisado y seguir"); return h.texto(); });
    igual("los kilos en la cantidad · 8 sin pesar: la hoja pide los kilos y no guarda", [guardado, /Pesá lo que llegó/.test(visto)], [null, true]);
    requerir("se marca que no vino", (await noVino(e.P, 0)).ok === true);
    await comprobar("los kilos en la cantidad · No vino: no entra nada", e, await E.cerrarPorPantalla(e.P), { entran: 0, motivo: null });
  }

  seccion("B · Pesado y desmarcado: entra lo del papel, y el total a pagar sale de eso");
  for (const [cual, { f, papel, deuda }] of Object.entries(PAPELES)) {
    const enLaCantidad = f.columna === null;
    /** Contadas 8 y pesados 33,5, en un papel sin total impreso: lo que se debe sale de lo que entra. */
    const pesada = async (desmarcar = true) => {
      const e = await entrega(f, papel);
      await c.comprobanteProveedor.update({ where: { id: e.P.lineas[0].comprobanteId }, data: { totalLeido: null, estado: "SIN_TOTAL" } });
      await c.comprobanteLinea.update({ where: { id: e.P.lineas[0].id }, data: { costoFinalRenglon: null } });
      await contarEnCorregir(e.P, 8, enLaCantidad ? 10.25 : 10, { kilos: 33.5 });
      if (desmarcar) requerir("se desmarca", (await E.marcar(e.P, 0, false)).ok === true);
      return e;
    };
    const quedo = async (e) => {
      const { entran, deuda: debe } = await E.loQueQuedo(e.p, e.P);
      return [entran, enLaCantidad ? null : num((await E.detalleDe(e.P)).cantidadRecibida), debe];
    };
    const delPapel = [41, enLaCantidad ? null : 10, deuda];
    const loPesado = [33.5, enLaCantidad ? null : 8, 33.5 * COSTO];
    const CIERRES = {
      "por la pantalla": (e) => E.cerrarPorPantalla(e.P),
      "por el chat": (e) => E.cerrarPorChat(e.P),
    };
    for (const [como, cerrar] of Object.entries(CIERRES)) {
      for (const [t, desmarcar, queda] of [["desmarcado", true, delPapel], ["revisado", false, loPesado]]) {
        const e = await pesada(desmarcar);
        const r = await cerrar(e);
        igual(`${cual} · ${t}, ${como}: lo que entra, las piezas y lo que se debe`, [r.ok, ...(await quedo(e))], [true, ...queda]);
      }
    }
    // Lo que se dice al confirmar vale, y no trae de vuelta lo desmarcado.
    const dichos = await pesada();
    const r = await E.cerrarPorChat(dichos.P, { renglones: [{ renglon: 1, kilos: 40.2, ...(enLaCantidad ? { motivo: FALTANTE } : {}) }] });
    igual(`${cual} · desmarcado y dichos 40,2 kg por el chat`, [r.ok, ...(await quedo(dichos))], [true, 40.2, enLaCantidad ? null : 10, 241200]);
    if (!enLaCantidad) {
      const piezas = await pesada();
      const s = await E.cerrarPorChat(piezas.P, { renglones: [{ renglon: 1, cantidad: 10 }] });
      igual(`${cual} · desmarcado y dichas las 10 piezas por el chat: sus kilos son los del papel`, [s.ok, ...(await quedo(piezas))], [true, ...delPapel]);
    }
  }

  {
    // Lo que se cuenta por pieza guarda además sus kilos: los de las 8, no los de las 10.
    const e = await entrega(FORMAS["por pieza"], [[10]]);
    await contarEnCorregir(e.P, 8, 10);
    requerir("se cierra", (await E.cerrarPorPantalla(e.P)).ok === true);
    igual("por pieza, contadas 8: los kilos y el peso promedio", [num((await E.detalleDe(e.P)).kgRecibidos), await promedioDe(e.p)], [36, 4.5]);
  }

  seccion("C · Por kilo sin peso de referencia en la ficha: papel 12 a $8.000");
  {
    // Sin elegir nada, una suba de hasta el 35 % entra sola, como en cualquier producto.
    const f = { ficha: { factor: 1, enKilos: true, ficha: { pesoReferenciaKg: null } }, suma: 1, precio: 8000 };
    for (const contadas of [10.5, 0]) {
      const e = await entrega(f, [[12]]);
      const hoja = await contarEnCorregir(e.P, contadas, 12);
      igual(`contados ${contadas}: lo que dice la hoja`, hoja.entra, `${String(contadas).replace(".", ",")} kg`);
      await comprobar(`contados ${contadas}: entran esos kilos`, e, await E.cerrarPorPantalla(e.P), { entran: contadas, recibida: contadas, motivo: FALTANTE, costo: contadas ? 8000 : COSTO });
    }
    const falto = await entrega(f, [[12]]);
    requerir("se marca que no vino", (await noVino(falto.P, 0)).ok === true);
    await comprobar("No vino: no entra nada", falto, await E.cerrarPorPantalla(falto.P), { entran: 0, motivo: null });

    const acepta = await entrega(f, [[12]]);
    const { visto } = await E.enLaHoja(acepta.P, async (h) => {
      const texto = h.texto();
      await h.tocar(h.elQueDice("Aceptar el precio nuevo"));
      await h.tocar("✓ Revisado y seguir");
      return texto;
    });
    igual("la hoja compara el kilo", /Tenías \$6\.000,00 \/ kg · la factura trae \$8\.000,00 \/ kg/.test(visto), true);
    await comprobar("aceptado el precio: entran los 12 kg y el costo es el del papel", acepta, await E.cerrarPorPantalla(acepta.P), { entran: 12, recibida: 12, motivo: null, costo: 8000 });
  }

  seccion("C · Cero dicho por el chat");
  for (const [cual, { f, papel, deuda }] of Object.entries(PAPELES)) {
    const e = await entrega(f, papel);
    const r = await E.cerrarPorChat(e.P, { renglones: [{ renglon: 1, cantidad: 0, motivo: FALTANTE }] });
    const { aIngresar, kilos, diferenciaContraElPapel, diferenciaContraElPedido } = r.vista.datos?.renglones?.[0]?.cantidad ?? {};
    // Con los kilos en su columna se cuentan piezas, y al lado los kilos.
    igual(`${cual}: dice que entra cero, y cuánto falta`, [aIngresar, kilos, diferenciaContraElPapel, diferenciaContraElPedido], f.columna === null ? [0, undefined, -41, -41] : [0, 0, undefined, -10]);
    await comprobar(`${cual}: no entra nada y queda contado con su motivo`, { ...e, P: { ...e.P, total: deuda } }, r, { entran: 0, recibida: 0, motivo: FALTANTE });
  }

  seccion("D · Un pedido sin factura: se pidieron 10");
  for (const [forma, f] of Object.entries(FORMAS)) {
    for (const contadas of [8, 0, 12, null]) {
      const e = await E.pedirSinFactura({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...f.ficha }, 10);
      if (contadas !== null) await contarEnCorregir(e.P, contadas, 10);
      const queda = contadas ?? 10;
      // Lo que se debe es lo que entró por su costo (2027-01-01). Sin nada que
      // entre no hay cuenta que hacer: se escribe un total, $60.000.
      const deuda = queda * (f.sinPapel ?? f.kilos ?? 1) * COSTO || 60000;
      await comprobar(`${forma}: ${contadas === null ? "sin tocar nada" : `contadas ${contadas}`}`, e, await E.cerrarPorPantalla(e.P), { entran: queda * (f.sinPapel ?? f.suma), recibida: queda, motivo: motivoDe(queda, 10), deuda });
    }
  }

  seccion("D · La foto no se pudo leer y se carga a mano: entra igual y la foto queda");
  {
    const e = await E.pedirSinFactura({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...FORMAS["por unidad"].ficha }, 10);
    const papel = await E.papelSinLeer(e.P);
    await contarEnCorregir(e.P, 8, 10);
    await comprobar("contadas 8", e, await E.cerrarPorPantalla(e.P), { entran: 8, recibida: 8, motivo: motivoDe(8, 10), deuda: 8 * COSTO });
    igual("la foto sigue en el pedido", await c.comprobanteProveedor.count({ where: { id: papel.id, pedidoId: e.P.pedidoId } }), 1);
  }

  seccion("E · Sin factura: la hoja, la fila, el total y Pedido recibido dicen lo que entra");
  {
    const kilo = FORMAS["por kilo"];
    // `[forma, contadas, kilos escritos, cantidad en la fila, en la hoja, total, en Pedido recibido]`
    const CASOS = [
      [kilo, 8, undefined, "32 kg", "32 kg", 192000, "32 kg el kilo"],
      [kilo, 8, 31, "31 kg", "31 kg", 186000, "31 kg el kilo"],
      [kilo, null, undefined, "40 kg", "40 kg", 240000, "40 kg el kilo"],
      [kilo, 0, undefined, "0 kg", "0 kg", 0, "0 kg el kilo"],
      // Lo que no va por kilo sigue en lo que se cuenta, con su presentación.
      [FORMAS["por unidad"], 8, undefined, "8 u", "8 unidades", 48000, "8 piezas cada una"],
      [FORMAS["por bulto"], 8, undefined, "8 PACK x12", "96 unidades", 48000, "8 bultos de 12 cada uno"],
      [FORMAS["por pieza"], 8, undefined, "8 u", "8 unidades", 216000, "8 piezas cada una"],
      [{ ficha: { factor: 1, enKilos: true, ficha: { pesoReferenciaKg: null } } }, 8, undefined, "8 kg", "8 kg", 48000, "8 kg el kilo"],
    ];
    for (const [f, contadas, kilos, enLaFila, enLaHoja, total, recibido] of CASOS) {
      const e = await E.pedirSinFactura({ costo: COSTO, margenes: { dep: 30, local: 40 }, ...f.ficha }, 10);
      const forma = `${Object.keys(FORMAS).find((k) => FORMAS[k] === f) ?? "por kilo sin peso"}, ${contadas ?? "sin tocar"}${kilos ? ` pesando ${kilos}` : ""}`;
      const hoja = contadas === null ? await E.enLaHoja(e.P, async (h) => h.entra()) : { visto: (await contarEnCorregir(e.P, contadas, 10, { kilos })).entra };
      const { filas } = await E.abrirLaPantalla(e.P);
      igual(`${forma}: la fila, la hoja y el total`, [loQueDiceLaLinea(filas[0]).cantidad, hoja.visto, sumaDeLosTotales(filas)], [enLaFila, enLaHoja, total]);
      requerir("se cierra", (await E.cerrarPorPantalla(e.P)).ok === true);
      const [r] = loQueEntro({ sinComprobante: (await E.conciliacionDe(e.P)).sinComprobante }).sinPapel;
      igual(`${forma}: Pedido recibido`, [`${textoDeCantidad(r)} ${textoDelPrecioPorUnidad(r)}`, r.costo, r.total], [recibido, f === FORMAS["por pieza"] ? 27000 : COSTO, total]);
    }
  }
});
