"use client";

// components/mcp/ConsentimientoMcp.jsx
//
// LA PANTALLA DE CONSENTIMIENTO DEL MCP: "¿dejás que este chat lea tu ERP?", o
// "¿que lo lea y lo cambie?" cuando el pedido trae el alcance de escritura. Lo
// que se muestra es lo que se va a conceder (`escritura`, que decide la ruta).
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

async function preguntar(parametros, decision) {
  try {
    const r = await fetch("/api/oauth/authorize", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...parametros, decision }),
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

  useEffect(() => {
    let vivo = true;
    preguntar(parametros, "consultar").then((r) => {
      if (!vivo) return;
      if (r.ok) setInfo(r);
      else if (r.redirigir) window.location.href = r.redirigir;
      else setError(r.error || "No se pudo leer el pedido.");
    });
    return () => {
      vivo = false;
    };
  }, [parametros]);

  const decidir = async (decision) => {
    setTrabajando(true);
    const r = await preguntar(parametros, decision);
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
            {info.escritura ? (
              <SunmiAviso tono="warning" titulo={`${info.cliente} · Lectura y escritura`}>
                Quiere consultar Y CAMBIAR tu ERP con tus permisos: dar de alta y editar productos, cambiar costos y precios, y
                crear pedidos a proveedor. Cada cambio te lo va a pedir confirmar en el chat y queda en la Bitácora a tu nombre.
              </SunmiAviso>
            ) : (
              <SunmiAviso tono="neutral" titulo={`${info.cliente} · Solo lectura`}>
                Quiere consultar tu ERP con tus permisos, en modo solo lectura: productos, stock, ventas, compras, transferencias y
                finanzas. No puede cambiar nada.
              </SunmiAviso>
            )}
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
