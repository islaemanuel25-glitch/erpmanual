// PEDIR Y ANULAR POR EL CHAT, CONTRA LA BASE (2027-01-02).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- pedirPorElChat
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
//  A. El pedido a proveedor va en enteros: crear_pedido_proveedor con 3,5 kg
//     guardaba 4 sin avisar cuando venía el productoId. Ahora queda pendiente,
//     con el motivo, y no se crea nada; con 4 se crea.
//  B. previsualizar_anular_pedido_proveedor dice lo mismo que la pantalla: solo
//     un enviado sale de Recibir mercadería.
//  C. Con unidad "kg" en un producto que va por kilo, un fiambre o sin producto
//     elegido, no se vuelve a pedir la unidad. En un pack, o sin unidad, sí.

import { correr, igual, json, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

const { textoDeAnular } = await import("../../lib/compras-proveedor/anularPedido.js");
const MOTIVO = "El pedido solo admite cantidades enteras.";

await correr({ marca: "ci-pedir-chat", clienteId: 8154 }, async (E) => {
  const { c, proveedor, dep } = E;
  const pedidos = () => c.pedidoProveedor.count({ where: { proveedorId: proveedor.id } });
  const crear = (renglon) => E.herramienta("crear_pedido_proveedor", { proveedorId: proveedor.id, localId: dep.id, renglones: [renglon] });

  seccion("A · Una cantidad con coma no se redondea: se pregunta");
  const CASOS = [
    { que: "3,5 kg de un queso que se pide por pieza", p: await E.producto({ costo: 8000, enKilos: true }), unidad: "kg", guarda: "UNIDAD" },
    { que: "3,5 kg de algo que se compra por kilo", p: await E.producto({ costo: 5000, factor: 1, ficha: { unidad_medida: "kg", factor_pack: null, modoCompraProveedor: "BULTO" } }), unidad: "kg", guarda: "BULTO" },
    { que: "3,5 piezas", p: await E.producto({ costo: 8000, enKilos: true }), unidad: "unidad", guarda: "UNIDAD" },
    { que: "3,5 bultos", p: await E.producto({ costo: 12000, factor: 6 }), unidad: "bulto", guarda: "BULTO" },
  ];
  for (const { que, p, unidad, guarda } of CASOS) {
    for (const conProducto of [true, false]) {
      const nombre = `${que}, ${conProducto ? "con" : "sin"} productoId`;
      const renglon = { codigo: p.codigo, descripcion: p.nombre, unidad, usarPrecio: "sistema", ...(conProducto ? { productoId: p.baseId } : {}) };
      const antes = await pedidos();
      const r = await crear({ ...renglon, cantidad: 3.5 });
      requerir(`${nombre}: contesta`, !r.error && r.datos?.ok === true, r.texto.slice(0, 400));
      const falta = r.datos.pendientes?.[0]?.falta ?? [];
      ok(`${nombre}: pendiente, con el motivo y lo que dice el papel`, r.datos.creado === false && falta.some((f) => f.includes(MOTIVO) && f.includes("3,5")), json(r.datos).slice(0, 500));
      ok(`${nombre}: no propone confirmarlo con productoId`, !falta.some((f) => f.includes("pasá productoId para confirmarlo")), json(falta));
      igual(`${nombre}: ${unidad === "kg" && guarda === "UNIDAD" ? "" : "no "}avisa que el entero son piezas`, falta.some((f) => f.includes("el entero son piezas, no kilos")), unidad === "kg" && guarda === "UNIDAD");
      igual(`${nombre}: no se crea nada`, await pedidos(), antes);
    }

    const r = await crear({ codigo: p.codigo, descripcion: p.nombre, unidad, usarPrecio: "sistema", productoId: p.baseId, cantidad: 4 });
    requerir(`${que}: con 4 se crea`, r.datos?.creado === true, r.texto.slice(0, 400));
    const lineas = await c.pedidoProveedorDetalle.findMany({ where: { pedidoId: r.datos.pedidoId }, select: { cantidad: true, unidad: true } });
    igual(`${que}: con 4 guarda 4`, lineas.map((l) => [Number(l.cantidad), l.unidad]), [[4, guarda]]);
  }
  {
    const { p } = CASOS[0];
    const antes = await pedidos();
    const r = await crear({ codigo: p.codigo, descripcion: p.nombre, unidad: "kg", productoId: p.baseId, cantidad: 3.5, precio: 8000, precioPor: "unidad", subtotal: 28000 });
    const falta = r.datos?.pendientes?.[0]?.falta ?? [];
    ok("con el importe del papel: avisa que es el de la cantidad con coma", falta.some((f) => f.includes(MOTIVO) && f.includes("sin 'subtotal'")), json(falta));
    igual("y tampoco se crea", await pedidos(), antes);
  }

  seccion("C · Si ya se mandó el kg, no se vuelve a pedir la unidad");
  {
    const LA_UNIDAD = "unidad: indicá si la cantidad del papel es por bulto, unidad o kg (campo unidad)";
    const [queso, porKilo, , pack] = CASOS.map(({ p }) => p);
    const falta = async (p, extra, conProducto = true) => {
      const codigo = conProducto ? { codigo: p.codigo, productoId: p.baseId, descripcion: p.nombre } : { descripcion: "ALGO QUE NO ESTÁ EN NINGÚN LADO" };
      const r = await crear({ ...codigo, usarPrecio: "sistema", cantidad: 3.5, ...extra });
      requerir("contesta con el renglón pendiente", r.datos?.creado === false && r.datos.pendientes?.length === 1, r.texto.slice(0, 400));
      return r.datos.pendientes[0].falta;
    };
    const pideUnidad = (f) => f.includes(LA_UNIDAD);

    for (const [que, p] of [["un producto por kilo", porKilo], ["un fiambre", queso]]) {
      const f = await falta(p, { unidad: "kg" });
      igual(`3,5 kg de ${que}: pide el entero y nada más`, [f.length, f[0].includes(MOTIVO)], [1, true]);
    }
    const sinProducto = await falta(null, { unidad: "kg" }, false);
    ok("sin producto: pide el producto y no la unidad", sinProducto.some((f) => f.startsWith("producto:")) && !pideUnidad(sinProducto), json(sinProducto));
    const enteroSinProducto = await falta(null, { unidad: "kg", cantidad: 4 }, false);
    igual("4 kg sin producto: pide solo el producto", enteroSinProducto.map((f) => f.split(":")[0]), ["producto"]);
    ok("3,5 kg de un pack: la pregunta sigue", pideUnidad(await falta(pack, { unidad: "kg" })));
    for (const [que, p] of [["un producto por kilo", porKilo], ["un fiambre", queso], ["un pack", pack]]) {
      ok(`sin unidad, ${que}: la pregunta sigue`, pideUnidad(await falta(p, {})));
    }
    ok("sin unidad ni producto: la pregunta sigue", pideUnidad(await falta(null, {}, false)));
  }

  seccion("B · Anular: un confirmado y un enviado, cada uno con su texto");
  const p = await E.producto({ costo: 1000, factor: 1, ficha: { modoCompraProveedor: "BULTO" } });
  for (const estado of ["CONFIRMADO", "ENVIADO"]) {
    const { id } = await c.pedidoProveedor.create({
      data: {
        grupoId: E.grupo.id, depositoId: dep.id, creadoEnLocalId: dep.id, proveedorId: proveedor.id, estado,
        ...(estado === "ENVIADO" ? { fechaEnviado: new Date() } : {}), detalles: { create: { productoLocalId: p.plId, cantidad: 2, precioCosto: 1000 } },
      },
    });
    const previa = await E.herramienta("previsualizar_anular_pedido_proveedor", { pedido: id, localId: dep.id, motivo: "No va a llegar" });
    requerir(`${estado}: se puede anular`, !!previa.datos?.confirmacionId, previa.texto.slice(0, 400));
    const { nombre } = await c.proveedor.findUnique({ where: { id: proveedor.id }, select: { nombre: true } });
    igual(`${estado}: el mismo texto que la pantalla`, previa.datos.queSeHace, textoDeAnular({ pedidoId: id, proveedor: nombre, productos: 1, facturas: 0, estado }).texto);
    igual(`${estado}: ${estado === "ENVIADO" ? "" : "no "}dice que sale de Recibir mercadería`, previa.texto.includes("sale de Recibir mercadería"), estado === "ENVIADO");
    const hecho = await E.herramienta("anular_pedido_proveedor", { pedido: id, localId: dep.id, motivo: "No va a llegar", confirmacionId: previa.datos.confirmacionId });
    requerir(`${estado}: se anula`, !hecho.error, hecho.texto.slice(0, 400));
    igual(`${estado}: queda anulado`, (await c.pedidoProveedor.findUnique({ where: { id }, select: { estado: true } })).estado, "ANULADO");
  }
});
