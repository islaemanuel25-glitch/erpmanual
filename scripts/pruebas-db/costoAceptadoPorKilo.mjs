// EL COSTO ACEPTADO LLEGA AL PRODUCTO, O EL CIERRE LO DICE (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- costoAceptadoPorKilo
//
// El caso: el Queso Azul Vanguard se pesa y el papel factura 2,08 kg. Se aceptó
// $16.386,45 el kilo, se cerró, y la ficha siguió en $15.455,05: con la cantidad
// en kilos no hay bulto que decidir, y el cierre leía esa falta de unidad como
// "sin decidir".
//
//  A. Por kilo, por la pantalla y por el chat: suba, suba menor, baja, dejar el
//     que tenía, con regalo, los kilos en su propia columna y contando otros
//     kilos. En cada uno: costo, venta del depósito y de un local, stock y deuda.
//  B. El fiambre por pieza de peso fijo, por unidad y por bulto: lo de siempre.
//  C. Lo aceptado que no va a entrar frena el cierre, dice qué producto es y no
//     entra nada; y los casos en que no tiene que frenar.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { precioDeUnaUnidad } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";

const { ACEPTA_FACTURA, DEJA_EL_MIO } = DECISION_DE_PRECIO;
const MARGENES = { dep: 30, local: 40 };
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };
const pesos = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

await correr({ marca: "ci-aceptado-kilo", clienteId: 8132, conLocal: true }, async (E) => {
  const { c, renglon, filasDe, elegirPrecio, contar, marcar, noVino, loQueQuedo, MOTIVO_DIFERENCIA } = E;
  const producto = (costo, ficha = { factor: 1 }) => E.producto({ costo, margenes: MARGENES, ...ficha });
  const KILO = { enKilos: true, factor: 1 };
  const porKilo = (p, kilos, precio) => renglon(p, kilos, precio, { enQueViene: "kilo" });
  /** Lo que queda: la venta se recalcula solo si el costo cambió. */
  const esperado = (costo, entran, deuda) => ({ costo, venta: pesos(costo * 1.3), ventaLocal: pesos(costo * 1.4), entran, deuda: pesos(deuda) });

  const elPago = async (P, i = 0) => (await filasDe(P)).filter((f) => f.bonificado !== true)[i];
  const elegir = async (P, decision, { i = 0, entra = null } = {}) => {
    const r = await elegirPrecio(P, await elPago(P, i), decision, entra);
    requerir("se guarda lo elegido", r.ok === true, json(r).slice(0, 400));
  };
  const moverLaFicha = async (p, costo) => {
    await c.productoBase.update({ where: { id: p.baseId }, data: { precio_costo: costo } });
    await c.productoLocal.updateMany({ where: { baseId: p.baseId }, data: { precio_costo: costo } });
  };

  /**
   * Un caso, por la pantalla y por el chat.
   *
   * @param papel   `(p) => [renglones]`
   * @param elige   "papel" o "erp"
   * @param peso    los kilos en su propia columna, como los guarda el lector de fotos
   * @param kilos   los que se pesaron, si no son los del papel
   * @param piezas  las piezas que se contaron, si el papel las trae
   * @param queda   `[costo, entran]`
   */
  async function caso(t, { erp, ficha = KILO, papel, elige = "papel", peso = null, kilos = null, piezas = null, queda }) {
    for (const quien of ["pantalla", "chat"]) {
      const p = await producto(erp, ficha);
      const P = await E.preparar(papel(p));
      if (peso !== null) await c.comprobanteLinea.update({ where: { id: P.lineas[0].id }, data: { pesoKg: peso } });
      let r;
      if (quien === "pantalla") {
        await elegir(P, elige === "papel" ? ACEPTA_FACTURA : DEJA_EL_MIO, { entra: kilos === null ? null : { unidades: null, kilos } });
        if (kilos !== null) {
          requerir("se cuentan los kilos", (await contar(P, null, { kilos, piezas })).ok === true);
          requerir("se marca", (await marcar(P, 0, true)).ok === true);
        }
        r = await E.cerrarPorPantalla(P);
      } else {
        const renglonPago = 1 + (await filasDe(P)).findIndex((f) => f.bonificado !== true);
        r = await E.cerrarPorChat(P, { renglones: [{ renglon: renglonPago, costo: elige, ...(kilos !== null ? { kilos, motivo: MOTIVO_DIFERENCIA.FALTANTE } : {}) }] });
      }
      requerir(`${t}: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 700));
      igual(`${t}, por ${quien}`, await loQueQuedo(p, P), esperado(queda[0], queda[1], P.total));
    }
  }

  seccion("A · Por kilo");
  await caso("el Queso Azul: 2,08 kg de $15.455,05 a $16.386,45", { erp: 15455.05, papel: (p) => [porKilo(p, 2.08, 16386.45)], queda: [16386.45, 2.08] });
  await caso("suba menor", { erp: 5800, papel: (p) => [porKilo(p, 10, 6000)], queda: [6000, 10] });
  await caso("suba mayor", { erp: 4900, papel: (p) => [porKilo(p, 10, 6000)], queda: [6000, 10] });
  await caso("baja", { erp: 7000, papel: (p) => [porKilo(p, 10, 6000)], queda: [6000, 10] });
  await caso("dejar el que tenía", { erp: 4900, papel: (p) => [porKilo(p, 10, 6000)], elige: "erp", queda: [4900, 10] });
  await caso("con regalo", { erp: 4900, papel: (p) => [porKilo(p, 10, 6000), porKilo(p, 2, 0)], queda: [5000, 12] });
  await caso("los kilos en su propia columna: 2 piezas que pesan 8,06 kg", { erp: 5800, peso: 8.06, kilos: 8.06, piezas: 2, papel: (p) => [renglon(p, 2, 24180)], queda: [6000, 8.06] });
  await caso("se contaron 9,5 kg de los 10 del papel", { erp: 5800, kilos: 9.5, papel: (p) => [porKilo(p, 10, 6000)], queda: [6000, 9.5] });
  {
    // "BARRA X 4" no son 4 en cada uno: la cantidad son kilos.
    const p = await producto(6000, KILO);
    const P = await E.preparar([{ ...porKilo(p, 10, 20000), descripcion: "QUESO BARRA X 4" }]);
    igual("el N del nombre no divide el precio del kilo", precioDeUnaUnidad(await elPago(P)), { papel: 20000, erp: 6000 });
  }

  seccion("B · Por pieza, por unidad y por bulto, lo de siempre");
  const PIEZA = { factor: 1, ficha: { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" } };
  await caso("fiambre por pieza de peso fijo", { erp: 10000, ficha: PIEZA, papel: (p) => [renglon(p, 3, 47250)], queda: [10500, 3] });
  await caso("por unidad", { erp: 1000, ficha: { factor: 1 }, papel: (p) => [renglon(p, 5, 1050)], queda: [1050, 5] });
  await caso("por bulto", { erp: 45000, ficha: { factor: 6 }, papel: (p) => [renglon(p, 5, 46000, DE_6)], queda: [46000, 30] });

  seccion("C · Lo aceptado que no va a entrar frena el cierre");
  async function frena(t, P, p, costo, dice) {
    const r = await E.cerrarPorPantalla(P);
    const texto = `${r.error ?? ""}`;
    ok(`${t}: frena, dice qué producto es y que hay que volver a elegir`, r.ok !== true && texto.includes(p.nombre) && dice.test(texto) && /No entró nada/.test(texto), json(r).slice(0, 500));
    const { estado } = await c.pedidoProveedor.findUnique({ where: { id: P.pedidoId }, select: { estado: true } });
    igual(`${t}: no entró nada`, [estado === "RECIBIDO", await E.stockDe(p), await E.costoDe(p), await c.cuentaPorPagarProveedor.count({ where: { pedidoProveedorId: P.pedidoId } })], [false, 0, costo, 0]);
  }
  async function cierra(t, r, p, costo, entran) {
    requerir(`${t}: se cierra`, r.ok === true, (r.texto ?? json(r)).slice(0, 500));
    igual(t, [await E.costoDe(p), await E.stockDe(p)], [costo, entran]);
  }
  const preparado = async (erp, papel, ficha = KILO) => {
    const p = await producto(erp, ficha);
    return [p, await E.preparar(papel(p))];
  };
  for (const [t, ficha, movido] of [["por kilo", KILO, 5000], ["por kilo, y se movió poco", KILO, 5850], ["por unidad", { factor: 1 }, 5000]]) {
    const [p, P] = await preparado(5800, (x) => [ficha === KILO ? porKilo(x, 10, 6000) : renglon(x, 10, 6000)], ficha);
    await elegir(P, ACEPTA_FACTURA);
    await moverLaFicha(p, movido);
    await frena(`${t}, se movió la ficha después de aceptar`, P, p, movido, /cambió después.*volvé a elegir/);
    await elegir(P, ACEPTA_FACTURA);
    await cierra(`${t}, y al elegir de nuevo entra`, await E.cerrarPorPantalla(P), p, 6000, 10);
  }
  {
    // Otra recepción del mismo producto dejó el costo que tenía: esa decisión es la última guardada.
    const [p, P] = await preparado(5800, (x) => [porKilo(x, 10, 6000)]);
    const Q = await E.preparar([porKilo(p, 5, 6100)]);
    await elegir(P, ACEPTA_FACTURA);
    await elegir(Q, DEJA_EL_MIO);
    await frena("en otra recepción se decidió otra cosa sobre el mismo producto", P, p, 5800, /volvé a elegir/);
    await elegir(P, ACEPTA_FACTURA);
    await cierra("y al elegir de nuevo entra", await E.cerrarPorPantalla(P), p, 6000, 10);
  }
  {
    const [p, P] = await preparado(5800, (x) => [renglon(x, 5, 6000)], { factor: 1 });
    await elegir(P, ACEPTA_FACTURA);
    const Q = await E.sumarPapel(P, [renglon(p, 5, 6200)]);
    await frena("otro papel cambió el precio", Q, p, 5800, /cambió lo que dice el papel.*volvé a elegir/);
    await elegir(Q, ACEPTA_FACTURA);
    await cierra("y al elegir de nuevo entra el de los dos papeles", await E.cerrarPorPantalla(Q), p, 6100, 10);
  }

  seccion("C · Y no frena");
  {
    const [p, P] = await preparado(5800, (x) => [porKilo(x, 10, 6000)]);
    await elegir(P, ACEPTA_FACTURA);
    await elegir(P, DEJA_EL_MIO);
    await cierra("aceptado y después dejado", await E.cerrarPorPantalla(P), p, 5800, 10);
  }
  {
    const [p, P] = await preparado(5800, (x) => [porKilo(x, 10, 6000)]);
    await elegir(P, ACEPTA_FACTURA);
    await elegir(P, DEJA_EL_MIO);
    await elegir(P, ACEPTA_FACTURA);
    await cierra("aceptado, dejado y aceptado de nuevo", await E.cerrarPorPantalla(P), p, 6000, 10);
  }
  {
    const [p, otro] = [await producto(5800, KILO), await producto(1000)];
    const P = await E.preparar([porKilo(p, 10, 6000), renglon(otro, 5, 1000)]);
    await elegir(P, ACEPTA_FACTURA);
    requerir("«No vino»", (await noVino(P, 0)).ok === true);
    await cierra("el renglón en «No vino»", await E.cerrarPorPantalla(P), p, 5800, 0);
    igual("y lo otro entra", await E.stockDe(otro), 5);
  }
  {
    const [p, otro] = [await producto(5800, KILO), await producto(1000)];
    const P = await E.preparar([porKilo(p, 10, 6000), renglon(otro, 5, 1000)]);
    await elegir(P, ACEPTA_FACTURA);
    const mal = await E.comoPantalla((await import("@/app/api/compras-proveedor/comprobantes/corregir/[id]/route.js")), "POST", `/api/compras-proveedor/comprobantes/corregir/${P.lineas[1].comprobanteId}`, {
      params: { id: String(P.lineas[1].comprobanteId) }, cuerpo: { renglones: { [P.lineas[1].orden]: { cantidad: 5, importe: 9000 } } },
    });
    requerir("se corrige y el papel deja de cerrar", mal.ok === true && (await elPago(P)).papelNoCierra === true, json(mal).slice(0, 400));
    await cierra("el papel no cierra: no toca costos", await E.cerrarPorPantalla(P), p, 5800, 10);
  }
  {
    const [p, P] = await preparado(5800, (x) => [porKilo(x, 10, 6000)]);
    await elegir(P, ACEPTA_FACTURA);
    await moverLaFicha(p, 5850);
    await cierra("un costo escrito a mano por el chat", await E.cerrarPorChat(P, { renglones: [{ renglon: 1, costo: 6050 }] }), p, 6050, 10);
  }
  {
    const [p, P] = await preparado(5800, (x) => [porKilo(x, 10, 6000)]);
    await elegir(P, ACEPTA_FACTURA);
    await moverLaFicha(p, 6000);
    await cierra("la ficha ya tiene ese costo", await E.cerrarPorPantalla(P), p, 6000, 10);
  }
  {
    // Un local que le compra al proveedor un producto del depósito no le mueve el costo.
    const p = await producto(5800, { factor: 1 });
    const usuario = await c.usuario.findFirst({ where: { localId: E.dep.id }, select: { id: true } });
    await c.usuario.update({ where: { id: usuario.id }, data: { localId: E.local.id } });
    const P = await E.preparar([renglon(p, 5, 6000)], { localId: E.local.id });
    const dueno = await c.pedidoProveedor.findUnique({ where: { id: P.pedidoId }, select: { creadoEnLocalId: true } });
    requerir("la recepción es del local", dueno.creadoEnLocalId === E.local.id, json(dueno));
    const r = await E.cerrarPorChat(P, { localId: E.local.id, renglones: [{ renglon: 1, costo: "papel" }] });
    requerir("la recepción del local se cierra", r.ok === true, r.texto?.slice(0, 500));
    igual("y el costo del depósito no se toca", await E.costoDe(p), 5800);
  }
});
