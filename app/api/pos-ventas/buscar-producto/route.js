import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";
import { getUsuarioSession } from "@/lib/auth";
import { checkPerm } from "@/lib/authorize";
import { getGrupoIdDeLocal } from "@/lib/grupos";
import { getConfigLocalEfectiva } from "@/lib/config/local";
import { esFiambreFijo as checkFiambreFijo } from "@/lib/conversiones/stock";
import { modoSalidaDeVenta } from "@/lib/precios/escalaDeVenta";
import { precioDeLaPieza, unidadDelBulto } from "@/lib/unidades/reglaDeUnidades";
import { redondear100 } from "@/lib/precios/redondeo";
import { resolverListaCliente } from "@/lib/precios/resolverListaCliente";
import { calcularPrecioConLista } from "@/lib/precios/calcularPrecioConLista";
import { conGemelosSueltos, resolverLineaSuelta } from "@/lib/pos-ventas/lineaSuelta";
import { sueltosParaCongelar } from "@/lib/conversiones/stock";
import { resolverContraCatalogo } from "@/lib/productos/busquedaFuzzyProducto";
import {
  candidatosDeLaCaja,
  codigosDeBusqueda,
  nombreDeBusqueda,
  rankearComoLaCaja,
} from "@/lib/productos/busquedaComoLaCaja";
import { getCombo } from "@/lib/combos/service";
import { esModalidadServicio, resolverRecargoServicioPct } from "@/lib/pos-ventas/servicios";
import { buscarProductoLocalPorCodigo } from "@/lib/productos/busquedaCodigoBarra";
import { ofertasVigentesPorProductoLocal } from "@/lib/ofertas/servidor";
import { descuentoPctDesdePrecios } from "@/lib/ofertas/precio";
import { CONDICION_PAGO_LABEL } from "@/lib/ofertas/vigencia";
import { estaInactivo } from "@/lib/pos-ventas/productoInactivo";

const FUZZY_TOP_RESULTS = 10;

export async function GET(req) {
  try {
    const session = getUsuarioSession(req);
    if (!session) {
      return NextResponse.json(
        { ok: false, error: "No autenticado" },
        { status: 401 }
      );
    }

    const perm = checkPerm(session, "pos.usar");
    if (!perm.ok) return NextResponse.json({ ok: false, error: perm.error }, { status: perm.status });

    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();
    let localId = Number(searchParams.get("localId") || 0);
    const clienteIdRaw = Number(searchParams.get("clienteId") || 0);
    const clienteId = Number.isFinite(clienteIdRaw) && clienteIdRaw > 0 ? clienteIdRaw : null;
    const fromVoice = searchParams.get("fromVoice") === "true";
    // Los gemelos " · suelto" (tercer nivel de empaque), solo para quien los pide.
    const conSueltos = searchParams.get("conSueltos") === "1";

    if (!localId) localId = Number(session.localId || 0);

    if (!localId) {
      return NextResponse.json(
        { ok: false, error: "localId requerido" },
        { status: 400 }
      );
    }

    if (!session.esAdmin && localId !== Number(session.localId)) {
      return NextResponse.json(
        { ok: false, error: "No autorizado para este local" },
        { status: 403 }
      );
    }

    // ── PRODUCTOS PUNTUALES, POR SU ID DE ESTA UBICACIÓN ─────────────────────
    //
    // `ids=1,2,3`: los productos que ya se sabe cuáles son, con el precio que
    // el POS les pone HOY a este cliente en esta ubicación. Lo usa la venta en
    // espera (`lib/pos-ventas/ventaEnEsperaServidor.js`) para mostrar su total
    // y para pasarla al carrito al retomarla: así el precio sale de esta ruta y
    // de ningún otro lado. Solo los de este local; el orden es el pedido.
    const ids = (searchParams.get("ids") || "")
      .split(",")
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0);
    if (!q && ids.length === 0) {
      return NextResponse.json({ ok: true, items: [] });
    }

    // Obtener si el local es depósito (una sola query, cacheable)
    const local = await prisma.local.findUnique({
      where: { id: localId },
      select: { es_deposito: true },
    });
    const esDeposito = local?.es_deposito === true;

    // Leer config de "vender sin stock" EFECTIVA POR LOCAL (con herencia a grupo),
    // la MISMA fuente que usa la creación de venta (pos-ventas/crear →
    // getConfigLocalEfectiva). Antes se leía ConfiguracionGrupo directo, lo que
    // hacía divergir el gate visual (botón) del enforcement real por ubicación:
    // un local que overridea el flag mostraba el botón según el grupo y luego la
    // venta respondía distinto. Ahora ambos usan el valor local-efectivo.
    const grupoId = await getGrupoIdDeLocal(localId);
    let allowNegativeStock = false;
    if (grupoId) {
      const eff = await getConfigLocalEfectiva(localId, grupoId, { esDeposito });
      allowNegativeStock = eff.allowNegativeStock === true;
    }

    // Resolver lista aplicable según UBICACIÓN (una sola vez por request), pasando localId.
    //  - Fallback COMERCIAL legítimo (cliente sin lista, local sin default, depósito sin
    //    default válida) → lista = null → el POS usa ProductoLocal.precio_venta.
    //  - Error de CONTEXTO (local inexistente / cross-group / params) → NO se oculta: se
    //    responde con su status (400/403/404) en vez de degradar a precio normal.
    let listaAplicable = null;
    let origenLista = "PRECIO_LOCAL";
    if (grupoId) {
      let resolucion;
      try {
        resolucion = await resolverListaCliente({ clienteId, grupoId, localId, prisma });
      } catch (e) {
        return NextResponse.json(
          { ok: false, error: e.message },
          { status: e.status || 400 }
        );
      }
      listaAplicable = resolucion.lista;
      origenLista = resolucion.origen;
    }

    if (ids.length > 0) {
      const porId = await prisma.productoLocal.findMany({
        where: { id: { in: ids }, localId },
        include: {
          base: true,
          stock: { where: { localId }, select: { cantidad: true } },
        },
      });
      const orden = new Map(ids.map((id, idx) => [id, idx]));
      porId.sort((a, b) => orden.get(a.id) - orden.get(b.id));
      const items = await construirItems(porId, { esDeposito, allowNegativeStock, listaAplicable, grupoId, localId });
      return NextResponse.json({ ok: true, items, origenLista });
    }

    // Prioridad: match exacto por código de barras (retorno inmediato) — scanner.
    // El buscador por código es el compartido con Stock: propio del local primero,
    // después los dos globales, después el mismo GTIN con otros ceros. El orden y el
    // porqué están en `buscarProductoLocalPorCodigo`.
    const exacto = await buscarProductoLocalPorCodigo(prisma, {
      localId,
      codigo: q,
      consulta: {
        include: {
          base: true,
          stock: { where: { localId }, select: { cantidad: true } },
        },
      },
    });

    if (exacto) {
      const items = await construirItems([exacto], { esDeposito, allowNegativeStock, listaAplicable, grupoId, localId });
      return NextResponse.json({ ok: true, items, origenLista });
    }

    // Manual y voz comparten universo: el catálogo real del local. Antes el
    // LIKE clásico hacía take:30 sin orderBy y dejaba afuera productos válidos
    // (ej. "leche" no encontraba "Leche Cotar" porque caía después del 30).
    // Ahora cargamos todo el catálogo activo del local y rankeamos en memoria.
    // Qué se trae, de qué universo, qué nombre se compara y qué códigos cuentan
    // viven en `lib/productos/busquedaComoLaCaja.js`: el Control de stock y
    // Productos buscan igual.
    const candidatos = await candidatosDeLaCaja(prisma, localId);

    const getNombre = nombreDeBusqueda;
    const getCodigo = codigosDeBusqueda;

    let rankings;
    let queryInterpretada = null;
    if (fromVoice) {
      // Voz: variantes ("acotar" → "cotar") + Levenshtein contra catálogo real.
      const resuelto = resolverContraCatalogo(candidatos, q, {
        getNombre,
        getCodigo,
        maxDistance: 3,
      });
      rankings = resuelto.rankings;
      queryInterpretada = resuelto.queryInterpretada;
    } else {
      // Manual: solo substring / inicio de palabra. Sin variantes ni Levenshtein.
      rankings = rankearComoLaCaja(candidatos, q);
    }

    const topIds = rankings.slice(0, FUZZY_TOP_RESULTS).map((r) => r.item.id);
    if (topIds.length === 0) {
      return NextResponse.json({
        ok: true,
        items: [],
        ...(fromVoice ? { queryInterpretada: null } : {}),
      });
    }

    const productosFull = await prisma.productoLocal.findMany({
      where: { id: { in: topIds } },
      include: {
        base: true,
        stock: { where: { localId }, select: { cantidad: true } },
      },
    });
    const orderMap = new Map(topIds.map((id, idx) => [id, idx]));
    productosFull.sort((a, b) => orderMap.get(a.id) - orderMap.get(b.id));

    // El suelto, como un resultado más (tercer nivel de empaque, decisión de
    // Emanuel): cada producto que se vende suelto acá trae su gemelo
    // " · suelto" justo detrás. Solo en la búsqueda por texto —el código exacto
    // de arriba devuelve siempre el atado, porque el suelto no tiene código— y
    // solo si lo pide quien busca (`conSueltos=1`): lo pide el buscador del POS.
    // Ofertas, combos, el consumo del personal y la corrección de ventas usan
    // este mismo endpoint y para ellos un suelto no es algo que se pueda elegir.
    const encontrados = await construirItems(productosFull, {
      esDeposito,
      allowNegativeStock,
      listaAplicable,
      grupoId,
      localId,
    });
    const items = conSueltos ? conGemelosSueltos(encontrados) : encontrados;
    // Cuántos coincidían antes del corte a los más parecidos (2026-12-10): el
    // chat tiene que poder decir que hay más. La caja no lo lee.
    return NextResponse.json({
      ok: true,
      items,
      origenLista,
      coincidencias: rankings.length,
      mostrados: topIds.length,
      ...(fromVoice ? { queryInterpretada } : {}),
    });
  } catch (err) {
    console.error("Error buscar-producto POS:", err);
    return NextResponse.json(
      { ok: false, error: "Error interno al buscar productos" },
      { status: 500 }
    );
  }
}

// `calcularModoSalida` VIVÍA ACÁ y se movió a `lib/precios/escalaDeVenta.js`
// SIN cambiarle una línea ni la firma. Estaba declarada privada, así que la
// tarjeta del catálogo no podía preguntar lo mismo que cobra el POS y terminaba
// mostrando la escala en la que está GUARDADO el precio: 5.450 de 10.521 filas
// activas decían una escala distinta de la que se vende.
//
// Se conserva el nombre local como alias para que las invocaciones de abajo
// queden idénticas.
const calcularModoSalida = modoSalidaDeVenta;

function mapProductos(lista, esDeposito, allowNegativeStock = false, listaAplicable = null) {
  return lista
    .map((pl) => {
      // SERVICIO de importe variable: el importe lo ingresa el cajero en el POS.
      // No tiene precio almacenado significativo, ni lista, ni redondeo, ni stock.
      if (esModalidadServicio(pl.base?.modalidad)) {
        const recargoPct = resolverRecargoServicioPct(
          pl.recargoServicioPct,
          pl.base?.recargoServicioDefaultPct
        );
        return {
          productoBaseId: pl.baseId,
          productoLocalId: pl.id,
          nombre: pl.nombre || pl.base?.nombre || "",
          codigoBarra: pl.base?.codigo_barra || "",
          codigoBarraSecundario: pl.base?.codigo_barra_secundario || "",
          codigoBarraPropio: pl.codigo_barra_propio || "",
          // Marcadores para que el POS abra el ModalImporteServicio (no agregar con precio fijo).
          esServicioImporteVariable: true,
          modalidad: "IMPORTE_VARIABLE",
          recargoServicioPct: recargoPct,
          precioVenta: 0,
          precioVentaUnitario: 0,
          precioVentaBulto: 0,
          precioCosto: 0,
          precioCostoUnitario: 0,
          precioCostoBulto: 0,
          stock: 0,
          sinStock: false,
          allowNegativeStock,
          disponibleParaVenta: true, // servicios: siempre disponibles (no controlan stock)
          unidadMedida: "unidad",
          factorPack: 1,
          modoEnvio: null,
          modoSalidaDefault: "UNIDAD",
          esFiambreFijo: false,
          aplicacionLista: null,
        };
      }
      const stock = Number(pl.stock?.[0]?.cantidad || 0);
      const sinStock = stock <= 0;
      const disponibleParaVenta = !sinStock || allowNegativeStock;
      let unidadMedida = pl.base?.unidad_medida || "unidad";
      const factorPack = Number(pl.base?.factor_pack || 1);
      const modoEnvio = pl.base?.modo_envio || null;

      // Detectar fiambre fijo en depósito → vende por pieza
      const fiambreFijo = esDeposito && checkFiambreFijo(pl.base);
      const pesoReferenciaKg = fiambreFijo ? Number(pl.base.pesoReferenciaKg) : 0;

      // precio_venta en DB: precio tal como está cargado (puede ser bulto o unitario según el producto)
      const precioDB = Number(pl.precio_venta || pl.base?.precio_venta || 0);
      const precioCosto = Number(pl.precio_costo || pl.base?.precio_costo || 0);

      // ¿precio_venta/precio_costo están guardados en escala de BULTO (hay que
      // derivar el unitario ÷ factor_pack)? Eso depende SOLO de unidad_medida
      // (FormProducto guarda "Venta (por bulto)" para pack/cajón), NO de modo_envio.
      // modo_envio decide el MODO DE SALIDA (modoSalidaDefault), no la escala del
      // precio: un pack + SOLO_UNIDAD igual tiene el precio guardado en bulto y debe
      // dividirse para mostrar el unitario. Mezclar ambos (esBultoMode) hacía que
      // pack+SOLO_UNIDAD cobrara el precio de bulto.
      const esBultoConPack =
        !fiambreFijo &&
        factorPack > 1 &&
        precioDB > 0 &&
        // "caja" y "carton" NO existen en el enum `UnidadMedida` —son unidad,
        // pack, cajon y kg— así que esas dos ramas no se podían alcanzar con
        // ningún dato válido. NO CAMBIA EL COMPORTAMIENTO: solo deja de aparentar
        // que cubre casos que no hay.
        //
        // Y esto NO unifica nada: las otras tres condiciones de "¿el precio está
        // guardado por bulto?" siguen siendo distintas —`stock_locales` pide
        // `!== "unidad"` y `lib/stock/mapItem.js` pide solo factor > 1—. Eso es
        // tanda propia, porque mueve el precio que se cobra.
        ["pack", "cajon"].includes(unidadMedida);

      // Cuatro escalas explícitas: la API es la fuente autoritativa del precio/costo
      // unitario real y del de bulto. El frontend NO debe re-derivar dividiendo.
      let precioVentaBulto = precioDB;
      let precioVentaUnitario = precioDB;
      let precioCostoBulto = precioCosto;
      let precioCostoUnitario = precioCosto;

      if (fiambreFijo) {
        // Fiambre fijo en depósito: precio/costo por pieza = valor por kg × pesoRef.
        // La pieza desde el kilo, con la pieza única de unidades (tanda 17).
        const precioPorPieza = precioDeLaPieza({ precioPorKilo: precioDB, pesoKg: pesoReferenciaKg }) ?? 0;
        const costoPorPieza = precioDeLaPieza({ precioPorKilo: precioCosto, pesoKg: pesoReferenciaKg }) ?? 0;
        precioVentaUnitario = precioPorPieza;
        precioVentaBulto = precioPorPieza;
        precioCostoUnitario = costoPorPieza;
        precioCostoBulto = costoPorPieza;
        // Cambiar unidadMedida para que el frontend no abra modal kg
        unidadMedida = "unidad";
      } else if (esBultoConPack) {
        // DB guarda precio/costo del bulto → derivar unitario real (÷ factorPack).
        precioVentaBulto = Number(precioDB.toFixed(2));
        // El precio y el costo de una unidad del bulto, con el conversor de la
        // pieza única (tanda 14) y el factor de la ficha.
        precioVentaUnitario = Number(unidadDelBulto({ precio: precioDB, factor: factorPack }).toFixed(2));
        precioCostoBulto = Number(precioCosto.toFixed(2));
        precioCostoUnitario = Number(unidadDelBulto({ precio: precioCosto, factor: factorPack }).toFixed(2));
      }

      // Misma regla que stock_locales/listar: redondeo a 100 hacia arriba (helper compartido)
      if (pl.base?.redondeo_100 === true && !fiambreFijo) {
        precioVentaUnitario = redondear100(precioVentaUnitario);
      }

      const modoSalidaDefault = fiambreFijo
        ? "UNIDAD"
        : calcularModoSalida(esDeposito, modoEnvio, unidadMedida);

      // precioVenta / precioCostoEnEscala = los que corresponden al modo de salida
      // default (lo que se muestra/cobra si no se togglea la línea).
      let precioVenta = modoSalidaDefault === "BULTO"
        ? precioVentaBulto
        : precioVentaUnitario;
      let precioCostoEnEscala = modoSalidaDefault === "BULTO"
        ? precioCostoBulto
        : precioCostoUnitario;

      // Aplicar lista de precios (si hay una resuelta)
      let aplicacionLista = null;
      if (listaAplicable) {
        const precioOriginal = Number(precioVenta.toFixed(2));
        try {
          const calc = calcularPrecioConLista({
            precioVenta,
            costo: precioCostoEnEscala,
            lista: listaAplicable,
          });
          const precioFinalNum = Number(calc.precioFinal);

          // Mantener proporción unitario/bulto cuando hay factor_pack > 1
          if (factorPack > 1 && precioVenta > 0) {
            const ratio = precioFinalNum / precioVenta;
            precioVentaUnitario = Number((precioVentaUnitario * ratio).toFixed(2));
            precioVentaBulto = Number((precioVentaBulto * ratio).toFixed(2));
          } else {
            // Sin factor pack: precioUnitario == precioBulto == precioFinal
            precioVentaUnitario = precioFinalNum;
            precioVentaBulto = precioFinalNum;
          }
          precioVenta = precioFinalNum;

          aplicacionLista = {
            listaPrecioId: listaAplicable.id,
            listaPrecioNombre: listaAplicable.nombre,
            tipoBase: listaAplicable.tipoBase,
            tipoPrecioAplicado: calc.tipoPrecioAplicado,
            margenAplicado: calc.margenAplicado,
            precioOriginal,
            precioFinal: precioFinalNum,
            esDefault: !!listaAplicable.esDefault,
          };
        } catch (e) {
          console.warn(
            "[pos-ventas/buscar-producto] calcularPrecioConLista lanzó (probable MANUAL_AUTORIZADO):",
            e.message
          );
          // Mantener precioVenta clásico, aplicacionLista = null
          aplicacionLista = null;
        }
      }

      // ── Precios/costos REALES para POS Depósito (NORMAL vs UNIDAD_REMANENTE) ──
      // El modelo guarda UN solo precio_venta y UN solo precio_costo (escala de
      // bulto para productos pack). NO existe columna separada de precio unitario:
      // el "precio unidad" del producto ES precio_venta / factor_pack — EXACTAMENTE
      // lo que muestra el módulo Productos como "Venta unitario ref."
      // (FormProducto.jsx → toPrecioUnitarioRef, sin redondeo propio).
      //
      // La lista de precios del cliente SE RESPETA en ambos modos, igual que la
      // venta normal, pero aplicada en LA ESCALA QUE CORRESPONDE:
      //   NORMAL (formato depósito): bulto con lista = el MISMO valor que cobra hoy
      //     la venta normal (precioVentaBulto, ya calculado con la lista arriba).
      //   UNIDAD_REMANENTE: se aplica la MISMA lista sobre la base unitaria real
      //     (precio_venta/factor), NO dividiendo el pack ya alterado/redondeado por
      //     la lista (eso distorsiona: daba 1010 cuando la unidad correcta es 1000).
      //     Sin lista → 1000. Con lista PRECIO_VENTA → 1000. Con lista COSTO+margen →
      //     el unitario que define esa lista. Sin redondeo extra de producto.
      const baseUnitariaVenta = esBultoConPack ? unidadDelBulto({ precio: precioDB, factor: factorPack }) : precioDB;
      const baseUnitariaCosto = esBultoConPack ? unidadDelBulto({ precio: precioCosto, factor: factorPack }) : precioCosto;

      let precioVentaUnitarioReal;
      if (fiambreFijo) {
        // Fiambre fijo: el "unitario" es la pieza, ya calculada con lista arriba.
        precioVentaUnitarioReal = Number(precioVentaUnitario.toFixed(2));
      } else if (listaAplicable) {
        try {
          const calcUnit = calcularPrecioConLista({
            precioVenta: baseUnitariaVenta,
            costo: baseUnitariaCosto,
            lista: listaAplicable,
          });
          precioVentaUnitarioReal = Number(Number(calcUnit.precioFinal).toFixed(2));
        } catch {
          // MANUAL_AUTORIZADO u otro caso → unitario clásico sin lista (igual que NORMAL)
          precioVentaUnitarioReal = Number(baseUnitariaVenta.toFixed(2));
        }
      } else {
        precioVentaUnitarioReal = Number(baseUnitariaVenta.toFixed(2));
      }

      // NORMAL: el MISMO valor que cobra hoy la venta normal (bulto con lista).
      const precioVentaFormatoDepositoReal = Number(precioVentaBulto.toFixed(2));
      // Costo: no lleva lista (es costo), escala real cruda en cada modo.
      const precioCostoFormatoDepositoReal = Number(precioCostoBulto.toFixed(2));
      const precioCostoUnitarioReal = fiambreFijo
        ? Number(precioCostoUnitario.toFixed(2))
        : Number(baseUnitariaCosto.toFixed(2));

      // ── EL SUELTO (tercer nivel de empaque) ──────────────────────────────
      // Precio y costo de UN suelto, con la MISMA pieza que los cobra en `crear`
      // (`resolverLineaSuelta`): precio de la ubicación con la lista aplicada, y
      // costo por `costoDelSuelto`. Null cuando el producto no se vende suelto
      // acá —sin sueltos, sin precio de suelto, o en el depósito—, que hoy es
      // todo producto. La copia de `stock_locales/buscar-producto` no lo trae
      // todavía: es de la tanda 7.
      const suelto = resolverLineaSuelta({ esDeposito, base: pl.base, productoLocal: pl, lista: listaAplicable });

      return {
        productoBaseId: pl.baseId,
        productoLocalId: pl.id,
        nombre: pl.nombre || pl.base?.nombre || "",
        codigoBarra: pl.base?.codigo_barra || "",
        codigoBarraSecundario: pl.base?.codigo_barra_secundario || "",
        codigoBarraPropio: pl.codigo_barra_propio || "",
        precioVenta: Number(precioVenta.toFixed(2)),
        precioVentaUnitario,
        precioVentaBulto,
        precioCosto: precioCostoEnEscala,
        precioCostoUnitario,
        precioCostoBulto,
        // Escalas REALES (sin lista/redondeo en el unitario) para el toggle de depósito
        precioVentaFormatoDepositoReal,
        precioVentaUnitarioReal,
        precioCostoFormatoDepositoReal,
        precioCostoUnitarioReal,
        // Fiambre fijo: el stock operativo del depósito ya está en PIEZAS.
        // Se devuelve tal cual → stockMax del carrito (escala de piezas) es correcto.
        stock,
        sinStock,
        allowNegativeStock,
        disponibleParaVenta,
        unidadMedida,
        factorPack,
        modoEnvio,
        modoSalidaDefault,
        // Fiambre fijo: frontend puede mostrar "pieza" como label
        esFiambreFijo: fiambreFijo || false,
        pesoReferenciaKg: fiambreFijo ? pesoReferenciaKg : undefined,
        // Trazabilidad de lista de precios aplicada (null si no aplica)
        aplicacionLista,
        // Tercer nivel de empaque: cuántos sueltos trae la unidad (null = no
        // tiene) y lo que vale UN suelto si se puede vender acá.
        sueltosPorUnidad: sueltosParaCongelar(pl.base),
        precioVentaSuelto: suelto.ok ? suelto.precio : null,
        precioCostoSuelto: suelto.ok ? suelto.precioCosto : null,
        // Cómo se llaman la unidad y el bulto, para escribir el stock en tres
        // niveles (tanda 7). Null = los rótulos de siempre.
        nombreUnidad: pl.base?.nombre_unidad ?? null,
        nombreBulto: pl.base?.nombre_bulto ?? null,
      };
    });
}

// ── Combos ──────────────────────────────────────────────────────────────────
// Un combo es un ProductoLocal con base.es_combo=true. NO tiene StockLocal propio:
// su "stock" mostrado es la disponibilidad calculada del componente limitante.
// El precio es MANUAL (sin lista). Reutiliza el DTO validado de lib/combos/getCombo.
function mapComboItem(combo, allowNegativeStock, codigoBarraPropio = "") {
  const disp = Number(combo.disponibilidad) || 0;
  const bloqueado = combo.bloqueadoEstructural === true;
  const disponibleParaVenta = !bloqueado && (disp > 0 || allowNegativeStock);
  const precio = Number(combo.precio_venta) || 0;
  const costo = Number(combo.costoTotal) || 0;
  return {
    esCombo: true,
    productoBaseId: combo.baseId,
    productoLocalId: combo.productoLocalId,
    nombre: combo.nombre,
    codigoBarra: combo.codigo_barra || "",
    codigoBarraSecundario: combo.codigo_barra_secundario || "",
    codigoBarraPropio: codigoBarraPropio || "",
    precioVenta: precio,
    precioVentaUnitario: precio,
    precioVentaBulto: precio,
    precioCosto: costo,
    precioCostoUnitario: costo,
    precioCostoBulto: costo,
    costoTotal: costo,
    // Disponibilidad CALCULADA (no stock propio). El carrito la usa como stockMax.
    stock: disp,
    disponibilidad: disp,
    sinStock: disp <= 0,
    allowNegativeStock: !!allowNegativeStock,
    disponibleParaVenta,
    inconsistente: !!combo.inconsistente,
    bloqueadoEstructural: bloqueado,
    advertencias: combo.advertencias || [],
    unidadMedida: "unidad",
    factorPack: 1,
    modoEnvio: null,
    modoSalidaDefault: "UNIDAD",
    esFiambreFijo: false,
    aplicacionLista: null, // combos: precio manual, sin lista
    ganancia: combo.ganancia,
    margen: combo.margen,
    componentes: (combo.componentes || []).map((c) => ({
      productoLocalId: c.componenteProductoLocalId,
      productoBaseId: c.componenteBaseId,
      nombre: c.nombre,
      cantidad: c.cantidad,
      activo: c.activo,
      tieneStockLocal: c.tieneStockLocal,
      stock: c.stock,
      advertencias: c.advertencias,
    })),
  };
}

// Construye los items de respuesta separando NORMALES (mapProductos, sin cambios)
// de COMBOS (disponibilidad/costo calculados vía lib/combos), preservando el orden.
async function construirItems(lista, { esDeposito, allowNegativeStock, listaAplicable, grupoId, localId }) {
  const combos = lista.filter((pl) => pl.base?.es_combo === true);
  const normales = lista.filter((pl) => pl.base?.es_combo !== true);

  const itemsNormales = mapProductos(normales, esDeposito, allowNegativeStock, listaAplicable);

  const byId = new Map();
  for (const it of itemsNormales) byId.set(it.productoLocalId, it);

  for (const pl of combos) {
    if (!grupoId) continue; // sin grupo no se puede resolver el combo
    try {
      const combo = await getCombo({ prisma, grupoId, localId, productoLocalId: pl.id });
      byId.set(pl.id, mapComboItem(combo, allowNegativeStock, pl.codigo_barra_propio));
    } catch (e) {
      // Combo inválido para este contexto (otro local, etc.) → se omite del listado.
      console.warn("[pos-ventas/buscar-producto] combo omitido:", e.message);
    }
  }

  // Un inactivo solo llega acá por `ids` —la venta en espera, armada antes de
  // que se apagara—: el texto y el código ya lo dejan afuera. Se marca para que
  // quien lo pidió lo nombre y no lo cargue (`ventaEnEsperaServidor.js`).
  for (const pl of lista) {
    const item = byId.get(pl.id);
    if (item && estaInactivo(pl)) item.inactivo = true;
  }

  // ── OFERTA VIGENTE, PARA QUE EL CAJERO LA VEA ANTES DE COBRAR ─────────────
  //
  // Es informativo: acá NO se cambia `precioVenta`. El precio que se cobra lo
  // resuelve `pos-ventas/crear` contra la misma fila de la oferta, y tiene que
  // seguir siendo el único lugar donde eso se decide — si esta ruta también
  // bajara el precio, habría dos motores calculando lo mismo y el día que uno
  // cambie se cobra distinto de lo que se muestra.
  //
  // `condicionPago` viaja siempre: una oferta de solo efectivo que se muestre
  // sin decirlo es peor que no mostrarla, porque el cajero promete un precio que
  // no va a poder hacer si el cliente saca la tarjeta.
  const ofertas = await ofertasVigentesPorProductoLocal(prisma, {
    localId,
    productoLocalIds: lista.map((pl) => pl.id),
  });

  for (const [productoLocalId, oferta] of Object.entries(ofertas)) {
    const item = byId.get(Number(productoLocalId));
    if (!item) continue;
    item.oferta = {
      ofertaId: oferta.ofertaId,
      ofertaNombre: oferta.ofertaNombre,
      precioOferta: oferta.precioOferta,
      condicionPago: oferta.condicionPago,
      condicionPagoLabel: CONDICION_PAGO_LABEL[oferta.condicionPago] || oferta.condicionPago,
      descuentoPct: descuentoPctDesdePrecios(item.precioVenta, oferta.precioOferta),
    };
  }

  return lista.map((pl) => byId.get(pl.id)).filter(Boolean);
}
