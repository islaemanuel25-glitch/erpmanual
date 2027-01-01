// AL RECIBIR ENTRAN LOS KILOS DE LA FACTURA (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- kilosDelPapel
//
// Los casos son de Paty: el papel dice piezas y, en su columna, los kilos. Sin
// abrir Corregir entraban piezas × peso de referencia (Salame Fox, 3 piezas y
// 6,70 kg: entraban 6,60). En cada caso: stock, kilos guardados, peso promedio,
// costo, venta y deuda.
//
//  A. Sin tocar nada, con Coincide, abriendo Corregir y guardando igual, y por
//     el chat: los cuatro dan lo mismo, los kilos del papel.
//  B. Los kilos que cargó una persona mandan, aunque sean los de la estimación.
//  C. Dos renglones; uno sin kilos no se mezcla.
//  D. Lo que se compra por bulto y lo que solo se recibe en kilos.
//  E. Lo que no cambia.
//  F. El chat pide los kilos si las piezas son otras, y los muestra.
//  G. El recuadro con lo que se leyó dice kilos en lo que va por kilo.

import { correr, igual, json, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { comoLoEntendio } from "@/lib/compras-proveedor/comprobante/pruebaDeExplicacion";
import { textoDeLaCantidad } from "@/lib/compras-proveedor/tarjetaDeRecepcion";

const rutaReceta = await import("../../app/api/compras-proveedor/recetas/explicacion/route.js");

const pesos = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const num = (v) => (v == null ? null : Number(v));

await correr({ marca: "ci-kilos-papel", clienteId: 8134, conLocal: true }, async (E) => {
  const { c, renglon, marcar, contar, noVino, MOTIVO_DIFERENCIA } = E;
  /** Por kilo, con su peso de referencia. */
  const kilo = (ref) => ({ factor: 1, enKilos: true, ficha: { pesoReferenciaKg: ref } });
  const POR_BULTO = { factor: 20, ficha: { unidad_medida: "kg", modoCompraProveedor: "BULTO" } };
  const POR_PIEZA = { factor: 1, ficha: { unidad_medida: "kg", modoCompraProveedor: "UNIDAD", pesoReferenciaKg: 4.5, pesoEsFijo: true, modoVentaDeposito: "PIEZA" } };

  /** @param papel  `[piezas, kilos en su columna, precio]` por renglón */
  async function entrega(ficha, papel) {
    const p = await E.producto({ costo: 6000, margenes: { dep: 30, local: 40 }, ...ficha });
    // Lo que el papel cobra por renglón es el costo de la ficha: acá no se decide precio.
    const P = await E.preparar(papel.map(([piezas, kilos, precio]) => renglon(p, piezas, precio ?? pesos(((kilos ?? piezas) * 6000) / piezas))));
    for (const [i, [, kilos]] of papel.entries()) if (kilos != null) await c.comprobanteLinea.update({ where: { id: P.lineas[i].id }, data: { pesoKg: kilos } });
    return { p, P };
  }

  const CAMINOS = {
    "sin tocar nada": {},
    Coincide: { antes: async (P) => requerir("se toca Coincide", (await marcar(P, 0, true, { comoElPapel: true })).ok === true) },
    "Corregir y guardar igual": {
      antes: async (P, [[piezas, kilos]]) => {
        requerir("se guarda Corregir", (await contar(P, null, { piezas, kilos, motivo: null })).ok === true);
        requerir("se marca", (await marcar(P, 0, true)).ok === true);
      },
    },
    chat: { porChat: true },
  };

  /** @param queda `{ entran, kg, promedio }` */
  async function caso(t, { ficha, papel, caminos = ["sin tocar nada", "chat"], antes = null, chat = {}, queda }) {
    for (const nombre of caminos) {
      const { p, P } = await entrega(ficha, papel);
      const camino = CAMINOS[nombre];
      await (antes ?? camino.antes)?.(P, papel);
      const r = camino.porChat ? await E.cerrarPorChat(P, chat) : await E.cerrarPorPantalla(P);
      requerir(`${t}, ${nombre}: se cierra`, r.ok === true, (r.texto ?? json(r)).slice(0, 700));
      const d = await E.detalleDe(P);
      const b = await c.productoBase.findUnique({ where: { id: p.baseId }, select: { pesoPromedioKg: true } });
      igual(
        `${t}, ${nombre}`,
        { ...(await E.loQueQuedo(p, P)), kg: num(d.kgRecibidos), promedio: num(b.pesoPromedioKg) },
        { costo: 6000, venta: 7800, ventaLocal: 8400, entran: queda.entran, deuda: P.total, kg: queda.kg === undefined ? queda.entran : queda.kg, promedio: queda.promedio },
      );
    }
  }
  const TODOS = Object.keys(CAMINOS);

  seccion("A · Los cuatro caminos dan los kilos del papel");
  await caso("Salame Fox, 3 piezas y 6,70 kg", { ficha: kilo(2.2), papel: [[3, 6.7]], caminos: TODOS, queda: { entran: 6.7, promedio: 2.233 } });
  await caso("Salamin Fox, 1 pieza y 0,66 kg", { ficha: kilo(0.55), papel: [[1, 0.66]], caminos: TODOS, queda: { entran: 0.66, promedio: 0.66 } });
  await caso("recepción 652, 2 piezas y 1,40 kg", { ficha: kilo(0.55), papel: [[2, 1.4]], caminos: TODOS, queda: { entran: 1.4, promedio: 0.7 } });
  await caso("2 piezas y 8,06 kg", { ficha: kilo(4), papel: [[2, 8.06]], caminos: TODOS, queda: { entran: 8.06, promedio: 4.03 } });

  seccion("B · Los que cargó una persona mandan");
  for (const [t, kilos, promedio] of [["otros kilos", 7.9, 3.95], ["los mismos de la estimación", 8, 4]]) {
    await caso(t, {
      ficha: kilo(4), papel: [[2, 8.06]], queda: { entran: kilos, promedio }, caminos: ["sin tocar nada"],
      antes: (P) => CAMINOS["Corregir y guardar igual"].antes(P, [[2, kilos]]),
    });
    await caso(t, { ficha: kilo(4), papel: [[2, 8.06]], queda: { entran: kilos, promedio }, caminos: ["chat"], chat: { renglones: [{ renglon: 1, kilos }] } });
  }

  seccion("C · Dos renglones del mismo producto");
  await caso("un regalo que también trae kilos", { ficha: kilo(4), papel: [[2, 8.06], [1, 4.1, 0]], queda: { entran: 12.16, promedio: 4.053 } });
  await caso("uno sin kilos: queda la estimación de las 3 piezas", { ficha: kilo(4), papel: [[2, 8.06], [1, null, 0]], queda: { entran: 12, promedio: 4 } });
  await caso("el regalo que no vino no suma", { ficha: kilo(4), papel: [[2, 8.06], [1, 4.1, 0]], antes: (P) => noVino(P, 1), queda: { entran: 8.06, promedio: 4.03 } });

  seccion("D · Por bulto, y lo que solo se recibe en kilos");
  await caso("2 bultos que pesan 41,30 kg", { ficha: POR_BULTO, papel: [[2, 41.3]], caminos: ["sin tocar nada", "Coincide", "chat"], queda: { entran: 41.3, promedio: 20.65 } });
  await caso("sin peso por pieza, 2 y 8,06 kg", { ficha: kilo(null), papel: [[2, 8.06]], queda: { entran: 8.06, promedio: 1 } });

  seccion("E · Lo que no cambia");
  await caso("Das: la cantidad son los kilos", { ficha: kilo(4), papel: [[10.94, null]], queda: { entran: 10.94, promedio: null } });
  await caso("peso fijo contado por pieza", { ficha: POR_PIEZA, papel: [[3, 13.2]], queda: { entran: 3, kg: 13.5, promedio: 4.5 } });
  await caso("por unidad", { ficha: { factor: 1 }, papel: [[5, null]], queda: { entran: 5, kg: null, promedio: null } });
  await caso("por bulto cerrado", { ficha: { factor: 12 }, papel: [[2, null]], queda: { entran: 24, kg: null, promedio: null } });
  await caso("No vino", { ficha: kilo(4), papel: [[2, 8.06]], antes: (P) => noVino(P, 0), queda: { entran: 0, kg: null, promedio: null } });

  seccion("G · Lo que se leyó, en el papel que no cierra y en la receta propuesta");
  {
    const salame = await E.producto({ costo: 6000, margenes: { dep: 30, local: 40 }, ...kilo(4) });
    const queso = await E.producto({ costo: 6600, margenes: { dep: 30, local: 40 }, ...kilo(null) });
    const alfajor = await E.producto({ costo: 300, margenes: { dep: 30, local: 40 }, factor: 1 });
    const P = await E.preparar([renglon(salame, 41, 6000), renglon(queso, 5, 6600), renglon(alfajor, 41, 300), renglon(salame, 2, 24180)]);
    await c.comprobanteLinea.update({ where: { id: P.lineas[3].id }, data: { pesoKg: 8.06 } });
    const dicen = (lectura) => comoLoEntendio({ lectura }).productos.map((p) => [p.textoCantidad, p.textoPrecio, p.neto]);
    const esperado = [["41 kg", "el kilo", 6000], ["5 kg", "el kilo", 6600], ["41 unidades", null, null], ["2 piezas · 8.06 kg", null, null]];
    const leido = await E.loLeido(P);
    igual("el papel que no cierra", dicen(leido), esperado);

    // La propuesta guarda la lectura como salió del lector: sin orden y sin saber de kilos.
    const { proveedorId } = await c.comprobanteProveedor.findUnique({ where: { id: P.lineas[0].comprobanteId } });
    const cruda = { ...leido, lineas: leido.lineas.map(({ orden, enKilos, ...l }) => l) };
    await c.recetaPropuestaProveedor.create({
      data: { grupoId: E.grupo.id, proveedorId, tipoComprobante: "A", respuestas: { explicacion: "Se lee así." }, lectura: cruda, comprobanteId: P.lineas[0].comprobanteId, modelo: "prueba", creadaEn: new Date() },
    });
    const r = await E.comoPantalla(rutaReceta, "GET", `/api/compras-proveedor/recetas/explicacion?proveedorId=${proveedorId}`);
    requerir("se abre la receta", r.ok === true, json(r).slice(0, 400));
    igual("la receta propuesta", dicen(r.propuestas[0]?.lectura), esperado);
    ok("la ficha no viaja con la lectura", !json(r.propuestas[0].lectura).includes("precio_costo"));
  }

  seccion("F · El chat");
  {
    const { P } = await entrega(kilo(4), [[2, 8.06]]);
    const pedir = (r) => E.herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: E.dep.id, renglones: [{ renglon: 1, ...r }] });
    const tres = await pedir({ cantidad: 3, motivo: MOTIVO_DIFERENCIA.SOBRANTE });
    ok("con 3 piezas en vez de 2 pide los kilos", tres.error && tres.texto.includes("8.06 kg") && tres.texto.includes("cuántos kilos"), tres.texto.slice(0, 400));
    const conKilos = await pedir({ cantidad: 3, kilos: 12.1, motivo: MOTIVO_DIFERENCIA.SOBRANTE });
    igual("con los kilos dichos, sigue y los muestra", conKilos.datos?.renglones?.[0]?.cantidad?.kilos, 12.1);
    const igualAlPapel = await pedir({ cantidad: 2 });
    igual("con las piezas del papel no los pide: muestra los suyos", igualAlPapel.datos?.renglones?.[0]?.cantidad?.kilos, 8.06);

    const q = await E.herramienta("consultar_recepcion_preparada", { recepcion: P.pedidoId, localId: E.dep.id });
    ok("consultar_recepcion_preparada dice los del papel", !q.texto.includes("no trae los kilos") && q.texto.includes("8.06"), q.texto.slice(0, 900));
    igual("la tarjeta también", textoDeLaCantidad((await E.filasDe(P))[0]), "2 u · 8,06 kg");
  }
  await caso("no llegó ninguna pieza", { ficha: kilo(4), papel: [[2, 8.06]], caminos: ["chat"], chat: { renglones: [{ renglon: 1, cantidad: 0, motivo: MOTIVO_DIFERENCIA.FALTANTE }] }, queda: { entran: 0, kg: null, promedio: null } });
});
