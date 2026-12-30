"use client";

// components/clientes/FormularioCobroFiado.jsx
//
// "REGISTRAR PAGO" DE LA CUENTA CORRIENTE DE UN CLIENTE. El único: lo usan la
// lista de clientes y la ficha. Eran dos, escritos aparte.
//
// Pide con qué pagó y, si fue en efectivo, a qué caja entra, con los mismos
// campos de los pagos (`CamposDeOrigenDelPago`). El servidor vuelve a exigir
// las dos cosas.

import { useRef, useState } from "react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiInput from "@/components/sunmi/SunmiInput";
import CamposDeOrigenDelPago, { Campo } from "@/components/finanzas/pagos/CamposDeOrigenDelPago";
import { MEDIOS_DE_COBRO_DE_FIADO } from "@/lib/clientes/cobroDeFiado";
import { medioTocaLaCaja, nuevaClaveDePago } from "@/lib/finanzas/pagosProveedores";

export default function FormularioCobroFiado({
  clienteId,
  /** El local que cobra: `{ id, nombre }`. */
  local,
  onRegistrado,
  onCancelar,
  onError,
}) {
  const [monto, setMonto] = useState("");
  // Arranca sin elegir: un cobro que quedó en efectivo por descuido mete en la
  // caja plata que no entró.
  const [medio, setMedio] = useState("");
  const [turnoId, setTurnoId] = useState("");
  const [nota, setNota] = useState("");
  const [guardando, setGuardando] = useState(false);

  // Una clave por formulario abierto: el reintento del mismo envío cae en el
  // mismo pago (AUD-23), y abrirlo otra vez es otro pago.
  const claveRef = useRef(null);
  if (claveRef.current === null) claveRef.current = nuevaClaveDePago(`cc-${clienteId}`);

  const efectivo = medioTocaLaCaja(medio);
  const faltaAlgo = !(Number(monto) > 0) || !medio || (efectivo && !turnoId);

  const registrar = async () => {
    setGuardando(true);
    onError?.("");
    try {
      const res = await fetch(`/api/clientes/${clienteId}/cuenta-corriente/pagos?localId=${local.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          monto: Number(monto),
          medio,
          turnoId: efectivo ? turnoId : null,
          nota: nota || null,
          idempotencyKey: claveRef.current,
        }),
      });
      const data = await res.json();
      if (data.ok) onRegistrado?.();
      else onError?.(data.error || "Error registrando pago");
    } catch (error) {
      console.error("Error registrando pago:", error);
      onError?.("Error de conexión");
    } finally {
      setGuardando(false);
    }
  };

  return (
    <div className="p-3 sunmi-surface rounded-lg border sunmi-border space-y-2 shrink-0" data-cobro-fiado>
      <Campo rotulo="Monto">
        <SunmiInput
          type="number"
          value={monto}
          onChange={(e) => setMonto(e.target.value)}
          placeholder="0.00"
          step="0.01"
          autoFocus
          aria-label="Monto del pago"
        />
      </Campo>
      <CamposDeOrigenDelPago
        entra
        medios={MEDIOS_DE_COBRO_DE_FIADO}
        origen={local}
        medio={medio}
        onMedio={setMedio}
        turnoId={turnoId}
        onTurno={setTurnoId}
        onError={onError}
      />
      <Campo rotulo="Nota (opcional)">
        <SunmiInput
          type="text"
          value={nota}
          onChange={(e) => setNota(e.target.value)}
          placeholder="Nota del pago..."
          aria-label="Nota del pago"
        />
      </Campo>
      <div className="flex gap-2">
        <SunmiButton color="amber" onClick={registrar} disabled={guardando || faltaAlgo} className="flex-1">
          {guardando ? "Guardando..." : "Registrar"}
        </SunmiButton>
        <SunmiButton color="slate" onClick={onCancelar} disabled={guardando}>
          Cancelar
        </SunmiButton>
      </div>
    </div>
  );
}
