// LO CONTADO EN 0 SE VE EN 0 (2027-01-01).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- loContadoEnCero
//
// Con la hoja y las rutas de verdad: lo que dice la compra recibida sale de lo que
// el cierre dejó escrito. Lo que dice la lista mientras se recibe está en
// `recibirMercaderiaEscritorio.test.mjs`.
//
//  A. Recibida en 0, desde la pantalla y desde el chat: 0 y $0.
//  B. Sin contar, sin el dato de cuánto entró y «No vino»: como siempre.
//  C. La vista previa del chat, con el 0 ya cargado en la pantalla.

import { correr, igual, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { formasDeRecibir } from "./lib/formasDeRecibir.mjs";

const { loQueEntro, textoDeCantidad } = await import("../../lib/compras-proveedor/loQueEntro.js");
const { gananciaDelDeposito } = await import("../../lib/compras-proveedor/gananciaDelDeposito.js");

await correr({ marca: "ci-en-cero", clienteId: 8152, conLocal: true }, async (E) => {
  const { c } = E;
  const { FALTANTE } = E.MOTIVO_DIFERENCIA;
  const { COSTO, FORMAS, entrega, contarEnCorregir } = formasDeRecibir(E);

  /** `papel`: lo que factura, lo que vale a tus precios, y cuántas piezas espera Corregir. */
  const PAPELES = {
    "los kilos en la cantidad": { f: { ...FORMAS["por kilo"], precio: COSTO, columna: null }, renglones: [[41]], piezas: 10.25, dice: "41 kg", vale: 246000, cero: "0 kg" },
    "los kilos en su columna": { f: FORMAS["por kilo"], renglones: [[10]], piezas: 10, dice: "41 kg", vale: 246000, cero: "0 kg" },
    "por bulto": { f: FORMAS["por bulto"], renglones: [[10]], piezas: 10, dice: "10 bultos de 12", vale: 60000, cero: "0 bultos de 12" },
    "con regalo": { f: FORMAS["por bulto"], renglones: [[10], [2, 0]], piezas: 12, dice: "12 bultos de 12", vale: 72000, cero: "0 bultos de 12" },
  };
  const soloLosKilos = (P, kilos) =>
    E.enLaHoja(P, async (h) => {
      await h.escribir("Kilos", kilos);
      await h.tocar(FALTANTE);
      await h.tocar("✓ Revisado y seguir");
    });
  /** Lo que muestra la compra ya recibida, en la lista y en los importes. */
  const recibida = async (P) => {
    const { grupos, sinComprobante } = await E.conciliacionDe(P);
    const filas = grupos.flatMap((g) => g.filas);
    const [r] = loQueEntro({ filas, sinComprobante }).delPapel;
    const { interno, ganancia } = gananciaDelDeposito(filas, { totalDelPapel: P.total });
    return [textoDeCantidad(r), r.total, interno, ganancia];
  };
  const porChat = (P, dicho) => E.cerrarPorChat(P, dicho ? { renglones: [{ renglon: 1, motivo: FALTANTE, ...dicho }] } : {});

  for (const [cual, { f, renglones, piezas, dice, vale, cero }] of Object.entries(PAPELES)) {
    const porKilo = f.ficha.enKilos === true;
    const enLaCantidad = porKilo && f.columna === null;
    const nueva = async () => {
      const e = await entrega(f, renglones);
      if (porKilo) e.P.total = vale;
      return e;
    };

    seccion(`A · Recibida en 0: ${cual}`);
    for (const [como, recibir] of Object.entries({
      "contada en 0 en la pantalla": async (P) => { await contarEnCorregir(P, 0, piezas); return E.cerrarPorPantalla(P); },
      "contada en 0 en la pantalla y cerrada por el chat": async (P) => { await contarEnCorregir(P, 0, piezas); return porChat(P); },
      "dicha en 0 por el chat": (P) => porChat(P, { cantidad: 0 }),
      "contada 8 en la pantalla y dicha en 0 por el chat": async (P) => { await contarEnCorregir(P, 8, piezas, { kilos: porKilo ? 33.5 : undefined }); return porChat(P, { cantidad: 0 }); },
      ...(enLaCantidad ? { "con 0 kilos en la pantalla": async (P) => { await soloLosKilos(P, 0); return E.cerrarPorPantalla(P); } } : {}),
      ...(porKilo ? { "dichos 0 kilos por el chat": (P) => porChat(P, { kilos: 0 }) } : {}),
    })) {
      const { p, P } = await nueva();
      const r = await recibir(P);
      requerir(`${como}: se cierra`, r.ok === true, r.texto ?? r.error);
      const { entran, deuda } = await E.loQueQuedo(p, P);
      igual(`${cual} · ${como}: al stock, lo que se debe y el motivo`, [entran, deuda, (await E.detalleDe(P)).motivoPrincipal], [0, renglones.length > 1 ? 60000 : vale, FALTANTE]);
      igual(`${cual} · ${como}: se ve en 0 y vale $0`, await recibida(P), [cero, 0, 0, renglones.length > 1 ? -60000 : -vale]);
    }

    seccion(`C · La vista previa del chat, sin decir nada: ${cual}`);
    for (const [como, contar] of Object.entries({
      "contada en 0 en la pantalla": (P) => contarEnCorregir(P, 0, piezas),
      ...(enLaCantidad ? { "con 0 kilos en la pantalla": (P) => soloLosKilos(P, 0) } : {}),
    })) {
      const { P } = await nueva();
      const vistaDe = async (args = {}) => {
        const { aIngresar, kilos, diferenciaContraElPapel, diferenciaContraElPedido } =
          (await E.herramienta("previsualizar_confirmar_recepcion", { recepcion: P.pedidoId, localId: E.dep.id, ...args })).datos?.renglones?.[0]?.cantidad ?? {};
        return [aIngresar, kilos, diferenciaContraElPapel, diferenciaContraElPedido];
      };
      await contar(P);
      const sinDecir = await vistaDe();
      igual(`${cual} · ${como}: entran 0, y cuánto falta`, sinDecir, enLaCantidad ? [0, undefined, -41, -41] : [0, porKilo ? 0 : undefined, undefined, -piezas]);
      igual(`${cual} · ${como}: lo mismo que dicho por el chat`, sinDecir, await vistaDe({ renglones: [{ renglon: 1, cantidad: 0, motivo: FALTANTE }] }));
    }

    if (renglones.length > 1) continue;
    seccion(`B · Lo que no es un 0: ${cual}`);
    {
      const { P } = await nueva();
      requerir("se cierra sin contar", (await E.cerrarPorPantalla(P)).ok === true);
      const comoSiempre = [dice, vale, vale, 0];
      igual(`${cual} · sin contar: lo del papel`, await recibida(P), comoSiempre);
      // Una compra de antes de que el cierre guardara cuánto entró.
      const sinElDato = { stockIngresado: null, stockIngresadoUnidad: null, unidadesFisicas: null, unidadesSueltas: null, kgRecibidos: null };
      for (const cantidadRecibida of [null, 0]) {
        await c.pedidoProveedorDetalle.update({ where: { id: P.det }, data: { ...sinElDato, cantidadRecibida } });
        igual(`${cual} · sin el dato de cuánto entró (${cantidadRecibida}): lo del papel`, await recibida(P), comoSiempre);
      }
      // Cerrada sin que nadie la contara ni dijera nada: no se sabe.
      await c.pedidoProveedorDetalle.update({ where: { id: P.det }, data: { ...sinElDato, cantidadRecibida: null, stockIngresado: 0 } });
      igual(`${cual} · no entró nada y nadie lo contó: como siempre`, await recibida(P), comoSiempre);
    }
    {
      const { P } = await nueva();
      requerir("se marca que no vino", (await E.noVino(P, 0)).ok === true);
      requerir("se cierra", (await E.cerrarPorPantalla(P)).ok === true);
      igual(`${cual} · «No vino»: como siempre`, (await recibida(P)).slice(0, 2), [cero, 0]);
    }
  }
});
