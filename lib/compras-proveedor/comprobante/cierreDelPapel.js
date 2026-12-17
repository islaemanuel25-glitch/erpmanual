// lib/compras-proveedor/comprobante/cierreDelPapel.js
//
// ¿EL PAPEL CIERRA CONTRA SU TOTAL IMPRESO? Del estado que dejó la
// verificación del papel (la puerta). Vivía en la herramienta
// consultar_recepcion_preparada; se mudó acá (2026-12-17) para que la lea
// también el detector de anomalías de compras sin arrastrar las rutas del MCP.
// Una sola definición: la herramienta la reexporta.
//
// SIN_TOTAL no es un error de lectura: el papel no trae total y no hay contra
// qué verificar (cierra: null).

export function cierreDelPapel(estado) {
  if (estado === "CIERRA") return { cierra: true, motivo: null };
  if (estado === "DIFIERE") return { cierra: false, motivo: "La suma de los renglones no da el total impreso del papel." };
  if (estado === "MAL_LEIDO") return { cierra: false, motivo: "La lectura no cerró: el ERP recibe la mercadería sin tocar ningún costo." };
  if (estado === "SIN_TOTAL") return { cierra: null, motivo: "El papel no trae total impreso: no hay contra qué verificar la suma." };
  if (estado === "PENDIENTE_LECTURA") return { cierra: null, motivo: "El papel todavía no se leyó." };
  return { cierra: null, motivo: `El papel está en estado ${estado ?? "desconocido"}: todavía no se verificó contra su total.` };
}
