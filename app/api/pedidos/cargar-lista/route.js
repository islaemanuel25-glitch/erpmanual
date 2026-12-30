// app/api/pedidos/cargar-lista/route.js
//
// CARGAR UNA LISTA DE PRODUCTOS EN EL PEDIDO DEL LOCAL AL DEPÓSITO.
//
// La llama la herramienta MCP `armar_pedido_deposito`, con los renglones ya
// buscados en el catálogo de Pedidos. NO ENVÍA EL PEDIDO: lo deja para que el
// local lo acepte desde Pedidos.
//
//   · Sin pedido enviado: cada producto se SUMA al borrador —o a uno nuevo—, y
//     queda esperando "Enviar pedido al depósito". El depósito no ve borradores.
//   · Con un pedido enviado que el depósito no empezó: se suma a ESE pedido,
//     pero queda POR ACEPTAR (`PosTransferenciaPorAceptar`). El depósito no lo
//     ve; la pantalla lo trae como cambios sin confirmar de "Sumar productos" y
//     entra al pedido recién cuando la persona toca "Agregar al pedido"
//     (`sumar-al-enviado`, la misma ruta de siempre).
//   · Con el pedido empezado: 409 y no se escribe nada.
//
// Las mismas piezas que `set-cantidad`: el mismo permiso (`pedidos.editar`, no
// el depósito), el depósito del grupo, el bloqueo del par, la MISMA elección
// del pedido (`pedidoQueSeArma`), la misma validación (`validarCambio`), la
// misma escritura (`fijarCantidadEnPedido`, una línea por producto) y la misma
// cuenta de lo que ya hay (`cantidadEnPantalla`). Sumar es lo que hace el +:
// la cantidad que había más la nueva, en la unidad de la tarjeta.
//
// SIN DUPLICADOS ANTE REINTENTOS: cada renglón llega con su huella
// (`huellasDeLaLista`). Uno que ya se cargó en los últimos
// `VENTANA_DE_REINTENTO_MIN` minutos en este local no vuelve a sumar y devuelve
// lo que contestó la primera vez, mientras el pedido donde entró se siga armando
// o todavía se le pueda sumar (`losQueTodaviaSeArman`): con aquel pedido ya
// preparado o cancelado, es un renglón nuevo. Se mira adentro del bloqueo del par, así dos
// reintentos simultáneos no suman los dos.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { sinCancelados } from "@/lib/pedidos/estados";
import { bloquearParDelPedido } from "@/lib/pedidos/bloqueoDelPedido";
import { validarCambio, fijarCantidadEnPedido } from "@/lib/pedidos/cantidadEnPedido";
import { losQueTodaviaSeArman, pedidoQueSeArma } from "@/lib/pedidos/pedidoQueSeArma";
import { itemDelPedido } from "@/lib/pedidos/itemDelPedido";
import { cantidadEnPantalla } from "@/lib/pedidos/lineasDelPedido";
import { defaultModoEnvio } from "@/lib/conversiones/stock";
import { VENTANA_DE_REINTENTO_MIN, cantidadQueLaPantallaCarga, unidadDeLaPantalla } from "@/lib/pedidos/listaDelChat";

// Una ruta de Next solo exporta sus métodos: el mensaje no se exporta.
const MENSAJE_EMPEZADO = "El depósito ya está preparando el pedido de este local. No se cargó nada: ya no se le pueden sumar productos.";

export async function POST(req) {
  try {
    const scope = await resolveLocalAndGrupo(req);
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, needsContexto: scope.needsContexto || false },
        { status: scope.status }
      );
    }

    const { localId, grupoId, session } = scope;

    const permisos = Array.isArray(session.permisos) ? session.permisos : [];
    if (!permisos.includes("*") && !permisos.includes("pedidos.editar")) {
      return NextResponse.json({ ok: false, error: "Sin permiso para editar pedidos" }, { status: 403 });
    }

    const localUser = await prisma.local.findUnique({ where: { id: localId }, select: { es_deposito: true } });
    if (localUser?.es_deposito) {
      return NextResponse.json(
        { ok: false, error: "El depósito no le hace pedidos al depósito: elegí un local." },
        { status: 403 }
      );
    }

    const body = await req.json().catch(() => ({}));
    const entrada = Array.isArray(body?.renglones) ? body.renglones : [];
    if (entrada.length === 0) {
      return NextResponse.json({ ok: false, error: "No hay productos para cargar" }, { status: 400 });
    }

    const grupoDeposito = await prisma.grupoDeposito.findFirst({ where: { grupoId }, select: { localId: true } });
    if (!grupoDeposito) {
      return NextResponse.json({ ok: false, error: "No se encontró un depósito para el grupo" }, { status: 400 });
    }
    const depositoId = grupoDeposito.localId;

    // ── TODO SE VALIDA ANTES DE ESCRIBIR: UNO MALO Y NO ENTRA NINGUNO ───────
    const ids = [...new Set(entrada.map((r) => Number(r?.productoLocalId || 0)).filter(Boolean))];
    const productos = await prisma.productoLocal.findMany({ where: { id: { in: ids } }, include: { base: true } });
    const productoPorId = new Map(productos.map((p) => [p.id, p]));
    const renglones = [];
    for (const r of entrada) {
      const huella = typeof r?.huella === "string" ? r.huella : "";
      if (!huella) return NextResponse.json({ ok: false, error: "Falta la huella del renglón" }, { status: 400 });
      if (!cantidadQueLaPantallaCarga(r?.cantidad)) {
        return NextResponse.json({ ok: false, error: "La cantidad tiene que ser un número entero mayor que cero" }, { status: 400 });
      }
      const pl = productoPorId.get(Number(r?.productoLocalId || 0));
      // La unidad la decide el producto, como en la tarjeta de la pantalla.
      const unidad = pl
        ? unidadDeLaPantalla({
            modoEnvio: pl.base?.modo_envio || defaultModoEnvio(pl.base?.unidad_medida),
            factorPack: Number(pl.base?.factor_pack || 1),
          })
        : "UNIDAD";
      const v = await validarCambio(prisma, depositoId, { productoLocalId: r?.productoLocalId, cantidad: Number(r.cantidad), unidad });
      if (!v.ok) return NextResponse.json({ ok: false, error: v.error }, { status: v.status });
      renglones.push({ huella, ...v.cambio });
    }

    const resultado = await prisma.$transaction(async (tx) => {
      await bloquearParDelPedido(tx, depositoId, localId);

      // Los renglones que ya entraron hace un momento: no vuelven a sumar.
      const desde = new Date(Date.now() - VENTANA_DE_REINTENTO_MIN * 60 * 1000);
      const yaCargados = await tx.pedidoRenglonDelChat.findMany({
        where: { localId, huella: { in: renglones.map((r) => r.huella) }, creadoEn: { gte: desde } },
        orderBy: { id: "asc" },
      });
      const abiertos = yaCargados.length ? await losQueTodaviaSeArman(tx, yaCargados.map((c) => c.posTransferenciaId)) : new Set();
      const cargadoPorHuella = new Map(yaCargados.filter((c) => abiertos.has(c.posTransferenciaId)).map((c) => [c.huella, c]));
      const nuevos = renglones.filter((r) => !cargadoPorHuella.has(r.huella));

      let pos = null;
      if (nuevos.length) {
        pos = await pedidoQueSeArma(tx, { depositoId, localId, usuarioId: session.id });
        if (pos?.conflicto) return { conflicto: true };
      }
      const porAceptar = pos?.estado === "Solicitado";

      const salida = [];
      for (const r of renglones) {
        const cargado = cargadoPorHuella.get(r.huella);
        if (cargado) {
          salida.push({ ...cargado.resultado, huella: r.huella, posId: cargado.posTransferenciaId, repetido: true });
          continue;
        }
        // Lo que el pedido ya tiene de este producto, contado como la tarjeta.
        const lineas = await tx.posTransferenciaDetalle.findMany({
          where: { posTransferenciaId: pos.id, productoId: r.productoLocalId, pos: sinCancelados() },
          include: { producto: { include: { base: true } } },
        });
        const antes = lineas.reduce((s, l) => s + Number(cantidadEnPantalla(itemDelPedido(l)) || 0), 0);

        let porAceptarAntes = 0;
        if (porAceptar) {
          const previo = await tx.posTransferenciaPorAceptar.findUnique({
            where: { posTransferenciaId_productoId: { posTransferenciaId: pos.id, productoId: r.productoLocalId } },
          });
          porAceptarAntes = Number(previo?.agregar || 0);
          // Por id y no `upsert`: la Bitácora lee el "antes" con el `where`, y
          // con la clave compuesta no lo encuentra.
          if (previo) {
            await tx.posTransferenciaPorAceptar.update({
              where: { id: previo.id },
              data: { agregar: porAceptarAntes + r.cantidad, unidad: r.unidad, usuarioId: session.id },
            });
          } else {
            await tx.posTransferenciaPorAceptar.create({
              data: { posTransferenciaId: pos.id, productoId: r.productoLocalId, agregar: r.cantidad, unidad: r.unidad, usuarioId: session.id },
            });
          }
        } else {
          await fijarCantidadEnPedido(tx, pos.id, { productoLocalId: r.productoLocalId, cantidad: antes + r.cantidad, unidad: r.unidad });
        }

        const fila = {
          productoLocalId: r.productoLocalId,
          agregado: r.cantidad,
          unidad: r.unidad,
          // Lo que ya pedía el pedido, y lo que el chat ya había dejado por aceptar.
          antes,
          porAceptarAntes,
          // Lo que queda pidiendo el pedido con esto (en el enviado, cuando se acepte).
          queda: antes + porAceptarAntes + r.cantidad,
          yaEstaba: antes > 0 || porAceptarAntes > 0,
          porAceptar,
        };
        await tx.pedidoRenglonDelChat.create({
          data: { localId, usuarioId: session.id, posTransferenciaId: pos.id, huella: r.huella, resultado: fila },
        });
        salida.push({ ...fila, huella: r.huella, posId: pos.id, repetido: false });
      }
      return { posId: pos?.id ?? salida[0]?.posId ?? null, porAceptar: pos ? porAceptar : salida.some((s) => s.porAceptar), salida };
    });

    if (resultado.conflicto) {
      return NextResponse.json({ ok: false, error: MENSAJE_EMPEZADO }, { status: 409 });
    }

    return NextResponse.json({
      ok: true,
      posId: resultado.posId,
      porAceptar: resultado.porAceptar,
      renglones: resultado.salida,
    });
  } catch (err) {
    console.error("Error pedidos/cargar-lista:", err);
    return NextResponse.json(
      { ok: false, error: "No se pudieron cargar los productos en el pedido. No se cargó nada: probá de nuevo." },
      { status: 500 }
    );
  }
}
