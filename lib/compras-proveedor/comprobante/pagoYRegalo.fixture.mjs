// EL MISMO PRODUCTO, PAGO EN UN RENGLÓN Y DE REGALO EN OTRO (2026-12-30).
//
// Los renglones, las líneas del pedido, la ficha y el papel tienen la forma de
// `vinos593.fixture.json`, que es la de la base; cambian los números. Pasan por
// `conciliar`, que es lo que contesta la ruta.

import { readFileSync } from "node:fs";

import { aplanarDetalles } from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { conciliar } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";

const D = JSON.parse(readFileSync(new URL("./vinos593.fixture.json", import.meta.url), "utf8"));
const copia = (x) => JSON.parse(JSON.stringify(x));

export const LINEA = 3785;
const TORO = D.detalles.find((d) => d.id === LINEA);

/** Los casos de la orden: pagas, de regalo, y en qué va la línea del pedido. */
export const CASOS = [
  { nombre: "48 + 12 en bultos", unidad: "BULTO", factor: 12, pagas: 48, regalo: 12 },
  { nombre: "48 + 6 en bultos", unidad: "BULTO", factor: 12, pagas: 48, regalo: 6 },
  { nombre: "18 + 6 en unidades", unidad: "UNIDAD", factor: 12, pagas: 18, regalo: 6 },
  { nombre: "3 + 3 en unidades", unidad: "UNIDAD", factor: 12, pagas: 3, regalo: 3 },
  { nombre: "5 + 1 a $0,01", unidad: "UNIDAD", factor: 12, pagas: 5, regalo: 1, simbolico: true },
  { nombre: "9 + 1 packs de 6", unidad: "UNIDAD", factor: 12, pagas: 9, regalo: 1, pack: 6 },
];
/** Las unidades que llegaron en un caso. */
export const unidadesDe = ({ pagas, regalo, pack = 1 }) => (pagas + regalo) * pack;

const COSTO = 12000;

/** Lo que tiene la base: el papel, sus dos renglones, el pedido y la ficha. */
export function pagoYRegalo({ unidad, factor, pagas, regalo, pack = 1, simbolico = false }, { regaloPrimero = false, conRegalo = true, pedida = null } = {}) {
  const ficha = { ...copia(D.fichas.find((b) => b.id === TORO.baseId)), factor_pack: factor, precio_costo: COSTO };
  const porUnidad = COSTO / factor;
  const modelo = copia(D.lineas.find((l) => l.pedidoDetalleId === LINEA && l.comprobanteId === 87));
  const renglon = (id, cantidad, netoUnitario) => ({
    ...modelo, id, orden: id - 9000, cantidad, netoUnitario,
    subtotalImpreso: cantidad * netoUnitario, costoFinalRenglon: cantidad * netoUnitario,
    enQueViene: pack > 1 ? `pack de ${pack}` : "unidad",
    textoCrudo: pack > 1 ? `TORO BLANCO TETRA X1000 X ${pack}` : modelo.textoCrudo,
  });
  const pago = (id) => renglon(id, pagas, porUnidad * pack);
  const deRegalo = (id) => renglon(id, regalo, simbolico ? 0.01 : 0);
  const lineas = !conRegalo ? [pago(9001)] : regaloPrimero ? [deRegalo(9001), pago(9002)] : [pago(9001), deRegalo(9002)];
  const entran = (pagas + (conRegalo ? regalo : 0)) * pack;
  const total = lineas.reduce((a, l) => a + l.subtotalImpreso, 0);
  return {
    ficha,
    lineas,
    detalles: [{
      ...copia(TORO), unidad, cantidad: pedida ?? (unidad === "BULTO" ? entran / factor : entran),
      precioCosto: unidad === "BULTO" ? COSTO : porUnidad, llegoSinPapel: null,
      producto: { id: TORO.productoLocalId, baseId: TORO.baseId, base: ficha },
    }],
    comprobante: { ...copia(D.comprobantes.find((c) => c.id === 87)), totalLeido: total, netoLeido: null, ivaLeido: null, conceptosDelPieLeidos: [] },
  };
}

/** Lo que contesta la ruta de la conciliación con eso. */
export function conciliarPagoYRegalo({ ficha, lineas, detalles, comprobante }, { nacidoDeFactura = true } = {}) {
  return conciliar({
    pedido: { id: 593, estado: "ENVIADO", proveedorId: 9, nacidoDeFactura },
    detallesPlanos: aplanarDetalles(detalles),
    comprobantes: [{ ...comprobante, proveedor: { id: 9, nombre: "Vinos" }, lineas }],
    contexto: {
      datos: { codigosProveedor: [], productos: [] }, catalogo: [], catalogoNormalizado: [], decisionPorBase: new Map(),
      nombrePorBase: new Map([[ficha.id, ficha.nombre]]), datosPorBase: new Map([[ficha.id, ficha]]),
    },
    porProductoLocal: new Map(detalles.map((d) => [d.productoLocalId, { id: d.productoLocalId, baseId: d.baseId }])),
    variacionNormalPct: 10,
  });
}
