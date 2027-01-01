"use client";

// LA HOJA DE CORREGIR UNA LÍNEA DE LA FACTURA.
//
// ── LA HOJA SE VE IGUAL SIEMPRE, Y ESO ES EL DISEÑO ───────────────────────
//
// Antes cambiaba de forma según el caso: el bloque de precio aparecía solo si
// el precio había cambiado, el de motivo solo si la cantidad no coincidía, y
// abajo se apilaban hasta tres botones —"Desmarcar" tapando a "Cancelar"—. Con
// 197 líneas eso es una pantalla distinta cada vez, y no se aprende ninguna.
//
// Ahora el orden es fijo —producto, cantidad, precio— y el bloque de precio
// ESTÁ SIEMPRE: con la pregunta, con lo que ya se decidió, o diciendo que el
// precio es el mismo. Un bloque que desaparece obliga a buscar; uno que dice
// "no hay nada que decidir" se lee de un vistazo y se pasa de largo.
//
// El único que sigue siendo condicional es el MOTIVO, y no por estilo: solo
// existe cuando la cantidad no coincide, y preguntar por qué difiere algo que
// no difiere no tiene respuesta posible.
//
// ── DE DÓNDE SALE CADA MEDIDA ─────────────────────────────────────────────
//
// De `components/transferencias/FichaProductoRecepcion.jsx`, que hace el mismo
// trabajo del otro lado del depósito y ya está resuelta. Se copian:
//
//   · los DOS CAMPOS AL 35 % con el hueco vacío en el medio —`w-35p` y
//     `justify-between`—, cada uno con su rótulo arriba diciendo en qué escala
//     está el número de abajo;
//   · `SunmiCampoCantidad`, la pieza del kit con − y +. Acá había un stepper
//     escrito a mano, con su propio ancho de rótulo y su propio ancho de tecla;
//   · el pie con UN botón principal ancho que dice qué pasa después.
//
// No se eligió ningún tamaño en este archivo. La separación entre bloques es
// `renglon`, el token que ya existe para separar bloques en este módulo.
//
// ── Y UN DEFECTO MEDIDO QUE EXPLICA "TODO AMONTONADO" ─────────────────────
//
// El cuerpo usaba `gap-hoja` y los bloques `pt-hoja`. **Ninguna de las dos
// clases existe**: no están en `tailwind.config.js` y no aparecen en la hoja de
// estilos que sirve producción —comprobado con `grep` sobre el CSS del
// contenedor: cero apariciones de `.gap-hoja{` y `.pt-hoja{`, contra una de
// `.gap-renglon{`—. O sea que entre los bloques no había NADA de separación, y
// no por falta de criterio: por dos nombres que no existían y que nadie podía
// ver que no existían.
//
// ── LO QUE PINTA Y LO QUE NO ──────────────────────────────────────────────
//
// La hoja no pinta ningún fondo propio: los bloques se separan con espacio y
// una línea fina. El color queda donde dibuja algo — las teclas del campo de
// cantidad, los botones, y la franja de "Entra al stock", que es un resultado y
// no un bloque. Una caja de color por bloque convierte tres secciones en tres
// cajas, y ahí hay que leer los bordes antes que el contenido.
//
// ── QUÉ GUARDA Y DÓNDE ────────────────────────────────────────────────────
//
// Cantidad, sueltas y motivo van al estado de la pantalla, que ya los persiste
// en el navegador y los escribe todos juntos al recibir. El precio es la
// excepción: se escribe en el momento con `aceptar-precio`, porque cambiar el
// costo de una línea es una decisión propia y no parte del conteo — y porque
// esa ruta ya existe y ya valida todo lo que hay que validar.
//
// Y la DECISIÓN de precio se guarda siempre, sea cual sea: la misma ruta con
// `decision: "DEJA_EL_MIO"` no escribe ningún costo y solo registra que sobre
// estos dos precios ya se contestó. Por eso una línea ya decidida no vuelve a
// mostrar las dos opciones: dice qué se decidió y ofrece cambiarlo, igual que
// el producto vinculado.

import { useEffect, useMemo, useRef, useState } from "react";
import { Pencil } from "lucide-react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiPar from "@/components/sunmi/SunmiPar";
import SunmiOpcionElegible from "@/components/sunmi/SunmiOpcionElegible";
import { preguntaDeLectura } from "@/lib/compras-proveedor/comprobante/preguntaDeLectura";
import { ROTULO_PROPUESTA_IA, propuestaParaLaPantalla } from "@/lib/compras-proveedor/comprobante/propuestaIa";
import SunmiCampoCantidad from "@/components/sunmi/SunmiCampoCantidad";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import { BuscadorProducto } from "@/components/comprobantes/PiezasConciliacion";
import AltaDesdeElPapel from "@/components/compras-proveedor/AltaDesdeElPapel";
import AltaDesdeLaLista from "@/components/proveedores/listas/AltaDesdeLaLista";
import {
  TEXTO_CREAR_DESDE_LA_LISTA,
  referenciaDelRenglonDeLaLista,
} from "@/lib/proveedores/listas/costoDelAltaDesdeLaLista";
import { TEXTO_DIVIDIR_RENGLON } from "@/components/compras-proveedor/TarjetaLineaFactura";
import PanelAlCostado from "@/components/compras-proveedor/PanelAlCostado";
import { ROTULO_IMPORTE_SIN_IMPUESTOS, textoConImpuestos } from "@/lib/compras-proveedor/importeConImpuestos";
import { numeroEscrito as limpio } from "@/lib/compras-proveedor/cantidadesEnTexto";
import { formatearMoneda, formatearKgExacto } from "@/lib/moneda";
import {
  decisionDeCostoSugerida,
  textoDeLaDiferencia,
  MARCA,
  SITUACION,
  VARIACION_POR_DEFECTO,
} from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { costoQueProponeElPapel, filaConLoContado } from "@/lib/compras-proveedor/costoConRegalo";
import { esBajaGrande } from "@/lib/compras-proveedor/comprobante/aceptarPrecio";
import { kilosDeLasPiezas, kilosQueTraeElPapel, textoDeLaLineaEntera } from "@/lib/compras-proveedor/cierreDeRecepcion";
import { soloQuedaDejarElMio } from "@/lib/compras-proveedor/lecturaDelCierre";
import { ORIGEN_VINCULO, textoParaBuscarAMano } from "@/lib/compras-proveedor/comprobante/vinculo";
import {
  faltaLaLineaDelPedido,
  ESTADO_LINEA,
  bultoDelPapelSinBultoEnLaFicha,
  cantidadEnEscalaDelPedido,
  cuantoEntroAlAbrir,
  frenoYaDecidido,
  laUnidadEsUnKilo,
  precioDeUnaUnidad,
  seDiceEnKilos,
  cantidadFueConvertida,
  costoPropioParaDecidir,
  difiereDeLoPedido,
  enUnidadesDeLaFila,
  estadoDeLinea,
  hayDiferenciaDePrecio,
  loQueNoCuadra,
  motivoSinComparacion,
  packDelRenglon,
  piezasContadasDeLaFila,
  precioDelPapelConPack,
  piezasEstimadasDeLaFactura,
  porcentajeDelPrecio,
  saltoDePrecioAceptable,
  seApartaDeLoNormal,
  subeMasQueLoPlausible,
  TEXTO_ELEGI_EL_PRECIO,
  textoSiAceptaElSalto,
  textoSiNoAceptaElSalto,
  unidadesFisicasEsperadas,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
// LA ESCALA SALE DE LA MISMA FUNCIÓN QUE USA LA TARJETA, no de una parecida.
import {
  esBultoDeUno,
  esPackIntermedio,
  notaDelRegalo,
  quedoEnBultos,
  renglonesDeLaTarjeta,
  textoDelRegalo,
  textoDelBonificado,
  textoDelCostoQueQueda,
  textoDelDescuentoAplicado,
  textoDeLoFacturado,
  textoDeLoPedido,
  textoDeLosPapeles,
  textoDelCostoDeVariosPapeles,
  unidadDeComparacion,
  unidadDeUnaUnidad,
} from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import {
  laCantidadCuadraDeLaFila,
  laCantidadQueCierraConElPapel,
  textoDeLaEscalaQueNoCuadra,
} from "@/lib/compras-proveedor/laCantidadCuadraConElPrecio";
import { contenidoDelBulto, textoDelContenido } from "@/lib/compras-proveedor/contenidoDelBulto";
import { lecturaElegida } from "@/lib/compras-proveedor/comprobante/unidadPorPrecio";
import {
  MOTIVO_DIFERENCIA,
  direccionDeDiferencia,
  motivoExigeDetalle,
  motivosParaDireccion,
} from "@/lib/stock/motivosDeDiferencia";
import {
  DECISION_DE_PRECIO,
  decisionVigente,
  textoDeDecision,
} from "@/lib/compras-proveedor/decisionDePrecio";

/** Los MISMOS motivos que la recepción de una transferencia, con sus valores
 *  canónicos: un reporte por motivo no puede ver dos vocabularios.
 *
 *  Los valores, y cuáles van si llegó de menos o de más, salen de
 *  `lib/stock/motivosDeDiferencia.js`; lo único propio de compras es el texto
 *  corto de los botones. */
export const TEXTO_BOTON_MOTIVO = Object.freeze({
  [MOTIVO_DIFERENCIA.FALTANTE]: "Faltante",
  [MOTIVO_DIFERENCIA.PRODUCTO_DANADO]: "Dañado",
  [MOTIVO_DIFERENCIA.SOBRANTE]: "Sobrante",
  [MOTIVO_DIFERENCIA.OTRO]: "Otro",
});

/**
 * ¿LA CANTIDAD IMPRESA SON KILOS? El fiambre que se factura pesado (Das), y lo
 * que solo se recibe en kilos cuando el papel cobra el kilo. Con una columna de
 * kilos aparte, la cantidad son piezas.
 */
const laCantidadSonKilos = (fila) =>
  fila?.cantidadEnKilos === true || (fila?.recibeEnKilos === true && Number(fila.peso) > 0 && Number(fila.peso) === Number(fila.cantidad));

/**
 * El precio que sale de lo puesto: importe ÷ cantidad. Se muestra, no se
 * escribe.
 *
 * ── SI EL PAPEL TRAE PACK DE N, ES EL PRECIO DEL PACK (2026-11-07) ──────
 *
 * Colombres, "7UP LATA X 6", 8 × $ 5.900: decía "Precio de la unidad:
 * $5.900,00", y $ 5.900 es el pack de 6. La regla de 8da36311 —nunca "unidad" a
 * un precio de pack— no había llegado acá. Con pack (`packDelRenglon`): "Precio
 * del pack de 6: $5.900,00 · la unidad $983,33". Sin pack, como siempre.
 */
export function precioDeLaUnidad(cantidad, importe, pack = null, enKilos = false) {
  const c = Number(cantidad);
  const i = Number(importe);
  const hay = cantidad !== "" && importe !== "" && c > 0 && i >= 0;
  if (Number.isInteger(pack) && pack > 1) {
    return hay
      ? `Precio del pack de ${pack}: ${formatearMoneda(i / c)} · la unidad ${formatearMoneda(i / c / pack)}`
      : `Precio del pack de ${pack}: —`;
  }
  return `Precio ${enKilos ? "del kilo" : "de la unidad"}: ${hay ? formatearMoneda(i / c) : "—"}`;
}

const TEXTO_PONE_CUANTO_ENTRO = "Poné cuánto entró. Si no llegó nada, poné 0.";
const TEXTO_ELEGI_EL_MOTIVO = "Elegí por qué la cantidad no coincide.";
const TEXTO_CONTA_QUE_PASO = "Contá qué pasó.";

/**
 * EN QUÉ PARTE DE LA HOJA SE DIBUJA CADA AVISO. Un aviso es `{ bloque, texto }`:
 * sale donde está lo que pide, y la hoja se desplaza hasta ahí. Al pie quedan
 * los que no son de un bloque —no se pudo guardar—.
 */
const BLOQUE = Object.freeze({ CANTIDAD: "CANTIDAD", MOTIVO: "MOTIVO", PRECIO: "PRECIO", PIE: "PIE" });

/**
 * UN BLOQUE DE LA HOJA: línea fina arriba, título, y su contenido.
 *
 * Los tres se dibujan con esta misma pieza para que se vean iguales. Escritos a
 * mano uno por uno, el día que uno cambie de separación los otros dos se
 * quedan — que es exactamente cómo la hoja llegó a verse distinta en cada caso.
 *
 * `accion` es la ranura de la derecha del título, para el "Cambiar" del precio
 * ya decidido. Vacía no reserva espacio.
 */
function Bloque({ titulo, accion = null, children }) {
  return (
    <section className="border-t sunmi-divider pt-renglon flex flex-col gap-renglon">
      <div className="flex items-center justify-between gap-renglon">
        <span className="text-sm3 font-medium sunmi-text-strong">{titulo}</span>
        {accion}
      </div>
      {children}
    </section>
  );
}

/**
 * LOS DOS PRECIOS DEL RENGLÓN, COMO LOS MIRA LA REGLA. Los dos ya vienen en la
 * unidad del depósito, que es como los compara la tarjeta: acá no se convierte
 * nada, convertir sería el segundo criterio de escala de siempre.
 */
function loQueSeCompara(fila, variacionNormalPct) {
  return {
    sugerida: decisionDeCostoSugerida({
      papel: costoQueProponeElPapel(fila),
      tuyo: costoPropioParaDecidir(fila),
      variacionPct: variacionNormalPct,
      factorPack: fila?.factorPack,
    }),
    saltoAceptable: saltoDePrecioAceptable(fila),
    deUnaUnidad: precioDeUnaUnidad(fila),
  };
}

/**
 * QUÉ OPCIÓN DE PRECIO VIENE MARCADA AL ABRIR: `true` aceptar, `false` dejar,
 * `null` ninguna.
 *
 * Lo ya decidido manda. Si no, el más alto de los dos precios (Emanuel,
 * 2026-10-29): en el salto de precio, los de UNA unidad —los mismos que dicen
 * las dos opciones—; si no, los de la regla del proveedor, que deja `null` solo
 * cuando la diferencia es el factor del bulto.
 *
 * ── NINGUNA REGLA FUERZA "DEJAR" (Emanuel, 2026-11-27, Hellmanns 250G) ───
 *
 * Arrancaba con "si aceptar está bloqueado, dejar": una baja de más del 15 %
 * contra el CATÁLOGO marcaba "Dejar el que tenía" y escondía "Aceptar", aunque
 * contra el costo que la hoja muestra el papel fuera MÁS CARO —$1.516,29
 * contra $1.290,94—. Quien tocaba "Revisado" guardaba "Dejás tu precio" sin
 * haberlo elegido, y no había forma de subirlo. Una diferencia grande es una
 * alerta, no un bloqueo: viene marcado el más alto y las dos se pueden tomar.
 */
export function opcionAlAbrir({ fila, sugerida, saltoAceptable, deUnaUnidad }) {
  const decidida = decisionVigente(fila);
  if (decidida) return decidida.decision === DECISION_DE_PRECIO.ACEPTA_FACTURA;
  // La única opción que se ofrece deshace lo aceptado: se toca, no viene marcada.
  if (soloQuedaDejarElMio(fila)) return null;
  // Una suba de más del 35 % no viene marcada: Emanuel tiene que tocar una
  // (2026-11-05, el sachet de Super Mario sin UxB, 40 veces el ERP).
  if (saltoAceptable && deUnaUnidad) return subeMasQueLoPlausible(deUnaUnidad) ? null : deUnaUnidad.papel > deUnaUnidad.erp;
  if (sugerida?.marcado === MARCA.ACEPTA) return true;
  if (sugerida?.marcado === MARCA.DEJA) return false;
  return null;
}

/** Una de las dos opciones de precio. Excluyentes, la elegida con borde 2. */
function OpcionDePrecio({ elegida, titulo, detalle, onElegir }) {
  return (
    <SunmiButton
      color="ghost"
      type="button"
      aria-pressed={elegida}
      onClick={onElegir}
      className={`w-full min-h-0 flex-col items-start text-left rounded-lg px-filtro py-renglon gap-0.5 ${
        elegida ? "border-2 sunmi-border-accent" : "border sunmi-divider"
      }`}
    >
      <span className="text-sm3 font-medium sunmi-text-strong">{titulo}</span>
      <span className="text-sm3 sunmi-text-muted">{detalle}</span>
    </SunmiButton>
  );
}

/**
 * ELEGIR QUÉ PRODUCTO ES, CUANDO LA LÍNEA NO ESTÁ VINCULADA.
 *
 * ── EL ORDEN DE LOS CANDIDATOS NO SE DECIDE ACÁ ───────────────────────────
 *
 * Llegan rankeados por el motor: primero lo que está en el pedido, después el
 * universo del proveedor, al final el ERP entero. Esta pieza no reordena nada
 * — si ordenara, habría dos criterios de qué es "el más probable" y un día
 * dirían distinto.
 *
 * ── Y SIEMPRE HAY SALIDA A MANO ───────────────────────────────────────────
 *
 * El motor puede no tener ningún candidato, o tenerlos todos mal. `Buscar` abre
 * el buscador del catálogo, que es la misma pieza que usa la conciliación de
 * escritorio: no se escribe un segundo buscador.
 */
function ElegirProducto({ fila, onVincular, onCerrar, guardando, proveedorId, proveedorNombre, puedeCrearProducto }) {
  // ── Y SI NO EXISTE, SE CREA SIN IRSE DE LA RECEPCIÓN ───────────────────
  //
  // Myf #383: "HELLMANNS MAY LIVIANA DP 24X237G" no estaba en el catálogo y
  // había que irse de la recepción. "Crear producto" abre el alta de siempre
  // precargada con el papel (`AltaDesdeElPapel`); el producto nuevo se vincula
  // por `elegir`, el mismo camino que escribe el alias del proveedor.
  const [creando, setCreando] = useState(false);
  // ── Y SI LA LISTA DEL PROVEEDOR LO CONOCE, SE CREA CON SUS DATOS ───────
  //
  // Arcor, 2026-11-17: el renglón de la lista guardada que tiene el código del
  // papel y no tiene producto (`listaGuardada.js`). El alta es la de Listas,
  // `AltaDesdeLaLista`, tal cual: nombre, código, bulto y costo de la lista.
  // El producto nuevo se vincula por `elegir`, que guarda el código del
  // proveedor para la próxima boleta y la próxima lista.
  const delaLista = puedeCrearProducto ? fila?.filaDeLaLista ?? null : null;
  const [creandoDesdeLaLista, setCreandoDesdeLaLista] = useState(false);
  // ── SIN NINGÚN CANDIDATO, SE ABRE DIRECTO EL BUSCADOR ──────────────────
  //
  // Si la cascada no encontró nada en ningún escalón, una hoja con un solo
  // botón "Buscar" es un toque de más. Se abre buscando, con las palabras
  // significativas del papel ya escritas.
  // Con una propuesta de la IA que cierra hay algo que ofrecer: no se abre buscando.
  const hayPropuestaIa =
    propuestaParaLaPantalla({
      guardada: fila?.propuestaIa,
      fila,
      ficha: fila?.propuestaIa?.ficha,
      variacionNormalPct: fila?.variacionNormalPct,
    }) !== null;
  // Con el renglón de la lista también hay algo que ofrecer.
  const sinCandidatos =
    fila?.origen === ORIGEN_VINCULO.SIN_CANDIDATOS &&
    !(fila?.candidatos ?? []).length &&
    !hayPropuestaIa &&
    !delaLista;
  const [buscando, setBuscando] = useState(sinCandidatos);
  const [error, setError] = useState("");
  // ── LOS CANDIDATOS DE AFUERA DEL UNIVERSO NO SE OFRECEN SOLOS ──────────
  //
  // La cascada busca en tres lugares y devuelve el primero que encuentra: el
  // pedido, lo que se le compra al proveedor, y el ERP entero. Ese tercer
  // escalón es una red para no quedarse sin nada, pero ofrecido como si fuera
  // igual que los otros dos convierte "no hay ninguno de este proveedor" en una
  // lista de productos ajenos con el botón puesto al lado.
  //
  // Medido con la factura de Paty: su universo son 26 productos y el catálogo
  // 2.711. Los candidatos que se veían salían de los 2.711.
  //
  // No se pierden: se llega a ellos por "Buscar en todo el catálogo", que es
  // explícito y dice dónde está buscando.
  const deTodoElErp = fila?.origen === ORIGEN_VINCULO.ERP_COMPLETO;
  // ── LA PROPUESTA DE LA IA, PRIMERA (Emanuel, 2026-11-07) ───────────────
  //
  // Solo si cerró con los números, vueltos a verificar con los de hoy
  // (`propuestaParaLaPantalla`). No vincula: se elige con un toque, por el
  // mismo `elegir` que cualquier otro, y eso guarda el vínculo confirmado.
  const propuesta = propuestaParaLaPantalla({
    guardada: fila?.propuestaIa,
    fila,
    ficha: fila?.propuestaIa?.ficha,
    variacionNormalPct: fila?.variacionNormalPct,
  });
  const candidatos = (deTodoElErp ? [] : fila?.candidatos ?? []).filter(
    (c) => Number(c.productoBaseId) !== Number(propuesta?.productoBaseId)
  );

  // `extra`: lo que preguntó el alta —`{ precioEs }`—, que el vínculo recuerda.
  const elegir = async (productoBaseId, extra) => {
    setError("");
    const r = await onVincular?.(fila, productoBaseId, extra);
    if (r && r.ok === false) setError(r.error || "No se pudo vincular.");
  };

  return (
    <div className="flex flex-col gap-renglon">
      <span className="text-sm3 font-medium sunmi-text-strong">Qué producto es</span>
      <span className="text-sm3 sunmi-text-muted break-words">
        El papel dice “{fila?.textoCrudo || "—"}”.
      </span>

      {buscando ? (
        <BuscadorProducto
          proveedorId={proveedorId}
          proveedorNombre={proveedorNombre}
          textoInicial={textoParaBuscarAMano(fila?.textoCrudo)}
          onElegir={(p) => elegir(p.baseId ?? p.productoBaseId ?? p.id)}
          onCancelar={() => setBuscando(false)}
          onCrearProducto={puedeCrearProducto ? () => setCreando(true) : null}
        />
      ) : (
        <>
          {propuesta && (
            <SunmiButton
              color="slate"
              type="button"
              disabled={guardando}
              onClick={() => elegir(propuesta.productoBaseId)}
              aria-label={`${ROTULO_PROPUESTA_IA}: ${propuesta.nombre}`}
              className="w-full min-h-toque justify-start text-left text-sm3"
            >
              <SunmiPar arriba={`${ROTULO_PROPUESTA_IA} · ${propuesta.nombre}`} abajo={propuesta.cuenta} />
            </SunmiButton>
          )}

          {delaLista && (
            <SunmiButton
              color="slate"
              type="button"
              disabled={guardando}
              onClick={() => setCreandoDesdeLaLista(true)}
              aria-label={`${TEXTO_CREAR_DESDE_LA_LISTA}: ${fila?.textoCrudo ?? ""}`}
              className="w-full min-h-toque justify-start text-left text-sm3"
            >
              <SunmiPar
                // El nombre es SIEMPRE el del papel (Dab 2530, 2026-11-18): de la
                // lista salen el pack, el precio y el código. Si la lista dice
                // otra variante, abajo queda como referencia.
                arriba={`${TEXTO_CREAR_DESDE_LA_LISTA} · ${fila?.textoCrudo ?? ""}`}
                abajo={referenciaDelRenglonDeLaLista(delaLista.fila, delaLista.varianteDeLaLista)}
              />
            </SunmiButton>
          )}

          {candidatos.length === 0 && !propuesta && (
            <span className="text-sm3 sunmi-text-muted">
              {deTodoElErp
                ? `No hay ninguno parecido entre lo que se le compra a ${
                    proveedorNombre || "este proveedor"
                  }. Buscalo a mano, y si es la primera vez que lo trae, usá "todo el catálogo".`
                : "El motor no encontró ninguno parecido. Buscalo a mano."}
            </span>
          )}

          {candidatos.map((c) => (
            <SunmiButton
              key={c.productoBaseId}
              color="slate"
              type="button"
              disabled={guardando}
              onClick={() => elegir(c.productoBaseId)}
              className="w-full min-h-toque justify-start text-left text-sm3"
            >
              {c.nombre}
            </SunmiButton>
          ))}

          <SunmiButton
            color="ghost"
            type="button"
            onClick={() => setBuscando(true)}
            className="w-full min-h-toque justify-center text-sm3 sunmi-text-accent"
          >
            {candidatos.length > 0 ? "Buscar otro…" : "Buscar"}
          </SunmiButton>
        </>
      )}

      {error && <span className="text-sm3 sunmi-text-danger">{error}</span>}

      {creando && (
        <AltaDesdeElPapel
          fila={fila}
          proveedorId={proveedorId}
          onCancelar={() => setCreando(false)}
          onCreado={async (producto, extra) => {
            // El producto ya existe: el alta se cierra pase lo que pase con el
            // vínculo, y si el vínculo falla lo dice esta hoja.
            setCreando(false);
            await elegir(producto.id, extra);
          }}
        />
      )}

      {creandoDesdeLaLista && delaLista && (
        <AltaDesdeLaLista
          fila={delaLista.fila}
          nombre={fila?.textoCrudo ?? null}
          proveedorId={proveedorId}
          cuentaDeLaLista={delaLista.cuentaDeLaLista}
          onCancelar={() => setCreandoDesdeLaLista(false)}
          onCreado={async (producto, extra) => {
            // Igual que el alta desde el papel: el producto ya existe, el alta
            // se cierra y si el vínculo falla lo dice esta hoja.
            setCreandoDesdeLaLista(false);
            await elegir(producto.id, { ...extra, filaListaId: delaLista.fila?.id ?? null });
          }}
        />
      )}

      <SunmiButton
        color="slate"
        type="button"
        onClick={onCerrar}
        className="w-full min-h-toque justify-center text-sm3"
      >
        Cancelar
      </SunmiButton>
    </div>
  );
}

export const TEXTO_GUARDAR_EL_PAPEL = "Guardar lo que dice el papel";

const SIN_CONTAR = { cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null };

/**
 * La fila con la que arrancan los campos: la del papel con lo que la pantalla
 * lleva contado, o limpia si no es un conteo. La de sin factura ya viene armada
 * con eso, y en la que «No vino» no hay nada que contar.
 */
const conLoContado = (fila, loContado) => {
  if (!loContado || !fila || fila.sinPapel === true || fila.noVino === true) return fila;
  const contado = loContado(fila);
  return { ...fila, ...SIN_CONTAR, ...contado, revisada: contado !== null };
};

export default function HojaCorregirLinea({
  // El pedido nació de esta factura: no hubo pedido contra el cual comparar,
  // así que la frase de "Pediste X · la factura dice Y" no se dibuja.
  sinPedidoPrevio = false,
  // A quién se le compra: define en qué universo se buscan los productos.
  proveedorId = null,
  proveedorNombre = null,
  fila,
  abierta,
  onCerrar,
  onGuardar,
  /** Guarda lo elegido en "¿En qué viene?": `(fila, opcion)` → `{ ok, error? }`. */
  onElegirLectura,
  onAceptarPrecio,
  /** Guarda "dejo el mío" para que no se vuelva a preguntar. No escribe costo. */
  onDejarMiPrecio,
  /** Vincula la línea a un producto. Devuelve `{ ok, error? }`. */
  onVincular,
  /**
   * Agrega al pedido el producto vinculado que vino en el papel sin estar
   * pedido: `(fila, { unidades, precioPorUnidad })` → `{ ok, pedidoDetalleId, error? }`.
   */
  onAgregarAlPedido,
  /** Devuelve la línea a pendiente. Solo se ofrece si ya está revisada. */
  onDesmarcar,
  revisada = false,
  guardando = false,
  /** Cuánto se le mueve el precio a ESTE proveedor sin que sea raro, en %. */
  variacionNormalPct = VARIACION_POR_DEFECTO,
  /**
   * ── EL LÁPIZ A EDITAR PRODUCTO ─────────────────────────────────────────
   *
   * Solo sin papel. Sin factura no hay precio contra el cual decidir, así que
   * el costo que está mal no se corrige en esta hoja: se corrige en el
   * PRODUCTO, que es el único lugar donde se cambia un costo del catálogo
   * —ninguna ruta de pedido lo escribe desde `ed52991`—, y se vuelve acá.
   *
   * Null cuando quien recibe no tiene permiso de editar productos: el botón no
   * aparece, en vez de aparecer y rebotar.
   */
  onEditarProducto = null,
  /**
   * ── CUANDO EL PAPEL NO CIERRA: LO QUE DICE ESTE RENGLÓN, A MANO ────────
   *
   * Secco #256. Recibe `{ comprobanteId, orden, cantidad, netoUnitario,
   * subtotal }` y devuelve `{ ok, cierra?, error? }`. El servidor guarda, deja
   * registrado quién puso qué, y vuelve a hacer la cuenta del papel.
   */
  onCorregirPapel = null,
  /**
   * «No vino» y su deshacer: `(fila, noVino)`. Saca el producto del papel —ni
   * stock ni costo— por la misma ruta que lo corregido, que lo registra.
   */
  onNoVino = null,
  /** (fila) después de "Guardar lo que dice el papel": la hoja sigue abierta y
   *  quien la dibuja le pasa el renglón como quedó. */
  onPapelGuardado = null,
  /**
   * Si quien recibe tiene el permiso de crear productos: con él, la búsqueda en
   * todo el catálogo ofrece "Crear producto". El servidor lo revalida igual.
   */
  puedeCrearProducto = false,
  /**
   * Quitar el producto de la línea: `(fila)` → `{ ok, error? }`. La deja sin
   * producto y da de baja el par del proveedor que la vinculaba. Null y no hay
   * botón.
   */
  onQuitarProducto = null,
  /**
   * `(fila)` → la línea del pedido con todos sus renglones, o null si viene en
   * uno solo. El pago y el regalo del mismo producto se cuentan juntos.
   */
  lineaEntera = null,
  /**
   * `(fila)` → lo que la pantalla lleva contado de esa línea, o null si nadie la
   * contó (`loContadoDeLaLinea`). La fila es la de la última conciliación, que
   * guardar acá no vuelve a pedir: sin esto, al reabrir faltaba lo contado.
   */
  loContado = null,
  /** "Dividir renglón", debajo del producto: `(fila)`. Solo en la computadora; en el celular está en la tarjeta. */
  onDividir = null,
  /**
   * ── LA MISMA HOJA, EN UNA TARJETA AL COSTADO (2026-12-30) ──────────────
   *
   * Desde 1280 px va al lado de la lista en vez de taparla. Es esta misma: los
   * mismos campos, las mismas reglas y el mismo botón; cambia el marco.
   * `{ contexto, aviso }`: "Producto 5 de 20" y lo que va arriba de todo.
   */
  alCostado = null,
  /** Ref donde la hoja deja si hay algo escrito sin guardar. */
  sinGuardar = null,
  /** (guardando): empezó y terminó de guardar. "Revisado y seguir" son varios pedidos. */
  alGuardar = null,
  /**
   * Ref con la fila que llega, cuando es la misma que estaba, puesta al día: no
   * se pierde el error a la vista ni se cierra lo que se abrió con "Cambiar".
   */
  conservar = null,
}) {
  // La fila la armó `filaSinPapel`: es una línea del pedido que llegó sin
  // factura. Lo que habla del papel —lo que dice, el vínculo, la decisión de
  // precio— no tiene de qué hablar.
  const sinPapel = fila?.sinPapel === true;
  // ── LA ESCALA SALE DEL MISMO LUGAR QUE LA DE LA TARJETA ───────────────
  //
  // Acá se preguntaba por `unidadPedido` y la tarjeta pregunta por
  // `quedoEnBultos`, que mira el veredicto de la factura —el que convirtió el
  // número—. Sobre una línea donde los dos no coinciden, la hoja contradecía a
  // la tarjeta que la abrió.
  //
  // Pasó con la Hamburguesa Paty del pedido 242: la tarjeta decía "3 PACK x30 ·
  // el papel dice 90 u" y la hoja decía "Unidades 3 · Entra al stock 3
  // unidades". Tres hamburguesas en vez de noventa. Medido sobre los pedidos
  // abiertos, es el único renglón en esa situación de los once que hay.
  const vaPorPack = quedoEnBultos(fila) && Number(fila?.factorPack) > 1;
  // ── O EL BULTO DEL PAPEL, SI LA FICHA NO TIENE (2026-11-09) ───────────
  //
  // Cheddar Feta Tonadita: ficha por unidad, el papel "3 bultos de 18". El
  // casillero cuenta esos bultos —3— y abajo dice que entran 54 unidades; la
  // línea del pedido, que va por unidad, sigue guardando las 54.
  //
  // Con la línea en varios renglones se cuenta la suma: si no completa esos
  // bultos, el casillero va por unidad (ver `laLineaEntera`).
  const entera = lineaEntera?.(fila) ?? null;
  const suBultoDelPapel = bultoDelPapelSinBultoEnLaFicha(fila);
  const bultoDelPapel = entera?.unidades % suBultoDelPapel > 0 ? null : suBultoDelPapel;
  const factorDelCasillero = vaPorPack ? Number(fila?.factorPack) || 1 : bultoDelPapel ?? 1;

  const [bultos, setBultos] = useState("");
  const [sueltas, setSueltas] = useState("");
  // ── LOS KILOS, PARA LOS PRODUCTOS QUE EL DEPÓSITO CUENTA POR PESO ──────
  //
  // El papel de Paty los trae impresos —el salamín picado son 3 piezas y 2,100
  // kg— y la hoja no los pedía ni los mostraba: ofrecía "3 unidades" y el
  // cierre terminaba calculando 3 × el peso de referencia, 1,65 kg, en vez de
  // los 2,100 que el proveedor facturó.
  //
  // `null` es que nadie los escribió: el casillero muestra los que salen del
  // papel (`kilosSinPesar`) y no se guardan como cargados por una persona.
  const [kilosEscritos, setKilosEscritos] = useState(null);

  // ── ¿ESTE PRODUCTO ENTRA AL STOCK EN KILOS? ───────────────────────────
  //
  // Lo dice el DEPÓSITO, con el mismo predicado que usan la tarjeta y el costo.
  // El salamín picado y el danbo van por peso; las papas, por pieza, aunque el
  // papel imprima su peso.
  const entraEnKilos = fila?.porKilo === true;
  // ── LO QUE SOLO SE RECIBE EN KILOS (2026-12-15) ───────────────────────
  //
  // Por kilo, sin peso por pieza ni factor (`seRecibeEnKilos`): no hay piezas
  // que contar, así que el casillero de la cantidad SON los kilos, con
  // decimales, y no hay un segundo campo de kilos. Lo que entra es lo mismo
  // que entraba —un "bulto" era 1 kg—; deja de exigirse entero (la #1074).
  const cantidadEnKilos = fila?.recibeEnKilos === true;

  // Las PIEZAS contadas, siempre. Es lo que se coteja contra el pedido, y no
  // cambia porque el stock de este producto se lleve en kilos.
  const unidadesContadas = useMemo(() => {
    const b = Number(bultos) || 0;
    const s = Number(sueltas) || 0;
    // Bultos a unidades con la pieza única (tanda 13): el factor de la fila, o
    // el bulto del papel cuando la ficha no tiene.
    return enUnidadesDeLaFila(b, factorDelCasillero) + s;
  }, [bultos, sueltas, factorDelCasillero]);

  // ── EL CAMPO ABRE EN LA ESCALA DEL PEDIDO ──────────────────────────────
  //
  // Abría en `fila.cantidad`, que es lo CRUDO del papel: con la planilla de
  // Mauro eso son 80 unidades, así que el campo de Bultos decía 80 y la barra
  // de abajo calculaba 800 al stock. Un factor de diez en lo que entra.
  //
  // Se usa el MISMO número convertido que muestra la tarjeta —no se recalcula
  // acá—, que sale de la lectura que `deducirUnidad` ya eligió.
  const cantidadDeLaFactura = cantidadEnEscalaDelPedido(fila);
  // Lo que la factura ofrece, en unidades físicas: con lo que se mira si la
  // cantidad cuadra con el precio del papel (ver `escalaOfrecida`).
  const ofrecidasDeLaFactura = enUnidadesDeLaFila(
    Number(cantidadDeLaFactura) || 0,
    vaPorPack ? Number(fila?.factorPack) || 1 : 1
  );
  // ── SI OTRA LECTURA ES LA ÚNICA QUE CIERRA, ÉSA VIENE CARGADA ──────────
  //
  // Globo Rojo, BICARBONATO (2026-11-15): la factura decía 2, el papel 200 a
  // $265,33 por $53.065,60, y el campo venía con 2 debajo del aviso que ya
  // decía "Tendrían que ser 200". La regla está en
  // `laCantidadQueCierraConElPapel`; si ninguna o varias cierran, es null y la
  // hoja sigue como hasta hoy. Con el bulto del papel en el casillero, solo si
  // completa bultos enteros: el casillero no escribe medio bulto.
  const unidadesQueCierran = useMemo(() => {
    const cierra = laCantidadQueCierraConElPapel({ fila, ofrecidas: ofrecidasDeLaFactura });
    if (cierra === null || (bultoDelPapel && cierra % bultoDelPapel !== 0)) return null;
    return cierra;
  }, [fila, ofrecidasDeLaFactura, bultoDelPapel]);
  // Lo que el papel cobra por UNA unidad: su importe por las unidades que la
  // hoja le lee —las mismas que viene cargando "Cuánto entró"—. Es el precio de
  // la línea que se agrega al pedido cuando el producto no estaba (2026-11-15).
  const unidadesDelPapel = unidadesQueCierran ?? ofrecidasDeLaFactura;
  const importeDelRenglon = Number(fila?.importeDelPapel ?? fila?.subtotal);
  const precioPorUnidadDelPapel =
    unidadesDelPapel > 0 && Number.isFinite(importeDelRenglon) ? importeDelRenglon / unidadesDelPapel : null;

  // Con la línea en varios renglones: la suma, con la lectura de éste que cierra.
  const unidadesDeLaLinea =
    entera?.unidades == null ? null : entera.unidades + (unidadesQueCierran === null ? 0 : unidadesQueCierran - ofrecidasDeLaFactura);

  // ── LOS KILOS QUE NADIE ESCRIBIÓ (2026-12-31) ─────────────────────────
  //
  // Los del papel, y con otras piezas contadas, en proporción: 8 de 10 con 41 kg
  // son 32,8. Es la misma cuenta del cierre (`kilosDeLasPiezas`). Hasta hoy el
  // casillero quedaba en 41 y entraban los 41.
  const piezas = bultos === "" ? null : unidadesContadas;
  const kilosDelPapel = entraEnKilos ? (entera ? entera.kilos : kilosQueTraeElPapel([fila])) : null;
  const kilosSinPesar =
    entraEnKilos && !cantidadEnKilos
      ? kilosDeLasPiezas({
          // Donde el papel no dice piezas, sus kilos quedan hasta que se pesen.
          piezas: fila.cantidadEnKilos === true && piezas > 0 ? null : piezas,
          piezasDelPapel: fila.cantidadEnKilos === true ? null : unidadesDeLaLinea ?? (fila.unidad?.requiereDecision === true ? null : unidadesDelPapel),
          kilosDelPapel,
        })
      : null;
  const kilos = kilosEscritos ?? (kilosSinPesar === null ? "" : String(kilosSinPesar));
  const kilosSonEstimados = kilosEscritos === null && kilosSinPesar > 0 && kilosSinPesar !== kilosDelPapel;
  // Donde el papel factura los kilos y no dice piezas no hay con qué hacer esa
  // cuenta: si llegaron otras que las esperadas, se piden los kilos.
  const hayQuePesar =
    entraEnKilos && fila.cantidadEnKilos === true && (kilosEscritos ?? "") === "" && piezas > 0 && piezas !== Math.round(unidadesFisicasEsperadas(fila));

  // Y lo que entra al stock: kilos si el depósito lo cuenta por peso, y las
  // piezas si no. Son dos preguntas distintas sobre el mismo renglón. Lo que no
  // se pesó se estima con lo contado, igual que el cierre; sin piezas, nada.
  const entraAlStock = useMemo(() => {
    if (!entraEnKilos || cantidadEnKilos) return unidadesContadas;
    if (bultos !== "" && unidadesContadas === 0) return 0;
    if (kilos !== "") return Number(kilos) || 0;
    return kilosSinPesar ?? Math.round(unidadesContadas * (Number(fila?.pesoParaEstimar) || 0) * 1000) / 1000;
  }, [entraEnKilos, cantidadEnKilos, bultos, kilos, kilosSinPesar, unidadesContadas, fila?.pesoParaEstimar]);

  // ── EL COSTO CON REGALO SIGUE A LO QUE SE CUENTA (2026-12-31) ──────────
  //
  // Divide solo el regalo que entró. `filaDelPrecio` es la fila con el costo que
  // le toca a los casilleros de ahora, y de ella sale todo lo que esta hoja dice
  // del precio; `loContadoAca` viaja con la decisión, para que el servidor
  // escriba el mismo costo que se está viendo. Sin regalo, es la fila tal cual.
  const loContadoAca = {
    unidades: bultos === "" ? null : unidadesContadas,
    kilos: entraEnKilos && (cantidadEnKilos ? bultos : kilos) !== "" ? entraAlStock : null,
  };
  const loQueDivide = fila?.costoConRegalo?.enKilos ? loContadoAca.kilos : loContadoAca.unidades;
  const filaDelPrecio = useMemo(() => filaConLoContado(fila, loQueDivide), [fila, loQueDivide]);

  // La diferencia de siempre —papel contra línea del pedido— o la del catálogo
  // que se movió después del pedido. En la segunda, "tu precio" es el costo
  // maestro de hoy, que es contra el que compara el cierre.
  const cambio = hayDiferenciaDePrecio(filaDelPrecio);
  const tuPrecio = costoPropioParaDecidir(filaDelPrecio);
  const porcentaje = porcentajeDelPrecio(filaDelPrecio);
  // Lo que ya se contestó sobre estos dos precios. Lo contestado cuando eran
  // otros no se muestra (Emanuel, 2026-11-06): se pregunta de nuevo.
  const yaDecidido = decisionVigente(filaDelPrecio);
  // ── LO QUE NO SE PUEDE COMPARAR NO SE PREGUNTA ─────────────────────────
  //
  // Si falta uno de los dos precios no hay nada que decidir, y la hoja lo dice
  // en vez de ofrecer dos opciones que el servidor va a rechazar. Es la misma
  // función que usa la ruta, así que no pueden contestar distinto: eso es lo
  // que producía una comparación hecha arriba y un "no hay con qué comparar" en
  // rojo abajo.
  const sinComparacion = motivoSinComparacion(filaDelPrecio);
  // ── EL FRENO CON "DEJO MI PRECIO" YA DECIDIDO ──────────────────────────
  //
  // Emanuel, 2026-10-26 (Pablo #337): si ya se decidió dejar el precio propio,
  // el freno no es algo a resolver: no se escribe costo, entra el stock y
  // listo. Se dice como decidido, con el precio de una unidad —la misma unidad
  // que el "Precio de la unidad" del papel, de arriba—.
  const yaDecidioElFreno = frenoYaDecidido(filaDelPrecio);
  // Se aceptó un costo que no va a entrar y no hay precio que preguntar: sin
  // esta salida la recepción no se podría cerrar (2026-12-31).
  const soloDejar = soloQuedaDejarElMio(filaDelPrecio);
  // Las tres cosas que deciden qué opción viene marcada.
  const compara = loQueSeCompara(filaDelPrecio, variacionNormalPct);
  const { sugerida, saltoAceptable, deUnaUnidad } = compara;
  // En qué unidad van los dos precios cuando se muestran juntos: dicho al lado.
  const unidadDelPrecio = unidadDeComparacion(fila);
  // ── UN SALTO DE PRECIO GRANDE SE PUEDE ACEPTAR (Emanuel, 2026-10-29) ───
  //
  // PICNIC 38g: $375,35 contra $246,00, y el aumento era real. Antes la hoja
  // decía "tu costo no se toca" y no había forma de tomarlo. Ahora se ofrecen
  // las mismas dos opciones que en el caso normal, con el aviso arriba.
  //
  // ── Y NADA LAS SACA (Emanuel, 2026-11-27, Hellmanns 250G) ─────────────
  //
  // Ni una baja grande contra el catálogo (la "sospecha de mala lectura") ni un
  // "dejo mi precio" guardado antes sobre otros números: las dos cosas
  // escondían las opciones sin dejar un «Cambiar», y el costo no se podía
  // subir ni bajar desde la recepción. Subir o bajar al recibir nunca queda
  // bloqueado; la diferencia grande se avisa con el tono y el porcentaje.
  //
  // Un salto de precio: se muestran los dos precios de una unidad con el
  // porcentaje, no la frase.
  const esSaltoDePrecio = saltoAceptable && deUnaUnidad !== null;

  // Solo la de ESCALA lleva frase: una diferencia de precio fuera de la
  // variación se alerta en la tarjeta y con el porcentaje, sin advertencia
  // escrita (Emanuel, 2026-10-29).
  const avisoDeLaDiferencia =
    sugerida.situacion === SITUACION.ESCALA
      ? textoDeLaDiferencia(sugerida, {
          proveedor: proveedorNombre || "Este proveedor",
          moneda: formatearMoneda,
          papel: costoQueProponeElPapel(filaDelPrecio),
          tuyo: tuPrecio,
        })
      : null;
  // El renglón ERP de la tarjeta, con su porcentaje: la hoja lo muestra con la
  // misma pieza y los mismos números.
  const erpDeLaTarjeta = renglonesDeLaTarjeta(filaDelPrecio).erp;

  const [motivo, setMotivo] = useState(null);
  const [detalleMotivo, setDetalleMotivo] = useState("");
  // ── QUÉ VIENE MARCADO ─────────────────────────────────────────────────
  //
  // `null` significa "todavía no eligió nadie", y es distinto de las dos
  // opciones. Desde el 2026-10-29 viene marcado SIEMPRE el más alto de los dos
  // precios, dentro y fuera de la variación, y en el salto de precio también;
  // queda `null` solo cuando la diferencia es el factor del bulto, que no es un
  // precio. Hasta el 2026-10-26 arrancaba en `true` —"aceptar el precio
  // nuevo"— siempre, así que sobre las papas del 242, con el papel 14 % MÁS
  // BARATO, el que tocaba "Revisado y seguir" sin mirar se bajaba el costo solo.
  // Arranca ya en la opción del abrir —no en `null` hasta el efecto—, así la
  // hoja nunca se dibuja una vez sin nada marcado.
  const [aceptaPrecio, setAceptaPrecio] = useState(() =>
    opcionAlAbrir({ fila, ...loQueSeCompara(fila, variacionNormalPct) })
  );
  // Con una decisión vigente la hoja no pregunta: dice qué se decidió y ofrece
  // cambiarlo. Esto es el toque de "Cambiar", no una segunda decisión.
  const [cambiandoPrecio, setCambiandoPrecio] = useState(false);
  const [aviso, setAviso] = useState(null);
  const elAviso = useRef(null);
  // Cada aviso es un objeto nuevo: tocar dos veces lo vuelve a mostrar.
  useEffect(() => {
    if (aviso) elAviso.current?.scrollIntoView?.({ block: "center" });
  }, [aviso]);
  // Lo tocado en "¿En qué viene?" mientras se guarda (ver `preguntaDeLectura`).
  const [lecturaTocada, setLecturaTocada] = useState(null);
  // ── CAMBIAR EL PRODUCTO DE UNA LÍNEA YA VINCULADA ──────────────────────
  //
  // Una vez vinculada, no había forma de corregirla: la hoja dejaba de ofrecer
  // el selector porque "ya tiene producto". Y equivocarse ahí no se queda en
  // esa línea — vincular ESCRIBE UN ALIAS, así que la próxima factura de ese
  // proveedor machea sola contra el producto equivocado, y el error no se ve
  // porque el producto que queda al lado es plausible.
  const [cambiandoProducto, setCambiandoProducto] = useState(false);
  // Lo que dice el papel de este producto: arranca en lo que leyó el lector y
  // la persona lo cambia mirando la foto. Dos números —cantidad e importe—; el
  // precio de la unidad sale de los dos (2026-10-26).
  const [papelCantidad, setPapelCantidad] = useState("");
  const [papelImporte, setPapelImporte] = useState("");
  // Con qué arrancó cada campo, para saber si alguien tocó algo: en la
  // computadora la lista queda a mano al lado, y tocar otro producto con esto a
  // medio escribir lo perdía. Lo lee quien monta la hoja, por `sinGuardar`.
  const alAbrirLaHoja = useRef(null);
  useEffect(() => {
    if (!sinGuardar) return;
    const ahora = { bultos, sueltas, kilosEscritos, motivo, detalleMotivo, papelCantidad, papelImporte, aceptaPrecio };
    const antes = alAbrirLaHoja.current;
    sinGuardar.current = Boolean(antes) && Object.keys(antes).some((k) => ahora[k] !== antes[k]);
  });

  // Al abrir se arranca de lo que ya hay: lo contado antes si lo hubo, y si no
  // lo que dice la factura, que es la propuesta razonable —el papel ya afirma
  // cuánto mandó—. Nunca de lo PEDIDO: eso daría por contado algo que nadie
  // contó, que es el defecto que ya arreglamos en el stepper del pedido.
  // Cómo se dice lo que trae el papel. En el fiambre de peso variable que se
  // factura por kilo —Das #255, "10,94 × 9.375,87"— son KILOS, con su
  // estimación de piezas al lado para cotejar contra lo pedido; nunca "10.94".
  const piezasEstimadas = piezasEstimadasDeLaFactura(fila);
  // ── CUANDO EL PROVEEDOR FACTURA UN PACK DEL BULTO ─────────────────────
  //
  // La lectura y su frase salen de la deducción —`explicarVeredicto`—, no se
  // arman acá: "Dyssa lo trae por pack de 6: 8 packs = 2 bultos de 24". Y si
  // la deducción no pudo decidir entre packs, la frase dice cada resultado.
  const viaPack = fila?.unidad?.unidad === "POR_PRESENTACION" ? lecturaElegida(fila.unidad) : null;
  // Con el pack elegido, lo que dice la factura es lo que factura y en qué
  // entra —"8 packs de 6 = 2 bultos de 24"—, de la misma lectura. Decía "La
  // factura dice 2", los bultos (Colombres, 7UP LATA X 6, 2026-11-07).
  const loQueDiceLaFactura =
    fila?.cantidadEnKilos === true
      ? `${formatearKgExacto(fila.peso)}${piezasEstimadas !== null ? ` (≈ ${limpio(Math.round(piezasEstimadas * 10) / 10)} piezas)` : ""}`
      : viaPack?.loQueDiceLaFactura ?? textoDeLoFacturado(fila);
  const convertida = cantidadFueConvertida(fila);
  const explicacionDeLaUnidad = fila?.unidad?.explicacion ?? null;
  // Esa cuenta ya dice el pack: la frase de la deducción la repetiría.
  const fraseDeLaUnidad =
    viaPack?.loQueDiceLaFactura
      ? null
      : viaPack || fila?.unidad?.requiereDecision || explicacionDeLaUnidad?.noCompletanPacks
        ? explicacionDeLaUnidad?.frase ?? null
        : null;
  // Pablo #337: cuando las unidades no completan packs la frase lo dice todo
  // —"El papel dice 30 unidades. No completan packs de 6: cargá cuántas
  // entraron."— y un "la factura dice 2.5" al lado volvería a hablar en packs
  // que no existen.
  const soloLaFrase = explicacionDeLaUnidad?.noCompletanPacks === true;

  // Lo que hay AHORA de la línea, para el momento de abrir: que cambie el otro
  // renglón con ésta abierta no vuelve a arrancar los campos.
  const deLaLinea = useRef(null);
  deLaLinea.current = { entera: entera !== null, unidades: unidadesDeLaLinea, quien: conLoContado(fila, loContado) };

  useEffect(() => {
    // Vale una sola vez: al volver más tarde a este producto se arranca limpio.
    const puestaAlDia = conservar?.current != null && conservar.current === fila;
    if (conservar) conservar.current = null;
    if (!abierta || !fila) return;
    const { entera: esDeVarios, unidades, quien } = deLaLinea.current;
    // El fiambre de peso variable que viene en kilos: el papel no dice cuántas
    // piezas llegaron, así que el campo arranca VACÍO —no contado— y no con los
    // kilos puestos como si fueran piezas. Lo que sí se ofrece son los kilos,
    // abajo, que es lo que entra al stock. Lo que contó una persona va como está,
    // el 0 también: vacío volvería a entrar lo del papel.
    const contadasDelFiambre =
      fila.cantidadEnKilos !== true
        ? null
        : quien.revisada === true && Number.isInteger(quien.cantidadRecibida)
          ? quien.cantidadRecibida
          : piezasContadasDeLaFila(quien);
    // Lo ya contado, rearmado desde las unidades físicas en la escala de HOY:
    // si el producto cambió de bultos a unidades, 5 bultos de 6 son 30, no 5
    // (Pablo #337, `contadoEnLaEscala`).
    //
    // ── Y SI NADIE CONTÓ ESTE RENGLÓN, LO QUE DICE EL PAPEL ──────────────
    //
    // Lo pedido nunca: arrancaba con "Bultos de 10: 6" sobre un renglón que
    // decía 10 unidades (Mauro, 2026-11-06). La regla vive en
    // `cuantoEntroAlAbrir`; sin certeza, arranca vacío.
    //
    // ── Y SI LA LÍNEA VIENE EN VARIOS RENGLONES, LA SUMA ─────────────────
    //
    // O lo ya guardado desde cualquiera de ellos: lo contado es de la línea.
    const alAbrir =
      fila.cantidadEnKilos === true || (esDeVarios && quien.revisada !== true && unidades === null)
        ? null
        : cuantoEntroAlAbrir(quien, { unidadesQueCierran: esDeVarios ? unidades : unidadesQueCierran });
    const delPapel = fila.correccionDelPapel;
    const aTexto = (v) => (v != null ? String(v) : "");
    const inicial = {
      bultos:
        fila.cantidadEnKilos === true
          ? aTexto(contadasDelFiambre)
          : alAbrir
            ? String(bultoDelPapel ? alAbrir.completos / bultoDelPapel : alAbrir.completos)
            : "",
      sueltas: alAbrir && alAbrir.sueltas > 0 ? String(alAbrir.sueltas) : "",
      // Lo pesado antes, si lo hubo. Si no, el casillero muestra los del papel.
      kilosEscritos: quien.kgRecibidos == null ? null : String(quien.kgRecibidos),
      motivo: quien.motivoPrincipal ?? null,
      detalleMotivo: quien.motivoDetalle ?? "",
      papelCantidad: aTexto(delPapel?.cantidad),
      papelImporte: aTexto(delPapel?.importe),
      aceptaPrecio: opcionAlAbrir({ fila, ...loQueSeCompara(fila, variacionNormalPct) }),
    };
    alAbrirLaHoja.current = inicial;
    setBultos(inicial.bultos);
    setSueltas(inicial.sueltas);
    setKilosEscritos(inicial.kilosEscritos);
    setMotivo(inicial.motivo);
    setDetalleMotivo(inicial.detalleMotivo);
    setPapelCantidad(inicial.papelCantidad);
    setPapelImporte(inicial.papelImporte);
    // La opción marcada arranca en lo que se decidió la vez pasada, si sigue
    // valiendo. Sin esto, "Cambiar" mostraría "Aceptar el precio nuevo"
    // seleccionado sobre una línea donde se había dicho lo contrario, y un
    // toque en Guardar daría vuelta la decisión sin que nadie lo pidiera.
    // ── Y SI NO SE DECIDIÓ NUNCA, LO DECIDE LA REGLA DEL PROVEEDOR ────
    //
    // Antes venía marcado "aceptar el precio nuevo" SIEMPRE. Sobre las papas
    // del 242, con el papel 14 % más barato que tu costo, eso significaba que
    // el que tocaba "Revisado y seguir" sin mirar se bajaba el costo solo.
    //
    // Ahora viene marcado EL MÁS ALTO de los dos (Emanuel, 2026-10-29). En el
    // salto de precio los dos que se comparan son los de UNA unidad, los
    // mismos que dicen las dos opciones; si no, los de la regla del proveedor.
    // Solo si la diferencia es el factor del bulto NO VIENE MARCADO NADA y
    // guardar no avanza hasta que alguien elija. La cuenta es `opcionAlAbrir`.
    setAceptaPrecio(inicial.aceptaPrecio);
    if (puestaAlDia) return;
    setCambiandoPrecio(false);
    setAviso(null);
    setCambiandoProducto(false);
    // Los precios salen de la fila y no de lo que se va contando: contar no
    // puede volver a arrancar los casilleros.
  }, [abierta, fila, variacionNormalPct, bultoDelPapel, unidadesQueCierran, conservar]);

  // Si lo contado cambia el costo dividido, la opción marcada vuelve a ser la de
  // la regla: lo elegido era sobre otro número.
  const costoConRegalo = filaDelPrecio?.costoConRegalo?.costo ?? null;
  const elegirDeNuevo = useRef(null);
  elegirDeNuevo.current = () => setAceptaPrecio(opcionAlAbrir({ fila: filaDelPrecio, ...compara }));
  useEffect(() => {
    if (costoConRegalo !== null) elegirDeNuevo.current();
  }, [costoConRegalo]);

  // Lo que dice la franja: marcado «No vino», de este renglón no entra nada.
  // Con el casillero vacío nadie dijo cuánto, y no es 0 (2027-01-01); salvo los
  // kilos, que salen del papel o de su propio casillero.
  const kilosALaVista = entraEnKilos && !cantidadEnKilos && (kilos !== "" || kilosSinPesar !== null);
  const loQueSuma = fila?.noVino === true ? 0 : bultos === "" && !kilosALaVista ? null : entraAlStock;

  // ── EL PRECIO DELATA LA ESCALA ────────────────────────────────────────
  //
  // Se mira sobre lo que la hoja OFRECE —la cantidad de la factura, ya
  // convertida— y no sobre lo que la persona cuenta: que lleguen 2 cajones en
  // vez de 3 es justo lo que esta hoja registra, y ahí no tiene que dar el
  // subtotal del papel.
  //
  // Si lo ofrecido no cuadra, la escala está mal y la hoja lo dice en vez de
  // ofrecer el número como bueno.
  const escalaOfrecida = useMemo(() => {
    // Lo ofrecido es la lectura que viene cargada: la única que cierra con el
    // importe si la hay, y si no lo de la factura. Con la que cierra, cuadra y
    // el aviso no sale (2026-11-15).
    const ofrecidas = unidadesQueCierran ?? ofrecidasDeLaFactura;
    // ── LA MISMA FUNCIÓN Y LA MISMA LECTURA QUE EL CIERRE ────────────────
    //
    // Sin el factor, la hoja valuaba lo que entra al stock al precio del BULTO
    // y acusaba un renglón perfecto (MOGUL MORAS del pedido 245). Y con otra
    // deducción que la del cierre, la hoja y el aviso del cierre contaban
    // distinto (Marlboro Fuxi, 2026-11-07). Las dos llaman a
    // `laCantidadCuadraDeLaFila` con la lectura de la fila.
    return laCantidadCuadraDeLaFila({ fila, fisicas: ofrecidas });
  }, [unidadesQueCierran, ofrecidasDeLaFactura, fila]);

  const avisoDeLaLinea = textoDeLaLineaEntera(entera);

  const avisoDeEscala = textoDeLaEscalaQueNoCuadra(escalaOfrecida, { moneda: formatearMoneda });

  // ── ¿EL PAPEL Y EL PRODUCTO DICEN LO MISMO DEL BULTO? ──────────────────
  //
  // La descripción impresa suele traer el contenido —"(83u)", "12X30G"— y
  // cuando no coincide con el `factor_pack` cargado, uno de los dos está mal.
  // Se dice en una línea y NO se cambia nada solo: el stock y el costo siguen
  // saliendo del factor del producto, que es el dato que alguien cargó mirando
  // la mercadería. Corregirlo es una decisión sobre el producto y va por
  // editar producto.
  //
  // Medido sobre el pedido 245: de sus veinte renglones, doce traen el
  // contenido y dos no coinciden.
  const avisoDelContenido = textoDelContenido(
    contenidoDelBulto({ texto: fila?.textoCrudo, factorPack: fila?.factorPack })
  );

  /** Si llegó de menos o de más, o null si la cantidad es la esperada. */
  const direccion = useMemo(() => {
    // ── LAS DOS EN UNIDADES FÍSICAS ──────────────────────────────────────
    //
    // Acá se comparaba `cantidadPedida` contra el número del campo dando por
    // hecho que las dos estaban en bultos, y no siempre lo están: en la
    // Hamburguesa Paty del pedido 242 la línea del pedido son 90 UNIDADES y el
    // campo muestra 3 BULTOS de 30. Noventa contra tres da "difiere", así que
    // la hoja pedía el motivo de una diferencia que no existe.
    //
    // En físicas la pregunta tiene una sola respuesta: 90 pedidas contra 90 que
    // entran es lo mismo, se hayan escrito como 3 bultos o como 90 sueltas.
    //
    // ── Y LO ESPERADO SALE DEL MISMO LUGAR QUE LA TARJETA ────────────────
    //
    // Acá había una cuenta propia —lo pedido por el factor del pedido— y sobre
    // la #253 de DYSSA, un pedido que nació de la factura, comparaba las 8
    // UNIDADES con que se sembró el Gancia contra las 48 que entran: pedía el
    // motivo de una diferencia que no existe. `unidadesFisicasEsperadas` pasa
    // por la misma conversión de pack que lo que entra.
    // El fiambre que viene en kilos se compara con la MISMA función que la
    // tarjeta: con piezas contadas, exacto; sin contar, la estimación de piezas
    // con la tolerancia del proveedor. Una diferencia chica no pide motivo.
    if (fila?.cantidadEnKilos === true) {
      const contadas = bultos === "" || !Number.isFinite(Number(bultos)) ? null : unidadesContadas;
      // Pesado sin contar las piezas: contra los kilos del papel, con la misma
      // tolerancia (2027-01-01). Guardaba 33,5 de 41 kg sin preguntar por qué.
      if (contadas === null && kilosDelPapel !== null && (kilosEscritos ?? "") !== "") {
        return seApartaDeLoNormal(fila, kilosDelPapel, Number(kilosEscritos)) ? direccionDeDiferencia(kilosDelPapel, kilosEscritos) : null;
      }
      // En varios renglones, los kilos de todos: con los de uno solo faltaba la mitad.
      const { difiere, diferencia } = difiereDeLoPedido(entera ? { ...fila, peso: entera.kilos } : fila, { piezasContadas: contadas });
      // `diferencia` es lo que falta: contra cero, su signo es la dirección.
      return difiere ? direccionDeDiferencia(diferencia, 0) : null;
    }
    //
    // Con la línea en varios renglones, contra la suma de lo que dice el papel.
    const esperadas = unidadesDeLaLinea ?? unidadesFisicasEsperadas(fila);
    if (bultos === "" || !Number.isFinite(Number(bultos))) return null;
    // Contra las PIEZAS contadas, no contra lo que entra al stock: en un
    // producto por peso eso son kilos, y comparar kilos contra piezas pediría
    // el motivo de una diferencia que no existe en cada fiambre.
    return direccionDeDiferencia(esperadas, unidadesContadas);
  }, [fila, entera, bultos, unidadesContadas, unidadesDeLaLinea, kilosDelPapel, kilosEscritos]);
  const cantidadDifiere = direccion !== null;

  // ── EL MOTIVO ELEGIDO, SI TODAVÍA EXPLICA LO CONTADO (2027-01-01) ───────
  //
  // «Faltante» no explica que haya de más: al pasar de menos a más se pide de
  // nuevo. Uno guardado de antes se ve como está mientras no se vuelva a contar.
  const alAbrir = alAbrirLaHoja.current;
  const sinRecontar = bultos === alAbrir?.bultos && sueltas === alAbrir?.sueltas && kilosEscritos === alAbrir?.kilosEscritos;
  const guardadoDeAntes = sinRecontar && motivo !== null && motivo === alAbrir.motivo;
  const motivoQueVale = guardadoDeAntes || motivosParaDireccion(direccion).includes(motivo) ? motivo : null;
  const motivosAElegir = [...new Set([...motivosParaDireccion(direccion), ...(motivoQueVale ? [motivoQueVale] : [])])];

  if (!fila) return null;

  // ── SIN PRODUCTO NO HAY NADA QUE DECIDIR ───────────────────────────────
  //
  // La tarjeta mandaba a Corregir para elegir el producto y adentro no había
  // ningún buscador: cantidad y motivo sobre una línea de la que no se sabe
  // qué es. Once de las quince líneas de la planilla de Mauro estaban así, o
  // sea inutilizables.
  //
  // Con la línea sin vincular la hoja arranca —y termina— por elegir el
  // producto. No se pide cuánto entró de algo que todavía no se sabe qué es:
  // preguntarlo invita a contestar cualquier cosa para poder seguir.
  // EL MISMO PREDICADO QUE LA TARJETA, y no uno parecido. Medido: hay líneas
  // con `productoLocalId` en nulo que SÍ tienen su línea de pedido resuelta
  // —el motor las sugirió y dedujo a cuál corresponden—. Preguntando solo por
  // `productoLocalId`, esas cuatro abrían el selector de producto mientras la
  // tarjeta las mostraba comparadas y listas para contar. Dos criterios para la
  // misma pregunta, y la hoja contradiciendo a la tarjeta que la abrió.
  const sinProducto = estadoDeLinea(fila) === ESTADO_LINEA.SIN_VINCULAR;
  // ── "¿EN QUÉ VIENE?", CUANDO NINGUNA LECTURA GANA CLARA (2026-11-07) ──
  //
  // Sin ninguna elegida al abrir; elegir guarda y la pantalla recarga la fila,
  // que ya sabe en qué viene (`preguntaDeLectura`).
  const preguntaLectura = sinProducto ? null : preguntaDeLectura(fila);
  const elegirLectura = async (opcion) => {
    setLecturaTocada(opcion.valor);
    setAviso(null);
    const r = await onElegirLectura?.(fila, opcion);
    if (r && r.ok === false) {
      setLecturaTocada(null);
      setAviso({ bloque: BLOQUE.PIE, texto: r.error || "No se pudo guardar en qué viene." });
    }
  };
  const eligiendoProducto = sinProducto || cambiandoProducto;

  /** El rótulo del campo dice en qué escala está el número: no es opcional. */
  const rotuloDeCompletos = cantidadEnKilos
    ? "Kilos"
    : vaPorPack
    ? `Bultos de ${limpio(fila.factorPack)}`
    : bultoDelPapel
      ? `Bultos de ${limpio(bultoDelPapel)}`
      : quedoEnBultos(fila) && !esBultoDeUno(fila)
      ? "Bultos"
      : "Unidades";

  const quitarProducto = async () => {
    setAviso(null);
    const r = await onQuitarProducto?.(fila);
    if (r && r.ok === false) setAviso({ bloque: BLOQUE.PIE, texto: r.error || "No se pudo quitar el producto." });
  };

  // ── LO QUE DICE EL PAPEL, SI ALGUIEN LO CORRIGIÓ ─────────────────────────
  //
  // Solo viaja lo que cambió respecto de lo leído, y viajan los DOS números
  // juntos si cambió alguno: el precio y el costo se rehacen con los dos
  // (`productoPuestoAMano`). Contesta false si no se pudo guardar.
  //
  // La usan "Revisado y seguir" y, sin producto, "Guardar lo que dice el papel",
  // que guarda solo esto: no exige producto ni marca nada como revisado.
  const elPapel = fila.correccionDelPapel && onCorregirPapel ? fila.correccionDelPapel : null;
  const aNumero = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
  const cambioElPapel =
    elPapel != null &&
    !fila.noVino &&
    (aNumero(papelCantidad) !== aNumero(elPapel.cantidad) || aNumero(papelImporte) !== aNumero(elPapel.importe));
  const guardarElPapel = async () => {
    if (!cambioElPapel) return true;
    const r = await onCorregirPapel({
      comprobanteId: elPapel.comprobanteId,
      orden: elPapel.orden,
      cantidad: aNumero(papelCantidad),
      importe: aNumero(papelImporte),
    });
    if (r?.ok) return true;
    setAviso({ bloque: BLOQUE.PIE, texto: r?.error || "No se pudo guardar lo que dice el papel." });
    return false;
  };
  const tocarNoVino = async () => {
    setAviso(null);
    const r = await onNoVino?.(fila, !fila.noVino);
    if (r && r.ok === false) setAviso({ bloque: BLOQUE.PIE, texto: r.error || "No se pudo guardar." });
  };

  /** Lo que se guarda con un toque, dicho de punta a punta a quien monta la hoja. */
  const avisandoQueGuarda = (hacer) => async () => {
    alGuardar?.(true);
    try {
      await hacer();
    } finally {
      alGuardar?.(false);
    }
  };

  /** Cambiar lo que un aviso pedía lo saca. Solo ése: los demás siguen valiendo. */
  const seCorrigio = (...bloques) => setAviso((a) => (bloques.includes(a?.bloque) ? null : a));
  const alCorregir = (poner, ...bloques) => (valor) => {
    poner(valor);
    seCorrigio(...bloques);
  };
  // Otra cantidad puede dejar de diferir: el aviso del motivo tampoco queda.
  const alContar = (poner) => alCorregir(poner, BLOQUE.CANTIDAD, BLOQUE.MOTIVO);
  const elegirPrecio = alCorregir(setAceptaPrecio, BLOQUE.PRECIO);

  const guardar = async () => {
    setAviso(null);
    // ── VACÍO NO ES 0, Y NO SE GUARDA (2027-01-01) ─────────────────────
    //
    // Guardaba "sin contar" sin pedir nada, y al cerrar entraban los bultos
    // contados antes, sin sus sueltas, o lo del papel. Solo lo que el papel
    // factura en kilos sin decir piezas se guarda sin contarlas.
    if (bultos === "" && fila.cantidadEnKilos !== true) {
      setAviso({ bloque: BLOQUE.CANTIDAD, texto: TEXTO_PONE_CUANTO_ENTRO });
      return;
    }
    if (cantidadDifiere && !motivoQueVale) {
      setAviso({ bloque: BLOQUE.MOTIVO, texto: TEXTO_ELEGI_EL_MOTIVO });
      return;
    }
    if (cantidadDifiere && motivoExigeDetalle(motivoQueVale) && !detalleMotivo.trim()) {
      setAviso({ bloque: BLOQUE.MOTIVO, texto: TEXTO_CONTA_QUE_PASO });
      return;
    }
    if (hayQuePesar) {
      setAviso({ bloque: BLOQUE.CANTIDAD, texto: "Pesá lo que llegó y poné los kilos: el papel no dice cuántas piezas son." });
      return;
    }
    // Lo que dice el papel va primero, y si falla no se sigue: el renglón
    // corregido es la base de todo lo demás.
    if (!(await guardarElPapel())) return;
    // ── SIN ELEGIR EL PRECIO NO SE AVANZA ──────────────────────────────
    //
    // Solo cuando la regla del proveedor dice que hay que mirar: una
    // diferencia fuera de lo normal, o una que es el factor del bulto. Adentro
    // de la variación viene marcado el más alto y esto no molesta a nadie.
    if (cambio && sugerida.exigeElegir && aceptaPrecio === null) {
      setAviso({ bloque: BLOQUE.PRECIO, texto: avisoDeLaDiferencia || TEXTO_ELEGI_EL_PRECIO });
      return;
    }
    // Y un salto que sube más del 35 %, que viene sin marcar a propósito.
    if (saltoAceptable && aceptaPrecio === null) {
      setAviso({ bloque: BLOQUE.PRECIO, texto: TEXTO_ELEGI_EL_PRECIO });
      return;
    }
    // El precio primero: si falla, no se guarda un conteo que la persona iba a
    // acompañar con una decisión de costo que no ocurrió.
    //
    // ── LAS DOS RESPUESTAS SE GUARDAN, Y LAS DOS SE VUELVEN A APLICAR ────
    //
    // "Dejo el mío" también se guarda: es una decisión, y si no se guardara
    // sería la única que volvería a preguntar en cada factura. Y la ya decidida
    // se vuelve a mandar aunque nadie la haya tocado, porque una decisión sobre
    // ESTE precio todavía tiene que aplicarse a ESTA línea del pedido — si no,
    // la mercadería entraría al costo viejo en silencio. Las dos rutas son
    // idempotentes sobre los mismos números.
    // En el salto viene marcado el más alto y se guarda lo marcado; sin
    // elección —una decisión ya tomada bajo el freno— no se manda nada.
    if (cambio || (saltoAceptable && aceptaPrecio !== null) || (soloDejar && aceptaPrecio === false)) {
      const r = aceptaPrecio ? await onAceptarPrecio?.(fila, loContadoAca) : await onDejarMiPrecio?.(fila, loContadoAca);
      if (r && r.ok === false) {
        setAviso({ bloque: BLOQUE.PRECIO, texto: r.error || "No se pudo guardar la decisión de precio." });
        return;
      }
    }
    // ── VINO EN EL PAPEL Y NO ESTABA EN EL PEDIDO: SE LE AGREGA LA LÍNEA ──
    //
    // Globo Rojo, BICARBONATO (2026-11-15): vinculado, fuera del pedido, y sin
    // línea donde anotar lo contado no entraba al stock. Decisión de Emanuel:
    // entra. La línea se agrega con la ruta de "Agregar producto extra", en
    // unidades —lo que dice "Entra al stock"— y al precio del papel por
    // unidad, y después se guarda como cualquier otro renglón. El costo del
    // producto no se toca: el cierre lo escribe solo si alguien acepta el
    // precio del papel.
    let pedidoDetalleId = fila.pedidoDetalleId;
    if (faltaLaLineaDelPedido(fila)) {
      if (!Number.isInteger(unidadesContadas) || unidadesContadas < 1) {
        setAviso({ bloque: BLOQUE.CANTIDAD, texto: "Poné cuántas unidades entraron antes de seguir." });
        return;
      }
      const r = await onAgregarAlPedido?.(fila, { unidades: unidadesContadas, precioPorUnidad: precioPorUnidadDelPapel });
      if (!r?.ok) {
        setAviso({ bloque: BLOQUE.PIE, texto: r?.error || "No se pudo agregar este producto al pedido." });
        return;
      }
      pedidoDetalleId = r.pedidoDetalleId;
    }
    // En la computadora la página espera a que se guarde antes de pasar al
    // siguiente, y contesta por qué si no se pudo; en el celular no contesta nada.
    const guardado = await onGuardar?.({
      // El renglón del papel, para marcarlo controlado, y la línea del pedido,
      // que es donde van la cantidad y el motivo. Son dos cosas distintas: dos
      // renglones pueden apuntar a la misma línea del pedido.
      lineaId: fila.lineaId,
      // El texto impreso viaja con el id: el id de un renglón muere cuando el
      // papel se vuelve a leer, y el texto no.
      textoCrudo: fila.textoCrudo ?? null,
      pedidoDetalleId,
      // La línea recién agregada: la página vuelve a pedir el pedido y la
      // conciliación para que el renglón quede atado a ella.
      lineaAgregada: pedidoDetalleId !== fila.pedidoDetalleId,
      // Sin papel no hay renglón que marcar: la página marca la línea del
      // pedido en su eco en vez de pedírselo al servidor.
      sinPapel,
      // Con el bulto del papel el casillero cuenta bultos de 18 y la línea del
      // pedido va por unidad: se guardan las unidades.
      cantidadRecibida: bultos === "" ? null : bultoDelPapel ? unidadesContadas : Number(bultos),
      unidadesSueltas: vaPorPack && sueltas !== "" ? Number(sueltas) : null,
      // ── CUÁNTAS UNIDADES ENTRAN AL STOCK, DICHO Y NO DEDUCIDO ─────────
      //
      // Es el número que la franja de arriba muestra, el mismo que la persona
      // acaba de leer antes de guardar. Viaja explícito porque el servidor
      // deducía la escala por su cuenta —`det.unidad`, un TERCER lugar además
      // de la tarjeta y de esta hoja— y sobre la Hamburguesa del pedido 242 los
      // tres no coincidían: la hoja iba a mandar 3 bultos y el servidor los
      // iba a entrar como 3 unidades.
      //
      // Lo que se ve es lo que entra. Y el servidor lo comprueba contra el
      // precio del papel antes de escribirlo.
      unidadesFisicas: bultos === "" ? null : entraAlStock,
      // Los kilos, cuando el depósito cuenta por peso. Es lo que la franja
      // mostró y lo que el cierre va a escribir al stock.
      // Si el casillero de la cantidad ya son los kilos, van solo ahí.
      // Los que nadie escribió no van: el cierre hace la misma cuenta.
      kgRecibidos: entraEnKilos && !cantidadEnKilos && (kilosEscritos ?? "") !== "" ? Number(kilosEscritos) : null,
      motivoPrincipal: cantidadDifiere ? motivoQueVale : null,
      motivoDetalle: cantidadDifiere && motivoExigeDetalle(motivoQueVale) ? detalleMotivo.trim() : null,
      // ── EL PACK INTERMEDIO QUE ESTA HOJA MOSTRÓ, CONFIRMADO AL GUARDAR ──
      //
      // "Dyssa lo trae por pack de 6: 8 packs = 2 bultos de 24" estaba arriba
      // con su cuenta. Guardar es decir que sí, y queda en el vínculo del
      // proveedor para que la próxima boleta no lo vuelva a preguntar.
      unidadesPorFacturada: viaPack ? viaPack.unidadesPorFacturada : null,
    });
    if (guardado?.ok === false) setAviso({ bloque: BLOQUE.PIE, texto: guardado.error });
  };

  // ── EL TÍTULO DEL BLOQUE DE PRECIO DICE EN CUÁL DE LOS CUATRO CASOS ESTÁ ──
  // Sin comparación el título es solo "Precio": lo que pasa lo dice el cuerpo,
  // sin advertencia en el título (Emanuel, 2026-10-29).
  // En un salto de precio, el título dice la diferencia real con los precios
  // de una unidad —"El precio bajó 53,8 %"—, igual que en un cambio normal
  // (Emanuel, 2026-11-05).
  //
  // ── EL NÚMERO DEL TÍTULO ES EL DE LA TARJETA (Emanuel, 2026-11-06) ──────
  //
  // El título dice cuánto varió el precio, de los mismos dos precios que el
  // renglón ERP de la tarjeta: `variacion` (`variacionDelPrecioPct`). Es el
  // único de la hoja: "Tenías…" llevaba el otro, el ERP contra el papel, y se
  // leía "subió 11,5 %" arriba de "−11,5 %" (2026-12-30). Sin comparación en la
  // tarjeta, lo de antes.
  const pctDeLaTarjeta = Number.isFinite(erpDeLaTarjeta?.variacion) ? erpDeLaTarjeta.variacion : null;
  const pctDelSalto = esSaltoDePrecio
    ? pctDeLaTarjeta ?? ((deUnaUnidad.papel - deUnaUnidad.erp) / deUnaUnidad.erp) * 100
    : null;
  const pctDelCambio = pctDeLaTarjeta ?? porcentaje;
  const tituloDelPrecio = yaDecidioElFreno && !saltoAceptable && !soloDejar
    ? "Ya decidiste este precio"
    : pctDelSalto !== null && Number.isFinite(pctDelSalto)
    ? `El precio ${pctDelSalto < 0 ? "bajó" : "subió"} ${Math.abs(pctDelSalto).toFixed(1).replace(".", ",")} %`
    : sinComparacion
    ? "Precio"
    : yaDecidido && !cambiandoPrecio
      ? "Ya decidiste este precio"
      : cambio
        ? `El precio ${pctDelCambio != null && pctDelCambio < 0 ? "bajó" : "subió"} ${
            pctDelCambio != null ? `${Math.abs(pctDelCambio).toFixed(1).replace(".", ",")} %` : ""
          }`.trim()
        : "El precio es el mismo";

  /**
   * Los dos números, en una línea. Es lo que se compara, en los cuatro casos.
   * Sin porcentaje: cuánto subió o bajó lo dice el título. En el salto de
   * precio van los de UNA unidad, que son los que la tarjeta compara.
   */
  const delRegalo = textoDelRegalo(filaDelPrecio);
  // Con el costo dividido, el precio del pack del papel es otro número.
  const papelConPack = notaDelRegalo(filaDelPrecio) ? null : precioDelPapelConPack(fila);
  const descuentoAplicado = textoDelDescuentoAplicado(fila);
  const deVariosPapeles = textoDeLosPapeles(fila);
  const costoDeVariosPapeles = textoDelCostoDeVariosPapeles(fila);
  const losDosPrecios =(tenias, trae, unidad) => (
    <span className="text-sm3 sunmi-text-muted">
      {/* Los dos en la misma unidad, dicha al lado de cada uno (Emanuel,
          2026-10-26): un precio por pack al lado de uno por unidad no se lee. */}
      Tenías {formatearMoneda(tenias)} / {unidad} · la factura trae{" "}
      {/* Con pack, el pack y la unidad: nunca "/ u" a un precio de pack
          (Emanuel, 2026-11-07). */}
      {papelConPack ? papelConPack.texto : `${formatearMoneda(trae)} / ${unidad}`}
      {/* Un descuento del papel ya bajó ese precio: se dice cuál y cuánto
          (SL22-5181, 2026-11-10). */}
      {descuentoAplicado && <> · {descuentoAplicado}</>}
      {/* El mismo producto en varios papeles: de dónde sale el costo, y si
          falta un papel, por qué no se propone (vinos, 2026-11-11). */}
      {deVariosPapeles && <span className="block">{deVariosPapeles}</span>}
      {/* Y el que además vino de regalo: con cuántas se dividió. */}
      {delRegalo && <span className="block">{delRegalo}</span>}
      {costoDeVariosPapeles && <span className="block sunmi-text-warning">{costoDeVariosPapeles}</span>}
    </span>
  );
  // La única salida cuando lo aceptado no va a entrar (`soloQuedaDejarElMio`).
  const laDeDejar = (
    <OpcionDePrecio
      elegida={aceptaPrecio === false}
      titulo="Dejar el que tenía"
      detalle="Entra la mercadería sin tocar el costo."
      onElegir={() => elegirPrecio(false)}
    />
  );
  // Un pack intermedio —"7UP LATA X 6" contra el bulto de 24— se compara por
  // unidad, como la tarjeta: "/ pack" al lado de 23.600 no decía de cuál pack
  // (2026-11-07). El porcentaje es el mismo.
  const losDosPreciosDeSiempre =
    esPackIntermedio(fila) && deUnaUnidad
      ? losDosPrecios(deUnaUnidad.erp, deUnaUnidad.papel, "u")
      : losDosPrecios(tuPrecio, costoQueProponeElPapel(filaDelPrecio), unidadDelPrecio);

  // ── LO QUE DICE EL PAPEL DE ESTE PRODUCTO ────────────────────────────────
  //
  // La salida a mano cuando la lectura falla (Emanuel, 2026-10-26): en cualquier
  // papel que no se recibió, no solo en el que no cerró. Cantidad e importe,
  // mirando la foto; el precio de la unidad sale de los dos y se muestra, no se
  // escribe. Al guardar se rehace la cuenta del papel con las mismas reglas; si
  // cierra, propone costos. Y «No vino» lo saca del papel: ni stock ni costo, y
  // se deshace con el mismo botón. El bloque tiene siempre las mismas filas:
  // tocar no agrega ni saca nada.
  //
  // ── Y SIN PRODUCTO TAMBIÉN (2026-12-30, #1227) ───────────────────────────
  //
  // El aviso que frena el cierre decía "o marcá que no vino" y la hoja, sin
  // producto, escondía este bloque: no había dónde. Ahí lleva su propio botón de
  // guardar, porque "Revisado y seguir" no está.
  const conImpuestos = fila.noVino ? null : textoConImpuestos(elPapel?.importe, fila.importeDelPapel);
  const loQueDiceElPapel = elPapel && (
    <Bloque titulo="Lo que dice el papel">
      {[
        ["Cantidad", papelCantidad, setPapelCantidad, 3],
        [conImpuestos ? ROTULO_IMPORTE_SIN_IMPUESTOS : "Importe", papelImporte, setPapelImporte, 2],
      ].map(([rotulo, valor, onCambiar, decimales]) => (
        <div key={rotulo} className="w-full">
          <div className="text-sm2 sunmi-text-muted truncate">{rotulo}</div>
          <SunmiCampoCantidad
            valor={valor}
            onCambiar={onCambiar}
            etiqueta={rotulo}
            minimo={0}
            decimales={decimales}
            tipo="number"
            claseMarco="flex-1"
            claseInput="text-lg"
            deshabilitado={guardando || fila.noVino}
          />
        </div>
      ))}
      {conImpuestos && <span className="text-sm3 sunmi-text-muted tabular-nums">{conImpuestos}</span>}
      <span className="text-sm3 sunmi-text-muted truncate">
        {precioDeLaUnidad(papelCantidad, papelImporte, packDelRenglon(fila), laCantidadSonKilos(fila))}
      </span>
      {sinProducto && (
        <SunmiButton
          color="slate"
          type="button"
          disabled={guardando || !cambioElPapel}
          onClick={avisandoQueGuarda(async () => {
            setAviso(null);
            if (await guardarElPapel()) onPapelGuardado?.(fila);
          })}
          className="w-full min-h-toque justify-center text-sm3"
        >
          {TEXTO_GUARDAR_EL_PAPEL}
        </SunmiButton>
      )}
      <SunmiButton
        color="slate"
        type="button"
        disabled={guardando}
        aria-pressed={fila.noVino === true}
        onClick={tocarNoVino}
        className="w-full min-h-toque justify-center text-sm3"
      >
        {fila.noVino ? "Vino: deshacer «No vino»" : "No vino"}
      </SunmiButton>
    </Bloque>
  );
  const avisoEn = (bloque) =>
    aviso?.bloque === bloque && (
      <span ref={elAviso} role="alert" className="text-sm3 sunmi-text-danger">
        {aviso.texto}
      </span>
    );
  const botonDividir = onDividir && (
    <SunmiButton
      color={fila.surtido === true ? "primary" : "slate"}
      type="button"
      disabled={guardando}
      onClick={() => onDividir(fila)}
      className="self-start"
    >
      {TEXTO_DIVIDIR_RENGLON}
    </SunmiButton>
  );

  const titulo = fila.producto || fila.textoCrudo || "Producto";
  const pie = eligiendoProducto ? null : (
          // ── UN SOLO BOTÓN PRINCIPAL, Y DESMARCAR DEBAJO ────────────────
          //
          // Eran tres en una fila que envolvía, así que "Desmarcar" terminaba
          // tapando a "Cancelar". Cancelar se fue —"Cerrar" del encabezado hace
          // lo mismo y está donde está en todos los modales del ERP— y lo que
          // queda es la acción de cierre, ancha, con "Desmarcar este producto"
          // abajo y solo cuando hay algo que desmarcar.
          //
          // El texto y el color NO cambian según el caso, a diferencia de
          // transferencias: la hoja tiene que verse igual siempre, y un botón
          // que cambia de color es lo primero que se nota.
          <div className="w-full flex flex-col gap-renglon">
            <SunmiButton
              color="primary"
              type="button"
              disabled={guardando}
              onClick={avisandoQueGuarda(guardar)}
              className="w-full min-h-toque justify-center text-sm3"
            >
              {guardando ? "Guardando…" : "✓ Revisado y seguir"}
            </SunmiButton>

            {revisada && (
              <SunmiButton
                color="slate"
                type="button"
                disabled={guardando}
                onClick={() => onDesmarcar?.(fila)}
                className="w-full min-h-toque justify-center text-sm3"
              >
                Desmarcar este producto
              </SunmiButton>
            )}
          </div>
  );
  const cuerpo = (
    <>
      {eligiendoProducto ? (
        <>
        {/* EL MISMO selector, no un segundo camino. Lo único que cambia es a
            dónde vuelve Cancelar: sin producto, cierra la hoja; cambiándolo,
            vuelve a la hoja con el producto que ya tenía. */}
        <ElegirProducto
          proveedorId={proveedorId}
          proveedorNombre={proveedorNombre}
          fila={fila}
          onVincular={onVincular}
          onCerrar={cambiandoProducto ? () => setCambiandoProducto(false) : onCerrar}
          guardando={guardando}
          puedeCrearProducto={puedeCrearProducto}
        />
        {sinProducto && botonDividir}
        {/* Sin producto también se puede corregir el papel o decir que no vino. */}
        {sinProducto && loQueDiceElPapel}
        {avisoEn(BLOQUE.PIE)}
        </>
      ) : (
        <>
          {/* ── 1 · EL PRODUCTO ───────────────────────────────────────────
              Va primero y sin línea arriba: es el primer bloque de la hoja.
              El título del modal ya dice el nombre del producto, pero eso no
              dice que sea una ELECCIÓN que se puede cambiar. Acá se dice, y al
              lado está cómo — el papel dice una cosa y el producto del ERP es
              otra, y la única forma de notar un vínculo equivocado es verlos
              juntos.

              SIN PAPEL no hay elección: el producto es el de la línea del
              pedido. Lo que se ofrece al lado es el lápiz, que lleva a
              corregir el producto y vuelve. */}
          {sinPapel ? (
          <div className="flex items-center justify-between gap-renglon">
            <span className="min-w-0">
              <span className="block text-sm3 sunmi-text-muted">Producto del pedido</span>
              <span className="block text-sm3 font-medium sunmi-text-strong truncate">
                {fila.producto || "Sin producto"}
              </span>
            </span>
            {onEditarProducto && (
              <SunmiButton
                color="slate"
                type="button"
                disabled={guardando}
                aria-label={`Editar ${fila.producto || "el producto"}`}
                onClick={() => onEditarProducto(fila)}
                className="shrink-0 min-h-toque rounded-control px-4 text-sm3 md:gap-1.5"
              >
                <Pencil size={14} aria-hidden="true" />
                Editar producto
              </SunmiButton>
            )}
          </div>
          ) : (
          <div className="flex flex-col gap-dato">
            <span className="text-sm3 sunmi-text-muted break-words">
              El papel dice “{fila.textoCrudo || "—"}”.
            </span>
            <div className="flex items-center justify-between gap-renglon">
              <span className="min-w-0">
                <span className="block text-sm3 sunmi-text-muted">Va a este producto</span>
                <span className="block text-sm3 font-medium sunmi-text-strong truncate">
                  {fila.producto || "Sin producto"}
                </span>
              </span>
              {/* "Cambiar el producto de esta línea" no se podía traducir
                  palabra por palabra: "el producto de este producto" no dice
                  nada. La acción es la misma y se nombra por lo que hace. */}
              <SunmiButton
                color="slate"
                type="button"
                disabled={guardando}
                aria-label="Elegir otro producto"
                onClick={() => setCambiandoProducto(true)}
                className="shrink-0 min-h-toque rounded-control px-4 text-sm3"
              >
                Cambiar
              </SunmiButton>
              {/* Quitar: la línea queda sin producto y el par que la llevaba
                  ahí se da de baja, para que la próxima factura no lo repita. */}
              {onQuitarProducto && (
                <SunmiButton
                  color="slate"
                  type="button"
                  disabled={guardando}
                  aria-label="Quitar el producto vinculado"
                  onClick={quitarProducto}
                  className="shrink-0 min-h-toque rounded-control px-4 text-sm3"
                >
                  Quitar producto
                </SunmiButton>
              )}
            </div>
          </div>
          )}

          {botonDividir}
          {loQueDiceElPapel}

          {/* ── ¿EN QUÉ VIENE? (Emanuel, 2026-11-07) ────────────────────────
              Cuando ninguna lectura gana clara no se frena: se pregunta, con
              cada lectura y su cuenta, sin ninguna elegida. Es el bloque de la
              pregunta del alta (`AltaDesdeLaLista`), copiado tal cual, con la
              misma pieza del kit. */}
          {preguntaLectura && (
            <div role="radiogroup" aria-label={preguntaLectura.titulo} className="flex flex-col gap-renglon">
              <p className="text-sm3 font-semibold sunmi-text-strong break-words">{preguntaLectura.titulo}</p>
              <p className="text-xs2 sunmi-text-muted tabular-nums break-words">{preguntaLectura.detalle}</p>
              {preguntaLectura.opciones.map((o) => (
                <SunmiOpcionElegible
                  key={o.valor}
                  titulo={o.texto}
                  subtitulo={o.cuenta}
                  elegida={lecturaTocada === o.valor}
                  onElegir={() => elegirLectura(o)}
                />
              ))}
            </div>
          )}

          {/* ── 2 · CUÁNTO ENTRÓ ─────────────────────────────────────────── */}
          <Bloque titulo="Cuánto entró">
            {/* UNA SOLA LÍNEA DE CONTEXTO, y las escalas no se mezclan en la
                misma frase. Decía "Pediste 8 · la factura dice 80": los dos
                números están en escalas distintas y la frase no lo dice, así
                que se leen como una diferencia de 72. Ahora los dos van en la
                unidad del pedido y lo que dice el papel va al final, nombrado
                como lo que es. El tamaño del bulto no está acá: está arriba del
                campo, que es donde se usa. */}
            {/* Sin pedido previo no hay "Pediste": el pedido nació de esta
                misma factura, y comparar contra él sería comparar el papel
                consigo mismo. Queda lo único que hay: lo que dice la factura. */}
            {/* Sin papel queda solo lo pedido: lo contado está en el campo de
                abajo, y no hay un tercer número que decir. */}
            {/* LA DIFERENCIA CON LO PEDIDO SE DICE ACÁ Y EN NINGÚN OTRO LADO
                (Emanuel, 2026-11-04): en el color de advertencia del tema. Los
                campos de abajo quedan con su borde normal: pintarlos de rojo
                —el de sueltas vacío incluido— se leía como un error de carga, y
                una cantidad distinta de lo pedido no lo es. */}
            <span className={`text-sm3 ${cantidadDifiere ? "sunmi-text-warning" : "sunmi-text-muted"}`}>
              {sinPapel
                ? `Pediste ${textoDeLoPedido(fila)}`
                : soloLaFrase
                  ? sinPedidoPrevio
                    ? fraseDeLaUnidad
                    : `Pediste ${textoDeLoPedido(fila)} · ${fraseDeLaUnidad}`
                  : sinPedidoPrevio
                    ? `La factura dice ${loQueDiceLaFactura}`
                    : `Pediste ${textoDeLoPedido(fila)} · la factura dice ${loQueDiceLaFactura}`}
              {soloLaFrase || viaPack?.loQueDiceLaFactura
                ? ""
                : fraseDeLaUnidad
                ? ` · ${fraseDeLaUnidad}`
                : convertida
                  ? ` · el papel dice ${limpio(fila.cantidad)} u`
                  : ""}
            </span>

            {avisoDeLaLinea && (
              <p className="text-sm2 sunmi-text-muted break-words" aria-live="polite">
                {avisoDeLaLinea}
              </p>
            )}

            {/* ── LOS DOS CAMPOS, AL 35 % Y CON UN HUECO EN EL MEDIO ──────
                Copiado de la ficha de transferencias, hueco incluido: lo que
                separa dos cantidades que se leen de un vistazo es el vacío del
                medio, no una columna que haya que llenar. */}
            <div className="flex justify-between gap-2">
              <div className="w-35p">
                <div className="text-sm2 sunmi-text-muted truncate">{rotuloDeCompletos}</div>
                <SunmiCampoCantidad
                  valor={bultos}
                  onCambiar={alContar(setBultos)}
                  etiqueta={rotuloDeCompletos}
                  // `minimo` 0 y no 1: "no llegó nada" es una respuesta válida
                  // en una recepción. Sin `normalizaAlSalir`, porque el vacío
                  // se guarda como `null` —no contado— y un 0 como 0.
                  minimo={0}
                  // Los kilos, con dos decimales: la línea del pedido guarda dos.
                  paso={cantidadEnKilos ? 0.1 : 1}
                  decimales={cantidadEnKilos ? 2 : 0}
                  tipo="number"
                  claseMarco="flex-1"
                  claseInput="text-lg"
                />
              </div>

              {/* Las sueltas solo donde significan algo: sin pack, el bulto ES
                  la unidad y un desglose se sumaría encima de sí mismo. */}
              {vaPorPack && (
                <div className="w-35p">
                  <div className="text-sm2 sunmi-text-muted truncate">Sueltas</div>
                  <SunmiCampoCantidad
                    valor={sueltas}
                    onCambiar={alContar(setSueltas)}
                    etiqueta="Sueltas"
                    minimo={0}
                    tipo="number"
                    claseMarco="flex-1"
                    claseInput="text-lg"
                  />
                </div>
              )}
            </div>

            {/* ── LOS KILOS DEL PAPEL, YA CARGADOS Y EDITABLES ────────────
                Para un producto que el depósito cuenta por peso, lo que entra
                al stock son KILOS. El papel los trae impresos y se ofrecen
                puestos: si al pesar da distinto, se corrige acá, que es para lo
                que esta hoja existe.

                El peso de referencia del producto NO se usa para llenarlo: es
                una estimación, y el papel es un dato. Sin este campo el cierre
                calculaba 3 piezas × 0,55 kg = 1,65 kg sobre un renglón que el
                proveedor facturó por 2,100. */}
            {entraEnKilos && !cantidadEnKilos && (
              <div className="w-full">
                <div className="text-sm2 sunmi-text-muted truncate">
                  Kilos{fila?.peso != null ? ` · el papel dice ${formatearKgExacto(fila.peso)}` : ""}
                  {kilosSonEstimados ? " · estimado" : ""}
                </div>
                <SunmiCampoCantidad
                  valor={kilos}
                  onCambiar={alContar(setKilosEscritos)}
                  etiqueta="Kilos"
                  minimo={0}
                  paso={0.1}
                  decimales={3}
                  tipo="number"
                  claseMarco="flex-1"
                  claseInput="text-lg"
                />
              </div>
            )}

            {/* ── SI LA ESCALA NO CUADRA CON EL PRECIO, SE DICE ACÁ ───────
                Justo arriba del número que va a entrar al stock, que es el que
                estaría mal. Con los dos importes a la vista para poder
                comprobarlo contra el papel que se tiene en la mano. */}
            {avisoDelContenido && (
              <p className="text-sm2 sunmi-text-muted break-words" aria-live="polite">
                {avisoDelContenido}
              </p>
            )}

            {avisoDeEscala && (
              <p className="text-sm2 sunmi-text-warning break-words" aria-live="polite">
                {avisoDeEscala}
              </p>
            )}

            {avisoEn(BLOQUE.CANTIDAD)}

            {/* La franja SÍ lleva fondo: es el resultado de los dos campos de
                arriba, no un bloque. */}
            <div className="min-h-barraStock sunmi-control rounded-control px-filtro py-entreFiltros flex items-center justify-between gap-renglon">
              <span className="text-sm3 sunmi-text-muted">Entra al stock</span>
              <span className="text-sm3 font-bold tabular-nums">
                {loQueSuma === null ? (
                  "—"
                ) : seDiceEnKilos(fila) ? (
                  formatearKgExacto(loQueSuma)
                ) : (
                  <>
                    {limpio(loQueSuma)}{" "}
                    {loQueSuma === 1 ? "unidad" : "unidades"}
                  </>
                )}
              </span>
            </div>
          </Bloque>

          {/* ── 3 · EL MOTIVO, SOLO SI LA CANTIDAD NO COINCIDE ─────────────
              El único bloque condicional que queda, y no por estilo: sin
              diferencia no hay por qué preguntar por qué difiere. */}
          {cantidadDifiere && (
            <Bloque titulo="Motivo de la diferencia">
              <div className="flex flex-wrap gap-dentroFiltro">
                {motivosAElegir.map((valor) => (
                  <SunmiButton
                    key={valor}
                    color={motivoQueVale === valor ? "primary" : "slate"}
                    type="button"
                    aria-pressed={motivoQueVale === valor}
                    onClick={() => alCorregir(setMotivo, BLOQUE.MOTIVO)(valor)}
                    className="flex-1 min-h-toque justify-center rounded-control text-sm3"
                  >
                    {TEXTO_BOTON_MOTIVO[valor] ?? valor}
                  </SunmiButton>
                ))}
              </div>
              {motivoExigeDetalle(motivoQueVale) && (
                <SunmiInput
                  type="text"
                  aria-label="Qué pasó"
                  placeholder="Contá qué pasó"
                  value={detalleMotivo}
                  onChange={(e) => alCorregir(setDetalleMotivo, BLOQUE.MOTIVO)(e.target.value)}
                  className="w-full min-h-toque px-4 text-sm3"
                />
              )}
              {avisoEn(BLOQUE.MOTIVO)}
            </Bloque>
          )}

          {/* ── 4 · EL PRECIO, SIEMPRE ────────────────────────────────────
              Los cuatro casos viven en el mismo bloque y en el mismo lugar de
              la hoja. Lo único que cambia es el título y qué se ofrece.

              SIN PAPEL el bloque sigue estando, en el mismo lugar, y dice el
              costo del pedido y nada que elegir: no hay factura que traiga
              otro precio, así que no se ofrece aceptar ningún aumento. */}
          {/* ── UN REGALO NO TIENE PRECIO QUE DECIDIR (Arcor #582) ──────────
              Vino bonificado: se dice qué entra y en cuánto queda el costo, y
              no se ofrece aceptar el precio simbólico del papel. */}
          {fila.bonificado === true ? (
            <Bloque titulo="Vino bonificado">
              <span className="text-sm3 sunmi-text-muted break-words">{textoDelBonificado(fila)}</span>
            </Bloque>
          ) : sinPapel ? (
            <Bloque titulo="Costo del pedido">
              <span className="text-sm3 sunmi-text-strong tabular-nums">
                {formatearMoneda(fila.costoCatalogo)}
              </span>
              {/* Nombra el botón solo si el botón está: sin permiso de editar
                  productos, mandar a "Editar producto" es mandar a ningún lado. */}
              <span className="text-sm3 sunmi-text-muted break-words">
                {onEditarProducto
                  ? "Sin factura no hay precio para comparar: entra con el costo del pedido y el costo del producto no se toca. Si está mal, corregilo en Editar producto."
                  : "Sin factura no hay precio para comparar: entra con el costo del pedido y el costo del producto no se toca."}
              </span>
            </Bloque>
          ) : (
          <Bloque
            titulo={tituloDelPrecio}
            accion={
              yaDecidido && !cambiandoPrecio ? (
                <SunmiButton
                  color="slate"
                  type="button"
                  disabled={guardando}
                  aria-label="Cambiar la decisión de precio"
                  onClick={() => setCambiandoPrecio(true)}
                  className="shrink-0 min-h-toque rounded-control px-4 text-sm3"
                >
                  Cambiar
                </SunmiButton>
              ) : null
            }
          >
            {sinComparacion ? (
              // Sin uno de los dos precios no hay decisión posible: se dice cuál
              // falta y qué pasa igual. Nada que elegir.
              <>
                {yaDecidioElFreno && !saltoAceptable && !soloDejar && deUnaUnidad && (
                  <span className="text-sm3 sunmi-text-muted break-words">
                    {textoDeDecision(DECISION_DE_PRECIO.DEJA_EL_MIO)} · {formatearMoneda(deUnaUnidad.erp)} {laUnidadEsUnKilo(fila) ? "el kilo" : "la unidad"}
                  </span>
                )}
                {/* En el salto de precio no va la frase: van los dos precios de
                    una unidad con el porcentaje, igual que en la tarjeta. */}
                {esSaltoDePrecio ? (
                  <>
                    {losDosPrecios(deUnaUnidad.erp, deUnaUnidad.papel, unidadDeUnaUnidad(fila))}
                    {/* Salvo que, con la cantidad del papel ya leída, el precio
                        no se parezca al del producto: ahí se dice, y el
                        «Cambiar» de arriba es la salida (bebidas, 2026-11-07). */}
                    {loQueNoCuadra(filaDelPrecio)?.otroProducto === true && (
                      <span className="text-sm3 sunmi-text-warning break-words">{sinComparacion}</span>
                    )}
                  </>
                ) : (
                  <span className="text-sm3 sunmi-text-muted break-words">{sinComparacion}</span>
                )}
                {saltoAceptable ? (
                  <div className="flex flex-col gap-0.5">
                    <OpcionDePrecio
                      elegida={aceptaPrecio === true}
                      titulo="Aceptar el precio nuevo"
                      detalle={
                        fila?.unidad?.fiambrePorPieza === true
                          ? textoDelCostoQueQueda(filaDelPrecio)
                          : textoSiAceptaElSalto(deUnaUnidad.papel)
                      }
                      onElegir={() => elegirPrecio(true)}
                    />
                    <OpcionDePrecio
                      elegida={aceptaPrecio === false}
                      titulo="Dejar el que tenía"
                      detalle={textoSiNoAceptaElSalto({
                        entra: loQueSuma === null
                          ? "—"
                          : seDiceEnKilos(fila)
                          ? formatearKgExacto(loQueSuma)
                          : `${limpio(loQueSuma)} ${loQueSuma === 1 ? "unidad" : "unidades"}`,
                        erp: deUnaUnidad.erp,
                      })}
                      onElegir={() => elegirPrecio(false)}
                    />
                  </div>
                ) : soloDejar ? (
                  laDeDejar
                ) : (
                  <span className="text-sm3 sunmi-text-muted break-words">
                    La mercadería entra igual y tu costo no se toca.
                  </span>
                )}
              </>
            ) : yaDecidido && !cambiandoPrecio ? (
              // Ya contestada: se dice qué quedó. Volver a mostrar las dos
              // opciones sobre algo ya contestado es la pregunta otra vez,
              // aunque venga con la respuesta marcada.
              <span className="text-sm3 sunmi-text-muted break-words">
                {textoDeDecision(yaDecidido.decision)} ·{" "}
                {formatearMoneda(
                  yaDecidido.decision === DECISION_DE_PRECIO.DEJA_EL_MIO
                    ? tuPrecio
                    : costoQueProponeElPapel(filaDelPrecio)
                )}{" "}
                / {unidadDelPrecio}
                {delRegalo && <span className="block">{delRegalo}</span>}
              </span>
            ) : cambio ? (
              <>
                {losDosPreciosDeSiempre}

                {/* ── UNA DECISIÓN VENCIDA NO SE CUENTA (Emanuel, 2026-11-06) ──
                    Decía "Antes decidiste: dejás tu precio, cuando la factura
                    traía $39.741,57 contra tu $8.888,89. Cambiaron los dos
                    precios…": números de otra comparación, uno de ellos en
                    otra unidad, al lado de los de ahora. Con otros precios se
                    pregunta de nuevo, sin texto extra; una decisión que sigue
                    valiendo se dice como "Ya decidiste este precio". */}

                {/* Una baja grande contra el catálogo se avisa con su texto,
                    y las dos opciones siguen ahí (Hellmanns, 2026-11-27). */}
                {esBajaGrande(fila?.precio?.decision) && fila?.precio?.decision?.detalle && (
                  <span className="text-sm3 sunmi-text-muted break-words">
                    {fila.precio.decision.detalle}
                  </span>
                )}

                {/* ── CUANDO LA DIFERENCIA ES EL FACTOR DEL BULTO ──────────
                    No es un precio: no viene marcado nada y guardar no avanza
                    hasta que el que mira el papel decida. */}
                {/* Pedido al guardar, sale abajo y una sola vez. */}
                {avisoDeLaDiferencia && aviso?.bloque !== BLOQUE.PRECIO && (
                  <p className="text-sm3 sunmi-text-warning break-words" aria-live="polite">
                    {avisoDeLaDiferencia}
                  </p>
                )}

                <div className="flex flex-col gap-0.5">
                  <OpcionDePrecio
                    elegida={aceptaPrecio}
                    titulo="Aceptar el precio nuevo"
                    detalle={textoDelCostoQueQueda(filaDelPrecio)}
                    onElegir={() => elegirPrecio(true)}
                  />
                  <OpcionDePrecio
                    elegida={!aceptaPrecio}
                    titulo="Dejar el que tenía"
                    detalle="Entra la mercadería sin tocar el costo."
                    onElegir={() => elegirPrecio(false)}
                  />
                </div>
              </>
            ) : (
              // Los dos números son el mismo: se muestran igual, y no hay nada
              // que decidir. El bloque está para que la hoja no cambie de forma.
              // Salvo lo aceptado que no va a entrar: `soloQuedaDejarElMio`.
              <>
                {losDosPreciosDeSiempre}
                {soloDejar && laDeDejar}
              </>
            )}
            {avisoEn(BLOQUE.PRECIO)}
          </Bloque>
          )}

          {avisoEn(BLOQUE.PIE)}
        </>
      )}
    </>
  );

  if (alCostado) {
    return (
      <PanelAlCostado {...alCostado} titulo={titulo} pie={pie}>
        {cuerpo}
      </PanelAlCostado>
    );
  }
  return (
    <SunmiModalLayout
      open={!!abierta}
      title={titulo}
      onClose={onCerrar}
      z={NIVEL_MODAL_GLOBAL}
      forma="hoja-o-centrado"
      destructivo
      // `renglon` y no `hoja`: ese token no existe. Ver el encabezado.
      espacioCuerpo="gap-renglon sunmi-cuerpo-de-hoja"
      footer={pie}
    >
      {cuerpo}
    </SunmiModalLayout>
  );
}
