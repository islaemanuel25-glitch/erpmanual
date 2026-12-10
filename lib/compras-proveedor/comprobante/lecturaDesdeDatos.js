// ── UNA FACTURA QUE LLEGA YA LEÍDA ───────────────────────────────────────────
//
// La IA del cliente (ChatGPT o Claude, por el MCP del ERP) lee las fotos o el
// PDF de la factura y manda los renglones estructurados. Acá se convierten en
// la MISMA lectura que devuelve el lector de Gemini —la forma de
// `normalizarLectura`, marcada como interpretada—, para que de ahí en adelante
// pase por el mismo camino: la puerta, `guardarLaLectura`, `procesarLoGuardado`,
// la conciliación de Recibir mercadería y la confirmación de siempre.
//
// Puro: no toca la base ni llama a ningún modelo. Gemini no interviene en este
// camino, y el candado lo prueba (`lecturaDesdeDatos.test.mjs`).
//
// ── POR QUÉ SE PIDE QUE CIERRE ANTES DE NADA ─────────────────────────────────
//
// El #910 (2026-12-04) nació de una escala mal leída que nadie controló: el
// total del pedido dio $31.708.400 contra $7.473.200 del papel. Con el papel
// estructurado hay con qué controlarlo: la suma de los importes de los
// renglones más los impuestos del pie tiene que dar el total impreso, con la
// tolerancia de redondeo de la recepción (`toleranciaDelTotalCentavos`). Si no
// da, no se prepara nada y se dice dónde no cierra, para que la IA relea.
//
// ── EL COSTO LLEVA TODO LO DE LA BOLETA ──────────────────────────────────────
//
// El costo final de cada renglón es su importe más su parte del IVA, del
// impuesto interno, de las percepciones y de cualquier otro concepto del pie
// (regla de Emanuel del 2026-10-08). Lo que el renglón dice de sí mismo manda:
// su alícuota de IVA y su impuesto interno, si los trae y explican el pie. Lo
// demás se reparte en proporción al importe, con el mismo reparto que usa la
// lectura de Gemini (`repartirEnProporcion`). La suma de los costos da el
// total impreso al centavo.

import { normalizarLectura } from "./lector/contrato.js";
import {
  TIPO_RENGLON,
  repartirEnProporcion,
  toleranciaDelTotalCentavos,
} from "./lector/lecturaInterpretada.js";
import { renglonesQueNoCierran } from "./lector/renglonesQueNoCierran.js";
import { aCentavos } from "./impuestos.js";

/** El "modelo" con que queda guardada una lectura que vino del MCP. */
export const MODELO_MCP = "mcp";

/** En qué está la cantidad de un renglón, como lo dice la herramienta. */
export const EN_QUE_VIENE = Object.freeze({ UNIDAD: "unidad", BULTO: "bulto" });

const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const pesos = (centavos) => Math.round(centavos) / 100;

/**
 * EL NÚMERO DEL COMPROBANTE: el que trae el papel, sea cual sea.
 *
 * Si tiene forma fiscal —"0003-00012345", "A 0003-00012345", o el número con
 * el punto de venta aparte— se parte en punto de venta y número, que es lo que
 * usa el control de duplicados de siempre. Si no ("N° 456", "R-0012", "456"),
 * va entero, sin punto de venta. En los dos casos tal como vino, recortando
 * solo los bordes: no se completa con ceros ni se reformatea. Vacío solo si el
 * papel no trae número.
 */
export function numeroDelComprobante({ puntoVenta = null, numero = null } = {}) {
  const texto = String(numero ?? "").trim();
  if (!texto) return { puntoVenta: null, numero: null };
  const fiscal = texto.match(/^(?:[ABCME]\s*)?(\d{1,5})\s*-\s*(\d{1,8})$/i);
  if (fiscal) return { puntoVenta: fiscal[1], numero: fiscal[2] };
  const pv = String(puntoVenta ?? "").trim();
  if (/^\d{1,5}$/.test(pv) && /^\d{1,8}$/.test(texto)) return { puntoVenta: pv, numero: texto };
  return { puntoVenta: null, numero: texto };
}

/** Lo que el pie cobra para todo el papel, como lo manda la herramienta. */
function conceptosDelPie(impuestos = {}) {
  const percepciones = (impuestos.percepciones ?? [])
    .map((p) => ({ nombre: String(p?.nombre ?? "Percepción").trim() || "Percepción", importe: num(p?.importe) }))
    .filter((p) => p.importe !== null && p.importe !== 0);
  const otros = (impuestos.otros ?? [])
    .map((o) => ({ nombre: String(o?.nombre ?? "Otro concepto").trim() || "Otro concepto", importe: num(o?.importe) }))
    .filter((o) => o.importe !== null && o.importe !== 0);
  return { percepciones, otros };
}

/**
 * ¿LA FACTURA CIERRA? La suma de los importes de los renglones más los
 * impuestos del pie contra el total impreso.
 *
 * @returns `{ cierra, totalPapel, sumaRenglones, impuestos, calculado,
 *            diferencia, tolerancia, renglonesSinCuenta, porque }`. Los
 *          importes en pesos. `renglonesSinCuenta` son los renglones cuya
 *          cantidad por precio no da su importe: el lugar donde mirar primero.
 */
export function cierreDeLosDatos(datos = {}) {
  const renglones = Array.isArray(datos.renglones) ? datos.renglones : [];
  const imp = datos.impuestos ?? {};
  const { percepciones, otros } = conceptosDelPie(imp);
  const internoDeLosRenglones = renglones.reduce((a, r) => a + aCentavos(num(r.impuestoInterno) ?? 0), 0);
  const internoCentavos = num(imp.impuestoInterno) !== null ? aCentavos(imp.impuestoInterno) : internoDeLosRenglones;

  const sumaCentavos = renglones.reduce((a, r) => a + aCentavos(num(r.subtotal) ?? 0), 0);
  const impuestosCentavos = {
    iva: aCentavos(num(imp.iva) ?? 0),
    impuestoInterno: internoCentavos,
    percepciones: percepciones.reduce((a, p) => a + aCentavos(p.importe), 0),
    otros: otros.reduce((a, o) => a + aCentavos(o.importe), 0),
  };
  const calculadoCentavos =
    sumaCentavos + impuestosCentavos.iva + impuestosCentavos.impuestoInterno + impuestosCentavos.percepciones + impuestosCentavos.otros;
  const totalCentavos = aCentavos(num(datos.total) ?? 0);
  const toleranciaCentavos = toleranciaDelTotalCentavos(renglones.length);
  const diferenciaCentavos = calculadoCentavos - totalCentavos;

  const sinSubtotal = renglones.map((r, i) => (num(r.subtotal) === null ? i + 1 : null)).filter(Boolean);
  const renglonesSinCuenta = renglonesQueNoCierran({
    lineas: renglones.map((r) => ({
      descripcion: r.descripcion,
      cantidad: num(r.cantidad),
      netoUnitario: num(r.precioUnitario),
      subtotalImpreso: num(r.subtotal),
      bonificacion: num(r.bonificacionPct),
    })),
  }).map((x) => ({
    renglon: x.indice + 1,
    descripcion: x.descripcion ?? renglones[x.indice]?.descripcion ?? null,
    cantidadPorPrecio: x.esperado ?? null,
    subtotal: x.importe ?? null,
  }));

  const cierra =
    totalCentavos > 0 && renglones.length > 0 && !sinSubtotal.length && Math.abs(diferenciaCentavos) <= toleranciaCentavos;
  let porque = null;
  if (!(totalCentavos > 0)) porque = "Falta el total del comprobante.";
  else if (!renglones.length) porque = "No vino ningún renglón.";
  else if (sinSubtotal.length) porque = `Falta el subtotal de ${sinSubtotal.length === 1 ? "el renglón" : "los renglones"} ${sinSubtotal.join(", ")}.`;
  else if (!cierra)
    porque =
      `Los renglones suman ${pesos(sumaCentavos)} y con los impuestos del pie dan ${pesos(calculadoCentavos)}, ` +
      `pero el total del comprobante es ${pesos(totalCentavos)}: no cierra por ${pesos(diferenciaCentavos)}` +
      (renglonesSinCuenta.length
        ? `. Revisá primero ${renglonesSinCuenta.length === 1 ? "el renglón" : "los renglones"} ${renglonesSinCuenta.map((x) => x.renglon).join(", ")}, cuya cantidad por precio no da su subtotal.`
        : ". Revisá que no falte un renglón, un impuesto o una percepción del pie.");

  return {
    cierra,
    totalPapel: pesos(totalCentavos),
    sumaRenglones: pesos(sumaCentavos),
    impuestos: Object.fromEntries(Object.entries(impuestosCentavos).map(([k, v]) => [k, pesos(v)])),
    calculado: pesos(calculadoCentavos),
    diferencia: pesos(diferenciaCentavos),
    tolerancia: pesos(toleranciaCentavos),
    renglonesSinSubtotal: sinSubtotal,
    renglonesSinCuenta,
    porque,
  };
}

/**
 * EL COSTO FINAL DE CADA RENGLÓN, en centavos: su importe y su parte de todo
 * lo del pie. Supone que los datos cierran (`cierreDeLosDatos`): lo que sobra
 * de redondeo va con lo repartido y la suma da el total exacto.
 */
export function costosFinalesDeLosDatos(datos = {}) {
  const renglones = Array.isArray(datos.renglones) ? datos.renglones : [];
  const imp = datos.impuestos ?? {};
  const bases = renglones.map((r) => aCentavos(num(r.subtotal) ?? 0));
  const positivas = bases.map((b) => Math.max(b, 0));

  // El IVA: por renglón si cada uno trae su alícuota y la cuenta explica el
  // IVA del pie; si no, el del pie repartido en proporción al importe.
  const ivaDelPie = aCentavos(num(imp.iva) ?? 0);
  const conAlicuota = renglones.every((r) => num(r.alicuotaIva) !== null);
  const porRenglon = conAlicuota ? bases.map((b, i) => Math.round((b * num(renglones[i].alicuotaIva)) / 100)) : null;
  const explicaElPie =
    porRenglon && ivaDelPie > 0 && Math.abs(porRenglon.reduce((a, c) => a + c, 0) - ivaDelPie) <= toleranciaDelTotalCentavos(renglones.length);
  const ivas = explicaElPie ? porRenglon : repartirEnProporcion(ivaDelPie, positivas);

  // El impuesto interno que el renglón dice tener es de él.
  const internos = renglones.map((r) => aCentavos(num(r.impuestoInterno) ?? 0));

  // Lo demás —percepciones, otros conceptos, el interno que el pie trae y los
  // renglones no, y los centavos de redondeo— se reparte en proporción al
  // importe de la mercadería.
  const yaAsignado = bases.reduce((a, b, i) => a + b + ivas[i] + internos[i], 0);
  const resto = aCentavos(num(datos.total) ?? 0) - yaAsignado;
  const partes = resto >= 0 ? repartirEnProporcion(resto, positivas) : repartirEnProporcion(-resto, positivas).map((p) => -p);

  return bases.map((b, i) => b + ivas[i] + internos[i] + partes[i]);
}

/**
 * LOS RENGLONES DE MERCADERÍA DE UNA FACTURA QUE VINO POR EL MCP QUE TODAVÍA
 * NO TIENEN PRODUCTO. Con alguno, la recepción no se confirma.
 *
 * El cierre de siempre (`recibir/[id]`) recibe solo los renglones ya atados a
 * una línea del pedido y deja afuera, callados, los que no se vincularon: en
 * la pantalla eso se ve, porque la persona recorre la hoja antes de cerrar.
 * Una factura que llegó estructurada desde un chat no la recorrió nadie, y un
 * renglón sin producto ahí es mercadería pagada que no entra al stock. El
 * factor dudoso y la diferencia de costo sin decidir ya los frena el cierre de
 * siempre; esto agrega lo que faltaba, solo para los papeles del MCP, para no
 * cambiar cómo se cierra lo que se cargó desde el ERP.
 *
 * @param facturas  los comprobantes del pedido, con `modeloLectura` y `lineas`
 * @returns `[{ comprobanteId, orden, descripcion }]`
 */
export function renglonesSinProductoDelMcp(facturas = []) {
  return (facturas ?? [])
    .filter((f) => f?.modeloLectura === MODELO_MCP)
    .flatMap((f) =>
      (f.lineas ?? [])
        .filter(
          (l) =>
            (l.tipoRenglon == null || l.tipoRenglon === TIPO_RENGLON.MERCADERIA) &&
            l.noVino !== true &&
            l.productoLocalId == null
        )
        .map((l) => ({ comprobanteId: f.id, orden: l.orden, descripcion: l.textoCrudo ?? null }))
    );
}

/**
 * QUÉ ES UN RENGLÓN QUE NO ES MERCADERÍA, como lo dice la IA del cliente.
 *
 * Pritty #1006 (2026-12-10): "PROMO EXIBIDOR R2", $15.455,02. Es un exhibidor,
 * no se vende ni entra al stock, y por el MCP todo renglón entraba como
 * mercadería: quedaba sin producto y la recepción no se podía confirmar nunca.
 * Son los tipos del lector de fotos (`TIPO_RENGLON`): `cargo` reparte su costo
 * entre la mercadería (`cargos.js`, la regla del 2026-10-08 de que el costo
 * lleva todo lo de la boleta); `cargoAparte` suma al papel y entra por su
 * importe, sin tocar costos —Emanuel, el mismo día: el flete y la logística se
 * reparten, otros cargos como el exhibidor se eligen—; `envase` suma al papel
 * y no toca costos.
 */
export const QUE_ES = Object.freeze({ MERCADERIA: "mercaderia", CARGO: "cargo", CARGO_APARTE: "cargoAparte", ENVASE: "envase" });

function tipoDelDato(r) {
  if ((num(r.subtotal) ?? 0) < 0) return TIPO_RENGLON.DESCUENTO;
  if (r.queEs === QUE_ES.CARGO) return TIPO_RENGLON.CARGO;
  if (r.queEs === QUE_ES.CARGO_APARTE) return TIPO_RENGLON.CARGO_APARTE;
  if (r.queEs === QUE_ES.ENVASE) return TIPO_RENGLON.ENVASE;
  return TIPO_RENGLON.MERCADERIA;
}

/** "bulto", "bulto de 25" o "unidad": la forma que lee `unidadesQueDiceElRenglon`. */
function enQueVieneDelDato(r) {
  if (r.enQueViene === EN_QUE_VIENE.UNIDAD) return "unidad";
  if (r.enQueViene === EN_QUE_VIENE.BULTO) return "bulto";
  return null;
}

/**
 * LA LECTURA, CON LA FORMA DE LA DE GEMINI. Pasa por `normalizarLectura` como
 * cualquier lectura: no hay una forma distinta para este camino.
 */
export function lecturaDesdeDatos(datos = {}) {
  const renglones = Array.isArray(datos.renglones) ? datos.renglones : [];
  const imp = datos.impuestos ?? {};
  const { percepciones, otros } = conceptosDelPie(imp);
  const costos = costosFinalesDeLosDatos(datos);
  const { puntoVenta, numero } = numeroDelComprobante({ puntoVenta: datos.puntoVenta, numero: datos.numero });

  const cruda = {
    identidad: {
      tipo: datos.tipo ?? null,
      puntoVenta,
      numero,
      fecha: datos.fecha ?? null,
      cuit: datos.cuitProveedor ?? null,
      cae: null,
    },
    lineas: renglones.map((r, i) => ({
      // El código del proveedor manda sobre el nombre en el motor de macheo.
      // El código de barras NO va acá: el motor busca los códigos del
      // proveedor también por terminación, y un código de barras coincide
      // entero o no coincide. Se busca aparte, exacto.
      codigoProveedor: r.codigoProveedor ?? null,
      descripcion: r.descripcion,
      cantidad: num(r.cantidad),
      enQueViene: enQueVieneDelDato(r),
      unidadesPorBulto: num(r.unidadesPorBulto),
      precioImpreso: num(r.precioUnitario),
      importeImpreso: num(r.subtotal),
      costoFinal: pesos(costos[i]),
      tipo: tipoDelDato(r),
      alicuotaIva: num(r.alicuotaIva),
      internoUnitario: num(r.impuestoInterno) !== null && num(r.cantidad) > 0 ? num(r.impuestoInterno) / num(r.cantidad) : null,
      bonificacion: num(r.bonificacionPct),
    })),
    pie: {
      total: num(datos.total),
      neto: renglones.reduce((a, r) => a + (num(r.subtotal) ?? 0), 0),
      iva: num(imp.iva),
      interno: num(imp.impuestoInterno),
      percepciones,
      conceptos: otros.map((o) => ({ nombre: o.nombre, importe: Math.abs(o.importe), resta: o.importe < 0 })),
    },
    // Lo que contó la IA del cliente: los renglones que manda son los del papel.
    lineasEnElPapel: renglones.length,
    hayTotalImpreso: true,
    discriminaImpuestos: num(imp.iva) !== null || percepciones.length > 0,
    explicacion: "Factura estructurada por la IA del cliente y enviada por el MCP del ERP.",
    consumo: { tokensEntrada: null, tokensSalida: null, costoMicroUsd: 0 },
  };
  const lectura = normalizarLectura(cruda, { modelo: MODELO_MCP, interpretada: true });
  // El contrato de la lectura descarta el número que no tiene forma fiscal:
  // es su defensa contra un número del encabezado que Gemini tomó por el del
  // comprobante (CCU #257). Acá no hay nada que defender —el número lo
  // transcribió la IA del cliente del campo 'numero'— y el papel informal sí
  // trae su número: se repone tal cual.
  if (numero && !lectura.identidad.numero) lectura.identidad = { ...lectura.identidad, puntoVenta, numero };
  return lectura;
}
