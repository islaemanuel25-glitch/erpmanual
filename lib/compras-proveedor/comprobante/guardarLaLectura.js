// ── LO QUE PASA CON UN PAPEL DESPUÉS DE LEERLO ───────────────────────────────
//
// La recepción por comprobante tiene dos mitades: LEER (fotos o PDF → la
// lectura estructurada, con Gemini, en `comprobantes/leer/[id]/route.js`) y
// PROCESAR (la lectura → la puerta, los renglones guardados, el vínculo de cada
// uno, el pedido sembrado desde la factura). Hasta el 2026-12-04 las dos vivían
// juntas en la ruta de lectura, y no había forma de meter en el mismo camino una
// lectura que no viniera de Gemini.
//
// Se separaron sin cambiar nada: este archivo es el código que estaba en la
// ruta, movido tal cual con sus comentarios. Lo llaman dos lugares:
//
//   · la ruta de lectura, con lo que devolvió Gemini;
//   · la ruta de datos estructurados (`comprobantes/desde-datos`), con lo que
//     manda el chat del cliente por el MCP. Ahí Gemini no se llama nunca: ni
//     para leer ni para razonar los renglones dudosos (`conIa: false`).
//
// La lectura que entra acá ya pasó por `normalizarLectura`, venga de donde
// venga: es el contrato de los lectores.

import { pasarPorLaPuerta } from "@/lib/compras-proveedor/comprobante/lector/puerta";
import { fechaLeidaONull } from "@/lib/compras-proveedor/comprobante/lector/recetaDelProveedor";
import { comprobanteConLaMismaIdentidad } from "@/lib/compras-proveedor/comprobante/facturaRepetida";
import { herenciaDeLosRenglones } from "@/lib/compras-proveedor/comprobante/herenciaDelRenglon";
import { agruparLasHojasDelPapel } from "@/lib/compras-proveedor/comprobante/fusionarHojas";
import { vincularContraElPedido } from "@/lib/compras-proveedor/comprobante/vincularContraElPedido";
import { acomodarFilasCorridas } from "@/lib/compras-proveedor/comprobante/conciliacionDelPedido";
import { sembrarPedidoDesdeFactura } from "@/lib/compras-proveedor/sembrarPedidoDesdeFactura";
import { razonarRenglonesDudosos } from "@/lib/compras-proveedor/comprobante/razonarRenglones";

// ── QUÉ RENGLONES SE GUARDAN, Y CÓMO ─────────────────────────────────────
//
// Las usa `guardarLaLectura` al escribir y la huella de un comprobante sin
// número (`huellaSinNumero.js`) al compararlo con los ya guardados: la huella
// tiene que mirar exactamente lo que quedó escrito, o no reconocería al papel
// que acaba de guardar.

/** Los renglones que se escriben: a los que les falta la cantidad o el neto no se los guarda con ceros. */
export const lineasQueSeGuardan = (lectura) => (lectura?.lineas ?? []).filter((l) => l.cantidad !== null && l.netoUnitario !== null);
/** El texto del renglón como queda en `textoCrudo`. */
export const textoQueSeGuarda = (l) => l.descripcion ?? "(sin descripción)";
/** El subtotal del renglón como queda en `subtotalImpreso`. */
export const subtotalQueSeGuarda = (l) => l.subtotalImpreso ?? l.netoUnitario * l.cantidad;

/**
 * La puerta, el control de factura repetida y la escritura del papel con sus
 * renglones, en una transacción.
 *
 * @returns `{ duplicado }` si esta misma factura ya está cargada (no se escribe
 *   nada), o `{ puerta, guardado }`.
 */
export async function guardarLaLectura(
  prisma,
  { comprobante, grupoId, lectura, receta = null, recetaVersion = null, usoRespaldo = false, porQuePaso = null }
) {
  const puerta = pasarPorLaPuerta({
    lectura,
    receta,
    recetaVersion,
  });

  // ── ¿ESTA MISMA FACTURA YA ESTÁ CARGADA? ─────────────────────────────
  //
  // Con cuatro o cinco facturas por pedido y doce fotos seguidas, subir dos
  // veces la misma es cuestión de tiempo. La identidad —proveedor, tipo,
  // punto de venta y número— ya tiene un índice único PARCIAL en la base, así
  // que la segunda reventaba con un P2002 y la pantalla mostraba "Error
  // interno al leer": un mensaje que no dice nada sobre lo único que pasó, y
  // que además manda a reintentar algo que va a fallar igual.
  //
  // Se pregunta ANTES de escribir. Así la lectura no se pierde —está pagada—
  // y lo que se informa es el hecho: esta factura ya está, con cuál es.
  const yaEsta = await comprobanteConLaMismaIdentidad(prisma, {
    grupoId,
    proveedorId: comprobante.proveedorId,
    identidad: puerta.aGuardar,
    exceptoId: comprobante.id,
  });
  if (yaEsta) return { duplicado: yaEsta, puerta };

  const guardado = await prisma.$transaction(async (tx) => {
    // ── LO QUE YA SE HABÍA HECHO SOBRE ESTOS RENGLONES ────────────────
    //
    // Releer borra los renglones y los crea de nuevo, y con ellos se iba todo
    // lo que una persona había decidido: a qué producto se vinculó cada uno,
    // que estaba controlado, por unidad o por bulto. Sobre el pedido 242 eso
    // fueron cuatro lecturas y cuatro veces volver a controlar once renglones.
    //
    // Se fotografían ANTES de borrar y se vuelven a poner sobre el renglón
    // que ocupa el mismo número y dice el mismo texto. El que cambió de
    // número o de texto no hereda y queda para revisar.
    const renglonesDeAntes = await tx.comprobanteLinea.findMany({
      where: { comprobanteId: comprobante.id },
      select: {
        orden: true, textoCrudo: true,
        // La corrección de un dígito mal leído es una decisión sobre el
        // renglón, no un número de la lectura: se hereda como el resto.
        subtotalCorregido: true,
        productoLocalId: true, pedidoDetalleId: true, unidadElegida: true,
        revisadoEnRecepcion: true, revisadoEnRecepcionPorId: true, revisadoEnRecepcionAt: true,
        costoEscrito: true, costoFinalUnitario: true, costoPrevioAplicacion: true,
        precioPedidoPrevio: true,
      },
    });

    // Releer reemplaza las líneas anteriores: si quedaran, una lectura vieja y
    // una nueva convivirían y la suma daría cualquier cosa.
    await tx.comprobanteLinea.deleteMany({ where: { comprobanteId: comprobante.id } });

    const actualizado = await tx.comprobanteProveedor.update({
      where: { id: comprobante.id },
      data: {
        ...puerta.aGuardar,
        leidoEn: new Date(),
        intentosLectura: { increment: 1 },
        usoRespaldo: usoRespaldo === true,
        motivoPaseRespaldo: porQuePaso ?? null,
        // EN QUÉ INTENTO CERRÓ POR PRIMERA VEZ. Solo se escribe la primera
        // vez que cierra: releer uno que ya había cerrado no puede reescribir
        // su historia, o el número de "cerró a la primera" se iría inflando
        // solo. Sin esto, después de veinte facturas reales no habría número.
        ...(puerta.cierra && comprobante.cerroEnIntento == null
          ? { cerroEnIntento: comprobante.intentosLectura + 1 }
          : {}),
        // La fecha viene del papel como texto: se convierte acá, y si no se
        // entiende queda en null en vez de en una fecha inventada.
        fecha: fechaLeidaONull(puerta.aGuardar.fecha),
      },
      select: { id: true, estado: true, diferenciaCentavos: true, intentosLectura: true },
    });

    // Las líneas se guardan SIEMPRE, cierre o no. Son lo que alguien va a
    // mirar para entender por qué no cerró: sin ellas, un MAL_LEIDO sería un
    // cartel sin nada detrás.
    // ── NINGÚN RENGLÓN DESAPARECE EN SILENCIO ──────────────────────
    //
    // Acá había un `.filter(l => l.cantidad !== null && l.netoUnitario !== null)`
    // justo debajo del comentario de arriba, que promete que las líneas se
    // guardan siempre. Con el papel de TDC —que imprime el neto del RENGLÓN
    // y no el de una unidad— el modelo dejaba `netoUnitario` vacío, que es
    // lo correcto, y los DOCE renglones se borraban sin dejar rastro: el
    // comprobante 20 quedó con `lineasTranscriptas` 12 y cero filas, y la
    // pantalla decía "los productos suman $0,00" con el total del papel al
    // lado y sin un número para elegir.
    //
    // Ahora el unitario lo despeja `completarElRenglon` —el sistema hace la
    // cuenta, no el modelo— y lo único que queda afuera es el renglón al
    // que le faltan los DOS números y la cantidad. Ése tampoco se pierde:
    // se cuenta y el motivo se informa, porque la base exige esas columnas
    // y guardarlo con ceros afirmaría que vale cero.
    const transcriptas = lectura.lineas ?? [];
    const lineas = lineasQueSeGuardan(lectura);
    const renglonesIlegibles = transcriptas.length - lineas.length;
    let herencia = { conHerencia: [], heredados: [], sinHeredar: [] };
    if (lineas.length) {
      herencia = herenciaDeLosRenglones({
        viejos: renglonesDeAntes,
        nuevos: lineas.map((l, i) => ({ orden: i + 1, textoCrudo: textoQueSeGuarda(l) })),
      });
      await tx.comprobanteLinea.createMany({
        data: lineas.map((l, i) => ({
          // Lo que decidió una persona sobre el renglón que ocupaba este
          // número y decía esto mismo. Vacío si no hay a quién heredarle.
          ...herencia.conHerencia[i],
          comprobanteId: comprobante.id,
          orden: i + 1,
          textoCrudo: textoQueSeGuarda(l),
          // El código del proveedor es el primer escalón de la cascada de
          // vínculo, y el único que no interpreta nada. Se guardaba nada:
          // el lector lo leía y esta ruta lo tiraba.
          codigoProveedor: l.codigoProveedor ?? null,
          cantidad: l.cantidad,
          netoUnitario: l.netoUnitario,
          subtotalImpreso: subtotalQueSeGuarda(l),
          internoUnitario: l.internoUnitario ?? null,
          // Los kilos del papel y el descuento del renglón. Con kilos, el
          // costo real sale de dividir el subtotal por ellos y no por las
          // piezas; el descuento no se aplica a nada —el subtotal ya lo
          // tiene— y sirve para señalar un renglón mal leído.
          pesoKg: l.peso ?? null,
          bonificacionPct: l.bonificacion ?? null,
          // La alícuota de IVA que el papel imprime en este renglón. La
          // columna existía y nadie la escribía; sin ella la harina se
          // costeaba al 21.
          ivaPct: l.alicuotaIva ?? null,
          // ── LO QUE INTERPRETÓ EL MODELO ─────────────────────────────
          //
          // El costo del renglón entero, con todo adentro según ESTE papel:
          // de acá sale el costo del producto, no de reglas de formato.
          // En qué viene la cantidad, y si es mercadería o envase.
          costoFinalRenglon: l.costoFinal ?? null,
          enQueViene: l.enQueViene ?? null,
          tipoRenglon: l.tipo ?? null,
          // A qué productos de este papel aplica, si es un descuento que
          // los nombra. Null es "a todos" (`descuentosDelPapel`).
          descuentoAplicaA: l.aplicaA ?? null,
        })),
      });
    }
    return { actualizado, cuantasLineas: lineas.length, renglonesIlegibles };
  });

  return { puerta, guardado };
}

/**
 * Lo que se hace con el papel ya guardado: juntar las hojas, vincular contra el
 * pedido y sembrar el pedido nacido de la factura. Todo best-effort: la lectura
 * ya está guardada y cada paso se puede repetir.
 *
 * `conIa`: si se manda a la IA a razonar los renglones dudosos. La ruta de
 * lectura lo hace; los datos que manda el MCP no, porque ahí no se llama a
 * Gemini nunca.
 *
 * @returns `{ agrupacion, siembra }`
 */
export async function procesarLoGuardado(prisma, { comprobante, grupoId, localId, conIa = true }) {
  // ── ¿ESTA FOTO ERA UNA HOJA DE LA FACTURA ANTERIOR? ──────────────────
  //
  // Recién ahora se puede contestar: la respuesta es si el papel traía su
  // total impreso o no, y eso lo dice la lectura que acaba de terminar.
  //
  // Se agrupa sobre TODOS los comprobantes del mismo pedido —o del mismo
  // proveedor sin pedido—, no solo sobre el que se leyó: si alguien leyó las
  // hojas en desorden, cada lectura vuelve a preguntar por el conjunto y la
  // agrupación se completa sola en cuanto no quedan agujeros.
  //
  // Best-effort, y a propósito: la lectura ya está guardada y pagada. Si esto
  // falla, lo que queda son dos comprobantes separados —que es exactamente lo
  // que había antes de esta tanda— y no una lectura perdida.
  let agrupacion = null;
  try {
    agrupacion = await agruparLasHojasDelPapel(prisma, {
      grupoId,
      pedidoId: comprobante.pedidoId,
      proveedorId: comprobante.proveedorId,
    });
  } catch (e) {
    console.error("No se pudieron agrupar las hojas del comprobante:", e?.message);
  }

  // Y lo que el pedido explica por nombre y por precio queda vinculado y
  // guardado como alias (Mauro #298). Igual que la agrupación: si falla, la
  // lectura ya está guardada y la pantalla lo vuelve a intentar al abrir.
  if (comprobante.pedidoId) {
    try {
      await vincularContraElPedido(prisma, { grupoId, localId, pedidoId: comprobante.pedidoId });
      // Si se leyó corrido una fila y el pedido dice cómo acomodarlo, se
      // acomoda y se vuelve a vincular (`filasCorridas.js`, Mauro #298).
      const acomodados = await acomodarFilasCorridas(prisma, {
        grupoId,
        localId,
        pedidoId: comprobante.pedidoId,
      });
      if (acomodados.length) {
        await vincularContraElPedido(prisma, { grupoId, localId, pedidoId: comprobante.pedidoId });
      }
    } catch (e) {
      console.error("No se pudo vincular el papel contra el pedido:", e?.message);
    }
  }

  // ── SI EL PEDIDO NACIÓ DE ESTA FACTURA, SUS LÍNEAS SALEN DE ACÁ ──────
  //
  // Es el único momento en que existe todo lo que hace falta: las líneas
  // leídas, el proveedor y el pedido vacío esperándolas. Va DESPUÉS de la
  // transacción de la lectura y no adentro: la cascada de vínculo lee el
  // catálogo entero, y tener eso abierto dentro de la transacción que guarda
  // el papel alargaría un bloqueo por algo que se puede repetir.
  //
  // Best-effort a propósito: si esto falla, la lectura NO se pierde —ya costó
  // una llamada de IA— y volver a leer vuelve a intentarlo, porque sembrar es
  // idempotente. Lo que sí se dice es que no se pudo, para que la pantalla no
  // muestre un pedido vacío sin explicación.
  let siembra = null;
  if (comprobante.pedidoId) {
    try {
      siembra = await sembrarPedidoDesdeFactura(prisma, {
        pedidoId: comprobante.pedidoId,
        grupoId,
        localId,
      });
    } catch (e) {
      console.error("No se pudieron armar las líneas del pedido desde la factura:", e?.message);
      siembra = { ok: false, motivo: "NO_SE_PUDO" };
    }
  }

  // ── LA IA ENTIENDE LOS RENGLONES DUDOSOS (Emanuel, 2026-11-07) ───────
  //
  // Una sola consulta por recepción, con los renglones que quedaron sin
  // vincular o con números que no cierran. NO se espera: la lectura ya está
  // guardada y la pantalla no tiene por qué demorar. Las propuestas
  // aparecen en "Qué producto es" cuando la pantalla vuelve a cargar. Si la
  // IA falla, no pasa nada: queda una línea en el log (`razonarRenglones`).
  if (conIa && comprobante.pedidoId) {
    void razonarRenglonesDudosos(prisma, {
      grupoId,
      localId,
      pedidoId: comprobante.pedidoId,
      comprobanteId: comprobante.id,
    });
  }

  return { agrupacion, siembra };
}
