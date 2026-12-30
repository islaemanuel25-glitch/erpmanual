"use client";

// EL RENGLÓN DE LA FACTURA QUE SE DIVIDIÓ, Y SUS PARTES.
//
// Recepción #915 Colombres: el papel dice 84 "Skyy saborizados" a $8.600 y
// llegaron tres variedades. Dividido el renglón, la recepción sigue mostrando
// lo que dice el papel —esta tarjeta— y debajo una tarjeta por variedad, que es
// la misma `TarjetaLineaFactura` de siempre.
//
// Ningún número sale de una cuenta de la pantalla: la descripción, las
// unidades, el precio por unidad y el subtotal son los del renglón tal como lo
// guardó el motor (`renglonOriginal` de las partes, o `renglonDelPapel` de la
// vista previa). Ver `lib/compras-proveedor/recepcion/dividirRenglon.js`.

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiInsignia from "@/components/sunmi/SunmiInsignia";
import { formatearMoneda } from "@/lib/moneda";
import { ROTULO_IMPORTE_SIN_IMPUESTOS, textoConImpuestos } from "@/lib/compras-proveedor/importeConImpuestos";

export const ROTULO_RENGLON_DE_LA_FACTURA = "Renglón de la factura";
export const TEXTO_MODIFICAR = "Modificar";
export const TEXTO_DESHACER = "Deshacer";

/** "Dividido en 3 productos". */
export const textoDividido = (n) => `Dividido en ${n} ${n === 1 ? "producto" : "productos"}`;

const unidades = (n) => Number(n).toLocaleString("es-AR", { maximumFractionDigits: 3 });

/** "4 unidades × $23.704,61", o null si no se sabe cuántas son. */
export const detalleDelRenglon = (renglon) =>
  renglon?.cantidadEnUnidades == null
    ? null
    : `${unidades(renglon.cantidadEnUnidades)} unidades${
        renglon.precioPorUnidad != null ? ` × ${formatearMoneda(renglon.precioPorUnidad)}` : ""
      }`;

/**
 * El renglón del papel, como lo trae el motor: rótulo, descripción,
 * "84 unidades × $ 8.600" y el subtotal a la derecha. Lo usan la hoja
 * "Dividir renglón" y la recepción con el renglón dividido.
 *
 * `children` va debajo: en la recepción, lo que se puede hacer con la división.
 */
export function RenglonDeLaFactura({ renglon, children = null }) {
  if (!renglon) return null;
  const conImpuestos = textoConImpuestos(renglon.subtotal, renglon.costoFinal);
  return (
    <SunmiCard className="p-4 space-y-3 sunmi-surface-soft sunmi-border" data-renglon-de-la-factura={renglon.lineaId}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs2 font-semibold uppercase sunmi-text-muted">{ROTULO_RENGLON_DE_LA_FACTURA}</p>
          <p className="text-md2 font-semibold sunmi-text-strong break-words">{renglon.descripcion || "—"}</p>
          {renglon.cantidadEnUnidades != null && (
            <p className="text-sm2 sunmi-text-muted tabular-nums">
              {unidades(renglon.cantidadEnUnidades)} unidades
              {renglon.precioPorUnidad != null ? ` × ${formatearMoneda(renglon.precioPorUnidad)}` : ""}
            </p>
          )}
        </div>
        {renglon.subtotal != null && (
          <span className="shrink-0 whitespace-nowrap tabular-nums text-right">
            {conImpuestos && <span className="block text-sm2 sunmi-text-muted">{ROTULO_IMPORTE_SIN_IMPUESTOS}</span>}
            <span className="block text-lg2 font-semibold sunmi-text-strong">{formatearMoneda(renglon.subtotal)}</span>
            {conImpuestos && <span className="block text-sm2 sunmi-text-muted">{conImpuestos}</span>}
          </span>
        )}
      </div>
      {children}
    </SunmiCard>
  );
}

/**
 * El renglón dividido en la recepción: "Dividido en N productos", y con la
 * recepción sin confirmar, "Modificar" (vuelve a abrir la hoja con las partes)
 * y "Deshacer". Confirmada, ninguna de las dos: `onModificar` y `onDeshacer`
 * llegan en null.
 */
export default function TarjetaRenglonDividido({ renglon, cantidadDePartes, onModificar = null, onDeshacer = null, ocupado = false }) {
  return (
    <RenglonDeLaFactura renglon={renglon}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <SunmiInsignia tono="success">{textoDividido(cantidadDePartes)}</SunmiInsignia>
        {(onModificar || onDeshacer) && (
          <span className="flex items-center gap-2">
            {onModificar && (
              <SunmiButton color="slate" type="button" disabled={ocupado} onClick={onModificar}>
                {TEXTO_MODIFICAR}
              </SunmiButton>
            )}
            {onDeshacer && (
              <SunmiButton color="slate" type="button" disabled={ocupado} onClick={onDeshacer}>
                {TEXTO_DESHACER}
              </SunmiButton>
            )}
          </span>
        )}
      </div>
    </RenglonDeLaFactura>
  );
}
