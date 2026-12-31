// scripts/pruebas-db/panelActividad.mjs
// "ACTIVIDAD RECIENTE" DEL PANEL: EN PALABRAS, CON EL PRODUCTO, Y SIN LO QUE NO SE MOVIÓ (2026-12-31).
//
//   DATABASE_URL=postgresql://…@localhost:5432/erpazul_al AUTH_SECRET=… \
//     node --import ./scripts/alias-loader.mjs scripts/pruebas-db/panelActividad.mjs
//
// Decía "Stock: CONTROL_CONTEO (20 → 18)", sin nombrar el producto, y un conteo
// de 50 que encontró 50 aparecía como un movimiento. Las filas se escriben con
// las acciones de donde las toman las rutas y se leen por la ruta del Panel.
//
// NO se corre contra producción: `clientePrisma.mjs` en ESCRITURA exige host
// local y NODE_ENV distinto de production, y aborta si no.

import { crearClientePrisma, ESCRITURA } from "../lib/clientePrisma.mjs";

const c = await crearClientePrisma({ nivel: ESCRITURA });
if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = "prueba-panel-actividad-0123456789";
const { montarLocalPos, pedido, leer } = await import("./lib/aud2Fixture.mjs");
const { ACCION_AUDITORIA_CONTROL } = await import("../../lib/stock/control/controlStock.js");
const { ACCION_AUDITORIA_AJUSTE } = await import("../../lib/stock/ajusteManual.js");
const { ACCIONES_RECEPCION } = await import("../../lib/transferencias/recepcion.js");
const actividad = await import("../../app/api/dashboard/actividad/route.js");

let pasadas = 0;
const fallas = [];
const json = (x) => JSON.stringify(x);
function igual(t, o, e) {
  if (json(o) === json(e)) { pasadas += 1; console.log(`  ✓ ${t}`); }
  else { fallas.push(`${t} — esperado ${json(e)}, obtenido ${json(o)}`); console.log(`  ✗ ${t} — esperado ${json(e)}, obtenido ${json(o)}`); }
}

const marca = `ci-panel-${Date.now()}`;

try {
  const f = await montarLocalPos(c, { marca, permisos: ["auditoria.ver", "stock.ver"] });
  const nombre = `${marca}-producto`;
  let minuto = 0;
  // Cada una un minuto más vieja que la anterior: el orden es el de la lista.
  const anotar = (accion, cantidadAnterior, cantidadNueva, mas = {}) =>
    c.auditoriaStock.create({
      data: {
        grupoId: f.grupo.id, localId: f.local.id, productoLocalId: f.producto.productoLocalId, userId: f.cuenta.id,
        accion, cantidadAnterior, cantidadNueva, createdAt: new Date(Date.now() - (minuto += 1) * 60000), ...mas,
      },
    });
  const pedir = async (limite) => {
    const r = await leer(await actividad.GET(pedido(`http://ci/api/dashboard/actividad?limite=${limite}`, f.quien, null, "GET")));
    return [r.status, (r.actividad || []).map((x) => x.descripcion)];
  };

  for (let i = 0; i < 4; i++) await anotar(ACCION_AUDITORIA_CONTROL.CONTEO, 50, 50);
  await anotar(ACCION_AUDITORIA_CONTROL.CONTEO, 20, 18);
  await anotar(ACCIONES_RECEPCION.FALTANTE, 76, 77);
  await anotar(ACCION_AUDITORIA_AJUSTE.restar, 5, 3.5, { motivo: "Rotura" });
  await anotar("LIMITES", null, null, { stockMinAnterior: 1, stockMinNuevo: 2 });
  await anotar(ACCION_AUDITORIA_CONTROL.PUESTO_EN_CERO, 3, 0, { productoLocalId: 2147483000 });

  igual("cada movimiento en palabras y con el producto; los conteos que no cambiaron nada, no", await pedir(15), [200, [
    `${nombre} (20 → 18): Conteo aceptado en el Control de stock`,
    `${nombre} (76 → 77): Faltó al recibir una transferencia (vuelve al que la mandó)`,
    `${nombre} (5 → 3,5): Ajuste manual de stock (se restó) — Rotura`,
    `${nombre}: Cambio del mínimo y el máximo de stock`,
    "Producto (3 → 0): Puesto en cero al terminar el Control de stock (nadie lo contó)",
  ]]);
  igual("y no se comen el lugar de los que sí: pidiendo dos, vienen dos", await pedir(2), [200, [
    `${nombre} (20 → 18): Conteo aceptado en el Control de stock`,
    `${nombre} (76 → 77): Faltó al recibir una transferencia (vuelve al que la mandó)`,
  ]]);
} catch (e) {
  fallas.push(`excepción: ${e.message}`);
  console.error(e);
} finally {
  await c.$disconnect();
}

console.log(`\n${pasadas} en verde, ${fallas.length} en rojo`);
if (fallas.length) {
  for (const x of fallas) console.log(`  ✗ ${x}`);
  process.exit(1);
}
