// lib/layout/paginasEspeciales.js
//
// LAS PÁGINAS QUE SE APARTAN DEL KIT A PROPÓSITO, CON SU MOTIVO.
//
// Plan "un único sistema de componentes en el celular" (relevamiento en
// docs/roadmap/kit-celular-relevamiento.md, 2026-12-02): toda pantalla se arma
// con las piezas del kit, y la que se diferencia lo dice ACÁ, con su motivo en
// palabras. Los motivos son decisiones de Emanuel del 2026-12-02; el de Elegir
// local es el que ya estaba escrito en `app/modulos/layout.jsx`.
//
// ── QUÉ HACE ESTA LISTA, Y QUÉ NO ─────────────────────────────────────────
//
// La lee `scripts/paginasEspeciales.test.mjs`: una pantalla de `app/modulos`
// (su página y `components/<módulo>/`) que NO figura acá no puede SUMAR deuda
// visual contra la línea de base del trinquete. La deuda que ya existe no pone
// rojo; lo que frena es lo nuevo. `archivos` dice qué archivos quedan fuera de
// esa regla: una entrada con `archivos` vacío se registra porque se aparta en
// otra cosa —por ejemplo, tener una pantalla para celular y otra para
// computadora—, no porque pueda sumar deuda.
//
// Es un dato: el motivo no vive en un comentario suelto en la página.

/**
 * @typedef {object} PaginaEspecial
 * @property {string}   pagina   el `page.jsx`, desde la raíz del repo
 * @property {string}   seAparta en qué se diferencia, como se ve en la pantalla
 * @property {string}   motivo   por qué, en palabras
 * @property {RegExp[]} archivos los que pueden sumar deuda visual sin poner rojo
 */

/** @type {readonly PaginaEspecial[]} */
export const PAGINAS_ESPECIALES = Object.freeze([
  {
    pagina: "app/modulos/pos-ventas/page.jsx",
    seAparta: "colores, tamaños y ventanitas propias del POS, distintas del resto del ERP",
    motivo: "se usa todo el día en la caja; tocarlo arriesga las ventas; se migra aparte, más adelante",
    archivos: [/^app\/modulos\/pos-ventas\//, /^components\/pos-ventas\//],
  },
  {
    pagina: "app/modulos/configuracion/ticket/page.jsx",
    seAparta: "la vista previa del ticket es un papel blanco con letra negra que no sigue el tema",
    motivo: "es papel: se imprime en blanco, no sigue el tema",
    archivos: [/^app\/modulos\/configuracion\/ticket\/page\.jsx$/],
  },
  {
    pagina: "app/login/page.jsx",
    seAparta: "tarjeta sola en el centro, sin el menú ni el encabezado del ERP",
    motivo: "se ven antes de entrar al ERP: no tienen el menú",
    archivos: [],
  },
  {
    pagina: "app/bloqueo-operador/page.jsx",
    seAparta: "tarjeta del PIN sola en el centro, sin el menú ni el encabezado del ERP",
    motivo: "se ven antes de entrar al ERP: no tienen el menú",
    archivos: [],
  },
  {
    pagina: "app/inicio/page.jsx",
    seAparta: "tarjetas para elegir local o depósito, sin el menú ni el encabezado del ERP",
    motivo: "está fuera de /modulos, así que no reentra al layout del ERP (evita loops)",
    archivos: [],
  },
  {
    pagina: "app/modulos/compras-proveedor/pendientes/page.jsx",
    seAparta: "una pantalla para el celular y otra para la computadora",
    motivo:
      "es el molde de Recibir mercadería en los dos anchos: en el celular las tarjetas por día y " +
      "en la computadora la misma bandeja, con una tabla. Los datos se piden una vez y se monta " +
      "una sola versión, la del ancho real",
    archivos: [],
  },
]);

/**
 * ¿Esta ruta es de una pantalla de `app/modulos`? Lo es la página misma y lo son
 * los archivos de `components/<módulo>/` cuando existe `app/modulos/<módulo>`:
 * es la misma regla de pantalla que usa el contador (`pantallaDe`).
 *
 * @param {string} ruta
 * @param {Set<string>} modulos los nombres de `app/modulos/*`
 */
export function esDePantallaDeModulos(ruta, modulos) {
  if (/^app\/modulos\//.test(ruta)) return true;
  const m = ruta.match(/^components\/([^/]+)\//);
  return Boolean(m && modulos.has(m[1]));
}

/**
 * LAS ALTAS QUE FRENAN: las de una pantalla de `app/modulos` que no está
 * exceptuada en la lista. Pura: recibe las altas que ya calculó el trinquete.
 *
 * @param {object} args
 * @param {Array<{archivo:string}>} args.altas    de `altasContraBase`
 * @param {Set<string>}             args.modulos  los nombres de `app/modulos/*`
 * @param {readonly PaginaEspecial[]} [args.especiales]
 */
export function altasQueFrenan({ altas = [], modulos, especiales = PAGINAS_ESPECIALES } = {}) {
  const exentos = especiales.flatMap((p) => p.archivos);
  return altas.filter(
    (a) => esDePantallaDeModulos(a.archivo, modulos) && !exentos.some((re) => re.test(a.archivo))
  );
}
