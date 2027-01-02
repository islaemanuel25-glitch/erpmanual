"use client";

// PEDIDOS PENDIENTES — LOS QUE TODAVÍA NO SE MANDARON.
//
// Los borradores y, desde el 2027-01-02, los confirmados sin enviar: un envío
// que se cortó a la mitad no aparecía en ninguna lista. Un confirmado ya no se
// edita, así que se abre en su pantalla con «Ver pedido».
//
// ── EN EL CELULAR ES COPIA DE RECIBIR MERCADERÍA ──────────────────────────
//
// Mismo orden y mismas piezas que `recepcion/page.jsx`: la tarjeta del total
// (`TarjetaPorEntrar`), los chips y el navegador del período, el buscador y la
// tarjeta de día (`DiaDePedidos`). Lo único que cambia son las palabras, el
// estado de cada pedido y sus dos botones —Continuar o Ver pedido, y Anular—,
// que las piezas reciben por props.
//
// Se sacaron, solo del celular: la cinta naranja con el título repetido, el
// subtítulo, Desde / Hasta, Hoy / Ver todo / Limpiar, el desplegable de
// proveedor y el paginador. El título lo pone el shell una vez.
//
// ── EL ESCRITORIO QUEDA COMO ESTABA ───────────────────────────────────────
//
// Se monta UNA versión según el ancho (`useDesdeMd`, el corte `md` de
// Tailwind, el mismo donde Recibir esconde la suya), y no las dos escondiendo
// una por CSS: cada versión pide su lista con sus propios filtros, y montar las
// dos haría dos pedidos al servidor por cada visita.

import { useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiHeader from "@/components/sunmi/SunmiHeader";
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
  diasDesde,
  DIAS_OPERATIVO,
  ESTADOS_PENDIENTES,
  NO_SE_PUDIERON_TRAER,
} from "@/components/compras-proveedor/usePedidosProveedor";
import FiltrosPedidosProveedor from "@/components/compras-proveedor/FiltrosPedidosProveedor";
import ListadoPedidosProveedor from "@/components/compras-proveedor/ListadoPedidosProveedor";
import TarjetaPorEntrar from "@/components/compras-proveedor/TarjetaPorEntrar";
import DiaDePedidos from "@/components/compras-proveedor/DiaDePedidos";
import VentanaDeAnular from "@/components/compras-proveedor/VentanaDeAnular";
import { porQueNoSeAnulo } from "@/lib/compras-proveedor/anularPedido";
import { agruparPedidosPorDia, diasEsperando } from "@/lib/compras-proveedor/diasDePedidos";
// El mismo texto que el buscador de Recibir. No se importa de su página para
// no arrastrar una pantalla entera dentro de la otra.
const PLACEHOLDER_BUSCADOR = "Buscar pedido por número o proveedor";

/**
 * Lo que se pide en los dos anchos. Si el período elegido incluye hoy, además
 * de los suyos van todos los pendientes de antes: uno del sábado desaparecía el
 * domingo, y es justo el que hay que revisar. Yendo para atrás, solo el período.
 */
const pedidosDelPeriodo = (periodo) => ({
  estados: ESTADOS_PENDIENTES,
  conLosDeAntes: periodoEnCurso(periodo.rango),
  fechaDesde: periodo.rango.desde,
  fechaHasta: periodo.rango.hasta,
  porEnvio: true,
  conFacturas: true,
  ordenar: true,
});

/** Un borrador se sigue editando; un confirmado ya no, y se abre en su pantalla. */
const comoSeAbre = (item) =>
  item.estado === "CONFIRMADO"
    ? { texto: "Ver pedido", ruta: `/modulos/compras-proveedor/${item.id}` }
    : { texto: "Continuar pedido", ruta: `/modulos/compras-proveedor/nueva?pedidoId=${item.id}` };

/**
 * Anular desde la lista, con la misma ventana que la pantalla del pedido. Si
 * sale, se recarga la lista; si no, el motivo queda en la ventana.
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
      onNo={() => setPedido(null)}
      onSi={anular}
    />
  );
  return { preguntar, ventana };
}

/**
 * Lo que dice la línea de color de cada pedido. Uno de más de siete días se
 * marca igual que en el escritorio: no es operación normal.
 */
function estadoDelPendiente(pedido) {
  if (diasDesde(pedido?.createdAt) > DIAS_OPERATIVO) return "Antiguo · revisar";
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
  return desdeMd ? <PendientesEscritorio /> : <PendientesCelular />;
}

function PendientesEscritorio() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [estado, setEstado] = useState(searchParams.get("estado") || "");
  const [proveedorId, setProveedorId] = useState(searchParams.get("proveedorId") || "");
  // Semana en curso de entrada, con el mismo selector que el celular.
  const { periodo, selector } = usePeriodoEnPantalla();

  const { loading, items, page, setPage, totalPages, recargar } = usePedidosProveedor({
    ...pedidosDelPeriodo(periodo),
    estado,
    proveedorId,
    pageSize: 50,
  });
  const { preguntar, ventana } = useAnular(recargar);

  const renderAccion = (item) => (
    <div className="flex flex-wrap items-center gap-2 justify-end">
      <SunmiButton type="button" color="cyan" onClick={() => router.push(comoSeAbre(item).ruta)}>
        {comoSeAbre(item).texto}
      </SunmiButton>
      <SunmiButton type="button" color="red" onClick={() => preguntar(item)}>
        Anular
      </SunmiButton>
    </div>
  );

  return (
    <div className="sunmi-bg w-full min-h-full p-4">
      <SunmiCard>
        <div className="mb-4">
          <SunmiHeader title="Pedidos pendientes" />
          <p className="text-xs sunmi-text-muted px-1">Pedidos en preparación o listos para enviar</p>
        </div>

        <FiltrosPedidosProveedor
          mostrarEstado={false}
          separadorLabel={null}
          proveedorId={proveedorId}
          onProveedor={setProveedorId}
          periodo={selector}
          onLimpiar={() => {
            setEstado("");
            setProveedorId("");
          }}
        />

        <ListadoPedidosProveedor
          items={items}
          loading={loading}
          renderAccion={renderAccion}
          marcarAtrasados
          agruparPorDia
          page={page}
          totalPages={totalPages}
          onPrev={() => setPage((p) => p - 1)}
          onNext={() => setPage((p) => p + 1)}
        />
      </SunmiCard>
      {ventana}
    </div>
  );
}

function PendientesCelular() {
  const router = useRouter();

  useAccionDePagina(() => <SunmiBackButton href="/modulos/compras" />, []);

  // Arranca en Semana, igual que Recibir mercadería.
  const { periodo, selector } = usePeriodoEnPantalla();
  const [busqueda, setBusqueda] = useState("");

  // La misma consulta que Recibir, con los estados de esta pantalla: el período
  // lo filtra la base y vienen todos. El texto se busca acá sobre esa lista.
  const { loading, error, items, recargar } = usePedidosProveedor({
    ...pedidosDelPeriodo(periodo),
    todos: true,
  });
  const { preguntar, ventana } = useAnular(recargar);

  const visibles = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    return items.filter(
      (p) =>
        !texto ||
        String(p.id).includes(texto) ||
        String(p.proveedorNombre || "").toLowerCase().includes(texto)
    );
  }, [items, busqueda]);

  const dias = useMemo(() => agruparPedidosPorDia(visibles), [visibles]);
  const total = useMemo(
    () => visibles.reduce((acc, p) => acc + (Number(p.totalEstimado) || 0), 0),
    [visibles]
  );
  const masViejo = useMemo(() => diasEsperando(visibles), [visibles]);

  return (
    <div className="md:hidden p-2">
      <SunmiPantallaDeTrabajo
        contexto={
          <TarjetaPorEntrar
            total={total}
            rotuloDelPeriodo={periodo.titulo}
            pedidos={visibles.length}
            diasDelMasViejo={masViejo}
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
          loading && !items.length ? (
            <div className="py-12">
              <SunmiLoader />
            </div>
          ) : dias.length === 0 ? (
            <p className="text-center py-6 sunmi-text-muted text-sm2">
              {error
                ? NO_SE_PUDIERON_TRAER
                : busqueda.trim()
                ? `No hay pedidos que coincidan con “${busqueda.trim()}”.`
                : "No hay pedidos pendientes en este período."}
            </p>
          ) : (
            dias.map((dia) => (
              <DiaDePedidos
                key={dia.fecha}
                dia={dia}
                estadoDe={estadoDelPendiente}
                renderAccion={(p, claseBoton) => (
                  <>
                    <SunmiButton
                      type="button"
                      color="primary"
                      onClick={() => router.push(comoSeAbre(p).ruta)}
                      className={claseBoton}
                    >
                      {comoSeAbre(p).texto}
                    </SunmiButton>
                    <SunmiButton
                      type="button"
                      color="red"
                      onClick={() => preguntar(p)}
                      className={claseBoton}
                    >
                      Anular
                    </SunmiButton>
                  </>
                )}
              />
            ))
          )
        }
      />
      {ventana}
    </div>
  );
}
