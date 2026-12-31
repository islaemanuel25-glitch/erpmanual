// lib/compras-proveedor/lecturaDelCierre.js
//
// EL CIERRE DE LA RECEPCIÓN LEE CADA RENGLÓN CON LA LECTURA DE CORREGIR.
//
// ── POR QUÉ EXISTE (Emanuel, 2026-11-07) ───────────────────────────────────
//
// Una recepción tiene que leer cada renglón UNA sola vez. Hasta acá el cierre
// volvía a calcular la escala por su cuenta: el aviso "entrarían N al stock y
// el papel factura M" con su propia deducción, y el costo maestro con
// `escalaDelCosto` sobre el costo de la línea del pedido. Corregir ya elegía
// con la regla de la menor diferencia, y con el Marlboro Fuxi la hoja y el
// aviso del cierre contaron distinto.
//
// La lectura de cada renglón es la de la conciliación —`analizarPrecioDeLinea`
// dentro de `cargarConciliacion`, la misma que dibuja la pantalla—: la ganadora
// de la menor diferencia, o la que eligió la persona. El cierre la toma de ahí
// y no deduce nada:
//
//   · el aviso sale de `laCantidadCuadraDeLaFila`, la misma función que la hoja;
//   · el costo maestro es el precio de esa lectura (`costoFactura`, que es el
//     `precioAEscribir`, en la unidad en que el DEPÓSITO cuenta: el bulto de
//     un pack, la pieza de un fiambre por pieza), llevado a la unidad del
//     catálogo, y SOLO si la persona aceptó ese precio.
//
// Módulo puro: sin React y sin Prisma.

import { kilosEstimados } from "./calculoPedido.js";
import { costoLineaAMaestro } from "./costoMaestro.js";
import { costoQueProponeElPapel } from "@/lib/compras-proveedor/costoConRegalo";
import { aceptadoEnEstaRecepcion, DECISION_DE_PRECIO, decisionVigente, mismoPrecio } from "@/lib/compras-proveedor/decisionDePrecio";
import { hayDiferenciaDePrecio, saltoDePrecioAceptable } from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import { unidadesFisicasDe } from "@/lib/transferencias/recepcion";
import { costoDelDepositoEnLaUnidadDelCatalogo, seRecibeEnKilos } from "../conversiones/stock.js";

/**
 * LAS FILAS DEL PAPEL DE CADA LÍNEA DEL PEDIDO, de la conciliación.
 *
 * Dos renglones pueden ir a la misma línea —las 120 y 121 del comprobante 5
 * van las dos al detalle 2565—: por eso es una lista. Las filas sin papel no
 * son renglones.
 *
 * @returns Map de id de línea del pedido → filas
 */
export function filasDelPapelPorDetalle(conciliacion) {
  const m = new Map();
  for (const g of conciliacion?.grupos ?? []) {
    for (const f of g?.filas ?? []) {
      if (f?.pedidoDetalleId == null || f?.sinPapel === true) continue;
      const lista = m.get(f.pedidoDetalleId) ?? [];
      lista.push(f);
      m.set(f.pedidoDetalleId, lista);
    }
  }
  return m;
}

/**
 * El precio de la lectura del renglón, o null si la lectura no se decidió. Con
 * regalo del mismo producto, el dividido (`costoQueProponeElPapel`). Un renglón
 * que no vino no trae ningún costo.
 *
 * Sin `unidad` NO es "sin decidir": cuando la cantidad del papel son kilos no
 * hay bulto que deducir y el precio ya es el del kilo. Hasta el 2026-12-31 se
 * leía así, y el costo aceptado del Queso Azul Vanguard no llegaba al producto.
 * Lo que frena es solo la unidad que pide elegir.
 */
export function precioDeLaLectura(fila) {
  if (!fila || fila.noVino === true) return null;
  if (fila.unidad?.requiereDecision === true) return null;
  if (fila.bonificado === true) return null;
  const p = costoQueProponeElPapel(fila);
  return p !== null && p > 0 ? p : null;
}

/**
 * LO QUE EL CIERRE ESTÁ POR RECIBIR DE CADA LÍNEA, para dividir el costo con el
 * regalo que entra: `{ detalleId: { unidades, kilos } }`, con null en lo que
 * nadie dijo. Las unidades son las que van al stock: las que mandó la pantalla,
 * o los bultos y las sueltas pasados a unidades.
 *
 * @param detalles  las líneas del pedido, con `unidad` y la ficha del producto
 */
export function loQueEntraEnElCierre({ detalles = [], recibidos = {}, sueltas = {}, fisicas = {}, kgRecibidos = {} } = {}) {
  const dicho = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const out = {};
  for (const d of detalles) {
    const base = d.producto?.base;
    const cantidad = dicho(recibidos[d.id]);
    const sueltasDichas = dicho(sueltas[d.id]) ?? 0;
    const unidades =
      dicho(fisicas[d.id]) ||
      (cantidad === null
        ? null
        : unidadesFisicasDe({
            cantidad,
            sueltas: sueltasDichas,
            unidad: sueltasDichas > 0 || d.unidad !== "UNIDAD" ? "BULTO" : "UNIDAD",
            factorPack: Math.max(1, Number(base?.factor_pack || 1)),
          }));
    out[d.id] = { unidades, kilos: dicho(kgRecibidos[d.id]) ?? kilosEstimados(base, cantidad) ?? (seRecibeEnKilos(base) ? cantidad : null) };
  }
  return out;
}

/**
 * EL COSTO MAESTRO QUE ESCRIBE EL CIERRE DESDE LOS RENGLONES DEL PAPEL, o null.
 *
 * El de la fila cuya lectura la persona aceptó (`aceptado(precio)`: el mismo
 * número en el renglón y en la decisión guardada, contra el mismo catálogo).
 * Una lectura que cambió después de aceptar es otro precio y no autoriza nada.
 * Sin aceptación no se escribe: el costo maestro no se mueve solo.
 *
 * El precio de la lectura está en la unidad en que el depósito cuenta: el
 * bulto de un pack queda igual, y la pieza de un fiambre por pieza vuelve al
 * kilo que guarda el catálogo (`costoDelDepositoEnLaUnidadDelCatalogo`).
 * Hasta el 2026-11-07 se escribía tal cual: el cierre del pedido 530 guardó la
 * pieza de la Mortadela Paladini, $41.330,09, como precio del kilo.
 * `costoLineaAMaestro` con "BULTO" después solo lo redondea a centavos.
 *
 * @param filas     las filas del papel de esta línea del pedido
 * @param base      la ficha del producto
 * @param aceptado  (precio) => si la persona aceptó ese precio en esta recepción
 * @returns `{ costoMaestro, fila }` o null
 */
export function costoMaestroDeLaLectura({ filas = [], base = null, aceptado = () => false } = {}) {
  for (const fila of Array.isArray(filas) ? filas : []) {
    const precio = precioDeLaLectura(fila);
    if (precio === null || aceptado(precio) !== true) continue;
    const costoMaestro = enLaFicha(precio, base);
    if (costoMaestro !== null) return { costoMaestro, fila };
  }
  return null;
}

/** El costo de la hoja, en la unidad en que lo guarda la ficha y a centavos. */
function enLaFicha(precio, base) {
  const enElCatalogo = costoDelDepositoEnLaUnidadDelCatalogo({ base, costo: precio });
  if (enElCatalogo === null) return null;
  return costoLineaAMaestro({
    precioCosto: enElCatalogo,
    unidad: "BULTO",
    factorPack: base?.factor_pack,
    modoCompraProveedor: base?.modoCompraProveedor,
    unidadMedida: base?.unidad_medida,
  });
}

/** Se aceptó un costo y el renglón todavía propone uno: ver `aceptadoQueNoEntraria`. */
const tieneCostoQuePerder = (fila) =>
  fila?.costoAceptado != null && fila.noVino !== true && fila.bonificado !== true && fila.sinJuntar !== true && costoQueProponeElPapel(fila) > 0;

/**
 * ¿SE ACEPTÓ UN COSTO EN ESTA RECEPCIÓN Y EL CIERRE NO LO VA A ESCRIBIR? (2026-12-31)
 *
 * El del Queso Azul se aceptó, se cerró y el producto quedó como estaba, sin que
 * nadie se enterara. Lo aceptado que no va a entrar frena el cierre, por la causa
 * que sea: se pregunta por el resultado y no por cada motivo.
 *
 * Quien llama ya descartó lo que manda sobre lo aceptado: la línea excluida
 * (dejar el que tenía, papel que no cierra) y el costo escrito a mano. Acá se
 * descarta lo que no tiene costo que perder —un renglón que no vino, uno de
 * regalo, uno sin precio—, lo que la ficha ya tiene, y el producto que viene en
 * dos escalas: la hoja no ofrece ningún precio que elegir y quedaría trabado.
 *
 * @param filas   las filas del papel de esta línea del pedido
 * @param base    la ficha del producto
 * @param dejado  si después de aceptar se eligió dejar el que tenía
 * @returns `{ aceptado, seMovioLaFicha }`, o null
 */
export function aceptadoQueNoEntraria({ filas = [], base = null, dejado = false } = {}) {
  if (dejado) return null;
  for (const fila of Array.isArray(filas) ? filas : []) {
    if (!tieneCostoQuePerder(fila)) continue;
    if (mismoPrecio(enLaFicha(fila.costoAceptado, base), base?.precio_costo)) continue;
    return { aceptado: fila.costoAceptado, seMovioLaFicha: aceptadoEnEstaRecepcion(fila) && precioDeLaLectura(fila) !== null };
  }
  return null;
}

/**
 * ¿EL CIERRE FRENA POR LO ACEPTADO Y CORREGIR NO TIENE NINGÚN PRECIO QUE
 * PREGUNTAR? (2026-12-31)
 *
 * Después de aceptar, el renglón puede quedar en un estado que apaga la
 * pregunta: hay que elegir en qué viene, falta leer un papel, los números pueden
 * ser los de otra fila. `aceptadoQueNoEntraria` frena igual, y sin nada que
 * elegir la recepción quedaría trabada: ahí la hoja ofrece dejar el que tenía.
 *
 * Es la misma pregunta que hace el cierre, con lo que viaja en la fila. Un papel
 * que no cierra no frena: no escribe ningún costo.
 */
export function soloQuedaDejarElMio(fila) {
  if (!tieneCostoQuePerder(fila) || fila.papelNoCierra === true) return false;
  if (hayDiferenciaDePrecio(fila) || saltoDePrecioAceptable(fila)) return false;
  if (mismoPrecio(fila.costoAceptado, fila.costoMaestroHoy)) return false;
  const vigente = decisionVigente(fila)?.decision ?? null;
  if (vigente === DECISION_DE_PRECIO.DEJA_EL_MIO) return false;
  // Ya se dejó en esta recepción, aunque después hayan cambiado los números. La
  // decisión es una por producto: la que se tomó en otra recepción no cuenta.
  const d = fila.decisionPrecio;
  if (d?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO && (d.comprobanteLineaId == null || d.comprobanteLineaId === fila.lineaId)) return false;
  const vaAEntrar = vigente !== null && aceptadoEnEstaRecepcion(fila) && precioDeLaLectura(fila) !== null;
  return !vaAEntrar;
}
