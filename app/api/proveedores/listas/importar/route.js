// POST /api/proveedores/listas/importar
//
// Sube el Excel de un proveedor, lo concilia contra el catálogo y GUARDA el
// resultado. NO aplica ningún costo: lo que queda es una propuesta revisable.
//
// ── EL ORDEN IMPORTA ────────────────────────────────────────────────────────
//
// Validar → leer bytes → hashear → mirar si ya está → parsear → cargar el ERP →
// conciliar → RECIÉN AHÍ abrir la transacción → cabecera → filas → cerrar.
//
// Todo lo caro pasa ANTES de abrir la transacción. Parsear 917 filas y hacer tres
// consultas de catálogo con una transacción abierta sería tener la base tomada
// varios segundos mientras el POS atiende clientes. Adentro de la transacción
// solo quedan los INSERT.
//
// ── LO QUE ESTA RUTA NO HACE ────────────────────────────────────────────────
//
// No toca ProductoBase ni ProductoLocal, no recalcula precios de venta, no crea
// vínculos de código y no confirma sugerencias. Esta etapa termina en CONCILIADA.

import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
// Namespace import, NO default: el build ESM de `xlsx` (xlsx.mjs) no exporta
// default, y Turbopack falla al compilar la ruta. Es la forma que ya usa el
// resto del ERP. Con `node --test` el default funcionaba por interop de CJS, así
// que el problema solo aparecía al servir la aplicación.
import * as XLSX from "xlsx";

import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { proveedorVisibleWhere, proveedorEditableWhere } from "@/lib/visibilidad";
import { resolverParserDeProveedor } from "@/lib/proveedores/listas/registro";
import {
  LIMITES,
  ERROR_UPLOAD,
  validarArchivo,
} from "@/lib/proveedores/listas/persistencia";
// Lo que pasa con la lista después de leerla: conciliar y guardar.
import { importacionAbiertaDelArchivo, procesarListaLeida } from "@/lib/proveedores/listas/procesarListaLeida";
import {
  leerArchivoDeLista,
  TEXTO_MOTIVO_LECTURA_ARCHIVO,
} from "@/lib/proveedores/listas/lectura/lecturaDeArchivo";
import { proponerMapeo } from "@/lib/proveedores/listas/lectura/deteccionDeColumnas";
import {
  lecturaConReceta,
  TEXTO_MOTIVO_RECETA,
  diferenciaDeEstructura,
} from "@/lib/proveedores/listas/lectura/recetaDeLista";
import { filasDelArchivo } from "@/lib/proveedores/listas/importacionGenerica";

/**
 * EL CAMINO GENÉRICO: abrir el archivo y saber qué columna es cada cosa.
 *
 * Devuelve las filas con TODOS los precios candidatos adentro; cuál de ellos es
 * el precio se decide más adelante, cuando ya están el catálogo y el rango.
 *
 * Corta con 409 en los dos casos en que hace falta una persona:
 *
 *   FALTA_CONFIRMAR_COLUMNAS  es la primera lista de este proveedor, o el
 *                             archivo cambió de estructura. No se adivina: el
 *                             mapa que quedó guardado apunta a columnas por
 *                             número, y una columna de más corre todos los
 *                             índices sin que nada falle.
 *   (el motor no pudo elegir) lo resuelve el paso 8.bis, que es el que sabe
 *                             (en `procesarListaLeida`).
 *
 * El 409 lleva TODO lo que la pantalla necesita para preguntar —los títulos, la
 * propuesta con ejemplos, la huella— así que no hace falta volver a subir el
 * archivo para contestar.
 */
async function leerArchivoGenerico({ bytes, nombre, proveedor, form }) {
  const leido = await leerArchivoDeLista(bytes, { nombre, hoja: form.get("hoja") || null });
  if (!leido.ok) {
    return {
      ok: false,
      status: 400,
      cuerpo: {
        ok: false,
        codigo: leido.motivo,
        error: TEXTO_MOTIVO_LECTURA_ARCHIVO[leido.motivo] ?? "No se pudo leer el archivo.",
        formato: leido.formato,
      },
    };
  }

  const { tabla } = leido;
  const columnas = tabla.titulos.map((titulo, indice) => ({
    indice,
    titulo,
    valores: tabla.filas.map((f) => f.valores[indice]),
  }));
  const propuesta = proponerMapeo(columnas);
  // ── ¿ESTA LECTURA VIENE DE LA PANTALLA DE "¿LEÍ BIEN LA LISTA?"? ─────────
  //
  // Esa pantalla manda `columnaPrecio` siempre; una subida nueva no lo manda.
  // Hace falta saberlo para no volver a preguntar lo que la persona acaba de
  // contestar mirando este mismo archivo: ver `recienConfirmada` en
  // `lecturaConReceta`.
  const recienConfirmada = form.get("columnaPrecio") !== null;

  const descartesDelLector = {};
  for (const d of tabla.filasDescartadas) descartesDelLector[d.motivo] = (descartesDelLector[d.motivo] ?? 0) + 1;

  // ── EL MAPA CON EL QUE SE CUENTA Y SE MUESTRA LA VISTA PREVIA ────────────
  //
  // El de la receta guardada si aplica, y si no el PROPUESTO. Los dos existen en
  // este punto, y hace falta uno para poder decir cuántos renglones no son
  // productos: sin saber qué columna es el código, un título de rubro es
  // indistinguible de un producto.
  //
  // ── POR QUÉ IMPORTA QUE SEA EL PROPUESTO EN LA PRIMERA LECTURA ───────────
  //
  // Porque la primera lectura de un proveedor corta ACÁ, con el 409 que pide
  // confirmar las columnas, y es la pantalla donde se ve el contador y la vista
  // previa. Contando solo lo que descartó el lector, esa pantalla decía "salteé 1
  // fila" sobre un archivo con tres títulos de rubro —el 1 era el encabezado— y
  // más arriba mostraba GOLOSINAS como si fuera un producto, con "Código —" y
  // "$ 0,00". Las dos cosas en la misma pantalla y a tres renglones de distancia.
  //
  // ── UNA RECETA QUE DESCARTA MÁS DE LO QUE LEE NO SE USA ──────────────────
  //
  // Tenga títulos o no; y si lee bien, se reaplica sin preguntar, tenga títulos
  // o no. En la importación #22 la receta guardada leyó 17 renglones y descartó
  // 104 "sin precio", y se importó igual. La decisión vive en
  // `lecturaConReceta`, que es pura y tiene sus candados con el PDF real.
  const { uso, lectura } = lecturaConReceta({
    guardada: proveedor.listaRecetaLectura,
    huella: proveedor.listaRecetaHuella,
    titulos: tabla.titulos,
    mapeoPropuesto: propuesta.mapeo,
    leer: (mapeo) => filasDelArchivo({ tabla, mapeo, hojaNombre: leido.detalle?.hoja ?? null }),
    descartadasDelLector: tabla.filasDescartadas.length,
    recienConfirmada,
  });

  const descartes = { ...descartesDelLector };
  for (const d of lectura.descartadas) descartes[d.motivo] = (descartes[d.motivo] ?? 0) + 1;
  const salteadas = tabla.filasDescartadas.length + lectura.descartadas.length;

  // ── Y LA VISTA PREVIA SALE DE LAS FILAS QUE QUEDARON ────────────────────
  //
  // No de `tabla.filas`, que es todo lo que tenía forma de fila. Es la otra
  // mitad del mismo defecto: la pantalla dibujaba el título de rubro con la misma
  // forma que un producto, en el bloque "Así quedan los primeros productos".
  //
  // Se reconstruyen los `valores` del renglón porque la pantalla muestra celdas
  // por índice de columna, no los campos ya mapeados: cambiarle la forma a este
  // dato obligaría a rehacer la pantalla, y lo que estaba mal no era la pantalla.
  const porRenglon = new Map(
    tabla.filas.map((f) => [`${f.pagina ?? 1}:${f.y ?? 0}`, f])
  );
  const ejemplos = lectura.filas
    .slice(0, 8)
    .map((p) => porRenglon.get(`${p.pagina ?? 1}:${p.renglonEnLaPagina ?? 0}`))
    .filter(Boolean)
    .map((f) => ({ y: f.y, pagina: f.pagina, valores: f.valores }));

  if (!uso.ok) {
    return {
      ok: false,
      status: 409,
      cuerpo: {
        ok: false,
        codigo: "FALTA_CONFIRMAR_COLUMNAS",
        error: TEXTO_MOTIVO_RECETA[uso.motivo],
        motivoConfirmacion: uso.motivo,
        queCambio: diferenciaDeEstructura({ huella: proveedor.listaRecetaHuella, titulos: tabla.titulos }),
        titulos: tabla.titulos,
        mapeo: propuesta.mapeo,
        propuesta: {
          confianza: propuesta.confianza,
          motivosDeDuda: propuesta.motivosDeDuda,
          columnas: propuesta.columnas,
        },
        huella: uso.huellaNueva,
        ejemplos,
        conteo: { filas: lectura.filas.length, descartadas: salteadas, descartesPorMotivo: descartes },
        formato: leido.formato,
      },
    };
  }

  const mapeo = {
    codigo: uso.receta.codigo,
    codigoBarra: uso.receta.codigoBarra,
    descripcion: uso.receta.descripcion,
    cantidad: uso.receta.cantidad,
    descuento: uso.receta.descuento,
    precios: uso.receta.precios,
  };

  // ── LA COLUMNA ELEGIDA A MANO, Y SOLO SI DE VERDAD LA ELIGIÓ ALGUIEN ─────
  //
  // Se valida contra las candidatas: un índice que no es una de ellas no se
  // acepta, porque sería costear con una columna que ni siquiera parece un
  // precio.
  //
  // ── EL DEFECTO QUE ESTA DISTINCIÓN ARREGLA ───────────────────────────────
  //
  // La pantalla manda `columnaPrecio` SIEMPRE: también cuando lo único que hizo
  // la persona fue apretar "Está bien, seguir" sobre la columna que la propia
  // pantalla había propuesto. Hasta el 2026-09-17 eso alcanzaba para que
  // `eleccionManual` quedara cargada, y una elección manual le gana al motor y
  // saltea el 409 con el que el motor pide ayuda.
  //
  // Medido: un archivo con las dos columnas de Arcor se leyó con S/IVA, que
  // explicaba 1 de cada 9 productos, teniendo al lado C/IVA, que explicaba 4. El
  // motor había medido las dos y no había elegido ninguna —ninguna llega a los
  // dos tercios que pide `MAYORIA_MINIMA`— así que quería preguntar; la
  // propuesta hecha por el nombre de la columna se tragó la pregunta. ARCOR
  // ARVEJAS quedó en $858,86 en vez de $1.039,22, un 17 % abajo, y como contra
  // el costo viejo da +15,7 % cayó adentro del rango esperado y se aplicó sin
  // una sola advertencia. La columna equivocada no produce un disparate visible:
  // produce un aumento plausible.
  //
  // Así que ahora hacen falta DOS cosas para que cuente como elección: el índice
  // y el gesto. `precioElegidoPorUsuario` lo manda la pantalla solo cuando la
  // persona tocó una columna para elegirla.
  //
  // El otro camino legítimo es una elección de una persona que ya quedó
  // guardada en la receta del proveedor: se decidió una vez, con las manos, y no
  // hay por qué volver a preguntarlo cada mes.
  // Y el guardado se lee de la RECETA, no del formulario: cuando la receta
  // aplica, la pantalla de columnas no se muestra y el formulario no manda nada.
  // Esperar el índice por el formulario dejaría sin efecto la elección guardada
  // justo en el caso para el que se guardó.
  const laTocoAhora =
    leerBooleano(form.get("precioElegidoPorUsuario")) === true
      ? Number(form.get("columnaPrecio"))
      : null;
  const laGuardoAntes =
    uso.receta.precioLoEligioUnaPersona === true ? uso.receta.columnaPrecioElegida : null;

  const columnaElegida = laTocoAhora ?? laGuardoAntes;
  const eleccionManual =
    Number.isInteger(columnaElegida) && mapeo.precios.includes(columnaElegida)
      ? {
          columna: columnaElegida,
          conDescuento:
            laTocoAhora !== null
              ? leerBooleano(form.get("conDescuento")) === true
              : uso.receta.descuentoAplicado === true,
          // De dónde salió el gesto, para poder contarlo en el resultado.
          origen: laTocoAhora !== null ? "LA_ELEGISTE_AHORA" : "LA_ELEGISTE_ANTES",
        }
      : null;

  // Las filas de producto ya se separaron arriba, con este mismo mapa: cuando la
  // receta aplica, `lectura` se armó con `uso.receta`. No se vuelve a calcular
  // —leer el archivo dos veces con el mismo mapa daría lo mismo hasta el día que
  // no, y ese día habría dos respuestas y ninguna forma de saber cuál se guardó.
  const productos = lectura.filas;

  // ── UN ARCHIVO DEL QUE NO SALIÓ NINGÚN PRODUCTO NO SE IMPORTA ───────────
  //
  // Antes del descarte de arriba esto no podía pasar: todo renglón con forma de
  // fila entraba, aunque no tuviera código ni precio. Ahora sí puede, y el caso
  // que lo produce es uno concreto: la columna de precio mapeada a una que no
  // trae números, con lo que las 900 filas quedan sin precio.
  //
  // Se corta con un motivo que dice qué mirar. Importar cero filas "con éxito"
  // dejaría una lista vacía en el historial y a alguien buscando sus productos en
  // una pantalla que no los perdió: nunca los tuvo.
  if (productos.length === 0) {
    return {
      ok: false,
      status: 422,
      cuerpo: {
        ok: false,
        codigo: "NINGUN_PRODUCTO",
        error:
          `Del archivo no salió ningún producto: los ${salteadas} renglones que tiene no ` +
          `traen código o no traen precio. Revisá qué columna es el código y cuál el precio.`,
        conteo: { filas: 0, descartadas: salteadas, descartesPorMotivo: descartes },
        titulos: tabla.titulos,
        mapeo,
        ejemplos,
        formato: leido.formato,
      },
    };
  }

  return {
    ok: true,
    mapeo,
    titulos: tabla.titulos,
    huella: uso.huellaNueva,
    formato: leido.formato,
    descartes,
    salteadas,
    ejemplos,
    eleccionManual,
    salidaParser: {
      productos,
      categorias: [],
      advertencias: [],
      errores: [],
      resumen: {
        hojaNombre: leido.detalle?.hoja ?? null,
        formato: leido.formato,
        productos: productos.length,
        filasDescartadas: salteadas,
        descartesPorMotivo: descartes,
      },
    },
  };
}

/**
 * El "sí o no" de los impuestos adicionales, tal como viaja en el formulario.
 *
 * Devuelve `undefined` cuando el formulario no lo mandó, que NO es lo mismo que
 * "no": undefined deja que mande lo que tiene guardado el proveedor, y false
 * significa que alguien contestó que no. Si esto devolviera false ante la
 * ausencia, subir una lista sin tocar el campo borraría la respuesta del
 * proveedor.
 */
function leerBooleano(valor) {
  if (valor === null || valor === undefined || valor === "") return undefined;
  const v = String(valor).trim().toLowerCase();
  if (v === "true" || v === "1" || v === "si" || v === "sí") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  return undefined;
}

export async function POST(req) {
  try {
    // ── 1. Sesión, permiso y contexto ────────────────────────────────────
    //
    // Importar listas mueve el costo de todo el catálogo de un proveedor. Era
    // exclusivo de administradores; desde 2026-10-18 lo hace quien tenga
    // `proveedores.listas`, y sin el comodín solo sobre un proveedor de su local
    // (más abajo, `proveedorEditableWhere`): cada local tiene sus propios
    // proveedores y sobre lo propio los mismos poderes que el depósito.
    const acceso = requirePerm(req, "proveedores.listas");
    if (!acceso.ok) {
      return NextResponse.json({ ok: false, error: acceso.error }, { status: acceso.status });
    }

    const scope = await resolveScope(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto },
        { status: scope.status }
      );
    }
    const { session, grupoId, localId } = scope;

    // ── 2. El formulario ─────────────────────────────────────────────────
    const form = await req.formData().catch(() => null);
    if (!form) {
      return NextResponse.json(
        { ok: false, error: "Se esperaba un formulario con el archivo." },
        { status: 400 }
      );
    }

    const archivo = form.get("archivo") ?? form.get("file");
    const proveedorId = Number(form.get("proveedorId"));
    if (!Number.isInteger(proveedorId) || proveedorId <= 0) {
      return NextResponse.json({ ok: false, error: "Falta el proveedor." }, { status: 400 });
    }

    if (!archivo || typeof archivo.arrayBuffer !== "function") {
      return NextResponse.json(
        { ok: false, error: "Falta el archivo.", codigo: ERROR_UPLOAD.SIN_ARCHIVO },
        { status: 400 }
      );
    }

    // ── 3. El proveedor tiene que ser de este alcance ────────────────────
    //
    // `Proveedor` no tiene grupoId: su pertenencia se deriva de los productos y
    // del local creador. `proveedorVisibleWhere` es la regla canónica del ERP y
    // se reutiliza tal cual, en vez de inventar otra. El id llega por el
    // formulario pero NO se confía: se busca con el filtro de visibilidad, así
    // que un proveedor de otro alcance simplemente no existe para esta consulta.
    const proveedor = await prisma.proveedor.findFirst({
      where: {
        id: proveedorId,
        ...proveedorVisibleWhere(localId, grupoId),
        AND: [proveedorEditableWhere(localId, acceso.session.esAdmin)],
      },
      select: {
        id: true, nombre: true, parserListaId: true, activo: true,
        listaAumentoEsperadoMinPct: true, listaAumentoEsperadoMaxPct: true,
        listaRecargoPct: true, listaImpuestoAdicionalPct: true, listaImpuestosDefinidos: true,
        listaRecetaLectura: true, listaRecetaHuella: true,
      },
    });
    if (!proveedor) {
      return NextResponse.json(
        { ok: false, error: "Proveedor no encontrado en tu alcance." },
        { status: 404 }
      );
    }

    const reg = resolverParserDeProveedor(proveedor);
    if (!reg.ok) {
      return NextResponse.json({ ok: false, error: reg.error, codigo: reg.codigo }, { status: 400 });
    }

    // ── 3.bis. QUÉ ARCHIVOS ACEPTA ESTE PROVEEDOR ───────────────────────
    //
    // La validación va DESPUÉS de resolver el parser y no antes, porque la
    // respuesta depende de cuál sea: el de Arcor lee un .xlsx y nada más, y el
    // genérico lee además PDF, .xls y .csv. Validar antes obligaría a aceptar la
    // unión de todas las extensiones y a rechazar el archivo recién al parsear,
    // con un mensaje mucho peor.
    const chequeo = validarArchivo({
      nombre: archivo.name,
      tamano: archivo.size,
      mime: archivo.type,
      extensionesPermitidas: reg.extensiones,
      mimesPermitidos: reg.generico ? LIMITES.mimesLista : LIMITES.mimes,
      queSeEsperaba: reg.generico ? "un PDF, una planilla o un CSV" : "una planilla",
    });
    if (!chequeo.ok) {
      return NextResponse.json(
        { ok: false, error: chequeo.error, codigo: chequeo.codigo },
        { status: 400 }
      );
    }

    // ── 4. Bytes y hash ──────────────────────────────────────────────────
    //
    // El hash se calcula ANTES de parsear: es la identidad del archivo y no
    // depende de que el contenido sea legible.
    const bytes = Buffer.from(await archivo.arrayBuffer());
    if (bytes.length === 0) {
      return NextResponse.json(
        { ok: false, error: "El archivo está vacío.", codigo: ERROR_UPLOAD.ARCHIVO_VACIO },
        { status: 400 }
      );
    }
    const archivoHash = createHash("sha256").update(bytes).digest("hex");

    // ── 5. ¿Ya se subió este archivo? ────────────────────────────────────
    //
    // Chequeo previo para dar un mensaje claro. La garantía DURA es el índice
    // único (grupo, proveedor, hash): si dos pedidos entran a la vez, el segundo
    // choca contra la base y se resuelve más abajo. El nombre del archivo no se
    // usa como criterio: el mismo Excel se baja dos veces con nombres distintos.
    //
    // SOLO BLOQUEAN LAS IMPORTACIONES ABIERTAS.
    //
    // El índice único es PARCIAL: ocupan el archivo únicamente las que están en
    // borrador, conciliadas o parcialmente aplicadas. Una cancelada o una ya
    // terminada son historial, no un conflicto, y no impiden volver a importar
    // la misma lista del proveedor.
    //
    // La garantía real se conserva: sigue siendo imposible tener dos procesos
    // ABIERTOS del mismo archivo, que es el duplicado que hace daño. Antes el
    // bloqueo era para siempre y dejaba al proveedor sin poder mandar una lista
    // nueva nunca más.
    const previa = await importacionAbiertaDelArchivo(prisma, { grupoId, proveedorId, archivoHash });
    if (previa) {
      return NextResponse.json(
        {
          ok: false,
          error: "Este archivo ya fue importado.",
          codigo: "IMPORTACION_DUPLICADA",
          importacionExistente: previa,
        },
        { status: 409 }
      );
    }

    // ── 6. Parsear ───────────────────────────────────────────────────────
    //
    // Dos caminos y una sola salida. El de Arcor lee su Excel con las columnas
    // que ese proveedor manda siempre; el genérico abre PDF, planilla o CSV y
    // averigua qué columna es cada cosa. Los dos entregan la misma lista de
    // productos, así que de acá para abajo el motor no sabe cuál corrió.
    //
    // `cellFormula` para poder distinguir una fórmula sin valor cacheado de una
    // celda vacía. No se ejecuta ninguna fórmula ni ninguna macro: `xlsx` no las
    // corre, y el .xlsm ni siquiera pasa la validación de extensión.
    let salidaParser;
    let generico = null;
    if (reg.generico) {
      generico = await leerArchivoGenerico({ bytes, nombre: archivo.name, proveedor, form });
      if (!generico.ok) return NextResponse.json(generico.cuerpo, { status: generico.status });
      salidaParser = generico.salidaParser;
    } else {
      try {
        const wb = XLSX.read(bytes, { type: "buffer", cellFormula: true });
        salidaParser = reg.parser(wb);
      } catch (e) {
        return NextResponse.json(
          { ok: false, error: "No se pudo leer el archivo como planilla.", codigo: "PARSER_ERROR" },
          { status: 400 }
        );
      }
    }

    const erroresDeArchivo = (salidaParser.errores ?? []).filter((e) => e.filaExcel === undefined);
    if (erroresDeArchivo.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          error: erroresDeArchivo[0].mensaje ?? "El archivo no tiene el formato esperado.",
          codigo: erroresDeArchivo[0].codigo ?? "PARSER_ERROR",
          detalle: erroresDeArchivo,
        },
        { status: 400 }
      );
    }

    if ((salidaParser.productos ?? []).length === 0) {
      return NextResponse.json(
        { ok: false, error: "El archivo no tiene productos.", codigo: ERROR_UPLOAD.ARCHIVO_VACIO },
        { status: 400 }
      );
    }
    if (salidaParser.productos.length > LIMITES.filasMax) {
      return NextResponse.json(
        {
          ok: false,
          error: `El archivo supera el límite de ${LIMITES.filasMax} filas.`,
          codigo: ERROR_UPLOAD.DEMASIADAS_FILAS,
        },
        { status: 400 }
      );
    }

    // ── 7 a 9. Conciliar y guardar, igual que una lista leída por el chat ──
    //
    // El catálogo, la configuración del proveedor, la columna de precio, la
    // conciliación y la transacción viven en `procesarListaLeida`: la misma
    // función procesa la lista que llega leída por la IA del cliente
    // (`desde-datos`). Lo que la persona pide solo para esta lista viaja como
    // llega en el formulario.
    const { status, cuerpo } = await procesarListaLeida({
      grupoId,
      localId,
      usuarioId: session.id,
      proveedor,
      reg,
      salidaParser,
      generico,
      pedido: {
        modo: form.get("modo"),
        minPct: form.get("aumentoEsperadoMinPct"),
        maxPct: form.get("aumentoEsperadoMaxPct"),
        recargoPct: form.get("recargoPct"),
        impuestoAdicionalPct: form.get("impuestoAdicionalPct"),
        impuestosDefinidos: leerBooleano(form.get("impuestosDefinidos")),
      },
      archivo: { nombre: archivo.name, tamano: bytes.length, hash: archivoHash },
    });
    return NextResponse.json(cuerpo, { status });
  } catch (error) {
    // EL MENSAJE DICE QUÉ PASÓ Y QUÉ HACER. "Error interno" fue lo único que se
    // vio el día que producción se cayó, y no le sirvió a nadie.
    console.error("Error importando lista de proveedor:", error);
    return NextResponse.json(
      {
        ok: false,
        error: "No se pudo terminar de importar la lista. No se guardó nada: probá de nuevo, y si sigue avisá con el nombre del archivo.",
      },
      { status: 500 }
    );
  }
}
