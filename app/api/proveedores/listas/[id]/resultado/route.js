// GET /api/proveedores/listas/[id]/resultado
//
// TODO LO QUE NECESITA LA PANTALLA DE RESULTADO, EN UNA SOLA LLAMADA.
//
// ── POR QUÉ NO SE ARMA CON LOS QUE YA ESTÁN ─────────────────────────────────
//
// Porque la pantalla necesita CONTAR sobre las 954 filas y MOSTRAR tres. El
// endpoint que pagina filas puede hacer lo segundo y no lo primero: para contar
// habría que traerse las 954 al navegador, y dos clientes con versiones distintas
// contarían distinto sobre los mismos datos. Los contadores se calculan en el
// servidor, con `contarResultado`, que es la misma función que decide en qué
// grupo cae cada fila.
//
// ── QUÉ DEVUELVE ───────────────────────────────────────────────────────────
//
//   cabecera   proveedor, archivo, cuándo se leyó, en qué estado está
//   lectura    con qué columna del archivo se leyó, y qué otras se probaron
//   conteo     listos, sin cambio, salteadas, y la cola de revisión por grupo
//   muestra    tres filas de las que se van a actualizar, para poder mirarlas
//
// Con `?motivo=` devuelve además LA COLA de ese grupo, paginada: es la pantalla
// de revisar, y va acá y no en otro endpoint para que el conteo que decide los
// chips y la lista que se muestra salgan de la misma consulta.
//
// NO ESCRIBE NADA.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { esImportacionAbierta, paginacion } from "@/lib/proveedores/listas/persistencia";
import {
  contarResultado,
  contarControl,
  motivoDeRevision,
  resultadoCierra,
  MOTIVO_REVISION,
  ORDEN_MOTIVOS,
} from "@/lib/proveedores/listas/resultadoDeLaLista";
// PARA QUÉ SE SUBIÓ LA LISTA, y el aviso del 0 a 0 deducido de lo guardado.
import {
  AVISO_CERO_A_CERO,
  AVISO_QUEDO_ATRAPADA,
  fueUnCeroACeroConvertido,
  modoDeImportacion,
  quedoAtrapadaEnElCeroACero,
  MODO_LISTA,
} from "@/lib/proveedores/listas/modoDeLaLista";
import { ESTADO_LINEA } from "@/lib/proveedores/listas/estados";
// LA MISMA REVALIDACIÓN QUE HACE APLICAR. Ver `loQueElRecalculoVaAOmitir`.
import {
  revisarAntesDeAplicar,
  omitidasPorMotivo,
  CAMPOS_PRODUCTO_PARA_REVALIDAR,
  MOTIVO_OMISION,
  textoOmision,
} from "@/lib/proveedores/listas/aplicacion";
import { getDepositoIdDeGrupo, importacionDeProveedorPropioWhere } from "@/lib/visibilidad";
import { analizarFila } from "@/lib/proveedores/listas/confirmarPresentacion";
import { baseParaHelpers } from "@/lib/proveedores/listas/conciliarLista";
import { resolverParserDeProveedor, resolverParserPorId } from "@/lib/proveedores/listas/registro";
import { alcanceDeLaListaWhere, idsVinculadosDelProveedor } from "@/lib/proveedores/listas/cargaErp";
import {
  ESTADO_TU_PRODUCTO,
  estadoDeTuProducto,
  quienAdministraLosCostos,
  tusProductosDeLaLista,
} from "@/lib/proveedores/listas/tusProductos";
import { productosPedidos, soloLasPedidas } from "@/lib/proveedores/listas/tarjetasTocadas";
import { cargarLecturasRecordadas, conLoRecordado } from "@/lib/proveedores/listas/cajaRecordada";
import {
  proveedoresDeAntes,
  renglonDeLaHoja,
  textoDeProveedoresDeHoy,
} from "@/lib/proveedores/listas/vincularConUnaFila";
import { asegurarPuedenSer, porConfirmarWhere } from "@/lib/proveedores/listas/puedenSer";
import { alcanzarLoYaVinculadoPorNombre } from "@/lib/proveedores/listas/loYaVinculadoPorNombre";
import { nombreDeLaColumnaDeLaLista } from "@/lib/proveedores/listas/nombreDeLaColumna";
import {
  CAMPOS_PRODUCTO_PARA_LEER,
  lecturaDelPropuesto,
  lecturaElegida,
  lecturasDeLaFila,
} from "@/lib/proveedores/listas/lecturasDeLaFila";
import { filtroDeLaCola } from "@/lib/proveedores/listas/panelDecision";
import { whereDelGrupo, GRUPO_PRODUCTO, GRUPOS_PRECIO_VIEJO } from "@/lib/proveedores/listas/gruposProducto";

/** Cuántas filas de ejemplo muestra la tapa. */
const MUESTRA = 3;

/**
 * Las columnas que hacen falta para contar y para dibujar.
 *
 * Se piden EXACTAMENTE éstas: traer la fila entera de 954 filas por dos números
 * es pagar el ancho de banda de una tabla completa para mostrar tres tarjetas.
 */
const CAMPOS_CONTEO = {
  id: true,
  estado: true,
  motivo: true,
  costoAnterior: true,
  productoBaseId: true,
  // SIN ESTA COLUMNA EL CONTADOR NO PUEDE VER LO QUE LA PERSONA DECIDIÓ.
  // `excluidaManual` es donde vive "dejala como está"; sin pedirla, cada fila
  // llegaba con el campo en `undefined` y la cola seguía contando 595 después de
  // sacar una. El botón parecía no hacer nada.
  excluidaManual: true,
  // SIN ESTA COLUMNA EL CONTADOR NO SABE QUÉ YA SE ESCRIBIÓ. Es la misma
  // familia de `excluidaManual`, dos comentarios más abajo: sin pedirla, cada
  // fila llega con el campo en `undefined`, `f?.aplicada === true` da false
  // siempre, y el resumen cuenta como "se actualizan" 361 costos que ya están
  // escritos.
  aplicada: true,
  // SIN ESTA COLUMNA EL CONTADOR PROMETE ESCRITURAS QUE NO OCURREN. Es la
  // tercera de la misma familia —`excluidaManual`, `aplicada` y ahora ésta— y la
  // que más caro salió: `aplicar` consulta por `seleccionada: true`, el contador
  // no la miraba, y el resultado decía "8 se actualizan" sobre una operación que
  // escribió cero. Medido: 361 listos contra 1 escrito en la importación 22.
  seleccionada: true,
  // ── LO QUE HACE FALTA PARA JUZGAR EL RANGO, Y ES TODO O NADA ────────────
  //
  // El porcentaje guardado, el rango congelado en la fila y las tres marcas que
  // dicen si una persona eligió ese costo sabiendo que quedaba afuera. Si
  // faltara cualquiera de ellas, `estaFueraDelRangoSinElegir` contestaría sobre
  // campos en `undefined` y el contador volvería a decir que un +1.008 % está
  // listo. Es el mismo defecto que costó la columna `excluidaManual` de acá
  // arriba, y por eso van juntas y con este comentario.
  diferenciaPct: true,
  aumentoEsperadoMinPct: true,
  aumentoEsperadoMaxPct: true,
  confirmadoEn: true,
  vinculadoEn: true,
  multiplicadorConfirmado: true,
  fueraDeRangoAceptadaEn: true,
  // EL COSTO QUE SALE DE LA LISTA. Lo pide `contarControl`, que agrupa por la
  // diferencia entre éste y `costoAnterior`. Sin la columna, las dos llegarían
  // con una en `undefined`, `compararConLaLista` contestaría `null` para todas y
  // el control diría "0 coinciden, 0 más bajo, 0 más alto" sobre una lista
  // entera — un resumen prolijo y completamente vacío.
  costoMaestroPropuesto: true,
};

export async function GET(req, context) {
  try {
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
    // `localId` entra porque la revalidación decide la PROPIEDAD DEL COSTO con la
    // ubicación desde la que se está operando, igual que aplicar. Sin él, el
    // resultado contaría como omitidas filas que desde acá sí se pueden escribir.
    const { grupoId, localId } = scope;

    const params = await context.params;
    const id = Number(params?.id);
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ ok: false, error: "Importación inválida." }, { status: 400 });
    }
    const url = new URL(req.url);
    // ── DESPUÉS DE UN TOQUE, SOLO LAS TARJETAS TOCADAS (2026-11-25) ──────
    //
    // Con `?productos=` las cuentas son las mismas, sobre la lista entera; de
    // las tarjetas viajan las pedidas y el orden de todas, y la pantalla las une
    // con las que ya tiene (`tarjetasTocadas.js`). Sin el parámetro, la
    // respuesta es la de siempre.
    const pedidos = productosPedidos(url.searchParams.get("productos"));

    // El grupo va en el WHERE junto al id: una importación de otro grupo no
    // existe para esta consulta, así que da 404 y no revela que existe.
    const cab = await prisma.importacionListaProveedor.findFirst({
      where: { id, grupoId, ...importacionDeProveedorPropioWhere(scope.localId, acceso.session.esAdmin) },
      select: {
        id: true,
        estado: true,
        createdAt: true,
        conciliadaEn: true,
        archivoNombre: true,
        aumentoEsperadoMinPct: true,
        aumentoEsperadoMaxPct: true,
        recargoPct: true,
        impuestoAdicionalPct: true,
        columnaPrecioElegida: true,
        descuentoAplicado: true,
        decisionDeLectura: true,
        // CON QUÉ LECTOR SE LEYÓ ESTA LISTA. Lo necesita la revalidación, que
        // tiene que preguntarle a la MISMA configuración que va a usar aplicar:
        // con la de otro proveedor, todas las filas saldrían omitidas —es lo que
        // pasó de verdad cuando acá había `CONFIG_ARCOR` fija—.
        parser: true,
        // PARA QUÉ SE SUBIÓ. Decide qué pantalla se dibuja: el resultado de
        // siempre o el del control. Sin la columna, `modoDeImportacion` contesta
        // ACTUALIZAR y una lista de control se vería como una que va a escribir
        // costos — con su botón de aplicar incluido.
        modo: true,
        // DÓNDE SE SUBIÓ: el alcance de la lista es lo que ve esa ubicación.
        localOperativoId: true,
        // Si el paquete 2 ya se calculó: una lista de antes se calcula al abrirla.
        puedenSerCalculadoEn: true,
        proveedor: { select: { id: true, nombre: true, parserListaId: true } },
      },
    });
    if (!cab) {
      return NextResponse.json({ ok: false, error: "Importación no encontrada." }, { status: 404 });
    }
    // Lo que ya se vinculó por su nombre —en otra lista o en un comprobante— y
    // esta lista no vio porque se concilió antes. Solo renglones libres, sin
    // escribir ningún costo. Ver `loYaVinculadoPorNombre.js`.
    await alcanzarLoYaVinculadoPorNombre(prisma, {
      importacionId: id,
      grupoId,
      depositoLocalId: await getDepositoIdDeGrupo(grupoId),
    });
    await asegurarPuedenSer(prisma, { ...cab, grupoId });

    // ── Los contadores, sobre TODAS las filas ────────────────────────────
    const paraContar = await prisma.importacionListaFila.findMany({
      where: { importacionId: id },
      select: CAMPOS_CONTEO,
    });
    // EL RANGO VIAJA AL CONTADOR. Sin él, una fila que quedó
    // LISTO_PARA_ACTUALIZAR con +1.008 % sobre un proveedor de 2 a 15 se contaba
    // como lista: el estado se congela al conciliar y `clasificarLinea` no mira
    // el rango. Es lo que hizo que la #5 mostrara "112 productos listos · Todos
    // aumentan entre +2,6 % y +1.008,5 %".
    const rangoDelProveedor = {
      minPct: numero(cab.aumentoEsperadoMinPct),
      maxPct: numero(cab.aumentoEsperadoMaxPct),
    };

    // ── LO QUE EL RECÁLCULO DE HOY VA A OMITIR, CON SUS DOS NÚMEROS ───────
    //
    // Hasta acá el contador decidía con lo que dice la FILA y nada más, y el
    // comentario de `seVaAEscribir` decía que lo demás "no se puede saber sin leer
    // los productos". Se puede: aplicar los lee. La #12 mostró lo que costaba no
    // hacerlo —la pantalla contaba 11, aplicar escribió 3— así que acá se hace la
    // misma revalidación que hace aplicar, con la misma función.
    const revision = await loQueElRecalculoVaAOmitir({ importacionId: id, grupoId, localId, cab });
    const conteo = contarResultado(paraContar, rangoDelProveedor, revision.ids);

    // ── CUÁNTOS PRODUCTOS SE ACTUALIZARON, CONTADOS SIN DUPLICADOS ──────
    //
    // En PRODUCTOS y no en filas, y con el mismo predicado que arma los grupos
    // del catálogo —`whereDelGrupo`— que es el que ya usa el historial. Contar
    // filas daría de más: dos filas del archivo pueden terminar en el mismo
    // producto, y el número de la tapa y el del detalle dirían cosas distintas.
    // El alcance de la lista: lo que ve la ubicación donde se subió, activo y
    // del proveedor (`alcanceDeLaListaWhere`, la misma del motor).
    const universoWhere = alcanceDeLaListaWhere({
      grupoId,
      localId: cab.localOperativoId,
      proveedorId: cab.proveedor.id,
      vinculados: await idsVinculadosDelProveedor(prisma, { grupoId, proveedorId: cab.proveedor.id }),
    });
    const productosActualizados = await prisma.productoBase.count({
      where: whereDelGrupo(GRUPO_PRODUCTO.ACTUALIZADO, {
        universoWhere,
        importacionId: id,
        proveedorId: cab.proveedor?.id,
        filtroCola: filtroDeLaCola(),
      }),
    });

    // ── CUÁNTOS PRODUCTOS TUYOS NO APARECEN EN ESTA LISTA ───────────────
    //
    // Es la mitad que faltaba del panorama, y es la que Emanuel no tenía en
    // ningún lado: la pantalla contaba las filas del archivo —incluidos los 554
    // productos que el proveedor vende y él no— y no decía nada sobre lo suyo
    // que el proveedor NO informó, que es lo que le va a quedar con el costo
    // viejo después de aplicar.
    //
    // Son los dos grupos de "sigue con el precio viejo": sin código guardado y
    // con código pero no traído. Los DISCONTINUADOS no entran: alguien ya dio de
    // baja ese vínculo, así que contarlos volvería a pedir por segunda vez una
    // decisión que ya se tomó.
    const tuyosQueNoAparecen = await prisma.productoBase.count({
      where: {
        OR: GRUPOS_PRECIO_VIEJO.map((g) =>
          whereDelGrupo(g, {
            universoWhere,
            importacionId: id,
            proveedorId: cab.proveedor?.id,
            filtroCola: filtroDeLaCola(),
          })
        ),
      },
    });

    // ── TUS PRODUCTOS, CON LO QUE LES PASA ───────────────────────────────
    //
    // La revisión arranca de acá desde el 2026-10-23 (`tusProductos.js`). El
    // universo es el MISMO de arriba (`universoWhere`), y
    // "cambia" se decide con las mismas omisiones que el número del botón de
    // aplicar: si salieran de otra consulta, una tarjeta podría decir «Cambia»
    // sobre algo que aplicar no toca.
    const productosDelProveedor = await prisma.productoBase.findMany({
      where: universoWhere,
      orderBy: { nombre: "asc" },
      select: {
        id: true,
        nombre: true,
        precio_costo: true,
        // Para el buscador, que busca tus productos por nombre o por código.
        codigo_barra: true,
        codigo_barra_secundario: true,
        // Quién administra su costo: decide desde dónde se trabaja la lista.
        creadoEnLocalId: true,
        // Sus tres lugares de proveedor: un confirmado del paquete 2 dice con
        // qué proveedor estaba antes ("Sumado a Dab · antes de Arcor").
        proveedor_id: true,
        proveedor2_id: true,
        proveedor3_id: true,
        proveedor: { select: { nombre: true } },
        proveedor2: { select: { nombre: true } },
        proveedor3: { select: { nombre: true } },
        filasImportacionLista: {
          where: { importacionId: id },
          orderBy: { filaExcel: "asc" },
          select: {
            ...CAMPOS_CONTEO,
            codigoCrudo: true,
            descripcionProveedor: true,
            precioConIva: true,
            unidadesPorBulto: true,
            contenidoMl: true,
          },
        },
      },
    });
    const noVienen = await prisma.productoQueNoVieneEnLaLista.findMany({
      where: { importacionId: id, grupoId },
      select: { productoBaseId: true },
    });
    // ── LOS DOS PAQUETES (Emanuel, 2026-10-24) ───────────────────────────
    //
    // Lo sumado a ESTA lista desde "Pueden ser de…" es el paquete 2 aunque ya
    // tenga a Dab en un lugar: va a «Confirmados», y el paquete 1 no lo
    // muestra. En la próxima lista ya es de Dab y entra al 1, porque la
    // anotación es de esta lista.
    const sumados = await prisma.productoSumadoALaLista.findMany({
      where: { importacionId: id, grupoId },
      select: { productoBaseId: true, lugarDelProveedor: true },
    });
    const sumadoPorProducto = new Map(sumados.map((s) => [s.productoBaseId, s]));
    const delPaquete1 = productosDelProveedor.filter((p) => !sumadoPorProducto.has(p.id));
    const confirmadosDelPaquete2 = productosDelProveedor.filter((p) => sumadoPorProducto.has(p.id));
    // ── DESDE DÓNDE SE TRABAJA ESTA LISTA (Emanuel, 2026-10-24) ──────────
    //
    // La abrió desde un local, vinculó, eligió la lectura, tocó «Usar» y recién
    // ahí le dijeron que desde ahí no. La respuesta se sabe al abrir: es el
    // dueño del costo de tus productos de este proveedor, con la misma regla
    // que `confirmar` y `aplicar` (`localPropietarioDelCosto`).
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
    const dueno = quienAdministraLosCostos(productosDelProveedor, depositoLocalId);
    const puedeCambiarCostos = dueno === null || dueno === Number(localId);
    const ubicacionDeLosCostos =
      dueno === null
        ? null
        : await prisma.local.findUnique({ where: { id: dueno }, select: { id: true, nombre: true, es_deposito: true } });

    // Las dos tarjetas —paquete 1 y confirmados del 2— salen de la MISMA
    // cuenta (`tusProductosDeLaLista`), con las mismas lecturas y omisiones:
    // «✓ Usar», la cuenta y el porcentaje no pueden decir distinto en una y otra.
    const noVienenSet = new Set(noVienen.map((n) => n.productoBaseId));
    const abierta = esImportacionAbierta(cab.estado);
    // ── LAS LECTURAS QUE HACEN FALTA ─────────────────────────────────────
    //
    // Leer una fila es lo caro de esta ruta: la fila entera, su producto y la
    // cuenta de cada lectura posible. Abriendo, se leen todas: todas se
    // dibujan. Después de un toque se dibujan solo las pedidas, y de las demás
    // importa nada más en qué estado caen —los chips y la barra—, y la lectura
    // solo puede mover el estado de una que el motor deja PARA REVISAR
    // (`tusProductosDeLaLista`: «mismo precio» y la del kilo nacen de ahí). Así
    // que se leen las pedidas y las que están para revisar, con la MISMA
    // función que decide el estado.
    const productosALeer = pedidos
      ? productosDelProveedor.filter(
          (p) =>
            pedidos.has(p.id) ||
            estadoDeTuProducto({
              filas: p.filasImportacionLista,
              rango: rangoDelProveedor,
              omitidas: revision.ids,
              noViene: noVienenSet.has(p.id),
              abierta,
            }).estado === ESTADO_TU_PRODUCTO.REVISAR
        )
      : productosDelProveedor;
    const comunes = {
      rango: rangoDelProveedor,
      omitidas: revision.ids,
      noVienen: noVienenSet,
      lecturaPorFila: await lecturasDeTusFilas({
        importacionId: id,
        grupoId,
        productos: productosALeer,
        cab,
        rango: rangoDelProveedor,
        operandoEnLocalId: Number(localId),
        depositoLocalId,
      }),
      abierta,
      puedeCambiarCostos,
      // Para el cartel: "Dab suele aumentar entre 0 % y 12 %".
      proveedor: cab.proveedor?.nombre ?? null,
      // Sin `sugerencias` desde el 2026-11-05: el "¿Es …?" era para la tarjeta
      // de un producto sin renglón, y esas tarjetas ya no se dibujan
      // (`tusProductosDeLaLista`).
    };
    const tusProductos = tusProductosDeLaLista({
      ...comunes,
      productos: delPaquete1.map((p) => ({ ...p, filas: p.filasImportacionLista })),
    });
    const confirmados = tusProductosDeLaLista({
      ...comunes,
      productos: confirmadosDelPaquete2.map((p) => ({ ...p, filas: p.filasImportacionLista })),
      sumados: new Map(
        confirmadosDelPaquete2.map((p) => [
          p.id,
          { antes: proveedoresDeAntes(p, sumadoPorProducto.get(p.id), cab.proveedor?.id) },
        ])
      ),
    });

    // «POR CONFIRMAR»: las propuestas guardadas, con el `where` único
    // (`porConfirmarWhere`, el mismo del listado). Con la lista cerrada no se
    // ofrecen: ya no se le suma nada.
    const porConfirmar = esImportacionAbierta(cab.estado)
      ? await prisma.productoQuePuedeSerDeLaLista.findMany({
          where: porConfirmarWhere({ importacionId: id, proveedorId: cab.proveedor?.id }),
          orderBy: { productoBase: { nombre: "asc" } },
          select: {
            productoBaseId: true,
            productoBase: {
              select: {
                nombre: true,
                proveedor: { select: { nombre: true } },
                proveedor2: { select: { nombre: true } },
                proveedor3: { select: { nombre: true } },
              },
            },
            fila: {
              select: {
                id: true,
                codigoCrudo: true,
                descripcionProveedor: true,
                precioConIva: true,
                unidadesPorBulto: true,
                contenidoMl: true,
              },
            },
          },
        })
      : [];

    // ── La muestra: tres de las que se van a actualizar ──────────────────
    // `excluidaManual: false` en los dos: una fila que el motor dejó lista y que
    // después alguien excluyó a mano NO se va a aplicar, así que no puede
    // aparecer entre "algunos de los que se actualizan" ni estirar el rango de
    // aumentos que la tarjeta grande promete.
    const muestra = await prisma.importacionListaFila.findMany({
      where: { importacionId: id, estado: ESTADO_LINEA.LISTO_PARA_ACTUALIZAR, excluidaManual: false },
      orderBy: { filaExcel: "asc" },
      take: MUESTRA,
      select: {
        id: true,
        descripcionProveedor: true,
        codigoCrudo: true,
        costoAnterior: true,
        costoMaestroPropuesto: true,
        diferenciaPct: true,
        productoBase: { select: { nombre: true } },
      },
    });

    // ── EL RANGO DE LOS LISTOS SALE DEL MISMO CONTEO, NO DE OTRA CONSULTA ──
    //
    // Acá había un `aggregate` aparte que pedía min y max de `diferenciaPct`
    // sobre `estado = LISTO_PARA_ACTUALIZAR`. Eran DOS respuestas a la misma
    // pregunta —cuáles son los listos— y se separaron: el contador ya sacaba de
    // los listos a las que quedaron fuera del rango sin que nadie las eligiera,
    // y este agregado las seguía incluyendo. El número grande decía 112 y el
    // renglón de abajo seguía diciendo "+1.008,5 %".
    //
    // Ahora `contarResultado` devuelve el rango de las filas que contó como
    // listas, así que el texto no puede hablar de filas que el número no cuenta.
    const motivoPedido = url.searchParams.get("motivo");
    let cola = null;
    if (motivoPedido && Object.values(MOTIVO_REVISION).includes(motivoPedido)) {
      cola = await armarCola({ id, motivo: motivoPedido, url, cabecera: cab });
    }
    // Cómo se nombra la columna en los avisos: el título, o sin título (un PDF
    // sin encabezado) dónde está y qué dice en un renglón. Nunca «».
    const nombreColumna = await nombreDeLaColumnaDeLaLista(prisma, { importacionId: id, lectura: cab.decisionDeLectura });

    return NextResponse.json({
      ok: true,
      cabecera: {
        id: cab.id,
        estado: cab.estado,
        proveedor: cab.proveedor,
        archivoNombre: cab.archivoNombre,
        leidaEn: cab.conciliadaEn ?? cab.createdAt,
        // Cuándo se SUBIÓ, que es lo que dice la tarjeta de arriba. No hay una
        // columna con la fecha de la lista misma: el archivo no la trae aparte.
        subidaEn: cab.createdAt,
        productosActualizados,
        tuyosQueNoAparecen,
        rango: {
          minPct: numero(cab.aumentoEsperadoMinPct),
          maxPct: numero(cab.aumentoEsperadoMaxPct),
        },
        // PARA QUÉ SE SUBIÓ, y si hubo que corregirlo. El aviso se DEDUCE de lo
        // guardado en vez de haberse persistido: un control elegido a mano queda
        // con el rango en null y uno que salió de un 0 a 0 queda con 0 y 0. Así
        // el aviso sigue estando una semana después, sin una columna más.
        modo: modoDeImportacion(cab),
        avisoDeModo: fueUnCeroACeroConvertido(cab) ? AVISO_CERO_A_CERO : null,
        // ── LA QUE QUEDÓ ATRAPADA EN EL DEFECTO VIEJO ────────────────────
        //
        // Una importación leída ANTES de esta tanda con el rango en 0 a 0: el
        // motor no pudo elegir la columna y dejó todo para revisar. No se
        // arregla sola —habría que volver a conciliar— así que se avisa cuando
        // alguien la abre y se le ofrece pasarla a control.
        // Si desde la ubicación activa se pueden cambiar costos, y si no, cuál es
        // la que los administra: la pantalla lo avisa arriba y ofrece pasarse.
        costos: {
          puedeCambiar: puedeCambiarCostos,
          ubicacion: ubicacionDeLosCostos
            ? {
                localId: ubicacionDeLosCostos.id,
                nombre: ubicacionDeLosCostos.nombre,
                esDeposito: ubicacionDeLosCostos.es_deposito === true,
              }
            : null,
        },
        quedoAtrapada: quedoAtrapadaEnElCeroACero(cab),
        avisoAtrapada: quedoAtrapadaEnElCeroACero(cab) ? AVISO_QUEDO_ATRAPADA : null,
      },
      // ── LOS TRES GRUPOS DEL CONTROL ──────────────────────────────────
      //
      // Van SIEMPRE, aunque la lista sea de actualizar, y en ese caso dan cero:
      // es la misma regla que ya sigue `resumirEstados` —devolver todas las
      // claves para que la pantalla no tenga que preguntar si existen—.
      control: contarControl(paraContar),
      lectura: cab.decisionDeLectura ? { ...cab.decisionDeLectura, nombreColumna } : null,
      conteo: {
        ...conteo,
        cierra: resultadoCierra(conteo),
        orden: ORDEN_MOTIVOS,
      },
      // ── LAS QUE APLICAR VA A OMITIR, CON QUÉ LES PASA ──────────────────
      //
      // El número ya sale de `conteo.omitidasAlAplicar`; esto es el detalle que
      // hace falta para poder decirlo en criollo. Va la propuesta guardada y la
      // recalculada de HOY, que es exactamente la diferencia que causa la
      // omisión: sin los dos números, "el costo da distinto" obliga a abrir la
      // fila para saber distinto de qué.
      //
      // `PROPUESTA_DIFERENTE` viaja aparte de las demás porque es la única que
      // tiene una salida propia —volver a leer esas filas— y porque es la que se
      // comió las 8 de la #12 en silencio.
      omitidasAlAplicar: {
        total: revision.omitidas.length,
        porMotivo: Object.entries(revision.porMotivo)
          .map(([motivo, cantidad]) => ({ motivo, cantidad, texto: textoOmision(motivo) }))
          .sort((a, b) => b.cantidad - a.cantidad),
        propuestaDiferente: omitidasPorMotivo(revision, MOTIVO_OMISION.PROPUESTA_DIFERENTE).map((o) => ({
          filaId: o.filaId,
          filaExcel: o.filaExcel,
          nombre: o.nombre,
          costoGuardado: o.costoGuardado,
          costoRecalculado: o.costoRecalculado,
          costoActual: o.costoActual,
          // EN CUÁNTO DIFIEREN. Lo calcula la misma función que decidió frenar,
          // así que el cartel no puede decir un número distinto del que tomó la
          // decisión. Restarlo en la pantalla sería la segunda cuenta.
          diferencia: o.diferencia ?? null,
        })),
      },
      variacion: conteo.rangoDeLosListos,
      // PAQUETE 1, "Tus productos de Dab": sin lo sumado a esta lista.
      // Después de un toque, solo las tarjetas pedidas y el orden de todas.
      tusProductos: pedidos ? { ...soloLasPedidas(tusProductos.items, pedidos), conteo: tusProductos.conteo } : tusProductos,
      // PAQUETE 2, "Pueden ser de Dab". `conteo` de arriba —«Para aplicar», sin
      // tildar— cuenta las filas de la lista entera: es de los DOS paquetes.
      puedenSer: {
        porConfirmar: porConfirmar.map((p) => ({
          productoBaseId: p.productoBaseId,
          nombre: p.productoBase?.nombre ?? "",
          proveedoresDeHoy: textoDeProveedoresDeHoy([
            p.productoBase?.proveedor?.nombre,
            p.productoBase?.proveedor2?.nombre,
            p.productoBase?.proveedor3?.nombre,
          ]),
          renglon: renglonDeLaHoja(p.fila),
        })),
        ...(pedidos
          ? (({ items, orden }) => ({ confirmados: items, ordenConfirmados: orden }))(soloLasPedidas(confirmados.items, pedidos))
          : { confirmados: confirmados.items }),
        conteo: { porConfirmar: porConfirmar.length, confirmados: confirmados.items.length },
      },
      muestra: muestra.map((f) => ({
        id: f.id,
        nombre: f.productoBase?.nombre || f.descripcionProveedor,
        codigo: f.codigoCrudo,
        costoAnterior: numero(f.costoAnterior),
        costoNuevo: numero(f.costoMaestroPropuesto),
        variacionPct: numero(f.diferenciaPct),
      })),
      cola,
    });
  } catch (e) {
    console.error("[listas/resultado]", e);
    return NextResponse.json(
      { ok: false, error: "No se pudo leer el resultado de esta lista. Probá de nuevo." },
      { status: 500 }
    );
  }
}

/**
 * La cola de un grupo de revisión, paginada.
 *
 * ── POR QUÉ SE FILTRA EN MEMORIA Y NO EN EL WHERE ───────────────────────────
 *
 * Porque el grupo no es una columna: sale de mirar el estado, el motivo Y el
 * costo juntos —`FACTOR_DUDOSO` con costo cero es otro grupo que `FACTOR_DUDOSO`
 * con costo—. Escribir esa condición como SQL sería tener la regla en dos
 * idiomas, y el día que cambie una sola quedaría la cola diciendo un número y el
 * chip de arriba otro.
 *
 * El costo de traerlas es acotado y medido: son las filas PARA REVISAR, no las
 * 954. En la lista más grande de las cuatro son 115.
 */
async function armarCola({ id, motivo, url, cabecera }) {
  const { page, pageSize, skip, take } = paginacion({
    page: url.searchParams.get("page"),
    pageSize: url.searchParams.get("pageSize"),
  });

  // ── LAS "LISTAS" TAMBIÉN SON CANDIDATAS, Y ES EL ARREGLO DE LA #5 ───────
  //
  // Acá se descartaba en la base todo lo que estuviera LISTO_PARA_ACTUALIZAR. El
  // contador dejó de contar como listas a las que quedaron fuera del rango sin
  // que nadie las eligiera, así que con el filtro viejo esas filas no aparecían
  // en ningún lado: ni entre los listos ni en la cola. La pantalla habría dicho
  // "41 para revisar" y al abrir la cola habría mostrado 40.
  //
  // El que decide sigue siendo `motivoDeRevision`, que es el mismo que usa el
  // contador y ahora recibe el mismo rango. Dos respuestas a la misma pregunta
  // es como el resumen y la cola se separan.
  const candidatas = await prisma.importacionListaFila.findMany({
    where: {
      importacionId: id,
      estado: { not: ESTADO_LINEA.SIN_CAMBIOS },
      // LO QUE LA PERSONA YA RESOLVIÓ SE VA DE LA COLA, Y SE FILTRA EN LA BASE.
      // `ESTADO_LINEA.EXCLUIDO` no sirve para esto: está en el enum y nada lo
      // escribe nunca. Lo que se escribe es `excluidaManual`.
      excluidaManual: false,
    },
    orderBy: { filaExcel: "asc" },
    select: {
      id: true,
      estado: true,
      motivo: true,
      costoAnterior: true,
      productoBaseId: true,
      excluidaManual: true,
      diferenciaPct: true,
      aumentoEsperadoMinPct: true,
      aumentoEsperadoMaxPct: true,
      confirmadoEn: true,
      vinculadoEn: true,
      multiplicadorConfirmado: true,
      fueraDeRangoAceptadaEn: true,
    },
  });
  const rangoDelProveedor = {
    minPct: numero(cabecera?.aumentoEsperadoMinPct),
    maxPct: numero(cabecera?.aumentoEsperadoMaxPct),
  };
  const delGrupo = candidatas.filter((f) => motivoDeRevision(f, rangoDelProveedor) === motivo);
  const ids = delGrupo.slice(skip, skip + take).map((f) => f.id);

  const filas = ids.length === 0 ? [] : await prisma.importacionListaFila.findMany({
    where: { id: { in: ids } },
    orderBy: { filaExcel: "asc" },
    select: {
      id: true,
      filaExcel: true,
      hojaNombre: true,
      codigoCrudo: true,
      descripcionProveedor: true,
      unidadProveedor: true,
      unidadesPorBulto: true,
      precioConIva: true,
      descuentoPct: true,
      costoAnterior: true,
      precioConRecargo: true,
      costoMaestroPropuesto: true,
      diferencia: true,
      diferenciaPct: true,
      estado: true,
      motivo: true,
      excluidaManual: true,
      confirmadoEn: true,
      productoBaseId: true,
      sugerenciaProductoBaseId: true,
      productoBase: { select: { id: true, nombre: true, precio_costo: true, factor_pack: true, unidad_medida: true } },
    },
  });

  // EL PRODUCTO SUGERIDO SE BUSCA APARTE: `sugerenciaProductoBaseId` es un
  // escalar y NO tiene relación en el schema —se guarda como dato, no como
  // vínculo, porque nadie la confirmó—. Pedirla en el `select` compilaría igual y
  // fallaría recién contra Postgres.
  const idsSugeridos = [...new Set(filas.map((f) => f.sugerenciaProductoBaseId).filter(Boolean))];
  const sugeridos = idsSugeridos.length === 0 ? [] : await prisma.productoBase.findMany({
    where: { id: { in: idsSugeridos } },
    select: { id: true, nombre: true, precio_costo: true },
  });
  const sugeridoPorId = new Map(sugeridos.map((p) => [p.id, p]));

  const rango = {
    minPct: numero(cabecera.aumentoEsperadoMinPct),
    maxPct: numero(cabecera.aumentoEsperadoMaxPct),
  };
  const recargoPct = numero(cabecera.recargoPct) ?? 0;
  const impuestoAdicionalPct = numero(cabecera.impuestoAdicionalPct);
  // El MISMO enumerador con el que se conciliaron las filas y con el que el
  // endpoint de confirmar las va a aceptar. Con otro, la pantalla ofrecería un
  // costo que después no se puede confirmar.
  const reg = resolverParserDeProveedor(cabecera.proveedor);
  const lecturasPosibles = reg.ok ? reg.config?.lecturasPosibles ?? null : null;

  return {
    motivo,
    total: delGrupo.length,
    paginacion: { page, pageSize, paginas: Math.max(1, Math.ceil(delGrupo.length / pageSize)), total: delGrupo.length },
    // TODOS los ids del grupo, no solo los de la página: el botón "dejar los N
    // como están" actúa sobre el grupo entero, y pedirle a la pantalla que
    // pagine para juntarlos sería N llamadas para una sola acción.
    ids: delGrupo.map((f) => f.id),
    filas: filas.map((f) => ({
      id: f.id,
      filaExcel: f.filaExcel,
      donde: f.hojaNombre || null,
      codigo: f.codigoCrudo,
      nombre: f.productoBase?.nombre || f.descripcionProveedor,
      nombreEnElArchivo: f.descripcionProveedor,
      costoAnterior: numero(f.costoAnterior),
      diceLaLista: numero(f.precioConIva),
      descuentoPct: numero(f.descuentoPct),
      costoPropuesto: numero(f.costoMaestroPropuesto),
      variacionPct: numero(f.diferenciaPct),
      estado: f.estado,
      motivo: f.motivo,
      excluida: f.excluidaManual === true,
      confirmada: f.confirmadoEn !== null,
      productoBaseId: f.productoBaseId,
      factorPack: f.productoBase?.factor_pack ?? null,
      // LAS LECTURAS POSIBLES, que es lo que la pantalla ofrece como "Usar $X".
      // Salen de `hipotesisDeFila`, que es la misma función que usa el panel de
      // decisión: si la pantalla armara su propia cuenta, podría ofrecer un
      // costo que después el servidor no acepta confirmar.
      lecturas: lecturasDe({ fila: f, rango, recargoPct, impuestoAdicionalPct, lecturasPosibles }),
      sugerencia: sugeridoPorId.has(f.sugerenciaProductoBaseId)
        ? {
            productoBaseId: f.sugerenciaProductoBaseId,
            nombre: sugeridoPorId.get(f.sugerenciaProductoBaseId).nombre,
            costoActual: numero(sugeridoPorId.get(f.sugerenciaProductoBaseId).precio_costo),
          }
        : null,
    })),
  };
}

function numero(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * LA LECTURA QUE MUESTRA CADA TARJETA, que es la que «✓ Usar» acepta.
 *
 * Con la fila ENTERA y el producto con el `select` de `confirmar`: son las dos
 * cosas que `analizarFila` mira, y con menos campos la lectura que se ofrece acá
 * podría no ser la que `confirmar` reconoce. Solo las filas de TUS productos —
 * las que dibujan una tarjeta—, no las 1.546 del archivo.
 *
 * Una lista de control no confirma nada desde la tarjeta, y una cerrada
 * tampoco: ahí no se lee nada y la tarjeta muestra lo guardado.
 *
 * @returns Map filaId → `{ lectura, delPropuesto, confirmable }`
 */
async function lecturasDeTusFilas({ importacionId, grupoId, productos, cab, rango, operandoEnLocalId, depositoLocalId }) {
  const porFila = new Map();
  if (modoDeImportacion(cab) === MODO_LISTA.CONTROLAR || !esImportacionAbierta(cab.estado)) return porFila;
  const ids = productos.flatMap((p) => p.filasImportacionLista.map((f) => f.id));
  if (ids.length === 0) return porFila;
  const filas = await prisma.importacionListaFila.findMany({
    where: { id: { in: ids }, importacionId },
    include: { productoBase: { select: CAMPOS_PRODUCTO_PARA_LEER } },
  });
  // La caja que dijo una persona arma su lectura acá también: es lo que hace
  // que la tarjeta muestre "$ 800,45 × 24" después de contestar.
  const cajas = await cargarLecturasRecordadas(prisma, {
    grupoId,
    proveedorId: cab.proveedor?.id,
    productoBaseIds: filas.map((f) => f.productoBaseId),
  });
  for (const fila of filas) {
    if (!fila.productoBase) continue;
    const { lecturas, confirmable, admiteCaja, admiteKilos, porKilo, cajaDelCatalogo } = lecturasDeLaFila({
      fila,
      producto: conLoRecordado(fila.productoBase, cajas.get(fila.productoBaseId)),
      cab,
      rango,
      operandoEnLocalId,
      depositoLocalId,
    });
    // Dos: la que se ELIGE para revisar —«Usar» la acepta— y la del costo que la
    // fila ya propone, que es la cuenta de las que no se revisan. Y si este
    // lector puede preguntar cuántas trae la caja, para cuando no hay ninguna.
    // Y lo mismo con los kilos de la pieza, si el producto guarda por kilo.
    porFila.set(fila.id, {
      lectura: lecturaElegida({ lecturas, fila }),
      delPropuesto: lecturaDelPropuesto({ lecturas, fila }),
      confirmable,
      admiteCaja,
      admiteKilos,
      porKilo,
      // Con la caja del catálogo, la pregunta es de cuántas unidades es el
      // precio de la lista, no cuántas trae la caja (DYSSA, 2026-11-04).
      cajaDelCatalogo,
    });
  }
  return porFila;
}

/**
 * LAS FILAS QUE APLICAR VA A OMITIR HOY, CON EL MOTIVO Y LOS DOS NÚMEROS.
 *
 * ── POR QUÉ ESTA PANTALLA TAMBIÉN REVALIDA ────────────────────────────────
 *
 * Porque es la que muestra el número grande y el botón, y los dos prometían
 * escrituras que aplicar después no hacía. Medido en producción, importación #12:
 * "11 se actualizan · Aplicar los 11 precios", y aplicar escribió 3. Las otras 8
 * salieron OMITIDAS con PROPUESTA_DIFERENTE y nadie se enteró — el aviso de
 * después daba el total y no el detalle, y la pantalla no volvía a decir nada.
 *
 * ── LAS TRES CONSULTAS SON LAS DE APLICAR, NO UNAS PARECIDAS ──────────────
 *
 * El `where` de las filas —`seleccionada: true, aplicada: false`—, la fila
 * ENTERA sin `select` y el `select` del producto salen de la misma ruta que
 * escribe. Ésa es la parte que no se puede aproximar: una fila traída con menos
 * campos llega con `undefined` en los que las guardas miran, y la revalidación
 * contestaría distinto de como va a contestar al aplicar. Es el defecto que este
 * módulo ya pagó tres veces, y acá lo pagaría al revés: diciendo que una fila se
 * va a omitir cuando se va a escribir.
 *
 * NO ESCRIBE NADA y no falla la pantalla: si algo sale mal, se contesta que no se
 * averiguó —`ids: null`— y el contador vuelve a ser el techo de antes. Una
 * revalidación que no se pudo hacer no puede dejar el resultado sin dibujar.
 */
async function loQueElRecalculoVaAOmitir({ importacionId, grupoId, localId, cab }) {
  const vacio = { ids: null, omitidas: [], porMotivo: {} };
  try {
    // Una lista de control no escribe nada, así que no hay nada que revalidar: la
    // revalidación contestaría LISTA_DE_CONTROL para TODAS las filas y la pantalla
    // del control mostraría un aviso de omisiones sobre algo que nunca iba a
    // escribir. Es el mismo corte que hace la ruta de aplicar, por el mismo
    // motivo.
    if (modoDeImportacion(cab) === MODO_LISTA.CONTROLAR) return vacio;

    const reg = resolverParserPorId(cab.parser);
    if (!reg.ok) return vacio;

    const filas = await prisma.importacionListaFila.findMany({
      where: { importacionId, seleccionada: true, aplicada: false },
      orderBy: { filaExcel: "asc" },
    });
    if (filas.length === 0) return { ids: new Set(), omitidas: [], porMotivo: {} };

    const baseIds = [...new Set(filas.map((f) => f.productoBaseId).filter((x) => x !== null))];
    const productos = baseIds.length
      ? await prisma.productoBase.findMany({
          where: { id: { in: baseIds }, grupoId },
          select: CAMPOS_PRODUCTO_PARA_REVALIDAR,
        })
      : [];
    // La caja recordada, como en aplicar: si acá faltara, el resultado contaría
    // como omitida una fila que aplicar sí escribe.
    const cajas = await cargarLecturasRecordadas(prisma, {
      grupoId,
      proveedorId: cab.proveedor?.id,
      productoBaseIds: baseIds,
    });
    const porId = new Map(productos.map((p) => [p.id, conLoRecordado(p, cajas.get(p.id))]));

    const revision = revisarAntesDeAplicar({
      filas,
      productoDe: (f) => (f.productoBaseId === null ? null : porId.get(f.productoBaseId) ?? null),
      contexto: {
        operandoEnLocalId: Number(localId),
        depositoLocalId: await getDepositoIdDeGrupo(grupoId),
        cabecera: cab,
      },
      config: { ...reg.config, impuestoAdicionalPct: numero(cab.impuestoAdicionalPct) },
      recargoPct: Number(cab.recargoPct),
    });

    return {
      ids: new Set(revision.idsOmitidas),
      omitidas: revision.omitidas,
      porMotivo: revision.porMotivo,
    };
  } catch (e) {
    // Se registra con su detalle y no se traga: si esto falla seguido, el contador
    // volvió a ser el techo viejo y hay que enterarse por el log, no por la #12.
    console.error("[listas/resultado] no se pudo revalidar lo que aplicar va a omitir:", e);
    return vacio;
  }
}

/**
 * Las lecturas posibles de una fila, con su porcentaje contra el costo de hoy.
 *
 * Sale de `analizarFila`, que es la misma que usa el panel de decisión y la que
 * el endpoint de confirmar consulta para aceptar o rechazar. Calcularlas acá por
 * separado dejaría a la pantalla ofreciendo un "Usar $X" que el servidor después
 * no reconoce.
 */
function lecturasDe({ fila, rango, recargoPct, impuestoAdicionalPct, lecturasPosibles }) {
  if (!fila.productoBase) return [];
  const analisis = analizarFila({
    fila,
    base: baseParaHelpers({
      unidadMedida: fila.productoBase.unidad_medida,
      factorPack: fila.productoBase.factor_pack,
      precioCostoActual: fila.productoBase.precio_costo,
    }),
    recargoPct,
    rango,
    impuestoAdicionalPct,
    lecturasPosibles,
  });
  return (analisis.evaluadas ?? []).map((h) => ({
    clave: h.clave,
    costoNuevo: numero(h.costoNuevo),
    multiplicador: h.multiplicador ?? 1,
    variacionPct: numero(h.variacionPct),
    estado: h.estado,
    absurda: h.absurda === true,
    detalle: h.detalle ?? null,
    origenCantidad: h.origenCantidad ?? null,
    recomendada: analisis.recomendada === h.clave,
  }));
}
