// lib/compras-proveedor/costoMaestro.js
//
// Persistencia del "costo real/maestro" del producto cuando se edita o confirma
// el costo en un pedido a proveedor. Reutilizable por editar-item, crear y recibir.
//
// El costo maestro (ProductoBase.precio_costo / ProductoLocal.precio_costo) se
// almacena POR BULTO cuando factor_pack > 1 — misma convención que el editor de
// productos y el reporte valorizado, que dividen por factor_pack para el unitario.
// Fiambre (modoCompraProveedor === "UNIDAD") y KG se guardan por kg (sin factor).
//
// El margen NO se toca nunca desde compras. El precio de venta SÍ se recalcula, en
// la ficha y en TODAS las ubicaciones donde se usa el producto, con la regla que vale
// en cada una: la suya, o la del depósito si lo sigue. Un costo que sube sin arrastrar los precios deja
// locales vendiendo por debajo del costo.

// Ruta relativa (no alias "@/") porque este archivo se importa en tests node.
import { esComboBase } from "../combos/guards.js";
import { localPropietarioDelCosto, mismoCosto, puedeEditarCosto } from "../productos/propiedadCosto.js";
import { precioDeLaRegla, reglaQueVale } from "../precios/reglaDeLaUbicacion.js";
import { propagarCostoALocales, SELECT_FICHA_PARA_PROPAGAR, UBICACIONES_SELECT } from "../precios/propagarCostoALocales.js";

import { comoViene, costoEnLaUnidad } from "../unidades/reglaDeUnidades.js";

/**
 * Convierte el costo de la línea, EN LA UNIDAD EN QUE ESTÁ, al costo maestro
 * almacenado. Devuelve null si el costo no es un número válido > 0 (no se
 * propaga).
 *
 * No decide en qué escala está el número: eso lo contesta la regla única
 * (`escalaDelCosto`, en `lib/unidades/reglaDeUnidades.js`) antes de llamar, y
 * quien llama pasa la unidad que la regla dijo. Hasta el 2026-11-04 esta
 * función lo decidía sola, con un umbral propio del 50 % contra el costo de hoy:
 * una línea por unidad a $21.000 de un pack de 12 a $38.400 quedaba "en la
 * escala del bulto" y se escribía como costo maestro, cuando la recepción ni
 * siquiera la leía así.
 */
export function costoLineaAMaestro({
  precioCosto,
  unidad,
  factorPack,
  modoCompraProveedor,
  unidadMedida,
} = {}) {
  const costo = Number(precioCosto);
  if (!Number.isFinite(costo) || costo <= 0) return null;

  // El costo de línea puede venir con alta precisión (hasta 6 decimales), p.ej. el
  // unitario derivado de un pack con factor no divisor (1480/18 = 82,222222…).
  // Se multiplica a precisión completa y recién el costo maestro FINAL se redondea
  // a 2 decimales (moneda). Así 82,222222 × 18 = 1.479,999996 → $1.480,00 (no 1.479,96).
  const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

  // Cómo viene el producto lo dice la ficha, con la regla única: fiambre y kilo
  // guardan el costo por kilo, y solo un pack tiene bulto por el que multiplicar.
  const ficha = { factor_pack: factorPack, modoCompraProveedor, unidad_medida: unidadMedida };
  const { naturaleza, factor } = comoViene(ficha);

  // Fiambre o KG: el costo ya está en la unidad almacenada (por kg).
  if (naturaleza === "FIAMBRE" || naturaleza === "KG") return round2(costo);

  // Línea por unidad en producto pack → costo por bulto. La cuenta es la de la
  // pieza única (tanda 11): `costoEnLaUnidad`, de UNIDAD a BULTO, exacta; recién
  // el costo maestro final se redondea a centavos.
  if (unidad === "UNIDAD" && factor > 1) {
    return round2(costoEnLaUnidad({ costo, de: "UNIDAD", a: "BULTO", base: ficha }));
  }

  // BULTO (ya por bulto) o producto sin pack.
  return round2(costo);
}

// Actualiza el costo real del producto y, si el costo cambió, su precio_venta:
//   - ProductoBase, con la regla del depósito                             (maestro)
//   - TODAS las ProductoLocal, cada una con su regla (`propagarCostoALocales`)
// No toca `margen` ni `redondeo_100`: el margen configurado entra como dato y sale
// igual. Sin regla automática el precio no se toca, para no pisar uno manual.
// `db` = cliente Prisma o tx de transacción.
//
// PROPIEDAD DEL COSTO: si el llamador indica `operadoDesdeLocalId` (la ubicación
// dueña de la operación) + `depositoLocalId`, solo se escribe el costo cuando esa
// ubicación es DUEÑA del producto (depósito para productos de depósito; el local
// creador para exclusivos). Un local que compra un producto del DEPÓSITO NO toca
// ningún costo (ni maestro ni override) — decisión de negocio. Omitir esos
// parámetros preserva el comportamiento previo (compat).
export async function actualizarCostoRealProducto(
  db,
  { productoLocalId, costoMaestro, operadoDesdeLocalId, depositoLocalId, precarga = null } = {}
) {
  const costo = Number(costoMaestro);
  if (!Number.isFinite(costo) || costo <= 0) return;

  // Con `precarga` (de `precargarCostoReal`) lo que se lee sale de ahí; el
  // producto que no está, se lee como siempre.
  const leido = precarga?.get(Number(productoLocalId)) ?? null;
  const pl = leido ? leido.pl : await db.productoLocal.findUnique({
    where: { id: Number(productoLocalId) },
    select: PL_SELECT,
  });
  if (!pl) return;
  // Chokepoint central: los combos no tienen costo físico que propagar.
  if (esComboBase(pl.base)) return;

  // Regla de propiedad: solo el dueño del producto puede mover su costo.
  if (operadoDesdeLocalId !== undefined && operadoDesdeLocalId !== null) {
    const permitido = puedeEditarCosto(
      operadoDesdeLocalId,
      pl.base?.creadoEnLocalId ?? null,
      depositoLocalId ?? null
    );
    if (!permitido) return; // p. ej. local comprando un producto del depósito → no tocar costo
  }

  const base = leido ? leido.base : await db.productoBase.findUnique({
    where: { id: pl.baseId },
    select: SELECT_FICHA_PARA_PROPAGAR,
  });
  if (!base) return;

  const ubicaciones = leido
    ? leido.ubicaciones
    : await db.productoLocal.findMany({ where: { baseId: pl.baseId }, select: UBICACIONES_SELECT });
  const ficha = { ...base, id: pl.baseId };
  const duenoLocalId = localPropietarioDelCosto(ficha.creadoEnLocalId ?? null, depositoLocalId ?? null);
  const duena = ubicaciones.find((u) => duenoLocalId !== null && Number(u.localId) === duenoLocalId) ?? null;

  // ProductoBase: la venta, con la regla del depósito y solo si el costo cambió.
  // Recibir al mismo costo no mueve ningún precio.
  const dataBase = { precio_costo: costo };
  const ventaBase = mismoCosto(base.precio_costo, costo) ? null : precioDeLaRegla({ ficha, regla: reglaQueVale({ ficha, duena }), costo });
  if (ventaBase !== null) dataBase.precio_venta = ventaBase;
  await db.productoBase.update({ where: { id: pl.baseId }, data: dataBase });

  // TODAS las ubicaciones donde se usa el producto, cada una con SU regla.
  //
  // Antes acá solo se actualizaba el ProductoLocal de quien compraba (`pl.id`). Como
  // las compras del depósito son el camino por el que realmente se mueve el costo
  // maestro en producción, los locales quedaban con el costo y el precio viejos:
  // costo 10 → 20 y la venta del local seguía en 13, vendiendo bajo costo sin aviso.
  const propagacion = await propagarCostoALocales(db, {
    ficha,
    costo,
    duenoLocalId,
    ventaDeLaFicha: ventaBase ?? undefined,
    ubicacionesLeidas: ubicaciones,
  });

  // Lo precargado queda como lo escrito: otro renglón del mismo producto parte de acá.
  if (leido) {
    Object.assign(leido.base, dataBase);
    const ventas = new Map(propagacion.actualizadas.map((a) => [a.localId, a.precioNuevo]));
    for (const u of ubicaciones) {
      u.precio_costo = costo;
      if (ventas.has(u.localId)) u.precio_venta = ventas.get(u.localId);
    }
  }

  // Sin margen configurado no hay regla automática y el precio no se toca, para no
  // pisar uno puesto a mano. Pero que no se toque no puede ser silencioso cuando
  // quedó por debajo del costo: eso es exactamente vender perdiendo.
  const enRiesgo = propagacion.sinMargen.filter((x) => x.bajoCosto);
  if (enRiesgo.length > 0) {
    console.warn(
      `[costoMaestro] producto ${pl.baseId}: costo nuevo ${costo} y ${enRiesgo.length} ubicación(es) ` +
        `sin margen configurado quedaron con precio por debajo del costo: ` +
        enRiesgo.map((x) => `local ${x.localId} ($${x.precioVenta})`).join(", ")
    );
  }

  return propagacion;
}

const PL_SELECT = Object.freeze({
  id: true,
  baseId: true,
  margen: true,
  base: { select: { es_combo: true, creadoEnLocalId: true } },
});

/**
 * LO QUE `actualizarCostoRealProducto` LEE, PARA MUCHOS PRODUCTOS DE UNA VEZ
 * (2026-12-11).
 *
 * El cierre de una recepción de 300 renglones que cambian el costo hacía
 * cuatro lecturas por producto —la ubicación, su ficha dos veces y las
 * ubicaciones de la ficha—: 1.200 idas a la base adentro de la transacción,
 * ~1,9 s medidos. Acá son cuatro en total, con los mismos select.
 *
 * Vale mientras nada más del cierre cambie lo leído: el costo y los precios que
 * escribe `actualizarCostoRealProducto` los anota ella misma acá, para el otro
 * renglón que traiga el mismo producto. Un cierre que crea ubicaciones (el de un
 * local) tiene que anotarlas con `conSuUbicacion`.
 *
 * @returns Map de productoLocalId → `{ pl, base, ubicaciones }`
 */
export async function precargarCostoReal(db, productoLocalIds) {
  const ids = [...new Set(productoLocalIds.map(Number).filter((id) => Number.isFinite(id) && id > 0))];
  if (!ids.length) return new Map();
  const pls = await db.productoLocal.findMany({ where: { id: { in: ids } }, select: PL_SELECT });
  const baseIds = [...new Set(pls.map((p) => p.baseId))];
  const bases = new Map((await db.productoBase.findMany({ where: { id: { in: baseIds } }, select: SELECT_FICHA_PARA_PROPAGAR })).map((b) => [b.id, b]));
  const ubicaciones = new Map(baseIds.map((id) => [id, []]));
  for (const { baseId, ...u } of await db.productoLocal.findMany({ where: { baseId: { in: baseIds } }, select: { ...UBICACIONES_SELECT, baseId: true }, orderBy: { id: "asc" } })) {
    ubicaciones.get(baseId).push(u);
  }
  const out = new Map();
  for (const pl of pls) {
    const base = bases.get(pl.baseId);
    if (base) out.set(pl.id, { pl, base, ubicaciones: ubicaciones.get(pl.baseId) });
  }
  return out;
}

/**
 * Deja en la precarga la ubicación `propia` (con los campos de
 * `UBICACIONES_SELECT`) del mismo producto que `deOtraId`, que ya está ahí.
 * Las ubicaciones de un producto son UNA lista compartida: la recién creada la
 * ven todas sus líneas. Devuelve el id de la ubicación.
 */
export function conSuUbicacion(precarga, deOtraId, propia) {
  const { pl, base, ubicaciones } = precarga.get(deOtraId);
  if (!ubicaciones.includes(propia)) ubicaciones.push(propia);
  precarga.set(propia.id, { pl: { ...pl, id: propia.id, margen: propia.margen }, base, ubicaciones });
  return propia.id;
}
