// Candado de la migración de Reportes de ventas al kit, en el celular
// (tanda 2 del plan "un único sistema de componentes en el celular",
// 2026-12-02).
//
// La migración es PUNTUAL y solo de lo que se ve debajo de md: lo que dibuja
// solamente el celular —la tarjeta de cada venta en el listado, la tarjeta de
// cada ítem en el detalle y la tarjeta de cada línea en el editor— dejó de
// escribir a mano lo que el kit ya resuelve. Lo de computadora no se tocó.
//
// Qué afirma:
//   1. En esas zonas no queda ningún tamaño de letra (ni otra medida) escrito a
//      mano que tenga un token equivalente. Lo decide el MISMO contador del
//      trinquete (`contarArchivo`), no un buscador escrito al lado: el día que
//      el contador aprenda un token nuevo, este candado lo aprende con él.
//   2. La tarjeta del listado dibuja sus estados con `SunmiInsignia`, no con
//      las píldoras escritas a mano de la tabla.
//
// Cada zona se ubica por sus marcas en el archivo, y si una marca no aparece el
// candado da ROJO: una zona que no se encuentra no es una zona sin hardcodeo.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { contarArchivo, sinComentariosJsx } from "../../lib/hardcodeo/contador.mjs";

const LISTADO = "app/modulos/reportes-ventas/page.jsx";
const CELULAR = "components/reportes-ventas/ReporteVentasCelular.jsx";
const DETALLE = "components/reportes-ventas/VentaDetalleAdmin.jsx";
const LINEA_DEL_EDITOR = "components/reportes-ventas/LineaEditableCard.jsx";

/** Primer y último renglón (1-based) de la zona que solo dibuja el celular. */
function zonaDelCelular(texto, ruta) {
  const renglones = texto.split("\n");
  const desde = renglones.findIndex((l) => /className="md:hidden[\s"]/.test(l));
  assert.ok(desde >= 0, `${ruta}: no se encontró la zona md:hidden`);
  const hasta = renglones.findIndex((l, i) => i > desde && /className="hidden md:block/.test(l));
  assert.ok(hasta > desde, `${ruta}: no se encontró dónde empieza lo de computadora`);
  return { desde: desde + 1, hasta: hasta + 1 };
}

/** Las medidas con token equivalente que el contador encuentra entre dos renglones. */
function medidasConToken(ruta, zona = null) {
  const texto = fs.readFileSync(ruta, "utf8");
  return contarArchivo(ruta, texto).hallazgos.filter(
    (h) => h.categoria === "medida" && h.reemplazo && (!zona || (h.linea >= zona.desde && h.linea <= zona.hasta)),
  );
}

// ── EL LISTADO, DESDE EL REDISEÑO DEL CELULAR (2026-12-02) ─────────────────
//
// La tarjeta de venta del celular ya no vive en un `md:hidden` de la página: la
// página dibuja `ReporteVentasCelular` debajo de md y la computadora no pasa por
// ahí. Por eso estos dos candados miran ahora ese archivo, ENTERO —todo él es
// del celular—, y comprueban además que la página lo use solo en esa rama.

test("las secciones del celular del listado no escriben a mano ninguna medida que tenga token", () => {
  const pagina = sinComentariosJsx(fs.readFileSync(LISTADO, "utf8"));
  assert.match(pagina, /reporte && !loading && celular && \(/, "la página dejó de tener la rama del celular");
  assert.match(pagina, /<TarjetaVentaCelular\b/, "la página dejó de dibujar la tarjeta de venta del celular");
  assert.ok(!/className="md:hidden/.test(pagina), "volvió una zona md:hidden a la página: el celular no se dibuja escondido adentro de la computadora");
  assert.deepEqual(medidasConToken(CELULAR).map((h) => `${h.linea}: ${h.que} → ${h.reemplazo}`), []);
});

test("la tarjeta de ítem del detalle no escribe a mano ninguna medida que tenga token", () => {
  const zona = zonaDelCelular(fs.readFileSync(DETALLE, "utf8"), DETALLE);
  assert.deepEqual(medidasConToken(DETALLE, zona).map((h) => `${h.linea}: ${h.que} → ${h.reemplazo}`), []);
});

test("la tarjeta de línea del editor (entera, solo se dibuja en el celular) tampoco", () => {
  // Se monta solamente adentro del `md:hidden` de EditorVentaCorreccion.
  const editor = sinComentariosJsx(fs.readFileSync("components/reportes-ventas/EditorVentaCorreccion.jsx", "utf8"));
  const zona = editor.slice(editor.search(/className="md:hidden/), editor.search(/ambiguasSinResolver\.length > 0 &&/));
  assert.match(zona, /<LineaEditableCard/, "la tarjeta de línea dejó de estar en la zona del celular: este candado ya no sabe qué cubre");
  assert.deepEqual(medidasConToken(LINEA_DEL_EDITOR).map((h) => `${h.linea}: ${h.que} → ${h.reemplazo}`), []);
});

test("la tarjeta de venta dibuja sus estados con SunmiInsignia, no con píldoras a mano", () => {
  const texto = fs.readFileSync(CELULAR, "utf8");
  const codigo = sinComentariosJsx(texto).replace(/\/\/[^\n]*/g, "");
  const tarjeta = codigo.slice(codigo.indexOf("export function TarjetaVentaCelular"), codigo.indexOf("export function margenDeProducto"));
  assert.ok(tarjeta.length > 0, "no se encontró la tarjeta de venta del celular");
  assert.equal((tarjeta.match(/<SunmiInsignia\b/g) || []).length, 3, "Cobrado/Pendiente, Anulada y Corregida");
  assert.match(tarjeta, /tono=\{esFiado \? "warning" : "success"\}/);
  assert.match(tarjeta, /tono="danger"[^>]*>⛔ Anulada/);
  for (const vieja of ["<EstadoBadge", "<AnuladaBadge", "<CorregidaBadge"]) {
    assert.ok(!tarjeta.includes(vieja), `la tarjeta del celular volvió a ${vieja}`);
  }
  assert.match(texto, /import SunmiInsignia from "@\/components\/sunmi\/SunmiInsignia"/);
});
