import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { mergeBaseLocalToUi, splitUiToDb } from "@/lib/mappers/producto";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveScope } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { normalizarCodigosBarra, validarUnicidadCodigos } from "@/lib/productos/validarCodigosBarra";
import {
  cambioElPrecioEfectivo,
  localesQueQuedanRevisados,
} from "@/lib/productos/revisionDePrecio";
import { esComboBase } from "@/lib/combos/guards";
import { tomarFichas } from "@/lib/productos/tomarProductos";
import {
  campoDelError,
  modoPedidoValido,
  textoDeLosErrores,
  validarConfiguracionOperativa,
} from "@/lib/productos/configuracionOperativa";
import {
  puedeEditarCosto,
  mensajeCostoNoEditable,
  mismoCosto,
  localPropietarioDelCosto,
  resolverRutaEdicion,
  mensajeProductoAjeno,
  mensajeFichaMaestraNoEditable,
} from "@/lib/productos/propiedadCosto";
import {
  normalizarCodigoPropio,
  esRedundanteConGlobalPropio,
  buscarColisionCodigoPropio,
  mensajeColisionCodigoPropio,
} from "@/lib/productos/codigoBarraPropio";
import { validarRecargoServicioPct } from "@/lib/pos-ventas/servicios";
import { propagarCostoALocales, SELECT_FICHA_PARA_PROPAGAR, UBICACIONES_SELECT } from "@/lib/precios/propagarCostoALocales";
import { esElMismoPrecio, filaNuevaDeUbicacion, reglaQueQueda, reglaQueVale, sigueAlDeposito } from "@/lib/precios/reglaDeLaUbicacion";
import { precioDeLaUbicacion } from "@/lib/precios/precioDeLaUbicacion";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { ORIGEN_PRECIO, contextoDelEditor, declararContextoDePrecio, esOperacionDeshacer } from "@/lib/precios/contextoDePrecio";
import { getStore } from "@/lib/auditoria/contexto";
import {
  TEXTO_CAMBIO_DE_ESCALA,
  cambiarSueltosPorUnidad,
  interpretarSueltosPorUnidad,
} from "@/lib/productos/cambioDeEscala";

const TEXTO_PRECIO_SUELTO_INVALIDO = "El precio del suelto tiene que ser mayor que cero, o quedar vacío.";

// ── Detección de "guardado engañoso" ────────────────────────────────────────
// Cuando la ruta es 'override' (un local edita un producto de depósito), SOLO se
// persiste el override de ProductoLocal. Si el payload trae cambios en la FICHA
// MAESTRA (que ese alcance NO guarda), hay que RECHAZAR en vez de descartarlos en
// silencio. Se comparan con normalización por tipo para no dar falsos positivos
// por formato (el front reenvía los valores actuales de la base).
const _eqNum = (a, b) => {
  const na = a === null || a === undefined || a === "" ? null : Number(a);
  const nb = b === null || b === undefined || b === "" ? null : Number(b);
  if (na === null && nb === null) return true;
  if (na === null || nb === null) return false;
  if (Number.isNaN(na) || Number.isNaN(nb)) return false;
  return Math.abs(na - nb) < 1e-6;
};
const _eqStr = (a, b) => {
  const sa = a === null || a === undefined ? "" : String(a).trim();
  const sb = b === null || b === undefined ? "" : String(b).trim();
  return sa === sb;
};
const _eqBool = (a, b) => Boolean(a) === Boolean(b);
const _dayOf = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};
const _eqDate = (a, b) => _dayOf(a) === _dayOf(b);

// Campos MAESTROS que edita `editarBase` y NO edita `editarOverride`. Se comparan
// SOLO campos que el formulario reenvía fielmente (sin inyección de defaults que
// falsee un cambio): quedan fuera los recompuestos por el front (modo_pedido,
// modo_envio, recargoServicioDefaultPct) y los que no viajan (modo_stock,
// pesoPromedioKg). `factor_pack` se trata aparte (el form lo fuerza a 1 en "unidad").
// Los overrides locales (precio_venta/margen/activo/recargoServicioPct) NO son maestros.
const CAMPOS_FICHA_MAESTRA = [
  ["nombre", _eqStr], ["descripcion", _eqStr], ["sku", _eqStr],
  ["codigo_barra", _eqStr], ["codigo_barra_secundario", _eqStr],
  ["categoria_id", _eqNum], ["proveedor_id", _eqNum], ["proveedor2_id", _eqNum],
  ["proveedor3_id", _eqNum], ["area_fisica_id", _eqNum],
  ["unidad_medida", _eqStr],
  ["peso_kg", _eqNum], ["volumen_ml", _eqNum],
  ["modoCompraProveedor", _eqStr], ["pesoReferenciaKg", _eqNum],
  ["pesoEsFijo", _eqBool], ["modoVentaDeposito", _eqStr],
  ["actualizaPromedioPorRecepcion", _eqBool],
  ["precio_sugerido", _eqNum], ["iva_porcentaje", _eqNum],
  ["fecha_vencimiento", _eqDate],
  ["redondeo_100", _eqBool], ["imagen_url", _eqStr],
  ["modalidad", _eqStr],
];

// factor_pack: el formulario lo fuerza a 1 cuando la unidad es "unidad" (donde el
// factor es irrelevante). Normalizamos ambos lados con la unidad ALMACENADA para no
// marcar un cambio inexistente.
function _factorNorm(v, unidadAlmacenada) {
  if (unidadAlmacenada === "unidad") return 1;
  return v === null || v === undefined || v === "" ? null : Number(v);
}

/** Devuelve el nombre del primer campo maestro cambiado respecto de la base, o null. */
function detectarCambioFichaMaestra(baseData, base) {
  for (const [k, eq] of CAMPOS_FICHA_MAESTRA) {
    if (!eq(baseData[k], base[k])) return k;
  }
  if (!_eqNum(_factorNorm(baseData.factor_pack, base?.unidad_medida), _factorNorm(base?.factor_pack, base?.unidad_medida))) {
    return "factor_pack";
  }
  // Los nombres de la unidad y del bulto (tercer nivel de empaque) solo se
  // comparan si el cliente los mandó: uno que no los maneja no los cambia.
  for (const k of ["nombre_unidad", "nombre_bulto"]) {
    if (baseData[k] !== undefined && !_eqStr(baseData[k], base?.[k])) return k;
  }
  return null;
}

// ── CADA ESCRITURA DE PRECIO, EN SU PROPIA TRANSACCIÓN (2026-12-06) ─────────
//
// Este editor escribe con el cliente raíz, y ahí una configuración local de la
// transacción muere antes de escribir: la historia del precio de venta y el
// libro de costos no sabrían quién cambió el precio ni desde dónde. Por eso
// cada escritura de costo o de venta pasa por `escribir`, que la corre en una
// transacción propia con el contexto declarado (`declararContextoDePrecio`) y
// el origen del costo. Una sentencia sola ya era atómica, así que eso no cambia
// nada; la propagación del costo, que son varias, pasa a ser todo o nada.
//
// `origen` permite pisar el origen del precio de una escritura: la propagación
// recalcula la venta por margen y queda RECALCULO_MARGEN, con la misma
// operación que el resto de la edición.
//
// Cada una toma la ficha antes que las ubicaciones, como aplicar una lista: sin
// eso, dos ubicaciones escritas en otro orden se cruzaban con ella.
function escritorDePrecio(contexto, baseId) {
  return (escribir, { origen = contexto.origen } = {}) =>
    prisma.$transaction(
      async (tx) => {
        if (esOperacionDeshacer(contexto.operacion)) {
          await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.DESHACER_CAMBIO_PRECIO });
        } else {
          await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.EDICION_PRODUCTO });
        }
        await declararContextoDePrecio(tx, { ...contexto, origen });
        await tomarFichas(tx, [baseId]);
        return escribir(tx);
      },
      { timeout: 30000 }
    );
}

// Lleva a las demás ubicaciones lo que el dueño cambió en la ficha. Qué cambió se
// mide contra la ficha de ANTES: guardar sin tocar costo, precio ni regla no mueve
// ningún precio de otra ubicación. Corre con la fila del dueño ya guardada.
async function syncFromBaseToLocales(baseId, cambios, escribir) {
  // El recálculo vive en un único lugar (lib/precios/propagarCostoALocales),
  // compartido con el flujo de compras. Tenerlo duplicado era lo que permitía que los
  // dos caminos se comportaran distinto: por edición se propagaba a todos los locales
  // y por compra solo al que compraba.
  const propagacion = await escribir((tx) => propagarCostoALocales(tx, cambios), { origen: ORIGEN_PRECIO.RECALCULO_MARGEN });

  const enRiesgo = propagacion.sinMargen.filter((x) => x.bajoCosto);
  if (enRiesgo.length > 0) {
    console.warn(
      `[productos/editar] producto ${baseId}: costo ${cambios.costo} y ${enRiesgo.length} ubicación(es) ` +
        `sin margen configurado quedaron por debajo del costo: ` +
        enRiesgo.map((x) => `local ${x.localId} ($${x.precioVenta})`).join(", ")
    );
  }
}

export async function PUT(req, context) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { id } = await context.params;
    const baseId = Number(id);

    if (!baseId || Number.isNaN(baseId)) {
      return NextResponse.json(
        { ok: false, error: "ID inválido" },
        { status: 400 }
      );
    }

    const url = new URL(req.url);
    const qLocal = url.searchParams.get("localId");

    // Alcance seguro: no-admin no puede indicar un localId ajeno (→403); admin usa
    // contexto explícito. El grupo se deriva del alcance, NUNCA del cliente.
    const scope = await resolveScope(req, { explicitLocalId: qLocal });
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto },
        { status: scope.status }
      );
    }
    const { grupoId } = scope;

    // Existencia + pertenencia al grupo del alcance.
    const baseScope = await prisma.productoBase.findUnique({
      where: { id: baseId },
      select: { id: true, grupoId: true, es_combo: true, creadoEnLocalId: true, precio_costo: true, sueltos_por_unidad: true },
    });
    if (!baseScope) {
      return NextResponse.json({ ok: false, error: "Producto no encontrado" }, { status: 404 });
    }
    if (baseScope.grupoId !== grupoId) {
      // Recurso de otro grupo en una MODIFICACIÓN → 403.
      return NextResponse.json({ ok: false, error: "Producto fuera de tu alcance." }, { status: 403 });
    }

    const payload = await req.json();

    // Quién, por dónde y en qué operación: lo que leen la historia del precio y
    // el libro de costos (ver `escritorDePrecio`).
    const store = getStore();
    const escribir = escritorDePrecio(
      contextoDelEditor({ usuarioId: session.id, origenDelPedido: store?.origen ?? null, operacionDePrecio: store?.operacionDePrecio ?? null }),
      baseId
    );

    // ── PROPIEDAD DEL COSTO ──────────────────────────────────────────────
    // El costo (base y override) solo lo administra el DUEÑO del producto:
    // el depósito para productos de depósito; el local creador para exclusivos.
    // La ubicación que opera se toma del alcance autorizado (server-side), nunca
    // de un flag del cliente. Un intento de un no-dueño de CAMBIAR el costo → 403;
    // si el costo viene igual al actual (reenvío del form), se ignora sin error.
    const operandoEnLocalId = Number(scope.localId);
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId);
    const duenoLocalId = localPropietarioDelCosto(baseScope.creadoEnLocalId, depositoLocalId);
    const puedeCosto = puedeEditarCosto(operandoEnLocalId, baseScope.creadoEnLocalId, depositoLocalId);
    if (!puedeCosto) {
      // Costo efectivo actual en la ubicación que opera (override ?? maestro).
      let overrideCost = null;
      if (operandoEnLocalId > 0) {
        const ov = await prisma.productoLocal.findFirst({
          where: { baseId, localId: operandoEnLocalId },
          select: { precio_costo: true },
        });
        overrideCost = ov?.precio_costo ?? null;
      }
      const currentCost = overrideCost ?? baseScope.precio_costo;
      const submitted = payload.precio_costo;
      const intentaCambiar =
        submitted !== undefined && submitted !== null && submitted !== "" && !mismoCosto(submitted, currentCost);
      if (intentaCambiar) {
        return NextResponse.json(
          { ok: false, error: mensajeCostoNoEditable(baseScope.creadoEnLocalId, depositoLocalId) },
          { status: 403 }
        );
      }
      // No es dueño y no cambia el costo → seguir editando el resto SIN tocar el costo.
      payload.precio_costo = undefined;
    }

    // Validar proveedores no repetidos
    const toNum = (v) =>
      v === "" || v === null || v === undefined || Number.isNaN(Number(v))
        ? null
        : Number(v);
    const provIds = [toNum(payload.proveedor_id), toNum(payload.proveedor2_id), toNum(payload.proveedor3_id)]
      .filter((v) => v !== null && v !== 0);
    const provSet = new Set(provIds);
    if (provSet.size !== provIds.length) {
      return NextResponse.json(
        { ok: false, error: "Los proveedores no pueden repetirse" },
        { status: 400 }
      );
    }

    // Normalizar y validar códigos de barra (principal + secundario)
    const norm = normalizarCodigosBarra({
      codigoBarra: payload.codigo_barra,
      codigoBarraSecundario: payload.codigo_barra_secundario,
    });
    if (!norm.ok) {
      return NextResponse.json({ ok: false, error: norm.error }, { status: 400 });
    }

    // baseScope ya resuelto arriba (existencia + pertenencia al grupo del alcance).
    if (baseScope) {
      // Impedir convertir un producto en combo (o viceversa) desde este editor.
      if (Boolean(payload.es_combo) !== esComboBase(baseScope)) {
        return NextResponse.json(
          { ok: false, error: "No se puede convertir un producto en combo ni un combo en producto normal." },
          { status: 400 }
        );
      }
      // ── EL ÁMBITO ES EL DEL PRODUCTO, NO EL DE QUIEN EDITA ──────────────
      //
      // `creadoEnLocalId` decide en qué cajas se escanea, así que es contra
      // ésas que el código tiene que estar libre. Editar desde el depósito un
      // producto de Casiano no lo hace competir con los códigos de Mini el 7.
      //
      // ── LA VENTANA DE CONCURRENCIA DE ESTE CAMINO SIGUE ABIERTA ─────────
      //
      // Los caminos de ALTA validan adentro de una transacción y detrás de
      // `bloquearCodigosDelGrupo`. Éste no: la escritura la hacen `editarBase` y
      // `editarOverride`, que propagan precios y no reciben un `tx`. Meterlas en
      // la transacción es un cambio en el motor de precios y va en su propia
      // tanda. Lo que hoy respalda este camino es el índice de la base, que
      // cubre el principal contra otro del MISMO creador y nada más.
      const vUnic = await validarUnicidadCodigos({
        prisma,
        grupoId: baseScope.grupoId,
        ambitoLocalId: baseScope.creadoEnLocalId,
        depositoLocalId,
        baseIdExcluir: baseId,
        principal: norm.principal,
        secundario: norm.secundario,
      });
      if (!vUnic.ok) {
        return NextResponse.json({ ok: false, error: vUnic.error }, { status: 400 });
      }
    }

    payload.codigo_barra = norm.principal;
    payload.codigo_barra_secundario = norm.secundario;

    // separar base vs local con snake_case
    const { baseData, localData } = splitUiToDb(payload);

    // ── CÓDIGO DE BARRAS PROPIO POR UBICACIÓN (opcional) ──────────────────
    // Tercer código, independiente de los dos globales de la base; vive en el
    // ProductoLocal de la ubicación que opera. Se procesa SOLO si el cliente lo envió
    // (undefined = no tocar → compat con clientes que no lo manejan). Se normaliza y
    // se colapsa a null si es redundante con un código global del propio producto.
    const propioEnviado = payload.codigo_barra_propio !== undefined;
    let codigoPropio = null;
    if (propioEnviado) {
      codigoPropio = normalizarCodigoPropio(payload.codigo_barra_propio);
      if (esRedundanteConGlobalPropio(codigoPropio, norm.principal, norm.secundario)) {
        codigoPropio = null;
      }
    }

    // ── RUTEO POR PROPIEDAD (no por es_deposito) ──────────────────────────
    // Dueño → edita la ficha maestra (base). Local NO dueño de un producto de
    // depósito → solo su override. Producto exclusivo de otro local → denegado.
    // El admin conserva su comportamiento vigente por ubicación.
    const esDepositoContext = depositoLocalId != null && operandoEnLocalId === depositoLocalId;
    const ruta = resolverRutaEdicion({
      esAdmin: !!scope.session?.esAdmin,
      operandoEnLocalId,
      esDepositoContext,
      creadoEnLocalId: baseScope.creadoEnLocalId,
      depositoLocalId,
    });

    if (ruta === "deny") {
      return NextResponse.json({ ok: false, error: mensajeProductoAjeno() }, { status: 403 });
    }

    // Validar COLISIÓN del código propio dentro de la ubicación operante, ANTES de
    // persistir (contra código propio de otro producto + globales de otros productos
    // visibles acá). El índice único (localId, codigo_barra_propio) es el respaldo
    // ante concurrencia (P2002, más abajo).
    if (propioEnviado && codigoPropio != null) {
      const colision = await buscarColisionCodigoPropio({
        db: prisma, localId: operandoEnLocalId, codigo: codigoPropio, baseIdExcluir: baseId,
      });
      if (colision) {
        return NextResponse.json(
          { ok: false, error: mensajeColisionCodigoPropio(colision, codigoPropio) },
          { status: 409 }
        );
      }
    }

    // Editar la base o el override (capturamos la respuesta para luego persistir el
    // código propio en la MISMA ubicación operante, cualquiera sea la ruta).
    let resp;
    // ── TERCER NIVEL DE EMPAQUE: LOS SUELTOS POR UNIDAD Y SU PRECIO ─────────
    //
    // Los sueltos por unidad cambian qué significa el stock, así que no se
    // guardan como un campo más: van por `cambiarSueltosPorUnidad`, que en UNA
    // transacción guarda el dato y reinterpreta stock, tránsito, límites y
    // combos, o no escribe nada y dice por qué. Corre antes que el resto de la
    // ficha: si se rechaza, no se guardó nada.
    const sueltos = interpretarSueltosPorUnidad(payload.sueltos_por_unidad);
    if (sueltos.ok === false) {
      return NextResponse.json({ ok: false, error: sueltos.error, campo: "sueltos_por_unidad" }, { status: 400 });
    }
    const sueltosFinales = sueltos.ok ? sueltos.valor : baseScope.sueltos_por_unidad ?? null;
    if (sueltosFinales !== null && baseData.unidad_medida === "kg") {
      return NextResponse.json({ ok: false, error: TEXTO_CAMBIO_DE_ESCALA.KG, campo: "sueltos_por_unidad" }, { status: 400 });
    }
    // La configuración operativa, con la misma función que el formulario,
    // `crear_producto` y `cambiar_configuracion_operativa`: las reglas que ya
    // tenía el formulario —factor en pack y cajón, compra por pieza solo en
    // kg— y la de esta ruta, la venta por pieza del depósito solo en kg
    // (Mogul Gusanitos Extreme, 2026-11-16). Un servicio no se configura: el
    // formulario tampoco lo valida.
    if (baseData.modalidad !== "IMPORTE_VARIABLE") {
      const configuracion = validarConfiguracionOperativa(baseData);
      if (!configuracion.ok) {
        return NextResponse.json(
          { ok: false, error: textoDeLosErrores(configuracion.errores), campo: campoDelError(configuracion.errores) },
          { status: 400 }
        );
      }
    }
    const precioSuelto = localData.precio_venta_suelto;
    if (precioSuelto !== undefined && precioSuelto !== null && !(Number.isFinite(precioSuelto) && precioSuelto > 0)) {
      return NextResponse.json({ ok: false, error: TEXTO_PRECIO_SUELTO_INVALIDO, campo: "precio_venta_suelto" }, { status: 400 });
    }

    if (ruta === "base") {
      if (sueltos.ok && sueltos.valor !== (baseScope.sueltos_por_unidad ?? null)) {
        const cambio = await prisma.$transaction((tx) =>
          cambiarSueltosPorUnidad(tx, { baseId, nuevo: sueltos.valor, unidadMedida: baseData.unidad_medida })
        );
        if (!cambio.ok) {
          return NextResponse.json({ ok: false, error: cambio.error, campo: "sueltos_por_unidad" }, { status: 409 });
        }
      }
      resp = await editarBase(baseId, baseData, operandoEnLocalId, localData, escribir, duenoLocalId);
    } else {
      // Los sueltos por unidad son de la ficha maestra, como el factor.
      if (sueltos.ok && sueltos.valor !== (baseScope.sueltos_por_unidad ?? null)) {
        return NextResponse.json(
          { ok: false, error: mensajeFichaMaestraNoEditable(), campo: "sueltos_por_unidad" },
          { status: 403 }
        );
      }
      // ruta === "override": producto de depósito editado desde un local. Solo se
      // persiste el override. Si el payload intenta cambiar la ficha maestra (que este
      // alcance NO guarda), rechazar en vez de devolver un éxito engañoso.
      const baseFull = await prisma.productoBase.findUnique({ where: { id: baseId } });
      const campoMaestro = detectarCambioFichaMaestra(baseData, baseFull || {});
      if (campoMaestro) {
        return NextResponse.json(
          { ok: false, error: mensajeFichaMaestraNoEditable(), campo: campoMaestro },
          { status: 403 }
        );
      }
      resp = await editarOverride(baseId, operandoEnLocalId, localData, escribir, duenoLocalId);
    }

    // El precio del suelto es de ESTA ubicación, como su precio de venta: se
    // guarda en su ProductoLocal, cualquiera sea la ruta. Solo si cambió, para
    // no escribir una fila por un guardado que no lo tocó.
    if (precioSuelto !== undefined) {
      const actual = await prisma.productoLocal.findUnique({
        where: { localId_baseId: { localId: operandoEnLocalId, baseId } },
        select: { precio_venta_suelto: true },
      });
      const antes = actual?.precio_venta_suelto == null ? null : Number(actual.precio_venta_suelto);
      if (actual && antes !== precioSuelto) {
        await prisma.productoLocal.update({
          where: { localId_baseId: { localId: operandoEnLocalId, baseId } },
          data: { precio_venta_suelto: precioSuelto },
        });
      }
    }

    // Persistir el código propio en el ProductoLocal de la ubicación operante (existe
    // siempre: el producto está materializado en el local que lo edita). P2002 = otro
    // producto tomó ese código propio concurrentemente → colisión.
    if (propioEnviado) {
      try {
        await prisma.productoLocal.update({
          where: { localId_baseId: { localId: operandoEnLocalId, baseId } },
          data: { codigo_barra_propio: codigoPropio },
        });
      } catch (e) {
        if (e?.code === "P2002") {
          return NextResponse.json(
            { ok: false, error: `El código ${codigoPropio} ya está asignado como código propio de otro producto en esta ubicación.` },
            { status: 409 }
          );
        }
        throw e;
      }
    }

    return resp;
  } catch (e) {
    console.error("ERROR productos/editar:", e);
    // "Error interno" no le dice nada a nadie. Es la deuda que CLAUDE.md tiene
    // anotada, y acá se cobró: una prueba de base recibió este texto por un
    // `PrismaClientValidationError` y hubo que ir al stderr del runner para
    // saber qué campo faltaba. Quien está editando un producto y no puede
    // guardarlo necesita saber por qué.
    return NextResponse.json(
      { ok: false, error: `No se pudo guardar el producto: ${e.message}` },
      { status: 500 }
    );
  }
}

/* ============================================================
   EDITAR PRODUCTO BASE — FIX FINAL
   ============================================================ */

async function editarBase(baseId, baseData, operandoEnLocalId, localData, escribir, duenoLocalId) {
  // ── EL "ANTES" SE LEE ANTES, QUE ES LO ÚNICO QUE LO HACE POSIBLE ─────────
  //
  // Para decidir en qué ubicaciones el precio efectivo CAMBIA hay que conocer el
  // precio que tenían, y después del `update` de la ficha ya no se puede: el
  // valor viejo se perdió. Son dos lecturas baratas —una fila de la ficha y las
  // filas que esta edición alinea— y sin ellas la regla del issue no se puede
  // implementar, solo aproximar.
  //
  // `ubicacionesAAlinear` se arma acá arriba por lo mismo, y más abajo se reusa
  // la misma constante: si se armara dos veces, un día una de las dos cambiaría y
  // la revisión se marcaría en filas distintas de las que se escriben.
  const ubicacionesAAlinear = [{ local: { es_deposito: true } }];
  const opId = Number(operandoEnLocalId);
  if (Number.isInteger(opId) && opId > 0) ubicacionesAAlinear.push({ localId: opId });

  const fichaAntes = await prisma.productoBase.findUnique({
    where: { id: baseId },
    select: SELECT_FICHA_PARA_PROPAGAR,
  });
  const ventaAnteriorDeLaFicha = fichaAntes?.precio_venta ?? null;

  const ubicacionesAntes = await prisma.productoLocal.findMany({
    where: { baseId, OR: ubicacionesAAlinear },
    select: UBICACIONES_SELECT,
  });

  // ¿Quien guarda cambió la regla de SU ubicación? El formulario reenvía el % y el
  // recargo aunque nadie los haya tocado (`reglaQueQueda`).
  const propia = ubicacionesAntes.find((u) => u.localId === opId) ?? null;
  const ventaAnteriorPropia = precioDeLaUbicacion(ventaAnteriorDeLaFicha, propia?.precio_venta);
  const reglaNueva = reglaQueQueda({
    ficha: { ...fichaAntes, unidad_medida: baseData.unidad_medida, factor_pack: baseData.factor_pack, redondeo_100: baseData.redondeo_100 },
    vigente: reglaQueVale({ ficha: fichaAntes, fila: propia, duena: propia }),
    pedido: { margen: baseData.margen, reglaPrecio: localData.reglaPrecio, recargoFijoUnidad: localData.recargoFijoUnidad, precio_venta: baseData.precio_venta },
    precioActual: ventaAnteriorPropia,
    costo: baseData.precio_costo ?? fichaAntes.precio_costo,
  });

  const dataFinal = {
    nombre: baseData.nombre,
    descripcion: baseData.descripcion,
    sku: baseData.sku,
    codigo_barra: baseData.codigo_barra,
    codigo_barra_secundario: baseData.codigo_barra_secundario,

    unidad_medida: baseData.unidad_medida,
    factor_pack: baseData.factor_pack,
    modo_pedido: modoPedidoValido(baseData.modo_pedido, baseData.unidad_medida, baseData.factor_pack),

    peso_kg: baseData.peso_kg,
    volumen_ml: baseData.volumen_ml,

    // `?? undefined`: el costo es NOT NULL en el schema, así que un null (costo
    // ausente o bloqueado por propiedad) significa "no cambiar", nunca "borrar".
    // Elimina el borrado accidental del costo al editar sin tocarlo.
    precio_costo: baseData.precio_costo ?? undefined,
    precio_venta: baseData.precio_venta,
    margen: reglaNueva?.margen ?? baseData.margen,

    precio_sugerido: baseData.precio_sugerido,
    iva_porcentaje: baseData.iva_porcentaje,

    fecha_vencimiento: baseData.fecha_vencimiento,

    redondeo_100: baseData.redondeo_100,
    activo: baseData.activo,

    imagen_url: baseData.imagen_url,
    es_combo: baseData.es_combo,

    // Servicios de importe variable: modalidad + recargo default (validado server-side).
    modalidad: baseData.modalidad === "IMPORTE_VARIABLE" ? "IMPORTE_VARIABLE" : "NORMAL",
    recargoServicioDefaultPct:
      baseData.modalidad === "IMPORTE_VARIABLE"
        ? (validarRecargoServicioPct(baseData.recargoServicioDefaultPct).valido
            ? validarRecargoServicioPct(baseData.recargoServicioDefaultPct).pct
            : 0)
        : null,

    categoria_id: baseData.categoria_id ? Number(baseData.categoria_id) : null,
    proveedor_id: baseData.proveedor_id ? Number(baseData.proveedor_id) : null,
    proveedor2_id: baseData.proveedor2_id ? Number(baseData.proveedor2_id) : null,
    proveedor3_id: baseData.proveedor3_id ? Number(baseData.proveedor3_id) : null,
    area_fisica_id: baseData.area_fisica_id ? Number(baseData.area_fisica_id) : null,
  };

  // Tercer nivel de empaque: los nombres de la unidad y del bulto, si vinieron.
  // Son rótulos: no cambian ninguna cantidad. Los sueltos por unidad ya los
  // guardó `cambiarSueltosPorUnidad`, con su reinterpretación.
  if (baseData.nombre_unidad !== undefined) dataFinal.nombre_unidad = baseData.nombre_unidad;
  if (baseData.nombre_bulto !== undefined) dataFinal.nombre_bulto = baseData.nombre_bulto;

  // Fiambre fields
  if (baseData.modoCompraProveedor !== undefined) {
    dataFinal.modoCompraProveedor = baseData.modoCompraProveedor;
  }
  if (baseData.pesoReferenciaKg !== undefined) {
    dataFinal.pesoReferenciaKg = baseData.pesoReferenciaKg;
  }
  if (baseData.pesoEsFijo !== undefined) {
    dataFinal.pesoEsFijo = baseData.pesoEsFijo;
  }
  if (baseData.modoVentaDeposito !== undefined) {
    dataFinal.modoVentaDeposito = baseData.modoVentaDeposito;
  }
  if (baseData.pesoPromedioKg !== undefined) {
    dataFinal.pesoPromedioKg = baseData.pesoPromedioKg;
  }
  if (baseData.actualizaPromedioPorRecepcion !== undefined) {
    dataFinal.actualizaPromedioPorRecepcion = baseData.actualizaPromedioPorRecepcion;
  }

  // Agregar modo_envio y modo_stock solo si están disponibles (después de migración)
  if (baseData.modo_envio !== undefined) {
    dataFinal.modo_envio = baseData.modo_envio;
  } else if (baseData.unidad_medida === "cajon") {
    dataFinal.modo_envio = "SOLO_BULTO";
  } else {
    dataFinal.modo_envio = "MIXTO";
  }

  if (baseData.modo_stock !== undefined) {
    dataFinal.modo_stock = baseData.modo_stock;
  } else {
    dataFinal.modo_stock = "BULTO";
  }

  let updated;
  try {
    updated = await escribir((tx) =>
      tx.productoBase.update({
        where: { id: baseId },
        data: dataFinal,
        include: { locales: true },
      })
    );
  } catch (e) {
    // Si falla porque los campos modo_envio/modo_stock no existen (migración no ejecutada),
    // intentar sin esos campos
    if (
      e.message?.includes("modo_envio") ||
      e.message?.includes("modo_stock") ||
      e.message?.includes("modoCompraProveedor") ||
      e.message?.includes("pesoReferenciaKg") ||
      e.message?.includes("pesoEsFijo") ||
      e.message?.includes("modoVentaDeposito") ||
      e.message?.includes("pesoPromedioKg") ||
      e.message?.includes("actualizaPromedioPorRecepcion") ||
      e.message?.includes("codigo_barra_secundario")
    ) {
      delete dataFinal.modo_envio;
      delete dataFinal.modo_stock;
      delete dataFinal.modoCompraProveedor;
      delete dataFinal.pesoReferenciaKg;
      delete dataFinal.pesoEsFijo;
      delete dataFinal.modoVentaDeposito;
      delete dataFinal.pesoPromedioKg;
      delete dataFinal.actualizaPromedioPorRecepcion;
      delete dataFinal.codigo_barra_secundario;
      updated = await escribir((tx) =>
        tx.productoBase.update({
          where: { id: baseId },
          data: dataFinal,
          include: { locales: true },
        })
      );
    } else {
      throw e;
    }
  }

  // Alinear el precio EFECTIVO de la ubicación que acaba de guardar la ficha.
  //
  // El precio efectivo de cualquier ubicación es su ProductoLocal.precio_venta y,
  // sólo si está en null, el de la ficha maestra. Es la misma regla en el editor,
  // en el listado y en el POS. Entonces, si el dueño guarda un precio en la ficha
  // pero su propio override conserva el anterior, el override sigue ganando y la
  // pantalla vuelve a mostrar el precio viejo apenas se recarga: el usuario guarda
  // 250 y ve 200.
  //
  // Esto ya se resolvía para el depósito, pero mirando `es_deposito` en vez de la
  // PROPIEDAD del producto. Por eso el local que creó un producto exclusivo suyo
  // quedaba afuera y sufría el guardado engañoso. Se agrega la ubicación que opera,
  // que en esta rama es siempre la dueña (o el admin en contexto depósito).
  //
  // Alcance deliberadamente acotado a esas filas: los demás locales conservan el
  // precio y el margen que hayan definido para sí sobre productos del depósito.
  //
  // `ubicacionesAAlinear` y `opId` se arman al principio de la función, para poder
  // leer el "antes" de estas mismas filas.
  //
  // La regla de precio es POR UBICACIÓN, así que se guarda solo en la del que está
  // editando, aparte de la alineación, que alcanza también al depósito: no se le
  // impone una regla a nadie. Va ANTES de propagar: el que sigue al depósito tiene
  // que encontrar la regla nueva.
  await escribir(async (tx) => {
    await tx.productoLocal.updateMany({
      where: { baseId, OR: ubicacionesAAlinear },
      data: {
        precio_costo: dataFinal.precio_costo,
        precio_venta: dataFinal.precio_venta,
        margen: dataFinal.margen,
        activo: dataFinal.activo,
      },
    });
    if (propia && reglaNueva) {
      await tx.productoLocal.update({
        where: { id: propia.id },
        data: { reglaPrecio: reglaNueva.reglaPrecio, recargoFijoUnidad: reglaNueva.recargoFijoUnidad },
      });
    }
  });

  // Y recién ahora, a las demás ubicaciones. Solo lo que escribe el dueño.
  if (duenoLocalId !== null && opId === duenoLocalId) {
    await syncFromBaseToLocales(
      baseId,
      {
        ficha: { ...updated, precio_costo: fichaAntes.precio_costo, precio_venta: ventaAnteriorDeLaFicha },
        costo: updated.precio_costo,
        duenoLocalId,
        ventaDeLaFicha: updated.precio_venta,
        ventaDelDueno: updated.precio_venta,
        cambioElDueno:
          reglaNueva !== null ||
          !esElMismoPrecio({ ficha: fichaAntes, venta: updated.precio_venta, precioActual: ventaAnteriorPropia }),
      },
      escribir
    );
  }
  if (baseData.activo !== undefined) {
    await escribir((tx) => tx.productoLocal.updateMany({ where: { baseId }, data: { activo: Boolean(baseData.activo) } }));
  }

  // ── LA REVISIÓN SE MARCA SOLO DONDE EL PRECIO CAMBIÓ ─────────────────────
  //
  // ── LO QUE ESTABA MAL, PORQUE ES LO QUE HAY QUE NO REPETIR ───────────────
  //
  // Este `precioRevisadoAt` iba adentro del `updateMany` de arriba, o sea que se
  // escribía en CUALQUIER guardado de la ficha. El razonamiento era "alguien
  // abrió el producto, miró el precio y guardó". Es falso: la ficha se abre para
  // corregir un nombre mal escrito o para cargar el proveedor que faltaba, y ese
  // guardado declaraba revisado un precio que nadie miró. El control de los 30
  // días se vaciaba solo a fuerza de ediciones que no tienen que ver con precios.
  //
  // El issue lo dice al revés de como estaba: una edición normal actualiza la
  // revisión **si cambia el precio efectivo**. Para confirmar un precio sin
  // cambiarlo está la acción explícita `Precio revisado`.
  //
  // ── POR QUÉ HAY QUE MIRAR FILA POR FILA ──────────────────────────────────
  //
  // El precio efectivo de una ubicación es su override y, solo si está en null,
  // el de la ficha. Así que la MISMA escritura cambia el precio de unas
  // ubicaciones y no de otras: subir la ficha de 200 a 250 cambia el efectivo del
  // depósito si no tenía override, y no cambia nada si ya tenía 250 puesto a
  // mano. No se puede decidir con una comparación sola.
  //
  // Por eso se leen las filas ANTES de escribirlas —junto con el precio anterior
  // de la ficha, que se capturó al principio de la función— y se marca solo las
  // que cambian.
  const idsRevisados = localesQueQuedanRevisados(ubicacionesAntes, {
    baseAnterior: ventaAnteriorDeLaFicha,
    nuevo: dataFinal.precio_venta,
  });

  if (idsRevisados.length > 0) {
    await escribir((tx) =>
      tx.productoLocal.updateMany({
        where: { id: { in: idsRevisados } },
        data: { precioRevisadoAt: new Date() },
      })
    );
  }

  return NextResponse.json({
    ok: true,
    item: mergeBaseLocalToUi(updated, null),
  });
}

/* ============================================================
   EDITAR OVERRIDE LOCAL
   ============================================================ */
async function editarOverride(baseId, localId, localData, escribir, duenoLocalId) {
  const filas = await prisma.productoLocal.findMany({
    where: { baseId, localId: { in: [localId, duenoLocalId ?? localId] } },
  });
  const existing = filas.find((f) => f.localId === localId) ?? null;
  const duena = filas.find((f) => f.localId === duenoLocalId) ?? null;

  // ── ESTE CAMINO SÍ DECIDE UN PRECIO, Y NO MARCABA NADA ───────────────────
  //
  // Es el simétrico del defecto de `editarBase`: aquél marcaba revisado sin que
  // el precio cambiara, y éste cambiaba el precio de venta de un local sin marcar
  // nada. Con eso, un precio recién decidido seguía apareciendo en el control de
  // los 30 días, que es la forma más rápida de que alguien deje de mirarlo.
  //
  // El "antes" es el override de ESTA ubicación y, si no hay, el de la ficha —la
  // misma regla de siempre. Y la marca es solo para esta fila: un local decide su
  // precio y no el de los demás.
  const fichaAntes = await prisma.productoBase.findUnique({
    where: { id: baseId },
    select: SELECT_FICHA_PARA_PROPAGAR,
  });
  // ¿Este local tocó su regla? El formulario reenvía la que vale, que puede ser la
  // del depósito: si no la cambió, no se escribe y lo sigue (`reglaQueQueda`).
  const reglaNueva = reglaQueQueda({
    ficha: fichaAntes,
    vigente: reglaQueVale({ ficha: fichaAntes, fila: existing, duena }),
    pedido: localData,
    precioActual: precioDeLaUbicacion(fichaAntes.precio_venta, existing?.precio_venta),
    costo: existing?.precio_costo ?? fichaAntes.precio_costo,
    seguia: sigueAlDeposito(existing),
  });
  const quedaRevisado = cambioElPrecioEfectivo({
    overrideAnterior: existing?.precio_venta ?? null,
    baseAnterior: fichaAntes?.precio_venta ?? null,
    nuevo: localData.precio_venta,
  });
  const marcaDeRevision = quedaRevisado ? { precioRevisadoAt: new Date() } : {};

  let override;

  if (existing) {
    override = await escribir((tx) => tx.productoLocal.update({
      where: { id: existing.id },
      data: {
        precio_costo: localData.precio_costo ?? undefined,
        precio_venta: localData.precio_venta ?? undefined,
        activo: localData.activo ?? undefined,
        // Regla de precio de ESTA ubicación. Editable también cuando el producto es
        // del depósito: el costo sigue bloqueado, pero cómo el local arma su precio
        // es decisión del local.
        ...reglaNueva,
        // Override por local del recargo del servicio: null = heredar base.
        recargoServicioPct: validarRecargoServicioPct(localData.recargoServicioPct).valido
          ? validarRecargoServicioPct(localData.recargoServicioPct).pct
          : null,
        nombre: null,
        descripcion: null,
        ...marcaDeRevision,
      },
    }));
  } else {
    const nueva = filaNuevaDeUbicacion({ ficha: fichaAntes, localId, duenoLocalId, duena, activo: localData.activo ?? true });
    override = await escribir((tx) => tx.productoLocal.create({
      data: {
        ...nueva,
        precio_venta: localData.precio_venta ?? nueva.precio_venta,
        ...reglaNueva,
        ...marcaDeRevision,
      },
    }));
  }

  const base = await prisma.productoBase.findUnique({
    where: { id: baseId },
  });

  return NextResponse.json({
    ok: true,
    item: mergeBaseLocalToUi(base, override, duena),
  });
}
