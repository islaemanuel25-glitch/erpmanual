// LAS PANTALLAS DE LA EXPLICACIÓN Y DE LA CORRECCIÓN.
//
//   node --import ./scripts/alias-loader.mjs --test components/compras-proveedor/explicacionEnPantalla.test.mjs
//
// Lo que se afirma acá no es el diseño —eso se mira abriéndolas— sino las cosas
// que no pueden hacerse mal, y que son las que este módulo ya pagó caro:
//
//   · probar no guarda nada, y lo dice antes de que alguien lo toque;
//   · no se puede guardar una explicación cuyo papel no cierra;
//   · un producto que no da su cuenta NO se corrige solo: se pregunta;
//   · el bloque de "así lo entendió" es UN componente, no dos parecidos;
//   · un papel de un proveedor sin explicación va a la receta antes de leer;
//   · «Leer de nuevo» solo existe mientras el pedido se está recibiendo;
//   · en pantalla se dice PRODUCTOS, nunca renglones ni líneas.
//
// ── POR QUÉ MIRA EL FUENTE Y NO EL HTML ───────────────────────────────────
//
// Las dos pantallas piden sus datos al montarse, así que dibujadas en el
// servidor no muestran más que el estado de carga. Lo que se afirma son
// decisiones escritas en el código —qué se llama, con qué condición—, y para
// eso el fuente es la fuente. Los COMENTARIOS se sacan antes de mirar: la
// regla 5 de CLAUDE.md tiene las tres veces que un candado encontró la prosa y
// se quedó verde sin defender nada.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import ExplicacionDelPapel, {
  AVISO_PROBAR,
  TITULO_PROBAR,
  TEXTO_LEYENDO,
} from "./ExplicacionDelPapel.jsx";
import { TEXTO_LEER_DE_NUEVO } from "../comprobantes/PanelComprobantes.jsx";
import { LECTURA_VIEJA } from "./CorregirComprobante.jsx";

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// El archivo entero, comentarios incluidos. Sirve para CORTAR por los rótulos
// de las ramas, que están escritos en comentarios; nunca para afirmar.
const textoDe = (rel) => fs.readFileSync(path.join(RAIZ, rel), "utf8");

const sinComentarios = (texto) =>
  texto
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

const codigoDe = (rel) => sinComentarios(textoDe(rel));

const EXPLICACION = "components/compras-proveedor/ExplicacionDelPapel.jsx";
const BLOQUE = "components/compras-proveedor/AsiLoEntendio.jsx";
const CORRECCION = "components/compras-proveedor/CorregirComprobante.jsx";
const PANEL = "components/comprobantes/PanelComprobantes.jsx";
const RECEPCION = "app/modulos/compras-proveedor/[id]/page.jsx";
const RUTA = "app/api/compras-proveedor/recetas/explicacion/route.js";
const RUTA_CORREGIR = "app/api/compras-proveedor/comprobantes/corregir/[id]/route.js";
const VISOR = "components/compras-proveedor/VisorDeFoto.jsx";
const PROPUESTA = "components/compras-proveedor/PropuestaDeReceta.jsx";
const EN_LA_RECEPCION = "components/compras-proveedor/PropuestaEnLaRecepcion.jsx";

const aLaVista = (html) => html.replace(/<[^>]*>/g, " ");

const ROTULO_GUARDAR = "GUARDAR: SOLO LA EXPLICACIÓN DE ESTE TIPO";

/**
 * Los TRES trozos de la ruta, cortados por su rótulo y ya sin prosa.
 *
 * Eran dos hasta el 2026-09-21. Ahora la lectura corre APARTE del pedido
 * —`leerElPapel`, para que ningún proxy pueda cortarla por tiempo— así que el
 * código que antes vivía adentro de la rama de probar está en una función al
 * final del archivo. Los candados de abajo siguen afirmando lo mismo; lo que
 * cambia es dónde hay que mirarlo, y por eso se corta en tres y no en dos.
 */
function trozosDeLaRuta() {
  const crudo = textoDe(RUTA);
  const arranqueProbar = crudo.indexOf("body?.probar === true");
  // Desde el 2026-10-09 entre probar y guardar está la confirmación de la
  // receta que armó el sistema, que SÍ escribe la receta: es su trabajo. Es un
  // trozo propio, y probar termina donde ella empieza.
  const arranqueConfirmar = crudo.indexOf("body?.confirmarPropuesta === true");
  const arranqueGuardar = crudo.indexOf(ROTULO_GUARDAR);
  const arranqueWorker = crudo.indexOf("async function leerElPapel(");
  assert.ok(arranqueProbar > 0, "no se encontró la rama de probar");
  assert.ok(arranqueConfirmar > arranqueProbar, "no se encontró la confirmación de la propuesta");
  assert.ok(arranqueGuardar > arranqueConfirmar, "no se encontró la rama de guardar");
  assert.ok(arranqueWorker > arranqueGuardar, "no se encontró la lectura que corre aparte");
  return {
    probar: sinComentarios(crudo.slice(arranqueProbar, arranqueConfirmar)),
    confirmar: sinComentarios(crudo.slice(arranqueConfirmar, arranqueGuardar)),
    guardar: sinComentarios(crudo.slice(arranqueGuardar, arranqueWorker)),
    worker: sinComentarios(crudo.slice(arranqueWorker)),
  };
}

test("PROBAR AVISA QUE NO GUARDA NADA, ANTES DE TOCARLO", () => {
  assert.match(TITULO_PROBAR, /Probar/i);
  assert.match(AVISO_PROBAR, /no se guarda nada/i);
  assert.match(AVISO_PROBAR, /cómo leyó el papel/i);
  const html = aLaVista(renderToStaticMarkup(React.createElement(ExplicacionDelPapel, { proveedorId: 6 })));
  assert.ok(typeof html === "string", "la pantalla no se pudo dibujar");
});

test("Y PROBAR NO ESCRIBE: LA RUTA LO GARANTIZA DEL LADO DEL SERVIDOR", () => {
  // La promesa de la pantalla no vale si la ruta escribe igual.
  const { probar, worker } = trozosDeLaRuta();
  // Se miran LOS DOS: la rama que arranca el turno y la lectura que corre
  // aparte. Mirar solo una dejaría la mitad del camino sin candado, que es
  // justo lo que pasa cuando un candado sobrevive a una mudanza sin releerse.
  for (const [donde, codigo] of [["la rama de probar", probar], ["la lectura aparte", worker]]) {
    assert.ok(
      !/comprobanteProveedor\.(update|upsert|create)|comprobanteLinea\.(update|create|createMany|deleteMany)|recetaProveedor\.(update|upsert)|explicacionPorTipo\.(update|upsert|create)/.test(codigo),
      `probar volvió a escribir algo en ${donde}`
    );
  }
  // Lo único que sí escribe es la bitácora de llamadas, y tiene que seguir
  // haciéndolo: esa consulta gastó cuota igual que cualquier otra. Desde el
  // 2026-12-03 la fila la deja la llamada al salir y la ruta la completa.
  assert.match(worker, /guardarEnLaBitacora\(prisma, intentos,/);
});

test("GUARDAR GUARDA SOLO LA EXPLICACIÓN", () => {
  const ramaGuardar = trozosDeLaRuta().guardar;
  // La de ESTE tipo de papel (`explicacionPorTipo.js`), y la variación normal
  // en la receta del proveedor.
  assert.match(ramaGuardar, /tx\.explicacionPorTipo\.upsert/);
  assert.match(ramaGuardar, /tx\.recetaProveedor\.upsert/);

  // ── EL CONTRATO CAMBIÓ EL 2026-09-23, Y SE ESCRIBE LA DIFERENCIA ─────
  //
  // Decía "ni relee, ni toca comprobantes". Lo primero sigue firme y es lo que
  // importa: guardar NO llama al lector, así que no gasta una sola llamada
  // paga por sí mismo.
  //
  // Lo segundo dejó de valer a propósito. Guardar ahora MIRA qué comprobantes
  // sin recibir se podrían releer con la receta nueva, y devuelve la lista con
  // el costo en lecturas. Quien decide releer es la pantalla, y quien paga es
  // el usuario al apretar. Sin eso, cambiar la explicación dejaba los papeles
  // ya subidos leídos con la vieja: le pasó al #247, cuya receta se guardó a
  // las 15:10 y cuyo comprobante siguió con la lectura de antes.
  //
  // Es el MISMO mecanismo que `recetas/guardar` ya tenía para la otra pantalla
  // de receta —`ofrecerRelectura`— conectado a este camino, no uno nuevo.
  assert.ok(
    !/leerConCadena/.test(ramaGuardar),
    "guardar la explicación volvió a llamar al lector: eso gasta cuota sin que nadie lo pida"
  );
  assert.match(ramaGuardar, /ofrecerRelectura/, "guardar dejó de ofrecer releer los pendientes");
  assert.ok(
    !/comprobanteLinea|\.update\(/.test(ramaGuardar),
    "guardar la explicación escribe en un comprobante"
  );
  for (const campoDeImpuestos of ["ivaPorLinea", "alicuotaIvaPct", "percepciones", "facturaPor"]) {
    assert.ok(
      !ramaGuardar.includes(`${campoDeImpuestos}:`),
      `guardar la explicación volvió a pisar ${campoDeImpuestos}`
    );
  }
});

test("NO SE PUEDE GUARDAR SI EL PAPEL NO CIERRA", () => {
  // ── EL BOTÓN SE MUDÓ EL 2026-10-21, Y EL CANDADO CON ÉL ───────────────
  //
  // «Está bien, guardar» y su condición viven en `PropuestaDeReceta`, que
  // dibujan Recetas de facturas y la recepción. Lo que se afirma es lo mismo;
  // cambia dónde se mira, y que las DOS pantallas le pasen la condición.
  const bloque = codigoDe(PROPUESTA);
  // El botón mira DOS cosas: que el papel cierre, y que no haya una relectura
  // de los pendientes en curso —apretar en el medio dispararía dos tandas de
  // llamadas pagas—. La condición de cierre es la que este candado defiende.
  assert.match(
    bloque,
    /disabled=\{guardando \|\| Boolean\(releyendo\) \|\| !sePuedeGuardar\}/,
    "el botón de guardar dejó de mirar si el papel cierra"
  );
  assert.match(
    bloque,
    /Se puede guardar cuando los productos sumen el total del papel/,
    "se perdió el motivo por el que el botón está apagado"
  );
  // Y la excepción que SÍ corresponde: un papel sin total no tiene contra qué
  // cerrar, así que se guarda igual.
  assert.match(bloque, /hayTotal === false \? Boolean\(explicacion\.trim\(\)\)/);
  // Las dos pantallas calculan la condición con la MISMA función y la pasan.
  for (const pantalla of [EXPLICACION, EN_LA_RECEPCION]) {
    const c = codigoDe(pantalla);
    assert.match(c, /sePuedeGuardarLaExplicacion\(\{ resultado, explicacion \}\)/, pantalla);
    assert.match(c, /sePuedeGuardar=\{sePuedeGuardar\}/, `${pantalla} no le pasa la condición al botón`);
  }
});

test("EL BLOQUE NO CORRIGE NADA: SOLO DIBUJA LO QUE LEYÓ", () => {
  // Hasta la segunda parte de #165 el bloque señalaba el renglón que "no da la
  // cuenta" y ofrecía el número que la daría. Eso lo decidían reglas de formato
  // que ya no existen: si la suma no da el total, no se sabe cuál está mal
  // hasta mirar la foto, y se corrige desde la hoja de cada renglón. Lo que
  // este candado defiende es que el bloque no volvió a decidir un número.
  const c = codigoDe(BLOQUE);
  assert.ok(!/daLaCuenta|onElegir|sospechosos/.test(c), "el bloque volvió a proponer números");
  assert.match(c, /export default function AsiLoEntendio\(\{ resultado \}\)/);
});

test("EL BLOQUE ES UNO SOLO, USADO POR LAS DOS PANTALLAS", () => {
  // Era una sola pantalla y ahora son dos: la receta y la corrección de la
  // recepción. Si se copiara, se separarían el día que una cambie — es
  // literalmente la regla 1.
  //
  // Desde el 2026-10-21 la receta no lo importa directo: lo dibuja a través de
  // `PropuestaDeReceta`, que es lo que comparte con la recepción.
  assert.match(codigoDe(EXPLICACION), /<PropuestaDeReceta/);
  for (const pantalla of [PROPUESTA, CORRECCION]) {
    assert.match(
      codigoDe(pantalla),
      /import AsiLoEntendio.*from "@\/components\/compras-proveedor\/AsiLoEntendio"/,
      `${pantalla} dejó de usar el bloque compartido`
    );
    assert.match(codigoDe(pantalla), /<AsiLoEntendio/);
  }
  // Y ninguna se quedó con una copia de las piezas de adentro.
  for (const pantalla of [EXPLICACION, PROPUESTA, EN_LA_RECEPCION, CORRECCION]) {
    assert.ok(
      !/function ProductoSospechoso|function ProductoLeido/.test(codigoDe(pantalla)),
      `${pantalla} volvió a tener su propia copia del producto sospechoso`
    );
  }
});

test("LA CUENTA SE REHACE CON LA MISMA FUNCIÓN QUE EL SERVIDOR", () => {
  // Si una pantalla recalculara por su lado, el "cierra" de acá y el de allá
  // podrían decir cosas distintas sobre el mismo papel.
  //
  // El tercer argumento —`productos`— es opcional y solo lo pasa la receta, que
  // es la que resolvió qué producto es cada renglón para poder decir "el kilo"
  // o "cada una". Lo que este candado afirma es que la CUENTA la hace la misma
  // función, no que las tres llamadas sean idénticas letra por letra.
  assert.match(codigoDe(EXPLICACION), /comoLoEntendio\(\{ lectura, productos \}\)/);
  assert.match(codigoDe(CORRECCION), /comoLoEntendio\(\{ lectura \}\)/);
  // La lectura es la que contestó el modelo, con los renglones por kilo marcados.
  assert.match(codigoDe(RUTA), /const lectura = conLosKilosMarcados\(resultado\.lectura,/);
  assert.match(codigoDe(RUTA), /comoLoEntendio\(\{\s*lectura,\s*receta,/);
});

test("Y LA UNIDAD QUE RESOLVIÓ EL SERVIDOR NO SE PIERDE AL REDIBUJAR", () => {
  // La receta rehace la cuenta en pantalla cada vez que cambia la lectura. Si
  // los productos no viajaran, esa pasada los perdería y el rótulo "el kilo"
  // desaparecería solo, sin que nadie tocara nada.
  const c = codigoDe(EXPLICACION);
  assert.match(c, /setProductos\(d2\.productos \?\? null\)/);
  assert.match(c, /\[lectura, productos\]/);
  // Y el servidor manda SOLO la unidad: el costo del producto no tiene nada
  // que hacer en la pantalla donde se prueba cómo se lee un papel.
  assert.match(codigoDe(RUTA), /\{ unidad_medida: p\.unidad_medida \}/);
});

test("LA CORRECCIÓN SE GUARDA, Y EL PAPEL VUELVE A PASAR POR LA MISMA PUERTA", () => {
  // Acá la elección SÍ se escribe, que es la diferencia con la receta. Lo que
  // no puede haber es un segundo criterio para decidir si cierra.
  const r = codigoDe(RUTA_CORREGIR);
  assert.match(r, /comprobanteLinea\.updateMany/);
  assert.match(r, /pasarPorLaPuerta\(\{ lectura: lecturaDesdeLoGuardado\(\{ \.\.\.c, lineas: comoQuedan \}\), receta: c\.recetaUsada/);
  assert.match(r, /estado: puerta\.estado/);
  // Desde el 2026-10-26 se corrige cualquier papel que no se haya recibido (el
  // lector puede fallar con cualquiera). Lo que ya se aplicó, no.
  // El comprobante no tiene relación con el pedido, solo `pedidoId`: pedir
  // `pedido` en el select se cae contra Postgres. El estado se lee aparte.
  assert.match(r, /prisma\.pedidoProveedor\.findFirst\(\{ where: \{ id: c\.pedidoId, grupoId \}/);
  assert.match(r, /c\.confirmadoEn != null \|\| pedido\?\.estado === "RECIBIDO"/);
  assert.doesNotMatch(r, /pedido: \{ select/);
  // Y no reescribe la lectura: el modelo, el consumo y el pie son de la
  // llamada de IA que ya pasó y no cambian porque alguien corrija un número.
  for (const campo of ["modeloLectura", "recetaUsada", "totalLeido", "tokensEntrada", "leidoEn"]) {
    assert.ok(
      !new RegExp(`${campo}:`).test(r.slice(r.indexOf("comprobanteProveedor.update"))),
      `corregir volvió a reescribir ${campo}`
    );
  }
});

test("EL BLOQUE DE CORRECCIÓN SE DIBUJA, Y NO ADENTRO DE UNA RAMA MUERTA", () => {
  const p = codigoDe(RECEPCION);
  const corregir = p.indexOf("<CorregirComprobante");
  // La conciliación que se dibuja recibiendo es `ListaDeLaFactura`, con papel
  // o sin él. `ListaConciliacion` se borró el 2026-09-24 con la pantalla vieja
  // de "Llegó sin factura", que era el único lugar donde se dibujaba.
  const lista = p.indexOf("<ListaDeLaFactura");
  assert.ok(corregir > 0, "la recepción no dibuja el bloque de corrección");
  assert.ok(lista > 0, "la recepción no dibuja la conciliación; revisá este candado");
  assert.ok(corregir < lista, "el bloque de corrección quedó debajo de la conciliación");

  // ── Y ACÁ ESTÁ LO QUE ESTE CANDADO NO MIRABA ────────────────────────
  //
  // Nació afirmando solo el ORDEN en el archivo, y el bloque estaba metido
  // adentro de `(!esRecepcion || sinFactura)` —la rama del pedido SIN papel—
  // junto con la conciliación. Las dos posiciones eran correctas y ninguna de
  // las dos se dibujaba nunca durante una recepción con factura: en el #242 el
  // bloque del yogur no apareció jamás y este candado estuvo en verde.
  //
  // Es el defecto que CLAUDE.md llama "un candado montado sobre algo que nunca
  // ocurre": no falla, no avisa, y cierra la pregunta.
  //
  // Desde el 2027-01-02 los estados de consulta son otra pantalla, que la página
  // devuelve con `if (!esRecepcion)`. El bloque tiene que estar DESPUÉS de esa
  // salida —adentro no se dibujaría nunca durante una recepción— y colgado de
  // `esRecepcion`; y no puede volver ninguna rama de consulta más abajo.
  const consulta = p.indexOf("if (!esRecepcion) {");
  assert.ok(consulta > 0, "se perdió la salida de los estados de consulta; revisá este candado");
  const finDeLaConsulta = p.indexOf("\n  }\n", consulta);
  assert.match(p.slice(consulta, finDeLaConsulta), /<PedidoConfirmado/);
  assert.ok(
    corregir > finDeLaConsulta,
    "el bloque para arreglar un papel volvió a quedar adentro de la rama que no corre recibiendo"
  );
  assert.ok(!p.includes("{!esRecepcion &&"), "volvió una rama de consulta adentro de la recepción");
  assert.match(p, /\{esRecepcion &&\s*malLeidos\.map\(/, "el bloque dejó de colgar de la recepción");
  // Y la lista de los que no cerraron sale del panel, que ya la tiene: pedirla
  // por segunda vez son dos consultas de lo mismo.
  assert.match(p, /onMalLeidos=\{setMalLeidos\}/);
  assert.match(codigoDe(PANEL), /estado === "MAL_LEIDO"/);
});

test("UN PAPEL DE UN PROVEEDOR SIN EXPLICACIÓN VA A LA RECETA ANTES DE LEER", () => {
  const c = codigoDe(PANEL);
  assert.match(c, /async function faltaLaExplicacion/);
  assert.match(c, /if \(await faltaLaExplicacion\(\)\)/);
  // Con ESA foto como papel de prueba, y con a dónde volver.
  assert.match(c, /\/modulos\/proveedores\/recetas\/\$\{proveedorId\}\?comprobante=\$\{id\}/);
  assert.match(c, /volverA=/);
  // Y la receta la usa de verdad: el papel de prueba puede venir dado.
  assert.match(codigoDe(RUTA), /comprobanteId = Number\(parametros\.get\("comprobanteId"\)\)/);
  assert.match(codigoDe(RUTA), /\{ id: comprobanteId \}/);
  // Que no se pueda consultar la receta NO puede convertirse en "no se puede
  // leer la factura": ante la duda se lee.
  assert.match(c, /if \(!d\?\.ok\) return false;/);
  // ── SALVO QUE EL MODELO GRANDE PUEDA INTERPRETARLO SIN EXPLICACIÓN ─────
  //
  // Desde el 2026-10-09 la explicación es opcional: con el modelo grande
  // disponible, un proveedor sin receta escala y el sistema propone la receta.
  // Mandar a escribirla antes sería pedir lo que el sistema hace solo. Va
  // ANTES de mirar la explicación, o el desvío seguiría ocurriendo.
  const corte = c.indexOf("if (d.interpretaSinExplicacion === true) return false;");
  assert.ok(corte > 0, "la recepción manda a escribir la explicación aunque el grande pueda leer sin ella");
  // Desde la explicación por tipo de papel, "falta" es no tener NINGUNA: con la
  // de otro tipo confirmada, el papel nuevo lo explica el grande para su tipo.
  const pregunta = c.indexOf("return !(Array.isArray(d.explicaciones) && d.explicaciones.length > 0)");
  assert.ok(pregunta > 0, "se perdió la pregunta de si el proveedor tiene alguna explicación");
  assert.ok(corte < pregunta, "se pregunta después de decidir");
});

test("«LEER DE NUEVO» EXISTE, Y SOLO MIENTRAS EL PEDIDO SE ESTÁ RECIBIENDO", () => {
  assert.equal(TEXTO_LEER_DE_NUEVO, "Leer de nuevo");
  const c = codigoDe(PANEL);
  // Las dos superficies —tabla y tarjetas— usan la constante, no el texto.
  assert.equal((c.match(/TEXTO_LEER_DE_NUEVO/g) || []).length, 3);
  assert.ok(!/"Releer"/.test(c), "quedó una palabra de sistema en pantalla");
  // El botón entero cuelga de `puedeRecibir`, que la recepción ata al estado
  // ENVIADO: con el pedido RECIBIDO no se dibuja.
  assert.equal((c.match(/puedeRecibir && c\.fotos > 0/g) || []).length, 2);
  assert.match(codigoDe(RECEPCION), /puedeRecibir=\{esRecepcion\}/);
  assert.match(codigoDe(RECEPCION), /const esRecepcion = pedido\.estado === "ENVIADO"/);
});

test("EN PANTALLA SE DICE PRODUCTOS, NUNCA RENGLONES NI LÍNEAS", () => {
  // Solo el texto que se ve: los nombres de variables no cuentan.
  const juntos = [BLOQUE, EXPLICACION, PROPUESTA, EN_LA_RECEPCION, CORRECCION]
    .flatMap((f) => [...codigoDe(f).matchAll(/>\s*([^<>{}\n]{6,120})\s*</g)].map((m) => m[1]))
    .join(" ")
    .toLowerCase() + " " + [AVISO_PROBAR, TITULO_PROBAR].join(" ").toLowerCase();
  for (const palabra of ["renglón", "renglones", "línea", "líneas", "ítem", "ítems"]) {
    assert.ok(!juntos.includes(palabra), `dice "${palabra}" en pantalla`);
  }
  assert.ok(juntos.includes("producto"), "las pantallas dejaron de hablar de productos");
});

test("LA FOTO SE SIRVE POR LA RUTA NUEVA, CON EL MISMO PERMISO", () => {
  // ── LA FOTO SE ABRE EN EL VISOR, NO EN OTRA PESTAÑA ─────────────────
  //
  // Las dos pantallas montan el MISMO `VisorDeFoto`, que respeta la orientación
  // del archivo, gira y se agranda con dos dedos. Antes cada una abría la
  // imagen cruda con `window.open` o con un enlace, y el navegador la mostraba
  // como quería: el papel de Paty se veía dado vuelta y en una franja.
  // El bloque de "así lo entendió" ya no la monta: la mostraba para elegir el
  // número de un renglón sospechoso, y eso se fue con las reglas de formato.
  // Se mira la foto desde la hoja de cada renglón.
  for (const pantalla of [EXPLICACION]) {
    assert.match(codigoDe(pantalla), /<VisorDeFoto/, `${pantalla} no monta el visor`);
    assert.ok(
      !/window\.open\(/.test(codigoDe(pantalla)),
      `${pantalla} volvió a abrir la foto en otra pestaña`
    );
  }
  assert.match(codigoDe(VISOR), /\/api\/compras-proveedor\/comprobantes\/foto\//);
  const foto = codigoDe("app/api/compras-proveedor/comprobantes/foto/[id]/route.js");
  // El alcance va en el WHERE: un comprobante de otra ubicación no existe. Las
  // dos: servir la foto y guardar cómo se giró.
  assert.equal((foto.match(/comprobante: await comprobantesDeLaUbicacion\(prisma, ctx, \{ id: comprobanteId \}\)/g) ?? []).length, 2);
  assert.match(foto, /checkPerm\(session, \["compras\.ver", "compras\.recibir"\]\)/);
});

// ── NINGUNA PANTALLA DE ESTE CIRCUITO MUESTRA UN CÓDIGO HTTP ──────────────

test("NADIE ESCRIBE UN NÚMERO DE HTTP EN PANTALLA", () => {
  // Lo que Emanuel leyó en el celular el 2026-09-21 fue "El servidor contestó
  // 504." Un número no le dice a nadie qué hacer, y el catálogo con la frase
  // correcta —"la lectura tardó más de lo que el servidor espera"— existía
  // desde antes: estas pantallas no lo estaban usando.
  const PANTALLAS = [
    EXPLICACION,
    CORRECCION,
    BLOQUE,
    PROPUESTA,
    EN_LA_RECEPCION,
    // `ListaConciliacion.jsx` estaba acá y se borró el 2026-09-24 con la
    // pantalla vieja de "Llegó sin factura".
    "components/comprobantes/PiezasConciliacion.jsx",
    "components/comprobantes/PanelComprobantes.jsx",
  ];
  for (const pantalla of PANTALLAS) {
    const c = codigoDe(pantalla);
    assert.ok(
      !/contestó \$\{[^}]*status/.test(c),
      `${pantalla} vuelve a mostrar el código que contestó el servidor`
    );
    assert.ok(!/\$\{r\.status\}/.test(c), `${pantalla} interpola un estado HTTP en un texto`);
  }
});

test("EL TEXTO DE UN FALLO SALE DEL CATÁLOGO QUE YA EXISTE", () => {
  // Reusar, no escribir al lado: `queHacerHttp` con `OPERACION.LECTURA` ya
  // tiene la frase de cada estado, incluida la del 504.
  const c = codigoDe(EXPLICACION);
  assert.match(c, /export function textoDeFallo/);
  assert.match(c, /queHacerHttp\(status, \{ operacion: OPERACION\.LECTURA \}\)/);
  // Y lo que el servidor haya mandado gana, porque sabe más que la tabla.
  assert.match(c, /if \(cuerpo\?\.queHacer\) return cuerpo\.queHacer;/);
  // Las otras pantallas lo usan en vez de tener su propia frase. Eran tres:
  // `ListaConciliacion.jsx` se borró el 2026-09-24 con la pantalla vieja de
  // "Llegó sin factura".
  for (const pantalla of [
    CORRECCION,
    "components/comprobantes/PiezasConciliacion.jsx",
  ]) {
    assert.match(codigoDe(pantalla), /textoDeFallo\(d, r\.status\)/, pantalla);
  }
});

test("PROBAR NO ESPERA LA LECTURA: PIDE TURNO Y PREGUNTA", () => {
  // La defensa contra el 504 no es un timeout más chico —el que corta vive en
  // nginx, en otra máquina— sino que no haya ningún pedido HTTP largo.
  const c = codigoDe(EXPLICACION);
  assert.match(c, /probar: true/);
  assert.match(c, /await esperarElTurno\(d\.turno\)/);
  assert.match(c, /\?turno=\$\{encodeURIComponent\(turno\)\}/);
  assert.match(c, /CADA_CUANTO_SE_PREGUNTA_MS/);
  // Y mientras espera, dice cuánto puede tardar.
  assert.match(TEXTO_LEYENDO, /puede tardar unos minutos/);

  // Del lado del servidor: arrancar y contestar, sin `await` de la lectura.
  const ruta = codigoDe(RUTA);
  assert.match(ruta, /arrancarTurno\(\{/);
  assert.ok(
    !/await leerElPapel\(/.test(ruta),
    "la ruta volvió a esperar la lectura adentro del pedido"
  );
  assert.match(ruta, /leyendo: true/);
});

// ── EL CARTEL NARANJA VIEJO NO SE DIBUJA EN NINGUNA PANTALLA ──────────────

test("NINGUNA PANTALLA MUESTRA EL MOTIVO LARGO DEL VERIFICADOR", () => {
  // Decía: "El precio por unidad no coincide con el subtotal impreso en la 5
  // (30 × $2442.01 no da $46896.56)". Nombraba el renglón por su número,
  // escribía los importes en formato de máquina y rehacía una cuenta que NO es
  // la del control —la del control lleva kilos y descuento—. Todo eso lo dice
  // mejor el bloque de arriba de la conciliación.
  for (const pantalla of [PANEL, RECEPCION, CORRECCION, EXPLICACION, BLOQUE]) {
    const c = codigoDe(pantalla);
    assert.ok(!/texto: d\.porque/.test(c), `${pantalla} volvió a mostrar el motivo largo`);
    assert.ok(!/\{d\.porque\}/.test(c), `${pantalla} volvió a dibujar el motivo largo`);
  }
  // Y lo que el panel dice ahora manda al bloque, sin números ni renglones.
  const panel = codigoDe(PANEL);
  assert.match(panel, /la cuenta no cierra\. Está señalado abajo/);
});

test("Y CUANDO LA LECTURA ES VIEJA, LO DICE EN CASTELLANO", () => {
  // Una lectura anterior a la interpretada no guardó el costo final de cada
  // producto, y ese costo ya no se arma con reglas de formato (segunda parte de
  // #165). Decirlo es mejor que un bloque mudo: la acción que lo resuelve es
  // volver a leer, y el botón está ahí mismo.
  const c = codigoDe(CORRECCION);
  assert.match(c, /const lecturaVieja = lectura\?\.interpretada !== true;/);
  assert.match(c, /\{lecturaVieja && \(/);
  assert.match(LECTURA_VIEJA, /lector anterior/);
  assert.match(LECTURA_VIEJA, /Volvé a leerlo/);
  // No acusa a ningún producto: solo dice qué falta y qué tocar.
  assert.ok(!/Da la cuenta/.test(LECTURA_VIEJA));
});
