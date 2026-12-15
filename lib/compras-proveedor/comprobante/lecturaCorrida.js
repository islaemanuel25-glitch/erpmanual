// lib/compras-proveedor/comprobante/lecturaCorrida.js
//
// ¿EL PAPEL SE LEYÓ CORRIDO? LO DICE LA LISTA DEL PROVEEDOR.
//
// ── LOS DOS CASOS (2026-11-18 y 19) ─────────────────────────────────────────
//
// En el pedido 473 de Arcor la lectura le corrió los NOMBRES un renglón desde el
// 3313: el 3750 —ALFAJOR BYN NEGRO en la lista— llegó como "TATIN TRIPLE
// BLANCO", el 4053 como "TATIN TRIPLE NEGRO". En la factura 00614085 de Dab
// corrió los CÓDIGOS: el Citronela llegó con el 002530 del Limón, el Limón con
// el 002531 de la Marina, la Marina con el 002533 de la Lavandina. En los dos
// la suma cerraba al centavo —los importes no se movieron— y la puerta lo dio
// por bueno. Y en los dos, volver a leer la foto dio exactamente lo mismo.
//
// Lo que los delata es la lista: cada código tiene en ella un nombre, y en un
// papel corrido varios renglones seguidos dicen otro producto que el que la
// lista da para su código.
//
// Regla de Emanuel (2026-11-19): con DOS o más renglones así, el comprobante
// entero es "posible lectura corrida" y se relee solo antes de vincular nada.
// (Que entonces ninguna línea se vinculara sola se cambió el 2026-12-16: ver
// abajo, "por renglón y con evidencia".) Un solo
// renglón distinto no alcanza —un nombre abreviado o un producto que cambió de
// código pasan—, y tampoco prueba un código compartido (`codigoCompartido.js`).
//
// No es `filasCorridas.js`, que mira el PEDIDO (cantidades y precios que le
// calzan a la fila de al lado): éste mira la LISTA (el nombre de cada código).
// Son dos señales distintas del mismo defecto.
//
// "Dice otro producto" no es "no se escribe igual": el papel abrevia y la lista
// corta. Es una contradicción que ya sabe medir el motor: otra variante
// (`difierenEnVariante`: CITRONELA contra LIMON, NEG. contra BLANCO) o lo que
// `puntuarCandidato` marca como contradicción —otra marca, otro gramaje, otra
// presentación—. Callar no contradice: un nombre cortado no dice nada.

//
// ── POR RENGLÓN, Y CON EVIDENCIA (Arcor #1085, 2026-12-16) ──────────────────
//
// La regla de 2026-11-19 congelaba el PAPEL ENTERO desde dos renglones que
// contradecían a su código. En la #1085 los vínculos de los seis TOP LINE se
// aprendieron como "TABL. TOP LINE 7 …": el motor lee "TABL" como otra marca,
// los seis contradecían, y los 65 renglones —64 con su vínculo único por
// código— quedaron sin producto.
//
// Regla de Emanuel (2026-12-16): la protección es POR RENGLÓN y solo con
// evidencia real de corrimiento en ESE renglón. Contradecir a su código no
// alcanza —un nombre abreviado, una presentación escrita distinto—: el renglón
// además tiene que nombrar a OTRO producto del proveedor (`nombraAOtro`), que
// es lo que pasa cuando el texto y el código vienen de renglones distintos:
// en Dab el 002530 del Limón llegó diciendo CITRONELA, que es el 2532—, u
// otro renglón del papel, con otro código, tiene que decir el producto de
// éste —el Limón llegó dos renglones más abajo con el código de la Marina—. Un
// renglón así no se ata solo; los demás se vinculan por su código, y el que
// contradice sin evidencia se vincula y queda marcado para revisar.

import { difierenEnVariante } from "@/lib/productos/variantes";
import { puntuarCandidato } from "@/lib/proveedores/identidad/motorCandidatos";
import { armarListaGuardada, cargarListaGuardada, duenosDelCodigo, nombreDeLaListaParaElCodigo, nombresConfirmadosDelCodigo } from "./listaGuardada";

/**
 * Desde cuántos renglones CORRIDOS (con evidencia) el papel entero es
 * "posible lectura corrida": para releerlo una vez y para el aviso de la
 * lectura. Para vincular no cuenta: cada renglón se decide solo.
 */
export const MINIMO_RENGLONES_CORRIDOS = 2;

export const TEXTO_LECTURA_CORRIDA =
  "Posible lectura corrida: este renglón dice otro producto del proveedor que el que corresponde a su código. " +
  "No se vinculó solo: revisalo contra el papel.";

/** El aviso de un renglón que contradice a su código sin evidencia de corrimiento: se vincula igual. */
export const TEXTO_DIFIERE_DE_LO_APRENDIDO =
  "La descripción del papel no coincide con la que se aprendió para este código. Se vinculó por el código: revisá la presentación.";

/**
 * ¿El texto nombra a ESTE producto? Lo contrario de contradecir, con
 * identidad: la misma marca (o la parecida por lectura), ninguna
 * contradicción ni otra variante, y puntaje a favor.
 */
export function nombraA(leido, nombre) {
  if (!String(leido ?? "").trim() || !String(nombre ?? "").trim()) return false;
  if (difierenEnVariante(leido, nombre)) return false;
  const p = puntuarCandidato(leido, nombre);
  return !p.contradice && (p.detalle?.marca === "IGUAL" || p.detalle?.marca === "PARECIDA") && p.puntaje > 0;
}

/**
 * EL OTRO PRODUCTO DEL PROVEEDOR QUE NOMBRA EL RENGLÓN, o null: la evidencia
 * de que su texto y su código vienen de renglones distintos. Se busca entre
 * todos los nombres del proveedor —su lista y los vínculos confirmados—, sin
 * contar los del producto o los renglones de la lista del propio código.
 */
export function nombraAOtro({ leido, codigo, listaGuardada }) {
  const nombres = listaGuardada?.nombresDelProveedor ?? [];
  if (!nombres.length) return null;
  const propios = duenosDelCodigo(listaGuardada, codigo);
  for (const n of nombres) {
    if (n.productoBaseId != null && propios.productos.has(Number(n.productoBaseId))) continue;
    if (n.filaId != null && propios.filas.has(n.filaId)) continue;
    if (nombraA(leido, n.nombre)) return { nombre: n.nombre, productoBaseId: n.productoBaseId ?? null, codigo: n.codigo ?? null };
  }
  return null;
}

/** ¿El nombre leído dice otro producto que el de la lista para ese código? */
export function nombreQueContradiceLaLista(leido, deLaLista) {
  if (!String(leido ?? "").trim() || !String(deLaLista ?? "").trim()) return false;
  if (difierenEnVariante(leido, deLaLista)) return true;
  return puntuarCandidato(leido, deLaLista).contradice === true;
}

/**
 * LOS RENGLONES QUE CONTRADICEN A LA LISTA, cuáles de ellos están corridos, y
 * si el papel entero lo está.
 *
 * @param lineas         los renglones: `{ orden, codigoProveedor, textoCrudo | descripcion, tipoRenglon | tipo }`
 * @param listaGuardada  la de `armarListaGuardada`; sin lista no hay con qué, y no está corrido
 * @returns `{ corrida, renglones: [{ orden, codigo, leido, deLaLista, corrido, nombraA, suCodigoDiceElRenglon }] }`:
 *   `renglones` son los que contradicen a su código; `corrido` dice si además
 *   hay evidencia: nombran a otro producto del proveedor (`nombraA`), u otro
 *   renglón del papel dice el producto de su código (`suCodigoDiceElRenglon`). Solo esos
 *   se dejan de vincular, y `corrida` es del papel: dos o más corridos.
 */
export function lecturaCorrida({ lineas = [], listaGuardada = null } = {}) {
  const renglones = [];
  const mercaderia = (lineas ?? [])
    .map((l, i) => ({ l, i }))
    .filter(({ l }) => {
      const tipo = l?.tipoRenglon ?? l?.tipo ?? "MERCADERIA";
      return !tipo || tipo === "MERCADERIA";
    });
  for (const { l, i } of mercaderia) {
    const leido = l?.textoCrudo ?? l?.descripcion ?? null;
    // ── EL VÍNCULO CONFIRMADO MANDA SOBRE LA LISTA (Pritty, 2026-12-10) ────
    //
    // Si el código tiene vínculo activo con nombre, se compara contra ese
    // nombre y la lista no se mira: contradice solo si el papel dice otro
    // producto que TODOS los nombres confirmados. Dab sigue saltando —el 002530
    // confirmado como Limón contra un papel que dice Citronela—; una lista que
    // escribe distinto ("3 LTS" contra "3000CC X 6") ya no frena un papel bueno.
    const confirmados = nombresConfirmadosDelCodigo(listaGuardada, l?.codigoProveedor);
    const deLaLista = confirmados.length ? null : nombreDeLaListaParaElCodigo(listaGuardada, l?.codigoProveedor);
    const contradice = confirmados.length
      ? confirmados.every((n) => nombreQueContradiceLaLista(leido, n))
      : nombreQueContradiceLaLista(leido, deLaLista);
    if (!contradice) continue;
    const otro = nombraAOtro({ leido, codigo: l?.codigoProveedor, listaGuardada });
    // La otra mitad de la evidencia: OTRO renglón del papel, con otro código,
    // dice el producto de ESTE código. Es el código el que se corrió desde
    // allá (Dab: el 002530 del Limón llegó en el renglón del Citronela, y el
    // Limón dos renglones más abajo).
    const nombresDelCodigo = confirmados.length ? confirmados : [deLaLista];
    const propios = duenosDelCodigo(listaGuardada, l?.codigoProveedor).productos;
    const vecino = otro
      ? null
      : mercaderia.find(({ l: o }) => {
          if (o === l) return false;
          const suyos = duenosDelCodigo(listaGuardada, o?.codigoProveedor).productos;
          if ([...suyos].some((p) => propios.has(p))) return false;
          const dice = o?.textoCrudo ?? o?.descripcion ?? null;
          return nombresDelCodigo.some((n) => nombraA(dice, n));
        })?.l ?? null;
    renglones.push({
      orden: l?.orden ?? i + 1,
      codigo: l?.codigoProveedor ?? null,
      leido,
      deLaLista: confirmados.length ? confirmados[0] : deLaLista,
      corrido: otro != null || vecino != null,
      nombraA: otro,
      suCodigoDiceElRenglon: vecino ? vecino.orden ?? null : null,
    });
  }
  return { corrida: renglones.filter((r) => r.corrido).length >= MINIMO_RENGLONES_CORRIDOS, renglones };
}

/**
 * ¿ESTE PAPEL, COMO ESTÁ GUARDADO, ES UNA POSIBLE LECTURA CORRIDA? Con la lista
 * guardada de su proveedor. Para `codigoCompartidoDeVerdad`, que no cuenta los
 * papeles corridos como documento.
 *
 * @param prisma  el cliente o una transacción
 */
export async function papelCorrido(prisma, { grupoId, comprobanteId } = {}) {
  const c = await prisma.comprobanteProveedor.findFirst({
    where: { id: Number(comprobanteId), grupoId },
    select: { proveedorId: true, lineas: { orderBy: { orden: "asc" }, select: { orden: true, codigoProveedor: true, textoCrudo: true, tipoRenglon: true } } },
  });
  if (!c) return false;
  const listaGuardada = armarListaGuardada((await cargarListaGuardada(prisma, { grupoId, proveedorId: c.proveedorId })) ?? {});
  return lecturaCorrida({ lineas: c.lineas, listaGuardada }).corrida;
}
