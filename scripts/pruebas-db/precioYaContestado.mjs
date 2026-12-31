// UN PRECIO YA ELEGIDO EN LA RECEPCIÓN NO SE VUELVE A PREGUNTAR (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- precioYaContestado
//
// El caso: un alfajor de $9.600 que el papel trae a $12.000. Se acepta en
// Corregir y "Cerrar la recepción" decía "con el precio sin contestar" y "tu
// costo queda como está". Era falso: al confirmar entraban los $12.000.
//
//  A. Aceptar y dejar el que tenía, con suba mayor, suba menor y baja; por
//     unidad, por bulto, en una línea por unidad de un producto con bulto, por
//     kilo y por pieza; con regalo y sin regalo. Antes de decidir se mira que
//     el aviso salga como siempre; después, que no salga en la pantalla ni en
//     el chat, y que al confirmar entren el costo, el stock y la deuda de siempre.
//  B. Cambia el costo de la ficha después de decidir: se vuelve a preguntar,
//     también si se movió poco, y lo que se elige de nuevo es lo que queda.
//  C. Cambia lo contado, el papel o el regalo: se vuelve a preguntar.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { costoPropioParaDecidir, FILTRO, pasaFiltro } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { quePasaConLoQueQueda, resumenDelCierre, textoDeLoQueQueda } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";

const { ACEPTA_FACTURA, DEJA_EL_MIO } = DECISION_DE_PRECIO;
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };

await correr({ marca: "ci-ya-contestado", clienteId: 8131 }, async (E) => {
  const { c, dep, renglon, filasDe, elegirPrecio } = E;

  const elPago = async (P) => (await filasDe(P)).find((f) => f.bonificado !== true);
  const elegir = async (P, decision, entra = null) => {
    const r = await elegirPrecio(P, await elPago(P), decision, entra);
    requerir("se guarda lo elegido", r.ok === true, json(r).slice(0, 400));
  };
  const moverLaFicha = async (p, costo) => {
    await c.productoBase.update({ where: { id: p.baseId }, data: { precio_costo: costo } });
    await c.productoLocal.update({ where: { id: p.plId }, data: { precio_costo: costo } });
  };

  /** Lo que se dice del precio, en la pantalla y en las dos herramientas del chat. */
  async function loQueSeDice(P) {
    const filas = await filasDe(P);
    const r = resumenDelCierre({ filas });
    const args = { recepcion: P.pedidoId, localId: dep.id };
    const v = await E.herramienta("previsualizar_confirmar_recepcion", args);
    const q = await E.herramienta("consultar_recepcion_preparada", args);
    requerir("consultar_recepcion_preparada contesta", !q.error, q.texto.slice(0, 300));
    const i = filas.findIndex((f) => f.bonificado !== true);
    return {
      pantalla: r.preciosSinContestar,
      previsualizar: v.datos?.preciosSinContestar ?? null,
      consultar: q.datos.resumen.preciosSinContestar,
      eligio: [v.datos?.renglones?.[i]?.costo?.yaContestado ?? null, q.datos.renglones[i].costo.yaContestado],
      distinta: pasaFiltro(filas[i], FILTRO.REVISAR),
      avisa: /sin contestar/.test(textoDeLoQueQueda(r) ?? "") || quePasaConLoQueQueda(r).some((x) => /costo queda como está/.test(x)),
      aviso: v.datos?.renglones?.[i]?.costo?.cambiaLoElegido ?? null,
    };
  }

  async function contestado(t, P, que) {
    const d = await loQueSeDice(P);
    igual(`${t}: nadie dice que falta contestar`, [d.pantalla, d.consultar, d.avisa], [0, 0, false]);
    if (d.previsualizar !== null) igual(`${t}: el chat, al confirmar, tampoco`, [d.previsualizar, d.eligio], [0, [que, que]]);
    ok(`${t}: no está en "Distintas"`, d.distinta === false);
    return d;
  }
  async function seVuelveAPreguntar(t, P) {
    const d = await loQueSeDice(P);
    igual(`${t}: se vuelve a preguntar`, [d.pantalla, d.consultar, d.avisa, d.eligio[1]], [1, 1, true, "sin contestar"]);
  }

  seccion("A · Lo elegido queda contestado, y entra lo de siempre");
  const KILO = { enKilos: true, factor: 1 };
  const porKilo = (p, kilos, precio) => renglon(p, kilos, precio, { enQueViene: "kilo" });
  // [nombre, ficha, costo del ERP, renglones, lo que queda al aceptar, unidades, ¿pregunta antes?]
  const FORMAS = [
    ["por unidad, suba mayor", { factor: 1 }, 9600, (p) => [renglon(p, 5, 12000)], 12000, 5, true],
    ["por unidad, suba menor", { factor: 1 }, 1000, (p) => [renglon(p, 5, 1050)], 1050, 5, true],
    ["por unidad, baja grande", { factor: 1 }, 1000, (p) => [renglon(p, 5, 800)], 800, 5, true],
    // Una baja chica no pregunta en la tarjeta: "✓ Coincide" deja el que tenía.
    ["por unidad, baja chica", { factor: 1 }, 1000, (p) => [renglon(p, 5, 950)], 950, 5, true],
    ["por bulto, suba mayor", { factor: 6 }, 45000, (p) => [renglon(p, 5, 55000, DE_6)], 55000, 30, true],
    ["por bulto, suba menor", { factor: 6 }, 45000, (p) => [renglon(p, 5, 46000, DE_6)], 46000, 30, true],
    ["por bulto con regalo", { factor: 6 }, 42900, (p) => [renglon(p, 5, 59718.55, DE_6), renglon(p, 1, 0, DE_6)], 49765.46, 36, true],
    ["por unidad con regalo, y la división no da exacta", { factor: 1 }, 1100, (p) => [renglon(p, 5, 1520), renglon(p, 1, 0)], 1266.67, 6, true],
    ["por unidad de un producto con bulto", { factor: 6 }, 5500, (p) => [renglon(p, 18, 1100)], 6600, 18, true],
    // Por kilo y sin regalo, el cierre no escribe el costo aceptado (`precioDeLaLectura`
    // da null sin unidad). Ya era así antes de esta tanda, que no cambia lo que se
    // escribe: se anota lo que pasa hoy.
    ["por kilo, suba mayor", KILO, 4900, (p) => [porKilo(p, 10, 6000)], 4900, 10, true],
    ["por kilo con regalo", KILO, 4900, (p) => [porKilo(p, 10, 6000), porKilo(p, 2, 0)], 5000, 12, true],
  ];
  for (const [t, ficha, erp, papel, acepta, entran, pregunta] of FORMAS) {
    for (const decision of [ACEPTA_FACTURA, DEJA_EL_MIO]) {
      const que = decision === ACEPTA_FACTURA ? "papel" : "erp";
      const nombre = `${t}, ${que === "papel" ? "aceptado" : "dejado"}`;
      const p = await E.producto({ costo: erp, ...ficha });
      const P = await E.preparar(papel(p));
      const antes = await loQueSeDice(P);
      igual(`${nombre}: sin decidir, el aviso sale igual que siempre`, [antes.pantalla > 0, antes.avisa], [pregunta, pregunta]);
      await elegir(P, decision);
      await contestado(nombre, P, que);
      const r = await E.cerrarPorPantalla(P);
      requerir(`${nombre}: se cierra`, r.ok === true, json(r).slice(0, 500));
      const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId } });
      igual(`${nombre}: costo, stock y deuda`, [await E.costoDe(p), await E.stockDe(p), n(cuenta?.total)], [que === "papel" ? acepta : erp, entran, P.total]);
    }
  }

  seccion("A · Por el chat, lo elegido en la pantalla se respeta o se avisa");
  {
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    await elegir(P, ACEPTA_FACTURA);
    const d = await contestado("aceptado", P, "papel");
    igual("aceptado, el chat no avisa ningún cambio", d.aviso, null);
    const r = await E.cerrarPorChat(P);
    requerir("se confirma por el chat", r.ok === true, r.texto?.slice(0, 400));
    igual("y entra lo aceptado", await E.costoDe(p), 12000);
  }
  {
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    await elegir(P, DEJA_EL_MIO);
    const d = await contestado("dejado", P, "erp");
    ok("dejado, el chat avisa que por defecto va el más alto", /ya se eligió dejar el costo del ERP/.test(d.aviso ?? ""), json(d.aviso));
    const r = await E.cerrarPorChat(P, { renglones: [{ renglon: 1, costo: "erp" }] });
    requerir("se confirma por el chat dejando el del ERP", r.ok === true, r.texto?.slice(0, 400));
    igual("y el costo no se toca", await E.costoDe(p), 9600);
  }
  {
    // Cambió de idea: primero aceptó y después dejó el suyo.
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    await elegir(P, ACEPTA_FACTURA);
    await elegir(P, DEJA_EL_MIO);
    await contestado("aceptado y después dejado", P, "erp");
    const r = await E.cerrarPorPantalla(P);
    requerir("se cierra", r.ok === true, json(r).slice(0, 400));
    igual("queda el que tenía", await E.costoDe(p), 9600);
  }

  seccion("B · Se movió el costo de la ficha después de elegir");
  for (const [t, erp, papel, otro] of [
    ["suba mayor", 9600, 12000, 10000],
    ["suba menor, y la ficha se movió poco", 1000, 1050, 1010],
    ["baja grande", 1000, 800, 1100],
  ]) {
    for (const decision of [ACEPTA_FACTURA, DEJA_EL_MIO]) {
      const nombre = `${t}, ${decision === ACEPTA_FACTURA ? "aceptado" : "dejado"}`;
      const p = await E.producto({ costo: erp, factor: 1 });
      const P = await E.preparar([renglon(p, 5, papel)]);
      await elegir(P, decision);
      await moverLaFicha(p, otro);
      await seVuelveAPreguntar(nombre, P);
      igual(`${nombre}: contra ${decision === ACEPTA_FACTURA ? "el costo de hoy" : "el del pedido"}`, n(costoPropioParaDecidir(await elPago(P))), decision === ACEPTA_FACTURA ? otro : erp);
      await elegir(P, decision);
      await contestado(`${nombre}, elegido de nuevo`, P, decision === ACEPTA_FACTURA ? "papel" : "erp");
      const r = await E.cerrarPorPantalla(P);
      requerir(`${nombre}: se cierra`, r.ok === true, json(r).slice(0, 400));
      igual(`${nombre}: queda lo elegido`, await E.costoDe(p), decision === ACEPTA_FACTURA ? papel : otro);
    }
  }
  {
    // Otra recepción del mismo producto entró primero, con el mismo precio.
    const p = await E.producto({ costo: 9600, factor: 1 });
    const [P, Q] = [await E.preparar([renglon(p, 5, 12000)]), await E.preparar([renglon(p, 3, 12000)])];
    await elegir(P, ACEPTA_FACTURA);
    await elegir(Q, ACEPTA_FACTURA);
    requerir("la otra se cierra", (await E.cerrarPorPantalla(Q)).ok === true);
    igual("la ficha ya tiene ese costo: no hay nada que preguntar", (await loQueSeDice(P)).pantalla, 0);
  }

  seccion("C · Cambia lo contado, el papel o el regalo");
  {
    const p = await E.producto({ costo: 45000, factor: 6 });
    const P = await E.preparar([renglon(p, 5, 59718.55, DE_6), renglon(p, 1, 0, DE_6)]);
    await elegir(P, ACEPTA_FACTURA);
    await contestado("con regalo, aceptado", P, "papel");
    // Lo contado vale con el renglón revisado, que es como lo deja la hoja.
    requerir("se marca", (await E.marcar(P, 0, true)).ok === true);
    requerir("se cuentan 5 bultos", (await E.contar(P, 30, { factor: 6 })).ok === true);
    await seVuelveAPreguntar("se contó que el regalo no vino", P);
    await elegir(P, ACEPTA_FACTURA);
    await contestado("aceptado con lo contado", P, "papel");
    igual("el costo del papel es el sin dividir", costoQueProponeElPapel(await elPago(P)), 59718.55);
  }
  for (const decision of [ACEPTA_FACTURA, DEJA_EL_MIO]) {
    const nombre = decision === ACEPTA_FACTURA ? "aceptado" : "dejado";
    const p = await E.producto({ costo: 45000, factor: 6 });
    const P = await E.preparar([renglon(p, 5, 59718.55, DE_6), renglon(p, 1, 0, DE_6)]);
    await elegir(P, decision);
    requerir("el regalo en «No vino»", (await E.noVino(P, 1)).ok === true);
    await seVuelveAPreguntar(`${nombre}, y el regalo no vino`, P);
  }
  {
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    await elegir(P, ACEPTA_FACTURA);
    // Llega otro papel de la misma entrega con el producto a otro precio.
    const Q = await E.sumarPapel(P, [renglon(p, 5, 13000)]);
    await seVuelveAPreguntar("otro papel cambió el precio", Q);
    igual("y el que se propone es el de los dos papeles", costoQueProponeElPapel(await elPago(Q)), 12500);
  }
});
