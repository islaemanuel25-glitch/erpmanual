// lib/auditoria/interceptor.js
//
// Interceptor de escrituras de Prisma que puebla la bitácora central. Diseño v2:
//
//  - UNA acción de negocio = UNA fila. Las escrituras del request se acumulan en
//    un buffer (en el store del ALS) y se vuelcan en UNA sola fila al final del
//    request. El flush se dispara con `after()` de next/server, PERO registrado
//    desde getUsuarioSession (lib/auth.js) — no desde acá: dentro del hook de la
//    extensión Prisma el ALS de request de Next ya no está y after() no funciona
//    (validado en spike). Acá solo llenamos el buffer y exponemos el flush.
//  - DIFF correcto: el "antes" se captura en el PRIMER contacto con cada entidad
//    (pre-write); el "después" se re-lee al final. Campos sin cambio se descartan.
//  - LEGIBLE: el flush arma `cambios` = [{ entidad, nombre, campos:[{label,antes,
//    despues}] }] con nombres criollos y valores formateados (lib/auditoria/formato).
//  - BEST-EFFORT: nunca rompe el negocio; usa el cliente `base` (sin extender)
//    para reads/insert → sin recursión.
//  - UNA SOLA CONEXIÓN POR TRANSACCIÓN (AUD-54, 2026-12-20): adentro de una
//    transacción interactiva, las lecturas del "antes" y del "después" van por
//    la conexión de ESA transacción (`lectorDe`), no por el cliente base. Ver
//    el bloque de `conTransaccionALaVista`.

import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";
import { getStore } from "./contexto";
import { labelDe, formatValor } from "./formato";
import { ACCION_DESCARTE_POR_ACEPTAR } from "../pedidos/loPorAceptar.js";
import { anotarBitacoraDePrueba, capturaQueAnota } from "./pruebaEnCurso";

const CAP = 500;

const SENSIBLES = new Set([
  "password", "passwordHash", "pinHash", "pin",
  "token", "secret", "authSecret", "auth_secret",
]);
const REDACT = "[REDACTADO]";
const IGNORAR_EN_DIFF = new Set(["id", "updatedAt", "createdAt"]);

// Cliente base sin extender (lo setea auditoriaExtension). Lo usa el flush.
//
// ANCLADO EN globalThis, por la misma razón que el AsyncLocalStorage de
// `contexto.js`: Turbopack re-evalúa este módulo y cada evaluación arranca con
// sus variables en cero. En desarrollo `lib/prisma.js` cachea el cliente
// extendido en `global.prisma`, así que el cliente sobrevive a la re-evaluación
// y esta referencia no: quedaba en null en la instancia donde corre el flush.
//
// El síntoma no era un error sino silencio. Medido con el módulo instrumentado:
// `auditoriaExtension` evaluada dos veces en una sola corrida, `programarFlush`
// con baseRef en false y el `after()` saliendo por la puerta del `if (baseRef)`
// sin escribir nada. Ninguna edición de producto llegaba a la bitácora en
// desarrollo, y eso impedía distinguir un bug del entorno.
const refs = globalThis.__auditoriaRefs || (globalThis.__auditoriaRefs = { base: null });

// ---------------------------------------------------------------------------
// ALLOW-LIST: qué modelos/operaciones se auditan.
// ---------------------------------------------------------------------------
const ALLOW = {
  // `updateMany`: confirmar y marcar enviado escriben con el estado esperado
  // en el `where` (`lib/compras-proveedor/cambiarEstadoDelPedido.js`).
  PedidoProveedor: ["update", "updateMany"],
  Transferencia: ["update", "updateMany"],
  PosTransferencia: ["delete", "deleteMany"],
  // Las líneas de un pedido al depósito entraron el 2026-10-22, cuando el local
  // pasó a poder sumar y cambiar productos de un pedido YA ENVIADO: sin esto,
  // lo que el depósito encontraba en el pedido no tenía de dónde salió. Se
  // registran también las ediciones del borrador y lo que escribe el depósito
  // al preparar, porque pasan por el mismo modelo.
  PosTransferenciaDetalle: ["create", "update", "delete", "deleteMany"],
  // Lo que el chat suma a un pedido ya enviado y espera que el local lo acepte
  // (2026-12-04, `cargar-lista`). No es una línea del pedido todavía, pero sí
  // un cambio sobre él: sin esto, cargarlo y descartarlo no dejaban rastro.
  PosTransferenciaPorAceptar: ["create", "update", "delete", "deleteMany"],
  // `updateMany` entró el 2026-09-05 y tapa un agujero que ya existía: el
  // aumento masivo de precios de `/api/productos/precios/apply` escribe
  // `precio_costo` y `precio_venta` con `productoBase.updateMany`, y NADA de eso
  // llegaba a la bitácora. La operación que cambia el costo de cientos de
  // productos de una vez era, hasta hoy, la única que no dejaba rastro.
  //
  // Lo encontró el relevamiento de escritores de costo para las alertas de
  // ofertas, no una revisión de auditoría.
  ProductoBase: ["update", "updateMany"],
  ProductoLocal: ["create", "update", "updateMany"],
  Usuario: ["create", "update", "updateMany"],
  Rol: ["create", "update", "delete"],
  OperadorLocal: ["create", "update", "delete"],
  OperadorEnLocal: ["create", "createMany", "delete", "deleteMany"],
  // La segunda revisión de una recepción por comprobante. El costo en sí ya
  // queda auditado por ProductoBase/ProductoLocal —es por donde pasa toda
  // escritura—, pero sin esto no se vería QUÉ línea lo movió ni que se revirtió.
  ComprobanteLinea: ["update"],
  ComprobanteProveedor: ["update"],
  // La venta en espera del POS (2026-12-04): crearla desde el chat, retomarla
  // en una caja y descartarla. Las dos últimas la BORRAN, así que sin esto no
  // quedaría rastro de que existió. Los renglones van adentro de la venta y se
  // borran con ella: no se registran aparte.
  //
  // `updateMany` entró el 2026-12-05 con la edición desde el chat
  // (`editar_venta_en_espera`): sube la versión y, si corresponde, el cliente.
  // Lo que cambió en los productos lo arma la ruta en criollo
  // (`camposVentaEnEspera`, abajo en `resolverGrupo`): el diff de los
  // renglones serían ids de producto.
  VentaEnEspera: ["create", "updateMany", "delete", "deleteMany"],
  // Un conteo aceptado en el Control de stock (2026-12-05, con `contar_stock`
  // del MCP): corrige el stock en el momento. El ajuste ya quedaba en
  // AuditoriaStock y en el Libro, pero no en la Bitácora, y lo que el chat
  // cuenta tiene que verse ahí con su origen. Entra también el de la pantalla:
  // es el mismo "Aceptar". Solo la fila nueva —cada conteo crea la suya y deja
  // la anterior como historia—, leída en criollo en `resolverGrupo`.
  ConteoControlStock: ["create"],
  // Un gasto nuevo y su pago (2026-12-05, con `registrar_gasto` del MCP): lo
  // que el chat registra en Finanzas tiene que verse en la Bitácora con su
  // origen. Entra también el de la pantalla: es el mismo "Crear gasto". El
  // pago se lee junto a su gasto, en una sola fila.
  Gasto: ["create"],
  PagoGasto: ["create"],
  // Un pago a un proveedor (2026-12-05, con `registrar_pago_proveedor` del
  // MCP): lo mismo que un gasto. Entra también el de la pantalla, el del pago
  // inicial al cerrar una compra y el de "Pagar" del POS: es la misma puerta,
  // `registrarPagoProveedor`.
  PagoProveedor: ["create"],
};

// ---------------------------------------------------------------------------
// DOMINIOS: agrupación en criollo. Producto = ProductoBase + ProductoLocal.
// ---------------------------------------------------------------------------
// UN CAMPO DE LA FILA: el del "después" si lo trae, y si no, el del "antes".
//
// El "después" es lo que devolvió la escritura, y una ruta que guarda con
// `select` devuelve solo lo que pidió: marcar revisada una línea pide id,
// revisada y cuándo, sin `comprobanteId`. Leído solo del "después", eso daba
// "Comprobante #NaN" (1.659 filas en producción desde el 2026-08-12). Un campo
// que la escritura no devolvió es un campo que no se sabe que haya cambiado:
// el del "antes" sigue siendo el de la fila.
function deLaFila(e, campo) {
  if (e.despues && campo in e.despues) return e.despues[campo];
  return e.antes?.[campo];
}

const DOMINIOS = {
  ProductoBase:    { dominio: "Producto",        grupoKey: (e) => `Producto:${e.id}`,     refId: (e) => Number(e.id) },
  ProductoLocal:   { dominio: "Producto",        grupoKey: (e) => `Producto:${e.baseId}`, refId: (e) => Number(e.baseId) },
  PedidoProveedor: { dominio: "Pedido",          grupoKey: (e) => `Pedido:${e.id}`,       refId: (e) => Number(e.id) },
  Transferencia:   { dominio: "Transferencia",   grupoKey: (e) => `Transferencia:${e.id}`, refId: (e) => Number(e.id) },
  PosTransferencia:{ dominio: "Transferencia POS", grupoKey: (e) => `TransferenciaPOS:${e.id}`, refId: (e) => Number(e.id) },
  // Una línea se lee junto a su pedido, no suelta. Cada línea es su propio
  // cambio dentro de la fila: `sumar-al-enviado` escribe varias en un mismo
  // request, y agrupadas en uno solo `mergeCampos` se quedaba con la primera
  // (los campos se llaman igual en todas).
  PosTransferenciaDetalle: {
    dominio: "Transferencia POS",
    grupoKey: (e) => `TransferenciaPOS:${deLaFila(e, "posTransferenciaId")}:linea:${e.id}`,
    refId: (e) => Number(deLaFila(e, "posTransferenciaId")),
  },
  // Lo por aceptar se lee junto a su pedido, una fila por producto, como las líneas.
  PosTransferenciaPorAceptar: {
    dominio: "Transferencia POS",
    grupoKey: (e) => `TransferenciaPOS:${deLaFila(e, "posTransferenciaId")}:porAceptar:${e.id}`,
    refId: (e) => Number(deLaFila(e, "posTransferenciaId")),
  },
  Usuario:        { dominio: "Usuario",         grupoKey: (e) => `Usuario:${e.id}`,      refId: (e) => Number(e.id) },
  Rol:             { dominio: "Rol",             grupoKey: (e) => `Rol:${e.id}`,          refId: (e) => Number(e.id) },
  OperadorLocal:   { dominio: "Operador",        grupoKey: (e) => `Operador:${e.id}`,     refId: (e) => Number(e.id) },
  OperadorEnLocal: { dominio: "Operador",        grupoKey: (e) => `Operador:${String(e.id).split(":")[0]}`, refId: (e) => Number(String(e.id).split(":")[0]) },
  // Las dos se agrupan bajo el comprobante: una corrección de línea se lee
  // junto al comprobante que la trajo, no suelta.
  ComprobanteProveedor: { dominio: "Comprobante", grupoKey: (e) => `Comprobante:${e.id}`,            refId: (e) => Number(e.id) },
  // El comprobante de una línea está en la FILA, no en la entrada del buffer
  // (que solo trae modelo, id y baseId): leído de la entrada daba "Comprobante
  // #NaN" en cada fila. Apareció al exigir que dividir un renglón quede en la
  // Bitácora (2026-12-04). Y de la fila quiere decir `deLaFila`: el "después"
  // de marcar revisada no lo trae (2026-12-07).
  ComprobanteLinea: {
    dominio: "Comprobante",
    grupoKey: (e) => `Comprobante:${deLaFila(e, "comprobanteId")}`,
    refId: (e) => Number(deLaFila(e, "comprobanteId")),
  },
  VentaEnEspera: { dominio: "Venta en espera", grupoKey: (e) => `VentaEnEspera:${e.id}`, refId: (e) => Number(e.id) },
  Gasto: { dominio: "Gasto", grupoKey: (e) => `Gasto:${e.id}`, refId: (e) => Number(e.id) },
  PagoGasto: { dominio: "Gasto", grupoKey: (e) => `Gasto:${deLaFila(e, "gastoId")}`, refId: (e) => Number(deLaFila(e, "gastoId")) },
  PagoProveedor: { dominio: "Pago a proveedor", grupoKey: (e) => `PagoProveedor:${e.id}`, refId: (e) => Number(e.id) },
  // Un conteo se lee bajo su control, un producto por fila de cambios.
  ConteoControlStock: {
    dominio: "Control de stock",
    grupoKey: (e) => `ControlStock:${deLaFila(e, "controlId")}:producto:${deLaFila(e, "productoLocalId")}`,
    refId: (e) => Number(deLaFila(e, "controlId")),
  },
};

const BULK = new Set(["updateMany", "deleteMany", "createMany"]);

// ---------------------------------------------------------------------------
// Normalización (JSON-safe + redacción + descarte de relaciones)
// ---------------------------------------------------------------------------
function lcFirst(s) {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

// Duck-typing en vez de constructor.name: Turbopack minifica los nombres de
// clase, así que "Decimal" no es fiable. decimal.js expone toFixed + toNumber.
function esDecimal(v) {
  return (
    v &&
    typeof v === "object" &&
    typeof v.toFixed === "function" &&
    typeof v.toNumber === "function"
  );
}

function safeVal(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (esDecimal(v)) return v.toString();
  return v;
}

// Objeto plano JSON-safe. Redacta secretos y DESCARTA relaciones (objetos/arrays
// de objetos que trae `include`), para no ensuciar el diff. Conserva arrays de
// primitivos (p.ej. permisos).
function normalizeRow(row) {
  if (!row || typeof row !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (SENSIBLES.has(k)) { out[k] = REDACT; continue; }
    if (v && typeof v === "object" && !(v instanceof Date) && !esDecimal(v)) {
      if (Array.isArray(v)) {
        if (v.length && typeof v[0] === "object") continue; // relación (array de objetos)
        out[k] = v; // array de primitivos
      }
      // objeto plano (relación incluida) → se descarta
      continue;
    }
    out[k] = safeVal(v);
  }
  return out;
}

function pickId(row) {
  if (!row || typeof row !== "object") return null;
  if (row.id !== undefined && row.id !== null) return String(row.id);
  if (row.operadorId != null && row.localId != null) return `${row.operadorId}:${row.localId}`;
  return null;
}

// ---------------------------------------------------------------------------
// Buffer del request
// ---------------------------------------------------------------------------
// Cómo volver a encontrar la fila al final, para leer lo que quedó (`confirmar`).
function dondeDe(model, fila) {
  if (!fila) return null;
  if (fila.id != null) return { id: fila.id };
  if (model === "OperadorEnLocal" && fila.operadorId != null && fila.localId != null) {
    return { operadorId: fila.operadorId, localId: fila.localId };
  }
  return null;
}

function recordEntidad(buffer, model, tipo, antes, despues) {
  // El id y el `baseId` del "después" si los trae —una escritura con `select`
  // puede no traerlos—, y si no, del "antes".
  const id = pickId(despues) ?? pickId(antes);
  const baseId = despues?.baseId ?? antes?.baseId ?? null;
  const key = id != null ? `${model}:${id}` : `${model}:∅:${buffer.size}`;
  if (!buffer.has(key)) {
    const donde = dondeDe(model, despues) ?? dondeDe(model, antes);
    buffer.set(key, { modelo: model, id, baseId, donde, tipo, antes: antes ?? null, despues: despues ?? null });
  } else {
    const e = buffer.get(key); // mantener el "antes" original; actualizar "después"
    if (despues !== undefined) e.despues = despues;
    if (tipo === "eliminado") e.tipo = "eliminado";
  }
}

// ---------------------------------------------------------------------------
// Extensión: llena el buffer. No escribe filas (eso lo hace el flush).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// LAS LECTURAS DE LA BITÁCORA VAN POR LA CONEXIÓN DE LA TRANSACCIÓN (AUD-54)
//
// El "antes" de cada update / upsert / delete auditado se leía con el cliente
// BASE. Adentro de una transacción interactiva eso es una SEGUNDA conexión del
// pool mientras la transacción retiene la suya: con el pool lleno de
// transacciones que hacen lo mismo, cada una espera una conexión que solo
// puede soltar otra que también está esperando. La lectura vencía a los
// `pool_timeout` segundos, el `catch` se la tragaba —la Bitácora perdía el
// "antes"— y la transacción seguía gastando su propio `timeout` (auditoría
// 2026-12-18, AUD-54; medido en `scripts/pruebas-db/aud5PoolEnTransaccion.mjs`).
//
// Ahora el cliente de la aplicación deja a la vista, para el código que corre
// adentro de cada `$transaction(async (tx) => …)`, cuál es su `tx`, y el
// interceptor lee con ése (`lectorDe`): la misma conexión, que ya está tomada.
// Cero conexiones de más por escritura auditada. Fuera de una transacción lee
// con el base, como siempre: ahí no hay ninguna retenida.
//
// LO QUE NO CAMBIA: la fila de la Bitácora se sigue escribiendo FUERA de la
// transacción, en el flush (`after()`), cuando la transacción ya soltó su
// conexión; y una lectura que falla se sigue tragando —el "antes" queda vacío
// y la escritura del negocio corre igual—. Un SELECT de la misma fila con el
// mismo `where` que la escritura que va a correr no tiene cómo fallar en la
// base sin que esa escritura fallara igual: lo que Prisma rechaza del `where`
// lo rechaza antes de mandar nada, y no toca la transacción. Por eso no va en
// un SAVEPOINT: dos escrituras auditadas en paralelo adentro del mismo `tx`
// (un `Promise.all`) intercalarían los savepoints.
//
// Leer adentro además da el "antes" de ESTA escritura: incluye lo que la misma
// transacción ya escribió sin pasar por el interceptor (un UPDATE crudo), que
// desde afuera no se veía.
// ---------------------------------------------------------------------------
const txALS = globalThis.__auditoriaTxALS || (globalThis.__auditoriaTxALS = new AsyncLocalStorage());

/**
 * Envuelve `$transaction` del cliente extendido para que el código que corre
 * adentro de una transacción interactiva tenga su `tx` a la vista del
 * interceptor. La forma de arreglo (`[q1, q2]`) no retiene una conexión
 * mientras el interceptor lee —las lecturas corren antes de que el lote
 * salga— y pasa tal cual.
 */
export function conTransaccionALaVista(cliente) {
  const original = cliente.$transaction;
  cliente.$transaction = function (arg, opciones) {
    if (typeof arg !== "function") return original.call(this, arg, opciones);
    return original.call(this, (tx) => txALS.run(tx, () => arg(tx)), opciones);
  };
  return cliente;
}

/** El delegado con el que la Bitácora lee un modelo: el de la transacción en curso, o el base. */
function lectorDe(base, model) {
  return (txALS.getStore() ?? base)?.[lcFirst(model)];
}

/** Anota en el buffer sin romper nunca la escritura del negocio, que ya salió. */
function anotar(fn) {
  try {
    fn();
  } catch (e) {
    if (process.env.NODE_ENV !== "production") console.warn("[auditoria] buffer:", e?.message);
  }
}

export function auditoriaExtension(base) {
  refs.base = base;
  return {
    name: "auditoria-bitacora",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // Adentro de una prueba del MCP, además de lo de siempre se anota el
          // estado anterior de la fila (`anotarParaPrueba`). Fuera de una
          // prueba esto es un `if` y nada más.
          const prueba = capturaQueAnota(getStore(), model, operation);
          const correr = () => auditarParaBitacora({ model, operation, args, query });
          return prueba ? anotarParaPrueba(base, prueba, { model, operation, args }, correr) : correr();
        },
      },
    },
  };

  async function auditarParaBitacora({ model, operation, args, query }) {
          const ops = ALLOW[model];
          if (!ops || !ops.includes(operation)) return query(args);
          const store = getStore();
          if (!store) return query(args); // sin request (scripts) → no se audita acá
          const buffer = store.__auditBuffer || (store.__auditBuffer = new Map());
          // Adentro de una transacción, su `tx`: la Bitácora no pide otra
          // conexión mientras ésa está tomada (AUD-54).
          const delegate = lectorDe(base, model);

          // LA ESCRITURA DEL NEGOCIO CORRE UNA SOLA VEZ Y SU ERROR SUBE TAL CUAL.
          // Lo único que se traga es una falla al ANOTAR (`anotar`), que nunca
          // vuelve a correr la escritura.
          //
          // Antes un solo `catch` envolvía las dos cosas y, ante cualquier
          // error, volvía a llamar a `query(args)`. Si el que fallaba era el
          // negocio —un choque contra un UNIQUE, P2002—, adentro de una
          // transacción el reintento contestaba "current transaction is
          // aborted" (25P02), sin código: la ruta ya no podía reconocer el
          // choque y contestaba 500. Así dos altas a la vez del mismo gasto
          // daban una 200 y una 500 en vez de dos 200 con el mismo gasto, y
          // lo mismo con todo lo que espera un P2002 de un modelo auditado
          // (pagos, comprobantes, productos, usuarios). Y si lo que fallaba era
          // el anotar DESPUÉS de una escritura que ya había salido, el
          // reintento la escribía dos veces. Desde el 2026-07-24.
          if (BULK.has(operation)) {
            if (operation === "createMany") {
              const result = await query(args);
              anotar(() => {
                const arr = Array.isArray(args.data) ? args.data : [args.data];
                for (const d of arr.slice(0, CAP)) recordEntidad(buffer, model, "creado", null, normalizeRow(d));
              });
              return result;
            }
            let matched = [];
            try { matched = await delegate.findMany({ where: args.where, take: CAP + 1 }); } catch {}
            const result = await query(args);
            // No tocó ninguna fila: lo que haya cambiado entre el "antes" y el
            // "después" lo hizo otro pedido, y ése deja su propia fila.
            if (result?.count === 0) return result;
            if (operation === "deleteMany") {
              anotar(() => {
                for (const row of matched.slice(0, CAP)) recordEntidad(buffer, model, "eliminado", normalizeRow(row), null);
              });
            } else {
              const ids = matched.map((r) => r.id).filter((v) => v != null);
              let afterRows = [];
              if (ids.length) { try { afterRows = await delegate.findMany({ where: { id: { in: ids } } }); } catch {} }
              anotar(() => {
                const afterById = new Map(afterRows.map((r) => [r.id, r]));
                for (const row of matched.slice(0, CAP)) {
                  const after = afterById.get(row.id) || null;
                  recordEntidad(buffer, model, "editado", normalizeRow(row), after ? normalizeRow(after) : null);
                }
              });
            }
            return result;
          }

          if (operation === "create") {
            const result = await query(args);
            anotar(() => recordEntidad(buffer, model, "creado", null, normalizeRow(result)));
            return result;
          }

          // update / upsert / delete
          let before = operation === "update" ? antesYaLeido(store, buffer, model, args.where) : undefined;
          if (before === undefined) {
            before = null;
            try { before = await delegate.findFirst({ where: args.where }); } catch {}
          }
          const result = await query(args);
          anotar(() => {
            if (operation === "delete") {
              recordEntidad(buffer, model, "eliminado", before ? normalizeRow(before) : null, null);
            } else {
              const tipo = before ? "editado" : "creado";
              recordEntidad(buffer, model, tipo, before ? normalizeRow(before) : null, normalizeRow(result));
            }
          });
          return result;
  }
}

// ---------------------------------------------------------------------------
// LA SESIÓN DE PRUEBA DEL MCP (2026-12-06): el estado anterior de cada fila
//
// La Bitácora guarda lo que cambió en criollo y solo de las tablas de ALLOW.
// Para revertir una prueba hace falta otra cosa: cada fila que la herramienta
// creó, editó o borró, de cualquier tabla, con su estado anterior COMPLETO
// (también las columnas JSON, que `normalizeRow` descarta). Lo anota este
// mismo interceptor, en la captura de la prueba (`pruebaEnCurso.js`), con la
// misma regla que el buffer: el "antes" es el del PRIMER contacto, leído por la
// conexión de la transacción en curso, o con el cliente sin extender si no hay
// ninguna (`lectorDe`, AUD-54).
//
// Lo que no pasa por un modelo de Prisma —un UPDATE crudo, lo que escribe un
// trigger— no se ve acá. El stock, los costos y los precios que se mueven así
// quedan en sus libros, que el servidor MCP busca por txid al cerrar el
// registro (`lib/mcp/pruebaErp.js`).
// ---------------------------------------------------------------------------

/** Una fila lista para guardar: JSON-safe, con sus columnas JSON y sin secretos. */
export function filaParaPrueba(row) {
  if (!row || typeof row !== "object") return null;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = SENSIBLES.has(k) ? REDACT : v instanceof Date || esDecimal(v) || typeof v === "bigint" ? safeVal(v) : v;
  return out;
}

function anotarFilaDePrueba(prueba, model, tipo, antes, ref) {
  const id = pickId(ref);
  const key = id != null ? `${model}:${id}` : `${model}:∅:${prueba.filas.size}`;
  const previa = prueba.filas.get(key);
  if (previa) {
    // El primer contacto manda; un borrado posterior a una edición lo dice.
    if (tipo === "eliminado" && previa.tipo === "editado") previa.tipo = "eliminado";
    return;
  }
  prueba.filas.set(key, {
    tabla: model,
    id,
    tipo,
    antes: antes ? filaParaPrueba(antes) : null,
    donde: ref?.id != null ? { id: safeVal(ref.id) } : null,
  });
}

/** Lee la fila de un `where` único; si el `where` no es único, la primera. */
async function leerUna(delegate, where) {
  try {
    return await delegate.findUnique({ where });
  } catch {
    try { return await delegate.findFirst({ where }); } catch { return null; }
  }
}

async function anotarParaPrueba(base, prueba, { model, operation, args }, correr) {
  const delegate = lectorDe(base, model);
  let antes = [];
  if (delegate && (operation === "update" || operation === "upsert" || operation === "delete")) {
    const fila = await leerUna(delegate, args.where);
    if (fila) antes = [fila];
  } else if (delegate && (operation === "updateMany" || operation === "deleteMany")) {
    try { antes = await delegate.findMany({ where: args.where, take: CAP + 1 }); } catch {}
  }
  const result = await correr();
  // Un lote que no tocó ninguna fila no es algo que la prueba tenga que revertir.
  if ((operation === "updateMany" || operation === "deleteMany") && result?.count === 0) return result;
  anotar(() => {
    if (operation === "create") anotarFilaDePrueba(prueba, model, "creado", null, result);
    else if (operation === "createMany") {
      const datos = Array.isArray(args.data) ? args.data : [args.data];
      prueba.enLote.push({ tabla: model, tipo: "creado_en_lote", datos: datos.slice(0, CAP).map(filaParaPrueba) });
    } else if (operation === "delete" || operation === "deleteMany") {
      for (const r of antes.slice(0, CAP)) anotarFilaDePrueba(prueba, model, "eliminado", r, r);
    } else if (operation === "updateMany") {
      for (const r of antes.slice(0, CAP)) anotarFilaDePrueba(prueba, model, "editado", r, r);
    } else {
      const previa = antes[0] ?? null;
      anotarFilaDePrueba(prueba, model, previa ? "editado" : "creado", previa, result ?? previa);
    }
  });
  return result;
}

// ---------------------------------------------------------------------------
// ESCRITURAS EN LOTE, AUDITADAS IGUAL QUE UNA POR UNA (2026-11-25)
//
// Un `UPDATE ... FROM (VALUES ...)` no pasa por la extensión: no es una
// operación de un modelo. Aplicar una lista de proveedor escribía 180 costos
// con un `update` cada uno, y la extensión sumaba por cada uno una lectura del
// "antes": 1.882 idas y vueltas para una lista de Arcor. Quien escribe en lote
// lee los "antes" con UNA consulta (`leerAntesParaAuditar`) y registra cada
// escritura en el MISMO orden en que la habría hecho de a una
// (`registrarEscriturasEnLote`): el buffer queda idéntico —primer "antes",
// último "después", mismo orden de inserción, que es el que decide el merge
// del flush—.
// ---------------------------------------------------------------------------

/**
 * Los "antes" de las filas que se van a escribir, leídos como los lee la
 * extensión: por la conexión de la transacción en curso, o con el cliente sin
 * extender si no hay ninguna (`lectorDe`, AUD-54). Null si no se audita:
 * modelo fuera de la lista o sin pedido (scripts), y entonces no consulta nada.
 */
export async function leerAntesParaAuditar(modelo, ids = []) {
  if (!ALLOW[modelo]?.includes("update") || !getStore() || !refs.base) return null;
  if (ids.length === 0) return new Map();
  try {
    const filas = await lectorDe(refs.base, modelo).findMany({ where: { id: { in: ids } } });
    return new Map(filas.map((f) => [f.id, f]));
  } catch {
    // Como la extensión: sin el "antes", la entrada queda como creada.
    return new Map();
  }
}

/**
 * PARA QUIEN ESCRIBE DE A UNA PERO SABE DE ANTEMANO QUÉ FILAS (2026-12-24): deja
 * leídos con una consulta por modelo los "antes" que la extensión leería en
 * cada `update` de este pedido. Lo usa el cierre de una compra, que cambia el
 * costo de cada producto en cada ubicación. Se llama adentro de la transacción
 * que escribe. La fila que no esté acá se lee como siempre.
 *
 * @param idsPorModelo  `{ [modelo]: ids }`
 */
export async function precargarAntes(idsPorModelo) {
  const leidos = {};
  for (const [modelo, ids] of Object.entries(idsPorModelo)) leidos[modelo] = await leerAntesParaAuditar(modelo, ids);
  const store = getStore();
  if (store) store.__antesLeidos = leidos;
}

/** El "antes" de `precargarAntes`; `undefined` si hay que leerlo. */
function antesYaLeido(store, buffer, model, where) {
  const leidos = store.__antesLeidos?.[model];
  if (!leidos || where?.id == null || Object.keys(where).length !== 1) return undefined;
  // Ya anotada en este pedido: el buffer se queda con su primer "antes".
  if (buffer.has(`${model}:${where.id}`)) return null;
  return leidos.get(where.id);
}

/**
 * Registra en el buffer del pedido escrituras ya hechas en lote.
 *
 * @param escrituras  `[{ modelo, id }]` en el orden en que se habrían hecho
 * @param antes       `{ [modelo]: Map id → fila }`, de `leerAntesParaAuditar`
 * @param despues     `{ [modelo]: Map id → fila final }`
 */
export function registrarEscriturasEnLote(escrituras = [], antes = {}, despues = {}) {
  const store = getStore();
  if (!store) return;
  const buffer = store.__auditBuffer || (store.__auditBuffer = new Map());
  for (const { modelo, id } of escrituras) {
    if (!ALLOW[modelo]?.includes("update")) continue;
    const previa = antes[modelo]?.get?.(id) ?? null;
    const final = despues[modelo]?.get?.(id) ?? null;
    recordEntidad(buffer, modelo, previa ? "editado" : "creado", previa ? normalizeRow(previa) : null, normalizeRow(final));
  }
}

// ---------------------------------------------------------------------------
// UNA FILA ESCRITA ADENTRO DE LA TRANSACCIÓN DE LA OPERACIÓN (2026-12-05)
//
// El buffer de arriba se vuelca DESPUÉS de la respuesta: sirve para saber qué
// campo de qué fila cambió, pero no puede prometer que la fila de la Bitácora
// exista si y solo si la operación quedó. Las operaciones que se deshacen
// —anular, cancelar, borrar, dividir, mover caja, aplicar un masivo— tienen
// que dejar su fila en la MISMA transacción: si la operación falla, la fila se
// va con ella; si la operación queda, la fila queda.
//
// Es la misma tabla, el mismo formato de `cambios` (`[{ entidad, nombre, id,
// campos: [{ label, antes, despues }] }]`) y el mismo contexto del pedido
// (usuario, operador, ubicación, origen "MCP" cuando corre el chat) que el
// flush: no es un segundo registro, es el mismo escrito antes.
//
// `absorbe`: los modelos cuyas entradas del buffer de ESTE pedido ya cuenta
// esta fila. El flush las salta, para que la misma operación no quede dos
// veces (p. ej. anular un pedido a proveedor: su `update` a ANULADO ya lo
// bufferea el interceptor). Se marca antes de escribir: si la transacción se
// cae, no queda ni esta fila ni la del flush.
// ---------------------------------------------------------------------------

/**
 * @param {object} tx  la transacción abierta de la operación
 * @param {object} fila
 * @param {string} fila.accion          p. ej. "venta.anular"
 * @param {string} fila.entidad         el dominio en criollo, p. ej. "Venta"
 * @param {number|string} fila.entidadId
 * @param {string} fila.entidadNombre
 * @param {Array} fila.cambios          `[{ entidad, nombre, id, campos }]`, con lo necesario para deshacerla
 * @param {number|null} [fila.localId]  la ubicación de la operación; sin ella, la del pedido
 * @param {number|null} [fila.grupoId]
 * @param {number|null} [fila.operacionId]  la fila que agrupa a ésta (un masivo)
 * @param {string[]} [fila.absorbe]     modelos del buffer que esta fila ya cuenta
 * @returns la fila creada
 */
/**
 * El motivo que quien llamó a la ruta dejó en el contexto (`conAuditoriaPropia`,
 * el MCP al deshacer algo), como un campo más de la fila. Sin motivo, la fila
 * queda como estaba.
 */
export function conMotivo(cambios, motivo) {
  if (!motivo) return cambios;
  const campo = { label: "Motivo", antes: null, despues: String(motivo) };
  if (!Array.isArray(cambios) || cambios.length === 0) return [{ entidad: "Motivo", nombre: "Motivo", id: "", campos: [campo] }];
  const [primero, ...resto] = cambios;
  return [{ ...primero, campos: [...(primero.campos ?? []), campo] }, ...resto];
}

export async function registrarEnBitacora(tx, { accion, entidad, entidadId, entidadNombre, cambios, localId = null, grupoId = null, operacionId = null, absorbe = [] }) {
  const store = getStore() ?? {};
  // El motivo va en la fila de la operación: si el flush escribe otra (los
  // efectos), no lo repite.
  const motivo = store.motivo && !store.__motivoAnotado ? store.motivo : null;
  if (motivo) store.__motivoAnotado = true;
  if (absorbe.length) {
    const absorbidos = store.__absorbidos || (store.__absorbidos = new Set());
    for (const m of absorbe) absorbidos.add(m);
  }
  const ubicacion = localId ?? store.localId ?? null;
  // Sin operación propia, la que sembró quien corrió la ruta (el MCP, con
  // `conAuditoriaPropia({ operacionId })`): la fila queda colgada de ella.
  operacionId = operacionId ?? store.bitacoraOperacionId ?? null;
  let grupo = grupoId ?? store.grupoId ?? null;
  if (!grupo && ubicacion) {
    const gl = await tx.grupoLocal.findFirst({ where: { localId: Number(ubicacion) }, select: { grupoId: true } });
    grupo = gl?.grupoId ?? (await tx.grupoDeposito.findFirst({ where: { localId: Number(ubicacion) }, select: { grupoId: true } }))?.grupoId ?? null;
  }
  const fila = await tx.auditoriaBitacora.create({
    data: {
      usuarioId: store.usuarioId ?? null,
      operadorId: store.operadorId ?? null,
      localId: ubicacion != null ? Number(ubicacion) : null,
      grupoId: grupo,
      accion,
      entidad,
      entidadId: entidadId != null ? String(entidadId) : null,
      entidadNombre: entidadNombre ?? null,
      cambios: conMotivo(cambios ?? [], motivo),
      origen: store.origen ?? null,
      ...(operacionId ? { operacionId: Number(operacionId) } : {}),
    },
  });
  // Adentro de una prueba del MCP, la prueba guarda la referencia a esta fila.
  // Si la transacción se cae, la fila no queda y el servidor la descarta al
  // cerrar el registro.
  anotarBitacoraDePrueba(store, fila?.id);
  return fila;
}

/**
 * LA FILA DE LA OPERACIÓN DE QUIEN LLAMÓ A LA RUTA, ADENTRO DE SU TRANSACCIÓN.
 *
 * El MCP corre una ruta en nombre de una herramienta y quiere una fila propia
 * en la Bitácora —con su motivo y su origen— de la que cuelguen las de la
 * ruta. La escribía antes de llamarla, en su propia transacción: cuando la
 * ruta rechazaba, la fila quedaba igual, y una operación que no hizo nada
 * aparecía como hecha (la #1074, 2026-12-15).
 *
 * Ahora la manda sin escribir (`conAuditoriaPropia({ operacionPendiente })`) y
 * la ruta la escribe con ESTA función en la primera línea de su transacción:
 * si la transacción vuelve atrás, la fila también. Escribe una sola vez por
 * pedido aunque la llamen dos transacciones anidadas, y sin operación
 * pendiente no hace nada (la pantalla).
 *
 * @returns la fila escrita, o null
 */
export async function escribirOperacionPendiente(tx) {
  const store = getStore();
  const pendiente = store?.operacionPendiente;
  if (!pendiente || store.bitacoraOperacionId) return null;
  const fila = await registrarEnBitacora(tx, pendiente);
  store.bitacoraOperacionId = fila.id;
  return fila;
}

// ---------------------------------------------------------------------------
// Registro del flush (se llama desde getUsuarioSession, en contexto de request)
// ---------------------------------------------------------------------------
export function programarFlush(store) {
  if (!store || store.__flushRegistrado) return;
  store.__flushRegistrado = true;
  try {
    after(async () => {
      if (refs.base) await flushAuditoria(refs.base, store);
    });
  } catch {
    store.__flushRegistrado = false; // after() no disponible (fuera de request)
  }
}

// ---------------------------------------------------------------------------
// Diff / merge / nombres
// ---------------------------------------------------------------------------
function diffCampos(antes, despues) {
  const out = [];
  if (antes && despues) {
    // Solo los campos que el "después" trae. Uno que no trae no pasó a vacío:
    // la escritura no lo devolvió (`select`), y compararlo mostraba
    // "valor → vacío" en cada campo que no pidió.
    for (const k of Object.keys(despues)) {
      if (IGNORAR_EN_DIFF.has(k)) continue;
      if (JSON.stringify(antes[k] ?? null) !== JSON.stringify(despues[k] ?? null)) {
        out.push({ campo: k, antes: antes[k] ?? null, despues: despues[k] ?? null });
      }
    }
  } else if (despues && !antes) {
    for (const [k, v] of Object.entries(despues)) {
      if (IGNORAR_EN_DIFF.has(k) || v === null || v === undefined) continue;
      out.push({ campo: k, antes: null, despues: v });
    }
  } else if (antes && !despues) {
    for (const [k, v] of Object.entries(antes)) {
      // `productoId` y `sugerido`: una línea de pedido sacada tiene que decir
      // qué producto era y cuánto se había pedido.
      if (["nombre", "estado", "email", "numero", "nro", "productoId", "sugerido"].includes(k) && v != null) {
        out.push({ campo: k, antes: v, despues: null });
      }
    }
  }
  return out;
}

// Une los cambios de las entidades del grupo. Dedup por CAMPO conservando la
// primera aparición: en Producto, ProductoBase se bufferea primero, así que su
// valor (autoritativo) gana sobre el del ProductoLocal del depósito (que espeja
// al base). Evita líneas duplicadas del mismo campo.
function mergeCampos(entradas) {
  const seen = new Set();
  const out = [];
  for (const e of entradas) {
    for (const c of e.campos) {
      if (seen.has(c.campo)) continue;
      seen.add(c.campo);
      out.push(c);
    }
  }
  return out;
}

async function safeFind(fn) {
  try { return await fn(); } catch { return null; }
}

function nombreDeAntes(entradas) {
  const e = entradas.find((x) => x.antes && x.antes.nombre);
  return e ? e.antes.nombre : null;
}

async function resolverGrupo(base, group, store = {}) {
  const { dominio, refId, entradas } = group;
  const estados = entradas.map((e) => e.despues && e.despues.estado).filter(Boolean);
  const algunCreado = entradas.some((e) => e.tipo === "creado");
  const algunEliminado = entradas.some((e) => e.tipo === "eliminado");
  const algunInactivo = entradas.some((e) => e.despues && e.despues.activo === false);

  switch (dominio) {
    case "Producto": {
      const p = await safeFind(() => base.productoBase.findUnique({ where: { id: refId }, select: { nombre: true } }));
      return { id: refId, nombre: p?.nombre || `Producto #${refId}`, accion: "producto.editar" };
    }
    case "Pedido": {
      let accion = "pedido.editar";
      if (estados.includes("ANULADO")) accion = "pedido.anular";
      else if (estados.includes("RECIBIDO")) accion = "compra.recibir";
      return { id: refId, nombre: `Pedido #${refId}`, accion };
    }
    case "Transferencia":
      return {
        id: refId,
        nombre: `Transferencia #${refId}`,
        accion: estados.some((s) => String(s).startsWith("Cancel")) ? "transferencia.cancelar" : "transferencia.editar",
      };
    case "Transferencia POS":
      // Lo por aceptar descartado porque el pedido se canceló, se envió o el
      // depósito lo empezó (`lib/pedidos/loPorAceptar.js`): qué era y por qué.
      if (store.motivoPorAceptar && entradas.every((e) => e.modelo === "PosTransferenciaPorAceptar" && e.tipo === "eliminado")) {
        const antes = entradas[0].antes || {};
        const pl = await safeFind(() =>
          base.productoLocal.findUnique({ where: { id: Number(antes.productoId) }, select: { nombre: true, base: { select: { nombre: true } } } })
        );
        return {
          id: refId,
          nombre: `Transferencia POS #${refId}`,
          accion: ACCION_DESCARTE_POR_ACEPTAR,
          camposLegibles: [
            { label: "Producto", antes: pl?.nombre || pl?.base?.nombre || `Producto #${antes.productoId}`, despues: null },
            { label: "Por aceptar", antes: `${Number(antes.agregar ?? 0)} ${antes.unidad ?? ""}`.trim(), despues: null },
            { label: "Motivo", antes: null, despues: store.motivoPorAceptar },
          ],
        };
      }
      return {
        id: refId,
        nombre: `Transferencia POS #${refId}`,
        accion: entradas.some((e) => e.modelo === "PosTransferenciaDetalle" || e.modelo === "PosTransferenciaPorAceptar")
          ? "pos_transferencia.editar"
          : "pos_transferencia.cancelar",
      };
    case "Usuario": {
      const u = await safeFind(() => base.usuario.findUnique({ where: { id: refId }, select: { nombre: true, email: true } }));
      let accion = "usuario.editar";
      if (algunCreado) accion = "usuario.crear";
      else if (algunInactivo) accion = "usuario.baja";
      return { id: refId, nombre: u?.nombre || u?.email || nombreDeAntes(entradas) || `Usuario #${refId}`, accion };
    }
    case "Rol": {
      const r = await safeFind(() => base.rol.findUnique({ where: { id: refId }, select: { nombre: true } }));
      const accion = algunCreado ? "rol.crear" : algunEliminado ? "rol.eliminar" : "rol.editar";
      return { id: refId, nombre: r?.nombre || nombreDeAntes(entradas) || `Rol #${refId}`, accion };
    }
    case "Operador": {
      const o = await safeFind(() => base.operadorLocal.findUnique({ where: { id: refId }, select: { nombre: true } }));
      const accion = algunCreado ? "operador.crear" : algunEliminado ? "operador.eliminar" : "operador.editar";
      return { id: refId, nombre: o?.nombre || nombreDeAntes(entradas) || `Operador #${refId}`, accion };
    }
    case "Venta en espera":
      // Retomarla y descartarla la borran igual: lo que las distingue lo dice
      // la ruta que corrió (`accionVentaEnEspera`, sembrada por retomar).
      // Editarla (`venta_en_espera.editar`) trae además lo que cambió, ya
      // escrito para leer: el cliente y cada producto con su cantidad antes y
      // después, en la presentación del POS.
      return {
        id: refId,
        nombre: `Venta en espera #${refId}`,
        accion: algunCreado ? "venta_en_espera.crear" : store.accionVentaEnEspera ?? "venta_en_espera.descartar",
        ...(!algunCreado && Array.isArray(store.camposVentaEnEspera) ? { camposLegibles: store.camposVentaEnEspera } : {}),
      };
    case "Gasto": {
      // El gasto en criollo, y si se pagó al crearlo, con qué y de qué caja.
      const g = entradas.find((e) => e.modelo === "Gasto")?.despues ?? null;
      const p = entradas.find((e) => e.modelo === "PagoGasto")?.despues ?? null;
      const cat = g?.categoriaId
        ? await safeFind(() => base.categoriaGasto.findUnique({ where: { id: Number(g.categoriaId) }, select: { nombre: true } }))
        : null;
      const campos = g
        ? [
            { label: "Categoría", antes: null, despues: cat?.nombre ?? `Categoría #${g.categoriaId}` },
            { label: "Concepto", antes: null, despues: g.concepto ?? null },
            { label: "Importe", antes: null, despues: String(g.total ?? "") },
            { label: "Fecha", antes: null, despues: String(g.fecha ?? "").slice(0, 10) },
            ...(g.comprobanteNumero ? [{ label: "Comprobante", antes: null, despues: g.comprobanteNumero }] : []),
          ]
        : [];
      if (p) {
        campos.push({ label: "Pago", antes: null, despues: `${String(p.monto)} · ${String(p.medio).toLowerCase()}${p.turnoId ? ` · Caja #${p.turnoId}` : ""}` });
      }
      return {
        id: refId,
        nombre: `Gasto #${refId}`,
        accion: g ? "gasto.crear" : "gasto.pagar",
        camposLegibles: campos,
      };
    }
    case "Pago a proveedor": {
      // El pago en criollo: a quién, de qué compra, cuánto, con qué y de qué caja.
      // `registrarPagoProveedor` crea con `SELECT_PAGO`, que no trae la cuenta:
      // se lee del pago mismo.
      const p = entradas.find((e) => e.modelo === "PagoProveedor")?.despues ?? {};
      const cuenta = (
        await safeFind(() =>
          base.pagoProveedor.findUnique({
            where: { id: refId },
            select: { cuenta: { select: { pedidoProveedorId: true, proveedor: { select: { nombre: true } }, pedido: { select: { nroFactura: true } } } } },
          })
        )
      )?.cuenta;
      return {
        id: refId,
        nombre: `Pago a proveedor #${refId}`,
        accion: "pago_proveedor.registrar",
        camposLegibles: [
          { label: "Proveedor", antes: null, despues: cuenta?.proveedor?.nombre ?? null },
          { label: "Compra", antes: null, despues: cuenta ? `#${cuenta.pedidoProveedorId}${cuenta.pedido?.nroFactura ? ` · factura ${cuenta.pedido.nroFactura}` : ""}` : null },
          { label: "Importe", antes: null, despues: String(p.monto ?? "") },
          { label: "Medio", antes: null, despues: `${String(p.medio ?? "").toLowerCase()}${p.turnoId ? ` · Caja #${p.turnoId}` : ""}` },
          ...(p.nota ? [{ label: "Nota", antes: null, despues: p.nota }] : []),
        ],
      };
    }
    case "Control de stock": {
      // El conteo en criollo: qué producto, cuánto decía el sistema al
      // contarlo, cuánto se contó y la diferencia. `fijo` es el primero del
      // producto en el control; los siguientes lo vuelven a contar.
      const c = entradas.find((e) => e.modelo === "ConteoControlStock")?.despues ?? {};
      const pl = await safeFind(() =>
        base.productoLocal.findUnique({ where: { id: Number(c.productoLocalId) }, select: { nombre: true, base: { select: { nombre: true } } } })
      );
      const producto = pl?.nombre || pl?.base?.nombre || `Producto #${c.productoLocalId}`;
      const diferencia = Math.round((Number(c.cantidad) - Number(c.sistemaAlContar)) * 1000) / 1000;
      return {
        id: refId,
        nombre: `Control de stock #${refId}`,
        accion: c.fijo === false ? "control_stock.recontar" : "control_stock.contar",
        camposLegibles: [
          { label: "Producto", antes: null, despues: producto },
          // Antes: lo que decía el sistema en el instante del conteo; después: lo contado.
          { label: "Stock", antes: String(c.sistemaAlContar ?? ""), despues: String(c.cantidad ?? "") },
          { label: "Diferencia", antes: null, despues: String(diferencia) },
        ],
      };
    }
    default:
      return { id: refId, nombre: `${dominio} #${refId}`, accion: `${dominio.toLowerCase()}.editar` };
  }
}

function plural(dominio) {
  return dominio.endsWith("s") ? dominio : `${dominio}s`;
}

// ---------------------------------------------------------------------------
// SOLO LO QUE SOBREVIVIÓ AL COMMIT (2026-12-07)
//
// El buffer se llena en el momento de cada escritura, también las que corren
// adentro de una transacción. Si después la transacción se deshace, lo
// anotado seguía ahí y el flush lo escribía: la Bitácora mostraba un cambio de
// costo que nunca quedó.
//
// El flush corre al final del pedido, con las transacciones ya cerradas, así
// que relee cada fila con el cliente sin extender y se queda con lo que hay:
//
//   · creada y no está     → la creación se deshizo: no se anota;
//   · borrada y sigue ahí  → el borrado se deshizo: no se anota;
//   · editada              → el "después" es la fila como quedó, completa. Si
//     la edición se deshizo es igual al "antes" y el diff la descarta, como
//     a un guardar sin cambios.
//
// Releer completa también resuelve el "después" corto de las rutas que
// guardan con `select`. Si la relectura falla —o la fila no tiene cómo
// encontrarse, como un `createMany` sin id—, queda lo anotado, como antes:
// la Bitácora es best-effort y no pierde una fila por una lectura.
//
// Lo que la operación escribió con `registrarEnBitacora` no pasa por acá:
// esa fila ya está adentro de su transacción.
// ---------------------------------------------------------------------------
async function confirmarContraLaBase(base, entradas) {
  const porModelo = new Map();
  for (const e of entradas) {
    if (!e.donde) continue;
    if (!porModelo.has(e.modelo)) porModelo.set(e.modelo, []);
    porModelo.get(e.modelo).push(e);
  }
  const quedaron = new Map(); // entrada → fila actual (o null si no está)
  for (const [modelo, lista] of porModelo) {
    const delegate = base[lcFirst(modelo)];
    if (!delegate?.findMany) continue;
    const compuesta = lista.some((e) => e.donde.id === undefined);
    const where = compuesta
      ? { OR: lista.map((e) => e.donde) }
      : { id: { in: lista.map((e) => e.donde.id) } };
    let filas;
    try { filas = await delegate.findMany({ where }); } catch { continue; }
    for (const e of lista) {
      const fila = filas.find((f) => Object.entries(e.donde).every(([k, v]) => f[k] === v)) ?? null;
      quedaron.set(e, fila);
    }
  }
  const out = [];
  for (const e of entradas) {
    if (!quedaron.has(e)) { out.push(e); continue; }
    const fila = quedaron.get(e);
    if (e.tipo === "eliminado") {
      if (!fila) out.push(e);
      continue;
    }
    if (!fila) {
      // Creada y no está: se deshizo. Editada y no está: no queda nada que
      // mostrar como "después" que no sea lo anotado.
      if (e.tipo !== "creado") out.push(e);
      continue;
    }
    out.push({ ...e, despues: normalizeRow(fila) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// FLUSH: una fila por acción de negocio.
// ---------------------------------------------------------------------------
export async function flushAuditoria(base, store) {
  try {
    const buffer = store.__auditBuffer;
    if (!buffer || buffer.size === 0) return;

    // Agrupar por dominio, diffeando y descartando lo que no cambió.
    const grupos = new Map();
    const absorbidos = store.__absorbidos ?? new Set();
    // Ya lo contó la fila escrita en la transacción (`registrarEnBitacora`).
    const pendientes = [...buffer.values()].filter((e) => DOMINIOS[e.modelo] && !absorbidos.has(e.modelo));
    for (const e of await confirmarContraLaBase(base, pendientes)) {
      const d = DOMINIOS[e.modelo];
      const campos = diffCampos(e.antes, e.despues);
      // No cambió nada real, o el cambio se deshizo con su transacción.
      if (e.tipo === "editado" && campos.length === 0) continue;
      const gk = d.grupoKey(e);
      if (!grupos.has(gk)) grupos.set(gk, { dominio: d.dominio, refId: d.refId(e), entradas: [] });
      grupos.get(gk).entradas.push({ ...e, campos });
    }
    if (grupos.size === 0) return; // nada que registrar (p.ej. guardar sin cambios)

    const gruposArr = [...grupos.values()];
    const cambios = [];
    for (const g of gruposArr) {
      g.info = await resolverGrupo(base, g, store);
      const merged = mergeCampos(g.entradas);
      cambios.push({
        entidad: g.dominio,
        nombre: g.info.nombre,
        id: String(g.info.id ?? ""),
        campos:
          g.info.camposLegibles ??
          merged.map((c) => ({
            label: labelDe(c.campo),
            antes: formatValor(c.campo, c.antes),
            despues: formatValor(c.campo, c.despues),
          })),
      });
    }

    const primary = gruposArr[0];
    const mismoDominio = gruposArr.every((g) => g.dominio === primary.dominio);
    // Varios cambios de la MISMA entidad (las líneas de un pedido) se nombran
    // por la entidad, no "N transferencia poss".
    const mismaEntidad = mismoDominio && gruposArr.every((g) => g.refId === primary.refId);
    const entidadNombre = gruposArr.length > 1 && mismoDominio && !mismaEntidad
      ? `${gruposArr.length} ${plural(primary.dominio).toLowerCase()}`
      : primary.info.nombre;

    // grupoId: usar el del contexto o derivarlo del local (sin importar grupos.js → evita ciclo)
    let grupoId = store.grupoId ?? null;
    if (!grupoId && store.localId) {
      const gl = await safeFind(() => base.grupoLocal.findFirst({ where: { localId: store.localId }, select: { grupoId: true } }));
      grupoId = gl?.grupoId ?? null;
      if (!grupoId) {
        const gd = await safeFind(() => base.grupoDeposito.findFirst({ where: { localId: store.localId }, select: { grupoId: true } }));
        grupoId = gd?.grupoId ?? null;
      }
    }

    const fila = await base.auditoriaBitacora.create({
      data: {
        usuarioId: store.usuarioId ?? null,
        operadorId: store.operadorId ?? null,
        localId: store.localId ?? null,
        grupoId,
        accion: primary.info.accion,
        entidad: primary.dominio,
        entidadId: String(primary.info.id ?? ""),
        entidadNombre,
        // El motivo, si la fila de la operación no lo llevó ya.
        cambios: conMotivo(cambios, store.__motivoAnotado ? null : store.motivo),
        // "MCP" cuando la ruta la corrió el MCP (`conAuditoriaPropia`).
        origen: store.origen ?? null,
        // La fila de la operación que agrupa estos efectos (un masivo), si la
        // ruta la escribió en su transacción (`registrarEnBitacora`).
        operacionId: store.bitacoraOperacionId ?? null,
      },
    });
    // El flush corre en `after()`, cuando la llamada del MCP ya contestó y su
    // registro de la prueba ya está escrito: la referencia se le agrega en la
    // base, no en la captura.
    if (store.prueba?.registroId && fila?.id) {
      await base.pruebaErpRegistro.update({ where: { id: store.prueba.registroId }, data: { bitacoraIds: { push: fila.id } } });
    }
  } catch (e) {
    if (process.env.NODE_ENV !== "production") console.warn("[auditoria] flush:", e?.message);
  }
}
