import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { lineasPagoTicket, esPagoDividido } from "@/lib/pos-ventas/pagos";
import { esVentaFiada, estadoVentanaCorreccion } from "@/lib/pos-ventas/correccion";
import { enBetaCorreccionCompleta } from "@/lib/pos-ventas/correccionBeta";
import { bloqueoPorVentaAnulada, estadoTurnoCorreccion } from "@/lib/pos-ventas/correccionCompletaServer";
import { veredictoAnulacionVentaComun } from "@/lib/pos-ventas/reversionVenta";
import { descriptorDeposito } from "@/lib/reportes-ventas/modoLineaDeposito";
import { cuentaDeUnaVenta } from "@/lib/reportes-ventas/cuentaDeUnaVenta";

const num = (v) => (v == null ? 0 : Number(v));

export async function GET(req, { params }) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "reportes.ver");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    const { id } = await params;
    const ventaId = Number(id);
    if (!ventaId || isNaN(ventaId)) {
      return NextResponse.json(
        { ok: false, error: "ID de venta invalido" },
        { status: 400 }
      );
    }

    const venta = await prisma.venta.findUnique({
      where: { id: ventaId },
      select: {
        id: true,
        numero: true,
        fecha: true,
        localId: true,
        subtotal: true,
        descuento: true,
        total: true,
        comisionBancaria: true,
        // Sin esto, el detalle imprimiría "Comisión $0" y un neto igual al total
        // para una venta a la que le falta el dato. Ver
        // `lib/pos-ventas/comisionPendiente.js`.
        comisionPendiente: true,
        netoRecibido: true,
        costoTotal: true,
        gananciaBruta: true,
        gananciaNeta: true,
        formaPago: true,
        esFiado: true,
        // La cuenta del celular (`cuentaDeUnaVenta`): el recargo que se cobró.
        recargoPagoImporte: true,
        // Y lo que el ticket necesita para decir por qué el total no es el
        // subtotal: con qué medio y qué porcentaje, y el ahorro por ofertas.
        recargoPagoPct: true,
        recargoPagoMedio: true,
        descuentoPromocional: true,
        // Corrección de ventas (flags/versionado + campos descriptivos).
        version: true,
        corregida: true,
        ultimaCorreccionId: true,
        // Anulación: la pantalla la muestra con su cinta y decide si ofrece el
        // botón. Ésta es una vista de UNA venta, así que la anulada NO se
        // esconde — se muestra marcada, que es lo contrario de lo que hacen las
        // vistas agregadas.
        anuladaEn: true,
        anuladaPorId: true,
        motivoAnulacion: true,
        // El remito vinculado: la venta anulada muestra a qué documento
        // pertenece, que es donde se resolvió.
        transferencia: { select: { id: true } },
        observaciones: true,
        referenciaInterna: true,
        turnoId: true,
        turno: { select: { cierre: true, cierreEnPreparacionEn: true, anuladoEn: true } },
        cliente: { select: { id: true, nombre: true, documento: true, telefono: true, direccion: true } },
        vendedor: { select: { id: true, nombre: true } },
        // es_deposito: necesario para saber si la línea se vendió en un depósito
        // (Pack/Unidad suelta solo aplica ahí).
        local: { select: { id: true, nombre: true, es_deposito: true } },
        // Mismo orden que el ticket del POS (`lib/pos-ventas/ventaParaTicket.js`).
        pagos: { select: { medio: true, monto: true, comision: true, neto: true }, orderBy: { id: "asc" } },
        detalles: {
          orderBy: { id: "asc" },
          select: {
            id: true,
            // La ficha del renglón: el chat filtra el detalle por producto
            // (`consultar_ventas` con productoId). Aditivo, sin costos.
            productoBaseId: true,
            nombre: true,
            cantidad: true,
            precio: true,
            subtotal: true,
            precioCosto: true,
            ganancia: true,
            tipoPrecioAplicado: true,
            margenAplicado: true,
            // Snapshot de servicio de importe variable (para reimpresión fiel).
            esServicio: true,
            importeBaseServicio: true,
            recargoServicioPct: true,
            recargoServicioImporte: true,
            // Consumo físico CONGELADO de la línea. Junto con el factor de pack del
            // producto permite inferir si se vendió por Pack o por Unidad suelta.
            // NULL en líneas legacy, combos y servicios → presentación neutra.
            cantidadStock: true,
            // Lo que el motor de reversión devolvería al anular. Sin esto el
            // veredicto de anulación vería toda línea como no congelada.
            productoLocalId: true,
            componentes: { select: { productoLocalId: true, cantidad: true } },
            productoBase: {
              select: {
                unidad_medida: true,
                factor_pack: true,
                modoVentaDeposito: true,
                // modo_envio SOLO_UNIDAD ⇒ la línea nunca pudo ser un pack.
                modo_envio: true,
              },
            },
          },
        },
      },
    });

    if (!venta) {
      return NextResponse.json(
        { ok: false, error: "Venta no encontrada" },
        { status: 404 }
      );
    }

    // Scope de local: un no-admin solo ve ventas de su local. Lectura ajena → 404
    // (no revela la existencia de la venta).
    if (!session.esAdmin && venta.localId !== Number(session.localId)) {
      return NextResponse.json(
        { ok: false, error: "Venta no encontrada" },
        { status: 404 }
      );
    }

    // Ver costos/rentabilidad: admin o costos.ver (acotado al local por el scope).
    const verCostos = !!session.esAdmin || checkPerm(session, "costos.ver").ok;

    const totales = {
      subtotal: num(venta.subtotal).toFixed(2),
      descuento: num(venta.descuento).toFixed(2),
      total: num(venta.total).toFixed(2),
      comisionBancaria: num(venta.comisionBancaria).toFixed(2),
      netoRecibido: num(venta.netoRecibido).toFixed(2),
      // Los dos de arriba —y la ganancia neta de abajo— son placeholders cuando
      // esto es `true`. Viaja adentro de `totales` porque es lo que consumen
      // tanto el detalle del admin como la reimpresión del ticket.
      comisionPendiente: venta.comisionPendiente === true,
      descuentoPromocional: num(venta.descuentoPromocional).toFixed(2),
      recargoPagoPct: num(venta.recargoPagoPct),
      recargoPagoImporte: num(venta.recargoPagoImporte).toFixed(2),
      recargoPagoMedio: venta.recargoPagoMedio ?? null,
    };
    if (verCostos) {
      totales.costoTotal = num(venta.costoTotal).toFixed(2);
      totales.gananciaBruta = num(venta.gananciaBruta).toFixed(2);
      totales.gananciaNeta = num(venta.gananciaNeta).toFixed(2);
    }

    // La cuenta en renglones del celular, con los números que la venta aporta al
    // resumen del reporte (`lib/reportes-ventas/cuentaDeUnaVenta.js`). El costo,
    // la ganancia y la de cada línea solo con permiso de ver costos.
    const cuentaCompleta = cuentaDeUnaVenta(venta);
    const { costo, ganancia, lineas: lineasDeLaCuenta, ...cuentaSinCostos } = cuentaCompleta;
    const cuenta = verCostos ? { ...cuentaSinCostos, costo, ganancia } : cuentaSinCostos;

    // ¿La venta ocurrió en un depósito? Pack / Unidad suelta solo aplica ahí.
    const ventaEnDeposito = venta.local?.es_deposito === true;

    const detalles = venta.detalles.map((d, i) => {
      const subtotalLinea = num(d.subtotal);
      const base = {
        id: d.id,
        productoBaseId: d.productoBaseId ?? null,
        nombre: d.nombre,
        cantidad: num(d.cantidad),
        precio: num(d.precio).toFixed(2),
        subtotal: subtotalLinea.toFixed(2),
        // --- Modo de venta y consumo físico (presentación del detalle) ---------
        // `modo` sale de inferirModo() (lib/pos-ventas/lineaModoDeposito), el MISMO
        // helper que usa la corrección: compara cantidadStock con cantidad×factor.
        // Es null cuando no hay datos suficientes (línea legacy sin cantidadStock,
        // combo, servicio, producto sin pack o modo_envio SOLO_UNIDAD): en ese caso
        // el frontend muestra una presentación neutra, sin inventar el modo.
        deposito: descriptorDeposito(d, ventaEnDeposito),
        // Snapshot de servicio (para reimpresión). No expone costos.
        esServicio: !!d.esServicio,
        importeBaseServicio: d.importeBaseServicio != null ? num(d.importeBaseServicio).toFixed(2) : null,
        recargoServicioPct: d.recargoServicioPct != null ? num(d.recargoServicioPct) : null,
        recargoServicioImporte: d.recargoServicioImporte != null ? num(d.recargoServicioImporte).toFixed(2) : null,
      };
      if (verCostos) {
        const gananciaLinea = num(d.ganancia);
        const margen =
          subtotalLinea > 0 ? (gananciaLinea / subtotalLinea) * 100 : 0;
        base.precioCosto = num(d.precioCosto).toFixed(2);
        base.ganancia = gananciaLinea.toFixed(2);
        base.margen = margen.toFixed(1);
        base.tipoPrecioAplicado = d.tipoPrecioAplicado || null;
        base.margenAplicado =
          d.margenAplicado != null ? num(d.margenAplicado).toFixed(2) : null;
        // La ganancia real de la línea, la del reporte: con su parte del
        // descuento, del recargo y de la comisión.
        base.gananciaReal = lineasDeLaCuenta[i].ganancia;
        base.margenReal = lineasDeLaCuenta[i].margen;
      }
      return base;
    });

    // --- Corrección de ventas: flags de habilitación y versionado ---
    const esFiado = esVentaFiada(venta);
    const ventana = estadoVentanaCorreccion(venta);
    const permiteSimple = !!session.esAdmin || checkPerm(session, "ventas.corregir_simple").ok;
    const permiteCompleta = !!session.esAdmin || checkPerm(session, "ventas.corregir_completa").ok;
    const permiteTurnoCerrado = !!session.esAdmin || checkPerm(session, "ventas.corregir_turno_cerrado").ok;

    // Corrección COMPLETA (Fase B): feature flag beta + permiso + turno ABIERTO.
    const enBeta = enBetaCorreccionCompleta(session);
    // La MISMA regla que aplica la corrección al guardar: si el botón la leyera de
    // otro lado, ofrecería una corrección que el servidor después rechaza.
    const turno = estadoTurnoCorreccion(venta);
    let motivoCompleta = null;
    if (!permiteCompleta) motivoCompleta = "sin_permiso";
    else if (!enBeta) motivoCompleta = "flag_no_habilitado";
    else if (turno.motivoBloqueo) motivoCompleta = turno.motivoBloqueo;
    else if (ventana.fueraDeVentana) motivoCompleta = "fuera_de_ventana";

    // Última corrección aplicada (para el bloque "Venta corregida" del ticket:
    // fecha/usuario/motivo/versiones). Auditoría detallada (snapshots) vive aparte.
    let ultimaCorreccion = null;
    if (venta.corregida && venta.ultimaCorreccionId) {
      const c = await prisma.ventaCorreccion.findUnique({
        where: { id: venta.ultimaCorreccionId },
        select: { id: true, tipo: true, motivo: true, createdAt: true, versionAntes: true, versionDespues: true, usuarioId: true },
      });
      if (c) {
        let usuarioNombre = null;
        if (c.usuarioId) {
          const u = await prisma.usuario.findUnique({ where: { id: c.usuarioId }, select: { nombre: true } });
          usuarioNombre = u?.nombre ?? null;
        }
        ultimaCorreccion = {
          id: c.id,
          tipo: c.tipo,
          motivo: c.motivo,
          fecha: c.createdAt,
          usuario: usuarioNombre,
          versionAntes: c.versionAntes,
          versionDespues: c.versionDespues,
        };
      }
    }

    const correccion = {
      version: venta.version ?? 0,
      corregida: !!venta.corregida,
      ultimaCorreccion,
      observaciones: venta.observaciones ?? null,
      referenciaInterna: venta.referenciaInterna ?? null,
      diasTranscurridos: Number.isFinite(ventana.diasTranscurridos) ? ventana.diasTranscurridos : null,
      diasRestantes: ventana.diasRestantes,
      dentroDeVentana: ventana.dentroDeVentana,
      // SIMPLE: habilitada si hay permiso, está dentro de la ventana y la venta
      // no está anulada (la misma función con que la rechaza su ruta).
      puedeCorregirSimple: permiteSimple && ventana.dentroDeVentana && !bloqueoPorVentaAnulada(venta),
      // COMPLETA (Fase B): flag beta + permiso + sin anular + turno original ABIERTO + ventana.
      puedeCorregirCompleta: permiteCompleta && enBeta && !turno.motivoBloqueo && ventana.dentroDeVentana,
      motivoCompletaDeshabilitada: motivoCompleta,
      turnoAbierto: turno.turnoAbierto,
      puedeCorregirTurnoCerrado: permiteTurnoCerrado,
    };

    // ── ANULACIÓN ────────────────────────────────────────────────────────────
    //
    // Muestra si la venta está anulada, con quién, cuándo y por qué — ERP Azul no
    // borra la historia de una operación, así que una venta anulada tiene que
    // decirlo en su pantalla.
    //
    // Y `puedeAnular` enciende el botón rojo. Estuvo retirado del 2026-08-20 al
    // 2026-10-10 porque la venta interna se anula cancelando su REMITO desde
    // Transferencias, y eso sigue igual. Volvió para la venta COMÚN del mostrador,
    // que no tenía ningún camino: lo destapó un POS tildado que duplicó dos
    // tickets en Mini unidas. Lo decide `veredictoAnulacionVentaComun`, la MISMA
    // función que usa la ruta de anular, así el botón no ofrece algo que la ruta
    // después rechaza. El permiso es el de la corrección completa, y con el turno
    // de la venta ya cerrado además el de corregir con turno cerrado: también se
    // lo pasa al predicado, igual que la ruta.
    let anuladaPorNombre = null;
    if (venta.anuladaPorId) {
      const u = await prisma.usuario.findUnique({
        where: { id: venta.anuladaPorId },
        select: { nombre: true },
      });
      anuladaPorNombre = u?.nombre ?? null;
    }
    const anulacion = {
      anulada: venta.anuladaEn != null,
      fecha: venta.anuladaEn,
      usuario: anuladaPorNombre,
      motivo: venta.motivoAnulacion,
      // El remito, para que desde la venta se llegue al documento donde se
      // resuelve. Es un dato, no una acción.
      transferenciaId: venta.transferencia?.id ?? null,
      puedeAnular:
        permiteCompleta &&
        veredictoAnulacionVentaComun(venta, { puedeTurnoCerrado: permiteTurnoCerrado }).puede,
    };

    // --- Datos de medios de pago (desglose para UI + reimpresión) ---
    const pagos = lineasPagoTicket(venta).map((l) => ({
      medio: l.medio,
      label: l.label,
      monto: Number(l.monto).toFixed(2),
    }));
    const dividido = esPagoDividido(venta);

    return NextResponse.json({
      ok: true,
      permisos: { verCostos },
      venta: {
        id: venta.id,
        numero: venta.numero,
        fecha: venta.fecha,
        formaPago: venta.formaPago,
        esFiado,
        estado: esFiado ? "fiado" : "cobrado",
        cliente: venta.cliente
          ? {
              id: venta.cliente.id,
              nombre: venta.cliente.nombre,
              documento: venta.cliente.documento || null,
              telefono: venta.cliente.telefono || null,
              direccion: venta.cliente.direccion || null,
            }
          : null,
        vendedor: venta.vendedor
          ? { id: venta.vendedor.id, nombre: venta.vendedor.nombre }
          : null,
        local: venta.local
          ? {
              id: venta.local.id,
              nombre: venta.local.nombre,
              // Aditivo: el comprobante PDF etiqueta el origen como Depósito o Local.
              esDeposito: venta.local.es_deposito === true,
            }
          : null,
        totales,
        cuenta,
        detalles,
        pagos,
        pagoDividido: dividido,
        correccion,
        anulacion,
      },
    });
  } catch (error) {
    console.error("Error en detalle venta:", error);
    return NextResponse.json(
      { ok: false, error: "Error interno" },
      { status: 500 }
    );
  }
}
