// lib/mcp/gastoDelChat.js
//
// REGISTRAR UN GASTO POR DICTADO: las piezas puras de `registrar_gasto`.
//
// La herramienta hace lo que hace "Nuevo gasto" de Finanzas → Gastos
// (`components/finanzas/gastos/ModalNuevoGasto.jsx`) con sus mismas rutas, y
// estas son las piezas que deciden algo sin tocar la base:
//
//   · qué categoría es lo que dijo el usuario, entre las que ofrece la pantalla
//     (`/api/finanzas/gastos/categorias`, sin "Consumo del personal", que no se
//     carga a mano). Clara: el id, el nombre exacto o la única que coincide. Lo
//     demás vuelve pendiente con candidatos: la IA no elige ni crea una;
//   · la forma de pago: "pendiente" es "Queda pendiente"; un medio es "Pagar
//     ahora" por el total, con los medios de la pantalla (`MEDIOS_PAGO_GASTO`);
//   · de qué caja sale un efectivo, con la regla de `CamposDeOrigenDelPago`:
//     los turnos operativos de la ubicación; si hay uno solo, ése; si hay
//     varios, hay que decir cuál;
//   · el cuerpo del POST, con `cuerpoDelNuevoGasto`, el mismo que arma el modal.

import { normalizarTexto } from "@/lib/productos/busquedaFuzzyProducto";
import { MEDIO_PAGO_GASTO, ROTULO_MEDIO_GASTO } from "@/lib/finanzas/gastos";
import { medioTocaLaCaja } from "@/lib/finanzas/pagosProveedores";
import { CATEGORIA_CONSUMO_PERSONAL } from "@/lib/pos-ventas/consumoPersonal";
import { PAGO_AL_CREAR, cuerpoDelNuevoGasto } from "@/lib/finanzas/nuevoGasto";
import { mismosCuerpos } from "@/lib/mcp/confirmaciones";

/** Las formas de pago que acepta el chat: los medios de la pantalla y "pendiente". */
export const FORMA_DE_PAGO = Object.freeze({
  PENDIENTE: "pendiente",
  EFECTIVO: "efectivo",
  TRANSFERENCIA: "transferencia",
  MERCADO_PAGO: "mercado_pago",
  OTRO: "otro",
});

const MEDIO_DE_LA_FORMA = Object.freeze({
  [FORMA_DE_PAGO.EFECTIVO]: MEDIO_PAGO_GASTO.EFECTIVO,
  [FORMA_DE_PAGO.TRANSFERENCIA]: MEDIO_PAGO_GASTO.TRANSFERENCIA,
  [FORMA_DE_PAGO.MERCADO_PAGO]: MEDIO_PAGO_GASTO.MERCADO_PAGO,
  [FORMA_DE_PAGO.OTRO]: MEDIO_PAGO_GASTO.OTRO,
});

/** El medio del pago inicial, o null si queda pendiente. */
export const medioDeLaForma = (forma) => MEDIO_DE_LA_FORMA[forma] ?? null;

/** Las categorías que ofrece "Nuevo gasto": las de la ruta, sin el consumo del personal. */
export const categoriasDeLaPantalla = (categorias = []) => categorias.filter((c) => c.nombre !== CATEGORIA_CONSUMO_PERSONAL);

/**
 * LO QUE DIJO EL USUARIO, ENTRE UNAS OPCIONES CON NOMBRE: el nombre exacto (sin
 * acentos ni mayúsculas) o la única que coincide en parte. Si no da UNA, no
 * elige: devuelve las parecidas (vacío si ninguna). La usan la categoría de un
 * gasto y el proveedor de un pago.
 *
 * @returns {{ elegida: object } | { parecidas: object[] }}
 */
export function coincidenciaPorNombre(texto, opciones = []) {
  const t = normalizarTexto(texto);
  if (!t) return { parecidas: [] };
  const exacta = opciones.filter((o) => normalizarTexto(o.nombre) === t);
  if (exacta.length === 1) return { elegida: exacta[0] };
  const parecidas = opciones.filter((o) => {
    const n = normalizarTexto(o.nombre);
    return n.includes(t) || t.includes(n);
  });
  return parecidas.length === 1 ? { elegida: parecidas[0] } : { parecidas };
}

/**
 * QUÉ CATEGORÍA ES, entre las que ofrece la pantalla.
 *
 * @returns {{ categoria } | { pendiente: string, candidatos: object[] }}
 */
export function categoriaDelGasto({ categoria, categoriaId = null }, categorias = []) {
  const ofrecidas = categoriasDeLaPantalla(categorias);
  const candidatos = (cs) => cs.map((c) => ({ categoriaId: c.id, nombre: c.nombre }));
  if (categoriaId) {
    const elegida = ofrecidas.find((c) => c.id === categoriaId);
    return elegida ? { categoria: elegida } : { pendiente: `La categoría ${categoriaId} no es una de las de Gastos. Elegí una de las candidatas.`, candidatos: candidatos(ofrecidas) };
  }
  if (!normalizarTexto(categoria)) return { pendiente: "Falta la categoría del gasto. Preguntale al usuario cuál es.", candidatos: candidatos(ofrecidas) };
  const c = coincidenciaPorNombre(categoria, ofrecidas);
  if (c.elegida) return { categoria: c.elegida };
  if (c.parecidas.length > 1) {
    return { pendiente: `«${categoria}» coincide con ${c.parecidas.length} categorías. Preguntale al usuario cuál es y llamá de nuevo con su categoriaId.`, candidatos: candidatos(c.parecidas) };
  }
  return {
    pendiente: `No hay una categoría de gasto «${categoria}». No se crean categorías desde el chat: preguntale al usuario cuál de éstas es y llamá de nuevo con su categoriaId.`,
    candidatos: candidatos(ofrecidas),
  };
}

/**
 * DE QUÉ CAJA SALE UN EFECTIVO, con los turnos operativos de la ubicación.
 *
 * @returns {{ turno } | { pendiente: string, candidatos: object[] }}
 */
export function cajaDelGasto({ turnoId = null }, turnos = [], { local = "esta ubicación", que = "el gasto" } = {}) {
  const candidatos = turnos.map((t) => ({ turnoId: t.id, quien: t.quien ?? null, apertura: t.apertura ?? null }));
  if (turnoId) {
    const elegido = turnos.find((t) => t.id === turnoId);
    return elegido ? { turno: elegido } : { pendiente: `La caja #${turnoId} no está abierta en ${local}. Elegí una de las abiertas.`, candidatos };
  }
  if (turnos.length === 1) return { turno: turnos[0] };
  if (turnos.length === 0) {
    return { pendiente: `En efectivo, ${que} sale de una caja abierta, y en ${local} no hay ninguna. Que el usuario abra la caja o elija otra forma de pago.`, candidatos: [] };
  }
  return { pendiente: `En ${local} hay ${turnos.length} cajas abiertas. Preguntale al usuario de cuál sale el efectivo y llamá de nuevo con su turnoId.`, candidatos };
}

/** Lo que falta de un gasto para poder registrarlo, en criollo; null si no falta nada. */
export function queFaltaDelGasto(g) {
  const faltan = [];
  if (!(Number(g.importe) > 0)) faltan.push("el importe (mayor a cero)");
  if (!g.formaPago) faltan.push("la forma de pago ('pendiente' si queda a pagar, o 'efectivo', 'transferencia', 'mercado_pago', 'otro')");
  return faltan.length ? `Falta ${faltan.join(" y ")}.` : null;
}

/**
 * EL CUERPO DEL POST DE "NUEVO GASTO", con la misma función que el modal. El
 * concepto ("Qué fue el gasto", obligatorio en la pantalla) es el detalle que
 * dio el usuario, y si no dio ninguno, lo que dijo para la categoría: sus
 * palabras, no unas inventadas. Un pago inicial es por el total.
 */
export function cuerpoDelGastoDictado(g, { categoria, turno = null, fecha, clave }) {
  const medio = medioDeLaForma(g.formaPago);
  const concepto = String(g.detalle ?? "").trim() || String(g.categoria ?? "").trim() || categoria.nombre;
  return cuerpoDelNuevoGasto(
    {
      categoriaId: String(categoria.id),
      concepto,
      total: g.importe,
      fecha,
      beneficiario: "",
      comprobante: g.comprobante ?? "",
      vencimiento: "",
      pago: medio ? PAGO_AL_CREAR.AHORA : PAGO_AL_CREAR.PENDIENTE,
      monto: g.importe,
      medio: medio ?? MEDIO_PAGO_GASTO.TRANSFERENCIA,
      turnoId: turno ? String(turno.id) : "",
      // Fuera de efectivo, el pago es del día del gasto.
      fechaPago: fecha,
    },
    clave
  );
}

/** Dónde impacta, dicho como lo dice la lista de Gastos. */
export function dondeImpacta(g, turno) {
  const medio = medioDeLaForma(g.formaPago);
  if (!medio) return "Queda pendiente de pago en Finanzas → Gastos: no sale plata ahora.";
  if (medioTocaLaCaja(medio)) return `Sale del efectivo de la Caja #${turno.id}${turno.quien ? ` (${turno.quien})` : ""}.`;
  return `Se paga desde Finanzas · ${ROTULO_MEDIO_GASTO[medio].toLowerCase()}: no toca ninguna caja.`;
}

/** Lo que tiene que seguir igual entre previsualizar y confirmar: `mismosCuerpos`, compartida con los pagos. */
export const mismosGastos = mismosCuerpos;
