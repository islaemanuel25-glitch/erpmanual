// app/api/proveedores/codigos-vinculos/corregir/route.js
//
// POST: corrige los códigos del proveedor que aprendió el motor de macheo —
// agregar, quitar (se da de baja), reemplazar, y las variedades de un surtido—,
// una o varias operaciones por llamada, en una transacción.
//
// Sin `aplicar` solo previsualiza: no escribe nada y devuelve la huella del
// estado que se mostró. Con `aplicar` y esa huella (`esperado`), escribe solo si
// el estado sigue siendo exactamente ése. Lo usa `corregir_codigo_proveedor`
// del MCP (2026-12-07); las reglas están en
// `lib/proveedores/identidad/correccionDeCodigos.js`.
//
// Permiso: editar productos, el mismo de crear, editar y dar de baja un código
// desde Productos (`/api/productos/codigos-proveedor/*`).
import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { resolverProveedor } from "@/lib/productos/catalogoDelProveedor";
import { CAUSA_DEL_RECHAZO, MAX_OPERACIONES_CORRECCION, OPCIONES_TX_CORRECCION, corregirCodigos } from "@/lib/proveedores/identidad/correccionDeCodigosServer";
import { esTransaccionSinEmpezar, esTransaccionVencida, msQuePasaron } from "@/lib/diagnostico/transaccionVencida";

/** Cuántas operaciones entran en una llamada: la misma constante que el esquema del MCP. */
const MAX_OPERACIONES = MAX_OPERACIONES_CORRECCION;

export async function POST(req) {
  // Para el mensaje si la transacción vence: cuántas eran y cuánto tardó.
  let cuantas = null;
  let inicio = null;
  try {
    const session = getUsuarioSession(req);
    if (!session) return NextResponse.json({ ok: false, error: "No autenticado" }, { status: 401 });

    const perm = checkPerm(session, "productos.editar");
    if (!perm.ok) return NextResponse.json({ ok: false, causa: CAUSA_DEL_RECHAZO.PERMISO, error: `${perm.error} No se cambió nada.` }, { status: perm.status });

    const body = await req.json().catch(() => ({}));
    const scope = await resolveScope(req, { explicitLocalId: Number(body?.localId || 0) || null });
    if (scope.error) {
      return NextResponse.json({ ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) }, { status: scope.status });
    }
    const { grupoId, localId } = scope;

    const operaciones = Array.isArray(body?.operaciones) ? body.operaciones : [];
    if (!operaciones.length || operaciones.length > MAX_OPERACIONES) {
      return NextResponse.json({ ok: false, error: `Mandá entre 1 y ${MAX_OPERACIONES} operaciones.` }, { status: 400 });
    }

    const r = await resolverProveedor(prisma, { grupoId, proveedorId: Number(body?.proveedorId || 0) || null, nombre: body?.proveedor ?? null });
    if (!r.proveedor) {
      return NextResponse.json({ ok: false, error: r.error, ...(r.candidatos ? { candidatos: r.candidatos } : {}) }, { status: r.status });
    }

    const aplicar = body?.aplicar === true;
    cuantas = operaciones.length;
    inicio = Date.now();
    const out = await corregirCodigos(prisma, {
      grupoId,
      localId,
      proveedor: r.proveedor,
      usuarioId: session.id,
      operaciones,
      aplicar,
      esperado: aplicar ? String(body?.esperado ?? "") : null,
    });
    const { plan, status, ...resto } = out;
    return NextResponse.json(
      {
        ...resto,
        proveedor: r.proveedor,
        bloqueadas: plan.bloqueadas,
        // Un 409 (el estado cambió) no se puede aplicar aunque el plan nuevo no tenga bloqueos.
        sePuede: status === 200 && plan.bloqueadas === 0 && plan.cambia,
        ...(aplicar ? {} : { huella: plan.huella }),
      },
      { status }
    );
  } catch (err) {
    // A la consola escuchada: queda en el registro de errores, con la empresa
    // que eligió la llamada del MCP (`empresaDeLaLlamada`).
    console.error("proveedores/codigos-vinculos/corregir", err);
    return NextResponse.json(respuestaDelError(err, { cuantas, ms: inicio ? Date.now() - inicio : null }), { status: 503 });
  }
}

/**
 * EL ERROR, DICHO POR LO QUE ES (2026-12-09). Antes los tres casos decían
 * "probá de nuevo en un momento", y para una transacción vencida eso es
 * mandar a fallar igual: con las mismas operaciones tarda lo mismo.
 */
function respuestaDelError(err, { cuantas, ms }) {
  if (esTransaccionVencida(err)) {
    const tardo = msQuePasaron(err) ?? ms;
    const segundos = (x) => `${(x / 1000).toFixed(1).replace(".", ",")} s`;
    return {
      ok: false,
      causa: CAUSA_DEL_RECHAZO.TIEMPO,
      error:
        `No se cambió nada: las ${cuantas ?? "?"} operaciones tardaron ${tardo != null ? segundos(tardo) : "más que el tope"} y la base cortó la transacción a los ${segundos(OPCIONES_TX_CORRECCION.timeout)}, así que se deshizo entera. ` +
        "Mandarlas de nuevo iguales va a tardar lo mismo: es una falla del ERP y quedó registrada en los errores del sistema.",
    };
  }
  if (esTransaccionSinEmpezar(err)) {
    return {
      ok: false,
      causa: CAUSA_DEL_RECHAZO.BASE,
      error: `No se cambió nada: la base estaba ocupada y la corrección no llegó a empezar en ${OPCIONES_TX_CORRECCION.maxWait / 1000} s. Volver a mandarla en un momento puede andar.`,
    };
  }
  return {
    ok: false,
    causa: CAUSA_DEL_RECHAZO.BASE,
    error: "No se cambió nada: falló la escritura en la base y la corrección se deshizo entera. Quedó registrado en los errores del sistema; si fue un corte momentáneo de la base, volver a mandarla puede andar.",
  };
}
