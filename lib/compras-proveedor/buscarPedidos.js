// BUSCAR UN PEDIDO EN UNA BANDEJA: LA MISMA CUENTA PARA RECIBIR Y PENDIENTES.
//
// Cada pantalla tenía la suya y la de Pendientes no sacaba el `#`: la lista
// escribe "#1338" y buscarlo así no encontraba nada (2027-01-02).
//
// Módulo puro: sin React y sin Prisma.

export const PLACEHOLDER_BUSCADOR = "Buscar pedido por número o proveedor";

/** Los pedidos cuyo número, con o sin `#`, o cuyo proveedor tiene ese texto. */
export function pedidosQueCoinciden(pedidos, busqueda) {
  const texto = String(busqueda ?? "").trim().toLowerCase();
  if (!texto) return pedidos;
  const numero = texto.replace(/^#\s*/, "");
  return pedidos.filter(
    (p) => String(p.id).includes(numero) || String(p.proveedorNombre || "").toLowerCase().includes(texto)
  );
}
