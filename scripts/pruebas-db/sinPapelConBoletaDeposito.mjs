// Lo que llega sin papel junto con una factura, recibido en el depósito: los
// casos, el pago, lo que no tiene precio y anular (`lib/casosSinPapelConBoleta.mjs`).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- sinPapelConBoletaDeposito

import { correr } from "./lib/entregaPreparada.mjs";
import { elPagoYAnular, losCasos } from "./lib/casosSinPapelConBoleta.mjs";

await correr({ marca: "ci-sinpapel", clienteId: 8143, conLocal: true }, async (E) => {
  await losCasos(E);
  await elPagoYAnular(E);
});
