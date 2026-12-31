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

import { correr, igual, json, n, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";

const obtener = await import("../../app/api/compras-proveedor/obtener/route.js");
const listar = await import("../../app/api/compras-proveedor/listar/route.js");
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
    const antes = await estimado(P);
    igual("los dos lugares dicen lo mismo", antes[0], antes[1]);
    requerir("se estimó algo", antes[0] > 0, json(antes));
    requerir("se pesan 7 kilos", (await contar(P, null, { kilos: 7 })).ok === true);
    igual("pesar no lo cambia", await estimado(P), antes);
  }
});
