// lib/proveedores/listas/procesarListaLeida.js
//
// LO QUE PASA CON UNA LISTA DE PRECIOS DESPUÉS DE LEERLA: cargar el catálogo,
// resolver la configuración del proveedor, elegir la columna de precio (solo el
// lector genérico), conciliar con el motor único de macheo y guardar la
// importación en CONCILIADA. No aplica ningún costo.
//
// ── POR QUÉ ESTÁ ACÁ Y NO EN LA RUTA ────────────────────────────────────────
//
// Vivía entero en `app/api/proveedores/listas/importar/route.js`, pegado a la
// lectura del archivo. Hay dos entradas que llegan con la lista ya leída:
//
//   · `importar`, que la lee de un archivo (el lector de Arcor o el genérico);
//   · `desde-datos`, que la recibe leída por la IA del cliente
//     (`procesar_lista_precios` del MCP). El ERP no llama a ninguna IA.
//
// Las dos siguen por acá, así que la conciliación, la escala de cada renglón y
// lo que se guarda son los mismos. Se movió tal cual estaba en la ruta: la carga
// desde el ERP no cambió.

import prisma from "@/lib/prisma";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { conciliarLista } from "@/lib/proveedores/listas/conciliarLista";
import { cargarDatosDeConciliacion } from "@/lib/proveedores/listas/cargaErp";
import {
  ESTADO_IMPORTACION,
  MODO_PRECIO_VENTA,
  filasAPersistir,
  contadoresDeCabecera,
  enLotes,
  OPCIONES_TX,
} from "@/lib/proveedores/listas/persistencia";
import {
  configuracionParaLaLista,
  TEXTO_FALTA_CONFIGURACION,
} from "@/lib/proveedores/listas/configuracionProveedor";
import { MODO_LISTA, resolverModo } from "@/lib/proveedores/listas/modoDeLaLista";
import {
  decidirColumnaDeLaLista,
  aplicarEleccion,
  respaldoDe,
} from "@/lib/proveedores/listas/importacionGenerica";
import { intentarRecalcularPuedenSer } from "@/lib/proveedores/listas/puedenSer";

/** Los estados que ocupan el archivo: una lista abierta del mismo contenido es un duplicado. */
export const ESTADOS_QUE_OCUPAN_EL_ARCHIVO = Object.freeze(["BORRADOR", "CONCILIADA", "PARCIALMENTE_APLICADA"]);

/**
 * La importación ABIERTA del mismo contenido, o null.
 *
 * SOLO BLOQUEAN LAS IMPORTACIONES ABIERTAS. El índice único es PARCIAL: ocupan
 * el archivo únicamente las que están en borrador, conciliadas o parcialmente
 * aplicadas. Una cancelada o una ya terminada son historial, no un conflicto.
 */
export function importacionAbiertaDelArchivo(db, { grupoId, proveedorId, archivoHash }) {
  return db.importacionListaProveedor.findFirst({
    where: { grupoId, proveedorId, archivoHash, estado: { in: [...ESTADOS_QUE_OCUPAN_EL_ARCHIVO] } },
    select: { id: true, createdAt: true, estado: true, archivoNombre: true },
  });
}

/**
 * Concilia y guarda una lista ya leída.
 *
 * @param grupoId, localId  el alcance de quien la sube
 * @param usuarioId         quién la sube
 * @param proveedor         la fila del proveedor, buscada con el filtro de visibilidad
 * @param reg               la entrada del registro de lectores con que se leyó
 * @param salidaParser      `{ productos, categorias, advertencias }`, la salida del lector
 * @param generico          lo que devolvió el lector genérico de archivos, o null
 * @param pedido            lo que la persona pidió solo para esta lista: `modo`,
 *                          `minPct`, `maxPct`, `recargoPct`, `impuestoAdicionalPct`,
 *                          `impuestosDefinidos` (crudos, como llegan)
 * @param archivo           `{ nombre, tamano, hash }`
 *
 * @returns `{ status, cuerpo }`: lo que contesta la ruta.
 */
export async function procesarListaLeida({ grupoId, localId, usuarioId, proveedor, reg, salidaParser, generico = null, pedido = {}, archivo }) {
  const proveedorId = proveedor.id;
  const archivoHash = archivo.hash;

  // ── 7. El catálogo, en bloque ────────────────────────────────────────
  // `localId` va también: define qué productos se ven —un exclusivo de otro
  // local no puede sugerirse— y qué códigos de barras propios cuentan.
  const {
    codigosProveedor,
    productos,
    diagnostico,
    lecturasRecordadas,
    productosQueNoSeCambian,
  } = await cargarDatosDeConciliacion({
    grupoId,
    proveedorId,
    localId,
  });
  const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
  // Los surtidos del proveedor: sus renglones no se atan a ninguna variedad
  // (ver `conciliarLista`). Vale para el archivo y para la lista del chat.
  const surtidos = await prisma.codigoProveedorSurtido.findMany({
    where: { grupoId, proveedorId },
    select: { id: true, codigoInterno: true, descripcionNormalizada: true, candidatos: true },
  });

  // ── 8. La configuración comercial, que ahora es del PROVEEDOR ────────
  //
  // El rango de aumento esperado, el recargo y el impuesto adicional salen de
  // la ficha del proveedor. El formulario puede pisarlos SOLO PARA ESTA LISTA:
  // guardar los valores en el proveedor es otra acción, en otra ruta, porque un
  // mes raro no puede reescribir el criterio de todos los meses sin que nadie
  // lo pida.
  //
  // Y SI FALTA ALGO, NO SE CONCILIA. Antes se caía a las constantes del código
  // —10 a 20 de rango, 5 de recargo— y el resultado se veía igual que uno
  // evaluado con el criterio de Emanuel. Con el rango de fábrica puesto, todas
  // las filas de una lista real caen fuera del rango: el default no era una
  // comodidad, era una respuesta inventada.
  // ── PARA QUÉ SE SUBIÓ ESTA LISTA ─────────────────────────────────────
  //
  // Se resuelve ANTES de la configuración porque cambia lo que la
  // configuración tiene que exigir: controlar no pide rango.
  //
  // Y acá es donde el 0 a 0 escrito a mano se convierte en un control, con su
  // aviso. Nadie espera que sus costos suban "entre 0 % y 0 %": quien escribe
  // eso está pidiendo que no se cambie nada. Tratarlo como una lista de
  // actualizar es lo que produjo las 213 filas diciendo "entre 0,0 % y 0,0 %".
  const { modo, aviso: avisoDeModo } = resolverModo({
    modoPedido: pedido.modo ?? null,
    minPct: pedido.minPct ?? null,
    maxPct: pedido.maxPct ?? null,
  });
  // Si hubo aviso, el control salió de un 0 a 0 y no de elegirlo. Se guarda
  // como booleano acá porque abajo decide qué rango se asienta en la cabecera.
  const elCeroACero = avisoDeModo !== null;

  const resuelta = configuracionParaLaLista(proveedor, {
    minPct: pedido.minPct ?? null,
    maxPct: pedido.maxPct ?? null,
    recargoPct: pedido.recargoPct ?? null,
    impuestoAdicionalPct: pedido.impuestoAdicionalPct ?? null,
    impuestosDefinidos: pedido.impuestosDefinidos,
    modo,
  });
  if (!resuelta.ok) {
    return {
      status: 400,
      cuerpo: {
        ok: false,
        error: resuelta.faltan.map((f) => TEXTO_FALTA_CONFIGURACION[f]).join(" "),
        codigo: "CONFIGURACION_INCOMPLETA",
        faltan: resuelta.faltan,
      },
    };
  }

  const recargoPct = resuelta.config.recargoPct;
  const impuestoAdicionalPct = resuelta.config.impuestoAdicionalPct;
  // `umbralVariacionPct` deja de ser una constante del proveedor: es el techo
  // del rango. Un aumento por encima del máximo esperado ES la variación alta,
  // y tener dos números para el mismo hecho garantizaba que un día dijeran
  // cosas distintas. El 30 fijo de `CONFIG_ARCOR` se fue con esto.
  const umbralVariacionPct = resuelta.config.maxPct;
  const config = { ...reg.config, recargoPct, umbralVariacionPct, impuestoAdicionalPct };

  // La cabecera todavía no existe —se crea en el paso 9— así que al motor se le
  // pasa el rango con el que va a nacer, y ES EL MISMO OBJETO que se persiste
  // unas líneas más abajo. No hay forma de que la cabecera diga un criterio y el
  // motor haya usado otro.
  //
  // El rango se ASIENTA, no se deja implícito. Antes estas dos columnas nacían
  // nulas y todo caía al default del sistema: funcionaba, pero la importación no
  // guardaba con qué criterio se la evaluó, así que cambiar el default mañana
  // reescribiría en silencio el criterio de todas las viejas. Es la misma razón
  // por la que el rango se congela en la fila al confirmar.
  const cabecera = {
    // ── CONTROLANDO A PROPÓSITO, EL RANGO SE ASIENTA EN NULL ───────────
    //
    // No es un descuido: es que no hay ningún criterio de rango que asentar.
    // Dejar el del proveedor —que es lo que haría `configuracionParaLaLista`
    // por su cuenta, porque cae a la ficha cuando el formulario viene vacío—
    // guardaría un "se evaluó con 5 a 8" sobre una lista que no se evaluó con
    // ningún porcentaje.
    //
    // Y ADEMÁS ES LO QUE DISTINGUE LOS DOS CONTROLES. Un control elegido a
    // mano queda con el rango en null; uno que salió de un 0 a 0 escrito a
    // mano queda con 0 y 0, que es lo que la persona efectivamente escribió.
    // `fueUnCeroACeroConvertido` lee esos dos hechos y contesta cuál fue, sin
    // que haga falta una columna más.
    aumentoEsperadoMinPct: modo === MODO_LISTA.CONTROLAR && !elCeroACero ? null : resuelta.config.minPct,
    aumentoEsperadoMaxPct: modo === MODO_LISTA.CONTROLAR && !elCeroACero ? null : resuelta.config.maxPct,
    impuestoAdicionalPct,
    // EL MODO VIAJA CON EL RANGO Y POR EL MISMO MOTIVO: es de esta
    // importación, no del proveedor. Y como este objeto es EL MISMO que se
    // persiste y el que se le pasa al motor, no hay forma de que la cabecera
    // diga que es un control y el motor haya conciliado como si actualizara.
    modo,
  };

  // ── 8.bis. QUÉ COLUMNA DEL ARCHIVO ES EL PRECIO ──────────────────────
  //
  // Solo el camino genérico. Es una decisión DE LA LISTA y no de cada fila:
  // una fila sola no puede decir cuál de las seis columnas es el precio,
  // porque siempre hay una que le queda linda a su costo viejo. Lo que la
  // decide es que la misma columna le quede bien a las novecientas.
  //
  // Va acá y no en el paso 6 porque necesita las dos cosas que recién ahora
  // existen: el catálogo —para saber contra qué costo se compara cada fila— y
  // el rango esperado del proveedor, que es el criterio.
  //
  // Una lista leída por la IA del cliente no pasa por acá: trae UN precio por
  // renglón, ya elegido al leer el papel, igual que el lector de Arcor.
  let decisionDeLectura = null;
  let filasParaConciliar = salidaParser.productos;
  if (generico) {
    const rango = { minPct: resuelta.config.minPct, maxPct: resuelta.config.maxPct };
    const decision = decidirColumnaDeLaLista({
      filas: salidaParser.productos,
      productos,
      codigosProveedor,
      columnasDePrecio: generico.mapeo.precios,
      // EL MODO ENTRA ACÁ, y es la mitad del arreglo: sin él, `decidirLista`
      // puntúa cada columna por caída en rango, y con el rango en cero eso
      // exige que el precio dé el costo de hoy al centavo. Las dos columnas de
      // Arcor sacaron cero y el motor pidió elegir sin mostrar evidencia.
      config: { rango, recargoPct, impuestoAdicionalPct, pisoPrecioCreible: reg.config.pisoPrecioCreible, modo },
    });

    // A MANO GANA, pero se informa igual lo que el motor habría elegido: si
    // alguien eligió la columna equivocada, la única forma de darse cuenta es
    // ver que el sistema decía otra cosa.
    const eleccion = generico.eleccionManual ?? decision.eleccion;

    if (!eleccion) {
      return {
        status: 409,
        cuerpo: {
          ok: false,
          codigo: decision.motivoLista,
          error: decision.textoMotivoLista,
          // Con qué elegir a mano: cada columna candidata, cómo le fue, y sus
          // valores de ejemplo. Es la pantalla 3 abierta en "elegí el precio".
          opciones: decision.opciones.map((o) => ({
            columna: o.columna,
            titulo: generico.titulos[o.columna] ?? "",
            conDescuento: o.conDescuento,
            explicadas: o.explicadas,
            comparables: o.comparables,
          })),
          titulos: generico.titulos,
          mapeo: generico.mapeo,
          huella: generico.huella,
          ejemplos: generico.ejemplos,
          // ── EL CONTEO VIAJA TAMBIÉN ACÁ ───────────────────────────────
          //
          // Es la MISMA pantalla que la de confirmar columnas, pero llega por
          // otro 409, y éste no mandaba el conteo: el cartel de "salteé N filas
          // que no son productos" aparecía en la primera lectura y desaparecía
          // en la segunda, sobre el mismo archivo.
          //
          // Y desaparecía justo donde más sirve: la segunda lectura es la que
          // pide elegir la columna de precio, o sea la que pide una decisión
          // sobre cómo se leyó el archivo. Saber qué se descartó es parte de
          // poder tomarla.
          conteo: {
            filas: salidaParser.productos.length,
            descartadas: generico.salteadas,
            descartesPorMotivo: generico.descartes,
          },
        },
      };
    }

    filasParaConciliar = aplicarEleccion({ filas: salidaParser.productos, eleccion });
    decisionDeLectura = {
      columna: eleccion.columna,
      titulo: generico.titulos[eleccion.columna] ?? "",
      conDescuento: eleccion.conDescuento === true,
      // ── "A MANO" ES QUE LA ELIGIÓ UNA PERSONA ──────────────────────────
      //
      // Desde el 2026-09-17 `eleccionManual` ya solo se carga cuando alguien
      // tocó una columna para elegirla —ahora o en una lista anterior de este
      // proveedor—, así que esto es directo. Antes había que descontarle acá
      // los casos en que la persona solo había aceptado la propuesta, porque
      // esa propuesta llegaba por el mismo camino que una elección; el
      // resultado decía "La elegiste vos" sobre una columna que nadie tocó.
      //
      // Es un dato de auditoría, y es de los que importan: si un costo sale
      // mal, la primera pregunta es quién eligió esa columna.
      aMano: generico.eleccionManual !== null,
      // Cuál de los dos gestos fue, que no es lo mismo para quien audita: una
      // elección de hoy la tomó alguien mirando esta lista; una guardada la
      // tomó alguien mirando otra, hace un mes.
      origenDeLaEleccion: generico.eleccionManual?.origen ?? "LA_ELIGIO_EL_SISTEMA",
      // ── EL RESPALDO ES EL DE LA COLUMNA QUE SE USÓ ────────────────────
      //
      // Antes salía de `decision.eleccion`, que es lo que el MOTOR habría
      // elegido. Cuando el motor no puede elegir —que es cuando la persona
      // tiene que meter mano— eso es null, así que justo en el caso en que más
      // falta hace, el resultado se quedaba sin poder decir cuántos productos
      // explica la columna con la que se leyó la lista.
      //
      // Ahora sale de la opción que corresponde a la columna efectivamente
      // usada. Es el número que el aviso de abajo necesita para poder decir
      // "esta columna explica menos de la mitad".
      ...respaldoDe(decision.opciones, eleccion),
      // Lo que el motor habría elegido solo, esté o no de acuerdo con lo que
      // se eligió a mano.
      delMotor: decision.eleccion
        ? { columna: decision.eleccion.columna, conDescuento: decision.eleccion.conDescuento }
        : null,
      opciones: decision.opciones.map((o) => ({
        columna: o.columna,
        titulo: generico.titulos[o.columna] ?? "",
        conDescuento: o.conDescuento,
        explicadas: o.explicadas,
        comparables: o.comparables,
      })),
      titulos: generico.titulos,
      mapeo: generico.mapeo,
      huella: generico.huella,
      formato: generico.formato,
      descartes: generico.descartes,
    };
  }

  const conciliacion = conciliarLista({
    filas: filasParaConciliar,
    productos,
    codigosProveedor,
    contexto: {
      grupoId, proveedorId, operandoEnLocalId: localId, depositoLocalId, cabecera,
      lecturasRecordadas,
      // Lo que la persona ya dijo que no se cambia para este proveedor. Viaja
      // por el contexto como las lecturas recordadas y por el mismo motivo: es
      // memoria del PRODUCTO, no un dato del archivo.
      productosQueNoSeCambian,
      surtidos,
    },
    config,
  });

  const contadores = contadoresDeCabecera(conciliacion);
  const filas = filasAPersistir(conciliacion);

  // ── 9. Persistir, todo o nada ────────────────────────────────────────
  //
  // La cabecera y las filas van en la MISMA transacción: si falla un lote, no
  // queda una cabecera huérfana diciendo que hay 917 filas que no existen.
  const ahora = new Date();
  let importacion;
  try {
    importacion = await prisma.$transaction(async (tx) => {
      const cab = await tx.importacionListaProveedor.create({
        data: {
          grupoId,
          proveedorId,
          usuarioId,
          localOperativoId: localId,
          archivoNombre: String(archivo.nombre).slice(0, 255),
          archivoTamano: archivo.tamano,
          archivoHash,
          // Sin almacenamiento permanente todavía: ver la nota del schema.
          archivoUbicacion: null,
          parser: reg.id,
          parserVersion: reg.parserVersion,
          recargoPct,
          umbralVariacionPct,
          // El mismo objeto que se le pasó al motor. Ver la nota del paso 8.
          ...cabecera,
          modoPrecioVenta: MODO_PRECIO_VENTA.NO_TOCAR,
          estado: ESTADO_IMPORTACION.BORRADOR,
          // CON QUÉ COLUMNA SE LEYÓ ESTA LISTA, asentado con la importación.
          //
          // Es el mismo motivo por el que se asienta el rango: dentro de tres
          // meses, mirando una conciliación vieja, "el precio salió de la
          // columna FINAL, sin aplicar el descuento" es la única forma de
          // entender por qué los números son los que son. Y `decisionDeLectura`
          // guarda además lo que el motor habría elegido solo, así que una
          // elección a mano equivocada se puede encontrar después.
          columnaPrecioElegida: decisionDeLectura ? String(decisionDeLectura.titulo || decisionDeLectura.columna) : null,
          descuentoAplicado: decisionDeLectura ? decisionDeLectura.conDescuento : null,
          decisionDeLectura: decisionDeLectura ?? undefined,
          ...contadores,
        },
        select: { id: true },
      });

      for (const lote of enLotes(filas, 500)) {
        await tx.importacionListaFila.createMany({
          data: lote.map((f) => ({ ...f, importacionId: cab.id })),
        });
      }

      // Recién con todas las filas adentro la importación pasa a CONCILIADA.
      return tx.importacionListaProveedor.update({
        where: { id: cab.id },
        data: { estado: ESTADO_IMPORTACION.CONCILIADA, conciliadaEn: ahora },
      });
    }, OPCIONES_TX);
  } catch (e) {
    // La carrera contra el índice único: dos pedidos con el mismo archivo al
    // mismo tiempo. El que perdió devuelve el mismo 409 que el chequeo previo.
    //
    // SOLO SI EL CHOQUE ES ÉSE. Antes cualquier P2002 contestaba "este archivo
    // ya fue importado", y eso mandó una tarde entera a buscar una importación
    // duplicada que no existía: el choque real estaba en otra tabla y el
    // mensaje señalaba a la equivocada. Cuando no es el del archivo se relanza,
    // y lo atiende el catch de afuera, que sí lo registra.
    const choqueDelArchivo =
      e?.code === "P2002" &&
      String(JSON.stringify(e?.meta?.target ?? "")).toLowerCase().includes("hash");
    if (choqueDelArchivo) {
      const existente = await prisma.importacionListaProveedor.findFirst({
        where: { grupoId, proveedorId, archivoHash },
        select: { id: true, createdAt: true, estado: true, archivoNombre: true },
      });
      return {
        status: 409,
        cuerpo: {
          ok: false,
          error: "Este archivo ya fue importado.",
          codigo: "IMPORTACION_DUPLICADA",
          importacionExistente: existente,
        },
      };
    }
    throw e;
  }

  // ── EL PAQUETE 2, AL LEER LA LISTA ──────────────────────────────────
  // "Pueden ser de…" se calcula solo y se guarda. Después de la transacción
  // de las filas, porque las necesita; si falla no frena la importación:
  // queda para la primera lectura (`intentarRecalcularPuedenSer`).
  await intentarRecalcularPuedenSer(prisma, { grupoId, importacionId: importacion.id });

  return {
    status: 200,
    cuerpo: {
      ok: true,
      importacionId: importacion.id,
      estado: importacion.estado,
      proveedor: { id: proveedor.id, nombre: proveedor.nombre },
      parser: { id: reg.id, version: reg.parserVersion },
      // PARA QUÉ SE LEYÓ, Y SI HUBO QUE CORREGIRLO. El aviso viaja porque un
      // cambio de comportamiento que no se anuncia es indistinguible de un
      // defecto: quien puso 0 a 0 tiene que enterarse de que se tomó como un
      // control, y no descubrirlo porque la pantalla siguiente dice otra cosa.
      modo,
      avisoDeModo,
      lectura: decisionDeLectura,
      archivo: { nombre: archivo.nombre, tamano: archivo.tamano, hash: archivoHash },
      resumen: {
        ...conciliacion.resumen,
        recargoPct,
        umbralVariacionPct,
        categoriasEnArchivo: (salidaParser.categorias ?? []).length,
        advertenciasParser: (salidaParser.advertencias ?? []).length,
        catalogo: diagnostico,
      },
      faltantes: conciliacion.faltantes.length,
    },
  };
}
