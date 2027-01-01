"use client";

// LOS PRODUCTOS QUE SE RECIBEN, EN UNA TABLA: LA COMPUTADORA (desde 768 px).
//
// Dice lo mismo que `TarjetaLineaFactura`, que es la del celular, y no decide
// nada: los números, los avisos y los tonos salen de `loQueDiceLaLinea`, y el
// orden de las filas, de `filasDeLaTabla`.
//
// Las columnas tienen lugar fijo, así que nada se corre al filtrar ni al
// revisar. Donde no entra se desplaza de costado con las acciones a la vista
// (`sunmi-columna-fija`).

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiAccionRapida, { TEXTO_COINCIDE } from "@/components/sunmi/SunmiAccionRapida";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiTable from "@/components/sunmi/SunmiTable";
import {
  PorcentajeDelErp,
  TEXTO_CORREGIR,
  TEXTO_DIVIDIR_RENGLON,
} from "@/components/compras-proveedor/TarjetaLineaFactura";
import {
  ROTULO_RENGLON_DE_LA_FACTURA,
  TEXTO_DESHACER,
  TEXTO_MODIFICAR,
  detalleDelRenglon,
  textoDividido,
} from "@/components/compras-proveedor/TarjetaRenglonDividido";
import { claveDeFila } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";
import { ROTULO_IMPORTE_SIN_IMPUESTOS, textoConImpuestos } from "@/lib/compras-proveedor/importeConImpuestos";
import {
  TEXTO_SIN_PRODUCTO_CORTO,
  etiquetaDeCoincide,
  loPedidoEnNumeros,
  loQueDiceLaLinea,
} from "@/lib/compras-proveedor/loQueDiceLaLinea";
import { FILA, SIN_RESULTADOS, ofreceDividir } from "@/lib/compras-proveedor/recepcion/listaDeLaRecepcion";
import { formatearMoneda } from "@/lib/moneda";

export const TEXTO_ELEGIR_PRODUCTO = "Elegir producto";
export const TEXTO_REVISADA = "✓ Revisada";
export const TEXTO_NO_VINO = "No vino";

const TONO = { peligro: "alerta", aviso: "aviso" };
const POR = { u: "por unidad", pack: "por bulto", kg: "por kilo", pieza: "por pieza" };

/** El texto, sin dejar que un renglón termine entre el número y su unidad. */
function SinPartir({ texto }) {
  return texto.split(/(\d[\d.,]* (?:u|kg|PACK)(?![\wáéíóúñ]))/i).map((parte, i) =>
    i % 2 ? (
      <span key={i} className="whitespace-nowrap">
        {parte}
      </span>
    ) : (
      parte
    )
  );
}

/** Un número con su aclaración debajo. */
function Celda({ children, debajo = null }) {
  return (
    <>
      <span className="block sunmi-text-strong">{children}</span>
      {debajo && <span className="block text-sm2 sunmi-text-muted">{debajo}</span>}
    </>
  );
}

function Producto({ f, dice }) {
  const { renglones } = dice;
  return (
    <div className={f.divididaDeId != null ? "pl-6" : ""} data-linea={claveDeFila(f)}>
      <p className="font-medium sunmi-text-strong line-clamp-2 break-words" title={f.producto || f.textoCrudo || undefined}>
        {f.producto || f.textoCrudo || "Sin nombre"}
      </p>
      {dice.advertencias.map((aviso) => (
        <p key={aviso} className="text-sm2 sunmi-text-warning break-words">
          {aviso}
        </p>
      ))}
      {dice.textoDejaSuPrecio && <p className="text-sm2 sunmi-text-muted break-words">{dice.textoDejaSuPrecio}</p>}
      {dice.todavia && (
        <p className="text-sm2 sunmi-text-muted break-words">
          {dice.sinProducto ? TEXTO_SIN_PRODUCTO_CORTO : dice.todavia}
        </p>
      )}
      {renglones.bonificado && <p className="text-sm2 sunmi-text-muted break-words">{renglones.bonificado}</p>}
    </div>
  );
}

function Cantidad({ f, dice, sinPedidoPrevio }) {
  // Lo pedido, solo si no hay nada más preciso que decir de la cantidad.
  const pediste =
    !sinPedidoPrevio && !dice.noPedida && !dice.sinProducto && f.cantidadPedida != null
      ? `pediste ${loPedidoEnNumeros(f)}`
      : null;
  const debajo = [dice.elPapelDice, dice.diferencia].filter(Boolean).join(" · ") || pediste;
  return (
    <Celda debajo={debajo && <SinPartir texto={debajo} />}>
      <SinPartir texto={String(dice.renglones.cantidad ?? "—")} />
    </Celda>
  );
}

function Papel({ papel }) {
  if (!papel) return "—";
  if (papel.bonificado) return <Celda>bonificado</Celda>;
  if (papel.pack) {
    // Cada importe con su rótulo, y nunca partido: el del pack y el de la unidad.
    return (
      <Celda debajo={<span className="whitespace-nowrap">{`${formatearMoneda(papel.pack.unidad)} / u`}</span>}>
        <span className="whitespace-nowrap">{formatearMoneda(papel.pack.pack)}</span>{" "}
        <span className="whitespace-nowrap text-sm2 sunmi-text-muted">{`el pack de ${papel.pack.n}`}</span>
      </Celda>
    );
  }
  return (
    <Celda debajo={[POR[papel.unidad], papel.nota].filter(Boolean).join(" · ")}>
      <span className="whitespace-nowrap">{formatearMoneda(papel.importe)}</span>
    </Celda>
  );
}

function Erp({ erp }) {
  if (!erp) return "—";
  return (
    <>
      <span className="block whitespace-nowrap sunmi-text-strong">{formatearMoneda(erp.importe)}</span>
      <PorcentajeDelErp erp={erp} />
    </>
  );
}

function Acciones({ f, dice, revisada, corregida, guardando, onCoincide, onCorregir, onDividir }) {
  const principal = "px-3 text-sm2 whitespace-nowrap";
  // Un surtido tampoco tiene producto, y no se elige: se divide.
  if (dice.sinProducto && !revisada && !onDividir) {
    return (
      <SunmiButton color="primary" type="button" disabled={guardando} onClick={() => onCorregir(f)} className={principal}>
        {TEXTO_ELEGIR_PRODUCTO}
      </SunmiButton>
    );
  }
  const corregir = (
    <SunmiLinkButton
      onClick={() => onCorregir(f)}
      disabled={guardando}
      className="text-sm2 no-underline"
      aria-label={`Corregir ${f.producto || f.textoCrudo || "este producto"}`}
    >
      {TEXTO_CORREGIR}
    </SunmiLinkButton>
  );
  return (
    // El alto es el del botón, haya botón o insignia: revisar no mueve la fila.
    <span className="inline-flex flex-wrap min-h-boton items-center justify-end gap-x-2">
      {revisada ? (
        <span
          className={`whitespace-nowrap rounded-md px-2 py-0.5 text-sm2 font-semibold ${
            f.noVino ? "sunmi-badge-muted" : "sunmi-state-success sunmi-text-success"
          }`}
          data-revisada
        >
          {f.noVino ? TEXTO_NO_VINO : dice.coincide && !corregida && !f.loContado?.faltan ? TEXTO_COINCIDE : TEXTO_REVISADA}
        </span>
      ) : onDividir ? (
        <SunmiButton color="primary" type="button" disabled={guardando} onClick={() => onDividir(f)} className={principal}>
          {TEXTO_DIVIDIR_RENGLON}
        </SunmiButton>
      ) : (
        dice.coincide && (
          <SunmiAccionRapida
            onClick={() => onCoincide(f)}
            disabled={guardando}
            aria-label={etiquetaDeCoincide(f)}
            className="min-h-0 px-3 py-1.5 text-sm2 whitespace-nowrap"
          >
            {TEXTO_COINCIDE}
          </SunmiAccionRapida>
        )
      )}
      {corregir}
    </span>
  );
}

/** El renglón del papel que se repartió, arriba de sus partes. */
function RenglonDividido({ division, ocupado, onModificar, onDeshacer }) {
  const { renglon, partes, abierta, lineaId } = division;
  const conImpuestos = textoConImpuestos(renglon.subtotal, renglon.costoFinal);
  const detalle = [
    detalleDelRenglon(renglon),
    renglon.subtotal != null
      ? `${conImpuestos ? `${ROTULO_IMPORTE_SIN_IMPUESTOS}: ` : ""}${formatearMoneda(renglon.subtotal)}`
      : null,
    conImpuestos,
  ].filter(Boolean);
  return (
    <div className="flex items-center gap-4" data-renglon-de-la-factura={renglon.lineaId}>
      <div className="min-w-0 flex-1">
        <p className="text-sm2 sunmi-text-muted">{ROTULO_RENGLON_DE_LA_FACTURA}</p>
        <p className="font-medium sunmi-text-strong break-words">{renglon.descripcion || "—"}</p>
        <p className="text-sm2 sunmi-text-muted tabular-nums break-words">{detalle.join(" · ")}</p>
      </div>
      <span className="shrink-0 text-sm2 font-semibold sunmi-text-success">{textoDividido(partes.length)}</span>
      {abierta && (
        <span className="shrink-0 flex items-center gap-2">
          <SunmiButton color="slate" type="button" disabled={ocupado} onClick={() => onModificar(lineaId, partes)}>
            {TEXTO_MODIFICAR}
          </SunmiButton>
          <SunmiButton color="slate" type="button" disabled={ocupado} onClick={() => onDeshacer(lineaId)}>
            {TEXTO_DESHACER}
          </SunmiButton>
        </span>
      )}
    </div>
  );
}

const NUMERO = "align-middle tabular-nums";

/**
 * @param {object[]} items      lo que arma `filasDeLaTabla`
 * @param {Function} yaRevisada (fila) => boolean
 * @param {Function} corregida  (fila) => boolean: se guardó otra cantidad que la del papel
 * @param {*} elegida           la clave de la fila abierta en el panel, o null
 * @param {string} vacio        qué dice sin filas
 */
export default function TablaDeLaRecepcion({
  items,
  sinPapel = false,
  sinPedidoPrevio = false,
  yaRevisada,
  corregida,
  ocupadas = {},
  ocupado = false,
  elegida = null,
  vacio = SIN_RESULTADOS,
  onCoincide,
  onCorregir,
  onDividir = null,
  onModificarDivision,
  onDeshacerDivision,
}) {
  const dice = new Map(
    items.filter((i) => i.tipo === FILA.LINEA).map((i) => [i.clave, loQueDiceLaLinea(i.fila, { sinPedidoPrevio })])
  );
  const deLaLinea = (render) => (i) => render(i.fila, dice.get(i.clave));

  const producto = {
    clave: "producto",
    titulo: "Producto",
    tdClassName: "align-middle",
    render: deLaLinea((f, d) => <Producto f={f} dice={d} />),
  };
  const total = {
    clave: "total",
    titulo: "Total",
    align: "der",
    thClassName: "sunmi-columna-total",
    tdClassName: `${NUMERO} whitespace-nowrap font-semibold sunmi-text-strong`,
    render: deLaLinea((f, d) => (d.renglones.total === null ? "—" : formatearMoneda(d.renglones.total))),
  };
  const acciones = {
    clave: "acciones",
    titulo: "",
    align: "der",
    thClassName: "sunmi-columna-acciones sunmi-columna-fija",
    tdClassName: "align-middle sunmi-columna-fija",
    render: deLaLinea((f, d) => (
      <Acciones
        f={f}
        dice={d}
        revisada={yaRevisada(f)}
        corregida={corregida(f)}
        guardando={ocupadas[claveDeFila(f)] === true}
        onCoincide={onCoincide}
        onCorregir={onCorregir}
        // En los demás renglones se divide desde adentro de Corregir.
        onDividir={f.surtido === true && ofreceDividir(f, { sinPedidoPrevio }) ? onDividir : null}
      />
    )),
  };
  const deNumero = (clave, titulo, ancho, render) => ({
    clave,
    titulo,
    align: "der",
    thClassName: ancho,
    tdClassName: NUMERO,
    render: deLaLinea(render),
  });
  const cantidad = (f, d) => <Cantidad f={f} dice={d} sinPedidoPrevio={sinPedidoPrevio} />;

  const columnas = sinPapel
    ? [
        producto,
        deNumero("llego", "Llegó", "sunmi-columna-cantidad", cantidad),
        deNumero("costo", "Costo", "sunmi-columna-precio", (f, d) => <Papel papel={d.renglones.costo} />),
        total,
        acciones,
      ]
    : [
        producto,
        deNumero("factura", "Factura", "sunmi-columna-factura", cantidad),
        deNumero("papel", "Papel", "sunmi-columna-papel", (f, d) => <Papel papel={d.renglones.papel} />),
        deNumero("erp", "ERP", "sunmi-columna-precio", (f, d) => <Erp erp={d.renglones.erp} />),
        total,
        acciones,
      ];

  return (
    <div className="min-w-0 overflow-hidden rounded-xl2 border sunmi-border sunmi-bg-card sunmi-caja-de-productos">
      <SunmiTable
        className="table-fixed min-w-tablaProductos text-sm3"
        columnas={columnas}
        filas={items}
        claveFila={(i) => i.clave}
        vacio={vacio}
        claseFila={(i) => (i.tipo === FILA.TITULO || i.tipo === FILA.DIVISION ? "text-sm3 sunmi-surface-soft" : "text-sm3")}
        tonoFila={(i) => {
          if (i.tipo !== FILA.LINEA || yaRevisada(i.fila)) return null;
          return TONO[dice.get(i.clave).tono] ?? null;
        }}
        filaSeleccionada={(i) => i.tipo === FILA.LINEA && elegida != null && i.clave === elegida}
        filaCompleta={(i) => {
          if (i.tipo === FILA.TITULO) return <span className="font-semibold sunmi-text-strong">{i.texto}</span>;
          if (i.tipo === FILA.VACIO) return <span className="block text-center sunmi-text-muted">{vacio}</span>;
          if (i.tipo === FILA.DIVISION) {
            return (
              <RenglonDividido
                division={i.division}
                ocupado={ocupado}
                onModificar={onModificarDivision}
                onDeshacer={onDeshacerDivision}
              />
            );
          }
          if (i.tipo === FILA.RESTO) {
            return (
              <span className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 break-words sunmi-text-muted">{i.renglon.rotulo}</span>
                <span className="shrink-0 whitespace-nowrap tabular-nums sunmi-text-strong">
                  {i.renglon.texto ?? formatearMoneda(i.renglon.valor)}
                </span>
              </span>
            );
          }
          return null;
        }}
      />
    </div>
  );
}
