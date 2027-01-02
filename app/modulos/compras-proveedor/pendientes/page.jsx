"use client";

// PEDIDOS PENDIENTES — LOS QUE TODAVÍA NO SE MANDARON.
//
// Los borradores y, desde el 2027-01-02, los confirmados sin enviar: un envío
// que se cortó a la mitad no aparecía en ninguna lista. Un confirmado ya no se
// edita, así que se abre en su pantalla con «Ver pedido».
//
// ── ES EL MOLDE DE RECIBIR MERCADERÍA, EN LOS DOS ANCHOS ──────────────────
//
// En el celular, las mismas piezas que `recepcion/page.jsx`: la tarjeta del
// total (`TarjetaPorEntrar`), el período, el buscador y la tarjeta de día
// (`DiaDePedidos`). En la computadora, la misma bandeja
// (`BandejaDePedidosEscritorio`). Lo que cambia son las palabras, el estado de
// cada pedido y sus botones.
//
// Los datos se piden una vez y los calcula esta página para los dos anchos. Se
// monta UNA versión según el ancho (`useDesdeMd`, el corte `md` de Tailwind),
// y el título lo pone el shell.

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiLoader from "@/components/sunmi/SunmiLoader";
import SunmiBackButton from "@/components/sunmi/SunmiBackButton";
import SunmiPantallaDeTrabajo from "@/components/sunmi/SunmiPantallaDeTrabajo";

import SelectorDePeriodo from "@/components/periodo/SelectorDePeriodo";
import usePeriodoEnPantalla from "@/components/periodo/usePeriodoEnPantalla";
import { periodoEnCurso } from "@/lib/transferencias/periodoDePago";

import { useUser } from "@/app/context/UserContext";
import useContextoActivo from "@/hooks/useContextoActivo";
import SinPermisos from "@/components/auth/SinPermisos";
import { useAccionDePagina } from "@/app/context/AccionDePaginaContext";
import { useDesdeMd } from "@/lib/layout/useEsEscritorio";

import usePedidosProveedor, {
  DIAS_OPERATIVO,
  ESTADOS_PENDIENTES,
  NO_SE_PUDIERON_TRAER,
} from "@/components/compras-proveedor/usePedidosProveedor";
import PedidosPendientesEscritorio from "@/components/compras-proveedor/PedidosPendientesEscritorio";
import TarjetaPorEntrar from "@/components/compras-proveedor/TarjetaPorEntrar";
import DiaDePedidos from "@/components/compras-proveedor/DiaDePedidos";
import VentanaDeAnular from "@/components/compras-proveedor/VentanaDeAnular";
import { porQueNoSeAnulo } from "@/lib/compras-proveedor/anularPedido";
import { pedidosQueCoinciden, PLACEHOLDER_BUSCADOR } from "@/lib/compras-proveedor/buscarPedidos";
import { agruparPedidosPorDia, diasEsperando } from "@/lib/compras-proveedor/diasDePedidos";

/** Un borrador se sigue editando; un confirmado ya no, y se abre en su pantalla. */
const comoSeAbre = (item) =>
  item.estado === "CONFIRMADO"
    ? { texto: "Ver pedido", ruta: `/modulos/compras-proveedor/${item.id}` }
    : { texto: "Continuar pedido", ruta: `/modulos/compras-proveedor/nueva?pedidoId=${item.id}`, editando: true };

/**
 * Anular desde la lista, con la misma ventana que la pantalla del pedido. Si
 * sale, se recarga la lista; si no, el motivo queda en la ventana y la lista se
 * recarga al cerrarla: puede haberlo anulado otro, o esta misma vez si se cortó
 * la respuesta.
 *
 * @returns `{ preguntar, ventana }`: qué hace el botón de cada pedido, y la
 *   ventana para dibujar (null mientras no se preguntó)
 */
function useAnular(recargar) {
  const [pedido, setPedido] = useState(null);
  const [error, setError] = useState(null);
  const [trabajando, setTrabajando] = useState(false);

  const preguntar = (item) => {
    setError(null);
    setPedido(item);
  };
  const anular = async () => {
    setError(null);
    setTrabajando(true);
    let data = null;
    try {
      const res = await fetch(`/api/compras-proveedor/anular/${pedido.id}`, {
        method: "POST",
        credentials: "include",
      });
      data = await res.json();
    } catch {
      data = null;
    }
    setTrabajando(false);
    if (!data?.ok) return setError(porQueNoSeAnulo(data));
    setPedido(null);
    recargar();
  };
  const cerrar = () => {
    setPedido(null);
    if (error) recargar();
  };

  const ventana = pedido && (
    <VentanaDeAnular
      pedido={{
        pedidoId: pedido.id,
        proveedor: pedido.proveedorNombre,
        productos: pedido.cantItems,
        facturas: pedido.facturas,
        estado: pedido.estado,
      }}
      error={error}
      trabajando={trabajando}
      onNo={cerrar}
      onSi={anular}
    />
  );
  return { preguntar, ventana };
}

/**
 * Lo que dice la línea de color de cada pedido. Pasados los días operativos no
 * es operación normal. Cuenta días de calendario de Argentina, como los días
 * que se muestran al lado: de a 24 horas podían no coincidir.
 */
function estadoDelPendiente(pedido) {
  if (diasEsperando([pedido]) > DIAS_OPERATIVO) return "Antiguo · revisar";
  return pedido?.estado === "CONFIRMADO" ? "Listo para enviar" : "En curso";
}

export default function PedidosPendientesPage() {
  const router = useRouter();
  const { perfil } = useUser();
  const { loading: loadingCtx, needsContexto } = useContextoActivo();
  const desdeMd = useDesdeMd();

  useEffect(() => {
    if (needsContexto) router.push("/inicio");
  }, [needsContexto, router]);

  if (!perfil || loadingCtx) return null;
  if (needsContexto) return null;

  const permisosP = perfil?.permisos || [];
  const esAdminP = Array.isArray(permisosP) && permisosP.includes("*");
  if (!esAdminP && !permisosP.includes("compras.ver")) return <SinPermisos />;

  // Mientras no se sabe el ancho no se monta ninguna: así nunca aparece la
  // equivocada para después cambiarla.
  if (desdeMd === null) return null;
  // El permiso que piden la ruta de anular y la pantalla de editar.
  const puedeCrear = esAdminP || permisosP.includes("compras.crear");
  return <Pendientes desdeMd={desdeMd} puedeCrear={puedeCrear} />;
}

function Pendientes({ desdeMd, puedeCrear }) {
  const router = useRouter();

  // La fila del shell que lo dibuja es solo del celular; la computadora tiene
  // el suyo en la fila de arriba.
  useAccionDePagina(() => <SunmiBackButton href="/modulos/compras" />, []);

  // Arranca en Semana, igual que Recibir mercadería.
  const { periodo, selector } = usePeriodoEnPantalla();
  const [busqueda, setBusqueda] = useState("");

  // El período lo filtra la base y vienen todos; el texto se busca acá sobre
  // esa lista. Si el período incluye hoy, además van los pendientes de antes:
  // uno del sábado desaparecía el domingo, y es justo el que hay que revisar.
  // Yendo para atrás, solo el período.
  const { loading, error, items, recargar } = usePedidosProveedor({
    estados: ESTADOS_PENDIENTES,
    conLosDeAntes: periodoEnCurso(periodo.rango),
    fechaDesde: periodo.rango.desde,
    fechaHasta: periodo.rango.hasta,
    porEnvio: true,
    conFacturas: true,
    todos: true,
    ordenar: true,
  });
  const { preguntar, ventana } = useAnular(recargar);

  const visibles = useMemo(() => pedidosQueCoinciden(items, busqueda), [items, busqueda]);
  const dias = useMemo(() => agruparPedidosPorDia(visibles), [visibles]);
  const total = useMemo(
    () => visibles.reduce((acc, p) => acc + (Number(p.totalEstimado) || 0), 0),
    [visibles]
  );
  const masViejo = useMemo(() => diasEsperando(visibles), [visibles]);

  // Lo que dicen las dos versiones.
  const cargando = loading && !items.length;
  const sinDatos = (loading || error) && !items.length;
  const mensajeVacio = error
    ? NO_SE_PUDIERON_TRAER
    : busqueda.trim()
    ? `No hay pedidos que coincidan con “${busqueda.trim()}”.`
    : "No hay pedidos pendientes en este período.";
  const accionesDe = (p) => {
    const { texto, ruta, editando } = comoSeAbre(p);
    return [
      (puedeCrear || !editando) && { texto, onClick: () => router.push(ruta) },
      puedeCrear && { texto: "Anular", peligro: true, onClick: () => preguntar(p) },
    ].filter(Boolean);
  };

  if (desdeMd) {
    return (
      <>
        <PedidosPendientesEscritorio
          selector={selector}
          busqueda={busqueda}
          onBusqueda={setBusqueda}
          pedidos={visibles}
          total={total}
          diasDelMasViejo={masViejo}
          cargando={cargando}
          sinDatos={sinDatos}
          mensajeVacio={mensajeVacio}
          estadoDe={estadoDelPendiente}
          accionesDe={accionesDe}
        />
        {ventana}
      </>
    );
  }

  return (
    <div className="md:hidden p-2">
      <SunmiPantallaDeTrabajo
        contexto={
          <TarjetaPorEntrar
            total={total}
            rotuloDelPeriodo={periodo.titulo}
            pedidos={visibles.length}
            diasDelMasViejo={masViejo}
            sinDatos={sinDatos}
            titulo="Pendientes"
            aclaracion="estimado"
            estadoSingular="pedido pendiente"
            estadoPlural="pedidos pendientes"
          />
        }
        antesDeLista={
          <>
            <SelectorDePeriodo {...selector} />

            <SunmiInput
              type="text"
              value={busqueda}
              onChange={(e) => setBusqueda(e.target.value)}
              placeholder={PLACEHOLDER_BUSCADOR}
              aria-label={PLACEHOLDER_BUSCADOR}
              className="w-full min-h-buscadorListado px-4 text-sm3"
            />
          </>
        }
        lista={
          cargando ? (
            <div className="py-12">
              <SunmiLoader />
            </div>
          ) : dias.length === 0 ? (
            <p className="text-center py-6 sunmi-text-muted text-sm2">{mensajeVacio}</p>
          ) : (
            dias.map((dia) => (
              <DiaDePedidos
                key={dia.fecha}
                dia={dia}
                estadoDe={estadoDelPendiente}
                renderAccion={(p, claseBoton) =>
                  accionesDe(p).map(({ texto, peligro, onClick }) => (
                    <SunmiButton
                      key={texto}
                      type="button"
                      color={peligro ? "ghost" : "primary"}
                      onClick={onClick}
                      className={peligro ? `border sunmi-border-danger sunmi-text-danger ${claseBoton}` : claseBoton}
                    >
                      {texto}
                    </SunmiButton>
                  ))
                }
              />
            ))
          )
        }
      />
      {ventana}
    </div>
  );
}
