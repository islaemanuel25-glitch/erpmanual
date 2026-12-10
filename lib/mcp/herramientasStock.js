// lib/mcp/herramientasStock.js
//
// LÍMITES DE STOCK Y CONTROL DE STOCK DESDE EL CHAT (2026-12-09).
//
// Lo mismo que las pantallas Stock locales, Stock depósito y Control de stock,
// por sus rutas y con sus reglas:
//
//   · configurar_limites_stock / deshacer_limites_stock
//       → POST /api/stock_locales/limites/lote y /limites/deshacer. Las reglas
//         son las del modal de Límites, producto por producto
//         (`lib/stock/limitesEnLote.js`): la misma conversión de bultos a la
//         unidad de la fila, lo que no viene no se toca, el cero es un valor.
//   · consultar_control_stock (lectura)
//       → el listado del control (`/api/stock_locales/listar?control=`, el
//         mismo de la pantalla y sus chips) y su informe de diferencias
//         (`/control/diferencias`).
//   · consultar_historial_controles (lectura) → `/control/historial`.
//   · finalizar_control_stock → "Terminar control": `/control/terminar`, GET
//     para la vista previa y POST con la lista que se mostró y la decisión.
//
// Las que escriben van en dos pasos (`enDosPasos`): la confirmación queda atada
// a la huella del estado que se mostró, y la ruta la vuelve a comparar adentro
// de su transacción antes de escribir.

import { z } from "zod";

import { POST as rutaLimitesLote } from "@/app/api/stock_locales/limites/lote/route";
import { POST as rutaLimitesDeshacer } from "@/app/api/stock_locales/limites/deshacer/route";
import { GET as rutaStockListar } from "@/app/api/stock_locales/listar/route";
import { GET as rutaControlEstado } from "@/app/api/stock_locales/control/route";
import { GET as rutaControlDiferencias } from "@/app/api/stock_locales/control/diferencias/route";
import { GET as rutaControlHistorial } from "@/app/api/stock_locales/control/historial/route";
import { GET as rutaTerminarLeer, POST as rutaTerminar } from "@/app/api/stock_locales/control/terminar/route";
import { confirmacionId, enDosPasos, noAplicado } from "@/lib/mcp/herramientasDeshacer";
import { cantidadDeStock, camposDeStock, textoDeDiferencia } from "@/lib/mcp/conteoDelChat";
import { MAX_PRODUCTOS_LIMITES } from "@/lib/stock/limitesEnLote";
import { itemsDelStock } from "@/lib/stock/limitesEnLoteServer";
import {
  DECISION_NO_CONTADOS,
  FILTRO_CONTROL,
  PERMISO_GESTIONAR_CONTROL,
  RUTA_CONTROL_STOCK,
  casillerosDe,
} from "@/lib/stock/control/controlStock";
import { TAMANIO_HISTORIAL_MAXIMO, TAMANIO_HISTORIAL_POR_DEFECTO } from "@/lib/stock/control/controlStockServer";

// ── ARGUMENTOS ─────────────────────────────────────────────────────────────

const localIdObligatorio = z.number().int().positive().describe("Id del local o depósito (sale de listar_ubicaciones).");

export const limite = z
  .object({
    bultos: z.number().int().min(0).optional().describe("En el DEPÓSITO: bultos (cajas), solo para un producto con pack. Para uno sin pack se rechaza: mandalo en sueltas."),
    sueltas: z.number().int().min(0).optional().describe("En el DEPÓSITO: unidades sueltas, además de los bultos."),
    cantidad: z.number().min(0).optional().describe("En un LOCAL: unidades (kilos si se pesa). En el depósito, para lo que se pesa o se cuenta en piezas."),
  })
  .describe("Un límite: en el depósito, bultos + sueltas; en un local, cantidad. 0 es un valor válido (sin mínimo, pero configurado).");

const motivo = z.string().min(1).max(300).optional().describe("Por qué se cambia, si el usuario lo dice. Queda en la Bitácora; si la empresa lo exige, es obligatorio.");

export const TAMANIO_PAGINA_CONTROL_POR_DEFECTO = 50;
export const TAMANIO_PAGINA_CONTROL_MAXIMO = 200;

export const VISTA_CONTROL = Object.freeze({ RESUMEN: "resumen", CONTADOS: "contados", PENDIENTES: "pendientes", DIFERENCIAS: "diferencias" });
export const NO_CONTADOS = Object.freeze({ PONER_EN_CERO: "poner_en_cero", DEJAR_COMO_ESTAN: "dejar_como_estan" });
const DECISION_DE = { [NO_CONTADOS.PONER_EN_CERO]: DECISION_NO_CONTADOS.EN_CERO, [NO_CONTADOS.DEJAR_COMO_ESTAN]: DECISION_NO_CONTADOS.COMO_ESTABAN };

// ── CANTIDADES EN LAS DOS ESCALAS ──────────────────────────────────────────

/**
 * Una cantidad de la fila de stock como la muestra la tarjeta del control: en
 * el depósito, un pack o un cajón en bultos y sueltas (además de unidades); lo
 * demás, en su unidad. Es `cantidadDeStock`: `unidades` con su signo, `bultos`
 * y `sueltas` en positivo, y el texto del único formateador.
 */
export function enDosEscalas(n, item, esDeposito) {
  return cantidadDeStock(n, casillerosDe(item, esDeposito));
}

// ── EL LISTADO DE LA PANTALLA, PAGINADO A OTRA MEDIDA ──────────────────────

/**
 * Las filas [desde, hasta) del listado del control con estos filtros. La ruta
 * pagina de a su medida fija; acá se piden las páginas que cubren el rango. El
 * orden es el de la pantalla, con el id de desempate: estable entre páginas.
 */
async function rangoDelListado(consultar, query, desde, hasta) {
  const primera = await consultar(rutaStockListar, "/api/stock_locales/listar", { ...query, page: 1 });
  if (primera.status !== 200 || !primera.datos?.ok) return { respuesta: primera };
  const { total, totalPages } = primera.datos;
  const porPagina = totalPages > 1 ? primera.datos.items.length : Math.max(1, total);
  const desdePag = Math.floor(desde / porPagina) + 1;
  const hastaPag = Math.min(totalPages, Math.max(desdePag, Math.ceil(hasta / porPagina)));
  const items = [];
  for (let p = desdePag; p <= hastaPag; p++) {
    const r = p === 1 ? primera : await consultar(rutaStockListar, "/api/stock_locales/listar", { ...query, page: p });
    if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
    items.push(...(r.datos.items ?? []));
  }
  const corrimiento = (desdePag - 1) * porPagina;
  return { items: items.slice(desde - corrimiento, hasta - corrimiento), total, resumen: primera.datos.resumenControl ?? null };
}

/** Todo el listado con estos filtros (los chips chicos: negativos, stock alto, con diferencia). */
async function todoElListado(consultar, query) {
  return rangoDelListado(consultar, query, 0, Number.MAX_SAFE_INTEGER);
}

export const paginacion = (a) => {
  const tam = Math.min(Math.max(1, a.tamanioPagina ?? TAMANIO_PAGINA_CONTROL_POR_DEFECTO), TAMANIO_PAGINA_CONTROL_MAXIMO);
  const pag = Math.max(1, a.pagina ?? 1);
  return { tam, pag, desde: (pag - 1) * tam, hasta: pag * tam };
};

/** La página de una lista ya ordenada, con sus totales: la forma de las listas largas del control. */
export function paginaDeLista(lista, a) {
  const { tam, pag, desde, hasta } = paginacion(a);
  return { items: lista.slice(desde, hasta), pagina: pag, tamanioPagina: tam, total: lista.length, paginas: Math.max(1, Math.ceil(lista.length / tam)) };
}

const normal = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const plataDe = (totales) =>
  totales?.sobrante == null
    ? null
    : { sobrante: totales.sobrante, faltante: totales.faltante, neto: Math.round((totales.sobrante - totales.faltante) * 100) / 100, sinCosto: totales.sinCosto };

// ── LAS HERRAMIENTAS ───────────────────────────────────────────────────────

export const HERRAMIENTAS_STOCK_ESCRITURA = [
  {
    nombre: "configurar_limites_stock",
    titulo: "Configurar el stock mínimo y máximo de productos",
    permiso: "stock.editar",
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. Se puede volver atrás con deshacer_limites_stock y la operación que devuelve. " +
      "Configura el stock MÍNIMO y/o MÁXIMO de varios productos de una ubicación, todos juntos o ninguno, como 'Límites' en Stock locales y Stock depósito. " +
      `Los productos se eligen de UNA forma: una lista de productoId (hasta ${MAX_PRODUCTOS_LIMITES}, cada uno con sus límites si querés), una categoriaId, o un texto buscado con el buscador de la caja (el ERP no tiene campo de marca: para 'todas las variedades de 9 de Oro', mandá texto '9 de oro' y revisá en la previsualización la lista completa de lo que encontró). ` +
      "Podés mandar solo el mínimo, solo el máximo, o los dos: el que no mandás queda como está. En el DEPÓSITO se escribe en bultos y sueltas (5 cajas de 12 son 60 unidades); un producto sin pack va en sueltas, y si le mandás cajas o bultos se rechaza con el motivo ('no tiene pack: mandalo en sueltas') y no se aplica nada del lote hasta corregirlo. En un LOCAL, en unidades (cantidad). El ERP guarda el límite en la unidad del stock de la fila y la previsualización muestra antes y después en las dos escalas. " +
      "El mínimo puede ser 0. Si el máximo queda menor que el mínimo (contando el que ya tenía el que no mandás), ese producto se rechaza con su motivo y no se aplica nada del lote. " +
      "No toca el stock, el Control de stock ni los máximos por categoría de 'Stock alto'. Si entre la previsualización y la confirmación alguien cambió un límite, no aplica nada.",
    argumentos: {
      localId: localIdObligatorio,
      productos: z
        .array(
          z.object({
            productoId: z.number().int().positive().describe("Id del producto (el baseId de las demás herramientas)."),
            minimo: limite.optional().describe("El mínimo de ESTE producto; pisa al minimo general."),
            maximo: limite.optional().describe("El máximo de ESTE producto; pisa al maximo general."),
          })
        )
        .min(1)
        .max(MAX_PRODUCTOS_LIMITES)
        .optional()
        .describe("Los productos, si se eligen por id."),
      categoriaId: z.number().int().positive().optional().describe("Todos los productos de esta categoría en la ubicación."),
      texto: z.string().min(1).max(200).optional().describe("Todos los productos que encuentra el buscador de la caja con este texto (marca, nombre, código)."),
      minimo: limite.optional().describe("El mínimo para todos los elegidos. Sin él, el mínimo queda como está."),
      maximo: limite.optional().describe("El máximo para todos los elegidos. Sin él, el máximo queda como está."),
      motivo,
      confirmacionId,
    },
    // Hasta 500 productos con su antes y después: el recorte de 50 dejaría
    // aplicarse lo que nadie vio.
    maxElementos: 2 * MAX_PRODUCTOS_LIMITES,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) => {
      const cuerpo = { productos: a.productos, categoriaId: a.categoriaId, texto: a.texto, minimo: a.minimo, maximo: a.maximo };
      return enDosPasos(a, ctx, {
        verbo: "cambió",
        leer: async () => {
          const r = await consultar(rutaLimitesLote, "/api/stock_locales/limites/lote", {}, { metodo: "POST", cuerpo });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { ubicacion, productos, total, cambian, rechazados, huella } = r.datos;
          const datos = { ubicacion, productos, total, cambian, rechazados };
          if (rechazados) {
            const motivos = productos.filter((p) => p.rechazado).map((p) => p.motivo);
            return { prohibido: `No se puede aplicar: ${rechazados} producto(s) rechazado(s) y el lote va entero o nada. ${motivos.join(" ")}`, datos };
          }
          if (!cambian) return { prohibido: `No hay nada que cambiar: los ${total} producto(s) ya tienen esos límites.`, datos };
          return { huella, datos, mensaje: `Se cambiarían los límites de ${cambian} de ${total} producto(s) en ${ubicacion.nombre}.` };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaLimitesLote, "/api/stock_locales/limites/lote", {}, {
            metodo: "POST",
            cuerpo: { ...cuerpo, motivo: a.motivo, aplicar: true, esperado: huella },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ...r.datos,
              mensaje: `Límites de ${r.datos.cambian} producto(s) en ${r.datos.ubicacion?.nombre} cambiados. Quedó en la Bitácora como ${r.datos.operacion}; para volver atrás, deshacer_limites_stock con esa operación.`,
            },
          };
        },
      });
    },
  },
  {
    nombre: "deshacer_limites_stock",
    titulo: "Deshacer un cambio de límites de stock",
    permiso: "stock.editar",
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Deshace un cambio de límites hecho con configurar_limites_stock (o con contar_stock), por su operación de la Bitácora (limites:N): cada producto vuelve al mínimo y máximo que tenía. " +
      "Si después alguien cambió los límites de un producto, ese no se toca y se informa. Si entre la previsualización y la confirmación algo cambió, no aplica nada. No toca el stock.",
    argumentos: {
      localId: localIdObligatorio,
      operacion: z.string().min(1).max(40).describe("La operación del cambio, como la devolvió configurar_limites_stock (limites:N)."),
      motivo,
      confirmacionId,
    },
    maxElementos: 2 * MAX_PRODUCTOS_LIMITES,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "deshizo",
        leer: async () => {
          const r = await consultar(rutaLimitesDeshacer, "/api/stock_locales/limites/deshacer", {}, { metodo: "POST", cuerpo: { operacion: a.operacion } });
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { ubicacion, deshace, vuelven, noSeTocan, huella, sePuede } = r.datos;
          const datos = { ubicacion, deshace, vuelven, noSeTocan };
          if (!sePuede) {
            return { prohibido: `No hay nada que deshacer de ${deshace}.${noSeTocan.length ? ` ${noSeTocan.map((n) => n.motivo).join(" ")}` : " Ya está como antes."}`, datos };
          }
          return { huella, datos, mensaje: `Volverían ${vuelven.length} producto(s) a sus límites de antes${noSeTocan.length ? `; ${noSeTocan.length} cambiaron después y no se tocan` : ""}.` };
        },
        aplicar: async ({ huella }) => {
          const r = await consultar(rutaLimitesDeshacer, "/api/stock_locales/limites/deshacer", {}, {
            metodo: "POST",
            cuerpo: { operacion: a.operacion, motivo: a.motivo, aplicar: true, esperado: huella },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return { status: 200, datos: { ...r.datos, mensaje: `Se deshizo ${r.datos.deshace}: quedó en la Bitácora como ${r.datos.operacion}.` } };
        },
      }),
  },
  {
    nombre: "finalizar_control_stock",
    titulo: "Terminar el Control de stock de una ubicación",
    permiso: PERMISO_GESTIONAR_CONTROL,
    destructiva: true,
    descripcion:
      "DOS PASOS: la previsualización no escribe nada; confirmá con el usuario antes del segundo paso. " +
      "Termina el CONTROL DE STOCK ABIERTO de una ubicación, como 'Terminar control' de la pantalla. noContados es OBLIGATORIO y dice qué hacer con lo que nadie contó y tiene stock: poner_en_cero (como siempre; lo vendido durante el control no se toca) o dejar_como_estan (no se toca nada). " +
      "La previsualización lista esos productos con su stock, en cuánto queda y su costo, y aparte los vendidos durante el control. Al terminar, el informe de diferencias queda congelado. " +
      `La lista de no contados va PAGINADA como consultar_control_stock: pagina (desde 1) y tamanioPagina (por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}, hasta ${TAMANIO_PAGINA_CONTROL_MAXIMO}), en orden estable, con el resumen COMPLETO arriba (cantidad de productos, unidades y costo totales). El confirmacionId cubre TODOS los no contados, no solo la página vista, y queda atado a ese estado completo. ` +
      "Si entre la previsualización y la confirmación cambió la lista de los que quedan en cero, no termina. La puesta en cero se puede deshacer después con deshacer_conteo y el controlId; el control queda terminado.",
    argumentos: {
      localId: localIdObligatorio,
      noContados: z.enum(Object.values(NO_CONTADOS)).describe("poner_en_cero: lo no contado con stock queda en 0. dejar_como_estan: no se toca."),
      pagina: z.number().int().min(1).optional().describe("Página de la lista de no contados, desde 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_PAGINA_CONTROL_MAXIMO).optional().describe(`Productos por página, de 1 a ${TAMANIO_PAGINA_CONTROL_MAXIMO}. Por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}.`),
      motivo,
      confirmacionId,
    },
    // Las listas van paginadas de a hasta 200: el tope de 1000 cortaba la
    // puesta en cero de una ubicación grande.
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    usaLocal: true,
    ejecutar: (a, consultar, ctx) =>
      enDosPasos(a, ctx, {
        verbo: "terminó",
        leer: async () => {
          const r = await consultar(rutaTerminarLeer, "/api/stock_locales/control/terminar");
          if (r.status !== 200 || !r.datos?.ok) return { respuesta: r };
          const { local, control, vendidos } = r.datos;
          const esDeposito = local?.es_deposito === true;
          // Orden estable: el de la pantalla (por nombre) con el id de desempate.
          const aCero = [...r.datos.aCero].sort((x, y) => x.nombre.localeCompare(y.nombre, "es") || x.productoLocalId - y.productoLocalId);
          const enCero = a.noContados === NO_CONTADOS.PONER_EN_CERO;
          const fila = (p) => ({
            productoLocalId: p.productoLocalId,
            nombre: p.nombre,
            codigoBarra: p.codigoBarra || null,
            stock: p.stock,
            unidad: p.unidad,
            queda: enCero ? 0 : p.stock,
            costoUnitario: p.costoUnitario ?? null,
            importe: enCero ? p.importe ?? null : 0,
          });
          const todos = aCero.map(fila);
          const r2 = (n) => Math.round(n * 1000) / 1000;
          const importe = Math.round(todos.reduce((s, p) => s + (p.importe ?? 0), 0) * 100) / 100;
          const porUnidad = {};
          for (const p of todos) porUnidad[p.unidad] = r2((porUnidad[p.unidad] ?? 0) + p.stock);
          // La página, con el texto de cada cantidad del único formateador.
          const { tam, pag, desde, hasta } = paginacion(a);
          const enLaPagina = todos.slice(desde, hasta);
          const delStock = await itemsDelStock(ctx.db, { localId: ctx.localId, esDeposito, ids: enLaPagina.map((p) => p.productoLocalId) });
          const itemDe = new Map(delStock.map((it) => [it.id, it]));
          const items = enLaPagina.map((p) => {
            const it = itemDe.get(p.productoLocalId);
            return { ...p, productoId: it?.baseId ?? null, ...(it ? camposDeStock("stock", p.stock, casillerosDe(it, esDeposito)) : { stockTexto: null }) };
          });
          const datos = {
            ubicacion: local?.nombre ?? null,
            controlId: control.id,
            abiertoEn: control.abiertoEn,
            noContados: a.noContados,
            resumen: {
              productos: todos.length,
              unidades: r2(todos.reduce((s, p) => s + p.stock, 0)),
              porUnidad,
              costo: importe,
              sinCosto: todos.filter((p) => p.importe == null).length,
            },
            aCero: items,
            pagina: pag,
            tamanioPagina: tam,
            total: todos.length,
            paginas: Math.max(1, Math.ceil(todos.length / tam)),
            vendidosDuranteElControl: vendidos.map((p) => ({ nombre: p.nombre, stock: p.stock, unidad: p.unidad, vendidas: p.vendidas })),
            impacto: { importe, sinCosto: todos.filter((p) => p.importe == null).length },
            link: `${ctx.raizPublica}${RUTA_CONTROL_STOCK}`,
          };
          return {
            // TODOS los no contados, no la página: qué producto, su stock y su costo.
            huella: JSON.stringify([control.id, a.noContados, aCero.map((p) => [p.productoLocalId, p.stock, p.costoUnitario ?? null]).sort((x, y) => x[0] - y[0])]),
            datos,
            todos,
            ids: aCero.map((p) => p.productoLocalId),
            mensaje: enCero
              ? `Se terminaría el control #${control.id} de ${local?.nombre} poniendo en 0 ${todos.length} producto(s) no contados con stock (impacto al costo: $${importe}).`
              : `Se terminaría el control #${control.id} de ${local?.nombre} dejando como están ${todos.length + vendidos.length} producto(s) no contados.`,
          };
        },
        aplicar: async ({ ids, datos, todos }) => {
          const r = await consultar(rutaTerminar, "/api/stock_locales/control/terminar", {}, {
            metodo: "POST",
            cuerpo: { productos: ids, decision: DECISION_DE[a.noContados] },
            motivo: a.motivo,
          });
          if (r.status !== 200 || !r.datos?.ok) return noAplicado(r);
          return {
            status: 200,
            datos: {
              ok: true,
              aplicado: true,
              ...r.datos,
              ubicacion: datos.ubicacion,
              // Se pusieron en cero TODOS; la respuesta trae el resumen de todos y
              // la misma página que se pidió, en el mismo orden (2026-12-10:
              // con 1.654 la lista se cortaba en 1000).
              resumen: datos.resumen,
              ...(() => {
                const p = paginaDeLista(r.datos.puestosEnCero ? todos : [], a);
                return { productosPuestosEnCero: p.items.map((x) => ({ nombre: x.nombre, tenia: x.stock })), pagina: p.pagina, tamanioPagina: p.tamanioPagina, total: p.total, paginas: p.paginas };
              })(),
              mensaje:
                `Control #${r.datos.controlId} terminado: ${r.datos.puestosEnCero} producto(s) puestos en cero. Quedó en la Bitácora como ${r.datos.operacion}.` +
                (r.datos.puestosEnCero ? ` Para deshacer la puesta en cero: deshacer_conteo con controlId ${r.datos.controlId}.` : ""),
            },
          };
        },
      }),
  },
];

export const HERRAMIENTAS_STOCK_LECTURA = [
  {
    nombre: "consultar_control_stock",
    titulo: "Consultar un Control de stock",
    descripcion:
      "Solo lectura. El CONTROL DE STOCK de una ubicación: el abierto, o uno terminado por controlId. " +
      "vista: resumen (apertura, quién, contados, pendientes, sobrantes, faltantes e impacto al costo, con el desglose: contados a mano, puestos en cero al cerrar, revertidos después y total), contados, pendientes (sin contar) o diferencias. " +
      "Sobrantes y faltantes con el mismo criterio que consultar_historial_controles y el informe de la pantalla: un puesto en cero con stock positivo es faltante y con negativo sobrante; lo revertido después se informa aparte y no suma en el total ni en el impacto. contados y pendientes son del control abierto: un control terminado se mira en resumen y diferencias, como en la pantalla. " +
      `Paginado: pagina (desde 1) y tamanioPagina (por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}, hasta ${TAMANIO_PAGINA_CONTROL_MAXIMO}), con el total; el orden es estable. ` +
      "Filtros como el carrusel de la pantalla: categoriaId, texto (el buscador de la caja), soloSobrantes, soloFaltantes, enNegativo y stockAlto. " +
      "La diferencia se mide contra el stock del sistema EN EL MOMENTO DE CONTAR, no contra el de la apertura. En el depósito, las cantidades van en bultos y sueltas y en unidades. " +
      "La plata es la del informe de la pantalla: con el control abierto, al costo de la ficha de ahora; terminado, el costo congelado al cerrar. Solo con permiso de ver costos. El precio de venta va aparte, como dato.",
    argumentos: {
      localId: localIdObligatorio,
      controlId: z.number().int().positive().optional().describe("Un control terminado (sale de consultar_historial_controles). Sin él, el abierto."),
      vista: z.enum(Object.values(VISTA_CONTROL)).optional().describe("resumen (por defecto), contados, pendientes o diferencias."),
      pagina: z.number().int().min(1).optional().describe("Página, desde 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_PAGINA_CONTROL_MAXIMO).optional().describe(`Filas por página, de 1 a ${TAMANIO_PAGINA_CONTROL_MAXIMO}. Por defecto ${TAMANIO_PAGINA_CONTROL_POR_DEFECTO}.`),
      categoriaId: z.number().int().positive().optional().describe("Solo los de esta categoría."),
      texto: z.string().min(1).max(200).optional().describe("Buscar por nombre o código, con el buscador de la caja."),
      soloSobrantes: z.boolean().optional().describe("Solo los contados donde sobró (contados o diferencias)."),
      soloFaltantes: z.boolean().optional().describe("Solo los contados donde faltó (contados o diferencias)."),
      enNegativo: z.boolean().optional().describe("Solo los que el sistema tiene en negativo (contados o pendientes)."),
      stockAlto: z.boolean().optional().describe("Solo los que están por encima del máximo de su categoría (contados o pendientes)."),
    },
    maxElementos: TAMANIO_PAGINA_CONTROL_MAXIMO,
    usaLocal: true,
    ejecutar: async (a, consultar, ctx) => {
      const vista = a.vista ?? VISTA_CONTROL.RESUMEN;
      if (a.soloSobrantes && a.soloFaltantes) return { status: 400, datos: { ok: false, error: "soloSobrantes y soloFaltantes juntos no dejan nada: mandá uno." } };
      if (vista === VISTA_CONTROL.PENDIENTES && (a.soloSobrantes || a.soloFaltantes)) {
        return { status: 400, datos: { ok: false, error: "Un pendiente no está contado: no tiene sobrante ni faltante. soloSobrantes y soloFaltantes van con vista contados o diferencias." } };
      }
      if (vista === VISTA_CONTROL.DIFERENCIAS && (a.enNegativo || a.stockAlto)) {
        return { status: 400, datos: { ok: false, error: "enNegativo y stockAlto miran el stock de ahora: van con vista contados o pendientes." } };
      }
      const estado = await consultar(rutaControlEstado, "/api/stock_locales/control");
      if (estado.status !== 200 || !estado.datos?.ok) return estado;
      const ubicacion = estado.datos.local;
      const esDeposito = ubicacion?.es_deposito === true;
      const abierto = estado.datos.control;
      const esElAbierto = !a.controlId || a.controlId === abierto?.id;
      if (esElAbierto && !abierto) {
        return { status: 404, datos: { ok: false, error: `En ${ubicacion?.nombre ?? "esa ubicación"} no hay un control abierto. Los terminados salen de consultar_historial_controles; pasá su controlId.` } };
      }
      const controlId = esElAbierto ? abierto.id : a.controlId;

      const dif = await consultar(rutaControlDiferencias, "/api/stock_locales/control/diferencias", { controlId });
      if (dif.status !== 200 || !dif.datos?.ok) return dif;
      const filasDif = dif.datos.filas ?? [];

      if (vista === VISTA_CONTROL.RESUMEN) {
        const base = { ubicacion: ubicacion?.nombre ?? null, esDeposito, conPlata: dif.datos.conPlata };
        // Del informe de la pantalla, que sale de `resumenDeDiferencias`: el
        // total cuenta los puestos en cero y no los revertidos (2026-12-10).
        const desglose = dif.datos.desglose;
        const conteo = {
          sobrantes: desglose.total.sobrantes,
          faltantes: desglose.total.faltantes,
          impacto: plataDe(dif.datos.totales),
          desglose,
        };
        if (esElAbierto) {
          return {
            status: 200,
            datos: {
              ok: true,
              ...base,
              control: { id: abierto.id, estado: "ABIERTO", abiertoEn: abierto.abiertoEn, abiertoPor: abierto.abiertoPorNombre },
              total: abierto.total,
              contados: abierto.contados,
              pendientes: abierto.sinContar,
              conDiferencia: abierto.conDiferencia,
              enNegativo: abierto.enNegativo,
              stockAlto: abierto.stockAlto,
              ...conteo,
              link: `${ctx.raizPublica}${RUTA_CONTROL_STOCK}`,
            },
          };
        }
        const h = await consultar(rutaControlHistorial, "/api/stock_locales/control/historial", { controlId });
        if (h.status !== 200 || !h.datos?.ok) return h;
        const c = h.datos.controles?.[0];
        if (!c) return { status: 404, datos: { ok: false, error: `El control ${controlId} no es un control terminado de ${ubicacion?.nombre ?? "esa ubicación"}.` } };
        return {
          status: 200,
          datos: {
            ok: true,
            ...base,
            control: { id: c.controlId, estado: "TERMINADO", abiertoEn: c.abiertoEn, abiertoPor: c.abiertoPor, terminadoEn: c.terminadoEn, terminadoPor: c.terminadoPor, noContados: c.noContados },
            contados: c.contados,
            puestosEnCero: c.puestosEnCero,
            ...conteo,
          },
        };
      }

      const { tam, pag, desde, hasta } = paginacion(a);
      const pagina = (total, items) => ({ pagina: pag, tamanioPagina: tam, total, paginas: Math.max(1, Math.ceil(total / tam)), items });

      if (vista === VISTA_CONTROL.DIFERENCIAS) {
        let filas = filasDif;
        if (a.soloSobrantes) filas = filas.filter((f) => f.diferencia > 0);
        if (a.soloFaltantes) filas = filas.filter((f) => f.diferencia < 0);
        if (a.texto) filas = filas.filter((f) => normal(f.nombre).includes(normal(a.texto)));
        let items = [];
        let elegidas = filas;
        if (a.categoriaId) {
          const todos = await itemsDelStock(ctx.db, { localId: ctx.localId, esDeposito, ids: filas.map((f) => f.productoLocalId) });
          const deLaCategoria = new Set(todos.filter((i) => i.categoriaId === a.categoriaId).map((i) => i.id));
          elegidas = filas.filter((f) => deLaCategoria.has(f.productoLocalId));
        }
        const enLaPagina = elegidas.slice(desde, hasta);
        const delStock = await itemsDelStock(ctx.db, { localId: ctx.localId, esDeposito, ids: enLaPagina.map((f) => f.productoLocalId) });
        const itemDe = new Map(delStock.map((i) => [i.id, i]));
        items = enLaPagina.map((f) => {
          const it = itemDe.get(f.productoLocalId);
          const escala = (n) => (it ? enDosEscalas(n, it, esDeposito) : { unidades: n });
          return {
            productoId: it?.baseId ?? null,
            nombre: f.nombre,
            sistemaAlContar: escala(f.sistema),
            contado: escala(f.contado),
            diferencia: escala(f.diferencia),
            puestoEnCero: f.puestoEnCero,
            revertido: f.revertido === true,
            costoUnitario: f.costoUnitario,
            importe: f.importe,
            precioVenta: it?.precioVenta ?? null,
          };
        });
        return {
          status: 200,
          datos: {
            ok: true,
            ubicacion: ubicacion?.nombre ?? null,
            controlId,
            estado: dif.datos.control?.estado ?? null,
            congelado: dif.datos.congelado,
            conPlata: dif.datos.conPlata,
            impacto: plataDe(dif.datos.totales),
            ...pagina(elegidas.length, items),
          },
        };
      }

      // contados / pendientes: el listado de la pantalla, del control abierto.
      if (!esElAbierto) {
        return { status: 422, datos: { ok: false, error: "contados y pendientes son del control abierto, como en la pantalla: de un control terminado queda el informe (vista diferencias) y el resumen." } };
      }
      const contados = vista === VISTA_CONTROL.CONTADOS;
      const chipPropio = contados ? (a.soloSobrantes || a.soloFaltantes ? FILTRO_CONTROL.CON_DIFERENCIA : FILTRO_CONTROL.CONTADOS) : FILTRO_CONTROL.SIN_CONTAR;
      const chip = a.enNegativo ? FILTRO_CONTROL.EN_NEGATIVO : a.stockAlto ? FILTRO_CONTROL.STOCK_ALTO : chipPropio;
      const query = { control: chip, q: a.texto, categoria: a.categoriaId };
      // Con un chip que no es el de la vista, o con dos condiciones, se trae
      // el chip entero —son los chicos— y se filtra acá con el conteo de cada
      // ítem, que el listado ya trae.
      const filtraAca = chip !== chipPropio || chipPropio === FILTRO_CONTROL.CON_DIFERENCIA || (a.enNegativo && a.stockAlto);
      let elegidos;
      let total;
      if (filtraAca) {
        const r = await todoElListado(consultar, query);
        if (r.respuesta) return r.respuesta;
        const cumple = (i) =>
          (contados ? i.conteo != null : i.conteo == null) &&
          (!a.soloSobrantes || (i.conteo?.diferencia ?? 0) > 0) &&
          (!a.soloFaltantes || (i.conteo?.diferencia ?? 0) < 0) &&
          (!a.enNegativo || Number(i.stock) < 0) &&
          (!a.stockAlto || i.stockAlto != null);
        const todos = r.items.filter(cumple);
        total = todos.length;
        elegidos = todos.slice(desde, hasta);
      } else {
        const r = await rangoDelListado(consultar, query, desde, hasta);
        if (r.respuesta) return r.respuesta;
        total = r.total;
        elegidos = r.items;
      }
      const plataDelProducto = new Map(filasDif.map((f) => [f.productoLocalId, f]));
      const items = elegidos.map((i) => {
        const d = plataDelProducto.get(i.id);
        return {
          productoId: i.baseId,
          nombre: i.nombre,
          codigoBarra: i.codigoBarra || null,
          categoriaId: i.categoriaId ?? null,
          stockSistemaAhora: enDosEscalas(Number(i.stock), i, esDeposito),
          ...(i.conteo
            ? {
                contado: enDosEscalas(i.conteo.total, i, esDeposito),
                sistemaAlContar: enDosEscalas(i.conteo.sistema, i, esDeposito),
                diferencia: enDosEscalas(i.conteo.diferencia, i, esDeposito),
                diferenciaTexto: textoDeDiferencia(i.conteo.diferencia, casillerosDe(i, esDeposito)),
                contadoPor: i.conteo.contadoPor ?? null,
                contadoEn: i.conteo.en ?? null,
                costoUnitario: d?.costoUnitario ?? null,
                importe: d?.importe ?? null,
              }
            : {}),
          stockAlto: i.stockAlto ?? null,
          precioVenta: i.precioVenta ?? null,
        };
      });
      return { status: 200, datos: { ok: true, ubicacion: ubicacion?.nombre ?? null, controlId, vista, conPlata: dif.datos.conPlata, ...pagina(total, items) } };
    },
  },
  {
    nombre: "consultar_historial_controles",
    titulo: "Historial de controles de stock terminados",
    descripcion:
      "Solo lectura. Los controles de stock TERMINADOS de una ubicación, del más nuevo al más viejo, filtrables por fecha de cierre (desde y hasta, AAAA-MM-DD, días de Argentina, incluidos): apertura, cierre, quién lo abrió y quién lo terminó, qué se hizo con lo no contado, cuántos productos se contaron y se pusieron en cero, sobrantes, faltantes e impacto neto al costo congelado (solo con permiso de ver costos), con el desglose: contados a mano, puestos en cero al cerrar, revertidos después y total. " +
      "Mismo criterio que consultar_control_stock: un puesto en cero con stock positivo es faltante y con negativo sobrante; lo revertido no suma en el total ni en el impacto. " +
      `Paginado: pagina y tamanioPagina (por defecto ${TAMANIO_HISTORIAL_POR_DEFECTO}, hasta ${TAMANIO_HISTORIAL_MAXIMO}). El detalle de uno: consultar_control_stock con su controlId.`,
    argumentos: {
      localId: localIdObligatorio,
      desde: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Primer día de cierre, AAAA-MM-DD."),
      hasta: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Último día de cierre, AAAA-MM-DD, incluido."),
      pagina: z.number().int().min(1).optional().describe("Página, desde 1."),
      tamanioPagina: z.number().int().min(1).max(TAMANIO_HISTORIAL_MAXIMO).optional().describe(`Controles por página. Por defecto ${TAMANIO_HISTORIAL_POR_DEFECTO}.`),
    },
    maxElementos: TAMANIO_HISTORIAL_MAXIMO,
    usaLocal: true,
    ejecutar: (a, consultar) =>
      consultar(rutaControlHistorial, "/api/stock_locales/control/historial", { desde: a.desde, hasta: a.hasta, pagina: a.pagina, tamanioPagina: a.tamanioPagina }),
  },
];
