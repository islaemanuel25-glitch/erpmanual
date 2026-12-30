"use client";

// UN PEDIDO YA RECIBIDO, EN CASTELLANO Y PARA LEER.
//
// ── QUÉ REEMPLAZA, Y POR QUÉ ES UNA PANTALLA APARTE ───────────────────────
//
// La pantalla de un pedido cerrado mostraba la misma maquinaria que la
// recepción: un contador de "4 / 15 revisadas · 11 sin revisar", cuatro filtros
// —Todas, Revisar, Coinciden, Sin vincular—, la tabla de comprobantes con su
// cuadradito de seleccionar, un bloque "Detalle (24 items)" vacío, y cuatro
// fechas de flujo. Todo eso es trabajo pendiente y vocabulario de sistema sobre
// algo que ya se cerró.
//
// Se hizo un componente propio en vez de esconder bloques uno por uno: mientras
// las dos pantallas compartan el árbol, cada cosa que se agregue a la recepción
// aparece también acá y hay que acordarse de taparla. Acá no hay nada que
// tapar porque no hay nada.
//
// ── EL IDIOMA ─────────────────────────────────────────────────────────────
//
// Nada de "línea", "item", "renglón", "al precio del ERP" ni "SIN_TOTAL". Se
// dice PRODUCTOS —también donde antes decía renglones del papel—, bultos, "te
// facturó", "a tus precios vale", "ganás". El que mira esta pantalla acaba de
// recibir mercadería, no de depurar un sistema.
//
// Y cuando la palabra lleva un número al lado, el número se cuenta con esa
// palabra: "15 productos" se cuenta por producto y no por renglón impreso, o la
// frase es falsa el día que un producto venga en dos renglones.
//
// ── LAS MEDIDAS SON LAS QUE YA USA ESTA PANTALLA ──────────────────────────
//
// `SunmiCard` con su `p-3`, los tokens de espacio `renglon` y `dato`, la escala
// de letra del proyecto y `SunmiSeparator` para los separadores finos. No se
// eligió ningún número acá.
//
// ── Y ESTA PANTALLA NO DECIDE SI HAY PAPEL ────────────────────────────────
//
// Lo pregunta. El criterio vive en `lib/compras-proveedor/papelDelPedido`, con
// su candado, porque esta pantalla ya afirmó una vez "se cerró sin ningún
// papel" sobre un pedido con comprobante leído: lo dedujo de que su lista de
// filas viniera vacía, sin saber que venía vacía porque nadie la había pedido.
// Son cuatro estados y no un booleano, a propósito — "todavía no sé" y "no se
// pudo saber" no se pueden dibujar como "no hay".

//
// ── ANULAR LA RECEPCIÓN (2026-12-07) ──────────────────────────────────────
//
// Debajo de la tarjeta de la recepción, "Anular recepción" con los dos
// permisos, confirmada y no anulada (`ofreceAnularRecepcion`). Abre la hoja de
// anular de Finanzas tal cual (`HojaDeAnular`): la vista previa y la anulación
// son la ruta de la recepción, y lo que la hoja dice lo redactó el servidor.
// Anulada, la recepción sigue a la vista con "Anulada" en el tono de peligro y
// quién, cuándo y por qué; sin botones. Lo que dependía del papel no se
// dibuja: sus facturas quedaron anuladas con la recepción.

import { useState } from "react";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import HojaDeAnular from "@/components/finanzas/pagos/HojaDeAnular";
import { LineaDeAnulacion } from "@/components/finanzas/pagos/DetalleCuentaPorPagar";
import { COLOR_ANULADO, colorDelEstado } from "@/components/finanzas/pagos/TarjetaCuentaPorPagar";
import { ofreceAnularRecepcion } from "@/lib/compras-proveedor/anularRecepcion";
import SunmiPill from "@/components/sunmi/SunmiPill";
import { PagoParcial } from "@/components/compras-proveedor/ListadoPedidosProveedor";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import { diaMesAR, horaAR } from "@/lib/fechas/formatearFechaHora";
import { formatearMoneda } from "@/lib/moneda";
import { textoDeLaCorreccionManual } from "@/lib/compras-proveedor/comprobante/correccionManual";
import { gananciaDelDeposito } from "@/lib/compras-proveedor/gananciaDelDeposito";
import {
  cuantosProductos,
  loQueEntro,
  textoDeCantidad,
  textoDelPrecioPorUnidad,
} from "@/lib/compras-proveedor/loQueEntro";
import { PAPEL, papelDelPedido } from "@/lib/compras-proveedor/papelDelPedido";

/** Un renglón de producto: nombre arriba, cuenta abajo, total a la derecha. */
function RenglonDeProducto({ r }) {
  return (
    <div className="flex items-start justify-between gap-renglon">
      <span className="min-w-0 flex flex-col">
        <span className="text-sm3 sunmi-text-strong break-words">{r.producto}</span>
        <span className="text-sm2 sunmi-text-muted tabular-nums">
          {textoDeCantidad(r)}
          {r.costo != null ? ` · ${formatearMoneda(r.costo)} ${textoDelPrecioPorUnidad(r)}` : ""}
        </span>
      </span>
      <span className="shrink-0 whitespace-nowrap tabular-nums text-sm2 font-semibold sunmi-text-strong">
        {r.total == null ? "—" : formatearMoneda(r.total)}
      </span>
    </div>
  );
}

/** Los tres números de plata, con el rótulo en castellano. */
function RenglonDePlata({ rotulo, valor, fuerte = false, porcentaje = null }) {
  return (
    <div className="flex items-baseline justify-between gap-renglon">
      <span className={fuerte ? "text-sm3 sunmi-text-strong" : "text-sm2 sunmi-text-muted"}>
        {rotulo}
      </span>
      <span
        className={`shrink-0 whitespace-nowrap tabular-nums ${
          fuerte ? "text-xl2 font-semibold sunmi-text-accent" : "text-sm2 sunmi-text-strong"
        }`}
      >
        {formatearMoneda(valor)}
        {porcentaje != null
          ? ` (${porcentaje < 0 ? "−" : ""}${Math.abs(porcentaje).toFixed(1).replace(".", ",")} %)`
          : ""}
      </span>
    </div>
  );
}

export default function PedidoRecibido({
  pedido,
  /** El total IMPRESO del papel. Es lo que muestra el rótulo "Te facturó". */
  totalDelPapel = null,
  comprobante = null,
  filas = [],
  sinComprobante = [],
  conciliacion = null,
  falloElPapel = false,
  // El pedido nació de esta factura: todo lo que entró salió del papel, así que
  // el bloque de "los que no venían en el papel" no tiene de qué hablar.
  sinPedidoPrevio = false,
  // La deuda con el proveedor que nació al cerrar, con total, pagado, saldo y
  // estado ya resueltos por `serializarCuenta`. Null en las compras cerradas
  // antes de que el cierre la creara: ahí el bloque no se dibuja.
  cuentaPorPagar = null,
  // Se recibió confirmando deuda y la cuenta todavía tiene saldo
  // (`esPagoParcial`, resuelto por el servidor).
  pagoParcial = false,
  // Navegar lo decide la página, que tiene el router: esta pantalla se dibuja
  // también en los candados, donde no hay ninguno montado.
  onVerEnFinanzas = null,
  // Los permisos de quien mira: el botón de anular pide los dos de la ruta.
  permisos = [],
  // La recepción anulada, `{ en, porNombre, motivo }` del servidor, o null.
  anulacion = null,
  // Después de anular: la página relee el pedido.
  onAnulado = null,
}) {
  const [anulando, setAnulando] = useState(false);
  const anulada = Boolean(anulacion);
  const ofreceAnular = !anulada && ofreceAnularRecepcion({ permisos, pedido });
  const proveedor = pedido?.proveedor?.nombre || "el proveedor";
  // Las correcciones a mano del papel vienen con la conciliación.
  const correccionesManuales = Array.isArray(conciliacion?.correccionesManuales)
    ? conciliacion.correccionesManuales
    : [];

  // ── SI HAY PAPEL NO LO DECIDE ESTA PANTALLA ───────────────────────────
  //
  // Lo contesta `papelDelPedido` mirando la MISMA respuesta que trae las filas,
  // que es la que el servidor usa para resolverlo. Acá se miraba `filas.length`,
  // y una lista vacía puede ser tres cosas distintas: que no haya comprobantes,
  // que los haya y no estén leídos, o —el defecto— que la pantalla nunca haya
  // preguntado. Las tres se veían como "se cerró sin ningún papel", que sobre el
  // pedido 232 era falso y hablaba de mercadería.
  const estadoDelPapel = papelDelPedido({ conciliacion, fallo: falloElPapel });
  const hayPapel = estadoDelPapel === PAPEL.CON_PAPEL;
  const cuenta = gananciaDelDeposito(filas, { totalDelPapel });

  // Las líneas que ningún comprobante trajo salen SIEMPRE de la conciliación:
  // cuando el pedido no tiene papel, o lo tiene sin leer, ahí vienen todas las
  // del pedido, que es exactamente lo que hay que mostrar. La lista que esta
  // pantalla armaba por su cuenta con `pedido.detalles` se fue: era una segunda
  // fuente para el mismo dato, y solo la alcanzaba la rama equivocada.
  // ── CON PAPEL, DE LOS QUE NO VENÍAN EN ÉL SE MUESTRAN LOS QUE ENTRARON ──
  //
  // Desde el 2026-10-26 (Mauro) se elige por producto "Llegó sin papel" o "No
  // llegó", y el cierre deja `llegoSinPapel` en true SOLO en los que entraron
  // así: es lo que la segunda revisión tiene que ver. Los que no llegaron
  // entraron en cero y no son "esto entró". Un pedido cerrado antes no tiene la
  // columna, y ahí el cierre viejo los metía con lo pedido: se muestran los que
  // tienen algo recibido, como antes.
  const entraronSinPapel = (Array.isArray(sinComprobante) ? sinComprobante : []).filter(
    (d) => d?.llegoSinPapel === true || (d?.llegoSinPapel == null && Number(d?.cantidadRecibida) > 0)
  );
  const { delPapel, sinPapel } = loQueEntro({ filas, sinComprobante: hayPapel ? entraronSinPapel : sinComprobante });
  const productosDelPapel = cuantosProductos(filas);

  return (
    <section className="space-y-3">
      {/* ── 1 · QUÉ ES Y CUÁNDO LLEGÓ ──────────────────────────────────────
          Dos renglones. Las cuatro fechas de flujo —creado, confirmado,
          enviado, anulado— se fueron: después de recibir, la única que alguien
          busca es cuándo llegó. */}
      <SunmiCard className="p-3 space-y-1">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold sunmi-text-strong truncate">Pedido #{pedido?.id}</span>
          {anulada ? <SunmiPill color={COLOR_ANULADO}>Anulada</SunmiPill> : <SunmiPill color="green">Recibido</SunmiPill>}
          {pagoParcial && <PagoParcial />}
        </div>
        <p className="text-sm2 sunmi-text-muted truncate">
          {proveedor} · llegó el {diaMesAR(pedido?.fechaRecibido)} a las{" "}
          {horaAR(pedido?.fechaRecibido)}
        </p>
        {anulada && <LineaDeAnulacion anulacion={anulacion} palabra="Anulada" />}
      </SunmiCard>

      {ofreceAnular && (
        <SunmiBotonAncho tipo="peligro" onClick={() => setAnulando(true)}>
          Anular recepción
        </SunmiBotonAncho>
      )}

      {anulando && (
        <HojaDeAnular
          titulo="Anular recepción"
          url={`/api/compras-proveedor/recepcion/anular/${pedido?.id}`}
          onCerrar={() => setAnulando(false)}
          onAnulado={(j) => {
            setAnulando(false);
            onAnulado?.(j);
          }}
        />
      )}

      {/* ── RECIBIDA SIN CERRAR, Y LO QUE SE CORRIGIÓ A MANO ──────────────
          Para la segunda revisión (Secco #256): se recibió con un papel que
          no cerraba —entró el stock y ningún costo se tocó— o alguien puso a
          mano lo que dice un renglón. Las dos cosas las tiene que ver quien
          revisa, dichas como el resto de los textos de esta pantalla. */}
      {!anulada && (pedido?.recibidoSinCerrar || correccionesManuales.length > 0) && (
        <SunmiCard className="p-3 space-y-1">
          {pedido?.recibidoSinCerrar && (
            <p className="text-sm2 sunmi-text-muted break-words">{pedido.motivoSinCerrar}</p>
          )}
          {correccionesManuales.map((c) => (
            <p key={c.id} className="text-sm2 sunmi-text-muted break-words">
              {`Corregido a mano: ${textoDeLaCorreccionManual(c)}`}
            </p>
          ))}
        </SunmiCard>
      )}

      {/* ── EL PAGO AL PROVEEDOR ──────────────────────────────────────────
          Cuatro datos y un acceso: cuánto facturó, cuánto se pagó, cuánto
          falta y cómo quedó. El historial de pagos vive en Finanzas y no se
          copia acá: una segunda lista de pagos sería una segunda fuente. */}
      {cuentaPorPagar && (
        <SunmiCard className="p-3 space-y-dato">
          <div className="flex items-center justify-between gap-renglon">
            <span className="text-sm3 sunmi-text-strong">Pago al proveedor</span>
            {/* Anulada con la recepción, en el tono de peligro: en saldo cero queda "Pagada" y se pintaba de verde. */}
            <SunmiPill color={colorDelEstado(cuentaPorPagar)}>
              {cuentaPorPagar.rotuloEstado}
            </SunmiPill>
          </div>
          <RenglonDePlata rotulo="Total factura" valor={cuentaPorPagar.total} />
          <RenglonDePlata rotulo="Pagado" valor={cuentaPorPagar.pagado} />
          <SunmiSeparator />
          <RenglonDePlata rotulo="Saldo" valor={cuentaPorPagar.saldo} fuerte />
          {onVerEnFinanzas && (
            <SunmiLinkButton onClick={() => onVerEnFinanzas(cuentaPorPagar.id)}>
              Ver en Finanzas
            </SunmiLinkButton>
          )}
        </SunmiCard>
      )}

      {/* ── MIENTRAS NO SE SABE, NO SE AFIRMA ────────────────────────────
          Cada estado dice lo suyo. Lo que no puede pasar —y es de donde salió
          este bloque— es que "todavía no pregunté" se dibuje con el mismo
          cartel que "no hay papel". */}
      {/* Anulada, lo que sigue no se dibuja: habla del papel y de lo que
          entró, y las facturas se anularon con la recepción. */}
      {!anulada && (
      <>
      {estadoDelPapel === PAPEL.CARGANDO && <SunmiLoader />}

      {estadoDelPapel === PAPEL.NO_SE_PUDO && (
        <SunmiCard className="p-3">
          <p className="text-sm2 sunmi-text-muted break-words">
            No se pudo leer el papel de este pedido. Volvé a entrar en un rato: lo que entró está
            guardado, lo que falta es mostrarlo.
          </p>
        </SunmiCard>
      )}

      {estadoDelPapel === PAPEL.SIN_LEER && (
        <SunmiCard className="p-3">
          <p className="text-sm2 sunmi-text-muted break-words">
            El papel de {proveedor} está subido pero todavía no se leyó, así que no hay con qué
            comparar lo que costó: abajo está lo que entró, a tus precios.
          </p>
        </SunmiCard>
      )}

      {estadoDelPapel === PAPEL.SIN_PAPEL && (
        <SunmiCard className="p-3">
          <p className="text-sm2 sunmi-text-muted break-words">
            Este pedido se cerró sin ningún papel del proveedor, así que no hay con qué comparar
            lo que costó: abajo está lo que entró, a tus precios.
          </p>
        </SunmiCard>
      )}

      {/* ── 2 · LA PLATA, ARRIBA Y EN CASTELLANO ───────────────────────────
          "Te facturó" y "a tus precios vale" en vez de factura y precio del
          ERP; la ganancia en grande porque es la respuesta, y debajo, en
          chico, qué significa. */}
      {hayPapel && (
      <SunmiCard className="p-3 space-y-dato">
        {/* ── "TE FACTURÓ" ES LO QUE FACTURA EL PAPEL ─────────────────────
            El mismo defecto que se arregló en la recepción con `b02d7ae7`, del
            otro lado de la pantalla: `cuenta.facturado` es la suma de los
            renglones COMPARABLES valuados a su precio final, y eso no es lo que
            factura el proveedor. Medido sobre el pedido 245: decía $499.581,75
            contra los $511.968,28 impresos, y la diferencia eran exactamente
            los $12.386,53 de la percepción de IVA.

            Sale del comprobante y no de sumar renglones: sumar solo puede dar
            el total de los que se pudieron comparar. Sin total impreso —el
            papel de Mauro— cae a esa suma, que es lo único que hay. */}
        <RenglonDePlata
          rotulo={`Te facturó ${proveedor}`}
          valor={totalDelPapel != null || cuenta.esLaResta ? cuenta.factura : cuenta.facturado}
        />
        <RenglonDePlata rotulo="A tus precios vale" valor={cuenta.interno} />
        <SunmiSeparator />
        <RenglonDePlata rotulo="Ganás" valor={cuenta.ganancia} fuerte />
        <p className="text-sm2 sunmi-text-muted break-words">
          Es lo que gana el depósito con esta compra
          {cuenta.porcentaje != null
            ? `: ${Math.abs(cuenta.porcentaje).toFixed(1).replace(".", ",")} %`
            : ""}
          .
        </p>
      </SunmiCard>
      )}

      {/* ── 3 · UNA SOLA TARJETA DEL PAPEL ─────────────────────────────────
          Antes había dos contando lo mismo: la tabla de comprobantes, con su
          cuadradito de seleccionar y sus columnas de sistema, y la tarjeta de
          la conciliación que decía "Sin número todavía · Sin total". Queda
          una, y dice en criollo lo único que hay que saber del papel. */}
      {comprobante && (
        <SunmiCard className="p-3 space-y-dato">
          <span className="text-sm3 sunmi-text-strong break-words">
            {/* EL NÚMERO CUENTA PRODUCTOS, NO RENGLONES. Acá decía
                `filas.length`, que es cuántas veces aparece algo impreso en el
                papel: con un producto repartido en dos renglones, "15
                productos" sobre 14 distintos sería falso. El criterio está en
                `cuantosProductos` y es el mismo en toda la pantalla. */}
            El papel de {proveedor} · {productosDelPapel}{" "}
            {productosDelPapel === 1 ? "producto" : "productos"}
          </span>
          <p className="text-sm2 sunmi-text-muted break-words">
            {comprobante.estado === "SIN_TOTAL"
              ? "No traía total impreso, así que el total lo sumó el sistema."
              : "El total del papel coincidió con la suma de sus productos."}
          </p>
        </SunmiCard>
      )}

      {/* ── 4 · ENTRÓ ESTO ─────────────────────────────────────────────────
          Un renglón por producto en UNA tarjeta con separadores finos. Antes
          era una tarjeta grande por renglón del papel, con sus botones: eso es
          para operar, y acá no hay nada que operar. */}
      {delPapel.length > 0 && (
        <div className="space-y-1">
          <span className="block text-sm3 font-medium sunmi-text-strong">Entró esto</span>
          <SunmiCard className="p-3 space-y-renglon">
            {delPapel.map((r, i) => (
              <div key={r.pedidoDetalleId ?? i} className="space-y-renglon">
                {i > 0 && <SunmiSeparator />}
                <RenglonDeProducto r={r} />
              </div>
            ))}
          </SunmiCard>
        </div>
      )}

      {/* ── 5 · LOS QUE NO VENÍAN EN EL PAPEL ──────────────────────────────
          Entraron con la cantidad pedida porque el cierre viejo completaba lo
          que nadie declaraba. Se dice con todas las letras: es el único lugar
          donde alguien puede notar que algo no llegó.

          Y EL TÍTULO DEPENDE DE SI HAY PAPEL. Sin papel, estas líneas no son
          "las que el papel no trajo": son todo lo que entró, y llamarlas por la
          ausencia de algo que no existe es la misma clase de frase falsa que
          trajo esta corrección. */}
      {sinPapel.length > 0 && !sinPedidoPrevio && (
        <div className="space-y-1">
          <span className="block text-sm3 font-medium sunmi-text-strong">
            {!hayPapel
              ? "Entró esto"
              : sinPapel.length === 1
                ? "Este entró sin papel"
                : `Estos ${sinPapel.length} entraron sin papel`}
          </span>
          <SunmiCard className="p-3 space-y-renglon">
            {hayPapel && (
              <p className="text-sm2 sunmi-text-muted break-words">
                No estaban en ninguna boleta y se recibieron igual, al costo que ya tenía el ERP.
              </p>
            )}
            {sinPapel.map((r, i) => (
              <div key={r.pedidoDetalleId ?? i} className="space-y-renglon">
                {/* El separador va entre renglones. Con la frase de arriba
                    presente también va antes del primero, porque ahí separa del
                    texto; sin ella, un separador arriba de todo es una línea
                    suelta contra el borde de la tarjeta. */}
                {(hayPapel || i > 0) && <SunmiSeparator />}
                <RenglonDeProducto r={r} />
              </div>
            ))}
          </SunmiCard>
        </div>
      )}
      </>
      )}
    </section>
  );
}
