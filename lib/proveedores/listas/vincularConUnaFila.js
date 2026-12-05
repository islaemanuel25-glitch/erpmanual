// ATAR UN PRODUCTO DEL CATÁLOGO A UN RENGLÓN DE ESTA LISTA.
//
// ── POR QUÉ ESTE MÓDULO EXISTE ─────────────────────────────────────────────
//
// Porque hay DOS pantallas que hacen exactamente esto y llegan desde lados
// distintos:
//
//   «No es este producto»   una fila de la lista está atada al producto
//                           equivocado, y hay que moverla al renglón correcto.
//   «Buscarlo en la lista»  un producto del catálogo no apareció en la lista, y
//                           casi siempre es porque el código guardado está mal:
//                           el renglón está, con otro nombre y otro código.
//
// Son dos preguntas y dos pantallas, pero UNA sola operación: desactivar el
// código viejo, guardar el de la fila elegida, y volver a conciliar ese renglón.
// Escribir la segunda al lado de la primera sería la copia que el CLAUDE.md
// prohíbe, y lo que se separaría el día que una cambie es qué código queda
// guardado para un producto — o sea qué costo se le escribe el mes que viene.
//
// ── LA DIFERENCIA ENTRE LAS DOS, QUE ES LA ÚNICA ───────────────────────────
//
// Desde «No es este producto» hay un renglón VIEJO que queda libre. Desde
// «Buscarlo en la lista» no hay ninguno: el producto no estaba en ningún renglón,
// que es justamente el problema. Por eso `filaVieja` es opcional y no un
// parámetro más que haya que inventarle un valor.
//
// Módulo con Prisma solo en las funciones que escriben; las que deciden son puras
// y se pueden probar sin base.

import { palabrasDelNombre, parecidoDePalabras, tamanoDelNombre, mismaMarca } from "./conciliarLista.js";
import { clavesDeCodigo } from "./normalizarCodigo.js";
import { ESTADO_LINEA } from "./estados.js";
import { ORIGEN_ALTA_VINCULO } from "./vinculacion.js";
// El normalizador de texto del ERP, el mismo que usa `vincular`: si el vínculo
// nuevo guardara la descripción normalizada con otras reglas, no participaría de
// la misma búsqueda que los demás.
import { normalizarTexto } from "../../productos/busquedaFuzzyProducto.js";
import { localPropietarioDelCosto } from "../../productos/propiedadCosto.js";

/** Cuántas candidatas se ofrecen. Más que esto no se lee en un teléfono. */
export const TOPE_CANDIDATAS = 30;

const numero = (v) => (v === null || v === undefined ? null : Number(v));

/**
 * LAS FILAS DE LA LISTA, ORDENADAS POR PARECIDO AL NOMBRE DEL PRODUCTO.
 *
 * ── CONTRA QUÉ SE COMPARA, Y POR QUÉ IMPORTA ──────────────────────────────
 *
 * Contra el nombre DEL PRODUCTO que la persona está mirando, no contra la
 * descripción del renglón que hoy tiene: esa es justamente la que se sospecha
 * equivocada. Es lo que hace que "ala 800 lavado total con bica" encuentre
 * "ALA PVO LAV MANO C BICARBONATO 24X800".
 *
 * El parecido se le pregunta a `parecidoNombre`, la misma función con la que el
 * motor sugiere por nombre. Escribir acá otra medida haría que la pantalla
 * ordenara distinto de como sugiere el motor sobre los mismos dos nombres.
 *
 * @param filas             las filas de la importación, ya traídas de la base
 * @param nombreDelProducto el nombre de la ficha del catálogo
 * @param productoBaseId    para saber cuáles están tomadas por OTRO producto
 * @param filaActualId      la que está ahora, si se viene de «No es este
 *                          producto». Null desde «Buscarlo en la lista».
 */
export function candidatasConPuntaje({
  filas = [],
  nombreDelProducto = "",
  productoBaseId = null,
  filaActualId = null,
} = {}) {
  // El renglón compara con su tamaño de presentación si su nombre no dice uno
  // (`palabrasDelNombre`); es la misma cuenta de `parecidoNombre`.
  const delProducto = palabrasDelNombre(nombreDelProducto);
  const tamanoDelProducto = tamanoDelNombre(delProducto);
  const conPuntaje = filas.map((c) => {
    const delRenglon = palabrasDelNombre(c.descripcionProveedor ?? "", { contenidoMl: c.contenidoMl });
    return {
      ...c,
      puntaje: parecidoDePalabras(delProducto, delRenglon),
      grupo: grupoPorTamano(tamanoDelProducto, tamanoDelNombre(delRenglon)),
      // Para ordenar adentro de cada grupo: el parecido de los nombres sin la
      // condición del tamaño. Con ella, todos los de otro tamaño darían cero y
      // quedarían en el orden del archivo, no en el de parecido.
      parecidoDelNombre: parecidoDePalabras(sinTamano(delProducto), sinTamano(delRenglon)),
    };
  });
  // ── PRIMERO LOS DEL MISMO TAMAÑO (Carozo, 2026-10-31) ─────────────────────
  //
  // Si el nombre del producto dice su tamaño ("Estancia Malbec 1.125ml" →
  // 1125 ml), van primero los renglones de ese tamaño, después los que no dicen
  // ninguno y al final los de otro tamaño. Adentro de cada grupo, por parecido,
  // como antes. Sin tamaño en el nombre del producto, todos son un solo grupo y
  // el orden es el de siempre.
  conPuntaje.sort((a, b) => a.grupo - b.grupo || b.parecidoDelNombre - a.parecidoDelNombre);

  return conPuntaje.slice(0, TOPE_CANDIDATAS).map((c) => ({
    id: c.id,
    // Viaja para que la sugerencia de la tarjeta (`sugerenciaDeRenglon`) mida
    // con el mismo número con que esta lista se ordenó.
    puntaje: c.puntaje,
    codigo: c.codigoCrudo,
    descripcion: c.descripcionProveedor,
    unidad: c.unidadProveedor,
    cantidad: c.unidadesPorBulto,
    // El tamaño de la presentación ("6X750" → 750): la hoja lo muestra al lado
    // del precio (`presentacionDelRenglon`). Null si no se leyó.
    contenidoMl: c.contenidoMl ?? null,
    precio: numero(c.precioConIva),
    // ── SI YA ESTÁ TOMADA POR OTRO PRODUCTO, SE DICE ─────────────────────
    //
    // Elegir una fila que ya es de otro producto no es un error —puede ser que
    // ESE sea el mal vinculado— pero la persona tiene que verlo antes de
    // decidir, no después.
    tomadaPor:
      c.productoBaseId && c.productoBaseId !== productoBaseId
        ? c.productoBase?.nombre ?? null
        : null,
    laQueEstaba: filaActualId !== null && c.id === filaActualId,
  }));
}

/** 0 mismo tamaño, 1 alguno de los dos no lo dice, 2 tamaños distintos. */
export function grupoPorTamano(tamanoDelProducto, tamanoDelRenglon) {
  if (!tamanoDelProducto || !tamanoDelRenglon) return 1;
  return tamanoDelProducto === tamanoDelRenglon ? 0 : 2;
}

/** Las palabras sin el tamaño. */
function sinTamano(palabras) {
  return new Set([...palabras].filter((p) => tamanoDelNombre([p]) === null));
}

/**
 * EL TAMAÑO QUE ESCRIBE QUIEN BUSCA: "1125", "1.125", "750", "1.125ml" → ml.
 *
 * Con la misma normalización que el emparejado (`nombreParaComparar`), así que
 * lo que cuenta como tamaño acá es lo mismo que cuenta al comparar nombres: un
 * número de 3 o 4 cifras terminado en 0 o 5 entre 150 y 3000, o uno con su
 * unidad. "2353" no es un tamaño —es un código— y se busca como siempre.
 *
 * @returns los ml, o null si la palabra no es un tamaño
 */
export function tamanoBuscado(palabra) {
  const t = tamanoDelNombre(palabrasDelNombre(palabra));
  return t ? Number(t.slice(0, -2)) : null;
}

/**
 * EL `where` DEL BUSCADOR DE LA HOJA DE ELEGIR RENGLÓN, PARA LAS DOS PUERTAS.
 *
 * Cualquiera de las palabras, en la descripción o en el código —como estaba en
 * las dos rutas, escrito dos veces—, y además, si una palabra es un tamaño
 * (`tamanoBuscado`), el renglón cuya presentación lo tiene: en la lista de
 * Carozo el tamaño está en la columna de presentación ("6X1125") y no en el
 * nombre, así que buscar "1.125" no encontraba nada.
 */
export function whereDeBusquedaDeRenglones({ importacionId, buscar = "" } = {}) {
  const palabras = String(buscar ?? "").trim().split(/\s+/).filter((p) => p.length >= 2);
  if (palabras.length === 0) return { importacionId };
  return {
    importacionId,
    OR: palabras.flatMap((p) => {
      const ml = tamanoBuscado(p);
      return [
        { descripcionProveedor: { contains: p, mode: "insensitive" } },
        { codigoCrudo: { contains: p, mode: "insensitive" } },
        ...(ml ? [{ contenidoMl: ml }] : []),
      ];
    }),
  };
}

/**
 * DESDE CUÁNTO PARECIDO LA TARJETA PREGUNTA "¿ES ESTE?".
 *
 * No es `MIN_PARECIDO_NOMBRE` (0,6), y a propósito: ése es el del motor, y con él
 * no se sugería ni el ejemplo de Emanuel. Medido con `parecidoNombre`:
 * "Bizcochitos Campeón 300 g" contra "BIZCOCHITOS CAMPEON 300G" da 0,500, igual
 * que "Solitas Animación 400 g" contra "SOLITAS ANIMACION 400G": el "g" suelto
 * no cuenta como palabra y el "300G" pegado sí, así que los dos nombres buenos
 * comparten dos de cuatro. Con 0,6 los dos se perdían.
 *
 * Bajar el umbral se puede porque esto NO vincula: muestra el renglón entero y
 * pregunta. El riesgo medido es el del vecino de góndola —"ALICANTE PIMENTON
 * 25G" contra "ALICANTE PEREJIL 25G" también da 0,500—, y ése se ve en la
 * pregunta y se contesta con «Otro».
 */
export const MIN_PARECIDO_SUGERENCIA = 0.5;

/**
 * ¿HAY UN RENGLÓN QUE SE PAREZCA LO SUFICIENTE PARA SUGERIRLO EN LA TARJETA?
 *
 * ── EL CASO (Emanuel, 2026-10-24) ─────────────────────────────────────────
 *
 * Dab dejó 125 productos «Sin vincular», y había que abrir la hoja de cada uno
 * para ver el renglón que la hoja pone primero. Ahora la tarjeta lo pregunta:
 * "¿Es 101 · BIZCOCHITOS CAMPEON 300G?", y «✓ Sí» lo vincula.
 *
 * ── CUÁNDO, Y QUIÉN DECIDE ────────────────────────────────────────────────
 *
 * El candidato es el primero de `candidatasConPuntaje` —el mismo que la hoja
 * pone arriba—, entre los renglones que no son de nadie, con un parecido de al
 * menos `MIN_PARECIDO_SUGERENCIA` y un ganador único: si el segundo está igual
 * de cerca, no hay sugerencia. NUNCA vincula solo: es una pregunta, la tarjeta
 * muestra el renglón entero, y el vínculo lo hace el toque.
 *
 * @returns el candidato (con la forma de `candidatasConPuntaje`) o null
 */
export function sugerenciaDeRenglon({ filas = [], nombreDelProducto = "", productoBaseId = null } = {}) {
  // Solo los renglones libres y de la MISMA MARCA que el producto
  // (`mismaMarca`): uno de otra marca no se ofrece aunque llegue al mínimo. La
  // hoja de vincular los sigue mostrando a todos: ahí elige la persona.
  const delProducto = palabrasDelNombre(nombreDelProducto);
  const libres = (Array.isArray(filas) ? filas : []).filter(
    (f) =>
      (f?.productoBaseId === null || f?.productoBaseId === undefined) &&
      mismaMarca(delProducto, palabrasDelNombre(f?.descripcionProveedor ?? "", { contenidoMl: f?.contenidoMl }))
  );
  // Por PUNTAJE y no por el orden de la hoja: la hoja agrupa por tamaño, y un
  // renglón sin tamaño más parecido que el de igual tamaño tiene que seguir
  // ganando la pregunta, como antes de agrupar.
  const [primera, segunda] = candidatasConPuntaje({ filas: libres, nombreDelProducto, productoBaseId, filaActualId: null })
    .sort((a, b) => b.puntaje - a.puntaje);
  if (!primera || !(primera.puntaje >= MIN_PARECIDO_SUGERENCIA)) return null;
  if (segunda && segunda.puntaje >= primera.puntaje) return null;
  return primera;
}

/**
 * LA SUGERENCIA DE CADA PRODUCTO SIN VINCULAR, DE UNA VEZ.
 *
 * Es `sugerenciaDeRenglon` para cada uno, con un atajo que no cambia el
 * resultado: a cada producto se le pasan solo los renglones que comparten al
 * menos una palabra con su nombre (`palabrasDelNombre`, las mismas con que
 * compara `parecidoNombre`). Un renglón sin ninguna en común da parecido 0, así
 * que no puede ser el sugerido —el umbral es 0,5— ni empatarle al primero.
 *
 * Por qué hace falta: Dab dejó 125 sin vincular contra unos 1.500 renglones, y
 * comparar todos con todos le sumaba ~700 ms a cada recarga del resultado, que
 * se relee después de cada toque.
 *
 * @param filas      los renglones libres de la lista
 * @param productos  `[{ id, nombre }]`
 * @returns Map productoBaseId → candidato
 */
export function sugerenciasDeRenglones({ filas = [], productos = [] } = {}) {
  const porPalabra = new Map();
  for (const f of Array.isArray(filas) ? filas : []) {
    for (const palabra of palabrasDelNombre(f?.descripcionProveedor ?? "", { contenidoMl: f?.contenidoMl })) {
      if (!porPalabra.has(palabra)) porPalabra.set(palabra, new Set());
      porPalabra.get(palabra).add(f);
    }
  }
  const sugerencias = new Map();
  for (const p of Array.isArray(productos) ? productos : []) {
    const candidatas = new Set();
    for (const palabra of palabrasDelNombre(p?.nombre ?? "")) {
      for (const f of porPalabra.get(palabra) ?? []) candidatas.add(f);
    }
    if (candidatas.size === 0) continue;
    const s = sugerenciaDeRenglon({ filas: [...candidatas], nombreDelProducto: p.nombre, productoBaseId: p.id });
    if (s) sugerencias.set(p.id, s);
  }
  return sugerencias;
}

/** La clave de una pareja que alguien rechazó: producto y código del renglón. */
export function claveDeRechazo(productoBaseId, codigoInterno) {
  return `${Number(productoBaseId)}|${String(codigoInterno ?? "")}`;
}

/**
 * "PUEDEN SER DE DAB": productos del resto del catálogo que se parecen a un
 * renglón que quedó sin vincular (Emanuel, 2026-10-24).
 *
 * ── EL CASO ───────────────────────────────────────────────────────────────
 *
 * La revisión arranca de los productos del proveedor. Uno que Dab vende pero
 * que está cargado con otro proveedor —o sin ninguno— no aparece nunca, y su
 * costo queda viejo sin que nadie se entere. Esto es la búsqueda OPCIONAL que
 * la persona dispara con «Buscar en el resto de mis productos»: nunca corre
 * sola y nunca vincula sola.
 *
 * ── CÓMO DECIDE ───────────────────────────────────────────────────────────
 *
 * El mismo motor y el mismo umbral que la sugerencia "¿Es …?":
 * `parecidoNombre` y `MIN_PARECIDO_SUGERENCIA`. Al revés que aquélla: allá se
 * busca el renglón de un producto, acá el producto de un renglón. Se propone una
 * pareja solo si es CLARA de los dos lados:
 *
 * - para el renglón, un producto le gana a todos (si dos empatan, ninguno);
 * - y si ese producto gana varios renglones, se le ofrece uno solo —la hoja
 *   muestra una tarjeta por producto—: el de mayor parecido, con el tamaño como
 *   desempate (`renglonQueGana`, ver abajo).
 *
 * Las parejas que alguien ya rechazó (`rechazos`) no compiten: si el rechazado
 * era el único parecido, el renglón queda sin propuesta.
 *
 * @param filas      renglones de la lista, libres y con código
 * @param productos  `[{ id, nombre, ... }]`: el catálogo SIN los que ya tienen
 *                   vínculo con este proveedor (eso lo filtra quien llama)
 * @param rechazos   Set de `claveDeRechazo`
 * @returns `[{ producto, renglon, puntaje }]`, ordenado por nombre del producto
 */
/**
 * Un renglón como lo muestra la hoja "Pueden ser de…": el de la pregunta en
 * «Por revisar» y el de la tarjeta en «Aceptados» tienen la misma forma.
 */
export function renglonDeLaHoja(f) {
  return {
    id: f.id,
    codigo: f.codigoCrudo,
    descripcion: f.descripcionProveedor,
    precio: numero(f.precioConIva),
    cantidad: f.unidadesPorBulto ?? null,
    // El tamaño de la presentación, para mostrarlo al lado del precio.
    contenidoMl: f.contenidoMl ?? null,
  };
}

/**
 * ── UN PRODUCTO QUE GANA VARIOS RENGLONES (Carozo, importación #23) ──────
 *
 * Antes no se ofrecía: "si lo es de dos, ninguno". Pero el producto que gana dos
 * renglones suele ganar uno claramente —"VINO ESTANCIA MENDOZA MALBEC 750ML"
 * gana "ESTANCIA MENDOZA MALBEC" y también, más flojo, "MERLOT-MALBEC"—, y
 * descartarlo dejaba sin ofrecer justo el par bueno. Ahora se ofrece el renglón
 * de MAYOR parecido; si empatan, desempata el tamaño (el del producto contra el
 * del renglón, que puede venir de su presentación); si siguen empatados, recién
 * ahí no se ofrece.
 *
 * ── EL RENGLÓN RESERVADO ──────────────────────────────────────────────────
 *
 * `reservados` son los renglones que ya son el "¿Es …?" de un producto del
 * paquete 1, con el parecido de esa sugerencia. Antes se sacaban de acá sin
 * mirar nada; ahora compiten: un producto del resto del catálogo se los lleva
 * solo si se parece MÁS. Gana el de mejor parecido.
 *
 * @param reservados  Map filaId → parecido de su "¿Es …?"
 */
export function posiblesDelProveedor({ filas = [], productos = [], rechazos = new Set(), reservados = new Map() } = {}) {
  // Las palabras de cada producto se arman UNA vez: con 2.600 productos y 1.450
  // renglones, normalizar en cada comparación tardaba dos segundos.
  const porPalabra = new Map();
  const palabrasDe = new Map();
  for (const p of Array.isArray(productos) ? productos : []) {
    const palabras = palabrasDelNombre(p?.nombre ?? "");
    palabrasDe.set(p, palabras);
    for (const palabra of palabras) {
      if (!porPalabra.has(palabra)) porPalabra.set(palabra, new Set());
      porPalabra.get(palabra).add(p);
    }
  }

  const ganadorDe = new Map(); // productoId → [{ fila, puntaje }]
  for (const f of Array.isArray(filas) ? filas : []) {
    const codigo = f?.codigoNormalizado ?? f?.codigoCrudo ?? null;
    if (!codigo || f?.productoBaseId) continue;
    const delRenglon = palabrasDelNombre(f?.descripcionProveedor ?? "", { contenidoMl: f?.contenidoMl });
    const candidatos = new Set();
    for (const palabra of delRenglon) {
      for (const p of porPalabra.get(palabra) ?? []) candidatos.add(p);
    }
    let primero = null;
    let segundo = -1;
    for (const p of candidatos) {
      if (rechazos?.has?.(claveDeRechazo(p.id, codigo))) continue;
      // La marca tiene que coincidir: si no, no compite aunque llegue al mínimo.
      if (!mismaMarca(palabrasDe.get(p), delRenglon)) continue;
      const puntaje = parecidoDePalabras(palabrasDe.get(p), delRenglon);
      if (!primero || puntaje > primero.puntaje) {
        segundo = primero ? primero.puntaje : segundo;
        primero = { producto: p, puntaje };
      } else if (puntaje > segundo) {
        segundo = puntaje;
      }
    }
    if (!primero || !(primero.puntaje >= MIN_PARECIDO_SUGERENCIA) || segundo >= primero.puntaje) continue;
    // Reservado para un "¿Es …?": solo se lo lleva quien se parece más.
    const reserva = reservados?.get?.(f.id);
    if (reserva !== undefined && !(primero.puntaje > Number(reserva))) continue;
    const lista = ganadorDe.get(primero.producto.id) ?? [];
    lista.push({ fila: f, puntaje: primero.puntaje, producto: primero.producto, tamano: tamanoDelNombre(delRenglon) });
    ganadorDe.set(primero.producto.id, lista);
  }

  const posibles = [];
  for (const lista of ganadorDe.values()) {
    const elegido = renglonQueGana(lista, tamanoDelNombre(palabrasDe.get(lista[0].producto)));
    if (!elegido) continue;
    const { fila: f, puntaje, producto } = elegido;
    posibles.push({ producto, puntaje, renglon: renglonDeLaHoja(f) });
  }
  return posibles.sort((a, b) => String(a.producto.nombre).localeCompare(String(b.producto.nombre), "es"));
}

/**
 * De los renglones que ganó un producto, el que se le ofrece: el de mayor
 * parecido; si empatan, el único que tiene su tamaño; si no, ninguno.
 */
export function renglonQueGana(lista = [], tamanoDelProducto = null) {
  if (lista.length === 0) return null;
  const mejor = Math.max(...lista.map((x) => x.puntaje));
  const arriba = lista.filter((x) => x.puntaje === mejor);
  if (arriba.length === 1) return arriba[0];
  if (!tamanoDelProducto) return null;
  const delTamano = arriba.filter((x) => x.tamano === tamanoDelProducto);
  return delTamano.length === 1 ? delTamano[0] : null;
}

/**
 * "Hoy figura como de Arcor", "Hoy figura como de Arcor y de Cofler", o "Sin
 * proveedor": los proveedores que el producto ya tiene, que «✓ Sí» NO toca.
 */
export function textoDeProveedoresDeHoy(nombres = []) {
  const n = (Array.isArray(nombres) ? nombres : []).filter(Boolean);
  if (n.length === 0) return "Sin proveedor";
  if (n.length === 1) return `Hoy figura como de ${n[0]}`;
  return `Hoy figura como de ${n.slice(0, -1).join(", ")} y de ${n[n.length - 1]}`;
}

/** Los tres lugares de proveedor de un producto, en orden. */
export const LUGARES_DE_PROVEEDOR = Object.freeze(["proveedor_id", "proveedor2_id", "proveedor3_id"]);

/**
 * ¿DÓNDE SE SUMA ESTE PROVEEDOR, SIN QUITAR NI CAMBIAR LOS QUE YA TIENE?
 *
 * La revisión de una lista sale de esos tres lugares (`productoDelProveedorWhere`,
 * que a propósito no mira los códigos), así que un «✓ Sí» que guardara solo el
 * código dejaría al producto fuera de la revisión y de las próximas listas. Se
 * usa el primer lugar LIBRE; si el proveedor ya está, no hace falta nada.
 *
 * @returns `{ lugar }` con el campo a escribir, `{ lugar: null }` si ya está,
 *          o `{ lleno: true }` si los tres están ocupados por otros
 */
/** La relación de Prisma que nombra al proveedor de cada lugar. */
const RELACION_DEL_LUGAR = Object.freeze({
  proveedor_id: "proveedor",
  proveedor2_id: "proveedor2",
  proveedor3_id: "proveedor3",
});

/**
 * Con qué proveedores estaba un producto ANTES de que el paquete 2 le sumara
 * éste: sus lugares, sin el que llenó el «✓ Sí» y sin el proveedor de la lista.
 * Para "Sumado a Dab · antes de Arcor"; vacío es "sin proveedor".
 *
 * @param producto     con `proveedor_id`, `proveedor2_id`, `proveedor3_id` y
 *                     las relaciones `proveedor`, `proveedor2`, `proveedor3`
 * @param sumado       su `ProductoSumadoALaLista` (`lugarDelProveedor`)
 * @param proveedorId  el de la lista
 */
export function proveedoresDeAntes(producto, sumado, proveedorId) {
  return LUGARES_DE_PROVEEDOR.filter(
    (l) =>
      l !== sumado?.lugarDelProveedor &&
      producto?.[l] !== null &&
      producto?.[l] !== undefined &&
      Number(producto[l]) !== Number(proveedorId)
  )
    .map((l) => producto?.[RELACION_DEL_LUGAR[l]]?.nombre)
    .filter(Boolean);
}

export function lugarParaSumarProveedor(producto, proveedorId) {
  const id = Number(proveedorId);
  if (LUGARES_DE_PROVEEDOR.some((c) => Number(producto?.[c]) === id)) return { lugar: null };
  const libre = LUGARES_DE_PROVEEDOR.find((c) => producto?.[c] === null || producto?.[c] === undefined);
  return libre ? { lugar: libre } : { lleno: true };
}

// ── DESVINCULAR: MUDADO DE `otra-fila` EL 2026-10-24, COPIADO ─────────────
//
// `desvinculada()` y `desactivarCodigo()` vivían en `otra-fila`, el único que
// desvinculaba. Desde el «Deshacer» de "Pueden ser de…" (`posibles`) hay un
// segundo, y por eso se mudaron acá TAL CUAL, con su candado
// (`posiblesAceptados.test.mjs` compara los campos). Antes, una versión escrita
// de memoria acá le había dejado afuera TRES campos —`vinculadoEn`,
// `fueraDeRangoAceptadaEn` y `excluidaManual`—: una fila desvinculada a medias,
// sin producto pero con la aceptación de un costo fuera de rango puesta.

/**
 * Los campos que dejan una fila SIN producto.
 *
 * En un solo lugar porque los escriben los dos caminos de este endpoint, y una
 * fila desvinculada a medias —sin producto pero con el costo propuesto de antes—
 * sería un costo huérfano esperando a que alguien lo aplique.
 */
export function desvinculada() {
  return {
    // ── LA RELACIÓN SE DESCONECTA, NO SE PONE EL ESCALAR EN NULL ──────────
    //
    // `productoBaseId` es el campo de una relación, así que Prisma NO lo acepta
    // en un `update`: contesta `Unknown argument productoBaseId`. El build no lo
    // ve —el proyecto es JavaScript y Next no mira los argumentos de Prisma— y
    // ningún candado lo ve tampoco, porque son funciones puras que no tocan la
    // base. Falla recién contra Postgres, que es donde apareció.
    productoBase: { disconnect: true },
    // `codigoProveedorId` SÍ va directo: es un escalar suelto, sin `@relation`
    // en el modelo. Los dos campos terminan en "Id" y se parecen; lo que decide
    // cuál se escribe de qué forma es si el modelo declara la relación.
    codigoProveedorId: null,
    estado: ESTADO_LINEA.NO_MACHEADO,
    motivo: null,
    costoAnterior: null,
    costoMaestroPropuesto: null,
    diferencia: null,
    diferenciaPct: null,
    variacionAlta: false,
    // La interpretación confirmada era sobre el renglón equivocado: otra unidad,
    // otra cantidad, otro precio. Se borra entera, con su rango congelado.
    baseConfirmada: null,
    multiplicadorConfirmado: null,
    kilosConfirmados: null,
    cantidadPresentacion: null,
    confirmadoEn: null,
    confirmadoPorUsuarioId: null,
    vinculadoEn: null,
    aumentoEsperadoMinPct: null,
    aumentoEsperadoMaxPct: null,
    fueraDeRangoAceptadaEn: null,
    // Y deja de estar elegible y elegida: una fila sin producto no se aplica.
    seleccionable: false,
    seleccionada: false,
    excluidaManual: false,
  };
}

/**
 * Da de baja el vínculo de un código con un producto.
 *
 * SE DESACTIVA, NO SE BORRA: borrarlo perdería que alguna vez ese producto se
 * compró con ese código, y el histórico de importaciones lo sigue nombrando.
 * Desactivado deja de machear y deja de contarse como faltante, que es lo que
 * hace falta.
 */
export async function desactivarCodigo(tx, { grupoId, proveedorId, productoBaseId, codigo }) {
  const { normalizado } = clavesDeCodigo(codigo);
  if (!normalizado) return;
  await tx.productoCodigoProveedor.updateMany({
    where: { grupoId, proveedorId, productoBaseId, codigoInterno: normalizado },
    data: { activo: false },
  });
}

/**
 * TODOS los códigos activos que este producto tiene con este proveedor, apagados.
 *
 * ── POR QUÉ NO ALCANZA CON APAGAR UNO ─────────────────────────────────────
 *
 * Porque desde «Buscarlo en la lista» no se sabe cuál era el equivocado. El
 * producto no apareció en la lista, y el motivo puede ser que tenga UN código
 * mal o que tenga varios de arrastre, ninguno de los cuales está en este archivo.
 * Apagar solo el que uno cree que es el malo dejaría el otro machando el mes que
 * viene y el problema volvería sin que nadie entienda por qué.
 *
 * No se apaga el que se está por guardar: eso lo resuelve el orden —primero esto,
 * después el upsert que lo activa— y se afirma en un candado, porque invertirlo
 * dejaría al producto sin ningún código activo y sin nada que avise.
 */
export async function desactivarCodigosDelProducto(tx, { grupoId, proveedorId, productoBaseId }) {
  await tx.productoCodigoProveedor.updateMany({
    where: { grupoId, proveedorId, productoBaseId, activo: true },
    data: { activo: false },
  });
}

/**
 * El código de la fila elegida queda guardado PARA SIEMPRE.
 *
 * Las próximas listas de este proveedor van a usarlo para este producto sin
 * preguntar. Es el pedido de Emanuel con todas las letras —lo que se explica una
 * vez no se vuelve a explicar— y por eso se persiste en el vínculo y no en la
 * fila, que muere con la importación.
 */
export async function guardarCodigoDeLaFila(tx, { grupoId, proveedorId, productoBaseId, fila }) {
  const codigo = fila?.codigoNormalizado ?? fila?.codigoCrudo ?? null;
  const { normalizado } = clavesDeCodigo(codigo);
  if (!normalizado) return null;

  const descripcion = fila?.descripcionProveedor ?? null;

  // El único se llama `codigo_interno_unico_por_proveedor` y NO es el nombre que
  // Prisma arma solo: el modelo lo nombra a mano. Con el nombre por default esto
  // ni siquiera compila el tipo, y con la forma equivocada fallaría recién contra
  // Postgres.
  await tx.productoCodigoProveedor.upsert({
    where: {
      codigo_interno_unico_por_proveedor: { grupoId, proveedorId, codigoInterno: normalizado },
    },
    create: {
      grupoId,
      proveedorId,
      productoBaseId,
      codigoInterno: normalizado,
      // La descripción cruda Y la normalizada, como las escribe `vincular`: la
      // normalizada es la que indexa el macheo por nombre, y dejarla en null
      // haría que este vínculo no participe de esa búsqueda.
      descripcionProveedor: descripcion,
      descripcionNormalizada: descripcion ? normalizarTexto(descripcion) : null,
      activo: true,
      // ── `MANUAL` NO EXISTE, Y NADIE SE ENTERÓ ─────────────────────────────
      //
      // La clave es `VINCULACION_MANUAL`. `ORIGEN_ALTA_VINCULO.MANUAL` es
      // `undefined`, y Prisma guarda un `undefined` como si el campo no se
      // hubiera mandado: la columna queda en null, sin error y sin aviso.
      //
      // Venía así de `otra-fila`, de donde esta función se copió, así que TODOS
      // los vínculos hechos desde «No es este producto» quedaron con
      // `origenAlta` nulo. Importa porque `servicioIdentidad` lee exactamente
      // `origenAlta === VINCULACION_MANUAL` para decir que un vínculo lo
      // confirmó una persona: con null, una decisión tomada a mano se trataba
      // como una corazonada del motor.
      //
      // Lo encontró mirar la fila en Postgres después de vincular. No lo podía
      // atrapar el build —el proyecto es JavaScript y una propiedad que no
      // existe vale `undefined`— ni un candado que no mirara el valor escrito.
      // El que lo mira ahora está en `vincularConUnaFila.test.mjs`.
      origenAlta: ORIGEN_ALTA_VINCULO.VINCULACION_MANUAL,
    },
    update: {
      productoBaseId,
      activo: true,
      descripcionProveedor: descripcion,
      descripcionNormalizada: descripcion ? normalizarTexto(descripcion) : null,
    },
  });

  return normalizado;
}

// ── LO QUE EL MOTOR NECESITA, EN UN SOLO LUGAR Y COPIADO ────────────────────
//
// ESTO SE MUDÓ ACÁ POR UN DEFECTO CONCRETO, NO POR ORDEN. Las tres piezas de
// abajo —qué campos se le piden al producto, con qué nombres se le pasan al
// motor, y el contexto de la lista— estaban escritas dentro de `otra-fila`. Al
// escribir «Buscarlo en la lista» se rehicieron de memoria y salieron con OTROS
// NOMBRES: `precioCosto` por `precioCostoActual`, `factor_pack` por `factorPack`,
// y sin `creadoEnLocalId` ni `esCombo`.
//
// Ninguna de las dos cosas que suelen avisar avisó. El build compiló —una
// propiedad que no existe vale `undefined`, no es un error— y los candados
// quedaron en verde. Lo que pasó de verdad: el motor recibió
// `creadoEnLocalId: undefined`, concluyó que el local que opera no puede tocar el
// costo, y guardó la fila como BLOQUEADO / SIN_PROPIEDAD_COSTO. Un veredicto
// perfectamente coherente, escrito en la base, sobre un dato que nunca le
// llegó. Lo encontró mirar la fila en Postgres después de vincular.
//
// Así que están acá, copiadas letra por letra de `otra-fila`, que es la pantalla
// que HOY funciona, y las dos rutas las piden a la misma función. Dos formas del
// mismo objeto no se rompen el día que se escriben: se rompen el día que una
// cambia.

/** Los campos del producto que el motor mira. Cambiar esto es cambiar su entrada. */
export const CAMPOS_PRODUCTO_PARA_EL_MOTOR = {
  id: true,
  nombre: true,
  precio_costo: true,
  factor_pack: true,
  unidad_medida: true,
  modoCompraProveedor: true,
  pesoReferenciaKg: true,
  creadoEnLocalId: true,
  es_combo: true,
};

/** Los campos de la cabecera que el motor mira, más los que la ruta necesita. */
export const CAMPOS_CABECERA_PARA_EL_MOTOR = {
  id: true,
  estado: true,
  proveedorId: true,
  recargoPct: true,
  parser: true,
  aumentoEsperadoMinPct: true,
  aumentoEsperadoMaxPct: true,
  impuestoAdicionalPct: true,
  modo: true,
};

/**
 * El producto con los nombres que el motor usa.
 *
 * `creadoEnLocalId` y `esCombo` no son decorado: son los dos que deciden si el
 * costo se puede escribir, antes de calcular nada. Faltando, el motor bloquea.
 */
export function productoParaElMotor(producto) {
  return {
    productoBaseId: producto.id,
    nombre: producto.nombre,
    precioCostoActual: numero(producto.precio_costo),
    factorPack: producto.factor_pack,
    unidadMedida: producto.unidad_medida,
    modoCompraProveedor: producto.modoCompraProveedor,
    pesoReferenciaKg: numero(producto.pesoReferenciaKg),
    creadoEnLocalId: producto.creadoEnLocalId,
    esCombo: producto.es_combo === true,
    codigosBarra: [],
  };
}

/**
 * DESDE QUÉ UBICACIÓN SE JUZGA EL COSTO DEL RENGLÓN QUE SE ACABA DE VINCULAR.
 *
 * ── EL CASO (Emanuel, 2026-10-24, lista de Dab desde "Local: mini el 7") ──
 *
 * Se vinculaba con la ubicación ACTIVA. Desde un local que no administra el
 * costo del producto, el motor dejaba el renglón BLOQUEADO por
 * `SIN_PROPIEDAD_COSTO`, y ese veredicto queda guardado: al pasar al depósito,
 * que sí lo administra, el renglón seguía bloqueado y «Usar» fallaba. Vincular
 * desde un local es legítimo —el vínculo es del proveedor, no de la
 * ubicación—; lo que no puede pasar es que el vínculo arrastre un "desde acá no".
 *
 * Así que el renglón se lee como lo va a leer quien escribe el costo: su dueño
 * (`localPropietarioDelCosto`). Esto NO habilita a nadie a escribir: `confirmar`
 * y `aplicar` vuelven a preguntar con la ubicación activa, y desde el local la
 * pantalla ni ofrece «Usar». Sin dueño resoluble, la activa, como antes.
 */
export function ubicacionQueJuzgaElCosto({ producto, operandoEnLocalId, depositoLocalId }) {
  return localPropietarioDelCosto(producto?.creadoEnLocalId ?? null, depositoLocalId) ?? operandoEnLocalId;
}

/**
 * La configuración y el contexto con los que se vuelve a conciliar UNA fila.
 *
 * La CABECERA VIAJA ENTERA y no en pedazos convertidos a número: el motor le
 * pregunta a `rangoDeLaFila` y a `modoDeImportacion`, que la leen ellos. Armarle
 * una cabecera "ya masticada" acá es adivinar qué va a leer, y el rango de
 * aumento esperado —o el modo de la lista— saldría de lo que uno creyó.
 *
 * `surtidos` son los del proveedor (`cargarSurtidosDelProveedor`): con ellos el
 * motor no ata un renglón de surtido a ninguna variedad (`conciliarFila`).
 */
export function motorParaEstaLista({ cab, reg, grupoId, operandoEnLocalId, depositoLocalId, surtidos }) {
  return {
    config: {
      ...reg.config,
      recargoPct: Number(cab.recargoPct ?? 0),
      impuestoAdicionalPct: numero(cab.impuestoAdicionalPct),
      umbralVariacionPct: numero(cab.aumentoEsperadoMaxPct),
    },
    contexto: {
      grupoId,
      proveedorId: cab.proveedorId,
      operandoEnLocalId,
      depositoLocalId,
      cabecera: cab,
      surtidos,
    },
  };
}

/**
 * La fila elegida, con la forma que el motor consume.
 *
 * ── LO QUE NO VIAJA, Y ES DELIBERADO ──────────────────────────────────────
 *
 * La confirmación de lectura. Si alguien había confirmado cómo se leía el precio
 * de este renglón, esa respuesta se tomó cuando el renglón era de otro producto
 * —otra unidad, otra cantidad, otro precio—. Arrastrarla haría que una decisión
 * tomada sobre un producto habilitara la escritura del costo de otro.
 */
export function filaParaElMotor(fila, { vinculadoEn }) {
  return {
    filaExcel: fila.filaExcel,
    hojaNombre: fila.hojaNombre,
    codigoCrudo: fila.codigoCrudo,
    codigoNormalizado: fila.codigoNormalizado,
    codigoComparableSinCeros: fila.codigoComparableSinCeros,
    codigoBarraProveedor: fila.codigoBarraProveedor,
    descripcionProveedor: fila.descripcionProveedor,
    unidadProveedor: fila.unidadProveedor,
    unidadesPorBulto: fila.unidadesPorBulto,
    precioConIva: numero(fila.precioConIva),
    precioSinIva: numero(fila.precioSinIva),
    categoriaCruda: fila.categoriaCruda,
    confirmadoEn: null,
    vinculadoEn,
    aumentoEsperadoMinPct: null,
    aumentoEsperadoMaxPct: null,
  };
}
