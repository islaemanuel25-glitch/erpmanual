// lib/compras-proveedor/comprobante/lector/cadena.js
//
// TITULAR Y RESPALDO, CON EL PASE EXPLÍCITO.
//
// ── POR QUÉ HAY DOS ────────────────────────────────────────────────────────
//
// Sale de la medición del 2026-08-11, no de una preferencia: Groq admite unas
// CUATRO IMÁGENES POR MINUTO —8000 tokens por minuto, 1805 por imagen—, así que
// un pedido con seis facturas se traba a mitad de camino. Gemini tiene mucho más
// margen. Con dos lectores, que uno se quede sin cuota deja de frenar la
// recepción.
//
// ── EL PASE ES EXPLÍCITO, NO "PROBAR CON TODOS" ────────────────────────────
//
// Solo se pasa al respaldo por CUOTA_AGOTADA o SERVICIO_CAIDO: los dos casos en
// que el titular no pudo INTENTAR. Y solo por esos.
//
// Lo que deliberadamente NO dispara el pase:
//
//   · RESPUESTA_ILEGIBLE — el titular contestó, pero mal. Eso es calidad de
//     lectura, no disponibilidad. Reintentar con otro convertiría "el modelo se
//     equivocó" en "probemos hasta que alguno diga algo", y el que dijera algo
//     ganaría por insistencia y no por acertar. La puerta lo atajaría igual,
//     pero el rastro quedaría contando una historia falsa.
//   · ARCHIVO_NO_SOPORTADO — es una diferencia de capacidad, no una falla.
//   · NO_CONFIGURADO del titular — si nadie lo configuró, no falló: falta
//     configurarlo, y taparlo con el respaldo haría que el titular quedara sin
//     usar sin que nadie se entere.
//
// ── QUEDA REGISTRADO CUÁL LEYÓ ─────────────────────────────────────────────
//
// `modeloLectura` guarda el nombre del modelo, y los dos son inconfundibles
// —`gemini-2.5-flash` contra `qwen/qwen3.6-27b`—, así que no hace falta una
// columna nueva para saber quién leyó cada comprobante. La cadena además informa
// `usoRespaldo` y `porQuePaso`, para poder contar cuántas veces el titular se
// quedó sin cuota sin tener que deducirlo.

import { elegirLector, MOTIVO_LECTURA, lecturaSinRenglonesLeidos } from "./contrato.js";

// ⚠️ EL PARÁMETRO ES `archivos`, EN PLURAL, Y NO ES UN DETALLE.
//
// Este eslabón quedó en `archivo` singular cuando los lectores pasaron a
// recibir varias fotos, el 2026-08-11. La ruta mandaba `archivos`, los lectores
// esperaban `archivos`, y el del medio los tiraba: el lector recibía una lista
// vacía y devolvía ARCHIVO_NO_SOPORTADO.
//
// Lo peor no fue que fallara, sino CÓMO: ARCHIVO_NO_SOPORTADO es de los motivos
// que a propósito NO pasan al respaldo, porque es capacidad y no
// disponibilidad. Así que la regla del pase funcionó perfecto sobre un motivo
// falso, y el respaldo nunca se intentó. La lectura no anduvo NI UNA VEZ, y el
// síntoma señalaba a la pieza equivocada.
//
// El candado que había probaba la cadena con lectores de mentira que aceptaban
// cualquier cosa, así que no podía ver el desajuste. Ahora hay uno que ejerce
// ruta → cadena → lector con la firma real.

/**
 * ── EL PASE AL RESPALDO ESTÁ APAGADO POR DEFECTO DESDE EL 2026-08-27 ───────
 *
 * Pasar al respaldo es hacer UNA SEGUNDA CONSULTA, a otro modelo. Mientras la
 * cuota no importaba, era una red de contención barata. Con VEINTE consultas
 * por día es la mitad del presupuesto de una lectura gastada sin que nadie lo
 * pida — y el pase se dispara justamente cuando el titular se quedó sin cuota,
 * que es cuando menos conviene gastar.
 *
 * No se borró el mecanismo: está probado y el día que la cuota deje de ser el
 * problema alcanza con poner `IA_RESPALDO_AUTOMATICO=1`. Lo que cambió es el
 * default, que es lo que decide qué pasa cuando nadie configuró nada.
 */
export function respaldoAutomaticoHabilitado(env = process.env) {
  return String(env?.IA_RESPALDO_AUTOMATICO ?? "") === "1";
}

/** Los únicos motivos que pasan al respaldo. */
export const MOTIVOS_QUE_PASAN = Object.freeze([
  MOTIVO_LECTURA.CUOTA_AGOTADA,
  MOTIVO_LECTURA.SERVICIO_CAIDO,
  // Tardar más de la cuenta es no haber podido contestar, igual que estar
  // caído: el titular no dio ninguna lectura, buena ni mala.
  MOTIVO_LECTURA.TARDO_DEMASIADO,
]);

/**
 * LOS QUE PASAN AL RESPALDO EN LA ESCALADA AL MODELO GRANDE.
 *
 * Los mismos tres de Flash —no pudo intentar— y dos más, propios de que el
 * titular de la escalada sea un preview:
 *
 *   · MODELO_NO_EXISTE — un preview se da de baja con menos aviso que uno
 *     estable. Para Flash eso es configuración y no pasa; acá el respaldo
 *     existe justamente para ese día.
 *   · PEDIDO_RECHAZADO — el 400 con que el modelo dice que no acepta lo que se
 *     le mandó, que es el "formato no soportado" visto desde la API. Que el
 *     titular acepte fotos NO está medido (2026-10-09): la metadata no lo dice.
 *
 * Y sigue sin pasar la RESPUESTA ILEGIBLE —ni la cortada—: el titular
 * contestó, mal. Probar con otro hasta que alguno diga algo es lo que esta
 * cadena existe para no hacer.
 *
 * NO depende de `IA_RESPALDO_AUTOMATICO`: la escalada ya es la excepción, y el
 * pase acá lo decidió Emanuel el 2026-10-09.
 */
export const MOTIVOS_QUE_PASAN_EN_LA_ESCALADA = Object.freeze([
  ...MOTIVOS_QUE_PASAN,
  MOTIVO_LECTURA.MODELO_NO_EXISTE,
  MOTIVO_LECTURA.PEDIDO_RECHAZADO,
]);

export function correspondePasarAlRespaldo(motivo, motivos = MOTIVOS_QUE_PASAN) {
  return motivos.includes(motivo);
}

/**
 * Quiénes son el titular y el respaldo, según la configuración.
 *
 * Sin respaldo configurado la cadena tiene un solo eslabón y se comporta
 * exactamente como antes. No hay respaldo por defecto: elegir en silencio un
 * segundo proveedor sería mandarle datos a un servicio que nadie eligió.
 */
export function armarCadena({
  titular = process.env.COMPROBANTE_LECTOR,
  respaldo = process.env.COMPROBANTE_LECTOR_RESPALDO,
  env = process.env,
} = {}) {
  const t = elegirLector({ nombre: titular, env });
  const nombreRespaldo = String(respaldo ?? "").trim();

  // El respaldo se resuelve ahora, no cuando haga falta: si está mal
  // configurado, es mejor saberlo antes que descubrirlo justo cuando el titular
  // se cayó, que es el peor momento para enterarse.
  const r = nombreRespaldo ? elegirLector({ nombre: nombreRespaldo, env }) : null;

  return {
    titular: t,
    respaldo: r,
    // Que el mismo lector sea titular y respaldo no es un respaldo: si se quedó
    // sin cuota, se va a quedar sin cuota otra vez.
    respaldoInutil:
      !!r?.ok && !!t?.ok && r.lector.nombre === t.lector.nombre,
  };
}

/**
 * Lee con el titular y, si corresponde, con el respaldo.
 *
 * Devuelve SIEMPRE de dónde salió la lectura y por qué se pasó, aunque haya
 * salido del titular: sin eso, contar cuántas veces hubo que usar el respaldo
 * obligaría a deducirlo del nombre del modelo.
 */
export async function leerConCadena({ cadena, archivos, receta, proveedorNombre = null, env = process.env } = {}) {
  const { titular, respaldo, respaldoInutil } = cadena || {};

  if (!titular?.ok) {
    // El titular ni siquiera está disponible. NO se pasa al respaldo: no falló,
    // falta configurarlo, y taparlo lo dejaría sin usar en silencio.
    return {
      ok: false,
      motivo: titular?.motivo ?? MOTIVO_LECTURA.SIN_LECTOR,
      queHacer: titular?.queHacer ?? null,
      usoRespaldo: false,
      porQuePaso: null,
      // NO HUBO LLAMADA: falta configuración, no se gastó cuota.
      intentos: [],
    };
  }

  const primero = await titular.lector.leer({ archivos, receta, proveedorNombre });
  if (primero.ok && lecturaSinRenglonesLeidos(primero.lectura)) {
    return reintentarSinRenglones({ primero, titular, respaldo, respaldoInutil, archivos, receta, proveedorNombre });
  }
  if (primero.ok) {
    return {
      ...primero, usoRespaldo: false, porQuePaso: null, lector: titular.lector.nombre,
      intentos: [{ lector: titular.lector.nombre, ok: true, motivo: null, duracionMs: primero.duracionMs ?? null, tokens: primero.tokens ?? null, respuestaCruda: primero.respuestaCruda ?? null }],
    };
  }

  // El pase gasta una consulta más. Apagado por defecto: ver arriba.
  if (!respaldoAutomaticoHabilitado(env) || !correspondePasarAlRespaldo(primero.motivo)) {
    return {
      ...primero, usoRespaldo: false, porQuePaso: null, lector: titular.lector.nombre,
      intentos: [{
        lector: titular.lector.nombre, ok: false, motivo: primero.motivo, detalle: primero.detalle ?? null,
        duracionMs: primero.duracionMs ?? null, tokens: primero.tokens ?? null, respuestaCruda: primero.respuestaCruda ?? null,
      }],
    };
  }
  if (!respaldo?.ok || respaldoInutil) {
    // Hay motivo para pasar, pero no hay a quién. Se devuelve el fallo del
    // titular con su motivo: el respaldo ausente no cambia lo que pasó.
    return {
      ...primero,
      usoRespaldo: false,
      porQuePaso: null,
      lector: titular.lector.nombre,
      respaldoDisponible: false,
      intentos: [{
        lector: titular.lector.nombre, ok: false, motivo: primero.motivo, detalle: primero.detalle ?? null,
        duracionMs: primero.duracionMs ?? null, tokens: primero.tokens ?? null, respuestaCruda: primero.respuestaCruda ?? null,
      }],
    };
  }

  const segundo = await respaldo.lector.leer({ archivos, receta, proveedorNombre });
  return {
    ...segundo,
    usoRespaldo: true,
    // Se guarda POR QUÉ se pasó, no solo que se pasó: "el titular se quedó sin
    // cuota" y "el titular estaba caído" se arreglan distinto.
    porQuePaso: primero.motivo,
    lector: respaldo.lector.nombre,
    // LAS DOS LLAMADAS, y las dos gastaron cuota. La del titular gastó aunque
    // haya fallado: el 429 se cuenta igual que un acierto contra el tope diario,
    // y contar solo la que salió bien mostraría más lecturas disponibles de las
    // que hay — justo el número que no se puede equivocar.
    intentos: [
      {
        lector: titular.lector.nombre, ok: false, motivo: primero.motivo, detalle: primero.detalle ?? null,
        duracionMs: primero.duracionMs ?? null, tokens: primero.tokens ?? null, respuestaCruda: primero.respuestaCruda ?? null,
      },
      {
        lector: respaldo.lector.nombre,
        ok: segundo.ok === true,
        motivo: segundo.ok ? null : segundo.motivo,
        detalle: segundo.ok ? null : segundo.detalle ?? null,
        duracionMs: segundo.duracionMs ?? null,
        tokens: segundo.tokens ?? null,
        respuestaCruda: segundo.respuestaCruda ?? null,
      },
    ],
  };
}

/** Por qué se pasó al respaldo cuando el titular contestó los renglones vacíos. */
export const POR_QUE_PASO_SIN_RENGLONES = "RENGLONES_VACIOS";

/** Cuántas llamadas, en total, puede gastar una lectura que vuelve con los renglones vacíos. */
export const TOPE_DE_LLAMADAS_SIN_RENGLONES = 3;

/** Cómo queda una llamada en la bitácora: la misma forma que las de arriba. */
const intentoDe = (lector, r) => ({
  lector: lector.nombre,
  ok: r?.ok === true,
  motivo: r?.ok ? null : r?.motivo ?? null,
  detalle: r?.ok ? null : r?.detalle ?? null,
  duracionMs: r?.duracionMs ?? null,
  tokens: r?.tokens ?? null,
  respuestaCruda: r?.respuestaCruda ?? null,
});

/**
 * SI EL LECTOR CONTESTÓ LOS RENGLONES VACÍOS, SE LE PIDE OTRA VEZ ANTES DE
 * MOSTRAR NADA. Primero el mismo modelo, después el respaldo; tres llamadas en
 * total contando la primera.
 *
 * ── EL CASO (DYSSA #893, 2026-12-03) ──────────────────────────────────────
 *
 * El lector contaba nueve renglones y los devolvía con la descripción y sin un
 * solo número —"transcribió 0"—. Pasó cinco veces de 153 en las llamadas
 * guardadas antes de este arreglo, con los dos modelos y cuatro papeles
 * distintos, y tres veces seguidas con el #893, que además viajaba cabeza abajo
 * (`orientacion.js`). Regla de Emanuel: no se le muestra el aviso hasta haber
 * reintentado solo.
 *
 * ── LO QUE NO CAMBIA ──────────────────────────────────────────────────────
 *
 * Una respuesta ilegible o cortada sigue sin pasar (`MOTIVOS_QUE_PASAN`): esto
 * es para una lectura que salió bien formada y sin números, que es "no leyó",
 * no "leyó mal". No depende de `IA_RESPALDO_AUTOMATICO`: lo decidió Emanuel
 * para este caso. Cada llamada va a la bitácora en `intentos` y cuenta contra
 * la cuota del día como cualquier otra.
 *
 * Se queda la primera lectura que trae renglones. Si todas vuelven vacías, la
 * última que contestó, y la pantalla dice lo que dice hoy.
 */
async function reintentarSinRenglones({ primero, titular, respaldo, respaldoInutil, archivos, receta, proveedorNombre }) {
  const turnos = [titular];
  if (respaldo?.ok && !respaldoInutil) turnos.push(respaldo);
  else turnos.push(titular);
  const intentos = [intentoDe(titular.lector, primero)];
  let ultima = { ...primero, lector: titular.lector.nombre, usoRespaldo: false };
  for (const eslabon of turnos.slice(0, TOPE_DE_LLAMADAS_SIN_RENGLONES - 1)) {
    const r = await eslabon.lector.leer({ archivos, receta, proveedorNombre });
    intentos.push(intentoDe(eslabon.lector, r));
    if (r?.ok !== true) continue;
    const esRespaldo = eslabon !== titular;
    ultima = { ...r, lector: eslabon.lector.nombre, usoRespaldo: esRespaldo };
    if (!lecturaSinRenglonesLeidos(r.lectura)) {
      return { ...ultima, porQuePaso: esRespaldo ? POR_QUE_PASO_SIN_RENGLONES : null, intentos };
    }
  }
  return { ...ultima, porQuePaso: ultima.usoRespaldo ? POR_QUE_PASO_SIN_RENGLONES : null, intentos };
}
