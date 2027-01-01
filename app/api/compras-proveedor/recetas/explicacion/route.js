// LA EXPLICACIÓN DEL PAPEL DE UN PROVEEDOR: leerla, probarla y guardarla.
//
//   GET  ?proveedorId=N   las explicaciones confirmadas —una por tipo de
//        papel—, las propuestas pendientes y el papel con el que probar
//   POST { proveedorId, tipoComprobante, explicacion, probar: true }   lee la
//        foto con esa explicación y devuelve cómo la entendió, SIN ESCRIBIR NADA
//   POST { proveedorId, tipoComprobante, explicacion, confirmarPropuesta? }
//        guarda la explicación de ESE tipo de papel, y si confirma, borra la
//        propuesta pendiente de ese tipo. Las de los otros tipos no se tocan.
//
// ── POR QUÉ PROBAR NO ESCRIBE ─────────────────────────────────────────────
//
// Probar es una pregunta, no una decisión. Si escribiera la lectura, una
// explicación a medio escribir dejaría el comprobante peor que antes —con
// líneas nuevas y el estado cambiado— y habría que deshacerlo. Se lee, se
// muestra, y recién cuando la persona dice "está bien" se guarda la
// explicación. La lectura de verdad la hace la recepción, con «Leer».
//
// ── Y POR QUÉ GUARDAR NO RELEE ────────────────────────────────────────────
//
// Releer cuesta una consulta de IA y mueve el estado de un comprobante que
// puede estar a medio conciliar. Guardar guarda la explicación y nada más; la
// relectura la pide la persona desde la recepción, que es donde ve lo que va a
// cambiar.

import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";

import prisma from "@/lib/prisma";
import { resolveLocalAndGrupo } from "@/lib/grupos";
import { checkPerm } from "@/lib/authorize";
import { comprobantesDeLaUbicacion } from "@/lib/compras/scope";
import { armarCadena, leerConCadena } from "@/lib/compras-proveedor/comprobante/lector/cadena";
import { rotuloDelTipo, tipoDePapel } from "@/lib/compras-proveedor/comprobante/explicacionPorTipo";
import { ofrecerRelectura } from "@/lib/compras-proveedor/comprobante/relecturaTrasReceta";
import { cuotaDelDia } from "@/lib/compras-proveedor/comprobante/lector/cuota";
import { queHacerLectura } from "@/lib/compras-proveedor/comprobante/lector";
import {
  achicarTodas,
  resumenDelAchicado,
} from "@/lib/compras-proveedor/comprobante/lector/achicarFoto";
import {
  estadoDeLaFalla,
  MOTIVO_LECTURA,
} from "@/lib/compras-proveedor/comprobante/lector/contrato";
import { comoLoEntendio, conLosKilosMarcados } from "@/lib/compras-proveedor/comprobante/pruebaDeExplicacion";
import { lecturaConSusKilos } from "@/lib/compras-proveedor/comprobante/kilosDeLaLectura";
import {
  cargarContexto,
  buscarProductoDeLaLinea,
} from "@/lib/compras-proveedor/comprobante/analisisDeComprobante";
import { esAutomatico } from "@/lib/compras-proveedor/comprobante/vinculo";
import {
  arrancarTurno,
  mirarTurno,
  olvidarTurno,
  ESTADO_TURNO,
} from "@/lib/compras-proveedor/comprobante/lector/lecturasEnCurso";
import { usadasHoy } from "@/lib/ia/contadorDeIa";
import { hayCuota, limiteDiario, MOTIVO_LIMITE, TEXTO_LIMITE } from "@/lib/ia/limiteDiario";
import { errorInesperado } from "@/lib/compras-proveedor/comprobante/errorDeRuta";
import { ORIGEN_DE_LECTURA } from "@/lib/compras-proveedor/comprobante/origenDeLectura";
import { VARIACION_POR_DEFECTO } from "@/lib/compras-proveedor/decisionDeCostoSugerida";
import { guardarEnLaBitacora } from "@/lib/compras-proveedor/comprobante/lector/medicionDeLaLlamada";
import { armarInterpretes } from "@/lib/compras-proveedor/comprobante/lector/gemini";

/**
 * La explicación que propuso el modelo grande (`lector/escalada.js` guarda
 * `{ explicacion }`), o null.
 */
function explicacionPropuesta(respuestas) {
  const e = typeof respuestas?.explicacion === "string" ? respuestas.explicacion.trim() : "";
  return e || null;
}

/**
 * El papel con el que se prueba.
 *
 * Por defecto, el último del proveedor que todavía tenga su foto. Cuando la
 * RECEPCIÓN manda acá a alguien porque llegó una factura de un proveedor sin
 * explicación, manda además CUÁL: la que tiene en la mano. Probar con otra
 * sería explicar un papel y guardar la explicación para otro distinto.
 *
 * El id llega por la barra de direcciones, así que el alcance va en el WHERE
 * —ubicación y proveedor— y no en un chequeo posterior: un comprobante ajeno no
 * existe, en vez de existir y estar prohibido. La receta sigue siendo una sola
 * para toda la empresa; el papel con el que se prueba, no.
 */
async function papelDePrueba({ grupoId, localId, proveedorId, comprobanteId = null }) {
  const c = await prisma.comprobanteProveedor.findFirst({
    where: await comprobantesDeLaUbicacion(prisma, { grupoId, localId }, {
      proveedorId,
      estado: { not: "ANULADO" },
      imagenBorradaEn: null,
      archivos: { some: {} },
      ...(Number.isFinite(comprobanteId) && comprobanteId > 0 ? { id: comprobanteId } : {}),
    }),
    orderBy: { id: "desc" },
    select: {
      id: true,
      estado: true,
      pedidoId: true,
      tipo: true,
      _count: { select: { lineas: true } },
      // `giroGrados`: el giro que eligió la persona; la foto viaja enderezada,
      // igual que en la lectura (`achicarParaLeer`).
      archivos: { orderBy: { orden: "asc" }, select: { ubicacion: true, mime: true, orden: true, giroGrados: true } },
    },
  });
  return c;
}

export async function GET(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, session } = ctx;

    const perm = checkPerm(session, ["compras.ver", "compras.recibir"]);
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const parametros = new URL(req.url).searchParams;

    // ── ¿CÓMO VA MI LECTURA? ────────────────────────────────────────────
    //
    // Es lo que pregunta la pantalla cada dos segundos mientras dice "Leyendo
    // el papel…". Contesta en lo que tarda mirar un Map, así que este pedido no
    // puede vencer por tiempo ni aunque la lectura tarde un minuto.
    //
    // Devuelve 200 SIEMPRE que la pregunta se haya podido contestar, incluso
    // cuando la lectura falló: que una lectura salga mal no es un error de
    // ESTE pedido, y un estado HTTP de error acá haría que la pantalla lo
    // muestre como "el servidor contestó tal número" en vez del motivo.
    const turno = parametros.get("turno");
    if (turno) {
      const estado = mirarTurno(turno, { dueño: session.id });
      if (estado.estado === ESTADO_TURNO.LISTO || estado.estado === ESTADO_TURNO.FALLO) {
        // Ya lo leyó la pantalla: no hace falta que siga ocupando memoria.
        olvidarTurno(turno);
      }
      return NextResponse.json({ ok: true, turno: estado });
    }

    const proveedorId = Number(parametros.get("proveedorId"));
    const comprobanteId = Number(parametros.get("comprobanteId"));
    if (!Number.isFinite(proveedorId)) {
      return NextResponse.json({ ok: false, error: "Falta el proveedor." }, { status: 400 });
    }

    const proveedor = await prisma.proveedor.findUnique({
      where: { id: proveedorId },
      select: { id: true, nombre: true },
    });
    if (!proveedor) {
      return NextResponse.json({ ok: false, error: "No existe ese proveedor." }, { status: 404 });
    }

    const fila = await prisma.recetaProveedor.findUnique({
      where: { grupoId_proveedorId: { grupoId, proveedorId } },
      select: { variacionNormalPct: true },
    });
    const papel = await papelDePrueba({ grupoId, localId: ctx.localId, proveedorId, comprobanteId });

    // ── UNA EXPLICACIÓN CONFIRMADA POR TIPO DE PAPEL ────────────────────
    //
    // La factura A y la B del mismo proveedor pueden venir armadas distinto, y
    // la de una no pisa la de la otra (`explicacionPorTipo.js`).
    const explicaciones = await prisma.explicacionPorTipo.findMany({
      where: { grupoId, proveedorId },
      orderBy: { tipoComprobante: "asc" },
      select: { tipoComprobante: true, explicacion: true, version: true, actualizadaEn: true },
    });

    // ── LAS QUE ARMÓ EL SISTEMA, SI HAY ALGUNA ESPERANDO ─────────────────
    //
    // Una por tipo. Viajan con la lectura con la que cerraron, para que la
    // pantalla dibuje "Así lo entendió" con la MISMA `comoLoEntendio` y sin
    // gastar una consulta. Confirmar una es el «Está bien, guardar» de siempre.
    const pendientes = await prisma.recetaPropuestaProveedor.findMany({
      where: { grupoId, proveedorId },
      orderBy: { tipoComprobante: "asc" },
      select: { tipoComprobante: true, respuestas: true, lectura: true, comprobanteId: true, creadaEn: true },
    });
    const idsDeOrigen = pendientes.map((p) => p.comprobanteId).filter((id) => id != null);
    const origenes = new Set(
      idsDeOrigen.length ? (await comprobantesDeLaUbicacion(prisma, ctx, { id: { in: idsDeOrigen } })).id.in : []
    );

    // La explicación es de toda la empresa; la lectura trae los costos de un
    // papel, que son de su ubicación.
    const lecturaDe = new Map();
    for (const p of pendientes) {
      if (p.lectura && origenes.has(p.comprobanteId)) {
        lecturaDe.set(p, await lecturaConSusKilos(prisma, p.lectura, p.comprobanteId));
      }
    }

    return NextResponse.json({
      ok: true,
      proveedor,
      explicaciones: explicaciones.map((e) => ({
        tipoComprobante: e.tipoComprobante,
        rotulo: rotuloDelTipo(e.tipoComprobante),
        explicacion: e.explicacion,
        version: e.version,
        actualizadaEn: e.actualizadaEn,
      })),
      propuestas: pendientes
        .filter((p) => explicacionPropuesta(p.respuestas))
        .map((p) => ({
          tipoComprobante: p.tipoComprobante,
          rotulo: rotuloDelTipo(p.tipoComprobante),
          explicacion: explicacionPropuesta(p.respuestas),
          lectura: lecturaDe.get(p) ?? null,
          comprobanteId: origenes.has(p.comprobanteId) ? p.comprobanteId : null,
          creadaEn: p.creadaEn,
        })),
      // Si el modelo grande está disponible, leer sin explicación no es leer a
      // ciegas: interpreta el papel y propone la explicación. La recepción lo
      // pregunta para no mandar a escribir lo que el sistema hace solo.
      interpretaSinExplicacion: Object.values(armarInterpretes()).some((i) => i.disponible().ok === true),
      // Cuánto se le mueve el precio a este proveedor sin que sea raro. Sin
      // fila cargada, el 10 % que decide el default del modelo.
      variacionNormalPct:
        fila?.variacionNormalPct != null ? Number(fila.variacionNormalPct) : VARIACION_POR_DEFECTO,
      papel: papel
        ? {
            comprobanteId: papel.id,
            pedidoId: papel.pedidoId,
            // De qué tipo es el papel con el que se prueba: la pantalla abre
            // esa explicación.
            tipoComprobante: tipoDePapel(papel.tipo),
            productos: papel._count.lineas,
            fotos: papel.archivos.length,
          }
        : null,
    });
  } catch (err) {
    console.error("Error recetas/explicacion GET:", err);
    return NextResponse.json({ ok: false, error: errorInesperado({
        operacion: "abrir la explicación del papel",
        quedo: "No se tocó nada: esto solo muestra lo que ya estaba guardado.",
      }) }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const ctx = await resolveLocalAndGrupo(req);
    if (ctx.error) return NextResponse.json({ ok: false, error: ctx.error }, { status: ctx.status });
    const { grupoId, session } = ctx;

    const perm = checkPerm(session, "compras.recibir");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const proveedorId = Number(body?.proveedorId);
    const explicacion = String(body?.explicacion ?? "").trim();
    // De qué tipo de papel es esta explicación: la de la A no pisa la de la B
    // (`explicacionPorTipo.js`). Sin tipo, "sin factura".
    const tipoComprobante = tipoDePapel(body?.tipoComprobante);
    if (!Number.isFinite(proveedorId)) {
      return NextResponse.json({ ok: false, error: "Falta el proveedor." }, { status: 400 });
    }

    // ── PROBAR: SE LEE Y SE MUESTRA, NO SE GUARDA NADA ──────────────────
    if (body?.probar === true) {
      if (!explicacion) {
        return NextResponse.json(
          { ok: false, error: "Escribí primero cómo se lee el papel." },
          { status: 400 }
        );
      }
      const papel = await papelDePrueba({
        grupoId,
        localId: ctx.localId,
        proveedorId,
        comprobanteId: Number(body?.comprobanteId),
      });
      const foto = papel?.archivos?.[0];
      if (!foto?.ubicacion) {
        return NextResponse.json(
          {
            ok: false,
            error: "No hay ninguna foto de este proveedor con la que probar.",
            queHacer: "Subí una factura desde la recepción y volvé.",
          },
          { status: 409 }
        );
      }

      // ── UNA PRUEBA POR PAPEL A LA VEZ ──────────────────────────────────
      //
      // El turno se nombra por el papel: tocar «Probar» otra vez mientras
      // lee se engancha a la prueba en curso en vez de lanzar otra, que
      // gastaría otra consulta. Va antes de la cuota: engancharse no gasta.
      //
      // Probar NO escribe nada, así que esto vive en la memoria del proceso
      // y no en la base. Un reinicio la pierde y el GET lo dice con
      // `TEXTO_TURNO.NO_ESTA`: "Tocá «Probar» de nuevo: no se guardó nada".
      const turno = `probar-${grupoId}-${papel.id}`;
      if (mirarTurno(turno).estado === ESTADO_TURNO.LEYENDO) {
        return NextResponse.json({ ok: true, leyendo: true, yaEstabaLeyendo: true, turno, comprobanteId: papel.id });
      }

      const cuota = hayCuota({ usadasHoy: await usadasHoy(), limite: limiteDiario() });
      if (!cuota.puede) {
        return NextResponse.json(
          { ok: false, motivo: MOTIVO_LIMITE, error: TEXTO_LIMITE, cuota },
          { status: 429 }
        );
      }

      // La explicación es la que está EN PANTALLA, sin guardar, que es
      // justamente lo que se prueba.
      const recetaProbada = { interpretada: true, explicacion, tipoComprobante };

      // ── ACÁ ARRANCA LA LECTURA Y ACÁ MISMO SE CONTESTA ──────────────────
      //
      // Lo que sigue NO se espera. Se devuelve un número de turno en lo que
      // tarda una consulta a la base, y la pantalla pregunta por él cada dos
      // segundos. Así ningún proxy puede cortar por tiempo: no hay ningún
      // pedido HTTP largo que cortar.
      //
      // El porqué largo, con los 60 segundos de nginx medidos, está en
      // `lecturasEnCurso.js`.
      arrancarTurno({
        id: turno,
        dueño: session.id,
        trabajo: () => leerElPapel({ papel, receta: recetaProbada, proveedorId, grupoId, localId: ctx.localId }),
      });

      return NextResponse.json({
        ok: true,
        leyendo: true,
        turno,
        comprobanteId: papel.id,
      });
    }

    // ── LA VARIACIÓN NORMAL DEL PROVEEDOR ───────────────────────────────
    //
    // Se guarda con el mismo botón que la explicación, porque es lo mismo:
    // cómo se le compra a este proveedor. Un valor ausente NO la borra —el
    // formulario puede mandar la explicación sola— y uno fuera de rango se
    // rechaza en castellano en vez de guardarse y sorprender después.
    const variacionCruda = body?.variacionNormalPct;
    let variacion;
    if (variacionCruda !== undefined && variacionCruda !== null && variacionCruda !== "") {
      const v = Number(variacionCruda);
      if (!Number.isFinite(v) || v < 0 || v > 100) {
        return NextResponse.json(
          {
            ok: false,
            error: "La variación normal de precios va de 0 a 100 por ciento.",
            queHacer: "La variación normal de precios va de 0 a 100 por ciento.",
          },
          { status: 400 }
        );
      }
      variacion = v;
    }

    // ── CONFIRMAR LA QUE ARMÓ EL SISTEMA, O GUARDAR LA QUE SE ESCRIBIÓ ───
    //
    // Confirmar es el «Está bien, guardar» sobre una propuesta: se guarda la
    // que está en pantalla —la propuesta, o lo que la persona le haya
    // retocado— y la propuesta se borra en la misma transacción: una
    // explicación confirmada y su propuesta pendiente al mismo tiempo serían
    // dos respuestas a la misma pregunta.
    //
    // En los dos casos se escribe SOLO la explicación de ESTE tipo de papel,
    // con su versión que sube en uno o nace en 1. Las de los otros tipos no se
    // tocan (`explicacionPorTipo.js`).
    let pendiente = null;
    if (body?.confirmarPropuesta === true) {
      pendiente = await prisma.recetaPropuestaProveedor.findUnique({
        where: { grupoId_proveedorId_tipoComprobante: { grupoId, proveedorId, tipoComprobante } },
        select: { id: true, respuestas: true },
      });
      if (!pendiente) {
        return NextResponse.json(
          {
            ok: false,
            error: "Esa explicación ya no está para confirmar.",
            queHacer: "Puede que alguien ya la haya guardado. Volvé a abrir la receta y fijate.",
          },
          { status: 409 }
        );
      }
    }
    // ── GUARDAR: SOLO LA EXPLICACIÓN DE ESTE TIPO, Y LA VARIACIÓN ────────
    //
    // No relee ni toca comprobantes: cuenta cuáles se podrían releer y lo
    // devuelve, y quien decide es la pantalla.
    const explicacionAGuardar = explicacion || explicacionPropuesta(pendiente?.respuestas) || "";
    if (!explicacionAGuardar) {
      return NextResponse.json(
        { ok: false, error: "Escribí cómo se lee el papel.", queHacer: "Escribí cómo se lee el papel." },
        { status: 400 }
      );
    }

    const guardada = await prisma.$transaction(async (tx) => {
      const e = await tx.explicacionPorTipo.upsert({
        where: { grupoId_proveedorId_tipoComprobante: { grupoId, proveedorId, tipoComprobante } },
        create: {
          grupoId, proveedorId, tipoComprobante, explicacion: explicacionAGuardar,
          version: 1, actualizadaEn: new Date(), actualizadaPor: session.id,
        },
        update: {
          explicacion: explicacionAGuardar, version: { increment: 1 },
          actualizadaEn: new Date(), actualizadaPor: session.id,
        },
        select: { version: true, actualizadaEn: true },
      });
      const r = await tx.recetaProveedor.upsert({
        where: { grupoId_proveedorId: { grupoId, proveedorId } },
        create: { grupoId, proveedorId, ...(variacion !== undefined ? { variacionNormalPct: variacion } : {}) },
        update: variacion !== undefined ? { variacionNormalPct: variacion } : {},
        select: { variacionNormalPct: true },
      });
      if (pendiente) await tx.recetaPropuestaProveedor.delete({ where: { id: pendiente.id } });
      return { ...e, variacionNormalPct: r.variacionNormalPct };
    });

    // ── LOS PAPELES SIN RECIBIR SE PUEDEN RELEER CON LA RECETA NUEVA ────
    //
    // Cambiar la explicación cambia cómo se entiende el papel, así que un
    // comprobante subido ANTES quedó leído con la vieja. Le pasó al #247: la
    // receta se guardó a las 15:10 y el comprobante seguía con la lectura de
    // antes, con cero renglones.
    //
    // ESTO NO ES UN MECANISMO NUEVO: es `ofrecerRelectura`, que además calcula
    // cuántas entran en la cuota del día. Lo usaba también la receta de
    // impuestos, que se borró con el código de formato (segunda parte de #165).
    // Escribir acá una búsqueda parecida al lado habría sido la regla 1 otra vez.
    // Solo los de esta ubicación: los de otra no los puede leer.
    const comprobantes = await prisma.comprobanteProveedor.findMany({
      where: await comprobantesDeLaUbicacion(prisma, ctx, { proveedorId }),
      select: { id: true, estado: true, confirmadoEn: true, imagenBorradaEn: true },
    });

    let cuota = null;
    try {
      const cadena = armarCadena();
      const modelos = [cadena.titular?.lector?.nombre, cadena.respaldo?.lector?.nombre].filter(Boolean);
      if (modelos.length) {
        const llamadas = await prisma.llamadaLector.findMany({
          where: { creadoEn: { gte: new Date(Date.now() - 48 * 3600 * 1000) } },
          select: { modelo: true, creadoEn: true, ok: true, motivo: true },
        });
        cuota = cuotaDelDia({ llamadas, modelos, huso: process.env.COMPROBANTE_CUOTA_HUSO || undefined });
      }
    } catch (e) {
      console.error("No se pudo calcular la cuota al guardar la explicación:", e?.message);
    }

    return NextResponse.json({
      ok: true,
      guardada: true,
      tipoComprobante,
      version: guardada.version,
      actualizadaEn: guardada.actualizadaEn,
      variacionNormalPct: Number(guardada.variacionNormalPct),
      // El costo en lecturas viaja con la respuesta para que el aviso aparezca
      // ANTES de que apriete, no después.
      relectura: ofrecerRelectura({ comprobantes, cuota }),
      queHacer:
        `Guardada. Desde ahora, los papeles de este proveedor que sean «${rotuloDelTipo(tipoComprobante)}» ` +
        "se leen con esta explicación.",
    });
  } catch (err) {
    console.error("Error recetas/explicacion POST:", err);
    return NextResponse.json({ ok: false, error: errorInesperado({
        operacion: "probar o guardar la explicación",
        quedo: "Si estabas probando, no se guardó nada: la prueba nunca escribe.",
      }) }, { status: 500 });
  }
}


/**
 * LA LECTURA DE VERDAD. Corre APARTE del pedido que la pidió.
 *
 * Todo lo que antes vivía adentro del `POST` está acá igual, con una sola
 * diferencia: lo que antes se devolvía, ahora se devuelve al turno. Quien lo
 * espera es la pantalla, preguntando; nadie tiene un socket abierto mientras
 * tanto.
 *
 * NO ESCRIBE NADA del comprobante ni de la receta, igual que antes. Lo único
 * que escribe es la bitácora de llamadas, que gastó cuota igual que cualquier
 * otra y tiene que quedar registrada.
 */
async function leerElPapel({ papel, receta, proveedorId, grupoId, localId }) {
  const cadena = armarCadena();
  if (!cadena.titular?.ok) {
    return { ok: false, motivo: cadena.titular?.motivo, error: cadena.titular?.queHacer };
  }

  let archivos;
  try {
    archivos = await Promise.all(
      papel.archivos.map(async (a) => ({
        bytes: await readFile(a.ubicacion),
        mime: a.mime,
        orden: a.orden,
        giroGrados: a.giroGrados ?? 0,
      }))
    );
  } catch {
    return {
      ok: false,
      error: "No se pudo abrir la foto del comprobante.",
      queHacer: "Puede que la foto ya se haya borrado: viven siete días.",
    };
  }

  // ── LA PRUEBA MANDA LO MISMO QUE MANDA LA RECEPCIÓN ─────────────────
  //
  // Achicado incluido. Si la prueba mandara la foto entera y la recepción una
  // achicada, probar la explicación no estaría probando lo que después va a
  // pasar: sería una medición de otra cosa, que es peor que no medir.
  let paraLeer = archivos;
  try {
    const { default: sharp } = await import("sharp");
    paraLeer = await achicarTodas(archivos, sharp);
  } catch {
    paraLeer = archivos;
  }
  const ahorro = resumenDelAchicado(paraLeer);
  if (ahorro) {
    console.log(
      `[prueba de receta ${proveedorId}] achicado: ${ahorro.achicadas}/${ahorro.archivos} fotos, ` +
        `${Math.round(ahorro.antes / 1024)} KB → ${Math.round(ahorro.despues / 1024)} KB`
    );
  }

  const proveedor = await prisma.proveedor.findUnique({
    where: { id: proveedorId },
    select: { nombre: true },
  });
  const resultado = await leerConCadena({
    cadena,
    archivos: paraLeer,
    receta,
    proveedorNombre: proveedor?.nombre ?? null,
  });

  // La llamada SÍ se registra: gastó cuota igual que cualquier otra, y el
  // contador existe para que nadie se entere de que no quedan con el camión en
  // la puerta. Lo que no se escribe es el comprobante.
  try {
    const intentos = Array.isArray(resultado.intentos) ? resultado.intentos : [];
    if (intentos.length) {
      // Cada llamada ya dejó su fila al salir: se completa (`guardarEnLaBitacora`).
      // El origen es fijo y no declarado: probar la receta es lo único que esta
      // ruta hace con el lector. Es el que explica las seis llamadas del
      // comprobante 13 que no reescribieron ningún renglón.
      await guardarEnLaBitacora(prisma, intentos, { origen: ORIGEN_DE_LECTURA.PRUEBA_DE_RECETA, comprobanteId: papel.id });
    }
  } catch (e) {
    console.error("No se pudo registrar la llamada de la prueba:", e?.message);
  }

  if (!resultado.ok) {
    return {
      ok: false,
      motivo: resultado.motivo,
      error: queHacerLectura(resultado.motivo),
      detalle: (resultado.intentos || []).find((i) => !i.ok)?.detalle ?? null,
    };
  }

  // ── QUÉ PRODUCTO ES CADA RENGLÓN, SI SE PUEDE SABER YA ────────────────
  //
  // Solo por ALIAS: el código del proveedor o un nombre que alguien ya asoció
  // antes. Son los dos orígenes que el ERP ya considera automáticos
  // —`esAutomatico`— porque no requieren que nadie confirme nada.
  //
  // Para qué: para poder decir "el kilo" o "cada una" en vez de deducirlo del
  // peso impreso, que es justamente lo que no se puede hacer. Sin producto, el
  // renglón se muestra con su subtotal y sin unidad, que es la verdad.
  //
  // Si esto falla, la prueba sigue: la unidad es un rótulo, no el resultado.
  let productosPorIndice = null;
  try {
    const contexto = await cargarContexto(prisma, { grupoId, localId, proveedorId });
    productosPorIndice = new Map();
    (resultado.lectura?.lineas ?? []).forEach((l, i) => {
      const busqueda = buscarProductoDeLaLinea({
        linea: { codigoProveedor: l.codigoProveedor, descripcion: l.descripcion },
        contexto,
      });
      const baseId = busqueda?.vinculoAutomatico?.productoBaseId ?? null;
      if (baseId != null && esAutomatico(busqueda?.origen)) {
        const producto = contexto.datosPorBase.get(baseId);
        if (producto) productosPorIndice.set(i, producto);
      }
    });
  } catch (e) {
    console.error("No se pudo asociar los renglones a productos:", e?.message);
    productosPorIndice = null;
  }

  const lectura = conLosKilosMarcados(resultado.lectura, (_, i) => productosPorIndice?.get(i) ?? null);
  return {
    ok: true,
    probado: true,
    comprobanteId: papel.id,
    resultado: comoLoEntendio({
      lectura,
      receta,
      productos: productosPorIndice,
    }),
    // La lectura cruda y la receta viajan para que la pantalla pueda rehacer
    // los dos controles con `comoLoEntendio` —la MISMA función— cuando alguien
    // corrige un número. Reconstruirlos del resultado ya armado sería un
    // segundo criterio esperando el día en que uno de los dos cambie.
    lectura,
    receta,
    // Y la unidad de cada renglón, para que esa segunda pasada no la pierda.
    // Viaja SOLO `unidad_medida`: el costo del producto no tiene nada que hacer
    // en la pantalla donde se prueba cómo se lee un papel.
    productos: (resultado.lectura?.lineas ?? []).map((_, i) => {
      const p = productosPorIndice?.get(i);
      return p ? { unidad_medida: p.unidad_medida } : null;
    }),
  };
}
