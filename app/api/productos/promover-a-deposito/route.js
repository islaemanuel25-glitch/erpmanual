// app/api/productos/promover-a-deposito/route.js
//
// Regla A (acción explícita): "subir un producto de local al catálogo del
// depósito". El producto pasa a SER del depósito (creadoEnLocalId = depósito) y
// baja a todos los locales del grupo, como cualquier producto de depósito.
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo, getLocalesDeGrupo } from "@/lib/grupos";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { checkPerm } from "@/lib/authorize";
import {
  bloquearCodigosDelGrupo,
  validarUnicidadCodigos,
} from "@/lib/productos/validarCodigosBarra";
import { alcanceEdicionProducto, mensajeProductoAjeno } from "@/lib/productos/propiedadCosto";
import { filasNuevasDeUbicaciones } from "@/lib/precios/filaDelDeposito";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";

export async function POST(req) {
  try {
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error }, { status: scope.status });
    }
    const { grupoId, localId, session } = scope;

    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { baseId } = await req.json();
    const id = Number(baseId);
    if (!id) {
      return NextResponse.json({ ok: false, error: "baseId requerido" }, { status: 400 });
    }

    const depositoId = await getDepositoIdDeGrupo(grupoId);
    if (!depositoId) {
      return NextResponse.json({ ok: false, error: "El grupo no tiene depósito asignado" }, { status: 400 });
    }

    const base = await prisma.productoBase.findFirst({
      where: { id, grupoId },
      include: { creadoEnLocal: { select: { es_deposito: true } } },
    });
    if (!base) {
      return NextResponse.json({ ok: false, error: "Producto no encontrado en el grupo" }, { status: 404 });
    }

    // Lo sube su dueño y nadie más, tampoco el administrador parado en otra
    // ubicación. Lo que ya es del depósito no es ajeno: sigue siendo un no-op.
    if (alcanceEdicionProducto(localId, base.creadoEnLocalId, depositoId) === "deny") {
      return NextResponse.json({ ok: false, error: mensajeProductoAjeno() }, { status: 403 });
    }

    // Guard combos: un combo es exclusivo del local que lo creó y no tiene stock
    // físico; no puede promoverse ni replicarse al depósito/otros locales.
    if (base.es_combo) {
      return NextResponse.json(
        { ok: false, error: "Un combo no puede promoverse al depósito: es exclusivo del local que lo creó." },
        { status: 400 }
      );
    }

    // Ya es de depósito (o sin creador = de depósito) → no-op idempotente.
    const yaEsDeposito = base.creadoEnLocalId == null || base.creadoEnLocal?.es_deposito === true;

    await prisma.$transaction(async (tx) => {
      // Metadata para el Libro de Costos: no cambia qué costo se escribe.
      await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.PROMOCION_A_DEPOSITO, referencia: id });
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.PROMOCION_A_DEPOSITO, referencia: String(id) });
      await bloquearCodigosDelGrupo(tx, grupoId);

      // ── SUBIR AL DEPÓSITO PUEDE FABRICAR UNA AMBIGÜEDAD, Y ANTES NO SE
      //    MIRABA ──────────────────────────────────────────────────────────
      //
      // Un producto de un local sube y pasa a verse en TODOS. Si en otro local
      // ya había algo con ese mismo código —un producto propio de ese local, o
      // un `codigo_barra_propio`— a partir de acá el mismo código identifica a
      // dos productos distintos en la misma caja, y ningún índice lo ve: son
      // creadores distintos, o directamente otra tabla.
      //
      // Se BLOQUEA y se dice qué local y qué producto lo tiene. No se fusiona
      // nada ni se toca stock: quién cede el código es una decisión de las
      // personas, no del sistema.
      if (!yaEsDeposito) {
        const vUnic = await validarUnicidadCodigos({
          prisma: tx,
          grupoId,
          // El ámbito que se valida es el de DESPUÉS de subirlo: el depósito.
          ambitoLocalId: depositoId,
          depositoLocalId: depositoId,
          baseIdExcluir: id,
          principal: base.codigo_barra,
          secundario: base.codigo_barra_secundario,
        });
        if (!vUnic.ok) {
          const e = new Error(vUnic.error);
          e.esCodigoEnUso = true;
          throw e;
        }
      }

      if (!yaEsDeposito) {
        await tx.productoBase.update({ where: { id }, data: { creadoEnLocalId: depositoId } });
        // El local que lo creó conserva su %. Mientras era el dueño podía tenerlo
        // solo en la ficha; desde ahora, en blanco querría decir que sigue al depósito.
        await tx.productoLocal.updateMany({
          where: { baseId: id, localId: base.creadoEnLocalId, margen: null },
          data: { margen: base.margen },
        });
      }
      // Materializar ProductoLocal + StockLocal en depósito + todos los locales.
      const localesGrupo = await getLocalesDeGrupo(grupoId); // excluye depósitos
      const localIds = [depositoId, ...localesGrupo.map((l) => l.id)];

      await tx.productoLocal.createMany({
        data: await filasNuevasDeUbicaciones(tx, {
          localIds,
          fichas: [{ ...base, creadoEnLocalId: depositoId }],
          depositoLocalId: depositoId,
        }),
        skipDuplicates: true,
      });

      const pls = await tx.productoLocal.findMany({
        where: { baseId: id, localId: { in: localIds } },
        select: { id: true, localId: true },
      });
      await tx.stockLocal.createMany({
        data: pls.map((pl) => ({ localId: pl.localId, productoId: pl.id, cantidad: "0", stockMin: null, stockMax: null })),
        skipDuplicates: true,
      });
    });

    return NextResponse.json({ ok: true, yaEraDeposito: yaEsDeposito });
  } catch (err) {
    if (err.esCodigoEnUso) {
      return NextResponse.json({ ok: false, error: err.message }, { status: 409 });
    }
    // "Error interno" no le dice nada a nadie: es la deuda que CLAUDE.md tiene
    // anotada y acá se paga, porque esta ruta ahora puede fallar por un motivo
    // que la persona SÍ puede resolver.
    console.error("Error promover-a-deposito:", err);
    return NextResponse.json(
      { ok: false, error: `No se pudo subir el producto al depósito: ${err.message}` },
      { status: 500 }
    );
  }
}
