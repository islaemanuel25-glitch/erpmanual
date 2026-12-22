// lib/proveedores/listas/cargaErp.js
//
// Trae de la base todo lo que el motor de conciliación necesita, EN BLOQUE.
//
// ── POR QUÉ EN BLOQUE, Y NO POR FILA ────────────────────────────────────────
//
// Una lista de Arcor tiene 917 filas. Buscar el producto de cada una sería 917
// consultas; con el round-trip de red, minutos de espera. Acá son TRES consultas
// fijas, sin importar si el archivo trae 900 filas o 20.000.
//
// ── DOS CATÁLOGOS, NO UNO ───────────────────────────────────────────────────
//
// Son dos preguntas distintas y llevan dos conjuntos distintos:
//
//   MACHEO por código interno → solo los productos que YA tienen un vínculo
//     activo con este proveedor. Es lo único que puede machear solo.
//
//   SUGERENCIA por código de barras → los productos que NO tienen vínculo. Es
//     literalmente el caso para el que existe la sugerencia: "este código no está
//     vinculado, pero hay un producto tuyo con el mismo código de barras,
//     ¿será el mismo?".
//
// La primera versión de este archivo cargaba UN solo catálogo, el derivado de los
// vínculos, y lo usaba para las dos cosas. Resultado: la sugerencia solo podía
// encontrar productos que ya estaban vinculados, o sea nunca servía para nada. El
// defecto no rompía nada visible —simplemente no aparecía ninguna sugerencia— y
// por eso vale la pena dejarlo escrito.
//
// ── ALCANCE ─────────────────────────────────────────────────────────────────
//
// El catálogo de sugerencias va acotado por `grupoId` Y por
// `productoVisibleWhere(localId)`, que es la regla canónica del ERP: un producto
// exclusivo de OTRO local no puede aparecer como sugerencia. Sin ese filtro, un
// admin del depósito vería productos que no administra.

import { productoVisibleWhere } from "@/lib/visibilidad";
// Los predicados de baja viven en un archivo PURO y no acá: este módulo habla
// con Prisma, y algo que lo importe desde el cliente rompe el build. Ver el
// encabezado de `productoDeBaja.js`.
import { productoActivoWhere } from "./productoDeBaja.js";

/**
 * Cliente por defecto, resuelto TARDE.
 *
 * Importar `@/lib/prisma` arriba ata este módulo al interceptor de auditoría y,
 * a través de él, a `next/server`, que no existe fuera del bundle de Next: los
 * scripts de mantenimiento que corren en un container one-off de la imagen
 * standalone no podían importar este archivo. Con el import diferido, quien
 * pasa su propio cliente —que es lo que hacen los scripts— nunca lo evalúa.
 */
async function clientePorDefecto() {
  const m = await import("@/lib/prisma");
  return m.default;
}

/**
 * ESTÁ EN LA FICHA: el producto tiene a ESTE proveedor en alguno de sus tres
 * lugares, `proveedor_id`, `proveedor2_id` o `proveedor3_id`. No hay tabla
 * puente; son exactamente esos tres.
 *
 * Contesta eso y nada más: NO es el universo del macheo. Un producto también
 * participa por tener un vínculo activo con el proveedor, y esa mitad la suma
 * `alcanceDeLaListaWhere`.
 */
export function productoDelProveedorWhere(proveedorId) {
  return {
    OR: [
      { proveedor_id: proveedorId },
      { proveedor2_id: proveedorId },
      { proveedor3_id: proveedorId },
    ],
  };
}

/**
 * LO CONTRARIO: el proveedor NO está en ninguno de los tres lugares.
 *
 * NO es `{ NOT: productoDelProveedorWhere(id) }`, y la diferencia se vio contra
 * Postgres (2026-10-24): eso da `NOT (proveedor_id = X OR proveedor2_id = X OR
 * …)`, y con un lugar vacío la comparación es NULL, el NOT de NULL es NULL y la
 * fila queda AFUERA. Dejaba sin ningún producto a "Pueden ser de…", que son
 * justamente productos con lugares vacíos. Cada lugar se pregunta con su vacío.
 */
export function productoSinElProveedorWhere(proveedorId) {
  return {
    AND: ["proveedor_id", "proveedor2_id", "proveedor3_id"].map((lugar) => ({
      OR: [{ [lugar]: null }, { [lugar]: { not: proveedorId } }],
    })),
  };
}

/**
 * EL ALCANCE DE UNA LISTA: los productos sobre los que concilia, cuenta y busca.
 *
 * UNA sola función para el motor, la revisión, los grupos, las alertas y
 * «Buscar en el resto de mis productos» (2026-10-24). Antes cada consulta lo
 * armaba esparciendo `...productoVisibleWhere`, `...productoActivoWhere` y
 * otros `NOT` en el mismo objeto, y como dos de esos traen la clave `NOT`, el
 * último pisaba al anterior SIN ERROR: el motor perdía la visibilidad —entraban
 * exclusivos de otro local— y los grupos y la alerta perdían "activo en algún
 * local". Acá todo va en un `AND`, donde nada pisa nada; y quien le agregue una
 * condición lo hace también con `AND` (`whereDelGrupo`).
 *
 * La regla de negocio: cada local es independiente. Un producto exclusivo de
 * un local no lo ve ni lo toca el depósito ni otro local; lo del depósito sí se
 * ve en los locales. Una lista se trabaja sobre lo que VE LA UBICACIÓN DONDE SE
 * SUBIÓ (`localOperativoId`), no la de quien la abre.
 *
 * DEL PROVEEDOR ES: estar en la ficha O tener un vínculo activo con él
 * (Emanuel, 2026-12-22). Hasta entonces hacía falta la ficha, y Colombres #1157
 * mostró el costo: Quilmes 1 L, Sprite 500 y Coca lata estaban vinculados, con
 * el código idéntico, y cada factura los volvía a pedir. El vínculo solo suma:
 * grupo, visibilidad y producto activo se le exigen a todos por igual.
 *
 * @param grupoId      el grupo de la lista
 * @param localId      la ubicación de la lista (`localOperativoId`)
 * @param proveedorId  el proveedor; sin él, todo lo que esa ubicación ve
 *                     (el "resto de mis productos")
 * @param vinculados   los ids de producto con vínculo activo con ese proveedor
 *                     (`idsVinculadosDelProveedor`). Obligatorio con
 *                     `proveedorId`: sin ellos la pantalla contaría menos
 *                     productos que los que el motor machea, y en silencio.
 */
export function alcanceDeLaListaWhere({ grupoId, localId, proveedorId = null, vinculados }) {
  if (proveedorId != null && !Array.isArray(vinculados)) {
    throw new Error("alcanceDeLaListaWhere: con proveedorId hay que pasar los vinculados");
  }
  return {
    AND: [
      { grupoId },
      productoVisibleWhere(localId),
      productoActivoWhere(),
      ...(proveedorId == null
        ? []
        : [{ OR: [...productoDelProveedorWhere(proveedorId).OR, { id: { in: vinculados } }] }]),
    ],
  };
}

/**
 * LOS PRODUCTOS CON VÍNCULO ACTIVO, por proveedor: `Map(proveedorId → [ids])`,
 * sin repetir y con todos los proveedores pedidos (vacío si no tiene). Una sola
 * consulta para todos, que es lo que necesita el listado de listas.
 */
export async function idsVinculadosPorProveedor(db, { grupoId, proveedorIds }) {
  const porProveedor = new Map(proveedorIds.map((id) => [id, []]));
  if (porProveedor.size === 0) return porProveedor;
  const vinculos = await db.productoCodigoProveedor.findMany({
    where: { grupoId, proveedorId: { in: [...porProveedor.keys()] }, activo: true },
    distinct: ["proveedorId", "productoBaseId"],
    select: { proveedorId: true, productoBaseId: true },
  });
  for (const v of vinculos) porProveedor.get(v.proveedorId).push(v.productoBaseId);
  return porProveedor;
}

/** Los de un solo proveedor. */
export async function idsVinculadosDelProveedor(db, { grupoId, proveedorId }) {
  return (await idsVinculadosPorProveedor(db, { grupoId, proveedorIds: [proveedorId] })).get(proveedorId);
}

/** Los campos de ProductoBase que el motor necesita. */
const CAMPOS_BASE = {
  id: true,
  nombre: true,
  precio_costo: true,
  factor_pack: true,
  unidad_medida: true,
  modoCompraProveedor: true,
  pesoReferenciaKg: true,
  creadoEnLocalId: true,
  es_combo: true,
  codigo_barra: true,
  codigo_barra_secundario: true,
  proveedor_id: true,
  proveedor2_id: true,
  proveedor3_id: true,
};

/**
 * LOS SURTIDOS DEL PROVEEDOR (`CodigoProveedorSurtido`), con la forma que lee
 * el motor. Es la única manera de obtenerlos para conciliar una lista: la usa
 * `cargarDatosDeConciliacion` y la usan las rutas que vuelven a conciliar una
 * sola fila sin cargar el catálogo entero.
 */
export function cargarSurtidosDelProveedor(db, { grupoId, proveedorId }) {
  return db.codigoProveedorSurtido.findMany({
    where: { grupoId, proveedorId },
    select: { id: true, codigoInterno: true, descripcionNormalizada: true, candidatos: true },
  });
}

/**
 * LOS VÍNCULOS ACTIVOS DEL PROVEEDOR (`ProductoCodigoProveedor`), códigos y
 * alias de texto, con la forma que lee el motor. La usan la conciliación
 * (`cargarDatosDeConciliacion`) y el catálogo del proveedor del MCP
 * (`lib/productos/catalogoDelProveedor.js`): una consulta para el mismo dato.
 *
 * Los inactivos no se traen: no machean, y tampoco cuentan como faltantes.
 *
 * `conBajas` (2026-12-07, corregir códigos desde el MCP): también los dados
 * de baja, con su procedencia completa. Corregir un código necesita verlos:
 * volver a agregar uno dado de baja lo reactiva —la clave es única—, y lo que
 * se escribe tiene que poder deshacerse campo por campo.
 */
export function cargarVinculosDelProveedor(db, { grupoId, proveedorId, conBajas = false }) {
  if (conBajas) {
    return db.productoCodigoProveedor.findMany({
      where: { grupoId, proveedorId },
      orderBy: { id: "asc" },
      select: {
        id: true,
        productoBaseId: true,
        codigoInterno: true,
        descripcionProveedor: true,
        descripcionNormalizada: true,
        presentacionProveedor: true,
        unidadesPorPresentacion: true,
        activo: true,
        origenAlta: true,
        metodoDeteccion: true,
        confirmadaPorUsuarioId: true,
        confirmadaEn: true,
      },
    });
  }
  return db.productoCodigoProveedor.findMany({
    where: { grupoId, proveedorId, activo: true },
    // `descripcionProveedor` se trae desde el 2026-08-11: la conciliación de
    // COMPROBANTES machea también por el nombre que alguien vinculó antes, y sin
    // este campo tendría que hacer su propia consulta a la misma tabla. Dos
    // consultas al mismo dato es cómo empiezan a divergir. A listas no le
    // molesta: lo ignora.
    // `unidadesPorPresentacion` desde el 2026-10-09: es cuántas unidades trae
    // lo que este proveedor factura de ese producto —el Gancia de DYSSA, pack
    // de 6 contra la plancha de 24—, y la recepción lo lee para no volver a
    // preguntarlo. Es el mismo dato que Listas ya escribe.
    select: { id: true, productoBaseId: true, codigoInterno: true, descripcionProveedor: true, activo: true, unidadesPorPresentacion: true },
  });
}

/**
 * EL UNIVERSO DE UNA CARGA: los productos que el motor va a ver en esta
 * ubicación, y los vínculos que le llegan.
 *
 * Un vínculo cuyo producto no está entre ellos se descarta. Desde que el
 * vínculo alcanza para participar, eso solo pasa con un producto dado de baja o
 * que esta ubicación no ve (exclusivo de otro local). Se filtra acá para que el
 * motor no tenga que comprobarlo en cada uno de sus caminos.
 *
 * Aparte de `cargarDatosDeConciliacion` para que el chequeo de salud
 * `vinculos_que_no_se_usan` pregunte con esto mismo y no con otra regla.
 *
 * @param vinculos  los activos del proveedor (`cargarVinculosDelProveedor`)
 */
export async function cargarUniverso(db, { grupoId, proveedorId, localId, vinculos, select = CAMPOS_BASE }) {
  const vinculados = [...new Set(vinculos.map((v) => v.productoBaseId))];
  const bases = await db.productoBase.findMany({
    where: alcanceDeLaListaWhere({ grupoId, localId, proveedorId, vinculados }),
    select,
  });
  const enUniverso = new Set(bases.map((b) => b.id));
  return { bases, vinculosEnUniverso: vinculos.filter((v) => enUniverso.has(v.productoBaseId)) };
}

/**
 * @param grupoId      grupo activo, ya validado por el endpoint
 * @param proveedorId  proveedor, ya validado como visible en el grupo
 * @param localId      ubicación operativa: define qué productos se ven y qué
 *                     códigos propios cuentan
 * @param db           cliente Prisma o tx
 *
 * @returns { surtidos, codigosProveedor, productos, diagnostico }
 */
export async function cargarDatosDeConciliacion({ grupoId, proveedorId, localId }, dbEntrante) {
  const db = dbEntrante ?? (await clientePorDefecto());
  // ── 1. Los vínculos ACTIVOS del proveedor en este grupo ─────────────────
  const vinculos = await cargarVinculosDelProveedor(db, { grupoId, proveedorId });

  // ── 2. Los códigos de barras PROPIOS de esta ubicación ──────────────────
  //
  // Viven en ProductoLocal y son POR LOCAL: el código propio de otro local no
  // identifica nada acá. Se consulta primero porque el resultado decide qué
  // productos hay que traer en la consulta siguiente: un producto cuyo ÚNICO
  // código de barras sea el propio de esta ubicación no aparecería si solo se
  // buscara por los códigos globales.
  const propios = await db.productoLocal.findMany({
    where: {
      localId,
      codigo_barra_propio: { not: null },
      base: { grupoId },
    },
    select: { baseId: true, codigo_barra_propio: true },
  });
  const propiosPorBase = new Map();
  for (const p of propios) {
    if (!propiosPorBase.has(p.baseId)) propiosPorBase.set(p.baseId, []);
    propiosPorBase.get(p.baseId).push(p.codigo_barra_propio);
  }

  // ── 3. Los productos: EL UNIVERSO ───────────────────────────────────────
  //
  // Una sola lista, y es la única que el motor va a ver. Antes se traían dos
  // catálogos —los vinculados por código y, aparte, cualquier producto con
  // código de barras para poder sugerir—; el segundo era todo el catálogo del
  // grupo, y por ahí se colaban sugerencias de productos que no se le compran a
  // este proveedor.
  //
  // Ahora el universo es lo que tiene a este proveedor en la ficha o un vínculo
  // activo con él, y TODO se busca adentro: código interno, sufijo, código de
  // barras y nombre. Ningún camino puede salir de acá.
  //
  // El filtro de visibilidad sigue siendo el canónico del ERP: un producto
  // exclusivo de otro local no entra ni aunque tenga a Arcor de proveedor. Va
  // por `alcanceDeLaListaWhere`: esparcido acá, el `NOT` de "activo" pisaba al
  // de la visibilidad y los exclusivos de otro local SÍ entraban.
  const { bases, vinculosEnUniverso } = await cargarUniverso(db, { grupoId, proveedorId, localId, vinculos });

  const productos = bases.map((b) => ({
    productoBaseId: b.id,
    nombre: b.nombre,
    // Decimal de Prisma → número. El motor trabaja en centavos enteros después.
    precioCostoActual: b.precio_costo === null ? null : Number(b.precio_costo),
    factorPack: b.factor_pack,
    unidadMedida: b.unidad_medida,
    modoCompraProveedor: b.modoCompraProveedor,
    pesoReferenciaKg: b.pesoReferenciaKg === null ? null : Number(b.pesoReferenciaKg),
    creadoEnLocalId: b.creadoEnLocalId,
    esCombo: b.es_combo === true,
    // En cuál de los tres lugares de la ficha aparece el proveedor. `null` es
    // que no está en ninguno: participa por su vínculo.
    relacionProveedor:
      b.proveedor_id === proveedorId
        ? 1
        : b.proveedor2_id === proveedorId
          ? 2
          : b.proveedor3_id === proveedorId
            ? 3
            : null,
    // Las tres fuentes reales de código de barras del ERP: el global, el
    // secundario global y el propio de esta ubicación.
    codigosBarra: [
      b.codigo_barra,
      b.codigo_barra_secundario,
      ...(propiosPorBase.get(b.id) ?? []),
    ].filter(Boolean),
  }));

  // ── LO QUE LA PERSONA YA CONTESTÓ PARA ESTOS PRODUCTOS ────────────────────
  //
  // Cómo se lee el precio de cada producto en las listas de este proveedor. Se
  // trae junto con el catálogo y no producto por producto: son tantas como
  // productos tenga el proveedor, y una consulta por fila sobre 954 filas es
  // novecientas cincuenta y cuatro consultas.
  //
  // Se entrega como Map porque quien la consume lo hace por `productoBaseId`,
  // una vez por fila.
  const recordadas = await db.lecturaProductoProveedor.findMany({
    where: { grupoId, proveedorId, productoBaseId: { in: productos.map((p) => p.productoBaseId) } },
    select: { productoBaseId: true, clave: true, multiplicador: true, cantidad: true },
  });

  // ── LOS QUE LA PERSONA DIJO QUE NO SE CAMBIAN ──────────────────────────
  //
  // La regla de Emanuel, textual: "si ya le expliqué en una pasada, las 100
  // listas que vengan son iguales". Hasta ahora "No lo cambio" excluía la fila y
  // valía para ESA lista nada más, así que el mismo producto volvía a la cola
  // todos los meses y había que volver a contestarlo.
  //
  // Vive en su propia tabla y no en `LecturaProductoProveedor` porque son dos
  // hechos con vidas independientes: se puede decir "no lo cambio" de un
  // producto sin haber elegido nunca cómo se lee su precio —y ahí `clave`, que
  // es obligatoria allá, no tendría qué guardar—.
  //
  // Se entrega como Set porque quien la consume pregunta una sola cosa: si este
  // producto está adentro.
  const noSeCambian = await db.productoQueNoSeCambia.findMany({
    where: { grupoId, proveedorId, productoBaseId: { in: productos.map((p) => p.productoBaseId) } },
    select: { productoBaseId: true },
  });

  // ── LOS SURTIDOS DEL PROVEEDOR ─────────────────────────────────────────
  //
  // Un código que el proveedor usa para varias variedades no se ata a ninguna
  // (`conciliarFila`). Se traen acá, con el catálogo, para que todo camino que
  // concilia —importar, el chat, volver a conciliar— los tenga de la misma forma.
  const surtidos = await cargarSurtidosDelProveedor(db, { grupoId, proveedorId });

  return {
    surtidos,
    codigosProveedor: vinculosEnUniverso.map((v) => ({
      id: v.id,
      productoBaseId: v.productoBaseId,
      codigoInterno: v.codigoInterno,
      descripcionProveedor: v.descripcionProveedor ?? null,
      activo: v.activo,
      unidadesPorPresentacion: v.unidadesPorPresentacion ?? null,
    })),
    productos,
    lecturasRecordadas: new Map(recordadas.map((r) => [r.productoBaseId, r])),
    productosQueNoSeCambian: new Set(noSeCambian.map((r) => r.productoBaseId)),
    // Para poder afirmar en las pruebas que el catálogo de sugerencias es más
    // amplio que el de macheo, que es todo el punto de la corrección.
    diagnostico: {
      // ── SE CUENTAN, NO SE DECLARAN ──────────────────────────────────────
      //
      // Decía `3` escrito a mano y ya eran cinco: los códigos de barra propios,
      // los vínculos, los productos, las lecturas recordadas y —desde esta
      // tanda— los que no se cambian. Un número fijo al lado de un contador es
      // exactamente la clase de dato que se lee como medido y no lo es. Desde
      // el 2026-12-05, seis: los surtidos del proveedor.
      consultas: 6,
      /** Tamaño del universo: en la ficha o con vínculo activo, y visibles. */
      productosDelProveedor: productos.length,
      productosPorRelacion: {
        principal: productos.filter((p) => p.relacionProveedor === 1).length,
        secundario: productos.filter((p) => p.relacionProveedor === 2).length,
        terciario: productos.filter((p) => p.relacionProveedor === 3).length,
        /** Los que no lo tienen en la ficha y participan por su vínculo. */
        soloPorVinculo: productos.filter((p) => p.relacionProveedor === null).length,
      },
      vinculosActivos: vinculos.length,
      vinculosEnUniverso: vinculosEnUniverso.length,
      /** Vínculos a productos dados de baja o que esta ubicación no ve. */
      vinculosFueraDelUniverso: vinculos.length - vinculosEnUniverso.length,
      productosConCodigoBarra: productos.filter((p) => p.codigosBarra.length > 0).length,
    },
  };
}
