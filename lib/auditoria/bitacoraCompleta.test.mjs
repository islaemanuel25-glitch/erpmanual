// LAS OPERACIONES QUE ANTES NO DEJABAN RASTRO ESCRIBEN SU FILA DE LA BITÁCORA
// EN LA MISMA TRANSACCIÓN (tanda 3, "Bitácora completa", 2026-12-05).
//
//   node --import ./scripts/alias-loader.mjs --test lib/auditoria/bitacoraCompleta.test.mjs
//
// Dos preguntas, y hacen falta las dos:
//
// 1 · CADA OPERACIÓN DE LA LISTA registra donde escribe. Para cada una se busca
//     su escritura característica y se exige que el bloque que la contiene —la
//     transacción, o la función que recibe `tx`— llame también a
//     `registrarEnBitacora` (o a la función del módulo que la llama), con su
//     acción. Una escritura fuera de una transacción no tiene bloque y es rojo.
//
// 2 · NINGÚN ARCHIVO NUEVO escribe con esas mismas firmas sin estar en la lista
//     o exento con motivo. Es lo que atrapa una segunda ruta que borra un
//     comprobante, o que mueve plata de la caja, escrita mañana sin registro.
//     Enumera con `git grep --untracked` (regla 10 de CLAUDE.md): un archivo
//     sin commitear también cuenta.
//
// Saca los comentarios antes de mirar (regla 5): `registrarEnBitacora` en
// prosa no es un registro. La contraprueba de abajo lo ejerce.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { campoDeRecepcionConDiferencia, camposDeLaCorreccion } from "./camposDeBitacora.js";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const leer = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");

/** Sin comentarios: los de bloque y los de línea (no los `//` de una URL). */
export function sinComentarios(fuente) {
  return fuente
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Índice del cierre que corresponde a la apertura en `i`. */
function cierre(s, i, abre, cierra) {
  let d = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === abre) d++;
    else if (s[k] === cierra && --d === 0) return k;
  }
  return s.length;
}

/**
 * Las unidades transaccionales de un fuente: cada `$transaction(async (tx) =>
 * { … })` y cada función que recibe `tx` como primer parámetro. `[inicio, fin]`.
 */
export function bloques(fuente) {
  const spans = [];
  for (const m of fuente.matchAll(/\$transaction\(\s*async\s*\(\s*tx\s*\)\s*=>\s*\{/g)) {
    const llave = m.index + m[0].length - 1;
    spans.push([m.index, cierre(fuente, llave, "{", "}")]);
  }
  for (const m of fuente.matchAll(/async function \w+\(\s*tx\b/g)) {
    const parentesis = fuente.indexOf("(", m.index);
    const finParams = cierre(fuente, parentesis, "(", ")");
    const llave = fuente.indexOf("{", finParams);
    spans.push([m.index, cierre(fuente, llave, "{", "}")]);
  }
  return spans;
}

const REGISTRO = /registrarEnBitacora\(/;

/**
 * Lo que falta en un fuente para una operación: [] si cada escritura está en
 * un bloque que registra y la acción aparece en el archivo.
 */
export function faltantes(rel, fuente, op) {
  const limpio = sinComentarios(fuente);
  const salida = [];
  const escrituras = [...limpio.matchAll(new RegExp(op.escritura.source, "g"))];
  if (escrituras.length === 0) return [`${rel}: no se encontró la escritura ${op.escritura}`];
  const spans = bloques(limpio);
  for (const e of escrituras) {
    const dentro = spans.filter(([a, b]) => a <= e.index && e.index <= b).sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]));
    const menor = dentro[0];
    if (!menor) {
      salida.push(`${rel}: ${op.escritura} fuera de una transacción`);
      continue;
    }
    const texto = limpio.slice(menor[0], menor[1]);
    if (!(op.registro ?? REGISTRO).test(texto)) salida.push(`${rel}: ${op.escritura} sin registro en su transacción`);
  }
  if (!limpio.includes(`"${op.accion}"`)) salida.push(`${rel}: falta la acción "${op.accion}"`);
  return salida;
}

// ── LAS OPERACIONES DE LA TANDA, PUNTO POR PUNTO ───────────────────────────
export const OPERACIONES = Object.freeze([
  // 1 · Ventas. Anular pasa por `revertirVenta` (también la cancelación del
  //     remito de una venta interna); la corrección completa, por su ruta.
  { punto: 1, archivo: "lib/pos-ventas/reversionVenta.js", escritura: /tx\.ventaCorreccion\.create\(/, accion: "venta.anular" },
  { punto: 1, archivo: "app/api/pos-ventas/venta/[id]/corregir/route.js", escritura: /tx\.ventaCorreccion\.create\(/, accion: "venta.corregir_completa" },
  // 2 · Caja a mano: Caja +/− y el retiro de recaudación.
  { punto: 2, archivo: "app/api/pos-ventas/caja-movimientos/crear/route.js", escritura: /tx\.cajaMovimiento\.create\(/, accion: "caja.retiro_manual" },
  { punto: 2, archivo: "app/api/pos-ventas/caja-movimientos/crear/route.js", escritura: /tx\.cajaMovimiento\.create\(/, accion: "caja.ingreso_manual" },
  { punto: 2, archivo: "app/api/pos-ventas/retiros/[token]/confirmar/route.js", escritura: /tx\.cajaMovimiento\.create\(/, accion: "caja.retiro_recaudacion" },
  // 3 · Pedido a proveedor: anular, y quitar un producto (o el borrador entero
  //     cuando era el último: no hay otra ruta que borre un borrador).
  { punto: 3, archivo: "app/api/compras-proveedor/anular/[id]/route.js", escritura: /tx\.comprobanteProveedor\.updateMany\(/, accion: "pedido.anular" },
  { punto: 3, archivo: "app/api/compras-proveedor/eliminar-item/[id]/route.js", escritura: /tx\.pedidoProveedorDetalle\.delete\(/, accion: "pedido.quitar_renglon" },
  { punto: 3, archivo: "app/api/compras-proveedor/eliminar-item/[id]/route.js", escritura: /tx\.pedidoProveedor\.delete\(/, accion: "pedido.borrar_borrador" },
  // 4 · Cancelar un pedido del local al depósito.
  { punto: 4, archivo: "app/api/pos-transferencias/cancelar/route.js", escritura: /tx\.posTransferencia\.updateMany\(/, accion: "pos_transferencia.cancelar" },
  // 5 · Recepción de una transferencia.
  { punto: 5, archivo: "app/api/transferencias/linea-recepcion/route.js", escritura: /tx\.transferenciaDetalle\.create\(/, accion: "transferencia.agregar_renglon" },
  { punto: 5, archivo: "app/api/transferencias/linea-recepcion/route.js", escritura: /tx\.transferenciaDetalle\.delete\(/, accion: "transferencia.quitar_renglon" },
  { punto: 5, archivo: "app/api/transferencias/revisar-producto/route.js", escritura: /motivoPrincipal: plan\.hayDiferencia/, accion: "transferencia.recibido_con_diferencia" },
  { punto: 5, archivo: "app/api/transferencias/guardar-recepcion/route.js", escritura: /motivoPrincipal: plan\.hayDiferencia/, accion: "transferencia.recibido_con_diferencia" },
  // 6 · Borrar un comprobante.
  { punto: 6, archivo: "app/api/compras-proveedor/comprobantes/borrar/[id]/route.js", escritura: /tx\.comprobanteProveedor\.delete\(/, accion: "comprobante.borrar" },
  // 7 · Dividir, modificar y deshacer; el alta y la baja del surtido van en
  //     la misma fila (`anotarLaDivision`, que llama a registrarEnBitacora).
  { punto: 7, archivo: "lib/compras-proveedor/recepcion/dividirRenglon.js", escritura: /tx\.codigoProveedorSurtido\.create\(/, registro: /anotarLaDivision\(/, accion: "comprobante.dividir_renglon" },
  { punto: 7, archivo: "lib/compras-proveedor/recepcion/dividirRenglon.js", escritura: /tx\.codigoProveedorSurtido\.update\(/, registro: /anotarLaDivision\(/, accion: "comprobante.modificar_division" },
  { punto: 7, archivo: "lib/compras-proveedor/recepcion/dividirRenglon.js", escritura: /data: \{ divididoEn: null \}/, registro: /anotarLaDivision\(/, accion: "comprobante.deshacer_division" },
  // 8 · Borrar (vaciar) un conteo.
  { punto: 8, archivo: "lib/stock/control/controlStockServer.js", escritura: /tx\.conteoControlStock\.updateMany\(/, accion: "control_stock.borrar_conteo" },
  // 9 · Los masivos: precios y costos, y la lista de un proveedor.
  { punto: 9, archivo: "app/api/productos/precios/apply/route.js", escritura: /tx\.precioUpdate\.create\(/, accion: "precios.aplicar_masivo" },
  { punto: 9, archivo: "app/api/proveedores/listas/[id]/aplicar/route.js", escritura: /escribirEnLote\(tx, "ProductoBase"/, accion: "lista_proveedor.aplicar" },
  // 10 · Anular un pago a proveedor, un gasto o un pago de gasto (tanda 9,
  //      2026-12-06). El ingreso que compensa el retiro (`cajaMovimiento.create`)
  //      y la marca del pago los escribe `escribirAnulacion`, que no registra:
  //      la fila la escribe quien la llama, en la misma `tx`, después. Por eso
  //      la escritura que se ancla es la LLAMADA, y su bloque es el que tiene
  //      que tener el registro.
  { punto: 10, archivo: "lib/finanzas/anulacionDePagosServer.js", escritura: /await escribirAnulacion\(tx,/, accion: "pago_proveedor.anular" },
  { punto: 10, archivo: "lib/finanzas/anulacionDePagosServer.js", escritura: /await escribirAnulacion\(tx,/, accion: "gasto.anular" },
  { punto: 10, archivo: "lib/finanzas/anulacionDePagosServer.js", escritura: /await escribirAnulacion\(tx,/, accion: "gasto.anular_pago" },
  // 11 · Anular una recepción confirmada (2026-12-07): las facturas pasan a
  //      Anulado en la misma transacción que la fila de la Bitácora.
  { punto: 11, archivo: "lib/compras-proveedor/anularRecepcionServer.js", escritura: /tx\.comprobanteProveedor\.updateMany\(/, accion: "compra.anular_recepcion" },
]);

test("cada operación de la tanda registra en la misma transacción donde escribe", () => {
  const todos = [];
  for (const op of OPERACIONES) todos.push(...faltantes(op.archivo, leer(op.archivo), op));
  assert.deepEqual(todos, []);
});

test("la función de la división que registran dividir y deshacer escribe la fila", () => {
  const limpio = sinComentarios(leer("lib/compras-proveedor/recepcion/dividirRenglon.js"));
  const m = limpio.match(/async function anotarLaDivision\(tx/);
  assert.ok(m, "falta anotarLaDivision");
  const span = bloques(limpio).find(([a]) => a === m.index);
  assert.ok(REGISTRO.test(limpio.slice(span[0], span[1])), "anotarLaDivision no llama a registrarEnBitacora");
});

test("los masivos vinculan las filas de los productos con la de la operación", () => {
  for (const rel of ["app/api/productos/precios/apply/route.js", "app/api/proveedores/listas/[id]/aplicar/route.js"]) {
    assert.match(sinComentarios(leer(rel)), /seedAuditoria\(\{ bitacoraOperacionId:/, rel);
  }
  // Y el flush escribe el vínculo.
  assert.match(sinComentarios(leer("lib/auditoria/interceptor.js")), /operacionId: store\.bitacoraOperacionId \?\? null/);
});

// ── EL CENSO: NADIE MÁS ESCRIBE CON ESAS FIRMAS SIN DECIRLO ────────────────
//
// Cada firma es la escritura que hace una de estas operaciones. Un archivo que
// la tiene está en OPERACIONES o exento acá, con su motivo.
const FIRMAS = Object.freeze([
  /cajaMovimiento\.create\(/,
  /ventaCorreccion\.create\(/,
  /comprobanteProveedor\.delete(Many)?\(/,
  /pedidoProveedorDetalle\.delete\(/,
  /codigoProveedorSurtido\.(create|delete)\(/,
  /precioUpdate\.create\(/,
  /transferenciaDetalle\.delete(Many)?\(/,
  /conteoControlStock\.updateMany\(/,
  /comprobanteProveedor\.updateMany\(/,
]);

export const EXENTOS = Object.freeze({
  "app/api/pos-ventas/cierres/[token]/confirmar/route.js":
    "el retiro del cierre de caja: lo crea el cierre, que tiene su propio registro (ArqueoCaja), no es un movimiento a mano",
  "app/api/pos-ventas/turnos/cerrar/route.js":
    "el movimiento automático del cierre de un turno: lo decide el cierre, no una persona cargando plata",
  "lib/finanzas/salidaDelPago.js":
    "la salida de caja de un gasto o un pago a proveedor: el Gasto, el PagoGasto y el PagoProveedor ya quedan en la Bitácora por el interceptor",
  "lib/clientes/cobroDeFiadoServer.js":
    "el ingreso de un fiado cobrado en efectivo: el cobro queda en la cuenta corriente del cliente con quién, cuándo y con qué medio, atado a este ingreso por id",
  "app/api/pos-ventas/corregir-simple/[id]/route.js":
    "la corrección simple ya escribe su fila (tx.auditoriaBitacora.create) desde antes; la tanda pedía la completa",
  "lib/transferencias/aplicarCorreccionEconomica.js":
    "la corrección económica de una transferencia: no es una de las nueve operaciones de la tanda",
  "app/api/compras-proveedor/comprobantes/desde-datos/route.js":
    "borra el comprobante que ella misma acaba de crear cuando la lectura sale duplicada o falla: deshace su propio alta, no borra uno existente",
  "app/api/compras-proveedor/comprobantes/unir/route.js":
    "unir hojas: borra las hojas absorbidas, ya vacías; todo su contenido pasa al comprobante que queda",
  "lib/compras-proveedor/comprobante/fusionarHojas.js":
    "ídem: las hojas restantes ya no tienen fotos ni productos, todo está en el destino",
  "lib/compras-proveedor/comprobante/lecturaEnSegundoPlano.js":
    "marca el estado de lectura de un comprobante en segundo plano; no lo anula una persona",
  "app/api/admin/reset-operativo/route.js":
    "el reseteo operativo del admin borra todas las tablas operativas; no es una operación del día",
});

function archivosConFirma(firma) {
  const salida = execFileSync(
    "git",
    ["grep", "-lE", "--untracked", firma.source.replace(/\\\(/g, "\\("), "--", "app", "lib", ":!*.test.mjs"],
    { cwd: RAIZ, encoding: "utf8" }
  );
  return salida.split("\n").filter(Boolean);
}

export function censo({ archivosPorFirma, operaciones = OPERACIONES, exentos = EXENTOS, leerFuente = leer }) {
  const declarados = new Set(operaciones.map((o) => o.archivo));
  const problemas = [];
  const vistos = new Set();
  for (const [firma, archivos] of archivosPorFirma) {
    for (const rel of archivos) {
      // Que la firma esté en código y no solo en un comentario.
      if (!firma.test(sinComentarios(leerFuente(rel)))) continue;
      vistos.add(rel);
      if (!declarados.has(rel) && !exentos[rel]) problemas.push(`${rel}: escribe con ${firma} sin registrar en la Bitácora ni estar exento con motivo`);
    }
  }
  for (const rel of Object.keys(exentos)) if (!vistos.has(rel)) problemas.push(`${rel}: el exento ya no escribe con ninguna firma; sacarlo`);
  return problemas;
}

test("nadie más escribe con las firmas de estas operaciones sin registrar ni estar exento", () => {
  const archivosPorFirma = FIRMAS.map((f) => [f, archivosConFirma(f)]);
  assert.ok(archivosPorFirma.flatMap(([, a]) => a).length > 15, "el censo no encontró casi nada: ¿cambió cómo se enumera?");
  assert.deepEqual(censo({ archivosPorFirma }), []);
});

test("cada exento tiene motivo escrito", () => {
  for (const [rel, motivo] of Object.entries(EXENTOS)) assert.ok(motivo.length > 30, rel);
});

// ── CONTRAPRUEBAS ──────────────────────────────────────────────────────────

test("CONTRAPRUEBA: sacar el registro de una operación real la pone roja; en un comentario no cuenta", () => {
  const op = OPERACIONES.find((o) => o.punto === 6);
  const real = leer(op.archivo);
  assert.deepEqual(faltantes(op.archivo, real, op), []);
  const sinRegistro = real.replace("await registrarEnBitacora(tx, {", "await (async () => {})(tx, {");
  assert.notEqual(sinRegistro, real, "el reemplazo tiene que tocar algo");
  assert.deepEqual(faltantes(op.archivo, sinRegistro, op), [`${op.archivo}: ${op.escritura} sin registro en su transacción`]);
  // El nombre en un comentario no lo salva.
  const enComentario = sinRegistro.replace("await (async () => {})(tx, {", "// registrarEnBitacora(tx\n await (async () => {})(tx, {");
  assert.deepEqual(faltantes(op.archivo, enComentario, op), [`${op.archivo}: ${op.escritura} sin registro en su transacción`]);
});

test("CONTRAPRUEBA: una escritura fuera de la transacción, o un registro en OTRA transacción, es rojo", () => {
  const op = { escritura: /tx\.cosa\.delete\(/, accion: "x.borrar" };
  const fuera = `const r = "x.borrar"; await tx.cosa.delete({});`;
  assert.deepEqual(faltantes("x.js", fuera, op), ["x.js: /tx\\.cosa\\.delete\\(/ fuera de una transacción"]);
  const otra = `"x.borrar"; await prisma.$transaction(async (tx) => { await tx.cosa.delete({}); });
    await prisma.$transaction(async (tx) => { await registrarEnBitacora(tx, {}); });`;
  assert.deepEqual(faltantes("x.js", otra, op), ["x.js: /tx\\.cosa\\.delete\\(/ sin registro en su transacción"]);
  const bien = `await prisma.$transaction(async (tx) => { await tx.cosa.delete({}); await registrarEnBitacora(tx, { accion: "x.borrar" }); });`;
  assert.deepEqual(faltantes("x.js", bien, op), []);
  // Y sin la acción, también.
  assert.deepEqual(faltantes("x.js", bien.replace('"x.borrar"', '"y"'), op), ['x.js: falta la acción "x.borrar"']);
});

test("CONTRAPRUEBA: un archivo nuevo con una firma y sin declarar es rojo; la firma en un comentario no cuenta", () => {
  const firma = /comprobanteProveedor\.delete(Many)?\(/;
  const fuentes = {
    "app/api/nueva/route.js": "await tx.comprobanteProveedor.delete({ where: { id } });",
    "app/api/comentada/route.js": "// tx.comprobanteProveedor.delete( no se hace acá",
  };
  const problemas = censo({
    archivosPorFirma: [[firma, Object.keys(fuentes)]],
    operaciones: [],
    exentos: {},
    leerFuente: (rel) => fuentes[rel],
  });
  assert.deepEqual(problemas, [`app/api/nueva/route.js: escribe con ${firma} sin registrar en la Bitácora ni estar exento con motivo`]);
});

// ── LOS CAMPOS ─────────────────────────────────────────────────────────────

test("lo recibido deja campo solo con diferencia y si cambió algo", () => {
  const antes = { recibido: null, recibidoUnidadesSueltas: null, motivoPrincipal: null };
  const despues = { recibido: "4", recibidoUnidadesSueltas: "0", motivoPrincipal: "Faltante" };
  assert.deepEqual(campoDeRecepcionConDiferencia({ nombre: "Coca", antes, despues, hayDiferencia: true }), {
    label: "Recibido Coca",
    antes: null,
    despues: "4 · Faltante",
  });
  // Sin diferencia, nada.
  assert.equal(campoDeRecepcionConDiferencia({ nombre: "Coca", antes, despues, hayDiferencia: false }), null);
  // Repetir lo mismo, nada.
  assert.equal(campoDeRecepcionConDiferencia({ nombre: "Coca", antes: despues, despues, hayDiferencia: true }), null);
  // Las sueltas y el detalle del motivo se leen.
  assert.equal(
    campoDeRecepcionConDiferencia({ nombre: "X", antes: despues, despues: { recibido: "4", recibidoUnidadesSueltas: "3", motivoPrincipal: "Otro", motivoDetalle: "roto" }, hayDiferencia: true }).despues,
    "4 + 3 sueltas · Otro: roto"
  );
});

test("la corrección completa cuenta cada producto y cada pago que cambió", () => {
  const campos = camposDeLaCorreccion(
    {
      agregadas: [{ nombre: "Pan", cantidad: 2, precio: 100 }],
      eliminadas: [{ nombre: "Leche", cantidad: 1, precio: 900 }],
      modificadas: [{ nombre: "Yerba", cantidadAntes: 1, precioAntes: 3000, cantidadDespues: 2, precioDespues: 3000 }],
    },
    [{ medio: "EFECTIVO", montoAntes: 3900, montoDespues: 6200 }]
  );
  assert.deepEqual(campos, [
    { label: "Producto Pan", antes: null, despues: "2 × 100" },
    { label: "Producto Leche", antes: "1 × 900", despues: null },
    { label: "Producto Yerba", antes: "1 × 3000", despues: "2 × 3000" },
    { label: "Pago efectivo", antes: "3900", despues: "6200" },
  ]);
});
