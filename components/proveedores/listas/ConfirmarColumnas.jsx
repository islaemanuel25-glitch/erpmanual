"use client";

// 3 · ¿LEÍ BIEN LA LISTA?
//
// La primera vez que llega la lista de un proveedor, y cada vez que el archivo
// cambia de estructura. Después no se ve más: la respuesta queda guardada.
//
// ── POR QUÉ SE PREGUNTA CON EJEMPLOS Y NO CON NOMBRES DE COLUMNA ────────────
//
// Porque "columna «FINAL»" no le dice nada a nadie: el archivo de ese proveedor
// tiene tres columnas que se llaman parecido. Lo que permite contestar sin abrir
// el PDF son los VALORES que el sistema leyó de esa columna, y los primeros
// productos armados. Si el precio dice "$ 5.366,80" y el producto es LIVRA
// MANZANA, está bien; si dice "6", está mal, y se ve de un vistazo.
//
// ── EL PRECIO LLEVA SU EVIDENCIA ───────────────────────────────────────────
//
// De todas las columnas, la del precio es la única que el sistema puede
// verificar solo: prueba cada candidata contra los costos que ya están cargados
// y cuenta en cuántos productos cierra. Ese número se muestra —"coincide con tus
// costos en 94 de cada 100 productos"— porque es la diferencia entre una
// propuesta y una adivinanza.
//
// ── CUANDO EL SISTEMA NO PUDO ELEGIR ───────────────────────────────────────
//
// Dos columnas que dan resultados parecidos, o ninguna que cierre. Ahí esta
// pantalla abre con el precio SIN elegir y lo pide: es lo único que el usuario
// puede resolver y el sistema no.

import { useMemo, useState } from "react";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import { Aviso, money } from "@/components/proveedores/listas/PiezasPantallas";
import { CAMPO } from "@/lib/proveedores/listas/lectura/deteccionDeColumnas";
import { numeroDeLista } from "@/lib/proveedores/listas/lectura/numeroDeLista";

/** Los datos que se le muestran al usuario, en el orden en que los lee. */
const DATOS = [
  { campo: CAMPO.CODIGO, titulo: "Código" },
  { campo: CAMPO.DESCRIPCION, titulo: "Producto" },
  { campo: CAMPO.CANTIDAD, titulo: "Unidades por caja" },
  { campo: CAMPO.DESCUENTO, titulo: "Descuento" },
];

export default function ConfirmarColumnas({ proveedor, pregunta, trabajando, onVolver, onConfirmado }) {
  const titulos = pregunta?.titulos ?? [];
  const ejemplos = pregunta?.ejemplos ?? [];
  const conteo = pregunta?.conteo ?? null;
  const opciones = pregunta?.opciones ?? [];

  // El mapa que se está mirando. Arranca en lo que propuso el servidor y el
  // usuario lo corrige; el precio arranca sin elegir cuando hubo empate.
  const [mapeo, setMapeo] = useState(() => ({ ...(pregunta?.mapeo ?? {}) }));
  const [columnaPrecio, setColumnaPrecio] = useState(() => {
    if (pregunta?.empate) return null;
    const precios = pregunta?.mapeo?.precios ?? [];
    return precios.length > 0 ? precios[0] : null;
  });

  /**
   * ¿LA COLUMNA DE PRECIO LA ELIGIÓ LA PERSONA, O LA PROPUSO LA PANTALLA?
   *
   * Arranca en false SIEMPRE, incluso cuando arriba se preseleccionó una: eso es
   * una PROPUESTA, hecha por el orden de las candidatas, que sale de lo que el
   * título de cada columna parece.
   *
   * ── POR QUÉ ESTE BOOLEANO EXISTE ──────────────────────────────────────────
   *
   * Porque esta pantalla manda `columnaPrecio` siempre, y hasta el 2026-09-17 el
   * servidor no podía distinguir "la eligió" de "le dijo que sí a la que le
   * propuse". Las dos llegaban igual, y una elección manual le gana al motor:
   * así, apretar "Está bien, seguir" —el botón obvio, el único que avanza— se
   * tragaba la pregunta que el motor quería hacer.
   *
   * Medido: una lista se leyó con S/IVA, que explicaba 1 de cada 9 productos,
   * teniendo al lado C/IVA, que explicaba 4. Un costo quedó 17 % abajo y se
   * aplicó sin advertencia, porque contra el costo viejo daba +15,7 % y eso cae
   * adentro del rango esperado.
   *
   * No se puede derivar de nada: ni de que haya una columna elegida —siempre hay
   * una cuando no hubo empate—, ni de comparar contra la propuesta —elegir a
   * mano la misma columna que el sistema propuso es un gesto distinto de no
   * tocarla, y solo esta bandera los separa—. Es la misma forma que el CLAUDE.md
   * describe para el total del lector de comprobantes: lo que puede faltar se
   * pregunta aparte, con un booleano que no se pueda calcular con los otros
   * datos.
   */
  const [precioElegidoPorUsuario, setPrecioElegidoPorUsuario] = useState(false);
  const [conDescuento, setConDescuento] = useState(false);
  const [cambiando, setCambiando] = useState(null);

  /** Cuántas filas explicó cada columna candidata, si el servidor lo contó. */
  const respaldo = useMemo(() => {
    const m = new Map();
    for (const o of opciones) {
      if (o.conDescuento) continue;
      m.set(o.columna, { explicadas: o.explicadas, comparables: o.comparables });
    }
    return m;
  }, [opciones]);

  /** Las candidatas comparadas en una línea, con la mejor primero. */
  const comparacion = useMemo(() => comparacionDeColumnas(opciones, titulos), [opciones, titulos]);

  const precioElegido = columnaPrecio !== null && columnaPrecio !== undefined;
  // Sin código se puede seguir (Mauro, 2026-11-06): una lista sin columna de
  // código no tiene código del proveedor, y sus renglones se vinculan por la
  // descripción. Antes había que elegir alguna columna como código, y la que
  // quedaba —el precio— terminaba guardada como código del proveedor.
  const puedeSeguir = !trabajando && mapeo.descripcion !== null && precioElegido;

  const cambiarColumna = (campo, indice) => {
    setMapeo((ant) => {
      const nuevo = { ...ant };
      // Una columna es UNA cosa: asignarla a un campo se la saca al anterior.
      // Sin esto se puede dejar la misma columna como código y como precio, y el
      // resultado sería una lista de costos iguales a los códigos.
      for (const k of ["codigo", "codigoBarra", "descripcion", "cantidad", "descuento"]) {
        if (nuevo[k] === indice) nuevo[k] = null;
      }
      nuevo[campo] = indice;
      return nuevo;
    });
    setCambiando(null);
  };

  const elegirPrecio = (indice) => {
    setColumnaPrecio(indice);
    // ACÁ, Y EN NINGÚN OTRO LADO, es donde la elección pasa a ser de la persona.
    // Este `onElegir` solo se dispara desde el botón de una columna del
    // desplegable de precio: no hay forma de llegar sin haberlo tocado.
    setPrecioElegidoPorUsuario(true);
    setMapeo((ant) => ({
      ...ant,
      // La elegida va primera entre las candidatas, y las demás se conservan: el
      // motor las vuelve a probar en cada importación.
      precios: [indice, ...(ant.precios ?? []).filter((c) => c !== indice)],
    }));
    setCambiando(null);
  };

  return (
    <>
      {/* El título ya lo pone la página en la fila del shell —cambia a "¿Leí
          bien la lista?" al entrar a este paso— y la salida también. Acá queda
          el subtítulo, que es propio de esta pregunta y no del paso.
          El volver del shell vuelve al listado, y para retroceder AL PASO
          ANTERIOR sin perder el archivo está "Algo está mal", abajo: son dos
          vueltas distintas y antes las dos decían "Volver". */}
      <p className="text-sm2 sunmi-text-muted leading-snug">
        {pregunta?.empate
          ? pregunta?.error
          : `Es la primera lista de ${proveedor?.nombre ?? "este proveedor"}. Fijate que estos datos estén bien: te lo pregunto una sola vez.`}
      </p>

      {pregunta?.queCambio && <Aviso tono="warning">{pregunta.queCambio}</Aviso>}

      <SunmiCard className="p-0 overflow-hidden">
        {DATOS.map(({ campo, titulo }) => {
          const indice = mapeo[campo];
          if (campo === CAMPO.CANTIDAD && indice === null) return null;
          if (campo === CAMPO.DESCUENTO && indice === null) return null;
          return (
            <Dato
              key={campo}
              titulo={titulo}
              nombreColumna={indice === null ? null : titulos[indice]}
              abierto={cambiando === campo}
              titulos={titulos}
              onAbrir={() => setCambiando(cambiando === campo ? null : campo)}
              onElegir={(i) => cambiarColumna(campo, i)}
            />
          );
        })}

        <Dato
          titulo="Precio"
          nombreColumna={precioElegido ? titulos[columnaPrecio] : null}
          textoSinElegir="Elegí cuál es"
          comparacion={comparacion}
          evidencia={evidenciaDePrecio(respaldo.get(columnaPrecio))}
          abierto={cambiando === "precio"}
          titulos={titulos}
          soloEstas={pregunta?.mapeo?.precios ?? null}
          respaldo={respaldo}
          onAbrir={() => setCambiando(cambiando === "precio" ? null : "precio")}
          onElegir={elegirPrecio}
        />
      </SunmiCard>

      {/* CON O SIN DESCUENTO, solo si el archivo trae una columna de descuento.
          Preguntarlo siempre sería preguntar por algo que no existe. */}
      {mapeo.descuento !== null && mapeo.descuento !== undefined && (
        <SunmiCard className="p-4 space-y-2">
          <p className="text-sm3 font-semibold sunmi-text-strong">
            ¿El precio ya tiene el descuento aplicado?
          </p>
          <div className="grid grid-cols-2 gap-3">
            <SunmiButton
              color={!conDescuento ? "cyan" : "slate"}
              onClick={() => setConDescuento(false)}
              aria-pressed={!conDescuento}
              className="min-h-toque text-base font-semibold"
            >
              Ya lo tiene
            </SunmiButton>
            <SunmiButton
              color={conDescuento ? "cyan" : "slate"}
              onClick={() => setConDescuento(true)}
              aria-pressed={conDescuento}
              className="min-h-toque text-base font-semibold"
            >
              Hay que restarlo
            </SunmiButton>
          </div>
          <p className="text-sm2 sunmi-text-muted leading-snug">
            Si no estás seguro, dejalo como está: el sistema va a avisar si los costos no cierran.
          </p>
        </SunmiCard>
      )}

      <div className="space-y-2">
        <h2 className="text-sm3 font-semibold sunmi-text-strong">Así quedan los primeros productos</h2>
        {ejemplos.slice(0, 3).map((e, i) => (
          <SunmiCard key={i} className="p-3">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm3 sunmi-text-strong truncate">
                  {valor(e, mapeo.descripcion) || "(sin nombre)"}
                </div>
                <div className="text-xs2 sunmi-text-muted">
                  Código {valor(e, mapeo.codigo) || "—"}
                  {mapeo.cantidad !== null && mapeo.cantidad !== undefined
                    ? ` · Caja de ${valor(e, mapeo.cantidad) || "—"}`
                    : ""}
                </div>
              </div>
              <div className="text-sm3 font-semibold tabular-nums sunmi-text-strong shrink-0">
                {precioElegido ? money(numeroDeLista(valor(e, columnaPrecio))) : "—"}
              </div>
            </div>
          </SunmiCard>
        ))}
      </div>

      {/* CUÁNTOS PRODUCTOS SALIERON Y CUÁNTOS RENGLONES NO LO ERAN.
          Los dos números juntos, porque uno solo no se puede verificar contra el
          papel: "salteé 3" no dice si el archivo tenía 16 renglones o 300. */}
      {conteo && (
        <p className="text-sm2 sunmi-text-muted leading-snug">
          {conteo.filas === 1 ? "Leí 1 producto" : `Leí ${conteo.filas} productos`}
          {conteo.descartadas > 0
            ? `, y salteé ${
                conteo.descartadas === 1
                  ? "1 renglón que no es un producto"
                  : `${conteo.descartadas} renglones que no son productos`
              } (${motivosEnCriollo(conteo.descartesPorMotivo)}).`
            : "."}
        </p>
      )}

      <div className="space-y-2">
        <SunmiButton
          color="cyan"
          onClick={() =>
            onConfirmado({
              columnaPrecio,
              // Viaja al lado de la columna y no en su lugar: el servidor
              // necesita las dos cosas —qué columna y si alguien la eligió— y
              // mandar `null` cuando no la eligió perdería la propuesta, que la
              // pantalla igual quiere mostrar.
              precioElegidoPorUsuario,
              conDescuento,
              mapeo,
              titulos,
              huella: pregunta?.huella,
            })
          }
          disabled={!puedeSeguir}
          className="w-full min-h-toque text-base font-bold"
        >
          {trabajando ? "Leyendo…" : "Está bien, seguir"}
        </SunmiButton>
        {!precioElegido && (
          <p className="text-sm2 sunmi-text-warning text-center leading-snug">
            Elegí cuál columna es el precio que te factura este proveedor.
          </p>
        )}
        <SunmiButton color="slate" onClick={onVolver} className="w-full min-h-toque text-sm3">
          Algo está mal
        </SunmiButton>
      </div>
    </>
  );
}

/**
 * POR QUÉ SE SALTEARON, EN CRIOLLO Y CONTADO.
 *
 * "2 encabezados y 3 títulos de rubro". Los motivos vienen del servidor como
 * claves —`ENCABEZADO`, `SIN_CODIGO`, `SIN_PRECIO`, `TITULO_O_SUELTA`— y cada una
 * sale de un lugar distinto de la lectura: las dos primeras del lector, que mira
 * la forma del renglón, y las otras del mapa de columnas, que ya sabe cuál es el
 * código y cuál el precio.
 *
 * Un motivo que no esté en esta tabla se muestra con su clave y no se esconde: un
 * motivo nuevo que apareciera en silencio dejaría el número sin explicación, y el
 * número sin explicación es lo que había antes.
 */
const EN_CRIOLLO = {
  ENCABEZADO: ["encabezado", "encabezados"],
  TITULO_O_SUELTA: ["título o renglón suelto", "títulos y renglones sueltos"],
  SIN_CODIGO: ["título de rubro, sin código", "títulos de rubro, sin código"],
  SIN_PRECIO: ["renglón sin precio", "renglones sin precio"],
  SIN_NOMBRE: ["renglón sin nombre", "renglones sin nombre"],
};

function motivosEnCriollo(porMotivo) {
  const entradas = Object.entries(porMotivo ?? {}).filter(([, n]) => Number(n) > 0);
  if (entradas.length === 0) return "títulos y encabezados";
  return entradas
    .map(([motivo, n]) => {
      const nombres = EN_CRIOLLO[motivo];
      if (!nombres) return `${n} × ${motivo}`;
      return `${n} ${n === 1 ? nombres[0] : nombres[1]}`;
    })
    .join(" y ");
}

/** "Es la que coincide con tus costos en 94 de cada 100 productos". */
function evidenciaDePrecio(r) {
  if (!r || !r.comparables) return null;
  const de100 = Math.round((r.explicadas / r.comparables) * 100);
  return `Es la que coincide con tus costos en ${de100} de cada 100 productos.`;
}

/**
 * LA COMPARACIÓN ENTRE LAS CANDIDATAS, EN UNA LÍNEA.
 *
 * "C/IVA coincide en 4 de cada 9; S/IVA, en 1." Ordenada de mejor a peor.
 *
 * ── POR QUÉ HACE FALTA, SI CADA OPCIÓN YA TRAE SU NÚMERO ──────────────────
 *
 * Porque los números de cada opción solo se ven con el desplegable ABIERTO, y la
 * pregunta que hay que contestar es comparativa: no "¿esta columna es buena?"
 * sino "¿cuál de las dos?". Sin verlas juntas, elegir bien depende de abrir el
 * desplegable y acordarse del primer número mientras se lee el segundo.
 *
 * Devuelve null cuando no hay con qué comparar —una sola candidata, o ninguna
 * medida—, porque una comparación de un solo término no es una comparación.
 *
 * @returns { texto, empate } | null
 */
export function comparacionDeColumnas(opciones = [], titulos = []) {
  const medidas = opciones
    .filter((o) => !o.conDescuento && Number(o.comparables) > 0)
    .map((o) => ({
      titulo: titulos[o.columna] || `Columna ${o.columna + 1}`,
      explicadas: Number(o.explicadas) || 0,
      comparables: Number(o.comparables),
    }))
    .sort((a, b) => b.explicadas - a.explicadas);

  if (medidas.length < 2) return null;

  const [mejor, segunda] = medidas;
  const partes = medidas.map((m, i) =>
    i === 0
      ? `${m.titulo} coincide con tus costos en ${m.explicadas} de cada ${m.comparables}`
      : `${m.titulo}, en ${m.explicadas}`
  );

  return {
    texto: partes.join("; ") + ".",
    // ── EL EMPATE SE DICE, NO SE DESEMPATA ──────────────────────────────
    //
    // Dos columnas que explican lo mismo son dos respuestas igual de defendibles
    // con la evidencia que hay, y elegir una por el orden sería volver a decidir
    // por el nombre, que es de donde vino todo esto. Se dice que empataron y se
    // pide elegir.
    empate: mejor.explicadas === segunda.explicadas,
  };
}

/**
 * LAS COLUMNAS QUE OFRECE EL «CAMBIAR» DE UN DATO, EN EL ORDEN EN QUE SE MUESTRAN.
 *
 * ── NUNCA VACÍA ────────────────────────────────────────────────────────────
 *
 * Si el sistema no encontró ninguna candidata —`soloEstas` llega como `[]`—, se
 * ofrecen TODAS las columnas del archivo. Es la única salida que tiene quien
 * confirma cuando el lector se equivocó: con la lista vacía, "Está bien,
 * seguir" quedaba bloqueado para siempre y no había nada que tocar (Mauro,
 * 2026-11-05: el precio quedó pegado al nombre en «PRODUCTO PRECIO ($)», no hubo
 * candidatas, y la hoja se abría sin una sola opción).
 *
 * ── LA MEJOR ARRIBA, Y "MEJOR" ES LA QUE EXPLICA MÁS ────────────────────
 *
 * El orden que llega en `soloEstas` es el de las candidatas por lo que su
 * TÍTULO parece, y ese orden no dice nada sobre cuál es el precio que hay que
 * costear: "S/IVA" se parece a un precio tanto como "C/IVA". Poner primera a
 * la que explica más productos es poner primera a la que tiene evidencia.
 *
 * No es cosmético: la primera opción de una lista es la que se toca sin
 * pensar, y acá lo que se toca decide todos los costos de la lista.
 *
 * Sin respaldo —la pantalla de la primera lectura todavía no lo tiene— se
 * respeta el orden que vino, que es lo único que hay.
 */
export function columnasParaElegir(soloEstas, titulos = [], respaldo = null) {
  const base = Array.isArray(soloEstas) && soloEstas.length > 0 ? soloEstas : titulos.map((_, i) => i);
  return [...base].sort((a, b) => {
    const ra = respaldo?.get(a);
    const rb = respaldo?.get(b);
    if (!ra && !rb) return 0;
    if (!ra) return 1;
    if (!rb) return -1;
    return (rb.explicadas ?? 0) - (ra.explicadas ?? 0);
  });
}

function valor(ejemplo, indice) {
  if (indice === null || indice === undefined) return "";
  return String(ejemplo?.valores?.[indice] ?? "").trim();
}

/**
 * Un dato detectado, con el botón para cambiar de columna.
 *
 * La lista de columnas se abre ADENTRO de la fila y no en un modal: en un
 * teléfono, un modal encima tapa justamente los ejemplos que uno está mirando
 * para decidir.
 */
function Dato({
  titulo,
  nombreColumna,
  textoSinElegir = "Sin detectar",
  evidencia,
  abierto,
  titulos = [],
  soloEstas = null,
  respaldo = null,
  comparacion = null,
  onAbrir,
  onElegir,
}) {
  const indices = columnasParaElegir(soloEstas, titulos, respaldo);
  return (
    <div className="p-3 border-b sunmi-divider last:border-b-0">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm3 font-semibold sunmi-text-strong">{titulo}</div>
          <div className="text-sm2 sunmi-text-muted truncate">
            {nombreColumna ? `columna «${nombreColumna}»` : textoSinElegir}
          </div>
          {evidencia && <div className="text-sm2 sunmi-text-success leading-snug">{evidencia}</div>}
          {/* LA COMPARACIÓN, siempre visible y sin abrir nada: la pregunta es
              cuál de las dos, y para contestarla hay que verlas juntas. */}
          {comparacion && (
            <div className="text-sm2 sunmi-text-muted leading-snug">{comparacion.texto}</div>
          )}
          {comparacion?.empate && (
            <div className="text-sm2 sunmi-text-warning leading-snug">
              Las dos coinciden igual: con tus costos no se puede saber cuál es. Elegí vos.
            </div>
          )}
        </div>
        <SunmiButton
          color="slate"
          onClick={onAbrir}
          aria-expanded={abierto}
          className="min-h-toque min-w-toque shrink-0 text-sm2"
        >
          {abierto ? "Cerrar" : "Cambiar"}
        </SunmiButton>
      </div>

      {abierto && (
        <div className="mt-2 space-y-1">
          {indices.map((i) => {
            const r = respaldo?.get(i);
            return (
              <SunmiButton
                key={i}
                color="ghost"
                onClick={() => onElegir(i)}
                className="w-full text-left min-h-toque sunmi-surface-soft rounded-lg px-3 block"
              >
                <span className="text-sm3 sunmi-text-strong">
                  {titulos[i] || `Columna ${i + 1}`}
                </span>
                {r?.comparables ? (
                  <span className="block text-xs2 sunmi-text-muted">
                    coincide en {Math.round((r.explicadas / r.comparables) * 100)} de cada 100
                  </span>
                ) : null}
              </SunmiButton>
            );
          })}
        </div>
      )}
    </div>
  );
}
