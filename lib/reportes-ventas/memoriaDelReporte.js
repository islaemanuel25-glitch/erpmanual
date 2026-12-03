// ── LO QUE REPORTES DE VENTAS RECUERDA AL ABRIR UNA VENTA (2026-12-03) ───────
//
// Al tocar «Ver venta» la pantalla se va (es otra página) y al volver se monta
// de cero. Antes volvía a pedir el reporte entero —resumen, desglose,
// productos con el Libro de Costos y la lista— aunque nada hubiera cambiado,
// y Emanuel lo notaba lento. Ahora, al salir, se guarda lo que había en
// pantalla; al volver con LOS MISMOS FILTROS se muestra eso, sin pedir nada.
//
// Tres cosas, en el `sessionStorage` (por pestaña del navegador, se borra al
// cerrarla):
//
//   - LA MEMORIA: los datos de la pantalla, atados a los filtros que los
//     decidieron y con la hora en que se guardaron. Vence a los
//     `VIGENCIA_MEMORIA_MS`: pasado ese tiempo se vuelve a pedir, porque en un
//     local abierto entran ventas. Se usa UNA vez: la pantalla la borra al
//     volver, y la próxima «Ver venta» guarda la nueva.
//   - LA VENTA VISITADA: cuál se abrió, para marcarla en la lista. Atada a los
//     filtros sin la página: pasar de página no la desmarca, cambiar de
//     período o de forma de pago sí.
//   - LA VENTA MODIFICADA: la deja el detalle cuando una corrección o una
//     anulación salió bien. Es lo único que hace que la vuelta pida otra vez,
//     y lo pide en segundo plano, sin vaciar la pantalla.
//
// Nada de esto puede romper la pantalla: si el navegador no deja guardar
// (modo privado, cuota llena) o lo guardado no se entiende, se comporta como
// si no hubiera memoria y pide como antes.

export const VIGENCIA_MEMORIA_MS = 5 * 60 * 1000;

export const CLAVE_MEMORIA = "reportes-ventas:memoria";
export const CLAVE_VISITADA = "reportes-ventas:visitada";
export const CLAVE_MODIFICADA = "reportes-ventas:venta-modificada";

function almacen(storage) {
  if (storage) return storage;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function leer(clave, storage) {
  try {
    const raw = almacen(storage)?.getItem(clave);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function escribir(clave, valor, storage) {
  try {
    almacen(storage)?.setItem(clave, JSON.stringify(valor));
  } catch {
    // Cuota llena o almacenamiento bloqueado: sin memoria, se pide como antes.
  }
}

function borrar(clave, storage) {
  try {
    almacen(storage)?.removeItem(clave);
  } catch {}
}

// Los filtros que deciden QUÉ datos hay en pantalla, normalizados: lo que la
// URL no trae y lo que la pantalla tiene en null tienen que dar lo mismo.
export function filtrosDeLaMemoria({ fechaDesde, fechaHasta, localId, formaPago, formaLista, pagina } = {}) {
  return {
    fechaDesde: fechaDesde || null,
    fechaHasta: fechaHasta || null,
    localId: localId == null || localId === "" ? null : Number(localId),
    formaPago: formaPago || null,
    formaLista: formaLista || null,
    pagina: Number(pagina) || 1,
  };
}

const CLAVES_SIN_PAGINA = ["fechaDesde", "fechaHasta", "localId", "formaPago", "formaLista"];

export function mismosFiltros(a, b, { conPagina = true } = {}) {
  if (!a || !b) return false;
  const x = filtrosDeLaMemoria(a);
  const y = filtrosDeLaMemoria(b);
  const claves = conPagina ? [...CLAVES_SIN_PAGINA, "pagina"] : CLAVES_SIN_PAGINA;
  return claves.every((k) => x[k] === y[k]);
}

// ── La memoria ──────────────────────────────────────────────────────────────

export function guardarMemoria({ filtros, datos, ahora = Date.now() }, storage) {
  escribir(CLAVE_MEMORIA, { filtros: filtrosDeLaMemoria(filtros), guardadoEn: ahora, datos }, storage);
}

// Los datos guardados, si son de estos filtros y no vencieron; si no, null.
// No borra nada: leer tiene que poder repetirse (React llama dos veces a los
// inicializadores en desarrollo).
export function leerMemoria(filtros, { ahora = Date.now() } = {}, storage) {
  const m = leer(CLAVE_MEMORIA, storage);
  if (!m || typeof m !== "object" || !m.datos) return null;
  const edad = ahora - Number(m.guardadoEn);
  if (!Number.isFinite(edad) || edad < 0 || edad >= VIGENCIA_MEMORIA_MS) return null;
  if (!mismosFiltros(m.filtros, filtros)) return null;
  return m.datos;
}

export function olvidarMemoria(storage) {
  borrar(CLAVE_MEMORIA, storage);
}

// ── La venta visitada ───────────────────────────────────────────────────────

export function guardarVisitada({ ventaId, filtros }, storage) {
  escribir(CLAVE_VISITADA, { ventaId, filtros: filtrosDeLaMemoria(filtros) }, storage);
}

export function leerVisitada(filtros, storage) {
  const v = leer(CLAVE_VISITADA, storage);
  if (!v || v.ventaId == null) return null;
  if (!mismosFiltros(v.filtros, filtros, { conPagina: false })) return null;
  return v.ventaId;
}

export function olvidarVisitada(storage) {
  borrar(CLAVE_VISITADA, storage);
}

// ── La venta modificada ─────────────────────────────────────────────────────

export function marcarVentaModificada(ventaId, storage) {
  escribir(CLAVE_MODIFICADA, { ventaId }, storage);
}

export function leerVentaModificada(storage) {
  const v = leer(CLAVE_MODIFICADA, storage);
  return v && v.ventaId != null ? v.ventaId : null;
}

export function olvidarVentaModificada(storage) {
  borrar(CLAVE_MODIFICADA, storage);
}
