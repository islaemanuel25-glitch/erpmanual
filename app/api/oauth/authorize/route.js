// app/api/oauth/authorize/route.js
//
// EL PASO DE AUTORIZACIÓN DEL OAUTH DEL MCP.
//
// GET: llega desde el chat. Valida el pedido y, según haya o no sesión del ERP
// en el navegador, manda al login de siempre (que vuelve acá) o a la pantalla
// de consentimiento. No devuelve ningún dato del ERP.
//
// POST: lo llama la pantalla de consentimiento, con la sesión del navegador.
// Vuelve a validar TODO —la pantalla no es de fiar— y, si el usuario autorizó,
// crea el código de un solo uso y devuelve a dónde ir. Solo acepta JSON: un
// formulario de otra página no puede mandar JSON sin la consulta previa de
// CORS, y la cookie de sesión es `SameSite=Lax`, que no viaja en un POST de otro
// sitio. Las dos cosas juntas cierran el paso a un CSRF.
//
// La sesión es la de la CUENTA, la del login. El operador por PIN no cuenta:
// el token es del usuario, con sus permisos.

import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { mcpHabilitado } from "@/lib/mcp/config";
import { alcanceOtorgado, opcionesDeAlcance } from "@/lib/mcp/oauth";
import { usuarioPuedeEscribir } from "@/lib/mcp/herramientasEscritura";
import { crearCodigo, leerUsuario } from "@/lib/mcp/oauthServidor";
import { aQuery, parametrosDeAutorizacion, urlDeVuelta, validarPedidoDeAutorizacion } from "@/lib/mcp/autorizacion";
import { noEncontrado } from "@/lib/mcp/http";

export const dynamic = "force-dynamic";

const SIN_CACHE = { "Cache-Control": "no-store" };

/** Un error que no se puede devolver al cliente: se le muestra al usuario. */
function errorSinRedirigir(descripcion) {
  return new NextResponse(`No se puede conectar: ${descripcion}`, {
    status: 400,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...SIN_CACHE },
  });
}

export async function GET(req) {
  if (!mcpHabilitado()) return noEncontrado();
  try {
    const url = new URL(req.url);
    const p = parametrosDeAutorizacion(url.searchParams);
    const v = await validarPedidoDeAutorizacion(prisma, p);
    if (!v.ok) return v.redirigible ? NextResponse.redirect(v.url, { status: 302, headers: SIN_CACHE }) : errorSinRedirigir(v.descripcion);

    // Relativa al host del pedido: detrás del proxy de producción, `req.url`
    // puede traer el host interno, y una dirección absoluta lo filtraría.
    const destino = getUsuarioSession(req)
      ? `/oauth/autorizar?${aQuery(p)}`
      : `/login?volver=${encodeURIComponent(`/api/oauth/authorize?${aQuery(p)}`)}`;
    return new NextResponse(null, { status: 302, headers: { Location: destino, ...SIN_CACHE } });
  } catch (e) {
    console.error("[oauth] authorize GET falló:", e);
    return errorSinRedirigir("el servidor falló al validar el pedido. Probá de nuevo.");
  }
}

export async function POST(req) {
  if (!mcpHabilitado()) return noEncontrado();
  try {
    if (!(req.headers.get("content-type") || "").includes("application/json")) {
      return NextResponse.json({ ok: false, error: "El pedido tiene que ser JSON." }, { status: 415, headers: SIN_CACHE });
    }
    const session = getUsuarioSession(req);
    if (!session?.id) {
      return NextResponse.json({ ok: false, error: "Iniciá sesión en el ERP para autorizar." }, { status: 401, headers: SIN_CACHE });
    }

    const cuerpo = await req.json().catch(() => ({}));
    const p = parametrosDeAutorizacion(cuerpo);
    const v = await validarPedidoDeAutorizacion(prisma, p);
    if (!v.ok) {
      return NextResponse.json(
        { ok: false, error: v.descripcion, ...(v.redirigible ? { redirigir: v.url } : {}) },
        { status: 400, headers: SIN_CACHE }
      );
    }

    // ── EL ALCANCE LO ELIGE EL USUARIO, NO EL CHAT (2026-12-04) ────────────
    //
    // Lo que el chat pidió se valida —un nombre que no existe sigue siendo
    // `invalid_scope`— pero no decide nada: la pantalla ofrece "Solo
    // consultar" siempre, y "Consultar y editar" a quien tiene algún permiso de
    // escritura del MCP (`usuarioPuedeEscribir`), ya marcada.
    const usuario = await leerUsuario(prisma, session.id);
    const puedeEscribir = usuarioPuedeEscribir(usuario);

    const decision = cuerpo?.decision;
    if (decision === "consultar") {
      const { opciones, marcada } = opcionesDeAlcance({ puedeEscribir });
      return NextResponse.json(
        {
          ok: true,
          cliente: v.cliente.nombre,
          usuario: usuario?.nombre ?? usuario?.email ?? null,
          opciones,
          marcada,
        },
        { headers: SIN_CACHE }
      );
    }
    if (decision === "rechazar") {
      const redirigir = urlDeVuelta(p.redirect_uri, { error: "access_denied", error_description: "El usuario no autorizó." }, p.state);
      return NextResponse.json({ ok: true, redirigir }, { headers: SIN_CACHE });
    }
    if (decision !== "autorizar") {
      return NextResponse.json({ ok: false, error: "Decisión desconocida." }, { status: 400, headers: SIN_CACHE });
    }

    const codigo = await crearCodigo(prisma, {
      cliente: v.cliente,
      usuarioId: session.id,
      redirectUri: p.redirect_uri,
      desafio: p.code_challenge,
      recurso: v.recurso,
      // Lo que eligió el usuario, si puede tenerlo; si no, lectura.
      alcance: alcanceOtorgado({ eleccion: cuerpo?.alcance, puedeEscribir }),
    });
    return NextResponse.json({ ok: true, redirigir: urlDeVuelta(p.redirect_uri, { code: codigo }, p.state) }, { headers: SIN_CACHE });
  } catch (e) {
    console.error("[oauth] authorize POST falló:", e);
    return NextResponse.json({ ok: false, error: "No se pudo completar la autorización. Probá de nuevo." }, { status: 500, headers: SIN_CACHE });
  }
}
