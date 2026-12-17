// lib/finanzas/pagosAnuladosNoCuentan.test.mjs
//
// UN PAGO ANULADO DEJA DE CONTAR, EN TODOS LOS LUGARES QUE LEEN PAGOS (tanda 9,
// 2026-12-06).
//
// El saldo de un gasto y la deuda con un proveedor se calculan como total
// menos pagos. Un pago anulado no se borra —queda marcado con `anuladoEn`—, así
// que cada lectura de pagos tiene que filtrarlo, o lo sigue restando. Este
// candado recorre el repo entero y se pone rojo si una lectura no lo filtra.
//
// ── QUÉ CUENTA COMO "LEER PAGOS" ─────────────────────────────────────────
//
// Las tres formas que existen hoy, relevadas con `git grep --untracked` sobre
// `app/` y `lib/`:
//
//   1. una consulta al modelo: `pagoProveedor.findMany(…)`, `pagoGasto.count(…)`…
//   2. la relación anidada `pagos:` debajo de una cuenta por pagar o de un gasto
//      (`cuentaPorPagar: { select: { pagos: … } }`, `SELECT_GASTO = { pagos: … }`),
//      también adentro de un `where` (`pagos: { some: … }`) o de un `_count`;
//   3. SQL crudo con `FROM "PagoGasto"` o `JOIN "PagoProveedor"`.
//
// La relación `pagos:` también existe en Venta (los medios de cobro), así que
// a cada una se le busca el padre subiendo por las llaves —la relación, el
// modelo de la consulta o la constante, y de la constante dónde se usa—, y
// solo cuentan las que cuelgan de una cuenta o un gasto. Una que no se puede
// ubicar es rojo: no se adivina.
//
// "Filtra" es tener `anuladoEn: null` (o `anuladoEn: { … }`) en su argumento,
// o `"anuladoEn" IS NULL` en el SQL. Un `anuladoEn: true` en el select NO es
// filtrar: trae la marca, pero sigue sumando.
//
// ── LAS EXCEPCIONES, CON SU MOTIVO ───────────────────────────────────────
//
// Lecturas que a propósito ven también los anulados, en una lista y no en un
// `if`: cada una dice por qué. Se identifican por archivo y por un pedazo del
// renglón, así una lectura nueva en el mismo archivo no entra por la ventana.

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// ── EL ANALIZADOR, PURO ─────────────────────────────────────────────────

/** Saca los comentarios, sin tocar los largos (las posiciones no se mueven). */
export function sinComentarios(texto) {
  return texto
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, antes) => antes + " ".repeat(m.length - antes.length));
}

/** Blanquea el contenido de los textos (comillas y backticks), sin mover nada. */
function sinTextos(texto) {
  return texto.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (m) => m[0] + " ".repeat(m.length - 2) + m[m.length - 1]);
}

/** El índice del cierre que corresponde a la apertura en `desde`. */
function cierreDe(estructura, desde) {
  const abre = estructura[desde];
  const cierra = abre === "(" ? ")" : abre === "{" ? "}" : "]";
  let prof = 0;
  for (let i = desde; i < estructura.length; i += 1) {
    if (estructura[i] === abre) prof += 1;
    else if (estructura[i] === cierra) {
      prof -= 1;
      if (prof === 0) return i;
    }
  }
  return estructura.length - 1;
}

/** La llave `{` que encierra la posición, o -1. */
function llaveQueEncierra(estructura, pos) {
  let prof = 0;
  for (let i = pos - 1; i >= 0; i -= 1) {
    const ch = estructura[i];
    if (ch === "}") prof += 1;
    else if (ch === "{") {
      if (prof === 0) return i;
      prof -= 1;
    }
  }
  return -1;
}

const CLAVES_DE_FORMA = new Set(["select", "include", "where", "some", "every", "none", "_count", "orderBy", "AND", "OR", "NOT"]);
const RELACIONES_NUESTRAS = new Set(["cuentaPorPagar", "cuentaPorPagarProveedor", "cuentasPorPagar", "gasto", "gastos"]);
const MODELOS_NUESTROS = new Set(["cuentaPorPagarProveedor", "gasto"]);

/**
 * De qué cuelga una relación `pagos:`: "nuestro" (cuenta o gasto), "ajeno"
 * (otro modelo: Venta) o "sin ubicar".
 */
function padreDePagos(estructura, pos, visitadas = new Set()) {
  let i = pos;
  for (;;) {
    const llave = llaveQueEncierra(estructura, i);
    if (llave < 0) return "sin ubicar";
    const antes = estructura.slice(Math.max(0, llave - 200), llave).replace(/\s+$/, "");
    const clave = antes.match(/([A-Za-z_$][\w$]*)\s*:$/);
    if (clave) {
      if (CLAVES_DE_FORMA.has(clave[1])) { i = llave; continue; }
      return RELACIONES_NUESTRAS.has(clave[1]) ? "nuestro" : "ajeno";
    }
    const consulta = antes.match(/\.([A-Za-z_$][\w$]*)\.(?:findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|count|aggregate|groupBy|update|updateMany|create|upsert)\($/);
    if (consulta) return MODELOS_NUESTROS.has(consulta[1]) ? "nuestro" : "ajeno";
    const constante = antes.match(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:Object\.freeze\()?$/);
    if (constante) {
      const nombre = constante[1];
      if (visitadas.has(nombre)) return "sin ubicar";
      visitadas.add(nombre);
      const usos = [...estructura.matchAll(new RegExp(`(?:\\b(?:select|include)\\s*:\\s*|\\.\\.\\.)${nombre}\\b`, "g"))];
      const veredictos = usos.map((u) => padreDePagos(estructura, u.index, visitadas));
      if (veredictos.includes("nuestro")) return "nuestro";
      if (veredictos.length && veredictos.every((v) => v === "ajeno")) return "ajeno";
      // Una constante exportada que acá no se usa: por su nombre.
      if (/GASTO|CUENTA|SUELDO/.test(nombre)) return "nuestro";
      if (/VENTA/.test(nombre)) return "ajeno";
      return "sin ubicar";
    }
    return "sin ubicar";
  }
}

const FILTRA = /\banuladoEn\s*:\s*(?:null|\{)/;
const FILTRA_SQL = /"anuladoEn"\s+IS\s+(?:NOT\s+)?NULL/;

/**
 * Las lecturas de pagos de un archivo, cada una con si filtra los anulados.
 * @returns {Array<{forma:string, linea:number, renglon:string, filtra:boolean, padre?:string}>}
 */
export function lecturasDePagos(texto) {
  const codigo = sinComentarios(texto);
  const estructura = sinTextos(codigo);
  const lineaDe = (pos) => codigo.slice(0, pos).split("\n").length;
  const renglonDe = (pos) => codigo.split("\n")[lineaDe(pos) - 1].trim();
  const out = [];

  // 1. La consulta al modelo.
  for (const m of estructura.matchAll(/\b(pagoProveedor|pagoGasto)\.(findMany|findFirst|findUnique|findFirstOrThrow|findUniqueOrThrow|aggregate|groupBy|count)\(/g)) {
    const abre = m.index + m[0].length - 1;
    const arg = codigo.slice(abre, cierreDe(estructura, abre) + 1);
    out.push({ forma: `${m[1]}.${m[2]}`, linea: lineaDe(m.index), renglon: renglonDe(m.index), filtra: FILTRA.test(arg) });
  }

  // 2. La relación anidada, si cuelga de una cuenta o un gasto.
  for (const m of estructura.matchAll(/\bpagos\s*:\s*(true\b|\{)/g)) {
    const padre = padreDePagos(estructura, m.index);
    if (padre === "ajeno") continue;
    let filtra = false;
    if (m[1] === "{") {
      const abre = m.index + m[0].length - 1;
      filtra = FILTRA.test(codigo.slice(abre, cierreDe(estructura, abre) + 1));
    }
    out.push({ forma: "pagos:", padre, linea: lineaDe(m.index), renglon: renglonDe(m.index), filtra: padre === "nuestro" && filtra });
  }

  // 3. SQL crudo: la sentencia es el texto entre backticks que lo contiene.
  for (const m of codigo.matchAll(/\b(?:FROM|JOIN)\s+"(PagoGasto|PagoProveedor)"/g)) {
    const desde = codigo.lastIndexOf("`", m.index);
    const hasta = codigo.indexOf("`", m.index);
    out.push({ forma: `SQL ${m[1]}`, linea: lineaDe(m.index), renglon: renglonDe(m.index), filtra: FILTRA_SQL.test(codigo.slice(desde, hasta)) });
  }
  return out;
}

// ── LAS EXCEPCIONES ─────────────────────────────────────────────────────

const EXCEPCIONES = [
  {
    archivo: "lib/auditoria/interceptor.js",
    renglon: "base.pagoProveedor.findUnique({",
    motivo: "La Bitácora del ALTA de un pago lo lee por id para nombrarlo; un pago recién creado no está anulado.",
  },
  {
    archivo: "lib/caja/pagarDesdeElPosServer.js",
    renglon: "const previo = await tx.pagoProveedor.findFirst({",
    motivo: "Idempotencia: el reintento de 'Pagar' busca el pago que ya dejó por su clave. Uno anulado sigue siendo ESE intento y no se vuelve a crear.",
  },
  {
    archivo: "lib/finanzas/pagosProveedoresServer.js",
    renglon: "const previo = await tx.pagoProveedor.findUnique({",
    motivo: "Idempotencia del pago a proveedor: por su clave única, anulado o no.",
  },
  {
    archivo: "lib/finanzas/pagosProveedoresServer.js",
    renglon: "db.pagoProveedor.findUnique({",
    motivo: "Idempotencia (el P2002): el pago que ganó la carrera, por su clave única.",
  },
  {
    archivo: "lib/finanzas/gastosServer.js",
    renglon: "const previo = await tx.pagoGasto.findUnique({",
    motivo: "Idempotencia del pago de un gasto: por su clave única, anulado o no.",
  },
  {
    archivo: "lib/finanzas/gastosServer.js",
    renglon: "const pagoInicial = await db.pagoGasto.findUnique({",
    motivo: "Idempotencia del alta de un gasto: el pago inicial que ya dejó, por su clave.",
  },
  {
    archivo: "lib/finanzas/gastosServer.js",
    renglon: "db.pagoGasto.findUnique({",
    motivo: "Idempotencia (el P2002): el pago que ganó la carrera, por su clave única.",
  },
  {
    archivo: "lib/finanzas/movimientosDeCajaServer.js",
    renglon: "db.pagoProveedor.findMany({",
    motivo: "Clasifica movimientos de caja por vínculo: necesita TODOS los pagos para saber que el retiro es de un pago (y no un retiro manual); el de un anulado lo marca aparte como PAGO_ANULADO.",
  },
  {
    archivo: "lib/finanzas/movimientosDeCajaServer.js",
    renglon: "db.pagoGasto.findMany({",
    motivo: "Ídem, para los pagos de gastos.",
  },
  {
    archivo: "lib/finanzas/anulacionDePagosServer.js",
    renglon: "return db.pagoProveedor.findUnique({ where: { id }, select: SELECT_PAGO_PROVEEDOR_A_ANULAR });",
    motivo: "La anulación lee el pago por id justamente para poder decir 'ya está anulado'.",
  },
  {
    archivo: "lib/finanzas/anulacionDePagosServer.js",
    renglon: "return db.pagoGasto.findUnique({ where: { id }, select: { ...SELECT_PAGO_A_ANULAR, gastoId: true } });",
    motivo: "Ídem, para el pago de un gasto.",
  },
  {
    archivo: "lib/mcp/herramientasAnulacion.js",
    renglon: "const p = await ctx.db.pagoProveedor.findUnique({ where: { id: a.pago }",
    motivo: "anular_pago_proveedor identifica el pago por número; si está anulado, la ruta lo dice con palabras.",
  },
  {
    archivo: "app/api/finanzas/gastos/[gastoId]/route.js",
    renglon: "const todos = await prisma.pagoGasto.findMany({",
    motivo: "El detalle trae todos y los SEPARA: `pagos` (vigentes, los que suman) y `pagosAnulados` (aparte, para mostrarlos).",
  },
  {
    archivo: "app/api/finanzas/pagos-proveedores/[cuentaId]/route.js",
    renglon: "const todos = await prisma.pagoProveedor.findMany({",
    motivo: "Ídem, en el detalle de la cuenta por pagar.",
  },
  {
    archivo: "lib/mcp/reversionDePrueba.js",
    renglon: "db.pagoGasto.findUnique({ where: { id: Number(a.pago) }, select: { anuladoEn: true } })",
    motivo: "La reversión de una prueba pregunta si el pago de gasto YA está anulado, para no anularlo dos veces al reintentar: lee anuladoEn justamente para eso.",
  },
  {
    archivo: "lib/mcp/reversionDePrueba.js",
    renglon: "db.pagoProveedor.findUnique({ where: { id: Number(a.pago) }, select: { anuladoEn: true } })",
    motivo: "Ídem, para el pago a proveedor.",
  },
  {
    archivo: "lib/anomalias/detectoresFinanzas.js",
    renglon: "ctx.db.pagoProveedor.findMany({ where, select: SELECT_PAGO_PROVEEDOR,",
    motivo: "Pagos duplicados: un par donde uno se anuló es el MISMO incidente, resuelto (una corrección no es otra anomalía), y para saberlo hace falta ver el anulado. Los que suman (saldo, independencia) los descartan uno por uno; el saldo sale de estadoDeCuenta.",
  },
  {
    archivo: "lib/anomalias/detectoresFinanzas.js",
    renglon: "ctx.db.pagoGasto.findMany({ where, select: SELECT_PAGO_GASTO,",
    motivo: "Ídem, para los pagos de gastos.",
  },
];

const esExcepcion = (archivo, l) => EXCEPCIONES.find((e) => e.archivo === archivo && l.renglon.includes(e.renglon));

// Las `pagos:` que el analizador no puede ubicar subiendo por las llaves y que
// NO son pagos a proveedor ni de gasto: se nombran, con el porqué.
const AJENAS = [
  {
    archivo: "app/api/pos-ventas/venta/[id]/revisar/route.js",
    renglon: "pagos: { anteriores: venta.pagos.map(",
    motivo: "Un objeto de respuesta de la revisión de una VENTA, no una consulta.",
  },
  {
    archivo: "lib/pos-ventas/motorCorreccion.js",
    renglon: "pagos: { sumaPagos, cuadran: pagosCuadran },",
    motivo: "El resultado del motor de corrección de una VENTA, no una consulta.",
  },
  {
    archivo: "lib/reportes-ventas/resumenVentas.js",
    renglon: "if (medioNorm) return { pagos: { some: { medio: medioNorm } } };",
    motivo: "El pedazo de `where` de VENTAS por medio de cobro (VentaPago).",
  },
];
const esAjena = (archivo, l) => AJENAS.find((e) => e.archivo === archivo && l.renglon.includes(e.renglon));

// ── EL RECORRIDO ────────────────────────────────────────────────────────

function archivosDelRepo() {
  // Con lo no commiteado: un archivo nuevo sin commitear también lee pagos.
  return execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "app", "lib"], { encoding: "utf8" })
    .split("\n")
    .filter((p) => /\.(js|mjs|jsx)$/.test(p) && !/\.test\.mjs$/.test(p));
}

const leer = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

test("ninguna lectura de pagos deja de filtrar los anulados, salvo las de la lista con su motivo", () => {
  const archivos = archivosDelRepo();
  assert.ok(archivos.length > 500, "la enumeración vino vacía");
  const sinFiltro = [];
  const sinUbicar = [];
  let lecturas = 0;
  const usadas = new Set();
  for (const archivo of archivos) {
    for (const l of lecturasDePagos(leer(archivo))) {
      if (l.padre === "sin ubicar" && esAjena(archivo, l)) {
        usadas.add(esAjena(archivo, l));
        continue;
      }
      lecturas += 1;
      if (l.padre === "sin ubicar") sinUbicar.push(`${archivo}:${l.linea} ${l.renglon}`);
      if (l.filtra) continue;
      const exc = esExcepcion(archivo, l);
      if (exc) usadas.add(exc);
      else if (l.padre !== "sin ubicar") sinFiltro.push(`${archivo}:${l.linea} (${l.forma}) ${l.renglon}`);
    }
  }
  // Un piso, no un conteo: dice que el analizador encuentra lecturas. Eran 28
  // el 2026-12-06 (las dos de pagos anulados de `vinculosDeMovimientos` se
  // juntaron con las de pagos para no sumarle consultas a Tesorería).
  assert.ok(lecturas >= 25, `muy pocas lecturas de pagos (${lecturas}): el analizador no está mirando`);
  assert.deepEqual(sinUbicar, [], "relaciones `pagos:` que no se sabe de qué modelo cuelgan: ubicalas");
  assert.deepEqual(sinFiltro, [], "lecturas de pagos que no filtran `anuladoEn`: filtrá o agregala a EXCEPCIONES con su motivo");
  // Una excepción que ya no corresponde a ninguna lectura sin filtro se borra.
  assert.deepEqual([...EXCEPCIONES, ...AJENAS].filter((e) => !usadas.has(e)).map((e) => `${e.archivo} · ${e.renglon}`), []);
});

test("las lecturas que suman pagos para un saldo están entre las que filtran", () => {
  // Las piezas centrales, nombradas: si alguna se moviera, el candado de arriba
  // podría quedar verde sin mirarlas.
  const deben = [
    ["lib/finanzas/pagosProveedoresServer.js", "pagos:"],
    ["lib/finanzas/gastosServer.js", "pagos:"],
    ["lib/finanzas/gastosServer.js", "SQL PagoGasto"],
    ["lib/finanzas/sueldosServer.js", "pagos:"],
    ["lib/tesoreria/lecturaTesoreriaServer.js", "pagoProveedor.findMany"],
    ["lib/tesoreria/lecturaTesoreriaServer.js", "pagoGasto.findMany"],
    ["lib/compras-proveedor/compraPorCargar.js", "pagos:"],
    ["app/api/compras-proveedor/anular/[id]/route.js", "pagos:"],
  ];
  for (const [archivo, forma] of deben) {
    const ls = lecturasDePagos(leer(archivo)).filter((l) => l.forma === forma);
    assert.ok(ls.length > 0, `${archivo}: no se encontró la lectura ${forma}`);
    assert.ok(ls.every((l) => l.filtra), `${archivo}: ${forma} no filtra los anulados`);
  }
});

// ── LA CONTRAPRUEBA ─────────────────────────────────────────────────────
//
// Romper a propósito lo que el candado defiende: sacarle el filtro a lecturas
// reales y ver que el analizador las marca. Sin esto, un analizador que no
// encuentra nada daría el mismo verde.

test("contraprueba: sin el filtro, el analizador marca la lectura (las tres formas)", () => {
  const casos = [
    ["lib/finanzas/sueldosServer.js", "where: { anuladoEn: null },", "pagos:"],
    ["lib/finanzas/gastosServer.js", ` AND p."anuladoEn" IS NULL`, "SQL PagoGasto"],
    ["lib/tesoreria/lecturaTesoreriaServer.js", "anuladoEn: null, ", "pagoProveedor.findMany"],
    ["app/api/compras-proveedor/anular/[id]/route.js", "pagos: { where: { anuladoEn: null } }", "pagos:"],
  ];
  for (const [archivo, filtro, forma] of casos) {
    const real = leer(archivo);
    assert.ok(real.includes(filtro), `${archivo}: el filtro "${filtro}" ya no está como se esperaba`);
    const antes = lecturasDePagos(real).filter((l) => l.forma === forma);
    assert.ok(antes.length && antes.every((l) => l.filtra), `${archivo}: la lectura real no filtra`);
    const reemplazo = filtro.startsWith("pagos:") ? "pagos: true" : "";
    const roto = real.replace(filtro, reemplazo);
    const despues = lecturasDePagos(roto).filter((l) => l.forma === forma);
    assert.ok(despues.some((l) => !l.filtra), `${archivo}: sin "${filtro}" el analizador no lo ve`);
  }
});

test("contraprueba: `anuladoEn: true` en el select no es filtrar, y los pagos de una venta no cuentan", () => {
  const sinFiltro = `const c = await tx.cuentaPorPagarProveedor.findUnique({ where: { id }, select: { pagos: { select: { monto: true, anuladoEn: true } } } });`;
  igualA(lecturasDePagos(sinFiltro).map((l) => [l.forma, l.padre, l.filtra]), [["pagos:", "nuestro", false]]);
  const venta = `const v = await tx.venta.findUnique({ where: { id }, select: { pagos: { select: { medio: true, monto: true } } } });`;
  igualA(lecturasDePagos(venta), []);
  // La constante se ubica por dónde se usa.
  const constante = `const SELECT_X = { total: true, pagos: { select: { monto: true } } };\nawait db.gasto.findMany({ select: SELECT_X });`;
  igualA(lecturasDePagos(constante).map((l) => [l.padre, l.filtra]), [["nuestro", false]]);
  const constanteVenta = `const SELECT_Y = { pagos: { select: { monto: true } } };\nawait db.venta.findMany({ select: SELECT_Y });`;
  igualA(lecturasDePagos(constanteVenta), []);
  // Un comentario que nombra el filtro no filtra.
  const enComentario = `await db.pagoGasto.findMany({\n  // where: { anuladoEn: null }\n  select: { monto: true } });`;
  igualA(lecturasDePagos(enComentario).map((l) => l.filtra), [false]);
  // Y una de origen desconocido no pasa en silencio.
  const suelta = `export const RARO = { pagos: { select: { monto: true } } };`;
  igualA(lecturasDePagos(suelta).map((l) => l.padre), ["sin ubicar"]);
});

function igualA(obtenido, esperado) {
  assert.deepEqual(obtenido, esperado);
}
