// lib/pos-transferencias/useBuscarProductos.js
//
// LA BÚSQUEDA DE "AGREGAR PRODUCTO" DE UNA TRANSFERENCIA: lo escrito, los
// resultados y si está buscando. Salió de `pos-transferencias/nueva/page.jsx`.
//
// LOS RESULTADOS SON SIEMPRE DE LO ESCRITO (2026-12-31): se busca en cada letra,
// y la respuesta de un texto viejo que llegaba tarde reemplazaba a la nueva. Si
// traía un solo producto, `BuscadorManual` lo agregaba solo: entraba otro. Ahora
// solo se mira la respuesta de la última búsqueda, y al salir una nueva la lista
// de la anterior se vacía, así un Enter tampoco agrega de ella.

import { useEffect, useRef, useState } from "react";

export function useBuscarProductos(origenId) {
  const [texto, setTexto] = useState("");
  const [resultados, setResultados] = useState([]);
  const [buscando, setBuscando] = useState(false);
  const turno = useRef(0);

  const buscar = async ({ fromVoice = false } = {}) => {
    const mio = ++turno.current;
    setResultados([]);
    if (!texto.trim()) return setBuscando(false);
    setBuscando(true);
    const params = new URLSearchParams({ q: texto, origenId: String(origenId) });
    if (fromVoice) params.set("fromVoice", "true");
    let items = [];
    try {
      const r = await fetch(`/api/pos-transferencias/buscarProductos?${params}`);
      const j = await r.json();
      if (j.ok) items = j.items || [];
    } catch (err) {
      console.error("Error buscando productos:", err);
    }
    if (mio !== turno.current) return;
    setResultados(items);
    setBuscando(false);
  };

  // Sin nada escrito no hay lista, ni la de una búsqueda que todavía viaja.
  useEffect(() => {
    if (texto.trim()) return;
    turno.current += 1;
    setResultados([]);
    setBuscando(false);
  }, [texto]);

  return { texto, setTexto, resultados, buscando, buscar };
}
