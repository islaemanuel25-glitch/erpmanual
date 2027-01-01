// Lo que llega sin papel junto con una factura, recibido en un local: la deuda
// es la misma que en el depósito (`lib/casosSinPapelConBoleta.mjs`).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al npm run test:db -- sinPapelConBoletaLocal

import { correr } from "./lib/entregaPreparada.mjs";
import { losCasos } from "./lib/casosSinPapelConBoleta.mjs";

await correr({ marca: "ci-sinpapel-l", clienteId: 8144, conLocal: true, recibeElLocal: true }, (E) => losCasos(E, { enElLocal: true }));
