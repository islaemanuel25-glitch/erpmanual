// GET /api/proveedores/listas/[id]
//
// Una importación: cabecera, resumen y filas PAGINADAS.
//
// Las 917 filas no se devuelven nunca de una. El grupo va en el WHERE junto al
// id, así que una importación de otro grupo no existe para esta consulta: da 404
// y no revela que existe.
//
// CADA FILA VIENE COMPLETA PARA PODER DECIDIR
//
// La pantalla de revisión compara lo que dice el archivo contra lo que tiene el
// ERP, producto por producto, antes de mover un costo. Para eso la fila trae los
// dos lados: el dato del proveedor tal como vino y el del producto VIVO —código
// de barras, presentación, factor, costo y venta actuales— más el costo y la
// venta que quedarían si se aplicara.
//
// Las alertas se calculan ACÁ y no en el navegador. Si las calculara la pantalla,
// el filtro "con alerta" tendría que traerse las 917 filas para poder contar, y
// dos clientes con versiones distintas mostrarían alertas distintas sobre los
// mismos datos.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resumirSeleccion } from "@/lib/proveedores/listas/seleccion";
import {
  textoOmision,
  ventaParaModo,
  MODO_PRECIO_VENTA,
} from "@/lib/proveedores/listas/aplicacion";
import { recargosDelDeposito } from "@/lib/precios/filaDelDeposito";
import { alertasDeFila, presentacionDe } from "@/lib/proveedores/listas/alertas";
import {
  TIPO_COINCIDENCIA,
  indexarCodigosProveedor,
  macheePorCodigo,
} from "@/lib/proveedores/listas/conciliarLista";
import { resumirMacheo, resumirProgreso } from "@/lib/proveedores/listas/macheo";
import { resumenDelSistema, resumenDelArchivo } from "@/lib/proveedores/listas/resumenSistema";
import { analizarFila } from "@/lib/proveedores/listas/confirmarPresentacion";
import { motivoDePendiente, pendienteEnAlerta } from "@/lib/proveedores/listas/detalleSistema";
import { filtroDeLaCola } from "@/lib/proveedores/listas/panelDecision";
import { rangoDeLaFila } from "@/lib/proveedores/listas/vigenciaConfirmacion";
import { alcanceDeLaListaWhere, idsVinculadosDelProveedor } from "@/lib/proveedores/listas/cargaErp";
import { filaConProductoDeBajaWhere } from "@/lib/proveedores/listas/productoDeBaja";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { importacionDeProveedorPropioWhere } from "@/lib/visibilidad";
import { paginacion, LIMITES } from "@/lib/proveedores/listas/persistencia";
import { ESTADO_LINEA } from "@/lib/proveedores/listas/estados";

const numero = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * Las vistas de la pantalla de revisión.
 *
 * Casi todas se resuelven en el WHERE. "alerta" no: las alertas dependen de
 * comparar la fila con el producto vivo, así que esa vista trae todo, calcula y
 * recién ahí pagina. Son 917 filas, no dos millones.
 */
const VISTAS = {
  todas: {},
  // PENDIENTES DE DECISIÓN. El filtro sale de `filtroDeLaCola`, que vive pegado
  // a `esDeLaCola` para que la regla no se separe entre el servidor y la
  // pantalla. Se arma abajo porque necesita una referencia de campo de Prisma
  // —la vigencia compara dos columnas de la misma fila— y el módulo es puro.
  cola: null,
  // Las vistas de TRABAJO excluyen lo ya aplicado. Sin esto, "Listas" mostraba
  // las 101 filas que ya se habían aplicado —su estado sigue siendo
  // LISTO_PARA_ACTUALIZAR— todas con la casilla deshabilitada, y la pantalla
  // parecía de solo lectura aunque la importación estuviera abierta.
  seleccionadas: { seleccionada: true, aplicada: false },
  listas: { estado: "LISTO_PARA_ACTUALIZAR", aplicada: false },
  // Para poder ver las aplicadas cuando se las busca a propósito.
  aplicadas: { aplicada: true },
  exactas: { tipoCoincidencia: "CODIGO_INTERNO" },
  sinCeros: { tipoCoincidencia: "CODIGO_INTERNO_SIN_CEROS" },
  sufijo8: { tipoCoincidencia: "SUFIJO_8" },
  sufijo7: { tipoCoincidencia: "SUFIJO_7" },
  sufijo6: { tipoCoincidencia: "SUFIJO_6" },
  sufijo5: { tipoCoincidencia: "SUFIJO_5" },
  sufijo4: { tipoCoincidencia: "SUFIJO_4" },
  manuales: { vinculadoPorUsuarioId: { not: null } },
  codigoBarra: { tipoCoincidencia: "CODIGO_BARRA" },
  aliasConfirmado: { tipoCoincidencia: "ALIAS_CONFIRMADO" },
  factorDudoso: { estado: "FACTOR_DUDOSO" },
  sinVincular: { estado: "NO_MACHEADO" },
  ambiguas: { estado: "CODIGO_DUPLICADO" },
  excluidas: { excluidaManual: true },
  alerta: null, // se calcula en memoria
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
    const { grupoId } = scope;

    const { id } = await context.params;
    const importacionId = Number(id);
    if (!Number.isInteger(importacionId) || importacionId <= 0) {
      return NextResponse.json({ ok: false, error: "Id inválido." }, { status: 400 });
    }

    // grupoId en el WHERE, no en una validación posterior.
    const cabecera = await prisma.importacionListaProveedor.findFirst({
      where: { id: importacionId, grupoId, ...importacionDeProveedorPropioWhere(scope.localId, acceso.session.esAdmin) },
      select: {
        id: true, estado: true, archivoNombre: true, archivoTamano: true,
        archivoHash: true, archivoUbicacion: true, parser: true, parserVersion: true,
        recargoPct: true, umbralVariacionPct: true, modoPrecioVenta: true,
        aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true,
        localOperativoId: true, createdAt: true, conciliadaEn: true, aplicadaEn: true,
        totalFilas: true, listoParaActualizar: true, sinCambios: true, noMacheadas: true,
        codigoDuplicado: true, factorDudoso: true, excluidas: true, bloqueadas: true,
        errores: true, sugerenciasCodigoBarras: true, variacionAlta: true, faltantes: true,
        aplicadas: true, omitidas: true, aplicadaPorUsuarioId: true,
        proveedor: { select: { id: true, nombre: true } },
        usuario: { select: { id: true, nombre: true } },
      },
    });
    if (!cabecera) {
      return NextResponse.json({ ok: false, error: "Importación no encontrada." }, { status: 404 });
    }

    const url = new URL(req.url);
    const { page, pageSize, skip, take } = paginacion({
      page: url.searchParams.get("page"),
      pageSize: url.searchParams.get("pageSize"),
    });

    const where = { importacionId };

    // ── LAS FILAS CUYO PRODUCTO SE DIO DE BAJA DESPUÉS DE CONCILIAR ─────────
    //
    // El universo ya deja afuera a los dados de baja, pero eso vale para una
    // conciliación nueva. Una lista conciliada la semana pasada tiene filas YA
    // ESCRITAS apuntando a productos que quizá se apagaron en el medio: esas
    // filas existen y hay que sacarlas de acá, no dejarlas ofreciendo un costo
    // que `aplicar` va a rechazar igual.
    //
    // Se excluyen de TODO lo que la pantalla muestra y cuenta —el listado, la
    // cola, los grupos— con una sola condición, puesta sobre el `where` común.
    // Y se avisa cuántas son: desaparecer en silencio haría que los números no
    // cerraran contra el archivo y nadie sabría por qué.
    // Va en `AND` y no como `where.NOT`, por lo mismo que está escrito más abajo
    // para el filtro de la cola: el que llegue después a agregar una condición
    // encuentra la ranura ocupada y la pisa sin que nada avise.
    (where.AND ??= []).push({ NOT: filaConProductoDeBajaWhere() });
    const filasConProductoDeBaja = await prisma.importacionListaFila.count({
      where: { importacionId, ...filaConProductoDeBajaWhere() },
    });

    const estado = url.searchParams.get("estado");
    if (estado) {
      if (!Object.prototype.hasOwnProperty.call(ESTADO_LINEA, estado)) {
        return NextResponse.json({ ok: false, error: "Estado inválido." }, { status: 400 });
      }
      where.estado = estado;
    }

    // Vista de la pantalla de revisión.
    const vista = url.searchParams.get("vista") ?? "todas";
    if (!Object.prototype.hasOwnProperty.call(VISTAS, vista)) {
      return NextResponse.json({ ok: false, error: "Vista inválida." }, { status: 400 });
    }
    const enMemoria = vista === "alerta";
    if (vista === "cola") {
      // Paginado en SQL, que es el punto de haber persistido el veredicto: sin
      // esto habría que traer las 917 filas para saber cuáles entran.
      //
      // Va en `AND` y no con un `Object.assign`: el filtro trae su propio `OR` y
      // la búsqueda por texto de más abajo trae otro. Puestos los dos como
      // `where.OR`, el segundo pisaba al primero y la cola devolvía cualquier
      // cosa apenas alguien escribía en el buscador.
      (where.AND ??= []).push(filtroDeLaCola(prisma.importacionListaFila.fields.vinculadoEn));
    } else if (!enMemoria) {
      Object.assign(where, VISTAS[vista]);
    }

    // Filtro por PRODUCTOS del ERP. Es lo que permite que tocar "7 pendientes"
    // lleve a la grilla operativa mostrando exactamente esos 7 y no una vista
    // aproximada: los ids salen del endpoint del resumen, que ya los sabe.
    const productosParam = url.searchParams.get("productos");
    if (productosParam) {
      const ids = productosParam
        .split(",")
        .map((x) => Number(x.trim()))
        .filter((x) => Number.isInteger(x) && x > 0)
        .slice(0, 500);
      if (ids.length === 0) {
        return NextResponse.json({ ok: false, error: "Lista de productos inválida." }, { status: 400 });
      }
      where.productoBaseId = { in: ids };
    }

    // Búsqueda por código o por descripción. `insensitive` para que el cajero no
    // tenga que acordarse de cómo lo escribió el proveedor.
    const q = (url.searchParams.get("q") ?? "").trim();
    if (q) {
      // Dentro de `AND` para poder convivir con el `OR` de la vista "cola". Como
      // Prisma ANDea las claves del `where` igual, el resultado es el mismo que
      // antes cuando no hay otra vista con `OR`.
      (where.AND ??= []).push({
        OR: [
          { codigoNormalizado: { contains: q.toUpperCase() } },
          { codigoCrudo: { contains: q, mode: "insensitive" } },
          { descripcionProveedor: { contains: q, mode: "insensitive" } },
        ],
      });
    }

    // Con la vista "alerta" no se puede paginar en SQL: hay que calcular primero.
    const paginado = enMemoria ? {} : { skip, take };

    const [totalSql, filas] = await Promise.all([
      prisma.importacionListaFila.count({ where }),
      prisma.importacionListaFila.findMany({
        where,
        // Por fila del Excel: es el orden en el que el usuario ve el archivo.
        orderBy: { filaExcel: "asc" },
        ...paginado,
        select: {
          id: true, importacionId: true, filaExcel: true, hojaNombre: true,
          codigoCrudo: true, codigoNormalizado: true, codigoBarraProveedor: true,
          descripcionProveedor: true, categoriaCruda: true,
          unidadProveedor: true, unidadesPorBulto: true,
          precioConIva: true, precioSinIva: true,
          productoBaseId: true, tipoCoincidencia: true, sufijoDigitos: true,
          sugerenciaProductoBaseId: true, sugerenciaCodigoBarra: true,
          costoAnterior: true, recargoPct: true, montoRecargo: true, precioConRecargo: true,
          factorErp: true, costoUnitarioCalculado: true, costoMaestroPropuesto: true,
          diferencia: true, diferenciaPct: true, variacionAlta: true,
          estado: true, motivo: true, seleccionable: true, seleccionada: true,
          aplicada: true, costoAplicado: true,
          resultadoAplicacion: true, motivoAplicacion: true,
          costoPrevioAplicacion: true, ventaAnterior: true, ventaNueva: true,
          excluidaManual: true,
          multiplicadorConfirmado: true, cantidadPresentacion: true, confirmadoEn: true,
          aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true,
          // El producto VIVO. Es la mitad de la comparación que el usuario
          // necesita para decidir, y tiene que salir de la base ahora, no de lo
          // que se congeló al conciliar.
          productoBase: {
            select: {
              id: true, nombre: true, codigo_barra: true, codigo_barra_secundario: true,
              updatedAt: true,
              unidad_medida: true, factor_pack: true, precio_costo: true,
              precio_venta: true, margen: true, redondeo_100: true,
              modoCompraProveedor: true, es_combo: true,
            },
          },
        },
      }),
    ]);

    const filasParaResumen = await prisma.importacionListaFila.findMany({
      // Con la MISMA exclusión que el listado: si una fila no se muestra pero se
      // cuenta, el contador de seleccionadas promete aplicar algo que no está.
      where: { importacionId, NOT: filaConProductoDeBajaWhere() },
      select: {
        id: true, estado: true, aplicada: true, seleccionada: true,
        productoBaseId: true, costoMaestroPropuesto: true, excluidaManual: true,
      },
    });
    const resumenSeleccion = resumirSeleccion(filasParaResumen, cabecera);

    // ── El macheo, contado sobre TODA la importación ─────────────────────
    //
    // Sobre todas las filas y no sobre la página: el punto de esta sección es
    // decir cómo se macheó el archivo entero. Se piden solo las tres columnas
    // que deciden el grupo, no la fila completa.
    const filasParaMacheo = await prisma.importacionListaFila.findMany({
      where: { importacionId, NOT: filaConProductoDeBajaWhere() },
      select: { tipoCoincidencia: true, productoBaseId: true, vinculadoPorUsuarioId: true },
    });

    // El universo del ERP: productos con este proveedor en la ficha o con un
    // vínculo activo. Es un número del CATÁLOGO, no del archivo, y por eso se
    // informa aparte.
    // Con el alcance de la lista (`alcanceDeLaListaWhere`): lo que ve la
    // ubicación donde se subió, activo y del proveedor.
    const universoWhere = alcanceDeLaListaWhere({
      grupoId,
      localId: cabecera.localOperativoId,
      proveedorId: cabecera.proveedor.id,
      vinculados: await idsVinculadosDelProveedor(prisma, { grupoId, proveedorId: cabecera.proveedor.id }),
    });
    const productosDelProveedor = await prisma.productoBase.count({ where: universoWhere });

    const macheo = resumirMacheo(filasParaMacheo, { productosDelProveedor });

    // ── EL RESUMEN DESDE EL SISTEMA ──────────────────────────────────────────
    //
    // Las tres situaciones del universo, excluyentes entre sí. Se cuentan sobre
    // el CATÁLOGO y no sobre el archivo: 625 de las 917 filas son productos que
    // este negocio no compra, y medir el avance contra ellas dice que falta el
    // 68 % cuando el trabajo está casi terminado.
    //
    // Son tres `count` con EXISTS sobre un índice ya existente
    // `(importacionId, productoBaseId)`; no recorren filas en memoria.
    //
    // Cada situación se combina con el universo por `AND`: esparcidos en el
    // mismo objeto, el `NOT` de una situación pisaba el de "activo" del
    // universo (2026-10-24).
    const conFilaAplicada = {
      filasImportacionLista: { some: { importacionId, aplicada: true } },
    };
    const conFilaSinAplicar = {
      filasImportacionLista: { some: { importacionId, aplicada: false } },
    };

    const [actualizados, pendientes, ausentes, sinCodigoDelProveedor, filasAplicadas] = await Promise.all([
      prisma.productoBase.count({ where: { AND: [universoWhere, conFilaAplicada] } }),
      prisma.productoBase.count({
        where: { AND: [universoWhere, { NOT: conFilaAplicada }, conFilaSinAplicar] },
      }),
      prisma.productoBase.count({
        where: { AND: [universoWhere, { filasImportacionLista: { none: { importacionId } } }] },
      }),
      prisma.productoBase.count({
        where: {
          AND: [universoWhere, { codigosProveedor: { none: { proveedorId: cabecera.proveedor.id, activo: true } } }],
        },
      }),
      // Las FILAS aplicadas. Se informa junto a los productos porque no son el
      // mismo número: 281 filas sobre 279 productos significa que el proveedor
      // informó dos veces el mismo producto, y eso hay que poder verlo.
      prisma.importacionListaFila.count({ where: { importacionId, aplicada: true } }),
    ]);

    // ── Cuántos pendientes están en alerta ───────────────────────────────────
    //
    // Se cuenta sobre el MOTIVO real de cada producto, con los mismos módulos
    // que usa el detalle. El contador anterior miraba `variacionAlta`, un flag
    // que se fija al conciliar y que en una fila por revisar siempre vale false:
    // decía "0 fuera de lo esperado" mientras el detalle mostraba disminuciones.
    //
    // Son pocas filas —las pendientes de una importación—, así que se resuelven
    // en una consulta y en memoria.
    const filasPendientes = await prisma.importacionListaFila.findMany({
      // Acotado a los PRODUCTOS PENDIENTES, exactamente los mismos que cuenta
      // la métrica: del universo y sin ninguna fila aplicada. Sin la segunda
      // condición entraban 3 productos que ya se actualizaron pero conservan
      // una fila sin aplicar, y la alerta decía 10 sobre 7 pendientes.
      where: {
        importacionId,
        aplicada: false,
        // Con `AND`: esparcido, este `NOT` pisaba el de "activo en algún
        // local" del universo, y la alerta contaba productos inactivos.
        productoBase: {
          is: { AND: [universoWhere, { NOT: conFilaAplicada }] },
        },
      },
      include: {
        productoBase: {
          select: {
            precio_costo: true, unidad_medida: true, factor_pack: true, modoCompraProveedor: true,
          },
        },
      },
    });
    const productosEnAlerta = new Set();
    for (const f of filasPendientes) {
      const b = f.productoBase;
      const analisis =
        b && f.estado === "FACTOR_DUDOSO"
          ? analizarFila({
              fila: { ...f, precioConIva: numero(f.precioConIva) },
              base: b,
              recargoPct: numero(f.recargoPct),
              // El rango DE ESTA FILA, no el de la cabecera a secas: si alguien
              // la confirmó, manda el que quedó congelado con esa decisión. Antes
              // acá iba el de la cabecera para todas, así que la alerta de una
              // fila confirmada se medía con un criterio distinto del que se ve
              // al abrirla.
              rango: rangoDeLaFila(f, cabecera),
            })
          : null;
      const { motivo } = motivoDePendiente({ fila: f, analisis });
      if (pendienteEnAlerta(motivo)) productosEnAlerta.add(f.productoBaseId);
    }
    const conAlerta = productosEnAlerta.size;

    const sistema = resumenDelSistema({
      universo: productosDelProveedor,
      actualizados, pendientes, ausentes,
      sinCodigo: sinCodigoDelProveedor,
      conAlerta,
      filasAplicadas,
    });

    const archivo = resumenDelArchivo({
      totalFilas: cabecera.totalFilas,
      sinVincular: cabecera.noMacheadas,
      ambiguas: filasParaMacheo.filter((f) => f.tipoCoincidencia === "AMBIGUA").length,
      duplicadas: cabecera.codigoDuplicado,
    });

    // Progreso por tandas: cuántas ya se aplicaron y cuántas siguen pendientes
    // de decisión. Es lo que permite aplicar en varias veces sin que la pantalla
    // diga que terminó cuando falta trabajo.
    const progreso = resumirProgreso(filasParaResumen);

    // ── Códigos internos del proveedor, para mostrarlos al lado del producto ──
    const baseIds = [...new Set(filas.map((f) => f.productoBaseId).filter((x) => x !== null))];
    const vinculos = baseIds.length
      ? await prisma.productoCodigoProveedor.findMany({
          where: {
            grupoId, proveedorId: cabecera.proveedor.id,
            productoBaseId: { in: baseIds }, activo: true,
          },
          select: { productoBaseId: true, codigoInterno: true },
        })
      : [];
    const codigosPorBase = new Map();
    for (const v of vinculos) {
      if (!codigosPorBase.has(v.productoBaseId)) codigosPorBase.set(v.productoBaseId, []);
      codigosPorBase.get(v.productoBaseId).push(v.codigoInterno);
    }

    // ── Códigos de barras propios de la ubicación que operó ──────────────────
    const propios = baseIds.length
      ? await prisma.productoLocal.findMany({
          where: { localId: cabecera.localOperativoId, baseId: { in: baseIds }, codigo_barra_propio: { not: null } },
          select: { baseId: true, codigo_barra_propio: true },
        })
      : [];
    const propiosPorBase = new Map(propios.map((p) => [p.baseId, p.codigo_barra_propio]));

    // ── Candidatos de las filas AMBIGUAS ─────────────────────────────────
    //
    // Se calculan en vivo y no se guardan: son pocas filas y la alternativa era
    // una columna nueva para un dato derivable. Mostrarlos todos es el punto:
    // una fila ambigua es ambigua justamente porque hay más de un producto
    // posible, y esconderlos daría la impresión de que el sistema eligió.
    const hayAmbiguas = filas.some((f) => f.tipoCoincidencia === TIPO_COINCIDENCIA.AMBIGUA);
    let candidatosPorFila = new Map();
    if (hayAmbiguas) {
      const vinculosTodos = await prisma.productoCodigoProveedor.findMany({
        where: { grupoId, proveedorId: cabecera.proveedor.id, activo: true },
        select: { id: true, productoBaseId: true, codigoInterno: true, activo: true },
      });
      const indice = indexarCodigosProveedor(vinculosTodos);
      const idsCandidatos = new Set();
      const porFila = new Map();
      for (const f of filas) {
        if (f.tipoCoincidencia !== TIPO_COINCIDENCIA.AMBIGUA) continue;
        const r = macheePorCodigo(indice, f);
        const cands = (r.candidatos ?? []).map((c) => ({
          productoBaseId: c.productoBaseId,
          codigoInterno: c.codigoInterno,
        }));
        porFila.set(f.id, { candidatos: cands, sufijoDigitos: r.sufijoDigitos ?? null });
        for (const c of cands) idsCandidatos.add(c.productoBaseId);
      }
      const nombres = idsCandidatos.size
        ? await prisma.productoBase.findMany({
            where: { id: { in: [...idsCandidatos] } },
            select: { id: true, nombre: true, precio_costo: true },
          })
        : [];
      const nombrePorId = new Map(nombres.map((x) => [x.id, x]));
      for (const [filaId, v] of porFila) {
        candidatosPorFila.set(filaId, {
          sufijoDigitos: v.sufijoDigitos,
          candidatos: v.candidatos.map((c) => ({
            ...c,
            nombre: nombrePorId.get(c.productoBaseId)?.nombre ?? null,
            costoActual: nombrePorId.get(c.productoBaseId)?.precio_costo == null
              ? null
              : Number(nombrePorId.get(c.productoBaseId).precio_costo),
          })),
        });
      }
    }

    const modoVenta = MODO_PRECIO_VENTA.RECALCULAR_POR_MARGEN;
    // Los que en el depósito van por recargo fijo: aplicar usa esa regla.
    const recargos = await recargosDelDeposito(prisma, {
      grupoId,
      baseIds: [...new Set(filas.map((f) => f.productoBase?.id).filter(Boolean))],
    });

    const enriquecer = (f) => {
      const b = f.productoBase;
      const presentacionActual = b
        ? presentacionDe({ unidadMedida: b.unidad_medida, factorPack: b.factor_pack })
        : null;

      // La presentación con la que se CONCILIÓ, reconstruida del factor guardado.
      // Sirve para detectar que el producto cambió de escala después.
      const presentacionConciliada = b
        ? presentacionDe({ unidadMedida: b.unidad_medida, factorPack: f.factorErp })
        : null;

      const alertas = alertasDeFila({ ...f, presentacionConciliada }, b);

      // Qué precio de venta quedaría. Es una PROYECCIÓN: no se guarda ni se
      // aplica, se muestra para que el usuario vea el efecto completo antes de
      // decidir. Con el modo "mantener" el endpoint no la toca.
      const costoNuevo = numero(f.costoMaestroPropuesto);
      const proyeccion = b && costoNuevo !== null
        ? ventaParaModo({
            modo: modoVenta,
            costo: costoNuevo,
            margenConfigurado: b.margen,
            reglaPrecio: recargos.get(b.id)?.reglaPrecio,
            recargoFijoUnidad: recargos.get(b.id)?.recargoFijoUnidad,
            unidadMedida: b.unidad_medida,
            factorPack: b.factor_pack,
            redondeo100: b.redondeo_100 === true,
          })
        : { aplica: false, precioFinal: null };

      return {
        ...f,
        precioConIva: numero(f.precioConIva),
        precioSinIva: numero(f.precioSinIva),
        costoAnterior: numero(f.costoAnterior),
        recargoPct: numero(f.recargoPct),
        montoRecargo: numero(f.montoRecargo),
        precioConRecargo: numero(f.precioConRecargo),
        costoUnitarioCalculado: numero(f.costoUnitarioCalculado),
        costoMaestroPropuesto: costoNuevo,
        diferencia: numero(f.diferencia),
        diferenciaPct: numero(f.diferenciaPct),
        costoAplicado: numero(f.costoAplicado),
        costoPrevioAplicacion: numero(f.costoPrevioAplicacion),
        ventaAnterior: numero(f.ventaAnterior),
        ventaNueva: numero(f.ventaNueva),
        textoMotivoAplicacion: f.motivoAplicacion ? textoOmision(f.motivoAplicacion) : null,

        // ── El lado del ERP, tal como está AHORA ──────────────────────────
        erp: b
          ? {
              id: b.id,
              nombre: b.nombre,
              codigosProveedor: codigosPorBase.get(b.id) ?? [],
              codigoBarra: b.codigo_barra,
              codigoBarraSecundario: b.codigo_barra_secundario,
              codigoBarraPropio: propiosPorBase.get(b.id) ?? null,
              // Cuándo se tocó el costo por última vez. La grilla lo muestra
              // debajo del costo actual, para saber contra qué se compara.
              actualizadoEn: b.updatedAt,
              presentacion: presentacionActual,
              unidadMedida: b.unidad_medida,
              factorPack: b.factor_pack,
              // Lo necesita el panel de confirmación para calcular el costo de
              // cada armado sin volver a preguntarle al servidor.
              modoCompraProveedor: b.modoCompraProveedor,
              costoActual: numero(b.precio_costo),
              ventaActual: numero(b.precio_venta),
              margen: numero(b.margen),
              redondeo100: b.redondeo_100 === true,
              esCombo: b.es_combo === true,
            }
          : null,
        // Lo que quedaría si se aplicara. Proyección, no promesa.
        costoNuevo,
        ventaNuevaProyectada: proyeccion.aplica ? proyeccion.precioFinal : (b ? numero(b.precio_venta) : null),
        ventaSeRecalcula: proyeccion.aplica,
        alertas,
        tieneAlerta: alertas.length > 0,
        // Solo en las ambiguas. Se muestran TODOS: elegir uno en silencio es
        // exactamente lo que el motor se niega a hacer.
        candidatos: candidatosPorFila.get(f.id)?.candidatos ?? null,
        candidatosSufijoDigitos: candidatosPorFila.get(f.id)?.sufijoDigitos ?? null,
      };
    };

    let filasSalida = filas.map(enriquecer);
    let total = totalSql;

    // La vista "alerta" filtra después de calcular, y recién ahí pagina.
    if (enMemoria) {
      filasSalida = filasSalida.filter((f) => f.tieneAlerta);
      total = filasSalida.length;
      filasSalida = filasSalida.slice(skip, skip + take);
    }

    return NextResponse.json({
      ok: true,
      importacion: {
        ...cabecera,
        recargoPct: numero(cabecera.recargoPct),
        umbralVariacionPct: numero(cabecera.umbralVariacionPct),
        // El rango DE LA CABECERA, resuelto con el mismo orden que el de una
        // fila: sin fila que aporte un congelado, `rangoDeLaFila` devuelve el de
        // la importación y, si no lo tiene, el default del sistema. Se pasa `{}`
        // a propósito: acá no hay fila, hay cabecera.
        aumentoEsperadoMinPct: rangoDeLaFila({}, cabecera).minPct,
        aumentoEsperadoMaxPct: rangoDeLaFila({}, cabecera).maxPct,
      },
      filas: filasSalida,
      vista,
      // Cuántas filas quedaron afuera porque su producto se dio de baja después
      // de conciliar. Cero es lo normal; cuando no lo es, la pantalla lo dice.
      filasConProductoDeBaja,
      macheo,
      // El resumen principal: qué pasó con los productos que YA existen en el
      // ERP. El del archivo queda como bloque secundario.
      sistema,
      archivo,
      // El contador tiene que hablar de la importación entera: el usuario
      // selecciona en varias páginas y necesita saber cuántas lleva en total,
      // no cuántas hay marcadas en las 50 que está mirando.
      seleccion: resumenSeleccion,
      progreso,
      paginacion: {
        page,
        pageSize,
        total,
        paginas: Math.max(1, Math.ceil(total / pageSize)),
        pageSizeMax: LIMITES.pageSizeMax,
      },
    });
  } catch (error) {
    console.error("Error leyendo importación de lista:", error);
    return NextResponse.json({ ok: false, error: "Error interno" }, { status: 500 });
  }
}
