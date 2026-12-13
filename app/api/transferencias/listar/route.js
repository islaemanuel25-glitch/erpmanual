// app/api/transferencias/listar/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveVistaOperativa } from "@/lib/grupos";
import { inicioDiaArgentina, finDiaArgentina } from "@/lib/fechas/rangoArgentina";
// Agregados del período. Viven en lib/ —puros, sin Prisma— para que la regla que
// importa se pueda probar: TODO agregado se calcula sobre el barrido completo,
// nunca sobre `items`, que es solo la página visible. El mismo módulo lo usa
// /api/transferencias/por-destino, así que las dos pantallas no pueden divergir.
import {
  importeDeDetalle,
  importeDeDetalleCentavos,
  cantidadesDeDetalle,
  desdeCentavos,
  resumenPorEstado,
  productosMasTransferidos,
  recortarPeriodo,
  soloOperativas,
  MAX_TRANSFERENCIAS,
  MAX_PRODUCTOS,
} from "@/lib/transferencias/agregadosPeriodo";
import { origenEsDepositoDe, SELECT_DE_VALORIZACION } from "@/lib/transferencias/costoTransferencia";

const PAGE_SIZE = 25;

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, items: [], total: 0, totalPages: 1, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "transferencias.ver");
    if (!perm.ok) {
      return NextResponse.json(
        { ok: false, items: [], total: 0, totalPages: 1, error: perm.error },
        { status: perm.status }
      );
    }

    // Vista operativa por UBICACIÓN (antes: sin localId no filtraba → veía TODOS
    // los grupos). No-admin → su local; admin → contexto (local o global explícito
    // del grupo activo); admin sin contexto → 409.
    const vista = await resolveVistaOperativa(req);
    if (vista.error) {
      return NextResponse.json(
        { ok: false, items: [], total: 0, totalPages: 1, error: vista.error, needsContexto: vista.needsContexto },
        { status: vista.status }
      );
    }

    const { searchParams } = new URL(req.url);

    const page = Math.max(Number(searchParams.get("page") || 1), 1);
    const estado = searchParams.get("estado") || "";
    const fechaDesde = searchParams.get("fechaDesde") || "";
    const fechaHasta = searchParams.get("fechaHasta") || "";
    // ¿Se piden los totales del período? Son el barrido entero —hasta
    // MAX_TRANSFERENCIAS con su detalle—, la consulta más pesada de la ruta.
    // Van en la página 1 o con `totales=1`; las demás páginas traen solo sus
    // filas. El 2026-12-10 el chat pidió muchas páginas a la vez, cada una con
    // su barrido, y se llevó las conexiones del POS. La pantalla pide
    // `totales=1` siempre: vuelve del detalle a la página en la que estaba.
    const conTotales = page === 1 || searchParams.get("totales") === "1";

    const where = {};

    if (estado) where.estado = estado;

    // La UI manda días calendario (YYYY-MM-DD) tal como los ve el usuario. Hay
    // que convertirlos a límites de día ARGENTINO, no del proceso: el contenedor
    // corre en UTC, así que `new Date(fechaHasta + "T23:59:59")` cortaba a las
    // 20:59:59 hora argentina y escondía todo lo enviado entre las 21:00 y la
    // medianoche —una transferencia de las 22:19 del 30/07 caía en el 31/07 UTC
    // y no aparecía filtrando por el 30/07—.
    const desde = inicioDiaArgentina(fechaDesde);
    const hasta = finDiaArgentina(fechaHasta);
    if (desde || hasta) {
      where.fechaEnvio = {};
      if (desde) where.fechaEnvio.gte = desde;
      if (hasta) where.fechaEnvio.lte = hasta;
    }

    // Filtro por PARTICIPACIÓN (origen o destino), acotado a la vista.
    if (vista.modo === "GLOBAL") {
      where.OR = [
        { origenId: { in: vista.localIds } },
        { destinoId: { in: vista.localIds } },
      ];
    } else {
      where.OR = [{ origenId: vista.localId }, { destinoId: vista.localId }];
    }

    // Selección mínima para valorizar un remito. Se usa dos veces: en la página
    // visible y en el agregado del período, así las dos suman exactamente lo
    // mismo con las mismas reglas.
    const selectValorizacion = {
      cantidad: true,
      recibido: true,
      // Las sueltas son parte de lo recibido: sin ellas `cantidadesDeDetalle`
      // las lee como 0 y la fila marca un faltante que no existe.
      recibidoUnidadesSueltas: true,
      precioCosto: true,
      unidadEnviada: true,
      // ── EL SNAPSHOT DE PRESENTACIÓN ─────────────────────────────────────
      //
      // Es lo que fija en qué presentación salió la mercadería. Sin él,
      // `valorizarLineaDelRemito` la reconstruye desde los campos crudos —y
      // para el importe ENVIADO hoy da el mismo número, está medido—; lo que
      // se pide acá es que el reporte lea la presentación REGISTRADA y no una
      // reconstrucción que coincide. Es la misma razón por la que existen los
      // cuatro del fiambre de acá abajo, con una diferencia honesta: aquéllos
      // cambian el importe y éstos no. Cambian la fuente.
      presentacionEnvio: true,
      cantidadPresentada: true,
      factorPresentacion: true,
      sueltasEnviadas: true,
      pesoPiezaKg: true,
      // La presentación con la que se valorizó el precio de la línea: sin ella
      // la valorización lanza, no cae a la ficha.
      ...SELECT_DE_VALORIZACION,
      // `productoId` y los dos nombres alimentan "Productos más transferidos".
      // El join a producto→base YA existía para valorizar (precio_costo,
      // unidad_medida, factor_pack): pedir `nombre` no agrega una consulta, solo
      // dos columnas al mismo SELECT. Sin esto habría que resolver los nombres
      // aparte, una vez por producto, que es exactamente el N+1 a evitar.
      productoId: true,
      producto: {
        select: {
          precio_costo: true,
          nombre: true,
          base: {
            select: {
              precio_costo: true,
              unidad_medida: true,
              factor_pack: true,
              nombre: true,
              // ── LOS CUATRO DEL FIAMBRE DE PIEZA FIJA ────────────────────
              //
              // Faltaban, y por eso la #97 seguía mostrando 144.086,40 acá
              // después del arreglo que se desplegó para eso. El origen se
              // pasaba bien y la fórmula estaba bien: lo que llegaba a medias
              // era el PRODUCTO. `esProductoFiambre` mira `unidad_medida`,
              // `modoCompraProveedor` y `pesoReferenciaKg`, y `esFiambreFijo`
              // mira además `modoVentaDeposito`. Sin ellos el predicado
              // contesta "no es fiambre" y la conversión no ocurre.
              //
              // No agregan una consulta: son cuatro columnas del mismo SELECT
              // que ya hace el join a `base`.
              pesoEsFijo: true,
              pesoReferenciaKg: true,
              modoVentaDeposito: true,
              modoCompraProveedor: true,
            },
          },
        },
      },
    };

    // ======================================
    // CONSULTA PRINCIPAL CORREGIDA
    // ======================================
    const [total, registros, porEstado, conDiferencias, valorizacionPeriodo] = await Promise.all([
      prisma.transferencia.count({ where }),

      prisma.transferencia.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        include: {
          origen: { select: { id: true, nombre: true, es_deposito: true } },
          destino: { select: { id: true, nombre: true } },

          detalle: { select: selectValorizacion },
        },
      }),

      // Métricas del PERÍODO completo, no de la página. Con PAGE_SIZE 25 y un
      // filtro que devuelve más, contar sobre `registros` daría cifras que no
      // cierran contra el total que se muestra al lado.
      prisma.transferencia.groupBy({
        by: ["estado"],
        where,
        _count: { _all: true },
      }),

      prisma.transferencia.count({ where: { ...where, tieneDiferencias: true } }),

      // BARRIDO DEL PERÍODO. Mismo `where` que el listado, SIN skip/take: de acá
      // salen el importe total, el desglose por estado y los productos más
      // transferidos. Es una sola consulta para los tres bloques.
      //
      // `estado` y `tieneDiferencias` se agregaron al select porque el desglose
      // los necesita por transferencia; antes alcanzaba con el detalle porque el
      // único agregado era el importe.
      //
      // Techo defensivo: si el rango supera MAX_TRANSFERENCIAS se corta y se
      // avisa con `truncado`. Preferimos un reporte explícitamente parcial antes
      // que una consulta que tumbe el proceso — pero nunca en silencio.
      //
      // Se piden MAX + 1 a propósito. Con `take: MAX` no hay forma de saber si
      // el período tenía exactamente MAX o más: en los dos casos vuelven MAX
      // filas, y un período de exactamente 5000 se marcaría como truncado sin
      // faltarle nada. La fila extra es la que responde esa pregunta; después se
      // descarta y los agregados se calculan sobre las primeras MAX.
      //
      // Solo con `conTotales`: sin él no se consulta nada.
      conTotales && prisma.transferencia.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: MAX_TRANSFERENCIAS + 1,
        select: {
          estado: true,
          tieneDiferencias: true,
          // EL ORIGEN, que faltaba entero. De este barrido salen los TRES
          // agregados del período —el importe total, el desglose por estado y
          // los productos más transferidos— y ninguno podía valorizar el
          // fiambre de pieza fija porque `t.origen` llegaba `undefined`.
          //
          // No se veía porque el `=== true` de los llamadores lo convertía en
          // `false` sin quejarse. Ahora eso lo hace `origenEsDepositoDe`, que
          // lanza; este select es lo que hace que no tenga que lanzar.
          origen: { select: { es_deposito: true } },
          detalle: { select: selectValorizacion },
        },
      }),
    ]);

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

    // Autor del remito. `Transferencia.creadaPor` guarda el id del usuario, no su
    // nombre: sin esta resolución la tabla solo podría mostrar un número. Una
    // sola consulta por página (como máximo 25 ids distintos).
    const idsCreadores = [...new Set(registros.map((t) => t.creadaPor).filter((v) => v != null))];
    const creadores = idsCreadores.length
      ? await prisma.usuario.findMany({
          where: { id: { in: idsCreadores } },
          select: { id: true, nombre: true },
        })
      : [];
    const nombrePorCreador = new Map(creadores.map((u) => [u.id, u.nombre]));

    // ======================================
    // CÁLCULO EXACTO DEL DETALLE (COPIADO)
    // ======================================
    const items = registros.map((t) => {
      // Cantidades AGREGADAS del remito, en milésimas enteras.
      //
      // `recibidaM` arranca en null y solo deja de serlo si ALGÚN detalle tiene
      // recepción cargada. Esa distinción es la que la pantalla necesita:
      //   null → todavía nadie registró recepción  → se muestra "—"
      //   0    → se registró que no llegó nada     → se muestra "0"
      // Colapsar el null a 0 haría que una transferencia recién enviada se vea
      // igual que una que llegó vacía.
      //
      // Nota deliberada: se suman las cantidades tal como están en el remito
      // (cada detalle en la unidad de su `unidadEnviada`), igual que hace
      // `resumen.itemsEnviados` en /api/transferencias/detalle. Es un total de
      // documento, no de unidades físicas: un remito con bultos y unidades suma
      // ambos. Convertir a unidades físicas cambiaría el número que el detalle
      // ya viene mostrando.
      const { cantidadEnviada, cantidadRecibida } = cantidadesDeDetalle(t.detalle);

      return {
        id: t.id,
        origenNombre: t.origen?.nombre,
        origenEsDeposito: t.origen?.es_deposito,
        destinoNombre: t.destino?.nombre,
        estado: t.estado,
        cantidadItems: t.detalle.length,
        createdAt: t.createdAt,
        fechaEnvio: t.fechaEnvio,
        fechaRecepcion: t.fechaRecepcion,
        // Faltaba en la serialización aunque la fila ya lo traía: la pantalla lo
        // leía como `undefined` y mostraba "Correcta" en TODA transferencia
        // recibida, incluidas las que tenían faltantes.
        tieneDiferencias: t.tieneDiferencias === true,
        cantidadEnviada,
        cantidadRecibida,
        // ÉSTE es el importe que se ve en cada fila de la lista, y era el que
        // faltaba: mostraba la #97 en 144.086,40 mientras su detalle decía
        // 155.486,40. El total de arriba ya pasaba el origen, así que la lista
        // ni siquiera cerraba consigo misma.
        //
        // QUÉ IMPORTE ES, porque el nombre no lo dice: es el ENVIADO —lo que el
        // origen despachó—, y no se mueve cuando el destino cuenta. El nombre
        // `totalCosto` viaja al frontend del reporte y renombrarlo abriría un
        // diff que no tiene que ver con este arreglo; queda anotado acá, que es
        // donde se produce. El otro importe, el de lo RECIBIDO, vive en el acta
        // de recepción y en `subtotalRecibido` del detalle.
        totalCosto: importeDeDetalle(t.detalle, {
          origenEsDeposito: origenEsDepositoDe(t, "listar/fila"),
        }),
        // Autor del remito, para el subtítulo de la columna "Transferencia".
        creadaPorNombre: nombrePorCreador.get(t.creadaPor) || null,
      };
    });

    // ======================================
    // AGREGADOS DEL PERÍODO
    //
    // Los tres salen de `valorizacionPeriodo` —el barrido sin paginar—, nunca de
    // `items`, que trae 25 filas. Calcularlos sobre `items` haría que el
    // desglose cambiara al pasar de página.
    //
    // Sin `conTotales` no hubo barrido: la respuesta trae solo las filas, los
    // conteos y el resumen sin importe.
    // ======================================
    let totales = null;
    if (conTotales) {
      // Decide truncamiento y descarta la fila sonda. La comparación es
      // estrictamente MAYOR: recibir MAX de MAX + 1 pedidas significa que el
      // período entra completo.
      const { truncado, periodo } = recortarPeriodo(valorizacionPeriodo, MAX_TRANSFERENCIAS);

      // ── LO QUE SE MOVIÓ DE VERDAD ───────────────────────────────────────
      //
      // Las canceladas se sacan ACÁ, una sola vez, y de acá cuelgan los tres
      // agregados de movimiento. Antes entraban en todos: el importe del período
      // decía que el depósito había despachado plata que nunca salió.
      //
      // `periodo` completo se conserva para el desglose por estado, que es el
      // único que tiene que verlas — "cuántas se cancelaron" es justamente lo que
      // ese bloque contesta.
      const periodoOperativo = soloOperativas(periodo);

      // Importe ENVIADO de TODO el período filtrado. Antes esta clave sumaba solo
      // la página visible pese a llamarse "global": con más de 25 resultados el
      // importe cambiaba al pasar de página.
      //
      // Y desde el 2026-09-11 tampoco cambia por la otra puerta: contesta cuánto
      // se despachó, no cuánto se contó, así que el total de un mes cerrado no se
      // mueve porque un local termine de recibir un remito viejo.
      const totalCostoGlobal = desdeCentavos(
        periodoOperativo.reduce(
          (acc, t) =>
            acc +
            // El origen decide cómo se valoriza el fiambre de pieza fija: en el
            // depósito la cantidad está en piezas y su costo, por kilo.
            importeDeDetalleCentavos(t.detalle, {
              origenEsDeposito: origenEsDepositoDe(t, "listar/totalDelPeriodo"),
            }),
          0
        )
      );

      // Los productos más transferidos son movimiento: sin canceladas.
      // Se agregan todos y se corta acá (2026-12-10): `productosDistintos` dice
      // cuántos hubo, para que el chat sepa que la lista es un top. Mismo orden.
      const todosLosProductos = productosMasTransferidos(periodoOperativo, Infinity);

      totales = {
        totalCostoGlobal,
        // El desglose ve TODAS y marca cada fila con `esOperativo`.
        desgloseEstado: resumenPorEstado(periodo),
        productos: todosLosProductos.slice(0, MAX_PRODUCTOS),
        productosDistintos: todosLosProductos.length,
        truncado,
      };
    }

    const cuentaEstado = (nombre) =>
      porEstado.find((g) => g.estado === nombre)?._count?._all || 0;

    return NextResponse.json({
      ok: true,
      items,
      total,
      totalPages,
      ...(totales && { totalCostoGlobal: totales.totalCostoGlobal }),
      // Métricas del período completo (mismo `where` que el listado), para la
      // franja superior de la pantalla.
      resumen: {
        total,
        enviadas: cuentaEstado("Enviada"),
        recibidas: cuentaEstado("Recibida"),
        conDiferencias,
        ...(totales && { importeTotal: totales.totalCostoGlobal }),
      },
      ...(totales && {
        // Una fila por estado realmente presente. `conDiferencias` viaja DENTRO de
        // la fila (solo es informativo en "Recibida"): no es un estado ni una fila
        // aparte, así la columna de transferencias sigue sumando `total`.
        resumenPorEstado: totales.desgloseEstado,
        // Agrupado por producto real de TODO el período, ordenado por importe.
        productosMasTransferidos: totales.productos,
        productosDistintos: totales.productosDistintos,
        // El barrido llegó al techo: el reporte es parcial y la UI tiene que
        // decirlo. Nunca truncar en silencio.
        truncado: totales.truncado,
      }),
      error: null,
    });

  } catch (err) {
    console.error("Error listando transferencias:", err);
    return NextResponse.json(
      {
        ok: false,
        items: [],
        total: 0,
        totalPages: 1,
        error: err.message,
      },
      { status: 500 }
    );
  }
}
