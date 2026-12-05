// lib/mcp/listaDePreciosDelChat.js
//
// LAS PIEZAS PURAS DE `procesar_lista_precios`: qué se le muestra al chat de
// cada fila de una importación de lista y qué se puede aprobar.
//
// Las filas son las de `GET /api/proveedores/listas/[id]` —la misma lectura que
// la pantalla de la lista—, y lo que se decide acá sale de las funciones del
// módulo, no de unas parecidas:
//
//   · la variación normal del proveedor es el rango de la fila o de la
//     cabecera (`rangoDeLaFila`), y el veredicto es `clasificarVariacion`;
//   · el color del porcentaje es `colorDelPorcentaje`, el de la pantalla;
//   · lo que se puede aprobar es lo que el módulo deja tildar
//     (`filaSeleccionable`): una fila LISTA PARA ACTUALIZAR. Una fuera de la
//     variación normal o con la escala dudosa no está lista: la decide una
//     persona en "Revisar" del módulo, que elige cómo leer el precio. El chat
//     no la aprueba.

import { ESTADO_LINEA } from "@/lib/proveedores/listas/estados";
import { MOTIVO_CONCILIACION, TEXTO_MOTIVO } from "@/lib/proveedores/listas/conciliarLista";
import { filaSeleccionable } from "@/lib/proveedores/listas/seleccion";
import { TEXTO_ESTADO_VARIACION, ESTADO_VARIACION, clasificarVariacion, colorDelPorcentaje } from "@/lib/proveedores/listas/rangoAumento";
import { rangoDeLaFila } from "@/lib/proveedores/listas/vigenciaConfirmacion";

/** Cómo queda cada fila para el chat. */
export const ESTADO_EN_EL_CHAT = Object.freeze({
  PARA_APROBAR: "para_aprobar",
  QUEDA_IGUAL: "queda_igual",
  PENDIENTE: "pendiente",
  REVISAR_EN_EL_MODULO: "revisar_en_el_modulo",
  SURTIDO: "surtido",
  YA_APLICADA: "ya_aplicada",
  NO_SE_CAMBIA: "no_se_cambia",
});

const PENDIENTES = new Set([ESTADO_LINEA.NO_MACHEADO, ESTADO_LINEA.CODIGO_DUPLICADO]);

/** ¿La fila guardada es un renglón de surtido? Lo marca el motor con su motivo. */
export const esDeSurtido = (f) => f?.estado === ESTADO_LINEA.NO_MACHEADO && f?.motivo === MOTIVO_CONCILIACION.SURTIDO;

const numero = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const redondo = (v, d = 2) => (v === null ? null : Math.round(v * 10 ** d) / 10 ** d);

/**
 * El costo que trae la lista, en la escala del producto. El de una fila lista es
 * el que propone el motor; el de una que el motor no pudo leer sola es el de la
 * lectura más cercana (la diferencia que guardó), y se dice que es eso.
 */
export function costoDeLaLista(f) {
  const propuesto = numero(f?.costoMaestroPropuesto);
  if (propuesto !== null) return { costo: propuesto, lecturaMasCercana: false };
  const antes = numero(f?.costoAnterior);
  const dif = numero(f?.diferencia);
  if (antes !== null && dif !== null) return { costo: redondo(antes + dif), lecturaMasCercana: true };
  return { costo: null, lecturaMasCercana: false };
}

/**
 * UNA FILA DE LA IMPORTACIÓN, DICHA PARA EL CHAT. Los importes van en la escala
 * que guarda la ficha (por bulto en un pack); la herramienta les agrega el
 * por unidad.
 *
 * @param f           fila de `GET /api/proveedores/listas/[id]`
 * @param importacion su cabecera, de la misma respuesta
 * @param renglon     el renglón del chat del que salió
 */
export function filaParaElChat(f, { importacion, renglon = null } = {}) {
  const base = {
    renglon,
    filaId: f.id,
    descripcion: f.descripcionProveedor,
    codigoProveedor: f.codigoCrudo || null,
    codigoBarra: f.codigoBarraProveedor || null,
  };
  // Un surtido del proveedor: el motor no lo ata a ninguna variedad
  // (`conciliarLista`) y el chat tampoco lo resuelve eligiendo una.
  if (esDeSurtido(f)) return { ...base, estado: ESTADO_EN_EL_CHAT.SURTIDO, motivo: TEXTO_MOTIVO[MOTIVO_CONCILIACION.SURTIDO] };
  if (PENDIENTES.has(f.estado) || !f.erp) {
    return {
      ...base,
      estado: ESTADO_EN_EL_CHAT.PENDIENTE,
      motivo:
        f.estado === ESTADO_LINEA.CODIGO_DUPLICADO
          ? "El código apunta a más de un producto: el usuario elige cuál es."
          : "No se encontró el producto. El usuario elige cuál es entre los candidatos; si no está, se resuelve en el módulo.",
      candidatos: [],
    };
  }

  const escala = { unidadMedida: f.erp.unidadMedida, factorPack: f.erp.factorPack };
  const costoActual = numero(f.erp.costoActual);
  const lista = costoDeLaLista(f);
  const rango = rangoDeLaFila(f, importacion);
  const variacion = clasificarVariacion({ costoActual, costoNuevo: lista.costo, minPct: rango.minPct, maxPct: rango.maxPct });
  const fila = {
    ...base,
    producto: { productoId: f.erp.id, nombre: f.erp.nombre },
    escala,
    costoActual,
    costoDeLista: lista.costo,
    ...(lista.lecturaMasCercana ? { costoDeListaEs: "la lectura más cercana: el motor no pudo elegir sola cómo leer el precio" } : {}),
    diferenciaPct: redondo(variacion.variacionPct, 1),
    color: colorDelPorcentaje(variacion.variacionPct),
    variacionNormal: {
      minPct: rango.minPct,
      maxPct: rango.maxPct,
      dentro: variacion.estado === ESTADO_VARIACION.ESPERADO,
      veredicto: TEXTO_ESTADO_VARIACION[variacion.estado] ?? null,
    },
    ventaActual: numero(f.erp.ventaActual),
    ventaQueQuedaria: numero(f.ventaNuevaProyectada),
  };

  if (f.aplicada) return { ...fila, estado: ESTADO_EN_EL_CHAT.YA_APLICADA, motivo: "Ya se aplicó en esta lista." };
  if (f.excluidaManual) return { ...fila, estado: ESTADO_EN_EL_CHAT.NO_SE_CAMBIA, motivo: "Una persona decidió que este producto no se cambia con las listas de este proveedor." };
  if (f.estado === ESTADO_LINEA.SIN_CAMBIOS) return { ...fila, estado: ESTADO_EN_EL_CHAT.QUEDA_IGUAL };
  if (filaSeleccionable(f, importacion).ok) return { ...fila, estado: ESTADO_EN_EL_CHAT.PARA_APROBAR };
  return {
    ...fila,
    estado: ESTADO_EN_EL_CHAT.REVISAR_EN_EL_MODULO,
    motivo: fila.variacionNormal.dentro
      ? "El motor no pudo decidir solo la escala del precio (unidad o bulto): se revisa en el módulo, desde el enlace."
      : "Queda fuera de la variación normal del proveedor o el motor no pudo decidir la escala: se revisa en el módulo, desde el enlace. El chat no la aprueba.",
  };
}

/** Cuántas suben, bajan, quedan igual y cuántas son pendientes o surtidos. */
export function resumenDeLaLista(filas = [], { descartadas = [] } = {}) {
  const r = { suben: 0, bajan: 0, quedanIgual: 0, pendientes: 0, paraAprobar: 0, revisarEnElModulo: 0, fueraDeLaVariacionNormal: 0, yaAplicadas: 0, surtidos: 0, descartadas: descartadas.length };
  for (const f of filas) {
    if (f.estado === ESTADO_EN_EL_CHAT.PENDIENTE) {
      r.pendientes++;
      continue;
    }
    if (f.estado === ESTADO_EN_EL_CHAT.SURTIDO) {
      r.surtidos++;
      continue;
    }
    if (f.estado === ESTADO_EN_EL_CHAT.YA_APLICADA) r.yaAplicadas++;
    if (f.estado === ESTADO_EN_EL_CHAT.PARA_APROBAR) r.paraAprobar++;
    if (f.estado === ESTADO_EN_EL_CHAT.REVISAR_EN_EL_MODULO) r.revisarEnElModulo++;
    if (f.costoDeLista !== null && f.variacionNormal && !f.variacionNormal.dentro && f.color !== "gris") r.fueraDeLaVariacionNormal++;
    if (f.estado === ESTADO_EN_EL_CHAT.QUEDA_IGUAL || f.color === "gris") r.quedanIgual++;
    else if (f.color === "rojo") r.suben++;
    else if (f.color === "verde") r.bajan++;
  }
  return r;
}

/** Lo que se puede aprobar, con lo que se mostró: es la huella que se confirma. */
export const aprobablesDe = (filas = []) =>
  filas
    .filter((f) => f.estado === ESTADO_EN_EL_CHAT.PARA_APROBAR)
    .map((f) => ({ filaId: f.filaId, productoId: f.producto.productoId, costoActual: f.costoActual, costoDeLista: f.costoDeLista }));

/**
 * LAS FILAS APROBADAS: todas las aprobables, o las de los productoId que dijo el
 * usuario. Un productoId que no está entre las aprobables no se aplica a
 * medias: se dice cuál y no se aplica nada.
 *
 * @returns {{ filas } | { error }}
 */
export function elegirAprobados(aprobados, aprobables = []) {
  if (aprobados === "todos") return aprobables.length ? { filas: aprobables } : { error: "No hay ninguna fila para aprobar." };
  const ids = Array.isArray(aprobados) ? [...new Set(aprobados.map(Number))] : [];
  if (!ids.length) return { error: "Falta 'aprobados': \"todos\" o los productoId que aprobó el usuario." };
  const porProducto = new Map();
  for (const a of aprobables) porProducto.set(a.productoId, [...(porProducto.get(a.productoId) ?? []), a]);
  const ajenos = ids.filter((id) => !porProducto.has(id));
  if (ajenos.length) {
    return { error: `Estos productoId no están entre los que se pueden aprobar en esta previsualización: ${ajenos.join(", ")}. No se aplicó nada.` };
  }
  return { filas: ids.flatMap((id) => porProducto.get(id)) };
}

/**
 * LAS RESOLUCIONES DE PENDIENTES: el renglón del chat y el producto que eligió
 * el usuario. Un renglón que no es una fila de la lista, o que es un surtido,
 * no se vincula y se dice por qué.
 *
 * @param filaDelRenglon      renglón → filaId
 * @param renglonesDeSurtido  los renglones cuya fila es un surtido (`esDeSurtido`)
 */
export function resolucionesDeLaLista(resoluciones = [], filaDelRenglon = new Map(), renglonesDeSurtido = []) {
  const deSurtido = new Set(renglonesDeSurtido);
  const vincular = [];
  const rechazadas = [];
  for (const r of resoluciones) {
    if (deSurtido.has(r.renglon)) {
      rechazadas.push({ renglon: r.renglon, motivo: "Ese renglón es un surtido del proveedor: no se ata a una variedad." });
      continue;
    }
    const filaId = filaDelRenglon.get(r.renglon);
    if (!filaId) {
      rechazadas.push({ renglon: r.renglon, motivo: "Ese renglón no quedó como producto en la lista (le falta descripción, código o precio)." });
      continue;
    }
    vincular.push({ renglon: r.renglon, filaId, productoId: r.productoId });
  }
  return { vincular, rechazadas };
}
