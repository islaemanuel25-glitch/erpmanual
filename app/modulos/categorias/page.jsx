"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import SunmiCard from "@/components/sunmi/SunmiCard";
import SunmiSeparator from "@/components/sunmi/SunmiSeparator";
import SunmiInput from "@/components/sunmi/SunmiInput";
import SunmiSelectAdv, { SunmiSelectOption } from "@/components/sunmi/SunmiSelectAdv";
import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiTable from "@/components/sunmi/SunmiTable";
import SunmiTableRow from "@/components/sunmi/SunmiTableRow";
import SunmiTableEmpty from "@/components/sunmi/SunmiTableEmpty";
import SunmiBadgeEstado from "@/components/sunmi/SunmiBadgeEstado";
import SunmiLoader from "@/components/sunmi/SunmiLoader";

import ModalCategoria from "@/components/categorias/ModalCategoria";
import { useUser } from "@/app/context/UserContext";
import useContextoActivo from "@/hooks/useContextoActivo";
import SinPermisos from "@/components/auth/SinPermisos";
import { Search } from "lucide-react";

export default function CategoriasPage() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const { perfil } = useUser();
  const { loading: loadingCtx, needsContexto } = useContextoActivo();

  // ============================================
  // FILTROS + PAGINACIÓN
  // ============================================
  const [search, setSearch] = useState(searchParams.get("search") || "");
  const [estado, setEstado] = useState(searchParams.get("estado") || "todos");

  const [page, setPage] = useState(Number(searchParams.get("page") || 1));
  const pageSize = 20;

  // ============================================
  // DATA
  // ============================================
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState([]);
  const [totalPages, setTotalPages] = useState(1);

  // ============================================
  // MODAL
  // ============================================
  const [modalOpen, setModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState("nuevo");
  const [categoriaSeleccionada, setCategoriaSeleccionada] = useState(null);

  // ============================================
  // CARGAR LISTA (REFORMADO)
  // ============================================
  const cargar = useCallback(async () => {
    try {
      setLoading(true);

      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      params.set("estado", estado);
      if (search.trim()) params.set("search", search.trim());

      router.replace(`/modulos/categorias?${params.toString()}`);

      const res = await fetch(`/api/categorias/listar?${params.toString()}`);

      // ✅ Sesión vencida / no autenticado
      if (res.status === 401) {
        setItems([]);
        setTotalPages(1);
        router.replace("/login");
        return;
      }

      const data = await res.json();

      if (!data?.ok) {
        setItems([]);
        setTotalPages(1);
        alert(data?.error || "Error al cargar categorías");
        return;
      }

      setItems(data.items || []);
      setTotalPages(data.totalPages || 1);
    } catch (e) {
      console.error("Error cargando categorías:", e);
      setItems([]);
      setTotalPages(1);
      alert("Error al cargar categorías");
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, estado, search, router]);

  // ============================================
  // CAMBIO DE FILTROS → SOLO reset page
  // ============================================
  useEffect(() => {
    const delay = setTimeout(() => {
      setPage(1);
    }, 250);

    return () => clearTimeout(delay);
  }, [search, estado]);

  // ============================================
  // CAMBIO DE PAGE → disparamos cargar()
  // ============================================
  useEffect(() => {
    cargar();
  }, [page, cargar]);

  // ============================================
  // MODALES
  // ============================================
  const abrirNuevo = () => {
    setModalMode("nuevo");
    setCategoriaSeleccionada(null);
    setModalOpen(true);
  };

  const abrirEditar = (item) => {
    setModalMode("editar");
    setCategoriaSeleccionada(item);
    setModalOpen(true);
  };

  const cerrarModal = () => setModalOpen(false);

  const refrescar = () => cargar();

  // ============================================
  // LIMPIAR FILTROS
  // ============================================
  const limpiar = () => {
    setSearch("");
    setEstado("todos");
    setPage(1);
  };

  // ============================================
  // ELIMINAR
  // ============================================
  const eliminar = async (id) => {
    if (!confirm("¿Eliminar categoría?")) return;

    try {
      const res = await fetch("/api/categorias/eliminar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });

      if (res.status === 401) {
        router.replace("/login");
        return;
      }

      const data = await res.json();

      if (!data?.ok) return alert(data?.error || "Error al eliminar");

      cargar();
    } catch (e) {
      console.error("Error eliminando:", e);
      alert("Error al eliminar categoría");
    }
  };

  // ============================================
  // RENDER
  // ============================================
  if (!perfil || loadingCtx) return null;
  if (needsContexto) { router.push("/inicio"); return null; }

  const permisosCat = perfil?.permisos || [];
  const esAdminCat = Array.isArray(permisosCat) && permisosCat.includes("*");
  if (!esAdminCat && !permisosCat.includes("productos.ver")) return <SinPermisos />;

  return (
    <div className="p-3 space-y-4">
      <SunmiCard>
        {/* ========= FILTROS ========= */}
        <div className="p-4 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex-1 relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none z-10"
              style={{ color: "var(--pos-link)" }}
            />
            <SunmiInput
              placeholder="Buscar por nombre..."
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="!pl-9 !border-2 pulse-neon"
              style={{ borderColor: "var(--pos-link)" }}
            />
          </div>

          <div className="w-full md:w-44 md:shrink-0">
            <SunmiSelectAdv
              value={estado}
              onChange={(v) => setEstado(v)}
              className="[&_.sunmi-select-trigger]:!border-[var(--pos-link)]"
            >
              <SunmiSelectOption value="todos">Todas</SunmiSelectOption>
              <SunmiSelectOption value="activas">Activas</SunmiSelectOption>
              <SunmiSelectOption value="inactivas">Inactivas</SunmiSelectOption>
            </SunmiSelectAdv>
          </div>

          <div className="flex gap-2 md:shrink-0">
            <SunmiButton color="slate" className="w-full md:w-auto !border !border-[var(--pos-link)]" onClick={limpiar}>
              Limpiar
            </SunmiButton>

            <SunmiButton className="w-full md:w-auto" onClick={abrirNuevo}>
              ＋ Nueva
            </SunmiButton>
          </div>
        </div>

        <SunmiSeparator />

        {/* ========= TABLA ========= */}
        {loading ? (
          <div className="p-6 flex justify-center">
            <SunmiLoader />
          </div>
        ) : (
          <SunmiTable headers={["Nombre", "Estado", "Acciones"]}>
            {items.length === 0 ? (
              <SunmiTableEmpty message="No hay categorías" colSpan={3} />
            ) : (
              items.map((item) => (
                <SunmiTableRow key={item.id}>
                  <td className="px-3 py-2">{item.nombre}</td>

                  <td className="px-3 py-2">
                    <SunmiBadgeEstado value={item.activo} />
                  </td>

                  <td className="px-3 py-2 flex gap-3">
                    <SunmiButton
                      color="slate"
                      className="sunmi-text-accent px-2"
                      onClick={() => abrirEditar(item)}
                    >
                      Editar
                    </SunmiButton>

                    <SunmiButton
                      color="red"
                      className="px-2"
                      onClick={() => eliminar(item.id)}
                    >
                      Eliminar
                    </SunmiButton>
                  </td>
                </SunmiTableRow>
              ))
            )}
          </SunmiTable>
        )}

        <SunmiSeparator />

        {/* ========= PAGINACIÓN ========= */}
        <div className="p-4 flex justify-between">
          <SunmiButton
            color="slate"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            ← Anterior
          </SunmiButton>

          <span className="sunmi-text-muted text-sm self-center">
            Página {page} de {totalPages}
          </span>

          <SunmiButton disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
            Siguiente →
          </SunmiButton>
        </div>
      </SunmiCard>

      <ModalCategoria
        open={modalOpen}
        mode={modalMode}
        initialData={categoriaSeleccionada}
        onClose={cerrarModal}
        onSaved={refrescar}
      />
    </div>
  );
}
