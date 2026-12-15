import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { resolveScope, getLocalesDeGrupo } from "@/lib/grupos";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import {
  bloquearCodigosDelGrupo,
  normalizarCodigosBarra,
  validarUnicidadCodigos,
} from "@/lib/productos/validarCodigosBarra";
import { getDepositoIdDeGrupo } from "@/lib/visibilidad";
import { esModalidadServicio, validarRecargoServicioPct } from "@/lib/pos-ventas/servicios";
import { declararOrigenDeCosto, ORIGEN_COSTO } from "@/lib/precios/origenDeCosto";
import { declararOrigenDeStock, ORIGEN_STOCK } from "@/lib/stock/libro/libroStock";
import { TEXTO_CAMBIO_DE_ESCALA, interpretarSueltosPorUnidad } from "@/lib/productos/cambioDeEscala";
import { splitUiToDb } from "@/lib/mappers/producto";
import { piezaFijaFueraDeKilo, TEXTO_PIEZA_FIJA_FUERA_DE_KILO } from "@/lib/conversiones/stock";
import { motivoDeAltaSinGanancia } from "@/lib/precios/reglaPropuesta";
import {
  configuracionDeLaFicha,
  modoPedidoValido,
  textoDeLosErrores,
  validarConfiguracionOperativa,
} from "@/lib/productos/configuracionOperativa";

export async function POST(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "productos.crear");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const url = new URL(req.url);
    // Scope estricto por local. No-admin: SIEMPRE su local; localId ajeno por query
    // → 403 (no crea en local ajeno). Admin: local explícito o contexto activo.
    const qLocal = Number(url.searchParams.get("localId") || 0) || null;
    const scope = await resolveScope(req, { explicitLocalId: qLocal });
    if (scope.error) {
      return NextResponse.json(
        { ok: false, error: scope.error, ...(scope.needsContexto ? { needsContexto: true } : {}) },
        { status: scope.status }
      );
    }
    const localId = scope.localId;
    const grupoId = scope.grupoId;
    const body = await req.json();

    // Guard combos: el alta normal de productos NO crea combos. Un combo es un
    // ProductoBase(es_combo) exclusivo de un local, sin StockLocal, y se crea por
    // /api/combos/crear (lib/combos). Evita crear un "combo" con StockLocal aquí.
    if (Boolean(body.es_combo)) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Los combos se crean desde el módulo de combos (/api/combos/crear), no desde el alta de productos.",
        },
        { status: 400 }
      );
    }

    const num = (v) =>
      v === "" || v === null || v === undefined || Number.isNaN(Number(v))
        ? null
        : Number(v);

    // 2) Validar proveedores no repetidos
    const provIds = [num(body.proveedor_id), num(body.proveedor2_id), num(body.proveedor3_id)]
      .filter((v) => v !== null && v !== 0);
    const provSet = new Set(provIds);
    if (provSet.size !== provIds.length) {
      return NextResponse.json(
        { ok: false, error: "Los proveedores no pueden repetirse" },
        { status: 400 }
      );
    }

    // 3) Ver si el creador es depósito
    const creador = await prisma.local.findUnique({
      where: { id: localId },
      select: { es_deposito: true },
    });

    // 3.bis) Normalizar y validar códigos de barra (principal + secundario)
    const norm = normalizarCodigosBarra({
      codigoBarra: body.codigo_barra,
      codigoBarraSecundario: body.codigo_barra_secundario,
    });
    if (!norm.ok) {
      return NextResponse.json({ ok: false, error: norm.error }, { status: 400 });
    }

    // LA UNICIDAD SE VALIDA ADENTRO DE LA TRANSACCIÓN, más abajo, detrás del
    // bloqueo por grupo. Acá arriba corría suelta: entre preguntar y escribir
    // había una ventana por la que dos altas simultáneas del mismo código
    // pasaban las dos. El índice de la base tapaba una parte —y devolvía un
    // P2002 crudo con 500—, pero las reglas que cruzan creadores o tablas no las
    // mira ningún índice.
    const depositoLocalId = await getDepositoIdDeGrupo(grupoId, prisma);

    // Tercer nivel de empaque: un producto nuevo no tiene stock que
    // reinterpretar, así que los sueltos por unidad se guardan como un campo más
    // (con las mismas validaciones que la edición).
    const sueltos = interpretarSueltosPorUnidad(body.sueltos_por_unidad);
    if (sueltos.ok === false) {
      return NextResponse.json({ ok: false, error: sueltos.error, campo: "sueltos_por_unidad" }, { status: 400 });
    }
    const sueltosPorUnidad = sueltos.ok ? sueltos.valor : null;
    if (sueltosPorUnidad !== null && body.unidad_medida === "kg") {
      return NextResponse.json({ ok: false, error: TEXTO_CAMBIO_DE_ESCALA.KG, campo: "sueltos_por_unidad" }, { status: 400 });
    }
    if (sueltosPorUnidad !== null && Boolean(body.es_combo)) {
      return NextResponse.json({ ok: false, error: TEXTO_CAMBIO_DE_ESCALA.COMBO, campo: "sueltos_por_unidad" }, { status: 400 });
    }
    const { localData: localDeLaFicha } = splitUiToDb(body);
    const precioSuelto = localDeLaFicha.precio_venta_suelto ?? null;
    if (precioSuelto !== null && !(Number.isFinite(precioSuelto) && precioSuelto > 0)) {
      return NextResponse.json({ ok: false, error: "El precio del suelto tiene que ser mayor que cero, o quedar vacío.", campo: "precio_venta_suelto" }, { status: 400 });
    }

    // 4) Armar baseData
    const baseData = {
      grupoId,
      creadoEnLocalId: localId,
      nombre: body.nombre,
      descripcion: body.descripcion || null,
      sku: body.sku || null,
      codigo_barra: norm.principal,
      codigo_barra_secundario: norm.secundario,

      categoria_id: num(body.categoria_id),
      proveedor_id: num(body.proveedor_id),
      proveedor2_id: num(body.proveedor2_id),
      proveedor3_id: num(body.proveedor3_id),
      area_fisica_id: num(body.area_fisica_id),

      unidad_medida: body.unidad_medida,
      factor_pack: num(body.factor_pack),
      modo_pedido: modoPedidoValido(
        body.modo_pedido,
        body.unidad_medida,
        num(body.factor_pack)
      ),

      peso_kg: num(body.peso_kg),
      volumen_ml: num(body.volumen_ml),

      precio_costo: Number(body.precio_costo),
      precio_venta: Number(body.precio_venta),
      margen: num(body.margen),

      precio_sugerido: num(body.precio_sugerido),
      iva_porcentaje: num(body.iva_porcentaje),

      fecha_vencimiento: body.fecha_vencimiento
        ? new Date(body.fecha_vencimiento)
        : null,

      redondeo_100: Boolean(body.redondeo_100),
      activo: Boolean(body.activo),
      imagen_url: body.imagen_url || null,
      es_combo: Boolean(body.es_combo),

      // Servicios de importe variable (modalidad propia). El % de recargo default se
      // valida server-side; solo se persiste si el producto es servicio.
      modalidad: esModalidadServicio(body.modalidad) ? "IMPORTE_VARIABLE" : "NORMAL",
      recargoServicioDefaultPct: esModalidadServicio(body.modalidad)
        ? (validarRecargoServicioPct(body.recargoServicioDefaultPct).valido
            ? validarRecargoServicioPct(body.recargoServicioDefaultPct).pct
            : 0)
        : null,

      // Fiambre fields
      modoCompraProveedor: body.modoCompraProveedor || "BULTO",
      pesoReferenciaKg: num(body.pesoReferenciaKg),
      pesoEsFijo: Boolean(body.pesoEsFijo ?? false),
      modoVentaDeposito: body.modoVentaDeposito || "PESO",
      pesoPromedioKg: num(body.pesoPromedioKg),
      actualizaPromedioPorRecepcion: body.actualizaPromedioPorRecepcion !== false,
    };
    // La venta por pieza del depósito solo vale en un producto por kilo: puesta
    // en uno por unidad, el depósito lo vende de a pedacito (Mogul Gusanitos
    // Extreme, 2026-11-16). Ver `piezaFijaFueraDeKilo`.
    if (piezaFijaFueraDeKilo(baseData)) {
      return NextResponse.json({ ok: false, error: TEXTO_PIEZA_FIJA_FUERA_DE_KILO, campo: "modoVentaDeposito" }, { status: 400 });
    }
    // ── NINGÚN ALTA SE GUARDA SIN GANANCIA (Emanuel, 2026-11-18) ──────────
    //
    // Ni sin regla ni con la venta en o debajo del costo. Es la ruta de las
    // tres altas —la común, desde la lista y desde el papel—, así que ninguna
    // la saltea. El formulario hace la misma pregunta antes de mandar.
    const sinGanancia = motivoDeAltaSinGanancia({
      precioCosto: baseData.precio_costo,
      precioVenta: baseData.precio_venta,
      margen: baseData.margen,
      modalidad: baseData.modalidad,
    });
    if (sinGanancia) {
      return NextResponse.json({ ok: false, error: sinGanancia.error, campo: sinGanancia.campo }, { status: 400 });
    }
    // Solo si hay algo que guardar: un alta sin el dato escribe exactamente lo
    // de siempre.
    if (sueltosPorUnidad !== null) baseData.sueltos_por_unidad = sueltosPorUnidad;
    const { baseData: nombresDeLaFicha } = splitUiToDb(body);
    if (nombresDeLaFicha.nombre_unidad) baseData.nombre_unidad = nombresDeLaFicha.nombre_unidad;
    if (nombresDeLaFicha.nombre_bulto) baseData.nombre_bulto = nombresDeLaFicha.nombre_bulto;

    // modo_envio default
    if (body.modo_envio) {
      baseData.modo_envio = body.modo_envio;
    } else if (body.unidad_medida === "cajon") {
      baseData.modo_envio = "SOLO_BULTO";
    } else {
      baseData.modo_envio = "MIXTO";
    }

    // modo_stock default
    if (body.modo_stock) {
      baseData.modo_stock = body.modo_stock;
    } else {
      baseData.modo_stock = "BULTO";
    }

    // ── LA CONFIGURACIÓN OPERATIVA, CON LA ÚNICA FUNCIÓN DE REGLAS ────────
    //
    // (2026-12-15) La Mozzarella Paladini se creó por kilo con compra por
    // bulto y la recepción no le aceptó los 14,13 kg del papel. Toda alta pasa
    // por `validarConfiguracionOperativa`, la misma que usan la edición, el
    // MCP y el chequeo de salud. Un servicio no tiene circuito de stock.
    if (baseData.modalidad !== "IMPORTE_VARIABLE") {
      const reglas = validarConfiguracionOperativa(configuracionDeLaFicha(baseData));
      if (!reglas.ok) {
        return NextResponse.json(
          { ok: false, error: textoDeLosErrores(reglas.errores), campo: reglas.errores[0].campos.at(-1), reglas: reglas.errores },
          { status: 400 }
        );
      }
    }

    // 4) Transacción: crear base + (productoLocal/stock) según caso
    const result = await prisma.$transaction(async (tx) => {
      // Metadata para el Libro de Costos: no cambia qué costo se escribe.
      await declararOrigenDeCosto(tx, { origen: ORIGEN_COSTO.ALTA_PRODUCTO });
      await declararOrigenDeStock(tx, { origen: ORIGEN_STOCK.ALTA_PRODUCTO });

      // El bloqueo va PRIMERO: preguntar por el código después de escribir ya
      // sería tarde, y preguntar sin bloquear deja pasar la segunda alta.
      await bloquearCodigosDelGrupo(tx, grupoId);

      const vUnic = await validarUnicidadCodigos({
        prisma: tx,
        grupoId,
        // El ámbito lo decide el DUEÑO del producto —el local que va a quedar
        // escrito en `creadoEnLocalId`—, no desde dónde se opera. Es lo que
        // decide en qué cajas se va a poder escanear.
        ambitoLocalId: localId,
        depositoLocalId,
        baseIdExcluir: null,
        principal: norm.principal,
        secundario: norm.secundario,
      });
      if (!vUnic.ok) {
        const e = new Error(vUnic.error);
        e.esCodigoEnUso = true;
        throw e;
      }

      // 4.1) Crear ProductoBase (con fallback si faltan columnas)
      let base;
      try {
        base = await tx.productoBase.create({ data: baseData });
      } catch (e) {
        if (
          e.message?.includes("modo_envio") ||
          e.message?.includes("modo_stock") ||
          e.message?.includes("modoCompraProveedor") ||
          e.message?.includes("pesoReferenciaKg") ||
          e.message?.includes("pesoEsFijo") ||
          e.message?.includes("modoVentaDeposito") ||
          e.message?.includes("pesoPromedioKg") ||
          e.message?.includes("actualizaPromedioPorRecepcion") ||
          e.message?.includes("codigo_barra_secundario") ||
          e.message?.includes("modalidad") ||
          e.message?.includes("recargoServicioDefaultPct")
        ) {
          const fallback = { ...baseData };
          delete fallback.modalidad;
          delete fallback.recargoServicioDefaultPct;
          delete fallback.modo_envio;
          delete fallback.modo_stock;
          delete fallback.modoCompraProveedor;
          delete fallback.pesoReferenciaKg;
          delete fallback.pesoEsFijo;
          delete fallback.modoVentaDeposito;
          delete fallback.pesoPromedioKg;
          delete fallback.actualizaPromedioPorRecepcion;
          delete fallback.codigo_barra_secundario;
          base = await tx.productoBase.create({ data: fallback });
        } else {
          throw e;
        }
      }

      // --------------------------------------------------------
      // CASO DEPÓSITO → replicar a todos los locales del grupo
      // --------------------------------------------------------
      if (creador?.es_deposito) {
        const localesGrupo = await getLocalesDeGrupo(grupoId);
        // getLocalesDeGrupo EXCLUYE depósitos → incluir SIEMPRE el propio
        // depósito (localId) además de los locales satélites, para que la base
        // nazca con su ProductoLocal+StockLocal de depósito (antes se creaba
        // recién en el GET de stock). Sin satélites igual se crea el del depósito.
        const localIds = [localId, ...localesGrupo.map((l) => l.id)];

        // A) Crear ProductoLocal para depósito + locales (idempotente)
        await tx.productoLocal.createMany({
          data: localIds.map((id) => ({
            localId: id,
            baseId: base.id,
            precio_costo: base.precio_costo,
            precio_venta: base.precio_venta,
            margen: base.margen,
            activo: base.activo,
            // Un producto nuevo NACE revisado: el precio que se acaba de cargar
            // es, por definición, el precio que alguien decidió hoy. Dejarlo en
            // null lo mandaría al control "Precios +30 días" desde el minuto
            // cero, y ese control existe para señalar lo que quedó viejo.
            precioRevisadoAt: new Date(),
            // El precio del suelto es de la ubicación que carga la ficha.
            ...(precioSuelto !== null && id === localId ? { precio_venta_suelto: precioSuelto } : {}),
          })),
          skipDuplicates: true,
        });

        // B) Buscar los ProductoLocal (para tener ids) y crear stock (idempotente)
        const pls = await tx.productoLocal.findMany({
          where: {
            baseId: base.id,
            localId: { in: localIds },
          },
          select: { id: true, localId: true },
        });

        await tx.stockLocal.createMany({
          data: pls.map((pl) => ({
            localId: pl.localId,
            productoId: pl.id,
            cantidad: "0", // Decimal safe
            stockMin: null,
            stockMax: null,
          })),
          skipDuplicates: true,
        });

        // replicatedTo = locales satélites alcanzados (el depósito es el origen)
        return { base, replicatedTo: localesGrupo.length };
      }

      // --------------------------------------------------------
      // CASO LOCAL → crear solo en ese local
      // --------------------------------------------------------
      // ProductoLocal (idempotente por si reintenta)
      await tx.productoLocal.createMany({
        data: [
          {
            localId,
            baseId: base.id,
            precio_costo: base.precio_costo,
            precio_venta: base.precio_venta,
            margen: base.margen,
            activo: base.activo,
            // Nace revisado, igual que en el caso de depósito de arriba.
            precioRevisadoAt: new Date(),
            ...(precioSuelto !== null ? { precio_venta_suelto: precioSuelto } : {}),
          },
        ],
        skipDuplicates: true,
      });

      const pl = await tx.productoLocal.findFirst({
        where: { localId, baseId: base.id },
        select: { id: true },
      });

      if (pl) {
        await tx.stockLocal.createMany({
          data: [
            {
              localId,
              productoId: pl.id,
              cantidad: "0",
              stockMin: null,
              stockMax: null,
            },
          ],
          skipDuplicates: true,
        });
      }

      return { base, replicatedTo: 1 };
    });

    return NextResponse.json({
      ok: true,
      item: result.base,
      meta: { replicatedTo: result.replicatedTo },
    });
  } catch (e) {
    // UN CÓDIGO OCUPADO NO ES UN ERROR DEL SERVIDOR. Viaja como 400 con su
    // texto, que es el que dice qué producto lo tiene y en qué local. Sale del
    // catch porque la validación vive adentro de la transacción y la única
    // forma de abortarla es tirando.
    if (e.esCodigoEnUso) {
      return NextResponse.json({ ok: false, error: e.message }, { status: 400 });
    }
    console.error("🔥 ERROR CREAR PRODUCTO >>>", e);
    return NextResponse.json(
      { ok: false, error: e.message || String(e) },
      { status: 500 }
    );
  }
}
