// EL ESTIMADO AL PEDIR ES EL DEL DÍA DEL PEDIDO, CONTRA LA BASE (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- estimadoAlPedir
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// "Estimado al pedir" pasaba de $54.600 a $45.000 al corregir una cantidad. Acá
// se hace todo lo que se hace al recibir y se lee el número en los dos lugares
// que lo muestran, la bandeja y el detalle: contar otra cantidad, aceptar el
// precio del papel, aceptarlo otra vez después de contar distinto, pesar los
// kilos, agregar un producto que no se había pedido y cerrar.
//
// Y la compra que nació de una factura (la 1309): su total es el de la factura, y
// si el papel no lo trae, los kilos no se multiplican por el peso de la pieza.
// Anulada, dice lo mismo que antes de anularla (2027-01-02).

import { correr, igual, json, n, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { textosDelPdf } from "./lib/textosDelPdf.mjs";

import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";

const obtener = await import("../../app/api/compras-proveedor/obtener/route.js");
const listar = await import("../../app/api/compras-proveedor/listar/route.js");
const anular = await import("../../app/api/compras-proveedor/anular/[id]/route.js");
const pdf = await import("../../app/api/compras-proveedor/exportar-pdf/[id]/route.js");
const agregar = await import("../../app/api/compras-proveedor/agregar-item/[id]/route.js");

const PAGO = 59718.55;
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };

await correr({ marca: "ci-estimado", clienteId: 8105 }, async (E) => {
  const { c, renglon, contar, filasDe, elegirPrecio, comoPantalla } = E;

  /** Lo que dicen la bandeja y el detalle. */
  async function estimado(P) {
    const detalle = await comoPantalla(obtener, "GET", `/api/compras-proveedor/obtener?id=${P.pedidoId}`);
    const lista = await comoPantalla(listar, "GET", "/api/compras-proveedor/listar?pageSize=50");
    return [detalle.item?.totalEstimado, lista.items?.find((p) => p.id === P.pedidoId)?.totalEstimado];
  }
  const aceptar = async (P, entra) => {
    const fila = (await filasDe(P)).find((f) => f.bonificado !== true);
    const r = await elegirPrecio(P, fila, DECISION_DE_PRECIO.ACEPTA_FACTURA, entra);
    requerir("se acepta el precio del papel", r.ok === true, json(r).slice(0, 400));
    return n((await E.detalleDe(P)).precioCosto);
  };

  seccion("A · Contar, aceptar y volver a aceptar");
  {
    const p = await E.producto({ costo: 45000, factor: 6 });
    const P = await E.preparar([renglon(p, 5, PAGO, DE_6), renglon(p, 1, 0, DE_6)]);
    // Un pedido hecho por alguien: el que nace de la factura va en la sección C.
    await c.pedidoProveedor.update({ where: { id: P.pedidoId }, data: { nacidoDeFactura: false, fechaEnviado: null } });
    const { cantidad } = await E.detalleDe(P);
    const alPedir = [n(cantidad) * 45000, n(cantidad) * 45000];
    igual("al empezar, lo pedido por el costo de ese día", await estimado(P), alPedir);
    requerir("se cuenta menos", (await contar(P, 24, { factor: 6 })).ok === true);
    igual("contar otra cantidad no lo cambia", await estimado(P), alPedir);
    const primero = await aceptar(P, { unidades: 24 });
    igual("aceptar el precio del papel tampoco", await estimado(P), alPedir);
    requerir("se cuenta todo", (await contar(P, 36, { factor: 6 })).ok === true);
    const segundo = await aceptar(P, { unidades: 36 });
    igual("los dos precios aceptados fueron distintos", [primero, segundo], [PAGO, 49765.46]);
    igual("ni aceptarlo por segunda vez", await estimado(P), alPedir);

    await c.pedidoProveedor.update({ where: { id: P.pedidoId }, data: { fechaEnviado: new Date(), nacidoDeFactura: false } });
    igual("con el pedido enviado sigue igual", await estimado(P), alPedir);
    const otro = await E.producto({ costo: 1000, factor: 1 });
    const mas = await comoPantalla(agregar, "POST", `/api/compras-proveedor/agregar-item/${P.pedidoId}`, {
      params: { id: String(P.pedidoId) }, cuerpo: { productoLocalId: otro.plId, cantidad: 3, precioCosto: 1000 },
    });
    requerir("se agrega un producto que no se había pedido", mas.ok === true, json(mas).slice(0, 300));
    igual("lo agregado al recibir no se había estimado", await estimado(P), alPedir);
  }

  seccion("B · Por kilo: los kilos pesados no son lo estimado");
  {
    const p = await E.producto({ costo: 8000, enKilos: true });
    const P = await E.preparar([renglon(p, 10, 8000, { enQueViene: "kilo" })]);
    await c.pedidoProveedor.update({ where: { id: P.pedidoId }, data: { nacidoDeFactura: false, fechaEnviado: null } });
    const antes = await estimado(P);
    igual("los dos lugares dicen lo mismo", antes[0], antes[1]);
    requerir("se estimó algo", antes[0] > 0, json(antes));
    requerir("se pesan 7 kilos", (await contar(P, null, { kilos: 7 })).ok === true);
    igual("pesar no lo cambia", await estimado(P), antes);
  }

  // 20,2 kg a $15.400 son $311.080: por el peso de la pieza daba de más.
  const kilo = { costo: 15000, factor: 1, enKilos: true, ficha: { pesoReferenciaKg: 2.2 } };
  /** Las dos pantallas y las dos formas de preguntarle al chat. */
  const enTodos = async (P) => {
    const uno = await E.herramienta("consultar_pedidos_proveedor", { pedido: P.pedidoId });
    const varios = await E.herramienta("consultar_pedidos_proveedor", { tamanioPagina: 50 });
    return { total: [...(await estimado(P)), uno.datos?.pedido?.totalEstimado, varios.datos?.pedidos?.find((x) => x.numero === P.pedidoId)?.totalEstimado], renglon: uno.datos?.renglones?.[0]?.pedido };
  };
  const veces = (x) => [x, x, x, x];

  seccion("C · Nacida de una factura, como la 1309: por kilo, por bulto y sin factura");
  {
    const P = await E.preparar([renglon(await E.producto(kilo), 20.2, 15400)]);
    const conFactura = await enTodos(P);
    igual("por kilo: el total es el de la factura en los cuatro", conFactura.total, veces(311080));
    igual("y el chat dice los kilos", [conFactura.renglon?.texto, conFactura.renglon?.subtotal], ["20.2 kg", 303000]);

    await c.comprobanteProveedor.updateMany({ where: { pedidoId: P.pedidoId }, data: { totalLeido: null } });
    igual("si el papel no trae total: los kilos por el costo, una sola vez", (await enTodos(P)).total, veces(303000));

    const enSuColumna = await E.preparar([renglon(await E.producto(kilo), 10, 33880)]);
    await c.comprobanteLinea.updateMany({ where: { id: enSuColumna.lineas[0].id }, data: { pesoKg: 22 } });
    await c.comprobanteProveedor.updateMany({ where: { pedidoId: enSuColumna.pedidoId }, data: { totalLeido: null } });
    const piezas = await enTodos(enSuColumna);
    igual("con los kilos en su columna la cantidad son piezas", [piezas.total, piezas.renglon?.texto], [veces(330000), "10 pieza(s), por kilo"]);

    const bulto = await E.preparar([renglon(await E.producto({ costo: 45000, factor: 6 }), 5, PAGO, DE_6)]);
    igual("por bulto: el de la factura", (await enTodos(bulto)).total, veces(298592.75));

    const sinFactura = await E.pedirSinFactura(kilo, 10);
    igual("pedido por alguien y sin factura: 10 piezas de 2,2 kg", (await enTodos(sinFactura.P)).total, veces(330000));
  }

  seccion("D · Anulado dice lo mismo que antes de anularlo");
  {
    /** Los totales, la línea del chat, la marca de kilos de la pantalla y la tabla de la prefactura. */
    const todo = async (P) => {
      const r = await comoPantalla(pdf, "GET", `/api/compras-proveedor/exportar-pdf/${P.pedidoId}?documento=prefactura`, { params: { id: String(P.pedidoId) } });
      requerir("baja la prefactura", r.status === 200 && !!r.pdf, json(r).slice(0, 300));
      const textos = textosDelPdf(r.pdf);
      const { item } = await comoPantalla(obtener, "GET", `/api/compras-proveedor/obtener?id=${P.pedidoId}`);
      return { ...(await enTodos(P)), enKilos: item.detalles.map((d) => d.cantidadEnKilos === true), prefactura: textos.slice(textos.indexOf("Producto")) };
    };
    const anularlo = async (P) => {
      const r = await comoPantalla(anular, "POST", `/api/compras-proveedor/anular/${P.pedidoId}`, { params: { id: String(P.pedidoId) } });
      requerir("se anula", r.ok === true && r.item?.estado === "ANULADO", json(r).slice(0, 300));
      return r;
    };
    const queso = { ...kilo, costo: 8000, ficha: { pesoReferenciaKg: 4 } };

    const P = await E.preparar([renglon(await E.producto(queso), 41, 8000)]);
    const enviado = await todo(P);
    igual("enviado: 41 kg por $328.000", [enviado.total, enviado.renglon?.texto, enviado.enKilos], [veces(328000), "41 kg", [true]]);
    igual("se anula con su factura", (await anularlo(P)).comprobantesAnulados, 1);
    igual("anulado: lo mismo en la pantalla, el Historial, el chat y la prefactura", await todo(P), enviado);

    // La limpieza de imágenes toca la factura después: no cambia nada.
    await c.comprobanteProveedor.updateMany({ where: { pedidoId: P.pedidoId }, data: { imagenBorradaEn: new Date() } });
    igual("y si después se le borra la imagen, también", await todo(P), enviado);

    // Las anulaciones de antes de que la Bitácora escribiera las facturas.
    await c.auditoriaBitacora.deleteMany({ where: { accion: "pedido.anular", entidadId: String(P.pedidoId) } });
    igual("un anulado viejo, sin las facturas en la Bitácora: también", await todo(P), enviado);

    // Una factura mal cargada, anulada antes, y la buena.
    for (const conBitacora of [true, false]) {
      const Q = await E.preparar([renglon(await E.producto(queso), 99, 8000)]);
      await c.comprobanteProveedor.updateMany({ where: { pedidoId: Q.pedidoId }, data: { estado: "ANULADO" } });
      await E.sumarPapel(Q, [renglon(await E.producto(queso), 41, 8000)]);
      const antes = await todo(Q);
      igual("enviado: cuenta solo la buena", antes.total, veces(328000));
      igual("al anularlo se anula solo la buena", (await anularlo(Q)).comprobantesAnulados, 1);
      if (!conBitacora) await c.auditoriaBitacora.deleteMany({ where: { accion: "pedido.anular", entidadId: String(Q.pedidoId) } });
      igual(`anulado${conBitacora ? "" : " viejo"}: cuenta solo la buena`, await todo(Q), antes);
    }

    const { P: sinFactura } = await E.pedirSinFactura(queso, 10);
    const pedido = await todo(sinFactura);
    igual("sin factura: 10 piezas de 4 kg", pedido.total, veces(320000));
    await anularlo(sinFactura);
    igual("y anulado, igual", await todo(sinFactura), pedido);
  }
});
