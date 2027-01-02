// CANDADO: EL SLOT DE ACCIÓN DE PÁGINA.
//
//   node --import ./scripts/alias-loader.mjs --test lib/layout/accionDePagina.test.mjs
//
// Dos mitades. Abajo, las decisiones del registro ejercidas como funciones
// puras: qué queda registrado y, sobre todo, qué pasa cuando la limpieza de una
// pantalla llega después de que la siguiente ya registró la suya.
//
// Arriba, lo que ninguna función pura puede afirmar: que el shell lo consuma
// sin conocer ninguna ruta, y que las pantallas que no usan el slot sigan
// dibujando exactamente lo que dibujaban antes.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execSync } from "node:child_process";

import { limpiarAccion, registrarAccion } from "@/lib/layout/accionDePagina.js";

/**
 * Qué pantallas usan `nombre` DE VERDAD.
 *
 * El `git grep` recorre el repo entero —un `readdirSync` miraría un solo nivel—
 * pero encuentra también las menciones en prosa, y esta tanda ya se comió una:
 * `FormularioMedio.jsx` nombra `useTituloDePagina` en un comentario que explica
 * dónde se fue el título, y aparecía en la lista como si lo llamara. Es la
 * cuarta vez del mismo patrón en el proyecto, y el arreglo es el de siempre:
 * sacar los comentarios antes de mirar.
 */
/**
 * ── `--untracked` NO ES OPCIONAL, Y COSTÓ UN DESPLIEGUE ───────────────────
 *
 * `git grep` a secas mira solo lo TRACKEADO. Un consumidor nuevo, escrito y
 * todavía sin commitear, es invisible para este censo — así que la suite corre
 * entera, los dos censos dan verde, y se empuja.
 *
 * Pasó el 2026-09-14: `app/modulos/transferencias/local/[localId]/page.jsx`
 * registra acción Y título, la suite se corrió con el archivo sin commitear, y
 * los dos censos pasaron. Se pusieron rojos recién en la tanda siguiente,
 * cuando el archivo ya estaba trackeado — o sea DESPUÉS de desplegar.
 *
 * Es la misma familia que la nota de `git ls-files` en CLAUDE.md, sobre otro
 * comando: lo que enumera decide lo que el candado puede ver.
 *
 * `--untracked` respeta `.gitignore`, así que no arrastra `node_modules` ni
 * `.next`.
 */
function consumidoresDe(nombre) {
  return execSync(
    `git grep --untracked -l "${nombre}" -- "app/**/*.jsx" "components/**/*.jsx" || true`,
    {
      encoding: "utf8",
    }
  )
    .split("\n")
    .filter(Boolean)
    .filter((f) => f !== "app/context/AccionDePaginaContext.jsx")
    .filter((f) => sinComentarios(f).includes(nombre))
    .sort();
}

/** Un archivo sin comentarios: acá se mira lo que el código HACE. */
function sinComentarios(ruta) {
  return readFileSync(ruta, "utf8")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
}

// ══════════════════════════════════════════════════════════════════════════
// EL REGISTRO
// ══════════════════════════════════════════════════════════════════════════

test("registrar deja la acción de la pantalla que la registró", () => {
  const nodo = { es: "un nodo" };
  assert.equal(registrarAccion(null, nodo), nodo);
});

test("registrar sin nodo deja el slot vacío, no `undefined`", () => {
  // El shell pregunta por verdadero o falso; un `undefined` dando vueltas
  // funcionaría igual hoy y sería una diferencia esperando a que alguien la
  // compare con `null`.
  assert.equal(registrarAccion({ viejo: true }, null), null);
  assert.equal(registrarAccion({ viejo: true }, undefined), null);
});

test("AL SALIR DE LA PANTALLA, LA ACCIÓN DESAPARECE", () => {
  const nodo = { es: "el botón de Cobros" };
  assert.equal(limpiarAccion(nodo, nodo), null);
});

test("NO QUEDA UNA ACCIÓN VIEJA: la limpieza tardía no pisa a la pantalla nueva", () => {
  // Es lo único no obvio del mecanismo. Al navegar de una pantalla con acción a
  // otra con acción, la limpieza de la primera puede correr DESPUÉS del
  // registro de la segunda. Borrar a ciegas dejaría a la pantalla nueva sin su
  // botón, sin que nada avise.
  const vieja = { de: "Cobros" };
  const nueva = { de: "otra pantalla" };
  assert.equal(limpiarAccion(nueva, vieja), nueva);
});

test("la limpieza de una pantalla sin acción no rompe nada", () => {
  const otra = { de: "otra pantalla" };
  assert.equal(limpiarAccion(otra, null), otra);
  assert.equal(limpiarAccion(null, null), null);
});

// ══════════════════════════════════════════════════════════════════════════
// EL SHELL NO CONOCE NINGUNA PANTALLA
// ══════════════════════════════════════════════════════════════════════════

const LAYOUT_BASE = "components/LayoutBase.jsx";

test("LayoutBase no tiene ninguna excepción por ruta", () => {
  // Es la razón de existir de todo esto. Un `pathname === "/…/cobros"` acá
  // adentro sería exactamente la excepción que el mecanismo vino a evitar, y
  // además la que se sacó en el hotfix del header de Configuración POS.
  const layout = sinComentarios(LAYOUT_BASE);
  assert.doesNotMatch(layout, /cobros|configuracion\/pos-ventas/i);
  assert.doesNotMatch(
    layout,
    /pathname\s*===/,
    "una comparación de ruta en el shell: la acción se decide por el slot, no por la URL"
  );
});

test("el shell lee el slot y no importa ningún componente de pantalla", () => {
  const layout = sinComentarios(LAYOUT_BASE);
  assert.match(layout, /useAccionDelShell/);
  assert.doesNotMatch(
    layout,
    /SunmiBackButton/,
    "el shell dibuja lo que le registren, no un botón elegido por él"
  );
});

test("TÍTULO Y ACCIÓN COMPARTEN LA MISMA FILA", () => {
  const layout = sinComentarios(LAYOUT_BASE);
  const fila = layout.match(
    /accionDePagina \? \([\s\S]*?\) : \(\s*tituloMobile\s*\)/
  );
  assert.ok(fila, "no se encontró la rama con acción de la fila del título");
  assert.match(fila[0], /flex items-center justify-between/);
  assert.match(fila[0], /\{tituloMobile\}/);
  assert.match(fila[0], /\{accionDePagina\}/);
});

test("UNA PÁGINA SIN ACCIÓN SIGUE MOSTRANDO SOLO EL TÍTULO", () => {
  // La rama sin acción tiene que ser el texto suelto adentro del mismo div de
  // siempre. Si alguien la envuelve en un flex "para que quede parejo", las
  // pantallas que no usan el slot dejan de ser idénticas al píxel.
  const layout = sinComentarios(LAYOUT_BASE);
  // La cadena se actualizó el 2026-09-19, cuando el título pasó de
  // `text-xl font-semibold` —17,5 px y peso 600 con `1rem = 14px`— a
  // `text-xl2 font-bold`, que son los 22 px del diseño. Lo que este candado
  // defiende NO es la tipografía: es que la rama sin acción siga siendo el
  // texto suelto adentro del MISMO div, sin envolverlo en un flex.
  assert.match(
    layout,
    /<div className="md:hidden px-4 py-3 text-xl2 font-bold">/,
    "cambió el contenedor del título mobile"
  );
  assert.match(layout, /\) : \(\s*tituloMobile\s*\)/);
});

test("DESKTOP NO SE ROMPE: la fila del título sigue siendo solo de mobile", () => {
  // En escritorio el título vive en el <h1> del Header, dentro de la barra
  // superior. Si esta fila dejara de ser `md:hidden`, aparecería un segundo
  // título en escritorio.
  const layout = sinComentarios(LAYOUT_BASE);
  assert.match(layout, /md:hidden px-4 py-3/);
  assert.doesNotMatch(
    layout,
    /accionDePagina[\s\S]{0,400}?hidden md:/,
    "el shell no dibuja la acción en escritorio: ahí la coloca la pantalla"
  );
});

test("el shell no trae colores ni medidas propias para la acción", () => {
  const layout = sinComentarios(LAYOUT_BASE);
  const fila = layout.match(/accionDePagina \? \([\s\S]*?\) : \(/)[0];
  assert.doesNotMatch(fila, /#[0-9a-fA-F]{3,8}\b/, "un color literal en la fila del título");
  assert.doesNotMatch(fila, /\[[0-9.]+px\]/, "una medida arbitraria en la fila del título");
});

// ══════════════════════════════════════════════════════════════════════════
// EL PROVEEDOR ESTÁ MONTADO DONDE TIENE QUE ESTAR
// ══════════════════════════════════════════════════════════════════════════

test("el proveedor envuelve al shell Y a las pantallas", () => {
  // Si envolviera solo a una de las dos partes no habría slot: o el shell no ve
  // lo que la pantalla registra, o la pantalla no encuentra dónde registrar.
  const layout = sinComentarios("app/modulos/layout.jsx");
  assert.match(layout, /<AccionDePaginaProvider>\s*<LayoutBase>\{children\}<\/LayoutBase>/);
});

test("el hook memoriza el nodo: sin eso el registro entra en un lazo", () => {
  // Un elemento JSX escrito en línea es un objeto nuevo por render. Registrarlo
  // sin memorizar dispara el efecto en cada render, el efecto cambia el estado
  // del proveedor, y eso vuelve a renderizar la pantalla. La fábrica con
  // dependencias es lo que corta ese ciclo.
  const ctx = sinComentarios("app/context/AccionDePaginaContext.jsx");
  assert.match(ctx, /const nodo = useMemo\(fabrica, deps\)/);
  assert.match(ctx, /useEfectoAntesDePintar\(\(\) => registrar\(nodo\), \[registrar, nodo\]\)/);
  assert.match(
    ctx,
    /typeof window === "undefined" \? useEffect : useLayoutEffect/,
    "registrar antes de pintar es lo que evita que la fila aparezca sin la acción por un cuadro"
  );
});

// ══════════════════════════════════════════════════════════════════════════
// NADIE MÁS QUEDÓ ENGANCHADO SIN QUERER
// ══════════════════════════════════════════════════════════════════════════

test("solo la rama de Cobros consume el slot de acción", () => {
  // El resto del ERP tiene que quedar sin cambios visibles. Si mañana otra
  // pantalla lo usa, este candado se pone rojo y se actualiza a propósito. Ese
  // es el punto: que agregar un consumidor sea una decisión y no algo que pasa
  // sin que nadie lo vea.
  //
  // Se puso rojo al agregar las dos pantallas de formulario, que es para lo que
  // está. Y se volvió a poner rojo al agregar las dos de MODALIDADES, que es la
  // segunda vez que hace su trabajo.
  //
  // Las cinco son la misma rama —la lista de Cobros, sus dos formularios de
  // medio, y los dos de modalidad, que cuelgan de un medio— y en las cinco el
  // botón vuelve a la pantalla de la que se vino: los de modalidad al MEDIO, no
  // a la lista, porque es de ahí de donde se entra.
  // ── Y SE PUSO ROJO POR TERCERA VEZ, CON LA PRIMERA PANTALLA DE OTRA RAMA ──
  //
  // El 2026-09-09 entró el detalle de una transferencia, que NO es de Cobros.
  // Es exactamente para lo que este candado está: el mecanismo siempre fue
  // genérico —`LayoutBase` no sabe qué pantalla registró— y lo único que lo
  // mantenía acotado era esta lista. Sumarla es la decisión, y queda escrita.
  //
  // Por qué esa pantalla lo necesita: en el teléfono tenía DOS encabezados, la
  // fila del shell y otra franja adentro con su propio "Volver". El slot es lo
  // que permite que el botón viva a la altura del título del shell sin
  // duplicarlo. De 768 px para arriba el slot no dibuja nada, así que el
  // escritorio conserva su franja y su botón de siempre.
  //
  // ── CUARTA VEZ, 2026-09-13: LAS DOS PANTALLAS DEL TABLERO MÓVIL ─────────
  //
  // La lista de trabajo de transferencias y la de corte de semana. El motivo es
  // el MISMO que el del detalle de transferencia, y esta vez el defecto se vio
  // en una captura: la pantalla traía su propia barra con el título al lado del
  // botón, así que en un teléfono de 390 px decía "Transferencias" dos veces
  // seguidas y gastaba un renglón entero en repetirlo. Registrar la acción
  // devuelve ese renglón: el botón se dibuja a la altura del título del shell.
  //
  // Y APARECE EL PRIMER CONSUMIDOR QUE NO ES UNA PANTALLA. `TableroMovil` es un
  // componente, no un `page.jsx`, porque la pantalla de transferencias dibuja
  // dos cosas según el ancho —la lista de trabajo abajo de 1024 px y el reporte
  // de siempre arriba— y la que registra el botón "Reporte" es la primera. Que
  // el registro viva en el componente y no en la página es lo correcto acá: el
  // botón es suyo y solo existe mientras él se dibuja.
  //
  // El nombre del test ya no dice la verdad y se deja igual a propósito:
  // renombrarlo perdería el rastro de las cuatro veces que se puso rojo. Lo que
  // afirma es la lista, no el título.
  //
  // ── QUINTA VEZ, 2026-09-14: LA PANTALLA DE ADENTRO DE UN LOCAL ──────────
  //
  // Registra el botón "Volver", por el mismo motivo que las otras dos del
  // tablero: sin el slot, la pantalla tendría que dibujar su propia franja con
  // un botón debajo de la fila del shell, y en un teléfono eso es un renglón
  // gastado en repetir lo que ya está arriba.
  //
  // ── Y ESTA VEZ SE PUSO ROJO TARDE, QUE ES LO QUE HAY QUE MIRAR ──────────
  //
  // La pantalla entró en la tanda ANTERIOR y este censo dio verde entonces,
  // porque la suite se corrió con el archivo todavía sin commitear y `git grep`
  // sin `--untracked` no lo veía. O sea que el candado no falló: no pudo mirar.
  // Se puso rojo recién acá, con el archivo ya trackeado y la tanda ya
  // desplegada. El arreglo de la enumeración está arriba, en `consumidoresDe`.
  //
  // ── SEXTA VEZ, 2026-09-15: CREAR OFERTA ────────────────────────────────
  //
  // Registra el botón "Volver", por el mismo motivo que las de transferencias:
  // sin el slot la pantalla tendría que dibujar su propia franja con un botón
  // debajo de la fila del shell, y en un teléfono eso es un renglón gastado en
  // repetir lo que ya está arriba.
  //
  // Y ESTA VEZ EL CENSO SE PUSO ROJO EN EL ACTO, con el archivo todavía sin
  // commitear. Es la primera tanda después del arreglo de `--untracked`, así que
  // es también su contraprueba en vivo: antes habría dado verde y se habría
  // puesto rojo después de desplegar.
  // ── SÉPTIMA VEZ, 2026-09-17: LAS SEIS PANTALLAS DE LISTAS DE PROVEEDOR ──
  //
  // Entran las seis de una, y es el caso más claro que tuvo este censo: el
  // módulo tenía SU PROPIA pieza de volver —`VolverDelModulo`— dibujada como
  // primer hijo del contenido. Dos cosas mal, y la segunda la encontró Emanuel
  // usando el teléfono:
  //
  //   1. Era una copia de `SunmiBackButton`, que es la pieza del kit y la usan
  //      32 pantallas. Dos piezas para lo mismo se separan, y ya se habían
  //      separado: la del módulo medía distinto.
  //
  //   2. Estaba adentro de `<main>`, que es el que scrollea. En el resultado,
  //      que es largo, el volver se iba de pantalla apenas se bajaba. La fila
  //      del shell vive AFUERA de ese scroll — por eso el slot lo arregla.
  //
  // `VolverDelModulo` se borró. Lo que el módulo necesitaba y el kit no tenía
  // —nombrar el destino, "‹ Resultado" en vez de "‹ Volver"— se le agregó al
  // kit, con "Volver" de default para que las 32 queden idénticas.
  assert.deepEqual(consumidoresDe("useAccionDePagina"), [
    // ── SÉPTIMA VEZ, 2026-09-19: ELEGIR PROVEEDOR DE UN PEDIDO NUEVO ──────
    //
    // El primer paso de Compras → Nuevo pedido. Mismo motivo que las de
    // transferencias y la del tablero, y con el mismo síntoma medido: en el
    // teléfono la pantalla decía "Nuevo pedido" DOS veces —la fila del shell y
    // otra adentro del contenido, con su propio "Volver" al lado—. Registrar la
    // acción devuelve ese renglón y deja el botón a la altura del título.
    //
    // Y acá el botón adentro del contenido molestaba más que en las otras: la
    // lista de proveedores ocupa la pantalla entera, así que "Volver" se iba
    // arriba apenas se bajaba a buscar uno.
    //
    // La fábrica devuelve `null` cuando YA hay proveedor: la pantalla sigue
    // siendo la misma ruta, y con proveedor elegido el encabezado del catálogo
    // vuelve a dibujar su propio botón.
    // ── NOVENA VEZ, 2026-09-20: EL DETALLE, RECIBIENDO UN PEDIDO ─────────
    //
    // La pantalla decía "Compras" arriba y abajo "PEDIDO #237" en una cinta
    // naranja del tamaño de un botón que no es un botón: dos encabezados, y el
    // segundo gritando. Registrar el Volver en el slot deja UNO.
    //
    // Desde el 2027-01-02 lo registran todos los estados que esta ruta dibuja:
    // ya recibido, y también CONFIRMADO y ANULADO, que ganaron su pantalla.
    // La fábrica devuelve `null` solo mientras no se sabe qué pedido es.
    "app/modulos/compras-proveedor/[id]/page.jsx",
    "app/modulos/compras-proveedor/nueva/page.jsx",
    // ── 2026-11-26: PEDIDOS PENDIENTES ────────────────────────────────────
    //
    // Es el molde de Recibir mercadería, y el Volver va donde va el de allá:
    // en el celular lo dibuja el shell y en la computadora, la fila de arriba.
    "app/modulos/compras-proveedor/pendientes/page.jsx",
    // ── 2026-10-15: COMPRAS POR CARGAR ────────────────────────────────────
    //
    // Pantalla nueva, que se entra desde el panel de Compras y vuelve ahí. Su
    // Volver va en el slot por el mismo motivo que el listado de recibir, que
    // es su vecina: la lista puede ser larga y adentro del contenido el botón
    // se iría de pantalla al bajar.
    "app/modulos/compras-proveedor/por-cargar/page.jsx",
    // ── OCTAVA VEZ, 2026-09-20: EL LISTADO DE RECIBIR MERCADERÍA ──────────
    //
    // No tenía Volver de ninguna clase: se salía con el del navegador. Lo que
    // sí tenía era un SEGUNDO título "RECIBIR MERCADERÍA" adentro del
    // contenido, en naranja y del tamaño de un botón sin serlo, que es el
    // mismo síntoma de las anteriores. El rediseño lo sacó y registró el
    // Volver donde va, así que la pantalla entra a esta lista a propósito.
    "app/modulos/compras-proveedor/recepcion/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/modalidades/[modalidadId]/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/modalidades/nueva/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/nuevo/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/page.jsx",
    // ── 2026-09-25: LA SEMANA OPERATIVA SE MUDA A CONFIGURACIÓN ───────────
    //
    // Reemplaza a `transferencias/corte-de-semana`, que hoy solo redirige y ya no
    // dibuja nada. Mismo motivo que aquélla: en el teléfono el "Volver" tiene que
    // vivir a la altura del título del shell, y el título es de la pantalla
    // —"Semana operativa"— y no de la ruta.
    "app/modulos/configuracion/semana-operativa/page.jsx",
    // ── DÉCIMA VEZ, 2026-09-23: LAS DOS PANTALLAS DE ADENTRO DE FINANZAS ──
    //
    // La cuenta de un local y el detalle de un turno. Mismo motivo que sus
    // gemelas de transferencias, y el módulo nace con el slot en vez de
    // agregarlo después: sin él las dos tendrían que dibujar su propia franja
    // con un "Volver" debajo de la fila del shell, y en un teléfono eso es un
    // renglón gastado en repetir lo que ya está arriba.
    //
    // LA PUERTA —`app/modulos/finanzas/page.jsx`— NO ESTÁ, y esa asimetría es a
    // propósito: es un destino del menú, no una pantalla interna, así que no
    // hay a dónde volver. Es lo mismo que pasa con la lista de trabajo de
    // transferencias.
    //
    // ── 2026-09-29: LAS DOS DE GASTOS ───────────────────────────────────────
    //
    // La lista y un gasto, con el mismo motivo que las de Pagos a proveedores
    // de abajo: se entra desde Finanzas y se vuelve ahí —la lista— o a la lista
    // en su pestaña, período y categoría —el gasto—.
    "app/modulos/finanzas/gastos/[gastoId]/page.jsx",
    "app/modulos/finanzas/gastos/page.jsx",
    "app/modulos/finanzas/local/[localId]/page.jsx",
    // (La ficha del turno de Finanzas, `local/[localId]/turno/[turnoId]`, se
    // borró el 2026-11-01: el turno se mira en /modulos/turnos-y-cierres.)
    // ── 2026-10-01: LAS DOS DE PAGO A DEPÓSITO ───────────────────────────
    //
    // La entrada y la cuenta de un local, con el mismo motivo que las de Pagos
    // a proveedores de abajo: son pantallas INTERNAS de Finanzas, se entra por
    // la puerta del módulo, y el "Volver" tiene que vivir a la altura del
    // título del shell y no en una franja adentro del `<main>`, que se iría de
    // pantalla al bajar el listado. La entrada vuelve a Finanzas; la cuenta de
    // un local, a la entrada.
    "app/modulos/finanzas/pago-a-deposito/local/[localId]/page.jsx",
    "app/modulos/finanzas/pago-a-deposito/page.jsx",
    // ── 2026-09-23: LAS DOS DE PAGOS A PROVEEDORES ────────────────────────
    //
    // La lista y una cuenta. Son pantallas INTERNAS de Finanzas —no hay un
    // ítem de menú propio, se entra desde la puerta del módulo—, así que
    // tienen a dónde volver: la lista a Finanzas, la cuenta a la lista en su
    // solapa. Mismo motivo que la cuenta de un local.
    "app/modulos/finanzas/pagos-proveedores/[cuentaId]/page.jsx",
    "app/modulos/finanzas/pagos-proveedores/page.jsx",
    // ── STOCK DIARIO, EN FINANZAS DESDE EL 2026-09-30 ─────────────────────
    //
    // Vivía en el grupo Stock, con un Volver a su puerta; se mudó a Finanzas y
    // ahora vuelve a la de Finanzas, como Gastos. Va en el slot por lo de
    // siempre: la lista de productos es larga y un Volver adentro del `<main>`
    // se iría de pantalla al bajar. La ruta vieja solo redirige y no registra.
    "app/modulos/finanzas/stock-diario/page.jsx",
    // ── 2026-10-19: SUELDOS ──────────────────────────────────────────────
    //
    // Al lado de Gastos y con su mismo motivo: vuelve a Finanzas, y la lista
    // de empleados con el historial puede ser larga, así que un Volver adentro
    // del `<main>` se iría de pantalla al bajar.
    "app/modulos/finanzas/sueldos/page.jsx",
    // ── 2026-10-04: LAS DOS DE TESORERÍA ─────────────────────────────────
    //
    // La entrada y el resumen de un local, con el mismo motivo que Pago a
    // depósito: pantallas internas de Finanzas con un resumen largo, donde un
    // Volver adentro del `<main>` se iría de pantalla al bajar. La entrada
    // vuelve a Finanzas; el resumen de un local, a la entrada. Quien entra con
    // un solo local ve su resumen EN la entrada, sin redirigir, así que ese
    // Volver no hace un lazo.
    "app/modulos/finanzas/tesoreria/local/[localId]/page.jsx",
    "app/modulos/finanzas/tesoreria/page.jsx",
    "app/modulos/ofertas/nueva/page.jsx",
    // ── 2026-10-22: PEDIDOS AL DEPÓSITO ─────────────────────────────────
    //
    // El rediseño aprobado sacó la cinta y el "← Volver" escritos en el
    // contenido. El Volver va acá, y en "Ver mi pedido" dice "Volver al
    // catálogo" y vuelve a la lista; en el resto, a donde se venía. La lista
    // del catálogo es larga y un Volver adentro del `<main>` se iría al bajar.
    // 2026-10-22: el DETALLE de un pedido anterior. Su Volver vuelve a donde
    // se vino —la entrada de Pedidos o el historial—, y la lista de productos
    // es larga en el teléfono: adentro del `<main>` se iría al bajar.
    "app/modulos/pedidos/historial/[id]/page.jsx",
    "app/modulos/pedidos/page.jsx",
    "app/modulos/proveedores/listas/[id]/actualizan/page.jsx",
    // ── 2026-10-23: SALEN "ELEGIR EL RENGLÓN", "NO CAMBIAN" Y "REVISAR" ────
    //
    // La revisión de una lista es una sola pantalla que arranca de tus
    // productos (diseño de Emanuel). Elegir el renglón y revisar el precio son
    // hojas inferiores de esa pantalla, y las tres rutas quedaron como
    // redirecciones del servidor: no dibujan nada, así que no registran volver.
    "app/modulos/proveedores/listas/[id]/page.jsx",
    // 2026-11-04: el paquete 3, "Sin producto en tu catálogo". Una tarjeta por
    // renglón de la lista sin producto, que pueden ser cientos: el «← Listas»
    // adentro del `<main>` se iría al bajar, igual que en los otros paquetes.
    "app/modulos/proveedores/listas/[id]/sin-producto/page.jsx",
    "app/modulos/proveedores/listas/nueva/page.jsx",
    "app/modulos/proveedores/listas/page.jsx",
    // ── SÉPTIMA VEZ, 2026-09-21: LA EXPLICACIÓN DEL PAPEL ────────────────
    //
    // Se entra desde la lista de recetas y TAMBIÉN desde la recepción, cuando
    // llega una factura de un proveedor que todavía no tiene explicación. Por
    // eso el destino del Volver no es fijo: sale de `volverA`, y vuelve a la
    // pantalla de la que se vino. Es la primera de esta lista cuyo Volver
    // depende de la dirección, y por eso entra a propósito: un Volver que
    // siempre fuera a la lista de recetas dejaría varado a quien estaba
    // recibiendo un pedido.
    "app/modulos/proveedores/recetas/[proveedorId]/page.jsx",
    // 2026-12-03: "VER VENTA" de Reportes de ventas, en el celular (Figma
    // uKqV9nKnR7pfzNfi6wTWbx, 201:462). Tenía "← Volver a ventas" escrito
    // adentro del contenido, y el detalle es largo en el teléfono —acciones,
    // productos, la cuenta—: se iba al bajar. Vuelve igual que antes (la venta
    // marcada, el mismo lugar del listado). Registra SOLO debajo de md: en la
    // computadora el slot queda vacío y sigue el botón de siempre.
    "app/modulos/reportes-ventas/[ventaId]/page.jsx",
    "app/modulos/transferencias/[id]/page.jsx",
    "app/modulos/transferencias/local/[localId]/page.jsx",
    // ── 2026-10-12: EL DETALLE DE UNA CAJA Y SU Z, EN TURNOS Y CIERRES ────
    //
    // Se entra desde la lista del módulo y desde el detalle, y se vuelve ahí con
    // el período y la pestaña en la dirección. Las dos son largas en el
    // teléfono —arqueos, salidas, el comprobante—, y un Volver adentro del
    // `<main>` se iría de pantalla al bajar. La lista no registra: tiene
    // entrada propia en el menú.
    "app/modulos/turnos-y-cierres/cajas/[id]/movimientos/page.jsx",
    "app/modulos/turnos-y-cierres/cajas/[id]/page.jsx",
    // 2026-10-19: las VENTAS de una caja. Mismo caso que sus hermanas: se
    // entra desde la tarjeta del trabajador, vuelve a la caja con el período en
    // la dirección, y una caja de un turno largo tiene cien tickets o más.
    "app/modulos/turnos-y-cierres/cajas/[id]/ventas/page.jsx",
    "app/modulos/turnos-y-cierres/cajas/[id]/z/page.jsx",
    // 2026-10-21: las DIFERENCIAS del Control de stock. La pantalla decía
    // "Control de stock" en el shell y abajo "Diferencias del control" con su
    // propia flecha: dos títulos. Ahora lleva la tarjeta de cabecera del
    // control y su Volver va acá, como en recibir una transferencia. Solo la
    // vista de diferencias registra: el resto de la pantalla no tiene Volver.
    // 2026-10-22: el HISTORIAL de pedidos en el celular. Vuelve a la entrada
    // de Pedidos, y es una lista larga en el teléfono: un Volver adentro del
    // `<main>` se iría al bajar. Lo registra el componente del celular, no la
    // página: en la computadora sigue la pantalla de siempre.
    "components/pedidos/HistorialCelular.jsx",
    // 2026-10-22: "Pedidos de locales", la entrada del DEPÓSITO en el celular.
    // Tenía su "← Volver" escrito a mano adentro del contenido, que se iba al
    // bajar; ahora va en el slot. Lo registra el componente del celular: en la
    // computadora sigue la pantalla de siempre, con su Volver de siempre.
    "components/pos-transferencias/EntradaDepositoCelular.jsx",
    // Y PREPARAR un pedido de local, el mismo día: el Volver vuelve a la
    // entrada, y la lista de renglones es larga en el teléfono.
    "components/pos-transferencias/PrepararPedidoCelular.jsx",
    // 2026-10-28: y su versión de COMPUTADORA, desde 768 px. Registra el mismo
    // Volver; el shell no lo dibuja ahí, así que la pantalla usa el nodo que
    // le devuelve el hook al principio de su barra fija.
    "components/pos-transferencias/PrepararPedidoEscritorio.jsx",
    // ── 2026-12-04: EL CHIP "En espera · N" DEL POS VENTAS ────────────────
    //
    // No es un Volver: es el primer consumidor que pone un AVISO a la derecha
    // del título. En el teléfono el chip vivía en la barra de la caja, que es
    // una sola fila con botones que no se encogen y miden más que la pantalla:
    // el grupo de la izquierda —el local y el chip— quedaba en ancho cero,
    // tapado. La fila del título está siempre a la vista. La fábrica devuelve
    // `null` sin ventas en espera, y en la computadora el chip sigue en la
    // barra, como estaba (`hidden md:inline-flex`).
    "components/pos-ventas/HojaVentasEnEspera.jsx",
    "components/stock_locales/control/PantallaControlStock.jsx",
    "components/transferencias/TableroMovil.jsx",
  ]);
});

test("y QUIÉN REGISTRA UN TÍTULO tampoco crece sin que se note", () => {
  // El título del shell salía siempre de la ruta, así que una pantalla que lo
  // pisa es una excepción y tiene que ser visible. Son las dos de formulario:
  // la lista de Cobros NO registra título —el suyo sale del override— y esa
  // asimetría es a propósito.
  //
  // `FormularioMedio` NO tiene que estar: lo nombra en un comentario, no lo
  // llama. El título es de la PANTALLA, que sabe cuál es; la pieza compartida no
  // podría saberlo sin recibirlo, y recibirlo sería volver al `subtitulo` que
  // esta tanda sacó.
  //
  // Las de modalidad registran el suyo por el mismo motivo que las de medio: la
  // ruta resolvería "Cobros", que nombra la sección de la que se vino y no dónde
  // se está parado. La de editar pone el NOMBRE de la modalidad, que es el dato
  // que la pantalla acaba de leer.
  // El corte de semana entra por el mismo motivo que las de medio, y con el caso
  // más nítido de todos: su ruta cuelga de `/modulos/transferencias`, así que
  // por ruta el shell titularía "Transferencias" —el módulo del que se vino— y
  // no "Corte de semana", que es dónde estás parado. Sin esto la barra de
  // arriba diría mal en qué pantalla está el que la mira.
  //
  // La lista de trabajo NO registra título y esa asimetría es a propósito: ésa
  // SÍ se llama como su ruta, y registrar el mismo texto que la ruta ya
  // resuelve sería una excepción que no compra nada.
  //
  // La pantalla de adentro de un local es el caso CONTRARIO y por eso entra: su
  // ruta es `/modulos/transferencias/local/<id>`, así que por ruta el shell
  // titularía "Transferencias" —el módulo del que se vino— o el id, que no le
  // dice nada a nadie. Lo que tiene que decir es el NOMBRE del local, y ése no
  // está en la ruta: lo trae el dato, después de cargar.
  //
  // Entró en la tanda anterior y este censo no la vio por lo mismo que el de
  // arriba: la suite corrió con el archivo sin commitear. Ver `consumidoresDe`.
  // EL PEDIDO A PROVEEDOR ENTRÓ EL 2026-09-19 Y SALIÓ EL MISMO DÍA, a propósito
  // y no por descuido. Registraba "Pedido Arcor" porque el nombre del proveedor
  // no está en la ruta. Después esa pantalla ganó una tarjeta de contexto que
  // abre con "Pedido Arcor" y su chip de estado, copiada de la recepción de
  // transferencias, y el nombre pasó a estar dos veces a sesenta píxeles de
  // distancia. Se resolvió como lo resuelve transferencias: el shell dice el
  // MÓDULO —"Nuevo pedido", que sale de la ruta— y la tarjeta dice la
  // INSTANCIA. Si alguna vez vuelve a registrar título, vuelve a esta lista.
  // ── Y VUELVE A CRECER CON EL DETALLE DEL PEDIDO ────────────────────────
  //
  // El 2026-09-20 la pantalla de recibir un pedido registra "Recibir pedido".
  // Por ruta el shell titularía "Compras", que es el módulo y no lo que se está
  // haciendo, y el nombre de la acción no está en la URL. Confirmado y anulado
  // registran "Pedido #64" en el celular (2027-01-02); el ya recibido devuelve
  // `null` ahí y el título sale de la ruta.
  assert.deepEqual(consumidoresDe("useTituloDePagina"), [
    "app/modulos/compras-proveedor/[id]/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/modalidades/[modalidadId]/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/modalidades/nueva/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/[clave]/page.jsx",
    "app/modulos/configuracion/pos-ventas/cobros/nuevo/page.jsx",
    // La semana operativa registra "Semana operativa": por ruta el shell diría
    // "Configuración", que es de dónde se vino. Reemplaza a la pantalla vieja de
    // corte de Transferencias, que hoy solo redirige.
    "app/modulos/configuracion/semana-operativa/page.jsx",
    // ── LAS DOS DE FINANZAS, 2026-09-23 ──────────────────────────────────
    //
    // La cuenta de un local registra el NOMBRE DEL LOCAL y el detalle de turno
    // registra "Turno <quien>". Los dos son el caso para el que se hizo este
    // slot: un título que ES un dato y que ninguna tabla de rutas puede
    // contener. Por ruta el shell diría "Finanzas" —el módulo del que se vino—
    // o un id, que no le dice nada a nadie.
    //
    // La PUERTA del módulo no registra, y es la misma asimetría deliberada que
    // la lista de trabajo de transferencias: ahí "Finanzas" es correcto y sale
    // solo de la ruta.
    //
    // Gastos: la lista registra "Gastos" —por ruta diría "Finanzas"— y un gasto
    // su CONCEPTO, que es un dato y no está en la ruta.
    "app/modulos/finanzas/gastos/[gastoId]/page.jsx",
    "app/modulos/finanzas/gastos/page.jsx",
    "app/modulos/finanzas/local/[localId]/page.jsx",
    // ── LAS DOS DE PAGO A DEPÓSITO, 2026-10-01 ───────────────────────────
    //
    // La entrada registra "Pago a depósito" —por ruta el shell diría
    // "Finanzas", la puerta de la que se vino— y la cuenta de un local el
    // NOMBRE DEL LOCAL, que es un dato y no está en la ruta. Mismo caso que la
    // cuenta de un local del Resumen y que la de Pagos a proveedores.
    "app/modulos/finanzas/pago-a-deposito/local/[localId]/page.jsx",
    "app/modulos/finanzas/pago-a-deposito/page.jsx",
    // Pagos a proveedores: por ruta el shell diría "Finanzas", de dónde se
    // vino. La lista registra "Pagos a proveedores" y la cuenta el NOMBRE DEL
    // PROVEEDOR, que es un dato y no está en la ruta.
    "app/modulos/finanzas/pagos-proveedores/[cuentaId]/page.jsx",
    "app/modulos/finanzas/pagos-proveedores/page.jsx",
    // Stock Diario registra "Stock Diario", el título del diseño: por ruta el
    // shell diría "Finanzas", la puerta de la que se vino.
    "app/modulos/finanzas/stock-diario/page.jsx",
    // Sueldos registra "Sueldos": por ruta el shell diría "Finanzas".
    "app/modulos/finanzas/sueldos/page.jsx",
    // Tesorería registra "Tesorería" en las dos: por ruta el shell diría
    // "Finanzas", y en el resumen de un local el nombre del local ya va en el
    // selector de arriba, que es donde se cambia.
    "app/modulos/finanzas/tesoreria/local/[localId]/page.jsx",
    "app/modulos/finanzas/tesoreria/page.jsx",
    // Crear oferta registra "Nueva oferta": por ruta el shell titularía
    // "Ofertas" —el módulo del que se vino— y no dónde se está parado.
    // LAS TRES DE OFERTAS registran el suyo, y van en orden alfabético porque
    // la lista se compara ordenada.
    //
    // El DETALLE, desde que pasó a ser la misma pantalla que crear: dejó de
    // dibujar su `SunmiCardHeader` con el botón de volver al lado, que era lo
    // que lo hacía verse distinto.
    "app/modulos/ofertas/[id]/page.jsx",
    "app/modulos/ofertas/nueva/page.jsx",
    // Y la LISTA, desde que dejó de dibujar su propio encabezado: tenía un
    // `SunmiCardHeader` con "Ofertas" adentro de la tarjeta, así que en el
    // celular el título se veía dos veces. Ninguna de las tres consume el slot
    // de acción, y por eso están en este censo y no en el de arriba.
    "app/modulos/ofertas/page.jsx",
    // 2026-10-22: el DETALLE de un pedido anterior registra "Pedido #N", que es
    // un dato —el número del pedido— y ninguna tabla de rutas puede contener;
    // por ruta diría "Historial".
    "app/modulos/pedidos/historial/[id]/page.jsx",
    // ── LAS CINCO DE ADENTRO DE UNA LISTA DE PROVEEDOR ───────────────────
    //
    // Por ruta, las seis pantallas del módulo cuelgan de
    // `/modulos/proveedores/listas`, así que el shell titulaba "Listas de
    // proveedores" en TODAS. Adentro de una lista eso no informa nada: Emanuel
    // ya sabe que está en listas, lo que necesita saber es de cuál y en qué
    // parte.
    //
    // El resultado registra el NOMBRE DEL PROVEEDOR, que es el caso para el que
    // se hizo este slot: un título que es un dato y que ninguna tabla de rutas
    // puede contener. Las otras cuatro registran dónde están —"Se actualizan",
    // "No cambian", "Para revisar", "Subir una lista"—.
    //
    // El listado no registraba —"Listas de proveedores" salía de la ruta— hasta
    // el 2026-10-24: Emanuel pidió que se titule "Listas", y ése es un texto
    // que la ruta no da. Por eso ahora está en el censo.
    "app/modulos/proveedores/listas/[id]/actualizan/page.jsx",
    // 2026-10-23: "Elegir el renglón", "No cambian" y "Para revisar" se fueron
    // (la revisión es una sola pantalla); sus rutas redirigen y no registran
    // título. El "¿Cuál es <producto>?" es ahora el título de la hoja.
    "app/modulos/proveedores/listas/[id]/page.jsx",
    // 2026-11-04: el paquete 3 se titula "Sin producto en tu catálogo", que
    // dice en qué parte de la lista se está; por ruta diría "Listas".
    "app/modulos/proveedores/listas/[id]/sin-producto/page.jsx",
    "app/modulos/proveedores/listas/nueva/page.jsx",
    "app/modulos/proveedores/listas/page.jsx",
    // 2026-12-03: "Ver venta" en el celular registra "Venta #N", el número del
    // ticket: un dato que ninguna tabla de rutas puede contener. Por ruta el
    // shell diría "Reportes de ventas", el módulo del que se vino. Solo debajo
    // de md: en la computadora el título lo sigue poniendo la ruta y el <h1> de
    // la página dice "Venta #N" como siempre.
    "app/modulos/reportes-ventas/[ventaId]/page.jsx",
    // 2026-10-25: el DETALLE de una transferencia ya RECIBIDA, en el teléfono,
    // registra "Transferencia <N>" —diseño V45—. Por ruta el shell diría
    // "Transferencias", el módulo del que se vino, y el número es un dato que
    // la ruta no nombra. Solo por debajo de `md` y solo en la recibida: el <h1>
    // de escritorio lee el mismo registro y ahí sigue diciendo el módulo.
    "app/modulos/transferencias/[id]/page.jsx",
    "app/modulos/transferencias/local/[localId]/page.jsx",
    // 2026-10-22: el HISTORIAL del celular registra "Historial de pedidos". La
    // pantalla del celular la monta un componente y es él quien sabe que está
    // en el celular; en la computadora el título sigue saliendo de la ruta.
    "components/pedidos/HistorialCelular.jsx",
    // 2026-10-22: la entrada del depósito en el celular registra "Pedidos de
    // locales". Por ruta el shell diría el nombre del menú de POS ·
    // Transferencias, que no dice qué hay en la pantalla.
    "components/pos-transferencias/EntradaDepositoCelular.jsx",
    // Y la de preparar registra "Pedido #N": el número que ve el local, un dato
    // que ninguna tabla de rutas puede contener.
    "components/pos-transferencias/PrepararPedidoCelular.jsx",
    // 2026-10-28: la de computadora registra el mismo "Pedido #N", que en
    // escritorio sale en el `<h1>` del encabezado (`usePageTitle`).
    "components/pos-transferencias/PrepararPedidoEscritorio.jsx",
  ]);
});

// ══════════════════════════════════════════════════════════════════════════
// EL SLOT DE TÍTULO USA LAS MISMAS DOS DECISIONES, Y POR ESO NO SE PISA
// ══════════════════════════════════════════════════════════════════════════

test("dos pantallas con el MISMO título no se borran entre ellas", () => {
  // Es el único caso donde el título se comporta distinto de la acción: dos
  // nodos JSX de pantallas distintas son objetos distintos siempre, pero dos
  // medios pueden llamarse los dos "Efectivo". Por eso lo que se registra es un
  // registro por pantalla y no el texto pelado.
  const deLaPrimera = { texto: "Efectivo" };
  const deLaSegunda = { texto: "Efectivo" };

  let actual = registrarAccion(null, deLaPrimera);
  actual = registrarAccion(actual, deLaSegunda); // navegó
  actual = limpiarAccion(actual, deLaPrimera); // y recién ahí se desmontó la vieja

  assert.equal(actual, deLaSegunda, "la limpieza tardía no puede llevarse el título nuevo");
  assert.equal(actual.texto, "Efectivo");
});

test("con el texto pelado, ese mismo caso deja la fila en blanco", () => {
  // La contraprueba de por qué hay una envoltura. Sin ella, esto es lo que
  // pasaría: el mismo texto compara igual y la limpieza se lo lleva.
  let actual = registrarAccion(null, "Efectivo");
  actual = registrarAccion(actual, "Efectivo");
  actual = limpiarAccion(actual, "Efectivo");

  assert.equal(actual, null);
});

test("LA PORTADA, REGLAS E INTEGRACIONES NO RECIBEN EL BOTÓN", () => {
  // Son las hermanas de Cobros y las que más fácil se contagiarían si el slot
  // se resolviera por prefijo de ruta en vez de por registro explícito.
  for (const ruta of [
    "app/modulos/configuracion/pos-ventas/page.jsx",
    "app/modulos/configuracion/pos-ventas/reglas/page.jsx",
    "app/modulos/configuracion/pos-ventas/integraciones/page.jsx",
  ]) {
    const pantalla = sinComentarios(ruta);
    assert.doesNotMatch(pantalla, /useAccionDePagina/, ruta);
    assert.doesNotMatch(pantalla, /SunmiBackButton/, ruta);
  }
});
