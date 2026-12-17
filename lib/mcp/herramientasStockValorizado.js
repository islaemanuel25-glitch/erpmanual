// lib/mcp/herramientasStockValorizado.js
//
// EL STOCK VALORIZADO DE UNA UBICACIÓN, O DE TODA LA EMPRESA, AHORA (2026-12-16).
//
// De solo lectura. Ningún número se calcula de nuevo:
//
//   · El permiso y la ubicación los decide la ruta del Valor del Stock de
//     Finanzas (`/api/stock_locales/diario/resumen`), corrida como el usuario:
//     `stock.ver`, fuera del operador, y un no administrador solo su local. Su
//     `valor.final` es el "Ahora" de la pantalla, y el total a costo de esta
//     herramienta tiene que ser ESE número: se comprueba en cada respuesta.
//   · El valor a costo de cada producto es el de `valorDelPeriodo`, el mismo
//     motor que esa ruta corre, para el mismo día: cantidad del libro × costo
//     congelado por unidad física. Lo que el motor no pudo valorizar (sin costo,
//     sin versión, conversión imposible) va aparte, con su motivo: nunca un cero.
//   · El valor a precio de venta usa `costoPorUnidadFisica` —la regla que pasa
//     un precio de bulto, de kilo o de pieza a la unidad física del stock— sobre
//     el precio de venta de ESA ubicación (`precioDeLaUbicacion`: el del local
//     manda sobre el de la ficha), y la cantidad física del mismo motor. Si la
//     escala de hoy no lee la cantidad en la misma unidad que el libro, no hay
//     dato: se dice, no se convierte de memoria.
//   · La cantidad se escribe con `presentacionCantidadStock`, la lectura de la
//     pantalla (bultos + sueltas en el depósito, kilos, piezas).
//
// Nunca se suman cantidades de productos distintos: los totales son en pesos.

import { z } from "zod";

import { GET as rutaValorDelStock } from "@/app/api/stock_locales/diario/resumen/route";
import { valorDelPeriodo } from "@/lib/stock/libro/valorDelStockServer";
import { identidadApi } from "@/lib/stock/libro/stockDiarioApi";
import { deMilesimas } from "@/lib/stock/libro/stockDiario";
import { MOTIVO_COSTO_FALTANTE, aPesos, valorEnCentavos } from "@/lib/stock/libro/valorDelStock";
import { ESTADO_COSTO_FISICO, costoPorUnidadFisica } from "@/lib/conversiones/costoPorUnidadFisica";
import { presentacionCantidadStock } from "@/lib/stock/presentacion";
import { sesionDelUsuario } from "@/lib/mcp/rutaDelErp";
import { conUbicacionesAfuera, enCadaUbicacion } from "@/lib/mcp/enCadaUbicacion";
import { paginaDeLista, TAMANIO_PAGINA_CONTROL_MAXIMO } from "@/lib/mcp/herramientasStock";
import { localIdOpcional } from "@/lib/mcp/herramientasDeshacer";

export const PRODUCTOS_POR_PAGINA = 50;

export const GRUPO = Object.freeze({ POSITIVO: "positivo", NEGATIVO: "negativo", SIN_COSTO: "sinCosto" });

export const ERROR_EMPRESA_SOLO_ADMIN = "La empresa completa (todasLasUbicaciones) la puede pedir solo un administrador. Pedí una ubicación (localId).";

/** Por qué el motor no pudo valorizar un producto, dicho para el chat. */
export const TEXTO_SIN_COSTO = Object.freeze({
  [MOTIVO_COSTO_FALTANTE.SIN_VERSION]: "El Libro de Costos no tiene costo de este producto en esta ubicación.",
  [MOTIVO_COSTO_FALTANTE.SIN_COSTO]: "No tiene costo cargado (cero o vacío).",
  [MOTIVO_COSTO_FALTANTE.NO_APLICA]: "Es un combo: no tiene stock propio y no se valoriza.",
  [MOTIVO_COSTO_FALTANTE.CONVERSION_AMBIGUA]: "Su unidad de medida no se puede pasar a unidad física: no se valoriza.",
});

const sinDato = (motivo) => ({ sinDato: true, motivo });

const UNIDAD_FISICA = Object.freeze({ UNIDAD: "unidades", KG: "kg", PIEZA: "piezas" });

/**
 * EL PRECIO DE VENTA DE UNA UNIDAD FÍSICA DEL STOCK, en esa ubicación. La misma
 * regla del costo, sobre el precio de venta. `unidadDelLibro` es la unidad en
 * que el libro midió la cantidad: si la escala de hoy mide en otra, no hay dato.
 */
export function ventaPorUnidadFisica({ pl, esDeposito, unidadDelLibro }) {
  if (!pl?.base) return { precio: null, motivo: "El producto ya no existe en la ficha." };
  const r = costoPorUnidadFisica({ costoBase: pl.base.precio_venta, costoLocal: pl.precio_venta, producto: pl.base, esDeposito });
  if (r.estado !== ESTADO_COSTO_FISICO.CONOCIDO) {
    return { precio: null, motivo: r.estado === ESTADO_COSTO_FISICO.SIN_COSTO ? "No tiene precio de venta en esta ubicación." : "Su unidad de medida no se puede pasar a unidad física." };
  }
  if (unidadDelLibro && r.unidadFisica !== unidadDelLibro) {
    return { precio: null, motivo: `El stock está medido en ${UNIDAD_FISICA[unidadDelLibro] ?? unidadDelLibro} y el precio de hoy es por ${UNIDAD_FISICA[r.unidadFisica] ?? r.unidadFisica}: no se convierte de memoria.` };
  }
  return { precio: r.costoPorUnidadFisica, motivo: null };
}

/** La cantidad como la escribe la pantalla del Valor del Stock. */
function cantidadLeida(n, identidad, productoLocalId, esDeposito) {
  const item = identidadApi(identidad, productoLocalId);
  const p = { stock: n, unidadMedida: item.unidad ? String(item.unidad).toLowerCase() : null, ...(item.escala ?? {}) };
  return presentacionCantidadStock(p, esDeposito === true).texto;
}

/**
 * LOS PRODUCTOS DE UNA UBICACIÓN, cada uno en su grupo. `v` es lo de
 * `valorDelPeriodo`; `fichas`, los ProductoLocal con su base y proveedor.
 * Los importes van en CENTAVOS hasta la respuesta.
 */
export function productosValorizados(v, { fichas, ubicacion }) {
  const esDeposito = ubicacion.esDeposito === true;
  const porId = new Map(fichas.map((pl) => [pl.id, pl]));
  const filas = [];
  let sinStock = 0;
  for (const c of v.cadenas) {
    const val = c.valor;
    const cantidad = deMilesimas(val.cantidadFinal);
    const pl = porId.get(c.productoLocalId) ?? null;
    const base = {
      localId: ubicacion.id,
      ubicacion: ubicacion.nombre,
      productoLocalId: c.productoLocalId,
      productoBaseId: c.productoBaseId,
      nombre: c.identidad?.nombre ?? pl?.base?.nombre ?? null,
      categoria: c.identidad?.categoriaActualNombre ?? "Sin categoría",
      proveedor: pl?.base?.proveedor?.nombre ?? "Sin proveedor",
    };
    if (!val.completa) {
      filas.push({
        ...base,
        grupo: GRUPO.SIN_COSTO,
        stock: cantidad === null ? sinDato("El libro no tiene la cantidad de este día.") : { cantidad, unidad: UNIDAD_FISICA[val.unidadFisica] ?? null, texto: cantidadLeida(cantidad, c.identidad, c.productoLocalId, esDeposito) },
        aCosto: sinDato(TEXTO_SIN_COSTO[val.faltante?.motivo] ?? `No se pudo valorizar (${val.faltante?.motivo ?? "sin motivo"}).`),
        _costo: null,
        _venta: null,
      });
      continue;
    }
    if (cantidad === 0) {
      sinStock += 1;
      continue;
    }
    const venta = ventaPorUnidadFisica({ pl, esDeposito, unidadDelLibro: val.unidadFisica });
    const ventaCent = venta.precio === null ? null : valorEnCentavos(val.cantidadFinal, venta.precio);
    filas.push({
      ...base,
      grupo: cantidad < 0 ? GRUPO.NEGATIVO : GRUPO.POSITIVO,
      stock: { cantidad, unidad: UNIDAD_FISICA[val.unidadFisica] ?? null, texto: cantidadLeida(cantidad, c.identidad, c.productoLocalId, esDeposito) },
      costoPorUnidad: val.costoFinal,
      precioVentaPorUnidad: venta.precio ?? sinDato(venta.motivo),
      aCosto: aPesos(val.final),
      aVenta: ventaCent === null ? sinDato(venta.motivo) : aPesos(ventaCent),
      ...(val.anomaliasDeCosto?.length ? { anomaliasDeCosto: val.anomaliasDeCosto } : {}),
      _costo: val.final,
      _venta: ventaCent,
    });
  }
  return { filas, sinStock };
}

/** Los importes de un grupo de filas, en centavos. */
function sumas(filas) {
  let costo = 0;
  let venta = 0;
  let sinPrecio = 0;
  for (const f of filas) {
    costo += f._costo ?? 0;
    if (f._venta === null) sinPrecio += 1;
    else venta += f._venta;
  }
  return { costo, venta, sinPrecio };
}

/** Los productos con stock negativo AHORA (al cierre del día), tengan o no costo. */
const negativosAhora = (filas) => filas.filter((f) => f.grupo === GRUPO.NEGATIVO || (f.grupo === GRUPO.SIN_COSTO && f.stock?.cantidad < 0)).length;

export const NOTA_NEGATIVOS =
  "negativosAhora: los que tienen stock negativo ahora. estuvieronNegativosEnElPeriodo: los que estuvieron negativos en algún momento del día, aunque ya no lo estén; es el número de Finanzas → Valor del Stock.";

const enPesos = (filas) => {
  const s = sumas(filas);
  return {
    productos: filas.length,
    aCosto: aPesos(s.costo),
    aVenta: aPesos(s.venta),
    ...(s.sinPrecio ? { aVentaIncompleto: `${s.sinPrecio} producto(s) sin precio de venta utilizable: no están en el total a venta.` } : {}),
  };
};

/** Agrupado por una clave, ordenado de mayor a menor valorización a costo. Sin los sin costo. */
export function agrupar(filas, clave) {
  const grupos = new Map();
  for (const f of filas) {
    if (f.grupo === GRUPO.SIN_COSTO) continue;
    const k = f[clave];
    if (!grupos.has(k)) grupos.set(k, []);
    grupos.get(k).push(f);
  }
  return [...grupos.entries()]
    .map(([nombre, lista]) => ({ [clave]: nombre, ...enPesos(lista), _costo: sumas(lista).costo }))
    .sort((a, b) => b._costo - a._costo)
    .map(({ _costo, ...g }) => g);
}

/** El orden de la lista: positivos de mayor a menor, negativos del más negativo, sin costo al final. */
function ordenar(filas) {
  const rango = { [GRUPO.POSITIVO]: 0, [GRUPO.NEGATIVO]: 1, [GRUPO.SIN_COSTO]: 2 };
  return [...filas].sort((a, b) => {
    if (a.grupo !== b.grupo) return rango[a.grupo] - rango[b.grupo];
    if (a.grupo === GRUPO.POSITIVO) return b._costo - a._costo;
    if (a.grupo === GRUPO.NEGATIVO) return a._costo - b._costo;
    return String(a.nombre).localeCompare(String(b.nombre));
  });
}

/**
 * UNA UBICACIÓN: la ruta de la pantalla (permiso, ubicación y el "Ahora"), y el
 * mismo motor para el mismo día.
 */
async function deUnaUbicacion(consultar, db) {
  const r = await consultar(rutaValorDelStock, "/api/stock_locales/diario/resumen", { unidad: "DIA" });
  if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
  const local = { id: r.datos.local.id, nombre: r.datos.local.nombre, esDeposito: r.datos.local.esDeposito === true };
  const pantalla = r.datos.valor;
  if (!pantalla || pantalla.final === null || pantalla.final === undefined) {
    const motivo = pantalla?.motivo ? ` (${pantalla.motivo})` : "";
    return { local, sinValor: `El Valor del Stock no tiene valor para hoy en esta ubicación${motivo}: sin historial suficiente en el libro.`, pantalla };
  }
  const v = await valorDelPeriodo(db, { localId: local.id, desde: pantalla.desde, hasta: pantalla.hasta, esDeposito: local.esDeposito });
  const fichas = await db.productoLocal.findMany({
    where: { id: { in: v.cadenas.map((c) => c.productoLocalId) } },
    select: { id: true, precio_venta: true, base: { include: { proveedor: { select: { nombre: true } } } } },
  });
  const { filas, sinStock } = productosValorizados(v, { fichas, ubicacion: local });
  // El total a costo ES el "Ahora" de la pantalla: si no da, el error es de esta herramienta y se dice.
  const total = sumas(filas).costo;
  const coincide = Math.abs(aPesos(total) - pantalla.final) < 0.005;
  return { local, pantalla, filas, sinStock, coincide, dia: pantalla.hasta };
}

export const HERRAMIENTAS_STOCK_VALORIZADO = [
  {
    nombre: "consultar_stock_valorizado",
    titulo: "Stock valorizado de una ubicación o de la empresa",
    descripcion:
      "El stock de hoy de una ubicación (o de toda la empresa, solo administrador) valorizado al costo vigente y al precio de venta de esa ubicación, por separado. " +
      "El total a costo es el mismo 'Ahora' de Finanzas → Valor del Stock. Tres grupos: stock positivo, stock negativo (es legítimo y resta; no es un error) y sin costo (aparte, con su motivo: no se valoriza como cero). " +
      "Dos conteos de negativos: negativosAhora (stock negativo ahora) y estuvieronNegativosEnElPeriodo (negativos en algún momento del día, el número de la pantalla). " +
      "Agrupado por categoría y por proveedor, de mayor a menor valorización. La lista de productos va paginada; los totales y los grupos son sobre TODOS. Solo lectura.",
    argumentos: {
      todasLasUbicaciones: z.boolean().optional().describe("true: la empresa completa, todas las ubicaciones a la vista sumadas en pesos. Solo administrador."),
      listar: z.enum([GRUPO.POSITIVO, GRUPO.NEGATIVO, GRUPO.SIN_COSTO]).optional().describe("Listar solo los productos de 'positivo', 'negativo' o 'sinCosto'. Sin él, los tres."),
      pagina: z.number().int().min(1).optional().describe("Número de página de la lista de productos, desde 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_PAGINA_CONTROL_MAXIMO).optional().describe(`Productos por página (por defecto ${PRODUCTOS_POR_PAGINA}, máximo ${TAMANIO_PAGINA_CONTROL_MAXIMO}).`),
      localId: localIdOpcional,
    },
    usaLocal: true,
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    ejecutar: async (a, consultar, ctx) => {
      const empresa = a.todasLasUbicaciones === true;
      let partes;
      let afuera = [];
      if (empresa) {
        if (!sesionDelUsuario(ctx.usuario).esAdmin) return { status: 403, datos: { ok: false, error: ERROR_EMPRESA_SOLO_ADMIN } };
        partes = [];
        const rec = await enCadaUbicacion(consultar, ctx, async (c) => {
          const p = await deUnaUbicacion(c, ctx.db);
          if (p.respuesta) return p.respuesta;
          partes.push(p);
          return { status: 200, datos: { ok: true } };
        });
        if (rec.respuesta) return rec.respuesta;
        afuera = rec.afuera;
      } else {
        const p = await deUnaUbicacion(consultar, ctx.db);
        if (p.respuesta) return p.respuesta;
        partes = [p];
      }

      const filas = partes.flatMap((p) => p.filas ?? []);
      const ubicaciones = partes.map((p) => ({
        localId: p.local.id,
        ubicacion: p.local.nombre,
        esDeposito: p.local.esDeposito,
        ...(p.sinValor
          ? { aCosto: sinDato(p.sinValor) }
          : {
              dia: p.dia,
              ...enPesos(p.filas.filter((f) => f.grupo !== GRUPO.SIN_COSTO)),
              ahoraEnValorDelStock: p.pantalla.final,
              coincideConValorDelStock: p.coincide,
              sinCosto: p.filas.filter((f) => f.grupo === GRUPO.SIN_COSTO).length,
              sinStock: p.sinStock,
              negativosAhora: negativosAhora(p.filas),
              estuvieronNegativosEnElPeriodo: p.pantalla.productosConStockNegativo,
            }),
      }));
      const conValor = filas.filter((f) => f.grupo !== GRUPO.SIN_COSTO);
      const sinCosto = filas.filter((f) => f.grupo === GRUPO.SIN_COSTO);
      const motivos = {};
      for (const f of sinCosto) motivos[f.aCosto.motivo] = (motivos[f.aCosto.motivo] ?? 0) + 1;

      const lista = ordenar(a.listar ? filas.filter((f) => f.grupo === a.listar) : filas).map(({ _costo, _venta, ...f }) => f);
      const pag = paginaDeLista(lista, { pagina: a.pagina, tamanioPagina: a.tamanioPagina ?? PRODUCTOS_POR_PAGINA });
      const datos = {
        ok: true,
        alcance: empresa ? "toda la empresa (las ubicaciones a la vista)" : ubicaciones[0]?.ubicacion ?? null,
        totales: {
          ...enPesos(conValor),
          stockPositivo: enPesos(filas.filter((f) => f.grupo === GRUPO.POSITIVO)),
          stockNegativo: { ...enPesos(filas.filter((f) => f.grupo === GRUPO.NEGATIVO)), nota: "El stock negativo es legítimo (se vendió antes de cargar la entrada) y resta del total, como en el Valor del Stock." },
          sinCosto: { productos: sinCosto.length, motivos, nota: "No están en ningún total: su valor no se sabe, no es cero." },
          productosSinStock: partes.reduce((acc, p) => acc + (p.sinStock ?? 0), 0),
          negativosAhora: negativosAhora(filas),
          estuvieronNegativosEnElPeriodo: partes.reduce((acc, p) => acc + (p.pantalla?.productosConStockNegativo ?? 0), 0),
          notaNegativos: NOTA_NEGATIVOS,
        },
        ubicaciones,
        porCategoria: agrupar(filas, "categoria"),
        porProveedor: agrupar(filas, "proveedor"),
        productos: pag.items,
        pagina: pag.pagina,
        tamanioPagina: pag.tamanioPagina,
        total: pag.total,
        paginas: pag.paginas,
      };
      return { status: 200, datos: conUbicacionesAfuera(datos, afuera) };
    },
  },
];
