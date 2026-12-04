// Candados de la escritura del MCP, sin base.
//
// Lo que se ejerce contra Postgres —las rutas, los permisos, el aislamiento,
// los dos pasos contra datos reales, el pedido a proveedor— está en
// scripts/mcp/probarMcpContraBase.mjs. Acá van las piezas puras que deciden:
// qué se lista según la conexión, cómo se declara cada herramienta, qué es "la
// misma previsualización", el tope del código de barras y qué cambió.

import { test } from "node:test";
import assert from "node:assert/strict";

const { HERRAMIENTAS } = await import("./herramientas.js");
const { HERRAMIENTAS_ESCRITURA, ANOTACIONES_ESCRITURA, ANOTACIONES_ESCRITURA_DESTRUCTIVA, codigoQueNoEntra, cambiosEntre } = await import(
  "./herramientasEscritura.js"
);
const { herramientasDeLaConexion, anotacionesDe, instruccionesDelServidor } = await import("./servidorMcp.js");
const { huellaDePrevisualizacion, mismaPrevisualizacion, mismosArgumentos, jsonEstable } = await import("./confirmaciones.js");

test("sin escritura se listan las nueve de lectura; con escritura, además las once de escritura", () => {
  assert.equal(herramientasDeLaConexion({ puedeEscribir: false }).length, 9);
  assert.ok(herramientasDeLaConexion({ puedeEscribir: false }).every((h) => !h.permiso));
  const todas = herramientasDeLaConexion({ puedeEscribir: true });
  assert.equal(todas.length, HERRAMIENTAS.length + 11);
  assert.deepEqual(
    HERRAMIENTAS_ESCRITURA.map((h) => h.nombre).sort(),
    [
      "actualizar_costos_masivo",
      "actualizar_precios_masivo",
      "armar_pedido_deposito",
      "cambiar_costo",
      "cambiar_precio_venta",
      "crear_pedido_proveedor",
      "crear_producto",
      "deshacer_division_renglon",
      "dividir_renglon_recepcion",
      "editar_producto",
      "preparar_recepcion_factura",
    ]
  );
});

test("cada herramienta de escritura pide el mismo permiso que su pantalla", () => {
  const permisos = Object.fromEntries(HERRAMIENTAS_ESCRITURA.map((h) => [h.nombre, h.permiso]));
  assert.deepEqual(permisos, {
    crear_producto: "productos.crear",
    editar_producto: "productos.editar",
    cambiar_costo: "productos.editar",
    cambiar_precio_venta: "productos.editar",
    actualizar_costos_masivo: "productos.editar",
    actualizar_precios_masivo: "productos.editar",
    crear_pedido_proveedor: "compras.crear",
    // La de "Recibir mercadería": vincular y leer piden compras.recibir. El
    // pedido vacío que la sostiene lo crea la ruta de crear, que además exige
    // compras.crear por su cuenta, igual que "Llegó algo sin pedido" en pantalla.
    preparar_recepcion_factura: "compras.recibir",
    // Dividir y deshacer escriben sobre la misma recepción preparada.
    dividir_renglon_recepcion: "compras.recibir",
    deshacer_division_renglon: "compras.recibir",
    // El de cargar productos en la pantalla de Pedidos (set-cantidad).
    armar_pedido_deposito: "pedidos.editar",
  });
});

test("ninguna de escritura es de solo lectura; las que pisan datos son destructivas; ninguna recibe el grupo", () => {
  assert.equal(ANOTACIONES_ESCRITURA.readOnlyHint, false);
  assert.equal(ANOTACIONES_ESCRITURA_DESTRUCTIVA.destructiveHint, true);
  for (const h of HERRAMIENTAS_ESCRITURA) {
    const a = anotacionesDe(h);
    assert.equal(a.readOnlyHint, false, h.nombre);
    assert.equal(a.idempotentHint, false, h.nombre);
    assert.equal(a.destructiveHint, h.destructiva, h.nombre);
    for (const arg of Object.keys(h.argumentos)) assert.doesNotMatch(arg, /grupo|empresa/i, `${h.nombre}.${arg}`);
  }
  assert.equal(anotacionesDe(HERRAMIENTAS[0]).readOnlyHint, true);
  // Y la contraprueba de la regla: crear no pisa nada, cambiar un costo sí.
  assert.equal(anotacionesDe(HERRAMIENTAS_ESCRITURA.find((h) => h.nombre === "crear_producto")).destructiveHint, false);
  assert.equal(anotacionesDe(HERRAMIENTAS_ESCRITURA.find((h) => h.nombre === "cambiar_costo")).destructiveHint, true);
});

test("las masivas tienen confirmacionId; las de un producto no", () => {
  for (const h of HERRAMIENTAS_ESCRITURA) {
    const masiva = h.nombre.endsWith("_masivo");
    assert.equal("confirmacionId" in h.argumentos, masiva, h.nombre);
  }
});

test("las instrucciones mencionan la escritura solo si se puede escribir", () => {
  assert.doesNotMatch(instruccionesDelServidor(false), /ESCRIBEN/);
  assert.match(instruccionesDelServidor(true), /ESCRIBEN/);
});

test("la huella de una previsualización: el orden no importa, un centavo sí", () => {
  const a = [
    { productoBaseId: 2, costoAnterior: 100, costoNuevo: 110, ventaAnterior: 150, ventaNueva: 165 },
    { productoBaseId: 1, costoAnterior: "50.00", costoNuevo: 55, ventaAnterior: 75, ventaNueva: 82.5 },
  ];
  const b = [a[1], a[0]];
  assert.ok(mismaPrevisualizacion(a, b));
  assert.ok(!mismaPrevisualizacion(a, [a[0], { ...a[1], ventaNueva: 82.51 }]));
  assert.ok(!mismaPrevisualizacion(a, [a[0]]), "un producto menos no es lo mismo");
  // El margen masivo trae precioCosto en vez de costoAnterior/costoNuevo.
  assert.deepEqual(huellaDePrevisualizacion([{ productoBaseId: 3, precioCosto: 10, ventaAnterior: 10, ventaNueva: 14 }]), [[3, 1000, 1000, 1000, 1400]]);
});

test("los argumentos se comparan sin el id y sin importar el orden de las claves (jsonb las reordena)", () => {
  const guardados = JSON.parse(jsonEstable({ proveedorId: 1, aumento: { valor: 10, tipo: "porcentaje" } }));
  assert.ok(mismosArgumentos(guardados, { aumento: { tipo: "porcentaje", valor: 10 }, proveedorId: 1, confirmacionId: "x" }));
  assert.ok(!mismosArgumentos(guardados, { aumento: { tipo: "porcentaje", valor: 11 }, proveedorId: 1, confirmacionId: "x" }));
  assert.ok(!mismosArgumentos(guardados, { aumento: { tipo: "porcentaje", valor: 10 }, proveedorId: 1, precioVenta: "mantener" }));
});

test("el tope del código de barras es el del formulario: 16 al escribir, y un código viejo más largo se puede editar sin crecer", () => {
  assert.equal(codigoQueNoEntra({ codigo_barra: "1234567890123456" }), null);
  assert.match(codigoQueNoEntra({ codigo_barra: "12345678901234567" }), /16/);
  assert.match(codigoQueNoEntra({ codigo_barra_secundario: "12345678901234567" }), /16/);
  const viejo = { codigo_barra: "12345678901234567890" };
  assert.equal(codigoQueNoEntra({ codigo_barra: "1234567890123456789" }, viejo), null, "acortar uno viejo se puede");
  assert.match(codigoQueNoEntra({ codigo_barra: "123456789012345678901" }, viejo), /16/, "agrandarlo no");
  assert.equal(codigoQueNoEntra({ ...viejo, nombre: "otro" }, viejo), null, "no tocarlo no lo valida");
});

test("cambiosEntre dice qué campo cambió, de qué a qué, y no confunde '100.00' con 100", () => {
  const antes = { nombre: "A", precioCosto: "100.00", precioVenta: "150.00", sku: null, activo: true };
  const despues = { nombre: "A", precioCosto: "200.00", precioVenta: "150.00", sku: "", activo: true };
  assert.deepEqual(cambiosEntre(antes, despues), [{ campo: "precioCosto", antes: 100, despues: 200 }]);
});
