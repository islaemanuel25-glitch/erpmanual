"use client";

// LA HOJA "DIVIDIR RENGLÓN" DE RECIBIR MERCADERÍA.
//
// Recepción #915 Colombres: el papel dice 84 "Skyy saborizados" a $8.600 y
// llegaron 36 Raspberry, 36 Cosmic y 12 Jungle. Esta hoja reparte ese renglón
// entre los productos que llegaron.
//
// ── LA HOJA NO HACE NINGUNA CUENTA ────────────────────────────────────────
//
// Cada cambio se le manda al motor —`dividirRenglon.js`, el mismo que usa la
// herramienta `dividir_renglon_recepcion` del MCP, por la misma ruta— con
// `soloVer`, y la hoja dibuja lo que vuelve: el renglón del papel, en qué se
// convierte cada parte, su precio y su importe, y el control contra la factura
// ya dicho ("84 de 84", "Faltan 2 (82 de 84)"). Si guardar se rechazaría, el
// motor lo dice (`sePuedeGuardar`, `porque`) y "Guardar división" se apaga.
// No hay acá una segunda validación, conversión ni reparto: si la hubiera, el
// día que una de las dos cambie la hoja diría una cosa y el motor haría otra.
//
// Cada parte se dibuja con las mismas funciones que la tarjeta de la recepción
// (`renglonesDeLaTarjeta` y `PorcentajeDelErp`) sobre la fila que devuelve el
// motor, así la hoja y la tarjeta dicen lo mismo de la misma parte.
//
// ── LAS PIEZAS SON LAS DE LA RECEPCIÓN, TAL CUAL ──────────────────────────
//
// La ventana es `SunmiModalLayout`, abajo en el celular y centrada en la
// computadora, como la de Corregir; el
// − / + es `SunmiCampoCantidad`; la búsqueda es `BuscadorProducto`, el mismo de
// Corregir, con las variedades del surtido arriba.

import { useEffect, useMemo, useRef, useState } from "react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiCampoCantidad from "@/components/sunmi/SunmiCampoCantidad";
import SunmiLinkButton from "@/components/sunmi/SunmiLinkButton";
import SunmiModalLayout, { NIVEL_MODAL_GLOBAL } from "@/components/sunmi/SunmiModalLayout";
import { TarjetaDeRevision } from "@/components/revision/PiezasDeRevision";
import { BuscadorProducto } from "@/components/comprobantes/PiezasConciliacion";
import { PorcentajeDelErp } from "@/components/compras-proveedor/TarjetaLineaFactura";
import { RenglonDeLaFactura } from "@/components/compras-proveedor/TarjetaRenglonDividido";
import { formatearMoneda } from "@/lib/moneda";
import { renglonesDeLaTarjeta } from "@/lib/compras-proveedor/tarjetaDeRecepcion";
import { partesParaElMotor, pedidoDeDividir } from "@/lib/compras-proveedor/recepcion/renglonDividido";

export const TITULO_DIVIDIR = "Dividir renglón";
export const TEXTO_GUARDAR_DIVISION = "Guardar división";
export const TEXTO_AGREGAR_PRODUCTO = "+ Agregar otro producto";
export const TEXTO_QUITAR = "Quitar";
export const ROTULO_CANDIDATOS = "Del surtido";

/** Cuánto se espera después del último toque antes de preguntarle al motor. */
const ESPERA_VISTA_MS = 250;

/** Lo que se le pregunta al motor por estas partes: si cambia, la vista vieja ya no vale. */
const claveDe = (lineaId, partes) => JSON.stringify([lineaId, partesParaElMotor(partes)]);

async function leer(r) {
  return (await r.json().catch(() => null)) ?? { ok: false, error: `El servidor contestó ${r.status} sin explicación.` };
}

/** El control contra la factura, como lo dice el motor: positivo si cierra, peligro si no. */
function RenglonDelControl({ rotulo, control }) {
  if (!control) return null;
  return (
    <p className="flex items-baseline justify-between gap-3">
      <span className="text-sm2 sunmi-text-muted">{rotulo}</span>
      <span
        className={`text-sm2 font-semibold tabular-nums ${control.cierra ? "sunmi-text-success" : "sunmi-text-danger"}`}
        data-control={rotulo}
      >
        {control.texto}
        {control.cierra ? " ✓" : ""}
      </span>
    </p>
  );
}

export default function HojaDividirRenglon({
  abierta = false,
  /** El renglón del papel que se divide (el original). */
  lineaId,
  /** La fila de la recepción que la abrió: sus candidatos del surtido y su producto. */
  fila = null,
  /** "Modificar": las partes guardadas, `[{ productoId, nombre, cantidad }]`. */
  partesIniciales = null,
  /** "Recepción #915 · Colombres". */
  contexto = null,
  proveedorId = null,
  proveedorNombre = null,
  onCerrar,
  /** Guardada la división: la recepción se recarga. Recibe lo que contestó el motor. */
  onGuardada,
}) {
  const [partes, setPartes] = useState([]);
  const [vista, setVista] = useState(null);
  const [claveDeLaVista, setClaveDeLaVista] = useState(null);
  const [ultimaTocada, setUltimaTocada] = useState(null);
  const [agregando, setAgregando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [fallo, setFallo] = useState(null);
  // La parte que se completa con las unidades del papel cuando el motor las
  // diga: la del producto que ya tenía el renglón, al dividirlo por primera vez.
  const completarConElPapel = useRef(false);
  const claveActual = claveDe(lineaId, partes);
  const ultimaPedida = useRef(null);

  // ── AL ABRIR: LAS PARTES GUARDADAS, O EL PRODUCTO QUE YA TENÍA ─────────
  useEffect(() => {
    if (!abierta) return;
    setVista(null);
    setClaveDeLaVista(null);
    setFallo(null);
    setAgregando(false);
    setUltimaTocada(null);
    if (partesIniciales?.length) {
      completarConElPapel.current = false;
      setPartes(partesIniciales.map((p) => ({ ...p, cantidad: String(p.cantidad ?? "") })));
    } else if (fila?.productoBaseId != null && fila?.surtido !== true) {
      completarConElPapel.current = true;
      setPartes([{ productoId: fila.productoBaseId, nombre: fila.producto ?? null, cantidad: "" }]);
    } else {
      completarConElPapel.current = false;
      setPartes([]);
    }
  }, [abierta, lineaId, partesIniciales, fila]);

  // ── CADA CAMBIO, AL MOTOR ───────────────────────────────────────────────
  useEffect(() => {
    if (!abierta || lineaId == null) return undefined;
    const clave = claveActual;
    const t = setTimeout(async () => {
      ultimaPedida.current = clave;
      try {
        const { url, init } = pedidoDeDividir({ lineaId, partes, soloVer: true });
        const d = await leer(await fetch(url, init));
        // Lo que vuelve de un pedido viejo no pisa lo nuevo.
        if (ultimaPedida.current !== clave) return;
        setFallo(null);
        setVista(d);
        setClaveDeLaVista(clave);
      } catch {
        if (ultimaPedida.current === clave) setFallo("No se pudo consultar cómo quedaría: se cortó la conexión.");
      }
    }, ESPERA_VISTA_MS);
    return () => clearTimeout(t);
    // `partes` va por su clave: el mismo pedido no se repite.
  }, [abierta, lineaId, claveActual]);

  // La primera vez, el producto que tenía el renglón se lleva todas las
  // unidades del papel: el número es el que dijo el motor.
  useEffect(() => {
    const unidadesDelPapel = vista?.renglonDelPapel?.cantidadEnUnidades;
    if (!completarConElPapel.current || unidadesDelPapel == null) return;
    completarConElPapel.current = false;
    setPartes((ps) => (ps.length === 1 && ps[0].cantidad === "" ? [{ ...ps[0], cantidad: String(unidadesDelPapel) }] : ps));
  }, [vista]);

  const vigente = vista != null && claveDeLaVista === claveActual;
  const puedeGuardar = vigente && vista?.ok === true && vista?.sePuedeGuardar === true && !guardando;
  const noCierra = vigente && vista?.ok === true && vista?.sePuedeGuardar === false;

  const candidatos = useMemo(
    () => (fila?.candidatos ?? []).filter((c) => !partes.some((p) => p.productoId === c.productoBaseId)),
    [fila, partes]
  );

  const cambiarCantidad = (i, cantidad) => {
    setUltimaTocada(i);
    setPartes((ps) => ps.map((p, j) => (j === i ? { ...p, cantidad } : p)));
  };
  const quitar = (i) => {
    setUltimaTocada(null);
    setPartes((ps) => ps.filter((_, j) => j !== i));
  };
  const agregar = ({ productoBaseId, nombre }) => {
    setAgregando(false);
    if (productoBaseId == null || partes.some((p) => p.productoId === productoBaseId)) return;
    setUltimaTocada(partes.length);
    setPartes((ps) => [...ps, { productoId: productoBaseId, nombre: nombre ?? null, cantidad: "" }]);
  };

  const guardar = async () => {
    if (!puedeGuardar) return;
    setGuardando(true);
    setFallo(null);
    try {
      const { url, init } = pedidoDeDividir({ lineaId, partes });
      const d = await leer(await fetch(url, init));
      if (d?.ok) await onGuardada?.(d);
      else setFallo(d?.error || "No se pudo guardar la división.");
    } catch {
      setFallo("No se pudo guardar la división: se cortó la conexión. Fijate en la recepción si quedó dividido.");
    } finally {
      setGuardando(false);
    }
  };

  const renglon = vista?.renglonDelPapel ?? null;

  return (
    <SunmiModalLayout
      open={!!abierta}
      title={TITULO_DIVIDIR}
      subtitle={contexto}
      onClose={onCerrar}
      z={NIVEL_MODAL_GLOBAL}
      forma="hoja-o-centrado"
      destructivo
      espacioCuerpo="gap-renglon sunmi-cuerpo-de-hoja"
      footer={
        <div className="w-full flex flex-col gap-renglon">
          {vista?.ok === true && (
            <div className="flex flex-col gap-dato">
              <RenglonDelControl rotulo="Unidades" control={vista.suma?.control?.unidades} />
              <RenglonDelControl rotulo="Importe" control={vista.suma?.control?.importe} />
            </div>
          )}
          {vista && vista.ok !== true && <p className="text-sm2 sunmi-text-danger break-words">{vista.error}</p>}
          {noCierra && vista.porque && <p className="text-sm2 sunmi-text-danger break-words">{vista.porque}</p>}
          {fallo && <p className="text-sm2 sunmi-text-danger break-words">{fallo}</p>}
          <SunmiButton
            color="primary"
            type="button"
            disabled={!puedeGuardar}
            onClick={guardar}
            className="w-full min-h-toque justify-center text-sm3"
          >
            {guardando ? "Guardando…" : TEXTO_GUARDAR_DIVISION}
          </SunmiButton>
        </div>
      }
    >
      <RenglonDeLaFactura renglon={renglon} />

      {partes.map((p, i) => {
        const filaDeLaParte = (vista?.filas ?? []).find((f) => f.productoBaseId === p.productoId) ?? null;
        const parteDelMotor = (vista?.partes ?? []).find((x) => x.producto?.productoId === p.productoId) ?? null;
        const r = filaDeLaParte ? renglonesDeLaTarjeta(filaDeLaParte) : null;
        return (
          <TarjetaDeRevision
            key={p.productoId}
            data-parte={p.productoId}
            tono={noCierra && i === ultimaTocada ? "sunmi-state-danger" : ""}
            nombre={p.nombre || filaDeLaParte?.producto || "Producto"}
            accionArriba={
              <SunmiLinkButton onClick={() => quitar(i)} aria-label={`${TEXTO_QUITAR} ${p.nombre || "este producto"}`}>
                {TEXTO_QUITAR}
              </SunmiLinkButton>
            }
            debajo={
              r?.papel ? (
                <p className="flex items-baseline gap-x-2 flex-wrap break-words">
                  <span className="text-xs sunmi-text-muted shrink-0">Papel</span>
                  <span className="min-w-0 text-base2 font-semibold tabular-nums sunmi-text-strong break-words">
                    {r.papel.pack
                      ? r.papel.pack.texto
                      : `${formatearMoneda(r.papel.importe)} / ${r.papel.unidad}`}
                  </span>
                  <PorcentajeDelErp erp={r.erp} />
                </p>
              ) : null
            }
            avisos={
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm2 sunmi-text-muted">Unidades</div>
                  <SunmiCampoCantidad
                    valor={p.cantidad}
                    onCambiar={(v) => cambiarCantidad(i, v)}
                    etiqueta={`Unidades de ${p.nombre || "este producto"}`}
                    minimo={0}
                    tipo="number"
                    deshabilitado={guardando}
                  />
                </div>
                {r?.cantidad && (
                  <span className="text-sm2 font-semibold tabular-nums sunmi-text-accent text-right break-words" data-conversion>
                    = {r.cantidad}
                  </span>
                )}
              </div>
            }
            alPie={
              parteDelMotor?.importe != null ? (
                <span className="shrink-0 flex items-baseline gap-2">
                  <span className="text-xs sunmi-text-muted shrink-0">Importe</span>
                  <span className="whitespace-nowrap tabular-nums text-lg2 font-semibold sunmi-text-strong" data-importe>
                    {formatearMoneda(parteDelMotor.importe)}
                  </span>
                </span>
              ) : null
            }
          />
        );
      })}

      {agregando ? (
        <div className="flex flex-col gap-renglon">
          {candidatos.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-sm2 sunmi-text-muted">{ROTULO_CANDIDATOS}</span>
              {candidatos.map((c) => (
                <SunmiButton
                  key={c.productoBaseId}
                  color="slate"
                  type="button"
                  className="justify-start text-left"
                  data-candidato={c.productoBaseId}
                  onClick={() => agregar({ productoBaseId: c.productoBaseId, nombre: c.nombre })}
                >
                  {c.nombre || "Producto del surtido"}
                </SunmiButton>
              ))}
            </div>
          )}
          <BuscadorProducto
            proveedorId={proveedorId}
            proveedorNombre={proveedorNombre}
            onElegir={agregar}
            onCancelar={() => setAgregando(false)}
          />
        </div>
      ) : (
        <SunmiButton
          color="slate"
          type="button"
          disabled={guardando}
          onClick={() => setAgregando(true)}
          className="w-full min-h-toque justify-center text-sm3"
        >
          {TEXTO_AGREGAR_PRODUCTO}
        </SunmiButton>
      )}
    </SunmiModalLayout>
  );
}
