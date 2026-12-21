// LAS HERRAMIENTAS QUE ESCRIBEN EN LOTE, AL MÁXIMO DE SU ESQUEMA, CONTRA EL
// TOPE DE SUS TRANSACCIONES (2026-12-09).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/topesDeTransaccion.mjs
//
// corregir_codigo_proveedor venció en producción con 16 operaciones: tardaba
// casi un segundo por operación adentro de una transacción con el tope de 5 s
// de Prisma, y ningún candado lo vio porque las pruebas corrían con dos o tres
// operaciones y un proveedor de diez códigos. Ésta corre cada herramienta con
// la mayor cantidad que su esquema deja pedir, sobre datos del tamaño de los
// de verdad, cuenta el trabajo de cada transacción interactiva que abre
// (`lib/medirTransacciones.mjs`: sentencias, filas y llamadas de la app), lo
// pasa a milisegundos con costos calibrados en la sesión de desarrollo
// (`COSTO_MS`) y FALLA si alguna pasa de la mitad de su propio tope: la mitad
// es el margen para una máquina más cargada que ésta. Hasta el 2026-12-21 se
// cronometraba, y el cronómetro medía también la carga de la máquina: en CI,
// con las pruebas en paralelo, la misma corrida sana podía tardar el doble.
//
// Cada herramienta, con su máximo:
//   · corregir_codigo_proveedor: 100 operaciones sobre 1.500 vínculos como Arcor;
//   · deshacer_correccion_codigo: el deshacer de esas 100;
//   · actualizar_costos_masivo y actualizar_precios_masivo: 500 productos;
//   · crear_pedido_proveedor: 300 renglones;
//   · editar_pedido_proveedor: 300 cambios y 300 altas, y 300 bajas;
//   · cambiar_estado_pedido_proveedor y confirmar_recepcion: 300 renglones;
//   · armar_pedido_deposito: 100 renglones;
//   · contar_stock: 200 renglones; deshacer_conteo: 100 productos;
//   · unificar_productos y su deshacer: 10 duplicados;
//   · cambiar_presentacion y su deshacer: 100 productos;
//   · finalizar_control_stock poniendo en cero el local entero, y su deshacer;
//   · configurar_limites_stock y su deshacer: 500 productos.
//
// Lo medido, y lo que NO corre acá y por qué, está en
// `docs/architecture/topes-de-transaccion.md`.
//
// La siembra va directo, como en las demás pruebas del MCP. NO se corre contra
// producción: `clientePrisma.mjs` en ESCRITURA exige host local y NODE_ENV
// distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";
import { medirTransacciones } from "./lib/medirTransacciones.mjs";
import { contadorDeConsultas } from "./lib/contadorDeConsultas.mjs";
import { contadorDeLlamadas } from "./lib/contadorDeLlamadas.mjs";

// Los dos clientes —el de la app y el de la prueba— hablan con Postgres a
// través del contador, que cuenta las sentencias y las filas. La URL se cambia
// ANTES de importar la app, que arma su cliente al cargarse; y el contador de
// llamadas arranca antes también, así cada función de la app se compila
// contando.
const consultas = await contadorDeConsultas(process.env.DATABASE_URL);
process.env.DATABASE_URL = consultas.url;
const c = await crearClientePrisma({ nivel: ESCRITURA, url: consultas.url });
const llamadas = await contadorDeLlamadas();
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-topes-de-transaccion-0123456789abcd";

const { default: prismaDeLaApp } = await import("../../lib/prisma.js");
const { ejecutarHerramienta, herramientasDeLaConexion } = await import("../../lib/mcp/servidorMcp.js");
const { leerUsuario } = await import("../../lib/mcp/oauthServidor.js");
const { OPCIONES_TX_CIERRE_CON_PRECIOS } = await import("../../lib/compras-proveedor/recepcion/cierreConPrecios.js");

// ═══════════════════════════════════════════════════════════════════════════
// ARNÉS
// ═══════════════════════════════════════════════════════════════════════════

let pasadas = 0;
const fallas = [];
let seccionActual = "";
const seccion = (t) => { seccionActual = t; console.log(`\n── ${t} ${"─".repeat(Math.max(0, 62 - t.length))}`); };
function ok(t, cond, d = "falló") {
  if (cond) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`[${seccionActual}] ${t} — ${d}`); console.log(`  ✗ ${t} — ${d}`); }
}
function requerir(t, cond, d = "") {
  ok(t, cond, d);
  if (!cond) throw new Error(`requisito: ${t} — ${d}`);
}

const ORIGEN = "http://ci";
const CONEXION = 8211;
const HERRAMIENTA = Object.fromEntries(herramientasDeLaConexion({ puedeEscribir: true }).map((h) => [h.nombre, h]));
const RAIZ = new URL("../../", import.meta.url).href;
const medidor = medirTransacciones({
  clientes: [prismaDeLaApp, c],
  consultas,
  llamadas,
  carpetas: [`${RAIZ}lib/`, `${RAIZ}app/`],
});
const volcado = [];

async function llamar(nombre, usuario, args) {
  const u = await leerUsuario(c, usuario.id);
  const r = await ejecutarHerramienta(HERRAMIENTA[nombre], args, { usuario: u, clienteId: CONEXION, origen: ORIGEN, db: c });
  const texto = r.content?.[0]?.text ?? "";
  let datos = null;
  try { datos = JSON.parse(texto); } catch { datos = null; }
  return { error: r.isError === true, texto, datos };
}

// Cuánto cuesta cada unidad de trabajo, en milisegundos. Calibrado el
// 2026-12-21 en la sesión de desarrollo, quieta: mínimos cuadrados sobre las
// 620 transacciones de dos corridas de esta prueba (volcadas con
// TOPES_VOLCADO=<archivo>), redondeado hacia arriba. Con estos costos, las
// transacciones grandes estiman lo que tardaron con un error de ±25 %, salvo
// las que hacen trabajo pesado adentro de Postgres sin devolverlo (cambiar
// presentación, la mitad): ese trabajo no se cuenta, porque las filas que lee
// el servidor (`leidas` en el volcado) cambian de una corrida a otra.
//
// El veredicto es la mitad del tope, como cuando se cronometraba, pero sobre
// un número que no depende de la máquina: sentencias y filas dan idénticas en
// cada corrida, y las llamadas varían menos del 3 % (los códigos sembrados
// llevan la hora, y ordenarlos compara distinto). Lo que tardó se informa.
const COSTO_MS = { sentencia: 1, fila: 0.07, llamada: 0.00012 };
const estimado = (t) => t.sentencias * COSTO_MS.sentencia + t.filas * COSTO_MS.fila + t.llamadas * COSTO_MS.llamada;

function juzgar(etiqueta, titulo, cuantos, transacciones) {
  volcado.push(...transacciones.map((t) => ({ etiqueta, ...t })));
  ok(`${titulo}: ninguna transacción se solapa con otra, así las cuentas son de cada una`, transacciones.every((t) => !t.solapada));
  const peor = [...transacciones].sort((a, b) => estimado(b) / b.tope - estimado(a) / a.tope)[0];
  const linea = !peor ? "sin transacciones interactivas" : `peor transacción: ${peor.sentencias} sentencias, ${peor.filas} filas, ${peor.llamadas} llamadas ≈ ${Math.round(estimado(peor))} ms de ${peor.tope} ms (tardó ${Math.round(peor.ms)} ms; ${transacciones.length} transacciones)`;
  console.log(`    ${etiqueta} × ${cuantos}: ${linea}`);
  ok(`${titulo}: ninguna transacción pasa de la mitad de su tope`, transacciones.every((t) => estimado(t) <= t.tope / 2), linea);
}

/**
 * Corre la herramienta —en dos pasos si los tiene— midiendo las transacciones
 * del paso que escribe, y afirma que la peor no pasa de la mitad de su tope.
 */
async function alMaximo(nombre, usuario, args, cuantos) {
  let args2 = args;
  if (HERRAMIENTA[`previsualizar_${nombre}`]) {
    // La previsualización también puede abrir transacciones: la de
    // confirmar_recepcion ensaya el cierre entero y lo deshace (la #1074), así
    // que su tope se juzga igual, y antes del requisito por la misma razón
    // que abajo.
    const { resultado: vista, transacciones: deLaVista } = await medidor.durante(() => llamar(`previsualizar_${nombre}`, usuario, args));
    if (deLaVista.length) juzgar(`previsualizar_${nombre}`, `${nombre} (previsualización)`, cuantos, deLaVista);
    requerir(`${nombre}: previsualiza ${cuantos}`, !vista.error && !!vista.datos?.confirmacionId, vista.texto.slice(0, 400));
    args2 = { ...args, confirmacionId: vista.datos.confirmacionId };
  }
  const { resultado: hecho, transacciones } = await medidor.durante(() => llamar(nombre, usuario, args2));
  // La mitad del tope se juzga ANTES de exigir que haya aplicado: una
  // transacción que venció pasó su tope entero, y si el requisito cortaba
  // primero ese veredicto no se decía nunca. En CI, con el tope de la
  // contraprueba TT-1 en 2 s, las 100 operaciones vencían y el caso "no
  // probaba nada" por eso, no porque el candado no mirara.
  juzgar(nombre, nombre, cuantos, transacciones);
  requerir(`${nombre}: aplica ${cuantos}`, !hecho.error, hecho.texto.slice(0, 400));
  requerir(`${nombre}: abre al menos una transacción`, transacciones.length > 0, hecho.texto.slice(0, 600));
  return Object.assign(hecho, { transacciones });
}

const marca = `ci-topes-${Date.now()}`;

try {
  // ═════════════════════════════════════════════════════════════════════════
  seccion("Siembra");
  // ═════════════════════════════════════════════════════════════════════════
  const grupo = await c.grupo.create({ data: { nombre: `${marca}-grupo` } });
  await c.configuracionGrupo.create({ data: { grupoId: grupo.id, allowNegativeStock: true } });
  const local = await c.local.create({ data: { nombre: `${marca}-local`, tipo: "local" } });
  const dep = await c.local.create({ data: { nombre: `${marca}-deposito`, es_deposito: true } });
  await c.grupoLocal.create({ data: { grupoId: grupo.id, localId: local.id } });
  await c.grupoDeposito.create({ data: { grupoId: grupo.id, localId: dep.id } });
  for (const l of [local, dep]) await c.configuracionLocal.create({ data: { localId: l.id, exigirOperador: false } });
  const rolAdmin = await c.rol.create({ data: { nombre: `${marca}-admin`, permisos: ["*"] } });
  const uAdmin = await c.usuario.create({ data: { nombre: `${marca}-admin`, email: `${marca}-admin@ci.local`, passwordHash: "x", rolId: rolAdmin.id, localId: local.id, activo: true } });
  // La ficha la administra el depósito: presentación y unificación las hace él.
  const uDep = await c.usuario.create({ data: { nombre: `${marca}-admin-dep`, email: `${marca}-admin-dep@ci.local`, passwordHash: "x", rolId: rolAdmin.id, localId: dep.id, activo: true } });

  const datosProveedor = { listaAumentoEsperadoMinPct: 0, listaAumentoEsperadoMaxPct: 10, listaRecargoPct: 0, listaImpuestoAdicionalPct: 0, listaImpuestosDefinidos: true };
  const arcor = await c.proveedor.create({ data: { nombre: `${marca} Arcor`, creadoEnLocalId: dep.id, ...datosProveedor } });

  // 1.500 productos de Arcor con su vínculo de código —guardado con el prefijo
  // "10", como Arcor—, más 600 sin vínculo; todos en el local y el depósito.
  const VINCULADOS = 1500;
  const SUELTOS = 600;
  const sello = String(Date.now()).slice(-5);
  await c.productoBase.createMany({
    data: Array.from({ length: VINCULADOS + SUELTOS }, (_, i) => ({
      grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} Producto ${String(i).padStart(4, "0")}`, codigo_barra: `77${sello}${String(i).padStart(6, "0")}`,
      unidad_medida: "unidad", precio_costo: 600, precio_venta: 1000, margen: 66.67, redondeo_100: false, activo: true, proveedor_id: arcor.id,
    })),
  });
  const productos = await c.productoBase.findMany({ where: { grupoId: grupo.id }, orderBy: { id: "asc" }, select: { id: true, nombre: true, codigo_barra: true } });
  for (const l of [local, dep]) {
    await c.productoLocal.createMany({ data: productos.map((p) => ({ localId: l.id, baseId: p.id, nombre: p.nombre, activo: true, precio_costo: 600, precio_venta: 1000 })) });
    const pls = await c.productoLocal.findMany({ where: { localId: l.id, baseId: { in: productos.map((p) => p.id) } }, select: { id: true } });
    await c.stockLocal.createMany({ data: pls.map((p) => ({ localId: l.id, productoId: p.id, cantidad: 100 })) });
  }
  const codigoDe = (i) => `10${String(1000 + i).padStart(5, "0")}`;
  await c.productoCodigoProveedor.createMany({
    data: productos.slice(0, VINCULADOS).map((p, i) => ({
      grupoId: grupo.id, proveedorId: arcor.id, productoBaseId: p.id, codigoInterno: codigoDe(i), descripcionProveedor: `ARTICULO ${i}`,
      activo: true, origenAlta: "APLICACION_AUTOMATICA", metodoDeteccion: "CODIGO_EXACTO",
    })),
  });
  const vinculados = productos.slice(0, VINCULADOS);
  const sueltos = productos.slice(VINCULADOS);

  // 100 packs de 12, contados por bulto, para cambiar la presentación.
  await c.productoBase.createMany({
    data: Array.from({ length: 100 }, (_, i) => ({
      grupoId: grupo.id, creadoEnLocalId: dep.id, nombre: `${marca} Pack ${String(i).padStart(3, "0")}`, codigo_barra: `76${sello}${String(i).padStart(6, "0")}`,
      unidad_medida: "pack", factor_pack: 12, modo_stock: "BULTO", precio_costo: 12000, precio_venta: 15600, margen: 30, redondeo_100: false, activo: true, proveedor_id: arcor.id,
    })),
  });
  const packs = await c.productoBase.findMany({ where: { grupoId: grupo.id, unidad_medida: "pack" }, orderBy: { id: "asc" }, select: { id: true, nombre: true } });
  for (const l of [local, dep]) {
    await c.productoLocal.createMany({ data: packs.map((p) => ({ localId: l.id, baseId: p.id, nombre: p.nombre, activo: true, precio_costo: 12000, precio_venta: 15600 })) });
    const pls = await c.productoLocal.findMany({ where: { localId: l.id, baseId: { in: packs.map((p) => p.id) } }, select: { id: true } });
    await c.stockLocal.createMany({ data: pls.map((p) => ({ localId: l.id, productoId: p.id, cantidad: 120 })) });
  }
  ok("sembrado", packs.length === 100);

  // ═════════════════════════════════════════════════════════════════════════
  seccion("corregir_codigo_proveedor y su deshacer: 100 operaciones");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const operaciones = Array.from({ length: 100 }, (_, i) =>
      i % 2 === 0
        ? { tipo: "agregar", productoId: sueltos[i].id, codigo: `20${String(i).padStart(5, "0")}` }
        : { tipo: "quitar", productoId: vinculados[i].id, codigo: codigoDe(i) }
    );
    const hecho = await alMaximo("corregir_codigo_proveedor", uAdmin, { proveedorId: arcor.id, localId: dep.id, operaciones }, 100);
    await alMaximo("deshacer_correccion_codigo", uAdmin, { operacion: hecho.datos.operacion, localId: dep.id }, 100);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("actualizar_costos_masivo y actualizar_precios_masivo: 500 productos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const quinientos = vinculados.slice(200, 700);
    await alMaximo("actualizar_costos_masivo", uAdmin, { proveedorId: arcor.id, localId: local.id, costos: quinientos.map((p) => ({ productoId: p.id, precioCosto: 650 })) }, 500);
    await alMaximo("actualizar_precios_masivo", uAdmin, { proveedorId: arcor.id, localId: local.id, precios: quinientos.map((p) => ({ productoId: p.id, precioVenta: 1100 })) }, 500);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("crear_pedido_proveedor: 300 renglones");
  // ═════════════════════════════════════════════════════════════════════════
  {
    // Resueltos como los deja la persona después de los pendientes: el producto
    // elegido y el precio del sistema. Así el pedido se crea entero.
    // Dentro de los primeros 1.000 del catálogo: la ruta del catálogo del
    // proveedor trae como mucho 1.000 (`take: 1000`) y el resto no se puede pedir.
    const renglones = vinculados.slice(300, 600).map((p, i) => ({
      codigo: codigoDe(300 + i), descripcion: `ARTICULO ${300 + i}`, cantidad: 2, unidad: "unidad", precio: 600, precioPor: "unidad", productoId: p.id, usarPrecio: "sistema",
    }));
    const hecho = await alMaximo("crear_pedido_proveedor", uAdmin, { proveedorId: arcor.id, localId: dep.id, renglones }, 300);
    ok("crear_pedido_proveedor: el pedido se creó", hecho.datos?.creado !== false, hecho.texto.slice(0, 300));
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("editar_pedido_proveedor, cambiar_estado y confirmar_recepcion: 300 renglones");
  // ═════════════════════════════════════════════════════════════════════════
  // Sobre el borrador de 300 que dejó crear_pedido_proveedor: cada arreglo del
  // esquema de la edición a su máximo (300 cambios + 300 altas en una llamada,
  // 300 bajas en otra), después confirmarlo y enviarlo, y recibirlo con los
  // 300 renglones del papel ajustados uno por uno.
  {
    const P = await c.pedidoProveedor.findFirst({ where: { proveedorId: arcor.id, estado: "BORRADOR" }, orderBy: { id: "desc" }, select: { id: true } });
    requerir("hay un borrador de 300", !!P);
    const enElPedido = vinculados.slice(300, 600);
    const nuevos = vinculados.slice(600, 900);
    await alMaximo("editar_pedido_proveedor", uAdmin, {
      pedido: P.id, localId: dep.id,
      cambiar: enElPedido.map((p) => ({ productoId: p.id, cantidad: 3, precio: 620 })),
      agregar: nuevos.map((p) => ({ productoId: p.id, cantidad: 2 })),
    }, "300 cambios y 300 altas");
    await alMaximo("editar_pedido_proveedor", uAdmin, { pedido: P.id, localId: dep.id, quitar: nuevos.map((p) => p.id) }, "300 bajas");
    await alMaximo("cambiar_estado_pedido_proveedor", uAdmin, { pedido: P.id, localId: dep.id, estado: "enviado" }, "un pedido de 300");

    // El papel, como lo deja preparar_recepcion_factura cuando todo machea:
    // cada renglón vinculado a su línea. Sembrado directo, como en
    // mcpComprasYRecepcion.mjs: la lectura del papel es de un modelo externo.
    const detalles = await c.pedidoProveedor.findUnique({ where: { id: P.id }, select: { detalles: { select: { id: true, productoLocalId: true }, orderBy: { id: "asc" } } } });
    requerir("el pedido quedó con 300", detalles.detalles.length === 300, String(detalles.detalles.length));
    const comp = await c.comprobanteProveedor.create({ data: { grupoId: grupo.id, proveedorId: arcor.id, pedidoId: P.id, localOperativoId: dep.id, estado: "CARGADO", totalLeido: null, tipo: "X", numero: `${marca}-papel` } });
    await c.comprobanteLinea.createMany({
      data: detalles.detalles.map((d, i) => ({
        comprobanteId: comp.id, orden: i + 1, textoCrudo: `ARTICULO ${300 + i}`, cantidad: 3, netoUnitario: 630, subtotalImpreso: 1890, costoFinalRenglon: 1890,
        tipoRenglon: "MERCADERIA", productoLocalId: d.productoLocalId, pedidoDetalleId: d.id,
      })),
    });
    const hecho = await alMaximo("confirmar_recepcion", uAdmin, {
      recepcion: P.id, localId: dep.id,
      renglones: detalles.detalles.map((_, i) => ({ renglon: i + 1, costo: i % 2 === 0 ? "papel" : "erp" })),
    }, 300);
    const recibido = await c.pedidoProveedor.findUnique({ where: { id: P.id }, select: { estado: true } });
    ok("confirmar_recepcion: el pedido quedó Recibido", recibido.estado === "RECIBIDO", `${recibido.estado} — ${hecho.texto.slice(0, 200)}`);
    // ── LAS ELECCIONES Y EL CIERRE, UNA SOLA TRANSACCIÓN (2026-12-10) ──
    //
    // Con el costo elegido en cada renglón, las 300 elecciones se guardan
    // adentro del cierre: una transacción, con el tope explícito de
    // `OPCIONES_TX_CIERRE_CON_PRECIOS`. Si vuelven a ir una por una, acá
    // aparecen 150 transacciones más y el aplicar vuelve a tardar minutos.
    // Desde la #1074 (2026-12-15) la fila de la operación en la bitácora del
    // MCP también va adentro del cierre —antes abría una transacción propia
    // y quedaba escrita aunque el cierre fallara—, así que es UNA sola.
    ok(
      "confirmar_recepcion: las 300 elecciones, el cierre y la fila de la operación van en una sola transacción, con su tope",
      hecho.transacciones.length === 1 && hecho.transacciones[0].tope === OPCIONES_TX_CIERRE_CON_PRECIOS.timeout,
      hecho.transacciones.map((x) => `${Math.round(x.ms)} de ${x.tope} ms`).join(", ")
    );
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("armar_pedido_deposito: 100 renglones");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const renglones = vinculados.slice(1100, 1200).map((p) => ({ texto: p.codigo_barra, cantidad: 3 }));
    await alMaximo("armar_pedido_deposito", uAdmin, { localId: local.id, renglones }, 100);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("unificar_productos y su deshacer: 10 duplicados");
  // ═════════════════════════════════════════════════════════════════════════
  // Antes de contar: con un Control de stock abierto no se unifica. Los
  // duplicados, sin código de barras propio: la ficha guarda dos como mucho.
  {
    const [principal, ...duplicados] = sueltos.slice(500, 511);
    await c.productoBase.updateMany({ where: { id: { in: duplicados.map((p) => p.id) } }, data: { codigo_barra: null } });
    const hecho = await alMaximo("unificar_productos", uDep, { localId: dep.id, principalId: principal.id, duplicadoIds: duplicados.map((p) => p.id), motivo: "Se cargó once veces" }, 10);
    await alMaximo("deshacer_unificacion", uDep, { localId: dep.id, operacion: hecho.datos?.operacion }, 10);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("contar_stock: 200 renglones; deshacer_conteo: 100 productos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const doscientos = vinculados.slice(1200, 1400);
    await alMaximo("contar_stock", uAdmin, { localId: local.id, renglones: doscientos.map((p) => ({ texto: p.codigo_barra, cantidad: 90 })) }, 200);
    await alMaximo("deshacer_conteo", uAdmin, { localId: local.id, productos: doscientos.slice(0, 100).map((p) => ({ texto: p.codigo_barra })) }, 100);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("finalizar_control_stock poniendo en cero y su deshacer: el local entero");
  // ═════════════════════════════════════════════════════════════════════════
  // El control que abrió contar_stock, con 100 contados: terminar pone en cero
  // los otros ~2.100 del local, que es la transacción más grande de las dos.
  {
    const hecho = await alMaximo("finalizar_control_stock", uAdmin, { localId: local.id, noContados: "poner_en_cero" }, "el local");
    await alMaximo("deshacer_conteo", uAdmin, { localId: local.id, controlId: hecho.datos?.controlId ?? hecho.datos?.control?.id, todosLosPuestosEnCero: true }, "los puestos en cero");
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("configurar_limites_stock y su deshacer: 500 productos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const quinientos = sueltos.slice(0, 500);
    const hecho = await alMaximo("configurar_limites_stock", uAdmin, { localId: local.id, productos: quinientos.map((p) => ({ productoId: p.id })), minimo: { cantidad: 10 }, maximo: { cantidad: 50 } }, 500);
    await alMaximo("deshacer_limites_stock", uAdmin, { localId: local.id, operacion: hecho.datos?.operacion }, 500);
  }

  // ═════════════════════════════════════════════════════════════════════════
  seccion("cambiar_presentacion y su deshacer: 100 productos");
  // ═════════════════════════════════════════════════════════════════════════
  {
    const hecho = await alMaximo("cambiar_presentacion", uDep, { localId: dep.id, productos: packs.map((p) => ({ productoId: p.id, factorPack: 24, motivo: "cambio_proveedor" })) }, 100);
    await alMaximo("deshacer_cambio_presentacion", uDep, { localId: dep.id, operacion: hecho.datos?.operacion }, 100);
  }
} catch (e) {
  // Un requisito roto corta la prueba, pero el resumen sale igual: las
  // contrapruebas leen de él cuántas afirmaciones corrieron.
  fallas.push(`[${seccionActual}] abortó: ${e.message.slice(0, 300)}`);
} finally {
  medidor.restaurar();
  // Para recalibrar `COSTO_MS`: cada transacción con lo contado y lo que tardó.
  if (process.env.TOPES_VOLCADO) (await import("node:fs")).writeFileSync(process.env.TOPES_VOLCADO, JSON.stringify(volcado));
  await llamadas.cerrar().catch(() => {});
  // Las ubicaciones de esta prueba, apagadas: el MCP recorre las primeras 30 por nombre.
  await c.local.updateMany({ where: { nombre: { startsWith: "ci-topes-" }, activo: true }, data: { activo: false } }).catch(() => {});
  await c.$disconnect();
  await prismaDeLaApp.$disconnect().catch(() => {});
  await consultas.cerrar().catch(() => {});
}

console.log(`\nAfirmaciones que pasaron: ${pasadas}`);
console.log(`${pasadas} pasadas, ${fallas.length} fallas`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
process.exit(0);
