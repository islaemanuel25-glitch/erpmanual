// lib/compras-proveedor/recepcion/edicionDeRenglon.js
//
// EDITAR EN QUÉ FACTURA EL PROVEEDOR UN RENGLÓN DE UNA RECEPCIÓN PREPARADA, Y
// DESHACERLO (DAB #1104, 2026-12-16).
//
// ── EL CASO ────────────────────────────────────────────────────────────────
//
// La boleta de DAB dice «Café La Virginia 7 g: 5» a $67.355,70: son 5 cajas
// madre de 10 cajitas, y la cajita es el bulto de la ficha (20 sobres). El
// motor lo leyó como 5 bultos. Lo correcto son 50 cajitas a $6.735,57: el
// subtotal del papel, $336.778,50, es el mismo en las dos lecturas.
//
// ── QUÉ ESCRIBE, Y QUÉ NO ──────────────────────────────────────────────────
//
// Escribe UNA cosa: `unidadElegida` del renglón, la misma columna que escribe
// la hoja de Corregir de Recibir mercadería cuando una persona elige en qué
// viene (`recepcion/correccion`). Con "PACK_<k>" el motor lee que cada cosa
// del papel trae k unidades: 5 cajas × 200 sobres = 50 cajitas de 20. Y guarda
// en `edicionDeLectura` lo que había antes, para poder deshacerlo.
//
// No hay un segundo cálculo de conversión: el antes y el después salen de la
// conciliación —`cargarConciliacion` y `resumenDeLaRecepcion`, lo que dibuja la
// pantalla—, el después con el renglón cambiado EN MEMORIA (`comoQuedaria`),
// igual que la vista previa de dividir un renglón. Y después de escribir corre
// la misma siembra que corre la pantalla al guardar una elección, para que la
// línea del pedido siga a la escala del papel.
//
// Nunca: los números impresos (descripción, cantidad, precio, subtotal), el
// vínculo del renglón, la ficha del producto, el stock, los costos, los
// precios ni la deuda con el proveedor. Ni confirma la recepción.

import { numeroEscrito } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { cargarConciliacion } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { resumenDeLaRecepcion, redondear } from "@/lib/compras-proveedor/recepcion/resumenDeLaRecepcion";
import { unidadElegidaDeLaLectura } from "@/lib/compras-proveedor/comprobante/preguntaDeLectura";
import { hermanosDelRenglon } from "@/lib/compras-proveedor/comprobante/hermanosDelRenglon";
import { aCentavos, TOLERANCIA_CENTAVOS } from "@/lib/compras-proveedor/comprobante/impuestos";
import { sembrarPedidoDesdeFactura } from "@/lib/compras-proveedor/sembrarPedidoDesdeFactura";
import { RENGLON_VIGENTE } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { pedidoDeLaUbicacion } from "@/lib/compras/scope";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";

/** En qué factura el proveedor lo que dice el renglón. */
export const FACTURA = Object.freeze({ UNIDAD: "unidad", BULTO: "bulto", CAJA: "caja", KILO: "kilo" });

/** En qué está el costo que dice la persona. */
export const COSTO_ES = Object.freeze({ UNIDAD: "unidad", BULTO: "bulto", KILO: "kilo" });

/** Lo que tarda como mucho: la conciliación relee el catálogo del proveedor. */
export const OPCIONES_TX_EDICION = Object.freeze({ maxWait: 10_000, timeout: 60_000 });

/**
 * Un número como lo dice una persona, en castellano de acá: 50, "50",
 * "12,345", "6.735,57", "5.000". La coma es el decimal y el punto separa los
 * miles: "5.000" son cinco mil, no cinco. Sin coma, un punto que no agrupa de a
 * tres ("12.5") se toma como decimal. Null si no es un número.
 */
export function numeroDicho(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).trim().replace(/\s|\$/g, "");
  if (!s) return null;
  const miles = /^\d{1,3}(\.\d{3})+$/.test(s);
  const normal = s.includes(",") || miles ? s.replace(/\./g, "").replace(",", ".") : s;
  const n = Number(normal);
  return Number.isFinite(n) ? n : null;
}

const pesos = (v) =>
  v === null || v === undefined ? "—" : `$${Number(v).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Cuántas unidades de la ficha trae cada uno de lo que dice `factura`. */
function unidadesPorCadaUno({ factura, bultosPorCaja, factor }) {
  if (factura === FACTURA.UNIDAD) return 1;
  if (factura === FACTURA.BULTO) return factor;
  if (factura === FACTURA.CAJA) return Number(bultosPorCaja) * factor;
  return null;
}

/** Cómo se dice una lectura de k unidades por cada cosa del papel, en un bulto de f. */
export function lecturaDicha(k, f) {
  if (k === 1) return "por unidad";
  if (k === f) return `por bulto de ${f}`;
  if (f > 1 && k > f && k % f === 0) return `por caja de ${k / f} bultos de ${f} (${k} unidades)`;
  return `por pack de ${k}`;
}

/** El renglón como lo cuenta la conciliación, en los números que se muestran. */
function comoSeVe(r) {
  if (!r) return null;
  const bultos = r.cantidadEnBultos;
  const papelPorBulto = r.subtotalDelPapel != null && bultos > 0 ? redondear(r.subtotalDelPapel / bultos) : null;
  const papelPorUnidad = r.subtotalDelPapel != null && r.cantidadEnUnidades > 0 ? redondear(r.subtotalDelPapel / r.cantidadEnUnidades, 4) : null;
  return {
    lectura: r.factor?.unidadesPorCadaCosaDelPapel
      ? lecturaDicha(r.factor.unidadesPorCadaCosaDelPapel, r.factor.unidadesPorBultoDeLaFicha)
      : r.factor?.lectura ?? null,
    unidadesPorCadaCosaDelPapel: r.factor?.unidadesPorCadaCosaDelPapel ?? null,
    cantidadEnBultos: bultos,
    cantidadEnUnidades: r.cantidadEnUnidades,
    // Lo que cuesta el bulto y la unidad según el papel: el subtotal impreso
    // repartido en lo que entra. Es lo que dice la boleta.
    costoDelPapelPorBulto: papelPorBulto,
    costoDelPapelPorUnidad: papelPorUnidad,
    // Lo que el motor escribiría como costo del bulto, con todo lo que el papel
    // cobra adentro (impuestos y cargos), y su diferencia contra el del ERP.
    costoPorBulto: r.costoPorBulto,
    ...(r.costoConRegalo ? { costoConRegalo: r.costoConRegalo } : {}),
    costoPorUnidad: r.costoPorUnidad,
    subtotal: r.subtotalDelPapel,
    costoDelErpPorBulto: r.costoDelErpPorBulto,
    diferenciaContraElErpPct: r.diferenciaContraElErpPct,
    dudoso: r.factor?.dudoso === true,
  };
}

/** Los renglones de la conciliación por id, con su papel. */
function renglonesDeLaConciliacion(conciliacion) {
  const porId = new Map();
  for (const papel of conciliacion?.analizados ?? []) {
    for (const r of resumenDeLaRecepcion({ conciliacion, comprobanteId: papel.id })) porId.set(r.lineaId, r);
  }
  return porId;
}

/**
 * CÓMO LEE EL MOTOR HOY CADA RENGLÓN DE UNA RECEPCIÓN, sin editar nada
 * (`consultar_recepcion_preparada`, 2026-12-16). Los mismos números que la
 * previsualización de editar un renglón muestra como "antes" (`comoSeVe` sobre
 * `resumenDeLaRecepcion`), más si una persona lo editó: la lectura desde el
 * chat (`edicionDeLectura`) o el papel en la hoja de Corregir
 * (`corregidoAManoEn`). Solo lee.
 *
 * @param conciliacion la de `cargarConciliacion`, ya cargada por quien llama.
 */
export async function lecturaDeLosRenglones(db, { grupoId, conciliacion }) {
  const analizados = analizadosPorId(conciliacion);
  const filas = [];
  for (const papel of conciliacion?.analizados ?? []) {
    for (const r of resumenDeLaRecepcion({ conciliacion, comprobanteId: papel.id })) filas.push({ comprobanteId: papel.id, r });
  }
  const ids = filas.map((f) => f.r.lineaId);
  const guardadas = ids.length
    ? await db.comprobanteLinea.findMany({
        where: { id: { in: ids }, comprobante: { grupoId } },
        select: { id: true, edicionDeLectura: true, corregidoAManoEn: true },
      })
    : [];
  const porId = new Map(guardadas.map((g) => [g.id, g]));
  return filas.map(({ comprobanteId, r }) => {
    const a = analizados.get(r.lineaId);
    const enKilos = a?.precio?.cantidadEnKilos === true || a?.precio?.porKilo === true;
    const g = porId.get(r.lineaId);
    return {
      ...r,
      comprobanteId,
      codigoProveedor: a?.codigoProveedor ?? null,
      vista: comoSeVe(r),
      enKilos,
      kilos: enKilos && Number(a?.precio?.kilos) > 0 ? Number(a.precio.kilos) : null,
      precioImpreso: a?.netoUnitario != null ? Number(a.netoUnitario) : null,
      edicionDeLectura: g?.edicionDeLectura ?? null,
      corregidoAManoEn: g?.corregidoAManoEn ?? null,
    };
  });
}

/** Lo que la conciliación analizó de un renglón (precio y unidad), por id. */
function analizadosPorId(conciliacion) {
  const porId = new Map();
  for (const papel of conciliacion?.analizados ?? []) for (const l of papel.lineas ?? []) porId.set(l.id, l);
  return porId;
}

/** La conciliación con algunos renglones cambiados en memoria: no escribe. */
function conciliacionConCambios(db, { grupoId, localId, pedidoId, cambios }) {
  return cargarConciliacion(db, {
    grupoId,
    localId,
    pedidoId,
    comoQuedaria: async ({ comprobantes, detalles }) => ({
      detalles,
      comprobantes: comprobantes.map((c) => ({
        ...c,
        lineas: (c.lineas ?? []).map((l) => (cambios.has(l.id) ? { ...l, unidadElegida: cambios.get(l.id) } : l)),
      })),
    }),
  });
}

/** El pedido, si se puede editar: existe, es de esta ubicación y está preparado. */
async function pedidoEditable(db, { grupoId, localId, pedidoId }) {
  const pedido = await pedidoDeLaUbicacion(db, pedidoId, { grupoId, localId }, {
    estado: true, nacidoDeFactura: true, proveedor: { select: { nombre: true } },
  });
  if (!pedido) return { status: 404, ok: false, error: `No existe la recepción #${pedidoId}. No se cambió nada.` };
  const cabecera = { id: pedido.id, proveedor: pedido.proveedor?.nombre ?? null };
  if (pedido.estado === "RECIBIDO") {
    return { status: 409, ok: false, pedido: cabecera, error: `La recepción #${pedido.id} ya está confirmada: sus renglones no se editan. No se cambió nada.` };
  }
  if (pedido.estado === "ANULADO") {
    return { status: 409, ok: false, pedido: cabecera, error: `La recepción #${pedido.id} está anulada: sus renglones no se editan. No se cambió nada.` };
  }
  if (pedido.estado !== "ENVIADO") {
    return {
      status: 409,
      ok: false,
      pedido: cabecera,
      error: `La recepción #${pedido.id} está ${String(pedido.estado).toLowerCase()}: solo se edita una recepción preparada, antes de confirmarla. No se cambió nada.`,
    };
  }
  return { ok: true, pedido, cabecera };
}

/** Los renglones vigentes del pedido, con lo que la edición necesita. */
function renglonesDelPedido(db, { grupoId, pedidoId }) {
  return db.comprobanteLinea.findMany({
    where: { ...RENGLON_VIGENTE, comprobante: { grupoId, pedidoId: Number(pedidoId), estado: { not: "ANULADO" } } },
    orderBy: [{ comprobanteId: "asc" }, { orden: "asc" }],
    select: {
      id: true, orden: true, textoCrudo: true, cantidad: true, subtotalImpreso: true, subtotalCorregido: true,
      unidadElegida: true, edicionDeLectura: true, noVino: true, productoLocalId: true, pedidoDetalleId: true,
      comprobante: { select: { id: true, pedidoId: true, confirmadoEn: true } },
    },
  });
}

/** La huella de lo que se mostró: qué renglón, con qué lectura y qué edición. */
function huellaDe(lineas) {
  return JSON.stringify(
    lineas
      .map((l) => [l.id, l.unidadElegida ?? null, l.edicionDeLectura ? JSON.stringify(l.edicionDeLectura) : null, String(l.cantidad), String(l.subtotalCorregido ?? l.subtotalImpreso)])
      .sort((a, b) => a[0] - b[0])
  );
}

/** El factor de la ficha de los productos de estos renglones, por id de renglón. */
async function factoresDe(db, lineas) {
  const ids = [...new Set(lineas.map((l) => l.productoLocalId).filter((x) => x != null))];
  const pls = ids.length
    ? await db.productoLocal.findMany({ where: { id: { in: ids } }, select: { id: true, base: { select: { id: true, nombre: true, factor_pack: true } } } })
    : [];
  const porPl = new Map(pls.map((p) => [p.id, p.base]));
  return new Map(lineas.map((l) => [l.id, porPl.get(l.productoLocalId) ?? null]));
}

/**
 * LO QUE PIDE LA PERSONA PARA UN RENGLÓN, YA TRADUCIDO A LO QUE EL MOTOR LEE.
 *
 * @returns `{ unidadElegida, k, unidades, ... }` o `{ error }`
 */
export function traducirPedido({ pedido: p, linea, base, analizado }) {
  const nombre = `Renglón ${linea.orden} (${linea.textoCrudo})`;
  const factor = Number(base?.factor_pack) >= 1 ? Number(base.factor_pack) : 1;
  const cantidadDelPapel = Number(linea.cantidad);
  const subtotal = Number(linea.subtotalCorregido ?? linea.subtotalImpreso);
  const factura = String(p.factura ?? "").toLowerCase();
  if (!Object.values(FACTURA).includes(factura)) {
    return { error: `${nombre}: falta decir en qué factura el proveedor (unidad, bulto, caja o kilo).` };
  }
  const cantidad = p.cantidad === undefined || p.cantidad === null ? null : numeroDicho(p.cantidad);
  if (p.cantidad != null && !(cantidad > 0)) return { error: `${nombre}: la cantidad «${p.cantidad}» no es un número mayor que cero.` };
  const costo = p.costo === undefined || p.costo === null ? null : numeroDicho(p.costo);
  if (p.costo != null && !(costo > 0)) return { error: `${nombre}: el costo «${p.costo}» no es un número mayor que cero.` };
  const costoEs = p.costoEs ? String(p.costoEs).toLowerCase() : null;
  if (costo != null && !Object.values(COSTO_ES).includes(costoEs)) {
    return { error: `${nombre}: falta decir si el costo es por bulto, por unidad o por kilo (costoEs).` };
  }
  if (!(cantidadDelPapel > 0)) return { error: `${nombre}: el papel no trae una cantidad con qué hacer la cuenta.` };

  // ── POR PESO: LOS KILOS SON LOS DEL PAPEL ─────────────────────────────
  //
  // Un producto que el depósito cuenta por kilo se lee en kilos: no hay bulto
  // ni caja que elegir. Se puede decir —"12,345 kg a $X el kilo"— y la edición
  // comprueba que cierre con el papel; los kilos impresos no se cambian desde
  // acá (si el lector leyó mal un número, se corrige en la hoja de Corregir).
  const enKilos = analizado?.precio?.cantidadEnKilos === true || analizado?.precio?.porKilo === true;
  if (enKilos || factura === FACTURA.KILO) {
    if (!enKilos) return { error: `${nombre}: ${base?.nombre ?? "el producto"} no se cuenta por kilo; decí si viene por unidad, por bulto o por caja.` };
    if (factura !== FACTURA.KILO) return { error: `${nombre}: ${base?.nombre ?? "el producto"} se cuenta por kilo: la factura es en kilos.` };
    const kilosDelPapel = Number(analizado?.precio?.kilos);
    if (!(kilosDelPapel > 0)) return { error: `${nombre}: el papel no trae los kilos; se cargan en la hoja de Corregir al recibir.` };
    if (cantidad != null && Math.abs(cantidad - kilosDelPapel) > 0.0005) {
      return {
        error: `${nombre}: el papel dice ${numeroEscrito(kilosDelPapel)} kg y la edición ${numeroEscrito(cantidad)} kg. Los kilos impresos no se cambian desde acá: si el lector los leyó mal, se corrigen en la hoja de Corregir.`,
      };
    }
    if (costo != null) {
      if (costoEs !== COSTO_ES.KILO) return { error: `${nombre}: se cuenta por kilo, así que el costo va por kilo (costoEs: kilo).` };
      const cierra = cierraContraElPapel({ total: costo * kilosDelPapel, subtotal });
      if (!cierra.ok) return { error: `${nombre}: ${numeroEscrito(kilosDelPapel)} kg a ${pesos(costo)} dan ${pesos(cierra.total)} y el papel dice ${pesos(subtotal)}: no cierra por ${pesos(cierra.diferencia)}. No se aplica.` };
    }
    return { unidadElegida: linea.unidadElegida ?? null, k: null, kilos: kilosDelPapel, factura, cantidad, costo, costoEs };
  }

  if (analizado?.unidad?.fiambrePorPieza === true) {
    return { error: `${nombre}: es un fiambre que se cuenta por pieza; si viene por pieza o por kilo se elige en la hoja de Corregir.` };
  }
  if (factura === FACTURA.CAJA && !(Number.isInteger(Number(p.bultosPorCaja)) && Number(p.bultosPorCaja) >= 2)) {
    return { error: `${nombre}: para una caja de varios bultos falta decir cuántos bultos trae (bultosPorCaja, 2 o más).` };
  }
  if (factura !== FACTURA.UNIDAD && factor <= 1) {
    if (factura === FACTURA.BULTO) return { error: `${nombre}: ${base?.nombre ?? "el producto"} no tiene bulto en la ficha (viene de a 1): decí por unidad.` };
  }
  const porCadaUno = unidadesPorCadaUno({ factura, bultosPorCaja: p.bultosPorCaja, factor });
  const unidades = (cantidad ?? cantidadDelPapel) * porCadaUno;
  const k = unidades / cantidadDelPapel;
  const kEntero = Math.round(k);
  if (!(kEntero >= 1) || Math.abs(k - kEntero) > 1e-6) {
    return {
      error: `${nombre}: ${numeroEscrito(unidades)} unidades sobre ${numeroEscrito(cantidadDelPapel)} del papel no dan una cantidad entera por cada una del papel (${numeroEscrito(k)}). No se aplica.`,
    };
  }
  if (costo != null) {
    const porUnidad = costoEs === COSTO_ES.BULTO ? costo / factor : costoEs === COSTO_ES.UNIDAD ? costo : null;
    if (porUnidad == null) return { error: `${nombre}: el costo va por bulto o por unidad.` };
    const cierra = cierraContraElPapel({ total: porUnidad * unidades, subtotal });
    if (!cierra.ok) {
      const bultos = unidades / factor;
      return {
        error:
          `${nombre}: ${numeroEscrito(costoEs === COSTO_ES.BULTO ? bultos : unidades)} ${costoEs === COSTO_ES.BULTO ? "bultos" : "unidades"} a ${pesos(costo)} dan ${pesos(cierra.total)} ` +
          `y el subtotal del papel es ${pesos(subtotal)}: no cierra por ${pesos(cierra.diferencia)}. No se aplica.`,
      };
    }
  }
  return { unidadElegida: unidadElegidaDeLaLectura(kEntero, factor), k: kEntero, factor, unidades, factura, cantidad, costo, costoEs, bultosPorCaja: p.bultosPorCaja ?? null };
}

/**
 * ¿El total que dice la edición es el subtotal del papel? Con la tolerancia de
 * un centavo por renglón (`TOLERANCIA_CENTAVOS`), la de la verificación del
 * papel.
 */
export function cierraContraElPapel({ total, subtotal }) {
  const t = aCentavos(Math.round(Number(total) * 100) / 100);
  const s = aCentavos(subtotal);
  const diferencia = Math.abs(t - s);
  return { ok: diferencia <= TOLERANCIA_CENTAVOS, total: t / 100, diferencia: diferencia / 100 };
}

/**
 * VER O APLICAR LA EDICIÓN DE VARIOS RENGLONES, TODOS JUNTOS O NINGUNO.
 *
 * @param renglones `[{ lineaId, factura, bultosPorCaja?, cantidad?, costo?, costoEs? }]`
 * @returns `{ status, ok, error?, pedido, renglones, huella?, aplicado? }`
 */
export async function editarRenglones(db, { grupoId, localId, pedidoId, renglones = [], usuarioId = null, aplicar = false, esperado = null } = {}) {
  const editable = await pedidoEditable(db, { grupoId, localId, pedidoId });
  if (!editable.ok) return editable;
  const { pedido, cabecera } = editable;
  const pedidos = Array.isArray(renglones) ? renglones : [];
  if (!pedidos.length) return { status: 400, ok: false, pedido: cabecera, error: "No llegó ningún renglón para editar. No se cambió nada." };
  const ids = pedidos.map((r) => Number(r.lineaId));
  if (new Set(ids).size !== ids.length) return { status: 400, ok: false, pedido: cabecera, error: "Un mismo renglón vino dos veces. No se cambió nada." };

  const todas = await renglonesDelPedido(db, { grupoId, pedidoId: pedido.id });
  const porId = new Map(todas.map((l) => [l.id, l]));
  const ajeno = ids.find((id) => !porId.has(id));
  if (ajeno != null) {
    return { status: 404, ok: false, pedido: cabecera, error: `El renglón ${ajeno} no es de la recepción #${pedido.id} (o es el original de uno dividido). No se cambió nada.` };
  }
  const lineas = ids.map((id) => porId.get(id));
  for (const l of lineas) {
    if (l.comprobante?.confirmadoEn != null) return { status: 409, ok: false, pedido: cabecera, error: `El papel del renglón ${l.orden} ya se confirmó. No se cambió nada.` };
    if (l.noVino) return { status: 409, ok: false, pedido: cabecera, error: `El renglón ${l.orden} está marcado como que no vino. No se cambió nada.` };
    if (l.productoLocalId == null) {
      return { status: 409, ok: false, pedido: cabecera, error: `El renglón ${l.orden} (${l.textoCrudo}) no tiene producto: sin ficha no hay bulto con qué leerlo. Vinculalo primero. No se cambió nada.` };
    }
  }
  // ── LOS RENGLONES DEL MISMO PRODUCTO VAN JUNTOS ───────────────────────
  //
  // La pantalla muestra en una sola fila los renglones del mismo producto de
  // la entrega y lee todos en la misma escala (`hermanosDelRenglon`). Editar
  // uno solo los dejaría leyéndose distinto: se piden todos en la misma
  // edición, cada uno con su cantidad.
  for (const l of lineas) {
    const hermanos = await hermanosDelRenglon(db, l);
    const faltan = hermanos.filter((h) => !ids.includes(h));
    if (faltan.length) {
      const nombres = faltan.map((h) => porId.get(h)?.orden ?? h).join(", ");
      return {
        status: 409,
        ok: false,
        pedido: cabecera,
        error: `El renglón ${l.orden} va junto con el renglón ${nombres} (el mismo producto en esta recepción): editalos en la misma operación. No se cambió nada.`,
      };
    }
  }

  const antes = await cargarConciliacion(db, { grupoId, localId, pedidoId: pedido.id });
  const analizados = analizadosPorId(antes);
  const bases = await factoresDe(db, lineas);
  const traducidos = new Map();
  for (const [i, l] of lineas.entries()) {
    const t = traducirPedido({ pedido: pedidos[i], linea: l, base: bases.get(l.id), analizado: analizados.get(l.id) });
    if (t.error) return { status: 422, ok: false, pedido: cabecera, error: t.error };
    traducidos.set(l.id, t);
  }

  const cambios = new Map([...traducidos].map(([id, t]) => [id, t.unidadElegida]));
  const despues = await conciliacionConCambios(db, { grupoId, localId, pedidoId: pedido.id, cambios });
  const vistoAntes = renglonesDeLaConciliacion(antes);
  const vistoDespues = renglonesDeLaConciliacion(despues);

  const filas = [];
  for (const l of lineas) {
    const t = traducidos.get(l.id);
    const a = comoSeVe(vistoAntes.get(l.id));
    const d = comoSeVe(vistoDespues.get(l.id));
    // El motor tiene que leerlo como se pidió: si no, no se escribe algo que
    // la pantalla después mostraría distinto.
    if (t.k != null && Number(d?.unidadesPorCadaCosaDelPapel) !== t.k) {
      return {
        status: 422,
        ok: false,
        pedido: cabecera,
        error: `Renglón ${l.orden}: con esa edición el motor no lo lee ${lecturaDicha(t.k, t.factor)} (lee ${d?.lectura ?? "sin lectura"}). No se aplica.`,
      };
    }
    // El subtotal del renglón es el del papel, antes y después.
    if (d?.subtotal != null && a?.subtotal != null && aCentavos(d.subtotal) !== aCentavos(a.subtotal)) {
      return { status: 422, ok: false, pedido: cabecera, error: `Renglón ${l.orden}: el subtotal cambiaría de ${pesos(a.subtotal)} a ${pesos(d.subtotal)}. No se aplica.` };
    }
    filas.push({
      renglon: l.orden,
      lineaId: l.id,
      descripcion: l.textoCrudo,
      producto: bases.get(l.id)?.nombre ?? null,
      cantidadDelPapel: Number(l.cantidad),
      seGuarda: { unidadElegida: t.unidadElegida, antes: l.unidadElegida ?? null },
      ...(t.kilos != null ? { kilosDelPapel: t.kilos } : {}),
      antes: a,
      despues: d,
    });
  }

  const huella = huellaDe(lineas);
  const sinCambio = filas.every((f) => f.seGuarda.unidadElegida === f.seGuarda.antes);
  if (!aplicar) return { status: 200, ok: true, pedido: cabecera, renglones: filas, huella, sinCambio };
  if (esperado == null || esperado !== huella) {
    return { status: 409, ok: false, pedido: cabecera, renglones: filas, error: "No se cambió nada: los renglones cambiaron desde la previsualización. Previsualizá de nuevo." };
  }

  const resultado = await db.$transaction(async (tx) => {
    // El mismo candado que confirmar, borrar el papel, dividir y reprocesar.
    await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedido.id} FOR UPDATE`;
    const ahora = await tx.pedidoProveedor.findFirst({ where: { id: pedido.id, grupoId }, select: { estado: true } });
    const releidas = await tx.comprobanteLinea.findMany({ where: { id: { in: ids } }, select: { id: true, unidadElegida: true, edicionDeLectura: true, cantidad: true, subtotalImpreso: true, subtotalCorregido: true } });
    if (ahora?.estado !== "ENVIADO" || huellaDe(releidas) !== esperado) return null;
    const en = new Date().toISOString();
    for (const l of releidas) {
      const t = traducidos.get(l.id);
      // Lo que había antes de la PRIMERA edición: deshacer vuelve ahí aunque se
      // haya editado dos veces.
      const anterior = l.edicionDeLectura?.anterior ?? { unidadElegida: l.unidadElegida ?? null };
      await tx.comprobanteLinea.update({
        where: { id: l.id },
        data: {
          unidadElegida: t.unidadElegida,
          edicionDeLectura: {
            anterior,
            puesto: {
              unidadElegida: t.unidadElegida,
              factura: t.factura,
              ...(t.bultosPorCaja ? { bultosPorCaja: Number(t.bultosPorCaja) } : {}),
              ...(t.cantidad != null ? { cantidad: t.cantidad } : {}),
              ...(t.costo != null ? { costo: t.costo, costoEs: t.costoEs } : {}),
            },
            usuarioId: usuarioId ?? null,
            en,
          },
        },
      });
    }
    await anotar(tx, { pedido, grupoId, localId, accion: "pedido.editar_renglon", filas });
    return true;
  }, OPCIONES_TX_EDICION);
  if (!resultado) {
    return { status: 409, ok: false, pedido: cabecera, renglones: filas, error: "No se cambió nada: la recepción cambió desde la previsualización (se confirmó, se anuló o alguien tocó esos renglones). Previsualizá de nuevo." };
  }
  const siembra = await seguirLaEscala(db, { pedido, grupoId, localId });
  return { status: 200, ok: true, aplicado: true, pedido: cabecera, renglones: filas, siembra };
}

/**
 * VER O APLICAR DESHACER LA EDICIÓN: los renglones vuelven a lo que tenían
 * antes de la primera edición. Sin `lineaIds`, todos los editados de la
 * recepción.
 */
export async function deshacerEdicion(db, { grupoId, localId, pedidoId, lineaIds = null, aplicar = false, esperado = null } = {}) {
  const editable = await pedidoEditable(db, { grupoId, localId, pedidoId });
  if (!editable.ok) return editable;
  const { pedido, cabecera } = editable;
  const todas = await renglonesDelPedido(db, { grupoId, pedidoId: pedido.id });
  const editadas = todas.filter((l) => l.edicionDeLectura != null);
  let lineas = editadas;
  if (Array.isArray(lineaIds) && lineaIds.length) {
    const pedidas = lineaIds.map(Number);
    const noEditada = pedidas.find((id) => !editadas.some((l) => l.id === id));
    if (noEditada != null) {
      return { status: 404, ok: false, pedido: cabecera, error: `El renglón ${noEditada} no es de la recepción #${pedido.id} o no tiene ninguna edición que deshacer. No se cambió nada.` };
    }
    lineas = editadas.filter((l) => pedidas.includes(l.id));
  }
  if (!lineas.length) {
    return { status: 422, ok: false, pedido: cabecera, error: `La recepción #${pedido.id} no tiene renglones editados: no hay nada que deshacer.` };
  }

  const cambios = new Map(lineas.map((l) => [l.id, l.edicionDeLectura?.anterior?.unidadElegida ?? null]));
  const antes = await cargarConciliacion(db, { grupoId, localId, pedidoId: pedido.id });
  const despues = await conciliacionConCambios(db, { grupoId, localId, pedidoId: pedido.id, cambios });
  const vistoAntes = renglonesDeLaConciliacion(antes);
  const vistoDespues = renglonesDeLaConciliacion(despues);
  const bases = await factoresDe(db, lineas);
  const filas = lineas.map((l) => ({
    renglon: l.orden,
    lineaId: l.id,
    descripcion: l.textoCrudo,
    producto: bases.get(l.id)?.nombre ?? null,
    cantidadDelPapel: Number(l.cantidad),
    seGuarda: { unidadElegida: cambios.get(l.id), antes: l.unidadElegida ?? null },
    edicion: l.edicionDeLectura,
    antes: comoSeVe(vistoAntes.get(l.id)),
    despues: comoSeVe(vistoDespues.get(l.id)),
  }));
  const huella = huellaDe(lineas);
  if (!aplicar) return { status: 200, ok: true, pedido: cabecera, renglones: filas, huella };
  if (esperado == null || esperado !== huella) {
    return { status: 409, ok: false, pedido: cabecera, renglones: filas, error: "No se cambió nada: los renglones cambiaron desde la previsualización. Previsualizá de nuevo." };
  }
  const ids = lineas.map((l) => l.id);
  const resultado = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PedidoProveedor" WHERE id = ${pedido.id} FOR UPDATE`;
    const ahora = await tx.pedidoProveedor.findFirst({ where: { id: pedido.id, grupoId }, select: { estado: true } });
    const releidas = await tx.comprobanteLinea.findMany({ where: { id: { in: ids } }, select: { id: true, unidadElegida: true, edicionDeLectura: true, cantidad: true, subtotalImpreso: true, subtotalCorregido: true } });
    if (ahora?.estado !== "ENVIADO" || huellaDe(releidas) !== esperado) return null;
    for (const l of releidas) {
      await tx.comprobanteLinea.update({ where: { id: l.id }, data: { unidadElegida: cambios.get(l.id), edicionDeLectura: null } });
    }
    await anotar(tx, { pedido, grupoId, localId, accion: "pedido.deshacer_edicion_renglon", filas });
    return true;
  }, OPCIONES_TX_EDICION);
  if (!resultado) {
    return { status: 409, ok: false, pedido: cabecera, renglones: filas, error: "No se cambió nada: la recepción cambió desde la previsualización (se confirmó, se anuló o alguien tocó esos renglones). Previsualizá de nuevo." };
  }
  const siembra = await seguirLaEscala(db, { pedido, grupoId, localId });
  return { status: 200, ok: true, aplicado: true, pedido: cabecera, renglones: filas, siembra };
}

/**
 * LA LÍNEA DEL PEDIDO SIGUE A LA ESCALA DEL PAPEL: la misma siembra que corre
 * la pantalla después de guardar una elección (`recepcion/correccion`). Nunca
 * tira: lo escrito ya está.
 */
async function seguirLaEscala(db, { pedido, grupoId, localId }) {
  if (!pedido.nacidoDeFactura) return null;
  try {
    const s = await sembrarPedidoDesdeFactura(db, { pedidoId: pedido.id, grupoId, localId });
    return s?.ok === true ? s : null;
  } catch (e) {
    console.error("No se pudo rehacer la línea del pedido con la escala editada:", e?.message);
    return null;
  }
}

/** La fila de la Bitácora: qué renglón, cómo se leía y cómo queda. */
function anotar(tx, { pedido, grupoId, localId, accion, filas }) {
  const nombre = `Recepción #${pedido.id}${pedido.proveedor?.nombre ? ` · ${pedido.proveedor.nombre}` : ""}`;
  const decir = (v) =>
    v
      ? `${v.lectura ?? "sin lectura"}: ${numeroEscrito(v.cantidadEnBultos)} bultos, ${numeroEscrito(v.cantidadEnUnidades)} unidades, ${pesos(v.costoDelPapelPorBulto)} el bulto en el papel${v.diferenciaContraElErpPct != null ? `, ${v.diferenciaContraElErpPct} % contra el ERP` : ""}`
      : "—";
  return registrarEnBitacora(tx, {
    accion,
    entidad: "Pedido",
    entidadId: pedido.id,
    entidadNombre: nombre,
    localId: localId ?? null,
    grupoId,
    cambios: [
      {
        entidad: "Pedido",
        nombre,
        id: String(pedido.id),
        campos: filas.map((f) => ({
          label: `Renglón ${f.renglon} (${f.descripcion})`,
          antes: decir(f.antes),
          despues: decir(f.despues),
        })),
      },
    ],
  });
}
