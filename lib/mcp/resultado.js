// lib/mcp/resultado.js
//
// DE LA RESPUESTA DE UNA RUTA DEL ERP A LA RESPUESTA DE UNA HERRAMIENTA.
//
// Puro. Tres cosas: decir el error con palabras que el modelo pueda repetirle
// al usuario, recortar lo que no entra en una conversación, y resumir los
// argumentos para el registro de llamadas.

/** Elementos por lista que viajan al chat. */
export const MAX_ELEMENTOS = 50;
/** Largo máximo de un texto suelto adentro de la respuesta. */
export const MAX_TEXTO = 2000;

/**
 * Recorta las listas y los textos largos de una respuesta, y lo dice: el chat
 * tiene que saber que hay más y que se pide con `pagina` o con filtros.
 *
 * `maxElementos`: el tope de las listas, si la herramienta declara otro. La que
 * baja el catálogo de un proveedor pagina de a 200 a propósito —es para
 * compararlo afuera, no para leerlo en la conversación— y con el tope de 50 la
 * página llegaba recortada.
 * @returns {{ datos, recortado:boolean }}
 */
export function acotar(valor, { maxElementos = MAX_ELEMENTOS } = {}) {
  let recortado = false;
  // Cuántos elementos quedaron afuera, y de cuántas listas: el aviso los dice
  // (2026-12-10). "Se recortaron" sin el número no le dice al chat si le falta
  // uno o mil.
  let afuera = 0;
  let listas = 0;
  const visitar = (v, profundidad) => {
    if (profundidad > 12) return v;
    if (Array.isArray(v)) {
      if (v.length > maxElementos) {
        recortado = true;
        afuera += v.length - maxElementos;
        listas += 1;
      }
      return v.slice(0, maxElementos).map((x) => visitar(x, profundidad + 1));
    }
    if (typeof v === "string" && v.length > MAX_TEXTO) {
      recortado = true;
      return `${v.slice(0, MAX_TEXTO)}…`;
    }
    if (v && typeof v === "object") {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = visitar(x, profundidad + 1);
      return out;
    }
    return v;
  };
  const datos = visitar(valor, 0);
  return { datos, recortado, ...(afuera ? { afuera, listas } : {}) };
}

/** El aviso de un recorte: cuántos elementos quedaron afuera y de cuántas listas. */
export function avisoDeRecorte({ afuera = 0, listas = 0 }, maxElementos) {
  const deListas = afuera
    ? `${listas === 1 ? "una lista se recortó" : `${listas} listas se recortaron`} a ${maxElementos} elementos y quedaron afuera ${afuera} elemento(s) que no se ven`
    : "no se recortó ninguna lista";
  return `Aviso: ${deListas}; los textos se recortan a ${MAX_TEXTO} caracteres. Pedí la página siguiente o usá filtros.`;
}

/** ¿La ruta contestó bien? 2xx y sin `ok: false`. */
export const respuestaOk = ({ status, datos }) => status >= 200 && status < 300 && datos?.ok !== false;

/**
 * El error, dicho para que el modelo se lo pueda explicar al usuario. El texto
 * de la ruta va siempre: es el que dice qué permiso falta o qué local no puede.
 */
export function mensajeDeError({ status, datos }, { aceptaLocal = false } = {}) {
  const deLaRuta = datos?.error ? String(datos.error) : "";
  if (status === 401) return "La cuenta del ERP conectada ya no es válida. Hay que volver a conectar el ERP.";
  if (status === 403) return `Sin permiso para esta consulta en el ERP. ${deLaRuta}`.trim();
  // El 409 de las rutas de consulta es "falta elegir dónde": algunas lo marcan
  // con `needsContexto` y otras solo con el texto. Las de escritura tienen
  // otros 409 —una factura ya cargada, una recepción ya confirmada— y ahí
  // pedir un local mandaría al modelo a buscar donde no está el problema.
  //
  // Y SOLO si la herramienta acepta `localId` (`aceptaLocal`). Hasta el
  // 2026-12-09 se le agregaba a cualquiera: ejecutar_chequeos_salud contestó
  // "no se sabe de qué empresa… (su ubicación…)" + "pasá localId", el chat lo
  // pasó y el esquema lo rechazó por `additionalProperties`. Pedir un
  // argumento que la herramienta no tiene es peor que no pedir nada. Lo
  // vigila lib/mcp/erroresPidenArgumentosDelEsquema.test.mjs.
  if (aceptaLocal && status === 409 && (datos?.needsContexto || /contexto|local|ubicaci/i.test(deLaRuta))) {
    return `${deLaRuta} Hace falta indicar el local: pasá localId (los ids salen de listar_ubicaciones).`.trim();
  }
  if (status === 404) return deLaRuta || "No encontrado.";
  return deLaRuta || `El ERP contestó con error ${status}.`;
}

/** La respuesta de la herramienta, en el formato del MCP. */
export function resultadoDeHerramienta(respuesta, { maxElementos = MAX_ELEMENTOS, aceptaLocal = false } = {}) {
  if (!respuestaOk(respuesta)) {
    return { isError: true, content: [{ type: "text", text: mensajeDeError(respuesta, { aceptaLocal }) }] };
  }
  const acotado = acotar(respuesta.datos, { maxElementos });
  const content = [{ type: "text", text: JSON.stringify(acotado.datos) }];
  if (acotado.recortado) content.push({ type: "text", text: avisoDeRecorte(acotado, maxElementos) });
  return { content };
}

/**
 * Los argumentos para el registro: solo los nombres conocidos de la
 * herramienta, números tal cual y textos recortados a 100.
 */
export function resumirArgumentos(args, nombresConocidos) {
  const out = {};
  for (const k of nombresConocidos) {
    const v = args?.[k];
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v.slice(0, 100) : typeof v === "number" || typeof v === "boolean" ? v : String(v).slice(0, 100);
  }
  return out;
}
