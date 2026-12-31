// EL MISMO PRODUCTO, PAGO EN UN RENGLÓN Y DE REGALO EN OTRO (2026-12-30).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/pagoYRegaloEnDosRenglones.mjs
//
// ── QUÉ SE PRUEBA ──────────────────────────────────────────────────────────
//
// Sobre recepciones preparadas desde la factura, con las rutas de la hoja y con
// las herramientas del chat: entra siempre la suma de los dos renglones en
// unidades, venga el regalo primero o después, se cierre desde la pantalla o por
// el chat, sin tocar nada, con «Coincide» en uno o en los dos.
//
//  A. Los seis casos, por la pantalla y por el chat. El costo dividido con el
//     regalo queda más bajo que el del ERP, y sin elegirlo no baja nada. Qué
//     costo queda en cada caso lo prueba `costoConRegalo.mjs`.
//  B. Lo contado vale para la línea: 24 en 18 + 6 no pide motivo, 4 entran 4
//     aunque después se toque «Coincide» en el otro renglón, 0 entra 0.
//  C. Contado 3, desmarcado y «Coincide»: la base queda sin nada contado.
//  D. Dos renglones pagos, uno en bultos y otro en unidades: 120.
//  E. El panel de comprobantes cuenta ese producto una vez.

import { correr, igual, json, n, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

const R_LISTAR = await import("../../app/api/compras-proveedor/comprobantes/listar/route.js");

const COSTO = 12000;

await correr({ marca: "ci-pago-regalo", clienteId: 8103 }, async (E) => {
  const { c, dep, producto, renglon, marcar, contar, detalleDe, stockDe, costoDe, herramienta, comoPantalla, MOTIVO_DIFERENCIA } = E;

  /** La recepción con los renglones en la misma línea, y la línea en la unidad del caso. */
  async function preparar(renglones, unidad) {
    const P = await E.preparar(renglones);
    const { det } = P;
    requerir("los dos renglones van a la misma línea", P.lineas.every((l) => l.pedidoDetalleId === det && det != null), json(P.lineas));
    const d = await c.pedidoProveedorDetalle.findUnique({ where: { id: det }, select: { unidad: true, cantidad: true } });
    // Lo que se pidió en la otra unidad: es un dato del pedido, no de la factura.
    if (unidad && d.unidad !== unidad) {
      const enUnidades = d.unidad === "BULTO" ? n(d.cantidad) * 12 : n(d.cantidad);
      await c.pedidoProveedorDetalle.update({ where: { id: det }, data: { unidad, cantidad: unidad === "BULTO" ? Math.ceil(enUnidades / 12) : enUnidades, precioCosto: unidad === "BULTO" ? COSTO : COSTO / 12 } });
    }
    return P;
  }
  /**
   * En una línea por unidades el chat no compara un papel leído en bultos con el
   * costo de la unidad y pide que se elija: se elige el del ERP. Es así también
   * con un renglón solo.
   */
  async function cerrarPorChat(P, args = {}) {
    const { unidad } = await c.pedidoProveedorDetalle.findUnique({ where: { id: P.det }, select: { unidad: true } });
    return E.cerrarPorChat(P, { ...(unidad === "UNIDAD" ? { costoMasivo: "erp" } : {}), ...args });
  }
  const CIERRES = [["pantalla", E.cerrarPorPantalla], ["chat", cerrarPorChat]];

  const CASOS = [
    { nombre: "48 + 12 en bultos", unidad: "BULTO", pagas: 48, regalo: 12 },
    { nombre: "48 + 6 en bultos", unidad: "BULTO", pagas: 48, regalo: 6 },
    { nombre: "18 + 6 en unidades", unidad: "UNIDAD", pagas: 18, regalo: 6 },
    { nombre: "3 + 3 en unidades", unidad: "UNIDAD", pagas: 3, regalo: 3 },
    { nombre: "5 + 1 a $0,01", unidad: "UNIDAD", pagas: 5, regalo: 1, precioRegalo: 0.01 },
    { nombre: "9 + 1 packs de 6", unidad: "UNIDAD", pagas: 9, regalo: 1, pack: 6 },
  ];
  // Diez pesos más que el del ERP: ni el del papel ni el dividido entran solos.
  const POR_UNIDAD = 1010;
  const dosRenglones = (p, { pagas, regalo, precioRegalo = 0, pack = 1 }, regaloPrimero = false) => {
    const viene = pack > 1 ? { enQueViene: "pack", unidadesPorBulto: pack } : undefined;
    const como = pack > 1 ? `${p.nombre} X ${pack}` : undefined;
    const r = [renglon(p, pagas, POR_UNIDAD * pack, viene, como), renglon(p, regalo, precioRegalo, viene, como)];
    return regaloPrimero ? r.reverse() : r;
  };

  seccion("A · Los seis casos: entra la suma, en unidades");
  const TOQUES = [["sin tocar nada", []], ["«Coincide» en uno", [0]], ["«Coincide» en los dos", [0, 1]]];
  for (const caso of CASOS) {
    const entran = (caso.pagas + caso.regalo) * (caso.pack ?? 1);
    for (const regaloPrimero of [false, true]) {
      for (const [quien, cerrar] of CIERRES) {
        for (const [toque, cuales] of TOQUES) {
          const t = `${caso.nombre}, ${regaloPrimero ? "regalo primero" : "pago primero"}, ${toque}, por ${quien}`;
          const p = await producto();
          const P = await preparar(dosRenglones(p, caso, regaloPrimero), caso.unidad);
          for (const i of cuales) requerir(`${t}: marca`, (await marcar(P, i, true, { comoElPapel: true })).ok === true);
          const r = await cerrar(P);
          requerir(`${t}: se cierra`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
          igual(t, [await stockDe(p), await costoDe(p)], [entran, COSTO]);
        }
      }
    }
  }

  seccion("B · Lo contado vale para la línea entera");
  const CASO = CASOS[2];
  for (const [quien, cerrar] of CIERRES) {
    for (const contado of [4, 0]) {
      const p = await producto();
      const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
      requerir("se cuenta", (await contar(P, contado)).ok === true);
      requerir("se marca", (await marcar(P, 0, true)).ok === true);
      requerir("y «Coincide» en el otro", (await marcar(P, 1, true, { comoElPapel: true })).ok === true);
      const r = await cerrar(P);
      requerir(`contado ${contado}: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
      igual(`contado ${contado} y «Coincide» en el otro, por ${quien}`, await stockDe(p), contado);
    }
  }
  for (const [quien, cerrar] of CIERRES) {
    // Se habían pedido 36: marcado desde la pantalla, lo pedido no es un conteo.
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    await c.pedidoProveedorDetalle.update({ where: { id: P.det }, data: { cantidad: 36 } });
    requerir("se marca", (await marcar(P, 0, true, { comoElPapel: true })).ok === true);
    const r = await cerrar(P);
    requerir(`pedidas 36, marcado: se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`pedidas 36 y marcado, entran las 24 del papel, por ${quien}`, await stockDe(p), 24);
  }
  {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    const v = await herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: dep.id, costoMasivo: "erp" });
    igual("el chat dice las unidades que entran", v.datos?.renglones?.map((r) => [r.cantidad.escala, r.cantidad.delPapel, r.cantidad.aIngresar]), [["unidades", 18, 24], ["unidades", 6, 24]]);
    const r = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 24 }] });
    ok("24 por el chat no pide motivo", r.ok === true, r.texto?.slice(0, 300));
    igual("y entran 24", await stockDe(p), 24);
  }
  {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    const sin = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 18 }] });
    ok("18 por el chat, sobre 24, pide el motivo", !sin.ok && /24 unidades en 2 renglones/.test(sin.texto), sin.texto?.slice(0, 300));
    const con = await cerrarPorChat(P, { renglones: [{ renglon: 1, cantidad: 18, motivo: MOTIVO_DIFERENCIA.FALTANTE }] });
    ok("con el motivo se cierra", con.ok === true, con.texto?.slice(0, 300));
    igual("y entran 18", await stockDe(p), 18);
  }

  seccion("C · Contado 3, desmarcado y «Coincide»: queda lo del papel");
  for (const [quien, cerrar] of CIERRES) {
    const p = await producto();
    const P = await preparar(dosRenglones(p, CASO), "UNIDAD");
    requerir("se cuenta 3", (await contar(P, 3)).ok === true);
    requerir("se marca", (await marcar(P, 0, true)).ok === true);
    requerir("se desmarca", (await marcar(P, 0, false)).ok === true);
    const m = await marcar(P, 0, true, { comoElPapel: true });
    igual("la ruta dice que borró lo contado", [m.ok, m.borroLoContado], [true, true]);
    const d = await detalleDe(P);
    igual("en la base no queda nada contado", [d.cantidadRecibida, d.unidadesSueltas, d.unidadesFisicas, d.motivoPrincipal], [null, null, null, null]);
    const r = await cerrar(P);
    requerir(`se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`entran 24, por ${quien}`, await stockDe(p), 24);
  }

  seccion("D · Dos renglones pagos, uno en bultos y otro en unidades");
  for (const [quien, cerrar] of CIERRES) {
    const p = await producto();
    const P = await preparar([renglon(p, 5, COSTO, { enQueViene: "bulto", unidadesPorBulto: 12 }), renglon(p, 60, COSTO / 12)]);
    const r = await cerrar(P);
    requerir(`se cierra por ${quien}`, r.ok === true, (r.texto ?? json(r)).slice(0, 400));
    igual(`5 bultos y 60 unidades son 120, por ${quien}`, await stockDe(p), 120);
  }

  seccion("E · El panel cuenta productos, no renglones");
  {
    const p = await producto();
    const P = await E.preparar([...dosRenglones(p, CASO), renglon({ ...p, nombre: `${p.nombre} SIN FICHA`, codigoBarra: null, codigo: null }, 2, 500)]);
    const l = await comoPantalla(R_LISTAR, "GET", `/api/compras-proveedor/comprobantes/listar?pedidoId=${P.pedidoId}`);
    requerir("la lista contesta", l.ok === true, json(l).slice(0, 300));
    const [papel] = l.items;
    igual("tres renglones, dos productos, uno con producto", [papel.renglonesDelPapel, papel.productosDelPapel, papel.conProducto], [3, 2, 1]);
    igual("y arriba lo mismo", [l.cobertura.productosDelPapel, l.cobertura.conProducto], [2, 1]);
  }
});
