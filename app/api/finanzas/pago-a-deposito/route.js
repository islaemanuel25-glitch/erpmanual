// app/api/finanzas/pago-a-deposito/route.js
//
// CUÁNTO SE RECONOCIÓ COMO PAGO AL DEPÓSITO, POR LOCAL Y POR PERÍODO.
//
// ── ES UNA LECTURA FINANCIERA DE TRANSFERENCIAS, NO UN SEGUNDO MÓDULO ──────
//
// No consulta `Transferencia` ni valoriza líneas: pide la cuenta del local en
// el criterio de recepción a la función de ese módulo —`detalleDePagoADeposito`,
// la MISMA que suma el "Pago a depósito" del Resumen, con su listado— y el tope
// de la navegación a `primeraRecepcion`. Toda la aritmética vive en
// Transferencias; acá se resuelve alcance, período y permiso.
//
// ── POR QUÉ NO USA `/api/finanzas/tablero` ────────────────────────────────
//
// El tablero carga ventas, turnos, movimientos de caja y sus clasificaciones
// para armar el Resumen entero. Esta pantalla muestra un solo bloque, así que
// traer todo eso para leerlo sería pagar la consulta más cara del módulo por
// nada. Esta ruta es de SOLO LECTURA y liviana: por local, la consulta canónica
// de recepción más el `findFirst` del tope.
//
// ── DOS VISTAS, UNA SOLA LLAMADA ──────────────────────────────────────────
//
// El depósito —o un admin en vista global— recibe la LISTA de los locales que
// PAGAN (sin el depósito, que no se paga a sí mismo); un local, su propia
// cuenta. Lo decide el servidor con `Local.es_deposito`, igual que el tablero.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolveVistaOperativa } from "@/lib/grupos";

import { esVistaDeDeposito, resolverLocalPedido } from "@/lib/finanzas/alcanceFinanciero";
import { localesDeFinanzas } from "@/lib/finanzas/localesDelGrupo";
import {
  descripcionFinanciera,
  leerPeriodoDelPedido,
  puedeAvanzar,
  rangoFinanciero,
} from "@/lib/finanzas/periodoFinanciero";
import { vigenciasDeUbicaciones } from "@/lib/semanaOperativa/semanaOperativaServer";
// EL PAGO A DEPÓSITO ES DE TRANSFERENCIAS. La cuenta y su listado salen de la
// función de ese módulo; Finanzas no vuelve a valorizar ni a consultar.
import { detalleDePagoADeposito, primeraRecepcion } from "@/lib/transferencias/cuentaDelPeriodoServer";
import { pagadoAlDepositoDesdeCaja } from "@/lib/finanzas/pagoADepositoDesdeCajaServer";
import {
  PERMISO_VER_TRANSFERENCIAS,
  armarPagoADeposito,
  enlaceDePagoADeposito,
  enlacePendientesDePagoADeposito,
} from "@/lib/finanzas/pagoADeposito";

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });
    }

    const perm = checkPerm(session, "finanzas.ver");
    if (!perm.ok) {
      return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });
    }

    const vista = await resolveVistaOperativa(req);
    if (vista.error) {
      return NextResponse.json(
        { ok: false, error: vista.error, needsContexto: vista.needsContexto },
        { status: vista.status }
      );
    }

    const { searchParams } = new URL(req.url);
    // El mismo parseo que Tesorería: Día, Semana, Mes y «Otro» con desde/hasta.
    // Un rango mal formado es 400, nunca una caída en silencio a otra unidad.
    const periodoPedido = leerPeriodoDelPedido(searchParams);
    if (periodoPedido.error) {
      return NextResponse.json({ ok: false, error: periodoPedido.error }, { status: 400 });
    }
    const { esOtro, unidad, desplazamiento, rangoFijo } = periodoPedido;

    // Quién pregunta: por `Local.es_deposito`, no por el `modo` de la vista.
    const localPropio = vista.localId
      ? await prisma.local.findUnique({
          where: { id: vista.localId },
          select: { id: true, nombre: true, es_deposito: true },
        })
      : null;
    const esDeposito = esVistaDeDeposito({ modo: vista.modo, localPropio });

    const { locales } = await localesDeFinanzas(vista.grupoId);
    // LOS QUE PAGAN: el depósito no se paga a sí mismo, así que no va en la
    // lista. Se filtra sobre la que ya se leyó, sin otra consulta.
    const pagadores = locales.filter((l) => !l.esDeposito);

    // La entrada del depósito: solo la lista. Sale antes de resolver un local y
    // sin tocar transferencias.
    if (searchParams.get("entrada") === "1" && esDeposito) {
      return NextResponse.json({ ok: true, vista: "ENTRADA", locales: pagadores });
    }

    const alcance = resolverLocalPedido({
      esDeposito,
      localDeLaSesion: vista.localId,
      destinoPedido: searchParams.get("destino"),
      // El grupo se comprueba contra la lista completa (incluye el depósito),
      // no contra el número que vino en la URL.
      localesDelGrupo: locales,
    });
    if (alcance.error) {
      return NextResponse.json({ ok: false, error: alcance.error }, { status: 403 });
    }
    // Sin local resuelto solo le pasa al depósito que no pidió ninguno: la lista.
    if (!alcance.localId) {
      return NextResponse.json({ ok: true, vista: "ENTRADA", locales: pagadores });
    }
    const localId = alcance.localId;
    const nombre = locales.find((l) => l.localId === localId)?.nombre || localPropio?.nombre || "—";
    const consultadoEsDeposito = Boolean(locales.find((l) => l.localId === localId)?.esDeposito);

    // La semana es la de ESTA ubicación, del cargador canónico, igual que el
    // tablero y que Transferencias.
    const vigencias = (await vigenciasDeUbicaciones(prisma, [localId])).get(localId) || [];
    const rango = rangoFijo ? { desde: rangoFijo.desde, hasta: rangoFijo.hasta } : rangoFinanciero({ unidad, desplazamiento, vigencias });
    const descripcion = descripcionFinanciera({ unidad, desplazamiento, vigencias, rangoFijo });
    // Un rango elegido no navega con flechas: se elige otro.
    const avanza = esOtro ? false : puedeAvanzar(desplazamiento);
    // Transferencias todavía no sabe mirar un rango elegido: con «Otro» sus
    // enlaces abrirían otro período, así que no se ofrecen.
    const puedeVerTransferencias = !esOtro && checkPerm(session, PERMISO_VER_TRANSFERENCIAS).ok;

    // El depósito consultado no se paga a sí mismo: no se consulta nada y el
    // bloque no aplica. A esta rama solo se llega con una URL escrita a mano,
    // porque la lista de entrada ya lo excluye.
    if (consultadoEsDeposito) {
      return NextResponse.json({
        ok: true,
        vista: "UN_LOCAL",
        unidad,
        desplazamiento: esOtro ? null : desplazamiento,
        local: { id: localId, nombre, esDeposito: true },
        periodo: { rango, descripcion },
        pagoADeposito: armarPagoADeposito({ esDeposito: true }),
        recibidas: [],
        puedeVerTransferencias: false,
        localDelEnlace: null,
        puedeAvanzar: avanza,
        puedeRetroceder: false,
        primerMovimiento: null,
      });
    }

    const [cuenta, primerMovimiento, pagadoDesdeCaja] = await Promise.all([
      detalleDePagoADeposito(prisma, { destinoId: localId, rango }),
      primeraRecepcion(prisma, { destinoId: localId }),
      // "Pagar → Al depósito" del POS: la plata que salió de una caja del local.
      // Va aparte: no suma ni resta del pago reconocido.
      pagadoAlDepositoDesdeCaja(prisma, { localId, rango }),
    ]);

    const pagoADeposito = armarPagoADeposito({
      esDeposito: false,
      cuenta,
      // El "Ver transferencias" abre la cuenta de ESE local en el mismo período
      // y criterio. Desde el depósito, la de ese local; desde el local, la
      // propia. Solo con `transferencias.ver`.
      verDetalle: enlaceDePagoADeposito({
        puedeVerTransferencias,
        unidad,
        desplazamiento,
        localDelEnlace: esDeposito ? localId : null,
      }),
      // El "Ver pendientes": el mismo local y período, con la vista en solo las
      // pendientes. `armarPagoADeposito` lo deja en `null` si no hay ninguna.
      verPendientes: enlacePendientesDePagoADeposito({
        puedeVerTransferencias,
        unidad,
        desplazamiento,
        localDelEnlace: esDeposito ? localId : null,
      }),
    });

    return NextResponse.json({
      ok: true,
      vista: "UN_LOCAL",
      unidad,
      desplazamiento: esOtro ? null : desplazamiento,
      local: { id: localId, nombre, esDeposito: false },
      periodo: { rango, descripcion },
      pagoADeposito,
      // Solo lo financiero de cada reconocida; las líneas quedan en Transferencias.
      recibidas: cuenta.recibidas,
      pagadoDesdeCaja,
      // La señal para dibujar el "Ver" por transferencia: el mismo permiso que
      // el enlace agregado. El id para armar esos enlaces —del depósito, el
      // local mirado; del local, el suyo (null)—.
      puedeVerTransferencias,
      localDelEnlace: esDeposito ? localId : null,
      puedeAvanzar: avanza,
      // Hacia atrás hasta la primera recepción confirmada; `null` = nunca recibió.
      puedeRetroceder: !esOtro && Boolean(primerMovimiento && rango.desde > primerMovimiento),
      primerMovimiento,
    });
  } catch (e) {
    console.error("[finanzas/pago-a-deposito]", e);
    return NextResponse.json(
      { ok: false, error: `No se pudo armar el Pago a depósito: ${e.message}` },
      { status: 500 }
    );
  }
}
