// lib/compras-proveedor/comprobante/surtido.js
//
// UN RENGLÓN QUE NOMBRA UN SURTIDO NO SE ATA A UNA VARIEDAD.
//
// Recepción #915 Colombres: "Skyy saborizados", 84 botellas que eran 36
// Raspberry, 36 Cosmic y 12 Jungle. Al dividirlo (`dividirRenglon.js`) queda
// anotado que ese código —o ese texto, si el papel no trae código— es un
// SURTIDO de este proveedor, con sus variedades (`CodigoProveedorSurtido`).
//
// La cascada de macheo (`vinculo.js`) pregunta acá ANTES que nada: si el
// renglón es un surtido, no lo vincula a ninguna variedad —la próxima factura
// trae otro reparto— y lo devuelve para dividir, con las variedades como
// candidatas.
//
// Las claves son las mismas del macheo, no unas parecidas: el código
// normalizado (`normalizarCodigo`) y, sin código, la clave del alias del texto
// (`claveDeAlias`, "TXT:…"), que es como `ProductoCodigoProveedor` guarda un
// renglón sin código.
//
// Módulo puro: sin Prisma.

import { normalizarCodigo } from "@/lib/proveedores/listas/normalizarCodigo";
import { normalizarTexto } from "@/lib/productos/busquedaFuzzyProducto";
import { claveDeAlias, esClaveDeAlias } from "@/lib/proveedores/identidad/servicioIdentidad";
import { TIPO_RENGLON } from "./lector/lecturaInterpretada.js";

/**
 * Con qué se reconoce el renglón como surtido: el código si lo trae, y si no
 * la clave del alias de su texto. Null si no trae ni lo uno ni lo otro.
 */
export function claveDelSurtido({ codigoProveedor, textoCrudo } = {}) {
  const codigo = normalizarCodigo(codigoProveedor);
  if (codigo) return { codigoInterno: codigo, descripcionNormalizada: normalizarTexto(textoCrudo) || null };
  const alias = claveDeAlias(textoCrudo);
  if (!alias) return null;
  return { codigoInterno: alias, descripcionNormalizada: normalizarTexto(textoCrudo) || null };
}

/**
 * El surtido que nombra este renglón, o null.
 *
 * Por código, si el renglón trae uno: el código es el único dato que no
 * interpreta nada. Por texto —la clave del alias o la descripción guardada—
 * solo cuando el surtido se anotó sin código, o el renglón no trae: un
 * renglón con OTRO código y el mismo nombre es otro artículo del proveedor.
 *
 * @param linea     `{ codigoProveedor, descripcion }` (o `textoCrudo`)
 * @param surtidos  filas de `CodigoProveedorSurtido` de ESE proveedor
 */
export function surtidoDeLaLinea({ linea, surtidos = [] } = {}) {
  const lista = Array.isArray(surtidos) ? surtidos : [];
  if (!lista.length) return null;
  const texto = linea?.descripcion ?? linea?.textoCrudo ?? "";
  const codigo = normalizarCodigo(linea?.codigoProveedor);
  if (codigo) {
    const porCodigo = lista.find((s) => s?.codigoInterno === codigo);
    if (porCodigo) return porCodigo;
  }
  const alias = claveDeAlias(texto);
  const norm = normalizarTexto(texto);
  return (
    lista.find((s) => {
      const sinCodigo = esClaveDeAlias(s?.codigoInterno);
      if (codigo && !sinCodigo) return false;
      if (alias && s?.codigoInterno === alias) return true;
      return Boolean(norm) && s?.descripcionNormalizada === norm && (sinCodigo || !codigo);
    }) ?? null
  );
}

/**
 * LOS RENGLONES DE SURTIDO QUE TODAVÍA NO SE DIVIDIERON. Una recepción con
 * alguno no se confirma: el renglón entero no es de ninguna variedad, así que
 * no tiene a qué producto entrar, y pagarlo sin que entre al stock es lo que
 * frena `renglonesSinProductoDelMcp` para los papeles del chat. Esto vale para
 * cualquier papel, venga del chat o del lector.
 *
 * Se mira lo mismo que la cascada (`surtidoDeLaLinea`) y solo sobre lo que no
 * tiene producto: un renglón de surtido sale de la cascada sin vínculo, y la
 * pantalla ofrece "Dividir renglón" justamente por eso. Un renglón dividido no
 * llega acá: quien llama pasa solo los vigentes (`RENGLON_VIGENTE`).
 *
 * @param facturas  `[{ id, lineas: [{ orden, textoCrudo, codigoProveedor, tipoRenglon, noVino, productoLocalId }] }]`
 * @param surtidos  filas de `CodigoProveedorSurtido` del proveedor del pedido
 * @returns `[{ comprobanteId, orden, descripcion }]`
 */
export function renglonesDeSurtidoSinDividir({ facturas = [], surtidos = [] } = {}) {
  if (!Array.isArray(surtidos) || !surtidos.length) return [];
  return (facturas ?? []).flatMap((f) =>
    (f?.lineas ?? [])
      .filter(
        (l) =>
          (l.tipoRenglon == null || l.tipoRenglon === TIPO_RENGLON.MERCADERIA) &&
          l.noVino !== true &&
          l.productoLocalId == null &&
          surtidoDeLaLinea({ linea: { codigoProveedor: l.codigoProveedor, descripcion: l.textoCrudo }, surtidos }) != null
      )
      .map((l) => ({ comprobanteId: f.id, orden: l.orden, descripcion: l.textoCrudo ?? null }))
  );
}
