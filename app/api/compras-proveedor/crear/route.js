// app/api/compras-proveedor/crear/route.js
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { esComboBase } from "@/lib/combos/guards";
import { aliasesDeImportacion } from "@/lib/compras-proveedor/importacion/aliases";
import { persistirIdentidad } from "@/lib/proveedores/identidad/persistirIdentidad";
import { datosDePedidoNacidoDeFactura } from "@/lib/compras-proveedor/compraPorCargar";
import {
  crearPedidoConClave,
  claveDelPedido,
  ClaveDelPedidoEnConflicto,
  TEXTO_SIN_CLAVE,
  CODIGO_SIN_CLAVE,
} from "@/lib/compras-proveedor/crearPedidoConClave";
import {
  itemQueNoCierra,
  textoItemQueNoCierra,
} from "@/lib/compras-proveedor/importacion/coherenciaDeLinea";

/**
 * El tope de la transacción, escrito (2026-12-09). Con el de Prisma, 5 s, el
 * peor caso que deja pedir crear_pedido_proveedor —300 renglones, cada uno con
 * su detalle y la memoria del proveedor (`persistirIdentidad`)— midió 1,9 s:
 * entraba, pero con poco margen para una máquina más cargada. 20 s queda lejos
 * de los 60 s de margen con que azul-chat lee los eventos. Lo vigila
 * `scripts/pruebas-db/topesDeTransaccion.mjs`.
 */
const OPCIONES_TX_CREAR = Object.freeze({ maxWait: 10_000, timeout: 20_000 });

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) {
      return NextResponse.json(
        { ok: false, error: ctx.error },
        { status: ctx.status }
      );
    }

    const { grupoId, localId, session } = ctx;
    // La ubicación que compra, con el mismo nombre que en el catálogo: las dos
    // rutas tienen que mirar la misma o la pantalla ofrece lo que el guardado
    // rechaza.
    const ubicacionDelPedido = Number(localId);

    const perm = checkPerm(session, "compras.crear");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json();
    const { proveedorId, notas, items } = body;
    // ── UN PEDIDO QUE NACE DE UNA FACTURA ────────────────────────────────
    //
    // Llegó mercadería de un proveedor al que nadie le pidió nada: se elige el
    // proveedor y el pedido nace VACÍO, esperando la foto del papel. Sus
    // renglones los dicta la factura al leerse —`sembrarPedidoDesdeFactura`—,
    // no esta ruta.
    //
    // Va acá y no en una ruta nueva al lado porque es la misma operación: crear
    // un pedido para un proveedor, con el mismo permiso, el mismo depósito, el
    // mismo aislamiento por ubicación y el mismo dueño. Lo único que cambia es
    // de dónde salen los renglones, y eso es un dato del pedido, no otro
    // procedimiento.
    const nacidoDeFactura = body?.nacidoDeFactura === true;
    // Una sola lista para todo lo que sigue. Nacido de una factura viene vacía,
    // y con ella vacías las validaciones de item no corren, no hay alias que
    // persistir y el pedido se crea sin renglones — sin una segunda rama que
    // mantener al lado de la de siempre.
    const listaItems = Array.isArray(items) ? items : [];

    if (!proveedorId) {
      return NextResponse.json(
        { ok: false, error: "proveedorId requerido" },
        { status: 400 }
      );
    }

    // ── LA CLAVE DEL INTENTO (AUD-57) ────────────────────────────────────
    // Obligatoria, como en Caja +/− y en el ajuste de stock: sin ella un
    // reintento crea otro pedido. La manda la pantalla —una por intento— o la
    // arma el chat. Ver `lib/compras-proveedor/crearPedidoConClave.js`.
    const clave = claveDelPedido(body?.idempotencyKey);
    if (!clave.valido) {
      return NextResponse.json(
        { ok: false, error: TEXTO_SIN_CLAVE, code: CODIGO_SIN_CLAVE },
        { status: 400 }
      );
    }

    // depositoId = SIEMPRE el depósito del grupo (referencia); NUNCA del body. El
    // DESTINO de stock lo fija creadoEnLocalId (contexto autorizado), abajo.
    const gd = await prisma.grupoDeposito.findFirst({
      where: { grupoId },
      select: { localId: true },
    });
    if (!gd) {
      return NextResponse.json(
        { ok: false, error: "No se encontró depósito para el grupo" },
        { status: 400 }
      );
    }
    const depId = gd.localId;

    // Nacido de una factura, la lista vacía es la única correcta: los productos
    // los trae el papel. Con productos en el cuerpo se rechaza en vez de
    // ignorarlos, que es como se cuelan dos maneras de armar lo mismo.
    if (nacidoDeFactura && Array.isArray(items) && items.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          error: "Un pedido que nace de una factura no lleva productos: los pone el papel.",
        },
        { status: 400 }
      );
    }
    if (!nacidoDeFactura && (!Array.isArray(items) || items.length === 0)) {
      return NextResponse.json(
        { ok: false, error: "Debe incluir al menos un producto" },
        { status: 400 }
      );
    }

    // Validar cantidades: entero finito >= 1
    for (const it of listaItems) {
      const c = Number(it.cantidad);
      if (!Number.isFinite(c) || !Number.isInteger(c) || c < 1) {
        return NextResponse.json(
          { ok: false, error: `cantidad debe ser un entero >= 1 (productoLocalId: ${it.productoLocalId})` },
          { status: 400 }
        );
      }
      if (!["BULTO", "UNIDAD"].includes(it.unidad || "BULTO")) {
        return NextResponse.json(
          { ok: false, error: `unidad inválida (productoLocalId: ${it.productoLocalId})` },
          { status: 400 }
        );
      }
      if (it.precioCosto !== null && it.precioCosto !== undefined && it.precioCosto !== "") {
        const costo = Number(it.precioCosto);
        if (!Number.isFinite(costo) || costo < 0) {
          return NextResponse.json(
            { ok: false, error: `precioCosto inválido (productoLocalId: ${it.productoLocalId})` },
            { status: 400 }
          );
        }
      }
    }

    // Validar proveedor
    const proveedor = await prisma.proveedor.findUnique({
      where: { id: Number(proveedorId) },
    });
    if (!proveedor) {
      return NextResponse.json(
        { ok: false, error: "Proveedor no encontrado" },
        { status: 404 }
      );
    }

    const ids = [...new Set(listaItems.map((item) => Number(item.productoLocalId)))];
    if (ids.length !== listaItems.length || ids.some((id) => !Number.isInteger(id) || id < 1)) {
      return NextResponse.json(
        { ok: false, error: "Hay productos repetidos o inválidos." },
        { status: 400 }
      );
    }

    // ── EL CANDADO DE MAGNITUD, LA MISMA FUNCIÓN QUE USA `aplicar` ────────
    //
    // Esta ruta la usa también "Nuevo pedido", donde no hay ningún papel: en ese
    // caso `subtotalPapel` no viene y la comprobación no aplica. Solo mira los
    // items que dicen traer un importe del papel Y haber tomado el costo de ahí.
    const noCierra = itemQueNoCierra(listaItems);
    if (noCierra) {
      return NextResponse.json({ ok: false, error: textoItemQueNoCierra(noCierra) }, { status: 400 });
    }

    // Los combos no se compran a proveedor: se compran sus componentes. Los
    // productos salen de LA UBICACIÓN QUE COMPRA, que es la del contexto
    // autorizado; un id de otra ubicación en el cuerpo no puede crear una línea
    // ni una memoria de proveedor fuera de alcance.
    //
    // ── POR QUÉ NO ES EL DEPÓSITO ─────────────────────────────────────────
    //
    // Acá decía `localId: depId`, o sea que se exigía que la fila de
    // ProductoLocal fuera del DEPÓSITO. Con el catálogo sirviendo ahora las
    // filas de la ubicación que opera, un local veía su producto propio en la
    // pantalla y al guardar recibía "Uno de los productos no pertenece al
    // depósito o no se puede comprar". Medido con curl antes de tocar esto:
    // HTTP 400 sobre el mismo producto que el catálogo acababa de ofrecer.
    //
    // Una pantalla que ofrece lo que el servidor después rechaza es el guardado
    // engañoso que este repo tiene prohibido, así que la validación mira la
    // MISMA ubicación que el catálogo. Sigue siendo del servidor y no del
    // cuerpo, que es lo que esta guarda defiende.
    //
    // `depositoId` NO cambia: es la referencia del grupo, y el destino del stock
    // lo fija `creadoEnLocalId`, como dice el comentario de arriba.
    const productosLocales = await prisma.productoLocal.findMany({
      where: { id: { in: ids }, localId: ubicacionDelPedido, activo: true },
      select: { id: true, baseId: true, base: { select: { id: true, es_combo: true } } },
    });
    if (productosLocales.length !== ids.length || productosLocales.some((pl) => esComboBase(pl.base))) {
      return NextResponse.json(
        { ok: false, error: "Uno de los productos no pertenece a esta ubicación o no se puede comprar." },
        { status: 400 }
      );
    }

    const productosPorLocal = new Map(productosLocales.map((p) => [p.id, p]));
    const aliases = aliasesDeImportacion({
      items: listaItems,
      productosPorLocal,
      grupoId,
      proveedorId: Number(proveedorId),
      // Quién firma, para los renglones donde una persona eligió el producto.
      // El servidor pone el usuario y la hora: el cuerpo no puede declarar que
      // lo confirmó otro ni cuándo.
      confirmadaPorUsuarioId: session.id,
      confirmadaEn: new Date(),
    });

    const { pedido, yaCreado } = await crearPedidoConClave(prisma, {
      idempotencyKey: clave.clave,
      items: listaItems,
      opcionesTx: OPCIONES_TX_CREAR,
      // La memoria del proveedor la escribe UNA sola pieza, compartida con
      // Listas de precios. No es un upsert ciego: respeta lo que una persona
      // confirmó y no deja que una deducción lo pise. Solo cuando el pedido se
      // creó recién: un reintento no la vuelve a escribir.
      despuesDeCrear: (tx) => persistirIdentidad(tx, aliases),
        data: {
          grupoId,
          depositoId: depId,
          // Ubicación DUEÑA del pedido = contexto activo (server-authoritative,
          // no del body). Aísla la compra a la ubicación que la creó.
          creadoEnLocalId: localId,
          proveedorId: Number(proveedorId),
          notas: notas || null,
          creadoPorId: session.id,
          // ── NACE YA ENVIADO, Y NO ES UN ATAJO ─────────────────────────
          //
          // Los tres estados anteriores —BORRADOR, CONFIRMADO, ENVIADO— son
          // los pasos de encargar mercadería, y acá no se encargó nada: la
          // mercadería YA ESTÁ en la puerta. Dejarlo en BORRADOR obligaría a
          // recorrer dos pantallas de un pedido que nunca se hizo, y ninguna
          // de las dos tendría qué mostrar.
          //
          // `fechaEnviado` se llena con la misma marca de tiempo: es la única
          // fecha del flujo que ocurrió de verdad, y dejarla vacía haría que el
          // historial mostrara un pedido enviado sin cuándo.
          ...(nacidoDeFactura ? datosDePedidoNacidoDeFactura() : {}),
          detalles: {
            create: listaItems.map((it) => ({
              productoLocalId: Number(it.productoLocalId),
              cantidad: Number(it.cantidad || 1),
              unidad: it.unidad || "BULTO",
              precioCosto:
                it.precioCosto === null || it.precioCosto === undefined || it.precioCosto === ""
                  ? null
                  : Number(it.precioCosto),
            })),
          },
        },
        include: {
          detalles: {
            include: {
              producto: {
                include: {
                  base: {
                    select: {
                      id: true,
                      nombre: true,
                      factor_pack: true,
                      modoCompraProveedor: true,
                      unidad_medida: true,
                    },
                  },
                },
              },
            },
          },
          proveedor: { select: { id: true, nombre: true } },
          deposito: { select: { id: true, nombre: true } },
        },
    });

    // Acá se propagaba el costo de cada línea al costo maestro del producto.
    //
    // YA NO. Un pedido registra lo que se le está por pagar al proveedor; no es
    // el lugar donde se decide cuánto vale el producto en el catálogo. Toda
    // edición de un dato del producto —precio, código, lo que sea— se hace desde
    // editar producto, y desde la línea del pedido hay un botón que lleva ahí y
    // vuelve.
    //
    // El caso que motivaba la propagación —el proveedor canta un aumento
    // mientras se arma el pedido— se resuelve ahora abriendo el producto,
    // cambiándole el costo y volviendo: la línea toma el costo nuevo y el
    // catálogo queda actualizado de forma explícita, no como efecto lateral de
    // haber cargado un pedido.
    //
    // `PedidoProveedorDetalle.precioCosto` SIGUE guardándose: es lo que se pidió
    // y a qué precio. Lo que desapareció es que eso reescriba `ProductoBase` y
    // los overrides de todas las ubicaciones.
    //
    // ── O ENTRA TODO O NO ENTRA NADA ──────────────────────────────────────────
    //
    // El pedido y los alias confirmados se guardan en LA MISMA transacción. Si
    // falla cualquiera, no queda un borrador sin memoria ni una memoria sin el
    // borrador que la justificó.
    //
    // Antes NO era así. El pedido se creaba acá y después un bucle propagaba el
    // costo línea por línea, sin transacción: si fallaba en la tercera de cinco,
    // el pedido existía, dos productos ya tenían el costo nuevo, y la respuesta
    // decía "Error interno al crear pedido". Quien lo veía asumía que no había
    // pasado nada.
    //
    // Si alguna vez se agrega otra escritura, entra en esta misma transacción o
    // el mensaje vuelve a mentir.

    // `yaCreado`: era el reintento de un envío que ya había entrado; el pedido
    // es el mismo y no se escribió nada.
    return NextResponse.json({ ok: true, item: pedido, ...(yaCreado ? { yaCreado: true } : {}) });
  } catch (err) {
    if (err instanceof ClaveDelPedidoEnConflicto) {
      return NextResponse.json({ ok: false, error: err.message, code: err.code }, { status: err.status });
    }
    console.error("Error compras-proveedor/crear:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al crear pedido" },
      { status: 500 }
    );
  }
}
