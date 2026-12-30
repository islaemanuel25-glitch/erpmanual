// LA V2 MÓVIL DEL CONTROL FÍSICO: LO QUE SE FUE Y LO QUE NO SE PUEDE PERDER.
//
//   node --import ./scripts/alias-loader.mjs --test components/transferencias/recepcionMovilV2.test.mjs
//
// ── QUÉ AFIRMA ESTE ARCHIVO ──────────────────────────────────────────────
//
// Los diez puntos que la V2 se comprometió a cumplir, escritos como
// afirmaciones sobre el código y no como intenciones. La mitad son NEGATIVOS
// —que algo dejó de estar— y esos son los que más falta hacen: lo que se saca
// vuelve solo, porque el que lo vuelve a escribir no sabe que se había sacado a
// propósito.
//
// ── POR QUÉ MIRA EL CÓDIGO Y NO RENDERIZA ────────────────────────────────
//
// Lo que hay que afirmar acá es de COMPOSICIÓN —qué se monta, dónde y bajo qué
// corte—, y eso vive en el árbol de JSX. Renderizar `RecepcionMovil` exigiría
// simular el shell, el contexto de acción, el router y los modales por portal
// para terminar afirmando lo mismo. Los candados de render que ya existen
// —`controlFisicoRender.test.mjs`— cubren lo que sí se puede montar suelto.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PLACEHOLDER_BUSCADOR } from "./RecepcionMovil.jsx";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Sin comentarios: acá la prosa NOMBRA lo que se prohíbe, igual que siempre. */
const codigoDe = (rel) =>
  fs
    .readFileSync(path.join(RAIZ, rel), "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

const MOVIL = "components/transferencias/RecepcionMovil.jsx";
const WORKSPACE = "components/transferencias/WorkspaceRecepcion.jsx";
const PAGINA = "app/modulos/transferencias/[id]/page.jsx";
const FICHA = "components/transferencias/FichaProductoRecepcion.jsx";

// ═══════════════════════════════════════════════════════════════════════════
// 1-3. UN SOLO ENCABEZADO
// ═══════════════════════════════════════════════════════════════════════════

test("1. el teléfono NO dibuja un segundo «Volver a transferencias»", () => {
  const movil = codigoDe(MOVIL);
  assert.ok(
    !/Volver a transferencias/.test(movil),
    "volvió el segundo encabezado adentro del contenido"
  );

  // En la página sigue existiendo, pero SOLO para escritorio: la franja entera
  // está detrás de `hidden md:flex`, que es el mismo corte que usa el shell para
  // su fila de título. O manda uno o manda el otro, nunca los dos.
  const pagina = codigoDe(PAGINA);
  // Recibiendo, desde 1024 px la franja se apaga (`lg:hidden`) porque la dibuja
  // `RecepcionEscritorio`; por eso el corte va como plantilla. Lo que se afirma
  // no cambió: la franja empieza en `hidden md:flex`, o sea nunca en el teléfono.
  const franja = pagina.indexOf('className={`hidden md:flex ${puedeRecibir ? "lg:hidden " : ""}items-start justify-between');
  assert.ok(franja > 0, "la franja del encabezado dejó de estar acotada a escritorio");
  const posVolver = pagina.indexOf("Volver a transferencias");
  assert.ok(posVolver > franja, "el botón viejo quedó fuera de la franja de escritorio");
});

test("2. el teléfono NO dibuja «Volver al listado»", () => {
  // El producto ya no reemplaza a la lista: se abre en una hoja y la lista queda
  // atrás. Ese botón era la consecuencia del reemplazo y no tiene qué hacer.
  for (const rel of [MOVIL, WORKSPACE]) {
    const src = codigoDe(rel);
    if (rel === MOVIL) {
      assert.ok(!/Volver al listado/.test(src), "volvió el segundo Volver en el teléfono");
    }
  }
  // En escritorio ese botón nunca existió en la rama de dos columnas; el que
  // había era del apilado `lg:hidden`, que sigue siendo de escritorio.
  const ws = codigoDe(WORKSPACE);
  const apilado = ws.indexOf('className="lg:hidden space-y-2"');
  // `lg:hidden`: desde 1024 px la reemplaza `RecepcionEscritorio`. Entre 768 y
  // 1023 sigue siendo esta pantalla.
  const escritorio = ws.indexOf('className="hidden md:block lg:hidden space-y-3"');
  assert.ok(escritorio > 0, "se perdió el envoltorio de escritorio");
  assert.ok(apilado > escritorio, "el apilado con «Volver al listado» salió de escritorio");
});

test("3. el «Volver» del teléfono usa el slot del shell y SunmiBackButton", () => {
  const pagina = codigoDe(PAGINA);
  // ── EL DESTINO DEJÓ DE SER FIJO, Y ESO ES EL ARREGLO ──────────────────
  //
  // Afirmaba el literal `href={LISTADO}`. Eso era incidental: lo que este
  // candado defiende es que la pantalla use el SLOT del shell y el botón del
  // KIT, y que no se invente un mecanismo propio.
  //
  // El destino ahora se calcula, porque a esta pantalla se llega por dos
  // caminos: del tablero del teléfono —que manda su contexto en la URL y espera
  // volver a ese período— y de la tabla de escritorio, que tiene su retorno en
  // `sessionStorage`. Volver siempre al listado pelado era el defecto:
  // reaparecía el período de hoy y había que renavegar.
  assert.match(
    pagina,
    /useAccionDePagina\(\s*\(\) => <SunmiBackButton href=\{destinoDeVuelta\} \/>/,
    "la pantalla no registra su acción en el slot genérico del shell"
  );
  assert.match(
    pagina,
    /const destinoDeVuelta = vinoDelTablero\(params\) \? urlDeVuelta\(params\) : LISTADO/,
    "el destino dejó de distinguir de dónde se vino: uno de los dos retornos se rompe"
  );
  assert.match(pagina, /from "@\/app\/context\/AccionDePaginaContext"/);
  assert.match(pagina, /from "@\/components\/sunmi\/SunmiBackButton"/);
  // Y el botón del kit sigue sin tocarse: lo que cambia es quién le pasa el href.
  assert.ok(
    !/SunmiBackButton\s*=|function SunmiBackButton/.test(pagina),
    "la pantalla redefinió el botón en vez de pasarle el destino"
  );

  // Y no se inventó un mecanismo propio ni se tocó el shell.
  assert.ok(!/AccionDePaginaProvider/.test(pagina), "la pantalla no monta su propio proveedor");
});

// ═══════════════════════════════════════════════════════════════════════════
// 4-5. EL BUSCADOR ES EL DEL ERP
// ═══════════════════════════════════════════════════════════════════════════

test("4. usa el SunmiCampoBusquedaVoz que ya existe, no uno nuevo", () => {
  const movil = codigoDe(MOVIL);
  assert.match(movil, /from "@\/components\/sunmi\/SunmiCampoBusquedaVoz"/);
  assert.match(movil, /<SunmiCampoBusquedaVoz/);
  assert.equal(PLACEHOLDER_BUSCADOR, "Buscar producto, código o categoría...");
  assert.ok(movil.includes("placeholder={PLACEHOLDER_BUSCADOR}"));

  // El Enter sigue entrando por el mismo handler que el escritorio: un lector
  // físico teclea el código y manda Enter, y eso lo resuelve la cascada.
  assert.match(movil, /onKeyDown=\{onTeclear\}/);
});

test("5. NO existe el botón «Escanear» pegado al buscador", () => {
  const movil = codigoDe(MOVIL);

  // Lo que se descartó es el botón ámbar al lado del campo. Se afirma sobre el
  // TEXTO exacto que tenía, y sobre que no quedó ningún botón que abra el
  // escáner en el bloque del buscador.
  assert.ok(!/"Escanear código"/.test(movil), "volvió el botón descartado");
  assert.ok(!/>\s*Escanear código\s*</.test(movil));

  // La cámara sigue accesible, pero desde "Más acciones", que es la superficie
  // aprobada menos invasiva mientras no haya una composición para ella.
  const posBuscador = movil.indexOf("<SunmiCampoBusquedaVoz");
  const posEscaner = movil.indexOf("onAbrirEscaner()");
  const posMasAcciones = movil.indexOf("TITULO_MAS_ACCIONES}");
  assert.ok(posEscaner > 0, "se perdió el acceso a la cámara");
  assert.ok(
    posEscaner > posMasAcciones,
    "el acceso a la cámara volvió al flujo principal en vez de vivir en Más acciones"
  );
  assert.ok(posEscaner > posBuscador + 500, "quedó un disparador de cámara pegado al buscador");
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. EL PRODUCTO ES UNA HOJA
// ═══════════════════════════════════════════════════════════════════════════

test("6. el producto se presenta en una hoja del kit, no en un overlay a mano", () => {
  const movil = codigoDe(MOVIL);
  assert.match(movil, /from "@\/components\/sunmi\/SunmiModalLayout"/);

  // Tres hojas: producto, más acciones e información general. Las tres con la
  // forma del kit, ninguna con una capa escrita a mano.
  const hojas = [...movil.matchAll(/forma="hoja"/g)];
  assert.equal(hojas.length, 3, "cambió la cantidad de hojas de la composición móvil");
  assert.ok(
    !/fixed inset-0/.test(movil),
    "hay una capa de modal escrita a mano: eso ya lo resuelve SunmiModalLayout"
  );

  // La ficha va SIN su tarjeta adentro de la hoja, y cierra sola al guardar.
  //
  // `onGuardado` dejó de ser `onCerrarProducto` a secas: el V23 le pasa además
  // QUÉ se guardó, para el aviso que queda arriba de la lista. Lo que este
  // candado defiende no cambió —que guardar CIERRA la hoja— y se afirma sobre
  // eso: el envoltorio tiene que seguir llamando a `onCerrarProducto`.
  assert.match(movil, /enHoja\n/);
  assert.match(movil, /onGuardado=\{/, "la ficha dejó de avisar cuando guarda");
  assert.match(
    movil,
    /onCerrarProducto\?\.\(\)/,
    "guardar dejó de cerrar la hoja: el salto a la línea siguiente se perdió"
  );

  const ficha = codigoDe(FICHA);
  assert.match(ficha, /const Envoltorio = enHoja \? "div" : SunmiCard/);
  // Y solo cierra cuando salió BIEN: el `return` del error va ANTES del aviso.
  assert.match(ficha, /setError\([\s\S]{0,80}\);\s*return;\s*\}[\s\S]{0,900}onGuardado\?\.\(\{/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 7. LO ADMINISTRATIVO NO OCUPA EL FLUJO FÍSICO
// ═══════════════════════════════════════════════════════════════════════════

test("7. PDF, ticket y cancelación no están expandidos en el flujo principal", () => {
  const movil = codigoDe(MOVIL);

  // Los cuatro existen, y los cuatro están DESPUÉS de que se abre la hoja de
  // "Más acciones". Si alguno subiera al flujo, su posición caería antes.
  const inicioHoja = movil.indexOf("open={masAcciones}");
  assert.ok(inicioHoja > 0, "se perdió la hoja de Más acciones");

  for (const texto of ["PDF de envío", "PDF de recepción", "Imprimir ticket POS", "Cancelar transferencia"]) {
    const pos = movil.indexOf(texto);
    assert.ok(pos > 0, `desapareció «${texto}»`);
    assert.ok(pos > inicioHoja, `«${texto}» volvió al flujo físico`);
  }

  // Y en la página, la card de acciones quedó acotada a escritorio.
  const pagina = codigoDe(PAGINA);
  // Recibiendo, desde 1024 px se apaga (las acciones van en la franja de
  // `RecepcionEscritorio`). Las dos ramas empiezan en `hidden md:block`.
  const posDiv = pagina.indexOf('<div className={puedeRecibir ? "hidden md:block lg:hidden" : "hidden md:block"}>');
  const posAcciones = pagina.indexOf("<AccionesRecepcion");
  assert.ok(posDiv > 0 && posAcciones > posDiv, "la card de acciones sigue expandida en el teléfono");

  // La información general tampoco: se llega por la hoja, con el MISMO componente.
  assert.match(movil, /<TransferenciaHeader item=\{item\} \/>/);
});

// ═══════════════════════════════════════════════════════════════════════════
// 8. EL ESCRITORIO NO SE REHIZO
// ═══════════════════════════════════════════════════════════════════════════

test("8. escritorio conserva su composición y sus contratos", () => {
  const ws = codigoDe(WORKSPACE);

  // Las piezas del escritorio siguen ahí, con el mismo contrato.
  assert.match(ws, /<ResumenControlFisico resumen=\{resumen\} filtro=\{filtro\} onFiltrar=\{setFiltro\} \/>/);
  // Desde el 2026-12-01 el filtro de estado es el estándar (`SunmiFiltroEstado`)
  // y no el par de botones de «Pack | Un».
  assert.match(ws, /<SunmiFiltroEstado/, "el escritorio perdió su filtro de estado");
  assert.doesNotMatch(ws, /<SunmiSelectorUnidad/, "volvió el selector de pack/unidad como filtro");
  assert.match(ws, /<SunmiChipsFiltro/, "el escritorio perdió sus chips de categoría");
  assert.match(ws, /className="hidden lg:grid lg:grid-cols-2 gap-3 items-start"/);
  // El título de sección es `SunmiTituloSeccion` desde el 2026-12-02: el
  // `SectionHead` de `detallePresentacion` era copia exacta y pasó al kit. Lo que
  // se afirma no cambia: el título sigue ahí, con el mismo texto.
  assert.match(ws, /<SunmiTituloSeccion\s*\n\s*title="Control de recepción"/);

  // Y todo eso vive detrás del corte `md`, así que de 768 px para arriba se
  // dibuja exactamente lo que se dibujaba antes.
  // `lg:hidden`: desde 1024 px la reemplaza `RecepcionEscritorio`, y de 768 a
  // 1023 se dibuja exactamente lo de antes.
  const escritorio = ws.indexOf('<div className="hidden md:block lg:hidden space-y-3">');
  assert.ok(escritorio > 0, "se perdió el envoltorio de escritorio");
  for (const marca of ["<ResumenControlFisico", "<SunmiFiltroEstado", "<SunmiChipsFiltro", "hidden lg:grid"]) {
    assert.ok(ws.indexOf(marca) > escritorio, `${marca} quedó fuera del envoltorio de escritorio`);
  }

  // La ficha de escritorio NO va en hoja: su default es la tarjeta de siempre.
  const ficha = codigoDe(FICHA);
  assert.match(ficha, /enHoja = false/, "la ficha cambió su default y eso movería el escritorio");
});

test("8b. UNA sola lógica: la composición móvil no decide nada", () => {
  const movil = codigoDe(MOVIL);

  // No busca, no filtra, no resuelve códigos y no llama a ningún endpoint.
  for (const prohibido of [
    "productosVisibles(", "resumenDeRecepcion(", "categoriasDelRemito(",
    "resolverEntrada(", "fetch(", "useMemo(",
  ]) {
    assert.ok(
      !movil.includes(prohibido),
      `la composición móvil está decidiendo por su cuenta: «${prohibido}»`
    );
  }

  // ── SU ESTADO SE ENUMERA POR NOMBRE, NO SE CUENTA ──────────────────────
  //
  // Contaba `useState(` y exigía 2. El V23 sumó un tercero —el aviso de lo que
  // se acaba de guardar— y el candado se puso rojo, con razón: había que
  // mirarlo. Pero subir el número a 3 no afirma nada, porque un 3 puede ser
  // "dos hojas y un aviso" o "dos hojas y el filtro que se trajo del cerebro".
  //
  // Enumerados por nombre, el candado dice QUÉ puede guardar el móvil. Los tres
  // son presentación: dos hojas abiertas y un aviso efímero. El día que aparezca
  // un cuarto hay que nombrarlo acá y decir por qué no es negocio.
  const estados = [...movil.matchAll(/const \[(\w+), set\w+\] = useState\(/g)].map((m) => m[1]);
  assert.deepEqual(
    estados.sort(),
    ["guardado", "infoGeneral", "masAcciones"],
    "la composición móvil se guardó estado que no es de presentación"
  );

  // Y el cerebro le pasa lo que ya calculó.
  const ws = codigoDe(WORKSPACE);
  assert.match(ws, /<RecepcionMovil/);
  for (const prop of ["resumen={resumen}", "categorias={categorias}", "onRevisar={onRevisar}"]) {
    assert.ok(ws.includes(prop), `el cerebro dejó de pasarle ${prop}`);
  }

  // ── EL ORDEN DEL TELÉFONO TAMBIÉN LO DECIDE EL CEREBRO ──────────────────
  //
  // Decía `visibles={visibles}`. El V15 manda lo no declarado al TOPE en el
  // teléfono, y ese reordenamiento vive en el workspace y no acá: la lista sale
  // de `productosVisibles`, que comparten las dos superficies, y reordenarla
  // allá movería escritorio.
  //
  // Lo que este candado sigue defendiendo es lo mismo de antes: que la
  // composición móvil reciba la lista hecha y no se arme una. Por eso se exige
  // que `visiblesMovil` DERIVE de `visibles` —misma fuente, solo otro orden— y
  // que el móvil no ordene nada por su cuenta.
  assert.ok(ws.includes("visibles={visiblesMovil}"), "el cerebro dejó de pasarle la lista del móvil");
  assert.match(ws, /const visiblesMovil = useMemo\(/, "el orden del móvil dejó de vivir en el cerebro");
  assert.match(ws, /\[\.\.\.visibles\]\.sort\(/, "la lista del móvil dejó de derivar de `visibles`");
  assert.ok(!movil.includes(".sort("), "la composición móvil se puso a ordenar por su cuenta");
});

// ═══════════════════════════════════════════════════════════════════════════
// 9-10. LA REGLA DE CONFIRMAR, Y NADA DE BACKEND
// ═══════════════════════════════════════════════════════════════════════════

test("9. confirmar sigue bloqueado mientras queden productos sin revisar", () => {
  const movil = codigoDe(MOVIL);

  // El deshabilitado se DERIVA del resumen, no de una segunda cuenta.
  assert.match(movil, /const pendientes = resumen\?\.pendientes \?\? 0/);
  assert.match(movil, /const todoRevisado = pendientes === 0 && \(resumen\?\.totalRemito \?\? 0\) > 0/);

  // ── AHORA SON DOS IMPEDIMENTOS, NO UNO ──────────────────────────────────
  //
  // Decía `disabled={!todoRevisado || confirmando}`. El V15 agrega el segundo
  // caso del diseño: una diferencia que nadie explicó también traba el cierre.
  // No es aflojar el candado — es que ahora hay más razones para no dejar
  // confirmar, y las dos siguen derivando del mismo resumen.
  //
  // `trabado` junta las dos para que el botón tenga UNA condición y el aviso
  // pueda decir cuál de las dos es. Si el botón las evaluara por su cuenta,
  // podrían decir cosas distintas.
  // El V16 sumó la tercera causa: un no declarado agregado en cero es un
  // borrador, y confirmarlo sería cerrar el remito con una línea que no
  // informa nada. Las tres van en la MISMA condición.
  assert.match(movil, /const trabado = !todoRevisado \|\| sinMotivo > 0 \|\| sinCargar > 0/);
  assert.match(movil, /const sinCargar = \(item\?\.items \|\| \[\]\)\.filter\(/);
  assert.match(movil, /disabled=\{trabado \|\| confirmando\}/);

  // ── EL AVISO SE FUE EN EL V16; LA REGLA NO ──────────────────────────────
  //
  // Este candado exigía `const avisoDeCierre =` y el texto "diferencias sin
  // motivo". Ese renglón se sacó de la barra porque era el tercer lugar
  // contando lo mismo, y con él se fue la constante: dejarla habría sido código
  // muerto con un candado defendiéndolo.
  //
  // Lo que se exige ahora es que no haya vuelto por otra puerta —que el botón
  // no evalúe las dos causas por su cuenta— y que `sinMotivo` siga derivándose
  // de las líneas. Sin esto, alguien podría dejar `trabado` intacto y aun así
  // habilitar el botón desde otro lado.
  assert.ok(!movil.includes("avisoDeCierre"), "volvió el aviso que el V16 sacó de la barra");
  assert.match(movil, /const sinMotivo = \(item\?\.items \|\| \[\]\)\.filter\(/);
  assert.equal(
    (movil.match(/disabled=\{trabado/g) || []).length,
    1,
    "hay más de un lugar decidiendo si se puede confirmar"
  );

  // Y el servidor sigue siendo la autoridad: la guarda no se tocó.
  const confirmar = codigoDe("app/api/transferencias/confirmar-recepcion/route.js");
  assert.match(confirmar, /PRODUCTOS_SIN_REVISAR/, "se perdió la guarda del servidor");
  assert.match(confirmar, /originalesSinRevisar\(/);
});

test("10. ninguna modificación de schema, migraciones ni endpoints", () => {
  // Se afirma sobre el CONTENIDO, no sobre el diff: un candado que mira `git`
  // no corre en la imagen, y uno que mira el diff afirma sobre la rama y no
  // sobre el código. Lo que tiene que seguir cierto es que las piezas de esta
  // tanda no llaman a ningún endpoint nuevo ni tocan Prisma.
  const movil = codigoDe(MOVIL);
  const filtro = codigoDe("components/sunmi/SunmiFiltroEstado.jsx");

  for (const src of [movil, filtro]) {
    assert.ok(!/fetch\(/.test(src), "una pieza de presentación está llamando a la API");
    assert.ok(!/prisma/i.test(src), "una pieza de presentación nombra Prisma");
    assert.ok(!/\/api\/transferencias\/(revisar-producto|confirmar-recepcion|guardar-recepcion)/.test(src));
  }

  // La única migración de esta línea de trabajo sigue siendo la que ya está en
  // producción, y esta tanda no agrega ninguna.
  // ── EL CONTEO SUBIÓ A 9, Y SE ACTUALIZA A PROPÓSITO ───────────────────
  //
  // La V2 móvil no traía migraciones y este candado lo fijaba en 8. El
  // 2026-09-09 entró `20260909170000_presentacion_envio_snapshot`, que es de
  // OTRA tanda —la del formato de origen— y está autorizada: congela en qué
  // presentación salió la mercadería para que editar el catálogo no reescriba
  // un remito ya despachado.
  //
  // Lo que este candado sigue afirmando es que nadie agregue una migración sin
  // que se note. Por eso se nombran las dos.
  const migraciones = fs
    .readdirSync(path.join(RAIZ, "prisma/migrations"))
    .filter((d) => /^\d/.test(d));
  // El 2026-09-10 entro la tercera: `20260910120000_presentacion_adoptada_en_recepcion`,
  // que registra QUIEN y CUANDO adopto la presentacion actual sobre una linea
  // historica. Dos columnas nulables y una FK, sin backfill.
  // Y el 2026-09-13 la cuarta: `20260913120000_acuerdo_deposito_local`, que saca
  // el corte de semana del código y lo pone en la relación depósito–local. Una
  // tabla nueva, sin tocar ninguna columna y sin backfill. Se declara acá porque
  // eso es lo que este conteo existe para obligar.
  // 14 desde el 2026-09-15: entra además `20260915200000_codigo_barra_unico_por_ubicacion`,
  // que NO es aditiva —tiene un DROP de índice— pero AFLOJA: reemplaza el unique
  // por grupo por uno por creador, así que todo lo que entraba antes entra ahora.
  // 13 desde el 2026-09-15: entra además `20260915180000_oferta_redondeo_y_precio_exacto`,
  // aditiva, dos columnas opcionales en `OfertaLinea`.
  // 12 desde el 2026-09-15: entra `20260915120000_borrar_oferta_con_escala_vieja`,
  // la que borra la única oferta cargada antes del arreglo de escala. Es de
  // DATOS y no de esquema, así que no toca nada de lo que este candado defiende.
  // 15 desde el 2026-09-16: entra `20260916120000_configuracion_lista_por_proveedor`,
  // que saca del código el rango de aumento esperado, el recargo y los impuestos
  // adicionales de las listas de proveedor y los pone en la ficha del proveedor.
  // Cinco columnas nullable en `Proveedor` y una en `ImportacionListaProveedor`,
  // sin DROP y sin backfill. Se declara acá porque eso es lo que este conteo
  // existe para obligar.
  // 16 desde el 2026-09-16: entra `20260916140000_receta_de_lectura_de_listas`,
  // que guarda por proveedor CÓMO se lee su lista de precios —el mapa de
  // columnas y la firma del archivo con el que se confirmó— y qué se decidió
  // para cada importación. Dos columnas en `Proveedor`, tres en la cabecera de
  // importación y una en la fila; todas nullable, sin DROP y sin backfill.
  // 17 desde el 2026-09-17: entra
  // `20260917120000_lectura_por_producto_y_fuera_de_rango`, que guarda por
  // producto y proveedor CÓMO se lee su precio —para no volver a preguntar lo
  // que Emanuel ya contestó— y deja registrado cuándo una persona aceptó un
  // costo que NO cae en el rango del proveedor. Una tabla nueva y dos columnas
  // nullable, sin DROP y sin backfill.
  // 18 desde el 2026-09-17: entra `20260917130000_modo_de_lista_y_no_lo_cambio`,
  // que guarda para qué se subió una lista de proveedor —actualizar precios o
  // solo controlarlos— y qué productos se dejan sin cambiar para ese proveedor.
  // Es de otra tanda, no toca nada de transferencias, y es aditiva: una columna
  // nullable y una tabla nueva, sin DROP y sin backfill.
  // 19 desde el 2026-09-17: entra `20260917150000_precios_por_columna`, que
  // guarda por fila de importación lo que decía CADA columna de precio del
  // archivo, para poder cambiar con qué columna se leyó una lista sin volver a
  // subirla. Es de otra tanda, no toca nada de transferencias, y es aditiva: una
  // sola columna nullable, sin DROP y sin backfill.
  // ── Y EL 2026-09-20 ENTRÓ LA VIGÉSIMA ──────────────────────────────────
  //
  // `20260920120000_recepcion_motivo_y_sueltas`: tres columnas nullable sobre
  // `PedidoProveedorDetalle` —el motivo de una diferencia, su detalle y las
  // unidades sueltas— para la hoja de corregir una línea al recibir un pedido a
  // proveedor. Aditiva, sin backfill y de OTRO módulo. Se nombra acá porque
  // este candado existe para que ninguna migración aparezca sin que se note.
  // 21 desde el 2026-09-20: entra
  // `20260920190000_decision_de_precio_por_proveedor`, una tabla nueva que
  // guarda lo que ya se decidió sobre el precio de un producto de un proveedor
  // —aceptar el de la factura o dejar el propio— con los dos precios que se
  // compararon, para que la próxima factura no vuelva a preguntar lo mismo. Es
  // de otra tanda, no toca nada de transferencias, y es aditiva: una tabla
  // nueva, sin DROP y sin backfill.
  // 22 desde el 2026-09-20: entra `20260920223000_linea_de_factura_revisada`,
  // tres columnas nullable —más una booleana con default— sobre
  // `ComprobanteLinea`, para que la marca de "renglón controlado" deje de ser
  // estado de React y sobreviva a un refresco. Es de otra tanda, no toca nada
  // de transferencias, y es aditiva: sin DROP y sin backfill.
  // 23 desde el 2026-09-21: entra `20260921020000_pedido_nacido_de_factura`, una
  // columna booleana con default false en `PedidoProveedor`. Marca los pedidos
  // que nacen de una factura —llegó mercadería de un proveedor al que nadie le
  // pidió nada— y es de otra tanda: no toca nada de acá, no tiene DROP y no
  // tiene backfill. Se declara porque eso es lo que este conteo obliga.
  // 24 desde el 2026-09-21: entra `20260921160000_llamada_lector_detalle`, una
  // columna de texto nullable en `LlamadaLector` para guardar lo que contestó el
  // servicio de lectura. Aditiva, sin DROP y sin backfill, y de otro módulo: se
  // declara porque eso es lo que este conteo obliga.
  // 25 desde el 2026-09-21: entra `20260921180000_receta_explicada_y_kilos`,
  // cinco columnas nullable —tres en `RecetaProveedor` para la explicación en
  // castellano de cómo se lee el papel del proveedor, y dos en
  // `ComprobanteLinea` para los kilos y el descuento del renglón—. Aditiva, sin
  // DROP y sin backfill, y de otro módulo: se declara porque eso es lo que este
  // conteo obliga.
  // 26 desde el 2026-09-22: entra `20260922010000_giro_de_la_foto`, una columna
  // entera nullable en `ComprobanteArchivo` con los grados que alguien eligió
  // para ver derecha la foto de un comprobante. Aditiva, sin DROP y sin
  // backfill, y de otro módulo: se declara porque eso es lo que este conteo
  // obliga.
  // Sube a 27 el 2026-09-22: entró `20260922040000_recepcion_sobrevive_al_refresco`,
  // tres columnas nullables para que lo corregido en la recepción no se
  // pierda al refrescar. De otra tanda y declarada acá a propósito.
  // Sube a 28 el 2026-09-22: entró `20260922110000_subtotal_corregido`, la
  // columna donde queda el subtotal que alguien —o la cuenta del papel—
  // dijo que dice el renglón, sin pisar lo que el lector leyó.
  // Sube a 29 el 2026-09-22: entró `20260922143000_restaurar_costo_hamburguesa`,
  // que devuelve el costo y el precio de venta que un cierre escribió mal. Es
  // de DATOS y toca dos columnas de seis filas nombradas, con el valor viejo
  // en el WHERE para no pisar una corrección posterior.
  // Sube a 30 el 2026-09-22: entró `20260922150000_variacion_normal_de_precios`,
  // la columna donde cada proveedor dice cuánto se le mueve el precio sin que
  // sea raro. Aditiva, con default 10 y sin backfill.
  // Sube a 31 el 2026-09-22: entró `20260922170000_conceptos_del_pie`, la
  // columna JSON con todo lo que el papel imprime entre el subtotal y el
  // total. Aditiva, nullable, sin backfill.
  // Sube a 32 el 2026-09-23: entró `20260923120000_costo_con_el_pie_del_245`,
  // una migración de DATOS —no de schema— que corrige el costo de los cuatro
  // productos del pedido 245 que se cerraron con "Aceptar el precio nuevo"
  // antes de que el precio llevara los conceptos del pie adentro. No agrega ni
  // borra columnas: son UPDATE con el valor viejo en el WHERE. Se declara acá
  // porque eso es lo que este conteo existe para obligar.
  // Sube a 33 el 2026-09-23: entró `20260923205422_pagos_a_proveedores`, las
  // dos tablas de Finanzas —cuenta por pagar de una compra y sus pagos— con su
  // enum. Aditiva y sin backfill: no toca ninguna tabla de recepción.
  // Sube a 34 el 2026-09-24: entró `20260924230000_semana_operativa_ubicacion`,
  // la tabla de vigencias de la semana operativa de cada ubicación con su enum,
  // un CHECK y un único parcial. Aditiva, sin DROP; SÍ tiene backfill, pero solo
  // INSERTA en la tabla nueva leyendo `AcuerdoDepositoLocal`, que no se modifica.
  // No toca ninguna tabla de recepción.
  // Sube a 35 el 2026-09-25: entró `20260925195156_stock_ingresado_congelado`,
  // un enum y dos columnas nullable sin default en `PedidoProveedorDetalle`
  // —lo que una línea de COMPRA sumó al stock—. Aditiva, sin backfill. No toca
  // ninguna tabla de recepción de transferencias.
  // Sube a 36 el 2026-09-26: entró `20260926020000_decision_precio_costo_observado`,
  // una columna nullable sin default en `DecisionDePrecioProveedor`. Aditiva,
  // sin backfill. No toca ninguna tabla de recepción de transferencias.
  // Sube a 37 el 2026-09-26: entró `20260926122404_cierre_sin_conteo`, un valor
  // de enum en `EstadoCierrePreparacion` y tres columnas nullable sin default en
  // `CierrePreparacion` —la resolución administrativa de un corte vencido—.
  // Aditiva, sin backfill. No toca ninguna tabla de recepción de transferencias.
  // Sube a 38 el 2026-09-26: entró `20260926195732_correccion_caja`, una tabla
  // nueva y vacía para las correcciones históricas de caja. Aditiva, sin
  // backfill. No toca ninguna tabla de recepción de transferencias.
  // Sube a 39 el 2026-09-27: entró `20260927120000_libro_stock`, el libro
  // histórico físico de stock. Dos tablas nuevas y un trigger sobre StockLocal que
  // registra cada cambio; no cambia ninguna columna, y la recepción escribe
  // StockLocal igual que antes —probado con `pruebas-db/recepcionTransferencias`
  // con el trigger activo—.
  // Sube a 40 el 2026-09-28: entró `20260928180000_libro_stock_baja_atomica`, que
  // reemplaza la función del trigger del libro para que la BAJA no dependa del
  // orden de las sentencias. No cambia ninguna tabla ni columna, y la recepción
  // escribe StockLocal igual que antes.
  // Y a 41 el mismo día: entró `20260928150000_stock_diario_indice`, un solo
  // índice sobre `MovimientoStock` para el Stock Diario. Aditiva, sin tocar
  // ninguna tabla de transferencias ni rellenar nada.
  // Sube a 42 el 2026-09-29: entró `20260929120000_libro_costos`, el Libro de
  // Costos INERTE —tres tablas nuevas, sus funciones y la inmutabilidad—. No
  // crea triggers sobre ninguna tabla existente hasta que se lo active, así que
  // la recepción escribe igual que antes.
  // Y a 43 el mismo día: entró `20260929200000_libro_costo_activacion`, que
  // enciende ese libro. Desde ahí cada escritura de costo de `ProductoBase` y
  // `ProductoLocal` deja además una versión, por triggers AFTER que no cambian
  // la fila: la recepción escribe los mismos valores que antes.
  // Y a 44 el mismo día: entró `20260929230000_gastos`, tablas nuevas de
  // Finanzas —gasto, su pago, las categorías y el dueño de un movimiento de
  // caja—. No toca transferencias ni
  // ninguna tabla que la recepción escriba.
  // Sube a 45 el 2026-09-30: entró `20260930120000_auditoria_stock_motivo_principal`,
  // una columna nullable en `AuditoriaStock` con un CHECK. La recepción escribe
  // AuditoriaStock y la deja en NULL, como toda fila que no la informa: no
  // cambia lo que la recepción escribe.
  // Sube a 46 el 2026-10-02: entró `20261002120000_caja_por_operador`, solo
  // índices sobre `Turno` (la caja abierta es del operador). No toca
  // transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 47 el 2026-10-03: entró `20261003120000_cobro_offline`, una tabla
  // nueva con su enum, sin claves foráneas. No toca ninguna tabla existente.
  // Sube a 48 el 2026-10-04: entró `20261004120000_verificacion_efectivo`, dos
  // tablas nuevas de Tesorería con FK hacia `CajaMovimiento`, `Local` y
  // `Usuario`. No altera ninguna tabla existente ni ninguna que la recepción
  // escriba.
  // Sube a 49 el 2026-10-04: entró `20261004200000_turno_operativo`, el catálogo
  // de turnos por local y dos columnas NULL en `Turno` y `VerificacionEfectivo`.
  // No toca transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 50 el 2026-10-05: entró `20261005100000_correccion_turno_operativo_de_caja`,
  // que solo reemplaza el cuerpo de una función de trigger de `Turno`. No toca
  // transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 51 el 2026-10-06: entró `20261006120000_vinculo_integracion`, una
  // tabla nueva (`VinculoIntegracion`) con FK a `Usuario`. No toca
  // transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 52 el 2026-10-06: entró `20261006150000_delegacion_integracion`, una
  // tabla nueva (`DelegacionIntegracion`) con FK a `VinculoIntegracion`. No toca
  // transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 53 el 2026-10-08: entró `20261008120000_receta_dyssa_iva_por_renglon`,
  // un paso de datos sobre `RecetaProveedor`, sin DDL. No toca transferencias
  // ni ninguna tabla que la recepción escriba.
  // Sube a 54 el 2026-10-09: entró `20261009222956_escalada_a_pro`, una columna
  // nullable en `LlamadaLector` y una tabla nueva (`RecetaPropuestaProveedor`)
  // con FK a `Proveedor`. No toca transferencias ni ninguna tabla que la
  // recepción escriba.
  // Sube a 55 el 2026-10-10: entró `20261010004408_lectura_en_segundo_plano`,
  // dos columnas nullable en `ComprobanteProveedor` y una en `LlamadaLector`.
  // No toca transferencias ni ninguna tabla que la recepción escriba.
  // Sube a 56 el 2026-10-10: entró `20261010025546_tokens_de_cada_llamada`,
  // tres columnas nullable en `LlamadaLector`. No toca transferencias.
  // Sube a 57 el 2026-10-10: entró `20261010123108_recibir_sin_cerrar`, dos
  // columnas en `PedidoProveedor`, una nullable en `LlamadaLector` y la tabla
  // nueva `CorreccionManualRenglon`. Aditiva, sin backfill. No toca
  // transferencias.
  // Sube a 58 el 2026-10-10: entró `20261010130441_lectura_interpretada`, tres
  // columnas nullable en `ComprobanteLinea` y una en `ComprobanteProveedor`,
  // más la explicación de las recetas de proveedor. No toca transferencias.
  // Sube a 59 el 2026-10-10: entró `20261010180000_explicacion_por_tipo`, la
  // tabla `ExplicacionPorTipo`, el CAE del comprobante y las columnas de
  // formato que salen de `RecetaProveedor`. No toca transferencias.
  // Sube a 60 el 2026-10-12: entró `20261012120000_pedido_cancelado`, dos
  // columnas nullable en `PosTransferencia` (el pedido, no el remito) para
  // marcarlo cancelado en vez de borrarlo. No toca transferencias.
  // Sube a 61 el 2026-10-14: entró `20261014165350_cierre_forzado`, una columna
  // nullable en `CierrePreparacion` y otra en `Turno`. No toca transferencias.
  // Sube a 62 el mismo día: `20261014191303_caja_de_cuenta_y_retiro_intervenido`,
  // una columna nullable en `Turno` y otra en `RetiroPreparacion`. No toca
  // transferencias.
  // Sube a 63 el 2026-10-15: `20261015120000_tipo_egreso_caja`, un enum y una
  // columna nullable en `CajaMovimiento`. No toca transferencias.
  // Sube a 64 el mismo día: `20261015140949_consumo_personal_y_archivo_de_gasto`,
  // tres tablas nuevas y una categoría de gasto. No toca transferencias.
  // Sube a 65 el mismo día: `20261015154425_empleados`, dos tablas, dos
  // columnas nullable y el relleno de empleados. No toca transferencias.
  // Sube a 66 el mismo día: `20261015164915_compra_con_saldo`, una tabla
  // nueva con quién confirmó recibir dejando deuda. No toca transferencias.
  // Sube a 67 el mismo día: `20261015232632_operadores_y_empleados_por_local`,
  // el local de cada operador y empleado. No toca transferencias.
  // Sube a 68 el 2026-10-17: `20261017120000_permiso_ventas_ver_dia`, solo
  // agrega un permiso a roles existentes. No toca transferencias.
  // Sube a 69 el 2026-10-18: `20261018120000_permisos_proveedores_dueno_local`,
  // solo agrega permisos de proveedores a DUEÑO_LOCAL. No toca transferencias.
  // Sube a 70 el 2026-10-18: `20261018180000_permisos_proveedores_eliminar_y_listas`,
  // dos permisos más de proveedores para DUEÑO_LOCAL. No toca transferencias.
  // Sube a 71 el 2026-10-19: `20261019120000_operador_sesion_invalidada_en`, una
  // columna nula en OperadorLocal para cerrar la sesión de PIN al cerrar la caja.
  // Sube a 72 el 2026-10-19: `20261019180000_usuario_sesion_invalidada_en`, una
  // columna nula en Usuario: la sesión de la cuenta no vence por reloj.
  // Sube a 73 el 2026-10-19: `20261019190000_cobros_offline_turno_terminado_a_pendiente`,
  // un UPDATE de CobroOffline al sacar el corte por horario. No toca transferencias.
  // Sube a 74 el 2026-10-19: `20261019200000_gasto_modalidad_sueldo`, una columna
  // nula en Gasto con su relleno para los sueldos del POS. No toca transferencias.
  // Sube a 76 el 2026-10-20: `20261020120000_control_de_stock` (dos tablas y una
  // columna nula en AuditoriaStock) y `20261020120100_permisos_control_stock_dueno_local`
  // (dos permisos para DUEÑO_LOCAL). No tocan transferencias.
  // Sube a 77 el mismo día: `20261020180000_permisos_control_stock_encargado`,
  // los mismos dos permisos para ENCARGADO. No toca transferencias.
  // Sube a 78 el 2026-10-20: `20261020200000_control_stock_diferencias`, dos
  // columnas nulas y una tabla nueva del Control de stock. No toca transferencias.
  // Sube a 79 el mismo día: `20261020210000_control_stock_decision_no_contados`,
  // dos columnas nulas en `ControlStock`. No toca transferencias.
  // Sube a 80 el 2026-10-22: `20261022120000_descartar_propuesta_coca_cola_sin_factura`,
  // borra una receta PROPUESTA de Coca-Cola. No toca transferencias.
  // Sube a 81 el 2026-10-22: `20261022180000_control_stock_sistema_al_contar`,
  // una columna nula en `ConteoControlStock`. No toca transferencias.
  // Sube a 82 el 2026-10-22: `20261022215306_deposito_revision_de_linea`, una
  // columna nula en `PosTransferenciaDetalle` (el pedido, no la transferencia).
  // Sube a 83 el 2026-10-24: `20261024000040_lista_producto_que_no_viene`, una
  // tabla nueva para "No viene en esta lista". No toca transferencias.
  // Sube a 84 el 2026-10-24: `20261024120000_permiso_turnos_y_cierres`, un
  // permiso más en el rol DUEÑO_LOCAL. No toca transferencias.
  // Sube a 85 el 2026-10-24: `20261024135738_lista_kilos_por_pieza`, dos
  // columnas nulas para los kilos de la pieza en las listas de proveedor. No
  // toca transferencias.
  // Sube a 86 el 2026-10-24: `20261024164309_lista_renglon_que_no_es_el_producto`,
  // una tabla nueva para el «No» de "Pueden ser de…" en las listas de
  // proveedor. No toca transferencias.
  // Sube a 87 el 2026-10-24: `20261024190123_lista_producto_sumado`, una tabla
  // nueva para los aceptados de "Pueden ser de…". No toca transferencias.
  // Sube a 88 el 2026-10-24: `20261024193235_lista_sumados_de_antes`, de datos:
  // reconstruye la marca de los «✓ Sí» de antes en las listas de proveedor. No
  // toca transferencias.
  // Sube a 89 el 2026-10-24: `20261024204758_lista_pueden_ser`, aditiva: guarda
  // el paquete 2 de una lista de proveedor. No toca transferencias.
  // Sube a 90 el 2026-10-26: `20261026005002_detalle_llego_sin_papel`, aditiva:
  // una columna nula en la línea de un pedido a proveedor. No toca transferencias.
  // Sube a 91 el 2026-10-26: `20261026030000_comprobante_linea_acomodo`, aditiva:
  // una columna nula en la fila de un comprobante de proveedor. No toca transferencias.
  // Sube a 92 el 2026-10-26: `20261026032827_renglon_no_vino_y_corregido`, aditiva:
  // dos columnas en la fila de un comprobante de proveedor. No toca transferencias.
  // Sube a 93 el 2026-10-28: `20261028120000_arcor_362_pie_leido`, de datos: el pie
  // leído de UN comprobante de proveedor (Arcor #362). No toca transferencias.
  // Sube a 94 el 2026-10-28: `20261028180000_preparado_tres_decimales`, ensancha
  // `PosTransferenciaDetalle.preparado` a (13,3) para los kilos que pesa el
  // depósito. Es el pedido, no la transferencia ni su recepción.
  // Sube a 95 el 2026-10-28: `20261028200000_detalle_resuelto_por_deposito`, aditiva:
  // qué depósito resolvió cada renglón de un pedido. No toca la recepción.
  // Sube a 96 el 2026-10-29: `20261029120000_maximo_stock_por_categoria`, aditiva:
  // una tabla nueva para el filtro Stock alto del Control de stock. No toca la recepción.
  // Sube a 97 el 2026-10-30: `20261030220000_precios_bajo_su_regla`, de datos: sube
  // precios de venta de `ProductoLocal` a lo que da su regla. No toca la recepción.
  // Sube a 98 el 2026-10-30: `20261030230000_precios_sin_regla`, de datos: precio y
  // margen de las filas de `ProductoLocal` sin margen. No toca la recepción.
  // Sube a 99 el 2026-10-30: `20261030235000_promociones_vuelven`, de datos: 12 combos
  // vuelven a su precio de antes. No toca la recepción.
  // Sube a 100 el 2026-10-31: `20261031120000_transferencia_presentacion_valorizada`,
  // seis columnas nullable en `TransferenciaDetalle` con la presentación con la
  // que se valorizó cada línea, y su relleno. No cambia cómo se cuenta lo recibido.
  // Sube a 101 el 2026-10-31: `20261031180000_fila_lista_contenido_ml`, aditiva: una
  // columna nula en `ImportacionListaFila`. Es de listas de proveedor, no de la recepción.
  // Sube a 102 el 2026-11-03: `20261103120000_precios_del_30_10_vuelven_a_su_regla`, de
  // datos: corrige las dos correcciones de precios del 30/10. No toca la recepción.
  // Sube a 103 el 2026-11-03: `20261103142413_pedido_cambiar_por_otro`, aditiva: una
  // columna nula en `PosTransferenciaDetalle` (el producto que va en lugar del
  // pedido) y otra en `TransferenciaDetalle` (`reemplazaABaseId`, lo que el local
  // pidió). La recepción solo la LEE para decir "Pediste …, va …"; no cambia cómo
  // se cuenta lo recibido ni el stock que entra.
  // Sube a 104 el 2026-11-03: `20261103210000_recargo_fijo_en_cada_unidad`, de
  // datos: recalcula precios de venta con recargo fijo por unidad. No toca la recepción.
  // Sube a 105 el 2026-11-03: `20261103230000_tercer_nivel_empaque`, columnas nulas
  // del tercer nivel de empaque. Agrega `TransferenciaDetalle.sueltosPorUnidadCongelado`,
  // que nadie escribe ni lee todavía (la recepción la usará en la tanda 5); no cambia
  // cómo se cuenta lo recibido ni el stock que entra.
  // Sube a 106 el 2026-11-04: `20261104120000_nombre_del_bulto`, una columna nula en
  // `ProductoBase` (cómo se llama el bulto). No toca la recepción.
  // Sube a 107 el 2026-11-04: `20261104200000_componente_con_sueltos_congelados`,
  // una columna nula en `VentaDetalleComponente` (tanda 9). No toca la recepción.
  // Sube a 108 el 2026-11-05: `20261105220000_lista_machea_por_nombre_vinculado`,
  // un valor al final del enum `TipoCoincidenciaLista` (listas de precios). No
  // toca la recepción.
  // Sube a 109 el 2026-11-07: `20261107025108_propuesta_ia_renglon`, una tabla
  // nueva `PropuestaIaRenglon` (la IA propone en los renglones dudosos de la
  // recepción de compras). No toca transferencias.
  // Sube a 110 el 2026-11-07: `20261107180000_mortadela_paladini_vuelve_a_su_precio`,
  // un paso de datos que devuelve el costo de la Mortadela Paladini a su precio
  // de antes del pedido 530, autorizado por Emanuel. No toca transferencias.
  // No se lee el número de las carpetas: contarlas contra sí mismas no atajaría
  // una migración de contrabando, que es lo único que este conteo afirma.
  // Sube a 111 el 2026-11-10: `20261110120000_descuento_aplica_a`, una columna
  // nula en `ComprobanteLinea` (a qué productos aplica un descuento del papel).
  // No toca transferencias.
  // Sube a 112 el 2026-11-11: `20261111120000_hoja_impresa`, una columna nula
  // en `ComprobanteProveedor` (en qué hoja dice estar el papel). No toca
  // transferencias.
  // Sube a 113 el 2026-12-03: `20261203120000_importes_venta_corregida`, un
  // paso de datos sobre el recargo y la ganancia de las ventas corregidas. No
  // toca transferencias.
  // Sube a 114 el 2026-12-03: `20261203200000_costo_de_cada_llamada`, dos
  // columnas nulas en `LlamadaLector` (tokens de entrada y costo). No toca
  // transferencias.
  // Sube a 115 el 2026-12-03: `20261203230000_mcp_oauth`, cuatro tablas nuevas
  // del servidor MCP y su OAuth, sin tocar ninguna existente. No toca
  // transferencias.
  // Sube a 116 el 2026-12-04: `20261204010000_mcp_escritura`, una columna nula
  // en `McpLlamada` y la tabla `McpConfirmacion`. No toca transferencias.
  // Sube a 117 el 2026-12-04: `20261204120000_bitacora_origen`, una columna
  // nula en `AuditoriaBitacora`. No toca transferencias.
  assert.ok(migraciones.includes("20261204120000_bitacora_origen"));
  // Sube a 118 el 2026-12-04: `20261204130000_comprobante_huella`, una columna
  // nula y su índice en `ComprobanteProveedor`. No toca transferencias.
  assert.ok(migraciones.includes("20261204130000_comprobante_huella"));
  // Sube a 119 el 2026-12-04: `20261204140000_renglon_dividido_y_surtido`, tres
  // columnas nulas en `ComprobanteLinea` y la tabla `CodigoProveedorSurtido`.
  // No toca transferencias.
  // Sube a 120 el 2026-12-04: `20261204160000_pedido_desde_el_chat`, dos tablas
  // nuevas para el pedido del local armado desde el chat. Una cuelga de
  // `PosTransferencia` (lo por aceptar de un pedido enviado), sin cambiarle
  // ninguna columna; la recepción no la lee.
  // Sube a 121 el 2026-12-04: `20261204221630_venta_en_espera`, dos tablas
  // nuevas para la venta en espera del POS, sin claves foráneas a ninguna
  // tabla existente. La recepción no las lee.
  // Sube a 122 el 2026-12-05: `20261205004808_venta_en_espera_version`, una
  // columna con default en `VentaEnEspera` para editarla desde el chat. La
  // recepción no la lee.
  // Sube a 123 el 2026-12-05: `20261205180000_bitacora_operacion`, una columna
  // nula y su índice en `AuditoriaBitacora` (a qué operación masiva pertenece
  // una fila). No toca transferencias.
  // Sube a 124 el 2026-12-06: `20261206120000_anular_gastos_y_pagos`, columnas
  // nulas de anulación en `Gasto`, `PagoGasto` y `PagoProveedor`. No toca
  // transferencias.
  // Sube a 125 el 2026-12-06: `20261206200000_historia_precio_venta`, la tabla
  // `PrecioVentaVersion` con sus capturas y dos columnas nulas en el libro de
  // costos. No toca transferencias.
  // Sube a 126 el 2026-12-06: `20261206230000_prueba_erp`, dos tablas nuevas
  // de la sesión de prueba del MCP (`PruebaErp`, `PruebaErpRegistro`), sin
  // claves foráneas a ninguna tabla existente. No toca transferencias.
  // Sube a 127 el 2026-12-06: `20261206233000_reversion_prueba_erp`, un enum y
  // cuatro columnas nulas en las dos tablas de la prueba, para marcarla
  // revertida. No toca transferencias.
  // Sube a 128 el 2026-12-07: `20261207120000_anular_recepcion`, seis columnas
  // nulas para anular una recepción confirmada, en `PedidoProveedor` y en
  // `CuentaPorPagarProveedor`, con sus CHECK. No toca transferencias.
  // Sube a 130 el 2026-12-07: `20261207150000_origen_movimiento_caja` (un enum
  // y una columna nula en `CajaMovimiento`) y `20261207150100_origen_venta_correccion`
  // (una columna nula en `VentaCorreccion`), el origen de la tanda del MCP. No
  // tocan transferencias.
  // Sube a 132 el 2026-12-08: `20261208120000_registro_de_errores_y_llamadas`
  // (la tabla `ErrorDelSistema` y la columna nula `estado` en `McpLlamada`) y
  // `20261208130000_diagnostico_por_empresa` (`grupoId` nula en las dos), del
  // diagnóstico por MCP. No tocan transferencias.
  // Sube a 133 el 2026-12-15: `20261215120000_mozzarella_paladini_por_peso`,
  // un dato de una ficha (la 3749) y su fila de la Bitácora. No toca
  // transferencias.
  // Sube a 134 el 2026-12-16: `20261216180000_edicion_de_lectura_del_renglon`,
  // una columna JSON nula en `ComprobanteLinea` (DAB #1104). No toca
  // transferencias.
  // Sube a 135 el 2026-12-17: `20261217120000_reparacion_costo_venta`, la
  // tabla `ReparacionCostoVenta` del INC-0016, vacía. No toca transferencias.
  // Sube a 136 el mismo día: `20261217190000_reparacion_costo_venta_fuente`,
  // la fuente del costo en esa tabla. No toca transferencias.
  // Sube a 137 el mismo día: `20261217200000_reparacion_costo_dividido_por_el_pack`,
  // la reparación del INC-0016, generada contra la base de pruebas. Corrige el
  // costo y la ganancia de renglones de venta interna; no toca transferencias.
  // Sube a 138 el 2026-12-18: `20261218120000_local_no_confirma_recepcion`,
  // una columna booleana en `Local`. No toca transferencias.
  // Sube a 139 el mismo día: `20261218024700_reparacion_costo_cantidad_en_unidades`,
  // la reparación del INC-0017, generada contra la base de producción. Corrige
  // el costo y la ganancia de renglones de venta interna; no toca transferencias.
  // Sube a 140 el mismo día: `20261218150000_idempotencia_pago_cuenta_corriente`
  // (AUD-23), una columna nula y un índice único en `MovimientoCuenta`. No toca
  // transferencias.
  // Sube a 141 el mismo día: `20261218233000_idempotencia_caja_movimiento`
  // (AUD-24), una columna nula y un índice único en `CajaMovimiento`. No toca
  // transferencias.
  // Sube a 142 el 2026-12-19: `20261219010000_idempotencia_ajuste_stock`
  // (AUD-26), una columna nula y un índice único en `AuditoriaStock`. No toca
  // transferencias.
  // Sube a 143 el 2026-12-20: `20261220120000_puntos_acreditables_de_la_venta`
  // (AUD-42), una columna nula en `Venta`. No toca transferencias.
  // Sube a 144 el 2026-12-20: `20261220041946_venta_local_fecha_indice`
  // (AUD-52), un índice (localId, fecha) en `Venta`. No toca transferencias.
  // Sube a 146 el 2026-12-20: `20261220152452_origen_anotado_de_stock` (la
  // tabla aparte de SIN-ORIGEN-30-09) y `20261220152536_sin_origen_30_09_anotacion`
  // (la llena). Solo escriben esa tabla nueva. No tocan transferencias.
  // Sube a 147 el 2026-12-21: `20261221001952_venta_detalle_sin_costo`
  // (AUD-56), una columna con default en `VentaDetalle`. No toca transferencias.
  // Sube a 148 el 2026-12-21: `20261221034002_puntos_no_descontados_en_la_anulacion`
  // (AUD-61), una columna nullable en `ClientePuntoMovimiento`. No toca transferencias.
  // Sube a 149 el 2026-12-21: `20261221101758_pedido_proveedor_clave_de_intento`
  // (AUD-57), dos columnas nullable y un índice único en `PedidoProveedor`. No
  // toca transferencias.
  // Sube a 150 el 2026-12-29: `20261229150000_regla_del_deposito`, de datos: el
  // costo y el % de las filas de los locales. No toca transferencias.
  // Sube a 151 el 2026-12-30: `20261230220000_medio_del_cobro_de_fiado`, dos
  // columnas nullable y un índice único en `MovimientoCuenta`. No toca transferencias.
  assert.equal(migraciones.length, 151, "aparecio una migracion que nadie declaro aca");
  assert.ok(migraciones.includes("20261230220000_medio_del_cobro_de_fiado"));
  assert.ok(migraciones.includes("20261229150000_regla_del_deposito"));
  assert.ok(migraciones.includes("20261221101758_pedido_proveedor_clave_de_intento"));
  assert.ok(migraciones.includes("20261221001952_venta_detalle_sin_costo"));
  assert.ok(migraciones.includes("20261221034002_puntos_no_descontados_en_la_anulacion"));
  assert.ok(migraciones.includes("20261220041946_venta_local_fecha_indice"));
  assert.ok(migraciones.includes("20261220152536_sin_origen_30_09_anotacion"));
  assert.ok(migraciones.includes("20261220120000_puntos_acreditables_de_la_venta"));
  assert.ok(migraciones.includes("20261219010000_idempotencia_ajuste_stock"));
  assert.ok(migraciones.includes("20261218233000_idempotencia_caja_movimiento"));
  assert.ok(migraciones.includes("20261218150000_idempotencia_pago_cuenta_corriente"));
  assert.ok(migraciones.includes("20261206233000_reversion_prueba_erp"));
  assert.ok(migraciones.includes("20261207120000_anular_recepcion"));
  assert.ok(migraciones.includes("20261206230000_prueba_erp"));
  assert.ok(migraciones.includes("20261205180000_bitacora_operacion"));
  assert.ok(migraciones.includes("20261205004808_venta_en_espera_version"));
  assert.ok(migraciones.includes("20261204221630_venta_en_espera"));
  assert.ok(migraciones.includes("20261204160000_pedido_desde_el_chat"));
  assert.ok(migraciones.includes("20261204140000_renglon_dividido_y_surtido"));
  assert.ok(migraciones.includes("20261204010000_mcp_escritura"));
  assert.ok(migraciones.includes("20261203230000_mcp_oauth"));
  assert.ok(migraciones.includes("20261203200000_costo_de_cada_llamada"));
  assert.ok(migraciones.includes("20261203120000_importes_venta_corregida"));
  assert.ok(migraciones.includes("20261111120000_hoja_impresa"));
  assert.ok(migraciones.includes("20261107180000_mortadela_paladini_vuelve_a_su_precio"));
  assert.ok(migraciones.includes("20261110120000_descuento_aplica_a"));
  assert.ok(migraciones.includes("20261015164915_compra_con_saldo"));
  assert.ok(migraciones.includes("20261015232632_operadores_y_empleados_por_local"));
  assert.ok(migraciones.includes("20261015154425_empleados"));
  assert.ok(migraciones.includes("20261015120000_tipo_egreso_caja"));
  assert.ok(migraciones.includes("20261015140949_consumo_personal_y_archivo_de_gasto"));
  assert.ok(migraciones.includes("20260908213000_recepcion_control_fisico"));
  assert.ok(migraciones.includes("20260909170000_presentacion_envio_snapshot"));
  assert.ok(migraciones.includes("20260910120000_presentacion_adoptada_en_recepcion"));
  assert.ok(migraciones.includes("20260913120000_acuerdo_deposito_local"));
});
