"use client";

import { useRef, useState, useEffect, useCallback, memo } from "react";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiCampoBusquedaVoz from "@/components/sunmi/SunmiCampoBusquedaVoz";
import { showError } from "@/components/sunmi/SunmiToast";
import { fromUnidades } from "@/lib/conversiones/stock";
import { textoDeStockEnTresNiveles } from "@/lib/stock/presentacion";
import { rankearProductos } from "@/lib/pos-ventas/rankearProductos";
import {
  ENTER,
  LECTURA,
  clasificarEnter,
  decidirLectura,
  sumarCodigoNoEncontrado,
  avisarErrorDeLectura,
  crearManejadorDeRafaga,
} from "@/lib/pos-ventas/lecturaEscaner";
import AvisoProductoNoEncontrado from "@/components/pos-ventas/AvisoProductoNoEncontrado";
const DEFAULT_SEARCH_API = "/api/pos-ventas/buscar-producto";
const NO_DISPONIBLE_MSG = "Producto no disponible para la venta";

function labelFormato(unidad) {
  switch (unidad) {
    case "cajon": return "cajones";
    case "pack": return "packs";
    default: return "formatos";
  }
}

function BuscadorProductos({
  localId,
  clienteId = null,
  onAgregar,
  apiPath,
  esDeposito = false,
  wrapCard = true,
  mostrarStock = true,
  // El aviso bloqueante de "producto no encontrado" al escanear. Lo pide solo
  // el POS de venta, donde un código perdido es un producto sin cobrar; ofertas
  // y combos usan este mismo buscador y siguen como estaban.
  avisarNoEncontrado = false,
  // El suelto como un resultado más ("Camel Yellow 20 · suelto", tercer nivel
  // de empaque). Lo pide solo el POS de venta: en ofertas, combos y el consumo
  // del personal un suelto no se puede elegir.
  conSueltos = false,
  // Con el modal de pago abierto, una ráfaga del lector no agrega nada: se come
  // y se ignora. Lo pasa el POS de venta (ver `crearManejadorDeRafaga`).
  escaneoBloqueado = false,
}) {
  const searchApi = apiPath || DEFAULT_SEARCH_API;
  const inputRef = useRef(null);
  const [query, setQuery] = useState("");
  const [resultados, setResultados] = useState([]);
  // De qué texto son los resultados que se ven, o null si la última búsqueda
  // falló y quedaron los de antes. El Enter agrega el primero solo si son de lo
  // que está escrito (2026-12-31): si no, entraba el de la búsqueda anterior.
  const [resultadosDe, setResultadosDe] = useState(null);
  const [loading, setLoading] = useState(false);
  // De qué texto fue la última búsqueda terminada, y si salió bien. Entre que se
  // escribe y sale la búsqueda pasan 300 ms: sin esto, en ese rato se leía "No
  // se encontraron productos" de algo que todavía no se había buscado.
  const [buscado, setBuscado] = useState(null);
  const turnoRef = useRef(0);
  // Lo escrito que se está buscando ahora: otro Enter no lo vuelve a pedir.
  const enViajeRef = useRef(null);
  const [escuchando, setEscuchando] = useState(false);
  const [queryInterpretada, setQueryInterpretada] = useState(null);
  const debounceRef = useRef(null);
  const lastKeyTime = useRef(0);
  const scanBuffer = useRef("");
  // Los códigos leídos que no encontraron producto; vacío es aviso cerrado. El
  // ref espeja el estado para `handleKeyDown`, que decide al leer.
  const [codigosNoEncontrados, setCodigosNoEncontrados] = useState([]);
  const avisoAbiertoRef = useRef(false);
  const escaneoBloqueadoRef = useRef(escaneoBloqueado);
  escaneoBloqueadoRef.current = escaneoBloqueado;

  // El campo y la lista vuelven a cero, y también lo buscado: si no, escribir de
  // nuevo lo mismo diría "No se encontraron productos" antes de buscarlo.
  const vaciar = () => {
    setQuery("");
    setResultados([]);
    setQueryInterpretada(null);
    setBuscado(null);
  };

  const abrirAvisoNoEncontrado = (codigo) => {
    avisoAbiertoRef.current = true;
    scanBuffer.current = "";
    vaciar();
    setCodigosNoEncontrados((previos) => sumarCodigoNoEncontrado(previos, codigo));
    avisarErrorDeLectura();
  };

  const alEntenderAviso = () => {
    avisoAbiertoRef.current = false;
    scanBuffer.current = "";
    setCodigosNoEncontrados([]);
    inputRef.current?.focus();
  };

  // Autofocus al montar
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // ── EL LECTOR EN CUALQUIER LUGAR DE LA PANTALLA (Emanuel, 2026-11-17) ────
  //
  // Se escucha la pantalla entera —`window`, en captura—. Una ráfaga del lector
  // que termina fuera de este campo —en la cantidad de un renglón, en otro
  // campo, o sin ningún campo con el foco— es un escaneo: si estaba en un campo,
  // el campo vuelve a lo que tenía; el código se busca y se agrega igual que si
  // se hubiera escaneado acá; y el foco vuelve acá para el próximo. Su Enter no
  // llega a nada más: antes, con el foco afuera, abría el cobro.
  //
  // Con el modal de pago abierto (`escaneoBloqueado`) la ráfaga se come y no se
  // agrega nada. El criterio y el porqué están en `lib/pos-ventas/lecturaEscaner.js`.
  //
  // Solo con `avisarNoEncontrado`, que es el POS de venta: ofertas y combos
  // usan este buscador y siguen como estaban. El foco va en la tarea siguiente
  // para que el campo pierda el foco con su valor ya devuelto: su `onBlur`
  // normaliza con el valor del último dibujo.
  useEffect(() => {
    if (!avisarNoEncontrado) return undefined;
    const alTeclear = crearManejadorDeRafaga({
      buscador: () => inputRef.current,
      avisoAbierto: () => avisoAbiertoRef.current,
      escaneoBloqueado: () => escaneoBloqueadoRef.current,
      // Primero el foco y después la búsqueda: si la ráfaga cayó en la cantidad
      // de un renglón, ese campo guarda su valor al perder el foco, y tiene que
      // guardarlo ANTES de que el producto escaneado le sume a su línea.
      alEscanearFueraDelBuscador: ({ codigo }) => {
        setTimeout(() => {
          inputRef.current?.focus();
          setQuery(codigo);
          buscarRef.current(codigo, true);
        }, 0);
      },
    });
    window.addEventListener("keydown", alTeclear, true);
    return () => window.removeEventListener("keydown", alTeclear, true);
    // `buscarRef` siempre tiene la búsqueda del último dibujo; el resto son setters y refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [avisarNoEncontrado]);

  // Buscar productos
  const buscar = useCallback(
    async (texto, autoAdd = false, fromVoice = false) => {
      if (!texto.trim() || !localId) {
        setResultados([]);
        setBuscado(null);
        return;
      }
      setLoading(true);
      // Una búsqueda escrita que contesta tarde, con otra ya pedida, no se mira.
      // La del lector (`autoAdd`) se atiende siempre: es un producto a cobrar.
      const turno = ++turnoRef.current;
      const vieja = () => !autoAdd && turno !== turnoRef.current;
      let terminada = { texto, ok: false };
      if (!autoAdd) enViajeRef.current = texto;
      const mostrar = (items) => {
        setResultados(items);
        setResultadosDe(texto);
      };
      try {
        const params = new URLSearchParams();
        params.set("q", texto);
        params.set("localId", String(localId));
        if (clienteId != null) params.set("clienteId", String(clienteId));
        if (fromVoice) params.set("fromVoice", "true");
        if (conSueltos) params.set("conSueltos", "1");
        const res = await fetch(`${searchApi}?${params.toString()}`, {
          credentials: "include",
        });
        const data = await res.json();
        if (vieja()) return;
        terminada = { texto, ok: !!data.ok };
        if (data.ok) {
          const items = rankearProductos(data.items || [], texto);
          // El backend devuelve queryInterpretada solo en fromVoice cuando la
          // transcripción no coincide con ninguna palabra real del catálogo.
          setQueryInterpretada(
            fromVoice && data.queryInterpretada ? data.queryInterpretada : null
          );

          // Código exacto (propio de esta ubicación, principal o secundario)
          // agrega. En el POS (`estricto`) una lectura del escáner que no es
          // exacta abre el aviso, sea un resultado, varios o ninguno; en
          // ofertas y combos el resultado único sigue agregando. La decisión es
          // de `lib/pos-ventas/lecturaEscaner.js`.
          const decision = decidirLectura({ items, texto, autoAdd, estricto: avisarNoEncontrado });
          if (decision.tipo === LECTURA.NO_DISPONIBLE) {
            showError(NO_DISPONIBLE_MSG);
            mostrar(items);
            return;
          }
          if (decision.tipo === LECTURA.AGREGAR) {
            onAgregar(decision.producto);
            terminada = null;
            vaciar();
            inputRef.current?.focus();
            return;
          }
          if (decision.tipo === LECTURA.NO_ENCONTRADO && avisarNoEncontrado) {
            abrirAvisoNoEncontrado(decision.codigo);
            terminada = null;
            return;
          }

          mostrar(items);
        }
      } catch (err) {
        console.error("Error buscando:", err);
      } finally {
        if (turno === turnoRef.current) {
          enViajeRef.current = null;
          if (terminada && !terminada.ok) setResultadosDe(null);
          setBuscado(terminada);
          setLoading(false);
        }
      }
    },
    [localId, clienteId, onAgregar, searchApi, avisarNoEncontrado, conSueltos]
  );
  // La búsqueda del último dibujo, para el escaneo que llega por `window`: el
  // manejador se cuelga una sola vez y no puede quedarse con el cliente o la
  // ubicación del primer dibujo.
  const buscarRef = useRef(buscar);
  buscarRef.current = buscar;

  // ── LA VOZ Y EL CAMPO SE FUERON AL KIT ────────────────────────────────────
  //
  // El reconocimiento, el idioma, el botón del micrófono y el "Escuchando..."
  // vivían acá adentro, y este era el ÚNICO lugar del ERP que los tenía. Ahora
  // son `SunmiCampoBusquedaVoz`, que usan este buscador y el de Productos.
  //
  // Lo que quedó de este lado es lo que NO es compartible: el escáner, el
  // auto-agregado por código exacto, el ranking y `fromVoice`. Por eso la pieza
  // avisa la voz por `onVoz` y no por `onChange` — acá dictar y teclear hacen
  // cosas distintas, y en Productos hacen la misma.
  const alDictar = (transcripcion) => {
    setQuery(transcripcion);
    buscar(transcripcion, false, true);
  };

  // Deteccion de scanner: Enter rapido (<200ms entre teclas)
  const handleKeyDown = (e) => {
    const now = Date.now();
    const diff = now - lastKeyTime.current;
    lastKeyTime.current = now;

    if (e.key === "Escape") {
      vaciar();
      inputRef.current?.focus();
      return;
    }

    // Con el aviso de "no encontrado" abierto no se lee nada. El aviso ya se
    // traga el teclado; esto es la segunda llave por si una tecla se cuela.
    if (avisoAbiertoRef.current) {
      e.preventDefault();
      scanBuffer.current = "";
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();

      // Cancelar debounce pendiente para evitar doble agregado
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }

      const tipoEnter = clasificarEnter({
        avisoAbierto: avisoAbiertoRef.current,
        msDesdeUltimaTecla: diff,
        buffer: scanBuffer.current,
      });
      if (tipoEnter === ENTER.IGNORAR) return;

      // Scanner: caracteres rapidos + Enter
      if (tipoEnter === ENTER.ESCANER) {
        setQuery(scanBuffer.current);
        buscar(scanBuffer.current, true);
        scanBuffer.current = "";
        return;
      }

      // Enter normal: agrega el primero si la lista es de lo escrito; si no, lo
      // busca en el acto.
      if (resultados.length > 0 && resultadosDe === query) {
        if (resultados[0].disponibleParaVenta === false) {
          showError(NO_DISPONIBLE_MSG);
          scanBuffer.current = "";
          return;
        }
        onAgregar(resultados[0]);
        vaciar();
        inputRef.current?.focus();
      } else if (query.trim() && enViajeRef.current !== query) {
        buscar(query);
      }
      scanBuffer.current = "";
      return;
    }

    // Acumular buffer del scanner
    if (e.key.length === 1) {
      if (diff > 500) scanBuffer.current = "";
      scanBuffer.current += e.key;
    }
  };

  // Debounce en escritura manual
  const handleChange = (e) => {
    const val = e.target.value;
    setQuery(val);
    // Escritura manual descarta la interpretación previa de voz.
    setQueryInterpretada(null);

    if (debounceRef.current) clearTimeout(debounceRef.current);

    // Si vacío, limpiar resultados al instante
    if (!val.trim()) {
      setResultados([]);
      setBuscado(null);
      return;
    }

    debounceRef.current = setTimeout(() => {
      buscar(val);
    }, 300);
  };

  // Agregar producto y limpiar
  const handleAgregar = (producto) => {
    if (producto?.disponibleParaVenta === false) {
      showError(NO_DISPONIBLE_MSG);
      return;
    }
    onAgregar(producto);
    vaciar();
    inputRef.current?.focus();
  };

  // Lo escrito, ¿ya se buscó? Con resultados a la vista, los de antes se quedan
  // hasta que salga la búsqueda nueva, como siempre.
  const sinBuscar = !!localId && query.trim() !== "" && resultados.length === 0 && buscado?.texto !== query;

  const contenido = (
    <>
      {/* Input con boton de voz — la pieza es del kit, ver el comentario de
          `alDictar`. "Buscando..." va por la ranura para conservar el orden de
          los renglones exactamente como estaba. */}
      <SunmiCampoBusquedaVoz
        inputRef={inputRef}
        id="buscar-producto"
        placeholder="Codigo o nombre del producto..."
        value={query}
        onChange={(texto) => handleChange({ target: { value: texto } })}
        onVoz={alDictar}
        onEscuchandoChange={setEscuchando}
        onKeyDown={handleKeyDown}
        autoFocus
        avisoDeEstado={
          loading || (sinBuscar && !escuchando) ? <div className="text-xs pos-text-muted mt-2">Buscando...</div> : null
        }
      />

      {!loading && !escuchando && queryInterpretada && resultados.length > 0 && (
        <div className="text-[11px] pos-text-muted mt-2 italic">
          Interpretado como: <span className="font-semibold not-italic">{queryInterpretada.toUpperCase()}</span>
        </div>
      )}

      {/* Resultados */}
      {resultados.length > 0 && (
        <div className="mt-2 space-y-1 max-h-60 overflow-y-auto">
          {resultados.map((p) => {
            const noDisponible = p.disponibleParaVenta === false;
            let stockNode = null;
            if (mostrarStock) {
              const factorPack = Number(p.factorPack) || 1;
              const mostrarDesglose =
                esDeposito && factorPack > 1 && p.unidadMedida !== "kg" && !p.esFiambreFijo;
              // Con sueltos, el stock se escribe en tres niveles ("9 atados y
              // 15 sueltos"); sin ellos es null y sigue el texto de siempre.
              const tresNiveles = textoDeStockEnTresNiveles(p, esDeposito);
              if (p.sinStock && p.disponibleParaVenta === false) {
                stockNode = <span className="pos-text-danger font-semibold">Sin stock</span>;
              } else if (tresNiveles !== null) {
                stockNode = <span>Stock: {tresNiveles}</span>;
              } else if (mostrarDesglose) {
                const { bultos, sueltas } = fromUnidades({ unidades: Number(p.stock), factorPack });
                stockNode = (
                  <span>Stock: {bultos} {labelFormato(p.unidadMedida)} x{factorPack} + {sueltas} uds</span>
                );
              } else {
                stockNode = (
                  <span>Stock: {p.unidadMedida === "kg" ? `${Number(p.stock).toFixed(3)} kg` : p.stock}</span>
                );
              }
            }
            return (
              <div
                // El gemelo " · suelto" es el mismo producto: la clave lo distingue.
                key={p.esSuelto ? `${p.productoBaseId}-suelto` : p.productoBaseId}
                onClick={() => handleAgregar(p)}
                className={`flex items-center justify-between gap-2 px-2 py-2 rounded-lg pos-bg-surface-interactive transition cursor-pointer ${noDisponible ? "opacity-60" : ""}`}
              >
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium truncate">{p.nombre}</div>
                  <div className="text-[11px] pos-text-muted">
                    {p.codigoBarra && (
                      <span className={mostrarStock ? "mr-3" : undefined}>Cod: {p.codigoBarra}</span>
                    )}
                    {stockNode}
                  </div>
                </div>
                <div className="text-sm font-semibold pos-text-accent shrink-0">
                  {p.esServicioImporteVariable
                    ? "Importe variable"
                    : `$${Number(p.precioVenta).toLocaleString("es-AR", {
                        minimumFractionDigits: 2,
                      })}`}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {!loading && !escuchando && query.trim() && resultados.length === 0 && buscado?.texto === query && (
        <div className="text-xs pos-text-muted mt-2">
          {buscado.ok ? "No se encontraron productos." : "No se pudo buscar. Probá de nuevo."}
        </div>
      )}

      <AvisoProductoNoEncontrado codigos={codigosNoEncontrados} onEntendido={alEntenderAviso} />
    </>
  );

  return wrapCard ? <SunmiCard className="p-2 lg:p-3">{contenido}</SunmiCard> : contenido;
}

export default memo(BuscadorProductos);
