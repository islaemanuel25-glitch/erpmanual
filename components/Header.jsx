"use client";

import { ChevronDown, LogOut, ArrowLeftRight, Store, Warehouse, Menu, UserCheck, Home } from "lucide-react";
import CampanaNotificaciones from "@/components/notificaciones/CampanaNotificaciones";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { useState, useEffect, useRef, useCallback } from "react";
import { useUser } from "@/app/context/UserContext";
import { useLayoutSettings } from "@/app/context/LayoutSettingsContext";
import { useSunmiTheme } from "@/components/sunmi/SunmiThemeProvider";
import { useOperadorContext } from "@/app/context/OperadorContext";
import { perfilExentoDeOperador } from "@/lib/operador-exencion";
import OperadorSelector from "@/components/operador/OperadorSelector";
import { getDefaultRoute } from "@/lib/getDefaultRoute";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useBajadaDelShell } from "@/app/context/AccionDePaginaContext";
import { LEGACY_HEADER_TITLES } from "@/lib/menu/legacyTitles";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import ModalVincularAzulChat from "@/components/integraciones/ModalVincularAzulChat";

export default function Header({ onOpenMobileMenu }) {
  const pathname = usePathname();
  const router = useRouter();
  const menuRef = useRef(null);
  const { perfil, logout } = useUser();
  const { menuMode } = useLayoutSettings();
  const { theme } = useSunmiTheme();
  const homeRoute = getDefaultRoute(menuMode);
  const showHomeBtn = pathname !== homeRoute;
  const isLauncher = menuMode === "launcher";
  const { operador, login: loginOperador, logout: logoutOperador } = useOperadorContext();
  const [showOperadorSelector, setShowOperadorSelector] = useState(false);
  const operadorRef = useRef(null);

  const permisos = Array.isArray(perfil?.permisos) ? perfil.permisos : [];
  const esAdmin = permisos.includes("*");

  // Cuenta exenta = Admin o DUEÑO_LOCAL (rol de sistema) → opera sin operador.
  // Ver lib/operador-exencion.js. modulos.acceso_sin_operador quedó legacy.
  const esCuentaPropia = perfilExentoDeOperador(perfil);

  const [open, setOpen] = useState(false);
  // Vincular Azul Chat es de la persona, no de un permiso: va en su menú.
  const [vinculoAzulChatAbierto, setVinculoAzulChatAbierto] = useState(false);
  const [contexto, setContexto] = useState(null);
  const [contextoSinSeleccionar, setContextoSinSeleccionar] = useState(false);

  const nombre = perfil?.nombre || "Usuario";
  const rol = perfil?.rol || "-";

  const titulo = usePageTitle({ overrides: LEGACY_HEADER_TITLES });
  // La bajada de la pantalla va pegada al título también en escritorio: en el
  // teléfono la dibuja la fila de título de `LayoutBase`.
  const bajada = useBajadaDelShell();

  const cargarContexto = useCallback(async () => {
    if (!esAdmin) return;
    try {
      const res = await fetch("/api/contexto-activo/get", {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (data.ok) {
        setContexto({ nombre: data.nombre, esDeposito: data.esDeposito });
        setContextoSinSeleccionar(false);
      } else {
        setContexto(null);
        setContextoSinSeleccionar(data.needsContexto === true);
      }
    } catch {
      setContexto(null);
    }
  }, [esAdmin]);

  useEffect(() => {
    cargarContexto();
  }, [cargarContexto, pathname]);

  useEffect(() => {
    const handler = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setOpen(false);
      }
      if (operadorRef.current && !operadorRef.current.contains(e.target)) {
        setShowOperadorSelector(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  return (
    <header
      className={`
        w-full h-16 px-4 sm:px-6 flex justify-between items-center
        border-b
        ${theme.header.bg}
        ${theme.header.border}
        transition-colors duration-200
      `}
    >
      {/* IZQUIERDA: HAMBURGUESA mobile + TITULO desktop */}
      <div className="flex items-center gap-2">
        {onOpenMobileMenu && (
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className={`md:hidden p-2 rounded-lg min-w-[44px] min-h-[44px] flex items-center justify-center ${theme.header.text} hover:opacity-80 transition cursor-pointer`}
            aria-label="Abrir menú"
          >
            <Menu size={24} />
          </button>
        )}
        <h1 className={`text-xl font-semibold hidden md:block ${theme.header.text}`}>
          {titulo}
        </h1>
        {bajada && <div className={`hidden md:block min-w-0 text-sm3 ${theme.header.text}`}>{bajada}</div>}
        {showHomeBtn && (
          <Link
            href={homeRoute}
            className={`
              flex items-center gap-1.5
              px-3 ${isLauncher ? "py-2 sm:py-1.5" : "py-1.5"} rounded-lg
              ${isLauncher ? `border sm:border-0 ${theme.header.border}` : ""}
              hover:bg-[color:var(--hover-bg)]
              text-sm font-medium
              transition cursor-pointer
              ${theme.header.text}
            `}
            aria-label="Ir al inicio"
          >
            <Home size={isLauncher ? 18 : 16} />
            {/* En el teléfono va solo la casa: con el texto la barra no entraba
                y el avatar quedaba cortado afuera a la derecha. */}
            <span className="hidden sm:inline">Inicio</span>
          </Link>
        )}
      </div>

      {/* DERECHA */}
      {/* `min-w-0` deja que este bloque se achique dentro del encabezado; sin él
          su mínimo es el ancho de todo su contenido y empuja al avatar afuera.
          Lo que cede es el chip del contexto, que es el único con `min-w-0`:
          operador y usuario llevan `shrink-0` y quedan siempre enteros. */}
      <div className="flex items-center gap-3 sm:gap-4 min-w-0">

        {/* NOTIFICACIONES */}
        <CampanaNotificaciones iconClassName={theme.header.text} />

        {/* CONTEXTO ACTIVO (solo admin) */}
        {esAdmin && contexto && (
          <button
            onClick={() => router.push("/inicio")}
            // ── SE VE TAMBIÉN EN ANGOSTO, Y NO ES COSMÉTICO ─────────────────
            //
            // Llevaba `hidden sm:flex`, así que desaparecía por debajo de 640 px:
            // desde el celular no había forma de saber en qué ubicación estabas
            // parado. Y eso importa porque **el precio depende de la ubicación**
            // —la fila de `ProductoLocal` puede tener otro valor en cada local—,
            // así que el catálogo mostraba un número sin decir de dónde salía.
            //
            // `min-w-0` y `truncate` son lo que hace que un nombre largo NO rompa
            // la barra: sin ellos el botón crece con el texto y empuja a los
            // vecinos hasta sacarlos. Con ellos se achica y recorta con puntos
            // suspensivos, que es lo que ya hace el resto del encabezado.
            // `max-w-36` es el TECHO, y hace falta: con solo `min-w-0` y
            // `truncate` el botón crecía con el texto en vez de recortarlo —
            // medido, un nombre de 63 letras lo llevaba a 450 px y sacaba trece
            // elementos fuera de la barra—. El techo se suelta de `sm` para
            // arriba, donde sobra lugar y recortar sería peor.
            className={`
              flex items-center gap-1.5 min-w-0 max-w-36 sm:max-w-none
              text-[11px] px-2.5 py-1 rounded-lg
              border transition cursor-pointer
              ${theme.header.border}
              hover:opacity-80
            `}
          >
            {contexto.esDeposito ? (
              <Warehouse size={13} className="text-[color:var(--warning-fg)] shrink-0" />
            ) : (
              <Store size={13} className="text-[color:var(--info-fg)] shrink-0" />
            )}
            <span className={`${theme.header.text} truncate`}>
              {contexto.esDeposito ? "Depósito: " : "Local: "}{contexto.nombre}
            </span>
          </button>
        )}
        {esAdmin && contextoSinSeleccionar && (
          <button
            onClick={() => router.push("/inicio")}
            className={`
              hidden sm:flex items-center gap-1.5
              text-[11px] px-2.5 py-1 rounded-lg
              border border-[color:var(--warning-border)] transition cursor-pointer
              hover:border-[color:var(--warning-border-hover)]
            `}
          >
            <Store size={13} className="text-[color:var(--warning-fg)]" />
            <span className="text-[color:var(--warning-fg)]">(sin seleccionar)</span>
          </button>
        )}

        {/* OPERADOR — siempre visible */}
        <div className="relative shrink-0" ref={operadorRef}>
          {/* Una cuenta exenta que hizo PIN para usar una caja se muestra como
              cualquier operador: con su nombre y la opción de cambiar. */}
          {esCuentaPropia && !operador ? (
            /* Cuenta propia: pill verde fijo con nombre del usuario, sin selector */
            <div
              className={`
                flex items-center gap-1.5
                text-xs px-2.5 py-1 rounded-lg
                border
                ${theme.header.border}
              `}
              title={`Operando como ${nombre}`}
            >
              <UserCheck size={14} className="text-[color:var(--success-fg)]" />
              <span className="text-[color:var(--success-fg)] font-medium">{nombre}</span>
            </div>
          ) : operador ? (
            /* Cuenta compartida + operador elegido: pill verde, click para cambiar */
            <button
              onClick={() => setShowOperadorSelector(!showOperadorSelector)}
              className={`
                flex items-center gap-1.5
                text-xs px-2.5 py-1 rounded-lg
                border transition cursor-pointer
                ${theme.header.border}
                hover:opacity-80
              `}
              title={`Operador: ${operador.nombre} — click para cambiar`}
            >
              <UserCheck size={14} className="text-[color:var(--success-fg)]" />
              <span className="text-[color:var(--success-fg)] font-medium">{operador.nombre}</span>
            </button>
          ) : (
            /* Cuenta compartida + SIN operador: prominente, ámbar fuerte */
            <button
              onClick={() => setShowOperadorSelector(!showOperadorSelector)}
              className="
                flex items-center gap-1.5
                text-xs font-semibold px-3 py-1.5 rounded-lg
                border-2 border-[color:var(--warning-border)] transition cursor-pointer
                hover:border-[color:var(--warning-border-hover)]
                animate-pulse hover:animate-none
              "
              title="Identificate para operar"
            >
              <UserCheck size={15} className="text-[color:var(--warning-fg)]" />
              <span className="text-[color:var(--warning-fg)]">Sin operador</span>
            </button>
          )}

          {/* Dropdown selector — solo para cuentas compartidas */}
          {showOperadorSelector && (!esCuentaPropia || operador) && (
            <div className="absolute right-0 mt-2 z-50">
              <OperadorSelector
                operador={operador}
                onLogin={async (id, pin) => {
                  const r = await loginOperador(id, pin);
                  if (r.ok) setShowOperadorSelector(false);
                  return r;
                }}
                onLogout={async () => {
                  await logoutOperador();
                  setShowOperadorSelector(false);
                }}
              />
            </div>
          )}
        </div>

        {/* USUARIO */}
        <div className="relative shrink-0" ref={menuRef}>
          <div
            onClick={() => setOpen(!open)}
            className="flex items-center gap-2 cursor-pointer select-none"
          >
            <div
              className={`
                w-9 h-9 rounded-full flex items-center justify-center
                text-[13px] font-bold
                transition shadow-md
                ${theme.card}
              `}
            >
              {nombre[0]?.toUpperCase() || "?"}
            </div>

            <div className="hidden sm:flex flex-col leading-tight">
              <span className={`text-[13px] font-medium ${theme.header.text}`}>
                {nombre}
              </span>
              <span
                className={`
                  text-[11px] px-2 py-[1px]
                  rounded-md w-fit border
                  ${theme.header.border}
                  ${theme.header.text}
                `}
              >
                {rol}
              </span>
            </div>

            <ChevronDown
              size={18}
              className={`
                hidden sm:block
                ${theme.header.text} transition-transform
                ${open ? "rotate-180" : ""}
              `}
            />
          </div>

          {open && (
            <div
              className={`
                absolute right-0 mt-2 w-52
                rounded-md py-2 z-50
                shadow-xl border
                ${theme.card}
                ${theme.header.border}
              `}
            >
              <div className="px-4 py-1">
                <p className={`text-sm font-semibold ${theme.header.text}`}>
                  {nombre}
                </p>
                <p className="text-xs opacity-70">{rol}</p>
              </div>

              <div className={`border-t my-1 ${theme.header.border}`} />

              {esAdmin && (
                <button
                  onClick={() => { setOpen(false); router.push("/inicio"); }}
                  className={`
                    flex items-center gap-2 w-full text-left
                    px-4 py-2 text-[13px]
                    text-[color:var(--info-fg)] hover:bg-[color:var(--info-bg-hover)]
                    transition
                  `}
                >
                  <ArrowLeftRight size={16} />
                  Cambiar local
                </button>
              )}

              <div className="px-4 py-2">
                <SunmiLinkButton onClick={() => { setOpen(false); setVinculoAzulChatAbierto(true); }}>
                  Vincular Azul Chat
                </SunmiLinkButton>
              </div>

              <button
                onClick={logout}
                className={`
                  flex items-center gap-2 w-full text-left
                  px-4 py-2 text-[13px]
                  text-[color:var(--danger-fg)] hover:bg-[color:var(--danger-bg-hover)]
                  transition
                `}
              >
                <LogOut size={16} />
                Cerrar sesión
              </button>
            </div>
          )}
        </div>
      </div>
      <ModalVincularAzulChat abierto={vinculoAzulChatAbierto} onCerrar={() => setVinculoAzulChatAbierto(false)} />
    </header>
  );
}
