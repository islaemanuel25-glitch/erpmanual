// ARMA LA MIGRACIÓN QUE DESHACE LA REPARACIÓN DEL COSTO DIVIDIDO POR EL PACK (INC-0016).
//
//   node scripts/correcciones/reversionReparacionCostoDividido.mjs [--migracion <carpeta>] [--firma cantidad-en-unidades]
//
// Con `--firma cantidad-en-unidades` deshace solo la reparación del INC-0017
// (las tandas de la fuente "precio del renglón llevado a la unidad") y deja la
// del INC-0016 como está. Sin `--firma`, todas.
//
// No toca la base y no necesita datos: escribe en
// `prisma/migrations/<fecha>_revierte_reparacion_costo_dividido/` la migración
// que lee "ReparacionCostoVenta" y devuelve cada renglón y cada venta a su
// valor de antes (`REVERSION_SQL` de `reparacionCostoDividido.mjs`). Se commitea
// y se despliega como cualquier migración: un paso de datos que corre en
// producción no va como script (CLAUDE.md, "Scripts que tocan la base").

import fs from "node:fs";
import path from "node:path";
import { armarReversion } from "./reparacionCostoDividido.mjs";
import { FUENTES_DE_LA_FIRMA, firmaPedida } from "./firmaPedida.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--migracion");
const firma = firmaPedida(args);
const RAIZ = path.resolve(import.meta.dirname, "../..");
const sello = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
const sufijo = firma ? `revierte_reparacion_costo_${firma.sufijo}` : "revierte_reparacion_costo_dividido";
const carpeta = i > -1 && args[i + 1] ? args[i + 1] : path.join(RAIZ, "prisma/migrations", `${sello}_${sufijo}`);

fs.mkdirSync(carpeta, { recursive: true });
fs.writeFileSync(path.join(carpeta, "migration.sql"), armarReversion({ fuentes: firma ? FUENTES_DE_LA_FIRMA[firma.firma] : null }));
console.log(`Reversión escrita en ${path.relative(RAIZ, carpeta) || carpeta}.`);
