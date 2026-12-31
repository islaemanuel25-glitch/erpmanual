"use client";

// MIRAR LA FOTO DEL PAPEL, EN EL TELÉFONO Y EN LA COMPUTADORA.
//
// ── QUÉ REEMPLAZA ─────────────────────────────────────────────────────────
//
// Un `window.open` a la imagen cruda. El navegador la abría en una pestaña
// nueva, centrada sobre fondo negro y al tamaño que él decidía: no se podían
// leer los números, que es lo único para lo que se abre.
//
// ── EL EXIF LO APLICA EL NAVEGADOR, Y NADIE MÁS (2026-12-30) ──────────────
//
// El celular no rota los píxeles: anota aparte, en el EXIF, cómo hay que girar
// la imagen, y el navegador ya la dibuja derecha con esa marca. El visor la
// leía también y volvía a girar: la del #473, con EXIF 90 y sin que nadie la
// hubiera tocado, se veía de cabeza. El `transform` lleva SOLO el giro que
// eligió una persona con «Girar», que es para lo que el EXIF no alcanza a
// arreglar —un papel fotografiado de costado sobre la mesa no tiene marca—.
//
// ── Y EL GIRO QUEDA GUARDADO ──────────────────────────────────────────────
//
// Una foto mal orientada se mira muchas veces —al probar la explicación, al
// corregir un renglón, al controlar contra el papel— y girarla en cada vuelta
// es repetir un trabajo ya hecho. Se guarda en la foto, no en la pantalla.
//
// ── EL TAMAÑO: EL ANCHO EN EL TELÉFONO, LA HOJA ENTERA EN LA COMPUTADORA ───
//
// En el teléfono entra al ancho y se agranda con dos dedos. Desde 768 px se
// abre con la hoja entera a la vista, derecha o girada; un clic la agranda en
// ese punto y otro la vuelve a entera. Las medidas están en `.sunmi-foto`.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import SunmiButton from "@/components/sunmi/SunmiButton";
import SunmiModalLayout from "@/components/sunmi/SunmiModalLayout";
import { useDesdeMd } from "@/lib/layout/useEsEscritorio";

export const TEXTO_GIRAR = "Girar";
export const TEXTO_AYUDA = "Con dos dedos se agranda.";
export const TEXTO_AYUDA_ESCRITORIO = "Hacé clic para agrandar";
export const TEXTO_AYUDA_AGRANDADA = "Hacé clic para ver la hoja entera";

/** La foto con el giro puesto, en una hoja que mide lo que la foto ya girada. */
function HojaDeFoto({ src, giro, decostado, alAncho = false, onClick }) {
  // Lo que mide la foto ya enderezada por el navegador; hasta que carga, una hoja.
  const [medidas, setMedidas] = useState({ ancho: 210, alto: 297 });
  const proporcion = decostado ? medidas.alto / medidas.ancho : medidas.ancho / medidas.alto;
  return (
    <div
      className="sunmi-foto-hoja"
      data-decostado={decostado ? "" : undefined}
      data-al-ancho={alAncho ? "" : undefined}
      style={{ "--proporcion": String(proporcion), "--giro": `${giro}deg` }}
      onClick={onClick}
    >
      <img
        src={src}
        alt="La foto del comprobante"
        onLoad={(e) => {
          const { naturalWidth: ancho, naturalHeight: alto } = e.currentTarget;
          if (ancho > 0 && alto > 0) setMedidas({ ancho, alto });
        }}
      />
    </div>
  );
}

/** La foto en la computadora: la hoja entera, y con un clic, agrandada. */
function FotoEntera({ src, giro, decostado, agrandada, onAgrandar }) {
  const caja = useRef(null);
  const punto = useRef(null);

  // Agrandada, queda en el medio lo que se tocó.
  useLayoutEffect(() => {
    const c = caja.current;
    if (!c || !agrandada || !punto.current) return;
    c.scrollLeft = punto.current.x * c.scrollWidth - c.clientWidth / 2;
    c.scrollTop = punto.current.y * c.scrollHeight - c.clientHeight / 2;
  }, [agrandada]);

  return (
    <div ref={caja} className="sunmi-foto" data-agrandada={agrandada ? "" : undefined}>
      <HojaDeFoto
        src={src}
        giro={giro}
        decostado={decostado}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          punto.current = { x: (e.clientX - r.left) / (r.width || 1), y: (e.clientY - r.top) / (r.height || 1) };
          onAgrandar();
        }}
      />
    </div>
  );
}

/**
 * @param comprobanteId  de qué papel
 * @param orden          cuál hoja, si hay varias
 * @param abierto
 * @param onCerrar
 */
export default function VisorDeFoto({ comprobanteId, orden = 1, abierto = false, onCerrar }) {
  const [giro, setGiro] = useState(0);
  const [cargandoGiro, setCargandoGiro] = useState(true);
  // Agrandada, en la computadora: la ayuda del pie dice qué hace el clic.
  const [grande, setGrande] = useState(false);
  const desdeMd = useDesdeMd();

  // ── EL GIRO SE PREGUNTA ANTES DE BAJAR LA FOTO ────────────────────────
  //
  // Son cinco megas: dibujarla mal y corregirla después se ve como un salto.
  useEffect(() => {
    if (!abierto || !comprobanteId) return;
    let vigente = true;
    setCargandoGiro(true);
    setGrande(false);
    (async () => {
      try {
        const r = await fetch(
          `/api/compras-proveedor/comprobantes/foto/${comprobanteId}?orden=${orden}&meta=1`,
          { credentials: "include", cache: "no-store" }
        );
        const d = await r.json();
        if (!vigente) return;
        if (d?.ok) setGiro(Number(d.giroElegido) || 0);
      } catch {
        // Sin el giro se muestra como está: no impide mirar la foto.
      } finally {
        if (vigente) setCargandoGiro(false);
      }
    })();
    return () => {
      vigente = false;
    };
  }, [abierto, comprobanteId, orden]);

  if (!abierto) return null;

  const girar = async () => {
    const nuevo = (giro + 90) % 360;
    setGiro(nuevo);
    // Al girar se vuelve a la hoja entera.
    setGrande(false);
    // Se guarda sin esperar y sin avisar si falla: el giro ya se aplicó en
    // pantalla, que es lo que la persona pidió. Que no se haya podido recordar
    // para la próxima vez no es algo que valga interrumpir una revisión.
    try {
      await fetch(`/api/compras-proveedor/comprobantes/foto/${comprobanteId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ orden, giro: nuevo }),
      });
    } catch {}
  };

  // Girada 90° o 270°, la foto ocupa el alto donde antes ocupaba el ancho. Sin
  // esto, una foto apaisada girada se sale de la pantalla por los costados.
  const decostado = giro === 90 || giro === 270;
  const src = `/api/compras-proveedor/comprobantes/foto/${comprobanteId}?orden=${orden}`;

  return (
    <SunmiModalLayout
      open
      title="El papel"
      onClose={onCerrar}
      forma="hoja-o-centrado"
      maxWidth={desdeMd ? "max-w-5xl" : "max-w-3xl"}
      z={9999}
      // El kit dejó de tener un default para esto, así que cada modal declara
      // el suyo. Acá el cuerpo es una sola foto: sin separación arriba, que
      // desperdiciaría alto en una pantalla de teléfono.
      espacioCuerpo="mt-2"
      footer={
        <div className="flex items-center justify-between gap-renglon">
          <SunmiButton color="slate" type="button" onClick={girar} className="min-h-toque text-sm3">
            {TEXTO_GIRAR}
          </SunmiButton>
          <span className="text-sm2 sunmi-text-muted">{!desdeMd ? TEXTO_AYUDA : grande ? TEXTO_AYUDA_AGRANDADA : TEXTO_AYUDA_ESCRITORIO}</span>
        </div>
      }
    >
      {desdeMd && !cargandoGiro ? (
        // La clave: girada, la foto se vuelve a medir.
        <FotoEntera key={giro} src={src} giro={giro} decostado={decostado} agrandada={grande} onAgrandar={() => setGrande((g) => !g)} />
      ) : (
        // ── EL ANCHO COMPLETO, Y DOS DEDOS PARA AGRANDAR ──────────────────
        // El gesto de dos dedos es del navegador, que lo hace mejor que cualquier
        // cosa escrita acá: sin saltos y sin perder nitidez. Con un dedo se
        // desliza, y así se llega a los cuatro bordes de la foto agrandada.
        <div className="w-full overflow-auto" style={{ touchAction: "pan-x pan-y pinch-zoom" }}>
          {cargandoGiro ? (
            <p className="text-sm3 sunmi-text-muted py-4 text-center">Abriendo la foto…</p>
          ) : decostado ? (
            // De costado entra entera a lo ancho: girar la imagen sola dejaba la
            // mitad afuera por la izquierda, adonde no se puede deslizar.
            <HojaDeFoto key={giro} src={src} giro={giro} decostado alAncho />
          ) : (
            <img
              src={src}
              alt="La foto del comprobante"
              className="block w-full h-auto"
              style={{ transform: `rotate(${giro}deg)` }}
            />
          )}
        </div>
      )}
    </SunmiModalLayout>
  );
}
