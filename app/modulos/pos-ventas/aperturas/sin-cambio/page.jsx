"use client";

// ABRIR CAJA sin tomar un cambio anterior.
//
// Existe porque no siempre hay un cierre previo del cual heredar: el primer
// turno del día en un local nuevo, un cajón que se trajo del depósito, una caja
// que se abre después de que el cambio anterior ya se lo llevó otro.
//
// EL MOTIVO ES OBLIGATORIO CUANDO SE ABRE CON PLATA
//
// Si hay sobres esperando en el local y alguien abre igual con plata propia, eso
// tiene que quedar explicado. Si no, el sobre queda huérfano: nadie sabe por qué
// no se tomó y la plata que dejó el turno anterior deja de tener a quién
// atribuirse.
//
// Se cuenta por denominación: sin ellas no hay forma de comparar nada después, y
// un total tipeado admite el error que el conteo detecta.
//
// ABRIR EN $0 ES LEGÍTIMO. Todo vacío o en 0 vale $0: no hay cambio cuyo origen
// explicar, y en vez de apagar el botón se pregunta una vez antes de abrir.

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Check } from "lucide-react";

import { useUser } from "@/app/context/UserContext";
import { useOperadorContext } from "@/app/context/OperadorContext";
import useContextoActivo from "@/hooks/useContextoActivo";
import SinPermisos from "@/components/auth/SinPermisos";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiHojaDeConfirmacion from "@/components/sunmi/SunmiHojaDeConfirmacion";

import { Cifra } from "@/components/caja/CifrasRetiro";
import TablaDenominaciones from "@/components/caja/TablaDenominaciones";
import SelectorTurnoOperativo, {
  aperturaSinTurno,
  turnoFinalDeApertura,
  useTurnosOperativosActivos,
} from "@/components/caja/SelectorTurnoOperativo";
import { CABECERA_BLOQUE, BLOQUE_ALINEADO } from "@/components/caja/geometriaGrilla";
import {
  PanelSinCambio,
  AYUDA_CONTEO_APERTURA,
  TITULO_APERTURA,
} from "@/components/caja/PanelesApertura";

import { totalDesglose, conteoCargado } from "@/lib/caja/conteoBilletes";
import { evaluarAperturaSinCambio } from "@/lib/caja/cierreRelevo";
import {
  evaluarDesproporcionDesglose,
  UMBRAL_CANTIDAD_EXTRAORDINARIA,
} from "@/lib/caja/desgloseServidor";

export default function AperturaSinCambioPage() {
  const router = useRouter();
  const sesion = useUser() || {};
  const perfil = sesion.perfil;
  const cargandoUser = sesion.cargando !== false;
  const { contexto, needsContexto } = useContextoActivo();
  const { operador, refrescar: refrescarOperador } = useOperadorContext() || {};

  const [desgloseContado, setDesgloseContado] = useState({});
  const [motivo, setMotivo] = useState("");
  // El total en pesos que se escribe solo si una fila supera lo creíble. Ver
  // `evaluarDesproporcionDesglose`.
  const [totalConfirmado, setTotalConfirmado] = useState("");
  const [pendientes, setPendientes] = useState(0);
  const [error, setError] = useState("");
  const [guardando, setGuardando] = useState(false);
  // La hoja que pregunta antes de abrir en $0.
  const [preguntaEnCero, setPreguntaEnCero] = useState(false);
  const [resultado, setResultado] = useState(null);
  // El turno operativo: el que propone la hora del local, o el que elige la
  // persona. La fecha operativa la calcula el servidor con el turno final.
  const catalogo = useTurnosOperativosActivos();
  const [turnoElegido, setTurnoElegido] = useState(null);
  const turnoId = turnoFinalDeApertura(turnoElegido, catalogo);

  const permisos = Array.isArray(perfil?.permisos) ? perfil.permisos : [];
  const puedeUsar = permisos.includes("*") || permisos.includes("pos.usar");

  // Cuántos sobres quedan sin tomar. Informativo: no bloquea, pero se dice.
  const contarPendientes = useCallback(async () => {
    try {
      const r = await fetch("/api/pos-ventas/cambios-pendientes/listar", {
        credentials: "include",
        cache: "no-store",
      }).then((x) => x.json());
      if (r?.ok) setPendientes((r.items || []).filter((i) => i.estado === "DISPONIBLE").length);
    } catch {
      /* informativo: si falla, no se muestra el aviso y ya */
    }
  }, []);

  useEffect(() => {
    if (cargandoUser || !puedeUsar || needsContexto) return;
    contarPendientes();
  }, [contarPendientes, cargandoUser, puedeUsar, needsContexto]);

  const totalContado = totalDesglose(desgloseContado);
  const hayConteo = conteoCargado(desgloseContado);
  // MISMA función que el servidor: con plata exige el origen, con $0 no.
  const apertura = evaluarAperturaSinCambio({ totalContado, motivo });

  // El error ×1000 sin referencia: acá no hay sobre, así que la señal es una
  // fila con más billetes que cualquier conteo real. MISMA función y MISMO
  // umbral que el servidor.
  const controlTotal = {
    umbralCantidadPorFila: UMBRAL_CANTIDAD_EXTRAORDINARIA,
    totalConfirmado,
    onTotalConfirmado: setTotalConfirmado,
  };
  const proporcion = evaluarDesproporcionDesglose({ desglose: desgloseContado, ...controlTotal });

  const confirmar = () => {
    if (guardando || !apertura.valido) return;
    if (!turnoId && !aperturaSinTurno(catalogo)) {
      setError("Elegí de qué turno es esta caja.");
      return;
    }
    // Fuera de lo creíble y sin el total en pesos que coincida: el aviso ya está
    // en la grilla, acá se repite junto al botón.
    if (!proporcion.valido) {
      setError(proporcion.error);
      return;
    }
    setError("");
    if (apertura.montoInicial === 0) {
      setPreguntaEnCero(true);
      return;
    }
    abrir();
  };

  const abrir = async () => {
    if (guardando) return;
    setGuardando(true);
    try {
      const res = await fetch("/api/pos-ventas/turnos/abrir-sin-cambio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          desgloseContado,
          motivo: motivo.trim(),
          totalConfirmado: totalConfirmado === "" ? null : totalConfirmado,
          turnoOperativoId: turnoId,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.ok) {
        setError(json?.error || "No se pudo abrir el turno.");
        return;
      }
      refrescarOperador?.();
      setResultado(json);
    } catch {
      setError("Error de conexión.");
    } finally {
      setGuardando(false);
      // Si falló, el error está en la pantalla, detrás de la hoja.
      setPreguntaEnCero(false);
    }
  };

  if (cargandoUser) return null;
  if (!puedeUsar) return <SinPermisos />;

  if (resultado) {
    return (
      <Marco>
        <SunmiCard className="space-y-3">
          <div className="sunmi-state-success sunmi-border rounded-xl p-3 flex items-center gap-3">
            <Check size={26} className="shrink-0 sunmi-text-success" />
            <div className="min-w-0">
              <div className="text-base font-bold sunmi-text-success">Caja abierta</div>
              <div className="text-[12px] sunmi-text-muted break-words">
                Abriste con {money(resultado.montoInicial)} contados.
                {resultado.origenDeclarado ? " El origen quedó registrado." : ""}
              </div>
            </div>
          </div>
          {resultado.cambiosPendientesSinTomar > 0 && (
            <div className="sunmi-state-warning sunmi-text-warning sunmi-border rounded-lg p-2 text-[11px] leading-snug">
              Quedan {resultado.cambiosPendientesSinTomar} cambio
              {resultado.cambiosPendientesSinTomar === 1 ? "" : "s"} sin tomar en este local.
            </div>
          )}
          <SunmiButton
            color="amber"
            onClick={() => router.push("/modulos/pos-ventas")}
            className="w-full py-3 font-bold"
          >
            Empezar a vender
          </SunmiButton>
        </SunmiCard>
      </Marco>
    );
  }

  return (
    <Marco>
      <SunmiCard className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-bold sunmi-text-strong leading-tight">
              {TITULO_APERTURA}
            </h1>
            <p className="text-[11px] sm:text-xs sunmi-text-muted leading-tight">
              Sin tomar un cambio anterior · {operador?.nombre ? `${operador.nombre} · ` : ""}
              {contexto?.nombre || "—"}
            </p>
          </div>
          <button
            type="button"
            onClick={() => router.push("/modulos/pos-ventas/aperturas")}
            className="shrink-0 text-[11px] sunmi-text-muted inline-flex items-center gap-1"
          >
            <ArrowLeft size={14} />
            Volver
          </button>
        </div>
      </SunmiCard>

      <SunmiCard className="p-3">
        <SelectorTurnoOperativo
          valor={turnoId}
          onCambiar={(id) => {
            setTurnoElegido(id);
            setError("");
          }}
          catalogo={catalogo}
        />
      </SunmiCard>

      <div className="grid grid-cols-2 gap-2">
        <Cifra label="Total contado" valor={hayConteo ? totalContado : "—"} />
        <Cifra label="Abre con" valor={totalContado} clase="sunmi-text-accent" destacado />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3 items-start">
        <SunmiCard className={`p-3 space-y-2 ${BLOQUE_ALINEADO}`}>
          <div className={CABECERA_BLOQUE}>
            <h2 className="text-sm font-bold sunmi-text-strong leading-tight">
              Contar el cambio con el que abrís
            </h2>
            <p className="text-[11px] sunmi-text-muted leading-snug mt-0.5">
              {AYUDA_CONTEO_APERTURA}
            </p>
          </div>
          <TablaDenominaciones
            desglose={desgloseContado}
            onCambiar={setDesgloseContado}
            idPrefijo="apertura"
            {...controlTotal}
          />
        </SunmiCard>

        <PanelSinCambio
          totalContado={totalContado}
          puedeConfirmar={apertura.valido}
          motivo={motivo}
          onMotivo={setMotivo}
          error={error}
          guardando={guardando}
          onConfirmar={confirmar}
          onVolver={() => router.push("/modulos/pos-ventas/aperturas")}
          hayPendientes={pendientes}
        />
      </div>

      {preguntaEnCero && (
        <SunmiHojaDeConfirmacion
          titulo="Abrir la caja en $0"
          puntos={["No cargaste billetes: la caja abre con $0,00."]}
          textoConfirmar="Abrir en $0"
          textoTrabajando="Abriendo…"
          trabajando={guardando}
          onConfirmar={abrir}
          onVolver={() => setPreguntaEnCero(false)}
        />
      )}
    </Marco>
  );
}

function money(n) {
  return "$" + Number(n || 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function Marco({ children }) {
  return <div className="p-2 lg:p-3 space-y-3 max-w-[1000px] mx-auto">{children}</div>;
}
