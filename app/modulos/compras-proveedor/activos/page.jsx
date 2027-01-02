import { redirect } from "next/navigation";

// Compatibilidad: "Pedidos activos" se reemplazó por "Pedidos pendientes".
export default function ActivosRedirect() {
  redirect("/modulos/compras-proveedor/pendientes");
}
