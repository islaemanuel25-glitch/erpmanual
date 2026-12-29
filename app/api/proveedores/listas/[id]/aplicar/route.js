// POST /api/proveedores/listas/[id]/aplicar
//
// ACÁ SE ESCRIBEN COSTOS REALES. Es el único endpoint del módulo que toca
// ProductoBase y ProductoLocal.
//
// ── POR QUÉ SE VUELVE A VALIDAR TODO ────────────────────────────────────────
//
// Entre conciliar y aplicar pasa tiempo real: horas, a veces días. En el medio
// el producto pudo cambiar de factor, pasar a fiambre, mudar de dueño o recibir
// un costo nuevo por una compra. El número congelado en la conciliación se
// calculó con supuestos que quizá ya no valen, y el costo es el dato del que
// cuelgan todos los precios de venta.
//
// Por eso nada se toma de la fila persistida: se lee el producto vivo DENTRO de
// la transacción y se recalcula con el mismo resolvedor del proveedor que usó la
// conciliación. Si el número no coincide, esa fila se omite con su motivo.
//
// ── DOS TIPOS DE PROBLEMA, DOS RESPUESTAS DISTINTAS ─────────────────────────
//
// Fila que cambió → se omite ESA fila y las demás se aplican. Es una
// discrepancia de negocio prevista, aislable y explicable.
//
// Error técnico de escritura → rollback completo. Ahí no sabemos en qué estado
// quedó la base, y lo único seguro es no dejar nada a medias.
//
// ── IDEMPOTENCIA ────────────────────────────────────────────────────────────
//
// Una importación APLICADA no se vuelve a aplicar nunca. El segundo pedido
// devuelve el resultado de la primera corrida sin tocar un solo producto. El
// chequeo se repite DENTRO de la transacción: dos pedidos simultáneos que pasen
// el chequeo de afuera al mismo tiempo no pueden duplicar la escritura.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { getDepositoIdDeGrupo, importacionDeProveedorPropioWhere } from "@/lib/visibilidad";
import { ESTADO_IMPORTACION, OPCIONES_TX_LISTA_ENTERA, esImportacionAbierta } from "@/lib/proveedores/listas/persistencia";
import { MARCA_REGLA_DE_UNIDADES } from "@/lib/unidades/reglaDeUnidades";
// LA CONFIGURACIÓN SALE DEL PARSER CON EL QUE SE LEYÓ ESTA LISTA, NO DE ARCOR.
//
// Acá estaba `CONFIG_ARCOR` fija, de cuando el único lector que existía era el
// de Arcor. La primera lista genérica que se aplicó OMITIÓ LAS 369 FILAS con
// "no se pudo calcular el costo": la configuración de Arcor exige que la unidad
// comercial de la fila sea UN, DI o BU, y un archivo cualquiera no trae esa
// columna. La pantalla lo dijo sin mentir —"se actualizaron 0 productos"— y ésa
// fue la única señal: los candados estaban todos en verde.
import { resolverParserPorId } from "@/lib/proveedores/listas/registro";
import { alertasDeFila, presentacionDe } from "@/lib/proveedores/listas/alertas";
import { reglaQueVale, ventasDeLasUbicaciones } from "@/lib/precios/reglaDeLaUbicacion";
import { localPropietarioDelCosto } from "@/lib/productos/propiedadCosto";
import {
  MODO_PRECIO_VENTA,
  modoPrecioVentaValido,
  resolverModoPrecioVenta,
  revalidarFila,
  revisarAntesDeAplicar,
  CAMPOS_PRODUCTO_PARA_REVALIDAR,
  ventaParaModo,
  resumirAplicacion,
  textoOmision,
  RESULTADO_FILA,
  MOTIVO_OMISION,
} from "@/lib/proveedores/listas/aplicacion";
// El macheo que deja una fila aplicada. Vive con las demás decisiones de
// vínculo, no acá: es la misma pregunta que resuelve la vinculación a mano.
import { vinculoAPersistirAlAplicar, ORIGEN_ALTA_VINCULO } from "@/lib/proveedores/listas/vinculacion";
// PARA QUÉ SE SUBIÓ LA LISTA. Una de control no escribe costos.
import { MODO_LISTA, modoDeImportacion } from "@/lib/proveedores/listas/modoDeLaLista";
import { cargarLecturasRecordadas, conLoRecordado } from "@/lib/proveedores/listas/cajaRecordada";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ORIGEN_PRECIO, declararContextoDePrecio, operacionDeLaLista } from "@/lib/precios/contextoDePrecio";
import { conSuAuditoria, escribirEnLote } from "@/lib/proveedores/listas/escrituraEnLote";
import { tomarLista } from "@/lib/proveedores/listas/tomarLista";
import { tomarFichasYUbicaciones } from "@/lib/productos/tomarProductos";
import { registrarEnBitacora } from "@/lib/auditoria/interceptor";
import { seedAuditoria } from "@/lib/auditoria/contexto";

/** Un Decimal de Prisma como número, o null. Null no es cero: es "sin cargar". */
function numeroONull(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const listaCerrada = () =>
  NextResponse.json(
    { ok: false, error: "La importación está cerrada: no se pueden aplicar más filas." },
    { status: 409 }
  );

/** Resultado ya guardado de una corrida anterior. No toca nada. */
async function resultadoPrevio(importacionId) {
  const filas = await prisma.importacionListaFila.findMany({
    where: { importacionId, resultadoAplicacion: { not: null } },
    select: {
      id: true, codigoCrudo: true, descripcionProveedor: true,
      resultadoAplicacion: true, motivoAplicacion: true,
      costoPrevioAplicacion: true, costoAplicado: true,
      ventaAnterior: true, ventaNueva: true,
      productoBase: { select: { id: true, nombre: true } },
    },
    orderBy: { filaExcel: "asc" },
  });
  return filas.map((f) => ({
    filaId: f.id,
    codigo: f.codigoCrudo,
    producto: f.productoBase?.nombre ?? f.descripcionProveedor,
    resultado: f.resultadoAplicacion,
    motivo: f.motivoAplicacion,
    textoMotivo: f.motivoAplicacion ? textoOmision(f.motivoAplicacion) : null,
    costoAnterior: f.costoPrevioAplicacion === null ? null : Number(f.costoPrevioAplicacion),
    costoNuevo: f.costoAplicado === null ? null : Number(f.costoAplicado),
    ventaAnterior: f.ventaAnterior === null ? null : Number(f.ventaAnterior),
    ventaNueva: f.ventaNueva === null ? null : Number(f.ventaNueva),
  }));
}

/**
 * GET /api/proveedores/listas/[id]/aplicar
 *
 * El RESUMEN FINAL, antes de confirmar. No escribe nada.
 *
 * Los totales se calculan acá y no en la pantalla porque la pantalla ve una
 * página de 25 filas: sumar ahí daría el total de lo que se está mirando y lo
 * mostraría como si fuera el definitivo, que es la peor clase de número
 * equivocado —el que parece correcto—.
 *
 * Revalida cada fila igual que la aplicación real, así que la cantidad que
 * informa es la que se va a aplicar de verdad, no la que está marcada.
 */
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
    const { grupoId, localId } = scope;

    const { id } = await context.params;
    const importacionId = Number(id);
    if (!Number.isInteger(importacionId)) {
      return NextResponse.json({ ok: false, error: "Id inválido." }, { status: 400 });
    }

    const importacion = await prisma.importacionListaProveedor.findFirst({
      where: { id: importacionId, grupoId, ...importacionDeProveedorPropioWhere(scope.localId, acceso.session.esAdmin) },
      select: {
        id: true, estado: true, recargoPct: true, localOperativoId: true,
        // De quién es la lista: con él se leen las cajas recordadas
        // (`cajaRecordada.js`), igual que en la escritura de más abajo.
        proveedorId: true,
        // CON QUÉ LECTOR SE LEYÓ. Sin este campo la previa calcularía con las
        // reglas de Arcor sobre una lista que no es de Arcor.
        parser: true,
        // El rango y el impuesto con los que se concilió: son los que
        // `revalidarFila` necesita para volver a elegir la lectura. Sin ellos
        // preguntaría sin rango y omitiría todas las filas.
        aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true, impuestoAdicionalPct: true,
        // PARA QUÉ SE SUBIÓ. Sin este campo, `modoDeImportacion` leería
        // `undefined`, contestaría ACTUALIZAR —que es el default correcto para
        // las importaciones viejas— y el corte de `revalidarFila` no se
        // dispararía NUNCA: una lista de control escribiría costos con el
        // candado en verde. El campo que un gate necesita y el `select` no trae
        // es exactamente la forma del defecto que este repo ya pisó tres veces.
        modo: true,
      },
    });
    if (!importacion) {
      return NextResponse.json({ ok: false, error: "Importación no encontrada." }, { status: 404 });
    }
    const regPrevia = resolverParserPorId(importacion.parser);
    if (!regPrevia.ok) {
      return NextResponse.json({ ok: false, error: regPrevia.error }, { status: 409 });
    }

    // ── UNA LISTA DE CONTROL NO ENTRA ACÁ ────────────────────────────────
    //
    // `revalidarFila` ya corta fila por fila, así que esto no es lo que impide
    // la escritura: es lo que hace que la respuesta se entienda. Sin este corte
    // el pedido devolvería doscientas omisiones con el mismo motivo repetido, y
    // el usuario tendría que deducir de esa lista que el problema es uno solo y
    // es de la lista entera.
    if (modoDeImportacion(importacion) === MODO_LISTA.CONTROLAR) {
      return NextResponse.json(
        { ok: false, error: textoOmision(MOTIVO_OMISION.LISTA_DE_CONTROL), modo: MODO_LISTA.CONTROLAR },
        { status: 409 }
      );
    }

    const filas = await prisma.importacionListaFila.findMany({
      where: { importacionId, seleccionada: true, aplicada: false },
      orderBy: { filaExcel: "asc" },
    });

    const baseIds = [...new Set(filas.map((f) => f.productoBaseId).filter((x) => x !== null))];
    const productos = baseIds.length
      ? await prisma.productoBase.findMany({
          where: { id: { in: baseIds }, grupoId },
          // Los campos que `revalidarFila` mira, en un solo lugar. Por qué el
          // producto dado de baja NO se filtra acá está escrito con la constante.
          select: CAMPOS_PRODUCTO_PARA_REVALIDAR,
        })
      : [];
    // Con la caja que dijo una persona, si la hay: sin ella, una fila
    // confirmada con "la caja trae 24" se confirmaba y no se aplicaba.
    const cajas = await cargarLecturasRecordadas(prisma, {
      grupoId,
      proveedorId: importacion.proveedorId,
      productoBaseIds: baseIds,
    });
    const porId = new Map(productos.map((p) => [p.id, conLoRecordado(p, cajas.get(p.id))]));

    const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
    // La CABECERA viaja en el contexto porque de ahí sale el rango con el que se
    // evalúa cada fila que no tiene uno congelado. Sin ella, `revalidarFila`
    // preguntaría sin rango y omitiría todo.
    const contexto = { operandoEnLocalId: Number(localId), depositoLocalId, cabecera: importacion };
    const configPrevia = { ...regPrevia.config, impuestoAdicionalPct: numeroONull(importacion.impuestoAdicionalPct) };
    const recargoPct = Number(importacion.recargoPct);

    // QUIÉN DECIDE ES `revisarAntesDeAplicar`, LA MISMA QUE MIRA EL RESULTADO.
    // Acá vivía este mismo `for` escrito a mano, y el resultado necesitaba la
    // misma respuesta para su número grande y su botón: dos copias de "¿esta fila
    // se aplica?" es como la pantalla y el motor dejan de coincidir.
    const revision = revisarAntesDeAplicar({
      filas,
      productoDe: (f) => (f.productoBaseId === null ? null : porId.get(f.productoBaseId) ?? null),
      contexto,
      config: configPrevia,
      recargoPct,
    });

    let costoTotalAnterior = 0;
    let costoTotalNuevo = 0;
    let conAlerta = 0;

    // Los costos son los que devolvió la revalidación, no un segundo cálculo.
    for (const a of revision.aplicables) {
      costoTotalAnterior += Number(a.costoActual ?? 0);
      costoTotalNuevo += Number(a.costoNuevo ?? 0);

      const presentacionConciliada = presentacionDe({
        unidadMedida: a.base.unidad_medida,
        factorPack: a.fila.factorErp,
      });
      if (alertasDeFila({ ...a.fila, presentacionConciliada }, a.base).length > 0) conAlerta++;
    }

    const variacionPct =
      costoTotalAnterior > 0 ? (costoTotalNuevo / costoTotalAnterior - 1) * 100 : 0;

    return NextResponse.json({
      ok: true,
      // La versión de la regla única de unidades con que se revalidó: un
      // literal que permite comprobar en la imagen y en vivo qué código corre.
      reglaDeUnidades: MARCA_REGLA_DE_UNIDADES,
      cantidad: revision.cuantasAplicables,
      seleccionadas: filas.length,
      // Seleccionadas que la revalidación descartaría. Si es > 0, el usuario
      // marcó filas que ya no se pueden aplicar y conviene que lo sepa antes.
      noAplicables: revision.omitidas.length,
      // Y CON QUÉ MOTIVO CADA UNA. El número solo decía cuántas; el motivo es lo
      // que permite decirle a la persona qué pasó y qué hacer.
      omitidas: revision.omitidas,
      porMotivo: revision.porMotivo,
      costoTotalAnterior: Math.round(costoTotalAnterior * 100) / 100,
      costoTotalNuevo: Math.round(costoTotalNuevo * 100) / 100,
      variacionPct,
      conAlerta,
    });
  } catch (e) {
    console.error("[listas/aplicar/previo] error:", e);
    return NextResponse.json({ ok: false, error: "No se pudo calcular el resumen." }, { status: 500 });
  }
}

export async function POST(req, context) {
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
    const { session, grupoId, localId } = scope;

    const { id } = await context.params;
    const importacionId = Number(id);
    if (!Number.isInteger(importacionId)) {
      return NextResponse.json({ ok: false, error: "Id inválido." }, { status: 400 });
    }

    const body = await req.json().catch(() => ({}));
    const modoPedido = body?.modoPrecioVenta;
    if (modoPedido !== undefined && modoPedido !== null && !modoPrecioVentaValido(modoPedido)) {
      return NextResponse.json(
        { ok: false, error: "Modo de precio de venta inválido." },
        { status: 400 }
      );
    }
    const modoPrecioVenta = resolverModoPrecioVenta(modoPedido);

    const importacion = await prisma.importacionListaProveedor.findFirst({
      where: { id: importacionId, grupoId, ...importacionDeProveedorPropioWhere(scope.localId, acceso.session.esAdmin) },
      select: {
        id: true, estado: true, proveedorId: true, localOperativoId: true,
        // CON QUÉ LECTOR SE LEYÓ ESTA LISTA. Es lo que decide la configuración
        // con la que se revalida cada fila antes de escribir un costo.
        parser: true,
        recargoPct: true, archivoNombre: true, aplicadaEn: true,
        aumentoEsperadoMinPct: true, aumentoEsperadoMaxPct: true, impuestoAdicionalPct: true,
        aplicadas: true, omitidas: true, modoPrecioVenta: true,
        // PARA QUÉ SE SUBIÓ. Ver el comentario del mismo campo en el GET: sin
        // él, `modoDeImportacion` contesta ACTUALIZAR y el corte no se dispara.
        modo: true,
        proveedor: { select: { id: true, nombre: true } },
      },
    });
    if (!importacion) {
      return NextResponse.json({ ok: false, error: "Importación no encontrada." }, { status: 404 });
    }

    // ── UNA LISTA DE CONTROL NO ESCRIBE ──────────────────────────────────
    //
    // Va antes de la idempotencia y de todo lo demás: es lo primero que se
    // contesta porque no depende del estado de nada, solo de para qué se subió.
    if (modoDeImportacion(importacion) === MODO_LISTA.CONTROLAR) {
      return NextResponse.json(
        { ok: false, error: textoOmision(MOTIVO_OMISION.LISTA_DE_CONTROL), modo: MODO_LISTA.CONTROLAR },
        { status: 409 }
      );
    }

    // ── Idempotencia: ya aplicada → se devuelve lo de antes, sin escribir ──
    if (importacion.estado === ESTADO_IMPORTACION.APLICADA) {
      return NextResponse.json({
        ok: true,
        yaAplicada: true,
        aplicadaEn: importacion.aplicadaEn,
        modoPrecioVenta: importacion.modoPrecioVenta,
        resumen: { aplicadas: importacion.aplicadas, omitidas: importacion.omitidas, motivos: [] },
        detalle: await resultadoPrevio(importacionId),
      });
    }

    if (!esImportacionAbierta(importacion.estado)) return listaCerrada();

    // La propiedad del costo depende de DÓNDE se opera. Aplicar desde una
    // ubicación distinta de la que concilió cambiaría en silencio qué productos
    // son tocables: mejor frenar y decirlo.
    if (Number(importacion.localOperativoId) !== Number(localId)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Esta importación se concilió desde otra ubicación. Cambiá el contexto a esa ubicación para aplicarla.",
        },
        { status: 409 }
      );
    }

    const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
    // La CABECERA viaja en el contexto porque de ahí sale el rango con el que se
    // evalúa cada fila que no tiene uno congelado. Sin ella, `revalidarFila`
    // preguntaría sin rango y omitiría todo.
    const contexto = { operandoEnLocalId: Number(localId), depositoLocalId, cabecera: importacion };
    // El impuesto adicional con el que se concilió ESTA lista entra en la
    // configuración, igual que en `importar`. Si se tomara el de la ficha del
    // proveedor, cambiárselo hoy reescribiría el costo de una lista vieja.
    const reg = resolverParserPorId(importacion.parser);
    if (!reg.ok) {
      return NextResponse.json({ ok: false, error: reg.error }, { status: 409 });
    }
    const config = { ...reg.config, impuestoAdicionalPct: numeroONull(importacion.impuestoAdicionalPct) };
    const recargoPct = Number(importacion.recargoPct);
    const usuarioId = Number(session?.id ?? session?.userId) || null;

    // ── La transacción ───────────────────────────────────────────────────
    const salida = await prisma.$transaction(async (tx) => {
      // Metadata para el Libro de Costos: no cambia qué costo se escribe.
      await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.LISTA_PROVEEDOR_APLICAR, referencia: importacionId });
      // Y para la historia del precio de venta: quién y la operación `lista:<id>`.
      await declararContextoDePrecio(tx, { origen: ORIGEN_PRECIO.LISTA_PROVEEDOR, operacion: operacionDeLaLista(importacionId), usuarioId });

      // Idempotencia dentro de la transacción: dos pedidos simultáneos que
      // hayan pasado el chequeo de afuera no pueden escribir los dos. Con la
      // cabecera tomada, el segundo espera y lee lo que dejó el primero.
      const estado = await tomarLista(tx, importacionId);
      if (!esImportacionAbierta(estado)) {
        return estado === ESTADO_IMPORTACION.APLICADA ? { carrera: true } : { cerrada: true };
      }

      const filas = await tx.importacionListaFila.findMany({
        where: { importacionId, seleccionada: true, aplicada: false },
        orderBy: { filaExcel: "asc" },
      });

      if (filas.length === 0) {
        return { vacia: true };
      }

      const baseIds = [...new Set(filas.map((f) => f.productoBaseId).filter((x) => x !== null))];
      // Tomadas antes de leerlas (2026-12-27): un costo que alguien cambió en el
      // medio ya está en lo que se lee, y `revalidarFila` omite la fila; el que
      // llega después espera. Antes se pisaba sin decir nada.
      await tomarFichasYUbicaciones(tx, baseIds);
      const productos = await tx.productoBase.findMany({
        where: { id: { in: baseIds }, grupoId },
        // Los campos que `revalidarFila` mira, en un solo lugar. El producto dado
        // de baja llega igual y lo rechaza la revalidación, dentro de la misma
        // transacción que escribe.
        select: CAMPOS_PRODUCTO_PARA_REVALIDAR,
      });
      // La misma caja recordada que en la previa, leída en la misma transacción
      // que escribe.
      const cajas = await cargarLecturasRecordadas(tx, {
        grupoId,
        proveedorId: importacion.proveedorId,
        productoBaseIds: baseIds,
      });
      const porId = new Map(productos.map((p) => [p.id, conLoRecordado(p, cajas.get(p.id))]));

      const overrides = await tx.productoLocal.findMany({
        where: { baseId: { in: baseIds } },
        select: {
          id: true, baseId: true, localId: true, precio_costo: true, precio_venta: true, margen: true,
          // La regla de la ubicación: una fila en recargo fijo por unidad no se
          // recalcula con el margen viejo que pueda arrastrar.
          reglaPrecio: true, recargoFijoUnidad: true,
        },
      });
      const overridesPorBase = new Map();
      for (const o of overrides) {
        if (!overridesPorBase.has(o.baseId)) overridesPorBase.set(o.baseId, []);
        overridesPorBase.get(o.baseId).push(o);
      }

      const detalle = [];
      const omitidasPorMotivo = new Map();
      const ahora = new Date();

      // ── Los vínculos que deja esta tanda ──────────────────────────────
      //
      // Se juntan acá y se insertan de una sola vez al final de la transacción.
      // Ver la nota larga más abajo, en el insert.
      const vinculosNuevos = new Map();

      // ── LAS ESCRITURAS SE JUNTAN Y VAN EN LOTE (2026-11-25) ─────────────
      //
      // El bucle decide igual que siempre y con los mismos datos —el producto
      // y los precios por local leídos arriba, que ninguna escritura de este
      // bucle cambiaba—; lo que cambió es que en vez de un `update` por
      // escritura se anotan acá, en orden, y se escriben juntas después del
      // bucle (`escrituraEnLote.js`). Eran 1.882 idas y vueltas para 180
      // precios de Arcor.
      const escrituras = { ProductoBase: [], ProductoLocal: [], ImportacionListaFila: [] };
      const ordenDeEscritura = [];
      // Los locales a los que un renglón de esta tanda ya les escribió el precio.
      const conVentaEscrita = new Set();
      const escribir = (modelo, id, data) => {
        escrituras[modelo].push({ id, data });
        ordenDeEscritura.push({ modelo, id });
      };

      for (const fila of filas) {
        const base = fila.productoBaseId === null ? null : porId.get(fila.productoBaseId) ?? null;
        const v = revalidarFila({ fila, base, contexto, config, recargoPct });

        if (!v.aplicable) {
          if (!omitidasPorMotivo.has(v.motivo)) omitidasPorMotivo.set(v.motivo, []);
          omitidasPorMotivo.get(v.motivo).push(fila.id);
          detalle.push({
            filaId: fila.id,
            codigo: fila.codigoCrudo,
            producto: base?.nombre ?? fila.descripcionProveedor,
            resultado: RESULTADO_FILA.OMITIDA,
            motivo: v.motivo,
            textoMotivo: textoOmision(v.motivo),
            costoAnterior: v.costoActual,
            costoNuevo: null,
            ventaAnterior: base?.precio_venta === undefined || base?.precio_venta === null ? null : Number(base.precio_venta),
            ventaNueva: null,
          });
          continue;
        }

        const costoAnterior = Number(base.precio_costo);
        const ventaAnteriorMaestra = base.precio_venta === null ? null : Number(base.precio_venta);
        const costoNuevo = v.costoNuevo;

        // ── Maestro ────────────────────────────────────────────────────
        const ubicaciones = overridesPorBase.get(base.id) ?? [];
        const duenoLocalId = localPropietarioDelCosto(base.creadoEnLocalId, depositoLocalId);
        const regla = reglaQueVale({ ficha: base, duena: ubicaciones.find((u) => u.localId === duenoLocalId) ?? null });
        const ventaMaestra = ventaParaModo({
          modo: modoPrecioVenta,
          costo: costoNuevo,
          margenConfigurado: regla.margen,
          reglaPrecio: regla.reglaPrecio,
          recargoFijoUnidad: regla.recargoFijoUnidad,
          unidadMedida: base.unidad_medida,
          factorPack: base.factor_pack,
          redondeo100: base.redondeo_100 === true,
        });
        const dataBase = { precio_costo: costoNuevo };
        if (ventaMaestra.aplica) dataBase.precio_venta = ventaMaestra.precioFinal;
        escribir("ProductoBase", base.id, dataBase);

        // ── Overrides por ubicación ────────────────────────────────────
        //
        // El costo llega a todas, tengan el que tengan: un local no puede cargar
        // el de un producto del depósito, así que uno distinto es uno viejo.
        // Antes esas filas se salteaban y quedaban trabadas para siempre: en la
        // lista 38 (2026-12-16) un producto pasó de 15.000 a 18.988,46 y un local
        // siguió en 13.800.
        //
        // Qué precio le toca a cada local lo decide `ventasDeLasUbicaciones`, que
        // con "mantener el precio" no se pregunta. Con el producto en dos
        // renglones manda el último, así que si ése deja el precio como estaba hay
        // que devolver el que puso el anterior.
        const ventas =
          modoPrecioVenta === MODO_PRECIO_VENTA.RECALCULAR_POR_MARGEN
            ? ventasDeLasUbicaciones({
                ficha: base,
                filas: ubicaciones,
                duenoLocalId,
                costoAnterior,
                costoNuevo,
                ventaDeLaFicha: ventaMaestra.aplica ? ventaMaestra.precioFinal : base.precio_venta,
                sinBajar: true,
              })
            : new Map();
        for (const ov of ubicaciones) {
          const dataLocal = { precio_costo: costoNuevo };
          if (ventas.has(ov.id)) {
            dataLocal.precio_venta = ventas.get(ov.id);
            conVentaEscrita.add(ov.id);
          } else if (conVentaEscrita.has(ov.id)) {
            dataLocal.precio_venta = ov.precio_venta;
          }
          escribir("ProductoLocal", ov.id, dataLocal);
        }

        // ── Historial de la fila ───────────────────────────────────────
        escribir("ImportacionListaFila", fila.id, {
          aplicada: true,
          // Deja de estar seleccionada: una fila cerrada marcada para aplicar
          // es una contradicción, y ensucia los contadores de la tanda
          // siguiente.
          seleccionada: false,
          costoAplicado: costoNuevo,
          costoPrevioAplicacion: costoAnterior,
          ventaAnterior: ventaAnteriorMaestra,
          ventaNueva: ventaMaestra.aplica ? ventaMaestra.precioFinal : ventaAnteriorMaestra,
          aplicadaEn: ahora,
          aplicadaPorUsuarioId: usuarioId,
          resultadoAplicacion: RESULTADO_FILA.APLICADA,
          motivoAplicacion: null,
        });

        // ── El macheo aprendido ────────────────────────────────────────
        //
        // Recién acá, con el costo ya escrito en ESTE producto desde ESTA fila.
        // Es la evidencia de que el vínculo sirvió para actuar; un macheo por
        // sufijo que nadie aplicó sigue siendo una suposición y no se guarda.
        const aprendido = vinculoAPersistirAlAplicar(fila);
        if (aprendido.persistir) {
          // La clave del índice único. Si dos filas de la misma tanda traen el
          // mismo código, queda una sola: insertar las dos haría que el propio
          // INSERT chocara consigo mismo.
          vinculosNuevos.set(aprendido.codigoInterno, {
            grupoId,
            proveedorId: importacion.proveedorId,
            productoBaseId: base.id,
            codigoInterno: aprendido.codigoInterno,
            descripcionProveedor: fila.descripcionProveedor ?? null,
            activo: true,
            // Queda escrito que lo dedujo el motor y no una persona: es lo que
            // permite revocar los deducidos sin tocar los humanos.
            origenAlta: ORIGEN_ALTA_VINCULO.APLICACION_AUTOMATICA,
          });
        }

        detalle.push({
          filaId: fila.id,
          codigo: fila.codigoCrudo,
          producto: base.nombre,
          resultado: RESULTADO_FILA.APLICADA,
          motivo: null,
          textoMotivo: null,
          costoAnterior,
          costoNuevo,
          ventaAnterior: ventaAnteriorMaestra,
          ventaNueva: ventaMaestra.aplica ? ventaMaestra.precioFinal : ventaAnteriorMaestra,
        });
      }

      // ── Las escrituras del bucle, en lote, con su auditoría ──────────────
      //
      // En el orden del bucle (`conSuAuditoria`).
      await conSuAuditoria(tx, ordenDeEscritura, async () => {
        await escribirEnLote(tx, "ProductoBase", escrituras.ProductoBase, ahora);
        await escribirEnLote(tx, "ProductoLocal", escrituras.ProductoLocal, ahora);
        await escribirEnLote(tx, "ImportacionListaFila", escrituras.ImportacionListaFila, ahora);
      });

      // Las omitidas se marcan por grupo de motivo: son pocos motivos y muchas
      // filas. `aplicada` queda en false a propósito — omitir no es aplicar.
      for (const [motivo, ids] of omitidasPorMotivo) {
        await tx.importacionListaFila.updateMany({
          where: { id: { in: ids }, importacionId },
          data: {
            resultadoAplicacion: RESULTADO_FILA.OMITIDA,
            motivoAplicacion: motivo,
            aplicadaEn: ahora,
            aplicadaPorUsuarioId: usuarioId,
          },
        });
      }

      // ── Los vínculos aprendidos, en un solo insert ─────────────────────
      //
      // `skipDuplicates` es lo que hace esto SEGURO, y no solo idempotente. Se
      // traduce a un ON CONFLICT DO NOTHING sobre el índice único
      // (grupoId, proveedorId, codigoInterno), así que:
      //
      //   · si el vínculo ya existe igual, no pasa nada;
      //   · si el código ya está vinculado a OTRO producto, NO se repunta. Ese
      //     conflicto es una decisión de una persona —la ruta de vincular a mano
      //     lo devuelve para que alguien lo mire— y aplicar una tanda no puede
      //     resolverlo en silencio;
      //   · si el vínculo existe pero está INACTIVO, no se resucita. Alguien lo
      //     dio de baja a propósito y un lote no revierte esa decisión.
      //
      // Un `create` con try/catch no serviría: en Postgres el error de unicidad
      // aborta la transacción entera, y se caerían los costos ya escritos.
      let vinculosGuardados = 0;
      if (vinculosNuevos.size > 0) {
        const r = await tx.productoCodigoProveedor.createMany({
          data: [...vinculosNuevos.values()],
          skipDuplicates: true,
        });
        vinculosGuardados = r.count;
      }

      const resumen = resumirAplicacion(detalle);

      // ── El estado final depende de lo que QUEDE ────────────────────────
      //
      // Antes se ponía APLICADA siempre, y eso cerraba la importación entera
      // aunque quedaran ochocientas filas por revisar: no se podía vincular,
      // ni seleccionar, ni aplicar una segunda tanda. Aplicar una tanda no es
      // terminar el trabajo.
      //
      // Pendiente = fila no aplicada, no excluida a mano y en un estado que
      // todavía admite una decisión. Una fila SIN_CAMBIOS o con ERROR no está
      // pendiente: no hay nada que decidir sobre ella.
      const pendientes = await tx.importacionListaFila.count({
        where: {
          importacionId,
          aplicada: false,
          excluidaManual: false,
          estado: { in: ["LISTO_PARA_ACTUALIZAR", "NO_MACHEADO", "FACTOR_DUDOSO", "CODIGO_DUPLICADO"] },
        },
      });

      // Los contadores ACUMULAN entre tandas: son el total de la importación,
      // no el de la última corrida.
      const yaAplicadas = await tx.importacionListaFila.count({
        where: { importacionId, aplicada: true },
      });
      const yaOmitidas = await tx.importacionListaFila.count({
        where: { importacionId, resultadoAplicacion: "OMITIDA" },
      });

      await tx.importacionListaProveedor.update({
        where: { id: importacionId },
        data: {
          estado: pendientes > 0
            ? ESTADO_IMPORTACION.PARCIALMENTE_APLICADA
            : ESTADO_IMPORTACION.APLICADA,
          aplicadaEn: ahora,
          aplicadaPorUsuarioId: usuarioId,
          modoPrecioVenta,
          aplicadas: yaAplicadas,
          omitidas: yaOmitidas,
        },
      });

      // ── LA FILA DE LA OPERACIÓN, EN LA MISMA TRANSACCIÓN (2026-12-05) ──
      //
      // El antes y el después de cada producto ya los registra el interceptor
      // (`registrarEscriturasEnLote`, arriba). Faltaba la aplicación misma: una
      // fila con el resumen, a la que las de los productos apuntan por
      // `operacionId` (se siembra abajo, con la transacción confirmada).
      const nombreOp = `Lista de ${importacion.proveedor?.nombre ?? "proveedor"} #${importacionId}`;
      const fila = await registrarEnBitacora(tx, {
        accion: "lista_proveedor.aplicar",
        entidad: "Lista de proveedor",
        entidadId: importacionId,
        entidadNombre: nombreOp,
        localId: Number(localId),
        grupoId,
        cambios: [
          {
            entidad: "Lista de proveedor",
            nombre: nombreOp,
            id: String(importacionId),
            motivosOmision: resumen.motivos.map((m) => ({ motivo: m.motivo, cantidad: m.cantidad })),
            campos: [
              { label: "Archivo", antes: null, despues: importacion.archivoNombre ?? null },
              { label: "Precio de venta", antes: null, despues: modoPrecioVenta ?? null },
              { label: "Productos aplicados", antes: null, despues: String(resumen.aplicadas) },
              { label: "Omitidos", antes: null, despues: String(resumen.omitidas) },
              { label: "Pendientes", antes: null, despues: String(pendientes) },
            ],
          },
        ],
      });

      return { resumen, detalle, pendientes, vinculosGuardados, bitacoraId: fila.id };
    }, OPCIONES_TX_LISTA_ENTERA);
    // Las filas de los productos (las escribe el flush, después de la
    // respuesta) quedan vinculadas a la de la operación.
    if (salida.bitacoraId) seedAuditoria({ bitacoraOperacionId: salida.bitacoraId });

    // La cancelaron o la terminaron mientras se aplicaba: lo mismo que afuera.
    if (salida.cerrada) return listaCerrada();
    if (salida.carrera) {
      return NextResponse.json({
        ok: true,
        yaAplicada: true,
        conflictoIdempotente: true,
        detalle: await resultadoPrevio(importacionId),
      });
    }
    if (salida.vacia) {
      return NextResponse.json(
        { ok: false, error: "No hay filas seleccionadas para aplicar." },
        { status: 409 }
      );
    }

    return NextResponse.json({
      ok: true,
      yaAplicada: false,
      modoPrecioVenta,
      proveedor: importacion.proveedor?.nombre ?? null,
      archivo: importacion.archivoNombre,
      resumen: salida.resumen,
      // Cuántos macheos quedaron aprendidos para la próxima lista del proveedor.
      vinculosGuardados: salida.vinculosGuardados ?? 0,
      detalle: salida.detalle,
      pendientes: salida.pendientes,
      // Si quedan pendientes, la importación NO terminó. La pantalla lo usa
      // para no decir "listo" cuando falta trabajo.
      finalizada: salida.pendientes === 0,
    });
  } catch (e) {
    console.error("[listas/aplicar] error:", e);
    return NextResponse.json(
      { ok: false, error: "No se pudo aplicar la lista. No se modificó ningún costo." },
      { status: 500 }
    );
  }
}
