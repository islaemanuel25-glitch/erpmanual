"use client";

import { useState, useEffect, memo } from "react";
import { formatCantidadPresentacion } from "@/lib/pos-ventas/presentacionLinea";

function formatPrecio(n) {
  return Number(n).toLocaleString("es-AR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
}

/**
 * Hook que carga stats del dia y actualiza cada 30s. `null` mientras no
 * contestó la ruta: arrancar en cero mostraba "0 ventas $0" en un día vendido.
 */
export function useStatsDelDia(localId) {
  const [stats, setStats] = useState(null);

  useEffect(() => {
    if (!localId) return;

    const cargar = async () => {
      try {
        const res = await fetch(
          `/api/pos-ventas/stats-dia?localId=${localId}`,
          { credentials: "include" }
        );
        const data = await res.json();
        if (data.ok) setStats(data.stats);
      } catch {
        // silencioso
      }
    };

    cargar();
    const interval = setInterval(cargar, 30000);
    return () => clearInterval(interval);
  }, [localId]);

  return stats;
}

/**
 * Componente compacto inline para mostrar stats en el header.
 */
function StatsDelDia({ localId }) {
  const stats = useStatsDelDia(localId);
  if (!stats) return null;

  return (
    <div className="flex items-center gap-3 text-[11px]">
      <span className="pos-text-muted">
        <span className="pos-text-link font-semibold">{stats.ventas}</span> ventas
      </span>
      <span className="pos-text-muted">
        $<span className="pos-text-accent font-semibold">{formatPrecio(stats.total)}</span>
      </span>
      <span className="pos-text-muted hidden sm:inline">
        <span className="pos-text-success font-semibold">{formatCantidadPresentacion(stats.items)}</span> items
      </span>
    </div>
  );
}

export default memo(StatsDelDia);
