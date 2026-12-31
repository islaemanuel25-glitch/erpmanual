"use client";

// components/clientes/TipoDeMovimientoCC.jsx
//
// QUÉ ES UN RENGLÓN DE LA CUENTA CORRIENTE, y si es un cobro, con qué se pagó y
// si entró a la caja. Lo usan la lista de clientes y la ficha. Un cobro de antes
// de guardar el medio dice solo "Pago", como siempre: no se adivina.

import SunmiPar from "@/components/sunmi/SunmiPar";
import { textoDelCobro } from "@/lib/clientes/cobroDeFiado";

const TIPO = { VENTA: "Venta", PAGO: "Pago", AJUSTE: "Ajuste" };

export default function TipoDeMovimientoCC({ mov }) {
  return <SunmiPar arriba={TIPO[mov.tipo] || mov.tipo} abajo={textoDelCobro(mov)} />;
}
