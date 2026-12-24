// LA RECEPCIÓN REPRESENTA LO QUE LLEGÓ, NO LO QUE SE MANDÓ.
//
//   node --import ./scripts/alias-loader.mjs --test lib/transferencias/recepcionDiferencias.test.mjs
//
// ── LOS DOS HECHOS QUE EL SISTEMA NO PODÍA REPRESENTAR ─────────────────────
//
// Hasta el 2026-09-08 la recepción solo sabía recibir MENOS de lo enviado.
// Faltaban los dos casos que ocurren al abrir los bultos:
//
//   · llegó MÁS de lo que decía el remito;
//   · llegó un producto que el remito ni menciona.
//
// El tope `recibido <= enviado` no era una regla de negocio: era la consecuencia
// de que la aritmética posterior solo supiera SUMAR al origen. Por eso sacarlo
// sin cambiar la aritmética habría acreditado al destino stock que nunca salió.
//
// ── LA FÓRMULA, UNA SOLA PARA LOS TRES CASOS ───────────────────────────────
//
//     destino           += R
//     origen.enTransito -= S      (salvo línea agregada: nunca tuvo reserva)
//     origen.cantidad   += (S - R)
//
// El tercer término tiene SIGNO, y eso es todo lo que cambió.
//
// ── QUÉ SE PRUEBA ACÁ Y QUÉ NO ─────────────────────────────────────────────
//
// Acá va la aritmética —pura, sin base— y los invariantes ESTRUCTURALES de las
// rutas, leídos sobre el fuente sin comentarios para no validar contra prosa.
// Lo que necesita PostgreSQL de verdad —que un producto de otro origen se
// rechace, que borrar una línea no mueva stock, que la confirmación duplicada
// falle— se ejerce en `scripts/pruebas-db/recepcionTransferencias.mjs`, que
// corre después de `migrate deploy`.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACCIONES_RECEPCION,
  ERRORES_RECEPCION,
  accionAuditoriaDe,
  aMilesimas,
  calcularAjusteOrigenUnidades,
  exigeMotivo,
  resolverUnidadEnviada,
  validarDetalleRecepcion,
  validarMotivoDiferencia,
} from "./recepcion.js";
import { esEditableEnRecepcion, puedeRecibir, estadoAdmiteRecepcion } from "./recepcionServidor.js";

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, "..", "..");
const leerSinComentarios = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const CONFIRMAR = "app/api/transferencias/confirmar-recepcion/route.js";
const GUARDAR = "app/api/transferencias/guardar-recepcion/route.js";
const LINEA = "app/api/transferencias/linea-recepcion/route.js";
const BUSCAR = "app/api/transferencias/buscar-productos-origen/route.js";
const BUSCADOR = "lib/productos/buscarCatalogoLocal.js";
const POS_BUSCAR = "app/api/pos-transferencias/buscarProductos/route.js";

/**
 * Un plan validado.
 *
 * `motivoPrincipal` va por default porque una línea DEL REMITO con diferencia lo
 * exige, y lo que estos tests miden es la aritmética, no el motivo. Se puede
 * pasar `motivoPrincipal: null` para medir justamente la regla del motivo — que
 * es lo que hace la sección "el motivo se pide según la PROCEDENCIA".
 */
const plan = ({
  cantidad,
  recibido,
  unidad = "UNIDAD",
  factorPack = 1,
  agregado = false,
  motivoPrincipal = "Diferencia",
}) =>
  validarDetalleRecepcion({
    detalle: {
      cantidad,
      recibido,
      unidadEnviada: unidad,
      motivoPrincipal,
      agregadoEnRecepcion: agregado,
    },
    factorPack,
  });

/**
 * El neto del origen después de una recepción, partiendo de un stock conocido.
 * Reproduce las DOS escrituras que hace la ruta, para que el número de estos
 * tests sea el mismo que el del inventario y no una cuenta paralela.
 */
const netoOrigen = (p, { cantidadInicial, transitoInicial }) => ({
  cantidad: cantidadInicial + p.ajusteOrigenUnidades,
  enTransito: transitoInicial - (p.tocaTransito ? p.enviadaUnidades : 0),
});

// ═══════════════════════════════════════════════════════════════════════════
// 1-3. LOS TRES CASOS DE UNA LÍNEA NORMAL
// ═══════════════════════════════════════════════════════════════════════════

test("1. 10 enviado / 10 recibido: el origen no se ajusta y el tránsito queda en 0", () => {
  const p = plan({ cantidad: 10, recibido: 10 });
  assert.equal(p.ok, true);
  assert.equal(p.hayDiferencia, false);
  assert.equal(p.recibidaUnidades, 10, "al destino entran 10");
  assert.equal(p.ajusteOrigenUnidades, 0);
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 10 }), {
    cantidad: 100,
    enTransito: 0,
  });
});

test("2. 10 enviado / 8 recibido: vuelven 2 al origen", () => {
  const p = plan({ cantidad: 10, recibido: 8 });
  assert.equal(p.ok, true);
  assert.equal(p.hayDiferencia, true);
  assert.equal(p.recibidaUnidades, 8);
  assert.equal(p.ajusteOrigenUnidades, 2);
  assert.equal(p.devolucionUnidades, 2);
  assert.equal(p.excedenteUnidades, 0);
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 10 }), {
    cantidad: 102,
    enTransito: 0,
  });
});

test("3. 10 enviado / 15 recibido: el origen pierde 5 MÁS, y el enviado no se toca", () => {
  const p = plan({ cantidad: 10, recibido: 15 });
  assert.equal(p.ok, true, "recibir de más ya no se rechaza");
  assert.equal(p.enviada, 10, "el remito sigue diciendo 10");
  assert.equal(p.recibida, 15);
  assert.equal(p.hayDiferencia, true);
  assert.equal(p.recibidaUnidades, 15, "al destino entran 15");
  assert.equal(p.ajusteOrigenUnidades, -5);
  assert.equal(p.devolucionUnidades, 0, "no vuelve nada");
  assert.equal(p.excedenteUnidades, 5);

  // El origen ya había perdido 10 al enviar; pierde 5 más al confirmar.
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 10 }), {
    cantidad: 95,
    enTransito: 0,
  });
});

test("3b. el enviado NUNCA se convierte en el recibido", () => {
  // Es la mitad que más importa del caso 3: si el sistema "arreglara" el remito,
  // la diferencia dejaría de existir y con ella la evidencia del desvío.
  for (const recibido of [0, 8, 10, 15, 1000]) {
    const p = plan({ cantidad: 10, recibido });
    assert.equal(p.enviada, 10, `con recibido ${recibido} el enviado sigue siendo 10`);
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// 4 y 6. BULTOS: EL FACTOR SE APLICA UNA SOLA VEZ
// ═══════════════════════════════════════════════════════════════════════════

test("4. BULTO x20: 2 enviados / 3 recibidos → 40 físicas enviadas, 60 recibidas, -20 al origen", () => {
  const p = plan({ cantidad: 2, recibido: 3, unidad: "BULTO", factorPack: 20 });
  assert.equal(p.ok, true);
  assert.equal(p.enviadaUnidades, 40);
  assert.equal(p.recibidaUnidades, 60);
  assert.equal(p.ajusteOrigenUnidades, -20, "el ajuste adicional del origen");
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 40 }), {
    cantidad: 80,
    enTransito: 0,
  });
});

test("6. producto extra en BULTO: 0 enviados / 2 recibidos con factor 20 → -40", () => {
  const p = plan({ cantidad: 0, recibido: 2, unidad: "BULTO", factorPack: 20, agregado: true });
  assert.equal(p.ok, true);
  assert.equal(p.recibidaUnidades, 40, "al destino entran 40 físicas");
  assert.equal(p.ajusteOrigenUnidades, -40);
  assert.equal(p.tocaTransito, false);
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 0 }), {
    cantidad: 60,
    enTransito: 0,
  });
});

test("9. no hay doble conversión: el factor multiplica la RESTA, no cada término", () => {
  // (2 - 3) × 20 = -20. Si se hiciera (2×20) - (3×20) daría lo mismo acá, pero
  // con decimales de tres posiciones el segundo camino deja residuo binario.
  const p = plan({ cantidad: 2, recibido: 3, unidad: "BULTO", factorPack: 20 });
  assert.equal(p.ajusteOrigenUnidades, -20);

  // ── LA FORMA CAMBIÓ, LA GARANTÍA NO ────────────────────────────────────
  //
  // Esto exigía el literal `(envM - recM) * factorFisico`. El 2026-09-09 el
  // cálculo pasó por `milesimasFisicas`, que multiplica cada término por el
  // factor y después resta:
  //
  //     envM × f − (recM × f + sueltas)
  //
  // Sobre ENTEROS las dos formas dan el mismo número —distributiva exacta, sin
  // punto flotante— y la nueva además sabe representar un pack incompleto, que
  // la vieja no podía. Exigir el literal viejo sería pedir que se rompa eso.
  //
  // Lo que el candado defiende sigue igual y se afirma por el camino nuevo: el
  // factor se aplica UNA vez, todo en milésimas enteras, y hay una sola función
  // que lo hace.
  const src = leerSinComentarios("lib/transferencias/recepcion.js");
  assert.ok(
    /export function milesimasFisicas/.test(src),
    "desapareció la única fuente de cantidad física"
  );
  // El tercer nivel de empaque (tanda 5) agrega UN multiplicador más, los
  // sueltos por unidad congelados, aplicado al total ya entero: sigue siendo
  // un entero por otro entero, una sola vez.
  assert.ok(
    /const total = \(cM \* f \+ sM\) \* n;/.test(src),
    "el factor tiene que multiplicar una sola vez, sobre milésimas enteras, y los sueltos sobre ese total"
  );
  // Y el ajuste sale de restar dos físicas, no de una segunda multiplicación.
  assert.ok(
    /const ajusteM = enviadaM - recibidaM/.test(src),
    "el ajuste volvió a multiplicar por su cuenta"
  );
  assert.equal(
    (src.match(/\* factorFisico\(/g) || []).length,
    0,
    "quedó una multiplicación por el factor fuera de `milesimasFisicas`"
  );

  // Y la ruta no vuelve a multiplicar por su cuenta.
  const ruta = leerSinComentarios(CONFIRMAR);
  assert.ok(!/factor_pack\s*\*/.test(ruta), "la ruta no hace aritmética física propia");
  assert.equal(
    (ruta.match(/aUnidadesFisicas/g) || []).length,
    0,
    "la conversión la hace el dominio, no la ruta"
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. EL PRODUCTO QUE NO FIGURABA EN EL ENVÍO
// ═══════════════════════════════════════════════════════════════════════════

test("5. extra 0 enviado / 6 recibido: destino +6, origen -6, tránsito intacto", () => {
  const p = plan({ cantidad: 0, recibido: 6, agregado: true });
  assert.equal(p.ok, true);
  assert.equal(p.enviada, 0);
  assert.equal(p.recibida, 6);
  assert.equal(p.hayDiferencia, true);
  assert.equal(p.recibidaUnidades, 6);
  assert.equal(p.ajusteOrigenUnidades, -6);
  assert.equal(p.agregadoEnRecepcion, true);
  assert.equal(p.tocaTransito, false, "esa línea nunca formó parte del envío");

  const neto = netoOrigen(p, { cantidadInicial: 100, transitoInicial: 40 });
  assert.equal(neto.cantidad, 94);
  assert.equal(neto.enTransito, 40, "el tránsito de las OTRAS líneas no se toca");
});

test("5b. una línea agregada con envío es un error, no un caso", () => {
  const p = plan({ cantidad: 3, recibido: 6, agregado: true });
  assert.equal(p.ok, false);
  assert.equal(p.error, ERRORES_RECEPCION.AGREGADA_CON_ENVIO);
  assert.equal(p.ajusteOrigenUnidades, undefined, "no se calcula nada si no valida");
});

test("5c. una línea agregada sin recepción cargada no mueve nada", () => {
  const p = plan({ cantidad: 0, recibido: null, agregado: true });
  assert.equal(p.ok, true);
  assert.equal(p.recibidaUnidades, 0);
  assert.equal(p.ajusteOrigenUnidades, 0);
  assert.equal(accionAuditoriaDe(p), null, "sin movimiento no hay nada que auditar");
});

// ═══════════════════════════════════════════════════════════════════════════
// 7-8. LO QUE YA FUNCIONABA SIGUE FUNCIONANDO
// ═══════════════════════════════════════════════════════════════════════════

test("7. recibido 0 sigue devolviendo todo al origen", () => {
  const p = plan({ cantidad: 10, recibido: 0 });
  assert.equal(p.ok, true);
  assert.equal(p.recibidaUnidades, 0, "al destino no entra nada");
  assert.equal(p.ajusteOrigenUnidades, 10);
  assert.deepEqual(netoOrigen(p, { cantidadInicial: 100, transitoInicial: 10 }), {
    cantidad: 110,
    enTransito: 0,
  });
});

test("8. tres decimales sobreviven en los dos sentidos", () => {
  const falta = plan({ cantidad: 1.925, recibido: 1.7 });
  assert.equal(falta.ajusteOrigenUnidades, 0.225);
  assert.equal(aMilesimas(falta.ajusteOrigenUnidades), 225);

  const sobra = plan({ cantidad: 1.7, recibido: 1.925 });
  assert.equal(sobra.ajusteOrigenUnidades, -0.225);
  assert.equal(aMilesimas(sobra.ajusteOrigenUnidades), -225);
});

test("8b. la resta con signo tampoco deja residuo binario", () => {
  for (const [env, rec, esperado] of [
    [0.1, 0.3, -0.2],
    [1.004, 1.005, -0.001],
    [9.7, 10.1, -0.4],
  ]) {
    const a = calcularAjusteOrigenUnidades({ enviada: env, recibida: rec, unidad: "UNIDAD", factorPack: 1 });
    assert.equal(a, esperado, `${env} - ${rec} debe dar ${esperado} exacto`);
    assert.ok(aMilesimas(a) !== null, "el resultado cabe en Decimal(12,3)");
  }
});

test("19. una transferencia histórica normal da exactamente lo de siempre", () => {
  // Sin recepción cargada y sin la marca nueva: el default `false` no cambia nada.
  const p = validarDetalleRecepcion({
    detalle: { cantidad: 2, recibido: null, unidadEnviada: "BULTO", motivoPrincipal: null },
    factorPack: 20,
  });
  assert.equal(p.ok, true);
  assert.equal(p.recibidaUnidades, 40);
  assert.equal(p.enviadaUnidades, 40);
  assert.equal(p.ajusteOrigenUnidades, 0);
  assert.equal(p.agregadoEnRecepcion, false);
  assert.equal(p.tocaTransito, true);
});

// ═══════════════════════════════════════════════════════════════════════════
// LA AUDITORÍA DISTINGUE LOS TRES CASOS
// ═══════════════════════════════════════════════════════════════════════════

test("la acción de auditoría separa faltante, excedente y agregado", () => {
  assert.equal(accionAuditoriaDe(plan({ cantidad: 10, recibido: 8 })), ACCIONES_RECEPCION.FALTANTE);
  assert.equal(accionAuditoriaDe(plan({ cantidad: 10, recibido: 15 })), ACCIONES_RECEPCION.EXCEDENTE);
  assert.equal(
    accionAuditoriaDe(plan({ cantidad: 0, recibido: 6, agregado: true })),
    ACCIONES_RECEPCION.AGREGADO
  );
  assert.equal(accionAuditoriaDe(plan({ cantidad: 10, recibido: 10 })), null);
});

test("una línea agregada se audita como AGREGADO y no como excedente", () => {
  // El orden de las preguntas importa: una línea agregada SIEMPRE produce
  // excedente —su envío es 0—, así que preguntando primero por el signo nunca se
  // registraría como agregada y se perdería la distinción.
  const p = plan({ cantidad: 0, recibido: 6, agregado: true });
  assert.equal(p.excedenteUnidades, 6, "efectivamente es un excedente");
  assert.equal(accionAuditoriaDe(p), ACCIONES_RECEPCION.AGREGADO, "y aun así se audita como agregado");
});

// ═══════════════════════════════════════════════════════════════════════════
// 10-18. LO QUE LAS RUTAS TIENEN QUE IMPEDIR
// ═══════════════════════════════════════════════════════════════════════════

test("11. solo el DESTINO puede recibir; el origen no", () => {
  const t = { origenId: 1, destinoId: 2 };
  assert.equal(puedeRecibir({ localId: 2 }, t).ok, true);
  assert.equal(puedeRecibir({ localId: 1 }, t).ok, false, "quien manda no cuenta lo que llegó");
  assert.equal(puedeRecibir({ localId: 3 }, t).status, 403);
  assert.equal(puedeRecibir({ localId: 0 }, t).status, 400, "sin local asignado");
  assert.equal(puedeRecibir({ esAdmin: true }, t).ok, true);
});

test("12-13. Recibida y Cancelada no son editables; Enviada y Recibiendo sí", () => {
  assert.equal(esEditableEnRecepcion("Enviada"), true);
  assert.equal(esEditableEnRecepcion("Recibiendo"), true);
  assert.equal(esEditableEnRecepcion("Recibida"), false);
  assert.equal(esEditableEnRecepcion("Cancelada"), false);
  assert.equal(esEditableEnRecepcion("Pendiente"), false);

  // Y "Recibida" contesta distinto de los demás, porque es el caso que la gente
  // vive: se confirmó y alguien vuelve a la pantalla vieja.
  assert.match(estadoAdmiteRecepcion("Recibida").error, /ya fue confirmada/i);
  assert.match(estadoAdmiteRecepcion("Cancelada").error, /Cancelada/);
});

test("las CUATRO rutas de recepción usan el mismo guard, no una copia cada una", () => {
  for (const ruta of [CONFIRMAR, GUARDAR, LINEA, BUSCAR]) {
    const src = leerSinComentarios(ruta);
    assert.ok(src.includes("estadoAdmiteRecepcion"), `${ruta} no comprueba el estado`);
    assert.ok(src.includes("puedeRecibir"), `${ruta} no comprueba el alcance`);
    assert.ok(
      !/localId\s*!==\s*transferencia\.destinoId/.test(src),
      `${ruta} tiene su propia copia de la regla de destino`
    );
  }
});

test("10. el producto extra se resuelve contra el catálogo del ORIGEN de esa transferencia", () => {
  const src = leerSinComentarios(LINEA);
  assert.ok(src.includes("productoDelCatalogoLocal"), "usa el filtro del buscador, no uno propio");
  assert.ok(
    /localId:\s*transferencia\.origenId/.test(src),
    "el origen sale de la transferencia persistida, nunca del request"
  );
  assert.ok(src.includes("PRODUCTO_FUERA_DEL_ORIGEN"));
  assert.ok(
    !/origenId\s*=\s*Number\(body/.test(src) && !/body\?\.origenId/.test(src),
    "el cliente no puede elegir el origen"
  );
});

test("10b. lo que no se puede buscar tampoco se puede agregar: el MISMO where", () => {
  const src = leerSinComentarios(BUSCADOR);
  assert.ok(src.includes("whereCatalogoLocal"), "hay un solo filtro de universo");
  assert.equal(
    (src.match(/whereCatalogoLocal\(/g) || []).length >= 3,
    true,
    "lo usan la búsqueda sin query, la búsqueda con query y la comprobación puntual"
  );
  assert.ok(src.includes("es_combo: false"), "los combos quedan afuera en un solo lugar");
  assert.ok(src.includes("productoVisibleWhere"), "y se respeta la visibilidad del local");
});

test("16-17. una línea agregada se puede borrar; una del remito no", () => {
  const src = leerSinComentarios(LINEA);
  assert.ok(/if\s*\(!detalle\.agregadoEnRecepcion\)/.test(src), "el guard tiene que existir");
  assert.ok(src.includes("LINEA_DEL_REMITO_NO_SE_BORRA"));
  // Y borrar no mueve stock: la línea nunca lo movió.
  //
  // `$transaction` estaba en esta lista y se sacó A PROPÓSITO el 2026-09-08. Lo
  // que este candado defiende es que la ruta no toque INVENTARIO, y la ausencia
  // de transacción se había tomado como prueba de eso. Era un proxy y era falso:
  // la revisión encontró que sin transacción el DELETE podía ejecutarse encima de
  // una confirmación en curso, borrando la línea cuyo stock confirmar acababa de
  // mover. Prohibir la transacción no protegía el inventario, lo dejaba expuesto.
  //
  // Se prohíben las dos tablas de inventario, que es lo que se quería decir.
  for (const mutacion of ["stockLocal", "auditoriaStock"]) {
    assert.ok(!src.includes(mutacion), `agregar o borrar una línea no puede tocar ${mutacion}`);
  }

  // Y en su lugar, la exigencia FUERTE: la transacción existe y adentro no hay
  // más que el reclamo y escrituras de detalle.
  assert.ok(src.includes("prisma.$transaction"), "el borrado quedó sin transacción");
  for (const bloque of src.split("prisma.$transaction").slice(1)) {
    const escrituras = bloque.match(/tx\.(\w+)\.(create|update|updateMany|delete|deleteMany)/g) || [];
    for (const e of escrituras) {
      assert.ok(
        /tx\.transferenciaDetalle\./.test(e),
        `la transacción de líneas escribe ${e}: solo puede tocar el detalle`
      );
    }
  }
});

test("18. un producto que ya está en el remito no se duplica", () => {
  const src = leerSinComentarios(LINEA);
  assert.ok(
    /findFirst\(\{\s*where:\s*\{\s*transferenciaId:\s*transferencia\.id,\s*productoId:\s*producto\.id\s*\}/.test(src),
    "hay que buscar la línea existente antes de crear"
  );
  assert.ok(src.includes("yaExistia"), "y contestar cuál es, para que se aumente su recibido");
  const posBusqueda = src.indexOf("yaExistia: true");
  const posCreate = src.indexOf("transferenciaDetalle.create");
  assert.ok(posBusqueda > 0 && posCreate > 0 && posBusqueda < posCreate);
});

test("el buscador de recepción NO reusa el del POS, y no copia su búsqueda", () => {
  const src = leerSinComentarios(BUSCAR);
  assert.ok(src.includes('checkPerm(session, "transferencias.recibir")'), "otro permiso");
  assert.ok(src.includes("buscarCatalogoLocal"), "la búsqueda es la MISMA pieza");
  assert.ok(
    /localId:\s*transferencia\.origenId/.test(src),
    "el catálogo es el del origen de esa transferencia"
  );
  assert.ok(
    !src.includes("rankearLiteral") && !src.includes("productoVisibleWhere"),
    "no hay un segundo buscador escrito al lado"
  );

  // Y el del POS quedó usando la misma pieza: si fueran dos, se separarían.
  const pos = leerSinComentarios(POS_BUSCAR);
  assert.ok(pos.includes("buscarCatalogoLocal"));
  assert.ok(!pos.includes("rankearLiteral"), "el POS ya no tiene su propia copia");
  // Era `origenId !== Number(session.localId)`. Desde el 2026-10-28 un depósito
  // busca también en el catálogo de otro depósito de su empresa —el del pedido
  // que arman juntos—: sigue siendo la autorización PROPIA del POS.
  assert.ok(
    /!\(await sonDepositosHermanos\(prisma, Number\(session\.localId\), origenId\)\)/.test(pos),
    "y conserva SU autorización, que es la que no se podía compartir"
  );
});

// ═══════════════════════════════════════════════════════════════════════════
// 14-15 y 20. LA CONFIRMACIÓN SIGUE SIENDO ATÓMICA Y SOLO DE INVENTARIO
// ═══════════════════════════════════════════════════════════════════════════

test("14-15. una sola transacción y la barrera de doble confirmación intacta", () => {
  const src = leerSinComentarios(CONFIRMAR);
  assert.equal((src.match(/prisma\.\$transaction/g) || []).length, 1);

  // La barrera sigue existiendo; lo que cambió es su nombre. Antes era un
  // `updateMany` escrito a mano acá adentro con su `lock.count === 0`; ahora es
  // `reclamarOFallar`, compartida por las cuatro escrituras de recepción. La
  // afirmación es la misma: nada muta antes de tomarla.
  assert.ok(src.includes("reclamarOFallar"), "la confirmación no toma el lock");

  const posLock = src.indexOf("await reclamarOFallar");
  assert.ok(posLock > 0);
  for (const mutacion of [
    "stockLocal.upsert",
    "auditoriaStock.create",
    "transferenciaDetalle.update",
  ]) {
    const pos = src.indexOf(mutacion);
    assert.ok(pos > 0, `${mutacion} desapareció de la confirmación`);
    assert.ok(posLock < pos, `la barrera debe cortar antes de ${mutacion}`);
  }

  // `stockLocal.update(` se mide aparte: vive dentro de `descontarConGuardia`,
  // que está declarada ARRIBA del handler, así que comparar posiciones en el
  // archivo diría lo contrario de la verdad. Lo que hay que exigir es que la
  // confirmación no escriba stock del origen por fuera de esa guardia.
  const cuerpo = src.slice(src.indexOf("export async function POST"));
  assert.ok(
    !/stockLocal\.update(Many)?\(/.test(cuerpo.slice(0, cuerpo.indexOf("descontarConGuardia"))),
    "hay una escritura de stock antes de la guardia"
  );
});

// ── 20. QUÉ PUEDE TOCAR LA RECEPCIÓN, Y QUÉ SIGUE PROHIBIDO ────────────────
//
// ── POR QUÉ ESTE CANDADO CAMBIÓ, Y POR QUÉ NO ES AFLOJARLO ────────────────
//
// Hasta el 2026-09-11 decía "la recepción sigue sin tocar Venta, caja, pagos ni
// puntos", y era verdad: confirmar movía stock y dejaba la venta facturando lo
// enviado. Esa era la mitad que faltaba, no una garantía — la #198 terminaba con
// 156 unidades en el depósito y 144 en la factura.
//
// La decisión de negocio es que lo recibido pasa a ser la verdad económica, así
// que confirmar AHORA corrige su propia venta. Lo que sigue prohibido es todo lo
// demás, y eso es lo que este candado defiende hoy.
//
// ── Y LO QUE CASI PASA DESAPERCIBIDO ─────────────────────────────────────
//
// Al mudar las escrituras a `aplicarCorreccionEconomica.js`, la versión vieja de
// este candado quedó en VERDE sin cambiarle una letra: buscaba "venta.update" en
// el texto de la ruta, y ahí ya no está. Habría seguido en la suite afirmando
// nada, que es el caso que CLAUDE.md llama el falso verde. Por eso ahora el
// candado SIGUE LA LLAMADA: mira también el archivo que confirma invoca.

const APLICADOR = "lib/transferencias/aplicarCorreccionEconomica.js";

test("20. guardar y línea siguen sin tocar NADA económico", () => {
  // Estas dos no confirman: escriben lo que el operador va contando. Mientras la
  // recepción no esté confirmada, la plata no se mueve.
  for (const ruta of [GUARDAR, LINEA]) {
    const src = leerSinComentarios(ruta);
    for (const tabla of [
      "venta.update", "venta.create", "ventaDetalle", "ventaPago",
      "movimientoCuenta", "cajaMovimiento", "puntos", "ventaCorreccion",
    ]) {
      assert.ok(!src.includes(tabla), `${ruta} no puede tocar ${tabla}`);
    }
  }
});

test("20b. confirmar corrige la venta SOLO por el aplicador, no por su cuenta", () => {
  const src = leerSinComentarios(CONFIRMAR);
  // Se pide la LLAMADA y no el nombre suelto: `includes` se conformaría con
  // cualquier identificador que contenga la cadena —el import, un comentario, un
  // `aplicarCorreccionEconomicaDESACTIVADA`— y quedaría verde sin que la
  // corrección ocurra. Es el mismo falso verde que ya se pagó una vez.
  assert.match(
    src,
    /await aplicarCorreccionEconomica\(tx,/,
    "confirmar dejó de corregir la venta: el stock volvería a quedar corregido con dinero original"
  );
  // La ruta no escribe la venta a mano. Tener dos lugares que la corrigen es
  // tener dos criterios que un día difieren.
  for (const suelto of ["venta.update", "venta.create", "ventaDetalle", "ventaPago", "ventaCorreccion"]) {
    assert.ok(!src.includes(`tx.${suelto}`), `confirmar escribe ${suelto} por fuera del aplicador`);
  }
});

test("20c. NI CAJA NI PUNTOS, en ninguno de los dos archivos", () => {
  // Ésta es la parte que NO cambió y es la que más plata mueve. Una venta interna
  // con remito está excluida del arqueo —lo dice `impactoEnArqueo`—, así que
  // moverle la caja sería descuadrar un turno por una recepción.
  //
  // La cuenta corriente salió de esta lista el 2026-12-18 (AUD-41), y no por
  // aflojar: Emanuel decidió que la deuda de un local baja lo mismo que baja
  // la venta. Lo que se prohíbe ahora es escribirla A MANO, y eso es el 20f.
  for (const ruta of [CONFIRMAR, APLICADOR]) {
    const src = leerSinComentarios(ruta);
    for (const tabla of ["movimientoCuenta", "cajaMovimiento", "puntos", "arqueo"]) {
      assert.ok(!src.includes(tabla), `${ruta} volvió a tocar ${tabla}`);
    }
  }
});

test("20f. la cuenta corriente se ajusta SOLO con la pieza compartida y el mismo plan", () => {
  // AUD-41: la venta bajaba y el MovimientoCuenta del alta seguía cobrando lo
  // enviado. El ajuste tiene que salir del MISMO plan que reescribe la venta
  // —no de otra cuenta— y por `ajustarCuentaCorriente`, la que ya usan la
  // corrección completa y la anulación. Una segunda forma de escribir la deuda
  // sería un segundo criterio que un día difiere (regla 1).
  const src = leerSinComentarios(APLICADOR);
  assert.match(
    src,
    /import \{ ajustarCuentaCorriente \} from "@\/lib\/pos-ventas\/ajusteCuentaCorriente"/,
    "el aplicador dejó de reusar el ajuste de cuenta compartido"
  );
  // La asignación entera y no la llamada suelta: con `[] || await …` delante
  // la llamada seguía escrita, no corría nunca y este candado daba verde
  // (contraprueba del 2026-12-18). La que de verdad ejerce el camino es
  // `scripts/pruebas-db/aud4IntegridadVentaInterna.mjs`, contra Postgres.
  const llamada = src.match(/\n\s*const movimientosCuenta = await ajustarCuentaCorriente\(tx, \{[\s\S]*?\}\);/);
  assert.ok(llamada, "confirmar con faltante volvió a dejar la cuenta corriente con el importe viejo");
  for (const argumento of [
    "correccionId: correccion.id",
    "totalAnterior: plan.totalAnterior",
    "totalNuevo: plan.totalNuevo",
    "esFiadoAntes: fiada",
    "esFiadoDespues: fiada",
  ]) {
    assert.ok(llamada[0].includes(argumento), `el ajuste de cuenta no recibe ${argumento}`);
  }
  // Y va DESPUÉS de la corrección: sin su id no hay documento que lo nombre ni
  // índice único que impida aplicarlo dos veces.
  assert.ok(
    src.indexOf("tx.ventaCorreccion.create") < src.indexOf("await ajustarCuentaCorriente(tx"),
    "el ajuste de cuenta corre antes de que exista la corrección que lo documenta"
  );
});

test("20d. el aplicador NO mueve inventario: el stock lo movió la recepción", () => {
  // Es el candado del doble descuento. Una recepción de +12 unidades tiene que
  // mover el stock UNA vez; si la corrección de la venta volviera a aplicar su
  // delta, el destino quedaría con 24 de más.
  const src = leerSinComentarios(APLICADOR);
  for (const escritura of ["stockLocal", "aplicarDeltaStock", "productoLocal.update", "auditoriaStock"]) {
    assert.ok(!src.includes(escritura), `el aplicador toca ${escritura}: el stock se movería dos veces`);
  }
});

test("20e. confirmar NO exige turno abierto ni pasa por el beta de corrección", () => {
  // Medido sobre producción: 147 de las 196 ventas internas con remito tienen el
  // turno original cerrado. Reusar el flujo COMPLETA habría bloqueado tres de
  // cada cuatro recepciones, y el feature flag las habría bloqueado todas.
  for (const ruta of [CONFIRMAR, APLICADOR]) {
    const src = leerSinComentarios(ruta);
    for (const prohibido of [
      "estadoTurnoCorreccion", "TURNO_CERRADO", "enBetaCorreccionCompleta", "correccionCompletaServer",
    ]) {
      assert.ok(!src.includes(prohibido), `${ruta} arrastró ${prohibido} del flujo COMPLETA`);
    }
  }
});

test("la política de stock negativo es la VIGENTE, no una nueva", () => {
  const src = leerSinComentarios(CONFIRMAR);
  assert.ok(src.includes("getConfigLocalEfectiva"), "se lee la configuración efectiva del origen");
  assert.ok(src.includes("allowNegativeStock"), "el mismo flag que usa el envío");
  assert.ok(src.includes("STOCK_INSUFICIENTE"), "y el mismo código de error");
  // El chequeo amable sigue yendo antes de abrir la transacción: si ya se sabe
  // que no alcanza, no se empieza. Lo que NO cambia es que ése no sea la
  // garantía — eso lo mide el test de abajo.
  const posChequeo = src.indexOf("allowNegativeStock");
  const posTx = src.indexOf("prisma.$transaction");
  assert.ok(posChequeo > 0 && posChequeo < posTx, "el chequeo va antes de tocar stock");
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECTO 3. `allowNegativeStock` ES AUTORITATIVO ADENTRO DE LA TRANSACCIÓN
//
// La revisión encontró que la política se comprobaba SOLO afuera, con una
// lectura sin lock. Entre esa lectura y el descuento, otra transferencia sobre
// el MISMO producto podía llevarse el stock:
//
//     stock 10, las dos necesitan 8
//     A lee 10 → pasa · B lee 10 → pasa · A descuenta → 2 · B descuenta → -6
//
// El lock de `Transferencia` no lo cubre: A y B no comparten esa fila. La
// garantía tiene que ser un UPDATE condicionado al stock disponible.
// ═══════════════════════════════════════════════════════════════════════════

test("el descuento del origen va condicionado al stock, no precedido de una lectura", () => {
  const src = leerSinComentarios(CONFIRMAR);

  // La guardia existe y es un updateMany condicional: la condición viaja DENTRO
  // de la sentencia, que es lo que cierra la ventana entre comprobar y escribir.
  assert.ok(src.includes("descontarConGuardia"), "no hay guardia de descuento");
  const guardia = src.slice(
    src.indexOf("async function descontarConGuardia"),
    src.indexOf("export async function POST")
  );
  assert.ok(guardia.length > 0, "la guardia no está declarada antes del handler");
  assert.match(
    guardia,
    /stockLocal\.updateManyAndReturn\(\{\s*where: \{[^}]*cantidad: \{ gte: minimoRequerido \}/,
    "el update no lleva la condición de stock adentro"
  );
  assert.match(guardia, /if \(!actualizado\) \{/, "no se mira si el update emparejó alguna fila");
  assert.match(guardia, /STOCK_INSUFICIENTE/, "el fallo no aborta con el código de la política");

  // Y el mínimo que se le pide es el EXCEDENTE, no el ajuste con signo: una
  // devolución (ajuste positivo) nunca puede dejar el origen negativo, y exigirle
  // stock rechazaría recepciones legítimas.
  assert.match(
    src,
    /minimoRequerido: !permiteNegativo \? plan\.excedenteUnidades : 0/,
    "el mínimo requerido no es el excedente"
  );
});

test("el chequeo de afuera está declarado como NO autoritativo, y no es el único", () => {
  const src = leerSinComentarios(CONFIRMAR);

  // Lo que esto defiende es que nadie vuelva a borrar la guardia creyendo que el
  // chequeo previo alcanza: si `faltantesDeExcedente` queda como único control,
  // vuelve la carrera. Se exige que los DOS estén.
  assert.ok(src.includes("faltantesDeExcedente"), "se perdió el chequeo amable");
  assert.ok(src.includes("descontarConGuardia"), "se perdió la garantía");

  // El amable lee con `prisma` —sin lock, a propósito—; la garantía escribe con
  // `tx`. Si el amable pasara a leer con `tx` estaría adentro y sobraría; si la
  // garantía pasara a `prisma`, escribiría fuera de la transacción.
  assert.match(src, /faltantesDeExcedente\(prisma,/, "el chequeo previo no lee con prisma");
  assert.match(src, /descontarConGuardia\(tx,/, "la guardia no escribe con tx");
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECTO 1. LA FILA DE `Transferencia` ES EL MUTEX DE LAS CUATRO ESCRITURAS
//
// La revisión encontró que guardar, agregar y borrar validaban el estado con
// una lectura suelta y escribían después, sin transacción. Confirmar podía
// meterse en el medio, y cada una dejaba un daño distinto:
//
//   guardar  → un `recibido` nuevo sobre una recepción ya confirmada, que no
//              mueve stock: el detalle dice una cosa y el inventario otra.
//   agregar  → una línea dentro de una recepción cerrada, cuyo stock no se va a
//              mover nunca, y un `estado: "Recibiendo"` que reabre lo cerrado.
//   borrar   → confirmar ya movió el stock de esa línea y la línea desaparece:
//              queda un ajuste sin causa y una auditoría apuntando a nada.
//
// El arreglo es uno solo: `reclamarOFallar` como PRIMERA escritura de cada una.
// ═══════════════════════════════════════════════════════════════════════════

test("las tres escrituras de recepción abren transacción y toman el lock primero", () => {
  for (const ruta of [CONFIRMAR, GUARDAR, LINEA]) {
    const src = leerSinComentarios(ruta);

    assert.ok(
      src.includes("prisma.$transaction"),
      `${ruta} escribe sin transacción: un fallo a mitad deja la recepción a medio hacer`
    );
    assert.ok(src.includes("reclamarOFallar"), `${ruta} no toma el lock de la transferencia`);

    // En CADA transacción, el reclamo es lo primero. Se mide por bloque y no una
    // sola vez porque `linea-recepcion` tiene dos —POST y DELETE— y una de las
    // dos podría quedarse sin él.
    const bloques = src.split("prisma.$transaction").slice(1);
    assert.ok(bloques.length >= 1);
    for (const bloque of bloques) {
      const posLock = bloque.indexOf("reclamarOFallar");
      assert.ok(posLock >= 0, `${ruta} tiene una transacción sin reclamo`);

      for (const mutacion of [
        "transferenciaDetalle.create",
        "transferenciaDetalle.update",
        "transferenciaDetalle.delete",
        "stockLocal.upsert",
        "auditoriaStock.create",
      ]) {
        const pos = bloque.indexOf(mutacion);
        if (pos < 0) continue;
        assert.ok(posLock < pos, `${ruta}: ${mutacion} ocurre antes de tomar el lock`);
      }
    }
  }
});

test("y lo que se procesa se relee DESPUÉS del lock, no antes", () => {
  // Éste es el corazón del defecto y no lo cubre el anterior: se puede tomar el
  // lock perfecto y aun así procesar un snapshot viejo. Lo que confirma es que
  // el conjunto de detalles que mueve stock salga de una lectura POSTERIOR.
  const src = leerSinComentarios(CONFIRMAR);
  const tx = src.slice(src.indexOf("prisma.$transaction"));

  const posLock = tx.indexOf("reclamarOFallar");
  const posLectura = tx.indexOf("cargarDetallesDeRecepcion(tx");
  const posPlan = tx.indexOf("planificarRecepcion(detalles)");

  assert.ok(posLectura > posLock, "los detalles se leen antes del lock");
  assert.ok(posPlan > posLectura, "el plan no se recalcula sobre la lectura de adentro");

  // Y el bucle que muta recorre ESA lectura, no la de afuera. Si volviera a
  // recorrer `transferencia.detalle`, el lock no serviría de nada.
  assert.ok(
    !/for \(const d of transferencia\.detalle\)/.test(tx),
    "la transacción recorre el snapshot de afuera"
  );
  assert.match(tx, /for \(const d of detalles\)/, "la transacción no recorre la lectura de adentro");
});

test("la prevalidación de afuera y la de adentro son la MISMA función", () => {
  // Dos copias se separan: la de afuera rechazaría lo que la de adentro deja
  // pasar, o al revés. Por eso `planificarRecepcion` se llama dos veces y no hay
  // un segundo bucle de validación escrito a mano.
  const src = leerSinComentarios(CONFIRMAR);
  assert.equal(
    (src.match(/planificarRecepcion\(/g) || []).length,
    2,
    "planificarRecepcion tiene que llamarse dos veces: afuera y adentro del lock"
  );
  assert.ok(
    !src.includes("validarDetalleRecepcion"),
    "la confirmación volvió a validar detalle por detalle en vez de reusar el planificador"
  );
});

test("el mensaje de haber perdido la carrera es UNO solo para las cuatro rutas", () => {
  const lib = leerSinComentarios("lib/transferencias/recepcionServidor.js");
  assert.ok(lib.includes("MENSAJE_CARRERA"), "no hay un mensaje compartido");
  assert.match(lib, /RECEPCION_TOMADA/, "el conflicto no tiene código propio");

  // El reclamo devuelve booleano y hay una versión que aborta sola: es lo que
  // impide que una ruta lo llame y se olvide de mirar el resultado.
  assert.match(lib, /export async function reclamarOFallar/);
  assert.match(
    lib,
    /updateMany\(\{\s*where: \{ id: Number\(transferenciaId\), estado: \{ in: ESTADOS_EDITABLES \} \}/,
    "el reclamo no es un updateMany condicionado al estado"
  );

  // Ninguna ruta se escribe su propio texto.
  for (const ruta of [CONFIRMAR, GUARDAR, LINEA]) {
    const src = leerSinComentarios(ruta);
    assert.ok(
      !/ya fue confirmada por otra/i.test(src),
      `${ruta} tiene su propia copia del mensaje de carrera`
    );
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// DEFECTO 2. LA UNIDAD DE UN PRODUCTO EXTRA NO SE ADIVINA
//
// Había `body?.unidadEnviada || "UNIDAD"`. Parece conservador porque no
// multiplica por el factor de pack, y es peor que el viejo default a BULTO que
// la aritmética ya había eliminado: una línea agregada DESCUENTA del origen, y
// no hay ningún envío contra el cual contrastar la diferencia.
// ═══════════════════════════════════════════════════════════════════════════

test("agregar una línea sin unidad se rechaza; no se elige una por defecto", () => {
  const src = leerSinComentarios(LINEA);

  assert.ok(
    !/unidadEnviada\s*\|\|\s*["'](UNIDAD|BULTO)["']/.test(src),
    "volvió el default silencioso de unidad"
  );
  assert.ok(src.includes("resolverUnidadEnviada"), "no se usa el validador compartido");
  assert.ok(
    !/String\(body\??\.?unidadEnviada/.test(src),
    "la unidad se normaliza a mano en vez de pasar por el validador"
  );

  // Los dos códigos, distinguibles: falta el dato, o el dato no se entiende.
  assert.ok(src.includes("UNIDAD_AUSENTE"), "no se distingue la unidad ausente");

  // ── Y AHORA HAY UN TERCER CASO, QUE ES EL QUE FALTABA ─────────────────
  //
  // Este candado decía `src.includes("uni.unidad")` con el comentario "la línea
  // no se crea con la unidad validada". Eso se quedó corto: validar que el dato
  // del cliente sea BULTO o UNIDAD no dice nada sobre si es el CORRECTO. Un
  // cliente viejo que mande "UNIDAD" sobre un PACK x6 pasaba la validación y
  // convertía 2 bultos en 2 unidades — 10 que se le descuentan de menos al
  // origen, sin envío contra el cual contrastar.
  //
  // El producto ya se relee del catálogo del ORIGEN unas líneas antes, así que
  // el servidor TIENE la respuesta. Ahora la deriva, la compara, y la fila se
  // crea con la suya.
  assert.match(src, /const unidadAutoritativa = unidadFisicaDe\(presentacion\)/);
  assert.match(src, /uni\.unidad !== unidadAutoritativa/, "no se compara contra el catálogo");
  assert.ok(src.includes("UNIDAD_CONTRADICE_CATALOGO"), "no se distingue la unidad que contradice");
  assert.match(src, /unidadEnviada: unidadAutoritativa/, "la línea no se crea con la del catálogo");
  assert.ok(
    !/unidadEnviada: uni\.unidad/.test(src),
    "la línea volvió a crearse con la unidad que mandó el cliente"
  );
});

test("y el validador de unidad no tiene default por ningún camino", () => {
  // La contraprueba del anterior: el candado de la ruta mira texto, éste ejerce
  // la función. Los tres modos de "no vino" tienen que fallar.
  for (const vacio of [undefined, null, ""]) {
    const r = resolverUnidadEnviada(vacio);
    assert.equal(r.ok, false, `resolverUnidadEnviada(${JSON.stringify(vacio)}) devolvió una unidad`);
    assert.equal(r.error, "UNIDAD_ENVIADA_AUSENTE");
  }

  assert.equal(resolverUnidadEnviada("CAJA").ok, false);
  assert.equal(resolverUnidadEnviada("CAJA").error, "UNIDAD_ENVIADA_DESCONOCIDA");

  // Y lo válido pasa, en cualquier caja y con espacios.
  assert.deepEqual(resolverUnidadEnviada(" bulto "), { ok: true, unidad: "BULTO" });
  assert.deepEqual(resolverUnidadEnviada("unidad"), { ok: true, unidad: "UNIDAD" });
});

test("Pack x20: la unidad elegida cambia el stock por veinte, y por eso no se adivina", () => {
  // El número que hace que esto no sea un detalle de forma. Un producto extra
  // con factor 20 y cantidad 3:
  const enBultos = plan({ cantidad: 0, recibido: 3, unidad: "BULTO", factorPack: 20, agregado: true });
  const enUnidades = plan({ cantidad: 0, recibido: 3, unidad: "UNIDAD", factorPack: 20, agregado: true });

  assert.equal(enBultos.ok, true);
  assert.equal(enUnidades.ok, true);

  // 60 unidades físicas contra 3. El default viejo habría elegido la segunda.
  assert.equal(enBultos.recibidaUnidades, 60);
  assert.equal(enUnidades.recibidaUnidades, 3);

  // Y el origen pierde exactamente eso: 57 unidades de diferencia entre haber
  // acertado la unidad y haberla supuesto.
  assert.equal(enBultos.ajusteOrigenUnidades, -60);
  assert.equal(enUnidades.ajusteOrigenUnidades, -3);
  assert.equal(enBultos.excedenteUnidades - enUnidades.excedenteUnidades, 57);

  // Ninguna de las dos toca tránsito: no se enviaron.
  assert.equal(enBultos.tocaTransito, false);
  assert.equal(enUnidades.tocaTransito, false);
});

// ═══════════════════════════════════════════════════════════════════════════
// EL MOTIVO SE PIDE SEGÚN LA PROCEDENCIA, NO SOLO SEGÚN HAYA DIFERENCIA
//
// ── EL DEFECTO ────────────────────────────────────────────────────────────
//
// `linea-recepcion` crea la línea agregada con `cantidad = 0`, `recibido > 0`,
// su autor y su fecha — y SIN motivo, porque no hay ninguno que sea un dato real.
// Después `validarDetalleRecepcion` la veía como una diferencia cualquiera y le
// exigía uno. O sea que el sistema creaba una línea que él mismo no podía
// confirmar: el flujo aprobado se cortaba con FALTA_MOTIVO_DIFERENCIA.
//
// ── POR QUÉ EXIMIRLA NO ES AFLOJAR ────────────────────────────────────────
//
// La línea agregada ya explica de dónde salió, y con un registro más fuerte que
// un texto elegido de una lista: el hecho, el autor, la fecha, y la auditoría
// como AGREGADO_RECEPCION_TRANSFERENCIA. Pedirle además "Sobrante" es pedir dos
// veces la misma verdad.
//
// Lo que NO se toca es la línea del REMITO: sigue exigiendo motivo, y el
// contraste está probado abajo con el par 0→2 agregada / 0→2 del remito.
// ═══════════════════════════════════════════════════════════════════════════

test("exigeMotivo separa los dos casos, y es UNA sola función", () => {
  // Línea del remito con diferencia: sí.
  assert.equal(exigeMotivo({ hayDiferencia: true, agregadoEnRecepcion: false }), true);
  assert.equal(exigeMotivo({ hayDiferencia: true }), true);
  // Sin diferencia: no hay nada que explicar.
  assert.equal(exigeMotivo({ hayDiferencia: false }), false);
  // Agregada en recepción: su procedencia ya está registrada.
  assert.equal(exigeMotivo({ hayDiferencia: true, agregadoEnRecepcion: true }), false);

  // Y `validarMotivoDiferencia` la usa, en vez de tener su propia condición.
  assert.equal(
    validarMotivoDiferencia({ hayDiferencia: true, motivoPrincipal: "" }).ok,
    false,
    "una línea del remito sin motivo tiene que seguir fallando"
  );
  assert.equal(
    validarMotivoDiferencia({ hayDiferencia: true, motivoPrincipal: "", agregadoEnRecepcion: true }).ok,
    true,
    "una línea agregada no necesita motivo genérico"
  );
});

test("FANTA: 0 → 2 BULTO x6 agregada, SIN motivo, valida y confirma", () => {
  const p = plan({
    cantidad: 0,
    recibido: 2,
    unidad: "BULTO",
    factorPack: 6,
    agregado: true,
    motivoPrincipal: null,
  });

  assert.equal(p.ok, true, `la línea que el propio sistema creó no valida: ${p.error}`);
  assert.notEqual(p.error, ERRORES_RECEPCION.FALTA_MOTIVO);

  // Y sigue siendo lo que era: nada de la aritmética cambió.
  assert.equal(p.agregadoEnRecepcion, true);
  assert.equal(p.recibidaUnidades, 12, "2 bultos de 6 son 12 unidades");
  assert.equal(p.enviadaUnidades, 0);
  assert.equal(p.tocaTransito, false, "una línea agregada no tiene tránsito que liberar");
  assert.equal(p.excedenteUnidades, 12, "las 12 salen del stock del origen");
  assert.equal(p.devolucionUnidades, 0);
  assert.equal(p.ajusteOrigenUnidades, -12);
  assert.equal(
    accionAuditoriaDe(p),
    ACCIONES_RECEPCION.AGREGADO,
    "la auditoría tiene que seguir distinguiéndola de un excedente"
  );
});

test("EL CONTRASTE: la misma 0 → 2 SIN la marca de agregada SÍ pide motivo", () => {
  // Esto es lo que prueba que no se eliminó la validación, sino que se distinguió
  // la procedencia. Mismos números, misma unidad, mismo factor.
  const delRemito = plan({
    cantidad: 0,
    recibido: 2,
    unidad: "BULTO",
    factorPack: 6,
    agregado: false,
    motivoPrincipal: null,
  });
  assert.equal(delRemito.ok, false, "una línea del remito sin motivo no puede pasar");
  assert.equal(delRemito.error, ERRORES_RECEPCION.FALTA_MOTIVO);

  // Y con motivo, pasa.
  const conMotivo = plan({
    cantidad: 0,
    recibido: 2,
    unidad: "BULTO",
    factorPack: 6,
    agregado: false,
    motivoPrincipal: "Sobrante",
  });
  assert.equal(conMotivo.ok, true);
});

test("10 → 15 del remito sigue exigiendo Sobrante, y el flujo entero cierra", () => {
  // Producto A: línea original con excedente. Sin motivo NO pasa.
  const sinMotivo = plan({ cantidad: 10, recibido: 15, motivoPrincipal: null });
  assert.equal(sinMotivo.ok, false);
  assert.equal(sinMotivo.error, ERRORES_RECEPCION.FALTA_MOTIVO);

  // Con Sobrante, sí.
  const A = plan({ cantidad: 10, recibido: 15, motivoPrincipal: "Sobrante" });
  assert.equal(A.ok, true);
  assert.equal(A.enviada, 10, "el remito sigue diciendo 10");
  assert.equal(A.excedenteUnidades, 5);
  assert.equal(A.tocaTransito, true, "una línea del remito sí libera su tránsito");
  assert.equal(accionAuditoriaDe(A), ACCIONES_RECEPCION.EXCEDENTE);

  // Fanta: agregada, sin motivo. Las DOS juntas validan, que es el flujo del
  // pedido: 10/15 con Sobrante + Fanta 0/2 agregada, y Confirmar puede seguir.
  const fanta = plan({
    cantidad: 0, recibido: 2, unidad: "BULTO", factorPack: 6, agregado: true, motivoPrincipal: null,
  });
  assert.equal(fanta.ok, true);
  assert.ok(
    A.ok && fanta.ok,
    "con las dos líneas válidas, confirmar-recepcion no tiene por qué frenar"
  );
});

test("una línea agregada NO se exime de nada más que del motivo genérico", () => {
  // Sigue sin poder tener envío: eso la delataría como una línea del remito mal
  // marcada, y su tránsito quedaría sin limpiar.
  const conEnvio = plan({ cantidad: 3, recibido: 6, agregado: true, motivoPrincipal: null });
  assert.equal(conEnvio.ok, false);
  assert.equal(conEnvio.error, ERRORES_RECEPCION.AGREGADA_CON_ENVIO);

  // Sigue necesitando unidad válida.
  const sinUnidad = validarDetalleRecepcion({
    detalle: { cantidad: 0, recibido: 2, unidadEnviada: null, agregadoEnRecepcion: true },
    factorPack: 6,
  });
  assert.equal(sinUnidad.ok, false);
  assert.equal(sinUnidad.error, ERRORES_RECEPCION.UNIDAD_AUSENTE);

  // Y cantidad recibida válida.
  const cantidadMala = plan({
    cantidad: 0, recibido: -1, agregado: true, motivoPrincipal: null,
  });
  assert.equal(cantidadMala.ok, false);
  assert.equal(cantidadMala.error, ERRORES_RECEPCION.RECIBIDA_INVALIDA);
});

test("no se inventa un motivo: la línea agregada sigue sin ninguno", () => {
  const p = plan({
    cantidad: 0, recibido: 2, unidad: "BULTO", factorPack: 6, agregado: true, motivoPrincipal: null,
  });
  assert.equal(p.ok, true);
  // El plan NO devuelve un motivo fabricado que la ruta pudiera escribir.
  assert.equal(p.motivoPrincipal, undefined, "se estaría inventando un motivo para la base");

  // Y la ruta que crea la línea tampoco escribe uno.
  const linea = leerSinComentarios(LINEA);
  assert.ok(
    !/motivoPrincipal:\s*"Sobrante"/.test(linea),
    "la ruta escribe un motivo falso solo para satisfacer la validación"
  );
});
