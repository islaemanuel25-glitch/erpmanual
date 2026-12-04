// lib/reportes-ventas/franjaHoraria.js
//
// FILTRAR VENTAS POR HORARIO Y POR OPERARIO.
//
// Dos filtros OPCIONALES de los reportes de ventas (`listado` y `general`), que
// pidió el MCP: "las ventas de 14 a 18 de la semana" y "las de Juan". Sin ellos
// las rutas contestan exactamente lo mismo que antes — la condición que arman
// es `null` y no se agrega nada al `where`.
//
// ── LA FRANJA ES DE CADA DÍA, EN HORA DE ARGENTINA ─────────────────────────
//
// "De 14 a 18 entre el lunes y el viernes" no es un rango de fechas, son cinco
// rangos: uno por día. Se arma un `OR` de rangos, con la misma zona fija que
// `getRangoArgentina` (UTC-3, sin horario de verano). Una franja que cruza la
// medianoche —de 22 a 02— empieza un día y termina al siguiente.
//
// `horaHasta` es EXCLUSIVA: de 14:00 a 18:00 incluye 17:59:59 y no 18:00. Así
// dos franjas pegadas (14–18 y 18–22) no cuentan dos veces la misma venta.
//
// Puro: devuelve condiciones de Prisma, no consulta nada.

const MINUTOS_DEL_DIA = 24 * 60;
const DESFASE_ARGENTINA_HORAS = 3;
/** Más días que esto no se parten en rangos: es una consulta de un año. */
export const MAX_DIAS_CON_FRANJA = 400;

/** "HH:MM" → minutos desde las 00:00; "24:00" vale como fin del día. */
export function minutosDeHora(texto) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(texto ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 24 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

/** El instante UTC de un día "AAAA-MM-DD" a tantos minutos, hora de Argentina. */
function instante(dia, minutos) {
  const [y, mo, d] = dia.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, DESFASE_ARGENTINA_HORAS, 0, 0, 0) + minutos * 60_000);
}

function diasEntre(desde, hasta) {
  const dias = [];
  const fin = Date.UTC(...hasta.split("-").map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  let t = Date.UTC(...desde.split("-").map((n, i) => (i === 1 ? Number(n) - 1 : Number(n))));
  while (t <= fin && dias.length <= MAX_DIAS_CON_FRANJA) {
    dias.push(new Date(t).toISOString().slice(0, 10));
    t += 86_400_000;
  }
  return dias;
}

/**
 * La condición de la franja horaria para el `where` de Venta.
 * @returns {{ ok:true, condicion: object|null } | { ok:false, error:string }}
 */
export function condicionDeFranja({ fechaDesde, fechaHasta, horaDesde, horaHasta } = {}) {
  const hayDesde = horaDesde !== null && horaDesde !== undefined && horaDesde !== "";
  const hayHasta = horaHasta !== null && horaHasta !== undefined && horaHasta !== "";
  if (!hayDesde && !hayHasta) return { ok: true, condicion: null };
  const desde = hayDesde ? minutosDeHora(horaDesde) : 0;
  const hasta = hayHasta ? minutosDeHora(horaHasta) : MINUTOS_DEL_DIA;
  if (desde === null || hasta === null || desde === MINUTOS_DEL_DIA) {
    return { ok: false, error: "Hora inválida: usá HH:MM (por ejemplo 14:00)." };
  }
  if (desde === hasta) return { ok: false, error: "La hora desde y la hora hasta no pueden ser iguales." };
  const fd = String(fechaDesde ?? "").slice(0, 10);
  const fh = String(fechaHasta ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fd) || !/^\d{4}-\d{2}-\d{2}$/.test(fh)) {
    return { ok: false, error: "La franja horaria necesita fechaDesde y fechaHasta." };
  }
  const dias = diasEntre(fd, fh);
  if (dias.length > MAX_DIAS_CON_FRANJA) {
    return { ok: false, error: `Con franja horaria el rango puede tener hasta ${MAX_DIAS_CON_FRANJA} días.` };
  }
  // Cruza la medianoche: termina al día siguiente.
  const cruza = hasta < desde;
  const rangos = dias.map((dia) => ({
    fecha: { gte: instante(dia, desde), lt: instante(dia, cruza ? hasta + MINUTOS_DEL_DIA : hasta) },
  }));
  return { ok: true, condicion: { OR: rangos } };
}

/**
 * La condición de operario: el `operadorId` del POS que hizo la venta.
 * @returns {{ ok:true, condicion: object|null } | { ok:false, error:string }}
 */
export function condicionDeOperario(operadorId) {
  if (operadorId === null || operadorId === undefined || operadorId === "") return { ok: true, condicion: null };
  const id = Number(operadorId);
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "operadorId inválido." };
  return { ok: true, condicion: { operadorId: id } };
}

/**
 * Las dos condiciones juntas, leídas de los parámetros de la URL, listas para
 * agregarse con `AND`. `null` cuando no se pidió ningún filtro: la ruta no
 * agrega nada y contesta como siempre.
 * @returns {{ ok:true, condiciones: object[]|null } | { ok:false, error:string }}
 */
export function filtrosDeFranjaYOperario(searchParams, { fechaDesde, fechaHasta }) {
  const franja = condicionDeFranja({
    fechaDesde,
    fechaHasta,
    horaDesde: searchParams.get("horaDesde"),
    horaHasta: searchParams.get("horaHasta"),
  });
  if (!franja.ok) return franja;
  const operario = condicionDeOperario(searchParams.get("operadorId"));
  if (!operario.ok) return operario;
  const condiciones = [franja.condicion, operario.condicion].filter(Boolean);
  return { ok: true, condiciones: condiciones.length ? condiciones : null };
}
