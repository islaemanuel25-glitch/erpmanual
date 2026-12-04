import { cantidadEnUnidades } from "../../unidades/reglaDeUnidades.js";
import { baseDeProducto, convertirCostoDeEscala } from "./merge.js";
import { ORIGEN_PRECIO, precioElegido } from "./precios.js";

const numero = (valor) => {
  if (valor === null || valor === undefined || valor === "") return null;
  const n = Number(valor);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/**
 * Lo que este renglón le enseña al proveedor.
 *
 * Viaja también CÓMO se llegó al producto y SI una persona lo eligió. Sin esos
 * dos datos, el servidor no puede distinguir una deducción del motor de una
 * decisión humana, y guardar todo como humano vuelve irrevocable justamente lo
 * que hay que poder revocar.
 */
const aliasesDeLinea = (linea) => [{
  codigoProveedor: linea?.codigo || null,
  descripcionProveedor: linea?.descripcion || null,
  metodoDeteccion: linea?.origenVinculo || null,
  productoElegidoAMano: linea?.productoElegidoAMano === true,
  // La presentación que declara el papel para este renglón. Es lo único que el
  // ERP no puede deducir solo, y es lo que después da el factor de conversión.
  presentacionProveedor: linea?.unidad || null,
}];

const unirAliases = (anteriores = [], nuevos = []) => {
  const salida = new Map();
  for (const alias of [...anteriores, ...nuevos]) {
    const clave = `${alias?.codigoProveedor || ""}\u0000${alias?.descripcionProveedor || ""}`;
    salida.set(clave, alias);
  }
  return [...salida.values()];
};

/**
 * ¿Este renglón ya se puede guardar en el pedido?
 *
 * Es el criterio de "Crear borrador desde archivo" (estaba adentro del
 * componente) y el del MCP al crear un pedido desde el chat: lo que no está
 * listo no se guarda, se pregunta.
 */
export function lineaLista(linea) {
  const cantidad = Number(linea.cantidadPedido);
  return Boolean(
    linea.productoLocalId &&
      Number.isInteger(cantidad) &&
      cantidad >= 1 &&
      ["BULTO", "UNIDAD"].includes(linea.unidadPedido) &&
      linea.confirmada &&
      linea.precioConfirmado &&
      // Un renglón cuyo precio del papel no se pudo resolver —hay subtotal y la
      // cantidad no sirve para dividir, o hay bonificación sin precio— no puede
      // guardarse en silencio. No se inventa cero ni se cae al precio de lista:
      // se pide que alguien lo mire.
      !linea.papelRequiereRevision &&
      // Y una conversión de unidad a medio hacer tampoco: la línea está en la
      // unidad vieja con una conversión pendiente, así que guardarla escribiría
      // la cantidad de una escala con el precio de la otra.
      !linea.requiereConfirmacionDeUnidad &&
      // ── Y EL CANDADO DE MAGNITUD, QUE ES EL ÚNICO QUE NO SE NEGOCIA ──────
      //
      // Los de arriba dicen que falta decidir algo. Éste dice que lo decidido
      // cobra otra cosa que el papel, y eso no se arregla mirándolo: se arregla
      // corrigiendo la interpretación. Por eso no hay forma de confirmarlo
      // desde la pantalla, como sí la hay para una diferencia de precio.
      !linea.coherencia?.bloquea
  );
}

/**
 * Arma el cuerpo de crear/aplicar sin perder precio ni memoria del proveedor.
 *
 * Si dos renglones del papel terminan en el mismo producto, se consolidan. El
 * costo resultante es un promedio ponderado, no "el primero" ni "el último":
 * así el subtotal de los renglones originales se conserva exactamente. Cuando
 * las unidades difieren, ambas cantidades y ambos costos se llevan a UNIDAD
 * usando la misma conversión canónica de Compras.
 */
export function consolidarLineasImportadas({ lineas = [], productosPorId } = {}) {
  const salida = new Map();

  for (const linea of lineas) {
    const producto = productosPorId?.get?.(String(linea.productoLocalId));
    if (!producto) continue;

    const unidad = linea.unidadPedido === "UNIDAD" ? "UNIDAD" : "BULTO";
    const cantidad = Number(linea.cantidadPedido);
    const costo = precioElegido({ precios: linea, origen: linea.origenPrecio });
    const item = {
      productoLocalId: Number(linea.productoLocalId),
      cantidad,
      unidad,
      precioCosto: numero(costo),
      origenPrecio: linea.origenPrecio || ORIGEN_PRECIO.SISTEMA,
      aliases: aliasesDeLinea(linea),
      // ── EL IMPORTE DEL PAPEL VIAJA, PARA QUE EL SERVIDOR PUEDA MIRARLO ───
      //
      // Sale de `coherencia.subtotal`, que ya vale `null` cuando el documento no
      // trae la columna: así el servidor no puede confundir "el papel no lo dice"
      // con "el papel dice cero". La ruta lo vuelve a verificar con SU
      // `factor_pack`, no con el que mande el navegador.
      subtotalPapel: linea?.coherencia?.subtotal ?? null,
    };

    const anterior = salida.get(item.productoLocalId);
    if (!anterior) {
      salida.set(item.productoLocalId, item);
      continue;
    }

    // Las dos cantidades en UNIDAD, con la pieza única (tanda 11): solo un pack
    // multiplica, y por el factor de su ficha. Llegan enteras y de 1 o más —la
    // pantalla no guarda hasta que todas las líneas lo son (`lineaLista`)—.
    const unidadFinal = anterior.unidad === item.unidad ? item.unidad : "UNIDAD";
    const enUnidades = (cantidad) => cantidadEnUnidades({ cantidad, unidad: "BULTO", base: baseDeProducto(producto) });
    const cantidadAnterior = unidadFinal === anterior.unidad
      ? anterior.cantidad
      : enUnidades(anterior.cantidad);
    const cantidadNueva = unidadFinal === item.unidad
      ? item.cantidad
      : enUnidades(item.cantidad);
    const costoAnterior = numero(anterior.precioCosto) === null
      ? null
      : convertirCostoDeEscala({
          costo: anterior.precioCosto,
          desde: anterior.unidad,
          hacia: unidadFinal,
          producto,
        });
    const costoNuevo = numero(item.precioCosto) === null
      ? null
      : convertirCostoDeEscala({
          costo: item.precioCosto,
          desde: item.unidad,
          hacia: unidadFinal,
          producto,
        });
    const cantidadTotal = cantidadAnterior + cantidadNueva;
    const precioCosto = costoAnterior === null || costoNuevo === null
      ? costoAnterior ?? costoNuevo
      : ((cantidadAnterior * costoAnterior) + (cantidadNueva * costoNuevo)) / cantidadTotal;

    // Los importes del papel se SUMAN, y basta con que a uno le falte para que
    // el consolidado quede sin importe verificable. Sumar los que hay y
    // comparar contra el total daría de menos y frenaría una línea sana.
    const subtotalPapel =
      anterior.subtotalPapel === null || item.subtotalPapel === null
        ? null
        : anterior.subtotalPapel + item.subtotalPapel;

    salida.set(item.productoLocalId, {
      ...anterior,
      cantidad: cantidadTotal,
      unidad: unidadFinal,
      precioCosto,
      subtotalPapel,
      origenPrecio:
        anterior.origenPrecio === ORIGEN_PRECIO.PAPEL || item.origenPrecio === ORIGEN_PRECIO.PAPEL
          ? ORIGEN_PRECIO.PAPEL
          : ORIGEN_PRECIO.SISTEMA,
      aliases: unirAliases(anterior.aliases, item.aliases),
    });
  }

  return [...salida.values()];
}
