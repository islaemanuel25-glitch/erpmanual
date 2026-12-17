// Candados de la escritura del MCP, sin base.
//
// Lo que se ejerce contra Postgres —las rutas, los permisos, el aislamiento,
// los dos pasos contra datos reales, el pedido a proveedor— está en las
// suites `scripts/pruebas-db/mcp*.mjs` (el probador viejo,
// scripts/mcp/probarMcpContraBase.mjs, se borró el 2026-12-10). Acá van las piezas puras que deciden:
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

test("sin escritura se listan las catorce de lectura; con escritura, además las veintidós de escritura", () => {
  // Catorce: consultar_caja y consultar_auditoria_caja entraron el 2026-12-05.
  // Quince: consultar_historial_precios (tanda 10, 2026-12-06).
  // Dieciséis: listar_productos_proveedor (2026-12-07).
  // Diecisiete: consultar_codigos_proveedor (2026-12-07).
  // Dieciocho: consultar_historial_producto (2026-12-08).
  // Veintiuna: las tres de diagnóstico (consultar_errores_sistema,
  // consultar_llamadas_mcp y ejecutar_chequeos_salud, 2026-12-08).
  // Veintitrés: consultar_control_stock y consultar_historial_controles
  // (2026-12-09). Veintiséis: consultar_pedidos_proveedor,
  // consultar_faltantes_proveedor y consultar_cuenta_corriente_proveedor
  // (2026-12-10). Veintisiete: analizar_ventas_por_medio_pago (2026-12-12).
  // Veintiocho: consultar_recepcion_preparada (2026-12-16).
  // Veintinueve: consultar_stock_valorizado (2026-12-16). Treinta:
  // consultar_auditoria_stock (2026-12-16). Treinta y una:
  // consultar_anomalias_operativas (2026-12-17).
  assert.equal(herramientasDeLaConexion({ puedeEscribir: false }).length, 31);
  assert.ok(herramientasDeLaConexion({ puedeEscribir: false }).every((h) => !h.permiso));
  const todas = herramientasDeLaConexion({ puedeEscribir: true });
  // Dieciocho: contar_stock, registrar_gasto, registrar_pago_proveedor y
  // procesar_lista_precios entraron el 2026-12-05. Y las cuatro de deshacer
  // (descartar, anular, cancelar, borrar), el mismo día. Y las cuatro de
  // anular con compensación (tanda 7), también. Y anular_gasto y
  // anular_pago_proveedor (tanda 9, 2026-12-06). Y deshacer_cambio_precio
  // (tanda 10, el mismo día). Y las tres de la sesión de prueba
  // (iniciar, consultar y cerrar_prueba_erp, 2026-12-06), que van en su
  // propia lista, HERRAMIENTAS_PRUEBA, y la afirma `sesionPrueba.test.mjs`.
  // Y revertir_prueba_erp (segunda tanda de la prueba, 2026-12-06), en la misma lista.
  // Y anular_recepcion (2026-12-07): treinta de escritura.
  // Y desde el 2026-12-07 cada una de dos pasos se publica separada: además
  // de ella, su previsualizar_<nombre> (`lib/mcp/dosPasos.js`). Son diecinueve.
  // Y corregir_codigo_proveedor y deshacer_correccion_codigo (2026-12-07), las
  // dos de dos pasos: treinta y dos de escritura y veintiuna previsualizaciones.
  // Y cambiar_presentacion y deshacer_cambio_presentacion (2026-12-08), dos de
  // dos pasos más: treinta y cuatro y veintitrés.
  // Y unificar_productos y deshacer_unificacion (2026-12-08), dos de dos pasos
  // más: treinta y seis y veinticinco.
  // Y configurar_limites_stock, deshacer_limites_stock y
  // finalizar_control_stock (2026-12-09), tres de dos pasos más: treinta y
  // nueve y veintiocho.
  // Y editar_pedido_proveedor, cambiar_estado_pedido_proveedor y
  // confirmar_recepcion (2026-12-10), tres de dos pasos más: cuarenta y dos y
  // treinta y una.
  // Y cambiar_configuracion_operativa y deshacer_cambio_configuracion_operativa
  // (2026-12-15), dos de dos pasos más: cuarenta y cuatro y treinta y tres.
  // Y reprocesar_macheo_recepcion (2026-12-16), una de dos pasos más:
  // cuarenta y cinco y treinta y cuatro.
  // Y editar_renglon_recepcion y deshacer_edicion_renglon_recepcion (DAB
  // #1104, 2026-12-16), dos de dos pasos más: cuarenta y siete y treinta y seis.
  const previsualizaciones = todas.filter((h) => h.previsualizaPara);
  assert.equal(previsualizaciones.length, 36);
  assert.equal(todas.length, HERRAMIENTAS.length + 47 + 4 + 36);
  for (const p of previsualizaciones) {
    const aplica = todas.find((h) => h.nombre === p.previsualizaPara);
    assert.ok(aplica, `${p.nombre} sin la herramienta que aplica`);
    assert.equal(p.nombre, `previsualizar_${aplica.nombre}`);
    assert.equal(aplica.aplicaDosPasos, true, aplica.nombre);
  }
  assert.deepEqual(
    HERRAMIENTAS_ESCRITURA.map((h) => h.nombre).sort(),
    [
      "actualizar_costos_masivo",
      "actualizar_precios_masivo",
      "anular_gasto",
      "anular_pago_proveedor",
      "anular_pedido_proveedor",
      "anular_recepcion",
      "anular_venta",
      "armar_carrito_pos",
      "armar_pedido_deposito",
      "borrar_recepcion_preparada",
      "cambiar_configuracion_operativa",
      "cambiar_costo",
      "cambiar_estado_pedido_proveedor",
      "cambiar_precio_venta",
      "cambiar_presentacion",
      "cancelar_pedido_deposito",
      "cancelar_transferencia",
      "configurar_limites_stock",
      "confirmar_recepcion",
      "contar_stock",
      "corregir_codigo_proveedor",
      "crear_pedido_proveedor",
      "crear_producto",
      "descartar_venta_en_espera",
      "deshacer_cambio_configuracion_operativa",
      "deshacer_cambio_precio",
      "deshacer_cambio_presentacion",
      "deshacer_conteo",
      "deshacer_correccion_codigo",
      "deshacer_division_renglon",
      "deshacer_edicion_renglon_recepcion",
      "deshacer_limites_stock",
      "deshacer_lista_proveedor",
      "deshacer_unificacion",
      "dividir_renglon_recepcion",
      "editar_pedido_proveedor",
      "editar_producto",
      "editar_renglon_recepcion",
      "editar_venta_en_espera",
      "finalizar_control_stock",
      "preparar_pedido_deposito",
      "preparar_recepcion_factura",
      "procesar_lista_precios",
      "registrar_gasto",
      "registrar_pago_proveedor",
      "reprocesar_macheo_recepcion",
      "unificar_productos",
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
    // El de editar producto: es la ruta por la que escribe.
    deshacer_cambio_precio: "productos.editar",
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
    // El de guardar lo preparado en la pantalla del depósito (detalle/editar).
    preparar_pedido_deposito: "pos_transferencias.enviar",
    // El de vender en la caja: la venta en espera la retoma esa caja.
    armar_carrito_pos: "pos.usar",
    // Editarla, el mismo: es la misma venta en espera de esa caja.
    editar_venta_en_espera: "pos.usar",
    // El de "Aceptar" en la tarjeta del Control de stock (control/conteos).
    contar_stock: "stock.control.contar",
    // El de "Nuevo gasto" en Finanzas → Gastos (POST /api/finanzas/gastos).
    registrar_gasto: "finanzas.gastos.registrar",
    // El de "Registrar pago" en Pagos a proveedores (POST .../[cuentaId]/pagos).
    registrar_pago_proveedor: "finanzas.pagos_proveedores.registrar",
    // El de "Importar lista" y "Aplicar" en Listas de proveedor.
    procesar_lista_precios: "proveedores.listas",
    // Las de deshacer, el de la ruta de cada botón: descartar es de la caja,
    // anular el de crear el pedido, borrar es parte de recibir, y cancelar el
    // del local (pedidos.editar) o el del depósito (el de despachar).
    descartar_venta_en_espera: "pos.usar",
    anular_pedido_proveedor: "compras.crear",
    cancelar_pedido_deposito: ["pedidos.editar", "pos_transferencias.enviar"],
    borrar_recepcion_preparada: "compras.recibir",
    // Las de anular con compensación, el de la ruta de cada botón. Anular una
    // venta de turno cerrado pide además ventas.corregir_turno_cerrado, y lo
    // pregunta la ruta.
    anular_venta: "ventas.corregir_completa",
    cancelar_transferencia: "transferencias.cancelar",
    deshacer_lista_proveedor: "proveedores.listas",
    deshacer_conteo: "stock.control.contar",
    // Las de anular gastos y pagos (tanda 9): el de escribir del módulo. La
    // caja cerrada pide además ventas.corregir_turno_cerrado, y lo decide el plan.
    anular_gasto: "finanzas.gastos.registrar",
    anular_pago_proveedor: "finanzas.pagos_proveedores.registrar",
    // Anular una recepción: el de recibir mercadería. La ruta exige además
    // compras.revisar (el de corregir lo recibido), y lo pregunta ella.
    anular_recepcion: "compras.recibir",
    // Los códigos del proveedor: el de crear, editar y dar de baja un código
    // desde Productos (`/api/productos/codigos-proveedor/*`).
    corregir_codigo_proveedor: "productos.editar",
    deshacer_correccion_codigo: "productos.editar",
    // La presentación: el de editar productos. Editar el costo no es un permiso
    // aparte: es ser el dueño de la ficha, y lo decide el plan.
    cambiar_presentacion: "productos.editar",
    deshacer_cambio_presentacion: "productos.editar",
    // La configuración operativa: el de editar productos, el mismo con que el
    // formulario la guarda; ser dueño de la ficha lo decide el plan.
    cambiar_configuracion_operativa: "productos.editar",
    deshacer_cambio_configuracion_operativa: "productos.editar",
    // Unificar duplicados: el de editar productos. Ser dueño de las fichas lo
    // decide el plan, igual que en la presentación.
    unificar_productos: "productos.editar",
    deshacer_unificacion: "productos.editar",
    // Los límites: el del modal de Límites de Stock (`ajustar`, modo limites).
    configurar_limites_stock: "stock.editar",
    deshacer_limites_stock: "stock.editar",
    // Terminar el control: el de "Terminar control" (control/terminar).
    finalizar_control_stock: "stock.control.gestionar",
    // Editar y confirmar o enviar un pedido: el de las rutas de los botones
    // (editar-item, agregar-item, eliminar-item, confirmar, marcar-enviado).
    editar_pedido_proveedor: "compras.crear",
    cambiar_estado_pedido_proveedor: "compras.crear",
    // Confirmar la recepción: el de la pantalla de Recibir mercadería y de
    // aceptar un precio. La ruta de recibir exige además compras.crear, y lo
    // pregunta ella.
    confirmar_recepcion: "compras.recibir",
    // Reprocesar el macheo de una recepción preparada (2026-12-16): el mismo
    // de Recibir mercadería, que lo corre al abrir el pedido (`recalcular`).
    reprocesar_macheo_recepcion: "compras.recibir",
    // Editar en qué factura el proveedor un renglón de una recepción
    // preparada, y deshacerlo (DAB #1104): el de la hoja de Corregir.
    editar_renglon_recepcion: "compras.recibir",
    deshacer_edicion_renglon_recepcion: "compras.recibir",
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

// Las de dos pasos son las masivas y, desde el 2026-12-05, contar_stock (un
// conteo corrige el stock en el momento) y registrar_gasto (puede sacar plata
// de una caja), y registrar_pago_proveedor (también), y procesar_lista_precios
// (escribe costos y precios de venta del catálogo).
// Y las cuatro de deshacer: borran o anulan lo que existía.
const DE_DOS_PASOS = new Set([
  "contar_stock",
  "registrar_gasto",
  "registrar_pago_proveedor",
  "procesar_lista_precios",
  "descartar_venta_en_espera",
  "anular_pedido_proveedor",
  "cancelar_pedido_deposito",
  "borrar_recepcion_preparada",
  // Y las de anular con compensación: revierten stock o plata.
  "anular_venta",
  "cancelar_transferencia",
  "deshacer_lista_proveedor",
  "deshacer_conteo",
  // Y las de anular gastos y pagos (tanda 9): devuelven plata a una caja.
  "anular_gasto",
  "anular_pago_proveedor",
  // Y deshacer un cambio de precio (tanda 10): vuelve costos y precios atrás.
  "deshacer_cambio_precio",
  // Y anular una recepción confirmada (2026-12-07): stock, costos y deuda.
  "anular_recepcion",
  // Y corregir los códigos del proveedor y deshacer una corrección
  // (2026-12-07): cambian a qué producto machea la próxima factura.
  "corregir_codigo_proveedor",
  "deshacer_correccion_codigo",
  // Y cambiar la presentación de productos y deshacer el cambio (2026-12-08):
  // reescriben costos, precios y, en una corrección por bultos, el stock.
  "cambiar_presentacion",
  "deshacer_cambio_presentacion",
  // Y unificar productos duplicados y deshacer la unificación (2026-12-08):
  // mueven stock entre productos, códigos de barras y vínculos del proveedor.
  "unificar_productos",
  "deshacer_unificacion",
  // Y los límites de stock en lote, su deshacer y terminar el Control de
  // stock (2026-12-09): escriben límites o ponen stock en cero.
  "configurar_limites_stock",
  "deshacer_limites_stock",
  "finalizar_control_stock",
  // Y las de Compras (2026-12-10): editar un pedido y cambiarle el estado
  // muestran el antes y el después; confirmar una recepción mueve stock,
  // costos, precios y deuda.
  "editar_pedido_proveedor",
  "cambiar_estado_pedido_proveedor",
  "confirmar_recepcion",
  // Y cambiar la configuración operativa y deshacerla (2026-12-15): cambian
  // cómo se lee una recepción, una transferencia o una venta del producto.
  "cambiar_configuracion_operativa",
  "deshacer_cambio_configuracion_operativa",
  // Y reprocesar el macheo de una recepción preparada (2026-12-16): ata
  // renglones del papel a productos y crea las líneas del pedido que los reciben.
  "reprocesar_macheo_recepcion",
  // Y editar la lectura de renglones de una recepción preparada y deshacerla
  // (DAB #1104, 2026-12-16): cambian cuánto entra y a qué costo al confirmar.
  "editar_renglon_recepcion",
  "deshacer_edicion_renglon_recepcion",
]);

test("las de anular con compensación dicen que revierten stock o plata y que se confirma con el usuario antes del segundo paso", () => {
  for (const nombre of ["anular_venta", "cancelar_transferencia", "deshacer_lista_proveedor", "deshacer_conteo", "anular_gasto", "anular_pago_proveedor", "anular_recepcion"]) {
    const h = HERRAMIENTAS_ESCRITURA.find((x) => x.nombre === nombre);
    assert.equal(h.destructiva, true, nombre);
    assert.match(h.descripcion, /REVIERTE STOCK O PLATA/, nombre);
    assert.match(h.descripcion, /confirmá con el usuario antes del segundo paso/, nombre);
    assert.ok("motivo" in h.argumentos, nombre);
  }
  // Y las que tienen el motivo obligatorio lo dicen.
  for (const nombre of ["anular_venta", "cancelar_transferencia", "anular_gasto", "anular_pago_proveedor", "anular_recepcion"]) {
    const h = HERRAMIENTAS_ESCRITURA.find((x) => x.nombre === nombre);
    assert.match(h.argumentos.motivo.description, /OBLIGATORIO/, nombre);
  }
});

test("las de deshacer son destructivas y lo dicen, con la confirmación del usuario antes del segundo paso", () => {
  for (const nombre of ["descartar_venta_en_espera", "anular_pedido_proveedor", "cancelar_pedido_deposito", "borrar_recepcion_preparada"]) {
    const h = HERRAMIENTAS_ESCRITURA.find((x) => x.nombre === nombre);
    assert.equal(h.destructiva, true, nombre);
    assert.match(h.descripcion, /DESTRUCTIVA/, nombre);
    assert.match(h.descripcion, /confirmá con el usuario antes del segundo paso/, nombre);
    assert.ok("motivo" in h.argumentos, nombre);
  }
});

test("las masivas, contar_stock, registrar_gasto, registrar_pago_proveedor, procesar_lista_precios y las de deshacer tienen confirmacionId; las demás no", () => {
  for (const h of HERRAMIENTAS_ESCRITURA) {
    const dosPasos = h.nombre.endsWith("_masivo") || DE_DOS_PASOS.has(h.nombre);
    assert.equal("confirmacionId" in h.argumentos, dosPasos, h.nombre);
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

// ── PREPARAR EL PEDIDO EN EL DEPÓSITO ──────────────────────────────────────
// Lo que va contra la base —las rutas, los dos depósitos, el stock— lo
// ejercía scripts/mcp/probarMcpContraBase.mjs, borrado el 2026-12-10 porque no
// corría en `test:db` ni en CI. Acá, lo que esa prueba no podía
// ejercer con datos: dos pedidos pendientes del mismo local (el módulo
// Pedidos suma al que ya está enviado, así que la base no los produce), con la
// forma en que los lista `solicitados`.

const { pedidoPendienteDelLocal, yaQuedaAsi } = await import("./herramientasEscritura.js");

const solicitado = (id, destinoId) => ({
  id, origenId: 1, origenNombre: "Depósito Central", destinoId, destinoNombre: "Local 3",
  solicitadoAt: "2026-12-04T12:00:00.000Z", itemCount: 4, solicitadoPorNombre: "pedidor", revisados: 0, depositoEmpezo: false,
});

test("preparar pedido: el pedido pendiente de un local; con más de uno vuelve la lista y no elige", () => {
  assert.deepEqual(pedidoPendienteDelLocal([solicitado(10, 3), solicitado(11, 4)], 3), { posId: 10 });
  const varios = pedidoPendienteDelLocal([solicitado(10, 3), solicitado(12, 3), solicitado(11, 4)], 3);
  assert.equal(varios.posId, undefined, "eligió un pedido");
  assert.equal(varios.respuesta.datos.elegirPedido, true);
  assert.deepEqual(varios.respuesta.datos.pedidos.map((x) => x.pedido), [10, 12]);
  assert.equal(pedidoPendienteDelLocal([solicitado(11, 4)], 3).respuesta.status, 404);
});

test("preparar pedido: marcar lo mismo no reescribe; otra cantidad, otro reemplazo o desmarcar sí", () => {
  // Con la forma de `/api/pos-transferencias/detalle`.
  const decidida = { sugerido: 2, preparado: 2, unidadSugerida: "BULTO", unidadPreparada: "BULTO", revisadoEn: "2026-12-04T12:00:00.000Z", reemplazo: null };
  assert.equal(yaQuedaAsi(decidida, { preparado: 2, unidadPreparada: "BULTO" }), true);
  assert.equal(yaQuedaAsi(decidida, { preparado: 1, unidadPreparada: "BULTO" }), false);
  assert.equal(yaQuedaAsi(decidida, { preparado: 2, unidadPreparada: "UNIDAD" }), false);
  assert.equal(yaQuedaAsi(decidida, { preparado: 2, unidadPreparada: "BULTO", reemplazoProductoId: 9 }), false);
  assert.equal(yaQuedaAsi(decidida, { pendiente: true }), false);
  const pendiente = { ...decidida, preparado: 0, revisadoEn: null, unidadPreparada: "BULTO" };
  assert.equal(yaQuedaAsi(pendiente, { pendiente: true }), true);
  assert.equal(yaQuedaAsi(pendiente, { preparado: 2, unidadPreparada: "BULTO" }), false, "lo pendiente no estaba decidido");
  const noHay = { ...decidida, preparado: 0, unidadPreparada: "BULTO" };
  assert.equal(yaQuedaAsi(noHay, { preparado: 0, unidadPreparada: "UNIDAD" }), true, "0 en bultos y 0 en unidades son el mismo No hay");
});

test("cambiosEntre dice qué campo cambió, de qué a qué, y no confunde '100.00' con 100", () => {
  const antes = { nombre: "A", precioCosto: "100.00", precioVenta: "150.00", sku: null, activo: true };
  const despues = { nombre: "A", precioCosto: "200.00", precioVenta: "150.00", sku: "", activo: true };
  assert.deepEqual(cambiosEntre(antes, despues), [{ campo: "precioCosto", antes: 100, despues: 200 }]);
});
