// GUARDAR LA FICHA NO PIERDE NINGÚN CAMPO (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- fichaSinPerderCampos
//
// El caso: al Queso Azul Vanguard se le cambió solo el costo y quedó sin peso
// promedio. El formulario no lo manda, y lo que no viajaba se guardaba vacío.
//
// Las columnas salen del esquema, no de una lista: una columna nueva pone esto
// en rojo hasta que alguna ficha la cargue (A) y el formulario la mande, o se
// anote acá por qué no (B).
//
//  A. Entre las fichas de prueba, todas las columnas tienen un valor propio.
//  B. Cada columna la manda el formulario, o se dice por qué no.
//  C. Guardar sin cambiar nada no cambia ninguna columna.
//  D. Por el chat solo cambia lo pedido.
//  E. Un cuerpo con un solo campo cambia ese campo; lo que se manda vacío, se vacía.

import { correr, igual, json, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

const { Prisma } = await import("@prisma/client");
const { fichaDelFormulario, pedidoDeGuardado } = await import("../../lib/productos/formularioDeProducto.js");
const R = {
  editar: await import("../../app/api/productos/editar/[id]/route.js"),
  obtener: await import("../../app/api/productos/obtener/route.js"),
};

const COLUMNAS = Prisma.dmmf.datamodel.models.find((m) => m.name === "ProductoBase").fields.filter((f) => f.kind !== "object");
// Dicen qué fila es, no cómo es el producto.
const DE_LA_FILA = new Set(["id", "grupoId", "creadoEnLocalId", "createdAt", "updatedAt"]);
const DE_LA_FICHA = COLUMNAS.filter((f) => !DE_LA_FILA.has(f.name));
const NO_LAS_MANDA_EL_FORMULARIO = { pesoPromedioKg: "lo calculan las recepciones" };

const valor = (v) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : typeof v === "object" ? String(v) : v);

await correr({ marca: "ci-ficha-entera", clienteId: 8135, conLocal: true }, async (E) => {
  const { c, dep, local, proveedor, comoPantalla, herramienta } = E;
  const categoria = await c.categoria.create({ data: { nombre: `ci-ficha-${Date.now()}` } });
  const area = await c.areaFisica.create({ data: { nombre: `ci-ficha-${Date.now()}` } });
  const otros = [];
  for (const i of [2, 3]) otros.push(await c.proveedor.create({ data: { nombre: `ci-ficha-${Date.now()}-${i}`, creadoEnLocalId: dep.id } }));

  let numero = 0;
  const comun = () => {
    numero += 1;
    const codigo = `${String(Date.now()).slice(-9)}${numero}`;
    return {
      descripcion: "con todo cargado", sku: `S${codigo}`, codigo_barra: `77${codigo}`, codigo_barra_secundario: `78${codigo}`,
      categoria_id: categoria.id, proveedor_id: proveedor.id, proveedor2_id: otros[0].id, proveedor3_id: otros[1].id, area_fisica_id: area.id,
      volumen_ml: 750.5, peso_kg: 1.25, precio_sugerido: 1555, iva_porcentaje: 10.5, imagen_url: "/uploads/ficha.webp",
      fecha_vencimiento: new Date("2027-03-04T00:00:00.000Z"),
    };
  };
  const FICHAS = {
    "por kilo": { unidad_medida: "kg", factor_pack: 1, modo_pedido: "UNIDAD", modo_envio: "SOLO_UNIDAD", modo_stock: "UNIDAD", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 2.2, pesoPromedioKg: 2.135, pesoEsFijo: true, modoVentaDeposito: "PIEZA", actualizaPromedioPorRecepcion: false },
    "cartón con sueltos": { unidad_medida: "pack", factor_pack: 10, modo_envio: "SOLO_BULTO", modo_stock: "UNIDAD", sueltos_por_unidad: 20, nombre_unidad: "atado", nombre_bulto: "cartón" },
    servicio: { unidad_medida: "unidad", factor_pack: 1, modo_pedido: "UNIDAD", modalidad: "IMPORTE_VARIABLE", recargoServicioDefaultPct: 12.5, precio_costo: 0, precio_venta: 0, margen: null },
    combo: { unidad_medida: "unidad", factor_pack: 1, modo_pedido: "UNIDAD", es_combo: true },
    "sin vender": { unidad_medida: "unidad", factor_pack: 1, modo_pedido: "UNIDAD", activo: false },
  };
  /** La ficha creada con todo cargado, y sus dos ubicaciones con su precio. */
  async function crear(nombre) {
    const p = await E.producto({ costo: 1000, factor: 1, margenes: { dep: 30, local: 40 }, ficha: { modoCompraProveedor: "BULTO", modo_envio: "MIXTO", ...comun(), ...FICHAS[nombre] } });
    const b = await c.productoBase.findUnique({ where: { id: p.baseId } });
    await c.productoLocal.updateMany({ where: { baseId: p.baseId }, data: { activo: b.activo, ...(b.modalidad === "IMPORTE_VARIABLE" ? { precio_costo: 0, precio_venta: 0, margen: null } : {}) } });
    return p;
  }
  const columnas = async (id) => {
    const b = await c.productoBase.findUnique({ where: { id } });
    return Object.fromEntries(COLUMNAS.filter((f) => f.name !== "updatedAt").map((f) => [f.name, valor(b[f.name])]));
  };
  const queCambio = (antes, despues) => Object.keys(antes).filter((k) => json(antes[k]) !== json(despues[k])).map((k) => `${k}: ${json(antes[k])} → ${json(despues[k])}`);
  const enDe = (u, id = "") => `/api/productos/${id === "" ? "obtener" : `editar/${id}`}?localId=${u.id}`;
  async function leer(p, u = dep) {
    const r = await comoPantalla(R.obtener, "GET", `${enDe(u)}&id=${p.baseId}`);
    requerir("se lee la ficha", r.ok === true, json(r).slice(0, 300));
    return r;
  }
  const guardar = (p, cuerpo, u = dep) => comoPantalla(R.editar, "PUT", enDe(u, p.baseId), { params: { id: String(p.baseId) }, cuerpo });
  const delFormulario = (r) => pedidoDeGuardado(fichaDelFormulario(r.item), { puedeEditarCosto: r.puedeEditarCosto !== false });

  seccion("A · Entre las fichas, ninguna columna queda sin cargar");
  const cargadas = {};
  for (const nombre of Object.keys(FICHAS)) {
    const datos = await columnas((await crear(nombre)).baseId);
    for (const f of DE_LA_FICHA) if (datos[f.name] !== null && json(datos[f.name]) !== json(f.default ?? null)) cargadas[f.name] = true;
  }
  igual("todas tienen, en alguna, un valor que no es el de fábrica", DE_LA_FICHA.map((f) => f.name).filter((k) => !cargadas[k]), []);

  seccion("B · El formulario manda todas las columnas");
  const manda = delFormulario(await leer(await crear("por kilo")));
  igual("las que no manda son las anotadas", DE_LA_FICHA.map((f) => f.name).filter((k) => manda[k] === undefined), Object.keys(NO_LAS_MANDA_EL_FORMULARIO));

  seccion("C · Guardar sin cambiar nada");
  for (const nombre of Object.keys(FICHAS)) {
    const p = await crear(nombre);
    const antes = await columnas(p.baseId);
    const r = await guardar(p, delFormulario(await leer(p)));
    requerir(`${nombre}: guarda`, r.ok === true, json(r).slice(0, 400));
    igual(`${nombre}: no cambia ninguna columna`, queCambio(antes, await columnas(p.baseId)), []);
  }

  seccion("D · Por el chat, solo lo pedido");
  for (const nombre of ["por kilo", "cartón con sueltos"]) {
    for (const [herr, args, espera] of [
      ["editar_producto", { nombre: "OTRO NOMBRE" }, ["nombre"]],
      ["cambiar_costo", { precioCosto: 1100 }, ["precio_costo", "precio_venta"]],
      ["cambiar_precio_venta", { precioVenta: 1500 }, ["precio_venta", "margen"]],
    ]) {
      const p = await crear(nombre);
      const antes = await columnas(p.baseId);
      const r = await herramienta(herr, { productoId: p.baseId, localId: dep.id, ...args });
      requerir(`${herr}, ${nombre}: guarda`, !r.error, r.texto.slice(0, 400));
      const cambio = queCambio(antes, await columnas(p.baseId));
      igual(`${herr}, ${nombre}: cambia solo eso`, cambio.map((x) => x.split(":")[0]), espera);
    }
  }

  seccion("E · Lo que no vino no se toca; lo que viene vacío se vacía");
  for (const nombre of Object.keys(FICHAS)) {
    const p = await crear(nombre);
    const antes = await columnas(p.baseId);
    const r = await guardar(p, { descripcion: "solo esto" });
    requerir(`${nombre}: guarda un solo campo`, r.ok === true, json(r).slice(0, 400));
    igual(`${nombre}: cambia solo ése`, queCambio(antes, await columnas(p.baseId)), ['descripcion: "con todo cargado" → "solo esto"']);
  }
  {
    const p = await crear("por kilo");
    const antes = await columnas(p.baseId);
    const r = await guardar(p, { pesoPromedioKg: null, proveedor3_id: null });
    ok("se guarda", r.ok === true, json(r).slice(0, 400));
    igual("vacía los dos que vinieron vacíos", queCambio(antes, await columnas(p.baseId)).map((x) => x.split(":")[0]), ["proveedor3_id", "pesoPromedioKg"]);
  }
  {
    // Un local guarda un servicio del depósito sin poner su propio recargo.
    const p = await crear("servicio");
    const r = await guardar(p, delFormulario(await leer(p, local)), local);
    ok("el local guarda el servicio", r.ok === true, json(r).slice(0, 400));
    const fila = await c.productoLocal.findFirst({ where: { baseId: p.baseId, localId: local.id }, select: { recargoServicioPct: true } });
    igual("y sigue con el recargo del depósito", fila.recargoServicioPct, null);
  }
});
