// lib/compras-proveedor/comprobante/vinculo.js
//
// A QUÉ PRODUCTO CORRESPONDE CADA LÍNEA DE LA FACTURA.
//
// ── LA CASCADA, Y POR QUÉ ESE ORDEN ────────────────────────────────────────
//
// 1. CÓDIGO DEL PROVEEDOR — la factura de DYSSA trae "Cód Art" (010027, 010193…)
//    y `ProductoCodigoProveedor` guarda exactamente eso, con su índice único por
//    grupo y proveedor. Es el único vínculo que NO es una interpretación: el
//    proveedor y nosotros estamos hablando del mismo código.
//
// 2. ALIAS POR DESCRIPCIÓN — el texto crudo que alguien ya vinculó antes, en
//    `descripcionProveedor`. Es lo que hace que la segunda factura del mismo
//    proveedor salga sola.
//
// 3. EL UNIVERSO DEL PROVEEDOR — los productos que se le compran a ese
//    proveedor. Se busca por texto acá antes que en todo el ERP porque un
//    "AMARGO OBRERO" del proveedor de bebidas es mucho más probable que uno
//    homónimo de otro rubro.
//
// 4. TODO EL ERP — la última red. Puede traer al producto correcto de un
//    proveedor nuevo, pero también al equivocado, así que de acá NUNCA se
//    vincula solo.
//
// ── LO QUE SE VINCULA SOLO Y LO QUE PREGUNTA ───────────────────────────────
//
// En recepción SOLO se vincula automáticamente por código exacto o alias
// exacto. El importador de borradores puede habilitar, de forma explícita, la
// escalera por terminación única: ese flujo muestra el origen en pantalla y
// aprende el vínculo confirmado para el proveedor.
//
// El motivo es concreto: un vínculo equivocado no se ve. La línea queda al lado
// de un producto plausible, alguien acepta el precio, y el costo entra en el
// producto que no era. Un texto parecido no alcanza para eso — "GANCIA LIMA ONE
// 3.5" y "GANCIA LIMA 3.5" pueden ser el mismo producto o dos presentaciones
// distintas, y la diferencia vale una factura.
//
// Por eso lo fuzzy SUGIERE y no decide. Es la misma línea que separa la
// conciliación automática de la revisión humana en el módulo de listas.
//
// ── EL ALIAS SE ESCRIBE AL VINCULAR A MANO ─────────────────────────────────
//
// Cada vez que alguien vincula un nombre, ese texto queda en
// `descripcionProveedor`. Es lo único que hace que el trabajo manual de hoy
// ahorre trabajo mañana: sin eso, la misma factura del mes que viene vuelve a
// pedir las mismas veinte decisiones.

import { normalizarTexto } from "@/lib/productos/busquedaFuzzyProducto";
import { palabrasSignificativas, rankearPorPalabras } from "@/lib/proveedores/identidad/tokensDeProducto";
import { normalizarCodigo } from "@/lib/proveedores/listas/normalizarCodigo";
import { DESEMPATE, desempatarCodigoYTexto, parDeTextoQueContradice, problemaDelDesempate } from "@/lib/proveedores/identidad/codigoCompartido";
import { buscarCandidatosDeProveedor, MOTIVO_CANDIDATO } from "@/lib/proveedores/identidad/motorCandidatos";
import { precioCuadra } from "@/lib/compras-proveedor/comprobante/precioCuadra";
import { surtidoDeLaLinea } from "@/lib/compras-proveedor/comprobante/surtido";
import {
  TIPO_COINCIDENCIA,
  esCoincidenciaPorSufijo,
  indexarCodigosProveedor,
  macheePorCodigo,
} from "@/lib/proveedores/listas/conciliarLista";

export const ORIGEN_VINCULO = Object.freeze({
  CODIGO_PROVEEDOR: "CODIGO_PROVEEDOR",
  CODIGO_APROXIMADO: "CODIGO_APROXIMADO",
  ALIAS_DESCRIPCION: "ALIAS_DESCRIPCION",
  /// Sugerido entre las líneas DEL PEDIDO que se está conciliando. Es el
  /// universo chico —34 líneas contra 2.366 fichas— y el que casi siempre tiene
  /// la respuesta: se está recibiendo lo que se pidió.
  LINEA_DEL_PEDIDO: "LINEA_DEL_PEDIDO",
  UNIVERSO_PROVEEDOR: "UNIVERSO_PROVEEDOR",
  ERP_COMPLETO: "ERP_COMPLETO",
  SIN_CANDIDATOS: "SIN_CANDIDATOS",
  /// El código o el texto del renglón es un SURTIDO del proveedor
  /// (`surtido.js`): no se ata a ninguna variedad, se divide. Las candidatas
  /// son sus variedades.
  SURTIDO: "SURTIDO",
});

/** Qué se le dice a quien mira la pantalla, por origen. */
export const TEXTO_ORIGEN = Object.freeze({
  [ORIGEN_VINCULO.CODIGO_PROVEEDOR]: "Vinculado por el código del proveedor",
  [ORIGEN_VINCULO.CODIGO_APROXIMADO]: "Vinculado por la terminación del código del proveedor",
  [ORIGEN_VINCULO.ALIAS_DESCRIPCION]: "Vinculado por un nombre que ya se había asociado antes",
  [ORIGEN_VINCULO.LINEA_DEL_PEDIDO]:
    "Está en el pedido que estás recibiendo. Confirmalo vos.",
  [ORIGEN_VINCULO.UNIVERSO_PROVEEDOR]:
    "Sugerido entre los productos que se le compran a este proveedor. Confirmalo vos.",
  [ORIGEN_VINCULO.ERP_COMPLETO]:
    "Sugerido de todo el catálogo, fuera de lo que se le compra a este proveedor. Miralo bien antes de confirmar.",
  [ORIGEN_VINCULO.SIN_CANDIDATOS]:
    "No se encontró ningún producto parecido. Buscalo a mano, o crealo si es nuevo.",
  [ORIGEN_VINCULO.SURTIDO]:
    "Este renglón es un surtido de varias variedades: hay que dividirlo, diciendo cuántas vinieron de cada una.",
});

/** Los únicos orígenes que vinculan sin preguntar. */
export const ORIGENES_AUTOMATICOS = Object.freeze([
  ORIGEN_VINCULO.CODIGO_PROVEEDOR,
  ORIGEN_VINCULO.ALIAS_DESCRIPCION,
]);

export function esAutomatico(origen) {
  return ORIGENES_AUTOMATICOS.includes(origen);
}

/** Cuántas sugerencias se ofrecen. Más que esto es una lista, no una sugerencia. */
export const MAX_SUGERENCIAS = 5;

/**
 * Busca a qué producto corresponde una línea leída.
 *
 * TODO ENTRA POR PARÁMETRO: los vínculos, el universo del proveedor y el
 * catálogo. Así el criterio se puede ejercer sin base, que es lo que permite
 * probarlo contra las líneas reales de las dos facturas.
 *
 * @param {object} linea               { codigoProveedor, descripcion }
 * @param {Array}  vinculos            filas de ProductoCodigoProveedor de ESE proveedor
 * @param {Array}  universoProveedor   [{ productoBaseId, nombre }] que se le compran
 * @param {Array}  catalogo            [{ productoBaseId, nombre }] de todo el ERP
 */
export function buscarCandidatos({
  linea,
  vinculos = [],
  lineasDelPedido = [],
  universoProveedor = [],
  catalogo = [],
  permitirCodigoAproximado = false,
  // Ver el escalón 3: solo quien va a guardar el vínculo lo enciende.
  pedidoVinculaSolo = false,
  // `{ importe, cantidad }` del renglón del papel, para el control de precio.
  precio = null,
  variacionPct = null,
  // `(productoBaseId) → [{ precioCosto, factorPack }]`: la lista del proveedor y
  // el último costo de ese producto, para el desempate entre código y texto.
  referenciasDe = null,
  // Filas de `CodigoProveedorSurtido` de ESE proveedor (`surtido.js`).
  surtidos = [],
} = {}) {
  const codigo = normalizarCodigo(linea?.codigoProveedor);
  const texto = String(linea?.descripcion ?? "").trim();
  const textoNorm = normalizarTexto(texto);

  // ── 0. UN SURTIDO NO SE ATA A UNA VARIEDAD ────────────────────────────
  //
  // Antes que el código: si este código o este texto ya se dividió una vez
  // entre varias variedades, atarlo hoy a una sola cargaría el renglón entero
  // a un sabor. Vuelve sin vínculo, para dividir, con las variedades.
  const surtido = surtidoDeLaLinea({ linea, surtidos });
  if (surtido) {
    return armar(
      ORIGEN_VINCULO.SURTIDO,
      (surtido.candidatos ?? []).map((id) => ({ productoBaseId: Number(id), nombre: null, puntaje: null, vinculoId: null })),
      { codigo, texto, surtidoId: surtido.id ?? null, problema: TEXTO_ORIGEN[ORIGEN_VINCULO.SURTIDO] }
    );
  }
  // ── EL CÓDIGO Y EL TEXTO DICEN PRODUCTOS DISTINTOS (2026-11-18) ────────
  //
  // Un par de texto de ESTE nombre que apunta a otro producto que el código:
  // gana el que concuerda en precio con el renglón; los dos o ninguno, queda
  // para revisar con los dos a la vista (`codigoCompartido.js`). Devuelve null
  // si no hay contradicción, y el código sigue su camino.
  const concuerda = (id) =>
    (typeof referenciasDe === "function" ? referenciasDe(id) ?? [] : []).some((ref) => precioCuadra({ precio, linea: ref, variacionPct }));
  const desempatarConElTexto = (delCodigo) => {
    const delTexto = parDeTextoQueContradice({ texto, vinculos, productoDelCodigo: delCodigo.productoBaseId });
    if (!delTexto) return null;
    const gana = desempatarCodigoYTexto({ productoDelCodigo: delCodigo.productoBaseId, productoDelTexto: delTexto.productoBaseId, concuerda });
    if (gana === DESEMPATE.CODIGO) return null;
    if (gana === DESEMPATE.TEXTO) return armar(ORIGEN_VINCULO.ALIAS_DESCRIPCION, [candidatoDeVinculo(delTexto)], { codigo, texto });
    const a = candidatoDeVinculo(delCodigo);
    const b = candidatoDeVinculo(delTexto);
    return armar(ORIGEN_VINCULO.SIN_CANDIDATOS, [a, b], {
      codigo,
      texto,
      problema: problemaDelDesempate({ codigo, nombreDelCodigo: a.nombre, nombreDelTexto: b.nombre }),
    });
  };
  // ── EL CÓDIGO DE BARRAS QUE SOLO COMPARTE LA TERMINACIÓN, SUGERIDO ─────
  //
  // SCHNEIDER 710 cc x 24 (2737378282828) contra 361 LATA X24 (2837737282828):
  // `macheePorSufijo` no lo vincula y lo devuelve aparte. No corta la cascada
  // —un alias confirmado o el nombre exacto del pedido pueden vincular igual—:
  // si nada vincula, va primero entre lo que se ofrece.
  let sugeridoPorCodigo = null;
  const conSugeridoPorCodigo = (r) => {
    if (!sugeridoPorCodigo || r.vinculoAutomatico) return r;
    const sug = candidatoDeVinculo(sugeridoPorCodigo);
    const resto = (r.candidatos ?? []).filter((c) => Number(c.productoBaseId) !== Number(sug.productoBaseId));
    return armar(ORIGEN_VINCULO.CODIGO_APROXIMADO, [sug, ...resto].slice(0, MAX_SUGERENCIAS), {
      codigo,
      texto,
      ...(r.problema ? { problema: r.problema } : {}),
    });
  };

  // ── 1. El código. Es el único que no interpreta nada ──────────────────
  if (codigo) {
    if (permitirCodigoAproximado) {
      const porEscalera = macheePorCodigo(indexarCodigosProveedor(vinculos), {
        codigoCrudo: linea?.codigoProveedor,
        codigoNormalizado: codigo,
      });
      if (porEscalera.candidatos.length === 1) {
        // Un código compartido entre variantes: el par de texto de ESTE nombre,
        // si apunta a otro producto, se desempata por precio.
        const desempate = desempatarConElTexto(porEscalera.candidatos[0]);
        if (desempate) return desempate;
        // Sin ceros iniciales es el MISMO código (000535 del papel, 535 de la
        // lista que pasó por Excel): se dice "por el código", no "por la
        // terminación", que es la escalera de Arcor (2026-12-10).
        const origen = porEscalera.tipo === TIPO_COINCIDENCIA.CODIGO_INTERNO ||
          porEscalera.tipo === TIPO_COINCIDENCIA.CODIGO_INTERNO_SIN_CEROS
          ? ORIGEN_VINCULO.CODIGO_PROVEEDOR
          : ORIGEN_VINCULO.CODIGO_APROXIMADO;
        return armar(origen, [candidatoDeVinculo(porEscalera.candidatos[0])], {
          // Solo el importador de borradores habilita esta escalera. Recepción
          // no la pide y conserva su contrato: allí solo código y alias exactos
          // vinculan sin preguntar.
          //
          // Un código de barras que solo comparte la terminación ya no llega
          // acá: `macheePorSufijo`, la misma función de Listas, no lo vincula
          // y lo deja en `sugeridoPorTerminacion` (Emanuel, 2026-11-07).
          automatico: true,
          codigo,
          texto,
          sufijoDigitos: esCoincidenciaPorSufijo(porEscalera.tipo)
            ? porEscalera.sufijoDigitos
            : null,
        });
      }
      if (porEscalera.sugeridoPorTerminacion) sugeridoPorCodigo = porEscalera.sugeridoPorTerminacion;
      if (porEscalera.tipo === TIPO_COINCIDENCIA.AMBIGUA) {
        return armar(
          ORIGEN_VINCULO.SIN_CANDIDATOS,
          porEscalera.candidatos.map(candidatoDeVinculo),
          {
            codigo,
            texto,
            problema: `El código ${codigo} coincide con más de un producto. Elegí cuál corresponde.`,
          }
        );
      }
    }
    const porCodigo = vinculos.filter((v) => v?.activo !== false && normalizarCodigo(v?.codigoInterno) === codigo);
    if (porCodigo.length === 1) {
      const desempate = desempatarConElTexto(porCodigo[0]);
      if (desempate) return desempate;
      return armar(ORIGEN_VINCULO.CODIGO_PROVEEDOR, [candidatoDeVinculo(porCodigo[0])], { codigo, texto });
    }
    // Dos vínculos activos con el mismo código es un dato roto, no una duda:
    // el índice único lo impide, así que si pasa hay que mirarlo, no elegir.
    if (porCodigo.length > 1) {
      return armar(ORIGEN_VINCULO.SIN_CANDIDATOS, [], {
        codigo,
        texto,
        problema: `Hay ${porCodigo.length} productos vinculados al código ${codigo} de este proveedor.`,
      });
    }
  }

  // ── 2. El alias por descripción ───────────────────────────────────────
  if (textoNorm) {
    const porAlias = vinculos.filter(
      (v) => v?.activo !== false && v?.descripcionProveedor && normalizarTexto(v.descripcionProveedor) === textoNorm
    );
    if (porAlias.length === 1) {
      return armar(ORIGEN_VINCULO.ALIAS_DESCRIPCION, [candidatoDeVinculo(porAlias[0])], { codigo, texto });
    }
    if (porAlias.length > 1) {
      // El mismo texto vinculado a dos productos distintos: alguien se
      // equivocó antes. Se ofrecen los dos y decide una persona.
      return conSugeridoPorCodigo(armar(ORIGEN_VINCULO.UNIVERSO_PROVEEDOR, porAlias.map(candidatoDeVinculo), {
        codigo,
        texto,
        problema: "Ese mismo nombre está vinculado a más de un producto. Elegí cuál corresponde.",
      }));
    }
  }

  // ── 3 y 4. El texto, primero en el universo del proveedor ─────────────
  if (!texto) return conSugeridoPorCodigo(armar(ORIGEN_VINCULO.SIN_CANDIDATOS, [], { codigo, texto }));

  // ── 3. LAS LÍNEAS DEL PEDIDO, PRIMERO ────────────────────────────────
  //
  // Se está conciliando una factura CONTRA UN PEDIDO. Ese pedido tiene 34
  // líneas y el catálogo 2.366 fichas: buscar en el grande cuando el chico
  // casi siempre tiene la respuesta es lo que producía candidatos absurdos
  // —"CHESTERFIELD 10 CONV" ofrecía Lucky 20, ALA POLVO y ARCOR BATATA—.
  //
  // Y no es solo cuestión de tamaño: lo que está en el pedido es lo que se
  // ENCARGÓ, así que la probabilidad de que la línea de la factura sea una de
  // esas es altísima. Por eso además se dice aparte en la pantalla: "está en tu
  // pedido" no es lo mismo que "existe en el catálogo".
  //
  // ── Y CON NOMBRE Y PRECIO, EL PEDIDO VINCULA SOLO ─────────────────────
  //
  // Mauro #298 (2026-10-26): 10 de 19 quedaban "sin vincular" teniendo el
  // producto en el pedido. Si quien llama lo pide —`pedidoVinculaSolo`, que
  // nunca vale en un pedido nacido de la factura: ahí el precio se compararía
  // contra sí mismo— se vincula sin preguntar cuando el nombre del papel es
  // EXACTAMENTE el de UNA línea del pedido y el precio le cuadra, por unidad o
  // por bulto. El parecido ya no alcanza (2026-11-06, Fuxi Uva atado a
  // "marlboro 20 comun"): sigue siendo sugerencia, como siempre.
  if (pedidoVinculaSolo) {
    const elegida = lineaDelPedidoPorNombreYPrecio({ texto, lineasDelPedido, precio, variacionPct });
    if (elegida) {
      return armar(
        ORIGEN_VINCULO.LINEA_DEL_PEDIDO,
        [{ productoBaseId: elegida.productoBaseId, nombre: elegida.nombre ?? null, puntaje: null }],
        { codigo, texto, automatico: true, pedidoDetalleId: elegida.id }
      );
    }
  }
  // ── EL PEDIDO Y EL PROVEEDOR, EN UNA SOLA LISTA ──────────────────────
  //
  // Antes el pedido cortaba la cascada en cuanto traía algo. "PRITTY LIMON 2250
  // CC X 6 UNI" (A 0016-00030115) ofrecía solo PRITTY 1L, que estaba en el
  // pedido, con PRITTY 2.25L esperando en el universo de Pritty sin que nadie
  // lo mirara. Ahora compiten juntos: el pedido solo desempata, y DESPUÉS de la
  // medida (`rankearPorPalabras`). Cada candidato dice si es del pedido, y el
  // origen de la fila es el del primero.
  const juntos = sugerir(
    [...(Array.isArray(lineasDelPedido) ? lineasDelPedido : []).map((d) => ({ ...d, delPedido: true })), ...universoProveedor],
    texto
  );
  if (juntos.length) {
    const origen = juntos[0].delPedido ? ORIGEN_VINCULO.LINEA_DEL_PEDIDO : ORIGEN_VINCULO.UNIVERSO_PROVEEDOR;
    return conSugeridoPorCodigo(armar(origen, juntos, { codigo, texto }));
  }

  const enTodo = sugerir(catalogo, texto);
  if (enTodo.length) return conSugeridoPorCodigo(armar(ORIGEN_VINCULO.ERP_COMPLETO, enTodo, { codigo, texto }));

  return conSugeridoPorCodigo(armar(ORIGEN_VINCULO.SIN_CANDIDATOS, [], { codigo, texto }));
}

/**
 * LA LÍNEA DEL PEDIDO QUE ES ESTE RENGLÓN, POR NOMBRE Y POR PRECIO, o null.
 *
 * El nombre lo decide el motor compartido de facturas, boletas y listas
 * (`buscarCandidatosDeProveedor`), y SOLO vale su nombre exacto: el aproximado,
 * por fuerte que sea, nunca vincula solo (ver abajo). El precio filtra: el del papel por unidad tiene que cuadrar con el costo de la
 * línea por unidad o por bulto (`precioCuadra`). Vincula solo si al final queda
 * EXACTAMENTE una línea del pedido; dos líneas del mismo producto con el mismo
 * precio no se adivinan.
 */
export function lineaDelPedidoPorNombreYPrecio({ texto, lineasDelPedido = [], precio = null, variacionPct = null } = {}) {
  const lineas = (Array.isArray(lineasDelPedido) ? lineasDelPedido : []).filter((d) => d?.productoBaseId);
  if (!texto || !lineas.length) return null;
  const motor = buscarCandidatosDeProveedor({
    textoLeido: texto,
    productos: lineas,
    obtenerNombre: (d) => d?.nombre ?? "",
    obtenerId: (d) => d?.productoBaseId,
  });
  // ── SOLO EL NOMBRE EXACTO (Emanuel, 2026-11-06) ─────────────────────────
  //
  // Antes también valía el aproximado del motor por encima de su umbral, y así
  // "MARLBORO 20 XL FUXI UVA" se vinculó solo a "marlboro 20 comun": la marca y
  // el 20 le daban 119 puntos, las variantes que faltan apenas descontaban, y el
  // precio de la caja (6.200 × 10) cuadraba con el bulto pedido. Otro producto,
  // atado solo. La regla: por nombre parecido NUNCA se vincula solo. Lo
  // parecido sigue apareciendo como sugerencia, abajo, para que alguien elija.
  const porNombre = new Set(
    motor.motivo === MOTIVO_CANDIDATO.NOMBRE_EXACTO && motor.elegido ? [Number(motor.elegido.productoBaseId)] : []
  );
  const quedan = lineas.filter(
    (d) => porNombre.has(Number(d.productoBaseId)) && precioCuadra({ precio, linea: d, variacionPct })
  );
  return quedan.length === 1 ? quedan[0] : null;
}

// `precioCuadra` vive en su archivo desde el 2026-11-18 (la usan también las
// listas, para el desempate entre código y texto); se sigue exportando de acá.
export { precioCuadra };

/**
 * Las sugerencias por texto: SOLO las que comparten una palabra significativa.
 *
 * ── POR QUÉ SE FUERON EL LITERAL Y EL FUZZY ───────────────────────────────
 *
 * Antes iban tres rankeadores en fila —literal, por palabras, fuzzy— y cada
 * uno rellenaba lo que el anterior no había llenado. "PRITTY LIMON 1000 X 9
 * UNID." contra un pedido de LIVRA 1.5L PERA, LIVRA 1.5L MANZANA y SODA SALDAN
 * SIFON ofrecía los tres: los LIVRA porque el "1" de "1.5L" contaba como
 * prefijo de "1000", y la soda porque el fuzzy veía "limon" a dos letras de
 * "sifon". Ninguno comparte una palabra con el papel, y el escalón del pedido,
 * al no volver vacío, cortaba la cascada antes de mirar al proveedor.
 *
 * Ahora entra solo lo que `rankearPorPalabras` puntúa, y ese puntaje sale
 * únicamente de palabras significativas. Si un escalón no tiene ninguno, vuelve
 * vacío y la cascada sigue al siguiente. Lo que sale de acá siempre requiere
 * que alguien confirme.
 */
function sugerir(items, texto, max = MAX_SUGERENCIAS) {
  if (!Array.isArray(items) || !items.length || !texto) return [];
  const opciones = { getNombre: (i) => i?.nombre || "", preferir: (i) => i?.delPedido === true };

  const vistos = new Set();
  const salida = [];
  for (const { item, score } of rankearPorPalabras(items, texto, opciones)) {
    // SOLO `productoBaseId`. Antes caía a `item.id` si faltaba, y eso es una
    // trampa desde que la cascada mira las líneas del pedido: ahí `id` es el
    // del DETALLE del pedido, no el del producto. Un detalle cuyo producto no
    // tiene base habría producido un candidato con un id ajeno, y vincular
    // habría atado la línea al producto equivocado — que es exactamente el
    // error que no se ve, porque queda al lado de un nombre plausible.
    const id = item?.productoBaseId ?? null;
    if (!id || vistos.has(id)) continue;
    vistos.add(id);
    // El mismo producto en el pedido y en el universo sale una vez: empatan en
    // todo menos en `preferir`, así que el que queda es el del pedido.
    salida.push({ productoBaseId: id, nombre: item?.nombre ?? null, puntaje: score, delPedido: item?.delPedido === true });
    if (salida.length >= max) break;
  }
  return salida;
}

/** Cuántos candidatos ve la IA por renglón dudoso (Emanuel, 2026-11-07). */
export const MAX_CANDIDATOS_IA = 8;

/**
 * LOS CANDIDATOS QUE VE LA IA PARA UN RENGLÓN DUDOSO, en orden: los que ya
 * trae la fila (`incluir`: el vinculado y lo que sugirió la cascada), después
 * el pedido y el proveedor, después el catálogo. Con la misma `sugerir` de la
 * cascada, sin un ranking nuevo al lado. Hasta `MAX_CANDIDATOS_IA`, sin
 * repetir producto. Devuelve los `productoBaseId`.
 */
export function candidatosParaLaIa({ texto, incluir = [], lineasDelPedido = [], universoProveedor = [], catalogo = [], max = MAX_CANDIDATOS_IA } = {}) {
  const ids = [];
  const sumar = (id) => {
    const n = Number(id);
    if (Number.isInteger(n) && n > 0 && !ids.includes(n) && ids.length < max) ids.push(n);
  };
  for (const id of incluir) sumar(id);
  const delProveedor = sugerir(
    [...(Array.isArray(lineasDelPedido) ? lineasDelPedido : []).map((d) => ({ ...d, delPedido: true })), ...universoProveedor],
    texto,
    max
  );
  for (const c of delProveedor) sumar(c.productoBaseId);
  for (const c of sugerir(catalogo, texto, max)) sumar(c.productoBaseId);
  return ids;
}

/**
 * QUÉ QUEDA ESCRITO EN "BUSCAR OTRO…" CUANDO LA CASCADA NO TRAJO NADA.
 *
 * Las palabras significativas del papel, nada más: "PRITTY LIMON 1000 X 9
 * UNID." → "PRITTY LIMON". Con el número y la medida adentro, el buscador no
 * encontraría ni al producto correcto.
 */
export function textoParaBuscarAMano(texto) {
  return palabrasSignificativas(texto).join(" ").toUpperCase();
}

function candidatoDeVinculo(v) {
  return {
    productoBaseId: v.productoBaseId,
    nombre: v.nombre ?? v.productoBase?.nombre ?? null,
    puntaje: null,
    vinculoId: v.id ?? null,
  };
}

function armar(origen, candidatos, extra = {}) {
  const { automatico = false, ...datosExtra } = extra;
  const auto = (automatico || esAutomatico(origen)) && candidatos.length === 1;
  return {
    origen,
    texto: TEXTO_ORIGEN[origen],
    candidatos,
    // Solo uno y con una política automática explícita. Recepción conserva el
    // contrato estricto; el importador puede sumar la terminación única.
    vinculoAutomatico: auto ? candidatos[0] : null,
    requiereDecision: !auto,
    ...datosExtra,
  };
}

// ── LA LÍNEA DEL PEDIDO QUE LE CORRESPONDE ─────────────────────────────────

/**
 * Cuál de las líneas del pedido es la de este producto.
 *
 * Es determinista: se busca el detalle cuyo producto coincide. No hay nada que
 * adivinar acá, y por eso no se ofrece ninguna sugerencia parecida.
 *
 * Puede no haber ninguna —el proveedor facturó algo que no estaba pedido— y eso
 * NO es un error: es información que la pantalla tiene que mostrar. Se
 * distingue del caso "hay varias", que sí es raro y necesita a alguien.
 */
export function lineaDelPedido({ productoBaseId, detalles = [] } = {}) {
  if (!productoBaseId) return { detalle: null, motivo: "SIN_PRODUCTO" };
  const coinciden = (Array.isArray(detalles) ? detalles : []).filter(
    (d) => Number(d?.productoBaseId) === Number(productoBaseId)
  );
  if (coinciden.length === 1) return { detalle: coinciden[0], motivo: null };
  if (coinciden.length === 0) return { detalle: null, motivo: "NO_ESTABA_PEDIDO" };
  return { detalle: null, motivo: "VARIAS_LINEAS", cuantas: coinciden.length };
}

/**
 * A QUÉ LÍNEA DEL PEDIDO PERTENECE ESTA LÍNEA DE COMPROBANTE. UN SOLO CRITERIO.
 *
 * ── POR QUÉ EXISTE ESTA FUNCIÓN ───────────────────────────────────────────
 *
 * La regla —si la columna está, manda; si no, se deduce por producto— estaba
 * escrita adentro de `analisisDeComprobante`, que es lo que alimenta la
 * pantalla. La ruta de aceptar un precio NO la usaba: leía la columna y nada
 * más. Y como la pantalla nunca manda `pedidoDetalleId` al vincular, esa
 * columna está SIEMPRE en nulo —medido en producción el 2026-09-20: 21 líneas
 * de comprobante, 4 vinculadas, 0 con la columna—, así que aceptar un precio
 * devolvía "la línea no está asociada a ninguna línea del pedido" en el 100 %
 * de los casos, mientras la fila de al lado mostraba perfectamente su línea de
 * pedido porque la deducía.
 *
 * Dos criterios para el mismo hecho: uno que se ve y otro que decide. Esta
 * función es el único, y la llaman los dos.
 *
 * ── LA COLUMNA SIGUE MANDANDO CUANDO ESTÁ, Y NO ES UN DETALLE ─────────────
 *
 * Volver a deducir sobre una línea que alguien ya eligió a mano podría dar otra
 * —el caso de un pedido con varias líneas del mismo producto— y pisar en
 * silencio la elección de una persona. Por eso el orden es ése y no el
 * contrario.
 */
export function resolverLineaDelPedido({ linea, productoBaseId, detalles = [] } = {}) {
  const guardada = Number(linea?.pedidoDetalleId) > 0 ? Number(linea.pedidoDetalleId) : null;
  if (guardada) {
    const detalle = (Array.isArray(detalles) ? detalles : []).find((d) => d?.id === guardada) ?? null;
    // La guardada apunta a una línea que ya no está: se dice, no se deduce otra.
    // Deducir acá taparía un pedido al que le borraron la línea.
    return detalle ? { detalle, motivo: null } : { detalle: null, motivo: "NO_ESTABA_PEDIDO" };
  }
  return lineaDelPedido({ productoBaseId, detalles });
}

export const TEXTO_MOTIVO_PEDIDO = Object.freeze({
  SIN_PRODUCTO: "Todavía no se sabe qué producto es.",
  NO_ESTABA_PEDIDO:
    "El proveedor facturó este producto y no estaba en el pedido. Puede ser un agregado: revisalo.",
  VARIAS_LINEAS:
    "El pedido tiene más de una línea de este producto. Elegí a cuál corresponde lo facturado.",
});

// ── EL ALIAS QUE SE ESCRIBE AL VINCULAR ────────────────────────────────────

/**
 * Qué guardar en `ProductoCodigoProveedor` cuando alguien vincula a mano.
 *
 * Devuelve la intención, no escribe: quien escribe es la ruta, en su
 * transacción.
 *
 * EL CÓDIGO MANDA SOBRE LA DESCRIPCIÓN. Si la factura trae código, la fila se
 * identifica por ese código —es la clave única del modelo— y la descripción
 * viaja como dato. Si NO trae código, se guarda igual usando el texto
 * normalizado como código: sin fila no hay alias, y sin alias la próxima
 * factura vuelve a preguntar lo mismo.
 */
export function aliasAEscribir({ linea, productoBaseId, grupoId, proveedorId } = {}) {
  const codigo = normalizarCodigo(linea?.codigoProveedor);
  const descripcion = String(linea?.descripcion ?? "").trim() || null;

  if (!productoBaseId || !grupoId || !proveedorId) return null;
  // Sin código NI descripción no hay con qué reconocerlo la próxima vez.
  if (!codigo && !descripcion) return null;

  return {
    grupoId,
    proveedorId,
    productoBaseId,
    codigoInterno: codigo || `TXT:${normalizarTexto(descripcion).slice(0, 60)}`,
    descripcionProveedor: descripcion,
    // Queda registrado que lo eligió una persona. La columna existe para poder
    // revocar los deducidos sin tocar los humanos.
    origenAlta: "VINCULACION_MANUAL",
    activo: true,
  };
}
