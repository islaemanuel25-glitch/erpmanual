// lib/proveedores/listas/conciliarLista.js
//
// MOTOR DE CONCILIACIÓN DE LISTAS DE PROVEEDOR.
//
// Recibe filas ya parseadas, los productos del ERP ya cargados y la
// configuración comercial del proveedor, y devuelve qué habría que hacer con
// cada fila. Función pura: no toca Prisma, no lee la sesión, no escribe ningún
// precio y no tiene efectos.
//
// ── QUÉ ES GENERAL Y QUÉ ES DEL PROVEEDOR ───────────────────────────────────
//
// Este archivo no menciona a Arcor, ni el 5 %, ni "Precio C/IVA", ni UN/DI/BU.
// Todo eso vive en `configuraciones/arcor.js`. El motor sabe:
//   · cómo machear un código contra el ERP;
//   · cómo aplicar un recargo y comparar contra el costo actual;
//   · qué hace que una fila no se pueda aplicar;
//   · cómo se arma el resumen.
// La traducción de la unidad comercial al costo maestro se la PIDE a la
// configuración. Un proveedor nuevo es un archivo de configuración nuevo.
//
// Tampoco importa el parser: recibe filas normalizadas. Así el mismo motor sirve
// para un Excel, un CSV o un pegado a mano.
//
// ── LO QUE NO HACE, A PROPÓSITO ─────────────────────────────────────────────
//
// No crea vínculos de código, no aplica precios, no toca overrides de local, no
// machea por nombre —salvo el que alguien ya vinculó para este proveedor, ver
// `vincularFilaConCatalogo`— y no confirma sugerencias. Conciliar es decidir; aplicar es
// otra etapa.

import {
  MOTIVO_BLOQUEO,
  ERROR_COSTO,
  aCentavos,
  desdeCentavos,
  round2,
  mismoCosto,
  requiereConversionABulto,
  factorValido,
  bloqueoPorUnidad,
  aplicarRecargo,
  calcularVariacion,
} from "./calculoCosto.js";
import { ESTADO_LINEA, clasificarLinea, esAplicable, resumirEstados } from "./estados.js";
// QUÉ COSTO PROPONE UNA FILA. Es la misma función a la que le pregunta
// `aplicacion.js`: una sola respuesta y dos consumidores. Adentro están el veto
// estructural del proveedor, las lecturas posibles del precio —las mismas que
// dibuja el panel— y la elección por rango.
import { costoDeLaFila } from "./eleccionDeLectura.js";
// De dónde sale el rango de una fila: el congelado si la confirmación está
// vigente, y después el de la cabecera. Ya no hay un tercer escalón: desde el
// 2026-09-16 no existe rango por defecto y esto puede contestar que no hay
// ninguno.
import { rangoDeLaFila } from "./vigenciaConfirmacion.js";
// PARA QUÉ SE SUBIÓ ESTA LISTA. Viaja en la cabecera, igual que el rango y por
// el mismo motivo: es de la importación, no del proveedor. Dos listas del mismo
// proveedor pueden subirse una para actualizar y otra para controlar.
import { modoDeImportacion } from "./modoDeLaLista.js";
// El normalizador de texto del ERP, no uno propio: si la comparación de nombres
// usara otras reglas que el buscador de productos, dos pantallas dirían cosas
// distintas del mismo par de nombres.
import { normalizarTexto } from "../../productos/busquedaFuzzyProducto.js";
// EL MOTOR DE IDENTIDAD DE PROVEEDOR, el mismo que usa la recepción de
// comprobantes. La lista le pregunta solo por los escalones que no interpretan:
// el alias confirmado y el nombre exacto. Ver `vincularFilaConCatalogo`.
import { MOTIVO_CANDIDATO, buscarExactoDeProveedor } from "../identidad/motorCandidatos.js";
import { claveDeAlias } from "../identidad/servicioIdentidad.js";
import { DESEMPATE, desempatarCodigoYTexto, parDeTextoQueContradice } from "../identidad/codigoCompartido.js";
import { precioCuadra } from "../../compras-proveedor/comprobante/precioCuadra.js";
import { surtidoDeLaLinea } from "../../compras-proveedor/comprobante/surtido.js";
import {
  clavesDeCodigo,
  codigoSinCerosIniciales,
  normalizarCodigo,
  esCodigoNumerico,
  sufijoNumerico,
  longitudesAplicables,
  tipoSufijo,
  LONGITUDES_SUFIJO,
  MIN_DIGITOS_SUFIJO,
} from "./normalizarCodigo.js";

/** Cómo se encontró el producto de una fila. */
export const TIPO_COINCIDENCIA = {
  CODIGO_INTERNO: "CODIGO_INTERNO",
  CODIGO_INTERNO_SIN_CEROS: "CODIGO_INTERNO_SIN_CEROS",
  /// Fallback por terminación numérica. El número dice con cuántos dígitos se
  /// resolvió: cuantos más, más fuerte la coincidencia.
  SUFIJO_8: "SUFIJO_8",
  SUFIJO_7: "SUFIJO_7",
  SUFIJO_6: "SUFIJO_6",
  SUFIJO_5: "SUFIJO_5",
  SUFIJO_4: "SUFIJO_4",
  /// Último camino que MACHEA. Solo dentro del universo del proveedor: dos
  /// productos del catálogo pueden compartir código de barras, pero que los dos
  /// sean además de este proveedor es otra cosa —y si pasa, queda ambigua—.
  CODIGO_BARRA: "CODIGO_BARRA",
  /// La descripción del renglón es la que alguien ya vinculó a ese producto
  /// para este proveedor —en una lista, una factura, una boleta o un remito—.
  /// Mismo nombre que el motivo del motor de identidad, a propósito.
  ALIAS_CONFIRMADO: "ALIAS_CONFIRMADO",
  AMBIGUA: "AMBIGUA",
  NINGUNA: "NINGUNA",
};

/** ¿Este tipo de coincidencia salió del fallback por sufijo? */
export function esCoincidenciaPorSufijo(tipo) {
  return typeof tipo === "string" && tipo.startsWith("SUFIJO_");
}

/** Cuántos dígitos usó una coincidencia por sufijo. null si no fue por sufijo. */
export function digitosDeSufijo(tipo) {
  if (!esCoincidenciaPorSufijo(tipo)) return null;
  const n = Number(tipo.slice("SUFIJO_".length));
  return Number.isInteger(n) ? n : null;
}

/** Motivos que decide el motor, no el proveedor. */
export const MOTIVO_CONCILIACION = {
  SIN_CODIGO: "SIN_CODIGO",
  SIN_VINCULO: "SIN_VINCULO",
  VINCULO_AMBIGUO: "VINCULO_AMBIGUO",
  SIN_PROPIEDAD_COSTO: "SIN_PROPIEDAD_COSTO",
  PRODUCTO_COMBO: "PRODUCTO_COMBO",
  PRECIO_CERO: "PRECIO_CERO",
  PRECIO_NO_CREIBLE: "PRECIO_NO_CREIBLE",
  PRECIO_INVALIDO: "PRECIO_INVALIDO",
  /** Metadato de una fila NO_MACHEADA, nunca un estado. */
  SUGERENCIA_CODIGO_BARRAS: "SUGERENCIA_CODIGO_BARRAS",
  /** Sugerencia por parecido de nombre. NUNCA machea: solo propone. */
  SUGERENCIA_NOMBRE: "SUGERENCIA_NOMBRE",
  /** Un código de barras que comparte solo la terminación. NUNCA machea. */
  SUGERENCIA_TERMINACION_CODIGO: "SUGERENCIA_TERMINACION_CODIGO",
  /**
   * El renglón es un surtido del proveedor (`CodigoProveedorSurtido`): queda
   * NO_MACHEADO y no se ata a ninguna variedad. Lo pone `conciliarLista` con
   * los surtidos del contexto, no `conciliarFila`.
   */
  SURTIDO: "SURTIDO",
};

export const TEXTO_MOTIVO = {
  SIN_CODIGO: "La fila no trae un código utilizable.",
  SIN_VINCULO: "El código no está vinculado a ningún producto de este proveedor.",
  VINCULO_AMBIGUO: "El código apunta a más de un producto. Hay que desambiguar a mano.",
  SIN_PROPIEDAD_COSTO:
    "El costo de este producto lo administra otra ubicación. Desde acá no se puede modificar.",
  PRODUCTO_COMBO: "Los combos no tienen costo propio que actualizar.",
  PRECIO_CERO: "El proveedor informa precio 0. No se aplica automáticamente.",
  PRECIO_NO_CREIBLE:
    "El precio informado es prácticamente cero. Casi seguro es un error del archivo.",
  PRECIO_INVALIDO: "El precio informado no es un número válido.",
  SUGERENCIA_CODIGO_BARRAS:
    "Hay un producto con el mismo código de barras. Confirmá el vínculo antes de aplicar.",
  SURTIDO: "Es un surtido del proveedor: no se ata a ninguna variedad ni cambia el costo de ninguna.",
};

// ── Índices ──────────────────────────────────────────────────────────────────

/**
 * Índice de los códigos internos del proveedor.
 *
 * Espeja `ProductoCodigoProveedor`: el llamador ya filtró por grupo y proveedor,
 * porque esa combinación es la clave única de la tabla y no tiene sentido
 * repetir el filtro acá.
 *
 * Los códigos INACTIVOS se indexan aparte: no machean —un vínculo dado de baja
 * no debe volver a aplicar precios— pero tampoco cuentan como faltantes.
 */
export function indexarCodigosProveedor(codigos = []) {
  const exacto = new Map();
  const sinCeros = new Map();
  const inactivos = new Map();
  // Un mapa por longitud: { 8 => Map<sufijo, items>, 7 => ..., 4 => ... }.
  // Solo entran vínculos ACTIVOS y códigos completamente numéricos. Un vínculo
  // dado de baja no puede reaparecer por la puerta de atrás del fallback.
  const sufijos = new Map(LONGITUDES_SUFIJO.map((n) => [n, new Map()]));
  // Los vínculos activos tal cual, para el motor de identidad: él compara la
  // descripción, no el código. Ver `vincularFilaConCatalogo`.
  const activos = [];

  for (const c of codigos) {
    if (c?.activo !== false) activos.push(c);
    const { normalizado, sinCeros: sc } = clavesDeCodigo(c?.codigoInterno);
    if (!normalizado) continue;
    const activo = c?.activo !== false;
    const destino = activo ? exacto : inactivos;

    if (!destino.has(normalizado)) destino.set(normalizado, []);
    destino.get(normalizado).push(c);

    if (activo && sc) {
      if (!sinCeros.has(sc)) sinCeros.set(sc, []);
      sinCeros.get(sc).push(c);
    }

    if (activo && esCodigoNumerico(normalizado)) {
      for (const largo of LONGITUDES_SUFIJO) {
        const suf = sufijoNumerico(normalizado, largo);
        if (!suf) continue; // el código tiene menos dígitos que esta longitud
        const mapa = sufijos.get(largo);
        if (!mapa.has(suf)) mapa.set(suf, []);
        mapa.get(suf).push(c);
      }
    }
  }
  return { exacto, sinCeros, inactivos, sufijos, activos };
}

/**
 * Índice de códigos de barras del ERP.
 *
 * Solo para SUGERIR. Un código de barras compartido entre dos productos no
 * sugiere nada: se descarta por ambiguo.
 */
export function indexarCodigosBarra(productos = []) {
  const porBarra = new Map();
  for (const p of productos) {
    for (const b of p?.codigosBarra ?? []) {
      const { normalizado } = clavesDeCodigo(b);
      if (!normalizado) continue;
      if (!porBarra.has(normalizado)) porBarra.set(normalizado, []);
      porBarra.get(normalizado).push(p);
    }
  }
  return porBarra;
}

// ── Macheo ───────────────────────────────────────────────────────────────────

/**
 * UN CANDIDATO POR PRODUCTO.
 *
 * AMBIGUA significa "no sé a qué producto corresponde". Dos vínculos que apuntan
 * al MISMO producto no son eso: se sabe perfectamente a cuál se le escribe el
 * costo, solo que el proveedor lo nombra de dos formas.
 *
 * Antes se deduplicaba con `new Set` sobre los vínculos, que compara por objeto,
 * así que dos códigos del mismo producto contaban como dos candidatos y la fila
 * caía en AMBIGUA sin serlo. Un caso real: `1002631` y `2631`, los dos MOGUL
 * DIENTES 500G — el ERP guarda el código con un prefijo y el proveedor lo informa
 * sin él.
 *
 * Se volvió urgente al empezar a guardar el macheo de las filas aplicadas: es
 * justo eso lo que fabrica pares de códigos para un mismo producto, así que el
 * error de conteo se iba a multiplicar solo.
 *
 * Se conserva el PRIMERO de cada producto. Cuál se conserve no cambia nada: el
 * motor usa `candidatos[0].productoBaseId`, y todos los descartados tienen ese
 * mismo id.
 */
function unoPorProducto(vinculos) {
  const vistos = new Set();
  const salida = [];
  for (const v of vinculos) {
    const id = v?.productoBaseId;
    if (id === null || id === undefined || vistos.has(id)) continue;
    vistos.add(id);
    salida.push(v);
  }
  return salida;
}

/**
 * Busca el producto de una fila.
 *
 * PRIORIDAD, y el orden importa:
 *   1. código interno exacto normalizado;
 *   2. fallback sin ceros iniciales, SOLO si el exacto no encontró nada;
 *   3. fallback por sufijo numérico, de 8 dígitos a 4, deteniéndose en la
 *      primera longitud que encuentre algo;
 *   4. código de barras — que NO machea, solo sugiere;
 *   5. nombre — no va acá: el ya vinculado (alias confirmado) lo resuelve
 *      `vincularFilaConCatalogo` con el motor de identidad; el parecido solo
 *      sugiere.
 *
 * Cualquiera de los caminos que dé más de un PRODUCTO devuelve AMBIGUA con todos
 * los candidatos. Elegir uno sería adivinar a qué producto se le cambia el costo.
 * En el fallback por sufijo la ambigüedad además CORTA la escalera: no se baja a
 * menos dígitos buscando un empate más flojo.
 */
export function macheePorCodigo(indice, fila) {
  const claves = clavesDeCodigo(fila?.codigoNormalizado ?? fila?.codigoCrudo);
  if (!claves.normalizado) {
    return { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [], claves };
  }

  const exacto = unoPorProducto(indice.exacto.get(claves.normalizado) ?? []);
  if (exacto.length === 1) {
    return { tipo: TIPO_COINCIDENCIA.CODIGO_INTERNO, candidatos: exacto, claves };
  }
  if (exacto.length > 1) {
    return { tipo: TIPO_COINCIDENCIA.AMBIGUA, candidatos: exacto, claves };
  }

  // Fallback: la lista perdió los ceros al pasar por Excel, o el ERP los tiene y
  // la lista no. Se prueba con la forma sin ceros de los dos lados.
  const clave = fila?.codigoComparableSinCeros || claves.sinCeros || claves.normalizado;
  const porSinCeros = [
    ...(indice.sinCeros.get(clave) ?? []),
    ...(claves.sinCeros ? indice.exacto.get(claves.sinCeros) ?? [] : []),
  ];
  const unicos = unoPorProducto(porSinCeros);
  if (unicos.length === 1) {
    return { tipo: TIPO_COINCIDENCIA.CODIGO_INTERNO_SIN_CEROS, candidatos: unicos, claves };
  }
  if (unicos.length > 1) {
    return { tipo: TIPO_COINCIDENCIA.AMBIGUA, candidatos: unicos, claves };
  }

  // ── Escalera de sufijos ──────────────────────────────────────────────────
  //
  // Solo para códigos completamente numéricos y de al menos 4 dígitos. Se baja
  // de 8 a 4 y se corta en la PRIMERA longitud que devuelve algo: si devolvió
  // uno, es el match; si devolvió varios, es ambigua y no se sigue bajando.
  return macheePorSufijo(indice, claves);
}

/**
 * ¿Es un código de barras? EAN/UPC: solo dígitos, de 12 a 14. Los internos de
 * los proveedores son más cortos (Arcor: 1999, 1001999).
 */
export function esCodigoDeBarras(valor) {
  const norm = normalizarCodigo(valor);
  return /^[0-9]{12,14}$/.test(norm ?? "");
}

/**
 * ¿El más corto de los dos códigos es, ENTERO, el final del más largo?
 * "4266" y "1004266" sí; "14266" y "1004266" no, aunque compartan "4266".
 */
export function esColaEntera(a, b) {
  const x = normalizarCodigo(a);
  const y = normalizarCodigo(b);
  if (!x || !y) return false;
  return x.length <= y.length ? y.endsWith(x) : x.endsWith(y);
}

/**
 * Lo que puede ir DELANTE del código corto: el prefijo de Arcor, "10" o "100"
 * (Emanuel, 2026-11-18). 4266 ↔ 1004266 y 15404 ↔ 1015404 sí; 12631 ↔ 2631
 * no —delante hay solo "1"—, aunque 2631 sea la cola entera de 12631.
 */
export const PREFIJOS_DE_TERMINACION = Object.freeze(["10", "100"]);

/**
 * ¿Coinciden por terminación? El corto, entero al final del largo, y delante
 * solo uno de `PREFIJOS_DE_TERMINACION`.
 */
export function esTerminacionConPrefijo(a, b) {
  if (!esColaEntera(a, b)) return false;
  const x = normalizarCodigo(a);
  const y = normalizarCodigo(b);
  const [corto, largo] = x.length <= y.length ? [x, y] : [y, x];
  return PREFIJOS_DE_TERMINACION.includes(largo.slice(0, largo.length - corto.length));
}

/**
 * LAS FORMAS SIN PREFIJO DE UN CÓDIGO GUARDADO, como el papel las imprime y el
 * motor las reconoce (2026-12-07, para `listar_productos_proveedor`).
 *
 * Arcor guarda 1001999 y su factura dice 1999. Quien compare afuera una lista
 * contra el catálogo necesita las dos formas, y la corta NO se calcula acá con
 * una regla propia: se le saca al guardado cada uno de los
 * `PREFIJOS_DE_TERMINACION` que tiene delante y se le PREGUNTA AL MOTOR, con
 * `macheePorCodigo` sobre el índice de los vínculos del proveedor, si esa forma
 * vuelve a este producto por terminación. Así no puede decir que reconoce lo
 * que la recepción no reconoce —un código de barras, menos de 4 dígitos, un
 * vínculo dado de baja—.
 *
 * Las formas que solo difieren en ceros iniciales se cuentan una vez ("01999"
 * es "1999" para quien lee el papel).
 *
 * @param indice          `indexarCodigosProveedor` de los vínculos del proveedor
 * @param codigoGuardado  el `codigoInterno` del vínculo
 * @param productoBaseId  el producto del vínculo
 * @returns `[{ codigo, vinculaSolo }]`: `vinculaSolo` es false cuando la forma
 *          es ambigua —el motor la encuentra también en otro producto y pregunta—.
 */
export function formasSinPrefijo(indice, codigoGuardado, productoBaseId) {
  const guardado = normalizarCodigo(codigoGuardado);
  if (!esCodigoNumerico(guardado)) return [];
  const formas = [];
  const sinCeros = (x) => codigoSinCerosIniciales(x) || x;
  // El prefijo más largo primero: de 1001999 sale "1999" (sin "100") antes que
  // "01999" (sin "10"), y la segunda ya no suma nada.
  for (const prefijo of [...PREFIJOS_DE_TERMINACION].sort((a, b) => b.length - a.length)) {
    if (!guardado.startsWith(prefijo) || guardado.length <= prefijo.length) continue;
    const corta = guardado.slice(prefijo.length);
    if (formas.some((f) => sinCeros(f.codigo) === sinCeros(corta))) continue;
    const r = macheePorCodigo(indice, { codigoCrudo: corta });
    const delProducto = r.candidatos.some((c) => Number(c?.productoBaseId) === Number(productoBaseId));
    const porTerminacion = esCoincidenciaPorSufijo(r.tipo) || (r.tipo === TIPO_COINCIDENCIA.AMBIGUA && r.sufijoDigitos != null);
    if (!delProducto || !porTerminacion) continue;
    formas.push({ codigo: corta, vinculaSolo: r.tipo !== TIPO_COINCIDENCIA.AMBIGUA });
  }
  return formas;
}

/**
 * El fallback por terminación numérica. Separado para poder leerlo y probarlo
 * solo, porque es la parte que más fácil se vuelve peligrosa si se toca.
 */
export function macheePorSufijo(indice, claves) {
  const codigo = claves?.normalizado ?? "";
  const largos = longitudesAplicables(codigo);
  if (largos.length === 0) {
    return { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [], claves };
  }

  for (const largo of largos) {
    const suf = sufijoNumerico(codigo, largo);
    if (!suf) continue;
    const encontrados = indice?.sufijos?.get(largo)?.get(suf) ?? [];
    if (encontrados.length === 0) continue;

    const unicos = unoPorProducto(encontrados);
    // ── UN CÓDIGO DE BARRAS COINCIDE ENTERO O ES OTRO PRODUCTO ───────────
    //
    // Emanuel (2026-11-07): la terminación existe por Arcor y vale para los
    // códigos INTERNOS del proveedor, cortos, a los que el ERP les agrega un
    // prefijo que el papel no imprime (1999 ↔ 1001999). Un código de barras
    // no: "2737378282828" (SCHNEIDER 710 cc x 24) y "2837737282828" (361 LATA
    // X24) comparten "282828" y son dos productos. Si cualquiera de los dos
    // lados es un código de barras, la terminación no vincula: un candidato
    // único queda como SUGERENCIA, para que lo confirme una persona. Lo exacto
    // y lo exacto sin ceros ya se probaron antes, en `macheePorCodigo`.
    if (esCodigoDeBarras(codigo) || unicos.some((c) => esCodigoDeBarras(c?.codigoInterno))) {
      return {
        tipo: TIPO_COINCIDENCIA.NINGUNA,
        candidatos: [],
        claves,
        sugeridoPorTerminacion: unicos.length === 1 ? unicos[0] : null,
      };
    }
    // ── EL CÓDIGO CORTO, ENTERO AL FINAL DEL LARGO (Emanuel, 2026-11-18) ───
    //
    // Compartir los últimos dígitos no alcanza: 14266 (HEL. PALITO MOGUL) y
    // 1004266 (Rocklets mini) comparten "4266" y son dos productos. Con el
    // prefijo "10" de Arcor, el Palito sería 1014266; 4266 sí es la cola de
    // 1004266. Medido sobre las siete listas guardadas y los papeles con
    // código: de 134 coincidencias por terminación, 8 no eran colas enteras —6
    // mal (Palito→Rocklets, Presto→Mogul Dientes, Block Mimi-Miti→Turrón,
    // BIC→Gelatina, Gaona→Tres Torres, Nobleza Gaucha→Suerox) y las dos pilas
    // Duracell de Dyssa, que cambiaron de código y se vinculan a mano—.
    // Una longitud sin colas enteras no corta: la cola entera de un código más
    // corto aparece recién en su propio largo.
    //
    // ── Y DELANTE, SOLO EL PREFIJO DE ARCOR (Emanuel, 2026-11-18) ──────────
    //
    // La cola entera sola dejaba pasar 7 con apenas un "1" delante —Presto
    // 12631→Mogul Dientes 2631, NV MANI ROCKLETS NAVIDAD 4230→Top Line Menta
    // 14230, Águila Tentación 13113→Mogul Conitos 3113, dos del Tatín 3313→
    // Pomarola 13313, Combo Lipo 10044→salchicha 0044 (Dab) y Traviata Crack
    // 15279→5279, que es el mismo producto y se vincula a mano—. Las 120
    // legítimas de Arcor tienen "10" o "100" delante.
    const enteros = unoPorProducto(encontrados.filter((c) => esTerminacionConPrefijo(codigo, c?.codigoInterno)));
    if (enteros.length === 0) continue;
    if (enteros.length === 1) {
      return {
        tipo: tipoSufijo(largo),
        candidatos: enteros,
        claves,
        sufijoDigitos: largo,
        sufijo: suf,
      };
    }
    // Más de uno: se informa y se CORTA. Bajar a menos dígitos solo agrandaría
    // el empate.
    return {
      tipo: TIPO_COINCIDENCIA.AMBIGUA,
      candidatos: enteros,
      claves,
      sufijoDigitos: largo,
      sufijo: suf,
    };
  }

  return { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [], claves };
}

/**
 * Coincidencia por CÓDIGO DE BARRAS, dentro del universo del proveedor.
 *
 * Antes esto era solo una sugerencia, y con razón: el catálogo entero entraba
 * como candidato y un código de barras compartido podía apuntar a cualquier
 * producto. Ahora los candidatos son únicamente los productos que se le compran
 * a este proveedor, así que una coincidencia acá es una afirmación mucho más
 * fuerte y alcanza para vincular.
 *
 * Igual que en los demás caminos: más de un candidato es AMBIGUA, no un sorteo.
 */
export function macheePorCodigoBarra(indiceBarra, fila) {
  const { normalizado } = clavesDeCodigo(fila?.codigoBarraProveedor);
  if (!normalizado) return { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [] };
  // Mismo criterio que en los códigos internos: un producto que tiene el mismo
  // código de barras cargado dos veces —el global y el propio de la ubicación,
  // por ejemplo— no vuelve ambigua a la fila.
  const candidatos = unoPorProducto(indiceBarra.get(normalizado) ?? []);
  if (candidatos.length === 1) {
    return { tipo: TIPO_COINCIDENCIA.CODIGO_BARRA, candidatos, codigoBarra: normalizado };
  }
  if (candidatos.length > 1) {
    return { tipo: TIPO_COINCIDENCIA.AMBIGUA, candidatos, codigoBarra: normalizado };
  }
  return { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [] };
}

// ── Sugerencia por nombre ───────────────────────────────────────────────────

/** Umbral de parecido. Por debajo no se sugiere nada. */
export const MIN_PARECIDO_NOMBRE = 0.6;

/**
 * Parecido entre dos nombres, por palabras compartidas.
 *
 * Jaccard sobre los tokens normalizados: cuántas palabras comparten sobre el
 * total de palabras distintas. Se eligió esto y no una distancia de edición
 * porque los nombres de lista y de ERP difieren en ORDEN y en agregados
 * —"PURE LA HUERTA 530G X12" contra "Pure la huerta 530g"— más que en letras.
 *
 * Devuelve 0 cuando alguno queda sin tokens.
 */
export function parecidoNombre(a, b) {
  return parecidoDePalabras(palabrasDelNombre(a), palabrasDelNombre(b));
}

/**
 * La misma cuenta de `parecidoNombre`, sobre las palabras ya armadas
 * (`palabrasDelNombre`). Existe para quien compara un nombre contra muchos y no
 * quiere normalizar el mismo texto mil veces —"Pueden ser de…", que cruza los
 * renglones libres contra el catálogo—; `parecidoNombre` la usa, así que no hay
 * dos cuentas.
 */
export function parecidoDePalabras(ta, tb) {
  if (ta.size === 0 || tb.size === 0) return 0;
  // ── EL TAMAÑO NO SUMA PARECIDO: SEPARA ───────────────────────────────────
  //
  // Dos tamaños distintos son dos productos distintos, con otro costo: "Canciller
  // blanco dulce 1125" no es el renglón de 750 por más que el resto del nombre
  // sea igual. Y un tamaño igual no acerca dos productos distintos: contado como
  // palabra, "Estancia Malbec 1.125ml" quedaba a 0,5 de "PHEBUS MALBEC" (6X1125)
  // solo por compartir la botella. Así que el tamaño es una condición y no una
  // palabra: si los dos lo dicen y difiere, el parecido es cero; si no, se mide
  // con el resto de las palabras.
  const tamanoA = tamanoDelNombre(ta);
  const tamanoB = tamanoDelNombre(tb);
  if (tamanoA && tamanoB && tamanoA !== tamanoB) return 0;
  let comunes = 0;
  let enA = 0;
  let enB = 0;
  for (const t of ta) if (!esTamano(t)) enA++;
  for (const t of tb) if (!esTamano(t)) enB++;
  for (const t of ta) if (!esTamano(t) && tb.has(t)) comunes++;
  const union = enA + enB - comunes;
  return union === 0 ? 0 : comunes / union;
}

/**
 * Las palabras con las que `parecidoNombre` compara: normalizadas, de dos
 * letras o más, sin repetir. Exportada para que quien necesite saber si dos
 * nombres comparten alguna palabra (`sugerenciasParaLosSinVincular`) pregunte
 * acá y no escriba otra partición parecida.
 */
export function palabrasDelNombre(texto, { contenidoMl = null } = {}) {
  const palabras = nombreParaComparar(texto)
    .split(/\s+/)
    .map((t) => ABREVIATURAS[t] ?? t)
    .filter((t) => t.length >= 2 && !PALABRAS_QUE_NO_DISTINGUEN.has(t));
  // ── SIN TAMAÑO EN EL NOMBRE, EL DE LA PRESENTACIÓN ────────────────────────
  //
  // La lista de vinos de Carozo trae dos "CANCILLER BLEND TINTO" que solo se
  // distinguen por la columna de presentación (6X750 y 6X1125). Si el nombre no
  // dice el tamaño, se usa el que se leyó de ahí.
  const n = Number(contenidoMl);
  if (Number.isInteger(n) && n > 0 && !palabras.some(esTamano)) palabras.push(`${n}ml`);
  return new Set(palabras);
}

/** ¿Esta palabra es un tamaño ya normalizado ("750ml")? */
export function esTamano(palabra) {
  return /^\d+ml$/.test(String(palabra ?? ""));
}

/**
 * LA MARCA DE UN NOMBRE: su primera palabra, ya normalizada.
 *
 * Sobre las palabras de `palabrasDelNombre`, así que ya sin "vino" ni
 * indicadores de caja y con las abreviaturas escritas enteras: "VINO TRAPICHE
 * RESERVA MALBEC" es de "trapiche". Para ofrecer un par la marca tiene que
 * coincidir (`mismaMarca`): sin eso, "TRAPICHE RESERVA MALBEC" llegaba a 0,5 de
 * "SALENTEIN RESERVA MALBEC" con la foto del catálogo, justo el mínimo de
 * "¿Es …?", y se ofrecía. Decidido: no se sube el mínimo, se pide la marca.
 *
 * @returns la marca, o null si el nombre no tiene palabras
 */
export function marcaDelNombre(palabras) {
  for (const p of palabras ?? []) if (!esTamano(p)) return p;
  return null;
}

/** ¿Los dos nombres (ya en palabras) son de la misma marca? Sin marca de un lado, no. */
export function mismaMarca(ta, tb) {
  const a = marcaDelNombre(ta);
  return a !== null && a === marcaDelNombre(tb);
}

/** El tamaño de un nombre, ya normalizado ("750ml"), o null si no dice ninguno. */
export function tamanoDelNombre(palabras) {
  for (const p of palabras ?? []) if (esTamano(p)) return p;
  return null;
}

/**
 * Las abreviaturas que se escriben en los nombres de vinos, a su palabra entera.
 *
 * Medidas sobre el caso de Carozo (importación #23): el catálogo dice "CAB-MAL"
 * y la lista "CABERNET-MLBEC"; la lista dice "CHEN-CHAR." y el catálogo
 * "ETIQ BLANCA". Sin esto comparten cero palabras.
 */
const ABREVIATURAS = Object.freeze({
  cab: "cabernet",
  mal: "malbec",
  mlbec: "malbec",
  chen: "chenin",
  char: "chardonnay",
  etiq: "etiqueta",
});

/**
 * Palabras que están en el nombre y no distinguen un producto de otro: "vino" lo
 * escribe el catálogo y no la lista ("VINO ESTANCIA MENDOZA MALBEC 750ML" contra
 * "ESTANCIA MENDOZA MALBEC"), y en un Jaccard una palabra de más de un lado baja
 * el parecido del par correcto.
 */
const PALABRAS_QUE_NO_DISTINGUEN = new Set(["vino"]);

/** Unidades que no son volumen: un número seguido de una de éstas no es un tamaño en ml. */
const NO_ES_VOLUMEN = String.raw`(?:g|gr|grs|kg|kgs|cm|mm|mts|m|u|un|unid)`;

/**
 * EL NOMBRE, CON LOS TAMAÑOS EN UNA FORMA ÚNICA Y SIN LOS INDICADORES DE CAJA.
 *
 * ── POR QUÉ ANTES DE `normalizarTexto` ─────────────────────────────────────
 *
 * Porque `normalizarTexto` cambia el punto por un espacio, así que "1.125"
 * llegaba partido en "1" y "125": el tamaño de la botella de litro y cuarto no
 * coincidía con nada. Acá se leen primero los tamaños sobre el texto crudo:
 *
 *   1.125 / 1.125ML / 1125ML / X1125 / X 1125   → 1125ml
 *   1L / 1LT / X1000 / 1000                     → 1000ml
 *   750ML / X750 / 6X750 / 750                  → 750ml
 *   1.5L                                        → 1500ml
 *
 * y se sacan los indicadores de caja: "X6", "X12", "XCAJA", "X CAJA".
 *
 * Lo que NO se adivina: "X 11125" —un error de tipeo— queda como está y no
 * coincide con nada. Y un número seguido de "g" o "kg" no es un volumen: "10 X
 * 270 G." sigue siendo gramos.
 *
 * El número suelto ("Canciller blanco dulce 750") cuenta como tamaño solo si
 * tiene 3 o 4 cifras, termina en 0 o 5 y está entre 150 y 3000: los tamaños de
 * botella. "#391" no lo es.
 */
export function nombreParaComparar(texto) {
  if (!texto) return "";
  let t = String(texto)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
  const ml = (n) => ` ${n}ml `;
  // Litros con decimales: "1.5l", "1,5 lts", "1.125l".
  t = t.replace(/(?<![\d.,])(\d{1,2})[.,](\d{1,3})\s*(?:l|lt|lts|litro|litros)(?![a-z])/g, (_, a, b) =>
    ml(Math.round(Number(`${a}.${b}`) * 1000))
  );
  // Punto de miles: "1.125", "1.125ml".
  t = t.replace(/(?<![\d.,])(\d{1,2})[.,](\d{3})\s*(?:ml|cc)?(?![\d.,a-z])/g, (_, a, b) => ml(`${a}${b}`));
  // Con unidad: "750ml", "750 cc".
  t = t.replace(/(?<![\d.,])(\d{2,4})\s*(?:ml|cc)(?![a-z])/g, (_, n) => ml(n));
  // Litros enteros: "1l", "1lt", "2 litros".
  // (Uno precedido de otro número suelto —"1 5lts"— no se adivina: queda como está.)
  t = t.replace(/(?<![\d.,])(?<!\d\s)(\d{1,2})\s*(?:l|lt|lts|litro|litros)(?![a-z])/g, (_, n) => ml(Number(n) * 1000));
  // Caja por tamaño: "6x750", "12 x 1000" → el tamaño; el primer número es la caja.
  t = t.replace(/(?<![\d.,])\d{1,3}\s*x\s*(\d+ml)/g, (_, s) => ` ${s} `);
  t = t.replace(new RegExp(String.raw`(?<![\d.,])\d{1,3}\s*x\s*(\d{3,4})(?![\d.,])(?!\s*${NO_ES_VOLUMEN}(?![a-z]))`, "g"), (_, n) => ml(n));
  // "x1125", "x 750": el tamaño.
  t = t.replace(/(?<![a-z\d])x\s*(\d+ml)/g, (_, s) => ` ${s} `);
  t = t.replace(new RegExp(String.raw`(?<![a-z\d])x\s*(\d{3,4})(?![\d.,])(?!\s*${NO_ES_VOLUMEN}(?![a-z]))`, "g"), (_, n) => ml(n));
  // Indicadores de caja: "x6", "x 12", "xcaja", "x caja".
  t = t.replace(/(?<![a-z\d])x\s*caja(?![a-z])/g, " ");
  t = t.replace(/(?<![a-z\d])x\s*\d{1,2}(?![\d.,a-z])/g, " ");
  // El número suelto con forma de tamaño de botella.
  t = t.replace(new RegExp(String.raw`(?<![\d.,a-z#])(\d{3,4})(?![\d.,a-z])(?!\s*${NO_ES_VOLUMEN}(?![a-z]))`, "g"), (m, n) => {
    const v = Number(n);
    return v >= 150 && v <= 3000 && v % 5 === 0 ? ml(v) : m;
  });
  return normalizarTexto(t);
}

/**
 * Sugerencia por nombre. NO MACHEA NUNCA: es lo último y lo más flojo.
 *
 * Se exige un ganador único y con margen: si el segundo mejor está igual de
 * cerca, no se sugiere nada. Un nombre parecido es una pista para que una
 * persona mire, jamás una razón para mover un costo.
 */
export function sugerirPorNombre(productos, fila) {
  const descripcion = fila?.descripcionProveedor ?? "";
  if (!descripcion) return null;

  let mejor = null;
  let mejorScore = 0;
  let segundoScore = 0;
  const delRenglon = palabrasDelNombre(descripcion, { contenidoMl: fila?.contenidoMl });

  for (const p of productos) {
    const score = parecidoDePalabras(delRenglon, palabrasDelNombre(p?.nombre));
    if (score > mejorScore) {
      segundoScore = mejorScore;
      mejorScore = score;
      mejor = p;
    } else if (score > segundoScore) {
      segundoScore = score;
    }
  }

  if (!mejor || mejorScore < MIN_PARECIDO_NOMBRE) return null;
  // Empate técnico: dos productos igual de parecidos no sugieren ninguno.
  if (segundoScore >= mejorScore) return null;

  return {
    motivo: MOTIVO_CONCILIACION.SUGERENCIA_NOMBRE,
    producto: mejor,
    parecido: Number(mejorScore.toFixed(3)),
    confirmada: false,
  };
}

/**
 * Sugerencia por la terminación de un código de barras. NO machea: un código de
 * barras que coincide solo al final es otro producto, salvo que alguien diga lo
 * contrario (Emanuel, 2026-11-07).
 */
export function sugerirPorTerminacion(machee, productosPorId) {
  const id = machee?.sugeridoPorTerminacion?.productoBaseId;
  const producto = id != null ? productosPorId?.get?.(id) ?? null : null;
  if (!producto) return null;
  return { motivo: MOTIVO_CONCILIACION.SUGERENCIA_TERMINACION_CODIGO, producto, confirmada: false };
}

/**
 * Sugerencia por código de barras. NO machea.
 *
 * Devuelve un producto solo cuando hay exactamente uno con ese código de barras.
 * La fila sigue siendo NO_MACHEADO: el administrador tiene que confirmar el
 * vínculo, y crear ese vínculo es de otra etapa.
 */
export function sugerirPorCodigoBarra(indiceBarra, fila) {
  const { normalizado } = clavesDeCodigo(fila?.codigoBarraProveedor);
  if (!normalizado) return null;
  // Un producto repetido en el índice —mismo código de barras cargado dos veces—
  // no es "más de un producto": sugerirlo es correcto.
  const candidatos = unoPorProducto(indiceBarra.get(normalizado) ?? []);
  if (candidatos.length !== 1) return null;
  return {
    motivo: MOTIVO_CONCILIACION.SUGERENCIA_CODIGO_BARRAS,
    codigoBarra: normalizado,
    producto: candidatos[0],
    // Sin confirmar no se aplica nada. Es el punto de todo esto.
    confirmada: false,
  };
}

// ── Adaptación al vocabulario de la Etapa 1 ─────────────────────────────────

/**
 * Los helpers de costo hablan el vocabulario del schema (snake_case). La entrada
 * del motor es camelCase y estable. Traducir acá, en un solo lugar, evita que
 * cada llamada tenga que acordarse.
 */
export function baseParaHelpers(producto) {
  return {
    unidad_medida: producto?.unidadMedida ?? null,
    factor_pack: producto?.factorPack ?? null,
    modoCompraProveedor: producto?.modoCompraProveedor ?? null,
    pesoReferenciaKg: producto?.pesoReferenciaKg ?? null,
    // El costo actual, que no lo necesitan los helpers de costo pero sí
    // `analizarFila`: sin él no hay contra qué medir las hipótesis y todas
    // saldrían sin referencia. Se traduce acá, con los demás, y no en el punto de
    // uso, para que la adaptación al vocabulario del schema siga estando en un
    // solo lugar.
    precio_costo: producto?.precioCostoActual ?? null,
  };
}

/**
 * Propiedad del costo, con la MISMA regla que `lib/productos/propiedadCosto.js`.
 *
 * Se replica en vez de importarse para que el motor siga siendo puro y sin
 * dependencias fuera de su carpeta; la regla es de tres líneas y está probada de
 * los dos lados. Producto sin `creadoEnLocalId` → del depósito (decisión D2).
 */
export function puedeTocarElCosto({ creadoEnLocalId, operandoEnLocalId, depositoLocalId }) {
  const op = Number(operandoEnLocalId);
  if (!Number.isInteger(op) || op <= 0) return false;
  const esDeDeposito =
    creadoEnLocalId == null
      ? true
      : depositoLocalId == null
        ? false
        : Number(creadoEnLocalId) === Number(depositoLocalId);
  const duenio = esDeDeposito
    ? depositoLocalId == null
      ? null
      : Number(depositoLocalId)
    : Number(creadoEnLocalId);
  if (duenio == null) return false;
  return op === duenio;
}

// ── Una fila ─────────────────────────────────────────────────────────────────

function filaVacia(fila) {
  return {
    fila,
    producto: null,
    tipoCoincidencia: TIPO_COINCIDENCIA.NINGUNA,
    sufijoDigitos: null,
    codigoBarraMacheado: null,
    sugerencia: null,
    costoAnterior: null,
    precioConIva: null,
    recargoPct: null,
    montoRecargo: null,
    precioConRecargo: null,
    unidadProveedor: fila?.unidadProveedor ?? null,
    unidadesPorBulto: fila?.unidadesPorBulto ?? null,
    factorErp: null,
    costoUnitarioCalculado: null,
    costoMaestroPropuesto: null,
    diferencia: null,
    diferenciaPct: null,
    variacionAlta: false,
    estado: ESTADO_LINEA.ERROR,
    // Nulo mientras el motor no llegue a evaluar las hipótesis. Es distinto de
    // REVISAR: REVISAR es "las miré y ninguna cierra".
    resultadoInterpretacion: null,
    motivo: null,
    seleccionable: false,
    seleccionadaPorDefecto: false,
  };
}

/**
 * A QUÉ PRODUCTO DEL CATÁLOGO CORRESPONDE UNA FILA — y en qué orden se busca.
 *
 * ── POR QUÉ ES UNA FUNCIÓN APARTE ───────────────────────────────────────────
 *
 * Porque desde el 2026-09-17 hay DOS que necesitan la respuesta. `conciliarFila`
 * la usa para costear, como siempre; y el motor genérico la necesita ANTES de
 * costear nada, porque para elegir qué columna del archivo es el precio hay que
 * saber contra qué costo se compara cada fila.
 *
 * Estaba escrita adentro de `conciliarFila`, y el motor genérico podría haber
 * llamado a `macheePorCodigo` y `macheePorCodigoBarra` por su cuenta, en ese
 * orden. Eso es exactamente la función parecida al lado que el CLAUDE.md
 * prohíbe: no se rompe el día que se escribe, se rompe el día que una de las dos
 * cambia el orden. Y el orden ES la regla.
 *
 * ── EL ORDEN, Y POR QUÉ ES ÉSE ──────────────────────────────────────────────
 *
 *   1. El código del proveedor ya vinculado —exacto, sin ceros, por sufijo—.
 *      Es lo más fuerte: alguien lo vinculó alguna vez, o coincide literal.
 *   2. El código de barras, que acá SÍ machea porque los candidatos son solo
 *      productos de este proveedor.
 *   3. La descripción que alguien ya vinculó para este proveedor, en cualquier
 *      módulo (ALIAS_CONFIRMADO). La decide `buscarExactoDeProveedor`, el motor
 *      de la recepción: no interpreta nada, o el texto coincide o no.
 *   4. El parecido de nombre, que NUNCA VINCULA. Vuelve como `sugerencia` para
 *      que una persona decida; el motor no la usa para nada.
 *
 * @returns {
 *   tipoCoincidencia, sufijoDigitos, codigoBarraMacheado,
 *   producto,     el del catálogo, o null
 *   ambigua,      dos productos posibles: no se elige
 *   candidatos,   los ids, cuando es ambigua
 *   sugerencia,   la pista por nombre, cuando no macheó nada
 *   motivo        por qué no macheó
 * }
 */
export function vincularFilaConCatalogo({ fila, indice, indiceBarra, productosPorId, precioDeLaFila = null }) {
  const vacio = {
    tipoCoincidencia: TIPO_COINCIDENCIA.NINGUNA,
    sufijoDigitos: null,
    codigoBarraMacheado: null,
    producto: null,
    ambigua: false,
    candidatos: [],
    sugerencia: null,
    motivo: null,
  };

  const machee = macheePorCodigo(indice, fila);
  if (machee.tipo === TIPO_COINCIDENCIA.AMBIGUA) {
    return {
      ...vacio,
      tipoCoincidencia: TIPO_COINCIDENCIA.AMBIGUA,
      sufijoDigitos: machee.sufijoDigitos ?? null,
      ambigua: true,
      candidatos: machee.candidatos.map((c) => c.productoBaseId),
    };
  }
  // ── UN CÓDIGO COMPARTIDO ENTRE VARIANTES (Dab, 2026-11-18) ─────────────
  //
  // El par de texto de ESTE nombre, si apunta a otro producto que el código,
  // se desempata por precio: gana el producto cuyo último costo concuerda con
  // el precio de la fila; los dos o ninguno, la fila queda ambigua con los dos
  // y elige una persona (`codigoCompartido.js`, el mismo criterio que la
  // recepción). Sin el precio de la fila —la importación genérica, antes de
  // elegir columna— no concuerda ninguno.
  if (machee.candidatos.length === 1) {
    const productoDelCodigo = machee.candidatos[0].productoBaseId;
    const delTexto = parDeTextoQueContradice({
      texto: fila?.descripcionProveedor,
      vinculos: indice.activos ?? [],
      productoDelCodigo,
    });
    const productoDelTexto = delTexto ? productosPorId.get(delTexto.productoBaseId) ?? null : null;
    if (productoDelTexto) {
      const gana = desempatarCodigoYTexto({
        productoDelCodigo,
        productoDelTexto: productoDelTexto.productoBaseId,
        concuerda: (id) => {
          const p = productosPorId.get(id);
          return precioCuadra({ precio: { importe: precioDeLaFila, cantidad: 1 }, linea: { precioCosto: p?.precioCostoActual, factorPack: p?.factorPack } });
        },
      });
      if (gana === DESEMPATE.TEXTO) {
        return { ...vacio, tipoCoincidencia: TIPO_COINCIDENCIA.ALIAS_CONFIRMADO, producto: productoDelTexto };
      }
      if (gana === DESEMPATE.REVISAR) {
        return {
          ...vacio,
          tipoCoincidencia: TIPO_COINCIDENCIA.AMBIGUA,
          ambigua: true,
          candidatos: [productoDelCodigo, productoDelTexto.productoBaseId],
        };
      }
    }
  }

  let porBarra = { tipo: TIPO_COINCIDENCIA.NINGUNA, candidatos: [] };
  if (machee.tipo === TIPO_COINCIDENCIA.NINGUNA) {
    porBarra = macheePorCodigoBarra(indiceBarra, fila);

    if (porBarra.tipo === TIPO_COINCIDENCIA.AMBIGUA) {
      return {
        ...vacio,
        tipoCoincidencia: TIPO_COINCIDENCIA.AMBIGUA,
        ambigua: true,
        candidatos: porBarra.candidatos.map((p) => p.productoBaseId),
      };
    }

    if (porBarra.tipo === TIPO_COINCIDENCIA.NINGUNA) {
      // ── 3. LO QUE YA SE VINCULÓ POR SU NOMBRE, EN CUALQUIER MÓDULO ────────
      //
      // El motor de identidad de proveedor, el MISMO de la recepción (Emanuel,
      // 2026-11-05: "el motor de macheo proveedor-producto es uno solo"): lo
      // vinculado en una factura, boleta o remito vale para la lista, y al
      // revés. El código ya se buscó arriba con la escalera de la lista, así
      // que no se le pasa.
      //
      // De lo que contesta, la lista acepta SOLO el alias confirmado: un
      // vínculo guardado. Un nombre idéntico al de un producto no lo vinculó
      // nadie, y en la lista sigue siendo sugerencia —es lo que afirman los
      // candados "el nombre SUGIERE pero nunca machea"—.
      //
      // Se pregunta por la descripción y, si no hay alias para ella, por el
      // texto de la columna que quedó como código. Una lista sin columna de
      // código no se puede confirmar sin elegir una (`ConfirmarColumnas`), y
      // la que se elige suele ser la del nombre: ahí el nombre del producto
      // llega en `codigoCrudo` y la descripción vacía. Las dos son igualdades
      // contra un vínculo guardado: ninguna interpreta.
      const porNombre = [fila?.descripcionProveedor, fila?.codigoCrudo]
        .map((t) => String(t ?? "").trim())
        .filter(Boolean)
        // Sin catálogo: lo único que se usa es el alias, que se busca en los
        // vínculos, y así el escalón del nombre exacto —que acá no vincula— no
        // recorre los productos por cada renglón.
        .map((textoLeido) => buscarExactoDeProveedor({ textoLeido, vinculos: indice.activos ?? [], productos: [] }))
        .find((r) => r?.motivo === MOTIVO_CANDIDATO.ALIAS_CONFIRMADO);
      if (porNombre?.motivo === MOTIVO_CANDIDATO.ALIAS_CONFIRMADO) {
        if (porNombre.ambigua) {
          return {
            ...vacio,
            tipoCoincidencia: TIPO_COINCIDENCIA.AMBIGUA,
            ambigua: true,
            candidatos: porNombre.candidatos.map((c) => c.productoBaseId),
          };
        }
        const productoPorAlias = productosPorId.get(porNombre.elegido?.productoBaseId) ?? null;
        if (productoPorAlias) {
          return { ...vacio, tipoCoincidencia: TIPO_COINCIDENCIA.ALIAS_CONFIRMADO, producto: productoPorAlias };
        }
      }

      // ── 4. EL PARECIDO DE NOMBRE: SOLO SUGIERE ──────────────────────────
      //
      // Y si el nombre no sugiere nada, el producto que comparte la terminación
      // de un código de barras (`macheePorSufijo`): tampoco vincula, se ofrece.
      return {
        ...vacio,
        sugerencia:
          sugerirPorNombre([...productosPorId.values()], fila) ?? sugerirPorTerminacion(machee, productosPorId),
        motivo: machee.claves.normalizado
          ? MOTIVO_CONCILIACION.SIN_VINCULO
          : MOTIVO_CONCILIACION.SIN_CODIGO,
      };
    }
  }

  const porBarras = porBarra.tipo === TIPO_COINCIDENCIA.CODIGO_BARRA;
  const producto = porBarras
    ? porBarra.candidatos[0]
    : productosPorId.get(machee.candidatos[0].productoBaseId) ?? null;

  if (!producto) {
    // El vínculo apunta a un producto que ya no está en el catálogo visible.
    return {
      ...vacio,
      tipoCoincidencia: machee.tipo,
      sufijoDigitos: machee.sufijoDigitos ?? null,
      motivo: MOTIVO_CONCILIACION.SIN_VINCULO,
    };
  }

  return {
    ...vacio,
    tipoCoincidencia: porBarras ? TIPO_COINCIDENCIA.CODIGO_BARRA : machee.tipo,
    sufijoDigitos: porBarras ? null : machee.sufijoDigitos ?? null,
    codigoBarraMacheado: porBarras ? porBarra.codigoBarra ?? null : null,
    producto,
  };
}

/**
 * ¿EL RENGLÓN NOMBRA UN SURTIDO DEL PROVEEDOR? La misma pregunta que hace la
 * cascada de la factura (`surtidoDeLaLinea`). La usan el motor y las rutas que
 * atan a mano un renglón a un producto, que lo rechazan.
 *
 * @param surtidos los de `cargarSurtidosDelProveedor`
 */
export function esFilaDeSurtido(fila, surtidos = []) {
  if (!surtidos?.length) return false;
  return surtidoDeLaLinea({ linea: { codigoProveedor: fila?.codigoCrudo ?? null, descripcion: fila?.descripcionProveedor ?? "" }, surtidos }) !== null;
}

const SIN_CATALOGO = Object.freeze({ indice: indexarCodigosProveedor([]), indiceBarra: indexarCodigosBarra([]), productosPorId: new Map() });

/**
 * Concilia UNA fila.
 *
 * ── UN SURTIDO DEL PROVEEDOR NO SE ATA A UNA VARIEDAD ──────────────────
 *
 * Un renglón que nombra un surtido (`contexto.surtidos`, `CodigoProveedorSurtido`)
 * se concilia SIN catálogo: con él, el motor lo ataría a una de sus variedades
 * —por un vínculo que el aplicar aprendió, por terminación, por nombre, o por el
 * producto que una ruta le arma a mano— y el costo de la lista se escribiría en
 * ese sabor. Queda NO_MACHEADO, sin producto ni sugerencia, con motivo SURTIDO:
 * la pantalla lo muestra como un renglón sin vincular y "Aplicar" no lo toca.
 *
 * Vive acá y no en `conciliarLista` porque varias rutas vuelven a conciliar UNA
 * fila: todas pasan por acá. Los surtidos los trae `cargarSurtidosDelProveedor`,
 * y el candado `surtidosEnCadaConciliacion.test.mjs` exige que todo llamado al
 * motor los pase. Hasta el 2026-12-05 solo los miraba la ruta del chat.
 */
export function conciliarFila({ fila, indice, indiceBarra, productosPorId, contexto, config }) {
  if (!esFilaDeSurtido(fila, contexto?.surtidos)) {
    return conciliarFilaContraElCatalogo({ fila, indice, indiceBarra, productosPorId, contexto, config });
  }
  const r = conciliarFilaContraElCatalogo({ fila, ...SIN_CATALOGO, contexto, config });
  // Uno que el motor rechazó por otra cosa (un precio inválido) queda con ese
  // motivo: tampoco tiene producto.
  return r.estado === ESTADO_LINEA.NO_MACHEADO ? { ...r, sugerencia: null, motivo: MOTIVO_CONCILIACION.SURTIDO } : r;
}

/**
 * Concilia UNA fila contra el catálogo que recibe.
 *
 * El orden de los chequeos no es casual: primero lo que impide identificar el
 * producto, después lo que impide escribirle, después lo que impide calcular, y
 * al final la comparación. Es el mismo orden de prioridad de `estados.js`, para
 * que el estado que sale de acá y el que saldría de clasificar por separado
 * nunca se contradigan.
 */
function conciliarFilaContraElCatalogo({ fila, indice, indiceBarra, productosPorId, contexto, config }) {
  const salida = filaVacia(fila);
  const excluido = fila?.excluido === true;
  // ── LO QUE LA PERSONA YA DIJO QUE NO SE CAMBIA ─────────────────────────
  //
  // Se lee acá arriba, una vez, y se resuelve abajo cuando ya se sabe a qué
  // producto machea la fila. La regla de Emanuel: lo que contestó una vez vale
  // para las cien listas que vengan, así que un producto marcado no vuelve a
  // pedir una decisión que ya está tomada.
  const noSeCambian = contexto?.productosQueNoSeCambian ?? null;

  // ── 1. Precio ────────────────────────────────────────────────────────────
  const precioCrudo = fila?.[config.precioBase];
  const precio = Number(precioCrudo);
  if (precioCrudo === null || precioCrudo === undefined || precioCrudo === "" || !Number.isFinite(precio) || precio < 0) {
    return {
      ...salida,
      estado: ESTADO_LINEA.ERROR,
      motivo: MOTIVO_CONCILIACION.PRECIO_INVALIDO,
      detalleError: precio < 0 ? ERROR_COSTO.PRECIO_NEGATIVO : ERROR_COSTO.PRECIO_INVALIDO,
    };
  }

  const recargoPct = Number(config.recargoPct ?? 0);
  const precioConRecargo = aplicarRecargo(precio, recargoPct);
  const montoRecargo = round2(precioConRecargo - precio);

  salida.precioConIva = precio;
  salida.recargoPct = recargoPct;
  salida.montoRecargo = montoRecargo;
  salida.precioConRecargo = round2(precioConRecargo);

  // ── 2. Macheo ────────────────────────────────────────────────────────────
  // El precio con el recargo, que es contra el que se compara el costo.
  const vinculo = vincularFilaConCatalogo({ fila, indice, indiceBarra, productosPorId, precioDeLaFila: precioConRecargo });
  salida.tipoCoincidencia = vinculo.tipoCoincidencia;
  // Cuántos dígitos resolvieron el vínculo. Queda en la fila para poder auditar
  // después con qué fuerza se macheó cada producto.
  salida.sufijoDigitos = vinculo.sufijoDigitos;
  salida.codigoBarraMacheado = vinculo.codigoBarraMacheado;

  if (vinculo.ambigua) {
    return {
      ...salida,
      estado: ESTADO_LINEA.CODIGO_DUPLICADO,
      motivo: MOTIVO_CONCILIACION.VINCULO_AMBIGUO,
      candidatos: vinculo.candidatos,
    };
  }

  if (!vinculo.producto) {
    return {
      ...salida,
      sugerencia: vinculo.sugerencia,
      estado: ESTADO_LINEA.NO_MACHEADO,
      motivo: vinculo.motivo,
    };
  }

  const producto = vinculo.producto;
  salida.producto = producto;
  salida.costoAnterior = producto.precioCostoActual ?? null;
  salida.factorErp = producto.factorPack ?? null;

  const base = baseParaHelpers(producto);

  // ── 3. Lo que impide ESCRIBIR el costo ───────────────────────────────────
  //
  // Va antes de calcular: si no se puede escribir, el número es de adorno.

  if (producto.esCombo === true) {
    return { ...salida, estado: ESTADO_LINEA.BLOQUEADO, motivo: MOTIVO_CONCILIACION.PRODUCTO_COMBO };
  }

  if (
    !puedeTocarElCosto({
      creadoEnLocalId: producto.creadoEnLocalId ?? null,
      operandoEnLocalId: contexto?.operandoEnLocalId,
      depositoLocalId: contexto?.depositoLocalId ?? null,
    })
  ) {
    return {
      ...salida,
      estado: ESTADO_LINEA.BLOQUEADO,
      motivo: MOTIVO_CONCILIACION.SIN_PROPIEDAD_COSTO,
    };
  }

  // Kg y fiambre: el ERP guarda el costo POR KILO y la lista informa por unidad
  // comercial. Es la regla de la Etapa 1 y se consulta con su mismo predicado,
  // sin pesos aproximados y sin `pesoReferenciaKg`. Vale para las tres unidades
  // del proveedor: un precio por bulto tampoco es un precio por kilo.
  //
  // Salvo que el lector sepa pasar la pieza a kilo (`admiteKilosRecordados`,
  // GRANIX de Dab, 2026-10-24): ahí sus lecturas son las pasadas a kilo, y sin
  // los kilos de la pieza no arma ninguna —la fila queda para revisar y la
  // tarjeta los pregunta—. Arcor no lo admite y sigue bloqueando.
  const bloqueoUnidad = config.admiteKilosRecordados === true ? null : bloqueoPorUnidad(base, "UNIDAD");
  if (bloqueoUnidad) {
    return { ...salida, estado: ESTADO_LINEA.BLOQUEADO, motivo: bloqueoUnidad };
  }

  // ── 4. Precio que no se aplica solo ──────────────────────────────────────
  const piso = Number(config.pisoPrecioCreible ?? 0);
  if (precio === 0) {
    return { ...salida, estado: ESTADO_LINEA.BLOQUEADO, motivo: MOTIVO_CONCILIACION.PRECIO_CERO };
  }
  if (piso > 0 && precio < piso) {
    return {
      ...salida,
      estado: ESTADO_LINEA.BLOQUEADO,
      motivo: MOTIVO_CONCILIACION.PRECIO_NO_CREIBLE,
    };
  }

  // ── 5. Unidad no admitida ────────────────────────────────────────────────
  const unidad = fila?.unidadProveedor ?? null;
  const admitidas = config.unidadesAdmitidas ?? [];
  if (admitidas.length > 0 && !admitidas.includes(unidad)) {
    return {
      ...salida,
      estado: ESTADO_LINEA.FACTOR_DUDOSO,
      motivo: "UNIDAD_NO_ADMITIDA",
    };
  }

  // ── 6. La conversión, que la decide el PROVEEDOR ─────────────────────────
  const requiereBulto = requiereConversionABulto(base);
  const factorErp = producto.factorPack ?? null;
  const rangoDeEsteFila = rangoDeLaFila(fila, contexto?.cabecera);

  // EL COSTO SALE DE `costoDeLaFila` Y DE NINGÚN OTRO LADO, y `aplicacion.js` le
  // pregunta a la misma función. Antes acá se llamaba directo a
  // `resolverCostoMaestro` y el que aplicaba tenía su propia copia de la regla
  // de multiplicación: el resultado fue una fila que se podía confirmar y no se
  // podía aplicar. Una sola respuesta, dos consumidores.
  const conversion = costoDeLaFila({
    fila,
    base,
    config,
    recargoPct,
    impuestoAdicionalPct: config.impuestoAdicionalPct ?? null,
    rango: rangoDeEsteFila,
    precioConRecargo,
    producto,
    requiereBulto,
    factorErp,
    factorErpValido: factorValido(factorErp),
    // Lo que una persona ya contestó para este producto con este proveedor. La
    // memoria no habilita nada por sí sola: `costoDeLaFila` la usa solo si el
    // costo que produce cae en el rango.
    lecturaRecordada: contexto?.lecturasRecordadas?.get?.(producto.productoBaseId) ?? null,
    // El modo sale de la cabecera y no de un parámetro nuevo: así llega a todos
    // los que ya conciliaban sin que ninguno tenga que acordarse de pasarlo, y
    // una importación vieja —sin la columna— se lee como de actualizar, que es
    // lo que era.
    modo: modoDeImportacion(contexto?.cabecera),
  });

  salida.costoUnitarioCalculado = round2(precioConRecargo);

  if (!conversion.ok) {
    // ── LA FILA MARCADA SE LLEVA SU PORCENTAJE ────────────────────────────
    //
    // "Revisá esto" sin decir cuánto da y contra qué no se puede revisar desde
    // un teléfono. Emanuel lo pidió con esas palabras: el costo anterior, el
    // nuevo y el porcentaje a la vista.
    //
    // De las lecturas que se descartaron se toma LA MÁS CERCANA AL RANGO, que es
    // para lo que sirve `distancia` —ordenar, no elegir—. Es la que la persona va
    // a querer mirar primero. `costoMaestroPropuesto` queda en NULL igual: se
    // muestra el número, no se propone aplicarlo.
    //
    // El costo candidato no necesita columna propia: sale de `costoAnterior` y
    // `diferenciaPct`, que ya se persisten las dos.
    // Desde la tanda 18 es la que ganó por menor % (`masCercana`), la misma que
    // mira la tarjeta; sin ganadora, la de menor % igual.
    const conPct = [...(conversion.evaluadas ?? [])].filter((h) => Number.isFinite(Number(h?.variacionPct)));
    const masCerca =
      conPct.find((h) => h.clave === conversion.masCercana) ??
      conPct.sort((a, b) => Math.abs(a.variacionPct) - Math.abs(b.variacionPct))[0] ??
      null;

    const variacion = masCerca
      ? calcularVariacion({
          costoAnterior: salida.costoAnterior,
          costoNuevo: masCerca.costoNuevo,
          umbralPct: config.umbralVariacionPct,
        })
      : null;

    return {
      ...salida,
      estado:
        conversion.bloqueante === "BLOQUEADO"
          ? ESTADO_LINEA.BLOQUEADO
          : ESTADO_LINEA.FACTOR_DUDOSO,
      motivo: conversion.motivo,
      factorErp,
      diferencia: variacion?.diferencia ?? null,
      diferenciaPct: variacion?.diferenciaPct ?? null,
      variacionAlta: variacion?.variacionAlta ?? false,
      resultadoInterpretacion: conversion.resultado,
    };
  }

  salida.costoMaestroPropuesto = conversion.costoMaestro;
  salida.factorAplicado = conversion.factorAplicado;

  // ── 7. Variación ─────────────────────────────────────────────────────────
  const variacion = calcularVariacion({
    costoAnterior: salida.costoAnterior,
    costoNuevo: conversion.costoMaestro,
    umbralPct: config.umbralVariacionPct,
  });
  salida.diferencia = variacion.diferencia;
  salida.diferenciaPct = variacion.diferenciaPct;
  salida.variacionAlta = variacion.variacionAlta;
  salida.porcentajeIndefinido = variacion.porcentajeIndefinido;

  // ── 8. Estado final ──────────────────────────────────────────────────────
  //
  // La variación alta NO entra acá: es una advertencia, y un aumento grande del
  // proveedor sigue siendo aplicable.
  const estado = clasificarLinea({
    error: null,
    duplicado: false,
    macheado: true,
    bloqueado: false,
    factorDudoso: false,
    excluido,
    costoActual: salida.costoAnterior,
    costoNuevo: conversion.costoMaestro,
  });

  salida.estado = estado;
  salida.motivo = null;

  // ── 9. ¿Se pudo elegir cómo leer el precio? ──────────────────────────────
  //
  // El SEGUNDO veredicto del motor sobre la misma fila, y va pegado al primero a
  // propósito: el estado dice qué se puede hacer con ella, esto dice si hubo una
  // sola lectura creíble del precio o si hay que preguntar. Se calculan juntos y
  // se persisten juntos; separarlos dejaría que uno se actualice sin el otro y la
  // cola de pendientes mentiría.
  //
  // Va acá y no en `conciliarLista` porque `vincular/route.js` llama a esta
  // función directo: calcularlo un nivel más arriba dejaría el valor viejo justo
  // después de la acción que más probablemente saca la fila de la cola.
  //
  // SALE DE LA MISMA CUENTA QUE ELIGIÓ EL COSTO. Acá había una segunda llamada a
  // `analizarFila` que rehacía el análisis entero. Mientras el criterio fue el
  // mismo eso solo costaba trabajo repetido; desde que el rango ELIGE la lectura,
  // dos análisis del mismo dato son dos respuestas que se pueden separar — y una
  // sería la que escribió el costo y la otra la que le dice al usuario si hay que
  // decidir algo.
  salida.resultadoInterpretacion = conversion.resultado;

  salida.seleccionable = esAplicable(estado);
  // Solo lo que está listo se marca solo. Todo lo demás lo tiene que elegir
  // una persona, a mano, mirando el motivo.
  salida.seleccionadaPorDefecto = salida.seleccionable;

  // ── 10. "NO LO CAMBIO" YA CONTESTADO EN OTRA LISTA ──────────────────────
  //
  // Va AL FINAL y pisa la selección, no el estado. Son dos hechos distintos y
  // ésta es la regla 3 del proyecto: el veredicto del motor —"este costo se
  // podría escribir"— sigue siendo cierto y queda escrito; lo que la decisión de
  // la persona cambia es que NO se va a escribir. Pisar el estado perdería el
  // motivo por el que la fila estaba así, y desmarcar —que es reversible— no
  // podría restaurarlo.
  //
  // Es lo mismo que ya hace `excluidaManual` dentro de una lista; lo único nuevo
  // es de dónde sale la respuesta: antes de la fila, ahora de lo que la persona
  // contestó alguna vez para este producto con este proveedor.
  if (noSeCambian?.has?.(producto.productoBaseId)) {
    salida.excluidaManual = true;
    salida.seleccionadaPorDefecto = false;
    salida.noSeCambiaRecordado = true;
  }

  return salida;
}

// ── La conciliación completa ────────────────────────────────────────────────

/**
 * Concilia una lista entera.
 *
 * @param filas            filas ya parseadas y normalizadas
 * @param productos        productos del ERP ya cargados
 * @param codigosProveedor vínculos de `ProductoCodigoProveedor`, ya filtrados
 *                         por grupo y proveedor
 * @param contexto         { grupoId, proveedorId, operandoEnLocalId, depositoLocalId,
 *                           cabecera } — `cabecera` es la importación, y de ella
 *                           sale el rango de aumento esperado. Entra por acá y no
 *                           por `config` porque el rango es de la importación, no
 *                           del proveedor: dos listas del mismo proveedor pueden
 *                           tener rangos distintos.
 * @param config           configuración comercial del proveedor
 */
export function conciliarLista({
  filas = [],
  productos = [],
  codigosProveedor = [],
  contexto = {},
  config,
} = {}) {
  if (!config || typeof config.resolverCostoMaestro !== "function") {
    throw new Error("conciliarLista: falta la configuración del proveedor.");
  }

  const indice = indexarCodigosProveedor(codigosProveedor);
  const indiceBarra = indexarCodigosBarra(productos);
  const productosPorId = new Map(productos.map((p) => [p.productoBaseId, p]));

  // Un renglón de surtido lo resuelve `conciliarFila` con `contexto.surtidos`.
  // Sigue contando como venido para los faltantes, que miran todas las filas.
  const resultado = filas.map((fila) => conciliarFila({ fila, indice, indiceBarra, productosPorId, contexto, config }));

  // ── Faltantes ──────────────────────────────────────────────────────────
  //
  // Códigos ACTIVOS del proveedor que no vinieron en el archivo. Los inactivos
  // no cuentan: un vínculo dado de baja no se espera en la lista.
  //
  // PENDIENTE, y este es su lugar: cuando el proveedor le cambia el código a un
  // producto, el vínculo viejo queda activo y aparece acá como faltante en TODAS
  // las listas siguientes, para siempre. No rompe nada —ningún costo va al
  // producto equivocado— pero ensucia el conteo, y va a ensuciarlo más ahora que
  // los vínculos se guardan solos al aplicar.
  //
  // La acción que falta es dar de baja ese código viejo, y no va suelta: vive en
  // la card de "no vinieron en esta lista", que es donde el usuario ve el ruido y
  // donde puede decidir si el código murió o si el proveedor simplemente no lo
  // informó este mes. Se resuelve cuando se rediseñe esa card.
  const enArchivo = new Set();
  for (const f of filas) {
    const { normalizado } = clavesDeCodigo(f?.codigoNormalizado ?? f?.codigoCrudo);
    if (normalizado) enArchivo.add(normalizado);
    // El vínculo por NOMBRE también vive en `ProductoCodigoProveedor`, con la
    // clave `claveDeAlias` en el lugar del código. Si la lista trae esa
    // descripción, ese vínculo vino: sin esto, una lista sin columna de código
    // daba por faltantes todos los productos vinculados por su nombre. Los dos
    // textos que mira `vincularFilaConCatalogo`: la descripción y el de la
    // columna que quedó como código.
    for (const texto of [f?.descripcionProveedor, f?.codigoCrudo]) {
      const alias = clavesDeCodigo(claveDeAlias(texto)).normalizado;
      if (alias) enArchivo.add(alias);
    }
  }
  const faltantes = [];
  for (const [normalizado, vinculos] of indice.exacto) {
    if (enArchivo.has(normalizado)) continue;
    for (const v of vinculos) {
      const p = productosPorId.get(v.productoBaseId) ?? null;
      faltantes.push({
        codigoInterno: v.codigoInterno,
        codigoNormalizado: normalizado,
        productoBaseId: v.productoBaseId,
        nombre: p?.nombre ?? null,
      });
    }
  }

  const estados = resultado.map((r) => r.estado);
  const porEstado = resumirEstados(estados);

  return {
    filas: resultado,
    faltantes,
    resumen: {
      proveedor: config.proveedor ?? null,
      recargoPct: Number(config.recargoPct ?? 0),
      umbralVariacionPct: config.umbralVariacionPct ?? null,
      totalFilas: resultado.length,
      porEstado,
      // El código de barras ya no sugiere: machea. Lo que queda como sugerencia
      // es el parecido de nombre, que nunca vincula solo.
      sugerenciasCodigoBarras: resultado.filter(
        (r) => r.sugerencia?.motivo === MOTIVO_CONCILIACION.SUGERENCIA_CODIGO_BARRAS
      ).length,
      sugerenciasNombre: resultado.filter(
        (r) => r.sugerencia?.motivo === MOTIVO_CONCILIACION.SUGERENCIA_NOMBRE
      ).length,
      macheadasPorCodigoBarra: resultado.filter(
        (r) => r.tipoCoincidencia === TIPO_COINCIDENCIA.CODIGO_BARRA
      ).length,
      variacionAlta: resultado.filter((r) => r.variacionAlta).length,
      seleccionables: resultado.filter((r) => r.seleccionable).length,
      seleccionadas: resultado.filter((r) => r.seleccionadaPorDefecto).length,
      faltantes: faltantes.length,
      codigosProveedorActivos: indice.exacto.size,
      codigosProveedorInactivos: indice.inactivos.size,
    },
  };
}

export { ESTADO_LINEA, MOTIVO_BLOQUEO, aCentavos, desdeCentavos, mismoCosto };
