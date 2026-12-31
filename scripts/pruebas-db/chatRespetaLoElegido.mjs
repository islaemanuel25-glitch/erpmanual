// CONFIRMAR POR EL CHAT RESPETA EL COSTO YA ELEGIDO EN LA PANTALLA (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- chatRespetaLoElegido
//
// Se dejaba el costo propio en Corregir, se confirmaba por el chat sin decir qué
// costo usar y entraba el más alto. Ahora lo contestado queda, diga lo que diga
// costoMasivo; solo lo cambia el costo dicho para ese renglón, y se avisa. Lo que
// nadie contestó, o dejó de valer, sigue como siempre. En cada caso se mira el
// costo que queda en el producto.

import { correr, igual, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";

import { DECISION_DE_PRECIO } from "@/lib/compras-proveedor/decisionDePrecio";

const { ACEPTA_FACTURA, DEJA_EL_MIO } = DECISION_DE_PRECIO;
const DE_6 = { enQueViene: "bulto", unidadesPorBulto: 6 };

await correr({ marca: "ci-chat-elegido", clienteId: 8133 }, async (E) => {
  const { dep, renglon, elegir, moverLaFicha } = E;

  seccion("Confirmar por el chat");
  const costoEn = (costo) => ({ renglones: [{ renglon: 1, costo }] });
  /** Confirma por el chat y devuelve el costo que quedó y lo que dijo la previsualización. */
  async function porElChat(t, P, p, args = {}) {
    const r = await E.cerrarPorChat(P, args);
    requerir(`${t}: se confirma por el chat`, r.ok === true, r.texto?.slice(0, 400));
    const { datos } = r.vista;
    return { costo: await E.costoDe(p), avisa: (datos.renglones[0].costo?.cambiaLoElegido ?? null) !== null, yaElegidos: datos.preciosYaElegidos };
  }
  const NADA = ["sin decir nada", {}];
  const MASIVOS = ["mayor", "papel", "erp"].map((x) => [`con costoMasivo ${x}`, { costoMasivo: x }]);
  // [qué se eligió, costo del ERP, costo del papel, decisión, lo que queda, [cómo se confirma, args, costo] que lo cambian]
  for (const [t, erp, papel, decision, queda, cambian] of [
    ["dejado, suba mayor", 9600, 12000, DEJA_EL_MIO, 9600, [["papel", 12000], [10000, 10000]]],
    ["dejado, suba de más del 35 %", 1000, 1500, DEJA_EL_MIO, 1000, [["papel", 1500]]],
    ["aceptado, baja", 1000, 800, ACEPTA_FACTURA, 800, [["erp", 1000], [900, 900]]],
    ["aceptado, suba menor", 1000, 1050, ACEPTA_FACTURA, 1050, [["erp", 1000]]],
  ]) {
    const que = decision === ACEPTA_FACTURA ? "papel" : "erp";
    const elegido = async () => {
      const p = await E.producto({ costo: erp, factor: 1 });
      const P = await E.preparar([renglon(p, 5, papel)]);
      await elegir(P, decision);
      return [p, P];
    };
    for (const [como, args] of [NADA, ...MASIVOS, [`con ${que} en ese renglón`, costoEn(que)]]) {
      const [p, P] = await elegido();
      igual(`${t}, ${como}: queda lo elegido`, await porElChat(`${t}, ${como}`, P, p, args), { costo: queda, avisa: false, yaElegidos: 1 });
    }
    for (const [pedido, costo] of cambian) {
      const [p, P] = await elegido();
      igual(`${t}, con ${pedido} en ese renglón: cambia y lo avisa`, await porElChat(`${t}, con ${pedido}`, P, p, costoEn(pedido)), { costo, avisa: true, yaElegidos: 0 });
    }
  }
  for (const [como, args, costo] of [[...NADA, 12000], [...MASIVOS[0], 12000], [...MASIVOS[1], 12000], [...MASIVOS[2], 9600]]) {
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    igual(`sin contestar, ${como}`, await porElChat(`sin contestar, ${como}`, P, p, args), { costo, avisa: false, yaElegidos: 0 });
  }
  {
    const p = await E.producto({ costo: 1000, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 1500)]);
    const r = await E.cerrarPorChat(P);
    ok("sin contestar y con más del 35 %, frena como siempre", r.ok === false && /no trae ninguna opción marcada/.test(r.texto), r.texto?.slice(0, 300));
  }
  for (const [como, args, costoDelOtro] of [[...NADA, 12000], [...MASIVOS[1], 12000], [...MASIVOS[2], 9600]]) {
    const [p, otro] = [await E.producto({ costo: 9600, factor: 1 }), await E.producto({ costo: 9600, factor: 1 })];
    const P = await E.preparar([renglon(p, 5, 12000), renglon(otro, 5, 12000)]);
    await elegir(P, DEJA_EL_MIO);
    const v = await E.herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: dep.id, ...args });
    ok(`uno contestado y otro no, ${como}: lo dice`, /1 producto ya tenía el costo elegido en la recepción: no se toca/.test(v.texto), v.texto.slice(0, 300));
    igual(`uno contestado y otro no, ${como}`, [await porElChat(como, P, p, args), await E.costoDe(otro)], [{ costo: 9600, avisa: false, yaElegidos: 1 }, costoDelOtro]);
  }
  // Lo elegido ya no vale: va el más alto, como lo que nadie contestó.
  for (const [t, erp, papel, decision, otro, costo] of [
    ["dejado, y se movió la ficha", 9600, 12000, DEJA_EL_MIO, 10000, 12000],
    ["aceptada una baja, y se movió la ficha", 1000, 800, ACEPTA_FACTURA, 1100, 1100],
  ]) {
    const p = await E.producto({ costo: erp, factor: 1 });
    const P = await E.preparar([renglon(p, 5, papel)]);
    await elegir(P, decision);
    await moverLaFicha(p, otro);
    igual(t, await porElChat(t, P, p), { costo, avisa: false, yaElegidos: 0 });
  }
  for (const [t, cambiar, args] of [
    ["dejado, y el regalo no vino", (P) => E.noVino(P, 1), {}],
    ["dejado, y por el chat se cuenta que el regalo no vino", null, { renglones: [{ renglon: 1, cantidad: 5, motivo: E.MOTIVO_DIFERENCIA.FALTANTE }] }],
  ]) {
    const p = await E.producto({ costo: 45000, factor: 6 });
    const P = await E.preparar([renglon(p, 5, 59718.55, DE_6), renglon(p, 1, 0, DE_6)]);
    await elegir(P, DEJA_EL_MIO);
    if (cambiar) requerir(t, (await cambiar(P)).ok === true);
    igual(t, await porElChat(t, P, p, args), { costo: 59718.55, avisa: false, yaElegidos: 0 });
  }
  {
    const p = await E.producto({ costo: 9600, factor: 1 });
    const P = await E.preparar([renglon(p, 5, 12000)]);
    await elegir(P, DEJA_EL_MIO);
    const Q = await E.sumarPapel(P, [renglon(p, 5, 13000)]);
    const t = "dejado, y otro papel cambió el precio";
    igual(t, await porElChat(t, Q, p), { costo: 12500, avisa: false, yaElegidos: 0 });
  }
});
