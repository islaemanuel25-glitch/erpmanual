// "CREAR PRODUCTO" DESDE LA HOJA "QUÉ PRODUCTO ES".
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/crearProductoDesdeLaHoja.test.mjs
//
// Myf #383: "HELLMANNS MAY LIVIANA DP 24X237G" no existía en el catálogo y la
// hoja no tenía salida. Ahora la búsqueda en todo el catálogo ofrece "Crear
// producto", que abre el alta de siempre precargada con el papel.
//
// La fila sale de `filasDeConciliacion`, el mismo camino que la pantalla, con
// un renglón SIN VINCULAR: así es como llega a la hoja.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BuscadorProducto, TEXTO_CREAR_PRODUCTO } from "@/components/comprobantes/PiezasConciliacion";
import FormProducto from "@/components/productos/FormProducto";
import { UserProvider } from "@/app/context/UserContext";
import { filasDeConciliacion } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { precioFinalDelRenglon } from "@/lib/compras-proveedor/comprobante/precioDeLinea";
import {
  codigoDelProveedorParaElAlta,
  costoDelAltaDesdeElPapel,
  costoDelRenglonParaElAlta,
  precargaDelAlta,
} from "@/lib/compras-proveedor/altaDesdeElPapel";
import { PRECIO_ES } from "@/lib/proveedores/listas/costoDelAltaDesdeLaLista";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const codigoDe = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

const MYF = 41;

/** Un renglón sin vincular, como lo arma la conciliación del pedido. */
function renglon({ texto, cantidad = 2, importe = 70180, cargo = 0, codigoProveedor = null }) {
  const [f] = filasDeConciliacion({
    comprobantes: [{ id: 90, estado: "CARGADO", lineas: [{
      id: 900, orden: 3, textoCrudo: texto, codigoProveedor, cantidad, netoUnitario: importe / cantidad,
      subtotalImpreso: importe, costoFinalRenglon: importe, cargoDelRenglon: cargo,
      productoLocalId: null, pedidoDetalleId: null, precio: null, unidad: null, candidatos: [], origen: "SIN_CANDIDATOS",
    }] }],
    detalles: [],
  }).grupos[0].filas;
  return f;
}

// El renglón de producción: 2 bultos de 24, que el papel cuenta como 48
// unidades, por $57.970,55, con el código 457 de Myf.
const HELLMANNS = () =>
  renglon({ texto: "HELLMANNS MAY LIVIANA DP 24X237G", cantidad: 48, importe: 57970.55, codigoProveedor: "457" });

test("en todo el catálogo, con permiso, aparece «Crear producto»; sin permiso, no", () => {
  const con = renderToStaticMarkup(React.createElement(BuscadorProducto, { onElegir() {}, onCancelar() {}, onCrearProducto() {} }));
  assert.match(con, new RegExp(TEXTO_CREAR_PRODUCTO));
  const sin = renderToStaticMarkup(React.createElement(BuscadorProducto, { onElegir() {}, onCancelar() {} }));
  assert.doesNotMatch(sin, new RegExp(TEXTO_CREAR_PRODUCTO));
  // Entre lo del proveedor todavía no: primero se busca en todo el catálogo.
  const enElProveedor = renderToStaticMarkup(
    React.createElement(BuscadorProducto, { proveedorId: MYF, onElegir() {}, onCancelar() {}, onCrearProducto() {} })
  );
  assert.doesNotMatch(enElProveedor, new RegExp(TEXTO_CREAR_PRODUCTO));
});

test("cada precargado sale de donde corresponde", () => {
  const f = HELLMANNS();
  const p = precargaDelAlta({ fila: f, proveedorId: MYF });
  assert.equal(p.nombre, "HELLMANNS MAY LIVIANA DP 24X237G", "el nombre es lo que dice el papel");
  assert.equal(p.proveedor_id, MYF, "el proveedor es el del comprobante");
  // Con bulto la ficha es la del pack: "Pack" y el factor del papel. El costo
  // ya no se supone "por unidad" (DAS Mayorista, 2026-11-06): queda vacío y se
  // pregunta, como en Listas. Acá el papel cuenta frascos —48 a $ 1.207,72—,
  // así que lo correcto es "Por unidad", que da los 28.985,28 de antes.
  assert.equal(p.unidad_medida, "pack");
  assert.equal(p.factor_pack, 24, "el bulto, porque el papel lo imprime");
  assert.equal(precioFinalDelRenglon({ costoFinalRenglon: 57970.55, divisor: 48 }), 1207.72);
  assert.equal("precio_costo" in p, false, "el costo espera la respuesta");
  assert.equal(costoDelAltaDesdeElPapel({ fila: f, precioEs: PRECIO_ES.UNIDAD }), 28985.28, "1.207,72 × 24");
  assert.equal(costoDelAltaDesdeElPapel({ fila: f, precioEs: PRECIO_ES.CAJA }), 1207.72);
  // Lo que el alta no asigna sola no se inventa.
  assert.equal("sku" in p, false, "el alta no asigna código interno: no se inventa uno del papel");
  assert.equal("precio_venta" in p, false, "sin margen cargado el alta no calcula la venta");
  assert.equal("id" in p, false, "sin id: sigue siendo un alta");
});

test("sin bulto queda como antes: unidad y costo por unidad", () => {
  // El costo de la recepción también lleva la parte de los cargos.
  const f = renglon({ texto: "MAYONESA SUELTA", cantidad: 2, importe: 70180, cargo: 1234.5 });
  const p = precargaDelAlta({ fila: f, proveedorId: MYF });
  assert.equal("factor_pack" in p, false);
  assert.equal("unidad_medida" in p, false, "el alta pone «Unidad», como en cualquiera");
  assert.equal(p.precio_costo, precioFinalDelRenglon({ costoFinalRenglon: 70180, cargoDeLaLinea: 123450, divisor: 2 }));
  assert.equal(p.precio_costo, 35707.25);
});

test("lo que el papel no trae queda vacío", () => {
  const sinBulto = precargaDelAlta({ fila: renglon({ texto: "MAYONESA SUELTA" }), proveedorId: MYF });
  assert.equal("factor_pack" in sinBulto, false);
  const sinImporte = renglon({ texto: "MAYONESA SUELTA", importe: 0 });
  assert.equal(costoDelRenglonParaElAlta(sinImporte), null, "bonificado o sin importe: sin costo");
  assert.equal("precio_costo" in precargaDelAlta({ fila: sinImporte, proveedorId: MYF }), false);
});

// El formulario lee el perfil del usuario; el proveedor real lo da vacío hasta
// consultar la sesión, que es como se dibuja la primera vez.
const dibujarAlta = (initialData, codigoProveedorAlCrear = null) =>
  renderToStaticMarkup(
    React.createElement(
      UserProvider,
      null,
      React.createElement(FormProducto, {
        initialData,
        catalogos: { CATEGORIAS: [], PROVEEDORES: [{ id: MYF, nombre: "Myf" }], AREAS: [] },
        onSubmit() {},
        onCancel() {},
        submitLabel: "Crear producto",
        codigoProveedorAlCrear,
      })
    )
  );
const AVISO_CODIGO = "Se guarda como código interno al crear";

test("el formulario de alta se dibuja con lo precargado: pack y factor, y el costo vacío hasta elegir", () => {
  const f = HELLMANNS();
  const html = dibujarAlta(precargaDelAlta({ fila: f, proveedorId: MYF }), codigoDelProveedorParaElAlta(f));
  assert.match(html, /value="HELLMANNS MAY LIVIANA DP 24X237G"/);
  assert.match(html, />Pack</, "el tipo de venta viene en Pack");
  const campoCosto = html.slice(html.indexOf("Costo *")).match(/<input[^>]*>/)?.[0] ?? "";
  assert.match(campoCosto, /value=""/, "el costo arranca vacío (2026-11-06)");
  assert.doesNotMatch(html, /value="28985.28"|value="1207.72"/);
  assert.match(html, /value="24"/);
  assert.match(html, />Myf</, "el proveedor viene elegido");
  assert.match(html, /Crear producto/);
});

test("el código del proveedor se ve fijo en el alta precargada, y en ningún otro lado", () => {
  const f = HELLMANNS();
  assert.equal(codigoDelProveedorParaElAlta(f), "457");
  const precargada = dibujarAlta(precargaDelAlta({ fila: f, proveedorId: MYF }), codigoDelProveedorParaElAlta(f));
  assert.match(precargada, /Código del proveedor/);
  assert.match(precargada, /value="457"[^>]*readOnly|readOnly[^>]*value="457"/i);
  assert.match(precargada, new RegExp(AVISO_CODIGO));
  // El alta de Productos no cambia.
  assert.doesNotMatch(dibujarAlta(null), new RegExp(AVISO_CODIGO));
  // Un renglón sin código no muestra nada.
  const sinCodigo = renglon({ texto: "HELLMANNS MAY LIVIANA DP 24X237G", cantidad: 48, importe: 57970.55 });
  assert.equal(codigoDelProveedorParaElAlta(sinCodigo), null);
  assert.doesNotMatch(
    dibujarAlta(precargaDelAlta({ fila: sinCodigo, proveedorId: MYF }), codigoDelProveedorParaElAlta(sinCodigo)),
    new RegExp(AVISO_CODIGO)
  );
  // Y la recepción se lo pasa al alta.
  assert.match(codigoDe("components/compras-proveedor/AltaDesdeElPapel.jsx"), /codigoProveedorAlCrear=\{codigoDelProveedorParaElAlta\(fila\)\}/);
  assert.match(codigoDe("components/productos/ModalProductoFinal.jsx"), /codigoProveedorAlCrear=\{codigoProveedorAlCrear\}/);
});

test("el alta precargada se titula y se comporta como alta, no como edición", () => {
  const modal = codigoDe("components/productos/ModalProductoFinal.jsx");
  assert.match(modal, /title=\{initialData\?\.id \? "Editar producto" : "Nuevo producto"\}/);
  assert.match(modal, /submitLabel=\{initialData\?\.id \? "Guardar cambios" : "Crear producto"\}/);
  const form = codigoDe("components/productos/FormProducto.jsx");
  // El onChange del tipo de venta se mudó a `fichaConUnidad` (2026-12-15,
  // compartida con crear_producto): el formulario le pasa si es alta, y la
  // función pone el envío por defecto en un alta aunque venga precargado.
  assert.match(form, /fichaConUnidad\(p, v, \{ esAlta: !initialData\?\.id \}\)/);
  assert.match(codigoDe("lib/productos/formularioDeProducto.js"), /if \(esAlta \|\| !p\.modo_envio\) \{/);
});

test("al crear, se vincula por el camino de siempre; cancelar no crea ni vincula", () => {
  const hoja = codigoDe("components/compras-proveedor/HojaCorregirLinea.jsx");
  assert.match(hoja, /onCrearProducto=\{puedeCrearProducto \? \(\) => setCreando\(true\) : null\}/);
  assert.match(hoja, /onCancelar=\{\(\) => setCreando\(false\)\}/);
  assert.match(hoja, /setCreando\(false\);\s*await elegir\(producto\.id, extra\);/);
  const alta = codigoDe("components/compras-proveedor/AltaDesdeElPapel.jsx");
  assert.match(alta, /fetch\(`\/api\/productos\/crear\?localId=\$\{localId\}`/);
  // El único fetch que escribe vive en `crear`, que solo corre al guardar.
  assert.equal((alta.match(/method: "POST"/g) ?? []).length, 1);
  assert.match(alta, /onSubmit=\{crear\}/);
  assert.match(alta, /onClose=\{onCancelar\}/);
});

test("el botón sigue al permiso de crear productos", () => {
  const pagina = codigoDe("app/modulos/compras-proveedor/[id]/page.jsx");
  assert.match(pagina, /const puedeCrearProductoP = esAdminP \|\| permisosP\.includes\("productos\.crear"\);/);
  // En las props que comparten el celular y la computadora.
  assert.match(pagina, /const hojaDeCorregir = \{[\s\S]*?puedeCrearProducto: puedeCrearProductoP,[\s\S]*?\n  \};/);
  const ruta = codigoDe("app/api/productos/crear/route.js");
  assert.match(ruta, /checkPerm\(session, "productos\.crear"\)/);
});
