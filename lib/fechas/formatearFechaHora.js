// LA HORA SE MUESTRA EN UN SOLO LUGAR, Y SIEMPRE IGUAL.
//
// ── LOS DOS PROBLEMAS QUE RESUELVE, QUE SON DISTINTOS ────────────────────────
//
// 1) LA ZONA. Todo el stack corre en UTC —PostgreSQL en `Etc/UTC`, el contenedor
//    sin `TZ`, el host en UTC— y las columnas son `timestamp without time zone`.
//    Argentina es UTC−3, así que TODO lo guardado está tres horas adelante de la
//    hora local. Un `toLocaleString` sin `timeZone` usa la zona DEL DISPOSITIVO:
//    en una Sunmi configurada en Argentina sale bien y en una que quedó en UTC
//    sale tres horas de más, sin que nada avise.
//
//    Medido con la venta 7726 —guardada 14:16:40, que en Argentina son las
//    11:16—: el detalle de la venta mostraba 11:16 y el ticket, con el
//    dispositivo en UTC, mostraba 14:16. La misma venta, dos horas distintas.
//
// 2) EL FORMATO DE 12 HORAS. Sin `hour12: false` el ICU devuelve "11:16 a. m."
//    para es-AR. Eso ya estaba detectado en el proyecto —`PanelesCierre.jsx` lo
//    dice textual: *"`hour12: false` es explícito y no un detalle de estilo"*— y
//    arreglado en cinco lugares, pero 41 de los 46 archivos que muestran hora no
//    lo tenían.
//
//    Y hay un caso peor que el sufijo, medido en el ticket PDF: un
//    `toLocaleString("es-AR")` SIN opciones devuelve **"02:16:40"** para las
//    14:16. No dice "p. m." ni nada: son las dos y cuarto, y no se distinguen de
//    las dos de la mañana. Eso está impreso en el único papel que sale de la
//    empresa.
//
// ── POR QUÉ UN HELPER Y NO UNA REGLA ESCRITA ────────────────────────────────
//
// Porque una regla escrita se cumple hasta que alguien escribe la línea 73. Con
// el helper hay UN lugar donde vive la zona y el formato de 24 horas, y un
// candado —`horaUnica.test.mjs`— que cuenta los archivos que todavía formatean
// por su cuenta y no deja que ese número suba.

export const TZ_AR = "America/Argentina/Cordoba";

// Las tres opciones que NO se negocian y por eso viven acá y no en cada llamada.
//
// `hourCycle: "h23"` y no `hour12: false`. Las dos piden 24 horas, pero con
// `hour12: false` el ICU de Node 20 —el de la imagen de producción
// (`node:20-alpine`) y el del CI— elige el ciclo h24 y escribe la medianoche
// como "24:06". Medido el 2026-10-12: Node 20.20 da "24:06" con `hour12: false`
// y "00:06" con `hourCycle: "h23"`; Node 22 da "00:06" con las dos, y por eso no
// se veía en la máquina de desarrollo. Es la misma opción que ya usa
// `rangoArgentina.js` para el mismo motivo.
const BASE = { timeZone: TZ_AR, hourCycle: "h23" };

function aFecha(valor) {
  if (valor === null || valor === undefined || valor === "") return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * "19/08/2026 11:16" — lo que se muestra en casi todas las pantallas.
 *
 * El separador es un espacio y no una coma: `Intl` mete ", " entre fecha y hora
 * y en una tarjeta angosta eso empuja el renglón. Se arma con `formatToParts`
 * para no depender de cómo el ICU decida unirlas.
 */
export function fechaHoraAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  return `${fechaAR(d)} ${horaAR(d)}`;
}

/** "19/08/2026 11:16:40" — para el ticket y la auditoría, donde el segundo importa. */
export function fechaHoraSegundosAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  return `${fechaAR(d)} ${horaAR(d, { segundos: true })}`;
}

/** "19/08/2026" */
export function fechaAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  return new Intl.DateTimeFormat("es-AR", {
    ...BASE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

/**
 * "lunes 21 de septiembre" — la fecha como se dice en voz alta.
 *
 * Existe porque hay pantallas donde la fecha NO es un dato de tabla sino una
 * frase: "Termina el lunes 21 de septiembre". Ahí "21/09/2026" obliga a
 * traducir mentalmente y además no dice qué día de la semana cae, que es lo
 * único que la persona necesita para decidir si le sirve.
 *
 * SIN AÑO a propósito. Estas frases hablan siempre de los próximos días, y el
 * año en una oferta que dura una semana es ruido. Si algún día hace falta una
 * variante con año, va acá al lado y no como una opción: son dos frases
 * distintas y una opción booleana las dejaría a las dos a medio explicar.
 *
 * Va en este archivo y no en la pantalla por lo mismo que todo lo de acá: el
 * nombre del día se desplaza con la zona. Una oferta que termina a las 22:00 en
 * Argentina cae al día siguiente en UTC, así que sin `timeZone` la frase
 * diría el día equivocado justo en los vencimientos de la noche.
 */
export function fechaLargaAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  const partes = new Intl.DateTimeFormat("es-AR", {
    ...BASE,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).formatToParts(d);
  const g = (t) => partes.find((x) => x.type === t)?.value ?? "";
  return `${g("weekday")} ${g("day")} de ${g("month")}`;
}

/**
 * "mié 2 de dic" — la versión abreviada de `fechaLargaAR`, para un renglón de
 * celular donde la fecha va al lado de la hora (la tarjeta de cada venta en
 * Reportes de ventas, 2026-12-02). Mismo motivo que la larga para vivir acá: el
 * día se desplaza con la zona.
 */
export function fechaCortaAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  const partes = new Intl.DateTimeFormat("es-AR", {
    ...BASE,
    weekday: "short",
    day: "numeric",
    month: "short",
  }).formatToParts(d);
  const g = (t) => (partes.find((x) => x.type === t)?.value ?? "").replace(/\.$/, "");
  return `${g("weekday")} ${g("day")} de ${g("month")}`;
}

/**
 * "lunes 21" — la versión corta, para cuando el mes ya se dijo o no hace falta.
 */
export function diaYNumeroAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  const partes = new Intl.DateTimeFormat("es-AR", {
    ...BASE,
    weekday: "long",
    day: "numeric",
  }).formatToParts(d);
  const g = (t) => partes.find((x) => x.type === t)?.value ?? "";
  return `${g("weekday")} ${g("day")}`;
}

/**
 * "miércoles" — el día de la semana.
 *
 * Está acá y no como un `toLocaleDateString` suelto porque el día TAMBIÉN se
 * desplaza con la zona: una venta de las 22:00 en Argentina es del día siguiente
 * en UTC, así que sin la zona el nombre del día sale cambiado justo en las ventas
 * de la noche, que son las que más se miran al cerrar el turno.
 */
export function diaSemanaAR(valor, { vacio = "" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  return new Intl.DateTimeFormat("es-AR", { ...BASE, weekday: "long" }).format(d);
}

/**
 * "04/09" — día y mes, sin año.
 *
 * Es lo que necesita una vigencia corta ("04/09 → 11/09"), donde el año ocupa
 * lugar y no agrega nada: las dos puntas son del mismo año y se están mirando
 * juntas. Vive acá y no en el módulo que lo necesitaba porque una fecha
 * formateada a mano en otro archivo es una fecha sin zona horaria, y el
 * contenedor corre en UTC: una oferta que termina el 11 a las 23:00 argentinas
 * se mostraría terminando el 12.
 *
 * EL LOCALE ES `en-CA` Y NO `es-AR`, Y NO ES UN DESCUIDO. Con un pedido parcial
 * —día y mes, sin año— gana el patrón del locale y `es-AR` devuelve "4/9" y
 * "11/9", sin el relleno que se le pidió. `en-CA` lo respeta. Se comprobó
 * corriéndolo con TZ=UTC, que es como corre el contenedor, no leyéndolo: la
 * primera versión de esta función pedía `es-AR` y daba "4/9".
 *
 * La ZONA sigue siendo la argentina: el locale decide cómo se escriben los
 * números, `timeZone` decide qué día es. Son dos cosas distintas y solo la
 * segunda cambia la fecha.
 */
export function diaMesAR(valor, { vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  const partes = new Intl.DateTimeFormat("en-CA", {
    ...BASE,
    day: "2-digit",
    month: "2-digit",
  }).formatToParts(d);
  const g = (t) => partes.find((x) => x.type === t)?.value ?? "";
  return `${g("day")}/${g("month")}`;
}

/**
 * "2026-09-04T08:30" — el valor de un `<input type="datetime-local">`, EN HORA
 * ARGENTINA.
 *
 * No es un formato de pantalla y por eso no se parece a los de arriba: es el
 * único que el navegador acepta en ese input. `toISOString().slice(0,16)` sería
 * lo obvio y está mal — devuelve UTC, así que abrir una oferta que empieza a las
 * 08:00 mostraría las 11:00, y guardarla sin tocar nada la correría tres horas.
 *
 * Mismo locale `en-CA` que `diaMesAR` y por el mismo motivo: es el que respeta
 * el relleno a dos dígitos que se le pide.
 *
 * Devuelve cadena VACÍA y no "—" cuando no hay fecha: esto alimenta un input, y
 * un guion largo ahí no es un valor válido.
 */
export function paraInputDateTimeLocalAR(valor) {
  const d = aFecha(valor);
  if (!d) return "";
  const partes = new Intl.DateTimeFormat("en-CA", {
    ...BASE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(d);
  const g = (t) => partes.find((x) => x.type === t)?.value ?? "";
  // Algunos entornos devuelven "24" para la medianoche; el input espera "00".
  const hora = g("hour") === "24" ? "00" : g("hour");
  return `${g("year")}-${g("month")}-${g("day")}T${hora}:${g("minute")}`;
}

/** "11:16" o "11:16:40". SIEMPRE en 24 horas y SIEMPRE en hora de Argentina. */
export function horaAR(valor, { segundos = false, vacio = "—" } = {}) {
  const d = aFecha(valor);
  if (!d) return vacio;
  return (segundos ? FORMATO_HORA_CON_SEGUNDOS : FORMATO_HORA).format(d);
}
// Construidos una vez (AUD-53, 2026-12-20): las anomalías piden la hora de
// miles de instantes por llamada y armar el formateador cada vez costaba más
// que formatear. Mismas opciones que antes.
const FORMATO_HORA = new Intl.DateTimeFormat("es-AR", { ...BASE, hour: "2-digit", minute: "2-digit" });
const FORMATO_HORA_CON_SEGUNDOS = new Intl.DateTimeFormat("es-AR", { ...BASE, hour: "2-digit", minute: "2-digit", second: "2-digit" });
