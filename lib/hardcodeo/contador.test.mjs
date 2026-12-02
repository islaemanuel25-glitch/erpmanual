// Candados del contador de hardcodeo.
//
// Ejercen el COMPORTAMIENTO —qué encuentra y qué reemplazo ofrece sobre un texto
// dado— y no la forma del archivo. El texto de prueba de abajo es un archivo
// falso con casos conocidos: cada línea está puesta para que una categoría la
// tenga que ver, o para que NO la vea.
//
// Los casos negativos importan tanto como los positivos. Un contador que marca
// de más se deja de mirar a la semana, y entonces no protege nada.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

import {
  contarArchivo,
  compararConLineaBase,
  contadorVacio,
  sumar,
  tokenDeEspaciado,
  TOKENS_TIPOGRAFIA,
  PRIORIDAD,
  ETIQUETAS,
  sinComentarioAlFinal,
  sinComentariosJsx,
} from "./contador.mjs";

const OPCIONES = { patronesColor: [/\bbg-slate-/, /\btext-red-/], excepcionesColor: [/text-slate-900\/80/] };

// Archivo de prueba. Cada línea tiene su motivo al lado.
const ARCHIVO = `
import SunmiButton from "@/components/sunmi/SunmiButton";

export default function Pantalla() {
  return (
    <div className="bg-slate-700 p-2">            {/* color: clase de Tailwind */}
      <span className="text-[11px]">once</span>    {/* medida: hay token */}
      <span className="text-[12px]">doce</span>    {/* medida: no hay token */}
      <div className="w-[56px]" />                 {/* medida: 56/3.5 = 16 */}
      <div className="w-[76px]" />                 {/* medida: no cae en escala */}
      <button onClick={x}>crudo</button>           {/* crudo: hay SunmiButton */}
      <input value={v} />                          {/* crudo: hay SunmiInput */}
      <table><tbody><tr>
        <td>una</td><td className="text-right">dos</td>{/* celda: dos en la misma línea */}
        <td
          className="px-3">tres</td>                {/* celda: la etiqueta cortada cuenta igual */}
        <tdd>no es una celda</tdd>                  {/* NO cuenta: no es <td> */}
      </tr></tbody></table>
      <div className="fixed inset-0 bg-black/60"/>  {/* modal a mano */}
      <p className="pos-text-muted">tema</p>        {/* tema paralelo */}
      <SunmiPageSizer className="gap-6">
        <p>un hijo, para que la etiqueta no autocierre</p>
      </SunmiPageSizer>
      <span style={{ color: "#f59e0b" }} />        {/* color literal */}
      <div style={{ borderColor: "var(--pos-warning, #f59e0b)" }} />
    </div>
  );
}
// bg-slate-900 en un comentario NO cuenta
`;

const contar = (txt = ARCHIVO, ruta = "components/prueba/Pantalla.jsx") =>
  contarArchivo(ruta, txt, OPCIONES);

test("cuenta un color de Tailwind y no cuenta el que está en un comentario", () => {
  const { hallazgos } = contar();
  const colores = hallazgos.filter((h) => h.categoria === "color" && h.que.includes("bg-slate"));
  assert.equal(colores.length, 1, "debería ver solo el del JSX, no el del comentario");
  assert.equal(colores[0].linea, 6);
});

test("una medida con token equivalente lo dice; una sin token, no lo inventa", () => {
  const { hallazgos } = contar();
  const once = hallazgos.find((h) => h.que === "text-[11px]");
  // Era 13 px, y 13 px SÍ tiene token (`sm3`): este candado afirmaba lo falso y
  // estaba verde porque la tabla del contador tampoco lo sabía. 12 px es el que
  // de verdad no tiene (2026-12-02).
  const doce = hallazgos.find((h) => h.que === "text-[12px]");
  assert.equal(once.reemplazo, "text-sm2 vale lo mismo");
  assert.equal(doce.reemplazo, null, "12px no tiene token: no se inventa uno");
  assert.ok(doce.detalle.includes("sin token"));
  const trece = contar(`<b className="text-[13px]">x</b>`).hallazgos.find((h) => h.que === "text-[13px]");
  assert.equal(trece.reemplazo, "text-sm3 vale lo mismo");
});

test("el ancho que cae en la escala de espaciado ofrece su token", () => {
  const { hallazgos } = contar();
  assert.equal(hallazgos.find((h) => h.que === "w-[56px]").reemplazo, "w-16 vale lo mismo");
  assert.equal(hallazgos.find((h) => h.que === "w-[76px]").reemplazo, null);
});

// ── LAS FAMILIAS Y UNIDADES QUE EL DETECTOR VIEJO NO VEÍA ───────────────────
//
// Miraba `w h p* m* gap` y SOLO píxeles, así que se le escapaban 46 medidas del
// repo. Las clases de acá son LAS REALES, copiadas de los archivos donde están,
// no inventadas para el candado.
//
// Y queda dicho porque estaba anotado al revés: `w-[137px]` SIEMPRE se contó. El
// agujero no eran las anchuras en píxeles, eran las otras familias y las otras
// unidades.
const OTRAS_MEDIDAS = `
export default function Pantalla() {
  return (
    <>
      <div className="max-h-[50vh]" />          {/* app/modulos/clientes/page.jsx */}
      <div className="max-w-[22rem]" />         {/* components/comprobantes/PanelComprobantes.jsx */}
      <div className="max-h-[62dvh]" />         {/* app/modulos/compras-proveedor/nueva/page.jsx */}
      <div className="max-w-[24ch]" />          {/* app/modulos/proveedores/listas/page.jsx */}
      <div className="min-w-[8rem]" />          {/* app/modulos/proveedores/recetas/page.jsx */}
      <div className="rounded-[22px]" />        {/* app/modulos/auditoria-pos-ventas/page.jsx */}
      <div className="border-l-[4px]" />        {/* .../auditoria-pos-ventas/turnos/page.jsx */}
      <div className="min-h-[60vh]" />          {/* components/auth/SinPermisos.jsx */}
      <div className="leading-[16px]" />        {/* components/notificaciones/CampanaNotificaciones.jsx */}
      <div className="top-[1px]" />             {/* components/pos-transferencias/nueva/Separador.jsx */}
    </>
  );
}
`;

test("cuenta las medidas de las otras familias y las otras unidades", () => {
  const { hallazgos } = contarArchivo("app/modulos/prueba/page.jsx", OTRAS_MEDIDAS);
  const medidas = hallazgos.filter((h) => h.categoria === "medida").map((h) => h.que);

  for (const clase of [
    "max-h-[50vh]", "max-w-[22rem]", "max-h-[62dvh]", "max-w-[24ch]",
    "min-w-[8rem]", "rounded-[22px]", "border-l-[4px]", "min-h-[60vh]",
    "leading-[16px]", "top-[1px]",
  ]) {
    assert.ok(medidas.includes(clase), `no vio ${clase}`);
  }
  assert.equal(medidas.length, 10, "no debería ver ninguna de más");
});

test("una medida en unidad relativa no inventa un token de píxeles", () => {
  const { hallazgos } = contarArchivo("app/modulos/prueba/page.jsx", OTRAS_MEDIDAS);
  const vh = hallazgos.find((h) => h.que === "max-h-[50vh]");
  assert.equal(vh.reemplazo, null, "no hay token de espaciado en vh");
  assert.ok(vh.detalle.includes("vh"), "el detalle tiene que decir en qué unidad está");
});

// LO QUE NO ES UNA LONGITUD NO SE CUENTA, y esto es la mitad que falta: sin este
// candado, ampliar el detector se podría haber ido de mano marcando cualquier
// `algo-[loquesea]`. `z-[60]` es un orden de apilado y `grid-cols-[1fr_auto]` una
// expresión de layout: no hay token que ofrecer, así que marcarlos sería ruido.
test("lo que no es una longitud NO se cuenta como medida", () => {
  const NO_SON = `
export default function P() {
  return (
    <>
      <div className="z-[60]" />
      <div className="grid-cols-[1fr_auto]" />
      <div className="flex-[3]" />
      <div className="shadow-[0_-2px_10px_rgba(0,0,0,0.25)]" />
      <div className="animate-[pulseLine_1.4s_linear_infinite]" />
      <div className="w-[calc(100%-2rem)]" />
    </>
  );
}
`;
  const { hallazgos } = contarArchivo("app/modulos/prueba/page.jsx", NO_SON);
  const medidas = hallazgos.filter((h) => h.categoria === "medida");
  assert.deepEqual(medidas.map((h) => h.que), [], "ninguna de éstas es una medida mágica");
});

test("los tokens de tipografía son los que existen de verdad en el config", () => {
  // Si alguien agrega uno a tailwind.config.js y el contador no lo ve, la ficha
  // va a decir "sin token equivalente" sobre algo que sí lo tiene. Este candado
  // afirmaba una lista fija de tres —10, 11 y 14— y por eso no lo vio cuando el
  // config llegó a diez (2026-12-02). Ahora compara contra el config mismo.
  const requerir = createRequire(import.meta.url);
  const delConfig = requerir("../../tailwind.config.js").theme.extend.fontSize;
  const esperados = Object.fromEntries(
    Object.entries(delConfig)
      .filter(([, v]) => /^\d+(?:\.\d+)?px$/.test(String(Array.isArray(v) ? v[0] : v)))
      .map(([nombre, v]) => [parseFloat(String(Array.isArray(v) ? v[0] : v)), `text-${nombre}`]),
  );
  assert.ok(Object.keys(esperados).length >= 10, "el config tiene al menos diez tamaños en px: si no, la lectura falló");
  assert.deepEqual({ ...TOKENS_TIPOGRAFIA }, esperados);
  // Y los tres que la tabla vieja no veía.
  assert.equal(TOKENS_TIPOGRAFIA[13], "text-sm3");
  assert.equal(TOKENS_TIPOGRAFIA[15], "text-base2");
  assert.equal(TOKENS_TIPOGRAFIA[17], "text-lg2");
  assert.equal(tokenDeEspaciado(56, "w"), "w-16");
  assert.equal(tokenDeEspaciado(76, "w"), null);
  assert.equal(tokenDeEspaciado(14, "gap"), "gap-4");
});

test("EL CONTEO MIRA TAMBIÉN LO NO TRACKEADO", () => {
  // `git ls-files` a secas lista solo lo trackeado, así que un archivo nuevo no
  // lo veía nadie hasta que alguien hiciera `git add`. El síntoma fue el peor
  // posible: al mudar una tabla a un archivo nuevo, el trinquete informó que el
  // hardcodeo había BAJADO catorce celdas. No había bajado: se había mudado a un
  // archivo que el conteo no leía.
  //
  // Esto mira el texto del script, que es lo único que se puede afirmar sin
  // escribir archivos dentro del repo desde un candado. El caso se ejerció a
  // mano y está contado en el commit: se creó un archivo con hardcodeo sin
  // agregarlo y el trinquete lo contó.
  const src = fs.readFileSync(path.join(RAIZ, "scripts/hardcodeo.mjs"), "utf8");
  const llamada = src.slice(src.indexOf("function archivosDeInterfaz"), src.indexOf("function escanear"));
  assert.match(llamada, /"--others"/, "no enumera lo no trackeado");
  assert.match(llamada, /"--exclude-standard"/, "sin esto entrarían node_modules y .next");
  assert.match(llamada, /new Set\(/, "sin deduplicar, un archivo nuevo ya agregado contaría dos veces");
});

test("CUENTA LAS CELDAS ESCRITAS A MANO, incluida la de la etiqueta cortada", () => {
  // Tres: dos en la misma línea y una con los atributos en la línea siguiente.
  // Esa última es la que un patrón `<td ` o `<td>` pierde, y en el repo son cinco.
  const celdas = contar().hallazgos.filter((h) => h.categoria === "celda");
  assert.equal(celdas.length, 3, celdas.map((c) => c.linea).join(", "));
  assert.equal(celdas[0].reemplazo, "SunmiTable en modo por columnas");
});

test("UN `<td>` DENTRO DE UN COMENTARIO no es una celda", () => {
  // Apareció escribiendo el candado de arriba: el comentario que explicaba el
  // caso decía `<td>` y se contó solo. `esComentario` saltea la línea que es
  // toda comentario, pero no el comentario pegado al final del código.
  const { hallazgos } = contar('<div>hola</div> {/* acá iría un <td> */}', "components/x/Y.jsx");
  assert.equal(hallazgos.filter((h) => h.categoria === "celda").length, 0);
  assert.equal(sinComentarioAlFinal("<td>x</td> // y otro <td>").match(/<td/g).length, 1);
});

test("`<tdd>` NO es una celda", () => {
  // Sin el corte por letra, cualquier etiqueta que empiece con td contaría.
  const { hallazgos } = contar("<tdd>x</tdd>", "components/x/Y.jsx");
  assert.equal(hallazgos.filter((h) => h.categoria === "celda").length, 0);
});

test("EL CONTADOR NO DECIDE si esa tabla podría ser por columnas", () => {
  // Solo cuenta. Decidirlo pide entender la línea y marcaría de más, que es el
  // mismo criterio por el que este contador no mira números de negocio. Una
  // celda con `rowSpan` —el único caso que el relevamiento dejó afuera— se
  // cuenta igual, y está bien: el conteo no es una orden de migrar.
  const { hallazgos } = contar('<td rowSpan={3}>x</td>', "components/x/Y.jsx");
  assert.equal(hallazgos.filter((h) => h.categoria === "celda").length, 1);
});

test("una celda DENTRO DEL KIT no se cuenta: el kit es el mecanismo", () => {
  const { hallazgos } = contar("<td>x</td>", "components/sunmi/SunmiTable.jsx");
  assert.equal(hallazgos.filter((h) => h.categoria === "celda").length, 0);
});

test("cuenta los elementos crudos y ofrece el componente del kit", () => {
  const { hallazgos } = contar();
  const crudos = hallazgos.filter((h) => h.categoria === "crudo");
  assert.deepEqual(crudos.map((h) => h.que).sort(), ["<button>", "<input>"]);
  assert.equal(crudos.find((h) => h.que === "<button>").reemplazo, "SunmiButton");
});

test("NO cuenta elementos crudos dentro del kit: ahí es donde tienen que estar", () => {
  const { conteo } = contar(ARCHIVO, "components/sunmi/SunmiButton.jsx");
  assert.equal(conteo.crudo, 0);
});

test("LA UNIDAD ES LA CAPA: importar la pieza NO saca de la cuenta lo que quedó a mano", () => {
  // ── CAMBIADO EL 2026-08-14, y antes afirmaba lo contrario ─────────────────
  //
  // Decía que si el archivo importaba `SunmiModalLayout`, su capa dejaba de
  // contarse. Con eso un archivo con VARIAS capas desaparecía entero de la
  // cuenta apenas se migraba la primera.
  //
  // Medido: al migrar DOS de las TRES capas de `app/modulos/clientes/page.jsx`
  // el trinquete pasó de 41 a 38 —bajó tres— y la tercera seguía escrita a mano.
  // La cifra oficial quedaba corta y nada avisaba.
  assert.equal(contar().conteo.modal, 1);

  const conKit = ARCHIVO.replace("import SunmiButton", "import SunmiModalLayout");
  assert.equal(
    contar(conKit).conteo.modal,
    1,
    "un archivo A MEDIO MIGRAR tiene que seguir contando la capa que le queda a mano"
  );
});

test("UN ARCHIVO CON DOS CAPAS CUENTA DOS, y una migrada deja una", () => {
  // El caso real que destapó el defecto, en chico: la cuenta tiene que seguir el
  // número de capas escritas a mano y no el estado del archivo.
  const dosCapas = ARCHIVO.replace(
    'className="fixed inset-0',
    'className="fixed inset-0 uno" />\n      <div className="fixed inset-0'
  );
  assert.equal(contar(dosCapas).conteo.modal, 2, "dos capas a mano tienen que contar dos");

  const dosCapasConKit = dosCapas.replace("import SunmiButton", "import SunmiModalLayout");
  assert.equal(
    contar(dosCapasConKit).conteo.modal,
    2,
    "importar la pieza no migra ninguna capa por sí solo"
  );
});

test("NOMBRAR LA PIEZA EN UN COMENTARIO NO SACA EL MODAL DE LA CUENTA", () => {
  // El 2026-08-13 pasó de verdad: al escribir "SunmiModalLayout" en un comentario
  // de CarritoPedido, sus dos capas desaparecieron y el trinquete bajó de 42 a 40
  // sin que se migrara nada. Un trinquete que baja solo es peor que ninguno: es
  // lo único que avisa si lo limpiado se vuelve a ensuciar.
  for (const comentario of [
    "// la marca es la que le pone SunmiModalLayout a su tarjeta",
    "/* pendiente: migrar a SunmiModalLayout */",
    "{/* ver SunmiModalLayout */}",
  ]) {
    const conComentario = ARCHIVO.replace("export default function", `${comentario}\nexport default function`);
    assert.equal(
      contar(conComentario).conteo.modal,
      1,
      `un comentario lo sacó de la cuenta: ${comentario}`
    );
  }
});

test("NINGUNA FORMA DE IMPORTAR LA PIEZA ESCONDE UNA CAPA A MANO", () => {
  // Este candado existía para que la DETECCIÓN del import no se dejara engañar
  // por cómo estuviera escrito —una línea, multilínea, por `from`—. Desde el
  // 2026-08-14 ya no hay detección que engañar: la unidad es la capa. Se
  // conserva dado vuelta, que es la afirmación que sigue valiendo la pena:
  // escriba como escriba el import, lo que quedó a mano se cuenta.
  const formas = [
    "import SunmiModalLayout from '@/components/sunmi/SunmiModalLayout';",
    'import {\n  algo,\n} from "@/components/sunmi/SunmiModalLayout";',
    'import SunmiModalLayout\n  from "@/components/sunmi/SunmiModalLayout";',
  ];
  for (const forma of formas) {
    const conKit = ARCHIVO.replace("import SunmiButton", `${forma}\nimport SunmiButton`);
    assert.equal(
      contar(conKit).conteo.modal,
      1,
      `esta forma de importar escondió la capa: ${forma.split("\n")[0]}`
    );
  }
});

test("LA PIEZA MISMA NO SE CUENTA, y se saca por su RUTA", () => {
  // Su `fixed inset-0` es la capa que todos los demás dejan de escribir: no es
  // deuda. Antes quedaba afuera por nombrarse a sí misma, que es el mismo
  // accidente que este arreglo vino a sacar.
  assert.equal(contar(ARCHIVO, "components/sunmi/SunmiModalLayout.jsx").conteo.modal, 0);
  // Y ningún otro archivo del kit se salva por estar en esa carpeta:
  // SunmiSelectConCrearRapido arma su propio modal a mano y tiene que contarse.
  assert.equal(contar(ARCHIVO, "components/sunmi/SunmiSelectConCrearRapido.jsx").conteo.modal, 1);
});

test("ve el componente del kit que pisa la clase, aunque tenga hijos", () => {
  // El caso que se escapó al escribir esto: una expresión que exigiera `/>` no
  // ve un componente con hijos adentro, que es como se usan casi todos.
  //
  // LA FIXTURE CAMBIÓ DE COMPONENTE, no de afirmación. Usaba `SunmiSelectAdv`,
  // que SALIÓ de `KIT_QUE_PISA` el 2026-08-15 porque dejó de pisar: desde la
  // fase 4 negocia el ancho. Con la lista nueva ese caso ya no existe, y dejar el
  // candado como estaba habría sido pedirle que afirmara sobre un defecto
  // arreglado. Usó después `SunmiSection`, que se borró del kit el 2026-12-02
  // por no tener consumidores; ahora usa `SunmiPageSizer`, que sigue en la lista
  // y se puede escribir con hijos — que es lo único que este candado vino a probar.
  const { hallazgos } = contar();
  const pisados = hallazgos.filter((h) => h.categoria === "kit-pisado");
  assert.equal(pisados.length, 1);
  assert.ok(pisados[0].que.includes("SunmiPageSizer"));
  assert.ok(pisados[0].detalle.includes("flex items-center gap-1.5"));
});

test("ve la clase del tema paralelo", () => {
  const { hallazgos } = contar();
  assert.equal(hallazgos.filter((h) => h.categoria === "tema-paralelo").length, 1);
});

// ══════════════════════════════════════════════════════════════════════════
// EL TEMA PARALELO SE ANCLA: `sunmi-pos-*` NO ES `pos-*`
// ══════════════════════════════════════════════════════════════════════════
//
// El patrón empezaba con `\b`, que matchea entre un guión y una letra, así que
// `sunmi-pos-text-danger` —una clase legítima del sistema general, definida en
// `styles/sunmi.css:407`— contenía `pos-text-danger` y se contaba como tema
// paralelo. Medido el 2026-09-07: 32 ocurrencias mal contadas, el 24 % de la
// categoría, iguales en la línea de base y en el árbol de hoy.

const temaParalelo = (jsx) =>
  contarArchivo("app/x.jsx", jsx, OPCIONES).hallazgos
    .filter((h) => h.categoria === "tema-paralelo")
    .map((h) => h.que);

test("LA CLASE DEL TEMA PARALELO SE CUENTA", () => {
  assert.deepEqual(temaParalelo('<b className="pos-text-danger">x</b>'), ["pos-text-danger"]);
  assert.deepEqual(temaParalelo('<b className="pos-surface-alta">x</b>'), ["pos-surface-alta"]);
});

test("`sunmi-pos-text-danger` NO SE CUENTA: es del sistema general", () => {
  assert.deepEqual(temaParalelo('<b className="sunmi-pos-text-danger">x</b>'), []);
});

test("y ningún otro prefijo la despierta", () => {
  // Los casos cercanos, para que el falso positivo no se reabra por otro lado.
  for (const clase of [
    "sunmi-pos-text-danger",
    "sunmi-pos-surface-alta",
    "mi-pos-text-danger",
    "xpos-text-danger",
    "_pos-text-danger",
    "algo_pos-bg-base",
  ]) {
    assert.deepEqual(temaParalelo(`<b className="${clase}">x</b>`), [], clase);
  }
});

test("pero sí cuenta cuando empieza de verdad, esté donde esté en el atributo", () => {
  // Al principio, en el medio y al final de una lista de clases: lo que importa
  // es que la familia EMPIECE ahí, no dónde caiga en el string.
  assert.deepEqual(temaParalelo('<b className="pos-text-muted flex">x</b>'), ["pos-text-muted"]);
  assert.deepEqual(temaParalelo('<b className="flex pos-text-muted gap-2">x</b>'), ["pos-text-muted"]);
  assert.deepEqual(temaParalelo('<b className="flex pos-text-muted">x</b>'), ["pos-text-muted"]);
});

test("USAR EL TOKEN NO ES HARDCODEAR: `var(--pos-…)` no se cuenta", () => {
  // El segundo falso positivo, y el peor de los dos: `--pos-control-bg` es la
  // VARIABLE del tema, o sea exactamente lo que hay que usar. El patrón viejo la
  // contaba como violación porque `-` abre un `\b`. Diez ocurrencias en la línea
  // de base histórica, penalizando la solución en vez del problema.
  for (const jsx of [
    '<b className="hover:bg-[var(--pos-control-bg)]">x</b>',
    '<b className="file:bg-[var(--pos-control-hover)]">x</b>',
    '<b style={{ background: "var(--pos-bg-soft, rgba(0,0,0,.1))" }}>x</b>',
    '<b className="hover:bg-[var(--pos-surface-hover)]">x</b>',
  ]) {
    assert.deepEqual(temaParalelo(jsx), [], jsx);
  }
});

test("y la clase con prefijo de variante SÍ se cuenta: ahí sí empieza la familia", () => {
  // El anclaje no puede volverse tan estricto que deje pasar lo que importa.
  // Después de `:` la familia empieza de verdad, así que cuenta.
  assert.deepEqual(temaParalelo('<b className="hover:pos-text-muted">x</b>'), ["pos-text-muted"]);
  assert.deepEqual(temaParalelo('<b className="md:pos-surface-alta">x</b>'), ["pos-surface-alta"]);
});

test("una línea puede traer la buena y la mala juntas, y se cuenta una sola", () => {
  // El caso real de `app/modulos/pos-ventas/page.jsx`: conviven las dos formas.
  assert.deepEqual(
    temaParalelo('<b className="sunmi-pos-text-danger">a</b><i className="pos-text-danger">b</i>'),
    ["pos-text-danger"]
  );
});

test("distingue un color literal de uno que es respaldo de una variable", () => {
  const { hallazgos } = contar();
  const hex = hallazgos.filter((h) => h.categoria === "color" && h.que === "#f59e0b");
  assert.equal(hex.length, 2);
  const literal = hex.find((h) => h.detalle === "color literal");
  const fallback = hex.find((h) => h.detalle && h.detalle.includes("respaldo"));
  assert.ok(literal, "el del style suelto es literal");
  assert.ok(fallback, "el de var(--…, #hex) es respaldo y se informa aparte");
  assert.equal(fallback.reemplazo, null, "no se ofrece reemplazo: el token ya se está usando");
});

test("respeta la lista de excepciones de color", () => {
  const { conteo } = contar(`<div className="text-slate-900/80 text-red-500" />`);
  assert.equal(conteo.color, 0, "la línea entera está exceptuada");
});

test("todo hallazgo trae archivo y línea: sin eso no se puede accionar", () => {
  const { hallazgos } = contar();
  assert.ok(hallazgos.length > 0);
  for (const h of hallazgos) {
    assert.equal(h.archivo, "components/prueba/Pantalla.jsx");
    assert.ok(Number.isInteger(h.linea) && h.linea > 0, `línea inválida en ${h.que}`);
  }
});

test("el conteo es la cuenta de los hallazgos, no un número aparte", () => {
  // Si el conteo se calculara por su lado, podría discrepar de la lista que se
  // muestra — y entonces la ficha y el trinquete dirían cosas distintas.
  const { hallazgos, conteo } = contar();
  for (const cat of Object.keys(conteo)) {
    assert.equal(conteo[cat], hallazgos.filter((h) => h.categoria === cat).length, cat);
  }
});

test("sumar junta conteos sin perder ni inventar categorías", () => {
  const a = { ...contadorVacio(), color: 2, medida: 5 };
  const b = { ...contadorVacio(), color: 3, crudo: 1 };
  const t = sumar([a, b]);
  assert.equal(t.color, 5);
  assert.equal(t.medida, 5);
  assert.equal(t.crudo, 1);
  assert.equal(t.modal, 0);
});

test("cada categoría tiene prioridad y etiqueta: la ficha se ordena con eso", () => {
  const cats = Object.keys(contadorVacio());
  for (const c of cats) {
    assert.ok(PRIORIDAD.includes(c), `${c} no está en PRIORIDAD`);
    assert.ok(ETIQUETAS[c], `${c} no tiene etiqueta`);
  }
  assert.equal(PRIORIDAD.length, cats.length);
});

// ── El trinquete ───────────────────────────────────────────────────────────

const BASE = { color: 10, "tema-paralelo": 5, modal: 2, "kit-pisado": 1, crudo: 20, medida: 100 };

test("EL TRINQUETE SE PONE ROJO cuando un número sube", () => {
  const r = compararConLineaBase(BASE, { ...BASE, color: 11 });
  assert.equal(r.estado, "subio");
  assert.equal(r.subieron.length, 1);
  assert.deepEqual(r.subieron[0], { categoria: "color", antes: 10, ahora: 11, delta: 1 });
});

test("EL TRINQUETE SE PONE VERDE cuando un número baja, y lo avisa", () => {
  const r = compararConLineaBase(BASE, { ...BASE, medida: 90 });
  assert.equal(r.estado, "bajo");
  assert.equal(r.bajaron[0].delta, -10);
  assert.equal(r.subieron.length, 0);
});

test("sin cambios es verde y no pide nada", () => {
  const r = compararConLineaBase(BASE, { ...BASE });
  assert.equal(r.estado, "sin-cambio");
  assert.equal(r.subieron.length + r.bajaron.length, 0);
});

test("una categoría que sube NO se compensa con otra que baja", () => {
  // Cambiar diez colores fijos por diez medidas mágicas no es progreso, es
  // mudanza. Si se compensaran, el trinquete dejaría pasar eso en silencio.
  const r = compararConLineaBase(BASE, { ...BASE, color: 20, medida: 90 });
  assert.equal(r.estado, "subio");
  assert.equal(r.subieron.length, 1);
  assert.equal(r.bajaron.length, 1);
});

test("una categoría que falta en la base cuenta como cero, no como ausente", () => {
  // Al agregar una categoría nueva, la base vieja no la tiene. Tratarla como
  // ausente dejaría entrar cualquier cantidad sin que el trinquete diga nada.
  const r = compararConLineaBase({ color: 10 }, { color: 10, modal: 3 });
  assert.equal(r.estado, "subio");
  assert.equal(r.subieron[0].categoria, "modal");
  assert.equal(r.subieron[0].antes, 0);
});

test("el trinquete mira TODAS las categorías, no solo las que están en la base", () => {
  const r = compararConLineaBase({}, {});
  assert.equal(r.estado, "sin-cambio");
});

test("una clase con ! NO se marca como pisada: el ! le gana al componente", () => {
  // El `!` agrega !important y por lo tanto la clase SÍ se aplica. Marcarlo
  // mandaría a arreglar algo que ya está resuelto. Salió de la primera corrida
  // real de la ficha, donde el auditor abrió el archivo y vio el signo.
  //
  // EL EJEMPLO ORIGINAL ERA `SunmiSelectAdv` con `!w-44`, y está resuelto: la
  // pieza negocia el ancho desde la fase 4 y los tres consumidores perdieron el
  // `!` porque dejó de hacer falta. La REGLA sigue valiendo para el resto de la
  // lista, así que el candado se queda con otro componente que sí pisa.
  const conBang = `<SunmiPageSizer className="!gap-6"><X/></SunmiPageSizer>`;
  assert.equal(contar(conBang).conteo["kit-pisado"], 0);
  const sinBang = `<SunmiPageSizer className="gap-6"><X/></SunmiPageSizer>`;
  assert.equal(contar(sinBang).conteo["kit-pisado"], 1);
});

// ══════════════════════════════════════════════════════════════════════════
// LA PROSA DE UN COMENTARIO JSX NO ES CÓDIGO
// ══════════════════════════════════════════════════════════════════════════
//
// `esComentario` mira cómo EMPIEZA una línea, y las del medio de un bloque
// `{/* … */}` empiezan con cualquier cosa. Medido el 2026-09-07: dos
// `rgb(51,65,85)` escritos en prosa dentro de un comentario que explicaba una
// medición se contaban como colores fijos. El mismo día volvió a pasar al
// escribir un comentario que NOMBRABA dos clases viejas.
//
// Quinta vez del patrón que CLAUDE.md tiene anotado, y la primera en la que la
// prosa no está al principio del renglón.

/** Los textos marcados de una categoría, para leer los casos de un vistazo. */
const marcados = (jsx, categoria) =>
  contar(jsx).hallazgos.filter((h) => h.categoria === categoria).map((h) => h.que);

test("A · EL HARDCODEO DE VERDAD SE SIGUE CONTANDO", () => {
  // El control. Sin esto, un blanqueo que se comiera todo también pasaría.
  assert.deepEqual(marcados(`<div style={{ color: "rgb(51,65,85)" }} />`, "color"), ["rgb(51,65,85)"]);
  assert.deepEqual(marcados(`<b className="text-[13px]">x</b>`, "medida"), ["text-[13px]"]);
});

test("B · EL MISMO, DENTRO DE UN {/* */} DE UNA LÍNEA, NO CUENTA", () => {
  assert.deepEqual(marcados(`{/* medido: rgb(51,65,85) sobre el panel */}`, "color"), []);
  assert.deepEqual(marcados(`{/* antes era text-[13px] */}`, "medida"), []);
});

test("C · NI DENTRO DE UN BLOQUE DE VARIAS LÍNEAS", () => {
  // Es el caso exacto de ImportarPedidoDesdeArchivo.jsx: la apertura arriba, la
  // prosa en el medio —sin `//` ni `*` que la delaten— y el cierre abajo.
  const jsx = [
    `<div>`,
    `  {/*`,
    `    LAS ACCIONES VAN FUERA DE LA CAJA.`,
    `    El boton queda sobre una superficie del mismo color: medido,`,
    `    rgb(51,65,85) sobre rgb(51,65,85) y sin borde.`,
    `    Antes esto usaba text-[13px] y un <button> a mano.`,
    `  */}`,
    `</div>`,
  ].join("\n");

  const { conteo } = contar(jsx);
  assert.equal(conteo.color, 0, "los dos rgb de la prosa");
  assert.equal(conteo.medida, 0, "la medida nombrada en la prosa");
  assert.equal(conteo.crudo, 0, "el <button> nombrado en la prosa");
});

test("D · CERRADO EL COMENTARIO, LO QUE SIGUE EN ESA MISMA LÍNEA SÍ CUENTA", () => {
  // La mitad que evita el arreglo que se pasa de largo: si el blanqueo siguiera
  // hasta el fin de renglón, el código de después desaparecería y el contador
  // dejaría de ver hardcodeo real.
  const jsx = `{/* nota: rgb(1,2,3) */}<b className="text-[13px]">x</b>`;
  assert.deepEqual(marcados(jsx, "color"), [], "lo de adentro no");
  assert.deepEqual(marcados(jsx, "medida"), ["text-[13px]"], "lo de afuera sí");
});

test("E · DOS BLOQUES EN EL MISMO ARCHIVO, Y EL CÓDIGO DEL MEDIO", () => {
  const jsx = [
    `{/* uno:`,
    `   rgb(1,1,1) */}`,
    `<b className="text-[13px]">visible</b>`,
    `{/* dos:`,
    `   rgb(2,2,2) */}`,
    `<i className="text-[25px]">tambien</i>`,
  ].join("\n");

  assert.deepEqual(marcados(jsx, "color"), [], "ninguno de los dos bloques");
  assert.deepEqual(marcados(jsx, "medida"), ["text-[13px]", "text-[25px]"], "el código entre bloques");
});

test("F · UN TEXTO QUE PARECE COMENTARIO NO HACE DESAPARECER CÓDIGO", () => {
  // Sería peor que el defecto original: en vez de contar de más, dejaría de
  // contar. Un `{/*` entre comillas es texto, no una apertura.
  const jsx = [
    `<p>{"{/*"}</p>`,
    `<b className="text-[13px]">tiene que contarse</b>`,
  ].join("\n");
  assert.deepEqual(marcados(jsx, "medida"), ["text-[13px]"]);

  // Y lo mismo cuando la mención está en un comentario de línea.
  const conLinea = [
    `// un bloque se abre con {/* y se cierra con */}`,
    `<b className="text-[25px]">tambien</b>`,
  ].join("\n");
  assert.deepEqual(marcados(conLinea, "medida"), ["text-[25px]"]);
});

test("y los números de línea NO se mueven", () => {
  // El blanqueo conserva largo y renglones a propósito. Si borrara, cada
  // hallazgo posterior a un comentario quedaría informado en la línea
  // equivocada y la ficha mandaría a mirar donde no está.
  const jsx = [
    `<div>`,
    `  {/*`,
    `     prosa`,
    `  */}`,
    `  <b className="text-[13px]">x</b>`,
  ].join("\n");
  const [h] = contar(jsx).hallazgos.filter((x) => x.categoria === "medida");
  assert.equal(h.linea, 5);
});

test("G · EL CASO REAL: las dos rgb de ImportarPedidoDesdeArchivo dejan de contarse", () => {
  // Se lee el archivo de verdad. Es el caso que motivó todo, y un candado con
  // un fixture inventado no probaría que el archivo real quedó limpio.
  const ruta = "components/compras-proveedor/ImportarPedidoDesdeArchivo.jsx";
  const texto = fs.readFileSync(path.join(RAIZ, ruta), "utf8");

  // La premisa: el literal SIGUE estando escrito en el archivo, en la prosa.
  assert.ok(texto.includes("rgb(51,65,85)"), "si ya no está, este candado no prueba nada");

  const { hallazgos } = contarArchivo(ruta, texto, OPCIONES);
  assert.deepEqual(
    hallazgos.filter((h) => h.que === "rgb(51,65,85)"),
    [],
    "la prosa del comentario volvió a contarse como color"
  );
});

// ── EL TEMPLATE LITERAL DE VARIAS LÍNEAS ───────────────────────────────────
//
// Es la familia de defecto que da VERDE, que es la peligrosa: hasta que se
// arregló, un backtick abierto en un renglón y cerrado en otro perdía el estado
// en cada `\n`. Si adentro había un `{/*`, se tomaba por comentario y se
// blanqueaba TODO el código que venía después. La cuenta bajaba sin motivo, y
// una cuenta que baja no frena a nadie.
//
// Medido antes del arreglo: este mismo caso perdía el `text-[17px]` de abajo.

const CON_LITERAL = [
  "const q = `",
  "  texto de varias líneas que menciona {/* y sigue",
  "`;",
  "export default function B(){",
  '  return <div className="text-[17px]">real</div>;',
  "}",
  "",
].join("\n");

test("un template literal multilínea con `{/*` adentro NO se lleva puesto el código de abajo", () => {
  const salida = sinComentariosJsx(CON_LITERAL);
  assert.ok(
    salida.includes("text-[17px]"),
    "el literal multilínea blanqueó código real: la cuenta baja sin motivo y nadie se entera"
  );

  // Y el contador tiene que VERLO, no solo la función de blanqueo.
  const { hallazgos } = contarArchivo("components/sunmi/B.jsx", CON_LITERAL, {});
  assert.ok(
    hallazgos.some((h) => h.que === "text-[17px]"),
    "el hardcodeo real de abajo del literal desapareció del conteo"
  );
});

test("y las comillas simples y dobles SÍ se reinician en el salto de línea", () => {
  // Un salto sin escapar adentro de `'` o `"` es un error de sintaxis, así que
  // reiniciar es lo correcto: sin eso, una comilla desbalanceada se comería el
  // resto del archivo y volveríamos al mismo defecto por otra puerta.
  const src = ['const roto = "sin cerrar', '<div className="text-[19px]"/>', ""].join("\n");
  const { hallazgos } = contarArchivo("components/sunmi/C.jsx", src, {});
  assert.ok(
    hallazgos.some((h) => h.que === "text-[19px]"),
    "una comilla desbalanceada se llevó puesto el resto del archivo"
  );
});

test("FALLA CERRADO: lo que el reconocedor no sabe interpretar, no lo cuenta callado", () => {
  assert.throws(
    () => sinComentariosJsx("{/* comentario que nunca cierra\nmás texto\n"),
    /sin cerrar/,
    "un `{/*` sin cerrar blanquearía hasta el final: tiene que tirar, no devolver menos"
  );
  assert.throws(
    () => sinComentariosJsx("const q = `literal que nunca cierra\nmás texto\n"),
    /sin cerrar/,
    "un literal sin cerrar deja al reconocedor sin saber qué es código: tiene que tirar"
  );
});
