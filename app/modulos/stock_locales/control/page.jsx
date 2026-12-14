// app/modulos/stock_locales/control/page.jsx
//
// STOCK → CONTROL DE STOCK: el conteo físico del local con el que se trabaja.
//
// Pensada para el celular. Desde 1024 px, con el control abierto, la vista de
// escritorio (`ControlStockEscritorio`), con la misma lógica; lo demás —sin
// control, terminar, el informe, los máximos— es la del celular centrada. Se ve con
// cualquiera de los dos permisos —contar, o abrir y terminar— y a cada uno le
// ofrece lo suyo. El que manda es el chequeo de las rutas: esto es para no
// dibujar un botón que el servidor va a rechazar.
"use client";

import { useOperadorContext } from "@/app/context/OperadorContext";
import { useUser } from "@/app/context/UserContext";
import SinPermisos from "@/components/auth/SinPermisos";
import ControlStockEscritorio from "@/components/stock_locales/control/ControlStockEscritorio";
import PantallaControlStock from "@/components/stock_locales/control/PantallaControlStock";
import { useControlStock } from "@/components/stock_locales/control/useControlStock";
import useEsEscritorio from "@/hooks/useEsEscritorio";
import { vaEnEscritorio } from "@/lib/stock/control/controlStockEscritorio";
import { permisosDelControl } from "@/lib/stock/control/rutasControlStock";

export default function ControlStockPage() {
  // El título del shell sale del ítem del menú, que se llama igual que la
  // pantalla: no se registra uno propio.
  const { perfil, cargando } = useUser();

  if (cargando) return null;
  const { puedeGestionar, puedeContar } = permisosDelControl(perfil);
  if (!puedeGestionar && !puedeContar) return <SinPermisos />;

  return <ControlStock puedeGestionar={puedeGestionar} />;
}

function ControlStock({ puedeGestionar }) {
  const { requerirOperador } = useOperadorContext();
  const c = useControlStock({ puedeGestionar, requerirOperador });
  // Desde 1024 px, el control abierto se arma para la computadora: el mismo
  // `c`, otra composición. Sin decidir el ancho todavía, nada.
  const esEscritorio = useEsEscritorio();
  if (esEscritorio === null) return null;
  if (esEscritorio && vaEnEscritorio(c)) {
    return (
      <div className="w-full min-h-full px-4 pt-4 pb-4">
        <ControlStockEscritorio c={c} puedeGestionar={puedeGestionar} />
      </div>
    );
  }
  return (
    <div className="w-full min-h-full mx-auto max-w-xl px-4 pt-4 pb-4">
      <PantallaControlStock c={c} puedeGestionar={puedeGestionar} />
    </div>
  );
}
