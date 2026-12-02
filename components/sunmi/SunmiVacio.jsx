"use client";

// EL ESTADO VACÍO DE UNA LISTA: nada que mostrar, dicho sin que parezca un
// error. Un renglón en negrita, si hay una línea de detalle debajo, y si hay
// una acción.
//
// ── DE DÓNDE SALIÓ (2026-12-02) ───────────────────────────────────────────
//
// Era `Vacio`, de `components/proveedores/listas/PiezasListas.jsx`, usado por
// la lista de Listas de proveedor (docs/roadmap/kit-celular-relevamiento.md).
// Se sacó TAL CUAL —mismo marcado, mismas props— y esa pantalla lo importa de
// acá. El HTML quedó idéntico, comparado antes y después.
//
// ── QUÉ NEGOCIA ───────────────────────────────────────────────────────────
//
// La tarjeta es `SunmiCard`, que ya negocia superficie, sombra y padding. Lo
// que pone esta pieza encima —`p-6`, `text-center`, `space-y-2`— cede eje por
// eje ante lo que declare la pantalla: un padding, una alineación de texto o un
// espacio vertical entre hijos. Sin `className` la cadena es carácter por
// carácter la de antes.

import SunmiCard from "@/components/sunmi/SunmiCard";
import { paddingQueSobrevive, declaraAlineacion } from "@/lib/sunmi/claseNegociada";

const CLASE_PROPIA = "p-6 text-center space-y-2";

function claseDelVacio(className) {
  if (!className) return CLASE_PROPIA;
  const padding = paddingQueSobrevive("p-6", className);
  const alineacion = declaraAlineacion(className) ? "" : "text-center";
  const espacio = /(^|\s)!?-?space-y-/.test(className) ? "" : "space-y-2";
  return [padding, alineacion, espacio, className].filter(Boolean).join(" ");
}

/**
 * @param {{ titulo: React.ReactNode, detalle?: React.ReactNode, accion?: React.ReactNode, className?: string }} props
 */
export default function SunmiVacio({ titulo, detalle, accion = null, className = "" }) {
  return (
    <SunmiCard className={claseDelVacio(className)}>
      <p className="text-sm font-semibold sunmi-text-strong">{titulo}</p>
      {detalle && <p className="text-sm2 sunmi-text-muted">{detalle}</p>}
      {accion}
    </SunmiCard>
  );
}
