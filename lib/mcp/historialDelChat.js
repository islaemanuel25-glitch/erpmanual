// lib/mcp/historialDelChat.js
//
// LO QUE `consultar_historial_producto` LE DEVUELVE AL CHAT, sin nada de
// servidor: junta las respuestas de `/api/productos/historial` de cada
// ubicación, filtra, pagina, suma los totales y dice si el stock cierra.

import { filtrar, ordenar, paginar, textoDelCuadre, totales, unirEventos } from "../productos/historial/lineaDeTiempo.js";
import { textoDeRecorte } from "./recorte.js";

/** Cuántos candidatos se muestran cuando el texto coincide con varios productos. */
export const MAX_CANDIDATOS = 10;

/**
 * El producto que el chat nombró, entre los que encontró el buscador del POS.
 * Un código de barras exacto o un nombre exacto deciden; si queda uno solo,
 * ése; si no, los candidatos (en el texto del error, que es lo único que el
 * chat ve de un error).
 */
export function productoDeLaBusqueda(items, texto, { coincidencias = items.length } = {}) {
  const t = String(texto ?? "").trim();
  const porCodigo = items.filter((i) => i.codigoBarra && String(i.codigoBarra).trim() === t);
  if (porCodigo.length === 1) return { productoId: porCodigo[0].productoBaseId };
  const porNombre = items.filter((i) => String(i.nombre ?? "").trim().toLowerCase() === t.toLowerCase());
  if (porNombre.length === 1) return { productoId: porNombre[0].productoBaseId };
  if (items.length === 1) return { productoId: items[0].productoBaseId };
  if (!items.length) return { status: 404, error: `No encontré ningún producto con "${t}".` };
  const candidatos = items.slice(0, MAX_CANDIDATOS).map((i) => ({ productoId: i.productoBaseId, nombre: i.nombre, codigoBarra: i.codigoBarra ?? null }));
  const lista = candidatos.map((c) => `${c.nombre} (productoId ${c.productoId}${c.codigoBarra ? `, código ${c.codigoBarra}` : ""})`).join("; ");
  // Los candidatos son los más parecidos: si coincidían más, se dice cuántos quedaron afuera (2026-12-10).
  const recorte = textoDeRecorte(Math.max(Number(coincidencias) || 0, items.length), candidatos.length, { que: "productos" });
  return { status: 409, error: `"${t}" coincide con varios productos. Elegí uno por productoId. Candidatos: ${lista}.${recorte}`, candidatos };
}

/**
 * La respuesta del chat, desde las respuestas de cada ubicación.
 *
 * El cuadre se informa solo SIN filtro de fecha: con un rango, la suma de los
 * movimientos del rango no tiene por qué dar el stock de hoy. El filtro de tipos
 * no lo cambia: el cuadre es siempre sobre la línea de tiempo entera.
 */
export function historialParaElChat(respuestas, { desde = null, hasta = null, tipos = null, localId = null, pagina = 1, tamanioPagina } = {}) {
  const eventos = ordenar(unirEventos(respuestas.map((r) => r.eventos ?? [])));
  const filtrados = filtrar(eventos, { desde, hasta, categorias: tipos, localId });
  const conFecha = Boolean(desde || hasta);
  const ubicaciones = respuestas.map((r) => {
    const c = r.cuadre;
    const u = { ...c, ubicacion: r.ubicacion?.nombre ?? null, texto: textoDelCuadre(c, r.ubicacion?.nombre) };
    // Con productos absorbidos (unificación), cada uno cierra contra su propio
    // stock y todos juntos contra la suma: así se ve que pasar el stock de uno
    // al otro no inventó ni perdió unidades.
    if (r.cuadreConAbsorbidos) u.conAbsorbidos = r.cuadreConAbsorbidos;
    return u;
  });
  const cierraUbicacion = (u) => u.cierra && !u.cortesEnElLibro.length && (u.conAbsorbidos ? u.conAbsorbidos.cierra : true);
  const cuadre = conFecha
    ? { aplica: false, motivo: "Con filtro de fecha la suma de los movimientos no se compara con el stock de hoy. Para el cuadre, pedilo sin desde ni hasta." }
    : { aplica: true, cierra: ubicaciones.every(cierraUbicacion), ubicaciones };
  // A quiénes absorbió, una vez aunque se haya mirado en varias ubicaciones.
  const absorbidos = new Map();
  for (const r of respuestas) for (const a of r.absorbidos ?? []) if (!absorbidos.has(a.productoId)) absorbidos.set(a.productoId, { productoId: a.productoId, nombre: a.nombre, operacion: a.operacion, unificadoEn: a.unificadoEn });
  const pag = paginar(filtrados, { pagina, tamanio: tamanioPagina });
  return {
    ok: true,
    producto: respuestas[0]?.producto ?? null,
    filtros: { desde, hasta, tipos: tipos ?? null, localId },
    stockActual: respuestas.map((r) => r.stockActual),
    absorbidos: [...absorbidos.values()],
    cuadre,
    totales: totales(filtrados),
    pagina: pag.pagina,
    tamanioPagina: pag.tamanioPagina,
    totalPaginas: pag.totalPaginas,
    total: pag.total,
    eventos: pag.eventos,
  };
}
