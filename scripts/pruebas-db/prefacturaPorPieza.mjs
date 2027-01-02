// LA PREFACTURA DE LO QUE VA POR PIEZA Y SE PAGA POR KILO (2027-01-02).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- prefacturaPorPieza
//
// 3 piezas de salame de 4 kg a $8.000 el kilo son $96.000. El texto, el PDF y
// la ventana que se abre al guardar decían 3 × $8.000 = $24.000. Acá el pedido
// se crea por la ruta del editor, y se comparan los tres sobre lo que devuelven
// `obtener` y `exportar-pdf`, contra la base: el PDF lee los pesos de la ficha.
//
//  A. El fiambre, con y sin peso, al lado de un pack.
//  B. Un pedido de packs: el PDF escribe lo mismo que antes, texto por texto.
//  C. El papel del proveedor no lleva ni una cifra de plata.

import { correr, igual, ok, requerir, seccion } from "./lib/entregaPreparada.mjs";
import { textosDelPdf } from "./lib/textosDelPdf.mjs";

const { textoDeLaPrefactura, textoParaElProveedor, totalEstimadoDelPedido } = await import("../../lib/compras-proveedor/textoPedido.js");
const rutaPdf = await import("../../app/api/compras-proveedor/exportar-pdf/[id]/route.js");
const rutaObtener = await import("../../app/api/compras-proveedor/obtener/route.js");

await correr({ marca: "ci-prefactura", clienteId: 8133 }, async (E) => {
  const FIAMBRE = { enKilos: true };
  const pdf = async (P, documento) => {
    const r = await E.comoPantalla(rutaPdf, "GET", `/api/compras-proveedor/exportar-pdf/${P.pedidoId}?documento=${documento}`, { params: { id: String(P.pedidoId) } });
    requerir(`baja el PDF (${documento})`, r.status === 200 && !!r.pdf, JSON.stringify(r).slice(0, 300));
    return textosDelPdf(r.pdf);
  };
  const obtener = async (P) => (await E.comoPantalla(rutaObtener, "GET", `/api/compras-proveedor/obtener?id=${P.pedidoId}`)).item;
  const renglones = (texto) => texto.split("\n").filter((l) => /^\d+\. |Total/.test(l)).map((l) => l.replace(/^(\d+)\. .*?(\([^)]*\))?: /, "$1. "));
  /** Lo que el PDF escribe desde los encabezados de las columnas, sin nombres ni SKU. */
  const tabla = (textos) => textos.slice(textos.indexOf("Producto") + 1).filter((t) => !/^TORO|^SKU$|^-$|^P\d/.test(t));

  const salame = await E.producto({ costo: 8000, ...FIAMBRE });
  const gaseosa = await E.producto({ costo: 13950, factor: 6 });
  const sinPeso = await E.producto({ costo: 5000, ...FIAMBRE, ficha: { pesoReferenciaKg: null } });
  const agua = await E.producto({ costo: 1600, factor: 20 });

  seccion("A · Por pieza y pagado por kilo");
  const A = await E.pedir([{ p: salame, cantidad: 3 }, { p: gaseosa, cantidad: 10 }]);
  const item = await obtener(A);
  igual("el texto", renglones(textoDeLaPrefactura(item)), ["1. 3 UNIDAD (12 kg) × $8.000,00 = $96.000,00", "2. 10 BULTO × $13.950,00 = $139.500,00", "*Total estimado: $235.500,00*"]);
  igual("la ventana suma lo mismo que el pedido", [totalEstimadoDelPedido(item), Number(item.totalEstimado)], [235500, 235500]);
  const delPdf = await pdf(A, "prefactura");
  igual("el PDF", tabla(delPdf), [
    "Cant.", "Unidad", "Costo", "Subtotal",
    "3", "UNIDAD", "(12 kg)", "$8.000,00", "$96.000,00",
    "10", "BULTO", "$13.950,00", "$139.500,00",
    "Total estimado:", "$235.500,00",
  ]);

  const S = await E.pedir([{ p: sinPeso, cantidad: 3 }, { p: gaseosa, cantidad: 1 }]);
  igual("sin peso, el texto va sin importe y no suma", renglones(textoDeLaPrefactura(await obtener(S))), ["1. 3 UNIDAD", "2. 1 BULTO × $13.950,00 = $13.950,00", "*Total estimado: $13.950,00*"]);
  const delSinPeso = tabla(await pdf(S, "prefactura"));
  ok("sin peso, el PDF tampoco lo suma", delSinPeso.at(-1) === "$13.950,00" && !delSinPeso.includes("$15.000,00"), delSinPeso.join("|"));

  seccion("B · Packs: lo de siempre");
  // Sin pack, con el modo de compra que pone la ficha sola (`crear/route.js`).
  const suelto = await E.producto({ costo: 950, factor: 1, ficha: { modoCompraProveedor: "BULTO" } });
  const B = await E.pedir([{ p: agua, cantidad: 20 }, { p: gaseosa, cantidad: 2 }, { p: suelto, cantidad: 3, unidad: "UNIDAD" }]);
  igual("el texto", renglones(textoDeLaPrefactura(await obtener(B))), ["1. 20 BULTO × $1.600,00 = $32.000,00", "2. 2 BULTO × $13.950,00 = $27.900,00", "3. 3 UNIDAD × $950,00 = $2.850,00", "*Total estimado: $62.750,00*"]);
  igual("el PDF", tabla(await pdf(B, "prefactura")), [
    "Cant.", "Unidad", "Costo", "Subtotal",
    "20", "BULTO", "$1.600,00", "$32.000,00",
    "2", "BULTO", "$13.950,00", "$27.900,00",
    "3", "UNIDAD", "$950,00", "$2.850,00",
    "Total estimado:", "$62.750,00",
  ]);

  seccion("C · El papel del proveedor");
  igual("el PDF", tabla(await pdf(A, "proveedor")), ["Cantidad", "3 piezas", "10 × 6 = 60 unidades"]);
  ok("el texto, sin plata", !/\$|total|12 kg/i.test(textoParaElProveedor(item)), textoParaElProveedor(item));
});
