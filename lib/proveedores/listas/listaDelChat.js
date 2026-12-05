// lib/proveedores/listas/listaDelChat.js
//
// UNA LISTA DE PRECIOS LEÍDA POR LA IA DEL CLIENTE, convertida en las filas que
// produce el lector genérico de archivos. Es lo que recibe
// `POST /api/proveedores/listas/desde-datos` (la herramienta MCP
// `procesar_lista_precios`): el ERP no lee el papel ni llama a ninguna IA, entra
// directo a `procesarListaLeida`, el mismo procesamiento que una lista subida.
//
// ── POR QUÉ SE ARMA UNA TABLA Y NO LAS FILAS A MANO ────────────────────────
//
// Porque las filas que entran al motor ya tienen dueño: `filasDelArchivo`. Ahí
// se normaliza el código (`clavesDeCodigo`), se descarta lo que no es un
// producto, se lee la cantidad por bulto del número de unidades o de la
// presentación, y se numeran las filas. Escribir eso de nuevo para el chat sería
// la función parecida al lado que la regla 1 prohíbe: el día que el lector
// cambie, el chat conciliaría distinto. Los renglones se ponen en una tabla de
// seis columnas y pasan por la misma función que una planilla.
//
// ── LO QUE NO DECIDE ─────────────────────────────────────────────────────────
//
// La escala del renglón (unidad o bulto) la decide el motor con la regla única
// de unidades, como en cualquier lista. Lo que trae el papel —unidades por
// bulto, presentación— es una candidata, igual que en un archivo.
//
// Módulo puro: sin Prisma.

import { createHash } from "node:crypto";

import { filasDelArchivo, aplicarEleccion } from "./importacionGenerica.js";
import { surtidoDeLaLinea } from "../../compras-proveedor/comprobante/surtido.js";

/** Las columnas de la tabla que se arma con los renglones. */
export const COLUMNAS_DEL_CHAT = Object.freeze({
  CODIGO: 0,
  CODIGO_BARRA: 1,
  DESCRIPCION: 2,
  UNIDADES: 3,
  PRESENTACION: 4,
  PRECIO: 5,
});

const TITULOS = ["Código", "Código de barras", "Descripción", "Unidades por bulto", "Presentación", "Precio"];

/** Dónde dice la fila que está, en lugar de la hoja o la página de un archivo. */
export const HOJA_DEL_CHAT = "Leída por el chat";

const texto = (v) => String(v ?? "").trim();

/**
 * La tabla y el mapa de columnas, con la forma que lee `filasDelArchivo`.
 *
 * Una columna que ningún renglón trae va sin asignar, como en un archivo sin
 * esa columna: sin código, el producto se vincula por la descripción; sin
 * unidades, la cantidad se busca en la presentación y en el nombre.
 */
export function tablaDelChat(renglones = []) {
  const hay = (campo) => renglones.some((r) => texto(r?.[campo]) !== "");
  const C = COLUMNAS_DEL_CHAT;
  return {
    tabla: {
      titulos: TITULOS,
      filas: renglones.map((r, i) => ({
        pagina: 1,
        // El renglón del chat (desde 1): vuelve en `renglonEnLaPagina` y es lo
        // que ata cada fila guardada con el renglón que mandó la IA.
        y: i + 1,
        valores: [
          texto(r?.codigoProveedor),
          texto(r?.codigoBarra),
          texto(r?.descripcion),
          r?.unidadesPorBulto ?? "",
          texto(r?.presentacion),
          r?.precio ?? "",
        ],
      })),
    },
    mapeo: {
      codigo: hay("codigoProveedor") ? C.CODIGO : null,
      codigoBarra: hay("codigoBarra") ? C.CODIGO_BARRA : null,
      descripcion: C.DESCRIPCION,
      cantidad: hay("unidadesPorBulto") ? C.UNIDADES : null,
      descuento: null,
      precios: [C.PRECIO],
    },
  };
}

/**
 * UN SURTIDO NO SE ATA A UNA VARIEDAD. Los renglones que nombran un surtido del
 * proveedor (`CodigoProveedorSurtido`, `surtidoDeLaLinea`, la misma pregunta que
 * hace la cascada de la factura) no entran a la conciliación: el motor de listas
 * los vincularía por nombre o por terminación a una de sus variedades, y el
 * costo de la lista se escribiría en ese sabor. Vuelven aparte, con las
 * variedades.
 *
 * @returns `{ renglones: [{ renglon, ...r }], surtidos: [{ renglon, descripcion, codigoProveedor, variedades }] }`
 */
export function separarSurtidos(renglones = [], surtidos = []) {
  const paraConciliar = [];
  const deSurtido = [];
  renglones.forEach((r, i) => {
    const s = surtidoDeLaLinea({ linea: { codigoProveedor: r?.codigoProveedor ?? null, descripcion: r?.descripcion ?? "" }, surtidos });
    if (s) {
      deSurtido.push({
        renglon: i + 1,
        descripcion: texto(r?.descripcion),
        codigoProveedor: texto(r?.codigoProveedor) || null,
        variedades: [...(s.candidatos ?? [])],
      });
    } else {
      paraConciliar.push({ renglon: i + 1, r });
    }
  });
  return { paraConciliar, surtidos: deSurtido };
}

/**
 * LA LECTURA DEL CHAT, COMO LA DEL LECTOR GENÉRICO: las filas listas para el
 * motor (con `precioConIva` puesto: un solo precio por renglón, el que leyó la
 * IA), las descartadas con su motivo, y de qué renglón salió cada fila.
 *
 * @param renglones  `[{ renglon, r }]`, los que quedaron después de `separarSurtidos`
 */
export function leerListaDelChat(renglones = []) {
  const crudos = renglones.map((x) => x.r);
  const { tabla, mapeo } = tablaDelChat(crudos);
  const { filas, descartadas } = filasDelArchivo({ tabla, mapeo, hojaNombre: HOJA_DEL_CHAT });
  // `y` es la posición en `crudos`; el renglón del chat es el de antes de separar los surtidos.
  const renglonDe = (y) => renglones[Number(y) - 1]?.renglon ?? null;
  const conPrecio = aplicarEleccion({ filas, eleccion: { columna: COLUMNAS_DEL_CHAT.PRECIO, conDescuento: false } });
  return {
    filas: conPrecio,
    descartadas: descartadas.map((d) => ({ renglon: renglonDe(d.renglonEnLaPagina), motivo: d.motivo, texto: d.texto })),
    // filaExcel → renglón del chat. La fila guardada solo conserva `filaExcel`.
    renglonDeLaFila: new Map(conPrecio.map((f) => [f.filaExcel, renglonDe(f.renglonEnLaPagina)])),
  };
}

/**
 * LA IDENTIDAD DE UNA LISTA DEL CHAT, en lugar del hash del archivo: la fecha y
 * los renglones, en un orden fijo. La misma lista mandada dos veces es la misma
 * importación abierta (`importacionAbiertaDelArchivo`); el prefijo impide que
 * choque con el hash de un archivo.
 */
export function hashDeLaListaDelChat({ fecha, renglones = [] }) {
  const canon = renglones.map((r) => [
    texto(r?.codigoProveedor),
    texto(r?.codigoBarra),
    texto(r?.descripcion),
    r?.unidadesPorBulto ?? null,
    texto(r?.presentacion),
    r?.precio ?? null,
  ]);
  return createHash("sha256").update(`MCP-LISTA:${texto(fecha)}:${JSON.stringify(canon)}`).digest("hex");
}

/** El nombre con que queda la importación, en lugar del nombre del archivo. */
export const nombreDeLaListaDelChat = (fecha) => `Lista del ${texto(fecha)} leída por el chat`;
