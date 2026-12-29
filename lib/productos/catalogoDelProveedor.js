// lib/productos/catalogoDelProveedor.js
//
// EL CATÁLOGO COMPLETO DE UN PROVEEDOR EN UNA UBICACIÓN, PARA COMPARARLO AFUERA
// (2026-12-07, `listar_productos_proveedor` del MCP).
//
// Lo pide la IA del cliente para cruzar el catálogo contra las listas de precios
// del proveedor por su código y por el código de barras. Solo LEE. No hay acá
// ninguna regla nueva: cada pregunta se le hace a la pieza que ya la contesta.
//
//   · QUÉ PRODUCTOS. Los que tienen al proveedor en cualquiera de los tres
//     lugares de la ficha (`productoDelProveedorWhere`) MÁS los que el motor de
//     macheo aprendió para él aunque la ficha no lo diga: un vínculo activo en
//     `ProductoCodigoProveedor` —código o alias de texto— o una variedad de un
//     surtido (`CodigoProveedorSurtido`). Los dos primeros son el universo de
//     la conciliación (`alcanceDeLaListaWhere`); las variedades de un surtido
//     se agregan acá, porque se muestra todo lo que el motor reconoce.
//   · CUÁLES SE VEN. Los de la pantalla de Productos de esa ubicación:
//     `filtrosBaseDelCatalogo` (grupo, depósito/local y combos) y
//     `filtroDeEstado` para activos e inactivos.
//   · COSTO, PRECIO Y MARGEN. La ficha de `ver_producto`: `mergeBaseLocalToUi`
//     con la fila de la ubicación completa, como `/api/productos/obtener`.
//   · LOS CÓDIGOS DEL PROVEEDOR. Los vínculos como los carga el motor
//     (`cargarVinculosDelProveedor`, `cargarSurtidosDelProveedor`), y la forma
//     sin el prefijo de Arcor la contesta el motor (`formasSinPrefijo`).

import { filtrosBaseDelCatalogo, filtroDeEstado } from "@/lib/productos/whereCatalogo";
import { mergeBaseLocalToUi } from "@/lib/mappers/producto";
import { recargosDelDeposito } from "@/lib/precios/filaDelDeposito";
import { esClaveDeAlias } from "@/lib/proveedores/identidad/servicioIdentidad";
import { cargarSurtidosDelProveedor, cargarVinculosDelProveedor, productoDelProveedorWhere } from "@/lib/proveedores/listas/cargaErp";
import { formasSinPrefijo, indexarCodigosProveedor } from "@/lib/proveedores/listas/conciliarLista";
import { textoDeRecorte } from "@/lib/mcp/recorte";

/** Productos por página: el pedido y el techo. */
export const TAMANIO_PAGINA_MAXIMO = 200;
export const TAMANIO_PAGINA_POR_DEFECTO = 100;
/** Cuántos candidatos se ofrecen cuando el nombre del proveedor es ambiguo. */
export const MAX_CANDIDATOS_PROVEEDOR = 10;

export const ERROR_SIN_PROVEEDOR = "Falta el proveedor: pasá proveedorId o su nombre.";
export const ERROR_PROVEEDOR_NO_ENCONTRADO = "No hay ningún proveedor con ese id o ese nombre entre los de tu empresa.";
export const ERROR_PROVEEDOR_AMBIGUO = "Hay varios proveedores con ese nombre: elegí uno y volvé a pedir con su proveedorId.";

/** El proveedor es de la empresa si tiene productos o vínculos en ella: el proveedor en sí es global. */
const proveedorDeLaEmpresaWhere = (grupoId) => ({
  OR: [
    { productos: { some: { grupoId } } },
    { productos2: { some: { grupoId } } },
    { productos3: { some: { grupoId } } },
    { codigosProveedor: { some: { grupoId } } },
  ],
});

const comparable = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .toLowerCase();

/**
 * El proveedor pedido, por id o por nombre, entre los de la empresa.
 * @returns `{ proveedor }` o `{ status, error, candidatos? }`
 */
export async function resolverProveedor(db, { grupoId, proveedorId = null, nombre = null }) {
  const deLaEmpresa = proveedorDeLaEmpresaWhere(grupoId);
  if (proveedorId) {
    const p = await db.proveedor.findFirst({ where: { AND: [{ id: Number(proveedorId) }, deLaEmpresa] }, select: { id: true, nombre: true } });
    return p ? { proveedor: p } : { status: 404, error: ERROR_PROVEEDOR_NO_ENCONTRADO };
  }
  const buscado = String(nombre ?? "").trim();
  if (!buscado) return { status: 400, error: ERROR_SIN_PROVEEDOR };
  const encontrados = await db.proveedor.findMany({
    where: { AND: [{ nombre: { contains: buscado, mode: "insensitive" } }, deLaEmpresa] },
    select: { id: true, nombre: true },
    orderBy: [{ nombre: "asc" }, { id: "asc" }],
  });
  if (encontrados.length === 1) return { proveedor: encontrados[0] };
  const exactos = encontrados.filter((p) => comparable(p.nombre) === comparable(buscado));
  if (exactos.length === 1) return { proveedor: exactos[0] };
  if (encontrados.length === 0) return { status: 404, error: ERROR_PROVEEDOR_NO_ENCONTRADO };
  // Si coinciden más de los que se ofrecen, se dice cuántos quedaron afuera (2026-12-10).
  const candidatos = encontrados.slice(0, MAX_CANDIDATOS_PROVEEDOR);
  return { status: 409, error: `${ERROR_PROVEEDOR_AMBIGUO}${textoDeRecorte(encontrados.length, candidatos.length, { que: "proveedores" })}`, candidatos };
}

/** Las páginas, acotadas: `pagina` desde 1 y el tamaño entre 1 y el techo. */
export function paginacion({ pagina, tamanioPagina } = {}) {
  const p = Number.isInteger(Number(pagina)) && Number(pagina) >= 1 ? Number(pagina) : 1;
  const t = Number(tamanioPagina);
  const tamanio = Number.isInteger(t) && t >= 1 ? Math.min(t, TAMANIO_PAGINA_MAXIMO) : TAMANIO_PAGINA_POR_DEFECTO;
  return { pagina: p, tamanioPagina: tamanio };
}

/**
 * Los códigos y las descripciones del proveedor para UN producto. Puro.
 *
 * El `sku` NO entra nunca acá: es el código propio del ERP y viaja en su campo.
 * Los alias de texto (`TXT:…`) no son códigos: su descripción sí cuenta como lo
 * que el proveedor le dice al producto.
 */
export function codigosDelProducto(productoBaseId, { vinculos = [], surtidos = [], indice, nombreDe = () => null }) {
  const id = Number(productoBaseId);
  const suyos = vinculos.filter((v) => Number(v.productoBaseId) === id);
  const codigos = suyos
    .filter((v) => v.codigoInterno && !esClaveDeAlias(v.codigoInterno))
    .map((v) => ({ codigo: v.codigoInterno, formasSinPrefijo: formasSinPrefijo(indice, v.codigoInterno, id), surtido: false }));
  const descripciones = [];
  const sumar = (d) => {
    const t = String(d ?? "").trim();
    if (t && !descripciones.some((x) => x.descripcion === t)) descripciones.push({ descripcion: t });
  };
  for (const v of suyos) sumar(v.descripcionProveedor);
  for (const s of surtidos.filter((x) => (x.candidatos ?? []).map(Number).includes(id))) {
    const variedades = (s.candidatos ?? []).map(Number).map((v) => ({ id: v, nombre: nombreDe(v) })).filter((v) => v.nombre != null);
    if (s.codigoInterno && !esClaveDeAlias(s.codigoInterno)) {
      codigos.push({ codigo: s.codigoInterno, formasSinPrefijo: [], surtido: true, variedades });
    } else if (s.descripcionNormalizada) {
      descripciones.push({ descripcion: s.descripcionNormalizada, surtido: true, variedades });
    }
  }
  return { codigosProveedor: codigos, descripcionesProveedor: descripciones };
}

/**
 * El catálogo de una página.
 *
 * @param db                 cliente Prisma (solo lee)
 * @param grupoId, localId   del alcance ya validado por la ruta
 * @param proveedorId        ya resuelto con `resolverProveedor`
 */
export async function leerCatalogoDelProveedor(db, { grupoId, localId, proveedorId, incluirSinStock = true, incluirInactivos = false, pagina, tamanioPagina }) {
  const pag = paginacion({ pagina, tamanioPagina });
  const [vinculos, surtidos] = await Promise.all([
    cargarVinculosDelProveedor(db, { grupoId, proveedorId }),
    cargarSurtidosDelProveedor(db, { grupoId, proveedorId }),
  ]);
  const aprendidos = [...new Set([...vinculos.map((v) => Number(v.productoBaseId)), ...surtidos.flatMap((s) => (s.candidatos ?? []).map(Number))])];

  const visibles = filtrosBaseDelCatalogo({ grupoId, localId });
  const where = {
    AND: [
      ...visibles,
      filtroDeEstado({ localId, activo: incluirInactivos ? undefined : true }),
      { OR: [productoDelProveedorWhere(proveedorId), { id: { in: aprendidos } }] },
      ...(incluirSinStock ? [] : [{ locales: { some: { localId, stock: { some: { localId, cantidad: { gt: 0 } } } } } }]),
    ],
  };

  const total = await db.productoBase.count({ where });
  const filas = await db.productoBase.findMany({
    where,
    // Orden estable: el nombre solo repite, el id desempata. Sin el id, dos
    // productos del mismo nombre podían cambiar de página entre dos pedidos.
    orderBy: [{ nombre: "asc" }, { id: "asc" }],
    skip: (pag.pagina - 1) * pag.tamanioPagina,
    take: pag.tamanioPagina,
    include: {
      categoria: { select: { nombre: true } },
      // La fila de la ubicación ENTERA, como `/api/productos/obtener`: la ficha
      // tiene que dar lo mismo que ver_producto.
      locales: { where: { localId }, take: 1, include: { stock: { where: { localId }, select: { cantidad: true } } } },
    },
  });

  // Los nombres de las variedades de los surtidos de esta página, solo las que
  // esta ubicación ve: la variedad exclusiva de otro local no se nombra.
  const variedades = [...new Set(surtidos.filter((s) => filas.some((f) => (s.candidatos ?? []).map(Number).includes(f.id))).flatMap((s) => (s.candidatos ?? []).map(Number)))];
  const nombres = new Map(
    variedades.length
      ? (await db.productoBase.findMany({ where: { AND: [...visibles, { id: { in: variedades } }] }, select: { id: true, nombre: true } })).map((p) => [p.id, p.nombre])
      : []
  );

  const recargos = await recargosDelDeposito(db, { grupoId, baseIds: filas.map((p) => p.id) });
  const indice = indexarCodigosProveedor(vinculos);
  const productos = filas.map((p) => {
    const fila = p.locales?.[0] ?? null;
    const ficha = mergeBaseLocalToUi(p, fila, recargos.get(p.id));
    const stock = fila?.stock?.[0]?.cantidad;
    return {
      ficha,
      categoria: p.categoria?.nombre ?? null,
      stock: stock == null ? null : Number(stock),
      ...codigosDelProducto(p.id, { vinculos, surtidos, indice, nombreDe: (id) => nombres.get(id) ?? null }),
    };
  });

  return {
    total,
    totalPaginas: Math.max(1, Math.ceil(total / pag.tamanioPagina)),
    pagina: pag.pagina,
    tamanioPagina: pag.tamanioPagina,
    productos,
  };
}
