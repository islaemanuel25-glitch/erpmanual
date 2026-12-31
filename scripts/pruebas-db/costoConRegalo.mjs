// EL COSTO SE DIVIDE CON LO QUE VINO GRATIS, CONTRA LA BASE (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- costoConRegalo
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// La regla de Emanuel: 5 bultos de 6 pagos a $59.718,55 y 1 de regalo dejan el
// bulto en $49.765,46. Cada caso se cierra dos veces, una con las rutas de la
// hoja y otra con las herramientas del chat, y se mira lo mismo en las dos: el
// costo, el precio de venta del depósito (40 %) y del local (60 %), las
// unidades que entraron y la deuda.
//
//  A. 5 + 1, con el regalo a $0 y a $0,01, antes y después del pago; con el ERP
//     más bajo se propone subir, con el ERP más alto dejar el que tenía.
//  B. 18 + 6, 3 + 3, 100 + 20 y 9 + 1; por unidad, por bulto y por kilo.
//  C. Qué regalo divide si no llegó todo, y cambiar lo contado después de
//     aceptar: se vuelve a preguntar.
//  D. Varios pagos, varios regalos y varios papeles; escalas distintas y un
//     papel sin leer.
//  E. Regalo de otro producto, regalo sin pago y entrega sin regalos.
//  G. La ganancia: lo que se pagó contra tu precio por todo lo que entra.
//  F. El producto nuevo, creado desde el papel.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { costoPropioParaDecidir, hayDiferenciaDePrecio, hayQueDecidirElPrecio, saltoDePrecioAceptable } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { textoDelBonificado } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { costoQueProponeElPapel, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";
import { gananciaDelDeposito } from "@/lib/compras-proveedor/gananciaDelDeposito";
import { decisionDeCostoSugerida } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";
import { conElRegaloDelProductoNuevo, costoDelRenglonParaElAlta } from "@/lib/compras-proveedor/altaDesdeElPapel";

const PAGO = 59718.55;
const DIVIDIDO = 49765.46;
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };
const MARGENES = { dep: 40, local: 60 };
const pesos = (x) => Math.round(x * 100) / 100;

await correr({ marca: "ci-costo-regalo", clienteId: 8104, conLocal: true }, async (E) => {
  const { c, dep, local, renglon, marcar, contar, noVino, filasDe, elegirPrecio, MOTIVO_DIFERENCIA } = E;
  const producto = (costo, extra) => E.producto({ costo, factor: 6, margenes: MARGENES, ...extra });

  /**
   * «Revisado y seguir» en el renglón pago: con lo contado a la vista se elige el
   * precio —lo que viene marcado, o lo que se diga— y se marca. Devuelve lo que
   * venía marcado.
   */
  async function revisarElPago(P, { contado = null, kilos = null, elegir = "marcado", factor = 6, motivo } = {}) {
    const i = P.lineas.findIndex((l) => n(l.netoUnitario) > 1);
    const fila = filaConLoContado((await filasDe(P)).find((f) => f.lineaId === P.lineas[i].id), kilos ?? contado);
    const papel = costoQueProponeElPapel(fila);
    const tuyo = n(costoPropioParaDecidir(fila));
    const { elMasAlto } = decisionDeCostoSugerida({ papel, tuyo, variacionPct: fila.variacionNormalPct, factorPack: fila.factorPack });
    if (hayDiferenciaDePrecio(fila) || saltoDePrecioAceptable(fila)) {
      const cual = elegir === "marcado" ? elMasAlto : elegir;
      const r = await elegirPrecio(P, fila, cual === "papel" ? DECISION_DE_PRECIO.ACEPTA_FACTURA : DECISION_DE_PRECIO.DEJA_EL_MIO, contado === null && kilos === null ? null : { unidades: contado, kilos });
      requerir("se guarda lo elegido", r.ok === true, json(r).slice(0, 400));
    }
    if (contado !== null || kilos !== null) requerir("se guarda lo contado", (await contar(P, contado, { factor, kilos, motivo })).ok === true);
    requerir("se marca", (await marcar(P, i, true)).ok === true);
    return elMasAlto;
  }

  /** Lo que quedó: costo, venta del depósito y del local, unidades y deuda. */
  async function loQueQuedo(p, P) {
    const { locales, precio_costo } = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { precio_costo: true, locales: { select: { localId: true, precio_costo: true, precio_venta: true } } } });
    const de = (u) => locales.find((l) => l.localId === u.id);
    const cuenta = await c.cuentaPorPagarProveedor.findUnique({ where: { pedidoProveedorId: P.pedidoId } });
    igual("el costo de cada ubicación es el de la ficha", [n(de(dep).precio_costo), n(de(local).precio_costo)], [n(precio_costo), n(precio_costo)]);
    return { costo: n(precio_costo), venta: n(de(dep).precio_venta), ventaLocal: n(de(local).precio_venta), entran: await E.stockDe(p), deuda: n(cuenta?.total) };
  }
  const esperado = (costo, entran, deuda) => ({ costo, venta: pesos(costo * 1.4), ventaLocal: pesos(costo * 1.6), entran, deuda: pesos(deuda) });

  /**
   * Un caso, por la pantalla y por el chat.
   *
   * @param erp       el costo del ERP
   * @param papeles   `(p) => [[renglones], [renglones]…]`
   * @param elegir    "marcado" —lo que viene marcado—, "papel" o "erp"
   * @param contado   las unidades que llegaron, si no son las del papel
   * @param faltan    los renglones en «No vino»
   * @param queda     `[costo, entran]`; `marcado`, lo que tiene que venir marcado
   */
  async function caso(t, { erp, ficha = {}, papeles, elegir = "marcado", contado = null, kilos = null, faltan = [], motivo = MOTIVO_DIFERENCIA.FALTANTE, queda, deuda, marcado = null }) {
    for (const quien of ["pantalla", "chat"]) {
      const p = await producto(erp, ficha);
      const [primero, ...otros] = papeles(p);
      let P = await E.preparar(primero);
      for (const papel of otros) P = await E.sumarPapel(P, papel);
      for (const i of faltan) requerir(`${t}: «No vino»`, (await noVino(P, i)).ok === true);
      let r;
      const factor = ficha.factor ?? 6;
      if (quien === "pantalla") {
        const venia = await revisarElPago(P, { contado, kilos, elegir, factor, motivo });
        if (marcado) igual(`${t}: viene marcado`, venia, marcado);
        r = await E.cerrarPorPantalla(P);
      } else {
        const renglonPago = 1 + (await filasDe(P)).findIndex((f) => f.bonificado !== true && f.noVino !== true);
        const cuanto = kilos !== null ? { kilos } : contado !== null ? { cantidad: Math.floor(contado / factor), sueltas: contado % factor } : null;
        r = await E.cerrarPorChat(P, {
          ...(elegir === "marcado" ? {} : { costoMasivo: elegir }),
          ...(cuanto ? { renglones: [{ renglon: renglonPago, ...cuanto, motivo }] } : {}),
        });
      }
      requerir(`${t}: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 700));
      igual(`${t}, por ${quien}`, await loQueQuedo(p, P), esperado(queda[0], queda[1], deuda));
    }
  }

  const cinco = (p) => renglon(p, 5, PAGO, DE_6);
  const uno = (p, precio = 0) => renglon(p, 1, precio, DE_6);
  const DEUDA = PAGO * 5;

  seccion("A · 5 + 1 en bultos de 6");
  for (const precio of [0, 0.01]) {
    for (const antes of [false, true]) {
      await caso(`regalo a $${precio}, ${antes ? "antes" : "después"} del pago`, {
        erp: 42900, papeles: (p) => [antes ? [uno(p, precio), cinco(p)] : [cinco(p), uno(p, precio)]],
        marcado: "papel", queda: [DIVIDIDO, 36], deuda: DEUDA + precio,
      });
    }
  }
  const cincoMasUno = (p) => [[cinco(p), uno(p)]];
  await caso("con el ERP en 55.000 viene marcado dejar el que tenía", { erp: 55000, papeles: cincoMasUno, marcado: "tuyo", queda: [55000, 36], deuda: DEUDA });
  await caso("y eligiendo bajar queda el dividido", { erp: 55000, papeles: cincoMasUno, elegir: "papel", queda: [DIVIDIDO, 36], deuda: DEUDA });
  {
    const p = await producto(42900);
    const P = await E.preparar(cincoMasUno(p)[0]);
    const v = await E.herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: dep.id });
    const [pago, regalo] = v.datos.renglones;
    igual("la previsualización muestra el dividido y avisa la variación", [pago.costo.delPapel, pago.costo.queda, pago.costo.fueraDeLaVariacion], [DIVIDIDO, DIVIDIDO, { diferenciaPct: 16, variacionNormalPct: 10 }]);
    const DE_DONDE = "5 pagas + 1 de regalo → queda $49.765,46 el bulto, $8.294,24 la unidad";
    const liso = (x) => x?.replace(/\u00a0/g, " ");
    igual("y de dónde sale", liso(pago.costo.conRegalo), DE_DONDE);
    igual("el de regalo queda con el mismo costo", regalo.costo.queda, DIVIDIDO);
    const q = await E.herramienta("consultar_recepcion_preparada", { recepcion: P.pedidoId, localId: dep.id });
    ok("consultar_recepcion_preparada lo muestra también", liso(q.texto).includes(DE_DONDE) && q.texto.includes(String(DIVIDIDO)), q.texto.slice(0, 900));
    await revisarElPago(P);
    const filas = await filasDe(P);
    igual("decidido el pago, no queda ninguna decisión en el de regalo", hayQueDecidirElPrecio(filas[1]) || saltoDePrecioAceptable(filas[1]), false);
    ok("y el de regalo dice cuánto entra y el costo elegido", /Entra 1 .*\$\s?49\.765,46/.test(textoDelBonificado(filas[1])), textoDelBonificado(filas[1]));
    igual("y la línea del pedido tiene el costo que se mostró", n((await E.detalleDe(P)).precioCosto), DIVIDIDO);
  }

  seccion("B · Otras cantidades, por unidad, por bulto y por kilo");
  const suelto = { factor: 1 };
  for (const [pagas, regalo, precio, costo] of [[18, 6, 1000, 750], [3, 3, 1000, 500], [100, 20, 1200, 1000]]) {
    await caso(`${pagas} + ${regalo} por unidad`, {
      erp: costo * 0.95, ficha: suelto, papeles: (p) => [[renglon(p, pagas, precio), renglon(p, regalo, 0)]], queda: [costo, pagas + regalo], deuda: pagas * precio,
    });
  }
  // El ERP lleva el costo del bulto y el papel cobra la unidad.
  await caso("18 + 6 unidades de un producto por bulto", {
    erp: 5500, papeles: (p) => [[renglon(p, 18, 1000), renglon(p, 6, 0)]], elegir: "papel", queda: [4500, 24], deuda: 18000,
  });
  await caso("9 + 1 por bulto", { erp: 50000, papeles: (p) => [[renglon(p, 9, 60000, DE_6), renglon(p, 1, 0, DE_6)]], queda: [54000, 60], deuda: 540000 });
  const KILO = { enKilos: true, factor: 1 };
  const porKilo = (p, kilos, precio) => renglon(p, kilos, precio, { enQueViene: "kilo" });
  await caso("10 kilos y 2 de regalo", { erp: 4900, ficha: KILO, papeles: (p) => [[porKilo(p, 10, 6000), porKilo(p, 2, 0)]], queda: [5000, 12], deuda: 60000 });
  await caso("10 kilos y 2 de regalo, llegaron 11", { erp: 4900, ficha: KILO, kilos: 11, papeles: (p) => [[porKilo(p, 10, 6000), porKilo(p, 2, 0)]], queda: [5454.55, 11], deuda: 60000 });

  seccion("C · Divide solo el regalo que entró");
  for (const [contado, costo] of [[36, DIVIDIDO], [30, PAGO], [24, PAGO], [42, DIVIDIDO]]) {
    await caso(`contados ${contado / 6} bultos`, {
      erp: 45000, papeles: cincoMasUno, contado, elegir: "papel", queda: [costo, contado], deuda: DEUDA,
      motivo: contado > 36 ? MOTIVO_DIFERENCIA.SOBRANTE ?? MOTIVO_DIFERENCIA.FALTANTE : contado < 36 ? MOTIVO_DIFERENCIA.FALTANTE : undefined,
    });
  }
  await caso("el regalo en «No vino»", { erp: 45000, papeles: cincoMasUno, faltan: [1], elegir: "papel", queda: [PAGO, 30], deuda: DEUDA });
  for (const quien of ["pantalla", "chat"]) {
    const cerrar = quien === "pantalla" ? E.cerrarPorPantalla : E.cerrarPorChat;
    {
      const p = await producto(45000);
      const P = await E.preparar(cincoMasUno(p)[0]);
      requerir("el pago en «No vino»", (await noVino(P, 0)).ok === true);
      const r = await cerrar(P);
      requerir(`pago en «No vino»: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
      const q = await loQueQuedo(p, P);
      igual(`pago en «No vino»: el costo no se toca, por ${quien}`, [q.costo, q.entran], [45000, 6]);
    }
    {
      const p = await producto(45000);
      const P = await E.preparar(cincoMasUno(p)[0]);
      requerir("se cuenta 0", (await contar(P, 0, { factor: 6 })).ok === true);
      requerir("se marca", (await marcar(P, 0, true)).ok === true);
      const r = await cerrar(P);
      requerir(`contado 0: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
      const q = await loQueQuedo(p, P);
      igual(`contado 0: el costo no se toca, por ${quien}`, [q.costo, q.entran], [45000, 0]);
    }
    {
      // Se aceptó con el regalo adentro y después se contó que no vino.
      const p = await producto(45000);
      const P = await E.preparar(cincoMasUno(p)[0]);
      await revisarElPago(P);
      igual("queda aceptado el dividido", n((await E.detalleDe(P)).precioCosto), DIVIDIDO);
      requerir("se cuentan 5", (await contar(P, 30, { factor: 6 })).ok === true);
      const [pago] = await filasDe(P);
      igual("se vuelve a preguntar, con el costo de ahora", [hayQueDecidirElPrecio(pago), costoQueProponeElPapel(pago)], [true, PAGO]);
      if (quien === "pantalla") {
        const sin = await cerrar(P);
        ok("sin elegir de nuevo no se cierra, y dice qué hacer", sin.ok !== true && /59\.718,55/.test(sin.error ?? "") && /elegí/.test(sin.error ?? ""), json(sin).slice(0, 400));
        igual("y no entró nada", [await E.stockDe(p), await E.costoDe(p)], [0, 45000]);
        await revisarElPago(P, { contado: 30, elegir: "papel" });
      }
      const r = await cerrar(P);
      requerir(`contado después de aceptar: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 500));
      igual(`contado después de aceptar: queda el que se mostró, por ${quien}`, await loQueQuedo(p, P), esperado(PAGO, 30, DEUDA));
    }
  }

  seccion("D · Varios pagos, varios regalos y varios papeles");
  await caso("dos pagos en la misma escala y un regalo", { erp: 45000, papeles: (p) => [[renglon(p, 2, PAGO, DE_6), renglon(p, 3, PAGO, DE_6), uno(p)]], queda: [DIVIDIDO, 36], deuda: DEUDA });
  await caso("dos regalos", { erp: 40000, papeles: (p) => [[cinco(p), uno(p), uno(p)]], queda: [42656.11, 42], deuda: DEUDA });
  await caso("el regalo en otro papel", { erp: 45000, papeles: (p) => [[cinco(p)], [uno(p, 0.01)]], queda: [DIVIDIDO, 36], deuda: DEUDA + 0.01 });
  for (const quien of ["pantalla", "chat"]) {
    const cerrar = quien === "pantalla" ? E.cerrarPorPantalla : E.cerrarPorChat;
    const p = await producto(55000);
    // El mismo producto por bulto y por unidad: no hay un costo solo.
    const P = await E.preparar([cinco(p), renglon(p, 12, 10000), uno(p)]);
    const filas = await filasDe(P);
    igual("escalas distintas: nadie propone costo", filas.map((f) => [f.sinJuntar, f.costoConRegalo ?? null]), filas.map(() => [true, null]));
    const r = await cerrar(P, quien === "chat" ? { costoMasivo: "erp" } : undefined);
    requerir(`escalas distintas: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 500));
    const q = await loQueQuedo(p, P);
    igual(`escalas distintas: el costo no se toca, por ${quien}`, [q.costo, q.entran], [55000, 48]);
  }
  {
    const p = await producto(45000);
    const P = await E.preparar(cincoMasUno(p)[0]);
    await E.papelSinLeer(P);
    const [pago] = await filasDe(P);
    igual("falta leer un papel: no se propone ni se acepta", [pago.faltaLeerUnPapel, hayDiferenciaDePrecio(pago), saltoDePrecioAceptable(pago)], [true, false, false]);
    const v = await E.herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: dep.id });
    ok("y el chat no la confirma", !v.datos?.confirmacionId, v.texto.slice(0, 300));
  }

  seccion("E · Lo que no divide");
  await caso("sin regalos, como siempre", { erp: 55000, papeles: (p) => [[cinco(p)]], marcado: "papel", queda: [PAGO, 30], deuda: DEUDA });
  await caso("sin regalos y contado de menos, como siempre", { erp: 55000, papeles: (p) => [[cinco(p)]], contado: 24, queda: [PAGO, 24], deuda: DEUDA });
  for (const quien of ["pantalla", "chat"]) {
    const cerrar = quien === "pantalla" ? E.cerrarPorPantalla : E.cerrarPorChat;
    // El regalado no tiene ningún pago en la entrega (Arcor #582).
    const [pagado, regalado] = [await producto(55000), await producto(30000)];
    const P = await E.preparar([cinco(pagado), renglon(regalado, 6, 0)]);
    await revisarElPago(P);
    const r = await cerrar(P);
    requerir(`regalo de otro producto: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 500));
    igual(`regalo de otro producto: el pago no se divide, por ${quien}`, await loQueQuedo(pagado, P), esperado(PAGO, 30, DEUDA));
    igual(`y el regalado entra con su costo, por ${quien}`, await loQueQuedo(regalado, P), esperado(30000, 6, DEUDA));
  }

  seccion("G · La ganancia: lo que se pagó contra todo lo que entra");
  for (const [elegir, aTusPrecios] of [["erp", 80000], ["papel", 63000]]) {
    // 3 pagas a $21.000 y 1 de regalo, con el costo en $20.000. Aceptado el
    // dividido, ese producto da ganancia cero.
    const p = await producto(20000, { factor: 1 });
    const P = await E.preparar([renglon(p, 3, 21000), renglon(p, 1, 0)]);
    const cuenta = async () => {
      const g = await E.conciliacionDe(P);
      const r = gananciaDelDeposito(g.grupos.flatMap((x) => x.filas), { totalDelPapel: g.grupos[0].comprobante.totalDelPapel });
      return [r.factura, r.interno, r.ganancia, r.productosEnLaCuenta, r.productos, r.esLaResta];
    };
    igual("antes de decidir", await cuenta(), [63000, 80000, 17000, 1, 1, true]);
    await revisarElPago(P, { elegir });
    const espero = [63000, aTusPrecios, aTusPrecios - 63000, 1, 1, true];
    igual(`eligiendo ${elegir}, en la lista`, await cuenta(), espero);
    const r = await E.cerrarPorPantalla(P);
    requerir("se cierra", r.ok === true, json(r).slice(0, 400));
    igual(`eligiendo ${elegir}, en el pedido recibido`, await cuenta(), espero);
  }

  seccion("F · El producto nuevo, creado desde el papel");
  for (const quien of ["pantalla", "chat"]) {
    const cerrar = quien === "pantalla" ? E.cerrarPorPantalla : E.cerrarPorChat;
    const nuevo = { codigo: `NUEVO-${quien}-${Date.now()}`, nombre: `FERNET DE LA CASA ${quien}` };
    const renglones = [cinco(nuevo), uno(nuevo)];
    const P = await E.preparar(renglones);
    const filas = await filasDe(P);
    igual("todavía no es de ningún producto", filas.map((f) => f.productoBaseId ?? null), [null, null]);
    igual("el alta propone el dividido", costoDelRenglonParaElAlta(filas[0]), DIVIDIDO);
    const p = await producto(costoDelRenglonParaElAlta(conElRegaloDelProductoNuevo(filas)[0]));
    for (const l of P.lineas) {
      const r = await E.vincular(P, l, p);
      requerir("se vincula el renglón", r.ok === true, json(r).slice(0, 400));
    }
    const Q = { ...P, ...(await E.leerEntrega(P.pedidoId)) };
    igual("los dos renglones van a la misma línea", new Set(Q.lineas.map((l) => l.pedidoDetalleId)).size, 1);
    const [pago] = await filasDe(Q);
    igual("no hay ningún precio que decidir", [hayDiferenciaDePrecio(pago), costoQueProponeElPapel(pago)], [false, DIVIDIDO]);
    const r = await cerrar(Q);
    requerir(`producto nuevo: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 500));
    igual(`producto nuevo, por ${quien}`, await loQueQuedo(p, Q), esperado(DIVIDIDO, 36, DEUDA));
  }
});
