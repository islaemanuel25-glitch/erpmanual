"use client";

// UNA LÍNEA DE LA FACTURA, CON LA MISMA TARJETA QUE LA RECEPCIÓN DE UNA
// TRANSFERENCIA.
//
// ── ESTO ES UNA COPIA, NO UNA INSPIRACIÓN ─────────────────────────────────
//
// La composición, las clases y los dos estados —colapsada cuando no hay nada
// que decidir, abierta cuando sí— salen de `TarjetaRecepcionMovil` tal cual
// están. No se eligió ningún tamaño acá: `p-2` colapsada, `p-4 space-y-3`
// abierta, `text-sm2` en la línea de resumen, `text-md2 font-semibold` en el
// nombre, `text-lg2 font-semibold` en el importe, y las dos clases de botón que
// ese archivo define —`sunmi-btn-accent-outline` para el caso feliz y
// `sunmi-btn-accent-suave` para corregir—.
//
// Las tandas anteriores fueron con medidas y el resultado se veía distinto,
// justamente porque una medida escrita a mano al lado de una pieza no es la
// pieza: es otro número que coincide hasta que uno de los dos se mueve.
//
// ── LO ÚNICO QUE NO EXISTE ALLÁ: EL PRECIO ────────────────────────────────
//
// Una transferencia se mueve entre dos locales del mismo grupo y su recepción
// no mira precios. Una factura puede traer el mismo producto a otro precio, y
// eso hay que verlo y decidirlo.
//
// Se agrega CON LA FORMA QUE ESA PIEZA YA TIENE para un número que cambió: el
// anterior arriba, en chico y tachado, y el nuevo abajo, en grande y en
// warning. Es exactamente cómo ella muestra un importe corregido — se lee "de
// cuánto era" → "cuánto es". No se inventó un tratamiento nuevo.
//
// ── Y UN PRECIO YA DECIDIDO NO SE MUESTRA COMO PROBLEMA ───────────────────
//
// La diferencia entre lo que factura el proveedor y el costo interno es la
// ganancia del depósito: es estable y vuelve igual en cada recepción. Una vez
// decidida, sigue siendo una diferencia y se sigue viendo —el número no se
// esconde— pero deja el tono de alerta y el tachado, que son la forma de decir
// "esto hay que resolverlo". Lo que queda es una línea que dice qué se decidió.

import { Check, Pencil } from "lucide-react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import {
  CantidadDestacada,
  CLASE_ACCION_CORREGIR,
  FilaRevisada,
  TarjetaDeRevision,
} from "@/components/revision/PiezasDeRevision";
import SunmiAccionRapida, { TEXTO_COINCIDE } from "@/components/sunmi/SunmiAccionRapida";
import { formatearMoneda } from "@/lib/moneda";
import { renglonesDeLaTarjeta } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { DECISION_DE_PRECIO, decisionVigente, textoDeDecision } from "@/lib/compras-proveedor/decisionDePrecio";
import {
  AVISO_NO_DA_EL_PAPEL,
  AVISO_PAPEL_CORRIDO,
  cuadraConElPapel,
  escalaSinDeducir,
  frenoYaDecidido,
  loQueNoCuadra,
  precioDistintoDentroDeLaVariacion,
  ESTADO_LINEA,
  bultoDelPapelSinBultoEnLaFicha,
  cantidadEnEscalaDelPedido,
  cantidadFueConvertida,
  diferenciaDeCantidad,
  estadoDeLinea,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
// ── LA DECISIÓN DE PRECIO SE TOMA EN LA HOJA, LA TARJETA SOLO LA DICE ──────
//
// La hoja de Corregir es la que la toma y la guarda. La tarjeta solo dice
// "Dejás tu precio" cuando esa decisión está sobre algo que no coincide
// (`dejaSuPrecio`, Pablo #337): sin eso, una tarjeta en "Coincide" o en alerta
// contaría otra cosa que lo que se decidió.

// "✓ Coincide" es la acción rápida del kit, la de la tarjeta de transferencias
// (Emanuel, 2026-10-26): acá era un `SunmiLinkButton` que se veía como una
// etiqueta chica y cuadrada.
export { TEXTO_COINCIDE };
export const TEXTO_CORREGIR = "Corregir";
export const TEXTO_DIVIDIR_RENGLON = "Dividir renglón";

/** "De: SKYY SABORIZADOS (factura)": de qué renglón del papel salió una parte. */
export const textoDeDondeSale = (renglonOriginal) => `De: ${renglonOriginal?.descripcion || "—"} (factura)`;

/**
 * CÓMO ESTÁ EL ERP CONTRA EL PAPEL, AL LADO DEL RENGLÓN ERP: "+2,9 %" en el
 * color de éxito cuando el ERP está más caro, "−11,4 %" en el de peligro
 * cuando está más barato (Emanuel, regla del 2026-10-26, vuelta el
 * 2026-11-10). Texto y tono llegan resueltos en `erp`.
 *
 * Es el renglón ERP de esta tarjeta, sacado tal cual para que la hoja de
 * Corregir lo muestre con la misma pieza (Emanuel, 2026-10-29). Recibe el `erp`
 * de `renglonesDeLaTarjeta`; sin texto no dibuja nada.
 */
export function PorcentajeDelErp({ erp }) {
  if (!erp?.texto) return null;
  return (
    <span
      className={`text-sm2 font-semibold tabular-nums shrink-0 ${erp.tono}`}
    >
      {erp.texto}
    </span>
  );
}

/** Cantidades: enteras sin decimales, fraccionarias con hasta 3 útiles. */
const fmtCant = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(3)));
};

export default function TarjetaLineaFactura({
  fila,
  onCorregir,
  onCoincide,
  /**
   * ── QUIÉN DICE QUE ESTA LÍNEA ESTÁ REVISADA ─────────────────────────────
   *
   * La persona, tocando "✓ Coincide". No el sistema.
   *
   * Acá la tarjeta se colapsaba cuando el cálculo daba "coincide" —cantidad
   * igual y precio igual—, o sea que se ponía el tilde verde sola y daba por
   * controlado un renglón que nadie miró. Y la pantalla se contradecía: las
   * tarjetas en verde mientras el contador de arriba decía "0 / 15 sin
   * diferencias · 15 para revisar".
   *
   * En la recepción de una transferencia ese botón es la MARCA de que alguien
   * controló el renglón contra el papel. Acá es lo mismo. Lo que el sistema
   * calculó se sigue mostrando como dato —la comparación, el precio— pero no
   * marca nada por su cuenta.
   */
  revisada = false,
  guardando = false,
  /**
   * ── EL PEDIDO NACIÓ DE ESTA FACTURA: NO HUBO PEDIDO ─────────────────────
   *
   * Llegó mercadería de un proveedor al que nadie le encargó nada. Entonces
   * "Pediste" no se dibuja, y tampoco "falta" ni "sobra": los tres comparan
   * contra un pedido que no existió, y un "Pediste 0" o un "sobra 8" serían
   * afirmaciones falsas sobre la mercadería.
   *
   * Viene del PEDIDO y no se deduce de la fila: una línea no pedida de un
   * pedido normal tiene exactamente la misma forma, y ahí "sobra 8" es verdad.
   */
  sinPedidoPrevio = false,
  /**
   * "Dividir renglón": abre la hoja de dividir con esta fila. Null —el
   * renglón no se puede dividir, o la recepción ya se confirmó— y no aparece.
   * Quién lo pasa lo decide `sePuedeDividir`.
   */
  onDividir = null,
  /** Un surtido: no es de ninguna variedad y hay que dividirlo. La acción va destacada. */
  dividirDestacado = false,
}) {
  const estado = estadoDeLinea(fila);
  // Los tres renglones —Factura, Papel y ERP— ya resueltos, con los dos
  // precios en la MISMA unidad. El módulo es puro y tiene sus candados.
  const renglones = renglonesDeLaTarjeta(fila);
  const faltan = diferenciaDeCantidad(fila);
  const esNoPedida = estado === ESTADO_LINEA.NO_PEDIDO;
  const sinVincular = estado === ESTADO_LINEA.SIN_VINCULAR;
  const resuelta = revisada;
  // La cantidad SIEMPRE en la escala del pedido. Lo crudo se muestra al lado
  // cuando se convirtió, para que se pueda cotejar con el papel sin dudar.
  const cantidad = cantidadEnEscalaDelPedido(fila);
  // Con "3 bultos de 18 = 54 unidades" la cantidad ya dice lo que trae el
  // papel: el "el papel dice 3 u" de al lado repetía el número sin la unidad.
  const convertida = cantidadFueConvertida(fila) && !bultoDelPapelSinBultoEnLaFicha(fila);
  // ── LLEGÓ SIN FACTURA: LA MISMA TARJETA, OTRO RÓTULO ─────────────────────
  //
  // La fila la arma `filaSinPapel` y su cantidad es LO CONTADO, no lo que dice
  // un papel. Por eso el primer renglón dice "Llegó" y no "Factura", y en vez
  // de Papel contra ERP va el costo del pedido solo: no hay dos precios.
  const sinPapel = fila?.sinPapel === true;

  // ── LA TARJETA COLAPSADA, PARA LO QUE YA SE CONTROLÓ ───────────────────
  //
  // Mismo criterio que allá: una línea ya revisada se lee de un vistazo y no
  // ocupa media pantalla. Con 197 líneas es la diferencia entre barrer la lista
  // y scrollear un documento. Lo que la colapsa es el toque de la persona, no
  // el cálculo.
  if (resuelta) {
    // Tocarla la vuelve a abrir, que es de donde sale "Desmarcar". Es
    // `FilaRevisada`, la MISMA pieza que la tarjeta colapsada de la recepción
    // de una transferencia (2026-12-01: antes era una copia a mano).
    return (
      <FilaRevisada
        data-linea-factura={fila?.producto || fila?.lineaId}
        onTocar={() => onCorregir?.(fila)}
        ariaLabel={`Ver ${fila?.producto || "este producto"}`}
        icono={<Check size={16} aria-hidden="true" className="shrink-0 sunmi-text-success" />}
        nombre={fila?.producto || fila?.textoCrudo || "Sin nombre"}
        // El MISMO número que el pie de la tarjeta abierta: es la misma
        // tarjeta, y decir el neto acá y el total con impuestos allá haría que
        // el renglón cambiara de valor al tocarlo. «No vino» (2026-10-26): una
        // persona lo sacó del papel desde la hoja de Corregir; la palabra en
        // lugar del número. Tocarlo abre la hoja, que lo deshace.
        derecha={
          <span className="shrink-0 whitespace-nowrap tabular-nums text-sm2 sunmi-text-strong">
            {fila?.noVino ? (
              "No vino"
            ) : (
              <>
                {fmtCant(cantidad)}
                {renglones.total === null ? "" : ` · ${formatearMoneda(renglones.total)}`}
              </>
            )}
          </span>
        }
      />
    );
  }

  // ── LA TARJETA ABIERTA, PARA LO QUE HAY QUE MIRAR ──────────────────────
  //
  // El tono de alerta es para lo que hay que resolver. Una línea que coincide
  // —y una cuyo único desvío era un precio ya decidido— no tiene nada que
  // resolver: se muestra igual, porque nadie la controló todavía, pero sin el
  // naranja que dice "acá hay un problema".
  // Sin pedido previo NADA es "no pedido": no hubo pedido. Pintar de rojo una
  // línea por no estar en un pedido que no existió sería marcar como problema
  // la mercadería que se está recibiendo.
  // ── "DEJO MI PRECIO" SOBRE ALGO QUE NO COINCIDE ─────────────────────────
  //
  // Emanuel, 2026-10-26 (Pablo #337, Chandon y Santa Julia): "dejo mi precio"
  // quiere decir que el costo no se toca, NO que coincida. La tarjeta dice la
  // decisión —"Dejás tu precio" y cuál— en vez de "Coincide", y no vuelve a
  // frenar: no hay nada que resolver, así que tampoco va en tono de alerta.
  const dejaSuPrecio =
    estado !== ESTADO_LINEA.COINCIDE &&
    fila?.decisionPrecio?.decision === DECISION_DE_PRECIO.DEJA_EL_MIO &&
    (frenoYaDecidido(fila) || decisionVigente(fila) != null) &&
    renglones.erp != null;
  // ── LA ALERTA ES PARA LO QUE SE PASA DE LA VARIACIÓN (Emanuel, 2026-10-29) ──
  //
  // Un precio distinto dentro de la variación normal del proveedor se decide en
  // la hoja, pero no se pinta de alerta: el porcentaje del renglón ERP ya lo
  // dice. Lo que sí la lleva es lo que se pasa —PICNIC 38g, −52,6 %—.
  const tono = esNoPedida && !sinPedidoPrevio
    ? "sunmi-state-danger"
    : estado === ESTADO_LINEA.COINCIDE || dejaSuPrecio || precioDistintoDentroDeLaVariacion(fila)
      ? ""
      : "sunmi-state-warning";

  // La forma es `TarjetaDeRevision`, la MISMA pieza que dibuja la recepción
  // de una transferencia (2026-12-01: antes era una copia a mano de sus
  // clases). Lo propio de la factura va en sus ranuras.
  return (
    <TarjetaDeRevision
      tono={tono}
      data-linea-factura={fila?.producto || fila?.lineaId}
      nombre={fila?.producto || fila?.textoCrudo || "Sin nombre"}
      debajo={
        <>
          {/* Una parte de un renglón dividido dice de cuál salió: el papel
              no la trae impresa, trae el renglón entero (#915). */}
          {fila?.renglonOriginal && (
            <p className="text-sm2 sunmi-text-muted break-words" data-de-donde-sale>
              {textoDeDondeSale(fila.renglonOriginal)}
            </p>
          )}

          {/* Mauro #298: un bloque que puede haberse leído corrido una fila y
              no se pudo acomodar con el pedido. Se dice acá, arriba, antes que
              cualquier número de la tarjeta: los de abajo pueden ser del vecino. */}
          {fila?.corridaSospechada === true && (
            <p className="text-sm2 sunmi-text-warning break-words">{AVISO_PAPEL_CORRIDO}</p>
          )}

          {/* Pablo #337: sin saber en qué viene —o con una cuenta que no da
              el importe del papel— no hay porcentaje ni costo, y se dice por
              qué. Mismo aviso y misma pieza que el de arriba. */}
          {/* Lo que no cuadra de verdad, y nada si ya se decidió dejar el
              precio propio: no hay nada que resolver. Un salto de PRECIO no
              lleva frase (Emanuel, 2026-10-29): lo dicen el tono de la tarjeta
              y el porcentaje del renglón ERP. La escala sí, porque pide
              revisar la cantidad. Y también el precio que, con la cantidad
              del papel ya leída, no se parece al del producto (bebidas,
              2026-11-07): pide revisar si es el producto correcto. */}
          {fila?.corridaSospechada !== true &&
            (loQueNoCuadra(fila)?.que === "ELEGIR" || loQueNoCuadra(fila)?.otroProducto === true) &&
            !frenoYaDecidido(fila) && (
            <p className="text-sm2 sunmi-text-warning break-words">{loQueNoCuadra(fila).texto}</p>
          )}
          {fila?.corridaSospechada !== true && !escalaSinDeducir(fila) && cuadraConElPapel(fila) === false && (
            <p className="text-sm2 sunmi-text-warning break-words">{AVISO_NO_DA_EL_PAPEL}</p>
          )}
          {dejaSuPrecio && (
            <p className="text-sm2 sunmi-text-muted break-words">
              {textoDeDecision(DECISION_DE_PRECIO.DEJA_EL_MIO)} · {formatearMoneda(renglones.erp.importe)} / {renglones.erp.unidad}
            </p>
          )}

          {sinVincular ? (
            <p className="text-xs sunmi-text-muted break-words">
              Todavía no se sabe qué producto es. Tocá Corregir para elegirlo.
            </p>
          ) : esNoPedida && !sinPedidoPrevio ? (
            <p className="text-xs sunmi-text-muted break-words">
              El proveedor lo facturó y no estaba en el pedido.
            </p>
          ) : (
            /* ── UNA SOLA RAMA PARA LAS TRES LÍNEAS ──────────────────────
               Acá había una rama aparte para `sinPedidoPrevio` —un pedido que
               NACIÓ de la factura— que dibujaba "Factura 12" y nada más. Su
               comentario decía que el precio "está a la derecha, igual que
               siempre", y eso dejó de ser cierto cuando ese bloque de la
               esquina se fue: el pedido 242 quedó mostrando la cantidad y el
               total, y
               ningún precio.

               Se vio abriendo la pantalla de verdad a 390 px, no en los
               candados: los números salían bien de `renglonesDeLaTarjeta` y la
               rama que los dibuja nunca corría. Son 5 los pedidos nacidos de
               factura en producción.

               Papel y ERP valen igual sin pedido previo —son el papel contra el
               precio interno, que no dependen de haber pedido nada—. Lo único
               que se calla en ese caso es la comparación contra lo pedido, que
               es lo de abajo. */
            <>
              {/* ── LÍNEA 1 · FACTURA ────────────────────────────────────
                  Cuánto vino, en la escala del PEDIDO. Misma forma que el
                  "Enviado" de la tarjeta de transferencias: rótulo chico en
                  gris y el número en acento, que es el dato que se cotejа
                  contra el papel. */}
              <CantidadDestacada rotulo={sinPapel ? "Llegó" : "Factura"} cantidad={renglones.cantidad ?? "—"}>
                {/* De dónde salió ese número, cuando no es el del papel. Sin
                    esto, quien coteja ve 8 donde el papel dice 80 y no sabe si
                    la pantalla se equivocó. */}
                {convertida && (
                  <span className="text-xs tabular-nums sunmi-text-muted shrink-0">
                    el papel dice {fmtCant(fila?.cantidad)} u
                  </span>
                )}
                {/* "falta" y "sobra" comparan contra el pedido, así que no se
                    dicen cuando no hubo ninguno: serían afirmaciones falsas
                    sobre la mercadería que se está recibiendo. */}
                {!sinPedidoPrevio && faltan != null && faltan !== 0 && (
                  <span className="text-xs tabular-nums sunmi-text-muted shrink-0">
                    {faltan > 0 ? `falta ${fmtCant(faltan)}` : `sobra ${fmtCant(-faltan)}`}
                  </span>
                )}
              </CantidadDestacada>

              {/* ── LÍNEA 2 · PAPEL ──────────────────────────────────────
                  Lo que el proveedor cobra por UNA unidad de compra, con el
                  sufijo que la hace inequívoca. El sufijo se deriva, no se
                  escribe: es el mismo "/ pack" de la tarjeta de transferencias
                  y por el mismo motivo — un importe sin unidad al lado de otro
                  importe no se puede comparar. */}
              {/* El costo del pedido, con la misma forma que el renglón Papel:
                  es el único precio que hay cuando llegó sin factura. */}
              {renglones.costo && (
                <p className="flex items-baseline gap-x-2 flex-wrap break-words">
                  <span className="text-xs sunmi-text-muted shrink-0">Costo</span>
                  <span className="min-w-0 whitespace-nowrap text-base2 font-semibold tabular-nums sunmi-text-strong">
                    {formatearMoneda(renglones.costo.importe)}
                    <span className="text-xs font-normal sunmi-text-muted">
                      {" "}/ {renglones.costo.unidad}
                    </span>
                  </span>
                </p>
              )}

              {renglones.papel && (
                <p className="flex items-baseline gap-x-2 flex-wrap break-words">
                  <span className="text-xs sunmi-text-muted shrink-0">Papel</span>
                  {/* Con pack —de la ficha o del papel— se dice el pack y la
                      unidad: nunca "/ u" a un precio de pack (Emanuel,
                      2026-11-07, Colon tinto dulce). */}
                  {renglones.papel.pack ? (
                    <span className="min-w-0 text-base2 font-semibold tabular-nums sunmi-text-strong break-words">
                      {renglones.papel.pack.texto}
                    </span>
                  ) : (
                    <span className="min-w-0 whitespace-nowrap text-base2 font-semibold tabular-nums sunmi-text-strong">
                      {renglones.papel.bonificado ? "bonificado" : formatearMoneda(renglones.papel.importe)}
                      {!renglones.papel.bonificado && (
                        <span className="text-xs font-normal sunmi-text-muted">
                          {" "}/ {renglones.papel.unidad}
                        </span>
                      )}
                    </span>
                  )}
                </p>
              )}

              {/* ── LÍNEA 3 · ERP, EN LA MISMA UNIDAD ────────────────────
                  El precio interno y cómo está contra el papel: "+" y verde
                  si el ERP está más caro, "−" y rojo si está más barato, gris
                  si es el mismo (`erpContraElPapelPct` y
                  `tonoDelErpContraElPapel`, regla del 2026-10-26).

                  No se dibuja si no hay con qué comparar —renglón sin vincular,
                  producto sin costo—. Una comparación contra nada es peor que
                  ninguna. */}
              {renglones.erp && (
                <p className="flex items-baseline gap-x-2 flex-wrap break-words">
                  <span className="text-xs sunmi-text-muted shrink-0">ERP</span>
                  <span className="min-w-0 whitespace-nowrap text-base2 font-semibold tabular-nums sunmi-text-strong">
                    {formatearMoneda(renglones.erp.importe)}
                    <span className="text-xs font-normal sunmi-text-muted">
                      {" "}/ {renglones.erp.unidad}
                    </span>
                  </span>
                  <PorcentajeDelErp erp={renglones.erp} />
                </p>
              )}

              {/* Un regalo: qué entra y en cuánto queda el costo, sin
                  porcentaje contra el ERP (Arcor #582, 2026-11-10). */}
              {renglones.bonificado && (
                <p className="text-sm3 sunmi-text-muted break-words">{renglones.bonificado}</p>
              )}
            </>
          )}
        </>
      }
      // ── "✓ COINCIDE" ARRIBA A LA DERECHA ──────────────────────────────
      // La misma esquina fija que la tarjeta de transferencias: el caso feliz
      // en un toque, sin abrir nada. Se ofrece solo cuando el cálculo no
      // encontró diferencias — ofrecerlo sobre algo que no coincide invita a
      // cerrar sin mirar. (Acá estaban el tachado y «Ya decidido»: los dos
      // decían lo que ahora dicen las líneas Papel y ERP con su nombre al
      // lado. La decisión de precio sigue en la hoja de Corregir.)
      accionArriba={
        !esNoPedida && !sinVincular && estado === ESTADO_LINEA.COINCIDE ? (
          <SunmiAccionRapida
            onClick={() => onCoincide?.(fila)}
            disabled={guardando}
            aria-label={
              sinPapel
                ? `Llegó lo pedido de ${fila?.producto || "este producto"}`
                : `Aceptar lo que dice la factura para ${fila?.producto || "este producto"}`
            }
          >
            {TEXTO_COINCIDE}
          </SunmiAccionRapida>
        ) : null
      }
      // ── EL PIE: CORREGIR A LA IZQUIERDA, EL TOTAL A LA DERECHA ────────
      // El total va en la base del renglón "Papel" y con su rótulo: antes era
      // el subtotal impreso (el neto) sin rótulo, y con el "Papel" con
      // impuestos arriba la tarjeta mostraba dos bases (pedido 246). El
      // cálculo vive en `tarjetaDeRecepcion.js` con sus candados.
      accionAbajo={
        onDividir ? (
          // ── "DIVIDIR RENGLÓN" AL LADO DE CORREGIR ────────────────────────
          // Un surtido no tiene otra salida que dividirse: ahí va destacada,
          // con el color principal, y es lo primero que se ve.
          <span className="flex items-center gap-2 flex-wrap">
            <SunmiButton
              type="button"
              onClick={() => onCorregir?.(fila)}
              disabled={guardando}
              className={`shrink-0 ${CLASE_ACCION_CORREGIR}`}
            >
              {TEXTO_CORREGIR}
            </SunmiButton>
            <SunmiButton
              type="button"
              color={dividirDestacado ? "primary" : undefined}
              onClick={() => onDividir(fila)}
              disabled={guardando}
              data-dividir={dividirDestacado ? "destacado" : "normal"}
              className={dividirDestacado ? "shrink-0" : `shrink-0 ${CLASE_ACCION_CORREGIR}`}
            >
              {TEXTO_DIVIDIR_RENGLON}
            </SunmiButton>
          </span>
        ) : (
          <SunmiButton
            type="button"
            onClick={() => onCorregir?.(fila)}
            disabled={guardando}
            className={`shrink-0 ${CLASE_ACCION_CORREGIR}`}
          >
            {TEXTO_CORREGIR}
          </SunmiButton>
        )
      }
      alPie={
        renglones.total !== null ? (
          <span className="shrink-0 flex items-baseline gap-2">
            <span className="text-xs sunmi-text-muted shrink-0">Total</span>
            <span className="whitespace-nowrap tabular-nums text-lg2 font-semibold sunmi-text-strong">
              {formatearMoneda(renglones.total)}
            </span>
          </span>
        ) : null
      }
    />
  );
}
