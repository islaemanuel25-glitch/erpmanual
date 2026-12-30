"use client";

// LAS LÍNEAS DE LA FACTURA, EN EL ORDEN DEL PAPEL.
//
// ── EL ORDEN LO MANDA LA FACTURA Y NO EL PEDIDO ───────────────────────────
//
// El renglón 1 del papel es el primero de la pantalla. Parece un detalle y es
// lo que hace usable la pantalla: se controla con la factura en la mano, y si
// la pantalla ordena por otra cosa —el pedido, el nombre, el código— hay que
// buscar cada renglón en vez de bajar con el dedo.
//
// Las líneas ya llegan en ese orden: `ComprobanteLinea` se guarda en el orden
// en que el lector las transcribió, y la conciliación no las reordena. Acá no
// se ordena nada, y eso es deliberado — hay un candado en transferencias que
// dice lo mismo sobre su lista.
//
// ── LOS CUATRO FILTROS SON LA PIEZA DEL KIT ───────────────────────────────
//
// `SunmiFiltroEstado`, la misma de la recepción de una transferencia y la del
// pedido. Lo que cambia son las opciones, que salen de
// `estadoDeLineaFacturada` y se calculan sobre las mismas filas que después se
// muestran: el número del filtro y lo que el filtro muestra no pueden separarse.

import { Fragment, useMemo, useState } from "react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiFiltroEstado from "@/components/sunmi/SunmiFiltroEstado";
import SunmiPantallaDeTrabajo from "@/components/sunmi/SunmiPantallaDeTrabajo";
import SunmiPill from "@/components/sunmi/SunmiPill";
import { TEXTO_TENGO_LA_FACTURA } from "./BloqueDeLaFactura";
import TarjetaLineaFactura from "./TarjetaLineaFactura";
import TarjetaRenglonDividido from "./TarjetaRenglonDividido";
import { sePuedeDividir } from "@/lib/compras-proveedor/recepcion/renglonDividido";
import { formatearMoneda } from "@/lib/moneda";
// El catálogo que dice el estado del papel en castellano. Sin esto, el último
// `||` devolvía el nombre crudo del enum —"MAL_LEIDO"— al celular.
import { comoSeDice, textoDelPapelSinTotal } from "@/lib/compras-proveedor/comprobante/pantalla";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import {
  FILTRO,
  esFilaDeEnvase,
  opcionesDeFiltro,
  pasaFiltro,
} from "@/lib/compras-proveedor/estadoDeLineaFacturada";
import {
  gananciaDelDeposito,
  textoDeLaGanancia,
} from "@/lib/compras-proveedor/gananciaDelDeposito";
import { claveDeFila } from "@/lib/compras-proveedor/comprobante/filasDeConciliacion";

/**
 * Un renglón de importe: rótulo a la izquierda, número a la derecha.
 *
 * Los tres se dibujan con la misma pieza para que las comas queden alineadas y
 * los tres números se lean como una cuenta y no como tres datos sueltos.
 *
 * La ganancia va en `fuerte` —es la respuesta— y en rojo cuando es NEGATIVA,
 * que es un caso real y no teórico: en el comprobante 5 del pedido 232 hay una
 * línea que se factura por encima del precio interno. Un número negativo sin
 * señal se lee como uno positivo cuando se mira rápido.
 */
function RenglonDeImporte({ rotulo, valor, porcentaje = null, fuerte = false, texto = null }) {
  const negativo = Number(valor) < 0;
  return (
    <span className="flex items-baseline justify-between gap-renglon">
      <span className={`${fuerte ? "text-sm2 sunmi-text-strong" : "text-sm2 sunmi-text-muted"}`}>
        {rotulo}
      </span>
      <span
        className={`shrink-0 whitespace-nowrap tabular-nums ${
          fuerte
            ? `text-lg2 font-semibold ${negativo ? "sunmi-text-danger" : "sunmi-text-strong"}`
            : "text-sm2 sunmi-text-strong"
        }`}
      >
        {/* Un renglón sin importe que decir —el cambio de mercadería— lleva
            su leyenda en lugar de un $0,00 que se leería como "vale cero". */}
        {texto ?? formatearMoneda(valor)}
        {porcentaje != null
          ? ` (${porcentaje < 0 ? "−" : ""}${Math.abs(porcentaje).toFixed(1).replace(".", ",")} %)`
          : ""}
      </span>
    </span>
  );
}

export default function ListaDeLaFactura({
  // El pedido nació de una factura: no hubo pedido contra el cual comparar.
  // Viaja hasta la tarjeta, que es la que dibuja "Pediste".
  sinPedidoPrevio = false,
  comprobante,
  filas: filasDelPapel = [],
  /** El total IMPRESO del papel. Es lo que muestra el rótulo "Factura". */
  totalDelPapel = null,
  /** "Este papel no trae impuestos y este proveedor suele traerlos", o null. */
  avisoDeImpuestos = null,
  onCorregir,
  onCoincide,
  /** Los renglones con un "✓ Coincide" en curso, por `claveDeFila`: su botón
   *  queda ocupado hasta que vuelve la respuesta. */
  ocupadas = {},
  /** Qué líneas marcó la persona como controladas. `{ pedidoDetalleId: true }` */
  revisadas = {},
  /** La acción del final —«Recibir mercadería»—, después de la última tarjeta
   *  y en el flujo de la página: NO pegada al pie (2026-10-22, ver abajo).
   *  Se llama así y no `pie` porque `pie={` ya es el pie de
   *  `SunmiTabla`, con otro contrato y su propio candado: dos props con el
   *  mismo nombre y distinto significado es cómo un candado empieza a mirar el
   *  archivo equivocado. */
  accionDelPie = null,
  /**
   * ── LLEGÓ SIN FACTURA ───────────────────────────────────────────────────
   *
   * Es ESTA misma lista, con las líneas del pedido como filas —las arma
   * `filaSinPapel`— y sin papel del cual hablar: la cabecera no nombra un
   * comprobante ni dice cuánto facturó, porque no hay nada impreso.
   */
  sinPapel = false,
  /**
   * Lo que va entre la lista y el pie. Sin papel es el "Agregar producto" de
   * la recepción, para lo que vino sin pedirse.
   *
   * ESTA PROP YA ESTUVO Y SE SACÓ, porque nadie la pasaba (abajo está por qué).
   * Vuelve con un consumidor: el camino sin factura.
   */
  despuesDeLista = null,
  /** Sin papel: volver al recuadro para subir la factura. */
  onTengoLaFactura = null,
  /**
   * ── DIVIDIR UN RENGLÓN (#915) ───────────────────────────────────────────
   *
   * `onDividir(fila)` abre la hoja sobre un renglón; `onModificarDivision(
   * lineaId, partes)` la vuelve a abrir con las partes guardadas, y
   * `onDeshacerDivision(lineaId)` deshace. Las tres llaman al motor de
   * `dividirRenglon.js`; la lista solo decide dónde se ofrecen.
   */
  onDividir = null,
  onModificarDivision = null,
  onDeshacerDivision = null,
  /** Mientras se deshace una división, sus botones quedan quietos. */
  ocupado = false,
  // ── ACÁ ESTABAN `soloLectura` Y `despuesDeLista` ────────────────────────
  //
  // Los trajo el primer intento de mostrar un pedido ya recibido con esta misma
  // lista. No alcanzaba: un pedido cerrado no tiene filtros, ni contador de
  // revisadas, ni tarjetas para operar, así que terminó siendo otra pantalla
  // —`PedidoRecibido`— y estas dos props se quedaron sin nadie que las pasara.
  //
  // Se sacan en vez de dejarlas "por si acaso": una prop que nadie usa se lee
  // como una capacidad de la pieza, y la próxima persona la va a mantener.
}) {
  const [filtro, setFiltro] = useState(FILTRO.TODOS);

  // ── LOS ENVASES VAN APARTE ─────────────────────────────────────────────
  //
  // Las botellas de cambio de Secco a $0,025 suman al papel y no son
  // mercadería: no se revisan, no se filtran y no cuentan en la ganancia. Se
  // listan debajo, con su importe, para que el papel se pueda cotejar entero.
  // Ver `comprobante/envase.js`.
  const envases = useMemo(() => (filasDelPapel || []).filter(esFilaDeEnvase), [filasDelPapel]);
  const filas = useMemo(
    () => (filasDelPapel || []).filter((f) => !esFilaDeEnvase(f)),
    [filasDelPapel]
  );

  const opciones = useMemo(() => opcionesDeFiltro(filas), [filas]);
  const visibles = useMemo(
    () => (filas || []).filter((f) => pasaFiltro(f, filtro)),
    [filas, filtro]
  );

  // ── LOS TRES NÚMEROS DEL PIE ───────────────────────────────────────────
  //
  // Lo que factura el proveedor, lo que vale esa misma mercadería al precio
  // interno, y la diferencia — que es LA GANANCIA DEL DEPÓSITO, el margen con
  // el que le vende a los locales. Antes acá había un solo número, el total de
  // la factura, y saber cuánto se gana en la compra pedía hacer la cuenta a
  // mano renglón por renglón.
  //
  // ESTA SUMA NO ES LA QUE VERIFICA LA LECTURA. Aquélla —`verificarLecturaInterpretada`—
  // suma las líneas para compararlas contra el total impreso del papel, y por
  // eso no puede usarse cuando el papel no trae total: compararía la cuenta
  // contra sí misma. Ésta suma para saber cuánto se paga y cuánto se gana, no
  // se compara contra nada del papel y no habilita ninguna escritura. Las dos
  // están explicadas juntas en `gananciaDelDeposito`.
  const cuenta = useMemo(() => gananciaDelDeposito(filas, { totalDelPapel }), [filas, totalDelPapel]);

  // ── QUÉ SE PIERDE CON ESTE PAPEL, EN UNA LÍNEA ────────────────────────
  //
  // Un comprobante SIN_TOTAL se verificó con la suma de sus renglones, no
  // contra un total impreso, y quien controla tiene que saber cuál de las dos
  // fue. Va en una línea y no en un párrafo, porque es un dato y no una
  // explicación.
  // ── Y ACÁ SE ESCAPABA "MAL_LEIDO" A LA PANTALLA ──────────────────────
  //
  // El último `||` devolvía el ESTADO CRUDO del enum, así que un comprobante
  // que no cerraba mostraba literalmente "MAL_LEIDO" en el celular. El catálogo
  // que lo dice en castellano —`comoSeDice`— existe desde hace tandas y esta
  // pantalla no lo estaba usando: tenía dos casos escritos a mano y el resto
  // caía al enum.
  const avisoDelComprobante =
    // Sin total impreso nunca dice "verificada": la suma de los productos se
    // compara contra sí misma (Mauro #590, 1 de 31 "verificado").
    comprobante?.estado === "SIN_TOTAL"
      ? textoDelPapelSinTotal({
          leidos: filasDelPapel.filter((f) => f.envase !== true).length,
          vistos: comprobante?.lineasEnElPapel ?? null,
          hojaImpresa: comprobante?.hojaImpresa ?? null,
        })
      : comprobante?.estado === "CARGADO"
        ? "Lectura verificada contra el total del papel."
        : comprobante?.estado
          ? comoSeDice(comprobante.estado).titulo
          : "—";

  // ── EL CONTADOR CUENTA LO MISMO QUE MUESTRAN LAS TARJETAS ──────────────
  //
  // Cuenta REVISADAS: las que la persona marcó. Antes contaba las que el
  // cálculo decía que coincidían, mientras las tarjetas se ponían en verde por
  // otra cosa — y la pantalla se contradecía sola, con tarjetas en "Coincide"
  // y el contador diciendo "0 / 15 sin diferencias · 15 para revisar".
  //
  // Un número de arriba que no es el que se ve abajo es peor que no tenerlo:
  // obliga a decidir a cuál de los dos creerle.
  // ── LA MARCA ES DEL RENGLÓN, Y LA VERDAD ESTÁ EN LA BASE ───────────────
  //
  // `revisadas` es el eco optimista de la pantalla —lo que se acaba de tocar y
  // todavía no volvió del servidor—; `f.revisada` es lo que dice la base. El
  // eco manda mientras exista, y cuando la conciliación se recarga los dos
  // dicen lo mismo.
  //
  // La clave es `lineaId` y no `pedidoDetalleId`: dos renglones del papel
  // pueden apuntar a la misma línea del pedido —las 120 y 121 del comprobante 5
  // van las dos al detalle 2565— y con la clave vieja marcar uno marcaba el
  // otro, y el contador de arriba contaba dos.
  // La clave sale de `claveDeFila`: el renglón del papel cuando hay papel, y la
  // línea del pedido cuando llegó sin factura. Es la misma que usa la página
  // para escribir el eco, así que no pueden mirar dos lugares distintos.
  const yaRevisada = (f) => revisadas?.[claveDeFila(f)] ?? f?.revisada === true;
  const resumen = useMemo(
    () => ({
      revisadas: (filas || []).filter(yaRevisada).length,
      pendientes: (filas || []).filter((f) => !yaRevisada(f)).length,
    }),
    [filas, revisadas]
  );

  // ── LO MISMO QUE DIBUJA LA RECEPCIÓN DE UNA TRANSFERENCIA ─────────────
  //
  // Mismas ranuras de `SunmiPantallaDeTrabajo` y en el mismo orden: dónde
  // estoy, filtrar, la lista. El armado —gutter, separación entre bloques,
  // contenedor de la lista y pie— lo pone la pieza, que salió de allá.
  //
  // No hay buscador ni desplegable de categoría: una factura tiene los
  // renglones que tiene y se controla con el papel al lado, así que buscar
  // entre ellos es resolver un problema que no existe. Las ranuras que no se
  // usan van vacías y la pieza no les reserva separación.
  return (
    <SunmiPantallaDeTrabajo
      contexto={
        sinPapel ? (
          // ── SIN PAPEL: LA MISMA TARJETA, SIN LO QUE HABLA DEL PAPEL ────────
          //
          // Queda el nombre del caso, qué se hace, y el contador de revisados,
          // que es el mismo. Los tres importes se van: "Factura" y "Ganancia"
          // comparan contra un papel que no llegó.
          <>
            <div className="flex items-center gap-2 min-w-0">
              <span className="font-semibold sunmi-text-strong truncate">Llegó sin factura</span>
              <SunmiPill color="amber">Sin papel</SunmiPill>
            </div>
            <p className="text-sm2 sunmi-text-muted break-words">
              Contá lo que llegó. El costo es el del pedido.
            </p>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm2 sunmi-text-muted">
                <span className="tabular-nums sunmi-text-strong font-semibold">
                  {resumen.revisadas} / {filas.length}
                </span>{" "}
                revisados
              </span>
              <span
                className={`text-sm2 ${
                  resumen.pendientes > 0 ? "sunmi-text-accent" : "sunmi-text-success"
                }`}
              >
                {resumen.pendientes > 0 ? `${resumen.pendientes} sin revisar` : "Todo revisado"}
              </span>
            </div>
            {/* La vuelta atrás de "Llegó sin factura": lo contado no se toca. */}
            {onTengoLaFactura && (
              <SunmiButton
                color="slate"
                type="button"
                onClick={onTengoLaFactura}
                className="w-full min-h-toque justify-center text-sm3"
              >
                {TEXTO_TENGO_LA_FACTURA}
              </SunmiButton>
            )}
          </>
        ) : (
        <>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold sunmi-text-strong truncate">
              {comprobante?.identidad || `Factura #${comprobante?.id}`}
            </span>
            {/* Gris, no ámbar: sin total ya no es algo que revisar (Mauro #298). */}
            <SunmiPill color="slate">
              {comprobante?.estado === "SIN_TOTAL" ? "Sin total" : "Leída"}
            </SunmiPill>
          </div>

          {/* El estado del papel en criollo, que es lo que hay que saber antes
              de empezar a controlar. */}
          {/* Sin total es para revisar, y con los números: entero y en ámbar
              (Mauro #590). Los demás estados, una línea gris. */}
          <p
            className={
              comprobante?.estado === "SIN_TOTAL"
                ? "text-sm2 sunmi-text-warning break-words"
                : "text-sm2 sunmi-text-muted truncate"
            }
          >
            {avisoDelComprobante}
          </p>
          {/* Un papel sin impuestos de un proveedor que suele traerlos: se
              costea igual con el importe, y se dice (`avisoDeImpuestos`). */}
          {avisoDeImpuestos && <p className="text-sm2 sunmi-text-warning break-words">{avisoDeImpuestos}</p>}

          <div className="flex items-baseline justify-between gap-2">
            <span className="text-sm2 sunmi-text-muted">
              <span className="tabular-nums sunmi-text-strong font-semibold">
                {resumen.revisadas} / {filas.length}
              </span>{" "}
              revisadas
            </span>
            <span
              className={`text-sm2 ${
                resumen.pendientes > 0 ? "sunmi-text-accent" : "sunmi-text-success"
              }`}
            >
              {resumen.pendientes > 0
                ? `${resumen.pendientes} sin revisar`
                : "Todo revisado"}
            </span>
          </div>

          {/* ── LOS TRES NÚMEROS VAN ACÁ ARRIBA, NO EN EL PIE ─────────────
              Vivían en el pie pegajoso, que tapa la última tarjeta de la lista
              mientras se scrollea, y el botón de recibir se les montaba encima.
              Acá están donde ya está el resumen del pedido, no se mueven con el
              scroll de la lista, y el pie queda con una sola cosa adentro. */}
          <div className="border-t sunmi-divider pt-renglon flex flex-col gap-dato">
            {/* ── "FACTURA" ES LO QUE FACTURA EL PAPEL, SIEMPRE ──────────
                Decía $294.249,80 sobre un papel de $348.711,61, y ese número no
                estaba impreso en ninguna parte: era la suma de los renglones
                COMPARABLES —7 de 9— valuados al precio final, con IVA y
                percepción adentro. Quien lee "Factura" busca ese número en el
                papel y no lo encuentra, porque no puede estar. */}
            <RenglonDeImporte
              rotulo="Factura"
              // Sin total impreso, la suma de TODOS los renglones del papel, no
              // la de los que tienen tu precio (Mauro #590: $4.844.300, no
              // $4.113.800).
              valor={cuenta.factura}
            />

            {/* ── Y LA GANANCIA DICE SOBRE CUÁNTOS SE CALCULÓ ────────────
                Un renglón sin producto vinculado no tiene contra qué compararse,
                así que la ganancia siempre es de un subconjunto. Antes eso
                estaba en una línea chica abajo y los tres importes se leían como
                si hablaran del papel entero. Ahora el rótulo lo dice. */}
            <RenglonDeImporte
              rotulo={`Ganancia sobre ${cuenta.enLaCuenta} de ${cuenta.total} productos`}
              valor={cuenta.ganancia}
              porcentaje={cuenta.porcentaje}
              fuerte
            />
            {/* SOBRE QUÉ SE CALCULÓ, CON LA PLATA DE CADA PARTE (Mauro #590):
                la factura de los que entran y lo que facturan los que no. */}
            <span className="text-xs2 sunmi-text-muted break-words tabular-nums">{textoDeLaGanancia(cuenta)}</span>
            <span className="text-xs2 sunmi-text-muted break-words tabular-nums">
              {`A tus precios: ${formatearMoneda(cuenta.interno)}`}
            </span>
          </div>
        </>
        )
      }
      filtros={
        <SunmiFiltroEstado
          opciones={opciones}
          valor={filtro}
          onCambiar={setFiltro}
          ariaLabel={sinPapel ? "Filtrar productos del pedido" : "Filtrar productos de la factura"}
        />
      }
      lista={
        <>
          {visibles.length === 0 && (
            <p className="text-center py-6 sunmi-text-muted text-sm2">
              No hay productos que coincidan con este filtro.
            </p>
          )}
          {visibles.map((f, i) => {
            // ── UN RENGLÓN DIVIDIDO: EL PAPEL ARRIBA, LAS PARTES DEBAJO ──────
            // El original ya no es una fila (no cuenta); lo que dice el papel
            // viaja en cada parte (`renglonOriginal`) y se dibuja una vez,
            // antes de la primera parte que se ve.
            const division = f.divididaDeId;
            const abreDivision =
              division != null && f.renglonOriginal && !visibles.slice(0, i).some((g) => g.divididaDeId === division);
            const partesDeLaDivision = abreDivision ? filas.filter((g) => g.divididaDeId === division) : [];
            // Sin confirmar, la división se modifica o se deshace; confirmada,
            // `correccionDelPapel` es null y no queda nada que hacer.
            const divisionAbierta = sinPedidoPrevio && f.correccionDelPapel != null;
            return (
              <Fragment key={claveDeFila(f)}>
                {abreDivision && (
                  <TarjetaRenglonDividido
                    renglon={f.renglonOriginal}
                    cantidadDePartes={partesDeLaDivision.length}
                    ocupado={ocupado}
                    onModificar={divisionAbierta && onModificarDivision ? () => onModificarDivision(division, partesDeLaDivision) : null}
                    onDeshacer={divisionAbierta && onDeshacerDivision ? () => onDeshacerDivision(division) : null}
                  />
                )}
                <TarjetaLineaFactura
                  sinPedidoPrevio={sinPedidoPrevio}
                  fila={f}
                  revisada={yaRevisada(f)}
                  onCorregir={onCorregir}
                  onCoincide={onCoincide}
                  guardando={ocupadas[claveDeFila(f)] === true}
                  onDividir={onDividir && sePuedeDividir(f, { sinPedidoPrevio }) ? onDividir : null}
                  dividirDestacado={f.surtido === true}
                />
              </Fragment>
            );
          })}
          {envases.some((f) => f.cargo) && (
            <>
              {/* El flete o el servicio logístico: no es producto, y su costo
                  ya está repartido en el de cada producto (`cargos.js`). */}
              <SunmiSeparator label="Cargos repartidos en el costo" />
              {envases.filter((f) => f.cargo).map((f) => (
                <RenglonDeImporte
                  key={claveDeFila(f)}
                  rotulo={`${f.textoCrudo ?? "Cargo"} · ${f.cantidad ?? "—"}`}
                  valor={f.subtotal}
                />
              ))}
            </>
          )}
          {envases.some((f) => f.cargoAparte) && (
            <>
              {/* Un cargo que entra aparte (2026-12-10, el exhibidor de
                  Pritty): suma a la cuenta por su importe y no toca el costo
                  de ningún producto. */}
              <SunmiSeparator label="Cargos aparte, fuera del costo" />
              {envases.filter((f) => f.cargoAparte).map((f) => (
                <RenglonDeImporte
                  key={claveDeFila(f)}
                  rotulo={`${f.textoCrudo ?? "Cargo"} · ${f.cantidad ?? "—"}`}
                  valor={f.subtotal}
                />
              ))}
            </>
          )}
          {envases.some((f) => f.descuento) && (
            <>
              {/* Un descuento del papel: no es producto, y su importe ya bajó
                  el costo de los productos que nombra (`descuentosDelPapel`). */}
              <SunmiSeparator label="Descuentos repartidos en el costo" />
              {envases.filter((f) => f.descuento).map((f) => (
                <RenglonDeImporte
                  key={claveDeFila(f)}
                  rotulo={`${f.textoCrudo ?? "Descuento"} · ${f.cantidad ?? "—"}`}
                  valor={f.subtotal}
                />
              ))}
            </>
          )}
          {envases.some((f) => f.cambio) && (
            <>
              {/* Un cambio de mercadería: neto cero, no suma a la cuenta ni
                  entra al stock, y no se pide nada (`marcarRenglonesDeCambio`). */}
              <SunmiSeparator label="Cambios de mercadería" />
              {envases.filter((f) => f.cambio).map((f) => (
                <RenglonDeImporte
                  key={claveDeFila(f)}
                  rotulo={f.textoCrudo ?? "Cambio"}
                  valor={0}
                  texto="Cambio · no suma"
                />
              ))}
            </>
          )}
          {envases.some((f) => !f.cargo && !f.cargoAparte && !f.descuento && !f.cambio) && (
            <>
              <SunmiSeparator label="Envases" />
              {envases.filter((f) => !f.cargo && !f.cargoAparte && !f.descuento && !f.cambio).map((f) => (
                <RenglonDeImporte
                  key={claveDeFila(f)}
                  rotulo={`${f.textoCrudo ?? "Envase"} · ${f.cantidad ?? "—"}`}
                  valor={f.subtotal}
                />
              ))}
            </>
          )}
        </>
      }
      // ── LA ACCIÓN VA AL FINAL DE LA LISTA, NO PEGADA AL PIE ─────────────
      //
      // Iba en `pieDePantalla`, que la pieza dibuja `sticky bottom-0`: aun con
      // una sola cosa adentro, el botón tapaba la tarjeta que pasaba por
      // debajo —cortaba el costo y el total, y el «Corregir» de la de abajo
      // asomaba por detrás—. Emanuel lo vio en el celular y lo pidió afuera
      // (2026-10-22): después de la última tarjeta, como un elemento más de la
      // página. Va como hijo directo de la sección —el fragmento no agrega
      // caja—, así que la separación es la `space-y-3` de siempre y no queda
      // nada reservado abajo. La pieza no cambia: las otras pantallas que usan
      // `pieDePantalla` lo siguen teniendo pegado.
      despuesDeLista={
        <>
          {despuesDeLista}
          {accionDelPie}
        </>
      }
    />
  );
}
