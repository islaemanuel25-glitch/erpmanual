// POST /api/proveedores/listas/desde-datos   { proveedorId, fecha, renglones }
//
// UNA LISTA DE PRECIOS YA LEÍDA, sin archivo. La manda la herramienta MCP
// `procesar_lista_precios`: la IA del cliente leyó el papel y entrega los
// renglones —código del proveedor, código de barras, descripción, unidades por
// bulto o presentación, precio—. El ERP NO lee nada ni llama a ninguna IA: los
// renglones se convierten en las filas del lector genérico (`listaDelChat.js`)
// y siguen por `procesarListaLeida`, el mismo procesamiento que una lista
// subida en "Importar lista": el motor único de macheo, la regla de la escala,
// la configuración del proveedor y una importación CONCILIADA. Nada de costos.
//
// Igual que `importar`: mismo permiso, mismo proveedor visible y editable,
// misma ubicación. Las diferencias son tres y salen de que no hay archivo:
//
//   · la identidad es el contenido (`hashDeLaListaDelChat`), y la misma lista
//     mandada de nuevo con una importación abierta NO es un error: se devuelve
//     la abierta (`reusada`), que es la que la herramienta vuelve a mostrar
//     con los vínculos que se hayan resuelto en el medio;
//   · la columna de precio no se elige: la IA leyó UN precio por renglón;
//   · los renglones que nombran un surtido del proveedor no se concilian
//     (`separarSurtidos`): vuelven aparte, sin atarse a ninguna variedad.

import { NextResponse } from "next/server";

import prisma from "@/lib/prisma";
import { resolveScope } from "@/lib/grupos";
import { requirePerm } from "@/lib/authorize";
import { proveedorVisibleWhere, proveedorEditableWhere } from "@/lib/visibilidad";
import { PARSER_LISTA, resolverParserPorId } from "@/lib/proveedores/listas/registro";
import { LIMITES } from "@/lib/proveedores/listas/persistencia";
import { importacionAbiertaDelArchivo, procesarListaLeida } from "@/lib/proveedores/listas/procesarListaLeida";
import {
  hashDeLaListaDelChat,
  leerListaDelChat,
  nombreDeLaListaDelChat,
  separarSurtidos,
} from "@/lib/proveedores/listas/listaDelChat";

const no = (status, error, extra = {}) => NextResponse.json({ ok: false, error, ...extra }, { status });

export async function POST(req) {
  try {
    const acceso = requirePerm(req, "proveedores.listas");
    if (!acceso.ok) return no(acceso.status, acceso.error);

    const scope = await resolveScope(req);
    if (scope.error) return no(scope.status, scope.error, { needsContexto: scope.needsContexto });
    const { session, grupoId, localId } = scope;

    const body = await req.json().catch(() => ({}));
    const proveedorId = Number(body?.proveedorId);
    if (!Number.isInteger(proveedorId) || proveedorId <= 0) return no(400, "Falta el proveedor.");
    const fecha = String(body?.fecha ?? "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return no(400, "Falta la fecha de la lista (AAAA-MM-DD).");
    const renglones = Array.isArray(body?.renglones) ? body.renglones : [];
    if (renglones.length === 0) return no(400, "La lista no trae renglones.");
    if (renglones.length > LIMITES.filasMax) return no(400, `La lista supera el límite de ${LIMITES.filasMax} renglones.`);

    // El proveedor, con la regla canónica de `importar`: visible y editable
    // desde esta ubicación.
    const proveedor = await prisma.proveedor.findFirst({
      where: {
        id: proveedorId,
        ...proveedorVisibleWhere(localId, grupoId),
        AND: [proveedorEditableWhere(localId, acceso.session.esAdmin)],
      },
      select: {
        id: true, nombre: true, parserListaId: true, activo: true,
        listaAumentoEsperadoMinPct: true, listaAumentoEsperadoMaxPct: true,
        listaRecargoPct: true, listaImpuestoAdicionalPct: true, listaImpuestosDefinidos: true,
      },
    });
    if (!proveedor) return no(404, "Proveedor no encontrado en tu alcance.");

    // La lectura la hizo la IA, no un lector de formato: la configuración es la
    // del lector genérico, que no supone columnas propias de un proveedor.
    const reg = resolverParserPorId(PARSER_LISTA.GENERICO);

    const surtidosDelProveedor = await prisma.codigoProveedorSurtido.findMany({
      where: { grupoId, proveedorId },
      select: { id: true, codigoInterno: true, descripcionNormalizada: true, candidatos: true },
    });
    const { paraConciliar, surtidos } = separarSurtidos(renglones, surtidosDelProveedor);
    const lectura = leerListaDelChat(paraConciliar);
    const filas = [...lectura.renglonDeLaFila].map(([filaExcel, renglon]) => ({ filaExcel, renglon }));
    const delChat = { filas, descartadas: lectura.descartadas, surtidos };

    const archivoHash = hashDeLaListaDelChat({ fecha, renglones });
    const previa = await importacionAbiertaDelArchivo(prisma, { grupoId, proveedorId, archivoHash });
    if (previa) {
      return NextResponse.json({ ok: true, reusada: true, importacionId: previa.id, estado: previa.estado, proveedor: { id: proveedor.id, nombre: proveedor.nombre }, ...delChat });
    }

    if (lectura.filas.length === 0) {
      return no(422, "De los renglones no salió ningún producto: les falta la descripción, el código o el precio.", delChat);
    }

    const archivoNombre = nombreDeLaListaDelChat(fecha);
    const { status, cuerpo } = await procesarListaLeida({
      grupoId,
      localId,
      usuarioId: session.id,
      proveedor,
      reg,
      salidaParser: { productos: lectura.filas, categorias: [], advertencias: [], errores: [] },
      generico: null,
      pedido: {},
      archivo: { nombre: archivoNombre, tamano: Buffer.byteLength(JSON.stringify(renglones)), hash: archivoHash },
    });
    return NextResponse.json(cuerpo.ok ? { ...cuerpo, reusada: false, ...delChat } : cuerpo, { status });
  } catch (error) {
    console.error("Error procesando una lista leída por el chat:", error);
    return no(500, "No se pudo procesar la lista. No se guardó nada: probá de nuevo.");
  }
}
