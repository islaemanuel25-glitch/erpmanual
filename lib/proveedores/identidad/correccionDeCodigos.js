// lib/proveedores/identidad/correccionDeCodigos.js
//
// CORREGIR LOS CÓDIGOS DEL PROVEEDOR QUE APRENDIÓ EL MOTOR DE MACHEO
// (2026-12-07, `corregir_codigo_proveedor` del MCP).
//
// Lo único que se toca son las asociaciones del motor: `ProductoCodigoProveedor`
// (código o par de texto → producto) y las variedades de un surtido
// (`CodigoProveedorSurtido`). Nunca el sku, los códigos de barras, costos,
// precios, stock ni la ficha.
//
// Este módulo es PURO: decide qué escribir sobre una foto del estado y quien
// llama escribe (`correccionDeCodigosServer.js`). Nada de una regla nueva:
//
//   · la fila que se escribe la arma el motor (`filasDeIdentidad`) y, si ya hay
//     una con esa clave, la actualización también (`datosDeActualizacion`): el
//     código se guarda como lo guardaría el motor al aprenderlo;
//   · "el mismo código" es el de `claveDelCodigo` (sin ceros adelante), el que
//     usa el motor para saber si un código está compartido;
//   · la forma sin prefijo la contesta el motor (`formasSinPrefijo`), y un
//     código de barras nunca tiene forma corta;
//   · un surtido se reconoce con `surtidoDeLaLinea`, como en la cascada.
//
// ── UN CÓDIGO EN DOS PRODUCTOS ─────────────────────────────────────────────
//
// La tabla guarda un producto por código (`codigo_interno_unico_por_proveedor`).
// Cuando un proveedor usa el mismo código para dos productos de verdad, el motor
// ya sabe qué hacer (`codigoCompartido.js`, caso Dab 2530): el código queda en
// uno y el otro se reconoce por código + texto —el par de texto, `TXT:…`—, y la
// cascada desempata por precio. "Dejar en los dos" escribe exactamente eso, y
// por eso pide el texto con que el proveedor nombra al producto nuevo.

import { normalizarCodigo } from "@/lib/proveedores/listas/normalizarCodigo";
import { formasSinPrefijo, indexarCodigosProveedor, macheePorCodigo } from "@/lib/proveedores/listas/conciliarLista";
import { surtidoDeLaLinea } from "@/lib/compras-proveedor/comprobante/surtido";
import { claveDeAlias, datosDeActualizacion, esClaveDeAlias, filasDeIdentidad, METODO_DETECCION } from "./servicioIdentidad.js";
import { claveDelCodigo } from "./codigoCompartido.js";

/** Lo que se puede pedir en cada operación. */
export const TIPO_OPERACION = Object.freeze({
  AGREGAR: "agregar",
  QUITAR: "quitar",
  REEMPLAZAR: "reemplazar",
  AGREGAR_VARIEDAD: "agregarVariedad",
  QUITAR_VARIEDAD: "quitarVariedad",
});

/** Qué hacer cuando el código ya es de otro producto del mismo proveedor. */
export const SI_ES_DE_OTRO = Object.freeze({ MOVER: "mover", DEJAR_EN_LOS_DOS: "dejarEnLosDos" });

/** Cómo termina cada operación en el plan. */
export const RESULTADO = Object.freeze({ CAMBIA: "CAMBIA", NADA: "NADA", BLOQUEADA: "BLOQUEADA" });

/** Cómo termina cada vínculo al deshacer. */
export const AL_DESHACER = Object.freeze({ VUELVE: "VUELVE", YA_ESTA: "YA_ESTA", CAMBIO: "CAMBIO" });

/** Las tablas que se tocan. */
export const TABLA = Object.freeze({ VINCULO: "ProductoCodigoProveedor", SURTIDO: "CodigoProveedorSurtido" });

/**
 * El instante de la confirmación, que recién se conoce al escribir. En el plan
 * va este marcador: así la previsualización y la aplicación dan la misma huella.
 */
export const AHORA = "@ahora";

/** Una variedad de un surtido no puede quedar sola: con una no es un surtido. */
export const MIN_VARIEDADES = 2;

/** Lo que se guarda y se compara de cada fila: lo que una corrección puede cambiar. */
export const CAMPOS_VINCULO = Object.freeze([
  "productoBaseId",
  "codigoInterno",
  "activo",
  "descripcionProveedor",
  "descripcionNormalizada",
  "presentacionProveedor",
  "unidadesPorPresentacion",
  "origenAlta",
  "metodoDeteccion",
  "confirmadaPorUsuarioId",
  "confirmadaEn",
]);
export const CAMPOS_SURTIDO = Object.freeze(["codigoInterno", "candidatos"]);

const fechaComoTexto = (v) => (v == null ? null : v === AHORA ? AHORA : new Date(v).toISOString());

/** El estado de una fila de vínculo, comparable y guardable en la Bitácora. */
export function estadoDelVinculo(v) {
  if (!v) return null;
  const e = {};
  for (const c of CAMPOS_VINCULO) e[c] = v[c] ?? null;
  e.productoBaseId = e.productoBaseId == null ? null : Number(e.productoBaseId);
  e.activo = v.activo !== false;
  e.confirmadaEn = fechaComoTexto(v.confirmadaEn);
  return e;
}

/** El estado de un surtido. */
export function estadoDelSurtido(s) {
  if (!s) return null;
  return { codigoInterno: s.codigoInterno ?? null, candidatos: (s.candidatos ?? []).map(Number) };
}

/** El estado de una fila según su tabla. */
export const estadoDe = (tabla, fila) => (tabla === TABLA.SURTIDO ? estadoDelSurtido(fila) : estadoDelVinculo(fila));

/** Un JSON con las claves ordenadas: para comparar estados sin que mande el orden. */
export function estable(valor) {
  const normal = (v) => {
    if (Array.isArray(v)) return v.map(normal);
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) if (v[k] !== undefined) out[k] = normal(v[k]);
      return out;
    }
    return v;
  };
  return JSON.stringify(normal(valor));
}

const mismoEstado = (a, b) => estable(a ?? null) === estable(b ?? null);
const clave = (c) => claveDelCodigo(c);
const esCodigo = (v) => v?.codigoInterno && !esClaveDeAlias(v.codigoInterno);

/**
 * LO QUE DICE EL MOTOR SOBRE CÓMO SE IMPRIME UN CÓDIGO GUARDADO.
 * Las formas sin prefijo de un código de un producto, con el índice de los
 * vínculos activos que se le pase.
 */
export function formasDelCodigo(vinculosActivos, codigo, productoBaseId) {
  return formasEnElIndice(indexarCodigosProveedor(vinculosActivos), codigo, productoBaseId);
}

/**
 * Lo mismo, con el índice ya armado (2026-12-09). Armar el índice recorre
 * TODOS los vínculos del proveedor: llamarlo una vez por vínculo, adentro de
 * un `filter`, hacía cuadrática cada operación. Con los vínculos de Arcor eso
 * era casi un segundo por operación, y 16 operaciones vencían la transacción.
 * Quien recorre muchos vínculos sobre el mismo estado arma el índice UNA vez.
 */
export function formasEnElIndice(indice, codigo, productoBaseId) {
  if (!codigo || esClaveDeAlias(codigo)) return [];
  return formasSinPrefijo(indice, codigo, productoBaseId);
}

// ── EL PLAN ────────────────────────────────────────────────────────────────

/**
 * Qué escribiría una corrección, operación por operación, sobre la foto del
 * estado. No escribe nada.
 *
 * @param vinculos     TODAS las filas de `ProductoCodigoProveedor` del proveedor en la empresa (también las dadas de baja)
 * @param surtidos     las filas de `CodigoProveedorSurtido` del proveedor en la empresa
 * @param productos    Map id → nombre de los productos de la empresa que nombran las operaciones (y los que ya tienen vínculo)
 * @param operaciones  lo pedido, en orden
 * @returns `{ pasos, escrituras, bloqueadas, cambia, huella }`
 */
export function planificarCorreccion({ grupoId, proveedorId, usuarioId, vinculos = [], surtidos = [], productos = new Map(), operaciones = [] }) {
  // La foto se trabaja en una copia: cada operación ve lo que dejaron las anteriores.
  const filas = vinculos.map((v) => ({ ...v, _clave: `${TABLA.VINCULO}:${v.id}` }));
  const surt = surtidos.map((s) => ({ ...s, candidatos: (s.candidatos ?? []).map(Number), _clave: `${TABLA.SURTIDO}:${s.id}` }));
  const originales = new Map([
    ...vinculos.map((v) => [`${TABLA.VINCULO}:${v.id}`, { tabla: TABLA.VINCULO, id: v.id, antes: estadoDelVinculo(v) }]),
    ...surtidos.map((s) => [`${TABLA.SURTIDO}:${s.id}`, { tabla: TABLA.SURTIDO, id: s.id, antes: estadoDelSurtido(s) }]),
  ]);
  let nuevas = 0;
  const nombre = (id) => productos.get(Number(id)) ?? `producto #${id}`;
  const activos = () => filas.filter((v) => v.activo !== false);
  const pasos = [];

  for (const [i, op] of operaciones.entries()) {
    // Cada operación es atómica sobre la copia: si se bloquea, la copia vuelve.
    const respaldoFilas = filas.map((f) => ({ ...f }));
    const respaldoSurt = surt.map((s) => ({ ...s, candidatos: [...s.candidatos] }));
    const respaldoNuevas = nuevas;
    const paso = { n: i + 1, tipo: op?.tipo, productoId: Number(op?.productoId) || null, producto: op?.productoId ? nombre(op.productoId) : null, codigo: op?.codigo ?? null, resultado: null, texto: "", avisos: [] };
    if (op?.codigoAnterior) paso.codigoAnterior = op.codigoAnterior;
    pasos.push(paso);
    const bloquear = (texto) => {
      paso.resultado = RESULTADO.BLOQUEADA;
      paso.texto = texto;
    };
    const nada = (texto) => {
      paso.resultado = RESULTADO.NADA;
      paso.texto = texto;
    };

    const P = Number(op?.productoId);
    if (!P || !productos.has(P)) {
      bloquear(`El producto #${op?.productoId ?? "?"} no existe en tu empresa.`);
      continue;
    }

    /** Escribe el vínculo como lo escribiría el motor: crea, o actualiza el que tiene esa clave. */
    const escribirFila = (fila) => {
      const existente = filas.find((v) => v.codigoInterno === fila.codigoInterno);
      if (!existente) {
        nuevas += 1;
        filas.push({ ...fila, id: null, _clave: `${TABLA.VINCULO}:nuevo:${fila.codigoInterno}`, _nueva: nuevas });
        return;
      }
      const { data } = datosDeActualizacion({ existente, entrante: fila });
      Object.assign(existente, data);
    };
    const filaDelMotor = ({ codigoProveedor = null, descripcionProveedor = null }) =>
      filasDeIdentidad({
        grupoId,
        proveedorId,
        productoBaseId: P,
        codigoProveedor,
        descripcionProveedor,
        metodoDeteccion: METODO_DETECCION.MANUAL,
        confirmadaPorUsuarioId: usuarioId,
        confirmadaEn: AHORA,
      });

    /** Agrega el código a P sobre la copia. Devuelve el texto, o `{ bloqueo }` / `{ nada }`. */
    const agregar = (codigoPedido, { siEsDeOtro, descripcion }) => {
      const codigo = normalizarCodigo(codigoPedido);
      if (!codigo || esClaveDeAlias(codigo)) return { bloqueo: "El código está vacío." };
      if (surtidoDeLaLinea({ linea: { codigoProveedor: codigo }, surtidos: surt })) {
        const s = surtidoDeLaLinea({ linea: { codigoProveedor: codigo }, surtidos: surt });
        return {
          bloqueo: `El código ${codigo} es un SURTIDO de este proveedor (${s.candidatos.map(nombre).join(", ")}): no se ata a una sola variedad, porque la próxima factura cargaría el renglón entero a ella. Lo que se puede es agregar o quitar variedades del surtido (agregarVariedad / quitarVariedad).`,
        };
      }
      const mismos = activos().filter((v) => esCodigo(v) && clave(v.codigoInterno) === clave(codigo));
      if (mismos.some((v) => Number(v.productoBaseId) === P)) {
        const ya = mismos.find((v) => Number(v.productoBaseId) === P);
        return { nada: `${nombre(P)} ya tiene el código ${ya.codigoInterno}: no se hace nada.` };
      }
      const deOtros = mismos.filter((v) => Number(v.productoBaseId) !== P);
      const [fila] = filaDelMotor({ codigoProveedor: codigo, descripcionProveedor: descripcion }).filter((f) => f.codigoInterno === codigo);
      if (!deOtros.length) {
        escribirFila(fila);
        return { texto: `Se agrega el código ${codigo} a ${nombre(P)}.` };
      }
      const otros = [...new Set(deOtros.map((v) => nombre(v.productoBaseId)))].join(", ");
      if (siEsDeOtro === SI_ES_DE_OTRO.MOVER) {
        for (const v of deOtros) if (v.codigoInterno !== codigo) v.activo = false;
        escribirFila(fila);
        return { texto: `El código ${codigo} se mueve de ${otros} a ${nombre(P)}: ${otros} deja de tenerlo.` };
      }
      if (siEsDeOtro === SI_ES_DE_OTRO.DEJAR_EN_LOS_DOS) {
        const alias = claveDeAlias(descripcion);
        if (!alias) {
          return {
            bloqueo: `El código ${codigo} ya es de ${otros}. Para dejarlo en los dos hace falta el texto con que el proveedor nombra a ${nombre(P)} (descripcionProveedor): la tabla guarda un producto por código, y el motor reconoce al segundo por código + texto, como un código compartido.`,
          };
        }
        const delTexto = activos().find((v) => v.codigoInterno === alias);
        if (delTexto && Number(delTexto.productoBaseId) === P) return { nada: `${nombre(P)} ya se reconoce por el texto "${descripcion}": no se hace nada.` };
        if (delTexto) return { bloqueo: `El texto "${descripcion}" ya reconoce a ${nombre(delTexto.productoBaseId)}: elegí otro texto o corregí ese primero.` };
        const [filaTexto] = filaDelMotor({ descripcionProveedor: descripcion }).filter((f) => f.codigoInterno === alias);
        escribirFila(filaTexto);
        return {
          texto: `El código ${codigo} queda en ${otros} y ${nombre(P)} se reconoce por código + texto ("${descripcion}"): cuando un renglón traiga ese código, el motor desempata por el texto y el precio, como un código compartido.`,
        };
      }
      return {
        bloqueo: `El código ${codigo} ya está vinculado a ${otros}, del mismo proveedor. Hay proveedores que usan un código para dos productos, así que no se decide solo: decí qué hacer con siYaEsDeOtro — "mover" (pasa a ${nombre(P)} y ${otros} lo pierde) o "dejarEnLosDos" (queda en ${otros} y ${nombre(P)} se reconoce por código + texto; pide descripcionProveedor).`,
      };
    };

    /** Los vínculos de código de P que el código pedido nombra: el mismo código, o su forma sin prefijo según el motor. */
    const deP = (codigoPedido) => {
      const k = clave(codigoPedido);
      if (!k) return [];
      const act = activos();
      const suyos = act.filter((v) => esCodigo(v) && Number(v.productoBaseId) === P);
      if (!suyos.length) return [];
      const indice = indexarCodigosProveedor(act);
      return suyos.filter((v) => clave(v.codigoInterno) === k || formasEnElIndice(indice, v.codigoInterno, P).some((f) => clave(f.codigo) === k));
    };
    const quitar = (codigoPedido) => {
      const codigo = normalizarCodigo(codigoPedido);
      const s = surtidoDeLaLinea({ linea: { codigoProveedor: codigo }, surtidos: surt });
      if (s && s.candidatos.includes(P)) {
        return { bloqueo: `El código ${codigo} es un SURTIDO del que ${nombre(P)} es una variedad: no es un vínculo propio. Para sacarlo del surtido, quitarVariedad.` };
      }
      const objetivo = deP(codigo);
      if (!objetivo.length) return { nada: `${nombre(P)} no tiene el código ${codigo ?? codigoPedido}: no se hace nada.` };
      for (const v of objetivo) v.activo = false;
      const cuales = objetivo.map((v) => v.codigoInterno).join(", ");
      return { texto: `Se da de baja el código ${cuales} de ${nombre(P)} (no se borra: queda dado de baja, como lo hace el motor).` };
    };

    const antes = activos().map((v) => ({ ...v }));
    let r;
    switch (op?.tipo) {
      case TIPO_OPERACION.AGREGAR:
        r = agregar(op.codigo, { siEsDeOtro: op.siYaEsDeOtro, descripcion: op.descripcionProveedor });
        break;
      case TIPO_OPERACION.QUITAR:
        r = quitar(op.codigo);
        break;
      case TIPO_OPERACION.REEMPLAZAR: {
        if (!op.codigoAnterior) {
          r = { bloqueo: "Para reemplazar hace falta el código anterior (codigoAnterior)." };
          break;
        }
        if (clave(op.codigoAnterior) === clave(op.codigo)) {
          r = { nada: `El código nuevo y el anterior son el mismo (${normalizarCodigo(op.codigo)}): no se hace nada.` };
          break;
        }
        const q = quitar(op.codigoAnterior);
        if (q.bloqueo) {
          r = q;
          break;
        }
        if (q.nada) {
          r = { bloqueo: `${nombre(P)} no tiene el código ${normalizarCodigo(op.codigoAnterior)}: no hay qué reemplazar. Para sumar el nuevo sin sacar nada, agregar.` };
          break;
        }
        const a = agregar(op.codigo, { siEsDeOtro: op.siYaEsDeOtro, descripcion: op.descripcionProveedor });
        r = a.bloqueo ? a : a.nada ? { texto: `${q.texto} ${a.nada.replace(": no se hace nada.", ".")}` } : { texto: `${q.texto} ${a.texto}` };
        break;
      }
      case TIPO_OPERACION.AGREGAR_VARIEDAD:
      case TIPO_OPERACION.QUITAR_VARIEDAD: {
        const codigo = normalizarCodigo(op.codigo);
        const s = surtidoDeLaLinea({ linea: { codigoProveedor: codigo }, surtidos: surt });
        if (!s) {
          r = { bloqueo: `No hay ningún surtido con el código ${codigo ?? op.codigo} para este proveedor. Los surtidos se crean dividiendo un renglón en la recepción.` };
          break;
        }
        const esta = s.candidatos.includes(P);
        if (op.tipo === TIPO_OPERACION.AGREGAR_VARIEDAD) {
          if (esta) r = { nada: `${nombre(P)} ya es una variedad del surtido ${s.codigoInterno}: no se hace nada.` };
          else {
            s.candidatos = [...s.candidatos, P];
            r = { texto: `${nombre(P)} pasa a ser una variedad del surtido ${s.codigoInterno}.` };
          }
        } else if (!esta) r = { nada: `${nombre(P)} no es una variedad del surtido ${s.codigoInterno}: no se hace nada.` };
        else if (s.candidatos.length - 1 < MIN_VARIEDADES) {
          r = { bloqueo: `El surtido ${s.codigoInterno} quedaría con menos de ${MIN_VARIEDADES} variedades, y eso ya no es un surtido. Se deshace desde la recepción que lo creó (deshacer la división).` };
        } else {
          s.candidatos = s.candidatos.filter((c) => c !== P);
          r = { texto: `${nombre(P)} deja de ser una variedad del surtido ${s.codigoInterno}.` };
        }
        break;
      }
      default:
        r = { bloqueo: `Operación desconocida: ${op?.tipo ?? "(vacía)"}.` };
    }

    if (r.bloqueo) {
      bloquear(r.bloqueo);
      filas.splice(0, filas.length, ...respaldoFilas);
      surt.splice(0, surt.length, ...respaldoSurt);
      nuevas = respaldoNuevas;
      continue;
    }
    if (r.nada) {
      nada(r.nada);
      continue;
    }
    paso.resultado = RESULTADO.CAMBIA;
    paso.texto = r.texto;
    paso.avisos = avisosDeFormaCorta({ antes, despues: activos(), productoBaseId: P, nombre });
  }

  // Las escrituras: cada fila tocada, con cómo estaba y cómo queda.
  const escrituras = [];
  for (const f of filas) {
    const despues = estadoDelVinculo(f);
    const orig = originales.get(f._clave);
    if (orig && mismoEstado(orig.antes, despues)) continue;
    if (!orig && despues.activo === false) continue;
    escrituras.push({ tabla: TABLA.VINCULO, id: orig ? orig.id : null, antes: orig ? orig.antes : null, despues, producto: nombre(despues.productoBaseId), ...(orig ? {} : { orden: f._nueva }) });
  }
  for (const s of surt) {
    const despues = estadoDelSurtido(s);
    const orig = originales.get(s._clave);
    if (mismoEstado(orig.antes, despues)) continue;
    escrituras.push({ tabla: TABLA.SURTIDO, id: orig.id, antes: orig.antes, despues });
  }
  escrituras.sort((a, b) => (a.id == null) - (b.id == null) || (a.id ?? a.orden) - (b.id ?? b.orden) || a.tabla.localeCompare(b.tabla));

  const bloqueadas = pasos.filter((p) => p.resultado === RESULTADO.BLOQUEADA).length;
  return {
    pasos,
    escrituras: escrituras.map(({ orden, ...e }) => e),
    bloqueadas,
    cambia: escrituras.length > 0,
    // Atada al estado EXACTO que se previsualizó: la foto entera del proveedor
    // (no solo las filas que se escriben: un vínculo nuevo en otro código cambia
    // los avisos de la forma corta sin cambiar las escrituras), lo que se mostró
    // y lo que se va a escribir.
    huella: estable({
      proveedorId: Number(proveedorId),
      foto: {
        vinculos: vinculos.map((v) => ({ id: v.id, ...estadoDelVinculo(v) })).sort((a, b) => a.id - b.id),
        surtidos: surtidos.map((s) => ({ id: s.id, ...estadoDelSurtido(s) })).sort((a, b) => a.id - b.id),
      },
      pasos: pasos.map(({ resultado, texto, avisos }) => ({ resultado, texto, avisos })),
      escrituras: escrituras.map(({ tabla, id, antes, despues }) => ({ tabla, id, antes, despues })),
    }),
  };
}

/**
 * LO QUE LA FORMA SIN PREFIJO CHOCA, dicho para quien corrige. No bloquea:
 * informa qué va a hacer el motor con el papel que imprime la forma corta.
 */
export function avisosDeFormaCorta({ antes = [], despues = [], productoBaseId, nombre = (id) => `producto #${id}` }) {
  const P = Number(productoBaseId);
  const avisos = [];
  // Los ids que ya eran de P y estaban activos, en un Set: buscarlos con
  // `antes.some` por cada fila de `despues` era cuadrático.
  const yaEranDeP = new Set(antes.filter((a) => a.id != null && a.activo !== false && Number(a.productoBaseId) === P).map((a) => a.id));
  const nuevos = despues.filter((v) => esCodigo(v) && Number(v.productoBaseId) === P && !yaEranDeP.has(v.id));
  if (!nuevos.length) return avisos;
  const indice = indexarCodigosProveedor(despues);
  // El índice de `antes`, UNA vez: armarlo por cada código de otro producto
  // era cuadrático por operación (ver `formasEnElIndice`).
  const indiceAntes = indexarCodigosProveedor(antes);
  const deOtros = antes.filter((a) => esCodigo(a) && Number(a.productoBaseId) !== P);
  for (const v of nuevos) {
    // 1 · La forma corta del código nuevo también machea con otro producto.
    for (const f of formasSinPrefijo(indice, v.codigoInterno, P)) {
      if (f.vinculaSolo) continue;
      const otros = macheePorCodigo(indice, { codigoCrudo: f.codigo }).candidatos.filter((c) => Number(c.productoBaseId) !== P).map((c) => nombre(c.productoBaseId));
      avisos.push(`La forma sin prefijo ${f.codigo} (como la imprime el papel) también machea con ${[...new Set(otros)].join(", ")}: con ese código el motor va a preguntar.`);
    }
    // 2 · El código nuevo es la forma corta de un código de otro producto: el
    //     papel que lo imprime machea hoy por terminación con ése, y pasa a
    //     machear exacto con este.
    for (const otro of deOtros) {
      const formas = formasEnElIndice(indiceAntes, otro.codigoInterno, otro.productoBaseId);
      if (formas.some((f) => clave(f.codigo) === clave(v.codigoInterno))) {
        avisos.push(`El papel que imprime ${v.codigoInterno} hoy machea por terminación con ${otro.codigoInterno} (${nombre(otro.productoBaseId)}); con este código pasa a machear exacto con ${nombre(P)}.`);
      }
    }
  }
  return avisos;
}

// ── LO QUE SE ANOTA EN LA BITÁCORA ─────────────────────────────────────────

const siNo = (v) => (v == null ? null : v ? "Sí" : "No");

/**
 * Las entradas de la fila de la Bitácora: una por fila tocada, legible y con
 * su estado completo antes y después (`vinculo`), que es lo que lee el deshacer.
 */
export function cambiosParaLaBitacora(escrituras = [], { nombre = (id) => `producto #${id}` } = {}) {
  return escrituras.map((e) => {
    if (e.tabla === TABLA.SURTIDO) {
      const variedades = (s) => (s ? s.candidatos.map(nombre).join(", ") : null);
      return {
        entidad: "Surtido del proveedor",
        nombre: `Surtido ${e.despues.codigoInterno}`,
        id: String(e.id),
        vinculo: { tabla: e.tabla, id: e.id, antes: e.antes, despues: e.despues },
        campos: [{ label: "Variedades", antes: variedades(e.antes), despues: variedades(e.despues) }],
      };
    }
    const codigo = e.despues.codigoInterno;
    const que = esClaveDeAlias(codigo) ? `Texto "${e.despues.descripcionProveedor ?? codigo}"` : `Código ${codigo}`;
    const campos = [];
    if (Number(e.antes?.productoBaseId) !== Number(e.despues.productoBaseId) || !e.antes) {
      campos.push({ label: "Producto", antes: e.antes ? nombre(e.antes.productoBaseId) : null, despues: nombre(e.despues.productoBaseId) });
    }
    if ((e.antes?.activo ?? null) !== e.despues.activo) campos.push({ label: "Activo", antes: siNo(e.antes?.activo), despues: siNo(e.despues.activo) });
    return {
      entidad: "Código del proveedor",
      nombre: `${que} → ${nombre(e.despues.productoBaseId)}`,
      id: e.id == null ? "" : String(e.id),
      vinculo: { tabla: e.tabla, id: e.id, antes: e.antes, despues: e.despues },
      campos,
    };
  });
}

/** El `despues` con el instante real de la confirmación. */
export function conInstante(estado, instante) {
  if (!estado || estado.confirmadaEn !== AHORA) return estado;
  return { ...estado, confirmadaEn: new Date(instante).toISOString() };
}

// ── DESHACER ───────────────────────────────────────────────────────────────

/**
 * Qué hacer con cada fila de una corrección al deshacerla.
 *
 * Una fila vuelve SOLO si sigue exactamente como la dejó la corrección. Si
 * después alguien la tocó —otra corrección, o el motor aprendió algo en una
 * factura o una lista—, no se toca y se dice; si ya está como antes, tampoco.
 *
 * @param cambios   los `vinculo` de la fila de la Bitácora (`{ tabla, id, antes, despues }`)
 * @param actuales  Map `${tabla}:${id}` → fila actual (o null si ya no existe)
 */
export function planDeDeshacer({ cambios = [], actuales = new Map(), nombre = (id) => `producto #${id}` }) {
  return cambios.map((c) => {
    const fila = actuales.get(`${c.tabla}:${c.id}`) ?? null;
    const ahora = estadoDe(c.tabla, fila);
    const que = c.tabla === TABLA.SURTIDO ? `el surtido ${c.despues.codigoInterno}` : `${esClaveDeAlias(c.despues.codigoInterno) ? "el texto" : "el código"} ${c.despues.codigoInterno} (${nombre(c.despues.productoBaseId)})`;
    const base = { tabla: c.tabla, id: c.id, antes: c.antes, despues: c.despues, ahora };
    if (mismoEstado(ahora, c.antes)) return { ...base, decision: AL_DESHACER.YA_ESTA, texto: `${que} ya está como antes de la corrección.` };
    if (mismoEstado(ahora, c.despues)) {
      const texto = c.antes == null ? `${que} se borra: lo había creado la corrección.` : `${que} vuelve a como estaba.`;
      return { ...base, decision: AL_DESHACER.VUELVE, texto };
    }
    return {
      ...base,
      decision: AL_DESHACER.CAMBIO,
      texto: `${que} cambió después de la corrección (otra corrección, o el motor lo aprendió en una factura o una lista): no se toca.`,
    };
  });
}

/** La huella de un plan de deshacer: lo que tiene que seguir igual para aplicarlo. */
export const huellaDelDeshacer = (items = []) => estable(items.map(({ tabla, id, decision, ahora }) => ({ tabla, id, decision, ahora })));
