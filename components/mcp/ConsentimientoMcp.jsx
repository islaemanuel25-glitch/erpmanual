"use client";

// components/mcp/ConsentimientoMcp.jsx
//
// LA PANTALLA DE CONSENTIMIENTO DEL MCP: "¿dejás que este chat lea tu ERP?".
//
// ── EL ALCANCE LO ELIGE EL USUARIO (Emanuel, 2026-12-04) ──────────────────
//
// Siempre "Solo consultar", y "Consultar y editar" —ya marcada— para quien tiene
// algún permiso de escritura. La ruta dice qué opciones van y cuál viene
// marcada (`opcionesDeAlcance`), y al autorizar vuelve a decidir qué concede:
// lo que el chat pidió no cambia nada.
//
// MÍNIMA A PROPÓSITO Y SOLO CON PIEZAS DEL KIT: el diseño definitivo se hace en
// Figma después. Ningún color, letra ni medida está escrito acá.
//
// La pantalla no decide nada: le pregunta a `/api/oauth/authorize` (POST) quién
// pide y, al tocar un botón, le manda la decisión con los mismos parámetros. La
// ruta vuelve a validar todo y contesta a dónde ir.

import { useEffect, useState } from "react";
import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiTituloSeccion from "@/components/sunmi/SunmiTituloSeccion";
import SunmiAviso from "@/components/sunmi/SunmiAviso";
import SunmiBotonAncho from "@/components/sunmi/SunmiBotonAncho";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiOpcionElegible from "@/components/sunmi/SunmiOpcionElegible";
import { ELECCION_DE_ALCANCE } from "@/lib/mcp/config";

/** Cómo se nombra cada opción. */
const TEXTO_DE_LA_OPCION = Object.freeze({
  [ELECCION_DE_ALCANCE.CONSULTAR]: {
    titulo: "Solo consultar",
    subtitulo: "Productos, stock, ventas, compras, transferencias y finanzas. No puede cambiar nada.",
  },
  [ELECCION_DE_ALCANCE.EDITAR]: {
    titulo: "Consultar y editar",
    subtitulo:
      "Además da de alta y edita productos, cambia costos y precios, y crea pedidos a proveedor. Cada cambio se confirma en el chat y queda en la Bitácora a tu nombre.",
  },
});

async function preguntar(parametros, decision, alcance) {
  try {
    const r = await fetch("/api/oauth/authorize", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...parametros, decision, ...(alcance ? { alcance } : {}) }),
    });
    return await r.json();
  } catch {
    return { ok: false, error: "Error de conexión." };
  }
}

export default function ConsentimientoMcp({ parametros }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [trabajando, setTrabajando] = useState(false);
  const [elegida, setElegida] = useState(null);

  useEffect(() => {
    let vivo = true;
    preguntar(parametros, "consultar").then((r) => {
      if (!vivo) return;
      if (r.ok) {
        setInfo(r);
        setElegida(r.marcada);
      }
      else if (r.redirigir) window.location.href = r.redirigir;
      else setError(r.error || "No se pudo leer el pedido.");
    });
    return () => {
      vivo = false;
    };
  }, [parametros]);

  const decidir = async (decision) => {
    setTrabajando(true);
    const r = await preguntar(parametros, decision, decision === "autorizar" ? elegida : null);
    if (r.redirigir) {
      window.location.href = r.redirigir;
      return;
    }
    setTrabajando(false);
    setError(r.error || "No se pudo completar la autorización.");
  };

  return (
    <main className="min-h-screen w-full grid place-items-center p-4">
      <SunmiCard className="w-full max-w-sm p-4 space-y-3">
        <SunmiTituloSeccion title="Conectar un chat al ERP" subtitle={info?.usuario ? `Cuenta: ${info.usuario}` : undefined} />
        {error && (
          <SunmiAviso tono="danger" titulo="No se puede conectar">
            {error}
          </SunmiAviso>
        )}
        {!error && !info && <SunmiLoader />}
        {!error && info && (
          <>
            <SunmiAviso tono="neutral" titulo={info.cliente}>
              Quiere conectarse a tu ERP con tus permisos. Elegí qué le dejás hacer.
            </SunmiAviso>
            {(info.opciones ?? []).map((opcion) => (
              <SunmiOpcionElegible
                key={opcion}
                titulo={TEXTO_DE_LA_OPCION[opcion]?.titulo ?? opcion}
                subtitulo={TEXTO_DE_LA_OPCION[opcion]?.subtitulo}
                elegida={elegida === opcion}
                onElegir={() => setElegida(opcion)}
                disabled={trabajando}
              />
            ))}
            <SunmiSeparator />
            <SunmiBotonAncho tipo="primario" disabled={trabajando} onClick={() => decidir("autorizar")}>
              Autorizar
            </SunmiBotonAncho>
            <SunmiBotonAncho tipo="secundario" disabled={trabajando} onClick={() => decidir("rechazar")}>
              Cancelar
            </SunmiBotonAncho>
          </>
        )}
      </SunmiCard>
    </main>
  );
}
