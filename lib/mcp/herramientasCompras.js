// lib/mcp/herramientasCompras.js
//
// COMPRAS Y RECEPCIÓN DESDE EL CHAT (2026-12-10).
//
// Copia de lo que hacen hoy las pantallas, por sus rutas y con sus reglas. El
// MCP no tiene reglas propias: lo que no estaba claro se resolvió leyendo el
// repo, y cada decisión dice de dónde sale.
//
//   · editar_pedido_proveedor → el editor de Compras ("Continuar" un borrador,
//     `nueva?pedidoId=`): agregar-item, editar-item y eliminar-item. Solo en
//     BORRADOR, como la pantalla (las rutas de agregar y quitar aceptan
//     también ENVIADO, pero ninguna pantalla edita un pedido enviado). La
//     unidad de una línea nueva es la de compra del producto, porque en modo
//     continuar la pantalla no deja alternar bulto/unidad.
//   · consultar_pedidos_proveedor (lectura) → /listar y /obtener.
//   · cambiar_estado_pedido_proveedor → "Confirmar" (/confirmar) y "Enviar"
//     (`useAccionesEnvioPedido`: confirma si es borrador y marca enviado).
//   · confirmar_recepcion → "Confirmar" de Recibir mercadería: el cierre por
//     /recibir/[id] con el mismo cuerpo que arma la pantalla
//     (`cierreDeRecepcion.js`) y, en `decisionesDePrecio`, la decisión de
//     precio de cada renglón (lo que la hoja de Corregir guarda por
//     /comprobantes/aceptar-precio), que `recibir` guarda en lote con los
//     mismos controles y en la misma transacción (2026-12-10). Un costo
//     escrito a mano viaja en `costosElegidos` (`recepcion/costoElegido.js`).
//   · consultar_faltantes_proveedor (lectura) → el catálogo del pedido
//     (/compras-proveedor/productos) más lo pedido y no recibido.
//   · consultar_cuenta_corriente_proveedor (lectura) → las rutas de Finanzas →
//     Pagos a proveedores, con sus mismos números.
//
// Las que escriben van en dos pasos (`enDosPasos`) y escriben una fila propia
// en la Bitácora ("pedido.editar", …) de la que cuelgan, por `operacionId`,
// las filas que escriben las rutas que corre.

import { z } from "zod";

import { GET as rutaPedidoObtener } from "@/app/api/compras-proveedor/obtener/route";
import { GET as rutaPedidosListar } from "@/app/api/compras-proveedor/listar/route";
import { GET as rutaComprasProductos } from "@/app/api/compras-proveedor/productos/route";
import { POST as rutaAgregarItem } from "@/app/api/compras-proveedor/agregar-item/[id]/route";
import { POST as rutaEditarItem } from "@/app/api/compras-proveedor/editar-item/[id]/route";
import { POST as rutaEliminarItem } from "@/app/api/compras-proveedor/eliminar-item/[id]/route";
import { POST as rutaConfirmarPedido } from "@/app/api/compras-proveedor/confirmar/[id]/route";
import { POST as rutaMarcarEnviado } from "@/app/api/compras-proveedor/marcar-enviado/[id]/route";
import { GET as rutaConciliacion } from "@/app/api/compras-proveedor/conciliacion/[pedidoId]/route";
import { POST as rutaRecibir } from "@/app/api/compras-proveedor/recibir/[id]/route";
import { GET as rutaCuentasPorPagar } from "@/app/api/finanzas/pagos-proveedores/route";
import { GET as rutaCuentaPorPagar } from "@/app/api/finanzas/pagos-proveedores/[cuentaId]/route";
import { conAuditoriaPropia, seedAuditoria } from "@/lib/auditoria/contexto";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { ORIGEN_MCP, sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { checkPerm } from "@/lib/authorize";
import { confirmacionId, enDosPasos, localIdOpcional, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import { paginaDeLista, TAMANIO_PAGINA_CONTROL_MAXIMO } from "@/lib/mcp/herramientasStock";
import { huellaDelPedidoProveedor } from "@/lib/mcp/deshacerDelChat";
import { datosDeRecorte } from "@/lib/mcp/recorte";
import { naturalezaLinea, pesoPorPieza, subtotalLinea } from "@/lib/compras-proveedor/calculoPedido";
import { baseDeProducto, costoParaUnidad } from "@/lib/compras-proveedor/importacion/merge";
import { costoLineaAMaestro } from "@/lib/compras-proveedor/costoMaestro";
import { costoElegidoPuedeEntrar } from "@/lib/compras-proveedor/recepcion/costoElegido";
import { decisionDeCostoSugerida, SITUACION } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { DECISION_DE_PRECIO, decisionVigente } from "@/lib/compras-proveedor/decisionDePrecio";
import { contadaEnCero, costoQueProponeElPapel, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";
import { cuantosProductos } from "@/lib/compras-proveedor/loQueEntro";
import { loQueEntraEnElCierre } from "@/lib/compras-proveedor/lecturaDelCierre";
import { textoDelRegalo } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { costoComoLoMandaLaPantalla } from "@/lib/compras-proveedor/comprobante/aceptarPrecioServer";
import {
  cantidadEnEscalaDelPedido,
  costoPropioParaDecidir,
  hayQueDecidirElPrecio,
  motivoSinComparacion,
  quedoEnBultos,
  saltoDePrecioAceptable,
  sePuedeCompararElPrecio,
  subaSinElegir,
  unidadesFisicasDeLaFactura,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import {
  costosQueNoSeTocan,
  kilosCargados,
  kilosDelCierre,
  kilosQueTraeElPapel,
  laLineaEntera,
  llegaronSinPapel,
  loContadoDelCierre,
  loQueSeMandaARecibir,
  renglonesDeLaLinea,
  resumenDelCierre,
  unidadesDeLosRenglones,
} from "@/lib/compras-proveedor/cierreDeRecepcion";
import { unidadesFisicasDe } from "@/lib/transferencias/recepcion";
import { bultosYSueltas } from "@/lib/unidades/reglaDeUnidades";
import { elTotalLoDicenLasBoletas, totalDeLasFacturasDelCierre } from "@/lib/compras-proveedor/pagoDelCierre";
import { BOLETA_SIN_PRODUCTOS, cuentaDelCierre, textoDeLoQueEntraSinPapel, textoDelTotal } from "@/lib/compras-proveedor/cuentaDelCierre";
import { enumerar } from "@/lib/stock/presentacion";
import { avisoDeRepetida, comprobanteConLaMismaIdentidad } from "@/lib/compras-proveedor/comprobante/facturaRepetida";
import { direccionDeDiferencia, MOTIVO_DIFERENCIA, motivoExigeDetalle, motivoPermitidoPara } from "@/lib/stock/motivosDeDiferencia";
import { ESTADOS_PEDIDO_PROVEEDOR_CERRADOS } from "@/lib/productos/presentacion/cambioDePresentacionServer";
import { esFiambreFijoEnUbicacion, toUnidades, unidadesDeStockPorEscalon } from "@/lib/conversiones/stock";
import { sugeridoDeCompra } from "@/lib/compras-proveedor/sugeridoDeCompra";
import { calendarioDeCuentas, cuentaVencida } from "@/lib/finanzas/calendarioDePagos";
import { FILTRO_CUENTAS } from "@/lib/finanzas/pagosProveedores";
import { cuentasEnOrdenDeLaPantalla } from "@/lib/mcp/pagoProveedorDelChat";
import { rangoDelPeriodo, UNIDADES } from "@/lib/transferencias/periodoDePago";
import { hoyArgentinaISO } from "@/lib/fechas/rangoArgentina";
import { aCentavos, desdeCentavos } from "@/lib/caja/efectivoEsperado";

// ── LÍMITES Y ARGUMENTOS ───────────────────────────────────────────────────

/** Los renglones que una edición puede tocar de una vez: el tope de crear_pedido_proveedor. */
export const MAX_RENGLONES_EDICION = 300;
/** Los renglones de una recepción que se pueden ajustar de una vez. */
export const MAX_RENGLONES_RECEPCION = 300;
/** El tope de página de las rutas de pedidos (/listar no da más de 50). */
export const TAMANIO_PAGINA_PEDIDOS_MAXIMO = 50;
export const TAMANIO_PAGINA_PEDIDOS_POR_DEFECTO = 20;

export const ESTADOS_DE_PEDIDO = Object.freeze(["BORRADOR", "CONFIRMADO", "ENVIADO", "RECIBIDO", "ANULADO"]);
export const ESTADO_DESTINO = Object.freeze({ CONFIRMADO: "confirmado", ENVIADO: "enviado" });
export const COSTO_MASIVO = Object.freeze({ PAPEL: "papel", ERP: "erp", MAYOR: "mayor" });
export const VISTA_CUENTA = Object.freeze({ RESUMEN: "resumen", PENDIENTES: "pendientes", PAGOS: "pagos" });

const motivo = z.string().min(1).max(300).optional().describe("Por qué se hace, si el usuario lo dice. Queda en la Bitácora del ERP.");
const pedidoId = z.number().int().positive().describe("Número del pedido a proveedor (el #).");
const productoId = z.number().int().positive().describe("Id del producto (el de buscar_productos o listar_productos_proveedor).");
const precioDeLinea = z
  .number()
  .min(0)
  .optional()
  .describe("Costo de UNA cosa de la escala de la línea: del bulto si va en bultos, de la unidad si va en unidades, del kilo si se pesa. 0 deja la línea sin costo, como borrar el costo en la pantalla.");
const cantidadDeLinea = z
  .number()
  .int()
  .describe("Cantidad entera en el formato de compra del producto: bultos si va en bultos (factorPack), unidades si va en unidades, kilos si se compra por kilo, piezas si es fiambre.");
const paginaArg = z.number().int().positive().optional().describe("Página, desde 1.");
const tamanioPaginaArg = (max, defecto) => z.number().int().positive().max(max).optional().describe(`Cuántos por página (por defecto ${defecto}, máximo ${max}).`);
const fechaArg = (que) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe(`${que} (AAAA-MM-DD, de Argentina).`);

// ── CÓMO SE DICE UNA LÍNEA DEL PEDIDO ──────────────────────────────────────

const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const redondear = (v) => (v === null ? null : Math.round(v * 100) / 100);

/** La cantidad como la dice la pantalla: bultos de N, unidades, kilos o piezas. */
export function textoCantidad(base, cantidad, unidad, enKilos = false) {
  const c = Number(cantidad);
  if (enKilos) return `${c} kg`;
  switch (naturalezaLinea(base)) {
    case "FIAMBRE":
      return `${c} pieza(s), por kilo`;
    case "KG":
      return `${c} kg`;
    case "PACK":
      return unidad === "UNIDAD" ? `${c} unidad(es) sueltas` : `${c} bulto(s) de ${Number(base?.factor_pack)}`;
    default:
      return `${c} unidad(es)`;
  }
}

/** De qué es el costo de la línea: del bulto, de la unidad o del kilo. */
export function costoPor(base, unidad) {
  const nat = naturalezaLinea(base);
  if (nat === "FIAMBRE" || nat === "KG") return "kilo";
  if (nat === "PACK" && unidad !== "UNIDAD") return "bulto";
  return "unidad";
}

/** La unidad que toma una línea nueva en el editor en modo continuar. */
const unidadDeLineaNueva = (producto) => (producto?.modoCompra === "UNIDAD" ? "UNIDAD" : "BULTO");

/** Una línea del pedido (de /obtener) en su forma de trabajo. */
function lineaDelPedido(d) {
  const base = d.producto?.base ?? null;
  return {
    detalleId: d.id,
    productoId: base?.id ?? null,
    productoLocalId: d.productoLocalId,
    nombre: base?.nombre ?? d.producto?.nombre ?? `Producto #${d.productoLocalId}`,
    cantidad: Number(d.cantidad),
    unidad: d.unidad ?? "BULTO",
    precio: n(d.precioCosto),
    base,
    // La puso el papel en kilos (`loQueDicenLosPapeles`).
    enKilos: d.cantidadEnKilos === true,
  };
}

/** La misma línea como se muestra: cantidad, costo y subtotal. */
function vistaDeLinea(l) {
  if (!l) return null;
  const sub = l.precio > 0 ? subtotalLinea({ base: l.base, cantidad: l.cantidad, costo: l.precio, ...(l.enKilos ? { kg: l.cantidad } : {}) }) : null;
  return {
    cantidad: l.cantidad,
    unidad: l.unidad,
    texto: textoCantidad(l.base, l.cantidad, l.unidad, l.enKilos),
    costo: l.precio,
    costoPor: costoPor(l.base, l.unidad),
    subtotal: sub?.subtotal == null ? null : redondear(sub.subtotal),
    ...(sub?.advertencia ? { advertencia: sub.advertencia } : {}),
  };
}

/** El total como `totalPedido` de /listar: una línea sin costo no suma. */
const totalDe = (lineas) => redondear(lineas.reduce((acc, l) => acc + (vistaDeLinea(l)?.subtotal ?? 0), 0));

/** Lo que queda en el resultado para poder volver atrás: producto, cantidad, unidad y costo. */
const compacto = (lineas) =>
  lineas
    .map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, unidad: l.unidad, precio: l.precio }))
    .sort((a, b) => a.productoId - b.productoId);

const linkDelPedido = (ctx, id) => `${ctx.raizPublica}/modulos/compras-proveedor/${id}`;

// ── LA FILA PROPIA EN LA BITÁCORA ──────────────────────────────────────────

/**
 * La fila de la operación: a nombre del usuario, con origen MCP, el motivo y,
 * en una prueba, anotada en ella. Devuelve la fila, cuyo id es la operación de
 * la que cuelgan las filas de las rutas.
 */
async function filaDeLaOperacion(ctx, { accion, pedido, localId, campos, motivo: texto = null, operacionId = null }) {
  return conAuditoriaPropia(
    () => {
      seedAuditoria({ usuarioId: ctx.usuario.id, localId: localId ?? null });
      return ctx.db.$transaction((tx) => registrarEnBitacora(tx, { ...operacionDelPedido({ accion, pedido, localId, campos }), operacionId }));
    },
    { origen: ORIGEN_MCP, motivo: texto, prueba: ctx.captura }
  );
}

/**
 * La fila de la operación, sin escribir. Confirmar una recepción la manda a la
 * ruta (`operacionPendiente`), que la escribe adentro de la transacción del
 * cierre: si el cierre no entra, la fila tampoco (2026-12-15, la #1074).
 */
function operacionDelPedido({ accion, pedido, localId, campos }) {
  return {
    accion,
    entidad: "Pedido a proveedor",
    entidadId: pedido,
    entidadNombre: `Pedido #${pedido}`,
    localId: localId ?? null,
    cambios: [{ entidad: "Pedido a proveedor", nombre: `Pedido #${pedido}`, id: String(pedido), campos }],
  };
}

/** Si una operación de varias rutas se corta a la mitad, se dice en la Bitácora qué quedó hecho. */
async function filaIncompleta(ctx, { accion, pedido, localId, operacion, hechos, error }) {
  await filaDeLaOperacion(ctx, {
    accion,
    pedido,
    localId,
    operacionId: operacion,
    campos: [
      { label: "Quedó hecho", antes: null, despues: hechos.length ? hechos.join("; ").slice(0, 500) : "nada" },
      { label: "Frenó en", antes: null, despues: String(error ?? "").slice(0, 300) },
    ],
  });
}

const errorDe = (r) => r?.datos?.queHacer ?? r?.datos?.error ?? `la ruta contestó ${r?.status}`;

// ── EL PEDIDO ──────────────────────────────────────────────────────────────

async function leerPedido(consultar, id) {
  const o = await consultar(rutaPedidoObtener, "/api/compras-proveedor/obtener", { id });
  if (o.status !== 200 || !o.datos?.ok) {
    return { respuesta: { status: o.status, datos: { ok: false, error: `Pedido #${id}: ${o.datos?.error ?? "no se pudo leer."}` } } };
  }
  return { pedido: o.datos.item, extra: o.datos };
}

// ── EDITAR UN PEDIDO ───────────────────────────────────────────────────────

/** El plan de la edición, o los errores que la frenan. */
function planDeEdicion(a, lineas, catalogo) {
  const errores = [];
  const porProducto = new Map(lineas.map((l) => [l.productoId, l]));
  const despues = new Map(lineas.map((l) => [l.productoId, { ...l }]));
  const tocados = new Set();
  const marcar = (id, que) => {
    if (tocados.has(id)) errores.push(`El producto ${id} aparece más de una vez entre agregar, quitar y cambiar (${que}).`);
    tocados.add(id);
  };
  const agregados = [];

  for (const ag of a.agregar ?? []) {
    marcar(ag.productoId, "agregar");
    if (porProducto.has(ag.productoId)) {
      errores.push(`${porProducto.get(ag.productoId).nombre} (${ag.productoId}) ya está en el pedido: para cambiarlo usá 'cambiar'.`);
      continue;
    }
    if (!(ag.cantidad >= 1)) {
      errores.push(`Producto ${ag.productoId}: la cantidad para agregar tiene que ser 1 o más.`);
      continue;
    }
    const p = catalogo?.porBase.get(ag.productoId);
    if (!p) {
      errores.push(
        catalogo?.recortado
          ? `El producto ${ag.productoId} no está entre los ${catalogo.items.length} primeros del catálogo de este proveedor, que tiene ${catalogo.total}: quedaron afuera ${catalogo.total - catalogo.items.length} y no se pueden agregar por acá.`
          : `El producto ${ag.productoId} no está en el catálogo de este proveedor para esta ubicación.`
      );
      continue;
    }
    const unidad = unidadDeLineaNueva(p);
    const precio =
      ag.precio !== undefined
        ? ag.precio > 0
          ? ag.precio
          : null
        : costoParaUnidad({ costoMaestro: p.precio_costo, unidad, producto: p });
    const base = { ...baseDeProducto(p), id: p.baseId, nombre: p.nombre, pesoReferenciaKg: p.pesoReferenciaKg, pesoPromedioKg: p.pesoPromedioKg };
    const linea = { detalleId: null, productoId: p.baseId, productoLocalId: p.productoLocalId, nombre: p.nombre, cantidad: ag.cantidad, unidad, precio: n(precio), base };
    despues.set(p.baseId, linea);
    agregados.push(linea);
  }
  for (const id of a.quitar ?? []) {
    marcar(id, "quitar");
    if (!porProducto.has(id)) errores.push(`El producto ${id} no está en el pedido: no hay nada que quitar.`);
    else despues.delete(id);
  }
  for (const c of a.cambiar ?? []) {
    marcar(c.productoId, "cambiar");
    const l = porProducto.get(c.productoId);
    if (!l) {
      errores.push(`El producto ${c.productoId} no está en el pedido: para sumarlo usá 'agregar'.`);
      continue;
    }
    if (c.cantidad === undefined && c.precio === undefined) {
      errores.push(`${l.nombre}: decí la cantidad o el costo nuevo.`);
      continue;
    }
    if (c.cantidad !== undefined && c.cantidad < 0) {
      errores.push(`${l.nombre}: la cantidad no puede ser negativa.`);
      continue;
    }
    // Cantidad 0 es quitar, como en la pantalla.
    if (c.cantidad === 0) {
      despues.delete(c.productoId);
      continue;
    }
    despues.set(c.productoId, {
      ...l,
      ...(c.cantidad !== undefined ? { cantidad: c.cantidad } : {}),
      ...(c.precio !== undefined ? { precio: c.precio > 0 ? c.precio : null } : {}),
    });
  }
  return { errores, despues: [...despues.values()], agregados };
}

/** Qué se le hace a cada línea, en el orden en que se corre: cambios, altas y bajas al final. */
function pasosDeEdicion(lineas, despues) {
  const antes = new Map(lineas.map((l) => [l.productoId, l]));
  const luego = new Map(despues.map((l) => [l.productoId, l]));
  const cambios = [];
  const altas = [];
  const bajas = [];
  for (const l of despues) {
    const a = antes.get(l.productoId);
    if (!a) altas.push(l);
    else if (a.cantidad !== l.cantidad || (a.precio ?? null) !== (l.precio ?? null)) cambios.push({ antes: a, despues: l });
  }
  for (const l of lineas) if (!luego.has(l.productoId)) bajas.push(l);
  return { cambios, altas, bajas };
}

function renglonesDeEdicion(lineas, despues) {
  const antes = new Map(lineas.map((l) => [l.productoId, l]));
  const luego = new Map(despues.map((l) => [l.productoId, l]));
  const ids = [...new Set([...lineas.map((l) => l.productoId), ...despues.map((l) => l.productoId)])];
  return ids.map((id) => {
    const a = antes.get(id) ?? null;
    const d = luego.get(id) ?? null;
    const cambio = !a ? "agrega" : !d ? "quita" : a.cantidad !== d.cantidad || (a.precio ?? null) !== (d.precio ?? null) ? "cambia" : "igual";
    return { producto: (d ?? a).nombre, productoId: id, cambio, antes: vistaDeLinea(a), despues: vistaDeLinea(d) };
  });
}

const textoDeVista = (v) => (v ? `${v.texto}${v.costo != null ? ` a $${v.costo} el ${v.costoPor}` : " sin costo"}` : "—");

async function catalogoDelProveedor(consultar, proveedorId) {
  const r = await consultar(rutaComprasProductos, "/api/compras-proveedor/productos", { proveedorId });
  if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
  const items = r.datos.items ?? [];
  return { items, porBase: new Map(items.map((p) => [Number(p.baseId), p])), total: r.datos.total ?? items.length, recortado: r.datos.recortado === true };
}

// ── LA RECEPCIÓN ───────────────────────────────────────────────────────────

/** Renglones del papel que no son producto: no se vinculan ni tienen costo. */
const noEsProducto = (f) => f?.envase === true || f?.cargo === true || f?.descuento === true || f?.cambio === true;

const mismoMonto = (a, b) => a != null && b != null && Math.abs(Number(a) - Number(b)) < 0.005;

/**
 * ── LO QUE LA PANTALLA NO PUEDE ACEPTAR: UNA DIFERENCIA DE 1000 % O MÁS ────
 *
 * Aceptar el precio del papel guarda la diferencia en
 * `ComprobanteLinea.diferenciaPct`, que es `Decimal(6, 3)`: no entra un valor
 * de 1000 o más. En la pantalla ese "Aceptar" termina en "falla del sistema"
 * (medido el 2026-12-10 con un costo que salta 30 veces: 2900 %), así que hoy
 * nadie puede tomar ese precio. Acá se dice antes de escribir nada, con el
 * mismo número que guardaría la ruta (`precio.clasificacion` de la fila).
 */
export const DIFERENCIA_PCT_QUE_SE_PUEDE_GUARDAR = 1000;
const diferenciaQueNoSeGuarda = (f) => {
  const pct = n(f?.precio?.clasificacion?.diferenciaPct);
  return pct != null && Math.abs(Math.round(pct * 1000) / 1000) >= DIFERENCIA_PCT_QUE_SE_PUEDE_GUARDAR ? pct : null;
};

/**
 * La decisión de costo de un renglón con lo que pidió el usuario.
 *
 * Lo que ya se contestó en la recepción (`decisionVigente`) queda: solo lo cambia
 * lo dicho para ESE renglón. El masivo vale para los que nadie contestó y, sin
 * nada, va el más alto, como viene marcado en la hoja de Corregir
 * (`decisionDeCostoSugerida`). Hasta el 2026-12-31 confirmar sin decir nada
 * pisaba con el más alto lo que alguien había dejado en la pantalla.
 *
 * @returns `{ que, decision, monto, queda, bloqueo }`: `decision` es la que
 * viaja en `decisionesDePrecio` (o null si no hay que guardar ninguna);
 * `monto`, un costo escrito.
 */
export function costoDelRenglon(f, { pedido = null, masivo = COSTO_MASIVO.MAYOR } = {}) {
  // Con regalo del mismo producto, el dividido (`costoConRegalo.js`).
  const papel = costoQueProponeElPapel(f);
  const erp = costoDelErp(f);
  const contestado = precioContestadoEnLaRecepcion(f);
  if ((contestado === "papel" || contestado === "erp") && (pedido == null || pedido === contestado)) {
    return { que: contestado, decision: null, monto: null, queda: contestado === "papel" ? papel : erp };
  }
  const elegido = pedido ?? masivo ?? COSTO_MASIVO.MAYOR;
  const sugerida = decisionDeCostoSugerida({ papel, tuyo: erp, variacionPct: f.variacionNormalPct, factorPack: f.factorPack });
  const hayDiferencia = papel != null && erp != null && !mismoMonto(papel, erp);
  const sePuedeAceptar = f.bonificado !== true && (sePuedeCompararElPrecio(f) || saltoDePrecioAceptable(f));
  const enorme = diferenciaQueNoSeGuarda(f);
  const elPapel = () =>
    !hayDiferencia
      ? { que: "papel", decision: null, monto: null, queda: erp ?? papel }
      : enorme != null
      ? { bloqueo: `no se puede tomar el costo del papel: se mueve ${enorme} % contra el del ERP, y la pantalla tampoco deja aceptarlo (el ERP no guarda una diferencia de ${DIFERENCIA_PCT_QUE_SE_PUEDE_GUARDAR} % o más). Revisá el papel con el usuario, o dejá el del ERP.` }
      : sePuedeAceptar
      ? { que: "papel", decision: DECISION_DE_PRECIO.ACEPTA_FACTURA, monto: null, queda: papel }
      : { bloqueo: `no se puede tomar el costo del papel: ${f.bonificado === true ? "viene bonificado (sin costo)." : motivoSinComparacion(f) ?? "no hay dos precios para comparar."}` };
  // Con el producto en dos escalas la hoja no pregunta el precio, así que no hay
  // decisión que guardar: guardar una por renglón chocaba y no dejaba confirmar.
  const elErp = () => ({ que: "erp", decision: hayDiferencia && f.sinJuntar !== true ? DECISION_DE_PRECIO.DEJA_EL_MIO : null, monto: null, queda: erp });

  if (typeof elegido === "number") {
    if (mismoMonto(elegido, papel)) return elPapel();
    if (mismoMonto(elegido, erp)) return elErp();
    if (!(f.pedidoDetalleId > 0)) return { bloqueo: "no está en el pedido, así que no tiene costo que escribir." };
    const puede = costoElegidoPuedeEntrar({ costo: elegido, anterior: erp });
    if (!puede.puede) return { bloqueo: puede.porque };
    return { que: "monto", decision: null, monto: elegido, queda: elegido };
  }
  if (elegido === COSTO_MASIVO.PAPEL) return elPapel();
  if (elegido === COSTO_MASIVO.ERP) return elErp();
  // "mayor": lo que viene marcado. Sin diferencia no hay nada que decidir.
  if (!hayDiferencia) return { que: "igual", decision: null, monto: null, queda: erp ?? papel };
  // La hoja no trae nada marcado en un salto de escala ni en una suba de más
  // del 35 %: hay que elegir a mano (`subaSinElegir`, Emanuel 2026-11-05).
  if (sugerida.situacion === SITUACION.ESCALA || subaSinElegir(f) || !sePuedeAceptar) {
    return {
      bloqueo:
        `el papel cobra $${papel} y el ERP tiene $${erp}: la hoja no trae ninguna opción marcada${motivoSinComparacion(f) ? ` (${motivoSinComparacion(f)})` : ""}. ` +
        "Preguntale al usuario y elegí para este renglón 'papel', 'erp' o un monto en costoPorRenglon.",
    };
  }
  return sugerida.elMasAlto === "papel" ? elPapel() : elErp();
}

/**
 * LO QUE YA SE CONTESTÓ SOBRE EL PRECIO DE ESTE RENGLÓN, COMO LO LEE LA PANTALLA:
 * "papel", "erp", "sin contestar", o null si no hay nada que contestar.
 */
export function precioContestadoEnLaRecepcion(f) {
  const d = decisionVigente(f)?.decision;
  if (d) return d === DECISION_DE_PRECIO.ACEPTA_FACTURA ? "papel" : "erp";
  return hayQueDecidirElPrecio(f) ? "sin contestar" : null;
}

/**
 * El costo propio de un renglón. Ya contestado, el de la ficha: al aceptar, la
 * línea del pedido pasa a valer lo del papel, y dejar el del ERP deja la ficha.
 */
const costoDelErp = (f) => n((decisionVigente(f) ? f.costoMaestroHoy : null) ?? costoPropioParaDecidir(f));

/** Lo que se pidió para este renglón cambia lo que alguien ya eligió: se dice. */
function avisoDeQueSeCambiaLoElegido(f, costo) {
  const elegido = precioContestadoEnLaRecepcion(f);
  if (!costo || costo.bloqueo || (elegido !== "papel" && elegido !== "erp")) return null;
  // Un monto escrito siempre es un cambio; sin decisión que guardar, queda lo elegido.
  const cambia = costo.que === "monto" || (costo.decision !== null && costo.que !== elegido);
  if (!cambia) return null;
  return `En la recepción ya se eligió ${elegido === "papel" ? "el costo del papel" : "dejar el costo del ERP"} y lo que pediste para este renglón lo cambia. Para respetarlo, no digas ningún costo en este renglón.`;
}

/** ¿El costo que queda se aleja del ERP más que la variación normal del proveedor? */
export function fueraDeLaVariacion(f, queda) {
  const erp = costoDelErp(f);
  if (!(erp > 0) || queda == null) return null;
  const pct = ((Number(queda) - erp) / erp) * 100;
  const limite = Math.abs(n(f.variacionNormalPct) ?? 10);
  return Math.abs(pct) > limite + 1e-9 ? { diferenciaPct: Math.round(pct * 10) / 10, variacionNormalPct: limite } : null;
}

/** Lo que la pantalla tiene al abrir el pedido: lo contado, las sueltas, los kilos y los motivos. */
function estadoInicialDeLaPantalla(detalles) {
  const contados = {};
  // Lo pedido, donde nadie contó: no es un conteo (`loContadoDelCierre`).
  const pedidas = {};
  const kgRecibidos = kilosCargados(detalles);
  const sueltas = {};
  const fisicas = {};
  const motivos = {};
  const costos = {};
  for (const d of detalles) {
    contados[d.id] = Number(d.cantidadRecibida ?? d.cantidad);
    if (d.cantidadRecibida == null) pedidas[d.id] = contados[d.id];
    if (d.unidadesSueltas != null) sueltas[d.id] = Number(d.unidadesSueltas);
    if (d.unidadesFisicas != null) fisicas[d.id] = Number(d.unidadesFisicas);
    if (d.motivoPrincipal) motivos[d.id] = { principal: d.motivoPrincipal, detalle: d.motivoDetalle ?? "" };
    costos[d.id] = costoComoLoMandaLaPantalla(d.precioCosto);
  }
  return { contados, pedidas, kgRecibidos, sueltas, fisicas, motivos, costos };
}

/** Una línea por unidad que el papel trae en bultos: el chat la dice y la lee en unidades, como la cuenta el cierre. */
const seDiceEnUnidades = (f) => f.cantidadEnKilos !== true && f.recibeEnKilos !== true && f.unidadPedido === "UNIDAD" && quedoEnBultos(f);

/** Las filas del papel de la conciliación, numeradas como las muestra la previsualización. */
const filasDeLaConciliacion = (conc) =>
  (conc.grupos ?? []).flatMap((g) => (g.filas ?? []).map((f) => ({ ...f, comprobanteId: g.comprobante?.id ?? null }))).map((f, i) => ({ ...f, renglon: i + 1 }));

/**
 * El cuerpo que recibe la ruta de recibir, armado con lo leído. UNO solo para
 * el ensayo de la previsualización y para el cierre: si fueran dos, el ensayo
 * probaría otra cosa que la que se confirma.
 */
function cuerpoDelCierre({ pedido, cuerpo, decisiones, costosElegidos, pagoAlProveedor }) {
  const decisionesDePrecio = decisiones.map((d) => ({
    lineaId: d.fila.lineaId,
    textoCrudo: d.fila.textoCrudo ?? null,
    unidad: d.fila.unidad?.elegida,
    decision: d.decision,
  }));
  return {
    recibidos: cuerpo.recibidos,
    kgRecibidos: cuerpo.kgRecibidos,
    sueltas: cuerpo.sueltas,
    fisicas: cuerpo.fisicas,
    motivos: cuerpo.motivos,
    costos: cuerpo.costos,
    ...(decisionesDePrecio.length ? { decisionesDePrecio } : {}),
    pagoAlProveedor,
    nroFactura: pedido.nroFactura || null,
    fechaFactura: pedido.fechaFactura ? String(pedido.fechaFactura).slice(0, 10) : null,
    ...(cuerpo.costosExcluidos.length ? { costosExcluidos: cuerpo.costosExcluidos } : {}),
    ...(cuerpo.llegaronSinPapel.length ? { llegaronSinPapel: cuerpo.llegaronSinPapel } : {}),
    ...(Object.keys(costosElegidos).length ? { costosElegidos } : {}),
  };
}

/**
 * Todo lo que hace falta para confirmar, leído y decidido. Lo usan la
 * previsualización y el segundo paso, que lo vuelve a leer y compara la huella.
 */
async function leerRecepcion(a, consultar, ctx) {
  const { pedido, extra, respuesta } = await leerPedido(consultar, a.recepcion);
  if (respuesta) return { respuesta };
  const base = { recepcion: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, estado: pedido.estado, ubicacion: extra.ubicacionDuena?.nombre ?? null };
  if (pedido.estado === "RECIBIDO") {
    return { prohibido: `La recepción #${pedido.id} ya está confirmada${pedido.fechaRecibido ? ` (se recibió el ${String(pedido.fechaRecibido).slice(0, 10)})` : ""}: no se confirma dos veces. Para deshacerla está anular_recepcion.`, datos: base };
  }
  if (pedido.estado === "ANULADO") {
    return { prohibido: `El pedido #${pedido.id} está anulado${pedido.recepcionAnuladaEn ? " (se anuló su recepción)" : ""}: no hay nada que confirmar.`, datos: base };
  }
  if (pedido.estado !== "ENVIADO") {
    return { prohibido: `Recibir mercadería solo confirma un pedido Enviado, y el #${pedido.id} está ${pedido.estado}. Para mandarlo está cambiar_estado_pedido_proveedor.`, datos: base };
  }

  const conc = await consultar(rutaConciliacion, `/api/compras-proveedor/conciliacion/${pedido.id}`, {}, { params: { pedidoId: String(pedido.id) } });
  if (conc.status !== 200 || !conc.datos?.ok) return { respuesta: conc };
  const grupos = (conc.datos.grupos ?? []).filter((g) => g.comprobante);
  if (!grupos.length) {
    return { prohibido: `La recepción #${pedido.id} no tiene ningún papel preparado. Primero preparala con preparar_recepcion_factura (o subí la factura en Recibir mercadería).`, datos: base };
  }

  // ── DUPLICADA: LA MISMA HUELLA O EL MISMO NÚMERO, YA CONFIRMADO ─────────
  const grupoId = pedido.grupoId;
  const comprobantes = await ctx.db.comprobanteProveedor.findMany({
    where: { id: { in: grupos.map((g) => g.comprobante.id) } },
    select: { id: true, proveedorId: true, tipo: true, puntoVenta: true, numero: true, cae: true, huella: true },
  });
  const duplicados = [];
  for (const c of comprobantes) {
    if (c.huella && a.esOtraCompra !== true) {
      const mismos = await ctx.db.comprobanteProveedor.findMany({
        where: { grupoId, proveedorId: c.proveedorId, huella: c.huella, estado: { not: "ANULADO" }, id: { not: c.id } },
        select: { id: true, pedidoId: true, confirmadoEn: true },
      });
      for (const m of mismos) {
        const suyo = m.pedidoId ? await ctx.db.pedidoProveedor.findUnique({ where: { id: m.pedidoId }, select: { estado: true } }) : null;
        if (m.confirmadoEn != null || suyo?.estado === "RECIBIDO") {
          duplicados.push(`Este papel sin número tiene el mismo contenido que el de la recepción #${m.pedidoId}, que ya se confirmó. Si el usuario te confirma que es otra compra distinta, mandá esOtraCompra: true.`);
        }
      }
    }
    const choca = await comprobanteConLaMismaIdentidad(ctx.db, {
      grupoId,
      proveedorId: c.proveedorId,
      identidad: { tipo: c.tipo, puntoVenta: c.puntoVenta, numero: c.numero, cae: c.cae },
      exceptoId: c.id,
    });
    if (choca) duplicados.push((await avisoDeRepetida(ctx.db, { grupoId, localId: extra.ubicacionDuena?.id ?? null }, choca)).texto);
  }
  if (duplicados.length) return { prohibido: `No se confirma: está duplicada. ${duplicados.join(" ")}`, datos: base };

  const filasCrudas = filasDeLaConciliacion({ grupos });
  // ── RENGLONES SIN PRODUCTO Y SURTIDOS SIN DIVIDIR ──────────────────────
  const sinVinculo = filasCrudas.filter((f) => f.noVino !== true && !noEsProducto(f) && !f.surtido && (f.productoBaseId == null || f.pedidoDetalleId == null));
  const surtidos = filasCrudas.filter((f) => f.noVino !== true && f.surtido === true);
  if (sinVinculo.length || surtidos.length) {
    // Cuáles, en el texto: es lo único que le llega al chat de un rechazo.
    const cuales = (lista) => lista.map((f) => `renglón ${f.renglon} «${f.textoCrudo}»${f.codigoProveedor ? ` (código ${f.codigoProveedor})` : ""} [línea del papel ${f.lineaId}]`).join("; ");
    return {
      prohibido:
        (sinVinculo.length
          ? `${sinVinculo.length === 1 ? "Un renglón no tiene" : `${sinVinculo.length} renglones no tienen`} producto vinculado: ${cuales(sinVinculo)}. Resolvelos: si el producto existe, volvé a llamar a preparar_recepcion_factura con los mismos datos y 'resoluciones' (o corregir_codigo_proveedor si el código del proveedor apunta a otro); si no existe, crear_producto. `
          : "") +
        (surtidos.length ? `Hay renglones que traen varias variedades juntas: ${cuales(surtidos)}. Repartilos con dividir_renglon_recepcion. ` : "") +
        "Hasta entonces no se confirma.",
      datos: {
        ...base,
        sinVinculo: sinVinculo.map((f) => ({ renglon: f.renglon, ordenEnElPapel: f.orden ?? null, descripcion: f.textoCrudo, codigo: f.codigoProveedor ?? null, lineaId: f.lineaId })),
        surtidos: surtidos.map((f) => ({ renglon: f.renglon, descripcion: f.textoCrudo, lineaId: f.lineaId })),
      },
    };
  }

  // ── LO QUE PIDIÓ EL USUARIO, RENGLÓN POR RENGLÓN ───────────────────────
  const errores = [];
  const pedidoPorRenglon = new Map();
  for (const r of a.renglones ?? []) {
    if (pedidoPorRenglon.has(r.renglon)) errores.push(`El renglón ${r.renglon} viene dos veces.`);
    if (!filasCrudas.some((f) => f.renglon === r.renglon)) errores.push(`No hay renglón ${r.renglon}: van del 1 al ${filasCrudas.length}.`);
    pedidoPorRenglon.set(r.renglon, r);
  }

  const inicial = estadoInicialDeLaPantalla(pedido.detalles ?? []);
  const contados = { ...inicial.contados };
  const sueltas = { ...inicial.sueltas };
  const fisicas = { ...inicial.fisicas };
  const pedidas = { ...inicial.pedidas };
  const motivos = { ...inicial.motivos };
  const revisadas = new Set();
  const conLaMarca = () => filasCrudas.map((f) => ({ ...f, revisada: f.noVino !== true && (f.revisada === true || revisadas.has(f.lineaId)) }));
  // ── LO CONTADO Y DESMARCADO NO VUELVE (2027-01-01) ─────────────────────
  //
  // Sigue escrito en la base, pero de esa línea vale el papel: las cantidades y
  // los kilos. Se mira antes de lo que se dice acá, que sí vale.
  const valia = loContadoDelCierre({ filas: conLaMarca(), recibidos: inicial.contados, kgRecibidos: inicial.kgRecibidos, porDefecto: inicial.pedidas });
  const kgRecibidos = valia.kgRecibidos;
  for (const det of Object.keys(contados)) if (!(det in valia.contados)) pedidas[det] = contados[det];
  const detalleDe = new Map((pedido.detalles ?? []).map((d) => [d.id, d]));
  const decisiones = [];
  const costosElegidos = {};
  const renglones = [];
  const bloqueos = [];
  const tocadasPorDetalle = new Map();
  const cantidades = [];

  for (const f of filasCrudas) {
    const pedidoR = pedidoPorRenglon.get(f.renglon) ?? null;
    const enKilos = f.cantidadEnKilos === true;
    const delPapel = enKilos ? n(f.peso) : n(seDiceEnUnidades(f) ? unidadesFisicasDeLaFactura(f) : cantidadEnEscalaDelPedido(f));
    // ── LA CANTIDAD ─────────────────────────────────────────────────────
    if (pedidoR && (pedidoR.cantidad !== undefined || pedidoR.kilos !== undefined || pedidoR.sueltas !== undefined)) {
      const det = f.pedidoDetalleId;
      if (tocadasPorDetalle.has(det)) errores.push(`Los renglones ${tocadasPorDetalle.get(det)} y ${f.renglon} son del mismo producto del pedido: decí la cantidad en uno solo.`);
      tocadasPorDetalle.set(det, f.renglon);
      // 0 kilos de lo que se pesa es que no llegó nada, también donde el papel dice piezas.
      const dicha = enKilos ? pedidoR.kilos ?? pedidoR.cantidad : pedidoR.cantidad ?? (f.porKilo === true && pedidoR.kilos === 0 ? 0 : undefined);
      // Y con kilos dichos, el 0 contado antes ya no vale: si no, no entraba ninguno.
      if ((pedidoR.kilos ?? (enKilos ? dicha : 0)) > 0 && Number(contados[det]) === 0) pedidas[det] = contados[det];
      if (dicha !== undefined) {
        if (!enKilos) contados[det] = dicha;
        else if (dicha > 0) kgRecibidos[det] = dicha;
        else {
          // Cero kilos es que no llegó nada: se guarda contado, como en la hoja.
          // Y deja de ser lo que nadie contó: si no, entraban los del papel.
          contados[det] = 0;
          delete pedidas[det];
          delete kgRecibidos[det];
        }
      }
      // Lo dicho por chat es un conteo de la línea ENTERA —el pago y el regalo
      // juntos—, y las unidades que entran son las de eso, no las de antes. Con
      // solo las sueltas, los bultos son los ya contados o los del papel.
      const enTotal = enKilos ? null : unidadesDeLosRenglones(renglonesDeLaLinea(f, filasCrudas));
      const kilosDeLaLinea = enKilos ? laLineaEntera(f, { filas: filasCrudas })?.kilos ?? null : null;
      let dichasEnUnidades = null;
      if (!enKilos && (dicha !== undefined || pedidoR.sueltas !== undefined)) {
        const factorPack = n(f.factorPack);
        if (dicha === undefined && det in pedidas && enTotal !== null) contados[det] = bultosYSueltas({ unidades: enTotal, factor: factorPack }).completos;
        if (pedidoR.sueltas === undefined) delete sueltas[det];
        delete pedidas[det];
        const enBultos = pedidoR.sueltas > 0 || f.unidadPedido !== "UNIDAD" || (dicha === undefined && quedoEnBultos(f));
        dichasEnUnidades = unidadesFisicasDe({
          cantidad: contados[det], sueltas: pedidoR.sueltas ?? 0, unidad: enBultos ? "BULTO" : "UNIDAD", factorPack: Math.max(1, factorPack ?? 1),
        });
        if (dichasEnUnidades === null) delete fisicas[det];
        else fisicas[det] = dichasEnUnidades;
      }
      if (enKilos && pedidoR.cantidad !== undefined && pedidoR.kilos !== undefined) {
        contados[det] = pedidoR.cantidad;
        delete pedidas[det];
      }
      if (!enKilos && pedidoR.kilos !== undefined) kgRecibidos[det] = pedidoR.kilos;
      if (pedidoR.sueltas !== undefined) sueltas[det] = pedidoR.sueltas;
      revisadas.add(f.lineaId);
      const seComparan = enTotal !== null && dichasEnUnidades !== null;
      // ── OTRAS PIEZAS QUE LAS DEL PAPEL: CUÁNTO PESARON (2026-12-31) ────
      //
      // Los kilos del papel son los de sus piezas. Con otras, no se sabe cuánto
      // pesó lo que llegó y se pide; si no llegó ninguna, no entra ningún kilo.
      if (seComparan && dichasEnUnidades !== enTotal && pedidoR.kilos === undefined) {
        const kilosDelPapel = kilosQueTraeElPapel(renglonesDeLaLinea(f, filasCrudas));
        if (kilosDelPapel !== null && dichasEnUnidades > 0) {
          errores.push(`Renglón ${f.renglon} (${f.producto ?? f.textoCrudo}): el papel dice ${enTotal} y pesan ${kilosDelPapel} kg, y contaste ${dichasEnUnidades}: decí también cuántos kilos pesó lo que llegó (kilos).`);
        }
      }
      const direccion = seComparan
        ? direccionDeDiferencia(enTotal, dichasEnUnidades)
        : dicha !== undefined && pedidoR.sueltas === undefined ? direccionDeDiferencia(kilosDeLaLinea ?? delPapel, dicha) : dicha !== undefined || pedidoR.sueltas !== undefined ? "DIFERENTE" : null;
      if (direccion) {
        const enDos = seComparan ? laLineaEntera(f, { filas: filasCrudas }) : null;
        if (!pedidoR.motivo) errores.push(`Renglón ${f.renglon} (${f.producto ?? f.textoCrudo}): la cantidad no es la del papel (${enDos ? `${enDos.unidades} unidades en ${enDos.renglones.length} renglones, todo junto` : kilosDeLaLinea !== null ? `${kilosDeLaLinea} kilos, todo junto` : delPapel}); decí el motivo (${Object.values(MOTIVO_DIFERENCIA).join(", ")}).`);
        else if (direccion !== "DIFERENTE" && !motivoPermitidoPara(direccion, pedidoR.motivo)) errores.push(`Renglón ${f.renglon}: "${pedidoR.motivo}" no explica que llegue ${direccion === "AUMENTO" ? "más" : "menos"} que el papel.`);
        else if (motivoExigeDetalle(pedidoR.motivo) && !String(pedidoR.detalleMotivo ?? "").trim()) errores.push(`Renglón ${f.renglon}: con el motivo "Otro" hace falta contar qué pasó (detalleMotivo).`);
        else motivos[det] = { principal: pedidoR.motivo, detalle: pedidoR.detalleMotivo ?? "" };
      } else if (dicha !== undefined || pedidoR.sueltas !== undefined) motivos[det] = null; // Lo que no viaja, la ruta lo deja escrito.
    } else if (pedidoR?.motivo) {
      errores.push(`Renglón ${f.renglon}: el motivo va con una cantidad distinta del papel.`);
    }
    cantidades.push({ delPapel, enKilos, pedidoR });
  }
  if (errores.length) return { respuesta: { status: 400, datos: { ok: false, error: errores.join(" ") } } };

  // ── EL CUERPO DEL CIERRE, CON LAS FUNCIONES DE LA PANTALLA ──────────────
  const contadas = conLaMarca();
  const sinComprobante = conc.datos.sinComprobante ?? [];
  // Qué es un conteo y qué es el papel, con la misma regla que la pantalla.
  const contado = loContadoDelCierre({ filas: contadas, recibidos: contados, sueltas, fisicas, kgRecibidos, motivos, porDefecto: pedidas });
  const loRecibido = loQueSeMandaARecibir({
    filas: contadas,
    sinComprobante,
    contado,
    kgRecibidos: kilosDelCierre({ filas: contadas, kgRecibidos, contados: contado.contados, sueltas: contado.sueltas }),
  });
  // Lo que en la pantalla se marcó «Llegó sin papel»: sin mandarlo, entraba al
  // stock y no se debía (2027-01-01).
  const marcadas = llegaronSinPapel({ sinComprobante });
  // El costo con regalo, con lo que entra: la misma cuenta que va a hacer el
  // cierre con este mismo cuerpo.
  const entran = loQueEntraEnElCierre({ detalles: pedido.detalles ?? [], ...loRecibido });
  const filas = contadas.map((f) => filaConLoContado(f, f.costoConRegalo?.enKilos ? entran[f.pedidoDetalleId]?.kilos : entran[f.pedidoDetalleId]?.unidades));

  for (const [i, f] of filas.entries()) {
    const { delPapel, enKilos, pedidoR } = cantidades[i];
    // ── EL COSTO ────────────────────────────────────────────────────────
    let costo = null;
    if (f.noVino !== true && !noEsProducto(f)) {
      costo = costoDelRenglon(f, { pedido: pedidoR?.costo, masivo: a.costoMasivo });
      if (costo.bloqueo) bloqueos.push(`Renglón ${f.renglon} (${f.producto ?? f.textoCrudo}): ${costo.bloqueo}`);
      else {
        if (costo.decision) decisiones.push({ fila: f, decision: costo.decision });
        if (costo.monto != null) {
          const d = detalleDe.get(f.pedidoDetalleId);
          const b = d?.producto?.base ?? {};
          costosElegidos[f.pedidoDetalleId] = costoLineaAMaestro({ precioCosto: costo.monto, unidad: d?.unidad, factorPack: b.factor_pack, modoCompraProveedor: b.modoCompraProveedor, unidadMedida: b.unidad_medida });
        }
      }
    }
    renglones.push({ f, costo, delPapel, enKilos });
  }
  if (bloqueos.length) return { prohibido: `Hay costos que no se pueden decidir así. ${bloqueos.join(" ")}`, datos: base };

  const cierre = (filasConDecision) => {
    const excluidos = new Set(costosQueNoSeTocan(filasConDecision));
    for (const det of Object.keys(costosElegidos)) excluidos.delete(Number(det));
    return {
      ...loRecibido,
      costos: inicial.costos,
      costosExcluidos: [...excluidos],
      llegaronSinPapel: marcadas,
    };
  };
  // Para mostrar: las decisiones como quedarían.
  const conDecision = filas.map((f) => {
    const d = decisiones.find((x) => x.fila.lineaId === f.lineaId);
    return d ? { ...f, decisionPrecio: { decision: d.decision, precioFacturado: costoQueProponeElPapel(f), precioPropio: f.costoCatalogo, costoMaestroCatalogo: f.costoMaestroCatalogo } } : f;
  });
  const cuerpo = cierre(conDecision);

  // ── LA DEUDA, COMO LA HOJA DE CIERRE ────────────────────────────────────
  //
  // Con lo que se va a recibir. Un papel sin total no frena: se propone el
  // calculado (`cuentaDelCierre`), y el usuario lo acepta al confirmar o dice
  // otro en totalAPagar.
  const cuenta = cuentaDelCierre({ grupos, sinComprobante, entra: loRecibido, marcadas });
  const loDicenLasBoletas = elTotalLoDicenLasBoletas(cuenta);
  const calculado = !loDicenLasBoletas && !(a.totalAPagar > 0);
  // De una boleta sin leer no se sabe cuánto es: proponer las otras sería dejar
  // su deuda afuera.
  const faltaUnaBoleta = cuenta.faltan.includes(BOLETA_SIN_PRODUCTOS);
  if (calculado && (cuenta.propuesto === null || faltaUnaBoleta)) {
    return {
      prohibido: `El papel no trae el total a pagar y no se puede calcular${cuenta.faltan.length ? ` (no se sabe el precio de ${enumerar(cuenta.faltan)})` : ""}: preguntale al usuario cuánto se le debe al proveedor por esta compra y mandalo en totalAPagar.`,
      datos: { ...base, totalesDeLosPapeles: cuenta.totales },
    };
  }
  const total = loDicenLasBoletas
    ? desdeCentavos(aCentavos(totalDeLasFacturasDelCierre(cuenta.totales).total) + cuenta.sinPapelCentavos)
    : calculado ? desdeCentavos(cuenta.propuesto) : a.totalAPagar;
  const yaPagado = Number(extra.cuentaPorPagar?.pagado ?? 0);
  const pagoAlProveedor = {
    estado: "PENDIENTE",
    totalAPagar: loDicenLasBoletas ? undefined : String(total),
    totalCalculado: calculado || undefined,
    // Lo que muestra la previsualización es lo que se confirma en el segundo paso.
    totalConfirmado: loDicenLasBoletas ? undefined : true,
    vencimientoProveedor: a.vencimiento ?? null,
    pago: null,
    saldoConfirmado: yaPagado > 0 ? desdeCentavos(aCentavos(total) - aCentavos(yaPagado)) : undefined,
  };

  const delPago = (regalo) => renglones.find(({ f }) => f.costoConRegalo && f.pedidoDetalleId === regalo.pedidoDetalleId);
  const vista = renglones.map(({ f, costo, delPapel, enKilos }) => {
    const det = f.pedidoDetalleId;
    const enUnidades = seDiceEnUnidades(f) && cuerpo.fisicas[det] != null;
    // Un 0 cargado en la pantalla no viaja entre los kilos, y es un 0 igual.
    const enCero = contadaEnCero({ cantidadRecibida: cuerpo.recibidos[det], kgRecibidos: contado.kgRecibidos[det] });
    const entra = det != null ? (enKilos ? cuerpo.kgRecibidos[det] ?? (enCero ? 0 : null) : enUnidades ? cuerpo.fisicas[det] : cuerpo.recibidos[det] ?? null) : null;
    const sueltasQueEntran = det != null && !enKilos && !enUnidades ? cuerpo.sueltas[det] ?? null : null;
    const fuera = costo && !costo.bloqueo ? fueraDeLaVariacion(f, costo.queda) : null;
    return {
      renglon: f.renglon,
      ordenEnElPapel: f.orden ?? null,
      descripcionDelPapel: f.textoCrudo,
      producto: f.producto ?? null,
      productoId: f.productoBaseId ?? null,
      ...(f.noVino === true ? { noVino: true } : {}),
      cantidad: {
        escala: enKilos || f.recibeEnKilos ? "kilos" : f.unidadPedido === "UNIDAD" ? "unidades" : "bultos",
        pedida: n(f.cantidadPedida),
        delPapel,
        aIngresar: entra,
        // Lo que va por kilo y el papel cuenta en piezas: los kilos que entran.
        ...(!enKilos && f.porKilo === true && f.recibeEnKilos !== true && (entran[det]?.kilos > 0 || entra === 0) ? { kilos: entran[det]?.kilos ?? 0 } : {}),
        ...(sueltasQueEntran ? { sueltas: sueltasQueEntran } : {}),
        // Los kilos del papel no se restan de las piezas pedidas; sin nada recibido falta todo.
        ...(enKilos && entra != null && delPapel != null ? { diferenciaContraElPapel: redondear(entra - delPapel) } : {}),
        diferenciaContraElPedido: entra != null && f.cantidadPedida != null && (!enKilos || entra === 0) ? redondear(entra - Number(f.cantidadPedida)) : null,
      },
      costo: noEsProducto(f) || f.noVino === true
        ? null
        : {
            delErp: costoDelErp(f),
            delPapel: costoQueProponeElPapel(f),
            // De dónde sale cuando además vino de regalo.
            ...(textoDelRegalo(f) ? { conRegalo: textoDelRegalo(f) } : {}),
            // El renglón de regalo queda con lo elegido en el pago.
            queda: (f.delPago ? delPago(f)?.costo?.queda : costo?.queda) ?? null,
            elegido: (f.delPago ? delPago(f)?.costo?.que : costo?.que) ?? null,
            yaContestado: precioContestadoEnLaRecepcion(f),
            ...(avisoDeQueSeCambiaLoElegido(f, costo) ? { cambiaLoElegido: avisoDeQueSeCambiaLoElegido(f, costo) } : {}),
            // En la escala de la línea del pedido, como la tarjeta: el del papel
            // ya trae lo que la receta suma al costo (neto, IVA, percepciones,
            // internos), en `costoFactura` de la conciliación.
            escala: f.recibeEnKilos ? "kilo" : f.unidadPedido === "UNIDAD" ? "unidad" : enKilos || f.esFiambre ? "kilo" : "bulto",
            ...(fuera ? { fueraDeLaVariacion: fuera, aviso: `El costo que queda se mueve ${fuera.diferenciaPct} % contra el del ERP, más que la variación normal del proveedor (${fuera.variacionNormalPct} %). No bloquea.` } : {}),
          },
    };
  });

  const papelNoCierra = filas.some((f) => f.papelNoCierra === true);
  // Los que ya se contestaron en la recepción y así como se pide no se tocan.
  const yaElegidos = renglones.filter(
    ({ f, costo }) => costo && ["papel", "erp"].includes(precioContestadoEnLaRecepcion(f)) && !avisoDeQueSeCambiaLoElegido(f, costo)
  );
  return {
    pedido,
    extra,
    filas,
    decisiones,
    costosElegidos,
    cuerpo,
    pagoAlProveedor,
    cierre,
    huella: {
      pedido: huellaDelPedidoProveedor(pedido, { facturas: grupos.map((g) => ({ id: g.comprobante.id, estado: g.comprobante.estado ?? null })), pagos: extra.cuentaPorPagar?.cantidadPagos ?? 0 }),
      filas: filas.map((f) => [f.lineaId, f.pedidoDetalleId, costoQueProponeElPapel(f), n(f.costoMaestroHoy), n(f.cantidad), f.decisionPrecio?.decision ?? null, f.noVino === true]),
      totales: cuenta.totales,
      calculado: cuenta.propuesto,
      // Si en la pantalla se marca otro, o se cuenta distinto, ya no es lo que se mostró.
      sinPapel: cuenta.sinPapel.map((d) => [d.pedidoDetalleId, d.cantidad, d.sueltas, d.entra.kilos, d.entra.centavos]),
    },
    datos: {
      recepcion: { ...base, papeles: grupos.length },
      renglones: vista,
      // Los del pedido que ninguna boleta trae y se marcaron «Llegó sin papel».
      ...(cuenta.sinPapel.length
        ? {
            llegaronSinPapel: cuenta.sinPapel.map((d) => ({
              producto: d.producto,
              productoId: d.productoBaseId ?? null,
              entra: textoDeLoQueEntraSinPapel([d]) || "nada",
              sumaALaDeuda: d.entra.centavos === null ? null : desdeCentavos(d.entra.centavos),
            })),
          }
        : {}),
      preciosSinContestar: resumenDelCierre({ filas }).preciosSinContestar,
      preciosYaElegidos: cuantosProductos(yaElegidos.map(({ f }) => f)),
      deuda: {
        total,
        // Papeles sin total: de dónde sale el número, y de qué no se sabe el precio.
        // Lo que suman los que llegaron sin papel, ya adentro del total.
        ...(cuenta.sinPapelCentavos > 0 ? { deLoQueLlegoSinPapel: desdeCentavos(cuenta.sinPapelCentavos) } : {}),
        ...(loDicenLasBoletas
          ? {}
          : {
              calculado,
              ...(cuenta.propuesto !== null ? { calculadoPorElErp: desdeCentavos(cuenta.propuesto) } : {}),
              ...(cuenta.faltan.length ? { sinPrecio: cuenta.faltan } : {}),
              // Lo que dice la boleta que no cierra, lo que suman sus productos y el que se propone.
              ...(cuenta.noCierran.length ? { boletasQueNoCierran: cuenta.noCierran } : {}),
              deDondeSale: calculado
                ? `${textoDelTotal(cuenta)} Decíselo al usuario y que confirme el total; si es otro, va en totalAPagar.`
                : `El que dijo el usuario en totalAPagar. ${cuenta.propuesto !== null ? textoDelTotal(cuenta, { calculado: false }) : ""}`.trim(),
            }),
        yaPagado,
        vencimiento: a.vencimiento ?? null,
        estado: "Pendiente",
      },
      ...(papelNoCierra ? { aviso: "El papel no cierra: el ERP recibe la mercadería sin tocar ningún costo, diga lo que diga cada renglón." } : {}),
      queSeHace:
        "Entra el stock de cada renglón en la ubicación dueña del pedido, se escribe el costo que queda en cada producto (y los precios que dependen del costo), queda el Libro de Costos, nace la cuenta por pagar al proveedor y el pedido pasa a Recibido.",
      comoSeDeshace: "anular_recepcion la deshace entera mientras la cuenta no tenga pagos.",
    },
  };
}

/**
 * ¿SE PUEDE CONFIRMAR ESTA RECEPCIÓN, Y QUÉ LO IMPIDE? La lectura de
 * previsualizar_confirmar_recepcion, entera: el permiso de crear pedidos, todo
 * lo de `leerRecepcion` y, en el primer paso, el cierre en ensayo (una
 * transacción que siempre vuelve atrás: no queda nada escrito). La usa también
 * consultar_recepcion_preparada, para que "qué lo impide" sea la MISMA
 * validación y no una lista aparte.
 *
 * @returns lo de `leerRecepcion` (con `mensaje`), o `{ respuesta }` / `{ prohibido, datos }`.
 */
export async function validarConfirmacion(a, consultar, ctx) {
  // La ruta de recibir pide además compras.crear. Se pregunta antes de
  // escribir nada: si no, las decisiones de precio quedarían guardadas
  // y el cierre fallaría después.
  const crear = checkPerm(sesionDelUsuario(ctx.usuario), "compras.crear");
  if (!crear.ok) {
    return { respuesta: { status: crear.status, datos: { ok: false, error: `${crear.error} Confirmar una recepción pide también el permiso de crear pedidos a proveedor, como la pantalla. No se cambió nada.` } } };
  }
  const r = await leerRecepcion(a, consultar, ctx);
  if (r.respuesta || r.prohibido) return r;
  // ── LA PREVISUALIZACIÓN ES LA CONFIRMACIÓN (2026-12-15) ─────────
  //
  // La #1074: esta previsualización dejó pasar 14,13 kg que el cierre
  // rechazó, porque sus controles eran otros. Ahora corre el cierre
  // mismo, con el mismo cuerpo, en ensayo (`ensayo: true`: una
  // transacción que siempre vuelve atrás). Si el cierre va a
  // rechazar, se rechaza acá con su texto y sin confirmacionId. Solo
  // en el primer paso: en el segundo, el cierre de verdad es el
  // control. Y fuera de la sesión de prueba: un ensayo no hizo nada.
  if (!a.confirmacionId) {
    const ensayo = await consultar(rutaRecibir, `/api/compras-proveedor/recibir/${r.pedido.id}`, {}, {
      metodo: "POST",
      params: { id: String(r.pedido.id) },
      sinPrueba: true,
      cuerpo: { ...cuerpoDelCierre(r), ensayo: true },
    });
    if (ensayo.status !== 200 || !ensayo.datos?.ok) {
      return { prohibido: `No se puede confirmar: ${errorDe(ensayo)}`, datos: { recepcion: r.pedido.id, estado: r.pedido.estado } };
    }
  }
  const sinPapel = r.datos.llegaronSinPapel ?? [];
  const losSinPapel = sinPapel.length ? ` Sin papel entran también ${enumerar(sinPapel.map((d) => `${d.producto} (${d.entra})`))}.` : "";
  return { ...r, mensaje: `Se confirmaría la recepción #${r.pedido.id} con ${r.datos.renglones.length} renglón(es) y una deuda de $${r.datos.deuda.total}.${losSinPapel}${textoDeLosYaElegidos(r.datos.preciosYaElegidos)}` };
}

function textoDeLosYaElegidos(cuantos) {
  if (!cuantos) return "";
  return cuantos === 1
    ? " 1 producto ya tenía el costo elegido en la recepción: no se toca."
    : ` ${cuantos} productos ya tenían el costo elegido en la recepción: no se tocan.`;
}

// ── FALTANTES ──────────────────────────────────────────────────────────────

/** La ficha de un producto del catálogo, con lo que decide en qué unidad está su stock. */
const fichaDelCatalogo = (item) => ({
  ...baseDeProducto(item),
  pesoReferenciaKg: item.pesoReferenciaKg,
  pesoPromedioKg: item.pesoPromedioKg,
  pesoEsFijo: item.pesoEsFijo,
  modoVentaDeposito: item.modoVentaDeposito,
  sueltos_por_unidad: item.sueltos_por_unidad,
});

/** En qué está contado el stock de un producto del catálogo en su ubicación. */
function escalaDelStockDe(base, esDeposito) {
  const nat = naturalezaLinea(base);
  if (nat === "FIAMBRE") return esFiambreFijoEnUbicacion(base, esDeposito) ? "piezas" : "kilos";
  if (nat === "KG") return "kilos";
  return unidadesDeStockPorEscalon(base).unidad > 1 ? "sueltos" : "unidades";
}

/** Lo pedido y no recibido de una línea, en la unidad del stock (unidades, sueltos, kilos o piezas). */
export function pendienteEnUnidadesDeStock(d, item) {
  const base = fichaDelCatalogo(item);
  const cant = Number(d.cantidad) || 0;
  switch (naturalezaLinea(base)) {
    case "FIAMBRE":
      return esFiambreFijoEnUbicacion(base, item.esDeposito) ? cant : cant * (pesoPorPieza(base) ?? 0);
    case "KG":
      return cant;
    default:
      return toUnidades({ cantidad: cant, unidad: d.unidad, factorPack: Number(base.factor_pack) || 1, sueltosPorUnidad: base.sueltos_por_unidad });
  }
}

const UNIDAD_Y_ESCALA = Object.freeze({
  FIAMBRE: () => ({ unidad: "unidad", escala: "piezas" }),
  PACK: (base) => ({ unidad: "bulto", escala: `bultos de ${Number(base.factor_pack)}` }),
  KG: () => ({ unidad: "kg", escala: "kilos" }),
  UNIDAD: () => ({ unidad: "unidad", escala: "unidades" }),
});

/** La propuesta de un faltante en el formato de compra, con la misma cuenta que la pantalla (`sugeridoDeCompra`). */
export function propuestaDeCompra(item, falta) {
  const base = fichaDelCatalogo(item);
  const nat = naturalezaLinea(base);
  if (!(falta > 0)) return { cantidad: 0, unidades: 0, unidad: null, base, nat };
  const { cantidad, porCada } = sugeridoDeCompra({
    // El kilo se pide por kilo: no tiene bulto aunque la ficha traiga un pack.
    base: nat === "KG" ? { ...base, factor_pack: null } : base,
    esDeposito: item.esDeposito,
    pesoPieza: Number(item.pesoRefKg) || pesoPorPieza(base) || 1,
    falta,
  });
  return { cantidad, unidades: redondear(cantidad * porCada), ...UNIDAD_Y_ESCALA[nat](base), base, nat };
}

// ── LAS HERRAMIENTAS QUE ESCRIBEN ──────────────────────────────────────────

export const HERRAMIENTAS_COMPRAS_ESCRITURA = [
  {
    nombre: "editar_pedido_proveedor",
    titulo: "Editar un pedido a proveedor en borrador",
    permiso: "compras.crear",
    destructiva: true,
    descripcion:
      "Edita un pedido a proveedor en BORRADOR, como 'Continuar' en Compras: agrega productos, quita productos y cambia cantidad y costo de los que ya están. " +
      "Solo en borrador: la pantalla no edita un pedido confirmado, enviado, recibido ni anulado, y acá tampoco. " +
      "La cantidad va en el formato de compra de cada producto, como en crear_pedido_proveedor: bultos si se compra por bulto (factorPack), unidades si va por unidad, kilos si se compra por kilo, piezas si es fiambre; siempre entera. " +
      "Un producto que se agrega toma la unidad de compra del producto y, si no decís el costo, el costo del ERP en esa unidad. Cantidad 0 en 'cambiar' es quitar. Si se quitan todos, el borrador se borra, como en la pantalla. " +
      "EN DOS PASOS: sin confirmacionId solo previsualiza cada renglón antes y después, con el total. Se deshace con esta misma herramienta.",
    argumentos: {
      pedido: pedidoId,
      agregar: z
        .array(z.object({ productoId, cantidad: cantidadDeLinea, precio: precioDeLinea }))
        .max(MAX_RENGLONES_EDICION)
        .optional()
        .describe("Productos que se suman al pedido."),
      quitar: z.array(productoId).max(MAX_RENGLONES_EDICION).optional().describe("Productos que salen del pedido."),
      cambiar: z
        .array(z.object({ productoId, cantidad: cantidadDeLinea.optional(), precio: precioDeLinea }))
        .max(MAX_RENGLONES_EDICION)
        .optional()
        .describe("Productos que ya están: cantidad nueva (0 = quitar) y/o costo nuevo."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    maxElementos: MAX_RENGLONES_EDICION + 100,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "editó",
        leer: async () => {
          if (!a.agregar?.length && !a.quitar?.length && !a.cambiar?.length) {
            return { respuesta: { status: 400, datos: { ok: false, error: "No hay nada que cambiar: decí qué agregar, quitar o cambiar." } } };
          }
          const { pedido, extra, respuesta } = await leerPedido(consultar, a.pedido);
          if (respuesta) return { respuesta };
          const lineas = (pedido.detalles ?? []).map(lineaDelPedido);
          const datosBase = { pedido: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, estado: pedido.estado, ubicacion: extra.ubicacionDuena?.nombre ?? null };
          if (pedido.estado !== "BORRADOR") {
            return { prohibido: `El pedido #${pedido.id} está ${pedido.estado}: la pantalla solo deja editar un pedido en Borrador.`, datos: datosBase };
          }
          const catalogo = a.agregar?.length ? await catalogoDelProveedor(consultar, pedido.proveedorId) : null;
          if (catalogo?.respuesta) return { respuesta: catalogo.respuesta };
          const plan = planDeEdicion(a, lineas, catalogo);
          if (plan.errores.length) return { respuesta: { status: 400, datos: { ok: false, error: plan.errores.join(" ") } } };
          const renglones = renglonesDeEdicion(lineas, plan.despues);
          if (!renglones.some((r) => r.cambio !== "igual")) {
            return { respuesta: { status: 400, datos: { ok: false, error: "Con eso el pedido queda igual: no hay nada que cambiar." } } };
          }
          const tot = { antes: totalDe(lineas), despues: totalDe(plan.despues) };
          return {
            huella: { pedido: huellaDelPedidoProveedor(pedido), agregados: plan.agregados.map((l) => [l.productoId, l.unidad, l.precio]) },
            datos: {
              ...datosBase,
              renglones,
              total: tot,
              ...(plan.despues.length ? {} : { aviso: "Se quitan todos los productos: el borrador se borra, como en la pantalla." }),
              noSeToca: "No mueve stock, costos ni deudas: un borrador no recibió nada.",
            },
            mensaje: `El pedido #${pedido.id} pasaría de $${tot.antes} a $${tot.despues} (${renglones.filter((r) => r.cambio !== "igual").length} renglón(es) cambian).`,
            pedido,
            extra,
            lineas,
            plan,
            renglones,
          };
        },
        aplicar: async ({ pedido, extra, lineas, plan, renglones }) => {
          const localId = extra.ubicacionDuena?.id ?? null;
          const fila = await filaDeLaOperacion(ctx, {
            accion: "pedido.editar",
            pedido: pedido.id,
            localId,
            motivo: a.motivo,
            campos: renglones.filter((r) => r.cambio !== "igual").map((r) => ({ label: r.producto, antes: r.antes ? textoDeVista(r.antes) : null, despues: r.despues ? textoDeVista(r.despues) : null })),
          });
          const pasos = pasosDeEdicion(lineas, plan.despues);
          const hechos = [];
          const opciones = (cuerpo) => ({ metodo: "POST", params: { id: String(pedido.id) }, cuerpo, operacionId: fila.id });
          const correr = async (handler, ruta, cuerpo, que) => {
            const r = await consultar(handler, ruta, {}, opciones(cuerpo));
            if (r.status !== 200 || !r.datos?.ok) {
              await filaIncompleta(ctx, { accion: "pedido.editar_incompleto", pedido: pedido.id, localId, operacion: fila.id, hechos, error: `${que}: ${errorDe(r)}` });
              return { ...noAplicado(r), datos: { ...noAplicado(r).datos, error: `${que}: ${errorDe(r)}`, quedoHecho: hechos } };
            }
            hechos.push(que);
            return null;
          };
          for (const c of pasos.cambios) {
            const f = await correr(
              rutaEditarItem,
              `/api/compras-proveedor/editar-item/${pedido.id}`,
              { detalleId: c.antes.detalleId, cantidad: c.despues.cantidad, precioCosto: c.despues.precio ?? null },
              `cambiar ${c.antes.nombre}`
            );
            if (f) return f;
          }
          for (const l of pasos.altas) {
            const f = await correr(
              rutaAgregarItem,
              `/api/compras-proveedor/agregar-item/${pedido.id}`,
              { productoLocalId: l.productoLocalId, cantidad: l.cantidad, precioCosto: l.precio > 0 ? l.precio : null, unidad: l.unidad },
              `agregar ${l.nombre}`
            );
            if (f) return f;
          }
          for (const l of pasos.bajas) {
            const f = await correr(rutaEliminarItem, `/api/compras-proveedor/eliminar-item/${pedido.id}`, { detalleId: l.detalleId }, `quitar ${l.nombre}`);
            if (f) return f;
          }
          const releido = plan.despues.length ? await leerPedido(consultar, pedido.id) : null;
          const ahora = releido?.pedido ? (releido.pedido.detalles ?? []).map(lineaDelPedido) : [];
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              pedido: pedido.id,
              borrado: !plan.despues.length,
              operacion: fila.id,
              antes: compacto(lineas),
              despues: compacto(ahora),
              renglones: ahora.map((l) => ({ producto: l.nombre, productoId: l.productoId, ...vistaDeLinea(l) })),
              total: totalDe(ahora),
              ...(plan.despues.length ? { link: `${ctx.raizPublica}/modulos/compras-proveedor/nueva?pedidoId=${pedido.id}` } : {}),
              mensaje: plan.despues.length
                ? `Pedido #${pedido.id} editado: ${hechos.length} cambio(s). Total $${totalDe(ahora)}.`
                : `Se quitaron todos los productos: el borrador #${pedido.id} se borró, como en la pantalla.`,
            },
          };
        },
      }),
  },
  {
    nombre: "cambiar_estado_pedido_proveedor",
    titulo: "Confirmar o marcar como enviado un pedido a proveedor",
    permiso: "compras.crear",
    destructiva: true,
    descripcion:
      "Confirma un pedido a proveedor en borrador ('confirmado') o lo marca como enviado al proveedor ('enviado'), como los botones Confirmar y Enviar de Compras. " +
      "'enviado' sobre un borrador lo confirma primero y después lo marca enviado, igual que la pantalla. Un pedido enviado es el que espera en Recibir mercadería. " +
      "Los estados del ERP son Borrador, Confirmado, Enviado, Recibido y Anulado; recibir es confirmar_recepcion y anular es anular_pedido_proveedor. " +
      "El ERP no vuelve un pedido a borrador: lo confirmado no se desconfirma. EN DOS PASOS: sin confirmacionId solo previsualiza.",
    argumentos: {
      pedido: pedidoId,
      estado: z.enum([ESTADO_DESTINO.CONFIRMADO, ESTADO_DESTINO.ENVIADO]).describe("'confirmado' o 'enviado'."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "cambió",
        leer: async () => {
          const { pedido, extra, respuesta } = await leerPedido(consultar, a.pedido);
          if (respuesta) return { respuesta };
          const datos = { pedido: pedido.id, proveedor: pedido.proveedor?.nombre ?? null, estado: pedido.estado, productos: pedido.detalles?.length ?? 0, ubicacion: extra.ubicacionDuena?.nombre ?? null };
          const pasos =
            a.estado === ESTADO_DESTINO.CONFIRMADO
              ? pedido.estado === "BORRADOR"
                ? ["confirmar"]
                : null
              : pedido.estado === "BORRADOR"
              ? ["confirmar", "enviar"]
              : pedido.estado === "CONFIRMADO"
              ? ["enviar"]
              : null;
          if (!pasos) {
            return {
              prohibido: `El pedido #${pedido.id} está ${pedido.estado}: ${a.estado === ESTADO_DESTINO.CONFIRMADO ? "solo se confirma un borrador" : "solo se marca enviado un borrador o un confirmado"}.`,
              datos,
            };
          }
          const destino = a.estado === ESTADO_DESTINO.CONFIRMADO ? "CONFIRMADO" : "ENVIADO";
          return {
            huella: huellaDelPedidoProveedor(pedido),
            datos: { ...datos, pasaA: destino, noSeToca: "No mueve stock, costos ni deudas." },
            mensaje: `El pedido #${pedido.id} pasaría de ${pedido.estado} a ${destino}.`,
            pedido,
            extra,
            pasos,
            destino,
          };
        },
        aplicar: async ({ pedido, extra, pasos, destino }) => {
          const localId = extra.ubicacionDuena?.id ?? null;
          const fila = await filaDeLaOperacion(ctx, { accion: "pedido.cambiar_estado", pedido: pedido.id, localId, motivo: a.motivo, campos: [{ label: "Estado", antes: pedido.estado, despues: destino }] });
          const hechos = [];
          for (const paso of pasos) {
            const [handler, ruta] = paso === "confirmar" ? [rutaConfirmarPedido, "confirmar"] : [rutaMarcarEnviado, "marcar-enviado"];
            const r = await consultar(handler, `/api/compras-proveedor/${ruta}/${pedido.id}`, {}, { metodo: "POST", params: { id: String(pedido.id) }, operacionId: fila.id });
            if (r.status !== 200 || !r.datos?.ok) {
              await filaIncompleta(ctx, { accion: "pedido.cambiar_estado_incompleto", pedido: pedido.id, localId, operacion: fila.id, hechos, error: `${paso}: ${errorDe(r)}` });
              return { ...noAplicado(r), datos: { ...noAplicado(r).datos, quedoHecho: hechos } };
            }
            hechos.push(paso === "confirmar" ? "confirmado" : "enviado");
          }
          return {
            status: 200,
            datos: { ok: true, aplicado: true, pedido: pedido.id, estado: destino, operacion: fila.id, link: linkDelPedido(ctx, pedido.id), mensaje: `Pedido #${pedido.id}: ${pedido.estado} → ${destino}.` },
          };
        },
      }),
  },
  {
    nombre: "confirmar_recepcion",
    titulo: "Confirmar la recepción de mercadería de un proveedor",
    permiso: "compras.recibir",
    destructiva: true,
    descripcion:
      "Confirma una recepción PREPARADA (la de preparar_recepcion_factura, o la factura subida en Recibir mercadería), como el botón Confirmar: entra el stock, se escribe el costo, se recalculan los precios que dependen del costo, queda en el Libro de Costos, nace la cuenta por pagar al proveedor y el pedido pasa a Recibido. " +
      "La previsualización muestra, por renglón: cantidad pedida, cantidad del papel y cantidad a ingresar (por defecto la del papel) con la diferencia contra el pedido; y el costo del ERP, el del papel (con lo que la receta suma al costo: neto, IVA, percepciones e internos) y el que queda. " +
      "COSTO: lo que ya se eligió en la recepción (yaContestado 'papel' o 'erp') QUEDA; solo lo cambia costoPorRenglon (en renglones[].costo: 'papel', 'erp' o un monto) en ese renglón. preciosYaElegidos dice cuántos quedan así. " +
      "En los que nadie contestó va el MÁS ALTO de los dos, como viene marcado en la hoja, o lo que diga costoMasivo ('papel', 'erp' o 'mayor'); costoPorRenglon pisa al masivo. Bajar el costo se puede si se elige. " +
      "Si después de elegir cambió el papel, lo contado, el regalo o el costo de la ficha, esa elección ya no vale y cuenta como sin contestar. cambiaLoElegido avisa cuando costoPorRenglon cambia lo que ya se había elegido: decíselo al usuario. " +
      "Un costo que se aleja más que la variación normal del proveedor se marca y no bloquea; lo que la pantalla no deja (un costo que cambia de escala o sube más del 35 % sin elegir, un monto a mano que se mueve más del 35 %) tampoco se deja acá. " +
      "BLOQUEA: una recepción ya confirmada, una duplicada (mismo número, o mismo papel sin número que una ya confirmada) o con renglones sin producto: dice cuáles y con qué herramienta resolverlos. " +
      "DEUDA: si el papel no trae total, la previsualización propone uno calculado: lo que entra por su precio de compra (deuda.calculado, deuda.deDondeSale; deuda.sinPrecio nombra lo que no se pudo sumar). Con una boleta sin leer no propone: pide totalAPagar. Si el papel no cierra contra su total, deuda.boletasQueNoCierran trae lo que dice, lo que suman sus productos y el que se propone: mostrale los dos. Mostráselo al usuario; si dice otro, va en totalAPagar. " +
      "SIN PAPEL: los productos del pedido que ninguna boleta trae y en la pantalla se marcaron «Llegó sin papel» entran y se deben: llegaronSinPapel dice cuánto entra de cada uno y cuánto suma, a su precio de compra, y deuda.total ya los incluye. Su costo no se toca. Nombráselos al usuario. " +
      "Pide el permiso de recibir mercadería y, como la pantalla, el de crear pedidos. La deuda queda Pendiente (los pagos van con registrar_pago_proveedor). " +
      "EN DOS PASOS. Se deshace con anular_recepcion.",
    argumentos: {
      recepcion: z.number().int().positive().describe("Número del pedido de la recepción (el que devolvió preparar_recepcion_factura)."),
      costoMasivo: z.enum([COSTO_MASIVO.PAPEL, COSTO_MASIVO.ERP, COSTO_MASIVO.MAYOR]).optional().describe("Qué costo queda en los renglones que nadie contestó en la recepción: 'papel', 'erp' o 'mayor' (el más alto, por defecto). Los ya contestados no se tocan."),
      renglones: z
        .array(
          z.object({
            renglon: z.number().int().positive().describe("Número de renglón, como lo devuelve la previsualización."),
            costo: z
              .union([z.enum([COSTO_MASIVO.PAPEL, COSTO_MASIVO.ERP]), z.number().positive()])
              .optional()
              .describe("Para este renglón: 'papel', 'erp' o un monto (en la escala que muestra la previsualización: del bulto, la unidad o el kilo). Pisa a costoMasivo y a lo que ya se eligió en la recepción."),
            cantidad: z.number().min(0).optional().describe("Cantidad que ingresa, en la escala que muestra la previsualización (bultos, unidades, o kilos con hasta dos decimales en lo que se recibe en kilos), si no es la del papel."),
            sueltas: z.number().int().min(0).optional().describe("Unidades sueltas además de los bultos enteros."),
            kilos: z.number().min(0).optional().describe("Kilos que ingresan, para lo que se pesa."),
            motivo: z.enum(Object.values(MOTIVO_DIFERENCIA)).optional().describe("Por qué la cantidad no es la del papel: obligatorio si difiere."),
            detalleMotivo: z.string().max(300).optional().describe("Qué pasó, obligatorio con el motivo 'Otro'."),
          })
        )
        .max(MAX_RENGLONES_RECEPCION)
        .optional()
        .describe("Ajustes por renglón: cantidad y costo."),
      totalAPagar: z.number().positive().optional().describe("Total a pagar al proveedor, solo si el papel no lo trae impreso o no cierra contra él, y el usuario dice uno distinto del que propone la previsualización."),
      vencimiento: fechaArg("Vencimiento de la deuda con el proveedor"),
      esOtraCompra: z.boolean().optional().describe("Solo si el usuario CONFIRMA que es otra compra distinta con el mismo contenido que una ya confirmada. Nunca por tu cuenta."),
      localId: localIdOpcional,
      motivo,
      confirmacionId,
    },
    usaLocal: true,
    maxElementos: MAX_RENGLONES_RECEPCION + 100,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "confirmó",
        leer: () => validarConfirmacion(a, consultar, ctx),
        aplicar: async (leido) => {
          const { pedido, extra, datos } = leido;
          const localId = extra.ubicacionDuena?.id ?? null;
          // La fila de la operación viaja SIN ESCRIBIR y la escribe el cierre
          // adentro de su transacción (`operacionPendiente`): antes se
          // escribía acá, y cuando la ruta rechazaba quedaban esa fila y una
          // "_incompleta" que decía "Quedó hecho: nada" — los cambios
          // parciales que mostró la prueba de la #1074.
          const operacionPendiente = operacionDelPedido({
            accion: "compra.confirmar_recepcion",
            pedido: pedido.id,
            localId,
            campos: [
              { label: "Estado", antes: pedido.estado, despues: "RECIBIDO" },
              ...datos.renglones
                .filter((x) => x.costo?.elegido)
                .map((x) => ({ label: `${x.producto ?? x.descripcionDelPapel} · costo`, antes: x.costo.delErp == null ? null : String(x.costo.delErp), despues: `${x.costo.queda ?? "—"} (${x.costo.elegido})` })),
            ],
          });
          // ── LAS ELECCIONES VAN ADENTRO DEL CIERRE (2026-12-10) ──────────
          //
          // Se guardaban una por una con la ruta `aceptar-precio` de la
          // pantalla y después se cerraba: 300 renglones tardaban 143 s, y un
          // corte a mitad dejaba elecciones guardadas sin recepción. Ahora
          // viajan en `decisionesDePrecio` y `recibir` las guarda en lote, con
          // los mismos controles, en la misma transacción que el cierre: o
          // entra todo o no entra nada. Lo que no se toca es el de la
          // previsualización, armado con estas mismas elecciones.
          const r = await consultar(rutaRecibir, `/api/compras-proveedor/recibir/${pedido.id}`, {}, {
            metodo: "POST",
            params: { id: String(pedido.id) },
            motivo: a.motivo,
            operacionPendiente,
            cuerpo: cuerpoDelCierre(leido),
          });
          // El cierre es una transacción: si no entró, no quedó nada.
          if (r.status !== 200 || !r.datos?.ok) {
            return { ...noAplicado(r), datos: { ...noAplicado(r).datos, quedoHecho: [], noSeRecibio: true } };
          }
          const fila = { id: r.datos.operacion ?? null };
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              recepcion: pedido.id,
              estado: "RECIBIDO",
              operacion: fila.id,
              renglones: datos.renglones,
              costosEscritos: (r.datos.decisionesDeCosto ?? []).filter((x) => x.escribio).length,
              deuda: datos.deuda,
              link: linkDelPedido(ctx, pedido.id),
              mensaje: `Recepción #${pedido.id} confirmada: entró el stock y nació la deuda de $${datos.deuda.total} con ${pedido.proveedor?.nombre ?? "el proveedor"}. Se deshace con anular_recepcion.`,
            },
          };
        },
      }),
  },
];

// ── LAS DE LECTURA ─────────────────────────────────────────────────────────

/** El detalle de un pedido con sus renglones paginados y lo ya recibido. */
function detalleDelPedido(ctx, pedido, extra, a) {
  const recibido = pedido.estado === "RECIBIDO" || pedido.recepcionAnuladaEn != null;
  const lineas = (pedido.detalles ?? []).map((d) => {
    const l = lineaDelPedido(d);
    return {
      producto: l.nombre,
      productoId: l.productoId,
      pedido: vistaDeLinea(l),
      ...(recibido
        ? {
            recibido: {
              cantidad: n(d.cantidadRecibida),
              sueltas: n(d.unidadesSueltas),
              kilos: n(d.kgRecibidos),
              entroAlStock: n(d.stockIngresado),
              ...(d.motivoPrincipal ? { motivo: d.motivoPrincipal, detalleMotivo: d.motivoDetalle ?? null } : {}),
            },
          }
        : {}),
    };
  });
  const pag = paginaDeLista(lineas, a);
  return {
    pedido: {
      numero: pedido.id,
      estado: pedido.estado,
      proveedor: pedido.proveedor?.nombre ?? null,
      proveedorId: pedido.proveedorId,
      ubicacion: extra.ubicacionDuena?.nombre ?? null,
      creado: pedido.createdAt,
      confirmado: pedido.fechaConfirmado ?? null,
      enviado: pedido.fechaEnviado ?? null,
      recibido: pedido.fechaRecibido ?? null,
      factura: pedido.nroFactura ?? null,
      notas: pedido.notas ?? null,
      totalEstimado: redondear(Number(pedido.totalEstimado) || 0),
      ...(extra.cuentaPorPagar ? { deuda: { total: extra.cuentaPorPagar.total, pagado: extra.cuentaPorPagar.pagado, saldo: extra.cuentaPorPagar.saldo, estado: extra.cuentaPorPagar.estado } } : {}),
      ...(extra.anulacionDeLaRecepcion ? { recepcionAnulada: extra.anulacionDeLaRecepcion } : {}),
      link: linkDelPedido(ctx, pedido.id),
    },
    renglones: pag.items,
    pagina: pag.pagina,
    tamanioPagina: pag.tamanioPagina,
    totalRenglones: pag.total,
    paginas: pag.paginas,
  };
}

/** La ubicación de la consulta: la elegida o la del usuario. */
const ubicacionDe = (ctx) => ctx.localId ?? ctx.usuario?.localId ?? null;

export const HERRAMIENTAS_COMPRAS_LECTURA = [
  {
    nombre: "consultar_pedidos_proveedor",
    titulo: "Consultar pedidos a proveedor",
    descripcion:
      "Lista los pedidos a proveedor de una ubicación, como Compras: filtra por proveedor, estado y fechas de creación, paginado. Con 'pedido' trae el detalle: renglones (paginados), costos, total estimado, lo ya recibido y la deuda que nació al recibir. " +
      "Los estados del ERP son BORRADOR, CONFIRMADO, ENVIADO, RECIBIDO y ANULADO. Cada ubicación ve solo sus pedidos.",
    argumentos: {
      pedido: pedidoId.optional(),
      proveedorId: z.number().int().positive().optional().describe("Solo los de este proveedor."),
      estados: z.array(z.enum(ESTADOS_DE_PEDIDO)).max(ESTADOS_DE_PEDIDO.length).optional().describe("Solo los que estén en estos estados."),
      fechaDesde: fechaArg("Creados desde"),
      fechaHasta: fechaArg("Creados hasta (con fechaDesde)"),
      pagina: paginaArg,
      tamanioPagina: tamanioPaginaArg(TAMANIO_PAGINA_PEDIDOS_MAXIMO, TAMANIO_PAGINA_PEDIDOS_POR_DEFECTO),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      if (a.pedido) {
        const { pedido, extra, respuesta } = await leerPedido(consultar, a.pedido);
        if (respuesta) return respuesta;
        return { status: 200, datos: { ok: true, ...detalleDelPedido(ctx, pedido, extra, a) } };
      }
      if (Boolean(a.fechaDesde) !== Boolean(a.fechaHasta)) {
        return { status: 400, datos: { ok: false, error: "Para filtrar por fecha mandá fechaDesde y fechaHasta juntas." } };
      }
      const tam = Math.min(a.tamanioPagina ?? TAMANIO_PAGINA_PEDIDOS_POR_DEFECTO, TAMANIO_PAGINA_PEDIDOS_MAXIMO);
      const pag = a.pagina ?? 1;
      const r = await consultar(rutaPedidosListar, "/api/compras-proveedor/listar", {
        page: pag,
        pageSize: tam,
        ...(a.proveedorId ? { proveedorId: a.proveedorId } : {}),
        ...(a.estados?.length ? { estados: a.estados.join(",") } : {}),
        ...(a.fechaDesde ? { fechaDesde: a.fechaDesde, fechaHasta: a.fechaHasta } : {}),
      });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const total = Number(r.datos.total) || 0;
      return {
        status: 200,
        datos: {
          ok: true,
          pedidos: (r.datos.items ?? []).map((p) => ({
            numero: p.id,
            estado: p.estado,
            proveedor: p.proveedorNombre,
            proveedorId: p.proveedorId,
            productos: p.cantItems,
            totalEstimado: redondear(Number(p.totalEstimado) || 0),
            totalFacturado: p.totalFacturado,
            pagoParcial: p.pagoParcial === true,
            creado: p.createdAt,
            confirmado: p.fechaConfirmado,
            enviado: p.fechaEnviado,
            recibido: p.fechaRecibido,
          })),
          pagina: pag,
          tamanioPagina: tam,
          total,
          paginas: Math.max(1, Math.ceil(total / tam)),
        },
      };
    },
  },
  {
    nombre: "consultar_faltantes_proveedor",
    titulo: "Productos de un proveedor por debajo del mínimo",
    descripcion:
      "Lista los productos de un proveedor con stock por debajo del mínimo en una ubicación, con la cantidad que habría que pedir: máximo − stock − lo ya pedido y no recibido en pedidos abiertos (borrador, confirmado o enviado) de esa ubicación, en el formato de compra y redondeada para arriba a bulto entero (pieza entera para el fiambre, kilo entero para lo que se compra por kilo). " +
      "Sin máximo, completa hasta el mínimo y lo marca. Muestra stock, mínimo, máximo y pendiente de recibir en la unidad de 'escalaDelStock' (unidades, sueltos, kilos o piezas), la propuesta en el formato de compra y en esa misma unidad ('enUnidades'), el costo y el total. " +
      "Devuelve 'renglonesParaPedido', listos para pasarlos tal cual (o cambiados) a crear_pedido_proveedor con el mismo proveedorId. No crea nada.",
    argumentos: {
      proveedorId: z.number().int().positive().describe("Id del proveedor."),
      pagina: paginaArg,
      tamanioPagina: tamanioPaginaArg(TAMANIO_PAGINA_CONTROL_MAXIMO, 50),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      const ubicacion = ubicacionDe(ctx);
      if (!ubicacion) return { status: 400, datos: { ok: false, error: "Decí de qué ubicación (localId, sale de listar_ubicaciones)." } };
      const cat = await catalogoDelProveedor(consultar, a.proveedorId);
      if (cat.respuesta) return cat.respuesta;
      const bajos = cat.items.filter((p) => p.stockMinUnidades != null && Number(p.stockUnidades) < Number(p.stockMinUnidades));
      // Lo pedido y no recibido de esos productos en esta ubicación, de
      // cualquier proveedor: llega igual al mismo stock.
      const pendientes = bajos.length
        ? await ctx.db.pedidoProveedorDetalle.findMany({
            where: {
              productoLocalId: { in: bajos.map((p) => p.productoLocalId) },
              pedido: { creadoEnLocalId: Number(ubicacion), estado: { notIn: [...ESTADOS_PEDIDO_PROVEEDOR_CERRADOS] } },
            },
            select: { productoLocalId: true, cantidad: true, unidad: true, pedidoId: true, pedido: { select: { estado: true } } },
          })
        : [];
      const lista = bajos.map((p) => {
        const suyos = pendientes.filter((d) => d.productoLocalId === p.productoLocalId);
        const pendiente = redondear(suyos.reduce((acc, d) => acc + pendienteEnUnidadesDeStock(d, p), 0));
        const stock = Number(p.stockUnidades);
        const minimo = Number(p.stockMinUnidades);
        const maximo = p.stockMaxUnidades == null ? null : Number(p.stockMaxUnidades);
        const falta = redondear((maximo ?? minimo) - stock - pendiente);
        const prop = propuestaDeCompra(p, falta);
        const costo = costoParaUnidad({ costoMaestro: p.precio_costo, unidad: "BULTO", producto: p });
        const sub = prop.cantidad > 0 && costo > 0 ? subtotalLinea({ base: prop.base, cantidad: prop.cantidad, costo }) : null;
        return {
          producto: p.nombre,
          productoId: p.baseId,
          escalaDelStock: escalaDelStockDe(prop.base, p.esDeposito),
          stock,
          minimo,
          maximo,
          ...(maximo == null ? { sinMaximo: true, nota: "No tiene máximo: se completa hasta el mínimo." } : {}),
          pendienteDeRecibir: pendiente,
          ...(suyos.length ? { pedidosAbiertos: [...new Set(suyos.map((d) => d.pedidoId))] } : {}),
          propuesta: prop.cantidad > 0 ? { cantidad: prop.cantidad, escala: prop.escala, enUnidades: prop.unidades } : null,
          ...(prop.cantidad > 0 ? {} : { nota: "Lo pendiente de recibir ya lo cubre." }),
          costo: costo == null ? null : redondear(costo),
          costoPor: costoPor(prop.base, "BULTO"),
          total: sub?.subtotal == null ? null : redondear(sub.subtotal),
          _renglon:
            prop.cantidad > 0
              ? { descripcion: p.nombre, productoId: p.baseId, cantidad: prop.cantidad, unidad: prop.unidad, ...(costo > 0 ? { precio: redondear(costo), precioPor: prop.nat === "PACK" ? "bulto" : "unidad" } : {}) }
              : null,
        };
      });
      const pag = paginaDeLista(lista, a);
      const renglonesParaPedido = pag.items.map((x) => x._renglon).filter(Boolean);
      const recorte = cat.recortado ? datosDeRecorte(cat.total, cat.items.length, { que: "productos del proveedor", cuales: "primeros por nombre", consejo: "los que quedaron afuera no se revisaron" }) : null;
      return {
        status: 200,
        datos: {
          ok: true,
          proveedorId: a.proveedorId,
          productos: pag.items.map(({ _renglon, ...x }) => x),
          pagina: pag.pagina,
          tamanioPagina: pag.tamanioPagina,
          total: pag.total,
          paginas: pag.paginas,
          totalDeLaPagina: redondear(pag.items.reduce((acc, x) => acc + (x.total ?? 0), 0)),
          renglonesParaPedido,
          ...(recorte ? { recorteDelCatalogo: recorte } : {}),
          mensaje: pag.total
            ? `${pag.total} producto(s) por debajo del mínimo. Para pedirlos, pasá renglonesParaPedido a crear_pedido_proveedor con proveedorId ${a.proveedorId}${pag.paginas > 1 ? ` (son los de esta página; hay ${pag.paginas})` : ""}.`
            : "Ningún producto de este proveedor está por debajo del mínimo en esta ubicación.",
        },
      };
    },
  },
  {
    nombre: "consultar_cuenta_corriente_proveedor",
    titulo: "Cuenta corriente con un proveedor",
    descripcion:
      "La cuenta corriente con un proveedor, con los mismos números que Finanzas → Pagos a proveedores, sin las compras anuladas. Por ubicación: cada local paga lo suyo y no se mezclan; con todasLasUbicaciones, el total de la empresa con el desglose por local (solo las ubicaciones que el usuario puede ver). " +
      "vista 'resumen' (por defecto): deuda total, vencido, lo que vence esta semana, lo siguiente y lo sin fecha. 'pendientes': los comprobantes con saldo, con su vencimiento, paginados. 'pagos': el historial de pagos con fecha, importe, medio y a qué comprobante se aplicó, paginado.",
    argumentos: {
      proveedorId: z.number().int().positive().describe("Id del proveedor."),
      vista: z.enum([VISTA_CUENTA.RESUMEN, VISTA_CUENTA.PENDIENTES, VISTA_CUENTA.PAGOS]).optional().describe("'resumen', 'pendientes' o 'pagos'."),
      todasLasUbicaciones: z.boolean().optional().describe("true: todas las ubicaciones a la vista, con el desglose por local."),
      pagina: paginaArg,
      tamanioPagina: tamanioPaginaArg(TAMANIO_PAGINA_CONTROL_MAXIMO, 50),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      const ubicacion = ubicacionDe(ctx);
      const todas = a.todasLasUbicaciones === true;
      if (!ubicacion && !todas) return { status: 400, datos: { ok: false, error: "Decí de qué ubicación (localId) o pedí todasLasUbicaciones." } };
      const r = await consultar(rutaCuentasPorPagar, "/api/finanzas/pagos-proveedores", { estado: FILTRO_CUENTAS.TODAS });
      if (r.status !== 200 || !r.datos?.ok) return r;
      const cuentas = (r.datos.cuentas ?? []).filter(
        (c) => c.proveedor?.id === a.proveedorId && c.anulacion == null && (todas || c.localGasto?.id === Number(ubicacion))
      );
      const hoy = hoyArgentinaISO();
      const semana = rangoDelPeriodo({ unidad: UNIDADES.SEMANA, hoy });
      const conSaldo = cuentas.filter((c) => aCentavos(c.saldo) > 0);
      const grupoDe = (c) => (!c.vencimientoProveedor ? "sin_fecha" : cuentaVencida(c, hoy) ? "vencida" : c.vencimientoProveedor <= semana.hasta ? "esta_semana" : "siguientes");
      const sumar = (lista) => desdeCentavos(lista.reduce((acc, c) => acc + aCentavos(c.saldo), 0));
      const resumenDe = (lista) => {
        const pend = lista.filter((c) => aCentavos(c.saldo) > 0);
        return {
          deuda: sumar(pend),
          comprobantesPendientes: pend.length,
          vencido: sumar(pend.filter((c) => grupoDe(c) === "vencida")),
          estaSemana: sumar(pend.filter((c) => grupoDe(c) === "esta_semana")),
          siguientes: sumar(pend.filter((c) => grupoDe(c) === "siguientes")),
          sinFecha: sumar(pend.filter((c) => grupoDe(c) === "sin_fecha")),
          comprado: desdeCentavos(lista.reduce((acc, c) => acc + aCentavos(c.total), 0)),
          pagado: desdeCentavos(lista.reduce((acc, c) => acc + aCentavos(c.pagado), 0)),
        };
      };
      const locales = [...new Map(cuentas.map((c) => [c.localGasto?.id ?? null, c.localGasto?.nombre ?? null])).entries()];
      const proveedor = cuentas[0]?.proveedor?.nombre ?? null;
      const encabezado = {
        ok: true,
        proveedorId: a.proveedorId,
        proveedor,
        alcance: todas ? "toda la empresa (las ubicaciones a la vista)" : cuentas[0]?.localGasto?.nombre ?? `ubicación ${ubicacion}`,
        semana,
      };
      const vista = a.vista ?? VISTA_CUENTA.RESUMEN;
      if (vista === VISTA_CUENTA.RESUMEN) {
        // Los vencimientos, con el mismo calendario de la solapa Pendientes.
        const cal = calendarioDeCuentas({ cuentas: conSaldo, filtro: FILTRO_CUENTAS.PENDIENTES, rango: semana, hoy });
        return {
          status: 200,
          datos: {
            ...encabezado,
            ...resumenDe(cuentas),
            venceEstaSemana: cal.dias.map((d) => ({ dia: d.clave, importe: d.importe, comprobantes: d.cantidad })),
            ...(todas ? { porLocal: locales.map(([id, nombre]) => ({ localId: id, local: nombre, ...resumenDe(cuentas.filter((c) => (c.localGasto?.id ?? null) === id)) })) } : {}),
          },
        };
      }
      if (vista === VISTA_CUENTA.PENDIENTES) {
        const orden = cuentasEnOrdenDeLaPantalla(conSaldo, hoy);
        const pag = paginaDeLista(
          orden.map((c) => ({
            cuentaId: c.id,
            compra: c.pedidoProveedorId,
            factura: c.factura,
            fechaFactura: c.fechaFactura,
            local: c.localGasto?.nombre ?? null,
            total: c.total,
            pagado: c.pagado,
            saldo: c.saldo,
            vencimiento: c.vencimientoProveedor,
            situacion: grupoDe(c),
          })),
          a
        );
        return { status: 200, datos: { ...encabezado, deuda: sumar(conSaldo), comprobantes: pag.items, pagina: pag.pagina, tamanioPagina: pag.tamanioPagina, total: pag.total, paginas: pag.paginas } };
      }
      // Los pagos: los vigentes de cada cuenta, del detalle de la cuenta.
      const pagos = [];
      for (const c of cuentas.filter((x) => x.cantidadPagos > 0)) {
        const d = await consultar(rutaCuentaPorPagar, `/api/finanzas/pagos-proveedores/${c.id}`, {}, { params: { cuentaId: String(c.id) } });
        if (d.status !== 200 || !d.datos?.ok) return d;
        for (const p of d.datos.pagos ?? []) {
          pagos.push({
            pagoId: p.id,
            fecha: p.fecha,
            monto: p.monto,
            medio: p.rotuloMedio,
            salioDe: p.origen?.nombre ?? null,
            usuario: p.usuario?.nombre ?? null,
            nota: p.nota,
            aplicadoA: { cuentaId: c.id, compra: c.pedidoProveedorId, factura: c.factura, local: c.localGasto?.nombre ?? null },
          });
        }
      }
      pagos.sort((x, y) => (String(y.fecha) < String(x.fecha) ? -1 : String(y.fecha) > String(x.fecha) ? 1 : y.pagoId - x.pagoId));
      const pag = paginaDeLista(pagos, a);
      return {
        status: 200,
        datos: {
          ...encabezado,
          pagado: desdeCentavos(pagos.reduce((acc, p) => acc + aCentavos(p.monto), 0)),
          pagos: pag.items,
          pagina: pag.pagina,
          tamanioPagina: pag.tamanioPagina,
          total: pag.total,
          paginas: pag.paginas,
        },
      };
    },
  },
];
