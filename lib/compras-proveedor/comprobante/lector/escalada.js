// lib/compras-proveedor/comprobante/lector/escalada.js
//
// CUANDO LA LECTURA DE TODOS LOS DÍAS NO ALCANZA, O NO HAY CON QUÉ GUIARLA,
// LEE EL MODELO GRANDE.
//
// ── EL OBJETIVO, DE EMANUEL (2026-10-08/09) ───────────────────────────────
//
// Que ningún cliente tenga que configurar ni explicar proveedor por proveedor.
// El modelo grande interpreta la boleta como lo haría una persona y explica
// cómo viene armada; alguien confirma esa explicación UNA vez y queda como la
// receta del proveedor, con la que lee Flash de ahí en adelante.
//
// ── CUÁNDO ENTRA, Y CUÁNDO NO ─────────────────────────────────────────────
//
// Una sola vez por pedido de lectura y nunca en bucle —su respaldo, una vez
// más, solo si el titular no pudo contestar: ver
// `MOTIVOS_QUE_PASAN_EN_LA_ESCALADA`—:
//
//   a) FALTAN_RENGLONES — Flash transcribió menos de los que dice ver.
//   b) NO_CIERRA        — los costos de Flash no suman el total del papel.
//   c) SIN_RECETA       — no hay una explicación confirmada para el tipo de
//      papel que llegó. Si el proveedor no tiene ninguna, lee directamente el
//      grande (Secco #256); si tiene la de otro tipo —una B confirmada y llega
//      una A—, Flash lee, el código ve la letra y llama al grande, que deja
//      pendiente la explicación de ESE tipo sin tocar las otras
//      (`explicacionPorTipo.js`, CCU, 2026-10-10).
//   d) FLASH_SIN_RESPUESTA — Flash venció su espera sin contestar.
//   e) RENGLONES_QUE_NO_CIERRAN — algún renglón no da su propio importe
//      (Ayala Gauna, 2026-11-05).
//
// NO entra cuando el papel no trae total (SIN_TOTAL): sin total no hay contra
// qué verificar lo que diga. Tampoco cuando Flash falló por cuota, servicio
// caído o respuesta cortada: eso se arregla volviendo a leer.
//
// ── LA PALABRA DEL MODELO GRANDE NO VALE ──────────────────────────────────
//
// Lo que devuelve pasa por la MISMA puerta que una lectura de Flash: la suma
// de los costos finales contra el total impreso. Si cierra, su lectura queda y
// su explicación se propone como receta. Si no cierra, queda lo de Flash —o
// nada, si no hubo— y su estado: ni costo propuesto, ni receta propuesta.
//
// Este módulo no toca la base ni la red: el intérprete entra por parámetro.

import { pasarPorLaPuerta, ESTADO } from "./puerta.js";
import { MOTIVO_LECTURA, lecturaSinRenglonesLeidos } from "./contrato.js";
import { renglonesQueFaltan } from "./lecturaInterpretada.js";
import { renglonesQueNoCierran } from "./renglonesQueNoCierran.js";
import { explicacionDelTipo, tipoParaLaReceta } from "../explicacionPorTipo.js";
import {
  correspondePasarAlRespaldo,
  MOTIVOS_QUE_PASAN_EN_LA_ESCALADA,
  TOPE_DE_LLAMADAS_SIN_RENGLONES,
} from "./cadena.js";

/** Los casos en que entra el modelo grande. Se guardan en `LlamadaLector.escalada`. */
export const ESCALADA = Object.freeze({
  FALTAN_RENGLONES: "FALTAN_RENGLONES",
  NO_CIERRA: "NO_CIERRA",
  SIN_RECETA: "SIN_RECETA",
  /**
   * d) Flash no contestó a tiempo: venció su espera sin devolver nada.
   *
   * No es calidad sino disponibilidad —no hubo lectura que juzgar—, y es justo
   * cuando más hace falta otro lector: el comprobante 22 de Das se cortó tres
   * veces así (medido en producción el 2026-10-10).
   */
  FLASH_SIN_RESPUESTA: "FLASH_SIN_RESPUESTA",
  /**
   * e) Algún renglón no cierra su propia cuenta: cantidad × precio × (1 −
   * bonificación) no da el importe impreso de su fila (`renglonesQueNoCierran`).
   *
   * Ayala Gauna (2026-11-05): con la foto apaisada, Flash se comió un renglón y
   * corrió los importes de los vecinos. El grande recibe las filas por nombre
   * para mirarlas de nuevo. Va también cuando la suma cierra: un renglón con
   * los números del vecino puede cerrar la suma y dejar un costo ajeno.
   */
  RENGLONES_QUE_NO_CIERRAN: "RENGLONES_QUE_NO_CIERRAN",
  /**
   * f) El papel no trae total impreso: no hay contra qué verificar la lectura.
   *
   * Mauro #590 (2026-11-11): Flash transcribió 1 de 31 renglones de una
   * planilla sin total, y la "verificación" con la suma de lo leído la dio por
   * buena —se comparaba contra sí misma—. Regla de Emanuel: sin total impreso
   * lee el grande, y el único control independiente es el conteo de renglones.
   */
  SIN_TOTAL: "SIN_TOTAL",
});

/**
 * ¿HAY QUE LLAMAR AL MODELO GRANDE? Y si hay, por cuál caso.
 *
 * @param resultado       lo que devolvió la cadena de Flash, o null si Flash no leyó
 * @param puerta          lo que dijo la puerta sobre esa lectura
 * @param sinExplicacion  true si el proveedor no tiene explicación confirmada
 * @returns una clave de `ESCALADA`, o null
 */
export function motivoDeEscalada({ resultado, puerta, sinExplicacion = false } = {}) {
  // ── LOS RENGLONES VACÍOS YA SE REINTENTARON (DYSSA #893, 2026-12-03) ──
  //
  // La cadena relee sola una lectura que vuelve sin renglones —el mismo
  // modelo y el respaldo—, con un tope de tres llamadas EN TOTAL
  // (`TOPE_DE_LLAMADAS_SIN_RENGLONES`). Si las gastó y sigue vacía, el grande
  // sería la cuarta: se muestra el aviso.
  if (
    resultado?.ok === true &&
    lecturaSinRenglonesLeidos(resultado.lectura) &&
    (resultado.intentos?.length ?? 0) >= TOPE_DE_LLAMADAS_SIN_RENGLONES
  ) {
    return null;
  }
  // Sin explicación confirmada no hay con qué guiar a Flash: lee el grande.
  if (sinExplicacion) return ESCALADA.SIN_RECETA;
  // Flash que no terminó: el único fallo de Flash que escala. Los demás —cuota,
  // servicio caído, respuesta cortada— no son "Flash no alcanza" y se
  // arreglan volviendo a leer.
  if (resultado?.ok !== true) {
    return resultado?.motivo === MOTIVO_LECTURA.TARDO_DEMASIADO ? ESCALADA.FLASH_SIN_RESPUESTA : null;
  }
  if (!puerta) return null;
  // Sin total impreso lee el grande siempre (Mauro #590): con renglones de
  // menos, por eso; si no, porque no hay total que controle la lectura.
  if (puerta.estado === ESTADO.SIN_TOTAL) {
    return renglonesQueFaltan(resultado.lectura) ? ESCALADA.FALTAN_RENGLONES : ESCALADA.SIN_TOTAL;
  }
  // El conteo se mira en la lectura y no en `puerta.faltanLineas`: una lectura
  // de CERO renglones sale de la puerta por la rama de "inutilizable", que no
  // cuenta renglones, y es justamente la peor de las cortas.
  if (renglonesQueFaltan(resultado.lectura)) return ESCALADA.FALTAN_RENGLONES;
  if (renglonesQueNoCierran(resultado.lectura).length) return ESCALADA.RENGLONES_QUE_NO_CIERRAN;
  if (!puerta.cierra) return ESCALADA.NO_CIERRA;
  return null;
}

/**
 * EL VEREDICTO SOBRE LO QUE DEVOLVIÓ EL MODELO GRANDE. Lo da el código.
 *
 * Cierra si la puerta dice que cierra —la suma de los costos finales da el
 * total impreso— y no falta ningún renglón.
 */
export function verificarLaInterpretacion({ lectura, receta }) {
  const puerta = pasarPorLaPuerta({ lectura, receta });
  if (!puerta.cierra) return { cierra: false, puerta, porque: puerta.porque };
  if (puerta.faltanLineas) return { cierra: false, puerta, porque: puerta.avisoLineas };
  return { cierra: true, puerta, porque: null };
}

/** Por qué no se pudo interpretar, en pocas palabras. */
const RAZON_DE_LA_FALLA = Object.freeze({
  [MOTIVO_LECTURA.TARDO_DEMASIADO]: "tardó más de lo que se lo espera",
  [MOTIVO_LECTURA.LECTURA_CORTADA]: "la respuesta llegó cortada",
  [MOTIVO_LECTURA.CUOTA_AGOTADA]: "se agotó la cuota del servicio",
  [MOTIVO_LECTURA.SERVICIO_CAIDO]: "el servicio no contestó",
  [MOTIVO_LECTURA.SIN_SALDO]: "no tiene saldo",
});

/** Las fallas que releer no arregla: no se ofrece "Volver a leer puede servir". */
const NO_SE_ARREGLA_RELEYENDO = Object.freeze([MOTIVO_LECTURA.SIN_SALDO]);

/** Lo que se le dice a la persona. Uno por desenlace, ninguno en silencio. */
export function textoDeLaEscalada({ cerro, llamo, propone = false, sinTipo = false, sinTotal = false, motivoFalla = null, porque = null }) {
  if (!llamo) return null;
  // Sin total impreso no hay cuenta que cierre: no se dice que cerró (Mauro #590).
  // Y solo quién leyó: que no trae total ya lo dice el aviso de al lado
  // (`textoDelPapelSinTotal`), y repetido se leía dos veces seguidas.
  if (cerro && sinTotal) return "Lo leyó el lector grande.";
  if (cerro) {
    return (
      "Lo leyó el lector grande y la cuenta cierra." +
      (propone
        ? " Además explicó cómo viene la boleta de este proveedor: está para confirmar en Recetas de facturas."
        : sinTipo
          ? " No se vio la letra de la factura, así que no se guarda cómo viene: queda para un papel con la letra a la vista."
          : "")
    );
  }
  if (motivoFalla) {
    return (
      `No se pudo interpretar el papel con el lector grande: ${RAZON_DE_LA_FALLA[motivoFalla] ?? "no contestó"}.` +
      (NO_SE_ARREGLA_RELEYENDO.includes(motivoFalla) ? "" : " Volver a leer puede servir.")
    );
  }
  return `Lo leyó también el lector grande y tampoco cierra. ${porque ?? "No se propone ningún costo ni receta."}`;
}

/**
 * LEER CON EL MODELO GRANDE, SI HACE FALTA. UNA VEZ, Y SU RESPALDO SOLO SI EL
 * TITULAR NO PUDO CONTESTAR.
 *
 * @param resultado       lo que devolvió la cadena de Flash, o null si no leyó
 * @param explicaciones   las confirmadas del proveedor, una por tipo de papel
 *                        (`explicacionesConfirmadas`)
 * @param sinExplicacion  true si Flash no leyó porque el proveedor no tiene
 *                        ninguna explicación confirmada
 * @param interpretes     `{ titular, respaldo }`, cada uno
 *                        `{ nombre, disponible(), interpretar() }`
 * @param archivos        las fotos del comprobante
 *
 * @returns `{ motivo, llamo, llamadas, cerro, texto, recetaDeFlash,
 *          versionDeFlash }` —con qué receta pasa por la puerta la lectura de
 *          Flash, si es la que queda— y, si el grande leyó, además `lectura` y
 *          `receta`. Si cerró, `propuesta` con la explicación y el tipo de papel
 *          a dejar pendientes, o null cuando es la misma que ya está confirmada.
 */
export async function escalarAlModeloGrande({
  resultado,
  explicaciones = [],
  sinExplicacion = false,
  interpretes = null,
  archivos = [],
  proveedorNombre = null,
} = {}) {
  // ── LA EXPLICACIÓN QUE VALE ES LA DEL TIPO QUE TRAE EL PAPEL ──────────
  //
  // Flash leyó con todas, cada una con su tipo; la letra que leyó dice cuál
  // correspondía. Si ese tipo no tiene una confirmada, es el caso (c): lee el
  // grande y deja pendiente la de ese tipo.
  //
  // Si el tipo no se sabe —una factura cuya letra no se leyó— no corresponde
  // ninguna: ni la de la A, ni la de "sin factura" (`tipoParaLaReceta`).
  const leyoFlash = resultado?.ok === true;
  const tipoDeFlash = leyoFlash ? tipoParaLaReceta(resultado.lectura) : null;
  const delTipoDeFlash = tipoDeFlash ? explicacionDelTipo(explicaciones, tipoDeFlash) : null;
  const recetaDeFlash = leyoFlash
    ? {
        interpretada: true,
        explicacion: delTipoDeFlash?.explicacion ?? null,
        tipoComprobante: tipoDeFlash,
      }
    : null;
  const versionDeFlash = delTipoDeFlash?.version ?? null;
  const puertaFlash = leyoFlash
    ? pasarPorLaPuerta({ lectura: resultado.lectura, receta: recetaDeFlash, recetaVersion: versionDeFlash })
    : null;
  const motivo = motivoDeEscalada({
    resultado,
    puerta: puertaFlash,
    sinExplicacion: leyoFlash ? !delTipoDeFlash : sinExplicacion,
  });
  const nada = { motivo, llamo: false, llamadas: [], cerro: false, texto: null, recetaDeFlash, versionDeFlash };
  if (!motivo) return nada;

  const disponibles = [interpretes?.titular, interpretes?.respaldo].filter((i) => i?.disponible?.().ok);
  if (!disponibles.length) return { ...nada, disponible: false };

  // ── CADA LLAMADA SE ANOTA, SALGA COMO SALGA, CON EL MODELO QUE LA ATENDIÓ ─
  const llamadas = [];
  let pro = null;
  for (const interprete of disponibles) {
    pro = await interprete.interpretar({
      archivos,
      // La del tipo que leyó Flash, si la hay; si no, el grande lee sin guía.
      receta: delTipoDeFlash ? { explicacion: delTipoDeFlash.explicacion } : null,
      referencia: resultado?.ok === true ? resultado.lectura : null,
      motivo,
      proveedorNombre,
    });
    llamadas.push({
      lector: interprete.nombre,
      ok: pro?.ok === true,
      motivo: pro?.ok ? null : pro?.motivo ?? null,
      detalle: pro?.ok ? null : pro?.detalle ?? null,
      escalada: motivo,
      duracionMs: pro?.duracionMs ?? null,
      tokens: pro?.tokens ?? null,
      respuestaCruda: pro?.respuestaCruda ?? null,
    });
    // Al respaldo SOLO si el titular no pudo contestar. Una respuesta
    // ilegible o una lectura que no cierra NO pasan: ver `cadena.js`.
    if (pro?.ok === true || !correspondePasarAlRespaldo(pro?.motivo, MOTIVOS_QUE_PASAN_EN_LA_ESCALADA)) break;
  }
  if (pro?.ok !== true) {
    return {
      motivo, llamo: true, llamadas, cerro: false, recetaDeFlash, versionDeFlash,
      texto: textoDeLaEscalada({ llamo: true, cerro: false, motivoFalla: pro?.motivo ?? MOTIVO_LECTURA.SERVICIO_CAIDO }),
    };
  }

  // ── LA RECETA QUE QUEDA CON LA LECTURA ES SU EXPLICACIÓN ───────────────
  //
  // El costo no sale de la receta: lo trae cada renglón. Lo que se guarda con
  // el comprobante es cómo se leyó, para poder mirarlo dentro de seis meses.
  const explicacion = pro.propuesta?.explicacion ?? pro.lectura?.explicacion ?? null;
  // El tipo es el que leyó el grande: es su lectura la que queda. Null si no se
  // sabe, y entonces no se propone nada (más abajo).
  const tipoComprobante = tipoParaLaReceta(pro.lectura);
  const recetaUsada = { interpretada: true, explicacion, tipoComprobante };
  const veredicto = verificarLaInterpretacion({ lectura: pro.lectura, receta: recetaUsada });
  if (!veredicto.cierra) {
    return {
      motivo, llamo: true, llamadas, cerro: false, porque: veredicto.porque, recetaDeFlash, versionDeFlash,
      // Su lectura viaja igual: si Flash no leyó —proveedor sin explicación—
      // es la única que hay, y una lectura que no cierra se guarda como tal
      // para poder recibir igual y corregir a mano. No propone nada.
      lectura: pro.lectura,
      receta: recetaUsada,
      texto: textoDeLaEscalada({ llamo: true, cerro: false, porque: veredicto.porque }),
    };
  }

  // Si explicó lo mismo que ya está confirmado PARA ESTE TIPO, no hay nada que
  // aprender. Lo confirmado para otro tipo ni se mira: no se pisa.
  const delTipo = tipoComprobante ? explicacionDelTipo(explicaciones, tipoComprobante) : null;
  const confirmada = String(delTipo?.explicacion ?? "").trim();
  // ── Y SI DICE QUE LA CONFIRMADA SIGUE SIRVIENDO, TAMPOCO ──────────────
  //
  // El papel que no trae la percepción del 3 % porque la compra no pasó el
  // importe (Emanuel, 2026-10-21) se lee como está y su costo es lo impreso,
  // pero no es otra forma de papel: proponer una receta nueva haría que alguien
  // la confirme y pise la buena. Lo dice el grande con una pregunta aparte
  // (`explicacionSirve`), y solo cuenta si leyó guiado por la confirmada DE
  // ESTE tipo. Sin respuesta —null— se propone como siempre: el silencio no
  // puede esconder un papel que de verdad cambió de forma.
  const leyoGuiadoPorEsta = Boolean(confirmada) && delTipoDeFlash?.tipoComprobante === tipoComprobante;
  const laConfirmadaSirve = leyoGuiadoPorEsta && pro.propuesta?.explicacionSirve === true;
  // ── SIN TIPO, NINGUNA RECETA ───────────────────────────────────────────
  //
  // Si no se sabe de qué tipo es el papel, proponer sería guardarla bajo un
  // tipo inventado: es exactamente lo que dejó la factura de Coca-Cola como su
  // receta "sin factura". La lectura queda y su costo es lo impreso.
  const sinTipo = tipoComprobante === null;
  // ── SIN TOTAL IMPRESO, TAMPOCO ─────────────────────────────────────────
  //
  // Desde el 2026-10-26 un papel sin total "cierra" con la suma de sus
  // renglones, y eso alcanza para recibirlo y proponer sus costos. No alcanza
  // para enseñar cómo viene el papel: esa suma se compara contra sí misma, así
  // que una explicación equivocada la pasaría igual.
  const sinTotal = veredicto.puerta?.sinTotal === true;
  const propone =
    !sinTipo && !sinTotal && Boolean(explicacion) && explicacion !== confirmada && !laConfirmadaSirve;
  return {
    motivo,
    llamo: true,
    llamadas,
    cerro: true,
    recetaDeFlash,
    versionDeFlash,
    // Quién respondió: el que dejó la propuesta.
    modelo: llamadas[llamadas.length - 1].lector,
    lectura: pro.lectura,
    receta: recetaUsada,
    recetaVersion: propone ? null : delTipo?.version ?? null,
    propuesta: propone ? { explicacion, tipoComprobante } : null,
    texto: textoDeLaEscalada({ llamo: true, cerro: true, propone, sinTipo, sinTotal }),
  };
}
