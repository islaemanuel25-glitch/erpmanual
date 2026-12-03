// app/api/pos-ventas/venta/[id]/editar/route.js
//
// GET — Snapshot EDITABLE de una venta para la corrección COMPLETA (Fase B).
// Solo lectura. Devuelve las líneas originales con su consumo congelado, la
// config de producto para reconstruir el editor, flags legacy por línea y —lo
// central— si el turno ORIGINAL sigue abierto (única condición que habilita la
// corrección completa). Fail-closed: sin turno / no verificable → bloqueado.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { estadoVentanaCorreccion, esVentaFiada } from "@/lib/pos-ventas/correccion";
import { reconstruirConsumoOriginal } from "@/lib/pos-ventas/motorCorreccion";
import { enBetaCorreccionCompleta, COD_FLAG_OFF, MSG_FLAG_OFF } from "@/lib/pos-ventas/correccionBeta";
import {
  cargarVentaOriginal, estadoTurnoCorreccion, detallesParaMotor,
  cargarMapsProductos, enriquecerReconstruccion, estadoReconstruccionUI,
  COD_TURNO_CERRADO, mensajeBloqueoTurno,
} from "@/lib/pos-ventas/correccionCompletaServer";
import { modoDeLineaGuardada } from "@/lib/pos-ventas/lineaSuelta";
import { recargosDelLocal } from "@/lib/ofertas/servidor";
import { mediosDelLocal } from "@/lib/pos-ventas/mediosCobroServidor";
import { getGrupoIdDeLocal } from "@/lib/grupos";

const j =(b, s = 200) => NextResponse.json(b, { status: s });

export async function GET(req, { params }) {
  try {
    const session = getUsuarioSession(req);
    if (!session) return j({ ok: false, error: "No autenticado" }, 401);

    const perm = checkPerm(session, "ventas.corregir_completa");
    if (!perm.ok) return j({ ok: false, error: perm.error }, perm.status);
    // Feature flag (beta): además del permiso, el usuario debe estar habilitado.
    if (!enBetaCorreccionCompleta(session)) return j({ ok: false, error: MSG_FLAG_OFF, code: COD_FLAG_OFF }, 403);

    const { id } = await params;
    const ventaId = Number(id);
    if (!ventaId || Number.isNaN(ventaId)) return j({ ok: false, error: "ID de venta inválido" }, 400);

    const venta = await cargarVentaOriginal(prisma, ventaId);
    if (!venta) return j({ ok: false, error: "Venta no encontrada" }, 404);
    if (!session.esAdmin && venta.localId !== Number(session.localId)) {
      return j({ ok: false, error: "Venta no encontrada" }, 404);
    }

    const turno = estadoTurnoCorreccion(venta);
    const ventana = estadoVentanaCorreccion(venta);
    const detMotor = detallesParaMotor(venta);
    // Enriquecer líneas legacy con el contexto de reconstrucción (determinístico o ambiguo).
    await enriquecerReconstruccion(prisma, venta, detMotor);

    // Config de producto por línea (para reconstruir baseStock/modalidad en el editor).
    const { infoMap, baseStockMap } = await cargarMapsProductos(prisma, detMotor.map((d) => d.productoBaseId));

    // Motivo de bloqueo (prioridad: turno cerrado > sin turno > fuera de ventana).
    let motivoBloqueo = null;
    if (!turno.turnoAbierto) motivoBloqueo = turno.motivoBloqueo || COD_TURNO_CERRADO;
    else if (ventana.fueraDeVentana) motivoBloqueo = "fuera_de_ventana";

    const puedeCorregirCompleta = turno.turnoAbierto && ventana.dentroDeVentana;

    const lineas = venta.detalles.map((d) => {
      const dm = detMotor.find((x) => x.id === d.id);
      const rec = reconstruirConsumoOriginal(dm);
      const info = infoMap[d.productoBaseId] || {};
      const esCombo = (d.componentes || []).length > 0 || info.es_combo === true;
      return {
        detalleId: d.id,
        productoBaseId: d.productoBaseId,
        productoLocalId: d.productoLocalId ?? null,
        nombre: d.nombre,
        cantidad: Number(d.cantidad),
        precio: Number(d.precio),          // precio HISTÓRICO
        precioCosto: Number(d.precioCosto), // costo HISTÓRICO
        subtotal: Number(d.subtotal),
        // Tipo/naturaleza de la línea:
        esServicio: d.esServicio === true,
        esCombo,
        esFiambrePieza: info.modoVentaDeposito === "PIEZA" && Number(info.pesoReferenciaKg) > 0,
        unidad: info.unidad_medida || null,
        // modoVentaLinea NO se persistió → null (no se infiere). La única
        // excepción es el SUELTO (tercer nivel de empaque): con N congelado se
        // deduce sin ambigüedad (`modoDeLineaGuardada`), y sin decirlo el editor
        // devolvería la línea como unidad y descontaría N veces más.
        modoVentaLinea: modoDeLineaGuardada({
          cantidad: d.cantidad,
          cantidadStock: d.cantidadStock,
          sueltosPorUnidadCongelado: d.sueltosPorUnidadCongelado,
          esDeposito: venta.local?.es_deposito === true,
        }),
        baseStock: baseStockMap[d.productoBaseId] || null,
        // Consumo físico congelado + servicio (snapshot histórico):
        cantidadStock: d.cantidadStock != null ? Number(d.cantidadStock) : null,
        importeBaseServicio: d.importeBaseServicio != null ? Number(d.importeBaseServicio) : null,
        recargoServicioPct: d.recargoServicioPct != null ? Number(d.recargoServicioPct) : null,
        componentes: (d.componentes || []).map((c) => ({
          productoBaseId: c.productoBaseId, productoLocalId: c.productoLocalId ?? null, cantidad: Number(c.cantidad),
        })),
        // Estado de reconstrucción del consumo histórico:
        //   congelado (venta nueva) | reconstruido (auto, determinístico) | ambiguo (requiere confirmación).
        reconstruccion: estadoReconstruccionUI(rec),
        // Compat: bandera para líneas realmente ambiguas (bloquean si se tocan sin confirmar).
        legacyAmbiguo: rec.ambigua === true,
        legacyMotivo: rec.ambigua ? rec.motivo : null,
      };
    });

    return j({
      ok: true,
      venta: {
        id: venta.id,
        numero: venta.numero,
        version: venta.version ?? 0,
        corregida: !!venta.corregida,
        local: venta.local ? { id: venta.local.id, nombre: venta.local.nombre, esDeposito: venta.local.es_deposito === true } : null,
        cliente: venta.cliente ? { id: venta.cliente.id, nombre: venta.cliente.nombre } : null,
        estado: esVentaFiada(venta) ? "fiado" : "cobrado",
        esFiado: esVentaFiada(venta),
        observaciones: venta.observaciones ?? null,
        referenciaInterna: venta.referenciaInterna ?? null,
        total: Number(venta.total),
        descuento: Number(venta.descuento || 0),
        // Los recargos del local por forma de pago: con ellos la pantalla arma
        // el total corregido con la misma cuenta que la caja y que `corregir`.
        recargosPorMedio: await recargosDelLocal(prisma, venta.localId),
        // LOS MEDIOS DE LA CAJA DE ESTE LOCAL, con sus modalidades: la misma
        // función que usa la caja y que usa `corregir` para resolver lo que se
        // manda. La pantalla ofrece estos botones y, si uno tiene modalidades,
        // el selector de la caja; sin esto no podía elegir modalidad y el
        // servidor rechazaba la corrección.
        medios: await mediosDelLocal(prisma, { localId: venta.localId, grupoId: await getGrupoIdDeLocal(venta.localId) }),
        fecha: venta.fecha,
        antiguedadDias: Number.isFinite(ventana.diasTranscurridos) ? ventana.diasTranscurridos : null,
        // Con su identidad: "misma forma de pago, misma modalidad" necesita saber
        // con qué botón y qué modalidad se cobró la venta original.
        pagos: venta.pagos.map((p) => ({
          medio: p.medio,
          monto: Number(p.monto),
          comisionPct: p.comisionPct != null ? Number(p.comisionPct) : null,
          medioCobroLocalId: p.medioCobroLocalId ?? null,
          modalidadId: p.modalidadId ?? null,
        })),
        lineas,
      },
      turno: { turnoIdOriginal: turno.turnoId, turnoAbierto: turno.turnoAbierto },
      correccion: {
        puedeCorregirCompleta,
        motivoBloqueo,
        mensajeBloqueo: mensajeBloqueoTurno(motivoBloqueo),
        dentroDeVentana: ventana.dentroDeVentana,
        hayLineasLegacyAmbiguas: lineas.some((l) => l.legacyAmbiguo),
      },
      permisos: {
        corregirCompleta: session.esAdmin || checkPerm(session, "ventas.corregir_completa").ok,
        editarPrecioManual: session.esAdmin || checkPerm(session, "precios.editar_manual").ok,
      },
    });
  } catch (error) {
    console.error("Error en venta/editar:", error);
    return j({ ok: false, error: "Error interno" }, 500);
  }
}
