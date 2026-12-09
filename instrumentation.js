// instrumentation.js — lo que se comprueba UNA VEZ, al levantar el servidor.
//
// Next lo llama solo, una vez por proceso de servidor, antes de atender el
// primer pedido. No hay que importarlo desde ningún lado.
//
// REGLA DE ESTE ARCHIVO: lo que va acá AVISA, no tumba. Si algo de acá tirara,
// el servidor no levanta y se cae el POS de los cinco locales. Un chequeo que
// puede voltear la aplicación entera tiene que ser algo sin lo cual la
// aplicación no tiene sentido — y el volumen de fotos de comprobantes no lo es.
//
// Lo que sí frena está en el punto de uso: `exigirAlmacen()` se pregunta antes
// de CADA escritura y tira si el volumen no está. Ese es el que protege; este
// es el que avisa a tiempo.

export async function register() {
  // El guardia del runtime no es adorno: `instrumentation` también corre en el
  // runtime edge, donde no hay sistema de archivos y el import de `node:fs`
  // falla al cargar el módulo.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // ── EL REGISTRO DE ERRORES ESCUCHA LA CONSOLA ────────────────────────────
  //
  // Primero de todo, para que también quede lo que falle en los chequeos de
  // abajo. Lo que una ruta atrapa y anota con `console.error(…, err)` queda en
  // `ErrorDelSistema` (`lib/diagnostico/registroDeErrores.js`). Durante el build
  // no: ahí no hay pedidos ni a quién mostrárselo.
  if (process.env.NEXT_PHASE !== "phase-production-build") {
    try {
      const { instalarCapturaDeConsola } = await import("./lib/diagnostico/registroDeErrores.js");
      const { getAuditoriaCtx } = await import("./lib/auditoria/contexto.js");
      instalarCapturaDeConsola({ db: async () => (await import("./lib/prisma.js")).default, leerAuditoria: getAuditoriaCtx });
    } catch (e) {
      console.error("[diagnostico] no se pudo instalar el registro de errores:", e?.message ?? e);
    }
  }

  const { verificarAlArrancar } = await import(
    "./lib/compras-proveedor/comprobante/almacenDisco.js"
  );
  try {
    await verificarAlArrancar();
  } catch (e) {
    console.error("[comprobantes] el chequeo de arranque falló inesperadamente:", e?.message ?? e);
  }

  // ── LAS LECTURAS QUE QUEDARON "LEYENDO" SE MARCAN CORTADAS ──────────────
  //
  // El proceso que las corría ya no existe —esto es un arranque—, así que
  // nunca van a terminar. Sin esto, la pantalla diría "leyendo" hasta que la
  // lectura venza. Con esto, dice que se cortó y que se puede volver a leer.
  // Hoy hay UN solo contenedor; con más, esto cortaría las de los otros: ver
  // `lecturaEnSegundoPlano.js`.
  try {
    const { default: prisma } = await import("./lib/prisma.js");
    const { cortarLasQueQuedaronLeyendo } = await import(
      "./lib/compras-proveedor/comprobante/lecturaEnSegundoPlano.js"
    );
    const cortadas = await cortarLasQueQuedaronLeyendo(prisma);
    if (cortadas) {
      console.log(`[comprobantes] ${cortadas} lectura(s) quedaron a medias por el reinicio: se marcaron cortadas.`);
    }
  } catch (e) {
    console.error("[comprobantes] no se pudieron marcar las lecturas cortadas:", e?.message ?? e);
  }

  // ── ¿EL MODELO CONFIGURADO SIGUE EXISTIENDO? ─────────────────────────────
  //
  // Google da modelos de baja SIN AVISAR. El 2026-08-11 `gemini-2.5-flash`
  // devolvió 404 —"no longer available to new users"— y nos enteramos porque
  // falló una lectura en medio de una recepción. Este chequeo adelanta ese aviso
  // al arranque, que es cuando no hay nadie esperando con el camión en la
  // puerta.
  //
  // Va DESPUÉS del chequeo del volumen y sin bloquear nada: es una consulta de
  // red y no puede demorar el arranque de la aplicación.
  try {
    const { verificarModelo } = await import(
      "./lib/compras-proveedor/comprobante/lector/gemini.js"
    );
    const v = await verificarModelo();
    if (v.ok) {
      console.log(`[comprobantes] modelo de lectura verificado: ${v.modelo}`);
    } else if (v.motivo === "DADO_DE_BAJA") {
      console.error(
        `[comprobantes] EL MODELO DE LECTURA YA NO EXISTE: ${v.modelo}
` +
          `[comprobantes] ${v.queHacer}
` +
          `[comprobantes] El resto de la aplicación sigue funcionando normalmente.`
      );
    } else if (v.motivo === "NO_CONFIGURADO") {
      console.log("[comprobantes] sin clave de lectura configurada: no se verifica el modelo.");
    } else if (v.motivo === "DESHABILITADO_EN_PRUEBAS") {
      console.log("[comprobantes] entorno de pruebas: la lectura está apagada y no se verifica el modelo.");
    } else {
      // No se pudo preguntar NO es lo mismo que dado de baja, y decirlo como
      // baja mandaría a cambiar un modelo que probablemente esté bien.
      console.log(
        `[comprobantes] no se pudo verificar el modelo ${v.modelo} (${v.motivo}). ` +
          "Puede ser la red; no quiere decir que no exista."
      );
    }
  } catch (e) {
    // No debería pasar —`verificarAlArrancar` ya atrapa lo suyo— pero un
    // arranque no se cae por el chequeo de un volumen de fotos ni por
    // accidente.
    console.error("[comprobantes] el chequeo de arranque falló inesperadamente:", e?.message ?? e);
  }

  // ── Y EL MODELO GRANDE, CON LA MISMA PREGUNTA ────────────────────────────
  //
  // El titular y el respaldo de la escalada. Los textos los arma
  // `verificarModelosPro`, que es lo que ejerce el candado; acá se imprimen.
  try {
    const { verificarModelosPro } = await import(
      "./lib/compras-proveedor/comprobante/lector/gemini.js"
    );
    for (const aviso of await verificarModelosPro()) {
      (aviso.grave ? console.error : console.log)(`[comprobantes] ${aviso.texto}`);
    }
  } catch (e) {
    console.error("[comprobantes] el chequeo de arranque falló inesperadamente:", e?.message ?? e);
  }
}

/**
 * LO QUE SE ESCAPA DE UNA RUTA, UNA ACCIÓN O UNA PÁGINA, sin que nadie lo
 * atrape. Next la llama sola. Va al registro de errores con su camino y su
 * método; no puede tirar ni demorar nada (`registrarError` no tira).
 */
export async function onRequestError(error, pedido, contexto) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { registrarError, origenDelPedido } = await import("./lib/diagnostico/registroDeErrores.js");
    const { getAuditoriaCtx } = await import("./lib/auditoria/contexto.js");
    const { default: prisma } = await import("./lib/prisma.js");
    const referer = Array.isArray(pedido?.headers?.referer) ? pedido.headers.referer[0] : pedido?.headers?.referer ?? null;
    const auditoria = getAuditoriaCtx();
    await registrarError(prisma, error, {
      origen: origenDelPedido({ ruta: pedido?.path, referer, enMcp: auditoria?.origen === "MCP" }),
      ruta: pedido?.path ?? null,
      metodo: pedido?.method ?? null,
      usuarioId: auditoria?.usuarioId ?? null,
      contexto: contexto?.routeType ? `${contexto.routeType} ${contexto.routePath ?? ""}`.trim() : null,
    });
  } catch {
    // El registro nunca rompe nada: `registrarError` ya avisa si no pudo.
  }
}
