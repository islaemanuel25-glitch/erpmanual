// lib/compras-proveedor/volverARecibir.js
//
// VOLVER A RECIBIR MERCADERÍA DONDE SE ESTABA: el período y la búsqueda viajan
// en la URL, de la lista al pedido y de vuelta. Solo en la computadora; el
// celular no los escribe y vuelve a la semana en curso, como siempre.
//
// El período se valida y se escribe con las funciones de Reportes de ventas
// (`returnParams`), que ya hacían esto con el mismo `usePeriodoEnPantalla`.

import { parseReturnParams, serializeReturnParams } from "../reportes-ventas/returnParams.js";

const RUTA_RECIBIR = "/modulos/compras-proveedor/recepcion";
const MAX_BUSQUEDA = 100;
// DE DÓNDE SE ENTRÓ AL PEDIDO. Va siempre, también con la lista en la semana en
// curso y sin búsqueda, que no escribe nada: después de recibir, sin esto no se
// distingue de haber llegado por el Historial y el Volver iba a Pedidos
// pendientes.
const PARAM_VIENE = "viene";
const DE_RECIBIR = "recibir";

/** Lo que trae la URL: el `retorno` de `usePeriodoEnPantalla` y la búsqueda. */
export function leerRetorno(params) {
  const { unidad, desp, fechaDesde, fechaHasta } = parseReturnParams(params);
  return {
    retorno: { unidad, desp, fechaDesde, fechaHasta },
    busqueda: String(params?.get("busqueda") || "").slice(0, MAX_BUSQUEDA),
  };
}

/**
 * "?unidad=MES&desp=-1&busqueda=pyg", o "" si es como arranca la pantalla. Las
 * dos fechas van solo con «Otro»: a un chip lo ubica su desplazamiento.
 */
export function consultaDeRetorno({ unidad, desplazamiento, rango, busqueda = "" }) {
  const deArranque = unidad === "SEMANA" && !desplazamiento;
  const sp = new URLSearchParams(
    deArranque
      ? ""
      : serializeReturnParams({
          unidad,
          desp: desplazamiento || null,
          ...(unidad === "OTRO" ? { fechaDesde: rango?.desde, fechaHasta: rango?.hasta } : {}),
        })
  );
  if (busqueda.trim()) sp.set("busqueda", busqueda.trim().slice(0, MAX_BUSQUEDA));
  const qs = sp.toString();
  return qs ? `?${qs}` : "";
}

/** El período y la búsqueda que trae una URL, vueltos a escribir ya validados. */
function consultaDeLaUrl(params) {
  const { retorno, busqueda } = leerRetorno(params);
  if (!retorno.unidad) return consultaDeRetorno({ unidad: "SEMANA", busqueda });
  return consultaDeRetorno({
    unidad: retorno.unidad,
    desplazamiento: retorno.desp,
    rango: { desde: retorno.fechaDesde, hasta: retorno.fechaHasta },
    busqueda,
  });
}

/** La ruta de la lista con lo que traía la URL del pedido. */
export function rutaDeVueltaARecibir(params) {
  return `${RUTA_RECIBIR}${consultaDeLaUrl(params)}`;
}

/** Lo que lleva la URL del pedido al abrirlo desde la lista: `retorno` y la marca. */
export function consultaHaciaElPedido(retorno = "") {
  return `${retorno ? `${retorno}&` : "?"}${PARAM_VIENE}=${DE_RECIBIR}`;
}

/** ¿El pedido se abrió desde Recibir mercadería? */
function vieneDeRecibir(params) {
  return params?.get(PARAM_VIENE) === DE_RECIBIR;
}

/**
 * La consulta del pedido, para ir a otra pantalla y volver a él sin perder de
 * dónde se venía. "" si no se entró desde la lista.
 */
export function consultaDelPedido(params) {
  return vieneDeRecibir(params) ? consultaHaciaElPedido(consultaDeLaUrl(params)) : "";
}
