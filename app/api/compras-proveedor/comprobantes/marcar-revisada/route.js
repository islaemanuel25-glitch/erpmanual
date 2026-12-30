// POST /api/compras-proveedor/comprobantes/marcar-revisada
//
// Marca —o desmarca— un renglón de la factura como controlado por una persona.
//
// ── POR QUÉ ESTO SÍ TIENE RUTA PROPIA Y LA CANTIDAD NO ────────────────────
//
// La cantidad recibida, las sueltas y el motivo NO tienen una ruta por línea, y
// está escrito por qué: recibir es una sola transacción que mueve stock, y
// guardar cada línea aparte dejaría media recepción escrita si algo fallara en
// el medio.
//
// La marca no mueve stock ni escribe ningún costo: es el avance del control. Su
// riesgo es el contrario —perderla— y por eso se guarda apenas ocurre. Un
// refresco devolvía la pantalla a 0 de 15 revisadas mientras las cantidades y
// las decisiones de precio sí sobrevivían.
//
// ── QUÉ SE MARCA ──────────────────────────────────────────────────────────
//
// El RENGLÓN DEL PAPEL, `ComprobanteLinea`, y no la línea del pedido. Dos
// renglones de una factura pueden apuntar a la misma línea del pedido —medido:
// la 120 y la 121 del comprobante 5 van las dos al detalle 2565— y marcar uno
// marcaba el otro.
//
// ── DESMARCAR BORRA, NO VENCE ─────────────────────────────────────────────
//
// Al desmarcar se limpian también el autor y la fecha. No es como la
// confirmación de un vínculo, que VENCE y conserva quién la había hecho: acá la
// pregunta es "¿alguien controló este renglón?", y si la respuesta vuelve a ser
// que no, un autor colgado diría que sí.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { resolverLineaDelPapel } from "@/lib/compras-proveedor/comprobante/resolverLineaDelPapel";
import { hermanosDelRenglon } from "@/lib/compras-proveedor/comprobante/hermanosDelRenglon";
import { aliasAEscribir } from "@/lib/compras-proveedor/comprobante/vinculo";
import { aceptarPrecioDelRenglon } from "@/lib/compras-proveedor/comprobante/aceptarPrecioServer";
import { cargarConciliacion, filasParaLaPantalla } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";

/** Una línea del pedido que nadie contó. */
const SIN_CONTAR = Object.freeze({
  cantidadRecibida: null, unidadesSueltas: null, unidadesFisicas: null, kgRecibidos: null, motivoPrincipal: null, motivoDetalle: null,
});

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, localId, session } = ctx;
    let precio = null;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const lineaId = Number(body?.lineaId);
    if (!Number.isFinite(lineaId)) {
      return NextResponse.json({ ok: false, error: "Falta el producto." }, { status: 400 });
    }
    // Sin `revisada` es marcar, que es el gesto de todos los días. Desmarcar
    // llega explícito.
    const revisada = body?.revisada !== false;

    // ── "✓ COINCIDE" CON EL PRECIO POR DECIDIR: UN SOLO PEDIDO ──────────
    //
    // Cuando la tarjeta ofrece el tilde sobre un precio ya decidido, o sobre
    // una baja dentro de la variación, el toque también decide el precio. Eran
    // tres pedidos seguidos desde el teléfono —aceptar el precio, marcar y
    // traer la conciliación ENTERA (65 renglones, 160 KB en la Arcor #1085)— y
    // la tarjeta no respondía hasta el primero. Ahora va acá, con la MISMA
    // función que `aceptar-precio`; si se rechaza, no se marca nada.
    const decision = revisada && body?.decision ? body.decision : null;
    if (decision) {
      const decidido = await aceptarPrecioDelRenglon(prisma, {
        grupoId,
        localId,
        usuarioId: session?.id ?? null,
        body: { lineaId, pedidoId: body?.pedidoId, textoCrudo: body?.textoCrudo, unidad: body?.unidad, decision },
      });
      if (!decidido.cuerpo?.ok) return NextResponse.json(decidido.cuerpo, { status: decidido.status });
      precio = decidido.cuerpo;
    }

    // El alcance va adentro de la resolución: una línea de otro grupo no
    // existe. Y el renglón se encuentra aunque el papel se haya vuelto a leer
    // —eso borra los renglones y los recrea con ids nuevos—, que es como esta
    // ruta llegaba a contestar "No existe esa línea." sobre un renglón que
    // estaba ahí.
    const { linea, motivo: motivoDeLaLinea } = await resolverLineaDelPapel(prisma, {
      grupoId,
      localId,
      lineaId,
      pedidoId: body?.pedidoId,
      textoCrudo: body?.textoCrudo,
      select: {
        id: true,
        // Con qué escribir el código exacto al confirmar: lo que el papel
        // imprime, a qué producto quedó vinculado, y de qué proveedor es.
        codigoProveedor: true,
        textoCrudo: true,
        productoLocalId: true,
        // Para marcar también los renglones del mismo producto en los otros
        // papeles de la entrega (`hermanosDelRenglon`).
        pedidoDetalleId: true,
        comprobante: { select: { id: true, confirmadoEn: true, grupoId: true, proveedorId: true, pedidoId: true } },
      },
    });
    if (!linea) {
      return NextResponse.json(
        { ok: false, error: motivoDeLaLinea, queHacer: motivoDeLaLinea },
        { status: 409 }
      );
    }

    // Un comprobante ya confirmado en una recepción no se sigue controlando: lo
    // que se revisó quedó como quedó. Es la misma guarda que tiene aceptar un
    // precio, por el mismo motivo.
    if (linea.comprobante.confirmadoEn) {
      return NextResponse.json(
        {
          ok: false,
          error: "El comprobante ya fue confirmado en una recepción, así que el control está cerrado.",
        },
        { status: 409 }
      );
    }

    // El mismo producto en los otros papeles de la entrega va junto en una fila
    // (vinos, 2026-11-11): revisar la fila es revisar todos sus renglones.
    const hermanos = await hermanosDelRenglon(prisma, linea);
    const marca = {
      revisadoEnRecepcion: revisada,
      revisadoEnRecepcionPorId: revisada ? session?.id ?? null : null,
      revisadoEnRecepcionAt: revisada ? new Date() : null,
    };
    const otros = hermanos.filter((id) => id !== linea.id);
    // ── "✓ COINCIDE" ES LO DEL PAPEL: LO CONTADO ANTES SE VA (2026-12-30) ─
    //
    // Contado 3, Desmarcar y Coincide: el 3 seguía en la línea del pedido y
    // volvía al cerrar la aplicación. Se borra con la marca, y solo si nadie
    // tiene marcado un renglón de esa línea: lo contado desde el otro vale.
    const quedaElPapel = revisada && body?.comoElPapel === true && linea.pedidoDetalleId != null;
    const { actualizada, borroLoContado } = await prisma.$transaction(async (tx) => {
      const nadieMarco =
        quedaElPapel && (await tx.comprobanteLinea.count({ where: { id: { in: hermanos }, revisadoEnRecepcion: true } })) === 0;
      // Lo de un pedido ya recibido es lo que entró: no se borra.
      const borra =
        nadieMarco &&
        (await tx.pedidoProveedorDetalle.updateMany({ where: { id: linea.pedidoDetalleId, pedido: { estado: "ENVIADO" } }, data: SIN_CONTAR })).count > 0;
      if (otros.length) await tx.comprobanteLinea.updateMany({ where: { id: { in: otros } }, data: marca });
      return {
        borroLoContado: borra,
        actualizada: await tx.comprobanteLinea.update({
          where: { id: linea.id },
          data: marca,
          select: { id: true, revisadoEnRecepcion: true, revisadoEnRecepcionAt: true },
        }),
      };
    });

    // ── CONFIRMAR UN RENGLÓN DEJA EL CÓDIGO EXACTO PARA LA PRÓXIMA VEZ ───
    //
    // Cuando alguien toca "✓ Coincide" o "Revisado y seguir" sobre un renglón
    // que se vinculó POR TERMINACIÓN, está diciendo que ese producto es el que
    // el papel nombra. Guardar el código TAL CUAL LO IMPRIME EL PAPEL hace que
    // la próxima factura entre por macheo exacto y no vuelva a depender de la
    // escalera.
    //
    // El caso: Arcor guarda 1001999 en su lista y la factura dice 1999. Sin
    // esto, cada factura vuelve a resolverlo por terminación; con esto, la
    // segunda ya entra derecho.
    //
    // Es el MISMO camino que usa vincular a mano —`aliasAEscribir` y el mismo
    // upsert—, así que un código que ya apunta a otro producto se REAPUNTA y no
    // se pisa en silencio. Y va después de marcar: que falle esto no puede
    // impedir que el tilde quede puesto, que es lo que la persona pidió.
    let codigoGuardado = null;
    if (revisada && linea.productoLocalId && linea.codigoProveedor) {
      try {
        const pl = await prisma.productoLocal.findUnique({
          where: { id: linea.productoLocalId },
          select: { baseId: true },
        });
        const alias = pl?.baseId
          ? aliasAEscribir({
              linea: { codigoProveedor: linea.codigoProveedor, descripcion: linea.textoCrudo },
              productoBaseId: pl.baseId,
              grupoId: linea.comprobante.grupoId,
              proveedorId: linea.comprobante.proveedorId,
            })
          : null;
        if (alias) {
          const guardado = await prisma.productoCodigoProveedor.upsert({
            where: {
              codigo_interno_unico_por_proveedor: {
                grupoId: alias.grupoId,
                proveedorId: alias.proveedorId,
                codigoInterno: alias.codigoInterno,
              },
            },
            update: {
              productoBaseId: alias.productoBaseId,
              descripcionProveedor: alias.descripcionProveedor,
              activo: true,
            },
            create: alias,
            select: { id: true, codigoInterno: true },
          });
          codigoGuardado = guardado.codigoInterno;
        }
      } catch (e) {
        // No se grita: el tilde ya quedó. Lo que se pierde es que la próxima
        // factura vuelva a resolverlo por terminación, que es lo que hacía
        // hasta hoy.
        console.error("No se pudo guardar el código del proveedor al confirmar:", e?.message);
      }
    }

    // ── Y VUELVE EL RENGLÓN, NO LA RECEPCIÓN ────────────────────────────
    //
    // Decidir el precio cambia lo que la tarjeta dice de ese producto, así que
    // la pantalla necesita la fila nueva. Vuelven SOLO las filas de este
    // renglón —el mismo producto en los otros papeles va en la misma fila— y
    // la pantalla reemplaza esas, en vez de volver a pedir y dibujar las 65.
    let filas;
    if (precio && linea.comprobante.pedidoId) {
      const conciliacion = await cargarConciliacion(prisma, { grupoId, localId, pedidoId: linea.comprobante.pedidoId });
      const deEsteRenglon = new Set(hermanos);
      const todas = (conciliacion?.grupos ?? []).flatMap((g) => g.filas ?? []);
      filas = filasParaLaPantalla(
        conciliacion,
        todas.filter(
          (f) =>
            deEsteRenglon.has(f.lineaId) ||
            (linea.pedidoDetalleId != null && f.pedidoDetalleId === linea.pedidoDetalleId)
        )
      );
    }

    return NextResponse.json({
      ok: true,
      ...(precio ? { decision: precio.decision ?? null, precioNuevo: precio.precioNuevo ?? null, filas } : {}),
      codigoGuardado,
      borroLoContado,
      lineaId: actualizada.id,
      revisada: actualizada.revisadoEnRecepcion,
      revisadaEn: actualizada.revisadoEnRecepcionAt,
      queHacer: revisada
        ? "Producto marcado como controlado. Queda guardado aunque cierres la pantalla."
        : "Producto devuelto a pendiente.",
    });
  } catch (err) {
    console.error("Error comprobantes/marcar-revisada:", err);
    return NextResponse.json(
      {
        ok: false,
        error: errorInesperado({
          operacion: "marcar el producto como revisado",
          quedo: "La marca puede no haberse guardado: volvé a tocarla y fijate si queda.",
        }),
      },
      { status: 500 }
    );
  }
}
